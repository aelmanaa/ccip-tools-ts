/**
 * SDK S11 phase 3, b2 (fenced groups, program `224494d`): the `2i-b2` stage, the `GroupSync`
 * decoder and session rules, the fence and page builders and ops, and each group-wide writer's
 * account convention on a fenced group, on coder-built fixtures.
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { type AccountMeta, PublicKey, TransactionInstruction } from '@solana/web3.js'

import '../../../all-chains.ts'
import { IDL as BASE_2I } from '../../../solana/idl/pool-groups-224494d/BASE_TOKEN_POOL.ts'
import { simulateTransaction } from '../../../solana/utils.ts'
import {
  CCTDataDecodeError,
  CCTOperationUnsupportedError,
  CCTParamsInvalidError,
} from '../../errors.ts'
import {
  HOLDER,
  OWNER,
  POLICY3,
  RECORD3,
  base,
  chainOf,
  groupAccounts,
  key,
  nameOf,
  policyData,
  programIxs,
  put,
} from './__tests__/b1-fixtures.ts'
import {
  LANE_LINKED_MARKER,
  poolGroupAccountLenForChains,
  poolGroupChainCapacity,
  poolGroupGrowthLen,
  poolGroupPdas,
  poolGroupsCoder,
} from './accounts.ts'
import { typeBit } from './decode.ts'
import {
  type PoolGroupSyncSlot,
  GROUP_SYNC_DIRTY_FACTORY,
  GROUP_SYNC_DIRTY_RESET,
  GROUP_SYNC_LEN,
  counterHookMetas,
  decodePoolGroupSync,
  encodePoolGroupSync,
  fencedRecordMetas,
  flagWriterMetas,
  foldGroupSync,
  groupSyncCopyPending,
  groupSyncPages,
  groupSyncRecordSecurityStale,
  groupSyncRecordStale,
  groupSyncResetPending,
  groupSyncSecurityWritePending,
  groupSyncSlotFor,
  isSyncGroupRecordsInstruction,
  requireBindingTargetOpen,
  requireChainRoom,
} from './fence.ts'
import {
  GCP,
  GROUP,
  MINT,
  NOW,
  PROGRAM,
  SEPOLIA,
  account,
  bn,
  chainConfigData,
  chainConfigV2Data,
  chainWith,
  encodeType,
  groupChainData,
  lane,
} from './fixtures.test.helpers.ts'
import { laneSendFootprint } from './lane-hooks.ts'
import { isUnread, laneFailsClosed, lanePauses, readPoolGroupLaneState } from './lane.ts'
import { POOL_GROUP_BINDING_OPERATIONS } from './operations/binding.ts'
import { POOL_GROUP_CHAIN_OPERATIONS } from './operations/chains.ts'
import {
  GetPoolGroupSync,
  POOL_GROUP_FENCE_OPERATIONS,
  groupFenceInstruction,
  syncGroupRecordsInstruction,
} from './operations/group-sync.ts'
import { POOL_GROUP_LIFECYCLE_OPERATIONS } from './operations/lifecycle.ts'
import { POOL_GROUP_PAUSE_OPERATIONS } from './operations/pauses.ts'
import { POOL_GROUP_POLICY_OPERATIONS } from './operations/policies.ts'
import { POOL_GROUP_SECURITY_OPERATIONS } from './operations/security.ts'
import { isBatchTooHeavy } from './packer.ts'
import { POOL_GROUP_2I_WRITERS } from './planners/upgrade-status.ts'
import { POOL_GROUP_PROGRAM_ERROR_RECOVERY } from './program-errors.ts'
import { poolGroupProgramStage, stageAtLeast } from './program.ts'
import { GRANT_GATED_INSTRUCTIONS } from './role-grants.ts'

const SYNC = poolGroupPdas.groupSync(PROGRAM, GROUP)
const SECURITY = typeBit('security')
const RATE_LIMIT = typeBit('rateLimit')
const FEE = typeBit('fee')

type SlotInit = Partial<{
  active: boolean
  kind: number
  epoch: number
  dirtyTypes: number
  effectiveAt: bigint
  done: number
}>
const idlSlot = (s: SlotInit = {}) => ({
  active: s.active ?? false,
  kind: s.kind ?? 1,
  epoch: s.epoch ?? 0,
  dirtyTypes: s.dirtyTypes ?? 0,
  effectiveAt: bn(s.effectiveAt ?? 0n),
  done: s.done ?? 0,
})

/** A `GroupSync` of `GROUP` (b2 332 B), the group slot and up to four policy slots. */
function syncData(
  o: {
    paused?: boolean
    maxBpsFee?: number
    epochCounter?: number
    grace?: number
    group?: SlotInit
    policies?: { policy: PublicKey; slot: SlotInit; resetEpoch?: number; resetAt?: bigint }[]
  } = {},
) {
  const policies = [0, 1, 2, 3].map((i) => o.policies?.[i])
  return encodePoolGroupSync({
    version: 1,
    bump: 255,
    group: GROUP,
    paused: !!o.paused,
    parityCutover: false,
    maxBpsFee: o.maxBpsFee ?? 1000,
    epochCounter: o.epochCounter ?? 0,
    groupSlot: idlSlot(o.group),
    policySlots: policies.map((p) => ({
      slot: idlSlot(p?.slot),
      policy: p?.policy ?? PublicKey.default,
    })),
    graceSecs: o.grace ?? 120,
    resetAt: policies.map((p) => bn(p?.resetAt ?? 0n)),
    resetEpoch: policies.map((p) => p?.resetEpoch ?? 0),
    reserved: Array.from({ length: 12 }, () => 0),
  })
}

