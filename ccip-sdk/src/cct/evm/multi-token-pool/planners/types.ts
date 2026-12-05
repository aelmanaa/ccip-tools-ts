/**
 * The public types of the three shared planners on EVM (design addendum rev 3, §2.3-2.4): their
 * step tuples, flat params, plan and results, and the EVM bindings the shared generic shapes take.
 *
 * @packageDocumentation
 */

import type { LaneRecordType, TokenTransferFeeConfig } from '../../../../chain.ts'
import type { UnsignedEVMTx } from '../../../../evm/types.ts'
import type {
  EVMMultiTokenPoolLaneExtension,
  MultiTokenPoolChainRemoteToken,
  MultiTokenPoolExecutedStep,
  MultiTokenPoolLaneFinding,
  MultiTokenPoolLaneKey,
  MultiTokenPoolPlan,
  MultiTokenPoolPlanOptions,
  MultiTokenPoolPlanStep,
  MultiTokenPoolRateLimits,
  MultiTokenPoolRemotePool,
  MultiTokenPoolRemoteToken,
  MultiTokenPoolSnapshot,
} from '../../../multi-token-pool.ts'
import type { PolicyName } from '../../pool-config-manager/contracts.ts'
import type { MultiTokenPoolTokenProfile } from '../../pool-config-manager/operations/apply-multi-token-pool-token-profile-updates.ts'
import type { CheckMultiTokenPoolSnapshotParams } from '../../pool-config-manager/operations/check-multi-token-pool-snapshot.ts'
import type {
  InlineRemotePoolConfig,
  MultiTokenPoolDestOverheadConfig,
  MultiTokenPoolFeeConfig,
  MultiTokenPoolSecurityConfig,
} from '../../pool-config-manager/records.ts'
import type { MultiTokenPoolOperationName, PoolConfigManagerGrantableRole } from '../contracts.ts'
import type { MultiTokenPoolFollowUp, MultiTokenPoolWriteImpact } from '../write-operation.ts'

/** Token onboarding steps, in the spec's order (token expansion, spec:1531-1577). */
export const MULTI_TOKEN_POOL_TOKEN_ONBOARDING_STEPS = [
  'pauseNewTokens',
  'grantMintAndBurnRoles',
  'registerAdmin',
  'acceptAdmin',
  'registerProfiles',
  'assignRemotePoolPolicy',
  'assignRateLimitPolicy',
  'assignFeePolicy',
  'assignDestOverheadPolicy',
  'assignSecurityPolicy',
  'setInlineRemotePools',
  'setInlineRateLimits',
  'setInlineFees',
  'setInlineDestOverheads',
  'setInlineSecurity',
  'setInlineConnections',
  'assignConnectionPolicy',
  'addSubsetTokens',
  'setPool',
  'checkLanes',
  'unpauseTokens',
] as const
/** One token onboarding step name. */
export type MultiTokenPoolTokenOnboardingStepName =
  (typeof MULTI_TOKEN_POOL_TOKEN_ONBOARDING_STEPS)[number]

/** Chain enablement steps. */
export const MULTI_TOKEN_POOL_CHAIN_ENABLEMENT_STEPS = [
  'pauseNewChain',
  'configureChainPolicies',
  'addSubsetTokens',
  'setInlineConnections',
  'checkLanes',
  'unpauseNewChain',
] as const
/** One chain enablement step name. */
export type MultiTokenPoolChainEnablementStepName =
  (typeof MULTI_TOKEN_POOL_CHAIN_ENABLEMENT_STEPS)[number]

/** Token removal steps. */
export const MULTI_TOKEN_POOL_TOKEN_REMOVAL_STEPS = [
  'pauseOutbound',
  'stopOutboundBuckets',
  'awaitRemoteOutboundStop',
  'awaitDrain',
  'removeSubsetMemberships',
  'clearConnectionPolicy',
  'removeInlineConnections',
  'clearOtherPolicies',
  'clearLegacySend',
  'removeInlineRecords',
  'deregisterToken',
  'delistToken',
] as const
/** One token removal step name. */
export type MultiTokenPoolTokenRemovalStepName =
  (typeof MULTI_TOKEN_POOL_TOKEN_REMOVAL_STEPS)[number]

/**
 * Lane close steps (design §8.2, spec "Lane close"). `removeAllSubsetMemberships` drops the token
 * from every subset of its connection policy before the clear, including subsets stored while
 * `onlySubsetTokens` is `false` (else the clear reverts `TokenHasConfig`).
 */
export const MULTI_TOKEN_POOL_LANE_CLOSURE_STEPS = [
  'stopOutboundBuckets',
  'awaitRemoteOutboundStop',
  'awaitDrain',
  'moveOtherLanesInline',
  'removeAllSubsetMemberships',
  'clearConnectionPolicy',
  'removeInlineConnection',
  'verifyClosed',
] as const
/** One lane close step name. */
export type MultiTokenPoolLaneClosureStepName = (typeof MULTI_TOKEN_POOL_LANE_CLOSURE_STEPS)[number]

