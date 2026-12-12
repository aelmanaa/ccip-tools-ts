/**
 * Decoders and PDA derivations for the accounts of the Solana pool-groups program (the
 * `burnmint_token_pool 2.1.0` fork, IDL `pool-groups-19508f7`, program 2i-d; stage 2h).
 *
 * The IDL accounts decode with the vendored IDL coder. `GroupMember`, `GroupRegistry`, the
 * `ChainConfigV2` tail and the `State` pause tail are not IDL accounts and are decoded by hand, with
 * offsets after the 8-byte discriminator taken from the program's `state.rs` and `groups.rs`. Every
 * decoder throws `CCTDataDecodeError` on bytes the program would not have written.
 *
 * Reads cover every account version a 2h program holds (back-compat B): `Group` 1-3 through
 * {@link GROUP_LAYOUTS}, records 1-2 (a version-1 record reads its 2h fields as unset), lane tails
 * at revision 0 (2g) and 1 (2h, with the `inline_hook` trailer).
 *
 * @packageDocumentation
 */

import { Buffer } from 'buffer'

import { type IdlAccounts, type IdlTypes, BN, BorshAccountsCoder } from '@coral-xyz/anchor'
import { PublicKey } from '@solana/web3.js'
import { getBytes, sha256, toUtf8Bytes } from 'ethers'

import type { LaneRecordType, TokenTransferFeeConfig } from '../../../chain.ts'
import { sizedCoder } from '../../../solana/coder.ts'
import {
  type BurnmintTokenPoolGroups,
  IDL as POOL_GROUPS_BURN_MINT_IDL,
} from '../../../solana/idl/pool-groups-f227fc7/BURN_MINT_TOKEN_POOL.ts'
import { LANE_DRIVEN_MARKER, LANE_LINKED_MARKER } from '../../../solana/pool-group-hook.ts'
import { toLeArray } from '../../../utils.ts'
import { CCTDataDecodeError } from '../../errors.ts'
import type { PoolDataFormat } from '../../multi-token-pool.ts'
import { decodeHookConfig, decodeTypeBits, deriveV1Inherits, expandV1Classes } from './decode.ts'
import { type PoolGroupProgramStage, stageAtLeast } from './program.ts'
import type { PoolGroupHookConfig, PoolGroupPolicyClass } from './types.ts'

type Types = IdlTypes<BurnmintTokenPoolGroups>

/** `keys`, each once, in first-seen order. @internal */
export const uniqueKeys = (keys: readonly PublicKey[]): PublicKey[] => [
  ...new Map(keys.map((k) => [k.toBase58(), k])).values(),
]

/** Borsh coder of the pool-groups program's IDL. @internal */
export const poolGroupsCoder = sizedCoder(POOL_GROUPS_BURN_MINT_IDL)

/**
 * The Anchor discriminator of a pool-program instruction (`sha256("global:<snake_name>")[..8]`, as
 * the coder derives it), hex: the one place the SDK matches instructions by discriminator alone
 * (data of any length, args not decoded).
 * @internal
 */
export const poolGroupInstructionDiscriminator = (snakeName: string): string =>
  sha256(toUtf8Bytes(`global:${snakeName}`)).slice(2, 18)

/** Whether `ix` carries one of `discriminators` ({@link poolGroupInstructionDiscriminator}). @internal */
export const poolGroupInstructionIn = (
  ix: { data: Buffer | Uint8Array },
  discriminators: ReadonlySet<string>,
): boolean => discriminators.has(Buffer.from(ix.data.subarray(0, 8)).toString('hex'))

// the lane markers live in core, which detects a pool-group lane without the cct code
export { LANE_DRIVEN_MARKER, LANE_LINKED_MARKER } from '../../../solana/pool-group-hook.ts'

// `ChainConfig::INIT_SPACE`: RemoteConfig (pool vec prefix 4, token RemoteAddress 4 + 64, decimals 1)
// and two RateLimitTokenBucket (tokens 8, last_updated 8, cfg: enabled 1, capacity 8, rate 8)
const CHAIN_CONFIG_INIT_SPACE = 4 + 4 + 64 + 1 + 2 * (8 + 8 + 17)
/** Bytes of a `GroupChainPolicy` before its subset bitmap (`GROUP_CHAIN_POLICY_FIXED_LEN`). @internal */
export const GROUP_CHAIN_POLICY_FIXED_LEN = 2074
/**
 * `POLICY_CHAIN_RECORD_FIXED_LEN` (b1): a named policy's chain record's subset bitmap starts here.
 * @internal
 */
export const POLICY_CHAIN_RECORD_FIXED_LEN = 2117

// `GroupMember` and `GroupRegistry` are not IDL accounts; their discriminators are Anchor's
const GROUP_MEMBER_DISCRIMINATOR = BorshAccountsCoder.accountDiscriminator('GroupMember')
const GROUP_REGISTRY_DISCRIMINATOR = BorshAccountsCoder.accountDiscriminator('GroupRegistry')
const CHAIN_CONFIG_V2_DISCRIMINATOR = BorshAccountsCoder.accountDiscriminator('ChainConfigV2')
/** `GROUP_REGISTRY_V1_LEN` (`bm/state.rs`): every registry `join_group` creates. @internal */
export const GROUP_REGISTRY_V1_LEN = 8 + 1 + 1 + 32 + 4 + 4 + 4 + 28
/** `GROUP_REGISTRY_V2_LEN`: version 1 plus `fee_token_count` and `fee_tokens[4]` (`set_group_fee_tokens`). @internal */
export const GROUP_REGISTRY_V2_LEN = GROUP_REGISTRY_V1_LEN + 1 + 4 * 32
/** `MAX_GROUP_FEE_TOKENS` (`bm/state.rs`): fee tokens a group lists besides each member's own mint. @internal */
export const MAX_POOL_GROUP_FEE_TOKENS = 4
/** `MAX_GROUP_FEE_TOKENS` of a 2i program (a14): a version-3 registry lists up to 12. @internal */
export const MAX_POOL_GROUP_FEE_TOKENS_2I = 12
/** `GROUP_REGISTRY_V3_LEN` (2i a14, 467 B): version 1 plus 12 fee tokens. @internal */
export const GROUP_REGISTRY_V3_LEN = GROUP_REGISTRY_V1_LEN + 1 + 12 * 32
const CHAIN_CONFIG_V2_STANDARD = 1
/** The mint's offset in a `ChainConfigV2` (discriminator, bump, version, selector): the memcmp of a mint's lanes. @internal */
export const CHAIN_CONFIG_V2_MINT_AT = 8 + 1 + 1 + 8
const CHAIN_CONFIG_V2_WITH_EXT = 2

/** One policy class (`POOL_GROUP_POLICY_CLASSES` is the program's index order). @internal */
export type PoolGroupClass = PoolGroupPolicyClass

/** Where a lane reads one class from (`ClassSource`). @internal */
export type PoolGroupClassSourceByte =
  | { kind: 'inline' }
  | { kind: 'default' }
  | { kind: 'policy'; slot: 0 | 1 | 2 | 3 | 4 | 5 }

/** The lane kind a `ChainConfig` marker declares. @internal */
export type PoolGroupLaneMarker = 'standard' | 'linked' | 'driven'

