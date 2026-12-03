/**
 * Pool-group program errors as text with what to do about them (S8 §3.6). One table keyed by the
 * program's error name; every path that turns a program code into a message (the guard's
 * simulation, the packer's sizing simulation, a refused or failed send) uses
 * {@link poolGroupProgramError}.
 *
 * @packageDocumentation
 */

import { SendTransactionError } from '@solana/web3.js'

import { POOL_GROUPS_PROGRAM_IDL } from './program.ts'

/** A pool-groups program error name (base pool and burn-mint). @internal */
export type PoolGroupProgramErrorName = (typeof POOL_GROUPS_PROGRAM_IDL.errors)[number]['name']

/**
 * What to do about a program error (2h §3.6). Errors without a row carry the IDL message alone.
 * @internal
 */
export const POOL_GROUP_PROGRAM_ERROR_RECOVERY: Partial<Record<PoolGroupProgramErrorName, string>> =
  {
    RecordNotMigrated: 'run migratePoolGroupRecords (permissionless) for the group or the policy',
    LaneNotMigrated: 'run migratePoolGroupLanes (permissionless) for the chain',
    GroupNotMigrated: 'run migratePoolGroup (permissionless)',
    RateLimitDecimalsUnbound: 'bind the decimals with bindPoolGroupRateLimitDecimals',
    InvalidRateLimitPolicyDecimals:
      "take RATE_LIMIT inline for this token, or use a policy bound to its mint's decimals",
    RateLimitDecimalsAlreadySet: 'the target is bound already; rebinding is not supported',
    RateLimitDecimalsRequired: 'pass rateLimitDecimals with rateLimit, and only then',
    RateLimitBindingInProgress: 'finish or cancel the open binding session',
    RateLimitBindingIncomplete: 'prove the remaining lanes, or cancel the session',
    LaneAlreadyProved: 'the lane is proved in this session already: leave it out',
    NoDefaultForPolicyType:
      'write CONNECTION and REMOTE_POOL per chain record (they have no default)',
    PolicySectionRetired: 'the program is 2h and the write used a retired section: upgrade the SDK',
    RemotePoolRecordNotFound:
      "give the lane's RemotePool record pools (long format), or move RemotePool inline",
    RecordHasLegacyPools:
      'only removals before the parity cutover; after it, clearPoolGroupRecordLegacyPools',
    LegacyRemotePoolRecord: "set the lane's pool-data format first (setPoolGroupLanePoolData)",
    LegacyPoolDataOnPolicyRecord: 'records gain pools in the long format only',
    ParityCutoverNotSet: 'run the parity cutover first',
    TokenPaused: 'clear the token pause with setPoolGroupTokenPause (owner or UNPAUSER_ROLE)',
    TokenPauseNoRelationship:
      'pass tokenOwner (the token owner co-signs), or join or link the token first',
    TokenPauseHeldByOtherGroup: "another group holds this token's pause: its token owner co-signs",
    InvalidStateLayout:
      "the token pool's State has slack bytes: the SDK cannot fix it; report it to the pool owner",
    TooManyLaneRemotePools: 'a linked lane has at most 32 own remote pools',
    MigrationNeedsRecordPools:
      "give the lane's CONNECTION record pools in the long format, or relink the lane inline",
    FtfRateLimitBucketMissing: 'run initPoolGroupLaneFtfBuckets, then resetPoolGroupLaneBuckets',
    LaneFeeNotFound: "enable the fee on the lane's FEE source",
    DestOverheadNotFound: "set a destination gas overhead on the lane's DestOverhead source",
    InvalidTokenTransferFeeDestGasOverhead:
      'the destination gas overhead must be non-zero when bytes are set',
  }

/** Anchor's `AccountDidNotDeserialize`. */
const ACCOUNT_DID_NOT_DESERIALIZE = 3003

/** A program error resolved for a message. @internal */
export type PoolGroupProgramError = {
  /** The error name, `AccountDidNotDeserialize`, or `Custom(n)` when the SDK does not know it. */
  name: string
  /** `name (IDL message): recovery`. */
  text: string
  /** What to do, when known. */
  recovery?: string
}

/**
 * Names a program error code with its message and recovery. `AccountDidNotDeserialize` (3003) is
 * mapped only when the logs say the failing account is `group` (a v1/v2 group loaded as a v3
 * `Account<Group>`); a code missing from the vendored IDL is a program newer than the SDK.
 * @param code - The `Custom` code.
 * @param logs - The transaction's logs, if any.
 * @internal
 */
export function poolGroupProgramError(
  code: number,
  logs?: readonly string[] | null,
): PoolGroupProgramError {
  const known = POOL_GROUPS_PROGRAM_IDL.errors.find((x) => x.code === code)
  if (known) {
    const recovery = POOL_GROUP_PROGRAM_ERROR_RECOVERY[known.name]
    const base = `${known.name} (${known.msg})`
    return {
      name: known.name,
      text: recovery ? `${base}: ${recovery}` : base,
      ...(recovery && { recovery }),
    }
  }
  if (
    code === ACCOUNT_DID_NOT_DESERIALIZE &&
    logs?.some((l) => /caused by account: group\b.*AccountDidNotDeserialize/.test(l))
  ) {
    const recovery =
      'the group is at an older layout (version 1 or 2) and this instruction needs version 3: run migratePoolGroup (permissionless)'
    return {
      name: 'AccountDidNotDeserialize',
      text: `AccountDidNotDeserialize (group): ${recovery}`,
      recovery,
    }
  }
  return {
    name: `Custom(${code})`,
    text: `Custom(${code}): the program is newer than this SDK, or the code is not a pool-group error`,
  }
}

/** The `Custom` code of a transaction error (`{ InstructionError: [i, { Custom }] }`), if any. @internal */
export function customCodeOf(err: unknown): number | undefined {
  if (typeof err !== 'object' || err === null || !('InstructionError' in err)) return
  const pair = err.InstructionError
  const failed: unknown = Array.isArray(pair) ? pair[1] : undefined
  if (typeof failed !== 'object' || failed === null || !('Custom' in failed)) return
  return typeof failed.Custom === 'number' ? failed.Custom : undefined
}

/**
 * The program error of a failed simulation or send (`SendTransactionError` with its logs, or a raw
 * transaction error), as context fields for a `CCTError`: `{ programError, recovery }`; empty when
 * it is no program error.
 * @internal
 */
export function poolGroupErrorContext(
  err: unknown,
  logs?: readonly string[] | null,
): { programError?: string; recovery?: string } {
  const structured: unknown =
    err instanceof SendTransactionError ? Reflect.get(err, 'simulationError') : err
  const code = customCodeOf(structured)
  if (code === undefined) return {}
  const allLogs = logs ?? (err instanceof SendTransactionError ? err.logs : undefined)
  const e = poolGroupProgramError(code, allLogs)
  return { programError: e.name, ...(e.recovery && { recovery: e.recovery }) }
}