/** PoolConfigManager swap steps (design §8.2). */
export const POOL_CONFIG_MANAGER_REPLACEMENT_STEPS = [
  'authorizeNewPoolConfigManager',
  'grantNewPoolConfigManagerRoles',
  'setPoolConfigManager',
  'awaitOtherPools',
  'removeOldPoolConfigManagerFromStores',
] as const
/** One PoolConfigManager swap step name. */
export type PoolConfigManagerReplacementStepName =
  (typeof POOL_CONFIG_MANAGER_REPLACEMENT_STEPS)[number]

/**
 * Migration steps, phase-indexed (chainlink-ccip `multi-token-pool-spec.md` "Token pool migration",
 * c950d9bc). The threshold fold (`foldLegacyThresholdCCVs`) runs outbound first, waits per lane for
 * the remote side's outbound fold and drain (`p1AwaitThresholdFoldDrain`), then inbound, then clears
 * the threshold (spec prerequisites, "Hook owner"). `p1AwaitRemoteTrust` (design A30) holds the lanes' connection until every remote side's
 * serving pool trusts this multi-token pool (its phase 1 `addRemotePool`): the connection write runs
 * the lane check, which reads that trust. Phase 3 applies per lane by `switchOrder`: `p3First*` on the
 * chain that switched first; `p3SecondDisableLegacyReceive` on the chain that switched second, once
 * the first chain's legacy send is off and drained, keeping every legacy pool's permission.
 */
export const MULTI_TOKEN_POOL_MIGRATION_STEPS = [
  'p1FoldOutboundThresholdCCVs',
  'p1AwaitThresholdFoldDrain',
  'p1FoldInboundThresholdCCVs',
  'p1ClearLegacyThreshold',
  'p1RegisterProfile',
  'p1AssignPolicies',
  'p1SetInlineRemotePool',
  'p1SetInlineRateLimits',
  'p1SetInlineFee',
  'p1SetInlineDestOverhead',
  'p1SetInlineSecurity',
  'p1SetInlineConnection',
  'p1GrantMintAndBurn',
  'p1AuthorizeHooks',
  'p1AddRemoteMultiTokenPoolToLegacy',
  'p1AwaitRemoteTrust',
  'p2CompareCCVs',
  'p2PauseOutbound',
  'p2SecondSwitchRaiseOverhead',
  'p2SecondSwitchLongSend',
  'p2SetPool',
  'p2CheckLanes',
  'p2UnpauseOutbound',
  'p2RevokeLegacyMint',
  'p2RevokeLegacyBurn',
  'p2WithdrawLegacyFees',
  'p3FirstRaiseOverhead',
  'p3FirstDisableLegacySend',
  'p3AwaitLegacyDrain',
  'p3SecondDisableLegacyReceive',
] as const
/** One migration step name. */
export type MultiTokenPoolMigrationStepName = (typeof MULTI_TOKEN_POOL_MIGRATION_STEPS)[number]

/**
 * Stack deployment steps, in run order (design §8.2): the stores, the PCM over them, the pool over
 * the PCM, the providers; the PCM authorized on its stores and the role grants; then the hand-over to
 * `newOwner` (pool and stores two-step, the PCM default admin after its delay) and the deployer's
 * renounces last.
 */
export const MULTI_TOKEN_POOL_STACK_DEPLOYMENT_STEPS = [
  'deployConnectionPolicyStore',
  'deployFeePolicyStore',
  'deploySecurityPolicyStore',
  'deployPoolConfigManager',
  'deployMultiTokenPool',
  'deployMultiTokenPoolProvider',
  'authorizePoolConfigManagerOnStores',
  'grantMultiTokenPoolRoles',
  'transferStackOwnership',
  'acceptStackOwnership',
  'beginDefaultAdminTransfer',
  'acceptDefaultAdminTransfer',
  'renounceDeployerRoles',
] as const
/** A stack deployment step name. */
export type MultiTokenPoolStackDeploymentStepName =
  (typeof MULTI_TOKEN_POOL_STACK_DEPLOYMENT_STEPS)[number]

/**
 * A built step's transaction: an MTTP op's carries its impact (and `snapshot` when sealed); a
 * registry or token op's (`registerAdmin`, `grantMintAndBurnRoles`) is a plain unsigned transaction.
 */
export type MultiTokenPoolPlannerTx = UnsignedEVMTx &
  Partial<MultiTokenPoolWriteImpact> & {
    /** The op's sealed snapshot, for `checkMultiTokenPoolSnapshot`. */
    snapshot?: MultiTokenPoolSnapshot
  }

/** One EVM plan step: an existing E3-E9 op (or a virtual check), with its exact inputs. */
export type EVMMultiTokenPoolPlanStep<Name extends string> = MultiTokenPoolPlanStep<
  Name,
  MultiTokenPoolOperationName | 'checkMultiTokenPoolLane' | 'await'
