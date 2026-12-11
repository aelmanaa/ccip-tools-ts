/**
 * The mint-level CCV copy's crank (2i b3a `sync_member_ccvs`, permissionless): copies one SECURITY
 * source (the group's records or one named policy) into each member's `State` section and moves
 * the members' lanes onto it (`LANE_FLAG_CCV_FROM_MINT`), or off it.
 *
 * Rules (note 36 FR.5, FR2.3, FR3.3, R.5):
 * - **Records**: only the records of the member's lane chains (the chains whose lanes move on, and
 *   the chains that already have an entry or went chain-specific); other records change nothing.
 * - **Lanes on**: a lane moves on with its own chain record in the same instruction
 *   (`MintCcvLaneRecordMissing`); over capacity (8 distinct sets) it stays on its lane copy.
 * - **Lanes off** (`lanesOff`): only onto a current lane copy, so the lane's `sync_group_ccvs` /
 *   `sync_policy_ccvs` goes first in the same transaction (`MintCcvLaneCopyStale` otherwise).
 * - **Fenced groups**: the `GroupSync` (read only) after the `Policy`; a record the open session
 *   still owes SECURITY is paged first in the same transaction (`GroupSyncPending` otherwise).
 * - **Batches**: within 64 locks, 1,232 B and the instruction heap (about 27 KB: 1,152 B per
 *   record, 1,856 B per lane, the old section's decode and merge per member): about 18 one-set
 *   members, 2-3 large ones, 1 maximal one; at 256 entries 6 records and lanes. A batch the
 *   program refuses `MintCcvBatchTooLarge` is split. The packer always sets a compute-unit limit
 *   (256-entry calls take about 131k-196k CU at `fe831ec`).
 * - **N3-1 (FR3.3)**: after each schedule, before it activates, every eligible lane that is off
 *   (taken off, or left over capacity) is re-flagged here (passed with its record) or its own lane
 *   copy is synced (the follow-ups name it).
 * - **Rent**: growth is paid by the payer (anyone); a section that shrinks refunds the pool owner's
 *   wallet, passed writable.
 *
 * @packageDocumentation
 */

import { BN } from '@coral-xyz/anchor'
import {
  type AccountMeta,
  type TransactionInstruction,
  PublicKey,
  SystemProgram,
} from '@solana/web3.js'

import type { SolanaChain } from '../../../../solana/index.ts'
import { deriveTokenPoolChainConfigV2Pda } from '../../../../solana/token-pool.ts'
import { getMultipleAccountsInfoPaged } from '../../../../solana/utils.ts'
import { CCTParamsInvalidError } from '../../../errors.ts'
import type { MultiTokenPoolLaneFinding } from '../../../multi-token-pool.ts'
import type { SolanaGenerateParams } from '../../operation.ts'
import { deriveTokenPoolConfigPda } from '../../programs/token-pool.ts'
import { parsePublicKey, validateInteger } from '../../validate.ts'
import {
  type PoolGroupLaneExt,
  type PoolGroupMemberAccount,
  decodePoolGroupChainConfigV2,
  decodePoolGroupMember,
  poolGroupPdas,
  poolGroupsCoder,
  poolStateAllowListLen,
  poolStateStdLen,
  readStateGroupTail,
} from '../accounts.ts'
import { POLICY_TYPE_INDEX, sameKeyList, toBigInt } from '../decode.ts'
import type { PoolGroupEvent } from '../events.ts'
import { groupSyncMeta, groupSyncOpenSlot, groupSyncSecurityWritePending } from '../fence.ts'
import { ccvSyncFollowUp, lanesByChain } from '../follow-ups.ts'
import { isUnread } from '../lane.ts'
import {
  type MintCcvSchedule,
  type MintCcvSection,
  MAX_MINT_CCV_SETS,
  MAX_MINT_CCV_SLOTS,
  isMintCcvFailure,
  laneOnMintCopy,
  laneSecuritySource,
  readMintCcvSection,
  scheduleInKeySpelling,
} from '../mint-ccv.ts'
import { createPoolGroupProgram, requireStage } from '../program.ts'
import { poolState } from '../remote-lane.ts'
import type { PoolGroupLaneKey } from '../types.ts'
import {
  type PoolGroupWritePlan,
  type StagedPoolGroupWrite,
  PoolGroupWriteOperation,
} from '../write-operation.ts'
import type {
  PoolGroupFollowUp,
  PoolGroupGuardOptions,
  SyncPoolGroupMemberCCVsParams,
  SyncPoolGroupMemberCCVsResult,
} from '../write-types.ts'
import {
  type ParsedPoolGroupRef,
  decodeOwned,
  listPoolGroupMembers,
  readPoolGroup,
} from './common.ts'
import { pageRecordInstruction, readFenceOf } from './group-sync.ts'
import { laneCopySyncMetas, policyIdsOf, syncLaneCcvsInstruction } from './lane-copy-sync.ts'
import { ccvScheduleAt, ccvSchedulesEqual } from './member-policies.ts'
import { readPolicy, requireCarried } from './policies.ts'
import type {} from './security.ts'
import {
  type ParsedGroupWrite,
  type PoolGroupBuild,
  bigField,
  buildOf,
  decodeOne,
  eventAccounts,
  field,
  fittedItems,
  laneKeyOf,
  parseGroupWrite,
  parseLaneKeys,
  proposalBase,
} from './write-common.ts'

const meta = (pubkey: PublicKey, isWritable: boolean): AccountMeta => ({
  pubkey,
  isSigner: false,
  isWritable,
})

// ─── heap and locks (`bmg/mint_ccvs.rs` at 7915cf6; the 2i-f charges at bc2e9c3)

/** Heap free at the handler's start (FR2 measure: 27,008 B, minus ~330 B before the decodes). */
const HEAP_FREE = 26_678
/**
 * Fix round 3 (fork F-1): what the 2i-e MaxSection measure found before the merge check that the
 * model above did not: 24,392 B free with no record at a 256-chain fenced group, where the model
 * gave 25,014 (`46-implementation-2i-e.md` §5). Charged on every group.
 */
const HEAP_MEASURED_SLACK = 622
/** `RECORD_HEAP`: the check's bound per record; a small record's decode takes ~1,052 B. */
const RECORD_HEAP = 1_152
const RECORD_USED = 1_052
/**
 * Fix round 3 (fork F-1): a record's decode grows with its CCV keys: a maximal one (8 + 8 in force,
 * 8 + 8 pending) took 1,274 B in the MaxSection measure (19,296 B left with 4 of them, 24,392 with
 * none), about 250 B plus 32 B a key. The 1,052 B above was measured on small records.
 */
const RECORD_USED_PER_KEY = 32
const RECORD_USED_FIXED = 250
/** A maximal record's decode: what a record of unknown size is charged. */
export const MEMBER_CCV_RECORD_USED_MAX = RECORD_USED_FIXED + RECORD_USED_PER_KEY * 32

/**
 * The heap a record's decode takes, from its CCV lists (in force and pending): at least the
 * 1,052 B measured on small records. @internal
 */
export const memberCcvRecordHeap = (schedule: {
  outbound: readonly unknown[]
  inbound: readonly unknown[]
  upcoming: { outbound: readonly unknown[]; inbound: readonly unknown[] } | null
}): number =>
  Math.max(
    RECORD_USED,
    RECORD_USED_FIXED +
      RECORD_USED_PER_KEY *
        (schedule.outbound.length +
          schedule.inbound.length +
          (schedule.upcoming
            ? schedule.upcoming.outbound.length + schedule.upcoming.inbound.length
            : 0)),
  )
/**
 * `LANE_HEAP`: the check's bound per lane. Fix round 4 (recheck 3 H-5): a lane is charged the bound
 * (1,856 B), not the 2i-b3a decode measure (1,790 B): no 2i-e lane with a maximal pending lane copy
 * was measured.
 */
const LANE_HEAP = 1_856
const LANE_USED = LANE_HEAP
/** `MEMBER_HEAP`. */
const MEMBER_HEAP = 1_024
/** `HEAP_RESERVE`: kept free after the record and lane checks. */
const HEAP_RESERVE = 3_072
/**
 * Named heap charges the program adds to its first `require_heap` (a program fix round may add
 * more: keep each one here, under its program name).
 *
 * `DEFERRED_REFUND_HEAP` (2i-f, `base_token_pool::helpers:233` at bc2e9c3; note
 * `52-implementation-2i-f.md`, fix round 1: 24 B since the close flag moved into the amount's top
 * bit, 32 B at 60c84d3): `sync_member_ccvs` reserves 24 B per member request in its first
 * check (`RECORD_HEAP · records + DEFERRED_REFUND_HEAP · members + HEAP_RESERVE`,
 * `bmg/mint_ccvs.rs:138-140`), then allocates `DeferredRefunds::with_capacity(members)` (`:146`),
 * one 24-B entry per member, after the records' decode.
 * @internal
 */
export const DEFERRED_REFUND_HEAP = 24
/** `MERGE_ENTRY_HEAP` (7 + 16), `MERGE_SET_HEAP`, `MERGE_LANE_HEAP` (follow-up N-R1). */
const MERGE_ENTRY_HEAP = 23
const MERGE_SET_HEAP = 128
const MERGE_LANE_HEAP = 16
/** What the old section's decode measured: ~7 B per entry and ~80 B per set over its body. */
const DECODE_ENTRY_USED = 7
const DECODE_SET_USED = 80
/**
 * Fix round 3: the fixed part the decode and merge spend, measured at the 2i-e MaxSection (+45 B
 * decode, +120 B merge, `46-implementation-2i-e.md` §5), with 91 B of margin; the model charged
 * `MEMBER_HEAP` (1,024 B) here, which held back a maximal record at 8-9 sets.
 */
const MERGE_FIXED_USED = 256
/** `CHANGED_HEAP`, `LANE_LISTS_HEAP`, `CHANGED_RESERVE`: the changed list and the event. */
const CHANGED_HEAP = 16
const LANE_LISTS_HEAP = 32
const CHANGED_RESERVE = 1_024

/**
 * Fix round 4 (recheck 3 H-1): what a member leaves on the bump heap after its changed-list check,
 * before the next member's merge check, from the allocations of `sync_member` and the handler
 * (`bmg/mint_ccvs.rs` at 19508f7):
 * - the section header `Vec::with_capacity(46)` (:429), aligned: {@link TAIL_HEADER};
 * - the resize CPI when the section grows (`resize_program_account`, `btp/helpers.rs:169`:
 *   `system_program::transfer` builds an `Instruction` with 2 `AccountMeta` and 12 B of data and
 *   the 2 `AccountInfo`s it passes): {@link TAIL_RESIZE};
 * - the event: `EventRun::reserve` (`groups/mod.rs:63`) allocates a buffer of the event's length
 *   when it outgrows the 256 B of the first, and `emit`'s `invoke_signed` copies the instruction
 *   (one meta, {@link TAIL_EMIT_META}, and the data, the event's length);
 * - the next member's `StateSections::parse` (`btp/groups.rs:2994`): a `Vec::new()` pushed once,
 *   capacity 4 × the 72-B `StateSection` (`groups.rs:2972`: marker 8, group 32, index 4, `at` 8,
 *   body slice 16, aligned) ({@link TAIL_NEXT_PARSE}; recheck 4 R4-1).
 * Checked against the MaxSection measure: the refresh member leaves 256 B over the model's
 * changed lists (header 64 + the copy's meta 64 + a 136 B event = 264, no resize), slice A 370 B
 * (+ the resize 192 = 456). The measure holds member 1's own pre-merge allocations in its 24,392 B baseline; the
 * next member's are the parse above, and its lanes' (charged per lane).
 */
const TAIL_HEADER = 64
const TAIL_RESIZE = 192
const TAIL_EMIT_META = 64
const TAIL_NEXT_PARSE = 288
/**
 * `MintCcvsSynced`'s fixed bytes as emitted (`synced_event_len`, `mint_ccvs.rs:167-180`): tag and
 * discriminator 16, group and mint 64, the policy option 33 (with a named source), five list
 * prefixes 20, `set_count` 1, `chain_entries` 2; then 8 B per listed chain.
 */
const EVENT_FIXED = 16 + 64 + 33 + 20 + 1 + 2
/** The event buffer the handler starts with (`EventRun::new`, `Vec::with_capacity(256)`). */
const EVENT_BUFFER = 256
/**
 * Recheck 4 R4-1: the instruction's params decode (`SyncMemberCcvsParams.members`, a
 * `Vec<MemberCcvSync>`, `bmg/mint_ccvs.rs:54-62`) holds one 40-B request per member (`lane_count`
 * u8, `lanes_off` u64, the `evict_chains` vector, aligned) and 8 B per evicted chain; the measured
 * baseline holds one member with no eviction.
 */
const MEMBER_REQUEST_HEAP = 40
/**
 * Recheck 4 R4-3: kept free per member after the first, for what no measure of a second member
 * confirms (the tail is a trace, its items rounded).
 */
