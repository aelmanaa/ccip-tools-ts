/**
 * Public types of the three shared planners on Solana (`onboardMultiTokenPoolTokens`,
 * `enableMultiTokenPoolChain`, `removeMultiTokenPoolToken`): the flat per-family params (design
 * addendum §2.4), the step tuples (§3.4), the results, and the internal family bindings (§2.3).
 *
 * @packageDocumentation
 */

import type { TokenTransferFeeConfig } from '../../../../chain.ts'
import type { FinalityAllowed } from '../../../../extra-args.ts'
import type {
  MultiTokenPoolChainRemoteToken,
  MultiTokenPoolLaneFinding,
  MultiTokenPoolLaneKey,
  MultiTokenPoolPlan,
  MultiTokenPoolPlanOptions,
  MultiTokenPoolPlanStep,
  MultiTokenPoolRateLimits,
  MultiTokenPoolRemotePool,
  MultiTokenPoolRemoteToken,
  MultiTokenPoolSnapshot,
  PoolDataFormat,
  SolanaMultiTokenPoolLaneExtension,
} from '../../../multi-token-pool.ts'
import type {
  CheckPoolGroupSnapshotParams,
  PoolGroupProgramRef,
  PoolGroupRef,
  PoolGroupRole,
} from '../types.ts'
import type {
  PoolGroupBatchOptions,
  PoolGroupFollowUp,
  PoolGroupSectionUpdate,
  PoolGroupUnsignedTx,
  SolanaTxBudget,
} from '../write-types.ts'

// ─── Step tuples ─────────────────────────────────────────────────────────────────────────────

/**
 * Onboarding steps of N tokens into a pool group, in order. The `token*` steps are `onboardToken`'s,
 * expanded per mint (a chain per mint); `pausePoolGroupChainLanes` runs only for a chain record this
 * plan moves out of `'off'` (`solana.create` chains with a `laneMode`). On a chain that is already
 * live, a token joins without listing it, then `admitPausedLanes` lists it, creates the lane and
 * pauses it in one owner-signed transaction (no one can create the lane unpaused in between), and
 * `unpausePoolGroupLanes` lifts that lane pause after the lane check. The `token*` transactions
 * are not pool-group transactions: `toPoolGroupSquadsBatch` refuses them, so a Squads vault proposes
 * each as its own vault transaction (the batched counts hold for mints already registered).
 */
export const POOL_GROUP_ONBOARDING_STEPS = [
  'createPoolGroup',
  'setPoolGroupDefaults',
  'setPoolGroupFeeTokens',
  'tokenDeployPool',
  'tokenRegisterAdmin',
  'tokenAcceptAdmin',
  'tokenCreateLookupTable',
  'tokenSetPool',
  'tokenSetPoolInterface',
  'tokenCreateMintMultisig',
  'tokenSetMintAuthority',
  'pausePoolGroupChainLanes',
  'awaitRemoteOutboundStop',
  'awaitDrain',
  'joinPoolGroup',
  'initPoolGroupLanes',
  'materializePoolGroupLanes',
  'admitPausedLanes',
  'assignPoolGroupLanePolicies',
  'checkLanes',
  'unpausePoolGroupChainLanes',
  'unpausePoolGroupLanes',
] as const
/** One onboarding step name. */
export type PoolGroupOnboardingStepName = (typeof POOL_GROUP_ONBOARDING_STEPS)[number]

/**
 * Remote chain enablement steps, in order. `pausePoolGroupChainLanes` runs only on a chain record in
 * `'off'`: it moves the record into its lane mode with the driven lanes paused (the program requires
 * the flag there); a live chain is never paused. On a live chain, `addMemberRemoteTokens` and
 * `admitPoolGroupMembers` create each lane they open, paused, in their own transaction, and
 * `unpausePoolGroupLanes` lifts those lane pauses after the lane check.
 */
export const POOL_GROUP_CHAIN_ENABLEMENT_STEPS = [
  'addPoolGroupChain',
  'setPoolGroupChainPolicy',
  'initPoolGroupPolicyChainRecord',
  'editPoolGroupPolicyChainRecord',
  'appendToChainRecordLookupTable',
  'addMemberRemoteTokens',
  'pausePoolGroupChainLanes',
  'admitPoolGroupMembers',
  'materializePoolGroupLanes',
  'assignPoolGroupLanePolicies',
  'syncPoolGroupCCVs',
  'checkLanes',
  'unpausePoolGroupChainLanes',
  'unpausePoolGroupLanes',
] as const
/** One chain enablement step name. */
export type PoolGroupChainEnablementStepName = (typeof POOL_GROUP_CHAIN_ENABLEMENT_STEPS)[number]

/**
 * Token removal steps (the token leaves the pool group), in order. The two await steps never build a
 * transaction: they return `blockedBy` until their condition holds. `withdrawMemberFeeTokens` comes
 * first and is best-effort: a `FEE_COLLECTOR_ROLE` holder sweeps each fee token the pool's Router
 * bills in from the vault's ATA to the group's fee recipient, and no step depends on it (no
 * fee collector holds a leave hostage); other vault accounts are reported, never swept. A linked
 * lane's own fee is the unlinked token owner's, so `raiseOwnFee` follows the
 * unlink. The close sweeps the in-token vault on chain.
 */
export const POOL_GROUP_LEAVE_STEPS = [
  'withdrawMemberFeeTokens',
  'createLeaveLookupTable',
  'dropMemberRemoteTokens',
  'pauseLaneOutbound',
  'awaitRemoteOutboundStop',
  'awaitDrain',
  'unpauseLaneForUnlink',
  'createExitLookupTable',
  'unlinkPoolGroupLanes',
  'dropAndUnlink',
  'detachAndCloseLanes',
  'raiseOwnFee',
  'dropChainsAndCloseLanes',
  'awaitOutboundDrain',
  'closePoolGroupMembers',
] as const
/** One token removal step name. */
export type PoolGroupLeaveStepName = (typeof POOL_GROUP_LEAVE_STEPS)[number]

/**
 * The RATE_LIMIT decimals binding steps (`bindPoolGroupRateLimitDecimals`), in order.
 * `cancelBindingSession` runs only with `cancelOpenSession`; `moveStrandedLanesInline` only for
 * lanes drawing RATE_LIMIT from the target with other decimals (the default fix-first path, M1);
 * `recheckLaneSet` is virtual (after `beginBinding`, the lane set is read again and compared with the
 * one the begin was planned on); `proveLanes` runs in waves of disjoint lanes per chain.
 */
export const POOL_GROUP_RATE_LIMIT_BINDING_STEPS = [
  'cancelBindingSession',
  'moveStrandedLanesInline',
  'beginBinding',
  'recheckLaneSet',
  'proveLanes',
  'finishBinding',
] as const
/** One binding step name. */
export type PoolGroupRateLimitBindingStepName = (typeof POOL_GROUP_RATE_LIMIT_BINDING_STEPS)[number]

