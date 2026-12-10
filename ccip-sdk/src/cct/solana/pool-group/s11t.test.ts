/**
 * Round 7 (note 45 decision 3): a follow-up's `inputs` are its op's params. Each follow-up below,
 * built by the SDK's own producers, is passed straight back to its op (`{ ...ref, payer, ...inputs }`)
 * on a chain with no accounts: the op's param validation (`prepare`) must accept it, so the op gets
 * as far as reading the pool group (`no pool group at …`). The type map (`follow-ups.ts`) makes the
 * same guarantee at compile time for every follow-up the SDK builds.
 */

import { Buffer } from 'buffer'
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { Keypair, PublicKey, SYSVAR_CLOCK_PUBKEY } from '@solana/web3.js'

import '../../../index.ts'
import {
  HOLDER,
  OWNER,
  POLICY3,
  RECORD3,
  SYSVAR_OWNER,
  base,
  chainOf,
  groupAccounts,
  policyData,
  put,
  recordData,
} from './__tests__/b1-fixtures.ts'
import {
  EVM,
  accountsWith,
  chainFrom,
  distinct,
  upsertOf,
} from './__tests__/member-list-fixtures.ts'
import { type PoolGroupStateTail, poolGroupPdas } from './accounts.ts'
import {
  GROUP,
  MINT,
  NOW,
  PROGRAM,
  SEPOLIA,
  account,
  bn,
  chainWith,
  clockData,
  encodeType,
  inputOf,
} from './fixtures.test.helpers.ts'
import {
  type PoolGroupExternalStep,
  type PoolGroupFollowUpCaller,
  poolGroupFollowUpParams,
} from './follow-ups.ts'
import type { MemberSectionEntry } from './member-remote-tokens.ts'
import { POOL_GROUP_BIND_OPERATIONS } from './operations/bind-members.ts'
import { POOL_GROUP_BINDING_OPERATIONS } from './operations/binding.ts'
import { POOL_GROUP_CHAIN_OPERATIONS } from './operations/chains.ts'
import { POOL_GROUP_DRIVEN_LANE_OPERATIONS } from './operations/driven-lanes.ts'
import { POOL_GROUP_FEE_TOKEN_OPERATIONS } from './operations/fee-tokens.ts'
import { POOL_GROUP_EXIT_OPERATIONS } from './operations/group-exit.ts'
import { POOL_GROUP_FENCE_OPERATIONS } from './operations/group-sync.ts'
import { POOL_GROUP_HOOK_OPERATIONS } from './operations/hook-writes.ts'
import { POOL_GROUP_LANE_OPERATIONS } from './operations/lanes.ts'
import { POOL_GROUP_LIFECYCLE_OPERATIONS, postMigrationFollowUps } from './operations/lifecycle.ts'
import { POOL_GROUP_MEMBER_ADMIN_OPERATIONS } from './operations/member-admin.ts'
import { POOL_GROUP_MEMBER_CCV_OPERATIONS } from './operations/member-ccvs.ts'
import { POOL_GROUP_MEMBER_POLICY_OPERATIONS } from './operations/member-policies.ts'
import { POOL_GROUP_MEMBERSHIP_OPERATIONS } from './operations/membership.ts'
import {
  POOL_GROUP_MIGRATION_OPERATIONS,
  parityMigrationFollowUps,
} from './operations/migration.ts'
import { POOL_GROUP_PAUSE_OPERATIONS } from './operations/pauses.ts'
import { POOL_GROUP_POLICY_OPERATIONS } from './operations/policies.ts'
import { POOL_GROUP_PROVIDER_OPERATIONS } from './operations/providers.ts'
import { POOL_GROUP_RECORD_OPERATIONS } from './operations/record-entries.ts'
import { POOL_GROUP_MEMBER_STATE_OPERATIONS } from './operations/router-rmn.ts'
import { POOL_GROUP_SECURITY_OPERATIONS } from './operations/security.ts'
import { POOL_GROUP_TOKEN_PAUSE_OPERATIONS, pauseSlotPlan } from './operations/token-pause.ts'
import { ccvSyncFollowUps } from './operations/write-common.ts'
import { runbookSteps } from './planners/upgrade-status.ts'
import type { PoolGroupLane2iState, PoolGroupTokenPauseProposal } from './types.ts'
import type { PoolGroupFollowUp } from './write-types.ts'

