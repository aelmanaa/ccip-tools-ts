/**
 * Fenced pool groups (2i b2): the owner's `group_fence` (create the `GroupSync`, enable the fence,
 * set the grace, abandon a session), the permissionless page crank (`sync_group_records`), and the
 * views (`observe_group_sync`, `observe_group_chains`).
 *
 * Planner duties (note 34 §7, FR1.3, FR3.7): the fence is one way and costs every linked lane's
 * transfer one read-only account from `CreateSync` on (a program sender at 64 locks breaks there,
 * not at `Enable`); wait one inbound execution window between `CreateSync` and `Enable` (a
 * transaction resolved before `CreateSync` that lands after `Enable` fails `GroupSyncMissing`); put
 * the `GroupSync` in the group's record lookup table; page a Begin to completion before its
 * `effective_at`. After `AbandonSession` the records not stamped keep their values: a group
 * follower's detaching write starts from the group default, a named follower's from its own old
 * value, so re-Begin each abandoned type first to converge.
 *
 * @packageDocumentation
 */

import {
  type AccountMeta,
  type TransactionInstruction,
  PublicKey,
  SystemProgram,
} from '@solana/web3.js'

import type { SolanaChain } from '../../../../solana/index.ts'
import { getMultipleAccountsInfoPaged } from '../../../../solana/utils.ts'
import { CCTParamsInvalidError } from '../../../errors.ts'
import type { SolanaGenerateParams } from '../../operation.ts'
import { SolanaQuery } from '../../query.ts'
import { validateInteger } from '../../validate.ts'
import { poolGroupPdas } from '../accounts.ts'
import { deriveV1Inherits, toBigInt, typeBit } from '../decode.ts'
import {
  type GroupSyncRecordStamp,
  type PoolGroupSync,
  type PoolGroupSyncSlot,
  DEFAULT_GROUP_SYNC_GRACE,
  GROUP_SYNC_DIRTY_FACTORY,
  GROUP_SYNC_DIRTY_RESET,
  MAX_ATOMIC_POOL_GROUP_CHAINS,
  MAX_GROUP_SYNC_GRACE,
  OBSERVE_GROUP_CHAINS_PAGE,
  SYNC_PAGE_RECORDS,
  SYNC_PAGE_RECORDS_WITHOUT_TABLE,
  decodePoolGroupSync,
  groupSyncOpenSlot,
  groupSyncPages,
  groupSyncRecordStale,
  groupSyncSlotFor,
  isFencedGroup,
} from '../fence.ts'
import type { IdlPolicySections } from '../lane.ts'
import { createPoolGroupProgram, poolGroupProgramStage, requireStage } from '../program.ts'
import { sectionValue } from '../sections.ts'
import type {
  GetPoolGroupChainsParams,
  GetPoolGroupChainsResult,
  GetPoolGroupSyncParams,
  GetPoolGroupSyncResult,
  PoolGroupSyncSession,
} from '../types.ts'
import {
  type PoolGroupWritePlan,
  type StagedPoolGroupWrite,
  PoolGroupWriteOperation,
} from '../write-operation.ts'
import type {
  PoolGroupFenceAction,
  PoolGroupFollowUp,
  PoolGroupGuardOptions,
  SetPoolGroupFenceParams,
  SetPoolGroupFenceResult,
  SyncPoolGroupRecordsParams,
  SyncPoolGroupRecordsResult,
} from '../write-types.ts'
import {
  type ParsedPoolGroupRef,
  decodeOwned,
  parsePoolGroupRef,
  readPoolGroup,
  simulationRefused,
} from './common.ts'
import {
  type ParsedGroupWrite,
  type PoolGroupBuild,
  bigField,
  buildOf,
  chainRecordMetas,
  decodeOne,
  eventAccounts,
  field,
  fittedItems,
  parseGroupWrite,
  proposalBase,
  recordTableFollowUps,
  requireMigratedRecords,
  requireOwner,
  singleItem,
} from './write-common.ts'

/** Every policy type's bit: a lane may read any type from a record. */
const ALL_TYPE_BITS = 0b11_1111

const meta = (pubkey: PublicKey, isWritable: boolean): AccountMeta => ({
  pubkey,
  isSigner: false,
  isWritable,
})

// ─── builders ────────────────────────────────────────────────────────────────────────────────

/** The IDL value of a fence action. */
function fenceActionArg(action: PoolGroupFenceAction) {
  switch (action.action) {
    case 'createSync':
      return { createSync: { graceSecs: action.graceSecs ?? null } }
    case 'enable':
      return { enable: {} }
    case 'setGrace':
      return { setGrace: { graceSecs: action.graceSecs } }
    case 'abandonSession':
      return { abandonSession: { policyId: action.policyId ?? null } }
  }
}

