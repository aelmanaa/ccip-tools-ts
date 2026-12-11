/**
 * 2i b1: member assignment (`assign_member_policies`), the lane resync (`assign_lane_policies` with
 * `follow_member`) and the lane modes of a named connection policy's chain records
 * (`set_group_chain_lanes` with `policy_id`).
 *
 * A member's lanes follow its assignment only after a resync: until then a lane with a type that
 * follows the member is stale (`LaneAssignmentStale`, fail closed). The assignment op therefore
 * bundles the resync of each chain's lanes into the same transaction where it fits (review 33-B
 * m-1, recheck N-2) and reports the lanes it could not bundle.
 */

import { BN } from '@coral-xyz/anchor'
import {
  type AccountMeta,
  type TransactionInstruction,
  PublicKey,
  SystemProgram,
} from '@solana/web3.js'

import type { LaneRecordType } from '../../../../chain.ts'
import type { SolanaChain } from '../../../../solana/index.ts'
import { getMultipleAccountsInfoPaged } from '../../../../solana/utils.ts'
import { CCTParamsInvalidError } from '../../../errors.ts'
import type { MultiTokenPoolLaneFinding } from '../../../multi-token-pool.ts'
import type { SolanaGenerateParams } from '../../operation.ts'
import { deriveTokenPoolConfigPda } from '../../programs/token-pool.ts'
import { SolanaQuery } from '../../query.ts'
import { parsePublicKey, validateInteger } from '../../validate.ts'
import {
  type GroupAccount,
  type PoolGroupMemberAccount,
  GROUP_CHAIN_POLICY_FIXED_LEN,
  POLICY_CHAIN_RECORD_FIXED_LEN,
  poolGroupPdas,
  poolGroupRecordView,
  subsetBitSet,
} from '../accounts.ts'
import { POLICY_TYPE_INDEX, POOL_GROUP_POLICY_TYPES, sameKeyList, toBigInt } from '../decode.ts'
import { groupSyncDirtiesSecurity, groupSyncMeta, groupSyncOpenSlot } from '../fence.ts'
import { followUp } from '../follow-ups.ts'
import type { IdlPolicySections } from '../lane.ts'
import type { PoolGroupPackItem } from '../packer.ts'
import {
  createPoolGroupProgram,
  poolGroupProgramStage,
  requireStage,
  stageAtLeast,
  withWritableKey,
} from '../program.ts'
import {
  FINALITY_WRITE,
  canSetPause,
  finalityNarrower,
  holdsPauseRole,
  isGroupOwner,
  passesGate,
  requireGate,
  roleBit,
  typeRolesMask,
} from '../roles.ts'
import type {
  GetPoolGroupUnresyncableExitPlanParams,
  GetPoolGroupUnresyncableExitPlanResult,
  PoolGroupLaneKey,
  PoolGroupLaneMode,
} from '../types.ts'
import {
  type PoolGroupWritePlan,
  type StagedPoolGroupWrite,
  PoolGroupWriteOperation,
} from '../write-operation.ts'
import type {
  AssignPoolGroupMemberPoliciesParams,
  AssignPoolGroupMemberPoliciesResult,
  PoolGroupFollowUp,
  PoolGroupGuardOptions,
  ResyncPoolGroupMemberLanesParams,
  ResyncPoolGroupMemberLanesResult,
  SetPoolGroupPolicyChainLanesParams,
} from '../write-types.ts'
import {
  type ParsedPoolGroupRef,
  decodeOwned,
  parsePoolGroupRef,
  parseTokenAddresses,
  readPoolGroup,
  validateSelector,
} from './common.ts'
import { LANE_MODES, idlMode, modeOf, namedMembers } from './driven-lanes.ts'
import { readFenceOf } from './group-sync.ts'
import { meta } from './lanes.ts'
import { requireCarried } from './policies.ts'
import { memberResyncLanes, resyncInstructions, staleFinding } from './resync.ts'
import {
  type ParsedGroupWrite,
  bigField,
  decodeOne,
  eventAccounts,
  field,
  fittedItems,
  idlPolicyType,
  minCCVActivationDelayOf,
  parseGroupWrite,
  proposalBase,
  readPoolStates,
  signerRole,
} from './write-common.ts'

/** The account-lock budget of one transaction. */
const MAX_LOCKS = 64
/** `assign_member_policies`' fixed locks (8 with the compute budget program, note 33 FR3.3). */
const ASSIGN_MEMBER_FIXED_LOCKS = 8
/** Accounts per member of `assign_member_policies` (`GroupMember`, pool `State`). */
const ASSIGN_MEMBER_ACCOUNTS = 2
/** At most this many chain records under the a4 notice (`MAX_ATOMIC_GROUP_CHAINS`). */
const MAX_NOTICE_RECORDS = 48

/**
 * Review 57 M-1: the CU a lane's resync (`assign_lane_policies`, follow member) may need once its
 * member's assignment has landed beyond its simulation before it, for a resync too large to be
 * simulated after the assignment in one transaction. Before the assignment the lane already
 * matches its member's old sources; after it the lane is rewritten from the new source's records
 * (sections copied, the lane resized through a system transfer, its event). The 2i-f fork run r2c
 * landed two such resyncs at least 12k CU over their simulation together (120,867 simulated, the
 * 132,954 limit exhausted); 20k a lane covers a full rewrite with room. A bound, not a measure:
 * only the compute limit (and its fee) grows with it. @internal
 */
export const RESYNC_SOURCE_MOVE_CU_PER_LANE = 20_000

/**
 * Members one `assign_member_policies` takes, by the lock rule (note 33 FR3.3, RB.3): ⌊(64 − 8 −
 * records − grants) / 2⌋ with the records in a lookup table: 4 members at 48 records, 3 with one
 * grant account. @internal
 */
export const assignMembersPerTransaction = (records: number, grants: number): number =>
  Math.max(
    0,
    Math.floor((MAX_LOCKS - ASSIGN_MEMBER_FIXED_LOCKS - records - grants) / ASSIGN_MEMBER_ACCOUNTS),
  )

// ─── the CCV schedule (the a4 notice rule) ─────────────────────────────────────────────────────

/** A SECURITY section's CCV sets, as the IDL decodes them. */
type IdlSecurity = IdlPolicySections['security']

/**
 * What a SECURITY section applies from `now` on (`SecurityPolicy::schedule_at`): the lists in force
 * (the pending set once activated) and the upcoming set (lists and activation time). Epochs are
 * left out: they come from a group-wide counter. @internal
 */
