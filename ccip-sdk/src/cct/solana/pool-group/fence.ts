/**
 * Fenced pool groups (2i b2, design 28 option F): the group's `GroupSync` account, the session
 * rules its paged group-wide writes follow, and the account conventions of a fenced group's
 * writers.
 *
 * A fenced group (`GroupExt2i.fence_flags & GROUP_FENCED`, set once by `group_fence{Enable}`) keeps
 * its pause, cutover and BPS cap in its `GroupSync` (O(1) writes the transfers fold into the record
 * they read), and pages every write that copies a default into the chain records that follow it: a
 * role-gated **Begin** writes the source and opens (or supersedes) a session in a slot; permissionless,
 * idempotent **pages** (`sync_group_records`) stamp records with the session's epoch; from the
 * session's `effective_at` a record not yet stamped fails closed for the dirty types it supplies
 * (`GroupSyncPending`). Unfenced groups keep every 2h/2i shape.
 *
 * The rules here are ports of `base_token_pool::group_sync` (`btp/group_sync.rs` at
 * chainlink-ccip-solana `224494d`) so the planners can predict the program's refusals.
 *
 * @packageDocumentation
 */

import { Buffer } from 'buffer'

import { type IdlTypes, BorshAccountsCoder } from '@coral-xyz/anchor'
import { type AccountMeta, PublicKey } from '@solana/web3.js'
import { sha256, toUtf8Bytes } from 'ethers'

import type { LaneRecordType } from '../../../chain.ts'
import type { BurnmintTokenPoolGroups } from '../../../solana/idl/pool-groups-224494d/BURN_MINT_TOKEN_POOL.ts'
import { CCTDataDecodeError, CCTParamsInvalidError } from '../../errors.ts'
import { type GroupAccount, groupExt2i, poolGroupPdas, poolGroupsCoder } from './accounts.ts'
import { toBigInt, typeBit } from './decode.ts'
import { type PoolGroupProgramStage, stageAtLeast } from './program.ts'

type Types = IdlTypes<BurnmintTokenPoolGroups>

/** `GROUP_FENCED` (`GroupExt2i.fence_flags` bit 0, b2): the group is fenced, one way. @internal */
export const GROUP_FENCED = 1 << 0
/**
 * `MAX_ATOMIC_GROUP_CHAINS` (b2): the most records a whole-set writer takes in one instruction, and
 * the chain cap of an unfenced group or named policy (`GroupFenceRequired` at the 49th chain).
 * @internal
 */
export const MAX_ATOMIC_POOL_GROUP_CHAINS = 48
/** `MAX_GROUP_CHAINS` (b2): the chain cap of a fenced group and of its named policies. @internal */
export const MAX_FENCED_POOL_GROUP_CHAINS = 256
/** `GROUP_CHAIN_GROWTH_STEP` (b2): a `Group` or `Policy` past 24 chains grows by 64-chain steps. @internal */
export const POOL_GROUP_CHAIN_GROWTH_STEP = 64
/**
 * Above this many chains the SDK recommends fencing (b2 §7 planner duties): whole-set writers need
 * a lookup table above 24 records.
 * @internal
 */
export const POOL_GROUP_FENCE_RECOMMENDED_CHAINS = 24

/** `dirty_types` bit of `reset_policy_security` (W7): every record of the policy is reset. @internal */
export const GROUP_SYNC_DIRTY_RESET = 1 << 14
/** `dirty_types` bit of a UID factory change (P-H a17): every group record takes the generation. @internal */
export const GROUP_SYNC_DIRTY_FACTORY = 1 << 15
/** The six policy types' bits of `dirty_types`. */
const DIRTY_TYPE_BITS = (1 << 6) - 1
/** The policy slot only a Begin that dirties SECURITY (or resets it) may take (review M5). @internal */
export const GROUP_SYNC_SECURITY_SLOT = 3
/** Policy session slots of a `GroupSync`. */
const GROUP_SYNC_POLICY_SLOTS = 4
/** `GroupSync` account length (discriminator included, b2: 332 B). @internal */
export const GROUP_SYNC_LEN = 332
/** The grace `CreateSync` stores when none is named (s). @internal */
export const DEFAULT_GROUP_SYNC_GRACE = 120
/** The longest grace (s). @internal */
export const MAX_GROUP_SYNC_GRACE = 3_600
/**
 * Records per `sync_group_records` page with the group's record lookup table (b2 §4: 56 records,
 * 62 locks, ~323k CU) and without one (~25, the 1,232-byte limit).
 * @internal
 */
