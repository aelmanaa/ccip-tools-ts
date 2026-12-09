/**
 * 2i-d: the offline simulator of `update_member_remote_tokens` against the program's own outcomes
 * (1,000 cases drawn by the program's generators and run through its `member_section.rs` at
 * 9aa10b7), the program's named unit cases (U2 golden vector, U3 refusals and precedence, M1, M13,
 * M14), and the planner's rules (design §12, review m7).
 */

import { Buffer } from 'buffer'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'

import { PublicKey } from '@solana/web3.js'

import {
  CORRUPT_CASES,
  corruptCase,
  fnv,
  inputBytes,
  programCases,
  tailOf,
  token,
} from './__tests__/member-update-vectors.ts'
import {
  type MemberRemoteTokensMeaning,
  type MemberRemoteTokensUpdate,
  type MemberSectionEntry,
  MAX_MEMBER_REMOTE_CHAINS,
  encodeMemberSection,
  isReceiverOnlyUpdate,
  meaningOf,
  memberUpdateSteps,
  planMemberRemoteTokensUpdates,
  sameMeaning,
  simulateMemberRemoteTokensUpdate,
} from './member-remote-tokens.ts'
import { memberWants, resolveMemberRemoteToken } from './operations/member-sources.ts'

const e = (chains: (number | bigint)[], t: Buffer, decimals: number): MemberSectionEntry => ({
  chains: chains.map(BigInt),
  token: t,
  decimals,
})
const NONE = Buffer.alloc(0)
const up = (
  remove: number[],
  set: MemberSectionEntry[],
  uniform: MemberRemoteTokensUpdate['uniform'] = { kind: 'keep' },
): MemberRemoteTokensUpdate => ({ remove: remove.map(BigInt), set, uniform })
const run = (
  old: MemberSectionEntry[],
  u: MemberRemoteTokensUpdate,
  owner?: { memberList: boolean },
) => simulateMemberRemoteTokensUpdate(old, u, owner ? { owner } : {})
const errorOf = (old: MemberSectionEntry[], u: MemberRemoteTokensUpdate) => {
  const out = run(old, u)
  return out.ok ? 'ok' : out.error
}

type Vector = [string, string | [string, number, number, number, number, number, string, number]]
const VECTORS = JSON.parse(
  readFileSync(new URL('./__tests__/member-update-vectors-9aa10b7.json', import.meta.url), 'utf8'),
) as Vector[]

describe('2i-d simulator: the program outcomes (9aa10b7 member_section.rs, its own generators)', () => {
  it('every case: same refusal, or the same section bytes, counts and owner gate', () => {
    let i = 0
    const seen = { ok: 0, refused: 0, ownerOk: 0, big: 0 }
    for (const { old, update } of programCases(VECTORS.length - CORRUPT_CASES)) {
      const [input, want] = VECTORS[i]!
      assert.equal(fnv(inputBytes(old, update)), input, `case ${i}: the ported generator drifted`)
      const got = run(old, update)
      if (old.reduce((n, x) => n + x.chains.length, 0) > 200) seen.big++
      if (typeof want === 'string') {
        assert.equal(got.ok ? 'ok' : got.error, want, `case ${i}`)
        seen.refused++
      } else {
        assert.ok(got.ok, `case ${i}: refused ${got.ok ? '' : got.reason}`)
        const bytes = encodeMemberSection(got.section)
        assert.deepEqual(
          [fnv(bytes), bytes.length, got.chainCount, got.entryCount],
          want.slice(0, 4),
          `case ${i}`,
        )
        // review 43 n-1: with bytes after the section, they follow the written section intact
        const tail = tailOf(i)
        assert.deepEqual(
          [fnv(Buffer.concat([bytes, tail])), tail.length],
          want.slice(6),
          `case ${i}: section + tail`,
        )
        for (const [memberList, allowed] of [
          [false, want[4]],
          [true, want[5]],
        ] as const) {
          const owned = run(old, update, { memberList })
          assert.equal(owned.ok, allowed === 1, `case ${i}: owner gate (MemberList ${memberList})`)
          if (!owned.ok) assert.equal(owned.error, 'Unauthorized')
        }
        seen.ok++
        if (want[4] || want[5]) seen.ownerOk++
      }
      i++
    }
    assert.equal(i, 1000)
    // review 43 n-1: a stored list listing a chain twice is refused by the re-validation
    for (let k = 0; k < CORRUPT_CASES; k++) {
      const { old, update } = corruptCase(k)
      const [input, want] = VECTORS[1000 + k]!
      assert.equal(fnv(inputBytes(old, update)), input, `corrupt case ${k}: the port drifted`)
      assert.equal(want, 'InvalidMemberRemoteTokens')
      const got = run(old, update)
      assert.ok(
        !got.ok && got.error === want && /the result is invalid/.test(got.reason),
        `corrupt case ${k}`,
      )
    }
    assert.equal(VECTORS.length, 1000 + CORRUPT_CASES)
    // the corpus exercises each outcome
    assert.ok(
      seen.ok > 300 && seen.refused > 300 && seen.ownerOk > 50 && seen.big > 5,
      JSON.stringify(seen),
    )
  })
})

