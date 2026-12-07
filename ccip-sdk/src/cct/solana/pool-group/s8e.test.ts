/**
 * S8e units: the review fixes of S8d (M-C inline limits on fix-first, M-D the record-table hint, minors
 * 1-4, 7) and the S8c m5/m6 units, with the parity status and migration planner's pure halves.
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { BN } from '@coral-xyz/anchor'
import {
  type Connection,
  type PublicKey,
  type VersionedTransaction,
  Keypair,
  SolanaJSONRPCError,
  TransactionInstruction,
} from '@solana/web3.js'
import { sha256, toUtf8Bytes } from 'ethers'

import '../../../index.ts'
import { CCTParamsInvalidError } from '../../errors.ts'
import {
  type PoolGroupClassSourceByte,
  type PoolGroupLaneExt,
  LANE_EXT_2I_UNSET,
} from './accounts.ts'
import { GROUP, PROGRAM, SEPOLIA, hex } from './fixtures.test.helpers.ts'
import { type PoolGroupLaneState, laneFailsClosed } from './lane.ts'
import { overheadDriftReason, predictLaneConversion } from './operations/migration.ts'
import { flaggedRecordRemovals } from './operations/parity-guards.ts'
import { takenPausedMints } from './operations/token-pause.ts'
import { sealedLaneKeys } from './operations/write-common.ts'
import { packPoolGroupTransactions, recordTableHint } from './packer.ts'
import { bindingMembers, scaleAmount, strandedInlineLimits } from './planners/bind-decimals.ts'
import type { PlannerContext } from './planners/context.ts'
import { parseParity, wholeSetWriterFits } from './planners/parity-migration.ts'
import { convertedLaneState } from './planners/parity-status.ts'
import { POOL_GROUP_PARITY_MIGRATION_STEPS } from './planners/types.ts'

const silent = { debug() {}, info() {}, warn() {}, error() {} }
const PAYER = Keypair.generate().publicKey
const inline: PoolGroupClassSourceByte = { kind: 'inline' }
const dflt: PoolGroupClassSourceByte = { kind: 'default' }

function ext(over: Partial<PoolGroupLaneExt> = {}): PoolGroupLaneExt {
  return {
    extRevision: 1,
    typeSource: {
      connection: inline,
      remotePool: inline,
      rateLimit: inline,
      fee: inline,
      destOverhead: inline,
      security: inline,
    },
    trustedPoolsSource: null,
    ownPoolLegacy: 0,
    ownPoolCopied: 0,
    rateLimitProofSession: 0,
    ftfOverridePaidByLane: false,
    memberCounted: false,
    ...LANE_EXT_2I_UNSET,
    inlineHook: null,
    poolGroupAddress: GROUP.toBase58(),
    classSource: { connection: inline, fee: inline, rateLimit: inline, security: inline },
    policySlots: [null, null, null, null],
    pausedOutbound: false,
    pausedInbound: false,
    poolDataFormat: 'long',
    ccvEpoch: 0n,
    groupDriven: false,
    memberIndex: 0,
    uid: null,
    ccvPending: null,
    ...over,
  }
}

const cfg = (enabled: boolean, capacity: bigint, rate: bigint) => ({
  enabled,
  capacity: new BN(capacity.toString()),
  rate: new BN(rate.toString()),
})
const feeCfg = (isEnabled: boolean, destBytesOverhead: number) => ({
  destGasOverhead: 200_000,
  destBytesOverhead,
  finalityFee: 0,
  fastFinalityFee: 0,
  finalityBpsFee: 10,
  fastFinalityBpsFee: 10,
  isEnabled,
})

/** A linked lane whose RATE_LIMIT and DestOverhead come from the group record. */
function laneState(input: {
  ext: PoolGroupLaneExt
  decimals?: number
  record?: { outbound: ReturnType<typeof cfg>; inbound: ReturnType<typeof cfg> }
  inlineOut?: ReturnType<typeof cfg>
  inlineIn?: ReturnType<typeof cfg>
  fee?: ReturnType<typeof feeCfg>
}): PoolGroupLaneState {
  const off = cfg(false, 0n, 0n)
  const record = {
    policy: {
      connection: { remotePools: [], poolDataFormat: { long: {} } },
      fee: { tokenTransferFeeConfig: input.fee ?? feeCfg(true, 192) },
      rateLimit: {
        outbound: input.record?.outbound ?? off,
        inbound: input.record?.inbound ?? off,
        ftfOutbound: off,
        ftfInbound: off,
      },
    },
  }
  return {
    program: PROGRAM,
    mint: Keypair.generate().publicKey,
    selector: SEPOLIA,
    ext: input.ext,
    named: new Map(),
    token: { decimals: input.decimals ?? 9, pause: null },
    groupChain: { record },
    chainConfig: {
      base: {
        outboundRateLimit: { cfg: input.inlineOut ?? off },
        inboundRateLimit: { cfg: input.inlineIn ?? off },
        remote: { poolAddresses: [] },
      },
    },
  } as unknown as PoolGroupLaneState
}

