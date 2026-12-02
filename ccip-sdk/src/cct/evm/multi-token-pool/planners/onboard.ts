/**
 * `onboardMultiTokenPoolTokens` on EVM: the token expansion (spec:1531-1577) from chain state, each
 * step an existing op with its guards. New tokens are paused outbound first (a token pause stops no
 * other token), their records written, the connection opened last and only to the exact lane set
 * the input lists (addendum §3.2), the registry pointed at the pool, every lane checked, and the
 * pause this run set lifted when `unpause` asks.
 *
 * @packageDocumentation
 */

import { ZeroAddress, dataLength, getAddress, id as keccakId } from 'ethers'

import type { LaneRecordType } from '../../../../chain.ts'
import { EVMChain } from '../../../../evm/index.ts'
import { LANE_RECORD_TYPES } from '../../../../evm/multi-token-pool.ts'
import { encodeFinality } from '../../../../extra-args.ts'
import { canonicalHash } from '../../../canonical.ts'
import { CCTParamsInvalidError } from '../../../errors.ts'
import { stableChunks, unpauseDecision } from '../../../multi-token-pool-plan-engine.ts'
import type {
  MultiTokenPoolLaneFinding,
  MultiTokenPoolPlanBlock,
  MultiTokenPoolRemoteToken,
} from '../../../multi-token-pool.ts'
import { encodePolicyName } from '../../pool-config-manager/contracts.ts'
import { shortBytesOverhead } from '../../pool-config-manager/guards.ts'
import type { MultiTokenPoolTokenProfile } from '../../pool-config-manager/operations/apply-multi-token-pool-token-profile-updates.ts'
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
  PauseMultiTokenPoolTokens,
  UnpauseMultiTokenPoolTokens,
} from '../../pool-config-manager/operations/index.ts'
import {
  type MultiTokenPoolInlineRecord,
  type MultiTokenPoolRecordChange,
  type MultiTokenPoolRecordState,
  applyMultiTokenPoolRecordChanges,
  resolveMultiTokenPoolLanes,
  tokenRecordsOf,
} from '../../pool-config-manager/projection.ts'
import { readRegistryPool } from '../../pool-config-manager/serving-pools.ts'
import { isMissingFunction } from '../../query.ts'
import { AcceptAdmin, RegisterAdmin, SetPool } from '../../token-admin-registry/operations/index.ts'
import { GrantMintAndBurnRoles } from '../../token/operations/grant-mint-and-burn-roles.ts'
import { IsBurner } from '../../token/operations/is-burner.ts'
import { IsMinter } from '../../token/operations/is-minter.ts'
import { validateAddress, validateArray, validateNonZeroAddress } from '../../validate.ts'
import { policyRolesGate, tokenRolesGate } from '../contracts.ts'
import {
  type Expansion,
  type PlannerContext,
  type StepRun,
  type StepSpec,
  bindOp,
  keys,
  readsOf,
  runScopedId,
  specOf,
  stepId,
} from './context.ts'
import {
  checkThenGoingLive,
  guardsOf,
  mergeAll,
  refuseSolanaOptions,
  sameRemote,
} from './flow-common.ts'
import type {
  MultiTokenPoolTokenChainOverrides,
  MultiTokenPoolTokenOnboardingStepName,
  OnboardMultiTokenPoolTokensParams,
} from './types.ts'

type Name = MultiTokenPoolTokenOnboardingStepName

/** The non-connection record types, in the spec's write order. */
const RECORD_TYPES = ['remotePool', 'rateLimit', 'fee', 'destOverhead', 'security'] as const
type RecordType = (typeof RECORD_TYPES)[number]

const ASSIGN_STEP = {
  remotePool: 'assignRemotePoolPolicy',
  rateLimit: 'assignRateLimitPolicy',
  fee: 'assignFeePolicy',
  destOverhead: 'assignDestOverheadPolicy',
  security: 'assignSecurityPolicy',
} as const satisfies Record<RecordType, Name>

const INLINE_STEP = {
  remotePool: 'setInlineRemotePools',
  rateLimit: 'setInlineRateLimits',
  fee: 'setInlineFees',
  destOverhead: 'setInlineDestOverheads',
  security: 'setInlineSecurity',
} as const satisfies Record<RecordType, Name>

/** The override field of each inline record type, and the inline record it becomes. */
const INLINE_FIELD = {
  remotePool: 'remotePool',
  rateLimit: 'rateLimits',
  fee: 'feeConfig',
  destOverhead: 'destOverheadConfig',
  security: 'securityConfig',
} as const satisfies Record<RecordType, keyof MultiTokenPoolTokenChainOverrides>

const INLINE_OPS = {
  remotePool: new ApplyMultiTokenPoolInlineRemotePoolConfigUpdates(),
  rateLimit: new ApplyMultiTokenPoolInlineRateLimitConfigUpdates(),
  fee: new ApplyMultiTokenPoolInlineFeeConfigUpdates(),
  destOverhead: new ApplyMultiTokenPoolInlineDestOverheadConfigUpdates(),
  security: new ApplyMultiTokenPoolInlineSecurityConfigUpdates(),
} as const

const OPS = {
  pause: new PauseMultiTokenPoolTokens(),
  unpause: new UnpauseMultiTokenPoolTokens(),
  profiles: new ApplyMultiTokenPoolTokenProfileUpdates(),
  assign: new ApplyMultiTokenPoolTokenPolicyUpdates(),
  connection: new ApplyMultiTokenPoolInlineConnectionConfigUpdates(),
  subset: new ApplyMultiTokenPoolSubsetTokenUpdates(),
  grant: new GrantMintAndBurnRoles(),
  register: new RegisterAdmin(),
  accept: new AcceptAdmin(),
  setPool: new SetPool(),
  isMinter: new IsMinter(),
  isBurner: new IsBurner(),
} as const

/** One parsed token. @internal */
export type ParsedOnboardingToken = {
  tokenAddress: string
  remoteTokens: MultiTokenPoolRemoteToken[]
  /** The policy per type after the plan (`policy`, overridden by `evm.policies`); absent: unchanged. */
  policies: Partial<Record<LaneRecordType, string>>
  profile: MultiTokenPoolTokenProfile
  chains: MultiTokenPoolTokenChainOverrides[]
  registryModule?: string
}

/** Parsed `onboardMultiTokenPoolTokens` params. @internal */
export type ParsedOnboarding = {
  pool: string
  registryAddress: string
  tokens: ParsedOnboardingToken[]
  unpause: boolean
  chunkSize: number
  allowDroppingDefaultCCVs?: boolean
  /**
   * Set by the migration planner only (never an input): the legacy pool the registry may still name
   * for the token, which the switch replaces.
   */
  migratingFrom?: string
}

/** Tokens per chunked PCM call by default. */
const DEFAULT_CHUNK = 50

