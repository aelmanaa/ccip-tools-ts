/**
 * The state read and the steps both the onboarding and the chain enablement planners plan: the
 * driven-lanes pause and admission (`set_group_chain_lanes`), materialization, policy assignment,
 * the lane check and the unpause.
 *
 * @packageDocumentation
 */

import {
  AddressLookupTableAccount,
  AddressLookupTableProgram,
  ComputeBudgetProgram,
  PublicKey,
} from '@solana/web3.js'

import type { ChainGetter, LaneRecordType } from '../../../../chain.ts'
import type { FinalityAllowed } from '../../../../extra-args.ts'
import { ChainFamily } from '../../../../networks.ts'
import { getAccountInfoFresh } from '../../../../solana/utils.ts'
import { canonicalJson } from '../../../canonical.ts'
import { type PlannedStepFields, stableChunks } from '../../../multi-token-pool-plan-engine.ts'
import type {
  MultiTokenPoolLaneFinding,
  MultiTokenPoolPlanBlock,
  MultiTokenPoolRemoteAttestation,
  MultiTokenPoolStepSigner,
} from '../../../multi-token-pool.ts'
import { deriveTokenPoolConfigPda } from '../../programs/token-pool.ts'
import {
  AppendToLookupTable,
  EXTEND_CHUNK_SIZE,
} from '../../token-admin-registry/operations/append-to-lookup-table.ts'
import { CreateLookupTable } from '../../token-admin-registry/operations/create-lookup-table.ts'
import { parseAllowedFinality } from '../../token-pool/operations/chain-config-v2.ts'
import { poolGroupPdas } from '../accounts.ts'
import { POOL_GROUP_POLICY_TYPES } from '../decode.ts'
import { POOL_GROUP_DRIVEN_LANE_OPERATIONS } from '../operations/driven-lanes.ts'
import { GetPoolGroupChain } from '../operations/get-pool-group-chain.ts'
import { GetPoolGroupMembers } from '../operations/get-pool-group-members.ts'
import { GetPoolGroup } from '../operations/get-pool-group.ts'
import { readPoolGroupLanes } from '../operations/lane.ts'
import { CheckMultiTokenPoolLane } from '../operations/multi-token-pool.ts'
import { POOL_GROUP_PAUSE_OPERATIONS } from '../operations/pauses.ts'
import { POOL_GROUP_POLICY_OPERATIONS } from '../operations/policies.ts'
import { readPoolStates } from '../operations/write-common.ts'
import { executePoolGroupTransactions, packPoolGroupTransactions } from '../packer.ts'
import {
  type PoolGroupGate,
  FINALITY_WRITE,
  gateSigner,
  policyRole,
  roleBit,
  typeRolesMask,
} from '../roles.ts'
import type {
  GetPoolGroupChainResult,
  GetPoolGroupLaneResult,
  GetPoolGroupResult,
  PoolGroupClassSource,
  PoolGroupLaneKey,
  PoolGroupMember,
  PoolGroupSections,
} from '../types.ts'
import type {
  PoolGroupExecuteResult,
  PoolGroupSectionUpdate,
  PoolGroupTypeSource,
  PoolGroupUnsignedResult,
  PoolGroupUnsignedTx,
} from '../write-types.ts'
import {
  type PlannerContext,
  type PoolGroupOpLike,
  type StepSpec,
  bindPoolGroupOp,
  keys,
  laneKeyOf,
  specOf,
  stepId,
  toPlannerTx,
} from './context.ts'

/** Lanes per materialize, assign or sync step (the op packs them into as many transactions as fit). @internal */
export const LANES_PER_STEP = 24

/** What a planner reads of a pool group in one go. @internal */
export type PlanState = {
  /** Slot of the read. */
  slot: bigint
  /** The group; `null` when absent. */
  group: GetPoolGroupResult | null
  /** Chain records by selector (those that exist). */
  records: Map<bigint, GetPoolGroupChainResult>
  /** Members of the group by mint (of the mints read). */
  members: Map<string, PoolGroupMember>
  /** Existing lanes by `<mint>:<selector>` (of the pairs read). */
  lanes: Map<string, GetPoolGroupLaneResult>
  /** Pool owners by mint (of the mints whose pool exists). */
  poolOwners: Map<string, string>
}

/**
 * Reads the group, the chain records of `selectors` (subset joined with `mints`), the members and
 * pools among `mints`, and every lane of `mints` × `selectors` that exists. A missing group reads as
 * `null` (onboarding with `create`).
 * @internal
 */
