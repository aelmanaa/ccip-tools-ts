/**
 * `migrateTokenPoolToMultiTokenPool` on EVM (design §8.2; chainlink-ccip `multi-token-pool-spec.md`
 * "Token pool migration", c950d9bc): one burn-and-mint token on this chain moves from its legacy
 * single-token pool (1.5.1 or later) to a multi-token pool, without stranding a message. Each step is
 * an existing op with its guards; the plan is derived from chain state, so a call at any point
 * continues where the migration stands.
 *
 * - Phase 1 (the registry still names the legacy pool; no traffic change): the legacy threshold CCVs
 *   fold into base lists when `foldLegacyThresholdCCVs` (MTTP has no threshold), the token's profile
 *   and its records are copied from the legacy pool (every record source explicit), the hooks
 *   authorize the multi-token pool, and the legacy pool trusts each remote multi-token pool. The
 *   lanes send legacy pool data, accept it from every legacy pool, and from the remote multi-token
 *   pool only where this chain switches second (`migrationWindowChains`).
 * - Phase 2 (the switch, after phase 1 on every chain): the CCVs compared and the remote sides ready,
 *   then pause, `setPool`, the lane check, unpause; the legacy pool's mint and burn roles revoked
 *   and its fees withdrawn. On a lane where this chain switches second, the long-data send
 *   (overhead first) is in place at the switch.
 * - Phase 3 (per lane, both sides switched): the first switcher raises the overhead and turns its
 *   legacy send off; the second switcher, once the first's legacy messages drained
 *   (`evm.confirmLegacyDrained`), stops accepting legacy data from the first's multi-token pool,
 *   keeping every legacy pool's permission (their messages never expire).
 *
 * @packageDocumentation
 */

import { ZeroAddress, getAddress } from 'ethers'

import { EVMChain } from '../../../../evm/index.ts'
import { CCTParamsInvalidError } from '../../../errors.ts'
import {
  type MultiTokenPoolLaneFinding,
  type MultiTokenPoolPlanBlock,
  type MultiTokenPoolRateLimits,
  LEGACY_POOL_DATA_BYTES,
  longPoolDataBytes,
  minDestGasOverheadFor,
} from '../../../multi-token-pool.ts'
import { decodeRemoteAddress } from '../../../remote-address.ts'
import {
  ApplyCCVConfigUpdates,
  SetThresholdAmount,
  UpdateAdvancedPoolHooksAuthorizedCallers,
} from '../../advanced-pool-hooks/operations/index.ts'
import { remoteChainOf } from '../../pool-config-manager/guard-facts.ts'
import { tokenRecordsOf } from '../../pool-config-manager/projection.ts'
import type {
  MultiTokenPoolFeeConfig,
  MultiTokenPoolSecurityConfig,
} from '../../pool-config-manager/records.ts'
import { TokenPoolVersion } from '../../token-pool/contracts.ts'
import { AddRemotePool, WithdrawFeeTokens } from '../../token-pool/operations/index.ts'
import { RevokeBurnRole, RevokeMintRole } from '../../token/operations/index.ts'
import { validateAddress, validateNonZeroAddress } from '../../validate.ts'
import {
  type Expansion,
  type PlannerContext,
  type StepSpec,
  bindOp,
  readsOf,
  specOf,
  stepId,
} from './context.ts'
import { mergeAll, parseConfirmClosing, sameRemote } from './flow-common.ts'
import { expandOnboarding, parseOnboarding } from './onboard.ts'
import { FOLD_LOG_WINDOW } from './remote-reads.ts'
import type {
  MigrateTokenPoolToMultiTokenPoolParams,
  MultiTokenPoolMigrationRecordSource,
  MultiTokenPoolMigrationStepName,
  MultiTokenPoolTokenChainOverrides,
  MultiTokenPoolTokenOnboardingStepName,
  OnboardMultiTokenPoolTokensParams,
} from './types.ts'

type Name = MultiTokenPoolMigrationStepName

const OPS = {
  addRemote: new AddRemotePool(),
  withdraw: new WithdrawFeeTokens(),
  revokeMint: new RevokeMintRole(),
  revokeBurn: new RevokeBurnRole(),
  setThreshold: new SetThresholdAmount(),
  applyCcvs: new ApplyCCVConfigUpdates(),
  authorizeHooks: new UpdateAdvancedPoolHooksAuthorizedCallers(),
} as const

/** The legacy pool type → the multi-token pool's lock-or-burn flavor (burn-and-mint pools only). */
const FLAVOR = {
  BurnMintTokenPool: 'burn',
  BurnFromMintTokenPool: 'burn-from',
  BurnWithFromMintTokenPool: 'burn-with-from',
  BurnToAddressTokenPool: 'burn-to-address',
} as const

/** Pools older than this measure inbound rate limits in source units. */
const DECIMAL_AWARE = new Set<string>([TokenPoolVersion.V1_6_1, TokenPoolVersion.V2_0_0])

/** Onboarding's step names → the migration's, for the phase the step lands in. */
const NAME_OF: Partial<Record<MultiTokenPoolTokenOnboardingStepName, Name>> = {
  pauseNewTokens: 'p2PauseOutbound',
  grantMintAndBurnRoles: 'p1GrantMintAndBurn',
  registerProfiles: 'p1RegisterProfile',
  assignRemotePoolPolicy: 'p1AssignPolicies',
  assignRateLimitPolicy: 'p1AssignPolicies',
  assignFeePolicy: 'p1AssignPolicies',
  assignDestOverheadPolicy: 'p1AssignPolicies',
  assignSecurityPolicy: 'p1AssignPolicies',
  assignConnectionPolicy: 'p1AssignPolicies',
  addSubsetTokens: 'p1AssignPolicies',
  setInlineRemotePools: 'p1SetInlineRemotePool',
  setInlineRateLimits: 'p1SetInlineRateLimits',
  setInlineFees: 'p1SetInlineFee',
  setInlineDestOverheads: 'p1SetInlineDestOverhead',
  setInlineSecurity: 'p1SetInlineSecurity',
  setInlineConnections: 'p1SetInlineConnection',
  setPool: 'p2SetPool',
  checkLanes: 'p2CheckLanes',
  unpauseTokens: 'p2UnpauseOutbound',
}

/** One remote multi-token pool of the migration. */
type ParsedRemote = { chain: bigint; pool: string; order: 'first' | 'second' }

/** Parsed `migrateTokenPoolToMultiTokenPool` params. @internal */
export type ParsedMigration = {
  legacy: string
  pool: string
  token: string
  registry: string
  remotes: ParsedRemote[]
  records: MigrateTokenPoolToMultiTokenPoolParams['records']
  fold: boolean
  legacyFees?: { feeTokens: string[]; recipient: string }
  hooks?: string
  confirmRemoteReady: Set<bigint>
  confirmRemoteSwitched: Set<bigint>
  confirmRemoteGasBudget: Set<bigint>
  confirmLegacyDrained: Set<bigint>
  confirmThresholdFoldDrained: Set<bigint>
  confirmRemoteThresholdFolded: Set<bigint>
  base: Pick<OnboardMultiTokenPoolTokensParams, 'minDestGasOverhead' | 'maxTransferFeeBps' | 'evm'>
}

const SOURCE_KEYS = ['rateLimit', 'fee', 'destOverhead', 'security'] as const

/**
 * Validates the input before any RPC.
 * @throws {@link CCTParamsInvalidError} naming the param
 * @internal
 */
