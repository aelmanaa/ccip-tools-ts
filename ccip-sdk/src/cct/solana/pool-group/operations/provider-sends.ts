/**
 * `simulateProviderSends` of `setPoolGroupPolicyEngine` (design S9 §2.8, M4): one simulated send per
 * lane an engine write turns to the pool-data provider, against the new config. The engine write's
 * instructions run first in the same simulated transaction (signature verification off), then the
 * Router's `lockOrBurn` call as core's `simulateLockOrBurn` builds it, so nothing lands and the send
 * sees the engine the write sets (its statics included, in the pool's account resolution too).
 * @internal
 */

import {
  type AddressLookupTableAccount,
  type PublicKey,
  type TransactionInstruction,
  ComputeBudgetProgram,
} from '@solana/web3.js'

import { CCIPSourcePoolRevertError } from '../../../../errors/index.ts'
import type { SolanaChain } from '../../../../solana/index.ts'
import type { SolanaPolicyEngineErrorResolver } from '../../../../solana/policy-engine-errors.ts'
import type { PoolGroupLaneKey } from '../types.ts'
import type { PoolGroupProviderSend } from '../write-types.ts'
import { poolProgramRouter } from './fee-tokens.ts'

/** The receiver of the simulated sends (20 bytes, left-padded to 32 by core). */
const SIMULATED_RECEIVER = `0x${'11'.repeat(20)}`

/**
 * Simulates one send of 1 unit per lane with `prelude` (the engine write) before it, through core
 * `simulateLockOrBurn`. A pool refusal is `refused` with its error name; any other failure is
 * `error` with its message (a write too large to simulate with a send, a lane without a Router
 * lookup table, a `PoolConfig` that names no Router or could not be read). Never throws.
 * @param chain - The Solana chain.
 * @param program - The pool program (its `PoolConfig` names the Router).
 * @param lanes - The provider lanes, in order.
 * @param prelude - The engine write's instructions (compute-budget ones are dropped) and tables.
 * @param sender - The simulated `originalSender` (a real key: a pool refusal is then a verdict).
 * @param policyEngineErrors - Names the attached engine's errors, so its verdict is `refused` with
 *   its name (default: the chain's `policyEngineErrors`, then the SDK's built-in engines).
 * @internal
 */
export async function simulateProviderSends(
  chain: SolanaChain,
  program: PublicKey,
  lanes: readonly PoolGroupLaneKey[],
  prelude: {
    instructions: readonly TransactionInstruction[]
    lookupTables?: AddressLookupTableAccount[]
  },
  sender: PublicKey,
  policyEngineErrors?: SolanaPolicyEngineErrorResolver,
): Promise<PoolGroupProviderSend[]> {
  // a failed read is an error outcome naming the failure, never the verdict "no Router" (S9e review m2)
  let router: PublicKey | undefined
  let unread: string | undefined
  try {
    router = await poolProgramRouter(chain, program)
  } catch (err) {
    unread = `reading the pool program's PoolConfig failed: ${err instanceof Error ? err.message : String(err)}`
  }
  const instructions = prelude.instructions.filter(
    (ix) => !ix.programId.equals(ComputeBudgetProgram.programId),
  )
  const out: PoolGroupProviderSend[] = []
  for (const lane of lanes) {
    const key = { tokenAddress: lane.tokenAddress, remoteChainSelector: lane.remoteChainSelector }
    if (!router) {
      out.push({
        ...key,
        outcome: 'error',
        error: unread ?? `the pool program's PoolConfig names no Router`,
      })
      continue
    }
    try {
      const sent = await chain.simulateLockOrBurn({
        onRamp: router.toBase58(),
        destChainSelector: lane.remoteChainSelector,
        token: lane.tokenAddress,
        amount: 1n,
        originalSender: sender.toBase58(),
        receiver: SIMULATED_RECEIVER,
        ...(policyEngineErrors && { policyEngineErrors }),
        prelude: {
          instructions,
          ...(prelude.lookupTables?.length && { lookupTables: prelude.lookupTables }),
        },
      })
      out.push({ ...key, outcome: 'ok', destPoolData: sent.destPoolData })
    } catch (err) {
      if (err instanceof CCIPSourcePoolRevertError) {
        const name: unknown = err.context.error
        out.push({
          ...key,
          outcome: 'refused',
          error: typeof name === 'string' ? name : err.message,
        })
      } else
        out.push({
          ...key,
          outcome: 'error',
          error: err instanceof Error ? err.message : String(err),
        })
    }
  }
  return out
}