describe('S8e review M-C: fix-first shows and keeps the moved lanes limits', () => {
  it('scaleAmount moves an amount between decimals (floor)', () => {
    assert.equal(scaleAmount(1_000_000_000n, 9, 6), 1_000_000n)
    assert.equal(scaleAmount(1_000_000n, 6, 9), 1_000_000_000n)
    assert.equal(scaleAmount(1_999n, 9, 6), 1n)
    assert.equal(scaleAmount(5n, 9, 9), 5n)
  })
  it('review S8e M3: by default the raw record limit (what the lane has now) is written; scaled is opt-in', () => {
    const state = laneState({
      ext: ext({ typeSource: { ...ext().typeSource, rateLimit: dflt } }),
      decimals: 6,
      record: {
        outbound: cfg(true, 1_000_000_000_000n, 1_000_000_000n),
        inbound: cfg(true, 2_000_000_000_000n, 2_000_000_000n),
      },
      inlineIn: cfg(true, 2_000_000_000_000n, 2_000_000_000n),
    })
    const [out, inb] = strandedInlineLimits(state, 9)
    assert.equal(out!.action, 'write')
    assert.deepEqual(out!.target, {
      enabled: true,
      capacity: 1_000_000_000_000n,
      rate: 1_000_000_000n,
    })
    assert.equal(out!.loosens, false)
    assert.equal(inb!.action, 'keep', 'the stored inbound equals the raw record limit')
    // scaled down (6 < 9): tighter, never a loosening; the stored inbound now differs
    const [sOut, sIn] = strandedInlineLimits(state, 9, true)
    assert.deepEqual(sOut!.target, { enabled: true, capacity: 1_000_000_000n, rate: 1_000_000n })
    assert.equal(sOut!.loosens, false)
    assert.equal(sIn!.action, 'write')
  })
  it('review S8e M3: scaling up (a mint with more decimals than the binding) is flagged as a loosening; a floor to 0 shows', () => {
    const up = laneState({
      ext: ext({ typeSource: { ...ext().typeSource, rateLimit: dflt } }),
      decimals: 18,
      record: { outbound: cfg(true, 1_000n, 1n), inbound: cfg(false, 0n, 0n) },
    })
    const [out] = strandedInlineLimits(up, 9, true)
    assert.deepEqual(out!.target, {
      enabled: true,
      capacity: 1_000_000_000_000n,
      rate: 1_000_000_000n,
    })
    assert.equal(out!.loosens, true)
    assert.equal(strandedInlineLimits(up, 9)[0]!.loosens, false, 'raw never loosens')
    const down = laneState({
      ext: ext({ typeSource: { ...ext().typeSource, rateLimit: dflt } }),
      decimals: 0,
      record: { outbound: cfg(true, 5_000_000_000n, 100n), inbound: cfg(false, 0n, 0n) },
    })
    const [floored] = strandedInlineLimits(down, 9, true)
    assert.deepEqual(floored!.target, { enabled: true, capacity: 5n, rate: 0n })
  })
  it('another stored limit under a record limit is overwritten with the record limit; a stored limit where the record does not limit is warned', () => {
    const other = strandedInlineLimits(
      laneState({
        ext: ext({ typeSource: { ...ext().typeSource, rateLimit: dflt } }),
        decimals: 6,
        record: { outbound: cfg(true, 10n, 1n), inbound: cfg(false, 0n, 0n) },
        inlineOut: cfg(true, 99n, 9n),
        inlineIn: cfg(true, 7n, 1n),
      }),
      6,
    )
    assert.deepEqual(
      other.map((l) => l.action),
      ['write', 'warn'],
    )
  })
  it('a lane with RATE_LIMIT inline already has nothing to move', () => {
    assert.deepEqual(strandedInlineLimits(laneState({ ext: ext() }), 9), [])
  })
})

describe('S8e review minor 4: a lane whose mint decimals cannot be read is never counted', () => {
  it('bindingMembers refuses it instead of a -1 decimals', () => {
    const s = laneState({ ext: ext() })
    delete s.token
    assert.throws(
      () => bindingMembers([s], GROUP.toBase58(), null),
      (e: unknown) =>
        e instanceof CCTParamsInvalidError && /decimals .* are unknown/.test(e.message),
    )
  })
})