>

/** A plan on EVM: the remaining steps from chain state, this run's id and the plan's findings. */
export type EVMMultiTokenPoolPlan<Name extends string> = MultiTokenPoolPlan<
  Name,
  MultiTokenPoolOperationName | 'checkMultiTokenPoolLane' | 'await'
> & {
  /** This run's id: pass it, with `landedStepIds`, on every call of one run. */
  runId: string
  /** Ids in `pendingStepHashes` that are no longer in the plan (they landed, or are not needed). */
  vanishedPendingSteps: string[]
  /** Warning findings of the plan (the lane checks' warnings, ignored inputs). */
  findings: MultiTokenPoolLaneFinding[]
}

/**
 * The unsigned result of a planner: every ready step (up to `maxReadySteps`), each with its one
 * transaction built by its op on current chain state with every guard.
 */
export type GenerateMultiTokenPoolPlanResult<Name extends string> = EVMMultiTokenPoolPlan<Name> & {
  /** The ready steps, built. */
  ready: {
    /** The step. */
    step: EVMMultiTokenPoolPlanStep<Name>
    /** Its transaction (with the op's impact, and its `snapshot` when the op seals one). */
    transaction: MultiTokenPoolPlannerTx
  }[]
}

/** A step a planner executed (the `onStep` payload, typed by step name). */
export type ExecutedMultiTokenPoolStep<Name extends string> = MultiTokenPoolExecutedStep &
  EVMMultiTokenPoolPlanStep<Name>

/** The signed result of a planner. Errors carry `context.executedSteps`. */
export type ExecuteMultiTokenPoolPlanResult<Name extends string> = {
  /** This run's id. */
  runId: string
  /** The steps landed, in order. */
  steps: ExecutedMultiTokenPoolStep<Name>[]
  /** Set when the run stopped (a step for another actor, an await, a refused lane). */
  blockedBy?: MultiTokenPoolPlan<Name>['blockedBy']
  /** Warning findings of the plans and of the landed ops. */
  findings: MultiTokenPoolLaneFinding[]
  /** Writes the landed ops made necessary. */
  followUps?: MultiTokenPoolFollowUp[]
}

/** EVM execution options of the shared planners. */
export type EVMMultiTokenPoolPlannerExecutionOptions = {
  /** Tokens per chunked PCM call; defaults to 50. */
  chunkSize?: number
  /** Accept non-empty CCV lists without the default-CCV placeholder. */
  allowDroppingDefaultCCVs?: boolean
  /** Lanes the caller agrees a step closes (the ops' guard). */
  confirmClosing?: MultiTokenPoolLaneKey[]
  /**
   * Lanes whose resolved CCVs, hook or remote token the caller agrees a step changes (the ops'
   * guard, A32): passed to every step's op as given; a planner never sets it itself.
   */
  confirmSecurityChanges?: MultiTokenPoolLaneKey[]
  /**
   * Lanes whose remote side stopped sending and whose earlier messages the caller confirms executed
   * here: an inbound CCV or hook change on them is waived (the ops' guard, A32); passed through.
   */
  confirmInboundDrained?: MultiTokenPoolLaneKey[]
  /**
   * Connected lanes whose new hook the caller agrees gates senders differently from the old one (a
   * different allowlist flag, members, or decision on a stranger; C-4): passed through as given.
   */
  confirmAllowListChanges?: MultiTokenPoolLaneKey[]
}

/**
 * The close attestations of a removal or a lane close, as Solana's: the remote stop and the drain
 * are separate, and neither stands in for the other.
 */
export type EVMMultiTokenPoolCloseAttestations = {
  /**
   * Lanes whose remote side the caller confirms no longer sends toward this chain: paused, stopped
   * or delisted. Accepted only where the SDK cannot read it: a remote family it does not read, a
   * remote pool that answers no CCIP read, or a `getChain` that was given and could not serve the
   * chain. An EVM remote without `getChain` gives `blockedBy` (pass `getChain`); a readable one (a
   * multi-token pool or a standard pool) is read, never attested.
   */
  confirmRemoteOutboundStopped?: MultiTokenPoolLaneKey[]
  /**
   * Lanes whose inbound in-flight messages the caller confirms drained. It attests the drain only,
   * never the remote stop: until each lane is listed, the plan returns `blockedBy` at `awaitDrain`.
   */
  confirmInFlightDrained?: MultiTokenPoolLaneKey[]
}

/** EVM options of `removeMultiTokenPoolToken`: the execution options, and more tokens to batch. */
export type EVMMultiTokenPoolTokenRemovalOptions = EVMMultiTokenPoolPlannerExecutionOptions &
  EVMMultiTokenPoolCloseAttestations & {
    /**
     * More tokens that leave in the same plan, batched with `tokenAddress`: each PCM write is one call
     * per chunk of tokens (`chunkSize`), so the cost is constant in N but for one `setPool` per token.
     */
    tokenAddresses?: string[]
  }

