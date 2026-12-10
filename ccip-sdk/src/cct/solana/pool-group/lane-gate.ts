/**
 * The existing Solana lane ops, pool-group aware (S5, DESIGN §6.6 "extended existing ops"; 2g in
 * S7). On a standard lane nothing changes. On a lane whose `ChainConfig` carries a pool-group marker:
 * - a lane LINKED to a group (group-driven included) refuses every per-mint write
 *   (`LaneConfiguredByGroup`, 2g D2): its inline records are the group roles', written with
 *   `setPoolGroupMemberLaneInline`, and apply to the token owner again once unlinked;
 * - an unlinked lane with its own pool-data settings passes the accounts the program needs
 *   (`set_chain_rate_limit`, `edit_chain_remote_config` and `append_remote_pool_addresses` find
 *   the lane's `ChainConfigV2` among the remaining accounts);
 * - the chain-config override writes of a pool-groups program always pass the lane's
 *   `ChainConfigV2` PDA (`require_lane_unlinked_at`, fail closed), standard lanes included.
 *
 * Program of record: chainlink-ccip-solana 61671e4, `burnmint-token-pool/src/instructions/`
 * `token_pool_chain_config/*.rs` (`LaneConfiguredByGroup`, `LaneConfigV2Missing`).
 *
 * @packageDocumentation
 */

import { type AccountMeta, PublicKey, TransactionInstruction } from '@solana/web3.js'

import { CCIPError } from '../../../errors/index.ts'
import type { SolanaChain } from '../../../solana/index.ts'
import { deriveTokenPoolChainConfigV2Pda } from '../../../solana/token-pool.ts'
import { getAccountInfoFresh } from '../../../solana/utils.ts'
import { CCTParamsInvalidError } from '../../errors.ts'
import { deriveTokenPoolChainConfigPda } from '../programs/token-pool.ts'
import { decodePoolGroupLaneMarker } from './accounts.ts'
import type { ParsedLaneOpOptions, PoolGroupLaneOpReport } from './lane-op-options.ts'
import { type PoolGroupLaneState, decodeLaneChainConfig, isUnread } from './lane.ts'
import { readPoolGroupLaneStates } from './operations/lane.ts'
import { getPoolGroupProgramFeatures } from './program.ts'

/** What an extended lane op writes, for its rules. @internal */
export type LaneOpKind =
  | 'editRemoteConfig'
  | 'appendRemotePools'
  | 'setRateLimit'
  | 'deleteChainConfig'
  | 'editChainConfigV2'
  | 'fastFinalityRateLimit'

/**
 * The lane's state when its `ChainConfig` carries a pool-group marker; `null` for a standard lane
 * (or no `ChainConfig`), which the op handles as today. One `getAccountInfo` for a standard lane.
 * @internal
 */
export async function markedLaneState(
  chain: SolanaChain,
  program: PublicKey,
  mint: PublicKey,
  selector: bigint,
): Promise<PoolGroupLaneState | null> {
  const address = deriveTokenPoolChainConfigPda(program, selector, mint)
  const info = await getAccountInfoFresh(chain.connection, address)
  // a stub or a foreign account is no pool-group lane
  const owner: unknown = info?.owner
  if (!info || !(owner instanceof PublicKey) || !owner.equals(program)) return null
  const base = decodeLaneChainConfig(info.data, address)
  // a ChainConfig no pool layout writes fails closed with its own reason (S5 review m10)
  if (isUnread(base))
    throw new CCTParamsInvalidError(
      'lane',
      'tokenAddress',
      `the ChainConfig of ${mint.toBase58()} toward ${selector} cannot be decoded (${base.reason})`,
    )
  if (decodePoolGroupLaneMarker(info.data, base) === 'standard') return null
  const [state] = await readPoolGroupLaneStates(chain, program, [{ mint, selector }])
  if (!state) return null
  if (isUnread(state))
    throw new CCTParamsInvalidError(
      'lane',
      'tokenAddress',
      `the pool-group lane of ${mint.toBase58()} toward ${selector} cannot be read (${state.reason})`,
    )
  return state
}

