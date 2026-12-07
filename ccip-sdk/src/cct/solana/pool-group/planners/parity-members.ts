/**
 * The 2h group-3 steps of `migratePoolGroupToParity` (S9 §3.1, revision 2): the fee tokens after
 * `migratePoolGroup` (4b), the member-lane resolution (5a, Q11: block by default; `resolve.detach`
 * becomes `detachPoolGroupMemberLanes` steps, `resolve.acknowledgeStop` leaves a lane to stop), the
 * early bind of every member (5c, Q4), the in-flight runbook before every step that stops a live lane
 * (Minor 6), the cutover's membership stops resolved in the plan (rules 6 and 7, and the extended N6
 * refusal of non-member and other-group lanes), `MembersNotBound`, and the follow-up 15b.
 *
 * @packageDocumentation
 */

import { PublicKey } from '@solana/web3.js'

import type {
  MultiTokenPoolLaneFinding,
  MultiTokenPoolLaneKey,
  MultiTokenPoolPlanBlock,
} from '../../../multi-token-pool.ts'
import { MAX_POOL_GROUP_FEE_TOKENS } from '../accounts.ts'
import { POOL_GROUP_BIND_OPERATIONS } from '../operations/bind-members.ts'
import { listPoolGroupMembers } from '../operations/common.ts'
import {
  POOL_GROUP_FEE_TOKEN_OPERATIONS,
  requireStageFeeTokenCap,
} from '../operations/fee-tokens.ts'
import { type StoppedLane, mapLimit, mintStops } from '../operations/member-slots.ts'
import { laneId, readPoolStates } from '../operations/write-common.ts'
import { poolGroupProgramStage } from '../program.ts'
import { roleBit } from '../roles.ts'
import type { PoolGroupLaneKey } from '../types.ts'
import { type PlannerContext, type StepSpec, keys, laneKeyOf, specOf, stepId } from './context.ts'
import { feeTokensToWrite, groupSigner, noFeeTokensFinding, opBase, opStep } from './flow-common.ts'
import { inFlightWaits } from './in-flight.ts'
import type { PoolGroupParityMigrationStepName, PoolGroupParityStatus } from './types.ts'

type Name = PoolGroupParityMigrationStepName

/** The S9d params of the migration, parsed. @internal */
export type ParsedMembership = {
  /** The fee-token list 4b writes (default `'billing'`). */
  feeTokens: string[] | 'billing'
  /** Whether `feeTokens` was passed (then a differing list is rewritten). */
  feeTokensGiven: boolean
  /** Lanes the group detaches (5a). */
  detach: Set<string>
  /** Lanes left in place to stop at the bind or the cutover (5a). */
  acknowledgeStop: Set<string>
  /** Lanes whose stop the operator accepts without the in-flight waits. */
  acknowledgeStoppedLanes: Set<string>
  /** Lanes whose remote stop the caller attests (unreadable remotes only). */
  remoteStopped: Set<string>
  /** Lanes whose inbound drain the caller attests. */
  drained: Set<string>
}

/** Lanes of one group. */
const ofGroup = <T extends { poolGroupAddress: string }>(xs: readonly T[], g: string) =>
  xs.filter((x) => x.poolGroupAddress === g)

const keyOf = (l: MultiTokenPoolLaneKey): PoolGroupLaneKey => ({
  tokenAddress: l.tokenAddress,
  remoteChainSelector: l.remoteChainSelector,
})

/**
 * The 5a items of one group still unresolved (pure): the hand-linked lanes of non-members (b) and of
 * other groups' members (c) neither detached nor acknowledged, the members' standalone lanes (rule 1
 * at the bind) and their lanes in other groups (rule 2) not acknowledged. Each with the fix of the
 * actor who can make it (Q11: never someone else's lane changed automatically).
 * @param cutoverAcks - Lanes the caller acknowledged to stop at this group's cutover.
 * @internal
 */
