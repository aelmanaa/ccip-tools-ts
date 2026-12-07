/**
 * SDK S11 phase 2 fix round (review 35-phase2): the five Major scenarios against a fixture chain that
 * applies the program's refusal for each case (`refusingChainOf`), and the M3 / M10 mutant gaps.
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
  drivenLane,
  groupAccounts,
  lane0,
  memberData,
  nameOf,
  ownedState,
  policyData,
  programIxs,
  put,
  recordData,
  refusingChainOf,
} from './__tests__/b1-fixtures.ts'
import { poolGroupPdas } from './accounts.ts'
import { CCV, GROUP, MINT, PROGRAM, SEPOLIA, STATE, bn } from './fixtures.test.helpers.ts'
import { POOL_GROUP_DRIVEN_LANE_OPERATIONS } from './operations/driven-lanes.ts'
import { POOL_GROUP_MEMBER_POLICY_OPERATIONS } from './operations/member-policies.ts'
import { readPoolGroup2iState } from './planners/upgrade-status.ts'

const closeOp = POOL_GROUP_DRIVEN_LANE_OPERATIONS.closePoolGroupLanes
const materializeOp = POOL_GROUP_DRIVEN_LANE_OPERATIONS.materializePoolGroupLanes
const assignOp = POOL_GROUP_MEMBER_POLICY_OPERATIONS.assignPoolGroupMemberPolicies
const closeParams = (payer: PublicKey = POOL_OWNER) => ({
  ...base(payer),
  remoteChainSelector: SEPOLIA,
  tokenAddresses: [MINT.toBase58()],
  confirmInFlightDrained: [lane0],
  confirmRemoteOutboundStopped: [lane0],
})
const refused = (name: string) => (e: unknown) =>
  e instanceof CCTParamsInvalidError && e.message.includes(name)

/** A driven lane of member 0 at lane epoch `laneEpoch`, member epoch `memberEpoch`, refs `refs`. */
function closeAccounts(o: {
  refs: number[]
  laneEpoch: number
  memberEpoch: number
  chains?: bigint[]
  groupMode?: 'off' | 'allMembers'
  record?: 'off' | 'allMembers' | null
}) {
  const a = drivenLane(o.laneEpoch)
  for (const [k, v] of groupAccounts({ record: { laneMode: o.groupMode ?? 'allMembers' } }))
    a.set(k, v)
  put(
    a,
    poolGroupPdas.groupMember(PROGRAM, MINT),
    memberData({ refs: o.refs, epoch: o.memberEpoch, chains: o.chains ?? [], paid: [SEPOLIA] }),
  )
  put(a, STATE, boundState(o.memberEpoch))
  put(a, POLICY3, policyData(['connection', 'remotePool', 'fee']))
  if (o.record !== null) put(a, RECORD3, recordData({ mode: o.record ?? 'allMembers' }))
  return a
}

// ─── MJ-1 ─────────────────────────────────────────────────────────────────────────────────────

describe('S11g MJ-1: a close after its resync passes the records the resynced lane references', () => {
  it('FEE on policy 3 (CONNECTION on the group): the close carries policy 3 record; the program accepts', async () => {
    const a = closeAccounts({ refs: [0, 4, 0, 0, 0, 0], laneEpoch: 0, memberEpoch: 5 })
    const chain = refusingChainOf(a, {
      resyncRecordsExist: true,
      closeAfterResyncPassesRecords: true,
      staleWithoutResync: true,
    })
    const result = await closeOp.generate(chain, closeParams())
    const close = programIxs(result).find((i) => nameOf(i) === 'closeGroupLanes')!
    assert.ok(close.keys.some((k) => k.pubkey.equals(RECORD3)))
  })
})

// ─── MJ-2 ─────────────────────────────────────────────────────────────────────────────────────

describe("S11g MJ-2: close admission follows the member's named CONNECTION record", () => {
  it("policy 3's record off, the group's on, the member lists the chain: anyone may close (not admitted)", async () => {
    const a = closeAccounts({
      refs: [4, 0, 0, 0, 0, 0],
      laneEpoch: 5,
      memberEpoch: 5,
      chains: [SEPOLIA],
      groupMode: 'allMembers',
      record: 'off',
    })
    const result = await closeOp.generate(refusingChainOf(a, {}), closeParams())
    assert.ok(programIxs(result).some((i) => nameOf(i) === 'closeGroupLanes'))
  })

  it("policy 3's record admits, the group's is off: still enabled, refused by the SDK (not built for the program to refuse)", async () => {
    const a = closeAccounts({
      refs: [4, 0, 0, 0, 0, 0],
      laneEpoch: 5,
      memberEpoch: 5,
      chains: [SEPOLIA],
      groupMode: 'off',
      record: 'allMembers',
    })
    await assert.rejects(
      closeOp.generate(refusingChainOf(a, { stillEnabled: true }), closeParams()),
      (e: unknown) =>
        e instanceof CCTParamsInvalidError &&
        e.context.param === 'tokenAddresses' &&
        /GroupLaneStillEnabled/.test(e.message),
    )
    // a crank (no tokenAddresses named) skips it instead of throwing
    const crank = await closeOp
      .generate(refusingChainOf(a, { stillEnabled: true }), {
        ...closeParams(),
        tokenAddresses: undefined,
      })
      .catch((e: unknown) => e)
    assert.ok(!(crank instanceof Error) || !/GroupLaneStillEnabled/.test(crank.message))
  })
})