/**
 * Validates the input before any RPC: addresses, distinct tokens, a non-empty exact lane set per
 * token with distinct chains, every inline override on a listed chain, and valid policy names.
 * @throws {@link CCTParamsInvalidError} naming the dotted path
 * @internal
 */
export function parseOnboarding(
  operation: string,
  params: OnboardMultiTokenPoolTokensParams,
): ParsedOnboarding {
  validateNonZeroAddress(operation, 'poolAddress', params.poolAddress)
  validateAddress(operation, 'registryAddress', params.registryAddress)
  validateArray(operation, 'tokens', params.tokens)
  if (!params.tokens.length)
    throw new CCTParamsInvalidError(operation, 'tokens', 'must list at least one token')
  refuseSolanaOptions(operation, params)
  const chunkSize = params.evm?.chunkSize ?? DEFAULT_CHUNK
  if (!Number.isInteger(chunkSize) || chunkSize < 1)
    throw new CCTParamsInvalidError(operation, 'evm.chunkSize', 'must be a positive integer')
  const seen = new Set<string>()
  const tokens = params.tokens.map((t, i): ParsedOnboardingToken => {
    const at = `tokens[${i}]`
    refuseSolanaOptions(operation, t, `${at}.`)
    validateNonZeroAddress(operation, `${at}.tokenAddress`, t.tokenAddress)
    const tokenAddress = getAddress(t.tokenAddress)
    if (seen.has(tokenAddress))
      throw new CCTParamsInvalidError(
        operation,
        `${at}.tokenAddress`,
        `${tokenAddress} is listed twice`,
      )
    seen.add(tokenAddress)
    // a JavaScript caller may omit it
    if (!(t.evm as unknown) || typeof t.evm !== 'object')
      throw new CCTParamsInvalidError(operation, `${at}.evm`, "is required: the token's profile")
    validateArray(operation, `${at}.remoteTokens`, t.remoteTokens)
    if (!t.remoteTokens.length)
      throw new CCTParamsInvalidError(
        operation,
        `${at}.remoteTokens`,
        'must list every remote chain the token gets a lane to (the exact lane set)',
      )
    const chains = new Set<bigint>()
    t.remoteTokens.forEach((r, j) => {
      if (typeof r.remoteChainSelector !== 'bigint' || chains.has(r.remoteChainSelector))
        throw new CCTParamsInvalidError(
          operation,
          `${at}.remoteTokens[${j}].remoteChainSelector`,
          'must be a distinct bigint chain selector',
        )
      chains.add(r.remoteChainSelector)
      if (typeof r.remoteTokenAddress !== 'string' || !r.remoteTokenAddress)
        throw new CCTParamsInvalidError(
          operation,
          `${at}.remoteTokens[${j}].remoteTokenAddress`,
          'must be the counterpart token',
        )
      if (
        !Number.isInteger(r.remoteTokenDecimals) ||
        r.remoteTokenDecimals < 0 ||
        r.remoteTokenDecimals > 255
      )
        throw new CCTParamsInvalidError(
          operation,
          `${at}.remoteTokens[${j}].remoteTokenDecimals`,
          'must be an integer 0-255',
        )
    })
    const overrides = t.evm.chains ?? []
    overrides.forEach((c, j) => {
      if (!chains.has(c.remoteChainSelector))
        throw new CCTParamsInvalidError(
          operation,
          `${at}.evm.chains[${j}].remoteChainSelector`,
          `${c.remoteChainSelector} is not in remoteTokens: an inline record never opens a lane the input does not list`,
        )
    })
    const policies: Partial<Record<LaneRecordType, string>> = {}
    for (const type of ['connection', ...RECORD_TYPES] as const) {
      const name = t.evm.policies?.[type] ?? t.policy
      if (name === undefined) continue
      encodePolicyName(
        operation,
        t.evm.policies?.[type] !== undefined ? `${at}.evm.policies.${type}` : `${at}.policy`,
        name,
      )
      policies[type] = name
    }
    const { policies: _p, chains: _c, registryModule, ...profile } = t.evm
    if (registryModule !== undefined)
      validateAddress(operation, `${at}.evm.registryModule`, registryModule)
    return {
      tokenAddress,
      remoteTokens: t.remoteTokens,
      policies,
      profile: { ...profile, tokenAddress },
      chains: overrides,
      ...(registryModule && { registryModule }),
    }
  })
  return {
    pool: getAddress(params.poolAddress),
    registryAddress: getAddress(params.registryAddress),
    tokens,
    unpause: !!params.unpause,
    chunkSize,
    ...(params.evm?.allowDroppingDefaultCCVs && { allowDroppingDefaultCCVs: true }),
  }
}

/** The lane a token gets per listed chain, both directions (the intended opening). */
const opening = (t: ParsedOnboardingToken) =>
  t.remoteTokens.map((r) => ({
    tokenAddress: t.tokenAddress,
    remoteChainSelector: r.remoteChainSelector,
    directions: ['outbound', 'inbound'] as ('outbound' | 'inbound')[],
  }))

/**
 * The onboarding expansion from one state read.
 * @throws {@link CCTParamsInvalidError} if a token's lane set after the plan would differ from its
 *   `remoteTokens` (§3.2), or a counterpart's decimals do not match the remote token
 * @internal
 */
