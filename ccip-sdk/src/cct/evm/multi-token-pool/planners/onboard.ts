/**
 * `onboardMultiTokenPoolTokens` on EVM: the token expansion (spec:1531-1577) from chain state, each
 * step an existing op with its guards. New tokens are paused outbound first (a token pause stops no
 * other token), their records written, the connection opened last and only to the exact lane set
 * the input lists (addendum §3.2), the registry pointed at the pool, every lane checked, and the
 * pause this run set lifted when `unpause` asks.
 *
 * @packageDocumentation
 */

import { getAddress } from 'ethers'

import type { LaneRecordType } from '../../../../chain.ts'
import { EVMChain } from '../../../../evm/index.ts'
import { canonicalHash } from '../../../canonical.ts'
import { CCTParamsInvalidError } from '../../../errors.ts'
import { stableChunks, unpauseDecision } from '../../../multi-token-pool-plan-engine.ts'
import type {
  MultiTokenPoolLaneFinding,
  MultiTokenPoolPlanBlock,
  MultiTokenPoolRemoteToken,
} from '../../../multi-token-pool.ts'
import { latestBlock } from '../../mined-block.ts'
import { encodePolicyName } from '../../pool-config-manager/contracts.ts'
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
  CheckMultiTokenPoolLane,
  PauseMultiTokenPoolTokens,
  UnpauseMultiTokenPoolTokens,
} from '../../pool-config-manager/operations/index.ts'
import { tokenRecordsOf } from '../../pool-config-manager/projection.ts'
import {
  readMultiTokenPoolRecordState,
  readProviderAnswers,
} from '../../pool-config-manager/record-state.ts'
import { readRegistryPool } from '../../pool-config-manager/serving-pools.ts'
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
  runScopedId,
  specOf,
  stepId,
} from './context.ts'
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
  if ((params as { solana?: unknown }).solana !== undefined)
    throw new CCTParamsInvalidError(operation, 'solana', 'is a Solana option: use evm on EVM')
  const chunkSize = params.evm?.chunkSize ?? DEFAULT_CHUNK
  if (!Number.isInteger(chunkSize) || chunkSize < 1)
    throw new CCTParamsInvalidError(operation, 'evm.chunkSize', 'must be a positive integer')
  const seen = new Set<string>()
  const tokens = params.tokens.map((t, i): ParsedOnboardingToken => {
    const at = `tokens[${i}]`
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
  const blockTag = await latestBlock(chain)
  const tokenAddresses = parsed.tokens.map((t) => t.tokenAddress)
  const [{ state }, tar] = await Promise.all([
    readMultiTokenPoolRecordState(chain, pcm.address, pcm.version, { blockTag, tokenAddresses }),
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
  const guards = {
    ...(ctx.getChain && { getChain: ctx.getChain }),
    ...(ctx.remoteAttestations && { remoteAttestations: ctx.remoteAttestations }),
    ...(ctx.thresholds.minDestGasOverhead !== undefined && {
      minDestGasOverhead: ctx.thresholds.minDestGasOverhead,
    }),
    ...(ctx.thresholds.maxTransferFeeBps !== undefined && {
      maxTransferFeeBps: ctx.thresholds.maxTransferFeeBps,
    }),
    ...(parsed.allowDroppingDefaultCCVs && { allowDroppingDefaultCCVs: true }),
  }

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
            await chain.getRegistryTokenConfig(tar, t.tokenAddress).catch(() => undefined),
          ] as const,
      ),
    ),
  )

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
    t.remoteTokens.forEach((rt, j) => {
      const record = recordsOf.find((r) => r.remoteChainSelector === rt.remoteChainSelector)
      if (!record && !inlineChains.has(rt.remoteChainSelector))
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
    !lanesOf(t.tokenAddress) && !isPaused(t.tokenAddress)
  const pauseChunks = stableChunks(
    parsed.tokens,
    parsed.chunkSize,
    needsPause,
    (t) => t.tokenAddress,
  )
  const pauseIdOf = (key: string) => runScopedId(ctx, 'pauseMultiTokenPoolTokens', key)
  for (const chunk of pauseChunks.chunks)
    specs.push(
      specOf(
        ctx,
        {
          id: pauseIdOf(chunk.key),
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
  const pauseFor = (t: string) =>
    pauseIdOf(pauseChunks.chunkKeyOf.get(parsed.tokens.find((p) => p.tokenAddress === t)!)!)
  const pausePlanned = new Set(specs.map((s) => s.step.id))
  const afterPause = (t: string) => (pausePlanned.has(pauseFor(t)) ? [pauseFor(t)] : [])

  // ── 2-4. token roles and registry admin ──
  const adminSteps = new Map<string, string[]>()
  for (const t of parsed.tokens) {
    const flavor = t.profile.lockOrBurnFlavor
    if (flavor !== 'lock') {
      const [minter, burner] = await Promise.all([
        OPS.isMinter
          .query(chain, { tokenAddress: t.tokenAddress, account: parsed.pool })
          .catch(() => false),
        flavor === 'burn-to-address'
          ? true
          : OPS.isBurner
              .query(chain, { tokenAddress: t.tokenAddress, account: parsed.pool })
              .catch(() => false),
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
  const profileChunks = stableChunks(
    parsed.tokens,
    parsed.chunkSize,
    (t) => !registered(t),
    (t) => t.tokenAddress,
  )
  const profileIdOf = new Map<string, string>()
  for (const chunk of profileChunks.chunks) {
    const id = stepId(ctx, 'registerProfiles', chunk.key)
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
      const id = stepId(ctx, ASSIGN_STEP[type], chunk.key)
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
    const set = parsed.tokens.flatMap((t) => {
      const current = records.get(t.tokenAddress)?.inline[type] ?? []
      return t.chains
        .filter((c) => c[field] !== undefined)
        .map((c) => ({
          tokenAddress: t.tokenAddress,
          remoteChainSelector: c.remoteChainSelector,
          ...(type === 'remotePool' ? c.remotePool : { [field]: c[field] }),
        }))
        .filter((rec) => {
          const now = current.find((r) => r.remoteChainSelector === rec.remoteChainSelector)
          return !now || canonicalHash(now) !== canonicalHash(rec)
        })
    })
    if (!set.length) continue
    for (const chunk of stableChunks(
      set,
      parsed.chunkSize,
      () => true,
      (r) => `${r.tokenAddress}:${r.remoteChainSelector}`,
    ).chunks) {
      const id = stepId(ctx, INLINE_STEP[type], chunk.key)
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
  const answers = queries.length ? await readProviderAnswers(chain, queries, blockTag) : []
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
  const connectionStepOf = new Map<string, string>()
  for (const chunk of stableChunks(
    connections,
    parsed.chunkSize,
    () => true,
    (r) => `${r.tokenAddress}:${r.remoteChainSelector}`,
  ).chunks) {
    const id = stepId(ctx, 'setInlineConnections', chunk.key)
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
    const id = stepId(ctx, 'assignConnectionPolicy', chunk.key)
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
    const id = stepId(ctx, 'addSubsetTokens', chunk.key)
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
      ...(ctx.getChain && { getChain: ctx.getChain }),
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
          inputs: {
            tokenAddress: t.tokenAddress,
            poolAddress: parsed.pool,
            address: tar,
            checkLanes: 'all',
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
        evaluate: async () =>
          (await checkLanesBlock(ctx, parsed.pool, lanes)) ?? goingLiveBlock(unpauseRuns),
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
      const pauseId = pauseIdOf(chunk.key)
      const planned = pausePlanned.has(pauseId)
      const paused = chunk.items.filter((t) => (planned ? needsPause(t) : isPaused(t.tokenAddress)))
      if (!paused.length) continue
      const unpauseStepId = runScopedId(ctx, 'unpauseMultiTokenPoolTokens', chunk.key)
      const decision = unpauseDecision({
        pauseStepIds: [pauseId],
        pausePlanned: planned ? [pauseId] : [],
        unpauseStepId,
        landed: ctx.landed,
        what: `the outbound of ${paused.length} token(s)`,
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
 * The planned unpauses, built without sending: a refusal of an unpause's guard (a lane it would make
 * live outbound with a finding) is the check's block, before the run attempts it.
 */
async function goingLiveBlock(runs: readonly StepRun[]): Promise<MultiTokenPoolPlanBlock | null> {
  for (const run of runs)
    try {
      await run.generate(undefined)
    } catch (err) {
      if (!(err instanceof CCTParamsInvalidError)) throw err
      return {
        reason: `lifting this run's pause would refuse: ${String(err.context.reason)}`,
      }
    }
  return null
}

/** Two remote token spellings of the same address (EVM remotes compare checksummed). */
function sameRemote(a: string, b: string): boolean {
  try {
    return getAddress(a) === getAddress(b)
  } catch {
    return a === b
  }
}

/** All blocks as one (the engine merges the rest). */
function mergeAll(blocks: MultiTokenPoolPlanBlock[]): MultiTokenPoolPlanBlock {
  return blocks.length === 1
    ? blocks[0]!
    : {
        reason: blocks.map((b) => b.reason).join(' | '),
        steps: blocks.flatMap((b) => b.steps ?? []),
      }
}

/**
 * The lane check of every listed lane (paused directions are the unpause's to open: only
 * configuration errors count here); any error blocks, naming the findings.
 */
async function checkLanesBlock(
  ctx: PlannerContext,
  pool: string,
  lanes: { tokenAddress: string; remoteChainSelector: bigint }[],
): Promise<MultiTokenPoolPlanBlock | null> {
  const check = new CheckMultiTokenPoolLane()
  const failed: MultiTokenPoolLaneFinding[] = []
  for (const l of lanes) {
    const r = await check.query(ctx.chain, {
      poolAddress: pool,
      ...l,
      expectOpen: [],
      ...(ctx.getChain && { getChain: ctx.getChain }),
      ...(ctx.remoteAttestations && { remoteAttestations: ctx.remoteAttestations }),
      ...(ctx.thresholds.minDestGasOverhead !== undefined && {
        minDestGasOverhead: ctx.thresholds.minDestGasOverhead,
      }),
      ...(ctx.thresholds.maxTransferFeeBps !== undefined && {
        maxTransferFeeBps: ctx.thresholds.maxTransferFeeBps,
      }),
    })
    failed.push(...r.findings.filter((f) => f.severity === 'error'))
  }
  if (!failed.length) return null
  return {
    reason: `the lane check refuses ${failed.length} finding(s): ${failed
      .map((f) => `${f.check} on ${f.tokenAddress} → ${f.remoteChainSelector}: ${f.reason}`)
      .join('; ')}`,
  }
}

/**
 * Each counterpart's decimals against the remote token, where `getChain` serves an EVM remote: a
 * mismatch refuses the plan; a remote the SDK cannot read is a warning.
 * @throws {@link CCTParamsInvalidError} on a mismatch
 */
async function checkRemoteDecimals(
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
      const { decimals } = await remote.getTokenInfo(r.remoteTokenAddress)
      if (decimals !== r.remoteTokenDecimals)
        throw new CCTParamsInvalidError(
          ctx.operation,
          `tokens[${i}].remoteTokens[${j}].remoteTokenDecimals`,
          `is ${r.remoteTokenDecimals}, but ${r.remoteTokenAddress} on ${r.remoteChainSelector} has ${decimals} decimals`,
        )
    }
}
