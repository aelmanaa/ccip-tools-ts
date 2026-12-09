/**
 * Reads one lane of a pool-groups program the way its transfer paths resolve it
 * (`resolve_lane_policy_with`, `require_lane_not_paused`, `load_lane_group_chain`,
 * `require_named_security_current`, `require_lane_ccvs_synced`): the `ChainConfig` and its marker,
 * the `ChainConfigV2` tail, the group chain record, the named policy records the tail references and
 * the cluster clock. Shared by the remote-lane reader and the pool-group lane reads.
 *
 * Failures are values ({@link Unread}), so the guard readers can fail closed and the public reads
 * can throw `CCTDataDecodeError`. Transport errors propagate.
 *
 * @packageDocumentation
 */

import type { Buffer } from 'buffer'

import { BN } from '@coral-xyz/anchor'
import {
  type AccountInfo,
  type AccountMeta,
  type Connection,
  PublicKey,
  SYSVAR_CLOCK_PUBKEY,
} from '@solana/web3.js'

const SYSVAR_PROGRAM_ID = new PublicKey('Sysvar1111111111111111111111111111111111111')

import type {
  LaneRecordType,
  LaneStatus,
  RateLimiterState,
  TokenTransferFeeConfig,
} from '../../../chain.ts'
import type { SolanaPoolGroupRemoteView } from '../../../solana/pool-group-hook.ts'
import {
  type TokenPoolChainConfig,
  decodeTokenPoolChainConfig,
  deriveTokenPoolChainConfigOverridePda,
  deriveTokenPoolChainConfigV2Pda,
} from '../../../solana/token-pool.ts'
import { convertRateLimiter } from '../../../solana/utils.ts'
import { CCTDataDecodeError } from '../../errors.ts'
import type { MultiTokenPoolLaneCheck, PoolDataFormat } from '../../multi-token-pool.ts'
import type { RateLimitConfig } from '../../rate-limit.ts'
import { deriveTokenPoolChainConfigPda, deriveTokenPoolConfigPda } from '../programs/token-pool.ts'
import {
  type GroupChainPolicyAccount,
  type PolicyChainRecordAccount,
  type PoolGroupChainConfigV2,
  type PoolGroupClass,
  type PoolGroupClassSourceByte,
  type PoolGroupLaneExt,
  type PoolGroupLaneMarker,
  type PoolGroupStateSlot,
  POOL_GROUP_MAX_ACCOUNT_VERSION,
  chainConfigStandardLen,
  decodePoolGroupChainConfigV2,
  decodePoolGroupIdlAccount,
  decodePoolGroupLaneMarker,
  poolGroupChainAdmits,
  poolGroupPdas,
  poolGroupRecordView,
  poolStateAllowListLen,
  poolStateDecimals,
  poolStateStdLen,
  readStateGroupTail,
  stateTailPause,
} from './accounts.ts'
import {
  decodeFeeConfig,
  decodeRateLimitConfig,
  decodeSections,
  deriveV1Inherits,
  typeBit,
} from './decode.ts'
import {
  type PoolGroupSync,
  GROUP_SYNC_DIRTY_FACTORY,
  decodePoolGroupSync,
  foldGroupSync,
  groupSyncOpenSlot,
  groupSyncRecordStale,
} from './fence.ts'
import {
  type MintCcvFailure,
  isMintCcvFailure,
  laneMintCcvSchedule,
  laneOnMintCopy,
  mintCcvEffective,
} from './mint-ccv.ts'

/** A fact that could not be read: absent, or not as the program writes it. @internal */
export type Unread = { status: 'missing' | 'unknown'; reason: string }
/** An `'unknown'` fact. @internal */
export const unknown = (reason: string): Unread => ({ status: 'unknown', reason })
/** A `'missing'` fact. @internal */
export const missing = (reason: string): Unread => ({ status: 'missing', reason })
/** Whether `v` is an {@link Unread}. @internal */
export const isUnread = (v: unknown): v is Unread =>
  typeof v === 'object' && v !== null && 'status' in v && 'reason' in v

/**
 * The cluster's unix time from the Clock sysvar account (slot, epoch_start_timestamp, epoch,
 * leader_schedule_epoch, then unix_timestamp at offset 32).
 * @internal
 */
export function clockUnixTimestamp(clock: AccountInfo<Buffer> | null | undefined): bigint | Unread {
  if (!clock?.owner.equals(SYSVAR_PROGRAM_ID) || clock.data.length < 40)
    return unknown('the cluster clock cannot be read')
  return clock.data.readBigInt64LE(32)
}

/** Runs a decoder, turning a decode failure into an `'unknown'` reason. @internal */
export function tryDecode<T>(what: string, decode: () => T): T | Unread {
  try {
    return decode()
  } catch (err) {
    const reason = err instanceof CCTDataDecodeError ? err.context.reason : undefined
    const why =
      typeof reason === 'string' ? reason : err instanceof Error ? err.message : String(err)
    return unknown(`${what} cannot be decoded: ${why}`)
  }
}

/** IDL-decoded `PolicySections`. @internal */
export type IdlPolicySections = PolicyChainRecordAccount['sections']

/** A named policy record a lane references. @internal */
export type NamedRecord = {
  /** The `PolicyChainRecord`. */
  address: PublicKey
  /** Its `Policy`. */
  policy: PublicKey
  /** The decoded record. */
  record: PolicyChainRecordAccount
}

/** One lane as its transfer paths see it. @internal */
export type PoolGroupLaneState = {
  program: PublicKey
  mint: PublicKey
  selector: bigint
  chainConfig: { address: PublicKey; data: Buffer; base: TokenPoolChainConfig }
  kind: PoolGroupLaneMarker
  /** The lane's `ChainConfigV2`, when it exists and decodes with the pool-groups layout. */
  v2: { address: PublicKey; lane: PoolGroupChainConfigV2 } | null
  /** The tail; `null` on a standard lane. */
  ext: PoolGroupLaneExt | null
  /** The group chain record, on a lane linked to a group. */
  groupChain?: { address: PublicKey; data: Buffer; record: GroupChainPolicyAccount }
  /** Named records by slot, for every slot the tail's class sources use. */
  named: Map<number, NamedRecord>
  /** Cluster unix time, read with the records of a linked lane. */
  now?: bigint
  /**
   * 2i b2: the group's `GroupSync`, read with the records of a lane linked to a fenced group (its
   * pause, cutover and cap are folded into `groupChain.record`, as transfers read it).
   */
  groupSync?: PoolGroupSync
  /**
   * 2i b2: the group has a `GroupSync` (from `group_fence{CreateSync}` on, fenced or not): the
   * resolver adds it to every linked lane's transfer (one more read-only account).
   */
  groupSyncExists?: boolean
  /**
   * The mint's pool `State` as transfers read it, read with the records of a linked lane: its
   * decimals (`State.config.decimals`, the G2 check), its token pause tail (`pause_tail`, G9),
   * `null` when it carries none, and the whole 64-byte group slot (`StateGroupTail`: the bound
   * membership the seven membership rules read), `null` without one. Absent when it was not read or
   * cannot be read.
   */
  token?: {
    decimals: number
    pause: PoolGroupTokenPause | null
    slot: PoolGroupStateSlot | null
    /** 2i b3a: the raw `State` and its standard length, for the mint-level CCV copy. */
    data?: Buffer
    stdLen?: number
  }
  /**
   * The mint's `State` was read for the lane (S9c: on every lane, linked or not, since the
   * membership rules read its slot): `token` unset after a read means it cannot be read, and the
   * rules that need it report the lane unreadable. Unset when the reader did not read it.
   */
  tokenRead?: boolean
  /**
   * The lane's FTF override (`ChainConfigOverride`), read with the records of a linked lane: none,
   * a standard one, or one the group governs (`OVERRIDE_GROUP_RATE_LIMITED`). Absent when not read.
   */
  ftfOverride?: 'missing' | 'standard' | 'governed'
  /**
   * The tokens the override's FTF buckets hold (inbound, outbound), when it decodes. A governed
   * override the repair just created holds 0 in both until `resetPoolGroupLaneBuckets` refills it.
   */
  ftfOverrideTokens?: { inbound: bigint; outbound: bigint }
  /** The override's stored FTF bucket configs (inbound, outbound, IDL), when it decodes (S9 §3.3). */
  ftfOverrideConfig?: { inbound: RateLimitConfig; outbound: RateLimitConfig }
  /** The override exists but does not decode (S9d minor 6): why. Its FTF buckets are unknown. */
  ftfOverrideUnreadable?: string
}

/** A mint's token pause in one group (2h `StateGroupTail` flags). @internal */
export type PoolGroupTokenPause = { group: string; outbound: boolean; inbound: boolean }

function owned(
  acc: AccountInfo<Buffer> | null | undefined,
  address: PublicKey,
  program: PublicKey,
  what: string,
): AccountInfo<Buffer> | Unread {
  if (!acc) return unknown(`the lane's ${what} ${address.toBase58()} does not exist`)
  if (!acc.owner.equals(program))
    return unknown(`the lane's ${what} ${address.toBase58()} is not owned by the pool program`)
  return acc
}

/**
 * Decodes a `ChainConfig` as the standard burn-mint layout at its exact length (or with a marker),
 * else as the versioned CCTP/Lombard layout (one leading version byte, never marked). Anchor ignores
 * trailing bytes, so the length is what tells the layouts apart.
 * @internal
 */
export function decodeLaneChainConfig(
  data: Buffer,
  address: PublicKey,
): TokenPoolChainConfig | Unread {
  const what = `the ChainConfig ${address.toBase58()}`
  const standard = tryDecode(what, () => decodeTokenPoolChainConfig(data, 'burn-mint'))
  if (!isUnread(standard)) {
    const len = chainConfigStandardLen(standard)
    if (data.length === len || data.length === len + 8) return standard
  }
  const versioned = tryDecode(what, () => decodeTokenPoolChainConfig(data, 'cctp'))
  if (!isUnread(versioned) && data.length === chainConfigStandardLen(versioned) + 1)
    return versioned
  return isUnread(standard)
    ? standard
    : unknown(`${what} has length ${data.length}, which no pool layout writes`)
}

/**
 * Decodes a lane's `ChainConfig` and `ChainConfigV2` (already read) into its base state, before
 * the group records: the marker, the tail and their agreement.
 *
 * @returns The lane, `null` when it has no `ChainConfig`, or why it cannot be read.
 * @internal
 */