describe('2i-d simulator: the program unit cases (member_section/tests.rs)', () => {
  const t = (b: number) => Buffer.alloc(2, b)

  it('U2 golden vector: lifted entries re-appended in set order, then the exclusion, then the uniform', () => {
    const old = [
      e([1, 2], t(0xa), 18),
      e([3], t(0xb), 18),
      e([], t(0xc), 6),
      e([4], NONE, 0),
      e([5, 6], t(0xd), 18),
    ]
    const out = run(old, up([2], [e([7], t(0xa), 18), e([3], NONE, 0)]))
    assert.ok(out.ok)
    const expected = [
      e([], t(0xc), 6),
      e([5, 6], t(0xd), 18),
      e([1, 7], t(0xa), 18),
      e([4, 3], NONE, 0),
    ]
    assert.deepEqual(out.section, expected)
    assert.deepEqual(encodeMemberSection(out.section), encodeMemberSection(expected))
  })

  it('U3 refusals and their precedence (review M4)', () => {
    const old = [e([1, 2], token(1, 20), 18), e([3], NONE, 0), e([], token(2, 20), 6)]
    const ok = e([9], token(3, 20), 18)
    const cases: [MemberRemoteTokensUpdate, string, string][] = [
      [up([], []), 'InvalidInputs', 'empty'],
      [up([1, 1], []), 'InvalidMemberRemoteTokens', 'duplicate in remove'],
      [up([], [e([9, 9], token(3, 20), 18)]), 'InvalidMemberRemoteTokens', 'duplicate in set'],
      [up([9], [ok]), 'InvalidMemberRemoteTokens', 'duplicate across'],
      [up([0], []), 'InvalidMemberRemoteTokens', 'chain 0 (before not-listed)'],
      [up([], [e([0], token(3, 20), 18)]), 'InvalidMemberRemoteTokens', 'chain 0 in set'],
      [up([], [e([], token(3, 20), 18)]), 'InvalidMemberRemoteTokens', 'set entry without chain'],
      [up([], [e([9], Buffer.alloc(20), 18)]), 'InvalidMemberRemoteTokens', 'zero token'],
      [up([], [e([9], token(3, 65), 18)]), 'InvalidMemberRemoteTokens', '65-byte token'],
      [up([], [e([9], NONE, 6)]), 'InvalidMemberRemoteTokens', 'exclusion decimals'],
      [up([], [ok, e([10], token(3, 20), 18)]), 'InvalidMemberRemoteTokens', 'M4: same key twice'],
      [
        up([], [e([9], NONE, 0), e([10], NONE, 0)]),
        'InvalidMemberRemoteTokens',
        'M4: two exclusions',
      ],
      [
        up([], [], { kind: 'set', token: NONE, decimals: 6 }),
        'InvalidMemberRemoteTokens',
        'empty uniform',
      ],
      [
        up([], [], { kind: 'set', token: Buffer.alloc(4), decimals: 6 }),
        'InvalidMemberRemoteTokens',
        'zero uniform',
      ],
      [up([9], []), 'MemberRemoteChainNotListed', 'removing an unlisted chain (M8)'],
      [up([9, 9], []), 'InvalidMemberRemoteTokens', 'shape wins over not-listed'],
    ]
    for (const [u, want, label] of cases) assert.equal(errorOf(old, u), want, label)
    // the cap: the uniform counts none, the exclusion counts (M9)
    const full = Array.from({ length: 256 }, (_, i) => i + 1)
    const big = [
      e(full.slice(0, 200), token(1, 20), 18),
      e(full.slice(200), NONE, 0),
      e([], token(2, 20), 6),
    ]
    assert.equal(errorOf(big, up([], [e([257], token(1, 20), 18)])), 'InvalidMemberRemoteTokens')
    assert.equal(errorOf(big, up([1], [e([257], NONE, 0)])), 'ok')
    assert.equal(
      errorOf(big, up([], [e([5], NONE, 0)], { kind: 'set', token: token(4, 20), decimals: 6 })),
      'ok',
    )
  })

  it("M14: a set entry with the uniform's token and decimals never merges into the uniform entry", () => {
    const u = token(5, 20)
    const out = run([e([], u, 18), e([1], token(6, 20), 18)], up([], [e([5], u, 18)]))
    assert.ok(out.ok)
    assert.deepEqual(out.section, [e([], u, 18), e([1], token(6, 20), 18), e([5], u, 18)])
  })

  it('M1: an explicit entry left with no chain is deleted (it would read as a uniform entry)', () => {
    const out = run([e([1], token(1, 20), 18), e([2], token(2, 20), 18)], up([1], []))
    assert.ok(out.ok)
    assert.deepEqual(out.section, [e([2], token(2, 20), 18)])
  })

  it('M13: the merge target needs the same token and decimals', () => {
    const t4 = token(4, 20)
    const out = run([e([1], t4, 6)], up([], [e([5], t4, 18)]))
    assert.ok(out.ok)
    assert.deepEqual(out.section, [e([1], t4, 6), e([5], t4, 18)])
  })

  it('the exclusion entry is lifted only when the update sets one; otherwise compacted in place', () => {
    const old = [e([1], NONE, 0), e([2], token(1, 20), 18)]
    const moved = run(old, up([], [e([1], token(1, 20), 18)]))
    assert.ok(moved.ok)
    // chain 1 leaves the exclusion (emptied: deleted) and joins the lifted explicit entry
    assert.deepEqual(moved.section, [e([2, 1], token(1, 20), 18)])
    const kept = run([e([1, 3], NONE, 0), e([2], token(1, 20), 18)], up([1], []))
    assert.ok(kept.ok)
    assert.deepEqual(kept.section, [e([3], NONE, 0), e([2], token(1, 20), 18)])
  })

  it("the owner gate: opt-out into the exclusion and a clear are the owner's; a new token or uniform is not", () => {
    const old = [e([1, 2], token(1, 20), 18), e([3], NONE, 0), e([], token(2, 20), 6)]
    const owner = (u: MemberRemoteTokensUpdate, memberList = false) => {
      const out = run(old, u, { memberList })
      return out.ok ? 'ok' : out.error
    }
    assert.equal(owner(up([], [e([1], NONE, 0)])), 'ok', 'explicit into the exclusion')
    assert.equal(owner(up([], [e([7], NONE, 0)])), 'ok', 'an unlisted chain into the exclusion')
    assert.equal(owner(up([], [], { kind: 'clear' })), 'ok', 'clear the uniform')
    assert.equal(
      owner(up([], [], { kind: 'set', token: token(2, 20), decimals: 6 })),
      'ok',
      'same uniform',
    )
    assert.equal(owner(up([1], [])), 'Unauthorized', 'unlist explicit, not MemberList')
    assert.equal(owner(up([1], []), true), 'ok', 'unlist explicit under MemberList')
    assert.equal(owner(up([3], [])), 'Unauthorized', 'out of the exclusion')
    assert.equal(owner(up([], [e([9], token(3, 20), 18)])), 'Unauthorized', 'a new token')
    assert.equal(owner(up([], [e([1], token(1, 20), 18)])), 'ok', 'unchanged')
    assert.equal(
      owner(up([], [], { kind: 'set', token: token(4, 20), decimals: 6 })),
      'Unauthorized',
      'a new uniform',
    )
  })
})

