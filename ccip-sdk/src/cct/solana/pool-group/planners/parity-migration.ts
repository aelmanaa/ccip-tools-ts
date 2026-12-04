/**
 * `migratePoolGroupToParity` (S8 §2.7.2): the 2h migration of pool groups after the program
 * upgrade, and with `cutover` the one-way parity cutover, as a plan of the S8d ops. Revision 2:
 *
 * - **advisory ordering (M4).** Every permissionless step can be run by anyone in any order; each
 *   expansion re-reads the state (the pre-flight of `getPoolGroupParityStatus`), so a step someone
 *   else ran is skipped. On a 2g program the plan is the pre-flight and `awaitProgramUpgrade`; its
 *   lists carry the fixes to make before the upgrade, with SDK ≤ mttp/s7.
 * - **binding placement (M2, M1).** A RATE_LIMIT target whose drawing lanes share one decimals value
 *   binds right after the records (`bindUniformTargets`, it unfreezes onboarding); a mixed one after
 *   the lanes (`bindMixedTargets`, fix-first needs revision-1 lanes). The binding never overlaps
 *   `migratePoolGroupLanes` (`require_trust_not_binding_target`).
 * - **G5 skip (M3).** A lane that fails closed once converted stays at revision 0 unless
 *   `acknowledge.failClosedLanes` lists it; it then blocks the cutover.
 *
 * @packageDocumentation
 */

import {
  AddressLookupTableAccount,
  AddressLookupTableProgram,
  PublicKey,
  TransactionInstruction,
} from '@solana/web3.js'

import { ChainFamily } from '../../../../networks.ts'
import { CCTParamsInvalidError } from '../../../errors.ts'
import type {
  MultiTokenPoolLaneFinding,
  MultiTokenPoolPlanBlock,
} from '../../../multi-token-pool.ts'
import {
  AppendToLookupTable,
  EXTEND_CHUNK_SIZE,
} from '../../token-admin-registry/operations/append-to-lookup-table.ts'
import { CreateLookupTable } from '../../token-admin-registry/operations/create-lookup-table.ts'
import { parsePublicKey, validateInteger } from '../../validate.ts'
import { poolGroupPdas, poolGroupRecordTableAddresses } from '../accounts.ts'
import { PROVE_LANES_PER_TRANSACTION } from '../operations/binding.ts'
import { parsePoolGroupProgram } from '../operations/common.ts'
import { POOL_GROUP_LIFECYCLE_OPERATIONS } from '../operations/lifecycle.ts'
import { POOL_GROUP_MIGRATION_OPERATIONS } from '../operations/migration.ts'
import { POOL_GROUP_POLICY_OPERATIONS } from '../operations/policies.ts'
import { laneId, parseLaneKeys } from '../operations/write-common.ts'
import { oneTransactionChecks } from '../packer.ts'
import { roleBit } from '../roles.ts'
import type { PoolGroupLaneKey } from '../types.ts'
import type { PoolGroupUnsignedTx } from '../write-types.ts'
import { type ParsedBinding, expandBinding, laneSetHash } from './bind-decimals.ts'
import {
  type Expansion,
  type PlannerContext,
  type StepSpec,
  keys,
  specOf,
  stepId,
  toPlannerTx,
} from './context.ts'
import { groupSigner, opBase, opStep } from './flow-common.ts'
import { readParityStatus } from './parity-status.ts'
import type {
  GenerateMigratePoolGroupToParityParams,
  PoolGroupParityMigrationStepName,
  PoolGroupParityStatus,
} from './types.ts'

const NAME = 'migratePoolGroupToParity'

/**
 * Lanes per FTF repair step (`init_lane_ftf_buckets`, two accounts per lane), one transaction each:
 * a step's id seals exactly the lanes its transaction gives an override (review S8f MA1).
 * @internal
 */
export const FTF_REPAIR_LANES_PER_TRANSACTION = 10
type Name = PoolGroupParityMigrationStepName
type Target = 'group' | { policyId: number }

/** Parsed params. @internal */
export type ParsedParity = {
  groups?: PublicKey[]
  cutover: boolean
  clearLegacyPools: boolean
  skipBucketReset: boolean
  ftfRepairLanesPerTransaction: number
  strandedLimits: 'raw' | 'scaled'
  confirmLooserStrandedLimits: boolean
  bindingDecimals: Map<string, { group?: number; policies: Map<number, number> }>
  failClosedLanes: PoolGroupLaneKey[]
  cutoverAcks: Map<
    string,
    {
      revisionZeroLanes: PoolGroupLaneKey[]
      unboundTargets: Target[]
      stoppedLanes?: PoolGroupLaneKey[]
    }
  >
  newProgramSize?: number
}

/**
 * Parses the migration params.
 * @throws {@link CCTParamsInvalidError} if one is invalid (before any RPC)
 * @internal
 */
export function parseParity(params: GenerateMigratePoolGroupToParityParams): {
  program: PublicKey
  parsed: ParsedParity
} {
  const program = parsePoolGroupProgram(NAME, params)
  const groups = params.poolGroupAddresses?.map((g, i) =>
    parsePublicKey(NAME, `poolGroupAddresses[${i}]`, g),
  )
  if (groups && !groups.length)
    throw new CCTParamsInvalidError(NAME, 'poolGroupAddresses', 'must name at least one group')
  const cutover = params.cutover === true
  if (cutover && Reflect.get(params, 'confirmIrreversible') !== true)
    throw new CCTParamsInvalidError(
      NAME,
      'confirmIrreversible',
      'must be true with cutover: the cutover is one-way (revision-0 lanes and unbound RATE_LIMIT records fail closed from then on)',
    )
  const bindingDecimals: ParsedParity['bindingDecimals'] = new Map()
  for (const [g, v] of Object.entries(params.bindingDecimals ?? {})) {
    const key = parsePublicKey(NAME, `bindingDecimals.${g}`, g).toBase58()
    if (v.group !== undefined) validateInteger(NAME, `bindingDecimals.${g}.group`, v.group, 0, 255)
    const policies = new Map<number, number>()
    for (const [id, d] of Object.entries(v.policies ?? {})) {
      validateInteger(NAME, `bindingDecimals.${g}.policies.${id}`, d, 0, 255)
      policies.set(Number(id), d)
    }
    bindingDecimals.set(key, { ...(v.group !== undefined && { group: v.group }), policies })
  }
  const cutoverAcks: ParsedParity['cutoverAcks'] = new Map()
  for (const [g, v] of Object.entries(params.acknowledge?.cutover ?? {})) {
    const key = parsePublicKey(NAME, `acknowledge.cutover.${g}`, g).toBase58()
    cutoverAcks.set(key, {
      revisionZeroLanes: parseLaneKeys(
        NAME,
        `acknowledge.cutover.${g}.revisionZeroLanes`,
        v.revisionZeroLanes,
      ),
      unboundTargets: (v.unboundTargets ?? []).map((t, i) => {
        if (t === 'group') return 'group'
        validateInteger(
          NAME,
          `acknowledge.cutover.${g}.unboundTargets[${i}]`,
          t.policyId,
          0,
          0xffff_ffff,
        )
        return { policyId: t.policyId }
      }),
      // S9c: the live lanes the cutover's membership rules (6, 7) stop, passed to the op as is
      stoppedLanes: parseLaneKeys(NAME, `acknowledge.cutover.${g}.stoppedLanes`, v.stoppedLanes),
    })
  }
  const ftfPer = params.ftfRepairLanesPerTransaction ?? FTF_REPAIR_LANES_PER_TRANSACTION
  validateInteger(NAME, 'ftfRepairLanesPerTransaction', ftfPer, 1, 32)
  if (params.newProgramSize !== undefined)
    validateInteger(NAME, 'newProgramSize', params.newProgramSize, 1, 100_000_000)
  return {
    program,
    parsed: {
      ...(groups && { groups }),
      cutover,
      clearLegacyPools: params.clearLegacyPools ?? cutover,
      skipBucketReset: params.skipBucketReset === true,
      ftfRepairLanesPerTransaction: ftfPer,
      strandedLimits: params.strandedLimits === 'scaled' ? 'scaled' : 'raw',
      confirmLooserStrandedLimits: params.confirmLooserStrandedLimits === true,
      bindingDecimals,
      failClosedLanes: parseLaneKeys(
        NAME,
        'acknowledge.failClosedLanes',
        params.acknowledge?.failClosedLanes,
      ),
      cutoverAcks,
      ...(params.newProgramSize !== undefined && { newProgramSize: params.newProgramSize }),
    },
  }
}