/** A remote pool of a chain-level record: it holds an address only, never legacy pool data. */
export type EVMMultiTokenPoolChainRemotePool = MultiTokenPoolRemotePool & {
  /** Always `false`: a remote pool policy record holds addresses only and always sends long data. */
  allowLegacyPoolData: false
}

/** A chain's fee and destination overheads: a fee policy record has no disabled state. */
export type EVMMultiTokenPoolChainFeeConfig = TokenTransferFeeConfig & {
  /** Always `true`. */
  isEnabled: true
}

/** `remoteChain` on EVM: chain-level records hold addresses only and always send long data. */
export type EVMMultiTokenPoolRemoteChainConfig = {
  /** CCIP selector of the remote chain. */
  remoteChainSelector: bigint
  /** Trusted remote pools; a policy record cannot allow legacy pool data. */
  remotePools: EVMMultiTokenPoolChainRemotePool[]
  /** Chain-level records always send long pool data. */
  poolDataFormat?: 'long'
  /** The four buckets, in local token units. */
  rateLimits: MultiTokenPoolRateLimits
  /** The chain's fee and destination overheads; a fee record has no disabled state. */
  tokenTransferFeeConfig: EVMMultiTokenPoolChainFeeConfig
}

/** Per-chain inline records of one onboarded token. */
export type MultiTokenPoolTokenChainOverrides = {
  /** The chain; it must be in the token's `remoteTokens`. */
  remoteChainSelector: bigint
  /** Inline remote pools. */
  remotePool?: Omit<InlineRemotePoolConfig, 'tokenAddress' | 'remoteChainSelector'>
  /** Inline buckets. */
  rateLimits?: MultiTokenPoolRateLimits
  /** Inline fee record. */
  feeConfig?: MultiTokenPoolFeeConfig
  /** Inline destination overheads. */
  destOverheadConfig?: MultiTokenPoolDestOverheadConfig
  /** Inline CCVs and hook. */
  securityConfig?: MultiTokenPoolSecurityConfig
}

/** The EVM block of one onboarded token: its profile and its own records. */
export type EVMMultiTokenPoolOnboardingTokenOptions = Omit<
  MultiTokenPoolTokenProfile,
  'tokenAddress'
> & {
  /** Per-type overrides of `policy`. */
  policies?: Partial<Record<LaneRecordType, PolicyName>>
  /** Per-token inline records; each chain must be in `remoteTokens`. */
  chains?: MultiTokenPoolTokenChainOverrides[]
  /** Registry module for `registerAdmin`, when the token is not yet registered. */
  registryModule?: string
}

/** One token of `onboardMultiTokenPoolTokens` (EVM). */
export type OnboardMultiTokenPoolTokensToken = {
  /** The token. */
  tokenAddress: string
  /** Exact lane set: every chain the connection policy opens to this token must be listed. */
  remoteTokens: MultiTokenPoolRemoteToken[]
  /** For every record type; `evm.policies` overrides per type; types not set keep their assignment. */
  policy?: PolicyName
  /** The token's profile and own records. */
  evm: EVMMultiTokenPoolOnboardingTokenOptions
  /** Solana only. */
  solana?: never
}

/** Parameters of `onboardMultiTokenPoolTokens` (EVM). */
export type OnboardMultiTokenPoolTokensParams = MultiTokenPoolPlanOptions & {
  /** The multi-token pool. */
  poolAddress: string
  /** Router or TAR, for `registerAdmin` and `setPool`. */
  registryAddress: string
  /** The tokens. */
  tokens: OnboardMultiTokenPoolTokensToken[]
  /** Defaults to `false`. Lifts the new-token pause only when this run's pause step landed. */
  unpause?: boolean
  /** Lowest resolved `destGasOverhead` the lane checks accept, toward EVM destinations only. */
  minDestGasOverhead?: number
  /** Highest resolved transfer fee the lane checks accept, in bps. */
  maxTransferFeeBps?: number
  /** EVM execution options. */
  evm?: EVMMultiTokenPoolPlannerExecutionOptions
  /** Solana only. */
  solana?: never
  /** The default actor (unsigned path). */
  sender?: string
}

/** The EVM block of `enableMultiTokenPoolChain`. */
export type EVMEnableMultiTokenPoolChainOptions = EVMMultiTokenPoolPlannerExecutionOptions & {
  /** Decimals of the rate limit policy record; refused when the policy's record fixed others. */
  rateLimitDecimals: number
  /** Per-type policy names; defaults to `policy`. */
  policies?: Partial<
    Record<'remotePool' | 'rateLimit' | 'fee' | 'destOverhead' | 'security', PolicyName>
  >
  /** The chain's CCVs and hook; defaults to the ramps' default CCVs and no hook. */
  securityConfig?: MultiTokenPoolSecurityConfig
  /**
   * The connection policy's remote token address provider: an address, `null` for none, or
   * `'stack-same-address'` for the pool's stack's `SameAddressRemoteTokenAddressProvider`.
   */
  remoteTokenAddressProvider?: string | null
}

