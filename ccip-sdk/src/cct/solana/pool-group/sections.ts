/**
 * Section writes of pool-group records (`PolicySection`, 2h: one section per policy type):
 * parsing a partial `PoolGroupSectionUpdate`, merging it over a record's current fields, and
 * reading back the exact section a proposal's instruction carries. The SDK never encodes the
 * retired class sections 0 (`Connection`) and 1 (`Fee`); it writes `ConnectionType` (4),
 * `RemotePool` (5), `FeeType` (6), `DestOverhead` (7) and `RateLimit` (2).
 *
 * Program of record: chainlink-ccip-solana 5c9cfb9, `base-token-pool/src/groups.rs`
 * (`PolicySections::set`, `PolicySection::validate`, `require_remote_pool_write_allowed`,
 * `require_policy_bps`, `require_policy_overhead`, `require_default_type`).
 *
 * @packageDocumentation
 */

import { Buffer } from 'buffer'

import { type IdlTypes, BN } from '@coral-xyz/anchor'

import type { LaneRecordType } from '../../../chain.ts'
import type { BurnmintTokenPoolGroups } from '../../../solana/idl/pool-groups-224494d/BURN_MINT_TOKEN_POOL.ts'
import { getAddressBytes } from '../../../utils.ts'
import { CCTParamsInvalidError } from '../../errors.ts'
import { type MultiTokenPoolLaneFinding, longPoolDataBytes } from '../../multi-token-pool.ts'
import type { RateLimitConfig } from '../../rate-limit.ts'
import { decodeRemoteAddress, parseRemoteAddress } from '../../remote-address.ts'
import { parseAllowedFinality } from '../token-pool/operations/chain-config-v2.ts'
import { parseRateLimitConfig } from '../token-pool/operations/set-chain-rate-limit.ts'
import { validateInteger } from '../validate.ts'
import { decodeRateLimitConfig, decodeSections } from './decode.ts'
import type { IdlPolicySections } from './lane.ts'

/** `MAX_POLICY_REMOTE_POOLS` (groups.rs). */
const MAX_POLICY_REMOTE_POOLS = 8
/** A `RemoteAddress` holds at most 64 bytes (`PolicySection::validate`). */
const MAX_REMOTE_ADDRESS_BYTES = 64
/** `BPS_DIVIDER`: a linked lane's or a record's BPS fee is below 100% (G7, `require_policy_bps`). */
const BPS_DIVIDER = 10_000
/** The least destination bytes overhead of a set overhead (`require_policy_overhead`). */
const MIN_DEST_BYTES_OVERHEAD = 32
const U32_MAX = 0xffff_ffff

/**
 * The types a section write may carry: SECURITY changes only through the CCV schedule and hook
 * ops. @internal
 */
export const WRITABLE_TYPES = [
  'connection',
  'remotePool',
  'fee',
  'destOverhead',
  'rateLimit',
] as const satisfies readonly LaneRecordType[]
/** A type a section write carries. @internal */
export type WritableType = (typeof WRITABLE_TYPES)[number]

/** The types a default has (`INHERITABLE_TYPES`, G14): Connection and RemotePool have none. @internal */
export const DEFAULT_TYPES: readonly LaneRecordType[] = [
  'fee',
  'rateLimit',
  'security',
  'destOverhead',
]

const BUCKETS = [
  ['outbound', 'outbound'],
  ['inbound', 'inbound'],
  ['fastFinalityOutbound', 'ftfOutbound'],
  ['fastFinalityInbound', 'ftfInbound'],
] as const

/** The FEE type's fields: public name → IDL name. */
const FEE_FIELDS = [
  ['finalityFeeUSDCents', 'finalityFee', U32_MAX],
  ['fastFinalityFeeUSDCents', 'fastFinalityFee', U32_MAX],
  ['finalityTransferFeeBps', 'finalityBpsFee', BPS_DIVIDER - 1],
  ['fastFinalityTransferFeeBps', 'fastFinalityBpsFee', BPS_DIVIDER - 1],
] as const

/** The IDL fee-section fields of the FEE type. @internal */
export type IdlFeeType = {
  finalityFee: number
  fastFinalityFee: number
  finalityBpsFee: number
  fastFinalityBpsFee: number
  isEnabled: boolean
}

