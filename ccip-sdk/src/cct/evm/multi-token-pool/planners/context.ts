/**
 * What the three EVM planners share: the parsed run context, the step spec (a plan step bound to
 * the existing op that builds it, so its guards and sealed re-checks run), the EVM resource keys of
 * `MultiTokenPoolPlanOptions`, and the step id scheme.
 *
 * @packageDocumentation
 */

import { Wallet, ZeroAddress, getAddress, isError } from 'ethers'

import type { ChainGetter } from '../../../../chain.ts'
import type { EVMChain } from '../../../../evm/index.ts'
import type { UnsignedEVMTx } from '../../../../evm/types.ts'
import {
  type PlannedStepFields,
  planStep,
  resolveActor,
} from '../../../multi-token-pool-plan-engine.ts'
import type {
  MultiTokenPoolActors,
  MultiTokenPoolInlineRemotePoolDrop,
  MultiTokenPoolLane,
  MultiTokenPoolLaneFinding,
  MultiTokenPoolLaneKey,
  MultiTokenPoolPlanBlock,
  MultiTokenPoolRemoteAttestation,
  MultiTokenPoolStepSigner,
} from '../../../multi-token-pool.ts'
import { latestBlock } from '../../mined-block.ts'
import { GetMultiTokenPoolHooksState } from '../../multi-token-pool-hooks/operations/get-multi-token-pool-hooks-state.ts'
import type { DeployResult, EVMExecuteParams, ExplorerVerificationInput } from '../../operation.ts'
import { isDataValid, readPeerProviderSide } from '../../pool-config-manager/guard-facts.ts'
import {
  GetMultiTokenPoolLane,
  GetMultiTokenPoolLaneVerifications,
} from '../../pool-config-manager/operations/index.ts'
import {
  fillProviderAnswers,
  readMultiTokenPoolRecordState,
  readProviderAnswers,
} from '../../pool-config-manager/record-state.ts'
import { readRemoteOutboundStop } from '../../pool-config-manager/remote-stop.ts'
import { readTokenAdminRegistryConfig } from '../../token-admin-registry/contracts.ts'
import { IsBurner, IsMinter } from '../../token/operations/index.ts'
import {
  type MultiTokenPoolVersion,
  multiTokenPoolHooksContract,
  readProviderPoolData,
  uidProviderContract,
} from '../contracts.ts'
import type { MultiTokenPoolFollowUp } from '../write-operation.ts'
import { readMigrationLegacy, readMigrationLegacyPool } from './legacy-reads.ts'
import { readMigrationRemote, readRemoteGasBudget, readRemoteOutboundFold } from './remote-reads.ts'
import { readStackState } from './stack-reads.ts'
import type { EVMMultiTokenPoolPlanStep, MultiTokenPoolPlannerTx } from './types.ts'

/** The parsed context of one planner call. @internal */
export type PlannerContext = {
  /** The planner's public name (error `operation`). */
  operation: string
  chain: EVMChain
  /** The multi-token pool. */
  pool: string
  /** Its PoolConfigManager. */
  pcm: { address: string; version: MultiTokenPoolVersion }
  /** The default actor: `sender` (unsigned) or the wallet (signed); `''` when neither is known. */
  actor: string
  actors?: MultiTokenPoolActors
  getChain?: ChainGetter
  remoteAttestations?: MultiTokenPoolRemoteAttestation[]
  /** Lane check thresholds every step's guards and the check step take. */
  thresholds: { minDestGasOverhead?: number; maxTransferFeeBps?: number }
  /**
   * Remote chains whose lanes may accept legacy pool data from a remote multi-token pool: set only
   * by the migration planner, for its own lanes (every step's guards and the check step take it).
   */
  migrationWindowChains?: bigint[]
  /**
   * Remote-pool drops a step's write may make (`confirmDropped` of the ops' guards): set only by the
   * migration planner, for the legacy receive it turns off once the caller confirmed the drain.
   */
  confirmDropped?: MultiTokenPoolInlineRemotePoolDrop[]
  /** The caller's `evm.confirmSecurityChanges`, passed to every step's op (never set by a planner). */
  confirmSecurityChanges?: MultiTokenPoolLaneKey[]
  /** The caller's `evm.confirmInboundDrained`, passed to every step's op. */
  confirmInboundDrained?: MultiTokenPoolLaneKey[]
  /** This run's landed step ids (`landedStepIds`, plus what the signed run landed). */
  landed: Set<string>
  /** The transaction that landed each step the caller names (`landedTxHashes`): id → hash. */
  landedTx?: Map<string, string>
  /** This run's id: every pause step id carries it, so a landed list never crosses runs. */
  runId: string
  /** The expansions' reads, each overridable (the expansion goldens inject a record state). */
  reads?: Partial<PlannerReads>
  /** What this run's landed deploys created, by key (E12 review M3): the next expansion's addresses. */
  created?: Record<string, string>
}