export function parseMigration(
  operation: string,
  params: MigrateTokenPoolToMultiTokenPoolParams,
): ParsedMigration {
  validateNonZeroAddress(operation, 'legacyPoolAddress', params.legacyPoolAddress)
  validateNonZeroAddress(operation, 'poolAddress', params.poolAddress)
  validateNonZeroAddress(operation, 'tokenAddress', params.tokenAddress)
  validateAddress(operation, 'registryAddress', params.registryAddress)
  if (getAddress(params.legacyPoolAddress) === getAddress(params.poolAddress))
    throw new CCTParamsInvalidError(operation, 'poolAddress', 'is the legacy pool')
  if (!Array.isArray(params.remotes) || !params.remotes.length)
    throw new CCTParamsInvalidError(
      operation,
      'remotes',
      'must list at least one remote multi-token pool',
    )
  const seen = new Set<bigint>()
  const remotes = params.remotes.map((r, i) => {
    if (
      typeof r.remoteChainSelector !== 'bigint' ||
      r.remoteChainSelector <= 0n ||
      seen.has(r.remoteChainSelector)
    )
      throw new CCTParamsInvalidError(
        operation,
        `remotes[${i}].remoteChainSelector`,
        'must be a positive bigint, once',
      )
    seen.add(r.remoteChainSelector)
    validateNonZeroAddress(operation, `remotes[${i}].remoteMultiTokenPool`, r.remoteMultiTokenPool)
    if ((r.switchOrder as string) !== 'first' && (r.switchOrder as string) !== 'second')
      throw new CCTParamsInvalidError(
        operation,
        `remotes[${i}].switchOrder`,
        "must be 'first' or 'second'",
      )
    return {
      chain: r.remoteChainSelector,
      pool: getAddress(r.remoteMultiTokenPool),
      order: r.switchOrder,
    }
  })
  const records: unknown = params.records
  if (typeof records !== 'object' || records === null)
    throw new CCTParamsInvalidError(
      operation,
      'records',
      'must name a source for every record type',
    )
  for (const k of SOURCE_KEYS) {
    const src: unknown = (records as Record<string, unknown>)[k]
    // nothing is copied silently: every source is explicit
    const ok =
      src === 'copy-legacy' ||
      (typeof src === 'object' &&
        src !== null &&
        (('policy' in src && typeof (src as { policy: unknown }).policy === 'string') ||
          ('inline' in src && typeof (src as { inline: unknown }).inline === 'object')))
    if (!ok)
      throw new CCTParamsInvalidError(
        operation,
        `records.${k}`,
        "must be 'copy-legacy', { policy } or { inline }",
      )
  }
  // the multi-token pool's receive gas is measured, never the legacy pool's (spec prerequisites,
  // "Measure MTTP receive gas"; C6, E11 review minor 2)
  if ((params.records.destOverhead as unknown) === 'copy-legacy')
    throw new CCTParamsInvalidError(
      operation,
      'records.destOverhead',
      "cannot be 'copy-legacy': the legacy pool's destGasOverhead does not cover the multi-token pool's release; measure its receive gas on the destination and pass it ({ inline } or a policy)",
    )
  if (typeof params.foldLegacyThresholdCCVs !== 'boolean')
    throw new CCTParamsInvalidError(
      operation,
      'foldLegacyThresholdCCVs',
      'is required: folding changes the live legacy pool’s security, so it is never implied',
    )
  if (params.legacyFees) {
    validateNonZeroAddress(operation, 'legacyFees.recipient', params.legacyFees.recipient)
    if (!Array.isArray(params.legacyFees.feeTokens))
      throw new CCTParamsInvalidError(operation, 'legacyFees.feeTokens', 'must be an array')
    params.legacyFees.feeTokens.forEach((t, i) =>
      validateNonZeroAddress(operation, `legacyFees.feeTokens[${i}]`, t),
    )
  }
  if (params.hooks !== undefined) validateNonZeroAddress(operation, 'hooks', params.hooks)
  if ((params as { solana?: unknown }).solana !== undefined)
    throw new CCTParamsInvalidError(operation, 'solana', 'is a Solana option: use evm on EVM')
  const anyChains = (list: unknown, param: string) => {
    if (list === undefined) return new Set<bigint>()
    if (!Array.isArray(list)) throw new CCTParamsInvalidError(operation, param, 'must be an array')
    return new Set(
      list.map((c: unknown, i) => {
        if (typeof c !== 'bigint' || c <= 0n)
          throw new CCTParamsInvalidError(operation, `${param}[${i}]`, 'must be a chain selector')
        return c
      }),
    )
  }
  const chains = (list: unknown, param: string) => {
    if (list === undefined) return new Set<bigint>()
    if (!Array.isArray(list)) throw new CCTParamsInvalidError(operation, param, 'must be an array')
    return new Set(
      list.map((c: unknown, i) => {
        if (typeof c !== 'bigint' || !seen.has(c))
          throw new CCTParamsInvalidError(
            operation,
            `${param}[${i}]`,
            'must be a chain listed in remotes',
          )
        return c
      }),
    )
  }
  const {
    confirmRemoteReady,
    confirmRemoteSwitched,
    confirmRemoteGasBudget,
    confirmLegacyDrained,
    confirmThresholdFoldDrained,
    confirmRemoteThresholdFolded,
    ...evm
  } = params.evm ?? {}
  for (const [name, list] of [
    ['confirmThresholdFoldDrained', confirmThresholdFoldDrained],
    ['confirmRemoteThresholdFolded', confirmRemoteThresholdFolded],
  ] as const) {
    if (list !== undefined && !Array.isArray(list))
      throw new CCTParamsInvalidError(operation, `evm.${name}`, 'must be an array')
    ;(list ?? []).forEach((c, i) => {
      if (typeof c !== 'bigint' || c <= 0n)
        throw new CCTParamsInvalidError(
          operation,
          `evm.${name}[${i}]`,
          'must be a positive bigint chain selector',
        )
    })
  }
  if (evm.confirmClosing !== undefined) parseConfirmClosing(operation, evm.confirmClosing)
  return {
    legacy: getAddress(params.legacyPoolAddress),
    pool: getAddress(params.poolAddress),
    token: getAddress(params.tokenAddress),
    registry: getAddress(params.registryAddress),
    remotes,
    records: params.records,
    fold: params.foldLegacyThresholdCCVs,
    ...(params.legacyFees && {
      legacyFees: {
        feeTokens: params.legacyFees.feeTokens.map((t) => getAddress(t)),
        recipient: getAddress(params.legacyFees.recipient),
      },
    }),
    ...(params.hooks !== undefined && { hooks: getAddress(params.hooks) }),
    // any legacy lane, a migrated one or one that stays legacy: checked against the lanes when read
    confirmRemoteReady: anyChains(confirmRemoteReady, 'evm.confirmRemoteReady'),
    confirmRemoteSwitched: chains(confirmRemoteSwitched, 'evm.confirmRemoteSwitched'),
    confirmRemoteGasBudget: anyChains(confirmRemoteGasBudget, 'evm.confirmRemoteGasBudget'),
    confirmLegacyDrained: chains(confirmLegacyDrained, 'evm.confirmLegacyDrained'),
    confirmThresholdFoldDrained: new Set(confirmThresholdFoldDrained ?? []),
    confirmRemoteThresholdFolded: new Set(confirmRemoteThresholdFolded ?? []),
    base: {
      ...(params.minDestGasOverhead !== undefined && {
        minDestGasOverhead: params.minDestGasOverhead,
      }),
      ...(params.maxTransferFeeBps !== undefined && {
        maxTransferFeeBps: params.maxTransferFeeBps,
      }),
      ...(Object.keys(evm).length && { evm }),
    },
  }
}

