/**
 * The in-flight runbook of a lane a write stops (S9 §3.1 Minor 6), shared by the removal, the
 * migration and the onboarding: the remote side's outbound stop (read from the remote registry's
 * pool, or attested where the SDK cannot read it) and the inbound drain (attested).
 *
 * @packageDocumentation
 */

import { PublicKey } from '@solana/web3.js'

import type { RateLimiterState } from '../../../../chain.ts'
import { ChainFamily } from '../../../../networks.ts'
import {
  type MultiTokenPoolLane,
  type MultiTokenPoolPlanBlock,
  type MultiTokenPoolRateLimits,
  isLaneStopped,
} from '../../../multi-token-pool.ts'
import type { RateLimitConfig } from '../../../rate-limit.ts'
import { laneFamilyOf } from '../../../remote-address.ts'
import type { SolanaLaneRemoteSide } from '../multi-token-pool-check.ts'
import { readSolanaMultiTokenPoolLane } from '../multi-token-pool-lane.ts'
import type { PoolGroupLaneKey } from '../types.ts'
import { type PlannerContext, type StepSpec, keys, specOf, stepId } from './context.ts'

const NAME = 'removeMultiTokenPoolToken'

/**
 * The remote stop of one lane: `stopped` from the remote registry's pool, or `unread` (with whether
 * the caller may attest it instead).
 * @internal
 */
export type RemoteStop =
  | { stopped: true }
  | { stopped: false; reason: string }
  | { unread: string; attestable: boolean }

/**
 * Whether the remote side of a lane stopped sending toward this chain (S6 review M3): the pool the
 * remote registry names (the one the remote Router sends through, read with `readEvmRemote`, the
 * lane check's reader) has its lane paused or stopped outbound. A delisted token (no registry pool)
 * is stopped; a multi-token pool with no lane toward this chain (`exists: false`) is not (fail
 * closed); a standard pool is stopped when it has no chain config toward this chain or a 0/0
 * outbound limiter (core's token-pool reads); a custom pool, or a remote the SDK cannot read, is
 * unread.
 * Unread is attestable only where the SDK cannot read it: a remote family it does not read, or a
 * `getChain` that was given and failed (M4); an EVM remote without `getChain` is not.
 * @internal
 */
export async function readRemoteStop(
  ctx: PlannerContext,
  key: PoolGroupLaneKey,
): Promise<RemoteStop> {
  const { remoteChainOf } = await import('../../../evm/pool-config-manager/guard-facts.ts')
  const selector = key.remoteChainSelector
  const remote = await remoteChainOf({ ...(ctx.getChain && { getChain: ctx.getChain }) }, selector)
  if ('status' in remote)
    return {
      unread: remote.reason,
      attestable: !!ctx.getChain || laneFamilyOf(selector) !== ChainFamily.EVM,
    }
  const read = await readSolanaMultiTokenPoolLane(
    NAME,
    ctx.chain,
    ctx.ref.program,
    new PublicKey(key.tokenAddress),
    selector,
  )
  if (!read.lane.remotePools.length || !read.lane.remoteToken)
    return {
      unread: 'the lane trusts no remote pool, so the remote registry cannot be found',
      attestable: true,
    }
  const { loadEvmRemoteReads, readEvmRemote } = await import('../multi-token-pool-check.ts')
  const base = await loadEvmRemoteReads()
  let view: MultiTokenPoolLane | undefined
  const side = await readEvmRemote(remote, read, ctx.chain.network.chainSelector, {
    ...base,
    getMultiTokenPoolLane: async (r, p) => (view = await base.getMultiTokenPoolLane(r, p)),
  })
  // a standard pool with no FTF bucket in core's read: none only below 2.0 (no FTF there)
  let ftfVersion: 'pre-2.0' | 'unread' | undefined
  if (
    side.status === 'known' &&
    side.registryPool !== null &&
    !side.readsLongData &&
    side.back &&
    !side.back.fastOutbound
  ) {
    const version = await remote
      .typeAndVersion(side.registryPool)
      .then(([, v]) => v)
      .catch(() => undefined)
    ftfVersion = version !== undefined && Number(version.split('.')[0]) < 2 ? 'pre-2.0' : 'unread'
  }
  return remoteStopOf(side, view, ftfVersion)
}

/** A core rate limiter state as a bucket config (`null`: disabled). */
const bucketOf = (state: RateLimiterState): RateLimitConfig =>
  state ? { enabled: true, capacity: state.capacity, rate: state.rate } : { enabled: false }

/**
 * The remote stop a read of the remote side shows (pure): see {@link readRemoteStop}.
 * @param view - The registry's multi-token pool lane, when `readEvmRemote` read one.
 * @param ftfVersion - For a standard pool whose read shows no FTF bucket: `'pre-2.0'` (none
 *   exists), else unread.
 * @internal
 */
