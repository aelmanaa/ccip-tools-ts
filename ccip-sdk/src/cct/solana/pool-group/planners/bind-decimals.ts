/**
 * `bindPoolGroupRateLimitDecimals` (2h G2, S8 §2.7.1): binds a RATE_LIMIT target (the group's
 * chain records or a named policy) to one decimals value through a proved session: `Begin`, the
 * permissionless `Prove` waves per chain, `Finish`. Revision 2 of the design:
 *
 * - **fix-first (M1).** A bound value that differs from a lane's mint decimals fails that lane's
 *   transfers at once (`require_rate_limit_decimals`, base-token-pool `groups.rs:2214-2230`). Lanes
 *   drawing RATE_LIMIT from the target with other decimals are therefore moved to inline RATE_LIMIT
 *   first (`moveStrandedLanesInline`, revision-1 lanes only); `force` strands them instead, only
 *   with their exact list and `confirmFailClosed`.
 * - **re-reads (M5).** After `Begin` the lane set is enumerated again and compared with the one the
 *   begin was planned on (sealed in its step id): a difference is a {@link CCTStateChangedError},
 *   and the recovery is `cancelOpenSession`. Every `Prove` build re-reads each lane's
 *   `rate_limit_proof_session` and leaves out the lanes counted already; waves hold disjoint lanes.
 * - **membership (minor 1)** mirrors the program's `target_refs` (`binding.rs:98-130`): the group
 *   target counts every lane linked to the group, a named target the lanes referencing it.
 * - **recount (minor 2).** Lanes found = stored total: normal; more: the owner finishes with the
 *   raise-only repair; fewer: blocked (the repair never lowers a total).
 *
 * @packageDocumentation
 */

import { PublicKey } from '@solana/web3.js'

import { getMultipleAccountsInfoPaged } from '../../../../solana/utils.ts'
import { canonicalHash } from '../../../canonical.ts'
import { CCTParamsInvalidError, CCTStateChangedError } from '../../../errors.ts'
import type {
  MultiTokenPoolLaneFinding,
  MultiTokenPoolPlanBlock,
} from '../../../multi-token-pool.ts'
import type { RateLimitConfig } from '../../../rate-limit.ts'
import { validateInteger } from '../../validate.ts'
import { decodePoolGroupIdlAccount, poolGroupPdas, poolGroupRecordView } from '../accounts.ts'
import { POLICY_TYPE_INDEX, decodeParity, decodeRateLimitConfig, toBigInt } from '../decode.ts'
import { type PoolGroupLaneState, isUnread, laneSectionsFor } from '../lane.ts'
import {
  POOL_GROUP_BINDING_OPERATIONS,
  PROVE_LANES_PER_TRANSACTION,
} from '../operations/binding.ts'
import { decodeOwned, parsePoolGroupRef, readPoolGroup } from '../operations/common.ts'
import { listPoolGroupLaneRequests } from '../operations/get-pool-group-lane.ts'
import { type PoolGroupLaneRequest, readPoolGroupLaneStates } from '../operations/lane.ts'
import { bindingSessionOf, targetRefs } from '../operations/parity-guards.ts'
import { POOL_GROUP_POLICY_OPERATIONS } from '../operations/policies.ts'
import { laneId, parseLaneKeys } from '../operations/write-common.ts'
import { roleBit } from '../roles.ts'
import type { PoolGroupLaneKey } from '../types.ts'
import type { PoolGroupTypeSource } from '../write-types.ts'
import {
  type Expansion,
  type PlannerContext,
  type StepSpec,
  keys,
  specOf,
  stepId,
} from './context.ts'
import { groupSigner, opBase, opStep } from './flow-common.ts'
import type {
  GenerateBindPoolGroupRateLimitDecimalsParams,
  PoolGroupRateLimitBindingStepName,
} from './types.ts'

const NAME = 'bindPoolGroupRateLimitDecimals'
type Name = PoolGroupRateLimitBindingStepName

const RATE_LIMIT_REF = 1 << POLICY_TYPE_INDEX.rateLimit

/** Parsed binding params. @internal */
export type ParsedBinding = {
  policyId: number | null
  decimals?: number
  force?: { stranded: PoolGroupLaneKey[] }
  cancelOpenSession: boolean
  /** Lanes given in place of `getProgramAccounts`. */
  lanes?: PoolGroupLaneKey[]
  lanesPerTransaction: number
  /** The inline limits of moved lanes: the record's raw amounts (default), or scaled. */
  strandedLimits: 'raw' | 'scaled'
  /** Scaled limits above the record's raw amounts (the 2g effective limit) are accepted. */
  confirmLooserStrandedLimits: boolean
}

/**
 * Parses the binding params.
 * @throws {@link CCTParamsInvalidError} if one is invalid (before any RPC)
 * @internal
 */
