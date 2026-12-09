/**
 * S11 2i-d (program f00a2e9): the `2i-d` stage, the `update_member_remote_tokens` builder and its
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
import bs58 from 'bs58'

import '../../../index.ts'
import SELECTORS from '../../../selectors.ts'
import { encodeAddressToAny } from '../../../shared/codec.ts'
import { parseSolanaLogs } from '../../../solana/utils.ts'
import { CCTParamsInvalidError } from '../../errors.ts'
import { laneFamilyOf } from '../../remote-address.ts'
import { HOLDER, OWNER, POOL_OWNER, base, groupAccounts, put } from './__tests__/b1-fixtures.ts'
import { decodePoolGroupMember, poolGroupPdas, poolGroupsCoder } from './accounts.ts'
import { decodePoolGroupEvents } from './events.ts'
import {
  type Accounts,
  GROUP,
  MINT,
  PROGRAM,
  STATE,
  account,
  chainWith,
  disc,
  encodeType,
} from './fixtures.test.helpers.ts'
import {
  type MemberRemoteTokensUpdate,
  type MemberSectionEntry,
  encodeMemberSection,
  meaningOf,
  sameMeaning,
  simulateMemberRemoteTokensUpdate,
} from './member-remote-tokens.ts'
import { decodedMemberUpdate, updateComputeExtra } from './operations/member-updates.ts'
import { requireOwnRemoteTokens } from './operations/members-common.ts'
import { toPoolGroupMember } from './operations/members.ts'
import { POOL_GROUP_MEMBERSHIP_OPERATIONS } from './operations/membership.ts'
import { memberHas } from './planners/enable-chain.ts'
import { poolGroupProgramError } from './program-errors.ts'
import { POOL_GROUPS_PROGRAM_IDL, poolGroupProgramStage } from './program.ts'
import { GRANT_GATED_INSTRUCTIONS } from './role-grants.ts'

const op = POOL_GROUP_MEMBERSHIP_OPERATIONS.setPoolGroupMemberRemoteTokens
const MEMBER = poolGroupPdas.groupMember(PROGRAM, MINT)
/** Known EVM selectors (a member's chains must name known chains to parse their tokens). */
const EVM = Object.values(SELECTORS)
  .map((v) => BigInt(v.selector))
  .filter((s) => laneFamilyOf(s) === 'EVM')
  .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
const evmToken = (i: number) => `0x${(i + 1).toString(16).padStart(40, '0')}`
/** An EVM token as the member stores it (32-byte ABI word). */
const stored = (i: number) => Buffer.from(encodeAddressToAny(evmToken(i)))

const u32 = (n: number) => Buffer.from(Uint32Array.of(n).buffer)
/** A `GroupMember` of GROUP for MINT with `section` (version 2 with a zero ext when `v2`). */
function memberData(section: MemberSectionEntry[], o: { v2?: boolean; payers?: bigint[] } = {}) {
  const payers = o.payers ?? []
  return Buffer.concat([
    disc('GroupMember'),
    Buffer.from([o.v2 ? 2 : 1, 255]),
    GROUP.toBuffer(),
    MINT.toBuffer(),
    u32(0),
    u32(payers.length),
    POOL_OWNER.toBuffer(),
    encodeMemberSection(section),
    u32(payers.length),
    ...payers.flatMap((s) => {
      const b = Buffer.alloc(8)
      b.writeBigUInt64LE(s)
      return [b, OWNER.toBuffer()]
    }),
    ...(o.v2 ? [Buffer.alloc(32)] : []),
  ])
}
const ownedState = () =>
  account(
    'State',
    encodeType('State', (v) => {
      v.version = 1
      Object.assign(v.config as object, { mint: MINT, decimals: 9, owner: POOL_OWNER })
    }),
  )