/**
 * The chain reads the planner expansions make beyond the chain's own methods: one table, so the
 * expansion goldens (E10 review M5) run every rule on an injected record state.
 * @internal
 */
export type PlannerReads = {
  latestBlock: (chain: EVMChain) => Promise<number>
  recordState: typeof readMultiTokenPoolRecordState
  fillProviderAnswers: typeof fillProviderAnswers
  readProviderAnswers: typeof readProviderAnswers
  isMinter: (chain: EVMChain, tokenAddress: string, account: string) => Promise<boolean>
  isBurner: (chain: EVMChain, tokenAddress: string, account: string) => Promise<boolean>
  /**
   * A token's TAR entry, each field `undefined` when unset (zero): the administrator, the proposed one
   * not yet accepted, and the pool.
   */
  registryEntry: (
    chain: EVMChain,
    registry: string,
    token: string,
    blockTag: number,
  ) => Promise<{ administrator?: string; pendingAdministrator?: string; tokenPool?: string }>
  /**
   * The pool data a token's provider adds to a send toward a chain, or why it refuses (the lane
   * guard's provider read, foreseen at plan time).
   */
  providerData: typeof readProviderPoolData
  /** A peer's provider side of a lane (A31): what it sends, and its verdict on what this lane sends. */
  peerProviderSide: typeof readPeerProviderSide
  /** Whether a provider accepts `data` arriving for a token from a chain (A31). */
  providerAccepts: (
    chain: EVMChain,
    provider: string,
    token: string,
    remoteChainSelector: bigint,
    data: string,
    blockTag: number,
  ) => Promise<boolean>
  /** Whether the remote side of a lane stopped sending toward this chain (closes, drains, A31). */
  remoteStop: typeof readRemoteOutboundStop
  /** A migration's legacy pool: its type and version. */
  migrationLegacyPool: typeof readMigrationLegacyPool
  /** A migration's legacy side (E11 review M5). */
  migrationLegacy: typeof readMigrationLegacy
  /**
   * A hooks contract's sender allowlist: the flag, its members, and whether it refuses a fresh
   * random sender (`checkAllowList` reverts), as the migration's allowlist check reads it (M2).
   */
  hooksAllowlist: (
    chain: EVMChain,
    hooks: string,
  ) => Promise<{ enabled: boolean; members: string[]; refusesStranger: boolean }>
  /** The resolved verification (hook, CCVs) of lanes of a multi-token pool, as the PCM reads it (M1). */
  laneVerifications: (
    chain: EVMChain,
    poolAddress: string,
    lanes: { tokenAddress: string; remoteChainSelector: bigint }[],
  ) => Promise<{ hook: string | null; outboundCCVs: string[]; inboundCCVs: string[] }[]>
  /** A remote side's gas budget toward this chain (D10). */
  remoteGasBudget: typeof readRemoteGasBudget
  /**
   * A transaction's receipt as the planners use it: `undefined` when the node knows the
   * transaction but it is not mined yet, `{ unknown: true }` when the node does not know it at all
   * (a typo, another chain's hash, or a transaction never sent).
   */
  receiptOf: (
    chain: EVMChain,
    txHash: string,
  ) => Promise<
    | { ok: boolean; from: string; contractAddress?: string; blockNumber: number }
    | { unknown: true }
    | undefined
  >
  /** Whether a remote side requests this chain's threshold CCVs for every amount (S11). */
  remoteOutboundFold: typeof readRemoteOutboundFold
  /** What a stack deployment expansion reads (E12 review M4). */
  stackState: typeof readStackState
  /** Where a migration's remote side stands (E11 review M5). */
  migrationRemote: typeof readMigrationRemote
  /** A remote multi-token pool's lane (the remote-stop read). */
  remoteLane: (
    remote: EVMChain,
    lane: { poolAddress: string; tokenAddress: string; remoteChainSelector: bigint },
  ) => Promise<MultiTokenPoolLane>
}

