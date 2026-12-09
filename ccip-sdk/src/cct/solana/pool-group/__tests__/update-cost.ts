/**
 * A test model of `update_member_remote_tokens`'s work on one section, written from the program at
 * `chainlink-ccip-solana-2h@f00a2e9` (`base-token-pool/src/member_section.rs`), not from the SDK:
 * - `MemberRef` load, `plan_update`, `execute_update` and `validate_section` each walk every stored
 *   entry once;
 * - `plan_update` (`:541-545`) binary-searches `drop` for every stored chain, and checks each
 *   explicit entry against each `set` entry for a merge target (`:556-570`);
 * - `survivors_of` (`:603-608`) searches again for every chain of a lifted target, and
 *   `encode_entry` (`:499-511`) pushes 8 bytes per appended chain;
 * - `execute_update` (`:688-722`) skips a lifted entry; for any other entry with chains it searches
 *   every chain to count its survivors, and when the entry changes or moves searches every chain
 *   again while it copies the survivors (8 bytes each);
 * - `validate_section` (`:782-790`) pushes every listed chain, sorts them and compares each pair.
 * It counts that work, so a test can price what an update's landing adds over its simulation.
 */

import {
  type MemberRemoteTokensUpdate,
  type MemberSectionEntry,
  memberEntryLen,
} from '../member-remote-tokens.ts'

/** The work of one update, by the program's loops. */
export type UpdateWork = {
  /** Entry walks (four passes over the stored section). */
  walks: number
  /** Binary searches over `drop`, and the steps of each. */
  searches: number
  searchSteps: number
  /** Merge-target checks (explicit entry × `set` entry). */
  targetChecks: number
  /** 8-byte chain copies (`survivors_of` pushes, execute's writes, the `set` chains appended). */
  copies: number
  /** Chains validated (pushed, sorted, compared pairwise). */
  validated: number
}

/**
 * The work of `update` on `section` (both as the simulator stores them; `out` is the section the
 * update leaves, from the simulator).
 */
export function modelUpdateWork(
  section: readonly MemberSectionEntry[],
  update: MemberRemoteTokensUpdate,
  out: readonly MemberSectionEntry[],
): UpdateWork {
  const drop = new Set([...update.remove, ...update.set.flatMap((e) => e.chains)])
  const steps = Math.ceil(Math.log2(drop.size + 1))
  const stored = section.reduce((n, e) => n + e.chains.length, 0)
  const explicit = section.filter((e) => e.chains.length > 0 && e.token.length > 0)
  // the lifted entries: each explicit `set` entry's merge target, the exclusion when one is set
  const lifted = new Set<MemberSectionEntry>()
  for (const w of update.set.filter((e) => e.token.length > 0)) {
    const t = explicit.find(
      (e) => !lifted.has(e) && e.decimals === w.decimals && e.token.equals(w.token),
    )
    if (t) lifted.add(t)
  }
  if (update.set.some((e) => e.token.length === 0)) {
    const x = section.find((e) => e.token.length === 0 && e.chains.length > 0)
    if (x) lifted.add(x)
  }
  let searches = stored
  let copies = update.set.reduce((n, e) => n + e.chains.length, 0)
  for (const e of lifted) {
    searches += e.chains.length
    copies += e.chains.filter((c) => !drop.has(c)).length
  }
  // execute: the write cursor against each entry's offset (an entry before the first change stays)
  let read = 4
  let write = 4
  for (const e of section) {
    const at = read
    read += memberEntryLen(e)
    if (lifted.has(e)) continue
    if (!e.chains.length) {
      write += memberEntryLen(e)
      continue
    }
    searches += e.chains.length
    const kept = e.chains.filter((c) => !drop.has(c))
    if (!kept.length) continue
    if (write === at && kept.length === e.chains.length) {
      write = read
      continue
    }
    searches += e.chains.length
    copies += kept.length
    write += memberEntryLen({ ...e, chains: kept })
  }
  return {
    walks: 4 * section.length,
    searches,
    searchSteps: searches * steps,
    targetChecks: explicit.length * update.set.length,
    copies,
    validated: out.reduce((n, e) => n + e.chains.length, 0),
  }
}

/**
 * The CU of that work, priced from the f00a2e9 profile at 256 × 64 B (`41-implementation-2i-d.md`
 * §4.3: load 39k, plan 97k, execute 90k, validate 62k): ~150 CU per entry walk, 64 CU per
 * merge-target check (the measured ~16k per `set` entry at 256 entries), a search step and a chain
 * read 24 CU each, an 8-byte copy 40 CU, and per validated chain its push, its share of the sort
 * (`log2 n` comparisons) and the pairwise check (20 + 12 log2 n + 10 CU).
 */
export function modelUpdateCost(w: UpdateWork): number {
  const sortShare = w.validated > 1 ? Math.ceil(Math.log2(w.validated)) : 0
  return (
    150 * w.walks +
    64 * w.targetChecks +
    24 * (w.searches + w.searchSteps) +
    40 * w.copies +
    w.validated * (20 + 12 * sortShare + 10)
  )
}