export const SYNC_PAGE_RECORDS = 56
/** Records per page without a lookup table. @internal */
export const SYNC_PAGE_RECORDS_WITHOUT_TABLE = 25
/** `OBSERVE_GROUP_CHAINS_INLINE`: the chains `observe_group` lists inline (b2). @internal */
export const OBSERVE_GROUP_CHAINS_INLINE = 64
/** `OBSERVE_GROUP_CHAINS_PAGE`: the chains one `observe_group_chains` call returns. @internal */
export const OBSERVE_GROUP_CHAINS_PAGE = 120

/** `GroupSyncSlot.kind` (the last writer that began or superseded the session). @internal */
export const GROUP_SYNC_KINDS = {
  1: 'default',
  2: 'securitySchedule',
  3: 'securityNow',
  4: 'engine',
  5: 'reset',
  6: 'bucket',
  7: 'factory',
} as const

const GROUP_SYNC_DISCRIMINATOR = BorshAccountsCoder.accountDiscriminator('GroupSync')
/** `GroupSync.version` the program writes (`GROUP_SYNC_V`). */
const GROUP_SYNC_VERSION = 1

/** One session slot of a `GroupSync`: the group's records, or a named policy's. */
export type PoolGroupSyncSlot = {
  /** `'group'`, or the policy slot index (3 is SECURITY-only). */
  slot: 'group' | number
  /** The named policy whose records the slot pages (`null` for the group slot). */
  policy: string | null
  /** A session is open. */
  active: boolean
  /** The last writer that began or superseded it ({@link GROUP_SYNC_KINDS}), or its byte. */
  kind: (typeof GROUP_SYNC_KINDS)[keyof typeof GROUP_SYNC_KINDS] | number
  /** The session's epoch: a record stamped with it is synced. */
  epoch: number
  /** The policy-type bits it dirties, with {@link GROUP_SYNC_DIRTY_RESET} and {@link GROUP_SYNC_DIRTY_FACTORY}. */
  dirtyTypes: number
  /** From this unix time a record not stamped fails closed for the dirty types it supplies. */
  effectiveAt: bigint
  /** Records stamped in this epoch. */
  done: number
  /** Policy slots: the time an open reset applies at (`reset_at`); 0 otherwise. */
  resetAt: bigint
  /** Policy slots: the epoch of the Begin that brought the open reset (`reset_epoch`); 0 otherwise. */
  resetEpoch: number
}

/** A decoded `GroupSync` (b2, 332 B). */
export type PoolGroupSync = {
  address: string
  group: string
  /** The group pause (a fenced group's transfers fold it in). */
  paused: boolean
  /** The parity cutover. */
  parityCutover: boolean
  /** The BPS cap. */
  maxBpsFee: number
  /** The last epoch a Begin took. */
  epochCounter: number
  /** Grace of routine Begins, in seconds. */
  graceSecs: number
  /** The group's records' slot. */
  groupSlot: PoolGroupSyncSlot
  /** The four named-policy slots. */
  policySlots: PoolGroupSyncSlot[]
}

const slotOf = (
  s: Types['GroupSyncSlot'],
  slot: PoolGroupSyncSlot['slot'],
  policy: string | null,
  resetAt: bigint,
  resetEpoch: number,
): PoolGroupSyncSlot => ({
  slot,
  policy,
  active: s.active,
  kind: Object.entries(GROUP_SYNC_KINDS).find(([k]) => Number(k) === s.kind)?.[1] ?? s.kind,
  epoch: s.epoch,
  dirtyTypes: s.dirtyTypes,
  effectiveAt: toBigInt(s.effectiveAt),
  done: s.done,
  resetAt,
  resetEpoch,
})

