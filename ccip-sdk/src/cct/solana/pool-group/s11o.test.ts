/**
 * SDK S11 round 4: fixes for the round-3 review (`42-review-sdk-round3.md`, R3-1..R3-7 and the
 * nits). Expected values come from the program at `chainlink-ccip-solana-2h@8047eab`.
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import '../../../all-chains.ts'
import { type ModelSection, type ModelSet, modelCost, modelMerge } from './__tests__/merge-cost.ts'
import { memberSlices } from './operations/member-ccvs.ts'

// the program's sizes (`base-token-pool/src/mint_ccv.rs`): `copy_len` of a CcvCopy (`:382-391`)
// and `SectionRef::encoded_len` (`:273-281`), what `merge_heap` reads as `old_len`
const copyLen = (o: number, i: number, pending?: [number, number]) =>
  4 + 32 * o + 4 + 32 * i + 8 + 1 + (pending ? 4 + 32 * pending[0] + 4 + 32 * pending[1] + 16 : 0)
const encodedLen = (sets: readonly number[], entries: number) =>
  1 + 32 + 4 + sets.reduce((a, b) => a + b, 0) + 1 + 4 + 9 * entries

describe('S11 round 4 (review R3)', () => {
  it('review R3-2: at the 8-set cap a timelocked SECURITY change swaps every set for a larger one; later slices are sized on it', () => {
    // stored: the default and 7 chain-specific sets of 1 + 1 keys, 14 entries (2 per set)
    const small = copyLen(1, 1)
    // every record (and the default) gains a pending 8 + 8 set
    const large = copyLen(1, 1, [8, 8])
    const setOf = (c: bigint) => ((Number(c) - 1) % 7) + 1
    const chains = Array.from({ length: 14 }, (_, i) => BigInt(i + 1))
    const stored = { bodyLength: encodedLen(Array(8).fill(small), 14), entries: 14, sets: 8 }
    const work = chains.map((chain) => ({ record: true, lane: { off: false }, chain }))
    const slices = memberSlices(work, stored, 14, {
      // a refresh: no new entry, the record's new schedule
      of: (w) => ({ entry: false, set: { key: `new${setOf(w.chain)}`, bytes: large } }),
      storedSets: ['default', ...Array.from({ length: 7 }, (_, i) => `old${i + 1}`)],
      default: {
        set: { key: 'newDefault', bytes: large },
        replaces: { key: 'default', bytes: small },
      },
      // every stored entry's record moves it (any member's record of the call may pass it)
      refreshed: Array.from({ length: 7 }, (_, i) => ({ key: `new${i + 1}`, bytes: large })),
    })
    assert.ok(slices.length >= 2, `${slices.length} slices`)
    // `merge_section` after slice 0: set 0 the new default; an entry whose record was passed is
    // placed on the record's set, any other keeps its folded old set; sets no entry uses are
    // dropped (8 at most). Worst case: every entry refreshed (other members' records), all 8 large
    const everyRefreshed = encodedLen(Array(8).fill(large), 14)
    // only slice 0's own chains refreshed: their sets large, the others' old sets kept
    const own = new Set(slices[0]!.part.map((w) => setOf(w.chain)))
    const ownRefreshed = encodedLen(
      [large, ...Array.from({ length: 7 }, (_, i) => (own.has(i + 1) ? large : small))],
      14,
    )
    for (const later of slices.slice(1)) {
      assert.ok(
        later.shape.bodyLength >= everyRefreshed,
        `${later.shape.bodyLength} < ${everyRefreshed}`,
      )
      assert.ok(later.shape.bodyLength >= ownRefreshed)
      assert.equal(later.shape.sets, 8)
    }
  })

  // review R3-1: a first sync whose default-schedule chains sort last (5 default chains and 7
  // chain-specific schedules of 13 chains: the crank orders by how many chains share a schedule)
  const firstSync = (def: ModelSet) => {
    const specific = Array.from({ length: 7 }, (_, i) => ({
      key: `s${i}`,
      bytes: copyLen(8, 8, [8, 8]),
    }))
    const recordOf = new Map<bigint, ModelSet>()
    for (let i = 0; i < 91; i++) recordOf.set(BigInt(i + 1), specific[Math.floor(i / 13)]!)
    for (let i = 91; i < 96; i++) recordOf.set(BigInt(i + 1), def)
    const work = [...recordOf.keys()].map((chain) => ({
      record: true,
      lane: { off: false },
      chain,
    }))
    const slices = memberSlices(work, { bodyLength: 0, entries: 0, sets: 0 }, 96, {
      of: (w) => {
        const r = recordOf.get(w.chain)!
        return r.key === def.key ? { entry: false } : { entry: true, set: r }
      },
      storedSets: [],
      default: { set: def, fresh: true },
    })
    return { slices, recordOf }
  }

  for (const [name, def] of [
    ['maximal', { key: 'default', bytes: copyLen(8, 8, [8, 8]) }],
    ['4 + 4', { key: 'default', bytes: copyLen(4, 4) }],
    ['empty', { key: 'default', bytes: copyLen(0, 0) }],
  ] as const) {
    it(`review R3-1: a later slice adding no entry (${name} default) is planned within 1.4M and its extra covers the program's added work`, () => {
      const { slices, recordOf } = firstSync(def)
      const last = slices.at(-1)!
      assert.ok(last.part.every((w) => recordOf.get(w.chain) === def))
      // what the landing adds over the simulation, by the program's merge (test model)
      let stored: ModelSection | undefined
      for (const [k, slice] of slices.entries()) {
        const chains = slice.part.map((w) => w.chain)
        const passed = new Map(chains.map((c) => [c, recordOf.get(c)!]))
        const landed = modelMerge(stored, def, passed, chains)
        if (k > 0) {
          const simulated = modelMerge(undefined, def, passed, chains)
          const added = modelCost(landed) - modelCost(simulated)
          assert.ok(slice.computeExtra! >= added, `slice ${k}: ${slice.computeExtra} < ${added}`)
          // the live fixed part (~94k simulated, gate 40) plus the bound stays within a transaction
          assert.ok(94_000 + slice.computeExtra! <= 1_400_000, `slice ${k}: ${slice.computeExtra}`)
        } else assert.equal(slice.computeExtra, undefined)
        stored = landed.section
      }
    })
  }
})
