/**
 * `removeMultiTokenPoolToken` on EVM (destructive): the token stops sending, its remote sides stop
 * sending here and its in-flight messages drain (`blockedBy` until both hold), then its records go,
 * connection first, its profile is deregistered and, with `registryAddress`, it is delisted. Each
 * step is an existing op with its guards; the pause it sets is never lifted.
 *
 * @packageDocumentation
 */

import { ZeroAddress, getAddress } from 'ethers'

import { EVMChain } from '../../../../evm/index.ts'
import { CCTParamsInvalidError } from '../../../errors.ts'
import {
  type MultiTokenPoolLaneFinding,
  type MultiTokenPoolLaneKey,
  type MultiTokenPoolPlanBlock,
  isLaneStopped,
} from '../../../multi-token-pool.ts'
import { latestBlock } from '../../mined-block.ts'
import {
  ApplyMultiTokenPoolInlineConnectionConfigUpdates,
  ApplyMultiTokenPoolInlineDestOverheadConfigUpdates,
  ApplyMultiTokenPoolInlineFeeConfigUpdates,
  ApplyMultiTokenPoolInlineRateLimitConfigUpdates,
  ApplyMultiTokenPoolInlineRemotePoolConfigUpdates,
  ApplyMultiTokenPoolInlineSecurityConfigUpdates,
  ApplyMultiTokenPoolSubsetTokenUpdates,
  ApplyMultiTokenPoolTokenPolicyUpdates,
  ApplyMultiTokenPoolTokenProfileUpdates,
  GetMultiTokenPoolLane,
  PauseMultiTokenPoolTokens,
  StopMultiTokenPoolLanes,
} from '../../pool-config-manager/operations/index.ts'
import {
  laneKey,
  multiTokenPoolSupportedChains,
  resolveMultiTokenPoolLanes,
  tokenRecordsOf,
} from '../../pool-config-manager/projection.ts'
import {
  fillProviderAnswers,
  readMultiTokenPoolRecordState,
} from '../../pool-config-manager/record-state.ts'
import { readRegistryPool } from '../../pool-config-manager/serving-pools.ts'
import { readContractTypeOrNull } from '../../query.ts'
import { SetPool } from '../../token-admin-registry/operations/index.ts'
import { validateAddress, validateNonZeroAddress } from '../../validate.ts'
import { policyRolesGate, reportsMultiTokenPool, tokenRolesGate } from '../contracts.ts'
import {
  type Expansion,
  type PlannerContext,
  type StepSpec,
  bindOp,
  keys,
  specOf,
  stepId,
} from './context.ts'
import { guardsOf, mergeAll, pcmSigner } from './flow-common.ts'
import type {
  MultiTokenPoolTokenRemovalStepName,
  RemoveMultiTokenPoolTokenParams,
} from './types.ts'

type Name = MultiTokenPoolTokenRemovalStepName
const OTHER_TYPES = ['remotePool', 'rateLimit', 'fee', 'destOverhead', 'security'] as const

const OPS = {
  pause: new PauseMultiTokenPoolTokens(),
  stop: new StopMultiTokenPoolLanes(),
  subset: new ApplyMultiTokenPoolSubsetTokenUpdates(),
  assign: new ApplyMultiTokenPoolTokenPolicyUpdates(),
  profiles: new ApplyMultiTokenPoolTokenProfileUpdates(),
  setPool: new SetPool(),
  lane: new GetMultiTokenPoolLane(),
  inline: {
    connection: new ApplyMultiTokenPoolInlineConnectionConfigUpdates(),
    remotePool: new ApplyMultiTokenPoolInlineRemotePoolConfigUpdates(),
    rateLimit: new ApplyMultiTokenPoolInlineRateLimitConfigUpdates(),
    fee: new ApplyMultiTokenPoolInlineFeeConfigUpdates(),
    destOverhead: new ApplyMultiTokenPoolInlineDestOverheadConfigUpdates(),
    security: new ApplyMultiTokenPoolInlineSecurityConfigUpdates(),
  },
} as const

/** Parsed `removeMultiTokenPoolToken` params. @internal */
export type ParsedRemoval = {
  pool: string
  tokenAddress: string
  registryAddress?: string
  /** Lanes the caller confirms closing: their in-flight messages drained, their remote stop attested where unread. */
  confirmed: Set<string>
  confirmClosing: MultiTokenPoolLaneKey[]
}

/**
 * Validates the input before any RPC.
 * @throws {@link CCTParamsInvalidError} naming the param
 * @internal
 */