/** A fenced (or not) version-3 group with its Sepolia record and, when `sync`, its `GroupSync`. */
function fencedGroup(
  o: {
    fenced?: boolean
    sync?: Parameters<typeof syncData>[0] | null
    chains?: bigint[]
    record?: Parameters<typeof groupChainData>[0]
    patch?: (v: Record<string, unknown>) => void
    inline?: [string, PublicKey[]][]
  } = {},
) {
  const fenced = o.fenced ?? true
  const accounts = groupAccounts({
    inline: o.inline ?? [['CONFIG_ROLE', [HOLDER]]],
    record: { fenced, ...o.record },
    patch: (v) => {
      Object.assign(v.ext as object, { extRevision: 1, fenceFlags: fenced ? 1 : 0 })
      if (o.chains) v.chainSelectors = o.chains.map(bn)
      o.patch?.(v)
    },
  })
  if (o.sync !== null) put(accounts, SYNC, syncData(o.sync ?? {}))
  return accounts
}

const slot = (s: Partial<PoolGroupSyncSlot> = {}): PoolGroupSyncSlot => ({
  slot: 'group',
  policy: null,
  active: true,
  kind: 'default',
  epoch: 7,
  dirtyTypes: FEE,
  effectiveAt: 100n,
  done: 0,
  resetAt: 0n,
  resetEpoch: 0,
  ...s,
})

const isWritable = (metas: readonly Pick<AccountMeta, 'isWritable'>[]) =>
  metas.map((m) => m.isWritable)
const keys = (metas: readonly { pubkey: PublicKey }[]) => metas.map((m) => m.pubkey.toBase58())

describe('S11h: the 2i-b2 stage and the GroupSync account', () => {
  it('a b2 program is 2i-b2, b3a 2i-b3a; 2i-b1 is still 2i-b1', async () => {
    assert.equal(await poolGroupProgramStage(chainOf(new Map(), '2i-b1'), PROGRAM), '2i-b1')
    assert.equal(await poolGroupProgramStage(chainOf(new Map(), '2i-b2'), PROGRAM), '2i-b2')
    assert.equal(await poolGroupProgramStage(chainOf(new Map(), '2i-b3a'), PROGRAM), '2i-b3a')
    assert.ok(stageAtLeast('2i-b3a', '2i-b2') && !stageAtLeast('2i-b1', '2i-b2'))
  })

  it('a b2 write is refused on a 2i-b1 program before any account is built', async () => {
    const accounts = fencedGroup({ fenced: false, sync: null })
    await assert.rejects(
      POOL_GROUP_FENCE_OPERATIONS.setPoolGroupFence.generate(chainOf(accounts, '2i-b1'), {
        ...base(OWNER),
        action: 'createSync',
      }),
      (e) => e instanceof CCTOperationUnsupportedError && /2i-b2/.test(String(e.context.reason)),
    )
  })

  it('decodes a 332-byte GroupSync (grace at 268, reset_epoch) and refuses other bytes', () => {
    const data = syncData({
      grace: 600,
      epochCounter: 9,
      policies: [
        {
          policy: POLICY3,
          slot: { active: true, epoch: 9, dirtyTypes: GROUP_SYNC_DIRTY_RESET },
          resetEpoch: 8,
        },
      ],
    })
    assert.equal(data.length, GROUP_SYNC_LEN)
    assert.equal(data.readUInt32LE(268), 600)
    const s = decodePoolGroupSync(data, SYNC.toBase58())
    assert.equal(s.graceSecs, 600)
    assert.equal(s.group, GROUP.toBase58())
    assert.equal(s.policySlots[0]!.policy, POLICY3.toBase58())
    assert.equal(s.policySlots[0]!.resetEpoch, 8)
    assert.equal(s.policySlots[1]!.policy, null)
    assert.throws(() => decodePoolGroupSync(Buffer.alloc(332), 'x'))
    const v2 = Buffer.from(data)
    v2[8] = 2
    assert.throws(
      () => decodePoolGroupSync(v2, 'x'),
      (e) => e instanceof CCTDataDecodeError && /version 2/.test(String(e.context.reason)),
    )
  })
})