/** Every pool-group write op, by name (what `follow-ups.ts` types). */
const OPS: Record<string, { generate(chain: never, params: never): Promise<unknown> }> = {
  ...POOL_GROUP_BIND_OPERATIONS,
  ...POOL_GROUP_BINDING_OPERATIONS,
  ...POOL_GROUP_CHAIN_OPERATIONS,
  ...POOL_GROUP_DRIVEN_LANE_OPERATIONS,
  ...POOL_GROUP_FEE_TOKEN_OPERATIONS,
  ...POOL_GROUP_EXIT_OPERATIONS,
  ...POOL_GROUP_FENCE_OPERATIONS,
  ...POOL_GROUP_HOOK_OPERATIONS,
  ...POOL_GROUP_LANE_OPERATIONS,
  ...POOL_GROUP_LIFECYCLE_OPERATIONS,
  ...POOL_GROUP_MEMBER_ADMIN_OPERATIONS,
  ...POOL_GROUP_MEMBER_CCV_OPERATIONS,
  ...POOL_GROUP_MEMBER_POLICY_OPERATIONS,
  ...POOL_GROUP_MEMBERSHIP_OPERATIONS,
  ...POOL_GROUP_MIGRATION_OPERATIONS,
  ...POOL_GROUP_PAUSE_OPERATIONS,
  ...POOL_GROUP_POLICY_OPERATIONS,
  ...POOL_GROUP_PROVIDER_OPERATIONS,
  ...POOL_GROUP_RECORD_OPERATIONS,
  ...POOL_GROUP_MEMBER_STATE_OPERATIONS,
  ...POOL_GROUP_SECURITY_OPERATIONS,
  ...POOL_GROUP_TOKEN_PAUSE_OPERATIONS,
}

const PAYER = Keypair.generate().publicKey
/** The caller's part of a follow-up run: its group ref (each form) and live-check options. */
const CALLERS: PoolGroupFollowUpCaller[] = [
  { poolProgramAddress: PROGRAM.toBase58(), poolGroupAddress: GROUP.toBase58() },
  { poolProgramAddress: PROGRAM.toBase58(), poolGroupId: Keypair.generate().publicKey.toBase58() },
  {
    poolProgramAddress: PROGRAM.toBase58(),
    poolGroupAddress: GROUP.toBase58(),
    expectedOwner: Keypair.generate().publicKey.toBase58(),
    getChain: () => Promise.reject(new Error('no remote chain in this test')),
    concurrency: 2,
  },
]

/**
 * Runs `f` as returned on a chain with no accounts. The op validates its params (`prepare`) before
 * any chain read, so the follow-up's inputs are accepted when the op reaches the chain: whatever it
 * then refuses (no group, no lane) is state, not params.
 */
async function runsAsReturned(f: PoolGroupFollowUp | PoolGroupTokenPauseProposal): Promise<void> {
  const op = OPS[f.operation]
  assert.ok(op && isWrite(f), `${f.operation} is a pool-group write op`)
  assert.ok(f.inputs, `${f.operation}: the follow-up carries its inputs`)
  // review r7 m-1: every ref form the caller may hold, with its live-check options
  for (const caller of CALLERS) {
    const params: object | undefined = poolGroupFollowUpParams(f, caller)
    assert.ok(params)
    await reachesTheChain(f.operation, op, { ...params, payer: PAYER.toBase58() })
  }
}