export function decodePoolGroupLaneBase(
  program: PublicKey,
  mint: PublicKey,
  selector: bigint,
  cc: AccountInfo<Buffer> | null | undefined,
  v2: AccountInfo<Buffer> | null | undefined,
): PoolGroupLaneState | null | Unread {
  const ccAddress = deriveTokenPoolChainConfigPda(program, selector, mint)
  const v2Address = deriveTokenPoolChainConfigV2Pda(program, selector, mint)
  if (!cc) return null
  for (const [acc, addr] of [
    [cc, ccAddress],
    [v2, v2Address],
  ] as const)
    if (acc && !acc.owner.equals(program))
      return unknown(`lane account ${addr.toBase58()} is not owned by the pool program`)
  const base = decodeLaneChainConfig(cc.data, ccAddress)
  if (isUnread(base)) return base
  const kind = decodePoolGroupLaneMarker(cc.data, base)
  // An unmarked lane's ChainConfigV2 may be any pool's layout (Lombard swaps version and bump):
  // only a pool-groups version-2 tail there is a disagreement. A marked lane's must decode.
  const decoded = v2
    ? tryDecode(`the ChainConfigV2 ${v2Address.toBase58()}`, () =>
        decodePoolGroupChainConfigV2(v2.data, v2Address.toBase58()),
      )
    : null
  if (kind !== 'standard' && isUnread(decoded)) return decoded
  const lane = isUnread(decoded) ? null : decoded
  const ext = lane?.ext ?? null
  // the program requires the two records to agree (`require_link_marker_matches`)
  if ((kind !== 'standard') !== (ext !== null))
    return unknown(
      `LaneLinkMismatch: the lane's ChainConfig marker (${kind}) and its ChainConfigV2 ${ext ? 'tail' : 'lack of a tail'} disagree`,
    )
  if (lane && (lane.mint !== mint.toBase58() || lane.remoteChainSelector !== selector))
    return unknown(`the ChainConfigV2 ${v2Address.toBase58()} names another mint or chain`)
  if (ext && (kind === 'driven') !== ext.groupDriven)
    return unknown(`the lane's ChainConfig marker (${kind}) and its group_driven flag disagree`)
  if (ext?.groupDriven && !ext.poolGroupAddress)
    return unknown('the lane is group-driven but names no pool group')
  const state: PoolGroupLaneState = {
    program,
    mint,
    selector,
    chainConfig: { address: ccAddress, data: cc.data, base },
    kind,
    v2: lane && { address: v2Address, lane },
    ext,
    named: new Map(),
  }
  return state
}

/** The group records a linked lane reads: its group chain record and named records by slot. */
type LaneRecordKeys = {
  group: PublicKey
  gcpAddress: PublicKey
  entries: { slot: number; policy: PublicKey; address: PublicKey }[]
  /** 2i b2: the group's `GroupSync` PDA, read with the records (folded when the record is fenced). */
  syncAddress: PublicKey
}

/**
 * The accounts a lane's transfers read beyond its own: its group chain record and the named
 * records its class sources use. `null` for a lane not linked to a group.
 * @internal
 */
export function poolGroupLaneRecordKeys(state: PoolGroupLaneState): LaneRecordKeys | null | Unread {
  const { ext, program, selector } = state
  if (!ext?.poolGroupAddress) return null
  const group = new PublicKey(ext.poolGroupAddress)
  const gcpAddress = poolGroupPdas.groupChain(program, group, selector)
  const slots = new Map<number, PublicKey>()
  // every type source (2h: RemotePool and DestOverhead may name their own slot) and the trust
  // record (`validate_sources`: each used slot holds a policy)
  const sources: [string, PoolGroupClassSourceByte | null][] = [
    ...Object.entries(ext.typeSource),
    ['the trusted pools', ext.trustedPoolsSource],
  ]
  for (const [type, source] of sources) {
    if (source?.kind !== 'policy') continue
    const policy = ext.policySlots[source.slot]
    if (!policy)
      return unknown(`the lane takes ${type} from policy slot ${source.slot}, which is empty`)
    slots.set(source.slot, new PublicKey(policy))
  }
  const entries = [...slots.entries()].map(([slot, policy]) => ({
    slot,
    policy,
    address: poolGroupPdas.policyChain(program, policy, selector),
  }))
  return { group, gcpAddress, entries, syncAddress: poolGroupPdas.groupSync(program, group) }
}

/**
 * Attaches a linked lane's group records (read with the cluster clock) to its base state, checking
 * each record's owner, PDA, group, chain and version.
 * @param accounts - The accounts read, by base58 address; must hold every key of
 *   {@link poolGroupLaneRecordKeys}.
 * @internal
 */
export function attachPoolGroupLaneRecords(
  state: PoolGroupLaneState,
  keys: LaneRecordKeys,
  accounts: ReadonlyMap<string, AccountInfo<Buffer> | null>,
  now: bigint,
): PoolGroupLaneState | Unread {
  const { program, selector } = state
  const { group, gcpAddress, entries } = keys
  state.now = now
  const gcpInfo = accounts.get(gcpAddress.toBase58())
  const namedInfos = entries.map((e) => accounts.get(e.address.toBase58()))
  const gcpAccount = owned(gcpInfo, gcpAddress, program, 'group chain record')
  // the program's lane integrity check (`GroupChainPolicyMissing`), before the membership rules
  if (isUnread(gcpAccount))
    return { ...gcpAccount, reason: `GroupChainPolicyMissing: ${gcpAccount.reason}` }
  const record = tryDecode(`the group chain record ${gcpAddress.toBase58()}`, () =>
    decodePoolGroupIdlAccount('groupChainPolicy', gcpAccount.data, gcpAddress.toBase58()),
  )
  if (isUnread(record)) return record
  if (!record.group.equals(group) || BigInt(record.remoteChainSelector.toString()) !== selector)
    return unknown(`the group chain record ${gcpAddress.toBase58()} is not the lane's`)
  if (record.version > POOL_GROUP_MAX_ACCOUNT_VERSION.groupChainPolicy)
    return unknown(`the group chain record has version ${record.version}, newer than this SDK`)
  // 2i b2: a fenced record folds its group's `GroupSync` (`fold_group_sync`), so every rule below
  // reads the pause, cutover and cap in force, never the record's stale mirrors
  if (accounts.get(keys.syncAddress.toBase58())?.owner.equals(program)) state.groupSyncExists = true
  let folded = record
  if (record.fenced) {
    const syncInfo = accounts.get(keys.syncAddress.toBase58())
    if (!syncInfo?.owner.equals(program))
      return unknown(
        `GroupSyncMissing: the group chain record is fenced and the group's GroupSync ${keys.syncAddress.toBase58()} cannot be read`,
      )
    const sync = tryDecode(`the GroupSync ${keys.syncAddress.toBase58()}`, () =>
      decodePoolGroupSync(syncInfo.data, keys.syncAddress.toBase58()),
    )
    if (isUnread(sync)) return sync
    if (sync.group !== group.toBase58())
      return unknown(
        `GroupSyncMissing: ${keys.syncAddress.toBase58()} is not the group's GroupSync`,
      )
    state.groupSync = sync
    folded = foldGroupSync(record, sync)
  }
  state.groupChain = { address: gcpAddress, data: gcpAccount.data, record: folded }

  for (const [i, { slot, policy, address }] of entries.entries()) {
    const acc = owned(namedInfos[i], address, program, `policy slot ${slot} chain record`)
    if (isUnread(acc)) return acc
    const named = tryDecode(`the policy chain record ${address.toBase58()}`, () =>
      decodePoolGroupIdlAccount('policyChainRecord', acc.data, address.toBase58()),
    )
    if (isUnread(named)) return named
    if (
      !named.group.equals(group) ||
      !named.policy.equals(policy) ||
      BigInt(named.remoteChainSelector.toString()) !== selector
    )
      return unknown(`the policy chain record ${address.toBase58()} is not the lane's`)
    if (named.version > POOL_GROUP_MAX_ACCOUNT_VERSION.policyChainRecord)
      return unknown(`the policy chain record has version ${named.version}, newer than this SDK`)
    state.named.set(slot, { address, policy, record: named })
  }
  return state
}

/**
 * The remaining accounts a lane's view and quote simulations pass (`observe_lane_group`,
 * `get_pool_fee`): its group chain record, its named records, and once its group has one the
 * group's `GroupSync` (2i b2: `find_lane_group_chain` / `load_lane_group_chain` fold a fenced record
 * through `SyncView::find_in`, `GroupSyncMissing` without it; found by owner and group, so passing
 * it to an unfenced group's view is harmless).
 * @internal
 */
export function laneViewAccounts(state: PoolGroupLaneState): AccountMeta[] {
  const group = state.ext?.poolGroupAddress
  return [
    ...(state.groupChain ? [state.groupChain.address] : []),
    ...[...state.named.values()].map((n) => n.address),
    ...(state.groupSyncExists && group
      ? [poolGroupPdas.groupSync(state.program, new PublicKey(group))]
      : []),
  ].map((pubkey) => ({ pubkey, isSigner: false, isWritable: false }))
}

/**
 * Reads the lane of `program` for (`mint`, `selector`): its `ChainConfig` and `ChainConfigV2`, then,
 * on a linked lane, its group records with the cluster clock.
 *
 * @returns The lane, `null` when it has no `ChainConfig`, or why it cannot be read.
 * @internal
 */
export async function readPoolGroupLaneState(
  connection: Connection,
  program: PublicKey,
  mint: PublicKey,
  selector: bigint,
): Promise<PoolGroupLaneState | null | Unread> {
  const [cc, v2] = await connection.getMultipleAccountsInfo([
    deriveTokenPoolChainConfigPda(program, selector, mint),
    deriveTokenPoolChainConfigV2Pda(program, selector, mint),
  ])
  const state = decodePoolGroupLaneBase(program, mint, selector, cc, v2)
  if (state === null || isUnread(state)) return state
  const keys = poolGroupLaneRecordKeys(state)
  if (isUnread(keys)) return keys
  const token = poolGroupLaneTokenKeys(state)
  if (keys === null) {
    // an unlinked lane: only the mint's State (rule 1 of the membership rules reads its slot)
    const [info] = await connection.getMultipleAccountsInfo([token.state])
    return attachPoolGroupLaneToken(state, new Map([[token.state.toBase58(), info ?? null]]))
  }
  const addresses = [
    keys.gcpAddress,
    ...keys.entries.map((e) => e.address),
    token.state,
    token.override,
    keys.syncAddress,
  ]
  const [clock, ...infos] = await connection.getMultipleAccountsInfo([
    SYSVAR_CLOCK_PUBKEY,
    ...addresses,
  ])
  const now = clockUnixTimestamp(clock)
  if (isUnread(now)) return now
  const accounts = new Map(addresses.map((a, i) => [a.toBase58(), infos[i] ?? null]))
  const attached = attachPoolGroupLaneRecords(state, keys, accounts, now)
  return isUnread(attached) ? attached : attachPoolGroupLaneToken(attached, accounts)
}

/**
 * The accounts a linked lane's transfers read for its mint besides the group records: the pool
 * `State` (decimals, token pause) and the lane's FTF override.
 * @internal
 */
export function poolGroupLaneTokenKeys(state: PoolGroupLaneState): {
  state: PublicKey
  override: PublicKey
} {
  return {
    state: deriveTokenPoolConfigPda(state.program, state.mint),
    override: deriveTokenPoolChainConfigOverridePda(state.program, state.selector, state.mint),
  }
}

/**
 * Attaches the mint's pool `State` (decimals, token pause tail) and the lane's FTF override kind,
 * from accounts already read. A `State` that is missing, not the program's or too short leaves
 * `token` unset (the rules that need it then report the lane unreadable), never a guess; an
 * override that does not decode leaves `ftfOverride` unset.
 * @param accounts - The accounts read, by base58 address ({@link poolGroupLaneTokenKeys}).
 * @internal
 */