export function parseBinding(params: GenerateBindPoolGroupRateLimitDecimalsParams): {
  ref: ReturnType<typeof parsePoolGroupRef>
  parsed: ParsedBinding
} {
  const ref = parsePoolGroupRef(NAME, params)
  if (params.policyId !== undefined && params.policyId !== null)
    validateInteger(NAME, 'policyId', params.policyId, 0, 0xffff_ffff)
  if (params.decimals !== undefined) validateInteger(NAME, 'decimals', params.decimals, 0, 255)
  let force: ParsedBinding['force']
  if (params.force !== undefined) {
    if (Reflect.get(Object(params.force), 'confirmFailClosed') !== true)
      throw new CCTParamsInvalidError(
        NAME,
        'force.confirmFailClosed',
        'must be true: binding with stranded lanes makes them fail every transfer as soon as Finish lands, before any cutover (prefer moving them to inline RATE_LIMIT first: omit force)',
      )
    force = { stranded: parseLaneKeys(NAME, 'force.strandedLanes', params.force.strandedLanes) }
  }
  if (params.cancelOpenSession !== undefined && typeof params.cancelOpenSession !== 'boolean')
    throw new CCTParamsInvalidError(NAME, 'cancelOpenSession', 'must be a boolean')
  const lanes = params.lanes === undefined ? undefined : parseLaneKeys(NAME, 'lanes', params.lanes)
  const per = params.lanesPerTransaction ?? PROVE_LANES_PER_TRANSACTION
  validateInteger(NAME, 'lanesPerTransaction', per, 1, 32)
  // runtime checks of untyped callers
  const limitsInput: unknown = Reflect.get(Object(params), 'strandedLimits') ?? 'raw'
  if (limitsInput !== 'raw' && limitsInput !== 'scaled')
    throw new CCTParamsInvalidError(NAME, 'strandedLimits', "must be 'raw' or 'scaled'")
  const strandedLimits: 'raw' | 'scaled' = limitsInput
  const confirmLooser: unknown = Reflect.get(Object(params), 'confirmLooserStrandedLimits')
  if (confirmLooser !== undefined && confirmLooser !== true)
    throw new CCTParamsInvalidError(NAME, 'confirmLooserStrandedLimits', 'must be true when given')
  return {
    ref,
    parsed: {
      policyId: params.policyId ?? null,
      ...(params.decimals !== undefined && { decimals: params.decimals }),
      ...(force && { force }),
      cancelOpenSession: params.cancelOpenSession === true,
      ...(lanes && { lanes }),
      lanesPerTransaction: per,
      strandedLimits,
      confirmLooserStrandedLimits: confirmLooser === true,
    },
  }
}

/** One lane of the target, as the binding sees it. @internal */
export type BindingLane = PoolGroupLaneKey & {
  /** `target_refs` bits (RATE_LIMIT among them when the lane draws RATE_LIMIT from the target). */
  refs: number
  /** The mint's decimals. */
  decimals: number
  /** The lane tail's revision. */
  revision: number
  /** The session that last counted it. */
  proofSession: number
}

/** The hash of a lane set (sealed into the begin step id). @internal */
export const laneSetHash = (lanes: readonly PoolGroupLaneKey[]): string =>
  canonicalHash([...new Set(lanes.map(laneId))].sort()).slice(2, 18)

/**
 * The target's members among the group's lane states: the group target counts every linked lane
 * of the group (Prove requires nothing else), a named target the lanes whose `target_refs` is not
 * zero (`binding.rs:111-130`).
 * @internal
 */
export function bindingMembers(
  states: readonly PoolGroupLaneState[],
  group: string,
  target: string | null,
): BindingLane[] {
  return states.flatMap((s) => {
    if (s.ext?.poolGroupAddress !== group) return []
    const refs = targetRefs(s.ext, target)
    if (target !== null && refs === 0) return []
    // the G2 check needs the mint's decimals: a lane whose State cannot be read is never counted
    // with a guessed value (review S8d minor 4)
    if (!s.token)
      throw new CCTParamsInvalidError(
        NAME,
        'lanes',
        `the pool State of ${s.mint.toBase58()} cannot be read, so the decimals of its lane toward ${s.selector} are unknown: the binding cannot be planned (check the mint's pool)`,
      )
    return [
      {
        tokenAddress: s.mint.toBase58(),
        remoteChainSelector: s.selector,
        refs,
        decimals: s.token.decimals,
        revision: s.ext.extRevision,
        proofSession: s.ext.rateLimitProofSession,
      },
    ]
  })
}

/**
 * `chooseDecimals`: the given value, or the single value every lane drawing RATE_LIMIT from the
 * target has. Mixed values with no given value: `null` (the caller chooses).
 * @internal
 */
export function chooseDecimals(
  members: readonly BindingLane[],
  given: number | undefined,
): { decimals: number | null; drawing: BindingLane[]; values: number[] } {
  const drawing = members.filter((m) => m.refs & RATE_LIMIT_REF)
  const values = [...new Set(drawing.map((m) => m.decimals))].sort((a, b) => a - b)
  if (given !== undefined) return { decimals: given, drawing, values }
  return { decimals: values.length === 1 ? values[0]! : null, drawing, values }
}

/**
 * The recount rule (N4 d, raise only) per chain: found = stored, normal; found > stored, the owner's
 * repair; found < stored, blocked.
 * @internal
 */
export function recount(
  found: ReadonlyMap<bigint, number>,
  stored: readonly { remoteChainSelector: bigint; total: number }[],
): { up: bigint[]; down: { remoteChainSelector: bigint; total: number; found: number }[] } {
  const up: bigint[] = []
  const down: { remoteChainSelector: bigint; total: number; found: number }[] = []
  for (const r of stored) {
    const n = found.get(r.remoteChainSelector) ?? 0
    if (n > r.total) up.push(r.remoteChainSelector)
    if (n < r.total) down.push({ ...r, found: n })
  }
  return { up, down }
}

