/**
 * S9d units (program 2h groups 3-4, chainlink-ccip-solana-2h 5c03c42): the S9c review fixes (the
 * 1.6-lane warning's own id, the lock refusal without a detach, the routed warning ids, the close
 * without a pause on an attested remote stop), the migration's membership lists
 * (`applyGroupMembership`), its member-lane resolution, bind, cutover stops and refusals, the fee
 * tokens step, the removal modes (a bound member's leave in one owner transaction, the unbound
 * pause flow with the unpause in the unlink, the deregistration), the leave table under Squads, the
 * binding's FTF pair and the onboarding's fee tokens.
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { BN } from '@coral-xyz/anchor'
import { Keypair, PublicKey, TransactionInstruction } from '@solana/web3.js'

import '../../../index.ts'
import { networkInfo } from '../../../networks.ts'
import type { SolanaChain } from '../../../solana/index.ts'
import { CCTParamsInvalidError } from '../../errors.ts'
import { MULTI_TOKEN_POOL_LANE_CHECKS } from '../../multi-token-pool.ts'
import type { PoolGroupStateTail } from './accounts.ts'
import { poolGroupEventWarning } from './events.ts'
import { GROUP, MINT, PROGRAM, SEPOLIA } from './fixtures.test.helpers.ts'
import { type PoolGroupLaneState, isUnread, laneMembershipFailure } from './lane.ts'
import { laneState, slotState } from './membership.test.helpers.ts'
import { requireEngineSwapFits } from './operations/hook-writes.ts'
import { standaloneLaneCount, v1LanesUncheckedFinding } from './operations/member-slots.ts'
import { requireDrained } from './operations/members-common.ts'
import { G, PAYER, expand, statusOf } from './planners/__tests__/parity-mock.ts'
import { strandedInlineLimits } from './planners/bind-decimals.ts'
import type { PlannerContext } from './planners/context.ts'
import { cutoverProblems, unresolvedMemberLanes } from './planners/parity-members.ts'
import { type GroupMembershipRead, applyGroupMembership } from './planners/parity-membership.ts'
import { parseParity } from './planners/parity-migration.ts'
import {
  type RemovalInputs,
  expandRemovalFrom,
  leaveTableAddresses,
  parseRemoval,
} from './planners/remove-token.ts'
import type { PoolGroupParityStatus } from './planners/types.ts'
import { cutoverMembershipRule, laneOpenDirections } from './remote-lane.ts'

const OTHER_GROUP = Keypair.generate().publicKey
const mint = () => Keypair.generate().publicKey.toBase58()
const lane = (tokenAddress: string) => ({ tokenAddress, remoteChainSelector: SEPOLIA })
const parsedOf = (params: Record<string, unknown> = {}) =>
  parseParity({ poolProgramAddress: PROGRAM.toBase58(), payer: PAYER, ...params }).parsed

/** The slot fields of a `group64` tail. */
const slot = (
  group: PublicKey,
  s: { member?: boolean; left?: boolean; linkedLaneCount?: number },
): PoolGroupStateTail => ({
  layout: 'group64',
  group: group.toBase58(),
  pausedOutbound: false,
  pausedInbound: false,
  member: !!s.member,
  left: !!s.left,
  memberIndex: 0,
  linkedLaneCount: s.linkedLaneCount ?? 0,
  assignmentEpoch: 0,
  leftAt: 0n,
  suffixBytes: 0,
})

/** A membership read of `GROUP` with nothing in it. */
const readOf = (over: Partial<GroupMembershipRead> = {}): GroupMembershipRead => ({
  group: GROUP.toBase58(),
  parityCutover: false,
  chains: 1,
  policyChains: [],
  registry: null,
  members: [],
  tails: new Map(),
  lanes: [],
  standalone: new Map(),
  vaults: new Map(),
  cutOver: new Set(),
  billing: null,
  ...over,
})

/** Applies a membership read to an empty status of `GROUP`. */
function applied(read: GroupMembershipRead, groupsOfMint = new Map<string, Set<string>>()) {
  const status = statusOf({ registries: [] })
  applyGroupMembership(status, read, groupsOfMint)
  return status
}