describe('S8e review minor 1: the R5 overhead drift (validate_pool_data_fee on the new demand)', () => {
  const rev0 = (over: Partial<PoolGroupLaneExt> = {}) =>
    ext({
      extRevision: 0,
      typeSource: { ...ext().typeSource, connection: dflt, remotePool: dflt, destOverhead: dflt },
      ...over,
    })
  const own = [Buffer.from(hex(`0x${'11'.repeat(20)}`))]
  const long = { poolDataFormat: { long: {} }, remotePools: [] }
  const legacy = { poolDataFormat: { legacy32: {} }, remotePools: [] }
  const caseTwo = predictLaneConversion(own, { remotePools: [] })
  it('a case (ii) lane converting to long data on a record with 32 destination bytes drifts', () => {
    assert.ok('case' in caseTwo && caseTwo.case === 'recordWithCopiedPools')
    const drift = overheadDriftReason(
      laneState({ ext: rev0(), fee: feeCfg(true, 32) }),
      caseTwo,
      long as never,
    )
    assert.match(drift ?? '', /32 destination bytes, below 192.*R5/)
    assert.match(
      overheadDriftReason(
        laneState({ ext: rev0(), fee: feeCfg(false, 192) }),
        caseTwo,
        long as never,
      ) ?? '',
      /fee is disabled/,
    )
  })
  it('covered, legacy, UID, inline DestOverhead or another case: no drift', () => {
    assert.equal(overheadDriftReason(laneState({ ext: rev0() }), caseTwo, long as never), null)
    assert.equal(
      overheadDriftReason(
        laneState({ ext: rev0(), fee: feeCfg(true, 32) }),
        caseTwo,
        legacy as never,
      ),
      null,
    )
    assert.equal(
      overheadDriftReason(
        laneState({ ext: rev0({ uid: `0x${'00'.repeat(32)}` }), fee: feeCfg(true, 32) }),
        caseTwo,
        long as never,
      ),
      null,
    )
    assert.equal(
      overheadDriftReason(
        laneState({
          ext: rev0({ typeSource: { ...rev0().typeSource, destOverhead: inline } }),
          fee: feeCfg(true, 32),
        }),
        caseTwo,
        long as never,
      ),
      null,
    )
    const caseOne = predictLaneConversion(own, null)
    assert.equal(
      overheadDriftReason(laneState({ ext: rev0(), fee: feeCfg(true, 32) }), caseOne, null),
      null,
    )
  })
})

describe('S8e review minor 3: acknowledgement lists sealed for the proposal re-check', () => {
  it('sealedLaneKeys reads mint:selector ids back; anything else is no lane', () => {
    const mint = Keypair.generate().publicKey.toBase58()
    assert.deepEqual(sealedLaneKeys([`${mint}:${SEPOLIA}`]), [
      { tokenAddress: mint, remoteChainSelector: SEPOLIA },
    ])
    assert.deepEqual(sealedLaneKeys(null), [])
    assert.deepEqual(sealedLaneKeys([1, 'x', `${mint}:abc`]), [])
  })
})

// ─── packer (M-D, minor 7) ──────────────────────────────────────────────────────────────────

const ixNamed = (name: string, accounts: number, bytes = 16) =>
  new TransactionInstruction({
    programId: PROGRAM,
    keys: [
      { pubkey: PAYER, isSigner: true, isWritable: true },
      ...Array.from({ length: accounts }, () => ({
        pubkey: Keypair.generate().publicKey,
        isSigner: false,
        isWritable: true,
      })),
    ],
    data: Buffer.concat([
      Buffer.from(sha256(toUtf8Bytes(`global:${name}`)).slice(2, 18), 'hex'),
      Buffer.alloc(bytes),
    ]),
  })

function connection(units: number) {
  const conn = {
    simulateTransaction: async (tx: VersionedTransaction) => {
      const own = tx.message.compiledInstructions.filter((ix) =>
        tx.message.staticAccountKeys[ix.programIdIndex]!.equals(PROGRAM),
      ).length
      return {
        context: { slot: 1 },
        value: { err: null, logs: [], unitsConsumed: own * units, returnData: null },
      }
    },
    getRecentPrioritizationFees: async () => [],
    getSlot: async () => 100,
    getAddressLookupTable: async () => ({ context: { slot: 1 }, value: null }),
    getMultipleAccountsInfo: async (keys: PublicKey[]) => keys.map(() => null),
  }
  return { connection: conn as unknown as Connection, logger: silent }
}

