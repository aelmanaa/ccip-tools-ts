/**
 * A test model of the 2i-e member writer, written from the program at
 * `chainlink-ccip-solana@19508f7` (not from the SDK): `merge_member` (`base-token-pool/src/
 * mint_ccv.rs:206-221`: 9aa10b7's merge and `settle_lane` first, the slow path R1-R6 only on their
 * `MintCcvMapFull`), `stale` (:268), `works_later` (:278), `Work::fast` (:341), `Work::slow` (:400),
 * `update` (:552), `Slots` (:604) and `Builder` (:641); then `sync_member`'s 6217 check and lane
 * flags (`burnmint-token-pool/src/instructions/groups/mint_ccvs.rs:397-403, 432-459`).
 *
 * Schedules are compared by value: `now` (the lists in force, outbound and inbound, as one string)
 * and the pending lists with their activation. Every schedule is folded at the sync's clock first.
 */

/** A CCV schedule: the lists in force and a pending set. */
export type MSched = { now: string; pending: { lists: string; at: bigint } | null }
/**
 * A section: `sets[0]` is the default; entries chain → set index. `storedLen`: the body's bytes as
 * stored (its sets unfolded: a pending set that has activated still counts until rewritten), when it
 * differs from the folded `sets`' encoding (recheck r1-n3).
 */
export type MSection = { sets: MSched[]; chains: Map<bigint, number>; storedLen?: number }
/** A lane passed onto the copy. */
export type MLaneOn = { chain: bigint; incumbent: boolean; current: boolean }

export const MAX_SETS = 8
export const MAX_SLOTS = 9

/** `CcvCopy::folded`. */
export const fold = (s: MSched, now: bigint): MSched =>
  s.pending && now >= s.pending.at ? { now: s.pending.lists, pending: null } : s

/** `same_schedule`. */
const same = (a: MSched, b: MSched) =>
  a.now === b.now &&
  (a.pending === null
    ? b.pending === null
    : b.pending !== null && a.pending.lists === b.pending.lists && a.pending.at === b.pending.at)

/** `stale`. */
export const mStale = (set: MSched, record: MSched) => set.now !== record.now

/** `works_later`. */
export function mWorksLater(set: MSched, record: MSched): boolean {
  const at = (s: MSched, t: bigint) => (s.pending && t >= s.pending.at ? s.pending.lists : s.now)
  return [set.pending, record.pending].some((p) => !!p && at(set, p.at) === at(record, p.at))
}

class Refused extends Error {}

/** What the writer did for one member, or the program error it refused with. */
export type MMerged =
  | {
      section: MSection
      over: bigint[]
      dropped: bigint[]
      slow: boolean
    }
  | { error: string }