/** A decoded `ChainConfigV2Ext` (the tail of a version-2 `ChainConfigV2`). @internal */
export type PoolGroupLaneExt = {
  /**
   * The tail revision (2h `ext_revision`): 0 for a lane written before 2h (the 2g rules), 1 once
   * `migrate_lanes` or a 2h link wrote it.
   */
  extRevision: number
  /**
   * Per policy type: where the lane reads it from. Revision 0 derives RemotePool from CONNECTION
   * and DestOverhead from FEE (`type_source_byte`).
   */
  typeSource: Record<LaneRecordType, PoolGroupClassSourceByte>
  /**
   * Revision 1, while RemotePool is inline: the record whose pools the lane trusts besides its own
   * (`trusted_pools_source`); `null` for none, and always on revision 0.
   */
  trustedPoolsSource: Exclude<PoolGroupClassSourceByte, { kind: 'inline' }> | null
  /** Bit `i`: own pool `i` may send legacy pool data (`own_pool_legacy`; revision 1). */
  ownPoolLegacy: number
  /** Bit `i`: own pool `i` was copied from the CONNECTION record by `migrate_lanes` (`own_pool_copied`). */
  ownPoolCopied: number
  /** The binding session that last counted this lane (`rate_limit_proof_session`). */
  rateLimitProofSession: number
  /** `materialize_group_lanes` created the lane's FTF override, paid by the lane's payer. */
  ftfOverridePaidByLane: boolean
  /**
   * This hand-linked lane is counted in its mint's `State` tail `linkedLaneCount` (2h group 3
   * `member_counted`: set by `link_lanes`, `init_group_lanes` and `bind_group_member`, cleared by
   * `unlink_lanes`). A bound member's uncounted hand-linked lane fails closed (`MemberLaneNotCounted`).
   */
  memberCounted: boolean
  /** Revision 1: the hooks of the lane's inline SECURITY (the trailer's `inline_hook`); `null` for none. */
  inlineHook: PoolGroupHookConfig | null
  /** 2i (`assignment_epoch`, b1): the member assignment epoch the lane copied its slots under; 0 = none. */
  assignmentEpoch: number
  /** 2i `lane_flags` ({@link LANE_FLAG_RATE_LIMIT_SYNCED} and the others); 0 on every 2h lane. */
  laneFlags: number
  /** 2i P-H: the flags of the inline hook (`HOOK_FLAG_*`, the external blocklist bits). */
  inlineHookFlags: number
  /** 2i P-H a17: the UID factory generation the lane's UID was proved at; 0 = not verified. */
  uidFactoryGeneration: number
  /** 2i b1: bit `t` = policy type `t` follows the member's assignment. */
  memberTypes: number
  /**
   * 2i P-G a4: until this unix time a non-owner cannot move SECURITY from inline back to a record
   * (`ccv_inline_locked_until`, revision 2; 0 = no lock). Survives unlink.
   */
  ccvInlineLockedUntil: bigint
  /** The `Group` account, or `null` for a lane with only its own pool-data settings. */
  poolGroupAddress: string | null
  /** Per class, in `POOL_GROUP_POLICY_CLASSES` order. */
  classSource: Record<PoolGroupClass, PoolGroupClassSourceByte>
  /** Named policy accounts by slot (6 on a revision-2 lane, else 4); `null` for an empty slot. */
  policySlots: (string | null)[]
  pausedOutbound: boolean
  pausedInbound: boolean
  /** The lane's own format, used when `CONNECTION` is inline. */
  poolDataFormat: PoolDataFormat
  ccvEpoch: bigint
  groupDriven: boolean
  memberIndex: number
  /** Factory UID as `0x` hex, or `null`. */
  uid: string | null
  ccvPending: { outbound: string[]; inbound: string[]; epoch: bigint; activatesAt: bigint } | null
}

/**
 * The 2i lane fields of a lane no 2i writer touched (zero on every 2h lane; the program's
 * `LANE_EXT_2I_NONE` plus the zero carves): zero is the 2h behaviour.
 * @internal
 */
export const LANE_EXT_2I_UNSET = {
  assignmentEpoch: 0,
  laneFlags: 0,
  inlineHookFlags: 0,
  uidFactoryGeneration: 0,
  memberTypes: 0,
  ccvInlineLockedUntil: 0n,
} as const satisfies Partial<PoolGroupLaneExt>

/** A decoded `ChainConfigV2` with its tail. @internal */
export type PoolGroupChainConfigV2 = {
  version: number
  remoteChainSelector: bigint
  mint: string
  /** The body's `allowed_finality_config`: the lane's inline CONNECTION. */
  allowedFinality: { flags: number; blockDepth: number }
  /** The body's `token_transfer_fee_config`: the lane's inline FEE and DestOverhead fields. */
  fee: TokenTransferFeeConfig
  /** The body's base CCV lists: on a lane with SECURITY from a policy, its synced copy. */
  ccvs: { outbound: string[]; inbound: string[] }
  /**
   * The body's threshold CCVs: required above `amount` (`CCVConfig.threshold_*`). A sync from a
   * group or named record clears them (`sync_ccvs`, groups.rs:746-757).
   */
  thresholds: { amount: bigint; outbound: string[]; inbound: string[] }
  /** `null` on version 1 (no tail). */
  ext: PoolGroupLaneExt | null
}

/** A decoded `GroupMember`. @internal */
export type PoolGroupMemberAccount = {
  version: number
  poolGroupAddress: string
  mint: string
  memberIndex: number
  laneCount: number
  rentReceiver: string
  remoteTokens: { remoteChainSelectors: bigint[]; token: Buffer; decimals: number }[]
  lanePayers: { remoteChainSelector: bigint; payer: string }[]
  /**
   * 2i b1 (`MemberExt2i`, version 2): the member's source per policy type, in `PolicyType` order
   * (CONNECTION, FEE, RATE_LIMIT, SECURITY, REMOTE_POOL, DEST_OVERHEAD): `null` for the group's
   * own records, else the named policy id (stored as `id + 1`). All `null` on version 1.
   */
  policyIds: (number | null)[]
  /** b1: the member's assignment epoch (0: never assigned). */
  assignmentEpoch: number
  /** b1: an upper bound of its CONNECTION policy's records whose subset holds its bit. */
  connectionSubsetCount: number
}

/** `MemberExt2i::LEN`. @internal */
export const MEMBER_EXT_2I_LEN = 32

/** A decoded `GroupRegistry` (version 1, 82 bytes; or version 2, 211 bytes with the fee tokens). @internal */
export type PoolGroupRegistryAccount = {
  /** 1, 2 (2h: 4 fee tokens) or 3 (2i a14: 12 fee tokens). */
  version: 1 | 2 | 3
  poolGroupAddress: string
  nextMemberIndex: number
  memberCount: number
  /**
   * Members whose `State` tail is bound to the group (`join_group` on 2h, `bind_group_member`);
   * `set_parity_cutover` needs it to equal `memberCount`. 0 on every registry written before 2h
   * group 3 (the bytes were `reserved`).
   */
  boundMemberCount: number
  /**
   * The group's listed fee tokens in list order (`GroupRegistryFeeTokens::list`: the first
   * `min(fee_token_count, 4)` entries, 12 on version 3); empty on version 1.
   */
  feeTokens: string[]
}

/** IDL-decoded `GroupChainPolicy`. @internal */
export type GroupChainPolicyAccount = IdlAccounts<BurnmintTokenPoolGroups>['groupChainPolicy']
/** IDL-decoded `PolicyChainRecord`. @internal */
export type PolicyChainRecordAccount = IdlAccounts<BurnmintTokenPoolGroups>['policyChainRecord']

/** Bounds-checked little-endian Borsh reader over one account. */
class Cursor {
  offset: number
  private readonly data: Buffer
  private readonly account: string
  constructor(data: Buffer, account: string, offset: number) {
    this.data = data
    this.account = account
    this.offset = offset
  }
  private take(n: number): Buffer {
    if (this.offset + n > this.data.length) this.fail(`truncated at byte ${this.offset}`)
    const out = this.data.subarray(this.offset, this.offset + n)
    this.offset += n
    return out
  }
  fail(reason: string): never {
    throw new CCTDataDecodeError(this.account, { context: { reason } })
  }
  u8 = () => this.take(1).readUInt8(0)
  u16 = () => this.take(2).readUInt16LE(0)
  u32 = () => this.take(4).readUInt32LE(0)
  u64 = () => this.take(8).readBigUInt64LE(0)
  i64 = () => this.take(8).readBigInt64LE(0)
  bool = (): boolean => {
    const b = this.u8()
    if (b > 1) this.fail(`invalid bool ${b} at byte ${this.offset - 1}`)
    return b === 1
  }
  pubkey = () => new PublicKey(this.take(32)).toBase58()
  bytes = (n: number) => Buffer.from(this.take(n))
  vec = <T>(item: () => T): T[] => Array.from({ length: this.u32() }, item)
  option = <T>(item: () => T): T | null => (this.bool() ? item() : null)
  /** Throws unless every byte was consumed. */
  end(): void {
    if (this.offset !== this.data.length)
      this.fail(`length ${this.data.length}, expected ${this.offset}`)
  }
}

const DEFAULT_KEY = PublicKey.default.toBase58()

/**
 * Highest account versions the 2h program writes (`MAX_*_V`): a higher one is an SDK older than the
 * program, refused as `CCTDataDecodeError`.
 * @internal
 */
export const POOL_GROUP_MAX_ACCOUNT_VERSION = {
  group: 3,
  groupChainPolicy: 2,
  policy: 2,
  policyChainRecord: 2,
} as const

const POLICY_SLOTS = [0, 1, 2, 3, 4, 5] as const

/** `FIXED_NAMED_POLICY_SLOTS`: the slots of every revision; 4 and 5 need revision 2 (2i a15). */
const FIXED_POLICY_SLOTS = 4