/** A parsed section update: only the fields given, each already in the program's shape. @internal */
export type ParsedSectionUpdate =
  | { recordType: 'connection'; allowedFinality: { flags: number; blockDepth: number } }
  | { recordType: 'remotePool'; remotePools?: Buffer[]; poolDataFormat?: 'legacy' | 'long' }
  | { recordType: 'fee'; fee: Partial<IdlFeeType> }
  | {
      recordType: 'destOverhead'
      overhead: Partial<{ destGasOverhead: number; destBytesOverhead: number }>
    }
  | {
      recordType: 'rateLimit'
      buckets: Partial<Record<(typeof BUCKETS)[number][1], RateLimitConfig>>
    }

/** The `PolicySection` instruction argument. @internal */
export type IdlPolicySection = IdlTypes<BurnmintTokenPoolGroups>['PolicySection']

/** A section to write: an update to merge, or the exact section a proposal carries. @internal */
export type SectionWrite =
  | { kind: 'update'; update: ParsedSectionUpdate }
  /**
   * A proposal's exact section (the snapshot re-check of a built proposal): sent as encoded, so
   * the merge-time checks (G7 fee bounds and the group cap, G8 RemotePool write rules, the
   * record's long-data fee coverage) do not run again against the record as it is now; the
   * program re-checks them all when the proposal executes, and the re-check's simulation reports
   * a refusal by name.
   */
  | { kind: 'exact'; recordType: WritableType; idl: IdlPolicySection }

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

/** Parses a record's remote pools: addresses of the record's chain, unique, at most 8. */
function parseRecordPools(
  operation: string,
  param: string,
  value: unknown,
  selector: bigint,
): Buffer[] {
  if (!Array.isArray(value)) throw new CCTParamsInvalidError(operation, param, 'must be an array')
  if (value.length > MAX_POLICY_REMOTE_POOLS)
    throw new CCTParamsInvalidError(
      operation,
      param,
      `a record trusts at most ${MAX_POLICY_REMOTE_POOLS} remote pools (TooManyPolicyRemotePools)`,
    )
  const seen = new Set<string>()
  return value.map((p: unknown, i) => {
    const at = `${param}[${i}]`
    const address = Buffer.from(getAddressBytes(parseRemoteAddress(operation, at, p, selector)))
    if (address.length > MAX_REMOTE_ADDRESS_BYTES)
      throw new CCTParamsInvalidError(
        operation,
        at,
        `is ${address.length} bytes, above ${MAX_REMOTE_ADDRESS_BYTES}`,
      )
    if (seen.has(address.toString('hex')))
      throw new CCTParamsInvalidError(
        operation,
        at,
        'must not duplicate an earlier pool (RemotePoolAddressAlreadyExisted)',
      )
    seen.add(address.toString('hex'))
    return address
  })
}

/**
 * Parses a `PoolGroupSectionUpdate`. `selector` is the record's chain (`undefined` for a group or
 * policy default, which refuses Connection and RemotePool: they have no default, G14).
 * @throws {@link CCTParamsInvalidError} if it is malformed, names SECURITY, a type a default does
 *   not have, or sets nothing
 * @internal
 */