export async function expandOnboarding(
  ctx: PlannerContext,
  parsed: ParsedOnboarding,
): Promise<Expansion<Name>> {
  const { chain, pcm } = ctx
  const reads = readsOf(ctx)
  const blockTag = await reads.latestBlock(chain)
  const tokenAddresses = parsed.tokens.map((t) => t.tokenAddress)
  const [{ state }, tar] = await Promise.all([
    reads.recordState(chain, pcm.address, pcm.version, { blockTag, tokenAddresses }),
    chain.getTokenAdminRegistryFor(parsed.registryAddress),
  ])
  const specs: StepSpec<Name>[] = []
  const blocks: MultiTokenPoolPlanBlock[] = []
  const findings: MultiTokenPoolLaneFinding[] = []
  const pcmSigner = (anyOf: readonly string[], tokenAddress?: string) => ({
    kind: 'pcm-role' as const,
    on: pcm.address,
    anyOf: [...anyOf],
    ...(tokenAddress && { tokenAddress }),
  })
  const base = { poolAddress: parsed.pool }
  // the shared guard options (the migration window included)
  const guards = guardsOf(ctx, parsed.allowDroppingDefaultCCVs)

  // ── per-token state ──
  const records = new Map(
    parsed.tokens.map((t) => [t.tokenAddress, tokenRecordsOf(state, t.tokenAddress)]),
  )
  const connectionOf = (t: ParsedOnboardingToken) =>
    t.policies.connection ?? records.get(t.tokenAddress)?.policies.connection ?? null
  const registry = new Map(
    await Promise.all(
      parsed.tokens.map(
        async (t) =>
          [
            t.tokenAddress,
            // the TAR entry read directly, so a proposed administrator who has not accepted yet is
            // visible (core's getRegistryTokenConfig throws while the administrator is zero: P4-B1);
            // a zero field is unset; any read failure propagates (m10)
            await reads.registryEntry(chain, tar, t.tokenAddress, blockTag),
          ] as const,
      ),
    ),
  )

  // a token the registry routes through another pool is live there: moving it is a migration (M1)
  parsed.tokens.forEach((t, i) => {
    const pool = registry.get(t.tokenAddress)?.tokenPool
    if (
      pool &&
      pool !== ZeroAddress &&
      getAddress(pool) !== parsed.pool &&
      getAddress(pool) !== parsed.migratingFrom
    )
      throw new CCTParamsInvalidError(
        ctx.operation,
        `tokens[${i}].tokenAddress`,
        `the registry routes ${t.tokenAddress} through ${getAddress(pool)}: switching a live token is a migration (migrateTokenPoolToMultiTokenPool), or delist it there first`,
      )
  })
  // not live through this pool yet: paused before the switch, whatever lanes it already has (M1)
  const notLive = (t: string) =>
    !registry.get(t)?.tokenPool || getAddress(registry.get(t)!.tokenPool!) !== parsed.pool

  // ── the exact lane set after the plan (§3.2), and the subset adds it needs ──
  const subsetAdds: { tokenAddress: string; policyName: string; remoteChainSelector: bigint }[] = []
  parsed.tokens.forEach((t, i) => {
    const listed = new Set(t.remoteTokens.map((r) => r.remoteChainSelector))
    const policy = connectionOf(t)
    const inlineChains = new Set(
      (records.get(t.tokenAddress)?.inline.connection ?? []).map((c) => c.remoteChainSelector),
    )
    const recordsOf = policy ? state.policies.connection.filter((r) => r.policyName === policy) : []
    for (const r of recordsOf)
      if (!r.onlySubsetTokens && !listed.has(r.remoteChainSelector))
        throw new CCTParamsInvalidError(
          ctx.operation,
          `tokens[${i}].remoteTokens`,
          `policy ${policy} opens chain ${r.remoteChainSelector} to every assigned token; list ${r.remoteChainSelector}, or make its record subset-only`,
        )
    // lanes the token already has outside the list: an inline connection, or a subset membership of
    // its policy (m6): refused at plan time, not at the step's build
    for (const c of inlineChains)
      if (!listed.has(c))
        throw new CCTParamsInvalidError(
          ctx.operation,
          `tokens[${i}].remoteTokens`,
          `${t.tokenAddress} has an inline connection to chain ${c}, which the list leaves out; list ${c}, or close that lane first (closeMultiTokenPoolLane)`,
        )
    for (const r of recordsOf)
      if (
        r.onlySubsetTokens &&
        !listed.has(r.remoteChainSelector) &&
        r.subsetTokens.some((x) => getAddress(x) === t.tokenAddress)
      )
        throw new CCTParamsInvalidError(
          ctx.operation,
          `tokens[${i}].remoteTokens`,
          `${t.tokenAddress} is in the subset of chain ${r.remoteChainSelector} of policy ${policy}, which the list leaves out; list ${r.remoteChainSelector}, or close that lane first`,
        )
    t.remoteTokens.forEach((rt, j) => {
      const record = recordsOf.find((r) => r.remoteChainSelector === rt.remoteChainSelector)
      // a migration connects each legacy lane inline (its records come from the legacy pool)
      if (!record && !inlineChains.has(rt.remoteChainSelector) && !parsed.migratingFrom)
        throw new CCTParamsInvalidError(
          ctx.operation,
          `tokens[${i}].remoteTokens[${j}]`,
          `no connection record for chain ${rt.remoteChainSelector} in policy ${policy ?? '(none)'}; enable the chain first`,
        )
      if (
        record?.onlySubsetTokens &&
        !record.subsetTokens.some((s) => getAddress(s) === t.tokenAddress)
      )
        subsetAdds.push({
          tokenAddress: t.tokenAddress,
          policyName: record.policyName,
          remoteChainSelector: rt.remoteChainSelector,
        })
    })
  })

  // ── counterpart decimals, checked where the remote chain can be read ──
  await checkRemoteDecimals(ctx, parsed, findings)

  // ── 1. pause new tokens (no lane yet, not paused): run-scoped, chunked over the whole input ──
  const lanesOf = (t: string) => {
    const r = records.get(t)
    return !!r?.policies.connection || !!r?.inline.connection?.length
  }
  const isPaused = (t: string) => !!records.get(t)?.isOutboundPaused
  const needsPause = (t: ParsedOnboardingToken) =>
    (!lanesOf(t.tokenAddress) || notLive(t.tokenAddress)) && !isPaused(t.tokenAddress)
  const pauseChunks = stableChunks(
    parsed.tokens,
    parsed.chunkSize,
    needsPause,
    (t) => t.tokenAddress,
  )
  // the pause id names exactly the tokens it pauses (E10 review B2): a mask over its chunk's tokens,
  // so once it landed, the unpause lifts those and no other pause on the chunk
  const fullChunkOf = (key: string) => {
    const i = parsed.tokens.findIndex((t) => t.tokenAddress === key)
    return parsed.tokens.slice(i, i + parsed.chunkSize)
  }
  const maskOf = (key: string, paused: readonly ParsedOnboardingToken[]) =>
    fullChunkOf(key)
      .reduce((m, t, i) => (paused.includes(t) ? m | (1n << BigInt(i)) : m), 0n)
      .toString(16)
  // the mask is bound to the chunk's token list (R-M2): a resume whose chunk lists other tokens never
  // maps the mask's bits onto them
  const listHashOf = (key: string) =>
    keccakId(
      fullChunkOf(key)
        .map((t) => t.tokenAddress.toLowerCase())
        .join(','),
    ).slice(2, 10)
  const pauseIdOf = (key: string, mask: string) =>
    runScopedId(ctx, 'pauseMultiTokenPoolTokens', key, `m${mask}`, `c${listHashOf(key)}`)
  // a landed pause of this run for the chunk: the tokens its mask names, or `changed` when the
  // chunk's token list is not the one the pause was planned on
  const landedPauseOf = (
    key: string,
  ):
    | { id: string; tokens: ParsedOnboardingToken[] }
    | { id: string; changed: true }
    | undefined => {
    const prefix = stepId(ctx, 'pauseMultiTokenPoolTokens', key, 'm')
    const suffix = `/run-${ctx.runId}`
    for (const landedId of ctx.landed)
      if (landedId.startsWith(prefix) && landedId.endsWith(suffix)) {
        const [mask, list] = landedId.slice(prefix.length, -suffix.length).split('/c')
        if (list !== listHashOf(key)) return { id: landedId, changed: true }
        const bits = BigInt(`0x${mask}`)
        return {
          id: landedId,
          tokens: fullChunkOf(key).filter((_, i) => (bits >> BigInt(i)) & 1n),
        }
      }
    return undefined
  }
  for (const chunk of pauseChunks.chunks)
    specs.push(
      specOf(
        ctx,
        {
          id: pauseIdOf(chunk.key, maskOf(chunk.key, chunk.items)),
          name: 'pauseNewTokens',
          operation: 'pauseMultiTokenPoolTokens',
          summary: `pause ${chunk.items.length} new token(s) outbound before their lanes open`,
          inputs: {
            ...base,
            tokenAddresses: chunk.items.map((t) => t.tokenAddress),
            direction: 'outbound',
          },
          writeSet: chunk.items.map((t) => keys.pauseToken(pcm.address, t.tokenAddress)),
          guardReads: [],
          signer: pcmSigner(['DEFAULT_ADMIN_ROLE', 'PAUSER_ROLE']),
          progress: chunk.items.length,
        },
        {
          run: bindOp(chain, OPS.pause, {
            ...base,
            tokenAddresses: chunk.items.map((t) => t.tokenAddress),
            direction: 'outbound',
          }),
        },
      ),
    )
  const plannedPauseOf = new Map(
    pauseChunks.chunks.map((c) => [c.key, pauseIdOf(c.key, maskOf(c.key, c.items))]),
  )
  const pauseFor = (t: string) =>
    plannedPauseOf.get(
      pauseChunks.chunkKeyOf.get(parsed.tokens.find((p) => p.tokenAddress === t)!)!,
    ) ?? ''
  const pausePlanned = new Set(specs.map((s) => s.step.id))
  const afterPause = (t: string) => (pausePlanned.has(pauseFor(t)) ? [pauseFor(t)] : [])

  // ── 2-4. token roles and registry admin ──
  const adminSteps = new Map<string, string[]>()
  for (const t of parsed.tokens) {
    const flavor = t.profile.lockOrBurnFlavor
    if (flavor !== 'lock') {
      const [minter, burner] = await Promise.all([
        reads.isMinter(chain, t.tokenAddress, parsed.pool).catch(missingAsFalse),
        flavor === 'burn-to-address'
          ? true
          : reads.isBurner(chain, t.tokenAddress, parsed.pool).catch(missingAsFalse),
      ])
      if (!minter || !burner) {
        const inputs = { tokenAddress: t.tokenAddress, burnAndMinter: parsed.pool }
        specs.push(
          specOf(
            ctx,
            {
              id: stepId(ctx, 'grantMintAndBurnRoles', t.tokenAddress),
              name: 'grantMintAndBurnRoles',
              operation: 'grantMintAndBurnRoles',
              summary: `grant the pool the mint and burn roles of ${t.tokenAddress}`,
              inputs,
              writeSet: [keys.tokenRoles(t.tokenAddress)],
              guardReads: [],
              signer: { kind: 'token-role-admin', tokenAddress: t.tokenAddress },
            },
            { run: bindOp(chain, OPS.grant, inputs) },
          ),
        )
      }
    }
    const config = registry.get(t.tokenAddress)
    const admin = config?.administrator
    const pending = config?.pendingAdministrator
    const ids: string[] = []
    if (!admin && !pending) {
      if (!t.registryModule)
        blocks.push({
          reason: `${t.tokenAddress} has no administrator in the TokenAdminRegistry: pass evm.registryModule for registerAdmin`,
          steps: [stepId(ctx, 'registerAdmin', t.tokenAddress)],
        })
      else {
        const inputs = {
          tokenAddress: t.tokenAddress,
          registryModule: t.registryModule,
          address: parsed.registryAddress,
        }
        const id = stepId(ctx, 'registerAdmin', t.tokenAddress)
        specs.push(
          specOf(
            ctx,
            {
              id,
              name: 'registerAdmin',
              operation: 'registerAdmin',
              summary: `propose the administrator of ${t.tokenAddress} in the TokenAdminRegistry`,
              inputs,
              writeSet: [keys.tokenAdmin(t.tokenAddress)],
              guardReads: [],
              signer: { kind: 'token-owner', tokenAddress: t.tokenAddress },
            },
            { run: bindOp(chain, OPS.register, inputs) },
          ),
        )
        ids.push(id)
      }
    }
    if (!admin) {
      const inputs = { tokenAddress: t.tokenAddress, address: parsed.registryAddress }
      const id = stepId(ctx, 'acceptAdmin', t.tokenAddress)
      specs.push(
        specOf(
          ctx,
          {
            id,
            name: 'acceptAdmin',
            operation: 'acceptAdmin',
            dependsOn: [...ids],
            summary: `accept the administrator role of ${t.tokenAddress}`,
            inputs,
            writeSet: [keys.tokenAdmin(t.tokenAddress)],
            guardReads: [],
            signer: {
              kind: 'token-admin',
              tokenAddress: t.tokenAddress,
              ...(pending && { address: getAddress(pending) }),
            },
          },
          { run: bindOp(chain, OPS.accept, inputs) },
        ),
      )
      ids.push(id)
    }
    adminSteps.set(t.tokenAddress, ids)
  }

  // ── 5. register the profiles of unregistered tokens ──
  const registered = (t: ParsedOnboardingToken) =>
    !!records.get(t.tokenAddress)?.profile?.isRegistered
  // a registered token keeps its profile: an input that differs is refused, never ignored (m1)
  parsed.tokens.forEach((t, i) => {
    const now = records.get(t.tokenAddress)?.profile
    if (!now?.isRegistered) return
    const want = t.profile
    const differs: [string, unknown, unknown][] = [
      ['lockOrBurnFlavor', now.lockOrBurnFlavor, want.lockOrBurnFlavor],
      [
        'allowedFinality',
        encodeFinality(now.allowedFinality),
        encodeFinality(want.allowedFinality),
      ],
      [
        'lockOrBurnAddress',
        now.lockOrBurnAddress?.toLowerCase() ?? null,
        want.lockOrBurnAddress?.toLowerCase() ?? null,
      ],
      [
        'additionalPoolDataProvider',
        now.additionalPoolDataProvider?.toLowerCase() ?? null,
        want.additionalPoolDataProvider?.toLowerCase() ?? null,
      ],
      ...(want.localDecimals !== undefined
        ? [['localDecimals', now.localDecimals, want.localDecimals] as [string, unknown, unknown]]
        : []),
    ]
    const d = differs.find(([, a, b]) => a !== b)
    if (d)
      throw new CCTParamsInvalidError(
        ctx.operation,
        `tokens[${i}].evm.${d[0]}`,
        `${t.tokenAddress} is registered with another ${d[0]}: onboarding does not change a profile; update it with applyMultiTokenPoolTokenProfileUpdates, or pass the registered value`,
      )
  })
  const profileChunks = stableChunks(
    parsed.tokens,
    parsed.chunkSize,
    (t) => !registered(t),
    (t) => t.tokenAddress,
  )
  const profileIdOf = new Map<string, string>()
  for (const chunk of profileChunks.chunks) {
    const id = stepId(ctx, 'applyMultiTokenPoolTokenProfileUpdates', chunk.key)
    for (const t of chunk.items) profileIdOf.set(t.tokenAddress, id)
    const inputs = { ...base, profilesToSet: chunk.items.map((t) => t.profile) }
    specs.push(
      specOf(
        ctx,
        {
          id,
          name: 'registerProfiles',
          operation: 'applyMultiTokenPoolTokenProfileUpdates',
          dependsOn: chunk.items.flatMap((t) => afterPause(t.tokenAddress)),
          summary: `register ${chunk.items.length} token profile(s)`,
          inputs,
          writeSet: chunk.items.map((t) => keys.profile(pcm.address, t.tokenAddress)),
          guardReads: [],
          signer: pcmSigner(['CONFIG_ROLE', 'TOKEN_MANAGER_ROLE']),
          progress: chunk.items.length,
        },
        { run: bindOp(chain, OPS.profiles, { ...inputs, ...guards }) },
      ),
    )
  }
  const afterProfile = (t: string) => {
    const id = profileIdOf.get(t)
    return [...afterPause(t), ...(id ? [id] : [])]
  }

  // ── 6. non-connection policy assignments, per type ──
  const recordStepsOf = new Map<string, string[]>()
  const noteRecordStep = (t: string, id: string) =>
    recordStepsOf.set(t, [...(recordStepsOf.get(t) ?? []), id])
  for (const type of RECORD_TYPES) {
    const changing = parsed.tokens.filter(
      (t) =>
        t.policies[type] !== undefined &&
        records.get(t.tokenAddress)?.policies[type] !== t.policies[type],
    )
    const chunks = stableChunks(
      parsed.tokens.filter((t) => t.policies[type] !== undefined),
      parsed.chunkSize,
      (t) => changing.includes(t),
      (t) => t.tokenAddress,
    )
    for (const chunk of chunks.chunks) {
      const id = stepId(ctx, 'applyMultiTokenPoolTokenPolicyUpdates', type, chunk.key)
      const inputs = {
        ...base,
        recordType: type,
        assignments: chunk.items.map((t) => ({
          tokenAddress: t.tokenAddress,
          policyName: t.policies[type]!,
        })),
      }
      specs.push(
        specOf(
          ctx,
          {
            id,
            name: ASSIGN_STEP[type],
            operation: 'applyMultiTokenPoolTokenPolicyUpdates',
            dependsOn: chunk.items.flatMap((t) => afterProfile(t.tokenAddress)),
            summary: `assign the ${type} policy of ${chunk.items.length} token(s)`,
            inputs,
            writeSet: chunk.items.flatMap((t) => [
              keys.assign(pcm.address, type, t.tokenAddress),
              keys.members(pcm.address, type, t.policies[type]!),
            ]),
            guardReads: chunk.items.flatMap((t) =>
              t.remoteTokens.map((r) =>
                keys.policy(pcm.address, type, t.policies[type]!, r.remoteChainSelector),
              ),
            ),
            signer: pcmSigner(tokenRolesGate(type)),
            progress: chunk.items.length,
          },
          { run: bindOp(chain, OPS.assign, { ...inputs, ...guards }) },
        ),
      )
      for (const t of chunk.items) noteRecordStep(t.tokenAddress, id)
    }
  }

  // ── 7. inline records, per type (connection last) ──
  for (const type of RECORD_TYPES) {
    const field = INLINE_FIELD[type]
    // every input record, chunked in input order; only the changed ones are written (m3: a record
    // changed by someone else never shifts the other chunks' ids)
    const all = parsed.tokens.flatMap((t) =>
      t.chains
        .filter((c) => c[field] !== undefined)
        .map((c) => ({
          tokenAddress: t.tokenAddress,
          remoteChainSelector: c.remoteChainSelector,
          ...(type === 'remotePool' ? c.remotePool : { [field]: c[field] }),
        })),
    )
    const changed = (rec: (typeof all)[number]) => {
      const now = (records.get(rec.tokenAddress)?.inline[type] ?? []).find(
        (r) => r.remoteChainSelector === rec.remoteChainSelector,
      )
      return !now || canonicalHash(now) !== canonicalHash(rec)
    }
    for (const chunk of stableChunks(
      all,
      parsed.chunkSize,
      changed,
      (r) => `${r.tokenAddress}:${r.remoteChainSelector}`,
    ).chunks) {
      const id = stepId(ctx, INLINE_OPS[type].name, chunk.key)
      const inputs = { ...base, set: chunk.items }
      specs.push(
        specOf(
          ctx,
          {
            id,
            name: INLINE_STEP[type],
            operation: INLINE_OPS[type].name,
            dependsOn: chunk.items.flatMap((r) => afterProfile(r.tokenAddress)),
            summary: `set ${chunk.items.length} inline ${type} record(s)`,
            inputs,
            writeSet: chunk.items.map((r) =>
              keys.inline(pcm.address, type, r.tokenAddress, r.remoteChainSelector),
            ),
            guardReads: [],
            signer: pcmSigner(tokenRolesGate(type)),
            progress: chunk.items.length,
          },
          { run: bindOp(chain, INLINE_OPS[type] as never, { ...inputs, ...guards }) },
        ),
      )
      for (const r of chunk.items) noteRecordStep(r.tokenAddress, id)
    }
  }

  // ── 8. inline connections where the provider's answer is not the counterpart ──
  const providerOf = (policy: string | null) =>
    policy
      ? state.policies.remoteTokenAddressProviders.find((p) => p.policyName === policy)?.provider
      : undefined
  const queries = parsed.tokens.flatMap((t) => {
    const provider = providerOf(connectionOf(t))
    return provider
      ? t.remoteTokens.map((r) => ({
          tokenAddress: t.tokenAddress,
          remoteChainSelector: r.remoteChainSelector,
          provider,
        }))
      : []
  })
  const answers = queries.length ? await reads.readProviderAnswers(chain, queries, blockTag) : []
  const connections = parsed.tokens.flatMap((t) => {
    const current = records.get(t.tokenAddress)?.inline.connection ?? []
    return t.remoteTokens
      .filter((r) => {
        const answer = answers.find(
          (a) =>
            a.tokenAddress === t.tokenAddress && a.remoteChainSelector === r.remoteChainSelector,
        )?.remoteToken
        const inline = current.find((c) => c.remoteChainSelector === r.remoteChainSelector)
        if (inline) return !sameRemote(inline.remoteToken, r.remoteTokenAddress)
        return !answer || !sameRemote(answer, r.remoteTokenAddress)
      })
      .map((r) => ({
        tokenAddress: t.tokenAddress,
        remoteChainSelector: r.remoteChainSelector,
        remoteToken: r.remoteTokenAddress,
      }))
  })
  // ── the pool data each lane will send fits its destBytesOverhead (the lane guard's rule, foreseen
  // now on the records after the plan: a UID provider's 32 bytes make long pool data 224 bytes) ──
  await refuseShortBytesOverhead(ctx, parsed, state, connections, blockTag)

  const connectionStepOf = new Map<string, string>()
  for (const chunk of stableChunks(
    connections,
    parsed.chunkSize,
    () => true,
    (r) => `${r.tokenAddress}:${r.remoteChainSelector}`,
  ).chunks) {
    const id = stepId(ctx, 'applyMultiTokenPoolInlineConnectionConfigUpdates', chunk.key)
    const tokensIn = [...new Set(chunk.items.map((r) => r.tokenAddress))]
    const inputs = {
      ...base,
      set: chunk.items,
      confirmOpening: chunk.items.map((r) => ({
        tokenAddress: r.tokenAddress,
        remoteChainSelector: r.remoteChainSelector,
        directions: ['outbound', 'inbound'],
      })),
    }
    specs.push(
      specOf(
        ctx,
        {
          id,
          name: 'setInlineConnections',
          operation: 'applyMultiTokenPoolInlineConnectionConfigUpdates',
          dependsOn: tokensIn.flatMap((t) => [...afterProfile(t), ...(recordStepsOf.get(t) ?? [])]),
          summary: `set ${chunk.items.length} inline connection(s) where the provider's answer is not the counterpart`,
          inputs,
          writeSet: chunk.items.map((r) =>
            keys.inline(pcm.address, 'connection', r.tokenAddress, r.remoteChainSelector),
          ),
          guardReads: [],
          signer: pcmSigner(tokenRolesGate('connection')),
          progress: chunk.items.length,
        },
        { run: bindOp(chain, OPS.connection, { ...inputs, ...guards } as never) },
      ),
    )
    for (const t of tokensIn) connectionStepOf.set(t, id)
  }

  // ── 9. the connection policy, last of a token's records: it opens the lanes ──
  const connecting = parsed.tokens.filter(
    (t) =>
      t.policies.connection !== undefined &&
      records.get(t.tokenAddress)?.policies.connection !== t.policies.connection,
  )
  const assignConnectionOf = new Map<string, string>()
  for (const chunk of stableChunks(
    parsed.tokens.filter((t) => t.policies.connection !== undefined),
    parsed.chunkSize,
    (t) => connecting.includes(t),
    (t) => t.tokenAddress,
  ).chunks) {
    const id = stepId(ctx, 'applyMultiTokenPoolTokenPolicyUpdates', 'connection', chunk.key)
    const inputs = {
      ...base,
      recordType: 'connection' as const,
      assignments: chunk.items.map((t) => ({
        tokenAddress: t.tokenAddress,
        policyName: t.policies.connection!,
      })),
      confirmOpening: chunk.items.flatMap(opening),
    }
    specs.push(
      specOf(
        ctx,
        {
          id,
          name: 'assignConnectionPolicy',
          operation: 'applyMultiTokenPoolTokenPolicyUpdates',
          dependsOn: chunk.items.flatMap((t) => [
            ...afterProfile(t.tokenAddress),
            ...(recordStepsOf.get(t.tokenAddress) ?? []),
            ...(connectionStepOf.has(t.tokenAddress)
              ? [connectionStepOf.get(t.tokenAddress)!]
              : []),
          ]),
          summary: `assign the connection policy of ${chunk.items.length} token(s): their lanes open`,
          inputs,
          writeSet: chunk.items.flatMap((t) => [
            keys.assign(pcm.address, 'connection', t.tokenAddress),
            keys.members(pcm.address, 'connection', t.policies.connection!),
          ]),
          guardReads: chunk.items.flatMap((t) =>
            t.remoteTokens.map((r) =>
              keys.policy(pcm.address, 'connection', t.policies.connection!, r.remoteChainSelector),
            ),
          ),
          signer: pcmSigner(tokenRolesGate('connection')),
          progress: chunk.items.length,
        },
        { run: bindOp(chain, OPS.assign, { ...inputs, ...guards } as never) },
      ),
    )
    for (const t of chunk.items) assignConnectionOf.set(t.tokenAddress, id)
  }

  // ── 10. subset adds on subset-only chains ──
  const subsetStepOf = new Map<string, string[]>()
  for (const chunk of stableChunks(
    subsetAdds,
    parsed.chunkSize,
    () => true,
    (s) => `${s.tokenAddress}:${s.remoteChainSelector}`,
  ).chunks) {
    const id = stepId(ctx, 'applyMultiTokenPoolSubsetTokenUpdates', chunk.key)
    const tokensIn = [...new Set(chunk.items.map((s) => s.tokenAddress))]
    const inputs = {
      ...base,
      add: chunk.items,
      confirmOpening: chunk.items.map((s) => ({
        tokenAddress: s.tokenAddress,
        remoteChainSelector: s.remoteChainSelector,
        directions: ['outbound', 'inbound'],
      })),
    }
    specs.push(
      specOf(
        ctx,
        {
          id,
          name: 'addSubsetTokens',
          operation: 'applyMultiTokenPoolSubsetTokenUpdates',
          dependsOn: tokensIn.flatMap((t) => [
            ...afterProfile(t),
            ...(recordStepsOf.get(t) ?? []),
            ...(assignConnectionOf.has(t) ? [assignConnectionOf.get(t)!] : []),
          ]),
          summary: `admit ${chunk.items.length} token lane(s) to subset-only chain records`,
          inputs,
          writeSet: chunk.items.map((s) =>
            keys.subset(pcm.address, s.policyName, s.remoteChainSelector),
          ),
          guardReads: [],
          signer: pcmSigner(policyRolesGate('connection')),
          progress: chunk.items.length,
        },
        { run: bindOp(chain, OPS.subset, { ...inputs, ...guards } as never) },
      ),
    )
    for (const t of tokensIn) subsetStepOf.set(t, [...(subsetStepOf.get(t) ?? []), id])
  }

  // ── 11. point the registry at the pool ──
  for (const t of parsed.tokens) {
    const now = await readRegistryPool(chain, tar, t.tokenAddress)
    if (now === parsed.pool) continue
    const inputs = {
      tokenAddress: t.tokenAddress,
      poolAddress: parsed.pool,
      address: tar,
      checkLanes: 'all' as const,
      // the switch waits for the token's outbound pause (design §8.2, §7.5)
      requireOutboundPause: true,
      ...(ctx.getChain && { getChain: ctx.getChain }),
      // judged as the check step judges (E10 review m8)
      ...(ctx.remoteAttestations && { remoteAttestations: ctx.remoteAttestations }),
      ...(ctx.thresholds.minDestGasOverhead !== undefined && {
        minDestGasOverhead: ctx.thresholds.minDestGasOverhead,
      }),
      ...(ctx.thresholds.maxTransferFeeBps !== undefined && {
        maxTransferFeeBps: ctx.thresholds.maxTransferFeeBps,
      }),
      ...(ctx.migrationWindowChains?.length && {
        migrationWindowChains: ctx.migrationWindowChains,
      }),
    }
    const admin = registry.get(t.tokenAddress)?.administrator
    specs.push(
      specOf(
        ctx,
        {
          id: stepId(ctx, 'setPool', t.tokenAddress),
          name: 'setPool',
          operation: 'setPool',
          dependsOn: [
            ...(adminSteps.get(t.tokenAddress) ?? []),
            ...afterProfile(t.tokenAddress),
            ...(recordStepsOf.get(t.tokenAddress) ?? []),
            ...(connectionStepOf.has(t.tokenAddress)
              ? [connectionStepOf.get(t.tokenAddress)!]
              : []),
            ...(assignConnectionOf.has(t.tokenAddress)
              ? [assignConnectionOf.get(t.tokenAddress)!]
              : []),
            ...(subsetStepOf.get(t.tokenAddress) ?? []),
          ],
          summary: `point the TokenAdminRegistry entry of ${t.tokenAddress} at the pool`,
          // what the op runs with, but its getChain and attestations (passed fresh, never sealed): the
          // thresholds and a migration's window judge the switch, so they are part of the artifact
          // (E11 review minor 7)
          inputs: {
            tokenAddress: inputs.tokenAddress,
            poolAddress: inputs.poolAddress,
            address: inputs.address,
            checkLanes: inputs.checkLanes,
            requireOutboundPause: inputs.requireOutboundPause,
            ...(inputs.minDestGasOverhead !== undefined && {
              minDestGasOverhead: inputs.minDestGasOverhead,
            }),
            ...(inputs.maxTransferFeeBps !== undefined && {
              maxTransferFeeBps: inputs.maxTransferFeeBps,
            }),
            ...(inputs.migrationWindowChains && {
              migrationWindowChains: inputs.migrationWindowChains,
            }),
          },
          writeSet: [keys.tar(tar, t.tokenAddress)],
          guardReads: t.remoteTokens.map((r) =>
            keys.remote(r.remoteChainSelector, r.remoteTokenAddress),
          ),
          signer: {
            kind: 'token-admin',
            tokenAddress: t.tokenAddress,
            ...(admin && { address: getAddress(admin) }),
          },
        },
        { run: bindOp(chain, OPS.setPool, inputs) },
      ),
    )
  }

  // ── 12. check every listed lane, then 13. lift this run's pauses ──
  const writes = specs.map((s) => s.step.id)
  const lanes = parsed.tokens.flatMap((t) =>
    t.remoteTokens.map((r) => ({
      tokenAddress: t.tokenAddress,
      remoteChainSelector: r.remoteChainSelector,
    })),
  )
  const checkId = stepId(ctx, 'checkLanes')
  specs.push(
    specOf(
      ctx,
      {
        id: checkId,
        name: 'checkLanes',
        operation: 'checkMultiTokenPoolLane',
        dependsOn: writes,
        summary: `check ${lanes.length} lane(s) before they go live`,
        inputs: { lanes: lanes.map((l) => [l.tokenAddress, l.remoteChainSelector]) },
        writeSet: [],
        guardReads: lanes.map((l) =>
          keys.inline(pcm.address, 'connection', l.tokenAddress, l.remoteChainSelector),
        ),
        signer: { kind: 'anyone' },
        progress: lanes.length,
      },
      {
        // the lanes as configured, then as they go live: each planned unpause is built (its op's
        // guard judges the lanes it makes live outbound, with no onboarding exception)
        evaluate: () => checkThenGoingLive(ctx, lanes, unpauseRuns),
      },
    ),
  )
  const unpauseRuns: StepRun[] = []
  if (parsed.unpause)
    for (const chunk of stableChunks(
      parsed.tokens,
      parsed.chunkSize,
      () => true,
      (t) => t.tokenAddress,
    ).chunks) {
      // lift only the tokens this run's pause step paused: planned now, or named by its landed id;
      // a pause another party set, on any token of the chunk, is never lifted (B2)
      const plannedId = plannedPauseOf.get(chunk.key)
      const found = plannedId ? undefined : landedPauseOf(chunk.key)
      const unpauseStepId = runScopedId(ctx, 'unpauseMultiTokenPoolTokens', chunk.key)
      if (found && 'changed' in found) {
        blocks.push({
          reason: `this run's pause ${found.id} was planned on another token list for this chunk: resume with the same tokens in the same order, or lift its pause yourself`,
        })
        continue
      }
      const landed = found
      // no pause of this run is known for the chunk, yet some of its tokens are paused: this run's,
      // if landedStepIds were not passed, or someone else's; never a silent end (R-M1)
      if (!plannedId && !landed) {
        const pausedNow = chunk.items.filter((t) => isPaused(t.tokenAddress))
        if (pausedNow.length)
          blocks.push({
            reason: `${pausedNow.map((t) => t.tokenAddress).join(', ')} paused outbound, by no pause this call knows of: if this run paused them, pass its runId and landedStepIds to lift them; a pause this run did not set is never lifted`,
          })
        continue
      }
      // a landed pause covers its tokens still paused: none left once this run's unpause landed
      const paused = plannedId
        ? chunk.items.filter(needsPause)
        : (landed?.tokens.filter((t) => isPaused(t.tokenAddress)) ?? [])
      if (!paused.length) continue
      const pauseId = plannedId ?? landed!.id
      // one of this run's pauses lifted by someone else before this run's unpause: not ours to finish
      const lifted = ctx.landed.has(unpauseStepId)
        ? []
        : (landed?.tokens.filter((t) => !isPaused(t.tokenAddress)) ?? [])
      const decision = unpauseDecision({
        pauseStepIds: [pauseId],
        pausePlanned: plannedId ? [pauseId] : [],
        unpauseStepId,
        landed: ctx.landed,
        what: `the outbound of ${paused.length} token(s)`,
        ...(landed && {
          onChain: lifted.length
            ? {
                ok: false as const,
                reason: `${lifted.map((t) => t.tokenAddress).join(', ')} no longer paused outbound`,
              }
            : { ok: true as const },
        }),
      })
      if (!decision.lift) {
        blocks.push(decision.block)
        continue
      }
      const inputs = {
        ...base,
        tokenAddresses: paused.map((t) => t.tokenAddress),
        direction: 'outbound' as const,
      }
      specs.push(
        specOf(
          ctx,
          {
            id: unpauseStepId,
            name: 'unpauseTokens',
            operation: 'unpauseMultiTokenPoolTokens',
            dependsOn: [checkId, ...decision.dependsOn],
            summary: `lift this run's outbound pause of ${paused.length} token(s)`,
            inputs,
            writeSet: paused.map((t) => keys.pauseToken(pcm.address, t.tokenAddress)),
            guardReads: [],
            signer: pcmSigner(['DEFAULT_ADMIN_ROLE', 'UNPAUSER_ROLE']),
            progress: paused.length,
          },
          { run: bindOp(chain, OPS.unpause, { ...inputs, ...guards }) },
        ),
      )
      unpauseRuns.push(specs.at(-1)!.run!)
    }

  return {
    specs,
    ...(blocks.length && { blockedBy: mergeAll(blocks) }),
    findings,
    observedAt: BigInt(blockTag),
  }
}