/** Where one remote side of the migration stands, as the plan uses it (read, or attested). */
type RemoteState = {
  /** The remote registry names the remote multi-token pool for the counterpart. */
  switched: boolean
  /** The remote multi-token pool's lane back still sends legacy pool data (`undefined`: unread). */
  sendsLegacy?: boolean
  /** Before this chain's switch: the remote side trusts this chain's multi-token pool. */
  ready: boolean
}

/**
 * The migration expansion from one state read.
 * @internal
 */
export async function expandMigration(
  ctx: PlannerContext,
  parsed: ParsedMigration,
): Promise<Expansion<Name>> {
  const { chain } = ctx
  const { legacy, pool, token: T } = parsed
  const op = ctx.operation
  const blockTag = await readsOf(ctx).latestBlock(chain)
  const specs: StepSpec<Name>[] = []
  const blocks: MultiTokenPoolPlanBlock[] = []
  const findings: MultiTokenPoolLaneFinding[] = []

  // ── the legacy pool, the registry entry ──
  const reads = readsOf(ctx)
  const { type: legacyType, version } = await reads.migrationLegacyPool(chain, legacy)
  const flavor = (FLAVOR as Record<string, (typeof FLAVOR)[keyof typeof FLAVOR] | undefined>)[
    legacyType
  ]
  if (!flavor)
    throw new CCTParamsInvalidError(
      op,
      'legacyPoolAddress',
      `${legacyType} is not a burn-and-mint pool: only those move to a BurnMintMultiTokenPool`,
    )
  if (version === TokenPoolVersion.V1_5_0)
    throw new CCTParamsInvalidError(
      op,
      'legacyPoolAddress',
      'a 1.5.0 pool trusts one remote pool per chain, so it cannot trust the old pool and the multi-token pool together: upgrade it to 1.5.1 or later first (spec "Upgrade pools older than 1.5.1")',
    )
  const L = await reads.migrationLegacy(
    chain,
    {
      legacy,
      token: T,
      registry: parsed.registry,
      version,
      burnToAddress: flavor === 'burn-to-address',
    },
    blockTag,
  )
  const registryPool = L.registryPool
  const switched = registryPool === pool
  if (!switched && registryPool !== legacy)
    throw new CCTParamsInvalidError(
      op,
      'legacyPoolAddress',
      `the registry names ${registryPool ?? 'no pool'} for ${T}, neither the legacy pool nor the multi-token pool`,
    )
  if (!L.administrator)
    throw new CCTParamsInvalidError(
      op,
      'tokenAddress',
      `${T} has no registry administrator: the issuer must be its token admin before a migration`,
    )

  // ── the legacy configuration ──
  const legacyRemotes = L.remotes
  for (const r of parsed.remotes)
    if (!(String(r.chain) in legacyRemotes))
      throw new CCTParamsInvalidError(
        op,
        'remotes',
        `the legacy pool has no lane to ${r.chain}: a multi-token pool migration keeps the legacy lane set`,
      )
  // the fold attestations name legacy lanes only (E11 re-check N-m2)
  for (const name of ['confirmThresholdFoldDrained', 'confirmRemoteThresholdFolded'] as const)
    for (const [i, c] of [...parsed[name]].entries())
      if (!(String(c) in legacyRemotes))
        throw new CCTParamsInvalidError(
          op,
          `evm.${name}[${i}]`,
          `the legacy pool has no lane to ${c}: nothing there to fold`,
        )
  const isV2 = version === TokenPoolVersion.V2_0_0
  const feeByChain = new Map(L.fees.map((f) => [f.remoteChainSelector, f]))
  const legacyHooks = L.hooks
  const hasHooks = legacyHooks !== ZeroAddress
  const ccvByChain = new Map(L.ccvs.map((c) => [c.remoteChainSelector, c]))
  const threshold = L.threshold
  const hook = hasHooks ? getAddress(legacyHooks) : (parsed.hooks ?? null)
  // a 2.0 pool's hooks are the security hook: another `hooks` would be ignored, so it is refused
  if (hasHooks && parsed.hooks && parsed.hooks !== getAddress(legacyHooks))
    throw new CCTParamsInvalidError(
      op,
      'hooks',
      `the legacy pool already has hooks ${legacyHooks}, which the multi-token pool's security records name: omit hooks`,
    )
  // a pre-2.0 pool's own allowlist moves to the security hook: the same flag and members, and a
  // stranger refused (spec S10/S16, E11 review M2)
  if (L.allowlist) {
    const named = (list: string[]) => new Set(list.filter((a) => a !== ZeroAddress))
    if (L.allowlist.enabled) {
      const want = named(L.allowlist.members)
      if (!parsed.hooks)
        throw new CCTParamsInvalidError(
          op,
          'hooks',
          `the legacy pool enforces an allowlist of ${want.size} sender(s): pass hooks, a MultiTokenPoolHooks with the same list (deployMultiTokenPoolHooks; [ZeroAddress] for an enabled, empty list)`,
        )
      const h = await reads.hooksAllowlist(chain, parsed.hooks)
      const have = named(h.members)
      const missing = [...want].filter((a) => !have.has(a))
      const extra = [...have].filter((a) => !want.has(a))
      if (!h.enabled || missing.length || extra.length || !h.refusesStranger)
        throw new CCTParamsInvalidError(
          op,
          'hooks',
          `${parsed.hooks} does not enforce the legacy pool's allowlist: ${[
            ...(h.enabled ? [] : ['its allowlist is disabled']),
            ...(missing.length ? [`missing ${missing.join(', ')}`] : []),
            ...(extra.length ? [`extra ${extra.join(', ')}`] : []),
            ...(h.enabled && !h.refusesStranger ? ['it accepts a sender in neither list'] : []),
          ].join('; ')}`,
        )
    } else if (parsed.hooks && (await reads.hooksAllowlist(chain, parsed.hooks)).enabled)
      throw new CCTParamsInvalidError(
        op,
        'hooks',
        `${parsed.hooks} enforces an allowlist the legacy pool does not: senders the legacy pool takes would be refused`,
      )
  }

  // ── where each remote side stands ──
  const remoteState = new Map<bigint, RemoteState>()
  // a remote side the SDK cannot read, and no attestation stands in for: nothing is planned on a
  // guess (E11 review B1: an unread side is never "not switched")
  const unreadBlocks: string[] = []
  for (const r of parsed.remotes) {
    const read = await readsOf(ctx).migrationRemote(chain, ctx.getChain, {
      remoteChainSelector: r.chain,
      remoteMultiTokenPool: r.pool,
      remoteToken: legacyRemotes[String(r.chain)]!.remoteToken,
      localPool: pool,
      remoteLane: readsOf(ctx).remoteLane,
    })
    if (!('unread' in read)) {
      // a side the SDK reads is never attested (A30; E11 review M3)
      for (const [list, param] of [
        [parsed.confirmRemoteReady, 'evm.confirmRemoteReady'],
        [parsed.confirmRemoteSwitched, 'evm.confirmRemoteSwitched'],
      ] as const)
        if (list.has(r.chain))
          throw new CCTParamsInvalidError(
            op,
            param,
            `${r.chain}'s side is read through getChain, so it is never attested: remove ${r.chain}`,
          )
      remoteState.set(r.chain, read)
      continue
    }
    // an unreadable side: its trust and its switch are attested apart (E11 review M3, M4); its
    // legacy send is off once its legacy messages are confirmed drained
    const ready = read.attestable && parsed.confirmRemoteReady.has(r.chain)
    const remoteSwitched = read.attestable && parsed.confirmRemoteSwitched.has(r.chain)
    remoteState.set(r.chain, {
      switched: remoteSwitched,
      ready,
      ...(remoteSwitched && parsed.confirmLegacyDrained.has(r.chain) && { sendsLegacy: false }),
    })
    if (!ready)
      unreadBlocks.push(
        `${r.chain}'s side cannot be read (${read.unread})${read.attestable ? `: list ${r.chain} in evm.confirmRemoteReady once it trusts this chain's multi-token pool` : ''}`,
      )
    // once this chain switched, an unread side's switch is attested, never assumed: no silent end
    else if (switched && !remoteSwitched)
      blocks.push({
        reason: `${r.chain}'s side cannot be read (${read.unread}): once its registry names its multi-token pool, list ${r.chain} in evm.confirmRemoteSwitched so the lane sends long data (phase 3)`,
        remoteChainSelector: r.chain,
      })
  }

  for (const c of parsed.confirmRemoteReady)
    if (!(String(c) in legacyRemotes))
      throw new CCTParamsInvalidError(
        op,
        'evm.confirmRemoteReady',
        `${c} is not a lane of the legacy pool`,
      )
  // the lanes that stay legacy: their remote legacy pool trusts this multi-token pool before the
  // connection too (spec step 7; E11 review minor 1)
  const legacyOnlyReady = new Map<bigint, boolean>()
  for (const [key, lr] of Object.entries(legacyRemotes)) {
    const c = BigInt(key)
    if (parsed.remotes.some((r) => r.chain === c)) continue
    const read = await reads.migrationRemote(chain, ctx.getChain, {
      remoteChainSelector: c,
      ...(lr.remotePools[0] && { remotePool: lr.remotePools[0] }),
      remoteToken: lr.remoteToken,
      localPool: pool,
      remoteLane: reads.remoteLane,
    })
    if (!('unread' in read)) {
      if (parsed.confirmRemoteReady.has(c))
        throw new CCTParamsInvalidError(
          op,
          'evm.confirmRemoteReady',
          `${c}'s side is read through getChain, so it is never attested: remove ${c}`,
        )
      legacyOnlyReady.set(c, read.ready)
      continue
    }
    const attested = read.attestable && parsed.confirmRemoteReady.has(c)
    legacyOnlyReady.set(c, attested)
    if (!attested)
      unreadBlocks.push(
        `${c}'s side (a lane that stays legacy) cannot be read (${read.unread})${read.attestable ? `: list ${c} in evm.confirmRemoteReady once its legacy pool trusts this chain's multi-token pool` : ''}`,
      )
  }

  // the lanes the multi-token pool sends long data on now: a lane never goes back to legacy (a remote
  // multi-token pool that dropped its legacy receive refuses it; E11 review B1)
  const { state: records } = await reads.recordState(chain, ctx.pcm.address, ctx.pcm.version, {
    blockTag,
    tokenAddresses: [T],
  })
  const longNow = new Set(
    (tokenRecordsOf(records, T)?.inline.remotePool ?? [])
      .filter((r) => r.poolDataFormat === 'long')
      .map((r) => r.remoteChainSelector),
  )

  const shortPolicyBytes: string[] = []

  // ── the desired records, per legacy lane, for where the migration stands ──
  const sourceOf = <T>(s: MultiTokenPoolMigrationRecordSource<T>) => s
  const chains: MultiTokenPoolTokenChainOverrides[] = []
  const policies: Partial<Record<'rateLimit' | 'fee' | 'destOverhead' | 'security', string>> = {}
  const window: bigint[] = []
  for (const [key, remote] of Object.entries(legacyRemotes)) {
    const c = BigInt(key)
    const mttp = parsed.remotes.find((r) => r.chain === c)
    const state = mttp && remoteState.get(c)
    // long data once the remote side reads it (it switched); legacy data toward a legacy pool
    const long = !!state?.switched || longNow.has(c)
    // the remote multi-token pool may send legacy data here only where this chain switches second,
    // until that chain's legacy send is off and drained
    const acceptLegacyFromRemote =
      !!mttp &&
      mttp.order === 'second' &&
      !(state?.sendsLegacy === false && parsed.confirmLegacyDrained.has(c))
    if (acceptLegacyFromRemote) window.push(c)
    const remotePools = [
      ...remote.remotePools.map((address) => ({ address, allowLegacyPoolData: true })),
      ...(mttp && !remote.remotePools.some((p) => sameRemote(p, mttp.pool))
        ? [{ address: mttp.pool, allowLegacyPoolData: acceptLegacyFromRemote }]
        : []),
    ].map((p) =>
      mttp && sameRemote(p.address, mttp.pool)
        ? { ...p, allowLegacyPoolData: acceptLegacyFromRemote }
        : p,
    )
    const overrides: MultiTokenPoolTokenChainOverrides = {
      remoteChainSelector: c,
      remotePool: {
        trustPolicyRemotePools: false,
        poolDataFormat: long ? 'long' : 'legacy',
        remotePools,
      },
    }
    // rate limits
    const rl = sourceOf(parsed.records.rateLimit)
    if (rl === 'copy-legacy') {
      if (!DECIMAL_AWARE.has(version))
        throw new CCTParamsInvalidError(
          op,
          'records.rateLimit',
          `a ${version} pool measures inbound limits in source units: give the converted limits ({ inline }) or a policy`,
        )
      overrides.rateLimits = rateLimitsOf(remote)
    } else if ('inline' in rl) overrides.rateLimits = rl.inline
    else policies.rateLimit = rl.policy
    // fees
    const fee = sourceOf(parsed.records.fee)
    const legacyFee = feeByChain.get(c)
    if (fee === 'copy-legacy') {
      if (!legacyFee?.isEnabled)
        throw new CCTParamsInvalidError(
          op,
          'records.fee',
          `the legacy pool has no enabled fee for ${c}: choose fees ({ inline } or a policy; zero is allowed)`,
        )
      overrides.feeConfig = feeOf(legacyFee)
    } else if ('inline' in fee) overrides.feeConfig = fee.inline
    else policies.fee = fee.policy
    // destination overheads: the bytes follow the data the lane sends
    const over = parsed.records.destOverhead
    const bytes = long ? longPoolDataBytes(0) : LEGACY_POOL_DATA_BYTES
    if ('inline' in over)
      overrides.destOverheadConfig = {
        ...over.inline,
        destBytesOverhead: Math.max(over.inline.destBytesOverhead, bytes),
      }
    else {
      policies.destOverhead = over.policy
      // a policy's bytes stay at legacy size while a destination is legacy; a long-data lane needs
      // its own record (spec step 8.1 / 10)
      // (E11 review minor 3: a block naming the remedy, never a warning followed by the guard's throw)
      if (long) {
        const named = records.policies.destOverhead.filter(
          (r) => r.policyName.toLowerCase() === over.policy.toLowerCase(),
        )
        const record =
          named.find((r) => r.remoteChainSelector === c) ??
          named.find((r) => r.remoteChainSelector === 0n)
        if ((record?.destOverheadConfig.destBytesOverhead ?? 0) < bytes)
          shortPolicyBytes.push(
            `the lane to ${c} sends long pool data now, but destOverhead policy ${over.policy} gives ${record?.destOverheadConfig.destBytesOverhead ?? 'no'} bytes: give it an inline destination overhead of at least ${bytes} bytes (records.destOverhead { inline }), or raise the policy's record`,
          )
      }
    }
    // security
    const sec = sourceOf(parsed.records.security)
    if (sec === 'copy-legacy') overrides.securityConfig = securityOf(ccvByChain.get(c), hook)
    else if ('inline' in sec) overrides.securityConfig = sec.inline
    else policies.security = sec.policy
    chains.push(overrides)
  }
  ctx.migrationWindowChains = window
  // the legacy receive a confirmed drain turns off (phase 3, second switcher): a drop the caller
  // confirmed by evm.confirmLegacyDrained
  ctx.confirmDropped = parsed.remotes
    .filter((r) => r.order === 'second' && switched && !window.includes(r.chain))
    .map((r) => ({
      lane: { tokenAddress: T, remoteChainSelector: r.chain },
      flags: ['allowLegacyPoolData' as const],
    }))

  // ── phase 1 extras: thresholds, hooks, the legacy pool's trust in each remote multi-token pool ──
  const extraIds: string[] = []
  // a live threshold the caller does not fold: the switch waits (p2CompareCCVs holds setPool), so the
  // threshold CCVs are never dropped by a switch (E11 review B2)
  const unfolded =
    hasHooks && threshold > 0n && !switched && !parsed.fold
      ? {
          reason: `the legacy hooks ${legacyHooks} apply threshold CCVs above ${threshold}; the multi-token pool has no threshold: pass foldLegacyThresholdCCVs: true to move them into the base lists (every amount then needs them), or clear them yourself`,
        }
      : null
  if (hasHooks && threshold > 0n && !switched && parsed.fold) {
    // the fold, per the spec's prerequisites ("Hook owner"): outbound lists first, so new messages
    // request every CCV the destination will require; then, once the remote side folded its own
    // outbound and the messages sent before drained, the inbound lists; the threshold last
    // (E11 review B3: one write of both lists fails the messages in flight on the destination)
    const configs = [...ccvByChain.values()]
    const outbound = configs
      .filter((c) => c.thresholdOutboundCCVs.length)
      .map((c) => ({
        remoteChainSelector: c.remoteChainSelector,
        outboundCCVs: union(c.outboundCCVs, c.thresholdOutboundCCVs),
        thresholdOutboundCCVs: [],
        inboundCCVs: c.inboundCCVs,
        thresholdInboundCCVs: c.thresholdInboundCCVs,
      }))
    const inbound = configs
      .filter((c) => c.thresholdInboundCCVs.length)
      .map((c) => ({
        remoteChainSelector: c.remoteChainSelector,
        outboundCCVs: union(c.outboundCCVs, c.thresholdOutboundCCVs),
        thresholdOutboundCCVs: [],
        inboundCCVs: union(c.inboundCCVs, c.thresholdInboundCCVs),
        thresholdInboundCCVs: [],
      }))
    const hooksOwner = {
      kind: 'contract-owner' as const,
      on: legacyHooks,
      ...(L.hooksOwner && { address: L.hooksOwner }),
    }
    const outboundId = stepId(ctx, 'applyCCVConfigUpdates', 'foldOutbound', legacyHooks)
    if (outbound.length) {
      const inputs = { advancedPoolHooks: legacyHooks, ccvConfigArgs: outbound }
      specs.push(
        spec(
          ctx,
          outboundId,
          'p1FoldOutboundThresholdCCVs',
          'applyCCVConfigUpdates',
          [],
          `fold the outbound threshold CCVs of ${outbound.length} chain(s) into the base lists of ${legacyHooks} (live legacy pool)`,
          inputs,
          [`hooks:${legacyHooks}:ccvs`],
          hooksOwner,
          bindOp(chain, OPS.applyCcvs, inputs),
        ),
      )
      extraIds.push(outboundId)
    }
    const drainIds: string[] = []
    for (const c of inbound) {
      const id = stepId(ctx, 'await', 'thresholdFoldDrain', c.remoteChainSelector, T)
      drainIds.push(id)
      const chainSel = c.remoteChainSelector
      specs.push(
        specOf(
          ctx,
          {
            id,
            name: 'p1AwaitThresholdFoldDrain',
            operation: 'await',
            ...(outbound.length && { dependsOn: [outboundId] }),
            summary: `before the inbound fold on the lane from ${chainSel}: that side folded its outbound threshold CCVs, and its messages sent before drained`,
            inputs: { tokenAddress: T, remoteChainSelector: chainSel },
            writeSet: [],
            guardReads: [],
            signer: { kind: 'anyone' },
          },
          {
            // S11, N-B1: the remote side requests our threshold CCVs for every amount, proven from
            // its chain (never a false fold); the drain is always the caller's to confirm; where it
            // cannot be proven, only both attestations pass (as M3)
            evaluate: async () => {
              const lr = legacyRemotes[String(chainSel)]
              const drained = parsed.confirmThresholdFoldDrained.has(chainSel)
              const fold = lr?.remotePools[0]
                ? await reads.remoteOutboundFold(chain, ctx.getChain, {
                    remoteChainSelector: chainSel,
                    remoteToken: lr.remoteToken,
                    remotePool: lr.remotePools[0],
                  })
                : ({ unread: 'the lane trusts no remote pool', attestable: true } as const)
              if ('unread' in fold) {
                if (fold.attestable && drained && parsed.confirmRemoteThresholdFolded.has(chainSel))
                  return null
                return {
                  reason: `${chainSel}'s fold of its outbound threshold CCVs cannot be proven from its chain (${fold.unread})${fold.attestable ? `. A legacy 2.0 side reads so unless its hooks logged the former threshold list within the last ${FOLD_LOG_WINDOW} blocks: they refuse a base list that repeats a threshold CCV (_assertNoDuplicatedBetweenLists), so a folded side looks the same as one that cleared its threshold without folding. Once it requests these threshold CCVs for every amount, list ${chainSel} in evm.confirmRemoteThresholdFolded; once its earlier messages executed here, in evm.confirmThresholdFoldDrained` : ''}`,
                  remoteChainSelector: chainSel,
                }
              }
              if (!fold.folded)
                return {
                  reason: `${chainSel} still requests the threshold CCVs only above an amount (${fold.why}): the inbound fold would refuse its smaller messages; fold its outbound first`,
                  remoteChainSelector: chainSel,
                }
              return drained
                ? null
                : {
                    reason: `${chainSel} folded its outbound: once its messages sent before executed here, list ${chainSel} in evm.confirmThresholdFoldDrained`,
                    remoteChainSelector: chainSel,
                  }
            },
          },
        ),
      )
    }
    const inboundId = stepId(ctx, 'applyCCVConfigUpdates', 'foldInbound', legacyHooks)
    if (inbound.length) {
      const inputs = { advancedPoolHooks: legacyHooks, ccvConfigArgs: inbound }
      specs.push(
        spec(
          ctx,
          inboundId,
          'p1FoldInboundThresholdCCVs',
          'applyCCVConfigUpdates',
          [...(outbound.length ? [outboundId] : []), ...drainIds],
          `fold the inbound threshold CCVs of ${inbound.length} chain(s) into the base lists of ${legacyHooks}`,
          inputs,
          [`hooks:${legacyHooks}:ccvs`],
          hooksOwner,
          bindOp(chain, OPS.applyCcvs, inputs),
        ),
      )
      extraIds.push(inboundId)
    }
    const clearId = stepId(ctx, 'setThresholdAmount', legacyHooks)
    const inputs = { advancedPoolHooks: legacyHooks, thresholdAmount: 0n }
    specs.push(
      spec(
        ctx,
        clearId,
        'p1ClearLegacyThreshold',
        'setThresholdAmount',
        [...(outbound.length ? [outboundId] : []), ...(inbound.length ? [inboundId] : [])],
        `clear the threshold of ${legacyHooks}, every lane folded`,
        inputs,
        [`hooks:${legacyHooks}:threshold`],
        hooksOwner,
        bindOp(chain, OPS.setThreshold, inputs),
      ),
    )
    extraIds.push(clearId)
  }
  // the hooks the security records name authorize the multi-token pool (an AdvancedPoolHooks only:
  // a MultiTokenPoolHooks is authorized by its deploy)
  // the hook each lane resolves on this side once migrated (the release here runs it): the copied
  // legacy hooks, the inline record's, or the policy record for that chain, else its default
  // (E11 re-check N-m1: the gas floor is per lane)
  const laneHook = (c: bigint): string | null => {
    const sec = parsed.records.security
    if (sec === 'copy-legacy') return hook
    if ('inline' in sec) return sec.inline.hook
    const named = records.policies.security.filter(
      (r) => r.policyName.toLowerCase() === sec.policy.toLowerCase(),
    )
    const record =
      named.find((r) => r.remoteChainSelector === c) ??
      named.find((r) => r.remoteChainSelector === 0n)
    return record?.securityConfig.hook ?? null
  }
  // only where the security records resolve to the legacy hooks: another hook is the caller's to
  // authorize (the lane guard's HOOK_CALLER_MISSING), never these (E11 review minor 4)
  const securityNamesLegacyHooks = (() => {
    const sec = parsed.records.security
    if (sec === 'copy-legacy') return true
    if ('inline' in sec) return sec.inline.hook !== null && sameRemote(sec.inline.hook, legacyHooks)
    return records.policies.security.some(
      (r) =>
        r.policyName.toLowerCase() === sec.policy.toLowerCase() &&
        r.securityConfig.hook !== null &&
        sameRemote(r.securityConfig.hook, legacyHooks),
    )
  })()
  if (hasHooks && securityNamesLegacyHooks && !L.hooksCallers.includes(pool)) {
    const id = stepId(ctx, 'updateAdvancedPoolHooksAuthorizedCallers', legacyHooks)
    const inputs = { advancedPoolHooks: legacyHooks, addedCallers: [pool] }
    specs.push(
      spec(
        ctx,
        id,
        'p1AuthorizeHooks',
        'updateAdvancedPoolHooksAuthorizedCallers',
        [],
        `authorize ${pool} on the hooks ${legacyHooks}`,
        inputs,
        [`hooks:${legacyHooks}:callers`],
        { kind: 'contract-owner', on: legacyHooks, ...(L.hooksOwner && { address: L.hooksOwner }) },
        bindOp(chain, OPS.authorizeHooks, inputs),
      ),
    )
    extraIds.push(id)
  }
  for (const r of parsed.remotes) {
    const trusted = legacyRemotes[String(r.chain)]!.remotePools.some((p) => sameRemote(p, r.pool))
    if (trusted) continue
    const id = stepId(ctx, 'addRemotePool', r.chain, r.pool)
    const inputs = { poolAddress: legacy, remoteChainSelector: r.chain, remotePoolAddress: r.pool }
    specs.push(
      spec(
        ctx,
        id,
        'p1AddRemoteMultiTokenPoolToLegacy',
        'addRemotePool',
        [],
        `the legacy pool trusts ${r.pool} on ${r.chain} (kept beside its old remote pools)`,
        inputs,
        [`pool:${legacy}:remote:${r.chain}`],
        { kind: 'pool-owner', on: legacy, address: L.owner },
        bindOp(chain, OPS.addRemote, inputs),
      ),
    )
    extraIds.push(id)
  }

  // ── phases 1-3 records, the switch, the check and the unpause: the onboarding of the token ──
  const { decimals: localDecimals, finality, burnAddress } = L
  const onboardingParams: OnboardMultiTokenPoolTokensParams = {
    poolAddress: pool,
    registryAddress: parsed.registry,
    tokens: [
      {
        tokenAddress: T,
        remoteTokens: await Promise.all(
          Object.entries(legacyRemotes).map(async ([key, r]) => ({
            remoteChainSelector: BigInt(key),
            remoteTokenAddress: r.remoteToken,
            remoteTokenDecimals: await remoteDecimals(
              ctx,
              BigInt(key),
              r.remoteToken,
              localDecimals,
              findings,
              T,
            ),
          })),
        ),
        evm: {
          lockOrBurnFlavor: flavor,
          allowedFinality: finality,
          lockOrBurnAddress: burnAddress,
          additionalPoolDataProvider: null,
          ...(Object.keys(policies).length && { policies }),
          chains,
        },
      },
    ],
    unpause: true,
    ...parsed.base,
  }
  // the onboarding of the token, allowed to replace exactly this legacy pool at the switch
  const parsedOnboarding = { ...parseOnboarding(op, onboardingParams), migratingFrom: legacy }
  const onboarding = await expandOnboarding(ctx, parsedOnboarding)
  const setPoolSpec = onboarding.specs.find((s) => s.step.name === 'setPool')
  const trustId = stepId(ctx, 'await', 'remoteTrust', T)
  const overheadIds = onboarding.specs
    .filter((x) => x.step.name === 'setInlineDestOverheads')
    .map((x) => x.step.id)
  const readyId = stepId(ctx, 'await', 'migrationReady', T)
  for (const s of onboarding.specs) {
    const from = s.step.name as MultiTokenPoolTokenOnboardingStepName
    let name = NAME_OF[from]
    if (!name) continue
    // the phase a record write lands in names it
    if (switched && from === 'setInlineRemotePools')
      // per lane (E11 review minor 6): the migrated lanes the write touches all switched first here
      name = ((s.step.inputs.set as { remoteChainSelector: bigint }[] | undefined) ?? [])
        .flatMap((rec) => parsed.remotes.filter((r) => r.chain === rec.remoteChainSelector))
        .every((r) => r.order === 'first')
        ? 'p3FirstDisableLegacySend'
        : 'p3SecondDisableLegacyReceive'
    else if (switched && from === 'setInlineDestOverheads') name = 'p3FirstRaiseOverhead'
    else if (
      !switched &&
      from === 'setInlineDestOverheads' &&
      parsed.remotes.some((r) => r.order === 'second' && remoteState.get(r.chain)?.switched)
    )
      name = 'p2SecondSwitchRaiseOverhead'
    else if (
      !switched &&
      from === 'setInlineRemotePools' &&
      parsed.remotes.some((r) => r.order === 'second' && remoteState.get(r.chain)?.switched)
    )
      name = 'p2SecondSwitchLongSend'
    // the connection waits for every remote side's trust (its write runs the lane check); the switch
    // also for the CCV comparison and the switch order
    const dependsOn =
      s === setPoolSpec
        ? [...s.step.dependsOn, ...extraIds, trustId, readyId]
        : CONNECTION_STEPS.has(from)
          ? [...s.step.dependsOn, trustId]
          : // the bytes go up before the send turns long (spec steps 8 and 10)
            from === 'setInlineRemotePools'
            ? [...s.step.dependsOn, ...overheadIds]
            : s.step.dependsOn
    specs.push({ ...s, step: { ...s.step, name, dependsOn } } as StepSpec<Name>)
  }
  if (onboarding.blockedBy) blocks.push(onboarding.blockedBy)
  findings.push(...onboarding.findings)

  // ── phase 1: every remote side trusts this pool before the connection; phase 2: the CCVs and the
  //    switch order before the switch ──
  if (!switched) {
    specs.push(
      specOf(
        ctx,
        {
          id: trustId,
          name: 'p1AwaitRemoteTrust',
          operation: 'await',
          dependsOn: extraIds,
          summary: `before ${T}'s lanes connect: every remote side trusts ${pool} (its phase 1 addRemotePool)`,
          inputs: { tokenAddress: T, legacyPoolAddress: legacy },
          writeSet: [],
          guardReads: parsed.remotes.map((r) => `remote:${r.chain}:${r.pool}`),
          signer: { kind: 'anyone' },
        },
        { evaluate: () => Promise.resolve(trustBlock(parsed, remoteState, legacyOnlyReady)) },
      ),
      specOf(
        ctx,
        {
          id: readyId,
          name: 'p2CompareCCVs',
          operation: 'await',
          dependsOn: [...extraIds, trustId],
          summary: `before ${T} switches: the copied CCVs match the legacy pool's, and the switch order holds`,
          inputs: { tokenAddress: T, legacyPoolAddress: legacy },
          writeSet: [],
          guardReads: parsed.remotes.map((r) => `remote:${r.chain}:${r.pool}`),
          signer: { kind: 'anyone' },
        },
        {
          evaluate: async () =>
            unfolded ??
            orderBlock(parsed, remoteState) ??
            (await budgetBlock(ctx, parsed, legacyRemotes, laneHook)) ??
            (await verificationBlock(
              ctx,
              pool,
              T,
              Object.keys(legacyRemotes).map((k) => BigInt(k)),
              (c) => {
                const l = ccvByChain.get(c)
                return {
                  outbound: l
                    ? union(l.outboundCCVs, parsed.fold ? l.thresholdOutboundCCVs : [])
                    : [],
                  inbound: l ? union(l.inboundCCVs, parsed.fold ? l.thresholdInboundCCVs : []) : [],
                }
              },
              hook,
            )),
        },
      ),
    )
  }
  // ── phase 2: after the switch, the legacy pool's roles and fees ──
  const afterSwitch = setPoolSpec ? [setPoolSpec.step.id] : []
  if (switched || setPoolSpec) {
    const { mints, burns } = L
    if (mints) {
      const inputs = { tokenAddress: T, minter: legacy }
      specs.push(
        spec(
          ctx,
          stepId(ctx, 'revokeMintRole', T, legacy),
          'p2RevokeLegacyMint',
          'revokeMintRole',
          afterSwitch,
          `revoke the legacy pool's mint role on ${T}`,
          inputs,
          [`token:${T}:roles`],
          { kind: 'token-role-admin', tokenAddress: T },
          bindOp(chain, OPS.revokeMint, inputs),
        ),
      )
    }
    if (burns) {
      const inputs = { tokenAddress: T, burner: legacy }
      specs.push(
        spec(
          ctx,
          stepId(ctx, 'revokeBurnRole', T, legacy),
          'p2RevokeLegacyBurn',
          'revokeBurnRole',
          afterSwitch,
          `revoke the legacy pool's burn role on ${T}`,
          inputs,
          [`token:${T}:roles`],
          { kind: 'token-role-admin', tokenAddress: T },
          bindOp(chain, OPS.revokeBurn, inputs),
        ),
      )
    }
    if (parsed.legacyFees && isV2 && parsed.legacyFees.feeTokens.length) {
      const inputs = { poolAddress: legacy, ...parsed.legacyFees }
      specs.push(
        spec(
          ctx,
          stepId(ctx, 'withdrawFeeTokens', legacy),
          'p2WithdrawLegacyFees',
          'withdrawFeeTokens',
          afterSwitch,
          `withdraw the legacy pool's fees to ${parsed.legacyFees.recipient}`,
          inputs,
          [`pool:${legacy}:fees`],
          { kind: 'pool-owner', on: legacy, address: L.owner },
          bindOp(chain, OPS.withdraw, inputs),
        ),
      )
    }
  }
  // ── phase 3, second switcher: wait for the first's legacy messages to drain ──
  if (switched)
    for (const r of parsed.remotes) {
      if (r.order !== 'second' || !window.includes(r.chain)) continue
      const state = remoteState.get(r.chain)!
      specs.push(
        specOf(
          ctx,
          {
            id: stepId(ctx, 'await', 'legacyDrain', r.chain, T),
            name: 'p3AwaitLegacyDrain',
            operation: 'await',
            summary: `wait until ${r.chain}'s multi-token pool sends long data for ${T} and its legacy-format messages drained`,
            inputs: { tokenAddress: T, remoteChainSelector: r.chain },
            writeSet: [],
            guardReads: [`remote:${r.chain}:${r.pool}`],
            signer: { kind: 'anyone' },
          },
          {
            evaluate: () =>
              Promise.resolve({
                reason:
                  state.sendsLegacy !== false
                    ? `${r.chain} still sends legacy pool data for ${T} (it turns that off in its phase 3): wait for it`
                    : `${r.chain} sends long data now: once its legacy-format messages for ${T} executed here (CCIP Explorer or API), list ${r.chain} in evm.confirmLegacyDrained`,
                remoteChainSelector: r.chain,
              }),
          },
        ),
      )
    }

  if (unreadBlocks.length)
    blocks.unshift({ reason: unreadBlocks.join('; '), steps: specs.map((x) => x.step.id) })
  if (shortPolicyBytes.length)
    blocks.unshift({ reason: shortPolicyBytes.join('; '), steps: specs.map((x) => x.step.id) })
  return {
    specs,
    ...(blocks.length && { blockedBy: mergeAll(blocks) }),
    findings,
    observedAt: BigInt(blockTag),
  }
}

