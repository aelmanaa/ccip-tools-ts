/**
 * SDK S11 phase 3, b3a (the mint-level CCV copy, program `7915cf6`): the `State` sections and the
 * CCV section decoder, what a flagged lane is served, the CCV view's typed refusal (never "no
 * CCVs"), the transfer error order, the `sync_member_ccvs` builder, its batch rules, and the crank.
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { Keypair, PublicKey, TransactionInstruction } from '@solana/web3.js'

import '../../../all-chains.ts'
import { IDL as BASE_2I } from '../../../solana/idl/pool-groups-19508f7/BASE_TOKEN_POOL.ts'
import { deriveTokenPoolChainConfigV2Pda } from '../../../solana/token-pool.ts'
import {
  CCTLaneFailsClosedError,
  CCTOperationUnsupportedError,
  CCTParamsInvalidError,
} from '../../errors.ts'
import {
  HOLDER,
  POLICY3,
  POOL_OWNER,
  base,
  chainOf,
  groupAccounts,
  key,
  memberData,
  nameOf,
  programIxs,
  put,
} from './__tests__/b1-fixtures.ts'
import {
  STD_LEN,
  ccvSet,
  flaggedLane,
  section,
  sectionBody,
  stateWith,
  withPending,
} from './__tests__/b3a-fixtures.ts'
import { LANE_LINKED_MARKER, poolGroupPdas, poolGroupsCoder } from './accounts.ts'
import { typeBit } from './decode.ts'
import { encodePoolGroupSync } from './fence.ts'
import {
  CCV,
  GCP,
  GROUP,
  MINT,
  NOW,
  PROGRAM,
  SEPOLIA,
  STATE,
  V2_ADDR,
  bn,
  chainConfigData,
  chainConfigV2Data,
  chainWith,
  groupChainData,
  lane,
} from './fixtures.test.helpers.ts'
import { isUnread, laneCcvSync, laneFailsClosed, readPoolGroupLaneState } from './lane.ts'
import {
  decodeMintCcvSection,
  isMintCcvFailure,
  laneMintCcvSchedule,
  laneSecuritySource,
  mintCcvScheduleFor,
  parseStateSections,
  readMintCcvSection,
} from './mint-ccv.ts'
import { GetPoolGroupRequiredCCVs } from './operations/get-pool-group-required-ccvs.ts'
import {
  MEMBER_CCV_RECORD_USED_MAX,
  MEMBER_CCV_SLICE,
  POOL_GROUP_MEMBER_CCV_OPERATIONS,
  memberCcvHeapFits,
  memberCcvLocks,
  memberCcvRecordHeap,
  memberSectionHeap,
  sectionMayShrink,
  syncMemberCcvsInstruction,
} from './operations/member-ccvs.ts'
import { bigField, field } from './operations/write-common.ts'
import { judgePoolGroupWrite } from './write-guard.ts'

const SYNC = poolGroupPdas.groupSync(PROGRAM, GROUP)
const OTHER = key(77)
/** The lane, its group record (SECURITY `[CCV]`), and the mint's `State` with `stateSections`. */
function laneAccounts(
  o: {
    flagged?: boolean
    sections?: Buffer[]
    record?: Parameters<typeof groupChainData>[0]
    sync?: Buffer
  } = {},
) {
  const accounts = lane({
    cc: chainConfigData(LANE_LINKED_MARKER),
    v2: flaggedLane({ flagged: o.flagged ?? true }),
    extra: [
      [GCP, groupChainData({ ccvs: [CCV], longFee: true, ...o.record })],
      ...(o.sync ? ([[SYNC, o.sync]] as [PublicKey, Buffer][]) : []),
    ],
  })
  put(accounts, STATE, stateWith(...(o.sections ?? [section(sectionBody())])))
  return accounts
}

