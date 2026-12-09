/**
 * S11 2i-d (program f00a2e9; fix rounds 1-2 at 9aa10b7: the rent receiver in updates): the `2i-d` stage, the `update_member_remote_tokens` builder and its
 * proposal decode, `setPoolGroupMemberRemoteTokens` writing a list too large for one transaction as
 * update chunks (and keeping the uniform entry on a whole-list write), the join that lists what
 * fits and leaves the rest to a follow-up, the event `GroupMemberRemoteTokensUpdated`, error 6215,
 * and the member reads over uniform and exclusion entries.
 */

import { Buffer } from 'buffer'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { describe, it } from 'node:test'

import { BN } from '@coral-xyz/anchor'
import { type PublicKey, Keypair, PublicKey as Key } from '@solana/web3.js'

import '../../../index.ts'
import { parseSolanaLogs } from '../../../solana/utils.ts'
import { HOLDER, OWNER, POOL_OWNER, base, groupAccounts, put } from './__tests__/b1-fixtures.ts'
import {
  EVM,
  MEMBER,
  accountsWith,
  chainFrom,
  distinct,
  evmToken,
  isParam,
  memberData,
  nameOf,
  ownedState,
  programIxs,
  stored,
  u32,
  upsertOf,
} from './__tests__/member-list-fixtures.ts'
import { decodePoolGroupMember, poolGroupsCoder } from './accounts.ts'
import { decodePoolGroupEvents } from './events.ts'
import { GROUP, MINT, PROGRAM, STATE } from './fixtures.test.helpers.ts'
import {
  type MemberRemoteTokensUpdate,
  type MemberSectionEntry,
  encodeMemberSection,
  meaningOf,
  sameMeaning,
  simulateMemberRemoteTokensUpdate,
} from './member-remote-tokens.ts'
import {
  decodedMemberUpdate,
  updateChainCu,
  updateComputeExtra,
} from './operations/member-updates.ts'
import { requireOwnRemoteTokens } from './operations/members-common.ts'
import { toPoolGroupMember } from './operations/members.ts'
import { POOL_GROUP_MEMBERSHIP_OPERATIONS } from './operations/membership.ts'
import { memberHas } from './planners/enable-chain.ts'
import { poolGroupProgramError } from './program-errors.ts'
import { POOL_GROUPS_PROGRAM_IDL, poolGroupProgramStage } from './program.ts'
import { GRANT_GATED_INSTRUCTIONS } from './role-grants.ts'

const op = POOL_GROUP_MEMBERSHIP_OPERATIONS.setPoolGroupMemberRemoteTokens

describe('S11 2i-d: the stage and the builder', () => {
  it('a 2i-d program (f00a2e9) probes 2i-d; 7915cf6 stays 2i-b3a', async () => {
    assert.equal(await poolGroupProgramStage(chainFrom(new Map(), '2i-d'), PROGRAM), '2i-d')
    assert.equal(await poolGroupProgramStage(chainFrom(new Map(), '2i-b3a'), PROGRAM), '2i-b3a')
  })

  it('update_member_remote_tokens takes trailing role grants, and its data round-trips', () => {
    assert.ok(GRANT_GATED_INSTRUCTIONS.has('updateMemberRemoteTokens'))
    const update: MemberRemoteTokensUpdate = {
      remove: [5n],
      set: [
        { chains: [7n, 8n], token: Buffer.alloc(32, 1), decimals: 18 },
        { chains: [9n], token: Buffer.alloc(0), decimals: 0 },
      ],
      uniform: { kind: 'set', token: Buffer.alloc(20, 2), decimals: 6 },
    }
    const data = poolGroupsCoder.instruction.encode('updateMemberRemoteTokens', {
      params: {
        mint: MINT,
        remove: [new BN(5)],
        set: update.set.map((e) => ({
          remoteChainSelectors: e.chains.map((c) => new BN(c.toString())),
          token: { address: e.token },
          decimals: e.decimals,
        })),
        rentReceiver: null,
        uniform: { set: { token: { address: Buffer.alloc(20, 2) }, decimals: 6 } },
      },
    })
    // the program's Borsh layout (9aa10b7): discriminator, mint, remove, set, rent_receiver (None),
    // uniform (last; variant 1 = Set)
    const expected = Buffer.concat([
      createHash('sha256').update('global:update_member_remote_tokens').digest().subarray(0, 8),
      MINT.toBuffer(),
      u32(1),
      (() => {
        const b = Buffer.alloc(8)
        b.writeBigUInt64LE(5n)
        return b
      })(),
      encodeMemberSection(update.set),
      Buffer.from([0]),
      Buffer.from([1]),
      u32(20),
      Buffer.alloc(20, 2),
      Buffer.from([6]),
    ])
    assert.deepEqual(Buffer.from(data), expected)
    const decoded = decodedMemberUpdate(poolGroupsCoder.instruction.decode(Buffer.from(data))!.data)
    assert.ok(decoded.mint?.equals(MINT))
    assert.deepEqual(decoded.update, update)
  })
})