const targetName = (t: Target) => (t === 'group' ? 'group' : `policy:${t.policyId}`)
const policyIdOf = (t: Target) => (t === 'group' ? null : t.policyId)

/** The lanes of each FTF repair step id this run planned, by run context (the reset refills them). */
const repairedByRun = new WeakMap<PlannerContext, Map<string, string[]>>()

/** A pass-through virtual step (info). */
const pass = () => Promise.resolve(null)

/**
 * Expands the migration plan of every group from current state.
 * @internal
 */
export async function expandParity(
  ctx: PlannerContext,
  parsed: ParsedParity,
): Promise<Expansion<Name>> {
  const status = await readParityStatus(NAME, ctx.chain, ctx.ref.program, {
    ...(parsed.groups && { groups: parsed.groups }),
    ...(parsed.newProgramSize !== undefined && { newProgramSize: parsed.newProgramSize }),
    pendingInboundFtf: !(await isParity(ctx)),
  })
  const findings = statusFindings(status)
  const specs: StepSpec<Name>[] = []
  const blocks: MultiTokenPoolPlanBlock[] = []
  const programCtx = { ...ctx, ref: { ...ctx.ref, group: ctx.ref.program } }
  specs.push(
    virtual(programCtx, 'preflight', 'the 2h pre-flight (getPoolGroupParityStatus)', pass),
    virtual(
      programCtx,
      'listPendingInboundFtf',
      `faster-than-finality messages toward this chain not executed (best effort): ${status.pendingInboundFtf?.messages.length ?? 0}`,
      pass,
    ),
  )
  if (!status.parity2h) {
    specs.push(
      virtual(programCtx, 'awaitProgramUpgrade', 'the 2h program upgrade (outside the SDK)', () =>
        Promise.resolve({
          reason: `programUpgrade: the pool program is 2g (no parity2h): the upgrade authority extends it${status.extend?.extendBytes !== undefined ? ` by at least ${status.extend.extendBytes} bytes` : ''} and deploys the 2h binary; then steps 6-8 run in the same session. ${status.blockers.length ? `Fix before the upgrade, with SDK ≤ mttp/s7: ${status.blockers.join('; ')}` : 'The pre-flight finds no blocker.'}`,
        }),
      ),
    )
    return { specs, findings, observedAt: status.observedAt }
  }
  for (const g of status.groups) {
    const gctx: PlannerContext = {
      ...ctx,
      ref: { ...ctx.ref, group: new PublicKey(g.poolGroupAddress) },
    }
    const out = await expandGroup(gctx, ctx, parsed, status, g)
    specs.push(...out.specs)
    findings.push(...out.findings)
    if (out.block) blocks.push(out.block)
  }
  return {
    specs,
    ...(blocks.length && {
      blockedBy: {
        reason: blocks.map((b) => b.reason).join(' | '),
        steps: blocks.flatMap((b) => b.steps ?? []),
      },
    }),
    findings,
    observedAt: status.observedAt,
    ...(status.groups.length === 1 && { poolGroupAddress: status.groups[0]!.poolGroupAddress }),
  }
}

/** Whether the program is 2h (cheap: the probe cache). */
async function isParity(ctx: PlannerContext): Promise<boolean> {
  const { getPoolGroupProgramFeatures } = await import('../program.ts')
  return (await getPoolGroupProgramFeatures(ctx.chain, ctx.ref.program)).includes('parity2h')
}

/** A virtual step: a read, or a wait, never a transaction. */
function virtual(
  ctx: PlannerContext,
  name: Name,
  summary: string,
  evaluate: () => Promise<MultiTokenPoolPlanBlock | null>,
  dependsOn: string[] = [],
  id = stepId(ctx, name),
): StepSpec<Name> {
  return specOf(
    ctx,
    {
      id,
      name,
      operation: name,
      dependsOn,
      summary,
      inputs: {},
      writeSet: [],
      guardReads: [keys.group(ctx.ref.group)],
      signer: { kind: 'anyone' },
    },
    { evaluate },
  )
}

/** The status lists as plan findings (warnings), with their fixes. */
function statusFindings(status: PoolGroupParityStatus): MultiTokenPoolLaneFinding[] {
  const lane = (
    check: MultiTokenPoolLaneFinding['check'],
    recordType: MultiTokenPoolLaneFinding['recordType'],
    xs: readonly {
      tokenAddress: string
      remoteChainSelector: bigint
      reason: string
      fix: string
    }[],
  ): MultiTokenPoolLaneFinding[] =>
    xs.map((x) => ({
      check,
      severity: 'warning',
      tokenAddress: x.tokenAddress,
      remoteChainSelector: x.remoteChainSelector,
      ...(recordType && { recordType }),
      reason: `${x.reason}: ${x.fix}`,
    }))
  return [
    ...lane('REMOTE_POOL_RECORD_EMPTY', 'remotePool', status.emptyRemotePoolRecords),
    ...lane('DEST_BYTES_OVERHEAD_TOO_LOW', 'destOverhead', status.overheadDrift),
    ...lane('LANE_UNREADABLE', 'remotePool', status.ownPoolsOverflow),
    ...lane('FEE_NOT_ENABLED', 'fee', status.failClosedAfterMigration),
    ...status.unreadableLanes.map((x) => ({
      check: 'LANE_UNREADABLE' as const,
      severity: 'warning' as const,
      tokenAddress: x.tokenAddress,
      remoteChainSelector: x.remoteChainSelector,
      reason: x.reason,
    })),
  ]
}

