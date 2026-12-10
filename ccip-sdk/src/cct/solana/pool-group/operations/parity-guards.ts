/**
 * The 2h writer pre-flights of the RATE_LIMIT decimals binding (G2) and its proof session (S8
 * §3.4), shared by the link, creation, join, materialization and assignment ops. Each mirrors a
 * program check of chainlink-ccip-solana-2h 5c9cfb9, so a refusal costs no simulation and names the
 * fix:
 * - `Group::require_no_binding_session` (`state.rs:1286-1294`): link, init, join and materialize
 *   are frozen while a session is open;
 * - `require_target_refs_unchanged` / `target_refs` (`instructions/groups/binding.rs:98-148`): an
 *   assignment must not move a lane's references to the open session's target;
 * - `require_rate_limit_decimals(binding, mint_decimals, true)` (`base-token-pool/src/groups.rs:
 *   2214-2230`, as the writers call it): a lane taking RATE_LIMIT from a record needs that record
 *   bound, and bound to the mint's decimals.
 *
 * Pauses and exits are never refused here (incident response and unlinks stay open).
 *
 * @packageDocumentation
 */

import { Buffer } from 'buffer'

import { PublicKey } from '@solana/web3.js'

import type { ChainGetter, LaneRecordType } from '../../../../chain.ts'
import type { SolanaChain } from '../../../../solana/index.ts'
import { CCTParamsInvalidError } from '../../../errors.ts'
import { attestationRefusal, remoteChainOf } from '../../../multi-token-pool-guard-core.ts'
import type {
  MultiTokenPoolInlineRemotePoolDrop,
  MultiTokenPoolLaneFinding,
  MultiTokenPoolRemoteAttestation,
} from '../../../multi-token-pool.ts'
import { decodeRemoteAddress } from '../../../remote-address.ts'
import type { GroupAccount, PoolGroupClassSourceByte, PoolGroupLaneExt } from '../accounts.ts'
import { POLICY_TYPE_INDEX, POOL_GROUP_POLICY_TYPES, decodeParity } from '../decode.ts'
import { type IdlPolicySections, isUnread } from '../lane.ts'
import type { PoolGroupPackItem } from '../packer.ts'
import type { IdlPolicySection } from '../sections.ts'
import type { PoolGroupFollowUp } from '../write-types.ts'

/** The open session of a group, or `null`. @internal */
export const bindingSessionOf = (group: Pick<GroupAccount, 'parity'>) =>
  decodeParity(group.parity).bindingSession

/**
 * `Group::require_no_binding_session`: link, init, join and materialize refuse a group with an open
 * binding session.
 * @throws {@link CCTParamsInvalidError} (param `poolGroupAddress`) while one is open
 * @internal
 */
export function requireNoBindingSession(
  operation: string,
  group: Pick<GroupAccount, 'parity'>,
): void {
  const session = bindingSessionOf(group)
  if (!session) return
  const target = session.targetPolicyId === null ? 'the group' : `policy ${session.targetPolicyId}`
  throw new CCTParamsInvalidError(
    operation,
    'poolGroupAddress',
    `a RATE_LIMIT decimals binding session (${session.id}, ${target}, ${session.decimals} decimals) is open on the pool group, which freezes links, lane creations, joins and materializations (RateLimitBindingInProgress): finish or cancel the binding first`,
  )
}

/**
 * The writers' G2 check (`require_rate_limit_decimals(binding, decimals, true)`): a lane taking
 * RATE_LIMIT from a record needs the record bound, to the mint's decimals.
 * @param binding - The record's bound decimals, `null` when unbound.
 * @param what - The record, for the reason (e.g. "the pool group's chain record for 123").
 * @throws {@link CCTParamsInvalidError} (`RateLimitDecimalsUnbound` or
 *   `InvalidRateLimitPolicyDecimals`, with the fix)
 * @internal
 */