export function remoteStopOf(
  side: SolanaLaneRemoteSide,
  view?: MultiTokenPoolLane,
  ftfVersion?: 'pre-2.0' | 'unread',
): RemoteStop {
  if (side.status !== 'known') return { unread: side.reason, attestable: true }
  if (side.registryPool === null) return { stopped: true }
  // a standard pool, read through core's token-pool reads (S6 re-check R-minor 4): no chain config
  // toward this chain, or an enabled 0/0 outbound limiter (A17 stop), sends nothing here
  if (!side.readsLongData) {
    if (!side.back) return { stopped: true }
    // a 2.0 pool sends fast-finality transfers through its FTF bucket when enabled, even with the
    // default bucket at 0/0 (TokenPool.sol:427-434, :805-815): the shared rule judges both
    const fast = side.back.fastOutbound
    if (!fast && ftfVersion !== 'pre-2.0')
      return {
        unread: `the remote registry's standard pool ${side.registryPool} shows no fast-finality outbound bucket, so its stop is not read`,
        attestable: true,
      }
    const off: RateLimitConfig = { enabled: false }
    const limits: MultiTokenPoolRateLimits = {
      outbound: bucketOf(side.back.outbound),
      inbound: off,
      fastFinalityOutbound: fast ? bucketOf(fast.state) : off,
      fastFinalityInbound: off,
    }
    if (isLaneStopped(limits, 'outbound')) return { stopped: true }
    return {
      stopped: false,
      reason: `the remote registry's standard pool ${side.registryPool} has a chain config toward this chain whose outbound buckets (default and fast finality) are not both stopped`,
    }
  }
  if (!view)
    return {
      unread: `the remote registry's pool ${side.registryPool} answered no lane read`,
      attestable: true,
    }
  if (!view.exists)
    return {
      stopped: false,
      reason: `the remote registry's pool ${side.registryPool} shows no lane toward this chain, which is not read as stopped`,
    }
  if (view.outboundStatus.status !== 'ok' || view.stopped.outbound) return { stopped: true }
  return { stopped: false, reason: `the remote registry's pool ${side.registryPool} still sends` }
}

/**
 * The in-flight runbook of one lane that a write stops (S9 §3.1 Minor 6; the removal's waits): the
 * virtual `awaitRemoteOutboundStop` (the remote side stopped sending toward this chain: read from the
 * remote registry's pool, or attested where the SDK cannot read it) and then `awaitDrain` (every
 * inbound message of the lane executed, attested by the caller). The stopping step depends on
 * `drainId`.
 * @internal
 */
export function inFlightWaits<N extends string>(
  ctx: PlannerContext,
  key: PoolGroupLaneKey,
  opts: {
    dependsOn?: string[]
    /** The caller attests the remote stop (unreadable remotes only). */
    attested: boolean
    /** The caller attests the inbound drain. */
    drained: boolean
    remoteStop?: (key: PoolGroupLaneKey) => Promise<RemoteStop>
    /** The params the block reasons name. */
    confirmRemoteParam: string
    confirmDrainParam: string
    /** What stops the lane (for the summaries). */
    what?: string
  },
): { specs: StepSpec<N>[]; drainId: string } {
  const m = key.tokenAddress
  const c = key.remoteChainSelector
  const remoteId = stepId(ctx, 'awaitRemoteOutboundStop', c, m)
  const drainId = stepId(ctx, 'awaitDrain', c, m)
  const read = opts.remoteStop ?? ((k: PoolGroupLaneKey) => readRemoteStop(ctx, k))
  const before = opts.what ? ` before ${opts.what}` : ''
  return {
    drainId,
    specs: [
      specOf(
        ctx,
        {
          id: remoteId,
          name: 'awaitRemoteOutboundStop' as N,
          operation: 'getMultiTokenPoolLane',
          dependsOn: opts.dependsOn ?? [],
          summary: `wait until ${c} stops sending ${m}'s counterpart here${before}`,
          inputs: { lane: [m, c] },
          writeSet: [],
          guardReads: [`remote:${c}:${m}`],
          signer: { kind: 'anyone' },
        },
        {
          evaluate: async (): Promise<MultiTokenPoolPlanBlock | null> => {
            const r = await read(key)
            if ('stopped' in r)
              return r.stopped
                ? null
                : {
                    reason: `the remote side of ${m} → ${c} still sends toward this chain (${r.reason}): stop it there first (pause or stop its outbound lane), so no new message strands here`,
                    remoteChainSelector: c,
                  }
            if (!r.attestable)
              return {
                reason: `the remote side of ${m} → ${c} is not read (${r.unread}): pass getChain, so the SDK reads its outbound stop (a readable remote is never attested)`,
                remoteChainSelector: c,
              }
            return opts.attested
              ? null
              : {
                  reason: `the remote side of ${m} → ${c} cannot be read (${r.unread}): stop it there, then list the lane in ${opts.confirmRemoteParam}`,
                  remoteChainSelector: c,
                }
          },
        },
      ),
      specOf(
        ctx,
        {
          id: drainId,
          name: 'awaitDrain' as N,
          operation: 'confirmInFlightDrained',
          dependsOn: [remoteId],
          summary: `wait until the inbound messages of ${m} from ${c} drained${before}`,
          inputs: { lane: [m, c] },
          writeSet: [],
          guardReads: [keys.lane(m, c)],
          signer: { kind: 'anyone' },
        },
        {
          evaluate: () =>
            Promise.resolve(
              opts.drained
                ? null
                : {
                    reason: `inbound messages of ${m} from ${c} may still be in flight: once none is (CCIP Explorer or API), list the lane in ${opts.confirmDrainParam}`,
                    remoteChainSelector: c,
                  },
            ),
        },
      ),
    ],
  }
}