/** Parameters of `enableMultiTokenPoolChain` (EVM). */
export type EnableMultiTokenPoolChainParams = MultiTokenPoolPlanOptions & {
  /** The multi-token pool. */
  poolAddress: string
  /** The named policy that stores this chain's values. Required on EVM. */
  policy: PolicyName
  /** The chain's shared values. */
  remoteChain: EVMMultiTokenPoolRemoteChainConfig
  /** `'all-policy-tokens'`: every token assigned to `policy`'s connection type, now and later. */
  tokenAddresses: string[] | 'all-policy-tokens'
  /** Counterparts on this chain, for admitted tokens only. */
  remoteTokens?: MultiTokenPoolChainRemoteToken[]
  /** Defaults to `false`. Lifts the new-chain pause only when this run's pause step landed. */
  unpause?: boolean
  /** Lowest resolved `destGasOverhead` the lane checks accept, toward EVM destinations only. */
  minDestGasOverhead?: number
  /** Highest resolved transfer fee the lane checks accept, in bps. */
  maxTransferFeeBps?: number
  /** EVM options. */
  evm: EVMEnableMultiTokenPoolChainOptions
  /** Solana only. */
  solana?: never
  /** The default actor (unsigned path). */
  sender?: string
}

/** Parameters of `removeMultiTokenPoolToken` (EVM). Destructive. */
export type RemoveMultiTokenPoolTokenParams = MultiTokenPoolPlanOptions & {
  /** The multi-token pool. */
  poolAddress: string
  /** TAR or Router; with it the last step delists the token (`setPool` to zero). */
  registryAddress?: string
  /** The token (with `evm.tokenAddresses`, the first of them). */
  tokenAddress: string
  /** Lowest resolved `destGasOverhead` the lane checks accept, toward EVM destinations only. */
  minDestGasOverhead?: number
  /** Highest resolved transfer fee the lane checks accept, in bps. */
  maxTransferFeeBps?: number
  /** EVM options: execution, and more tokens to batch. */
  evm?: EVMMultiTokenPoolTokenRemovalOptions
  /** Solana only. */
  solana?: never
  /** The default actor (unsigned path). */
  sender?: string
}

/**
 * Parameters of `closeMultiTokenPoolLane` (EVM, one token on one chain). Destructive: the lane
 * closes for good; the token's other lanes stay open. The await steps give `blockedBy` until the
 * remote side stops sending and the messages in flight drain (`evm.confirmClosing`).
 */
export type CloseMultiTokenPoolLaneParams = MultiTokenPoolPlanOptions & {
  /** The multi-token pool. */
  poolAddress: string
  /** The token. */
  tokenAddress: string
  /** The remote chain whose lane closes. */
  remoteChainSelector: bigint
  /** Lowest resolved `destGasOverhead` the lane checks accept, toward EVM destinations only. */
  minDestGasOverhead?: number
  /** Highest resolved transfer fee the lane checks accept, in bps. */
  maxTransferFeeBps?: number
  /** EVM execution options and the close attestations (the remote stop and the drain, apart). */
  evm?: EVMMultiTokenPoolPlannerExecutionOptions & EVMMultiTokenPoolCloseAttestations
  /** Solana only. */
  solana?: never
  /** The default actor (unsigned path). */
  sender?: string
}

/** One role grant on the new PoolConfigManager of a swap. */
export type PoolConfigManagerReplacementGrant = {
  /** The role; `DEFAULT_ADMIN_ROLE` moves only by the two-step admin transfer. */
  role: PoolConfigManagerGrantableRole
  /** The account. */
  account: string
}

/** The roles of a swap: explicit grants. */
export type PoolConfigManagerReplacementGrants = {
  /** Each role to grant on the new PCM. */
  grants: PoolConfigManagerReplacementGrant[]
}

/** The roles of a swap: a copy of the old PCM's holders, reviewed. */
export type PoolConfigManagerReplacementCopy = {
  /** Copy every holder of the old PCM's grantable roles. */
  copyFrom: 'old-pool-config-manager'
  /** Holders not copied (a compromised or departed one); required, so the copy is reviewed. */
  excludeAccounts: string[]
  /** The old PCM's deployment block, when the RPC cannot find it (the scan must be complete). */
  fromBlock?: number
}

/**
 * Parameters of `replacePoolConfigManager` (EVM). The old PCM is de-authorized on its stores only
 * when no other pool calls it (`awaitOtherPools` gives `blockedBy` until then). A new PCM over other
 * stores starts with none of the configuration: refused while the pool serves lanes.
 */