/** Lanes of one group and chain. */
const onChain = <T extends { poolGroupAddress: string; remoteChainSelector: bigint }>(
  xs: readonly T[],
  g: string,
  selector?: bigint,
) =>
  xs.filter(
    (x) =>
      x.poolGroupAddress === g && (selector === undefined || x.remoteChainSelector === selector),
  )

/**
 * The seal of an FTF repair's lane set in its step id (review S8e M2): the set's hash, then the set
 * as a hex bitmap over `drawing` (the chain's lanes drawing RATE_LIMIT from a record, sorted), or
 * `-` when a lane is not among them. @internal
 */
export function sealRepair(
  mints: readonly string[],
  drawing: readonly string[],
  selector: bigint,
): string {
  const hash = laneSetHash(
    mints.map((tokenAddress) => ({ tokenAddress, remoteChainSelector: selector })),
  )
  let bits = 0n
  for (const m of mints) {
    const i = drawing.indexOf(m)
    if (i < 0) return `${hash}/-`
    bits |= 1n << BigInt(i)
  }
  return `${hash}/${bits.toString(16)}`
}

/** The lane set a {@link sealRepair} seal names, when it decodes and its hash matches. @internal */
export function unsealRepair(
  seal: string,
  drawing: readonly string[],
  selector: bigint,
): string[] | undefined {
  const [hash, map] = seal.split('/')
  if (!hash || !map || !/^[0-9a-f]+$/.test(map)) return undefined
  const bits = BigInt(`0x${map}`)
  const mints = drawing.filter((_, i) => (bits >> BigInt(i)) & 1n)
  if (bits >> BigInt(drawing.length)) return undefined
  const again = laneSetHash(
    mints.map((tokenAddress) => ({ tokenAddress, remoteChainSelector: selector })),
  )
  return again === hash ? mints : undefined
}

