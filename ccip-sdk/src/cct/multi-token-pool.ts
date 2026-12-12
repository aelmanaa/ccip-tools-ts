/**
 * Family-neutral multi-token pool (MTTP) types shared by the EVM and Solana CCT surfaces.
 *
 * It holds types, three runtime constant tuples (`MULTI_TOKEN_POOL_LANE_CHECKS`,
 * `MULTI_TOKEN_POOL_STEP_SIGNER_KINDS`, `DROPPABLE_REMOTE_POOL_FLAGS`), the two snapshot (de)serializers, and small lane helpers
 * both families' lane checks use (`abiWord`, `isStop`, internal). Both
 * `@chainlink/ccip-sdk/cct/evm` and `@chainlink/ccip-sdk/cct/solana` re-export the types with
 * `export type` and the runtime values as values. The module has no side effects and imports no
 * family code; the canonical JSON it hashes with lives in the internal `canonical.ts`.
 *
 * "Multi-token pool" names the feature: on EVM a `BurnMintMultiTokenPool` with its `PoolConfigManager`
 * and three policy stores; on Solana the burn/mint pool program with pool groups. The word "group"
 * alone never appears in a public name, because "token group" means the CCIP API `TokenGroup`.
 *
 * @packageDocumentation
 */

import { getAddress } from 'ethers'

import type {
  ChainGetter,
  LaneRecordType,
  LaneStatus,
  PoolDataFormat,
  RateLimiterState,
  TokenTransferFeeConfig,
  TransferDirection,
} from '../chain.ts'
import type { FinalityRequested } from '../extra-args.ts'
import type { ChainFamily } from '../networks.ts'
import { jsonParse } from '../utils.ts'
import { canonicalHash, canonicalJson } from './canonical.ts'
import { type CCTStateChange, CCTParamsInvalidError } from './errors.ts'
import type { RateLimitConfig } from './rate-limit.ts'
import { encodeRemoteAddress } from './remote-address.ts'

/** A transfer direction: core {@link TransferDirection}, the one direction type of the SDK. */
export type MultiTokenPoolDirection = TransferDirection

// owned by core (chain.ts), next to `LaneRecordType`; re-exported for the CCT surfaces
export { type PoolDataFormat, POOL_DATA_FORMATS } from '../chain.ts'

/** A reference to a shared policy: an EVM policy name, or a Solana policy id. */
export type MultiTokenPoolPolicyRef =
  | {
      /** EVM policy name (see `PolicyName`). */
      name: string
    }
  | {
      /** Solana policy id within the pool group. */
      id: number
    }

/**
 * Where a lane's record of one type comes from.
 * - `'inline'`: the token's own record for this lane (EVM inline record; Solana class source 0).
 * - `'policy'`: a named, shared policy's record for this chain.
 * - `'default'`: a shared default (EVM policy chain-0 record; Solana pool-group default or chain record).
 * - `'none'`: no record resolves; a transfer that reads this type reverts.
 */
export type MultiTokenPoolConfigSource =
  | {
      /** The token's own record for this lane. */
      kind: 'inline'
    }
  | {
      /** A named, shared policy's record for this chain. */
      kind: 'policy'
      /** The policy the record belongs to. */
      policy: MultiTokenPoolPolicyRef
    }
  | {
      /** A shared default record. */
      kind: 'default'
      /** The policy whose default applies (EVM); absent for the Solana pool-group default. */
      policy?: MultiTokenPoolPolicyRef
    }
  | {
      /** No record resolves. */
      kind: 'none'
    }

/**
 * The four buckets of one lane or record, as callers write them: each the family-neutral
 * `RateLimitConfig`, range-checked per family when parsed (EVM `uint128`, Solana `u64`).
 */
export type MultiTokenPoolRateLimits = {
  /** Outbound bucket (finality transfers, or every transfer without a fast-finality bucket). */
  outbound: RateLimitConfig
  /** Inbound bucket. */
  inbound: RateLimitConfig
  /** Outbound faster-than-finality bucket. */
  fastFinalityOutbound: RateLimitConfig
  /** Inbound faster-than-finality bucket. */
  fastFinalityInbound: RateLimitConfig
}

/** The four buckets of a {@link MultiTokenPoolRateLimits}, in one place. @internal */
export const RATE_LIMIT_BUCKETS = [
  'outbound',
  'inbound',
  'fastFinalityOutbound',
  'fastFinalityInbound',
] as const satisfies readonly (keyof MultiTokenPoolRateLimits)[]

/** The four rate-limit buckets of one lane, as core `RateLimiterState` (`null` = disabled). */
export type MultiTokenPoolLaneRateLimits = {
  /** Outbound bucket (finality transfers, or every transfer without a fast-finality bucket). */
  outbound: RateLimiterState
  /** Inbound bucket. */
  inbound: RateLimiterState
  /** `undefined` when the lane has no faster-than-finality bucket and the default bucket applies. */
  fastFinalityOutbound?: RateLimiterState
  /** Inbound faster-than-finality bucket, as `fastFinalityOutbound`. */
  fastFinalityInbound?: RateLimiterState
}

/** One remote pool a lane trusts, in the remote chain's canonical address format. */
export type MultiTokenPoolRemotePool = {
  /** Canonical remote pool address, the spelling `parseRemoteAddress` returns. */
  address: string
  /**
   * Whether this pool may send 32-byte legacy pool data, which names no source token, so the pool is
   * trusted by its address alone (the EVM contract field is `allowLegacyPoolDataOnReceive`).
   */
  allowLegacyPoolData: boolean
}

/**
 * Parameters shared by the cross-family lane reads, identical on both managers. Each family adds
 * its own block: {@link EVMMultiTokenPoolLaneExtension} (`evm`), {@link SolanaMultiTokenPoolLaneExtension}.
 */
export type MultiTokenPoolLaneParams = {
  /** Local token (EVM address; Solana mint). */
  tokenAddress: string
  /** CCIP selector of the remote chain (`uint64`). */
  remoteChainSelector: bigint
  /**
   * EVM: the multi-token pool; when omitted, resolved as `TAR.getPool(token)` through
   * `evm.registryAddress`. Solana: the pool program; when omitted, the program that owns the mint's
   * pool.
   */
  poolAddress?: string
  /**
   * EVM only: TAR, or a Router/OnRamp/OffRamp to resolve it from, when `poolAddress` is omitted.
   * @deprecated Use `evm.registryAddress` (EVM only); refused on Solana.
   */
  registryAddress?: string
}

/** The EVM-only fields of a lane read, under `evm`. */
export type EVMMultiTokenPoolLaneOptions = {
  /** TAR, or a Router/OnRamp/OffRamp to resolve it from, when `poolAddress` is omitted. */
  registryAddress?: string
}

/** The family block of an EVM lane read (`getMultiTokenPoolLane`, the lane check, the quote). */
export type EVMMultiTokenPoolLaneExtension = {
  /** EVM-only fields. */
  evm?: EVMMultiTokenPoolLaneOptions
  /** Not on EVM. */
  solana?: never
  /**
   * TAR, or a Router/OnRamp/OffRamp to resolve it from, when `poolAddress` is omitted.
   * @deprecated Use `evm.registryAddress`; both given must name the same address.
   */
  registryAddress?: string
}

/** The family block of a Solana lane read: none (`poolAddress` is the pool program). */
export type SolanaMultiTokenPoolLaneExtension = {
  /** Not on Solana. */
  evm?: never
  /** Not on Solana (EVM only). */
  registryAddress?: never
}

/**
 * Whether the remote pool of one lane reads long pool data, for a remote chain the SDK cannot read,
 * supplied by the caller. Keyed by `(remoteChainSelector, remoteToken, remotePoolAddress)`: it applies
 * only to a lane whose resolved remote token and trusted remote pool are exactly these.
 *
 * @remarks Rules, enforced by every op and planner:
 * - accepted only for a remote family the SDK has no reader for. EVM and Solana remotes always need
 *   `getChain`: omitting `getChain` does not unlock attestations for them;
 * - refused when `getChain` can read `remoteChainSelector`: an attestation never overrides a live fact;
 * - refused when `now > validUntil` or `validUntil - attestedAt` exceeds 24 hours;
 * - never used by a check that makes lanes live (EVM unpauses, `setPool` to an MTTP, a Router change,
 *   Solana pause clears and `drivenLanesPaused: false`), which always read the remote side. So a lane
 *   to a family with no SDK reader cannot be made live through the SDK: the operator builds that one
 *   call from the vendored ABI (`MULTI_TOKEN_POOL_OPERATIONS` names the function) and owns the check;
 * - planners never copy attestations into step `inputs` or reuse them across runs: a resumed plan
 *   must be given them again, with `attestedAt` after the run started;
 * - supplies only the long-data fact; the remote lane's reverse mapping and the UID pairing checks
 *   still need `getChain`;
 * - every attestation used is reported in the op's `warnings`.
 */