export async function readPlanState(
  ctx: PlannerContext,
  { selectors, mints }: { selectors: readonly bigint[]; mints: readonly string[] },
): Promise<PlanState> {
  const { chain, ref } = ctx
  const slot = BigInt(await chain.connection.getSlot('confirmed'))
  const refParams = {
    poolProgramAddress: ref.program.toBase58(),
    poolGroupAddress: ref.group.toBase58(),
    ...(ref.expectedOwner && { expectedOwner: ref.expectedOwner.toBase58() }),
  }
  const groupInfo = await getAccountInfoFresh(chain.connection, ref.group)
  const poolInfos = mints.length
    ? await chain.connection.getMultipleAccountsInfo(
        mints.map((m) => deriveTokenPoolConfigPda(ref.program, new PublicKey(m))),
      )
    : []
  const withPool = mints.filter((_, i) => poolInfos[i]?.owner.equals(ref.program))
  const pools = await readPoolStates(
    ctx.operation,
    chain,
    ref.program,
    withPool.map((m) => new PublicKey(m)),
  )
  const poolOwners = new Map(withPool.map((m, i) => [m, pools[i]!.state.owner.toBase58()]))
  if (!groupInfo)
    return {
      slot,
      group: null,
      records: new Map(),
      members: new Map(),
      lanes: new Map(),
      poolOwners,
    }
  const group = await new GetPoolGroup().query(chain, refParams)
  const present = selectors.filter((s) => group.remoteChainSelectors.includes(s))
  const records = new Map<bigint, GetPoolGroupChainResult>()
  for (const s of present)
    records.set(
      s,
      await new GetPoolGroupChain().query(chain, {
        ...refParams,
        remoteChainSelector: s,
        ...(mints.length && { tokenAddresses: [...mints] }),
      }),
    )
  const members = new Map<string, PoolGroupMember>()
  for (const m of await membersAmong(ctx, mints)) members.set(m.tokenAddress, m)
  const requests = withPool.flatMap((m) =>
    selectors.map((selector) => ({ mint: new PublicKey(m), selector })),
  )
  const lanes = new Map<string, GetPoolGroupLaneResult>()
  if (requests.length)
    for (const l of await readPoolGroupLanes(ctx.operation, chain, ref.program, requests, {
      skipMissing: true,
    }))
      lanes.set(laneKeyOf(l), l)
  return { slot, group, records, members, lanes, poolOwners }
}

/**
 * The members of the pool group among `mints` (no `getProgramAccounts`): the mints whose
 * `GroupMember` PDA names this group are read; the others are not members.
 * @internal
 */
export async function membersAmong(
  ctx: PlannerContext,
  mints: readonly string[],
): Promise<PoolGroupMember[]> {
  if (!mints.length) return []
  const addresses = mints.map((m) => poolGroupPdas.groupMember(ctx.ref.program, new PublicKey(m)))
  const infos = await ctx.chain.connection.getMultipleAccountsInfo(addresses)
  const present = mints.filter((_, i) => {
    const info = infos[i]
    // GroupMember: discriminator, version, bump, then the group
    return (
      !!info?.owner.equals(ctx.ref.program) &&
      info.data.length >= 42 &&
      new PublicKey(info.data.subarray(10, 42)).equals(ctx.ref.group)
    )
  })
  if (!present.length) return []
  const { poolGroupMembers } = await new GetPoolGroupMembers().query(ctx.chain, {
    poolProgramAddress: ctx.ref.program.toBase58(),
    poolGroupAddress: ctx.ref.group.toBase58(),
    tokenAddresses: present,
  })
  return poolGroupMembers
}

/** Whether `record` admits the member `mint` (all members, or the subset holds it). @internal */
export function recordAdmits(record: GetPoolGroupChainResult, mint: string): boolean {
  if (record.laneMode === 'all-members') return true
  return record.laneMode === 'subset' && record.subsetTokens.includes(mint)
}

/** Whether a chain record is live: a lane mode and the driven lanes not paused. @internal */
export const recordLive = (record: GetPoolGroupChainResult) =>
  record.laneMode !== 'off' && !record.drivenLanesPaused

/**
 * Whether a chain record runs its driven lanes now (live, and neither the group nor both chain
 * directions paused): a lane it admits is materializable live by anyone, so the planner creates it
 * paused in the admitting transaction (`createLanesPaused`, the ops' `admitsLive`). @internal
 */
export const recordRuns = (record: GetPoolGroupChainResult) =>
  recordLive(record) && !record.groupPaused && !(record.pausedOutbound && record.pausedInbound)

/** Whether a lane of this pool group exists for the pair. @internal */
export function laneOf(
  state: PlanState,
  mint: string,
  selector: bigint,
): GetPoolGroupLaneResult | undefined {
  return state.lanes.get(`${mint}:${selector}`)
}

/** Lower-cased hex, so EVM spellings compare equal. */
const norm = (v: unknown): unknown =>
  typeof v === 'string' && /^0x/i.test(v) ? v.toLowerCase() : v

/** Rate limit as compared: absent amounts are zero. */
const rl = (b: { enabled: boolean; capacity?: bigint; rate?: bigint }) => ({
  enabled: b.enabled,
  capacity: b.capacity ?? 0n,
  rate: b.rate ?? 0n,
})

/**
 * Whether `update` already holds on `sections` (every given field equal), so the write is done.
 * @internal
 */
export function sectionHolds(sections: PoolGroupSections, update: PoolGroupSectionUpdate): boolean {
  const same = (a: unknown, b: unknown) => canonicalJson(a) === canonicalJson(b)
  const fee = sections.fee.tokenTransferFeeConfig
  const given = (keys: readonly string[]) =>
    keys.every((k) => {
      const v: unknown = Reflect.get(update, k)
      return v === undefined || same(v, Reflect.get(fee, k))
    })
  switch (update.recordType) {
    case 'connection': {
      const want = update.allowedFinality
      const have = sections.connection.allowedFinality
      return same(
        { depth: want.finalityDepth, safe: !!want.finalitySafe },
        { depth: have.finalityDepth, safe: !!have.finalitySafe },
      )
    }
    case 'remotePool': {
      const have = sections.connection
      if (
        update.remotePools &&
        !same(
          update.remotePools.map((p) => norm(p)),
          have.remotePools.map((p) => norm(p.address)),
        )
      )
        return false
      return !update.poolDataFormat || update.poolDataFormat === have.poolDataFormat
    }
    case 'fee':
      return given(FEE_KEYS)
    case 'destOverhead':
      return given(['destGasOverhead', 'destBytesOverhead'])
    case 'rateLimit':
      return (
        ['outbound', 'inbound', 'fastFinalityOutbound', 'fastFinalityInbound'] as const
      ).every((k) => {
        const v = update.rateLimit[k]
        return v === undefined || same(rl(v), rl(sections.rateLimit[k]))
      })
    default:
      return false
  }
}