describe('S11h: the session rules (btp/group_sync.rs)', () => {
  it('record_stale: from effective_at, unstamped, for the dirty types the lane reads from it', () => {
    const s = slot({ dirtyTypes: FEE })
    assert.ok(
      groupSyncRecordStale(s, 100n, 6, FEE | RATE_LIMIT, FEE | RATE_LIMIT | SECURITY, false),
    )
    assert.ok(!groupSyncRecordStale(s, 99n, 6, FEE, FEE, false), 'before effective_at')
    assert.ok(!groupSyncRecordStale(s, 100n, 7, FEE, FEE, false), 'stamped')
    assert.ok(!groupSyncRecordStale(s, 100n, 6, RATE_LIMIT, FEE | RATE_LIMIT, false), 'detached')
    assert.ok(!groupSyncRecordStale(s, 100n, 6, FEE, RATE_LIMIT | SECURITY, false), 'not read')
    const reset = slot({ dirtyTypes: GROUP_SYNC_DIRTY_RESET, effectiveAt: 0n })
    assert.ok(
      groupSyncRecordStale(reset, 0n, 0, 0, SECURITY, false),
      'a reset: every SECURITY supplier',
    )
    const factory = slot({ dirtyTypes: GROUP_SYNC_DIRTY_FACTORY, effectiveAt: 0n })
    assert.ok(groupSyncRecordStale(factory, 0n, 0, 0, 0, true))
    assert.ok(!groupSyncRecordStale(factory, 0n, 0, 0, FEE, false))
  })

  it('the write guards: reset_pending by reset_epoch, copy_pending for followers, security_write_pending', () => {
    const reset = slot({ dirtyTypes: GROUP_SYNC_DIRTY_RESET, epoch: 6, resetEpoch: 4 })
    assert.ok(groupSyncResetPending(reset, 3), 'not reached')
    assert.ok(!groupSyncResetPending(reset, 4), 'reached, even after a supersede (R-1)')
    const copy = slot({ dirtyTypes: SECURITY, epoch: 6 })
    assert.ok(groupSyncCopyPending(copy, 5, true, SECURITY))
    assert.ok(!groupSyncCopyPending(copy, 5, false, SECURITY), 'a detached record')
    assert.ok(!groupSyncCopyPending(copy, 6, true, SECURITY), 'stamped')
    assert.ok(groupSyncSecurityWritePending(reset, 3, false))
    assert.ok(groupSyncSecurityWritePending(copy, 5, true))
    assert.ok(!groupSyncSecurityWritePending(slot({ dirtyTypes: FEE }), 5, true), 'a FEE session')
    assert.ok(
      groupSyncRecordSecurityStale(reset, 4, 0),
      'record_security_stale keeps refusing a reached record',
    )
  })

  it('choose_slot: slot 3 is SECURITY-only, a second reset is GroupSyncInProgress', () => {
    const policies = [1, 2, 3].map((n) => ({ policy: key(n), slot: { active: true, epoch: n } }))
    const sync = decodePoolGroupSync(syncData({ policies }), 'x')
    assert.equal(groupSyncSlotFor(sync, null, FEE), 'group')
    assert.equal(groupSyncSlotFor(sync, key(2), FEE), 1, 'an open slot supersedes')
    assert.equal(groupSyncSlotFor(sync, key(9), FEE), 'inProgress')
    assert.equal(groupSyncSlotFor(sync, key(9), SECURITY), 3)
    const resetting = decodePoolGroupSync(
      syncData({
        policies: [{ policy: key(1), slot: { active: true, dirtyTypes: GROUP_SYNC_DIRTY_RESET } }],
      }),
      'x',
    )
    assert.equal(groupSyncSlotFor(resetting, key(1), GROUP_SYNC_DIRTY_RESET), 'inProgress')
    assert.equal(groupSyncSlotFor(resetting, key(1), FEE), 0)
  })

  it('pages: only the unstamped records, in pages; none for a closed session', () => {
    const records = Array.from({ length: 60 }, (_, i) => ({
      address: key(i + 1),
      syncedEpoch: i % 3 === 0 ? 7 : 6,
    }))
    const pages = groupSyncPages(slot({ epoch: 7 }), records, 25)
    assert.deepEqual(
      pages.map((p) => p.length),
      [25, 15],
    )
    assert.ok(
      pages.flat().every((k) => records.find((r) => r.address.equals(k))!.syncedEpoch === 6),
    )
    assert.deepEqual(groupSyncPages(slot({ active: false }), records, 25), [])
  })

  it('SyncView::fold: pause and cutover OR-ed in, the cap replaced (D3)', () => {
    const r = foldGroupSync(
      { groupPaused: false, parityCutover: false, maxBpsFee: 50, maxBpsFeeSet: false },
      { paused: true, parityCutover: true, maxBpsFee: 70 },
    )
    assert.deepEqual(r, {
      groupPaused: true,
      parityCutover: true,
      maxBpsFee: 70,
      maxBpsFeeSet: true,
    })
  })
})

describe('S11h: account conventions on a fenced group', () => {
  const records = Array.from({ length: 3 }, (_, i) => ({
    pubkey: key(i + 1),
    isSigner: false,
    isWritable: true,
  }))
  it('a Begin passes GroupSync (w) then every record up to 48, none above (paged)', () => {
    assert.deepEqual(fencedRecordMetas(false, PROGRAM, GROUP, records).metas, records)
    const inline = fencedRecordMetas(true, PROGRAM, GROUP, records)
    assert.deepEqual(keys(inline.metas), [SYNC.toBase58(), ...keys(records)])
    assert.equal(inline.metas[0]!.isWritable, true)
    assert.equal(inline.paged, false)
    const many = Array.from({ length: 49 }, (_, i) => ({ ...records[0]!, pubkey: key(i + 10) }))
    const paged = fencedRecordMetas(true, PROGRAM, GROUP, many)
    assert.deepEqual(keys(paged.metas), [SYNC.toBase58()])
    assert.equal(paged.paged, true)
  })

  it('the pause, cap and cutover pass only the GroupSync; record create/close sites take it first', () => {
    assert.deepEqual(keys(flagWriterMetas(true, PROGRAM, GROUP, records)), [SYNC.toBase58()])
    assert.deepEqual(flagWriterMetas(false, PROGRAM, GROUP, records), records)
    assert.deepEqual(keys(counterHookMetas(true, PROGRAM, GROUP)), [SYNC.toBase58()])
    assert.deepEqual(counterHookMetas(false, PROGRAM, GROUP), [])
  })

  it('chain room: 48 unfenced (GroupFenceRequired from b2), 256 fenced', () => {
    requireChainRoom('op', '2i-b2', false, 47, { kind: 'group' })
    assert.throws(
      () => requireChainRoom('op', '2i-b2', false, 48, { kind: 'group' }),
      /GroupFenceRequired/,
    )
    assert.throws(
      () => requireChainRoom('op', '2i-b1', false, 48, { kind: 'group' }),
      /TooManyGroupChains/,
    )
    requireChainRoom('op', '2i-b2', true, 255, { kind: 'group' })
    assert.throws(
      () => requireChainRoom('op', '2i-b2', true, 256, { kind: 'policy', policyId: 1 }),
      /TooManyPolicyChains/,
    )
  })

  it('a started paged Finish freezes its target only (BindingFinishStarted)', () => {
    const group = (o: { started: boolean; isPolicy: boolean; policy: number }) => ({
      parity: {
        rateLimitDecimals: 9,
        rateLimitDecimalsSet: false,
        parityCutover: false,
        bindingSessionCounter: 1,
        bindingActive: true,
        bindingTargetPolicy: o.policy,
        bindingTargetIsPolicy: o.isPolicy,
        bindingDecimals: 9,
        bindingForce: false,
        bindingFinishStarted: o.started,
        bindingAcceptProved: false,
        bindingFinished: 0,
        bindingStrandedTotal: 0,
        reserved: [],
      },
    })
    requireBindingTargetOpen('op', group({ started: false, isPolicy: false, policy: 0 }), null)
    assert.throws(
      () =>
        requireBindingTargetOpen('op', group({ started: true, isPolicy: false, policy: 0 }), null),
      /BindingFinishStarted/,
    )
    requireBindingTargetOpen('op', group({ started: true, isPolicy: false, policy: 0 }), 3)
    assert.throws(
      () => requireBindingTargetOpen('op', group({ started: true, isPolicy: true, policy: 3 }), 3),
      /BindingFinishStarted/,
    )
    requireBindingTargetOpen('op', group({ started: true, isPolicy: true, policy: 3 }), 2)
  })

  it('chain capacity: 64-chain growth steps from b2, 48 before', () => {
    const len24 = poolGroupAccountLenForChains('group', 24)
    assert.equal(poolGroupChainCapacity('group', len24), 24)
    assert.equal(poolGroupChainCapacity('group', poolGroupAccountLenForChains('group', 256)), 256)
    assert.equal(
      poolGroupGrowthLen('2i-b2', 'group', len24, 25),
      poolGroupAccountLenForChains('group', 64),
    )
    assert.equal(
      poolGroupGrowthLen('2i-b1', 'group', len24, 25),
      poolGroupAccountLenForChains('group', 48),
    )
    const len64 = poolGroupAccountLenForChains('group', 64)
    assert.equal(poolGroupGrowthLen('2i-b2', 'group', len64, 64), undefined)
    assert.equal(
      poolGroupGrowthLen('2i-b2', 'group', len64, 65),
      poolGroupAccountLenForChains('group', 128),
    )
    assert.equal(
      poolGroupGrowthLen('2i-b2', 'group', poolGroupAccountLenForChains('group', 192), 193),
      poolGroupAccountLenForChains('group', 256),
    )
  })
})