export type MultiTokenPoolRemoteAttestation = {
  /** CCIP selector of the remote chain. */
  remoteChainSelector: bigint
  /** The lane's remote token, in the remote chain's format. */
  remoteToken: string
  /** The remote pool the attestation is about; it must be one of the lane's trusted remote pools. */
  remotePoolAddress: string
  /** Whether the remote pool reads long pool data. */
  acceptsLongPoolData: boolean
  /** Unix seconds when the fact was checked. */
  attestedAt: bigint
  /** Unix seconds after which the attestation is refused (at most 24 hours after `attestedAt`). */
  validUntil: bigint
  /** Who checked and how, e.g. "pool-groups lane format 'long', read by ops on 2026-11-26". */
  reason: string
}

/**
 * Options of every op and planner whose guards read the remote side of a lane.
 *
 * @remarks Remote facts are tri-state: `known`, `missing`, `unknown`. A `missing` fact fails the guard
 * with `CCTParamsInvalidError`; an RPC or transport failure is rethrown as the core transient error it
 * is (with `context.operation`); a chain the SDK cannot read needs a `remoteAttestations` entry for
 * each affected lane, else the guard fails closed with `CCTParamsInvalidError(param: 'getChain')`.
 * There is no switch that skips a guard.
 */
export type MultiTokenPoolRemoteCheckOptions = {
  /** Resolves a remote chain (core `ChainGetter`). Only core `Chain` reads are used on it. */
  getChain?: ChainGetter
  /** Long-data facts for lanes whose remote chain the SDK cannot read; see {@link MultiTokenPoolRemoteAttestation}. */
  remoteAttestations?: MultiTokenPoolRemoteAttestation[]
}

/** A family-neutral view of one token's lane. */
export type MultiTokenPoolLane = {
  /** Chain family of the local pool. */
  family: typeof ChainFamily.EVM | typeof ChainFamily.Solana
  /** Local token (EVM address; Solana mint). */
  tokenAddress: string
  /** CCIP selector of the remote chain. */
  remoteChainSelector: bigint
  /** Whether the lane has any configuration at all. */
  exists: boolean
  /** Remote token in the remote chain's format, or `null` when no connection resolves. */
  remoteToken: string | null
  /** Remote pools the lane trusts for inbound messages. */
  remotePools: MultiTokenPoolRemotePool[]
  /** Pool data the lane sends. */
  poolDataFormat: PoolDataFormat
  /** Where each record type resolves from. */
  sources: Record<LaneRecordType, MultiTokenPoolConfigSource>
  /** Resolved rate-limit buckets. */
  rateLimits: MultiTokenPoolLaneRateLimits
  /** Directions held by a stop: an enabled 0/0 bucket (e.g. written by `stopMultiTokenPoolLanes`). */
  stopped: {
    /** Outbound is held by a stop. */
    outbound: boolean
    /** Inbound is held by a stop. */
    inbound: boolean
  }
  /** Resolved fee and destination overheads, when an outbound fee record resolves. */
  tokenTransferFeeConfig?: TokenTransferFeeConfig
  /** Resolved CCV lists per direction (`address(0)` = the default CCVs). */
  ccvs: {
    /** CCVs an outbound transfer needs. */
    outbound: string[]
    /** CCVs an inbound transfer needs. */
    inbound: string[]
  }
  /** Whether a hook contract resolves for the lane. */
  hasHooks: boolean
  /**
   * Core `LaneStatus`. Scope mapping on Solana: pool-group pause → `'global'`; chain record pause or
   * `drivenLanesPaused` → `'chain'`; a (mint, chain) lane pause → `'token'`, which on Solana means
   * this token on this chain only; `getPoolGroupLane` gives the exact source.
   */
  outboundStatus: LaneStatus
  /** Core `LaneStatus` inbound; scopes as `outboundStatus`. */
  inboundStatus: LaneStatus
}

