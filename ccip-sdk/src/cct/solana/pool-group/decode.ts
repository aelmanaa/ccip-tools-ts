/**
 * Converts IDL-decoded pool-group accounts into the public read types.
 *
 * @packageDocumentation
 */

import { Buffer } from 'buffer'

import type { IdlTypes } from '@coral-xyz/anchor'
import { PublicKey } from '@solana/web3.js'

import type { LaneRecordType, TokenTransferFeeConfig } from '../../../chain.ts'
import type { BurnmintTokenPoolGroups } from '../../../solana/idl/pool-groups-f227fc7/BURN_MINT_TOKEN_POOL.ts'
import { decodeTokenPoolFinality } from '../../../solana/token-pool.ts'
import type { RateLimitConfig } from '../../rate-limit.ts'
import { decodeRemoteAddress } from '../../remote-address.ts'
import type { IdlPolicySections } from './lane.ts'
import {
  type PoolGroupCCVSet,
  type PoolGroupHookConfig,
  type PoolGroupLaneMode,
  type PoolGroupParityState,
  type PoolGroupPolicyClass,
  type PoolGroupSections,
  POOL_GROUP_POLICY_CLASSES,
} from './types.ts'

type Types = IdlTypes<BurnmintTokenPoolGroups>

const DEFAULT_KEY = PublicKey.default

/** `Pubkey::default()` → `null`. @internal */
export const keyOrNull = (key: PublicKey): string | null =>
  key.equals(DEFAULT_KEY) ? null : key.toBase58()

/** `INCLUDE_DEFAULT_CCVS` (the all-zero key) reads as `'default'`. */
const ccv = (key: PublicKey) => (key.equals(DEFAULT_KEY) ? 'default' : key.toBase58())

/** Converts a CCV list (`INCLUDE_DEFAULT_CCVS` as `'default'`). @internal */
export const decodeCCVs = (keys: readonly PublicKey[]): string[] => keys.map(ccv)

/** IDL `RateLimitConfig` → the shared `RateLimitConfig`. @internal */
export function decodeRateLimitConfig(cfg: Types['RateLimitConfig']): RateLimitConfig {
  return cfg.enabled
    ? {
        enabled: true,
        capacity: BigInt(cfg.capacity.toString()),
        rate: BigInt(cfg.rate.toString()),
      }
    : {
        enabled: false,
        capacity: BigInt(cfg.capacity.toString()),
        rate: BigInt(cfg.rate.toString()),
      }
}

/** IDL `TokenTransferFeeConfig` → the core `TokenTransferFeeConfig`. @internal */
export function decodeFeeConfig(fee: Types['TokenTransferFeeConfig']): TokenTransferFeeConfig {
  return {
    destGasOverhead: fee.destGasOverhead,
    destBytesOverhead: fee.destBytesOverhead,
    finalityFeeUSDCents: fee.finalityFee,
    fastFinalityFeeUSDCents: fee.fastFinalityFee,
    finalityTransferFeeBps: fee.finalityBpsFee,
    fastFinalityTransferFeeBps: fee.fastFinalityBpsFee,
    isEnabled: fee.isEnabled,
  }
}

function decodeCCVSet(set: Types['CcvSet']): PoolGroupCCVSet {
  return {
    outbound: decodeCCVs(set.outbound),
    inbound: decodeCCVs(set.inbound),
    epoch: BigInt(set.epoch.toString()),
  }
}

/** IDL `HookConfig` → {@link PoolGroupHookConfig}. @internal */
export function decodeHookConfig(hook: Types['HookConfig']): PoolGroupHookConfig {
  const engine = hook.policyEngine
  return {
    allowlist: hook.allowlist?.toBase58() ?? null,
    blocklist: hook.blocklist?.toBase58() ?? null,
    policyEngine: engine
      ? {
          program: engine.program.toBase58(),
          staticAccounts: engine.staticAccounts.map((k) => k.toBase58()),
          writableStatics: engine.staticAccounts.flatMap((_, i) =>
            (engine.writableStatics >> i) & 1 ? [i] : [],
          ),
          onSend: engine.onSend,
          onReceive: engine.onReceive,
          // bit 7 is no static (`PolicyEngineConfig::static_writable` masks it)
          providesPoolData: (engine.writableStatics & ENGINE_PROVIDES_POOL_DATA) !== 0,
          // bit 6 (2i a13): the engine is called with its scoped hook authority
          ...((engine.writableStatics & ENGINE_SCOPED_AUTHORITY) !== 0 && {
            scopedAuthority: true,
          }),
        }
      : null,
  }
}