/** One group's steps, from its status. @internal */
export async function expandGroup(
  ctx: PlannerContext,
  runCtx: PlannerContext,
  parsed: ParsedParity,
  status: PoolGroupParityStatus,
  g: PoolGroupParityStatus['groups'][number],
): Promise<{
  specs: StepSpec<Name>[]
  findings: MultiTokenPoolLaneFinding[]
  block?: MultiTokenPoolPlanBlock
}> {
  const G = g.poolGroupAddress
  const group = ctx.ref.group
  const specs: StepSpec<Name>[] = []
  const findings: MultiTokenPoolLaneFinding[] = []
  const anyone = { kind: 'anyone' as const, on: G }
  const records = status.records.filter((r) => r.poolGroupAddress === G)
  const policies = status.policies.filter((p) => p.poolGroupAddress === G)
  const selectors = [
    ...new Set(records.filter((r) => r.policyId === null).map((r) => r.remoteChainSelector)),
  ]

  // ── the record lookup table (§2.6 item 4; review S8e minors 1-2) ──
  const tableId = await recordTable(ctx, runCtx, status, g, findings, specs)
  const after = tableId ? [tableId] : []

  // ── 4, 5: the group and its records (permissionless) ──
  const early: string[] = []
  if (g.version < 3) {
    const id = stepId(ctx, 'migratePoolGroup')
    early.push(id)
    specs.push(
      opStep(
        ctx,
        {
          id,
          name: 'migratePoolGroup',
          operation: 'migratePoolGroup',
          dependsOn: after,
          summary: `migrate the pool group from version ${g.version} to 3 (permissionless)`,
          writeSet: [keys.group(group)],
          guardReads: [],
          signer: anyone,
        },
        POOL_GROUP_LIFECYCLE_OPERATIONS.migratePoolGroup,
        { ...opBase(ctx) },
        { crank: true },
      ),
    )
  }
  const v1 =
    records.filter((r) => r.version < 2).length + policies.filter((p) => p.version < 2).length
  if (v1) {
    const id = stepId(ctx, 'migratePoolGroupRecords')
    const dependsOn = [...after, ...early]
    early.push(id)
    specs.push(
      opStep(
        ctx,
        {
          id,
          name: 'migratePoolGroupRecords',
          operation: 'migratePoolGroupRecords',
          dependsOn,
          summary: `migrate ${v1} version-1 chain record(s) and policies to version 2 (permissionless)`,
          writeSet: [keys.group(group), ...selectors.map((s) => keys.chain(group, s))],
          guardReads: [],
          signer: anyone,
          progress: v1,
        },
        POOL_GROUP_MIGRATION_OPERATIONS.migratePoolGroupRecords,
        { ...opBase(ctx), policyIds: 'all' as const, group: true },
        { crank: true },
      ),
    )
  }
  // the 2h writers below need a version-3 group and version-2 records: planned once those landed
  if (early.length) return { specs, findings }

  // ── 5b: the uniform targets (or the one with the open session), one session at a time ──
  const targets = status.decimalsPerTarget.filter((t) => t.poolGroupAddress === G)
  const unbound = targets.filter((t) => t.bound === null)
  const sessionTarget: Target | undefined = g.bindingSession
    ? g.bindingSession.targetPolicyId === null
      ? 'group'
      : { policyId: g.bindingSession.targetPolicyId }
    : undefined
  const rev0 = onChain(status.revisionZeroLanes, G)
  const g5 = onChain(status.failClosedAfterMigration, G).filter((l) =>
    status.revisionZeroLanes.some((r) => laneId(r) === laneId(l)),
  )
  const acked = new Set(parsed.failClosedLanes.map(laneId))
  const skippedG5 = g5.filter((l) => !acked.has(laneId(l)))
  const blockerIds = new Set(
    [
      ...onChain(status.emptyRemotePoolRecords, G),
      ...onChain(status.overheadDrift, G),
      ...onChain(status.ownPoolsOverflow, G),
      ...onChain(status.unreadableLanes, G),
    ].map(laneId),
  )
  const toMigrate = rev0.filter(
    (l) => !blockerIds.has(laneId(l)) && !skippedG5.some((x) => laneId(x) === laneId(l)),
  )
  for (const l of skippedG5)
    findings.push({
      check: 'FEE_NOT_ENABLED',
      severity: 'warning',
      tokenAddress: l.tokenAddress,
      remoteChainSelector: l.remoteChainSelector,
      recordType: 'fee',
      reason: `checkFailClosedLanes (M3): ${l.reason}; step 10 leaves it at revision 0 (it keeps its 2g behaviour and keeps working) and it blocks the cutover; fix its fee, or list it in acknowledge.failClosedLanes to migrate it anyway (it then fails closed)`,
    })
  const uniform = unbound.filter((t) => t.uniform && t.lanes.length > 0)
  const mixed = unbound.filter((t) => !t.uniform)
  const bindFirst =
    sessionTarget !== undefined
      ? unbound.find((t) => targetName(t.target) === targetName(sessionTarget))
      : uniform[0]
  const migrating = toMigrate.length > 0
  let bindIds: string[] = []
  let block: MultiTokenPoolPlanBlock | undefined
  const bindStep = async (
    t: (typeof targets)[number],
    name: 'bindUniformTargets' | 'bindMixedTargets',
  ) => {
    // review S8e M3: a mixed target's decimals are the caller's choice, never a silent majority
    const decimals = t.uniform ? t.values[0] : bindingDecimalsOf(parsed, G, t.target)
    if (!t.uniform && decimals === undefined) {
      const counts = t.values.map(
        (v) => `${v} (${t.lanes.filter((l) => l.decimals === v).length} lane(s))`,
      )
      block = {
        reason: `bindingDecimals: the lanes drawing RATE_LIMIT from ${targetName(t.target)} of ${G} have mixed decimals, ${counts.join(', ')}: pass bindingDecimals for it (${t.target === 'group' ? `bindingDecimals['${G}'].group` : `bindingDecimals['${G}'].policies[${t.target.policyId}]`}); the lanes with other decimals then move to inline RATE_LIMIT`,
      }
      return
    }
    const sub: ParsedBinding = {
      policyId: policyIdOf(t.target),
      ...(decimals !== undefined && { decimals }),
      cancelOpenSession: false,
      lanesPerTransaction: PROVE_LANES_PER_TRANSACTION,
      strandedLimits: parsed.strandedLimits,
      confirmLooserStrandedLimits: parsed.confirmLooserStrandedLimits,
    }
    const e = await expandBinding(ctx, sub)
    // the binding's Finish passes every chain record: after the record table (minor 2)
    for (const x of e.specs) x.step.dependsOn = [...new Set([...x.step.dependsOn, ...after])]
    findings.push(...e.findings)
    if (e.blockedBy)
      block = { ...e.blockedBy, reason: `${name} (${targetName(t.target)}): ${e.blockedBy.reason}` }
    for (const s of e.specs) specs.push({ ...s, step: { ...s.step, name } })
    bindIds = e.specs.map((s) => s.step.id)
  }
  if (bindFirst && (bindFirst.uniform || sessionTarget !== undefined))
    await bindStep(bindFirst, 'bindUniformTargets')
  for (const t of unbound.filter((x) => x.lanes.length === 0))
    findings.push({
      check: 'DECIMALS_UNBOUND',
      severity: 'warning',
      tokenAddress: '',
      remoteChainSelector: 0n,
      recordType: 'rateLimit',
      reason: `the RATE_LIMIT target ${targetName(t.target)} of ${G} is unbound and no lane draws from it: it passes the cutover, but any later link drawing from it fails (RateLimitDecimalsUnbound): bind it with bindPoolGroupRateLimitDecimals (decimals given)`,
    })

  // ── 6, 7: the G1 repair and the refill, per chain ──
  // review S8e M2, S8f MA1: every repair step covers one transaction's lanes and seals them in its
  // id (a hash, and the set as a bitmap over the chain's lanes drawing RATE_LIMIT from a record);
  // the reset's id names the hashes of every seal it refills, so a landed reset never hides a later
  // repair. A resume refills the union of the landed seals no landed reset names; lanes with a
  // governed, empty FTF override that no planned reset covers are reported, never refilled silently
  const ftfIds: string[] = []
  const repaired = repairedByRun.get(runCtx) ?? new Map<string, string[]>()
  repairedByRun.set(runCtx, repaired)
  const refillChains = [
    ...new Set([...selectors, ...onChain(status.ftfRefill, G).map((l) => l.remoteChainSelector)]),
  ]
  for (const selector of refillChains) {
    const repair = selectors.includes(selector) ? onChain(status.ftfRepair, G, selector) : []
    const ftfPrefix = stepId(ctx, 'initPoolGroupLaneFtfBuckets', selector)
    const resetPrefix = stepId(ctx, 'resetPoolGroupLaneBuckets', selector)
    const drawing = [
      ...new Set(
        status.decimalsPerTarget
          .filter((t) => t.poolGroupAddress === G)
          .flatMap((t) =>
            t.lanes.filter((l) => l.remoteChainSelector === selector).map((l) => l.tokenAddress),
          ),
      ),
    ].sort((x, y) => x.localeCompare(y))
    // the repair, one step per transaction
    const planned: { id: string; hash: string; lanes: string[] }[] = []
    for (let i = 0; i < repair.length; i += parsed.ftfRepairLanesPerTransaction) {
      const chunk = repair.slice(i, i + parsed.ftfRepairLanesPerTransaction)
      const lanes = chunk.map((l) => l.tokenAddress)
      const seal = sealRepair(lanes, drawing, selector)
      const id = `${ftfPrefix}/${seal}`
      planned.push({ id, hash: seal.split('/')[0]!, lanes })
      repaired.set(id, lanes)
      ftfIds.push(id)
      const takeovers = chunk.filter((l) => l.action === 'takeOver')
      specs.push(
        opStep(
          ctx,
          {
            id,
            name: 'initPoolGroupLaneFtfBuckets',
            operation: 'initPoolGroupLaneFtfBuckets',
            summary: `give ${chunk.length} lane(s) toward ${selector} their group-governed FTF override (G1)${takeovers.length ? `; ${takeovers.length} standard override(s) are taken over and emptied (${takeovers.map((l) => l.tokenAddress).join(', ')})` : ''}`,
            writeSet: chunk.map((l) => keys.lane(l.tokenAddress, selector)),
            guardReads: [],
            signer: anyone,
            progress: chunk.length,
          },
          POOL_GROUP_MIGRATION_OPERATIONS.initPoolGroupLaneFtfBuckets,
          {
            ...opBase(ctx),
            remoteChainSelector: selector,
            tokenAddresses: lanes,
          },
          { crank: true },
        ),
      )
    }
    // the seals a landed reset named, and the landed seals it did not
    const resetHashes = new Set(
      [...ctx.landed]
        .filter((id) => id.startsWith(`${resetPrefix}/`))
        .flatMap((id) => id.slice(resetPrefix.length + 1).split('.')),
    )
    const pending: { hash: string; lanes: string[] }[] = []
    const lost: string[] = []
    for (const id of ctx.landed) {
      if (!id.startsWith(`${ftfPrefix}/`) || planned.some((p) => p.id === id)) continue
      const seal = id.slice(ftfPrefix.length + 1)
      const hash = seal.split('/')[0]!
      if (resetHashes.has(hash)) continue
      const lanes = repaired.get(id) ?? unsealRepair(seal, drawing, selector)
      if (lanes) pending.push({ hash, lanes })
      else lost.push(id)
    }
    if (lost.length)
      findings.push({
        check: 'FTF_BUCKET_MISSING',
        severity: 'warning',
        tokenAddress: '',
        remoteChainSelector: selector,
        recordType: 'rateLimit',
        reason: `resetPoolGroupLaneBuckets toward ${selector}: the lanes of ${lost.length} landed FTF repair step(s) cannot be recovered from their ids (the chain's lanes drawing RATE_LIMIT from a record changed since), so they are not refilled automatically: refill them with resetPoolGroupLaneBuckets (policyId 'bySource')`,
      })
    const covered = parsed.skipBucketReset ? [] : [...pending, ...planned]
    const lanes = [...new Set(covered.flatMap((c) => c.lanes))]
    if (parsed.skipBucketReset && repair.length)
      findings.push({
        check: 'FTF_BUCKET_MISSING',
        severity: 'warning',
        tokenAddress: '',
        remoteChainSelector: selector,
        recordType: 'rateLimit',
        reason: `skipBucketReset: the new FTF buckets toward ${selector} start empty, so faster-than-finality transfers wait for the refill rate`,
      })
    // MA1: governed overrides with empty FTF buckets that no planned reset refills (a repair whose
    // id was not passed back, a repair that landed in part, a 2g-governed override): never silent
    const missed = onChain(status.ftfRefill, G, selector)
      .map((l) => l.tokenAddress)
      .filter((m) => !lanes.includes(m))
    if (missed.length)
      findings.push({
        check: 'FTF_BUCKET_MISSING',
        severity: 'warning',
        tokenAddress: '',
        remoteChainSelector: selector,
        recordType: 'rateLimit',
        reason: `ftfRefill toward ${selector}: ${missed.length} lane(s) have a group-governed FTF override with empty buckets that this plan does not refill: ${missed.join(', ')}. Their faster-than-finality transfers wait for the refill rate. If this migration's FTF repair gave them the override, pass every landed repair step id back in landedStepIds (once all of its transactions landed); otherwise refill them explicitly with resetPoolGroupLaneBuckets (tokenAddresses these lanes, policyId 'bySource')`,
      })
    if (!lanes.length) continue
    const resetId = `${resetPrefix}/${[...new Set(covered.map((c) => c.hash))].sort().join('.')}`
    ftfIds.push(resetId)
    specs.push(
      opStep(
        ctx,
        {
          id: resetId,
          name: 'resetPoolGroupLaneBuckets',
          operation: 'resetPoolGroupLaneBuckets',
          dependsOn: planned.map((p) => p.id),
          summary: `refill the default and FTF buckets of ${lanes.length} lane(s) toward ${selector} to the capacities of each lane's RATE_LIMIT source (a loosening the migration chooses: refills of both buckets)`,
          writeSet: lanes.map((t) => keys.lane(t, selector)),
          guardReads: [],
          signer: groupSigner(ctx, { kind: 'policy', needed: { all: roleBit('RATE_LIMIT_ROLE') } }),
          progress: lanes.length,
        },
        POOL_GROUP_POLICY_OPERATIONS.resetPoolGroupLaneBuckets,
        {
          ...opBase(ctx),
          remoteChainSelector: selector,
          tokenAddresses: lanes,
          policyId: 'bySource' as const,
        },
      ),
    )
  }

  // ── 8, 9, 10: the G5 list, the dry run, the lanes (never while a binding session is open) ──
  const before10 = [...bindIds, ...ftfIds]
  const migrateIds: string[] = []
  if (migrating && !g.bindingSession && !bindIds.length) {
    const checkId = stepId(ctx, 'checkFailClosedLanes')
    specs.push(
      virtual(
        ctx,
        'checkFailClosedLanes',
        `${g5.length} lane(s) fail closed once converted (G5), ${skippedG5.length} left at revision 0`,
        pass,
        before10,
        checkId,
      ),
    )
    const dryId = stepId(ctx, 'dryRunMigrateLanes')
    const dry = before10.length ? null : await dryRun(ctx, toMigrate, parsed, g5)
    specs.push(
      virtual(
        ctx,
        'dryRunMigrateLanes',
        'simulate migrate_lanes for every lane to convert',
        () => Promise.resolve(dry?.block ?? null),
        [checkId],
        dryId,
      ),
    )
    if (dry) findings.push(...dry.findings)
    for (const selector of selectors) {
      const lanes = toMigrate.filter((l) => l.remoteChainSelector === selector)
      if (!lanes.length) continue
      const ack = g5.filter((l) => l.remoteChainSelector === selector && acked.has(laneId(l)))
      const id = stepId(ctx, 'migratePoolGroupLanes', selector)
      migrateIds.push(id)
      specs.push(
        opStep(
          ctx,
          {
            id,
            name: 'migratePoolGroupLanes',
            operation: 'migratePoolGroupLanes',
            dependsOn: [dryId],
            summary: `convert ${lanes.length} linked revision-0 lane(s) toward ${selector} to the 2h tail (permissionless)${ack.length ? `; ${ack.length} acknowledged to fail closed` : ''}`,
            writeSet: [
              keys.chain(group, selector),
              ...lanes.map((l) => keys.lane(l.tokenAddress, selector)),
            ],
            guardReads: [],
            signer: anyone,
            progress: lanes.length,
          },
          POOL_GROUP_MIGRATION_OPERATIONS.migratePoolGroupLanes,
          {
            ...opBase(ctx),
            remoteChainSelector: selector,
            tokenAddresses: lanes.map((l) => l.tokenAddress),
            ...(ack.length && {
              acknowledgeFailClosedLanes: ack.map(({ tokenAddress, remoteChainSelector }) => ({
                tokenAddress,
                remoteChainSelector,
              })),
            }),
          },
          { crank: true },
        ),
      )
    }
  }

  // ── 11: the mixed targets, after the lanes ──
  if (!migrating && !bindIds.length && !ftfIds.length && mixed[0])
    await bindStep(mixed[0], 'bindMixedTargets')
  if (specs.length || block) return { specs, findings, ...(block && { block }) }

  // ── 12, 13, 14: the post-check, the cutover, the legacy clear ──
  const ack = parsed.cutoverAcks.get(G) ?? { revisionZeroLanes: [], unboundTargets: [] }
  let cutId: string | undefined
  if (!g.parityCutover) {
    const problems = postCheckProblems(status, g, parsed)
    for (const l of onChain(status.ftfRepair, G))
      findings.push({
        check: 'FTF_BUCKET_MISSING',
        severity: 'warning',
        tokenAddress: l.tokenAddress,
        remoteChainSelector: l.remoteChainSelector,
        recordType: 'rateLimit',
        reason:
          'postCheck: the lane has no group-governed FTF override: after the migration its faster-than-finality transfers fail closed where the record FTF limit is enabled (full finality is unaffected)',
      })
    // review S8f MA1: the post-check lists the empty governed FTF buckets no reset refilled
    for (const l of onChain(status.ftfRefill, G))
      findings.push({
        check: 'FTF_BUCKET_MISSING',
        severity: 'warning',
        tokenAddress: l.tokenAddress,
        remoteChainSelector: l.remoteChainSelector,
        recordType: 'rateLimit',
        reason:
          "postCheck: the lane's group-governed FTF override has empty buckets: its faster-than-finality transfers wait for the refill rate; refill it with resetPoolGroupLaneBuckets (policyId 'bySource')",
      })
    const checkId = stepId(ctx, 'postCheck')
    specs.push(
      virtual(
        ctx,
        'postCheck',
        'every group v3, every record v2, no revision-0 lane, every drawn RATE_LIMIT target bound',
        () =>
          Promise.resolve(
            problems.length
              ? {
                  reason: `postCheck of ${G}: ${problems.join('; ')}. Pass the same acknowledge on every call of the plan`,
                }
              : null,
          ),
        [],
        checkId,
      ),
    )
    if (!parsed.cutover) {
      if (!problems.length)
        findings.push({
          check: 'LANE_NOT_MIGRATED',
          severity: 'warning',
          tokenAddress: '',
          remoteChainSelector: 0n,
          reason: `${G} is migrated: run the plan again with cutover: true and confirmIrreversible: true for the one-way cutover (setPoolGroupParityCutover)`,
        })
      return { specs, findings }
    }
    cutId = stepId(ctx, 'setPoolGroupParityCutover')
    specs.push(
      opStep(
        ctx,
        {
          id: cutId,
          name: 'setPoolGroupParityCutover',
          operation: 'setPoolGroupParityCutover',
          dependsOn: [checkId, ...after],
          summary: `the one-way parity cutover of ${G} (owner)`,
          writeSet: [keys.group(group), ...selectors.map((s) => keys.chain(group, s))],
          guardReads: [],
          signer: groupSigner(ctx, { kind: 'owner' }),
        },
        POOL_GROUP_MIGRATION_OPERATIONS.setPoolGroupParityCutover,
        {
          ...opBase(ctx),
          cutover: true as const,
          confirmIrreversible: true as const,
          ...((ack.revisionZeroLanes.length ||
            ack.unboundTargets.length ||
            ack.stoppedLanes?.length) && {
            acknowledge: {
              revisionZeroLanes: ack.revisionZeroLanes,
              unboundTargets: ack.unboundTargets,
              ...(ack.stoppedLanes?.length && { stoppedLanes: ack.stoppedLanes }),
            },
          }),
        },
      ),
    )
  }
  if (parsed.clearLegacyPools) {
    // review S8e M1: one clear per flagged record; a record a revision-0 lane still takes
    // CONNECTION from (R8), or whose chain has a lane that cannot be read, is skipped with a
    // finding, never a block: the other records and groups go on
    const revisionZero = new Set(
      status.revisionZeroLanes.filter((l) => l.poolGroupAddress === G).map(laneId),
    )
    for (const r of status.flaggedRecords.filter((x) => x.poolGroupAddress === G)) {
      const what = `${r.policyId === null ? "the group's chain record" : `policy ${r.policyId}'s record`} for ${r.remoteChainSelector}`
      const waiting = r.lanes.filter((l) => revisionZero.has(laneId(l)))
      const unread = status.unreadableLanes.filter(
        (l) => l.poolGroupAddress === G && l.remoteChainSelector === r.remoteChainSelector,
      )
      if (waiting.length || unread.length) {
        findings.push({
          check: 'LANE_NOT_MIGRATED',
          severity: 'warning',
          tokenAddress: (waiting[0] ?? unread[0])!.tokenAddress,
          remoteChainSelector: r.remoteChainSelector,
          reason: waiting.length
            ? `clearPoolGroupRecordLegacyPools skips ${what} of ${G}: revision-0 lane(s) ${waiting.map(laneId).join(', ')} still take CONNECTION from it, and would lose the legacy data its flagged pools send (R8): run migratePoolGroupLanes for them, then plan again`
            : `clearPoolGroupRecordLegacyPools skips ${what} of ${G}: lane(s) ${unread.map(laneId).join(', ')} on its chain cannot be read, so R8 cannot be checked`,
        })
        continue
      }
      specs.push(
        opStep(
          ctx,
          {
            id: stepId(
              ctx,
              'clearPoolGroupRecordLegacyPools',
              r.policyId ?? 'group',
              r.remoteChainSelector,
            ),
            name: 'clearPoolGroupRecordLegacyPools',
            operation: 'clearPoolGroupRecordLegacyPools',
            dependsOn: [...(cutId ? [cutId] : []), ...after],
            summary: `clear the legacy flags of the remote pools of ${what} (after the cutover)`,
            writeSet: [
              r.policyId === null
                ? keys.chain(group, r.remoteChainSelector)
                : keys.policyChain(group, r.policyId, r.remoteChainSelector),
            ],
            guardReads: [keys.group(group)],
            signer: groupSigner(ctx, {
              kind: 'policy',
              needed: { all: roleBit('REMOTE_POOL_ROLE') },
            }),
          },
          POOL_GROUP_MIGRATION_OPERATIONS.clearPoolGroupRecordLegacyPools,
          {
            ...opBase(ctx),
            remoteChainSelector: r.remoteChainSelector,
            ...(r.policyId !== null && { policyId: r.policyId }),
          },
        ),
      )
    }
  }
  if (g.parityCutover || cutId)
    specs.push(
      virtual(
        ctx,
        'reexecutePendingInboundFtf',
        'faster-than-finality messages that failed during the migration are re-executed manually (ccip-cli manual-exec)',
        pass,
      ),
    )
  return { specs, findings }
}

