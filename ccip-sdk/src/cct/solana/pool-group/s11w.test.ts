/**
 * Program 2i-f (chainlink-ccip-solana `bc2e9c3`, note `52-implementation-2i-f.md` fix round 1;
 * an entry was 32 B at `60c84d3`): the heap the deferred shrink refunds take in `sync_member_ccvs`.
 *
 * `bmg/mint_ccvs.rs:138-146`: the first `require_heap` reserves `DEFERRED_REFUND_HEAP` (24 B,
 * `base_token_pool::helpers:233` at bc2e9c3/e92b2cc) per member request on top of the records
 * and `HEAP_RESERVE`, and `DeferredRefunds::with_capacity(members)` then allocates one 24-B entry
 * per member after the records' decode. The SDK's model (`memberCcvHeapFits`) and the writer model of the tests
 * (`modelInstructionHeap`) charge both.
 */

import { Buffer } from 'buffer'
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { Keypair } from '@solana/web3.js'

import '../../../all-chains.ts'
import { deriveTokenPoolConfigPda } from '../programs/token-pool.ts'
import {
  HOLDER,
  base,
  chainOf,
  groupAccounts,
  key,
  nameOf,
  programIxs,
  put,
} from './__tests__/b1-fixtures.ts'
import {
  ccvSet,
  crank,
  flaggedLane,
  paramsOf,
  section,
  sectionBody,
  v2Of,
  withPending,
} from './__tests__/b3a-fixtures.ts'
import { type MSched, modelInstructionHeap } from './__tests__/merge-2ie.ts'
import { MINT, PROGRAM, bn, patchRecord } from './fixtures.test.helpers.ts'
import {
  DEFERRED_REFUND_HEAP,
  POOL_GROUP_MEMBER_CCV_OPERATIONS,
  memberCcvHeapFits,
  memberCcvHeapSpare,
} from './operations/member-ccvs.ts'
import { field } from './operations/write-common.ts'

/** A member with no section, no lane and no eviction: only the fixed charges. */
const bare = { lanes: 0, bodyLength: 0, entries: 0, sets: 0 }
/** 19 small records (1,052 B decoded each; 1,152 B each at the first check). */
const small = Array.from({ length: 19 }, () => 1_052)

describe('2i-f: the deferred refunds in the member CCV sync heap model', () => {
  it('DEFERRED_REFUND_HEAP is the program constant (24 B per member, bc2e9c3)', () => {
    assert.equal(DEFERRED_REFUND_HEAP, 24)
  })

  it('the first check reserves 24 B per member: 19 records fit at 24,984 B free, not at 24,983', () => {
    // free = 26,678 - 622 (measured slack) - sourceHeap; need = 1,152·19 + 24 + 3,072 = 24,984
    const need = 1_152 * 19 + DEFERRED_REFUND_HEAP + 3_072
    const free = 26_678 - 622
    assert.equal(memberCcvHeapFits(small, [bare], 0, free - need), true)
    assert.equal(memberCcvHeapFits(small, [bare], 0, free - need + 1), false)
    // without the 2i-f charge the second shape was admitted (24,960 B needed)
    assert.ok(free - need + 1 <= free - (1_152 * 19 + 3_072))
  })

  it('each member after the first adds its 24 B (and the per-member request and margin)', () => {
    const need2 = 1_152 * 19 + 2 * DEFERRED_REFUND_HEAP + 3_072
    const free2 = 26_678 - 622 - (40 + 128)
    assert.equal(memberCcvHeapFits(small, [bare, bare], 0, free2 - need2), true)
    assert.equal(memberCcvHeapFits(small, [bare, bare], 0, free2 - need2 + 1), false)
  })

  it('the refunds are allocated after the records: the merge check of one member sees 24 B less', () => {
    // free after the records and refunds = 26,056 - 0 - 24 = 26,032; stage 1 needs body + 1,024,
    // uses body + 256; stage 2 needs 1,024: body ≤ 26,032 - 256 - 1,024 = 24,752
    const at = 26_678 - 622 - DEFERRED_REFUND_HEAP - 256 - 1_024
    assert.equal(at, 24_752)
    assert.equal(memberCcvHeapFits([], [{ ...bare, bodyLength: at }]), true)
    assert.equal(memberCcvHeapFits([], [{ ...bare, bodyLength: at + 1 }]), false)
  })

  it('the writer model charges the same 24 B per member request', () => {
    const records: MSched[] = Array.from({ length: 19 }, () => ({ now: 'a|b', pending: null }))
    const need = 1_152 * 19 + 24 + 3_072
    const fits = modelInstructionHeap(records, need, 0, [{ evict: 0 }])
    assert.ok(!('error' in fits))
    // left: free - records' decode - the refunds' allocation
    assert.equal(fits.free, need - 19 * 1_052 - 24)
    assert.deepEqual(modelInstructionHeap(records, need - 1, 0, [{ evict: 0 }]), {
      error: 'MintCcvBatchTooLarge',
    })
  })
})

