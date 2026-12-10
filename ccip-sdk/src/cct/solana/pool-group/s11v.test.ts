/**
 * SDK stage 2i-e (program chainlink-ccip-solana `19508f7`, design 46, review 46-B R1.8 S-1 … S-11):
 * the mint CCV copy at 9 sets, the crank order with rule H and R1' per member, records-only
 * updates, drop and re-add, the owner wallet on drops (6217), targeted spill by default, the heap
 * and CU model, the event's `entries_dropped` with the pre-2i-e fallback.
 *
 * The planner's transactions are replayed through a model of the 2i-e writer written from the
 * program (`__tests__/merge-2ie.ts`), so a plan is checked end to end without a validator: no
 * refusal, no drop where none is due, the sets a member ends with.
 */

import { Buffer } from 'buffer'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { describe, it } from 'node:test'

import { type PublicKey, Keypair } from '@solana/web3.js'

import '../../../index.ts'
import { IDL as BASE_2I } from '../../../solana/idl/pool-groups-19508f7/BASE_TOKEN_POOL.ts'
import { parseSolanaLogs } from '../../../solana/utils.ts'
import { deriveTokenPoolConfigPda } from '../programs/token-pool.ts'
import { HOLDER, POOL_OWNER, base, chainOf, key, nameOf } from './__tests__/b1-fixtures.ts'
import {
  type StoredSet,
  ccvSet,
  crank,
  flaggedLane,
  paramsOf,
  section,
  sectionBody,
  v2Of,
  withPending,
} from './__tests__/b3a-fixtures.ts'
import {
  type MLanes,
  type MSched,
  type MSection,
  MAX_SLOTS,
  fold,
  modelSyncMember,
} from './__tests__/merge-2ie.ts'
import { decodePoolGroupChainConfigV2, poolGroupPdas } from './accounts.ts'
import { decodePoolGroupEvents } from './events.ts'
import { GROUP, MINT, NOW, PROGRAM } from './fixtures.test.helpers.ts'
import {
  MAX_MINT_CCV_SETS,
  MAX_MINT_CCV_SLOTS,
  decodeMintCcvSection,
  isMintCcvFailure,
  laneMintCcvSchedule,
} from './mint-ccv.ts'
import {
  MEMBER_CCV_CU_SLOW_PATH,
  POOL_GROUP_MEMBER_CCV_OPERATIONS,
  ccvEntryStale,
  ccvEntryWorksLater,
  chunkRequests,
  classifyMemberCcvUpdates,
  foreignPlacementExtra,
  memberCcvOutcomes,
  memberCcvSpill,
  memberMergeCompares,
  memberNothingPending,
  memberSectionHeap,
  memberSlices,
  sectionMayShrink,
} from './operations/member-ccvs.ts'
import { field } from './operations/write-common.ts'
import { POOL_GROUP_PROGRAM_ERROR_RECOVERY, poolGroupProgramError } from './program-errors.ts'

const op = POOL_GROUP_MEMBER_CCV_OPERATIONS.syncPoolGroupMemberCCVs
const MINT2 = Keypair.generate().publicKey
const T = NOW + 3_600n
const params = (mints: PublicKey[] = [MINT], extra: Record<string, unknown> = {}) => ({
  ...base(HOLDER),
  tokenAddresses: mints.map((m) => m.toBase58()),
  ...extra,
})

// ─── the model's view of fixtures ──────────────────────────────────────────────────────────────

const listsOf = (outbound: readonly PublicKey[], inbound: readonly PublicKey[] = []) =>
  `${outbound.map((k) => k.toBase58()).join(',')}|${inbound.map((k) => k.toBase58()).join(',')}`
/** A stored fixture set as the model's schedule. */
const mOfStored = (s: StoredSet): MSched => ({
  now: listsOf(s.current.outbound, s.current.inbound),
  pending: s.pending
    ? {
        lists: listsOf(s.pending.outbound, s.pending.inbound),
        at: BigInt(s.pending.activatesAt.toString()),
      }
    : null,
})
/** A record (outbound `ccvs`, maybe a pending outbound list) as the model's schedule. */
const mOfRecord = (
  ccvs: PublicKey[],
  pending?: { outbound: PublicKey[]; activatesAt: bigint } | null,
) =>
  fold(
    {
      now: listsOf(ccvs),
      pending: pending ? { lists: listsOf(pending.outbound), at: pending.activatesAt } : null,
    },
    NOW,
  )

type Member = { section: MSection | null; lanes: MLanes }
type Landed = {
  mint: string
  lanesOn: bigint[]
  lanesOff: bigint[]
  over: bigint[]
  dropped: bigint[]
  sets: number
  slow: boolean
}

/**
 * Replays a plan's transactions through the writer model, one member request at a time, in order.
 * A lane whose own lane copy is synced in the same transaction is current from then on.
 */
