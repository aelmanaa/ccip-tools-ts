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
import {
  HOLDER,
  POOL_OWNER,
  base,
  chainOf,
  key,
  nameOf,
  policyData,
} from './__tests__/b1-fixtures.ts'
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
  modelInstructionHeap,
  modelSectionLen,
  modelSyncMember,
} from './__tests__/merge-2ie.ts'
import {
  decodePoolGroupChainConfigV2,
  decodePoolGroupIdlAccount,
  poolGroupPdas,
} from './accounts.ts'
import { decodePoolGroupEvents } from './events.ts'
import { GROUP, MINT, NOW, PROGRAM, bn } from './fixtures.test.helpers.ts'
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
  memberCcvHeapFits,
  memberCcvOutcomes,
  memberCcvPolicyHeap,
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
  pending?: { outbound: PublicKey[]; inbound?: PublicKey[]; activatesAt: bigint } | null,
  inbound: PublicKey[] = [],
) =>
  fold(
    {
      now: listsOf(ccvs, inbound),
      pending: pending
        ? { lists: listsOf(pending.outbound, pending.inbound), at: pending.activatesAt }
        : null,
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
 * A lane whose own lane copy is synced in the same transaction is current from then on. A refusal
 * reverts its whole transaction (every member and lane as before it) and stops the replay.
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
  const snapshot = () =>
    new Map([...members].map(([m, x]) => [m, { section: x.section, lanes: new Map(x.lanes) }]))
  for (const tx of result.transactions) {
    const before = snapshot()
    const landedBefore = landed.length
    for (const ix of tx.instructions.filter((i) => i.programId.equals(PROGRAM))) {
      if (errors.length) break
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
      // the records in instruction order (a chain passed twice reaches the model twice)
      const passed: [bigint, MSched][] = ix.keys.flatMap((k) => {
        const c = recordOf.get(k.pubkey.toBase58())
        return c === undefined ? [] : [[c, records.get(c)!]]
      })
      const requests = field(p, 'members')
      assert.ok(Array.isArray(requests))
      // fix round 3 (fork F-1): the program's heap checks, members in order on one heap; recheck 4
      // R4-1: the params hold every member's request and evicted chains
      const heap = modelInstructionHeap(
        passed.map(([, r]) => r),
        undefined,
        0,
        requests.map((req: unknown) => {
          const evict = field(req, 'evictChains')
          return { evict: Array.isArray(evict) ? evict.length : 0 }
        }),
      )
      if ('error' in heap) {
        errors.push(`instruction: ${heap.error}`)
        break
      }
      const states = ix.keys.flatMap((k, at) => {
        const mint = stateOf.get(k.pubkey.toBase58())
        return mint ? [{ mint, at }] : []
      })
      assert.equal(states.length, requests.length)
      states.forEach(({ mint, at }, i) => {
        if (errors.length) return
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
          heap,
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
    if (errors.length) {
      for (const [m, x] of before) members.set(m, x)
      landed.length = landedBefore
      break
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
    ? {
        sets: sets.map((s) => fold(mOfStored(s), NOW)),
        chains: new Map(entries),
        // recheck r1-n3: the stored bytes, before folding
        storedLen: modelSectionLen({ sets: sets.map(mOfStored), chains: new Map(entries) }),
      }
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
    // no first-section warning (the unsigned-plan note of round 4 may be there)
    assert.ok(!r.warnings.some((w) => /first member sync/.test(w)), JSON.stringify(r.warnings))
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
      // the whole member (T4 is not judged on a filtered plan: review 48 m-2)
      const r = await op.generate(chainOf(s.accounts, '2i-b3a'), params())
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

// ─── review 48 fix round 1 ────────────────────────────────────────────────────────────────────

describe('review 48 fix round 1', () => {
  it('M-1 (REV-1): after a default move at 8 sets, an N lane on the old default schedule goes with its lane copy; no MintCcvMapFull', async () => {
    // stored set 0 = the old default K9, sets 1-7 = K1…K7 (chains 1-7); the default moved to none;
    // chain 8's own record is K9 (not inheriting), its lane flagged, no entry
    const chains = Array.from({ length: 8 }, (_, i) => BigInt(i + 1))
    const sets = [ccvSet([K(9)]), ...Array.from({ length: 7 }, (_, i) => ccvSet([K(i + 1)]))]
    const entries: [bigint, number][] = chains.slice(0, 7).map((c) => [c, Number(c)])
    const ccvs = (c: bigint) => (c === 8n ? [K(9)] : [K(Number(c))])
    const accounts = crank({
      chains,
      ccvs,
      lanes: () => ({ flagged: true }),
      sections: [section(sectionBody({ sets, chains: entries }))],
    })
    const r = await op.generate(chainOf(accounts, '2i-b3a'), params())
    const names = programIxNames(r).flat()
    assert.ok(
      names.indexOf('syncGroupCcvs') >= 0 &&
        names.indexOf('syncGroupCcvs') < names.lastIndexOf('syncMemberCcvs'),
      JSON.stringify(names),
    )
    const records = new Map(chains.map((c) => [c, mOfRecord(ccvs(c))]))
    const members = new Map([[MINT.toBase58(), memberOf(sets, entries, () => true, chains)]])
    const out = replay(r, chains, members, records, mOfRecord([]))
    assert.deepEqual(out.errors, [])
    // the program holds neither the old default nor a set the crank empties
    const sch = (o: string[]) => ({ outbound: o, inbound: [], upcoming: null })
    const c = classifyMemberCcvUpdates({
      sets: [sch(['old']), sch(['A']), sch(['B'])],
      entries: new Map<bigint, number>([
        [1n, 1],
        [2n, 2],
      ]),
      defaultNow: sch([]),
      records: new Map([
        [1n, sch(['A'])],
        [2n, sch(['X'])], // B's only entry is stale and moves: B is not kept
        [3n, sch(['old'])],
      ]),
      updates: [1n, 2n],
      lanesOn: [3n],
      leaving: new Set(),
    })
    assert.ok(!c.holding.has(JSON.stringify(sch(['old']))))
    assert.ok(c.holding.has(JSON.stringify(sch(['A']))))
    assert.ok(!c.kept.has(JSON.stringify(sch(['B']))))
  })

  it('M-1: an update onto the old default schedule is not a free move', () => {
    const sch = (o: string[]) => ({ outbound: o, inbound: [], upcoming: null })
    const c = classifyMemberCcvUpdates({
      sets: [sch(['old']), sch(['A'])],
      entries: new Map<bigint, number>([[1n, 1]]),
      defaultNow: sch([]),
      records: new Map([[1n, sch(['old'])]]),
      updates: [1n],
      lanesOn: [],
      leaving: new Set(),
    })
    assert.equal(c.updates[0]?.step, 'stale')
  })

  it('m-2 (REV-4): a notice that converges onto an existing set is not T4: no spill, no warning', async () => {
    const chains = Array.from({ length: 8 }, (_, i) => BigInt(i + 1))
    const sets = [ccvSet([]), ...Array.from({ length: 7 }, (_, i) => ccvSet([K(i + 1)]))]
    const entries: [bigint, number][] = chains.map((c) => [c, c <= 2n ? 1 : Number(c) - 1])
    const ccvs = (c: bigint) => (c <= 2n ? [K(1)] : [K(Number(c) - 1)])
    const pending = (c: bigint) => (c === 1n ? { outbound: [K(2)], activatesAt: T } : null)
    const accounts = crank({
      chains,
      ccvs,
      pending,
      lanes: () => ({ flagged: true }),
      sections: [section(sectionBody({ sets, chains: entries }))],
    })
    const r = await op.generate(chainOf(accounts, '2i-b3a'), params())
    assert.deepEqual(r.spilled, [])
    assert.ok(!r.findings.some((f) => /9 distinct CCV schedules/.test(f.reason)))
    assert.ok(!programIxNames(r).flat().includes('syncGroupCcvs'))
  })

  it('m-2, recheck r1-n1: a filtered plan spills no filtered chain but still warns T4', async () => {
    const s = full9({ heal: false })
    const r = await op.generate(
      chainOf(s.accounts, '2i-b3a'),
      params(undefined, { remoteChainSelectors: [1n] }),
    )
    assert.deepEqual(r.spilled, [])
    const t4 = r.findings.filter((f) => /9 distinct CCV schedules/.test(f.reason))
    assert.equal(t4.length, 1)
    assert.match(t4[0]!.reason, /run the member sync unfiltered/)
    assert.ok(!programIxNames(r).flat().includes('syncGroupCcvs'))
  })

  it("m-3: T4 with nothing spillable is reported; a stale entry's admitted target counts as live for R-e1", () => {
    const sch = (o: string, up?: string) => ({
      outbound: [o],
      inbound: [],
      upcoming: up ? { outbound: [up], inbound: [], activatesAt: T } : null,
    })
    const def = { outbound: [], inbound: [], upcoming: null }
    const sets = [def, ...[1, 2, 3, 4, 5, 6, 7, 8].map((i) => sch(`S${i}`))]
    const entries = new Map<bigint, number>([1, 2, 3, 4, 5, 6, 7, 8].map((i) => [BigInt(i), i]))
    const t4 = {
      sets,
      entries,
      defaultNow: def,
      records: new Map([...entries].map(([c, set]) => [c, sets[set]!])),
      updates: [...entries.keys()],
      lanesOn: [],
      leaving: new Set<bigint>(),
    }
    const none = memberCcvSpill({
      ...t4,
      classified: classifyMemberCcvUpdates(t4).updates,
      spillable: new Set(),
    })
    assert.equal(none?.kind, 'T4')
    assert.deepEqual(none.spill, [])
    // R-e1: 8 stored (default + 7), a stale entry moves to a new set (R1 prime is off: the class
    // has a notice; fewer than 8 stored is false, so it would wait: make the ninth open instead)
    const s9 = [def, ...[1, 2, 3, 4, 5, 6, 7, 8].map((i) => sch(`R${i}`))]
    const e9 = new Map<bigint, number>([
      [1n, 1],
      [2n, 2],
      [3n, 3],
      [4n, 4],
      [5n, 5],
      [6n, 6],
      [7n, 7],
      [9n, 8],
      [10n, 8],
    ])
    const rec9 = new Map([
      [1n, sch('R1', 'R1x')], // a class: working, target absent
      [2n, sch('R2')],
      [3n, sch('R3')],
      [4n, sch('R4')],
      [5n, sch('R5')],
      [6n, sch('R6')],
      [7n, sch('R7')],
      [9n, sch('NEW')], // stale, the ninth is open: admitted onto NEW
      [10n, sch('NEW')],
    ])
    const in9 = {
      sets: s9,
      entries: e9,
      defaultNow: def,
      records: rec9,
      updates: [...e9.keys()],
      lanesOn: [],
      leaving: new Set<bigint>(),
    }
    const k9 = classifyMemberCcvUpdates(in9).updates
    assert.equal(k9.find((u) => u.chain === 9n)?.step, 'stale')
    const r = memberCcvSpill({ ...in9, classified: k9, spillable: new Set(e9.keys()) })
    // live: default, R1 (class), R2…R7, NEW (the stale move's target) = 9: R-e1
    assert.equal(r?.kind, 'R-e1')
    assert.deepEqual(r.blocking, [1n])
  })

  it('m-4: the plan names the earliest pending activation it reads (the default included)', async () => {
    const s = r32({ delay0: false })
    const r = await op.generate(chainOf(s.accounts, '2i-b3a'), params())
    assert.ok(
      r.warnings.some((w) => w.includes(`before ${T}`)),
      JSON.stringify(r.warnings),
    )
    const d0 = r32({ delay0: true })
    const r0 = await op.generate(chainOf(d0.accounts, '2i-b3a'), params())
    assert.ok(!r0.warnings.some((w) => /earliest pending activation/.test(w)))
  })

  it('m-5: the model refuses a shrink with the owner read only (6003), takes a non-serving lane off, refuses a record passed twice', () => {
    const a = mOfRecord([K(1)])
    const b = mOfRecord([K(2)])
    const old: MSection = {
      sets: [mOfRecord([]), a, b],
      chains: new Map([
        [1n, 1],
        [2n, 2],
      ]),
    }
    const lanes = (): MLanes =>
      new Map([
        [1n, { flagged: true, current: true }],
        [2n, { flagged: true, current: false, serves: false }],
      ])
    // chain 1's record moves it onto the default: the section shrinks, no drop
    const shrink = modelSyncMember(old, mOfRecord([]), [[1n, mOfRecord([])]], lanes(), {
      lanes: [],
      evict: [],
      ownerWritable: false,
    })
    assert.deepEqual(shrink, { error: 'InvalidInputs' })
    // a lane of another source passed: evicted and taken off, no record needed
    const l = lanes()
    const moved = modelSyncMember(old, mOfRecord([]), [], l, {
      lanes: [{ chain: 2n, off: false }],
      evict: [],
      ownerWritable: true,
    })
    assert.ok(!('error' in moved))
    assert.deepEqual(moved.lanesOff, [2n])
    assert.equal(l.get(2n)?.flagged, false)
    assert.equal(moved.section.chains.has(2n), false)
    // a refused sync leaves the lanes as they were
    const l2 = lanes()
    const twice = modelSyncMember(
      old,
      mOfRecord([]),
      [
        [1n, a],
        [1n, a],
      ],
      l2,
      { lanes: [{ chain: 2n, off: false }], evict: [], ownerWritable: true },
    )
    assert.deepEqual(twice, { error: 'InvalidInputs' })
    assert.equal(l2.get(2n)?.flagged, true)
  })

  it('m-6: after a default move, later slices of a 9-set, 256-entry member carry several records', () => {
    // 42 fixed + 9 maximal sets (1,065 B) + 9 B × 256 entries
    const shape = { bodyLength: 11_931, entries: 256, sets: 9, defaultMoves: true }
    const work = Array.from({ length: 24 }, (_, i) => ({ record: true, chain: BigInt(i + 1) }))
    const slices = memberSlices(work, shape, 48)
    assert.equal(slices[0]!.shape.defaultMoves, true)
    assert.ok(slices.slice(1).every((x) => !x.shape.defaultMoves))
    assert.ok(slices.length < work.length, `${slices.length} slices for ${work.length} records`)
    assert.ok(slices.slice(1).some((x) => x.part.length > 1))
  })

  it('n-3: an event cut inside the entries_dropped length is not taken for a pre-2i-e one', () => {
    const tag = createHash('sha256').update('event:MintCcvsSynced').digest().subarray(0, 8)
    const u64s = (xs: bigint[]) => {
      const b = Buffer.alloc(4 + 8 * xs.length)
      b.writeUInt32LE(xs.length, 0)
      xs.forEach((x, i) => b.writeBigUInt64LE(x, 4 + 8 * i))
      return b
    }
    const counts = Buffer.alloc(3)
    counts.writeUInt8(2, 0)
    counts.writeUInt16LE(1, 1)
    const whole = Buffer.concat([
      tag,
      GROUP.toBuffer(),
      MINT.toBuffer(),
      Buffer.from([0]),
      u64s([]),
      counts,
      u64s([]),
      u64s([]),
      u64s([]),
      u64s([]),
    ])
    // two bytes of the length prefix: the strict decode fails, and 4 zero bytes would read an empty
    // list with 2 bytes to spare; the pre-2i-e layout ends exactly where the prefix starts
    const cut = whole.subarray(0, whole.length - 2)
    const events = decodePoolGroupEvents(
      {
        logs: parseSolanaLogs([
          `Program ${PROGRAM.toBase58()} invoke [1]`,
          `Program data: ${cut.toString('base64')}`,
          `Program ${PROGRAM.toBase58()} success`,
        ]).map((l) => ({ ...l, transactionHash: '', blockNumber: 0, blockTimestamp: 0 })),
      },
      PROGRAM,
    )
    assert.equal(events.length, 0)
  })

  it('n-4: a stale entry moving onto a held set is no re-add follow-up', async () => {
    // chain 1 on K1 (alone) moves at once to K2, which chain 2 holds: a free move
    const chains = [1n, 2n]
    const sets = [ccvSet([]), ccvSet([K(1)]), ccvSet([K(2)])]
    const entries: [bigint, number][] = [
      [1n, 1],
      [2n, 2],
    ]
    const r = await op.generate(
      chainOf(
        crank({
          chains,
          ccvs: () => [K(2)],
          lanes: () => ({ flagged: true }),
          sections: [section(sectionBody({ sets, chains: entries }))],
        }),
        '2i-b3a',
      ),
      params(),
    )
    assert.ok(!r.followUps?.some((x) => x.operation === 'syncPoolGroupMemberCCVs'))
  })

  it('n-5: the 6211 text names a pre-2i-e program', () => {
    assert.match(POOL_GROUP_PROGRAM_ERROR_RECOVERY.MintCcvMapFull ?? '', /older than 2i-e/)
  })
})

// ─── review 48 recheck 1 (fix round 2) ────────────────────────────────────────────────────────

describe('review 48 fix round 2', () => {
  it('r1-m1 (REV-5): a heal-later entry empties its set; an N lane on that schedule goes with its lane copy, replay lands', async () => {
    // 9 stored sets: the default, S1 = {K1, K30 pending}, K2…K7, K8' = {K8, K30 pending}; chain 1 on
    // S1 with record {K8, K30 pending}: stale, heals at T, target K8' held (free); chain 9 flagged
    // with no entry, its record equal to S1
    const chains = Array.from({ length: 9 }, (_, i) => BigInt(i + 1))
    const S1 = withPending(ccvSet([K(1)]), [K(30)], T)
    const K8p = withPending(ccvSet([K(8)]), [K(30)], T)
    const sets = [ccvSet([]), S1, ...Array.from({ length: 6 }, (_, i) => ccvSet([K(i + 2)])), K8p]
    const entries: [bigint, number][] = [
      [1n, 1],
      ...Array.from({ length: 7 }, (_, i): [bigint, number] => [BigInt(i + 2), i + 2]),
    ]
    const ccvs = (c: bigint) => (c === 1n || c === 8n ? [K(8)] : c === 9n ? [K(1)] : [K(Number(c))])
    const pending = (c: bigint) =>
      c === 1n || c === 8n || c === 9n ? { outbound: [K(30)], activatesAt: T } : null
    const accounts = crank({
      chains,
      ccvs,
      pending,
      lanes: () => ({ flagged: true }),
      sections: [section(sectionBody({ sets, chains: entries }))],
    })
    const r = await op.generate(
      chainOf(accounts, '2i-b3a'),
      params(undefined, { spillToLaneCopies: false }),
    )
    const names = programIxNames(r).flat()
    assert.ok(
      names.indexOf('syncGroupCcvs') >= 0 &&
        names.indexOf('syncGroupCcvs') < names.lastIndexOf('syncMemberCcvs'),
      JSON.stringify(names),
    )
    const records = new Map(chains.map((c) => [c, mOfRecord(ccvs(c), pending(c))]))
    const members = new Map([[MINT.toBase58(), memberOf(sets, entries, () => true, chains)]])
    const out = replay(r, chains, members, records, mOfRecord([]))
    assert.deepEqual(out.errors, [])
  })

  it('r1-m1: a lane passed onto the copy keeps no set; a heal-later set is not kept after the crank', () => {
    const sch = (o: string, up?: string) => ({
      outbound: [o],
      inbound: [],
      upcoming: up ? { outbound: [up], inbound: [], activatesAt: T } : null,
    })
    const def = { outbound: [], inbound: [], upcoming: null }
    const c = classifyMemberCcvUpdates({
      sets: [def, sch('A'), sch('H', 'X'), sch('R')],
      entries: new Map<bigint, number>([
        [1n, 1],
        [2n, 2],
        [3n, 3],
      ]),
      defaultNow: def,
      records: new Map([
        [1n, sch('A')],
        [2n, sch('X')], // stale, heals at T: held now, not kept after the crank
        [3n, sch('Z')], // a re-flagged lane with an entry (newcomer): its old set is not reserved
      ]),
      updates: [1n, 2n],
      lanesOn: [3n],
      leaving: new Set(),
    })
    // the planner's schedule key (bigints as strings)
    const k = (o: string, up?: string) =>
      JSON.stringify(sch(o, up), (_, v: unknown) => (typeof v === 'bigint' ? v.toString() : v))
    assert.ok(c.holding.has(k('A')) && c.kept.has(k('A')))
    assert.ok(c.holding.has(k('H', 'X')) && !c.kept.has(k('H', 'X')))
    assert.ok(!c.holding.has(k('R')) && !c.kept.has(k('R')))
  })

  it('r1-n3: the model checks the shrink rule against the stored bytes (a pending set activated before the plan)', () => {
    // chain 1's set held K2 pending from NOW - 1: folded at NOW it is shorter than stored
    const stored = withPending(ccvSet([K(1)]), [K(2)], NOW - 1n)
    const m = memberOf([ccvSet([]), stored], [[1n, 1]], () => true, [1n])
    assert.ok(m.section && m.section.storedLen! > modelSectionLen(m.section))
    // a refresh that changes nothing in force still re-encodes the set without its pending part
    const refreshed = modelSyncMember(
      m.section,
      mOfRecord([]),
      [[1n, mOfRecord([K(2)])]],
      m.lanes,
      {
        lanes: [],
        evict: [],
        ownerWritable: false,
      },
    )
    assert.deepEqual(refreshed, { error: 'InvalidInputs' })
    const writable = modelSyncMember(m.section, mOfRecord([]), [[1n, mOfRecord([K(2)])]], m.lanes, {
      lanes: [],
      evict: [],
      ownerWritable: true,
    })
    assert.ok(!('error' in writable))
  })
})

// ─── fix round 3 (fork F-1) ───────────────────────────────────────────────────────────────────

describe('fix round 3: the R3-2 shape at 256 entries lands slice by slice (fork F-1)', () => {
  it('8 maximal sets, 256 entries, every record gains a maximal pending set: no slice is refused MintCcvBatchTooLarge on the state it lands on', async () => {
    // the gate's shape: the default and 7 chain-specific sets of 8 + 8 keys; chain i on set
    // i % 7 + 1; every record keeps its set in force and gains a pending 8 + 8 set at T
    const chains = Array.from({ length: 256 }, (_, i) => BigInt(i + 1))
    const keys = (seed: number) => Array.from({ length: 8 }, (_, j) => key(10 + ((seed + j) % 240)))
    const out = (s: number) => keys(8 * s)
    const inb = (s: number) => keys(8 * s + 4)
    const setOf = (c: bigint) => Number(c % 7n) + 1
    const sets = [
      ccvSet([]),
      ...Array.from({ length: 7 }, (_, i) => ccvSet(out(i + 1), inb(i + 1))),
    ]
    const entries: [bigint, number][] = chains.map((c) => [c, setOf(c)])
    const pending = (c: bigint) => ({
      outbound: out(9 + setOf(c)),
      inbound: inb(9 + setOf(c)),
      activatesAt: T,
    })
    const accounts = crank({
      chains,
      ccvs: (c) => out(setOf(c)),
      inbound: (c) => inb(setOf(c)),
      pending,
      lanes: () => ({ flagged: true }),
      sections: [section(sectionBody({ sets, chains: entries }))],
    })
    const r = await op.generate(chainOf(accounts, '2i-b3a'), params())
    const slices = syncIxs(r).map((ix) => Number(field(paramsOf(ix), 'recordCount')))
    console.log(
      `R3-2 shape: ${r.transactions.length} txs, ${slices.length} slices: ${slices.join(',')}`,
    )
    assert.equal(
      slices.reduce((a, b) => a + b, 0),
      256,
    )
    const records = new Map(
      chains.map((c) => [c, mOfRecord(out(setOf(c)), pending(c), inb(setOf(c)))]),
    )
    const members = new Map([[MINT.toBase58(), memberOf(sets, entries, () => true, chains)]])
    const replayed = replay(r, chains, members, records, mOfRecord([]))
    assert.deepEqual(replayed.errors, [])
    const end = members.get(MINT.toBase58())!.section!
    assert.equal(end.chains.size, 256)
    assert.ok(end.sets.length <= MAX_MINT_CCV_SETS)
  })
})

// ─── fix round 4 (review 48 recheck 3) ────────────────────────────────────────────────────────

describe('fix round 4: the heap of multi-member and named-source instructions (recheck 3)', () => {
  /** A maximal schedule (8 + 8 keys in force, 8 + 8 pending), distinct per `tag`. */
  const maxSched = (tag: string): MSched => {
    const keys = (k: string) => Array.from({ length: 8 }, (_, j) => `${tag}${k}${j}`).join(',')
    return {
      now: `${keys('o')}|${keys('i')}`,
      pending: { lists: `${keys('p')}|${keys('q')}`, at: T },
    }
  }
  /** A member with `sets` maximal sets (set 0 the default) and `entries` chains over the others. */
  const memberSection = (entries: number, sets: number, tag: string): MSection => ({
    sets: Array.from({ length: sets }, (_, i) => maxSched(`${tag}${i}`)),
    chains: new Map(
      Array.from({ length: entries }, (_, i): [bigint, number] => [
        BigInt(i + 1),
        1 + (i % (sets - 1)),
      ]),
    ),
  })
  const shapeOf = (m: MSection) => ({
    lanes: 0,
    bodyLength: modelSectionLen(m),
    entries: m.chains.size,
    sets: m.sets.length,
  })
  /**
   * The program's heap through the writer model: two members refreshed by `records` of their own
   * chains in one instruction (a records-only refresh: nothing changes).
   */
  const twoMembers = (entries: number, sets: number, records: number, sourceHeap = 0) => {
    // the same schedules on both members (one source), each its own section
    const a = memberSection(entries, sets, 's')
    const b = memberSection(entries, sets, 's')
    const passed: [bigint, MSched][] = Array.from({ length: records }, (_, i) => {
      const c = BigInt(i + 1)
      return [c, a.sets[a.chains.get(c) ?? 0]!]
    })
    const heap = modelInstructionHeap(
      passed.map(([, r]) => r),
      undefined,
      sourceHeap,
      [{ evict: 0 }, { evict: 0 }],
    )
    if ('error' in heap) return heap.error
    for (const m of [a, b]) {
      const out = modelSyncMember(m, a.sets[0]!, passed, new Map(), {
        lanes: [],
        evict: [],
        ownerWritable: true,
        heap,
      })
      if ('error' in out) return out.error
    }
    lastSpare = heap.minSpare
    return 'ok'
  }
  /** The least room the last landing `twoMembers` left at any check. */
  let lastSpare = Number.POSITIVE_INFINITY

  it('H-1: two members of 136 entries on 5 maximal sets with 2 maximal records are not batched (the program refuses member 2)', () => {
    assert.equal(twoMembers(136, 5, 2), 'MintCcvBatchTooLarge')
    const m = shapeOf(memberSection(136, 5, 's'))
    // admitted with a few bytes to spare before round 4 (no tail between members)
    assert.equal(memberCcvHeapFits(2, [m, m], 256), false)
    assert.equal(memberCcvHeapFits(2, [m], 256), true)
  })

  it('H-1: no two-member shape at 256 chains is admitted that the program would refuse (sweep)', () => {
    let admitted = 0
    let checked = 0
    let least = { spare: Number.POSITIVE_INFINITY, shape: '' }
    for (let entries = 0; entries <= 256; entries += 8)
      for (let sets = 1; sets <= 9; sets++) {
        if (sets === 1 && entries > 0) continue
        for (let records = 0; records <= 6; records++) {
          checked++
          const m = shapeOf(memberSection(entries, sets, 's'))
          if (!memberCcvHeapFits(Math.min(records, Math.max(entries, records)), [m, m], 256))
            continue
          admitted++
          const shape = `${entries} entries, ${sets} sets, ${records} records`
          assert.equal(twoMembers(entries, sets, Math.min(records, entries)), 'ok', shape)
          if (lastSpare < least.spare) least = { spare: lastSpare, shape }
        }
      }
    console.log(
      `H-1 sweep: ${admitted} of ${checked} two-member shapes admitted, all landing; least room at a check ${least.spare} B (${least.shape})`,
    )
    assert.ok(admitted > 0)
    // recheck 4 R4-3: every admitted shape keeps at least the per-member margin
    assert.ok(least.spare >= 128, `${least.spare} B`)
  })

  it('H-2: a named source charges its Policy decode; the R3-2 shape on a 256-chain policy with a maximal default', () => {
    const k = (n: number) => Array.from({ length: 8 }, (_, j) => key(20 + n * 8 + j))
    const policy = decodePoolGroupIdlAccount(
      'policy',
      policyData(['security'], 0, 3, (v) => {
        Object.assign(v, {
          chainSelectors: Array.from({ length: 256 }, (_, i) => bn(BigInt(i + 1))),
        })
        const security = (v.defaultPolicy as { security: Record<string, unknown> }).security
        Object.assign(security, {
          current: { outbound: k(0), inbound: k(1), epoch: bn(1n) },
          pending: { outbound: k(2), inbound: k(3), epoch: bn(2n), activatesAt: bn(T) },
        })
      }),
      'policy 3',
    )
    const sourceHeap = memberCcvPolicyHeap(policy)
    // 8 B a chain, the sections' bytes, the default's 32 keys copied
    assert.ok(sourceHeap >= 8 * 256 + 32 * 32, `${sourceHeap}`)
    // R3-2 at 8 maximal sets × 256 entries: 4 maximal records for the group's records, fewer for
    // the policy, and the model lands what the SDK admits and refuses one more
    const m = shapeOf(memberSection(256, 8, 's'))
    assert.equal(memberCcvHeapFits(4, [m], 256), true)
    const fit = [0, 1, 2, 3, 4].filter((r) => memberCcvHeapFits(r, [m], 256, sourceHeap))
    const most = Math.max(...fit)
    assert.ok(most < 4, `${most} records with the Policy decode`)
    const one = (records: number) => {
      const sec = memberSection(256, 8, 's')
      const passed: [bigint, MSched][] = Array.from({ length: records }, (_, i) => [
        BigInt(i + 1),
        sec.sets[sec.chains.get(BigInt(i + 1))!]!,
      ])
      const heap = modelInstructionHeap(
        passed.map(([, r]) => r),
        undefined,
        sourceHeap,
      )
      if ('error' in heap) return heap.error
      const out = modelSyncMember(sec, sec.sets[0]!, passed, new Map(), {
        lanes: [],
        evict: [],
        ownerWritable: true,
        heap,
      })
      return 'error' in out ? out.error : 'ok'
    }
    assert.equal(one(most), 'ok')
    assert.equal(one(4), 'MintCcvBatchTooLarge')
  })

  it('H-4: a plan of several transactions says how to resume an unsigned run', async () => {
    const s = r32({ delay0: true })
    const r = await op.generate(chainOf(s.accounts, '2i-b3a'), params())
    if (r.transactions.length > 1)
      assert.ok(r.warnings.some((w) => /generate the rest again/.test(w)))
  })
})

// ─── fork run F-1/F-2 follow-up (gate2i-scale run alone) ─────────────────────────────────────

describe('fork follow-up: a member sync with no first sync behind it', () => {
  it('passes every lane with its record (N) and cannot drop: a read-only owner plan lands (no 6217)', async () => {
    // A's lanes unflagged and no section, as the fork setup leaves A before item 43's first sync
    const chains = Array.from({ length: 8 }, (_, i) => BigInt(i + 1))
    const ccvs = (c: bigint) => [K(Number(c))]
    const accounts = crank({ chains, ccvs, lanes: () => ({ flagged: false }) })
    const r = await op.generate(
      chainOf(accounts, '2i-b3a'),
      params(undefined, { remoteChainSelectors: [1n], spillToLaneCopies: false }),
    )
    const [ix] = syncIxs(r)
    // the lane goes with its record: a first sync, not a records-only refresh
    assert.equal(Number(field(paramsOf(ix!), 'members', '0', 'laneCount')), 1)
    const records = new Map(chains.map((c) => [c, mOfRecord(ccvs(c))]))
    const members = new Map([[MINT.toBase58(), memberOf(null, [], () => false, chains)]])
    // the same plan with the owner's wallet read only: no entry exists, so nothing can drop
    const readOnly = {
      transactions: r.transactions.map((t) => ({
        instructions: t.instructions.map((i) => ({
          programId: i.programId,
          data: i.data,
          keys: i.keys.map((k) => (k.pubkey.equals(POOL_OWNER) ? { ...k, isWritable: false } : k)),
        })),
      })),
    }
    const out = replay(readOnly, chains, members, records, mOfRecord([]))
    assert.deepEqual(out.errors, [])
    assert.deepEqual(
      out.landed.flatMap((l) => l.dropped),
      [],
    )
  })
})
