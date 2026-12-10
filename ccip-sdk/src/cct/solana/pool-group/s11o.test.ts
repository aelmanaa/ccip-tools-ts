/**
 * SDK S11 round 4: fixes for the round-3 review (`42-review-sdk-round3.md`, R3-1..R3-7 and the
 * nits). Expected values come from the program at `chainlink-ccip-solana-2h@8047eab`.
 */

import { Buffer } from 'buffer'
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from '@solana/spl-token'
import { type PublicKey, Keypair, PublicKey as PK } from '@solana/web3.js'

import '../../../all-chains.ts'
import { HOLDER, base, chainOf, groupAccounts, memberData } from './__tests__/b1-fixtures.ts'
import { type ModelSection, type ModelSet, modelCost, modelMerge } from './__tests__/merge-cost.ts'
import { POOL_GROUP_REGISTRY_DISCRIMINATOR, poolGroupPdas } from './accounts.ts'
import { GROUP, MINT, PROGRAM, inputOf } from './fixtures.test.helpers.ts'
import { POOL_GROUP_FEE_TOKEN_OPERATIONS } from './operations/fee-tokens.ts'
import {
  MEMBER_CCV_CU_PER_SET_COMPARE,
  foreignPlacementExtra,
  memberMergeCompares,
  memberPlaceCompares,
  memberSlices,
} from './operations/member-ccvs.ts'
import { recordTableFollowUps } from './operations/write-common.ts'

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
      storedSets: [
        { key: 'default', bytes: small },
        ...Array.from({ length: 7 }, (_, i) => ({ key: `old${i + 1}`, bytes: small })),
      ],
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
      // 2i-e S-1: the slow path's transient ninth set
      assert.equal(later.shape.sets, 9)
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
        // review 43 m-6: the comparisons on their own, a placement's at most the SDK's factor
        assert.ok(
          landed.maxPerPlacement <= memberPlaceCompares(0, landed.section.sets.length, 1),
          `slice ${k}: a placement made ${landed.maxPerPlacement} calls`,
        )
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

/** `data` with every occurrence of `from`'s bytes replaced by `to`'s. */
function withMint(data: Buffer, from: PublicKey, to: PublicKey): Buffer {
  const out = Buffer.from(data)
  for (let at = out.indexOf(from.toBuffer()); at >= 0; at = out.indexOf(from.toBuffer(), at + 32))
    to.toBuffer().copy(out, at)
  return out
}