/** The lane listing: given lanes, or every lane of the group (`getProgramAccounts`). */
async function listLanes(
  ctx: PlannerContext,
  parsed: ParsedBinding,
): Promise<PoolGroupLaneRequest[]> {
  if (parsed.lanes)
    return parsed.lanes.map((l) => ({
      mint: new PublicKey(l.tokenAddress),
      selector: l.remoteChainSelector,
    }))
  return listPoolGroupLaneRequests(
    NAME,
    ctx.chain,
    { program: ctx.ref.program, group: ctx.ref.group },
    { fix: 'pass every lane of the target in lanes instead' },
  )
}

/** The target's members, read now. */
async function readMembers(
  ctx: PlannerContext,
  parsed: ParsedBinding,
  target: string | null,
): Promise<BindingLane[]> {
  const requests = await listLanes(ctx, parsed)
  const states = await readPoolGroupLaneStates(ctx.chain, ctx.ref.program, requests)
  const read = states.flatMap((s, i) => {
    if (s === null) return []
    if (isUnread(s))
      throw new CCTParamsInvalidError(
        NAME,
        'lanes',
        `the lane of ${requests[i]!.mint.toBase58()} toward ${requests[i]!.selector} cannot be read (${s.reason})`,
      )
    return [s]
  })
  return bindingMembers(read, ctx.ref.group.toBase58(), target)
}

/**
 * Expands the binding plan from current state.
 * @throws {@link CCTParamsInvalidError} if `force` does not list exactly the stranded lanes
 * @throws {@link CCTStateChangedError} if the lane set changed between the read the begin was
 *   planned on and now (cancel with `cancelOpenSession`, then plan again)
 * @internal
 */
