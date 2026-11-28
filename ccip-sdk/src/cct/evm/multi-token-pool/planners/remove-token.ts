/**
 * `removeMultiTokenPoolToken` on EVM (destructive): the token (with `evm.tokenAddresses`, each of the
 * tokens, batched: one PCM call per chunk of tokens per write) stops sending, its remote sides stop
 * sending here and its in-flight messages drain (`blockedBy` until both hold), then its records go,
 * connection first, its profile is deregistered and, with `registryAddress`, it is delisted (one
 * `setPool` per token). Each step is an existing op with its guards; the pause it sets is never
 * lifted.
 *
 * @packageDocumentation
 */

import { ZeroAddress, getAddress } from 'ethers'

import { EVMChain } from '../../../../evm/index.ts'
import { CCTParamsInvalidError } from '../../../errors.ts'
import { stableChunks } from '../../../multi-token-pool-plan-engine.ts'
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

/** Tokens per chunked PCM call by default (as onboarding). */
const DEFAULT_CHUNK = 50

/** Parsed `removeMultiTokenPoolToken` params. @internal */
export type ParsedRemoval = {
  pool: string
  /** `tokenAddress`, then `evm.tokenAddresses`: each leaves in the same plan, batched. */
  tokens: string[]
  registryAddress?: string
  chunkSize: number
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
  const more: unknown = params.evm?.tokenAddresses
  if (more !== undefined && !Array.isArray(more))
    throw new CCTParamsInvalidError(operation, 'evm.tokenAddresses', 'must be an array')
  const tokens = [
    getAddress(params.tokenAddress),
    ...(params.evm?.tokenAddresses ?? []).map((t, i) => {
      validateNonZeroAddress(operation, `evm.tokenAddresses[${i}]`, t)
      return getAddress(t)
    }),
  ]
  if (new Set(tokens).size !== tokens.length)
    throw new CCTParamsInvalidError(
      operation,
      'evm.tokenAddresses',
      'must name each token once (tokenAddress included)',
    )
  const chunkSize = params.evm?.chunkSize ?? DEFAULT_CHUNK
  if (!Number.isInteger(chunkSize) || chunkSize < 1)
    throw new CCTParamsInvalidError(operation, 'evm.chunkSize', 'must be a positive integer')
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
    tokens,
    ...(params.registryAddress && { registryAddress: getAddress(params.registryAddress) }),
    chunkSize,
    confirmed: new Set(confirmClosing.map((l) => laneKey(l.tokenAddress, l.remoteChainSelector))),
    confirmClosing,
  }
}

/**
 * The removal expansion from one state read: every token through the same stages, each PCM write
 * one call per chunk of tokens (`stableChunks` over the input order, so a chunk's id stays put as
 * its tokens land); the remote-stop and drain waits per lane; the delist per token (the TAR's
 * `setPool(token, pool)` takes one token, signed by that token's administrator).
 * @internal
 */
