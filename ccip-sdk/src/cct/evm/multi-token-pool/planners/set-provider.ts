/**
 * `setMultiTokenPoolTokenDataProvider` on EVM (A24, A31): changes a registered token's additional
 * pool data provider on this chain, lane by lane against each peer's provider. One provider field
 * drives both sides: it adds the data this chain sends and validates (even empty) the data it
 * receives. So each lane is judged both ways against the peer as it stands:
 *
 * - inbound: the new provider must accept what the peer sends now; if it does not, the peer's
 *   outbound toward this chain must read stopped and its in-flight messages be drained
 *   (`evm.confirmInFlightDrained`), and the lane stays paused until the peer's provider matches;
 * - inbound, no mismatch: a changed validator still judges the peer's messages already in flight,
 *   sent before the peer's own change, so the drain is still confirmed (in the two-sided set flow,
 *   B's set has no mismatch because A already sends UID data: the drain covers only A's messages
 *   sent before A's own set);
 * - outbound: the peer's provider must accept what this chain will send; if not, this token's
 *   outbound is paused by this run and drained, until the peer matches.
 *
 * A mismatch is set through the profile op's `confirmProviderTransition` (the guard re-reads the stop).
 * This run's unpause comes only after the lane check passes with no transition confirmed, so a
 * mismatched lane is never unpaused; until the peer is done the plan ends in `blockedBy`.
 *
 * @packageDocumentation
 */

import { getAddress } from 'ethers'

import { CCTParamsInvalidError } from '../../../errors.ts'
import {
  type MultiTokenPoolLaneFinding,
  type MultiTokenPoolLaneKey,
  type MultiTokenPoolPlanBlock,
  minDestGasOverheadFor,
} from '../../../multi-token-pool.ts'
import type { MultiTokenPoolLaneDirections } from '../../pool-config-manager/contracts.ts'
import {
  ApplyMultiTokenPoolTokenProfileUpdates,
  PauseMultiTokenPoolTokens,
  UnpauseMultiTokenPoolTokens,
} from '../../pool-config-manager/operations/index.ts'
import {
  laneKey,
  multiTokenPoolSupportedChains,
  resolveMultiTokenPoolLanes,
  tokenRecordsOf,
} from '../../pool-config-manager/projection.ts'
import { validateNonZeroAddress } from '../../validate.ts'
import {
  type Expansion,
  type PlannerContext,
  type StepSpec,
  bindOp,
  keys,
  readsOf,
  runScopedId,
  specOf,
  stepId,
} from './context.ts'
import {
  checkLanesBlock,
  confirmedLanes,
  guardsOf,
  mergeAll,
  parseConfirmClosing,
  pcmSigner,
  readRemoteStop,
  refuseSolanaOptions,
} from './flow-common.ts'
import type {
  MultiTokenPoolDataProviderStepName,
  SetMultiTokenPoolTokenDataProviderParams,
} from './types.ts'

type Name = MultiTokenPoolDataProviderStepName

const OPS = {
  pause: new PauseMultiTokenPoolTokens(),
  profiles: new ApplyMultiTokenPoolTokenProfileUpdates(),
  unpause: new UnpauseMultiTokenPoolTokens(),
} as const

/** Parsed `setMultiTokenPoolTokenDataProvider` params. @internal */
export type ParsedDataProvider = {
  pool: string
  tokenAddress: string
  provider: string | null
  drained: Set<string>
  unpause: boolean
  confirmRemoteGasBudget: Set<bigint>
}

/**
 * Validates the input before any RPC.
 * @throws {@link CCTParamsInvalidError} naming the param
 * @internal
 */