/**
 * The 2h migration and cutover steps (`migratePoolGroupToParity`, S8 §2.7.2), in order; each runs
 * per group. `preflight`, `listPendingInboundFtf`, `awaitProgramUpgrade`, `checkFailClosedLanes`,
 * `dryRunMigrateLanes`, `postCheck` and `reexecutePendingInboundFtf` are virtual (they read, and
 * block while their condition does not hold). `bindUniformTargets` and `bindMixedTargets` are the
 * binding plan (`bindPoolGroupRateLimitDecimals`) of each unbound RATE_LIMIT target: one whose
 * lanes share one decimals value right after the records (it unfreezes onboarding, M2), the mixed
 * ones after the lanes (fix-first needs revision-1 lanes, M1); the binding never overlaps
 * `migratePoolGroupLanes`. `createPoolGroupRecordTable` runs first when the whole-set writers need
 * the record lookup table (a Squads vault, or many chain records). The ordering is advisory: every
 * permissionless step can be run by anyone, so each step re-reads the state and skips what is done.
 */
export const POOL_GROUP_PARITY_MIGRATION_STEPS = [
  'preflight',
  'listPendingInboundFtf',
  'awaitProgramUpgrade',
  'createPoolGroupRecordTable',
  'migratePoolGroup',
  'setPoolGroupFeeTokens',
  'migratePoolGroupRecords',
  'resolveMemberLanes',
  'awaitRemoteOutboundStop',
  'awaitDrain',
  'detachPoolGroupMemberLanes',
  'bindPoolGroupMembers',
  'bindUniformTargets',
  'initPoolGroupLaneFtfBuckets',
  'resetPoolGroupLaneBuckets',
  'checkFailClosedLanes',
  'dryRunMigrateLanes',
  'migratePoolGroupLanes',
  'bindMixedTargets',
  'postCheck',
  'setPoolGroupParityCutover',
  'clearPoolGroupRecordLegacyPools',
  'reexecutePendingInboundFtf',
  'reexecuteStoppedInbound',
] as const
/** One 2h migration step name. */
export type PoolGroupParityMigrationStepName = (typeof POOL_GROUP_PARITY_MIGRATION_STEPS)[number]

// ─── Results ─────────────────────────────────────────────────────────────────────────────────

/** Ids of a pool group a planner run created or used. */
export type PoolGroupRunIds = {
  /** The pool group id (base58). */
  poolGroupId?: string
  /** The `Group` PDA. */
  poolGroupAddress?: string
}

/** A planner's plan on Solana: the remaining steps from chain state, and the pool group. */
export type PoolGroupPlan<Name extends string> = MultiTokenPoolPlan<Name> &
  PoolGroupRunIds & {
    /** Warnings the plan found (for example SECURITY copied at once by a policy assignment). */
    findings: MultiTokenPoolLaneFinding[]
    /**
     * This run's id: pass it back on every later call of the run (with `landedStepIds`), across
     * flows (enable, then onboard). Every pause step id carries it.
     */
    runId: string
    /**
     * Ids in `pendingStepHashes` that are no longer in the plan: they landed (or the state no longer
     * needs them). Drop them from the pending set, and add the executed ones to `landedStepIds`.
     */
    vanishedPendingSteps: string[]
  }

/** One built ready step of an unsigned planner call. */
export type PoolGroupReadyStep<Name extends string> = {
  /** The step. */
  step: MultiTokenPoolPlanStep<Name>
  /** Its transactions, to land in order. */
  transactions: PoolGroupUnsignedTx[]
  /** The op's snapshot: store it with the proposal, run `checkMultiTokenPoolSnapshot` before executing. */
  snapshot?: MultiTokenPoolSnapshot
  /** The op's warnings. */
  findings: MultiTokenPoolLaneFinding[]
  /** The op's follow-ups. */
  followUps?: PoolGroupFollowUp[]
  /**
   * Accounts the step creates, by name (`recordLookupTable` of `createPoolGroupRecordTable`): pass
   * the table in `solana.budget.lookupTableAddresses` on the later calls of the run.
   */
  created?: Record<string, string>
}

/**
 * Unsigned planner result on Solana: every ready step (up to `maxReadySteps`), each built by its own
 * op on current chain state with every guard. Map `ready` to `toPoolGroupSquadsBatch` as
 * `{ id: step.id, transactions }` (snapshots by step id) for one approval round per batch.
 */
export type GeneratePoolGroupPlanResult<Name extends string> = PoolGroupPlan<Name> & {
  /** The ready steps, built. */
  ready: PoolGroupReadyStep<Name>[]
  /** The fee payer the transactions were built with (to serialize them). */
  payer: string
}

/** A step a signed planner run landed. */
export type PoolGroupExecutedPlanStep<Name extends string> = MultiTokenPoolPlanStep<Name> & {
  /** The signatures, in order. */
  hashes: string[]
  /** Accounts the step created, by name. */
  created?: Record<string, string>
}

/** Signed planner result on Solana. */
export type ExecutePoolGroupPlanResult<Name extends string> = PoolGroupRunIds & {
  /** This run's id (pass it, with the landed step ids, to a later unsigned call of the same run). */
  runId: string
  /** The steps this run landed, in order. */
  steps: PoolGroupExecutedPlanStep<Name>[]
  /** Why the run stopped before the plan was empty, if it did. */
  blockedBy?: MultiTokenPoolPlan<Name>['blockedBy']
  /** Warnings of the plan and of the landed ops. */
  findings: MultiTokenPoolLaneFinding[]
  /** Follow-ups of the landed ops. */
  followUps?: PoolGroupFollowUp[]
}

// ─── Flat params (public) ────────────────────────────────────────────────────────────────────

/** Solana execution options of the shared planners. */
export type SolanaMultiTokenPoolPlannerExecutionOptions = {
  /**
   * The limits every op packs under; `executor: 'squads-v4'` sizes each transaction for a Squads
   * vault message (its encoding plus 500 B within 1,232 B, 7 locks plus 1 per table, 3 trace entries).
   */
  budget?: SolanaTxBudget
  /** Pays and signs slot-bound steps (lookup table creation) alone, as `onboardToken` does. */
  lookupTablePayer?: string
  /** Pays the permissionless cranks (materialize, CCV sync), refunded at close. Defaults to the actor. */
  crankPayer?: string
}

/** A token's counterpart on one remote chain (the shared type). */
export type SolanaMultiTokenPoolRemoteToken = MultiTokenPoolRemoteToken

/** A local token's counterpart on the chain being enabled (the shared type). */
export type SolanaMultiTokenPoolChainRemoteToken = MultiTokenPoolChainRemoteToken

/** One chain `solana.create` adds, with its sections and the lane mode it starts in. */
export type PoolGroupOnboardingCreateChain = {
  /** The remote chain. */
  remoteChainSelector: bigint
  /**
   * Sections written into the chain record (`set_group_chain_policy`, detached from the group
   * default) in the `setPoolGroupDefaults` step. CONNECTION needs remote pools before the record can
   * leave `'off'`. Any order: the planner writes them dependencies first. FEE goes before
   * CONNECTION (a long pool-data format needs FEE's dest bytes overhead), unless CONNECTION moves to
   * legacy data, which then goes first so FEE may lower the overhead.
   */
  sections?: PoolGroupSectionUpdate[]
  /**
   * The lane mode it starts in, behind the driven-lanes pause; omitted: `'off'`. Only
   * `'all-members'`: a subset needs member indices, which exist only after the joins (add them with
   * `enableMultiTokenPoolChain`).
   */
  laneMode?: 'all-members'
}