export function requireRateLimitDecimals(
  operation: string,
  param: string,
  binding: number | null,
  mint: string,
  mintDecimals: number,
  what: string,
): void {
  if (binding === null)
    throw new CCTParamsInvalidError(
      operation,
      param,
      `${what} has no RATE_LIMIT decimals binding, so a lane of ${mint} cannot take RATE_LIMIT from it (RateLimitDecimalsUnbound): bind it with bindPoolGroupRateLimitDecimals first`,
    )
  if (binding !== mintDecimals)
    throw new CCTParamsInvalidError(
      operation,
      param,
      `${what} counts RATE_LIMIT in ${binding} decimals, but ${mint} has ${mintDecimals} (InvalidRateLimitPolicyDecimals): use RATE_LIMIT inline for this token, or a named RATE_LIMIT policy bound to its decimals`,
    )
}

/** `TRUST_REF` (binding.rs:51): the trust slot's bit, after the six type bits. @internal */
export const TRUST_REF = 1 << POOL_GROUP_POLICY_TYPES.length

/** The lane-tail facts `target_refs` reads. */
type RefsExt = Pick<
  PoolGroupLaneExt,
  'extRevision' | 'typeSource' | 'trustedPoolsSource' | 'policySlots'
>

/**
 * `target_refs`: the references a lane tail makes to a session target (`null` = the group's
 * records, else a named `Policy` address): one bit per type whose source is the target, and
 * {@link TRUST_REF} for the trust slot while RemotePool is inline at revision 1.
 * @internal
 */
export function targetRefs(ext: RefsExt, target: string | null): number {
  const on = (source: PoolGroupClassSourceByte | null) =>
    !!source &&
    (target === null
      ? source.kind === 'default'
      : source.kind === 'policy' && ext.policySlots[source.slot] === target)
  const trusts =
    ext.extRevision >= 1 &&
    ext.typeSource.remotePool.kind === 'inline' &&
    on(ext.trustedPoolsSource)
  let refs = trusts ? TRUST_REF : 0
  for (const type of POOL_GROUP_POLICY_TYPES as readonly LaneRecordType[])
    if (on(ext.typeSource[type])) refs |= 1 << POLICY_TYPE_INDEX[type]
  return refs
}

/**
 * `require_target_refs_unchanged`: while a session is open, an assignment must leave each lane's
 * references to its target as they were.
 * @param target - The session's target: `null` = the group's records, else the `Policy` address;
 *   `undefined` when no session is open.
 * @throws {@link CCTParamsInvalidError} (`RateLimitBindingInProgress`) otherwise
 * @internal
 */
export function requireTargetRefsUnchanged(
  operation: string,
  param: string,
  target: string | null | undefined,
  before: RefsExt,
  after: RefsExt,
  lane: string,
): void {
  if (target === undefined) return
  if (targetRefs(before, target) === targetRefs(after, target)) return
  throw new CCTParamsInvalidError(
    operation,
    param,
    `the assignment moves ${lane}'s references to the open RATE_LIMIT decimals binding session's target (${target ?? 'the group'}), which the session freezes (RateLimitBindingInProgress): finish or cancel the binding first`,
  )
}

/** The sealed name of the legacy confirmation. @internal */
export const CONFIRM_LEGACY_POOL_DATA = 'confirmLegacyPoolData'

/**
 * Legacy acceptance on own pools (`allowLegacyFromOwnPools`, an inline pool's
 * `allowLegacyPoolDataOnReceive: true`) widens what a live lane accepts: legacy data names no source
 * token. The caller lists exactly the lanes it widens in `confirmLegacyPoolData` (S8 §3.3), which
 * the snapshot seals; a superset or a subset is refused.
 * @param widened - The lanes the write widens, as `mint:selector` ids.
 * @throws {@link CCTParamsInvalidError} (param `confirmLegacyPoolData`) otherwise
 * @internal
 */
export function requireLegacyConfirmed(
  operation: string,
  widened: readonly string[],
  confirmed: readonly string[],
): void {
  const want = [...new Set(widened)].sort()
  const got = [...new Set(confirmed)].sort()
  if (want.length === got.length && want.every((id, i) => id === got[i])) return
  throw new CCTParamsInvalidError(
    operation,
    CONFIRM_LEGACY_POOL_DATA,
    want.length
      ? `the write lets own pools send legacy pool data (which names no source token) on ${want.join(', ')}: list exactly these lanes in confirmLegacyPoolData${got.length ? ` (given: ${got.join(', ')})` : ''}`
      : `the write widens no lane's legacy acceptance, so confirmLegacyPoolData must be empty (given: ${got.join(', ')})`,
  )
}