export function parseRemoval(
  operation: string,
  params: RemoveMultiTokenPoolTokenParams,
): ParsedRemoval {
  validateNonZeroAddress(operation, 'poolAddress', params.poolAddress)
  validateNonZeroAddress(operation, 'tokenAddress', params.tokenAddress)
  if (params.registryAddress !== undefined)
    validateAddress(operation, 'registryAddress', params.registryAddress)
  if ((params as { solana?: unknown }).solana !== undefined)
    throw new CCTParamsInvalidError(operation, 'solana', 'is a Solana option: use evm on EVM')
  const confirmClosing = (params.evm?.confirmClosing ?? []).map((l, i) => {
    validateNonZeroAddress(operation, `evm.confirmClosing[${i}].tokenAddress`, l.tokenAddress)
    if (typeof l.remoteChainSelector !== 'bigint')
      throw new CCTParamsInvalidError(
        operation,
        `evm.confirmClosing[${i}].remoteChainSelector`,
        'must be a bigint',
      )
    return { tokenAddress: getAddress(l.tokenAddress), remoteChainSelector: l.remoteChainSelector }
  })
  return {
    pool: getAddress(params.poolAddress),
    tokenAddress: getAddress(params.tokenAddress),
    ...(params.registryAddress && { registryAddress: getAddress(params.registryAddress) }),
    confirmed: new Set(confirmClosing.map((l) => laneKey(l.tokenAddress, l.remoteChainSelector))),
    confirmClosing,
  }
}

/**
 * The removal expansion from one state read.
 * @internal
 */