/** `merge_member`. `records`: the passed records in instruction order (a chain twice: `InvalidInputs`). */
export function modelMergeMember(
  old: MSection | null,
  def: MSched,
  records: Iterable<readonly [bigint, MSched]>,
  lanesOn: readonly MLaneOn[],
  evict: readonly bigint[],
): MMerged {
  const list = [...records]
  const passed = new Map(list)
  const sorted = (m: ReadonlyMap<bigint, number>) => [...m].sort(([a], [b]) => (a < b ? -1 : 1))
  const ordered = [...lanesOn].sort((x, y) =>
    x.incumbent !== y.incumbent ? (x.incumbent ? -1 : 1) : x.chain < y.chain ? -1 : 1,
  )
  const builder = () => {
    const sets: MSched[] = [def]
    const chains = new Map<bigint, number>()
    const find = (c: MSched): number | null | undefined => {
      if (same(c, sets[0]!)) return null
      const i = sets.findIndex((s) => same(s, c))
      return i < 0 ? undefined : i
    }
    const push = (c: MSched) => {
      if (sets.length >= MAX_SLOTS) throw new Refused('MintCcvSetCapExceeded')
      sets.push(c)
      return sets.length - 1
    }
    const insert = (chain: bigint, at: number | null) => {
      if (at !== null) chains.set(chain, at)
    }
    return { sets, chains, find, push, insert }
  }
  try {
    // `Work::fast` first refuses a record passed twice
    if (passed.size !== list.length) throw new Refused('InvalidInputs')
    for (const l of lanesOn)
      if (evict.includes(l.chain) || lanesOn.filter((x) => x.chain === l.chain).length > 1)
        throw new Refused('InvalidInputs')
    for (const l of lanesOn) if (!passed.has(l.chain)) throw new Refused('MintCcvLaneRecordMissing')
    // fast: 9aa10b7's merge (cap 8)
    const fast = (() => {
      const b = builder()
      const place = (c: MSched): number | null | undefined => {
        const f = b.find(c)
        if (f !== undefined) return f
        return b.sets.length < MAX_SETS ? b.push(c) : undefined
      }
      const kept = new Map<number, number | null | undefined>()
      for (const [chain, set] of old ? sorted(old.chains) : []) {
        if (evict.includes(chain) || lanesOn.some((l) => l.chain === chain)) continue
        const rec = passed.get(chain)
        let placed: number | null | undefined
        if (rec) placed = place(rec)
        else {
          if (!kept.has(set)) kept.set(set, place(old!.sets[set]!))
          placed = kept.get(set)
        }
        if (placed === undefined) return null
        b.insert(chain, placed)
      }
      const over: bigint[] = []
      for (const l of ordered) {
        const placed = place(passed.get(l.chain)!)
        if (placed === undefined) over.push(l.chain)
        else b.insert(l.chain, placed)
      }
      return { b, over }
    })()
    const refuses = (over: readonly bigint[]) =>
      lanesOn.some((l) => l.incumbent && !l.current && over.includes(l.chain))
    if (fast && !refuses(fast.over))
      return {
        section: { sets: fast.b.sets, chains: fast.b.chains },
        over: fast.over,
        dropped: [],
        slow: false,
      }
    // slow path
    const b = builder()
    const slots: MSched[] = [def]
    const slotsHas = (c: MSched) => slots.some((s) => same(s, c))
    const slotsInsert = (c: MSched) => {
      if (slotsHas(c)) return
      if (slots.length >= MAX_SLOTS) throw new Refused('MintCcvSetCapExceeded')
      slots.push(c)
    }
    const lane = (chain: bigint) => lanesOn.find((l) => l.chain === chain)
    const places = (chain: bigint) =>
      !!lane(chain) || (!evict.includes(chain) && !!old?.chains.has(chain))
    let nothingPending = !def.pending && [...passed].every(([c, r]) => !r.pending || !places(c))
    if (old) {
      const reserved = new Set<number>()
      const live = new Set<number>()
      for (const [chain, set] of old.chains) {
        if (evict.includes(chain)) continue
        live.add(set)
        const l = lane(chain)
        const rec = passed.get(chain)
        const keep =
          l && !l.incumbent
            ? false
            : !rec
              ? true
              : (!mStale(old.sets[set]!, rec) || mWorksLater(old.sets[set]!, rec)) && !l?.current
        if (keep) reserved.add(set)
      }
      old.sets.forEach((s, at) => {
        if (reserved.has(at)) slotsInsert(s)
        if (live.has(at) && s.pending) nothingPending = false
      })
    }
    const placeIn = (c: MSched, cap: number): number | null | undefined => {
      const f = b.find(c)
      if (f !== undefined) return f
      if (!slotsHas(c)) {
        if (slots.length >= cap) return undefined
        slotsInsert(c)
      }
      return b.push(c)
    }
    const placeReserved = (c: MSched): number | null => {
      const f = b.find(c)
      if (f !== undefined) return f
      if (!slotsHas(c)) throw new Refused('MintCcvSetCapExceeded')
      return b.push(c)
    }
    const update = (
      set: MSched,
      rec: MSched,
      laneCurrent: boolean | null,
    ): { placed: number | null } | 'dropped' | 'over' => {
      const st = mStale(set, rec)
      const placed = placeIn(rec, !st || nothingPending ? MAX_SLOTS : MAX_SETS)
      if (placed !== undefined) return { placed }
      if (laneCurrent === true) return 'over'
      if (st && !mWorksLater(set, rec)) return 'dropped'
      return { placed: placeReserved(set) }
    }
    const dropped: bigint[] = []
    const over: bigint[] = []
    const kept = new Map<number, number | null>()
    for (const [chain, set] of old ? sorted(old.chains) : []) {
      if (evict.includes(chain) || lane(chain)) continue
      const rec = passed.get(chain)
      if (!rec) {
        if (!kept.has(set)) kept.set(set, placeReserved(old!.sets[set]!))
        b.insert(chain, kept.get(set)!)
        continue
      }
      const u = update(old!.sets[set]!, rec, null)
      if (u === 'dropped') dropped.push(chain)
      else if (u !== 'over') b.insert(chain, u.placed)
    }
    for (const l of ordered) {
      const rec = passed.get(l.chain)!
      const entry = l.incumbent ? old?.chains.get(l.chain) : undefined
      const u =
        entry !== undefined
          ? update(old!.sets[entry]!, rec, l.current)
          : (() => {
              const placed = placeIn(rec, MAX_SETS)
              return placed === undefined ? ('over' as const) : { placed }
            })()
      if (u === 'dropped') dropped.push(l.chain)
      else if (u === 'over') over.push(l.chain)
      else b.insert(l.chain, u.placed)
    }
    return { section: { sets: b.sets, chains: b.chains }, over, dropped, slow: true }
  } catch (err) {
    if (err instanceof Refused) return { error: err.message }
    throw err
  }
}