/** A step of an existing op, as the other planners build them. */
function spec(
  ctx: PlannerContext,
  id: string,
  name: Name,
  operation: string,
  dependsOn: string[],
  summary: string,
  inputs: Record<string, unknown>,
  writeSet: string[],
  signer: {
    kind: 'contract-owner' | 'pool-owner' | 'token-role-admin'
    on?: string
    tokenAddress?: string
    /** The actor, when the planner resolved it (an owner): another actor's step is `blockedBy`. */
    address?: string
  },
  run: StepSpec<Name>['run'],
): StepSpec<Name> {
  return specOf(
    ctx,
    {
      id,
      name,
      operation,
      ...(dependsOn.length && { dependsOn }),
      summary,
      inputs,
      writeSet,
      guardReads: [],
      signer,
    },
    { ...(run && { run }) },
  )
}

/**
 * The gas-budget wait (spec "Setting transfer budgets", step 2; D10): every remote side prices its
 * transfers to this chain with a `destGasOverhead` that covers the multi-token pool's release (the
 * A27 floor: 200,000, plus 100,000 where this side's lane resolves a hook, or `minDestGasOverhead`).
 * A side that sends through a lower budget runs out of gas here after the switch and needs manual
 * execution. An unreadable side is attested (`evm.confirmRemoteGasBudget`).
 */