/**
 * The `gate2i-batch` near-limit case (recheck 3 H-1, recheck 4 R4-6) as the planner sees it, to
 * choose its fixture from the heap model (note 54). Four members of 37, 31, 25 and 19 lane chains
 * (A lists every chain, the others the 1st to nth extra chain), each section on 7 maximal sets in
 * force (the default, then chain i on class i % 6: 8 + 8 keys); the group default has a small
 * pending set (the fork's 2i-e case leaves one); every record then gains a pending set (class i %
 * 6 to one of six targets), and the plan cranks A, B, C, D in that order.
 *
 * The packer chunks consecutive slices (each member's in order), so two members share a call
 * only at a member boundary: one member's last slice beside the next one's first.
 */
describe('2i-f: the near-limit batch fixture of gate2i-batch, chosen from the heap model', () => {
  const sync = POOL_GROUP_MEMBER_CCV_OPERATIONS.syncPoolGroupMemberCCVs
  const T = 10n ** 12n
  const DEF = key(1)
  const LATER = key(80)
  const wide = (n: number) => [DEF, ...Array.from({ length: 7 }, (_, j) => key(100 + 8 * n + j))]
  const chains = Array.from({ length: 37 }, (_, i) => BigInt(i + 1))
  const cls = (c: bigint) => (Number(c) - 1) % 6

  /** Per `sync_member_ccvs` of the plan: `members/records`. */
  async function plan(pendingKeys: number): Promise<string[]> {
    const sizes = [37, 31, 25, 19]
    const mints = sizes.map((_, k) => (k === 0 ? MINT : Keypair.generate().publicKey))
    const accounts = crank({
      accounts: groupAccounts({
        patch: (v) => {
          Object.assign(v, { chainSelectors: chains.map(bn) })
          const security = patchRecord(v, 'defaultPolicy', 'security')
          Object.assign(security, {
            pending: {
              outbound: [DEF, LATER],
              inbound: [DEF, LATER],
              epoch: bn(2n),
              activatesAt: bn(T - 1_000n),
            },
          })
        },
      }),
      mints,
      chains,
      ccvs: (c) => wide(cls(c)),
      inbound: (c) => wide(6 + cls(c)),
      pending: (c) => ({
        outbound: wide(12 + (cls(c) % 4)).slice(0, pendingKeys),
        inbound: wide((cls(c) + 1) % 6).slice(0, pendingKeys),
        activatesAt: T,
      }),
    })
    mints.forEach((m, k) => {
      const mine = k === 0 ? chains : chains.slice(1, 1 + sizes[k]!)
      for (const c of chains)
        if (mine.includes(c)) put(accounts, v2Of(c, m), flaggedLane({ mint: m }))
        else accounts.delete(v2Of(c, m).toBase58())
      const state = deriveTokenPoolConfigPda(PROGRAM, m).toBase58()
      const prior = accounts.get(state)!
      const used = [...new Set(mine.map(cls))].sort((a, b) => a - b)
      const body = sectionBody({
        sets: [
          withPending(ccvSet([]), [DEF, LATER], T - 1_000n, [DEF, LATER]),
          ...used.map((u) => ccvSet(wide(u), wide(6 + u))),
        ],
        chains: mine.map((c): [bigint, number] => [c, 1 + used.indexOf(cls(c))]),
      })
      accounts.set(state, { ...prior, data: Buffer.concat([prior.data, section(body)]) })
    })
    const r = await sync.generate(chainOf(accounts, '2i-b3a'), {
      ...base(HOLDER),
      tokenAddresses: mints.map((m) => m.toBase58()),
    })
    return programIxs(r)
      .filter((ix) => nameOf(ix) === 'syncMemberCcvs')
      .map((ix) => {
        const params = paramsOf(ix)
        const members: unknown = field(params, 'members')
        assert.ok(Array.isArray(members))
        return `${members.length}/${Number(field(params, 'recordCount'))}`
      })
  }

  it('maximal pending lists (8 + 8): one shared call only, C beside D at 7 records (~150 B to spare)', async () => {
    // the 2i-f fork run (f2-batch) planned none on chain: the one boundary the model admits here
    // has too little room for what the replica does not reproduce
    const calls = await plan(8)
    assert.deepEqual(
      calls.filter((c) => !c.startsWith('1/')),
      ['2/7'],
    )
  })

  it('review 57 m-3: the modelled room of those two shared calls, as the planner sized them (B beside C: 664 B, near the limit)', () => {
    // the shapes the planner's admits() passed for them (captured from the plan below with the
    // records' decode at 1,052 B each: 8 + 8 in force and 4 + 4 pending is under the 1,052 floor)
    const bc = memberCcvHeapSpare(
      Array.from({ length: 9 }, () => 1_052),
      [
        {
          lanes: 0,
          evict: 0,
          bodyLength: 6_762,
          entries: 31,
          sets: 9,
          defaultMoves: false,
          foreignHits: 9,
        },
        {
          lanes: 0,
          evict: 0,
          bodyLength: 3_610,
          entries: 25,
          sets: 7,
          defaultMoves: false,
          foreignHits: 8,
        },
      ],
      37,
    )
    const cd = memberCcvHeapSpare(
      Array.from({ length: 7 }, () => 1_052),
      [
        {
          lanes: 0,
          evict: 0,
          bodyLength: 6_708,
          entries: 25,
          sets: 9,
          defaultMoves: false,
          foreignHits: 7,
        },
        {
          lanes: 0,
          evict: 0,
          bodyLength: 3_556,
          entries: 19,
          sets: 7,
          defaultMoves: false,
          foreignHits: 6,
        },
      ],
      37,
    )
    assert.deepEqual([bc, cd], [664, 3_264])
    assert.ok(bc >= 0 && bc < 1_000)
    // one maximal record more and B beside C would not fit
    assert.ok(
      memberCcvHeapSpare(
        Array.from({ length: 10 }, () => 1_052),
        [
          { lanes: 0, evict: 0, bodyLength: 6_762, entries: 31, sets: 9, foreignHits: 10 },
          { lanes: 0, evict: 0, bodyLength: 3_610, entries: 25, sets: 7, foreignHits: 9 },
        ],
        37,
      ) < 0,
    )
  })

  it('pending lists of 4 + 4 (the fork fixture): B beside C at 9 records and C beside D at 7', async () => {
    const calls = await plan(4)
    assert.deepEqual(
      calls.filter((c) => !c.startsWith('1/')),
      ['2/9', '2/7'],
    )
    // every other call carries one member: consecutive slices of one member never share
    assert.equal(calls.length, 23)
  })
})
