/**
 * The Devnet fork fixture the Solana planner fork tests share (S5, S6): the Devnet group G2
 * (CONNECTION long toward the Sepolia MTTP) and the mints D and E (pools under 22P6h4, registered on
 * interface 2), handed to a signer on a Surfpool fork. The cross-family X1 test uses it too.
 *
 * @packageDocumentation
 */

import assert from 'node:assert/strict'

import { PublicKey } from '@solana/web3.js'

import { rpcEndpoint } from '../../../../../../../scripts/test-endpoints.ts'
import { networkInfo } from '../../../../../networks.ts'
import {
  type SurfpoolInstance,
  startFork,
  surfnetRequest,
} from '../../../../../solana/__tests__/surfpool.ts'
import { SolanaChain } from '../../../../../solana/index.ts'
import type { SolanaTokenManager } from '../../../index.ts'
import { deriveTokenPoolConfigPda } from '../../../programs/token-pool.ts'
import { forkTo2h, trimForkStateToRent } from '../../__tests__/fork-2h.ts'
import { allRoles, setGroupRolesOnFork } from '../../roles.test.helpers.ts'
import type { SolanaMultiTokenPoolRemoteChainConfig } from '../types.ts'

export const PROGRAM = '22P6h4QV5wswBX63KCncFGctC9dyVRMjykBBDdhwXjg7'
export const G2 = 'AgaDKRcgS8HhC3ZxphuKGouFqHUgx6yyj2z3vaX31nmY'
export const D = '9f8hfytiF6aiEgVuvPyGLEztWjipruyeF2H3JZmMBQEh'
export const E = 'E1hE7Kxs6AuURHA9MmK9te8Yr7up8gcnUdNqQgvetKu8'
export const TKD = '0xcd686cd10978a16d0a93375ac8de9aa141eed2f1'
export const TKE = '0x347453eb3cadc615b97cbca1f6f57383678566d5'
export const SEPOLIA = networkInfo('ethereum-testnet-sepolia').chainSelector
export const STATE_OWNER_OFFSET = 8 + 1 + 32 + 32 + 1 + 32 + 32
/** A fork of Devnet with G2, D and E handed to `owner`. */
export async function forkFixture(port: number, owner: PublicKey) {
  const fork: {
    surfpool?: SurfpoolInstance
    connection?: SolanaChain['connection']
  } = {}
  const started = await startFork({
    upstreamUrl: rpcEndpoint('RPC_SOLANA_DEVNET'),
    port,
  })
  Object.assign(fork, started)
  const chain = new SolanaChain(started.connection, networkInfo('solana-devnet'), {
    apiClient: null,
  })
  // S8a: the fork runs the 2h program, the fixture groups migrated (the shared 2h setup)
  await forkTo2h(chain)
  const rewrite = async (address: string, offset: number) => {
    const info = await started.connection.getAccountInfo(new PublicKey(address))
    assert.ok(info, `${address} exists`)
    const data = Buffer.from(info.data)
    owner.toBuffer().copy(data, offset)
    await surfnetRequest(started.connection, 'surfnet_setAccount', [
      address,
      {
        data: data.toString('hex'),
        lamports: info.lamports,
        owner: info.owner.toBase58(),
        executable: false,
      },
    ])
  }
  // 2g: the owner holds no configuration role until granted; the planner's actor holds every role
  if (!owner.equals(PublicKey.default))
    await setGroupRolesOnFork(started.connection, new PublicKey(G2), allRoles(owner), owner)
  for (const mint of [D, E])
    await rewrite(
      deriveTokenPoolConfigPda(new PublicKey(PROGRAM), new PublicKey(mint)).toBase58(),
      STATE_OWNER_OFFSET,
    )
  // TODO(T): remove with the fix round's binary (the c8169a8 multi-member join refund defect)
  for (const mint of [D, E]) await trimForkStateToRent(started.connection, new PublicKey(mint))
  return { fork, chain }
}

/** The shared chain values, as G2's Sepolia record holds them (so no section is rewritten). */
export async function sepoliaConfig(
  cct: SolanaTokenManager,
): Promise<SolanaMultiTokenPoolRemoteChainConfig> {
  const record = await cct.getPoolGroupChain({
    poolProgramAddress: PROGRAM,
    poolGroupAddress: G2,
    remoteChainSelector: SEPOLIA,
  })
  const { connection, fee, rateLimit } = record.policy
  return {
    remoteChainSelector: SEPOLIA,
    remotePools: connection.remotePools,
    poolDataFormat: connection.poolDataFormat,
    rateLimits: rateLimit,
    tokenTransferFeeConfig: fee.tokenTransferFeeConfig,
  }
}