export function attachPoolGroupLaneToken(
  state: PoolGroupLaneState,
  accounts: ReadonlyMap<string, AccountInfo<Buffer> | null | undefined>,
): PoolGroupLaneState | Unread {
  const keys = poolGroupLaneTokenKeys(state)
  const info = accounts.get(keys.state.toBase58())
  if (info !== undefined) state.tokenRead = true
  if (info?.owner.equals(state.program)) {
    let tail
    try {
      tail = readStateGroupTail(info.data, poolStateAllowListLen(info.data))
    } catch {
      tail = null // too short to hold its allow list: the decimals read below decides
    }
    // bytes no known tail explains (a 48-byte group 1-2 tail, slack): the token pause and the
    // membership cannot be read, so the lane is unreadable, never "not paused" (review S8c m4)
    // an unlinked lane reads no token pause, and transfers read such bytes as no slot (no
    // membership rule): its State is read as carrying none
    if (tail?.layout === 'invalid' && !state.ext?.poolGroupAddress)
      tail = { layout: 'none' } as const
    if (tail?.layout === 'invalid')
      return unknown(
        `the pool State of ${state.mint.toBase58()} carries ${tail.extraBytes} bytes past its standard length that no known tail explains, so its token pause cannot be read`,
      )
    try {
      if (tail)
        state.token = {
          decimals: poolStateDecimals(info.data),
          pause: stateTailPause(tail),
          slot: tail.layout === 'group64' ? tail : null,
          data: info.data,
          stdLen: poolStateStdLen(poolStateAllowListLen(info.data)),
        }
    } catch {
      // too short to hold its decimals: left unset
    }
  }
  const override = accounts.get(keys.override.toBase58())
  if (override === null || override?.owner.equals(state.program) === false)
    state.ftfOverride = 'missing'
  else if (override)
    try {
      const o = decodePoolGroupIdlAccount(
        'chainConfigOverride',
        override.data,
        keys.override.toBase58(),
      )
      state.ftfOverride = o.version === OVERRIDE_GROUP_RATE_LIMITED ? 'governed' : 'standard'
      state.ftfOverrideTokens = {
        inbound: BigInt(o.base.inboundRateLimit.tokens.toString()),
        outbound: BigInt(o.base.outboundRateLimit.tokens.toString()),
      }
      state.ftfOverrideConfig = {
        inbound: decodeRateLimitConfig(o.base.inboundRateLimit.cfg),
        outbound: decodeRateLimitConfig(o.base.outboundRateLimit.cfg),
      }
    } catch (err) {
      // an override that does not decode: its configs unset, and the reason kept (a write that
      // would rewrite its FTF pair refuses it, S9d minor 6)
      state.ftfOverrideUnreadable = err instanceof Error ? err.message : String(err)
    }
  return state
}

const CLASS_BIT: Record<PoolGroupClass, number> = {
  connection: 1,
  fee: 2,
  rateLimit: 4,
  security: 8,
}

/** The bit of a class (`PolicyClass::bit`). @internal */
export const classBit = (cls: PoolGroupClass): number => CLASS_BIT[cls]

/**
 * The record a lane takes policy type `type` from (`resolve_lane_policy_with`): `undefined` when
 * inline (or not linked), else the sections of the group chain record or the named record (which
 * must carry the type). A revision-0 lane's RemotePool and DestOverhead follow CONNECTION and FEE.
 * @internal
 */
export function laneSectionsFor(
  state: PoolGroupLaneState,
  type: LaneRecordType,
): IdlPolicySections | undefined | Unread {
  const source = state.ext?.poolGroupAddress ? state.ext.typeSource[type] : undefined
  if (!source || source.kind === 'inline') return undefined
  if (source.kind === 'default') return state.groupChain?.record.policy
  const record = state.named.get(source.slot)
  if (!record || !poolGroupRecordView(record.record).recordTypes.includes(type))
    return unknown(`the policy record in slot ${source.slot} does not carry ${type}`)
  return record.record.sections
}

/**
 * The record a revision-1 lane trusts besides its own pools while RemotePool is inline
 * (`trust_source`, §5.4); `undefined` for none (always on revision 0).
 * @internal
 */
export function laneTrustSections(
  state: PoolGroupLaneState,
): IdlPolicySections | undefined | Unread {
  const trust = state.ext?.poolGroupAddress ? state.ext.trustedPoolsSource : null
  if (!trust) return undefined
  if (trust.kind === 'default') return state.groupChain?.record.policy
  const record = state.named.get(trust.slot)
  if (!record || !poolGroupRecordView(record.record).recordTypes.includes('remotePool'))
    return unknown(`the trusted policy record in slot ${trust.slot} does not carry remotePool`)
  return record.record.sections
}

/** The format a lane sends (effective RemotePool); a lane with a UID always sends long. @internal */
export function laneFormat(state: PoolGroupLaneState): PoolDataFormat | Unread {
  const connection = laneSectionsFor(state, 'remotePool')
  if (isUnread(connection)) return connection
  if (connection) return 'long' in connection.connection.poolDataFormat ? 'long' : 'legacy'
  return state.ext?.poolDataFormat ?? 'legacy'
}

/**
 * The lane's legacy-data rule (`validate_source_pool_data`'s `LegacyRule`, 2h `mint_v2`): whether
 * the lane accepts legacy (empty or 32-byte) pool data from an own pool `i`, and from a record pool
 * with its `allow_legacy_pool_data` flag. Never on a lane with a UID. Otherwise:
 * - unlinked (`Unlinked2g`): from own pools unless the lane sends long; record pools never;
 * - linked revision 1 (`Linked2h`): only from an own pool flagged in `own_pool_legacy`, whatever
 *   the send format; record pools never;
 * - linked revision 0 (`Linked2g`, the 61671e4 rule until the cutover): unless the lane sends long,
 *   from own pools, and from a record pool with its flag.
 * @param format - The format the lane sends ({@link laneFormat}).
 * @internal
 */
export function laneRemoteLegacy(
  state: PoolGroupLaneState,
  format: PoolDataFormat,
): { own: (i: number) => boolean; record: (flag: boolean) => boolean; rule: LegacyRuleName } {
  const ext = state.ext?.poolGroupAddress ? state.ext : null
  const noUid = (state.ext?.uid ?? null) === null
  const sendsLong = format === 'long'
  if (ext && ext.extRevision >= 1)
    return {
      own: (i) => noUid && i < 32 && ((ext.ownPoolLegacy >>> i) & 1) === 1,
      record: () => false,
      rule: 'Linked2h',
    }
  return {
    own: () => noUid && !sendsLong,
    record: (flag) => noUid && !!ext && !sendsLong && flag,
    rule: ext ? 'Linked2g' : 'Unlinked2g',
  }
}

/** The program's `LegacyRule` variants. @internal */
export type LegacyRuleName = 'Linked2h' | 'Linked2g' | 'Unlinked2g'

/**
 * The mint's token pause in `direction` as a linked lane's transfers see it
 * (`require_lane_not_paused`, G9): only a tail of the lane's own group counts; an unlinked lane, or
 * a tail of another group, has none.
 * @internal
 */
export function laneTokenPaused(state: PoolGroupLaneState, direction: LaneDirection): boolean {
  const group = state.ext?.poolGroupAddress
  const pause = state.token?.pause
  return !!group && !!pause && pause.group === group && pause[direction]
}

/**
 * Pauses as transfers see them (`require_lane_not_paused`, order group → token → chain → lane): on
 * a linked lane the group, the mint's token pause in this group (the `State` tail), its chain
 * record and the lane; on a driven lane also `driven_lanes_paused` and a chain record that does not
 * admit the member (`GroupLaneNotEnabled` blocks both directions). An unlinked lane has none.
 * @internal
 */
export function lanePauses(state: PoolGroupLaneState): {
  pausedOutbound: boolean
  pausedInbound: boolean
  admitted?: boolean
} {
  const { ext, groupChain } = state
  if (!ext?.poolGroupAddress || !groupChain) return { pausedOutbound: false, pausedInbound: false }
  const gcp = groupChain.record
  const token = { out: laneTokenPaused(state, 'outbound'), in: laneTokenPaused(state, 'inbound') }
  if (state.kind !== 'driven')
    return {
      pausedOutbound: gcp.groupPaused || token.out || gcp.pausedOutbound || ext.pausedOutbound,
      pausedInbound: gcp.groupPaused || token.in || gcp.pausedInbound || ext.pausedInbound,
    }
  const admitted = poolGroupChainAdmits(gcp, groupChain.data, ext.memberIndex)
  const blocked = gcp.drivenLanesPaused || !admitted
  return {
    pausedOutbound:
      gcp.groupPaused || token.out || gcp.pausedOutbound || ext.pausedOutbound || blocked,
    pausedInbound: gcp.groupPaused || token.in || gcp.pausedInbound || ext.pausedInbound || blocked,
    admitted,
  }
}

/**
 * The lane's pause in one direction, with the shared scope mapping, in the program's order: the
 * pool-group pause → `'global'`; the mint's token pause in this group → `'token'`; the chain record
 * pause, `drivenLanesPaused` or a chain record that does not admit a driven member → `'chain'`; the
 * lane's own pause → `'token'` (this token on this chain). `undefined` when nothing pauses it (an
 * unlinked lane has no pause). `get_fee` checks none of them: a quote still answers.
 * @internal
 */
export function lanePauseStatus(
  state: PoolGroupLaneState,
  direction: 'outbound' | 'inbound',
): Extract<LaneStatus, { status: 'paused' }> | undefined {
  const { ext, groupChain } = state
  if (!ext?.poolGroupAddress || !groupChain) return undefined
  const gcp = groupChain.record
  const out = direction === 'outbound'
  if (gcp.groupPaused) return { status: 'paused', scope: 'global', direction }
  if (laneTokenPaused(state, direction)) return { status: 'paused', scope: 'token', direction }
  const { admitted } = lanePauses(state)
  if (
    (out ? gcp.pausedOutbound : gcp.pausedInbound) ||
    (state.kind === 'driven' && (gcp.drivenLanesPaused || admitted === false))
  )
    return { status: 'paused', scope: 'chain', direction }
  if (out ? ext.pausedOutbound : ext.pausedInbound)
    return { status: 'paused', scope: 'token', direction }
  return undefined
}

/** A stored bucket under `cfg` (`consume_under`: the tokens capped at its capacity, no refill). */
function bucketUnder(
  stored: TokenPoolChainConfig['outboundRateLimit'],
  cfg: TokenPoolChainConfig['outboundRateLimit']['cfg'],
): RateLimiterState {
  const tokens = BigInt(stored.tokens.toString())
  const capacity = BigInt(cfg.capacity.toString())
  return convertRateLimiter({
    tokens: new BN((tokens < capacity ? tokens : capacity).toString()),
    lastUpdated: stored.lastUpdated,
    cfg,
  })
}

/**
 * The lane's outbound bucket as transfers consume it: the stored bucket under the stored config, or,
 * with RATE_LIMIT from a policy record, under that record's config (`consume_under`, which caps the
 * stored tokens at the record's capacity without refilling).
 * @internal
 */
export function laneOutboundRateLimiter(state: PoolGroupLaneState): RateLimiterState | Unread {
  const resolved = laneRateLimiters(state, null)
  if (isUnread(resolved)) return resolved
  return resolved ? resolved.outbound : convertRateLimiter(state.chainConfig.base.outboundRateLimit)
}

/**
 * Every bucket a transfer of the lane consumes when RATE_LIMIT comes from a policy record
 * (`consume_rate_limit_in_group`): the stored default buckets under the record's default configs,
 * and the lane's fast-finality override buckets under the record's FTF configs. The override counts
 * only when the group governs it (`is_group_governed`, marked at link time: `burn_v2` and
 * `mint_v2` drop any other while the group governs RATE_LIMIT, since one created later starts
 * full). A record whose FTF config is disabled, or a lane with no governed override, falls back to
 * the default bucket (`null` fast buckets). `null` when RATE_LIMIT is inline (the lane's own
 * buckets apply, as core reads them).
 * @internal
 */
