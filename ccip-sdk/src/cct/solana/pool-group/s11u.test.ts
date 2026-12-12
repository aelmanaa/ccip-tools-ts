/**
 * Round 7 (note 45 decisions 6 and 8).
 *
 * F-16: "simulation refused, then split, then retried" end to end, without a production switch: the
 * chain's simulation refuses one batch with the program's own error (the member CCV sync's
 * `MintCcvBatchTooLarge`, the member list update's heap exhaustion), and the write is planned again
 * in smaller pieces that land. On 9aa10b7 the SDK's own plans never reach the refusal (note 45:
 * 108 planning simulations, 0 refused), so it is injected here.
 *
 * G2-2 gap 2 / batched members: 3-4 members of 20-40 entries each, so the planner puts several
 * members in one `sync_member_ccvs` and a member's later slice shares an instruction with another
 * member whose record refreshes the later member's stored entry onto a new set.
 *
 * Program of record: chainlink-ccip-solana 9aa10b7, `base-token-pool/src/mint_ccvs.rs`
 * (`MintCcvBatchTooLarge`, the merge-heap check) and `burnmint-token-pool/src/instructions/groups/
 * mint_ccvs.rs` (`sync_member_ccvs`: one request per member, records refresh every entry of their
 * chain in each member's section).
 */

import { Buffer } from 'buffer'
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { type PublicKey, type VersionedTransaction, Keypair } from '@solana/web3.js'

import '../../../all-chains.ts'
import { IDL as BASE_2I } from '../../../solana/idl/pool-groups-f227fc7/BASE_TOKEN_POOL.ts'
import type { SolanaChain } from '../../../solana/index.ts'
import { deriveTokenPoolConfigPda } from '../programs/token-pool.ts'
import { HOLDER, base, chainOf, key, nameOf, programIxs, put } from './__tests__/b1-fixtures.ts'
import {
  ccvSet,
  crank,
  flaggedLane,
  paramsOf,
  section,
  sectionBody,
  v2Of,
} from './__tests__/b3a-fixtures.ts'
import {
  MEMBER,
  accountsWith,
  chainFrom,
  distinct,
  upsertOf,
} from './__tests__/member-list-fixtures.ts'
import { type ModelSection, type ModelSet, modelMerge } from './__tests__/merge-cost.ts'
import { poolGroupPdas, poolGroupsCoder } from './accounts.ts'
import { GROUP, MINT, PROGRAM } from './fixtures.test.helpers.ts'
import { POOL_GROUP_MEMBER_CCV_OPERATIONS } from './operations/member-ccvs.ts'
import { POOL_GROUP_MEMBERSHIP_OPERATIONS } from './operations/membership.ts'
import { field } from './operations/write-common.ts'

const sync = POOL_GROUP_MEMBER_CCV_OPERATIONS.syncPoolGroupMemberCCVs
const remoteTokens = POOL_GROUP_MEMBERSHIP_OPERATIONS.setPoolGroupMemberRemoteTokens
const MINT2 = Keypair.generate().publicKey
const BATCH_TOO_LARGE = BASE_2I.errors.find((e) => e.name === 'MintCcvBatchTooLarge')?.code
const params = (mints: PublicKey[]) => ({
  ...base(HOLDER),
  tokenAddresses: mints.map((m) => m.toBase58()),
})

/** The pool-program instructions of a simulated transaction, decoded. */
function decodedIxs(tx: VersionedTransaction) {
  const keys = tx.message.staticAccountKeys
  return tx.message.compiledInstructions.flatMap((ix, index) => {
    if (!keys[ix.programIdIndex]?.equals(PROGRAM)) return []
    const decoded = poolGroupsCoder.instruction.decode(Buffer.from(ix.data))
    const ixKeys = ix.accountKeyIndexes.flatMap((k) => (keys[k] ? [keys[k]] : []))
    return decoded ? [{ index, name: decoded.name, data: decoded.data, keys: ixKeys }] : []
  })
}

/** How many members a `sync_member_ccvs` instruction carries. */
const membersOf = (data: object): number => {
  const members: unknown = field(field(data, 'params'), 'members')
  return Array.isArray(members) ? members.length : 0
}

type Simulated = { members: number[]; refused: boolean }

/**
 * `chain` whose simulations of a transaction holding an instruction `refuse` picks are refused once
 * with `failure`; every simulation of the write's instructions is recorded.
 */