export type ReplacePoolConfigManagerParams = MultiTokenPoolPlanOptions & {
  /** The multi-token pool. */
  poolAddress: string
  /** The PoolConfigManager the pool will call. */
  newPoolConfigManager: string
  /**
   * Roles on the new PCM. Nothing carries over by itself: a swap is the usual answer to a
   * compromised or departed role holder. List the grants, or copy the old holders with an exclude
   * list (refused unless the role scan is complete); the grant steps show each one.
   */
  roles: PoolConfigManagerReplacementGrants | PoolConfigManagerReplacementCopy
  /**
   * The replaced PoolConfigManager, on calls after the switch landed (the pool then names the new
   * one); the plan's steps name it in their inputs (`oldPoolConfigManager`).
   */
  previousPoolConfigManager?: string
  /** Lowest resolved `destGasOverhead` the lane checks accept, toward EVM destinations only. */
  minDestGasOverhead?: number
  /** Highest resolved transfer fee the lane checks accept, in bps. */
  maxTransferFeeBps?: number
  /** Solana only. */
  solana?: never
  /** The default actor (unsigned path). */
  sender?: string
}

/** Where a migrated lane takes a record type from. Required: nothing is copied silently. */
export type MultiTokenPoolMigrationRecordSource<T> =
  | 'copy-legacy'
  | {
      /** A policy of this record type. */
      policy: PolicyName
    }
  | {
      /** The same inline record on every migrated lane. */
      inline: T
    }

/** One remote multi-token pool of a migration. */
export type MultiTokenPoolMigrationRemote = {
  /** The remote chain. */
  remoteChainSelector: bigint
  /** The multi-token pool the token moves to there. */
  remoteMultiTokenPool: string
  /** Which side of this lane switches its registry first (the spec's switch order). */
  switchOrder: 'first' | 'second'
}

/** The EVM options of a migration: execution, and what the caller attests where the SDK cannot read. */
export type EVMMultiTokenPoolMigrationOptions = EVMMultiTokenPoolPlannerExecutionOptions & {
  /**
   * Remote chains whose side the caller confirms trusts this chain's multi-token pool (its phase 1):
   * only where the SDK cannot read it (a family it does not read, a `getChain` that failed); a side
   * it reads is refused here.
   */
  confirmRemoteReady?: bigint[]
  /**
   * Remote chains whose registry the caller confirms names their multi-token pool (they switched):
   * only where the SDK cannot read it. It lets this chain switch second, and the lanes go long
   * (phase 3); until then a switched chain's plan says so instead of ending empty.
   */
  confirmRemoteSwitched?: bigint[]
  /**
   * Chains (any legacy lane) whose gas budget toward this chain the caller confirms covers the
   * multi-token pool's release (`destGasOverhead` at least the A27 floor): only where the SDK cannot
   * read it.
   */
  confirmRemoteGasBudget?: bigint[]
  /**
   * Remote chains whose legacy-format messages for this token, sent by their multi-token pool, the
   * caller confirms executed here (phase 3, the second switcher's legacy receive goes off).
   */
  confirmLegacyDrained?: bigint[]
  /**
   * Chains (any legacy lane) whose side folded its outbound threshold CCVs and whose messages sent
   * before that the caller confirms executed here: the inbound fold of that lane waits for it.
   */
  confirmThresholdFoldDrained?: bigint[]
  /**
   * Chains (any legacy lane) whose side the caller attests requests this chain's threshold CCVs for
   * every amount, where the SDK cannot prove it from chain (E11 re-check N-B1). A legacy 2.0 remote
   * needs it unless its hooks logged the former threshold list recently (`CCVConfigUpdated`, about
   * the last 50,000 blocks): its hooks refuse a base list that repeats a threshold CCV
   * (`_assertNoDuplicatedBetweenLists`), so a folded side reads the same as one whose threshold was
   * cleared without folding. Only with `confirmThresholdFoldDrained` for the same chain.
   */
  confirmRemoteThresholdFolded?: bigint[]
}

/**
 * Parameters of `migrateTokenPoolToMultiTokenPool` (EVM; one burn-and-mint token on this chain).
 * Each call plans from chain state where the migration stands: phase 1 while the registry names the
 * legacy pool, the switch, then phase 3 per lane.
 */