describe('S11h: group_fence and the page builders', () => {
  const b = (stage: '2i-b1' | '2i-b2' = '2i-b2') => ({
    chain: chainOf(new Map(), '2i-b2'),
    program: PROGRAM,
    stage,
    payer: OWNER,
    operation: 'test',
  })
  it('group_fence: group (w), GroupSync PDA (w), the owner (signer, w); Enable takes the records', async () => {
    const ix = await groupFenceInstruction(b(), OWNER, GROUP, { action: 'enable' }, [
      { pubkey: GCP, isSigner: false, isWritable: true },
    ])
    assert.equal(nameOf(ix), 'groupFence')
    assert.deepEqual(
      keys(ix.keys.slice(0, 3)),
      keys([{ pubkey: GROUP }, { pubkey: SYNC }, { pubkey: OWNER }]),
    )
    assert.deepEqual(isWritable(ix.keys.slice(0, 3)), [true, true, true])
    assert.ok(ix.keys[2]!.isSigner)
    assert.equal(ix.keys.at(-1)!.pubkey.toBase58(), GCP.toBase58())
    const d = poolGroupsCoder.instruction.decode(
      (await groupFenceInstruction(b(), OWNER, GROUP, { action: 'abandonSession', policyId: 3 }))
        .data,
    )!
    assert.deepEqual(d.data, { action: { abandonSession: { policyId: 3 } } })
    await assert.rejects(
      groupFenceInstruction(b('2i-b1'), OWNER, GROUP, { action: 'enable' }),
      CCTOperationUnsupportedError,
    )
  })

  it('sync_group_records: GroupSync (w), the cranker; [Policy (r)] then records (w)', async () => {
    const ix = await syncGroupRecordsInstruction(b(), HOLDER, GROUP, 3, [RECORD3])
    assert.equal(nameOf(ix), 'syncGroupRecords')
    assert.ok(isSyncGroupRecordsInstruction(ix))
    assert.equal(ix.keys[1]!.pubkey.toBase58(), SYNC.toBase58())
    assert.ok(ix.keys[1]!.isWritable && ix.keys[2]!.isSigner)
    const rest = ix.keys.slice(5)
    assert.deepEqual(keys(rest), [POLICY3.toBase58(), RECORD3.toBase58()])
    assert.deepEqual(isWritable(rest), [false, true])
  })
})