/**
 * Codes of the lane check and of the post-state guards: a closed runtime tuple.
 *
 * @remarks What each code means:
 * - `TOKEN_NOT_REGISTERED`: the pool's PoolConfigManager does not register the token.
 * - `RECORD_MISSING`: a lane with a connection lacks a record a transfer reads; transfers revert.
 * - `NO_CONNECTION`: the lane has no usable connection: none resolves for the token and chain, or one
 *   resolves but its remote token does not (a policy provider without an answer). It describes a
 *   lane's state, whatever made it so.
 * - `LANE_CLOSED`: a write removes the connection of a lane that has one, so in-flight inbound
 *   messages can no longer execute. It describes what a write does; confirm it with `confirmClosing`.
 * - `REMOTE_TOKEN_ENCODING`: the remote token is not a valid address of the remote chain's family.
 * - `REMOTE_TOKEN_SHARED`: another local token resolves the same remote token on that chain.
 * - `NO_REMOTE_POOL`: the remote registry names no pool for the remote token (or the lane trusts no
 *   remote pool): a send burns here and nothing releases it there.
 * - `POOL_DATA_FORMAT_MISMATCH`: the lane sends long pool data to a remote pool that reads only legacy,
 *   or a remote pool sends legacy data this lane does not accept from it.
 * - `LEGACY_RECEIVE_FROM_MULTI_TOKEN_POOL`: the lane accepts legacy pool data, which names no source
 *   token, from a remote multi-token pool.
 * - `DEST_BYTES_OVERHEAD_TOO_LOW` / `DEST_GAS_OVERHEAD_TOO_LOW`: the destination overheads cannot carry
 *   the pool data, or fall below the SDK's safety minimum for the release (200,000 gas, +100,000 when
 *   a hook resolves, +30,000 when the token has a pool data provider, on the releasing side; a margin,
 *   not the release's need, A27). The gas floor is an error when the write sets the lane's gas, takes
 *   the lane live, or raises the floor (a hook or provider it sets), and a warning on a lane that
 *   already missed it under a write that leaves its gas alone (A32). The release runs on the
 *   receiving side, with that side's hook: a
 *   lane's `destGasOverhead` must carry the remote lane's hook, and the remote lane's record must
 *   carry this lane's hook (A26). Both sides judge both, so a record is fixed in order: the side
 *   whose record is too low raises it first (its own rule checks it against the other side's hook),
 *   then any write on the other side passes. Raising only the side that reports the finding on the
 *   remote record does not clear it.
 * - `NO_FEE_RECORD`: no fee record resolves; a send reverts.
 * - `TRANSFER_FEE_ABOVE_CAP`: the resolved basis-point fee is above the caller's cap.
 * - `INBOUND_BELOW_REMOTE_OUTBOUND`: the inbound rate limit is below the remote outbound one.
 * - `RATE_LIMIT_REFILL`: the write refills a bucket above what it holds now (a changed config starts
 *   full: a lowered capacity, a policy switch, an inline record removed, a stop lifted).
 * - `SECURITY_CHANGED`: the write changes the CCVs a live lane resolves (pending messages that lack
 *   the new CCVs revert; transfers skip a CCV removed).
 * - `PAUSE_UNSERVED`: a pause names a token whose registry pool does not call this PCM (another PCM,
 *   another pool type, or none): the pause stops none of its transfers.
 * - `REMOTE_TOKEN_CHANGED`: the write changes a connected lane's remote token; inbound messages sent
 *   by the old one revert (`SourceTokenMismatch`) until the mapping is restored.
 * - `RAMP_NOT_V2`: a direction of the lane goes live (or, in the lane check, is live) while a
 *   serving pool's Router routes the chain through a ramp below 2.0 (its OnRamp outbound; inbound, no
 *   OffRamp 2.0 among those it lists), an error: a pre-v2 ramp prices and verifies without the
 *   PoolConfigManager's fee and CCV records. A warning when the Router has no ramp for the chain in
 *   that direction (every transfer reverts until it does).
 * - `DEST_BYTES_OVERHEAD_ABOVE_LEGACY`: a legacy lane toward a pool that reads no long pool data (a
 *   non-MTTP) has `destBytesOverhead` above 32: the spec wants exactly 32, so the size check refuses
 *   an accidental long-format send before the burn (a warning).
 * - `HOOK_CHANGED`: the write changes the hook a live lane resolves (its allowlist and policy checks),
 *   or moves it to a hook that shares the policy engine (whose policies are keyed by the old hook).
 *   On any connected lane, also when the new hook gates senders differently (spec:1502-1506: the
 *   allowlist flag, its members, or the decision on a sender in neither list; no hook is a disabled,
 *   empty list): an error unless `confirmAllowListChanges` lists the lane. Known gap: the policy
 *   engine's target-default agreement (spec step 3) is not compared.
 * - `DEFAULT_CCVS_DROPPED`: a CCV list without the default placeholder drops the ramps' default CCVs.
 * - `HOOK_CALLER_MISSING`: the lane's hook does not authorize a serving pool.
 * - `UID_MISMATCH`: the additional pool data does not pair: a provider on one side refuses what the
 *   other sends (legacy receive sends none), or a provider refuses to produce data for its token.
 * - `POOL_CANNOT_MINT_BURN`: the pool lacks mint or burn on the token.
 * - `REMOTE_LANE_MISMATCH`: the remote side does not point back at this lane, or its registry's pool
 *   is not among the trusted ones.
 * - `LANE_PAUSED`: a global, chain or token pause holds the lane in a direction; lift it with the
 *   matching unpause.
 * - `LANE_STOPPED`: an EVM lane stop holds a direction: its rate limit bucket is enabled with no
 *   capacity and no rate. Not a pause: lift it by writing a non-zero bucket (`liftMultiTokenPoolLaneStops`).
 * - `REMOTE_UNREADABLE`: a remote fact the check needs could not be read (no `getChain`, or a remote
 *   family the SDK cannot read yet), so the check fails closed; pass `getChain`, or a
 *   `remoteAttestations` entry where one applies.
 * - `CCVS_NOT_SYNCED`, `LANE_NOT_ADMITTED`, `ACCOUNT_LOCKS_EXCEEDED`: Solana pool-group lane states.
 * - `REMOTE_ATTESTED`: a remote fact came from an attestation, not a read (a warning).
 * - `UID_MIGRATION_UNCHECKED`: a factory UID provider is set on a token whose registry shows a pool
 *   history (another pool serves it, or an admin transfer is pending) that the SDK cannot check yet;
 *   the write is refused. It is about the token: its `remoteChainSelector` is `0n`.
 * - `LANE_UNREADABLE`: a local fact of the lane could not be read (e.g. a hook's authorized callers,
 *   or a pool-group account), so the check fails closed. `REMOTE_UNREADABLE` is the remote side.
 * - `RAMP_CHANGED`: a Router change swaps a live lane's OnRamp for another one (a ramp version
 *   change): a warning, the lane stays open through the new ramp.
 * - `LANE_NOT_MIGRATED`: a Solana pool-group lane still at its pre-2h layout after its group's
 *   cutover (`LaneNotMigrated`): every transfer reverts until it is migrated.
 * - `DECIMALS_UNBOUND`: the lane takes RATE_LIMIT from a record with no decimals binding
 *   (`RateLimitDecimalsUnbound`; EVM: a rate-limit policy without `localDecimals`).
 * - `DECIMALS_MISMATCH`: the lane takes RATE_LIMIT from a record bound to other decimals than the
 *   token's (`InvalidRateLimitPolicyDecimals`): every transfer reverts.
 * - `FEE_NOT_ENABLED`: the lane's fee record is missing or disabled where the pool requires one
 *   (`LaneFeeNotFound`): every send reverts.
 * - `FTF_BUCKET_MISSING`: faster-than-finality transfers revert for want of the lane's governed FTF
 *   bucket (`FtfRateLimitBucketMissing`); full finality is unaffected.
 * - `REMOTE_POOL_RECORD_EMPTY`: the lane takes its remote pools from a record that holds none
 *   (`RemotePoolRecordNotFound`): every transfer reverts.
 *
 * Solana pool-group membership, fee custody and providers (2h groups 3 and 4):
 * - `MEMBER_LANE_UNLINKED`: a bound member's lane outside its group (`MemberLaneNotLinked`, rule
 *   1): every transfer reverts; link it to the group, close it, or leave the group.
 * - `MINT_NOT_MEMBER`: a linked lane whose mint is not a bound member of the lane's group (another
 *   group's member, a left member, another member index, or after the group's cutover:
 *   `LaneMintNotMember`, rules 2, 3, 5, 6): every transfer reverts.
 * - `MEMBER_LANE_UNCOUNTED`: a member's hand-linked lane not counted in its membership
 *   (`MemberLaneNotCounted`, rule 4): bind the member with the lane.
 * - `SUBSET_EXCLUDED`: after the cutover, a hand-linked lane whose CONNECTION is the chain record
 *   and whose member the record's subset does not admit (`SubsetTokenNotFound`, rule 7).
 * - `POOL_DATA_PROVIDER_CONFLICT`: the lane's SECURITY engine provides pool data and the lane sends
 *   a UID (`AdditionalPoolDataConflict`) or the legacy format (`ProviderRequiresLongPoolData`).
 * - `PROVIDER_DROPPED`: a write turns a pool-data provider off because the engine it sets omits the
 *   provider flag (a warning).
 * - `EVENTS_UNREAD`: the events of a landed transaction could not be read; the result keeps its
 *   predicted fields (a warning).
 * - `FEES_UNSWEPT`: a leave leaves a fee balance in a member's vault (a gate skips the sweep).
 * - `SWEEP_DIFFERS`: a landed leave swept otherwise than predicted (the vault or a gate changed).
 * - `LEFT_SLOT`: a leave leaves the mint's slot held by the group until that group cuts over.
 * - `SLOT_TAKEN`: a write takes a mint's slot from another group, dropping that group's token
 *   pause of it.
 * - `FEE_TOKEN_UNLISTED`: a billing token the group's fee list leaves out: members' fees in it are
 *   not swept at a leave.
 * - `FEE_LIST_MOVES_BALANCE`: a fee-list change moves where a member's existing vault balance goes
 *   at its leave.
 * - `RECORD_TABLE_STALE`: a lookup table made for the group's records lacks an account the program
 *   now needs (the group registry).
 * - `V1_LANES_UNCHECKED`: a join or bind of a mint with standalone lanes cannot check its 1.6-only
 *   lanes toward chains the SDK does not know (they stop too, rule 1).
 * - `LANE_COUNT_DRIFT`: a lane total or a member's counted-lane total drifted from the lanes (a
 *   clamped release, `LaneReleaseSaturated` / `MemberLaneCountSaturated`, or a recount).
 * - `DECIMALS_BOUND`: the RATE_LIMIT target is bound already (nothing to do).
 * - `OWN_POOLS_OVERFLOW`: a lane would hold more than 32 own pools once converted
 *   (`TooManyLaneRemotePools`).
 * - `MEMBER_LANE_STOPPED`: a migration step stops a live lane through the membership rules (bind,
 *   detach or cutover), acknowledged by the caller: its transfers revert from then on.
 * - `STATE_LAYOUT_INVALID`: a mint's pool `State` has bytes no 2h layout explains: every group-tail
 *   path refuses it (`InvalidStateLayout`).
 * - `GROWTH_RENT`: enabling a chain past the account's room grows the pool group (and a named
 *   policy): the 25th to the 48-chain length once (192 bytes) before 2i b2, then 64-chain steps from
 *   b2 (at chains 25, 65, 129, 193); the rent is topped up from the step's signer (the Squads vault
 *   under Squads); a warning with the amount. Whole-set writers above 24 records then need the
 *   group's record lookup table.
 * - `FENCE_RECOMMENDED`: enabling chain 25 to 48 on an unfenced pool group (2i b2): every group-wide
 *   write takes all records at once and the group stops at 48; fencing makes those writes paged and
 *   lifts the cap to 256. A warning; at chain 49 the plan is blocked (`fenceRequired`) until fenced.
 * - `FINALITY_INHERITED`: a joining token's existing lane allowed another finality than the pool
 *   group's chain record it inherits CONNECTION from once linked (2i-c UD-2). A warning; a named
 *   CONNECTION policy keeps the token's own.
 * - `EMPTY_POOL_DATA_REFUSED`: a Solana pool-group lane with an inline inbound CCV threshold, whose
 *   mint decimals differ from the stored remote decimals: from 2i-c, empty pool data (a 1.5.0
 *   source pool) converts with the mint's decimals on a linked lane, and the threshold's equality
 *   rule then refuses it. A warning; data reporting the stored decimals is received.
 * - `CCVS_FAIL_AT_ACTIVATION`: a Solana pool-group lane on the mint CCV copy (2i-e) whose set
 *   cannot move to its record's new schedule before that schedule activates (the copy holds 9 sets
 *   and no set frees, review 46 R-e1), and the caller opted out of spilling it onto its own lane
 *   copy (`spillToLaneCopies: false`): it fails closed from the activation until a crank after it.
 * - `RATE_LIMIT_EVENT_MISSING`: a landed transfer on a lane linked to a 2i pool group carries no
 *   rate-limit event (`OutboundRateLimitConsumed` and the three others), which a 2i program always
 *   emits before it: an indexer cannot attribute it to its group.
 * - `LANE_ASSIGNMENT_STALE`: a lane of a 2i (b1) pool group does not follow its member's current
 *   policy assignment yet, or cannot (its new record is missing): it fails closed until resynced.
 * - `GROUP_SYNC_PENDING`: a lane of a fenced 2i (b2) pool group reads a record its group's open
 *   paged session has not stamped yet, past the session's effective time: it fails closed
 *   (`GroupSyncPending`) until the record is paged (`syncPoolGroupRecords`, permissionless).
 * - `FEE_CLAIM_OWED`: Solana pool groups 2i-g: fees stay owed to a group the token left (a leave's
 *   residue recorded as a `FeeClaim`, or a drain entry that cannot move now and stays owed). A
 *   warning with the amounts.
 * - `FEE_CLAIM_DROPPED`: a 2i-g join drops a frozen entry of a former group's claim: its tokens stay
 *   in the frozen vault, owed to no one once thawed. A warning.
 * - `FEE_TOKEN_FREEZE_AUTHORITY`: a listed fee token has a freeze authority, which can turn a
 *   former group's owed fees into a loss at a member's next join (2i-g D-drop); an error-level
 *   warning when the authority is a member's pool owner, a role holder or the group owner.
 * - `FEE_VAULT_UNLISTED`: a joining token's fee vault holds a balance in a token the group does not
 *   list: the group's FEE_COLLECTOR can withdraw it during the membership (2i-g D-pre), unless the
 *   join withdraws it first (`withdrawFirst`).
 */