function replay(
  result: {
    transactions: {
      instructions: {
        programId: PublicKey
        data: Buffer
        keys: { pubkey: PublicKey; isWritable: boolean }[]
      }[]
    }[]
  },
  chains: readonly bigint[],
  members: Map<string, Member>,
  records: ReadonlyMap<bigint, MSched>,
  def: MSched,
): { landed: Landed[]; errors: string[]; maxSets: number } {
  const recordOf = new Map(
    chains.map((c) => [poolGroupPdas.groupChain(PROGRAM, GROUP, c).toBase58(), c]),
  )
  const mintKeys = [...members.keys()]
  const stateOf = new Map(
    mintKeys.map((m) => [deriveTokenPoolConfigPda(PROGRAM, keyOfMint(m)).toBase58(), m]),
  )
  const laneOf = new Map<string, { mint: string; chain: bigint }>()
  for (const m of mintKeys)
    for (const c of chains) laneOf.set(v2Of(c, keyOfMint(m)).toBase58(), { mint: m, chain: c })
  const landed: Landed[] = []
  const errors: string[] = []
  let maxSets = 0
  for (const tx of result.transactions) {
    for (const ix of tx.instructions.filter((i) => i.programId.equals(PROGRAM))) {
      const name = nameOf(ix)
      if (name === 'syncGroupCcvs') {
        for (const k of ix.keys) {
          const lane = laneOf.get(k.pubkey.toBase58())
          if (lane && k.isWritable) {
            const lanes = members.get(lane.mint)!.lanes
            lanes.set(lane.chain, {
              ...(lanes.get(lane.chain) ?? { flagged: false }),
              current: true,
            })
          }
        }
        continue
      }
      if (name !== 'syncMemberCcvs') continue
      const p = paramsOf(ix)
      const passed = new Map<bigint, MSched>()
      for (const k of ix.keys) {
        const c = recordOf.get(k.pubkey.toBase58())
        if (c !== undefined) passed.set(c, records.get(c)!)
      }
      const requests = field(p, 'members')
      assert.ok(Array.isArray(requests))
      const states = ix.keys.flatMap((k, at) => {
        const mint = stateOf.get(k.pubkey.toBase58())
        return mint ? [{ mint, at }] : []
      })
      assert.equal(states.length, requests.length)
      states.forEach(({ mint, at }, i) => {
        const req: unknown = requests[i]
        const laneCount = Number(field(req, 'laneCount'))
        const off = BigInt(String(field(req, 'lanesOff')))
        const evictRaw = field(req, 'evictChains')
        const lanes = ix.keys.slice(at + 2, at + 2 + laneCount).map((k, j) => ({
          chain: laneOf.get(k.pubkey.toBase58())!.chain,
          off: ((off >> BigInt(j)) & 1n) === 1n,
        }))
        const m = members.get(mint)!
        const out = modelSyncMember(m.section, def, passed, m.lanes, {
          lanes,
          evict: Array.isArray(evictRaw) ? evictRaw.map((c) => BigInt(String(c))) : [],
          ownerWritable: ix.keys[at + 1]!.isWritable,
        })
        if ('error' in out) {
          errors.push(`${mint}: ${out.error}`)
          return
        }
        m.section = out.section
        maxSets = Math.max(maxSets, out.section.sets.length)
        landed.push({
          mint,
          lanesOn: out.lanesOn,
          lanesOff: out.lanesOff,
          over: out.over,
          dropped: out.dropped,
          sets: out.section.sets.length,
          slow: out.slow,
        })
      })
    }
  }
  return { landed, errors, maxSets }
}
const MINTS = new Map([MINT, MINT2].map((m) => [m.toBase58(), m]))
const keyOfMint = (m: string) => MINTS.get(m)!

/** A model member from a fixture section: its sets and entries, every chain's lane flagged or not. */
const memberOf = (
  sets: StoredSet[] | null,
  entries: [bigint, number][],
  lanes: (c: bigint) => boolean,
  chains: readonly bigint[],
): Member => ({
  section: sets
    ? { sets: sets.map((s) => fold(mOfStored(s), NOW)), chains: new Map(entries) }
    : null,
  lanes: new Map(chains.map((c) => [c, { flagged: lanes(c), current: false }])),
})

const programIxNames = (r: {
  transactions: { instructions: { programId: PublicKey; data: Buffer }[] }[]
}) =>
  r.transactions.map((t) =>
    t.instructions.filter((i) => i.programId.equals(PROGRAM)).map((i) => nameOf(i)),
  )
const syncIxs = (r: {
  transactions: {
    instructions: {
      programId: PublicKey
      data: Buffer
      keys: { pubkey: PublicKey; isWritable: boolean }[]
    }[]
  }[]
}) =>
  r.transactions
    .flatMap((t) => t.instructions)
    .filter((i) => i.programId.equals(PROGRAM) && nameOf(i) === 'syncMemberCcvs')

/** Distinct one-key CCV sets K(1) … */
const K = (n: number) => key(150 + n)

// ─── S-1 ──────────────────────────────────────────────────────────────────────────────────────

describe('2i-e S-1: the copy at 9 sets', () => {
  it('constants, the decoder at 9 sets and a flagged lane served from a 9-set section', () => {
    assert.equal(MAX_MINT_CCV_SETS, 8)
    assert.equal(MAX_MINT_CCV_SLOTS, 9)
    const sets = [ccvSet([]), ...Array.from({ length: 8 }, (_, i) => ccvSet([K(i + 1)]))]
    const body = sectionBody({ sets, chains: [[7n, 8]] })
    const d = decodeMintCcvSection(body)
    assert.ok(!isMintCcvFailure(d))
    assert.equal(d.sets.length, 9)
    const lane = decodePoolGroupChainConfigV2(flaggedLane(), 'lane').ext
    assert.ok(lane)
    const state = Buffer.concat([Buffer.alloc(100), Buffer.alloc(64), section(body)])
    // the group tail is not parsed here: the section after it is
    const served = laneMintCcvSchedule(state, 100, lane, 0, 7n)
    assert.ok(!isMintCcvFailure(served), 'served')
    assert.deepEqual(served.current.outbound, [K(8).toBase58()])
  })

  it('foreign placements and set compares at 9 sets: up to 10 same_schedule calls a placement', () => {
    assert.equal(foreignPlacementExtra(1), 1_500 * (MAX_MINT_CCV_SLOTS + 1))
  })

  it('the planner reads a 9-set section as ours (no first-section warning); a steady 9 spills its smallest set (T4)', async () => {
    const chains = [1n, 2n, 3n, 4n, 5n, 6n, 7n, 8n]
    const sets = [ccvSet([]), ...chains.map((c) => ccvSet([K(Number(c))]))]
    const r = await op.generate(
      chainOf(
        crank({
          chains,
          ccvs: (c) => [K(Number(c))],
          lanes: () => ({ flagged: true }),
          sections: [section(sectionBody({ sets, chains: chains.map((c, i) => [c, i + 1]) }))],
        }),
        '2i-b3a',
      ),
      params(),
    )
    assert.deepEqual(r.warnings, [])
    // the chains use 9 distinct schedules (T4): one set of one lane goes to its lane copy (asked
    // off, its lane-copy sync first); every other entry is refreshed by its record alone (S-5)
    assert.equal(r.spilled.length, 1)
    const ixs = syncIxs(r)
    const lanes = ixs.map((ix) => Number(field(paramsOf(ix), 'members', '0', 'laneCount')))
    assert.equal(
      lanes.reduce((a, b) => a + b, 0),
      1,
    )
    const offIx = ixs[lanes.indexOf(1)]!
    assert.equal(String(field(paramsOf(offIx), 'members', '0', 'lanesOff')), '1')
    assert.equal(
      ixs.reduce((n, ix) => n + Number(field(paramsOf(ix), 'recordCount')), 0),
      8,
    )
    assert.ok(programIxNames(r).flat().includes('syncGroupCcvs'))
    // opted out: nothing spilled, the steady ninth set reported
    const kept = await op.generate(
      chainOf(
        crank({
          chains,
          ccvs: (c) => [K(Number(c))],
          lanes: () => ({ flagged: true }),
          sections: [section(sectionBody({ sets, chains: chains.map((c, i) => [c, i + 1]) }))],
        }),
        '2i-b3a',
      ),
      params(undefined, { spillToLaneCopies: false }),
    )
    assert.deepEqual(kept.spilled, [])
    assert.ok(kept.findings.some((f) => /9 distinct CCV schedules/.test(f.reason)))
    for (const ix of syncIxs(kept))
      assert.equal(Number(field(paramsOf(ix), 'members', '0', 'laneCount')), 0)
  })
})