describe('S11h: setPoolGroupFence', () => {
  const op = POOL_GROUP_FENCE_OPERATIONS.setPoolGroupFence
  it('createSync: the owner, one-way warnings, the enable follow-up; refused when it exists', async () => {
    const accounts = fencedGroup({ fenced: false, sync: null })
    const r = await op.generate(chainOf(accounts, '2i-b2'), {
      ...base(OWNER),
      action: 'createSync',
      graceSecs: 60,
    })
    const [ix] = programIxs(r)
    assert.deepEqual(poolGroupsCoder.instruction.decode(ix!.data)!.data, {
      action: { createSync: { graceSecs: 60 } },
    })
    assert.ok(r.warnings.some((w) => /64 account locks breaks now, not at enable/.test(w)))
    assert.ok(r.warnings.some((w) => /inbound execution window/.test(w)))
    assert.ok(r.warnings.some((w) => /lookup table/.test(w)))
    assert.equal(r.followUps?.[0]?.inputs?.action, 'enable')
    put(accounts, SYNC, syncData())
    await assert.rejects(
      op.generate(chainOf(accounts, '2i-b2'), { ...base(OWNER), action: 'createSync' }),
      /GroupSync already/,
    )
    await assert.rejects(
      op.generate(chainOf(fencedGroup({ fenced: false, sync: null }), '2i-b2'), {
        ...base(HOLDER),
        action: 'createSync',
      }),
      CCTParamsInvalidError,
    )
  })

  it('enable: every record (w); refused without a GroupSync, when fenced, during a binding session', async () => {
    const r = await op.generate(chainOf(fencedGroup({ fenced: false }), '2i-b2'), {
      ...base(OWNER),
      action: 'enable',
    })
    const [ix] = programIxs(r)
    assert.deepEqual(keys(ix!.keys.slice(6)), [GCP.toBase58()])
    assert.ok(ix!.keys[6]!.isWritable)
    await assert.rejects(
      op.generate(chainOf(fencedGroup({ fenced: false, sync: null }), '2i-b2'), {
        ...base(OWNER),
        action: 'enable',
      }),
      /GroupSyncMissing/,
    )
    await assert.rejects(
      op.generate(chainOf(fencedGroup(), '2i-b2'), { ...base(OWNER), action: 'enable' }),
      /GroupAlreadyFenced/,
    )
    await assert.rejects(
      op.generate(
        chainOf(
          fencedGroup({
            fenced: false,
            patch: (v) => Object.assign(v.parity as object, { bindingActive: true }),
          }),
          '2i-b2',
        ),
        { ...base(OWNER), action: 'enable' },
      ),
      /RateLimitBindingInProgress/,
    )
  })

  it('abandonSession: the n-1 warning and a re-Begin per abandoned type; refused with no session', async () => {
    const accounts = fencedGroup({
      sync: {
        policies: [
          {
            policy: POLICY3,
            slot: { active: true, epoch: 4, dirtyTypes: RATE_LIMIT | GROUP_SYNC_DIRTY_RESET },
          },
        ],
      },
    })
    const r = await op.generate(chainOf(accounts, '2i-b2'), {
      ...base(OWNER),
      action: 'abandonSession',
      policyId: 3,
    })
    assert.ok(r.warnings.some((w) => /own pre-session value/.test(w)))
    assert.deepEqual(
      r.followUps?.map((f) => f.operation),
      ['setPoolGroupPolicyRateLimitBucket', 'resetPoolGroupPolicySecurity'],
    )
    await assert.rejects(
      op.generate(chainOf(accounts, '2i-b2'), { ...base(OWNER), action: 'abandonSession' }),
      /no session of the group's records is open/,
    )
  })
})