/** The decimals the caller gave for a mixed target. */
function bindingDecimalsOf(parsed: ParsedParity, g: string, t: Target): number | undefined {
  const given = parsed.bindingDecimals.get(g)
  return t === 'group' ? given?.group : given?.policies.get(t.policyId)
}

/**
 * Step 9: builds `migratePoolGroupLanes` per chain on current state (it simulates each batch); a
 * batch the program refuses is a block with its error, and the lanes the op leaves out are
 * findings (they stay at revision 0 and block the cutover).
 */
async function dryRun(
  ctx: PlannerContext,
  lanes: readonly { tokenAddress: string; remoteChainSelector: bigint }[],
  parsed: ParsedParity,
  g5: readonly { tokenAddress: string; remoteChainSelector: bigint }[],
): Promise<{ block: MultiTokenPoolPlanBlock | null; findings: MultiTokenPoolLaneFinding[] }> {
  const findings: MultiTokenPoolLaneFinding[] = []
  const failures: string[] = []
  const acked = new Set(parsed.failClosedLanes.map(laneId))
  for (const selector of [...new Set(lanes.map((l) => l.remoteChainSelector))]) {
    const chainLanes = lanes.filter((l) => l.remoteChainSelector === selector)
    const ack = g5.filter((l) => l.remoteChainSelector === selector && acked.has(laneId(l)))
    try {
      const r = await POOL_GROUP_MIGRATION_OPERATIONS.migratePoolGroupLanes.generate(ctx.chain, {
        ...opBase(ctx),
        remoteChainSelector: selector,
        tokenAddresses: chainLanes.map((l) => l.tokenAddress),
        ...(ack.length && {
          acknowledgeFailClosedLanes: ack.map(({ tokenAddress, remoteChainSelector }) => ({
            tokenAddress,
            remoteChainSelector,
          })),
        }),
        payer: ctx.crankPayer ?? ctx.payer,
      })
      findings.push(...r.findings.filter((f) => f.tokenAddress))
    } catch (err) {
      failures.push(`toward ${selector}: ${err instanceof Error ? err.message : String(err)}`)
    }
  }
  return {
    block: failures.length
      ? { reason: `dryRunMigrateLanes: migrate_lanes fails ${failures.join('; ')}` }
      : null,
    findings,
  }
}