// ─── S-2, S-8, S-11 ───────────────────────────────────────────────────────────────────────────

describe('2i-e S-2, S-8: the vendored IDL, the errors, the event', () => {
  it('6216 MintCcvSetCapExceeded and 6217 MintCcvOwnerWalletReadOnly, named with recovery text', () => {
    const byCode = (code: number) => BASE_2I.errors.find((e) => e.code === code)?.name
    assert.equal(byCode(6211), 'MintCcvMapFull')
    assert.equal(byCode(6216), 'MintCcvSetCapExceeded')
    assert.equal(byCode(6217), 'MintCcvOwnerWalletReadOnly')
    const cap = poolGroupProgramError(6216, [])
    assert.equal(cap.name, 'MintCcvSetCapExceeded')
    assert.match(cap.text, /program invariant/)
    assert.match(cap.text, /fewer records/)
    const owner = poolGroupProgramError(6217, [])
    assert.equal(owner.name, 'MintCcvOwnerWalletReadOnly')
    assert.match(owner.text, /owner wallet writable/)
    assert.match(owner.text, /stale entries/)
    // 6211's meaning narrowed: only a flagged lane without an entry, with a stale lane copy
    const full = POOL_GROUP_PROGRAM_ERROR_RECOVERY.MintCcvMapFull ?? ''
    assert.match(full, /no entry/)
    assert.match(full, /lane copy is stale/)
    assert.doesNotMatch(full, /entry kept must change set/)
    assert.doesNotMatch(full, /take a newcomer off/)
  })

  const tag = createHash('sha256').update('event:MintCcvsSynced').digest().subarray(0, 8)
  const u64s = (xs: bigint[]) => {
    const b = Buffer.alloc(4 + 8 * xs.length)
    b.writeUInt32LE(xs.length, 0)
    xs.forEach((x, i) => b.writeBigUInt64LE(x, 4 + 8 * i))
    return b
  }
  /** `MintCcvsSynced` (19508f7 layout; `dropped` undefined: the pre-2i-e layout). */
  const synced = (o: {
    on?: bigint[]
    off?: bigint[]
    over?: bigint[]
    dropped?: bigint[]
    sets?: number
    mint?: PublicKey
  }) => {
    const sets = Buffer.alloc(3)
    sets.writeUInt8(o.sets ?? 2, 0)
    sets.writeUInt16LE(1, 1)
    return Buffer.concat([
      tag,
      GROUP.toBuffer(),
      (o.mint ?? MINT).toBuffer(),
      Buffer.from([0]), // policy: None
      u64s([]),
      sets,
      u64s(o.on ?? []),
      u64s(o.off ?? []),
      u64s(o.over ?? []),
      ...(o.dropped ? [u64s(o.dropped)] : []),
    ])
  }
  const decode = (...bodies: Buffer[]) =>
    decodePoolGroupEvents(
      {
        // the fields a parsed log lacks beside a transaction's (not read by the decoder)
        logs: parseSolanaLogs([
          `Program ${PROGRAM.toBase58()} invoke [1]`,
          ...bodies.map((b) => `Program data: ${b.toString('base64')}`),
          `Program ${PROGRAM.toBase58()} success`,
        ]).map((l) => ({ ...l, transactionHash: '', blockNumber: 0, blockTimestamp: 0 })),
      },
      PROGRAM,
    )

  it('decodes entriesDropped (2i-e) and a pre-2i-e event through the fallback (4 zero bytes)', () => {
    const [now, old] = decode(synced({ on: [1n], dropped: [2n] }), synced({ on: [1n] }))
    assert.ok(now?.name === 'MintCcvsSynced' && old?.name === 'MintCcvsSynced')
    assert.deepEqual(now.data.entriesDropped.map(String), ['2'])
    assert.equal(now.pre2iE, undefined)
    assert.deepEqual(old.data.entriesDropped, [])
    assert.deepEqual(old.data.lanesOnMintCopy.map(String), ['1'])
    assert.equal(old.pre2iE, true)
    // other bytes the coder does not know are still skipped
    assert.equal(decode(Buffer.concat([tag, Buffer.alloc(5)])).length, 0)
  })

  it('S-3: a dropped passed lane is in neither lane list and is reported from entriesDropped; an unpassed chain too', () => {
    // chain 2 was passed (lane) and dropped: the program lists it only in entries_dropped (m-4
    // fix); chain 9 was not passed, another member's record dropped its entry
    const events = decode(synced({ on: [1n], dropped: [2n, 9n], over: [3n] }))
    const out = memberCcvOutcomes(GROUP, events)
    const e = events[0]
    assert.ok(e?.name === 'MintCcvsSynced')
    assert.ok(!e.data.lanesOnMintCopy.some((c) => c.eqn(2)))
    assert.ok(!e.data.lanesOffMintCopy.some((c) => c.eqn(2)))
    assert.deepEqual(
      out.extra.entriesDropped?.map((l) => l.remoteChainSelector),
      [2n, 9n],
    )
    const dropped = out.findings.filter((f) => /entry was dropped/.test(f.reason))
    assert.deepEqual(
      dropped.map((f) => [f.check, f.remoteChainSelector]),
      [
        ['CCVS_NOT_SYNCED', 2n],
        ['CCVS_NOT_SYNCED', 9n],
      ],
    )
    assert.match(dropped[0]!.reason, /fails closed/)
    assert.match(dropped[0]!.reason, /re-adds/)
    // over capacity: "no room for a new set", not "8 distinct sets"
    const over = out.findings.find((f) => f.remoteChainSelector === 3n)
    assert.match(over?.reason ?? '', /no room for a new set \(8 live, or 9 while a set is moving\)/)
    assert.deepEqual(
      out.extra.lanesOverCapacity?.map((l) => l.remoteChainSelector),
      [3n],
    )
  })

  it('S-3: 9 sets at the end of the write is reported; 9 on an earlier event is normal', () => {
    const moving = memberCcvOutcomes(GROUP, decode(synced({ sets: 9 }), synced({ sets: 8 })))
    assert.ok(!moving.findings.some((f) => /holds 9 sets/.test(f.reason)))
    const steady = memberCcvOutcomes(GROUP, decode(synced({ sets: 8 }), synced({ sets: 9 })))
    assert.ok(steady.findings.some((f) => /holds 9 sets/.test(f.reason)))
  })

  it('S-11: a pre-2i-e event warns "pre-2i-e writer"; plan warnings are kept', () => {
    const out = memberCcvOutcomes(GROUP, decode(synced({})), ['plan warning'])
    assert.equal(out.extra.warnings[0], 'plan warning')
    assert.match(out.extra.warnings[1] ?? '', /pre-2i-e writer/)
    assert.equal(memberCcvOutcomes(GROUP, decode(synced({ dropped: [] }))).extra.warnings.length, 0)
  })
})