export type MigrateTokenPoolToMultiTokenPoolParams = MultiTokenPoolPlanOptions & {
  /** The token's legacy single-token pool (1.5.1 or later). */
  legacyPoolAddress: string
  /** The multi-token pool the token moves to. */
  poolAddress: string
  /** The token. */
  tokenAddress: string
  /** TAR or Router. */
  registryAddress: string
  /** The remote multi-token pools, with the switch order of each lane. */
  remotes: MultiTokenPoolMigrationRemote[]
  /** Where each record type comes from. */
  records: {
    /** Buckets. */
    rateLimit: MultiTokenPoolMigrationRecordSource<MultiTokenPoolRateLimits>
    /** Fees. */
    fee: MultiTokenPoolMigrationRecordSource<MultiTokenPoolFeeConfig>
    /** Destination overheads (the bytes follow the data each lane sends). */
    /**
     * Measured on the destination: the legacy pool's gas does not cover the multi-token pool's release,
     * so `'copy-legacy'` is refused.
     */
    destOverhead: Exclude<
      MultiTokenPoolMigrationRecordSource<MultiTokenPoolDestOverheadConfig>,
      'copy-legacy'
    >
    /** CCVs and hook. */
    security: MultiTokenPoolMigrationRecordSource<MultiTokenPoolSecurityConfig>
  }
  /** Fold the legacy hooks' threshold CCVs into its base lists (changes the live legacy pool). Required. */
  foldLegacyThresholdCCVs: boolean
  /** The legacy pool's fees to withdraw after the switch (a 2.0 pool). */
  legacyFees?: {
    /** Fee tokens to withdraw. */
    feeTokens: string[]
    /** Their recipient. */
    recipient: string
  }
  /** A `MultiTokenPoolHooks` deployed for a pre-2.0 pool's allowlist (its security hook). */
  hooks?: string
  /** Lowest resolved `destGasOverhead` the lane checks accept, toward EVM destinations only. */
  minDestGasOverhead?: number
  /** Highest resolved transfer fee the lane checks accept, in bps. */
  maxTransferFeeBps?: number
  /** EVM options. */
  evm?: EVMMultiTokenPoolMigrationOptions
  /** Solana only. */
  solana?: never
  /** The default actor (unsigned path). */
  sender?: string
}

/** EVM chain-level value types: what EVM refuses, the types refuse too. @internal */
type EVMChainValues = {
  remotePool: MultiTokenPoolRemotePool & { allowLegacyPoolData: false }
  poolDataFormat: 'long'
  tokenTransferFeeConfig: TokenTransferFeeConfig & { isEnabled: true }
  allTokens: 'all-policy-tokens'
}

/** What EVM plugs into the shared planner shapes (addendum §2.3). @internal */
export type EVMMultiTokenPoolPlannerBindings = {
  extensionKey: 'evm'
  unsignedSigner: { sender?: string }
  signedSigner: { wallet: unknown }
  policy: PolicyName
  chainValues: EVMChainValues
  laneExtension: EVMMultiTokenPoolLaneExtension
  onboarding: {
    target: { poolAddress: string; registryAddress: string }
    policyField: {}
    extension: EVMMultiTokenPoolPlannerExecutionOptions
    tokenExtension: EVMMultiTokenPoolOnboardingTokenOptions
    plan: EVMMultiTokenPoolPlan<MultiTokenPoolTokenOnboardingStepName>
    generated: GenerateMultiTokenPoolPlanResult<MultiTokenPoolTokenOnboardingStepName>
    executed: ExecuteMultiTokenPoolPlanResult<MultiTokenPoolTokenOnboardingStepName>
  }
  chainEnablement: {
    target: { poolAddress: string }
    policyField: { policy: PolicyName }
    extension: EVMEnableMultiTokenPoolChainOptions
    tokenExtension: {}
    plan: EVMMultiTokenPoolPlan<MultiTokenPoolChainEnablementStepName>
    generated: GenerateMultiTokenPoolPlanResult<MultiTokenPoolChainEnablementStepName>
    executed: ExecuteMultiTokenPoolPlanResult<MultiTokenPoolChainEnablementStepName>
  }
  tokenRemoval: {
    target: { poolAddress: string; registryAddress?: string }
    policyField: {}
    extension: EVMMultiTokenPoolTokenRemovalOptions
    tokenExtension: {}
    plan: EVMMultiTokenPoolPlan<MultiTokenPoolTokenRemovalStepName>
    generated: GenerateMultiTokenPoolPlanResult<MultiTokenPoolTokenRemovalStepName>
    executed: ExecuteMultiTokenPoolPlanResult<MultiTokenPoolTokenRemovalStepName>
  }
  laneClosure: {
    target: { poolAddress: string }
    policyField: {}
    extension: EVMMultiTokenPoolPlannerExecutionOptions & EVMMultiTokenPoolCloseAttestations
    tokenExtension: {}
    plan: EVMMultiTokenPoolPlan<MultiTokenPoolLaneClosureStepName>
    generated: GenerateMultiTokenPoolPlanResult<MultiTokenPoolLaneClosureStepName>
    executed: ExecuteMultiTokenPoolPlanResult<MultiTokenPoolLaneClosureStepName>
  }
  snapshotCheck: CheckMultiTokenPoolSnapshotParams
}

/** The addresses of a stack, each once known. */
export type MultiTokenPoolStackAddresses = {
  /** The connection policy store. */
  connectionPolicyStore?: string
  /** The fee policy store. */
  feePolicyStore?: string
  /** The security policy store. */
  securityPolicyStore?: string
  /** The PoolConfigManager. */
  poolConfigManager?: string
  /** The multi-token pool. */
  pool?: string
  /** The providers, by type. */
  providers?: {
    /** The provider's contract type. */
    type: string
    /** Its address. */
    address: string
  }[]
}

