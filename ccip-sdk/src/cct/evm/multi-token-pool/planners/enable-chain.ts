/**
 * `enableMultiTokenPoolChain` on EVM: one remote chain's records in a named policy (remote pools,
 * rate limits, fee, destination overheads, security, the connection last), the admitted tokens'
 * subset adds and inline connections, the lane check, and the lift of this run's new-chain pause.
 * A chain no token reaches yet is paused first (spec:1688); a live chain never is (spec:1723).
 *
 * @packageDocumentation
 */

import { ZeroAddress, getAddress } from 'ethers'

import { EVMChain } from '../../../../evm/index.ts'
import { ChainFamily } from '../../../../networks.ts'
import { canonicalHash } from '../../../canonical.ts'
import { CCTParamsInvalidError } from '../../../errors.ts'
import { stableChunks, unpauseDecision } from '../../../multi-token-pool-plan-engine.ts'
import type {
  MultiTokenPoolLaneFinding,
  MultiTokenPoolPlanBlock,
} from '../../../multi-token-pool.ts'
import { laneFamilyOf, parseRemoteAddress } from '../../../remote-address.ts'
import { encodePolicyName } from '../../pool-config-manager/contracts.ts'
import { guardLaneKey } from '../../pool-config-manager/guards.ts'
import {
  ApplyMultiTokenPoolConnectionPolicyConfigUpdates,
  ApplyMultiTokenPoolDestOverheadPolicyConfigUpdates,
  ApplyMultiTokenPoolFeePolicyConfigUpdates,
  ApplyMultiTokenPoolInlineConnectionConfigUpdates,
  ApplyMultiTokenPoolRateLimitPolicyConfigUpdates,
  ApplyMultiTokenPoolRemotePoolPolicyConfigUpdates,
  ApplyMultiTokenPoolRemoteTokenAddressProviderUpdates,
  ApplyMultiTokenPoolSecurityPolicyConfigUpdates,
  ApplyMultiTokenPoolSubsetTokenUpdates,
  PauseMultiTokenPoolChains,
  UnpauseMultiTokenPoolChains,
} from '../../pool-config-manager/operations/index.ts'
import {
  type MultiTokenPoolRecordChange,
  type MultiTokenPoolRecordState,
  applyMultiTokenPoolRecordChanges,
  multiTokenPoolSupportedChains,
  resolveMultiTokenPoolLanes,
} from '../../pool-config-manager/projection.ts'
import type { MultiTokenPoolSecurityConfig } from '../../pool-config-manager/records.ts'
import { readContractTypeOrNull } from '../../query.ts'
import { validateArray, validateNonZeroAddress } from '../../validate.ts'
import {
  SAME_ADDRESS_PROVIDER_TYPE,
  policyRolesGate,
  reportsMultiTokenPool,
  tokenRolesGate,
} from '../contracts.ts'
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
  pcmSigner,
  refuseSolanaOptions,
  sameRemote,
} from './flow-common.ts'
import type {
  EVMMultiTokenPoolRemoteChainConfig,
  EnableMultiTokenPoolChainParams,
  MultiTokenPoolChainEnablementStepName,
} from './types.ts'

type Name = MultiTokenPoolChainEnablementStepName
type ChainRecordType = 'remotePool' | 'rateLimit' | 'fee' | 'destOverhead' | 'security'

const OPS = {
  pause: new PauseMultiTokenPoolChains(),
  unpause: new UnpauseMultiTokenPoolChains(),
  remotePool: new ApplyMultiTokenPoolRemotePoolPolicyConfigUpdates(),
  rateLimit: new ApplyMultiTokenPoolRateLimitPolicyConfigUpdates(),
  fee: new ApplyMultiTokenPoolFeePolicyConfigUpdates(),
  destOverhead: new ApplyMultiTokenPoolDestOverheadPolicyConfigUpdates(),
  security: new ApplyMultiTokenPoolSecurityPolicyConfigUpdates(),
  provider: new ApplyMultiTokenPoolRemoteTokenAddressProviderUpdates(),
  connection: new ApplyMultiTokenPoolConnectionPolicyConfigUpdates(),
  subset: new ApplyMultiTokenPoolSubsetTokenUpdates(),
  inline: new ApplyMultiTokenPoolInlineConnectionConfigUpdates(),
} as const

/** The ramps' default CCVs (`address(0)`), no hook: the default chain security record. */
const DEFAULT_SECURITY: MultiTokenPoolSecurityConfig = {
  outboundCCVs: [ZeroAddress],
  inboundCCVs: [ZeroAddress],
  hook: null,
}