export function parseDataProvider(
  operation: string,
  params: SetMultiTokenPoolTokenDataProviderParams,
): ParsedDataProvider {
  validateNonZeroAddress(operation, 'poolAddress', params.poolAddress)
  validateNonZeroAddress(operation, 'tokenAddress', params.tokenAddress)
  if (params.provider !== null && typeof params.provider !== 'string')
    throw new CCTParamsInvalidError(
      operation,
      'provider',
      'is required: the new provider, or null to remove it',
    )
  if (params.provider !== null) validateNonZeroAddress(operation, 'provider', params.provider)
  refuseSolanaOptions(operation, params)
  const tokenAddress = getAddress(params.tokenAddress)
  const drained = parseConfirmClosing(
    operation,
    params.evm?.confirmInFlightDrained,
    'evm.confirmInFlightDrained',
  )
  drained.forEach((l, i) => {
    if (l.tokenAddress !== tokenAddress)
      throw new CCTParamsInvalidError(
        operation,
        `evm.confirmInFlightDrained[${i}].tokenAddress`,
        `is not the token this call changes (${tokenAddress})`,
      )
  })
  if (params.unpause !== undefined && typeof params.unpause !== 'boolean')
    throw new CCTParamsInvalidError(operation, 'unpause', 'must be a boolean')
  const budgets = params.evm?.confirmRemoteGasBudget
  if (budgets !== undefined && !Array.isArray(budgets))
    throw new CCTParamsInvalidError(operation, 'evm.confirmRemoteGasBudget', 'must be an array')
  ;(budgets ?? []).forEach((c, i) => {
    if (typeof c !== 'bigint' || c <= 0n)
      throw new CCTParamsInvalidError(
        operation,
        `evm.confirmRemoteGasBudget[${i}]`,
        'must be a positive bigint chain selector',
      )
  })
  return {
    pool: getAddress(params.poolAddress),
    tokenAddress,
    provider: params.provider === null ? null : getAddress(params.provider),
    drained: confirmedLanes(drained),
    unpause: params.unpause ?? true,
    confirmRemoteGasBudget: new Set(budgets ?? []),
  }
}

/** How a lane stands against the provider change. */
type LaneJudgment = {
  lane: MultiTokenPoolLaneKey & { remoteToken: string; remotePools: string[] }
  /** The new provider refuses what the peer sends now. */
  inbound: boolean
  /** The peer's provider refuses what this chain will send. */
  outbound: boolean
}

/**
 * The provider change expansion from one state read.
 * @internal
 */