export const MULTI_TOKEN_POOL_LANE_CHECKS = [
  'TOKEN_NOT_REGISTERED',
  'RECORD_MISSING',
  'NO_CONNECTION',
  'LANE_CLOSED',
  'REMOTE_TOKEN_ENCODING',
  'REMOTE_TOKEN_SHARED',
  'NO_REMOTE_POOL',
  'POOL_DATA_FORMAT_MISMATCH',
  'LEGACY_RECEIVE_FROM_MULTI_TOKEN_POOL',
  'DEST_BYTES_OVERHEAD_TOO_LOW',
  'DEST_GAS_OVERHEAD_TOO_LOW',
  'NO_FEE_RECORD',
  'TRANSFER_FEE_ABOVE_CAP',
  'INBOUND_BELOW_REMOTE_OUTBOUND',
  'RATE_LIMIT_REFILL',
  'SECURITY_CHANGED',
  'HOOK_CHANGED',
  'RAMP_NOT_V2',
  'DEST_BYTES_OVERHEAD_ABOVE_LEGACY',
  'REMOTE_TOKEN_CHANGED',
  'PAUSE_UNSERVED',
  'DEFAULT_CCVS_DROPPED',
  'HOOK_CALLER_MISSING',
  'UID_MISMATCH',
  'POOL_CANNOT_MINT_BURN',
  'REMOTE_LANE_MISMATCH',
  'LANE_PAUSED',
  'LANE_STOPPED',
  'REMOTE_UNREADABLE',
  'CCVS_NOT_SYNCED',
  'LANE_NOT_ADMITTED',
  'ACCOUNT_LOCKS_EXCEEDED',
  'REMOTE_ATTESTED',
  'UID_MIGRATION_UNCHECKED',
  'LANE_UNREADABLE',
  'RAMP_CHANGED',
  'LANE_NOT_MIGRATED',
  'DECIMALS_UNBOUND',
  'DECIMALS_MISMATCH',
  'FEE_NOT_ENABLED',
  'FTF_BUCKET_MISSING',
  'REMOTE_POOL_RECORD_EMPTY',
  'MEMBER_LANE_UNLINKED',
  'MINT_NOT_MEMBER',
  'MEMBER_LANE_UNCOUNTED',
  'SUBSET_EXCLUDED',
  'POOL_DATA_PROVIDER_CONFLICT',
  'PROVIDER_DROPPED',
  'EVENTS_UNREAD',
  'FEES_UNSWEPT',
  'SWEEP_DIFFERS',
  'LEFT_SLOT',
  'SLOT_TAKEN',
  'FEE_TOKEN_UNLISTED',
  'FEE_LIST_MOVES_BALANCE',
  'RECORD_TABLE_STALE',
  'V1_LANES_UNCHECKED',
  'LANE_COUNT_DRIFT',
  'DECIMALS_BOUND',
  'OWN_POOLS_OVERFLOW',
  'MEMBER_LANE_STOPPED',
  'STATE_LAYOUT_INVALID',
  'GROWTH_RENT',
  'RATE_LIMIT_EVENT_MISSING',
  'LANE_ASSIGNMENT_STALE',
  'GROUP_SYNC_PENDING',
  'FENCE_RECOMMENDED',
  'FINALITY_INHERITED',
  'EMPTY_POOL_DATA_REFUSED',
  'CCVS_FAIL_AT_ACTIVATION',
  'FEE_CLAIM_OWED',
  'FEE_CLAIM_DROPPED',
  'FEE_TOKEN_FREEZE_AUTHORITY',
  'FEE_VAULT_UNLISTED',
] as const

/** One lane check code. */
export type MultiTokenPoolLaneCheck = (typeof MULTI_TOKEN_POOL_LANE_CHECKS)[number]

/**
 * One finding of a multi-token pool check: the shape every MTTP read, check and guard reports.
 * @typeParam C - The closed set of check codes of that report.
 */
export type MultiTokenPoolFinding<C extends string> = {
  /** The check that produced the finding. */
  check: C
  /** `'error'`: it fails, loses funds, or the write is refused. `'warning'`: reported only. */
  severity: 'error' | 'warning'
  /** What is wrong and how to fix it. */
  reason: string
}

/** One finding of `checkMultiTokenPoolLane` and of the post-state guards of a write. */
export type MultiTokenPoolLaneFinding = MultiTokenPoolFinding<MultiTokenPoolLaneCheck> & {
  /** Local token of the lane. */
  tokenAddress: string
  /** Remote chain of the lane; `0n` when the finding is about the token, not one lane. */
  remoteChainSelector: bigint
  /** The record type involved, when one is. */
  recordType?: LaneRecordType
}

/**
 * Sorts findings in place, deterministically: errors first, then by check code, then by reason.
 * Every finding list the MTTP reads and guards return goes through it.
 * @internal
 */
export function sortFindings<F extends MultiTokenPoolFinding<string>>(findings: F[]): F[] {
  return findings.sort(
    (a, b) =>
      (a.severity === b.severity ? 0 : a.severity === 'error' ? -1 : 1) ||
      a.check.localeCompare(b.check) ||
      a.reason.localeCompare(b.reason),
  )
}

/**
 * A remote fact, family-neutral: read, absent on the remote chain, or unreadable. Each family's
 * remote reader returns it.
 * @internal
 */
export type MultiTokenPoolRemoteFact<T> =
  | ({ status: 'known' } & T)
  | {
      /** `'missing'`: the remote side lacks it; `'unknown'`: the SDK cannot read that chain. */
      status: 'missing' | 'unknown'
      /** What is missing or why it cannot be read. */
      reason: string
      /**
       * The error that left it unread, when one did (e.g. `getChain` rejecting): tells "no RPC for
       * that chain" from a transient transport failure worth a retry.
       */
      cause?: unknown
    }

/** Tri-state fact: `'unknown'` is never treated as `'missing'`. */
export type MultiTokenPoolFact = 'known' | 'missing' | 'unknown'