/** The FEE type's public fields. */
const FEE_KEYS = [
  'finalityFeeUSDCents',
  'fastFinalityFeeUSDCents',
  'finalityTransferFeeBps',
  'fastFinalityTransferFeeBps',
  'isEnabled',
] as const

/**
 * The signer of a pool-group write gated on `gate` (roles.ts): `anyOf` lists the roles that pass,
 * by the EVM PCM role names, so a plan reads the same on both families (A26).
 * @internal
 */
export const groupSigner = (ctx: PlannerContext, gate: PoolGroupGate): MultiTokenPoolStepSigner =>
  gateSigner(ctx.ref.group, gate)

/**
 * The gate of `set_member_remote_tokens` adding chains (`token_gate(CONNECTION)`: the token owner
 * may only drop them, 2g), and with `createLanesPaused` the `set_lane_pause` it also signs (the
 * group owner or `PAUSER_ROLE`): one signer holding both.
 * @internal
 */
export function memberRemoteTokensGate(createsPaused: boolean): PoolGroupGate {
  const connection: PoolGroupGate = { kind: 'token', needed: { all: roleBit('CONNECTION_ROLE') } }
  return createsPaused
    ? {
        kind: 'both',
        gates: [connection, { kind: 'pause', current: [false, false], requested: [true, true] }],
      }
    : connection
}

/**
 * The gate of a chain or policy record write of `section` (`policy_gate(section_write_roles)`, 2h:
 * one role per type): the type's role, `CONFIG_ROLE` only for a finality that differs from
 * `currentFinality` (the record's; unknown counts as a change). Detaching from a default needs the
 * type's role. A field set to its current value still counts: the hint may ask for more than the
 * program, never less.
 * @internal
 */
export function sectionGate(
  section: PoolGroupSectionUpdate,
  detach: boolean,
  currentFinality?: FinalityAllowed,
): PoolGroupGate {
  const role = typeRolesMask([section.recordType])
  const finality =
    section.recordType === 'connection' && finalityChanges(section.allowedFinality, currentFinality)
      ? FINALITY_WRITE
      : 0
  void detach
  return { kind: 'policy', needed: { all: role | finality } }
}

/** Whether writing `next` changes `current` (an unknown current counts as a change). */
function finalityChanges(next: FinalityAllowed, current: FinalityAllowed | undefined): boolean {
  if (current === undefined) return true
  const [a, b] = [next, current].map((f) => parseAllowedFinality('planner', f))
  return a!.flags !== b!.flags || a!.blockDepth !== b!.blockDepth
}

/**
 * The order a chain record's sections are written in, dependencies first. The program validates
 * the record's pool-data demand after each write (`validate_pool_data_fee`): a long pool-data
 * format needs an overhead covering it. So DestOverhead (and Fee) go before RemotePool, unless
 * RemotePool moves to legacy data, which then goes first so a lowered overhead is valid (review S4).
 * Connection and RATE_LIMIT depend on neither. The order is stable within a rank.
 * @internal
 */
export function orderSections<S extends PoolGroupSectionUpdate>(sections: readonly S[]): S[] {
  const toLegacy = sections.some(
    (x) => x.recordType === 'remotePool' && x.poolDataFormat === 'legacy',
  )
  const rank = (x: S) =>
    x.recordType === 'remotePool'
      ? toLegacy
        ? 0
        : 4
      : x.recordType === 'destOverhead'
        ? 1
        : x.recordType === 'fee'
          ? 2
          : 3
  return [...sections].sort((a, b) => rank(a) - rank(b))
}

/**
 * The co-signer of a membership write on a closed pool group (`group_approver`: a `CONFIG_ROLE` or
 * `TOKEN_MANAGER_ROLE` holder; live P4-S1), or `undefined` with open membership. The actors decide
 * first; otherwise a holder from the group's role table (the run's actor when it holds one). A
 * group this run creates: a holder among the `initialRoles` the create step grants (the caller's,
 * or the `CONFIG_ROLE` the run grants the creator). `null` when the group is closed and no one
 * holds either role: no one can co-sign, so the membership writes are blocked, never sent to fail
 * (review minor 3).
 * @internal
 */
export function membershipApproverOf(
  ctx: PlannerContext,
  group:
    | Pick<GetPoolGroupResult, 'openMembership' | 'roles'>
    | { created: { openMembership?: boolean; initialRoles?: Partial<Record<string, string[]>> } }
    | null,
): string | undefined | null {
  if (!group) return undefined
  const resolved = resolvedAddress(ctx, groupSigner(ctx, { kind: 'members' }))
  if ('created' in group) {
    if (group.created.openMembership) return undefined
    const roles = group.created.initialRoles ?? {}
    const holders = [...(roles.TOKEN_MANAGER_ROLE ?? []), ...(roles.CONFIG_ROLE ?? [])]
    return holders.includes(resolved) ? resolved : (holders[0] ?? null)
  }
  if (group.openMembership) return undefined
  const holders = [...group.roles.TOKEN_MANAGER_ROLE, ...group.roles.CONFIG_ROLE]
  return holders.includes(resolved) ? resolved : (holders[0] ?? null)
}

/**
 * The signer and `authority` of a membership write (join, init or link lanes): the pool owner
 * signs as `authority`; a separate approver co-signs. The step is the approver's when the pool
 * owner is the run's actor but the approver is not (so the engine hands it to the approver,
 * never failing at send); otherwise the pool owner's.
 * @internal
 */
