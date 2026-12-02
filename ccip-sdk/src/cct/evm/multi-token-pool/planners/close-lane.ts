/**
 * `closeMultiTokenPoolLane` on EVM (destructive, one token on one chain; design §8.2, spec "Lane
 * close"): the lane stops outbound (a full inline rate limit record, its other buckets copied), its
 * remote side stops sending here and the messages in flight either way drain (`blockedBy` until
 * both hold), then its connection goes. The token's other lanes stay open:
 * - an inline connection is removed;
 * - a policy record open to the token only through its subset (`onlySubsetTokens`) drops the token
 *   from that subset;
 * - a policy record open to every token can only be closed for this token by clearing its policy
 *   assignment, so the token's other lanes from that policy first move to inline connections (the
 *   same remote token), then every subset of the policy drops the token (a stored subset blocks
 *   the clear: `TokenHasConfig`), then the assignment is cleared.
 *
 * Each write is an existing op with its guards (the lane's close confirmed by the drain); the
 * outbound stop is never lifted. The last step verifies the lane resolves no connection.
 *
 * @packageDocumentation
 */

import { getAddress } from 'ethers'

import { CCTParamsInvalidError } from '../../../errors.ts'
import {
  type MultiTokenPoolLaneKey,
  type MultiTokenPoolPlanBlock,
  isLaneStopped,
} from '../../../multi-token-pool.ts'
import { latestBlock } from '../../mined-block.ts'
import {
  type MultiTokenPoolRecordLevel,
  ApplyMultiTokenPoolInlineConnectionConfigUpdates,
  ApplyMultiTokenPoolSubsetTokenUpdates,
  ApplyMultiTokenPoolTokenPolicyUpdates,
  StopMultiTokenPoolLanes,
} from '../../pool-config-manager/operations/index.ts'
import {
  type MultiTokenPoolRecordState,
  laneKey,
  multiTokenPoolSupportedChains,
  resolveMultiTokenPoolLanes,
  tokenRecordsOf,
} from '../../pool-config-manager/projection.ts'
import {
  fillProviderAnswers,
  readMultiTokenPoolRecordState,
} from '../../pool-config-manager/record-state.ts'
import { validateNonZeroAddress } from '../../validate.ts'
import { policyRolesGate, tokenRolesGate } from '../contracts.ts'
import {
  type Expansion,
  type PlannerContext,
  type StepSpec,
  bindOp,
  keys,
  specOf,
  stepId,
} from './context.ts'
import {
  confirmedLanes,
  guardsOf,
  parseConfirmClosing,
  pcmSigner,
  readRemoteStop,
  remoteStopBlockOf,
} from './flow-common.ts'
import type { CloseMultiTokenPoolLaneParams, MultiTokenPoolLaneClosureStepName } from './types.ts'

type Name = MultiTokenPoolLaneClosureStepName

const OPS = {
  stop: new StopMultiTokenPoolLanes(),
  subset: new ApplyMultiTokenPoolSubsetTokenUpdates(),
  assign: new ApplyMultiTokenPoolTokenPolicyUpdates(),
  inline: new ApplyMultiTokenPoolInlineConnectionConfigUpdates(),
} as const

/** Parsed `closeMultiTokenPoolLane` params. @internal */
export type ParsedLaneClosure = {
  pool: string
  lane: MultiTokenPoolLaneKey
  /** Lanes whose remote stop the caller attests: accepted only where the SDK cannot read it. */
  remoteStopped: Set<string>
  /** Lanes whose in-flight messages the caller confirms drained, both ways (the drain only). */
  drained: Set<string>
  /** The ops' `confirmClosing` guard: the listed lanes plus the drained ones (the writes close them). */
  confirmClosing: MultiTokenPoolLaneKey[]
}

/**
 * Validates the input before any RPC.
 * @throws {@link CCTParamsInvalidError} naming the param
 * @internal
 */