/** One member's request to {@link modelSyncMember}. */
export type MRequest = {
  /** Lanes passed, with whether they are asked off. */
  lanes: { chain: bigint; off: boolean }[]
  evict: bigint[]
  ownerWritable: boolean
  /**
   * Fix round 3 (fork F-1): the instruction's heap, shared by its members in order (a bump
   * allocator): when given, the program's `require_heap` checks run against it
   * ({@link modelInstructionHeap}).
   */
  heap?: ModelHeap
}

/**
 * One instruction's heap: what is left, and the event buffer's capacity (`EventRun::new` starts
 * with 256 B, `reserve` replaces it by a larger one, leaking the old).
 */
export type ModelHeap = {
  free: number
  eventCap: number
  /** The least room any check left (its free bytes less its need), for sweeps. */
  minSpare: number
}

/** `require_heap`: refuses by name, else records the room the check left. */
const requireHeap = (heap: ModelHeap, need: number): boolean => {
  heap.minSpare = Math.min(heap.minSpare, heap.free - need)
  return need <= heap.free
}

/**
 * The program's heap at 19508f7, from its own measurements (`46-implementation-2i-e.md` §5,
 * `TestTokenPoolMintCcvs2iEMaxSection`, heap-log build): free bytes before the records of a
 * 256-chain fenced group (24,392 at the merge check with no record and no lane); a maximal record
 * (8 + 8 in force, 8 + 8 pending) takes 1,274 B (≈ 250 + 32 per key, at least the 1,052 measured
 * on small records); a lane 1,790 B; the old section's decode its body + 7 B per entry + 80 B per
 * set (+45); the merge 16 B per entry (+120). Checks (`mint_ccvs.rs:137, 298, 377, 410`): records
 * `1,152·n + 3,072`, lanes `1,856·l + 3,072`, `merge_heap` = body + 23·entries + 128·sets +
 * 16·lane entries + 1,024, then the changed list `16·(changed + dropped) + 32·lane entries + 1,024`.
 */
export const MODEL_HEAP_FREE = 24_392

/** A record's heap: 250 + 32 B per key, at least 1,052 B. */
export const modelRecordHeap = (r: MSched): number => {
  const keys = (lists: string) =>
    lists.split('|').reduce((n, l) => n + (l ? l.split(',').length : 0), 0)
  return Math.max(1_052, 250 + 32 * (keys(r.now) + (r.pending ? keys(r.pending.lists) : 0)))
}

/**
 * `sync_member_ccvs`'s record check and decodes: the heap left for the members, or the refusal.
 */