/**
 * `ENGINE_PROVIDES_POOL_DATA` (`btp/groups.rs:465` at `7b2843b`): `PolicyEngineConfig.writable_statics`
 * bit 7, the engine provides the additional pool data on send (G12).
 * @internal
 */
export const ENGINE_PROVIDES_POOL_DATA = 1 << 7

/**
 * `ENGINE_SCOPED_AUTHORITY` (`btp/groups.rs:490` at `6b40498`): `writable_statics` bit 6, the engine
 * is called (attach, detach, `check_transfer`) with the scoped hook authority of (engine, policy
 * scope, chain) instead of the group's 2h one (2i a13). Every new attachment on a 2i program sets it.
 * @internal
 */
export const ENGINE_SCOPED_AUTHORITY = 1 << 6

/**
 * IDL `PolicySections` → {@link PoolGroupSections}, at the cluster time `now`: SECURITY reports the
 * set in force (a pending set that has activated is folded into `current`, as `compact` and
 * `effective_at` do), so `pending` is only a set still to come. Remote pools are decoded for
 * `remoteChainSelector`'s family; a record without a chain (a group or policy default) keeps them as
 * `0x` hex.
 * @internal
 */
export function decodeSections(
  sections: IdlPolicySections,
  now: bigint,
  remoteChainSelector?: bigint,
): PoolGroupSections {
  const { connection, fee, rateLimit, security } = sections
  // as `SecurityPolicy::effective_at`: a pending set whose time has come is the set in force
  const activated =
    security.pending !== null && now >= BigInt(security.pending.activatesAt.toString())
  return {
    connection: {
      remotePools: connection.remotePools.map((pool) => {
        const bytes = Buffer.from(pool.address.address)
        return {
          address:
            remoteChainSelector === undefined
              ? `0x${bytes.toString('hex')}`
              : decodeRemoteAddress(bytes, remoteChainSelector),
          allowLegacyPoolData: pool.allowLegacyPoolData,
        }
      }),
      poolDataFormat: 'long' in connection.poolDataFormat ? 'long' : 'legacy',
      allowedFinality: decodeTokenPoolFinality(connection.allowedFinalityConfig),
    },
    fee: { tokenTransferFeeConfig: decodeFeeConfig(fee.tokenTransferFeeConfig) },
    rateLimit: {
      outbound: decodeRateLimitConfig(rateLimit.outbound),
      inbound: decodeRateLimitConfig(rateLimit.inbound),
      fastFinalityOutbound: decodeRateLimitConfig(rateLimit.ftfOutbound),
      fastFinalityInbound: decodeRateLimitConfig(rateLimit.ftfInbound),
    },
    security: {
      current: decodeCCVSet(activated ? security.pending! : security.current),
      pending:
        security.pending && !activated
          ? {
              ...decodeCCVSet(security.pending),
              activatesAt: BigInt(security.pending.activatesAt.toString()),
            }
          : null,
      allowDroppingDefaultCCVs: security.allowDroppingDefaultCcvs,
      hook: security.hook ? decodeHookConfig(security.hook) : null,
    },
  }
}

/** A `PolicyClass::bit` mask → its classes. @internal */
export function decodeClassBits(bits: number): PoolGroupPolicyClass[] {
  return POOL_GROUP_POLICY_CLASSES.filter((_, i) => (bits >> i) & 1)
}

/**
 * The six EVM policy types in the program's `PolicyType` index order (2h, `btp/groups.rs:129-152`):
 * the index is the type's bit in a `classes` / `inherits_default` mask and its slot in a
 * `type_source[6]`. Bits 0-3 are the four {@link POOL_GROUP_POLICY_CLASSES} bits.
 * @internal
 */
export const POOL_GROUP_POLICY_TYPES = [
  'connection',
  'fee',
  'rateLimit',
  'security',
  'remotePool',
  'destOverhead',
] as const satisfies readonly LaneRecordType[]