/**
 * `group_fence(action)` (b2 D1): `group` (w), the `GroupSync` PDA (w), the group owner (signer, w:
 * pays the `GroupSync`), the system program, the event CPI accounts; `Enable` passes every chain
 * record (w) as remaining accounts.
 * @internal
 */
export async function groupFenceInstruction(
  b: PoolGroupBuild,
  authority: PublicKey,
  group: PublicKey,
  action: PoolGroupFenceAction,
  records: readonly AccountMeta[] = [],
): Promise<TransactionInstruction> {
  requireStage(b.stage, '2i-b2', b.program, b.operation, 'group_fence')
  return createPoolGroupProgram(b.chain, b.program, b.payer)
    .methods.groupFence(fenceActionArg(action))
    .accountsStrict({
      group,
      groupSync: poolGroupPdas.groupSync(b.program, group),
      authority,
      systemProgram: SystemProgram.programId,
      ...eventAccounts(b.program),
    })
    .remainingAccounts([...records])
    .instruction()
}

/**
 * `sync_group_records{policy_id}` (b2, permissionless): one page of the target's open session:
 * `group`, the `GroupSync` (w), the cranker (signer), the event CPI accounts; remaining `[Policy]`
 * (a named target, read only) then the records (w). A record already stamped is skipped.
 * @internal
 */
export async function syncGroupRecordsInstruction(
  b: PoolGroupBuild,
  cranker: PublicKey,
  group: PublicKey,
  policyId: number | null,
  records: readonly PublicKey[],
): Promise<TransactionInstruction> {
  requireStage(b.stage, '2i-b2', b.program, b.operation, 'sync_group_records')
  return createPoolGroupProgram(b.chain, b.program, b.payer)
    .methods.syncGroupRecords({ policyId })
    .accountsStrict({
      group,
      groupSync: poolGroupPdas.groupSync(b.program, group),
      cranker,
      ...eventAccounts(b.program),
    })
    .remainingAccounts([
      ...(policyId === null ? [] : [meta(poolGroupPdas.policy(b.program, group, policyId), false)]),
      ...records.map((r) => meta(r, true)),
    ])
    .instruction()
}

// ─── reads ───────────────────────────────────────────────────────────────────────────────────

/**
 * The group's `GroupSync` (2i b2), `null` when none exists (the group never ran `CreateSync`).
 * @throws {@link CCTDataDecodeError} if the account is not a `GroupSync` of this program
 * @internal
 */
export async function readPoolGroupSync(
  chain: SolanaChain,
  program: PublicKey,
  group: PublicKey,
): Promise<PoolGroupSync | null> {
  const address = poolGroupPdas.groupSync(program, group)
  const [info] = await getMultipleAccountsInfoPaged(chain.connection, [address])
  if (!info?.owner.equals(program)) return null
  return decodePoolGroupSync(info.data, address.toBase58())
}

/**
 * The `GroupSync` of a fenced group (its flags are the ones in force), `null` for an unfenced one.
 * @throws {@link CCTParamsInvalidError} if the group is fenced and its `GroupSync` is missing
 * @internal
 */
export async function readFenceOf(
  operation: string,
  chain: SolanaChain,
  ref: Pick<ParsedPoolGroupRef, 'program' | 'group'>,
  group: Parameters<typeof isFencedGroup>[0],
): Promise<PoolGroupSync | null> {
  if (!isFencedGroup(group)) return null
  const sync = await readPoolGroupSync(chain, ref.program, ref.group)
  if (!sync)
    throw new CCTParamsInvalidError(
      operation,
      'poolGroupAddress',
      'the pool group is fenced and has no GroupSync (GroupSyncMissing)',
    )
  return sync
}

/** One target of a page crank: its slot, the policy id (`null`: the group's records) and records. */
type SyncTarget = {
  slot: PoolGroupSyncSlot
  policyId: number | null
  policy: PublicKey | null
  records: PublicKey[]
}