/** The program errors a lane fails closed with, in order (none when it cannot be read). */
const codesOf = (s: Awaited<ReturnType<typeof readLane>>) => {
  const fails = laneFailsClosed(s)
  assert.ok(!isUnread(fails))
  return fails.map((f) => f.code)
}

const readLane = async (accounts: ReturnType<typeof laneAccounts>) => {
  const s = await readPoolGroupLaneState(
    chainOf(accounts, '2i-b3a').connection,
    PROGRAM,
    MINT,
    SEPOLIA,
  )
  assert.ok(s && !isUnread(s), isUnread(s) ? s.reason : 'no lane')
  return s
}

describe('S11i: State sections and the CCV section', () => {
  it('parses the sections after the 64-byte tail; none is []', () => {
    const body = sectionBody()
    const parsed = parseStateSections(stateWith(section(body)), STD_LEN)
    assert.ok(Array.isArray(parsed))
    assert.equal(parsed.length, 1)
    assert.equal(parsed[0]!.group, GROUP.toBase58())
    assert.deepEqual(parsed[0]!.body, body)
    assert.deepEqual(parseStateSections(stateWith(), STD_LEN), [])
  })

  it('an unknown or repeated marker, a short header or a body past the end fail InvalidStateLayout', () => {
    const body = sectionBody()
    const bad = [
      stateWith(section(body, { marker: Buffer.alloc(8, 1) })),
      stateWith(section(body), section(body)),
      stateWith(Buffer.alloc(10)),
      stateWith(section(body)).subarray(0, -1),
    ]
    for (const data of bad) {
      const r = parseStateSections(Buffer.from(data), STD_LEN)
      assert.ok(isMintCcvFailure(r) && r.code === 'InvalidStateLayout')
    }
  })

  it('find: another group or an earlier membership is StateSectionWrongGroup; none is null', () => {
    const data = stateWith(section(sectionBody(), { group: OTHER }))
    const r = readMintCcvSection(data, STD_LEN, GROUP.toBase58(), 0)
    assert.ok(isMintCcvFailure(r) && r.code === 'StateSectionWrongGroup')
    const old = readMintCcvSection(
      stateWith(section(sectionBody(), { memberIndex: 3 })),
      STD_LEN,
      GROUP.toBase58(),
      0,
    )
    assert.ok(isMintCcvFailure(old) && old.code === 'StateSectionWrongGroup')
    assert.equal(readMintCcvSection(stateWith(), STD_LEN, GROUP.toBase58(), 0), null)
  })

  it('the body: version 1, 1-9 sets (2i-e), a default inside, chains sorted, no trailing byte', () => {
    const ok = decodeMintCcvSection(
      sectionBody({
        sets: [ccvSet([CCV]), ccvSet([])],
        chains: [
          [1n, 1],
          [2n, 1],
        ],
      }),
    )
    assert.ok(!isMintCcvFailure(ok))
    assert.equal(ok.chains.length, 2)
    const bad = [
      sectionBody({ defaultSet: 1 }),
      sectionBody({
        sets: [ccvSet([CCV]), ccvSet([])],
        chains: [
          [2n, 1],
          [1n, 1],
        ],
      }),
      sectionBody({ chains: [[1n, 3]] }),
      Buffer.concat([sectionBody(), Buffer.from([0])]),
      // 2i-e S-1: 9 sets read (the transient ninth), 10 do not (MAX_MINT_CCV_SLOTS)
      sectionBody({ sets: Array.from({ length: 10 }, () => ccvSet([])) }),
    ]
    for (const body of bad) {
      const r = decodeMintCcvSection(body)
      assert.ok(isMintCcvFailure(r) && r.code === 'InvalidStateLayout')
    }
    const nine = decodeMintCcvSection(
      sectionBody({ sets: Array.from({ length: 9 }, () => ccvSet([])) }),
    )
    assert.ok(!isMintCcvFailure(nine))
    assert.equal(nine.sets.length, 9)
  })

  it('served: chains[c] when present, else the default; another source is MintCcvCopyWrongSource', () => {
    const s = decodeMintCcvSection(
      sectionBody({ sets: [ccvSet([CCV]), ccvSet([OTHER])], chains: [[SEPOLIA, 1]] }),
    )
    assert.ok(!isMintCcvFailure(s))
    assert.deepEqual(mintCcvScheduleFor(s, SEPOLIA).current.outbound, [OTHER.toBase58()])
    assert.deepEqual(mintCcvScheduleFor(s, 1n).current.outbound, [CCV.toBase58()])
    const def = { kind: 'default' } as const
    const ext = {
      typeSource: {
        connection: def,
        fee: def,
        rateLimit: def,
        remotePool: def,
        destOverhead: def,
        security: { kind: 'policy', slot: 0 } as const,
      },
      policySlots: [POLICY3.toBase58()],
      poolGroupAddress: GROUP.toBase58(),
    }
    assert.equal(laneSecuritySource(ext), POLICY3.toBase58())
    const wrong = laneMintCcvSchedule(stateWith(section(sectionBody())), STD_LEN, ext, 0, SEPOLIA)
    assert.ok(isMintCcvFailure(wrong) && wrong.code === 'MintCcvCopyWrongSource')
  })
})