/** Params of `checkMultiTokenPoolLane` on both families. */
export type CheckMultiTokenPoolLaneParams = MultiTokenPoolLaneParams &
  MultiTokenPoolRemoteCheckOptions & {
    /** Directions that must be open for `ok`; defaults to both. */
    expectOpen?: MultiTokenPoolDirection[]
    /** Lowest acceptable `destGasOverhead`; defaults to 200,000 (plus 100,000 when a hook resolves). */
    minDestGasOverhead?: number
    /** Highest acceptable transfer fee in bps, both tiers; defaults to 1,000. */
    maxTransferFeeBps?: number
    /**
     * EVM only: remote chains where the lane may accept legacy pool data from a remote multi-token
     * pool (a migration window; `migrateTokenPoolToMultiTokenPool` sets it for its own lanes).
     */
    migrationWindowChains?: bigint[]
    /** Solana only: extra accounts a program caller adds, for the send lock budget. */
    lockBudget?: {
      /** Accounts the calling program adds to the send. */
      extraAccounts?: number
      /** Fee token of the send (WSOL adds one account). */
      feeToken?: string
    }
  }

/** Result of `checkMultiTokenPoolLane`. */
export type MultiTokenPoolLaneCheckResult = {
  /** The lane as read. */
  lane: MultiTokenPoolLane
  /** Every finding, errors and warnings. */
  findings: MultiTokenPoolLaneFinding[]
  /**
   * The remote side, tri-state:
   * - `'known'`: read and checked;
   * - `'missing'`: read, and the remote side lacks what the lane needs (e.g. no pool registered);
   * - `'unknown'`: not read: the SDK cannot read that chain, `getChain` is missing, or the lane has no
   *   connection to check.
   * `ok` already folds this in (fail closed): gate on `ok`.
   */
  remote: MultiTokenPoolFact
  /**
   * `true` when no error finding remains. It usually needs remote `'known'`, but a token-scope
   * pause or stop waives a missing remote pool, so it can be `true` with `'missing'`; remote
   * `'unknown'` is never ok.
   */
  ok: boolean
}

/** Params of `getMultiTokenPoolTransferQuote` on both families. */
export type GetMultiTokenPoolTransferQuoteParams = MultiTokenPoolLaneParams & {
  /** Amount to transfer, in local token units. */
  amount: bigint
  /** Requested finality; picks the fee tier. Defaults to waiting for finality. */
  finality?: FinalityRequested
  /** Fee token for the Router fee; defaults to native. */
  feeToken?: string
}

/** EVM params of `getMultiTokenPoolLane`. */
export type EVMMultiTokenPoolLaneParams = MultiTokenPoolLaneParams & EVMMultiTokenPoolLaneExtension
/** EVM params of `checkMultiTokenPoolLane`. */
export type EVMCheckMultiTokenPoolLaneParams = CheckMultiTokenPoolLaneParams &
  EVMMultiTokenPoolLaneExtension
/** EVM params of `getMultiTokenPoolTransferQuote`. */
export type EVMGetMultiTokenPoolTransferQuoteParams = GetMultiTokenPoolTransferQuoteParams &
  EVMMultiTokenPoolLaneExtension
/** Solana params of `getMultiTokenPoolLane`. */
export type SolanaMultiTokenPoolLaneParams = MultiTokenPoolLaneParams &
  SolanaMultiTokenPoolLaneExtension
/** Solana params of `checkMultiTokenPoolLane`. */
export type SolanaCheckMultiTokenPoolLaneParams = CheckMultiTokenPoolLaneParams &
  SolanaMultiTokenPoolLaneExtension
/** Solana params of `getMultiTokenPoolTransferQuote`. */
export type SolanaGetMultiTokenPoolTransferQuoteParams = GetMultiTokenPoolTransferQuoteParams &
  SolanaMultiTokenPoolLaneExtension

/** A transfer quote with the pool's basis-point token fee, which the Router's `getFee` leaves out. */
export type MultiTokenPoolTransferQuote = {
  /** Token transfer fee in USD cents the Router charges for this tier. */
  feeUSDCents: bigint
  /** Destination gas overhead of the lane. */
  destGasOverhead: number
  /** Destination bytes overhead of the lane. */
  destBytesOverhead: number
  /** Basis-point fee the pool takes from the amount, for this tier. */
  tokenFeeBps: number
  /** Amount the pool deducts from the transfer as its token fee, in local token units (as core `TokenTransferFee.feeDeducted`). */
  feeDeducted: bigint
  /** Amount the receiver gets: `amount - feeDeducted`. */
  netAmount: bigint
  /**
   * Whether a fee record resolves: `true` on EVM; on Solana `false` for a legacy lane without a fee
   * record (the send falls back to the FeeQuoter); a long lane without one throws.
   */
  hasFeeRecord: boolean
}

// ─── Snapshots (read-then-write concurrency) ──────────────────────────────────────────────────

/**
 * The state a write was built against. Every lane-affecting and read-then-write op returns one on
 * both paths and takes it back as `expectedSnapshot`.
 *
 * @remarks
 * - `expected`: the decoded values the write keeps, merges or replaces, by dotted path.
 * - `guardInputsHash`: hash of every input the post-state guards read for the affected lanes at
 *   `observedAt` (resolved records, policy and default records, providers' answers, remote facts).
 * - `calldataHash`: keccak256 of the exact transaction data (EVM) or serialized instructions (Solana).
 * - Hashing: keccak256 over the UTF-8 bytes of a canonical JSON encoding: the SDK's `jsonStringify`
 *   (bigints as bare JSON integers, other numbers with a `.0` suffix) with object keys sorted, no
 *   whitespace, `Uint8Array` as `0x` hex and addresses in canonical spelling.
 * - In memory every amount is a `bigint`; `serializeMultiTokenPoolSnapshot` writes the canonical JSON
 *   and `parseMultiTokenPoolSnapshot` reads it back with the same types, so a snapshot can be
 *   stored next to a Safe or Squads proposal.
 * - On `<op>`, the op re-reads right before sending and throws `CCTStateChangedError` if anything
 *   moved. A delayed proposal is protected only when its executor runs `check…Snapshot` (which
 *   re-runs the full guard on the exact calldata) or when the planner reports it in
 *   `stalePendingSteps`; the contracts cannot compare on chain (an on-chain compare-and-swap is
 *   asked of the contract team).
 */
export type MultiTokenPoolSnapshot = {
  /** Block (EVM) or slot (Solana) the state was read at. */
  observedAt: bigint
  /**
   * The SDK op that built it (e.g. `applyMultiTokenPoolInlineFeeConfigUpdates`). Bound into `hash`, so
   * an op refuses a snapshot another op built, not only one with other calldata.
   */
  operation: string
  /** Decoded values the write keeps, merges or replaces, by dotted path. */
  expected: Record<string, unknown>
  /** keccak256 of every input the write's guards read for the affected lanes. */
  guardInputsHash: string
  /** keccak256 of the exact calldata (EVM) or serialized instructions (Solana). */
  calldataHash: string
  /** keccak256 of the canonical JSON of the other fields. */
  hash: string
}

/** Optional input of every lane-affecting or read-then-write op. */
export type MultiTokenPoolExpectedSnapshot = {
  /** The snapshot a previous build returned; the op refuses when the chain moved since. */
  expectedSnapshot?: MultiTokenPoolSnapshot
}

/** Result of the snapshot checks. */
export type MultiTokenPoolSnapshotCheck = {
  /** `true` when nothing moved and no error finding remains. */
  ok: boolean
  /** What moved: `guardInputsHash` when any input the guard reads has moved (rebuild the proposal). */
  changed: CCTStateChange[]
  /** The guard re-run on the exact calldata against current state: error findings make `ok` false. */
  findings: MultiTokenPoolLaneFinding[]
}

/** The hash a snapshot carries: over every field but `hash` itself. */
function snapshotHash({ hash: _, ...fields }: MultiTokenPoolSnapshot): string {
  return canonicalHash(fields)
}

/**
 * Writes the canonical JSON of a snapshot, to store next to a Safe or Squads proposal.
 *
 * @remarks Pure. Uses the SDK's JSON convention: `bigint`s are bare JSON integers, so read the text
 * back with {@link parseMultiTokenPoolSnapshot} (or the SDK's `jsonParse`), never `JSON.parse`, which
 * loses precision above 2^53.
 * @param snapshot - A snapshot an op returned.
 * @returns Canonical JSON (sorted keys, no whitespace).
 * @example
 * ```ts
 * const json = serializeMultiTokenPoolSnapshot(unsigned.snapshot!)
 * const again = parseMultiTokenPoolSnapshot(json) // deep-equals unsigned.snapshot
 * ```
 */