export async function expandBinding(
  ctx: PlannerContext,
  parsed: ParsedBinding,
): Promise<Expansion<Name>> {
  const g = ctx.ref.group
  const observedAt = BigInt(await ctx.chain.connection.getSlot('confirmed'))
  const findings: MultiTokenPoolLaneFinding[] = []
  const blocked = (reason: string): Expansion<Name> => ({
    specs: [],
    blockedBy: { reason },
    findings,
    observedAt,
    poolGroupAddress: g.toBase58(),
  })
  const { group } = await readPoolGroup(NAME, ctx.chain, ctx.ref)
  if (group.version < 3)
    return blocked(
      `programUpgrade: the pool group is at version ${group.version}: run migratePoolGroup (permissionless) first; on a 2g program the binding waits for the 2h upgrade`,
    )
  const { policyId } = parsed
  const what = policyId === null ? 'the pool group' : `policy ${policyId}`
  const policy = policyId === null ? null : poolGroupPdas.policy(ctx.ref.program, g, policyId)
  let selectors = group.chainSelectors.map(toBigInt)
  let bound: number | null = decodeParity(group.parity).rateLimitDecimals
  if (policy) {
    const [info] = await getMultipleAccountsInfoPaged(ctx.chain.connection, [policy])
    if (!info)
      throw new CCTParamsInvalidError(NAME, 'policyId', `policy ${policyId} does not exist`)
    const decoded = decodeOwned('policy', info, policy, ctx.ref.program)
    if (decoded.version < 2)
      return blocked(
        `policy ${policyId} is at version 1: run migratePoolGroupRecords (permissionless) first`,
      )
    const view = poolGroupRecordView(decoded)
    if (!view.recordTypes.includes('rateLimit'))
      throw new CCTParamsInvalidError(
        NAME,
        'policyId',
        `policy ${policyId} does not carry RATE_LIMIT`,
      )
    selectors = decoded.chainSelectors.map(toBigInt)
    bound = view.rateLimitDecimals
  }
  const recordAddresses = selectors.map((s) =>
    policy
      ? poolGroupPdas.policyChain(ctx.ref.program, policy, s)
      : poolGroupPdas.groupChain(ctx.ref.program, g, s),
  )
  // one paged read at one point (never the cached single-account read)
  const recordInfos = await getMultipleAccountsInfoPaged(ctx.chain.connection, recordAddresses)
  const records = recordAddresses.map((address, i) => {
    const info = recordInfos[i]
    if (!info)
      throw new CCTParamsInvalidError(NAME, 'policyId', `${what} has no record for ${selectors[i]}`)
    if (policy) {
      const r = decodePoolGroupIdlAccount('policyChainRecord', info.data, address.toBase58())
      return { remoteChainSelector: selectors[i]!, version: r.version, total: r.laneRefCount }
    }
    const r = decodePoolGroupIdlAccount('groupChainPolicy', info.data, address.toBase58())
    return { remoteChainSelector: selectors[i]!, version: r.version, total: r.memberLaneCount }
  })
  const v1 = records.filter((r) => r.version < 2)
  if (v1.length)
    return blocked(
      `${what} has version-1 records (${v1.map((r) => r.remoteChainSelector).join(', ')}): run migratePoolGroupRecords (permissionless) first`,
    )
  const session = bindingSessionOf(group)
  const ours = !!session && session.targetPolicyId === policyId
  const targetKey = policyId === null ? 'group' : `policy-${policyId}`
  // the begin step id carries the session id it opens (counter + 1) and the lane set it was planned
  // on: a landed begin of this run names exactly its own session (review S8d M-A)
  const beginPrefix = (sessionId: number, decimals: number) =>
    `${stepId(ctx, 'beginBinding', targetKey, decimals, `s${sessionId}`)}/`
  const landedBegin =
    session &&
    [...ctx.landed].find((id) => id.startsWith(beginPrefix(session.id, session.decimals)))
  /** The open session was begun by this run: resumed, never cancelled by `cancelOpenSession`. */
  const ownedByRun = ours && landedBegin !== undefined
  if (bound !== null && !session) {
    findings.push({
      check: 'DECIMALS_BOUND',
      severity: 'warning',
      tokenAddress: '',
      remoteChainSelector: 0n,
      recordType: 'rateLimit',
      reason: `${what} is bound to ${bound} decimals already: nothing to do`,
    })
    return { specs: [], findings, observedAt, poolGroupAddress: g.toBase58() }
  }

  const target = policy?.toBase58() ?? null
  const members = await readMembers(ctx, parsed, target)
  const setHash = laneSetHash(members)
  const chosen = chooseDecimals(members, ours ? session.decimals : parsed.decimals)
  if (
    ours &&
    parsed.decimals !== undefined &&
    parsed.decimals !== session.decimals &&
    (ownedByRun || !parsed.cancelOpenSession)
  )
    return blocked(
      `rateLimitBindingSession: the open session binds ${what} to ${session.decimals} decimals, not ${parsed.decimals}: pass cancelOpenSession to start over`,
    )
  const decimals =
    ours && (ownedByRun || !parsed.cancelOpenSession)
      ? session.decimals
      : (parsed.decimals ?? chosen.decimals)
  if (decimals === null)
    return blocked(
      chosen.values.length
        ? `the lanes drawing RATE_LIMIT from ${what} have mixed decimals (${chosen.values.join(', ')}): pass decimals; the lanes with other decimals are moved to inline RATE_LIMIT first`
        : `no lane draws RATE_LIMIT from ${what}, so the decimals cannot be inferred: pass decimals (the members' mint decimals)`,
    )
  const stranded = chosen.drawing.filter((m) => m.decimals !== decimals)
  const forced = parsed.force !== undefined
  if (forced) {
    const want = stranded.map(laneId).sort()
    const got = [...new Set(parsed.force!.stranded.map(laneId))].sort()
    if (want.length !== got.length || want.some((id, i) => id !== got[i]))
      throw new CCTParamsInvalidError(
        NAME,
        'force.strandedLanes',
        `binding ${what} to ${decimals} decimals strands ${want.join(', ') || 'no lane'}: list exactly these (given: ${got.join(', ') || 'none'})`,
      )
  }

  // ── an open session: ours to resume, or one to cancel ──
  // a forced session with stranded lanes finishes only with their exact list (review S8d minor 5)
  if (ours && session.force && stranded.length && !forced && !parsed.cancelOpenSession)
    return blocked(
      `rateLimitBindingSession: the open session (${session.id}) on ${what} was begun with force and strands ${stranded.map(laneId).join(', ')}: pass force with exactly these strandedLanes (and confirmFailClosed) to finish it, or cancelOpenSession to move them inline first`,
    )
  const resume =
    ours &&
    // a session this run began is never cancelled by cancelOpenSession (review S8d M-A)
    (ownedByRun || !parsed.cancelOpenSession) &&
    // a session that cannot finish without stranding lanes it was not forced for is cancelled
    (session.force || !stranded.length)
  const cancel = !!session && !resume
  if (cancel && !parsed.cancelOpenSession)
    return blocked(
      ours
        ? `rateLimitBindingSession: the open session (${session.id}) on ${what} was begun without force, and ${stranded.length} lane(s) drawing RATE_LIMIT from it have other decimals: pass cancelOpenSession, then they move inline first`
        : `rateLimitBindingSession: a binding session (${session!.id}) is open on ${session!.targetPolicyId === null ? 'the pool group' : `policy ${session!.targetPolicyId}`}: finish it, or pass cancelOpenSession`,
    )
  const specs: StepSpec<Name>[] = []
  const rateLimitGate = { kind: 'policy' as const, needed: { all: roleBit('RATE_LIMIT_ROLE') } }
  const targetWrites = [
    keys.group(g),
    ...selectors.map((s) =>
      policyId === null ? keys.chain(g, s) : keys.policyChain(g, policyId, s),
    ),
  ]
  const base = { ...opBase(ctx), policyId }
  let cancelId: string | undefined
  if (cancel) {
    cancelId = stepId(ctx, 'cancelBindingSession', targetKey, session!.id)
    specs.push(
      opStep(
        ctx,
        {
          id: cancelId,
          name: 'cancelBindingSession',
          operation: 'setPoolGroupRateLimitDecimals',
          summary: `cancel the open binding session ${session!.id}`,
          writeSet: [keys.group(g)],
          guardReads: [],
          signer: groupSigner(ctx, { kind: 'either', gates: [rateLimitGate, { kind: 'owner' }] }),
        },
        POOL_GROUP_BINDING_OPERATIONS.setPoolGroupRateLimitDecimals,
        { ...base, policyId: session!.targetPolicyId, step: { kind: 'cancel' as const } },
      ),
    )
  }

  // ── fix-first: the stranded lanes move to inline RATE_LIMIT (revision 1 only) ──
  const moveIds: string[] = []
  if (!resume && !forced && stranded.length) {
    const rev0 = stranded.filter((m) => m.revision < 1)
    if (rev0.length)
      return blocked(
        `the lanes ${rev0.map(laneId).join(', ')} draw RATE_LIMIT from ${what} with other decimals than ${decimals} and are still at revision 0: run migratePoolGroupLanes first (a mixed target binds after the lanes are migrated), then they move to inline RATE_LIMIT`,
      )
    const moves = await strandedMoves(ctx, stranded, decimals, parsed.strandedLimits === 'scaled')
    const limits = moves.flatMap((m) =>
      m.limits.map((l) => ({ ...l, remoteChainSelector: m.remoteChainSelector })),
    )
    // review S8e M3: a scaled limit floored to 0 would stop the lane; one above the record's raw
    // amounts (what the lane had on 2g) loosens it: refused, or confirmed
    const floored = flooredToZero(limits, parsed.strandedLimits === 'scaled')
    if (floored.length)
      return blocked(
        `scaling the record's limits from ${decimals} decimals to the mints' floors an enabled bucket to 0 (${floored.map((l) => `${laneId(l)} ${l.direction}: ${l.target.capacity} at ${l.target.rate}/s`).join(', ')}), which would stop the lane: keep the raw limits (strandedLimits 'raw')`,
      )
    const looser = limits.filter((l) => l.loosens)
    if (looser.length && !parsed.confirmLooserStrandedLimits)
      return blocked(
        `the scaled inline limits loosen the moved lanes above the record's raw limits they have now (${looser.map((l) => `${laneId(l)} ${l.direction}: ${l.record.capacity} at ${l.record.rate}/s to ${l.target.capacity} at ${l.target.rate}/s`).join(', ')}): pass confirmLooserStrandedLimits, or keep the raw limits (strandedLimits 'raw')`,
      )
    for (const m of moves) {
      const id = stepId(ctx, 'moveStrandedLanesInline', m.remoteChainSelector, m.tokenAddresses[0])
      moveIds.push(id)
      // the buckets the move would leave unlimited or different: written in the same transaction
      const writes = m.limits.filter((l) => l.action === 'write')
      specs.push(
        opStep(
          ctx,
          {
            id,
            name: 'moveStrandedLanesInline',
            operation: 'assignPoolGroupLanePolicies',
            ...(cancelId && { dependsOn: [cancelId] }),
            summary: `move RATE_LIMIT of ${m.tokenAddresses.length} lane(s) toward ${m.remoteChainSelector} inline (their mint decimals differ from ${decimals})${writes.length ? `, writing ${writes.length} inline bucket(s) in the same transaction` : ''}`,
            writeSet: m.tokenAddresses.map((t) => keys.lane(t, m.remoteChainSelector)),
            guardReads: [],
            signer: groupSigner(ctx, {
              kind: 'token',
              needed: { all: roleBit('RATE_LIMIT_ROLE') },
            }),
            progress: m.tokenAddresses.length,
          },
          POOL_GROUP_POLICY_OPERATIONS.assignPoolGroupLanePolicies,
          {
            ...opBase(ctx),
            remoteChainSelector: m.remoteChainSelector,
            tokenAddresses: m.tokenAddresses,
            typeSource: m.typeSource,
            ...(writes.length && {
              inlineRateLimitBuckets: writes.map((w) => ({
                tokenAddress: w.tokenAddress,
                direction: w.direction,
                config: w.target,
                ...(w.fastFinality && { fastFinality: true }),
              })),
            }),
          },
        ),
      )
      for (const l of m.limits) {
        if (l.action === 'keep') continue
        findings.push({
          check: 'DECIMALS_UNBOUND',
          severity: 'warning',
          tokenAddress: l.tokenAddress,
          remoteChainSelector: m.remoteChainSelector,
          recordType: 'rateLimit',
          reason:
            l.action === 'write'
              ? `moving RATE_LIMIT inline writes the lane's ${l.fastFinality ? 'fast-finality ' : ''}${l.direction} bucket in the same transaction: ${l.target.capacity} at ${l.target.rate}/s (${parsed.strandedLimits === 'scaled' ? `the record's ${l.record.capacity} at ${l.record.rate}/s scaled from ${decimals} to the mint's ${l.mintDecimals} decimals` : "the record's limit the lane has now"}; the stored inline bucket was ${l.inline.enabled ? `${l.inline.capacity} at ${l.inline.rate}/s` : 'disabled'})`
              : `the record does not limit the lane's ${l.direction} transfers, but its stored inline bucket (${l.inline.capacity} at ${l.inline.rate}/s) applies once RATE_LIMIT is inline: check it, and write another with setPoolGroupMemberLaneInline (rateLimitBucket) if it is not the limit you want`,
        })
      }
    }
  }

  // ── begin ──
  let beginId: string | undefined
  if (!resume) {
    // the session it opens: the counter + 1 (`set_rate_limit_decimals` Begin, binding.rs:340)
    const opens = decodeParity(group.parity).bindingSessionCounter + 1
    beginId = `${beginPrefix(opens, decimals)}${setHash}`
    specs.push(
      opStep(
        ctx,
        {
          id: beginId,
          name: 'beginBinding',
          operation: 'setPoolGroupRateLimitDecimals',
          dependsOn: [...(cancelId ? [cancelId] : []), ...moveIds],
          summary: `begin binding ${what} to ${decimals} decimals${forced ? ` (forced: ${stranded.length} stranded lane(s) fail closed once it finishes)` : ''}; the session freezes links, lane creations, joins, materializations and assignments touching the target until it finishes`,
          writeSet: [keys.group(g)],
          guardReads: [],
          signer: groupSigner(ctx, rateLimitGate),
        },
        POOL_GROUP_BINDING_OPERATIONS.setPoolGroupRateLimitDecimals,
        { ...base, step: { kind: 'begin' as const, decimals, force: forced } },
      ),
    )
  }

  // ── the re-read after Begin (M5): the set the begin was planned on, against a fresh read ──
  let recheckId: string | undefined
  if (resume) {
    // the seal of the begin that opened THIS session (never an older session's, M-A); unsigned and
    // Squads callers pass it in landedStepIds, the signed run tracks it itself
    const sealed = landedBegin?.slice(beginPrefix(session!.id, session!.decimals).length)
    recheckId = stepId(ctx, 'recheckLaneSet', targetKey, session!.id)
    specs.push(
      specOf(
        ctx,
        {
          id: recheckId,
          name: 'recheckLaneSet',
          operation: 'getPoolGroupLanes',
          summary: `re-read the lanes of ${what} and compare them with the set the session was begun on`,
          inputs: { setHash, sealed: sealed ?? null },
          writeSet: [],
          guardReads: targetWrites,
          signer: { kind: 'anyone' },
        },
        {
          evaluate: async (): Promise<MultiTokenPoolPlanBlock | null> => {
            const fresh = laneSetHash(await readMembers(ctx, parsed, target))
            const moved = [
              ...(sealed !== undefined && sealed !== setHash
                ? [{ path: 'binding.laneSet', expected: sealed, actual: setHash }]
                : []),
              ...(fresh !== setHash
                ? [{ path: 'binding.laneSet', expected: setHash, actual: fresh }]
                : []),
            ]
            if (moved.length)
              throw new CCTStateChangedError(
                NAME,
                `the lanes of ${what} changed between the read the binding was planned on and now (a lane linked, unlinked or re-assigned): cancel the session (cancelOpenSession: true) and plan the binding again`,
                {
                  context: {
                    changed: moved,
                    next: 'cancelBindingSession',
                    inputs: { cancelOpenSession: true },
                  },
                },
              )
            return null
          },
        },
      ),
    )
  }

  // ── prove waves: per chain, disjoint, the lanes the session has not counted ──
  const sessionId = resume ? session!.id : -1
  const proveIds: string[] = []
  for (const selector of selectors) {
    const left = members
      .filter((m) => m.remoteChainSelector === selector && m.proofSession !== sessionId)
      .sort((a, b) => a.tokenAddress.localeCompare(b.tokenAddress))
    for (let i = 0; i < left.length; i += parsed.lanesPerTransaction) {
      const wave = left.slice(i, i + parsed.lanesPerTransaction)
      const id = stepId(ctx, 'proveLanes', selector, wave[0]!.tokenAddress)
      proveIds.push(id)
      specs.push(
        opStep(
          ctx,
          {
            id,
            name: 'proveLanes',
            operation: 'setPoolGroupRateLimitDecimals',
            dependsOn: [...(beginId ? [beginId] : []), ...(recheckId ? [recheckId] : [])],
            summary: `prove ${wave.length} lane(s) toward ${selector} into the session`,
            // disjoint lanes per wave; the record counter commutes, so waves may land together
            writeSet: wave.map((m) => keys.lane(m.tokenAddress, selector)),
            guardReads: [],
            signer: { kind: 'anyone', on: g.toBase58() },
            progress: wave.length,
          },
          POOL_GROUP_BINDING_OPERATIONS.setPoolGroupRateLimitDecimals,
          {
            ...base,
            step: {
              kind: 'prove' as const,
              remoteChainSelector: selector,
              tokenAddresses: wave.map((m) => m.tokenAddress),
            },
            lanesPerTransaction: parsed.lanesPerTransaction,
          },
          { crank: true },
        ),
      )
    }
  }

  // ── recount (raise only) and finish ──
  const found = new Map<bigint, number>()
  for (const m of members)
    found.set(m.remoteChainSelector, (found.get(m.remoteChainSelector) ?? 0) + 1)
  const { up, down } = recount(found, records)
  if (down.length)
    return {
      specs,
      blockedBy: {
        reason: `${down
          .map(
            (d) =>
              `the record for ${d.remoteChainSelector} counts ${d.total} lane(s), the enumeration found ${d.found} < ${d.total}`,
          )
          .join(
            '; ',
          )}: Finish cannot pass (only proved lanes count, and the repair never lowers a total). Check the enumeration first (pass lanes for lanes a refused or paginated getProgramAccounts missed); if those lanes really do not exist, the total is an accounting error the SDK cannot repair: cancel the session and report it to the program team.${policyId === null ? ' For the group target this blocks the cutover (the group stays unbound).' : ''}`,
        steps: specs.map((s) => s.step.id),
      },
      findings,
      observedAt,
      poolGroupAddress: g.toBase58(),
    }
  if (up.length)
    findings.push({
      check: 'LANE_COUNT_DRIFT',
      severity: 'warning',
      tokenAddress: '',
      remoteChainSelector: up[0]!,
      recordType: 'rateLimit',
      reason: `the records for ${up.join(', ')} count fewer lanes than the enumeration found (a drifted total): the owner finishes with the raise-only repair (acceptProved), which sets each total to the lanes proved`,
    })
  specs.push(
    opStep(
      ctx,
      {
        id: stepId(ctx, 'finishBinding', targetKey, decimals),
        name: 'finishBinding',
        operation: 'setPoolGroupRateLimitDecimals',
        dependsOn: [...(beginId ? [beginId] : []), ...(recheckId ? [recheckId] : []), ...proveIds],
        summary: `bind ${what} to ${decimals} decimals${up.length ? " (the owner's repair raises drifted totals)" : ''}${stranded.length && forced ? `; ${stranded.length} stranded lane(s) fail closed at once` : ''}`,
        writeSet: targetWrites,
        guardReads: [],
        signer: up.length ? groupSigner(ctx, { kind: 'owner' }) : groupSigner(ctx, rateLimitGate),
      },
      POOL_GROUP_BINDING_OPERATIONS.setPoolGroupRateLimitDecimals,
      {
        ...base,
        step: {
          kind: 'finish' as const,
          acceptProved: up.length > 0,
          ...(forced &&
            stranded.length && {
              strandedLanes: stranded.map(({ tokenAddress, remoteChainSelector }) => ({
                tokenAddress,
                remoteChainSelector,
              })),
              confirmFailClosed: true,
            }),
        },
      },
    ),
  )
  return { specs, findings, observedAt, poolGroupAddress: g.toBase58() }
}