/**
 * Decodes a `GroupSync` (owner checked by the caller): discriminator, length and version, then the
 * IDL type.
 * @throws {@link CCTDataDecodeError} on anything else
 * @internal
 */
export function decodePoolGroupSync(data: Buffer, address: string): PoolGroupSync {
  if (data.length < GROUP_SYNC_LEN || !data.subarray(0, 8).equals(GROUP_SYNC_DISCRIMINATOR))
    throw new CCTDataDecodeError(address, { context: { reason: 'not a GroupSync account' } })
  const s = poolGroupsCoder.types.decode<Types['GroupSync']>('GroupSync', data.subarray(8))
  if (s.version !== GROUP_SYNC_VERSION)
    throw new CCTDataDecodeError(address, {
      context: { reason: `GroupSync version ${s.version}, not ${GROUP_SYNC_VERSION}` },
    })
  return {
    address,
    group: s.group.toBase58(),
    paused: s.paused,
    parityCutover: s.parityCutover,
    maxBpsFee: s.maxBpsFee,
    epochCounter: s.epochCounter,
    graceSecs: s.graceSecs,
    groupSlot: slotOf(s.groupSlot, 'group', null, 0n, 0),
    policySlots: s.policySlots.map((p, i) =>
      slotOf(
        p.slot,
        i,
        p.slot.active ? p.policy.toBase58() : null,
        toBigInt(s.resetAt[i]!),
        s.resetEpoch[i]!,
      ),
    ),
  }
}

/** Whether a group is fenced (`GroupExt2i::fenced`: revision 1 and `GROUP_FENCED`). @internal */
export const isFencedGroup = (group: Pick<GroupAccount, 'ext'>): boolean =>
  (groupExt2i(group).fenceFlags & GROUP_FENCED) !== 0

/** The group's `GroupSync` as an account meta. @internal */
export const groupSyncMeta = (
  program: PublicKey,
  group: PublicKey,
  isWritable: boolean,
): AccountMeta => ({
  pubkey: poolGroupPdas.groupSync(program, group),
  isSigner: false,
  isWritable,
})

/**
 * The chain cap of a group (`require_chain_room`): 48 unfenced, 256 fenced.
 * @internal
 */
export const poolGroupChainCap = (fenced: boolean): number =>
  fenced ? MAX_FENCED_POOL_GROUP_CHAINS : MAX_ATOMIC_POOL_GROUP_CHAINS

/**
 * `require_chain_room` (b2 §5): an unfenced group or named policy holds at most 48 chains (the 49th
 * group chain needs the fence on a b2 program: `GroupFenceRequired`; before b2 `TooManyGroupChains`),
 * a fenced one 256.
 * @throws {@link CCTParamsInvalidError} naming the program error and the remedy
 * @internal
 */
export function requireChainRoom(
  operation: string,
  stage: PoolGroupProgramStage,
  fenced: boolean,
  chains: number,
  what: { kind: 'group' } | { kind: 'policy'; policyId: number },
): void {
  const cap = poolGroupChainCap(fenced)
  if (chains < cap) return
  const fenceFirst = !fenced && stageAtLeast(stage, '2i-b2')
  throw new CCTParamsInvalidError(
    operation,
    'remoteChainSelector',
    what.kind === 'group'
      ? fenceFirst
        ? `the pool group has ${chains} chains, the most an unfenced group holds (GroupFenceRequired): fence it first (setPoolGroupFence createSync, then enable), which lifts the cap to ${MAX_FENCED_POOL_GROUP_CHAINS}`
        : `the pool group has ${chains} chains, the most it can (TooManyGroupChains): remove one first`
      : `policy ${what.policyId} has ${chains} chain records, the most it can (TooManyPolicyChains)${fenceFirst ? `: fence the group first (setPoolGroupFence) to lift the cap to ${MAX_FENCED_POOL_GROUP_CHAINS}` : ''}`,
  )
}