type WriteFollowUp = Exclude<PoolGroupFollowUp, { operation: PoolGroupExternalStep }>
/** A follow-up of a write op (the external steps are not ops). */
const isWrite = (
  f: PoolGroupFollowUp | PoolGroupTokenPauseProposal,
): f is WriteFollowUp | PoolGroupTokenPauseProposal => f.operation in OPS

/** Whether `op` accepts `params` (its `prepare`): the op then reads the chain. */
async function reachesTheChain(name: string, op: object, params: object): Promise<void> {
  const chain = chainWith(new Map(), { features: '2i-d' })
  let reads = 0
  const connection: object = chain.connection
  for (const method of [
    'getAccountInfo',
    'getMultipleAccountsInfo',
    'getMultipleAccountsInfoAndContext',
    'simulateTransaction',
  ]) {
    const inner: unknown = Reflect.get(connection, method)
    if (typeof inner !== 'function') continue
    Reflect.set(connection, method, (...args: unknown[]) => {
      reads++
      return Reflect.apply(inner, connection, args)
    })
  }
  const run = Promise.resolve().then(() =>
    Reflect.apply(Reflect.get(op, 'generate'), op, [chain, params]),
  )
  const show = JSON.stringify(params, (_k, v: unknown) =>
    typeof v === 'bigint' ? `${v}` : typeof v === 'function' ? 'fn' : v,
  )
  await assert.rejects(run, (e: unknown) => {
    assert.ok(reads > 0, `${name} refused ${show} before any read: ${String(e)}`)
    return true
  })
}

const runnable = (steps: readonly PoolGroupFollowUp[] | undefined) =>
  (steps ?? []).filter((f) => f.inputs !== undefined && f.operation in OPS)

type Source = { memberUniform: object } | { memberList: object }
const UNIFORM: MemberSectionEntry = { chains: [], token: Buffer.alloc(32, 0x5a), decimals: 9 }
/** A chain the member does not list, where it has a lane its source serves. */
const SERVED = EVM[200]!
const servedLane = { tokenAddress: MINT.toBase58(), remoteChainSelector: SERVED }
function withSource(section: MemberSectionEntry[], source: Source) {
  const a = accountsWith(section, {
    payers: [SERVED],
    patch: (g) => {
      const ext: unknown = g.ext
      if (typeof ext === 'object' && ext) Object.assign(ext, { extRevision: 1, providerFlags: 1 })
    },
  })
  a.set(poolGroupPdas.providerConfig(PROGRAM, GROUP, PublicKey.default).toBase58(), {
    owner: PROGRAM,
    data: account(
      'ProviderConfig',
      encodeType('ProviderConfig', (v) => {
        Object.assign(v, {
          version: 1,
          group: GROUP,
          scope: PublicKey.default,
          remoteTokenSource: source,
        })
      }),
    ),
  })
  return a
}
const remoteTokens = POOL_GROUP_MEMBERSHIP_OPERATIONS.setPoolGroupMemberRemoteTokens