export function laneRateLimiters(
  state: PoolGroupLaneState,
  override:
    | (Pick<TokenPoolChainConfig, 'outboundRateLimit' | 'inboundRateLimit'> & {
        groupGoverned: boolean
      })
    | null,
):
  | {
      outbound: RateLimiterState
      inbound: RateLimiterState
      fastOutbound: RateLimiterState
      fastInbound: RateLimiterState
    }
  | null
  | Unread {
  const rateLimit = laneSectionsFor(state, 'rateLimit')
  if (isUnread(rateLimit)) return rateLimit
  if (!rateLimit) return null
  const { base } = state.chainConfig
  const r = rateLimit.rateLimit
  const ftf = override?.groupGoverned ? override : null
  return {
    outbound: bucketUnder(base.outboundRateLimit, r.outbound),
    inbound: bucketUnder(base.inboundRateLimit, r.inbound),
    // a disabled record FTF config gives null (convertRateLimiter), so core falls back to the
    // default bucket, as consume_rate_limit_in_group does
    fastOutbound: ftf ? bucketUnder(ftf.outboundRateLimit, r.ftfOutbound) : null,
    fastInbound: ftf ? bucketUnder(ftf.inboundRateLimit, r.ftfInbound) : null,
  }
}

/** What core's send pre-flight reads for a pool-group lane ({@link poolGroupRemoteBuckets}). */
export type PoolGroupRemoteView = SolanaPoolGroupRemoteView & {
  /** The buckets transfers consume, when RATE_LIMIT comes from a policy record; else `null` (the lane's own). */
  buckets: NonNullable<Exclude<ReturnType<typeof laneRateLimiters>, Unread>> | null
}

/**
 * The status a pool-group lane reports in one direction, in the program's order: a membership rule
 * (`'incomplete'`, {@link laneMembershipFailure}; lane integrity failures, `LaneLinkMismatch` and
 * `GroupChainPolicyMissing`, make the lane unreadable before this), then its pause, then
 * `'incomplete'` naming the record whose state makes the direction fail closed
 * ({@link laneFailsClosed}; core's `CCIPLaneConfigIncompleteError`), else `'ok'`.
 * @internal
 */
export function poolGroupLaneStatus(
  state: PoolGroupLaneState,
  direction: LaneDirection,
  failsClosed: readonly LaneFailsClosed[],
): LaneStatus {
  const fails = failsClosed.find((f) => f.directions.includes(direction))
  // the membership rules come before the pause (S9 m4): a paused lane of a mint that left the
  // group reports LaneMintNotMember, as its transfers do
  const paused =
    fails && isMembershipCode(fails.code) ? undefined : lanePauseStatus(state, direction)
  if (paused) return paused
  if (!fails) return { status: 'ok' }
  // the program error and the fix reach the caller (review S8c m1)
  return {
    status: 'incomplete',
    missing: [laneFailsClosedRecordType(fails.code)],
    code: fails.code,
    reason: `${fails.reason}; ${laneFailsClosedFinding(fails.code).fix}`,
  }
}

/**
 * What core's send pre-flight reads for each pool-group lane (a `ChainConfig` with a pool-group
 * marker, linked to a group; live P5-S2, review M1, docs review): its status each way (a pause, or
 * `'incomplete'` when the direction fails closed, S8 §3.4), the fail-closed reasons per direction
 * and for faster-than-finality transfers, and, with RATE_LIMIT from a policy record, the buckets
 * transfers consume ({@link laneRateLimiters}). A status makes core check the requested finality
 * and the FTF bucket, as the pool does. Standard and unlinked lanes are left out (core reads their
 * own state), as is a lane that cannot be read (the simulation judges it), except that an unlinked
 * lane of a bound member mint reports rule 1 (`MemberLaneNotLinked`, both ways: S9c), read from the
 * mint's `State` (`state`, as core read it; else one read, only when an unlinked lane is asked).
 * @internal
 */
export async function poolGroupRemoteBuckets(
  connection: Connection,
  program: PublicKey,
  mint: PublicKey,
  lanes: readonly {
    selector: bigint
    /** The lane's `ChainConfig` data, as core read it (a standard lane costs no read). */
    chainConfig: Buffer
    /** The lane's raw `ChainConfigOverride` data, as core read it, or `null` when it has none. */
    override: Buffer | null
  }[],
  state?: Buffer,
): Promise<Map<bigint, PoolGroupRemoteView>> {
  const out = new Map<bigint, PoolGroupRemoteView>()
  const unlinked = lanes.filter(
    ({ selector, chainConfig }) => !isPoolGroupLane(program, mint, selector, chainConfig),
  )
  /** Rule 1 both ways (`MemberLaneNotLinked`): the lane is unlinked and the mint a bound member. */
  const rule1 = (selector: bigint, reason: string) => {
    const fails = {
      code: 'MemberLaneNotLinked',
      reason: `${reason}; ${FAILS_CLOSED_FINDINGS.MemberLaneNotLinked.fix}`,
    }
    const status: LaneStatus = {
      status: 'incomplete',
      missing: ['connection'],
      code: fails.code,
      reason: fails.reason,
    }
    out.set(selector, {
      buckets: null,
      outboundStatus: status,
      inboundStatus: status,
      outboundFailsClosed: fails,
      inboundFailsClosed: fails,
    })
  }
  if (unlinked.length) {
    const member = await memberSlotOf(connection, program, mint, state)
    if (member)
      for (const { selector } of unlinked)
        rule1(
          selector,
          `MemberLaneNotLinked: ${mint.toBase58()} is a bound member of the pool group ${member.group}, and a member has no lane outside its group (rule 1), so this unlinked lane's transfers revert`,
        )
  }
  // the group lanes, read in parallel (standard lanes cost no read)
  const group = lanes.filter(({ selector, chainConfig }) =>
    isPoolGroupLane(program, mint, selector, chainConfig),
  )
  const states = await Promise.all(
    group.map(({ selector }) => readPoolGroupLaneState(connection, program, mint, selector)),
  )
  for (const [i, { selector, override }] of group.entries()) {
    const state = states[i]
    if (!state || isUnread(state)) continue
    if (!state.ext?.poolGroupAddress) {
      // S9c review M1: an unlinked lane that keeps the extended marker (its own pool data or UID:
      // `unlink_lanes` keeps `..lane.ext`) is decided from its decoded tail; the reader read its
      // mint's State with it, so the rule costs no further read
      const f = laneMembershipFailure(state)
      if (f && !isUnread(f) && f.rule === 1) rule1(selector, f.reason)
      continue
    }
    let decoded = null
    if (override) {
      try {
        const o = decodePoolGroupIdlAccount('chainConfigOverride', override, selector.toString())
        decoded = {
          outboundRateLimit: o.base.outboundRateLimit,
          inboundRateLimit: o.base.inboundRateLimit,
          groupGoverned: o.version === OVERRIDE_GROUP_RATE_LIMITED,
        }
      } catch {
        continue // an unreadable override: left to the simulation
      }
    }
    const buckets = laneRateLimiters(state, decoded)
    if (isUnread(buckets)) continue
    // a fail-closed rule that cannot be read never hides the lane's pause (review S8c m3): the
    // statuses come from the pauses, and only the fail-closed fields are left out
    const read = laneFailsClosed(state)
    const failsClosed = isUnread(read) ? [] : read
    const ftfRead = laneFailsClosedFtf(state)
    const ftf = isUnread(ftfRead) ? {} : ftfRead
    const reasonOf = (d: LaneDirection) => {
      const f = failsClosed.find((x) => x.directions.includes(d))
      return f && { code: f.code, reason: f.reason }
    }
    const outboundFailsClosed = reasonOf('outbound')
    const inboundFailsClosed = reasonOf('inbound')
    // an unreadable rule never reads as 'ok' (review S8d minor 8): a pause still wins, otherwise the
    // direction is 'incomplete' with the reason, and core refuses it before building anything
    const statusOf = (d: LaneDirection): LaneStatus =>
      isUnread(read)
        ? (lanePauseStatus(state, d) ?? {
            status: 'incomplete',
            missing: [],
            reason: `the lane's fail-closed rules cannot be read (${read.reason}), so whether its transfers pass cannot be judged: check its records and the mint's pool State`,
          })
        : poolGroupLaneStatus(state, d, failsClosed)
    out.set(selector, {
      buckets,
      outboundStatus: statusOf('outbound'),
      inboundStatus: statusOf('inbound'),
      ...(outboundFailsClosed && { outboundFailsClosed }),
      ...(inboundFailsClosed && { inboundFailsClosed }),
      ...((ftf.outbound || ftf.inbound) && {
        ftfFailsClosed: {
          ...(ftf.outbound && { outbound: ftf.outbound }),
          ...(ftf.inbound && { inbound: ftf.inbound }),
        },
      }),
    })
  }
  return out
}

/**
 * The mint's 64-byte slot when it binds the mint as a member (rule 1), from `State` data already
 * read, else one read; `null` otherwise, or when the `State` is not this program's.
 */
async function memberSlotOf(
  connection: Connection,
  program: PublicKey,
  mint: PublicKey,
  data: Buffer | undefined,
): Promise<PoolGroupStateSlot | null> {
  let bytes = data
  if (!bytes) {
    const info = await connection.getAccountInfo(deriveTokenPoolConfigPda(program, mint))
    if (!info?.owner.equals(program)) return null
    bytes = info.data
  }
  try {
    const tail = readStateGroupTail(bytes, poolStateAllowListLen(bytes))
    return tail.layout === 'group64' && tail.member ? tail : null
  } catch {
    return null // a State too short to hold its allow list: the simulation judges it
  }
}

/** Whether core's `ChainConfig` data marks a pool-group lane (no RPC). */
function isPoolGroupLane(
  program: PublicKey,
  mint: PublicKey,
  selector: bigint,
  chainConfig: Buffer,
): boolean {
  const base = decodeLaneChainConfig(
    chainConfig,
    deriveTokenPoolChainConfigPda(program, selector, mint),
  )
  return !isUnread(base) && decodePoolGroupLaneMarker(chainConfig, base) !== 'standard'
}

/**
 * The allowed finality and transfer fee a pool-group lane's sends apply
 * (`resolve_lane_policy_with`): Connection's finality from its record; the fee fields from the Fee
 * source and the destination overhead from the DestOverhead source, merged by value
 * ({@link laneMergedFee}: a record Fee with an inline DestOverhead takes the lane's own overhead).
 * `undefined` fields are inline (the lane's own `ChainConfigV2`). With `failsClosed`, sends and
 * quotes revert ({@link laneFailsClosed}, outbound), whatever the fee says. The G1 rule
 * ({@link laneFailsClosedFtf}) does not change the allowed finality: core refuses a faster send
 * with its reason ({@link poolGroupRemoteBuckets}' `ftfFailsClosed`).
 * `null` for a lane that is not linked to a group, or that cannot be read.
 * @internal
 */
