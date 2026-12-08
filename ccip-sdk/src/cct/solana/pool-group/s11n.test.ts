/**
 * SDK S11 phase 3, program 2i-c (`7915cf6`): the receive decimals rule (UD-4 revised: empty pool
 * data converts with the local decimals on a linked lane, the stored ones on a standard lane; a
 * linked inbound-threshold lane refuses it when they differ), its lane-check finding, and the test
 * engine's 2i-c IDL (UD-1: `amountPostFee`, `postFeeCap`, `PostFeeCapExceeded`).
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { BN, BorshCoder } from '@coral-xyz/anchor'
import { PublicKey } from '@solana/web3.js'

import '../../../all-chains.ts'
import {
  POLICY3,
  RECORD3,
  chainOf,
  groupAccounts,
  memberData,
  policyData,
  put,
  recordData,
} from './__tests__/b1-fixtures.ts'
import { IDL as ENGINE_IDL } from './__tests__/test-policy-engine-idl.ts'
import { LANE_LINKED_MARKER, poolGroupPdas } from './accounts.ts'
import { typeBit } from './decode.ts'
import {
  CCV,
  GCP,
  GROUP,
  MINT,
  PROGRAM,
  SEPOLIA,
  chainConfigData,
  chainConfigV2Data,
  chainWith,
  groupChainData,
  lane,
} from './fixtures.test.helpers.ts'
import {
  emptyPoolDataRefusal,
  isUnread,
  laneReceiveDecimals,
  readPoolGroupLaneState,
} from './lane.ts'
import { GetPoolGroupLaneRecordLevels } from './operations/record-levels.ts'

/** A lane of `MINT` (9 decimals; stored remote decimals 18), SECURITY from `security`, with or without an inbound threshold. */
async function stateOf(o: {
  linked: boolean
  security?: 0 | 1
  threshold?: boolean
  inbound?: PublicKey[]
}) {
  const accounts = lane({
    cc: chainConfigData(o.linked ? LANE_LINKED_MARKER : undefined),
    v2: o.linked
      ? chainConfigV2Data({
          group: GROUP,
          sources: [1, 1, 1, o.security ?? 0],
          rev1: { remotePool: 1, destOverhead: 1 },
          ...(o.threshold && {
            thresholds: { amount: 1_000n, outbound: [CCV], inbound: o.inbound ?? [CCV] },
          }),
        })
      : chainConfigV2Data(),
    extra: [[GCP, groupChainData({})]],
  })
  const s = await readPoolGroupLaneState(chainWith(accounts).connection, PROGRAM, MINT, SEPOLIA)
  assert.ok(s && !isUnread(s))
  return s
}

describe('S11n: 2i-c UD-4 revised, the receive decimals', () => {
  it('a standard lane keeps the stored remote decimals for empty pool data, under equality', async () => {
    assert.deepEqual(laneReceiveDecimals(await stateOf({ linked: false })), {
      rule: 'equal',
      storedRemoteDecimals: 18,
      emptyDataDecimals: 18,
      emptyDataRefused: false,
    })
  })

  it('a linked lane converts with the reported decimals; empty data with the local ones (nothing converted)', async () => {
    assert.deepEqual(laneReceiveDecimals(await stateOf({ linked: true })), {
      rule: 'fromPoolData',
      storedRemoteDecimals: 18,
      emptyDataDecimals: 9,
      emptyDataRefused: false,
    })
  })

  it('a linked inline inbound-threshold lane with local != stored refuses empty data; from a record it does not', async () => {
    const threshold = laneReceiveDecimals(await stateOf({ linked: true, threshold: true }))
    assert.ok(!isUnread(threshold))
    assert.equal(threshold.rule, 'equal')
    assert.equal(threshold.emptyDataRefused, true)
    // recheck F-n1: a threshold amount with no inbound threshold CCVs applies no inbound threshold
    const outboundOnly = laneReceiveDecimals(
      await stateOf({ linked: true, threshold: true, inbound: [] }),
    )
    assert.ok(!isUnread(outboundOnly))
    assert.equal(outboundOnly.rule, 'fromPoolData')
    assert.equal(outboundOnly.emptyDataRefused, false)
    // SECURITY from the group record: get_required_ccvs answers from the copy, no threshold
    const record = laneReceiveDecimals(
      await stateOf({ linked: true, security: 1, threshold: true }),
    )
    assert.ok(!isUnread(record))
    assert.equal(record.rule, 'fromPoolData')
    assert.equal(record.emptyDataRefused, false)
  })
})