/**
 * A stored `ClassSource` byte (0 inline, 1 the group default, `2 + slot` a named slot, slots 4-5 on
 * a revision-2 lane only), or `undefined` when the program would refuse it.
 * @internal
 */
export function classSourceByte(byte: number): PoolGroupClassSourceByte | undefined {
  if (byte === 0) return { kind: 'inline' }
  if (byte === 1) return { kind: 'default' }
  const slot = POLICY_SLOTS[byte - 2]
  return slot === undefined ? undefined : { kind: 'policy', slot }
}

function classSourceOf(cursor: Cursor): PoolGroupClassSourceByte {
  const byte = cursor.u8()
  return classSourceByte(byte) ?? cursor.fail(`invalid class source ${byte}`)
}

/** `LANE_EXT_REVISION_2H`: the tail revision 2h writers and `migrate_lanes` write. */
const LANE_EXT_REVISION_2H = 1
/** `LANE_EXT_REVISION_2I`: the revision that adds `LaneExt2i` after the revision-1 trailer. */
const LANE_EXT_REVISION_2I = 2

/** `lane_flags` bit 0 (`LANE_FLAG_DRIVER`, b1): the lane's CONNECTION record admits it. @internal */
export const LANE_FLAG_DRIVER = 1 << 0
/** `lane_flags` bit 1 (`LANE_FLAG_CCV_FROM_MINT`, b3a). @internal */
export const LANE_FLAG_CCV_FROM_MINT = 1 << 1
/**
 * `lane_flags` bit 2 (`LANE_FLAG_RATE_LIMIT_SYNCED`, 2i P-T a18): the lane's group buckets store the
 * config they last applied and follow the EVM refill rule; clear = the 2h rule (no refill on a
 * record edit) until `stamp_lane_rate_limits` stamps it. @internal
 */
export const LANE_FLAG_RATE_LIMIT_SYNCED = 1 << 2

/**
 * Reads the fixed tail fields 2h carved from 2g's `reserved[27]` (`ChainConfigV2Ext`), in order:
 * `ext_revision`, `type_source_ext[2]`, `trusted_pools_source`, `own_pool_legacy`,
 * `rate_limit_proof_session`, `own_pool_copied`, `ftf_override_paid_by_lane`, group 3's
 * `member_counted`, then 2i's carves of `reserved[9]` (`assignment_epoch`, `lane_flags`,
 * `inline_hook_flags`, `uid_factory_generation`, `member_types`, `reserved[1]`;
 * `btp/groups.rs:1650-1715` at `6b40498`).
 */
function laneTailCarved(c: Cursor) {
  const extRevision = c.u8()
  const typeSourceExt: [number, number] = [c.u8(), c.u8()]
  const trustedPoolsSource = c.u8()
  const ownPoolLegacy = c.u32()
  const rateLimitProofSession = c.u32()
  const ownPoolCopied = c.u32()
  const ftf = c.u8()
  if (ftf > 1) c.fail(`invalid bool ${ftf} (ftf_override_paid_by_lane)`)
  const counted = c.u8()
  if (counted > 1) c.fail(`invalid bool ${counted} (member_counted)`)
  // 2i carves (design 26 §8.5): zero on every 2h lane, and zero is the 2h behaviour
  const assignmentEpoch = c.u32()
  const laneFlags = c.u8()
  const inlineHookFlags = c.u8()
  const uidFactoryGeneration = c.u8()
  const memberTypes = c.u8()
  c.bytes(LANE_TAIL_RESERVED)
  return {
    assignmentEpoch,
    laneFlags,
    inlineHookFlags,
    uidFactoryGeneration,
    memberTypes,
    extRevision,
    typeSourceExt,
    trustedPoolsSource,
    ownPoolLegacy,
    rateLimitProofSession,
    ownPoolCopied,
    ftfOverridePaidByLane: ftf === 1,
    memberCounted: counted === 1,
  }
}

/** `ChainConfigV2Ext.reserved` after the 2i carves (`assignment_epoch` .. `member_types`). */
const LANE_TAIL_RESERVED = 1

/** A Borsh `HookConfig` (the lane trailer's `inline_hook`), as the IDL decodes it. */
function hookConfigOf(c: Cursor) {
  const key = () => new PublicKey(c.bytes(32))
  return {
    allowlist: c.option(key),
    blocklist: c.option(key),
    policyEngine: c.option(() => ({
      program: key(),
      staticAccounts: c.vec(key),
      writableStatics: c.u8(),
      onSend: c.bool(),
      onReceive: c.bool(),
    })),
  }
}

/** The part of a decoded `ChainConfig` its length depends on. @internal */
export type ChainConfigPools = {
  remote: { poolAddresses: readonly { address: { length: number } }[] }
}

/**
 * `ChainConfig::standard_len`: what every writer allocates for an unmarked burn-mint or
 * lock-release lane (`init_chain_remote_config`, `edit_chain_remote_config`,
 * `append_remote_pool_addresses`).
 * @internal
 */
export function chainConfigStandardLen(base: ChainConfigPools): number {
  return (
    8 +
    CHAIN_CONFIG_INIT_SPACE +
    base.remote.poolAddresses.reduce((sum, pool) => sum + 4 + pool.address.length, 0)
  )
}

/**
 * Reads the lane kind from a `ChainConfig` account: a marker sits right after the standard length
 * (`ChainConfig::standard_len`) of a linked or group-driven lane. Like the program, any other length
 * or trailing bytes read as a standard lane.
 *
 * @param data - Raw `ChainConfig` account data.
 * @param base - The account's decoded `base`, for its remote pool lengths.
 * @returns The lane kind.
 * @internal
 */
export function decodePoolGroupLaneMarker(
  data: Buffer,
  base: ChainConfigPools,
): PoolGroupLaneMarker {
  const len = chainConfigStandardLen(base)
  if (data.length !== len + 8) return 'standard'
  const marker = data.subarray(len)
  if (marker.equals(LANE_LINKED_MARKER)) return 'linked'
  if (marker.equals(LANE_DRIVEN_MARKER)) return 'driven'
  return 'standard'
}

/**
 * Decodes a `ChainConfigV2` with its tail. Version 1 is the body alone at its exact length;
 * version 2 is the body followed by a `ChainConfigV2Ext`, then, at tail revision 1 (2h), the
 * `ChainConfigV2ExtTrailer` (`inline_hook: Option<HookConfig>`, 1-235 bytes), at the exact length
 * `LaneConfigV2::store` writes.
 *
 * @param data - Raw `ChainConfigV2` account data.
 * @param account - Its address, for errors.
 * @returns The lane's selector, mint and tail.
 * @throws {@link CCTDataDecodeError} if the discriminator, version or length is not one the
 *   program writes
 * @internal
 */