/** A provider the stack deploys. */
export type MultiTokenPoolStackProvider =
  | 'SameAddressRemoteTokenAddressProvider'
  | {
      /** A UID provider. */
      type: 'FactoryTokenWithUIDPoolDataProvider'
      /** Its token factory. */
      tokenFactory: string
    }

/**
 * Parameters of `deployMultiTokenPoolStack` (design §8.2). A run builds on what it deploys; a later
 * call resumes from `deployed` (each anchor checked against its type, its wiring and this request),
 * or, with `resume`, from the deployer's recent CREATE addresses held to the same checks.
 */
export type DeployMultiTokenPoolStackParams = MultiTokenPoolPlanOptions & {
  /** The Router the pool and the PCM are wired to. */
  router: string
  /** Defaults to the Router's TokenAdminRegistry. */
  tokenAdminRegistry?: string
  /** Defaults to the Router's RMN proxy. */
  rmnProxy?: string
  /** Providers to deploy beside the stack. */
  providers?: MultiTokenPoolStackProvider[]
  /** PCM roles to grant (not `DEFAULT_ADMIN_ROLE`, which moves with `newOwner`). */
  roleGrants?: {
    /** The role. */
    role: PoolConfigManagerGrantableRole
    /** The account it goes to. */
    account: string
  }[]
  /**
   * Final owner of the pool and the stores, and the PCM default admin. The accept steps are that
   * actor's (`blockedBy` when it is not the wallet). Once the admin transfer is scheduled, its accept
   * carries `notBefore`; before that time a block holds it (and the renounces after it). The deployer
   * renounces every PCM role it holds at the end.
   */
  newOwner?: string
  /**
   * Addresses already deployed: each is checked against its type, the vendored code, its wiring and
   * this request, and refused on a mismatch.
   */
  deployed?: MultiTokenPoolStackAddresses
  /**
   * Resume from the deployer's recent CREATE addresses (`nonceWindow`), for a call that has neither
   * `deployed` nor the run's own deploys: only contracts that match this request (its Router, RMN
   * proxy, TokenAdminRegistry, provider factory) and still belong to the deployer or `newOwner` are
   * adopted, and two of a type are refused (pass `deployed`). Default `false`: a new stack.
   */
  resume?: boolean
  /**
   * CREATE nonces back from the current one to search with `resume`; defaults to 64 (1-1024). A
   * contract deployed further back is not seen, so a stack begun more than `nonceWindow` transactions
   * ago is deployed anew: pass its addresses in `deployed`, or a larger window.
   */
  nonceWindow?: number
  /**
   * The deployer, whose CREATE addresses are searched and whose PCM roles are renounced; defaults to
   * the run's actor. Pass it when another actor runs the plan (`newOwner` landing its accepts).
   */
  deployer?: string
  /** The deployer: required to plan (the stack is discovered from its CREATE addresses). */
  sender?: string
}

/**
 * Data provider change steps, in run order (A24, A31): this token's outbound paused where a peer's
 * provider refuses what it will send, the provider set (peers' stops and drains confirmed first), the
 * strict lane check, and this run's unpause.
 */
export const MULTI_TOKEN_POOL_DATA_PROVIDER_STEPS = [
  'pauseOutbound',
  'setProvider',
  'checkLanes',
  'unpauseOutbound',
] as const
/** A data provider change step name. */
export type MultiTokenPoolDataProviderStepName =
  (typeof MULTI_TOKEN_POOL_DATA_PROVIDER_STEPS)[number]

/**
 * Parameters of `setMultiTokenPoolTokenDataProvider` (A24, A31): one registered token's additional
 * pool data provider, changed lane by lane against each peer's provider (read through `getChain`).
 */
export type SetMultiTokenPoolTokenDataProviderParams = MultiTokenPoolPlanOptions & {
  /** The multi-token pool. */
  poolAddress: string
  /** The registered token. */
  tokenAddress: string
  /** The new provider, or `null` to remove it. */
  provider: string | null
  /** Lift this run's outbound pause once every lane checks clean (default `true`). */
  unpause?: boolean
  /** EVM options. */
  evm?: {
    /**
     * Lanes whose in-flight inbound messages the caller confirms drained: required on every lane
     * whose validation the change affects, before the set.
     */
    confirmInFlightDrained?: MultiTokenPoolLaneKey[]
    /**
     * Remote chains whose gas budget toward this chain the SDK cannot read, which the caller attests
     * covers the release with the provider validating (P1 review minor 7, as the migration's).
     */
    confirmRemoteGasBudget?: bigint[]
  }
  /** Not taken on EVM. */
  solana?: never
  /** The PCM role holder. */
  sender?: string
}