describe('S8e review M-D and minor 7: whole-set writers in the packer', () => {
  it('a 24-record cutover in Squads mode does not fit alone and names the record lookup table', async () => {
    // group, 24 chain records, authority, event authority, program
    const item = { tokenAddresses: [], instructions: [ixNamed('set_parity_cutover', 27)] }
    await assert.rejects(
      packPoolGroupTransactions({
        operation: 'test',
        chain: connection(10_000),
        payer: PAYER,
        items: [item],
        budget: { executor: 'squads-v4' },
      }),
      (e: unknown) =>
        e instanceof CCTParamsInvalidError &&
        /does not fit a transaction alone/.test(e.message) &&
        /lookup table/.test(e.message),
    )
  })
  it('the hint is for whole-set writers only', () => {
    assert.match(recordTableHint([ixNamed('migrate_records', 1)]), /lookup table/)
    assert.equal(recordTableHint([ixNamed('migrate_lanes', 1)]), '')
  })
  it('walletMayAddComputeBudget compares the required limit (sim + 50k), not the simulated CU', async () => {
    const pack = (units: number) =>
      packPoolGroupTransactions({
        operation: 'test',
        chain: connection(units),
        payer: PAYER,
        items: [{ tokenAddresses: [], instructions: [ixNamed('set_parity_cutover', 3)] }],
        budget: { walletMayAddComputeBudget: true },
      })
    // 160k simulated: the limit is 210k, above the 200k a wallet may leave
    await assert.rejects(pack(160_000), /needs a 210000 CU limit \(simulated at 160000 CU\)/)
    const ok = await pack(140_000)
    assert.equal(ok.transactions[0]!.computeUnitLimit, 190_000)
  })
})

// ─── S8c m5, m6 ─────────────────────────────────────────────────────────────────────────────

describe('S8c m5: a co-signed take of another group’s paused slot is found', () => {
  const owner = Keypair.generate().publicKey
  const other = Keypair.generate().publicKey.toBase58()
  const ours = GROUP.toBase58()
  const facts = (held: { group: string; flags: [boolean, boolean] } | null, o = owner) => ({
    owner: o,
    held,
  })
  it('only a co-signed mint whose slot another group holds paused', () => {
    const takes = [
      facts({ group: other, flags: [true, false] }),
      facts({ group: other, flags: [false, false] }),
      facts({ group: ours, flags: [true, true] }),
      facts(null),
      facts({ group: other, flags: [false, true] }, Keypair.generate().publicKey),
    ]
    assert.deepEqual(takenPausedMints(takes, [owner], ours), [takes[0]])
    assert.deepEqual(takenPausedMints(takes, [], ours), [])
  })
})

describe('S8c m6: a RemotePool record write that removes any pool looks for converted copies', () => {
  const pool = (n: number) => ({
    address: { address: hex(`0x${n.toString(16).padStart(40, '0')}`) },
    allowLegacyPoolData: false,
  })
  const stored = { connection: { remotePools: [pool(1), pool(2)] } }
  let listed = 0
  const chain = {
    logger: silent,
    connection: {
      getProgramAccounts: async () => {
        listed++
        throw new SolanaJSONRPCError({ code: -32010, message: 'refused' }, 'refused')
      },
    },
  }
  it('no removal: nothing read', async () => {
    const r = await flaggedRecordRemovals(
      'test',
      chain as never,
      PROGRAM,
      GROUP,
      SEPOLIA,
      stored as never,
      {
        remotePool: [{ remotePools: [pool(1).address, pool(2).address] }],
      } as never,
    )
    assert.deepEqual(r.findings, [])
    assert.equal(listed, 0)
  })
  it('a removal of an unflagged pool still lists the lanes (the flag may be cleared already)', async () => {
    const r = await flaggedRecordRemovals(
      'test',
      chain as never,
      PROGRAM,
      GROUP,
      SEPOLIA,
      stored as never,
      { remotePool: [{ remotePools: [pool(1).address] }] } as never,
    )
    assert.equal(listed, 1)
    assert.equal(r.findings[0]?.check, 'REMOTE_LANE_MISMATCH')
  })
})