/** The records of each open session, with the epoch each was last stamped with. */
async function sessionTargets(
  chain: SolanaChain,
  ref: Pick<ParsedPoolGroupRef, 'program' | 'group'>,
  group: { chainSelectors: readonly { toString(): string }[] },
  sync: PoolGroupSync,
  only: number | null | undefined,
): Promise<{ target: SyncTarget; stamps: GroupSyncRecordStamp[] }[]> {
  const targets: SyncTarget[] = []
  if (only === undefined || only === null) {
    if (sync.groupSlot.active)
      targets.push({
        slot: sync.groupSlot,
        policyId: null,
        policy: null,
        records: group.chainSelectors.map((s) =>
          poolGroupPdas.groupChain(ref.program, ref.group, toBigInt(s)),
        ),
      })
  }
  if (only !== null) {
    const slots = sync.policySlots.filter((s) => s.active && s.policy)
    const policies = slots.map((s) => new PublicKey(s.policy!))
    const infos = await getMultipleAccountsInfoPaged(chain.connection, policies)
    for (const [i, slot] of slots.entries()) {
      const info = infos[i]
      if (!info) continue
      const policy = decodeOwned('policy', info, policies[i]!, ref.program)
      if (only !== undefined && policy.policyId !== only) continue
      targets.push({
        slot,
        policyId: policy.policyId,
        policy: policies[i]!,
        records: policy.chainSelectors.map((s) =>
          poolGroupPdas.policyChain(ref.program, policies[i]!, toBigInt(s)),
        ),
      })
    }
  }
  const all = targets.flatMap((t) => t.records)
  const infos = await getMultipleAccountsInfoPaged(chain.connection, all)
  const read = new Map<string, GroupSyncRecordStamp>()
  all.forEach((address, i) => {
    const info = infos[i]
    if (!info) return
    const kind = targets.find((t) => t.records.includes(address))?.policy
      ? 'policyChainRecord'
      : 'groupChainPolicy'
    const r = decodeOwned(kind, info, address, ref.program)
    read.set(address.toBase58(), {
      address,
      syncedEpoch: r.syncedEpoch,
      inherits: r.version < 2 ? deriveV1Inherits(r.inheritsDefault) : r.inheritsDefault & 0b11_1111,
    })
  })
  return targets.map((target) => ({
    target,
    stamps: target.records.flatMap((r) => {
      const stamp = read.get(r.toBase58())
      return stamp ? [stamp] : []
    }),
  }))
}

/** A session's status (`getPoolGroupSync`). */
function sessionOf(
  target: SyncTarget,
  stamps: readonly GroupSyncRecordStamp[],
  now: bigint,
): PoolGroupSyncSession {
  const unstamped = stamps.filter((s) => s.syncedEpoch !== target.slot.epoch).length
  // review B m-12: only a record `record_stale` holds stale closes a lane (one that follows a dirty
  // type, or any record under a reset or a factory change), past `effective_at`
  const closing = stamps.filter((s) =>
    groupSyncRecordStale(
      target.slot,
      now,
      s.syncedEpoch,
      s.inherits ?? 0,
      ALL_TYPE_BITS,
      target.policyId === null,
    ),
  ).length
  return {
    policyId: target.policyId,
    policy: target.policy?.toBase58() ?? null,
    epoch: target.slot.epoch,
    dirtyTypes: target.slot.dirtyTypes,
    reset: (target.slot.dirtyTypes & GROUP_SYNC_DIRTY_RESET) !== 0,
    factory: (target.slot.dirtyTypes & GROUP_SYNC_DIRTY_FACTORY) !== 0,
    effectiveAt: target.slot.effectiveAt,
    chains: stamps.length,
    unstamped,
    closingNow: closing > 0,
    closing,
  }
}

// ─── setPoolGroupFence ───────────────────────────────────────────────────────────────────────

type ParsedFence = ParsedGroupWrite & { fence: PoolGroupFenceAction }

/** The ops that re-Begin each dirty type of an abandoned session (FR3.7: re-Begin to converge). */
function reBeginFollowUps(
  slot: PoolGroupSyncSlot,
  policyId: number | null,
  source: IdlPolicySections,
): PoolGroupFollowUp[] {
  const scope = policyId === null ? {} : { policyId }
  const out: PoolGroupFollowUp[] = []
  const has = (bit: number) => (slot.dirtyTypes & bit) !== 0
  const why = (what: string) =>
    `the abandoned session left ${what} unstamped on some records: write it again with the source's current value (\`value\`; a new Begin pages it) before any per-chain write on a ${policyId === null ? 'record' : 'named record (its detaching write would start from its own old value)'}`
  for (const type of ['fee', 'destOverhead'] as const)
    if (has(typeBit(type)))
      out.push({
        reason: why(`the ${type} default`),
        context: { recordType: type, value: sectionValue(source, type, undefined) },
        ...(policyId === null
          ? { operation: 'setPoolGroupDefault' }
          : { operation: 'setPoolGroupPolicyDefault', knownInputs: { policyId } }),
      })
  if (has(typeBit('rateLimit')))
    out.push({
      operation: 'setPoolGroupPolicyRateLimitBucket',
      reason: why('the RATE_LIMIT default (each bucket)'),
      knownInputs: scope,
      context: { value: sectionValue(source, 'rateLimit', undefined) },
    })
  // review B m-6: SECURITY re-Begins at once with the same allow-dropping value (no notice, no
  // change), not with a schedule that would wait out the notice
  if (has(typeBit('security')))
    out.push({
      operation: 'setPoolGroupAllowDroppingDefaultCCVs',
      reason: why('the SECURITY default'),
      inputs: { ...scope, allow: source.security.allowDroppingDefaultCcvs },
    })
  // only a named policy's reset sets the RESET bit (review r7 n-4)
  if (policyId !== null && has(GROUP_SYNC_DIRTY_RESET))
    out.push({
      operation: 'resetPoolGroupPolicySecurity',
      reason: `${why('the SECURITY reset')}. A new reset also cancels every CCV set scheduled on the policy since the abandon: schedule it again after`,
      inputs: { policyId },
    })
  if (has(GROUP_SYNC_DIRTY_FACTORY))
    out.push({
      operation: 'setPoolGroupProviders',
      reason: why('the UID factory (set the same factory again)'),
    })
  return out
}