/**
 * The post-check's blockers of one group, each with its own remedy (review S8e minor 4, S8f m2):
 * not migrated, revision-0 lanes and unbound drawn targets not acknowledged, unacknowledged
 * migrated G5 lanes, lane-total drift on the drawn unacknowledged unbound targets, unreadable lanes.
 * @internal
 */
export function postCheckProblems(
  status: PoolGroupParityStatus,
  g: PoolGroupParityStatus['groups'][number],
  parsed: ParsedParity,
): string[] {
  const G = g.poolGroupAddress
  const ack = parsed.cutoverAcks.get(G) ?? {
    revisionZeroLanes: [],
    unboundTargets: [],
  }
  const records = status.records.filter((r) => r.poolGroupAddress === G)
  const rev0 = onChain(status.revisionZeroLanes, G)
  const unbound = status.decimalsPerTarget.filter(
    (t) => t.poolGroupAddress === G && t.bound === null,
  )
  const left = rev0.map(laneId).filter((id) => !ack.revisionZeroLanes.some((l) => laneId(l) === id))
  const drawnUnbound = unbound
    .filter((t) => t.lanes.length > 0)
    .filter((t) => !ack.unboundTargets.some((x) => targetName(x) === targetName(t.target)))
  const drawingUnbound = drawnUnbound.map((t) => targetName(t.target))
  const notMigrated = [
    ...(g.version < 3 ? ['the group is not version 3'] : []),
    ...records
      .filter((r) => r.version < 2)
      .map((r) => `record ${r.policyId ?? 'group'}/${r.remoteChainSelector} is version 1`),
  ]
  // review S8e minor 4: the status blockers of this group count too, each with its own remedy
  // (S8f m2); drift only on targets lanes draw from and the caller did not acknowledge
  const ackedG5 = new Set(parsed.failClosedLanes.map(laneId))
  const g5Migrated = onChain(status.failClosedAfterMigration, G)
    .filter((l) => !rev0.some((r) => laneId(r) === laneId(l)) && !ackedG5.has(laneId(l)))
    .map(laneId)
  const drawnIds = new Set(drawnUnbound.map((t) => policyIdOf(t.target)))
  const drifted = onChain(status.laneTotalDrift, G).filter(
    (d) => d.found < d.stored && drawnIds.has(d.policyId),
  )
  const drift = drifted.map(
    (d) =>
      `${d.policyId ?? 'group'}/${d.remoteChainSelector} (${d.stored} stored, ${d.found} found)`,
  )
  const unreadable = onChain(status.unreadableLanes, G).map(laneId)
  const problems = [
    ...notMigrated.map(
      (x) => `${x} (run the plan again: migratePoolGroup, migratePoolGroupRecords)`,
    ),
    ...(left.length
      ? [
          `revision-0 lanes: ${left.join(', ')} (fix what keeps them at revision 0 and run the plan again, or list them in acknowledge.cutover.${G}.revisionZeroLanes, which makes them fail LaneNotMigrated)`,
        ]
      : []),
    ...(drawingUnbound.length
      ? [
          `unbound RATE_LIMIT targets with lanes drawing from them: ${drawingUnbound.join(', ')} (bind them, with bindingDecimals for a mixed one, or list them in acknowledge.cutover.${G}.unboundTargets, which makes their lanes fail RateLimitDecimalsUnbound)`,
        ]
      : []),
    ...(g5Migrated.length
      ? [
          `migrated lanes that fail closed (G5), not acknowledged: ${g5Migrated.join(', ')} (fix their fee, or list them in acknowledge.failClosedLanes)`,
        ]
      : []),
    ...(drift.length
      ? [
          `lane totals above the lanes found, so the binding cannot finish: ${drift.join(', ')} (recount with an RPC that serves getProgramAccounts in full, report a total the owner's raise-only repair cannot lower to the program team, or acknowledge the target in acknowledge.cutover.${G}.unboundTargets)`,
        ]
      : []),
    ...(unreadable.length
      ? [
          `lanes that cannot be read: ${unreadable.join(', ')} (fix the lane, or the RPC that serves it, and run the plan again)`,
        ]
      : []),
  ]
  return problems
}