export function parseSectionUpdate(
  operation: string,
  value: unknown,
  selector: bigint | undefined,
): ParsedSectionUpdate {
  const param = 'section'
  if (!isRecord(value)) throw new CCTParamsInvalidError(operation, param, 'must be an object')
  const type = value.recordType
  if (type === 'security')
    throw new CCTParamsInvalidError(
      operation,
      `${param}.recordType`,
      'SECURITY is written only through the CCV schedule and hook ops',
    )
  if (!(WRITABLE_TYPES as readonly unknown[]).includes(type))
    throw new CCTParamsInvalidError(
      operation,
      `${param}.recordType`,
      `must be one of ${WRITABLE_TYPES.join(', ')}`,
    )
  if (selector === undefined && (type === 'connection' || type === 'remotePool'))
    throw new CCTParamsInvalidError(
      operation,
      `${param}.recordType`,
      `${type} has no default (NoDefaultForPolicyType): write it on each chain record (setPoolGroupChainPolicy or editPoolGroupPolicyChainRecord)`,
    )
  if (type === 'connection') {
    if (value.allowedFinality === undefined)
      throw new CCTParamsInvalidError(
        operation,
        `${param}.allowedFinality`,
        'a connection write sets the allowed finality',
      )
    return {
      recordType: 'connection',
      allowedFinality: parseAllowedFinality(operation, value.allowedFinality),
    }
  }
  if (type === 'remotePool') {
    const out: Extract<ParsedSectionUpdate, { recordType: 'remotePool' }> = {
      recordType: 'remotePool',
    }
    if (value.remotePools !== undefined)
      out.remotePools = parseRecordPools(
        operation,
        `${param}.remotePools`,
        value.remotePools,
        selector!,
      )
    if (value.poolDataFormat !== undefined) {
      if (value.poolDataFormat !== 'legacy' && value.poolDataFormat !== 'long')
        throw new CCTParamsInvalidError(
          operation,
          `${param}.poolDataFormat`,
          "must be 'legacy' or 'long'",
        )
      out.poolDataFormat = value.poolDataFormat
    }
    if (Object.keys(out).length === 1)
      throw new CCTParamsInvalidError(
        operation,
        param,
        'a remotePool write sets remotePools, poolDataFormat or both',
      )
    return out
  }
  if (type === 'fee') {
    const fee: Partial<IdlFeeType> = {}
    for (const [name, idl, max] of FEE_FIELDS)
      if (value[name] !== undefined) {
        validateInteger(operation, `${param}.${name}`, value[name], 0, max)
        fee[idl] = value[name] as number
      }
    if (value.isEnabled !== undefined) {
      if (typeof value.isEnabled !== 'boolean')
        throw new CCTParamsInvalidError(operation, `${param}.isEnabled`, 'must be a boolean')
      fee.isEnabled = value.isEnabled
    }
    if (!Object.keys(fee).length)
      throw new CCTParamsInvalidError(operation, param, 'a fee write sets at least one fee field')
    return { recordType: 'fee', fee }
  }
  if (type === 'destOverhead') {
    const overhead: Extract<ParsedSectionUpdate, { recordType: 'destOverhead' }>['overhead'] = {}
    for (const name of ['destGasOverhead', 'destBytesOverhead'] as const)
      if (value[name] !== undefined) {
        validateInteger(operation, `${param}.${name}`, value[name], 0, U32_MAX)
        overhead[name] = value[name] as number
      }
    if (!Object.keys(overhead).length)
      throw new CCTParamsInvalidError(
        operation,
        param,
        'a destOverhead write sets destGasOverhead, destBytesOverhead or both',
      )
    return { recordType: 'destOverhead', overhead }
  }
  const rl = value.rateLimit
  if (!isRecord(rl))
    throw new CCTParamsInvalidError(operation, `${param}.rateLimit`, 'must be an object')
  const buckets: Extract<ParsedSectionUpdate, { recordType: 'rateLimit' }>['buckets'] = {}
  for (const key of Object.keys(rl)) {
    const bucket = BUCKETS.find(([name]) => name === key)
    if (!bucket)
      throw new CCTParamsInvalidError(
        operation,
        `${param}.rateLimit.${key}`,
        `is not a bucket (${BUCKETS.map(([n]) => n).join(', ')})`,
      )
    if (rl[key] === undefined) continue
    buckets[bucket[1]] = parseRateLimitConfig(operation, `${param}.rateLimit.${key}`, rl[key])
  }
  if (!Object.keys(buckets).length)
    throw new CCTParamsInvalidError(operation, `${param}.rateLimit`, 'must set at least one bucket')
  return { recordType: 'rateLimit', buckets }
}

/** A shared `RateLimitConfig` as the IDL's. @internal */
export const toIdlBucket = (c: RateLimitConfig) => ({
  enabled: c.enabled,
  capacity: new BN((c.capacity ?? 0n).toString()),
  rate: new BN((c.rate ?? 0n).toString()),
})