export function ccvScheduleAt(security: IdlSecurity, now: bigint) {
  const pending = security.pending
  const activatesAt = pending ? toBigInt(pending.activatesAt) : undefined
  const active = pending && activatesAt !== undefined && now >= activatesAt
  const keys = (list: readonly PublicKey[]) => list.map((k) => k.toBase58())
  return {
    outbound: keys(active ? pending.outbound : security.current.outbound),
    inbound: keys(active ? pending.inbound : security.current.inbound),
    upcoming:
      pending && !active
        ? {
            outbound: keys(pending.outbound),
            inbound: keys(pending.inbound),
            activatesAt: activatesAt!,
          }
        : null,
  }
}

/** `ccv_schedules_equal`: same keys in the same order, and the same upcoming set and time. @internal */
export function ccvSchedulesEqual(
  a: ReturnType<typeof ccvScheduleAt>,
  b: ReturnType<typeof ccvScheduleAt>,
): boolean {
  if (!sameKeyList(a.outbound, b.outbound) || !sameKeyList(a.inbound, b.inbound)) return false
  if (!a.upcoming || !b.upcoming) return !a.upcoming && !b.upcoming
  return (
    a.upcoming.activatesAt === b.upcoming.activatesAt &&
    sameKeyList(a.upcoming.outbound, b.upcoming.outbound) &&
    sameKeyList(a.upcoming.inbound, b.upcoming.inbound)
  )
}

/**
 * The members whose bit is set in the group's own subset list of each chain (`GroupChainPolicy`
 * bitmap after `GROUP_CHAIN_POLICY_FIXED_LEN`), by chain. @internal
 */
export async function groupSubsetBits(
  chain: SolanaChain,
  ref: Pick<ParsedPoolGroupRef, 'program' | 'group'>,
  selectors: readonly bigint[],
  members: readonly Pick<PoolGroupMemberAccount, 'mint' | 'memberIndex'>[],
): Promise<{ selector: bigint; mints: string[] }[]> {
  const keys = selectors.map((s) => poolGroupPdas.groupChain(ref.program, ref.group, s))
  const infos = await getMultipleAccountsInfoPaged(chain.connection, keys)
  return selectors.flatMap((selector, i) => {
    const data = infos[i]?.data
    if (!data) return []
    const mints = members
      .filter((m) => subsetBitSet(data, GROUP_CHAIN_POLICY_FIXED_LEN, m.memberIndex))
      .map((m) => m.mint)
    return mints.length ? [{ selector, mints }] : []
  })
}

// ─── assign_member_policies ──────────────────────────────────────────────────────────────────

type ParsedAssignMembers = ParsedGroupWrite & {
  type: LaneRecordType
  policyId: number | null
  mints: PublicKey[]
  resync: boolean
}

const parsePolicyId = (operation: string, value: unknown): number | null => {
  if (value === null) return null
  validateInteger(operation, 'policyId', value, 0, 0xffff_fffe)
  return Number(value)
}

const parseType = (operation: string, value: unknown): LaneRecordType => {
  const type = POOL_GROUP_POLICY_TYPES.find((t) => t === value)
  if (!type)
    throw new CCTParamsInvalidError(
      operation,
      'policyType',
      `must be one of ${POOL_GROUP_POLICY_TYPES.join(', ')}`,
    )
  return type
}

/**
 * The `FINALITY_INHERITED` warnings of a CONNECTION move (2i-c UD-2, recheck F-m2): per lane that
 * follows its member, the allowed finality of the old source's record for the chain against the new
 * one's (a record following its default reads the default's), warned where the new one refuses a
 * finality the old one allowed (`finalityNarrower`).
 * @internal
 */
async function inheritedFinalityChanges(
  chain: SolanaChain,
  ref: Pick<ParsedPoolGroupRef, 'program' | 'group'>,
  group: GroupAccount,
  policies: ReadonlyMap<number, ReturnType<typeof decodeOwned<'policy'>>>,
  previous: number | null,
  next: number | null,
  lanes: readonly { key: PoolGroupLaneKey; selector: bigint }[],
): Promise<MultiTokenPoolLaneFinding[]> {
  if (!lanes.length) return []
  const selectors = [...new Set(lanes.map((l) => l.selector))]
  const recordOf = (id: number | null, c: bigint) =>
    id === null
      ? poolGroupPdas.groupChain(ref.program, ref.group, c)
      : poolGroupPdas.policyChain(ref.program, poolGroupPdas.policy(ref.program, ref.group, id), c)
  const keys = [previous, next].flatMap((id) => selectors.map((c) => recordOf(id, c)))
  const infos = await getMultipleAccountsInfoPaged(chain.connection, keys)
  const finalityOf = (id: number | null, c: bigint) => {
    const at = keys.findIndex((k) => k.equals(recordOf(id, c)))
    const info = infos[at]
    if (!info) return undefined
    if (id === null) {
      const r = decodeOwned('groupChainPolicy', info, keys[at]!, ref.program)
      return (poolGroupRecordView(r).inherits.connection ? group.defaultPolicy : r.policy)
        .connection.allowedFinalityConfig
    }
    const r = decodeOwned('policyChainRecord', info, keys[at]!, ref.program)
    const p = policies.get(id)
    return (poolGroupRecordView(r).inherits.connection && p ? p.defaultPolicy : r.sections)
      .connection.allowedFinalityConfig
  }
  const text = (f: { flags: number; blockDepth: number }) =>
    `flags ${f.flags}, block depth ${f.blockDepth}`
  return lanes.flatMap((l) => {
    const [from, to] = [finalityOf(previous, l.selector), finalityOf(next, l.selector)]
    if (!from || !to || !finalityNarrower(from, to)) return []
    return [
      {
        check: 'FINALITY_INHERITED' as const,
        severity: 'warning' as const,
        ...l.key,
        recordType: 'connection' as const,
        reason: `the CONNECTION move takes the lane's allowed finality from ${next === null ? "the group's chain record" : `policy ${next}'s record`} for ${l.selector} (${text(to)}), narrower than ${previous === null ? "the group's" : `policy ${previous}'s`} (${text(from)}): transfers at a finality the new record does not allow are refused (InvalidRequestedFinality)`,
      },
    ]
  })
}

/**
 * Assigns one policy type of a batch of members to a named policy or to the group's own records
 * (2i b1 `assign_member_policies`, EVM `applyToken*PolicyUpdates`), then resyncs their lanes.
 */
export class AssignPoolGroupMemberPolicies extends PoolGroupWriteOperation<
  AssignPoolGroupMemberPoliciesParams,
  ParsedAssignMembers,
  AssignPoolGroupMemberPoliciesResult