export function unresolvedMemberLanes(
  status: PoolGroupParityStatus,
  g: string,
  parsed: ParsedMembership,
  cutoverAcks: ReadonlySet<string> = new Set(),
): { forBind: string[]; forCutover: string[] } {
  const resolved = (l: MultiTokenPoolLaneKey) =>
    parsed.detach.has(laneKeyOf(l)) ||
    parsed.acknowledgeStop.has(laneKeyOf(l)) ||
    cutoverAcks.has(laneKeyOf(l))
  const forCutover = ofGroup(status.handLinkedLanes, g)
    .filter((l) => l.class !== 'member' && !resolved(l))
    .map((l) =>
      l.class === 'nonMember'
        ? `${laneId(l)} (b: its mint is not a member of ${g}; the cutover stops it, rule 6): the group detaches it (resolve.detach), or its owner unlinks it, or its owner joins ${g} and binds (then it is a member's lane), or list it in resolve.acknowledgeStop`
        : `${laneId(l)} (c: its mint is a bound member of another group, so the lane fails LaneMintNotMember already, rule 2): the group detaches it (resolve.detach), or its owner unlinks it, or list it in resolve.acknowledgeStop`,
    )
  const unbound = new Set(
    ofGroup(status.members, g)
      .filter((m) => m.status === 'unbound')
      .map((m) => m.tokenAddress),
  )
  const forBind = [
    ...ofGroup(status.memberStandaloneLanes, g)
      .filter((l) => unbound.has(l.tokenAddress) && !resolved(l))
      .map(
        (l) =>
          `${laneId(l)} (a member's standalone${l.v1Only ? ' 1.6-only' : ''} lane: the bind stops it, rule 1 MemberLaneNotLinked): its owner links it to ${g} or closes it (delete_chain_config), or list it in resolve.acknowledgeStop`,
      ),
    ...status.mintsInTwoGroups
      .filter((m) => unbound.has(m.tokenAddress))
      .flatMap((m) =>
        m.poolGroupAddresses
          .filter((other) => other !== g)
          .map(
            (other) =>
              `${m.tokenAddress} in ${other} (a member of ${g} with lanes linked to ${other}: the bind stops them, rule 2): ${other}'s group detaches them, or the owner unlinks them, or list each in resolve.acknowledgeStop`,
          ),
      ),
  ]
  return { forBind, forCutover }
}

/**
 * The steps 4b, 5a and 5c of one group (after the group is version 3 and its records version 2).
 * @returns the specs, the findings, and the ids the lane migration waits for
 * @internal
 */