export function membershipStepSigner(
  ctx: PlannerContext,
  owner: string,
  approver: string | undefined,
): { signer: MultiTokenPoolStepSigner; authority: string } {
  const ownerSigner = poolOwnerSigner(ctx, owner)
  const authority = resolvedAddress(ctx, ownerSigner)
  if (!approver || approver === authority) return { signer: ownerSigner, authority }
  if (authority === ctx.actor)
    return {
      signer: { ...groupSigner(ctx, { kind: 'members' }), address: approver },
      authority,
    }
  return { signer: ownerSigner, authority }
}

/**
 * Whether a planner writes the group's fee-token list (S9d M3): a version-2 registry holds a list,
 * and an empty one is a value (`set_group_fee_tokens([])` makes the registry version 2), so it is
 * written only while the registry is not version 2, or when `requested` is a given list that
 * differs from the stored one (`'billing'` never rewrites a stored list). Pure.
 * @internal
 */
export function feeTokensToWrite(
  registry: { version: number | null; feeTokens: readonly string[] } | null | undefined,
  requested: readonly string[] | 'billing',
  given: boolean,
): boolean {
  if (registry?.version !== 2) return true
  if (!given || !Array.isArray(requested)) return false
  const sorted = (xs: readonly string[]) => [...xs].sort((a, b) => a.localeCompare(b)).join()
  return sorted(requested) !== sorted(registry.feeTokens)
}

/**
 * The warning of a group that lists no fee tokens (S9d M3): a leave then sweeps only the member's
 * own mint, its other fees stay in its vault (the token owner's after the leave). @internal
 */
export function noFeeTokensFinding(group: string): MultiTokenPoolLaneFinding {
  return {
    check: 'FEE_TOKEN_UNLISTED',
    severity: 'warning',
    tokenAddress: '',
    remoteChainSelector: 0n,
    reason: `${group} lists no fee tokens: a member's leave sweeps only its own mint, and its fees in other tokens stay in its vault, the token owner's after the leave (a FEE_COLLECTOR_ROLE holder lists them with setPoolGroupFeeTokens, or withdraws them first with withdrawPoolGroupMemberFeeTokens)`,
  }
}

/** The signer of a lane owner's write. @internal */
export function poolOwnerSigner(
  ctx: PlannerContext,
  owner: string | undefined,
  tokenAddress?: string,
): MultiTokenPoolStepSigner {
  return {
    kind: 'pool-owner',
    on: ctx.ref.group.toBase58(),
    ...(tokenAddress && { tokenAddress }),
    ...(owner && { address: owner }),
  }
}

/** The ref and op options every pool-group op step takes. @internal */
export function opBase(ctx: PlannerContext) {
  return {
    poolProgramAddress: ctx.ref.program.toBase58(),
    poolGroupAddress: ctx.ref.group.toBase58(),
    ...(ctx.budget && { budget: ctx.budget }),
    ...(ctx.getChain && { getChain: ctx.getChain }),
    ...(ctx.concurrency !== undefined && { concurrency: ctx.concurrency }),
  }
}

/** The fields of an op's params that go into `step.inputs` (no functions, no budget). @internal */
export function inputsOf(params: object): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(params).filter(
      ([k, v]) => !['budget', 'getChain', 'concurrency'].includes(k) && v !== undefined,
    ),
  )
}

/** The lane-check options a planner passes to `checkMultiTokenPoolLane`. @internal */
export type LaneCheckInputs = {
  getChain?: ChainGetter
  remoteAttestations?: MultiTokenPoolRemoteAttestation[]
  minDestGasOverhead?: number
  maxTransferFeeBps?: number
}

/** The given lane-check options, without the undefined ones. @internal */
export function laneCheckOptions(o: LaneCheckInputs): LaneCheckInputs {
  return {
    ...(o.getChain && { getChain: o.getChain }),
    ...(o.remoteAttestations && { remoteAttestations: o.remoteAttestations }),
    ...(o.minDestGasOverhead !== undefined && { minDestGasOverhead: o.minDestGasOverhead }),
    ...(o.maxTransferFeeBps !== undefined && { maxTransferFeeBps: o.maxTransferFeeBps }),
  }
}

/** A signer resolved through `actors`, else the run's actor (`crankPayer` for a crank). @internal */
export function resolvedAddress(
  ctx: PlannerContext,
  signer: MultiTokenPoolStepSigner,
  crank = false,
): string {
  return specOf(
    ctx,
    {
      id: '',
      name: '',
      operation: '',
      summary: '',
      inputs: {},
      writeSet: [],
      guardReads: [],
      signer,
    },
    { crank },
  ).step.signer.address!
}

/**
 * A step that runs one pool-group write: `authority` is the step's resolved signer, `inputs` the op
 * params as the op takes them (no budget, no functions), and both paths build on current state.
 * @internal
 */
export function opStep<Name extends string, P extends { authority?: string }>(
  ctx: PlannerContext,
  fields: Omit<PlannedStepFields<Name>, 'inputs' | 'signer'> & { signer: MultiTokenPoolStepSigner },
  op: PoolGroupOpLike<P>,
  params: P,
  options: {
    crank?: boolean
    created?: (r: PoolGroupUnsignedResult | PoolGroupExecuteResult) => Record<string, string>
    /** The op's `authority` when it is not the step's signer (a co-signed membership write). */
    authority?: string
  } = {},
): StepSpec<Name> {
  const authority = options.authority ?? resolvedAddress(ctx, fields.signer, options.crank)
  const full = { ...params, authority }
  return specOf(
    ctx,
    { ...fields, inputs: inputsOf(full) },
    {
      ...(options.crank && { crank: true }),
      run: bindPoolGroupOp(ctx.chain, op, full, options.created),
    },
  )
}