describe('S8e migration planner: pure rules', () => {
  it('the step tuple keeps the design order (§2.7.2), the binding before and after the lanes', () => {
    const at = (n: (typeof POOL_GROUP_PARITY_MIGRATION_STEPS)[number]) =>
      POOL_GROUP_PARITY_MIGRATION_STEPS.indexOf(n)
    assert.ok(at('awaitProgramUpgrade') < at('migratePoolGroup'))
    assert.ok(at('migratePoolGroupRecords') < at('bindUniformTargets'))
    assert.ok(at('bindUniformTargets') < at('initPoolGroupLaneFtfBuckets'))
    assert.ok(at('resetPoolGroupLaneBuckets') < at('migratePoolGroupLanes'))
    assert.ok(at('migratePoolGroupLanes') < at('bindMixedTargets'))
    assert.ok(at('postCheck') < at('setPoolGroupParityCutover'))
    assert.ok(at('setPoolGroupParityCutover') < at('clearPoolGroupRecordLegacyPools'))
  })
  it('review S8e minor 1: the record table follows the packer fit of a whole-set writer, not a key count', async () => {
    const ctx = (budget?: PlannerContext['budget']) =>
      ({
        operation: 'test',
        chain: { connection: {}, logger: silent },
        ref: { program: PROGRAM, group: GROUP },
        payer: PAYER.toBase58(),
        actor: PAYER.toBase58(),
        landed: new Set<string>(),
        runId: 'r',
        squads: budget?.executor === 'squads-v4',
        ...(budget && { budget }),
      }) as unknown as PlannerContext
    const keys = (n: number) => Array.from({ length: n }, () => Keypair.generate().publicKey)
    // the group, 2 records, the event authority and the program: fits anywhere
    assert.equal(await wholeSetWriterFits(ctx(), keys(5)), true)
    assert.equal(await wholeSetWriterFits(ctx({ executor: 'squads-v4' }), keys(5)), true)
    // 24 chain records (28 keys): fits a wallet transaction, not a Squads vault message
    assert.equal(await wholeSetWriterFits(ctx(), keys(28)), true)
    assert.equal(await wholeSetWriterFits(ctx({ executor: 'squads-v4' }), keys(28)), false)
    // a reserved nonce and the wallet's own compute budget take room too
    let edge = 28
    while (await wholeSetWriterFits(ctx(), keys(edge + 1))) edge++
    assert.equal(await wholeSetWriterFits(ctx({ reserveDurableNonce: true }), keys(edge)), false)
    assert.equal(
      await wholeSetWriterFits(ctx({ walletMayAddComputeBudget: true }), keys(edge)),
      false,
    )
  })
  it('parseParity: cutover needs confirmIrreversible; lists and decimals checked before any RPC', () => {
    const base = { poolProgramAddress: PROGRAM.toBase58(), payer: PAYER.toBase58() }
    assert.throws(
      () => parseParity({ ...base, cutover: true }),
      (e: unknown) =>
        e instanceof CCTParamsInvalidError && e.context.param === 'confirmIrreversible',
    )
    assert.throws(
      () => parseParity({ ...base, bindingDecimals: { [GROUP.toBase58()]: { group: 300 } } }),
      CCTParamsInvalidError,
    )
    assert.throws(() => parseParity({ ...base, poolGroupAddresses: [] }), CCTParamsInvalidError)
    const ok = parseParity({ ...base, cutover: true, confirmIrreversible: true })
    assert.equal(ok.parsed.clearLegacyPools, true)
    assert.equal(parseParity(base).parsed.clearLegacyPools, false)
  })
})

describe('S8e pre-flight: G5 judged on the lane as migrate_lanes leaves it', () => {
  const rev0 = ext({
    extRevision: 0,
    typeSource: { ...ext().typeSource, connection: dflt, remotePool: dflt, rateLimit: inline },
  })
  const own = [Buffer.from(hex(`0x${'22'.repeat(20)}`))]
  it('a revision-0 lane with an inline fee disabled passes now and fails LaneFeeNotFound once converted', () => {
    const s = laneState({ ext: rev0 })
    ;(s as { v2: unknown }).v2 = {
      lane: {
        fee: {
          destGasOverhead: 200_000,
          destBytesOverhead: 192,
          finalityFeeUSDCents: 0,
          fastFinalityFeeUSDCents: 0,
          finalityTransferFeeBps: 0,
          fastFinalityTransferFeeBps: 0,
          isEnabled: false,
        },
      },
    }
    const now = laneFailsClosed(s)
    assert.ok(Array.isArray(now) && now.length === 0)
    const predicted = predictLaneConversion(own, { remotePools: [] })
    assert.ok('case' in predicted)
    const converted = convertedLaneState(s, predicted, { long: {} } as never)
    assert.equal(converted.ext!.extRevision, 1)
    assert.equal(converted.ext!.typeSource.remotePool.kind, 'inline')
    assert.deepEqual(converted.ext!.trustedPoolsSource, dflt)
    const fails = laneFailsClosed(converted)
    assert.ok(Array.isArray(fails))
    assert.equal(fails.length, 1)
    assert.equal(fails[0]!.code, 'LaneFeeNotFound')
    assert.deepEqual(fails[0]!.directions, ['outbound'])
  })
})