/** A target meaning from entries (as `set_member_remote_tokens` would list them). */
const target = (list: MemberSectionEntry[]) => meaningOf(list)
const distinct = (from: number, n: number, len = 32) =>
  Array.from({ length: n }, (_, i) => e([from + i], token(from + i, len), 18))
/** An update's instruction data size, roughly as the program reads it (mint + vectors + uniform). */
const dataLen = (u: MemberRemoteTokensUpdate) =>
  8 +
  32 +
  4 +
  8 * u.remove.length +
  encodeMemberSection(u.set).length +
  (u.uniform.kind === 'set' ? 1 + 4 + u.uniform.token.length + 1 : 1)
/** A fit by instruction data (the design's §4.5 budget: 711 bytes). */
const byBytes =
  (max = 711) =>
  async (u: MemberRemoteTokensUpdate) =>
    dataLen(u) <= max

describe('2i-d planner (design §12, review m7)', () => {
  it('256 distinct 32-byte chains from an empty member: every update fits, each chain once, the end is the target', async () => {
    const want = target(distinct(1, 256))
    const chunks = await planMemberRemoteTokensUpdates('test', [], want, byBytes())
    assert.ok(chunks.length >= 20, String(chunks.length))
    const seen = new Set<bigint>()
    for (const c of chunks) {
      assert.ok(dataLen(c.update) <= 711)
      for (const s of c.steps)
        if (s.kind !== 'uniform') {
          assert.ok(!seen.has(s.chain), `chain ${s.chain} in two updates`)
          seen.add(s.chain)
        }
    }
    assert.equal(seen.size, 256)
    assert.ok(sameMeaning(meaningOf(chunks.at(-1)!.section), want))
  })

  it('same address: one set entry per update carries every chain of that address (79 per call)', async () => {
    const all = Array.from({ length: 256 }, (_, i) => i + 1)
    const want = target([e(all, token(9, 20), 18)])
    const chunks = await planMemberRemoteTokensUpdates('test', [], want, byBytes())
    for (const c of chunks) assert.equal(c.update.set.length, 1)
    assert.deepEqual(
      chunks.map((c) => c.update.set[0]!.chains.length),
      [79, 79, 79, 19],
    )
    // the merges keep one entry for the address
    assert.equal(chunks.at(-1)!.section.length, 1)
  })

  it('removals go last, with the last set update when they fit it', async () => {
    const before = distinct(1, 10)
    const want = target([...distinct(1, 5), ...distinct(100, 3)])
    const chunks = await planMemberRemoteTokensUpdates('test', before, want, byBytes())
    assert.equal(chunks.length, 1)
    assert.deepEqual(chunks[0]!.update.remove, [6n, 7n, 8n, 9n, 10n])
    // tight fit: the set update first, the removals after it
    const tight = await planMemberRemoteTokensUpdates(
      'test',
      before,
      want,
      // exactly the three set entries (4 + 3 × 49 bytes), no room for a removal
      byBytes(8 + 32 + 4 + 4 + 3 * 49 + 1),
    )
    assert.equal(tight.length, 2)
    assert.equal(tight[0]!.update.remove.length, 0)
    assert.equal(tight[1]!.update.set.length, 0)
  })

  it('at the cap, an update carries the removals it needs (never a removal-only update first)', async () => {
    const before = distinct(1, 256)
    // 40 chains out, 40 new ones in: the member is full
    const want = target([...distinct(41, 216), ...distinct(1000, 40)])
    const chunks = await planMemberRemoteTokensUpdates('test', before, want, byBytes())
    let count = 256
    for (const c of chunks) {
      const added = c.update.set.reduce((n, s) => n + s.chains.length, 0)
      // each update needs the room it makes itself
      assert.ok(
        added === 0 ||
          c.update.remove.length >= added ||
          count + added - c.update.remove.length <= MAX_MEMBER_REMOTE_CHAINS,
      )
      // valid on its own against the starting list (its simulation before the earlier ones land)
      assert.ok(simulateMemberRemoteTokensUpdate(before, c.update).ok)
      count += added - c.update.remove.length
      assert.ok(count <= MAX_MEMBER_REMOTE_CHAINS)
    }
    assert.ok(chunks[0]!.update.set.length > 0, 'the first update adds chains')
    assert.ok(sameMeaning(meaningOf(chunks.at(-1)!.section), want))
  })

  it('review 43 m-1: at the cap, a new uniform lands no later than the removals it will serve (MemberUniform)', async () => {
    const before = distinct(1, 256)
    // 40 explicit chains out (the uniform serves them), 40 new explicit ones in, a new uniform
    const U = { token: token(7, 20), decimals: 6 }
    const want = { ...target([...distinct(41, 216), ...distinct(1000, 40)]), uniform: U }
    const chunks = await planMemberRemoteTokensUpdates('test', before, want, byBytes())
    assert.ok(chunks.length > 1)
    // under MemberUniform (providers.rs resolve_member_remote_token) a removed chain stays wanted
    // after every update: the uniform entry is there before its chain leaves the list
    for (const c of chunks) {
      const m = meaningOf(c.section)
      for (let k = 1; k <= 40; k++)
        assert.ok(
          memberWants(
            resolveMemberRemoteToken(m.chains, m.uniform, BigInt(k), { kind: 'memberUniform' }),
          ),
          `chain ${k} unwanted after an update`,
        )
    }
    assert.ok(sameMeaning(meaningOf(chunks.at(-1)!.section), want))
  })

  it('review 43 n-4: a step that does not fit with the removals the cap pulls in says so', async () => {
    const before = distinct(1, 256)
    const want = target([...distinct(2, 255), ...distinct(1000, 1)])
    // one step fits; a set at the cap with its pulled removal (2 steps) does not
    await assert.rejects(
      planMemberRemoteTokensUpdates('test', before, want, async (_, steps) => steps.length < 2),
      (e: unknown) =>
        e instanceof Error && /the 1 removal\(s\) the 256-chain cap needs/.test(e.message),
    )
  })

  it('a uniform replacement is one set (never a clear then a set); a dropped uniform is one clear', async () => {
    const before = [e([1], token(1, 20), 18), e([], token(2, 20), 6)]
    const replaced = memberUpdateSteps(before, {
      ...target(before),
      uniform: { token: token(3, 20), decimals: 6 },
    })
    assert.deepEqual(
      replaced.map((s) => (s.kind === 'uniform' ? s.update.kind : s.kind)),
      ['set'],
    )
    const many = await planMemberRemoteTokensUpdates(
      'test',
      before,
      { chains: target(distinct(10, 100)).chains, uniform: { token: token(3, 20), decimals: 6 } },
      byBytes(),
    )
    const uniformSteps = many.flatMap((c) => c.steps.filter((s) => s.kind === 'uniform'))
    assert.equal(uniformSteps.length, 1)
    assert.equal(many.filter((c) => c.update.uniform.kind !== 'keep').length, 1)
    const cleared = memberUpdateSteps(before, { ...target(before), uniform: null })
    assert.deepEqual(cleared, [{ kind: 'uniform', update: { kind: 'clear' } }])
  })

  it('an unchanged list plans nothing; a re-plan from a partly applied list resumes it', async () => {
    const before = distinct(1, 30)
    assert.deepEqual(
      await planMemberRemoteTokensUpdates('test', before, target(before), byBytes()),
      [],
    )
    const want: MemberRemoteTokensMeaning = target(distinct(1, 120))
    const chunks = await planMemberRemoteTokensUpdates('test', before, want, byBytes())
    assert.ok(chunks.length > 2)
    // the first update landed; the re-plan from the account finishes the rest
    const resumed = await planMemberRemoteTokensUpdates('test', chunks[0]!.section, want, byBytes())
    assert.equal(resumed.length, chunks.length - 1)
    assert.ok(sameMeaning(meaningOf(resumed.at(-1)!.section), want))
  })

  it('a moved token is one set step (never a remove then a set of the same chain)', () => {
    const before = [e([1, 2], token(1, 20), 18)]
    const steps = memberUpdateSteps(
      before,
      target([e([1], token(1, 20), 18), e([2], token(2, 20), 18)]),
    )
    assert.deepEqual(
      steps.map((s) => s.kind),
      ['set'],
    )
  })

  it('random programs: from random lists to random targets, the end equals the target', async () => {
    let i = 0
    for (const { old, update } of programCases(300)) {
      // a random target: apply the program's random update where it is accepted, plus noise
      const out = simulateMemberRemoteTokensUpdate(old, update)
      if (!out.ok) continue
      const want = meaningOf(out.section)
      const chunks = await planMemberRemoteTokensUpdates(
        'test',
        old,
        want,
        byBytes(300 + (i++ % 400)),
      )
      const end = chunks.at(-1)?.section ?? old
      assert.ok(sameMeaning(meaningOf(end), want))
      const chains = chunks.flatMap((c) =>
        c.steps.flatMap((s) => (s.kind === 'uniform' ? [] : [s.chain])),
      )
      assert.equal(new Set(chains).size, chains.length, 'a chain in two updates')
    }
    assert.ok(i > 100)
  })
})