// ─── S-4 classes, rule H, R1' per member ──────────────────────────────────────────────────────

describe('2i-e S-4: classes, rule H, R1 prime per member', () => {
  const sch = (
    outbound: string[],
    upcoming: { outbound: string[]; activatesAt: bigint } | null = null,
  ) => ({ outbound, inbound: [], upcoming: upcoming && { ...upcoming, inbound: [] } })

  it('stale compares both directions; works_later at either pending activation (rule H)', () => {
    assert.equal(ccvEntryStale(sch(['a']), sch(['a'])), false)
    assert.equal(ccvEntryStale(sch(['a']), sch(['b'])), true)
    assert.equal(
      ccvEntryStale({ outbound: ['a'], inbound: ['x'], upcoming: null }, sch(['a'])),
      true,
    )
    // the set heals: at its pending activation it gives the record's lists
    assert.equal(
      ccvEntryWorksLater(sch(['a'], { outbound: ['b'], activatesAt: T }), sch(['b'])),
      true,
    )
    // the record comes back to the set at its activation
    assert.equal(
      ccvEntryWorksLater(sch(['a']), sch(['b'], { outbound: ['a'], activatesAt: T })),
      true,
    )
    // nothing pending, or pending to other lists: never heals
    assert.equal(ccvEntryWorksLater(sch(['a']), sch(['b'])), false)
    assert.equal(
      ccvEntryWorksLater(sch(['a'], { outbound: ['c'], activatesAt: T }), sch(['b'])),
      false,
    )
  })

  const def = sch([])
  const base5 = {
    sets: [
      def,
      sch(['A']),
      sch(['B']),
      sch(['C']),
      sch(['H'], { outbound: ['H2'], activatesAt: T }),
    ],
    entries: new Map<bigint, number>([
      [1n, 1],
      [2n, 1],
      [3n, 2],
      [4n, 3],
      [5n, 4],
      [6n, 3],
    ]),
    defaultNow: def,
    leaving: new Set<bigint>(),
    lanesOn: [] as bigint[],
  }

  it('free, stale, class and remaining; the doomed set ranks first', () => {
    const records = new Map([
      [1n, sch(['B'])], // free: onto stored B
      [2n, sch([])], // free: onto the default
      [3n, sch(['B'], { outbound: ['B2'], activatesAt: T })], // working, target absent: class
      [4n, sch(['X'])], // stale, never heals
      [5n, sch(['H2'])], // stale, heals at T (rule H)
      [6n, sch(['C'], { outbound: ['C2'], activatesAt: T })], // working, target absent: class
    ])
    const c = classifyMemberCcvUpdates({ ...base5, records, updates: [1n, 2n, 3n, 4n, 5n, 6n] })
    const by = new Map(c.updates.map((u) => [u.chain, u]))
    assert.equal(c.nothingPending, false)
    assert.equal(by.get(1n)?.step, 'free')
    assert.equal(by.get(2n)?.step, 'free')
    assert.equal(by.get(3n)?.step, 'class')
    // 5 sets stored (< 8): a stale entry may take a set now
    assert.equal(by.get(4n)?.step, 'stale')
    assert.equal(by.get(4n)?.mayDrop, true)
    assert.equal(by.get(5n)?.step, 'remaining')
    assert.equal(by.get(5n)?.healLater, true)
    assert.equal(by.get(5n)?.mayDrop, false)
    // set 2 (B) loses its only entry: doomed; set 3 (C) loses both of its: doomed; set 1 (A)
    // loses both; set 4 keeps chain 5 (heal-later moves only later)
    assert.equal(c.rank(2), 0)
    assert.equal(c.rank(3), 0)
    assert.equal(c.rank(4), 1)
  })

  it('with a notice and 8 sets, a never-heals stale entry waits (remaining) unless the ninth is open', () => {
    const sets8 = [def, ...['A', 'B', 'C', 'D', 'E', 'F', 'G'].map((k) => sch([k]))]
    const entries = new Map<bigint, number>([
      [1n, 1],
      [2n, 2],
    ])
    const records = new Map([
      [1n, sch(['X'])],
      [2n, sch(['B'], { outbound: ['B2'], activatesAt: T })],
    ])
    const at8 = classifyMemberCcvUpdates({
      ...base5,
      sets: sets8,
      entries,
      records,
      updates: [1n, 2n],
    })
    assert.equal(at8.updates.find((u) => u.chain === 1n)?.step, 'remaining')
    const at9 = classifyMemberCcvUpdates({
      ...base5,
      sets: [...sets8, sch(['B2'], null)],
      entries,
      records,
      updates: [1n, 2n],
    })
    assert.equal(at9.updates.find((u) => u.chain === 1n)?.step, 'stale')
  })

  it('R1 prime per member (F-2): a pending record of a chain this member does not place does not count', () => {
    const sets = [def, sch(['A'])]
    const entries = new Map<bigint, number>([[1n, 1]])
    const records = new Map([
      [1n, sch(['X'])],
      // another member's chain, with a notice pending
      [99n, sch(['Y'], { outbound: ['Z'], activatesAt: T })],
    ])
    const m = { ...base5, sets, entries, records, updates: [1n] }
    assert.equal(memberNothingPending(m), true)
    // once this member places chain 99 (its lane passed), it counts
    assert.equal(memberNothingPending({ ...m, lanesOn: [99n] }), false)
    // a pending default, or a pending stored set of a live entry, switches R1' off
    assert.equal(
      memberNothingPending({ ...m, defaultNow: sch([], { outbound: ['d'], activatesAt: T }) }),
      false,
    )
    assert.equal(
      memberNothingPending({ ...m, sets: [def, sch(['A'], { outbound: ['A2'], activatesAt: T })] }),
      false,
    )
    // an evicted entry's pending set does not count
    assert.equal(
      memberNothingPending({
        ...m,
        sets: [def, sch(['A'], { outbound: ['A2'], activatesAt: T })],
        leaving: new Set([1n]),
      }),
      true,
    )
  })
})