/** `solana.create`: create the pool group when absent (refused when present and not the actor's). */
export type PoolGroupOnboardingCreate = {
  /** Cap on every BPS fee of the group, at most 10,000; defaults to 1,000. */
  maxBpsFee?: number
  /** Defaults to `false`. */
  openMembership?: boolean
  /** Minimum notice of a scheduled CCV change, in seconds; defaults to 86,400. */
  minCCVActivationDelay?: number | bigint
  /**
   * The decimals the new group's RATE_LIMIT records count in (2h `create_group`). Omitted, the
   * planner uses the tokens' mint decimals when they all agree, and refuses mixed decimals naming
   * the tokens (those need RATE_LIMIT inline, or a named policy bound to their decimals).
   */
  rateLimitDecimals?: number
  /**
   * Roles to grant at creation (at most 4 holders each): every initial holder, the creator included
   * only where listed. Omitted: `CONFIG_ROLE` for the actor when a new group is created with
   * chains (a new group's owner holds no role, and adding chains needs one); none otherwise, so a
   * resume never re-grants a role the owner revoked.
   */
  initialRoles?: Partial<Record<PoolGroupRole, string[]>>
  /** Chains to add; at most 24. */
  chains?: PoolGroupOnboardingCreateChain[]
}

/** One token to onboard into a pool group. */
export type SolanaMultiTokenPoolOnboardingToken = {
  /** The mint. */
  tokenAddress: string
  /**
   * The exact lane set: a driven lane exists only on chains listed here and admitted
   * (members.rs:6-9); every chain must already have a chain record that is not `'off'` (enable it
   * first), or be one `solana.create` adds with a `laneMode`.
   */
  remoteTokens: SolanaMultiTokenPoolRemoteToken[]
  /**
   * A named policy id: the lanes take every class the policy carries from it
   * (`assign_lane_policies`); the other classes keep their current source. A policy carrying
   * SECURITY copies its CCVs to the lane at once, with no notice (a warning finding): use
   * `rollOutPoolGroupCCVs` for a delayed change.
   */
  policy?: number
  /** Solana-only per-token fields. */
  solana?: {
    /** The pool type to deploy when the mint has no pool; only `'burn-mint'` joins a group. */
    poolType?: 'burn-mint'
    /** Allowlist seeded at deployment. */
    allowlist?: string[]
    /** A lookup table for the pool (see `onboardToken`). */
    poolLookupTableAddress?: string
    /** Linked lanes: the lane's own remote pools, in the format of the token's one remote chain. */
    remotePoolAddresses?: string[]
  }
  /** Not on Solana. */
  evm?: never
}

/** Parameters of `onboardMultiTokenPoolTokens` (Solana pool group). */
export type SolanaOnboardMultiTokenPoolTokensParams = MultiTokenPoolPlanOptions &
  PoolGroupProgramRef & {
    /**
     * The pool group. With `solana.create`, required on the plan and unsigned forms (any fresh
     * base58 key, passed on every call of the run); the signed form draws one and returns it.
     */
    poolGroupId?: string
    /** The `Group` PDA, instead of the id. */
    poolGroupAddress?: string
    /** Refuse a group whose owner is someone else. */
    expectedOwner?: string
    /** The tokens, in the order their steps run. */
    tokens: SolanaMultiTokenPoolOnboardingToken[]
    /** Defaults to `false`. Lifts the driven-lanes pause only when this run's pause step landed. */
    unpause?: boolean
    /** Lowest acceptable `destGasOverhead` of the lane check; defaults to 200,000. */
    minDestGasOverhead?: number
    /** Highest acceptable transfer fee in bps of the lane check; defaults to 1,000. */
    maxTransferFeeBps?: number
    /** Solana execution options and flow fields. */
    solana?: SolanaMultiTokenPoolPlannerExecutionOptions & {
      /** Create the pool group when absent. */
      create?: PoolGroupOnboardingCreate
      /** Defaults to `'driven'`. */
      laneKind?: 'driven' | 'linked'
      /**
       * Admit the planned lanes on a chain that is already live: each is lane-checked on `goingLive`
       * before it lands. Without it a live chain gives `blockedBy`.
       */
      acknowledgeLiveAdmission?: boolean
      /**
       * 2h group 3 (G6): the fee tokens the group lists before the first join, when it lists none:
       * at most 4 mints on 2h (12 on 2i; checked against the program before any step), or `'billing'` (the default: the pool program router's enabled billing
       * tokens). `FEE_COLLECTOR_ROLE` signs it.
       */
      feeTokens?: string[] | 'billing'
      /**
       * 2h group 3: lanes the joins stop at once (each token's standalone lanes in this pool
       * program, rule 1, and its lanes linked to other groups, rule 2), once their remote side
       * stopped and nothing is in flight. Unlisted, a join that stops a live lane is refused with
       * the list (close the lanes, or list them here). Each listed lane's join waits for its remote
       * stop and inbound drain first (S9d minor 4).
       */
      acknowledgeStoppedLanes?: MultiTokenPoolLaneKey[]
      /** Lanes a join stops whose remote side the caller attests stopped (unreadable remotes only). */
      confirmRemoteOutboundStopped?: MultiTokenPoolLaneKey[]
      /** Lanes a join stops whose inbound messages in flight the caller attests drained. */
      confirmInFlightDrained?: MultiTokenPoolLaneKey[]
    }
    /** Not on Solana. */
    evm?: never
  }
/** Unsigned params of `onboardMultiTokenPoolTokens`. */
export type GenerateOnboardMultiTokenPoolTokensParams = SolanaOnboardMultiTokenPoolTokensParams & {
  /** Fee payer of every transaction. */
  payer: string
  /** The default actor of every step (a Squads vault); defaults to `payer`. */
  authority?: string
}
/** Signed params of `onboardMultiTokenPoolTokens`. */
export type ExecuteOnboardMultiTokenPoolTokensParams = SolanaOnboardMultiTokenPoolTokensParams & {
  /** Signs and pays for every step it is the actor of. */
  wallet: unknown
  /** Compute unit limit for each transaction of the `token*` steps; simulated by default. */
  computeUnits?: number
  /** The default actor; defaults to the wallet (a step for another actor ends the run in `blockedBy`). */
  authority?: string
}

/** `remoteChain` on Solana. */
export type SolanaMultiTokenPoolRemoteChainConfig = {
  /** The remote chain. */
  remoteChainSelector: bigint
  /** Trusted remote pools (CONNECTION). */
  remotePools: MultiTokenPoolRemotePool[]
  /** The format the record sends; omitted, `'long'` (a record gains pools only in `'long'`). */
  poolDataFormat?: PoolDataFormat
  /** The four buckets (RATE_LIMIT), in local token units. */
  rateLimits: MultiTokenPoolRateLimits
  /** Fee and overheads (FEE). */
  tokenTransferFeeConfig: TokenTransferFeeConfig
}