/**
 * The group owner's fence actions (2i b2 `group_fence`): create the `GroupSync` (step 1), enable the
 * fence (step 2, one way), set the grace of routine writes, or abandon an open session.
 */
export class SetPoolGroupFence extends PoolGroupWriteOperation<
  SetPoolGroupFenceParams,
  ParsedFence,
  SetPoolGroupFenceResult
> {
  readonly name = 'setPoolGroupFence'

  /** @throws {@link CCTParamsInvalidError} if a param is invalid */
  protected override prepare(params: SolanaGenerateParams<SetPoolGroupFenceParams>): ParsedFence {
    const base = parseGroupWrite(this.name, params)
    const grace = (v: number) => {
      validateInteger(this.name, 'graceSecs', v, 0, MAX_GROUP_SYNC_GRACE)
      return v
    }
    let fence: PoolGroupFenceAction
    switch (params.action) {
      case 'createSync':
        fence = {
          action: 'createSync',
          ...(params.graceSecs !== undefined && { graceSecs: grace(params.graceSecs) }),
        }
        break
      case 'enable':
        fence = { action: 'enable' }
        break
      case 'setGrace':
        fence = { action: 'setGrace', graceSecs: grace(params.graceSecs) }
        break
      case 'abandonSession':
        if (params.policyId !== undefined)
          validateInteger(this.name, 'policyId', params.policyId, 0, 0xffff_ffff)
        fence = {
          action: 'abandonSession',
          ...(params.policyId !== undefined && { policyId: params.policyId }),
        }
        break
      default:
        throw new CCTParamsInvalidError(
          this.name,
          'action',
          "must be 'createSync', 'enable', 'setGrace' or 'abandonSession'",
        )
    }
    return { ...base, fence }
  }

  /**
   * `group_fence(action)`, signed by the group owner.
   * @throws {@link CCTParamsInvalidError} if `authority` is not the owner, or the action does not
   *   apply: `createSync` with a `GroupSync` already there; `enable` without one
   *   (`GroupSyncMissing`), on a fenced group (`GroupAlreadyFenced`), during a binding session
   *   (`RateLimitBindingInProgress`), above 48 chains or with a record not migrated;
   *   `abandonSession` with no open session for the target
   * @throws {@link CCTOperationUnsupportedError} below the 2i-b2 stage
   */
  protected async plan(
    chain: SolanaChain,
    parsed: StagedPoolGroupWrite<ParsedFence>,
  ): Promise<PoolGroupWritePlan<SetPoolGroupFenceResult>> {
    const { ref, authority, fence } = parsed
    requireStage(parsed.programStage, '2i-b2', ref.program, this.name, 'group_fence')
    const { group } = await readPoolGroup(this.name, chain, ref)
    requireOwner(this.name, group, authority, 'group_fence')
    const sync = await readPoolGroupSync(chain, ref.program, ref.group)
    const fenced = isFencedGroup(group)
    const b = buildOf(chain, parsed, this.name)
    const warnings: string[] = []
    const followUps: PoolGroupFollowUp[] = []
    let records: AccountMeta[] = []
    const policyDefaultOf = async (address: PublicKey) => {
      const [info] = await getMultipleAccountsInfoPaged(chain.connection, [address])
      if (!info) return refuse(`no policy at ${address.toBase58()}`)
      return decodeOwned('policy', info, address, ref.program).defaultPolicy
    }
    const refuse = (reason: string): never => {
      throw new CCTParamsInvalidError(this.name, 'action', reason)
    }
    switch (fence.action) {
      case 'createSync':
        if (sync) refuse(`the pool group has a GroupSync already (${sync.address})`)
        if (group.version !== 3) refuse('the pool group is not migrated (GroupNotMigrated)')
        warnings.push(
          'step 1 of the one-way fence: from this transaction on, every linked lane of the group resolves its GroupSync (one more read-only account per transfer), so a program sender at 64 account locks breaks now, not at enable',
          'wait one inbound execution window before enable: a transaction resolved before this step that lands after enable fails GroupSyncMissing (resolve it again or execute it manually)',
          'add the GroupSync to the group record lookup table (1 byte per transfer instead of 33)',
        )
        followUps.push({
          operation: 'setPoolGroupFence',
          reason:
            'step 2 (one way): enable the fence once one inbound execution window has passed since this step',
          inputs: { action: 'enable' },
        })
        // a lookup table the caller passes that holds the group's records takes the GroupSync too
        followUps.push(
          ...(await recordTableFollowUps(
            chain,
            parsed.budget?.lookupTableAddresses,
            new Set([
              ref.group.toBase58(),
              ...chainRecordMetas(ref.program, ref.group, group.chainSelectors).map((m) =>
                m.pubkey.toBase58(),
              ),
            ]),
            [poolGroupPdas.groupSync(ref.program, ref.group)],
            'add its GroupSync (transfers and Begins carry it from now on)',
            ref.group.toBase58(),
          )),
        )
        break
      case 'enable': {
        if (!sync)
          refuse('the pool group has no GroupSync: run createSync first (GroupSyncMissing)')
        if (fenced) refuse('the pool group is fenced already (GroupAlreadyFenced)')
        if (group.parity.bindingActive)
          refuse(
            'a rate-limit decimals binding session is open (RateLimitBindingInProgress): finish or cancel it first',
          )
        if (group.chainSelectors.length > MAX_ATOMIC_POOL_GROUP_CHAINS)
          refuse(`an unfenced pool group holds at most ${MAX_ATOMIC_POOL_GROUP_CHAINS} chains`)
        records = chainRecordMetas(ref.program, ref.group, group.chainSelectors)
        await requireMigratedRecords(
          this.name,
          chain,
          ref.program,
          records.map((m) => m.pubkey),
        )
        warnings.push(
          'the fence is one way: from now on the group pause, cutover and BPS cap are O(1) writes in the GroupSync, every group-wide copy write is paged (permissionless syncPoolGroupRecords), and the group may grow to 256 chains',
          // review B m-2: createSync's wait, restated for a caller that runs enable on its own (or
          // in one batch with createSync)
          'send this only once one inbound execution window has passed since createSync landed: a transfer resolved before the GroupSync existed that lands after this fails GroupSyncMissing (resolve it again or execute it manually); never batch createSync and enable together',
        )
        break
      }
      case 'setGrace':
        if (!sync)
          refuse('the pool group has no GroupSync: run createSync first (GroupSyncMissing)')
        break
      case 'abandonSession': {
        if (!sync) refuse('the pool group has no GroupSync (GroupSyncMissing)')
        const policyId = fence.policyId ?? null
        const policy =
          policyId === null ? null : poolGroupPdas.policy(ref.program, ref.group, policyId)
        const slot = groupSyncOpenSlot(sync!, policy)
        if (!slot)
          refuse(
            `no session of ${policyId === null ? "the group's records" : `policy ${policyId}`} is open`,
          )
        warnings.push(
          'records the session did not stamp keep their own values and open again; for each abandoned type the records that follow the default keep diverging from it until a new Begin of that type pages them',
          "after the abandon a per-chain detaching write (a CCV schedule or activate-now, a rate-limit bucket) on an unstamped follower starts from the group default for a group record, but from the record's own pre-session value for a named policy record: re-Begin the type first to converge",
        )
        const source = policyId === null ? group.defaultPolicy : await policyDefaultOf(policy!)
        followUps.push(...reBeginFollowUps(slot!, policyId, source))
        break
      }
    }
    const ix = await groupFenceInstruction(b, authority, ref.group, fence, records)
    const event = {
      createSync: 'GroupSyncCreated',
      enable: 'GroupFenceEnabled',
      setGrace: 'GroupSyncGraceSet',
      abandonSession: 'GroupSyncAbandoned',
    } as const
    return {
      group: ref.group,
      items: [singleItem(ix, authority, 'pool-group-owner')],
      judge: null,
      expected: {
        'group.fenced': fenced,
        'groupSync.address': sync?.address ?? null,
        'groupSync.epochCounter': sync?.epochCounter ?? null,
        ...(fence.action === 'enable' && {
          'group.chainSelectors': group.chainSelectors.map(toBigInt),
        }),
      },
      expectedEvents: [event[fence.action]],
      extra: { warnings },
      followUps: () => followUps,
    }
  }

  /** The action a proposal encodes (its signer is the third account). */
  protected fromInstructions(
    ref: ParsedPoolGroupRef,
    instructions: readonly TransactionInstruction[],
    guardOptions: PoolGroupGuardOptions,
  ): ParsedFence {
    const [d] = decodeOne(this.name, instructions, ['groupFence'])
    const num = (...path: string[]) => {
      const v = bigField(field(d!.data, 'action', ...path))
      return v === undefined ? undefined : Number(v)
    }
    const has = (variant: string) => field(d!.data, 'action', variant) !== undefined
    let fence: PoolGroupFenceAction
    if (has('createSync')) {
      const graceSecs = num('createSync', 'graceSecs')
      fence = { action: 'createSync', ...(graceSecs !== undefined && { graceSecs }) }
    } else if (has('setGrace'))
      fence = {
        action: 'setGrace',
        graceSecs: num('setGrace', 'graceSecs') ?? DEFAULT_GROUP_SYNC_GRACE,
      }
    else if (has('abandonSession')) {
      const policyId = num('abandonSession', 'policyId')
      fence = { action: 'abandonSession', ...(policyId !== undefined && { policyId }) }
    } else fence = { action: 'enable' }
    return { ...proposalBase(ref, d!.ix.keys[2]!.pubkey, guardOptions), fence }
  }
}