describe('round 7: follow-ups run as returned', () => {
  it("setPoolGroupMemberRemoteTokens' resync: one materializePoolGroupLanes per chain, with resync", async () => {
    const r = await remoteTokens.generate(
      chainFrom(withSource([...distinct(0, 2), UNIFORM], { memberUniform: {} })),
      {
        ...base(HOLDER),
        uniformRemoteTokens: [
          {
            tokenAddress: MINT.toBase58(),
            remoteToken: { token: `0x${'66'.repeat(32)}`, decimals: 6 },
          },
        ],
      },
    )
    const resyncs = (r.followUps ?? []).filter((f) => f.operation === 'materializePoolGroupLanes')
    assert.deepEqual(
      resyncs.map((f) => f.inputs),
      [{ remoteChainSelector: SERVED, tokenAddresses: [MINT.toBase58()], resync: true }],
    )
    for (const f of resyncs) await runsAsReturned(f)
  })

  it("setPoolGroupMemberRemoteTokens' close of the dropped lanes: one closePoolGroupLanes per chain", async () => {
    const r = await remoteTokens.generate(
      chainFrom(withSource(distinct(0, 2), { memberList: {} })),
      {
        ...base(HOLDER),
        upsert: upsertOf(2, 1),
        confirmDroppedLanes: [servedLane],
      },
    )
    assert.deepEqual(r.staleLanes, [servedLane])
    const closes = (r.followUps ?? []).filter((f) => f.operation === 'closePoolGroupLanes')
    // review r7 m-2: the close refuses a lane not confirmed drained, which only the caller can
    // confirm: known inputs, never runnable-looking ones
    assert.deepEqual(
      closes.map((f) => [f.inputs, 'knownInputs' in f ? f.knownInputs : undefined]),
      [[undefined, { remoteChainSelector: SERVED, tokenAddresses: [MINT.toBase58()] }]],
    )
    // with the caller's confirmations added, the op accepts the params
    for (const f of closes) {
      const known = 'knownInputs' in f ? f.knownInputs : undefined
      assert.ok(known)
      await reachesTheChain('closePoolGroupLanes', OPS.closePoolGroupLanes!, {
        ...CALLERS[0],
        ...known,
        confirmInFlightDrained: [servedLane],
        payer: PAYER.toBase58(),
      })
    }
  })

  it('the post-migration steps (grant, fee recipient, revokes)', async () => {
    const owner = Keypair.generate().publicKey.toBase58()
    const steps = postMigrationFollowUps(owner, { policyAdmin: owner, connectionAdmin: null }, null)
    assert.ok(runnable(steps).length >= 3)
    for (const f of runnable(steps)) await runsAsReturned(f)
  })

  it('the CCV syncs of a judgement: member sync, group and named-policy lane-copy syncs', async () => {
    const t = Keypair.generate().publicKey.toBase58()
    const judgement = {
      failingClosed: [
        { tokenAddress: t, remoteChainSelector: SEPOLIA, code: 'GroupCcvsNotSynced' },
        { tokenAddress: MINT.toBase58(), remoteChainSelector: SEPOLIA, mintCopy: true },
      ],
    }
    const steps = [...ccvSyncFollowUps(judgement, 'why'), ...ccvSyncFollowUps(judgement, 'why', 3)]
    assert.deepEqual(
      steps.map((f) => f.operation),
      [
        'syncPoolGroupMemberCCVs',
        'syncPoolGroupCCVs',
        'syncPoolGroupMemberCCVs',
        'syncPoolGroupPolicyCCVs',
      ],
    )
    for (const f of steps) await runsAsReturned(f)
  })

  it('the parity migration runbook: every step with inputs runs; the others say what they lack', async () => {
    const steps = parityMigrationFollowUps({ chainSelectors: [SEPOLIA] })
    for (const f of runnable(steps)) await runsAsReturned(f)
    // the reset needs the lanes the FTF init lists: known inputs only, never unrunnable inputs
    const reset = steps.find((f) => f.operation === 'resetPoolGroupLaneBuckets')
    assert.equal(reset?.inputs, undefined)
    assert.ok(reset && 'knownInputs' in reset)
  })

  it('the 2i upgrade runbook (per chain: FTF init, lane migration, stamps; member sync)', async () => {
    const lane = (o: Partial<PoolGroupLane2iState>): PoolGroupLane2iState => ({
      tokenAddress: MINT.toBase58(),
      remoteChainSelector: SEPOLIA,
      revision: 0,
      synced: false,
      ccvInlineLockedUntil: 0n,
      feeBps10000: false,
      needsFtfBuckets: true,
      memberTypes: 0,
      driver: false,
      pinnedDriven2h: false,
      ccvFromMint: false,
      securityFromRecord: true,
      ...o,
    })
    const steps = runbookSteps(
      [{ remoteChainSelector: SEPOLIA, version: 1 }],
      [lane({}), lane({ revision: 1, remoteChainSelector: EVM[3]! })],
      [2],
      { memberSync: true },
    )
    assert.ok(runnable(steps).length >= 4)
    for (const f of runnable(steps)) await runsAsReturned(f)
  })

  it('the token pause plan: each proposal with inputs runs (pauses, bind, release)', async () => {
    const tail = (
      o: Partial<Extract<PoolGroupStateTail, { layout: 'group64' }>>,
    ): PoolGroupStateTail => ({
      layout: 'group64',
      group: Keypair.generate().publicKey.toBase58(),
      pausedOutbound: false,
      pausedInbound: false,
      member: false,
      left: false,
      memberIndex: 0,
      linkedLaneCount: 0,
      assignmentEpoch: 0,
      leftAt: 0n,
      suffixBytes: 0,
      ...o,
    })
    const owner = Keypair.generate().publicKey
    const plans = [
      pauseSlotPlan(GROUP, owner, owner, { layout: 'none' }, MINT, [SEPOLIA]),
      pauseSlotPlan(GROUP, owner, owner, tail({ group: GROUP.toBase58() }), MINT, [SEPOLIA]),
      pauseSlotPlan(GROUP, owner, owner, tail({ member: true }), MINT, [SEPOLIA]),
      pauseSlotPlan(GROUP, owner, owner, tail({ left: true }), MINT, [SEPOLIA]),
    ]
    const proposals = plans.flatMap((p) => p.proposals)
    assert.deepEqual([...new Set(proposals.map((p) => p.operation))].sort(), [
      'bindPoolGroupMembers',
      'joinPoolGroup',
      'releasePoolGroupLeftSlot',
      'setPoolGroupLanePause',
      'setPoolGroupTokenPause',
    ])
    for (const p of proposals) if (p.inputs) await runsAsReturned(p)
    // the join needs the member's remote tokens: no inputs, the token in context
    const join = proposals.find((p) => p.operation === 'joinPoolGroup')
    assert.equal(join?.inputs, undefined)
    assert.deepEqual(join?.context, { tokenAddress: MINT.toBase58() })
  })

  it('a follow-up typed by the map: the compiler holds the op to its params', () => {
    // this compiles only because the inputs are setPoolGroupLanePause's (tokenAddress, chains)
    const f: PoolGroupFollowUp = {
      operation: 'setPoolGroupLanePause',
      reason: 'why',
      inputs: {
        tokenAddress: MINT.toBase58(),
        remoteChainSelectors: [SEPOLIA],
        pausedOutbound: true,
      },
    }
    assert.equal(f.operation, 'setPoolGroupLanePause')
  })
})