> {
  readonly name = 'assignPoolGroupMemberPolicies'

  /** @throws {@link CCTParamsInvalidError} if a param is invalid */
  protected override prepare(
    params: SolanaGenerateParams<AssignPoolGroupMemberPoliciesParams>,
  ): ParsedAssignMembers {
    const mints = parseTokenAddresses(this.name, params.tokenAddresses)
    if (!mints?.length)
      throw new CCTParamsInvalidError(this.name, 'tokenAddresses', 'must name at least one member')
    if (params.resync !== undefined && typeof params.resync !== 'boolean')
      throw new CCTParamsInvalidError(this.name, 'resync', 'must be a boolean')
    return {
      ...parseGroupWrite(this.name, params),
      type: parseType(this.name, params.policyType),
      policyId: parsePolicyId(this.name, params.policyId),
      mints,
      resync: params.resync ?? true,
    }
  }

  /**
   * `assign_member_policies`: `[system, Policy(new) (w)?, Policy(old) (w)?, records…, (GroupMember
   * (w), State (w))…]`, the authority writable (it pays member growth). Records: CONNECTION off a
   * named policy while a member may hold a subset bit (its `connection_subset_count`), the old
   * policy's whole set (the `TokenHasConfig` proof); SECURITY by a non-owner under the a4 notice,
   * the old source's whole set then the new one's (at most 48, equal chain sets); otherwise none.
   * Members per transaction follow the lock rule ({@link assignMembersPerTransaction}); each
   * transaction resyncs its members' lanes after the assignment where it fits.
   * @throws {@link CCTParamsInvalidError} if a token is not a member, the members do not share their
   *   current source, the source does not change, the policy does not carry the type, the signer
   *   lacks the gate (CONNECTION needs CONFIG or TOKEN_MANAGER too), the notice's chain sets differ
   *   (`CcvChangeNeedsNotice`) or exceed 48 records (`ReassignTooManyChains`)
   * @throws {@link CCTOperationUnsupportedError} if the program is before b1
   */
  protected async plan(
    chain: SolanaChain,
    parsed: StagedPoolGroupWrite<ParsedAssignMembers>,
  ): Promise<PoolGroupWritePlan<AssignPoolGroupMemberPoliciesResult>> {
    requireStage(parsed.programStage, '2i-b1', parsed.ref.program, this.name, 'a member assignment')
    const { ref, authority, type, policyId } = parsed
    const { group, now } = await readPoolGroup(this.name, chain, ref)
    const connection = type === 'connection'
    requireGate(
      this.name,
      group,
      authority,
      {
        kind: 'token',
        needed: { all: typeRolesMask([type]) | (connection ? FINALITY_WRITE : 0) },
      },
      'assign_member_policies',
    )
    const members = await namedMembers(this.name, chain, ref, parsed.mints, 'tokenAddresses')
    const index = POLICY_TYPE_INDEX[type]
    const previous = members[0]!.policyIds[index] ?? null
    const differing = members.filter((m) => (m.policyIds[index] ?? null) !== previous)
    if (differing.length)
      throw new CCTParamsInvalidError(
        this.name,
        'tokenAddresses',
        `the members do not share their current ${type} source (${members[0]!.mint}: ${previous ?? 'group'}; ${differing.map((m) => `${m.mint}: ${m.policyIds[index] ?? 'group'}`).join(', ')}): one assignment moves members from one source, so assign them separately`,
      )
    if (previous === policyId)
      throw new CCTParamsInvalidError(
        this.name,
        'policyId',
        `the members' ${type} source is already ${policyId ?? 'the group'} (InvalidInputs)`,
      )
    // the policies: the new one must carry the type
    const policyAt = (id: number) => poolGroupPdas.policy(ref.program, ref.group, id)
    const ids = [policyId, previous].filter((id): id is number => id !== null)
    const policyInfos = await getMultipleAccountsInfoPaged(chain.connection, ids.map(policyAt))
    const policies = new Map(
      ids.map((id, i) => {
        const info = policyInfos[i]
        if (!info)
          throw new CCTParamsInvalidError(this.name, 'policyId', `policy ${id} does not exist`)
        return [id, decodeOwned('policy', info, policyAt(id), ref.program)] as const
      }),
    )
    if (policyId !== null) requireCarried(this.name, policies.get(policyId)!, type, policyId)
    // a named RATE_LIMIT policy is bound to each member's decimals (G2, review 33-A mn-2)
    if (policyId !== null && type === 'rateLimit') {
      const binding = poolGroupRecordView(policies.get(policyId)!).rateLimitDecimals
      const pools = await readPoolStates(this.name, chain, ref.program, parsed.mints)
      pools.forEach((p, i) => {
        if (binding !== p.state.decimals)
          throw new CCTParamsInvalidError(
            this.name,
            `tokenAddresses[${i}]`,
            binding === null
              ? `policy ${policyId} has no RATE_LIMIT decimals binding (RateLimitDecimalsUnbound): bind it first (setPoolGroupRateLimitDecimals)`
              : `policy ${policyId} is bound to ${binding} RATE_LIMIT decimals, ${parsed.mints[i]!.toBase58()} has ${p.state.decimals} (InvalidRateLimitPolicyDecimals)`,
          )
      })
    }
    const groupChains = group.chainSelectors.map(toBigInt)
    const chainsOf = (id: number | null) =>
      id === null ? groupChains : policies.get(id)!.chainSelectors.map(toBigInt)
    const recordsOf = (id: number | null) =>
      chainsOf(id).map((s) =>
        id === null
          ? poolGroupPdas.groupChain(ref.program, ref.group, s)
          : poolGroupPdas.policyChain(ref.program, policyAt(id), s),
      )
    let records: PublicKey[] = []
    const notice =
      type === 'security' &&
      !isGroupOwner(group, authority) &&
      minCCVActivationDelayOf(group, now) > 0n
    if (connection && previous !== null && members.some((m) => m.connectionSubsetCount > 0)) {
      // mn-7: a count left above 0 by a record close, with no record left to prove the bits
      // clear, is refused by the program (`TokenHasConfig`) until a record exists again
      if (!chainsOf(previous).length)
        throw new CCTParamsInvalidError(
          this.name,
          'tokenAddresses',
          `a member's subset count on policy ${previous} is above 0 but the policy has no chain record left to prove it clear (TokenHasConfig): create a record of policy ${previous} on any chain of the group (initPoolGroupPolicyChainRecord), then move the member; the move passes it as the proof`,
        )
      records = recordsOf(previous)
    } else if (notice) {
      const [oldChains, newChains] = [chainsOf(previous), chainsOf(policyId)]
      if (oldChains.length + newChains.length > MAX_NOTICE_RECORDS)
        throw new CCTParamsInvalidError(
          this.name,
          'policyId',
          `under the CCV notice the move reads both sources' records (${oldChains.length} + ${newChains.length}), at most ${MAX_NOTICE_RECORDS} (ReassignTooManyChains): the group owner moves it (exempt), or wait for paged sessions`,
        )
      const same =
        oldChains.length === newChains.length && oldChains.every((c) => newChains.includes(c))
      if (!same)
        throw new CCTParamsInvalidError(
          this.name,
          'policyId',
          `under the CCV notice a SECURITY move keeps the chain set (${oldChains.join(', ') || 'none'} → ${newChains.join(', ') || 'none'}) and each chain's CCV schedule (CcvChangeNeedsNotice): the group owner moves it, or wait out the notice`,
        )
      records = [...recordsOf(previous), ...recordsOf(policyId)]
      // the program's `ccv_schedules_equal`: per chain, and between the sources' defaults (a later
      // `init_policy_chain_record` copies the default)
      const infos = await getMultipleAccountsInfoPaged(chain.connection, records)
      const securityOf = (i: number, named: boolean) => {
        const info = infos[i]
        if (!info) return undefined
        return named
          ? decodeOwned('policyChainRecord', info, records[i]!, ref.program).sections.security
          : decodeOwned('groupChainPolicy', info, records[i]!, ref.program).policy.security
      }
      const defaultOf = (id: number | null) =>
        id === null ? group.defaultPolicy.security : policies.get(id)!.defaultPolicy.security
      const differs: string[] = []
      if (
        !ccvSchedulesEqual(
          ccvScheduleAt(defaultOf(previous), now),
          ccvScheduleAt(defaultOf(policyId), now),
        )
      )
        differs.push('the default')
      oldChains.forEach((c, i) => {
        const j = newChains.indexOf(c)
        const a = securityOf(i, previous !== null)
        const b = securityOf(oldChains.length + j, policyId !== null)
        if (!a || !b || !ccvSchedulesEqual(ccvScheduleAt(a, now), ccvScheduleAt(b, now)))
          differs.push(`chain ${c}`)
      })
      if (differs.length)
        throw new CCTParamsInvalidError(
          this.name,
          'policyId',
          `under the CCV notice a non-owner SECURITY move keeps each CCV schedule (lists in force, upcoming lists and activation time); they differ on ${differs.join(', ')} (CcvChangeNeedsNotice): the group owner moves it, or wait out the notice`,
        )
    }
    // FR2.3 hygiene: before a CONNECTION move back to the group, the members' bits in the group's
    // own subset lists (index-addressed, not checked by the program) are offered for clearing
    const groupBits =
      connection && policyId === null ? await groupSubsetBits(chain, ref, groupChains, members) : []
    // 2i b2 (note 34 O-1): on a fenced group the notice move takes the GroupSync before the records
    // (counted in `record_count`) and is refused while either source has a SECURITY session open
    const sync = notice ? await readFenceOf(this.name, chain, ref, group) : null
    if (sync)
      for (const id of [previous, policyId]) {
        const slot = groupSyncOpenSlot(sync, id === null ? null : policyAt(id))
        if (slot && groupSyncDirtiesSecurity(slot.dirtyTypes))
          throw new CCTParamsInvalidError(
            this.name,
            'policyId',
            `${id === null ? "the group's records" : `policy ${id}`} have an open paged SECURITY session (GroupSyncPending): page it to completion (syncPoolGroupRecords, permissionless), then move the members`,
          )
      }
    const fence: AccountMeta[] = sync ? [groupSyncMeta(ref.program, ref.group, false)] : []
    const grants = parsed.signerGrants.size
    const perTransaction = assignMembersPerTransaction(records.length + fence.length, grants)
    if (perTransaction < 1)
      throw new CCTParamsInvalidError(
        this.name,
        'policyId',
        `${records.length} records and ${grants} grant account(s) leave no lock for a member`,
      )
    const client = createPoolGroupProgram(chain, ref.program, parsed.payer)
    const build = async (chunk: PoolGroupMemberAccount[]) =>
      withWritableKey(
        await client.methods
          .assignMemberPolicies({
            policyType: idlPolicyType(type),
            policyId,
            previousPolicyId: previous,
            recordCount: records.length + fence.length,
          })
          .accountsStrict({ group: ref.group, authority, ...eventAccounts(ref.program) })
          .remainingAccounts([
            meta(SystemProgram.programId, false),
            ...(policyId !== null ? [meta(policyAt(policyId), true)] : []),
            ...(previous !== null ? [meta(policyAt(previous), true)] : []),
            ...fence,
            ...records.map((r) => meta(r, false)),
            ...chunk.flatMap((m) => [
              meta(poolGroupPdas.groupMember(ref.program, new PublicKey(m.mint)), true),
              meta(deriveTokenPoolConfigPda(ref.program, new PublicKey(m.mint)), true),
            ]),
          ])
          .instruction(),
        authority,
      )
    // the members' refs after the assignment, for the resync
    const after = (m: PoolGroupMemberAccount) => ({
      mint: new PublicKey(m.mint),
      policyIds: m.policyIds.map((id, i) => (i === index ? policyId : id)),
    })
    const resync = await memberResyncLanes(chain, ref, groupChains, members.map(after))
    const lanesOf = (chunk: PoolGroupMemberAccount[]) =>
      resync.lanes.filter((l) => chunk.some((m) => m.mint === l.mint.toBase58()))
    const opts = {
      signerRoles: { [authority.toBase58()]: signerRole(group.owner, authority) },
      tokenAddressesOf: (chunk: PoolGroupMemberAccount[]) => chunk.map((m) => m.mint),
      describe: (m: PoolGroupMemberAccount) =>
        `the member ${m.mint}${records.length ? ` (with ${records.length} chain records: pass budget.lookupTableAddresses with a table holding them)` : ''}`,
      admits: (chunk: readonly unknown[]) => chunk.length <= perTransaction,
    }
    // N-2: each transaction resyncs its members' lanes right after their assignment; a chunk whose
    // resyncs do not fit gets them in transactions of their own (review mn-4: only that chunk), and
    // its lanes are stale in between
    // 2i-f fork run r2c: the resyncs land after their chunk's assignment (before it, a lane
    // following the member does not change yet, and its compute was under-measured:
    // `assign_lane_policies` exceeded its limit on chain). Review 57 M-1: simulated after it when
    // both fit one transaction, else alone with a per-lane bound
    const resyncItems = (lanes: typeof resync.lanes, assignment: PoolGroupPackItem) =>
      fittedItems(
        this.name,
        chain,
        parsed,
        lanes,
        async (chunk) => (await resyncInstructions(chain, ref, parsed.payer, chunk))[0]!,
        {
          signerRoles: { [parsed.payer.toBase58()]: 'payer' },
          tokenAddressesOf: (chunk) => chunk.map((l) => l.mint.toBase58()),
          describe: (l) => `the resync of the lane of ${l.mint.toBase58()} toward ${l.selector}`,
          admits: (chunk) => chunk.every((l) => l.selector === chunk[0]!.selector),
          landsAfter: {
            instructions: () => assignment.instructions,
            computeExtra: (chunk) => RESYNC_SOURCE_MOVE_CU_PER_LANE * chunk.length,
          },
        },
      )
    const plain = await fittedItems(this.name, chain, parsed, members, build, opts)
    const items = []
    const unbundled: typeof resync.lanes = []
    for (const item of plain) {
      const chunk = members.filter((m) => item.tokenAddresses.includes(m.mint))
      const lanes = parsed.resync ? lanesOf(chunk) : []
      if (!lanes.length) {
        items.push(item)
        continue
      }
      const bundle = await fittedItems(this.name, chain, parsed, chunk, build, {
        ...opts,
        postludeOf: (c: PoolGroupMemberAccount[]) =>
          resyncInstructions(chain, ref, parsed.payer, lanesOf(c)),
      }).catch((err: unknown) => {
        if (err instanceof CCTParamsInvalidError && err.context.param === 'budget') return null
        throw err
      })
      if (bundle?.length === 1) items.push(bundle[0]!)
      else {
        items.push(item, ...(await resyncItems(lanes, item)))
        unbundled.push(...lanes)
      }
    }
    // 2i-c UD-2 (recheck F-m2): a CONNECTION move changes the allowed finality the members' lanes
    // inherit; warn where the new source is narrower than the old one, per chain
    const finality = connection
      ? await inheritedFinalityChanges(
          chain,
          ref,
          group,
          policies,
          previous,
          policyId,
          resync.lanes,
        )
      : []
    const findings: MultiTokenPoolLaneFinding[] = [
      ...finality,
      ...resync.unresyncable.map((u) => staleFinding(u.lane, u.reason)),
      ...unbundled.map((l) =>
        staleFinding(
          l.key,
          'the resync of this lane does not fit its assignment transaction: it follows in its own, and the lane is stale (fails closed; a stranger may close it if not admitted) until it lands',
        ),
      ),
      ...(parsed.resync
        ? []
        : resync.lanes.map((l) =>
            staleFinding(
              l.key,
              'resync: false: the lane stays stale until resyncPoolGroupMemberLanes runs (permissionless)',
            ),
          )),
    ]
    // MJ-4: the lanes are judged with their assignment (and its resyncs), as the per-lane assign is:
    // a lane failing closed after it is refused when the bundle makes every lane current, and
    // reported when a lane is left stale on purpose (resync: false, an unbundled chunk, a missing
    // record); CCV changes need `confirmCCVChanges`
    const leftStale = !parsed.resync || unbundled.length > 0 || resync.unresyncable.length > 0
    const mintCopyMoved = type === 'security' && stageAtLeast(parsed.programStage, '2i-b3a')
    // gate 40 finding 3: lanes left stale on purpose need their resync before anything else (the
    // member sync below serves only lanes already following the new source)
    const deferred = parsed.resync ? [] : resync.lanes
    return {
      group: ref.group,
      items,
      judge: { failsClosedSeverity: leftStale ? 'warning' : 'error' },
      judgeGroups: items.map((i) => i.instructions),
      findings,
      expected: {
        [`members.${type}`]: members.map((m) => [m.mint, m.policyIds[index] ?? null]),
        'assign.mints': members.map((m) => m.mint),
        'assign.records': records.map((r) => r.toBase58()),
      },
      ...((groupBits.length || mintCopyMoved || deferred.length) && {
        followUps: (): PoolGroupFollowUp[] => [
          ...(deferred.length
            ? [
                followUp({
                  operation: 'resyncPoolGroupMemberLanes',
                  reason:
                    "resync: false left the members' lanes on their old assignment (stale: every transfer fails LaneAssignmentStale): resync them (permissionless) before the other follow-ups",
                  inputs: {
                    tokenAddresses: [...new Set(deferred.map((l) => l.mint.toBase58()))],
                    remoteChainSelectors: [...new Set(deferred.map((l) => l.selector))],
                  },
                }),
              ]
            : []),
          ...groupBits.map(({ selector, mints }): PoolGroupFollowUp => ({
            operation: 'setPoolGroupChainLanes',
            reason: `the members back on the group's records are still listed in the group's subset for chain ${selector} from before: their lanes there are admitted as listed; remove them if that is not wanted (FR2.3)`,
            inputs: { remoteChainSelector: selector, removeTokens: mints },
          })),
          // 2i b3a (FR.5 crank order after a SECURITY move): the move dropped the members' lanes
          // off the mint copy (P-L); the member sync for the new source refreshes the copy, moves
          // the resynced lanes back on with their records and takes the others off
          ...(mintCopyMoved
            ? [
                followUp({
                  operation: 'syncPoolGroupMemberCCVs',
                  reason: `a SECURITY move takes the members' lanes off the mint-level CCV copy: sync the members for their new source (permissionless${deferred.length ? ', after the lane resync above: it serves only lanes that follow the new source' : ''}) so the lanes read it again; lanes it leaves on their own copy need syncPoolGroupCCVs`,
                  inputs: {
                    ...(policyId !== null && { policyId }),
                    tokenAddresses: members.map((m) => m.mint),
                  },
                }),
              ]
            : []),
        ],
      }),
      expectedEvents: [
        'MemberPoliciesAssigned',
        ...(resync.lanes.length ? (['LanePoliciesAssigned'] as const) : []),
      ],
      extra: {
        previousPolicyId: previous,
        resynced: parsed.resync
          ? resync.lanes.filter((l) => !unbundled.includes(l)).map((l) => l.key)
          : [],
        stale: [
          ...resync.unresyncable.map((u) => u.lane),
          ...unbundled.map((l) => l.key),
          ...(parsed.resync ? [] : resync.lanes.map((l) => l.key)),
        ],
      },
    }
  }

  /** The type, policy and members a proposal assigns (the members as sealed). */
  protected fromInstructions(
    ref: ParsedPoolGroupRef,
    instructions: readonly TransactionInstruction[],
    guardOptions: PoolGroupGuardOptions,
    sealed: Readonly<Record<string, unknown>>,
  ): ParsedAssignMembers {
    const ixs = decodeOne(
      this.name,
      instructions,
      ['assignMemberPolicies', 'assignLanePolicies'],
      false,
    )
    const first = ixs.find((d) => d.name === 'assignMemberPolicies')
    if (!first)
      throw new CCTParamsInvalidError(this.name, 'transactions', 'holds no assign_member_policies')
    const typeKey = Object.keys((field(first.data, 'params', 'policyType') ?? {}) as object)[0]
    const type = POOL_GROUP_POLICY_TYPES.find((t) => t.toLowerCase() === typeKey?.toLowerCase())
    if (!type) throw new CCTParamsInvalidError(this.name, 'transactions', 'unknown policy type')
    const id = bigField(field(first.data, 'params', 'policyId'))
    const mints = sealed['assign.mints']
    return {
      ...proposalBase(ref, first.ix.keys[1]!.pubkey, guardOptions),
      type,
      policyId: id === undefined ? null : Number(id),
      mints: (Array.isArray(mints) ? mints : []).map((m) => new PublicKey(String(m))),
      resync: ixs.some((d) => d.name === 'assignLanePolicies'),
    }
  }
}