// ─── S-4, S-5 through the writer model: R3-2 at small scale ────────────────────────────────────

/** An 8-set member: the default (none) and K1…K7; chains 1-7 on K1, chains 8-13 on K2…K7. */
function r32(o: { delay0: boolean }) {
  const chains = Array.from({ length: 13 }, (_, i) => BigInt(i + 1))
  const sets = [ccvSet([]), ...Array.from({ length: 7 }, (_, i) => ccvSet([K(i + 1)]))]
  const entries: [bigint, number][] = chains.map((c) => [c, c <= 7n ? 1 : Number(c) - 6])
  const ccvs = (c: bigint) => (c <= 7n ? (o.delay0 ? [K(20)] : [K(1)]) : [K(Number(c) - 6)])
  const pending = (c: bigint) =>
    !o.delay0 && c <= 7n ? { outbound: [K(20)], activatesAt: T } : null
  const accounts = crank({
    chains,
    ccvs,
    pending,
    lanes: () => ({ flagged: true }),
    sections: [section(sectionBody({ sets, chains: entries }))],
  })
  const records = new Map(chains.map((c) => [c, mOfRecord(ccvs(c), pending(c))]))
  const members = new Map([[MINT.toBase58(), memberOf(sets, entries, () => true, chains)]])
  return { chains, accounts, records, members }
}

describe('2i-e S-4, S-5: R3-2 (8 sets, a 7-chain set moves) through the writer model', () => {
  for (const delay0 of [false, true])
    it(`${delay0 ? 'delay 0 (E2-0 shape, R1 prime)' : 'with a notice (E1 shape, R1)'}: records only, no refusal, no drop, 9 sets then 8`, async () => {
      const s = r32({ delay0 })
      const r = await op.generate(chainOf(s.accounts, '2i-b3a'), params())
      // records only: no lane passed, no lane-copy sync
      for (const ix of syncIxs(r))
        assert.equal(Number(field(paramsOf(ix), 'members', '0', 'laneCount')), 0)
      assert.ok(!programIxNames(r).flat().includes('syncGroupCcvs'))
      const out = replay(r, s.chains, s.members, s.records, mOfRecord([]))
      assert.deepEqual(out.errors, [])
      assert.ok(
        out.landed.every((l) => l.dropped.length === 0),
        'no drop',
      )
      assert.equal(out.maxSets, MAX_SLOTS, 'the ninth set opens while the class moves')
      const end = s.members.get(MINT.toBase58())!.section!
      assert.equal(end.sets.length, 8, 'K1 empties: 8 sets at the end')
      const k20 = end.sets.findIndex(
        (x) => x.now === listsOf([K(20)]) || x.pending?.lists === listsOf([K(20)]),
      )
      for (let c = 1n; c <= 7n; c++) assert.equal(end.chains.get(c), k20)
      // the slices of the class carry only its chains (one class per slice, the copy being full)
      assert.ok(
        out.landed.some((l) => l.slow),
        'the slow path admitted the ninth set',
      )
    })

  it('on 9aa10b7 rules the same plan would be refused (the fast merge alone): the reason S-5 passes no lane', async () => {
    // a UI (the lane passed with its record) at 8 sets with a stale lane copy is 9aa10b7's
    // MintCcvMapFull; the model's 2i-e path takes the ninth set instead, the SDK passes no lane
    const s = r32({ delay0: true })
    const m = s.members.get(MINT.toBase58())!
    const passed = new Map([[1n, s.records.get(1n)!]])
    const lanes: MLanes = new Map([[1n, { flagged: true, current: false }]])
    const asUi = modelSyncMember(m.section, mOfRecord([]), passed, lanes, {
      lanes: [{ chain: 1n, off: false }],
      evict: [],
      ownerWritable: true,
    })
    assert.ok(!('error' in asUi) && asUi.slow)
  })
})

// ─── S-6, S-7: drop, 6217, re-add, heal-later ─────────────────────────────────────────────────

/**
 * A full member (9 sets: the default, K1…K8, each with one entry) whose chain 1 on K1 is stale
 * (its record moved to K30 at once) while another set holds a pending set (R1' off): nothing fits
 * and, never healing, chain 1 is dropped. `heal`: K1 holds K30 pending at T instead (rule H).
 */
function full9(o: { heal: boolean; mints?: PublicKey[] }) {
  const chains = Array.from({ length: 8 }, (_, i) => BigInt(i + 1))
  const sets = [
    ccvSet([]),
    o.heal ? withPending(ccvSet([K(1)]), [K(30)], T) : ccvSet([K(1)]),
    ...Array.from({ length: 7 }, (_, i) =>
      i === 0 ? withPending(ccvSet([K(i + 2)]), [K(40)], T) : ccvSet([K(i + 2)]),
    ),
  ]
  const entries: [bigint, number][] = chains.map((c) => [c, Number(c)])
  const ccvs = (c: bigint) => (c === 1n ? [K(30)] : [K(Number(c))])
  const pending = (c: bigint) => (c === 2n ? { outbound: [K(40)], activatesAt: T } : null)
  const mints = o.mints ?? [MINT]
  const accounts = crank({
    chains,
    ccvs,
    pending,
    mints,
    lanes: () => ({ flagged: true }),
    sections: [section(sectionBody({ sets, chains: entries }))],
  })
  const records = new Map(chains.map((c) => [c, mOfRecord(ccvs(c), pending(c))]))
  const members = new Map(
    mints.map((m) => [m.toBase58(), memberOf(sets, entries, () => true, chains)]),
  )
  return { chains, accounts, records, members, sets }
}