async function budgetBlock(
  ctx: PlannerContext,
  parsed: ParsedMigration,
  legacyRemotes: Record<string, { remoteToken: string; remotePools: string[] }>,
  laneHook: (remoteChainSelector: bigint) => string | null,
): Promise<MultiTokenPoolPlanBlock | null> {
  for (const [key, lr] of Object.entries(legacyRemotes)) {
    const c = BigInt(key)
    // per lane: the hook that lane resolves here; the migrated token has no pool data provider
    // (onboarded without one)
    const floor = minDestGasOverheadFor(
      { hook: laneHook(c) !== null, provider: false },
      ctx.thresholds.minDestGasOverhead,
    )
    const remotePool = parsed.remotes.find((r) => r.chain === c)?.pool ?? lr.remotePools[0]
    if (!remotePool) continue
    const budget = await readsOf(ctx).remoteGasBudget(ctx.chain, ctx.getChain, {
      remoteChainSelector: c,
      remoteToken: lr.remoteToken,
      remotePool,
    })
    if ('none' in budget) continue
    if ('unread' in budget) {
      if (budget.attestable && parsed.confirmRemoteGasBudget.has(c)) continue
      return {
        reason: `${c}'s gas budget toward this chain cannot be read (${budget.unread})${budget.attestable ? `: once its destGasOverhead for this token is at least ${floor}, list ${c} in evm.confirmRemoteGasBudget` : ''}`,
        remoteChainSelector: c,
      }
    }
    if (budget.gas < floor)
      return {
        reason: `${c} prices transfers of this token to this chain with destGasOverhead ${budget.gas} (${budget.source}), below the multi-token pool's ${floor}: after the switch they run out of gas here and need manual execution; raise it on ${c} first`,
        remoteChainSelector: c,
      }
  }
  return null
}