/**
 * G4/G16 on `initPoolGroupLanes`: a lane created with `'legacy'` pool data must point at a remote
 * that reads it, so each lane's remote registry pool is read (the EVM stack's reads, loaded on
 * first use) and a multi-token pool is refused: it expects the long format, and legacy data names
 * no source token. The remote must be readable (`getChain`); a family the SDK cannot read refuses.
 * A registry that names no pool for the remote token passes (nothing reads the data yet).
 * @throws {@link CCTParamsInvalidError} (param `poolDataFormat`) toward a remote multi-token pool,
 *   or when the remote cannot be read
 * @internal
 */
export async function requireLegacyTowardStandardPools(
  operation: string,
  getChain: ChainGetter | undefined,
  remoteChainSelector: bigint,
  lanes: readonly { mint: string; remoteToken: string; remotePools: readonly string[] }[],
  attestations: readonly MultiTokenPoolRemoteAttestation[] = [],
  now: bigint = BigInt(Math.floor(Date.now() / 1000)),
): Promise<void> {
  const [
    { locateRemoteRegistry },
    { readRegistryPool },
    { readContractTypeOrNull },
    { reportsMultiTokenPool },
  ] = await Promise.all([
    import('../../../evm/pool-config-manager/guard-facts.ts'),
    import('../../../evm/pool-config-manager/serving-pools.ts'),
    import('../../../evm/query.ts'),
    import('../../../evm/multi-token-pool/contracts.ts'),
  ])
  const refusal = (reason: string) => new CCTParamsInvalidError(operation, 'poolDataFormat', reason)
  const remote = await remoteChainOf({ getChain }, remoteChainSelector)
  // a family the SDK cannot read: an attestation per lane, if valid, that its pool takes no long data
  if ('status' in remote && attestations.length) {
    for (const lane of lanes) {
      const a = attestations.find(
        (x) =>
          x.remoteChainSelector === remoteChainSelector &&
          x.remoteToken === lane.remoteToken &&
          lane.remotePools.includes(x.remotePoolAddress),
      )
      if (!a)
        throw refusal(
          `the remote side of the lane of ${lane.mint} cannot be read (${remote.reason}) and no remoteAttestations entry names its remote token and one of its pools`,
        )
      const refused = attestationRefusal(a, { now })
      if (refused)
        throw refusal(`the attestation for the lane of ${lane.mint} is refused: ${refused}`)
      if (a.acceptsLongPoolData)
        throw refusal(
          `the attested remote pool ${a.remotePoolAddress} of the lane of ${lane.mint} takes long pool data (a multi-token pool), and 'legacy' names no source token (G4/G16): create the lane with poolDataFormat 'long'`,
        )
    }
    return
  }
  if ('status' in remote)
    throw refusal(
      `'legacy' pool data is refused toward a remote multi-token pool (it expects 'long'), so the remote side must be read first, and it cannot be: ${remote.reason}; or create the lanes with 'long'`,
    )
  for (const lane of lanes) {
    if (!lane.remotePools.length) continue
    const registry = await locateRemoteRegistry(remote, lane.remotePools[0]!)
    if (typeof registry !== 'string') throw refusal(`the lane of ${lane.mint}: ${registry.reason}`)
    const pool = await readRegistryPool(remote, registry, lane.remoteToken)
    if (pool === null) continue
    const type = await readContractTypeOrNull(remote, pool)
    if (type === null)
      throw refusal(
        `the remote registry's pool ${pool} for ${lane.remoteToken} does not report a CCIP typeAndVersion, so whether it reads 'legacy' pool data cannot be judged: create the lane of ${lane.mint} with 'long'`,
      )
    if (reportsMultiTokenPool(type))
      throw refusal(
        `the remote registry serves ${lane.remoteToken} with the multi-token pool ${pool} (${type}), which expects 'long' pool data; 'legacy' names no source token (G4/G16): create the lane of ${lane.mint} with poolDataFormat 'long'`,
      )
  }
}