/** The live reads. @internal */
export const PLANNER_READS: PlannerReads = {
  latestBlock,
  recordState: readMultiTokenPoolRecordState,
  fillProviderAnswers,
  readProviderAnswers,
  providerData: readProviderPoolData,
  peerProviderSide: readPeerProviderSide,
  remoteStop: readRemoteOutboundStop,
  migrationRemote: readMigrationRemote,
  remoteOutboundFold: readRemoteOutboundFold,
  stackState: (...args) => readStackState(...args),
  remoteGasBudget: readRemoteGasBudget,
  receiptOf: async (chain, txHash) => {
    const r = await chain.provider.getTransactionReceipt(txHash)
    if (!r) return (await chain.provider.getTransaction(txHash)) ? undefined : { unknown: true }
    return {
      ok: r.status === 1,
      from: getAddress(r.from),
      ...(r.contractAddress && { contractAddress: getAddress(r.contractAddress) }),
      blockNumber: r.blockNumber,
    }
  },
  hooksAllowlist: async (chain, hooks) => {
    const state = await new GetMultiTokenPoolHooksState().query(chain, { hooks })
    const refusesStranger = await multiTokenPoolHooksContract(chain, hooks)
      .checkAllowList(Wallet.createRandom().address)
      .then(
        () => false,
        (err: unknown) => {
          if (isError(err, 'CALL_EXCEPTION')) return true
          throw err
        },
      )
    return {
      enabled: state.allowlistEnabled,
      members: state.allowlist.map((a) => getAddress(a)),
      refusesStranger,
    }
  },
  laneVerifications: (chain, poolAddress, lanes) =>
    new GetMultiTokenPoolLaneVerifications().query(chain, { poolAddress, lanes }),
  migrationLegacyPool: readMigrationLegacyPool,
  migrationLegacy: readMigrationLegacy,
  providerAccepts: (chain, provider, token, remoteChainSelector, data, blockTag) =>
    isDataValid(uidProviderContract(chain, provider), token, remoteChainSelector, data, {
      blockTag,
    }),
  isMinter: (chain, tokenAddress, account) =>
    new IsMinter().query(chain, { tokenAddress, account }),
  isBurner: (chain, tokenAddress, account) =>
    new IsBurner().query(chain, { tokenAddress, account }),
  remoteLane: (remote, lane) => new GetMultiTokenPoolLane().query(remote, lane),
  registryEntry: async (chain, registry, token, blockTag) => {
    const entry = await readTokenAdminRegistryConfig(chain, registry, token, { blockTag })
    const set = (a: string) => (a === ZeroAddress ? undefined : a)
    return {
      ...(set(entry.administrator) && { administrator: entry.administrator }),
      ...(set(entry.pendingAdministrator) && { pendingAdministrator: entry.pendingAdministrator }),
      ...(set(entry.tokenPool) && { tokenPool: entry.tokenPool }),
    }
  },
}

/** A run's reads: the live ones, with the context's overrides. @internal */
export const readsOf = (ctx: Pick<PlannerContext, 'reads'>): PlannerReads => ({
  ...PLANNER_READS,
  ...ctx.reads,
})

/** A built step, unsigned. @internal */
export type BuiltStep = {
  transaction: MultiTokenPoolPlannerTx
  findings: MultiTokenPoolLaneFinding[]
  followUps?: MultiTokenPoolFollowUp[]
}

/** A landed step, signed. @internal */
export type LandedStep = {
  hashes: string[]
  findings: MultiTokenPoolLaneFinding[]
  followUps?: MultiTokenPoolFollowUp[]
  created?: Record<string, string>
  /** A deploy's address, and its explorer verification input (E12 review M3). */
  contractAddress?: string
  verification?: ExplorerVerificationInput
}

/** How a step is built (unsigned, as `sender`) and landed (signed, with `wallet`). @internal */
export type StepRun = {
  generate(sender: string | undefined): Promise<BuiltStep>
  /** Signs and submits; `confirmTimeoutMs` bounds each transaction's confirmation wait. */
  execute(wallet: unknown, opts?: { confirmTimeoutMs?: number }): Promise<LandedStep>
}

/** A plan step and how it runs; `run` is absent on a virtual step (`checkLanes`, the awaits). @internal */
export type StepSpec<Name extends string> = {
  step: EVMMultiTokenPoolPlanStep<Name>
  run?: StepRun
  /** Virtual steps: the block they give while their condition does not hold. */
  evaluate?: () => Promise<MultiTokenPoolPlanBlock | null>
}

/** What a flow's expansion returns from one state read. @internal */
export type Expansion<Name extends string> = {
  specs: StepSpec<Name>[]
  blockedBy?: MultiTokenPoolPlanBlock
  findings: MultiTokenPoolLaneFinding[]
  /** The block the state was read at. */
  observedAt: bigint
}

/** The step id scheme `<network>/<pool>/<op>[/<remote>][/<chunk>]`. @internal */
export function stepId(
  ctx: PlannerContext,
  operation: string,
  ...rest: (string | bigint | number | undefined)[]
): string {
  return [
    ctx.chain.network.name,
    ctx.pool,
    operation,
    ...rest.filter((r) => r !== undefined).map(String),
  ].join('/')
}

/**
 * A step id bound to this run (`…/run-<runId>`): every step that pauses, and the unpause of that
 * pause, so `landedStepIds` kept from another run never lifts this run's pauses or theirs.
 * @internal
 */
export function runScopedId(
  ctx: PlannerContext,
  operation: string,
  ...rest: (string | bigint | number | undefined)[]
): string {
  return stepId(ctx, operation, ...rest, `run-${ctx.runId}`)
}