/** Keys for the rent receiver cases (32 bytes each; only `equals` is read). */
const KEY_A = new PublicKey(Buffer.alloc(32, 0xa1))
const KEY_B = new PublicKey(Buffer.alloc(32, 0xb2))

describe('2i-d fix rounds 1-2: the rent receiver in update_member_remote_tokens (9aa10b7)', () => {
  const old = [e([1, 2], token(1, 20), 18), e([3], NONE, 0)]
  const withReceiver = (u: MemberRemoteTokensUpdate, r = KEY_B): MemberRemoteTokensUpdate => ({
    ...u,
    rentReceiver: r,
  })
  const outcome = (
    u: MemberRemoteTokensUpdate,
    opts: Parameters<typeof simulateMemberRemoteTokensUpdate>[2] = {},
  ) => {
    const out = simulateMemberRemoteTokensUpdate(old, u, opts)
    return out.ok ? 'ok' : out.error
  }

  it('a receiver-only update is accepted and leaves the list as it is; an empty one stays InvalidInputs', () => {
    const only = withReceiver(up([], []))
    assert.ok(isReceiverOnlyUpdate(only))
    const out = simulateMemberRemoteTokensUpdate(old, only, { tokenOwner: true })
    assert.ok(out.ok)
    assert.deepEqual(out.section, old)
    assert.deepEqual([out.chainCount, out.entryCount], [3, 2])
    assert.equal(outcome(up([], [])), 'InvalidInputs')
    // a Clear (or any change) with a receiver is not receiver-only: the shape is checked
    assert.ok(!isReceiverOnlyUpdate(withReceiver(up([], [], { kind: 'clear' }))))
    assert.equal(
      outcome(withReceiver(up([], [e([], token(2, 20), 18)])), { tokenOwner: true }),
      'InvalidMemberRemoteTokens',
    )
  })

  it("refusal order (members.rs): shape, not listed, cap, the owner's gate, the receiver's signer, the receiver account", () => {
    const account = (passed: PublicKey) => ({ current: KEY_A, passed })
    // not listed comes before the receiver's signer
    assert.equal(outcome(withReceiver(up([9], []))), 'MemberRemoteChainNotListed')
    // the owner's gate (a new token) refuses first, with its own reason
    const gate = simulateMemberRemoteTokensUpdate(
      old,
      withReceiver(up([], [e([9], token(3, 20), 18)])),
      {
        owner: { memberList: false },
        rentReceiverAccount: account(KEY_A),
      },
    )
    assert.ok(
      !gate.ok && gate.error === 'Unauthorized' && /may not change chain 9/.test(gate.reason),
    )
    // a role holder (gate passed) that is not the token owner: Unauthorized for the receiver,
    // before the account check
    const role = simulateMemberRemoteTokensUpdate(
      old,
      withReceiver(up([], [e([9], token(3, 20), 18)])),
      {
        tokenOwner: false,
        rentReceiverAccount: account(KEY_A),
      },
    )
    assert.ok(!role.ok && role.error === 'Unauthorized' && /rent receiver/.test(role.reason))
    // the token owner: the account must be the new receiver
    const owner = { owner: { memberList: false } }
    assert.equal(
      outcome(withReceiver(up([], [e([7], NONE, 0)])), {
        ...owner,
        rentReceiverAccount: account(KEY_A),
      }),
      'InvalidRentReceiver',
    )
    assert.equal(
      outcome(withReceiver(up([], [e([7], NONE, 0)])), {
        ...owner,
        rentReceiverAccount: account(KEY_B),
      }),
      'ok',
    )
    // a role holder that also owns the token
    assert.equal(
      outcome(withReceiver(up([], [e([9], token(3, 20), 18)])), {
        tokenOwner: true,
        rentReceiverAccount: account(KEY_B),
      }),
      'ok',
    )
    // without a new receiver the account must be the member's own
    assert.equal(
      outcome(up([1], []), { rentReceiverAccount: account(KEY_B) }),
      'InvalidRentReceiver',
    )
    assert.equal(outcome(up([1], []), { rentReceiverAccount: account(KEY_A) }), 'ok')
  })

  it('the planner puts the receiver in the last update; every earlier update is valid on the current account, the last too', async () => {
    const want = target(distinct(1, 120))
    const chunks = await planMemberRemoteTokensUpdates('test', [], want, byBytes(), {
      rentReceiver: KEY_B,
    })
    assert.ok(chunks.length > 3)
    assert.deepEqual(
      chunks.map((c) => !!c.update.rentReceiver),
      chunks.map((_, i) => i === chunks.length - 1),
    )
    assert.ok(chunks.at(-1)!.update.rentReceiver!.equals(KEY_B))
    assert.ok(chunks.at(-1)!.steps.length > 0, 'it rides with the last steps')
    // simulated before the earlier ones land: each against the starting list and current receiver,
    // passing the account the builder passes (the update's receiver, else the member's)
    for (const c of chunks) {
      const passed = c.update.rentReceiver ?? KEY_A
      const out = simulateMemberRemoteTokensUpdate([], c.update, {
        tokenOwner: true,
        rentReceiverAccount: { current: KEY_A, passed },
      })
      assert.ok(out.ok, out.ok ? '' : out.reason)
    }
    assert.ok(sameMeaning(meaningOf(chunks.at(-1)!.section), want))
  })

  it('a receiver that does not fit the last update, or a list that does not change: a receiver-only update', async () => {
    const want = target(distinct(1, 120))
    const plain = await planMemberRemoteTokensUpdates('test', [], want, byBytes())
    // a transaction that cannot take the receiver with any list change: it goes alone, last
    const noRide = async (u: MemberRemoteTokensUpdate) =>
      (await byBytes()(u)) && !(u.rentReceiver && (u.set.length || u.remove.length))
    const split = await planMemberRemoteTokensUpdates('test', [], want, noRide, {
      rentReceiver: KEY_B,
    })
    assert.equal(split.length, plain.length + 1)
    assert.deepEqual(
      split.slice(0, -1).map((c) => c.update),
      plain.map((c) => c.update),
    )
    assert.ok(isReceiverOnlyUpdate(split.at(-1)!.update))
    assert.deepEqual(split.at(-1)!.section, plain.at(-1)!.section)
    // no change at all: exactly one receiver-only update
    const list = distinct(1, 256)
    const only = await planMemberRemoteTokensUpdates('test', list, target(list), byBytes(), {
      rentReceiver: KEY_B,
    })
    assert.equal(only.length, 1)
    assert.deepEqual(only[0]!.steps, [])
    assert.ok(isReceiverOnlyUpdate(only[0]!.update))
    assert.deepEqual(only[0]!.section, list)
    // without a receiver, nothing to do
    assert.deepEqual(await planMemberRemoteTokensUpdates('test', list, target(list), byBytes()), [])
    // a receiver-only update that does not fit is a named budget refusal
    await assert.rejects(
      planMemberRemoteTokensUpdates('test', list, target(list), async () => false, {
        rentReceiver: KEY_B,
      }),
      /only the new rent receiver/,
    )
  })
})
