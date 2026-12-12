/**
 * Public types of the Solana pool-group reads.
 *
 * @packageDocumentation
 */

import type { ChainGetter, LaneRecordType, TokenTransferFeeConfig } from '../../../chain.ts'
import type { FinalityAllowed, FinalityRequested } from '../../../extra-args.ts'
import type { UnsignedSolanaTx } from '../../../solana/types.ts'
import type {
  MultiTokenPoolDirection,
  MultiTokenPoolGrantableRole,
  MultiTokenPoolLaneFinding,
  MultiTokenPoolRole,
  MultiTokenPoolSnapshot,
  PoolDataFormat,
} from '../../multi-token-pool.ts'
import type { RateLimitConfig } from '../../rate-limit.ts'
import type { PoolGroupEvent } from './events.ts'
import type { PoolGroupFeeClaim } from './fee-claim.ts'
import type { PoolGroupSync } from './fence.ts'
import type { PoolGroupWriteFollowUp } from './follow-ups.ts'
import type { PoolGroupFollowUp } from './write-types.ts'
/**
 * Pool-group features a pool program may have, probed per instruction: `groups` (pool groups and
 * policies), `hooks` (allowlists, blocklists and policy engines), `drivenLanes` (group-driven lanes),
 * `drivenLanesV2Layout` (the current `close_group_lanes` layout), `roles` (the EVM-parity role
 * table: `grant_role`, `migrate_group`, the admin delay and the fee recipient) and `parity2h` (the
 * six EVM policy types, the decimals binding, the token pause and the parity cutover, with group 3's
 * membership and fee custody and group 4's pool-data providers and 48-chain caps: probed with
 * `bind_group_member`, so a group 1-2 build reads as not 2h). The SDK writes only to a program with
 * `parity2h`, except the pause ops. `parity2i` (increment 2i groups P-L, P-H, P-T and P-G: role
 * grants, pool entries, send budgets, providers, the rate-limit stamp crank and exits; probed with
 * `set_group_providers`) selects the 2i encodings: an SDK write sends a 2i-only encoding only to a
 * program with it (see `poolGroupProgramStage`). `parity2iB1` (2i group b1: lane modes on named
 * policies, member assignment and the lane resync; probed with `assign_member_policies`) selects
 * b1's encodings and account orders (review 33-B m-6: a program before b1 misreads them).
 * `parity2iB2` (2i group b2: fenced groups, the `GroupSync` and paged group-wide writes; probed with
 * `group_fence`) selects b2's account conventions on fenced groups. `parity2iB3a` (2i b3a: the
 * mint-level CCV copy; probed with `sync_member_ccvs`) selects the member CCV sync. `parity2iD`
 * (2i-d: incremental member remote tokens and in-place member access; probed with
 * `update_member_remote_tokens`) selects the update chunks of a member list too large for one write.
 * `parity2iG` (2i-g: the fee claim of a former group, NM1; probed with `group_exit(SweepFeeClaim)`
 * against a system-owned account, which a 2i-g program answers `FeeClaimRecordMissing` 6221 and an
 * older one `InstructionDidNotDeserialize` 102, or 101 before 2i) selects the 2i-g join layout (5
 * accounts per member) and the fee-claim exits.
 */
export const POOL_GROUP_FEATURES = [
  'groups',
  'hooks',
  'drivenLanes',
  'drivenLanesV2Layout',
  'roles',
  'parity2h',
  'parity2i',
  'parity2iB1',
  'parity2iB2',
  'parity2iB3a',
  'parity2iD',
  'parity2iG',
] as const
/** One pool-group feature. */
export type PoolGroupFeature = (typeof POOL_GROUP_FEATURES)[number]

/**
 * The stages of a pool-groups program, oldest first: `2g`, `2h` (`parity2h`), `2i` (`parity2i`: P-L,
 * P-H, P-T, P-G), `2i-b1` (`parity2iB1`: b1 on 2i), `2i-b2` (`parity2iB2`: b2 on b1, fenced groups)
 * `2i-b3a` (`parity2iB3a`: b3a on b2, the mint-level CCV copy) and `2i-d` (`parity2iD`: 2i-d on b3a
 * and 2i-c, `update_member_remote_tokens`) and `2i-g` (`parity2iG`: the fee claim of a former group
 * on 2i-f; 2i-e and 2i-f add no probe of their own). The SDK picks its encodings by the stage the
 * program answers; a later 2i group adds its stage at the end.
 */
export const POOL_GROUP_PROGRAM_STAGES = [
  '2g',
  '2h',
  '2i',
  '2i-b1',
  '2i-b2',
  '2i-b3a',
  '2i-d',
  '2i-g',
] as const
/** One pool-groups program stage. */
export type PoolGroupProgramStage = (typeof POOL_GROUP_PROGRAM_STAGES)[number]

/** The four policy classes. CONNECTION covers the EVM connection and remote pool types; FEE covers fee and overhead. */
export const POOL_GROUP_POLICY_CLASSES = ['connection', 'fee', 'rateLimit', 'security'] as const
/** One policy class. */
export type PoolGroupPolicyClass = (typeof POOL_GROUP_POLICY_CLASSES)[number]

/** The pool program of a pool-group read. */
export type PoolGroupProgramRef = {
  /**
   * The pool program. Defaults to the canonical burn-mint program, which has no pool groups: pass
   * the burn-mint program built with pool-group support (check it with `getPoolGroupFeatures`).
   */
  poolProgramAddress?: string
}

/**
 * The pool group a read targets: its PDA, or the `poolGroupId` it was created with.
 * `expectedOwner` makes the read refuse a group someone else owns.
 */
export type PoolGroupRef = PoolGroupProgramRef &
  (
    | {
        /** The `Group` PDA. */
        poolGroupAddress: string
        /** Not with `poolGroupAddress`. */
        poolGroupId?: never
      }
    | {
        /** The id the group was created with (its PDA seed). */
        poolGroupId: string
        /** Not with `poolGroupId`. */
        poolGroupAddress?: never
      }
  ) & {
    /** Refuse a group whose owner is someone else. */
    expectedOwner?: string
  }

/** One lane: a mint and a remote chain. */
export type PoolGroupLaneKey = {
  /** The local mint. */
  tokenAddress: string
  /** The remote chain selector. */
  remoteChainSelector: bigint
}