export function serializeMultiTokenPoolSnapshot(snapshot: MultiTokenPoolSnapshot): string {
  return canonicalJson(snapshot)
}

/**
 * Parses {@link serializeMultiTokenPoolSnapshot} output and verifies its `hash`.
 *
 * @remarks Integers come back as `bigint`, non-integer numbers as `number`, exactly as they were
 * written, so a parsed snapshot can be passed back as `expectedSnapshot`.
 * @param json - Text written by {@link serializeMultiTokenPoolSnapshot}.
 * @returns The snapshot.
 * @throws {@link CCTParamsInvalidError} if the text is not a snapshot, or its `hash` does not match
 * its fields (it was edited or truncated)
 * @example
 * ```ts
 * const snapshot = parseMultiTokenPoolSnapshot(storedJson)
 * ```
 */
export function parseMultiTokenPoolSnapshot(json: string): MultiTokenPoolSnapshot {
  let parsed: unknown
  try {
    parsed = jsonParse(json)
  } catch (error) {
    throw new CCTParamsInvalidError(OPERATION, 'json', 'is not valid JSON', {
      cause: error instanceof Error ? error : undefined,
    })
  }
  return verifyMultiTokenPoolSnapshot(OPERATION, 'json', parsed)
}

/**
 * Checks that a value is a snapshot an op built, untouched: its shape, and its `hash` over the
 * other fields. The one check {@link parseMultiTokenPoolSnapshot} and every op that reads values back
 * out of a snapshot (a lift's `restore`) share.
 * @throws {@link CCTParamsInvalidError} at `param` if it is not a snapshot, or at `<param>.hash` if
 *   it was edited or truncated
 * @internal
 */
export function verifyMultiTokenPoolSnapshot(
  operation: string,
  param: string,
  value: unknown,
): MultiTokenPoolSnapshot {
  if (!isSnapshotShape(value))
    throw new CCTParamsInvalidError(
      operation,
      param,
      'is not a snapshot: needs bigint observedAt, object expected, and string operation, guardInputsHash, calldataHash and hash',
    )
  if (snapshotHash(value) !== value.hash)
    throw new CCTParamsInvalidError(
      operation,
      `${param}.hash`,
      'does not match the snapshot fields: the snapshot was edited or truncated',
    )
  return value
}

const OPERATION = 'parseMultiTokenPoolSnapshot'

function isSnapshotShape(value: unknown): value is MultiTokenPoolSnapshot {
  if (value === null || typeof value !== 'object') return false
  const v = value as Record<string, unknown>
  return (
    typeof v.observedAt === 'bigint' &&
    typeof v.operation === 'string' &&
    v.expected !== null &&
    typeof v.expected === 'object' &&
    !Array.isArray(v.expected) &&
    typeof v.guardInputsHash === 'string' &&
    typeof v.calldataHash === 'string' &&
    typeof v.hash === 'string'
  )
}

// ─── Planners (shared shapes) ─────────────────────────────────────────────────────────────────

/** Kinds of actor a planned step can need. */
export const MULTI_TOKEN_POOL_STEP_SIGNER_KINDS = [
  'deployer',
  'pcm-role',
  'contract-owner',
  'token-admin',
  'token-owner',
  'token-role-admin',
  'pool-group-owner',
  'pool-group-role',
  'pool-owner',
  'mint-authority',
  'list-admin',
  'anyone',
] as const
/** One actor kind. */
export type MultiTokenPoolStepSignerKind = (typeof MULTI_TOKEN_POOL_STEP_SIGNER_KINDS)[number]

/**
 * The MTTP role names, the same on both families (A26): the EVM `PoolConfigManager` role constants,
 * and the Solana pool-group role table (the group owner is `DEFAULT_ADMIN_ROLE`). A holder of a role
 * on one family holds the same-named role, with the same powers, on the other.
 */
export const MULTI_TOKEN_POOL_ROLES = [
  'DEFAULT_ADMIN_ROLE',
  'CONFIG_ROLE',
  'POLICY_ROLE',
  'TOKEN_MANAGER_ROLE',
  'CONNECTION_ROLE',
  'REMOTE_POOL_ROLE',
  'RATE_LIMIT_ROLE',
  'FEE_ROLE',
  'DEST_OVERHEAD_ROLE',
  'SECURITY_ROLE',
  'PAUSER_ROLE',
  'UNPAUSER_ROLE',
  'FEE_COLLECTOR_ROLE',
] as const
/** One MTTP role. */
export type MultiTokenPoolRole = (typeof MULTI_TOKEN_POOL_ROLES)[number]
/** A role other than `DEFAULT_ADMIN_ROLE`, which only the two-step admin (owner) transfer moves. */
export type MultiTokenPoolGrantableRole = Exclude<MultiTokenPoolRole, 'DEFAULT_ADMIN_ROLE'>

/** Who must sign a step, the same shape on both families. */
export type MultiTokenPoolStepSigner = {
  /** What kind of actor must sign. */
  kind: MultiTokenPoolStepSignerKind
  /** Contract, PCM, pool group or list the gate is on. */
  on?: string
  /**
   * Roles that pass the gate, by the {@link MULTI_TOKEN_POOL_ROLES} names on both families (A26);
   * `A+B` is one signer holding both roles. The same alternatives, typed, are in `roleSets`.
   */
  anyOf?: string[]
  /**
   * `anyOf`, typed: each entry is one alternative that passes the gate, and one signer must hold
   * every role in it (`A+B` is `['A', 'B']`). Set on every planned step whose signer has `anyOf`.
   */
  roleSets?: MultiTokenPoolRole[][]
  /** The token the gate is about, for per-token actors (token admin, role admin, pool owner). */
  tokenAddress?: string
  /** The resolved signer. */
  address?: string
}

/** Whether `value` is one of the {@link MULTI_TOKEN_POOL_ROLES}. */
export const isMultiTokenPoolRole = (value: unknown): value is MultiTokenPoolRole =>
  MULTI_TOKEN_POOL_ROLES.some((r) => r === value)

/**
 * The typed form of a signer's `anyOf`: each `A+B` entry split into its roles. An entry with a part
 * that is not a {@link MULTI_TOKEN_POOL_ROLES} name is left out (no planner emits one).
 */
export function multiTokenPoolRoleSets(anyOf: readonly string[]): MultiTokenPoolRole[][] {
  return anyOf.flatMap((entry) => {
    const parts = entry.split('+')
    return parts.every(isMultiTokenPoolRole) ? [parts] : []
  })
}

/** One actor entry: the first entry whose given fields all match a step's signer supplies its address. */
export type MultiTokenPoolActorMatcher = {
  /** Actor kind the entry matches. */
  kind: MultiTokenPoolStepSignerKind
  /** Matches only steps gated on this contract, PCM, pool group or list. */
  on?: string
  /** Matches when the step's `anyOf` contains this role (an `A+B` entry only as that exact string). */
  role?: string
  /**
   * Matches when one of the step's `roleSets` holds exactly these roles, in any order (the typed
   * form of `role: 'A+B'`).
   */
  roles?: MultiTokenPoolRole[]
  /** Matches only steps about this token. */
  tokenAddress?: string
  /** The signer to use for matching steps. */
  address: string
}

/**
 * Who holds what, in one of three forms: a record (one address per kind), a matcher list (several
 * addresses per kind, first match wins), or a resolver function (`undefined` = not known).
 *
 * @remarks Precedence: a matching actor entry wins; otherwise the executing wallet (`<flow>`) or
 * `sender` (`generateUnsigned<Flow>`) is the actor for every kind. A step whose actor is not the
 * wallet is never attempted on `<flow>` and comes back in `blockedBy.actor`; on the unsigned path it is
 * built with that actor as `sender`, so its role pre-flight runs for the right account.
 */
export type MultiTokenPoolActors =
  | Partial<Record<MultiTokenPoolStepSignerKind, string>>
  | MultiTokenPoolActorMatcher[]
  | ((signer: MultiTokenPoolStepSigner) => string | undefined)