export function decodePoolGroupChainConfigV2(
  data: Buffer,
  account: string,
): PoolGroupChainConfigV2 {
  const c = new Cursor(data, account, 0)
  if (!data.subarray(0, 8).equals(CHAIN_CONFIG_V2_DISCRIMINATOR))
    c.fail('not a ChainConfigV2 account')
  c.offset = 8
  c.u8() // bump
  const version = c.u8()
  const remoteChainSelector = c.u64()
  const mint = c.pubkey()
  // allowed_finality_config: the lane's inline CONNECTION
  const allowedFinality = { flags: c.u16(), blockDepth: c.u16() }
  // token_transfer_fee_config: the lane's inline FEE and DestOverhead fields
  const fee: TokenTransferFeeConfig = {
    destGasOverhead: c.u32(),
    destBytesOverhead: c.u32(),
    finalityFeeUSDCents: c.u32(),
    fastFinalityFeeUSDCents: c.u32(),
    finalityTransferFeeBps: c.u16(),
    fastFinalityTransferFeeBps: c.u16(),
    isEnabled: c.bool(),
  }
  const thresholdAmount = c.u64()
  const outbound = c.vec(c.pubkey)
  const thresholdOutbound = c.vec(c.pubkey)
  const inbound = c.vec(c.pubkey)
  const thresholdInbound = c.vec(c.pubkey)
  const ccvs = { outbound, inbound }
  const thresholds = {
    amount: thresholdAmount,
    outbound: thresholdOutbound,
    inbound: thresholdInbound,
  }
  if (version === CHAIN_CONFIG_V2_STANDARD) {
    c.end()
    return {
      version,
      remoteChainSelector,
      mint,
      allowedFinality,
      fee,
      ccvs,
      thresholds,
      ext: null,
    }
  }
  if (version !== CHAIN_CONFIG_V2_WITH_EXT) c.fail(`unknown ChainConfigV2 version ${version}`)
  const group = c.pubkey()
  const classSource: Record<PoolGroupClass, PoolGroupClassSourceByte> = {
    connection: classSourceOf(c),
    fee: classSourceOf(c),
    rateLimit: classSourceOf(c),
    security: classSourceOf(c),
  }
  const policySlots = Array.from({ length: 4 }, () => {
    const key = c.pubkey()
    return key === DEFAULT_KEY ? null : key
  })
  const pausedOutbound = c.bool()
  const pausedInbound = c.bool()
  const format = c.u8()
  if (format > 1) c.fail(`invalid pool data format ${format}`)
  const ccvEpoch = c.u64()
  const groupDriven = c.bool()
  const memberIndex = c.u32()
  const carved = laneTailCarved(c)
  const uid = c.option(() => `0x${c.bytes(32).toString('hex')}`)
  const ccvPending = c.option(() => ({
    outbound: c.vec(c.pubkey),
    inbound: c.vec(c.pubkey),
    epoch: c.u64(),
    activatesAt: c.i64(),
  }))
  // a revision this SDK does not know is a newer program's layout: never guess its fields
  if (carved.extRevision > LANE_EXT_REVISION_2I)
    c.fail(
      `tail revision ${carved.extRevision} is newer than this SDK (revision ${LANE_EXT_REVISION_2I})`,
    )
  const revised = carved.extRevision >= LANE_EXT_REVISION_2H
  const is2i = carved.extRevision === LANE_EXT_REVISION_2I
  // the trailer follows from revision 1 (`LaneConfigV2::decode`); a revision-0 lane ends here
  const inlineHook = revised ? c.option(() => hookConfigOf(c)) : null
  // revision 2 (2i): `LaneExt2i` after the trailer (slots 4-5, the a4 lock, reserved[24])
  const ext2i = is2i
    ? (() => {
        const extra = [c.pubkey(), c.pubkey()]
        const lockedUntil = c.i64()
        c.bytes(24)
        return { extra, lockedUntil }
      })()
    : null
  c.end()
  // slots 4-5 exist only at revision 2 (`ClassSource::decode` then `type_source` refuses them below)
  const usesExtraSlot = (b: PoolGroupClassSourceByte) =>
    b.kind === 'policy' && b.slot >= FIXED_POLICY_SLOTS
  if (!is2i && Object.values(classSource).some(usesExtraSlot))
    c.fail(`named slot 4-5 on a revision-${carved.extRevision} lane (InvalidClassSource)`)
  if (ext2i) policySlots.push(...ext2i.extra.map((key) => (key === DEFAULT_KEY ? null : key)))
  const extSource = (byte: number): PoolGroupClassSourceByte => {
    const source = classSourceByte(byte) ?? c.fail(`invalid type source ${byte}`)
    if (!is2i && usesExtraSlot(source)) c.fail(`invalid type source ${byte} below revision 2`)
    return source
  }
  const typeSource: Record<LaneRecordType, PoolGroupClassSourceByte> = {
    ...classSource,
    remotePool: revised ? extSource(carved.typeSourceExt[0]) : classSource.connection,
    destOverhead: revised ? extSource(carved.typeSourceExt[1]) : classSource.fee,
  }
  // `trust_source`: the byte is read (and must decode) only at revision 1 while RemotePool is
  // inline and the byte is not 0 (none); elsewhere the program never consults it
  const trust = carved.trustedPoolsSource
  let trustedPoolsSource: Exclude<PoolGroupClassSourceByte, { kind: 'inline' }> | null = null
  if (revised && typeSource.remotePool.kind === 'inline' && trust !== 0) {
    const byte = classSourceByte(trust)
    if (!byte || byte.kind === 'inline') c.fail(`invalid trusted pools source ${trust}`)
    else trustedPoolsSource = byte
  }
  return {
    version,
    remoteChainSelector,
    mint,
    allowedFinality,
    fee,
    ccvs,
    thresholds,
    ext: {
      poolGroupAddress: group === DEFAULT_KEY ? null : group,
      classSource,
      policySlots,
      pausedOutbound,
      pausedInbound,
      poolDataFormat: format === 1 ? 'long' : 'legacy',
      ccvEpoch,
      groupDriven,
      memberIndex,
      uid,
      ccvPending,
      extRevision: carved.extRevision,
      typeSource,
      trustedPoolsSource,
      ownPoolLegacy: carved.ownPoolLegacy,
      ownPoolCopied: carved.ownPoolCopied,
      rateLimitProofSession: carved.rateLimitProofSession,
      ftfOverridePaidByLane: carved.ftfOverridePaidByLane,
      memberCounted: carved.memberCounted,
      inlineHook: inlineHook ? decodeHookConfig(inlineHook) : null,
      assignmentEpoch: carved.assignmentEpoch,
      laneFlags: carved.laneFlags,
      inlineHookFlags: carved.inlineHookFlags,
      uidFactoryGeneration: carved.uidFactoryGeneration,
      memberTypes: carved.memberTypes,
      ccvInlineLockedUntil: ext2i?.lockedUntil ?? 0n,
    },
  }
}

/**
 * Decodes a `GroupMember`. Its length must equal what was consumed (`GroupMember::space` omits
 * `lane_payers`, so it is not used).
 *
 * @param data - Raw account data.
 * @param account - Its address, for errors.
 * @returns The member.
 * @throws {@link CCTDataDecodeError} on a wrong discriminator or length
 * @internal
 */
export function decodePoolGroupMember(data: Buffer, account: string): PoolGroupMemberAccount {
  const c = new Cursor(data, account, 0)
  if (!c.bytes(8).equals(GROUP_MEMBER_DISCRIMINATOR)) c.fail('not a GroupMember account')
  const version = c.u8()
  c.u8() // bump
  const poolGroupAddress = c.pubkey()
  const mint = c.pubkey()
  const memberIndex = c.u32()
  const laneCount = c.u32()
  const rentReceiver = c.pubkey()
  const remoteTokens = c.vec(() => ({
    remoteChainSelectors: c.vec(c.u64),
    token: c.bytes(c.u32()),
    decimals: c.u8(),
  }))
  const lanePayers = c.vec(() => ({ remoteChainSelector: c.u64(), payer: c.pubkey() }))
  // 2i b1: version 2 appends `MemberExt2i` (policy refs, the epoch, the subset count)
  const refs = version >= 2 ? Array.from({ length: 6 }, () => c.u32()) : [0, 0, 0, 0, 0, 0]
  const assignmentEpoch = version >= 2 ? c.u32() : 0
  const connectionSubsetCount = version >= 2 ? c.u32() : 0
  c.end()
  return {
    policyIds: refs.map((r) => (r === 0 ? null : r - 1)),
    assignmentEpoch,
    connectionSubsetCount,
    version,
    poolGroupAddress,
    mint,
    memberIndex,
    laneCount,
    rentReceiver,
    remoteTokens,
    lanePayers,
  }
}

/**
 * Decodes a `GroupRegistry` at the length of its version, as `GroupRegistry::load` takes it
 * (`bm/state.rs` at `7b2843b`): version 1 at 82 bytes, version 2 at 211 bytes (the fee tokens after
 * the version-1 bytes). Any other version or length is refused.
 *
 * @param data - Raw account data.
 * @param account - Its address, for errors.
 * @returns The registry.
 * @throws {@link CCTDataDecodeError} on a wrong discriminator, an unknown version, or a length other
 *   than its version's
 * @internal
 */
export function decodePoolGroupRegistry(data: Buffer, account: string): PoolGroupRegistryAccount {
  const c = new Cursor(data, account, 0)
  if (!c.bytes(8).equals(GROUP_REGISTRY_DISCRIMINATOR)) c.fail('not a GroupRegistry account')
  const raw = c.u8()
  const version =
    raw === 1 || raw === 2 || raw === 3 ? raw : c.fail(`unknown GroupRegistry version ${raw}`)
  const expected =
    version === 1
      ? GROUP_REGISTRY_V1_LEN
      : version === 2
        ? GROUP_REGISTRY_V2_LEN
        : GROUP_REGISTRY_V3_LEN
  if (data.length !== expected)
    c.fail(`length ${data.length}, expected ${expected} for version ${version}`)
  c.u8() // bump
  const poolGroupAddress = c.pubkey()
  const nextMemberIndex = c.u32()
  const memberCount = c.u32()
  const boundMemberCount = c.u32()
  c.bytes(28) // reserved
  let feeTokens: string[] = []
  if (version >= 2) {
    // version 3 (2i a14): 12 slots; version 2: 4
    const slots = version === 3 ? MAX_POOL_GROUP_FEE_TOKENS_2I : MAX_POOL_GROUP_FEE_TOKENS
    const count = Math.min(c.u8(), slots)
    feeTokens = Array.from({ length: slots }, c.pubkey).slice(0, count)
  }
  c.end()
  return { version, poolGroupAddress, nextMemberIndex, memberCount, boundMemberCount, feeTokens }
}