describe('S11n: 2i-c UD-1, the test engine IDL at 7915cf6', () => {
  it('a scoped CheckTransferParams ends with policy (33 bytes) then amountPostFee (Some: 9 bytes)', () => {
    const coder = new BorshCoder(ENGINE_IDL)
    const bytes = Buffer.from(
      coder.types.encode('CheckTransferParams', {
        group: GROUP,
        direction: 0,
        mint: MINT,
        remoteChainSelector: new BN(SEPOLIA.toString()),
        localParty: PublicKey.default,
        remoteParty: Buffer.alloc(20),
        amount: new BN(5_000),
        finality: { flags: 0, blockDepth: 0 },
        data: Buffer.alloc(0),
        policy: PublicKey.default,
        amountPostFee: new BN(4_950),
      }),
    )
    const tail = bytes.subarray(-9)
    assert.equal(tail[0], 1)
    assert.equal(tail.readBigUInt64LE(1), 4_950n)
    assert.equal(bytes[bytes.length - 9 - 33], 1, 'policy is Some just before')
    const rulesExt = ENGINE_IDL.types.find((t) => t.name === 'RulesExt')
    assert.equal(
      rulesExt?.type.kind === 'struct' ? rulesExt.type.fields.at(-1)?.name : undefined,
      'postFeeCap',
    )
    assert.equal(ENGINE_IDL.errors.find((e) => e.name === 'PostFeeCapExceeded')?.code, 6015)
  })
})

describe('S11n: EMPTY_POOL_DATA_REFUSED', () => {
  it('reported on an inline inbound-threshold lane whose mint decimals (9) differ from the stored (18)', async () => {
    const threshold = laneReceiveDecimals(await stateOf({ linked: true, threshold: true }))
    assert.ok(!isUnread(threshold))
    assert.match(emptyPoolDataRefusal(threshold) ?? '', /ConfigAndRemotePoolDisagreeOnDecimals/)
    const plain = laneReceiveDecimals(await stateOf({ linked: true }))
    assert.ok(!isUnread(plain))
    assert.equal(emptyPoolDataRefusal(plain), null)
  })
})

