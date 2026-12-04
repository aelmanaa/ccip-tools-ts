/**
 * Pool-group program errors as text with what to do about them (S8 §3.6). One table keyed by the
 * program's error name; every path that turns a program code into a message (the guard's
 * simulation, the packer's sizing simulation, a refused or failed send) uses
 * {@link poolGroupProgramError}.
 *
 * @packageDocumentation
 */

import { SendTransactionError } from '@solana/web3.js'

import { anchorLogError, rawCustomErrorCode } from '../../../solana/utils.ts'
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
    // 2h group 3 (membership and fee custody), codes 6138-6151
    MintNotGroupMember:
      'join the token (joinPoolGroup), or bind a member that joined before 2h group 3 (bindPoolGroupMembers), before linking its lanes',
    GroupMemberHasLinkedLanes:
      "unlink the member's hand-linked lanes (the token owner), or detach them (detachPoolGroupMemberLanes, CONFIG, TOKEN_MANAGER or CONNECTION), then remove it",
    MemberLaneNotLinked:
      "a bound member's standalone lane is stopped: link it to the member's group, close it, or leave the group",
    LaneMintNotMember:
      "the lane's group is not the token's bound group (the token is a member of another group, left this one, carries another member index, or the group cut over): unlink or detach the lane, or join and bind the token",
    MemberLaneNotCounted: 'count the lane with bindPoolGroupMembers',
    MintIsMemberOfOtherGroup:
      "the token is bound in another group, or its slot is held by a group it left that has not cut over: leave that group, or cut that group over and pass its Group as the token's proof",
    FeeTokenVaultMissing:
      "pass, per listed fee token and in list order, the fee mint and the member's fee vault (and on a removal the fee mint's token program and the recipient's token account)",
    TooManyGroupFeeTokens: 'a group lists at most 4 fee tokens',
    InvalidFeeToken:
      'a fee token must be an initialized SPL Token mint, or a Token-2022 mint without MintCloseAuthority, DefaultAccountState, NonTransferable, PermanentDelegate, TransferHook or Pausable',
    MemberPausedByGroup:
      'the group (or its token pause on this token) is paused: the group lifts the pause, or a group admin removes the member',
    MembersNotBound: 'bind every member first (bindPoolGroupMembers), or remove the unbound ones',
    LanePausedByGroup:
      "the lane's group, chain or lane pause, or the group's token pause, holds it: the group lifts the pause, or a CONFIG, TOKEN_MANAGER or CONNECTION holder detaches or closes the lane",
    SubsetTokenNotFound:
      "after the cutover the chain's subset does not admit this member: admit it, or move CONNECTION inline",
    MemberFeesFrozen:
      "a fee vault, recipient or the member's own mint is frozen, paused or hooked: thaw or unpause it, or a group admin removes the member (the amount then stays the token owner's)",
    // 2h group 4 (pool-data providers), codes 6152-6156
    ProviderNeedsBothDirections:
      'a pool-data provider engine must be called on send and on receive (onSend and onReceive)',
    EnginePoolDataInvalid:
      "the SECURITY engine's return data is not a valid provider answer (from the engine itself, the 0x01 marker first, at most 512 bytes after it): fix the engine, or clear providesPoolData",
    EnginePoolDataTooLong:
      "the SECURITY engine's return data is not a valid provider answer (from the engine itself, the 0x01 marker first, at most 512 bytes after it): fix the engine, or clear providesPoolData",
    AdditionalPoolDataConflict:
      "the lane has a UID and its SECURITY engine provides pool data: clear the lane's UID, or turn the provider off",
    ProviderRequiresLongPoolData:
      "the lane sends legacy pool data and its SECURITY engine provides pool data: set the lane's format to 'long' (setPoolGroupLanePoolData)",
  }

/**
 * The group 4 fix round's errors (6157-6158, appended after `ProviderRequiresLongPoolData`), at
 * chainlink-ccip-solana-2h 5c03c42 `base-token-pool/src/errors.rs:337-342`: not in the vendored
 * `c8169a8` IDL until S9e re-vendors it at the final tip, so named here by code with their message
 * and recovery.
 * @internal
 */
export const POOL_GROUP_FIX_ROUND_ERRORS: Readonly<
  Record<number, { name: string; msg: string; recovery: string }>
> = {
  6157: {
    name: 'EnginePoolDataMissing',
    msg: 'The pool-data provider returned no data or no 0x01 marker (marker alone = empty data)',
    recovery:
      "the SECURITY engine's return data is not a valid provider answer (from the engine itself, the 0x01 marker first, at most 512 bytes after it): fix the engine, or clear providesPoolData",
  },
  6158: {
    name: 'EngineSwapTooManyAccounts',
    msg: 'This engine swap with detach exceeds 64 account locks: use skip_detach, or remove the engine then set the new one',
    recovery:
      'pass skipDetach: true, or remove the engine (engine: null) and then set the new one, pausing the affected lanes for the window without an engine',
  },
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
  const fixRound = known ? undefined : POOL_GROUP_FIX_ROUND_ERRORS[code]
  if (fixRound)
    return {
      name: fixRound.name,
      text: `${fixRound.name} (${fixRound.msg}): ${fixRound.recovery}`,
      recovery: fixRound.recovery,
    }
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
  // an Anchor framework code (below 6000) no IDL lists: named from the program's log line
  const logged = anchorLogError(logs)
  if (logged && logged.code === code)
    return { name: logged.name, text: `${logged.name} (${logged.code}): ${logged.message}` }
  return {
    name: `Custom(${code})`,
    text: `Custom(${code}): the program is newer than this SDK, or the code is not a pool-group error`,
  }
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
  const code = rawCustomErrorCode(structured)
  if (code === undefined) return {}
  const allLogs = logs ?? (err instanceof SendTransactionError ? err.logs : undefined)
  const e = poolGroupProgramError(code, allLogs)
  return { programError: e.name, ...(e.recovery && { recovery: e.recovery }) }
}