export async function membershipSteps(
  ctx: PlannerContext,
  parsed: ParsedMembership,
  status: PoolGroupParityStatus,
  g: PoolGroupParityStatus['groups'][number],
  cutover: boolean,
  cutoverAcks: ReadonlySet<string>,
): Promise<{ specs: StepSpec<Name>[]; findings: MultiTokenPoolLaneFinding[]; ids: string[] }> {
  const G = g.poolGroupAddress
  const group = ctx.ref.group
  const specs: StepSpec<Name>[] = []
  const findings: MultiTokenPoolLaneFinding[] = []
  const ids: string[] = []

  // ── 4b: the fee tokens (only when the registry lists none, or a given list differs) ──
  // S9d M3: a version-2 registry holds a list (an empty one is a value): rewritten only when a
  // given list differs, else the step would be planned again after it landed
  const registry = status.registries.find((r) => r.poolGroupAddress === G)
  const listed = registry?.feeTokens ?? []
  // review B M1: a list above the 2h cap is checked against the program before any step (the
  // stage is probed only then)
  if (Array.isArray(parsed.feeTokens) && parsed.feeTokens.length > MAX_POOL_GROUP_FEE_TOKENS)
    requireStageFeeTokenCap(
      ctx.operation,
      'feeTokens',
      await poolGroupProgramStage(ctx.chain, ctx.ref.program),
      parsed.feeTokens,
    )
  const write = feeTokensToWrite(registry, parsed.feeTokens, parsed.feeTokensGiven)
  if (write ? Array.isArray(parsed.feeTokens) && !parsed.feeTokens.length : !listed.length)
    findings.push(noFeeTokensFinding(G))
  if (write) {
    const id = stepId(ctx, 'setPoolGroupFeeTokens')
    ids.push(id)
    specs.push(
      opStep(
        ctx,
        {
          id,
          name: 'setPoolGroupFeeTokens',
          operation: 'setPoolGroupFeeTokens',
          summary: `list the fee tokens a leave sweeps from ${G}'s members (${Array.isArray(parsed.feeTokens) ? parsed.feeTokens.join(', ') || 'none' : "the router's enabled billing tokens"})`,
          writeSet: [keys.registry(group)],
          guardReads: [keys.group(group)],
          signer: groupSigner(ctx, { kind: 'role', role: 'FEE_COLLECTOR_ROLE' }),
        },
        POOL_GROUP_FEE_TOKEN_OPERATIONS.setPoolGroupFeeTokens,
        { ...opBase(ctx), feeTokens: parsed.feeTokens },
      ),
    )
  } else if (registry?.unlistedBillingTokens?.length)
    findings.push({
      check: 'FEE_TOKEN_UNLISTED',
      severity: 'warning',
      tokenAddress: '',
      remoteChainSelector: 0n,
      reason: `${G} lists ${listed.join(', ')} as fee tokens; the router's billing tokens ${registry.unlistedBillingTokens.join(', ')} are not listed, so members' fees in them stay in their vaults at a leave: setPoolGroupFeeTokens to add them`,
    })

  // ── 5a: the member-lane resolution ──
  const { forBind, forCutover } = unresolvedMemberLanes(status, G, parsed, cutoverAcks)
  const resolveId = stepId(ctx, 'resolveMemberLanes')
  const blocking = [...forBind, ...(cutover ? forCutover : [])]
  if (blocking.length)
    specs.push(
      specOf(
        ctx,
        {
          id: resolveId,
          name: 'resolveMemberLanes',
          operation: 'resolveMemberLanes',
          dependsOn: [],
          summary: `resolve the lanes the bind or the cutover of ${G} stops (block by default, Q11)`,
          inputs: {},
          writeSet: [],
          guardReads: [keys.group(group)],
          signer: { kind: 'anyone' },
        },
        {
          evaluate: () =>
            Promise.resolve({
              reason: `resolveMemberLanes of ${G}: ${blocking.join('; ')}`,
            } satisfies MultiTokenPoolPlanBlock),
        },
      ),
    )
  else if (forCutover.length)
    for (const l of ofGroup(status.handLinkedLanes, G).filter((x) => x.class !== 'member'))
      findings.push({
        check: 'MINT_NOT_MEMBER',
        severity: 'warning',
        tokenAddress: l.tokenAddress,
        remoteChainSelector: l.remoteChainSelector,
        reason: `the lane's mint is not a bound member of ${G} (${l.class === 'nonMember' ? 'b: never joined, or left' : 'c: a member of another group'}): the cutover stops it (rule 6) unless it is detached (resolve.detach) or acknowledged (resolve.acknowledgeStop); the cutover is refused until then`,
      })

  /**
   * The waits before a step that stops `lanes`, unless listed in `acknowledgeStoppedLanes` (then a
   * warning names the skip); returns their drain ids.
   */
  const waitsFor = (lanes: readonly PoolGroupLaneKey[], what: string): string[] =>
    lanes
      .filter((l) => {
        if (!parsed.acknowledgeStoppedLanes.has(laneKeyOf(l))) return true
        findings.push(waitsSkipped(l, what))
        return false
      })
      .map((l) => {
        const w = inFlightWaits<Name>(ctx, l, {
          attested: parsed.remoteStopped.has(laneKeyOf(l)),
          drained: parsed.drained.has(laneKeyOf(l)),
          confirmRemoteParam: 'confirmRemoteOutboundStopped',
          confirmDrainParam: 'confirmInFlightDrained',
          what,
        })
        specs.push(...w.specs)
        return w.drainId
      })

  // ── 5a: the detaches (group role), per chain; a live lane after its in-flight waits ──
  const detaching = ofGroup(status.handLinkedLanes, G).filter((l) =>
    parsed.detach.has(laneKeyOf(l)),
  )
  for (const c of [...new Set(detaching.map((l) => l.remoteChainSelector))]) {
    const lanes = detaching.filter((l) => l.remoteChainSelector === c)
    const live = lanes.filter((l) => l.live).map(keyOf)
    const id = stepId(ctx, 'detachPoolGroupMemberLanes', c)
    ids.push(id)
    specs.push(
      opStep(
        ctx,
        {
          id,
          name: 'detachPoolGroupMemberLanes',
          operation: 'detachPoolGroupMemberLanes',
          dependsOn: waitsFor(live, 'the detach'),
          summary: `detach ${lanes.length} hand-linked lane(s) toward ${c} from ${G} (resolve.detach): their accounts close, rent to each token owner`,
          writeSet: [keys.chain(group, c), ...lanes.map((l) => keys.lane(l.tokenAddress, c))],
          guardReads: [],
          signer: groupSigner(ctx, { kind: 'token', needed: { any: roleBit('CONNECTION_ROLE') } }),
          progress: lanes.length,
        },
        POOL_GROUP_BIND_OPERATIONS.detachPoolGroupMemberLanes,
        {
          ...opBase(ctx),
          remoteChainSelector: c,
          tokenAddresses: lanes.map((l) => l.tokenAddress),
          confirmDetach: true as const,
          ...(live.length && { acknowledgeStoppedLanes: live }),
        },
      ),
    )
  }

  // ── 5c: bind every member early (before the lane migration, Q4); blocked while 5a is ──
  const uncounted = new Set(
    ofGroup(status.handLinkedLanes, G)
      .filter((l) => l.class === 'member' && !l.counted)
      .map((l) => l.tokenAddress),
  )
  const toBind = ofGroup(status.members, G)
    .filter(
      (m) => m.status === 'unbound' || (m.status === 'bound' && uncounted.has(m.tokenAddress)),
    )
    .map((m) => m.tokenAddress)
  const elsewhere = ofGroup(status.members, G).filter(
    (m) => m.status === 'boundElsewhere' || m.status === 'left',
  )
  for (const m of elsewhere)
    findings.push({
      check: m.status === 'left' ? 'LEFT_SLOT' : 'MINT_NOT_MEMBER',
      severity: 'warning',
      tokenAddress: m.tokenAddress,
      remoteChainSelector: 0n,
      reason: `${m.tokenAddress} is a member of ${G} whose slot names ${m.slotGroup ?? 'another group'} (${m.status === 'left' ? 'it left that group, which has not cut over' : 'bound there'}): it cannot be bound here (MintIsMemberOfOtherGroup) and blocks the cutover (MembersNotBound): remove it (closePoolGroupMembers), or ${m.status === 'left' ? 'cut that group over first' : 'have it leave the other group'}`,
    })
  if (toBind.length) {
    // the stops the bind makes, as the op computes them: each live one is resolved at 5a, then
    // waits (or is acknowledged) and is passed to the op's exact list
    const members = new Map(
      (await listPoolGroupMembers(ctx.operation, ctx.chain, ctx.ref.program, group)).map(
        ({ member }) => [String(member.mint), member.memberIndex],
      ),
    )
    const pools = await readPoolStates(
      ctx.operation,
      ctx.chain,
      ctx.ref.program,
      toBind.map((m) => new PublicKey(m)),
    )
    const stops = (
      await mapLimit(toBind, 2, (m, i) =>
        status.members.find((x) => x.tokenAddress === m && x.poolGroupAddress === G)?.status ===
        'bound'
          ? Promise.resolve({ stops: [] as StoppedLane[] })
          : mintStops(
              ctx.operation,
              ctx.chain,
              ctx.ref.program,
              group,
              new PublicKey(m),
              pools[i]!.tail,
              members.get(m) ?? 0,
              new Set(
                ofGroup(status.handLinkedLanes, G)
                  .filter((l) => l.tokenAddress === m)
                  .map((l) => l.remoteChainSelector),
              ),
            ),
      )
    ).flatMap((x) => x.stops)
    const live = stops.filter((st) => !st.paused).map((st) => st.key)
    const id = stepId(ctx, 'bindPoolGroupMembers')
    ids.push(id)
    specs.push(
      opStep(
        ctx,
        {
          id,
          name: 'bindPoolGroupMembers',
          operation: 'bindPoolGroupMembers',
          dependsOn: [...(forBind.length ? [resolveId] : []), ...waitsFor(live, 'the bind')],
          summary: `bind ${toBind.length} member(s) of ${G} in their mints' State slots and count their hand-linked lanes (bind early)${live.length ? `; stops ${live.length} live lane(s) (rules 1, 2)` : ''}`,
          writeSet: [keys.registry(group), ...toBind.map((m) => keys.poolState(m))],
          guardReads: [keys.group(group)],
          signer: groupSigner(ctx, { kind: 'members' }),
          progress: toBind.length,
        },
        POOL_GROUP_BIND_OPERATIONS.bindPoolGroupMembers,
        {
          ...opBase(ctx),
          tokenAddresses: toBind,
          ...(live.length && { acknowledgeStoppedLanes: live }),
        },
      ),
    )
    for (const l of live) findings.push(stoppedFinding(l, `the bind of ${G} stops it (rules 1, 2)`))
  }
  return { specs, findings, ids }
}