// ─── syncPoolGroupRecords (the page crank) ───────────────────────────────────────────────────

type ParsedSync = ParsedGroupWrite & { policyId?: number | null; maxPages?: number }

/**
 * Pages the open sessions of a fenced pool group (2i b2 `sync_group_records`, permissionless): the
 * records each open session has not stamped, in pages of up to 56 records with the group's record
 * lookup table (25 without), until the sessions complete (`GroupSyncCompleted`).
 */
export class SyncPoolGroupRecords extends PoolGroupWriteOperation<
  SyncPoolGroupRecordsParams,
  ParsedSync,
  SyncPoolGroupRecordsResult
> {
  readonly name = 'syncPoolGroupRecords'

  /** @throws {@link CCTParamsInvalidError} if a param is invalid */
  protected override prepare(params: SolanaGenerateParams<SyncPoolGroupRecordsParams>): ParsedSync {
    if (params.policyId !== undefined && params.policyId !== null)
      validateInteger(this.name, 'policyId', params.policyId, 0, 0xffff_ffff)
    if (params.maxPages !== undefined)
      validateInteger(this.name, 'maxPages', params.maxPages, 1, 1000)
    return {
      ...parseGroupWrite(this.name, params),
      ...(params.policyId !== undefined && { policyId: params.policyId }),
      ...(params.maxPages !== undefined && { maxPages: params.maxPages }),
    }
  }

  /**
   * One `sync_group_records` per page of unstamped records, per open session (or the one named);
   * the payer signs (anyone may page: a page only makes records match a source an authorized Begin
   * wrote). A record the program rejects (it no longer validates against the new default) stays
   * unstamped and emits `GroupSyncRecordRejected`: detach it or supersede, or the owner abandons.
   * @throws {@link CCTParamsInvalidError} if the group is not fenced (`GroupSyncMissing`)
   * @throws {@link CCTOperationUnsupportedError} below the 2i-b2 stage
   */
  protected async plan(
    chain: SolanaChain,
    parsed: StagedPoolGroupWrite<ParsedSync>,
  ): Promise<PoolGroupWritePlan<SyncPoolGroupRecordsResult>> {
    const { ref, payer } = parsed
    requireStage(parsed.programStage, '2i-b2', ref.program, this.name, 'sync_group_records')
    const { group, now } = await readPoolGroup(this.name, chain, ref)
    const sync = await readPoolGroupSync(chain, ref.program, ref.group)
    if (!isFencedGroup(group) || !sync)
      throw new CCTParamsInvalidError(
        this.name,
        'poolGroupAddress',
        'the pool group is not fenced: it has no paged sessions (GroupSyncMissing)',
      )
    const targets = await sessionTargets(chain, ref, group, sync, parsed.policyId)
    // review B nit 7: the full page only with a table that holds the session's records
    const due = new Set(
      targets.flatMap(({ target, stamps }) =>
        groupSyncPages(target.slot, stamps, Number.MAX_SAFE_INTEGER)
          .flat()
          .map((k) => k.toBase58()),
      ),
    )
    let perPage = SYNC_PAGE_RECORDS_WITHOUT_TABLE
    for (const table of parsed.budget?.lookupTableAddresses ?? []) {
      const { value } = await chain.connection.getAddressLookupTable(new PublicKey(table))
      if (value?.state.addresses.some((a) => due.has(a.toBase58()))) {
        perPage = SYNC_PAGE_RECORDS
        break
      }
    }
    const b = buildOf(chain, parsed, this.name)
    const sessions = targets.map(({ target, stamps }) => sessionOf(target, stamps, now))
    const entries = targets.flatMap(({ target, stamps }) =>
      groupSyncPages(target.slot, stamps, Number.MAX_SAFE_INTEGER)
        .flat()
        .map((record) => ({ target, record })),
    )
    let items = entries.length
      ? await fittedItems(
          this.name,
          chain,
          parsed,
          entries,
          (chunk) =>
            syncGroupRecordsInstruction(
              b,
              payer,
              ref.group,
              chunk[0]!.target.policyId,
              chunk.map((e) => e.record),
            ),
          {
            signerRoles: { [payer.toBase58()]: 'payer' },
            describe: (e) => `the record ${e.record.toBase58()}`,
            // one target per page, at most a page of records
            admits: (chunk) =>
              chunk.length <= perPage && chunk.every((e) => e.target === chunk[0]!.target),
          },
        )
      : []
    const total = items.length
    if (parsed.maxPages !== undefined) items = items.slice(0, parsed.maxPages)
    const left = total - items.length
    return {
      group: ref.group,
      items,
      // a page only makes a record match its source: never a lane loosened beyond the Begin's write
      judge: null,
      expected: {
        'groupSync.epochCounter': sync.epochCounter,
        'groupSync.sessions': sessions.map((s) => [s.policyId, s.epoch, s.unstamped]),
        // review B m-8: the target the re-check re-plans (every open session, or one)
        'groupSync.target': parsed.policyId === undefined ? 'all' : parsed.policyId,
      },
      // review B nit 5: the session completes only when every page is sent (another cranker may
      // still complete it first: the event is then in its transaction, not this one)
      expectedEvents: items.length && !left ? ['GroupSyncCompleted'] : [],
      extra: { sessions, pages: items.length, pagesLeft: left },
      followUps: () =>
        left > 0
          ? [
              {
                operation: 'syncPoolGroupRecords',
                reason: `${left} more page(s) remain after maxPages: run it again (pages land in any order; a stamped record is skipped)`,
                inputs: {
                  ...(parsed.policyId !== undefined && { policyId: parsed.policyId }),
                },
              },
            ]
          : [],
      outcomes: (events) => {
        const rejected = events.flatMap((e) =>
          e.name === 'GroupSyncRecordRejected' && e.data.group.equals(ref.group)
            ? [e.data.record.toBase58()]
            : [],
        )
        const completed = events.flatMap((e) =>
          e.name === 'GroupSyncCompleted' && e.data.group.equals(ref.group)
            ? [e.data.policy ? e.data.policy.toBase58() : null]
            : [],
        )
        return { extra: { rejectedRecords: rejected, completed } }
      },
    }
  }

  /** The target a proposal pages (the cranker is the third account). */
  protected fromInstructions(
    ref: ParsedPoolGroupRef,
    instructions: readonly TransactionInstruction[],
    guardOptions: PoolGroupGuardOptions,
    sealed: Readonly<Record<string, unknown>>,
  ): ParsedSync {
    const decoded = decodeOne(this.name, instructions, ['syncGroupRecords'], false)
    const first = decoded[0]!
    const target = sealed['groupSync.target']
    const policyId = bigField(field(first.data, 'params', 'policyId'))
    return {
      ...proposalBase(ref, first.ix.keys[2]!.pubkey, guardOptions),
      ...(target === 'all' ? {} : { policyId: policyId === undefined ? null : Number(policyId) }),
    }
  }
}

