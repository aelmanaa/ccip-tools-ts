/**
 * The post-state guard of a lane-affecting PCM write: read the records at one block,
 * project the exact calldata, read the facts, evaluate the rules, simulate the write from `sender`,
 * cross-check the projection with `eth_simulateV1` where the RPC has it, and seal a snapshot.
 *
 * Every lane-affecting op runs it in `buildUnsigned`, and `checkMultiTokenPoolSnapshot` re-runs it on
 * a proposal's calldata, so both paths judge exactly what will execute.
 *
 * @packageDocumentation
 */

import { ZeroAddress, getAddress, isError, keccak256, toBeHex } from 'ethers'

import type { ChainGetter } from '../../../chain.ts'
import type { EVMChain } from '../../../evm/index.ts'
import { LOCK_OR_BURN_FLAVORS, decodeLaneConnection } from '../../../evm/multi-token-pool.ts'
import { resultToObject } from '../../../evm/types.ts'
import { ChainFamily } from '../../../networks.ts'
import { canonicalHash, sealMultiTokenPoolSnapshot } from '../../canonical.ts'
import {
  type CCTStateChange,
  CCTDataDecodeError,
  CCTParamsInvalidError,
  CCTStateChangedError,
} from '../../errors.ts'
import { assertDropsConfirmed, sealConfirmDropped } from '../../multi-token-pool-drops.ts'
import type {
  MultiTokenPoolLaneFinding,
  MultiTokenPoolRateLimits,
  MultiTokenPoolRemoteAttestation,
  MultiTokenPoolSnapshot,
} from '../../multi-token-pool.ts'
import { decodeRemoteAddress } from '../../remote-address.ts'
import { latestBlock } from '../mined-block.ts'
import {
  type MultiTokenPoolVersion,
  ANY_FINALITY_CONFIG,
  POOL_CONFIG_MANAGER_TYPE,
  getMultiTokenPoolInterface,
  multiTokenPoolFunctionOf,
  multiTokenPoolHooksContract,
  policyStoresOf,
  poolConfigManagerContract,
} from '../multi-token-pool/contracts.ts'
import { type SimulateEVMTxResult, decodeError, simulateEVMTx } from '../simulate.ts'
import { toTokenTransferFeeConfig } from '../token-pool/contracts.ts'
import { type DecodedMultiTokenPoolWrite, decodeMultiTokenPoolWrite } from './calldata.ts'
import {
  type MultiTokenPoolLaneKey,
  type PoolConfigManagerStaticConfig,
  readChainPauseFlags,
  toAbiLaneKey,
} from './contracts.ts'
import { type AbiRateLimits, decodeRateLimits } from './decode.ts'
import { readMultiTokenPoolGuardFacts } from './guard-facts.ts'
import {
  type MultiTokenPoolGuardFacts,
  type MultiTokenPoolGuardOptions,
  type MultiTokenPoolLaneDirections,
  RATE_LIMIT_BUCKETS,
  evaluateMultiTokenPoolGuards,
  guardLaneKey,
  loosensRateLimits,
  multiTokenPoolAffectedLanes,
  multiTokenPoolCandidateLanes,
  multiTokenPoolChainLanes,
  multiTokenPoolDroppedPools,
  multiTokenPoolLaneTransitions,
  multiTokenPoolMakesLive,
  multiTokenPoolPcmCheckedLanes,
  multiTokenPoolPcmLaneCheck,
  multiTokenPoolRefillFindings,
  multiTokenPoolRefills,
  requiredMultiTokenPoolGuardFacts,
} from './guards.ts'
import { GetMultiTokenPoolLaneRateLimiterStates } from './operations/get-multi-token-pool-lane-rate-limiter-states.ts'
import { decodeLaneRecordLevels } from './operations/get-multi-token-pool-lane-record-levels.ts'
import { decodeLaneVerification } from './operations/get-multi-token-pool-lane-verifications.ts'
import {
  type MultiTokenPoolRecordChange,
  type MultiTokenPoolRecordState,
  type ProjectedMultiTokenPoolLane,
  applyMultiTokenPoolRecordChanges,
  multiTokenPoolChangeChains,
  multiTokenPoolRecordChains,
  multiTokenPoolSupportedChains,
  resolveMultiTokenPoolLanes,
  tokenRecordsOf,
} from './projection.ts'
import {
  type MultiTokenPoolRecordStateRead,
  fillProviderAnswers,
  readMultiTokenPoolRecordState,
} from './record-state.ts'
import { readRemoteOutboundStop } from './remote-stop.ts'
import {
  type PoolConfigManagerServingPools,
  readPoolsServingPoolConfigManager,
} from './serving-pools.ts'

/** Inputs of {@link runMultiTokenPoolGuards}. @internal */
export type RunMultiTokenPoolGuardsInput = MultiTokenPoolGuardOptions & {
  /** The chain. */
  chain: EVMChain
  /** The SDK op building the write, for errors and the snapshot. */
  operation: string
  /** The PCM. */
  poolConfigManager: string
  /** Its version. */
  version: MultiTokenPoolVersion
  /** The pool the write targets, when known (a serving pool for the hook rule). */
  poolAddress?: string
  /** The exact PCM calldata. */
  data: string
  /** The account that will execute (Safe, timelock or EOA); the write is simulated from it. */
  sender?: string
  /** Values the write keeps, merges or replaces, by dotted path (the op's part of the snapshot). */
  expected?: Record<string, unknown>
  /** The snapshot a previous build returned; refused when anything moved. */
  expectedSnapshot?: MultiTokenPoolSnapshot
  /** Resolves remote chains. */
  getChain?: ChainGetter
  /** Long-data facts for remote families the SDK cannot read. */
  remoteAttestations?: MultiTokenPoolRemoteAttestation[]
  /** Block to read at; defaults to the latest block, read once. */
  blockTag?: number
  /** Return error findings in `findings` instead of refusing (the snapshot check reports them). */
  reportFindings?: boolean
  /** The op named in errors, when it is not `operation` (the snapshot check re-runs another op's guard). */
  errorOperation?: string
  /** Extra context every refusal carries (e.g. the `recordType` of a merged op). */
  errorContext?: Record<string, unknown>
  /** The op's own state read at `blockTag`, so a build reads the state once. */
  stateRead?: MultiTokenPoolRecordStateRead
  /** A move of a sealed value the op accepts (a balance that only grew): never reported. */
  tolerate?: (change: CCTStateChange) => boolean
}