// ─── resync (assign_lane_policies with follow_member) ──────────────────────────────────────────

type ParsedResync = ParsedGroupWrite & { mints: PublicKey[]; selectors?: bigint[] }

/** Resyncs members' lanes to their current assignment (permissionless). */
export class ResyncPoolGroupMemberLanes extends PoolGroupWriteOperation<
  ResyncPoolGroupMemberLanesParams,
  ParsedResync,
  ResyncPoolGroupMemberLanesResult
> {
  readonly name = 'resyncPoolGroupMemberLanes'

  /** @throws {@link CCTParamsInvalidError} if a param is invalid */
  protected override prepare(
    params: SolanaGenerateParams<ResyncPoolGroupMemberLanesParams>,
  ): ParsedResync {
    const mints = parseTokenAddresses(this.name, params.tokenAddresses)
    if (!mints?.length)
      throw new CCTParamsInvalidError(this.name, 'tokenAddresses', 'must name at least one member')
    const selectors = params.remoteChainSelectors?.map((s, i) =>
      validateSelector(this.name, `remoteChainSelectors[${i}]`, s),
    )
    return { ...parseGroupWrite(this.name, params), mints, ...(selectors && { selectors }) }
  }

  /**
   * One `assign_lane_policies` with `follow_member` per chain, for the members' linked lanes that
   * are stale (or every linked lane of theirs with `all`). Lanes whose member record is missing are
   * reported, not resynced.
   * @throws {@link CCTParamsInvalidError} if a token is not a member
   * @throws {@link CCTOperationUnsupportedError} if the program is before b1
   */
  protected async plan(
    chain: SolanaChain,
    parsed: StagedPoolGroupWrite<ParsedResync>,
  ): Promise<PoolGroupWritePlan<ResyncPoolGroupMemberLanesResult>> {
    requireStage(parsed.programStage, '2i-b1', parsed.ref.program, this.name, 'a lane resync')
    const { ref } = parsed
    const { group } = await readPoolGroup(this.name, chain, ref)
    const members = await namedMembers(this.name, chain, ref, parsed.mints, 'tokenAddresses')
    const selectors = parsed.selectors ?? group.chainSelectors.map(toBigInt)
    const { lanes, unresyncable } = await memberResyncLanes(
      chain,
      ref,
      selectors,
      members.map((m) => ({ mint: new PublicKey(m.mint), policyIds: m.policyIds })),
    )
    const items = await fittedItems(
      this.name,
      chain,
      parsed,
      lanes,
      async (chunk) => (await resyncInstructions(chain, ref, parsed.payer, chunk))[0]!,
      {
        signerRoles: { [parsed.payer.toBase58()]: 'payer' },
        tokenAddressesOf: (chunk) => chunk.map((l) => l.mint.toBase58()),
        describe: (l) => `the resync of the lane of ${l.mint.toBase58()} toward ${l.selector}`,
        // one chain per instruction
        admits: (chunk) => chunk.every((l) => l.selector === chunk[0]!.selector),
      },
    )
    return {
      group: ref.group,
      items,
      judge: null,
      findings: unresyncable.map((u) => staleFinding(u.lane, u.reason)),
      expected: {
        'resync.members': members.map((m) => [m.mint, m.assignmentEpoch]),
      },
      expectedEvents: lanes.length ? ['LanePoliciesAssigned'] : [],
      extra: {
        lanes: lanes.map((l) => l.key),
        unresyncable: unresyncable.map((u) => ({ ...u.lane, reason: u.reason })),
      },
    }
  }

  /** The members a proposal resyncs (their `GroupMember`s' mints, as the lanes name them). */
  protected fromInstructions(
    ref: ParsedPoolGroupRef,
    instructions: readonly TransactionInstruction[],
    guardOptions: PoolGroupGuardOptions,
    sealed: Readonly<Record<string, unknown>>,
  ): ParsedResync {
    const ixs = decodeOne(this.name, instructions, ['assignLanePolicies'], false)
    const sealedMembers = sealed['resync.members']
    const mints = (Array.isArray(sealedMembers) ? sealedMembers : []).map(
      (m) => new PublicKey(String(Array.isArray(m) ? m[0] : m)),
    )
    const selectors = [
      ...new Set(ixs.map((d) => bigField(field(d.data, 'params', 'remoteChainSelector')) ?? 0n)),
    ]
    return {
      ...proposalBase(ref, ixs[0]!.ix.keys[2]!.pubkey, guardOptions),
      mints,
      selectors,
    }
  }
}