/** A hand-linked lane of `MINT` in `GROUP`, open both ways, counted or not. */
const handLinked = (counted: boolean, stateData?: Buffer) =>
  laneState({ sources: [0, 0, 0, 0], counted }, stateData ? { state: stateData } : {})

describe('S9d: the S9c review fixes', () => {
  it('minor 2: the 1.6-lane warning has its own id and fires only for a mint with standalone lanes', () => {
    assert.deepEqual(v1LanesUncheckedFinding(MINT, 'the join', 0), [])
    const [f] = v1LanesUncheckedFinding(MINT, 'the join', 2)
    assert.equal(f!.check, 'V1_LANES_UNCHECKED')
    assert.match(f!.reason, /it has 2 already/)
    // a ChainConfigV2 lane without a group and the 1.6-only ones count; linked lanes do not
    const v2 = (group: string | null) =>
      ({ ext: group ? { poolGroupAddress: group } : null }) as never
    assert.equal(standaloneLaneCount([v2(null), v2(G)], [1n, 2n]), 3)
  })

  it('minor 3: the lock refusal without a detach names the write itself, not skipDetach', () => {
    const ix = new TransactionInstruction({
      programId: PROGRAM,
      keys: Array.from({ length: 62 }, () => ({
        pubkey: Keypair.generate().publicKey,
        isSigner: false,
        isWritable: true,
      })),
      data: Buffer.alloc(0),
    })
    assert.throws(
      () =>
        requireEngineSwapFits(
          'op',
          ix,
          PAYER as never,
          {},
          {
            records: 49,
            old: null,
            next: null,
            detached: false,
          },
        ),
      (e: unknown) =>
        e instanceof CCTParamsInvalidError &&
        e.context.param === 'engine' &&
        /with no old engine detached/.test(e.message) &&
        !/EngineSwapTooManyAccounts/.test(e.message),
    )
  })

  it('minor 4: the saturation events warn as LANE_COUNT_DRIFT; the new ids exist', () => {
    const key = Keypair.generate().publicKey
    const lrs = poolGroupEventWarning({
      name: 'LaneReleaseSaturated',
      data: {
        group: key,
        policy: null,
        remoteChainSelector: new BN(1),
        demand: new BN(2),
        laneTotal: new BN(1),
      },
    } as never)
    const mlc = poolGroupEventWarning({
      name: 'MemberLaneCountSaturated',
      data: { group: key, mint: key },
    } as never)
    assert.equal(lrs?.check, 'LANE_COUNT_DRIFT')
    assert.equal(mlc?.check, 'LANE_COUNT_DRIFT')
    for (const id of [
      'V1_LANES_UNCHECKED',
      'LANE_COUNT_DRIFT',
      'DECIMALS_BOUND',
      'OWN_POOLS_OVERFLOW',
      'MEMBER_LANE_STOPPED',
      'STATE_LAYOUT_INVALID',
    ] as const)
      assert.ok((MULTI_TOKEN_POOL_LANE_CHECKS as readonly string[]).includes(id), id)
  })

  it('M1 (removal): a close without the outbound pause needs the remote stop attested, and the drain still', () => {
    const s = handLinked(true)
    const key = lane(MINT.toBase58())
    assert.throws(() => requireDrained('op', [{ key, state: s }], [key]), /while outbound runs/)
    requireDrained('op', [{ key, state: s }], [key], [key])
    assert.throws(
      () => requireDrained('op', [{ key, state: s }], [], [key]),
      /strands inbound messages/,
    )
  })
})