/**
 * `require_remote_pool_write_allowed` (G8 + N5, `groups.rs`), in the program's order, on the merged
 * section against the stored record: a record gains pools only in the long format (a pre-2h
 * `Legacy32` record with pools may only lose some); a record still holding a pool flagged for
 * legacy data accepts only removals in its own format.
 * @throws {@link CCTParamsInvalidError} (`LegacyPoolDataOnPolicyRecord`, `RecordHasLegacyPools`)
 * @internal
 */
export function requireRemotePoolWriteAllowed(
  operation: string,
  current: IdlPolicySections,
  next: { remotePools: readonly Buffer[]; long: boolean },
): void {
  const stored = current.connection
  const storedLong = 'long' in stored.poolDataFormat
  const holdsAll = next.remotePools.every((a) =>
    stored.remotePools.some((p) => Buffer.from(p.address.address).equals(a)),
  )
  if (!(next.long || !next.remotePools.length || (!storedLong && holdsAll)))
    throw new CCTParamsInvalidError(
      operation,
      'section.poolDataFormat',
      "a record gains remote pools only in the 'long' format (LegacyPoolDataOnPolicyRecord): a legacy record can only lose pools; give poolDataFormat 'long'",
    )
  if (!stored.remotePools.some((p) => p.allowLegacyPoolData)) return
  if (!(next.long === storedLong && holdsAll))
    throw new CCTParamsInvalidError(
      operation,
      'section.remotePools',
      'the record still holds a remote pool flagged for legacy pool data (RecordHasLegacyPools): before the parity cutover only removals in its current format are allowed; after it, clear the flags with clearPoolGroupRecordLegacyPools',
    )
}

/**
 * G7 `require_policy_bps`: a BPS fee of a record or a linked lane is below 100%.
 * @throws {@link CCTParamsInvalidError} (`InvalidTokenTransferFeeBps`)
 * @internal
 */
export function requirePolicyBps(operation: string, param: string, bps: number): void {
  if (bps >= BPS_DIVIDER)
    throw new CCTParamsInvalidError(
      operation,
      param,
      `a BPS fee of ${bps} is not below 100% (InvalidTokenTransferFeeBps)`,
    )
}

/**
 * G7 `require_policy_overhead`: a destination overhead is cleared `(0, 0)`, or has a non-zero gas
 * overhead and at least 32 bytes.
 * @throws {@link CCTParamsInvalidError} (`InvalidTokenTransferFeeDestGasOverhead`,
 *   `InvalidTokenTransferFeeDestBytesOverhead`)
 * @internal
 */
export function requirePolicyOverhead(
  operation: string,
  param: string,
  gas: number,
  bytes: number,
): void {
  if (gas === 0 && bytes === 0) return
  if (gas === 0)
    throw new CCTParamsInvalidError(
      operation,
      `${param}.destGasOverhead`,
      'a destination overhead with bytes needs a non-zero gas overhead (InvalidTokenTransferFeeDestGasOverhead)',
    )
  if (bytes < MIN_DEST_BYTES_OVERHEAD)
    throw new CCTParamsInvalidError(
      operation,
      `${param}.destBytesOverhead`,
      `must be at least ${MIN_DEST_BYTES_OVERHEAD} (InvalidTokenTransferFeeDestBytesOverhead)`,
    )
}

/**
 * G7 on a linked lane's inline fee (`require_policy_fee_config`): the all-zero default passes;
 * any other needs both BPS fees below 100% and a valid overhead. `fee` / `overhead` select the
 * parts checked (a link checks only the parts that go live inline).
 * @throws {@link CCTParamsInvalidError} as {@link requirePolicyBps} and {@link requirePolicyOverhead}
 * @internal
 */
export function requireInlineFeeConfig(
  operation: string,
  param: string,
  config: {
    destGasOverhead: number
    destBytesOverhead: number
    finalityFee: number
    fastFinalityFee: number
    finalityBpsFee: number
    fastFinalityBpsFee: number
    isEnabled: boolean
  },
  parts: { fee: boolean; overhead: boolean } = { fee: true, overhead: true },
): void {
  if (Object.values(config).every((v) => v === 0 || v === false)) return
  if (parts.fee)
    requirePolicyBps(operation, param, Math.max(config.finalityBpsFee, config.fastFinalityBpsFee))
  if (parts.overhead)
    requirePolicyOverhead(operation, param, config.destGasOverhead, config.destBytesOverhead)
}