// ─── MJ-3 ─────────────────────────────────────────────────────────────────────────────────────

describe('S11g MJ-3: materialize', () => {
  /** Member 0 lists Sepolia, has no lane there, refs `refs`; the group record admits. */
  const accountsWith = (
    refs: number[],
    o: { record?: boolean; rateLimitDecimals?: number } = {},
  ) => {
    const a = groupAccounts({
      record: {
        laneMode: 'allMembers',
        ...(o.rateLimitDecimals !== undefined && { rateLimitDecimals: o.rateLimitDecimals }),
      },
    })
    put(a, poolGroupPdas.groupMember(PROGRAM, MINT), memberData({ refs, chains: [SEPOLIA] }))
    put(a, STATE, ownedState())
    put(a, POLICY3, policyData(['fee', 'rateLimit']))
    if (o.record !== false) put(a, RECORD3, recordData({ mode: 'allMembers' }))
    return a
  }
  const params = {
    ...base(POOL_OWNER),
    remoteChainSelector: SEPOLIA,
    tokenAddresses: [MINT.toBase58()],
  }

  it('(a) FEE named, RATE_LIMIT on the group with other decimals: the binding pre-check still applies', async () => {
    await assert.rejects(
      materializeOp.generate(
        refusingChainOf(accountsWith([0, 4, 0, 0, 0, 0], { rateLimitDecimals: 18 }), {}),
        params,
      ),
      (e: unknown) => e instanceof CCTParamsInvalidError && /decimals/i.test(e.message),
    )
  })

  it('(b) a member whose resync record is missing is left out and reported, never failing the chunk', async () => {
    const a = accountsWith([0, 4, 0, 0, 0, 0], { record: false })
    const result = await materializeOp.generate(refusingChainOf(a, { resyncRecordsExist: true }), {
      ...params,
      tokenAddresses: undefined,
    })
    assert.ok(!programIxs(result).some((i) => nameOf(i) === 'materializeGroupLanes'))
    assert.ok(result.findings.some((f) => f.check === 'LANE_ASSIGNMENT_STALE'))
  })
})

// ─── MJ-5 ─────────────────────────────────────────────────────────────────────────────────────

describe("S11g MJ-5: the recheck judges the proposal's own instructions", () => {
  it('a close proposal whose bundled resync was dropped does not re-check ok', async () => {
    const a = closeAccounts({ refs: [0, 4, 0, 0, 0, 0], laneEpoch: 0, memberEpoch: 5 })
    const rules = {
      resyncRecordsExist: true,
      closeAfterResyncPassesRecords: true,
      staleWithoutResync: true,
    }
    const chain = refusingChainOf(a, rules)
    const result = await closeOp.generate(chain, closeParams())
    assert.ok(result.snapshot)
    const ok = await closeOp.recheck(
      chain,
      { program: PROGRAM, group: GROUP },
      result.snapshot,
      result.transactions,
    )
    assert.equal(ok.ok, true)
    const dropped = result.transactions.map((t) => ({
      ...t,
      instructions: t.instructions.filter((i) => nameOf(i) !== 'assignLanePolicies'),
    }))
    const check = await closeOp.recheck(
      chain,
      { program: PROGRAM, group: GROUP },
      result.snapshot,
      dropped,
    )
    assert.equal(check.ok, false)
  })
})

// ─── M3 / M10 ───────────────────────────────────────────────────────────────────────────────────

describe('S11g mn-1: assign_member_policies order and the notice defaults', () => {
  it('named → named: [system, new Policy (w), old Policy (w), …]', async () => {
    const a = groupAccounts({ inline: [['CONFIG_ROLE', [HOLDER]]] })
    put(a, poolGroupPdas.groupMember(PROGRAM, MINT), memberData({ refs: [0, 4, 0, 0, 0, 0] }))
    put(a, STATE, ownedState())
    put(a, POLICY3, policyData(['fee']))
    const policy5 = poolGroupPdas.policy(PROGRAM, GROUP, 5)
    put(a, policy5, policyData(['fee'], 0, 5))
    const result = await assignOp.generate(refusingChainOf(a, {}), {
      ...base(HOLDER),
      policyType: 'fee',
      policyId: 5,
      tokenAddresses: [MINT.toBase58()],
      resync: false,
    })
    const ix = programIxs(result).find((i) => nameOf(i) === 'assignMemberPolicies')!
    assert.deepEqual(
      ix.keys.slice(5, 7).map((k) => [k.pubkey.toBase58(), k.isWritable]),
      [
        [policy5.toBase58(), true],
        [POLICY3.toBase58(), true],
      ],
    )
  })

  it('under the notice: equal records but different defaults are refused (the program compares defaults)', async () => {
    const a = groupAccounts({
      inline: [['SECURITY_ROLE', [HOLDER]]],
      patch: (v) => {
        Object.assign(v, { minCcvActivationDelay: bn(3600) })
        const security = (v.defaultPolicy as { security: { current: { outbound: PublicKey[] } } })
          .security
        security.current.outbound = [CCV]
      },
    })
    put(a, poolGroupPdas.groupMember(PROGRAM, MINT), memberData())
    put(a, STATE, ownedState())
    put(a, POLICY3, policyData(['security']))
    put(a, RECORD3, recordData())
    await assert.rejects(
      assignOp.generate(refusingChainOf(a, {}), {
        ...base(HOLDER),
        policyType: 'security',
        policyId: 3,
        tokenAddresses: [MINT.toBase58()],
        resync: false,
      }),
      (e: unknown) => refused('CcvChangeNeedsNotice')(e) && /the default/.test(String(e)),
    )
  })
})

