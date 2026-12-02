/**
 * The three entry points every EVM planner shares: the plan from chain state, the unsigned build of
 * every ready step, and the signed run that lands step after step and re-plans after each one. Each
 * flow supplies only its expansion (state read → steps); the family-neutral half (virtual steps,
 * actor holds, ready selection, the signed loop) is the shared engine's.
 *
 * @packageDocumentation
 */

import { getAddress, isError } from 'ethers'

import { CCIPError, CCIPWalletInvalidError } from '../../../../errors/index.ts'
import type { UnsignedEVMTx } from '../../../../evm/types.ts'
import { CCTParamsInvalidError, CCTTxNotConfirmedError } from '../../../errors.ts'
import { evaluateExpansion, runSignedPlan } from '../../../multi-token-pool-plan-engine.ts'
import type {
  MultiTokenPoolExecutedStep,
  MultiTokenPoolLaneFinding,
} from '../../../multi-token-pool.ts'
import {
  type MultiTokenPoolFollowUp,
  MULTI_TOKEN_POOL_GAS_MARGIN_PERCENT,
} from '../write-operation.ts'
import type { Expansion, LandedStep, PlannerContext, StepSpec } from './context.ts'
import type {
  EVMMultiTokenPoolPlan,
  ExecuteMultiTokenPoolPlanResult,
  ExecutedMultiTokenPoolStep,
  GenerateMultiTokenPoolPlanResult,
} from './types.ts'

/** The plan options the runner reads. @internal */
export type RunOptions = {
  pendingStepHashes?: Record<string, string>
  maxReadySteps?: number
  onStep?: (step: MultiTokenPoolExecutedStep) => void | Promise<void>
  signal?: AbortSignal
  /** Each step's confirmation wait, in ms (signed path); the operations' default otherwise. */
  confirmTimeoutMs?: number
}

/** One evaluated plan: the remaining specs, the ready ones and the block. @internal */
export type EvaluatedPlan<Name extends string> = {
  plan: EVMMultiTokenPoolPlan<Name>
  specs: StepSpec<Name>[]
  ready: StepSpec<Name>[]
}

/**
 * Expands, then runs the engine's evaluation (virtual steps, actor holds, ready selection, merged
 * blocks) and adds the plan's findings.
 * @param walletActor - On the signed path: steps of any other actor are held, with an actor block.
 * @internal
 */
export async function evaluatePlan<Name extends string>(
  ctx: PlannerContext,
  expand: () => Promise<Expansion<Name>>,
  options: RunOptions,
  walletActor?: string,
): Promise<EvaluatedPlan<Name>> {
  const expansion = await expand()
  const { plan, specs, ready } = await evaluateExpansion<Name, StepSpec<Name>>(
    expansion,
    options,
    ctx.runId,
    walletActor,
  )
  return {
    plan: { ...plan, findings: expansion.findings } as EVMMultiTokenPoolPlan<Name>,
    specs,
    ready,
  }
}

/** The plan getter: remaining steps, ready selection and block; builds nothing. @internal */
export async function planFlow<Name extends string>(
  ctx: PlannerContext,
  expand: () => Promise<Expansion<Name>>,
  options: RunOptions,
): Promise<EVMMultiTokenPoolPlan<Name>> {
  return (await evaluatePlan(ctx, expand, options)).plan
}

/**
 * The unsigned path: plans, then builds every ready step with its own op on current state, as the
 * step's actor. Ready steps commute, so they may land in any order or in one Safe MultiSend.
 * @internal
 */
export async function generateFlow<Name extends string>(
  ctx: PlannerContext,
  expand: () => Promise<Expansion<Name>>,
  options: RunOptions,
): Promise<GenerateMultiTokenPoolPlanResult<Name>> {
  const { plan, ready } = await evaluatePlan(ctx, expand, options)
  const built: GenerateMultiTokenPoolPlanResult<Name>['ready'] = []
  const findings = [...plan.findings]
  for (const spec of ready) {
    const b = await spec.run!.generate(spec.step.signer.address).catch((err: unknown) => {
      throw actorRemedy(ctx, spec, err)
    })
    const txs = b.transaction.transactions
    const each = await estimateEach(ctx, spec.step.signer.address, txs)
    const gas = each?.reduce((a, g) => a + g, 0n)
    // each call carries a limit, as the signed path and toSafeTransactions do (P6-E1: a wallet's own
    // estimate ran out of gas): the larger of the step's and a fresh estimate, plus the MTTP margin;
    // a limit the builder set is kept; a failed estimate leaves it unset, so the revert surfaces
    const prior = txs.length === 1 ? spec.step.estimate?.gas : undefined
    const transactions = txs.map((tx, i) =>
      tx.gasLimit != null || !each
        ? tx
        : {
            ...tx,
            gasLimit:
              ((prior !== undefined && prior > each[i]! ? prior : each[i]!) *
                MULTI_TOKEN_POOL_GAS_MARGIN_PERCENT) /
              100n,
          },
    )
    built.push({
      step: {
        ...spec.step,
        estimate: {
          ...spec.step.estimate,
          transactions: txs.length,
          ...(gas !== undefined && { gas }),
        },
      },
      transaction: { ...b.transaction, transactions },
    })
    findings.push(...b.findings)
  }
  return { ...plan, findings, ready: built }
}

/**
 * The address a signed planner call runs as.
 * @throws {@link CCIPWalletInvalidError} if `wallet` cannot report its address
 * @internal
 */
export async function walletAddressOf(wallet: unknown): Promise<string> {
  const getter = (wallet as { getAddress?: unknown } | null)?.getAddress
  if (typeof getter !== 'function') throw new CCIPWalletInvalidError(wallet)
  return getAddress(String(await (getter as () => Promise<string>).call(wallet)))
}