type GroupField =
  (typeof POOL_GROUPS_BURN_MINT_IDL.accounts)[number]['type']['fields'][number]['name']

/**
 * The `Group` layout of each account version, as the fields it lacks of the version-3 type (2h
 * `GroupV1`, `GroupV2`, `Group`): version 1 (2a-2f) has no role table, admin rules or parity state;
 * version 2 (2g) no parity state. A version-1 or -2 group decodes only through its row, never with the
 * full coder, which would read the bytes past its end (stale padding left after chains were
 * removed) as `parity`.
 * @internal
 */
export const GROUP_LAYOUTS: Readonly<Record<1 | 2 | 3, readonly GroupField[]>> = {
  1: ['roles', 'admin', 'parity'],
  2: ['parity'],
  3: [],
}

/** A coder of the `Group` without `dropped` (its trailing fields). */
function groupCoderWithout(dropped: readonly GroupField[]): BorshAccountsCoder {
  return new BorshAccountsCoder({
    ...POOL_GROUPS_BURN_MINT_IDL,
    accounts: POOL_GROUPS_BURN_MINT_IDL.accounts
      .filter((a) => a.name === 'group')
      .map((a) => ({
        ...a,
        type: { ...a.type, fields: a.type.fields.filter((f) => !dropped.includes(f.name)) },
      })),
  })
}

const GROUP_CODERS = {
  1: groupCoderWithout(GROUP_LAYOUTS[1]),
  2: groupCoderWithout(GROUP_LAYOUTS[2]),
} as const

/** IDL-decoded `Group` (every version reads with the version-3 shape). @internal */
export type GroupAccount = IdlAccounts<BurnmintTokenPoolGroups>['group']

/** The unset 2h parity state (`GroupParity2h::default`): unbound, no cutover, no session. */
const unsetParity = (): GroupAccount['parity'] => ({
  rateLimitDecimals: 0,
  rateLimitDecimalsSet: false,
  parityCutover: false,
  bindingSessionCounter: 0,
  bindingActive: false,
  bindingTargetPolicy: 0,
  bindingTargetIsPolicy: false,
  bindingDecimals: 0,
  bindingForce: false,
  bindingFinishStarted: false,
  bindingAcceptProved: false,
  bindingFinished: 0,
  bindingStrandedTotal: 0,
  reserved: Array.from({ length: 41 }, () => 0),
})

/** What a version-1 group reads for the fields it lacks: an empty role table, unset admin rules. */
function unsetRolesAndAdmin(): Pick<GroupAccount, 'roles' | 'admin'> {
  const zero = new BN(0)
  return {
    roles: { sets: Array.from({ length: 12 }, () => ({ count: 0, holders: [] })) },
    admin: {
      delay: zero,
      pendingDelay: zero,
      pendingDelayAt: zero,
      transferAt: zero,
      feeRecipient: PublicKey.default,
    },
  }
}

/** `Group.ext` (2i `GroupExt2i`), the 224 bytes 2h kept as the dead `legacy_roles`. @internal */
export type GroupExt2iAccount = GroupAccount['ext']

/** `GroupExt2i::default`: what a region 2i never wrote reads as. */
const unsetGroupExt2i = (): GroupExt2iAccount => ({
  extRevision: 0,
  wideRecordCount: 0,
  nextAssignmentEpoch: 0,
  roleGrantCount: 0,
  uidFactoryGeneration: 0,
  providerFlags: 0,
  fenceFlags: 0,
  reserved: Array.from({ length: 208 }, () => 0),
})

/** `GroupExt2i::REVISION`: the only revision whose fields the program trusts (`effective()`). */
export const GROUP_EXT_2I_REVISION = 1

/**
 * `GroupExt2i::effective`: the 2i fields of a group, trusted only at `ext_revision == 1`; any other
 * byte pattern (a 2h group, or a version-1 group whose region still holds its 2a-2f roles) reads as
 * default, as the program reads it.
 * @internal
 */
export const groupExt2i = (group: Pick<GroupAccount, 'ext'>): GroupExt2iAccount =>
  group.ext.extRevision === GROUP_EXT_2I_REVISION ? group.ext : unsetGroupExt2i()

/**
 * The 2a-2f `LegacyGroupRoles` of a group not yet migrated (version 1): the same 224 bytes the 2i
 * IDL names `ext`, re-read in their legacy layout (`GroupLegacyRolesLayout`). Meaningless on a
 * migrated group, whose `migrate_group` cleared them.
 * @internal
 */
export function legacyRolesOf(group: Pick<GroupAccount, 'ext'>): Types['LegacyGroupRoles'] {
  return poolGroupsCoder.types.decode<Types['LegacyGroupRoles']>(
    'LegacyGroupRoles',
    poolGroupsCoder.types.encode('GroupExt2i', group.ext),
  )
}

/** The account version byte (after the discriminator) of an IDL account. */
const versionByte = (data: Buffer): number | undefined => data[8]

/** The highest version of each versioned IDL account. */
const MAX_VERSIONS = new Map<string, number>(Object.entries(POOL_GROUP_MAX_ACCOUNT_VERSION))

/**
 * The 2h fields of a version-1 record (2a-2g), carved from `reserved` in the same length: read as
 * unset, never as the reserved bytes. `null` for an account that is no record.
 */
function unsetRecord2h(name: string): Record<string, number | boolean> | null {
  const decimals = { rateLimitDecimals: 0, rateLimitDecimalsSet: false }
  const binding = { bindingSession: 0, bindingProved: 0, bindingStranded: 0 }
  if (name === 'policy') return decimals
  if (name === 'policyChainRecord') return { ...decimals, ...binding }
  if (name === 'groupChainPolicy') return { ...decimals, ...binding, parityCutover: false }
  return null
}

/**
 * Decodes an IDL account of the pool-groups program, mapping coder failures to
 * `CCTDataDecodeError`. A `Group` decodes through its version's {@link GROUP_LAYOUTS} row: version 1
 * (2a-2f) reads an empty role table and unset admin rules, as the program treats it (`has_role`
 * needs version 2), and versions 1-2 read the parity state unset. A version-1 record reads its 2h
 * fields unset. A version above {@link POOL_GROUP_MAX_ACCOUNT_VERSION} is refused (an SDK older
 * than the program).
 *
 * @param name - The IDL account name.
 * @param data - Raw account data.
 * @param account - Its address, for errors.
 * @returns The decoded account.
 * @internal
 */
export function decodePoolGroupIdlAccount<N extends keyof IdlAccounts<BurnmintTokenPoolGroups>>(
  name: N,
  data: Buffer,
  account: string,
): IdlAccounts<BurnmintTokenPoolGroups>[N] {
  const version = versionByte(data)
  const max = MAX_VERSIONS.get(name)
  if (max !== undefined && version !== undefined && version > max)
    throw new CCTDataDecodeError(account, {
      context: {
        reason: `a ${name} at version ${version}, newer than this SDK reads (${max}): upgrade the SDK`,
      },
    })
  try {
    if (name === 'group' && (version === 1 || version === 2)) {
      const decoded = GROUP_CODERS[version].decode<IdlAccounts<BurnmintTokenPoolGroups>[N]>(
        name,
        data,
      )
      return Object.assign(decoded, version === 1 ? unsetRolesAndAdmin() : {}, {
        parity: unsetParity(),
      })
    }
    const decoded = poolGroupsCoder.accounts.decode<IdlAccounts<BurnmintTokenPoolGroups>[N]>(
      name,
      data,
    )
    const unset = version === 1 ? unsetRecord2h(name) : null
    if (unset) Object.assign(decoded, unset)
    return decoded
  } catch (err) {
    throw new CCTDataDecodeError(account, {
      cause: err instanceof Error ? err : undefined,
      context: { reason: `not a ${name} account` },
    })
  }
}