describe('2i-e S-6, S-7: drops, the owner wallet (6217), re-adds and heal-later entries', () => {
  it('a never-heals stale entry: the owner is writable, the model drops it with no refusal, the follow-up re-adds', async () => {
    // opted out of the spill: by default the T4 rule takes this chain to its lane copy instead
    // (its target would be a ninth schedule), below
    const s = full9({ heal: false })
    const r = await op.generate(
      chainOf(s.accounts, '2i-b3a'),
      params(undefined, { remoteChainSelectors: [1n], spillToLaneCopies: false }),
    )
    const [ix] = syncIxs(r)
    assert.equal(ix!.keys.find((k) => k.pubkey.equals(POOL_OWNER))?.isWritable, true)
    assert.equal(Number(field(paramsOf(ix!), 'members', '0', 'laneCount')), 0)
    const out = replay(r, s.chains, s.members, s.records, mOfRecord([]))
    assert.deepEqual(out.errors, [])
    assert.deepEqual(
      out.landed.flatMap((l) => l.dropped),
      [1n],
    )
    // a dropped passed chain is in neither list (none was passed here: records only)
    assert.ok(!out.landed.some((l) => l.lanesOn.includes(1n) || l.lanesOff.includes(1n)))
    const f = r.followUps?.find((x) => x.operation === 'syncPoolGroupMemberCCVs')
    assert.ok(f, 'the re-add follow-up')
    assert.deepEqual(f.inputs && 'tokenAddresses' in f.inputs ? f.inputs.tokenAddresses : [], [
      MINT.toBase58(),
    ])
    // the 6217 case: the same request with the owner wallet read only is refused by name
    const again = full9({ heal: false })
    const m = again.members.get(MINT.toBase58())!
    const refused = modelSyncMember(
      m.section,
      mOfRecord([]),
      new Map([[1n, again.records.get(1n)!]]),
      m.lanes,
      {
        lanes: [],
        evict: [],
        ownerWritable: false,
      },
    )
    assert.deepEqual(refused, { error: 'MintCcvOwnerWalletReadOnly' })
  })

  it('S-6: the next plan re-adds the dropped chain with its lane (N), last, with its lane copy synced at 8 sets', async () => {
    // after the drop: chain 1 flagged without an entry, its record K30 chain-specific
    const chains = Array.from({ length: 8 }, (_, i) => BigInt(i + 1))
    const sets = [ccvSet([]), ...Array.from({ length: 7 }, (_, i) => ccvSet([K(i + 2)]))]
    const entries: [bigint, number][] = chains.slice(1).map((c) => [c, Number(c) - 1])
    const ccvs = (c: bigint) => (c === 1n ? [K(30)] : [K(Number(c))])
    const r = await op.generate(
      chainOf(
        crank({
          chains,
          ccvs,
          lanes: () => ({ flagged: true }),
          sections: [section(sectionBody({ sets, chains: entries }))],
        }),
        '2i-b3a',
      ),
      params(),
    )
    const ixs = syncIxs(r)
    const last = ixs.at(-1)!
    assert.equal(Number(field(paramsOf(last), 'members', '0', 'laneCount')), 1)
    assert.ok(last.keys.some((k) => k.pubkey.equals(v2Of(1n))))
    for (const ix of ixs.slice(0, -1))
      assert.equal(Number(field(paramsOf(ix), 'members', '0', 'laneCount')), 0)
    // 8 sets stored and its set new: its own lane copy is synced in the same transaction (S-5)
    const names = programIxNames(r).find(
      (t) => t.includes('syncMemberCcvs') && t.includes('syncGroupCcvs'),
    )
    assert.ok(names, 'lane-copy sync bundled with the re-add')
    assert.ok(names.indexOf('syncGroupCcvs') < names.lastIndexOf('syncMemberCcvs'))
    // through the model: no MintCcvMapFull; the lane is over and moves off onto its current copy
    const records = new Map(chains.map((c) => [c, mOfRecord(ccvs(c))]))
    const members = new Map([[MINT.toBase58(), memberOf(sets, entries, () => true, chains)]])
    const out = replay(r, chains, members, records, mOfRecord([]))
    assert.deepEqual(out.errors, [])
    // without the lane-copy sync the same request is 9aa10b7's refusal
    const bare = memberOf(sets, entries, () => true, chains)
    const refused = modelSyncMember(
      bare.section,
      mOfRecord([]),
      new Map([[1n, records.get(1n)!]]),
      bare.lanes,
      {
        lanes: [{ chain: 1n, off: false }],
        evict: [],
        ownerWritable: true,
      },
    )
    assert.deepEqual(refused, { error: 'MintCcvMapFull' })
  })

  it('gate: a heal-later stale entry is neither dropped nor re-added', async () => {
    const s = full9({ heal: true })
    const r = await op.generate(
      chainOf(s.accounts, '2i-b3a'),
      params(undefined, { remoteChainSelectors: [1n], spillToLaneCopies: false }),
    )
    const ixs = syncIxs(r)
    // its record alone, never its lane; no re-add follow-up
    for (const ix of ixs) assert.equal(Number(field(paramsOf(ix), 'members', '0', 'laneCount')), 0)
    assert.ok(!r.followUps?.some((x) => x.operation === 'syncPoolGroupMemberCCVs'))
    assert.deepEqual(r.spilled, [])
    const out = replay(r, s.chains, s.members, s.records, mOfRecord([]))
    assert.deepEqual(out.errors, [])
    assert.deepEqual(
      out.landed.flatMap((l) => l.dropped),
      [],
    )
    // it keeps its set (K1, healing to K30 at T)
    const m = s.members.get(MINT.toBase58())!.section!
    const at = m.chains.get(1n)
    assert.ok(at !== undefined && m.sets[at]!.pending?.lists === listsOf([K(30)]))
  })

  it("gate (6217, review B m-6): member A's record drops member B's stale entry; B's owner is writable in the shared call", async () => {
    // A and B share the source; B's chain 1 entry is stale. chunkRequests marks B's wallet
    // writable whenever a passed record's chain has an entry on B (the safe superset)
    const b = { mint: MINT2, owner: POOL_OWNER, ownerWritable: false, lanes: [], evict: [] }
    const reqs = chunkRequests([
      {
        request: { mint: MINT, owner: POOL_OWNER, ownerWritable: false, lanes: [], evict: [] },
        records: [{ chain: 1n, address: key(1), owed: false }],
        entryChains: new Set(),
      },
      { request: b, records: [], entryChains: new Set([1n]) },
    ])
    assert.equal(reqs[1]!.ownerWritable, true)
    // and the planner for two such members: every call's owner wallets writable, no refusal
    const s = full9({ heal: false, mints: [MINT, MINT2] })
    const r = await op.generate(
      chainOf(s.accounts, '2i-b3a'),
      params([MINT, MINT2], { remoteChainSelectors: [1n], spillToLaneCopies: false }),
    )
    const out = replay(r, s.chains, s.members, s.records, mOfRecord([]))
    assert.deepEqual(out.errors, [])
    assert.deepEqual(
      out.landed.flatMap((l) => l.dropped),
      [1n, 1n],
    )
  })

  it('by default the same stale chain, whose target would be a ninth schedule, goes to its lane copy (T4), no drop', async () => {
    for (const heal of [false, true]) {
      const s = full9({ heal })
      const r = await op.generate(
        chainOf(s.accounts, '2i-b3a'),
        params(undefined, { remoteChainSelectors: [1n] }),
      )
      assert.deepEqual(r.spilled, [{ tokenAddress: MINT.toBase58(), remoteChainSelector: 1n }])
      const out = replay(r, s.chains, s.members, s.records, mOfRecord([]))
      assert.deepEqual(out.errors, [])
      assert.deepEqual(
        out.landed.flatMap((l) => l.dropped),
        [],
      )
      assert.deepEqual(
        out.landed.flatMap((l) => l.lanesOff),
        [1n],
      )
    }
  })

  it('S-7: sectionMayShrink is true when a drop is possible', () => {
    const defaultNow = { outbound: [], inbound: [], upcoming: null }
    const d = decodeMintCcvSection(sectionBody({ sets: [ccvSet([])] }))
    assert.ok(!isMintCcvFailure(d))
    assert.equal(sectionMayShrink(d, false, defaultNow, NOW), false)
    assert.equal(sectionMayShrink(d, false, defaultNow, NOW, true), true)
  })
})