/** One remote pool of a CONNECTION section. */
export type PoolGroupRemotePool = {
  /** The remote pool, in the remote chain's spelling. */
  address: string
  /** Accept legacy (empty or 32-byte) pool data from it. */
  allowLegacyPoolData: boolean
}
/** CONNECTION section. `'long'` needs an enabled FEE `destBytesOverhead >= 192` (224 with a UID). */
export type PoolGroupConnectionSection = {
  /** Remote pools every lane on the record trusts, on top of its own. */
  remotePools: PoolGroupRemotePool[]
  /** The pool data the lanes send. */
  poolDataFormat: PoolDataFormat
  /** Allowed finality for outbound transfers. */
  allowedFinality: FinalityAllowed
}
/** FEE section: the core `TokenTransferFeeConfig`. */
export type PoolGroupFeeSection = {
  /** The fee config. */
  tokenTransferFeeConfig: TokenTransferFeeConfig
}
/** RATE_LIMIT section: four buckets of the shared `RateLimitConfig`. Edits do not refill the buckets: a lowered capacity caps the stored tokens, a raised one leaves them as they are. */
export type PoolGroupRateLimitSection = {
  /** Outbound. */
  outbound: RateLimitConfig
  /** Inbound. */
  inbound: RateLimitConfig
  /** Outbound, faster than finality. */
  fastFinalityOutbound: RateLimitConfig
  /** Inbound, faster than finality. */
  fastFinalityInbound: RateLimitConfig
}
/** A decoded CCV set; `INCLUDE_DEFAULT_CCVS` reads as `'default'`. */
export type PoolGroupCCVSet = {
  /** Outbound CCVs. */
  outbound: string[]
  /** Inbound CCVs. */
  inbound: string[]
  /** The set's epoch. */
  epoch: bigint
}
/** A policy engine binding. */
export type PoolGroupPolicyEngine = {
  /** The engine program. */
  program: string
  /** Its static accounts. */
  staticAccounts: string[]
  /** Indices of the static accounts passed writable. */
  writableStatics: number[]
  /** Called on send. */
  onSend: boolean
  /** Called on receive. */
  onReceive: boolean
  /**
   * The engine provides the additional pool data on send (2h group 4, G12: `writable_statics` bit 7,
   * `ENGINE_PROVIDES_POOL_DATA`, EVM `IAdditionalPoolDataProvider`): its `check_transfer` return data
   * becomes the long format's additional data (at most 512 bytes). Needs `onSend` and `onReceive`
   * (`ProviderNeedsBothDirections`). Reads always set it; on a write, omitted means `false`, so a read
   * engine written back keeps it.
   */
  providesPoolData?: boolean
  /**
   * 2i a13 (`writable_statics` bit 6, `ENGINE_SCOPED_AUTHORITY`): the engine is called with the
   * scoped hook authority of (engine, policy scope, chain), so it tells the sections it serves apart
   * by the signer. Reads set it only when on. On a write to a 2i program every new attachment is
   * scoped whatever this says (`ScopedEngineRequired`); `true` also flips an engine attached before
   * 2i (an edit of the same unscoped instance otherwise stays unscoped). Flip every section of one
   * engine instance in one transaction: a latching engine refuses the 2h signer after the first flip.
   *
   * The call's arguments (`CheckTransferParams`, `btp/hooks.rs` at `7915cf6`): a scoped call appends
   * `policy` (`Some(scope)`, 33 bytes) and, from 2i-c (UD-1), `amount_post_fee` (`Some(u64)`, 9
   * bytes: on send the amount burned after the pool's BPS fee, EVM `amountPostFee`; on receive equal
   * to `amount`). `amount` stays the pre-fee amount. An unscoped call keeps the 2h bytes (neither
   * field). Engines must ignore instruction bytes after the fields they know: the scoped tail may grow.
   */
  scopedAuthority?: boolean
}
/** A decoded hook config. */
export type PoolGroupHookConfig = {
  /** Sender allowlist, if any. */
  allowlist: string | null
  /** Blocklist, if any. */
  blocklist: string | null
  /** Policy engine, if any. */
  policyEngine: PoolGroupPolicyEngine | null
}
/** A decoded SECURITY section. */
export type PoolGroupSecuritySection = {
  /** The set in force. */
  current: PoolGroupCCVSet
  /** A scheduled set and when it activates. */
  pending:
    | (PoolGroupCCVSet & {
        /** Unix time from which the set replaces the current one. */
        activatesAt: bigint
      })
    | null
  /** Lists may omit the default CCVs. */
  allowDroppingDefaultCCVs: boolean
  /** Hooks, if any. */
  hook: PoolGroupHookConfig | null
}
/** All four sections. */
export type PoolGroupSections = {
  /** CONNECTION. */
  connection: PoolGroupConnectionSection
  /** FEE. */
  fee: PoolGroupFeeSection
  /** RATE_LIMIT. */
  rateLimit: PoolGroupRateLimitSection
  /** SECURITY. */
  security: PoolGroupSecuritySection
}

/**
 * The 12 pool-group roles, the shared `MULTI_TOKEN_POOL_ROLES` names (a holder of a role on one
 * family holds the same-named role, with the same powers, on the other), in the program's
 * `GroupRole` index order. The group owner is `DEFAULT_ADMIN_ROLE` ({@link POOL_GROUP_OWNER_ROLE}):
 * it grants and revokes every role and pauses, but makes no configuration write unless it grants
 * itself one.
 */
export const POOL_GROUP_ROLES = [
  'CONFIG_ROLE',
  'POLICY_ROLE',
  'CONNECTION_ROLE',
  'REMOTE_POOL_ROLE',
  'RATE_LIMIT_ROLE',
  'FEE_ROLE',
  'DEST_OVERHEAD_ROLE',
  'SECURITY_ROLE',
  'TOKEN_MANAGER_ROLE',
  'PAUSER_ROLE',
  'UNPAUSER_ROLE',
  'FEE_COLLECTOR_ROLE',
] as const satisfies readonly MultiTokenPoolGrantableRole[]
/** One pool-group role: the shared `MultiTokenPoolGrantableRole`. */
export type PoolGroupRole = MultiTokenPoolGrantableRole
/** The group owner's role name in signer hints and `blockedBy.actor`, as on EVM. */
export const POOL_GROUP_OWNER_ROLE = 'DEFAULT_ADMIN_ROLE' satisfies MultiTokenPoolRole

/** Every role's holders (at most 4 each, `MAX_ROLE_HOLDERS`); empty on a group not migrated. */
export type PoolGroupRoles = Record<PoolGroupRole, string[]>

/**
 * The seven single keys of a version-1 group (created before the role table), which `migratePoolGroup` maps onto the role table
 * (`GroupRoleTable::migrated`) and clears; `null` = unset.
 */
export type PoolGroupLegacyRoles = {
  /** Mapped to `POLICY_ROLE`, `TOKEN_MANAGER_ROLE` and `PAUSER_ROLE`. */
  policyAdmin: string | null
  /** Mapped to `CONNECTION_ROLE`, `REMOTE_POOL_ROLE` and `PAUSER_ROLE`. */
  connectionAdmin: string | null
  /** Mapped to `FEE_ROLE` and `DEST_OVERHEAD_ROLE`. */
  feeAdmin: string | null
  /** Mapped to `RATE_LIMIT_ROLE`. */
  rateLimitAdmin: string | null
  /** Mapped to `SECURITY_ROLE`. */
  securityAdmin: string | null
  /** Mapped to `PAUSER_ROLE`. */
  pauser: string | null
  /** Mapped to `UNPAUSER_ROLE`. */
  unpauser: string | null
}

/**
 * The owner's `DEFAULT_ADMIN_ROLE` rules (OpenZeppelin `AccessControlDefaultAdminRules`, as the EVM
 * PCM) and the fee recipient, at the cluster time. A schedule passes once the cluster time is
 * strictly after it (`_hasSchedulePassed`).
 */
export type PoolGroupAdminRules = {
  /** The admin delay in force (`defaultAdminDelay`), in seconds. */
  delay: bigint
  /** A delay change not applied yet (`pendingDefaultAdminDelay`). */
  pendingDelay: {
    /** The new delay, in seconds. */
    delay: bigint
    /** Unix time it applies after. */
    appliesAt: bigint
  } | null
  /**
   * The pending transfer (`proposedOwner` set) or renounce (`proposedOwner` null): unix time it can
   * complete after; `null` when none is scheduled.
   */
  transferSchedule: bigint | null
  /** Receives a leaving member's in-token fee vault balance; set only by `FEE_COLLECTOR_ROLE`. */
  feeRecipient: string | null
}

/** A group's 2h parity state (`GroupParity2h`): the RATE_LIMIT decimals binding and the cutover. */
export type PoolGroupParityState = {
  /** The decimals the group's RATE_LIMIT records count in; `null` while unbound. */
  rateLimitDecimals: number | null
  /** The one-way parity cutover is set (every lane then follows the 2h rules). */
  parityCutover: boolean
  /** The open binding session, if any. */
  bindingSession: {
    /** Its id (the session counter when it began). */
    id: number
    /** The named policy it binds; `null` for the group default. */
    targetPolicyId: number | null
    /** The decimals it binds. */
    decimals: number
    /** Lanes with other decimals are stranded (they fail every transfer once it finishes). */
    force: boolean
  } | null
  /** Sessions begun so far. */
  bindingSessionCounter: number
}