export async function poolGroupLaneConfig(
  connection: Connection,
  program: PublicKey,
  mint: PublicKey,
  selector: bigint,
  /** The lane's `ChainConfig` data: a standard lane (no pool-group marker) costs no read. */
  chainConfig: Buffer,
): Promise<{
  allowedFinalityConfig?: { flags: number; blockDepth: number }
  tokenTransferFeeConfig?: TokenTransferFeeConfig
  failsClosed?: { code: string; reason: string }
} | null> {
  if (!isPoolGroupLane(program, mint, selector, chainConfig)) return null
  const state = await readPoolGroupLaneState(connection, program, mint, selector)
  if (!state || isUnread(state) || !state.ext?.poolGroupAddress) return null
  const connectionSection = laneSectionsFor(state, 'connection')
  const fee = laneSectionsFor(state, 'fee')
  const overhead = laneSectionsFor(state, 'destOverhead')
  const merged = laneMergedFee(state)
  const failsClosed = laneFailsClosed(state)
  const ftf = laneFailsClosedFtf(state)
  if (
    isUnread(connectionSection) ||
    isUnread(fee) ||
    isUnread(overhead) ||
    isUnread(merged) ||
    isUnread(failsClosed) ||
    isUnread(ftf)
  )
    return null
  const outbound = failsClosed.find((f) => f.directions.includes('outbound'))
  // the allowed finality is the record's: a faster-than-finality send the lane refuses (G1) is
  // refused by core's pre-flight with its own reason (`fastOutboundFailsClosed`, review S8c m2)
  const finality = connectionSection?.connection.allowedFinalityConfig
  return {
    ...(finality && { allowedFinalityConfig: finality }),
    ...((fee || overhead) && merged && { tokenTransferFeeConfig: merged }),
    ...(outbound && { failsClosed: { code: outbound.code, reason: outbound.reason } }),
  }
}

/** `OVERRIDE_GROUP_RATE_LIMITED` (burnmint-token-pool `state.rs`): an override the group governs. */
export const OVERRIDE_GROUP_RATE_LIMITED = 2

const sameList = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((v, i) => v === b[i])
const keys = (ks: readonly PublicKey[]) => ks.map((k) => k.toBase58())
/** A decoded CCV list (`'default'` for `INCLUDE_DEFAULT_CCVS`) in the key spelling `keys` uses. */
const recordSpelling = (l: readonly string[]) =>
  l.map((k) => (k === 'default' ? PublicKey.default.toBase58() : k))
/** A mint copy's schedule with its lists in the record's spelling. */
const asRecordKeys = <T extends CcvCopySchedule>(c: T): T => ({
  ...c,
  current: {
    ...c.current,
    outbound: recordSpelling(c.current.outbound),
    inbound: recordSpelling(c.current.inbound),
  },
  pending: c.pending && {
    ...c.pending,
    outbound: recordSpelling(c.pending.outbound),
    inbound: recordSpelling(c.pending.inbound),
  },
})

/** A CCV copy as a schedule: the lists in force and a set still to come (lane or mint copy). */
type CcvCopySchedule = {
  current: { outbound: readonly string[]; inbound: readonly string[]; epoch: bigint }
  pending: {
    outbound: readonly string[]
    inbound: readonly string[]
    epoch: bigint
    activatesAt: bigint
  } | null
}

/** What {@link laneCcvSync} reports. @internal */
export type LaneCcvSync = {
  /** The served copy's epoch. */
  epoch: bigint
  /** Whether transfers enforce the same set now. */
  synced: boolean
  /** The earliest time from which they will not, until a sync. */
  failsClosedAt?: bigint
  /**
   * Which copy transfers read: the lane's own (`ChainConfigV2.ccv_config`) or, on a lane flagged
   * `LANE_FLAG_CCV_FROM_MINT` (2i b3a), the mint's `State` section.
   */
  source: 'lane-copy' | 'mint-copy'
  /**
   * b3a: the mint copy cannot serve the lane (`get_required_ccvs` reverts, transfers fail closed):
   * the program error and why. `synced` is false.
   */
  failure?: MintCcvFailure
}

/** A copy's schedule against the record's at `now` (`require_lane_ccvs_synced` + the upcoming switch). */
function copySync(
  copy: CcvCopySchedule,
  security: IdlPolicySections['security'],
  now: bigint,
): { epoch: bigint; synced: boolean; failsClosedAt?: bigint } {
  const pendingActive = copy.pending && now >= copy.pending.activatesAt
  const inForce = pendingActive && copy.pending ? copy.pending : copy.current
  const recordPending = security.pending
  const recordActive =
    recordPending && now >= BigInt(recordPending.activatesAt.toString())
      ? recordPending
      : security.current
  const synced =
    sameList(inForce.outbound, keys(recordActive.outbound)) &&
    sameList(inForce.inbound, keys(recordActive.inbound))
  const upcoming =
    recordPending && now < BigInt(recordPending.activatesAt.toString()) ? recordPending : null
  const copied =
    upcoming &&
    copy.pending &&
    copy.pending.activatesAt === BigInt(upcoming.activatesAt.toString()) &&
    sameList(copy.pending.outbound, keys(upcoming.outbound)) &&
    sameList(copy.pending.inbound, keys(upcoming.inbound))
  // the copy's own pending set, still to come, that the record no longer schedules
  const orphaned =
    copy.pending && now < copy.pending.activatesAt && !copied ? copy.pending.activatesAt : undefined
  const recordAt = upcoming && !copied ? BigInt(upcoming.activatesAt.toString()) : undefined
  const at =
    orphaned !== undefined && recordAt !== undefined
      ? orphaned < recordAt
        ? orphaned
        : recordAt
      : (orphaned ?? recordAt)
  return { epoch: inForce.epoch, synced, ...(at !== undefined && { failsClosedAt: at }) }
}

/**
 * b3a: the schedule the mint's `State` section serves a flagged lane (`mint_ccv_copy`), or the
 * program's refusal; unread when the `State` was not read.
 * @internal
 */
export function laneMintCcvCopy(
  state: PoolGroupLaneState,
): ReturnType<typeof laneMintCcvSchedule> | Unread {
  const { ext, token } = state
  if (!ext) return unknown('the lane has no pool-group tail')
  if (!token?.data || token.stdLen === undefined)
    return unknown(`the pool State of ${state.mint.toBase58()} was not read`)
  // without a group slot there is no section to find (`StateSections::find` → none)
  if (!token.slot)
    return {
      code: 'MintCcvCopyMissing',
      reason: "the lane reads its CCVs from the mint's State and it has no group tail",
    }
  return laneMintCcvSchedule(token.data, token.stdLen, ext, token.slot.memberIndex, state.selector)
}

/**
 * The CCV copy transfers read against the lane's SECURITY record at the cluster clock
 * (`require_lane_ccvs_synced`): `null` when SECURITY is inline or the lane is unlinked. The copy is
 * the lane's own, or the mint's (2i b3a) on a lane flagged `LANE_FLAG_CCV_FROM_MINT` (`copy:
 * 'lane'` reads the lane's own copy whatever the flag: the CCV sync crank keeps it current for a
 * `lanes_off`). `synced` is whether transfers enforce the same set now; `failsClosedAt` is the
 * earliest time from which they will not, until a sync: the activation of a pending set of the
 * record that the copy lacks, or of a pending set the copy holds that the record no longer
 * schedules (cancelled by `reset_security` on an ownership accept, or replaced). A mint copy that
 * cannot serve (`MintCcvCopyMissing`, `MintCcvCopyWrongSource`, `StateSectionWrongGroup`,
 * `InvalidStateLayout`) is reported as `failure`, never as "no CCVs".
 * @internal
 */
export function laneCcvSync(
  state: PoolGroupLaneState,
  opts: { copy?: 'served' | 'lane' } = {},
): LaneCcvSync | null | Unread {
  const sections = laneSectionsFor(state, 'security')
  if (isUnread(sections)) return sections
  const { ext, v2, now } = state
  if (!sections || !ext || now === undefined) return null
  if (opts.copy !== 'lane' && laneOnMintCopy(ext)) {
    const schedule = laneMintCcvCopy(state)
    if (isUnread(schedule)) return schedule
    if (isMintCcvFailure(schedule))
      return { epoch: 0n, synced: false, source: 'mint-copy', failure: schedule }
    // the mint copy's lists read INCLUDE_DEFAULT_CCVS as 'default' (decodeCCVs), the record's
    // and a lane copy's as the all-zero key: compare in the record's spelling (gate 40, F-15)
    return { ...copySync(asRecordKeys(schedule), sections.security, now), source: 'mint-copy' }
  }
  if (!v2) return unknown('the lane takes SECURITY from a policy but has no ChainConfigV2')
  const laneCopy: CcvCopySchedule = {
    current: { ...v2.lane.ccvs, epoch: ext.ccvEpoch },
    pending: ext.ccvPending,
  }
  return { ...copySync(laneCopy, sections.security, now), source: 'lane-copy' }
}

/**
 * 2i b2: when the lane's SECURITY record is owed an open session's SECURITY change (a copy it
 * follows, or a reset), the time from which transfers fail `GroupSyncPending` for it; `undefined`
 * when not (or the record is not fenced). The CCV view does not check it (review A m-6).
 * @internal
 */
export function laneSecuritySessionAt(state: PoolGroupLaneState): bigint | undefined {
  const { groupSync: sync, ext } = state
  const gcp = state.groupChain?.record
  if (!sync || !gcp?.fenced || !ext) return undefined
  const source = ext.typeSource.security
  const bit = typeBit('security')
  const target =
    source.kind === 'default'
      ? { slot: sync.groupSlot, record: gcp }
      : source.kind === 'policy'
        ? (() => {
            const named = state.named.get(source.slot)
            return named && { slot: groupSyncOpenSlot(sync, named.policy), record: named.record }
          })()
        : undefined
  if (!target?.slot) return undefined
  const { slot, record } = target
  const at = slot.effectiveAt
  return groupSyncRecordStale(slot, at, record.syncedEpoch, inheritsBits(record), bit, false)
    ? at
    : undefined
}

/** The lists a flagged lane's mint copy serves at `now` (b3a), for views. @internal */
export function laneMintCcvLists(
  state: PoolGroupLaneState,
): { outbound: string[]; inbound: string[] } | MintCcvFailure | Unread | null {
  if (!state.ext || !laneOnMintCopy(state.ext) || state.now === undefined) return null
  const schedule = laneMintCcvCopy(state)
  if (isUnread(schedule) || isMintCcvFailure(schedule)) return schedule
  const { outbound, inbound } = mintCcvEffective(schedule, state.now)
  return { outbound, inbound }
}

/**
 * How a receive converts the amount on this lane (2i-c UD-4 revised; `mint_v2/processor.rs:258-280`,
 * `btp/groups.rs` `inbound_decimals_rule`, `btp/pool_data.rs` `validate_source_pool_data` at
 * `7915cf6`):
 * - `rule`: `'fromPoolData'` on a linked lane that applies no inbound threshold (it converts with
 *   the decimals the source pool data reports); `'equal'` on an unlinked lane, or a linked lane whose
 *   SECURITY is inline with an inbound threshold (`get_required_ccvs` sized it with the stored
 *   decimals, so the data must report those);
 * - `emptyDataDecimals`: the decimals empty pool data (a 1.5.0 source pool) converts with: the
 *   mint's own on a linked lane (EVM: same decimals both sides, nothing converted), the stored
 *   remote decimals on a standard lane;
 * - `emptyDataRefused`: under `'equal'` the empty-data decimals must equal the stored ones, so a
 *   linked threshold lane whose mint decimals differ from the stored remote decimals refuses every
 *   empty-data message (`ConfigAndRemotePoolDisagreeOnDecimals`).
 * Long and legacy 32-byte pool data carry their own decimals, which win.
 * @internal
 */