const MEMBER_HEAP_MARGIN = 128

/**
 * Fix round 4 (recheck 3 H-2): a named source's heap on top of the group's: `load_policy_source`
 * (`bmg/mint_ccvs.rs:185-208` at 19508f7) deserializes the whole `Policy` (`state.rs:1423`: its
 * `chain_selectors`, 8 B a chain, and every vector of its `default_policy` sections, bounded by
 * their encoded bytes) and `CcvCopy::of` copies the default's SECURITY lists (32 B a key). Each
 * vector allocation is charged 8 B of alignment ({@link POLICY_VEC_SLACK}). @internal
 */
export function memberCcvPolicyHeap(
  policy: Pick<
    Awaited<ReturnType<typeof readPolicy>>['policy'],
    'chainSelectors' | 'defaultPolicy'
  >,
): number {
  const sections = poolGroupsCoder.types.encode('PolicySections', policy.defaultPolicy).length
  const schedule = ccvScheduleAt(policy.defaultPolicy.security, 0n)
  // recheck 4 R4-4: a remote pool decodes to 32 B in its vector plus its address bytes, encoded as
  // 4 + length + 1: 27 B more than its encoding, each
  const pools = policy.defaultPolicy.connection.remotePools.length
  return (
    8 * policy.chainSelectors.length +
    sections +
    27 * pools +
    32 *
      (schedule.outbound.length +
        schedule.inbound.length +
        (schedule.upcoming
          ? schedule.upcoming.outbound.length + schedule.upcoming.inbound.length
          : 0)) +
    POLICY_VEC_SLACK
  )
}
/** Alignment of the `Policy` decode's vectors (about 20 of them, 8 B each, rounded up). */
const POLICY_VEC_SLACK = 256

/**
 * Fix round 4 (recheck 3 H-1): the bytes a member leaves after its changed-list check (see
 * {@link TAIL_HEADER}): header, resize CPI, the event's copy, a grown event buffer, the next
 * member's section parse. @internal
 */
export function memberCcvTail(m: {
  changed: number
  laneEntries: number
  dropped: number
}): number {
  // the event lists: changed, lanes on, lanes off, over capacity (≤ lanes), dropped
  const event = EVENT_FIXED + 8 * (m.changed + 3 * m.laneEntries + m.dropped)
  return (
    TAIL_HEADER +
    TAIL_RESIZE +
    TAIL_EMIT_META +
    event +
    (event > EVENT_BUFFER ? event : 0) +
    TAIL_NEXT_PARSE
  )
}

/**
 * The heap checks the program makes for one member after its lanes (`sync_member_ccvs` at
 * `fe831ec`, follow-up N-R1), in order, each with what it then spends:
 * 1. `merge_heap`: the old section's body + 23 B per old entry + 128 B per old set + 16 B per lane
 *    entry (lanes and evicted chains) + `MEMBER_HEAP`, with no reserve; the decode then takes the
 *    body + ~7 B per entry + ~80 B per set, the merge 16 B per entry it places;
 * 2. the changed list and the event: 16 B per changed chain + 32 B per lane entry + 1 KB. A chain
 *    changes only when it is passed (a lane or an eviction) or, when the default moves, when its
 *    entry may collapse into it (`walk_changed` compares each entry's new set with its folded old
 *    one): the lane entries, plus every old entry when `defaultMoves` (recheck R-M2).
 * The old section is the one of this group and membership whatever its source: the program sizes
 * it before it drops another source's (`mint_ccvs.rs:357-371`, recheck R-n1); its entries then
 * carry over to nothing, so `defaultMoves` (all overwritten) covers them.
 * The one function to swap when the program's checks move.
 * @internal
 */
export function memberSectionHeap(m: {
  lanes: number
  evict?: number
  bodyLength: number
  entries: number
  sets: number
  defaultMoves?: boolean
  /**
   * Old entries another member's record in the same call refreshes (review R4: `merge_section`
   * applies every record passed to every member, and `walk_changed` counts the entry).
   */
  foreignHits?: number
  /**
   * 2i-e (S-10): entries the slice may drop (R2). Stage 2 counts 16 B per drop on top of the
   * changed chains (`bmg/mint_ccvs.rs:405-415` at 19508f7, review A F-5: deliberately conservative).
   */
  dropped?: number
  /**
   * Fix round 4 (recheck 3 H-1): the records of the whole instruction. When the merge takes the
   * slow path, its `dropped` vector is sized by them (`Vec::with_capacity(passed.len())`,
   * `btp/mint_ccv.rs:723`): 8 B each, charged always (recheck 4 R4-2).
   */
  instructionRecords?: number
}): { need: number; used: number }[] {
  const laneEntries = m.lanes + (m.evict ?? 0)
  const changed =
    laneEntries + (m.defaultMoves ? m.entries : (m.foreignHits ?? 0)) + (m.dropped ?? 0)
  const merge =
    m.bodyLength +
    MERGE_ENTRY_HEAP * m.entries +
    MERGE_SET_HEAP * m.sets +
    MERGE_LANE_HEAP * laneEntries +
    MEMBER_HEAP
  const lists = CHANGED_HEAP * changed + LANE_LISTS_HEAP * laneEntries
  // recheck 4 R4-2: another member's records in the same call can send this member's merge to the
  // slow path at any set count: its `dropped` vector is always charged
  const slow = 8 * (m.instructionRecords ?? 0)
  // recheck 3 H-5: the fast path's `over` (`Vec::new()`, pushed) doubles and leaks
  const over = m.lanes ? 32 + 16 * m.lanes : 0
  return [
    {
      need: merge,
      used:
        m.bodyLength +
        DECODE_ENTRY_USED * m.entries +
        DECODE_SET_USED * m.sets +
        MERGE_LANE_HEAP * (m.entries + laneEntries) +
        MERGE_FIXED_USED +
        slow +
        over,
    },
    { need: lists + CHANGED_RESERVE, used: lists },
    // recheck 3 H-1: what the member leaves before the next one (no check of its own)
    { need: 0, used: memberCcvTail({ changed, laneEntries, dropped: m.dropped ?? 0 }) },
  ]
}

/**
 * The most chains of one member slice (a 256-entry page at 2 sets measured 6 records and 6 lanes:
 * R.4); {@link memberSlices} sizes each slice with the heap model below that.
 */
export const MEMBER_CCV_SLICE = 6
/** Fixed account locks: group, payer, system, event authority, program, compute budget. */
const FIXED_LOCKS = 6

/**
 * Review R3-1/R3-4: the compute a later member slice needs beyond its simulation, in CU, by the
 * program's loops over what grows between the simulation (on the stored section) and the landing
 * (on the section its earlier slices grew), `sync_member_ccvs` at `8047eab`:
 * - {@link MEMBER_CCV_CU_PER_SET_COMPARE}: one `same_schedule` call. `walk_changed`
 *   (`base-token-pool/src/mint_ccv.rs`) documents ~1.5k CU for a maximal schedule (8 + 8 keys in
 *   force, 8 + 8 pending); a smaller one costs less, so 1.5k bounds every pair.
 * - {@link MEMBER_CCV_CU_PER_BYTE}: each body byte passes three linear loops, the in-place
 *   `MintCcvSectionView::parse` and `MintCcvSection::decode` of the old body and
 *   `SectionRef::serialize` of the new one. The comparison figure gives ~1.4 CU per byte
 *   (1.5k over a maximal set's 1,065-byte `copy_len`); 2 CU per byte per loop.
 * - {@link MEMBER_CCV_CU_PER_ENTRY}: per old entry `merge_section` scans `evict`, `lanes_on` and
 *   the passed records (`.contains`, `.any`, `.find`; together at most the 64 accounts an
 *   instruction locks, ~5 CU an iteration) and binary-searches the builder (`require_new`, twice);
 *   per old and new entry both `walk_changed` walks step and Borsh decodes or encodes it.
 */
export const MEMBER_CCV_CU_PER_SET_COMPARE = 1_500
/** @see {@link MEMBER_CCV_CU_PER_SET_COMPARE} */
export const MEMBER_CCV_CU_PER_BYTE = 6
/** @see {@link MEMBER_CCV_CU_PER_SET_COMPARE} */
export const MEMBER_CCV_CU_PER_ENTRY = 500
/**
 * 2i-e S-10 (review 46-B m-5): the CU a later slice adds when it lands on the slow path while its
 * simulation, on the stored section, took the fast one (`merge_member` runs 9aa10b7's merge first
 * and, on its `MintCcvMapFull`, resets and merges again). Measured at the maximal section (v1, fix
 * round 1): a refresh at 8 sets 175,805 CU, at 9 sets 250,592 (+74.8k); rounded up.
 */
export const MEMBER_CCV_CU_SLOW_PATH = 75_000

/**
 * The `same_schedule` calls of one member's merge, at most (review R3-4): `Builder::place`
 * (`mint_ccv.rs:523-536` at 8047eab) compares a placed set with set 0 and then `position` runs over
 * every set held, set 0 again included, so up to `newSets + 1` calls per placement (review 43 m-4);
 * placements are each old set kept (once, `kept[]`), each old entry whose record is passed and each
 * lane moving on. Then `changed_count` and `changed_entries_sized` each walk the entries and
 * compare every (new set, old set) pair once (`same_sets`).
 * @internal
 */
export function memberMergeCompares(oldSets: number, newSets: number, placements: number): number {
  return memberPlaceCompares(oldSets, newSets, placements) + 2 * newSets * oldSets
}

/**
 * Of {@link memberMergeCompares}, `Builder::place`'s calls: up to `newSets + 1` per placement (set
 * 0, then `position` over every set held), each old set kept once and each placement of the slice.
 * @internal
 */
export const memberPlaceCompares = (oldSets: number, newSets: number, placements: number): number =>
  (oldSets + placements) * (newSets + 1)

/**
 * The CU another member's records add to a later slice's merge (review R3-4): each record of the
 * instruction whose chain has an entry in this member's grown section is placed again
 * (`merge_section` passes every record to every member), up to 10 `same_schedule` calls each (set
 * 0, then `position` over the 9 sets a 2i-e section holds: review 43 m-4, 46-B S-1).
 * @internal
 */
export const foreignPlacementExtra = (hits: number): number =>
  MEMBER_CCV_CU_PER_SET_COMPARE * (MAX_MINT_CCV_SLOTS + 1) * hits

/** One member's part of a sync: its accounts and what it asks. @internal */
export type MemberCcvSyncRequest = {
  mint: PublicKey
  /** The pool owner's wallet (a shrinking section refunds its rent there). */
  owner: PublicKey
  /** Pass the wallet writable: only when the section may shrink (review A n-1); default true. */
  ownerWritable?: boolean
  /** Lanes (`ChainConfigV2`) passed, by chain. */
  lanes: { chain: bigint; off: boolean }[]
  /** Chains whose entry is evicted, each proven by the lane PDA (absent or not on the copy). */
  evict: bigint[]
}

/**
 * The heap a chunk needs (`require_heap` at each step: records, then per member its lanes and
 * {@link memberSectionHeap}'s two checks), walked as the program spends it (a bump allocator: what
 * one member takes stays taken for the next).
 * @param records - The records passed: each one's decode ({@link memberCcvRecordHeap}), or a count
 *   (each charged as a maximal record).
 * @param members - Per member: lanes and evicted chains passed, its old section's body length,
 *   entries and sets (0 for none).
 * @internal
 */
export function memberCcvHeapFits(
  records: number | readonly number[],
  members: readonly Parameters<typeof memberSectionHeap>[0][],
  groupChains = 0,
  sourceHeap = 0,
): boolean {
  return memberCcvHeapSpare(records, members, groupChains, sourceHeap) >= 0
}

/**
 * Review 57 m-3: the least room {@link memberCcvHeapFits}'s checks leave (free bytes less the
 * bytes a check needs, over every `require_heap` the program makes for the chunk), or the first
 * shortfall as a negative number. `memberCcvHeapFits` is `spare >= 0`.
 * @internal
 */