/** Result of `getPoolGroup` (IDL account decode, a superset of `observe_group`). */
export type GetPoolGroupResult = {
  /** The `Group` PDA. */
  poolGroupAddress: string
  /** Its id. */
  poolGroupId: string
  /** Its program. */
  poolProgramAddress: string
  /** Owner. */
  owner: string
  /** Proposed owner, if a transfer is pending. */
  proposedOwner: string | null
  /**
   * The account layout: 1 (before the role table; holds no role until `migratePoolGroup`), 2 (the
   * role table, 2g) or 3 (2h: the parity state; `migratePoolGroup` moves 1 and 2 here).
   */
  version: number
  /** The 2h parity state (unset below version 3). */
  parity: PoolGroupParityState
  /** Role holders (empty on version 1). */
  roles: PoolGroupRoles
  /** The single keys `migratePoolGroup` maps (version 1 only; `null` once migrated). */
  legacyRoles: PoolGroupLegacyRoles | null
  /** Admin delay, pending transfer and fee recipient (all unset on version 1). */
  admin: PoolGroupAdminRules
  /** Cap on every BPS fee of the group's records. */
  maxBpsFee: number
  /** Joining needs only the lane owner. */
  openMembership: boolean
  /** Group-wide pause. */
  paused: boolean
  /** Least delay before a scheduled CCV set activates. */
  minCCVActivationDelay: bigint
  /** A pending change of that delay. */
  pendingMinCCVActivationDelay: {
    /** The new delay, in seconds. */
    delay: bigint
    /** Unix time from which it applies. */
    appliesAt: bigint
  } | null
  /** The default record (EVM's selector-0 record). */
  defaultPolicy: PoolGroupSections
  /** Last CCV epoch handed out. */
  ccvEpochCounter: bigint
  /** Next named policy id. */
  nextPolicyId: number
  /** Bumped by an ownership acceptance under the program before the role table (named SECURITY records then need `resetPoolGroupPolicySecurity`); an acceptance now leaves it. */
  securityGeneration: number
  /** Lookup table of hook accounts, if set. */
  hookLookupTable: string | null
  /** Chains with a chain record. */
  remoteChainSelectors: bigint[]
  /** The number of chains (`remoteChainSelectors.length`); at most 48. */
  chainCount: number
  /**
   * The chains the account holds without growing: 24 for a group created with 24-chain room (every
   * version-1 or -2 group, and a version-3 group until its 25th chain), 48 once grown before b2,
   * and from 2i b2 64, 128, 192 or 256 (64-chain steps). The chain that passes it grows the
   * account, its signer paying the rent.
   */
  chainCapacity: number
  /**
   * 2i b2: the group is fenced (`group_fence{Enable}` ran, one way): its pause, cutover and BPS cap
   * live in its `GroupSync`, group-wide writes are paged, and it may hold up to 256 chains.
   */
  fenced: boolean
  /** The group's registry (members, bound members, listed fee tokens); `null` before the first join or fee list. */
  registry: PoolGroupRegistry | null
  /** The program's pool-group features. */
  features: PoolGroupFeature[]
}

/** How a chain record admits pool group members to driven lanes. */
export type PoolGroupLaneMode = 'off' | 'all-members' | 'subset'

/** Result of `getPoolGroupChain`, including the subset bitmap and carved fields. */
export type GetPoolGroupChainResult = {
  /** The group. */
  poolGroupAddress: string
  /** The chain record. */
  address: string
  /** Its chain. */
  remoteChainSelector: bigint
  /** Classes that follow the group default. */
  inheritsDefault: PoolGroupPolicyClass[]
  /** Mirror of the group pause. */
  groupPaused: boolean
  /** Chain pause, outbound. */
  pausedOutbound: boolean
  /** Chain pause, inbound. */
  pausedInbound: boolean
  /** Lanes linked to the group on this chain. */
  memberLaneCount: number
  /** The record's sections. */
  policy: PoolGroupSections
  /** What the member lanes need from the record's pool-data settings. */
  poolDataDemand: {
    /** Members with FEE from the record, an inline long CONNECTION and no UID. */
    feeInlineLong: number
    /** Members with FEE from the record and a UID. */
    feeUid: number
    /** Members with CONNECTION from the record and a UID. */
    connectionUid: number
  }
  /** Driven-lane mode. */
  laneMode: PoolGroupLaneMode
  /** Driven lanes paused in both directions. */
  drivenLanesPaused: boolean
  /** Live subset members (index joined with current `GroupMember`s of this pool group). */
  subsetTokens: string[]
  /** Raw set bits; includes stale bits of departed members (indices are never reused). */
  subsetMemberIndices: number[]
  /** Set bits with no current member. */
  staleSubsetMemberIndices: number[]
  /** Mirror of the group's security generation. */
  securityGeneration: number
  /** The account version: 1 (2a-2g: its six-type views are derived from four classes) or 2 (2h). */
  recordVersion: number
  /** Per type, whether the record follows its default (a version-1 mask derived: `derive_v1_inherits`). */
  inherits: Record<LaneRecordType, boolean>
  /** The RATE_LIMIT decimals the record is bound to (2h G2); `null` while unbound (always on version 1). */
  rateLimitDecimals: number | null
  /** The decimals binding counters (2h `set_rate_limit_decimals`). */
  binding: {
    /** The session that last counted this record. */
    session: number
    /** Lanes proved in it. */
    proved: number
    /** Lanes it found with other decimals (stranded). */
    stranded: number
  }
  /** A pool of the record's CONNECTION accepts legacy pool data (2h refuses new ones; `clearPoolGroupRecordLegacyPools` after the cutover). */
  hasLegacyFlaggedPools: boolean
  /** Mirror of the group's parity cutover. */
  parityCutover: boolean
}

/** Result of `getPoolGroupPolicyChainRecord`. */
export type GetPoolGroupPolicyChainRecordResult = {
  /** The record. */
  address: string
  /** Its policy. */
  policyAddress: string
  /** The policy id. */
  policyId: number
  /** Its chain. */
  remoteChainSelector: bigint
  /** Classes the policy carries. */
  classes: PoolGroupPolicyClass[]
  /** Classes that follow the policy default. */
  inheritsDefault: PoolGroupPolicyClass[]
  /** Lanes referencing the record. */
  laneRefCount: number
  /** Its sections. */
  sections: PoolGroupSections
  /** Its security generation. */
  securityGeneration: number
  /** The types the policy carries (a version-1 class mask expanded: `expand_v1_classes`). */
  recordTypes: LaneRecordType[]
  /** The account version: 1 (2a-2g: its six-type views are derived from four classes) or 2 (2h). */
  recordVersion: number
  /** Per type, whether the record follows its default (a version-1 mask derived: `derive_v1_inherits`). */
  inherits: Record<LaneRecordType, boolean>
  /** The RATE_LIMIT decimals the record is bound to (2h G2); `null` while unbound (always on version 1). */
  rateLimitDecimals: number | null
  /** The decimals binding counters (2h `set_rate_limit_decimals`). */
  binding: {
    /** The session that last counted this record. */
    session: number
    /** Lanes proved in it. */
    proved: number
    /** Lanes it found with other decimals (stranded). */
    stranded: number
  }
  /** A pool of the record's CONNECTION accepts legacy pool data (2h refuses new ones; `clearPoolGroupRecordLegacyPools` after the cutover). */
  hasLegacyFlaggedPools: boolean
}

/** Result of `getPoolGroupPolicy`. */
export type GetPoolGroupPolicyResult = {
  /** The policy. */
  address: string
  /** Its id. */
  policyId: number
  /** Classes it carries. */
  classes: PoolGroupPolicyClass[]
  /** The account version: 1 (2a-2g) or 2 (2h). */
  recordVersion: number
  /** The types it carries (a version-1 class mask expanded: `expand_v1_classes`). */
  recordTypes: LaneRecordType[]
  /** The RATE_LIMIT decimals it is bound to; `null` while unbound. */
  rateLimitDecimals: number | null
  /** Its default sections. */
  defaultPolicy: PoolGroupSections
  /** Its security generation. */
  securityGeneration: number
  /** Chains with a chain record. */
  remoteChainSelectors: bigint[]
  /** The chain records, with `withChainRecords`. */
  chainRecords?: GetPoolGroupPolicyChainRecordResult[]
}

/** One remote token entry of a pool group member. */
export type PoolGroupMemberRemoteToken = {
  /** Chains of one family. */
  remoteChainSelectors: bigint[]
  /** Remote token, in the first chain's spelling (an EVM token stored padded reads as 20 bytes). */
  token: string
  /** Its decimals. */
  decimals: number
}

/** A decoded `GroupMember` (hand decoder; length checked as `8 + consumed`, `lane_payers` included). */
export type PoolGroupMember = {
  /** The member account. */
  address: string
  /** Its group. */
  poolGroupAddress: string
  /** The mint. */
  tokenAddress: string
  /** Its bit in subset bitmaps. */
  memberIndex: number
  /** Group-driven lanes it has. */
  laneCount: number
  /** Receives the rent on close. */
  rentReceiver: string
  /** The remote tokens its driven lanes use. */
  remoteTokens: PoolGroupMemberRemoteToken[]
  /** Who paid for each driven lane. */
  lanePayers: {
    /** The lane's chain. */
    remoteChainSelector: bigint
    /** Who paid for it (refunded on close). */
    payer: string
  }[]
  /** Encoded size of the remote-token list in instruction data. */
  remoteTokensEncodedBytes: number
}