describe('S11i: a flagged lane', () => {
  it('reads its CCVs from the mint copy: synced when the copy and the record agree', async () => {
    const s = await readLane(laneAccounts())
    const sync = laneCcvSync(s)
    assert.ok(sync && !isUnread(sync))
    assert.equal(sync.source, 'mint-copy')
    assert.equal(sync.synced, true)
    assert.deepEqual(laneFailsClosed(s), [])
    // the lane's own copy is another matter (the CCV crank keeps it current for a lanes_off)
    const own = laneCcvSync(s, { copy: 'lane' })
    assert.ok(own && !isUnread(own) && own.source === 'lane-copy')
  })

  it('gate 40 F-15: a copy and a record naming INCLUDE_DEFAULT_CCVS are synced (the copy reads it as "default")', async () => {
    const zero = PublicKey.default
    const s = await readLane(
      laneAccounts({
        record: { ccvs: [zero] },
        sections: [section(sectionBody({ sets: [ccvSet([zero])] }))],
      }),
    )
    const sync = laneCcvSync(s)
    assert.ok(sync && !isUnread(sync) && sync.source === 'mint-copy')
    // on 6d2c71c7 the copy's 'default' never equalled the record's all-zero key: synced false and
    // the lane failed closed (GroupCcvsNotSynced), so the write guard treated it as not live
    assert.equal(sync.synced, true)
    assert.deepEqual(codesOf(s), [])
  })

  it('gate 40 F-15 (review): a pending set naming INCLUDE_DEFAULT_CCVS in the record and the copy is synced before activation', async () => {
    const zero = PublicKey.default
    const at = NOW + 3_600n
    const s = await readLane(
      laneAccounts({
        record: {
          ccvs: [zero],
          pending: { outbound: [zero], inbound: [], epoch: 2n, activatesAt: at },
        },
        sections: [section(sectionBody({ sets: [withPending(ccvSet([zero]), [zero], at)] }))],
      }),
    )
    const sync = laneCcvSync(s)
    assert.ok(sync && !isUnread(sync) && sync.source === 'mint-copy')
    assert.equal(sync.synced, true)
    assert.deepEqual(codesOf(s), [])
  })

  it('review R5: a SECURITY move of a flagged lane onto an equal inline set (naming the defaults) needs no confirmCCVChanges', async () => {
    const zero = PublicKey.default
    const before = laneAccounts({
      record: { ccvs: [zero] },
      sections: [section(sectionBody({ sets: [ccvSet([zero])] }))],
    })
    // the move: SECURITY inline (source 0), the flag cleared, the lane's own list equal
    const move = (outboundCcvs: PublicKey[]) => {
      const after = chainConfigV2Data({
        group: GROUP,
        sources: [1, 1, 1, 0],
        counted: true,
        rev1: { remotePool: 1, destOverhead: 1 },
        outboundCcvs,
      })
      const post = new Map([[V2_ADDR.toBase58(), after]])
      const chain = chainWith(before, {
        features: '2i-b3a',
        getProgramAccounts: async () => [],
        simulate: async (_tx, config?: unknown) => {
          const addresses = (config as { accounts: { addresses: string[] } }).accounts.addresses
          return {
            context: { slot: 101 },
            value: {
              err: null,
              logs: [],
              accounts: addresses.map((a) => {
                const data = post.get(a) ?? before.get(a)?.data
                return data
                  ? {
                      data: [data.toString('base64'), 'base64'],
                      owner: PROGRAM.toBase58(),
                      lamports: 1,
                    }
                  : null
              }),
            },
          }
        },
      })
      Object.assign(chain.connection, { getSlot: async () => 100 })
      return judgePoolGroupWrite({
        operation: 'op',
        chain,
        program: PROGRAM,
        group: GROUP,
        payer: Keypair.generate().publicKey,
        instructions: [
          new TransactionInstruction({
            programId: PROGRAM,
            keys: [{ pubkey: V2_ADDR, isSigner: false, isWritable: true }],
            data: Buffer.alloc(8),
          }),
        ],
        checkLane: async () => ({ findings: [] }),
        failsClosedSeverity: 'warning',
      })
    }
    const j = await move([zero])
    assert.deepEqual(j.affectedLanes, [
      { tokenAddress: MINT.toBase58(), remoteChainSelector: SEPOLIA },
    ])
    // a different set is still a change to confirm
    await assert.rejects(
      move([CCV]),
      (e: unknown) => e instanceof CCTParamsInvalidError && e.context.param === 'confirmCCVChanges',
    )
  })

  it('review R6: a stored default set naming INCLUDE_DEFAULT_CCVS equal to the source default has not moved', () => {
    const zero = PublicKey.default
    const parsed = decodeMintCcvSection(sectionBody({ sets: [ccvSet([zero])] }))
    assert.ok(!isMintCcvFailure(parsed))
    assert.equal(
      sectionMayShrink(
        parsed,
        false,
        { outbound: [zero.toBase58()], inbound: [], upcoming: null },
        NOW,
      ),
      false,
    )
  })

  it('a stale copy fails GroupCcvsNotSynced; a missing one MintCcvCopyMissing, both ways', async () => {
    const stale = await readLane(
      laneAccounts({ sections: [section(sectionBody({ sets: [ccvSet([OTHER])] }))] }),
    )
    assert.deepEqual(codesOf(stale), ['GroupCcvsNotSynced'])
    const missing = await readLane(laneAccounts({ sections: [] }))
    const fails = laneFailsClosed(missing)
    assert.ok(!isUnread(fails))
    assert.deepEqual(
      fails.map((f) => [f.code, f.directions]),
      [['MintCcvCopyMissing', ['outbound', 'inbound']]],
    )
  })

  it('the transfer error order: GroupSyncPending (record unpaged) before the copy errors', async () => {
    const sync = encodePoolGroupSync({
      version: 1,
      bump: 255,
      group: GROUP,
      paused: false,
      parityCutover: false,
      maxBpsFee: 1000,
      epochCounter: 5,
      groupSlot: {
        active: true,
        kind: 2,
        epoch: 5,
        dirtyTypes: typeBit('security'),
        effectiveAt: bn(0),
        done: 0,
      },
      policySlots: [0, 1, 2, 3].map(() => ({
        slot: { active: false, kind: 0, epoch: 0, dirtyTypes: 0, effectiveAt: bn(0), done: 0 },
        policy: PublicKey.default,
      })),
      graceSecs: 120,
      resetAt: [0, 1, 2, 3].map(() => bn(0)),
      resetEpoch: [0, 0, 0, 0],
      reserved: Array.from({ length: 12 }, () => 0),
    })
    const s = await readLane(
      laneAccounts({
        sections: [],
        record: { fenced: true, syncedEpoch: 4, inherits: typeBit('security') },
        sync,
      }),
    )
    assert.deepEqual(codesOf(s), ['GroupSyncPending'])
  })

  it('getPoolGroupRequiredCCVs: a copy that cannot serve is a typed refusal, never no CCVs', async () => {
    const accounts = laneAccounts({ sections: [] })
    let simulated = false
    const chain = chainWith(accounts, {
      features: '2i-b3a',
      simulate: async () => {
        simulated = true
        throw new Error('not simulated')
      },
    })
    await assert.rejects(
      new GetPoolGroupRequiredCCVs().query(chain, {
        poolProgramAddress: PROGRAM.toBase58(),
        tokenAddress: MINT.toBase58(),
        remoteChainSelector: SEPOLIA,
        amount: 1n,
        direction: 'outbound',
      }),
      (e) =>
        e instanceof CCTLaneFailsClosedError &&
        e.context.programError === 'MintCcvCopyMissing' &&
        /not an empty CCV list/.test(String(e.context.reason)),
    )
    assert.equal(simulated, false)
  })

  it('getPoolGroupRequiredCCVs: a revert the reads did not see is still reported by name', async () => {
    const code = BASE_2I.errors.find((e) => e.name === 'MintCcvCopyWrongSource')!.code
    const chain = chainWith(laneAccounts(), {
      features: '2i-b3a',
      simulate: async () => ({
        context: { slot: 0 },
        value: {
          err: { InstructionError: [1, { Custom: code }] },
          logs: [],
          unitsConsumed: 0,
          returnData: null,
        },
      }),
    })
    await assert.rejects(
      new GetPoolGroupRequiredCCVs().query(chain, {
        poolProgramAddress: PROGRAM.toBase58(),
        tokenAddress: MINT.toBase58(),
        remoteChainSelector: SEPOLIA,
        amount: 1n,
        direction: 'inbound',
      }),
      (e) =>
        e instanceof CCTLaneFailsClosedError && e.context.programError === 'MintCcvCopyWrongSource',
    )
  })

  it('review R3-5: a callee code numbered like a copy refusal is not a copy refusal (the raiser is checked first)', async () => {
    const code = BASE_2I.errors.find((e) => e.name === 'MintCcvCopyWrongSource')!.code
    const engine = Keypair.generate().publicKey.toBase58()
    const hex = `0x${code.toString(16)}`
    const chain = chainWith(laneAccounts(), {
      features: '2i-b3a',
      simulate: async () => ({
        context: { slot: 0 },
        value: {
          err: { InstructionError: [1, { Custom: code }] },
          logs: [
            `Program ${PROGRAM.toBase58()} invoke [1]`,
            `Program ${engine} invoke [2]`,
            `Program ${engine} failed: custom program error: ${hex}`,
            `Program ${PROGRAM.toBase58()} failed: custom program error: ${hex}`,
          ],
          unitsConsumed: 0,
          returnData: null,
        },
      }),
    })
    await assert.rejects(
      new GetPoolGroupRequiredCCVs().query(chain, {
        poolProgramAddress: PROGRAM.toBase58(),
        tokenAddress: MINT.toBase58(),
        remoteChainSelector: SEPOLIA,
        amount: 1n,
        direction: 'inbound',
      }),
      (e) =>
        e instanceof CCTLaneFailsClosedError &&
        e.context.programError === undefined &&
        e.context.failingProgram === engine,
    )
  })
})

