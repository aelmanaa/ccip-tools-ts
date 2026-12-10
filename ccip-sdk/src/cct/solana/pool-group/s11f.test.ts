/**
 * SDK S11 phase 2b (b1 open items): the named-scope prefix on materialize, the client-side CCV
 * schedule rule of a SECURITY move under the notice, the group-subset offer on a move back to the
 * group, the 2h-era pinned driven lanes, the unresyncable-lane exit plan, and resync-before-close
 * and materialize through generate and recheck, on coder-built fixtures.
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import type { PublicKey } from '@solana/web3.js'

import '../../../all-chains.ts'
import { CCTParamsInvalidError } from '../../errors.ts'
import {
  HOLDER,
  POLICY3,
  POOL_OWNER,
  RECORD3,
  base,
  boundState,
  chainOf,
  drivenLane,
  groupAccounts,
  key,
  lane0,
  memberData,
  nameOf,
  policyData,
  programIxs,
  put,
  recordData,
} from './__tests__/b1-fixtures.ts'
import { poolGroupPdas, poolGroupsCoder } from './accounts.ts'
import {
  CCV,
  GCP,
  GROUP,
  MINT,
  PROGRAM,
  SEPOLIA,
  STATE,
  account,
  bn,
  encodeType,
  inputOf,
  stateData,
} from './fixtures.test.helpers.ts'
import { POOL_GROUP_DRIVEN_LANE_OPERATIONS } from './operations/driven-lanes.ts'
import {
  GetPoolGroupUnresyncableExitPlan,
  POOL_GROUP_MEMBER_POLICY_OPERATIONS,
  ccvScheduleAt,
  ccvSchedulesEqual,
} from './operations/member-policies.ts'
import { readPoolGroup2iState } from './planners/upgrade-status.ts'

// ─── (2) the CCV schedule rule ──────────────────────────────────────────────────────────────────

describe('S11f: the CCV schedule (ccv_schedules_equal)', () => {
  const security = (o: {
    out?: PublicKey[]
    pending?: { out: PublicKey[]; at: bigint; epoch?: bigint }
    epoch?: bigint
  }) => {
    const v = poolGroupsCoder.types.decode<{ security: Parameters<typeof ccvScheduleAt>[0] }>(
      'PolicySections',
      Buffer.alloc(4096),
    ).security
    v.current.outbound = o.out ?? []
    v.current.epoch = bn(o.epoch ?? 0n)
    v.pending = o.pending
      ? {
          outbound: o.pending.out,
          inbound: [],
          epoch: bn(o.pending.epoch ?? 9n),
          activatesAt: bn(o.pending.at),
        }
      : null
    return v
  }
  it('epochs ignored; order, upcoming lists and activation time compared; an activated pending set is in force', () => {
    const now = 100n
    const eq = (a: Parameters<typeof security>[0], b: Parameters<typeof security>[0]) =>
      ccvSchedulesEqual(ccvScheduleAt(security(a), now), ccvScheduleAt(security(b), now))
    assert.ok(eq({ out: [key(1)], epoch: 1n }, { out: [key(1)], epoch: 7n }))
    assert.ok(!eq({ out: [key(1), key(2)] }, { out: [key(2), key(1)] }))
    assert.ok(
      !eq({ pending: { out: [key(1)], at: 200n } }, { pending: { out: [key(1)], at: 201n } }),
    )
    assert.ok(
      eq(
        { pending: { out: [key(1)], at: 200n, epoch: 3n } },
        { pending: { out: [key(1)], at: 200n, epoch: 4n } },
      ),
    )
    // a pending set activated at `now` is the set in force
    assert.ok(eq({ pending: { out: [key(1)], at: 100n } }, { out: [key(1)] }))
  })

  it('a non-owner SECURITY move under the notice to a source with another schedule is refused before sending', async () => {
    const accountsWith = (groupCcvs: PublicKey[]) => {
      const a = groupAccounts({
        inline: [['SECURITY_ROLE', [HOLDER]]],
        record: { ccvs: groupCcvs },
        patch: (v) => Object.assign(v, { minCcvActivationDelay: bn(3600) }),
      })
      put(a, poolGroupPdas.groupMember(PROGRAM, MINT), memberData())
      put(a, STATE, stateData())
      put(a, POLICY3, policyData(['security']))
      put(a, RECORD3, recordData())
      return a
    }
    const params = {
      ...base(HOLDER),
      policyType: 'security' as const,
      policyId: 3,
      tokenAddresses: [MINT.toBase58()],
      resync: false,
    }
    const op = POOL_GROUP_MEMBER_POLICY_OPERATIONS.assignPoolGroupMemberPolicies
    await assert.rejects(
      op.generate(chainOf(accountsWith([CCV])), params),
      (e: unknown) =>
        e instanceof CCTParamsInvalidError &&
        /CcvChangeNeedsNotice/.test(e.message) &&
        /chain/.test(e.message),
    )
    // equal schedules: the old then new records are passed
    const result = await op.generate(chainOf(accountsWith([])), params)
    const ix = programIxs(result).find((i) => nameOf(i) === 'assignMemberPolicies')!
    const keys = ix.keys.map((k) => k.pubkey.toBase58())
    assert.ok(keys.indexOf(GCP.toBase58()) < keys.indexOf(RECORD3.toBase58()))
  })
})

// ─── (3) the group-subset offer ─────────────────────────────────────────────────────────────────

describe('S11f: a CONNECTION move back to the group offers to clear the group-subset bits', () => {
  it("a member still listed in the group record's subset gets a setPoolGroupChainLanes follow-up", async () => {
    const a = groupAccounts({ inline: [['CONFIG_ROLE', [HOLDER]]], record: { bitmap: [1] } })
    put(a, poolGroupPdas.groupMember(PROGRAM, MINT), memberData({ refs: [4, 0, 0, 0, 0, 0] }))
    put(a, STATE, stateData())
    put(a, POLICY3, policyData(['connection']))
    const result = await POOL_GROUP_MEMBER_POLICY_OPERATIONS.assignPoolGroupMemberPolicies.generate(
      chainOf(a),
      {
        ...base(HOLDER),
        policyType: 'connection',
        policyId: null,
        tokenAddresses: [MINT.toBase58()],
        resync: false,
      },
    )
    assert.deepEqual(
      result.followUps?.map((f) => [f.operation, inputOf(f, 'removeTokens')]),
      [['setPoolGroupChainLanes', [MINT.toBase58()]]],
    )
  })
})

// ─── (4) 2h-era pinned driven lanes ─────────────────────────────────────────────────────────────

describe('S11f: getPoolGroup2iState lists 2h-era pinned driven lanes', () => {
  it('a driven lane with a named slot and no member_types is listed; one with no pinned type is not', async () => {
    const a = drivenLane(0, { sources: [2, 1, 1, 1], slots: [POLICY3] })
    for (const [k, v] of groupAccounts()) a.set(k, v)
    put(a, POLICY3, policyData(['connection', 'remotePool']))
    put(a, RECORD3, recordData({ mode: 'allMembers' }))
    const state = await readPoolGroup2iState(chainOf(a), { program: PROGRAM, group: GROUP }, [
      { mint: MINT, selector: SEPOLIA },
    ])
    assert.deepEqual(state.pinnedDrivenLanes, [lane0])
    const b = drivenLane(0)
    for (const [k, v] of groupAccounts()) b.set(k, v)
    const plain = await readPoolGroup2iState(chainOf(b), { program: PROGRAM, group: GROUP }, [
      { mint: MINT, selector: SEPOLIA },
    ])
    assert.deepEqual(plain.pinnedDrivenLanes, [])
  })
})

// ─── (5) the unresyncable-lane exit ─────────────────────────────────────────────────────────────

describe('S11f: getPoolGroupUnresyncableExitPlan', () => {
  it('a lane following policy 3 with no record: the token owner drops the chain and closes it, then leaves with policy 3', async () => {
    const a = drivenLane(0)
    for (const [k, v] of groupAccounts()) a.set(k, v)
    put(
      a,
      poolGroupPdas.groupMember(PROGRAM, MINT),
      memberData({ refs: [4, 0, 0, 0, 0, 0], chains: [SEPOLIA], paid: [SEPOLIA] }),
    )
    put(a, STATE, boundState(5))
    const plan = await new GetPoolGroupUnresyncableExitPlan().query(chainOf(a), {
      poolProgramAddress: PROGRAM.toBase58(),
      poolGroupAddress: GROUP.toBase58(),
      tokenAddress: MINT.toBase58(),
      leave: true,
    })
    assert.equal(plan.tokenOwner, POOL_OWNER.toBase58())
    assert.deepEqual(
      plan.unresyncable.map((u) => [u.tokenAddress, u.remoteChainSelector]),
      [[MINT.toBase58(), SEPOLIA]],
    )
    assert.deepEqual(plan.assignedPolicyIds, [3])
    assert.deepEqual(
      plan.steps.map((s) => [s.operation, inputOf(s, 'closeDroppedLanes') ?? null]),
      [
        ['setPoolGroupMemberRemoteTokens', true],
        ['closePoolGroupMembers', null],
      ],
    )
    // with the record, nothing is unresyncable
    put(a, RECORD3, recordData({ mode: 'allMembers' }))
    const none = await new GetPoolGroupUnresyncableExitPlan().query(chainOf(a), {
      poolProgramAddress: PROGRAM.toBase58(),
      poolGroupAddress: GROUP.toBase58(),
      tokenAddress: MINT.toBase58(),
    })
    assert.deepEqual(none.steps, [])
  })
})

// ─── (6) resync before close, through generate and recheck ─────────────────────────────────────

describe('S11f: closePoolGroupLanes resyncs a stale lane first (b1)', () => {
  /** A stale driven lane of member 0 (lane epoch 0, member epoch 5), its chain dropped by the member. */
  const accountsWith = (withRecord: boolean) => {
    const a = drivenLane(0)
    for (const [k, v] of groupAccounts({ record: { laneMode: 'allMembers' } })) a.set(k, v)
    put(
      a,
      poolGroupPdas.groupMember(PROGRAM, MINT),
      memberData({ refs: [4, 0, 0, 0, 0, 0], epoch: 5, paid: [SEPOLIA] }),
    )
    put(a, STATE, boundState(5))
    put(a, POLICY3, policyData(['connection', 'remotePool']))
    if (withRecord) put(a, RECORD3, recordData({ mode: 'allMembers' }))
    return a
  }
  const params = {
    ...base(POOL_OWNER),
    remoteChainSelector: SEPOLIA,
    tokenAddresses: [MINT.toBase58()],
    confirmInFlightDrained: [lane0],
    confirmRemoteOutboundStopped: [lane0],
  }
  const op = POOL_GROUP_DRIVEN_LANE_OPERATIONS.closePoolGroupLanes

  it('the resync (follow_member) precedes the close in the same transaction; the proposal re-checks', async () => {
    const chain = chainOf(accountsWith(true))
    const result = await op.generate(chain, params)
    const tx = result.transactions.find((t) =>
      t.instructions.some((i) => nameOf(i) === 'closeGroupLanes'),
    )!
    const names = tx.instructions.filter((i) => i.programId.equals(PROGRAM)).map(nameOf)
    assert.ok(
      names.indexOf('assignLanePolicies') >= 0 &&
        names.indexOf('assignLanePolicies') < names.indexOf('closeGroupLanes'),
      String(names),
    )
    const resync = tx.instructions.find((i) => nameOf(i) === 'assignLanePolicies')!
    const decoded = poolGroupsCoder.instruction.decode(resync.data)!.data as {
      params: { followMember: boolean }
    }
    assert.equal(decoded.params.followMember, true)
    // the close carries the member's CONNECTION record (it follows it) among its records
    const close = tx.instructions.find((i) => nameOf(i) === 'closeGroupLanes')!
    assert.ok(close.keys.some((k) => k.pubkey.equals(RECORD3)))
    assert.ok(result.snapshot)
    const check = await op.recheck(
      chain,
      { program: PROGRAM, group: GROUP },
      result.snapshot,
      result.transactions,
    )
    assert.deepEqual(check.changed, [])
  })

  it('an unresyncable lane is closed without a resync, with the absent-record proof, and reported', async () => {
    const result = await op.generate(chainOf(accountsWith(false)), params)
    const ixs = programIxs(result)
    assert.ok(!ixs.some((i) => nameOf(i) === 'assignLanePolicies'))
    const close = ixs.find((i) => nameOf(i) === 'closeGroupLanes')!
    assert.ok(close.keys.some((k) => k.pubkey.equals(RECORD3) && !k.isWritable))
    assert.ok(result.findings.some((f) => f.check === 'LANE_ASSIGNMENT_STALE'))
  })
})

