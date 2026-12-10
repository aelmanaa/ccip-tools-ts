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

import { Keypair, PublicKey } from '@solana/web3.js'

import '../../../index.ts'
import { HOLDER, base } from './__tests__/b1-fixtures.ts'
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
  PROGRAM,
  SEPOLIA,
  account,
  chainWith,
  encodeType,
} from './fixtures.test.helpers.ts'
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
import type { PoolGroupLane2iState } from './types.ts'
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
/** The caller's part of a follow-up run: the group and the signer. */
const REF = { poolProgramAddress: PROGRAM.toBase58(), poolGroupAddress: GROUP.toBase58() }

/**
 * Runs `f` as returned on a chain with no accounts. The op validates its params (`prepare`) before
 * any chain read, so the follow-up's inputs are accepted when the op reaches the chain: whatever it
 * then refuses (no group, no lane) is state, not params.
 */
async function runsAsReturned(f: { operation: string; inputs?: object }): Promise<void> {
  const op = OPS[f.operation]
  assert.ok(op, `${f.operation} is a pool-group write op`)
  assert.ok(f.inputs, `${f.operation}: the follow-up carries its inputs`)
  const chain = chainWith(new Map(), { features: '2i-d' })
  let reads = 0
  const connection: object = chain.connection
  for (const name of [
    'getAccountInfo',
    'getMultipleAccountsInfo',
    'getMultipleAccountsInfoAndContext',
    'simulateTransaction',
  ]) {
    const inner: unknown = Reflect.get(connection, name)
    if (typeof inner !== 'function') continue
    Reflect.set(connection, name, (...args: unknown[]) => {
      reads++
      return Reflect.apply(inner, connection, args)
    })
  }
  const params = { ...REF, ...f.inputs, payer: PAYER.toBase58() }
  const run = Promise.resolve().then(() =>
    Reflect.apply(Reflect.get(op, 'generate'), op, [chain, params]),
  )
  const show = JSON.stringify(f.inputs, (_k, v: unknown) => (typeof v === 'bigint' ? `${v}` : v))
  await assert.rejects(run, (e: unknown) => {
    assert.ok(
      reads > 0,
      `${f.operation} refused its follow-up inputs ${show} before any read: ${String(e)}`,
    )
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
    assert.deepEqual(
      closes.map((f) => f.inputs),
      [{ remoteChainSelector: SERVED, tokenAddresses: [MINT.toBase58()] }],
    )
    for (const f of closes) await runsAsReturned(f)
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