/** Parameters of `enableMultiTokenPoolChain` (Solana pool group). */
export type SolanaEnableMultiTokenPoolChainParams = MultiTokenPoolPlanOptions &
  PoolGroupRef & {
    /**
     * Omitted: the values go to the pool group chain record only. Given (a policy id): also to the
     * policy's chain record, for the classes the policy carries, and every admitted lane is assigned
     * to it for those classes.
     */
    policy?: number
    /** The chain's shared values. */
    remoteChain: SolanaMultiTokenPoolRemoteChainConfig
    /** `'all-members'`: every member of the pool group, now and later. A list: those members. */
    tokenAddresses: string[] | 'all-members'
    /** Counterparts on this chain, for admitted members only (an upsert of member remote tokens). */
    remoteTokens?: SolanaMultiTokenPoolChainRemoteToken[]
    /** Defaults to `false`. Lifts the driven-lanes pause only when this run's pause step landed. */
    unpause?: boolean
    /** Lowest acceptable `destGasOverhead` of the lane check; defaults to 200,000. */
    minDestGasOverhead?: number
    /** Highest acceptable transfer fee in bps of the lane check; defaults to 1,000. */
    maxTransferFeeBps?: number
    /** Solana execution options and flow fields. */
    solana?: SolanaMultiTokenPoolPlannerExecutionOptions & {
      /** CONNECTION's allowed finality; defaults to `{ finalityDepth: 0 }` on a new record. */
      allowedFinality?: FinalityAllowed
      /**
       * Required when an existing record (group chain record or policy chain record) still inherits
       * a class from its default: the write detaches it. Records this plan creates detach on their own.
       */
      detachFromPoolGroupDefault?: boolean
      /** Admit the planned lanes on a chain that is already live (each lane-checked first). */
      acknowledgeLiveAdmission?: boolean
    }
    /** Not on Solana. */
    evm?: never
  }
/** Unsigned params of `enableMultiTokenPoolChain`. */
export type GenerateEnableMultiTokenPoolChainParams = SolanaEnableMultiTokenPoolChainParams & {
  /** Fee payer of every transaction. */
  payer: string
  /** The default actor of every step; defaults to `payer`. */
  authority?: string
}
/** Signed params of `enableMultiTokenPoolChain`. */
export type ExecuteEnableMultiTokenPoolChainParams = SolanaEnableMultiTokenPoolChainParams & {
  /** Signs and pays for every step it is the actor of. */
  wallet: unknown
  /** Unused by the pool-group ops (they simulate the limit); accepted for the shared signer shape. */
  computeUnits?: number
  /** The default actor; defaults to the wallet. */
  authority?: string
}

/** Parameters of `removeMultiTokenPoolToken` (Solana: the token leaves the pool group). Destructive. */
export type SolanaRemoveMultiTokenPoolTokenParams = MultiTokenPoolPlanOptions &
  PoolGroupRef & {
    /** The mint that leaves (with `solana.tokenAddresses`, the first of them). */
    tokenAddress: string
    /** Lowest acceptable `destGasOverhead` of the lane check; defaults to 200,000. */
    minDestGasOverhead?: number
    /** Highest acceptable transfer fee in bps of the lane check; defaults to 1,000. */
    maxTransferFeeBps?: number
    /** Solana execution options and flow fields. */
    solana?: SolanaMultiTokenPoolPlannerExecutionOptions & {
      /**
       * More mints that leave in the same plan, batched with `tokenAddress`: their pauses, drops,
       * closes and member closes share the plan's waves (one approval round per wave, not per token).
       */
      tokenAddresses?: string[]
      /** Only these chains' lanes leave; omitted, every lane leaves and the membership closes. */
      remoteChainSelectors?: bigint[]
      /**
       * Lanes whose remote side the caller confirms no longer sends toward this chain: paused, stopped
       * (its outbound rate limit 0/0) or delisted. Accepted only where the SDK cannot read it: a
       * remote family it does not read, a remote pool that answers no CCIP read, or a `getChain` that
       * was given and could not serve the chain. An EVM remote side without `getChain` gives
       * `blockedBy` (pass `getChain`); a readable one (a multi-token pool or a standard pool) is
       * read, never attested.
       */
      confirmRemoteOutboundStopped?: MultiTokenPoolLaneKey[]
      /**
       * Lanes whose inbound in-flight messages the caller confirms drained. It attests the drain only,
       * never the remote stop: until each lane is listed, the plan returns `blockedBy` at
       * `awaitDrain`, because closing strands inbound messages still in flight.
       */
      confirmInFlightDrained?: MultiTokenPoolLaneKey[]
      /**
       * 2h group 3 (S9 revision 2): `'leave'` (the default): the token owner leaves. A bound member
       * pauses nothing: the remote side stops, the inbound drains, one owner transaction unlinks its
       * hand-linked lanes, drops its chains and closes its driven lanes, the outbound drains
       * (`confirmOutboundDrained`), then the leave. An unbound (pre-2h) member keeps the pause flow,
       * its unlink lifting the group's lane pause in the same transaction. `'deregister'`: a group
       * admin removes the token (EVM `applyTokenProfileUpdates` removal): its remote tokens are
       * dropped first (no crank can recreate a driven lane after it), then per chain its hand-linked
       * lanes are detached and its driven lanes closed as a group role (pauses never block; the
       * owner's inline settings are lost), then the admin closes the member.
       */
      mode?: 'leave' | 'deregister'
      /**
       * A bound member's leave: lanes whose outbound messages (sent from this chain before the
       * unlink) the caller confirms executed on the remote side; the leave waits for them.
       */
      confirmOutboundDrained?: MultiTokenPoolLaneKey[]
    }
    /** Not on Solana. */
    evm?: never
  }
/** Unsigned params of `removeMultiTokenPoolToken`. */
export type GenerateRemoveMultiTokenPoolTokenParams = SolanaRemoveMultiTokenPoolTokenParams & {
  /** Fee payer of every transaction. */
  payer: string
  /** The default actor of every step; defaults to `payer`. */
  authority?: string
}
/** Signed params of `removeMultiTokenPoolToken`. */
export type ExecuteRemoveMultiTokenPoolTokenParams = SolanaRemoveMultiTokenPoolTokenParams & {
  /** Signs and pays for every step it is the actor of. */
  wallet: unknown
  /** Compute unit limit of the `raiseOwnFee` transaction; simulated by default. */
  computeUnits?: number
  /** The default actor; defaults to the wallet. */
  authority?: string
}

/**
 * The Solana flow fields of `closeMultiTokenPoolLane`: the removal's, for one lane (no
 * `tokenAddresses` batch, no chain filter: the lane's chain is `remoteChainSelector`).
 */
export type SolanaCloseMultiTokenPoolLaneOptions = SolanaMultiTokenPoolPlannerExecutionOptions &
  Pick<
    NonNullable<SolanaRemoveMultiTokenPoolTokenParams['solana']>,
    'confirmRemoteOutboundStopped' | 'confirmInFlightDrained' | 'mode' | 'confirmOutboundDrained'
  >

/**
 * Parameters of `closeMultiTokenPoolLane` (Solana): one token's lane to one chain leaves the pool
 * group, the token's other lanes and its membership stay. The same plan as
 * `removeMultiTokenPoolToken` with `solana.remoteChainSelectors: [remoteChainSelector]`. Destructive.
 * The default `solana.mode` `'leave'` is signed by the token's pool owner; `'deregister'` is the
 * EVM-like close by a group admin.
 */