// ─── (1) + (6) materialize on a named provider scope, through generate and recheck ─────────────

describe('S11f: materializePoolGroupLanes for a member on a named provider scope (b1)', () => {
  const providerConfig = poolGroupPdas.providerConfig(PROGRAM, GROUP, POLICY3)
  const accountsWith = () => {
    const a = groupAccounts({ record: { laneMode: 'off' } })
    put(
      a,
      poolGroupPdas.groupMember(PROGRAM, MINT),
      memberData({ refs: [4, 0, 0, 0, 0, 0], chains: [SEPOLIA] }),
    )
    put(a, STATE, stateData())
    put(a, POLICY3, policyData(['connection', 'remotePool'], 1))
    put(a, RECORD3, recordData({ mode: 'allMembers' }))
    put(
      a,
      providerConfig,
      account(
        'ProviderConfig',
        encodeType('ProviderConfig', (v) => {
          Object.assign(v, {
            version: 1,
            group: GROUP,
            scope: POLICY3,
            remoteTokenSource: { memberUniform: {} },
          })
        }),
      ),
    )
    return a
  }
  const op = POOL_GROUP_DRIVEN_LANE_OPERATIONS.materializePoolGroupLanes
  const params = {
    ...base(POOL_OWNER),
    remoteChainSelector: SEPOLIA,
    tokenAddresses: [MINT.toBase58()],
  }

  it('the named scope config leads, the named record follows, the new lane is resynced; the proposal re-checks', async () => {
    const chain = chainOf(accountsWith())
    const result = await op.generate(chain, params)
    const ixs = programIxs(result)
    const materialize = ixs.find((i) => nameOf(i) === 'materializeGroupLanes')!
    assert.deepEqual(
      materialize.keys.slice(7, 9).map((k) => [k.pubkey.toBase58(), k.isWritable]),
      [
        [providerConfig.toBase58(), false],
        [RECORD3.toBase58(), false],
      ],
    )
    // admitted by policy 3's record although the group record is off
    assert.ok(
      materialize.keys.some((k) => k.pubkey.equals(poolGroupPdas.groupMember(PROGRAM, MINT))),
    )
    assert.ok(ixs.some((i) => nameOf(i) === 'assignLanePolicies'))
    assert.ok(result.snapshot)
    const check = await op.recheck(
      chain,
      { program: PROGRAM, group: GROUP },
      result.snapshot,
      result.transactions,
    )
    assert.deepEqual(check.changed, [])
  })

  it('on a 2i program before b1 the group record (off) decides: GroupLaneNotEnabled', async () => {
    await assert.rejects(
      op.generate(chainOf(accountsWith(), '2i'), params),
      (e: unknown) => e instanceof CCTParamsInvalidError && /GroupLaneNotEnabled/.test(e.message),
    )
  })
})