/** What a guarded write reports (the fields of `MultiTokenPoolUnsignedTx`). @internal */
export type MultiTokenPoolGuardResult = {
  /** The decoded write. */
  decoded: DecodedMultiTokenPoolWrite
  /** Lanes the write changes. */
  affectedLanes: MultiTokenPoolLaneKey[]
  /** Lanes live in a direction after the write that were not live in it before, with those directions. */
  goingLive: MultiTokenPoolLaneDirections[]
  /** Warning findings (errors refuse). */
  warnings: MultiTokenPoolLaneFinding[]
  /** Every finding, errors included (only with `reportFindings`; errors refuse otherwise). */
  findings: MultiTokenPoolLaneFinding[]
  /** `true` when `eth_simulateV1` confirmed the projection; `false` when the RPC lacks it. */
  projectionVerified: boolean
  /** Who the write was simulated from; see {@link MultiTokenPoolSimulatedFrom}. */
  simulatedFrom: MultiTokenPoolSimulatedFrom
  /** The state the write was judged on. */
  snapshot: MultiTokenPoolSnapshot
  /** The block every read was pinned to. */
  blockNumber: number
}

/**
 * Runs the post-state guard of one PCM write.
 *
 * @throws {@link CCTParamsInvalidError} on an error finding, a remote fact that is missing or
 *   unreadable (param `getChain`), or a write that reverts when simulated from `sender`
 * @throws {@link CCTStateChangedError} if `expectedSnapshot` no longer holds
 * @throws {@link CCTDataDecodeError} if `eth_simulateV1` disagrees with the projection (an SDK bug)
 * @internal
 */