export function laneReceiveDecimals(state: PoolGroupLaneState):
  | {
      rule: 'fromPoolData' | 'equal'
      storedRemoteDecimals: number
      emptyDataDecimals: number
      emptyDataRefused: boolean
    }
  | Unread {
  const stored = state.chainConfig.base.remote.decimals
  const linked = !!state.ext?.poolGroupAddress
  if (!linked)
    return {
      rule: 'equal',
      storedRemoteDecimals: stored,
      emptyDataDecimals: stored,
      emptyDataRefused: false,
    }
  if (!state.token) return unknown("the mint's pool State cannot be read for its decimals")
  const securityInline = state.ext!.typeSource.security.kind === 'inline'
  const thresholds = state.v2?.lane.thresholds
  const threshold =
    securityInline && !!thresholds && thresholds.amount > 0n && thresholds.inbound.length > 0
  const local = state.token.decimals
  return {
    rule: threshold ? 'equal' : 'fromPoolData',
    storedRemoteDecimals: stored,
    emptyDataDecimals: local,
    emptyDataRefused: threshold && local !== stored,
  }
}

/**
 * Why a lane refuses every empty-pool-data message (`EMPTY_POOL_DATA_REFUSED`), or `null`.
 * @internal
 */
export function emptyPoolDataRefusal(
  receive: Exclude<ReturnType<typeof laneReceiveDecimals>, Unread>,
): string | null {
  return receive.emptyDataRefused
    ? `the lane applies an inbound CCV threshold sized with the stored remote decimals (${receive.storedRemoteDecimals}), and empty pool data converts with the mint's (${receive.emptyDataDecimals}): every message from a source pool that sends empty pool data (a 1.5.0 pool) is refused (ConfigAndRemotePoolDisagreeOnDecimals). Messages with pool data reporting ${receive.storedRemoteDecimals} decimals are received`
    : null
}

/** A direction of a lane's transfers. @internal */
export type LaneDirection = 'outbound' | 'inbound'

/** The program errors a lane that is not paused fails its transfers with. @internal */
export type LaneFailsClosedCode =
  | 'BpsFeeAboveGroupMax'
  | 'PolicySecurityStale'
  | 'GroupCcvsNotSynced'
  | 'LaneNotMigrated'
  | 'RateLimitDecimalsUnbound'
  | 'InvalidRateLimitPolicyDecimals'
  | 'RemotePoolRecordNotFound'
  | 'LaneFeeNotFound'
  | 'DestOverheadNotFound'
  | 'InvalidTokenTransferFeeBps'
  | 'InvalidTokenTransferFeeDestBytesOverhead'
  | 'GroupSyncPending'
  | MintCcvFailure['code']
  | MembershipFailureCode
  | ProviderFailureCode

/**
 * The membership rules' program errors (2h group 3, `require_lane_membership` and rule 7): a lane
 * reports them before its pause, as the program checks them first. @internal
 */
export type MembershipFailureCode =
  | 'MemberLaneNotLinked'
  | 'LaneMintNotMember'
  | 'MemberLaneNotCounted'
  | 'SubsetTokenNotFound'

/** The pool-data provider's send errors (2h group 4, `require_provider_lane`). @internal */
export type ProviderFailureCode = 'AdditionalPoolDataConflict' | 'ProviderRequiresLongPoolData'

const MEMBERSHIP_CODES: ReadonlySet<LaneFailsClosedCode> = new Set<MembershipFailureCode>([
  'MemberLaneNotLinked',
  'LaneMintNotMember',
  'MemberLaneNotCounted',
  'SubsetTokenNotFound',
])

/** Whether a fail-closed code is one of the membership rules' (checked before the pause). @internal */
export const isMembershipCode = (code: string): code is MembershipFailureCode =>
  MEMBERSHIP_CODES.has(code as LaneFailsClosedCode)

/** Why a lane that is not paused reverts transfers, and in which directions. @internal */
export type LaneFailsClosed = {
  /** The program error transfers hit. */
  code: LaneFailsClosedCode
  /** The code with the values that cause it. */
  reason: string
  /** The directions that revert with it. */
  directions: readonly LaneDirection[]
  /** A membership code's rule (1-7, design S9 §1.6.1). */
  rule?: MembershipRule
}

/** The seven membership transfer rules (design S9 §1.6.1). @internal */
export type MembershipRule = 1 | 2 | 3 | 4 | 5 | 6 | 7

/**
 * Whether the 2h transfer-path rules of group 2 apply to the lane (`parity_rules_apply`): a linked
 * lane at tail revision 1. A revision-0 lane is exempt until its group's cutover, after which it
 * fails `LaneNotMigrated` first.
 * @internal
 */
export const parityRulesApply = (state: PoolGroupLaneState): boolean =>
  !!state.ext?.poolGroupAddress && state.ext.extRevision >= 1

/** The group's parity cutover, as the lane's chain record mirrors it. */
const cutoverOf = (state: PoolGroupLaneState): boolean => !!state.groupChain?.record.parityCutover

/**
 * The binding of the record RATE_LIMIT comes from (`NamedRecordView.rate_limit_decimals`): the
 * bound decimals, `null` when unbound (always on a version-1 record), `undefined` when RATE_LIMIT is
 * inline or the lane is not linked.
 * @internal
 */
export function laneRateLimitBinding(state: PoolGroupLaneState): number | null | undefined {
  const source = state.ext?.poolGroupAddress ? state.ext.typeSource.rateLimit : undefined
  if (!source || source.kind === 'inline') return undefined
  const record =
    source.kind === 'default' ? state.groupChain?.record : state.named.get(source.slot)?.record
  return record ? poolGroupRecordView(record).rateLimitDecimals : undefined
}

/**
 * The fee config a linked lane's send and quote apply (`resolve_lane_policy_with` §5.5): the fee
 * fields from the Fee source and the destination overhead from the DestOverhead source, each the
 * record's or the lane's own `ChainConfigV2` fields. `null` when the Fee source has none (an
 * inline Fee on a lane without `ChainConfigV2`).
 * @internal
 */
export function laneMergedFee(state: PoolGroupLaneState): TokenTransferFeeConfig | null | Unread {
  const fee = laneSectionsFor(state, 'fee')
  if (isUnread(fee)) return fee
  const overhead = laneSectionsFor(state, 'destOverhead')
  if (isUnread(overhead)) return overhead
  const inline = state.v2?.lane.fee ?? null
  const base = fee ? decodeFeeConfig(fee.fee.tokenTransferFeeConfig) : inline
  if (!base) return null
  const over = overhead ? decodeFeeConfig(overhead.fee.tokenTransferFeeConfig) : inline
  return over
    ? { ...base, destGasOverhead: over.destGasOverhead, destBytesOverhead: over.destBytesOverhead }
    : base
}

/** `MIN_TOKEN_TRANSFER_DEST_BYTES_OVERHEAD` (base-token-pool): the least non-zero bytes overhead. */
const MIN_DEST_BYTES_OVERHEAD = 32

/**
 * G5 (`require_lane_fee`): on a revision-1 linked lane, the merged fee must exist and be enabled,
 * have a gas overhead, both BPS fees below 10,000, and at least 32 bytes. Sends and quotes only.
 * The migration pre-flight runs it alone, so an earlier failure of the lane never hides it.
 * @internal
 */
export function laneFeeFailure(
  state: PoolGroupLaneState,
): { code: LaneFailsClosedCode; reason: string } | undefined | Unread {
  if (!parityRulesApply(state)) return undefined
  const fee = laneMergedFee(state)
  if (isUnread(fee)) return fee
  if (!fee?.isEnabled)
    return {
      code: 'LaneFeeNotFound',
      reason:
        "LaneFeeNotFound: the lane's merged fee is missing or disabled, so every send and fee quote reverts (no FeeQuoter fallback on a linked lane)",
    }
  if (fee.destGasOverhead === 0)
    return {
      code: 'DestOverheadNotFound',
      reason: "DestOverheadNotFound: the lane's DestOverhead has no destination gas overhead",
    }
  const bps = Math.max(fee.finalityTransferFeeBps, fee.fastFinalityTransferFeeBps)
  if (bps >= 10_000)
    return {
      code: 'InvalidTokenTransferFeeBps',
      reason: `InvalidTokenTransferFeeBps: the lane's fee charges ${bps} bps, which must be below 10,000`,
    }
  if (fee.destBytesOverhead < MIN_DEST_BYTES_OVERHEAD)
    return {
      code: 'InvalidTokenTransferFeeDestBytesOverhead',
      reason: `InvalidTokenTransferFeeDestBytesOverhead: the lane's DestOverhead has ${fee.destBytesOverhead} destination bytes, below ${MIN_DEST_BYTES_OVERHEAD}`,
    }
  return undefined
}

type Failure = { code: LaneFailsClosedCode; reason: string } | undefined | Unread

/** RATE_LIMIT's decimals check at transfer time (`require_rate_limit_decimals`, G2). */
function decimalsFailure(state: PoolGroupLaneState): Failure {
  const binding = laneRateLimitBinding(state)
  if (binding === undefined) {
    // RATE_LIMIT from a record whose binding is unknown: the record could not be read
    const source = state.ext?.poolGroupAddress ? state.ext.typeSource.rateLimit : undefined
    return source && source.kind !== 'inline'
      ? unknown("the lane's RATE_LIMIT record cannot be read")
      : undefined
  }
  if (binding === null)
    return cutoverOf(state)
      ? {
          code: 'RateLimitDecimalsUnbound',
          reason:
            "RateLimitDecimalsUnbound: the lane's RATE_LIMIT record is not bound to decimals and the group has passed its parity cutover",
        }
      : undefined
  if (!state.token) return unknown("the mint's pool State cannot be read for its decimals")
  return binding !== state.token.decimals
    ? {
        code: 'InvalidRateLimitPolicyDecimals',
        reason: `InvalidRateLimitPolicyDecimals: the lane's RATE_LIMIT record is bound to ${binding} decimals, the mint has ${state.token.decimals}`,
      }
    : undefined
}

/** RemotePool from a record with no pools (`RemotePoolRecordNotFound`): revision 1, or after cutover. */
function remotePoolFailure(state: PoolGroupLaneState): Failure {
  const record = laneSectionsFor(state, 'remotePool')
  if (isUnread(record)) return record
  if (!record || !(parityRulesApply(state) || cutoverOf(state))) return undefined
  return record.connection.remotePools.length
    ? undefined
    : {
        code: 'RemotePoolRecordNotFound',
        reason:
          "RemotePoolRecordNotFound: the lane's RemotePool record holds no remote pool, so its transfers revert",
      }
}

/** FEE from a record above the cap the chain record mirrors (`BpsFeeAboveGroupMax`). */
function feeCapFailure(state: PoolGroupLaneState): Failure {
  const fee = laneSectionsFor(state, 'fee')
  if (isUnread(fee)) return fee
  const gcp = state.groupChain?.record
  if (!fee || !gcp?.maxBpsFeeSet) return undefined
  const { finalityBpsFee, fastFinalityBpsFee } = fee.fee.tokenTransferFeeConfig
  const bps = Math.max(finalityBpsFee, fastFinalityBpsFee)
  return bps > gcp.maxBpsFee
    ? {
        code: 'BpsFeeAboveGroupMax',
        reason: `BpsFeeAboveGroupMax: the lane's FEE policy charges ${bps} bps, above the pool group's cap of ${gcp.maxBpsFee} bps`,
      }
    : undefined
}

/** SECURITY from a named record of an older security generation (`PolicySecurityStale`). */
function staleSecurityFailure(state: PoolGroupLaneState): Failure {
  const source = state.ext?.poolGroupAddress ? state.ext.typeSource.security : undefined
  if (source?.kind !== 'policy') return undefined
  const record = state.named.get(source.slot)
  const group = state.groupChain?.record.securityGeneration
  return record && group !== undefined && record.record.securityGeneration !== group
    ? {
        code: 'PolicySecurityStale',
        reason: `PolicySecurityStale: the SECURITY record is of security generation ${record.record.securityGeneration}, the pool group's is ${group}`,
      }
    : undefined
}

