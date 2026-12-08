/**
 * SDK S11 phase 3, b3a (the mint-level CCV copy, program `224494d`): the `State` sections and the
 * CCV section decoder, what a flagged lane is served, the CCV view's typed refusal (never "no
 * CCVs"), the transfer error order, the `sync_member_ccvs` builder, its batch rules, and the crank.
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { PublicKey } from '@solana/web3.js'

import '../../../all-chains.ts'
import { IDL as BASE_2I } from '../../../solana/idl/pool-groups-224494d/BASE_TOKEN_POOL.ts'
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
  boundState,
  chainOf,
  groupAccounts,
  key,
  memberData,
  nameOf,
  programIxs,
  put,
} from './__tests__/b1-fixtures.ts'
import { LANE_LINKED_MARKER, poolGroupPdas, poolGroupsCoder } from './accounts.ts'
import { typeBit } from './decode.ts'
import { encodePoolGroupSync } from './fence.ts'
import {
  CCV,
  GCP,
  GROUP,
  MINT,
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
  MINT_CCV_SECTION_MARKER,
  STATE_SECTION_HEADER_LEN,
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
  MEMBER_CCV_SLICE,
  POOL_GROUP_MEMBER_CCV_OPERATIONS,
  memberCcvHeapFits,
  memberCcvLocks,
  syncMemberCcvsInstruction,
} from './operations/member-ccvs.ts'
import { bigField, field } from './operations/write-common.ts'

const SYNC = poolGroupPdas.groupSync(PROGRAM, GROUP)
const OTHER = key(77)
const ccvSet = (outbound: PublicKey[], inbound: PublicKey[] = [], epoch = 1n) => ({
  current: { outbound, inbound, epoch: bn(epoch) },
  pending: null,
})

/** A `MintCcvSection` body: `sets` (the first the default), `chains` entries. */
function sectionBody(
  o: {
    source?: PublicKey
    sets?: ReturnType<typeof ccvSet>[]
    defaultSet?: number
    chains?: [bigint, number][]
  } = {},
) {
  return Buffer.from(
    poolGroupsCoder.types.encode('MintCcvSection', {
      version: 1,
      source: o.source ?? PublicKey.default,
      sets: o.sets ?? [ccvSet([CCV])],
      defaultSet: o.defaultSet ?? 0,
      chains: (o.chains ?? []).map(([c, set]) => ({ remoteChainSelector: bn(c), set })),
    }),
  )
}

/** A section header + body after the tail: marker, group, member index, length. */
function section(
  body: Buffer,
  o: { group?: PublicKey; memberIndex?: number; marker?: Buffer } = {},
) {
  const header = Buffer.alloc(STATE_SECTION_HEADER_LEN)
  ;(o.marker ?? MINT_CCV_SECTION_MARKER).copy(header, 0)
  ;(o.group ?? GROUP).toBuffer().copy(header, 8)
  header.writeUInt32LE(o.memberIndex ?? 0, 40)
  header.writeUInt16LE(body.length, 44)
  return Buffer.concat([header, body])
}

/** A bound `State` of `MINT` (member 0) followed by `sections`. */
const stateWith = (...sections: Buffer[]) => Buffer.concat([boundState(1), ...sections])
const STD_LEN = boundState(1).length - 64

/** A flagged (or not) hand-linked lane of `MINT` on Sepolia, every type from the group record. */
function flaggedLane(o: { flagged?: boolean; sources?: [number, number, number, number] } = {}) {
  const v2 = chainConfigV2Data({
    group: GROUP,
    sources: o.sources ?? [1, 1, 1, 1],
    counted: true,
    rev1: { remotePool: 1, destOverhead: 1 },
  })
  const at = chainConfigV2Data().length + 202
  if (o.flagged ?? true) v2.writeUInt8(v2.readUInt8(at) | (1 << 1), at)
  return v2
}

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

  it('the body: version 1, 1-8 sets, a default inside, chains sorted, no trailing byte', () => {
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
      sectionBody({ sets: Array.from({ length: 9 }, () => ccvSet([])) }),
    ]
    for (const body of bad) {
      const r = decodeMintCcvSection(body)
      assert.ok(isMintCcvFailure(r) && r.code === 'InvalidStateLayout')
    }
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
    assert.ok(
      memberCcvHeapFits(
        1,
        Array.from({ length: 18 }, () => small),
      ),
    )
    const t6 = { lanes: 0, bodyLength: 7_751, entries: 7, sets: 8 }
    assert.ok(memberCcvHeapFits(0, [t6, t6]))
    assert.ok(!memberCcvHeapFits(0, [t6, t6, t6]))
    const at256 = (n: number) => ({ lanes: n, bodyLength: 2_476, entries: 256, sets: 2 })
    // the estimate is conservative: at 256 entries it packs half a measured page; a lone slice
    // (6 records and lanes, R.4) is always tried and the simulation decides
    assert.ok(memberCcvHeapFits(3, [at256(3)], 256))
    assert.ok(!memberCcvHeapFits(12, [at256(12)], 256))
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