export async function runMultiTokenPoolGuards(
  input: RunMultiTokenPoolGuardsInput,
): Promise<MultiTokenPoolGuardResult> {
  const { chain, operation, poolConfigManager, version, data, sender } = input
  const errorOperation = input.errorOperation ?? operation
  const decoded = decodeMultiTokenPoolWrite(data, version)
  const blockNumber = input.blockTag ?? (await latestBlock(chain))
  const { state: before, staticConfig } = await stateBefore(input, decoded, blockNumber)
  const after = applyMultiTokenPoolRecordChanges(before, decoded.changes)
  // both sides need provider answers for every lane they resolve from a policy
  const candidates = multiTokenPoolCandidateLanes(before, after)
  await fillProviderAnswers(chain, before, candidates, blockNumber)
  await fillProviderAnswers(chain, after, candidates, blockNumber)

  // a profile write changes no record, but what a token's lanes send and accept: its open lanes are
  // judged again, with the provider the write leaves
  const profiles = profileChanges(before, decoded)
  const lanes = [
    ...multiTokenPoolAffectedLanes(before, after),
    ...profileLanes(before, after, profiles.changedTokens),
  ].filter(
    (l, i, all) => all.findIndex((o) => guardLaneKey(o.after) === guardLaneKey(l.after)) === i,
  )
  const afterLanes = lanes.map((l) => l.after)
  // a pause is the emergency action: it never reads remote facts, and never refuses on what is
  // wrong with the lanes it stops (it is still gated, simulated and sealed); a bucket write judges
  // only the lanes it loosens
  const judged = judgedLanesOf(laneJudgingOf(decoded.functionName), lanes)
  // "makes lanes live" (no attestations) is derived from the projection, so every op and the
  // snapshot re-check apply it alike
  const makesLive = multiTokenPoolMakesLive(lanes)
  const judge = judged.length > 0
  const facts: MultiTokenPoolGuardFacts = !judge
    ? {
        remoteLanes: new Map(),
        remotePools: new Map(),
        hookCallers: new Map(),
        servingPools: [],
        additionalPoolDataBytes: new Map(),
      }
    : await readMultiTokenPoolGuardFacts({
        chain,
        poolConfigManager,
        version,
        tokenAdminRegistry: staticConfig.tokenAdminRegistry,
        blockTag: blockNumber,
        ...(input.poolAddress && { poolAddress: input.poolAddress }),
        requests: requiredMultiTokenPoolGuardFacts(
          judged.map((l) => l.after),
          judged.map((l) => l.before),
        ),
        ...(input.getChain && { getChain: input.getChain }),
        ...(input.remoteAttestations && { remoteAttestations: input.remoteAttestations }),
        now: BigInt(Math.floor(Date.now() / 1000)),
        ...(makesLive && { makesLive: true }),
        ...(profiles.providers.size && { providerOverrides: profiles.providers }),
        storedProviders: new Map(
          before.tokens.flatMap((t) =>
            t.profile ? [[getAddress(t.tokenAddress), t.profile.additionalPoolDataProvider]] : [],
          ),
        ),
      })
  // a confirmed inbound provider transition (A31), or an inbound security change on a drained lane
  // (A32), is judged on the remote side's stop, read now
  if (judge && (input.confirmProviderTransition?.length || input.confirmInboundDrained?.length))
    facts.transitionInboundStopped = await readTransitionInboundStops(
      chain,
      input,
      judged.map((l) => l.after),
    )
  // what each bucket holds now, on every affected lane a write starts a bucket afresh on (C7; the
  // refill is reported whatever lanes the op judges: a lowered capacity, a bucket write, a policy
  // switch and an inline record removed all refill)
  const refilling = lanes.filter((l) => multiTokenPoolRefills(l, { before, after }).length > 0)
  const bucketTokens = refilling.length
    ? bucketTokensOf(
        await new GetMultiTokenPoolLaneRateLimiterStates().query(chain, {
          poolConfigManager,
          lanes: refilling.map((l) => ({
            tokenAddress: l.after.tokenAddress,
            remoteChainSelector: l.after.remoteChainSelector,
          })),
          blockTag: blockNumber,
        }),
      )
    : new Map<string, Partial<Record<keyof MultiTokenPoolRateLimits, bigint>>>()
  // the policy engines of hooks a write swaps one for another (D8: its policies are keyed by hook)
  const swaps = judged.filter(
    (l) =>
      l.before.verification.hook &&
      l.after.verification.hook &&
      l.before.verification.hook.toLowerCase() !== l.after.verification.hook.toLowerCase(),
  )
  if (swaps.length) {
    const hooks = [
      ...new Set(
        swaps.flatMap((l) => [
          getAddress(l.before.verification.hook!),
          getAddress(l.after.verification.hook!),
        ]),
      ),
    ]
    facts.hookEngines = new Map(
      await Promise.all(
        hooks.map(
          async (h) =>
            [
              h,
              await multiTokenPoolHooksContract(chain, h)
                .getPolicyEngine({ blockTag: blockNumber })
                .then(
                  (e) => getAddress(e as string),
                  (err: unknown) => {
                    if (noPolicyEngine(err)) return ZeroAddress
                    throw err
                  },
                ),
            ] as const,
        ),
      ),
    )
  }
  const chainLanes = multiTokenPoolChainLanes(after, [
    ...new Set(afterLanes.map((l) => l.remoteChainSelector)),
  ])
  const { findings, factFailures } = judge
    ? evaluateMultiTokenPoolGuards({
        after,
        lanes: judged,
        chainLanes,
        facts,
        options: input,
        providerChanged: new Set(
          [...profiles.providers]
            .filter(
              ([token, provider]) =>
                (
                  tokenRecordsOf(before, token)?.profile?.additionalPoolDataProvider ?? ZeroAddress
                ).toLowerCase() !== (provider ?? ZeroAddress).toLowerCase(),
            )
            .map(([token]) => getAddress(token)),
        ),
      })
    : { findings: [], factFailures: [] }

  if (factFailures.length) {
    const unknown = factFailures.some((f) => f.status === 'unknown')
    const cause = factFailures.find((f) => f.cause !== undefined)?.cause
    throw new CCTParamsInvalidError(
      errorOperation,
      unknown ? 'getChain' : 'remoteSide',
      `cannot check ${factFailures.length} affected lane(s), and a guard never passes on a fact it could not read: ${factFailures
        .map((f) => `${f.tokenAddress} → ${f.remoteChainSelector}: ${f.reason}`)
        .join('; ')}`,
      {
        context: { ...input.errorContext, factFailures },
        // the first underlying error, so `err.cause` tells a missing RPC from a transient failure
        ...(cause instanceof Error && { cause }),
      },
    )
  }
  // a lane the write opens beyond the caller's planned set is refused (when the caller gives one)
  const { opened, goingLive } = multiTokenPoolLaneTransitions(lanes)
  if (input.confirmOpening) {
    const allowed = new Map(
      input.confirmOpening.map((l) => [guardLaneKey(l), new Set(l.directions)]),
    )
    const extra = opened
      .map((l) => ({
        ...l,
        directions: l.directions.filter((d) => !allowed.get(guardLaneKey(l))?.has(d)),
      }))
      .filter((l) => l.directions.length)
    if (extra.length)
      throw new CCTParamsInvalidError(
        errorOperation,
        'confirmOpening',
        `the write opens ${extra.length} lane(s) in directions not listed: ${extra
          .map((l) => `${l.tokenAddress} → ${l.remoteChainSelector} (${l.directions.join(', ')})`)
          .join(
            '; ',
          )}; a record another operator wrote can make it open more than planned. Add context.extra to confirmOpening (same shape), or rebuild after checking who wrote the extra records`,
        { context: { ...input.errorContext, extra } },
      )
  }
  // a lane the write stops trusting a remote pool on (or whose kept pools lose legacy receive): in-flight
  // inbound messages from it revert, so the caller confirms every drop
  const dropped = multiTokenPoolDroppedPools(lanes)
  assertDropsConfirmed(errorOperation, dropped, input.confirmDropped ?? [], {
    laneKey: guardLaneKey,
    ...(input.errorContext && { context: input.errorContext }),
  })
  // the PCM's own post-write lane check, from the projection (no RPC; no eth_simulateV1 needed)
  for (const f of multiTokenPoolPcmLaneCheck(after, decoded.changes))
    if (
      !findings.some(
        (g) =>
          g.check === f.check &&
          g.recordType === f.recordType &&
          guardLaneKey(g) === guardLaneKey(f),
      )
    )
      findings.push(f)
  // a pause only stops what the token's registry pool routes through this PCM (D7): one aimed
  // at a PCM no registered pool calls stops nothing. Read on the pause path only, and a failed
  // read never holds a pause back
  if (decoded.changes.some((c) => isPauseOn(c))) {
    const named = decoded.changes.flatMap((c) =>
      c.kind === 'setTokenPause' && isPauseOn(c) ? [c.tokenAddress] : [],
    )
    const tokens = named.length ? named : before.tokens.map((t) => t.tokenAddress)
    const served = tokens.length
      ? await readPoolsServingPoolConfigManager(chain, {
          poolConfigManager,
          version,
          tokenAdminRegistry: staticConfig.tokenAdminRegistry,
          tokens,
          blockTag: blockNumber,
        }).catch(() => undefined)
      : undefined
    findings.push(...unservedPauseFindings(poolConfigManager, tokens, served))
  }
  findings.push(...multiTokenPoolRefillFindings(refilling, { before, after }, bucketTokens))
  const errors = findings.filter((f) => f.severity === 'error')
  if (errors.length && !input.reportFindings)
    throw new CCTParamsInvalidError(
      errorOperation,
      'guards',
      `the write would leave ${errors.length} problem(s) on the lanes it changes: ${errors
        .map((f) => `${f.check} on ${f.tokenAddress} → ${f.remoteChainSelector}: ${f.reason}`)
        .join('; ')}`,
      { context: { ...input.errorContext, findings: errors } },
    )

  // the write itself: from the account that will execute it, or else each store call the PCM forwards,
  // from the PCM (the stores' authorized caller), which checks everything but the PCM's role gate
  const writes = sender
    ? [{ from: sender, to: poolConfigManager, data }]
    : forwardedStoreCalls(poolConfigManager, version, data, staticConfig)
  const simulatedFrom: MultiTokenPoolSimulatedFrom = sender
    ? 'sender'
    : writes.length
      ? 'pcm'
      : 'none'
  for (const call of writes) {
    const sim = await simulateEVMTx(
      chain,
      { family: ChainFamily.EVM, transactions: [call] },
      { from: call.from, blockTag: blockNumber },
    )
    if (!sim.success)
      throw revertRefusal(
        input,
        sender ? 'sender' : 'data',
        sender
          ? `the write reverts when ${sender} executes it`
          : `the write reverts in the PoolConfigManager's store ${call.to}`,
        sim,
        simulatedFrom,
      )
  }
  // without a sender, the PCM's own post-write lane checks join the bundle after the store calls
  const bundle = sender
    ? writes
    : [...writes, ...pcmLaneChecks(poolConfigManager, version, decoded.changes, staticConfig)]
  const projectionVerified = writes.length
    ? await crossCheckWithSimulateV1(chain, input, bundle, afterLanes, blockNumber)
    : false

  const guardInputsHash = guardInputsHashOf(judge, lanes, chainLanes, facts)
  // the thresholds and confirmations the write was judged with travel in the snapshot, under its
  // hash, so a re-check of the proposal applies the same ones
  const expected = {
    ...input.expected,
    [GUARD_OPTIONS_PATH]: guardOptionsOf(input, errorOperation),
    // the target pool is a serving pool the guard counted; a re-check of the proposal, which sees only
    // the PCM, needs the same one
    ...(input.poolAddress !== undefined && { [GUARD_POOL_PATH]: getAddress(input.poolAddress) }),
  }
  if (input.expectedSnapshot)
    assertSnapshotHolds(
      operation,
      input.expectedSnapshot,
      {
        calldataHash: keccak256(data),
        guardInputsHash,
        expected,
      },
      input.tolerate,
    )
  const snapshot = sealMultiTokenPoolSnapshot({
    observedAt: BigInt(blockNumber),
    operation,
    expected,
    guardInputsHash,
    calldataHash: keccak256(data),
  })
  return {
    decoded,
    affectedLanes: afterLanes.map(({ tokenAddress, remoteChainSelector }) => ({
      tokenAddress,
      remoteChainSelector,
    })),
    goingLive,
    warnings: findings.filter((f) => f.severity === 'warning'),
    findings,
    projectionVerified,
    simulatedFrom,
    snapshot,
    blockNumber,
  }
}