export function modelInstructionHeap(
  records: readonly MSched[],
  free = MODEL_HEAP_FREE,
  /** Fix round 4 (recheck 3 H-3): a named source's `Policy` decode, on top of the group's. */
  sourceHeap = 0,
  /**
   * Recheck 4 R4-1: the member requests of the params (`Vec<MemberCcvSync>`, 40 B each with its
   * `evict_chains` vector, 8 B a chain); the measured baseline holds one with no eviction.
   */
  members: readonly { evict: number }[] = [],
): ModelHeap | { error: string } {
  const start =
    free -
    sourceHeap -
    40 * Math.max(0, members.length - 1) -
    8 * members.reduce((n, m) => n + m.evict, 0)
  const heap: ModelHeap = { free: start, eventCap: 256, minSpare: Number.POSITIVE_INFINITY }
  // 2i-f (60c84d3, `mint_ccvs.rs:138-146`): 32 B per member request reserved in the first check,
  // then `DeferredRefunds::with_capacity(members)` allocated after the records
  const refunds = 32 * members.length
  if (!requireHeap(heap, 1_152 * records.length + refunds + 3_072))
    return { error: 'MintCcvBatchTooLarge' }
  heap.free -= records.reduce((n, r) => n + modelRecordHeap(r), 0) + refunds
  return heap
}

/** Chains whose entry was added, removed or now serves another schedule (`walk_changed`). */
const changedCount = (next: MSection, old: MSection | null): number => {
  const chains = new Set([...next.chains.keys(), ...(old?.chains.keys() ?? [])])
  let n = 0
  for (const c of chains) {
    const a = next.chains.get(c)
    const b = old?.chains.get(c)
    if (a === undefined || b === undefined || !same(next.sets[a]!, old!.sets[b]!)) n++
  }
  return n
}

/**
 * A member's lanes: flagged (`CCV_FROM_MINT`), lane copy current, and whether the lane's SECURITY
 * source is the synced one (`serves`, default true), by chain.
 */
export type MLanes = Map<bigint, { flagged: boolean; current: boolean; serves?: boolean }>

/** `copy_len` of a schedule (lists as `outbound|inbound`, keys comma-separated). */
const copyLen = (s: MSched): number => {
  const keys = (lists: string) =>
    lists.split('|').reduce((n, l) => n + 4 + 32 * (l ? l.split(',').length : 0), 0)
  return keys(s.now) + 8 + 1 + (s.pending ? keys(s.pending.lists) + 16 : 0)
}
/** `SectionRef::encoded_len`: 42 fixed bytes, every set's `copy_len`, 9 B per entry. */
export const modelSectionLen = (s: MSection): number =>
  42 + s.sets.reduce((n, x) => n + copyLen(x), 0) + 9 * s.chains.size

/**
 * `sync_member` for one member of the source: the lanes (a lane serving another source, or asked
 * off, is evicted; asked off while serving and flagged it needs its record and a current lane
 * copy), the merge, 6217, the shrink rule (6003 `InvalidInputs`: the section shrinks and the owner's
 * wallet is read only), then the lane flags and the event lists. `lanes` changes only when the
 * sync lands (a refusal reverts the transaction).
 */