/**
 * `set_group_chain_lanes` as a step: the driven-lanes pause (leaving `'off'`, with the mode), an
 * admission on a live chain (with the acknowledged lanes, or creating the lanes it opens paused), or
 * the unpause.
 * @internal
 */
export function chainLanesStep<Name extends string>(
  ctx: PlannerContext,
  name: Name,
  input: {
    selector: bigint
    laneMode?: 'all-members' | 'subset'
    drivenLanesPaused?: boolean
    addTokens?: string[]
    acknowledgeLiveAdmission?: PoolGroupLaneKey[]
    /** Lanes the admission opens on a running chain, created paused in its transaction. */
    createPaused?: PoolGroupLaneKey[]
    dependsOn: string[]
    summary: string
    id: string
  },
): StepSpec<Name> {
  // set_group_chain_lanes: the lanes are the CONNECTION writer's; the pause flag the pause roles',
  // or the CONNECTION writer's in the enabling write (which starts paused); creating lane pauses
  // needs a pause role on top of the CONNECTION writer
  const connection = policyRole('CONNECTION_ROLE')
  const gate: PoolGroupGate = input.createPaused?.length
    ? { kind: 'both', gates: [connection, { kind: 'pause', current: [false], requested: [true] }] }
    : input.drivenLanesPaused === false
      ? { kind: 'pause', current: [true], requested: [false] }
      : input.drivenLanesPaused === true && input.laneMode === undefined
        ? { kind: 'pause', current: [false], requested: [true] }
        : input.drivenLanesPaused === true
          ? {
              kind: 'either',
              gates: [connection, { kind: 'pause', current: [false], requested: [true] }],
            }
          : connection
  return opStep(
    ctx,
    {
      id: input.id,
      name,
      operation: 'setPoolGroupChainLanes',
      dependsOn: input.dependsOn,
      summary: input.summary,
      writeSet: [
        keys.chain(ctx.ref.group, input.selector),
        ...(input.createPaused ?? []).map((l) => keys.lane(l.tokenAddress, l.remoteChainSelector)),
      ],
      guardReads: [
        ...(input.addTokens ?? []).map(keys.member),
        ...(input.acknowledgeLiveAdmission ?? []).map((l) =>
          keys.lane(l.tokenAddress, l.remoteChainSelector),
        ),
      ],
      signer: groupSigner(ctx, gate),
    },
    POOL_GROUP_DRIVEN_LANE_OPERATIONS.setPoolGroupChainLanes,
    {
      ...opBase(ctx),
      remoteChainSelector: input.selector,
      ...(input.laneMode && { laneMode: input.laneMode }),
      ...(input.drivenLanesPaused !== undefined && { drivenLanesPaused: input.drivenLanesPaused }),
      ...(input.addTokens?.length && { addTokens: input.addTokens }),
      ...(input.acknowledgeLiveAdmission?.length && {
        acknowledgeLiveAdmission: input.acknowledgeLiveAdmission,
      }),
      ...(input.createPaused?.length && { createLanesPaused: true }),
    },
  )
}

/**
 * The lift of lane pauses this run set when it created the lanes paused (`createLanesPaused`): one
 * `set_lane_pause(false, false)` step per mint, which runs the make-live check on the lanes' real
 * accounts. Only when `unpauseDecision` lets it.
 * @internal
 */
export function laneUnpauseStep<Name extends string>(
  ctx: PlannerContext,
  name: Name,
  input: {
    mint: string
    owner: string | undefined
    selectors: bigint[]
    dependsOn: string[]
    id: string
  },
): StepSpec<Name> {
  return opStep(
    ctx,
    {
      id: input.id,
      name,
      operation: 'setPoolGroupLanePause',
      dependsOn: input.dependsOn,
      summary: `lift the lane pause this run set on ${input.selectors.length} lane(s) of ${input.mint}`,
      writeSet: input.selectors.map((c) => keys.lane(input.mint, c)),
      guardReads: input.selectors.map((c) => keys.chain(ctx.ref.group, c)),
      // 2g: the lane's token owner no longer pauses; the group owner or UNPAUSER_ROLE clears
      signer: groupSigner(ctx, { kind: 'pause', current: [true, true], requested: [false, false] }),
      progress: input.selectors.length,
    },
    POOL_GROUP_PAUSE_OPERATIONS.setPoolGroupLanePause,
    {
      ...opBase(ctx),
      tokenAddress: input.mint,
      remoteChainSelectors: input.selectors,
      pausedOutbound: false,
      pausedInbound: false,
    },
  )
}

/**
 * Whether a lane is still as this run's paused creation left it: driven, of this pool group, and
 * paused both ways by its own flags (the `onChain` input of `unpauseDecision`). @internal
 */
export function lanePausedAsCreated(
  lane: GetPoolGroupLaneResult | undefined,
  group: PublicKey,
): { ok: true } | { ok: false; reason: string } {
  if (!lane) return { ok: false, reason: 'the lane does not exist' }
  if (lane.poolGroupAddress !== group.toBase58())
    return { ok: false, reason: 'the lane is not linked to this pool group' }
  if (!lane.pausedOutbound || !lane.pausedInbound)
    return {
      ok: false,
      reason: `its own pause is outbound ${lane.pausedOutbound}, inbound ${lane.pausedInbound}, not both, as this run set it`,
    }
  return { ok: true }
}