// ─── set_group_chain_lanes on a named connection policy ────────────────────────────────────────

type ParsedPolicyLanes = ParsedGroupWrite & {
  policyId: number
  selector: bigint
  mode?: PoolGroupLaneMode
  paused?: boolean
  add: PublicKey[]
  remove: PublicKey[]
}

/** The lane mode, the driven pause and the subset of a named connection policy's chain record. */
export class SetPoolGroupPolicyChainLanes extends PoolGroupWriteOperation<
  SetPoolGroupPolicyChainLanesParams,
  ParsedPolicyLanes
> {
  readonly name = 'setPoolGroupPolicyChainLanes'

  /** @throws {@link CCTParamsInvalidError} if a param is invalid */
  protected override prepare(
    params: SolanaGenerateParams<SetPoolGroupPolicyChainLanesParams>,
  ): ParsedPolicyLanes {
    validateInteger(this.name, 'policyId', params.policyId, 0, 0xffff_fffe)
    const mode: unknown = params.laneMode
    if (mode !== undefined && !LANE_MODES.some((m) => m === mode))
      throw new CCTParamsInvalidError(
        this.name,
        'laneMode',
        `must be one of ${LANE_MODES.join(', ')}`,
      )
    const keys = (param: string, value: unknown) => {
      try {
        return parseTokenAddresses(this.name, value) ?? []
      } catch (err) {
        if (err instanceof CCTParamsInvalidError)
          throw new CCTParamsInvalidError(this.name, param, err.message)
        throw err
      }
    }
    const add = keys('addTokens', params.addTokens)
    const remove = keys('removeTokens', params.removeTokens)
    // the program applies removals, then additions; one token in both is refused here as a
    // likely mistake (pass it in one list)
    const both = add.find((a) => remove.some((r) => r.equals(a)))
    if (both)
      throw new CCTParamsInvalidError(
        this.name,
        'removeTokens',
        `${both.toBase58()} is added and removed`,
      )
    if (params.drivenLanesPaused !== undefined && typeof params.drivenLanesPaused !== 'boolean')
      throw new CCTParamsInvalidError(this.name, 'drivenLanesPaused', 'must be a boolean')
    return {
      ...parseGroupWrite(this.name, params),
      policyId: Number(params.policyId),
      selector: validateSelector(this.name, 'remoteChainSelector', params.remoteChainSelector),
      ...(mode !== undefined && { mode: LANE_MODES.find((m) => m === mode)! }),
      ...(params.drivenLanesPaused !== undefined && { paused: params.drivenLanesPaused }),
      add,
      remove,
    }
  }

  /**
   * `set_group_chain_lanes` with `policy_id`: `[PolicyChainRecord(p, chain) (w), GroupMember of
   * each added member in add order (w), then of each removed member (w)]`; no bulk bitmap write. An
   * added member must be assigned this policy for CONNECTION (`TokenNotInPolicy`); a removal passes
   * its member, so its subset count stays exact (a 1 → 0 removal without it is refused). Enabling
   * from `off` must start paused.
   * @throws {@link CCTParamsInvalidError} if the record is missing, a token is not a member or not on
   *   the policy, the signer lacks the gate, or an enable is not paused
   * @throws {@link CCTOperationUnsupportedError} if the program is before b1 (a 2h program would
   *   apply the write to the group's record: review 33-B m-6)
   */
  protected async plan(
    chain: SolanaChain,
    parsed: StagedPoolGroupWrite<ParsedPolicyLanes>,
  ): Promise<PoolGroupWritePlan<object>> {
    requireStage(
      parsed.programStage,
      '2i-b1',
      parsed.ref.program,
      this.name,
      "a named policy's lane modes",
    )
    const { ref, authority, selector, policyId } = parsed
    const policy = poolGroupPdas.policy(ref.program, ref.group, policyId)
    const recordAddress = poolGroupPdas.policyChain(ref.program, policy, selector)
    const {
      group,
      extras: [recordInfo],
    } = await readPoolGroup(this.name, chain, ref, [recordAddress])
    if (!recordInfo)
      throw new CCTParamsInvalidError(
        this.name,
        'remoteChainSelector',
        `policy ${policyId} has no record for chain ${selector} (PolicyRecordMissing)`,
      )
    const record = decodeOwned('policyChainRecord', recordInfo, recordAddress, ref.program)
    requireCarried(this.name, record, 'connection', policyId)
    const previousMode = modeOf(record)
    const mode = parsed.mode ?? previousMode
    const paused = parsed.paused ?? record.drivenLanesPaused
    const lanesChange = mode !== previousMode || parsed.add.length > 0 || parsed.remove.length > 0
    if (lanesChange)
      requireGate(
        this.name,
        group,
        authority,
        { kind: 'policy', needed: { any: roleBit('CONNECTION_ROLE') } },
        'set_group_chain_lanes (named)',
      )
    // the pause flag is the pause roles' (`can_set_pause`); a connection writer sets it only when
    // enabling, which starts paused (`bmg/members.rs:880-897`)
    if (paused !== record.drivenLanesPaused) {
      const enables = previousMode === 'off' && mode !== 'off'
      const writer = passesGate(group, authority, {
        kind: 'policy',
        needed: { any: roleBit('CONNECTION_ROLE') },
      })
      const may = paused
        ? (writer && enables) || canSetPause(group, authority, [false], [true])
        : canSetPause(group, authority, [true], [false])
      if (!may)
        throw new CCTParamsInvalidError(
          this.name,
          'authority',
          `${authority.toBase58()} may not ${paused ? 'pause' : 'unpause'} the record's driven lanes: a ${paused ? 'PAUSER_ROLE' : 'UNPAUSER_ROLE'} holder or the owner does${paused ? ' (a connection writer only while enabling)' : ''}`,
        )
    }
    if (!lanesChange && !holdsPauseRole(group, authority))
      requireGate(
        this.name,
        group,
        authority,
        { kind: 'policy', needed: { any: roleBit('CONNECTION_ROLE') } },
        'set_group_chain_lanes (named)',
      )
    if (previousMode === 'off' && mode !== 'off' && !paused)
      throw new CCTParamsInvalidError(
        this.name,
        'drivenLanesPaused',
        'enabling lanes on a chain starts paused (GroupLanesMustStartPaused)',
      )
    const added = await namedMembers(this.name, chain, ref, parsed.add, 'addTokens')
    const removed = await namedMembers(this.name, chain, ref, parsed.remove, 'removeTokens')
    added.forEach((m, i) => {
      if (m.policyIds[POLICY_TYPE_INDEX.connection] !== policyId)
        throw new CCTParamsInvalidError(
          this.name,
          `addTokens[${i}]`,
          `${m.mint} is not assigned connection policy ${policyId} (TokenNotInPolicy): assign it first (assignPoolGroupMemberPolicies)`,
        )
    })
    const holds = (index: number) =>
      subsetBitSet(recordInfo.data, POLICY_CHAIN_RECORD_FIXED_LEN, index) ? 1 : 0
    const ix = await createPoolGroupProgram(chain, ref.program, parsed.payer)
      .methods.setGroupChainLanes(new BN(selector.toString()), {
        mode: idlMode(mode),
        drivenLanesPaused: paused,
        bitmapWrite: null,
        remove: removed.map((m) => m.memberIndex),
        add: added.map((m) => m.memberIndex),
        policyId,
      })
      .accountsStrict({
        group: ref.group,
        groupChainPolicy: poolGroupPdas.groupChain(ref.program, ref.group, selector),
        groupRegistry: poolGroupPdas.groupRegistry(ref.program, ref.group),
        authority,
        systemProgram: SystemProgram.programId,
        ...eventAccounts(ref.program),
      })
      .remainingAccounts([
        meta(recordAddress, true),
        ...[...added, ...removed].map((m) =>
          meta(poolGroupPdas.groupMember(ref.program, new PublicKey(m.mint)), true),
        ),
      ])
      .instruction()
    return {
      group: ref.group,
      items: [
        {
          tokenAddresses: [...added, ...removed].map((m) => m.mint),
          instructions: [withWritableKey(ix, authority)],
          signerRoles: { [authority.toBase58()]: signerRole(group.owner, authority) },
        },
      ],
      // a lane-mode change can stop or admit lanes: judged, and reported (not refused)
      judge: { failsClosedSeverity: 'warning' },
      expected: {
        [`policy.${policyId}.${selector}.lanes`]: [
          previousMode,
          record.drivenLanesPaused,
          [...added, ...removed].map((m) => [m.mint, holds(m.memberIndex)]),
        ],
        'lanes.add': added.map((m) => m.mint),
        'lanes.remove': removed.map((m) => m.mint),
      },
      expectedEvents: ['PolicyChainLanesSet'],
      extra: {},
    }
  }

  /** The record and members a proposal writes (members from the remaining accounts). */
  protected fromInstructions(
    ref: ParsedPoolGroupRef,
    instructions: readonly TransactionInstruction[],
    guardOptions: PoolGroupGuardOptions,
    sealed: Readonly<Record<string, unknown>>,
  ): ParsedPolicyLanes {
    const [d] = decodeOne(this.name, instructions, ['setGroupChainLanes'])
    const policyId = bigField(field(d!.data, 'params', 'policyId'))
    if (policyId === undefined)
      throw new CCTParamsInvalidError(this.name, 'transactions', 'not a named policy write')
    const mintsOf = (path: string) => {
      const v = sealed[path]
      return (Array.isArray(v) ? v : []).map((m) => new PublicKey(String(m)))
    }
    const modeValue = field(d!.data, 'params', 'mode')
    const mode =
      modeValue && typeof modeValue === 'object'
        ? 'allMembers' in modeValue
          ? 'all-members'
          : 'subset' in modeValue
            ? 'subset'
            : 'off'
        : undefined
    const paused = field(d!.data, 'params', 'drivenLanesPaused')
    return {
      ...proposalBase(ref, d!.ix.keys[3]!.pubkey, guardOptions),
      policyId: Number(policyId),
      selector: bigField(field(d!.data, 'remoteChainSelector')) ?? 0n,
      ...(mode && { mode }),
      ...(typeof paused === 'boolean' && { paused }),
      add: mintsOf('lanes.add'),
      remove: mintsOf('lanes.remove'),
    }
  }
}