export function modelSyncMember(
  old: MSection | null,
  def: MSched,
  passed: Iterable<readonly [bigint, MSched]>,
  lanes: MLanes,
  request: MRequest,
):
  | {
      section: MSection
      lanesOn: bigint[]
      lanesOff: bigint[]
      over: bigint[]
      dropped: bigint[]
      slow: boolean
    }
  | { error: string } {
  const records = [...passed]
  const has = (chain: bigint) => records.some(([c]) => c === chain)
  const lanesOn: MLaneOn[] = []
  const evict = [...request.evict]
  const state = (chain: bigint) =>
    lanes.get(chain) ?? { flagged: false, current: false, serves: true }
  for (const l of request.lanes) {
    const st = state(l.chain)
    const serves = st.serves ?? true
    if (serves && l.off && st.flagged && !(has(l.chain) && st.current))
      return { error: 'MintCcvLaneCopyStale' }
    if (serves && !l.off)
      lanesOn.push({ chain: l.chain, incumbent: st.flagged, current: st.current })
    else evict.push(l.chain)
  }
  const heap = request.heap
  const laneEntries = request.lanes.length + request.evict.length
  if (heap) {
    if (!requireHeap(heap, 1_856 * request.lanes.length + 3_072))
      return { error: 'MintCcvBatchTooLarge' }
    heap.free -= 1_790 * request.lanes.length
    const oldLen = old ? (old.storedLen ?? modelSectionLen(old)) : 0
    const entries = old?.chains.size ?? 0
    const sets = old?.sets.length ?? 0
    if (!requireHeap(heap, oldLen + 23 * entries + 128 * sets + 16 * laneEntries + 1_024))
      return { error: 'MintCcvBatchTooLarge' }
    heap.free -= old ? oldLen + 7 * entries + 80 * sets + 45 : 0
  }
  const merged = modelMergeMember(old, def, records, lanesOn, evict)
  if ('error' in merged) return merged
  if (merged.dropped.length && !request.ownerWritable)
    return { error: 'MintCcvOwnerWalletReadOnly' }
  if (heap) {
    // recheck 3 H-3: `Work::new` sizes the builder's entries by the old entries plus the lanes
    // (`btp/mint_ccv.rs:907`), 16 B each; the slow path's `dropped` by the records passed
    heap.free -= 16 * ((old?.chains.size ?? 0) + lanesOn.length) + 120
    if (merged.slow) heap.free -= 8 * records.length
    const changed = changedCount(merged.section, old)
    if (!requireHeap(heap, 16 * (changed + merged.dropped.length) + 32 * laneEntries + 1_024))
      return { error: 'MintCcvBatchTooLarge' }
    // the changed list (8 B each) and the two lane lists (8 B a lane each)
    heap.free -= 8 * changed + 16 * request.lanes.length
  }
  if (
    old &&
    modelSectionLen(merged.section) < (old.storedLen ?? modelSectionLen(old)) &&
    !request.ownerWritable
  )
    return { error: 'InvalidInputs' }
  const next = new Map(lanes)
  const on: bigint[] = []
  const off: bigint[] = []
  for (const l of request.lanes) {
    const st = state(l.chain)
    let isOn = (st.serves ?? true) && !l.off
    if (isOn && merged.over.includes(l.chain)) {
      if (st.flagged && !st.current) return { error: 'MintCcvMapFull' }
      isOn = false
    }
    if (!isOn) off.push(l.chain)
    else if (!merged.dropped.includes(l.chain)) on.push(l.chain)
    next.set(l.chain, { ...st, flagged: isOn })
  }
  if (heap) {
    // recheck 3 H-1/H-3, from `sync_member` and the handler (`bmg/mint_ccvs.rs` at 19508f7): the
    // section header (`Vec::with_capacity(46)`, :429); a resize's transfer CPI when the length
    // changes (2 metas, 12 B data, 2 account infos); the event (`synced_event_len` :167), a larger
    // buffer when it outgrows the last (`EventRun::reserve`), and `invoke_signed`'s copy of the
    // instruction (one meta and the data); the next member's `StateSections::parse` (a pushed
    // `Vec` of capacity 4 × the 72-B `StateSection`: recheck 4 R4-1)
    const event =
      16 +
      64 +
      1 +
      4 * 5 +
      1 +
      2 +
      8 *
        (changedCount(merged.section, old) +
          on.length +
          off.length +
          merged.over.length +
          merged.dropped.length)
    heap.free -= 46
    if (!old || modelSectionLen(merged.section) !== (old.storedLen ?? modelSectionLen(old)))
      heap.free -= 68 + 12 + 2 * 48
    if (event > heap.eventCap) {
      heap.free -= event
      heap.eventCap = event
    }
    heap.free -= 34 + event + 288
  }
  for (const [c, v] of next) lanes.set(c, v)
  return {
    section: merged.section,
    lanesOn: on,
    lanesOff: off,
    over: merged.over,
    dropped: merged.dropped,
    slow: merged.slow,
  }
}
