/**
 * The read-after-write floor: a signed write that just mined must be visible to the next read or
 * build on the same chain. ethers answers a repeated `eth_blockNumber` from its 250ms cache, so
 * right after a receipt the provider can still report the block before it, and a build pinned to it
 * would judge, simulate and seal the pre-write state. A load-balanced RPC can do the same when the
 * next call lands on a backend that lags.
 *
 * Two floors, of different strength:
 *
 * - **Per provider object (hard).** The provider that saw the receipt, or any chain sharing that
 *   provider object, never pins before the mined block: if its head stays behind for the catch-up
 *   window, {@link latestBlock} throws a transient {@link CCIPBlockNotFoundError}.
 * - **Per chain selector (best effort).** Another provider on the same network (a second `EVMChain`,
 *   through the same RPC or another one) waits the same window for its head to reach the block, then
 *   proceeds with its own head and warns through the chain's logger. It never throws.
 *
 * The selector floor cannot be hard: a selector names a network, not one history of it. An anvil fork
 * of Sepolia has Sepolia's selector, so a process that writes on the fork and then reads live Sepolia
 * would see every live head below the fork's mined block; and a reorg can drop the mined block while
 * the canonical chain is shorter for a while. In both cases only the provider that saw the write can
 * tell that its own head is stale. The wait still covers the common case for other providers (a
 * lagging backend, a second chain object created right after the write), and the warning names the
 * rest.
 *
 * @packageDocumentation
 */

import { CCIPBlockNotFoundError } from '../../errors/index.ts'
import type { EVMChain } from '../../evm/index.ts'
import type { Logger } from '../../types.ts'

/** The last block a write of this SDK mined, per provider object: the hard floor. */
const MINED_BY_PROVIDER = new WeakMap<object, number>()
/** The same, per chain selector: the best-effort floor for other providers on the network. */
const MINED_BY_CHAIN = new Map<bigint, number>()

/** How long {@link latestBlock} waits for a node behind the floor: attempts × interval. */
const CATCH_UP = { attempts: 12, intervalMs: 250 }

type FloorChain = Pick<EVMChain, 'provider'> & {
  network?: { chainSelector?: bigint }
  logger?: Pick<Logger, 'warn'>
}

const selectorOf = (chain: FloorChain): bigint | undefined => chain.network?.chainSelector

/** Records the block a signed write mined on `chain`, so later reads never pin before it. @internal */
export function noteMinedBlock(chain: FloorChain, blockNumber: number): void {
  const key = chain.provider as object
  MINED_BY_PROVIDER.set(key, Math.max(MINED_BY_PROVIDER.get(key) ?? 0, blockNumber))
  const selector = selectorOf(chain)
  if (selector !== undefined)
    MINED_BY_CHAIN.set(selector, Math.max(MINED_BY_CHAIN.get(selector) ?? 0, blockNumber))
}

/**
 * The block a read or build pins to: the provider's head, never before the last block a write of this
 * SDK mined through the same provider. A head behind a floor (ethers' cache, a lagging load-balanced
 * backend, a reorg) is re-read uncached for a few seconds. Then a provider still behind its own floor
 * fails; a provider behind only the network's floor (a write mined through another provider, a fork
 * with the same selector) proceeds with its head and warns.
 * @throws {@link CCIPBlockNotFoundError} (transient) if the node stays behind a block this provider
 *   saw mined: wait, then rebuild the write (a build from before would judge the pre-write state)
 * @internal
 */
export async function latestBlock(chain: FloorChain): Promise<number> {
  const hard = MINED_BY_PROVIDER.get(chain.provider as object) ?? 0
  const selector = selectorOf(chain)
  const soft = selector !== undefined ? (MINED_BY_CHAIN.get(selector) ?? 0) : 0
  const floor = Math.max(hard, soft)
  let head = await chain.provider.getBlockNumber()
  for (let i = 0; head < floor && i < CATCH_UP.attempts; i++) {
    // uncached: ethers' getBlockNumber answers from its cache for 250ms
    head = Number(await chain.provider.send('eth_blockNumber', []))
    if (head < floor) await new Promise((resolve) => setTimeout(resolve, CATCH_UP.intervalMs))
  }
  if (head < hard)
    throw new CCIPBlockNotFoundError(hard, {
      context: { head, floor: hard },
      recovery: `The RPC's head (${head}) is behind block ${hard}, where a write of this SDK mined: a lagging backend or a reorg. Wait for the node to catch up, then rebuild the write; never send one built before.`,
    })
  if (head < soft)
    chain.logger?.warn(
      `cct: the RPC's head (${head}) is behind block ${soft}, where a write of this SDK mined through another provider on chain ${selector}. Proceeding with the head: a fork with the same selector, a reorg, or a lagging backend. Reads may miss that write.`,
    )
  return head
}