describe('S11i: sync_member_ccvs', () => {
  const b = {
    chain: chainOf(new Map(), '2i-b3a'),
    program: PROGRAM,
    stage: '2i-b3a' as const,
    payer: HOLDER,
    operation: 'test',
  }
  it('accounts: [Policy] [GroupSync (r)] records (r), per member GroupMember, State (w), owner (w), lanes (w), proofs (r)', async () => {
    const record = poolGroupPdas.policyChain(PROGRAM, POLICY3, SEPOLIA)
    const ix = await syncMemberCcvsInstruction(
      b,
      GROUP,
      3,
      true,
      [record],
      [
        {
          mint: MINT,
          owner: POOL_OWNER,
          lanes: [
            { chain: SEPOLIA, off: false },
            { chain: 1n, off: true },
          ],
          evict: [2n],
        },
      ],
    )
    assert.equal(nameOf(ix), 'syncMemberCcvs')
    const rest = ix.keys.slice(5)
    assert.deepEqual(
      rest.map((k) => [k.pubkey.toBase58(), k.isWritable]),
      [
        [POLICY3.toBase58(), false],
        [SYNC.toBase58(), false],
        [record.toBase58(), false],
        [poolGroupPdas.groupMember(PROGRAM, MINT).toBase58(), false],
        [STATE.toBase58(), true],
        [POOL_OWNER.toBase58(), true],
        [V2_ADDR.toBase58(), true],
        [chainV2(1n).toBase58(), true],
        [chainV2(2n).toBase58(), false],
      ],
    )
    const d = poolGroupsCoder.instruction.decode(ix.data)!.data
    assert.equal(field(d, 'params', 'policyId'), 3)
    assert.equal(field(d, 'params', 'recordCount'), 1)
    const member = field(d, 'params', 'members', '0')
    assert.equal(field(member, 'laneCount'), 1 + 1)
    assert.equal(bigField(field(member, 'lanesOff')), 2n)
    assert.deepEqual([field(member, 'evictChains', 'length')], [1])
    await assert.rejects(
      syncMemberCcvsInstruction({ ...b, stage: '2i-b2' }, GROUP, null, false, [], []),
      CCTOperationUnsupportedError,
    )
  })

  it('batch rules: ~18 one-set members, 2 T6-size members, not 3; at 256 entries never 12 records and lanes', () => {
    const small = { lanes: 0, bodyLength: 90, entries: 0, sets: 1 }
    // fix rounds 4-5 (recheck 3 H-1, recheck 4 R4-1 … R4-3): each member after the first is
    // charged its tail, its request and a 128 B margin; 2i-f (bc2e9c3) adds 24 B per member for
    // the deferred refunds: 16 one-set members, not 17 (17, not 18, before 2i-f). The program lands
    // 18 and refuses 19 by name (note 52 heap table, row 60): the model keeps 2 members of margin
    assert.ok(
      memberCcvHeapFits(
        1,
        Array.from({ length: 16 }, () => small),
      ),
    )
    assert.ok(
      !memberCcvHeapFits(
        1,
        Array.from({ length: 17 }, () => small),
      ),
    )
    const t6 = { lanes: 0, bodyLength: 7_751, entries: 7, sets: 8 }
    assert.ok(memberCcvHeapFits(0, [t6, t6]))
    assert.ok(!memberCcvHeapFits(0, [t6, t6, t6]))
    const at256 = (n: number) => ({ lanes: n, bodyLength: 2_476, entries: 256, sets: 2 })
    // the estimate is conservative: at 256 entries it packs half a measured page; a lone slice
    // (6 records and lanes, R.4) is always tried and the simulation decides
    // fe831ec at 256 entries and 2 sets: the model admits 4 records and lanes (the program lands
    // 6 + 6, refuses 12 + 12); 3 when the default moves (every entry may change)
    assert.ok(memberCcvHeapFits(4, [at256(4)], 256))
    assert.ok(!memberCcvHeapFits(5, [at256(5)], 256))
    assert.ok(!memberCcvHeapFits(4, [{ ...at256(4), defaultMoves: true }], 256))
    assert.ok(!memberCcvHeapFits(12, [at256(12)], 256))
    // the largest section (8 maximal sets, 256 entries, ~10.9 KB): 1 + 1, as the program pages it
    // (tokenpool_mint_ccvs_2i_b3a_fu_test: 4 + 4 refused MintCcvBatchTooLarge)
    const max = (n: number) => ({ lanes: n, bodyLength: 10_870, entries: 256, sets: 8 })
    assert.ok(memberCcvHeapFits(1, [max(1)], 256))
    assert.ok(!memberCcvHeapFits(2, [max(2)], 256))
    // fix round 3 (fork F-1), the 2i-e MaxSection measure: 8 maximal sets (10,866 B) and 256
    // entries, records only: 4 maximal records land, 5 are refused at the merge check; 9 sets at
    // 2 records land
    const sec8 = { lanes: 0, bodyLength: 10_866, entries: 256, sets: 8 }
    assert.ok(memberCcvHeapFits(4, [sec8], 256))
    assert.ok(!memberCcvHeapFits(5, [sec8], 256))
    assert.ok(memberCcvHeapFits(2, [{ ...sec8, bodyLength: 11_931, sets: 9 }], 256))
    // a record's decode grows with its keys; a count is charged as maximal records
    assert.equal(
      memberCcvRecordHeap({
        outbound: Array(8).fill(''),
        inbound: Array(8).fill(''),
        upcoming: { outbound: Array(8).fill(''), inbound: Array(8).fill('') },
      }),
      MEMBER_CCV_RECORD_USED_MAX,
    )
    assert.equal(memberCcvRecordHeap({ outbound: [''], inbound: [], upcoming: null }), 1_052)
    assert.deepEqual(
      memberSectionHeap({ lanes: 2, evict: 1, bodyLength: 1_000, entries: 10, sets: 2 }),
      [
        {
          need: 1_000 + 23 * 10 + 128 * 2 + 16 * 3 + 1_024,
          // fix round 3: the fixed part as measured at the 2i-e MaxSection (+45 decode, +120
          // merge) with margin, not MEMBER_HEAP
          // fix round 4 (recheck 3 H-5): the fast path's `over` list, 32 + 16 B a lane
          used: 1_000 + 70 + 160 + 16 * 13 + 256 + 32 + 16 * 2,
        },
        { need: 16 * 3 + 32 * 3 + 1_024, used: 16 * 3 + 32 * 3 },
        // fix round 4 (recheck 3 H-1): the member's tail: header 64, resize 192, the emit's meta
        // 64, the event (136 + 8 B a listed chain: 3 changed, 3 lane entries in three lists), the
        // next member's parse 288 (4 × 72 B, recheck 4 R4-1)
        { need: 0, used: 64 + 192 + 64 + 136 + 8 * (3 + 9) + 288 },
      ],
    )
    assert.equal(MEMBER_CCV_SLICE, 6)
    // locks: 6 fixed, Policy, GroupSync, records, 3 per member + lanes + proofs
    assert.equal(
      memberCcvLocks(true, true, 2, [
        { mint: MINT, owner: POOL_OWNER, lanes: [{ chain: 1n, off: false }], evict: [2n] },
      ]),
      6 + 1 + 1 + 2 + 3 + 1 + 1,
    )
  })
})