/** Parsed `enableMultiTokenPoolChain` params. @internal */
export type ParsedEnablement = {
  pool: string
  policies: Record<ChainRecordType | 'connection', string>
  chain: EVMMultiTokenPoolRemoteChainConfig
  admitted: string[] | 'all-policy-tokens'
  remoteTokens: { tokenAddress: string; remoteTokenAddress: string; remoteTokenDecimals: number }[]
  rateLimitDecimals: number
  security: MultiTokenPoolSecurityConfig
  /** An address, `null`, or `'stack-same-address'`. */
  provider?: string | null
  unpause: boolean
  allowDroppingDefaultCCVs?: boolean
  /** Tokens per chunked PCM call (subset adds, inline connections). */
  chunkSize: number
}

/**
 * Validates the input before any RPC: what EVM refuses (legacy pool data, a disabled fee record),
 * the policy names, the admitted tokens and the counterparts (each admitted, §3.3).
 * @throws {@link CCTParamsInvalidError} naming the dotted path
 * @internal
 */
export function parseEnablement(
  operation: string,
  params: EnableMultiTokenPoolChainParams,
): ParsedEnablement {
  validateNonZeroAddress(operation, 'poolAddress', params.poolAddress)
  refuseSolanaOptions(operation, params)
  if (!(params.evm as unknown) || typeof params.evm !== 'object')
    throw new CCTParamsInvalidError(operation, 'evm', 'is required: its rateLimitDecimals')
  encodePolicyName(operation, 'policy', params.policy)
  const policies = { connection: params.policy } as ParsedEnablement['policies']
  for (const type of ['remotePool', 'rateLimit', 'fee', 'destOverhead', 'security'] as const) {
    const name = params.evm.policies?.[type] ?? params.policy
    encodePolicyName(operation, `evm.policies.${type}`, name)
    policies[type] = name
  }
  const chain = params.remoteChain
  if (typeof (chain as unknown) !== 'object' || typeof chain.remoteChainSelector !== 'bigint')
    throw new CCTParamsInvalidError(
      operation,
      'remoteChain.remoteChainSelector',
      'must be a bigint chain selector',
    )
  validateArray(operation, 'remoteChain.remotePools', chain.remotePools)
  if (!chain.remotePools.length)
    throw new CCTParamsInvalidError(
      operation,
      'remoteChain.remotePools',
      'must list the remote pool(s) to trust',
    )
  // a remote pool in the remote chain's own format (F1): base58 or 32-byte hex for Solana, `0x…` for EVM
  const remotePools = chain.remotePools.map((p, i) => ({
    ...p,
    address: parseRemoteAddress(
      operation,
      `remoteChain.remotePools[${i}].address`,
      p.address,
      chain.remoteChainSelector,
    ),
  }))
  chain.remotePools.forEach((p, i) => {
    if ((p.allowLegacyPoolData as boolean) !== false)
      throw new CCTParamsInvalidError(
        operation,
        `remoteChain.remotePools[${i}].allowLegacyPoolData`,
        'must be false: a remote pool policy record holds addresses only and always sends long data; trust a legacy pool per token (evm.chains[].remotePool)',
      )
  })
  if (chain.poolDataFormat !== undefined && (chain.poolDataFormat as string) !== 'long')
    throw new CCTParamsInvalidError(
      operation,
      'remoteChain.poolDataFormat',
      "must be 'long': chain-level records always send long pool data (F14)",
    )
  if ((chain.tokenTransferFeeConfig.isEnabled as boolean) !== true)
    throw new CCTParamsInvalidError(
      operation,
      'remoteChain.tokenTransferFeeConfig.isEnabled',
      'must be true: a fee policy record has no disabled state',
    )
  const chunkSize = params.evm.chunkSize ?? 50
  if (!Number.isInteger(chunkSize) || chunkSize < 1)
    throw new CCTParamsInvalidError(operation, 'evm.chunkSize', 'must be a positive integer')
  const decimals = params.evm.rateLimitDecimals
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 255)
    throw new CCTParamsInvalidError(operation, 'evm.rateLimitDecimals', 'must be an integer 0-255')
  let admitted: ParsedEnablement['admitted']
  if (params.tokenAddresses === 'all-policy-tokens') admitted = 'all-policy-tokens'
  else if ((params.tokenAddresses as unknown) === 'all-members')
    throw new CCTParamsInvalidError(
      operation,
      'tokenAddresses',
      "is Solana's literal ('all-members'): on EVM, every token of the policy is 'all-policy-tokens'",
    )
  else {
    validateArray(operation, 'tokenAddresses', params.tokenAddresses)
    const seen = new Set<string>()
    admitted = params.tokenAddresses.map((t, i) => {
      validateNonZeroAddress(operation, `tokenAddresses[${i}]`, t)
      const a = getAddress(t)
      if (seen.has(a))
        throw new CCTParamsInvalidError(operation, `tokenAddresses[${i}]`, `${a} is listed twice`)
      seen.add(a)
      return a
    })
  }
  const remoteTokens = (params.remoteTokens ?? []).map((r, i) => {
    validateNonZeroAddress(operation, `remoteTokens[${i}].tokenAddress`, r.tokenAddress)
    const tokenAddress = getAddress(r.tokenAddress)
    if (Array.isArray(admitted) && !admitted.includes(tokenAddress))
      throw new CCTParamsInvalidError(
        operation,
        `remoteTokens[${i}].tokenAddress`,
        'not admitted by tokenAddresses',
      )
    if (
      !Number.isInteger(r.remoteTokenDecimals) ||
      r.remoteTokenDecimals < 0 ||
      r.remoteTokenDecimals > 255
    )
      throw new CCTParamsInvalidError(
        operation,
        `remoteTokens[${i}].remoteTokenDecimals`,
        'must be an integer 0-255',
      )
    return { ...r, tokenAddress }
  })
  return {
    pool: getAddress(params.poolAddress),
    policies,
    chain: { ...chain, remotePools },
    admitted,
    remoteTokens,
    rateLimitDecimals: decimals,
    security: params.evm.securityConfig ?? DEFAULT_SECURITY,
    ...(params.evm.remoteTokenAddressProvider !== undefined && {
      provider: params.evm.remoteTokenAddressProvider,
    }),
    unpause: !!params.unpause,
    chunkSize,
    ...(params.evm.allowDroppingDefaultCCVs && { allowDroppingDefaultCCVs: true }),
  }
}