/**
 * One planned step: one SDK op, its exact inputs and its effect; the fields of a CLI ADR artifact
 * operation (`id`, `source.operation`, `source.inputs`, `dependsOn`, `callerAccount = signer.address`).
 */
export type MultiTokenPoolPlanStep<Name extends string, Op extends string = string> = {
  /** Stable: `<network>/<target>/<op>[/<remote>][/<chunk>]`. */
  id: string
  /** Unique within the planner's step tuple. */
  name: Name
  /** The SDK op the step runs; typed by each family's op map. */
  operation: Op
  /** Ids of steps that must land first, possibly on another chain. */
  dependsOn: string[]
  /** One-line human description. */
  summary: string
  /** The op params as the op takes them (`bigint`s stay `bigint`; the CLI converts to text). */
  inputs: Record<string, unknown>
  /** keccak256 of the canonical JSON of `inputs` (same encoding as snapshots). Use it as `pendingStepHashes[id]`. */
  inputsHash: string
  /** Resource keys the step writes. Key scheme and the conflict rule: {@link MultiTokenPoolPlanOptions}. */
  writeSet: string[]
  /**
   * Resource keys the step's guards read, computed from the state after the step's own write,
   * including keys of records that do not exist yet. See {@link MultiTokenPoolPlanOptions}.
   */
  guardReads: string[]
  /** Values the step changes, as read before it. */
  changes?: {
    /** Dotted path of the value. */
    path: string
    /** Current value. */
    from: unknown
    /** Value after the step. */
    to: unknown
  }[]
  /** Cost estimate. */
  estimate?: {
    /** Transactions the step needs. */
    transactions: number
    /** Estimated gas (EVM). */
    gas?: bigint
    /** Rent the step pays (Solana). */
    rentLamports?: bigint
    /** Estimated compute units (Solana). */
    computeUnits?: number
  }
  /** Tokens or lanes left for this step name; a repeated step advances when it goes down. */
  progress: number
  /** Who must sign. */
  signer: MultiTokenPoolStepSigner
  /** Unix seconds before which the step cannot land (e.g. an admin-transfer delay). */
  notBefore?: bigint
}

/** Why steps cannot run now. */
export type MultiTokenPoolPlanBlock = {
  /** Why the steps cannot run now, and what unblocks them. */
  reason: string
  /** The actor the steps wait for, when it is not the caller. */
  actor?: MultiTokenPoolStepSigner
  /** Ids of the blocked steps. */
  steps?: string[]
  /** The remote chain the block is about, when it is one. */
  remoteChainSelector?: bigint
}

/** A proposed step whose state moved since it was built. */
export type MultiTokenPoolStalePendingStep = {
  /** Id of the proposed step. */
  id: string
  /** What moved; reject the proposal: executing it would overwrite or skip a guard on new state. */
  changed: MultiTokenPoolSnapshotCheck['changed']
  /** Error findings the guard re-run gives on the current state. */
  findings: MultiTokenPoolLaneFinding[]
}

/** A plan: remaining steps from chain state. */
export type MultiTokenPoolPlan<Name extends string, Op extends string = string> = {
  /**
   * The remaining steps, in plan order, from chain state (empty once the flow is done). The ready
   * ones are those the ready-step rule selects; the unsigned path builds them (at most
   * `maxReadySteps`).
   */
  steps: MultiTokenPoolPlanStep<Name, Op>[]
  /** Why the remaining steps cannot run now, if they cannot. */
  blockedBy?: MultiTokenPoolPlanBlock
  /** Steps matching `pendingStepHashes` that have not landed and whose snapshot still holds. */
  pendingSteps: string[]
  /** Steps matching `pendingStepHashes` whose snapshot no longer holds (re-checked on every call). */
  stalePendingSteps: MultiTokenPoolStalePendingStep[]
  /** How many more steps were ready but not returned because of `maxReadySteps`. */
  moreReady: number
  /** Hash of the snapshot and every step's `inputsHash`. */
  planHash: string
  /** Block (EVM) or slot (Solana) the plan was read at. */
  observedAt: bigint
}

/**
 * Options every planner takes on both families.
 *
 * @remarks **The ready-step rule** (its one definition). Two steps A and B conflict when
 * `A.writeSet ∩ B.writeSet`, `A.writeSet ∩ B.guardReads` or `A.guardReads ∩ B.writeSet` is non-empty.
 * A step is ready when every `dependsOn` step has landed, it is not pending, and it conflicts with no
 * other step returned as ready in the same call. Ready steps therefore commute: they may land in any
 * order, or in the same slot, with the same result, and each is built by its own op on current chain
 * state with every guard (nothing is encoded against projected state).
 *
 * `guardReads` are computed from the state **after** the step's own write and include keys of records
 * that do not exist yet: for each affected lane and record type, the inline key, the post-write
 * policy's chain-record key and its chain-0 default key. Key scheme (resource, not storage slot):
 * - EVM: `pcm:<pcm>:profile:<token>`, `pcm:<pcm>:assign:<type>:<token>`,
 *   `pcm:<pcm>:members:<type>:<policy>` (written by an assignment for both the old and the new
 *   policy; read by every policy-scoped write), `pcm:<pcm>:inline:<type>:<token>:<chain>`,
 *   `pcm:<pcm>:policy:<type>:<policy>:<chain>` (chain `0` = default), `pcm:<pcm>:subset:<policy>:<chain>`,
 *   `pcm:<pcm>:provider:<policy>`, `pcm:<pcm>:pause:<global|token:<t>|chain:<c>>`, `pcm:<pcm>:role:<role>`,
 *   `tar:<tar>:<token>`, `token:<token>:roles`, `token:<token>:admin`, `pool:<pool>:<router|pcm|owner>`,
 *   `store:<store>:callers`, `hooks:<hooks>:<callers|allowlist|engine|blocklist>`, `remote:<chain>:<token>`.
 * - Solana: `mint:<mint>:authority`, `pool-state:<mint>`, `tar:<router>:<mint>`,
 *   `lookup-table:<address>` (the derived address), `pool-group:<group>` (the `Group` account:
 *   chains, `next_policy_id`, roles, settings, CCV epoch), `pool-group-chain:<group>:<chain>` (record,
 *   lane mode, bitmap), `pool-group-policy:<group>:<id>`, `pool-group-policy-chain:<group>:<id>:<chain>`,
 *   `pool-group-registry:<group>` (member indices), `pool-group-member:<mint>`, `lane:<mint>:<chain>`,
 *   `list:<list>`, `remote:<chain>:<token>`.
 * Where a key cannot be made exact, steps get a strict `dependsOn` instead: the expanded per-token
 * `onboardToken` steps of one mint form a chain (`registerAdmin` before the mint-authority hand-off, as
 * observed live in the same slot). Table-creating steps of one call get distinct `SlotHashes` entries
 * from one per-call allocator, so no two derive the same table.
 *
 * `onStep` may throw to abort (the error carries `context.executedSteps`); planners also stop on
 * `signal` and on the chain's own abort.
 */
export type MultiTokenPoolPlanOptions = MultiTokenPoolRemoteCheckOptions & {
  /** Who holds which role; see `MultiTokenPoolActors`. */
  actors?: MultiTokenPoolActors
  /** Called after each landed step, before the next one is built; throwing aborts the run. */
  onStep?: (step: MultiTokenPoolExecutedStep) => void | Promise<void>
  /** Aborts the run between steps. */
  signal?: AbortSignal
  /** Parallel reads for lane checks and remote facts; defaults to 4. */
  concurrency?: number
  /** Proposed, not yet executed steps: `step.id` → `step.inputsHash`. */
  pendingStepHashes?: Record<string, string>
  /**
   * Most ready steps the unsigned path returns at once; defaults to 20. Ready steps commute, so a
   * whole wave fits one approval round (20 is one Squads batch); `moreReady` reports what the cap
   * held back. Pass 1 to review one step at a time.
   */
  maxReadySteps?: number
  /**
   * Ids of this run's steps that have landed. The signed `<flow>` tracks them itself; the unsigned
   * path takes them from the caller (from `onStep`, the execute result's steps, or the multisig's
   * executed proposals). Used only to decide which pauses this run may lift: a pause this run did not
   * land is never lifted. Per run: pass it with the same `runId`, and discard both once the run
   * completes.
   */
  landedStepIds?: string[]
  /**
   * The transaction that landed each of this run's steps, by step id (EVM: the transaction hash,
   * as `executedSteps[].hashes` or the multisig's execution gives it). A planner that builds on what
   * a landed step created (a stack deploy's address) reads it from the receipt and checks it as it
   * checks any anchor: its sender, type, code, wiring and owner. The ids count as landed. Per run:
   * pass it with the same `runId`. A hash the node does not know is refused.
   *
   * Warning: step ids belong to their run, and a stack's deploy ids to the run that planned them.
   * Keying another run's transactions under this run's step ids, or reusing another stack's `runId`,
   * deliberately adopts that stack's contracts, exactly as naming them in `deployed` does (each is
   * still checked against the request).
   */
  landedTxHashes?: Record<string, string>
  /**
   * The run this call belongs to: the `runId` a plan of this run returned (omitted: a new run). Every
   * pause step id carries it, so a `landedStepIds` list kept from another run never lifts a later
   * pause (an incident pause, say). Pass it on every call of one run, also across flows (enable,
   * then onboard).
   */
  runId?: string
}