/** The `expected` path the guard options are sealed under. @internal */
export const GUARD_OPTIONS_PATH = 'guard.options'
/** The `expected` path the target pool is sealed under. @internal */
export const GUARD_POOL_PATH = 'guard.poolAddress'

/**
 * The guard options a write was judged with, defaults dropped, in a stable shape; `operation` names
 * the op in a refusal.
 * @internal
 */
export function guardOptionsOf(
  o: MultiTokenPoolGuardOptions,
  operation = 'runMultiTokenPoolGuards',
): MultiTokenPoolGuardOptions {
  return {
    ...(o.allowDroppingDefaultCCVs && { allowDroppingDefaultCCVs: true }),
    ...(o.maxTransferFeeBps !== undefined && { maxTransferFeeBps: o.maxTransferFeeBps }),
    ...(o.minDestGasOverhead !== undefined && { minDestGasOverhead: o.minDestGasOverhead }),
    ...(o.confirmClosing?.length && {
      confirmClosing: [...o.confirmClosing]
        .map(({ tokenAddress, remoteChainSelector }) => ({
          tokenAddress: getAddress(tokenAddress),
          remoteChainSelector,
        }))
        .sort((a, b) => guardLaneKey(a).localeCompare(guardLaneKey(b))),
    }),
    ...(o.confirmInboundDrained?.length && {
      confirmInboundDrained: [...o.confirmInboundDrained]
        .map(({ tokenAddress, remoteChainSelector }) => ({
          tokenAddress: getAddress(tokenAddress),
          remoteChainSelector,
        }))
        .sort((a, b) => guardLaneKey(a).localeCompare(guardLaneKey(b))),
    }),
    ...(o.confirmAllowListChanges?.length && {
      confirmAllowListChanges: [...o.confirmAllowListChanges]
        .map(({ tokenAddress, remoteChainSelector }) => ({
          tokenAddress: getAddress(tokenAddress),
          remoteChainSelector,
        }))
        .sort((a, b) => guardLaneKey(a).localeCompare(guardLaneKey(b))),
    }),
    ...(o.confirmSecurityChanges?.length && {
      confirmSecurityChanges: [...o.confirmSecurityChanges]
        .map(({ tokenAddress, remoteChainSelector }) => ({
          tokenAddress: getAddress(tokenAddress),
          remoteChainSelector,
        }))
        .sort((a, b) => guardLaneKey(a).localeCompare(guardLaneKey(b))),
    }),
    ...(o.confirmOpening && {
      confirmOpening: [...o.confirmOpening]
        .map(({ tokenAddress, remoteChainSelector, directions }) => ({
          tokenAddress: getAddress(tokenAddress),
          remoteChainSelector,
          directions: [...new Set(directions)].sort(),
        }))
        .sort((a, b) => guardLaneKey(a).localeCompare(guardLaneKey(b))),
    }),
    ...(o.confirmDropped?.length && {
      confirmDropped: sealConfirmDropped(
        operation,
        o.confirmDropped,
        (t) => getAddress(String(t)),
        guardLaneKey,
      ),
    }),
    ...(o.migrationWindowChains?.length && {
      migrationWindowChains: [...o.migrationWindowChains].sort((a, b) =>
        a < b ? -1 : a > b ? 1 : 0,
      ),
    }),
    ...(o.confirmProviderTransition && {
      confirmProviderTransition: [...o.confirmProviderTransition]
        .map(({ tokenAddress, remoteChainSelector, directions }) => ({
          tokenAddress: getAddress(tokenAddress),
          remoteChainSelector,
          directions: [...new Set(directions)].sort(),
        }))
        .sort((a, b) => guardLaneKey(a).localeCompare(guardLaneKey(b))),
    }),
  }
}

/**
 * The state the write is judged on: the build's own read when the op passed it (one read per build),
 * else a fresh one. A chain the write names but no record does may already be paused, so its flags
 * are read on top.
 */
async function stateBefore(
  { chain, poolConfigManager, version, stateRead }: RunMultiTokenPoolGuardsInput,
  decoded: DecodedMultiTokenPoolWrite,
  blockTag: number,
): Promise<Pick<MultiTokenPoolRecordStateRead, 'state' | 'staticConfig'>> {
  const named = multiTokenPoolChangeChains(decoded.changes)
  if (!stateRead)
    return readMultiTokenPoolRecordState(chain, poolConfigManager, version, {
      blockTag,
      extraChains: named,
    })
  // the projection fills provider answers in: never mutate the op's read
  const state = structuredClone(stateRead.state)
  const known = new Set(multiTokenPoolRecordChains(state))
  const extra = named.filter((c) => !known.has(c))
  if (extra.length) {
    const pcm = poolConfigManagerContract(chain, poolConfigManager, version)
    const { chains } = await readChainPauseFlags(pcm, poolConfigManager, extra, blockTag)
    state.chainPauses.push(...chains.filter((p) => p.outbound || p.inbound))
  }
  return { state, staticConfig: stateRead.staticConfig }
}