export function memberCcvHeapSpare(
  records: number | readonly number[],
  members: readonly Parameters<typeof memberSectionHeap>[0][],
  groupChains = 0,
  sourceHeap = 0,
): number {
  const used =
    typeof records === 'number'
      ? Array.from({ length: records }, () => MEMBER_CCV_RECORD_USED_MAX)
      : records
  // the `Group` decode holds 8 B per chain selector past the 48 the measure had; a named source
  // decodes its `Policy` on top (recheck 3 H-2, {@link memberCcvPolicyHeap})
  let free = HEAP_FREE - HEAP_MEASURED_SLACK - 8 * Math.max(0, groupChains - 48) - sourceHeap
  // recheck 4 R4-1, R4-3: the params' requests past the first member's, every evicted chain, and a
  // margin per member after the first
  const extra = Math.max(0, members.length - 1)
  free -=
    (MEMBER_REQUEST_HEAP + MEMBER_HEAP_MARGIN) * extra +
    8 * members.reduce((n, m) => n + (m.evict ?? 0), 0)
  // 2i-f: the deferred refunds' reservation and allocation ({@link DEFERRED_REFUND_HEAP})
  const refunds = DEFERRED_REFUND_HEAP * members.length
  let spare = Number.POSITIVE_INFINITY
  // one `require_heap`: the room it leaves, or its shortfall
  const check = (need: number): boolean => {
    spare = Math.min(spare, free - need)
    return need <= free
  }
  if (!check(RECORD_HEAP * used.length + refunds + HEAP_RESERVE)) return spare
  free -= used.reduce((a, b) => a + b, 0) + refunds
  for (const m of members) {
    if (!check(LANE_HEAP * m.lanes + HEAP_RESERVE)) return spare
    free -= LANE_USED * m.lanes
    for (const stage of memberSectionHeap({ ...m, instructionRecords: used.length })) {
      // the tail (need 0) is no check of its own
      if (stage.need > 0 && !check(stage.need)) return spare
      free -= stage.used
    }
  }
  return spare
}

/** Account locks of a sync: fixed, `[Policy]`, `[GroupSync]`, records, per member 3 + lanes + proofs. @internal */
export const memberCcvLocks = (
  named: boolean,
  fenced: boolean,
  records: number,
  members: readonly MemberCcvSyncRequest[],
): number =>
  FIXED_LOCKS +
  (named ? 1 : 0) +
  (fenced ? 1 : 0) +
  records +
  members.reduce((n, m) => n + 3 + m.lanes.length + m.evict.length, 0)

/**
 * `sync_member_ccvs{policy_id, record_count, members}` (b3a, permissionless): `group`, the payer
 * (signer, w: pays growth), the system program, the event CPI; remaining `[Policy]` (a named
 * source), `[GroupSync]` (a fenced group, read only), the records (read only), then per member its
 * `GroupMember`, `State` (w), the pool owner's wallet (w), its lanes (w) and one lane PDA per
 * evicted chain (read only).
 * @internal
 */
export async function syncMemberCcvsInstruction(
  b: PoolGroupBuild,
  group: PublicKey,
  policyId: number | null,
  fenced: boolean,
  records: readonly PublicKey[],
  members: readonly MemberCcvSyncRequest[],
): Promise<TransactionInstruction> {
  requireStage(b.stage, '2i-b3a', b.program, b.operation, 'sync_member_ccvs')
  const lanePda = (mint: PublicKey, chain: bigint) =>
    deriveTokenPoolChainConfigV2Pda(b.program, chain, mint)
  return createPoolGroupProgram(b.chain, b.program, b.payer)
    .methods.syncMemberCcvs({
      policyId,
      recordCount: records.length,
      members: members.map((m) => ({
        laneCount: m.lanes.length,
        lanesOff: new BN(
          m.lanes.reduce((bits, l, i) => (l.off ? bits | (1n << BigInt(i)) : bits), 0n).toString(),
        ),
        evictChains: m.evict.map((c) => new BN(c.toString())),
      })),
    })
    .accountsStrict({
      group,
      payer: b.payer,
      systemProgram: SystemProgram.programId,
      ...eventAccounts(b.program),
    })
    .remainingAccounts([
      ...(policyId === null ? [] : [meta(poolGroupPdas.policy(b.program, group, policyId), false)]),
      ...(fenced ? [groupSyncMeta(b.program, group, false)] : []),
      ...records.map((r) => meta(r, false)),
      ...members.flatMap((m) => [
        meta(poolGroupPdas.groupMember(b.program, m.mint), false),
        meta(deriveTokenPoolConfigPda(b.program, m.mint), true),
        meta(m.owner, m.ownerWritable ?? true),
        ...m.lanes.map((l) => meta(lanePda(m.mint, l.chain), true)),
        ...m.evict.map((c) => meta(lanePda(m.mint, c), false)),
      ]),
    ])
    .instruction()
}

/** The `GroupMember`s of `mints` in `group`, by PDA. */
async function readMembers(
  operation: string,
  chain: SolanaChain,
  program: PublicKey,
  group: PublicKey,
  mints: readonly PublicKey[],
): Promise<PoolGroupMemberAccount[]> {
  const addresses = mints.map((m) => poolGroupPdas.groupMember(program, m))
  const infos = await getMultipleAccountsInfoPaged(chain.connection, addresses)
  return mints.map((mint, i) => {
    const info = infos[i]
    const member =
      info?.owner.equals(program) && decodePoolGroupMember(info.data, addresses[i]!.toBase58())
    if (!member || member.poolGroupAddress !== group.toBase58())
      throw new CCTParamsInvalidError(
        operation,
        'tokenAddresses',
        `${mint.toBase58()} is not a member of the pool group`,
      )
    return member
  })
}

/** A section schedule as `ccvScheduleAt` reports one (lists in force at `now`, the set to come). */
function mintScheduleAt(s: MintCcvSchedule, now: bigint): ReturnType<typeof ccvScheduleAt> {
  const active = s.pending && now >= s.pending.activatesAt
  const inForce = active && s.pending ? s.pending : s.current
  return {
    outbound: [...inForce.outbound],
    inbound: [...inForce.inbound],
    upcoming:
      s.pending && !active
        ? {
            outbound: [...s.pending.outbound],
            inbound: [...s.pending.inbound],
            activatesAt: s.pending.activatesAt,
          }
        : null,
  }
}

/** Whether the stored default set (folded at `now`) differs from the source's default. */
const defaultMoved = (
  section: MintCcvSection,
  defaultNow: ReturnType<typeof ccvScheduleAt>,
  now: bigint,
): boolean =>
  // review R6: the mint copy's lists in the source's key spelling
  !ccvSchedulesEqual(
    mintScheduleAt(scheduleInKeySpelling(section.sets[section.defaultSet]!), now),
    defaultNow,
  )

/** The CCV set a chain's record adds to a member's section (its schedule key and encoded size). @internal */
export type MemberSliceSet = { key: string; bytes: number }

/** The encoded size of a `CcvCopy` with `schedule`'s lists (current, and pending when upcoming). @internal */
export const ccvSetBytes = (schedule: {
  outbound: readonly unknown[]
  inbound: readonly unknown[]
  upcoming: { outbound: readonly unknown[]; inbound: readonly unknown[] } | null
}): number =>
  4 +
  32 * schedule.outbound.length +
  4 +
  32 * schedule.inbound.length +
  8 +
  1 +
  (schedule.upcoming
    ? 4 + 32 * schedule.upcoming.outbound.length + 4 + 32 * schedule.upcoming.inbound.length + 16
    : 0)

/** The encoded size of a stored `CcvCopy` (`copy_len`: its pending set counted until refolded). */
const storedSetBytes = (set: MintCcvSchedule): number =>
  ccvSetBytes({
    outbound: set.current.outbound,
    inbound: set.current.inbound,
    upcoming: set.pending,
  })

/** A CCV schedule's identity, for comparing a record's set with a stored one. */
const scheduleKey = (schedule: ReturnType<typeof ccvScheduleAt>): string =>
  JSON.stringify(schedule, (_, v: unknown) => (typeof v === 'bigint' ? v.toString() : v))

/** A section entry (`MintCcvChainEntry`: selector u64, set u8). */
const ENTRY_BYTES = 9
/**
 * A section body's fixed bytes (`SectionRef::encoded_len`): version u8, source, the sets' u32
 * length, `default_set` u8, the entries' u32 length.
 */
const SECTION_FIXED_BYTES = 1 + 32 + 4 + 1 + 4

/**
 * A member's work in slices (recheck R-M2): each the longest run, at most
 * {@link MEMBER_CCV_SLICE} chains, that {@link memberCcvHeapFits} admits for the member alone, and
 * at least one chain (a lone chain the model refuses is still tried: the simulation decides).
 *
 * Review R3: slice k lands after slices 0..k-1 grew the section, and the program sizes its merge on
 * the section stored then; each slice is sized, and returned, with that projected shape: the
 * stored one plus the entries and sets the earlier slices add (`grows`: a new chain entry, and the
 * set its record adds when no stored or earlier set has that schedule), the set count capped at
 * {@link MAX_MINT_CCV_SLOTS} but every new set's bytes added (review R3-2: the program swaps sets).
 * Without `grows` the shape stays the stored one. Review 43 m-5: a later slice of more than one
 * chain also carries `shorter`, its chains as one-chain slices landing in turn from the same shape
 * (tried when the slice alone is too heavy: most of its extra does not shrink with it).
 *
 * Review G2-2: once slice 0 lands the stored body is the program's `encoded_len` of the merged
 * section (`mint_ccv.rs` `SectionRef::encoded_len`: 42 fixed bytes, every set's `copy_len`, 9 B
 * per entry) and `set_count` counts the default (always set 0, `Builder::new`):
 * - `grows.default.fresh` (no section of this source, or another source's that is overwritten):
 *   the shape after slice 0 starts from the 42 bytes and the default set alone;
 * - `grows.default.replaces` (the default moved): the stored default's bytes become the new one's;
 * - `grows.refreshed`: the sets records refreshing stored entries add (`merge_section` applies
 *   every record of the call to every member, so another member's record may add them in any
 *   instruction holding this member's slice): counted from slice 1 on.
 * @internal
 */
export function memberSlices<
  W extends {
    record: boolean
    lane?: { off: boolean }
    evict?: boolean
    /** 2i-e: the slice may drop this chain's entry (R2; heap S-10). */
    drop?: boolean
    /** Fix round 3: its record's decode ({@link memberCcvRecordHeap}); a maximal one when absent. */
    recordHeap?: number
    /**
     * 2i-e S-4: the crank's unit (one stored set's class, one new set): a slice never mixes two
     * of them, so each opens at most one set.
     */
    sliceKey?: string
  },
>(
  work: readonly W[],
  shape: SectionShape,
  groupChains: number,
  grows?: MemberSliceGrowth<W>,
  /** Fix round 4 (recheck 3 H-2): a named source's `Policy` decode ({@link memberCcvPolicyHeap}). */
  sourceHeap = 0,
): {
  part: W[]
  shape: SectionShape
  computeExtra?: number
  shorter?: { part: W[]; shape: SectionShape; computeExtra?: number }[]
}[] {
  let projected = { ...shape }
  const storedSizes = () => new Map((grows?.storedSets ?? []).map((x) => [x.key, x.bytes]))
  let setSizes: ReadonlyMap<string, number> = storedSizes()
  const fits = (part: readonly W[]) =>
    memberCcvHeapFits(
      part.filter((w) => w.record).map((w) => w.recordHeap ?? MEMBER_CCV_RECORD_USED_MAX),
      [
        {
          ...projected,
          lanes: part.filter((w) => w.lane).length,
          evict: part.filter((w) => w.evict).length,
          dropped: part.filter((w) => w.drop).length,
        },
      ],
      groupChains,
      sourceHeap,
    )
  type Out = { part: W[]; shape: SectionShape; computeExtra?: number }
  const out: (Out & { shorter?: Out[] })[] = []
  // one slice landing on `from` (sets seen `sizes`): its entry and the state it leaves
  const sliceAt = (
    part: W[],
    from: SectionShape,
    sizes: ReadonlyMap<string, number>,
    first: boolean,
  ): { slice: Out; next: ReturnType<typeof grownShape> } => {
    const g = grows!
    const next = grownShape(from, sizes, part, g, first, true)
    // review G2-1, R3-1/R3-4: a later slice is simulated alone on the stored section, before its
    // earlier slices land; the landing reads the projected old body and writes the new one. What
    // grows is added to the simulated CU (never a multiple of it: the fixed part does not grow):
    // the bytes and entries over the simulated ones, and every set comparison of the landing
    let computeExtra: number | undefined
    if (!first) {
      const alone = grownShape(shape, storedSizes(), part, g, true, false).shape
      const over = (k: 'bodyLength' | 'entries') =>
        Math.max(0, from[k] + next.shape[k] - (shape[k] + alone[k]))
      // placements: the slice's own chains (another member's records hitting its entries are
      // counted per instruction, `foreignPlacementExtra`)
      // 2i-e S-10 (review 46-B m-5): a landing at 9 sets, or one whose new set does not fit 8,
      // takes the slow path its simulation on the stored section may not have taken
      const slow = from.sets >= MAX_MINT_CCV_SLOTS || next.shape.sets > MAX_MINT_CCV_SETS
      computeExtra =
        MEMBER_CCV_CU_PER_BYTE * over('bodyLength') +
        MEMBER_CCV_CU_PER_ENTRY * over('entries') +
        MEMBER_CCV_CU_PER_SET_COMPARE *
          memberMergeCompares(from.sets, next.shape.sets, part.length) +
        (slow ? MEMBER_CCV_CU_SLOW_PATH : 0)
    }
    return {
      slice: { part, shape: from, ...(computeExtra !== undefined && { computeExtra }) },
      next,
    }
  }
  // review 48 m-6: only slice 0 lands on a moved default (it writes the new one); every later slice
  // finds the default in place, so its heap is not charged the default's collapse
  // (recheck r1-n2: the packer still simulates a later slice on the stored section, where the default
  // still moves, so a chunk the program refuses there by name, MintCcvBatchTooLarge, is split as
  // before; running slice 0 first in that simulation would fold its compute into every later
  // slice's limit. The model's gain shows where the stored-state collapse fits; the landing, which
  // reads the default in place, is never heavier than modelled)
  const settledDefault = () => {
    if (projected.defaultMoves) projected = { ...projected, defaultMoves: false }
  }
  const close = (part: W[]) => {
    if (!grows) {
      out.push({ part, shape: projected })
      settledDefault()
      return
    }
    const first = !out.length
    const { slice, next } = sliceAt(part, projected, setSizes, first)
    // review 43 m-5: a later slice the packer finds too heavy alone (its extra barely shrinks with
    // it) is tried again as one-chain slices, each landing after the one before
    let shorter: Out[] | undefined
    if (!first && part.length > 1) {
      shorter = []
      let from = { shape: projected, sizes: setSizes }
      for (const w of part) {
        const one = sliceAt([w], from.shape, from.sizes, false)
        shorter.push(one.slice)
        from = one.next
      }
    }
    out.push({ ...slice, ...(shorter && { shorter }) })
    projected = next.shape
    settledDefault()
    setSizes = next.sizes
  }
  let part: W[] = []
  // 2i-e S-4: one class (or one new set) per slice
  const otherUnit = (w: W) =>
    w.sliceKey !== undefined &&
    part.some((p) => p.sliceKey !== undefined && p.sliceKey !== w.sliceKey)
  for (const w of work) {
    if (part.length && (part.length >= MEMBER_CCV_SLICE || otherUnit(w) || !fits([...part, w]))) {
      close(part)
      part = []
    }
    part.push(w)
  }
  // a member with nothing to pass still gets its section refreshed (one empty slice)
  close(part)
  return out
}