export function parseLaneClosure(
  operation: string,
  params: CloseMultiTokenPoolLaneParams,
): ParsedLaneClosure {
  validateNonZeroAddress(operation, 'poolAddress', params.poolAddress)
  validateNonZeroAddress(operation, 'tokenAddress', params.tokenAddress)
  if (typeof params.remoteChainSelector !== 'bigint' || params.remoteChainSelector <= 0n)
    throw new CCTParamsInvalidError(operation, 'remoteChainSelector', 'must be a positive bigint')
  if ((params as { solana?: unknown }).solana !== undefined)
    throw new CCTParamsInvalidError(operation, 'solana', 'is a Solana option: use evm on EVM')
  const confirmClosing = parseConfirmClosing(operation, params.evm?.confirmClosing)
  const remoteStopped = parseConfirmClosing(
    operation,
    params.evm?.confirmRemoteOutboundStopped,
    'evm.confirmRemoteOutboundStopped',
  )
  const drained = parseConfirmClosing(
    operation,
    params.evm?.confirmInFlightDrained,
    'evm.confirmInFlightDrained',
  )
  return {
    pool: getAddress(params.poolAddress),
    lane: {
      tokenAddress: getAddress(params.tokenAddress),
      remoteChainSelector: params.remoteChainSelector,
    },
    remoteStopped: confirmedLanes(remoteStopped),
    drained: confirmedLanes(drained),
    confirmClosing: [...confirmClosing, ...drained],
  }
}

/**
 * The lane close expansion from one state read.
 * @internal
 */