/**
 * The assignments that move stranded lanes' RATE_LIMIT inline: per chain, lanes grouped by their
 * other five sources (an assignment applies one source set to every lane).
 */
async function strandedMoves(
  ctx: PlannerContext,
  stranded: readonly BindingLane[],
  decimals: number,
  scale: boolean,
): Promise<
  {
    remoteChainSelector: bigint
    tokenAddresses: string[]
    typeSource: PoolGroupTypeSource
    limits: StrandedInlineLimit[]
  }[]
> {
  const states = await readPoolGroupLaneStates(
    ctx.chain,
    ctx.ref.program,
    stranded.map((m) => ({ mint: new PublicKey(m.tokenAddress), selector: m.remoteChainSelector })),
  )
  const policyIds = new Map<string, number>()
  const out = new Map<
    string,
    {
      remoteChainSelector: bigint
      tokenAddresses: string[]
      typeSource: PoolGroupTypeSource
      limits: StrandedInlineLimit[]
    }
  >()
  for (const [i, s] of states.entries()) {
    if (!s || isUnread(s) || !s.ext)
      throw new CCTParamsInvalidError(
        NAME,
        'lanes',
        `the lane ${laneId(stranded[i]!)} cannot be read`,
      )
    const source = {} as PoolGroupTypeSource
    for (const [type, src] of Object.entries(s.ext.typeSource) as [
      keyof PoolGroupTypeSource,
      (typeof s.ext.typeSource)['connection'],
    ][]) {
      if (type === 'rateLimit' || src.kind === 'inline') source[type] = { kind: 'inline' }
      else if (src.kind === 'default') source[type] = { kind: 'default' }
      else {
        const address = s.ext.policySlots[src.slot]!
        if (!policyIds.has(address)) {
          const [info] = await getMultipleAccountsInfoPaged(ctx.chain.connection, [
            new PublicKey(address),
          ])
          if (!info)
            throw new CCTParamsInvalidError(NAME, 'lanes', `the policy ${address} does not exist`)
          policyIds.set(
            address,
            decodeOwned('policy', info, new PublicKey(address), ctx.ref.program).policyId,
          )
        }
        source[type] = { kind: 'policy', policyId: policyIds.get(address)! }
      }
    }
    const key = `${s.selector}|${JSON.stringify(source)}`
    const entry = out.get(key) ?? {
      remoteChainSelector: s.selector,
      tokenAddresses: [],
      typeSource: source,
      limits: [],
    }
    // S9d minor 6: an override that does not decode would leave its FTF pair unwritten
    const refusal = ftfOverrideRefusal(s, laneId(stranded[i]!))
    if (refusal) throw new CCTParamsInvalidError(NAME, 'lanes', refusal)
    entry.tokenAddresses.push(s.mint.toBase58())
    entry.limits.push(...strandedInlineLimits(s, decimals, scale))
    out.set(key, entry)
  }
  return [...out.values()]
}