/**
 * The warning of a lane whose in-flight waits are skipped (`acknowledgeStoppedLanes`, S9d M4): the
 * step stops it without waiting for its remote stop and inbound drain.
 * @internal
 */
export function waitsSkipped(l: PoolGroupLaneKey, what: string): MultiTokenPoolLaneFinding {
  return {
    check: 'MEMBER_LANE_STOPPED',
    severity: 'warning',
    tokenAddress: l.tokenAddress,
    remoteChainSelector: l.remoteChainSelector,
    reason: `${what} stops the lane without its in-flight waits (listed in acknowledgeStoppedLanes): messages still in flight on it fail on arrival and are re-executed manually once it works again (reexecuteStoppedInbound)`,
  }
}

/** A lane a migration step stops, acknowledged: its transfers revert from then on. */
function stoppedFinding(l: PoolGroupLaneKey, why: string): MultiTokenPoolLaneFinding {
  return {
    check: 'MEMBER_LANE_STOPPED',
    severity: 'warning',
    tokenAddress: l.tokenAddress,
    remoteChainSelector: l.remoteChainSelector,
    reason: `${why}: its transfers revert from then on; messages that fail on it are re-executed manually once it works again (reexecuteStoppedInbound)`,
  }
}

/**
 * The cutover's membership stops (rules 6 and 7) resolved in the plan, and its refusals: unbound
 * members (`MembersNotBound`), non-member and other-group lanes still linked and not resolved (the
 * extended N6), `State` layouts no 2h path accepts. Returns the exact stop list the op takes, the
 * waits before it, and the blocks.
 * @internal
 */