/** The b1 member-assignment ops. @internal */
export const POOL_GROUP_MEMBER_POLICY_OPERATIONS = {
  assignPoolGroupMemberPolicies: new AssignPoolGroupMemberPolicies(),
  resyncPoolGroupMemberLanes: new ResyncPoolGroupMemberLanes(),
  setPoolGroupPolicyChainLanes: new SetPoolGroupPolicyChainLanes(),
} as const

// ─── the unresyncable-lane exit ─────────────────────────────────────────────────────────────────

type ParsedExitPlan = { ref: ParsedPoolGroupRef; mint: PublicKey; leave: boolean }

/**
 * The exit of a member whose lanes no resync can make current (b1 FR3 N-1: a following type's
 * record is missing on the chain): the token owner drops those chains and closes their lanes in
 * one signed write (`setPoolGroupMemberRemoteTokens` with `closeDroppedLanes`: a close the token
 * owner signs is not refused as stale), then, with `leave`, the leave, which passes every
 * `Policy` the member is assigned (`MemberPolicyMissing` otherwise). Read-only.
 */
export class GetPoolGroupUnresyncableExitPlan extends SolanaQuery<
  GetPoolGroupUnresyncableExitPlanParams,
  GetPoolGroupUnresyncableExitPlanResult,
  ParsedExitPlan