/**
 * Why a stranded lane cannot move inline (S9d minor 6): the move writes its FTF pair into the lane's
 * override, and an override that exists but does not decode would be skipped silently (its stored
 * configs unknown). `undefined` when the override reads or is absent. Pure.
 * @internal
 */
export function ftfOverrideRefusal(
  state: Pick<PoolGroupLaneState, 'ftfOverrideUnreadable'>,
  lane: string,
): string | undefined {
  if (state.ftfOverrideUnreadable === undefined) return undefined
  return `the FTF override (ChainConfigOverride) of ${lane} does not decode (${state.ftfOverrideUnreadable}), so moving its RATE_LIMIT inline cannot write its fast-finality buckets: report the account to the program team; the lane cannot move inline until it reads`
}

/**
 * The scaled limits floored to 0 (review S8f m1): only with `strandedLimits: 'scaled'`, and only an
 * amount whose raw record value is non-zero (a raw 0 is the record's own choice, kept as it is).
 * @internal
 */
export function flooredToZero<L extends Pick<StrandedInlineLimit, 'record' | 'target'>>(
  limits: readonly L[],
  scaled: boolean,
): L[] {
  if (!scaled) return []
  return limits.filter(
    (l) =>
      l.target.enabled &&
      ((l.target.capacity === 0n && l.record.capacity !== 0n) ||
        (l.target.rate === 0n && l.record.rate !== 0n)),
  )
}