describe('S11 2i-d: setPoolGroupMemberRemoteTokens in update chunks', () => {
  it('120 distinct chains on 2i-d: update chunks, each fits, each chain once, ending at the list', async () => {
    const accounts = accountsWith(distinct(0, 10))
    const r = await op.generate(chainFrom(accounts), {
      ...base(HOLDER),
      upsert: upsertOf(10, 110),
    })
    const ixs = programIxs(r)
    assert.ok(ixs.length > 5, String(ixs.length))
    assert.ok(ixs.every((i) => nameOf(i) === 'updateMemberRemoteTokens'))
    for (const t of r.transactions)
      assert.ok(t.instructions.filter((i) => i.programId.equals(PROGRAM)).length >= 1)
    // replay: the member's section through every update, in order, ends at the requested list
    let section = distinct(0, 10)
    const seen = new Set<bigint>()
    for (const ix of ixs) {
      const { mint, update } = decodedMemberUpdate(
        poolGroupsCoder.instruction.decode(ix.data)!.data,
      )
      assert.ok(mint?.equals(MINT))
      // accounts: GroupMembers, then State, the member (w), its rent receiver (w)
      assert.ok(ix.keys[0]!.pubkey.equals(GROUP))
      const tail = ix.keys.slice(-3)
      assert.ok(tail[0]!.pubkey.equals(STATE) && !tail[0]!.isWritable)
      assert.ok(tail[1]!.pubkey.equals(MEMBER) && tail[1]!.isWritable)
      assert.ok(tail[2]!.pubkey.equals(POOL_OWNER) && tail[2]!.isWritable)
      for (const e of update.set)
        for (const c of e.chains) {
          assert.ok(!seen.has(c), 'a chain in two updates')
          seen.add(c)
        }
      const out = simulateMemberRemoteTokensUpdate(section, update)
      assert.ok(out.ok)
      section = out.section
    }
    assert.ok(sameMeaning(meaningOf(section), meaningOf(distinct(0, 120))))
  })

  it('regression: below 2i-d the same request stays one set_member_remote_tokens and is refused as too large', async () => {
    const accounts = accountsWith(distinct(0, 10))
    await assert.rejects(
      op.generate(chainFrom(accounts, '2i-b3a'), { ...base(HOLDER), upsert: upsertOf(10, 110) }),
      isParam('budget', /does not fit one transaction/),
    )
  })

  it('a list change that fits stays one atomic set_member_remote_tokens on 2i-d', async () => {
    const accounts = accountsWith(distinct(0, 10))
    const r = await op.generate(chainFrom(accounts), { ...base(HOLDER), upsert: upsertOf(10, 3) })
    assert.deepEqual(programIxs(r).map(nameOf), ['setMemberRemoteTokens'])
  })

  it('removals of a large list go into the updates (the last ones), never a removal per chain first', async () => {
    const accounts = accountsWith(distinct(0, 100))
    const r = await op.generate(chainFrom(accounts), {
      ...base(HOLDER),
      upsert: upsertOf(100, 60),
      removeChains: EVM.slice(0, 50).map((s) => ({
        tokenAddress: MINT.toBase58(),
        remoteChainSelector: s,
      })),
    })
    const updates = programIxs(r).map(
      (ix) => decodedMemberUpdate(poolGroupsCoder.instruction.decode(ix.data)!.data).update,
    )
    assert.ok(updates.length > 1)
    assert.equal(updates[0]!.remove.length, 0, 'the cap does not need a removal first')
    assert.equal(
      updates.reduce((n, u) => n + u.remove.length, 0),
      50,
    )
    // once removals start, no later update adds chains (they go last)
    const firstRemoval = updates.findIndex((u) => u.remove.length > 0)
    assert.ok(updates.slice(firstRemoval + 1).every((u) => !u.set.length))
  })

  it('a proposal of update chunks re-checks: replayed on the member list it was built on', async () => {
    const accounts = accountsWith(distinct(0, 10))
    const chain = chainFrom(accounts)
    const r = await op.generate(chain, { ...base(HOLDER), upsert: upsertOf(10, 110) })
    assert.ok(r.snapshot)
    const check = await op.recheck(
      chain,
      { program: PROGRAM, group: GROUP },
      r.snapshot,
      r.transactions,
    )
    assert.equal(check.ok, true, JSON.stringify(check.changed))
    // once the member list moved (a chain the chunks add is listed already with another token),
    // the proposal is reported, not thrown
    put(
      accounts,
      MEMBER,
      memberData([...distinct(0, 10), { chains: [EVM[50]!], token: stored(999), decimals: 6 }]),
    )
    const moved = await op.recheck(
      chain,
      { program: PROGRAM, group: GROUP },
      r.snapshot,
      r.transactions,
    )
    assert.equal(moved.ok, false)
  })

  it('the compute extra of a later update counts the entries and chains the earlier ones added', () => {
    const before = distinct(0, 21)
    const now = distinct(0, 125)
    const update = { remove: [], set: distinct(200, 13), uniform: { kind: 'keep' as const } }
    // 104 entries more: ~1.98k CU each with 13 set entries (§4.3 measured ~1.84k), plus their
    // chains at the per-chain loop price (review 43 M-1)
    const extra = updateComputeExtra(before, now, update)
    assert.ok(extra >= 104 * 1_840 && extra <= 104 * (2_000 + updateChainCu(13)), String(extra))
    assert.equal(updateComputeExtra(now, before, update), 0)
  })
})