export function cutoverMembership(
  ctx: PlannerContext,
  parsed: ParsedMembership,
  status: PoolGroupParityStatus,
  G: string,
  cutoverAcks: ReadonlySet<string>,
): {
  stoppedLanes: PoolGroupLaneKey[]
  waits: StepSpec<Name>[]
  waitIds: string[]
  problems: string[]
  findings: MultiTokenPoolLaneFinding[]
} {
  const stops = [
    ...ofGroup(status.cutoverMembershipStops, G),
    ...ofGroup(status.subsetStops, G),
  ].map(keyOf)
  const problems = cutoverProblems(parsed, status, G, cutoverAcks)
  const waits: StepSpec<Name>[] = []
  const waitIds: string[] = []
  const skipped: MultiTokenPoolLaneFinding[] = []
  for (const l of stops) {
    const k = laneKeyOf(l)
    // S9d M4: `acknowledge.cutover.<g>.stoppedLanes` resolves the lane (5a) and lets the cutover
    // stop it; only `acknowledgeStoppedLanes` skips its waits, with a warning
    if (parsed.acknowledgeStoppedLanes.has(k)) {
      skipped.push(waitsSkipped(l, `the cutover of ${G}`))
      continue
    }
    const w = inFlightWaits<Name>(ctx, l, {
      attested: parsed.remoteStopped.has(k),
      drained: parsed.drained.has(k),
      confirmRemoteParam: 'confirmRemoteOutboundStopped',
      confirmDrainParam: 'confirmInFlightDrained',
      what: 'the cutover',
    })
    waits.push(...w.specs)
    waitIds.push(w.drainId)
  }
  return {
    stoppedLanes: stops,
    waits,
    waitIds,
    problems,
    findings: [
      ...stops.map((l) => stoppedFinding(l, `the cutover of ${G} stops it (rules 6, 7)`)),
      ...skipped,
    ],
  }
}