/** A token's counterpart on one remote chain (the shared planners' `remoteTokens`). */
export type MultiTokenPoolRemoteToken = {
  /** CCIP selector of the remote chain. */
  remoteChainSelector: bigint
  /** The counterpart token, in the remote chain's own format (`0x…` for EVM, base58 for Solana). */
  remoteTokenAddress: string
  /** Decimals of the token on the remote chain, not on this chain. */
  remoteTokenDecimals: number
}

/** A local token's counterpart on the chain being enabled (`enableMultiTokenPoolChain.remoteTokens`). */
export type MultiTokenPoolChainRemoteToken = Omit<
  MultiTokenPoolRemoteToken,
  'remoteChainSelector'
> & {
  /** The local token; it must be admitted by `tokenAddresses`. */
  tokenAddress: string
}

/** A landed step, as `onStep` and the execute results report it. */
export type MultiTokenPoolExecutedStep = MultiTokenPoolPlanStep<string> & {
  /** Transaction hashes the step landed. */
  hashes: string[]
  /** EVM deploy steps. */
  contractAddress?: string
  /** Accounts the step created, by name (e.g. `poolGroupAddress`, `poolGroupId`, `lookupTableAddress`). */
  created?: Record<string, string>
  /** EVM deploy steps: the explorer verification input (`ExplorerVerificationInput`). */
  verification?: object
}

/** Default `maxTransferFeeBps` of the post-state guards (the token fee cap, both tiers). @internal */
export const DEFAULT_MAX_TRANSFER_FEE_BPS = 1_000
/**
 * Default `minDestGasOverhead` of the post-state guards (destination gas): an SDK safety minimum
 * with a margin over the measured release, not a threshold below which a release fails (A27).
 * @internal
 */
export const DEFAULT_MIN_DEST_GAS_OVERHEAD = 200_000
/** Gas a resolved hook adds to the default minimum destination gas. @internal */
export const HOOK_DEST_GAS_OVERHEAD = 100_000
/**
 * Gas a token's additional pool data provider adds to the default minimum destination gas (C5): the
 * receiving store validates the data in the release (`isAdditionalPoolDataValid`). Measured at about
 * 12,900 for the `FactoryTokenWithUIDPoolDataProvider` on Sepolia (a cold call and the factory
 * lookup), doubled for a margin. A backstop like the rest of the floor, not a measurement of a lane.
 * @internal
 */
export const PROVIDER_DEST_GAS_OVERHEAD = 30_000

/**
 * The SDK's minimum destination gas for a release (A27, C5): 200,000, plus 100,000 when a hook
 * resolves on the releasing side, plus 30,000 when the token has a pool data provider there; or the
 * caller's `minDestGasOverhead`. The one floor the guard and the planners share.
 * @internal
 */
export function minDestGasOverheadFor(
  release: { hook: boolean; provider: boolean },
  minDestGasOverhead?: number,
): number {
  return (
    minDestGasOverhead ??
    DEFAULT_MIN_DEST_GAS_OVERHEAD +
      (release.hook ? HOOK_DEST_GAS_OVERHEAD : 0) +
      (release.provider ? PROVIDER_DEST_GAS_OVERHEAD : 0)
  )
}
/** Long pool data without additional data: decimals, source token and two offsets/lengths. @internal */
export const LONG_POOL_DATA_BYTES = 192
/** Legacy pool data: the decimals word. @internal */
export const LEGACY_POOL_DATA_BYTES = 32

/** Bytes of long pool data with `extra` bytes of additional data (ABI-padded to 32). @internal */
export function longPoolDataBytes(extra: number): number {
  return LONG_POOL_DATA_BYTES + Math.ceil(extra / 32) * 32
}

/**
 * An EVM address as the 32-byte ABI word (`abi.encode(address)`), lower-case: the form an EVM chain
 * sends and a remote lane must store for it.
 * @internal
 */
export function abiWord(address: string): string {
  return encodeRemoteAddress(getAddress(address))
}

/**
 * Whether a rate-limit bucket is a stop: enabled with zero capacity and rate, so nothing passes.
 * @internal
 */
export function isStop(bucket: { isEnabled: boolean; capacity: bigint; rate: bigint }): boolean {
  return bucket.isEnabled && bucket.capacity === 0n && bucket.rate === 0n
}

/** One token lane: a local token (each family's spelling) and a remote chain. EVM's PCM `LaneKey`. */
export type MultiTokenPoolLaneKey = {
  /** Local token. */
  tokenAddress: string
  /** CCIP selector of the remote chain. */
  remoteChainSelector: bigint
}

/**
 * Flags a write may turn off on a lane's trusted pools, confirmed in `confirmDropped` (the type of
 * `MultiTokenPoolInlineRemotePoolDrop.flags` is derived from it).
 * @internal
 */
export const DROPPABLE_REMOTE_POOL_FLAGS = [
  'trustPolicyRemotePools',
  'allowLegacyPoolData',
] as const

/**
 * What a write drops from a lane's trusted remote pools, confirmed by repeating it in
 * `confirmDropped` (A21, A22). Both families' guards use it; `flags` applies to EVM inline records.
 */
export type MultiTokenPoolInlineRemotePoolDrop = {
  /** The lane. */
  lane: MultiTokenPoolLaneKey
  /** Remote pools the lane no longer trusts after the write. */
  remotePools?: string[]
  /**
   * Flags the write turns off: `allowLegacyPoolData` on any pool the lane keeps;
   * `trustPolicyRemotePools` (its dropped policy pools are listed in `remotePools` too).
   */
  flags?: (typeof DROPPABLE_REMOTE_POOL_FLAGS)[number][]
}

/** The fast-finality bucket of each direction. */
const FAST_FINALITY_BUCKETS = {
  outbound: 'fastFinalityOutbound',
  inbound: 'fastFinalityInbound',
} as const satisfies Record<TransferDirection, keyof MultiTokenPoolRateLimits>

/**
 * The bucket a transfer of one direction and finality consumes, as the store resolves it
 * (chainlink-ccip c950d9bc `SecurityPolicyStore._consumeRateLimit`): a fast-finality transfer uses
 * the fast-finality bucket when it is enabled, else the direction's default bucket. A disabled
 * default bucket is no limit.
 * @internal
 */
export function effectiveRateLimit(
  rateLimits: MultiTokenPoolRateLimits,
  direction: TransferDirection,
  fastFinality: boolean,
): RateLimitConfig {
  const fast = rateLimits[FAST_FINALITY_BUCKETS[direction]]
  return fastFinality && fast.enabled ? fast : rateLimits[direction]
}

/**
 * Whether a lane's rate limits hold every transfer of a direction (`'both'`: of each direction):
 * the bucket each finality consumes is a stop. The one rule the lane view (`stopped`), the guard's
 * waiver, `goingLive` and the lane stop ops share. A lane with no rate limits is not stopped.
 * @internal
 */
export function isLaneStopped(
  rateLimits: MultiTokenPoolRateLimits | null | undefined,
  direction: TransferDirection | 'both',
): boolean {
  if (!rateLimits) return false
  const directions: TransferDirection[] =
    direction === 'both' ? ['outbound', 'inbound'] : [direction]
  return directions.every((d) =>
    [false, true].every((fastFinality) => {
      const b = effectiveRateLimit(rateLimits, d, fastFinality)
      return isStop({ isEnabled: b.enabled, capacity: b.capacity ?? 0n, rate: b.rate ?? 0n })
    }),
  )
}