/**
 * The chain enablement expansion from one state read.
 * @throws {@link CCTParamsInvalidError} if a counterpart's token is not admitted (§3.3), the rate
 *   limit decimals differ from the policy's or an admitted token's (B8), or a remote pool is not
 *   known to read long pool data (F14)
 * @internal
 */
export async function expandEnablement(
  ctx: PlannerContext,
  parsed: ParsedEnablement,
): Promise<Expansion<Name>> {
  const { chain, pcm } = ctx
  const C = parsed.chain.remoteChainSelector
  const reads = readsOf(ctx)
  const blockTag = await reads.latestBlock(chain)
  const { state } = await reads.recordState(chain, pcm.address, pcm.version, {
    blockTag,
    extraChains: [C],
  })
  const specs: StepSpec<Name>[] = []
  const blocks: MultiTokenPoolPlanBlock[] = []
  const findings: MultiTokenPoolLaneFinding[] = []
  const base = { poolAddress: parsed.pool }
  const guards = guardsOf(ctx, parsed.allowDroppingDefaultCCVs)
  const P = parsed.policies

  // ── the admitted tokens, and what they must agree on ──
  const assigned = state.tokens
    .filter((t) => t.policies.connection === P.connection)
    .map((t) => getAddress(t.tokenAddress))
  const admitted = parsed.admitted === 'all-policy-tokens' ? assigned : parsed.admitted
  parsed.remoteTokens.forEach((r, i) => {
    if (!admitted.includes(r.tokenAddress))
      throw new CCTParamsInvalidError(
        ctx.operation,
        `remoteTokens[${i}].tokenAddress`,
        'not admitted by tokenAddresses',
      )
  })
  const fixed = state.policies.rateLimit.find((r) => r.policyName === P.rateLimit)
  if (fixed && fixed.localDecimals !== parsed.rateLimitDecimals)
    throw new CCTParamsInvalidError(
      ctx.operation,
      'evm.rateLimitDecimals',
      `is ${parsed.rateLimitDecimals}, but rate limit policy ${P.rateLimit} holds ${fixed.localDecimals}-decimal records (its first record fixes its decimals)`,
    )
  for (const t of state.tokens)
    if (
      admitted.includes(getAddress(t.tokenAddress)) &&
      t.profile?.localDecimals !== undefined &&
      t.profile.localDecimals !== parsed.rateLimitDecimals
    )
      throw new CCTParamsInvalidError(
        ctx.operation,
        'evm.rateLimitDecimals',
        `is ${parsed.rateLimitDecimals}, but admitted token ${t.tokenAddress} has ${t.profile.localDecimals} decimals: the shared rate limits would be in the wrong unit`,
      )
  await checkRemoteReadsLong(ctx, parsed)

  // ── 1. pause the chain when no token reaches it yet (run-scoped) ──
  const reached = state.tokens.some((t) =>
    multiTokenPoolSupportedChains(state, t.tokenAddress).includes(C),
  )
  const pauseNow = state.chainPauses.find((p) => p.remoteChainSelector === C)
  const isPausedNow = (d: 'outbound' | 'inbound') => !!pauseNow?.[d]
  // only the directions not paused yet: a pause someone else set is never this run's to lift (M4);
  // the pause id names its direction, so the unpause lifts exactly that one
  const missing =
    !isPausedNow('outbound') && !isPausedNow('inbound')
      ? ('both' as const)
      : !isPausedNow('outbound')
        ? ('outbound' as const)
        : !isPausedNow('inbound')
          ? ('inbound' as const)
          : undefined
  const pauseIdOf = (d: 'both' | 'outbound' | 'inbound') =>
    runScopedId(ctx, 'pauseMultiTokenPoolChains', C, d)
  const landedDirection = (['both', 'outbound', 'inbound'] as const).find((d) =>
    ctx.landed.has(pauseIdOf(d)),
  )
  const unpauseId = runScopedId(ctx, 'unpauseMultiTokenPoolChains', C)
  // the pause goes first, only when this plan writes something to a chain no token reaches yet; the
  // writes depend on its id either way (an id not in the plan counts as landed)
  const canPause =
    !reached && missing !== undefined && !landedDirection && !ctx.landed.has(unpauseId)
  const pauseId = pauseIdOf(landedDirection ?? missing ?? 'both')
  const afterPause = [pauseId]

  // ── 2. the chain's records in the policy, each only when it differs; the connection last ──
  const desired = {
    remotePool: { remotePoolAddresses: parsed.chain.remotePools.map((p) => p.address) },
    rateLimit: { localDecimals: parsed.rateLimitDecimals, rateLimits: parsed.chain.rateLimits },
    fee: {
      feeConfig: {
        finalityFeeUSDCents: parsed.chain.tokenTransferFeeConfig.finalityFeeUSDCents,
        fastFinalityFeeUSDCents: parsed.chain.tokenTransferFeeConfig.fastFinalityFeeUSDCents,
        finalityTransferFeeBps: parsed.chain.tokenTransferFeeConfig.finalityTransferFeeBps,
        fastFinalityTransferFeeBps: parsed.chain.tokenTransferFeeConfig.fastFinalityTransferFeeBps,
      },
    },
    destOverhead: {
      destOverheadConfig: {
        destGasOverhead: parsed.chain.tokenTransferFeeConfig.destGasOverhead,
        destBytesOverhead: parsed.chain.tokenTransferFeeConfig.destBytesOverhead,
      },
    },
    security: { securityConfig: parsed.security },
  } as const
  // what this run changes on lanes other tokens already have on the chain (A32, P1 re-check): the
  // security record and the connection's provider. Blocked before any step when a live lane moves
  const provider = await resolveProvider(ctx, parsed, state.policies.remoteTokenAddressProviders)
  const providerNow =
    state.policies.remoteTokenAddressProviders.find((p) => p.policyName === P.connection)
      ?.provider ?? null
  const providerChanges =
    provider !== undefined &&
    (provider === null
      ? providerNow !== null
      : !providerNow || getAddress(providerNow) !== provider)
  {
    const secRecord = { policyName: P.security, remoteChainSelector: C, ...desired.security }
    const secNow = state.policies.security.find(
      (r) => r.policyName === P.security && r.remoteChainSelector === C,
    )
    const block = await liveSecurityBlock(
      ctx,
      state,
      C,
      [
        ...(secNow && canonicalHash(secNow) === canonicalHash(secRecord)
          ? []
          : [{ kind: 'setPolicyRecord' as const, type: 'security' as const, record: secRecord }]),
        ...(providerChanges
          ? [
              {
                kind: 'setRemoteTokenAddressProvider' as const,
                policyName: P.connection,
                provider: provider ?? null,
              },
            ]
          : []),
      ],
      reached,
      blockTag,
    )
    if (block) return { specs: [], blockedBy: block, findings, observedAt: BigInt(blockTag) }
  }
  const recordIds: string[] = []
  for (const type of ['remotePool', 'rateLimit', 'fee', 'destOverhead', 'security'] as const) {
    const now = (
      state.policies[type] as { policyName: string; remoteChainSelector: bigint }[]
    ).find((r) => r.policyName === P[type] && r.remoteChainSelector === C)
    const record = { policyName: P[type], remoteChainSelector: C, ...desired[type] }
    if (now && canonicalHash(now) === canonicalHash(record)) continue
    const id = stepId(ctx, OPS[type].name, C)
    const inputs = { ...base, recordsToSet: [record] }
    specs.push(
      specOf(
        ctx,
        {
          id,
          name: 'configureChainPolicies',
          operation: OPS[type].name,
          dependsOn: afterPause,
          summary: `set the ${type} record of policy ${P[type]} for chain ${C}`,
          inputs,
          writeSet: [keys.policy(pcm.address, type, P[type], C)],
          guardReads: [keys.members(pcm.address, type, P[type])],
          signer: pcmSigner(ctx, policyRolesGate(type)),
        },
        { run: bindOp(chain, OPS[type] as never, { ...inputs, ...guards }) },
      ),
    )
    recordIds.push(id)
  }
  if (providerChanges) {
    const id = stepId(ctx, 'applyMultiTokenPoolRemoteTokenAddressProviderUpdates', P.connection)
    const inputs = {
      ...base,
      updates: [{ policyName: P.connection, remoteTokenAddressProvider: provider }],
    }
    specs.push(
      specOf(
        ctx,
        {
          id,
          name: 'configureChainPolicies',
          operation: 'applyMultiTokenPoolRemoteTokenAddressProviderUpdates',
          dependsOn: afterPause,
          summary: `set the remote token address provider of policy ${P.connection}`,
          inputs,
          writeSet: [keys.provider(pcm.address, P.connection)],
          guardReads: [keys.members(pcm.address, 'connection', P.connection)],
          signer: pcmSigner(ctx, policyRolesGate('connection')),
        },
        { run: bindOp(chain, OPS.provider, { ...inputs, ...guards } as never) },
      ),
    )
    recordIds.push(id)
  }
  const openToAll = parsed.admitted === 'all-policy-tokens'
  // a listed token the policy cannot take yet: nothing of this run opens its lane (8f3e0a9f follow-up)
  const deferred = openToAll ? [] : admitted.filter((t) => !assigned.includes(t))
  const connectionNow = state.policies.connection.find(
    (r) => r.policyName === P.connection && r.remoteChainSelector === C,
  )
  const opening = (tokens: string[]) =>
    tokens.map((tokenAddress) => ({
      tokenAddress,
      remoteChainSelector: C,
      directions: ['outbound', 'inbound'],
    }))
  let connectionId: string | undefined
  if (!connectionNow || connectionNow.onlySubsetTokens !== !openToAll) {
    connectionId = stepId(ctx, 'applyMultiTokenPoolConnectionPolicyConfigUpdates', C)
    const inputs = {
      ...base,
      recordsToSet: [
        { policyName: P.connection, remoteChainSelector: C, onlySubsetTokens: !openToAll },
      ],
      ...(openToAll && { openToAllPolicyTokens: true }),
      // a subset-only record opens no lane until a token is added; one open to all opens every assigned token's
      confirmOpening: opening(openToAll ? assigned : []),
    }
    specs.push(
      specOf(
        ctx,
        {
          id: connectionId,
          name: 'configureChainPolicies',
          operation: 'applyMultiTokenPoolConnectionPolicyConfigUpdates',
          dependsOn: [...afterPause, ...recordIds],
          summary: `set the connection record of policy ${P.connection} for chain ${C} (${openToAll ? 'open to every policy token' : 'subset-only'})`,
          inputs,
          writeSet: [keys.policy(pcm.address, 'connection', P.connection, C)],
          guardReads: [keys.members(pcm.address, 'connection', P.connection)],
          signer: pcmSigner(ctx, policyRolesGate('connection')),
        },
        { run: bindOp(chain, OPS.connection, { ...inputs, ...guards } as never) },
      ),
    )
  }
  const afterRecords = [...afterPause, ...recordIds, ...(connectionId ? [connectionId] : [])]

  // ── 3. inline connections for counterparts the provider does not answer (before the subset adds:
  // a subset add opens the token's lane, which the store refuses with no connection: P4-E1) ──
  const inlineStepOf = new Map<string, string>()
  const inline = parsed.remoteTokens.filter((r) => {
    if (deferred.includes(r.tokenAddress)) return false
    const now = state.tokens
      .find((t) => getAddress(t.tokenAddress) === r.tokenAddress)
      ?.inline.connection?.find((c) => c.remoteChainSelector === C)
    return !now || !sameRemote(now.remoteToken, r.remoteTokenAddress)
  })
  for (const chunk of stableChunks(
    parsed.remoteTokens,
    parsed.chunkSize,
    (r) => inline.includes(r),
    (r) => r.tokenAddress,
  ).chunks) {
    const inputs = {
      ...base,
      set: chunk.items.map((r) => ({
        tokenAddress: r.tokenAddress,
        remoteChainSelector: C,
        remoteToken: r.remoteTokenAddress,
      })),
      confirmOpening: opening(chunk.items.map((r) => r.tokenAddress)),
    }
    const inlineId = stepId(ctx, 'applyMultiTokenPoolInlineConnectionConfigUpdates', C, chunk.key)
    for (const r of chunk.items) inlineStepOf.set(r.tokenAddress, inlineId)
    specs.push(
      specOf(
        ctx,
        {
          id: inlineId,
          name: 'setInlineConnections',
          operation: 'applyMultiTokenPoolInlineConnectionConfigUpdates',
          dependsOn: afterRecords,
          summary: `set ${chunk.items.length} inline connection(s) to chain ${C}`,
          inputs,
          writeSet: chunk.items.map((r) =>
            keys.inline(pcm.address, 'connection', r.tokenAddress, C),
          ),
          guardReads: [],
          signer: pcmSigner(ctx, tokenRolesGate('connection')),
          progress: chunk.items.length,
        },
        { run: bindOp(chain, OPS.inline, { ...inputs, ...guards } as never) },
      ),
    )
  }

  // ── 4. subset adds of the listed tokens, each after its tokens' inline connections ──
  if (!openToAll) {
    const subset = (connectionNow?.subsetTokens ?? []).map((t) => getAddress(t))
    // the store adds only a token assigned the connection policy (TokenNotInPolicy): a listed token
    // not assigned yet is admitted when it is onboarded with the policy (its subset add)
    const add = admitted.filter((t) => !subset.includes(t) && assigned.includes(t))
    for (const t of deferred)
      findings.push({
        check: 'LANE_NOT_ADMITTED',
        severity: 'warning',
        tokenAddress: t,
        remoteChainSelector: C,
        reason: `${t} is not assigned connection policy ${P.connection} (unassigned, or assigned another policy), so the store refuses its subset add (TokenNotInPolicy): no lane to chain ${C} opens for it in this run, its inline connection included; onboarding it with that policy (onboardMultiTokenPoolTokens) admits it`,
      })
    // chunked over the input order (M3): one call per chunk, its id stable as chunks land
    for (const chunk of stableChunks(
      admitted,
      parsed.chunkSize,
      (t) => add.includes(t),
      (t) => t,
    ).chunks) {
      const inputs = {
        ...base,
        add: chunk.items.map((tokenAddress) => ({
          policyName: P.connection,
          remoteChainSelector: C,
          tokenAddress,
        })),
        confirmOpening: opening(chunk.items),
      }
      specs.push(
        specOf(
          ctx,
          {
            id: stepId(ctx, 'applyMultiTokenPoolSubsetTokenUpdates', C, chunk.key),
            name: 'addSubsetTokens',
            operation: 'applyMultiTokenPoolSubsetTokenUpdates',
            dependsOn: [
              ...afterRecords,
              ...new Set(chunk.items.flatMap((t) => inlineStepOf.get(t) ?? [])),
            ],
            summary: `admit ${chunk.items.length} token(s) to chain ${C}`,
            inputs,
            writeSet: [keys.subset(pcm.address, P.connection, C)],
            guardReads: chunk.items.map((t) => keys.assign(pcm.address, 'connection', t)),
            signer: pcmSigner(ctx, policyRolesGate('connection')),
            progress: chunk.items.length,
          },
          { run: bindOp(chain, OPS.subset, { ...inputs, ...guards } as never) },
        ),
      )
    }
  }

  // ── 1. (now that the writes are known) pause the chain first ──
  const pausing = canPause && specs.length > 0
  if (pausing) {
    const inputs = { ...base, remoteChainSelectors: [C], direction: missing! }
    specs.unshift(
      specOf(
        ctx,
        {
          id: pauseId,
          name: 'pauseNewChain',
          operation: 'pauseMultiTokenPoolChains',
          summary: `pause chain ${C} ${missing === 'both' ? 'both ways' : missing} before its lanes open (no token reaches it yet)`,
          inputs,
          writeSet: [keys.pauseChain(pcm.address, C)],
          guardReads: [],
          signer: pcmSigner(ctx, ['DEFAULT_ADMIN_ROLE', 'PAUSER_ROLE']),
        },
        { run: bindOp(chain, OPS.pause, inputs) },
      ),
    )
  }

  // ── 5. check the lanes that exist (an admitted token not yet assigned gets its lane at onboarding) ──
  const lanes = admitted
    .filter((t) => assigned.includes(t) || inline.some((r) => r.tokenAddress === t))
    .map((tokenAddress) => ({ tokenAddress, remoteChainSelector: C }))
  const checkId = stepId(ctx, 'checkLanes', C)
  const unpauses: StepRun[] = []
  specs.push(
    specOf(
      ctx,
      {
        id: checkId,
        name: 'checkLanes',
        operation: 'checkMultiTokenPoolLane',
        dependsOn: specs.map((s) => s.step.id),
        summary: `check ${lanes.length} lane(s) to chain ${C} before they go live`,
        inputs: { lanes: lanes.map((l) => [l.tokenAddress, l.remoteChainSelector]) },
        writeSet: [],
        guardReads: [keys.policy(pcm.address, 'connection', P.connection, C)],
        signer: { kind: 'anyone' },
        progress: Math.max(lanes.length, 1),
      },
      { evaluate: () => checkThenGoingLive(ctx, lanes, unpauses) },
    ),
  )

  // ── 6. lift this run's new-chain pause ──
  const stillPaused = (d: 'both' | 'outbound' | 'inbound') =>
    d === 'both' ? isPausedNow('outbound') && isPausedNow('inbound') : isPausedNow(d)
  // a landed pause is done once this run's unpause landed and the chain is no longer held
  const lifting = pausing
    ? missing!
    : landedDirection && !(ctx.landed.has(unpauseId) && !stillPaused(landedDirection))
      ? landedDirection
      : undefined
  // the chain is paused, by no pause this call knows of: this run's, if landedStepIds were not
  // passed, or someone else's; never a silent end (R-M1)
  // whether or not this call unpauses (P4-X1, as Solana does)
  if (!lifting && !landedDirection && (isPausedNow('outbound') || isPausedNow('inbound')))
    blocks.push({
      reason: `chain ${C} is paused (${['outbound', 'inbound'].filter((d) => isPausedNow(d as 'outbound')).join(', ')}), by no pause this call knows of: if this run paused it, pass its runId and landedStepIds to lift it; a pause this run did not set is never lifted`,
      remoteChainSelector: C,
    })
  if (parsed.unpause && lifting) {
    const still = stillPaused(lifting)
    const decision = unpauseDecision({
      pauseStepIds: [pauseId],
      pausePlanned: pausing ? [pauseId] : [],
      unpauseStepId: unpauseId,
      landed: ctx.landed,
      what: `chain ${C} (${lifting})`,
      ...(!pausing && {
        onChain: still
          ? { ok: true as const }
          : { ok: false as const, reason: `chain ${C} is no longer paused ${lifting}` },
      }),
    })
    if (!decision.lift) blocks.push(decision.block)
    else {
      const inputs = { ...base, remoteChainSelectors: [C], direction: lifting }
      const spec = specOf(
        ctx,
        {
          id: unpauseId,
          name: 'unpauseNewChain',
          operation: 'unpauseMultiTokenPoolChains',
          dependsOn: [checkId, ...decision.dependsOn],
          summary: `lift this run's ${lifting} pause of chain ${C}`,
          inputs,
          writeSet: [keys.pauseChain(pcm.address, C)],
          guardReads: [],
          signer: pcmSigner(ctx, ['DEFAULT_ADMIN_ROLE', 'UNPAUSER_ROLE']),
        },
        { run: bindOp(chain, OPS.unpause, { ...inputs, ...guards }) },
      )
      specs.push(spec)
      unpauses.push(spec.run!)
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
 * The live lanes of other tokens this run's chain-level writes would move (A32, P1 review 3 and its
 * re-check): a token already on the chain under the policies resolves its CCVs and hook from the
 * security record, and its remote token from the connection's provider. A change the guard would
 * refuse mid-run (SECURITY_CHANGED, HOOK_CHANGED, REMOTE_TOKEN_CHANGED) blocks before any step,
 * naming the lanes and the remedies; `undefined` when nothing live moves, or every lane is confirmed.
 * Compared as the guard does: the effective lists (`[]` is the defaults); a remote token set where
 * there was none is no change.
 */
async function liveSecurityBlock(
  ctx: PlannerContext,
  state: MultiTokenPoolRecordState,
  C: bigint,
  changes: MultiTokenPoolRecordChange[],
  reached: boolean,
  blockTag: number,
): Promise<MultiTokenPoolPlanBlock | undefined> {
  if (!reached || !changes.length) return undefined
  const keys = state.tokens
    .filter((t) => multiTokenPoolSupportedChains(state, t.tokenAddress).includes(C))
    .map((t) => ({ tokenAddress: t.tokenAddress, remoteChainSelector: C }))
  const reads = readsOf(ctx)
  await reads.fillProviderAnswers(ctx.chain, state, keys, blockTag)
  const projected = applyMultiTokenPoolRecordChanges(state, changes)
  // the new provider's answers, for the lanes it will resolve
  await reads.fillProviderAnswers(ctx.chain, projected, keys, blockTag)
  const after = resolveMultiTokenPoolLanes(projected, keys)
  const effective = (l: readonly string[]) =>
    [...new Set((l.length ? l : [ZeroAddress]).map((a) => a.toLowerCase()))].sort().join()
  const confirmed = new Set((ctx.confirmSecurityChanges ?? []).map(guardLaneKey))
  // the guard waives a security move on these once it reads the remote side stopped
  const drained = new Set((ctx.confirmInboundDrained ?? []).map(guardLaneKey))
  const security: string[] = []
  const remoteToken: string[] = []
  resolveMultiTokenPoolLanes(state, keys).forEach((b, i) => {
    const a = after[i]!
    if (!b.connection.hasConnection || !a.connection.hasConnection) return
    if (confirmed.has(guardLaneKey(b))) return
    if (
      !drained.has(guardLaneKey(b)) &&
      (effective(b.verification.outboundCCVs) !== effective(a.verification.outboundCCVs) ||
        effective(b.verification.inboundCCVs) !== effective(a.verification.inboundCCVs) ||
        (b.verification.hook ?? ZeroAddress).toLowerCase() !==
          (a.verification.hook ?? ZeroAddress).toLowerCase())
    )
      security.push(b.tokenAddress)
    if (b.connection.remoteToken !== null && b.connection.remoteToken !== a.connection.remoteToken)
      remoteToken.push(b.tokenAddress)
  })
  if (!security.length && !remoteToken.length) return undefined
  const lanes = [...new Set([...security, ...remoteToken])]
  return {
    reason: `this run would move live lanes of other tokens on chain ${C}: ${[
      ...(security.length
        ? [`the CCVs or hook of ${security.join(', ')} (the security record)`]
        : []),
      ...(remoteToken.length
        ? [`the remote token of ${remoteToken.join(', ')} (the connection's provider)`]
        : []),
    ].join(
      '; ',
    )}. Pending messages would revert. Per lane, either have the remote side stop sending toward this chain and, once its earlier messages executed here, list the lane in evm.confirmInboundDrained (a pause or stop here only holds them back${remoteToken.length ? '; a remote token change needs the drain, then evm.confirmSecurityChanges' : ''}); or, the risk accepted, list it in evm.confirmSecurityChanges: ${lanes.map((t) => `{ tokenAddress: '${t}', remoteChainSelector: ${C}n }`).join(', ')}`,
    remoteChainSelector: C,
  }
}

/**
 * Every remote pool must be known to read long pool data (F14), which every chain-level record
 * sends: an EVM remote is read through `getChain` and must report a multi-token pool; a Solana
 * remote is judged lane by lane by the lane check (its reader is per lane); a family the SDK cannot
 * read needs an attestation that accepts long data (never for EVM or Solana).
 * @throws {@link CCTParamsInvalidError} pointing at the per-token inline remote pool
 */
async function checkRemoteReadsLong(ctx: PlannerContext, parsed: ParsedEnablement): Promise<void> {
  const C = parsed.chain.remoteChainSelector
  const family = laneFamilyOf(C)
  if (family === ChainFamily.Solana) return
  const remote =
    family === ChainFamily.EVM && ctx.getChain
      ? await ctx.getChain(C).catch(() => undefined)
      : undefined
  for (const [i, p] of parsed.chain.remotePools.entries()) {
    if (family === ChainFamily.EVM) {
      const type =
        remote instanceof EVMChain ? await readContractTypeOrNull(remote, p.address) : null
      if (type !== null && reportsMultiTokenPool(type)) continue
    } else if (
      ctx.remoteAttestations?.some(
        (a) =>
          a.remoteChainSelector === C &&
          sameRemote(a.remotePoolAddress, p.address) &&
          a.acceptsLongPoolData,
      )
    )
      continue
    throw new CCTParamsInvalidError(
      ctx.operation,
      `remoteChain.remotePools[${i}].address`,
      `${p.address} on ${C} is not known to read long pool data, which every chain-level record sends (F14): ${
        family === ChainFamily.EVM
          ? 'pass getChain for the EVM remote (it must be a multi-token pool)'
          : 'pass an attestation with acceptsLongPoolData'
      }, or trust a legacy pool per token (evm.chains[].remotePool on onboarding)`,
    )
  }
}

/** The provider to set: an address, `null`, or the stack's SameAddress provider found on the PCM. */
async function resolveProvider(
  ctx: PlannerContext,
  parsed: ParsedEnablement,
  current: { policyName: string; provider: string }[],
): Promise<string | null | undefined> {
  if (parsed.provider === undefined || parsed.provider === null) return parsed.provider
  if (parsed.provider !== 'stack-same-address') {
    validateNonZeroAddress(ctx.operation, 'evm.remoteTokenAddressProvider', parsed.provider)
    return getAddress(parsed.provider)
  }
  for (const { provider } of current) {
    const type = await readContractTypeOrNull(ctx.chain, provider)
    if (type === SAME_ADDRESS_PROVIDER_TYPE) return getAddress(provider)
  }
  throw new CCTParamsInvalidError(
    ctx.operation,
    'evm.remoteTokenAddressProvider',
    "'stack-same-address': no policy of this PoolConfigManager uses a SameAddressRemoteTokenAddressProvider yet; deploy one (deployMultiTokenPoolProvider) and pass its address",
  )
}