/** A decoded `GroupRegistry`. */
export type PoolGroupRegistry = {
  /** The registry. */
  address: string
  /** Its group. */
  poolGroupAddress: string
  /**
   * The account layout: 1 (82 bytes, every registry a join creates), 2 (211 bytes: the group
   * listed fee tokens with `set_group_fee_tokens`) or 3 (467 bytes, 2i a14: more than 4 fee tokens).
   */
  version: 1 | 2 | 3
  /** The next member index. */
  nextMemberIndex: number
  /** Current members. */
  memberCount: number
  /**
   * Members whose mint is bound to the group (a 2h join, or `bind_group_member`). The parity
   * cutover needs it at least `memberCount` (`MembersNotBound`, compared with `>=`: a leave
   * decrements it saturating, so a drift never blocks).
   */
  boundMemberCount: number
  /**
   * The fee tokens the group lists besides each member's own mint, in list order (at most 4 on 2h, 12 on 2i): a
   * member's removal sweeps its fee vault of each to the group's fee recipient. Empty on version 1.
   */
  feeTokens: string[]
}

/**
 * A mint's group slot: the 64-byte tail of its pool `State` (2h `StateGroupTail`), which holds its
 * token pause in one group and its bound membership of that group. One slot per mint, program-wide.
 */
export type PoolGroupTokenSlot = {
  /** The group that holds the slot. */
  group: string
  /** The mint is a bound member of `group`: its lanes in other groups, and its standalone lanes, are stopped. */
  member: boolean
  /**
   * The mint left `group` under 2h: its lanes still linked there are stopped, and the slot keeps the
   * mint out of every other group of this program until `group` cuts over.
   */
  left: boolean
  /** Its member index in `group` while `member` (0 otherwise). */
  memberIndex: number
  /** Its hand-linked lanes in `group` counted for the membership (`memberCounted` lanes). */
  linkedLaneCount: number
  /** The token pause `group` holds on the mint (lanes linked to another group ignore it). */
  tokenPause: {
    /** Outbound paused. */
    outbound: boolean
    /** Inbound paused. */
    inbound: boolean
  }
}

/**
 * The layout of a mint's pool `State`: the standard length (no slot), the standard length plus the
 * 64-byte slot, or a length no layout explains (`invalid`: every slot writer refuses it with
 * `InvalidStateLayout`, and transfers read it as no slot; a 48-byte group 1-2 tail is `invalid`).
 * The internal decoder's names for the same three cases are `none`, `group64` and `invalid`.
 */
export type PoolGroupStateLayout = 'standard' | 'tail64' | 'invalid'

/** A member's bound membership, from its mint's slot. */
export type PoolGroupMemberMembership = {
  /** The mint's slot binds it to this group (a 2h join, or `bindPoolGroupMembers`). */
  bound: boolean
  /** Its member index as the slot records it while bound; `null` when not bound. */
  memberIndex: number | null
  /** Its counted hand-linked lanes in this group (0 when not bound). */
  linkedLaneCount: number
  /** The layout of the mint's pool `State`. */
  stateLayout: PoolGroupStateLayout
  /** The slot the `State` carries (another group's, when the mint is held there); `null` for none. */
  slot: PoolGroupTokenSlot | null
}

/** Params of `getPoolGroupTokenMembership`. */
export type GetPoolGroupTokenMembershipParams = PoolGroupProgramRef & {
  /** The mint. */
  tokenAddress: string
}

/** Result of `getPoolGroupTokenMembership`: which group a mint can use in this pool program. */
export type GetPoolGroupTokenMembershipResult = {
  /** The mint. */
  tokenAddress: string
  /** The pool program read. */
  poolProgramAddress: string
  /** The layout of the mint's pool `State`. */
  stateLayout: PoolGroupStateLayout
  /** The mint's group slot; `null` without one (no group holds it). */
  membership: PoolGroupTokenSlot | null
  /**
   * The group the mint left whose parity cutover releases the slot; `null` when the slot is free or
   * that group cut over already. Until then the mint cannot join, or be bound in, another group of
   * this program.
   */
  heldUntilCutoverOf: string | null
}

/** Params of `getPoolGroupTransactionEvents`. */
export type GetPoolGroupTransactionEventsParams = PoolGroupProgramRef & {
  /** The landed transaction's signature (e.g. a Squads vault execution). */
  signature: string
}

/** Result of `getPoolGroupTransactionEvents`. */
export type GetPoolGroupTransactionEventsResult = {
  /** The signature read. */
  signature: string
  /** The program's events in log order (self-CPI and log events), decoded with the vendored IDL. */
  events: PoolGroupEvent[]
  /**
   * Warnings: the accounting anomalies among the events (`LaneReleaseSaturated`,
   * `MemberLaneCountSaturated`), or the transaction could not be read (`EVENTS_UNREAD`).
   */
  findings: MultiTokenPoolLaneFinding[]
}

/** Lane kind from the `ChainConfig` marker and the `ChainConfigV2` tail. */
export type PoolGroupLaneKind = 'standard' | 'linked' | 'driven'

/** Where a lane takes one class from. */
export type PoolGroupClassSource =
  | {
      /** The lane's own fields. */
      kind: 'inline'
    }
  | {
      /** The group's chain record. */
      kind: 'default'
    }
  | {
      /** A named policy's chain record. */
      kind: 'policy'
      /** The tail's policy slot (4 and 5: a revision-2 lane, 2i a15). */
      slot: 0 | 1 | 2 | 3 | 4 | 5
      /** The `Policy`. */
      policyAddress: string
      /** Its id. */
      policyId: number
    }