/** Resource keys of the EVM key scheme (`MultiTokenPoolPlanOptions`). @internal */
export const keys = {
  profile: (pcm: string, t: string) => `pcm:${pcm}:profile:${t}`,
  assign: (pcm: string, type: string, t: string) => `pcm:${pcm}:assign:${type}:${t}`,
  members: (pcm: string, type: string, policy: string) => `pcm:${pcm}:members:${type}:${policy}`,
  inline: (pcm: string, type: string, t: string, c: bigint) =>
    `pcm:${pcm}:inline:${type}:${t}:${c}`,
  policy: (pcm: string, type: string, policy: string, c: bigint) =>
    `pcm:${pcm}:policy:${type}:${policy}:${c}`,
  subset: (pcm: string, policy: string, c: bigint) => `pcm:${pcm}:subset:${policy}:${c}`,
  provider: (pcm: string, policy: string) => `pcm:${pcm}:provider:${policy}`,
  pauseToken: (pcm: string, t: string) => `pcm:${pcm}:pause:token:${t}`,
  pauseChain: (pcm: string, c: bigint) => `pcm:${pcm}:pause:chain:${c}`,
  tar: (tar: string, t: string) => `tar:${tar}:${t}`,
  tokenRoles: (t: string) => `token:${t}:roles`,
  tokenAdmin: (t: string) => `token:${t}:admin`,
  remote: (c: bigint, t: string) => `remote:${c}:${t}`,
} as const

/**
 * A step with its signer resolved: an `actors` entry, else the run's actor.
 * @internal
 */
export function specOf<Name extends string>(
  ctx: PlannerContext,
  fields: Omit<PlannedStepFields<Name>, 'signer'> & { signer: MultiTokenPoolStepSigner },
  extra: Omit<StepSpec<Name>, 'step'> = {},
): StepSpec<Name> {
  const address = resolveActor(ctx.actors, fields.signer, ctx.actor)
  return {
    step: planStep({
      ...fields,
      signer: { ...fields.signer, ...(address && { address: getAddress(address) }) },
    }) as EVMMultiTokenPoolPlanStep<Name>,
    ...extra,
  }
}

/** The generate and execute surface of an existing EVM op. @internal */
export type EVMOpLike<P extends { sender?: string }> = {
  generate(chain: EVMChain, params: P): Promise<UnsignedEVMTx>
  execute(chain: EVMChain, params: EVMExecuteParams<P>): Promise<{ hash: string }>
}

/** The impact fields an MTTP op's unsigned or signed result may carry. */
type ImpactOf = {
  warnings?: MultiTokenPoolLaneFinding[]
  followUps?: MultiTokenPoolFollowUp[]
}

/**
 * Binds an existing op to its params: the unsigned build runs as the step's actor (`sender`, so its
 * role pre-flight runs for the right account), the signed one with the wallet. Every guard and
 * sealed re-check of the op runs on current state; nothing is encoded against projected state.
 * @internal
 */
/**
 * A deploy step's run: as {@link bindOp}, keeping what the deploy returns (E12 review M3): the
 * address, recorded as `created[key]` so the run's next expansion builds on it, and E9's
 * `verification` input.
 * @internal
 */
export function bindDeploy<P extends { sender?: string }>(
  chain: EVMChain,
  op: EVMOpLike<P>,
  params: Omit<P, 'sender'>,
  key: string,
): StepRun {
  const run = bindOp(chain, op, params)
  return {
    generate: (sender) => run.generate(sender),
    execute: async (wallet, opts) => {
      const r = (await op.execute(chain, {
        ...params,
        wallet,
        ...opts,
      } as EVMExecuteParams<P>)) as unknown as DeployResult
      return {
        hashes: [r.hash],
        findings: [],
        contractAddress: r.contractAddress,
        verification: r.verification,
        created: { [key]: r.contractAddress },
      }
    },
  }
}

export function bindOp<P extends { sender?: string }>(
  chain: EVMChain,
  op: EVMOpLike<P>,
  params: Omit<P, 'sender'>,
): StepRun {
  return {
    generate: async (sender) => {
      const tx = (await op.generate(chain, {
        ...params,
        ...(sender && { sender }),
      } as P)) as MultiTokenPoolPlannerTx & ImpactOf
      return {
        transaction: tx,
        findings: tx.warnings ?? [],
        ...(tx.followUps?.length && { followUps: tx.followUps }),
      }
    },
    execute: async (wallet, opts) => {
      const r = (await op.execute(chain, {
        ...params,
        wallet,
        ...opts,
      } as EVMExecuteParams<P>)) as { hash: string } & ImpactOf
      return {
        hashes: [r.hash],
        findings: r.warnings ?? [],
        ...(r.followUps?.length && { followUps: r.followUps }),
      }
    },
  }
}