function refusingOnce(
  chain: SolanaChain,
  refuse: (ixs: ReturnType<typeof decodedIxs>) => number | undefined,
  failure: (index: number) => { err: unknown; logs: string[] },
): Simulated[] {
  const log: Simulated[] = []
  const inner: unknown = Reflect.get(chain.connection, 'simulateTransaction')
  assert.ok(typeof inner === 'function')
  let done = false
  Reflect.set(
    chain.connection,
    'simulateTransaction',
    (tx: VersionedTransaction, config: unknown) => {
      const ixs = decodedIxs(tx)
      const members = ixs.filter((i) => i.name === 'syncMemberCcvs').map((i) => membersOf(i.data))
      const at = done ? undefined : refuse(ixs)
      if (at !== undefined) {
        done = true
        log.push({ members, refused: true })
        const { err, logs } = failure(at)
        return Promise.resolve({
          context: { slot: 0 },
          value: { err, logs, unitsConsumed: 0, returnData: null },
        })
      }
      if (ixs.length) log.push({ members, refused: false })
      return Reflect.apply(inner, chain.connection, [tx, config])
    },
  )
  return log
}

/** The members (by `State`) of each `sync_member_ccvs` instruction of a plan, in order. */
function memberCalls(r: Parameters<typeof programIxs>[0], mints: PublicKey[]) {
  return programIxs(r)
    .filter((i) => nameOf(i) === 'syncMemberCcvs')
    .map((ix) =>
      mints
        .filter((m) => ix.keys.some((k) => k.pubkey.equals(deriveTokenPoolConfigPda(PROGRAM, m))))
        .map((m) => m.toBase58()),
    )
}

describe('round 7, F-16: a batch the program refuses is split and retried', () => {
  it('the member CCV sync: MintCcvBatchTooLarge on two members, then one member per call', async () => {
    assert.ok(BATCH_TOO_LARGE !== undefined)
    const accounts = () => crank({ mints: [MINT, MINT2] })
    // without the refusal the two small members share one call (the heap model admits them)
    const together = await sync.generate(chainOf(accounts(), '2i-b3a'), params([MINT, MINT2]))
    assert.deepEqual(
      memberCalls(together, [MINT, MINT2]).map((m) => m.length),
      [2],
    )
    const chain = chainOf(accounts(), '2i-b3a')
    const sims = refusingOnce(
      chain,
      (ixs) => ixs.find((i) => i.name === 'syncMemberCcvs' && membersOf(i.data) >= 2)?.index,
      (index) => ({
        err: { InstructionError: [index, { Custom: BATCH_TOO_LARGE }] },
        logs: [
          `Program ${PROGRAM.toBase58()} invoke [1]`,
          'Program log: AnchorError occurred. Error Code: MintCcvBatchTooLarge.',
        ],
      }),
    )
    const r = await sync.generate(chain, params([MINT, MINT2]))
    // refused once as a pair, then each half simulated alone (and the packed transaction holding
    // the two one-member calls) and built alone
    const at = sims.findIndex((x) => x.refused)
    assert.deepEqual(sims[at], { members: [2], refused: true })
    const after = sims.slice(at + 1)
    assert.ok(after.length >= 2 && after.every((x) => !x.refused))
    assert.ok(after.every((x) => x.members.every((n) => n === 1)))
    assert.deepEqual(memberCalls(r, [MINT, MINT2]), [[MINT.toBase58()], [MINT2.toBase58()]])
  })

  it('the member list update chunks: a later chunk out of heap, the write re-planned in shorter chunks', async () => {
    const write = { ...base(HOLDER), upsert: upsertOf(10, 110) }
    const fresh = () => accountsWith(distinct(0, 10))
    const plain = await remoteTokens.generate(chainFrom(fresh()), write)
    const updates = (res: typeof plain) =>
      programIxs(res).filter((i) => nameOf(i) === 'updateMemberRemoteTokens').length
    const baseline = updates(plain)
    assert.ok(baseline >= 2, `${baseline} update chunks`)
    const chain = chainFrom(fresh())
    const sims = refusingOnce(
      chain,
      (ixs) =>
        ixs.find(
          (i) => i.name === 'updateMemberRemoteTokens' && i.keys.some((k) => k.equals(MEMBER)),
        )?.index,
      (index) => ({
        err: { InstructionError: [index, 'ProgramFailedToComplete'] },
        logs: [
          `Program ${PROGRAM.toBase58()} invoke [1]`,
          'Program log: Error: memory allocation failed, out of memory',
        ],
      }),
    )
    const r = await remoteTokens.generate(chain, write)
    assert.equal(sims.filter((x) => x.refused).length, 1)
    // the plan was redone with each update holding at most half the refused chunk's steps
    assert.ok(updates(r) > baseline, `${updates(r)} chunks after the refusal, ${baseline} before`)
  })
})