describe('S11 2i-d: the uniform entry', () => {
  const UNIFORM: MemberSectionEntry = { chains: [], token: Buffer.alloc(32, 0x5a), decimals: 9 }

  it('regression: a whole-list set keeps the member uniform entry (a set without it would drop it)', async () => {
    const accounts = accountsWith([...distinct(0, 2), UNIFORM])
    const r = await op.generate(chainFrom(accounts), { ...base(HOLDER), upsert: upsertOf(2, 1) })
    const [ix] = programIxs(r)
    assert.equal(nameOf(ix!), 'setMemberRemoteTokens')
    const data = poolGroupsCoder.instruction.decode(ix!.data)!.data as {
      params: {
        members: {
          remoteTokens: {
            remoteChainSelectors: unknown[]
            token: { address: Buffer }
            decimals: number
          }[]
        }[]
      }
    }
    const list = data.params.members[0]!.remoteTokens
    const uniform = list.filter((e) => !e.remoteChainSelectors.length)
    assert.equal(uniform.length, 1)
    assert.ok(Buffer.from(uniform[0]!.token.address).equals(UNIFORM.token))
    assert.equal(uniform[0]!.decimals, 9)
  })

  it('uniformRemoteTokens: CONNECTION sets or replaces it; the pool owner may only drop it', async () => {
    const accounts = accountsWith([...distinct(0, 2), UNIFORM])
    const set = (payer: PublicKey, remoteToken: { token: string; decimals: number } | null) =>
      op.generate(chainFrom(accounts), {
        ...base(payer),
        uniformRemoteTokens: [{ tokenAddress: MINT.toBase58(), remoteToken }],
      })
    const replaced = await set(HOLDER, { token: `0x${'77'.repeat(32)}`, decimals: 6 })
    assert.equal(programIxs(replaced).length, 1)
    await assert.rejects(
      set(POOL_OWNER, { token: `0x${'77'.repeat(32)}`, decimals: 6 }),
      isParam('authority'),
    )
    const dropped = await set(POOL_OWNER, null)
    const data = poolGroupsCoder.instruction.decode(programIxs(dropped)[0]!.data)!.data as {
      params: { members: { remoteTokens: { remoteChainSelectors: unknown[] }[] }[] }
    }
    assert.ok(data.params.members[0]!.remoteTokens.every((e) => e.remoteChainSelectors.length))
    await assert.rejects(
      set(HOLDER, { token: `0x${'00'.repeat(20)}`, decimals: 6 }),
      isParam('uniformRemoteTokens[0].remoteToken.token', /all zero/),
    )
  })

  it('a replaced uniform with a list in chunks is one Set in one update (never a clear then a set)', async () => {
    const accounts = accountsWith([...distinct(0, 10), UNIFORM])
    const r = await op.generate(chainFrom(accounts), {
      ...base(HOLDER),
      upsert: upsertOf(10, 110),
      uniformRemoteTokens: [
        {
          tokenAddress: MINT.toBase58(),
          remoteToken: { token: `0x${'66'.repeat(32)}`, decimals: 6 },
        },
      ],
    })
    const updates = programIxs(r).map(
      (ix) => decodedMemberUpdate(poolGroupsCoder.instruction.decode(ix.data)!.data).update,
    )
    assert.deepEqual(
      updates.filter((u) => u.uniform.kind !== 'keep').map((u) => u.uniform.kind),
      ['set'],
    )
  })
})