describe('S9d: the migration pre-flight membership lists (applyGroupMembership)', () => {
  it('classifies hand-linked lanes by their mint slot: member (counted or not), non-member, other-group member', () => {
    const m = MINT.toBase58()
    const member = applied(
      readOf({ lanes: [handLinked(false)], tails: new Map([[m, slot(GROUP, { member: true })]]) }),
    )
    assert.deepEqual(
      member.handLinkedLanes.map((l) => [l.class, l.counted]),
      [['member', false]],
    )
    const none = applied(readOf({ lanes: [handLinked(false)], tails: new Map([[m, null]]) }))
    assert.equal(none.handLinkedLanes[0]!.class, 'nonMember')
    const other = applied(
      readOf({
        lanes: [handLinked(false)],
        tails: new Map([[m, slot(OTHER_GROUP, { member: true })]]),
      }),
    )
    assert.equal(other.handLinkedLanes[0]!.class, 'otherGroupMember')
  })

  it('members by slot; standalone lanes; vaults listed and frozen; left slots; two-group mints; capacity; layouts', () => {
    const [bound, unbound, left, elsewhere] = [mint(), mint(), mint(), mint()]
    const feeToken = mint()
    const s = applied(
      readOf({
        chains: 30,
        policyChains: [
          { policyId: 1, chains: 25 },
          { policyId: 2, chains: 3 },
        ],
        registry: {
          address: 'r',
          poolGroupAddress: GROUP.toBase58(),
          version: 2,
          nextMemberIndex: 4,
          memberCount: 4,
          boundMemberCount: 1,
          feeTokens: [feeToken],
        },
        billing: [feeToken, 'billed'],
        members: [bound, unbound, left, elsewhere],
        tails: new Map<string, PoolGroupStateTail | null>([
          [bound, slot(GROUP, { member: true, linkedLaneCount: 2 })],
          [unbound, { layout: 'none' }],
          [left, slot(OTHER_GROUP, { left: true })],
          [elsewhere, slot(OTHER_GROUP, { member: true })],
          ['slack', { layout: 'invalid', extraBytes: 48 }],
        ]),
        standalone: new Map([[unbound, [{ selector: SEPOLIA, v1Only: true }]]]),
        vaults: new Map([
          [
            bound,
            [
              { feeTokenAddress: bound, amount: 1n, frozen: false },
              { feeTokenAddress: feeToken, amount: 2n, frozen: true },
              { feeTokenAddress: 'dust', amount: 3n, frozen: false },
            ],
          ],
        ]),
        cutOver: new Set([OTHER_GROUP.toBase58()]),
      }),
      new Map([[unbound, new Set([G, OTHER_GROUP.toBase58()])]]),
    )
    assert.deepEqual(
      s.members.map((m) => [m.status, m.linkedLaneCount]),
      [
        ['bound', 2],
        ['unbound', 0],
        ['left', 0],
        ['boundElsewhere', 0],
      ],
    )
    assert.deepEqual(s.registries[0]!.unlistedBillingTokens, ['billed'])
    assert.deepEqual(s.memberStandaloneLanes, [
      { tokenAddress: unbound, remoteChainSelector: SEPOLIA, poolGroupAddress: G, v1Only: true },
    ])
    assert.deepEqual(
      s.feeVaults.map((v) => [v.feeTokenAddress === bound, v.listed, v.frozen]),
      [
        [true, true, false],
        [false, true, true],
        [false, false, false],
      ],
    )
    assert.deepEqual(s.leftSlots, [
      { tokenAddress: left, poolGroupAddress: OTHER_GROUP.toBase58(), cutOver: true },
    ])
    assert.deepEqual(s.mintsInTwoGroups, [
      { tokenAddress: unbound, poolGroupAddresses: [G, OTHER_GROUP.toBase58()].sort() },
    ])
    assert.deepEqual(
      s.chainCapacity.map((c) => [c.policyId, c.chains]),
      [
        [null, 30],
        [1, 25],
      ],
    )
    assert.deepEqual(
      s.stateLayout.map((x) => [x.tokenAddress, x.extraBytes]),
      [['slack', 48]],
    )
  })

  it('rule 6 at the cutover: a live lane of a non-member is listed; a member lane is not; after the cutover nothing', () => {
    const m = MINT.toBase58()
    const live = handLinked(true)
    const open = laneOpenDirections(live)
    assert.ok(open && (open.outbound || open.inbound), 'the fixture lane is open')
    assert.equal(cutoverMembershipRule(live), 6)
    const stops = applied(readOf({ lanes: [live], tails: new Map([[m, null]]) }))
    assert.deepEqual(stops.cutoverMembershipStops, [{ ...lane(m), poolGroupAddress: G }])
    const asMember = handLinked(true, slotState(GROUP, { member: true }))
    assert.equal(cutoverMembershipRule(asMember), null)
    const cut = applied(readOf({ lanes: [live], tails: new Map([[m, null]]), parityCutover: true }))
    assert.deepEqual(cut.cutoverMembershipStops, [])
    // the rule port and the lane read agree (rule 6 is what the program's cutover judges)
    const after: PoolGroupLaneState = {
      ...live,
      groupChain: {
        ...live.groupChain!,
        record: { ...live.groupChain!.record, parityCutover: true },
      },
    }
    const f = laneMembershipFailure(after)
    assert.ok(f && !isUnread(f) && f.code === 'LaneMintNotMember')
  })
})