/**
 * Whether one of the group's whole-set writers still has to run: the cutover, a binding Finish (an
 * open session, or an unbound RATE_LIMIT target lanes draw from), or `migrate_records` (review S8e
 * minor 2: the record table is planned only while one remains). The legacy clear passes one record
 * (review S8f m3), so it needs no table.
 * @internal
 */
export function wholeSetWriterRemains(
  status: PoolGroupParityStatus,
  g: PoolGroupParityStatus['groups'][number],
): boolean {
  const G = g.poolGroupAddress
  return (
    !g.parityCutover ||
    g.bindingSession !== null ||
    status.decimalsPerTarget.some(
      (t) => t.poolGroupAddress === G && t.bound === null && t.lanes.length > 0,
    ) ||
    status.records.some((r) => r.poolGroupAddress === G && r.version < 2)
  )
}

/**
 * Whether a writer that passes every record fits one transaction under the run's budget (minor 1):
 * a stand-in instruction with the writer's accounts (the record set, the authority as signer) and
 * a cutover-sized payload, measured by the packer's own fit check (Squads inner limits, a reserved
 * nonce, the compute budget, the wallet reserve, the lookup tables already in the budget).
 * @internal
 */
export async function wholeSetWriterFits(
  ctx: PlannerContext,
  keys: readonly PublicKey[],
  budget = ctx.budget,
): Promise<boolean> {
  const writer = new TransactionInstruction({
    programId: ctx.ref.program,
    keys: [
      { pubkey: new PublicKey(ctx.actor), isSigner: true, isWritable: true },
      ...keys.map((pubkey) => ({ pubkey, isSigner: false, isWritable: true })),
    ],
    data: Buffer.alloc(8 + 48),
  })
  const checks = await oneTransactionChecks({
    operation: ctx.operation,
    chain: ctx.chain,
    payer: new PublicKey(ctx.payer),
    items: [],
    ...(budget && { budget }),
  })
  return checks.fits([{ tokenAddresses: [], instructions: [writer] }])
}