/** Result of `getPoolGroupLane`. */
export type GetPoolGroupLaneResult = PoolGroupLaneKey & {
  /** Lane kind. */
  kind: PoolGroupLaneKind
  /** The group, or `null` when not linked. */
  poolGroupAddress: string | null
  /** Per class; `null` on a standard lane. */
  classSource: Record<PoolGroupPolicyClass, PoolGroupClassSource> | null
  /** Effective outbound pause (group, token pause in this group, chain record, lane, driven lanes). */
  pausedOutbound: boolean
  /** Effective inbound pause. */
  pausedInbound: boolean
  /** The effective format the lane sends. */
  poolDataFormat: PoolDataFormat
  /** Factory UID, or `null`. */
  uid: string | null
  /** Driven lanes: the member index. */
  memberIndex?: number
  /** Driven lanes: whether the chain record admits the pool group member now (`observe_lane_group` does not check). */
  admitted?: boolean
  /**
   * The CCV copy transfers read; `failsClosedAt` is the pending set's activation when the copy has
   * not synced it. 2i b3a: on a lane flagged `CCV_FROM_MINT` it is the mint's `State` section
   * (`source: 'mint-copy'`; the lane's own `ChainConfigV2.ccv_config` is stale by design there).
   */
  ccvCopy: {
    /** The copy's epoch. */
    epoch: bigint
    /** Whether transfers enforce the same set now. */
    synced: boolean
    /** When a pending set the copy has not taken activates. */
    failsClosedAt?: bigint
    /** The lane's own copy, or the mint's (b3a). */
    source: 'lane-copy' | 'mint-copy'
    /**
     * b3a: the mint copy cannot serve the lane (`get_required_ccvs` reverts with this program
     * error, transfers fail closed): run `syncPoolGroupMemberCCVs`.
     */
    failure?: {
      /** The program error (`MintCcvCopyMissing`, `MintCcvCopyWrongSource`, …). */
      code: string
      /** Why, and the fix. */
      reason: string
    }
  } | null
  /** 2i b3a: the lane reads its CCVs from the mint's `State` section (`LANE_FLAG_CCV_FROM_MINT`). */
  ccvFromMint?: boolean
  /** The remote token, in the remote chain's spelling. */
  remoteToken: string
  /** Its decimals. */
  remoteTokenDecimals: number
  /** The lane's own remote pools. */
  ownRemotePools: string[]
  /**
   * The tail revision: 0 for a lane written before 2h (the 2g rules), 1 once `migrate_lanes` or a
   * 2h link wrote it; `null` on a standard lane.
   */
  extRevision: number | null
  /** Per type, where the lane takes it from (revision 0 derived); `null` on a standard lane. */
  typeSource: Record<LaneRecordType, PoolGroupClassSource> | null
  /**
   * Revision 1 with RemotePool inline: the record whose pools the lane also trusts (the group
   * default or a named policy, never `inline`); `null` for none.
   */
  trustedPoolsSource: PoolGroupClassSource | null
  /** The lane's own remote pools with their 2h flags. */
  ownPools: {
    /** The pool, in the remote chain's spelling. */
    address: string
    /**
     * Whether the lane accepts legacy pool data from the pool (EVM `allowLegacyPoolDataOnReceive`):
     * on revision 1, the stored `own_pool_legacy` bit (as an inline `remotePools` write takes it);
     * before, what the lane's rule gives (`Linked2g` / `Unlinked2g`: unless the lane sends long
     * or has a UID).
     */
    allowLegacyPoolDataOnReceive: boolean
    /** `migrate_lanes` copied it from the CONNECTION record (an unlink drops it). */
    copiedByMigration: boolean
  }[]
  /** Revision 1: the hooks of the lane's inline SECURITY; `null` for none. */
  inlineHook: PoolGroupHookConfig | null
  /**
   * The mint's group slot (its pool `State` tail), whatever group holds it; `null` for none. The
   * seven membership rules read it (a bound member's lanes outside its group stop). Note: on a lane
   * or token read, `membership` is the raw slot ({@link PoolGroupTokenSlot}); on a member read
   * (`getPoolGroupMembers`) it is the member's membership of the group read
   * ({@link PoolGroupMemberMembership}), which carries the slot too.
   */
  membership: PoolGroupTokenSlot | null
  /**
   * The lane is hand-linked and counted in its mint's slot (`member_counted`); a bound member's
   * uncounted hand-linked lane fails closed (`MemberLaneNotCounted`) until `bindPoolGroupMembers`.
   */
  memberCounted: boolean
  /** The token pause the mint's pool `State` carries (2h `StateGroupTail`), whatever group holds it; `null` for none. */
  tokenPause: {
    /** The group that holds it (lanes linked to another group ignore it). */
    group: string
    /** Outbound paused. */
    outbound: boolean
    /** Inbound paused. */
    inbound: boolean
  } | null
  /** The mint's decimals (its pool `State`). */
  tokenDecimals: number
  /** The bound decimals of the record RATE_LIMIT comes from; `null` when inline or unbound. */
  rateLimitDecimals: number | null
  /** The lane's group has set the parity cutover (its chain record's mirror). */
  parityCutover: boolean
  /** The lane's FTF override: none, a standard one, or one the group governs. */
  ftfOverride: 'missing' | 'standard' | 'governed'
  /** `materialize_group_lanes` created the FTF override, paid by the lane's payer. */
  ftfOverridePaidByLane: boolean
  /** The binding session that last counted this lane. */
  rateLimitProofSession: number
  /**
   * Per direction, why transfers revert although the lane is not paused: the first program error
   * of that direction's path, with its values (`null` when they pass). Sends: `PolicySecurityStale`,
   * `LaneNotMigrated` (revision 0 after the cutover), `BpsFeeAboveGroupMax`,
   * `InvalidRateLimitPolicyDecimals` / `RateLimitDecimalsUnbound` (RATE_LIMIT from a record),
   * `RemotePoolRecordNotFound`, `GroupCcvsNotSynced`, then G5 on a revision-1 lane
   * (`LaneFeeNotFound`, `DestOverheadNotFound`, `InvalidTokenTransferFeeBps`,
   * `InvalidTokenTransferFeeDestBytesOverhead`). Receives: the same without the fee rules.
   * 2h groups 3-4: first of all, both ways, the membership rules of the mint's 64-byte slot
   * (`MemberLaneNotLinked` on an unlinked lane of a bound member, `LaneMintNotMember`,
   * `MemberLaneNotCounted`, `SubsetTokenNotFound`), which come before any pause; sends, after the
   * CCV sync, a providing SECURITY engine on a lane with a UID (`AdditionalPoolDataConflict`) or
   * the legacy format (`ProviderRequiresLongPoolData`).
   */
  failsClosed: {
    /** Sends (and fee quotes, for the fee rules). */
    outbound: PoolGroupLaneFailure | null
    /** Receives. */
    inbound: PoolGroupLaneFailure | null
  }
  /**
   * Per direction, why faster-than-finality transfers revert while full-finality ones pass (G1,
   * `FtfRateLimitBucketMissing`: a revision-1 lane with RATE_LIMIT from a record whose FTF limit is
   * enabled, and no group-governed FTF override); `null` when they pass.
   */
  failsClosedFtf: {
    /** Sends. */
    outbound: string | null
    /** Receives. */
    inbound: string | null
  }
  /**
   * Buckets as of now, from simulating `observe_lane_group`. Absent only on a standard lane, which
   * is not simulated; on a linked or driven lane a refused simulation throws.
   */
  rateLimits?: {
    /** Inbound tokens. */
    inbound: bigint
    /** Outbound tokens. */
    outbound: bigint
    /** Faster-than-finality inbound tokens, with an FTF override. */
    fastFinalityInbound?: bigint
    /** Faster-than-finality outbound tokens, with an FTF override. */
    fastFinalityOutbound?: bigint
  }
}

/** Why a lane's transfers in one direction revert although it is not paused. */
export type PoolGroupLaneFailure = {
  /** The program error transfers hit (e.g. `LaneFeeNotFound`). */
  code: string
  /** The code with the values that cause it, and the record at fault. */
  reason: string
}

/** A decoded hook list. */
export type PoolGroupHookList = {
  /** The list. */
  address: string
  /** Its kind. */
  kind: 'allowlist' | 'blocklist'
  /** Its id. */
  listId: string
  /** Its admin. */
  admin: string
  /** Proposed admin. */
  proposedAdmin: string | null
  /** Allowlists: whether the check is on. */
  enabled?: boolean
  /** Entries. */
  entryCount: number
  /** Allowlists: the pool group it belongs to (blocklists are shared by every group of the program). */
  poolGroupAddress?: string
}

/** Params of `getPoolGroupFeatures`. */
export type GetPoolGroupFeaturesParams = PoolGroupProgramRef
/** Params of `getPoolGroup`. */
export type GetPoolGroupParams = PoolGroupRef
/** Params of `getPoolGroupChain`. */
export type GetPoolGroupChainParams = PoolGroupRef & {
  /** The chain. */
  remoteChainSelector: bigint
  /**
   * The mints to join the subset bitmap with, read by their `GroupMember` PDAs. Without it, set
   * bits are joined with every current member through `getProgramAccounts`, which many public RPCs
   * refuse. With it, `subsetTokens` lists those of these mints whose bit is set, and
   * `staleSubsetMemberIndices` is not computed (empty): an index these mints do not cover is not
   * judged.
   */
  tokenAddresses?: string[]
}
/** Params of `getPoolGroupPolicy`. */
export type GetPoolGroupPolicyParams = PoolGroupRef & {
  /** The policy id. */
  policyId: number
  /** Also read its chain records. */
  withChainRecords?: boolean
}
/** Params of `getPoolGroupPolicyChainRecord`. */
export type GetPoolGroupPolicyChainRecordParams = PoolGroupRef & {
  /** The policy id. */
  policyId: number
  /** The chain. */
  remoteChainSelector: bigint
}
/** Params of `getPoolGroupMembers`. */
export type GetPoolGroupMembersParams = PoolGroupRef & {
  /** Read these mints' members instead of listing (no `getProgramAccounts`). */
  tokenAddresses?: string[]
}
/** Result of `getPoolGroupMembers`. */
export type GetPoolGroupMembersResult = {
  /** The registry, or `null` before the first join. */
  registry: PoolGroupRegistry | null
  /** The members, each with its bound membership read from its mint's pool `State`. */
  poolGroupMembers: (PoolGroupMember & {
    /** Its bound membership; `null` when its mint has no readable pool `State` under the program. */
    membership: PoolGroupMemberMembership | null
  })[]
}
/** Params of `getPoolGroupLane`. */
export type GetPoolGroupLaneParams = PoolGroupProgramRef & PoolGroupLaneKey
/**
 * Params of `getPoolGroupLanes`. The listing needs `getProgramAccounts` over the program's
 * version-2 `ChainConfigV2` accounts (the group sits after variable-length fields, so it is not a
 * filter); an RPC that refuses it fails the read.
 */
