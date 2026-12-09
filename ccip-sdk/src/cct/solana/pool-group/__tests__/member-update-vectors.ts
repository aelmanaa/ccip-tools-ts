/**
 * The program's own random cases for `update_member_remote_tokens` (chainlink-ccip-solana 9aa10b7,
 * `base-token-pool/src/member_section/tests.rs`: `Rng`, `token`, `random_list`, `random_update`),
 * ported to TS so a case's inputs are rebuilt here from the seed; the expected outcomes come from
 * the program's `member_section.rs` itself (`member-update-vectors-9aa10b7.json`; regenerated from
 * f00a2e9 with the same cases and outcomes, byte for byte: fix round 1 changed only the capacity of
 * the re-check's and the owner index's buffers).
 *
 * The fixture is produced by `docs-cct-foundry-notes/solana-groups/tools/vecgen-2id/gen.sh 9aa10b7
 * 1000`: it copies `member_section.rs` from the program at that ref (Anchor derives and the test
 * module dropped, `anchor_lang` shimmed), draws the same cases with the program's generators, and
 * runs `check_update_shape`, `plan_update`, `owner_may_update` (`member_list` false, true) and
 * `apply_planned`. Each line: `[input hash, outcome]`, the outcome an error name or `[result hash,
 * result length, chain_count, entry_count, owner (MemberList off), owner (MemberList on), result +
 * tail hash, tail length]` (review 43 n-1: the update run again with {@link tailOf} after the
 * section, `rewrite_with_tail`); hashes are FNV-1a 64 (the input: the old section, the removals as
 * u64 LE, the set as a section, the uniform as 0 keep, 1 clear, 2 + u32 length + token +
 * decimals). After the random cases come {@link CORRUPT_CASES} whose stored list lists a chain
 * twice: the re-validation refuses them (`InvalidMemberRemoteTokens`).
 */

import { Buffer } from 'buffer'

import {
  type MemberRemoteTokensUpdate,
  type MemberSectionEntry,
  encodeMemberSection,
} from '../member-remote-tokens.ts'

const MASK = (1n << 64n) - 1n

/** `Rng` (xorshift64*). */
export class Rng {
  private s: bigint
  constructor(seed: bigint) {
    this.s = ((seed * 0x9e37_79b9_7f4a_7c15n) & MASK) | 1n
  }
  next(): bigint {
    let x = this.s
    x ^= x >> 12n
    x ^= (x << 25n) & MASK
    x ^= x >> 27n
    this.s = x
    return (x * 0x2545_f491_4f6c_dd1dn) & MASK
  }
  below(n: number): number {
    return Number(this.next() % BigInt(Math.max(n, 1)))
  }
  chance(percent: number): boolean {
    return this.below(100) < percent
  }
}

/** `token(id, len)`. */
export function token(id: number, len: number): Buffer {
  const b = Buffer.alloc(Math.max(len, 1), 0x77)
  b[0] = (id + 1) & 0xff
  if (len > 1) b[1] = (id >> 8) & 0xff
  return b
}

const entry = (chains: bigint[], t: Buffer, decimals: number): MemberSectionEntry => ({
  chains,
  token: t,
  decimals,
})
const LENS = [1, 20, 32, 64]
const DECS = [6, 18]

/** `random_list(rng, max_chains, universe)`. */
export function randomList(rng: Rng, maxChains: number, universe: number): MemberSectionEntry[] {
  const pick = rng.below(4)
  const count =
    pick === 0
      ? rng.below(4)
      : pick === 1
        ? rng.below(40)
        : pick === 2
          ? rng.below(maxChains + 1)
          : Math.max(0, maxChains - rng.below(3))
  const pool = Array.from({ length: universe }, (_, i) => BigInt(i + 1))
  for (let i = pool.length - 1; i >= 1; i--) {
    const j = rng.below(i + 1)
    ;[pool[i], pool[j]] = [pool[j]!, pool[i]!]
  }
  const chains = pool.slice(0, Math.min(count, pool.length))
  const list: MemberSectionEntry[] = []
  const exclusion: bigint[] = []
  let at = 0
  while (at < chains.length) {
    const span = rng.chance(30) ? 40 : 4
    const take = 1 + rng.below(span)
    const part = chains.slice(at, Math.min(at + take, chains.length))
    at += part.length
    if (rng.chance(12)) {
      exclusion.push(...part)
      continue
    }
    const id = rng.below(12)
    list.push(entry(part, token(id, LENS[id % 4]!), DECS[id % 2]!))
  }
  if (exclusion.length)
    list.splice(rng.below(list.length + 1), 0, entry(exclusion, Buffer.alloc(0), 0))
  if (rng.chance(50)) {
    const found = list.find((e) => e.token.length > 0)
    let t: Buffer
    let d: number
    if (found && rng.chance(40)) {
      t = found.token
      d = found.decimals
    } else {
      const id = rng.below(12)
      t = token(id, LENS[id % 4]!)
      d = DECS[id % 2]!
    }
    list.splice(rng.below(list.length + 1), 0, entry([], t, d))
  }
  return list
}

