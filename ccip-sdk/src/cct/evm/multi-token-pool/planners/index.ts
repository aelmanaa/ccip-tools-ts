/**
 * The shared planners of `EVMTokenManager` (A16, design addendum rev 3): each in its plan, unsigned
 * and signed form, built from the E3-E9 ops on the shared engine.
 *
 * @packageDocumentation
 */

import { ZeroAddress, getAddress, isHexString } from 'ethers'

import type { EVMChain } from '../../../../evm/index.ts'
import { CCTParamsInvalidError } from '../../../errors.ts'
import {
  parseLandedStepIds,
  parseLandedTxHashes,
  parseRunId,
} from '../../../multi-token-pool-plan-engine.ts'
import type { MultiTokenPoolPlanOptions } from '../../../multi-token-pool.ts'
import type { EVMExecuteParams } from '../../operation.ts'
import { resolvePoolConfigManagerTarget } from '../../pool-config-manager/contracts.ts'
import { validateMultiTokenPoolGuardOptions } from '../../pool-config-manager/guards.ts'
import { validateAddress } from '../../validate.ts'
import { MultiTokenPoolVersion } from '../contracts.ts'
import {
  type MultiTokenPoolStackFinding,
  GetMultiTokenPoolStack,
} from '../operations/get-multi-token-pool-stack.ts'
import { expandLaneClosure, parseLaneClosure } from './close-lane.ts'
import type { Expansion, PlannerContext } from './context.ts'
import { expandStack, parseStack } from './deploy-stack.ts'
import { expandEnablement, parseEnablement } from './enable-chain.ts'
import { expandMigration, parseMigration } from './migrate.ts'
import { expandOnboarding, parseOnboarding } from './onboard.ts'
import { expandRemoval, parseRemoval } from './remove-token.ts'
import { expandReplacement, parseReplacement } from './replace-pcm.ts'
import { type RunOptions, executeFlow, generateFlow, planFlow, walletAddressOf } from './run.ts'
import { expandDataProvider, parseDataProvider } from './set-provider.ts'
import type {
  CloseMultiTokenPoolLaneParams,
  DeployMultiTokenPoolStackParams,
  EVMMultiTokenPoolPlan,
  EnableMultiTokenPoolChainParams,
  ExecuteMultiTokenPoolPlanResult,
  GenerateMultiTokenPoolPlanResult,
  MigrateTokenPoolToMultiTokenPoolParams,
  MultiTokenPoolChainEnablementStepName,
  MultiTokenPoolDataProviderStepName,
  MultiTokenPoolLaneClosureStepName,
  MultiTokenPoolMigrationStepName,
  MultiTokenPoolStackAddresses,
  MultiTokenPoolStackDeploymentStepName,
  MultiTokenPoolTokenOnboardingStepName,
  MultiTokenPoolTokenRemovalStepName,
  OnboardMultiTokenPoolTokensParams,
  PoolConfigManagerReplacementStepName,
  RemoveMultiTokenPoolTokenParams,
  ReplacePoolConfigManagerParams,
  SetMultiTokenPoolTokenDataProviderParams,
} from './types.ts'

/** The plan options and thresholds every EVM planner takes. */
type CommonParams = MultiTokenPoolPlanOptions & {
  poolAddress?: string
  sender?: string
  minDestGasOverhead?: number
  maxTransferFeeBps?: number
}

/** The pool and the PCM a run acts on (the id anchor of its steps). */
type Target = (
  chain: EVMChain,
  params: CommonParams,
  actor: string,
) => Promise<Pick<PlannerContext, 'pool' | 'pcm'>>

/** The pool's run: the pool named by `poolAddress`, and its PCM. */
const poolTarget: Target = async (chain, params) => {
  const pool = getAddress(params.poolAddress!)
  const { address, version } = await resolvePoolConfigManagerTarget(chain, { poolAddress: pool })
  return { pool, pcm: { address: getAddress(address), version } }
}

/**
 * The stack deployment's run: no pool exists yet, so its steps are anchored on the deployer
 * (`stack-<deployer>`), stable while the contracts appear; the PCM is unused by the flow.
 */
const stackTarget: Target = async (_chain, params, actor) => {
  // the deployer, whoever runs the plan (`newOwner` passes `deployer`): one id per step for both
  // actors (E12 review M2)
  const { deployer } = params as { deployer?: string }
  return {
    pool: `stack-${deployer ? getAddress(deployer) : actor}`,
    pcm: { address: ZeroAddress, version: MultiTokenPoolVersion.V2_1_0_DEV },
  }
}