/**
 * The tokens a profile write changes (a field other than the pauses differs from the stored profile,
 * or the token is not registered), and the provider each set profile leaves.
 */
function profileChanges(
  before: MultiTokenPoolRecordState,
  decoded: DecodedMultiTokenPoolWrite,
): { changedTokens: Set<string>; providers: Map<string, string | null> } {
  const set = decoded.profiles?.set ?? []
  const providers = new Map(set.map((p) => [p.tokenAddress, p.additionalPoolDataProvider]))
  const changedTokens = new Set(
    set
      .filter((p) => {
        const stored = tokenRecordsOf(before, p.tokenAddress)?.profile
        if (!stored?.isRegistered) return true
        return (
          canonicalHash([
            {
              localDecimals: p.localDecimals,
              lockOrBurnFlavor: LOCK_OR_BURN_FLAVORS[p.lockOrBurnFlavor],
              allowedFinality: p.allowedFinality,
              lockOrBurnAddress: p.lockOrBurnAddress,
              additionalPoolDataProvider: p.additionalPoolDataProvider,
            },
          ]) !==
          canonicalHash([
            {
              localDecimals: stored.localDecimals,
              lockOrBurnFlavor: stored.lockOrBurnFlavor,
              allowedFinality: stored.allowedFinality,
              lockOrBurnAddress: stored.lockOrBurnAddress,
              additionalPoolDataProvider: stored.additionalPoolDataProvider,
            },
          ])
        )
      })
      .map((p) => p.tokenAddress),
  )
  return { changedTokens, providers }
}

/** The open lanes of `tokens`, unchanged in their records, for a re-check after a profile write. */
function profileLanes(
  before: MultiTokenPoolRecordState,
  after: MultiTokenPoolRecordState,
  tokens: ReadonlySet<string>,
): { before: ProjectedMultiTokenPoolLane; after: ProjectedMultiTokenPoolLane }[] {
  const keys = [...tokens].flatMap((tokenAddress) =>
    multiTokenPoolSupportedChains(after, tokenAddress).map((remoteChainSelector) => ({
      tokenAddress,
      remoteChainSelector,
    })),
  )
  const was = resolveMultiTokenPoolLanes(before, keys)
  return resolveMultiTokenPoolLanes(after, keys)
    .map((l, i) => ({ before: was[i]!, after: l }))
    .filter((l) => l.after.connection.hasConnection)
}

/** Every input the rules read, canonically hashed: equal when nothing they read has moved. */
/**
 * The hash of every input the guard judged on. The chain's other lanes feed only the lane rules
 * (F3's shared remote tokens, for one), so a judged write seals them; a write that judges nothing (a
 * pause, a stop, a clamp) seals just its own lanes, so an unrelated edit on the chain never makes it
 * stale.
 * @internal
 */
export function guardInputsHashOf(
  judge: boolean,
  lanes: readonly { before: ProjectedMultiTokenPoolLane; after: ProjectedMultiTokenPoolLane }[],
  chainLanes: readonly ProjectedMultiTokenPoolLane[],
  facts: MultiTokenPoolGuardFacts,
): string {
  return hashGuardInputs(lanes, judge ? chainLanes : [], facts)
}

function hashGuardInputs(
  lanes: readonly { before: ProjectedMultiTokenPoolLane; after: ProjectedMultiTokenPoolLane }[],
  chainLanes: readonly ProjectedMultiTokenPoolLane[],
  facts: MultiTokenPoolGuardFacts,
): string {
  const sorted = <T>(m: ReadonlyMap<string, T>) => [...m].sort(([a], [b]) => a.localeCompare(b))
  return canonicalHash({
    lanes,
    chainLanes,
    facts: {
      remoteLanes: sorted(facts.remoteLanes),
      remotePools: sorted(facts.remotePools),
      hookCallers: sorted(facts.hookCallers),
      servingPools: [...facts.servingPools].sort(),
      additionalPoolDataBytes: sorted(facts.additionalPoolDataBytes),
      additionalPoolData: sorted(facts.additionalPoolData ?? new Map()),
      providerDataRefused: sorted(facts.providerDataRefused ?? new Map()),
      localAcceptsInbound: sorted(facts.localAcceptsInbound ?? new Map()),
      localAcceptsLegacy: sorted(facts.localAcceptsLegacy ?? new Map()),
    },
  })
}

/**
 * What moved between a snapshot and the state now: each kept value whose canonical form differs, and
 * the guard inputs. Non-throwing; the snapshot check reports it, {@link assertSnapshotHolds} throws.
 * @internal
 */
export function snapshotChanges(
  snapshot: MultiTokenPoolSnapshot,
  current: { guardInputsHash: string; expected: Record<string, unknown> },
  tolerate?: (change: CCTStateChange) => boolean,
): CCTStateChange[] {
  const changed: CCTStateChange[] = []
  const paths = new Set([...Object.keys(snapshot.expected), ...Object.keys(current.expected)])
  for (const path of [...paths].sort())
    if (canonicalHash([snapshot.expected[path]]) !== canonicalHash([current.expected[path]]))
      changed.push({ path, expected: snapshot.expected[path], actual: current.expected[path] })
  if (snapshot.guardInputsHash !== current.guardInputsHash)
    changed.push({
      path: 'guardInputsHash',
      expected: snapshot.guardInputsHash,
      actual: current.guardInputsHash,
    })
  return tolerate ? changed.filter((c) => !tolerate(c)) : changed
}

/**
 * Refuses a snapshot that another op built, that covers other calldata, or whose guard inputs or
 * kept values have moved.
 * @throws {@link CCTStateChangedError} listing what moved
 * @internal
 */