export async function expandLaneClosure(
  ctx: PlannerContext,
  parsed: ParsedLaneClosure,
): Promise<Expansion<Name>> {
  const { chain, pcm } = ctx
  const { tokenAddress: T, remoteChainSelector: C } = parsed.lane
  const blockTag = await latestBlock(chain)
  const { state } = await readMultiTokenPoolRecordState(chain, pcm.address, pcm.version, {
    blockTag,
  })
  const specs: StepSpec<Name>[] = []
  const base = { poolAddress: parsed.pool }
  const guards = { ...guardsOf(ctx), confirmClosing: parsed.confirmClosing }
  const chains = [...new Set([...multiTokenPoolSupportedChains(state, T), C])]
  const laneKeys = chains.map((remoteChainSelector) => ({ tokenAddress: T, remoteChainSelector }))
  await fillProviderAnswers(chain, state, laneKeys, blockTag)
  const resolved = resolveMultiTokenPoolLanes(state, laneKeys)
  const lane = resolved[chains.indexOf(C)]!
  const k = laneKey(T, C)

  // ── 1. stop outbound, await the remote stop, await the drain both ways ──
  const stopId = stepId(ctx, 'stopMultiTokenPoolLanes', C, T)
  const remoteId = stepId(ctx, 'awaitRemoteOutboundStop', C, T)
  const drainId = stepId(ctx, 'awaitDrain', C, T)
  if (lane.connection.hasConnection) {
    if (!isLaneStopped(lane.rateLimits, 'outbound')) {
      const inputs = { ...base, lanes: [parsed.lane], direction: 'outbound' as const }
      specs.push(
        specOf(
          ctx,
          {
            id: stopId,
            name: 'stopOutboundBuckets',
            operation: 'stopMultiTokenPoolLanes',
            summary: `stop the outbound buckets of ${T} → ${C} (a full inline rate limit record; never lifted)`,
            inputs,
            writeSet: [keys.inline(pcm.address, 'rateLimit', T, C)],
            guardReads: [],
            signer: pcmSigner(ctx, tokenRolesGate('rateLimit')),
          },
          { run: bindOp(chain, OPS.stop, inputs) },
        ),
      )
    }
    specs.push(
      specOf(
        ctx,
        {
          id: remoteId,
          name: 'awaitRemoteOutboundStop',
          operation: 'await',
          dependsOn: [stopId],
          summary: `wait until ${C} stops sending ${T}'s counterpart here`,
          inputs: { lane: [T, C] },
          writeSet: [],
          guardReads: [keys.remote(C, lane.connection.remoteToken ?? '')],
          signer: { kind: 'anyone' },
        },
        {
          evaluate: async () =>
            remoteStopBlockOf(
              await readRemoteStop(ctx, {
                ...parsed.lane,
                remoteToken: lane.connection.remoteToken,
                remotePools: lane.connection.remotePools.map((p) => p.address),
              }),
              parsed.lane,
              parsed.remoteStopped.has(k),
            ),
        },
      ),
      specOf(
        ctx,
        {
          id: drainId,
          name: 'awaitDrain',
          operation: 'await',
          dependsOn: [remoteId],
          summary: `wait until the messages of ${T} in flight either way on ${C} drained`,
          inputs: { lane: [T, C] },
          writeSet: [],
          guardReads: [keys.inline(pcm.address, 'connection', T, C)],
          signer: { kind: 'anyone' },
        },
        {
          evaluate: () =>
            Promise.resolve(
              parsed.drained.has(k)
                ? null
                : {
                    reason: `messages of ${T} may still be in flight to or from ${C}: once none is (CCIP Explorer or API), list the lane in evm.confirmInFlightDrained`,
                    remoteChainSelector: C,
                  },
            ),
        },
      ),
    )
  }
  const drained = [stopId, remoteId, drainId]

  // ── 2. the connection: where it resolves from decides how it goes ──
  const { policy, clearAssignment, others, subsets, removeInline } = laneClosureWrites(
    state,
    parsed.lane,
    chains.map((c, i) => ({
      remoteChainSelector: c,
      hasConnection: resolved[i]!.connection.hasConnection,
      level: resolved[i]!.levels.connection,
      remoteToken: resolved[i]!.connection.remoteToken,
    })),
  )
  const moveId = stepId(ctx, 'applyMultiTokenPoolInlineConnectionConfigUpdates', 'move', T)
  const subsetId = stepId(ctx, 'applyMultiTokenPoolSubsetTokenUpdates', C, T)
  const clearId = stepId(ctx, 'applyMultiTokenPoolTokenPolicyUpdates', 'connection', T)
  if (others.length) {
    const inputs = { ...base, set: others }
    specs.push(
      specOf(
        ctx,
        {
          id: moveId,
          name: 'moveOtherLanesInline',
          operation: OPS.inline.name,
          dependsOn: drained,
          summary: `keep ${others.length} other lane(s) of ${T} open as inline connections (the same remote token) before its ${policy} assignment is cleared`,
          inputs,
          writeSet: others.map((o) =>
            keys.inline(pcm.address, 'connection', T, o.remoteChainSelector),
          ),
          guardReads: [],
          signer: pcmSigner(ctx, tokenRolesGate('connection')),
          progress: others.length,
        },
        { run: bindOp(chain, OPS.inline, { ...inputs, ...guards } as never) },
      ),
    )
  }
  if (subsets.length) {
    const inputs = {
      ...base,
      remove: subsets.map((r) => ({
        policyName: r.policyName,
        remoteChainSelector: r.remoteChainSelector,
        tokenAddress: T,
      })),
    }
    specs.push(
      specOf(
        ctx,
        {
          id: subsetId,
          name: 'removeAllSubsetMemberships',
          operation: 'applyMultiTokenPoolSubsetTokenUpdates',
          dependsOn: [...drained, moveId],
          summary: `remove ${T} from ${subsets.length} subset(s) of ${policy}`,
          inputs,
          writeSet: subsets.map((r) =>
            keys.subset(pcm.address, r.policyName, r.remoteChainSelector),
          ),
          guardReads: [],
          signer: pcmSigner(ctx, policyRolesGate('connection')),
          progress: subsets.length,
        },
        { run: bindOp(chain, OPS.subset, { ...inputs, ...guards } as never) },
      ),
    )
  }
  if (clearAssignment) {
    const inputs = {
      ...base,
      recordType: 'connection' as const,
      assignments: [{ tokenAddress: T, policyName: null }],
    }
    specs.push(
      specOf(
        ctx,
        {
          id: clearId,
          name: 'clearConnectionPolicy',
          operation: 'applyMultiTokenPoolTokenPolicyUpdates',
          dependsOn: [...drained, moveId, subsetId],
          summary: `clear the connection policy ${policy} of ${T}: only ${C} closes (its other lanes are inline)`,
          inputs,
          writeSet: [
            keys.assign(pcm.address, 'connection', T),
            keys.members(pcm.address, 'connection', policy!),
          ],
          guardReads: [],
          signer: pcmSigner(ctx, tokenRolesGate('connection')),
        },
        { run: bindOp(chain, OPS.assign, { ...inputs, ...guards } as never) },
      ),
    )
  }
  const inlineId = stepId(ctx, 'applyMultiTokenPoolInlineConnectionConfigUpdates', C, T)
  if (removeInline) {
    const inputs = { ...base, remove: [parsed.lane] }
    specs.push(
      specOf(
        ctx,
        {
          id: inlineId,
          name: 'removeInlineConnection',
          operation: OPS.inline.name,
          dependsOn: [...drained, moveId, subsetId, clearId],
          summary: `remove the inline connection of ${T} → ${C}`,
          inputs,
          writeSet: [keys.inline(pcm.address, 'connection', T, C)],
          guardReads: [],
          signer: pcmSigner(ctx, tokenRolesGate('connection')),
        },
        { run: bindOp(chain, OPS.inline, { ...inputs, ...guards } as never) },
      ),
    )
  }

  // ── 3. verify: the lane resolves no connection ──
  specs.push(
    specOf(
      ctx,
      {
        id: stepId(ctx, 'getMultiTokenPoolLane', 'closed', C, T),
        name: 'verifyClosed',
        operation: 'getMultiTokenPoolLane',
        dependsOn: [...drained, moveId, subsetId, clearId, inlineId],
        summary: `verify ${T} → ${C} resolves no connection`,
        inputs: { lane: [T, C] },
        writeSet: [],
        guardReads: [keys.inline(pcm.address, 'connection', T, C)],
        signer: { kind: 'anyone' },
      },
      {
        evaluate: (): Promise<MultiTokenPoolPlanBlock | null> =>
          Promise.resolve(
            lane.connection.hasConnection
              ? {
                  reason: `${T} → ${C} still resolves a connection (${lane.levels.connection}): a write this plan did not make keeps it open`,
                  remoteChainSelector: C,
                }
              : null,
          ),
      },
    ),
  )

  return { specs, findings: [], observedAt: BigInt(blockTag) }
}

