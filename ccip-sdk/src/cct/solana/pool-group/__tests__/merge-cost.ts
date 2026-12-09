/**
 * A test model of `sync_member_ccvs`'s merge for one member, written from the program at
 * `chainlink-ccip-solana-2h@8047eab` (not from the SDK): `merge_section` with `Builder::place`
 * (`base-token-pool/src/mint_ccv.rs`), `walk_changed` (run twice: `changed_count`, then
 * `changed_entries_sized`) and `SectionRef::encoded_len`. It counts the work that grows with the
 * section, so a test can price what a later slice's landing adds over its simulation.
 */

import {
  MEMBER_CCV_CU_PER_BYTE,
  MEMBER_CCV_CU_PER_ENTRY,
  MEMBER_CCV_CU_PER_SET_COMPARE,
} from '../operations/member-ccvs.ts'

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
  /** Of those, `Builder::place`'s (set 0, then `position` over every set held). */
  placeCompares: number
  /** Of those, `walk_changed`'s (one per distinct (new set, old set) pair, twice). */
  walkCompares: number
  /** Placements, and the most `same_schedule` calls one of them made. */
  placements: number
  maxPerPlacement: number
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
  let placements = 0
  let maxPerPlacement = 0
  const sets: ModelSet[] = [def]
  const chains = new Map<bigint, number>()
  // `Builder::place`: set 0 compared first, then `position` over every set held (set 0 again)
  const place = (set: ModelSet): number | null | undefined => {
    const onDefault = set.key === sets[0]!.key
    const at = sets.findIndex((x) => x.key === set.key)
    const calls = onDefault ? 1 : 1 + (at >= 0 ? at + 1 : sets.length)
    compares += calls
    placements += 1
    maxPerPlacement = Math.max(maxPerPlacement, calls)
    if (onDefault) return null
    if (at >= 0) return at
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
  const placeCompares = compares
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
    placeCompares,
    walkCompares: compares - placeCompares,
    placements,
    maxPerPlacement,
    bytes: 2 * oldLen + modelEncodedLen(section),
    oldEntries: old?.chains.size ?? 0,
    section,
  }
}

/**
 * The CU of a merge's work at the SDK's own prices (review 43 m-6: a test that prices below the SDK
 * cannot show its bound too low): {@link MEMBER_CCV_CU_PER_SET_COMPARE} per `same_schedule`,
 * {@link MEMBER_CCV_CU_PER_BYTE} over the three byte loops (a third per byte per loop), and
 * {@link MEMBER_CCV_CU_PER_ENTRY} per old entry.
 */
export const modelCost = (w: Pick<MergeWork, 'compares' | 'bytes' | 'oldEntries'>): number =>
  MEMBER_CCV_CU_PER_SET_COMPARE * w.compares +
  Math.ceil((MEMBER_CCV_CU_PER_BYTE / 3) * w.bytes) +
  MEMBER_CCV_CU_PER_ENTRY * w.oldEntries