/**
 * `require_binding_target_open` (b2 §4.6, review M1): once the paged binding `Finish` has started,
 * the record create and close sites refuse records of its target (`BindingFinishStarted`).
 * @param policyId - The written record's policy (`null`: a group chain record).
 * @throws {@link CCTParamsInvalidError} naming the remedy
 * @internal
 */
export function requireBindingTargetOpen(
  operation: string,
  group: Pick<GroupAccount, 'parity'>,
  policyId: number | null,
): void {
  const p = group.parity
  if (!p.bindingFinishStarted || !p.bindingActive) return
  const target = p.bindingTargetIsPolicy ? p.bindingTargetPolicy : null
  if (target !== policyId) return
  throw new CCTParamsInvalidError(
    operation,
    'remoteChainSelector',
    `the paged rate-limit binding Finish of ${policyId === null ? "the group's records" : `policy ${policyId}`} has started (BindingFinishStarted): its records are frozen until the last Finish page lands (setPoolGroupRateLimitDecimals finish); only the group owner may cancel it now`,
  )
}

/**
 * The `GroupSync` a record create or close site takes on a fenced group (the counter hook, review
 * M1: `[GroupSync]` first among the remaining accounts, writable); none on an unfenced one.
 * @internal
 */
export const counterHookMetas = (
  fenced: boolean,
  program: PublicKey,
  group: PublicKey,
): AccountMeta[] => (fenced ? [groupSyncMeta(program, group, true)] : [])

/**
 * The records a group-wide writer passes (b2 §1.1): an unfenced group's every record (the 2h
 * whole-set shape); a fenced group's `GroupSync` (writable) then the records the Begin pages at
 * once: all of them when they fit one instruction (at most 48: the session completes in the Begin's
 * transaction, nothing ever closes), none above (O(1) Begin; `paged`: the pages follow).
 * @internal
 */
export function fencedRecordMetas(
  fenced: boolean,
  program: PublicKey,
  group: PublicKey,
  records: readonly AccountMeta[],
): { metas: AccountMeta[]; paged: boolean } {
  if (!fenced) return { metas: [...records], paged: false }
  const inline = records.length <= MAX_ATOMIC_POOL_GROUP_CHAINS
  return {
    metas: [groupSyncMeta(program, group, true), ...(inline ? records : [])],
    paged: !inline,
  }
}

/**
 * The records an O(1) group-level writer passes (b2 W1, W2, W10: the pause, the cap, the
 * cutover): every record on an unfenced group, only the `GroupSync` (writable) on a fenced one.
 * @internal
 */
export const flagWriterMetas = (
  fenced: boolean,
  program: PublicKey,
  group: PublicKey,
  records: readonly AccountMeta[],
): AccountMeta[] => (fenced ? [groupSyncMeta(program, group, true)] : [...records])

// ─── the session rules (`btp/group_sync.rs`) ────────────────────────────────────────────────────

/** The policy-type bit of a type (`PolicyType::bit`). @internal */
export const groupSyncTypeBit = (type: LaneRecordType): number => typeBit(type)

/**
 * `record_stale`: whether a record not stamped in the slot's epoch fails closed for what it
 * supplies, from `effective_at` (a transfer's view).
 * @internal
 */
export function groupSyncRecordStale(
  slot: PoolGroupSyncSlot,
  now: bigint,
  syncedEpoch: number,
  inherits: number,
  supplies: number,
  factoryRead: boolean,
): boolean {
  if (!slot.active || now < slot.effectiveAt || syncedEpoch === slot.epoch) return false
  const dirty = slot.dirtyTypes
  return (
    (inherits & supplies & dirty & DIRTY_TYPE_BITS) !== 0 ||
    ((dirty & GROUP_SYNC_DIRTY_RESET) !== 0 && (supplies & typeBit('security')) !== 0) ||
    ((dirty & GROUP_SYNC_DIRTY_FACTORY) !== 0 && factoryRead)
  )
}