/**
 * The page of one record (`sync_group_records` with it alone), for the "page then write in the
 * same transaction" remedy of `GroupSyncPending`: a per-record write the program refuses while the
 * open session still owes the record (FR2/FR3) lands right after its page.
 * @internal
 */
export const pageRecordInstruction = (
  b: PoolGroupBuild,
  cranker: PublicKey,
  group: PublicKey,
  policyId: number | null,
  record: PublicKey,
): Promise<TransactionInstruction> =>
  syncGroupRecordsInstruction(b, cranker, group, policyId, [record])

/**
 * Refuses a Begin no session slot can take (`choose_slot` / one reset per session,
 * `GroupSyncInProgress`).
 * @throws {@link CCTParamsInvalidError} naming the remedy
 * @internal
 */
export function requireSyncSlot(
  operation: string,
  sync: PoolGroupSync | null,
  policy: PublicKey | null,
  dirty: number,
): void {
  if (!sync || groupSyncSlotFor(sync, policy, dirty) !== 'inProgress') return
  throw new CCTParamsInvalidError(
    operation,
    'poolGroupAddress',
    `no paged session slot can take this write (GroupSyncInProgress): ${
      (dirty & GROUP_SYNC_DIRTY_RESET) !== 0
        ? "the policy's reset is still open (one reset per session)"
        : 'every slot it may use holds an open session'
    }; page the open sessions to completion (syncPoolGroupRecords, permissionless) or the owner abandons one (setPoolGroupFence abandonSession), then write again`,
  )
}

