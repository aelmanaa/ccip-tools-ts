/**
 * What the three EVM planners' expansions share: the guard options every step's op takes, the PCM
 * signer, the lane check step's evaluation (as configured, then as the planned unpauses make the
 * lanes live), and small helpers.
 *
 * @packageDocumentation
 */

import { getAddress } from 'ethers'

import { CCIPTokenPoolChainConfigNotFoundError } from '../../../../errors/index.ts'
import { EVMChain } from '../../../../evm/index.ts'
import { ChainFamily } from '../../../../networks.ts'
import { CCTParamsInvalidError } from '../../../errors.ts'
import {
  type MultiTokenPoolLaneFinding,
  type MultiTokenPoolLaneKey,
  type MultiTokenPoolPlanBlock,
  isLaneStopped,
} from '../../../multi-token-pool.ts'
import { laneFamilyOf } from '../../../remote-address.ts'
import { locateRemoteRegistry, remoteChainOf } from '../../pool-config-manager/guard-facts.ts'
import { CheckMultiTokenPoolLane } from '../../pool-config-manager/operations/index.ts'
import { laneKey } from '../../pool-config-manager/projection.ts'
import { readRegistryPool } from '../../pool-config-manager/serving-pools.ts'
import { readContractTypeOrNull } from '../../query.ts'
import { validateNonZeroAddress } from '../../validate.ts'
import { reportsMultiTokenPool } from '../contracts.ts'
import { type PlannerContext, type StepRun, readsOf } from './context.ts'

/** The guard options every step's op takes, from the run's context. @internal */
export function guardsOf(ctx: PlannerContext, allowDroppingDefaultCCVs?: boolean) {
  return {
    ...(ctx.getChain && { getChain: ctx.getChain }),
    ...(ctx.remoteAttestations && { remoteAttestations: ctx.remoteAttestations }),
    ...(ctx.thresholds.minDestGasOverhead !== undefined && {
      minDestGasOverhead: ctx.thresholds.minDestGasOverhead,
    }),
    ...(ctx.thresholds.maxTransferFeeBps !== undefined && {
      maxTransferFeeBps: ctx.thresholds.maxTransferFeeBps,
    }),
    ...(allowDroppingDefaultCCVs && { allowDroppingDefaultCCVs: true }),
    ...(ctx.migrationWindowChains?.length && { migrationWindowChains: ctx.migrationWindowChains }),
    ...(ctx.confirmDropped?.length && { confirmDropped: ctx.confirmDropped }),
  }
}

/** A PCM-gated step's signer: any one of `anyOf` on the run's PCM. @internal */
export function pcmSigner(ctx: PlannerContext, anyOf: readonly string[]) {
  return { kind: 'pcm-role' as const, on: ctx.pcm.address, anyOf: [...anyOf] }
}

/**
 * The `checkLanes` step's evaluation: the lanes as configured, then as they go live (each planned
 * unpause is built: its op's guard judges the lanes it makes live).
 * @internal
 */
export async function checkThenGoingLive(
  ctx: PlannerContext,
  lanes: { tokenAddress: string; remoteChainSelector: bigint }[],
  unpauses: readonly StepRun[],
): Promise<MultiTokenPoolPlanBlock | null> {
  return (await checkLanesBlock(ctx, ctx.pool, lanes)) ?? goingLiveBlock(unpauses)
}

/**
 * The lane check of every listed lane (paused directions are the unpause's to open: only
 * configuration errors count here); any error blocks, naming the findings.
 */
export async function checkLanesBlock(
  ctx: PlannerContext,
  pool: string,
  lanes: { tokenAddress: string; remoteChainSelector: bigint }[],
): Promise<MultiTokenPoolPlanBlock | null> {
  const check = new CheckMultiTokenPoolLane()
  const failed: MultiTokenPoolLaneFinding[] = []
  for (const l of lanes) {
    const r = await check.query(ctx.chain, {
      poolAddress: pool,
      ...l,
      expectOpen: [],
      ...(ctx.getChain && { getChain: ctx.getChain }),
      ...(ctx.remoteAttestations && { remoteAttestations: ctx.remoteAttestations }),
      ...(ctx.thresholds.minDestGasOverhead !== undefined && {
        minDestGasOverhead: ctx.thresholds.minDestGasOverhead,
      }),
      ...(ctx.thresholds.maxTransferFeeBps !== undefined && {
        maxTransferFeeBps: ctx.thresholds.maxTransferFeeBps,
      }),
      ...(ctx.migrationWindowChains?.length && {
        migrationWindowChains: ctx.migrationWindowChains,
      }),
    })
    failed.push(...r.findings.filter((f) => f.severity === 'error'))
  }
  if (!failed.length) return null
  return {
    reason: `the lane check refuses ${failed.length} finding(s): ${failed
      .map((f) => `${f.check} on ${f.tokenAddress} → ${f.remoteChainSelector}: ${f.reason}`)
      .join('; ')}`,
  }
}