/**
 * Each counterpart's decimals against the remote token, where `getChain` serves an EVM remote: a
 * mismatch refuses the plan; a remote the SDK cannot read is a warning.
 * @throws {@link CCTParamsInvalidError} on a mismatch, or a remote token that answers no `decimals()`
 * @internal
 */
export async function checkRemoteDecimals(
  ctx: PlannerContext,
  parsed: ParsedOnboarding,
  findings: MultiTokenPoolLaneFinding[],
): Promise<void> {
  for (const [i, t] of parsed.tokens.entries())
    for (const [j, r] of t.remoteTokens.entries()) {
      const remote =
        ctx.getChain && (await ctx.getChain(r.remoteChainSelector).catch(() => undefined))
      if (!(remote instanceof EVMChain)) {
        findings.push({
          check: 'REMOTE_UNREADABLE',
          severity: 'warning',
          tokenAddress: t.tokenAddress,
          remoteChainSelector: r.remoteChainSelector,
          reason:
            'remoteTokenDecimals was not checked: the remote token cannot be read (pass getChain for an EVM remote)',
        })
        continue
      }
      // no code, or not an ERC-20, is the caller's input (F2); transport errors propagate
      const { decimals } = await remote
        .getTokenInfo(r.remoteTokenAddress)
        .catch((cause: unknown) => {
          if (!isMissingFunction(cause)) throw cause
          throw new CCTParamsInvalidError(
            ctx.operation,
            `tokens[${i}].remoteTokens[${j}].remoteTokenAddress`,
            `${r.remoteTokenAddress} on ${r.remoteChainSelector} answers no ERC-20 decimals(): it has no code there, or is not a token`,
            { cause: cause instanceof Error ? cause : undefined },
          )
        })
      if (decimals !== r.remoteTokenDecimals)
        throw new CCTParamsInvalidError(
          ctx.operation,
          `tokens[${i}].remoteTokens[${j}].remoteTokenDecimals`,
          `is ${r.remoteTokenDecimals}, but ${r.remoteTokenAddress} on ${r.remoteChainSelector} has ${decimals} decimals`,
        )
    }
}