describe('S9d: the member-lane resolution and the cutover refusals (pure)', () => {
  const b = mint()
  const c = mint()
  const unbound = mint()
  const status = (): PoolGroupParityStatus =>
    statusOf({
      handLinkedLanes: [
        { ...lane(b), poolGroupAddress: G, class: 'nonMember', counted: false, live: true },
        { ...lane(c), poolGroupAddress: G, class: 'otherGroupMember', counted: false, live: false },
      ],
      members: [
        { poolGroupAddress: G, tokenAddress: unbound, status: 'unbound', linkedLaneCount: 0 },
      ],
      memberStandaloneLanes: [{ ...lane(unbound), poolGroupAddress: G, v1Only: false }],
      mintsInTwoGroups: [{ tokenAddress: unbound, poolGroupAddresses: [G, 'other'] }],
      cutoverMembershipStops: [{ ...lane(b), poolGroupAddress: G }],
    })

  it('Q11: (b) and (c) block the cutover, the standalone and two-group lanes block the bind; resolve lists clear them', () => {
    const none = unresolvedMemberLanes(status(), G, parsedOf().membership)
    assert.equal(none.forCutover.length, 2)
    assert.match(none.forCutover[0]!, /\(b: /)
    assert.match(none.forCutover[1]!, /\(c: /)
    assert.equal(none.forBind.length, 2)
    const resolved = unresolvedMemberLanes(
      status(),
      G,
      parsedOf({ resolve: { detach: [lane(b)], acknowledgeStop: [lane(c), lane(unbound)] } })
        .membership,
    )
    assert.deepEqual(resolved.forCutover, [])
    // the other group's lanes are named per group; acknowledging one lane does not cover them
    assert.equal(resolved.forBind.length, 1)
    assert.match(resolved.forBind[0]!, /in other/)
  })

  it('a lane in both detach and acknowledgeStop is refused before any RPC', () => {
    assert.throws(
      () => parsedOf({ resolve: { detach: [lane(b)], acknowledgeStop: [lane(b)] } }),
      (e: unknown) => e instanceof CCTParamsInvalidError && e.context.param === 'resolve',
    )
  })

  it('the cutover refuses MembersNotBound, the extended N6 lanes and invalid State layouts', () => {
    const problems = cutoverProblems(
      parsedOf().membership,
      { ...status(), stateLayout: [{ tokenAddress: unbound, extraBytes: 48, fix: '' }] },
      G,
      new Set(),
    )
    assert.equal(problems.length, 3)
    assert.match(problems[0]!, /MembersNotBound/)
    assert.match(problems[1]!, /extended N6/)
    assert.match(problems[2]!, /InvalidStateLayout/)
    // acknowledge.cutover.<g>.stoppedLanes resolves a lane too (the pre-S9d acknowledgement)
    const acked = cutoverProblems(
      parsedOf().membership,
      { ...status(), members: [] },
      G,
      new Set([`${b}:${SEPOLIA}`, `${c}:${SEPOLIA}`]),
    )
    assert.deepEqual(acked, [])
  })
})

describe('S9d: the migration steps over a mocked status (4b, 5a, the cutover stops, 15b)', () => {
  const b = mint()
  it('4b: a group listing no fee tokens gets setPoolGroupFeeTokens; a listed one does not, unless a given list differs', async () => {
    const empty = statusOf({
      registries: [
        {
          poolGroupAddress: G,
          version: null,
          memberCount: 0,
          boundMemberCount: 0,
          feeTokens: [],
          unlistedBillingTokens: null,
        },
      ],
    })
    const x = await expand(empty)
    const step = x.specs.find((s) => s.step.name === 'setPoolGroupFeeTokens')
    assert.ok(step)
    assert.equal(step.step.inputs.feeTokens, 'billing')
    assert.equal(step.step.signer.kind, 'pool-group-role')
    assert.ok(
      !(await expand(statusOf())).specs.some((s) => s.step.name === 'setPoolGroupFeeTokens'),
    )
    const other = mint()
    const given = await expand(statusOf(), { feeTokens: [other] })
    assert.deepEqual(
      given.specs.find((s) => s.step.name === 'setPoolGroupFeeTokens')?.step.inputs.feeTokens,
      [other],
    )
  })

  it('5a: an unresolved non-member lane blocks the cutover (a virtual step), a detach becomes a group-role step with its waits', async () => {
    const st = statusOf({
      handLinkedLanes: [
        { ...lane(b), poolGroupAddress: G, class: 'nonMember', counted: false, live: true },
      ],
    })
    const blocked = await expand(st, { cutover: true, confirmIrreversible: true })
    const resolve = blocked.specs.find((s) => s.step.name === 'resolveMemberLanes')
    assert.ok(resolve?.evaluate)
    assert.match((await resolve.evaluate())!.reason, /\(b: /)
    assert.ok(!blocked.specs.some((s) => s.step.name === 'setPoolGroupParityCutover'))
    // without the cutover it only warns
    const warned = await expand(st)
    assert.ok(!warned.specs.some((s) => s.step.name === 'resolveMemberLanes'))
    assert.ok(warned.findings.some((f) => f.check === 'MINT_NOT_MEMBER'))
    // resolve.detach: the detach waits for the remote stop and the drain of the live lane
    const detached = await expand(st, { resolve: { detach: [lane(b)] } })
    const d = detached.specs.find((s) => s.step.name === 'detachPoolGroupMemberLanes')!
    assert.deepEqual(d.step.inputs.acknowledgeStoppedLanes, [lane(b)])
    assert.equal(d.step.dependsOn.length, 1)
    assert.ok(detached.specs.some((s) => s.step.name === 'awaitRemoteOutboundStop'))
    // acknowledgeStoppedLanes skips the waits
    const skipped = await expand(st, {
      resolve: { detach: [lane(b)] },
      acknowledgeStoppedLanes: [lane(b)],
    })
    assert.ok(!skipped.specs.some((s) => s.step.name === 'awaitDrain'))
  })

  it('13: the plan computes the cutover stop list itself; an acknowledged stop skips the waits; 15b follows', async () => {
    const st = statusOf({
      handLinkedLanes: [
        { ...lane(b), poolGroupAddress: G, class: 'nonMember', counted: false, live: true },
      ],
      cutoverMembershipStops: [{ ...lane(b), poolGroupAddress: G }],
    })
    const x = await expand(st, {
      cutover: true,
      confirmIrreversible: true,
      resolve: { acknowledgeStop: [lane(b)] },
      acknowledgeStoppedLanes: [lane(b)],
    })
    const cut = x.specs.find((s) => s.step.name === 'setPoolGroupParityCutover')!
    assert.deepEqual((cut.step.inputs.acknowledge as { stoppedLanes: unknown }).stoppedLanes, [
      lane(b),
    ])
    assert.ok(x.specs.some((s) => s.step.name === 'reexecuteStoppedInbound'))
    assert.ok(x.findings.some((f) => f.check === 'MEMBER_LANE_STOPPED'))
    // not acknowledged for the waits: the cutover waits for the lane's remote stop and drain
    const waiting = await expand(st, {
      cutover: true,
      confirmIrreversible: true,
      resolve: { acknowledgeStop: [lane(b)] },
    })
    const c2 = waiting.specs.find((s) => s.step.name === 'setPoolGroupParityCutover')!
    assert.ok(c2.step.dependsOn.some((d) => d.includes('/awaitDrain/')))
  })

  it('the post-check lists unbound members, uncounted member lanes and slot count drift', async () => {
    const m = mint()
    const st = statusOf({
      members: [
        { poolGroupAddress: G, tokenAddress: m, status: 'bound', linkedLaneCount: 2 },
        { poolGroupAddress: G, tokenAddress: mint(), status: 'unbound', linkedLaneCount: 0 },
      ],
      handLinkedLanes: [
        { ...lane(m), poolGroupAddress: G, class: 'member', counted: true, live: true },
      ],
    })
    const { postCheckProblems } = await import('./planners/parity-migration.ts')
    const problems = postCheckProblems(st, st.groups[0]!, parsedOf())
    assert.ok(problems.some((p) => /slot 2, lanes 1/.test(p)))
    assert.ok(problems.some((p) => /MembersNotBound/.test(p)))
  })
})

/** A removal context with no RPC behind it. */
function ctxOf(squads = false, landed: string[] = []): PlannerContext {
  return {
    operation: 'test',
    chain: { network: networkInfo('solana-devnet') } as unknown as SolanaChain,
    ref: { program: PROGRAM, group: GROUP },
    payer: PAYER,
    actor: PAYER,
    landed: new Set(landed),
    runId: 'r1',
    squads,
  }
}

describe('S9d: the removal modes (revision 2, M1 and M2)', () => {
  const m = mint()
  const removal = (solana: Record<string, unknown> = {}) =>
    parseRemoval({ poolGroupAddress: GROUP.toBase58(), tokenAddress: m, payer: PAYER, solana })
      .parsed
  const inputs = (bound: boolean, over: Partial<RemovalInputs> = {}): RemovalInputs => ({
    slot: 1n,
    poolGroupId: 'gid',
    tokens: [
      {
        mint: m,
        owner: PAYER,
        member: { chains: [SEPOLIA] },
        ...(bound && { bound: true }),
        lanes: [
          {
            key: lane(m),
            ownPools: [],
            groupPools: [],
            driven: true,
            ownOutboundPaused: false,
            ownInboundPaused: false,
            ownFormat: 'long',
            uid: null,
          },
          {
            key: { tokenAddress: m, remoteChainSelector: SEPOLIA + 1n },
            ownPools: [],
            groupPools: [],
            driven: false,
            ownOutboundPaused: false,
            ownInboundPaused: false,
            ownFormat: 'legacy',
            uid: null,
          },
        ],
      },
    ],
    ...over,
  })
  const names = (x: { specs: { step: { name: string } }[] }) => x.specs.map((s) => s.step.name)
  const stopped = () => Promise.resolve({ stopped: true as const })

  it('leave, bound: no group pause; the waits, one owner transaction, the outbound drain, the leave', () => {
    const x = expandRemovalFrom(ctxOf(), removal(), inputs(true), stopped)
    const n = names(x)
    assert.ok(!n.includes('pauseLaneOutbound'))
    assert.equal(n.filter((s) => s === 'dropAndUnlink').length, 1)
    const one = x.specs.find((s) => s.step.name === 'dropAndUnlink')!
    // one transaction: the unlink of the hand-linked lane, then the drop + close of the driven one
    const parts = Object.values(one.step.inputs) as Record<string, unknown>[]
    assert.equal(parts.length, 2)
    assert.deepEqual(parts[0]!.tokenAddresses, [m])
    assert.equal(parts[1]!.closeDroppedLanes, true)
    assert.deepEqual(parts[1]!.confirmRemoteOutboundStopped, [lane(m)])
    assert.equal(one.step.signer.kind, 'pool-owner')
    assert.equal(one.step.dependsOn.length, 2) // both lanes' drains
    const close = x.specs.find((s) => s.step.name === 'closePoolGroupMembers')!
    assert.ok(close.step.dependsOn.includes(one.step.id))
    assert.equal(close.step.dependsOn.filter((d) => d.includes('/awaitOutboundDrain/')).length, 2)
  })

  it('leave, bound: once the owner transaction landed (no lane left), the leave still waits for the outbound drain', () => {
    const first = expandRemovalFrom(ctxOf(), removal(), inputs(true), stopped)
    const exit = first.specs.find((s) => s.step.name === 'dropAndUnlink')!.step.id
    const gone = inputs(true)
    gone.tokens[0]!.lanes = []
    gone.tokens[0]!.member = { chains: [] }
    const x = expandRemovalFrom(ctxOf(false, [exit]), removal(), gone, stopped)
    const close = x.specs.find((s) => s.step.name === 'closePoolGroupMembers')!
    assert.equal(close.step.dependsOn.filter((d) => d.includes('/awaitOutboundDrain/')).length, 2)
    const drained = expandRemovalFrom(
      ctxOf(false, [exit]),
      removal({
        confirmOutboundDrained: [lane(m), { tokenAddress: m, remoteChainSelector: SEPOLIA + 1n }],
      }),
      gone,
      stopped,
    )
    assert.ok(drained.specs.some((s) => s.step.name === 'awaitOutboundDrain'))
  })

  it("leave, unbound: the pause flow, its unlink lifting the group's lane pause in the same transaction", () => {
    const x = expandRemovalFrom(ctxOf(), removal(), inputs(false), stopped)
    assert.ok(names(x).includes('pauseLaneOutbound'))
    // S9d review B1: one unlink op step that lifts the lane pause itself (judged together)
    const unlink = x.specs.find((s) => s.step.name === 'unlinkPoolGroupLanes')!
    assert.equal(unlink.step.inputs.liftLanePauseBy, PAYER)
    assert.deepEqual(unlink.step.inputs.tokenAddresses, [m])
    assert.ok(!names(x).includes('unpauseLaneForUnlink'))
  })

  it('leave: a member the group pauses blocks its close (groupPause)', () => {
    const paused = inputs(true)
    paused.tokens[0]!.pausedByGroup = true
    const x = expandRemovalFrom(ctxOf(), removal(), paused, stopped)
    assert.match(x.blockedBy?.reason ?? '', /^groupPause: /)
  })

  it('deregister: the driven lanes drop and close in one role transaction after their waits; a detach per chain; the admin closes', () => {
    const x = expandRemovalFrom(ctxOf(), removal({ mode: 'deregister' }), inputs(true), stopped)
    const n = names(x)
    assert.ok(!n.includes('pauseLaneOutbound'))
    // S9d review M2: the drop closes the driven lane in its own transaction, after its drain
    const drop = x.specs.find((s) => s.step.name === 'dropMemberRemoteTokens')!
    assert.deepEqual(drop.step.inputs.confirmDroppedLanes, [lane(m)])
    assert.equal(drop.step.inputs.closeDroppedLanes, true)
    assert.ok(drop.step.dependsOn.some((d) => d.includes('/awaitDrain/')))
    const exits = x.specs.filter((s) => s.step.name === 'detachAndCloseLanes')
    assert.deepEqual(
      exits.map((e) => e.step.operation),
      ['detachPoolGroupMemberLanes'],
    )
    assert.ok(!exits[0]!.step.dependsOn.includes(drop.step.id))
    const close = x.specs.find((s) => s.step.name === 'closePoolGroupMembers')!
    assert.ok(close.step.dependsOn.includes(drop.step.id))
    assert.equal(close.step.signer.kind, 'pool-group-role')
    // a group pause never blocks an admin's removal
    const paused = inputs(true)
    paused.tokens[0]!.pausedByGroup = true
    assert.equal(
      expandRemovalFrom(ctxOf(), removal({ mode: 'deregister' }), paused, stopped).blockedBy,
      undefined,
    )
  })

  it("mode is 'leave' or 'deregister'", () => {
    assert.throws(() => removal({ mode: 'kick' }), CCTParamsInvalidError)
  })

  it('Squads: a leave of a group listing fee tokens creates the leave table first; an existing one is used', () => {
    const table = { addresses: [PROGRAM.toBase58()] }
    const x = expandRemovalFrom(
      ctxOf(true),
      removal(),
      inputs(true, { listedFeeTokens: [mint()], feeRecipient: PAYER, leaveTable: table }),
      stopped,
    )
    const create = x.specs.find((s) => s.step.name === 'createLeaveLookupTable')!
    const close = x.specs.find((s) => s.step.name === 'closePoolGroupMembers')!
    assert.ok(close.step.dependsOn.includes(create.step.id))
    const found = expandRemovalFrom(
      ctxOf(true),
      removal(),
      inputs(true, { listedFeeTokens: [mint()], feeRecipient: PAYER, leaveTableFound: 'T' }),
      stopped,
    )
    assert.ok(!names(found).includes('createLeaveLookupTable'))
    assert.ok(found.findings.some((f) => /leave lookup table T exists/.test(f.reason)))
  })

  it("the leave table's addresses: fixed accounts, then per fee mint its program, vault and recipient account", () => {
    const tp = Keypair.generate().publicKey
    const fee = Keypair.generate().publicKey
    const a = leaveTableAddresses(PROGRAM, GROUP, new PublicKey(PAYER), [
      {
        mint: MINT,
        feeMints: [
          { mint: MINT, tokenProgram: tp },
          { mint: fee, tokenProgram: tp },
        ],
      },
    ])
    // 6 fixed + the member + 4 per fee mint, the shared token program once
    assert.equal(a.length, 6 + 1 + 4 + 3)
    assert.equal(new Set(a.map(String)).size, a.length)
  })
})

describe('S9d: the binding move writes the FTF pair (Q6)', () => {
  it('with an override, the FTF pair follows the record FTF config (a disabled one included); without, only the default pair', () => {
    const s = laneState({ sources: [0, 0, 1, 0] })
    const noOverride = strandedInlineLimits(s, 9)
    assert.ok(noOverride.every((l) => !l.fastFinality))
    const withOverride: PoolGroupLaneState = {
      ...s,
      ftfOverrideConfig: {
        inbound: { enabled: true, capacity: 5n, rate: 1n },
        outbound: { enabled: false },
      },
    }
    const limits = strandedInlineLimits(withOverride, 9)
    const ftf = limits.filter((l) => l.fastFinality)
    assert.ok(limits.length, 'the fixture lane draws RATE_LIMIT from its record')
    assert.equal(ftf.length, 2)
    // S9d review minor 6: the fixture record's FTF pair is disabled, so the stored enabled inbound
    // FTF config is written to it (a disabled target is still written: never kept as a limit nobody
    // chose), and the stored disabled outbound one already is the target
    const inbound = ftf.find((l) => l.direction === 'inbound')!
    const outbound = ftf.find((l) => l.direction === 'outbound')!
    assert.equal(inbound.target.enabled, false)
    assert.deepEqual(inbound.inline, { enabled: true, capacity: 5n, rate: 1n })
    assert.equal(inbound.action, 'write')
    assert.equal(outbound.inline.enabled, false)
    assert.equal(outbound.action, 'keep')
  })
})

describe('S9d: removal param parsing keeps the mode and outbound drains', () => {
  it('parses confirmOutboundDrained into lane keys', () => {
    const m = mint()
    const parsed = parseRemoval({
      poolGroupAddress: GROUP.toBase58(),
      tokenAddress: m,
      payer: PAYER,
      solana: { confirmOutboundDrained: [lane(m)] },
    }).parsed
    assert.ok(parsed.outboundDrained.has(`${m}:${SEPOLIA}`))
    assert.equal(parsed.mode, 'leave')
  })
})