/**
 * N5 (S8 §3.3, Q9): a removal-only RemotePool write on a record that still holds pools flagged
 * for legacy data is allowed before the cutover, but lanes `migrate_lanes` converted keep a copy of
 * each record pool as an own pool (`own_pool_copied`), so a revision-1 lane with RemotePool inline
 * still trusts the pool the record drops. Lists every such lane of the group on the chain (one
 * `getProgramAccounts` listing; when the RPC refuses it, one warning says the lanes are unchecked)
 * with a warning and a follow-up per lane: an inline `remotePools` write without the pool (a
 * removal, which a group-driven lane allows too; it needs `REMOTE_POOL_ROLE` and confirms the drop).
 * @returns The findings and follow-ups; none when the write is not such a removal.
 * @internal
 */
export async function flaggedRecordRemovals(
  operation: string,
  chain: SolanaChain,
  program: PublicKey,
  group: PublicKey,
  selector: bigint,
  stored: IdlPolicySections,
  arg: IdlPolicySection,
): Promise<{
  findings: MultiTokenPoolLaneFinding[]
  followUps: PoolGroupFollowUp[]
  writes: InlineRemovalWrite[]
}> {
  const none = { findings: [], followUps: [], writes: [] }
  const section = 'remotePool' in arg ? arg.remotePool?.[0] : undefined
  if (!section) return none
  const kept = section.remotePools.map((p) => Buffer.from(p.address))
  const removed = stored.connection.remotePools
    .map((p) => Buffer.from(p.address.address))
    .filter((a) => !kept.some((k) => k.equals(a)))
  // any removal (review S8c m6): a converted lane keeps a copy of a pool the record held flagged,
  // and the flag may already be cleared (after the cutover) while the copy stays
  if (!removed.length) return none
  const { listPoolGroupLaneRequests } = await import('./get-pool-group-lane.ts')
  const { readPoolGroupLaneStates } = await import('./lane.ts')
  let requests
  try {
    requests = await listPoolGroupLaneRequests(
      operation,
      chain,
      { program, group, selector },
      { fix: 'the lanes that keep a copy of the removed pool are listed with it' },
    )
  } catch (err) {
    if (!(err instanceof CCTParamsInvalidError)) throw err
    return {
      findings: [
        {
          check: 'REMOTE_LANE_MISMATCH',
          severity: 'warning',
          tokenAddress: '',
          remoteChainSelector: selector,
          reason: `the write removes ${removed.length} remote pool(s) from a record that still holds pools flagged for legacy data; lanes converted by migratePoolGroupLanes may keep a copy as an own pool, but they could not be listed (${err.message}): check each lane's ownPools`,
        },
      ],
      followUps: [],
      writes: [],
    }
  }
  const states = await readPoolGroupLaneStates(chain, program, requests)
  const findings: MultiTokenPoolLaneFinding[] = []
  const followUps: PoolGroupFollowUp[] = []
  const writes: InlineRemovalWrite[] = []
  for (const s of states) {
    if (!s || isUnread(s) || !s.ext || s.ext.extRevision < 1) continue
    if (s.ext.typeSource.remotePool.kind !== 'inline') continue
    const own = s.chainConfig.base.remote.poolAddresses.map((p) => Buffer.from(p.address))
    const copiesRemoved = (i: number) =>
      i < 32 && ((s.ext!.ownPoolCopied >>> i) & 1) === 1 && removed.some((r) => r.equals(own[i]!))
    const still = own.filter((_, i) => copiesRemoved(i))
    if (!still.length) continue
    const tokenAddress = s.mint.toBase58()
    const spelled = still.map((b) => decodeRemoteAddress(b, selector))
    findings.push({
      check: 'REMOTE_LANE_MISMATCH',
      severity: 'warning',
      tokenAddress,
      remoteChainSelector: selector,
      reason: `the lane was converted by migratePoolGroupLanes and keeps ${spelled.join(', ')} as an own pool (own_pool_copied), so it still trusts what the record drops: remove it from the lane with setPoolGroupMemberLaneInline (remotePools)`,
    })
    const write: InlineRemovalWrite = {
      tokenAddress,
      remoteChainSelector: selector,
      update: {
        kind: 'remotePools',
        pools: own.flatMap((b, i) =>
          copiesRemoved(i)
            ? []
            : [
                {
                  address: decodeRemoteAddress(b, selector),
                  allowLegacyPoolDataOnReceive: i < 32 && ((s.ext!.ownPoolLegacy >>> i) & 1) === 1,
                },
              ],
        ),
      },
      confirmDropped: [
        {
          lane: { tokenAddress, remoteChainSelector: selector },
          remotePools: spelled,
          flags: [],
        },
      ],
    }
    writes.push(write)
    followUps.push({
      operation: 'setPoolGroupMemberLaneInline',
      reason: `drop ${spelled.join(', ')} from the lane of ${tokenAddress} toward ${selector}, which still trusts it after the record removes it`,
      inputs: { ...write },
    })
  }
  return { findings, followUps, writes }
}