/** `PolicyType::index` of each type. @internal */
export const POLICY_TYPE_INDEX: Record<LaneRecordType, 0 | 1 | 2 | 3 | 4 | 5> = {
  connection: 0,
  fee: 1,
  rateLimit: 2,
  security: 3,
  remotePool: 4,
  destOverhead: 5,
}

/** `PolicyType::bit`. @internal */
export const typeBit = (type: LaneRecordType): number => 1 << POLICY_TYPE_INDEX[type]

/** A 6-bit `PolicyType` mask → its types, in index order. @internal */
export function decodeTypeBits(bits: number): LaneRecordType[] {
  return POOL_GROUP_POLICY_TYPES.filter((_, i) => (bits >> i) & 1)
}

/** The four class bits (`INHERIT_ALL_CLASSES`). */
const CLASS_BITS = 0b1111

/**
 * A version-1 (2a-2g) `classes` mask read as version 2 (`expand_v1_classes`, `btp/groups.rs:190`): a
 * policy carrying CONNECTION carries RemotePool, one carrying FEE carries DestOverhead. Idempotent
 * on a 2h mask's class bits.
 * @internal
 */
export function expandV1Classes(classes: number): number {
  const c = classes & CLASS_BITS
  return c | ((c & typeBit('connection')) << 4) | ((c & typeBit('fee')) << 4)
}

/**
 * A version-1 `inherits_default` mask read as version 2 (`derive_v1_inherits`, `btp/groups.rs:199`):
 * Connection never inherits (no default), RemotePool does not, DestOverhead follows Fee.
 * @internal
 */
export function deriveV1Inherits(inherits: number): number {
  const i = inherits & CLASS_BITS & ~typeBit('connection')
  return i | ((i & typeBit('fee')) << 4)
}

/**
 * The six `type_source` bytes a revision-0 lane reads (`type_source_byte`, `btp/groups.rs`):
 * RemotePool follows CONNECTION's class byte and DestOverhead follows FEE's, the 2g rules. Also how
 * the SDK encodes a 2g-style four-class assignment for a 2h instruction.
 * @internal
 */
export function typeSourceOfClassSource(classSource: readonly number[]): number[] {
  const [connection = 0, fee = 0, rateLimit = 0, security = 0] = classSource
  return [connection, fee, rateLimit, security, connection, fee]
}

/** IDL `GroupParity2h` → {@link PoolGroupParityState}. @internal */
export function decodeParity(p: Types['GroupParity2h']): PoolGroupParityState {
  return {
    rateLimitDecimals: p.rateLimitDecimalsSet ? p.rateLimitDecimals : null,
    parityCutover: p.parityCutover,
    bindingSession: p.bindingActive
      ? {
          id: p.bindingSessionCounter,
          targetPolicyId: p.bindingTargetIsPolicy ? p.bindingTargetPolicy : null,
          decimals: p.bindingDecimals,
          force: p.bindingForce,
        }
      : null,
    bindingSessionCounter: p.bindingSessionCounter,
  }
}

/** IDL `GroupLaneMode` → {@link PoolGroupLaneMode}. @internal */
export function decodeLaneMode(mode: Types['GroupLaneMode']): PoolGroupLaneMode {
  return 'allMembers' in mode ? 'all-members' : 'subset' in mode ? 'subset' : 'off'
}

/** BN or number → bigint. @internal */
export const toBigInt = (v: { toString(): string }): bigint => BigInt(v.toString())

/** Two key lists equal in order (Rust `Vec ==`): the one CCV list comparison. @internal */
export const sameKeyList = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((k, i) => k === b[i])

/** `HOOK_FLAG_EXTERNAL_BLOCKLIST` (`btp/groups.rs:578`, 2i P-H a12): the hook's blocklist is an external list's commitment. @internal */
export const HOOK_FLAG_EXTERNAL_BLOCKLIST = 1 << 0
/** `HOOK_FLAG_EXTERNAL_ENTRIES`: entries mode. @internal */
export const HOOK_FLAG_EXTERNAL_ENTRIES = 1 << 1
/** `HOOK_FLAG_EXTERNAL_RAW_ENTRY`: the raw remote address's entry too. @internal */
export const HOOK_FLAG_EXTERNAL_RAW_ENTRY = 1 << 2