describe('S11h: group-wide writers on a fenced group', () => {
  it('setPoolGroupPause: only the GroupSync; the pause in force is the GroupSync one', async () => {
    const accounts = fencedGroup({ sync: { paused: false } })
    const r = await POOL_GROUP_PAUSE_OPERATIONS.setPoolGroupPause.generate(
      chainOf(accounts, '2i-b2'),
      { ...base(OWNER), paused: true },
    )
    const [ix] = programIxs(r)
    assert.equal(nameOf(ix!), 'setGroupPause')
    assert.deepEqual(keys(ix!.keys.slice(4)), [SYNC.toBase58()])
    // the GroupSync already holds it: nothing to write although the record mirror is clear
    const done = await POOL_GROUP_PAUSE_OPERATIONS.setPoolGroupPause.generate(
      chainOf(
        fencedGroup({ sync: { paused: true }, patch: (v) => Object.assign(v, { paused: true }) }),
        '2i-b2',
      ),
      { ...base(OWNER), paused: true },
    )
    assert.equal(done.transactions.length, 0)
  })

  it('setPoolGroupSettings: a lowered cap passes the GroupSync; a record above it is refused (W2)', async () => {
    const op = POOL_GROUP_LIFECYCLE_OPERATIONS.setPoolGroupSettings
    const r = await op.generate(chainOf(fencedGroup(), '2i-b2'), { ...base(OWNER), maxBpsFee: 500 })
    const [ix] = programIxs(r)
    assert.deepEqual(keys(ix!.keys.slice(4)), [SYNC.toBase58()])
    await assert.rejects(
      op.generate(chainOf(fencedGroup({ record: { feeBps: 800 } }), '2i-b2'), {
        ...base(OWNER),
        maxBpsFee: 500,
      }),
      /BpsFeeAboveGroupMax/,
    )
  })

  it('schedulePoolGroupCCVs on the group default: [GroupSync (w), records…] (all inline up to 48)', async () => {
    const r = await POOL_GROUP_SECURITY_OPERATIONS.schedulePoolGroupCCVs.generate(
      chainOf(fencedGroup(), '2i-b2'),
      { ...base(HOLDER), outbound: ['default'], inbound: ['default'] },
    )
    const [ix] = programIxs(r)
    assert.deepEqual(keys(ix!.keys.slice(4)), [SYNC.toBase58(), GCP.toBase58()])
    assert.ok(!r.followUps?.some((f) => f.operation === 'syncPoolGroupRecords'))
  })

  it('a named record still owed the session: its page first in the same transaction, then [record, GroupSync (r)]', async () => {
    const accounts = fencedGroup({
      sync: {
        policies: [{ policy: POLICY3, slot: { active: true, epoch: 6, dirtyTypes: SECURITY } }],
      },
    })
    put(accounts, POLICY3, policyData(['security', 'rateLimit']))
    put(accounts, RECORD3, namedRecord({ inherits: SECURITY | RATE_LIMIT, syncedEpoch: 5 }))
    const r = await POOL_GROUP_SECURITY_OPERATIONS.schedulePoolGroupCCVs.generate(
      chainOf(accounts, '2i-b2'),
      {
        ...base(HOLDER),
        policyId: 3,
        remoteChainSelector: SEPOLIA,
        outbound: ['default'],
        inbound: ['default'],
      },
    )
    const ixs = programIxs(r)
    assert.deepEqual(ixs.map(nameOf), ['syncGroupRecords', 'scheduleGroupCcvs'])
    assert.deepEqual(keys(ixs[1]!.keys.slice(4)), [RECORD3.toBase58(), SYNC.toBase58()])
    assert.deepEqual(isWritable(ixs[1]!.keys.slice(4)), [true, false])
  })

  it('setPoolGroupPolicyRateLimitBucket on a named follower owed the copy: page, then [record, GroupSync]', async () => {
    const accounts = fencedGroup({
      sync: {
        policies: [{ policy: POLICY3, slot: { active: true, epoch: 6, dirtyTypes: RATE_LIMIT } }],
      },
    })
    put(accounts, POLICY3, policyData(['security', 'rateLimit']))
    put(accounts, RECORD3, namedRecord({ inherits: RATE_LIMIT, syncedEpoch: 5 }))
    const r = await POOL_GROUP_POLICY_OPERATIONS.setPoolGroupPolicyRateLimitBucket.generate(
      chainOf(accounts, '2i-b2'),
      {
        ...base(HOLDER),
        policyId: 3,
        remoteChainSelector: SEPOLIA,
        direction: 'outbound',
        fastFinality: false,
        config: { enabled: false, capacity: 0n, rate: 0n },
        detachFromDefault: true,
      },
    )
    const ixs = programIxs(r)
    assert.deepEqual(ixs.map(nameOf), ['syncGroupRecords', 'setPolicyRateLimitBucket'])
    assert.deepEqual(keys(ixs[1]!.keys.slice(4)), [RECORD3.toBase58(), SYNC.toBase58()])
  })

  it('addPoolGroupChain: the GroupSync on a fenced group; GroupFenceRequired at 48 unfenced (b2)', async () => {
    const op = POOL_GROUP_CHAIN_OPERATIONS.addPoolGroupChain
    const r = await op.generate(chainOf(fencedGroup(), '2i-b2'), {
      ...base(HOLDER),
      remoteChainSelector: 5009297550715157269n,
    })
    const [ix] = programIxs(r)
    assert.equal(ix!.keys.at(-1)!.pubkey.toBase58(), SYNC.toBase58())
    const chains = Array.from({ length: 48 }, (_, i) => BigInt(i + 1))
    await assert.rejects(
      op.generate(chainOf(fencedGroup({ fenced: false, chains }), '2i-b2'), {
        ...base(HOLDER),
        remoteChainSelector: 5009297550715157269n,
      }),
      /GroupFenceRequired/,
    )
  })

  it('syncPoolGroupRecords: pages only unstamped records; refused on an unfenced group', async () => {
    const accounts = fencedGroup({
      record: { syncedEpoch: 3 },
      sync: { group: { active: true, epoch: 4, dirtyTypes: FEE } },
    })
    const r = await POOL_GROUP_FENCE_OPERATIONS.syncPoolGroupRecords.generate(
      chainOf(accounts, '2i-b2'),
      base(HOLDER),
    )
    const [ix] = programIxs(r)
    assert.equal(nameOf(ix!), 'syncGroupRecords')
    assert.deepEqual(keys(ix!.keys.slice(5)), [GCP.toBase58()])
    assert.deepEqual(
      r.sessions.map((s) => [s.policyId, s.unstamped]),
      [[null, 1]],
    )
    const stamped = await POOL_GROUP_FENCE_OPERATIONS.syncPoolGroupRecords.generate(
      chainOf(
        fencedGroup({
          record: { syncedEpoch: 4 },
          sync: { group: { active: true, epoch: 4, dirtyTypes: FEE } },
        }),
        '2i-b2',
      ),
      base(HOLDER),
    )
    assert.equal(stamped.transactions.length, 0)
    await assert.rejects(
      POOL_GROUP_FENCE_OPERATIONS.syncPoolGroupRecords.generate(
        chainOf(fencedGroup({ fenced: false }), '2i-b2'),
        base(HOLDER),
      ),
      /not fenced/,
    )
  })

  it('getPoolGroupSync: the open sessions and whether they close lanes now', async () => {
    const accounts = fencedGroup({
      record: { syncedEpoch: 3 },
      sync: { group: { active: true, epoch: 4, dirtyTypes: FEE, effectiveAt: 0n } },
    })
    const r = await new GetPoolGroupSync().query(chainOf(accounts, '2i-b2'), {
      poolProgramAddress: PROGRAM.toBase58(),
      poolGroupAddress: GROUP.toBase58(),
    })
    assert.equal(r.fenced, true)
    assert.deepEqual(
      r.sessions.map((s) => [s.unstamped, s.closingNow]),
      [[1, true]],
    )
  })
})