describe('round 7 fixes: follow-ups the review found unrunnable', () => {
  const OTHER = EVM[3]!

  it("review r7 M-1: a named policy's schedule replacing a pending set syncs the policy's chains only", async () => {
    // a 2-chain group; policy 3 holds a record on Sepolia only, with a pending set to replace
    const accounts = groupAccounts({
      inline: [['SECURITY_ROLE', [HOLDER]]],
      patch: (v) => Object.assign(v, { chainSelectors: [bn(SEPOLIA), bn(OTHER)] }),
    })
    put(
      accounts,
      POLICY3,
      policyData(['security'], 0, 3, (v) => {
        const security: unknown = Reflect.get(Object(Reflect.get(v, 'defaultPolicy')), 'security')
        assert.ok(typeof security === 'object' && security)
        Reflect.set(security, 'pending', {
          outbound: [Keypair.generate().publicKey],
          inbound: [],
          epoch: bn(9n),
          activatesAt: bn(NOW + 86_400n),
        })
      }),
    )
    put(accounts, RECORD3, recordData())
    const r = await POOL_GROUP_SECURITY_OPERATIONS.schedulePoolGroupCCVs.generate(
      chainOf(accounts, '2i-d'),
      {
        ...base(HOLDER),
        policyId: 3,
        outbound: ['default'],
        inbound: ['default'],
        activatesAt: NOW + 30n * 86_400n,
      },
    )
    const syncs = (r.followUps ?? []).filter((f) => f.operation === 'syncPoolGroupPolicyCCVs')
    assert.deepEqual(
      syncs.map((f) => inputOf(f, 'remoteChainSelector')),
      [SEPOLIA],
    )
    // and the op's plan takes it: no PolicyRecordMissing
    for (const f of syncs) {
      const params = poolGroupFollowUpParams(f, {
        poolProgramAddress: PROGRAM.toBase58(),
        poolGroupAddress: GROUP.toBase58(),
      })
      assert.ok(params)
      await POOL_GROUP_SECURITY_OPERATIONS.syncPoolGroupPolicyCCVs
        .generate(chainOf(accounts, '2i-d'), { ...params, payer: HOLDER.toBase58() })
        .catch((e: unknown) => assert.doesNotMatch(String(e), /PolicyRecordMissing/))
    }
  })

  it('review r7 m-1: a follow-up on the group a token left runs there, whatever the caller ref', () => {
    const holder = Keypair.generate().publicKey.toBase58()
    const tail: PoolGroupStateTail = {
      layout: 'group64',
      group: holder,
      pausedOutbound: false,
      pausedInbound: false,
      member: false,
      left: true,
      memberIndex: 0,
      linkedLaneCount: 0,
      assignmentEpoch: 0,
      leftAt: 0n,
      suffixBytes: 0,
    }
    const release = pauseSlotPlan(GROUP, OWNER, OWNER, tail, MINT, []).proposals.find(
      (p) => p.operation === 'releasePoolGroupLeftSlot',
    )
    assert.ok(release)
    for (const caller of CALLERS) {
      const params: object | undefined = poolGroupFollowUpParams(release, caller)
      assert.ok(params)
      assert.equal(Reflect.get(params, 'poolGroupAddress'), holder)
      assert.equal(Reflect.get(params, 'poolGroupId'), undefined)
      assert.equal(Reflect.get(params, 'expectedOwner'), undefined)
    }
  })

  it("review r7 m-1: the caller's live-check options reach a follow-up", () => {
    const params: object | undefined = poolGroupFollowUpParams(
      {
        operation: 'materializePoolGroupLanes',
        reason: 'why',
        inputs: { remoteChainSelector: SEPOLIA, tokenAddresses: [MINT.toBase58()] },
      },
      CALLERS[2]!,
    )
    assert.ok(params)
    assert.equal(Reflect.get(params, 'getChain'), CALLERS[2]!.getChain)
    assert.equal(Reflect.get(params, 'concurrency'), 2)
    assert.equal(Reflect.get(params, 'expectedOwner'), CALLERS[2]!.expectedOwner)
  })

  it('review r7 m-3: the createPoolGroup resume keeps an authority other than the payer', async () => {
    const authority = Keypair.generate().publicKey
    const chains = Array.from({ length: 40 }, (_, i) => EVM[i]!)
    const r = await POOL_GROUP_LIFECYCLE_OPERATIONS.createPoolGroup.generate(
      chainOf(
        new Map([[SYSVAR_CLOCK_PUBKEY.toBase58(), { data: clockData(), owner: SYSVAR_OWNER }]]),
        '2i-d',
      ),
      {
        poolProgramAddress: PROGRAM.toBase58(),
        poolGroupId: Keypair.generate().publicKey.toBase58(),
        initialChains: chains,
        initialRoles: { CONFIG_ROLE: [authority.toBase58()] },
        rateLimitDecimals: 9,
        authority: authority.toBase58(),
        payer: PAYER.toBase58(),
        budget: { computeUnitPrice: 0 },
      },
    )
    const resume = r.followUps?.find((f) => f.operation === 'createPoolGroup')
    assert.ok(resume, 'the chains did not fit one transaction')
    assert.equal(inputOf(resume, 'authority'), authority.toBase58())
  })
})