/** Builds the run context of one planner call (the PCM is the pool's). */
async function contextOf(
  operation: string,
  chain: EVMChain,
  params: CommonParams,
  actor: string,
  target: Target = poolTarget,
): Promise<{ ctx: PlannerContext; options: RunOptions }> {
  if (
    params.maxReadySteps !== undefined &&
    (!Number.isInteger(params.maxReadySteps) || params.maxReadySteps < 1)
  )
    throw new CCTParamsInvalidError(operation, 'maxReadySteps', 'must be a positive integer')
  // the caller's security confirmations, passed through to every step's op (A32)
  const evm = ((params as { evm?: Record<string, unknown> }).evm ?? {}) as Record<string, unknown>
  const confirmations = {
    ...(evm.confirmSecurityChanges !== undefined && {
      confirmSecurityChanges: evm.confirmSecurityChanges,
    }),
    ...(evm.confirmInboundDrained !== undefined && {
      confirmInboundDrained: evm.confirmInboundDrained,
    }),
    ...(evm.confirmAllowListChanges !== undefined && {
      confirmAllowListChanges: evm.confirmAllowListChanges,
    }),
  }
  validateMultiTokenPoolGuardOptions(operation, 'evm.', confirmations)
  const landedTx = parseLandedTxHashes(operation, params.landedTxHashes)
  for (const [id, tx] of landedTx)
    if (!isHexString(tx, 32))
      throw new CCTParamsInvalidError(
        operation,
        `landedTxHashes.${id}`,
        'must be a 32-byte transaction hash',
      )
  const { pool, pcm } = await target(chain, params, actor)
  return {
    ctx: {
      ...(confirmations.confirmSecurityChanges?.length && {
        confirmSecurityChanges: confirmations.confirmSecurityChanges,
      }),
      ...(confirmations.confirmInboundDrained?.length && {
        confirmInboundDrained: confirmations.confirmInboundDrained,
      }),
      ...(confirmations.confirmAllowListChanges?.length && {
        confirmAllowListChanges: confirmations.confirmAllowListChanges,
      }),
      operation,
      chain,
      pool,
      pcm,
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
      // a step landed by a named transaction counts as landed too
      landed: new Set([...parseLandedStepIds(operation, params.landedStepIds), ...landedTx.keys()]),
      ...(landedTx.size && { landedTx }),

      runId: parseRunId(operation, params.runId),
    },
    options: {
      ...(params.pendingStepHashes && { pendingStepHashes: params.pendingStepHashes }),
      ...(params.maxReadySteps !== undefined && { maxReadySteps: params.maxReadySteps }),
      ...(params.onStep && { onStep: params.onStep }),
      ...(params.signal && { signal: params.signal }),
      ...((params as { confirmTimeoutMs?: number }).confirmTimeoutMs !== undefined && {
        confirmTimeoutMs: (params as { confirmTimeoutMs?: number }).confirmTimeoutMs,
      }),
    },
  }
}

/** A flow: how to parse its params and expand them from one state read. */
type Flow<Name extends string, P extends CommonParams> = {
  name: string
  /** What the run acts on; the pool named by `poolAddress` by default. */
  target?: Target
  parse(params: P): (ctx: PlannerContext) => Promise<Expansion<Name>>
}