/** The version-neutral view of a chain record or a `Policy` (2h §1.4 note 4). @internal */
export type PoolGroupRecordView = {
  /** The account version (1: 2a-2g; 2: 2h). */
  recordVersion: number
  /** Per type, whether the record follows the group default (a version-1 mask is derived). */
  inherits: Record<LaneRecordType, boolean>
  /** The types the record or policy carries (a version-1 class mask is expanded). */
  recordTypes: LaneRecordType[]
  /** The bound RATE_LIMIT decimals; `null` when unbound (always on version 1). */
  rateLimitDecimals: number | null
}

/**
 * The 2h read fields of a chain record or a policy chain record (S8 §2.5): its version view, the
 * decimals binding counters and whether its CONNECTION pools accept legacy data.
 * @internal
 */
export function poolGroupRecord2hFields(record: {
  version: number
  inheritsDefault: number
  classes?: number
  rateLimitDecimals: number
  rateLimitDecimalsSet: boolean
  bindingSession: number
  bindingProved: number
  bindingStranded: number
  connection: { remotePools: readonly { allowLegacyPoolData: boolean }[] }
}) {
  const { recordVersion, inherits, recordTypes, rateLimitDecimals } = poolGroupRecordView(record)
  return {
    recordVersion,
    inherits,
    recordTypes,
    rateLimitDecimals,
    binding: {
      session: record.bindingSession,
      proved: record.bindingProved,
      stranded: record.bindingStranded,
    },
    hasLegacyFlaggedPools: record.connection.remotePools.some((p) => p.allowLegacyPoolData),
  }
}

/**
 * The 2h view of a chain record or policy of any version (`expand_v1_classes`,
 * `derive_v1_inherits`): version 1 derives the six-type masks from its four classes.
 * @internal
 */
export function poolGroupRecordView(record: {
  version: number
  inheritsDefault?: number
  classes?: number
  rateLimitDecimals: number
  rateLimitDecimalsSet: boolean
}): PoolGroupRecordView {
  const v1 = record.version < 2
  const inheritsBits =
    record.inheritsDefault === undefined
      ? 0
      : v1
        ? deriveV1Inherits(record.inheritsDefault)
        : record.inheritsDefault & 0b11_1111
  // a group chain record carries every type
  const classBits =
    record.classes === undefined
      ? 0b11_1111
      : v1
        ? expandV1Classes(record.classes)
        : record.classes & 0b11_1111
  const on = (type: LaneRecordType) => decodeTypeBits(inheritsBits).includes(type)
  return {
    recordVersion: record.version,
    inherits: {
      connection: on('connection'),
      remotePool: on('remotePool'),
      rateLimit: on('rateLimit'),
      fee: on('fee'),
      destOverhead: on('destOverhead'),
      security: on('security'),
    },
    recordTypes: decodeTypeBits(classBits),
    rateLimitDecimals: !v1 && record.rateLimitDecimalsSet ? record.rateLimitDecimals : null,
  }
}

/**
 * Whether a chain record admits the member at `memberIndex` (`lane_mode_admits`): `Off` never,
 * `AllMembers` always, `Subset` when bit `i % 8` of byte `i / 8` of the bitmap after
 * {@link GROUP_CHAIN_POLICY_FIXED_LEN} is set.
 *
 * @param record - The decoded record.
 * @param data - The record's raw data (for the bitmap).
 * @param memberIndex - The member's index.
 * @returns Whether the member's group-driven lane is enabled.
 * @internal
 */
export function poolGroupChainAdmits(
  record: Pick<GroupChainPolicyAccount, 'laneMode'>,
  data: Buffer,
  memberIndex: number,
): boolean {
  if ('allMembers' in record.laneMode) return true
  if (!('subset' in record.laneMode)) return false
  return subsetBitSet(data, GROUP_CHAIN_POLICY_FIXED_LEN, memberIndex)
}

/** Whether a record's subset bitmap (at `fixedLen`) holds `memberIndex`. @internal */
export function subsetBitSet(data: Buffer, fixedLen: number, memberIndex: number): boolean {
  const byte = data[fixedLen + Math.floor(memberIndex / 8)]
  return byte !== undefined && ((byte >> (memberIndex % 8)) & 1) === 1
}

/**
 * b1: whether a named connection policy's chain record admits member `memberIndex` (its lane mode,
 * and its subset bitmap at {@link POLICY_CHAIN_RECORD_FIXED_LEN}); a missing record admits none.
 * @internal
 */
export function policyRecordAdmits(
  record: Pick<GroupChainPolicyAccount, 'laneMode'> | null | undefined,
  data: Buffer | undefined,
  memberIndex: number,
): boolean {
  if (!record || !data) return false
  if ('allMembers' in record.laneMode) return true
  if (!('subset' in record.laneMode)) return false
  return subsetBitSet(data, POLICY_CHAIN_RECORD_FIXED_LEN, memberIndex)
}

const seed = (s: string) => Buffer.from(s)

/**
 * PDAs of the pool-groups program beyond the standard pool ones (`deriveTokenPoolConfigPda`,
 * `deriveTokenPoolChainConfigPda`, `deriveTokenPoolChainConfigV2Pda`).
 * @internal
 */
export const poolGroupPdas = {
  group: (program: PublicKey, groupId: PublicKey) =>
    PublicKey.findProgramAddressSync(
      [seed('ccip_tokenpool_group'), groupId.toBuffer()],
      program,
    )[0],
  policy: (program: PublicKey, group: PublicKey, policyId: number) =>
    PublicKey.findProgramAddressSync(
      [seed('ccip_tokenpool_policy'), group.toBuffer(), toLeArray(policyId, 4)],
      program,
    )[0],
  allowlist: (program: PublicKey, group: PublicKey, listId: PublicKey) =>
    PublicKey.findProgramAddressSync(
      [seed('ccip_tokenpool_allowlist'), group.toBuffer(), listId.toBuffer()],
      program,
    )[0],
  blocklist: (program: PublicKey, creator: PublicKey, blocklistId: PublicKey) =>
    PublicKey.findProgramAddressSync(
      [seed('ccip_tokenpool_blocklist'), creator.toBuffer(), blocklistId.toBuffer()],
      program,
    )[0],
  allowlistEntry: (program: PublicKey, allowlist: PublicKey, sender: PublicKey) =>
    PublicKey.findProgramAddressSync(
      [seed('ccip_tokenpool_allowed'), allowlist.toBuffer(), sender.toBuffer()],
      program,
    )[0],
  blocklistEntry: (program: PublicKey, blocklist: PublicKey, addressHash: Buffer) =>
    PublicKey.findProgramAddressSync(
      [seed('ccip_tokenpool_blocked'), blocklist.toBuffer(), addressHash],
      program,
    )[0],
  hookAuthority: (program: PublicKey, group: PublicKey) =>
    PublicKey.findProgramAddressSync(
      [seed('ccip_tokenpool_hook_authority'), group.toBuffer()],
      program,
    )[0],
  groupChain: (program: PublicKey, group: PublicKey, selector: bigint) =>
    PublicKey.findProgramAddressSync(
      [seed('ccip_tokenpool_group_chain'), group.toBuffer(), toLeArray(selector, 8)],
      program,
    )[0],
  policyChain: (program: PublicKey, policy: PublicKey, selector: bigint) =>
    PublicKey.findProgramAddressSync(
      [seed('ccip_tokenpool_policy_chain'), policy.toBuffer(), toLeArray(selector, 8)],
      program,
    )[0],
  groupMember: (program: PublicKey, mint: PublicKey) =>
    PublicKey.findProgramAddressSync(
      [seed('ccip_tokenpool_group_member'), mint.toBuffer()],
      program,
    )[0],
  groupRegistry: (program: PublicKey, group: PublicKey) =>
    PublicKey.findProgramAddressSync(
      [seed('ccip_tokenpool_group_registry'), group.toBuffer()],
      program,
    )[0],
  /**
   * 2i-g R13/R14a: the group fee escrow (`[FEE_ESCROW_SEED, group]`), a data-less PDA whose token
   * accounts hold owed fees a drain could not pay to the group's recipient.
   */
  feeEscrow: (program: PublicKey, group: PublicKey) =>
    PublicKey.findProgramAddressSync(
      [seed('ccip_tokenpool_fee_escrow'), group.toBuffer()],
      program,
    )[0],
  /** 2i a15: a holder's overflow roles (`GroupRoleGrant`). */
  roleGrant: (program: PublicKey, group: PublicKey, holder: PublicKey) =>
    PublicKey.findProgramAddressSync(
      [seed('ccip_tokenpool_group_role_grant'), group.toBuffer(), holder.toBuffer()],
      program,
    )[0],
  /** 2i a15: one remote pool of a chain record beyond its inline pools (`PolicyRemotePoolEntry`). */
  policyRemotePoolEntry: (program: PublicKey, record: PublicKey, address: Uint8Array) =>
    PublicKey.findProgramAddressSync(
      [seed('ccip_tokenpool_policy_pool'), record.toBuffer(), getBytes(sha256(address))],
      program,
    )[0],
  /** 2i P-H: the remote-token source and UID factory of a scope (`ProviderConfig`; group scope = the group). */
  providerConfig: (program: PublicKey, group: PublicKey, scope: PublicKey) =>
    PublicKey.findProgramAddressSync(
      [seed('ccip_tokenpool_providers'), group.toBuffer(), scope.toBuffer()],
      program,
    )[0],
  /** 2i P-H a12: the commitment to an external blocklist (`ExternalBlocklist`). */
  externalBlocklist: (program: PublicKey, listProgram: PublicKey, list: PublicKey) =>
    PublicKey.findProgramAddressSync(
      [seed('ccip_tokenpool_ext_blocklist'), listProgram.toBuffer(), list.toBuffer()],
      program,
    )[0],
  /**
   * 2i P-H a13: the scoped hook authority of (engine, policy scope, chain): the signer of an engine
   * whose config sets `ENGINE_SCOPED_AUTHORITY`. Scope: the default key for the group's sections, the
   * `Policy` for a named policy's, the lane's `ChainConfigV2` for an inline hook; chain 0 for a
   * default section.
   */
  scopedHookAuthority: (
    program: PublicKey,
    group: PublicKey,
    engine: PublicKey,
    scope: PublicKey,
    chain: bigint,
  ) =>
    PublicKey.findProgramAddressSync(
      [
        seed('ccip_tokenpool_hook_authority_v2'),
        group.toBuffer(),
        engine.toBuffer(),
        scope.toBuffer(),
        toLeArray(chain, 8),
      ],
      program,
    )[0],
  /** 2i b2: a fenced group's paged-session state (`GroupSync`, `[ccip_tokenpool_group_sync, group]`). */
  groupSync: (program: PublicKey, group: PublicKey) =>
    PublicKey.findProgramAddressSync(
      [seed('ccip_tokenpool_group_sync'), group.toBuffer()],
      program,
    )[0],
  /** 2i P-G a1: the token owner's exit notice against a group (`GroupExitNotice`). */
  exitNotice: (program: PublicKey, group: PublicKey, mint: PublicKey) =>
    PublicKey.findProgramAddressSync(
      [seed('ccip_tokenpool_group_exit_notice'), group.toBuffer(), mint.toBuffer()],
      program,
    )[0],
}