export type SolanaCloseMultiTokenPoolLaneParams = MultiTokenPoolPlanOptions &
  PoolGroupRef & {
    /** The mint whose lane closes. */
    tokenAddress: string
    /** The remote chain whose lane closes. */
    remoteChainSelector: bigint
    /** Lowest acceptable `destGasOverhead` of the lane check; defaults to 200,000. */
    minDestGasOverhead?: number
    /** Highest acceptable transfer fee in bps of the lane check; defaults to 1,000. */
    maxTransferFeeBps?: number
    /** Solana execution options and flow fields (as `removeMultiTokenPoolToken`'s). */
    solana?: SolanaCloseMultiTokenPoolLaneOptions
    /** Not on Solana. */
    evm?: never
  }
/** Unsigned params of `closeMultiTokenPoolLane`. */
export type GenerateCloseMultiTokenPoolLaneParams = SolanaCloseMultiTokenPoolLaneParams & {
  /** Fee payer of every transaction. */
  payer: string
  /** The default actor of every step; defaults to `payer`. */
  authority?: string
}
/** Signed params of `closeMultiTokenPoolLane`. */
export type ExecuteCloseMultiTokenPoolLaneParams = SolanaCloseMultiTokenPoolLaneParams & {
  /** Signs and pays for every step it is the actor of. */
  wallet: unknown
  /** Compute unit limit of the `raiseOwnFee` transaction; simulated by default. */
  computeUnits?: number
  /** The default actor; defaults to the wallet. */
  authority?: string
}

/**
 * Parameters of `bindPoolGroupRateLimitDecimals`: binds a RATE_LIMIT target (the group's chain
 * records, or a named policy) to one decimals value with the program's proof session.
 *
 * The begin step's id carries the session it opens and the lane set it was planned on. The signed
 * form tracks it; unsigned and Squads callers must pass the landed begin's id in `landedStepIds`
 * (with the same `runId`) on every later call: without it the lane set is only compared with a
 * fresh read, not with the one the session was begun on, and `cancelOpenSession` would treat the
 * session as someone else's.
 */
export type SolanaBindPoolGroupRateLimitDecimalsParams = MultiTokenPoolPlanOptions &
  PoolGroupRef & {
    /** The named policy to bind; omitted or `null`, the group's chain records. */
    policyId?: number | null
    /**
     * The decimals; omitted, the single value every lane drawing RATE_LIMIT from the target has
     * (required when they are mixed, or when no lane draws from it).
     */
    decimals?: number
    /**
     * Binds with stranded lanes instead of moving them inline first: binding with stranded lanes
     * makes them fail every transfer as soon as Finish lands, before any cutover. Prefer moving
     * them to inline RATE_LIMIT first (omit `force`).
     */
    force?: {
      /** Exactly the lanes the binding strands (drawing RATE_LIMIT from it with other decimals). */
      strandedLanes: MultiTokenPoolLaneKey[]
      /** Must be `true`. */
      confirmFailClosed: true
    }
    /** Cancel an open session first (another target's, an incompatible one, or after a lane-set change). */
    cancelOpenSession?: boolean
    /**
     * The inline limits written for lanes that move to inline RATE_LIMIT (fix-first): `'raw'`
     * (default) keeps the record's amounts the lane follows now, so its effective limit is unchanged;
     * `'scaled'` scales them from the binding's decimals to the mint's (floor; a bucket floored to 0
     * is refused).
     */
    strandedLimits?: 'raw' | 'scaled'
    /** With `'scaled'`: accepts scaled limits above the raw ones the lanes have now (a loosening). */
    confirmLooserStrandedLimits?: true
    /** Every lane of the target, when the RPC refuses `getProgramAccounts`. */
    lanes?: MultiTokenPoolLaneKey[]
    /** Lanes per `Prove` wave; defaults to 10. */
    lanesPerTransaction?: number
    /** Solana execution options (`crankPayer` pays the `Prove` waves). */
    solana?: SolanaMultiTokenPoolPlannerExecutionOptions
    /** Not on Solana. */
    evm?: never
  }
/** Unsigned params of `bindPoolGroupRateLimitDecimals`. */
export type GenerateBindPoolGroupRateLimitDecimalsParams =
  SolanaBindPoolGroupRateLimitDecimalsParams & {
    /** Fee payer of every transaction. */
    payer: string
    /** The default actor of every step; defaults to `payer`. */
    authority?: string
  }
/** Signed params of `bindPoolGroupRateLimitDecimals`. */
export type ExecuteBindPoolGroupRateLimitDecimalsParams =
  SolanaBindPoolGroupRateLimitDecimalsParams & {
    /** Signs and pays for every step it is the actor of. */
    wallet: unknown
    /** Unused (each op simulates its compute). */
    computeUnits?: number
    /** The default actor; defaults to the wallet. */
    authority?: string
  }

/** One lane of a parity pre-flight list: which lane, why, and the fix. */
export type PoolGroupParityLaneItem = MultiTokenPoolLaneKey & {
  /** The lane's pool group. */
  poolGroupAddress: string
  /** Why it is listed. */
  reason: string
  /** What to do. */
  fix: string
  /**
   * `true` on a 2g program for the fixes to make before the upgrade, with the S7 SDK (they are 2g
   * writes this SDK does not encode): after the upgrade anyone may migrate the lane first.
   */
  beforeUpgrade?: boolean
}

/** A chain record of a pool group: the group's (`policyId` `null`) or a named policy's. */
export type PoolGroupParityRecordRef = {
  /** The pool group. */
  poolGroupAddress: string
  /** The named policy, or `null` for the group's chain record. */
  policyId: number | null
  /** The record's chain. */
  remoteChainSelector: bigint
}

/**
 * The 2h migration pre-flight (S8 §2.7.2 step 1): what the migration of each pool group meets, with
 * the fix. `getPoolGroupParityStatus` returns it, and the migration planner reports it; it works on
 * a 2g program (before the upgrade) and on a 2h one.
 */