export async function expandDataProvider(
  ctx: PlannerContext,
  parsed: ParsedDataProvider,
): Promise<Expansion<Name>> {
  const { chain, pcm } = ctx
  const reads = readsOf(ctx)
  const T = parsed.tokenAddress
  const blockTag = await reads.latestBlock(chain)
  const { state } = await reads.recordState(chain, pcm.address, pcm.version, {
    blockTag,
    tokenAddresses: [T],
  })
  const specs: StepSpec<Name>[] = []
  const blocks: MultiTokenPoolPlanBlock[] = []
  const findings: MultiTokenPoolLaneFinding[] = []
  const records = tokenRecordsOf(state, T)
  if (!records?.profile?.isRegistered)
    throw new CCTParamsInvalidError(
      ctx.operation,
      'tokenAddress',
      `${T} has no registered profile on this PoolConfigManager: onboard it (its profile carries the provider)`,
    )
  const current = records.profile.additionalPoolDataProvider
  const setPending = (current?.toLowerCase() ?? null) !== (parsed.provider?.toLowerCase() ?? null)
  const base = { poolAddress: parsed.pool }

  // ── the lanes, each judged against the peer as it stands ──
  const laneKeys = multiTokenPoolSupportedChains(state, T).map((c) => ({
    tokenAddress: T,
    remoteChainSelector: c,
  }))
  await reads.fillProviderAnswers(chain, state, laneKeys, blockTag)
  const open = resolveMultiTokenPoolLanes(state, laneKeys).filter(
    (l) => l.connection.hasConnection && l.connection.remoteToken !== null,
  )
  const judged: LaneJudgment[] = []
  for (const l of open) {
    const lane = {
      tokenAddress: T,
      remoteChainSelector: l.remoteChainSelector,
      remoteToken: l.connection.remoteToken!,
      remotePools: l.connection.remotePools.map((p) => p.address),
    }
    // what this lane will send: the new provider's data on a long lane, none on a legacy one
    let ours = '0x'
    if (parsed.provider && l.connection.poolDataFormat !== 'legacy') {
      const data = await reads.providerData(
        chain,
        parsed.provider,
        T,
        l.remoteChainSelector,
        blockTag,
      )
      if (!('data' in data))
        throw new CCTParamsInvalidError(
          ctx.operation,
          'provider',
          `${parsed.provider} refuses to produce data for ${T} toward ${l.remoteChainSelector} (${String(data.refused)}): every send would revert`,
        )
      ours = data.data
    }
    const peer = await reads.peerProviderSide(chain, ctx.getChain, lane, ours)
    if ('unread' in peer) {
      blocks.push({
        reason: `the peer side of ${T} → ${l.remoteChainSelector} cannot be read (${peer.unread}): pass getChain for it; a provider change is never judged on an unread peer`,
      })
      continue
    }
    // the provider validates in this chain's release, priced by the remote side's budget (C5):
    // below the floor, the release runs short after the set; only the remote side can raise it
    if (parsed.provider !== null && setPending && lane.remotePools[0]) {
      const floor = minDestGasOverheadFor(
        { hook: !!l.verification.hook, provider: true },
        ctx.thresholds.minDestGasOverhead,
      )
      const budget = await reads.remoteGasBudget(chain, ctx.getChain, {
        remoteChainSelector: l.remoteChainSelector,
        remoteToken: lane.remoteToken,
        remotePool: lane.remotePools[0],
      })
      // a budget the SDK cannot read is never taken as enough: attested only where the read is
      // impossible (P1 review minor 7, as the migration's budget wait)
      if (
        'unread' in budget &&
        !(budget.attestable && parsed.confirmRemoteGasBudget.has(l.remoteChainSelector))
      ) {
        blocks.push({
          reason: `${l.remoteChainSelector}'s gas budget toward this chain cannot be read (${budget.unread})${budget.attestable ? `: once its destGasOverhead for ${T} is at least ${floor} (the provider validates in the release here), list ${l.remoteChainSelector} in evm.confirmRemoteGasBudget` : ''}`,
          remoteChainSelector: l.remoteChainSelector,
        })
        continue
      }
      if ('gas' in budget && budget.gas < floor) {
        blocks.push({
          reason: `${l.remoteChainSelector} prices transfers of ${T} to this chain with destGasOverhead ${budget.gas} (${budget.source}), below ${floor} with the provider validating in the release here: raise it on ${l.remoteChainSelector} first`,
          remoteChainSelector: l.remoteChainSelector,
        })
        continue
      }
    }
    judged.push({
      lane,
      inbound:
        parsed.provider !== null &&
        !(await reads.providerAccepts(
          chain,
          parsed.provider,
          T,
          l.remoteChainSelector,
          peer.sends,
          blockTag,
        )),
      outbound: !peer.acceptsOurs,
    })
  }
  const key = (l: MultiTokenPoolLaneKey) => laneKey(l.tokenAddress, l.remoteChainSelector)
  const outboundNeeded = judged.some((j) => j.outbound)
  const paused = records.isOutboundPaused

  // ── what the set waits for: per lane, the drain, and the peer's stop on an inbound mismatch ──
  const transitions: MultiTokenPoolLaneDirections[] = []
  if (setPending)
    for (const j of judged) {
      const directions: ('inbound' | 'outbound')[] = [
        ...(j.inbound ? (['inbound'] as const) : []),
        ...(j.outbound ? (['outbound'] as const) : []),
      ]
      const validatorChanges = parsed.provider !== null
      if (!directions.length && !validatorChanges) continue
      const need: string[] = []
      if (j.inbound) {
        const stop = await readRemoteStop(ctx, j.lane)
        if (!('stopped' in stop) || !stop.stopped)
          need.push(
            `the peer's outbound of ${j.lane.remoteToken} toward this chain stopped on ${j.lane.remoteChainSelector} (${'reason' in stop ? stop.reason : stop.unread}): pause it there; the new provider refuses what it sends`,
          )
      }
      if (!parsed.drained.has(key(j.lane)))
        need.push(
          `its in-flight messages toward this chain drained, then evm.confirmInFlightDrained: [{ tokenAddress: '${T}', remoteChainSelector: ${j.lane.remoteChainSelector}n }]`,
        )
      if (need.length) {
        blocks.push({
          reason: `before ${T}'s provider changes, the lane from ${j.lane.remoteChainSelector} needs ${need.join('; and ')}`,
        })
        continue
      }
      if (directions.length)
        transitions.push({
          tokenAddress: T,
          remoteChainSelector: j.lane.remoteChainSelector,
          directions,
        })
    }

  // ── this run's outbound pause: only where the peer refuses what this chain will send ──
  const pauseId = runScopedId(ctx, 'pauseMultiTokenPoolTokens', T, 'outbound')
  const unpauseId = runScopedId(ctx, 'unpauseMultiTokenPoolTokens', T, 'outbound')
  const pausePlanned = setPending && outboundNeeded && !paused
  if (pausePlanned) {
    const inputs = { ...base, tokenAddresses: [T], direction: 'outbound' as const }
    specs.push(
      specOf(
        ctx,
        {
          id: pauseId,
          name: 'pauseOutbound',
          operation: 'pauseMultiTokenPoolTokens',
          summary: `pause ${T}'s outbound: a peer's provider refuses what it will send`,
          inputs,
          writeSet: [keys.pauseToken(pcm.address, T)],
          guardReads: [],
          signer: pcmSigner(ctx, ['DEFAULT_ADMIN_ROLE', 'PAUSER_ROLE']),
        },
        { run: bindOp(chain, OPS.pause, inputs) },
      ),
    )
  }

  // ── the set, once every lane is ready ──
  const setId = stepId(ctx, 'applyMultiTokenPoolTokenProfileUpdates', T, 'provider')
  if (setPending && !blocks.length) {
    const inputs = {
      ...base,
      profilesToUpdate: [{ tokenAddress: T, additionalPoolDataProvider: parsed.provider }],
      // the token has live lanes: the set is planned only once each lane's stop and drain hold
      // (above), so the live change is the planner's to confirm (the guard still judges every lane)
      allowLiveProfileChange: true,
      ...(transitions.length && { confirmProviderTransition: transitions }),
    }
    specs.push(
      specOf(
        ctx,
        {
          id: setId,
          name: 'setProvider',
          operation: 'applyMultiTokenPoolTokenProfileUpdates',
          dependsOn: pausePlanned ? [pauseId] : [],
          summary: `set ${T}'s additional pool data provider to ${parsed.provider ?? 'none'}${transitions.length ? ` (${transitions.length} lane(s) paused until the peer's provider matches)` : ''}`,
          inputs,
          writeSet: [keys.profile(pcm.address, T)],
          guardReads: judged.map((j) =>
            keys.remote(j.lane.remoteChainSelector, j.lane.remoteToken),
          ),
          signer: pcmSigner(ctx, ['CONFIG_ROLE', 'TOKEN_MANAGER_ROLE']),
        },
        { run: bindOp(chain, OPS.profiles, { ...inputs, ...guardsOf(ctx) }) },
      ),
    )
    for (const t of transitions)
      findings.push({
        check: 'UID_MISMATCH',
        severity: 'warning',
        tokenAddress: T,
        remoteChainSelector: t.remoteChainSelector,
        reason: `the lane stays paused (${t.directions.join(', ')}) until the peer on ${t.remoteChainSelector} sets a matching provider (its own setMultiTokenPoolTokenDataProvider run)`,
        recordType: 'connection',
      })
  }

  // ── this run's unpause: only after a lane check passes with no transition confirmed ──
  const ours = pausePlanned || ctx.landed.has(pauseId)
  if (parsed.unpause && paused && !ours && !ctx.landed.has(unpauseId))
    blocks.push({
      reason: `${T} is paused outbound by no pause this call knows of: if this run paused it, pass its runId and landedStepIds to lift it; a pause this run did not set is never lifted`,
    })
  if (parsed.unpause && (pausePlanned || (ctx.landed.has(pauseId) && paused))) {
    const checkId = stepId(ctx, 'checkLanes', T)
    const lanes = open.map((l) => ({ tokenAddress: T, remoteChainSelector: l.remoteChainSelector }))
    specs.push(
      specOf(
        ctx,
        {
          id: checkId,
          name: 'checkLanes',
          operation: 'checkMultiTokenPoolLane',
          dependsOn: setPending ? [setId] : [],
          summary: `check ${lanes.length} lane(s) of ${T} with no transition confirmed before the unpause`,
          inputs: { lanes: lanes.map((l) => [l.tokenAddress, l.remoteChainSelector]) },
          writeSet: [],
          guardReads: lanes.map((l) => keys.remote(l.remoteChainSelector, T)),
          signer: { kind: 'anyone' },
        },
        {
          // the strict lane check: a mismatched lane blocks here, naming the peer's own run
          evaluate: async () => {
            const block = await checkLanesBlock(ctx, parsed.pool, lanes)
            return block && /UID_MISMATCH/.test(block.reason)
              ? {
                  reason: `${block.reason}. The peer must set a matching provider first (setMultiTokenPoolTokenDataProvider on its chain); then rerun this plan to lift the pause`,
                }
              : block
          },
        },
      ),
    )
    const inputs = { ...base, tokenAddresses: [T], direction: 'outbound' as const }
    specs.push(
      specOf(
        ctx,
        {
          id: unpauseId,
          name: 'unpauseOutbound',
          operation: 'unpauseMultiTokenPoolTokens',
          dependsOn: [checkId, ...(pausePlanned ? [pauseId] : [])],
          summary: `lift this run's outbound pause of ${T}`,
          inputs,
          writeSet: [keys.pauseToken(pcm.address, T)],
          guardReads: [],
          signer: pcmSigner(ctx, ['DEFAULT_ADMIN_ROLE', 'UNPAUSER_ROLE']),
        },
        { run: bindOp(chain, OPS.unpause, { ...inputs, ...guardsOf(ctx) }) },
      ),
    )
  }

  return {
    specs,
    ...(blocks.length && { blockedBy: mergeAll(blocks) }),
    findings,
    observedAt: BigInt(blockTag),
  }
}