/** `random_update(rng, old, universe)`. */
export function randomUpdate(
  rng: Rng,
  old: readonly MemberSectionEntry[],
  universe: number,
): MemberRemoteTokensUpdate {
  const listed = old.flatMap((e) => e.chains)
  const uniformEntry = old.find((e) => e.chains.length === 0 && e.token.length > 0)
  const used: bigint[] = []
  const fresh = (): bigint => {
    for (let k = 0; k < 8; k++) {
      const c =
        listed.length && rng.chance(50)
          ? listed[rng.below(listed.length)]!
          : BigInt(1 + rng.below(universe))
      if (!used.includes(c) || rng.chance(2)) {
        used.push(c)
        return c
      }
    }
    const c = BigInt(universe + 1 + rng.below(1000))
    used.push(c)
    return c
  }
  const remove: bigint[] = []
  const removals = rng.chance(20) ? 30 : 4
  for (let k = 0, n = rng.below(removals); k < n; k++) {
    if (listed.length && rng.chance(85)) {
      const c = listed[rng.below(listed.length)]!
      if (!used.includes(c) || rng.chance(3)) {
        used.push(c)
        remove.push(c)
      }
    } else remove.push(fresh())
  }
  const set: MemberSectionEntry[] = []
  for (let k = 0, n = rng.below(5); k < n; k++) {
    const span = rng.chance(15) ? 60 : 5
    const count = rng.chance(3) ? 0 : 1 + rng.below(span)
    const chains = Array.from({ length: count }, () => (rng.chance(1) ? 0n : fresh()))
    const arm = rng.below(10)
    let e: MemberSectionEntry
    if (arm === 0) e = entry(chains, Buffer.alloc(0), rng.chance(10) ? 6 : 0)
    else if (arm === 1 && uniformEntry) e = entry(chains, uniformEntry.token, uniformEntry.decimals)
    else if (arm === 2 && rng.chance(30)) e = entry(chains, Buffer.alloc(20), 18)
    else if (arm === 3 && rng.chance(30)) e = entry(chains, token(1, 65), 18)
    else {
      const id = rng.below(12)
      e = entry(chains, token(id, LENS[id % 4]!), DECS[id % 2]!)
    }
    set.push(e)
  }
  const arm = rng.below(6)
  let uniform: MemberRemoteTokensUpdate['uniform'] = { kind: 'keep' }
  if (arm === 0) uniform = { kind: 'clear' }
  else if (arm === 1) {
    const id = rng.below(12)
    uniform = { kind: 'set', token: token(id, LENS[id % 4]!), decimals: DECS[id % 2]! }
  } else if (arm === 2 && rng.chance(20))
    uniform = { kind: 'set', token: Buffer.alloc(0), decimals: 6 }
  else if (arm === 3 && uniformEntry)
    uniform = { kind: 'set', token: uniformEntry.token, decimals: uniformEntry.decimals }
  return { remove, set, uniform }
}

/** FNV-1a 64, as lowercase hex (16 digits). */
export function fnv(bytes: Buffer): string {
  let h = 0xcbf2_9ce4_8422_2325n
  for (const b of bytes) h = ((h ^ BigInt(b)) * 0x0000_0100_0000_01b3n) & MASK
  return h.toString(16).padStart(16, '0')
}

/** The case's input bytes, as the generator hashes them. */
export function inputBytes(
  old: readonly MemberSectionEntry[],
  u: MemberRemoteTokensUpdate,
): Buffer {
  const remove = Buffer.alloc(8 * u.remove.length)
  u.remove.forEach((c, i) => remove.writeBigUInt64LE(c, 8 * i))
  const uniform =
    u.uniform.kind === 'keep'
      ? Buffer.from([0])
      : u.uniform.kind === 'clear'
        ? Buffer.from([1])
        : Buffer.concat([
            Buffer.from([2]),
            Buffer.from(Uint32Array.of(u.uniform.token.length).buffer),
            u.uniform.token,
            Buffer.from([u.uniform.decimals]),
          ])
  return Buffer.concat([encodeMemberSection(old), remove, encodeMemberSection(u.set), uniform])
}

/** The program's cases in generator order (the generator's `main`: seed 0x2d1d). */
export function* programCases(n: number) {
  const rng = new Rng(0x2d1dn)
  for (let i = 0; i < n; i++) {
    const universe = i % 5 === 0 ? 300 : 60
    const old = randomList(rng, i % 7 === 0 ? 256 : 40, universe)
    const update = randomUpdate(rng, old, universe)
    yield { old, update }
  }
}

/** The bytes after the section in case `i` (`tail_of`): 1-97 bytes. */
export const tailOf = (i: number): Buffer =>
  Buffer.from(Array.from({ length: 1 + (i % 97) }, (_, k) => (k * 31 + i) & 0xff))

/** The generator's corrupt cases, after the random ones (`CORRUPT`). */
export const CORRUPT_CASES = 20

/**
 * `corrupt_case(k)`: a random list (its own seed) with an explicit entry appended that lists its
 * first chain again, and an update setting one fresh chain.
 */
export function corruptCase(k: number): {
  old: MemberSectionEntry[]
  update: MemberRemoteTokensUpdate
} {
  const rng = new Rng(0xbad0n + BigInt(k))
  let old = randomList(rng, 40, 60)
  while (old.every((e) => !e.chains.length)) old = randomList(rng, 40, 60)
  const first = old.find((e) => e.chains.length)!.chains[0]!
  old.push(entry([first], token(99, 20), 6))
  return {
    old,
    update: {
      remove: [],
      set: [entry([1060n + BigInt(k)], token(3, 20), 18)],
      uniform: { kind: 'keep' },
    },
  }
}
