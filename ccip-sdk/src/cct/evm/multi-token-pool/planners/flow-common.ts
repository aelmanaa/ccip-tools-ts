/**
 * What the three EVM planners' expansions share: the guard options every step's op takes, the PCM
 * signer, the lane check step's evaluation (as configured, then as the planned unpauses make the
 * lanes live), and small helpers.
 *
 * @packageDocumentation
 */

import { getAddress } from 'ethers'

import { CCTParamsInvalidError } from '../../../errors.ts'
import type {
  MultiTokenPoolLaneFinding,
  MultiTokenPoolPlanBlock,
} from '../../../multi-token-pool.ts'
import { CheckMultiTokenPoolLane } from '../../pool-config-manager/operations/index.ts'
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