describe('S11n: getPoolGroupLaneRecordLevels (2i-c G14, the getLaneRecordLevelBatch analog)', () => {
  const op = new GetPoolGroupLaneRecordLevels()
  const params = {
    poolProgramAddress: PROGRAM.toBase58(),
    poolGroupAddress: GROUP.toBase58(),
    lanes: [{ tokenAddress: MINT.toBase58(), remoteChainSelector: SEPOLIA }],
  }
  /** refs in PolicyType order (CONNECTION, FEE, RATE_LIMIT, SECURITY, REMOTE_POOL, DEST_OVERHEAD), id + 1. */
  const accountsWith = (o: {
    refs?: number[]
    record?: Parameters<typeof groupChainData>[0] | null
    named?: boolean
    lane?: Buffer
  }) => {
    const accounts = groupAccounts(o.record === null ? {} : { record: o.record ?? {} })
    if (o.record === null) accounts.delete(GCP.toBase58())
    put(
      accounts,
      poolGroupPdas.groupMember(PROGRAM, MINT),
      memberData({ refs: o.refs ?? [0, 0, 0, 0, 0, 0] }),
    )
    if (o.named) {
      put(accounts, POLICY3, policyData(['fee']))
      put(accounts, RECORD3, recordData())
    }
    if (o.lane) {
      for (const [k, v] of lane({ cc: chainConfigData(LANE_LINKED_MARKER), v2: o.lane }))
        accounts.set(k, v)
    }
    return accounts
  }
  const read = async (accounts: ReturnType<typeof groupAccounts>) => {
    const [r] = await op.query(chainOf(accounts, '2i-b3a'), params)
    return r!
  }

  it('before the lane opens, from the member assignment: the group record (chain or default) per type', async () => {
    const fee = typeBit('fee')
    const r = await read(accountsWith({ record: { inherits: fee, longFee: true } }))
    assert.equal(r.linked, false)
    assert.equal(r.member, true)
    assert.equal(r.levels.fee, 'policy-default')
    assert.equal(r.levels.connection, 'policy-chain')
    assert.deepEqual(r.sources.fee, { kind: 'default' })
    // the default holds no enabled fee: refused at send
    assert.ok(r.unusable.some((u) => u.recordType === 'fee' && /LaneFeeNotFound/.test(u.reason)))
    assert.ok(!r.unusable.some((u) => u.recordType === 'remotePool'))
    const noPools = await read(accountsWith({ record: { longFee: true, remotePools: [] } }))
    assert.deepEqual(
      noPools.unusable.map((u) => u.recordType),
      ['remotePool'],
    )
  })

  it('a named FEE assignment: its record (policy 3) or none when the record is missing', async () => {
    const withRecord = await read(accountsWith({ refs: [0, 4, 0, 0, 0, 0], named: true }))
    assert.equal(withRecord.levels.fee, 'policy-chain')
    assert.deepEqual(withRecord.sources.fee, { kind: 'policy', policyId: 3 })
    assert.equal(withRecord.levels.connection, 'policy-chain')
    // the policy exists, its record for the chain does not (PolicyRecordMissing at send)
    const noRecord = accountsWith({ refs: [0, 4, 0, 0, 0, 0] })
    put(noRecord, POLICY3, policyData(['fee']))
    const missing = await read(noRecord)
    assert.equal(missing.levels.fee, 'none')
    assert.equal(missing.sources.fee, null)
  })

  it('recheck F-m1: no group chain record: a named type is none and unusable (GroupChainPolicyMissing)', async () => {
    const r = await read(accountsWith({ record: null, refs: [0, 4, 0, 0, 0, 0], named: true }))
    assert.equal(r.levels.fee, 'none')
    assert.deepEqual(r.sources.fee, { kind: 'policy', policyId: 3 })
    const fee = r.unusable.find((u) => u.recordType === 'fee')
    assert.match(fee?.reason ?? '', /GroupChainPolicyMissing/)
    // the group-sourced types have nothing to report beyond none
    assert.ok(!r.unusable.some((u) => u.recordType === 'connection'))
  })

  it('recheck F-n2: a named record that does not carry the type resolves to none', async () => {
    const accounts = accountsWith({ refs: [0, 0, 4, 0, 0, 0] })
    put(accounts, POLICY3, policyData(['fee', 'rateLimit']))
    put(accounts, RECORD3, recordData({ classes: typeBit('fee') }))
    const r = await read(accounts)
    assert.equal(r.levels.rateLimit, 'none')
    assert.equal(r.sources.rateLimit, null)
  })

  it('no group chain record: every type none', async () => {
    const r = await read(accountsWith({ record: null }))
    assert.equal(r.groupRecord, false)
    assert.ok(Object.values(r.levels).every((l) => l === 'none'))
  })

  it('a linked lane resolves through its own sources: SECURITY inline', async () => {
    const r = await read(
      accountsWith({
        lane: chainConfigV2Data({
          group: GROUP,
          sources: [1, 1, 1, 0],
          rev1: { remotePool: 1, destOverhead: 1 },
        }),
      }),
    )
    assert.equal(r.linked, true)
    assert.equal(r.levels.security, 'inline')
    assert.deepEqual(r.sources.security, { kind: 'inline' })
    assert.equal(r.levels.fee, 'policy-chain')
  })
})