export type GetPoolGroupLanesParams = PoolGroupRef & {
  /** Only this chain. */
  remoteChainSelector?: bigint
  /** Only this kind. */
  kind?: Exclude<PoolGroupLaneKind, 'standard'>
}
/** Params of `getPoolGroupHooks`. */
export type GetPoolGroupHooksParams = PoolGroupProgramRef & {
  /** A `Group`, `Policy`, chain record or policy chain record. */
  record: string
}
/** Result of `getPoolGroupHooks`. */
export type GetPoolGroupHooksResult = {
  /** The record's hook config. */
  hook: PoolGroupHookConfig | null
  /** Its lists. */
  lists: PoolGroupHookList[]
  /** The group's hook authority (signs engine calls). */
  hookAuthority: string
  /** 2i P-H: the hook's flags (`HOOK_FLAG_EXTERNAL_*`); 0 on 2h. */
  hookFlags: number
  /**
   * 2i P-H a12: the external blocklist the hook names (`hookFlags` bit 0); `null` for none. With it
   * set, `hook.blocklist` is the commitment address, not a list. When the commitment cannot be read
   * (missing, not the pool program's, not an `ExternalBlocklist`), `program` and `list` are `null`
   * and `error` says why: every transfer then reverts (`ExternalBlocklistInvalid`).
   */
  external: {
    /** The `ExternalBlocklist` commitment (the hook's `blocklist`). */
    commitment: string
    /** The list program; `null` when the commitment cannot be read. */
    program: string | null
    /** The list account; `null` when the commitment cannot be read. */
    list: string | null
    /** Why the commitment cannot be read. */
    error?: string
    /** Entries mode. */
    entries: boolean
    /** The raw remote address's entry too. */
    rawEntry: boolean
  } | null
  /**
   * 2i P-H a13: the scoped hook authority the record's engine signs with (its
   * `ENGINE_SCOPED_AUTHORITY` bit); `null` for an unscoped engine or none.
   */
  scopedHookAuthority: string | null
}
/**
 * Params of `getPoolGroupListEntries`. Entries come from `getProgramAccounts` (memcmp on the list
 * at offset 10). Blocklist addresses come from `ListUpdated` events (self-CPI, read through core
 * `getTransaction`): cost is one `getTransaction` per transaction touching the list, back to
 * `fromSlot`, stopping once every entry has an address.
 */
export type GetPoolGroupListEntriesParams = PoolGroupProgramRef & {
  /** The list. */
  list: string
  /** Blocklists: scan `ListUpdated` events back to this slot. */
  fromSlot?: bigint
}
/** Result of `getPoolGroupListEntries`. */
export type GetPoolGroupListEntriesResult = {
  /** The list kind. */
  kind: 'allowlist' | 'blocklist'
  /** Entries; blocklist entries have an address only when an event named it. */
  entries: {
    /** The address: base58 for an allowlist, `0x` hex of the normalized bytes for a blocklist. */
    address?: string
    /** `sha256` of the normalized address (the blocklist entry key), `0x` hex. */
    addressHash: string
  }[]
  /** Blocklist: `false` when some hashes have no address in the scanned events. */
  complete: boolean
}
/** Params of `hasPoolGroupListEntry`. */
export type HasPoolGroupListEntryParams = PoolGroupProgramRef & {
  /** The list. */
  list: string
  /** A Solana sender (allowlist), or an address of any chain (blocklist). */
  address: string
}
/** Params of `getPoolGroupRequiredCCVs`. */
export type GetPoolGroupRequiredCCVsParams = PoolGroupProgramRef &
  PoolGroupLaneKey & {
    /** The amount, in local units (outbound) or remote units (inbound). */
    amount: bigint
    /** Direction. */
    direction: MultiTokenPoolDirection
    /** Requested finality (outbound, inline FEE only). */
    finality?: FinalityRequested
  }
/**
 * Result of `getPoolGroupRequiredCCVs`. With SECURITY from the pool group, the program answers from
 * the lane's synced copy at the cluster clock and ignores amount and finality; on an unsynced lane the
 * copy differs from what transfers enforce (they fail closed). `finality` changes the answer only when
 * both SECURITY and FEE are inline (it picks the BPS tier for the outbound threshold amount; with
 * group FEE the gross amount is compared). The account reads and the simulation may land on
 * different slots, so `synced` and `ccvs` can disagree across an activation.
 */
export type GetPoolGroupRequiredCCVsResult = {
  /** The CCVs; `'default'` for `INCLUDE_DEFAULT_CCVS`. */
  ccvs: string[]
  /**
   * Where the answer came from: the lane's inline SECURITY, the lane's copy of its pool-group
   * record, or (2i b3a, a lane flagged `CCV_FROM_MINT`) the mint's `State` section.
   */
  source: 'inline' | 'pool-group-copy' | 'mint-copy'
  /** The copy's epoch. */
  epoch?: bigint
  /** Whether the copy matches what transfers enforce. */
  synced?: boolean
  /** When a pending set the lane has not synced activates. */
  failsClosedAt?: bigint
  /**
   * Whether the program considered `finality` (it picks the BPS tier the outbound threshold amount
   * is compared after): an outbound transfer with inline SECURITY and FEE and a given `finality`. The
   * answer may still be the same, for example when both tiers are equal or no threshold is set.
   */
  finalityApplied: boolean
  /**
   * Set when the answer is a mint copy (2i b3a) that differs from the lane's chain record: the
   * view serves it, but transfers and `getFee` refuse `GroupCcvsNotSynced` until a member sync.
   */
  warnings?: string[]
}
/**
 * One proposal transaction for `checkMultiTokenPoolSnapshot`: its instructions, and the lookup tables it
 * compiles with, as the write returned them (`lookupTables`, on an unsigned transaction) or as
 * addresses (`lookupTableAddresses`, on a Squads transaction). The re-check judges the instructions
 * with those tables: a whole-set writer above 24 records does not fit a transaction without its
 * record table, so a proposal passed without them is refused as too large.
 */
export type PoolGroupSnapshotTransaction = Pick<
  UnsignedSolanaTx,
  'instructions' | 'lookupTables'
> & {
  /** The lookup tables' addresses (with or instead of `lookupTables`). */
  lookupTableAddresses?: string[]
}
/** Params of `checkMultiTokenPoolSnapshot` (and its deprecated alias `checkPoolGroupSnapshot`). */
export type CheckPoolGroupSnapshotParams = PoolGroupRef & {
  /** The snapshot a pool-group op returned with the proposal. */
  snapshot: MultiTokenPoolSnapshot
  /**
   * Resolves each remote chain for the make-live check of a proposal that makes lanes live
   * (without it their remote side fails closed).
   */
  getChain?: ChainGetter
  /** Lane checks in flight at once; defaults to 4. */
  concurrency?: number
} & (
    | {
        /**
         * The proposal's transaction, so the instruction hash bound into the snapshot is checked
         * (mirrors EVM's `transaction`). Compute-budget and nonce instructions are not part of the
         * hash.
         */
        transaction: PoolGroupSnapshotTransaction
        /** Not with `transaction`. */
        transactions?: never
      }
    | {
        /**
         * Every transaction of a multi-transaction write (or Squads batch step), in order: the
         * snapshot binds them as one ordered set.
         */
        transactions: PoolGroupSnapshotTransaction[]
        /** Not with `transactions`. */
        transaction?: never
      }
  )
/** Params of `getTokenPoolGlobalConfig`. */
export type GetTokenPoolGlobalConfigParams = PoolGroupProgramRef
/** Result of `getTokenPoolGlobalConfig`: the deployment's defaults. */
export type GetTokenPoolGlobalConfigResult = {
  /** Account version. */
  version: number
  /** Whether mint owners may initialize pools themselves. */
  selfServedAllowed: boolean
  /** Default router. */
  defaultRouter: string
  /** Default RMN remote. */
  defaultRmnRemote: string
}

// ─── 2i reads (S11) ───────────────────────────────────────────────────────────────────────────