export function assertSnapshotHolds(
  operation: string,
  snapshot: MultiTokenPoolSnapshot,
  current: { calldataHash: string; guardInputsHash: string; expected: Record<string, unknown> },
  tolerate?: (change: CCTStateChange) => boolean,
): void {
  if (snapshot.operation !== operation)
    throw new CCTParamsInvalidError(
      operation,
      'expectedSnapshot',
      `was built by ${snapshot.operation}, not ${operation}: pass the snapshot this op returned`,
    )
  if (snapshot.calldataHash !== current.calldataHash)
    throw new CCTParamsInvalidError(
      operation,
      'expectedSnapshot',
      'covers other calldata: pass the snapshot built with these exact params',
    )
  const changed = snapshotChanges(snapshot, current, tolerate)
  if (changed.length)
    throw new CCTStateChangedError(
      operation,
      `${changed.map((c) => c.path).join(', ')} moved since block ${snapshot.observedAt}`,
      { context: { changed } },
    )
}

/**
 * Who a write was simulated from: `'sender'`, the account that will execute it (the PCM's role gate
 * included); `'pcm'`, without a sender, each store call the PCM forwards, from the PCM (everything but
 * the PCM's role gate); `'none'`, a write that reaches no store, without a sender (not simulated).
 */
export type MultiTokenPoolSimulatedFrom = 'sender' | 'pcm' | 'none'

/** One call of a write, as simulated; `label` says what it is when it is not the write itself. */
type WriteCall = { from: string; to: string; data: string; label?: string }

/**
 * The store calls the PCM makes for a write: it forwards the exact calldata (`Address.functionCall(
 * store, msg.data)`, chainlink-ccip c950d9bc `PoolConfigManager.sol`) to each store whose ABI has the
 * function.
 */
function forwardedStoreCalls(
  poolConfigManager: string,
  version: MultiTokenPoolVersion,
  data: string,
  stores: Pick<
    PoolConfigManagerStaticConfig,
    'connectionPolicyStore' | 'feePolicyStore' | 'securityPolicyStore'
  >,
): WriteCall[] {
  const from = getAddress(poolConfigManager)
  const tx = getMultiTokenPoolInterface(POOL_CONFIG_MANAGER_TYPE, version).parseTransaction({
    data,
  })
  const store = getMultiTokenPoolInterface('ConnectionPolicyStore', version)
  // the pauses call a ConnectionPolicyStore setter (PoolConfigManager.sol pauseGlobally, pauseTokens,
  // pauseChains and the unpauses), not the same function
  const pause = tx && PAUSE_STORE_CALLS[tx.name]
  if (tx && pause)
    return [
      {
        from,
        to: stores.connectionPolicyStore,
        data: store.encodeFunctionData(pause.setter, pause.args([...tx.args])),
      },
    ]
  const selector = data.slice(0, 10)
  return policyStoresOf(stores)
    .filter(([type]) => getMultiTokenPoolInterface(type, version).getFunction(selector) !== null)
    .map(([, to]) => ({ from, to, data }))
}

/** The ConnectionPolicyStore setter each PCM pause function calls, with its arguments. */
const PAUSE_STORE_CALLS: Record<
  string,
  { setter: string; args: (pcmArgs: unknown[]) => unknown[] }
> = {
  pauseGlobally: { setter: 'setGlobalPause', args: () => [true] },
  unpauseGlobally: { setter: 'setGlobalPause', args: () => [false] },
  pauseTokens: {
    setter: 'setTokenPause',
    args: ([tokens, direction]) => [tokens, direction, true],
  },
  unpauseTokens: {
    setter: 'setTokenPause',
    args: ([tokens, direction]) => [tokens, direction, false],
  },
  pauseChains: {
    setter: 'setChainPause',
    args: ([chains, direction]) => [chains, direction, true],
  },
  unpauseChains: {
    setter: 'setChainPause',
    args: ([chains, direction]) => [chains, direction, false],
  },
}

/**
 * The lane checks the PCM runs after forwarding (`_checkLane`: each store's `checkLaneRecords`), for
 * the functions that run them: the lanes an inline connection sets and a subset adds. They read the
 * state after the write, so they only run in the `eth_simulateV1` bundle.
 */
function pcmLaneChecks(
  poolConfigManager: string,
  version: MultiTokenPoolVersion,
  changes: readonly MultiTokenPoolRecordChange[],
  stores: Pick<
    PoolConfigManagerStaticConfig,
    'connectionPolicyStore' | 'feePolicyStore' | 'securityPolicyStore'
  >,
): WriteCall[] {
  const from = getAddress(poolConfigManager)
  return multiTokenPoolPcmCheckedLanes(changes).flatMap(
    ({ tokenAddress: localToken, remoteChainSelector }) =>
      policyStoresOf(stores).map(([type, to]) => ({
        from,
        to,
        data: getMultiTokenPoolInterface(type, version).encodeFunctionData('checkLaneRecords', [
          localToken,
          remoteChainSelector,
        ]),
        label: `the PoolConfigManager's post-write lane check of ${getAddress(localToken)} → ${remoteChainSelector} (${type})`,
      })),
  )
}

/** RPC errors that mean "this node has no `eth_simulateV1`". */
const UNSUPPORTED =
  /method.*(not found|not supported|does not exist|unsupported)|unknown method|not available/i

/**
 * Simulates the write and the lane views after it in one `eth_simulateV1` call from `sender`, and
 * compares the views with the projection.
 * @returns `true` when they agree; `false` when the RPC lacks `eth_simulateV1`
 * @throws {@link CCTDataDecodeError} if they disagree: a projection bug, never accepted
 */