describe('S11i: syncPoolGroupMemberCCVs (the crank)', () => {
  const op = POOL_GROUP_MEMBER_CCV_OPERATIONS.syncPoolGroupMemberCCVs
  /** The group, its record (SECURITY `[CCV]`), member 0 (`MINT`, group source) and its lane. */
  function crankAccounts(
    o: { flagged?: boolean; sections?: Buffer[]; refs?: number[]; ccvs?: PublicKey[] } = {},
  ) {
    const accounts = groupAccounts({ record: { ccvs: o.ccvs ?? [CCV] } })
    put(
      accounts,
      poolGroupPdas.groupMember(PROGRAM, MINT),
      memberData({ refs: o.refs ?? [0, 0, 0, 0, 0, 0], laneCount: 0 }),
    )
    put(accounts, STATE, stateWith(...(o.sections ?? [])))
    put(accounts, V2_ADDR, flaggedLane({ flagged: o.flagged ?? false }))
    return accounts
  }
  const params = { ...base(HOLDER), tokenAddresses: [MINT.toBase58()] }

  it('N3-1: an eligible lane off the copy is moved (back) on with its record', async () => {
    const r = await op.generate(chainOf(crankAccounts(), '2i-b3a'), params)
    const [ix] = programIxs(r)
    assert.equal(nameOf(ix!), 'syncMemberCcvs')
    assert.deepEqual(r.reflagged, [{ tokenAddress: MINT.toBase58(), remoteChainSelector: SEPOLIA }])
    const keys = ix!.keys.slice(5).map((k) => k.pubkey.toBase58())
    assert.deepEqual(keys, [
      GCP.toBase58(),
      poolGroupPdas.groupMember(PROGRAM, MINT).toBase58(),
      STATE.toBase58(),
      POOL_OWNER.toBase58(),
      V2_ADDR.toBase58(),
    ])
  })

  it('a flagged lane on its copy with nothing chain-specific: the default refresh only (no record, no lane)', async () => {
    // the record follows the group default (no CCVs): not chain-specific, no entry
    const r = await op.generate(
      chainOf(
        crankAccounts({
          flagged: true,
          ccvs: [],
          sections: [section(sectionBody({ sets: [ccvSet([])] }))],
        }),
        '2i-b3a',
      ),
      params,
    )
    const [ix] = programIxs(r)
    assert.equal(ix!.keys.length, 5 + 3)
    assert.deepEqual(r.reflagged, [])
  })

  it('lanesOff: the lane copy is synced first in the same transaction, then the bit with the record', async () => {
    const r = await op.generate(
      chainOf(crankAccounts({ flagged: true, sections: [section(sectionBody())] }), '2i-b3a'),
      { ...params, lanesOff: [{ tokenAddress: MINT.toBase58(), remoteChainSelector: SEPOLIA }] },
    )
    const ixs = programIxs(r)
    assert.deepEqual(ixs.map(nameOf), ['syncGroupCcvs', 'syncMemberCcvs'])
    const d = poolGroupsCoder.instruction.decode(ixs[1]!.data)!.data
    assert.equal(field(d, 'params', 'recordCount'), 1)
    assert.equal(bigField(field(d, 'params', 'members', '0', 'lanesOff')), 1n)
    await assert.rejects(
      op.generate(chainOf(crankAccounts(), '2i-b3a'), {
        ...params,
        lanesOff: [{ tokenAddress: MINT.toBase58(), remoteChainSelector: SEPOLIA }],
      }),
      /not on the mint copy/,
    )
  })

  it('a member assigned another source is refused (MintCcvCopyWrongSource); before b3a the stage refuses', async () => {
    await assert.rejects(
      op.generate(chainOf(crankAccounts({ refs: [0, 0, 0, 4, 0, 0] }), '2i-b3a'), params),
      (e) => e instanceof CCTParamsInvalidError && /MintCcvCopyWrongSource/.test(e.message),
    )
    await assert.rejects(
      op.generate(chainOf(crankAccounts(), '2i-b2'), params),
      CCTOperationUnsupportedError,
    )
  })

  it('getPoolGroup2iState-style facts: the owner, the rent note', async () => {
    const r = await op.generate(chainOf(crankAccounts(), '2i-b3a'), params)
    assert.match(r.rentNote, /payer/)
    assert.deepEqual(r.members, [MINT.toBase58()])
  })
})

const chainV2 = (c: bigint) => deriveTokenPoolChainConfigV2Pda(PROGRAM, c, MINT)