/** Params of `getPoolGroup2iState`. */
export type GetPoolGroup2iStateParams = PoolGroupRef & {
  /** The lanes to classify; omitted: the group and its records only. */
  lanes?: PoolGroupLaneKey[]
}
/** One lane on the 2h → 2i path. */
export type PoolGroupLane2iState = PoolGroupLaneKey & {
  /** Tail revision: 0 (2g), 1 (2h shape), 2 (a 2i writer grew it: slots 4-5 or the a4 lock). */
  revision: number
  /** Stamped (`RATE_LIMIT_SYNCED`): the EVM refill rule applies. */
  synced: boolean
  /** The a4 cool-down end (unix seconds); 0 = none. */
  ccvInlineLockedUntil: bigint
  /** The lane stores a BPS fee of 10,000 (a 2h residual): fee edits must lower it. */
  feeBps10000: boolean
  /**
   * The lane takes RATE_LIMIT from a record and its FTF override was read and is not governed (or
   * missing): on a 2g-era group,
   * `initPoolGroupLaneFtfBuckets` (after `migratePoolGroupRecords`) gives it one.
   */
  needsFtfBuckets: boolean
  /**
   * 2i b1: the lane does not follow its member's current policy assignment (`LaneAssignmentStale`
   * until `resyncPoolGroupMemberLanes`); `undefined` when the mint's `State` was not read.
   */
  stale?: boolean
  /** 2i b1: the lane's `member_types` (the types a resync made follow the member, `PolicyType` bits). */
  memberTypes: number
  /** 2i b1: `LANE_FLAG_DRIVER`: a driven lane admitted by its member's named CONNECTION record. */
  driver: boolean
  /**
   * 2i b1 (review 33-B m-2): a 2h-era driven lane with a type pinned off the group default (to a
   * named policy, or inline) and never resynced: it keeps the group record's admission (not its member's connection policy) until it
   * is closed and re-materialized. The runbook lists these.
   */
  pinnedDriven2h: boolean
  /** 2i b3a: the lane reads its CCVs from the mint's `State` section (`CCV_FROM_MINT`). */
  ccvFromMint: boolean
  /** The lane takes SECURITY from a record (the group's or a named policy's), not inline. */
  securityFromRecord?: boolean
  /**
   * 2i b3a: the mint's `State` carries sections past its 64-byte tail (the mint CCV copy): the
   * program cannot be rolled back below P-L's layout once one exists (FR.6). Absent when the
   * `State` was not read.
   */
  stateSections?: boolean
}
/** Result of `getPoolGroup2iState`: where a pool group stands between 2h and 2i. */
export type GetPoolGroup2iStateResult = {
  /** What the program decodes: the SDK's encodings follow it. */
  programStage: PoolGroupProgramStage
  /** `'2i'` once a 2i writer wrote the group's 2i fields. */
  groupShape: '2h' | '2i'
  /** The group's 2i fields (all 0 in the 2h shape). */
  ext: {
    /** `GroupExt2i.ext_revision`. */
    extRevision: number
    /** Records in WIDE send-budget mode. */
    wideRecordCount: number
    /** The next member assignment epoch (b1). */
    nextAssignmentEpoch: number
    /** `GroupRoleGrant` accounts of the group. */
    roleGrantCount: number
    /** The UID factory generation required of linked lanes; 0 = none. */
    uidFactoryGeneration: number
    /** Provider flags (bit 0: a remote-token source is set). */
    providerFlags: number
    /** 2i b2: fence flags (bit 0: the group is fenced, one way). */
    fenceFlags: number
  }
  /** 2i b2: the group is fenced (its `GroupSync` holds the pause, cutover and cap). */
  fenced: boolean
  /** Role writes pass the holder's grant (the group has grants). */
  hasRoleGrants: boolean
  /** A remote-token source is set: closes and materialize pass the `ProviderConfig`. */
  hasRemoteTokenSource: boolean
  /** The group's fee cap is 10,000 (a 2h residual acting as 9,999). */
  maxBpsFee10000: boolean
  /** The group's chain records. */
  records: {
    /** The chain. */
    remoteChainSelector: bigint
    /** 1 = 2g-era (run `migratePoolGroupRecords`), 2 = migrated. */
    version: number
    /** Saturating releases counted (a record with any cannot be removed). */
    saturatedReleases: number
    /** The record's send-budget mode. */
    sendBudgetMode: 'narrow' | 'wide'
    /** The UID factory generation the record requires; 0 = none. */
    uidFactoryGeneration: number
  }[]
  /** The lanes read, linked to the group. */
  lanes: PoolGroupLane2iState[]
  /** The runbook steps left, in their required order. */
  steps: PoolGroupFollowUp[]
  /**
   * Whether a 2i write was found in what was read: `'closed'` (the group's 2i fields, a record's
   * remote pool entries, WIDE mode or UID generation, or a stamped, revision-2 or `CCV_FROM_MINT`
   * lane, or a mint `State` with sections, read), `'open'`
   * (nothing found, for the linked lanes read: lanes not named are not judged), `'unknown'` (nothing
   * found, no linked lane read). Exit notices, governed FTF overrides and left slots are not read: a rollback decision
   * checks them too.
   */
  rollbackWindow: 'open' | 'closed' | 'unknown'
  /**
   * 2i b3a (FR.6): `'P-L'` once a mint `State` read carries sections: a binary below P-L's layout
   * (the 2h `7b2843b`) would read it as having no tail; a 2i binary without b3a stays safe (it
   * ignores the flag and checks each lane copy by contents). `null` when none was seen.
   */
  rollbackFloor: 'P-L' | null
  /**
   * 2i b1: the lanes read that are 2h-era pinned driven lanes (`pinnedDriven2h`): close and
   * re-materialize each so its member's connection policy admits it.
   */
  pinnedDrivenLanes: PoolGroupLaneKey[]
}
/** Params of `getPoolGroupGovernanceDelays`. */
export type GetPoolGroupGovernanceDelaysParams = PoolGroupProgramRef
/** Result of `getPoolGroupGovernanceDelays` (seconds). */
export type GetPoolGroupGovernanceDelaysResult = {
  /** An exit notice matures this long after filing. */
  ownerExitDelay: bigint
  /** A matured notice is accepted this long. */
  ownerExitWindow: bigint
  /** A left slot is releasable this long after the leave. */
  leftSlotReleaseDelay: bigint
  /** A test build (`short-governance-delays`): never deploy it. */
  testBuild: boolean
}
/** Params of `getPoolGroupRoleHolders`. */
export type GetPoolGroupRoleHoldersParams = PoolGroupRef & {
  /** The role. */
  role: PoolGroupRole
}
/** Result of `getPoolGroupRoleHolders` (`observe_group_role_holders`, read from accounts). */
export type GetPoolGroupRoleHoldersResult = {
  /** Every holder: the inline ones, then the ones holding the role through a grant (2i a15). */
  holders: string[]
  /** How many are inline (at most 4). */
  inlineCount: number
  /** How many hold it through a `GroupRoleGrant`. */
  grantHolders: number
  /** Every grant of the group was read. */
  complete: boolean
}
/** Params of `getPoolGroupTokenPausePlan`. */
export type GetPoolGroupTokenPausePlanParams = PoolGroupRef & {
  /** The token the group wants to pause. */
  tokenAddress: string
  /** The token's lanes linked to this group (for the lane-pause alternative). */
  remoteChainSelectors?: bigint[]
}
/**
 * Result of `getPoolGroupTokenPausePlan` (2i P-G a3/a5, the contested pause slot): who may take the
 * token's one pause slot for this group, and the ways forward.
 */
export type GetPoolGroupTokenPausePlanResult = {
  /**
   * The slot: `'free'` (no tail, or another group's idle, non-member, non-left slot: the group's
   * PAUSER alone), `'own'` (this group holds it), `'otherMember'` (the token is a bound member of
   * another group: `MintIsMemberOfOtherGroup`), `'otherPaused'` (another group's pause is in force:
   * the token owner co-signs), `'otherLeft'` (a group the token left: the token owner co-signs, and
   * that group must have cut over).
   */
  slot: 'free' | 'own' | 'otherMember' | 'otherPaused' | 'otherLeft'
  /** The group holding the slot, when another. */
  holder?: string
  /** The token's pool owner (the co-signer). */
  tokenOwner: string
  /**
   * The ways forward, best first: each a follow-up of its op (`inputs` are the op's params when the
   * plan knows them all) with who signs.
   */
  proposals: PoolGroupTokenPauseProposal[]
}