// ─── S-9: targeted spill by default ───────────────────────────────────────────────────────────

/**
 * R-e1: 9 stored sets: the default, P (chain 1 stays, chain 2 moves to τ), τ (chain 3), B1…B6
 * (chains 11-16, each a still-working class whose record has K(60+i) pending at T: target absent).
 */
function re1() {
  const chains = [1n, 2n, 3n, 11n, 12n, 13n, 14n, 15n, 16n]
  const P = K(1)
  const TAU = K(2)
  const sets = [
    ccvSet([]),
    ccvSet([P]),
    ccvSet([TAU]),
    ...Array.from({ length: 6 }, (_, i) => ccvSet([K(10 + i)])),
  ]
  const entries: [bigint, number][] = [
    [1n, 1],
    [2n, 1],
    [3n, 2],
    ...Array.from({ length: 6 }, (_, i): [bigint, number] => [BigInt(11 + i), 3 + i]),
  ]
  const ccvs = (c: bigint) => (c === 1n ? [P] : c <= 3n ? [TAU] : [K(Number(c) - 1)])
  const pending = (c: bigint) =>
    c >= 11n ? { outbound: [K(60 + Number(c))], activatesAt: T } : null
  const accounts = crank({
    chains,
    ccvs,
    pending,
    lanes: () => ({ flagged: true }),
    sections: [section(sectionBody({ sets, chains: entries }))],
  })
  const records = new Map(chains.map((c) => [c, mOfRecord(ccvs(c), pending(c))]))
  const members = new Map([[MINT.toBase58(), memberOf(sets, entries, () => true, chains)]])
  return { chains, accounts, records, members }
}