/**
 * The `PolicySection` instruction argument a write sends: an update merged over the record's
 * current fields (omitted fields keep their value), or a proposal's exact section. Mirrors the
 * program's per-type checks: a BPS fee below 10,000 and within the group's cap (G7,
 * `BpsFeeAboveGroupMax`), an overhead `(0, 0)` or with gas and at least 32 bytes, and the
 * RemotePool write rules ({@link requireRemotePoolWriteAllowed}). A proposal's exact section is
 * returned as encoded: these checks do not run against the current record (the program re-checks
 * them when the proposal executes).
 * @throws {@link CCTParamsInvalidError} if the merged section is invalid
 * @internal
 */
export function sectionArg(
  operation: string,
  write: SectionWrite,
  current: IdlPolicySections,
  maxBpsFee: number,
): IdlPolicySection {
  // a proposal's exact section skips the merge-time checks; the program re-checks on execution
  if (write.kind === 'exact') return write.idl
  const u = write.update
  const fee = current.fee.tokenTransferFeeConfig
  switch (u.recordType) {
    case 'connection':
      return { connectionType: { 0: { allowedFinalityConfig: u.allowedFinality } } }
    case 'remotePool': {
      const remotePools =
        u.remotePools ?? current.connection.remotePools.map((p) => Buffer.from(p.address.address))
      const long = u.poolDataFormat
        ? u.poolDataFormat === 'long'
        : 'long' in current.connection.poolDataFormat
      requireRemotePoolWriteAllowed(operation, current, { remotePools, long })
      return {
        remotePool: {
          0: {
            remotePools: remotePools.map((address) => ({ address })),
            poolDataFormat: long ? { long: {} } : { legacy32: {} },
          },
        },
      }
    }
    case 'fee': {
      const merged: IdlFeeType = {
        finalityFee: u.fee.finalityFee ?? fee.finalityFee,
        fastFinalityFee: u.fee.fastFinalityFee ?? fee.fastFinalityFee,
        finalityBpsFee: u.fee.finalityBpsFee ?? fee.finalityBpsFee,
        fastFinalityBpsFee: u.fee.fastFinalityBpsFee ?? fee.fastFinalityBpsFee,
        isEnabled: u.fee.isEnabled ?? fee.isEnabled,
      }
      const bps = Math.max(merged.finalityBpsFee, merged.fastFinalityBpsFee)
      requirePolicyBps(operation, 'section', bps)
      if (bps > maxBpsFee)
        throw new CCTParamsInvalidError(
          operation,
          'section',
          `a BPS fee of ${bps} is above the pool group's cap of ${maxBpsFee} bps (BpsFeeAboveGroupMax)`,
        )
      return { feeType: { 0: merged } }
    }
    case 'destOverhead': {
      const gas = u.overhead.destGasOverhead ?? fee.destGasOverhead
      const bytes = u.overhead.destBytesOverhead ?? fee.destBytesOverhead
      requirePolicyOverhead(operation, 'section', gas, bytes)
      return { destOverhead: { 0: { destGasOverhead: gas, destBytesOverhead: bytes } } }
    }
    case 'rateLimit': {
      const r = current.rateLimit
      const pick = (k: (typeof BUCKETS)[number][1]) => {
        const given = u.buckets[k]
        return given ? toIdlBucket(given) : r[k]
      }
      return {
        rateLimit: {
          0: {
            inbound: pick('inbound'),
            outbound: pick('outbound'),
            ftfInbound: pick('ftfInbound'),
            ftfOutbound: pick('ftfOutbound'),
          },
        },
      }
    }
  }
}

/** The IDL variant key of each writable type, and the retired class variants. */
const VARIANT_TYPE: Record<string, WritableType> = {
  connectionType: 'connection',
  remotePool: 'remotePool',
  feeType: 'fee',
  destOverhead: 'destOverhead',
  rateLimit: 'rateLimit',
}

/** The type of a section write. @internal */
export const sectionType = (write: SectionWrite): WritableType =>
  write.kind === 'exact' ? write.recordType : write.update.recordType

