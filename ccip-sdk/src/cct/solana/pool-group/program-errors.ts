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
    TooManyGroupFeeTokens:
      'a group lists at most 12 fee tokens on a version-3 registry (2i), 4 on version 2 (2h)',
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
    EnginePoolDataMissing:
      "the SECURITY engine's return data is not a valid provider answer (from the engine itself, the 0x01 marker first, at most 512 bytes after it): fix the engine, or clear providesPoolData",
    EngineSwapTooManyAccounts:
      'pass skipDetach: true (on 2h any engine writer may; on 2i only the group owner, or a CONFIG_ROLE holder once renounced); otherwise pause the chain, remove the engine (engine: null), set the new one, then unpause',
    // 2i (P-L, P-H, P-T, P-G), matched by name: their codes shift as later 2i groups merge
    HookCostExceedsBudget:
      "the hook's accounts exceed the lane's send budget (NARROW 9, WIDE 6 keys): use fewer engine statics or entries, or move the record to WIDE (setPoolGroupSendBudget)",
    WideSecuritySourceRequired:
      'a wide lane (named slots 4-5) needs a SECURITY source in WIDE send-budget mode',
    SendBudgetModeInUse:
      'the record is WIDE: set it NARROW first (setPoolGroupSendBudget), then close or remove it',
    InvalidRoleGrant:
      "the group has role grants: pass the holder's GroupRoleGrant (the SDK does, from a 2i-aware release); a grant of another group or a stale one is refused",
    PolicyRemotePoolDuplicate: 'the remote pool is inline or an entry already: list it once',
    PolicyRemotePoolEntryNeedsLong: 'remote pool entries are long-format only',
    RecordHasPoolEntries: 'remove the remote pool entries of the record first',
    InvalidPolicyRemotePoolEntry: "pass the record's own entry PDA for the address",
    LaneCoolDownRunning:
      "the lane's CCV cool-down (a4) runs: wait until it ends, or the group owner acts (exempt)",
    StateSectionWrongGroup:
      'a State section of another group or membership: the writer rewrites it',
    RemoteTokenSourceInvalid:
      'a provider must be an executable program, not a policy engine, with at most 2 static accounts',
    RemoteTokenProviderAccountMismatch:
      "pass the ProviderConfig's provider program and statics in its order",
    RemoteTokenProviderAnswerInvalid: "the provider's answer does not decode: fix the provider",
    RemoteTokenUnavailable:
      'the provider has no remote token for this mint and chain: list it on the member, or exclude the chain',
    ProviderConfigMissing:
      "pass the group's ProviderConfig (the SDK passes it right after the owner wallet)",
    ProviderConfigMismatch: "the ProviderConfig is not this group's",
    ExternalBlocklistInvalid:
      'the external list and program do not match the commitment (a list moved to another program is refused): set the blocklist again',
    ExternalBlocklistAnswerInvalid:
      "the external blocklist's answer does not decode: fix the list program",
    ScopedEngineRequired:
      'a new policy-engine attachment must use the scoped hook authority (2i a13); only an edit of the same unscoped instance stays unscoped',
    UidFactoryInvalid: 'the UID factory must be an executable program with at most 2 statics',
    UidFactoryAnswerInvalid: "the UID factory's answer does not decode: fix the factory",
    UidNotFromFactory:
      "the lane's UID is not the factory's UID of this mint: set the factory's UID",
    UidNotVerified:
      "the group requires factory-verified UIDs: prove the lane's UID (provePoolGroupLaneUid, permissionless)",
    UidFactoryGenerationExhausted: 'the factory generation reached 255: no further factory change',
    UnlinkLeavesLaneUnlimited:
      "the unlink would leave a stamped lane without a rate limit (its record's default is disabled): pass ownLimits",
    LaneRateLimitAlreadySynced: 'the lane is stamped already: leave it out of the crank',
    ExitNoticeNoPause: 'file an exit notice only while a pause of the group covers the token',
    ExitNoticeNotMatured: 'the exit notice has not matured yet (7 days after filing): wait',
    ExitNoticeExpired: 'the exit notice expired: close it and file a new one',
    GroupRenounceBeforeCutover:
      'run the parity cutover before renouncing or transferring the group to the default key',
    LeftSlotNotHeld: "the token's State holds no left slot to release",
    LeftSlotReleaseTooEarly: 'the left slot is releasable 7 days after the leave: wait',
    LeftSlotProofIncomplete:
      "pass the token's lane PDA on every chain of the old group (absent or not linked to it)",
    LeftSlotLaneStillLinked:
      'a lane of the token is still linked to the old group: unlink or close it',
    CcvChangeNeedsNotice:
      "the group's CCV notice binds this move (a4): use a record with the same CCV set, wait for the cool-down, or the group owner acts; an off-home driven lane is closed by the token owner after it drops the chain, or by the group owner",
    RecordHasSaturatedReleases:
      'the record counted a saturating release (its accounting drifted): it cannot be removed; keep the chain',
    ExitTokenStateMissing:
      "pass the token's pool State with the opt-out close (the SDK does, from a 2i-aware release)",
    LaneGroupDriven:
      'a group-driven lane keeps SECURITY on its home record (2i), and takes no per-lane assignment (b1): assign the member (assignPoolGroupMemberPolicies), then resync its lanes (resyncPoolGroupMemberLanes); or hand-link the lane',
    // 2i b1, matched by name
    TokenHasConfig:
      "remove the member from its current connection source's subset lists first (setPoolGroupPolicyChainLanes or setPoolGroupChainLanes, the member passed), then assign it",
    TokenNotInPolicy:
      'assign the member to this connection policy first (assignPoolGroupMemberPolicies), then add it to the subset',
    ReassignTooManyChains:
      'a reassignment reads at most 48 chain records per transaction: the group owner moves it (exempt from the notice), or wait for paged sessions (b2)',
    LaneAssignmentStale:
      "resync the member's lanes first (resyncPoolGroupMemberLanes, permissionless), or the token owner or the group owner closes the lane",
    PolicyHasMembers:
      'move every member off the policy first (assignPoolGroupMemberPolicies to another source)',
    MemberPolicyMissing:
      'pass every named Policy the leaving member is assigned (the SDK does, from a b1-aware release)',
    // 2i b2 (fenced groups): matched by name, never by number
    GroupFenceRequired:
      'an unfenced pool group holds at most 48 chains: fence it first (setPoolGroupFence createSync, wait one inbound execution window, then enable), then add the chain',
    GroupSyncMissing:
      "the group is fenced and its GroupSync is not among the accounts (or it is another group's): resolve the transaction again (the resolver adds it), or build it with a b2-aware SDK",
    GroupSyncPending:
      "a record the group's open paged session has not stamped yet: page it (syncPoolGroupRecords, permissionless), in the same transaction as the write when a write was refused; a transfer fails closed until then",
    GroupSyncInProgress:
      "every session slot this write could use is open, or the policy's reset is still open: page the open session to completion (syncPoolGroupRecords), or the owner abandons it (setPoolGroupFence abandonSession), then write again",
    BindingFinishStarted:
      "the paged binding Finish has started: the target's records are frozen until its last page (setPoolGroupRateLimitDecimals finish with the remaining records); only the group owner may cancel it now",
    GroupAlreadyFenced: 'the group is fenced already (the fence is one way): nothing to do',
    // 2i b3a (the mint-level CCV copy)
    MintCcvCopyMissing:
      "the lane reads its CCVs from the mint's State and the mint has no CCV section: run syncPoolGroupMemberCCVs (permissionless); the CCV view reverts until then, it never answers no CCVs",
    MintCcvCopyWrongSource:
      "the mint's CCV section was copied from another SECURITY source than the lane's: run syncPoolGroupMemberCCVs for the member's assigned source with the lane (it moves a lane that follows the member on, and takes any other off its copy; the program refuses a sync for another source than the member's)",
    // 2i-e: only a flagged lane passed without an entry that needs a new set while 8 are in use
    // and whose own lane copy is stale (an entry kept or updated now keeps, drops or takes the ninth
    // set instead: `merge_member`)
    MintCcvMapFull:
      "a lane passed onto the mint copy has no entry, its schedule needs a new set while the copy holds 8 distinct sets, and its own lane copy is stale: sync that lane's own copy in the same transaction (it then moves off, working), or leave the lane out until the crank frees a set (syncPoolGroupMemberCCVs plans it last). On a fenced group the lane-copy sync waits for the open SECURITY session to end. On a pool program older than 2i-e (no MintCcvsSynced.entries_dropped) an entry that must change set while 8 are in use is refused too: upgrade the program, or take the lane off onto its synced lane copy (lanesOff)",
    MintCcvLaneRecordMissing:
      "a lane moves onto the mint copy only with its own chain record passed in the same instruction: pass the record of the lane's chain",
    MintCcvLaneCopyStale:
      "a lane leaves the mint copy only onto a current lane copy: run syncPoolGroupCCVs (or syncPoolGroupPolicyCCVs) for the lane first in the same transaction, with the lane's record",
    MintCcvBatchTooLarge:
      "the member sync would exhaust the instruction heap: split the batch (fewer members, or a member's lanes over two calls)",
    // 2i-e (the mint CCV copy's ninth set)
    MintCcvSetCapExceeded:
      'the mint CCV copy would hold a tenth set: a program invariant the SDK never plans; report it with the transaction (program invariant), and retry with fewer records in the instruction',
    MintCcvOwnerWalletReadOnly:
      "the sync would drop a mint CCV entry (a stale chain with no room and no later heal) and the pool owner's wallet was passed read only: retry with that member's owner wallet writable, or leave out the records whose chains have stale entries on it",
    // 2i-d (incremental member remote tokens)
    MemberRemoteChainNotListed:
      "an update_member_remote_tokens removes a chain the member does not list (EVM InlineRecordNotFound): the list changed since the write was planned; re-plan it from the member's current list (setPoolGroupMemberRemoteTokens does)",
    // 2i-g (the fee claim of a former group, NM1)
    FeeClaimPending:
      "part of this vault's balance is owed to a group the token left (its FeeClaim): withdraw at most the free part (getPoolGroupFeeClaim shows owed, held and free); the held part goes to the group by a drain (sweepPoolGroupFeeClaim, anyone), or becomes the owner's once that group's FEE_COLLECTOR releases the claim (releasePoolGroupFeeClaim)",
    FeeClaimOpen:
      "the token's fee vault holds a claim of a group it left with an entry still drainable (or, on a re-join, an entry of a token the group no longer lists): drain it (sweepPoolGroupFeeClaim, anyone) or have that group's FEE_COLLECTOR release it (releasePoolGroupFeeClaim), then join; a frozen vault of the token's own mint blocks until its owner thaws it. An SDK older than stage 2i-g passes no claimed vault accounts and is refused here: upgrade the SDK",
    FeeClaimInvalid:
      "the token's fee vault PDA holds data that is not its FeeClaim: a program invariant the SDK never causes; report it with the transaction",
    FeeClaimRecordMissing:
      "no fee claim of this group at the account: the claim was drained or released already, or the group passed is not the claim's (getPoolGroupFeeClaim names it)",
    FeeVaultNotWritable:
      "pass the fee vault PDA writable on a leave that records fees owed to the group (each member's third in-mint account of close_group_members); an SDK older than stage 2i-g passes it read only: upgrade the SDK",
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
 * Recovery texts of a generic error raised by one instruction, by the instruction name Anchor logs
 * (`Program log: Instruction: <Name>`): where the generic text would mislead.
 */