describe('2i-e S-9: targeted spill by default (UD-e2)', () => {
  it('memberCcvSpill: R-e1 spills the smaller side of the partly-changed pair; T4 the smallest final set', () => {
    const sch = (o: string, up?: string) => ({
      outbound: [o],
      inbound: [],
      upcoming: up ? { outbound: [up], inbound: [], activatesAt: T } : null,
    })
    const def = { outbound: [], inbound: [], upcoming: null }
    const sets = [def, sch('P'), sch('t'), ...[1, 2, 3, 4, 5, 6].map((i) => sch(`B${i}`))]
    const entries = new Map<bigint, number>([
      [1n, 1],
      [2n, 1],
      [3n, 2],
      ...[1, 2, 3, 4, 5, 6].map((i): [bigint, number] => [BigInt(10 + i), 2 + i]),
    ])
    const records = new Map([
      [1n, sch('P')],
      [2n, sch('t')],
      [3n, sch('t')],
      ...[1, 2, 3, 4, 5, 6].map((i): [bigint, ReturnType<typeof sch>] => [
        BigInt(10 + i),
        sch(`B${i}`, `B${i}'`),
      ]),
    ])
    const input = {
      sets,
      entries,
      defaultNow: def,
      records,
      updates: [...entries.keys()],
      lanesOn: [],
      leaving: new Set<bigint>(),
    }
    const classified = classifyMemberCcvUpdates(input).updates
    const all = new Set(entries.keys())
    const spill = memberCcvSpill({ ...input, classified, spillable: all })
    assert.equal(spill?.kind, 'R-e1')
    // P keeps chain 1 (1 lane), τ ends with chains 3 and 2: P is the smaller side
    assert.deepEqual(spill.spill, [1n])
    assert.deepEqual(spill.blocking, [11n, 12n, 13n, 14n, 15n, 16n])
    assert.equal(spill.activatesAt, T)
    // a chain not spillable (no record or not flagged) keeps its side; the other side is chosen
    assert.deepEqual(
      memberCcvSpill({ ...input, classified, spillable: new Set([...all].filter((c) => c !== 1n)) })
        ?.spill,
      [2n, 3n],
    )
    // T4: 9 distinct final schedules at delay 0, no blocking class: spill the smallest
    const t4sets = [def, ...[1, 2, 3, 4, 5, 6, 7, 8].map((i) => sch(`S${i}`))]
    const t4entries = new Map<bigint, number>([
      [1n, 1],
      [2n, 1],
      ...[2, 3, 4, 5, 6, 7, 8].map((i): [bigint, number] => [BigInt(i + 1), i]),
    ])
    const t4 = {
      sets: t4sets,
      entries: t4entries,
      defaultNow: def,
      records: new Map([...t4entries].map(([c, set]) => [c, t4sets[set]!])),
      updates: [...t4entries.keys()],
      lanesOn: [],
      leaving: new Set<bigint>(),
    }
    const t4s = memberCcvSpill({
      ...t4,
      classified: classifyMemberCcvUpdates(t4).updates,
      spillable: new Set(t4entries.keys()),
    })
    assert.equal(t4s?.kind, 'T4')
    assert.equal(t4s.spill.length, 1)
    // 8 sets, nothing moving: nothing to spill
    const eight = {
      ...t4,
      sets: t4sets.slice(0, 8),
      entries: new Map([...t4entries].filter(([, s]) => s < 8)),
    }
    const e8 = {
      ...eight,
      records: new Map([...eight.entries].map(([c, set]) => [c, t4sets[set]!])),
      updates: [...eight.entries.keys()],
    }
    assert.equal(
      memberCcvSpill({
        ...e8,
        classified: classifyMemberCcvUpdates(e8).updates,
        spillable: new Set(e8.entries.keys()),
      }),
      null,
    )
  })

  it('by default the plan spills P onto its lane copy and the stalled classes finish before T, no drop', async () => {
    const s = re1()
    const r = await op.generate(chainOf(s.accounts, '2i-b3a'), params())
    assert.deepEqual(r.spilled, [{ tokenAddress: MINT.toBase58(), remoteChainSelector: 1n }])
    assert.ok(!r.findings.some((f) => f.check === 'CCVS_FAIL_AT_ACTIVATION'))
    // the spilled lane goes off with its lane copy synced first, in the same transaction
    const first = programIxNames(r)[0]!
    assert.ok(
      first.indexOf('syncGroupCcvs') >= 0 &&
        first.indexOf('syncGroupCcvs') < first.indexOf('syncMemberCcvs'),
    )
    const out = replay(r, s.chains, s.members, s.records, mOfRecord([]))
    assert.deepEqual(out.errors, [])
    assert.deepEqual(
      out.landed.flatMap((l) => l.dropped),
      [],
    )
    assert.ok(out.landed.some((l) => l.lanesOff.includes(1n)))
    const end = s.members.get(MINT.toBase58())!.section!
    // every blocking chain moved onto its record's schedule (its pending K(60+c) at T)
    for (const c of [11n, 12n, 13n, 14n, 15n, 16n]) {
      const at = end.chains.get(c)
      assert.ok(
        at !== undefined && end.sets[at]!.pending?.lists === listsOf([K(60 + Number(c))]),
        `chain ${c}`,
      )
    }
    assert.ok(end.sets.length <= MAX_MINT_CCV_SETS)
  })

  it('spillToLaneCopies: false: nothing spilled; the blocked chains are reported CCVS_FAIL_AT_ACTIVATION with t', async () => {
    const s = re1()
    const r = await op.generate(
      chainOf(s.accounts, '2i-b3a'),
      params(undefined, { spillToLaneCopies: false }),
    )
    assert.deepEqual(r.spilled, [])
    const f = r.findings.filter((x) => x.check === 'CCVS_FAIL_AT_ACTIVATION')
    assert.deepEqual(
      f.map((x) => x.remoteChainSelector),
      [11n, 12n, 13n, 14n, 15n, 16n],
    )
    assert.ok(f.every((x) => x.reason.includes(String(T))))
    assert.ok(!programIxNames(r).flat().includes('syncGroupCcvs'))
    // through the model: the classes stay (R3 keeps), nothing dropped, nothing refused
    const out = replay(r, s.chains, s.members, s.records, mOfRecord([]))
    assert.deepEqual(out.errors, [])
    assert.deepEqual(
      out.landed.flatMap((l) => l.dropped),
      [],
    )
  })
})

// ─── S-10: heap and CU ────────────────────────────────────────────────────────────────────────

describe('2i-e S-10: heap and CU at 9 sets', () => {
  it('stage 1 at 9 maximal sets × 256 entries is 19,995 B; stage 2 counts 16 B per drop', () => {
    // 42 fixed + 9 maximal sets (copy_len 1,065) + 9 B × 256 entries = 11,931
    const shape = { lanes: 0, bodyLength: 11_931, entries: 256, sets: 9 }
    assert.equal(memberSectionHeap(shape)[0]!.need, 19_995)
    const [, plain] = memberSectionHeap(shape)
    const [, drops] = memberSectionHeap({ ...shape, dropped: 3 })
    assert.equal(drops!.need - plain!.need, 48)
  })

  it('a later slice landing at 9 sets, or opening the ninth, carries the slow-path premium', () => {
    // two slices (two slice keys) whose chains add nothing: the extra is the compares alone,
    // plus the premium at 9 sets
    const work = [1n, 2n, 3n, 4n].map((chain, i) => ({
      record: true,
      chain,
      sliceKey: i < 2 ? 'a' : 'b',
    }))
    const grows = { of: () => ({ entry: false }), storedSets: [] }
    const at = (sets: number) =>
      memberSlices(work, { bodyLength: 3_000, entries: 40, sets }, 48, grows)[1]!.computeExtra
    assert.equal(at(9), 1_500 * memberMergeCompares(9, 9, 2) + MEMBER_CCV_CU_SLOW_PATH)
    assert.equal(at(7), 1_500 * memberMergeCompares(7, 7, 2))
    // a slice that opens the ninth set (8 stored, a new set) carries it too
    const opening = memberSlices(work, { bodyLength: 3_000, entries: 40, sets: 8 }, 48, {
      of: (w: (typeof work)[number]) => ({
        entry: false,
        set: { key: `n${w.chain}`, bytes: 200 },
      }),
      storedSets: [],
    })
    assert.equal(opening[1]!.shape.sets, 9)
    assert.ok((opening[1]!.computeExtra ?? 0) >= MEMBER_CCV_CU_SLOW_PATH)
  })

  it('a slice never mixes two classes (slice keys)', () => {
    const work = [
      { record: true, chain: 1n, sliceKey: 'class:1:x' },
      { record: true, chain: 2n, sliceKey: 'class:1:x' },
      { record: true, chain: 3n },
      { record: true, chain: 4n, sliceKey: 'class:2:y' },
    ]
    const slices = memberSlices(work, { bodyLength: 100, entries: 4, sets: 3 }, 48)
    assert.deepEqual(
      slices.map((x) => x.part.map((w) => w.chain)),
      [[1n, 2n, 3n], [4n]],
    )
  })
})