/** Scales a token amount counted in `from` decimals to `to` decimals (floor). @internal */
export function scaleAmount(amount: bigint, from: number, to: number): bigint {
  return to >= from
    ? amount * BigInt(10) ** BigInt(to - from)
    : amount / BigInt(10) ** BigInt(from - to)
}

/** What moving one stranded lane's RATE_LIMIT inline does to one default bucket (M-C, M3). @internal */
export type StrandedInlineLimit = {
  tokenAddress: string
  direction: 'outbound' | 'inbound'
  mintDecimals: number
  /** The record's limit, raw: what the lane has now (on 2g its buckets follow it in its own units). */
  record: RateLimitConfig
  /** The limit the move keeps: the record's raw one, or with `scale` its amounts scaled to the mint's decimals (floor). */
  target: RateLimitConfig
  /** The lane's stored inline config, which the move applies. */
  inline: RateLimitConfig
  /** `target` is above the raw record limit (a scaled loosening, review S8e M3). */
  loosens: boolean
  /** `keep`: the stored config is the target; `write`: the move writes the target; `warn`: the record does not limit this direction, the stored config does. */
  action: 'keep' | 'write' | 'warn'
  /** The fast-finality bucket (the lane's FTF override), written with the default pair (S9 §3.3, Q6). */
  fastFinality?: boolean
}