/** The switch-order wait: where this chain switches second, the first switcher goes first. */
function orderBlock(
  parsed: ParsedMigration,
  remoteState: Map<bigint, RemoteState>,
): MultiTokenPoolPlanBlock | null {
  // this side sends long data from its switch, which a legacy pool there cannot read
  for (const r of parsed.remotes)
    if (r.order === 'second' && !remoteState.get(r.chain)!.switched)
      return {
        reason: `this chain switches second on the lane to ${r.chain}: ${r.chain} switches its registry first (its long data would reach a legacy pool here otherwise)`,
        remoteChainSelector: r.chain,
      }
  return null
}

/**
 * The verification wait (spec "Checks before step 8", E11 review M1): the multi-token pool's
 * resolved CCVs per direction and hook, read on chain for every lane whatever the record source,
 * against the legacy pool's (its hooks' base lists, folded where `foldLegacyThresholdCCVs`; none:
 * the default CCVs) and the expected hook (the legacy hooks, the allowlist hook, or none).
 */
async function verificationBlock(
  ctx: PlannerContext,
  pool: string,
  token: string,
  chains: bigint[],
  expected: (c: bigint) => { outbound: string[]; inbound: string[] },
  hook: string | null,
): Promise<MultiTokenPoolPlanBlock | null> {
  const lanes = chains.map((c) => ({ tokenAddress: token, remoteChainSelector: c }))
  const read = await readsOf(ctx).laneVerifications(ctx.chain, pool, lanes)
  // an empty list is the default CCVs (`address(0)`)
  const norm = (l: string[]) =>
    [...new Set((l.length ? l : [ZeroAddress]).map((a) => getAddress(a)))].sort().join(',')
  for (const [i, c] of chains.entries()) {
    const got = read[i]!
    const want = expected(c)
    const diffs = [
      ...(norm(got.outboundCCVs) !== norm(want.outbound)
        ? [
            `outbound CCVs ${norm(got.outboundCCVs)} (the legacy pool requires ${norm(want.outbound)})`,
          ]
        : []),
      ...(norm(got.inboundCCVs) !== norm(want.inbound)
        ? [`inbound CCVs ${norm(got.inboundCCVs)} (the legacy pool requires ${norm(want.inbound)})`]
        : []),
      ...((got.hook ?? null) !== (hook && getAddress(hook))
        ? [`hook ${got.hook ?? 'none'} (expected ${hook ?? 'none'})`]
        : []),
    ]
    if (diffs.length)
      return {
        reason: `the multi-token pool's lane to ${c} resolves ${diffs.join('; ')}: messages in flight that requested the legacy CCVs would revert after the switch; correct the security record`,
        remoteChainSelector: c,
      }
  }
  return null
}