/** `AllowlistEntry` discriminator. @internal */
export const ALLOWLIST_ENTRY_DISCRIMINATOR =
  BorshAccountsCoder.accountDiscriminator('AllowlistEntry')
/** `BlocklistEntry` discriminator. @internal */
export const BLOCKLIST_ENTRY_DISCRIMINATOR =
  BorshAccountsCoder.accountDiscriminator('BlocklistEntry')
/** `GroupMember` discriminator. @internal */
export const POOL_GROUP_MEMBER_DISCRIMINATOR = GROUP_MEMBER_DISCRIMINATOR
/** `GroupRegistry` discriminator. @internal */
export const POOL_GROUP_REGISTRY_DISCRIMINATOR = GROUP_REGISTRY_DISCRIMINATOR

/**
 * A blocklist key (`normalize_address`): 32 bytes with 12 leading zeros (a padded EVM address)
 * fold to their 20-byte tail; anything else is kept.
 * @internal
 */
export function normalizeBlocklistAddress(address: Buffer): Buffer {
  return address.length === 32 && address.subarray(0, 12).every((b) => b === 0)
    ? address.subarray(12)
    : address
}

/**
 * The first 8 bytes of sha256("ccip_tokenpool:state_group_pause"): marks a `State` pause tail (2h
 * `STATE_GROUP_PAUSE_MARKER`, `btp/groups.rs:2287`).
 * @internal
 */
export const STATE_GROUP_PAUSE_MARKER = Buffer.from([82, 238, 169, 203, 203, 226, 224, 77])

/** `State::INIT_SPACE` (version and `BaseConfig` with an empty allowlist). */
const STATE_INIT_SPACE = 360

/**
 * `State::std_len`: the length every upstream writer gives a pool's `State` (discriminator, fixed
 * space, allowlist).
 * @internal
 */
export const poolStateStdLen = (allowListLen: number): number =>
  8 + STATE_INIT_SPACE + 32 * allowListLen

/** Offset of `State.config.allow_list`'s length: discriminator, version, then `BaseConfig` up to it. */
const STATE_ALLOW_LIST_AT = 8 + 1 + 32 + 32 + 1 + 32 * 8 + 1 + 1

/** Offset of `State.config.decimals`: discriminator, version, token program, mint. */
const STATE_DECIMALS_AT = 8 + 1 + 32 + 32

/**
 * The mint decimals a raw `State` holds.
 * @throws {@link CCTDataDecodeError} if the account is too short to hold them
 * @internal
 */
export function poolStateDecimals(data: Buffer): number {
  if (data.length <= STATE_DECIMALS_AT)
    throw new CCTDataDecodeError('State', { context: { reason: `length ${data.length}` } })
  return data.readUInt8(STATE_DECIMALS_AT)
}

/**
 * The allowlist length of a raw `State` (for {@link poolStateStdLen}).
 * @throws {@link CCTDataDecodeError} if the account is too short to hold it
 * @internal
 */
export function poolStateAllowListLen(data: Buffer): number {
  if (data.length < STATE_ALLOW_LIST_AT + 4)
    throw new CCTDataDecodeError('State', { context: { reason: `length ${data.length}` } })
  return data.readUInt32LE(STATE_ALLOW_LIST_AT)
}

/**
 * What follows a mint's `State` past its standard length (2h §4.4, grown by group 3): nothing; the
 * 64-byte group slot of one group (`StateGroupTail`: its token pause and the mint's bound
 * membership); or bytes no tail explains (`invalid`: slack, which every tail writer refuses with
 * `InvalidStateLayout`, and transfers read as no tail). A 48-byte tail (the group 1-2 layout, never
 * deployed) is `invalid`.
 * @internal
 */
export type PoolGroupStateTail =
  | { layout: 'none' }
  | {
      layout: 'group64'
      /** The group that holds the slot. */
      group: string
      pausedOutbound: boolean
      pausedInbound: boolean
      /** The mint is a bound member of `group` (invariant M). */
      member: boolean
      /** The mint left `group` under 2h: its lanes still linked to `group` fail closed (rule 3). */
      left: boolean
      /** Its `GroupMember.member_index` while `member`. */
      memberIndex: number
      /** Its counted hand-linked lanes in `group` (`memberCounted` lanes). */
      linkedLaneCount: number
      /** 2i (b1): the member assignment epoch of the slot; 0 = none. */
      assignmentEpoch: number
      /**
       * 2i P-G a2: when the mint left `group` (`close_group_members`); 0 with `left` = a 2h leave,
       * releasable at once. `group_exit(ReleaseLeftSlot)` frees the slot `LEFT_SLOT_RELEASE_DELAY`
       * after it.
       */
      leftAt: bigint
      /**
       * 2i P-L §8.6: bytes after the 64-byte tail (the `State` sections b3a writes, opaque here);
       * 0 on every 2h `State`.
       */
      suffixBytes: number
    }
  | { layout: 'invalid'; extraBytes: number }

/**
 * The tail rows, keyed by (extra length, marker). A row whose marker or bool bytes do not decode
 * reads as no tail, as the program's `StateGroupTail::read` does (a Borsh bool above 1 fails it).
 */
const STATE_TAIL_ROWS: readonly {
  extra: number
  marker: Buffer
  decode: (tail: Buffer) => PoolGroupStateTail | null
}[] = [
  {
    extra: 64,
    marker: STATE_GROUP_PAUSE_MARKER,
    // `StateGroupTail` (`btp/groups.rs:2704-2725` at `6b40498`): marker[8] @0, group @8,
    // paused_outbound @40, paused_inbound @41, member @42, left @43, member_index u32 @44,
    // linked_lane_count u32 @48, 2i: assignment_epoch u32 @52, left_at i64 @56
    decode: (tail) => {
      const flags = [40, 41, 42, 43].map((at) => tail.readUInt8(at))
      if (flags.some((b) => b > 1)) return null
      const [outbound, inbound, member, left] = flags.map((b) => b === 1) as [
        boolean,
        boolean,
        boolean,
        boolean,
      ]
      return {
        layout: 'group64',
        group: new PublicKey(tail.subarray(8, 40)).toBase58(),
        pausedOutbound: outbound,
        pausedInbound: inbound,
        member,
        left,
        memberIndex: tail.readUInt32LE(44),
        linkedLaneCount: tail.readUInt32LE(48),
        assignmentEpoch: tail.readUInt32LE(52),
        leftAt: tail.readBigInt64LE(56),
        suffixBytes: tail.length - 64,
      }
    },
  },
]