async function crossCheckWithSimulateV1(
  chain: EVMChain,
  input: RunMultiTokenPoolGuardsInput,
  writes: readonly WriteCall[],
  lanes: readonly ProjectedMultiTokenPoolLane[],
  blockTag: number,
): Promise<boolean> {
  const { poolConfigManager, version, operation } = input
  const pcm = getMultiTokenPoolInterface(POOL_CONFIG_MANAGER_TYPE, version)
  const keys = lanes.map(toAbiLaneKey)
  const views = [
    pcm.encodeFunctionData('getLaneConnectionBatch', [keys]),
    pcm.encodeFunctionData('getTokenTransferFeeConfigBatch', [keys]),
    pcm.encodeFunctionData('getLaneVerificationBatch', [keys, ANY_FINALITY_CONFIG]),
    pcm.encodeFunctionData('getCurrentRateLimiterStateBatch', [keys]),
    pcm.encodeFunctionData('getLaneRecordLevelBatch', [keys]),
  ]
  let result: unknown
  try {
    result = await chain.provider.send('eth_simulateV1', [
      {
        blockStateCalls: [
          {
            calls: [
              ...writes,
              ...views.map((v) => ({ from: writes[0]!.from, to: poolConfigManager, data: v })),
            ],
          },
        ],
        validation: false,
      },
      toBeHex(blockTag),
    ])
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    if (UNSUPPORTED.test(message)) return false
    throw err
  }
  const calls = (result as { calls?: { status: string; returnData: string }[] }[] | undefined)?.[0]
    ?.calls
  if (!calls || calls.length !== writes.length + views.length) return false
  // a write call, or a post-write lane check of the PCM, that reverts in the block is a refusal: the
  // single eth_calls cannot see the state the earlier calls leave
  const failed = calls.slice(0, writes.length).findIndex((c) => c.status !== '0x1')
  if (failed >= 0) {
    const call = writes[failed]!
    const revertData = calls[failed]!.returnData
    throw revertRefusal(
      input,
      'data',
      `${call.label ?? `the write (its call to ${call.to})`} reverts with the state the write leaves`,
      { revertData, ...decodeError(revertData) },
      input.sender ? 'sender' : 'pcm',
    )
  }
  // views that did not run are not a confirmation
  if (calls.some((c) => c.status !== '0x1')) return false
  const [connRaw] = pcm.decodeFunctionResult(
    'getLaneConnectionBatch',
    calls[writes.length + 0]!.returnData,
  )
  const [feeRaw] = pcm.decodeFunctionResult(
    'getTokenTransferFeeConfigBatch',
    calls[writes.length + 1]!.returnData,
  )
  const [hooks, outbound, inbound] = pcm.decodeFunctionResult(
    'getLaneVerificationBatch',
    calls[writes.length + 2]!.returnData,
  )
  const [bucketsRaw] = pcm.decodeFunctionResult(
    'getCurrentRateLimiterStateBatch',
    calls[writes.length + 3]!.returnData,
  )
  const levelsRaw = pcm.decodeFunctionResult(
    'getLaneRecordLevelBatch',
    calls[writes.length + 4]!.returnData,
  )
  const byAddress = <T extends { address: string }>(xs: readonly T[]) =>
    [...xs].sort((a, b) => a.address.localeCompare(b.address))
  lanes.forEach((lane, i) => {
    const conn = decodeLaneConnection(resultToObject(connRaw[i]), (b) =>
      decodeRemoteAddress(b, lane.remoteChainSelector),
    )
    const levels = decodeLaneRecordLevels(levelsRaw, i, poolConfigManager)
    const simulated = {
      levels,
      // the store zeroes the buckets of a lane without a connection or a rate limit record
      rateLimits:
        conn.hasConnection && levels.rateLimit !== 'none'
          ? decodeRateLimits(resultToObject(bucketsRaw[i]) as AbiRateLimits)
          : null,
      connection: { ...conn, remotePools: byAddress(conn.remotePools) },
      tokenTransferFeeConfig: toTokenTransferFeeConfig(resultToObject(feeRaw[i])),
      verification: decodeLaneVerification(
        String(hooks[i]),
        resultToObject(outbound[i]) as string[],
        resultToObject(inbound[i]) as string[],
      ),
    }
    const projected = {
      levels: lane.levels,
      rateLimits: lane.rateLimits,
      connection: { ...lane.connection, remotePools: byAddress(lane.connection.remotePools) },
      tokenTransferFeeConfig: lane.tokenTransferFeeConfig,
      verification: lane.verification,
    }
    if (canonicalHash(simulated) !== canonicalHash(projected))
      throw new CCTDataDecodeError(poolConfigManager, {
        context: {
          operation,
          reason: `the projection of ${lane.tokenAddress} → ${lane.remoteChainSelector} disagrees with eth_simulateV1 (an SDK bug; please report it)`,
          projected,
          simulated,
        },
      })
  })
  return true
}

/**
 * The lanes a scope judges, from the write's projected lanes: none; the ones whose rate limits it
 * loosens; the ones it makes live (an unpause: a lane still held by another pause or a stop sends
 * nothing, so it never blocks the recovery of the rest); or all of them.
 * @internal
 */
export function judgedLanesOf<
  L extends { before: ProjectedMultiTokenPoolLane; after: ProjectedMultiTokenPoolLane },
>(scope: ReturnType<typeof laneJudgingOf>, lanes: readonly L[]): L[] {
  if (scope === 'none') return []
  if (scope === 'loosened')
    return lanes.filter((l) => loosensRateLimits(l.before.rateLimits, l.after.rateLimits))
  if (scope === 'goingLive') {
    const live = new Set(multiTokenPoolLaneTransitions(lanes).goingLive.map((l) => guardLaneKey(l)))
    return lanes.filter((l) => live.has(guardLaneKey(l.after)))
  }
  return [...lanes]
}

/**
 * Which lanes the lane rules judge for a PCM function (the write is always projected, simulated and
 * sealed, and the scope is read from the calldata, so a snapshot re-check judges as the build did):
 * - a pause, the emergency action: `'none'`, and no remote fact is read;
 * - a rate limit write (inline or policy records, or single buckets; a lane stop and its lift too):
 *   `'loosened'`, only the lanes whose rate limits it loosens (a stop lifted, a bucket disabled, more
 *   capacity or rate, a lane left with no limit), so a write that only tightens or stops a lane is
 *   never refused by a lane rule and an operator can always clamp a broken lane;
 * - an unpause: `'goingLive'`, only the lanes it makes live in some direction (a lane still held by
 *   another pause or a stop is not judged, so it cannot block the recovery of the rest);
 * - any other write: `'all'`, every lane it changes.
 * @internal
 */
export function laneJudgingOf(functionName: string): 'all' | 'loosened' | 'goingLive' | 'none' {
  return LANE_JUDGING[functionName] ?? 'all'
}

const LANE_JUDGING: Readonly<Record<string, 'loosened' | 'goingLive' | 'none'>> = {
  [multiTokenPoolFunctionOf('unpauseMultiTokenPoolGlobally')]: 'goingLive',
  [multiTokenPoolFunctionOf('unpauseMultiTokenPoolTokens')]: 'goingLive',
  [multiTokenPoolFunctionOf('unpauseMultiTokenPoolChains')]: 'goingLive',
  [multiTokenPoolFunctionOf('pauseMultiTokenPoolGlobally')]: 'none',
  [multiTokenPoolFunctionOf('pauseMultiTokenPoolTokens')]: 'none',
  [multiTokenPoolFunctionOf('pauseMultiTokenPoolChains')]: 'none',
  [multiTokenPoolFunctionOf('applyMultiTokenPoolInlineRateLimitConfigUpdates')]: 'loosened',
  [multiTokenPoolFunctionOf('applyMultiTokenPoolRateLimitPolicyConfigUpdates')]: 'loosened',
  [multiTokenPoolFunctionOf('applyMultiTokenPoolInlineRateLimitBucketUpdates')]: 'loosened',
  [multiTokenPoolFunctionOf('applyMultiTokenPoolRateLimitPolicyBucketUpdates')]: 'loosened',
}