/**
 * `materialize_group_lanes` steps on `selector` (cranks): `all` (the full candidate list, in a stable
 * order) chunked with {@link stableChunks}, each chunk keeping the mints `keep` admits, its id keyed
 * by the chunk's first candidate (M1).
 * @internal
 */
export function materializeSteps<Name extends string>(
  ctx: PlannerContext,
  name: Name,
  selector: bigint,
  all: readonly string[],
  keep: (mint: string) => boolean,
  dependsOn: (chunk: string[]) => string[],
): StepSpec<Name>[] {
  return stableChunks(all, LANES_PER_STEP, keep, (m) => m).chunks.map(({ key, items: chunk }) =>
    opStep(
      ctx,
      {
        id: stepId(ctx, 'materializePoolGroupLanes', selector, key),
        name,
        operation: 'materializePoolGroupLanes',
        dependsOn: dependsOn(chunk),
        summary: `create the driven lanes of ${chunk.length} member(s) toward ${selector}`,
        writeSet: chunk.flatMap((m) => [keys.lane(m, selector), keys.member(m)]),
        guardReads: [keys.chain(ctx.ref.group, selector)],
        signer: { kind: 'anyone', on: ctx.ref.group.toBase58() },
        progress: chunk.length,
      },
      POOL_GROUP_DRIVEN_LANE_OPERATIONS.materializePoolGroupLanes,
      { ...opBase(ctx), remoteChainSelector: selector, tokenAddresses: chunk },
      { crank: true },
    ),
  )
}

/** The assignment input of a lane: `policyId` for `carried`, the current source for the rest. @internal */
export function assignedSources(
  current: Record<LaneRecordType, PoolGroupClassSource> | null,
  policyId: number,
  carried: readonly LaneRecordType[],
): PoolGroupTypeSource {
  const out = {} as PoolGroupTypeSource
  for (const type of POOL_GROUP_POLICY_TYPES) {
    if (carried.includes(type)) out[type] = { kind: 'policy', policyId }
    else {
      const c = current?.[type]
      out[type] =
        c?.kind === 'policy'
          ? { kind: 'policy', policyId: c.policyId }
          : { kind: c?.kind ?? 'default' }
    }
  }
  return out
}

/** Whether a lane already takes every carried type from the policy. @internal */
export function assignmentHolds(
  current: Record<LaneRecordType, PoolGroupClassSource> | null,
  policyId: number,
  carried: readonly LaneRecordType[],
): boolean {
  return carried.every((type) => {
    const c = current?.[type]
    return c?.kind === 'policy' && c.policyId === policyId
  })
}

/**
 * `assign_lane_policies` steps: lanes of one chain grouped by their resulting class sources and pool
 * owner (one assignment per instruction; the resulting source is the same before and after the
 * assignment), chunked with {@link stableChunks} over every lane (`done` ones left out of their
 * chunk), the id keyed by group and first lane (M1). The write set holds the lane, the group chain
 * record and every policy chain record it references (design addendum §3.5).
 * @internal
 */
export function assignSteps<Name extends string>(
  ctx: PlannerContext,
  name: Name,
  input: {
    selector: bigint
    policyId: number
    carried: readonly LaneRecordType[]
    lanes: {
      mint: string
      owner: string | undefined
      current: GetPoolGroupLaneResult['typeSource']
      /** Already assigned: kept in the chunking, left out of the step. */
      done?: boolean
    }[]
    dependsOn: (mints: string[]) => string[]
  },
): StepSpec<Name>[] {
  const groups = new Map<
    string,
    { source: PoolGroupTypeSource; owner?: string; mints: string[]; done: Set<string> }
  >()
  for (const l of input.lanes) {
    const source = assignedSources(l.current, input.policyId, input.carried)
    // no lane owner signs an assignment (2g): lanes group by their sources only
    const k = canonicalJson(source)
    const g = groups.get(k) ?? {
      source,
      ...(l.owner && { owner: l.owner }),
      mints: [],
      done: new Set<string>(),
    }
    g.mints.push(l.mint)
    if (l.done) g.done.add(l.mint)
    groups.set(k, g)
  }
  const specs: StepSpec<Name>[] = []
  for (const g of groups.values())
    for (const { key, items: chunk } of stableChunks(
      g.mints,
      LANES_PER_STEP,
      (m) => !g.done.has(m),
      (m) => m,
    ).chunks) {
      const policies = new Set<number>(
        Object.values(g.source).flatMap((s) => (s.kind === 'policy' ? [s.policyId] : [])),
      )
      specs.push(
        opStep(
          ctx,
          {
            id: stepId(ctx, 'assignPoolGroupLanePolicies', input.selector, key),
            name,
            operation: 'assignPoolGroupLanePolicies',
            dependsOn: input.dependsOn(chunk),
            summary: `assign ${chunk.length} lane(s) toward ${input.selector} to policy ${input.policyId} for ${input.carried.join(', ')}`,
            writeSet: [
              ...chunk.map((m) => keys.lane(m, input.selector)),
              keys.chain(ctx.ref.group, input.selector),
              ...[...policies].map((p) => keys.policyChain(ctx.ref.group, p, input.selector)),
            ],
            guardReads: [keys.group(ctx.ref.group)],
            // token_gate: CONFIG, TOKEN_MANAGER or the role of every type it moves
            signer: groupSigner(ctx, {
              kind: 'token',
              needed: { all: typeRolesMask(input.carried) },
            }),
            progress: chunk.length,
          },
          POOL_GROUP_POLICY_OPERATIONS.assignPoolGroupLanePolicies,
          {
            ...opBase(ctx),
            remoteChainSelector: input.selector,
            tokenAddresses: chunk,
            typeSource: g.source,
          },
        ),
      )
    }
  return specs
}