/** A role read that reverts (no such function) is no role; any other failure propagates (m10). */
function missingAsFalse(err: unknown): false {
  if (isMissingFunction(err)) return false
  throw err
}

/**
 * Refuses at plan time a lane whose pool data will not fit its `destBytesOverhead` once the plan
 * lands, as the lane guard would at `setPool` or the lane check (P4): the records after the plan's
 * policy assignments, inline records and inline connections, resolved as the PCM does, against the
 * token's provider data. Lanes of tokens without a provider fit any overhead the guard accepts today.
 * @throws {@link CCTParamsInvalidError} naming the token and the bytes needed
 */
async function refuseShortBytesOverhead(
  ctx: PlannerContext,
  parsed: ParsedOnboarding,
  state: MultiTokenPoolRecordState,
  connections: MultiTokenPoolInlineRecord['connection'][],
  blockTag: number,
): Promise<void> {
  const reads = readsOf(ctx)
  const lanes = parsed.tokens.flatMap((t, i) =>
    t.profile.additionalPoolDataProvider
      ? t.remoteTokens.map((r) => ({
          i,
          provider: t.profile.additionalPoolDataProvider!,
          key: { tokenAddress: t.tokenAddress, remoteChainSelector: r.remoteChainSelector },
        }))
      : [],
  )
  if (!lanes.length) return
  const changes: MultiTokenPoolRecordChange[] = []
  for (const t of parsed.tokens) {
    for (const type of LANE_RECORD_TYPES)
      if (t.policies[type] !== undefined)
        changes.push({
          kind: 'assignPolicy',
          type,
          tokenAddress: t.tokenAddress,
          policyName: t.policies[type],
        })
    for (const type of RECORD_TYPES)
      for (const c of t.chains) {
        const field = INLINE_FIELD[type]
        if (c[field] === undefined) continue
        changes.push({
          kind: 'setInline',
          type,
          record: {
            tokenAddress: t.tokenAddress,
            remoteChainSelector: c.remoteChainSelector,
            ...(type === 'remotePool' ? c.remotePool : { [field]: c[field] }),
          },
        } as MultiTokenPoolRecordChange)
      }
  }
  for (const r of connections) changes.push({ kind: 'setInline', type: 'connection', record: r })
  const after = applyMultiTokenPoolRecordChanges(state, changes)
  const keys = lanes.map((l) => l.key)
  await reads.fillProviderAnswers(ctx.chain, after, keys, blockTag)
  const resolved = resolveMultiTokenPoolLanes(after, keys)
  for (const [k, l] of lanes.entries()) {
    const lane = resolved[k]!
    if (!lane.connection.hasConnection || lane.connection.remoteToken === null) continue
    const data = await reads.providerData(
      ctx.chain,
      l.provider,
      l.key.tokenAddress,
      l.key.remoteChainSelector,
      blockTag,
    )
    // a provider that refuses the token is the guard's own refusal (PROVIDER_REFUSES) at the check
    if (!('data' in data)) continue
    const short = shortBytesOverhead(lane, dataLength(data.data))
    if (short)
      throw new CCTParamsInvalidError(
        ctx.operation,
        `tokens[${l.i}]`,
        `the lane toward ${l.key.remoteChainSelector} would send ${short.needed} bytes of ${lane.connection.poolDataFormat} pool data (its provider adds ${dataLength(data.data)}) but its destBytesOverhead is ${lane.tokenTransferFeeConfig.destBytesOverhead}: every send would revert. Set an inline destOverheadConfig with destBytesOverhead >= ${short.needed} for that chain, or a destOverhead policy that has one`,
      )
  }
}