export async function expandRemoval(
  ctx: PlannerContext,
  parsed: ParsedRemoval,
): Promise<Expansion<Name>> {
  const { chain, pcm } = ctx
  const tokens = parsed.tokens
  const blockTag = await latestBlock(chain)
  const { state } = await readMultiTokenPoolRecordState(chain, pcm.address, pcm.version, {
    blockTag,
  })
  const specs: StepSpec<Name>[] = []
  const blocks: MultiTokenPoolPlanBlock[] = []
  const findings: MultiTokenPoolLaneFinding[] = []
  const base = { poolAddress: parsed.pool }
  const guards = { ...guardsOf(ctx), confirmClosing: parsed.confirmClosing }
  const records = new Map(tokens.map((t) => [t, tokenRecordsOf(state, t)]))
  const laneKeys = tokens.flatMap((tokenAddress) =>
    multiTokenPoolSupportedChains(state, tokenAddress).map((remoteChainSelector) => ({
      tokenAddress,
      remoteChainSelector,
    })),
  )
  await fillProviderAnswers(chain, state, laneKeys, blockTag)
  const resolved = resolveMultiTokenPoolLanes(state, laneKeys)
  const lanesOf = (t: string) =>
    laneKeys.flatMap((k, i) => (k.tokenAddress === t ? [resolved[i]!] : []))

  /** Per token, the ids its next stage waits for (a chunk's id stands for each of its tokens). */
  const after = new Map<string, string[]>(tokens.map((t) => [t, []]))
  const depsOf = (ts: readonly string[]) => [...new Set(ts.flatMap((t) => after.get(t)!))]
  /**
   * One stage: `stableChunks` over every token, kept where `items(t)` is non-empty; each chunk one
   * step built by `build`. Returns, per token, the id of its chunk.
   */
  const stage = <I>(
    items: (t: string) => I[],
    id: (key: string) => string,
    build: (chunk: { id: string; tokens: string[]; items: I[]; dependsOn: string[] }) => void,
  ): Map<string, string> => {
    const { chunks } = stableChunks(
      tokens,
      parsed.chunkSize,
      (t) => items(t).length > 0,
      (t) => t,
    )
    const ids = new Map<string, string>()
    for (const chunk of chunks) {
      const sid = id(chunk.key)
      build({
        id: sid,
        tokens: chunk.items,
        items: chunk.items.flatMap(items),
        dependsOn: depsOf(chunk.items),
      })
      for (const t of chunk.items) ids.set(t, sid)
    }
    return ids
  }
  const advance = (ids: Map<string, string>) => {
    for (const [t, id] of ids) after.get(t)!.push(id)
  }

  // ── 1. stop sending: the tokens' outbound pause, then their lanes' outbound buckets ──
  advance(
    stage(
      (t) => {
        const r = records.get(t)
        return r && !r.isOutboundPaused && lanesOf(t).length ? [t] : []
      },
      (key) => stepId(ctx, 'pauseMultiTokenPoolTokens', key),
      ({ id, tokens: ts, dependsOn }) => {
        const inputs = { ...base, tokenAddresses: ts, direction: 'outbound' as const }
        specs.push(
          specOf(
            ctx,
            {
              id,
              name: 'pauseOutbound',
              operation: 'pauseMultiTokenPoolTokens',
              dependsOn,
              summary: `pause ${ts.length} token(s) outbound before their lanes close (never lifted: they leave)`,
              inputs,
              writeSet: ts.map((t) => keys.pauseToken(pcm.address, t)),
              guardReads: [],
              signer: pcmSigner(ctx, ['DEFAULT_ADMIN_ROLE', 'PAUSER_ROLE']),
              progress: ts.length,
            },
            { run: bindOp(chain, OPS.pause, inputs) },
          ),
        )
      },
    ),
  )
  advance(
    stage(
      (t) =>
        lanesOf(t)
          .filter((l) => l.connection.hasConnection && !isLaneStopped(l.rateLimits, 'outbound'))
          .map((l) => ({ tokenAddress: t, remoteChainSelector: l.remoteChainSelector })),
      (key) => stepId(ctx, 'stopMultiTokenPoolLanes', key),
      ({ id, items: lanes, dependsOn }) => {
        const inputs = { ...base, lanes, direction: 'outbound' as const }
        specs.push(
          specOf(
            ctx,
            {
              id,
              name: 'stopOutboundBuckets',
              operation: 'stopMultiTokenPoolLanes',
              dependsOn,
              summary: `stop the outbound buckets of ${lanes.length} lane(s)`,
              inputs,
              writeSet: lanes.map((l) =>
                keys.inline(pcm.address, 'rateLimit', l.tokenAddress, l.remoteChainSelector),
              ),
              guardReads: [],
              signer: pcmSigner(ctx, tokenRolesGate('rateLimit')),
              progress: lanes.length,
            },
            { run: bindOp(chain, OPS.stop, inputs) },
          ),
        )
      },
    ),
  )

  // ── 2. await, per lane: the remote side stops sending here, then the in-flight messages drain ──
  const drained = new Map<string, string[]>()
  for (const T of tokens)
    for (const l of lanesOf(T)) {
      if (!l.connection.hasConnection) continue
      const c = l.remoteChainSelector
      const k = laneKey(T, c)
      const remoteId = stepId(ctx, 'awaitRemoteOutboundStop', c, T)
      const drainId = stepId(ctx, 'awaitDrain', c, T)
      drained.set(T, [...(drained.get(T) ?? []), drainId])
      specs.push(
        specOf(
          ctx,
          {
            id: remoteId,
            name: 'awaitRemoteOutboundStop',
            operation: 'await',
            dependsOn: depsOf([T]),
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
  for (const [t, ids] of drained) after.get(t)!.push(...ids)

  // ── 3. the connection goes first: subsets, the policy assignment, the inline connections ──
  advance(
    stage(
      (t) =>
        state.policies.connection
          .filter((r) => r.subsetTokens.some((s) => getAddress(s) === t))
          .map((r) => ({
            policyName: r.policyName,
            remoteChainSelector: r.remoteChainSelector,
            tokenAddress: t,
          })),
      (key) => stepId(ctx, 'applyMultiTokenPoolSubsetTokenUpdates', key),
      ({ id, items: remove, dependsOn }) => {
        const inputs = { ...base, remove }
        specs.push(
          specOf(
            ctx,
            {
              id,
              name: 'removeSubsetMemberships',
              operation: 'applyMultiTokenPoolSubsetTokenUpdates',
              dependsOn,
              summary: `remove ${remove.length} subset membership(s)`,
              inputs,
              writeSet: [
                ...new Set(
                  remove.map((r) => keys.subset(pcm.address, r.policyName, r.remoteChainSelector)),
                ),
              ],
              guardReads: [],
              signer: pcmSigner(ctx, policyRolesGate('connection')),
              progress: remove.length,
            },
            { run: bindOp(chain, OPS.subset, { ...inputs, ...guards } as never) },
          ),
        )
      },
    ),
  )
  const clearAssignment = (type: (typeof OTHER_TYPES)[number] | 'connection', name: Name) =>
    stage(
      (t) => {
        const policy = records.get(t)?.policies[type]
        return policy ? [{ tokenAddress: t, policy }] : []
      },
      (key) => stepId(ctx, 'applyMultiTokenPoolTokenPolicyUpdates', type, key),
      ({ id, items, dependsOn }) => {
        const inputs = {
          ...base,
          recordType: type,
          assignments: items.map((i) => ({ tokenAddress: i.tokenAddress, policyName: null })),
        }
        specs.push(
          specOf(
            ctx,
            {
              id,
              name,
              operation: 'applyMultiTokenPoolTokenPolicyUpdates',
              dependsOn,
              summary: `clear the ${type} policy of ${items.length} token(s)${type === 'connection' ? ': their policy lanes close' : ''}`,
              inputs,
              writeSet: [
                ...new Set(
                  items.flatMap((i) => [
                    keys.assign(pcm.address, type, i.tokenAddress),
                    keys.members(pcm.address, type, i.policy),
                  ]),
                ),
              ],
              guardReads: [],
              signer: pcmSigner(ctx, tokenRolesGate(type)),
              progress: items.length,
            },
            { run: bindOp(chain, OPS.assign, { ...inputs, ...guards } as never) },
          ),
        )
      },
    )
  advance(clearAssignment('connection', 'clearConnectionPolicy'))
  const removeInline = (
    type: (typeof OTHER_TYPES)[number] | 'connection',
    name: Name,
    pick: (r: { poolDataFormat?: string }) => boolean = () => true,
  ) =>
    stage(
      (t) =>
        (
          (records.get(t)?.inline[type] ?? []) as {
            remoteChainSelector: bigint
            poolDataFormat?: string
          }[]
        )
          .filter(pick)
          .map((r) => ({ tokenAddress: t, remoteChainSelector: r.remoteChainSelector })),
      (key) =>
        stepId(ctx, OPS.inline[type].name, name === 'clearLegacySend' ? 'legacy' : undefined, key),
      ({ id, items: remove, dependsOn }) => {
        const inputs = { ...base, remove }
        specs.push(
          specOf(
            ctx,
            {
              id,
              name,
              operation: OPS.inline[type].name,
              dependsOn,
              summary: `remove ${remove.length} inline ${type} record(s)${name === 'clearLegacySend' ? ' (the legacy send)' : ''}`,
              inputs,
              writeSet: remove.map((r) =>
                keys.inline(pcm.address, type, r.tokenAddress, r.remoteChainSelector),
              ),
              guardReads: [],
              signer: pcmSigner(ctx, tokenRolesGate(type)),
              progress: remove.length,
            },
            { run: bindOp(chain, OPS.inline[type] as never, { ...inputs, ...guards }) },
          ),
        )
      },
    )
  advance(removeInline('connection', 'removeInlineConnections'))

  // ── 4. then the other records: policy assignments, the legacy send, the inline records ──
  //    (each waits only for the connection to close, so they share a wave)
  const recordIds = new Map<string, string[]>()
  const note = (ids: Map<string, string>) => {
    for (const [t, id] of ids) recordIds.set(t, [...(recordIds.get(t) ?? []), id])
  }
  for (const type of OTHER_TYPES) note(clearAssignment(type, 'clearOtherPolicies'))
  for (const type of OTHER_TYPES)
    if (type === 'remotePool') {
      note(removeInline(type, 'clearLegacySend', (r) => r.poolDataFormat === 'legacy'))
      note(removeInline(type, 'removeInlineRecords', (r) => r.poolDataFormat !== 'legacy'))
    } else note(removeInline(type, 'removeInlineRecords'))
  for (const [t, ids] of recordIds) after.get(t)!.push(...ids)

  // ── 5. deregister the profiles, then delist each token ──
  advance(
    stage(
      (t) => (records.get(t)?.profile?.isRegistered ? [t] : []),
      (key) => stepId(ctx, 'applyMultiTokenPoolTokenProfileUpdates', key),
      ({ id, tokens: ts, dependsOn }) => {
        const inputs = { ...base, tokensToRemove: ts }
        specs.push(
          specOf(
            ctx,
            {
              id,
              name: 'deregisterToken',
              operation: 'applyMultiTokenPoolTokenProfileUpdates',
              dependsOn,
              summary: `deregister ${ts.length} token(s) from the PoolConfigManager`,
              inputs,
              writeSet: ts.map((t) => keys.profile(pcm.address, t)),
              guardReads: [],
              signer: pcmSigner(ctx, ['CONFIG_ROLE', 'TOKEN_MANAGER_ROLE']),
              progress: ts.length,
            },
            { run: bindOp(chain, OPS.profiles, { ...inputs, ...guards } as never) },
          ),
        )
      },
    ),
  )
  if (parsed.registryAddress) {
    const tar = await chain.getTokenAdminRegistryFor(parsed.registryAddress)
    for (const T of tokens) {
      if ((await readRegistryPool(chain, tar, T)) !== parsed.pool) continue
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
            dependsOn: depsOf([T]),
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
