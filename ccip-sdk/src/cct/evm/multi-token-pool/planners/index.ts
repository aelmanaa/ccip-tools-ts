/**
 * The shared planners of `EVMTokenManager` (A16, design addendum rev 3): each in its plan, unsigned
 * and signed form, built from the E3-E9 ops on the shared engine.
 *
 * @packageDocumentation
 */

import { getAddress } from 'ethers'

import type { EVMChain } from '../../../../evm/index.ts'
import { CCTParamsInvalidError } from '../../../errors.ts'
import { parseLandedStepIds, parseRunId } from '../../../multi-token-pool-plan-engine.ts'
import type { MultiTokenPoolPlanOptions } from '../../../multi-token-pool.ts'
import type { EVMExecuteParams } from '../../operation.ts'
import { resolvePoolConfigManagerTarget } from '../../pool-config-manager/contracts.ts'
import { validateAddress } from '../../validate.ts'
import type { Expansion, PlannerContext } from './context.ts'
import { expandEnablement, parseEnablement } from './enable-chain.ts'
import { expandOnboarding, parseOnboarding } from './onboard.ts'
import { expandRemoval, parseRemoval } from './remove-token.ts'
import { type RunOptions, executeFlow, generateFlow, planFlow, walletAddressOf } from './run.ts'
import type {
  EVMMultiTokenPoolPlan,
  EnableMultiTokenPoolChainParams,
  ExecuteMultiTokenPoolPlanResult,
  GenerateMultiTokenPoolPlanResult,
  MultiTokenPoolChainEnablementStepName,
  MultiTokenPoolTokenOnboardingStepName,
  MultiTokenPoolTokenRemovalStepName,
  OnboardMultiTokenPoolTokensParams,
  RemoveMultiTokenPoolTokenParams,
} from './types.ts'

/** The plan options and thresholds every EVM planner takes. */
type CommonParams = MultiTokenPoolPlanOptions & {
  poolAddress: string
  sender?: string
  minDestGasOverhead?: number
  maxTransferFeeBps?: number
}

/** Builds the run context of one planner call (the PCM is the pool's). */
async function contextOf(
  operation: string,
  chain: EVMChain,
  params: CommonParams,
  actor: string,
): Promise<{ ctx: PlannerContext; options: RunOptions }> {
  if (
    params.maxReadySteps !== undefined &&
    (!Number.isInteger(params.maxReadySteps) || params.maxReadySteps < 1)
  )
    throw new CCTParamsInvalidError(operation, 'maxReadySteps', 'must be a positive integer')
  const pool = getAddress(params.poolAddress)
  const { address, version } = await resolvePoolConfigManagerTarget(chain, { poolAddress: pool })
  return {
    ctx: {
      operation,
      chain,
      pool,
      pcm: { address: getAddress(address), version },
      actor,
      ...(params.actors && { actors: params.actors }),
      ...(params.getChain && { getChain: params.getChain }),
      ...(params.remoteAttestations && { remoteAttestations: params.remoteAttestations }),
      thresholds: {
        ...(params.minDestGasOverhead !== undefined && {
          minDestGasOverhead: params.minDestGasOverhead,
        }),
        ...(params.maxTransferFeeBps !== undefined && {
          maxTransferFeeBps: params.maxTransferFeeBps,
        }),
      },
      landed: parseLandedStepIds(operation, params.landedStepIds),
      runId: parseRunId(operation, params.runId),
    },
    options: {
      ...(params.pendingStepHashes && { pendingStepHashes: params.pendingStepHashes }),
      ...(params.maxReadySteps !== undefined && { maxReadySteps: params.maxReadySteps }),
      ...(params.onStep && { onStep: params.onStep }),
      ...(params.signal && { signal: params.signal }),
    },
  }
}

/** A flow: how to parse its params and expand them from one state read. */
type Flow<Name extends string, P extends CommonParams> = {
  name: string
  parse(params: P): (ctx: PlannerContext) => Promise<Expansion<Name>>
}

/** The three forms of one flow. */
function forms<Name extends string, P extends CommonParams>(flow: Flow<Name, P>) {
  const prepare = async (chain: EVMChain, params: P, actor: string) => {
    const expandWith = flow.parse(params)
    const { ctx, options } = await contextOf(flow.name, chain, params, actor)
    return { ctx, options, expand: () => expandWith(ctx) }
  }
  const unsignedActor = (params: P) => {
    if (params.sender === undefined) return ''
    validateAddress(flow.name, 'sender', params.sender)
    return getAddress(params.sender)
  }
  return {
    async plan(chain: EVMChain, params: P): Promise<EVMMultiTokenPoolPlan<Name>> {
      const { ctx, options, expand } = await prepare(chain, params, unsignedActor(params))
      return planFlow(ctx, expand, options)
    },
    async generate(chain: EVMChain, params: P): Promise<GenerateMultiTokenPoolPlanResult<Name>> {
      const { ctx, options, expand } = await prepare(chain, params, unsignedActor(params))
      return generateFlow(ctx, expand, options)
    },
    async execute(
      chain: EVMChain,
      params: EVMExecuteParams<P>,
    ): Promise<ExecuteMultiTokenPoolPlanResult<Name>> {
      const wallet = await walletAddressOf(params.wallet)
      const { wallet: w, ...rest } = params
      const { ctx, options, expand } = await prepare(chain, rest as unknown as P, wallet)
      return executeFlow(ctx, expand, options, w)
    },
  }
}

const onboarding: Flow<MultiTokenPoolTokenOnboardingStepName, OnboardMultiTokenPoolTokensParams> = {
  name: 'onboardMultiTokenPoolTokens',
  parse(params) {
    const parsed = parseOnboarding(this.name, params)
    return (ctx) => expandOnboarding(ctx, parsed)
  },
}

const chainEnablement: Flow<
  MultiTokenPoolChainEnablementStepName,
  EnableMultiTokenPoolChainParams
> = {
  name: 'enableMultiTokenPoolChain',
  parse(params) {
    const parsed = parseEnablement(this.name, params)
    return (ctx) => expandEnablement(ctx, parsed)
  },
}

const tokenRemoval: Flow<MultiTokenPoolTokenRemovalStepName, RemoveMultiTokenPoolTokenParams> = {
  name: 'removeMultiTokenPoolToken',
  parse(params) {
    const parsed = parseRemoval(this.name, params)
    return (ctx) => expandRemoval(ctx, parsed)
  },
}

/** The shared planners, by flow; the facade on `EVMTokenManager` delegates here. @internal */
export const EVM_MULTI_TOKEN_POOL_PLANNERS = {
  onboarding: forms(onboarding),
  chainEnablement: forms(chainEnablement),
  tokenRemoval: forms(tokenRemoval),
} as const

export type * from './types.ts'
export {
  MULTI_TOKEN_POOL_CHAIN_ENABLEMENT_STEPS,
  MULTI_TOKEN_POOL_TOKEN_ONBOARDING_STEPS,
  MULTI_TOKEN_POOL_TOKEN_REMOVAL_STEPS,
} from './types.ts'
export {
  type SafeOtherActorSteps,
  type SafeTransactionBatch,
  type SafeTransactionCall,
  type ToSafeTransactionsParams,
  type ToSafeTransactionsResult,
  toSafeTransactions,
} from './safe.ts'
