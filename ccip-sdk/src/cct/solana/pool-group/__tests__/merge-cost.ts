/**
 * A test model of `sync_member_ccvs`'s merge for one member, written from the program at
 * `chainlink-ccip-solana-2h@8047eab` (not from the SDK): `merge_section` with `Builder::place`
 * (`base-token-pool/src/mint_ccv.rs`), `walk_changed` (run twice: `changed_count`, then
 * `changed_entries_sized`) and `SectionRef::encoded_len`. It counts the work that grows with the
 * section, so a test can price what a later slice's landing adds over its simulation.
 */

/** A schedule: its identity and its `copy_len`. */
export type ModelSet = { key: string; bytes: number }
/** A section: its sets (set 0 the default) and its entries (chain → set index). */
export type ModelSection = { sets: ModelSet[]; chains: Map<bigint, number> }

/** `SectionRef::encoded_len`: 42 fixed bytes, every set's `copy_len`, 9 B per entry. */
export const modelEncodedLen = (s: ModelSection): number =>
  42 + s.sets.reduce((a, x) => a + x.bytes, 0) + 9 * s.chains.size

/** The work one merge does, by the program's loops. */
export type MergeWork = {
  /** `same_schedule` calls (`place`: set 0 then `position`; `walk_changed`: each pair once). */
  compares: number
  /** Bytes read (old body: view parse + decode) and written (new body: serialize). */
  bytes: number
  /** Old entries iterated (each scans `evict`, `lanes_on` and the passed records). */
  oldEntries: number
  /** The section written. */
  section: ModelSection
}

/**
 * Merges `passed` (chain → the record's set) into `old` (none: a first section) with `lanes`
 * moving on (each with its record passed), as `merge_section` does; no eviction.
 */
export function modelMerge(
  old: ModelSection | undefined,
  def: ModelSet,
  passed: ReadonlyMap<bigint, ModelSet>,
  lanes: readonly bigint[],
): MergeWork {
  let compares = 0
  const sets: ModelSet[] = [def]
  const chains = new Map<bigint, number>()
  // `Builder::place`: set 0 compared first, then `position` over every set held
  const place = (set: ModelSet): number | null | undefined => {
    compares += 1
    if (set.key === sets[0]!.key) return null
    for (let i = 0; i < sets.length; i++) {
      compares += 1
      if (sets[i]!.key === set.key) return i
    }
    if (sets.length < 8) {
      sets.push(set)
      return sets.length - 1
    }
    return undefined
  }
  if (old) {
    const kept = new Map<number, number | null | undefined>()
    for (const [chain, at] of [...old.chains].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
      if (lanes.includes(chain)) continue
      const record = passed.get(chain)
      let placed: number | null | undefined
      if (record) placed = place(record)
      else if (kept.has(at)) placed = kept.get(at)
      else {
        placed = place(old.sets[at]!)
        kept.set(at, placed)
      }
      if (placed === undefined) throw new Error('MintCcvMapFull')
      if (placed !== null) chains.set(chain, placed)
    }
  }
  for (const chain of [...lanes].sort((a, b) => (a < b ? -1 : 1))) {
    const placed = place(passed.get(chain)!)
    if (placed !== undefined && placed !== null) chains.set(chain, placed)
  }
  const section = { sets, chains }
  // `walk_changed`, twice: one `same_schedule` per distinct (new set, old set) pair of a chain in both
  if (old) {
    const pairs = new Set<string>()
    for (const [chain, n] of chains) {
      const o = old.chains.get(chain)
      if (o !== undefined) pairs.add(`${n}:${o}`)
    }
    compares += 2 * pairs.size
  }
  const oldLen = old ? modelEncodedLen(old) : 0
  return {
    compares,
    bytes: 2 * oldLen + modelEncodedLen(section),
    oldEntries: old?.chains.size ?? 0,
    section,
  }
}

/**
 * The CU a merge's work costs at most, by the program's own figure (`walk_changed`: ~1.5k CU for
 * a maximal schedule comparison, i.e. ~1.41 CU per compared byte of its 1,065-byte `copy_len`)
 * for every byte loop, and a scan of up to 64 passed accounts (~5 CU each) per old entry.
 */
export const modelCost = (w: Pick<MergeWork, 'compares' | 'bytes' | 'oldEntries'>): number =>
  1_500 * w.compares + Math.ceil((1_500 / 1_065) * w.bytes) + 5 * 64 * w.oldEntries