/**
 * An existing lookup table of `authority` that holds every address (minor 2: no duplicate
 * table when a later call does not pass the one created), found with `getProgramAccounts` on the
 * lookup table program by authority; `undefined` when none, or when the RPC refuses the scan.
 */
async function findRecordTable(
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
  for (const { pubkey, account } of found) {
    try {
      const table = new AddressLookupTableAccount({
        key: pubkey,
        state: AddressLookupTableAccount.deserialize(account.data),
      })
      if (!table.isActive()) continue
      const held = new Set(table.state.addresses.map((a) => a.toBase58()))
      if (addresses.every((a) => held.has(a.toBase58()))) return pubkey.toBase58()
    } catch {
      // not a lookup table this check can read
    }
  }
  return undefined
}

/**
 * The record table of one group (§2.6 item 4): nothing when no whole-set writer remains or one
 * fits without it; an existing table of the table payer added to the run's budget (with a finding
 * for unsigned callers); else the `createPoolGroupRecordTable` step. Returns that step's id.
 */
async function recordTable(
  ctx: PlannerContext,
  runCtx: PlannerContext,
  status: PoolGroupParityStatus,
  g: PoolGroupParityStatus['groups'][number],
  findings: MultiTokenPoolLaneFinding[],
  specs: StepSpec<Name>[],
): Promise<string | undefined> {
  if (!wholeSetWriterRemains(status, g)) return undefined
  const G = g.poolGroupAddress
  const records = status.records.filter((r) => r.poolGroupAddress === G)
  const keys = poolGroupRecordTableAddresses(
    ctx.ref.program,
    ctx.ref.group,
    [...new Set(records.filter((r) => r.policyId === null).map((r) => r.remoteChainSelector))],
    status.policies
      .filter((p) => p.poolGroupAddress === G)
      .map((p) => ({
        policyId: p.policyId,
        selectors: records
          .filter((r) => r.policyId === p.policyId)
          .map((r) => r.remoteChainSelector),
      })),
  )
  if (await wholeSetWriterFits(ctx, keys)) return undefined
  // review S8f m3: a table any known signer of the run created (the table payer, the payer, the
  // actor, the crank payer) is found, not only the current table payer's
  let existing: string | undefined
  for (const authority of new Set(
    [ctx.lookupTablePayer, ctx.payer, ctx.actor, ctx.crankPayer].filter(
      (a): a is string => a !== undefined,
    ),
  )) {
    existing = await findRecordTable(ctx, authority, keys)
    if (existing) break
  }
  if (existing) {
    const budget = {
      ...ctx.budget,
      lookupTableAddresses: [...(ctx.budget?.lookupTableAddresses ?? []), existing],
    }
    ctx.budget = budget
    runCtx.budget = { ...runCtx.budget, lookupTableAddresses: budget.lookupTableAddresses }
    findings.push({
      check: 'ACCOUNT_LOCKS_EXCEEDED',
      severity: 'warning',
      tokenAddress: '',
      remoteChainSelector: 0n,
      reason: `the record lookup table ${existing} of ${G} exists already and this plan uses it: pass it in solana.budget.lookupTableAddresses on every call`,
    })
    return undefined
  }
  // S9a review: a table made before 2h group 3 holds every key but the registry (the cutover's
  // last account); it is not extended here: a new table is created, and the old one named
  const registry = poolGroupPdas.groupRegistry(ctx.ref.program, ctx.ref.group)
  const withoutRegistry = keys.filter((k) => !k.equals(registry))
  for (const authority of new Set(
    [ctx.lookupTablePayer, ctx.payer, ctx.actor, ctx.crankPayer].filter(
      (a): a is string => a !== undefined,
    ),
  )) {
    const older = await findRecordTable(ctx, authority, withoutRegistry)
    if (!older) continue
    findings.push({
      check: 'RECORD_TABLE_STALE',
      severity: 'warning',
      tokenAddress: '',
      remoteChainSelector: 0n,
      reason: `the record lookup table ${older} of ${G} lacks the group registry ${registry.toBase58()} (made before 2h group 3): this plan creates a new table; to keep the old one instead, append the registry to it (appendToLookupTable) and pass it in solana.budget.lookupTableAddresses`,
    })
    break
  }
  const id = stepId(ctx, 'createPoolGroupRecordTable')
  specs.push(recordTableStep(ctx, runCtx, id, keys))
  return id
}

/**
 * `createPoolGroupRecordTable`: a lookup table holding the group's records (§2.6 item 4), created
 * and filled by `lookupTablePayer` (its authority), slot-bound: it is never a Squads vault step.
 * The signed run adds it to the run's budget; an unsigned caller passes `created.recordLookupTable`
 * in `solana.budget.lookupTableAddresses` on the next calls.
 */
function recordTableStep(
  ctx: PlannerContext,
  runCtx: PlannerContext,
  id: string,
  addresses: PublicKey[],
): StepSpec<Name> {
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
      name: 'createPoolGroupRecordTable',
      operation: 'createLookupTable',
      summary: `create the record lookup table of ${ctx.ref.group.toBase58()} (${addresses.length} addresses) for its whole-set writers`,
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
            created: { recordLookupTable: made.lookupTableAddress },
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
            created: { recordLookupTable: made.lookupTableAddress },
          }
        },
      },
    },
  )
}

/** For tests: the plan's step names. @internal */
export const parityStepNames = (e: Expansion<Name>) => e.specs.map((s) => s.step.name)