/** A section's shape as the heap checks read it. @internal */
export type SectionShape = Omit<Parameters<typeof memberSectionHeap>[0], 'lanes' | 'evict'>

/** What a member's slices add to its section ({@link memberSlices}). @internal */
export type MemberSliceGrowth<W> = {
  of: (w: W) => { entry: boolean; set?: MemberSliceSet }
  /** The stored section's sets, each with its `copy_len`. */
  storedSets: readonly MemberSliceSet[]
  default?: { set: MemberSliceSet; fresh?: boolean; replaces?: MemberSliceSet }
  refreshed?: readonly MemberSliceSet[]
}

/**
 * The section after a slice lands on `from` (the sets seen so far in `sizes`, each with its
 * `copy_len`): with `first`, what slice 0 writes besides its chains (review G2-2: the default, and
 * with `refreshed` the sets other members' records add), then the slice's entries and new sets, at
 * most {@link MAX_MINT_CCV_SLOTS} (2i-e S-1: the slow path's transient ninth set).
 */
function grownShape<W>(
  from: SectionShape,
  sizes: ReadonlyMap<string, number>,
  part: readonly W[],
  grows: MemberSliceGrowth<W>,
  first: boolean,
  refreshed: boolean,
): { shape: SectionShape; sizes: ReadonlyMap<string, number> } {
  let next = { ...from }
  const seen = new Map(sizes)
  // review R3-2: at the cap the program swaps sets (`merge_section` carries only the sets an entry
  // still uses, then places the record's), so a new set's bytes still count; review 43 m-5: the
  // body holds at most 9 of the sets seen (stored, records', default; 2i-e S-1), so their bytes
  // are bounded by the 9 largest of that union as well as by the running sum
  const addSet = (set: MemberSliceSet) => {
    if (seen.has(set.key)) return
    seen.set(set.key, set.bytes)
    next.sets = Math.min(MAX_MINT_CCV_SLOTS, next.sets + 1)
    next.bodyLength += set.bytes
  }
  if (first) {
    const d = grows.default
    if (d?.fresh) {
      next = { bodyLength: SECTION_FIXED_BYTES + d.set.bytes, entries: 0, sets: 1 }
      seen.clear()
      seen.set(d.set.key, d.set.bytes)
    } else if (d?.replaces) {
      next.bodyLength += d.set.bytes - d.replaces.bytes
      seen.delete(d.replaces.key)
      seen.set(d.set.key, d.set.bytes)
    }
    if (refreshed) for (const set of grows.refreshed ?? []) addSet(set)
  }
  for (const w of part) {
    const g = grows.of(w)
    if (g.entry) {
      next.entries += 1
      next.bodyLength += ENTRY_BYTES
    }
    if (g.set) addSet(g.set)
  }
  const largest = [...seen.values()]
    .sort((a, b) => b - a)
    .slice(0, MAX_MINT_CCV_SLOTS)
    .reduce((a, b) => a + b, 0)
  next.bodyLength = Math.min(
    next.bodyLength,
    SECTION_FIXED_BYTES + ENTRY_BYTES * next.entries + largest,
  )
  return { shape: next, sizes: seen }
}

/**
 * Whether a member's section may shrink whatever chains a slice passes (recheck R-M1), so the pool
 * owner's wallet must be writable (`new_len >= data_len || owner.is_writable`, else
 * `InvalidInputs`). The program rebuilds the section from the old one folded at `now`
 * (`OldSection::of` → `CcvCopy::folded`), so it shrinks when:
 * - the old section is another source's, group's or membership's, or unreadable (`foreign`): it is
 *   overwritten;
 * - any stored set's pending set has activated (`now >= activates_at`): it is re-encoded without
 *   it, kept entries and chains a `remoteChainSelectors` filter leaves out included;
 * - the default set moves away from the stored one;
 * - 2i-e S-7: the plan passes a record against which a stored entry is stale and no later
 *   activation heals it (`drops`): the sync may drop it (R2), and a drop is refused
 *   `MintCcvOwnerWalletReadOnly` (6217) with the wallet read only, shrink or not.
 * Per chain, a refresh, an eviction or a lane taken off marks its own slice (`shrinks`). Growth
 * alone (new entries, new sets, a first section) never needs the wallet.
 * @internal
 */
export function sectionMayShrink(
  section: MintCcvSection | null,
  foreign: boolean,
  defaultNow: ReturnType<typeof ccvScheduleAt>,
  now: bigint,
  drops = false,
): boolean {
  if (foreign || drops) return true
  if (!section) return false
  if (section.sets.some((set) => !!set.pending && now >= set.pending.activatesAt)) return true
  return defaultMoved(section, defaultNow, now)
}

// ─── 2i-e: the crank's classes (design 46 §5.2, review 46-B R1.8 S-4) ────────────────────────

/** A CCV schedule as the planner compares it (lists in force at `now`, the set to come). */
type CcvSchedule = ReturnType<typeof ccvScheduleAt>

/**
 * `stale` (`btp/mint_ccv.rs:268-270` at 19508f7): an entry's set gives other lists in force than its
 * record, outbound or inbound (both folded at the sync's clock), so its lane already fails.
 * @internal
 */
export const ccvEntryStale = (set: CcvSchedule, record: CcvSchedule): boolean =>
  !sameKeyList(set.outbound, record.outbound) || !sameKeyList(set.inbound, record.inbound)

/**
 * `works_later` (rule H, `btp/mint_ccv.rs:278-291` at 19508f7): at the activation of the set's
 * pending set or the record's (both still to come), the two give the same lists in force. A stale
 * entry that works later is never dropped and keeps its set (it heals by itself). Only pending sets
 * visible now count: a change posted later is not foreseen.
 * @internal
 */
export function ccvEntryWorksLater(set: CcvSchedule, record: CcvSchedule): boolean {
  const listsAt = (x: CcvSchedule, at: bigint) =>
    x.upcoming && at >= x.upcoming.activatesAt ? x.upcoming : x
  return [set.upcoming, record.upcoming].some((pending) => {
    if (!pending) return false
    const a = listsAt(set, pending.activatesAt)
    const b = listsAt(record, pending.activatesAt)
    return sameKeyList(a.outbound, b.outbound) && sameKeyList(a.inbound, b.inbound)
  })
}

/**
 * The crank's steps, in order (S-4; design 46 §5.2):
 * - `evict`: orphans proved by their lane PDA, lanes taken off (asked, spilled, or whose source
 *   moved);
 * - `free`: entries whose record's schedule is the default or a stored set (records only);
 * - `stale`: stale entries that may take a set now: at delay 0 (nothing pending on the member,
 *   R1'), or while fewer than 8 sets are stored, or once the ninth is open (they drop);
 * - `class`: still-working entries whose target is absent, one stored set at a time (doomed sets,
 *   whose every entry moves, first; then partly-changed ones);
 * - `remaining`: the stale entries left (heal-later ones, rule H, move only when their target fits
 *   under 8; never-heals ones drop when nothing fits);
 * - `new`: lanes passed onto the copy without an entry (N: re-flags, the default class, re-adds
 *   after a drop), one new set per slice, last.
 * @internal
 */
export const MEMBER_CCV_STEPS = ['evict', 'free', 'stale', 'class', 'remaining', 'new'] as const
/** One of {@link MEMBER_CCV_STEPS}. @internal */
export type MemberCcvStep = (typeof MEMBER_CCV_STEPS)[number]

/** A stored entry whose record the plan passes alone (records-only, S-5), classified. @internal */
export type MemberCcvUpdate = {
  chain: bigint
  /** Its stored set (index in the section). */
  set: number
  step: Extract<MemberCcvStep, 'free' | 'stale' | 'class' | 'remaining'>
  /** Its record's schedule (`scheduleKey`). */
  target: string
  stale: boolean
  /** Stale, and works again at a later activation (rule H): never dropped, never re-added. */
  healLater: boolean
  /** Stale and never heals: a sync may drop it (R2) when nothing fits. */
  mayDrop: boolean
}

/** What {@link classifyMemberCcvUpdates} reads of one member. @internal */
export type MemberCcvClassInput = {
  /** The stored sets, folded at `now` in the program's key spelling (`[]` for no section). */
  sets: readonly CcvSchedule[]
  /** Stored entries: chain → set index. */
  entries: ReadonlyMap<bigint, number>
  /** The source's default as of `now`. */
  defaultNow: CcvSchedule
  /** The source's records as of `now`, by chain. */
  records: ReadonlyMap<bigint, CcvSchedule>
  /** Chains with an entry whose record the plan passes alone. */
  updates: readonly bigint[]
  /** Chains whose lane the plan passes onto the copy (N). */
  lanesOn: readonly bigint[]
  /** Chains whose entry leaves (evicted, or its lane taken off). */
  leaving: ReadonlySet<bigint>
}

/**
 * R1' per member (review A F-2, `btp/mint_ccv.rs:415-431, 457-462` at 19508f7): nothing visibly
 * pending on this member: the default, the stored set of every live entry, and the record of every
 * chain it places (a live entry, or a lane passed onto the copy). Then a stale entry may take the
 * ninth set. Records are those of the source (the same for every member of an instruction), so a
 * foreign member's records count only for this member's own chains.
 * @internal
 */
export function memberNothingPending(m: MemberCcvClassInput): boolean {
  if (m.defaultNow.upcoming) return false
  for (const [chain, set] of m.entries) {
    if (m.leaving.has(chain)) continue
    if (m.sets[set]?.upcoming || m.records.get(chain)?.upcoming) return false
  }
  return m.lanesOn.every((c) => !m.records.get(c)?.upcoming)
}

/**
 * Classifies the records-only updates of one member (S-4, rule H): each update's step, whether it
 * is stale, heals later, or may drop. Also the rank of each stored set for the class order: 0 when
 * every stored entry on it moves (doomed: it empties), 1 otherwise (partly changed).
 * @internal
 */