describe('S11h: tables derived from the handlers at 224494d', () => {
  it('GRANT_GATED_INSTRUCTIONS: the 45 handlers calling take_role_grants! (b1 added assign_member_policies; b2/b3a none)', () => {
    const derived = [
      'activateGroupCcvsNow',
      'addGroupChain',
      'assignLanePolicies',
      'assignMemberPolicies',
      'bindGroupMember',
      'clearRecordLegacyPools',
      'closeGroupLanes',
      'closeGroupMembers',
      'closePolicy',
      'closePolicyChainRecord',
      'createAllowlist',
      'createPolicy',
      'detachMemberLanes',
      'editPolicyChainRecord',
      'inheritGroupDefault',
      'initGroupLanes',
      'initPolicyChainRecord',
      'joinGroup',
      'linkLanes',
      'removeGroupChain',
      'resetLaneBuckets',
      'resetPolicySecurity',
      'scheduleGroupCcvs',
      'setAllowDroppingDefaultCcvs',
      'setGroupChainLanes',
      'setGroupChainPause',
      'setGroupChainPolicy',
      'setGroupDefault',
      'setGroupFeeRecipient',
      'setGroupFeeTokens',
      'setGroupPause',
      'setGroupProviders',
      'setHookConfig',
      'setLanePause',
      'setLanePoolData',
      'setMemberLaneInline',
      'setMemberRemoteTokens',
      'setPolicyDefault',
      'setPolicyEngine',
      'setPolicyRateLimitBucket',
      'setPolicyRemotePoolEntry',
      'setRateLimitDecimals',
      'setSendBudget',
      'setTokenPause',
      'withdrawMemberFeeTokens',
    ]
    assert.deepEqual([...GRANT_GATED_INSTRUCTIONS].sort(), derived)
    for (const n of ['groupFence', 'syncGroupRecords', 'syncMemberCcvs'])
      assert.ok(!GRANT_GATED_INSTRUCTIONS.has(n), n)
  })

  it('POOL_GROUP_2I_WRITERS lists the b1, b2 and b3a writers (the permissionless cranks marked)', () => {
    const by = new Map(POOL_GROUP_2I_WRITERS.map((w) => [w.instruction, w.permissionless]))
    assert.equal(by.get('assign_member_policies'), false)
    assert.equal(by.get('group_fence'), false)
    assert.equal(by.get('sync_group_records'), true)
    assert.equal(by.get('sync_member_ccvs'), true)
  })

  it('every b2 and b3a error has a recovery row, by name (codes 6203-6214 never hard-coded)', () => {
    const names = BASE_2I.errors.filter((e) => e.code >= 6203 && e.code <= 6214).map((e) => e.name)
    assert.equal(names.length, 12)
    for (const n of names) assert.ok(n in POOL_GROUP_PROGRAM_ERROR_RECOVERY, n)
  })

  it('a member sync refused MintCcvBatchTooLarge is split like an out-of-memory batch', async () => {
    const refusedWith = async (name: string) => {
      const code = BASE_2I.errors.find((e) => e.name === name)!.code
      const chain = chainWith(new Map(), {
        simulate: async () => ({
          context: { slot: 0 },
          value: {
            err: { InstructionError: [0, { Custom: code }] },
            logs: [],
            unitsConsumed: 0,
            returnData: null,
          },
        }),
      })
      return simulateTransaction(chain, {
        payerKey: HOLDER,
        instructions: [
          new TransactionInstruction({ programId: PROGRAM, keys: [], data: Buffer.alloc(8) }),
        ],
      }).then(
        () => assert.fail('the simulation succeeded'),
        (err: unknown) => err,
      )
    }
    assert.equal(isBatchTooHeavy(await refusedWith('MintCcvBatchTooLarge')), true)
    assert.equal(isBatchTooHeavy(await refusedWith('MintCcvMapFull')), false)
  })
})

/** Policy 3's Sepolia record (every type), fenced, stamped with `syncedEpoch`. */
function namedRecord(o: { inherits: number; syncedEpoch: number }) {
  return account(
    'PolicyChainRecord',
    encodeType('PolicyChainRecord', (v) => {
      Object.assign(v, {
        version: 2,
        policy: POLICY3,
        remoteChainSelector: bn(SEPOLIA),
        group: GROUP,
        classes: 0b11_1111,
        inheritsDefault: o.inherits,
        fenced: true,
        syncedEpoch: o.syncedEpoch,
      })
    }),
  )
}

