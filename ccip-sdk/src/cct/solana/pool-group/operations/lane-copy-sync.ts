/**
 * The lane-copy CCV sync (`sync_group_ccvs` / `sync_policy_ccvs`), its lane accounts, and the ids of
 * named policies, shared by the CCV crank and the member crank.
 *
 * @packageDocumentation
 */

import { BN } from '@coral-xyz/anchor'
import {
  type AccountMeta,
  type TransactionInstruction,
  PublicKey,
  SystemProgram,
} from '@solana/web3.js'

import type { SolanaChain } from '../../../../solana/index.ts'
import { deriveTokenPoolChainConfigV2Pda } from '../../../../solana/token-pool.ts'
import { getMultipleAccountsInfoPaged } from '../../../../solana/utils.ts'
import { deriveTokenPoolConfigPda } from '../../programs/token-pool.ts'
import { poolGroupPdas } from '../accounts.ts'
import { groupSyncMeta } from '../fence.ts'
import { createPoolGroupProgram } from '../program.ts'
import { decodeOwned } from './common.ts'
import { type PoolGroupBuild, eventAccounts } from './write-common.ts'

/**
 * `sync_group_ccvs` / `sync_policy_ccvs` (permissionless): copies a chain record's CCV schedule into
 * lanes' own copies. Accounts `group`, the payer, the record, the system program, the event CPI;
 * remaining on a fenced group (2i b2) the `GroupSync` (read only) first, then per lane its `State`
 * (read only), `ChainConfigV2` (w) and the pool owner (w, a shrinking copy's rent).
 * @param laneMetas - The lanes' accounts, three per lane.
 * @internal
 */
export async function syncLaneCcvsInstruction(
  b: PoolGroupBuild,
  group: PublicKey,
  policyId: number | null,
  selector: bigint,
  laneMetas: readonly AccountMeta[],
  fenced: boolean,
): Promise<TransactionInstruction> {
  const client = createPoolGroupProgram(b.chain, b.program, b.payer)
  const metas = [...(fenced ? [groupSyncMeta(b.program, group, false)] : []), ...laneMetas]
  const common = {
    group,
    payer: b.payer,
    systemProgram: SystemProgram.programId,
    ...eventAccounts(b.program),
  }
  const remoteChainSelector = new BN(selector.toString())
  return policyId === null
    ? client.methods
        .syncGroupCcvs({ remoteChainSelector })
        .accountsStrict({
          ...common,
          groupChainPolicy: poolGroupPdas.groupChain(b.program, group, selector),
        })
        .remainingAccounts(metas)
        .instruction()
    : client.methods
        .syncPolicyCcvs({ policyId, remoteChainSelector })
        .accountsStrict({
          ...common,
          policyChainRecord: poolGroupPdas.policyChain(
            b.program,
            poolGroupPdas.policy(b.program, group, policyId),
            selector,
          ),
        })
        .remainingAccounts(metas)
        .instruction()
}

/** The ids of named `Policy` accounts, by base58 address (unreadable ones left out). @internal */
export async function policyIdsOf(
  chain: SolanaChain,
  program: PublicKey,
  policies: readonly string[],
): Promise<Map<string, number>> {
  const keys = [...new Set(policies)].map((k) => new PublicKey(k))
  const infos = await getMultipleAccountsInfoPaged(chain.connection, keys)
  const out = new Map<string, number>()
  keys.forEach((k, i) => {
    const info = infos[i]
    if (info?.owner.equals(program))
      out.set(k.toBase58(), decodeOwned('policy', info, k, program).policyId)
  })
  return out
}

/** The three accounts a lane takes in a lane-copy sync: `State` (r), `ChainConfigV2` (w), owner (w). @internal */
export const laneCopySyncMetas = (
  program: PublicKey,
  mint: PublicKey,
  selector: bigint,
  owner: PublicKey,
): AccountMeta[] => [
  { pubkey: deriveTokenPoolConfigPda(program, mint), isSigner: false, isWritable: false },
  {
    pubkey: deriveTokenPoolChainConfigV2Pda(program, selector, mint),
    isSigner: false,
    isWritable: true,
  },
  { pubkey: owner, isSigner: false, isWritable: true },
]