export type PoolGroupParityStatus = {
  /** The pool program. */
  poolProgramAddress: string
  /** Whether the program is 2h (`parity2h`); on 2g the plan stops at `awaitProgramUpgrade`. */
  parity2h: boolean
  /** The slot the state was read at. */
  observedAt: bigint
  /** Each group: its account version (1/2/3), owner and parity state. */
  groups: {
    /** The pool group. */
    poolGroupAddress: string
    /** The account version. */
    version: number
    /** The owner. */
    owner: string
    /** Whether the group passed its parity cutover. */
    parityCutover: boolean
    /** The group's RATE_LIMIT decimals binding; `null` when unbound. */
    rateLimitDecimals: number | null
    /** The open binding session, if any. */
    bindingSession: {
      /** The session id. */
      id: number
      /** The target's policy, or `null` for the group's records. */
      targetPolicyId: number | null
      /** The decimals. */
      decimals: number
      /** Begun with `force`. */
      force: boolean
    } | null
  }[]
  /** Every chain record and its version (1 before `migratePoolGroupRecords`). */
  records: (PoolGroupParityRecordRef & {
    /** The account version (1 before migratePoolGroupRecords). */
    version: number
  })[]
  /** Named policies: version, the types they carry and their binding. */
  policies: {
    /** The pool group. */
    poolGroupAddress: string
    /** The named policy. */
    policyId: number
    /** The account version. */
    version: number
    /** The types it carries. */
    recordTypes: string[]
    /** The RATE_LIMIT decimals binding; `null` when unbound. */
    rateLimitDecimals: number | null
  }[]
  /** Records holding remote pools flagged for legacy pool data, and the lanes reading them. */
  flaggedRecords: (PoolGroupParityRecordRef & {
    /** The pools (or their count). */
    pools: string[]
    /** The lanes reading it. */
    lanes: MultiTokenPoolLaneKey[]
  })[]
  /**
   * Item 8 (replaces S8's `stateSlack`): every member's and every linked mint's pool `State` whose
   * length is neither the standard one nor the standard one + 64 (a 48-byte pre-group-3 tail, or any
   * other slack). A blocker: every 2h path that reads the tail refuses it (`InvalidStateLayout`).
   */
  stateLayout: {
    /** The mint. */
    tokenAddress: string
    /** Bytes past the standard length (0 when shorter than it). */
    extraBytes: number
    /** What to do. */
    fix: string
  }[]
  /** Per group: its registry (2h group 3), or `null` before the first join or fee list. */
  registries: {
    /** The pool group. */
    poolGroupAddress: string
    /** The registry version (1, or 2 once it lists fee tokens); `null` when there is none. */
    version: number | null
    /** Members. */
    memberCount: number
    /** Members bound in their mint's `State` slot (the cutover needs every one: `MembersNotBound`). */
    boundMemberCount: number
    /** The fee tokens a leave sweeps besides the member's mint. */
    feeTokens: string[]
    /** The router's enabled billing tokens the list leaves out (`null`: not read). */
    unlistedBillingTokens: string[] | null
  }[]
  /** Every `GroupMember` with its mint's slot: bound here, unbound, bound in another group, or left. */
  members: {
    /** The pool group. */
    poolGroupAddress: string
    /** The member's mint. */
    tokenAddress: string
    /** `'bound'` here, `'unbound'` (a pre-2h member), `'boundElsewhere'`, or `'left'` a group. */
    status: 'bound' | 'unbound' | 'boundElsewhere' | 'left'
    /** The group its slot names, when another. */
    slotGroup?: string
    /** Its counted hand-linked lanes, while bound here. */
    linkedLaneCount: number
  }[]
  /**
   * Items 1-3: each hand-linked lane, classified by its mint's slot: (a) `'member'` of the lane's
   * group (`counted` or not: an uncounted one is bound at 5c), (b) `'nonMember'` (a mint that never
   * joined, or left), (c) `'otherGroupMember'` (bound in another group). (b) and (c) are resolved at
   * 5a (`resolve.detach` / `resolve.acknowledgeStop`), else the plan blocks before the cutover.
   */
  handLinkedLanes: (MultiTokenPoolLaneKey & {
    /** The lane's group. */
    poolGroupAddress: string
    /** Its class. */
    class: 'member' | 'nonMember' | 'otherGroupMember'
    /** Counted in its mint's membership (`member_counted`). */
    counted: boolean
    /** Open in some direction now (not paused, not failing closed). */
    live: boolean
  })[]
  /** Mints with lanes linked to more than one group (the bind stops the others: rule 2). */
  mintsInTwoGroups: {
    /** The mint. */
    tokenAddress: string
    /** The groups its lanes link to. */
    poolGroupAddresses: string[]
  }[]
  /** Item 4: standalone lanes of member mints (a bind stops them: rule 1, `MemberLaneNotLinked`). */
  memberStandaloneLanes: (MultiTokenPoolLaneKey & {
    /** The group the mint is a member of. */
    poolGroupAddress: string
    /** A 1.6-only lane (a `ChainConfig` alone). */
    v1Only: boolean
  })[]
  /** Item 5: per member, the fee balances in its vault, and which a leave would sweep. */
  feeVaults: {
    /** The pool group. */
    poolGroupAddress: string
    /** The member's mint. */
    tokenAddress: string
    /** The fee token (the member's own mint for the in-mint vault). */
    feeTokenAddress: string
    /** The balance, in base units. */
    amount: bigint
    /** Swept at a leave: the member's own mint, or a token the group lists. */
    listed: boolean
    /** The vault account is frozen (the owner's leave is then refused for its own mint). */
    frozen: boolean
  }[]
  /** Item 6, rule 7: live hand-linked lanes the cutover stops (CONNECTION from a Subset record that does not admit the member). */
  subsetStops: (MultiTokenPoolLaneKey & {
    /** The pool group. */
    poolGroupAddress: string
  })[]
  /** Rule 6: live lanes linked to the group whose mint is not a bound member: the cutover stops them. */
  cutoverMembershipStops: (MultiTokenPoolLaneKey & {
    /** The pool group. */
    poolGroupAddress: string
  })[]
  /** Item 7: lanes the group pauses (lane, chain, group or token pause): their owners cannot unlink until it lifts. */
  pausedOwnerExits: (MultiTokenPoolLaneKey & {
    /** The pool group. */
    poolGroupAddress: string
  })[]
  /** Mints whose slot names a group they left: until that group cuts over, no other group can take them. */
  leftSlots: {
    /** The mint. */
    tokenAddress: string
    /** The group it left. */
    poolGroupAddress: string
    /** Whether that group has cut over (the slot is then released). */
    cutOver: boolean
  }[]
  /** Groups and named policies with more than 24 chains, and their allocation. */
  chainCapacity: {
    /** The pool group. */
    poolGroupAddress: string
    /** The named policy, or `null` for the group. */
    policyId: number | null
    /** Its chains. */
    chains: number
  }[]
  /** Lanes with more than 32 own pools once converted (`TooManyLaneRemotePools`). */
  ownPoolsOverflow: PoolGroupParityLaneItem[]
  /** Per RATE_LIMIT target: its binding, the lanes drawing from it with their mint decimals. */
  decimalsPerTarget: {
    /** The pool group. */
    poolGroupAddress: string
    /** `'group'`, or the named policy. */
    target:
      | 'group'
      | {
          /** The named policy. */
          policyId: number
        }
    /** The bound decimals; `null` when unbound. */
    bound: number | null
    /** The lanes drawing RATE_LIMIT from it. */
    lanes: (MultiTokenPoolLaneKey & {
      /** The mint's decimals. */
      decimals: number
    })[]
    /** Their distinct mint decimals. */
    values: number[]
    /** One value (or no lane): the binding runs right after the records (step 5b). */
    uniform: boolean
  }[]
  /**
   * Groups whose onboarding is frozen until bound (M2): unbound groups on a 2h program; on a 2g
   * program, every group, as the prediction for the upgrade (the reason says "from the upgrade on").
   */
  onboardingFrozen: {
    /** The pool group. */
    poolGroupAddress: string
    /** Why. */
    reason: string
  }[]
  /** Records whose stored lane total differs from the lanes found (`member_lane_count`, `lane_ref_count`). */
  laneTotalDrift: (PoolGroupParityRecordRef & {
    /** The total the record stores. */
    stored: number
    /** The lanes found. */
    found: number
    /** What to do. */
    fix: string
  })[]
  /** Case (iii) lanes on a record with no remote pools (`MigrationNeedsRecordPools`): blockers. */
  emptyRemotePoolRecords: PoolGroupParityLaneItem[]
  /** Case (ii) lanes whose DestOverhead record does not cover the long data they will send (R5). */
  overheadDrift: PoolGroupParityLaneItem[]
  /** Lanes with RATE_LIMIT from a record and no governed FTF override (G1): steps 6-7. */
  ftfRepair: (MultiTokenPoolLaneKey & {
    /** The pool group. */
    poolGroupAddress: string
    /** `'create'` a new override, or `'takeOver'` a standard one (governed and emptied). */
    action: 'create' | 'takeOver'
  })[]
  /**
   * Lanes with RATE_LIMIT from a record whose governed FTF override holds 0 tokens in both FTF
   * buckets: an override right after the G1 repair (`initPoolGroupLaneFtfBuckets`) and before its
   * refill, or one the 2g program governed and emptied. The migration refills the lanes of the
   * repair step ids it planned or was given back, not this list, and warns (`FTF_BUCKET_MISSING`)
   * about every lane of this list no planned reset covers.
   */
  ftfRefill: (MultiTokenPoolLaneKey & {
    /** The pool group. */
    poolGroupAddress: string
  })[]
  /** Lanes that fail closed once at revision 1 (G5: a fee missing, disabled, without gas, 10,000 bps, under 32 bytes). */
  failClosedAfterMigration: (PoolGroupParityLaneItem & {
    /** The program error once migrated. */
    code: string
  })[]
  /** Records whose fee charges 10,000 bps or enables a fee without gas (dormant until 2h reads them). */
  failClosedRecords: (PoolGroupParityRecordRef & {
    /** Why. */
    reason: string
    /** What to do. */
    fix: string
    /** A fix to make before the upgrade, with SDK ≤ mttp/s7. */
    beforeUpgrade?: boolean
  })[]
  /** Pre-2h `Legacy32` records with pools: they can only lose pools, or move to long (G8). */
  legacyRecords: (PoolGroupParityRecordRef & {
    /** The pools (or their count). */
    pools: number
    /** What to do. */
    fix: string
  })[]
  /** Linked lanes at revision 0 (group-driven ones included): step 10's input, a cutover blocker. */
  revisionZeroLanes: (MultiTokenPoolLaneKey & {
    /** The pool group. */
    poolGroupAddress: string
    /** A group-driven lane. */
    groupDriven: boolean
  })[]
  /** Lanes that could not be read (each with why). */
  unreadableLanes: (MultiTokenPoolLaneKey & {
    /** The pool group. */
    poolGroupAddress: string
    /** Why. */
    reason: string
  })[]
  /**
   * The program's allocation for the upgrade (2g only): the ELF bytes its `ProgramData` holds now
   * and, with `newProgramSize`, how much `solana program extend` must add (note 15 recommends
   * 200 KiB, 256 KiB with group 3).
   */
  extend: {
    /** The ELF bytes the `ProgramData` holds now. */
    allocatedBytes: number
    /** The 2h binary size given. */
    newProgramSize?: number
    /** Bytes `solana program extend` must add at least. */
    extendBytes?: number
  } | null
  /** Messages toward this chain the CCIP API reports not executed, for the G1 lanes' tokens (best effort). */
  pendingInboundFtf?: {
    /** Whether the API could be asked. */
    available: boolean
    /** Why not, or what the list leaves out. */
    note: string
    /** The messages. */
    messages: {
      /** The CCIP message id. */
      messageId: string
      /** Its status in the CCIP API. */
      status: string
      /** The source chain. */
      remoteChainSelector: bigint
      /** The mint. */
      tokenAddress: string
    }[]
  }
  /** One line per blocker the lists hold (empty when the migration can run to the cutover). */
  blockers: string[]
}