// ─── MJ-4 and the minors ────────────────────────────────────────────────────────────────────────

describe('S11g MJ-4 and minors', () => {
  it('MJ-4: the member assignment is judged (its snapshot carries a guard-inputs hash)', async () => {
    const a = groupAccounts({ inline: [['CONFIG_ROLE', [HOLDER]]] })
    put(a, poolGroupPdas.groupMember(PROGRAM, MINT), memberData())
    put(a, STATE, ownedState())
    put(a, POLICY3, policyData(['fee']))
    const result = await assignOp.generate(refusingChainOf(a, {}), {
      ...base(HOLDER),
      policyType: 'fee',
      policyId: 3,
      tokenAddresses: [MINT.toBase58()],
    })
    assert.ok(result.snapshot)
    assert.notEqual(result.snapshot.guardInputsHash, 'none')
  })

  it('mn-2: a 2h-era driven lane with CONNECTION inline is a pinned lane', async () => {
    const a = drivenLane(0, { sources: [0, 1, 1, 1] })
    for (const [k, v] of groupAccounts()) a.set(k, v)
    const state = await readPoolGroup2iState(
      refusingChainOf(a, {}),
      { program: PROGRAM, group: GROUP },
      [{ mint: MINT, selector: SEPOLIA }],
    )
    assert.deepEqual(state.pinnedDrivenLanes, [lane0])
  })

  it('mn-3: a pure pause change of a named record needs a pause role', async () => {
    const op = POOL_GROUP_MEMBER_POLICY_OPERATIONS.setPoolGroupPolicyChainLanes
    const a = groupAccounts({
      inline: [
        ['CONNECTION_ROLE', [HOLDER]],
        ['PAUSER_ROLE', [POOL_OWNER]],
      ],
    })
    put(a, RECORD3, recordData({ mode: 'allMembers' }))
    const params = (payer: PublicKey) => ({
      ...base(payer),
      policyId: 3,
      remoteChainSelector: SEPOLIA,
      drivenLanesPaused: true,
    })
    await assert.rejects(
      op.generate(refusingChainOf(a, {}), params(HOLDER)),
      (e: unknown) => e instanceof CCTParamsInvalidError && e.context.param === 'authority',
    )
    const result = await op.generate(refusingChainOf(a, {}), params(POOL_OWNER))
    assert.ok(programIxs(result).some((i) => nameOf(i) === 'setGroupChainLanes'))
  })

  it('mn-7: a subset count with no record left is refused with the way out', async () => {
    const a = groupAccounts({ inline: [['CONFIG_ROLE', [HOLDER]]] })
    put(
      a,
      poolGroupPdas.groupMember(PROGRAM, MINT),
      memberData({ refs: [6, 0, 0, 0, 0, 0], count: 1 }),
    )
    put(a, STATE, ownedState())
    put(
      a,
      poolGroupPdas.policy(PROGRAM, GROUP, 5),
      policyData(['connection'], 0, 5, (v) => Object.assign(v, { chainSelectors: [] })),
    )
    await assert.rejects(
      assignOp.generate(refusingChainOf(a, {}), {
        ...base(HOLDER),
        policyType: 'connection',
        policyId: null,
        tokenAddresses: [MINT.toBase58()],
        resync: false,
      }),
      (e: unknown) =>
        refused('TokenHasConfig')(e) && /initPoolGroupPolicyChainRecord/.test(String(e)),
    )
  })

  it('mn-8: an unbound named RATE_LIMIT policy is RateLimitDecimalsUnbound', async () => {
    const a = groupAccounts({ inline: [['CONFIG_ROLE', [HOLDER]]] })
    put(a, poolGroupPdas.groupMember(PROGRAM, MINT), memberData())
    put(a, STATE, ownedState())
    put(a, POLICY3, policyData(['rateLimit']))
    await assert.rejects(
      assignOp.generate(refusingChainOf(a, {}), {
        ...base(HOLDER),
        policyType: 'rateLimit',
        policyId: 3,
        tokenAddresses: [MINT.toBase58()],
        resync: false,
      }),
      refused('RateLimitDecimalsUnbound'),
    )
  })
})