const INSTRUCTION_ERROR_RECOVERY: Readonly<
  Record<string, Partial<Record<PoolGroupProgramErrorName, string>>>
> = {
  // review 35-recheck R-M1: the only InvalidInputs of sync_member_ccvs after its account checks
  // 62-B RB-7: the 2i-g join takes 5 accounts per member; an older SDK's 4-account list is short
  // (or, with one proof per member, fails the fee-vault PDA pre-pass)
  JoinGroup: {
    FeeTokenVaultMissing:
      "on a 2i-g pool program each member takes 5 accounts (State, GroupMember, TokenAdminRegistry, the fee vault token account, then the [FEE_VAULT, mint] PDA, writable), then 2 per listed fee token: an SDK older than stage 2i-g builds the old 4-account layout; upgrade the SDK. Otherwise pass, per listed fee token and in list order, the fee mint and the member's fee vault",
    InvalidInputs:
      "on a 2i-g pool program each member's fifth account is its [FEE_VAULT, mint] PDA (writable), checked before any write: an SDK older than stage 2i-g builds the old 4-account layout (per-member layout changed); upgrade the SDK. Otherwise a trailing account (a left group's proof, a claim's rent payer, a claimed vault, escrow or recipient account) or the rent receiver is wrong",
  },
  SyncMemberCcvs: {
    InvalidInputs:
      "a member's section shrinks (a set refreshed, a pending set activated, an entry evicted or collapsed, a lane taken off) while its pool owner's wallet was passed read only. Either the instruction was built outside the SDK with the wallet read only (pass it writable), or the SDK did not foresee this shrink, which is an SDK bug: report it with the transaction. (The program's other InvalidInputs checks of this instruction cannot fail on an SDK-built call.)",
  },
}

/** The instruction-specific recovery of `name`, from the last instruction Anchor logged. */
function instructionRecovery(
  name: PoolGroupProgramErrorName,
  logs?: readonly string[] | null,
): string | undefined {
  const ran = (logs ?? [])
    .map((l) => /^Program log: Instruction: (\w+)$/.exec(l)?.[1])
    .filter((n): n is string => !!n)
    .at(-1)
  return ran ? INSTRUCTION_ERROR_RECOVERY[ran]?.[name] : undefined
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
    const recovery =
      instructionRecovery(known.name, logs) ?? POOL_GROUP_PROGRAM_ERROR_RECOVERY[known.name]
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