/**
 * A State tail as a program of `stage` reads it: a 2h program refuses bytes past `std + 64` (no
 * State sections before 2i P-L §8.6), so on 2h a suffixed tail is `invalid` (review B m7).
 * {@link readStateGroupTail} itself accepts the 2i shape on every program.
 * @internal
 */
export function stateTailForStage(
  tail: PoolGroupStateTail,
  stage: PoolGroupProgramStage,
): PoolGroupStateTail {
  return tail.layout === 'group64' && tail.suffixBytes > 0 && !stageAtLeast(stage, '2i')
    ? { layout: 'invalid', extraBytes: 64 + tail.suffixBytes }
    : tail
}

/**
 * Reads the group tail of a mint's `State` account (2h `StateGroupTail::read`, `pause_layout`): by
 * the bytes past {@link poolStateStdLen} and the row's marker. Anchor's `State` decode ignores
 * trailing bytes, so the core pool reads are unchanged.
 *
 * @param data - The raw `State` account data.
 * @param allowListLen - Its decoded allowlist length.
 * @returns The tail.
 * @internal
 */
export function readStateGroupTail(data: Buffer, allowListLen: number): PoolGroupStateTail {
  const std = poolStateStdLen(allowListLen)
  const extra = data.length - std
  if (extra === 0) return { layout: 'none' }
  // shorter than its standard length: invalid, with no extra bytes (never a negative count)
  if (extra < 0) return { layout: 'invalid', extraBytes: 0 }
  // 2i P-L §8.6 (`read` accepts `>= std_len + 64`): the tail may be followed by `State` sections
  const row =
    STATE_TAIL_ROWS.find((r) => r.extra === extra) ?? (extra > 64 ? STATE_TAIL_ROWS[0] : undefined)
  if (!row) return { layout: 'invalid', extraBytes: extra }
  const tail = data.subarray(std)
  if (!tail.subarray(0, 8).equals(row.marker)) return { layout: 'none' }
  return row.decode(tail) ?? { layout: 'none' }
}

/** A `group64` State tail: the slot one group holds on a mint. @internal */
export type PoolGroupStateSlot = Extract<PoolGroupStateTail, { layout: 'group64' }>

/**
 * The token pause a State tail carries, as the lane reads and the token-pause op use it: the slot's
 * group and flags, or `null` without a tail. A slot made by a join or a bind carries both flags clear.
 * @internal
 */
export function stateTailPause(
  tail: PoolGroupStateTail,
): { group: string; outbound: boolean; inbound: boolean } | null {
  return tail.layout === 'group64'
    ? { group: tail.group, outbound: tail.pausedOutbound, inbound: tail.pausedInbound }
    : null
}

/** `MAX_GROUP_CHAINS` (`btp/groups.rs:52` at `7b2843b`): chains per pool group, records per policy. @internal */
export const MAX_POOL_GROUP_CHAINS = 48

/**
 * `LEGACY_MAX_GROUP_CHAINS`: the chain bound every `Group` and `Policy` is allocated for until a 25th
 * chain grows it once to the length of {@link MAX_POOL_GROUP_CHAINS} (2h group 4, G19).
 * @internal
 */
export const LEGACY_MAX_POOL_GROUP_CHAINS = 24

/** `Group::INIT_SPACE` + discriminator at {@link MAX_POOL_GROUP_CHAINS} (a version-3 group). */
const GROUP_V3_FULL_LEN = 4422
/** `Policy::INIT_SPACE` + discriminator at {@link MAX_POOL_GROUP_CHAINS} (a version-2 policy). */
const POLICY_V2_FULL_LEN = 2452
/** `MAX_GROUP_CHAINS` (b2): the chain cap of a fenced group and of its named policies. @internal */
export const MAX_FENCED_POOL_GROUP_CHAINS = 256
/** b2 `GROUP_CHAIN_GROWTH_STEP`: past 24 chains an account grows by 64-chain steps. */
const CHAIN_GROWTH_STEP = 64

/**
 * `Group::account_len_for_chains` / `Policy::account_len_for_chains` (`bm/state.rs:474-478`,
 * `:1005-1007`): the length a version-3 `Group` or version-2 `Policy` needs to hold `chains` chains
 * (8 bytes per chain selector). A group or policy created on 2h has the length for 24 chains
 * (`Group` 4,230 B, `Policy` 2,260 B); before b2 the 25th chain grows it to the 48-chain length
 * (4,422 B, 2,452 B), from b2 by 64-chain steps up to 256 ({@link poolGroupGrownChainCapacity}).
 * @internal
 */
export function poolGroupAccountLenForChains(kind: 'group' | 'policy', chains: number): number {
  const full = kind === 'group' ? GROUP_V3_FULL_LEN : POLICY_V2_FULL_LEN
  return full - 8 * (MAX_POOL_GROUP_CHAINS - chains)
}

/**
 * How many chains a version-3 `Group` or version-2 `Policy` account of `dataLength` bytes holds
 * without growing: 24 for a 2h-created or shorter account, else its room in 8-byte selectors (48
 * once grown before b2; 64, 128, 192 or 256 from b2).
 * @internal
 */
export function poolGroupChainCapacity(kind: 'group' | 'policy', dataLength: number): number {
  const room = Math.floor((dataLength - poolGroupAccountLenForChains(kind, 0)) / 8)
  return Math.min(MAX_FENCED_POOL_GROUP_CHAINS, Math.max(LEGACY_MAX_POOL_GROUP_CHAINS, room))
}

/**
 * The chain capacity an account holding `chains` chains grows to (`chain_growth_step`, b2: rounded
 * up to a 64-chain step, at most 256); before b2 every growth is to 48 (2h group 4, G19).
 * @internal
 */
export function poolGroupGrownChainCapacity(stage: PoolGroupProgramStage, chains: number): number {
  if (!stageAtLeast(stage, '2i-b2')) return MAX_POOL_GROUP_CHAINS
  return Math.min(
    MAX_FENCED_POOL_GROUP_CHAINS,
    Math.ceil(chains / CHAIN_GROWTH_STEP) * CHAIN_GROWTH_STEP,
  )
}

/**
 * The length an account of `dataLength` bytes grows to when it takes its `chains`-th chain
 * (`grow_for_chains`), or `undefined` when it already has the room.
 * @internal
 */
export function poolGroupGrowthLen(
  stage: PoolGroupProgramStage,
  kind: 'group' | 'policy',
  dataLength: number,
  chains: number,
): number | undefined {
  if (dataLength >= poolGroupAccountLenForChains(kind, chains)) return undefined
  return poolGroupAccountLenForChains(kind, poolGroupGrownChainCapacity(stage, chains))
}

/**
 * What a record lookup table of a pool group should hold (S8 §2.6 item 4) for its whole-set writers
 * (the binding's `Finish`, the bucket default writes, the cutover, the CCV defaults, `migrate_records`,
 * `clear_record_legacy_pools`): the group, every group chain record, the named policies and their
 * chain records, the group registry (the cutover's last account, 2h group 3), the event authority
 * and the program. Pure: the caller passes the selectors.
 * @internal
 */
export function poolGroupRecordTableAddresses(
  program: PublicKey,
  group: PublicKey,
  selectors: readonly bigint[],
  policies: readonly { policyId: number; selectors: readonly bigint[] }[],
  opts: { groupSync?: boolean } = {},
): PublicKey[] {
  const out = [
    group,
    // 2i b2: a group with a GroupSync (from CreateSync on): every transfer and Begin carries it
    ...(opts.groupSync ? [poolGroupPdas.groupSync(program, group)] : []),
    ...selectors.map((s) => poolGroupPdas.groupChain(program, group, s)),
    ...policies.flatMap((p) => {
      const policy = poolGroupPdas.policy(program, group, p.policyId)
      return [policy, ...p.selectors.map((s) => poolGroupPdas.policyChain(program, policy, s))]
    }),
    poolGroupPdas.groupRegistry(program, group),
    PublicKey.findProgramAddressSync([Buffer.from('__event_authority')], program)[0],
    program,
  ]
  return [...new Map(out.map((k) => [k.toBase58(), k])).values()]
}