/** The SECURITY warning of an assignment to a policy carrying it (no notice, assign.rs:7). @internal */
export function securityCopiedFindings(
  lanes: readonly PoolGroupLaneKey[],
  policyId: number,
): MultiTokenPoolLaneFinding[] {
  return lanes.map((l) => ({
    check: 'CCVS_NOT_SYNCED' as const,
    severity: 'warning' as const,
    tokenAddress: l.tokenAddress,
    remoteChainSelector: l.remoteChainSelector,
    reason: `policy ${policyId} carries SECURITY: assigning the lane copies its CCVs at once, with no notice (use rollOutPoolGroupCCVs for a delayed change)`,
  }))
}

/**
 * The `checkLanes` step: virtual; once every step before it landed, `checkMultiTokenPoolLane` runs on
 * each lane (`expectOpen: []` while paused: pauses are the unpause's job); any error blocks.
 * @internal
 */
export function checkStep<Name extends string>(
  ctx: PlannerContext,
  name: Name,
  lanes: readonly PoolGroupLaneKey[],
  dependsOn: string[],
  options: LaneCheckInputs,
): StepSpec<Name> {
  return specOf(
    ctx,
    {
      id: stepId(ctx, 'checkLanes'),
      name,
      operation: 'checkMultiTokenPoolLane',
      dependsOn,
      summary: `check ${lanes.length} lane(s) before they go live`,
      inputs: { lanes: lanes.map((l) => [l.tokenAddress, l.remoteChainSelector]) },
      writeSet: [],
      guardReads: lanes.map((l) => keys.lane(l.tokenAddress, l.remoteChainSelector)),
      signer: { kind: 'anyone' },
      progress: lanes.length,
    },
    {
      evaluate: async (): Promise<MultiTokenPoolPlanBlock | null> => {
        const failed: MultiTokenPoolLaneFinding[] = []
        const check = new CheckMultiTokenPoolLane()
        for (const l of lanes) {
          const r = await check.query(ctx.chain, {
            poolAddress: ctx.ref.program.toBase58(),
            ...l,
            ...laneCheckOptions(options),
            // paused lanes are the unpause's to open: only configuration errors count here
            expectOpen: [],
          })
          failed.push(...r.findings.filter((f) => f.severity === 'error'))
        }
        if (!failed.length) return null
        return {
          reason: `the lane check refuses ${failed.length} finding(s): ${failed
            .map((f) => `${f.check} on ${f.tokenAddress} → ${f.remoteChainSelector}: ${f.reason}`)
            .join('; ')}`,
        }
      },
    },
  )
}

/**
 * A step whose ops land in **one** transaction (S9 revision 2, M1: a bound member's unlink, chain
 * drop and lane close; never split, so no lane is left sending while the others stopped). Each op
 * builds on current state with all its guards (`generate` with the step's signer as `authority`);
 * their instructions (compute budget left out) are packed as one item under the run's budget, so a
 * write that does not fit is refused with the packer's reason (pass a lookup table), never split.
 * The signed path builds the same and sends it with the wallet.
 * @internal
 */
export function oneTransactionStep<Name extends string>(
  ctx: PlannerContext,
  fields: Omit<PlannedStepFields<Name>, 'inputs' | 'signer'> & { signer: MultiTokenPoolStepSigner },
  parts: readonly {
    op: PoolGroupOpLike<{ authority?: string }>
    params: Record<string, unknown>
    /** This part's signer when it is not the step's (a second signer of the transaction). */
    signer?: MultiTokenPoolStepSigner
  }[],
): StepSpec<Name> {
  const authority = resolvedAddress(ctx, fields.signer)
  const authorityOf = (p: (typeof parts)[number]) =>
    p.signer ? resolvedAddress(ctx, p.signer) : authority
  const build = async (payer: string) => {
    const built = []
    for (const p of parts)
      built.push(
        // the run's budget as it is now: a lookup table the run created since planning counts
        await p.op.generate(ctx.chain, {
          ...p.params,
          ...(ctx.budget && { budget: ctx.budget }),
          authority: authorityOf(p),
          payer,
        } as never),
      )
    const instructions = built.flatMap((r) =>
      r.transactions.flatMap((t) =>
        t.instructions.filter((ix) => !ix.programId.equals(ComputeBudgetProgram.programId)),
      ),
    )
    const signerRoles = Object.fromEntries(
      built.flatMap((r) =>
        r.transactions.flatMap((t) =>
          t.requiredSigners
            .filter((s) => s.role !== 'payer' && s.address !== payer)
            .map((s) => [s.address, s.role] as const),
        ),
      ),
    )
    const tokenAddresses = [
      ...new Set(built.flatMap((r) => r.transactions.flatMap((t) => t.tokenAddresses))),
    ]
    const packed = await packPoolGroupTransactions({
      operation: ctx.operation,
      chain: ctx.chain,
      payer: new PublicKey(payer),
      items: [{ tokenAddresses, instructions, signerRoles }],
      ...(ctx.budget && { budget: ctx.budget }),
    })
    return {
      transactions: packed.transactions,
      findings: built.flatMap((r) => r.findings),
      affectedLanes: built.flatMap((r) => r.affectedLanes),
      goingLive: built.flatMap((r) => r.goingLive),
    } satisfies PoolGroupUnsignedResult
  }
  return specOf(
    ctx,
    {
      ...fields,
      inputs: Object.fromEntries(
        parts.map((p, i) => [`${i}`, inputsOf({ ...p.params, authority: authorityOf(p) })]),
      ),
    },
    {
      run: {
        generate: async (payer) => {
          const r = await build(payer)
          return { transactions: r.transactions, findings: r.findings }
        },
        execute: async (wallet) => {
          const r = await executePoolGroupTransactions({
            operation: ctx.operation,
            chain: ctx.chain,
            wallet,
            build: () => build(wallet.publicKey.toBase58()),
          })
          return { hashes: r.transactions.map((t) => t.hash), findings: r.findings }
        },
      },
    },
  )
}