describe('S11h: reads and re-checks on a fenced group', () => {
  /** A lane of `MINT` linked to `GROUP`, SECURITY and RATE_LIMIT from the group record. */
  const linked = (
    sync: Parameters<typeof syncData>[0],
    record: Parameters<typeof groupChainData>[0],
  ) => {
    const accounts = lane({
      cc: chainConfigData(LANE_LINKED_MARKER),
      v2: chainConfigV2Data({ group: GROUP, sources: [1, 1, 1, 1] }),
      extra: [
        [GCP, groupChainData({ fenced: true, ...record })],
        [SYNC, syncData(sync)],
      ],
    })
    return accounts
  }

  it('a fenced record folds the GroupSync: its pause gates the lane though the record mirror is clear', async () => {
    const state = await readPoolGroupLaneState(
      chainOf(linked({ paused: true }, {}), '2i-b2').connection,
      PROGRAM,
      MINT,
      SEPOLIA,
    )
    assert.ok(state && !isUnread(state))
    assert.equal(state.groupChain!.record.groupPaused, true)
    assert.equal(lanePauses(state).pausedOutbound, true)
    assert.equal(state.groupSync?.paused, true)
  })

  it('a record its open session has not stamped, past effective_at, fails closed: GroupSyncPending', async () => {
    const state = await readPoolGroupLaneState(
      chainOf(
        linked(
          { group: { active: true, epoch: 5, dirtyTypes: FEE, effectiveAt: 0n } },
          { syncedEpoch: 4, inherits: FEE },
        ),
        '2i-b2',
      ).connection,
      PROGRAM,
      MINT,
      SEPOLIA,
    )
    assert.ok(state && !isUnread(state))
    const fails = laneFailsClosed(state)
    assert.ok(!isUnread(fails))
    assert.deepEqual(
      fails.map((f) => [f.code, f.directions]),
      [['GroupSyncPending', ['outbound']]],
      'FEE is read on send only',
    )
    // stamped: nothing; detached: nothing
    for (const record of [
      { syncedEpoch: 5, inherits: FEE },
      { syncedEpoch: 4, inherits: 0 },
    ]) {
      const s = await readPoolGroupLaneState(
        chainOf(
          linked({ group: { active: true, epoch: 5, dirtyTypes: FEE, effectiveAt: 0n } }, record),
          '2i-b2',
        ).connection,
        PROGRAM,
        MINT,
        SEPOLIA,
      )
      assert.ok(s && !isUnread(s))
      assert.deepEqual(laneFailsClosed(s), [])
    }
  })

  it('a fenced record without its GroupSync reads as unknown (GroupSyncMissing), never unpaused', async () => {
    const accounts = linked({}, {})
    accounts.delete(SYNC.toBase58())
    const state = await readPoolGroupLaneState(
      chainOf(accounts, '2i-b2').connection,
      PROGRAM,
      MINT,
      SEPOLIA,
    )
    assert.ok(isUnread(state) && /GroupSyncMissing/.test(state.reason))
  })

  it('a page-first proposal re-checks ok (the page is judged, not parsed)', async () => {
    const accounts = fencedGroup({
      sync: {
        policies: [{ policy: POLICY3, slot: { active: true, epoch: 6, dirtyTypes: SECURITY } }],
      },
    })
    put(accounts, POLICY3, policyData(['security', 'rateLimit']))
    put(accounts, RECORD3, namedRecord({ inherits: SECURITY, syncedEpoch: 5 }))
    const op = POOL_GROUP_SECURITY_OPERATIONS.schedulePoolGroupCCVs
    const params = {
      ...base(HOLDER),
      policyId: 3,
      remoteChainSelector: SEPOLIA,
      outbound: ['default'],
      inbound: ['default'],
      activatesAt: NOW + 10n * 86_400n,
    }
    const result = await op.generate(chainOf(accounts, '2i-b2'), params)
    const check = await op.recheck(
      chainOf(accounts, '2i-b2'),
      { program: PROGRAM, group: GROUP },
      result.snapshot!,
      result.transactions,
    )
    assert.equal(check.ok, true)
  })

  it('above 48 records a default write is an O(1) Begin with the page crank as a follow-up', async () => {
    const chains = Array.from({ length: 49 }, (_, i) => BigInt(i + 1))
    const accounts = fencedGroup({ chains })
    for (const c of chains)
      put(
        accounts,
        poolGroupPdas.groupChain(PROGRAM, GROUP, c),
        groupChainData({ fenced: true, selector: c }),
      )
    const r = await POOL_GROUP_SECURITY_OPERATIONS.schedulePoolGroupCCVs.generate(
      chainOf(accounts, '2i-b2'),
      { ...base(HOLDER), outbound: ['default'], inbound: ['default'] },
    )
    const [ix] = programIxs(r)
    assert.deepEqual(keys(ix!.keys.slice(4)), [SYNC.toBase58()])
    const crank = r.followUps?.find((f) => f.operation === 'syncPoolGroupRecords')
    assert.deepEqual(crank?.inputs, { policyId: null })
  })

  it('one reset per session: a reset while the policy reset is open is refused (GroupSyncInProgress)', async () => {
    const accounts = fencedGroup({
      sync: {
        policies: [
          { policy: POLICY3, slot: { active: true, epoch: 6, dirtyTypes: GROUP_SYNC_DIRTY_RESET } },
        ],
      },
    })
    put(accounts, POLICY3, policyData(['security']))
    await assert.rejects(
      POOL_GROUP_SECURITY_OPERATIONS.resetPoolGroupPolicySecurity.generate(
        chainOf(accounts, '2i-b2'),
        { ...base(HOLDER), policyId: 3 },
      ),
      /GroupSyncInProgress/,
    )
  })

  it('the CCV crank on a fenced group: GroupSync (r) leads the lanes; an owed record is paged first', async () => {
    const accounts = fencedGroup({
      record: { syncedEpoch: 3, inherits: SECURITY },
      sync: { group: { active: true, epoch: 4, dirtyTypes: SECURITY } },
    })
    for (const [k, v] of lane({
      cc: chainConfigData(LANE_LINKED_MARKER),
      v2: chainConfigV2Data({ group: GROUP, sources: [1, 1, 1, 1] }),
    }))
      if (!accounts.has(k)) accounts.set(k, v)
    const r = await POOL_GROUP_SECURITY_OPERATIONS.syncPoolGroupCCVs.generate(
      chainOf(accounts, '2i-b2'),
      { ...base(HOLDER), remoteChainSelector: SEPOLIA, tokenAddresses: [MINT.toBase58()] },
    )
    const ixs = programIxs(r)
    assert.deepEqual(ixs.map(nameOf), ['syncGroupRecords', 'syncGroupCcvs'])
    assert.equal(ixs[1]!.keys[6]!.pubkey.toBase58(), SYNC.toBase58())
    assert.equal(ixs[1]!.keys[6]!.isWritable, false)
  })
})

describe('S11h: the send footprint and the paged binding Finish', () => {
  it('a lane of a group with a GroupSync counts it in the send footprint (the resolver adds it)', async () => {
    const accounts = lane({
      cc: chainConfigData(LANE_LINKED_MARKER),
      v2: chainConfigV2Data({ group: GROUP, sources: [1, 1, 1, 1] }),
      extra: [
        [GCP, groupChainData({ fenced: true })],
        [SYNC, syncData()],
      ],
    })
    const s = await readPoolGroupLaneState(
      chainOf(accounts, '2i-b2').connection,
      PROGRAM,
      MINT,
      SEPOLIA,
    )
    assert.ok(s && !isUnread(s))
    assert.ok(laneSendFootprint(s).has(SYNC.toBase58()))
  })

  it('once the paged Finish started, only the owner cancels (a role is refused)', async () => {
    const started = (v: Record<string, unknown>) =>
      Object.assign(v.parity as object, {
        bindingActive: true,
        bindingFinishStarted: true,
        bindingSessionCounter: 1,
        bindingDecimals: 9,
      })
    const op = POOL_GROUP_BINDING_OPERATIONS.setPoolGroupRateLimitDecimals
    const accounts = fencedGroup({ patch: started, inline: [['RATE_LIMIT_ROLE', [HOLDER]]] })
    await assert.rejects(
      op.generate(chainOf(accounts, '2i-b2'), { ...base(HOLDER), step: { kind: 'cancel' } }),
      /may not sign/,
    )
    const r = await op.generate(chainOf(accounts, '2i-b2'), {
      ...base(OWNER),
      step: { kind: 'cancel' },
    })
    assert.equal(nameOf(programIxs(r)[0]!), 'setRateLimitDecimals')
    // before b2 the role still cancels (2h rules)
    const before = await op.generate(chainOf(accounts, '2i-b1'), {
      ...base(HOLDER),
      step: { kind: 'cancel' },
    })
    assert.equal(programIxs(before).length, 1)
  })
})