/** A revision-0 linked lane after its group's cutover (`LaneNotMigrated`, every transfer path). */
function notMigratedFailure(state: PoolGroupLaneState): Failure {
  return state.ext?.poolGroupAddress && cutoverOf(state) && state.ext.extRevision < 1
    ? {
        code: 'LaneNotMigrated',
        reason:
          'LaneNotMigrated: the lane is at tail revision 0 and its pool group has passed its parity cutover, so every transfer and fee quote reverts',
      }
    : undefined
}

/**
 * The CCV copy transfers read out of step with the lane's SECURITY record (`GroupCcvsNotSynced`);
 * on a flagged lane (b3a) a mint copy that cannot serve comes first (`MintCcvCopyMissing`,
 * `MintCcvCopyWrongSource`, `StateSectionWrongGroup`, `InvalidStateLayout`: `state_mint_ccv_copy`
 * runs before `require_lane_ccvs_synced`).
 */
function ccvSyncFailure(state: PoolGroupLaneState): Failure {
  const sync = laneCcvSync(state)
  if (isUnread(sync)) return sync
  if (sync?.failure)
    return { code: sync.failure.code, reason: `${sync.failure.code}: ${sync.failure.reason}` }
  return sync && !sync.synced
    ? {
        code: 'GroupCcvsNotSynced',
        reason:
          sync.source === 'mint-copy'
            ? "GroupCcvsNotSynced: the mint's CCV copy differs from the lane's SECURITY record: run syncPoolGroupMemberCCVs with the chain's record"
            : "GroupCcvsNotSynced: the lane's CCV copy differs from its SECURITY record",
      }
    : undefined
}

/** `SEND_TYPES` / `RECEIVE_TYPES` (`btp/groups.rs`): the types each direction's stale check reads. */
const TRANSFER_TYPES: Record<LaneDirection, readonly LaneRecordType[]> = {
  outbound: ['connection', 'fee', 'rateLimit', 'security', 'remotePool', 'destOverhead'],
  inbound: ['remotePool', 'rateLimit', 'security'],
}

/** A record's six-type `inherits_default` (`inherits_v2`). */
const inheritsBits = (record: { version: number; inheritsDefault: number }): number =>
  record.version < 2 ? deriveV1Inherits(record.inheritsDefault) : record.inheritsDefault & 0b11_1111

/**
 * 2i b2 (`SyncView::require_lane_synced`, before the security generation and every hook): on a
 * lane of a fenced group, a record not stamped by its open session from `effective_at` for a type
 * the lane reads from it (`GroupSyncPending`, both directions; the UID factory too).
 */
function groupSyncFailure(direction: LaneDirection): (state: PoolGroupLaneState) => Failure {
  return (state) => {
    const { groupSync: sync, ext, now } = state
    const gcp = state.groupChain?.record
    if (!sync || !gcp?.fenced || !ext || now === undefined) return undefined
    let groupSupplies = 0
    const namedSupplies = new Map<number, number>()
    for (const type of TRANSFER_TYPES[direction]) {
      const source = ext.typeSource[type]
      if (source.kind === 'default') groupSupplies |= typeBit(type)
      else if (source.kind === 'policy')
        namedSupplies.set(source.slot, (namedSupplies.get(source.slot) ?? 0) | typeBit(type))
    }
    // the UID factory is read through the group record only (`require_lane_synced`: named
    // records pass `factory_read = false`)
    const stale = (
      slot: PoolGroupSync['groupSlot'] | undefined,
      record: { version: number; inheritsDefault: number; syncedEpoch: number },
      supplies: number,
      factoryRead: boolean,
    ) =>
      !!slot &&
      groupSyncRecordStale(
        slot,
        now,
        record.syncedEpoch,
        inheritsBits(record),
        supplies,
        factoryRead,
      )
    const pending = (what: string, factory: boolean) => ({
      code: 'GroupSyncPending' as const,
      reason: `GroupSyncPending: ${what} is owed a paged write of its group's open session and the session's effective time has passed: page it (syncPoolGroupRecords, permissionless)${factory ? '. The session changes the UID factory, which a fee quote does not read: a quote can pass while the send fails' : ''}`,
    })
    const factory = (sync.groupSlot.dirtyTypes & GROUP_SYNC_DIRTY_FACTORY) !== 0
    if (stale(sync.groupSlot, gcp, groupSupplies, true))
      return pending('the group chain record', factory)
    for (const [slot, supplies] of namedSupplies) {
      const named = state.named.get(slot)
      if (named && stale(groupSyncOpenSlot(sync, named.policy), named.record, supplies, false))
        return pending(`the policy slot ${slot} record`, false)
    }
    return undefined
  }
}

/**
 * The membership rules of a lane's transfers (2h group 3), in the program's order: after the lane
 * integrity checks (the link marker, `LaneLinkMismatch`; the chain record, `GroupChainPolicyMissing`:
 * both report the lane unreadable before this runs) and before every pause and group 1-2 rule.
 * `require_lane_membership` (`base-token-pool/src/groups.rs:2460-2503` at chainlink-ccip-solana-2h
 * 5c03c42) on the mint's 64-byte slot `T` (none: no rule), then rule 7 in `load_lane_group_chain`
 * (`burnmint-token-pool/src/state.rs:1807-1851`). Both directions alike (send, receive and
 * `get_fee`; the 1.6 entry points apply rule 1 only, `require_unlinked_lane_allowed`):
 * 1. unlinked lane, `T.member`: `MemberLaneNotLinked`;
 * 2. linked, `T.member`, another group: `LaneMintNotMember`;
 * 3. linked, not a member, `T.left` of this group: `LaneMintNotMember`;
 * 4. hand-linked, `T.member` of this group, not `memberCounted`: `MemberLaneNotCounted`;
 * 5. group-driven, `T.member` of this group, another member index: `LaneMintNotMember`;
 * 6. linked, the chain record cut over, the mint not a bound member of this group: `LaneMintNotMember`;
 * 7. hand-linked, cut over, CONNECTION from the chain record, record mode `Subset` not admitting the
 *    slot's member index (0 without a slot): `SubsetTokenNotFound`.
 * @returns The failure, `undefined` when the rules pass, or why the slot cannot be read.
 * @internal
 */
export function laneMembershipFailure(
  state: PoolGroupLaneState,
): (Failure & { rule: MembershipRule }) | undefined | Unread {
  if (!state.token) {
    // the reader read the State and could not decode it: the rules cannot be judged
    if (state.tokenRead) return unknown("the mint's pool State cannot be read for its membership")
    return undefined // a lane state built without its State (no claim)
  }
  const tail = state.token.slot
  const member = tail?.member ? tail : null
  const ext = state.ext
  const group = ext?.poolGroupAddress
  const mint = state.mint.toBase58()
  const fail = (
    rule: MembershipRule,
    code: MembershipFailureCode,
    why: string,
  ): Failure & { rule: MembershipRule } => ({ code, reason: `${code}: ${why}`, rule })
  if (!ext || !group)
    return member
      ? fail(
          1,
          'MemberLaneNotLinked',
          `${mint} is a bound member of the pool group ${member.group}, and a member has no lane outside its group (rule 1), so this unlinked lane's transfers revert`,
        )
      : undefined
  if (member) {
    if (member.group !== group)
      return fail(
        2,
        'LaneMintNotMember',
        `the lane is linked to the pool group ${group}, and ${mint} is a bound member of ${member.group} (rule 2)`,
      )
    if (ext.groupDriven) {
      if (ext.memberIndex !== member.memberIndex)
        return fail(
          5,
          'LaneMintNotMember',
          `the group-driven lane carries member index ${ext.memberIndex}, and ${mint} is member ${member.memberIndex} (rule 5)`,
        )
    } else if (!ext.memberCounted)
      return fail(
        4,
        'MemberLaneNotCounted',
        `the hand-linked lane is not counted in ${mint}'s membership of ${group} (rule 4)`,
      )
  } else if (tail?.left && tail.group === group)
    return fail(
      3,
      'LaneMintNotMember',
      `${mint} left the pool group ${group}, and the lane still links to it (rule 3)`,
    )
  const record = state.groupChain?.record
  if (!record) return undefined // the chain record is read with the lane (else: unreadable)
  if (record.parityCutover && !(member && member.group === group))
    return fail(
      6,
      'LaneMintNotMember',
      `the pool group ${group} has passed its parity cutover, after which only its bound members' lanes transfer, and ${mint} is not one (rule 6)`,
    )
  if (
    !ext.groupDriven &&
    record.parityCutover &&
    'subset' in record.laneMode &&
    ext.typeSource.connection.kind === 'default' &&
    !poolGroupChainAdmits(record, state.groupChain!.data, tail?.memberIndex ?? 0)
  )
    return fail(
      7,
      'SubsetTokenNotFound',
      `the hand-linked lane takes CONNECTION from the chain record, whose subset does not admit member ${tail?.memberIndex ?? 0} (rule 7)`,
    )
  return undefined
}

/**
 * The policy engine a linked lane's sends call (`effective_hook`, `burnmint-token-pool/src/state.rs`
 * at 5c03c42): the lane's inline hook while SECURITY is inline, else its SECURITY record's hook.
 * `null` for none, or on an unlinked lane.
 * @internal
 */
export function laneSendEngine(
  state: PoolGroupLaneState,
): { providesPoolData: boolean; onSend: boolean } | null | Unread {
  if (!state.ext?.poolGroupAddress) return null
  const engine =
    state.ext.typeSource.security.kind === 'inline'
      ? state.ext.inlineHook?.policyEngine
      : (() => {
          const sections = laneSectionsFor(state, 'security')
          if (isUnread(sections)) return sections
          return sections
            ? decodeSections(sections, 0n, state.selector).security.hook?.policyEngine
            : null
        })()
  if (isUnread(engine)) return engine
  return engine ? { providesPoolData: !!engine.providesPoolData, onSend: engine.onSend } : null
}

/**
 * Whether the lane's sends draw pool data from a provider: its send engine (see
 * {@link laneSendEngine}) has `providesPoolData` and runs on send.
 * @internal
 */
export function laneHasProvider(state: PoolGroupLaneState): boolean | Unread {
  const engine = laneSendEngine(state)
  if (isUnread(engine)) return engine
  return !!engine?.providesPoolData && engine.onSend
}

/**
 * G12 on send (`require_provider_lane`, `hook_checks.rs:126-139` at 5c03c42, after the CCV sync and
 * before G5): a lane whose SECURITY engine provides pool data fails `AdditionalPoolDataConflict`
 * with a UID, then `ProviderRequiresLongPoolData` when it sends the legacy format.
 */
function providerFailure(state: PoolGroupLaneState): Failure {
  const provides = laneHasProvider(state)
  if (isUnread(provides)) return provides
  if (!provides) return undefined
  if ((state.ext?.uid ?? null) !== null)
    return {
      code: 'AdditionalPoolDataConflict',
      reason:
        'AdditionalPoolDataConflict: the lane sends a UID and its SECURITY engine provides pool data, so every send reverts',
    }
  const format = laneFormat(state)
  if (isUnread(format)) return format
  return format === 'long'
    ? undefined
    : {
        code: 'ProviderRequiresLongPoolData',
        reason:
          'ProviderRequiresLongPoolData: the lane sends the legacy pool-data format and its SECURITY engine provides pool data, so every send reverts',
      }
}