/**
 * `record_security_stale` (`sync_group_ccvs` / `sync_policy_ccvs`, review m7): a record a session
 * will rewrite for SECURITY, whatever `effective_at`.
 * @internal
 */
export function groupSyncRecordSecurityStale(
  slot: PoolGroupSyncSlot,
  syncedEpoch: number,
  inherits: number,
): boolean {
  const security = typeBit('security')
  return (
    slot.active &&
    syncedEpoch !== slot.epoch &&
    ((inherits & slot.dirtyTypes & security) !== 0 ||
      (slot.dirtyTypes & GROUP_SYNC_DIRTY_RESET) !== 0)
  )
}

/**
 * The CCV crank's record rule (`sync_group_ccvs` / `sync_policy_ccvs` on a fenced group,
 * `require_security_synced`): whether the program refuses the record (`GroupSyncPending`), so its
 * page must go first. At `224494d` this is `record_security_stale` (every record not stamped in the
 * open epoch while SECURITY or a reset is dirty); the b3a follow-up (`fe831ec`, not merged) changes
 * it to `security_write_pending`. The one function to swap at the reconcile.
 * @internal
 */
export const ccvCrankRecordRefused = (
  slot: PoolGroupSyncSlot,
  syncedEpoch: number,
  inherits: number,
): boolean => groupSyncRecordSecurityStale(slot, syncedEpoch, inherits)

/** `reset_pending`: the open reset has not reached the record (`synced_epoch < reset_epoch`). @internal */
export const groupSyncResetPending = (slot: PoolGroupSyncSlot, syncedEpoch: number): boolean =>
  slot.active && (slot.dirtyTypes & GROUP_SYNC_DIRTY_RESET) !== 0 && syncedEpoch < slot.resetEpoch

/** `copy_pending`: a follower of `typeBit` the open session has not copied to yet. @internal */
export const groupSyncCopyPending = (
  slot: PoolGroupSyncSlot,
  syncedEpoch: number,
  inherits: boolean,
  bit: number,
): boolean => inherits && slot.active && (slot.dirtyTypes & bit) !== 0 && syncedEpoch !== slot.epoch

/**
 * `security_write_pending`: a per-record SECURITY write on a named record is refused
 * (`GroupSyncPending`) while the record is owed the reset or, as a follower, the SECURITY copy. The
 * same rule refuses a record passed to `sync_member_ccvs` (`SecurityOwed`).
 * @internal
 */
export const groupSyncSecurityWritePending = (
  slot: PoolGroupSyncSlot,
  syncedEpoch: number,
  inheritsSecurity: boolean,
): boolean =>
  groupSyncResetPending(slot, syncedEpoch) ||
  groupSyncCopyPending(slot, syncedEpoch, inheritsSecurity, typeBit('security'))

/** `dirties_security`: a session that dirties SECURITY or resets it. @internal */
export const groupSyncDirtiesSecurity = (dirty: number): boolean =>
  (dirty & (typeBit('security') | GROUP_SYNC_DIRTY_RESET)) !== 0

/** The open session of the group's records (`policy` null) or of a named policy. @internal */
export function groupSyncOpenSlot(
  sync: PoolGroupSync,
  policy: PublicKey | string | null,
): PoolGroupSyncSlot | undefined {
  if (policy === null) return sync.groupSlot.active ? sync.groupSlot : undefined
  const key = typeof policy === 'string' ? policy : policy.toBase58()
  return sync.policySlots.find((s) => s.active && s.policy === key)
}

/**
 * `choose_slot`: the slot a Begin on `policy` (`null`: the group's records) dirtying `dirty` uses,
 * or `'inProgress'` (`GroupSyncInProgress`: every free slot is taken, slot 3 only for SECURITY).
 * Also `'inProgress'` for a reset Begin while the policy's reset is still open (b2 fix round 3: one
 * reset per session).
 * @internal
 */