/** The type an IDL `PolicySection` writes; `undefined` for SECURITY and the retired 0/1. @internal */
export function policySectionType(section: IdlPolicySection): WritableType | undefined {
  if (!isRecord(section)) return undefined
  const keys = Object.keys(section)
  return keys.length === 1 ? VARIANT_TYPE[keys[0]!] : undefined
}

/**
 * A proposal's section: the decoded `PolicySection` of its instruction, kept exact.
 * @throws {@link CCTParamsInvalidError} if it is not a per-type section this SDK writes (the
 *   retired 0/1 sections fail `PolicySectionRetired` on a 2h program)
 * @internal
 */
export function exactSection(operation: string, decoded: unknown): SectionWrite {
  const type = isRecord(decoded) ? policySectionType(decoded as IdlPolicySection) : undefined
  if (type) return { kind: 'exact', recordType: type, idl: decoded as IdlPolicySection }
  throw new CCTParamsInvalidError(
    operation,
    'transactions',
    'the instruction carries no Connection, RemotePool, Fee, DestOverhead or RateLimit type section (the 2g class sections are retired: PolicySectionRetired)',
  )
}

/**
 * One type of a record's fields as the snapshot keeps it (decoded, so it compares stably).
 * @internal
 */
export function sectionValue(
  sections: IdlPolicySections,
  type: LaneRecordType,
  selector: bigint | undefined,
): unknown {
  const d = decodeSections(sections, 0n, selector)
  const { destGasOverhead, destBytesOverhead, ...fee } = d.fee.tokenTransferFeeConfig
  switch (type) {
    case 'connection':
      return d.connection.allowedFinality
    case 'remotePool':
      return { remotePools: d.connection.remotePools, poolDataFormat: d.connection.poolDataFormat }
    case 'fee':
      return fee
    case 'destOverhead':
      return { destGasOverhead, destBytesOverhead }
    case 'rateLimit':
      return d.rateLimit
    case 'security':
      return d.security
  }
}

/**
 * A record's RATE_LIMIT, as the shared four-bucket shape (for the "loosened" judgement).
 * @internal
 */
export function rateLimitsOf(sections: IdlPolicySections) {
  const r = sections.rateLimit
  return {
    outbound: decodeRateLimitConfig(r.outbound),
    inbound: decodeRateLimitConfig(r.inbound),
    fastFinalityOutbound: decodeRateLimitConfig(r.ftfOutbound),
    fastFinalityInbound: decodeRateLimitConfig(r.ftfInbound),
  }
}

/**
 * Checks pool bytes against chains' families: each pool must decode as an address of every chain
 * named (A10), so a record never stores bytes its OffRamp cannot deliver.
 * @throws {@link CCTParamsInvalidError} (param `<param>[i]`) if a pool is no address of a chain
 * @internal
 */
export function assertPoolsFit(
  operation: string,
  pools: readonly Buffer[],
  selectors: readonly bigint[],
  param: string,
): void {
  pools.forEach((address, i) => {
    for (const selector of selectors)
      try {
        decodeRemoteAddress(address, selector)
      } catch (cause) {
        throw new CCTParamsInvalidError(
          operation,
          `${param}[${i}]`,
          `0x${address.toString('hex')} is not an address of chain ${selector}`,
          { cause: cause instanceof Error ? cause : undefined },
        )
      }
  })
}

/** The judge of a section write: RATE_LIMIT judges only the lanes it loosens. @internal */
export const sectionJudge = (write: SectionWrite) =>
  sectionType(write) === 'rateLimit'
    ? ({ scope: 'loosened', failsClosedSeverity: 'error' } as const)
    : ({ failsClosedSeverity: 'error' } as const)

/** A record's `PoolDataDemand` as the IDL decodes it (absent on a default: no members). */
type PoolDataDemand = { feeInlineLong: number; feeUid: number; connectionUid: number }

/**
 * The record's pool-data format and fee config after `arg` is merged over `current` (what
 * `validate_pool_data_fee_of` reads after `PolicySections::set`).
 * @internal
 */