/** Parameters of `getPoolGroupParityStatus`. */
export type GetPoolGroupParityStatusParams = PoolGroupProgramRef & {
  /** The groups; omitted, every group of the program (`getProgramAccounts` on `Group`). */
  poolGroupAddresses?: string[]
  /** The 2h binary's size in bytes, for the extend size (2g only). */
  newProgramSize?: number
  /** Ask the CCIP API (the chain's `apiClient`) for not-executed messages on the G1 lanes. */
  pendingInboundFtf?: boolean
}

/**
 * Parameters of `migratePoolGroupToParity`: the 2h migration of pool groups after the program
 * upgrade (S8 §2.7.2), and with `cutover` the one-way parity cutover. It never upgrades the program
 * (that is the upgrade authority's `solana program extend` / `deploy`).
 */
export type SolanaMigratePoolGroupToParityParams = MultiTokenPoolPlanOptions &
  PoolGroupProgramRef & {
    /** The groups; omitted, every group of the program (`getProgramAccounts` on `Group`). */
    poolGroupAddresses?: string[]
    /** Run the cutover (step 13) once `postCheck` passes; needs `confirmIrreversible`. Default `false`. */
    cutover?: boolean
    /** Must be `true` with `cutover`: it cannot be undone. */
    confirmIrreversible?: true
    /** Clear the records' legacy flags after the cutover (step 14); defaults to `cutover`. */
    clearLegacyPools?: boolean
    /**
     * The inline limits written for lanes that move to inline RATE_LIMIT (fix-first): `'raw'`
     * (default) keeps the record's amounts the lane follows now, so its effective limit is unchanged;
     * `'scaled'` scales them from the binding's decimals to the mint's (floor; a bucket floored to 0
     * is refused).
     */
    strandedLimits?: 'raw' | 'scaled'
    /** With `'scaled'`: accepts scaled limits above the raw ones the lanes have now (a loosening). */
    confirmLooserStrandedLimits?: true
    /** Skip the refill of the repaired FTF buckets (step 7): FTF transfers then wait for the refill rate. */
    skipBucketReset?: boolean
    /**
     * Lanes per FTF repair step (step 6); defaults to 10. Each step is one transaction and its id
     * names its lanes: pass every landed one back in `landedStepIds` so the refill (step 7) covers
     * them.
     */
    ftfRepairLanesPerTransaction?: number
    /**
     * The decimals of each mixed RATE_LIMIT target, by group address: `group` for the group's
     * records, `policies` by policy id. Required for every mixed target (the plan blocks without
     * it, naming the target and its values); the lanes with other decimals move to inline
     * RATE_LIMIT first.
     */
    bindingDecimals?: Record<
      string,
      {
        /** The group's chain records. */
        group?: number
        /** Named policies, by id. */
        policies?: Record<number, number>
      }
    >
    /** What the migration and the cutover may leave failing closed, listed exactly. */
    acknowledge?: {
      /** G5 lanes migrated anyway (they fail closed once converted); unlisted ones stay at revision 0. */
      failClosedLanes?: MultiTokenPoolLaneKey[]
      /** Per group: what the cutover may leave failing (as `setPoolGroupParityCutover.acknowledge`). */
      cutover?: Record<
        string,
        {
          /** Linked lanes left at revision 0 (they fail `LaneNotMigrated`). */
          revisionZeroLanes?: MultiTokenPoolLaneKey[]
          /** Unbound targets with lanes drawing from them (they fail `RateLimitDecimalsUnbound`). */
          unboundTargets?: (
            | 'group'
            | {
                /** The named policy. */
                policyId: number
              }
          )[]
          /**
           * Lanes the cutover may stop through the membership rules (rule 6: a mint that is not a
           * bound member; rule 7: outside the chain record's subset). The plan computes the
           * cutover's exact list itself (S9d); a lane listed here is resolved (as
           * `resolve.acknowledgeStop`). Its in-flight waits still run before the cutover: only
           * `acknowledgeStoppedLanes` skips them (S9d M4).
           */
          stoppedLanes?: MultiTokenPoolLaneKey[]
        }
      >
    }
    /** The 2h binary's size in bytes, for the pre-flight's extend size (2g only). */
    newProgramSize?: number
    /**
     * The fee tokens step 4b lists while a group's registry holds no list (2h group 3, G6; a
     * version-1 registry): at most 4 mints on 2h (12 on 2i; checked against the program before any step), or `'billing'` (the default: the pool program router's
     * enabled billing tokens). Passed as a list, a stored list that differs is rewritten; an empty
     * list is a value (a warning names what a leave then leaves in the vaults).
     */
    feeTokens?: string[] | 'billing'
    /**
     * Step 5a (Q11): what to do with the lanes the bind or the cutover stops. Without an entry, a
     * hand-linked lane of a non-member (b) or of another group's member (c), a member's standalone
     * lane and a member's lane in another group block the step that stops them, with each owner's
     * fix. Exact lists (a lane the plan does not find is ignored, so a resumed plan stays valid).
     */
    resolve?: {
      /** Hand-linked lanes of the group the group detaches (`detachPoolGroupMemberLanes`, group role). */
      detach?: MultiTokenPoolLaneKey[]
      /** Lanes left in place: they stop at the bind (rules 1, 2) or the cutover (rules 6, 7). */
      acknowledgeStop?: MultiTokenPoolLaneKey[]
    }
    /**
     * Live lanes whose stop (by the bind, a detach or the cutover) the operator accepts without the
     * in-flight waits (the in-flight runbook, Minor 6): messages that then fail are re-executed
     * manually (step 15b). Other live stopped lanes wait for `confirmRemoteOutboundStopped` (or the
     * remote read) and `confirmInFlightDrained`.
     */
    acknowledgeStoppedLanes?: MultiTokenPoolLaneKey[]
    /** Lanes whose remote side the caller attests stopped sending (unreadable remotes only). */
    confirmRemoteOutboundStopped?: MultiTokenPoolLaneKey[]
    /** Lanes whose inbound messages in flight the caller attests drained. */
    confirmInFlightDrained?: MultiTokenPoolLaneKey[]
    /** Solana execution options (`crankPayer` pays the permissionless steps, `lookupTablePayer` the record table). */
    solana?: SolanaMultiTokenPoolPlannerExecutionOptions
    /** Not on Solana. */
    evm?: never
  }