describe('S11 2i-d: the join lists what fits, the rest follows', () => {
  it('a 60-chain distinct list on 2i-d: join_group with a prefix, a setPoolGroupMemberRemoteTokens follow-up with the rest', async () => {
    const accounts = groupAccounts({
      patch: (g) => {
        Object.assign(g, { openMembership: true })
        Object.assign(g.parity as object, { rateLimitDecimals: 9, rateLimitDecimalsSet: true })
        Object.assign(g.admin as object, { feeRecipient: OWNER })
      },
    })
    put(accounts, STATE, ownedState())
    const r = await POOL_GROUP_MEMBERSHIP_OPERATIONS.joinPoolGroup.generate(chainFrom(accounts), {
      ...base(POOL_OWNER),
      expectedOwner: OWNER.toBase58(),
      poolGroupMembers: upsertOf(0, 60),
    })
    const join = programIxs(r).find((i) => nameOf(i) === 'joinGroup')!
    const joined = (
      poolGroupsCoder.instruction.decode(join.data)!.data as {
        params: { members: { remoteTokens: { remoteChainSelectors: unknown[] }[] }[] }
      }
    ).params.members[0]!.remoteTokens.flatMap((e) => e.remoteChainSelectors.map(String))
    assert.ok(joined.length > 0 && joined.length < 60, String(joined.length))
    const follow = r.followUps?.find((f) => f.operation === 'setPoolGroupMemberRemoteTokens')
    assert.ok(follow)
    const rest = (
      follow.inputs as { upsert: { remoteTokens: { remoteChainSelectors: bigint[] }[] }[] }
    ).upsert[0]!.remoteTokens.flatMap((e) => e.remoteChainSelectors.map(String))
    assert.deepEqual([...joined, ...rest].sort(), EVM.slice(0, 60).map(String).sort())
    // below 2i-d the whole list is refused instead
    await assert.rejects(
      POOL_GROUP_MEMBERSHIP_OPERATIONS.joinPoolGroup.generate(chainFrom(accounts, '2i-b3a'), {
        ...base(POOL_OWNER),
        expectedOwner: OWNER.toBase58(),
        poolGroupMembers: upsertOf(0, 60),
      }),
      isParam('budget'),
    )
  })
})