export function groupSyncSlotFor(
  sync: PoolGroupSync,
  policy: PublicKey | null,
  dirty: number,
): 'group' | number | 'inProgress' {
  if (policy === null) return 'group'
  const open = groupSyncOpenSlot(sync, policy)
  if (open)
    return (dirty & GROUP_SYNC_DIRTY_RESET) !== 0 &&
      (open.dirtyTypes & GROUP_SYNC_DIRTY_RESET) !== 0
      ? 'inProgress'
      : (open.slot as number)
  const security = (dirty & (typeBit('security') | GROUP_SYNC_DIRTY_RESET)) !== 0
  const free = sync.policySlots.findIndex(
    (s, at) => !s.active && (at !== GROUP_SYNC_SECURITY_SLOT || security),
  )
  return free < 0 || free >= GROUP_SYNC_POLICY_SLOTS ? 'inProgress' : free
}

/** One record a page may stamp: its address and the epoch it was last stamped with. @internal */
export type GroupSyncRecordStamp = {
  address: PublicKey
  syncedEpoch: number
  /** The record's six-type `inherits_default` (`inherits_v2`); 0 when unknown. */
  inherits?: number
}

/**
 * The records of an open session not stamped yet, in pages of `perPage` (permissionless
 * `sync_group_records`; a stamped record is skipped by the program, so a duplicate changes
 * nothing).
 * @internal
 */
export function groupSyncPages(
  slot: PoolGroupSyncSlot,
  records: readonly GroupSyncRecordStamp[],
  perPage: number,
): PublicKey[][] {
  if (!slot.active) return []
  const due = records.filter((r) => r.syncedEpoch !== slot.epoch).map((r) => r.address)
  const pages: PublicKey[][] = []
  for (let i = 0; i < due.length; i += perPage) pages.push(due.slice(i, i + perPage))
  return pages
}

/**
 * `SyncView::fold`: a fenced record as transfers read it (the group's pause and cutover OR-ed in,
 * the cap replaced by the fence's).
 * @internal
 */
export function foldGroupSync<
  R extends {
    groupPaused: boolean
    parityCutover: boolean
    maxBpsFee: number
    maxBpsFeeSet: boolean
  },
>(record: R, sync: Pick<PoolGroupSync, 'paused' | 'parityCutover' | 'maxBpsFee'>): R {
  return {
    ...record,
    groupPaused: record.groupPaused || sync.paused,
    parityCutover: record.parityCutover || sync.parityCutover,
    maxBpsFee: sync.maxBpsFee,
    maxBpsFeeSet: true,
  }
}

/** `sync_group_records`'s Anchor discriminator. */
const SYNC_GROUP_RECORDS_DISCRIMINATOR = Buffer.from(
  sha256(toUtf8Bytes('global:sync_group_records')).slice(2, 18),
  'hex',
)

/** Whether `ix` is a `sync_group_records` page (2i b2). @internal */
export const isSyncGroupRecordsInstruction = (ix: { data: Buffer }): boolean =>
  ix.data.subarray(0, 8).equals(SYNC_GROUP_RECORDS_DISCRIMINATOR)

/** The `GroupSync` key as base58, for account maps. @internal */
export const groupSyncAddress = (program: PublicKey, group: PublicKey): string =>
  poolGroupPdas.groupSync(program, group).toBase58()

/** A `Buffer` of the IDL `GroupSync` (tests and fixtures), discriminator included. @internal */
export function encodePoolGroupSync(sync: Types['GroupSync']): Buffer {
  const body = poolGroupsCoder.types.encode('GroupSync', sync)
  const out = Buffer.alloc(GROUP_SYNC_LEN)
  GROUP_SYNC_DISCRIMINATOR.copy(out, 0)
  Buffer.from(body).copy(out, 8)
  return out
}

/** The group key a `GroupSync` belongs to, at its fixed offset (discriminator, version, bump). @internal */
export const groupSyncGroupOf = (data: Buffer): PublicKey => new PublicKey(data.subarray(10, 42))
