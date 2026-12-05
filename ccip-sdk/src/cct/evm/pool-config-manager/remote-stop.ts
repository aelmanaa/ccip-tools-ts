/**
 * Whether the remote side of a lane stopped sending toward this chain: shared by the planners' close
 * and drain waits and the lane guard's provider-transition rule (A31), so both read it one way.
 *
 * @packageDocumentation
 */

import type { ChainGetter } from '../../../chain.ts'
import { CCIPTokenPoolChainConfigNotFoundError } from '../../../errors/index.ts'
import { EVMChain } from '../../../evm/index.ts'
import { ChainFamily } from '../../../networks.ts'
import { remoteChainOf } from '../../multi-token-pool-guard-core.ts'
import { type MultiTokenPoolLane, isLaneStopped } from '../../multi-token-pool.ts'
import { laneFamilyOf } from '../../remote-address.ts'
import { reportsMultiTokenPool } from '../multi-token-pool/contracts.ts'
import { readContractTypeOrNull } from '../query.ts'
import { locateRemoteRegistry } from './guard-facts.ts'
import { GetMultiTokenPoolLane } from './operations/get-multi-token-pool-lane.ts'
import { readRegistryPool } from './serving-pools.ts'

/** Where the remote side of a lane stands, as a close judges it. @internal */
export type RemoteStop =
  | { stopped: true }
  | { stopped: false; reason: string }
  | { unread: string; attestable: boolean }

/**
 * Whether the remote side of a lane stopped sending toward this chain (E10 review B1, the Solana
 * rule): the pool the remote registry names, never the lane's trusted list. No registry pool is
 * stopped; a multi-token pool is stopped when its lane back is paused, stopped or not `ok`, and not
 * when it shows no lane toward this chain (fail closed); a standard pool is stopped with no chain
 * config toward this chain, or when its outbound buckets (default and, from 2.0, fast finality) are
 * both stopped (core's token-pool reads). Anything else is unread: attestable
 * (`evm.confirmRemoteOutboundStopped`) only where the SDK cannot read it (a family it does not read,
 * a `getChain` that failed, a remote that answers no CCIP read); an EVM remote without `getChain`
 * is not (pass `getChain`). Transport errors propagate.
 * @internal
 */
export async function readRemoteOutboundStop(
  ctx: {
    chain: EVMChain
    getChain?: ChainGetter
    /** The remote multi-token pool lane read (overridable by the planner goldens). */
    remoteLane?: (
      remote: EVMChain,
      lane: { poolAddress: string; tokenAddress: string; remoteChainSelector: bigint },
    ) => Promise<MultiTokenPoolLane>
  },
  lane: {
    tokenAddress: string
    remoteChainSelector: bigint
    remoteToken: string | null
    remotePools: string[]
  },
): Promise<RemoteStop> {
  const c = lane.remoteChainSelector
  const remote = await remoteChainOf({ ...(ctx.getChain && { getChain: ctx.getChain }) }, c)
  if ('status' in remote)
    return {
      unread: remote.reason,
      attestable: !!ctx.getChain || laneFamilyOf(c) !== ChainFamily.EVM,
    }
  if (!(remote instanceof EVMChain))
    return { unread: `the SDK reads the stop of an EVM remote only (${c})`, attestable: true }
  if (!lane.remoteToken || !lane.remotePools.length)
    return {
      unread: 'the lane trusts no remote pool, so the remote registry cannot be found',
      attestable: true,
    }
  const registry = await locateRemoteRegistry(remote, lane.remotePools[0]!)
  if (typeof registry !== 'string') return { unread: registry.reason, attestable: true }
  const pool = await readRegistryPool(remote, registry, lane.remoteToken)
  if (pool === null) return { stopped: true }
  const type = await readContractTypeOrNull(remote, pool)
  if (type === null)
    return { unread: `the remote registry's pool ${pool} answers no CCIP read`, attestable: true }
  const self = ctx.chain.network.chainSelector
  if (reportsMultiTokenPool(type)) {
    const view = await (ctx.remoteLane ?? ((r, l) => new GetMultiTokenPoolLane().query(r, l)))(
      remote,
      {
        poolAddress: pool,
        tokenAddress: lane.remoteToken,
        remoteChainSelector: self,
      },
    )
    if (!view.exists)
      return {
        stopped: false,
        reason: `the remote registry's pool ${pool} shows no lane toward this chain, which is not read as stopped`,
      }
    if (view.outboundStatus.status !== 'ok' || view.stopped.outbound) return { stopped: true }
    return {
      stopped: false,
      reason: `the remote registry's pool ${pool} still sends ${lane.tokenAddress}'s counterpart toward this chain`,
    }
  }
  const back = await remote.getTokenPoolRemotes(pool, self, { token: lane.remoteToken }).then(
    (r) => Object.values(r)[0],
    (err: unknown) => {
      if (err instanceof CCIPTokenPoolChainConfigNotFoundError) return undefined
      throw err
    },
  )
  if (!back) return { stopped: true }
  const off = { enabled: false, capacity: 0n, rate: 0n }
  const bucket = (state: { capacity: bigint; rate: bigint } | null) =>
    state ? { enabled: true, capacity: state.capacity, rate: state.rate } : off
  // a 2.0 pool sends fast-finality transfers through its FTF bucket even with the default at 0/0
  const fast =
    'fastOutboundRateLimiterState' in back
      ? (back as { fastOutboundRateLimiterState: { capacity: bigint; rate: bigint } | null })
          .fastOutboundRateLimiterState
      : undefined
  if (fast === undefined) {
    const [, version] = await remote.typeAndVersion(pool)
    if (Number(version.split('.')[0]) >= 2)
      return {
        unread: `the remote registry's standard pool ${pool} shows no fast-finality outbound bucket, so its stop is not read`,
        attestable: true,
      }
  }
  const limits = {
    outbound: bucket(back.outboundRateLimiterState),
    inbound: off,
    fastFinalityOutbound: fast === undefined ? off : bucket(fast),
    fastFinalityInbound: off,
  }
  if (isLaneStopped(limits, 'outbound')) return { stopped: true }
  return {
    stopped: false,
    reason: `the remote registry's standard pool ${pool} has a chain config toward this chain whose outbound buckets (default and fast finality) are not both stopped`,
  }
}