/** The legacy buckets as multi-token pool buckets (a missing bucket is disabled; MTTP buckets start full). */
function rateLimitsOf(remote: {
  outboundRateLimiterState: { capacity: bigint; rate: bigint } | null
  inboundRateLimiterState: { capacity: bigint; rate: bigint } | null
  fastOutboundRateLimiterState?: { capacity: bigint; rate: bigint } | null
  fastInboundRateLimiterState?: { capacity: bigint; rate: bigint } | null
}): MultiTokenPoolRateLimits {
  const bucket = (s: { capacity: bigint; rate: bigint } | null | undefined) =>
    s
      ? { enabled: true, capacity: s.capacity, rate: s.rate }
      : { enabled: false, capacity: 0n, rate: 0n }
  return {
    outbound: bucket(remote.outboundRateLimiterState),
    inbound: bucket(remote.inboundRateLimiterState),
    fastFinalityOutbound: bucket(remote.fastOutboundRateLimiterState),
    fastFinalityInbound: bucket(remote.fastInboundRateLimiterState),
  }
}

/** The fee half of a legacy fee config. */
const feeOf = (f: MultiTokenPoolFeeConfig): MultiTokenPoolFeeConfig => ({
  finalityFeeUSDCents: f.finalityFeeUSDCents,
  fastFinalityFeeUSDCents: f.fastFinalityFeeUSDCents,
  finalityTransferFeeBps: f.finalityTransferFeeBps,
  fastFinalityTransferFeeBps: f.fastFinalityTransferFeeBps,
})