/** Program accounts filtered by memcmp, as an RPC's getProgramAccounts answers. */
const listing = (accounts: Accounts) => async (program: PublicKey, config: unknown) => {
  const filters =
    (config as { filters?: { memcmp?: { offset: number; bytes: string } }[] }).filters ?? []
  return [...accounts.entries()]
    .filter(([, a]) => a.owner.equals(program))
    .filter(([, a]) =>
      filters.every(
        ({ memcmp }) =>
          !memcmp ||
          a.data
            .subarray(memcmp.offset, memcmp.offset + bs58.decode(memcmp.bytes).length)
            .equals(Buffer.from(bs58.decode(memcmp.bytes))),
      ),
    )
    .map(([k, a]) => ({ pubkey: new Key(k), account: { ...a, lamports: 1, executable: false } }))
}
/** The group (CONNECTION held by HOLDER), the member with `section`, its pool `State`. */
function accountsWith(section: MemberSectionEntry[]): Accounts {
  const a = groupAccounts({ inline: [['CONNECTION_ROLE', [HOLDER]]] })
  put(a, MEMBER, memberData(section))
  put(a, STATE, ownedState())
  return a
}
const chainFrom = (accounts: Accounts, features: '2i-b3a' | '2i-d' = '2i-d') => {
  const chain = chainWith(accounts, {
    features,
    getProgramAccounts: listing(accounts),
    simulate: async () => ({
      context: { slot: 0 },
      value: { err: null, logs: [], unitsConsumed: 50_000, returnData: null },
    }),
  })
  Object.assign(chain.connection, { getSlot: async () => 100 })
  return chain
}
type Ix = { programId: PublicKey; data: Buffer; keys: { pubkey: PublicKey; isWritable: boolean }[] }
const programIxs = (r: { transactions: { instructions: Ix[] }[] }) =>
  r.transactions.flatMap((t) => t.instructions).filter((i) => i.programId.equals(PROGRAM))
const nameOf = (ix: { data: Buffer }) => poolGroupsCoder.instruction.decode(ix.data)?.name
const upsertOf = (from: number, n: number) => [
  {
    tokenAddress: MINT.toBase58(),
    remoteTokens: Array.from({ length: n }, (_, k) => ({
      remoteChainSelectors: [EVM[from + k]!],
      token: evmToken(from + k),
      decimals: 18,
    })),
  },
]
const distinct = (from: number, n: number): MemberSectionEntry[] =>
  Array.from({ length: n }, (_, k) => ({
    chains: [EVM[from + k]!],
    token: stored(from + k),
    decimals: 18,
  }))
const isParam = (param: string, text?: RegExp) => (e: unknown) =>
  e instanceof CCTParamsInvalidError &&
  e.context.param === param &&
  (!text || text.test(String(e.message)))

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
        uniform: { set: { token: { address: Buffer.alloc(20, 2) }, decimals: 6 } },
      },
    })
    // the program's Borsh layout: discriminator, mint, remove, set, uniform (variant 1 = Set)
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

  it('a rent receiver change with a list that needs chunks is refused (only a whole-list set changes it)', async () => {
    const accounts = accountsWith(distinct(0, 10))
    const receiver = Keypair.generate().publicKey
    accounts.set(receiver.toBase58(), {
      data: Buffer.alloc(0),
      owner: new Key('11111111111111111111111111111111'),
    })
    await assert.rejects(
      op.generate(chainFrom(accounts), {
        ...base(POOL_OWNER),
        rentReceiver: receiver.toBase58(),
        upsert: upsertOf(10, 110),
      }),
      (e: unknown) => e instanceof CCTParamsInvalidError,
    )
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
    // 104 entries more: ~1.98k CU each with 13 set entries, plus the chains (§4.3 measured ~1.84k)
    const extra = updateComputeExtra(before, now, update)
    assert.ok(extra >= 104 * 1_840 && extra <= 104 * 2_200, String(extra))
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
      uniform: Record<string, unknown>
      chainCount: number
      entryCount: number
      dataLen: number
    }
    assert.deepEqual(d.removed.map(String), ['5'])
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