/**
 * Applies the pool-group rules of an extended lane op to `instruction` on the lane `state`
 * (already known marked): refuses a lane linked to a group (driven included) and adds the
 * accounts the program needs on an unlinked lane with its own settings. Such a lane belongs to no
 * group, so no pool-group guard runs.
 * @returns The instruction to send (with the added remaining accounts).
 * @throws {@link CCTParamsInvalidError} if the lane is linked to a pool group (the reason names
 *   `setPoolGroupMemberLaneInline`, or the op that closes or unlinks it)
 * @internal
 */
export async function guardPoolGroupLaneOp(input: {
  operation: string
  chain: SolanaChain
  state: PoolGroupLaneState
  kind: LaneOpKind
  payer: PublicKey
  instruction: TransactionInstruction
  options: ParsedLaneOpOptions
  /** `editChainConfigV2`: whether the write passes CCV lists. */
  setsCcvs?: boolean
}): Promise<{ instruction: TransactionInstruction; poolGroup?: PoolGroupLaneOpReport }> {
  const { operation, state, kind } = input
  const ext = state.ext
  const where = `the lane of ${state.mint.toBase58()} toward ${state.selector}`
  const group = ext?.poolGroupAddress ?? null
  if (kind === 'deleteChainConfig')
    throw new CCTParamsInvalidError(
      operation,
      'tokenAddress',
      `${where} carries a pool-group marker (LaneLinked): ${
        state.kind === 'driven'
          ? 'close it with closePoolGroupLanes'
          : group
            ? 'unlink it with unlinkPoolGroupLanes first'
            : "clear its pool-data settings first with setPoolGroupLanePoolData (poolDataFormat 'legacy', uid null)"
      }`,
    )
  if (group)
    throw new CCTParamsInvalidError(
      operation,
      'tokenAddress',
      `${where} is ${state.kind === 'driven' ? 'group-driven' : 'linked'} to the pool group ${group} (LaneConfiguredByGroup): its inline records are the group's roles', written with setPoolGroupMemberLaneInline (CONFIG_ROLE, TOKEN_MANAGER_ROLE or the type role of the fields changed)${state.kind === 'driven' ? '' : '; the pool owner writes them again once unlinkPoolGroupLanes unlinks it'}`,
    )
  // an unlinked lane with its own pool-data settings: the program finds its ChainConfigV2 among
  // the remaining accounts (set_chain_rate_limit, edit_chain_remote_config, append_remote_pool_addresses)
  const extra: AccountMeta[] =
    state.v2 &&
    (kind === 'setRateLimit' || kind === 'editRemoteConfig' || kind === 'appendRemotePools')
      ? [{ pubkey: state.v2.address, isSigner: false, isWritable: false }]
      : []
  return {
    instruction: extra.length
      ? new TransactionInstruction({
          programId: input.instruction.programId,
          keys: [...input.instruction.keys, ...extra],
          data: input.instruction.data,
        })
      : input.instruction,
  }
}

/**
 * Whether `program` is a pool-groups program at stage 2g (its `roles` feature). A probe that
 * answers neither present nor absent reads as "no": the remaining account it decides is then
 * omitted, which a pool-groups program refuses on chain (`LaneConfigV2Missing`), so the answer can
 * only fail closed. A transient RPC error is rethrown (review S7 m4).
 * @internal
 */
export async function isPoolGroupsProgram(
  chain: SolanaChain,
  program: PublicKey,
): Promise<boolean> {
  try {
    return (await getPoolGroupProgramFeatures(chain, program)).includes('roles')
  } catch (err) {
    // a transient RPC failure is no answer (review S7 m4): rethrow, as programHasPoolGroups does
    if (err instanceof CCIPError && !err.isTransient) return false
    throw err
  }
}

/**
 * The remaining accounts of a chain-config override write (`init_chain_config_override`,
 * `set_chain_config_override_rate_limit`, `delete_chain_config_override`): on a pool-groups program
 * the lane's `ChainConfigV2` PDA, always (`require_lane_unlinked_at`; it may not exist); none on a
 * standard program, whose instruction stays as it was.
 * @internal
 */
export async function overrideLaneAccounts(
  chain: SolanaChain,
  program: PublicKey,
  mint: PublicKey,
  selector: bigint,
): Promise<AccountMeta[]> {
  if (!(await isPoolGroupsProgram(chain, program))) return []
  return [
    {
      pubkey: deriveTokenPoolChainConfigV2Pda(program, selector, mint),
      isSigner: false,
      isWritable: false,
    },
  ]
}