/**
 * The checks each direction's transfer runs, in the program's order. Send (`burn_v2`):
 * `require_named_security_current`, then `resolve_lane_policy_with` over `SEND_TYPES` (cutover,
 * Connection, Fee cap, RateLimit decimals, Security, RemotePool), `require_lane_ccvs_synced`, then
 * `require_lane_fee` (G5). Receive (`mint_v2`): the same over `RECEIVE_TYPES` (RemotePool,
 * RateLimit, Security), with no fee.
 */
const CHECKS: Record<LaneDirection, readonly ((state: PoolGroupLaneState) => Failure)[]> = {
  outbound: [
    groupSyncFailure('outbound'),
    staleSecurityFailure,
    notMigratedFailure,
    feeCapFailure,
    decimalsFailure,
    remotePoolFailure,
    ccvSyncFailure,
    providerFailure,
    laneFeeFailure,
  ],
  inbound: [
    groupSyncFailure('inbound'),
    staleSecurityFailure,
    notMigratedFailure,
    remotePoolFailure,
    decimalsFailure,
    ccvSyncFailure,
  ],
}

/**
 * Why transfers on the lane revert although it is not paused, per direction: the first program
 * error each direction's path hits, in the program's order ({@link CHECKS}). A code that is the
 * first failure of both directions is one entry with both. The membership rules come first
 * ({@link laneMembershipFailure}, both directions; on an unlinked lane rule 1 is the only rule).
 *
 * - SECURITY: a named record of an older security generation (`PolicySecurityStale`), or a CCV
 *   copy out of step with its record (`GroupCcvsNotSynced`): both directions.
 * - FEE from a policy whose BPS fee is above the cap the chain record mirrors
 *   (`BpsFeeAboveGroupMax`, a cap lowered after the fee was written applies at once): sends only.
 * - 2h: a revision-0 lane after the cutover (`LaneNotMigrated`, both); RATE_LIMIT from a record
 *   bound to other decimals than the mint's (`InvalidRateLimitPolicyDecimals`, any revision, before
 *   the cutover too) or unbound after the cutover (`RateLimitDecimalsUnbound`), both; RemotePool
 *   from a record with no pools on a revision-1 lane or after the cutover
 *   (`RemotePoolRecordNotFound`, both); G5 on a revision-1 lane (`LaneFeeNotFound`,
 *   `DestOverheadNotFound`, `InvalidTokenTransferFeeBps`,
 *   `InvalidTokenTransferFeeDestBytesOverhead`), sends and quotes only.
 * - 2h group 4: a SECURITY engine that provides pool data on a lane with a UID
 *   (`AdditionalPoolDataConflict`) or sending legacy data (`ProviderRequiresLongPoolData`), sends
 *   only, after the CCV sync.
 *
 * Faster-than-finality transfers have their own rule ({@link laneFailsClosedFtf}).
 * @returns The failures (empty when transfers pass), or why the lane cannot be judged.
 * @internal
 */
export function laneFailsClosed(state: PoolGroupLaneState): LaneFailsClosed[] | Unread {
  const out: LaneFailsClosed[] = []
  // the membership rules come first, both ways alike (S9c); an unlinked lane has no other rule
  const membership = laneMembershipFailure(state)
  if (isUnread(membership)) return membership
  if (membership) return [{ ...membership, directions: ['outbound', 'inbound'] }]
  if (!state.ext?.poolGroupAddress) return []
  for (const direction of ['outbound', 'inbound'] as const) {
    for (const check of CHECKS[direction]) {
      const failure = check(state)
      if (isUnread(failure)) return failure
      if (!failure) continue
      const same = out.find((f) => f.code === failure.code)
      if (same) same.directions = [...same.directions, direction]
      else out.push({ ...failure, directions: [direction] })
      break
    }
  }
  return out
}

/**
 * G1 (`consume_rate_limit_in_group` with `ftf_required`): on a revision-1 linked lane with
 * RATE_LIMIT from a record whose FTF config is enabled in a direction, a faster-than-finality
 * transfer that way needs the lane's group-governed FTF override, else it reverts
 * (`FtfRateLimitBucketMissing`). Full-finality transfers are unaffected; a revision-0 lane keeps
 * the 2g fallback (the default bucket). Per direction, the reason, when it applies.
 * @returns The reasons (empty when FTF transfers pass), or why it cannot be judged.
 * @internal
 */
export function laneFailsClosedFtf(
  state: PoolGroupLaneState,
): { outbound?: string; inbound?: string } | Unread {
  if (!parityRulesApply(state)) return {}
  const rateLimit = laneSectionsFor(state, 'rateLimit')
  if (isUnread(rateLimit)) return rateLimit
  if (!rateLimit || state.ftfOverride === 'governed') return {}
  if (state.ftfOverride === undefined) return unknown("the lane's FTF override cannot be read")
  const why = (d: LaneDirection) =>
    `FtfRateLimitBucketMissing: the lane's RATE_LIMIT record limits faster-than-finality ${d} transfers, and the lane has no group-governed FTF override (${state.ftfOverride === 'missing' ? 'none' : 'a standard one'}), so they revert: send with full finality, disable the record's FTF limit, or run initPoolGroupLaneFtfBuckets then resetPoolGroupLaneBuckets`
  const r = rateLimit.rateLimit
  return {
    ...(r.ftfOutbound.enabled && { outbound: why('outbound') }),
    ...(r.ftfInbound.enabled && { inbound: why('inbound') }),
  }
}

/** The finding code, record type and fix of each {@link laneFailsClosed} code. */
const FAILS_CLOSED_FINDINGS: Record<
  LaneFailsClosedCode,
  { check: MultiTokenPoolLaneCheck; recordType: LaneRecordType; fix: string }
> = {
  BpsFeeAboveGroupMax: {
    check: 'TRANSFER_FEE_ABOVE_CAP',
    recordType: 'fee',
    fix: "lower the FEE policy's BPS fees to the cap",
  },
  PolicySecurityStale: { check: 'CCVS_NOT_SYNCED', recordType: 'security', fix: 'sync the lane' },
  GroupCcvsNotSynced: { check: 'CCVS_NOT_SYNCED', recordType: 'security', fix: 'sync the lane' },
  GroupSyncPending: {
    check: 'GROUP_SYNC_PENDING',
    recordType: 'security',
    fix: 'page the open session to completion (syncPoolGroupRecords, permissionless)',
  },
  MintCcvCopyMissing: {
    check: 'CCVS_NOT_SYNCED',
    recordType: 'security',
    fix: "run syncPoolGroupMemberCCVs for the member's SECURITY source (permissionless)",
  },
  MintCcvCopyWrongSource: {
    check: 'CCVS_NOT_SYNCED',
    recordType: 'security',
    fix: "run syncPoolGroupMemberCCVs for the member's assigned SECURITY source with the lane: it moves the lane on if it follows the member, off otherwise",
  },
  StateSectionWrongGroup: {
    check: 'CCVS_NOT_SYNCED',
    recordType: 'security',
    fix: "run syncPoolGroupMemberCCVs: it rewrites the section for the mint's current membership",
  },
  InvalidStateLayout: {
    check: 'STATE_LAYOUT_INVALID',
    recordType: 'security',
    fix: "the mint's State sections are malformed and every section writer refuses them (the member sync too): move the lane's SECURITY (assignPoolGroupLanePolicies, which drops the flag) or report it for a program fix",
  },
  LaneNotMigrated: {
    check: 'LANE_NOT_MIGRATED',
    recordType: 'connection',
    fix: 'run migratePoolGroupLanes (permissionless) for the chain',
  },
  RateLimitDecimalsUnbound: {
    check: 'DECIMALS_UNBOUND',
    recordType: 'rateLimit',
    fix: 'bind the record with bindPoolGroupRateLimitDecimals',
  },
  InvalidRateLimitPolicyDecimals: {
    check: 'DECIMALS_MISMATCH',
    recordType: 'rateLimit',
    fix: 'use RATE_LIMIT inline for this token, or a named RATE_LIMIT policy bound to its decimals',
  },
  RemotePoolRecordNotFound: {
    check: 'REMOTE_POOL_RECORD_EMPTY',
    recordType: 'remotePool',
    fix: "give the record remote pools (in 'long'), or move RemotePool inline",
  },
  LaneFeeNotFound: {
    check: 'FEE_NOT_ENABLED',
    recordType: 'fee',
    fix: "enable the fee on the lane's FEE source",
  },
  DestOverheadNotFound: {
    check: 'DEST_GAS_OVERHEAD_TOO_LOW',
    recordType: 'destOverhead',
    fix: "set a destination gas overhead on the lane's DestOverhead source",
  },
  InvalidTokenTransferFeeBps: {
    check: 'TRANSFER_FEE_ABOVE_CAP',
    recordType: 'fee',
    fix: "lower the lane's BPS fees below 10,000",
  },
  InvalidTokenTransferFeeDestBytesOverhead: {
    check: 'DEST_BYTES_OVERHEAD_TOO_LOW',
    recordType: 'destOverhead',
    fix: "set at least 32 destination bytes on the lane's DestOverhead source",
  },
  MemberLaneNotLinked: {
    check: 'MEMBER_LANE_UNLINKED',
    recordType: 'connection',
    fix: "link it to the member's group (after its bind), close it, or leave the group",
  },
  LaneMintNotMember: {
    check: 'MINT_NOT_MEMBER',
    recordType: 'connection',
    fix: 'unlink it (token owner) or detach it (detachPoolGroupMemberLanes, a group role); join and bind the mint to use this group, or close and rematerialize a driven lane of another member index',
  },
  MemberLaneNotCounted: {
    check: 'MEMBER_LANE_UNCOUNTED',
    recordType: 'connection',
    fix: 'bindPoolGroupMembers with this lane',
  },
  SubsetTokenNotFound: {
    check: 'SUBSET_EXCLUDED',
    recordType: 'connection',
    fix: "admit the member in the chain's subset (setPoolGroupChainLanes), or move CONNECTION inline",
  },
  AdditionalPoolDataConflict: {
    check: 'POOL_DATA_PROVIDER_CONFLICT',
    recordType: 'security',
    fix: "clear the lane's UID (setPoolGroupLanePoolData), or the engine's providesPoolData",
  },
  ProviderRequiresLongPoolData: {
    check: 'POOL_DATA_PROVIDER_CONFLICT',
    recordType: 'security',
    fix: "set the lane's pool-data format to 'long' (setPoolGroupLanePoolData), or clear the engine's providesPoolData",
  },
}

/** The finding code, record type and fix of a {@link laneFailsClosed} code. @internal */
export function laneFailsClosedFinding(code: LaneFailsClosedCode): {
  check: MultiTokenPoolLaneCheck
  recordType: LaneRecordType
  fix: string
} {
  return FAILS_CLOSED_FINDINGS[code]
}

/** The FTF finding (`FtfRateLimitBucketMissing`). @internal */
export const FTF_FAILS_CLOSED_FINDING = {
  check: 'FTF_BUCKET_MISSING',
  recordType: 'rateLimit',
  fix: 'run initPoolGroupLaneFtfBuckets then resetPoolGroupLaneBuckets, or disable the record FTF limit',
} as const satisfies ReturnType<typeof laneFailsClosedFinding>

/**
 * A fail-closed code as the record a send pre-flight reports missing (core's
 * `CCIPLaneConfigIncompleteError`): the record type whose state reverts the transfer.
 * @internal
 */
export const laneFailsClosedRecordType = (code: LaneFailsClosedCode): LaneRecordType =>
  FAILS_CLOSED_FINDINGS[code].recordType