describe('S11 2i-d: event, error, reads', () => {
  it('decodes GroupMemberRemoteTokensUpdated (the program layout, built by hand)', () => {
    const tag = createHash('sha256')
      .update('event:GroupMemberRemoteTokensUpdated')
      .digest()
      .subarray(0, 8)
    const set: MemberSectionEntry[] = [{ chains: [7n], token: Buffer.alloc(32, 1), decimals: 18 }]
    const removed = Buffer.alloc(8)
    removed.writeBigUInt64LE(5n)
    const counts = Buffer.alloc(8)
    counts.writeUInt16LE(12, 0)
    counts.writeUInt16LE(3, 2)
    counts.writeUInt32LE(1_234, 4)
    const body = Buffer.concat([
      tag,
      GROUP.toBuffer(),
      MINT.toBuffer(),
      u32(1),
      removed,
      encodeMemberSection(set),
      POOL_OWNER.toBuffer(), // rent_receiver (9aa10b7: before uniform)
      Buffer.from([2]), // UniformUpdate::Clear
      counts,
    ])
    const logs = parseSolanaLogs([
      `Program ${PROGRAM.toBase58()} invoke [1]`,
      `Program data: ${body.toString('base64')}`,
      `Program ${PROGRAM.toBase58()} success`,
    ])
    const e = decodePoolGroupEvents({ logs: logs as never }, PROGRAM).find(
      (x) => x.name === 'GroupMemberRemoteTokensUpdated',
    )
    assert.ok(e)
    const d = e.data as unknown as {
      removed: { toString(): string }[]
      set: { remoteChainSelectors: { toString(): string }[]; decimals: number }[]
      rentReceiver: PublicKey
      uniform: Record<string, unknown>
      chainCount: number
      entryCount: number
      dataLen: number
    }
    assert.deepEqual(d.removed.map(String), ['5'])
    assert.ok(d.rentReceiver.equals(POOL_OWNER))
    assert.deepEqual(d.set[0]!.remoteChainSelectors.map(String), ['7'])
    assert.ok('clear' in d.uniform)
    assert.deepEqual([d.chainCount, d.entryCount, d.dataLen], [12, 3, 1_234])
  })

  it('error 6215 is MemberRemoteChainNotListed, with recovery', () => {
    const e = POOL_GROUPS_PROGRAM_IDL.errors.find((x) => x.code === 6215)
    assert.equal(e?.name, 'MemberRemoteChainNotListed')
    const named = poolGroupProgramError(6215, [])
    assert.equal(named.name, 'MemberRemoteChainNotListed')
    assert.match(named.text, /re-plan/)
  })

  it('regression: a member with uniform and exclusion entries, written by updates out of order, reads', () => {
    // a list an update leaves: an untouched entry, a lifted one, the exclusion, the uniform
    const old: MemberSectionEntry[] = [
      { chains: [EVM[0]!, EVM[1]!], token: stored(0), decimals: 18 },
      { chains: [], token: Buffer.alloc(32, 0x5a), decimals: 9 },
      { chains: [EVM[2]!], token: Buffer.alloc(0), decimals: 0 },
    ]
    const out = simulateMemberRemoteTokensUpdate(old, {
      remove: [EVM[1]!],
      set: [
        { chains: [EVM[3]!], token: stored(0), decimals: 18 },
        { chains: [EVM[4]!], token: Buffer.alloc(0), decimals: 0 },
      ],
      uniform: { kind: 'keep' },
    })
    assert.ok(out.ok)
    const data = memberData(out.section, { v2: true, payers: [EVM[0]!] })
    const m = decodePoolGroupMember(data, MEMBER.toBase58())
    assert.equal(m.version, 2)
    assert.deepEqual(
      m.lanePayers.map((p) => p.remoteChainSelector),
      [EVM[0]!],
    )
    const pub = toPoolGroupMember(MEMBER.toBase58(), m)
    assert.deepEqual(
      pub.remoteTokens.map((t) => [t.remoteChainSelectors.map(String), t.token]),
      [
        [[], `0x${'5a'.repeat(32)}`],
        [[EVM[0]!, EVM[3]!].map(String), evmToken(0)],
        [[EVM[2]!, EVM[4]!].map(String), '0x'],
      ],
    )
    assert.equal(pub.remoteTokensEncodedBytes, encodeMemberSection(out.section).length)
  })

  it('regression: setPoolGroupMemberRemoteTokens plans over a member holding an exclusion entry', async () => {
    const accounts = accountsWith([
      ...distinct(0, 2),
      { chains: [EVM[5]!], token: Buffer.alloc(0), decimals: 0 },
    ])
    const r = await op.generate(chainFrom(accounts), { ...base(HOLDER), upsert: upsertOf(2, 1) })
    const data = poolGroupsCoder.instruction.decode(programIxs(r)[0]!.data)!.data as {
      params: {
        members: {
          remoteTokens: { remoteChainSelectors: unknown[]; token: { address: Buffer } }[]
        }[]
      }
    }
    // the exclusion entry is written back
    assert.ok(
      data.params.members[0]!.remoteTokens.some(
        (e) => e.remoteChainSelectors.length === 1 && !Buffer.from(e.token.address).length,
      ),
    )
  })

  it('regression: two members excluding the same chain share no remote token', () => {
    const excluded = new Map([[EVM[0]!, { token: Buffer.alloc(0), decimals: 0 }]])
    requireOwnRemoteTokens(
      'test',
      'upsert',
      [{ mint: 'a', chains: excluded }],
      [{ mint: 'b', chains: excluded }],
    )
    const listed = new Map([[EVM[0]!, { token: stored(0), decimals: 18 }]])
    assert.throws(
      () =>
        requireOwnRemoteTokens(
          'test',
          'upsert',
          [{ mint: 'a', chains: listed }],
          [{ mint: 'b', chains: listed }],
        ),
      /REMOTE_TOKEN_SHARED/,
    )
  })

  it("regression: the enable-chain planner's member check reads lists with uniform and exclusion entries", () => {
    const list = [
      { remoteChainSelectors: [], token: `0x${'5a'.repeat(32)}`, decimals: 9 },
      { remoteChainSelectors: [EVM[1]!], token: '0x', decimals: 0 },
      { remoteChainSelectors: [EVM[0]!], token: evmToken(0), decimals: 18 },
    ]
    assert.equal(memberHas(list, EVM[0]!, { token: evmToken(0), decimals: 18 }), true)
    assert.equal(memberHas(list, EVM[0]!, { token: evmToken(0), decimals: 6 }), false)
    assert.equal(memberHas(list, EVM[1]!, { token: evmToken(0), decimals: 18 }), false)
    assert.equal(memberHas(list, EVM[2]!, { token: evmToken(0), decimals: 18 }), false)
  })
})