export async function expandRemoval(
  ctx: PlannerContext,
  parsed: ParsedRemoval,
): Promise<Expansion<Name>> {
  const { chain, pcm } = ctx
  const T = parsed.tokenAddress
  const blockTag = await latestBlock(chain)
  const { state } = await readMultiTokenPoolRecordState(chain, pcm.address, pcm.version, {
    blockTag,
  })
  const specs: StepSpec<Name>[] = []
  const blocks: MultiTokenPoolPlanBlock[] = []
  const findings: MultiTokenPoolLaneFinding[] = []
  const base = { poolAddress: parsed.pool }
  const guards = { ...guardsOf(ctx), confirmClosing: parsed.confirmClosing }
  const records = tokenRecordsOf(state, T)
  const chains = multiTokenPoolSupportedChains(state, T)
  const laneKeys = chains.map((remoteChainSelector) => ({ tokenAddress: T, remoteChainSelector }))
  await fillProviderAnswers(chain, state, laneKeys, blockTag)
  const lanes = resolveMultiTokenPoolLanes(state, laneKeys)

  // ── 1. stop sending: the token's outbound pause, then its lanes' outbound buckets ──
  const pauseId = stepId(ctx, 'pauseMultiTokenPoolTokens', T)
  if (records && !records.isOutboundPaused && chains.length) {
    const inputs = { ...base, tokenAddresses: [T], direction: 'outbound' as const }
    specs.push(
      specOf(
        ctx,
        {
          id: pauseId,
          name: 'pauseOutbound',
          operation: 'pauseMultiTokenPoolTokens',
          summary: `pause ${T} outbound before its lanes close (never lifted: the token leaves)`,
          inputs,
          writeSet: [keys.pauseToken(pcm.address, T)],
          guardReads: [],
          signer: pcmSigner(ctx, ['DEFAULT_ADMIN_ROLE', 'PAUSER_ROLE']),
        },
        { run: bindOp(chain, OPS.pause, inputs) },
      ),
    )
  }
  const running = lanes.filter(
    (l) => l.connection.hasConnection && !isLaneStopped(l.rateLimits, 'outbound'),
  )
  const stopId = stepId(ctx, 'stopMultiTokenPoolLanes', T)
  if (running.length) {
    const inputs = {
      ...base,
      lanes: running.map((l) => ({ tokenAddress: T, remoteChainSelector: l.remoteChainSelector })),
      direction: 'outbound' as const,
    }
    specs.push(
      specOf(
        ctx,
        {
          id: stopId,
          name: 'stopOutboundBuckets',
          operation: 'stopMultiTokenPoolLanes',
          dependsOn: [pauseId],
          summary: `stop the outbound buckets of ${running.length} lane(s) of ${T}`,
          inputs,
          writeSet: running.map((l) =>
            keys.inline(pcm.address, 'rateLimit', T, l.remoteChainSelector),
          ),
          guardReads: [],
          signer: pcmSigner(ctx, tokenRolesGate('rateLimit')),
          progress: running.length,
        },
        { run: bindOp(chain, OPS.stop, inputs) },
      ),
    )
  }

  // ── 2. await, per lane: the remote side stops sending here, then the in-flight messages drain ──
  const drained: string[] = []
  for (const l of lanes) {
    if (!l.connection.hasConnection) continue
    const c = l.remoteChainSelector
    const k = laneKey(T, c)
    const remoteId = stepId(ctx, 'awaitRemoteOutboundStop', c, T)
    const drainId = stepId(ctx, 'awaitDrain', c, T)
    drained.push(drainId)
    specs.push(
      specOf(
        ctx,
        {
          id: remoteId,
          name: 'awaitRemoteOutboundStop',
          operation: 'await',
          dependsOn: [pauseId, stopId],
          summary: `wait until ${c} stops sending ${T}'s counterpart here`,
          inputs: { lane: [T, c] },
          writeSet: [],
          guardReads: [keys.remote(c, l.connection.remoteToken ?? '')],
          signer: { kind: 'anyone' },
        },
        {
          evaluate: () =>
            remoteStopBlock(ctx, {
              lane: { tokenAddress: T, remoteChainSelector: c },
              remoteToken: l.connection.remoteToken,
              remotePools: l.connection.remotePools.map((p) => p.address),
              confirmed: parsed.confirmed.has(k),
            }),
        },
      ),
      specOf(
        ctx,
        {
          id: drainId,
          name: 'awaitDrain',
          operation: 'await',
          dependsOn: [remoteId],
          summary: `wait until the inbound messages of ${T} from ${c} drained`,
          inputs: { lane: [T, c] },
          writeSet: [],
          guardReads: [keys.inline(pcm.address, 'connection', T, c)],
          signer: { kind: 'anyone' },
        },
        {
          evaluate: () =>
            Promise.resolve(
              parsed.confirmed.has(k)
                ? null
                : {
                    reason: `inbound messages of ${T} from ${c} may still be in flight: once none is (CCIP Explorer or API), list the lane in evm.confirmClosing`,
                    remoteChainSelector: c,
                  },
            ),
        },
      ),
    )
  }
  const afterDrain = [pauseId, stopId, ...drained]

  // ── 3. the connection goes first: subsets, the policy assignment, the inline connections ──
  const subsets = state.policies.connection.filter((r) =>
    r.subsetTokens.some((s) => getAddress(s) === T),
  )
  const subsetId = stepId(ctx, 'applyMultiTokenPoolSubsetTokenUpdates', T)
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
          name: 'removeSubsetMemberships',
          operation: 'applyMultiTokenPoolSubsetTokenUpdates',
          dependsOn: afterDrain,
          summary: `remove ${T} from ${subsets.length} subset(s)`,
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
  const connectionPolicy = records?.policies.connection
  const clearId = stepId(ctx, 'applyMultiTokenPoolTokenPolicyUpdates', 'connection', T)
  if (connectionPolicy) {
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
          dependsOn: [...afterDrain, subsetId],
          summary: `clear the connection policy of ${T}: its policy lanes close`,
          inputs,
          writeSet: [
            keys.assign(pcm.address, 'connection', T),
            keys.members(pcm.address, 'connection', connectionPolicy),
          ],
          guardReads: [],
          signer: pcmSigner(ctx, tokenRolesGate('connection')),
        },
        { run: bindOp(chain, OPS.assign, { ...inputs, ...guards } as never) },
      ),
    )
  }
  const inlineConnections = records?.inline.connection ?? []
  const inlineConnectionId = stepId(ctx, 'applyMultiTokenPoolInlineConnectionConfigUpdates', T)
  if (inlineConnections.length) {
    const inputs = {
      ...base,
      remove: inlineConnections.map((r) => ({
        tokenAddress: T,
        remoteChainSelector: r.remoteChainSelector,
      })),
    }
    specs.push(
      specOf(
        ctx,
        {
          id: inlineConnectionId,
          name: 'removeInlineConnections',
          operation: 'applyMultiTokenPoolInlineConnectionConfigUpdates',
          dependsOn: [...afterDrain, subsetId, clearId],
          summary: `remove ${inlineConnections.length} inline connection(s) of ${T}`,
          inputs,
          writeSet: inlineConnections.map((r) =>
            keys.inline(pcm.address, 'connection', T, r.remoteChainSelector),
          ),
          guardReads: [],
          signer: pcmSigner(ctx, tokenRolesGate('connection')),
          progress: inlineConnections.length,
        },
        { run: bindOp(chain, OPS.inline.connection, { ...inputs, ...guards } as never) },
      ),
    )
  }
  const closed = [...afterDrain, subsetId, clearId, inlineConnectionId]

  // ── 4. then the other records: policy assignments, the legacy send, the inline records ──
  const recordIds: string[] = []
  for (const type of OTHER_TYPES) {
    const policy = records?.policies[type]
    if (!policy) continue
    const id = stepId(ctx, 'applyMultiTokenPoolTokenPolicyUpdates', type, T)
    const inputs = {
      ...base,
      recordType: type,
      assignments: [{ tokenAddress: T, policyName: null }],
    }
    specs.push(
      specOf(
        ctx,
        {
          id,
          name: 'clearOtherPolicies',
          operation: 'applyMultiTokenPoolTokenPolicyUpdates',
          dependsOn: closed,
          summary: `clear the ${type} policy of ${T}`,
          inputs,
          writeSet: [keys.assign(pcm.address, type, T), keys.members(pcm.address, type, policy)],
          guardReads: [],
          signer: pcmSigner(ctx, tokenRolesGate(type)),
        },
        { run: bindOp(chain, OPS.assign, { ...inputs, ...guards } as never) },
      ),
    )
    recordIds.push(id)
  }
  for (const type of OTHER_TYPES) {
    const inline = (records?.inline[type] ?? []) as {
      remoteChainSelector: bigint
      poolDataFormat?: string
    }[]
    // the legacy send lives in the inline remote pool record (`poolDataFormat: 'legacy'`): cleared first
    const groups =
      type === 'remotePool'
        ? ([
            ['clearLegacySend', inline.filter((r) => r.poolDataFormat === 'legacy')],
            ['removeInlineRecords', inline.filter((r) => r.poolDataFormat !== 'legacy')],
          ] as const)
        : ([['removeInlineRecords', inline]] as const)
    for (const [name, list] of groups) {
      if (!list.length) continue
      const id = stepId(
        ctx,
        OPS.inline[type].name,
        name === 'clearLegacySend' ? 'legacy' : undefined,
        T,
      )
      const inputs = {
        ...base,
        remove: list.map((r) => ({ tokenAddress: T, remoteChainSelector: r.remoteChainSelector })),
      }
      specs.push(
        specOf(
          ctx,
          {
            id,
            name,
            operation: OPS.inline[type].name,
            dependsOn: closed,
            summary: `remove ${list.length} inline ${type} record(s) of ${T}${name === 'clearLegacySend' ? ' (its legacy send)' : ''}`,
            inputs,
            writeSet: list.map((r) => keys.inline(pcm.address, type, T, r.remoteChainSelector)),
            guardReads: [],
            signer: pcmSigner(ctx, tokenRolesGate(type)),
            progress: list.length,
          },
          { run: bindOp(chain, OPS.inline[type] as never, { ...inputs, ...guards }) },
        ),
      )
      recordIds.push(id)
    }
  }

  // ── 5. deregister the profile, then delist ──
  const deregisterId = stepId(ctx, 'applyMultiTokenPoolTokenProfileUpdates', T)
  if (records?.profile?.isRegistered) {
    const inputs = { ...base, tokensToRemove: [T] }
    specs.push(
      specOf(
        ctx,
        {
          id: deregisterId,
          name: 'deregisterToken',
          operation: 'applyMultiTokenPoolTokenProfileUpdates',
          dependsOn: [...closed, ...recordIds],
          summary: `deregister ${T} from the PoolConfigManager`,
          inputs,
          writeSet: [keys.profile(pcm.address, T)],
          guardReads: [],
          signer: pcmSigner(ctx, ['CONFIG_ROLE', 'TOKEN_MANAGER_ROLE']),
        },
        { run: bindOp(chain, OPS.profiles, { ...inputs, ...guards } as never) },
      ),
    )
  }
  if (parsed.registryAddress) {
    const tar = await chain.getTokenAdminRegistryFor(parsed.registryAddress)
    if ((await readRegistryPool(chain, tar, T)) === parsed.pool) {
      const admin = await chain.getRegistryTokenConfig(tar, T).then(
        (c) => c.administrator,
        () => undefined,
      )
      const inputs = { tokenAddress: T, poolAddress: ZeroAddress, address: tar }
      specs.push(
        specOf(
          ctx,
          {
            id: stepId(ctx, 'setPool', T),
            name: 'delistToken',
            operation: 'setPool',
            dependsOn: [...closed, ...recordIds, deregisterId],
            summary: `delist ${T}: its TokenAdminRegistry entry no longer names the pool`,
            inputs,
            writeSet: [keys.tar(tar, T)],
            guardReads: [],
            signer: {
              kind: 'token-admin',
              tokenAddress: T,
              ...(admin && { address: getAddress(admin) }),
            },
          },
          { run: bindOp(chain, OPS.setPool, inputs) },
        ),
      )
    }
  }

  return {
    specs,
    ...(blocks.length && { blockedBy: mergeAll(blocks) }),
    findings,
    observedAt: BigInt(blockTag),
  }
}

/**
 * The remote stop of one lane: an EVM multi-token pool remote is read (its lane back paused or
 * stopped outbound); any other remote, or one `getChain` does not serve, needs the lane in
 * `evm.confirmClosing` (the caller attests the stop).
 */
async function remoteStopBlock(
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
      const back = await OPS.lane.query(remote, {
        poolAddress: pool,
        tokenAddress: remoteToken,
        remoteChainSelector: ctx.chain.network.chainSelector,
      })
      if (back.outboundStatus.status !== 'paused' && !back.stopped.outbound)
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