> {
  readonly name = 'getPoolGroupUnresyncableExitPlan'

  /** @throws {@link CCTParamsInvalidError} if a param is invalid */
  protected prepare(params: GetPoolGroupUnresyncableExitPlanParams): ParsedExitPlan {
    if (params.leave !== undefined && typeof params.leave !== 'boolean')
      throw new CCTParamsInvalidError(this.name, 'leave', 'must be a boolean')
    return {
      ref: parsePoolGroupRef(this.name, params),
      mint: parsePublicKey(this.name, 'tokenAddress', params.tokenAddress),
      leave: params.leave ?? false,
    }
  }

  /**
   * Reads the member, its pool owner and its lanes on every chain of the group; lists the lanes no
   * resync can fix and the steps that remove them.
   * @throws {@link CCTParamsInvalidError} if the token is not a member
   * @throws {@link CCTOperationUnsupportedError} if the program is before b1
   */
  protected async read(
    chain: SolanaChain,
    { ref, mint, leave }: ParsedExitPlan,
  ): Promise<GetPoolGroupUnresyncableExitPlanResult> {
    requireStage(
      await poolGroupProgramStage(chain, ref.program),
      '2i-b1',
      ref.program,
      this.name,
      'the b1 exit plan',
    )
    const { group } = await readPoolGroup(this.name, chain, ref)
    const [member] = await namedMembers(this.name, chain, ref, [mint], 'tokenAddress')
    const [pool] = await readPoolStates(this.name, chain, ref.program, [mint])
    const { unresyncable } = await memberResyncLanes(
      chain,
      ref,
      group.chainSelectors.map(toBigInt),
      [{ mint, policyIds: member!.policyIds }],
    )
    const lanes = unresyncable.map((u) => u.lane)
    const owner = pool!.state.owner.toBase58()
    const policies = member!.policyIds.filter((id): id is number => id !== null)
    const drop: PoolGroupFollowUp = {
      operation: 'setPoolGroupMemberRemoteTokens',
      reason: `the token owner ${owner} signs: it drops the chains of the lanes no resync can fix and closes them (a close the token owner signs is not refused as stale). A close needs each lane paused outbound (setPoolGroupLanePause first) or its remote side confirmed stopped sending (confirmRemoteOutboundStopped, listed here: confirm it only once true), and its inbound messages in flight drained (confirmInFlightDrained)`,
      context: { signer: owner },
      inputs: {
        removeChains: lanes,
        confirmDroppedLanes: lanes,
        closeDroppedLanes: true,
        confirmInFlightDrained: lanes,
        confirmRemoteOutboundStopped: lanes,
      },
    }
    const close: PoolGroupFollowUp = {
      operation: 'closePoolGroupMembers',
      reason: `the token owner leaves; the leave passes every Policy the member is assigned (${policies.length ? policies.join(', ') : 'none'}), as the SDK builds it. Any other driven lane must be closed first (or use removeMultiTokenPoolToken, which orders the pauses, drains, closes and the leave)`,
      context: { signer: owner },
      inputs: { tokenAddresses: [mint.toBase58()] },
    }
    const steps: PoolGroupFollowUp[] = [...(lanes.length ? [drop] : []), ...(leave ? [close] : [])]
    return {
      tokenOwner: owner,
      unresyncable: unresyncable.map((u) => ({ ...u.lane, reason: u.reason })),
      assignedPolicyIds: policies,
      steps,
    }
  }
}