export function classifyMemberCcvUpdates(m: MemberCcvClassInput): {
  updates: MemberCcvUpdate[]
  nothingPending: boolean
  rank: (set: number) => number
  /**
   * Review 48 M-1: the schedules the program holds when the crank starts: the default and every
   * stored set some live entry keeps (an entry without a passed record, one already on its record's
   * schedule, a still-working one, a heal-later one: `merge_member` reserves exactly those). Never
   * the old default after a default move, never a set whose entries all move or drop.
   */
  holding: ReadonlySet<string>
  /** The schedules still held once the crank has moved every entry it can (for N lanes, last). */
  kept: ReadonlySet<string>
} {
  const nothingPending = memberNothingPending(m)
  const storedKeys = m.sets.map(scheduleKey)
  const defaultKey = scheduleKey(m.defaultNow)
  const facts = new Map(
    m.updates.flatMap((chain): [bigint, Omit<MemberCcvUpdate, 'chain' | 'step' | 'mayDrop'>][] => {
      const set = m.entries.get(chain)
      const record = m.records.get(chain)
      const stored = set === undefined ? undefined : m.sets[set]
      if (set === undefined || !record || !stored) return []
      const stale = ccvEntryStale(stored, record)
      const healLater = stale && ccvEntryWorksLater(stored, record)
      return [[chain, { set, target: scheduleKey(record), stale, healLater }]]
    }),
  )
  // recheck r1-m1: a lane passed onto the copy keeps no set (the program never reserves a
  // newcomer's old entry, and an incumbent's goes with its lane); after the crank a heal-later entry
  // may have moved too (onto a held target, or once its target fits), so `kept` counts it gone
  const placedByLane = new Set(m.lanesOn)
  const holds = (now: boolean) => {
    const keys = new Set([defaultKey])
    for (const [chain, set] of m.entries) {
      const own = storedKeys[set]
      if (own === undefined || m.leaving.has(chain) || placedByLane.has(chain)) continue
      const f = facts.get(chain)
      if (!f || f.target === own || (now && (f.healLater || !f.stale))) keys.add(own)
    }
    return keys
  }
  const holding = holds(true)
  const kept = holds(false)
  const mayTakeSet =
    nothingPending || m.sets.length < MAX_MINT_CCV_SETS || m.sets.length >= MAX_MINT_CCV_SLOTS
  const updates = [...facts].map(([chain, f]): MemberCcvUpdate => {
    const step: MemberCcvUpdate['step'] = holding.has(f.target)
      ? 'free'
      : !f.stale
        ? 'class'
        : !f.healLater && mayTakeSet
          ? 'stale'
          : 'remaining'
    return { chain, ...f, step, mayDrop: f.stale && !f.healLater }
  })
  // a heal-later entry moves only once its target fits under 8: it does not doom its set
  const moving = new Map(
    updates.map((u) => [u.chain, u.target !== storedKeys[u.set] && !u.healLater]),
  )
  const rank = (set: number) =>
    [...m.entries].every(([c, s]) => s !== set || m.leaving.has(c) || moving.get(c) === true)
      ? 0
      : 1
  return { updates, nothingPending, rank, holding, kept }
}

/** What {@link memberCcvSpill} decides (S-9, UD-e2). @internal */
export type MemberCcvSpill = {
  /** `R-e1`: the crank stalls before activation; `T4`: the member would settle at 9 sets. */
  kind: 'R-e1' | 'T4'
  /** The chains to take off onto their own (synced) lane copies. */
  spill: bigint[]
  /** R-e1: the still-working chains that cannot move before their activation. */
  blocking: bigint[]
  /** R-e1: the earliest activation among them. */
  activatesAt: bigint | null
}

/**
 * S-9 (UD-e2, design 46 §5.3, T2-adv, T4): whether a member's crank stalls, and which set to spill.
 *
 * - **R-e1**: after the free and stale work, the live sets (the default, every stored set that
 *   keeps an entry, every present target) are 9 while a still-working class waits for an absent
 *   target (`class`): no set frees before its activation, so its lanes would fail from then until a
 *   crank after it. Spill one side of a partly-changed pair (a stored set that keeps entries while
 *   some of its chains move to another present set), the side with fewer lanes (r-n-4); with no
 *   such pair, the smallest live set that is not a blocking class's.
 * - **T4**: the member's chains need more than 8 distinct schedules once moved: spill the smallest
 *   final set so the steady state stays at 8.
 *
 * A set is spilled only when every chain on it can go to its lane copy (`spillable`: a flagged
 * lane of this source with its record). `null`: nothing to spill.
 * @internal
 */
export function memberCcvSpill(
  m: MemberCcvClassInput & {
    classified: readonly MemberCcvUpdate[]
    spillable: ReadonlySet<bigint>
    /**
     * Review 48 m-2, recheck r1-n1: the plan passes only some of the member's entries
     * (`remoteChainSelectors`): T4 is a whole-member property, so it is reported without a spill.
     */
    partial?: boolean
  },
): MemberCcvSpill | null {
  const storedKeys = m.sets.map(scheduleKey)
  const defaultKey = scheduleKey(m.defaultNow)
  // review 48 m-2: a schedule as it settles: the lists once its pending set has activated (two
  // schedules that converge onto one set at their activation are one final set)
  const settled = (x: CcvSchedule) => {
    const lists = x.upcoming ?? x
    return JSON.stringify([lists.outbound, lists.inbound])
  }
  const defaultFinal = settled(m.defaultNow)
  const update = new Map(m.classified.map((u) => [u.chain, u]))
  // per key, the chains on it once the plan has moved them
  const finalOn = new Map<string, bigint[]>()
  const liveOn = new Map<string, bigint[]>()
  const add = (to: Map<string, bigint[]>, key: string, chain: bigint) =>
    to.set(key, [...(to.get(key) ?? []), chain])
  for (const [chain, set] of m.entries) {
    if (m.leaving.has(chain)) continue
    const u = update.get(chain)
    const own = storedKeys[set]!
    // a heal-later entry's own set turns into its record's schedule at the activation
    const record = u && m.records.get(chain)
    const stored = m.sets[set]
    const final = record ? settled(record) : stored ? settled(stored) : own
    if (final !== defaultFinal) add(finalOn, final, chain)
    const stays = !u || u.step === 'class' || u.healLater || u.target === own
    if (stays) add(liveOn, own, chain)
    // review 48 m-3: a stale entry admitted onto its target holds that set too
    else if ((u.step === 'free' || u.step === 'stale') && u.target !== defaultKey)
      add(liveOn, u.target, chain)
  }
  // a partly-changed pair: a stored set keeps chains while others of it move to a present set
  const pairs = new Set<string>()
  for (const u of m.classified) {
    const own = storedKeys[u.set]!
    if (u.step !== 'free' || u.target === defaultKey || u.target === own) continue
    if (liveOn.get(own)?.length) {
      pairs.add(own)
      pairs.add(u.target)
    }
  }
  const spillOf = (
    keys: Iterable<string>,
    on: ReadonlyMap<string, bigint[]>,
    skip: string = defaultKey,
  ) => {
    let best: bigint[] | null = null
    for (const key of keys) {
      const chains = on.get(key) ?? []
      if (key === skip || !chains.length || !chains.every((c) => m.spillable.has(c))) continue
      if (!best || chains.length < best.length) best = chains
    }
    return best
  }
  const blocking = m.classified.filter((u) => u.step === 'class')
  const live = new Set([defaultKey, ...liveOn.keys()])
  if (blocking.length && live.size >= MAX_MINT_CCV_SLOTS) {
    const blockingSets = new Set(blocking.map((u) => storedKeys[u.set]!))
    const candidates = pairs.size
      ? [...pairs]
      : [...liveOn.keys()].filter((k) => !blockingSets.has(k))
    const spill = spillOf(candidates, liveOn)
    const times = blocking.flatMap((u) => {
      const t = m.records.get(u.chain)?.upcoming?.activatesAt
      return t === undefined ? [] : [t]
    })
    return {
      kind: 'R-e1',
      spill: spill ?? [],
      blocking: blocking.map((u) => u.chain),
      activatesAt: times.length ? times.reduce((a, b) => (b < a ? b : a)) : null,
    }
  }
  if (new Set([defaultFinal, ...finalOn.keys()]).size > MAX_MINT_CCV_SETS)
    // review 48 m-3: reported even when no set can be spilled; recheck r1-n1: a filtered plan
    // warns but spills nothing (its entries outside the filter keep their stored schedules)
    return {
      kind: 'T4',
      spill: m.partial ? [] : (spillOf(finalOn.keys(), finalOn, defaultFinal) ?? []),
      blocking: [],
      activatesAt: null,
    }
  return null
}

// ─── the crank ───────────────────────────────────────────────────────────────────────────────

type ParsedMemberCcvs = ParsedGroupWrite & {
  policyId: number | null
  mints?: PublicKey[]
  selectors?: bigint[]
  lanesOff: PoolGroupLaneKey[]
  /** 2i-e S-9 (UD-e2): spill a stalled member's set onto lane copies (default true). */
  spill: boolean
}

/** One member slice: up to {@link MEMBER_CCV_SLICE} chains of one member, with its records. */
type Slice = {
  request: MemberCcvSyncRequest
  records: { chain: bigint; address: PublicKey; owed: boolean }[]
  /**
   * The section's shape as the heap checks size it when this slice lands (the stored one grown by
   * the member's earlier slices, review R3), and whether its default moves.
   */
  section: { bodyLength: number; entries: number; sets: number; defaultMoves: boolean }
  /** The chains the member's section has entries for when this slice lands. */
  entryChains: ReadonlySet<bigint>
  /** Lanes going off whose own copy is synced first (the `lanes_off` bundle). */
  laneCopySyncs: { chain: bigint; mint: PublicKey; owner: PublicKey }[]
  /**
   * Not the member's first slice: it lands on the section its earlier slices grew, and its
   * simulation (on the stored section) under-measures its compute by at most this many CU
   * (review G2-1, R3-1).
   */
  computeExtra?: number
  /**
   * The same chains as one-chain slices, in order (review 43 m-5): tried when this slice alone is
   * too heavy (its simulation plus `computeExtra` above 1.4M CU).
   */
  shorter?: Slice[]
}

/**
 * The members' requests of one instruction, the owner wallet writable per chunk (recheck R2-m1):
 * `sync_member_ccvs` applies every record passed to every member of the call (`merge_section`
 * updates each old entry whose chain has a record), so a member whose own slice only grows still
 * shrinks when another member's record refreshes one of its entries. 2i-e S-7 (review 46-B m-6): the
 * same record may drop that entry when it is stale (6217 `MintCcvOwnerWalletReadOnly`, shrink or
 * not); writable whenever a passed record's chain has an entry on the member is the safe superset.
 * @internal
 */
export function chunkRequests(
  chunk: readonly Pick<Slice, 'request' | 'records' | 'entryChains'>[],
): MemberCcvSyncRequest[] {
  const passed = new Set(chunk.flatMap((s) => s.records.map((r) => r.chain)))
  return chunk.map((s) => ({
    ...s.request,
    ownerWritable:
      (s.request.ownerWritable ?? true) || [...passed].some((c) => s.entryChains.has(c)),
  }))
}

/**
 * What the landed `MintCcvsSynced` events of a member sync report (2i-e S-3, S-11):
 * - `lanesOverCapacity`: the copy had no room for a **new** set (8 live, or 9 while a set moves):
 *   the lane stays on its own lane copy;
 * - `entriesDropped`: entries dropped (R2: stale, nothing fits, no later activation heals them). A
 *   passed lane whose entry was dropped is in neither lane list; a flagged lane of the chain stays
 *   flagged, is served the default and fails closed until the next plan re-adds it;
 * - a mint whose last event of the write holds 9 sets ends the crank at 9 (T4);
 * - an event in the pre-2i-e layout (no `entries_dropped`) means a pre-2i-e writer: a warning.
 * @internal
 */
export function memberCcvOutcomes(
  group: PublicKey,
  events: readonly PoolGroupEvent[],
  warnings: readonly string[] = [],
): {
  extra: Pick<SyncPoolGroupMemberCCVsResult, 'lanesOverCapacity' | 'entriesDropped' | 'warnings'>
  findings: MultiTokenPoolLaneFinding[]
} {
  const synced = events.flatMap((e) =>
    e.name === 'MintCcvsSynced' && e.data.group.equals(group)
      ? [{ data: e.data, pre2iE: !!e.pre2iE }]
      : [],
  )
  const lanes = (pick: (d: (typeof synced)[number]['data']) => readonly BN[]) =>
    synced.flatMap(({ data }) =>
      pick(data).map((c) => ({
        tokenAddress: data.mint.toBase58(),
        remoteChainSelector: toBigInt(c),
      })),
    )
  const over = lanes((d) => d.lanesOverCapacity)
  const dropped = lanes((d) => d.entriesDropped)
  const last = new Map(synced.map(({ data }) => [data.mint.toBase58(), data.setCount]))
  const nine = [...last].filter(([, sets]) => sets >= MAX_MINT_CCV_SLOTS).map(([mint]) => mint)
  const pre = synced.some((e) => e.pre2iE)
  return {
    extra: {
      lanesOverCapacity: over,
      entriesDropped: dropped,
      warnings: [
        ...warnings,
        ...(pre
          ? [
              'a MintCcvsSynced event has no entries_dropped: the pool program is older than 2i-e (a pre-2i-e writer); this SDK plans for 2i-e rules, which such a program refuses by name (MintCcvMapFull) where they differ',
            ]
          : []),
      ],
    },
    findings: [
      ...over.map((l) => ({
        check: 'CCVS_NOT_SYNCED' as const,
        severity: 'warning' as const,
        ...l,
        reason:
          'the mint copy has no room for a new set (8 live, or 9 while a set is moving): the lane stays on its own lane copy; keep it synced (syncPoolGroupCCVs), the next member sync moves it on once a set frees',
      })),
      ...dropped.map((l) => ({
        check: 'CCVS_NOT_SYNCED' as const,
        severity: 'warning' as const,
        ...l,
        reason:
          "the chain's mint CCV entry was dropped (its set already failed its record, nothing fitted and no later activation heals it): if its lane is on the mint copy it is served the default and fails closed (GroupCcvsNotSynced) until re-added; run syncPoolGroupMemberCCVs again, it re-adds the lane with its record",
      })),
      ...nine.map((tokenAddress) => ({
        check: 'CCVS_NOT_SYNCED' as const,
        severity: 'warning' as const,
        tokenAddress,
        remoteChainSelector: 0n,
        reason:
          "the member's mint copy holds 9 sets after the sync: a set is still moving, or the chains use 9 distinct schedules (no transient set is left for the next change, which then completes only after it activates); run syncPoolGroupMemberCCVs again",
      })),
    ],
  }
}