/**
 * The signed path: the engine's signed loop over this flow, with the wallet landing each step it is
 * the actor of; the findings and follow-ups are gathered here.
 * @throws {@link CCIPError} once steps have started, carrying `context.executedSteps`,
 *   `context.pendingStepId` (a step whose transaction may still land) and `context.runId`
 * @internal
 */
export async function executeFlow<Name extends string>(
  ctx: PlannerContext,
  expand: () => Promise<Expansion<Name>>,
  options: RunOptions,
  wallet: unknown,
): Promise<ExecuteMultiTokenPoolPlanResult<Name>> {
  const walletActor = await walletAddressOf(wallet)
  const findings: MultiTokenPoolLaneFinding[] = []
  const followUps: MultiTokenPoolFollowUp[] = []
  const run = runSignedPlan<
    Name,
    StepSpec<Name>,
    LandedStep & { followUps: MultiTokenPoolFollowUp[] },
    EVMMultiTokenPoolPlan<Name>
  >({
    evaluate: () => evaluatePlan(ctx, expand, options, walletActor),
    // EVM reads pin to the read-after-write floor every landed write sets: nothing to drop
    refresh: () => {},
    land: async (spec) => {
      const landed = await spec.run!.execute(
        wallet,
        options.confirmTimeoutMs !== undefined
          ? { confirmTimeoutMs: options.confirmTimeoutMs }
          : {},
      )
      return { ...landed, followUps: landed.followUps ?? [] }
    },
    landed: ctx.landed,
    onPlan: (plan) => {
      for (const f of plan.findings)
        if (!findings.some((g) => g.check === f.check && g.reason === f.reason)) findings.push(f)
    },
    onLanded: (_spec, landed) => {
      // what a deploy created: the run's next expansion builds on it (E12 review M3)
      if (landed.created) ctx.created = { ...ctx.created, ...landed.created }
      findings.push(...landed.findings)
      followUps.push(...landed.followUps)
    },
    ...(options.onStep && { onStep: options.onStep }),
    ...(options.signal && { signal: options.signal }),
  })
  const { steps, blockedBy } = await run.catch((err: unknown) => {
    // the run to resume: pass this runId, and the landed steps' transactions, on the next call; a
    // step whose transaction was sent but not confirmed in time is `pendingStepId`, its hash
    // `pendingTxHash`: once it is mined, add it to landedTxHashes and resume
    if (CCIPError.isCCIPError(err)) {
      const executed = (err.context.executedSteps ?? []) as { id: string; hashes?: string[] }[]
      // only a transaction that may still land is pending: a revert, or a failure before the
      // broadcast, has no landing to wait for (M2)
      const pendingTxHash =
        err instanceof CCTTxNotConfirmedError &&
        err.context.pendingStepId !== undefined &&
        typeof err.context.txHash === 'string'
          ? err.context.txHash
          : undefined
      Object.assign(err.context, {
        runId: ctx.runId,
        // the caller's own (an earlier call of this run) with this call's: the whole run so far
        landedTxHashes: {
          ...Object.fromEntries(ctx.landedTx ?? []),
          ...Object.fromEntries(
            executed.flatMap((st) => (st.hashes?.[0] ? [[st.id, st.hashes[0]]] : [])),
          ),
        },
        ...(pendingTxHash && { pendingTxHash }),
      })
    }
    throw err
  })
  return {
    runId: ctx.runId,
    steps: steps as ExecutedMultiTokenPoolStep<Name>[],
    ...(blockedBy && { blockedBy }),
    findings,
    ...(followUps.length && { followUps }),
  }
}

/**
 * The gas each of a built step's calls takes from its actor, on current state (ready steps commute,
 * so each is estimated alone; E10 review M2): `undefined` without an actor or when a call reverts in
 * the estimate (its op's guard already judged it). Transport errors propagate.
 */
async function estimateEach(
  ctx: PlannerContext,
  from: string | undefined,
  txs: UnsignedEVMTx['transactions'],
): Promise<bigint[] | undefined> {
  if (!from) return undefined
  const each: bigint[] = []
  for (const tx of txs) {
    if (!tx.to) return undefined
    try {
      each.push(await ctx.chain.provider.estimateGas({ ...tx, from }))
    } catch (err) {
      if (isError(err, 'CALL_EXCEPTION')) return undefined
      throw err
    }
  }
  return each
}

/**
 * A step refused on its `sender` whose signer is an actor the caller did not name (it defaulted to
 * the run's actor): the refusal also names `actors` as the remedy (PX-O2). Any other error as is.
 * @internal
 */
export function actorRemedy(
  ctx: Pick<PlannerContext, 'actor'>,
  spec: Pick<StepSpec<string>, 'step'>,
  err: unknown,
): unknown {
  const { signer, name } = spec.step
  if (
    !(err instanceof CCTParamsInvalidError) ||
    err.context.param !== 'sender' ||
    !ctx.actor ||
    !signer.address ||
    getAddress(signer.address) !== getAddress(ctx.actor)
  )
    return err
  return new CCTParamsInvalidError(
    typeof err.context.operation === 'string' ? err.context.operation : name,
    'sender',
    `${typeof err.context.reason === 'string' ? err.context.reason : err.message}. Step ${name} is signed by the ${signer.kind} actor, which defaulted to sender ${ctx.actor}: name the account that holds it in actors (e.g. actors: { '${signer.kind}': '0x…' }), and its steps come back built for it`,
    { cause: err },
  )
}