describe('S11 2i-d fix rounds 1-2: the rent receiver in update chunks (9aa10b7)', () => {
  /** A system-owned receiver account in `accounts`. */
  const receiverIn = (accounts: ReturnType<typeof accountsWith>) => {
    const receiver = Keypair.generate().publicKey
    accounts.set(receiver.toBase58(), {
      data: Buffer.alloc(0),
      owner: new Key('11111111111111111111111111111111'),
    })
    return receiver
  }
  const updatesOf = (r: Awaited<ReturnType<typeof op.generate>>) =>
    programIxs(r).map((ix) => ({
      ix,
      ...decodedMemberUpdate(poolGroupsCoder.instruction.decode(ix.data)!.data),
    }))

  it('a receiver change with a list that needs chunks rides in the last update; earlier ones pass the current receiver', async () => {
    // the pool owner also holds CONNECTION: it may add chains and change the receiver
    const accounts = accountsWith(distinct(0, 10), { holder: POOL_OWNER })
    const receiver = receiverIn(accounts)
    const r = await op.generate(chainFrom(accounts), {
      ...base(POOL_OWNER),
      rentReceiver: receiver.toBase58(),
      upsert: upsertOf(10, 110),
    })
    const updates = updatesOf(r)
    assert.ok(updates.length > 3, String(updates.length))
    assert.ok(updates.every((u) => nameOf(u.ix) === 'updateMemberRemoteTokens'))
    let section = distinct(0, 10)
    for (const [i, { ix, update }] of updates.entries()) {
      const last = i === updates.length - 1
      assert.equal(!!update.rentReceiver, last, `update ${i} carries the receiver`)
      // the rent receiver account: the member's until the last update, then the new one
      const account = ix.keys.at(-1)!
      assert.ok(account.pubkey.equals(last ? receiver : POOL_OWNER) && account.isWritable)
      // valid before the earlier ones land (against the stored list and receiver), and in turn
      for (const from of [distinct(0, 10), section]) {
        const out = simulateMemberRemoteTokensUpdate(from, update, {
          tokenOwner: true,
          rentReceiverAccount: { current: POOL_OWNER, passed: account.pubkey },
        })
        assert.ok(out.ok, out.ok ? '' : out.reason)
      }
      const out = simulateMemberRemoteTokensUpdate(section, update)
      assert.ok(out.ok)
      section = out.section
    }
    assert.ok(updates.at(-1)!.update.rentReceiver!.equals(receiver))
    assert.ok(sameMeaning(meaningOf(section), meaningOf(distinct(0, 120))))
  })

  it('a receiver-only change on a 256-chain member is one receiver-only update (no list rewrite)', async () => {
    const accounts = accountsWith(distinct(0, 256))
    const receiver = receiverIn(accounts)
    const r = await op.generate(chainFrom(accounts), {
      ...base(POOL_OWNER),
      rentReceiver: receiver.toBase58(),
      upsert: [{ tokenAddress: MINT.toBase58(), remoteTokens: [] }],
    })
    const ixs = programIxs(r)
    assert.deepEqual(ixs.map(nameOf), ['updateMemberRemoteTokens'])
    // the program's layout: mint, remove [], set [], rent_receiver Some, uniform Keep (last)
    assert.deepEqual(
      Buffer.from(ixs[0]!.data),
      Buffer.concat([
        createHash('sha256').update('global:update_member_remote_tokens').digest().subarray(0, 8),
        MINT.toBuffer(),
        u32(0),
        u32(0),
        Buffer.from([1]),
        receiver.toBuffer(),
        Buffer.from([0]),
      ]),
    )
    const tail = ixs[0]!.keys.slice(-3)
    assert.ok(tail[1]!.pubkey.equals(MEMBER) && tail[2]!.pubkey.equals(receiver))
    assert.ok(tail[2]!.isWritable)
  })

  it('on 2i-d a receiver-only change uses the update whatever the list size; below 2i-d it stays a set', async () => {
    const accounts = accountsWith(distinct(0, 3))
    const receiver = receiverIn(accounts)
    const params = {
      ...base(POOL_OWNER),
      rentReceiver: receiver.toBase58(),
      upsert: [{ tokenAddress: MINT.toBase58(), remoteTokens: [] }],
    }
    const d = await op.generate(chainFrom(accounts), params)
    assert.deepEqual(programIxs(d).map(nameOf), ['updateMemberRemoteTokens'])
    const b3a = await op.generate(chainFrom(accounts, '2i-b3a'), params)
    assert.deepEqual(programIxs(b3a).map(nameOf), ['setMemberRemoteTokens'])
  })

  it('a receiver change from a role holder that does not own the token is still refused', async () => {
    const accounts = accountsWith(distinct(0, 10))
    const receiver = receiverIn(accounts)
    await assert.rejects(
      op.generate(chainFrom(accounts), {
        ...base(HOLDER),
        rentReceiver: receiver.toBase58(),
        upsert: upsertOf(10, 110),
      }),
      isParam('rentReceiver', /pool owner/),
    )
  })

  it('rentReceiver alone, with no member named, is refused (it named no member to write)', async () => {
    const accounts = accountsWith(distinct(0, 3))
    const receiver = receiverIn(accounts)
    await assert.rejects(
      op.generate(chainFrom(accounts), { ...base(POOL_OWNER), rentReceiver: receiver.toBase58() }),
      isParam('upsert', /remoteTokens: \[\]/),
    )
  })

  it('a proposal whose last chunk carries the receiver re-checks with it', async () => {
    const accounts = accountsWith(distinct(0, 10), { holder: POOL_OWNER })
    const receiver = receiverIn(accounts)
    const chain = chainFrom(accounts)
    const r = await op.generate(chain, {
      ...base(POOL_OWNER),
      rentReceiver: receiver.toBase58(),
      upsert: upsertOf(10, 110),
    })
    assert.ok(r.snapshot)
    const check = await op.recheck(
      chain,
      { program: PROGRAM, group: GROUP },
      r.snapshot,
      r.transactions,
    )
    assert.equal(check.ok, true, JSON.stringify(check.changed))
  })

  it('the builder writes Some(receiver) before the uniform, and the decoder reads it back', () => {
    const receiver = Keypair.generate().publicKey
    const data = poolGroupsCoder.instruction.encode('updateMemberRemoteTokens', {
      params: {
        mint: MINT,
        remove: [new BN(5)],
        set: [],
        rentReceiver: receiver,
        uniform: { clear: {} },
      },
    })
    const b = Buffer.alloc(8)
    b.writeBigUInt64LE(5n)
    assert.deepEqual(
      Buffer.from(data).subarray(8),
      Buffer.concat([
        MINT.toBuffer(),
        u32(1),
        b,
        u32(0),
        Buffer.from([1]),
        receiver.toBuffer(),
        Buffer.from([2]),
      ]),
    )
    const decoded = decodedMemberUpdate(poolGroupsCoder.instruction.decode(Buffer.from(data))!.data)
    assert.ok(decoded.update.rentReceiver?.equals(receiver))
    assert.deepEqual(decoded.update.uniform, { kind: 'clear' })
  })
})