/**
 * The cutover's membership refusals of one group (pure): `MembersNotBound`, unresolved non-member
 * and other-group lanes (the extended N6), unacknowledged rule-7 stops, `State` layouts. The
 * post-check lists them too. @internal
 */
export function cutoverProblems(
  parsed: ParsedMembership,
  status: PoolGroupParityStatus,
  G: string,
  cutoverAcks: ReadonlySet<string>,
): string[] {
  const problems: string[] = []
  const unbound = ofGroup(status.members, G).filter((m) => m.status !== 'bound')
  if (unbound.length)
    problems.push(
      `${unbound.length} member(s) not bound (MembersNotBound): ${unbound.map((m) => `${m.tokenAddress} (${m.status})`).join(', ')}: bind them (bindPoolGroupMembers, step 5c), or remove them`,
    )
  const { forCutover } = unresolvedMemberLanes(status, G, parsed, cutoverAcks)
  if (forCutover.length)
    problems.push(
      `lanes of mints that are not bound members (extended N6): ${forCutover.join('; ')}`,
    )
  const subset = ofGroup(status.subsetStops, G).filter(
    (l) =>
      !parsed.acknowledgeStop.has(laneKeyOf(l)) &&
      !cutoverAcks.has(laneKeyOf(l)) &&
      !parsed.acknowledgeStoppedLanes.has(laneKeyOf(l)),
  )
  if (subset.length)
    problems.push(
      `live hand-linked lanes the cutover stops through the chain record's subset (rule 7, SubsetTokenNotFound): ${subset.map(laneId).join(', ')}: admit the member in the subset (setPoolGroupChainLanes), move the lane's CONNECTION inline, or list it in resolve.acknowledgeStop`,
    )
  const mints = new Set([
    ...ofGroup(status.members, G).map((m) => m.tokenAddress),
    ...ofGroup(status.handLinkedLanes, G).map((l) => l.tokenAddress),
  ])
  const layout = status.stateLayout.filter((s) => mints.has(s.tokenAddress))
  if (layout.length)
    problems.push(
      `pool States no 2h layout explains (InvalidStateLayout): ${layout.map((s) => s.tokenAddress).join(', ')}: report them to the program team`,
    )
  return problems
}