/** One inline `remotePools` removal a flagged-record removal leaves to do. @internal */
export type InlineRemovalWrite = {
  tokenAddress: string
  remoteChainSelector: bigint
  update: {
    kind: 'remotePools'
    pools: { address: string; allowLegacyPoolDataOnReceive: boolean }[]
  }
  confirmDropped: MultiTokenPoolInlineRemotePoolDrop[]
}

/**
 * `fanOutRemovals` (S8 §3.3): the inline `remotePools` writes of the removal follow-ups, built by
 * the inline op on current state (with the authority of the record write) and returned as items of
 * the same result, after the record write. The judge of the record write simulates them together:
 * the pools they drop must be in its `confirmDropped` (each follow-up lists them).
 * @internal
 */
export async function fanOutRemovalItems(
  chain: SolanaChain,
  base: { poolProgramAddress: string; poolGroupAddress: string; payer: string; authority: string },
  writes: readonly InlineRemovalWrite[],
): Promise<PoolGroupPackItem[]> {
  const { POOL_GROUP_MEMBER_ADMIN_OPERATIONS } = await import('./member-admin.ts')
  const op = POOL_GROUP_MEMBER_ADMIN_OPERATIONS.setPoolGroupMemberLaneInline
  const program = new PublicKey(base.poolProgramAddress)
  const items: PoolGroupPackItem[] = []
  for (const w of writes) {
    const built = await op.generate(chain, { ...w, ...base })
    const tokenAddress = w.tokenAddress
    for (const tx of built.transactions)
      items.push({
        tokenAddresses: [tokenAddress],
        instructions: tx.instructions.filter((ix) => ix.programId.equals(program)),
        signerRoles: Object.fromEntries(
          tx.requiredSigners.filter((r) => r.role !== 'payer').map((r) => [r.address, r.role]),
        ),
      })
  }
  return items
}

/**
 * `RATE_LIMIT_UNBOUND` (S8 §3.4): a write on a group without cutover with an unbound RATE_LIMIT
 * target (its chain records, or a named policy carrying RATE_LIMIT) that lanes reference carries
 * this warning with the binding follow-up, so the state is visible long before the cutover (on a
 * pre-2h group it also explains the onboarding freeze, M2). The lanes are counted from the records
 * (`member_lane_count`, `lane_ref_count`): a lane referencing a target for another type is counted
 * too, since telling the RATE_LIMIT ones apart needs every lane read. Costs the group read (cached
 * from the write's own read) and, only while a target is unbound, one paged read of its records.
 * Not a pool-group (or not version 3), or cut over, or a session open: none.
 * @internal
 */
