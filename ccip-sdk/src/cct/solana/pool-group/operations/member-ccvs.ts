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
  poolStateAllowListLen,
  poolStateStdLen,
  readStateGroupTail,
} from '../accounts.ts'
import { POLICY_TYPE_INDEX, toBigInt } from '../decode.ts'
import { groupSyncMeta, groupSyncOpenSlot, groupSyncSecurityWritePending } from '../fence.ts'
import { isUnread } from '../lane.ts'
import {
  type MintCcvSchedule,
  type MintCcvSection,
  MAX_MINT_CCV_SETS,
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

// ─── heap and locks (`bmg/mint_ccvs.rs` at 7915cf6) ─────────────────────────────────────────

/** Heap free at the handler's start (FR2 measure: 27,008 B, minus ~330 B before the decodes). */
const HEAP_FREE = 26_678
/** `RECORD_HEAP`: the check's bound per record; a decode takes ~1,052 B. */
const RECORD_HEAP = 1_152
const RECORD_USED = 1_052
/** `LANE_HEAP`: the check's bound per lane; a decode takes ~1,790 B. */
const LANE_HEAP = 1_856
const LANE_USED = 1_790
/** `MEMBER_HEAP`. */
const MEMBER_HEAP = 1_024
/** `HEAP_RESERVE`: kept free after the record and lane checks. */
const HEAP_RESERVE = 3_072
/** `MERGE_ENTRY_HEAP` (7 + 16), `MERGE_SET_HEAP`, `MERGE_LANE_HEAP` (follow-up N-R1). */
const MERGE_ENTRY_HEAP = 23
const MERGE_SET_HEAP = 128
const MERGE_LANE_HEAP = 16
/** What the old section's decode measured: ~7 B per entry and ~80 B per set over its body. */
const DECODE_ENTRY_USED = 7
const DECODE_SET_USED = 80
/** `CHANGED_HEAP`, `LANE_LISTS_HEAP`, `CHANGED_RESERVE`: the changed list and the event. */
const CHANGED_HEAP = 16
const LANE_LISTS_HEAP = 32
const CHANGED_RESERVE = 1_024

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
}): { need: number; used: number }[] {
  const laneEntries = m.lanes + (m.evict ?? 0)
  const changed = laneEntries + (m.defaultMoves ? m.entries : (m.foreignHits ?? 0))
  const merge =
    m.bodyLength +
    MERGE_ENTRY_HEAP * m.entries +
    MERGE_SET_HEAP * m.sets +
    MERGE_LANE_HEAP * laneEntries +
    MEMBER_HEAP
  const lists = CHANGED_HEAP * changed + LANE_LISTS_HEAP * laneEntries
  return [
    {
      need: merge,
      used:
        m.bodyLength +
        DECODE_ENTRY_USED * m.entries +
        DECODE_SET_USED * m.sets +
        MERGE_LANE_HEAP * (m.entries + laneEntries) +
        MEMBER_HEAP,
    },
    { need: lists + CHANGED_RESERVE, used: lists },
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
 * (`merge_section` passes every record to every member), up to 9 `same_schedule` calls each (set 0,
 * then `position` over the 8 sets held: review 43 m-4).
 * @internal
 */
export const foreignPlacementExtra = (hits: number): number =>
  MEMBER_CCV_CU_PER_SET_COMPARE * (MAX_MINT_CCV_SETS + 1) * hits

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
 * @param members - Per member: lanes and evicted chains passed, its old section's body length,
 *   entries and sets (0 for none).
 * @internal
 */
export function memberCcvHeapFits(
  records: number,
  members: readonly Parameters<typeof memberSectionHeap>[0][],
  groupChains = 0,
): boolean {
  // the `Group` decode holds 8 B per chain selector past the 48 the measure had
  let free = HEAP_FREE - 8 * Math.max(0, groupChains - 48)
  if (RECORD_HEAP * records + HEAP_RESERVE > free) return false
  free -= RECORD_USED * records
  for (const m of members) {
    if (LANE_HEAP * m.lanes + HEAP_RESERVE > free) return false
    free -= LANE_USED * m.lanes
    for (const stage of memberSectionHeap(m)) {
      if (stage.need > free) return false
      free -= stage.used
    }
  }
  return true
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
 * {@link MAX_MINT_CCV_SETS} but every new set's bytes added (review R3-2: the program swaps sets).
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
  W extends { record: boolean; lane?: { off: boolean }; evict?: boolean },
>(
  work: readonly W[],
  shape: SectionShape,
  groupChains: number,
  grows?: MemberSliceGrowth<W>,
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
      part.filter((w) => w.record).length,
      [
        {
          ...projected,
          lanes: part.filter((w) => w.lane).length,
          evict: part.filter((w) => w.evict).length,
        },
      ],
      groupChains,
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
      computeExtra =
        MEMBER_CCV_CU_PER_BYTE * over('bodyLength') +
        MEMBER_CCV_CU_PER_ENTRY * over('entries') +
        MEMBER_CCV_CU_PER_SET_COMPARE * memberMergeCompares(from.sets, next.shape.sets, part.length)
    }
    return {
      slice: { part, shape: from, ...(computeExtra !== undefined && { computeExtra }) },
      next,
    }
  }
  const close = (part: W[]) => {
    if (!grows) {
      out.push({ part, shape: projected })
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
    setSizes = next.sizes
  }
  let part: W[] = []
  for (const w of work) {
    if (part.length && (part.length >= MEMBER_CCV_SLICE || !fits([...part, w]))) {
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
 * most {@link MAX_MINT_CCV_SETS}.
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
  // review R3-2: at the 8-set cap the program swaps sets (`merge_section` carries only the sets an
  // entry still uses, then places the record's), so a new set's bytes still count; review 43 m-5:
  // the body holds at most 8 of the sets seen (stored, records', default), so their bytes are
  // bounded by the 8 largest of that union as well as by the running sum
  const addSet = (set: MemberSliceSet) => {
    if (seen.has(set.key)) return
    seen.set(set.key, set.bytes)
    next.sets = Math.min(MAX_MINT_CCV_SETS, next.sets + 1)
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
    .slice(0, MAX_MINT_CCV_SETS)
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
 * - the default set moves away from the stored one.
 * Per chain, a refresh, an eviction or a lane taken off marks its own slice (`shrinks`). Growth
 * alone (new entries, new sets, a first section) never needs the wallet.
 * @internal
 */
export function sectionMayShrink(
  section: MintCcvSection | null,
  foreign: boolean,
  defaultNow: ReturnType<typeof ccvScheduleAt>,
  now: bigint,
): boolean {
  if (foreign) return true
  if (!section) return false
  if (section.sets.some((set) => !!set.pending && now >= set.pending.activatesAt)) return true
  return defaultMoved(section, defaultNow, now)
}

// ─── the crank ───────────────────────────────────────────────────────────────────────────────

type ParsedMemberCcvs = ParsedGroupWrite & {
  policyId: number | null
  mints?: PublicKey[]
  selectors?: bigint[]
  lanesOff: PoolGroupLaneKey[]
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
 * shrinks when another member's record refreshes one of its entries.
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
    if (policyId !== null) {
      const p = await readPolicy(this.name, chain, ref, policyId)
      requireCarried(this.name, p.policy, 'security', policyId)
      sourceKey = p.address
      chains = p.policy.chainSelectors.map(toBigInt)
      sourceDefault = p.policy.defaultPolicy.security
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
        /** The set it adds to a section (review R3 projection). */
        setBytes: number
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
        setBytes: ccvSetBytes(schedule),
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
    const defaultNow = ccvScheduleAt(sourceDefault, now)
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
      }
      const work: Work[] = []
      let flaggedServing = false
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
        if (flagged && serves && record && (entries.has(c) || record.chainSpecific))
          // an entry to refresh, or a chain gone chain-specific: the lane and record (an entry is
          // created only with its lane passed); refreshing an entry may collapse it
          work.push({ chain: c, lane: { off: false }, record: true, shrinks: entries.has(c) })
        else if (!flagged && entries.has(c))
          work.push({ chain: c, record: false, evict: true, shrinks: true })
      }
      // nothing to pass: a section of this source is refreshed from the default; a flagged
      // serving lane on a foreign or unreadable section needs one (review A m-4); a member with
      // neither gets nothing (no rent for nothing)
      if (!work.length && !section && !flaggedServing) return
      if (!section) firstSections.push(member.mint)
      // review A m-5: chains sharing a new schedule first, so an early slice frees old sets
      // rather than adding new ones
      const share = new Map<string, number>()
      for (const w of work) {
        const key = w.record ? records.get(w.chain)?.schedule : undefined
        if (key) share.set(key, (share.get(key) ?? 0) + 1)
      }
      const weight = (w: Work) => {
        const key = w.record ? records.get(w.chain)?.schedule : undefined
        return key ? (share.get(key) ?? 0) : Number.MAX_SAFE_INTEGER
      }
      work.sort((x, y) => weight(y) - weight(x))
      // review A n-1, recheck R-M1: the owner's wallet is writable whenever the section may shrink
      const memberShrinks = sectionMayShrink(section, foreign, defaultNow, now)
      // recheck R-M2: slices sized by the heap model, at most MEMBER_CCV_SLICE chains and at least 1
      const heapShape = {
        ...shape,
        defaultMoves: foreign || !section || defaultMoved(section, defaultNow, now),
      }
      // review R3: later slices sized on the section the earlier ones grew
      const grows = {
        of: (w: Work): { entry: boolean; set?: MemberSliceSet } => {
          const r = w.record ? records.get(w.chain) : undefined
          // a chain-specific record on a lane going onto the copy: an entry, and maybe a new set
          if (!w.lane || w.lane.off || !r?.chainSpecific) return { entry: false }
          return {
            entry: !entries.has(w.chain),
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
          section: { ...projected, defaultMoves: heapShape.defaultMoves },
          entryChains,
          laneCopySyncs: part
            .filter((w) => w.lane?.off && w.record)
            .map((w) => ({ chain: w.chain, mint, owner: pool.state.owner })),
        }
      }
      for (const s of memberSlices(work, heapShape, groupChains, grows)) {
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
                  chunkRecords(chunk).length,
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
      for (const remoteChainSelector of new Set(lanes.map((l) => l.remoteChainSelector)))
        followUps.push({
          operation: id === null ? 'syncPoolGroupCCVs' : 'syncPoolGroupPolicyCCVs',
          reason:
            'these lanes stay on (or go back to) their own lane copy: keep it synced from their own SECURITY source, or they fail closed at the next activation (GroupCcvsNotSynced)',
          inputs: {
            ...(id !== null && { policyId: id }),
            remoteChainSelector,
            tokenAddresses: lanes
              .filter((l) => l.remoteChainSelector === remoteChainSelector)
              .map((l) => l.tokenAddress),
          },
        })
    }
    // review B m-10 (FR.6): the first section a mint gets moves the rollback floor past P-L
    const warnings = firstSections.length
      ? [
          `the first member sync of ${firstSections.join(', ')} writes a State section: from then on the burnmint program cannot be rolled back below P-L's layout (FR.6); a 2i binary without b3a stays safe`,
        ]
      : []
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
        ...(sync && { 'groupSync.epochCounter': sync.epochCounter }),
      },
      expectedEvents: items.length ? ['MintCcvsSynced'] : [],
      findings,
      extra: {
        members: mints.map((m) => m.toBase58()),
        reflagged,
        lanesOff: parsed.lanesOff,
        warnings,
        rentNote:
          'growth of a mint State is paid by the payer; a section that shrinks refunds the pool owner wallet',
      },
      followUps: () => followUps,
      outcomes: (events) => {
        const over = events.flatMap((e) =>
          e.name === 'MintCcvsSynced' && e.data.group.equals(ref.group)
            ? e.data.lanesOverCapacity.map((c) => ({
                tokenAddress: e.data.mint.toBase58(),
                remoteChainSelector: toBigInt(c),
              }))
            : [],
        )
        return {
          extra: { lanesOverCapacity: over },
          findings: over.map((l) => ({
            check: 'CCVS_NOT_SYNCED' as const,
            severity: 'warning' as const,
            ...l,
            reason:
              'the mint copy holds 8 distinct sets: the lane was left over capacity on its own lane copy; keep it synced (syncPoolGroupCCVs) or consolidate the sets',
          })),
        }
      },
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