/** The three forms of one flow. */
function forms<Name extends string, P extends CommonParams>(flow: Flow<Name, P>) {
  const prepare = async (chain: EVMChain, params: P, actor: string) => {
    const expandWith = flow.parse(params)
    const { ctx, options } = await contextOf(flow.name, chain, params, actor, flow.target)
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
      // the flow reads its own fields only: the wallet travels to the steps, never into a plan
      const { ctx, options, expand } = await prepare(chain, params, wallet)
      return executeFlow(ctx, expand, options, params.wallet)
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

const laneClosure: Flow<MultiTokenPoolLaneClosureStepName, CloseMultiTokenPoolLaneParams> = {
  name: 'closeMultiTokenPoolLane',
  parse(params) {
    const parsed = parseLaneClosure(this.name, params)
    return (ctx) => expandLaneClosure(ctx, parsed)
  },
}

const pcmReplacement: Flow<PoolConfigManagerReplacementStepName, ReplacePoolConfigManagerParams> = {
  name: 'replacePoolConfigManager',
  parse(params) {
    const parsed = parseReplacement(this.name, params)
    return (ctx) => expandReplacement(ctx, parsed)
  },
}

const migration: Flow<MultiTokenPoolMigrationStepName, MigrateTokenPoolToMultiTokenPoolParams> = {
  name: 'migrateTokenPoolToMultiTokenPool',
  parse(params) {
    const parsed = parseMigration(this.name, params)
    return (ctx) => expandMigration(ctx, parsed)
  },
}

const stackDeployment: Flow<
  MultiTokenPoolStackDeploymentStepName,
  DeployMultiTokenPoolStackParams
> = {
  name: 'deployMultiTokenPoolStack',
  target: stackTarget,
  parse(params) {
    const parsed = parseStack(this.name, params)
    return (ctx) => expandStack(ctx, parsed)
  },
}

/**
 * The stack's audit once its pool exists (`getMultiTokenPoolStack`). A failed read after a run never
 * loses the run's result (E12 re-check N2): the steps, the run id and the addresses come back, and
 * the audit is reported unread.
 * @internal
 */
export async function stackAudit(
  deployed: MultiTokenPoolStackAddresses,
  read: (pool: string) => Promise<MultiTokenPoolStackFinding[]>,
): Promise<{ stackFindings?: MultiTokenPoolStackFinding[]; stackAuditError?: string }> {
  if (!deployed.pool) return { stackFindings: [] }
  try {
    return { stackFindings: await read(deployed.pool) }
  } catch (err) {
    return {
      stackAuditError: `the stack audit (getMultiTokenPoolStack on ${deployed.pool}) could not be read: ${err instanceof Error ? err.message : String(err)}; read it again with getMultiTokenPoolStack`,
    }
  }
}

/**
 * The stack deployment's three forms, each result carrying the stack's addresses as the last
 * expansion found them (E12 review m4: one discovery, at the plan's block).
 */
function stackForms() {
  /** One call's forms, keeping the last expansion's addresses. */
  const call = () => {
    let deployed: MultiTokenPoolStackAddresses = {}
    const f = forms<MultiTokenPoolStackDeploymentStepName, DeployMultiTokenPoolStackParams>({
      ...stackDeployment,
      parse(params) {
        const parsed = parseStack(stackDeployment.name, params)
        return async (ctx) => {
          const e = await expandStack(ctx, parsed)
          deployed = e.deployed
          return e
        }
      },
    })
    return { f, deployed: () => deployed }
  }
  /**
   * The stack's audit once its pool exists (`getMultiTokenPoolStack`: e.g. ZERO_ADMIN_DELAY,
   * OWNER_MISMATCH), so the caller sees it with the plan (E12 review m7).
   */
  const audit = (chain: EVMChain, deployed: MultiTokenPoolStackAddresses) =>
    stackAudit(
      deployed,
      async (pool) =>
        (await new GetMultiTokenPoolStack().query(chain, { poolAddress: pool })).findings,
    )
  const finish = async <R extends object>(
    chain: EVMChain,
    r: R,
    deployed: MultiTokenPoolStackAddresses,
  ) => ({ ...r, deployed, ...(await audit(chain, deployed)) })
  return {
    async plan(chain: EVMChain, params: DeployMultiTokenPoolStackParams) {
      const c = call()
      const r = await c.f.plan(chain, params)
      return finish(chain, r, c.deployed())
    },
    async generate(chain: EVMChain, params: DeployMultiTokenPoolStackParams) {
      const c = call()
      const r = await c.f.generate(chain, params)
      return finish(chain, r, c.deployed())
    },
    async execute(chain: EVMChain, params: EVMExecuteParams<DeployMultiTokenPoolStackParams>) {
      const c = call()
      const r = await c.f.execute(chain, params)
      return finish(chain, r, c.deployed())
    },
  }
}

const dataProvider: Flow<
  MultiTokenPoolDataProviderStepName,
  SetMultiTokenPoolTokenDataProviderParams
> = {
  name: 'setMultiTokenPoolTokenDataProvider',
  parse(params) {
    const parsed = parseDataProvider(this.name, params)
    return (ctx) => expandDataProvider(ctx, parsed)
  },
}

/** The EVM-only planners (no Solana counterpart: design addendum §8), by flow. @internal */
export const EVM_ONLY_MULTI_TOKEN_POOL_PLANNERS = {
  laneClosure: forms(laneClosure),
  pcmReplacement: forms(pcmReplacement),
  migration: forms(migration),
  stackDeployment: stackForms(),
  dataProvider: forms(dataProvider),
} as const

/** The shared planners, by flow; the facade on `EVMTokenManager` delegates here. @internal */
export const EVM_MULTI_TOKEN_POOL_PLANNERS = {
  onboarding: forms(onboarding),
  chainEnablement: forms(chainEnablement),
  tokenRemoval: forms(tokenRemoval),
} as const

export type * from './types.ts'
export {
  MULTI_TOKEN_POOL_CHAIN_ENABLEMENT_STEPS,
  MULTI_TOKEN_POOL_DATA_PROVIDER_STEPS,
  MULTI_TOKEN_POOL_LANE_CLOSURE_STEPS,
  MULTI_TOKEN_POOL_MIGRATION_STEPS,
  MULTI_TOKEN_POOL_STACK_DEPLOYMENT_STEPS,
  MULTI_TOKEN_POOL_TOKEN_ONBOARDING_STEPS,
  MULTI_TOKEN_POOL_TOKEN_REMOVAL_STEPS,
  POOL_CONFIG_MANAGER_REPLACEMENT_STEPS,
} from './types.ts'
export {
  type SafeOtherActorSteps,
  type SafeTransactionBatch,
  type SafeTransactionCall,
  type ToSafeTransactionsParams,
  type ToSafeTransactionsResult,
  toSafeTransactions,
} from './safe.ts'