export async function rateLimitUnboundFindings(
  chain: SolanaChain,
  program: PublicKey,
  group: PublicKey,
): Promise<{ findings: MultiTokenPoolLaneFinding[]; followUps: PoolGroupFollowUp[] }> {
  const none = { findings: [], followUps: [] }
  const { getMultipleAccountsInfoPaged } = await import('../../../../solana/utils.ts')
  const { decodePoolGroupIdlAccount, poolGroupPdas, poolGroupRecordView } =
    await import('../accounts.ts')
  const [info] = await getMultipleAccountsInfoPaged(chain.connection, [group])
  if (!info?.owner.equals(program)) return none
  let decoded
  try {
    decoded = decodePoolGroupIdlAccount('group', info.data, group.toBase58())
  } catch {
    return none
  }
  if (decoded.version < 3) return none
  const parity = decodeParity(decoded.parity)
  if (parity.parityCutover || parity.bindingSession) return none
  const selectors = decoded.chainSelectors.map((s) => BigInt(s.toString()))
  const groupUnbound = parity.rateLimitDecimals === null
  const policies = Array.from({ length: decoded.nextPolicyId }, (_, id) => ({
    id,
    address: poolGroupPdas.policy(program, group, id),
  }))
  // one paged read: the group's chain records (when unbound) and every policy
  const first = await getMultipleAccountsInfoPaged(chain.connection, [
    ...(groupUnbound ? selectors.map((s) => poolGroupPdas.groupChain(program, group, s)) : []),
    ...policies.map((p) => p.address),
  ])
  const decodeOr = <T>(f: () => T): T | null => {
    try {
      return f()
    } catch {
      return null // unreadable: not counted
    }
  }
  const targets: { target: string; policyId: number | null; lanes: number }[] = []
  if (groupUnbound) {
    let lanes = 0
    selectors.forEach((s, i) => {
      const r = first[i]
      if (!r) return
      lanes +=
        decodeOr(() => decodePoolGroupIdlAccount('groupChainPolicy', r.data, String(s)))
          ?.memberLaneCount ?? 0
    })
    if (lanes) targets.push({ target: "the pool group's chain records", policyId: null, lanes })
  }
  const offset = groupUnbound ? selectors.length : 0
  const unboundPolicies = policies.flatMap((p, i) => {
    const r = first[offset + i]
    const policy = r && decodeOr(() => decodePoolGroupIdlAccount('policy', r.data, String(p.id)))
    if (!policy) return []
    const view = poolGroupRecordView(policy)
    if (!view.recordTypes.includes('rateLimit') || view.rateLimitDecimals !== null) return []
    return [{ ...p, selectors: policy.chainSelectors.map((s) => BigInt(s.toString())) }]
  })
  if (unboundPolicies.length) {
    const records = unboundPolicies.flatMap((p) =>
      p.selectors.map((s) => poolGroupPdas.policyChain(program, p.address, s)),
    )
    const infos = await getMultipleAccountsInfoPaged(chain.connection, records)
    let at = 0
    for (const p of unboundPolicies) {
      let lanes = 0
      for (const s of p.selectors) {
        const r = infos[at++]
        if (!r) continue
        lanes +=
          decodeOr(() => decodePoolGroupIdlAccount('policyChainRecord', r.data, String(s)))
            ?.laneRefCount ?? 0
      }
      if (lanes) targets.push({ target: `policy ${p.id}`, policyId: p.id, lanes })
    }
  }
  if (!targets.length) return none
  return {
    findings: targets.map((t) => ({
      check: 'DECIMALS_UNBOUND' as const,
      severity: 'warning' as const,
      tokenAddress: '',
      remoteChainSelector: 0n,
      recordType: 'rateLimit' as const,
      reason: `RATE_LIMIT_UNBOUND: ${t.target} carry RATE_LIMIT without a decimals binding while ${t.lanes} lane(s) reference ${t.policyId === null ? 'them' : 'it'}: links, lane creations, joins, materializations and assignments drawing RATE_LIMIT from ${t.policyId === null ? 'them' : 'it'} are refused until bound, and after the cutover the lanes drawing RATE_LIMIT from ${t.policyId === null ? 'them' : 'it'} fail closed (RateLimitDecimalsUnbound); bind with bindPoolGroupRateLimitDecimals`,
    })),
    followUps: targets.map((t): PoolGroupFollowUp => ({
      operation: 'bindPoolGroupRateLimitDecimals',
      reason: `bind the RATE_LIMIT decimals of ${t.target} (RATE_LIMIT_UNBOUND)`,
      // review r7 m-1: the write's own group (the caller's ref)
      inputs: { ...(t.policyId !== null && { policyId: t.policyId }) },
    })),
  }
}