/**
 * An existing lookup table of `authority` that holds every address (minor 2: no duplicate
 * table when a later call does not pass the one created), found with `getProgramAccounts` on the
 * lookup table program by authority; `undefined` when none, or when the RPC refuses the scan.
 */
export async function findLookupTable(
  ctx: PlannerContext,
  authority: string,
  addresses: readonly PublicKey[],
): Promise<string | undefined> {
  let found
  try {
    found = await ctx.chain.connection.getProgramAccounts(AddressLookupTableProgram.programId, {
      filters: [{ memcmp: { offset: 22, bytes: authority } }],
    })
  } catch {
    return undefined
  }
  for (const { pubkey, account } of found)
    if (holdsAll(pubkey, account.data, addresses)) return pubkey.toBase58()
  return undefined
}

/** Whether lookup table data is an active table holding every address (`false`: not readable). */
function holdsAll(key: PublicKey, data: Buffer, addresses: readonly PublicKey[]): boolean {
  try {
    const table = new AddressLookupTableAccount({
      key,
      state: AddressLookupTableAccount.deserialize(data),
    })
    if (!table.isActive()) return false
    const held = new Set(table.state.addresses.map((a) => a.toBase58()))
    return addresses.every((a) => held.has(a.toBase58()))
  } catch {
    // not a lookup table this check can read
    return false
  }
}

/**
 * Whether the lookup table at `table` (one the caller passed in `budget.lookupTableAddresses`)
 * holds every address (S9d minor 3: a table that exists is not enough). @internal
 */
export async function tableHolds(
  ctx: PlannerContext,
  table: string,
  addresses: readonly PublicKey[],
): Promise<boolean> {
  const key = new PublicKey(table)
  const info = await getAccountInfoFresh(ctx.chain.connection, key).catch(() => null)
  return !!info && holdsAll(key, info.data, addresses)
}

/**
 * A lookup table a planner creates (the migration's record table, §2.6 item 4; the removal's leave
 * table under Squads, S9d), created and filled by `lookupTablePayer` (its authority), slot-bound:
 * it is never a Squads vault step. The signed run adds it to the run's budget; an unsigned caller
 * passes `created[createdKey]` in `solana.budget.lookupTableAddresses` on the next calls.
 * @internal
 */
export function lookupTableStep<Name extends string>(
  ctx: PlannerContext,
  runCtx: PlannerContext,
  opts: {
    id: string
    name: Name
    summary: string
    addresses: readonly PublicKey[]
    createdKey: string
    dependsOn?: string[]
  },
): StepSpec<Name> {
  const { id, addresses } = opts
  const create = new CreateLookupTable()
  const append = new AppendToLookupTable()
  const additionalAddresses = addresses.map((a) => a.toBase58())
  const useTable = (table: string) => {
    runCtx.budget = {
      ...runCtx.budget,
      lookupTableAddresses: [...(runCtx.budget?.lookupTableAddresses ?? []), table],
    }
  }
  return specOf(
    ctx,
    {
      id,
      name: opts.name,
      operation: 'createLookupTable',
      ...(opts.dependsOn && { dependsOn: opts.dependsOn }),
      summary: opts.summary,
      inputs: { addresses: additionalAddresses },
      writeSet: [],
      guardReads: [],
      signer: { kind: 'anyone', ...(ctx.lookupTablePayer && { address: ctx.lookupTablePayer }) },
    },
    {
      run: {
        generate: async (payer) => {
          const p = ctx.lookupTablePayer ?? payer
          const made = await create.generate(ctx.chain, {
            mode: 'createEmpty',
            payer: p,
            authority: p,
          })
          // the table does not exist before its creation lands, so the extends are built from the
          // address the creation derives, without reading it (appendToLookupTable reads it)
          const table = new PublicKey(made.lookupTableAddress)
          const extendTxs: PoolGroupUnsignedTx[] = []
          for (let i = 0; i < addresses.length; i += EXTEND_CHUNK_SIZE)
            extendTxs.push(
              toPlannerTx(
                {
                  family: ChainFamily.Solana,
                  instructions: [
                    AddressLookupTableProgram.extendLookupTable({
                      payer: new PublicKey(p),
                      authority: new PublicKey(p),
                      lookupTable: table,
                      addresses: addresses.slice(i, i + EXTEND_CHUNK_SIZE),
                    }),
                  ],
                },
                p,
                [],
                'lookup-table-authority',
              ),
            )
          return {
            transactions: [toPlannerTx(made, p, [], 'lookup-table-authority'), ...extendTxs],
            findings: [],
            created: { [opts.createdKey]: made.lookupTableAddress },
          }
        },
        execute: async (wallet) => {
          const made = await create.execute(ctx.chain, { mode: 'createEmpty', wallet })
          const filled = await append.execute(ctx.chain, {
            lookupTableAddress: made.lookupTableAddress,
            additionalAddresses,
            wallet,
          })
          useTable(made.lookupTableAddress)
          return {
            hashes: [...made.hashes, ...filled.hashes],
            findings: [],
            created: { [opts.createdKey]: made.lookupTableAddress },
          }
        },
      },
    },
  )
}