/**
 * Syncs the mint-level CCV copy of a pool group's members for one SECURITY source (2i b3a
 * `sync_member_ccvs`, permissionless): refreshes each member's section from the source, moves every
 * eligible lane onto it (N3-1: also the ones taken off since), takes off the lanes named in
 * `lanesOff` (their own lane copy synced first), and evicts entries of chains whose lane is gone or
 * off.
 */
export class SyncPoolGroupMemberCCVs extends PoolGroupWriteOperation<
  SyncPoolGroupMemberCCVsParams,
  ParsedMemberCcvs,
  SyncPoolGroupMemberCCVsResult
> {
  readonly name = 'syncPoolGroupMemberCCVs'

  /** @throws {@link CCTParamsInvalidError} if a param is invalid */
  protected override prepare(
    params: SolanaGenerateParams<SyncPoolGroupMemberCCVsParams>,
  ): ParsedMemberCcvs {
    if (params.policyId !== undefined)
      validateInteger(this.name, 'policyId', params.policyId, 0, 0xffff_ffff)
    if (params.tokenAddresses !== undefined && !Array.isArray(params.tokenAddresses))
      throw new CCTParamsInvalidError(this.name, 'tokenAddresses', 'must be an array')
    if (params.remoteChainSelectors !== undefined && !Array.isArray(params.remoteChainSelectors))
      throw new CCTParamsInvalidError(this.name, 'remoteChainSelectors', 'must be an array')
    return {
      ...parseGroupWrite(this.name, params),
      policyId: params.policyId ?? null,
      ...(params.tokenAddresses && {
        mints: params.tokenAddresses.map((t, i) =>
          parsePublicKey(this.name, `tokenAddresses[${i}]`, t),
        ),
      }),
      ...(params.remoteChainSelectors && {
        selectors: params.remoteChainSelectors.map((s) => BigInt(s)),
      }),
      lanesOff: parseLaneKeys(this.name, 'lanesOff', params.lanesOff),
      spill: params.spillToLaneCopies ?? true,
    }
  }

  /**
   * One `sync_member_ccvs` per batch of member slices; lanes going off are bundled after their
   * lane-copy sync, owed records (fenced) after their page.
   * @throws {@link CCTParamsInvalidError} if the source does not carry SECURITY, a named member is
   *   not assigned to it, or a lane in `lanesOff` is not on the copy
   * @throws {@link CCTOperationUnsupportedError} below the 2i-b3a stage
   */
  protected async plan(
    chain: SolanaChain,
    parsed: StagedPoolGroupWrite<ParsedMemberCcvs>,
  ): Promise<PoolGroupWritePlan<SyncPoolGroupMemberCCVsResult>> {
    const { ref, payer, policyId } = parsed
    requireStage(parsed.programStage, '2i-b3a', ref.program, this.name, 'sync_member_ccvs')
    const { group, now } = await readPoolGroup(this.name, chain, ref)
    const sync = await readFenceOf(this.name, chain, ref, group)
    // the source: its key in a section, its chains, its default, its records
    let sourceKey = PublicKey.default
    let chains = group.chainSelectors.map(toBigInt)
    let sourceDefault = group.defaultPolicy.security
    /** Recheck 3 H-2: a named source's `Policy` decode, on top of the group's. */
    let sourceHeap = 0
    if (policyId !== null) {
      const p = await readPolicy(this.name, chain, ref, policyId)
      requireCarried(this.name, p.policy, 'security', policyId)
      sourceKey = p.address
      chains = p.policy.chainSelectors.map(toBigInt)
      sourceDefault = p.policy.defaultPolicy.security
      sourceHeap = memberCcvPolicyHeap(p.policy)
    }
    const recordOf = (c: bigint) =>
      policyId === null
        ? poolGroupPdas.groupChain(ref.program, ref.group, c)
        : poolGroupPdas.policyChain(ref.program, sourceKey, c)
    const candidates = parsed.selectors
      ? chains.filter((c) => parsed.selectors!.includes(c))
      : chains
    // the records: their schedule and what an open session still owes them
    const recordInfos = await getMultipleAccountsInfoPaged(
      chain.connection,
      candidates.map(recordOf),
    )
    const slot = sync ? groupSyncOpenSlot(sync, policyId === null ? null : sourceKey) : undefined
    const records = new Map<
      bigint,
      {
        address: PublicKey
        chainSpecific: boolean
        owed: boolean
        schedule: string
        /** Its schedule as of `now` (2i-e classes: stale, rule H, R1'). */
        sched: CcvSchedule
        /** The set it adds to a section (review R3 projection). */
        setBytes: number
        /** Fix round 3: its decode's heap. */
        heap: number
      }
    >()
    candidates.forEach((c, i) => {
      const info = recordInfos[i]
      if (!info) return
      const address = recordOf(c)
      const r =
        policyId === null
          ? decodeOwned('groupChainPolicy', info, address, ref.program)
          : decodeOwned('policyChainRecord', info, address, ref.program)
      const security = 'sections' in r ? r.sections.security : r.policy.security
      const schedule = ccvScheduleAt(security, now)
      records.set(c, {
        address,
        chainSpecific: !ccvSchedulesEqual(schedule, ccvScheduleAt(sourceDefault, now)),
        schedule: scheduleKey(schedule),
        sched: schedule,
        setBytes: ccvSetBytes(schedule),
        heap: memberCcvRecordHeap(schedule),
        owed:
          !!slot &&
          groupSyncSecurityWritePending(
            slot,
            r.syncedEpoch,
            (r.inheritsDefault & (1 << POLICY_TYPE_INDEX.security)) !== 0,
          ),
      })
    })
    // the members assigned to the source
    // named members by PDA (no scan); otherwise every member of the group (`getProgramAccounts`)
    const members = parsed.mints
      ? await readMembers(this.name, chain, ref.program, ref.group, parsed.mints)
      : (await listPoolGroupMembers(this.name, chain, ref.program, ref.group)).map(
          ({ member }) => member,
        )
    const assigned = members.filter(
      (m) => (m.policyIds[POLICY_TYPE_INDEX.security] ?? null) === policyId,
    )
    for (const k of parsed.mints ?? [])
      if (!assigned.some((m) => m.mint === k.toBase58()))
        throw new CCTParamsInvalidError(
          this.name,
          'tokenAddresses',
          `${k.toBase58()} is not a member assigned SECURITY from ${policyId === null ? "the group's records" : `policy ${policyId}`} (MintCcvCopyWrongSource)`,
        )
    // each member's State (owner, section) and lanes on the candidate chains
    const mints = assigned.map((m) => new PublicKey(m.mint))
    const stateInfos = await getMultipleAccountsInfoPaged(
      chain.connection,
      mints.map((m) => deriveTokenPoolConfigPda(ref.program, m)),
    )
    const groupKey = ref.group.toBase58()
    const groupChains = group.chainSelectors.length
    // every source chain, and each member's entries of chains the source no longer has (review A
    // m-1: they are evicted with the lane PDA, or the map leaks sets)
    const sections = assigned.map((member, mi) => {
      const info = stateInfos[mi]
      const pool = info
        ? poolState(
            deriveTokenPoolConfigPda(ref.program, mints[mi]!),
            info,
            `the pool State of ${member.mint}`,
          )
        : null
      if (!info || !pool || isUnread(pool))
        throw new CCTParamsInvalidError(
          this.name,
          'tokenAddresses',
          `${member.mint} has no pool State`,
        )
      const stdLen = poolStateStdLen(poolStateAllowListLen(info.data))
      const tail = readStateGroupTail(info.data, poolStateAllowListLen(info.data))
      const memberIndex = tail.layout === 'group64' ? tail.memberIndex : member.memberIndex
      const read = readMintCcvSection(info.data, stdLen, groupKey, memberIndex)
      // a section of another source, group or membership contributes nothing (overwritten)
      const ours =
        read && !isMintCcvFailure(read) && read.source === sourceKey.toBase58() ? read : null
      const gone = (ours?.chains ?? [])
        .map((c) => c.remoteChainSelector)
        .filter((c) => !chains.includes(c) && (!parsed.selectors || parsed.selectors.includes(c)))
      const sized = read && !isMintCcvFailure(read) ? read : null
      return {
        pool,
        section: ours,
        foreign: read !== null && !ours,
        gone,
        shape: {
          bodyLength: sized?.bodyLength ?? 0,
          entries: sized?.chains.length ?? 0,
          sets: sized?.sets.length ?? 0,
        },
      }
    })
    const laneChains = assigned.map((_, mi) => [...candidates, ...sections[mi]!.gone])
    const laneKeys = mints.flatMap((m, mi) =>
      laneChains[mi]!.map((c) => deriveTokenPoolChainConfigV2Pda(ref.program, c, m)),
    )
    const laneInfos = await getMultipleAccountsInfoPaged(chain.connection, laneKeys)
    const offWanted = new Set(
      parsed.lanesOff.map((l) => `${l.tokenAddress}:${l.remoteChainSelector}`),
    )
    const offMatched = new Set<string>()
    const slices: Slice[] = []
    const findings: MultiTokenPoolLaneFinding[] = []
    const reflagged: PoolGroupLaneKey[] = []
    /** Lanes left on (or put back on) their own copy, by the lane's own SECURITY source. */
    const laneCopyFollowUps: (PoolGroupLaneKey & { source: string })[] = []
    const firstSections: string[] = []
    /** 2i-e S-9: lanes spilled onto their own lane copies; S-3/S-6: entries a slice may drop. */
    const spilled: PoolGroupLaneKey[] = []
    const mayDrop: PoolGroupLaneKey[] = []
    /**
     * 2i-e S-4, review 48 m-4: every pending activation the plan reads (the default, the records it
     * passes, the stored sets of live entries). One that comes before the slices land (or before
     * a proposal executes) flips `stale`, rule H and R1': the plan names the earliest.
     */
    const activations = new Set<bigint>()
    const defaultNow = ccvScheduleAt(sourceDefault, now)
    if (defaultNow.upcoming) activations.add(defaultNow.upcoming.activatesAt)
    const defaultSet = { key: scheduleKey(defaultNow), bytes: ccvSetBytes(defaultNow) }
    const storedSetKey = (set: MintCcvSchedule) =>
      scheduleKey(mintScheduleAt(scheduleInKeySpelling(set), now))
    let at = 0
    assigned.forEach((member, mi) => {
      const mint = mints[mi]!
      const { pool, section, foreign, gone, shape } = sections[mi]!
      const entries = new Set(section?.chains.map((c) => c.remoteChainSelector) ?? [])
      type Work = {
        chain: bigint
        lane?: { off: boolean }
        record: boolean
        evict?: boolean
        shrinks?: boolean
        /** 2i-e S-5: an entry refreshed by its record alone (U). */
        update?: boolean
        /** A flagged lane passed onto the copy without an entry (N). */
        flaggedNew?: boolean
        /** S-5: its own lane copy is synced first in the same transaction. */
        laneCopy?: boolean
        drop?: boolean
        recordHeap?: number
        sliceKey?: string
      }
      let work: Work[] = []
      let flaggedServing = false
      /** Flagged lanes of this source with an entry and a record: they can go to a lane copy (S-9). */
      const spillable = new Set<bigint>()
      for (const c of laneChains[mi]!) {
        const laneInfo = laneInfos[at++]
        let ext: PoolGroupLaneExt | null = null
        if (laneInfo?.owner.equals(ref.program))
          try {
            ext = decodePoolGroupChainConfigV2(laneInfo.data, 'lane').ext
          } catch {
            ext = null
          }
        const linked = !!ext && ext.poolGroupAddress === groupKey
        const key = { tokenAddress: member.mint, remoteChainSelector: c }
        const record = records.get(c)
        const id = `${member.mint}:${c}`
        if (!linked || !ext) {
          // a lane gone (or not linked here) cannot serve an entry: evict it with the lane PDA
          if (entries.has(c)) work.push({ chain: c, record: false, evict: true, shrinks: true })
          continue
        }
        const flagged = laneOnMintCopy(ext)
        const laneSource = laneSecuritySource(ext)
        const serves = laneSource === sourceKey.toBase58()
        if (gone.includes(c)) {
          // the source no longer has the chain: a lane still flagged is taken off (no record),
          // an unflagged one proves the eviction
          if (flagged) {
            work.push({ chain: c, lane: { off: false }, record: false, shrinks: true })
            if (laneSource) laneCopyFollowUps.push({ ...key, source: laneSource })
          } else work.push({ chain: c, record: false, evict: true, shrinks: true })
          continue
        }
        if (offWanted.has(id)) {
          offMatched.add(id)
          if (!flagged)
            throw new CCTParamsInvalidError(
              this.name,
              'lanesOff',
              `the lane of ${member.mint} toward ${c} is not on the mint copy`,
            )
          if (!serves) {
            // review A m-3: a lane whose source moved leaves unconditionally (no lane-copy check
            // for it); its own source's lane-copy sync is a follow-up
            work.push({ chain: c, lane: { off: true }, record: false, shrinks: true })
            if (laneSource) laneCopyFollowUps.push({ ...key, source: laneSource })
            continue
          }
          // the lane leaves only onto a current lane copy: its own sync goes first (FR2.3)
          if (!record)
            throw new CCTParamsInvalidError(
              this.name,
              'lanesOff',
              `the source has no record for ${c}: the lane cannot be taken off onto a current copy`,
            )
          work.push({ chain: c, lane: { off: true }, record: true, shrinks: true })
          continue
        }
        if (serves && !flagged) {
          if (!record) {
            // MintCcvLaneRecordMissing: it stays on its own lane copy, which must be synced
            laneCopyFollowUps.push({ ...key, source: sourceKey.toBase58() })
            findings.push({
              check: 'CCVS_NOT_SYNCED',
              severity: 'warning',
              tokenAddress: member.mint,
              remoteChainSelector: c,
              reason: `the lane is eligible for the mint copy but its source has no record for ${c} (MintCcvLaneRecordMissing): it stays on its own lane copy, keep that synced`,
            })
            continue
          }
          // N3-1: an eligible lane off the copy (never on, taken off, left over capacity) is
          // re-flagged with its record
          reflagged.push(key)
          // recheck R2-m2: a lane re-flagged while its chain still has an entry (taken off by a
          // SECURITY move and moved back before a crank): its record updates the entry, which may
          // collapse
          work.push({ chain: c, lane: { off: false }, record: true, shrinks: entries.has(c) })
          continue
        }
        if (!serves && flagged) {
          // its source moved: passed, the program takes it off (and evicts its entry); its own
          // source's lane-copy sync follows (review B M-2)
          work.push({ chain: c, lane: { off: false }, record: false, shrinks: true })
          if (laneSource) laneCopyFollowUps.push({ ...key, source: laneSource })
          continue
        }
        if (flagged && serves) flaggedServing = true
        if (flagged && serves && record && entries.has(c)) {
          // 2i-e S-5: an entry is refreshed by its record alone (U): without its lane it always has
          // a fallback (placed, kept, dropped), never 9aa10b7's MintCcvMapFull; refreshing it may
          // collapse or drop it (S-7)
          spillable.add(c)
          work.push({ chain: c, record: true, shrinks: true, update: true })
        } else if (flagged && serves && record?.chainSpecific)
          // a chain gone chain-specific without an entry (the default class after a default move,
          // a re-add after a drop: S-6): the lane and record, an entry is created only with its lane
          work.push({ chain: c, lane: { off: false }, record: true, flaggedNew: true })
        else if (!flagged && entries.has(c))
          work.push({ chain: c, record: false, evict: true, shrinks: true })
      }
      // nothing to pass: a section of this source is refreshed from the default; a flagged
      // serving lane on a foreign or unreadable section needs one (review A m-4); a member with
      // neither gets nothing (no rent for nothing)
      if (!work.length && !section && !flaggedServing) return
      if (!section) firstSections.push(member.mint)
      // 2i-e S-4: the crank's classes, rule H and R1' per member
      const stored = (section?.sets ?? []).map((set) =>
        mintScheduleAt(scheduleInKeySpelling(set), now),
      )
      const entrySets = new Map(section?.chains.map((c) => [c.remoteChainSelector, c.set]) ?? [])
      const scheds = new Map([...records].map(([c, r]) => [c, r.sched]))
      const classify = () => {
        const input = {
          sets: stored,
          entries: entrySets,
          defaultNow,
          records: scheds,
          updates: work.filter((w) => w.update).map((w) => w.chain),
          lanesOn: work.filter((w) => w.lane && !w.lane.off).map((w) => w.chain),
          leaving: new Set(
            work
              .filter((w) => w.evict || (w.lane && (w.lane.off || !w.record)))
              .map((w) => w.chain),
          ),
        }
        return { input, ...classifyMemberCcvUpdates(input) }
      }
      let classes = classify()
      // S-9 (UD-e2): a stall before activation (R-e1) or a steady ninth set (T4); T4 is judged on
      // the whole member only (review 48 m-2)
      const partial = [...entrySets.keys()].some((c) => !laneChains[mi]!.includes(c))
      const stallOf = () =>
        memberCcvSpill({ ...classes.input, classified: classes.updates, spillable, partial })
      const report = (stall: MemberCcvSpill | null, spilledAlready: boolean) => {
        if (stall?.kind === 'R-e1')
          for (const c of stall.blocking)
            findings.push({
              check: 'CCVS_FAIL_AT_ACTIVATION',
              severity: 'warning',
              tokenAddress: member.mint,
              remoteChainSelector: c,
              reason: `the mint copy holds 9 sets and no set frees before this chain's new schedule activates${stall.activatesAt === null ? '' : ` at ${stall.activatesAt}`} (an overlapping notice, R-e1): its lane fails closed from then until a crank after it moves it${parsed.spill ? (spilledAlready ? ' (still blocked after one set was spilled)' : ' (no set of this member can be spilled onto lane copies)') : '; leave spillToLaneCopies on (the default) to keep the lanes working on their own lane copies'}`,
            })
        else if (stall?.kind === 'T4')
          findings.push({
            check: 'CCVS_NOT_SYNCED',
            severity: 'warning',
            tokenAddress: member.mint,
            remoteChainSelector: 0n,
            reason: `the member's chains use 9 distinct CCV schedules: its mint copy settles at 9 sets, with no transient set for the next change (which then completes only after it activates); ${partial ? 'this plan is filtered (remoteChainSelectors), so nothing is spilled: run the member sync unfiltered to keep 8 on the copy' : parsed.spill ? 'no set can be spilled (a chain of each set is not a flagged lane of this source with its record in this plan): consolidate the schedules' : 'leave spillToLaneCopies on (the default) to keep 8 on the copy and the smallest set on lane copies, or consolidate the schedules'}`,
          })
      }
      const stall = stallOf()
      if (stall?.spill.length && parsed.spill) {
        const off = new Set(stall.spill)
        work = work.map((w) =>
          off.has(w.chain)
            ? { chain: w.chain, lane: { off: true }, record: true, shrinks: true }
            : w,
        )
        for (const c of stall.spill)
          spilled.push({ tokenAddress: member.mint, remoteChainSelector: c })
        classes = classify()
        // review 48 m-3: one spill; a class still blocked after it is reported
        const again = stallOf()
        if (again?.kind === 'R-e1') report(again, true)
      } else report(stall, false)
      const byChain = new Map(classes.updates.map((u) => [u.chain, u]))
      // review 48 M-1: an update's target is present when the program holds it (not merely stored:
      // the old default after a default move, or a set the crank empties, is a new set to it); an N
      // lane lands last, so against the sets still held once the entries have moved
      const absent = (w: Work) => {
        const r = records.get(w.chain)
        if (!r?.chainSpecific) return false
        const u = byChain.get(w.chain)
        return u ? u.step !== 'free' : !classes.kept.has(r.schedule)
      }
      const steps: readonly string[] = MEMBER_CCV_STEPS
      const stepOf = (w: Work): MemberCcvStep =>
        byChain.get(w.chain)?.step ??
        (w.lane && !w.lane.off && w.record ? 'new' : w.update ? 'free' : 'evict')
      // review A m-5, kept inside each step: chains sharing a schedule go together, the larger
      // group first
      const share = new Map<string, number>()
      for (const w of work) {
        const key = w.record ? records.get(w.chain)?.schedule : undefined
        if (key) share.set(key, (share.get(key) ?? 0) + 1)
      }
      const orderOf = (w: Work): (number | string | bigint)[] => {
        const step = stepOf(w)
        const u = byChain.get(w.chain)
        const target = (w.record && records.get(w.chain)?.schedule) || ''
        const shared = -(share.get(target) ?? 0)
        if (u && (step === 'stale' || step === 'class'))
          return [steps.indexOf(step), classes.rank(u.set), u.set, shared, target, w.chain]
        if (step === 'evict') return [steps.indexOf(step), 0, 0, 0, '', 0n]
        return [steps.indexOf(step), 0, 0, shared, target, w.chain]
      }
      const cmp = (x: Work, y: Work) => {
        const a = orderOf(x)
        const b = orderOf(y)
        for (let k = 0; k < a.length; k++) if (a[k] !== b[k]) return a[k]! < b[k]! ? -1 : 1
        return 0
      }
      work.sort(cmp)
      // the sets that may be in use before a chain lands: the stored ones (at least the default)
      // and every new target the plan opens before it (emptied sets are not subtracted)
      const opened = new Set<string>()
      for (const w of work) {
        const u = byChain.get(w.chain)
        if (u) w.drop = u.mayDrop
        if (w.record) {
          const heap = records.get(w.chain)?.heap
          if (heap !== undefined) w.recordHeap = heap
        }
        const step = stepOf(w)
        const target = records.get(w.chain)?.schedule
        if (!target || !absent(w) || !(u || step === 'new')) continue
        const inUse = Math.max(stored.length, 1) + opened.size
        // S-4: once the copy may be full, one stored set's class (or one new set) per slice
        if (inUse >= MAX_MINT_CCV_SETS - 1)
          w.sliceKey = u ? `${step}:${u.set}:${target}` : `new:${target}`
        // S-5: a flagged lane without an entry whose set is new, once 8 may be in use, goes with
        // its own lane copy synced first (else the whole instruction is refused MintCcvMapFull)
        if (step === 'new' && w.flaggedNew && inUse >= MAX_MINT_CCV_SETS) w.laneCopy = true
        opened.add(target)
      }
      // review 48 n-4: a drop is possible only for an entry the program cannot simply move
      for (const u of classes.updates)
        if (u.mayDrop && u.step !== 'free')
          mayDrop.push({ tokenAddress: member.mint, remoteChainSelector: u.chain })
      for (const w of work) {
        const t = w.record ? records.get(w.chain)?.sched.upcoming?.activatesAt : undefined
        if (t !== undefined) activations.add(t)
      }
      for (const [c, set] of entrySets) {
        const t = classes.input.leaving.has(c) ? undefined : stored[set]?.upcoming?.activatesAt
        if (t !== undefined) activations.add(t)
      }
      // review A n-1, recheck R-M1, 2i-e S-7: the owner's wallet is writable whenever the section
      // may shrink or an entry may drop (6217)
      const memberShrinks = sectionMayShrink(
        section,
        foreign,
        defaultNow,
        now,
        classes.updates.some((u) => u.mayDrop),
      )
      // recheck R-M2: slices sized by the heap model, at most MEMBER_CCV_SLICE chains and at least 1
      const heapShape = {
        ...shape,
        defaultMoves: foreign || !section || defaultMoved(section, defaultNow, now),
      }
      // review R3: later slices sized on the section the earlier ones grew
      const grows = {
        of: (w: Work): { entry: boolean; set?: MemberSliceSet } => {
          const r = w.record ? records.get(w.chain) : undefined
          // a chain-specific record on a lane going onto the copy: an entry, and maybe a new set;
          // 2i-e S-5: an entry refreshed by its record alone may add its record's set
          if (!r?.chainSpecific || w.lane?.off || (!w.lane && !w.update)) return { entry: false }
          return {
            entry: !!w.lane && !entries.has(w.chain),
            set: { key: r.schedule, bytes: r.setBytes },
          }
        },
        storedSets: (section?.sets ?? []).map((set) => ({
          key: storedSetKey(set),
          bytes: storedSetBytes(set),
        })),
        // review G2-2: the default slice 0 writes, and the sets other members' records add
        ...(!section
          ? { default: { set: defaultSet, fresh: true } }
          : heapShape.defaultMoves && {
              default: {
                set: defaultSet,
                replaces: {
                  key: storedSetKey(section.sets[section.defaultSet]!),
                  bytes: storedSetBytes(section.sets[section.defaultSet]!),
                },
              },
            }),
        refreshed: [...entries].flatMap((c) => {
          const r = records.get(c)
          return r?.chainSpecific ? [{ key: r.schedule, bytes: r.setBytes }] : []
        }),
      }
      const grown = new Set(entries)
      const sliceOf = (
        part: Work[],
        projected: SectionShape,
        computeExtra: number | undefined,
      ): Slice => {
        const entryChains = new Set(grown)
        for (const w of part) if (grows.of(w).entry) grown.add(w.chain)
        return {
          ...(computeExtra !== undefined && { computeExtra }),
          request: {
            mint,
            owner: pool.state.owner,
            ownerWritable: memberShrinks || part.some((w) => w.shrinks),
            lanes: part.flatMap((w) => (w.lane ? [{ chain: w.chain, off: w.lane.off }] : [])),
            evict: part.flatMap((w) => (w.evict ? [w.chain] : [])),
          },
          records: part.flatMap((w) => {
            const r = w.record ? records.get(w.chain) : undefined
            return r ? [{ chain: w.chain, address: r.address, owed: r.owed }] : []
          }),
          section: { ...projected, defaultMoves: projected.defaultMoves ?? false },
          entryChains,
          laneCopySyncs: part
            .filter((w) => (w.lane?.off && w.record) || w.laneCopy)
            .map((w) => ({ chain: w.chain, mint, owner: pool.state.owner })),
        }
      }
      for (const s of memberSlices(work, heapShape, groupChains, grows, sourceHeap)) {
        // review 43 m-5: the one-chain slices first (each grows `grown` as it lands), then the
        // slice itself from the same start
        const start = new Set(grown)
        const shorter = s.shorter?.map((o) => sliceOf(o.part, o.shape, o.computeExtra))
        grown.clear()
        for (const c of start) grown.add(c)
        slices.push({
          ...sliceOf(s.part, s.shape, s.computeExtra),
          ...(shorter && { shorter }),
        })
      }
    })
    // review A m-2: a lane asked off that matched nothing is refused, never ignored
    const unmatched = parsed.lanesOff.filter(
      (l) => !offMatched.has(`${l.tokenAddress}:${l.remoteChainSelector}`),
    )
    if (unmatched.length)
      throw new CCTParamsInvalidError(
        this.name,
        'lanesOff',
        `no flagged lane of a member assigned to this source matches ${unmatched.map((l) => `${l.tokenAddress} toward ${l.remoteChainSelector}`).join(', ')}: name the member's source (policyId) and its chains`,
      )
    const b = buildOf(chain, parsed, this.name)
    const fenced = !!sync
    const chunkRecords = (chunk: readonly Slice[]) => {
      const byKey = new Map<string, Slice['records'][number]>()
      for (const s of chunk) for (const r of s.records) byKey.set(r.address.toBase58(), r)
      return [...byKey.values()]
    }
    // what goes first in the same transaction: an owed record's page (fenced, `GroupSyncPending`
    // otherwise) and a leaving lane's own lane-copy sync (`MintCcvLaneCopyStale` otherwise)
    const pages = new Map<string, TransactionInstruction>()
    for (const r of [...records.values()].filter((r) => r.owed))
      pages.set(
        r.address.toBase58(),
        await pageRecordInstruction(b, payer, ref.group, policyId, r.address),
      )
    const laneSyncs = new Map<Slice, TransactionInstruction[]>()
    for (const s of slices.flatMap((x) => [x, ...(x.shorter ?? [])]))
      laneSyncs.set(
        s,
        await Promise.all(
          s.laneCopySyncs.map((l) =>
            syncLaneCcvsInstruction(
              b,
              ref.group,
              policyId,
              l.chain,
              laneCopySyncMetas(ref.program, l.mint, l.chain, l.owner),
              fenced,
            ),
          ),
        ),
      )
    const items = slices.length
      ? await fittedItems(
          this.name,
          chain,
          parsed,
          slices,
          (chunk) =>
            syncMemberCcvsInstruction(
              b,
              ref.group,
              policyId,
              fenced,
              chunkRecords(chunk).map((r) => r.address),
              chunkRequests(chunk),
            ),
          {
            signerRoles: { [payer.toBase58()]: 'payer' },
            tokenAddressesOf: (chunk) => [...new Set(chunk.map((s) => s.request.mint.toBase58()))],
            describe: (s) => `the member ${s.request.mint.toBase58()}`,
            // review 43 m-5: a lone later slice too heavy for one transaction, one chain at a time
            shorter: (s) => s.shorter,
            // one slice per member per instruction; the program's heap budget and the lock limit
            // a lone slice is always tried (the simulation decides, and a refused batch splits)
            // review R4: a later slice is sized on its projected shape (R3), so it batches like a
            // first one; a member appears once per instruction, after its earlier slices
            admits: (chunk) =>
              chunk.length === 1 ||
              (new Set(chunk.map((s) => s.request.mint.toBase58())).size === chunk.length &&
                memberCcvLocks(
                  policyId !== null,
                  fenced,
                  chunkRecords(chunk).length,
                  chunk.map((s) => s.request),
                ) <= 64 &&
                memberCcvHeapFits(
                  chunkRecords(chunk).map(
                    (r) => records.get(r.chain)?.heap ?? MEMBER_CCV_RECORD_USED_MAX,
                  ),
                  chunk.map((s) => {
                    const own = new Set([
                      ...s.request.lanes.map((l) => l.chain),
                      ...s.request.evict,
                    ])
                    return {
                      lanes: s.request.lanes.length,
                      evict: s.request.evict.length,
                      ...s.section,
                      // review R4: another member's record refreshing one of its entries
                      foreignHits: chunkRecords(chunk).filter(
                        (r) => s.entryChains.has(r.chain) && !own.has(r.chain),
                      ).length,
                    }
                  }),
                  groupChains,
                  // recheck 3 H-1/H-4: every member is charged its tail (memberCcvTail) before the
                  // next, so members share an instruction only with that room left
                  sourceHeap,
                )),
            // gate 40 round 2 (item 43), review G2-1, R3-1: a later slice was simulated on the
            // stored section; the CU its landing adds is summed over the chunk's members (each
            // merges its own section); a transaction whose bound passes 1.4M is split (the
            // packer), never capped
            computeExtraOf: (chunk) => {
              const records = chunkRecords(chunk)
              const extras = chunk.flatMap((sl) => {
                if (sl.computeExtra === undefined) return []
                const own = new Set(sl.records.map((r) => r.chain))
                const hits = records.filter(
                  (r) => sl.entryChains.has(r.chain) && !own.has(r.chain),
                ).length
                return [sl.computeExtra + foreignPlacementExtra(hits)]
              })
              return extras.length ? extras.reduce((a, b) => a + b, 0) : undefined
            },
            preludeOf: (chunk) => [
              ...chunkRecords(chunk).flatMap((r) => {
                const page = pages.get(r.address.toBase58())
                return page ? [page] : []
              }),
              ...chunk.flatMap((s) => laneSyncs.get(s) ?? []),
            ],
          },
        )
      : []
    // review B M-2: each lane's own source names its lane-copy sync (inline: none)
    const sourceIds = await policyIdsOf(
      chain,
      ref.program,
      laneCopyFollowUps.map((l) => l.source).filter((k) => k !== PublicKey.default.toBase58()),
    )
    const followUps: PoolGroupFollowUp[] = []
    const bySource = new Map<string, (PoolGroupLaneKey & { source: string })[]>()
    for (const l of laneCopyFollowUps)
      bySource.set(l.source, [...(bySource.get(l.source) ?? []), l])
    for (const [source, lanes] of bySource) {
      const id = source === PublicKey.default.toBase58() ? null : sourceIds.get(source)
      if (id === undefined) continue
      for (const { remoteChainSelector, tokenAddresses } of lanesByChain(lanes))
        followUps.push(
          ccvSyncFollowUp(
            id,
            remoteChainSelector,
            'these lanes stay on (or go back to) their own lane copy: keep it synced from their own SECURITY source, or they fail closed at the next activation (GroupCcvsNotSynced)',
            tokenAddresses,
          ),
        )
    }
    // 2i-e S-3, S-6: a slice may drop a stale entry that never heals (R2); its lane, if flagged,
    // then fails closed until the next plan re-adds it with its lane (N, last)
    const dropMints = [...new Set(mayDrop.map((l) => l.tokenAddress))]
    if (dropMints.length)
      followUps.push({
        operation: 'syncPoolGroupMemberCCVs',
        reason:
          'when the result lists entriesDropped, run the member sync again (permissionless): a dropped chain is served the default and its flagged lane fails closed (GroupCcvsNotSynced) until it is re-added with its lane',
        inputs: {
          ...(policyId !== null && { policyId }),
          tokenAddresses: dropMints,
        },
      })
    // review B m-10 (FR.6): the first section a mint gets moves the rollback floor past P-L
    const warnings = [
      ...(firstSections.length
        ? [
            `the first member sync of ${firstSections.join(', ')} writes a State section: from then on the burnmint program cannot be rolled back below P-L's layout (FR.6); a 2i binary without b3a stays safe`,
          ]
        : []),
      // recheck 3 H-4: an unsigned plan is not re-planned at send time
      ...(items.length > 1
        ? [
            'sent outside the SDK (unsigned, Squads): if a later transaction is refused MintCcvBatchTooLarge (6214), generate the rest again; the member sync plans from the chain state, so it resumes where the landed transactions left off',
          ]
        : []),
      // 2i-e S-4, review 48 m-4: an activation between the plan and its landing (a proposal
      // included) changes which entries are stale
      ...(activations.size
        ? [
            `the plan reads the CCV schedules before ${[...activations].reduce((a, b) => (b < a ? b : a))}, the earliest pending activation it depends on: land it (or execute the proposal) before then, or plan again after it`,
          ]
        : []),
    ]
    return {
      group: ref.group,
      items,
      // moving a lane onto a current copy or off onto a current lane copy changes no set in force
      judge: null,
      expected: {
        'memberCcv.source': sourceKey.toBase58(),
        'memberCcv.mints': mints.map((m) => m.toBase58()),
        'memberCcv.records': [...records.values()].map((r) => [r.address.toBase58(), r.owed]),
        // review B m-8: the re-check re-plans the same request
        'memberCcv.selectors': parsed.selectors ?? null,
        'memberCcv.lanesOff': parsed.lanesOff.map(
          (l) => `${l.tokenAddress}:${l.remoteChainSelector}`,
        ),
        // 2i-e S-9: the spill policy decides which lanes the plan takes off
        'memberCcv.spill': parsed.spill,
        ...(sync && { 'groupSync.epochCounter': sync.epochCounter }),
      },
      expectedEvents: items.length ? ['MintCcvsSynced'] : [],
      findings,
      extra: {
        members: mints.map((m) => m.toBase58()),
        reflagged,
        lanesOff: parsed.lanesOff,
        spilled,
        warnings,
        rentNote:
          'growth of a mint State is paid by the payer; a section that shrinks refunds the pool owner wallet',
      },
      followUps: () => followUps,
      outcomes: (events) => memberCcvOutcomes(ref.group, events, warnings),
    }
  }

  /** The source and members a proposal syncs (sealed). */
  protected fromInstructions(
    ref: ParsedPoolGroupRef,
    instructions: readonly TransactionInstruction[],
    guardOptions: PoolGroupGuardOptions,
    sealed: Readonly<Record<string, unknown>>,
  ): ParsedMemberCcvs {
    const decoded = decodeOne(
      this.name,
      instructions,
      ['syncMemberCcvs', 'syncGroupCcvs', 'syncPolicyCcvs'],
      false,
    )
    const first = decoded.find((d) => d.name === 'syncMemberCcvs')
    if (!first)
      throw new CCTParamsInvalidError(this.name, 'transactions', 'holds no sync_member_ccvs')
    const policyId = bigField(field(first.data, 'params', 'policyId'))
    const mints = sealed['memberCcv.mints']
    const selectors = sealed['memberCcv.selectors']
    const off = sealed['memberCcv.lanesOff']
    return {
      spill: sealed['memberCcv.spill'] !== false,
      ...proposalBase(ref, first.ix.keys[1]!.pubkey, guardOptions),
      policyId: policyId === undefined ? null : Number(policyId),
      mints: (Array.isArray(mints) ? mints : []).map((m) => new PublicKey(String(m))),
      ...(Array.isArray(selectors) && { selectors: selectors.map((c) => BigInt(String(c))) }),
      lanesOff: (Array.isArray(off) ? off : []).flatMap((id) => {
        const lane = laneKeyOf(String(id))
        return lane ? [lane] : []
      }),
    }
  }
}

/** The b3a ops, by name: the snapshot check runs their re-checks. @internal */
export const POOL_GROUP_MEMBER_CCV_OPERATIONS = {
  syncPoolGroupMemberCCVs: new SyncPoolGroupMemberCCVs(),
} as const