/**
 * The planned unpauses, built without sending: a refusal of an unpause's guard (a lane it would make
 * live outbound with a finding) is the check's block, before the run attempts it.
 */
async function goingLiveBlock(runs: readonly StepRun[]): Promise<MultiTokenPoolPlanBlock | null> {
  for (const run of runs)
    try {
      await run.generate(undefined)
    } catch (err) {
      if (!(err instanceof CCTParamsInvalidError)) throw err
      return {
        reason: `lifting this run's pause would refuse: ${String(err.context.reason)}`,
      }
    }
  return null
}

/** Two remote token spellings of the same address (EVM remotes compare checksummed). */
export function sameRemote(a: string, b: string): boolean {
  try {
    return getAddress(a) === getAddress(b)
  } catch {
    return a === b
  }
}

/** All blocks as one (the engine merges the rest). */
export function mergeAll(blocks: MultiTokenPoolPlanBlock[]): MultiTokenPoolPlanBlock {
  return blocks.length === 1
    ? blocks[0]!
    : {
        reason: blocks.map((b) => b.reason).join(' | '),
        steps: blocks.flatMap((b) => b.steps ?? []),
      }
}

/**
 * A lane list (`evm.confirmClosing` and the close attestations), parsed: each lane's token address
 * and bigint chain selector.
 * @throws {@link CCTParamsInvalidError} naming the entry
 * @internal
 */
export function parseConfirmClosing(
  operation: string,
  list: readonly MultiTokenPoolLaneKey[] | undefined,
  param = 'evm.confirmClosing',
): MultiTokenPoolLaneKey[] {
  if (list !== undefined && !Array.isArray(list))
    throw new CCTParamsInvalidError(operation, param, 'must be an array')
  return (list ?? []).map((l, i) => {
    validateNonZeroAddress(operation, `${param}[${i}].tokenAddress`, l.tokenAddress)
    if (typeof l.remoteChainSelector !== 'bigint')
      throw new CCTParamsInvalidError(
        operation,
        `${param}[${i}].remoteChainSelector`,
        'must be a bigint',
      )
    return { tokenAddress: getAddress(l.tokenAddress), remoteChainSelector: l.remoteChainSelector }
  })
}

/** The lane keys of confirmed lanes. @internal */
export const confirmedLanes = (lanes: readonly MultiTokenPoolLaneKey[]) =>
  new Set(lanes.map((l) => laneKey(l.tokenAddress, l.remoteChainSelector)))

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
export async function readRemoteStop(
  ctx: PlannerContext,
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
    const view = await readsOf(ctx).remoteLane(remote, {
      poolAddress: pool,
      tokenAddress: lane.remoteToken,
      remoteChainSelector: self,
    })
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

/**
 * The block of a lane's remote-stop wait (pure): none once stopped, or once an unread remote is
 * attested (`evm.confirmRemoteOutboundStopped`, accepted only where the read is impossible).
 * @internal
 */
export function remoteStopBlockOf(
  stop: RemoteStop,
  lane: MultiTokenPoolLaneKey,
  attested: boolean,
): MultiTokenPoolPlanBlock | null {
  if ('stopped' in stop)
    return stop.stopped
      ? null
      : {
          reason: `${stop.reason}: stop it there first (pause or stop its outbound lane), so no new message strands here`,
          remoteChainSelector: lane.remoteChainSelector,
        }
  if (stop.attestable && attested) return null
  return {
    reason: stop.attestable
      ? `the remote side of ${lane.tokenAddress} → ${lane.remoteChainSelector} is not read (${stop.unread}): stop it there, then list the lane in evm.confirmRemoteOutboundStopped`
      : `the remote side of ${lane.tokenAddress} → ${lane.remoteChainSelector} is not read (${stop.unread}); an EVM remote is read, never attested: pass getChain`,
    remoteChainSelector: lane.remoteChainSelector,
  }
}

/**
 * Refuses the other family's options on EVM before any RPC (design addendum §6): the `solana` block
 * and the Solana fee `payer` (an EVM step is paid by its actor).
 * @throws {@link CCTParamsInvalidError} naming the field
 * @internal
 */
export function refuseSolanaOptions(operation: string, params: object, at = ''): void {
  if ((params as { solana?: unknown }).solana !== undefined)
    throw new CCTParamsInvalidError(operation, `${at}solana`, 'is a Solana option: use evm on EVM')
  if ((params as { payer?: unknown }).payer !== undefined)
    throw new CCTParamsInvalidError(
      operation,
      `${at}payer`,
      'is a Solana option (the fee payer): an EVM step is paid by its actor',
    )
}