export function mergedPoolDataFee(
  current: IdlPolicySections,
  arg: IdlPolicySection,
): { long: boolean; fee: IdlPolicySections['fee']['tokenTransferFeeConfig'] } {
  const remotePool = 'remotePool' in arg ? arg.remotePool?.[0] : undefined
  const feeType = 'feeType' in arg ? arg.feeType?.[0] : undefined
  const overhead = 'destOverhead' in arg ? arg.destOverhead?.[0] : undefined
  const fee = { ...current.fee.tokenTransferFeeConfig, ...feeType, ...overhead }
  const format = remotePool ? remotePool.poolDataFormat : current.connection.poolDataFormat
  return { long: 'long' in format, fee }
}

/**
 * R9 (S8 §3.1): an enabled fee with a cleared overhead `(0, 0)` is accepted by the writers but
 * fails every send of a revision-1 linked lane taking DestOverhead from the record
 * (`DestOverheadNotFound`). A live lane left so is refused by the lane guard; otherwise this
 * warning says so, on a write that touches the fee or the overhead.
 * @internal
 */
export function r9Findings(
  arg: IdlPolicySection,
  after: ReturnType<typeof mergedPoolDataFee>,
  where: string,
): MultiTokenPoolLaneFinding[] {
  const touches =
    ('feeType' in arg && !!arg.feeType) || ('destOverhead' in arg && !!arg.destOverhead)
  const f = after.fee
  if (!touches || !f.isEnabled || f.destGasOverhead !== 0 || f.destBytesOverhead !== 0) return []
  return [
    {
      check: 'DEST_GAS_OVERHEAD_TOO_LOW',
      severity: 'warning',
      tokenAddress: '',
      remoteChainSelector: 0n,
      recordType: 'destOverhead',
      reason: `${where} has an enabled fee with a cleared destination overhead (gas 0, bytes 0): every send of a migrated linked lane taking DestOverhead from it fails (DestOverheadNotFound); set a gas overhead`,
    },
  ]
}

/**
 * `validate_pool_data_fee_of` (`base-token-pool/src/groups.rs:869-905`) on a record after a write
 * (review S8b M3): a long record that carries FEE needs an enabled fee whose destination bytes
 * overhead covers long pool data (192 bytes), or 224 when a member lane with a UID takes
 * DestOverhead from it; members sending long from their own RemotePool need 192; a record
 * carrying DestOverhead without FEE needs only the bytes (its lanes' fee is checked at transfer
 * time); a member with a UID taking RemotePool from it needs the record in `'long'`.
 * @param demand - The record's member demand; `undefined` for a default (no members).
 * @param carriesFee - Whether the record carries FEE (a chain record always does).
 * @throws {@link CCTParamsInvalidError} (`LongPoolDataNeedsDestBytesOverhead`,
 *   `UidRequiresLongPoolData`), naming what to write first
 * @internal
 */
export function requirePoolDataFee(
  operation: string,
  after: ReturnType<typeof mergedPoolDataFee>,
  demand: PoolDataDemand | undefined,
  carriesFee: boolean,
): void {
  const d = demand ?? { feeInlineLong: 0, feeUid: 0, connectionUid: 0 }
  if (!after.long && d.connectionUid > 0)
    throw new CCTParamsInvalidError(
      operation,
      'section.poolDataFormat',
      `${d.connectionUid} member lane(s) with a factory UID take RemotePool from the record, so it must stay 'long' (UidRequiresLongPoolData)`,
    )
  const needed =
    d.feeUid > 0
      ? longPoolDataBytes(32)
      : (carriesFee && after.long) || d.feeInlineLong > 0
        ? longPoolDataBytes(0)
        : undefined
  if (needed === undefined) return
  const covered = carriesFee
    ? after.fee.isEnabled && after.fee.destBytesOverhead >= needed
    : after.fee.destBytesOverhead >= needed
  if (!covered)
    throw new CCTParamsInvalidError(
      operation,
      'section',
      `the record would send long pool data (${needed} bytes) without ${carriesFee ? 'an enabled fee whose' : 'a'} destination bytes overhead covering it (it has ${after.fee.destBytesOverhead}${carriesFee ? `, ${after.fee.isEnabled ? 'enabled' : 'disabled'}` : ''}; LongPoolDataNeedsDestBytesOverhead): write the fee (enabled) and a destOverhead with destBytesOverhead >= ${needed} first`,
    )
}