/**
 * The instructions of a SECURITY write on `t`: the record's page first when the open session still
 * owes it (2i b2 FR2/FR3: "page then write in the same transaction"), then the write.
 * @internal
 */
export async function withTargetPage(
  chain: SolanaChain,
  parsed: StagedPoolGroupWrite<ParsedGroupWrite>,
  operation: string,
  t: { pageFirst?: { policyId: number; record: PublicKey } },
  ix: TransactionInstruction,
): Promise<TransactionInstruction[]> {
  if (!t.pageFirst) return [ix]
  const page = await pageRecordInstruction(
    buildOf(chain, parsed, operation),
    parsed.payer,
    parsed.ref.group,
    t.pageFirst.policyId,
    t.pageFirst.record,
  )
  return [page, ix]
}

// ─── views ───────────────────────────────────────────────────────────────────────────────────

/** Reads a group's `GroupSync` and the status of each open session (2i b2). */
export class GetPoolGroupSync extends SolanaQuery<
  GetPoolGroupSyncParams,
  GetPoolGroupSyncResult,
  { ref: ParsedPoolGroupRef }
> {
  readonly name = 'getPoolGroupSync'

  /** @throws {@link CCTParamsInvalidError} if the ref is invalid */
  protected prepare(params: GetPoolGroupSyncParams) {
    return { ref: parsePoolGroupRef(this.name, params) }
  }

  /**
   * The `GroupSync` (`null` before `CreateSync`), and per open session its records still unstamped
   * and whether they fail closed now (`closingNow`: past `effective_at`).
   */
  protected async read(
    chain: SolanaChain,
    { ref }: { ref: ParsedPoolGroupRef },
  ): Promise<GetPoolGroupSyncResult> {
    const { group, now } = await readPoolGroup(this.name, chain, ref)
    const sync = await readPoolGroupSync(chain, ref.program, ref.group)
    const fenced = isFencedGroup(group)
    if (!sync) return { fenced, groupSync: null, sessions: [] }
    const targets = fenced ? await sessionTargets(chain, ref, group, sync, undefined) : []
    return {
      fenced,
      groupSync: sync,
      sessions: targets.map(({ target, stamps }) => sessionOf(target, stamps, now)),
    }
  }
}