describe('review R3-3: setPoolGroupFeeTokens back-fills every listed token, so a rerun recovers', () => {
  it('a rerun with the same list (nothing newly listed) creates the vaults still missing, and counts their rent', async () => {
    const accounts = groupAccounts({ inline: [['FEE_COLLECTOR_ROLE', [HOLDER]]] })
    const [a, b] = [Keypair.generate().publicKey, Keypair.generate().publicKey]
    const mintData = Buffer.alloc(82)
    mintData[45] = 1
    for (const m of [a, b]) accounts.set(m.toBase58(), { data: mintData, owner: TOKEN_PROGRAM_ID })
    // the registry already lists both (version 2: 4 slots), as after an earlier run
    const reg = Buffer.alloc(82 + 1 + 4 * 32)
    POOL_GROUP_REGISTRY_DISCRIMINATOR.copy(reg, 0)
    reg.writeUInt8(2, 8)
    GROUP.toBuffer().copy(reg, 10)
    reg.writeUInt32LE(2, 42)
    reg.writeUInt32LE(2, 46)
    reg.writeUInt8(2, 82)
    a.toBuffer().copy(reg, 83)
    b.toBuffer().copy(reg, 115)
    accounts.set(poolGroupPdas.groupRegistry(PROGRAM, GROUP).toBase58(), {
      data: reg,
      owner: PROGRAM,
    })
    // the Router's `vault_ata` (ccip-common seed.rs:80-95): PDA[b"fee_vault", mint] of the pool
    const vaultOf = (mint: PublicKey, fee: PublicKey) =>
      getAssociatedTokenAddressSync(
        fee,
        PK.findProgramAddressSync([Buffer.from('fee_vault'), mint.toBuffer()], PROGRAM)[0],
        true,
        TOKEN_PROGRAM_ID,
      )
    const MINT2 = Keypair.generate().publicKey
    const members = [MINT, MINT2]
    // the earlier run created three of the four vaults; MINT2's vault in `b` did not land
    for (const [m, t] of [
      [members[0]!, a],
      [members[0]!, b],
      [MINT2, a],
    ] as const)
      accounts.set(vaultOf(m, t).toBase58(), { data: Buffer.alloc(165), owner: TOKEN_PROGRAM_ID })
    const RENT_PER_BYTE = 7_000
    const run = async () => {
      const chain = chainOf(accounts, '2i-b3a')
      Object.assign(chain.connection, {
        getMinimumBalanceForRentExemption: async (n: number) => n * RENT_PER_BYTE,
        getProgramAccounts: async () =>
          members.map((m) => ({
            pubkey: poolGroupPdas.groupMember(PROGRAM, m),
            account: {
              data: withMint(memberData({ refs: [0, 0, 0, 0, 0, 0], laneCount: 0 }), MINT, m),
              owner: PROGRAM,
              lamports: 1,
              executable: false,
            },
          })),
      })
      return POOL_GROUP_FEE_TOKEN_OPERATIONS.setPoolGroupFeeTokens.generate(chain, {
        ...base(HOLDER),
        feeTokens: [a.toBase58(), b.toBase58()],
      })
    }
    const r = await run()
    assert.deepEqual(r.previousFeeTokens, [a.toBase58(), b.toBase58()])
    assert.deepEqual(
      r.vaultsCreated.map((v) => v.vault),
      [vaultOf(MINT2, b).toBase58()],
    )
    const creations = r.transactions
      .flatMap((t) => t.instructions)
      .filter((ix) => ix.programId.toBase58() === 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL')
    assert.equal(creations.length, 1)
    // a Token account is 165 bytes (spl-token `Account::LEN`); its rent is in the result
    assert.equal(r.vaultRentLamports, 165 * RENT_PER_BYTE)
    // once it exists a rerun creates nothing and adds no rent
    accounts.set(vaultOf(MINT2, b).toBase58(), { data: Buffer.alloc(165), owner: TOKEN_PROGRAM_ID })
    const again = await run()
    assert.deepEqual(again.vaultsCreated, [])
    assert.equal(again.vaultRentLamports, 0)
    assert.equal(r.rentLamports, again.rentLamports + 165 * RENT_PER_BYTE)
  })

  it('without getProgramAccounts the warning names the recovery (a rerun), not the next join', async () => {
    const accounts = groupAccounts({ inline: [['FEE_COLLECTOR_ROLE', [HOLDER]]] })
    const a = Keypair.generate().publicKey
    const mintData = Buffer.alloc(82)
    mintData[45] = 1
    accounts.set(a.toBase58(), { data: mintData, owner: TOKEN_PROGRAM_ID })
    const chain = chainOf(accounts, '2i-b3a')
    Object.assign(chain.connection, {
      getMinimumBalanceForRentExemption: async (n: number) => n,
      getProgramAccounts: async () => {
        throw new Error('method not supported')
      },
    })
    const r = await POOL_GROUP_FEE_TOKEN_OPERATIONS.setPoolGroupFeeTokens.generate(chain, {
      ...base(HOLDER),
      feeTokens: [a.toBase58()],
    })
    const w = r.findings.find((f) => f.check === 'FEE_LIST_MOVES_BALANCE')!
    assert.match(w.reason, /rerun setPoolGroupFeeTokens with the same list/)
    assert.doesNotMatch(w.reason, /let the next join do it/)
  })
})

describe('review R3-5: a view refusal is named by the program that raised it', () => {
  const pool = Keypair.generate().publicKey
  const callee = Keypair.generate().publicKey
  const refusal = async (code: number, logs: string[]) => {
    const { ProgramError } = await import('@coral-xyz/anchor')
    return new ProgramError(code, 'x', logs)
  }
  const refused = async (err: unknown) => {
    const { simulationRefused } = await import('./operations/common.ts')
    try {
      simulationRefused('test', err, 'get_pool_fee', pool)
    } catch (e) {
      return e as Error & { context: Record<string, unknown> }
    }
    assert.fail('not thrown')
  }

  it('a callee raising a code below 6000 (an SPL Token error) is named as the callee, not as a missing view', async () => {
    const { CCTLaneFailsClosedError } = await import('../../errors.ts')
    // SPL Token `InsufficientFunds` = 1 (token/program/src/error.rs)
    const e = await refused(
      await refusal(1, [
        `Program ${pool.toBase58()} invoke [1]`,
        `Program ${callee.toBase58()} invoke [2]`,
        'Program log: Error: insufficient funds',
        `Program ${callee.toBase58()} failed: custom program error: 0x1`,
        `Program ${pool.toBase58()} failed: custom program error: 0x1`,
      ]),
    )
    assert.ok(e instanceof CCTLaneFailsClosedError, e.constructor.name)
    assert.equal(e.context.failingProgram, callee.toBase58())
    assert.equal(e.context.programError, undefined)
  })

  it('the invoked program itself without the view (Anchor 101) is still unsupported', async () => {
    const { CCTOperationUnsupportedError } = await import('../../errors.ts')
    const e = await refused(
      await refusal(101, [
        `Program ${pool.toBase58()} invoke [1]`,
        'Program log: AnchorError occurred. Error Code: InstructionFallbackNotFound. Error Number: 101. Error Message: Fallback functions are not supported.',
        `Program ${pool.toBase58()} failed: custom program error: 0x65`,
      ]),
    )
    assert.ok(e instanceof CCTOperationUnsupportedError, e.constructor.name)
  })

  it('truncated logs (no failed line, no program named) fall back to the pool naming', async () => {
    const { CCTLaneFailsClosedError } = await import('../../errors.ts')
    const { IDL } = await import('../../../solana/idl/pool-groups-19508f7/BASE_TOKEN_POOL.ts')
    const pending = IDL.errors.find((x) => x.name === 'GroupSyncPending')!
    const e = await refused(await refusal(pending.code, ['Log truncated']))
    assert.ok(e instanceof CCTLaneFailsClosedError, e.constructor.name)
    assert.equal(e.context.programError, 'GroupSyncPending')
    assert.equal(e.context.failingProgram, undefined)
  })
})

describe('review R3-7: the record table is the one holding the most chain records', () => {
  it('a stamp lane table (a chain record among lane accounts) passed first is not extended', async () => {
    const records = Array.from({ length: 3 }, (_, i) =>
      poolGroupPdas.groupChain(PROGRAM, GROUP, BigInt(i + 1)),
    )
    const [stampTable, recordTable] = [Keypair.generate().publicKey, Keypair.generate().publicKey]
    const lanes = Array.from({ length: 6 }, () => Keypair.generate().publicKey)
    const holds = new Map([
      // `stampTableFollowUp`: the lanes' accounts and their source record (one chain's)
      [stampTable.toBase58(), [records[0]!, ...lanes]],
      [recordTable.toBase58(), [GROUP, ...records]],
    ])
    const chain = {
      connection: {
        getAddressLookupTable: async (t: PublicKey) => ({
          value: { state: { addresses: holds.get(t.toBase58()) ?? [] } },
        }),
      },
    } as never
    const fresh = poolGroupPdas.groupChain(PROGRAM, GROUP, 9n)
    const out = await recordTableFollowUps(
      chain,
      [stampTable.toBase58(), recordTable.toBase58()],
      new Set([GROUP.toBase58(), ...records.map(String)]),
      [fresh],
      'why',
      GROUP.toBase58(),
    )
    assert.deepEqual(
      out.map((f) => [f.operation, inputOf(f, 'lookupTable')]),
      [['extendLookupTable', recordTable.toBase58()]],
    )
  })
})

describe('review 43 m-4: Builder::place compares set 0 twice', () => {
  it('a placement at the 8-set cap costs 9 same_schedule calls; the bound counts them', () => {
    // a first section: 7 lanes add sets 1-7 (the cap with the default), then 50 lanes land on set 7
    const def = { key: 'default', bytes: copyLen(1, 1) }
    const sets = Array.from({ length: 7 }, (_, i) => ({ key: `s${i + 1}`, bytes: copyLen(2, 2) }))
    const lanes = Array.from({ length: 57 }, (_, i) => BigInt(i + 1))
    const passed = new Map(lanes.map((c, i) => [c, sets[Math.min(i, 6)]!]))
    const work = modelMerge(undefined, def, passed, lanes)
    assert.equal(work.section.sets.length, 8)
    // place (mint_ccv.rs:523-536 @ 8047eab): 1 + (index + 1) calls; at the cap 9 per placement
    assert.equal(work.compares, [2, 3, 4, 5, 6, 7, 8].reduce((a, b) => a + b, 0) + 50 * 9)
    assert.ok(work.compares <= memberMergeCompares(0, 8, lanes.length))
    // a foreign record placed again: up to 10 calls at a 2i-e section's 9 sets (46-B S-1)
    assert.equal(foreignPlacementExtra(1), 10 * MEMBER_CCV_CU_PER_SET_COMPARE)
  })
})

describe('review 43 m-5: the body bound counts the sets that can coexist (9 since 2i-e)', () => {
  it('at the cap, 8 stored small sets all swapped for 8 large ones: later slices are sized on the 9 largest sets seen, not 16', () => {
    const small = copyLen(1, 1)
    const large = copyLen(1, 1, [8, 8])
    const setOf = (c: bigint) => ((Number(c) - 1) % 7) + 1
    const chains = Array.from({ length: 14 }, (_, i) => BigInt(i + 1))
    const stored = { bodyLength: encodedLen(Array(8).fill(small), 14), entries: 14, sets: 8 }
    const slices = memberSlices(
      chains.map((chain) => ({ record: true, lane: { off: false }, chain })),
      stored,
      14,
      {
        of: (w) => ({ entry: false, set: { key: `new${setOf(w.chain)}`, bytes: large } }),
        storedSets: [
          { key: 'default', bytes: small },
          ...Array.from({ length: 7 }, (_, i) => ({ key: `old${i + 1}`, bytes: small })),
        ],
        default: {
          set: { key: 'newDefault', bytes: large },
          replaces: { key: 'default', bytes: small },
        },
        refreshed: Array.from({ length: 7 }, (_, i) => ({ key: `new${i + 1}`, bytes: large })),
      },
    )
    assert.ok(slices.length >= 2)
    // SectionRef::encoded_len (mint_ccv.rs:273-281): at most 9 sets at 2i-e (the transient
    // ninth), so at most the 9 largest seen: the 8 large and one small
    for (const later of slices.slice(1))
      assert.equal(later.shape.bodyLength, encodedLen([...Array(8).fill(large), small], 14))
  })
})

describe('review 43 m-5: a lone later slice too heavy for a transaction is retried one chain at a time', () => {
  it('memberSlices gives every later slice of several chains its one-chain slices, landing in turn', () => {
    const def = { key: 'default', bytes: copyLen(4, 4) }
    const setOf = (c: bigint) => ({ key: `s${c % 3n}`, bytes: copyLen(8, 8, [8, 8]) })
    const work = Array.from({ length: 18 }, (_, i) => ({
      record: true,
      lane: { off: false },
      chain: BigInt(i + 1),
    }))
    const slices = memberSlices(work, { bodyLength: 0, entries: 0, sets: 0 }, 18, {
      of: (w) => ({ entry: true, set: setOf(w.chain) }),
      storedSets: [],
      default: { set: def, fresh: true },
    })
    assert.equal(slices[0]!.shorter, undefined)
    for (const s of slices.slice(1)) {
      assert.deepEqual(
        s.shorter!.map((o) => o.part),
        s.part.map((w) => [w]),
      )
      // the first one-chain slice starts where the slice starts; each later one on the one before
      assert.deepEqual(s.shorter![0]!.shape, s.shape)
      assert.ok(s.shorter!.every((o) => o.computeExtra !== undefined))
      for (let i = 1; i < s.shorter!.length; i++)
        assert.equal(s.shorter![i]!.shape.entries, s.shape.entries + i)
    }
  })
})

describe('review 43 m-6: a later slice on a stored 8-set section, with refreshes and a foreign record', () => {
  it('each later slice: its extra (plus the foreign placement) covers the landing at the SDK prices, and the comparisons are bounded', () => {
    const def = { key: 'default', bytes: copyLen(1, 1) }
    const old = Array.from({ length: 7 }, (_, i) => ({ key: `o${i + 1}`, bytes: copyLen(2, 2) }))
    // stored: the default and o1-o7, chains 1-14 two per set (the 8-set cap)
    const stored: ModelSection = {
      sets: [def, ...old],
      chains: new Map(Array.from({ length: 14 }, (_, i) => [BigInt(i + 1), (i % 7) + 1])),
    }
    const shape = {
      bodyLength: encodedLen(
        [def, ...old].map((x) => x.bytes),
        14,
      ),
      entries: 14,
      sets: 8,
    }
    // the slice work: chains 1-2 refreshed onto o7, then 12 new lanes on o7 (the last set held)
    const own = [1n, 2n, ...Array.from({ length: 12 }, (_, i) => BigInt(101 + i))]
    const o7 = old[6]!
    const work = own.map((chain) => ({ record: true, lane: { off: false }, chain }))
    const slices = memberSlices(work, shape, 48, {
      of: (w) => ({ entry: w.chain > 100n, set: o7 }),
      storedSets: [def, ...old],
      // another member's record moves chain 8 (on o1) onto o6
      refreshed: [old[5]!],
    })
    assert.ok(slices.length >= 3, String(slices.length))
    const foreign = new Map([[8n, old[5]!]])
    let now = stored
    for (const [k, slice] of slices.entries()) {
      const chains = slice.part.map((w) => w.chain)
      const passed = new Map<bigint, ModelSet>([...chains.map((c) => [c, o7] as const), ...foreign])
      const landed = modelMerge(now, def, passed, chains)
      assert.ok(landed.maxPerPlacement <= memberPlaceCompares(0, 8, 1))
      if (k > 0) {
        const simulated = modelMerge(stored, def, passed, chains)
        const hits = 1
        const extra = slice.computeExtra! + foreignPlacementExtra(hits)
        const added = modelCost(landed) - modelCost(simulated)
        assert.ok(extra >= added, `slice ${k}: ${extra} < ${added}`)
        assert.ok(
          landed.compares <=
            memberMergeCompares(slice.shape.sets, landed.section.sets.length, chains.length) +
              foreignPlacementExtra(hits) / MEMBER_CCV_CU_PER_SET_COMPARE,
        )
      }
      now = landed.section
    }
  })
})