/** One way forward of a token pause plan: a follow-up of its op and who signs. */
export type PoolGroupTokenPauseProposal = {
  [
    K in
      | 'setPoolGroupTokenPause'
      | 'setPoolGroupLanePause'
      | 'joinPoolGroup'
      | 'bindPoolGroupMembers'
      | 'releasePoolGroupLeftSlot'
  ]: PoolGroupWriteFollowUp<K> & {
    /** Who signs. */
    signers: string[]
  }
}[
  | 'setPoolGroupTokenPause'
  | 'setPoolGroupLanePause'
  | 'joinPoolGroup'
  | 'bindPoolGroupMembers'
  | 'releasePoolGroupLeftSlot']

/** Params of `getPoolGroupUnresyncableExitPlan` (2i b1). */
export type GetPoolGroupUnresyncableExitPlanParams = PoolGroupRef & {
  /** The member. */
  tokenAddress: string
  /** Plan the leave too; defaults to `false` (only the lanes). */
  leave?: boolean
}
/** Result of `getPoolGroupUnresyncableExitPlan`: the lanes no resync can fix and the steps out. */
export type GetPoolGroupUnresyncableExitPlanResult = {
  /** The token's pool owner, who signs the steps. */
  tokenOwner: string
  /** The member's lanes no resync can make current. */
  unresyncable: (PoolGroupLaneKey & {
    /** Why. */
    reason: string
  })[]
  /** The named policies the member is assigned (the leave passes each). */
  assignedPolicyIds: number[]
  /** The steps, in order, with their inputs. */
  steps: PoolGroupFollowUp[]
}

/** Params of `getPoolGroupSync` (2i b2). */
export type GetPoolGroupSyncParams = PoolGroupRef
/** One open paged session of a fenced pool group (2i b2). */
export type PoolGroupSyncSession = {
  /** The named policy whose records it pages; `null` for the group's own records. */
  policyId: number | null
  /** That policy's account, or `null`. */
  policy: string | null
  /** The session's epoch: a record stamped with it is synced. */
  epoch: number
  /** The policy-type bits it dirties (bit 14 a SECURITY reset, bit 15 the UID factory). */
  dirtyTypes: number
  /** It resets the policy's SECURITY (one reset per session: another is refused until it ends). */
  reset: boolean
  /** It pages the UID factory generation. */
  factory: boolean
  /** From this unix time an unstamped record fails closed for the dirty types it supplies. */
  effectiveAt: bigint
  /** The target's records read. */
  chains: number
  /** Records not stamped yet (`syncPoolGroupRecords` pages them, permissionless). */
  unstamped: number
  /**
   * Records past `effectiveAt` that a lane reading them fails closed on now (`GroupSyncPending`):
   * unstamped and following a dirty type, or any unstamped record under a reset or factory change.
   */
  closing: number
  /** `closing > 0`. */
  closingNow: boolean
}
/** Result of `getPoolGroupSync`. */
export type GetPoolGroupSyncResult = {
  /** The group is fenced (`group_fence{Enable}` ran). */
  fenced: boolean
  /** Its `GroupSync`, `null` before `group_fence{CreateSync}`. */
  groupSync: PoolGroupSync | null
  /** Its open sessions (on a fenced group). */
  sessions: PoolGroupSyncSession[]
}
/** Params of `getPoolGroupChains` (2i b2). */
export type GetPoolGroupChainsParams = PoolGroupRef
/**
 * Where a record type resolves from (the EVM `RecordLevel`): `'inline'` the lane's own value,
 * `'policy-chain'` a chain record's own section, `'policy-default'` a chain record that follows its
 * source's default, `'none'` no record (a transfer that reads it reverts: the group has no chain
 * record, or the named policy no record for the chain or does not carry the type).
 */
export type PoolGroupRecordLevel = 'none' | 'inline' | 'policy-chain' | 'policy-default'
/** One lane's record levels (2i-c G14). */
export type PoolGroupLaneRecordLevels = {
  /** Where each record type resolves from. */
  levels: Record<LaneRecordType, PoolGroupRecordLevel>
  /** The source of each type: the group's records, a named policy, the lane itself, or none. */
  sources: Record<LaneRecordType, PoolGroupRecordSource | null>
  /**
   * Record types that exist but hold a value a transfer refuses (the pre-open check's codes:
   * `LaneFeeNotFound`, `DestOverheadNotFound`, `RemotePoolRecordNotFound`).
   */
  unusable: PoolGroupUnusableRecord[]
}
/** Where a record type resolves from: the group's records, a named policy, or the lane itself. */
export type PoolGroupRecordSource = {
  /** `'default'` the group's records, `'policy'` a named policy, `'inline'` the lane's own value. */
  kind: 'default' | 'policy' | 'inline'
  /** The named policy's id, for `'policy'`. */
  policyId?: number
}
/** A record type whose record exists but holds a value a transfer refuses. */
export type PoolGroupUnusableRecord = {
  /** The record type. */
  recordType: LaneRecordType
  /** The program error and why, e.g. `LaneFeeNotFound: the fee is disabled`. */
  reason: string
}
/** Params of `getPoolGroupLaneRecordLevels`. */
export type GetPoolGroupLaneRecordLevelsParams = PoolGroupRef & {
  /** The lanes, by token and remote chain (opened or not). */
  lanes: PoolGroupLaneKey[]
}
/**
 * Result of `getPoolGroupLaneRecordLevels`: one entry per lane, in input order. A linked lane
 * resolves through its own sources; any other through its member's assignment, as `materialize`
 * and a member-following `link_lanes` give it (`link_lanes` may instead choose inline sources per
 * type). The CONNECTION level does not include the chain record's admission (lane mode or
 * subset), unlike EVM's. With no group chain record every level is `'none'` and the types a named
 * record or the lane would serve are `unusable` (`GroupChainPolicyMissing`).
 */
export type GetPoolGroupLaneRecordLevelsResult = (PoolGroupLaneKey &
  PoolGroupLaneRecordLevels & {
    /** The lane exists and is linked to this group. */
    linked: boolean
    /** The token is a member of the group. */
    member: boolean
    /** The group has a chain record for the lane's chain. */
    groupRecord: boolean
  })[]
/** Result of `getPoolGroupChains`: every chain of the group (`observe_group_chains`, 120 per view). */
export type GetPoolGroupChainsResult = {
  /** The group's chain selectors, in its order. */
  chains: bigint[]
}

// ─── 2i-g: the fee claim of a former group ───────────────────────────────────────────────────

/** One owed entry of a claim against its vault, and the free part an owner may take. */
export type PoolGroupFeeClaimBalance = {
  feeTokenMint: string
  /** The fee mint's token program (the system program for a closed mint). */
  tokenProgram: string
  /** The vault's token account (`[FEE_VAULT, mint]` PDA's ATA). */
  vault: string
  owed: bigint
  balance: bigint
  /** `min(owed, balance)`: what the claim reserves now. */
  held: bigint
  /** `balance - held`: what the owner (or, during a membership, the collector) may take. */
  free: bigint
  frozen: boolean
}

/** A group's fee escrow balance in one fee token (2i-g R13/R14a). */
export type PoolGroupFeeEscrowBalance = {
  feeTokenMint: string
  /** The escrow PDA's token account. */
  account: string
  balance: bigint
  frozen: boolean
}

/** What `getPoolGroupFeeClaim` reads. */
export type GetPoolGroupFeeClaimResult = {
  /** The `[FEE_VAULT, mint]` PDA. */
  feeVault: string
  /** The claim, or `null` (no fees owed to a former group). */
  claim: PoolGroupFeeClaim | null
  /** Per owed entry: its vault balance, the held and the free part. */
  balances: PoolGroupFeeClaimBalance[]
  /** The claim group's fee escrow PDA, and its balances in the claimed tokens. */
  escrow: { address: string; balances: PoolGroupFeeEscrowBalance[] } | null
}

/** Parameters of `getPoolGroupFeeClaim`. */
export type GetPoolGroupFeeClaimParams = PoolGroupProgramRef & {
  /** The mint whose fee vault PDA may hold a claim. */
  tokenAddress: string
}