/** A pool group's chains, paged through `observe_group_chains` (2i b2: above 64 chains). */
export class GetPoolGroupChains extends SolanaQuery<
  GetPoolGroupChainsParams,
  GetPoolGroupChainsResult,
  { ref: ParsedPoolGroupRef }
> {
  readonly name = 'getPoolGroupChains'

  /** @throws {@link CCTParamsInvalidError} if the ref is invalid */
  protected prepare(params: GetPoolGroupChainsParams) {
    return { ref: parsePoolGroupRef(this.name, params) }
  }

  /** One view per 120 chains (`observe_group_chains{offset}`), until a short page. */
  protected async read(
    chain: SolanaChain,
    { ref }: { ref: ParsedPoolGroupRef },
  ): Promise<GetPoolGroupChainsResult> {
    // review B nit 6: the view exists from 2i b2 (getPoolGroup decodes the same list from the
    // account; this is the program's own paged view of it)
    requireStage(
      await poolGroupProgramStage(chain, ref.program),
      '2i-b2',
      ref.program,
      this.name,
      'observe_group_chains',
    )
    const program = createPoolGroupProgram(chain, ref.program)
    const chains: bigint[] = []
    for (let offset = 0; ; offset += OBSERVE_GROUP_CHAINS_PAGE) {
      const page = await program.methods
        .observeGroupChains({ offset })
        .accountsStrict({ group: ref.group })
        .view()
        .catch((err: unknown) =>
          simulationRefused(this.name, err, 'observe_group_chains', ref.program),
        )
      chains.push(...page.map(toBigInt))
      if (page.length < OBSERVE_GROUP_CHAINS_PAGE) break
    }
    return { chains }
  }
}

/** The fence ops, by name: the snapshot check runs their re-checks. @internal */
export const POOL_GROUP_FENCE_OPERATIONS = {
  setPoolGroupFence: new SetPoolGroupFence(),
  syncPoolGroupRecords: new SyncPoolGroupRecords(),
} as const