/** The legacy hooks' CCVs and hook as a security record. */
const securityOf = (
  ccvs: { outboundCCVs: string[]; inboundCCVs: string[] } | undefined,
  hook: string | null,
): MultiTokenPoolSecurityConfig => ({
  outboundCCVs: ccvs?.outboundCCVs ?? [],
  inboundCCVs: ccvs?.inboundCCVs ?? [],
  hook,
})

const union = (a: string[], b: string[]) => [
  ...a,
  ...b.filter((x) => !a.some((y) => sameRemote(x, y))),
]

/**
 * A counterpart's decimals: read from the remote token where `getChain` serves an EVM remote; else
 * the local decimals (onboarding then reports the counterpart's decimals as unchecked).
 */
async function remoteDecimals(
  ctx: PlannerContext,
  remoteChainSelector: bigint,
  remoteToken: string,
  local: number,
  findings: MultiTokenPoolLaneFinding[],
  token: string,
): Promise<number> {
  const remote = await remoteChainOf(
    { ...(ctx.getChain && { getChain: ctx.getChain }) },
    remoteChainSelector,
  )
  if (!(remote instanceof EVMChain)) {
    // never silent (E11 review minor 4): the counterpart's decimals are taken as this token's
    findings.push({
      check: 'REMOTE_UNREADABLE',
      severity: 'warning',
      tokenAddress: token,
      remoteChainSelector,
      reason: `the counterpart's decimals on ${remoteChainSelector} cannot be read (${'reason' in remote ? remote.reason : 'not an EVM chain'}): they are taken as ${local}, this token's; a difference scales every amount`,
    })
    return local
  }
  return (await remote.getTokenInfo(decodeRemoteAddress(remoteToken, remoteChainSelector))).decimals
}

/** Onboarding's steps that open a lane's connection. */
const CONNECTION_STEPS = new Set<MultiTokenPoolTokenOnboardingStepName>([
  'setInlineConnections',
  'assignConnectionPolicy',
  'addSubsetTokens',
])

/** The block of the remote-trust wait: a remote side whose serving pool does not trust this pool yet. */
function trustBlock(
  parsed: ParsedMigration,
  remoteState: Map<bigint, RemoteState>,
  legacyOnlyReady: Map<bigint, boolean>,
): MultiTokenPoolPlanBlock | null {
  for (const r of parsed.remotes)
    if (!remoteState.get(r.chain)!.ready)
      return {
        reason: `${r.chain} does not trust this chain's multi-token pool yet (its phase 1: addRemotePool on its legacy pool), so a message from here would fail there: run its phase 1 first`,
        remoteChainSelector: r.chain,
      }
  for (const [c, ready] of legacyOnlyReady)
    if (!ready)
      return {
        reason: `${c}'s legacy pool does not trust this chain's multi-token pool yet (the lane stays legacy, so its owner adds ${parsed.pool} with addRemotePool there), so a message from here would fail there`,
        remoteChainSelector: c,
      }
  return null
}