/**
 * The default buckets of a stranded lane before and after its RATE_LIMIT moves inline: the move
 * applies the lane's stored inline configs, so where the record limits the lane and the stored
 * config differs, the move writes the record's limit (review S8d M-C). By default the raw amounts
 * the lane follows now (its effective limit is unchanged); with `scale`, scaled from the binding's
 * `decimals` to the mint's (review S8e M3: opt-in, a loosening is flagged). Pure.
 * @internal
 */
export function strandedInlineLimits(
  state: PoolGroupLaneState,
  decimals: number,
  scale = false,
): StrandedInlineLimit[] {
  const record = laneSectionsFor(state, 'rateLimit')
  if (!record || isUnread(record) || !state.token) return []
  const mintDecimals = state.token.decimals
  const { base } = state.chainConfig
  const pair = (fastFinality: boolean) =>
    (['outbound', 'inbound'] as const).map((direction) => {
      const rec = decodeRateLimitConfig(
        fastFinality
          ? direction === 'outbound'
            ? record.rateLimit.ftfOutbound
            : record.rateLimit.ftfInbound
          : record.rateLimit[direction],
      )
      const inline = fastFinality
        ? state.ftfOverrideConfig![direction]
        : decodeRateLimitConfig(
            (direction === 'outbound' ? base.outboundRateLimit : base.inboundRateLimit).cfg,
          )
      return limitOf(direction, rec, inline, fastFinality)
    })
  const limitOf = (
    direction: 'outbound' | 'inbound',
    rec: RateLimitConfig,
    inline: RateLimitConfig,
    fastFinality: boolean,
  ): StrandedInlineLimit => {
    const target: RateLimitConfig =
      rec.enabled && scale
        ? {
            enabled: true,
            capacity: scaleAmount(rec.capacity, decimals, mintDecimals),
            rate: scaleAmount(rec.rate, decimals, mintDecimals),
          }
        : rec
    const same =
      inline.enabled === target.enabled &&
      (!inline.enabled || (inline.capacity === target.capacity && inline.rate === target.rate))
    return {
      tokenAddress: state.mint.toBase58(),
      direction,
      mintDecimals,
      record: rec,
      target,
      inline,
      loosens:
        rec.enabled && target.enabled && (target.capacity > rec.capacity || target.rate > rec.rate),
      // S9 §3.3 (Q6): the FTF pair follows the record's FTF config, a disabled one included (an
      // enabled stored config would otherwise apply a limit nobody chose)
      action: same ? 'keep' : rec.enabled || fastFinality ? 'write' : 'warn',
      ...(fastFinality && { fastFinality: true }),
    }
  }
  // the FTF pair only where the lane has its override (it holds the FTF buckets); without one, FTF
  // transfers draw on the default bucket
  return [...pair(false), ...(state.ftfOverrideConfig ? pair(true) : [])]
}

/** For tests: the step specs' names. @internal */
export const bindingStepNames = (e: Expansion<Name>) => e.specs.map((s) => s.step.name)
