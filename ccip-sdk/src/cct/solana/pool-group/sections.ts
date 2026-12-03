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
import type { BurnmintTokenPoolGroups } from '../../../solana/idl/pool-groups-5c9cfb9/BURN_MINT_TOKEN_POOL.ts'
import { getAddressBytes } from '../../../utils.ts'
import { CCTParamsInvalidError } from '../../errors.ts'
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
 * The `PolicySection` instruction argument a write sends: an update merged over the record's
 * current fields (omitted fields keep their value), or a proposal's exact section. Mirrors the
 * program's per-type checks: a BPS fee below 10,000 and within the group's cap (G7,
 * `BpsFeeAboveGroupMax`), an overhead `(0, 0)` or with gas and at least 32 bytes, and the
 * RemotePool write rules ({@link requireRemotePoolWriteAllowed}).
 * @throws {@link CCTParamsInvalidError} if the merged section is invalid
 * @internal
 */
export function sectionArg(
  operation: string,
  write: SectionWrite,
  current: IdlPolicySections,
  maxBpsFee: number,
): IdlPolicySection {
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
      if (bps >= BPS_DIVIDER)
        throw new CCTParamsInvalidError(
          operation,
          'section',
          `a BPS fee of ${bps} is not below 100% (InvalidTokenTransferFeeBps)`,
        )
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
      if (!(gas === 0 && bytes === 0)) {
        if (gas === 0)
          throw new CCTParamsInvalidError(
            operation,
            'section.destGasOverhead',
            'a destination overhead with bytes needs a non-zero gas overhead (InvalidTokenTransferFeeDestGasOverhead)',
          )
        if (bytes < MIN_DEST_BYTES_OVERHEAD)
          throw new CCTParamsInvalidError(
            operation,
            'section.destBytesOverhead',
            `must be at least ${MIN_DEST_BYTES_OVERHEAD} (InvalidTokenTransferFeeDestBytesOverhead)`,
          )
      }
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