describe('round 7, G2-2 gap 2: several 19-37-entry members per sync_member_ccvs', () => {
  const MINT3 = Keypair.generate().publicKey
  const MINT4 = Keypair.generate().publicKey
  const OLD = key(500)
  /** Chain `c`'s record: one of 3 CCV sets (with the default and OLD a section holds 5). */
  const recordSet = (c: bigint) => key(900 + Number(c % 3n))
  const chainsTo = (n: number) => Array.from({ length: n }, (_, i) => BigInt(i + 1))
  const byChain = (a: bigint, b: bigint) => (a < b ? -1 : a > b ? 1 : 0)
  const NAMES = ['A', 'B', 'C', 'D']

  /**
   * A (31 lane chains), B (25), C (19) and D (37). A, B and C's lanes are unflagged (each moves on
   * with its record); D already holds a section with every one of its chains on OLD, a set no
   * record has any more, and its lanes are on the copy, so its entries are refreshed by their
   * records alone (2i-e S-5). Recheck 5 R5-1: records-only slices leave room to share a call
   * under the round 4-5 heap charges (a 6-lane first slice beside another member no longer does).
   */
  function members() {
    const mints = [MINT, MINT2, MINT3, MINT4]
    const sizes = new Map(mints.map((m, i) => [m.toBase58(), [31, 25, 19, 37][i]!]))
    const all = chainsTo(37)
    const accounts = crank({
      mints,
      chains: all,
      ccvs: (c) => [recordSet(c)],
      lanes: () => ({ flagged: false }),
    })
    for (const m of mints)
      for (const c of all.slice(sizes.get(m.toBase58())!)) accounts.delete(v2Of(c, m).toBase58())
    for (const c of all) put(accounts, v2Of(c, MINT4), flaggedLane({ mint: MINT4 }))
    const state = deriveTokenPoolConfigPda(PROGRAM, MINT4).toBase58()
    const prior = accounts.get(state)!
    accounts.set(state, {
      ...prior,
      data: Buffer.concat([
        prior.data,
        section(
          sectionBody({
            sets: [ccvSet([]), ccvSet([OLD])],
            chains: all.map((c): [bigint, number] => [c, 1]),
          }),
        ),
      ]),
    })
    return { mints, accounts, all, sizes }
  }

  /** Each `sync_member_ccvs` of a plan: its records' chains and, per member, its lanes' chains. */
  function calls(r: Parameters<typeof programIxs>[0], mints: PublicKey[], all: bigint[]) {
    const recordOf = new Map(
      all.map((c) => [poolGroupPdas.groupChain(PROGRAM, GROUP, c).toBase58(), c]),
    )
    return programIxs(r)
      .filter((i) => nameOf(i) === 'syncMemberCcvs')
      .map((ix) => {
        const keys = ix.keys.map((k) => k.pubkey.toBase58())
        const requests: unknown = field(paramsOf(ix), 'members')
        assert.ok(Array.isArray(requests))
        const states = mints
          .map((m) => ({ m, at: keys.indexOf(deriveTokenPoolConfigPda(PROGRAM, m).toBase58()) }))
          .filter((x) => x.at >= 0)
          .sort((a, b) => a.at - b.at)
        assert.equal(states.length, requests.length)
        return {
          records: keys.flatMap((k) => (recordOf.has(k) ? [recordOf.get(k)!] : [])),
          members: states.map(({ m, at }, i) => {
            const count = Number(field(requests[i], 'laneCount'))
            return {
              mint: m.toBase58(),
              name: NAMES[mints.indexOf(m)]!,
              lanes: keys
                .slice(at + 2, at + 2 + count)
                .map((k) => all.find((c) => v2Of(c, m).toBase58() === k)!),
              ownerWritable: ix.keys[at + 1]!.isWritable,
            }
          }),
        }
      })
  }

  /** The plan's calls with, for each, the member whose later slice it runs and the one refreshed. */
  function crossRefresh(plan: ReturnType<typeof calls>) {
    const seen = new Set<string>()
    const passedBy = new Map<string, Set<bigint>>()
    const out: { call: number; later: string; refreshed: string; chains: bigint[] }[] = []
    plan.forEach((c, i) => {
      // what a member's request passes: its lanes, or for a records-only member (D) the call's
      // records no other member's lane takes
      const own = (m: (typeof c.members)[number]) =>
        m.lanes.length
          ? m.lanes
          : c.records.filter((r) => !c.members.some((o) => o !== m && o.lanes.includes(r)))
      for (const later of c.members.filter((m) => seen.has(m.mint)))
        for (const other of c.members.filter((m) => m.mint !== later.mint)) {
          // D's entries still on OLD: the chains its own earlier and current requests did not pass
          if (other.mint !== MINT4.toBase58()) continue
          const done = new Set([...(passedBy.get(other.mint) ?? []), ...own(other)])
          const chains = later.lanes.filter((l) => !done.has(l))
          if (chains.length) out.push({ call: i, later: later.name, refreshed: other.name, chains })
        }
      for (const m of c.members) {
        seen.add(m.mint)
        passedBy.set(m.mint, new Set([...(passedBy.get(m.mint) ?? []), ...own(m)]))
      }
    })
    return out
  }

  it('plans several members per call when room allows; a later slice sharing a call whose record moves D off OLD keeps D writable', async () => {
    const { mints, accounts, all, sizes } = members()
    const r = await sync.generate(chainOf(accounts, '2i-b3a'), params(mints))
    const plan = calls(r, mints, all)
    const shared = plan.filter((c) => c.members.length >= 2)
    // recheck 5 R5-1: D's records-only slices share calls under the round 4-5 heap charges (a 6-lane
    // first slice beside another member no longer fits)
    assert.ok(shared.length >= 1, `${shared.length} calls with several members of ${plan.length}`)
    // one request per member per call; every lane once, in slices of at most 6 chains
    for (const c of plan) {
      assert.equal(new Set(c.members.map((m) => m.mint)).size, c.members.length)
      for (const m of c.members) assert.ok(m.lanes.length <= 6)
      // every lane moves on with its record, passed in the same call
      for (const m of c.members) for (const l of m.lanes) assert.ok(c.records.includes(l))
    }
    for (const m of mints) {
      const lanes = plan.flatMap((c) =>
        c.members.filter((x) => x.mint === m.toBase58()).flatMap((x) => x.lanes),
      )
      // D's lanes are on the copy already: its entries go by their records alone (S-5)
      assert.deepEqual(
        [...lanes].sort(byChain),
        m.equals(MINT4) ? [] : chainsTo(sizes.get(m.toBase58())!),
      )
    }
    // G2-2 gap 2: C's later slice (its last chain) shares a call with D's first slice; C's record
    // reaches D's stored entry, still on OLD, which D's own request does not pass
    const hits = crossRefresh(plan)
    assert.ok(
      hits.length > 0,
      JSON.stringify(plan.map((c) => c.members.map((m) => `${m.name}:${m.lanes.join('.')}`))),
    )
    for (const h of hits) {
      const d = plan[h.call]!.members.find((m) => m.mint === MINT4.toBase58())!
      // a shrink-or-move of D's section: its wallet is writable (recheck R2-m1)
      assert.equal(d.ownerWritable, true, `call ${h.call}: D's wallet`)
    }
  })

  it("the plan through the program's merge: the shared call moves D's entry onto its record's set, OLD ends gone", async () => {
    const { mints, accounts, all, sizes } = members()
    const r = await sync.generate(chainOf(accounts, '2i-b3a'), params(mints))
    const plan = calls(r, mints, all)
    const setOf = (c: bigint): ModelSet => ({ key: recordSet(c).toBase58(), bytes: 40 })
    const DEFAULT: ModelSet = { key: 'default', bytes: 8 }
    const OLD_SET: ModelSet = { key: OLD.toBase58(), bytes: 40 }
    const sections = new Map<string, ModelSection | undefined>(
      mints.map((m) => [m.toBase58(), undefined]),
    )
    sections.set(MINT4.toBase58(), {
      sets: [DEFAULT, OLD_SET],
      chains: new Map(all.map((c) => [c, 1])),
    })
    const hits = crossRefresh(plan)
    assert.ok(hits.length > 0)
    plan.forEach((call, i) => {
      const passed = new Map(call.records.map((c) => [c, setOf(c)]))
      for (const m of call.members) {
        const before = sections.get(m.mint)
        const work = modelMerge(before, DEFAULT, passed, m.lanes)
        assert.ok(work.section.sets.length <= 8, `${m.name}: ${work.section.sets.length} sets`)
        sections.set(m.mint, work.section)
        // the shared call: D's entry on the other member's chain leaves OLD for its record's set
        for (const h of hits.filter((x) => x.call === i && m.mint === MINT4.toBase58()))
          for (const c of h.chains) {
            assert.equal(before!.sets[before!.chains.get(c)!]!.key, OLD.toBase58())
            assert.equal(work.section.sets[work.section.chains.get(c)!]!.key, setOf(c).key)
          }
      }
    })
    for (const m of mints) {
      const s = sections.get(m.toBase58())!
      const chains = m.equals(MINT4) ? all : chainsTo(sizes.get(m.toBase58())!)
      assert.deepEqual([...s.chains.keys()].sort(byChain), chains)
      for (const c of chains) assert.equal(s.sets[s.chains.get(c)!]!.key, setOf(c).key)
      assert.ok(!s.sets.some((x) => x.key === OLD.toBase58()), `${m.toBase58()} still holds OLD`)
    }
  })
})