/** Unsigned params of `migratePoolGroupToParity`. */
export type GenerateMigratePoolGroupToParityParams = SolanaMigratePoolGroupToParityParams & {
  /** Fee payer of every transaction. */
  payer: string
  /** The default actor of every step; defaults to `payer`. */
  authority?: string
}
/** Signed params of `migratePoolGroupToParity`. */
export type ExecuteMigratePoolGroupToParityParams = SolanaMigratePoolGroupToParityParams & {
  /** Signs and pays for every step it is the actor of. */
  wallet: unknown
  /** Unused (each op simulates its compute). */
  computeUnits?: number
  /** The default actor; defaults to the wallet. */
  authority?: string
}

// ─── Internal bindings (design addendum §2.3) ───────────────────────────────────────────────

/** @internal */
type SolanaPlannerExecution = PoolGroupBatchOptions &
  Pick<SolanaMultiTokenPoolPlannerExecutionOptions, 'lookupTablePayer' | 'crankPayer'>

/**
 * What Solana plugs into the shared planner shapes (`cct/multi-token-pool-planners.ts`). The X1
 * family map and its mutual-assignability tests pin the flat params against these.
 * @internal
 */
export type SolanaMultiTokenPoolPlannerBindings = {
  extensionKey: 'solana'
  unsignedSigner: { payer: string; authority?: string }
  signedSigner: { wallet: unknown; computeUnits?: number; authority?: string }
  policy: number
  laneExtension: SolanaMultiTokenPoolLaneExtension
  chainValues: {
    remotePool: MultiTokenPoolRemotePool
    poolDataFormat: PoolDataFormat
    tokenTransferFeeConfig: TokenTransferFeeConfig
    allTokens: 'all-members'
  }
  onboarding: {
    target: PoolGroupProgramRef & {
      poolGroupId?: string
      poolGroupAddress?: string
      expectedOwner?: string
    }
    policyField: object
    extension: SolanaPlannerExecution & {
      create?: PoolGroupOnboardingCreate
      laneKind?: 'driven' | 'linked'
      acknowledgeLiveAdmission?: boolean
      feeTokens?: string[] | 'billing'
      acknowledgeStoppedLanes?: MultiTokenPoolLaneKey[]
      confirmRemoteOutboundStopped?: MultiTokenPoolLaneKey[]
      confirmInFlightDrained?: MultiTokenPoolLaneKey[]
    }
    tokenExtension: NonNullable<SolanaMultiTokenPoolOnboardingToken['solana']>
    plan: PoolGroupPlan<PoolGroupOnboardingStepName>
    generated: GeneratePoolGroupPlanResult<PoolGroupOnboardingStepName>
    executed: ExecutePoolGroupPlanResult<PoolGroupOnboardingStepName>
  }
  chainEnablement: {
    target: PoolGroupRef
    policyField: { policy?: number }
    extension: SolanaPlannerExecution & {
      allowedFinality?: FinalityAllowed
      detachFromPoolGroupDefault?: boolean
      acknowledgeLiveAdmission?: boolean
    }
    tokenExtension: object
    plan: PoolGroupPlan<PoolGroupChainEnablementStepName>
    generated: GeneratePoolGroupPlanResult<PoolGroupChainEnablementStepName>
    executed: ExecutePoolGroupPlanResult<PoolGroupChainEnablementStepName>
  }
  tokenRemoval: {
    target: PoolGroupRef
    policyField: object
    extension: SolanaLaneClosureExtension & {
      tokenAddresses?: string[]
      remoteChainSelectors?: bigint[]
    }
    tokenExtension: object
    plan: PoolGroupPlan<PoolGroupLeaveStepName>
    generated: GeneratePoolGroupPlanResult<PoolGroupLeaveStepName>
    executed: ExecutePoolGroupPlanResult<PoolGroupLeaveStepName>
  }
  laneClosure: {
    target: PoolGroupRef
    policyField: object
    extension: SolanaLaneClosureExtension
    tokenExtension: object
    plan: PoolGroupPlan<PoolGroupLeaveStepName>
    generated: GeneratePoolGroupPlanResult<PoolGroupLeaveStepName>
    executed: ExecutePoolGroupPlanResult<PoolGroupLeaveStepName>
  }
  snapshotCheck: CheckPoolGroupSnapshotParams
}

/** The removal's flow fields for one lane (the lane close's extension). @internal */
type SolanaLaneClosureExtension = SolanaPlannerExecution & {
  confirmRemoteOutboundStopped?: MultiTokenPoolLaneKey[]
  confirmInFlightDrained?: MultiTokenPoolLaneKey[]
  mode?: 'leave' | 'deregister'
  confirmOutboundDrained?: MultiTokenPoolLaneKey[]
}
