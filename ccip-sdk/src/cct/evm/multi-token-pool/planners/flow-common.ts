/**
 * What the three EVM planners' expansions share: the guard options every step's op takes, the PCM
 * signer, the lane check step's evaluation (as configured, then as the planned unpauses make the
 * lanes live), and small helpers.
 *
 * @packageDocumentation
 */

import { getAddress } from 'ethers'

import { EVMChain } from '../../../../evm/index.ts'
import { CCTParamsInvalidError } from '../../../errors.ts'
import type {
  MultiTokenPoolLaneFinding,
  MultiTokenPoolLaneKey,
  MultiTokenPoolPlanBlock,
} from '../../../multi-token-pool.ts'
import {
  CheckMultiTokenPoolLane,
  GetMultiTokenPoolLane,
} from '../../pool-config-manager/operations/index.ts'
import { laneKey } from '../../pool-config-manager/projection.ts'
import { readContractTypeOrNull } from '../../query.ts'
import { validateNonZeroAddress } from '../../validate.ts'
import { reportsMultiTokenPool } from '../contracts.ts'
import type { PlannerContext, StepRun } from './context.ts'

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
 * `evm.confirmClosing`, parsed: each lane's token address and bigint chain selector.
 * @throws {@link CCTParamsInvalidError} naming the entry
 * @internal
 */
export function parseConfirmClosing(
  operation: string,
  list: readonly MultiTokenPoolLaneKey[] | undefined,
): MultiTokenPoolLaneKey[] {
  if (list !== undefined && !Array.isArray(list))
    throw new CCTParamsInvalidError(operation, 'evm.confirmClosing', 'must be an array')
  return (list ?? []).map((l, i) => {
    validateNonZeroAddress(operation, `evm.confirmClosing[${i}].tokenAddress`, l.tokenAddress)
    if (typeof l.remoteChainSelector !== 'bigint')
      throw new CCTParamsInvalidError(
        operation,
        `evm.confirmClosing[${i}].remoteChainSelector`,
        'must be a bigint',
      )
    return { tokenAddress: getAddress(l.tokenAddress), remoteChainSelector: l.remoteChainSelector }
  })
}

/** The lane keys of confirmed lanes. @internal */
export const confirmedLanes = (lanes: readonly MultiTokenPoolLaneKey[]) =>
  new Set(lanes.map((l) => laneKey(l.tokenAddress, l.remoteChainSelector)))

/**
 * The remote stop of one lane: an EVM multi-token pool remote is read (its lane back paused or
 * stopped outbound); any other remote, or one `getChain` does not serve, needs the lane in
 * `evm.confirmClosing` (the caller attests the stop). A remote lane back that is not `ok` (paused,
 * or missing a record such as its connection) cannot send.
 * @internal
 */
export async function remoteStopBlock(
  ctx: PlannerContext,
  {
    lane,
    remoteToken,
    remotePools,
    confirmed,
  }: {
    lane: MultiTokenPoolLaneKey
    remoteToken: string | null
    remotePools: string[]
    confirmed: boolean
  },
): Promise<MultiTokenPoolPlanBlock | null> {
  const c = lane.remoteChainSelector
  const remote = ctx.getChain && (await ctx.getChain(c).catch(() => undefined))
  if (remote instanceof EVMChain && remoteToken) {
    for (const pool of remotePools) {
      const type = await readContractTypeOrNull(remote, pool)
      if (type === null || !reportsMultiTokenPool(type)) continue
      const back = await new GetMultiTokenPoolLane().query(remote, {
        poolAddress: pool,
        tokenAddress: remoteToken,
        remoteChainSelector: ctx.chain.network.chainSelector,
      })
      if (back.outboundStatus.status === 'ok' && !back.stopped.outbound)
        return {
          reason: `the remote side of ${lane.tokenAddress} → ${c} still sends toward this chain (pool ${pool}): stop it there first (pause or stop its outbound lane), so no new message strands here`,
          remoteChainSelector: c,
        }
    }
    return null
  }
  return confirmed
    ? null
    : {
        reason: `the remote side of ${lane.tokenAddress} → ${c} is not read (pass getChain for an EVM multi-token pool remote; any other remote: stop it there, then list the lane in evm.confirmClosing)`,
        remoteChainSelector: c,
      }
}