/** What each bucket holds, per lane key, from the rate limiter state read (all four buckets). @internal */
export function bucketTokensOf(
  rows: readonly (MultiTokenPoolLaneKey &
    Record<keyof MultiTokenPoolRateLimits, { tokens: bigint }>)[],
): Map<string, Partial<Record<keyof MultiTokenPoolRateLimits, bigint>>> {
  return new Map(
    rows.map((r) => [
      guardLaneKey(r),
      Object.fromEntries(RATE_LIMIT_BUCKETS.map((b) => [b, r[b].tokens])),
    ]),
  )
}

/**
 * Whether a `getPolicyEngine` failure means the hook has no engine to share: no such getter
 * (`CALL_EXCEPTION`), or no code at all, whose `0x` answer ethers cannot decode (`BAD_DATA`; P1
 * review minor 4). Any other failure propagates. @internal
 */
export function noPolicyEngine(err: unknown): boolean {
  return isError(err, 'CALL_EXCEPTION') || isError(err, 'BAD_DATA')
}

/**
 * `PAUSE_UNSERVED` warnings (D7): each paused token whose registry pool does not call this PCM, or
 * that the registry routes nowhere; and a pause with no token to cover at all (a global or chain
 * pause on a PCM that stores none: P1 review minor 10) stops nothing either. `served` undefined: the
 * read failed, and a pause is never held back by it. @internal
 */
export function unservedPauseFindings(
  poolConfigManager: string,
  tokens: readonly string[],
  served: Pick<PoolConfigManagerServingPools, 'entries' | 'diverged'> | undefined,
): MultiTokenPoolLaneFinding[] {
  if (!tokens.length)
    return [
      {
        check: 'PAUSE_UNSERVED',
        severity: 'warning',
        tokenAddress: ZeroAddress,
        remoteChainSelector: 0n,
        reason: `PCM ${getAddress(poolConfigManager)} stores no token: this pause stops no transfer; pause the PCM a pool actually calls`,
      },
    ]
  return (served ? [...served.entries.keys()] : []).flatMap(
    (token): MultiTokenPoolLaneFinding[] => {
      const pool = served!.entries.get(token)?.pool ?? null
      const other = served!.diverged.find((d) => getAddress(d.token) === token)
      if (pool !== null && !other) return []
      return [
        {
          check: 'PAUSE_UNSERVED',
          severity: 'warning',
          tokenAddress: token,
          remoteChainSelector: 0n,
          reason:
            pool === null
              ? `the TokenAdminRegistry names no pool for ${token}: this pause stops none of its transfers`
              : `${token}'s registry pool ${pool} does not call PCM ${getAddress(poolConfigManager)} (another PCM, or not a multi-token pool): this pause stops none of its transfers; pause that pool's own PCM or pool`,
        },
      ]
    },
  )
}

/** A change that sets a pause flag (an unpause, or a flag cleared, is not one). @internal */
export function isPauseOn(c: MultiTokenPoolRecordChange): boolean {
  if (c.kind === 'setGlobalPause') return c.paused
  if (c.kind === 'setTokenPause' || c.kind === 'setChainPause') return !!(c.outbound || c.inbound)
  return false
}

/**
 * The refusal of a write whose simulation reverts, single `eth_call` or `eth_simulateV1` bundle
 * alike: the decoded revert (`errorName`, `errorArgs`, `revertData`) and who it was simulated from.
 * Every MTTP write refuses a reverting simulation with it.
 * @internal
 */
export function revertRefusal(
  input: Pick<RunMultiTokenPoolGuardsInput, 'operation' | 'errorOperation' | 'errorContext'>,
  param: string,
  reason: string,
  revert: Pick<Extract<SimulateEVMTxResult, { success: false }>, 'errorName' | 'errorArgs'> & {
    revertData: string
  },
  simulatedFrom: MultiTokenPoolSimulatedFrom,
): CCTParamsInvalidError {
  return new CCTParamsInvalidError(
    input.errorOperation ?? input.operation,
    param,
    `${reason}: ${revert.errorName ?? revert.revertData}`,
    {
      context: {
        ...input.errorContext,
        simulatedFrom,
        errorName: revert.errorName,
        errorArgs: revert.errorArgs,
        revertData: revert.revertData,
      },
    },
  )
}

/**
 * The remote stop of each judged open lane whose inbound a provider transition confirms (A31), read as
 * the planners read a close: `true` only when read stopped, so an unreadable remote stays live.
 * @internal
 */
export async function readTransitionInboundStops(
  chain: EVMChain,
  input: {
    getChain?: ChainGetter
    confirmProviderTransition?: MultiTokenPoolLaneDirections[]
    confirmInboundDrained?: MultiTokenPoolLaneKey[]
  },
  lanes: readonly ProjectedMultiTokenPoolLane[],
): Promise<Map<string, boolean>> {
  const inbound = new Set([
    ...(input.confirmProviderTransition ?? [])
      .filter((l) => l.directions.includes('inbound'))
      .map(guardLaneKey),
    ...(input.confirmInboundDrained ?? []).map(guardLaneKey),
  ])
  const out = new Map<string, boolean>()
  await Promise.all(
    lanes
      .filter((l) => inbound.has(guardLaneKey(l)) && l.connection.hasConnection)
      .map(async (l) => {
        const stop = await readRemoteOutboundStop(
          { chain, ...(input.getChain && { getChain: input.getChain }) },
          {
            tokenAddress: l.tokenAddress,
            remoteChainSelector: l.remoteChainSelector,
            remoteToken: l.connection.remoteToken,
            remotePools: l.connection.remotePools.map((p) => p.address),
          },
        )
        out.set(guardLaneKey(l), 'stopped' in stop && stop.stopped)
      }),
  )
  return out
}