/** What a lane close writes to its connection, decided from the record state. @internal */
export type LaneClosureWrites = {
  /** The token's connection policy, or `null`. */
  policy: string | null
  /** Whether the token's connection assignment is cleared (a record open to every token serves the lane). */
  clearAssignment: boolean
  /** The token's other policy lanes, moved to inline connections before the clear. */
  others: { tokenAddress: string; remoteChainSelector: bigint; remoteToken: string }[]
  /** The subsets that drop the token: the lane's (subset-only), or every one of the policy (a clear). */
  subsets: { policyName: string; remoteChainSelector: bigint }[]
  /** Whether the lane's inline connection is removed. */
  removeInline: boolean
}

/**
 * The connection writes that close one lane and only it (pure). `lanes` are the token's resolved
 * lanes, the closing one included: where each connection resolves from and its remote token.
 * @internal
 */
export function laneClosureWrites(
  state: MultiTokenPoolRecordState,
  { tokenAddress: T, remoteChainSelector: C }: MultiTokenPoolLaneKey,
  lanes: {
    remoteChainSelector: bigint
    hasConnection: boolean
    level: MultiTokenPoolRecordLevel
    remoteToken: string | null
  }[],
): LaneClosureWrites {
  const records = tokenRecordsOf(state, T)
  const policy = records?.policies.connection ?? null
  const inSubset = (r: { subsetTokens: string[] }) =>
    r.subsetTokens.some((s) => getAddress(s) === getAddress(T))
  const record =
    policy === null
      ? undefined
      : state.policies.connection.find(
          (r) => r.policyName === policy && r.remoteChainSelector === C,
        )
  const servedByPolicy = !!record && (!record.onlySubsetTokens || inSubset(record))
  // a record open to every token closes for this token only with its assignment
  const clearAssignment = servedByPolicy && !record.onlySubsetTokens
  const others = clearAssignment
    ? lanes.flatMap((l) =>
        l.remoteChainSelector !== C &&
        l.hasConnection &&
        l.level === 'policy-chain' &&
        l.remoteToken
          ? [
              {
                tokenAddress: getAddress(T),
                remoteChainSelector: l.remoteChainSelector,
                remoteToken: l.remoteToken,
              },
            ]
          : [],
      )
    : []
  const subsets =
    policy === null || !servedByPolicy
      ? []
      : state.policies.connection
          .filter(
            (r) =>
              r.policyName === policy &&
              inSubset(r) &&
              (clearAssignment || r.remoteChainSelector === C),
          )
          .map((r) => ({ policyName: r.policyName, remoteChainSelector: r.remoteChainSelector }))
  return {
    policy,
    clearAssignment,
    others,
    subsets,
    removeInline: !!records?.inline.connection?.some((r) => r.remoteChainSelector === C),
  }
}
