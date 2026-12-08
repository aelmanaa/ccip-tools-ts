/**
 * EVM Cross-Chain Token (CCT) admin operations.
 * {@link EVMTokenManager} wraps an {@link EVMChain}: build with
 * `generateUnsigned<Op>` (sender in opts), then `<op>` with `wallet` in opts.
 *
 * @packageDocumentation
 */

import type { JsonRpcApiProvider } from 'ethers'

import type { ChainContext } from '../../chain.ts'
import { EVMChain } from '../../evm/index.ts'
import type { UnsignedEVMTx } from '../../evm/types.ts'
import { ChainFamily } from '../../networks.ts'
import type {
  EVMCheckMultiTokenPoolLaneParams,
  EVMGetMultiTokenPoolTransferQuoteParams,
  EVMMultiTokenPoolLaneParams,
  MultiTokenPoolLane,
  MultiTokenPoolLaneCheckResult,
  MultiTokenPoolSnapshotCheck,
  MultiTokenPoolTransferQuote,
} from '../multi-token-pool.ts'
import type { TransactionResult } from '../operation.ts'
import { TokenManager } from '../token-manager.ts'
import {
  type ApplyCCVConfigUpdatesParams,
  type DeployAdvancedPoolHooksParams,
  type GetAllAdvancedPoolHooksAuthorizedCallersParams,
  type GetAllAdvancedPoolHooksAuthorizedCallersResult,
  type GetAllCCVConfigsParams,
  type GetAllCCVConfigsResult,
  type GetCCVConfigParams,
  type GetCCVConfigResult,
  type GetPolicyEngineParams,
  type GetPolicyEngineResult,
  type GetRequiredCCVsParams,
  type GetRequiredCCVsResult,
  type GetThresholdAmountParams,
  type GetThresholdAmountResult,
  type SetPolicyEngineParams,
  type SetThresholdAmountParams,
  type UpdateAdvancedPoolHooksAuthorizedCallersParams,
  ApplyCCVConfigUpdates,
  DeployAdvancedPoolHooks,
  GetAllAdvancedPoolHooksAuthorizedCallers,
  GetAllCCVConfigs,
  GetCCVConfig,
  GetPolicyEngine,
  GetRequiredCCVs,
  GetThresholdAmount,
  SetPolicyEngine,
  SetThresholdAmount,
  UpdateAdvancedPoolHooksAuthorizedCallers,
} from './advanced-pool-hooks/operations/index.ts'
import {
  type AcceptLockboxOwnershipParams,
  type DeployLockboxParams,
  type DepositToLockboxParams,
  type GetAllLockboxAuthorizedCallersParams,
  type GetAllLockboxAuthorizedCallersResult,
  type TransferLockboxOwnershipParams,
  type UpdateLockboxAuthorizedCallersParams,
  type WithdrawFromLockboxParams,
  AcceptLockboxOwnership,
  DeployLockbox,
  DepositToLockbox,
  GetAllLockboxAuthorizedCallers,
  TransferLockboxOwnership,
  UpdateLockboxAuthorizedCallers,
  WithdrawFromLockbox,
} from './lockbox/operations/index.ts'
import {
  type ApplyMultiTokenPoolHooksAllowlistUpdatesParams,
  type DeployMultiTokenPoolHooksParams,
  type GetMultiTokenPoolHooksStateParams,
  type GetMultiTokenPoolHooksStateResult,
  type SetMultiTokenPoolHooksBlocklistParams,
  type SetMultiTokenPoolHooksPolicyEngineParams,
  type UpdateMultiTokenPoolHooksAuthorizedCallersParams,
  ApplyMultiTokenPoolHooksAllowlistUpdates,
  DeployMultiTokenPoolHooks,
  GetMultiTokenPoolHooksState,
  SetMultiTokenPoolHooksBlocklist,
  SetMultiTokenPoolHooksPolicyEngine,
  UpdateMultiTokenPoolHooksAuthorizedCallers,
} from './multi-token-pool-hooks/operations/index.ts'
import {
  type DeployMultiTokenPoolProviderParams,
  type GetMultiTokenPoolProviderParams,
  type GetMultiTokenPoolProviderResult,
  DeployMultiTokenPoolProvider,
  GetMultiTokenPoolProvider,
} from './multi-token-pool-providers/operations/index.ts'
import {
  type AcceptMultiTokenPoolHooksOwnershipParams,
  type AcceptMultiTokenPoolOwnershipParams,
  type AcceptPolicyStoreOwnershipParams,
  type DeployMultiTokenPoolParams,
  type GetMultiTokenPoolStackResult,
  type GetMultiTokenPoolStateResult,
  type MultiTokenPoolReadParams,
  type MultiTokenPoolStackFinding,
  type SetMultiTokenPoolRouterParams,
  type SetPoolConfigManagerParams,
  type TransferMultiTokenPoolHooksOwnershipParams,
  type TransferMultiTokenPoolOwnershipParams,
  type TransferPolicyStoreOwnershipParams,
  AcceptMultiTokenPoolHooksOwnership,
  AcceptMultiTokenPoolOwnership,
  AcceptPolicyStoreOwnership,
  DeployMultiTokenPool,
  GetMultiTokenPoolStack,
  GetMultiTokenPoolState,
  GetMultiTokenPoolTransferQuote,
  IsMultiTokenPool,
  SetMultiTokenPoolRouter,
  SetPoolConfigManager,
  TransferMultiTokenPoolHooksOwnership,
  TransferMultiTokenPoolOwnership,
  TransferPolicyStoreOwnership,
} from './multi-token-pool/operations/index.ts'
import {
  type CloseMultiTokenPoolLaneParams,
  type DeployMultiTokenPoolStackParams,
  type EVMMultiTokenPoolPlan,
  type EnableMultiTokenPoolChainParams,
  type ExecuteMultiTokenPoolPlanResult,
  type GenerateMultiTokenPoolPlanResult,
  type MigrateTokenPoolToMultiTokenPoolParams,
  type MultiTokenPoolChainEnablementStepName,
  type MultiTokenPoolDataProviderStepName,
  type MultiTokenPoolLaneClosureStepName,
  type MultiTokenPoolMigrationStepName,
  type MultiTokenPoolStackAddresses,
  type MultiTokenPoolStackDeploymentStepName,
  type MultiTokenPoolTokenOnboardingStepName,
  type MultiTokenPoolTokenRemovalStepName,
  type OnboardMultiTokenPoolTokensParams,
  type PoolConfigManagerReplacementStepName,
  type RemoveMultiTokenPoolTokenParams,
  type ReplacePoolConfigManagerParams,
  type SetMultiTokenPoolTokenDataProviderParams,
  EVM_MULTI_TOKEN_POOL_PLANNERS,
  EVM_ONLY_MULTI_TOKEN_POOL_PLANNERS,
} from './multi-token-pool/planners/index.ts'
import type {
  MultiTokenPoolUnsealedTransactionResult,
  MultiTokenPoolUnsealedUnsignedTx,
} from './multi-token-pool/write-operation.ts'
import type { DeployResult, EVMExecuteParams } from './operation.ts'
import {
  type DeployPolicyStoreParams,
  type GetPolicyStoreStateParams,
  type GetPolicyStoreStateResult,
  type UpdatePolicyStoreAuthorizedCallersParams,
  DeployPolicyStore,
  GetPolicyStoreState,
  UpdatePolicyStoreAuthorizedCallers,
} from './policy-store/operations/index.ts'
import type { PoolConfigManagerTarget } from './pool-config-manager/contracts.ts'
import {
  type AcceptMultiTokenPoolDefaultAdminTransferParams,
  type ApplyMultiTokenPoolConnectionPolicyConfigUpdatesParams,
  type ApplyMultiTokenPoolDestOverheadPolicyConfigUpdatesParams,
  type ApplyMultiTokenPoolFeePolicyConfigUpdatesParams,
  type ApplyMultiTokenPoolInlineConnectionConfigUpdatesParams,
  type ApplyMultiTokenPoolInlineDestOverheadConfigUpdatesParams,
  type ApplyMultiTokenPoolInlineFeeConfigUpdatesParams,
  type ApplyMultiTokenPoolInlineRateLimitBucketUpdatesParams,
  type ApplyMultiTokenPoolInlineRateLimitConfigUpdatesParams,
  type ApplyMultiTokenPoolInlineRemotePoolConfigUpdatesParams,
  type ApplyMultiTokenPoolInlineSecurityConfigUpdatesParams,
  type ApplyMultiTokenPoolRateLimitPolicyBucketUpdatesParams,
  type ApplyMultiTokenPoolRateLimitPolicyConfigUpdatesParams,
  type ApplyMultiTokenPoolRemotePoolPolicyConfigUpdatesParams,
  type ApplyMultiTokenPoolRemoteTokenAddressProviderUpdatesParams,
  type ApplyMultiTokenPoolSecurityPolicyConfigUpdatesParams,
  type ApplyMultiTokenPoolSubsetTokenUpdatesParams,
  type ApplyMultiTokenPoolTokenPolicyUpdatesParams,
  type ApplyMultiTokenPoolTokenProfileUpdatesParams,
  type BeginMultiTokenPoolDefaultAdminTransferParams,
  type CancelMultiTokenPoolDefaultAdminTransferParams,
  type ChangeMultiTokenPoolDefaultAdminDelayParams,
  type CheckMultiTokenPoolSnapshotParams,
  type DeployPoolConfigManagerParams,
  type FindMultiTokenPoolRemotePoolTrustParams,
  type FindMultiTokenPoolRemotePoolTrustResult,
  type GetMultiTokenPoolChainPausesParams,
  type GetMultiTokenPoolChainPausesResult,
  type GetMultiTokenPoolConfiguredTokensParams,
  type GetMultiTokenPoolConfiguredTokensResult,
  type GetMultiTokenPoolConnectionPolicyResult,
  type GetMultiTokenPoolDestOverheadPolicyResult,
  type GetMultiTokenPoolFeePolicyResult,
  type GetMultiTokenPoolInlineConfigsParams,
  type GetMultiTokenPoolInlineConfigsResult,
  type GetMultiTokenPoolLaneBatchParams,
  type GetMultiTokenPoolLaneConnectionsResult,
  type GetMultiTokenPoolLaneFeesParams,
  type GetMultiTokenPoolLaneFeesResult,
  type GetMultiTokenPoolLaneRateLimiterStatesResult,
  type GetMultiTokenPoolLaneRecordLevelsResult,
  type GetMultiTokenPoolLaneTokenTransferFeeConfigsResult,
  type GetMultiTokenPoolLaneVerificationsResult,
  type GetMultiTokenPoolPolicyNamesResult,
  type GetMultiTokenPoolPolicyParams,
  type GetMultiTokenPoolRateLimitPolicyResult,
  type GetMultiTokenPoolRemotePoolPolicyResult,
  type GetMultiTokenPoolRoleHoldersParams,
  type GetMultiTokenPoolRoleHoldersResult,
  type GetMultiTokenPoolRolesParams,
  type GetMultiTokenPoolRolesResult,
  type GetMultiTokenPoolSecurityPolicyResult,
  type GetMultiTokenPoolSubsetTokensParams,
  type GetMultiTokenPoolSubsetTokensResult,
  type GetMultiTokenPoolTokenConfigsParams,
  type GetMultiTokenPoolTokenProfilesParams,
  type GetMultiTokenPoolTokenProfilesResult,
  type GetPoolConfigManagerStateResult,
  type GrantMultiTokenPoolRoleParams,
  type LiftMultiTokenPoolLaneStopsParams,
  type MultiTokenPoolTokenConfig,
  type PauseMultiTokenPoolChainsParams,
  type PauseMultiTokenPoolGloballyParams,
  type PauseMultiTokenPoolTokensParams,
  type RenounceMultiTokenPoolDefaultAdminParams,
  type RenounceMultiTokenPoolRoleParams,
  type RevokeMultiTokenPoolRoleParams,
  type RollbackMultiTokenPoolDefaultAdminDelayParams,
  type StopMultiTokenPoolLanesParams,
  type UnpauseMultiTokenPoolChainsParams,
  type UnpauseMultiTokenPoolGloballyParams,
  type UnpauseMultiTokenPoolTokensParams,
  type WithdrawMultiTokenPoolFeeTokensParams,
  type WithdrawMultiTokenPoolFeeTokensResult,
  AcceptMultiTokenPoolDefaultAdminTransfer,
  ApplyMultiTokenPoolConnectionPolicyConfigUpdates,
  ApplyMultiTokenPoolDestOverheadPolicyConfigUpdates,
  ApplyMultiTokenPoolFeePolicyConfigUpdates,
  ApplyMultiTokenPoolInlineConnectionConfigUpdates,
  ApplyMultiTokenPoolInlineDestOverheadConfigUpdates,
  ApplyMultiTokenPoolInlineFeeConfigUpdates,
  ApplyMultiTokenPoolInlineRateLimitBucketUpdates,
  ApplyMultiTokenPoolInlineRateLimitConfigUpdates,
  ApplyMultiTokenPoolInlineRemotePoolConfigUpdates,
  ApplyMultiTokenPoolInlineSecurityConfigUpdates,
  ApplyMultiTokenPoolRateLimitPolicyBucketUpdates,
  ApplyMultiTokenPoolRateLimitPolicyConfigUpdates,
  ApplyMultiTokenPoolRemotePoolPolicyConfigUpdates,
  ApplyMultiTokenPoolRemoteTokenAddressProviderUpdates,
  ApplyMultiTokenPoolSecurityPolicyConfigUpdates,
  ApplyMultiTokenPoolSubsetTokenUpdates,
  ApplyMultiTokenPoolTokenPolicyUpdates,
  ApplyMultiTokenPoolTokenProfileUpdates,
  BeginMultiTokenPoolDefaultAdminTransfer,
  CancelMultiTokenPoolDefaultAdminTransfer,
  ChangeMultiTokenPoolDefaultAdminDelay,
  CheckMultiTokenPoolLane,
  CheckMultiTokenPoolSnapshot,
  DeployPoolConfigManager,
  FindMultiTokenPoolRemotePoolTrust,
  GetMultiTokenPoolChainPauses,
  GetMultiTokenPoolConfiguredTokens,
  GetMultiTokenPoolConnectionPolicy,
  GetMultiTokenPoolDestOverheadPolicy,
  GetMultiTokenPoolFeePolicy,
  GetMultiTokenPoolInlineConfigs,
  GetMultiTokenPoolLane,
  GetMultiTokenPoolLaneConnections,
  GetMultiTokenPoolLaneFees,
  GetMultiTokenPoolLaneRateLimiterStates,
  GetMultiTokenPoolLaneRecordLevels,
  GetMultiTokenPoolLaneTokenTransferFeeConfigs,
  GetMultiTokenPoolLaneVerifications,
  GetMultiTokenPoolPolicyNames,
  GetMultiTokenPoolRateLimitPolicy,
  GetMultiTokenPoolRemotePoolPolicy,
  GetMultiTokenPoolRoleHolders,
  GetMultiTokenPoolRoles,
  GetMultiTokenPoolSecurityPolicy,
  GetMultiTokenPoolSubsetTokens,
  GetMultiTokenPoolTokenConfigs,
  GetMultiTokenPoolTokenProfiles,
  GetPoolConfigManagerState,
  GrantMultiTokenPoolRole,
  LiftMultiTokenPoolLaneStops,
  PauseMultiTokenPoolChains,
  PauseMultiTokenPoolGlobally,
  PauseMultiTokenPoolTokens,
  RenounceMultiTokenPoolDefaultAdmin,
  RenounceMultiTokenPoolRole,
  RevokeMultiTokenPoolRole,
  RollbackMultiTokenPoolDefaultAdminDelay,
  StopMultiTokenPoolLanes,
  UnpauseMultiTokenPoolChains,
  UnpauseMultiTokenPoolGlobally,
  UnpauseMultiTokenPoolTokens,
  WithdrawMultiTokenPoolFeeTokens,
} from './pool-config-manager/operations/index.ts'
import type {
  MultiTokenPoolTransactionResult,
  MultiTokenPoolUnsignedTx,
} from './pool-config-manager/write-operation.ts'
import {
  type AcceptAdminParams,
  type GetSupportedTokensParams,
  type GetSupportedTokensResult,
  type GetTokenAdminRegistryParams,
  type GetTokenAdminRegistryResult,
  type RegisterAdminParams,
  type SetPoolParams,
  type SetPoolResult,
  type SetPoolUnsignedTx,
  type TransferAdminParams,
  AcceptAdmin,
  GetSupportedTokens,
  GetTokenAdminRegistry,
  RegisterAdmin,
  SetPool,
  TransferAdmin,
} from './token-admin-registry/operations/index.ts'
import {
  type DeployTokenAndTokenPoolViaFactoryParams,
  type DeployTokenPoolWithExistingTokenViaFactoryParams,
  type FactoryDeploy,
  deployTokenAndTokenPoolViaFactory,
  deployTokenPoolWithExistingTokenViaFactory,
} from './token-pool-factory/deploy.ts'
import {
  type AcceptPoolOwnershipParams,
  type AddRemotePoolParams,
  type ApplyAllowlistUpdatesParams,
  type ApplyChainUpdatesParams,
  type ApplyTokenTransferFeeConfigUpdatesParams,
  type CanAcceptLiquidityParams,
  type CanAcceptLiquidityResult,
  type ConfigureSiloedLockboxesParams,
  type DeployCrossChainPoolTokenParams,
  type DeployTokenPoolParams,
  type GetAdvancedPoolHooksParams,
  type GetAdvancedPoolHooksResult,
  type GetAllSiloedLockboxConfigsParams,
  type GetAllSiloedLockboxConfigsResult,
  type GetAllTokenTransferFeeConfigsParams,
  type GetAllTokenTransferFeeConfigsResult,
  type GetAllowedFinalityConfigParams,
  type GetAllowedFinalityConfigResult,
  type GetAllowlistEnabledParams,
  type GetAllowlistEnabledResult,
  type GetAllowlistParams,
  type GetAllowlistResult,
  type GetAvailableTokensParams,
  type GetAvailableTokensResult,
  type GetBurnAddressParams,
  type GetBurnAddressResult,
  type GetChainRebalancerParams,
  type GetChainRebalancerResult,
  type GetCurrentRateLimiterStateParams,
  type GetCurrentRateLimiterStateResult,
  type GetDynamicConfigParams,
  type GetDynamicConfigResult,
  type GetFeeParams,
  type GetFeeResult,
  type GetLockboxParams,
  type GetLockboxResult,
  type GetRateLimitAdminParams,
  type GetRateLimitAdminResult,
  type GetRebalancerParams,
  type GetRebalancerResult,
  type GetSiloedLockboxParams,
  type GetSiloedLockboxResult,
  type GetTokenPoolOwnerParams,
  type GetTokenPoolOwnerResult,
  type GetTokenPoolRemotesParams,
  type GetTokenPoolRemotesResult,
  type GetTokenPoolStateParams,
  type GetTokenPoolStateResult,
  type GetTokenTransferFeeConfigParams,
  type GetTokenTransferFeeConfigResult,
  type IsSiloedParams,
  type IsSiloedResult,
  type IsSupportedTokenParams,
  type IsSupportedTokenResult,
  type ProvideLiquidityParams,
  type ProvideSiloedLiquidityParams,
  type RemoveRemotePoolParams,
  type SetAllowedFinalityConfigParams,
  type SetChainRateLimiterConfigsParams,
  type SetDynamicConfigParams,
  type SetRateLimitAdminParams,
  type SetRebalancerParams,
  type SetRemotePoolParams,
  type SetSiloRebalancerParams,
  type TransferLiquidityParams,
  type TransferPoolOwnershipParams,
  type UpdateAdvancedPoolHooksParams,
  type UpdateSiloDesignationsParams,
  type WithdrawFeeTokensParams,
  type WithdrawLiquidityParams,
  type WithdrawSiloedLiquidityParams,
  AcceptPoolOwnership,
  AddRemotePool,
  ApplyAllowlistUpdates,
  ApplyChainUpdates,
  ApplyTokenTransferFeeConfigUpdates,
  CanAcceptLiquidity,
  ConfigureSiloedLockboxes,
  DeployCrossChainPoolToken,
  DeployTokenPool,
  GetAdvancedPoolHooks,
  GetAllSiloedLockboxConfigs,
  GetAllTokenTransferFeeConfigs,
  GetAllowedFinalityConfig,
  GetAllowlist,
  GetAllowlistEnabled,
  GetAvailableTokens,
  GetBurnAddress,
  GetChainRebalancer,
  GetCurrentRateLimiterState,
  GetDynamicConfig,
  GetFee,
  GetLockbox,
  GetRateLimitAdmin,
  GetRebalancer,
  GetSiloedLockbox,
  GetTokenPoolOwner,
  GetTokenPoolRemotes,
  GetTokenPoolState,
  GetTokenTransferFeeConfig,
  IsSiloed,
  IsSupportedToken,
  ProvideLiquidity,
  ProvideSiloedLiquidity,
  RemoveRemotePool,
  SetAllowedFinalityConfig,
  SetChainRateLimiterConfigs,
  SetDynamicConfig,
  SetRateLimitAdmin,
  SetRebalancer,
  SetRemotePool,
  SetSiloRebalancer,
  TransferLiquidity,
  TransferPoolOwnership,
  UpdateAdvancedPoolHooks,
  UpdateSiloDesignations,
  WithdrawFeeTokens,
  WithdrawLiquidity,
  WithdrawSiloedLiquidity,
} from './token-pool/operations/index.ts'
import {
  type AcceptDefaultAdminTransferParams,
  type AcceptTokenOwnershipParams,
  type ApproveTokenParams,
  type BeginDefaultAdminTransferParams,
  type CancelDefaultAdminTransferParams,
  type DeployTokenParams,
  type GetBurnersParams,
  type GetBurnersResult,
  type GetCCIPAdminParams,
  type GetCCIPAdminResult,
  type GetMintersParams,
  type GetMintersResult,
  type GetTokenDefaultAdminParams,
  type GetTokenDefaultAdminResult,
  type GetTokenOwnerParams,
  type GetTokenOwnerResult,
  type GrantBurnRoleParams,
  type GrantMintAndBurnRolesParams,
  type GrantMintRoleParams,
  type IsBurnerParams,
  type IsBurnerResult,
  type IsMinterParams,
  type IsMinterResult,
  type MintParams,
  type RevokeBurnRoleParams,
  type RevokeMintRoleParams,
  type SetCCIPAdminParams,
  type TransferTokenOwnershipParams,
  AcceptDefaultAdminTransfer,
  AcceptTokenOwnership,
  ApproveToken,
  BeginDefaultAdminTransfer,
  CancelDefaultAdminTransfer,
  DeployToken,
  GetBurners,
  GetCCIPAdmin,
  GetMinters,
  GetTokenDefaultAdmin,
  GetTokenOwner,
  GrantBurnRole,
  GrantMintAndBurnRoles,
  GrantMintRole,
  IsBurner,
  IsMinter,
  Mint,
  RevokeBurnRole,
  RevokeMintRole,
  SetCCIPAdmin,
  TransferTokenOwnership,
} from './token/operations/index.ts'

/** CCT admin operations for EVM chains, delegating each op to an operation class. */
export class EVMTokenManager extends TokenManager<typeof ChainFamily.EVM> {
  /** The chain family, a literal for narrowing a union of managers (`manager.family === 'EVM'`). */
  readonly family = ChainFamily.EVM
  readonly chain: EVMChain
  // Token operations
  readonly #deployToken = new DeployToken()
  readonly #approveToken = new ApproveToken()
  readonly #mint = new Mint()
  readonly #grantMintAndBurnRoles = new GrantMintAndBurnRoles()
  readonly #grantMintRole = new GrantMintRole()
  readonly #grantBurnRole = new GrantBurnRole()
  readonly #revokeMintRole = new RevokeMintRole()
  readonly #revokeBurnRole = new RevokeBurnRole()
  readonly #getMinters = new GetMinters()
  readonly #getBurners = new GetBurners()
  readonly #isMinter = new IsMinter()
  readonly #isBurner = new IsBurner()
  readonly #getTokenOwner = new GetTokenOwner()
  readonly #getCCIPAdmin = new GetCCIPAdmin()
  readonly #getTokenDefaultAdmin = new GetTokenDefaultAdmin()
  readonly #transferTokenOwnership = new TransferTokenOwnership()
  readonly #acceptTokenOwnership = new AcceptTokenOwnership()
  readonly #beginDefaultAdminTransfer = new BeginDefaultAdminTransfer()
  readonly #acceptDefaultAdminTransfer = new AcceptDefaultAdminTransfer()
  readonly #cancelDefaultAdminTransfer = new CancelDefaultAdminTransfer()
  readonly #setCCIPAdmin = new SetCCIPAdmin()

  // Token admin registry operations
  readonly #registerAdmin = new RegisterAdmin()
  readonly #setPool = new SetPool()
  readonly #transferAdmin = new TransferAdmin()
  readonly #acceptAdmin = new AcceptAdmin()
  readonly #getTokenAdminRegistry = new GetTokenAdminRegistry()
  readonly #getSupportedTokens = new GetSupportedTokens()

  // Token pool operations
  readonly #deployTokenPool = new DeployTokenPool()
  readonly #deployCrossChainPoolToken = new DeployCrossChainPoolToken()
  readonly #transferPoolOwnership = new TransferPoolOwnership()
  readonly #acceptPoolOwnership = new AcceptPoolOwnership()
  readonly #getTokenPoolState = new GetTokenPoolState()
  readonly #getTokenPoolRemotes = new GetTokenPoolRemotes()
  readonly #getTokenPoolOwner = new GetTokenPoolOwner()
  readonly #isSupportedToken = new IsSupportedToken()
  readonly #setRemotePool = new SetRemotePool()
  readonly #addRemotePool = new AddRemotePool()
  readonly #removeRemotePool = new RemoveRemotePool()
  readonly #applyChainUpdates = new ApplyChainUpdates()
  readonly #applyAllowlistUpdates = new ApplyAllowlistUpdates()
  readonly #getAllowlist = new GetAllowlist()
  readonly #getAllowlistEnabled = new GetAllowlistEnabled()
  readonly #applyTokenTransferFeeConfigUpdates = new ApplyTokenTransferFeeConfigUpdates()
  readonly #setChainRateLimiterConfigs = new SetChainRateLimiterConfigs()
  readonly #getCurrentRateLimiterState = new GetCurrentRateLimiterState()
  readonly #getAllowedFinalityConfig = new GetAllowedFinalityConfig()
  readonly #getDynamicConfig = new GetDynamicConfig()
  readonly #getFee = new GetFee()
  readonly #getTokenTransferFeeConfig = new GetTokenTransferFeeConfig()
  readonly #getAllTokenTransferFeeConfigs = new GetAllTokenTransferFeeConfigs()
  readonly #setAllowedFinalityConfig = new SetAllowedFinalityConfig()
  readonly #getAdvancedPoolHooks = new GetAdvancedPoolHooks()
  readonly #updateAdvancedPoolHooks = new UpdateAdvancedPoolHooks()
  readonly #setRateLimitAdmin = new SetRateLimitAdmin()
  readonly #getRateLimitAdmin = new GetRateLimitAdmin()
  readonly #setDynamicConfig = new SetDynamicConfig()
  readonly #provideLiquidity = new ProvideLiquidity()
  readonly #withdrawFeeTokens = new WithdrawFeeTokens()
  readonly #withdrawLiquidity = new WithdrawLiquidity()
  readonly #transferLiquidity = new TransferLiquidity()
  readonly #setRebalancer = new SetRebalancer()
  readonly #getRebalancer = new GetRebalancer()
  readonly #canAcceptLiquidity = new CanAcceptLiquidity()
  readonly #getBurnAddress = new GetBurnAddress()
  readonly #getLockbox = new GetLockbox()
  readonly #provideSiloedLiquidity = new ProvideSiloedLiquidity()
  readonly #withdrawSiloedLiquidity = new WithdrawSiloedLiquidity()
  readonly #setSiloRebalancer = new SetSiloRebalancer()
  readonly #updateSiloDesignations = new UpdateSiloDesignations()
  readonly #getAvailableTokens = new GetAvailableTokens()
  readonly #getChainRebalancer = new GetChainRebalancer()
  readonly #isSiloed = new IsSiloed()
  readonly #configureSiloedLockboxes = new ConfigureSiloedLockboxes()
  readonly #getAllSiloedLockboxConfigs = new GetAllSiloedLockboxConfigs()
  readonly #getSiloedLockbox = new GetSiloedLockbox()

  // Advanced pool hooks operations
  readonly #deployAdvancedPoolHooks = new DeployAdvancedPoolHooks()
  readonly #applyCCVConfigUpdates = new ApplyCCVConfigUpdates()
  readonly #updateAdvancedPoolHooksAuthorizedCallers =
    new UpdateAdvancedPoolHooksAuthorizedCallers()
  readonly #getCCVConfig = new GetCCVConfig()
  readonly #getAllCCVConfigs = new GetAllCCVConfigs()
  readonly #getRequiredCCVs = new GetRequiredCCVs()
  readonly #getAllAdvancedPoolHooksAuthorizedCallers =
    new GetAllAdvancedPoolHooksAuthorizedCallers()
  readonly #getPolicyEngine = new GetPolicyEngine()
  readonly #getThresholdAmount = new GetThresholdAmount()
  readonly #setPolicyEngine = new SetPolicyEngine()
  readonly #setThresholdAmount = new SetThresholdAmount()

  // Lockbox operations
  readonly #deployLockbox = new DeployLockbox()
  readonly #updateLockboxAuthorizedCallers = new UpdateLockboxAuthorizedCallers()
  readonly #getAllLockboxAuthorizedCallers = new GetAllLockboxAuthorizedCallers()
  readonly #depositToLockbox = new DepositToLockbox()
  readonly #withdrawFromLockbox = new WithdrawFromLockbox()
  readonly #transferLockboxOwnership = new TransferLockboxOwnership()
  readonly #acceptLockboxOwnership = new AcceptLockboxOwnership()
  // multi-token pool (MTTP) reads
  readonly #isMultiTokenPool = new IsMultiTokenPool()
  readonly #getMultiTokenPoolState = new GetMultiTokenPoolState()
  readonly #getMultiTokenPoolStack = new GetMultiTokenPoolStack()
  readonly #getPoolConfigManagerState = new GetPoolConfigManagerState()
  readonly #getMultiTokenPoolRoles = new GetMultiTokenPoolRoles()
  readonly #getMultiTokenPoolRoleHolders = new GetMultiTokenPoolRoleHolders()
  readonly #getPolicyStoreState = new GetPolicyStoreState()
  readonly #getMultiTokenPoolChainPauses = new GetMultiTokenPoolChainPauses()
  readonly #getMultiTokenPoolTokenConfigs = new GetMultiTokenPoolTokenConfigs()
  readonly #getMultiTokenPoolConfiguredTokens = new GetMultiTokenPoolConfiguredTokens()
  readonly #getMultiTokenPoolTokenProfiles = new GetMultiTokenPoolTokenProfiles()
  readonly #getMultiTokenPoolLaneConnections = new GetMultiTokenPoolLaneConnections()
  readonly #findMultiTokenPoolRemotePoolTrust = new FindMultiTokenPoolRemotePoolTrust()
  readonly #getMultiTokenPoolLaneRecordLevels = new GetMultiTokenPoolLaneRecordLevels()
  readonly #getMultiTokenPoolLaneFees = new GetMultiTokenPoolLaneFees()
  readonly #getMultiTokenPoolLaneTokenTransferFeeConfigs =
    new GetMultiTokenPoolLaneTokenTransferFeeConfigs()
  readonly #getMultiTokenPoolLaneRateLimiterStates = new GetMultiTokenPoolLaneRateLimiterStates()
  readonly #getMultiTokenPoolLaneVerifications = new GetMultiTokenPoolLaneVerifications()
  readonly #checkMultiTokenPoolSnapshot = new CheckMultiTokenPoolSnapshot()
  readonly #getMultiTokenPoolLane = new GetMultiTokenPoolLane()
  readonly #checkMultiTokenPoolLane = new CheckMultiTokenPoolLane()
  readonly #getMultiTokenPoolTransferQuote = new GetMultiTokenPoolTransferQuote()
  readonly #applyMultiTokenPoolTokenPolicyUpdates = new ApplyMultiTokenPoolTokenPolicyUpdates()
  readonly #applyMultiTokenPoolTokenProfileUpdates = new ApplyMultiTokenPoolTokenProfileUpdates()
  readonly #applyMultiTokenPoolInlineConnectionConfigUpdates =
    new ApplyMultiTokenPoolInlineConnectionConfigUpdates()
  readonly #applyMultiTokenPoolConnectionPolicyConfigUpdates =
    new ApplyMultiTokenPoolConnectionPolicyConfigUpdates()
  readonly #applyMultiTokenPoolSubsetTokenUpdates = new ApplyMultiTokenPoolSubsetTokenUpdates()
  readonly #applyMultiTokenPoolRemoteTokenAddressProviderUpdates =
    new ApplyMultiTokenPoolRemoteTokenAddressProviderUpdates()
  readonly #applyMultiTokenPoolInlineRemotePoolConfigUpdates =
    new ApplyMultiTokenPoolInlineRemotePoolConfigUpdates()
  readonly #applyMultiTokenPoolRemotePoolPolicyConfigUpdates =
    new ApplyMultiTokenPoolRemotePoolPolicyConfigUpdates()
  readonly #applyMultiTokenPoolInlineRateLimitConfigUpdates =
    new ApplyMultiTokenPoolInlineRateLimitConfigUpdates()
  readonly #applyMultiTokenPoolRateLimitPolicyConfigUpdates =
    new ApplyMultiTokenPoolRateLimitPolicyConfigUpdates()
  readonly #applyMultiTokenPoolInlineRateLimitBucketUpdates =
    new ApplyMultiTokenPoolInlineRateLimitBucketUpdates()
  readonly #applyMultiTokenPoolRateLimitPolicyBucketUpdates =
    new ApplyMultiTokenPoolRateLimitPolicyBucketUpdates()
  readonly #applyMultiTokenPoolInlineFeeConfigUpdates =
    new ApplyMultiTokenPoolInlineFeeConfigUpdates()
  readonly #applyMultiTokenPoolFeePolicyConfigUpdates =
    new ApplyMultiTokenPoolFeePolicyConfigUpdates()
  readonly #applyMultiTokenPoolInlineDestOverheadConfigUpdates =
    new ApplyMultiTokenPoolInlineDestOverheadConfigUpdates()
  readonly #applyMultiTokenPoolDestOverheadPolicyConfigUpdates =
    new ApplyMultiTokenPoolDestOverheadPolicyConfigUpdates()
  readonly #applyMultiTokenPoolInlineSecurityConfigUpdates =
    new ApplyMultiTokenPoolInlineSecurityConfigUpdates()
  readonly #applyMultiTokenPoolSecurityPolicyConfigUpdates =
    new ApplyMultiTokenPoolSecurityPolicyConfigUpdates()
  readonly #pauseMultiTokenPoolGlobally = new PauseMultiTokenPoolGlobally()
  readonly #unpauseMultiTokenPoolGlobally = new UnpauseMultiTokenPoolGlobally()
  readonly #pauseMultiTokenPoolTokens = new PauseMultiTokenPoolTokens()
  readonly #unpauseMultiTokenPoolTokens = new UnpauseMultiTokenPoolTokens()
  readonly #pauseMultiTokenPoolChains = new PauseMultiTokenPoolChains()
  readonly #unpauseMultiTokenPoolChains = new UnpauseMultiTokenPoolChains()
  readonly #stopMultiTokenPoolLanes = new StopMultiTokenPoolLanes()
  readonly #liftMultiTokenPoolLaneStops = new LiftMultiTokenPoolLaneStops()
  readonly #grantMultiTokenPoolRole = new GrantMultiTokenPoolRole()
  readonly #revokeMultiTokenPoolRole = new RevokeMultiTokenPoolRole()
  readonly #renounceMultiTokenPoolRole = new RenounceMultiTokenPoolRole()
  readonly #renounceMultiTokenPoolDefaultAdmin = new RenounceMultiTokenPoolDefaultAdmin()
  readonly #beginMultiTokenPoolDefaultAdminTransfer = new BeginMultiTokenPoolDefaultAdminTransfer()
  readonly #acceptMultiTokenPoolDefaultAdminTransfer =
    new AcceptMultiTokenPoolDefaultAdminTransfer()
  readonly #cancelMultiTokenPoolDefaultAdminTransfer =
    new CancelMultiTokenPoolDefaultAdminTransfer()
  readonly #changeMultiTokenPoolDefaultAdminDelay = new ChangeMultiTokenPoolDefaultAdminDelay()
  readonly #rollbackMultiTokenPoolDefaultAdminDelay = new RollbackMultiTokenPoolDefaultAdminDelay()
  readonly #withdrawMultiTokenPoolFeeTokens = new WithdrawMultiTokenPoolFeeTokens()
  readonly #deployPolicyStore = new DeployPolicyStore()
  readonly #deployPoolConfigManager = new DeployPoolConfigManager()
  readonly #deployMultiTokenPool = new DeployMultiTokenPool()
  readonly #deployMultiTokenPoolProvider = new DeployMultiTokenPoolProvider()
  readonly #deployMultiTokenPoolHooks = new DeployMultiTokenPoolHooks()
  readonly #setMultiTokenPoolRouter = new SetMultiTokenPoolRouter()
  readonly #setPoolConfigManager = new SetPoolConfigManager()
  readonly #transferMultiTokenPoolOwnership = new TransferMultiTokenPoolOwnership()
  readonly #acceptMultiTokenPoolOwnership = new AcceptMultiTokenPoolOwnership()
  readonly #updatePolicyStoreAuthorizedCallers = new UpdatePolicyStoreAuthorizedCallers()
  readonly #transferPolicyStoreOwnership = new TransferPolicyStoreOwnership()
  readonly #acceptPolicyStoreOwnership = new AcceptPolicyStoreOwnership()
  readonly #updateMultiTokenPoolHooksAuthorizedCallers =
    new UpdateMultiTokenPoolHooksAuthorizedCallers()
  readonly #applyMultiTokenPoolHooksAllowlistUpdates =
    new ApplyMultiTokenPoolHooksAllowlistUpdates()
  readonly #setMultiTokenPoolHooksPolicyEngine = new SetMultiTokenPoolHooksPolicyEngine()
  readonly #setMultiTokenPoolHooksBlocklist = new SetMultiTokenPoolHooksBlocklist()
  readonly #transferMultiTokenPoolHooksOwnership = new TransferMultiTokenPoolHooksOwnership()
  readonly #acceptMultiTokenPoolHooksOwnership = new AcceptMultiTokenPoolHooksOwnership()
  readonly #getMultiTokenPoolHooksState = new GetMultiTokenPoolHooksState()
  readonly #getMultiTokenPoolProvider = new GetMultiTokenPoolProvider()
  readonly #getMultiTokenPoolPolicyNames = new GetMultiTokenPoolPolicyNames()
  readonly #getMultiTokenPoolConnectionPolicy = new GetMultiTokenPoolConnectionPolicy()
  readonly #getMultiTokenPoolRemotePoolPolicy = new GetMultiTokenPoolRemotePoolPolicy()
  readonly #getMultiTokenPoolRateLimitPolicy = new GetMultiTokenPoolRateLimitPolicy()
  readonly #getMultiTokenPoolFeePolicy = new GetMultiTokenPoolFeePolicy()
  readonly #getMultiTokenPoolDestOverheadPolicy = new GetMultiTokenPoolDestOverheadPolicy()
  readonly #getMultiTokenPoolSecurityPolicy = new GetMultiTokenPoolSecurityPolicy()
  readonly #getMultiTokenPoolSubsetTokens = new GetMultiTokenPoolSubsetTokens()
  readonly #getMultiTokenPoolInlineConfigs = new GetMultiTokenPoolInlineConfigs()

  /** Wraps an {@link EVMChain}; prefer the static factory methods. */
  constructor(chain: EVMChain) {
    super()
    this.chain = chain
  }

  /** Wraps an existing {@link EVMChain}. */
  static fromChain(chain: EVMChain): EVMTokenManager {
    return new EVMTokenManager(chain)
  }

  /** Creates from an ethers provider. */
  static async fromProvider(
    provider: JsonRpcApiProvider,
    ctx?: ChainContext,
  ): Promise<EVMTokenManager> {
    return new EVMTokenManager(await EVMChain.fromProvider(provider, ctx))
  }

  /** Creates from an RPC URL. */
  static async fromUrl(url: string, ctx?: ChainContext): Promise<EVMTokenManager> {
    return new EVMTokenManager(await EVMChain.fromUrl(url, ctx))
  }

  /** Provider of the underlying chain. */
  get provider(): JsonRpcApiProvider {
    return this.chain.provider
  }

  /**
   * Builds an unsigned `registerAdmin` tx (for multisig / offline signing): proposes a token's
   * administrator in the TokenAdminRegistry via a RegistryModuleOwnerCustom. Two-step by design —
   * the proposed administrator must then call {@link acceptAdmin}.
   * @remarks The administrator is not a parameter — the module derives it on-chain. `owner`/`ccip-admin` read the token's own `owner()`/`getCCIPAdmin()`, so
   * the result is independent of who signs; a wrong signer simply reverts (`CanOnlySelfRegister`).
   *
   * `access-control-default-admin` behaves differently and warrants care on this offline path: the
   * module registers **`msg.sender`** after checking it holds the token's `DEFAULT_ADMIN_ROLE`.
   * `sender` here only drives the local pre-flight probe, so if the built tx is ultimately signed
   * by a *different* address that also holds that role, the **signer** becomes the token's
   * administrator — silently, with no revert to catch it. Confirm the signing key before relaying
   * an `access-control-default-admin` registration. {@link registerAdmin} is not exposed to this,
   * since it rejects a `sender` that differs from its wallet.
   * @throws {@link CCTParamsInvalidError} if any param is invalid, `registryModule` is not a
   * registered TAR module, `registrationMethod` needs a v1.6+ module, `sender` doesn't match the
   * token's authority for the chosen method, or the token is already registered (or pending
   * acceptance)
   * @example
   * ```typescript
   * // build only — sign later (multisig / offline). `sender` must be the token's owner (or
   * // CCIP admin / default admin, matching `registrationMethod`).
   * const unsigned = await cct.generateUnsignedRegisterAdmin({
   *   tokenAddress: '0xToken...',
   *   registryModule: '0xRegistryModuleOwnerCustom...', // not discoverable on-chain
   *   address: '0xTokenAdminRegistry...', // the TAR, or a Router/OnRamp/OffRamp/pool to resolve it from
   *   sender: '0xTokenOwner...',
   * })
   * ```
   */
  generateUnsignedRegisterAdmin(opts: RegisterAdminParams): Promise<UnsignedEVMTx> {
    return this.#registerAdmin.generate(this.chain, opts)
  }

  /**
   * Proposes a token's administrator in the TokenAdminRegistry via a RegistryModuleOwnerCustom,
   * signing + submitting with `opts.wallet`. Two-step by design — the proposed administrator
   * must then call {@link acceptAdmin}.
   * @remarks The administrator is not a parameter — see {@link generateUnsignedRegisterAdmin}. `sender` also defaults to `opts.wallet`'s address here
   * (unlike the unsigned builder, where it's optional for offline/multisig flows), so the
   * token-authority check always runs before this signs and submits.
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to a different chain
   * @throws {@link CCTParamsInvalidError} if any param is invalid, `registryModule` is not a
   * registered TAR module, `registrationMethod` needs a v1.6+ module, `sender` doesn't match the
   * token's authority for the chosen method, or the token is already registered (or pending
   * acceptance)
   * @throws {@link CCTTxFailedError} if the tx reverts or fails
   * @example
   * ```typescript
   * // `wallet` must be the token's owner (or CCIP admin / hold DEFAULT_ADMIN_ROLE, matching
   * // `registrationMethod`) — enforced automatically since `sender` defaults to its address.
   * const { hash } = await cct.registerAdmin({
   *   tokenAddress: '0xToken...',
   *   registryModule: '0xRegistryModuleOwnerCustom...',
   *   address: '0xTokenAdminRegistry...',
   *   wallet,
   * })
   * ```
   */
  registerAdmin(opts: EVMExecuteParams<RegisterAdminParams>): Promise<TransactionResult> {
    return this.#registerAdmin.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned `setPool` tx (for multisig / offline signing). A zero/empty `poolAddress`
   * delists the token from the registry.
   *
   * @remarks Unchanged for any pool that does not report a multi-token pool. For a multi-token
   * pool, each lane its PoolConfigManager has for the token runs the lane check: `checkLanes:
   * 'fund-loss'` (default) refuses only findings that lose funds and returns the rest in
   * `warnings`; `'all'` refuses every error finding. A long-data lane not paused outbound needs
   * `getChain` (its remote format decides whether a send mints); a legacy one builds without it.
   * `requireOutboundPause` also requires the token served by the pool and paused outbound. A
   * direction held by a pause or a stop does not go live, so `LANE_PAUSED` / `LANE_STOPPED` never
   * refuse; a token the PCM does not register is `TOKEN_NOT_REGISTERED` (refused under `'all'`).
   * The result carries a `snapshot`: a Safe re-checks the proposal with
   * {@link checkMultiTokenPoolSnapshot} before executing it.
   * @throws {@link CCTParamsInvalidError} if any param is invalid; for a multi-token pool, if a
   * lane the switch makes live has a refused finding, or `requireOutboundPause` is set and the
   * token is not served or not paused
   * @example
   * ```typescript
   * // build only — sign later (multisig / offline). `sender` must be the token's current admin.
   * const unsigned = await cct.generateUnsignedSetPool({
   *   tokenAddress: '0xToken...',
   *   poolAddress: '0xPool...', // pass the zero address to delist the token
   *   address: '0xTokenAdminRegistry...', // the TAR, or a Router/pool to resolve it from
   *   sender: '0xTokenAdmin...',
   * })
   * ```
   */
  generateUnsignedSetPool(opts: SetPoolParams): Promise<SetPoolUnsignedTx> {
    return this.#setPool.generate(this.chain, opts)
  }

  /**
   * Registers a pool, signing + submitting with `opts.wallet` (the token admin). A zero/empty
   * `poolAddress` delists the token from the registry.
   * @remarks For a multi-token pool, every lane its PCM has for the token goes live through it: each
   * runs the lane check, `checkLanes` decides which findings refuse (see
   * {@link generateUnsignedSetPool}), the switch is rebuilt right before the send and refused if
   * what it was judged on moved, and the result carries `affectedLanes`, `warnings` and `snapshot`.
   * Any other pool behaves as before and resolves to `{ hash }`.
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to a different chain
   * @throws {@link CCTParamsInvalidError} if any param is invalid, or a lane of a multi-token pool has
   *   a refused finding (`context.findings`)
   * @throws {@link CCTStateChangedError} if, for a multi-token pool, what the switch was judged on
   *   moved between the build and the send
   * @throws {@link CCTTxFailedError} if the tx reverts or fails
   * @example
   * ```typescript
   * // `wallet` must sign as the token's current administrator
   * const { hash } = await cct.setPool({
   *   tokenAddress: '0xToken...',
   *   poolAddress: '0xPool...', // pass the zero address to delist the token
   *   address: '0xTokenAdminRegistry...',
   *   wallet,
   * })
   * ```
   */
  setPool(opts: EVMExecuteParams<SetPoolParams>): Promise<SetPoolResult> {
    return this.#setPool.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned TokenAdminRegistry `transferAdmin` tx (for multisig / offline signing).
   * Two-step by design: `newAdmin` must separately call `acceptAdmin` to complete the
   * handoff. This is the registry's ADMIN role — distinct from a pool's Ownable2Step *owner*
   * (see {@link transferPoolOwnership}); do not confuse the two.
   * @remarks `sender` is optional, so calldata can be built for a multisig admin: omitting it
   * skips the current-administrator check, and a wrong signer then only fails on-chain. The token
   * must still be registered and accepted.
   * @throws {@link CCTParamsInvalidError} if any param is invalid, the token is not registered
   * (including a not-yet-accepted registration), or `sender` is given and is not the token's
   * current registry administrator
   * @example
   * ```typescript
   * // `sender` (optional): the token's current registry administrator
   * const unsigned = await cct.generateUnsignedTransferAdmin({
   *   tokenAddress: '0xToken...',
   *   newAdmin: '0xNewAdmin...', // must separately call acceptAdmin
   *   address: '0xTokenAdminRegistry...', // the TAR, or a Router/pool to resolve it from
   *   sender: '0xCurrentAdmin...',
   * })
   * ```
   */
  generateUnsignedTransferAdmin(opts: TransferAdminParams): Promise<UnsignedEVMTx> {
    return this.#transferAdmin.generate(this.chain, opts)
  }

  /**
   * Proposes a new TokenAdminRegistry administrator, signing + submitting with `opts.wallet`
   * (the current registry admin). Two-step: `newAdmin` must separately call `acceptAdmin`.
   * This is the registry's ADMIN role — distinct from a pool's Ownable2Step *owner*
   * (see {@link transferPoolOwnership}); do not confuse the two.
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to a different chain
   * @throws {@link CCTParamsInvalidError} if any param is invalid, if the signing wallet is not the
   * token's current registry administrator (including a not-yet-accepted registration), or if an
   * explicit `opts.sender` does not match the wallet's address
   * @throws {@link CCTTxFailedError} if the tx reverts or fails
   * @example
   * ```typescript
   * // `wallet` must sign as the token's current registry administrator; `sender` defaults to its
   * // address, so pass it only for offline builds via generateUnsignedTransferAdmin.
   * const { hash } = await cct.transferAdmin({
   *   tokenAddress: '0xToken...',
   *   newAdmin: '0xNewAdmin...',
   *   address: '0xTokenAdminRegistry...',
   *   wallet,
   * })
   * ```
   */
  transferAdmin(opts: EVMExecuteParams<TransferAdminParams>): Promise<TransactionResult> {
    return this.#transferAdmin.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned `acceptAdminRole` tx (for multisig / offline signing). Second half of
   * the two-step admin handshake: a registry module's `registerAdmin` (fresh registration) or
   * the current admin's `transferAdmin` (hand-off) proposes a `pendingAdministrator`, and
   * `acceptAdmin` confirms one is pending on-chain before encoding. The new administrator can then
   * call {@link setPool}.
   * @remarks `sender` is optional, so calldata can be built for a multisig admin: omitting it
   * skips the pending-administrator check, and a wrong signer then only fails on-chain. An
   * administrator must still be pending.
   * @throws {@link CCTParamsInvalidError} if any param is invalid, no administrator is pending,
   *   or `sender` is given and is not the pending administrator
   * @example
   * ```typescript
   * // `sender` (optional): the pending administrator from registerAdmin/transferAdmin
   * const unsigned = await cct.generateUnsignedAcceptAdmin({
   *   tokenAddress: '0xToken...',
   *   address: '0xTokenAdminRegistry...', // the TAR, or a Router/pool to resolve it from
   *   sender: '0xPendingAdmin...',
   * })
   * ```
   */
  generateUnsignedAcceptAdmin(opts: AcceptAdminParams): Promise<UnsignedEVMTx> {
    return this.#acceptAdmin.generate(this.chain, opts)
  }

  /**
   * Accepts a pending TokenAdminRegistry administrator role, signing + submitting with
   * `opts.wallet` (the pending administrator). Completes the `registerAdmin`/`transferAdmin` →
   * `acceptAdmin` handshake, after which {@link setPool} becomes callable.
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to a different chain
   * @throws {@link CCTParamsInvalidError} if any param is invalid, or `sender` is not the
   *   pending administrator
   * @throws {@link CCTTxFailedError} if the tx reverts or fails
   * @example
   * ```typescript
   * // `wallet` must sign as the pending administrator
   * const { hash } = await cct.acceptAdmin({
   *   tokenAddress: '0xToken...',
   *   address: '0xTokenAdminRegistry...',
   *   wallet,
   * })
   * ```
   */
  acceptAdmin(opts: EVMExecuteParams<AcceptAdminParams>): Promise<TransactionResult> {
    return this.#acceptAdmin.execute(this.chain, opts)
  }

  /**
   * Reads a token's TokenAdminRegistry entry: its `administrator`, any `pendingAdministrator`,
   * and its registered `tokenPool`.
   * @remarks Deliberately diverges from `cct.chain.getRegistryTokenConfig()`, which throws when
   * `administrator` is the zero address — exactly the post-`registerAdmin`, pre-`acceptAdmin`
   * state. This op reports `{ administrator: ZeroAddress, pendingAdministrator }` faithfully
   * instead, so a pending registration is observable; see
   * {@link GetTokenAdminRegistry} for the full rationale. `pendingAdministrator` and `tokenPool`
   * are still omitted when zero.
   * @throws {@link CCTParamsInvalidError} if any param is invalid
   * @example
   * ```typescript
   * const config = await cct.getTokenAdminRegistry({
   *   address: '0xTokenAdminRegistry...', // or a Router/OnRamp/OffRamp/pool to resolve it from
   *   tokenAddress: '0xToken...',
   * })
   * if (config.administrator === ZeroAddress) {
   *   console.log('pending acceptance by', config.pendingAdministrator)
   * }
   * ```
   */
  getTokenAdminRegistry(opts: GetTokenAdminRegistryParams): Promise<GetTokenAdminRegistryResult> {
    return this.#getTokenAdminRegistry.query(this.chain, opts)
  }

  /**
   * Lists every token configured in the TokenAdminRegistry resolved from `address`.
   * @remarks The registry paginates via `getAllConfiguredTokens` — `opts.page` sets the batch size per call; omit it to read the
   * whole registry in one round trip per 1000 tokens.
   * @throws {@link CCTParamsInvalidError} if `address` is not a valid address, or `page` is given
   * and is not a positive integer
   * @example
   * ```typescript
   * const tokens = await cct.getSupportedTokens({ address: '0xTokenAdminRegistry...' })
   * ```
   */
  getSupportedTokens(opts: GetSupportedTokensParams): Promise<GetSupportedTokensResult> {
    return this.#getSupportedTokens.query(this.chain, opts)
  }

  /**
   * Builds an unsigned pool `transferOwnership` tx (for multisig / offline signing). Probes the
   * pool's on-chain `typeAndVersion` to resolve its interface + encoder; the `transferOwnership`
   * calldata is stable across pool versions, so the resolved encoding is version/type-independent.
   * @remarks Step one of two: nothing changes until `newOwner` calls {@link acceptPoolOwnership},
   * and until then the current owner keeps every privilege. Re-proposing replaces the pending
   * address, and proposing the zero address cancels the transfer outright.
   * @remarks The pool's on-chain `owner()` is read either way (one extra `eth_call`): `sender`,
   * when given, is pre-flighted against it, and `newOwner` is bounded away from it even when
   * `sender` is omitted because the eventual signer is not yet known.
   * @throws {@link CCTParamsInvalidError} if any param is invalid, if `newOwner` equals `sender`
   * or the pool's current owner (the pool would revert `CannotTransferToSelf`), or if `sender` is
   * given and is not the pool owner
   * @example
   * ```typescript
   * const unsigned = await cct.generateUnsignedTransferPoolOwnership({
   *   poolAddress: '0xPool...',
   *   newOwner: '0xNewOwner...', // must separately call acceptPoolOwnership
   *   sender: '0xCurrentOwner...',
   * })
   * ```
   */
  generateUnsignedTransferPoolOwnership(opts: TransferPoolOwnershipParams): Promise<UnsignedEVMTx> {
    return this.#transferPoolOwnership.generate(this.chain, opts)
  }

  /**
   * Proposes a new pool owner, signing + submitting with `opts.wallet` — which must be the pool's
   * current owner, and is what `sender` defaults to. Step one of two, per
   * {@link generateUnsignedTransferPoolOwnership}: ownership moves only once `newOwner` calls
   * {@link acceptPoolOwnership}.
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to a different chain
   * @throws {@link CCTParamsInvalidError} if any param is invalid, if `newOwner` equals the
   * signer, if `sender` is given and is not the wallet's address, or if the signer is not the pool
   * owner
   * @throws {@link CCTTxFailedError} if the tx reverts or fails
   * @example
   * ```typescript
   * const { hash } = await cct.transferPoolOwnership({
   *   poolAddress: '0xPool...',
   *   newOwner: '0xNewOwner...',
   *   wallet, // the current pool owner
   * })
   * ```
   */
  transferPoolOwnership(
    opts: EVMExecuteParams<TransferPoolOwnershipParams>,
  ): Promise<TransactionResult> {
    return this.#transferPoolOwnership.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned pool `acceptOwnership` tx (for multisig / offline signing), completing a
   * transfer proposed by {@link generateUnsignedTransferPoolOwnership}. Probes the pool's on-chain
   * `typeAndVersion`, which confirms the address is a supported CCT pool — the `acceptOwnership()`
   * calldata itself is one fixed selector at every version.
   * @remarks **Nothing about the caller can be pre-flighted:** the pool authorizes this against a
   * `private` pending-owner slot with no getter, so a tx signed by anyone other than the proposed
   * owner is only rejected on-chain. `sender` therefore just sets `tx.from`.
   * @throws {@link CCTParamsInvalidError} if `poolAddress` or `sender` is invalid
   * @throws {@link CCTContractTypeInvalidError} if `poolAddress` is not a supported pool type
   * @example
   * ```typescript
   * // signed by the address a previous transferPoolOwnership proposed
   * const unsigned = await cct.generateUnsignedAcceptPoolOwnership({
   *   poolAddress: '0xPool...',
   *   sender: '0xProposedOwner...',
   * })
   * ```
   */
  generateUnsignedAcceptPoolOwnership(opts: AcceptPoolOwnershipParams): Promise<UnsignedEVMTx> {
    return this.#acceptPoolOwnership.generate(this.chain, opts)
  }

  /**
   * Completes a pending pool ownership transfer, signing + submitting with `opts.wallet` — which
   * must be the address {@link transferPoolOwnership} proposed. Ownership moves in this tx, and a
   * wallet that is not the proposed owner reverts rather than failing validation, per
   * {@link generateUnsignedAcceptPoolOwnership}.
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to a different chain
   * @throws {@link CCTParamsInvalidError} if `poolAddress` is invalid, or `sender` is given and is
   * not the wallet's address
   * @throws {@link CCTTxFailedError} if the tx reverts or fails — notably when the wallet is not
   * the pool's proposed owner
   * @example
   * ```typescript
   * const { hash } = await cct.acceptPoolOwnership({
   *   poolAddress: '0xPool...',
   *   wallet, // the proposed owner
   * })
   * ```
   */
  acceptPoolOwnership(
    opts: EVMExecuteParams<AcceptPoolOwnershipParams>,
  ): Promise<TransactionResult> {
    return this.#acceptPoolOwnership.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned token-admin proposal (for multisig / offline signing), or a retraction when
   * `newOwner` is zero, on either token version.
   * @deprecated Use {@link generateUnsignedBeginDefaultAdminTransfer}, or
   * {@link generateUnsignedCancelDefaultAdminTransfer} to retract; this builds exactly what they do.
   * @example
   * ```typescript
   * const unsigned = await cct.generateUnsignedTransferTokenOwnership({
   *   tokenAddress: '0xToken...',
   *   newOwner: '0xNewOwner...', // must separately call acceptTokenOwnership
   *   sender: '0xCurrentOwner...',
   * })
   * ```
   */
  generateUnsignedTransferTokenOwnership(
    opts: TransferTokenOwnershipParams,
  ): Promise<UnsignedEVMTx> {
    return this.#transferTokenOwnership.generate(this.chain, opts)
  }

  /**
   * Proposes a new token admin (or retracts, for a zero `newOwner`), signing + submitting with
   * `opts.wallet` — which must be the token's current admin, and is what `sender` defaults to.
   * @deprecated Use {@link beginDefaultAdminTransfer}, or {@link cancelDefaultAdminTransfer} to
   * retract.
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to a different chain
   * @throws {@link CCTParamsInvalidError} if any param is invalid, if `sender` is given and is not
   * the wallet's address, or per the method it routes to
   * @throws {@link CCTTxFailedError} if the tx reverts or fails
   * @example
   * ```typescript
   * const { hash } = await cct.transferTokenOwnership({
   *   tokenAddress: '0xToken...',
   *   newOwner: '0xNewOwner...',
   *   wallet, // the current token owner
   * })
   * ```
   */
  transferTokenOwnership(
    opts: EVMExecuteParams<TransferTokenOwnershipParams>,
  ): Promise<TransactionResult> {
    return this.#transferTokenOwnership.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned acceptance of a pending token-admin transfer (for multisig / offline
   * signing), on either token version.
   * @deprecated Use {@link generateUnsignedAcceptDefaultAdminTransfer}; this builds exactly what it
   * does.
   * @example
   * ```typescript
   * const unsigned = await cct.generateUnsignedAcceptTokenOwnership({
   *   tokenAddress: '0xToken...',
   *   sender: '0xProposedOwner...',
   * })
   * ```
   */
  generateUnsignedAcceptTokenOwnership(opts: AcceptTokenOwnershipParams): Promise<UnsignedEVMTx> {
    return this.#acceptTokenOwnership.generate(this.chain, opts)
  }

  /**
   * Completes a pending token-admin transfer, signing + submitting with `opts.wallet` — which
   * must be the proposed admin. Admin rights move in this tx.
   * @deprecated Use {@link acceptDefaultAdminTransfer}.
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to a different chain
   * @throws {@link CCTParamsInvalidError} if `tokenAddress` is invalid, `sender` is given and is
   * not the wallet's address, or per {@link acceptDefaultAdminTransfer}
   * @throws {@link CCTTxFailedError} if the tx reverts or fails — notably when the wallet is not
   * the token's proposed admin
   * @example
   * ```typescript
   * const { hash } = await cct.acceptTokenOwnership({
   *   tokenAddress: '0xToken...',
   *   wallet, // the proposed owner
   * })
   * ```
   */
  acceptTokenOwnership(
    opts: EVMExecuteParams<AcceptTokenOwnershipParams>,
  ): Promise<TransactionResult> {
    return this.#acceptTokenOwnership.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned token-admin proposal (for multisig / offline signing):
   * `beginDefaultAdminTransfer` on a v2.0.0 CrossChainToken, whose proposed admin accepts only
   * after the token's mandatory delay, or Ownable2Step `transferOwnership` on a v1.x
   * `FactoryBurnMintERC20`. {@link generateUnsignedAcceptDefaultAdminTransfer} builds the second tx.
   *
   * @remarks On v2, `newAdmin = 0x0` deliberately schedules default-admin renunciation, completed
   * with `renounceRole`, not {@link acceptDefaultAdminTransfer}. Replacing a pending transfer is
   * valid and cancels the old proposal on-chain. On v1, where a zero proposal would retract, zero
   * is rejected: use {@link generateUnsignedCancelDefaultAdminTransfer}.
   *
   * @throws {@link CCTContractVersionUnsupportedError} if a CrossChainToken reports an unknown
   * version
   * @throws {@link CCTParamsInvalidError} if any address is invalid, a v2 token has no current
   * default admin, `sender` is not the current admin, or a v1 `newAdmin` is zero or the owner
   *
   * @example
   * ```typescript
   * const cct = EVMTokenManager.fromChain(chain)
   * const unsigned = await cct.generateUnsignedBeginDefaultAdminTransfer({
   *   tokenAddress: '0xToken...',
   *   newAdmin: '0xNewAdmin...',
   *   sender: '0xCurrentAdmin...',
   * })
   * ```
   */
  generateUnsignedBeginDefaultAdminTransfer(
    opts: BeginDefaultAdminTransferParams,
  ): Promise<UnsignedEVMTx> {
    return this.#beginDefaultAdminTransfer.generate(this.chain, opts)
  }

  /**
   * Proposes a new token admin, signing + submitting with `opts.wallet` (the current admin: v2
   * default admin, v1 owner).
   *
   * @remarks See {@link generateUnsignedBeginDefaultAdminTransfer} for version, delay, and
   * zero-address rules. `sender` defaults to the wallet address, so the admin gate runs before
   * broadcast.
   *
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to a different chain
   * @throws {@link CCTContractVersionUnsupportedError} if a CrossChainToken reports an unknown
   * version
   * @throws {@link CCTParamsInvalidError} if any param is invalid, `sender` differs from the
   * wallet, or per {@link generateUnsignedBeginDefaultAdminTransfer}
   * @throws {@link CCIPExecTxRevertedError} if the tx reverts on-chain
   * @throws {@link CCTTxFailedError} if submission fails before broadcast
   * @throws {@link CCTTxNotConfirmedError} if it is not confirmed in time
   *
   * @example
   * ```typescript
   * const cct = EVMTokenManager.fromChain(chain)
   * const { hash } = await cct.beginDefaultAdminTransfer({
   *   tokenAddress: '0xToken...',
   *   newAdmin: '0xNewAdmin...',
   *   wallet, // current admin
   * })
   * ```
   */
  beginDefaultAdminTransfer(
    opts: EVMExecuteParams<BeginDefaultAdminTransferParams>,
  ): Promise<TransactionResult> {
    return this.#beginDefaultAdminTransfer.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned token-admin acceptance (for multisig / offline signing):
   * `acceptDefaultAdminTransfer` on a v2.0.0 CrossChainToken, whose contract enforces its mandatory
   * delay when mined, or Ownable2Step `acceptOwnership` on a v1.x `FactoryBurnMintERC20`.
   *
   * @remarks v2's pending admin and schedule are public, so this rejects a missing transfer or a
   * known `sender` other than the pending admin before signing. It cannot safely reject a schedule
   * that has not passed yet: an offline tx may be executed after it does. v1's pending owner has no
   * getter, so `sender` only sets `tx.from` there.
   *
   * @throws {@link CCTContractVersionUnsupportedError} if a CrossChainToken reports an unknown
   * version
   * @throws {@link CCTParamsInvalidError} if no v2 transfer is pending, it schedules renunciation,
   * or `sender` is not its pending default admin
   *
   * @example
   * ```typescript
   * const cct = EVMTokenManager.fromChain(chain)
   * const unsigned = await cct.generateUnsignedAcceptDefaultAdminTransfer({
   *   tokenAddress: '0xToken...',
   *   sender: '0xPendingAdmin...',
   * })
   * ```
   */
  generateUnsignedAcceptDefaultAdminTransfer(
    opts: AcceptDefaultAdminTransferParams,
  ): Promise<UnsignedEVMTx> {
    return this.#acceptDefaultAdminTransfer.generate(this.chain, opts)
  }

  /**
   * Completes a pending token-admin transfer, signing + submitting with `opts.wallet` (the
   * proposed admin).
   *
   * @remarks See {@link generateUnsignedAcceptDefaultAdminTransfer} for version and delay rules.
   * The contract is the final authority on whether v2's schedule has passed and, on v1, on whether
   * the wallet is the proposed owner.
   *
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to a different chain
   * @throws {@link CCTContractVersionUnsupportedError} if a CrossChainToken reports an unknown
   * version
   * @throws {@link CCTParamsInvalidError} if any param is invalid, `sender` differs from the
   * wallet, or on v2 no transfer is pending or the wallet is not its pending default admin
   * @throws {@link CCIPExecTxRevertedError} if the tx reverts on-chain — notably before v2's delay
   * has passed, or when the wallet is not v1's proposed owner
   * @throws {@link CCTTxFailedError} if submission fails before broadcast
   * @throws {@link CCTTxNotConfirmedError} if it is not confirmed in time
   *
   * @example
   * ```typescript
   * const cct = EVMTokenManager.fromChain(chain)
   * const { hash } = await cct.acceptDefaultAdminTransfer({
   *   tokenAddress: '0xToken...',
   *   wallet, // pending admin
   * })
   * ```
   */
  acceptDefaultAdminTransfer(
    opts: EVMExecuteParams<AcceptDefaultAdminTransferParams>,
  ): Promise<TransactionResult> {
    return this.#acceptDefaultAdminTransfer.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned token-admin cancellation (for multisig / offline signing):
   * `cancelDefaultAdminTransfer` on a v2.0.0 CrossChainToken, Ownable2Step `transferOwnership(0x0)`
   * on a v1.x `FactoryBurnMintERC20`.
   *
   * @remarks On v2, a cancellation with no pending transfer is rejected even though OpenZeppelin
   * would mine it as a silent no-op. v1's pending owner has no getter, so this is not checked there.
   *
   * @throws {@link CCTContractVersionUnsupportedError} if a CrossChainToken reports an unknown
   * version
   * @throws {@link CCTParamsInvalidError} if no v2 transfer is pending, the token has no current
   * default admin, or `sender` is not the current admin (v2 default admin, v1 owner)
   *
   * @example
   * ```typescript
   * const cct = EVMTokenManager.fromChain(chain)
   * const unsigned = await cct.generateUnsignedCancelDefaultAdminTransfer({
   *   tokenAddress: '0xToken...',
   *   sender: '0xCurrentAdmin...',
   * })
   * ```
   */
  generateUnsignedCancelDefaultAdminTransfer(
    opts: CancelDefaultAdminTransferParams,
  ): Promise<UnsignedEVMTx> {
    return this.#cancelDefaultAdminTransfer.generate(this.chain, opts)
  }

  /**
   * Cancels a pending token-admin transfer, signing + submitting with `opts.wallet` (the current
   * admin: v2 default admin, v1 owner).
   *
   * @remarks See {@link generateUnsignedCancelDefaultAdminTransfer} for version and
   * pending-transfer rules.
   *
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to a different chain
   * @throws {@link CCTContractVersionUnsupportedError} if a CrossChainToken reports an unknown
   * version
   * @throws {@link CCTParamsInvalidError} if any param is invalid, `sender` differs from the
   * wallet, no v2 transfer is pending, the token has no current default admin, or the wallet is not
   * the current admin
   * @throws {@link CCIPExecTxRevertedError} if the tx reverts on-chain
   * @throws {@link CCTTxFailedError} if submission fails before broadcast
   * @throws {@link CCTTxNotConfirmedError} if it is not confirmed in time
   *
   * @example
   * ```typescript
   * const cct = EVMTokenManager.fromChain(chain)
   * const { hash } = await cct.cancelDefaultAdminTransfer({
   *   tokenAddress: '0xToken...',
   *   wallet, // current admin
   * })
   * ```
   */
  cancelDefaultAdminTransfer(
    opts: EVMExecuteParams<CancelDefaultAdminTransferParams>,
  ): Promise<TransactionResult> {
    return this.#cancelDefaultAdminTransfer.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned v2.0.0 `setCCIPAdmin` tx (for multisig / offline signing). The current
   * default admin (owner, on a CrossChainPoolToken) sets the separate CCIP admin (including zero to
   * clear it), which TokenAdminRegistry can use through `registerAdminViaGetCCIPAdmin`.
   *
   * @throws {@link CCTContractTypeInvalidError} if `tokenAddress` is not a CrossChainToken or
   * CrossChainPoolToken
   * @throws {@link CCTContractVersionUnsupportedError} if it reports an unsupported version
   * @throws {@link CCTParamsInvalidError} if an address is invalid or `sender` is not the current
   * default admin
   *
   * @example
   * ```typescript
   * const cct = EVMTokenManager.fromChain(chain)
   * const unsigned = await cct.generateUnsignedSetCCIPAdmin({
   *   tokenAddress: '0xToken...',
   *   newAdmin: '0xCCIPAdmin...',
   *   sender: '0xDefaultAdmin...',
   * })
   * ```
   */
  generateUnsignedSetCCIPAdmin(opts: SetCCIPAdminParams): Promise<UnsignedEVMTx> {
    return this.#setCCIPAdmin.generate(this.chain, opts)
  }

  /**
   * Sets a v2.0.0 token's CCIP admin, signing + submitting with `opts.wallet` (the current default
   * admin, or owner on a CrossChainPoolToken).
   *
   * @remarks `sender` defaults to the wallet address, so the default-admin gate runs before
   * broadcast.
   *
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to a different chain
   * @throws {@link CCTContractTypeInvalidError} if `tokenAddress` is not a CrossChainToken or
   * CrossChainPoolToken
   * @throws {@link CCTContractVersionUnsupportedError} if it reports an unsupported version
   * @throws {@link CCTParamsInvalidError} if any param is invalid, `sender` differs from the
   * wallet, or the wallet is not the current default admin
   * @throws {@link CCIPExecTxRevertedError} if the tx reverts on-chain
   * @throws {@link CCTTxFailedError} if submission fails before broadcast
   * @throws {@link CCTTxNotConfirmedError} if it is not confirmed in time
   *
   * @example
   * ```typescript
   * const cct = EVMTokenManager.fromChain(chain)
   * const { hash } = await cct.setCCIPAdmin({
   *   tokenAddress: '0xToken...',
   *   newAdmin: '0xCCIPAdmin...',
   *   wallet, // current default admin
   * })
   * ```
   */
  setCCIPAdmin(opts: EVMExecuteParams<SetCCIPAdminParams>): Promise<TransactionResult> {
    return this.#setCCIPAdmin.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned pool rate-limit tx (for multisig / offline signing): sets the inbound and
   * outbound limits of one or more already-configured lanes, in a single transaction. Probes the
   * pool's on-chain `typeAndVersion` to resolve its interface + encoder.
   * @remarks **v1.5.0 pools set one lane per transaction.** v1.5.1–v1.6.1 encode the batch
   * `setChainRateLimiterConfigs(uint64[], Config[], Config[])` and v2.0.0 the reshaped
   * `setRateLimitConfig(RateLimitConfigArgs[])`, but v1.5.0 ships only the singular
   * `setChainRateLimiterConfig(uint64, Config, Config)`. To keep the one-op-one-transaction
   * contract every CCT write holds, a v1.5.0 pool therefore accepts only a single-element
   * `updates`; a multi-lane batch is rejected with {@link CCTParamsInvalidError} rather than
   * fanned out into N transactions.
   *
   * `fastFinality` is **v2.0.0-only** — the flag does not exist in the earlier ABIs, so setting it
   * (to either value) on an older pool is rejected rather than silently dropped. It defaults to
   * `false` on v2.0.0, where each lane has a finalized and a fast-finality bucket, so a lane may
   * appear twice in `updates`: once per `fastFinality` value.
   *
   * This op *updates* limits on lanes that already exist; it does not add one. An unconfigured
   * selector reverts on-chain (`NonExistentChain`).
   *
   * The tx must ultimately be signed by the pool `owner` **or** its `rateLimitAdmin` — both are
   * reported by {@link getTokenPoolState}. When `opts.sender` is supplied it is pre-flighted
   * against *both* roles (two extra `eth_call`s — the pool's `owner()` and whichever getter
   * reports `rateLimitAdmin` on that version), so a `sender` holding neither fails at build time
   * rather than reverting at signing. Omit `sender` to build the calldata without any role read,
   * when the eventual signer is not yet known.
   * @throws {@link CCTParamsInvalidError} if any param is invalid: `updates` empty, a repeated
   * (`remoteChainSelector`, `fastFinality`) pair, a non-`uint64` selector, a rate above its
   * capacity while enabled, a non-zero amount while disabled, `fastFinality` set on a pre-2.0.0
   * pool, or `sender` given and being neither the pool `owner` nor its (set) `rateLimitAdmin`.
   * On a **v1.5.1 or v1.6.0** pool the enabled-bucket bound is stricter still
   * (`0 < rate < capacity`), so a `rate` of `0n` or a `rate` equal to `capacity` is also rejected
   * there — v1.6.1 and v2.0.0 allow both. A **v1.5.0** pool accepts only a single-element
   * `updates`.
   * @example
   * ```typescript
   * const unsigned = await cct.generateUnsignedSetChainRateLimiterConfigs({
   *   poolAddress: '0xPool...',
   *   updates: [
   *     {
   *       remoteChainSelector: 5009297550715157269n, // ethereum-mainnet
   *       // amounts are in the local token's smallest unit (18 decimals here)
   *       outboundRateLimiterConfig: { enabled: true, capacity: 10_000n * 10n ** 18n, rate: 100n * 10n ** 18n },
   *       inboundRateLimiterConfig: { enabled: false }, // capacity/rate default to 0n
   *     },
   *   ],
   *   sender: '0xOwnerOrRateLimitAdmin...',
   * })
   * ```
   */
  generateUnsignedSetChainRateLimiterConfigs(
    opts: SetChainRateLimiterConfigsParams,
  ): Promise<UnsignedEVMTx> {
    return this.#setChainRateLimiterConfigs.generate(this.chain, opts)
  }

  /**
   * Sets the inbound and outbound rate limits of one or more already-configured lanes in a single
   * transaction, signing + submitting with `opts.wallet`.
   * @remarks Gated on **either** the pool `owner` or its `rateLimitAdmin` — rate limits are the one
   * pool write that accepts a delegated role, so this check is a disjunction where
   * {@link transferPoolOwnership}'s is owner-only. Both roles are reported by
   * {@link getTokenPoolState}; `rateLimitAdmin` is the zero address when unset, and an unset role
   * matches nobody.
   *
   * Same version rules as {@link generateUnsignedSetChainRateLimiterConfigs}: **v1.5.0 pools set
   * one lane per transaction**, and `fastFinality` is v2.0.0-only.
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to a different chain
   * @throws {@link CCTParamsInvalidError} if any param is invalid, or if `sender` is given and is
   * not the wallet's address, or the signer is neither the pool `owner` nor its (set)
   * `rateLimitAdmin`. On a **v1.5.1 or v1.6.0** pool an enabled rate limiter must additionally
   * satisfy `0 < rate < capacity`, so a `rate` of `0n` or a `rate` equal to `capacity` is rejected
   * there — v1.6.1 and v2.0.0 allow both. A **v1.5.0** pool accepts only a single-element
   * `updates`.
   * @throws {@link CCIPExecTxRevertedError} if the tx reverts on-chain
   * @throws {@link CCTTxFailedError} if submission fails before broadcast
   * @throws {@link CCTTxNotConfirmedError} if it is not confirmed in time
   * @example
   * ```typescript
   * const { hash } = await cct.setChainRateLimiterConfigs({
   *   poolAddress: '0xPool...',
   *   updates: [
   *     {
   *       remoteChainSelector: 16015286601757825753n, // ethereum-testnet-sepolia
   *       outboundRateLimiterConfig: { enabled: true, capacity: 1_000n * 10n ** 18n, rate: 10n * 10n ** 18n },
   *       inboundRateLimiterConfig: { enabled: true, capacity: 1_000n * 10n ** 18n, rate: 10n * 10n ** 18n },
   *       // fastFinality: true, // v2.0.0 pools only — targets the fast-finality buckets
   *     },
   *   ],
   *   wallet, // the pool owner or its rateLimitAdmin
   * })
   * ```
   */
  setChainRateLimiterConfigs(
    opts: EVMExecuteParams<SetChainRateLimiterConfigsParams>,
  ): Promise<TransactionResult> {
    return this.#setChainRateLimiterConfigs.execute(this.chain, opts)
  }

  /**
   * Reads the raw inbound and outbound token buckets of one lane of a token pool, at every
   * supported version.
   *
   * @remarks Unlike {@link getTokenPoolRemotes}, a disabled limiter is returned as is rather than
   * as `null`, with `lastUpdated` and `isEnabled` kept. Each bucket's `tokens` is the value the
   * contract returns, already refilled on-chain to the read block, not a stored balance; for the
   * same reason `lastUpdated` is the read block's timestamp. v1.5.0 to v1.6.1 read
   * `getCurrentInboundRateLimiterState(uint64)` and `getCurrentOutboundRateLimiterState(uint64)` in
   * parallel; v2.0.0 reads `getCurrentRateLimiterState(uint64, bool fastFinality)`, and
   * `fastFinality: true` selects its fast-finality buckets. The getters do not check the lane, so
   * the op reads `isSupportedChain` alongside them and rejects an unsupported lane instead of
   * returning zeroed buckets.
   *
   * @throws {@link CCTParamsInvalidError} if a parameter is invalid, `fastFinality` is set on a
   * pre-v2.0.0 pool, or the pool does not support `remoteChainSelector`
   * @throws {@link CCTContractTypeInvalidError} if the pool's reported type is not supported
   * @throws {@link CCTContractVersionUnsupportedError} if the pool reports an unknown version
   *
   * @example
   * ```ts
   * const cct = EVMTokenManager.fromChain(chain)
   * const { inbound, outbound } = await cct.getCurrentRateLimiterState({
   *   poolAddress: '0xPool...',
   *   remoteChainSelector: 16015286601757825753n,
   *   // fastFinality: true, // v2.0.0 pools only
   * })
   * console.log(outbound.isEnabled, outbound.tokens, outbound.capacity)
   * ```
   */
  getCurrentRateLimiterState(
    opts: GetCurrentRateLimiterStateParams,
  ): Promise<GetCurrentRateLimiterStateResult> {
    return this.#getCurrentRateLimiterState.query(this.chain, opts)
  }

  /**
   * Builds an unsigned pool `setRateLimitAdmin` tx (for multisig / offline signing): assigns the
   * role allowed to change the pool's rate limits alongside the owner. Probes the pool's on-chain
   * `typeAndVersion` to resolve its interface + encoder.
   * @remarks Owner-only, unlike the rate-limit *config* writes the pool also accepts from the
   * current `rateLimitAdmin` — this call assigns the role itself, so admitting the incumbent
   * admin would let it reassign or entrench its own privilege. When `sender` is supplied it is
   * checked against the pool's `owner()` before any calldata is built; omit it and no owner read
   * is made (nothing to compare against).
   *
   * A zero `newRateLimitAdmin` is accepted and clears the delegation, leaving the owner as the
   * only account that can change rate limits.
   *
   * A **v2.0.0** pool has no standalone `setRateLimitAdmin(address)`, so this reads
   * `getDynamicConfig()` and encodes `setDynamicConfig(router, newRateLimitAdmin, feeAdmin)`,
   * writing `router` and `feeAdmin` back as read. That calldata depends on chain state at build
   * time: if `router` or `feeAdmin` changes before a multisig signs, the tx writes the old value
   * back. Use {@link generateUnsignedSetDynamicConfig} for exact control over all three fields.
   * @throws {@link CCTParamsInvalidError} if any param is invalid, `poolAddress` is the zero
   * address, or `sender` is given and is not the pool owner
   * @throws {@link CCTContractVersionUnsupportedError} if the pool reports an unknown version
   * @example
   * ```typescript
   * // build only — sign later (multisig / offline). `sender` must be the pool owner.
   * const unsigned = await cct.generateUnsignedSetRateLimitAdmin({
   *   poolAddress: '0xPool...',
   *   newRateLimitAdmin: '0xOpsMultisig...',
   *   sender: '0xOwner...',
   * })
   * ```
   */
  generateUnsignedSetRateLimitAdmin(opts: SetRateLimitAdminParams): Promise<UnsignedEVMTx> {
    return this.#setRateLimitAdmin.generate(this.chain, opts)
  }

  /**
   * Assigns the pool's rate-limit admin role, signing + submitting with `opts.wallet`. `sender`
   * defaults to the wallet's address and must equal it — the wallet must be the pool owner.
   * @remarks On a v2.0.0 pool this writes `setDynamicConfig`, keeping the on-chain `router` and
   * `feeAdmin`; see {@link generateUnsignedSetRateLimitAdmin}.
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to a different chain
   * @throws {@link CCTParamsInvalidError} if any param is invalid, `sender` is given and is not
   * the wallet's address, or the wallet is not the pool owner
   * @throws {@link CCIPExecTxRevertedError} if the tx reverts on-chain
   * @throws {@link CCTTxFailedError} if submission fails before broadcast
   * @throws {@link CCTTxNotConfirmedError} if it is not confirmed in time
   * @example
   * ```typescript
   * const { hash } = await cct.setRateLimitAdmin({
   *   poolAddress: '0xPool...',
   *   newRateLimitAdmin: '0xOpsMultisig...',
   *   wallet,
   * })
   * ```
   */
  setRateLimitAdmin(opts: EVMExecuteParams<SetRateLimitAdminParams>): Promise<TransactionResult> {
    return this.#setRateLimitAdmin.execute(this.chain, opts)
  }

  /**
   * Reads a token pool's rate-limit admin: the account besides the owner that may call
   * {@link setChainRateLimiterConfigs}.
   * @remarks Works at every pool version: v1.5.0 to v1.6.1 read the standalone
   * `getRateLimitAdmin()`, v2.0.0 the `rateLimitAdmin` field of `getDynamicConfig()` (see
   * {@link getDynamicConfig}). Set it with {@link setRateLimitAdmin} before v2.0.0 and with
   * {@link setDynamicConfig} on v2.0.0.
   * @returns The rate-limit admin, checksummed. The zero address when the role is unset, meaning
   * only the owner may set rate limits.
   * @throws {@link CCTParamsInvalidError} if `poolAddress` is not a valid address
   * @throws {@link CCTContractTypeInvalidError} if the pool's reported type is not supported
   * @throws {@link CCTContractVersionUnsupportedError} if the pool reports an unknown version
   * @example
   * ```typescript
   * const rateLimitAdmin = await cct.getRateLimitAdmin({ poolAddress: '0xPool...' })
   * ```
   */
  getRateLimitAdmin(opts: GetRateLimitAdminParams): Promise<GetRateLimitAdminResult> {
    return this.#getRateLimitAdmin.query(this.chain, opts)
  }

  /**
   * Builds an unsigned pool `setDynamicConfig` tx (for multisig / offline signing): replaces a
   * **v2.0.0** pool's whole dynamic config — the `router` it accepts ramp calls from, plus the
   * `rateLimitAdmin` and `feeAdmin` delegate roles.
   * @remarks This is where the pre-2.0.0 `setRouter` / `setRateLimitAdmin` setters went: 2.0.0
   * removed them and writes all three fields together. Consequently **all three params are
   * required** — this op deliberately does *not* read `getDynamicConfig()` to fill in what the
   * caller omitted. The calldata has to be deterministic at build time: a multisig or cold wallet
   * may sign it days later, and a hidden read would bake a value that has since moved on-chain,
   * silently reverting an unrelated config change made in the interim.
   *
   * Read the current triple with {@link getTokenPoolState} and pass it back explicitly, so what
   * is signed is exactly what was reviewed. To change only `rateLimitAdmin` and accept that
   * trade-off, {@link generateUnsignedSetRateLimitAdmin} does the read for you at build time.
   *
   * Owner-only, for the same escalation reason as {@link generateUnsignedSetRateLimitAdmin}.
   * Zero `rateLimitAdmin` / `feeAdmin` clear those delegations; `router` must be non-zero, since
   * a zero router detaches the pool from CCIP rather than clearing a privilege.
   * @throws {@link CCTOperationUnsupportedError} on a pre-v2.0.0 pool, which has no
   * `setDynamicConfig` — use {@link generateUnsignedSetRateLimitAdmin} there
   * @throws {@link CCTParamsInvalidError} if any param is invalid, `poolAddress` or `router` is
   * the zero address, or `sender` is given and is not the pool owner
   * @throws {@link CCTContractVersionUnsupportedError} if the pool reports an unknown version
   * @example
   * ```typescript
   * // build only — sign later (multisig / offline). `sender` must be the pool owner.
   * const unsigned = await cct.generateUnsignedSetDynamicConfig({
   *   poolAddress: '0xPool...',
   *   router: '0xRouter...',
   *   rateLimitAdmin: '0xOpsMultisig...',
   *   feeAdmin: '0xFeeMultisig...',
   *   sender: '0xOwner...',
   * })
   * ```
   */
  generateUnsignedSetDynamicConfig(opts: SetDynamicConfigParams): Promise<UnsignedEVMTx> {
    return this.#setDynamicConfig.generate(this.chain, opts)
  }

  /**
   * Replaces a v2.0.0 pool's dynamic config, signing + submitting with `opts.wallet`. `sender`
   * defaults to the wallet's address and must equal it — the wallet must be the pool owner.
   * @remarks Writes all three fields in one call, so **all three params are required**: read the
   * current triple with {@link getTokenPoolState} and pass back whatever you are not changing, as
   * below. A missing field is a validation error, never "leave that one alone" — nothing is
   * backfilled from `getDynamicConfig()`; see {@link generateUnsignedSetDynamicConfig} for why.
   * To change only `rateLimitAdmin`, {@link setRateLimitAdmin} does that read for you at build
   * time.
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to a different chain
   * @throws {@link CCTOperationUnsupportedError} on a pre-v2.0.0 pool — use {@link setRateLimitAdmin}
   * @throws {@link CCTParamsInvalidError} if any param is invalid, `sender` is given and is not
   * the wallet's address, or the wallet is not the pool owner
   * @throws {@link CCIPExecTxRevertedError} if the tx reverts on-chain
   * @throws {@link CCTTxFailedError} if submission fails before broadcast
   * @throws {@link CCTTxNotConfirmedError} if it is not confirmed in time
   * @example
   * ```typescript
   * // change only rateLimitAdmin: read the current config and pass the rest back unchanged
   * const state = await cct.getTokenPoolState({ poolAddress: '0xPool...' })
   * if (state.version !== '2.0.0') throw new Error('pre-2.0.0 pool: use setRateLimitAdmin')
   * const { hash } = await cct.setDynamicConfig({
   *   poolAddress: '0xPool...',
   *   router: state.router,
   *   rateLimitAdmin: '0xOpsMultisig...',
   *   feeAdmin: state.feeAdmin,
   *   wallet,
   * })
   * ```
   */
  setDynamicConfig(opts: EVMExecuteParams<SetDynamicConfigParams>): Promise<TransactionResult> {
    return this.#setDynamicConfig.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned pool `setAllowedFinalityConfig` tx (for multisig / offline signing).
   * Configures the **v2.0.0-only** FTF minimum block depth and optional FCR/safe-finality mode.
   *
   * @remarks This replaces the whole finality config: `allowedFinality.finalityDepth` is an integer
   * in `[0, 65535]`, and `0` disables FTF; omitting `allowedFinality.finalitySafe` disables FCR.
   * To preserve one setting while changing the other, first call {@link getAllowedFinalityConfig}.
   * The pool owner is the only permitted caller; when `sender` is supplied it is checked against
   * `owner()` before calldata is returned.
   *
   * @throws {@link CCTContractTypeInvalidError} if the pool's reported type is not supported; on a
   * multi-token pool, the reason names `applyMultiTokenPoolTokenProfileUpdates`
   * @throws {@link CCTOperationUnsupportedError} on a pre-v2.0.0 pool
   * @throws {@link CCTParamsInvalidError} if a param is invalid, `poolAddress` is zero, or `sender`
   * is supplied and is not the pool owner
   * @throws {@link CCTContractVersionUnsupportedError} if the pool reports an unknown version
   *
   * @example
   * ```ts
   * const cct = EVMTokenManager.fromChain(chain)
   * const unsigned = await cct.generateUnsignedSetAllowedFinalityConfig({
   *   poolAddress: '0xPool...',
   *   allowedFinality: { finalityDepth: 5, finalitySafe: true },
   *   sender: '0xOwner...',
   * })
   * ```
   */
  generateUnsignedSetAllowedFinalityConfig(
    opts: SetAllowedFinalityConfigParams,
  ): Promise<UnsignedEVMTx> {
    return this.#setAllowedFinalityConfig.generate(this.chain, opts)
  }

  /**
   * Sets the finality modes a **v2.0.0** pool accepts, signing + submitting as its owner.
   *
   * @remarks This replaces the whole finality config: `allowedFinality.finalityDepth` is an integer
   * in `[0, 65535]`, and `0` disables FTF; omitting `allowedFinality.finalitySafe` disables FCR.
   * To preserve one setting while changing the other, first call {@link getAllowedFinalityConfig}.
   * `sender` defaults to the wallet address and, when supplied, must equal it.
   *
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to a different chain
   * @throws {@link CCTContractTypeInvalidError} if the pool's reported type is not supported; on a
   * multi-token pool, the reason names `applyMultiTokenPoolTokenProfileUpdates`
   * @throws {@link CCTOperationUnsupportedError} on a pre-v2.0.0 pool
   * @throws {@link CCTParamsInvalidError} if a param is invalid, `sender` differs from the wallet,
   * or the wallet is not the pool owner
   * @throws {@link CCTContractVersionUnsupportedError} if the pool reports an unknown version
   * @throws {@link CCIPExecTxRevertedError} if the tx reverts on-chain
   * @throws {@link CCTTxFailedError} if submission fails before broadcast
   * @throws {@link CCTTxNotConfirmedError} if it is not confirmed in time
   *
   * @example
   * ```ts
   * const cct = EVMTokenManager.fromChain(chain)
   * const { hash } = await cct.setAllowedFinalityConfig({
   *   poolAddress: '0xPool...',
   *   allowedFinality: { finalityDepth: 5, finalitySafe: true },
   *   wallet,
   * })
   * ```
   */
  setAllowedFinalityConfig(
    opts: EVMExecuteParams<SetAllowedFinalityConfigParams>,
  ): Promise<TransactionResult> {
    return this.#setAllowedFinalityConfig.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned **v2.0.0** pool token-transfer-fee update transaction.
   *
   * @remarks Each remote selector appears once across `updates` and `disables`. Every update must
   * set `isEnabled` to `true`; `disables` removes its config. The pool owner may submit it, and
   * `sender`, when supplied, is pre-flighted against that role.
   *
   * @throws {@link CCTContractTypeInvalidError} if the pool's reported type is not supported
   * @throws {@link CCTOperationUnsupportedError} on a pre-v2.0.0 pool
   * @throws {@link CCTParamsInvalidError} if a param is invalid or `sender` is not the pool owner
   * @throws {@link CCTContractVersionUnsupportedError} if the pool reports an unknown version
   *
   * @example
   * ```ts
   * const cct = EVMTokenManager.fromChain(chain)
   * const unsigned = await cct.generateUnsignedApplyTokenTransferFeeConfigUpdates({
   *   poolAddress: '0xPool...',
   *   updates: [{
   *     remoteChainSelector: 16015286601757825753n,
   *     tokenTransferFeeConfig: {
   *       destGasOverhead: 100_000,
   *       destBytesOverhead: 32,
   *       finalityFeeUSDCents: 10,
   *       fastFinalityFeeUSDCents: 20,
   *       finalityTransferFeeBps: 25,
   *       fastFinalityTransferFeeBps: 50,
   *       isEnabled: true,
   *     },
   *   }],
   *   disables: [],
   *   sender: '0xOwner...',
   * })
   * ```
   */
  generateUnsignedApplyTokenTransferFeeConfigUpdates(
    opts: ApplyTokenTransferFeeConfigUpdatesParams,
  ): Promise<UnsignedEVMTx> {
    return this.#applyTokenTransferFeeConfigUpdates.generate(this.chain, opts)
  }

  /**
   * Updates or disables token-transfer fees for destination chains on a **v2.0.0** pool.
   *
   * @remarks Each remote selector appears once across `updates` and `disables`. Every update must
   * set `isEnabled` to `true`; `disables` removes its config. The signing wallet must be the pool
   * owner.
   *
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to a different chain
   * @throws {@link CCTContractTypeInvalidError} if the pool's reported type is not supported
   * @throws {@link CCTOperationUnsupportedError} on a pre-v2.0.0 pool
   * @throws {@link CCTParamsInvalidError} if a param is invalid, `sender` differs from the wallet,
   * or the wallet holds neither role
   * @throws {@link CCTContractVersionUnsupportedError} if the pool reports an unknown version
   * @throws {@link CCIPExecTxRevertedError} if the tx reverts on-chain
   * @throws {@link CCTTxFailedError} if submission fails before broadcast
   * @throws {@link CCTTxNotConfirmedError} if it is not confirmed in time
   *
   * @example
   * ```ts
   * const cct = EVMTokenManager.fromChain(chain)
   * const { hash } = await cct.applyTokenTransferFeeConfigUpdates({
   *   poolAddress: '0xPool...',
   *   updates: [{
   *     remoteChainSelector: 16015286601757825753n,
   *     tokenTransferFeeConfig: {
   *       destGasOverhead: 100_000,
   *       destBytesOverhead: 32,
   *       finalityFeeUSDCents: 10,
   *       fastFinalityFeeUSDCents: 20,
   *       finalityTransferFeeBps: 25,
   *       fastFinalityTransferFeeBps: 50,
   *       isEnabled: true,
   *     },
   *   }],
   *   disables: [5009297550715157269n],
   *   wallet, // pool owner
   * })
   * ```
   */
  applyTokenTransferFeeConfigUpdates(
    opts: EVMExecuteParams<ApplyTokenTransferFeeConfigUpdatesParams>,
  ): Promise<TransactionResult> {
    return this.#applyTokenTransferFeeConfigUpdates.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned **v2.0.0** pool fee-token withdrawal transaction.
   *
   * @remarks The pool owner or delegated `feeAdmin` may transfer the full balances of the selected
   * fee tokens to `recipient`. On LockRelease pools, bridge liquidity remains in the external
   * lockbox and is not withdrawable here.
   *
   * @throws {@link CCTContractTypeInvalidError} if the pool's reported type is not supported
   * @throws {@link CCTOperationUnsupportedError} on a pre-v2.0.0 pool
   * @throws {@link CCTParamsInvalidError} if a param is invalid or `sender` holds neither role
   * @throws {@link CCTContractVersionUnsupportedError} if the pool reports an unknown version
   *
   * @example
   * ```ts
   * const cct = EVMTokenManager.fromChain(chain)
   * const unsigned = await cct.generateUnsignedWithdrawFeeTokens({
   *   poolAddress: '0xPool...',
   *   feeTokens: ['0xFeeToken...'],
   *   recipient: '0xRecipient...',
   *   sender: '0xFeeAdmin...',
   * })
   * ```
   */
  generateUnsignedWithdrawFeeTokens(opts: WithdrawFeeTokensParams): Promise<UnsignedEVMTx> {
    return this.#withdrawFeeTokens.generate(this.chain, opts)
  }

  /**
   * Withdraws the selected fee-token balances from a **v2.0.0** pool to `recipient`.
   *
   * @remarks The signing wallet must be the pool owner or delegated `feeAdmin`.
   *
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to a different chain
   * @throws {@link CCTContractTypeInvalidError} if the pool's reported type is not supported
   * @throws {@link CCTOperationUnsupportedError} on a pre-v2.0.0 pool
   * @throws {@link CCTParamsInvalidError} if a param is invalid, `sender` differs from the wallet,
   * or the wallet holds neither role
   * @throws {@link CCTContractVersionUnsupportedError} if the pool reports an unknown version
   * @throws {@link CCIPExecTxRevertedError} if the tx reverts on-chain
   * @throws {@link CCTTxFailedError} if submission fails before broadcast
   * @throws {@link CCTTxNotConfirmedError} if it is not confirmed in time
   *
   * @example
   * ```ts
   * const cct = EVMTokenManager.fromChain(chain)
   * const { hash } = await cct.withdrawFeeTokens({
   *   poolAddress: '0xPool...',
   *   feeTokens: ['0xFeeToken...'],
   *   recipient: '0xRecipient...',
   *   wallet, // pool owner or configured feeAdmin
   * })
   * ```
   */
  withdrawFeeTokens(opts: EVMExecuteParams<WithdrawFeeTokensParams>): Promise<TransactionResult> {
    return this.#withdrawFeeTokens.execute(this.chain, opts)
  }

  /**
   * Reads the finality modes a **v2.0.0+** pool accepts.
   *
   * @remarks `finalityDepth` is the FTF minimum block depth (`0` when disabled); `finalitySafe`
   * is `true` when FCR/safe finality is allowed.
   *
   * @throws {@link CCTParamsInvalidError} if `poolAddress` is not a valid address
   * @throws {@link CCTContractTypeInvalidError} if the pool's reported type is not supported
   * @throws {@link CCTOperationUnsupportedError} on a pre-v2.0.0 pool
   * @throws {@link CCTContractVersionUnsupportedError} if the pool reports an unknown version
   *
   * @example
   * ```ts
   * const cct = EVMTokenManager.fromChain(chain)
   * const allowedFinality = await cct.getAllowedFinalityConfig({ poolAddress: '0xPool...' })
   * ```
   */
  getAllowedFinalityConfig(
    opts: GetAllowedFinalityConfigParams,
  ): Promise<GetAllowedFinalityConfigResult> {
    return this.#getAllowedFinalityConfig.query(this.chain, opts)
  }

  /**
   * Builds an unsigned `AdvancedPoolHooks` deployment tx (for multisig / offline signing).
   *
   * @remarks A v2.0.0 pool holds no sender allowlist and no CCV configuration itself — both live
   * on this contract. Deploy it, then bind it with {@link updateAdvancedPoolHooks} (or pass its
   * address as `deployTokenPool`'s `advancedPoolHooks`). The hooks' configuration methods take
   * the hooks' own `advancedPoolHooks` or a bound pool's `poolAddress`, so hooks can be configured
   * before binding.
   * @remarks The deployed address is only known once mined, so it is NOT returned here — use
   * {@link deployAdvancedPoolHooks} to receive it. The same applies to the constructor args
   * needed for explorer verification.
   * @remarks `allowlist` is a permanent choice: omitting it (or passing `[]`) disables the
   * allowlist for the contract's whole lifetime. See {@link DeployAdvancedPoolHooksParams}.
   *
   * @throws {@link CCTParamsInvalidError} if any address is invalid, zero or duplicated, or
   * `thresholdAmount` is not a `uint256`
   *
   * @example
   * ```ts
   * const cct = EVMTokenManager.fromChain(chain)
   * // allowlist, thresholdAmount and policyEngine default to off
   * const unsigned = await cct.generateUnsignedDeployAdvancedPoolHooks({
   *   authorizedCallers: ['0xPool...'],
   *   sender: '0xDeployer...',
   * })
   * ```
   */
  generateUnsignedDeployAdvancedPoolHooks(
    opts: DeployAdvancedPoolHooksParams,
  ): Promise<UnsignedEVMTx> {
    return this.#deployAdvancedPoolHooks.generate(this.chain, opts)
  }

  /**
   * Deploys an `AdvancedPoolHooks` contract: the allowlist + CCV + policy-engine layer a v2.0.0
   * pool delegates to.
   *
   * @remarks Returns the deployed address plus the `verification` input (contract name and
   * ABI-encoded constructor args) a block explorer needs to verify the source.
   * @remarks Binding the pool ({@link updateAdvancedPoolHooks}) and authorizing it on the hooks
   * are independent: list every pool in `authorizedCallers` here, or add them later with the
   * hooks' own `applyAuthorizedCallerUpdates`, otherwise transfers revert `UnauthorizedCaller`.
   *
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to a different chain
   * @throws {@link CCTParamsInvalidError} if any address is invalid, zero or duplicated, or
   * `thresholdAmount` is not a `uint256`
   * @throws {@link CCTTxFailedError} if the tx reverts, fails, or mines without an address
   *
   * @example
   * ```ts
   * const cct = EVMTokenManager.fromChain(chain)
   * // thresholdAmount and policyEngine default to off
   * const { hash, contractAddress, verification } = await cct.deployAdvancedPoolHooks({
   *   allowlist: ['0xSender...'],
   *   authorizedCallers: ['0xPool...'],
   *   wallet,
   * })
   * ```
   */
  deployAdvancedPoolHooks(
    opts: EVMExecuteParams<DeployAdvancedPoolHooksParams>,
  ): Promise<DeployResult> {
    return this.#deployAdvancedPoolHooks.execute(this.chain, opts)
  }

  /**
   * Reads one remote chain's complete CCV config from `AdvancedPoolHooks`.
   *
   * @remarks An all-empty result is normal: the selector has no configured requirements. Base
   * lists apply to every transfer; threshold lists add requirements at or above the hooks'
   * threshold amount. `address(0)` selects the default CCV.
   *
   * @throws {@link CCTParamsInvalidError} if the target or `remoteChainSelector` is invalid, or
   * `poolAddress` has no hooks bound
   * @throws {@link CCTContractTypeInvalidError} if the target is not `AdvancedPoolHooks`
   * @throws {@link CCTOperationUnsupportedError} if `poolAddress` is a pre-v2.0.0 pool
   * @example
   * ```ts
   * const cct = EVMTokenManager.fromChain(chain)
   * const config = await cct.getCCVConfig({
   *   advancedPoolHooks: '0xHooks...',
   *   remoteChainSelector: 5009297550715157269n,
   * })
   * ```
   */
  getCCVConfig(opts: GetCCVConfigParams): Promise<GetCCVConfigResult> {
    return this.#getCCVConfig.query(this.chain, opts)
  }

  /**
   * Lists every remote chain with a non-empty base CCV config.
   *
   * @remarks The result follows the contract's enumerable-set order, which is not a stable sort.
   * A config with only threshold CCVs cannot exist; threshold CCVs require a base list.
   *
   * @throws {@link CCTParamsInvalidError} if the target is invalid, or `poolAddress` has no hooks
   * bound
   * @throws {@link CCTContractTypeInvalidError} if the target is not `AdvancedPoolHooks`
   * @throws {@link CCTOperationUnsupportedError} if `poolAddress` is a pre-v2.0.0 pool
   * @example
   * ```ts
   * const cct = EVMTokenManager.fromChain(chain)
   * const configs = await cct.getAllCCVConfigs({ advancedPoolHooks: '0xHooks...' })
   * ```
   */
  getAllCCVConfigs(opts: GetAllCCVConfigsParams): Promise<GetAllCCVConfigsResult> {
    return this.#getAllCCVConfigs.query(this.chain, opts)
  }

  /**
   * Resolves the CCVs required for a proposed inbound or outbound transfer.
   *
   * @remarks This is the hooks contract's current decision for the selector, amount, and direction;
   * it includes threshold CCVs when the amount reaches the configured threshold. The standard
   * `AdvancedPoolHooks` ignores the interface's token/finality/extra-data arguments, so this query
   * supplies their neutral values internally.
   *
   * @throws {@link CCTParamsInvalidError} if a param is invalid, or `poolAddress` has no hooks bound
   * @throws {@link CCTContractTypeInvalidError} if the target is not `AdvancedPoolHooks`
   * @throws {@link CCTOperationUnsupportedError} if `poolAddress` is a pre-v2.0.0 pool
   * @example
   * ```ts
   * const cct = EVMTokenManager.fromChain(chain)
   * const ccvs = await cct.getRequiredCCVs({
   *   advancedPoolHooks: '0xHooks...',
   *   remoteChainSelector: 5009297550715157269n,
   *   amount: 1_000_000n,
   *   direction: 'outbound',
   * })
   * ```
   */
  getRequiredCCVs(opts: GetRequiredCCVsParams): Promise<GetRequiredCCVsResult> {
    return this.#getRequiredCCVs.query(this.chain, opts)
  }

  /**
   * Builds an unsigned `applyCCVConfigUpdates` tx (for multisig / offline signing); use
   * {@link applyCCVConfigUpdates} to sign and submit it directly.
   *
   * @remarks Each entry replaces one remote chain's complete base and threshold CCV lists.
   * Threshold lists require a non-empty matching base list; CCVs cannot repeat within or across
   * those paired lists. `address(0)` in any list selects the default CCV. The target is probed
   * to confirm it reports `AdvancedPoolHooks` before calldata is returned.
   *
   * @throws {@link CCTContractTypeInvalidError} if the target is not an
   * `AdvancedPoolHooks` contract
   * @throws {@link CCTOperationUnsupportedError} if `poolAddress` is a pre-v2.0.0 pool
   * @throws {@link CCTParamsInvalidError} if a param is invalid, CCVs are duplicated, a threshold
   * list lacks base CCVs, `poolAddress` has no hooks bound, or `sender` is not the hooks owner
   *
   * @example
   * ```ts
   * const cct = EVMTokenManager.fromChain(chain)
   * const unsigned = await cct.generateUnsignedApplyCCVConfigUpdates({
   *   advancedPoolHooks: '0xHooks...',
   *   ccvConfigArgs: [{
   *     remoteChainSelector: 5009297550715157269n,
   *     outboundCCVs: ['0xCCV...'],
   *     thresholdOutboundCCVs: [],
   *     inboundCCVs: [],
   *     thresholdInboundCCVs: []
   *   }],
   *   sender: '0xOwner...',
   * })
   * ```
   */
  generateUnsignedApplyCCVConfigUpdates(opts: ApplyCCVConfigUpdatesParams): Promise<UnsignedEVMTx> {
    return this.#applyCCVConfigUpdates.generate(this.chain, opts)
  }

  /**
   * Replaces per-chain CCV requirements, signing + submitting as the hooks owner. Use
   * {@link generateUnsignedApplyCCVConfigUpdates} for multisig or offline signing.
   *
   * @remarks Base CCVs apply to every transfer; threshold CCVs add requirements only above the
   * hooks' configured threshold. `sender` defaults to the wallet address and, when supplied,
   * must equal it. `address(0)` in any list selects the default CCV. The target is probed to
   * confirm it is an `AdvancedPoolHooks` contract.
   *
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to a different chain
   * @throws {@link CCTContractTypeInvalidError} if the target is not an
   * `AdvancedPoolHooks` contract
   * @throws {@link CCTOperationUnsupportedError} if `poolAddress` is a pre-v2.0.0 pool
   * @throws {@link CCTParamsInvalidError} if a param is invalid, CCVs are duplicated, a threshold
   * list lacks base CCVs, `poolAddress` has no hooks bound, `sender` differs from the wallet, or
   * the wallet is not the hooks owner
   * @throws {@link CCIPExecTxRevertedError} if the tx reverts on-chain
   * @throws {@link CCTTxFailedError} if submission fails before broadcast
   * @throws {@link CCTTxNotConfirmedError} if it is not confirmed in time
   *
   * @example
   * ```ts
   * const cct = EVMTokenManager.fromChain(chain)
   * const { hash } = await cct.applyCCVConfigUpdates({
   *   advancedPoolHooks: '0xHooks...',
   *   ccvConfigArgs: [{
   *     remoteChainSelector: 5009297550715157269n,
   *     outboundCCVs: ['0xCCV...'],
   *     thresholdOutboundCCVs: [],
   *     inboundCCVs: [],
   *     thresholdInboundCCVs: []
   *   }],
   *   wallet,
   * })
   * ```
   */
  applyCCVConfigUpdates(
    opts: EVMExecuteParams<ApplyCCVConfigUpdatesParams>,
  ): Promise<TransactionResult> {
    return this.#applyCCVConfigUpdates.execute(this.chain, opts)
  }

  /**
   * Lists callers authorized for hooks preflight and postflight checks.
   *
   * @throws {@link CCTParamsInvalidError} if the target is invalid, or `poolAddress` has no hooks
   * bound
   * @throws {@link CCTContractTypeInvalidError} if the target is not `AdvancedPoolHooks`
   * @throws {@link CCTOperationUnsupportedError} if `poolAddress` is a pre-v2.0.0 pool
   *
   * @example
   * ```ts
   * const callers = await cct.getAllAdvancedPoolHooksAuthorizedCallers({
   *   advancedPoolHooks: '0xHooks...',
   * })
   * ```
   */
  getAllAdvancedPoolHooksAuthorizedCallers(
    opts: GetAllAdvancedPoolHooksAuthorizedCallersParams,
  ): Promise<GetAllAdvancedPoolHooksAuthorizedCallersResult> {
    return this.#getAllAdvancedPoolHooksAuthorizedCallers.query(this.chain, opts)
  }

  /**
   * Reads the hooks policy engine; the zero address means policy checks are disabled.
   *
   * @throws {@link CCTParamsInvalidError} if the target is invalid, or `poolAddress` has no hooks
   * bound
   * @throws {@link CCTContractTypeInvalidError} if the target is not `AdvancedPoolHooks`
   * @throws {@link CCTOperationUnsupportedError} if `poolAddress` is a pre-v2.0.0 pool
   *
   * @example
   * ```ts
   * const policyEngine = await cct.getPolicyEngine({ advancedPoolHooks: '0xHooks...' })
   * ```
   */
  getPolicyEngine(opts: GetPolicyEngineParams): Promise<GetPolicyEngineResult> {
    return this.#getPolicyEngine.query(this.chain, opts)
  }

  /**
   * Reads the amount at which additional CCVs apply; zero means they are disabled.
   *
   * @throws {@link CCTParamsInvalidError} if the target is invalid, or `poolAddress` has no hooks
   * bound
   * @throws {@link CCTContractTypeInvalidError} if the target is not `AdvancedPoolHooks`
   * @throws {@link CCTOperationUnsupportedError} if `poolAddress` is a pre-v2.0.0 pool
   *
   * @example
   * ```ts
   * const thresholdAmount = await cct.getThresholdAmount({ advancedPoolHooks: '0xHooks...' })
   * ```
   */
  getThresholdAmount(opts: GetThresholdAmountParams): Promise<GetThresholdAmountResult> {
    return this.#getThresholdAmount.query(this.chain, opts)
  }

  /**
   * Builds an unsigned authorized-caller update for an `AdvancedPoolHooks`; use
   * {@link updateAdvancedPoolHooksAuthorizedCallers} to sign and submit it directly.
   *
   * @remarks Caller arrays reject duplicates (including different address casing). Removes run
   * before adds, so a caller present in both lists remains authorized. The hooks target and
   * supplied owner are pre-flighted before calldata is returned.
   *
   * @throws {@link CCTContractTypeInvalidError} if the target is not an
   * `AdvancedPoolHooks` contract
   * @throws {@link CCTOperationUnsupportedError} if `poolAddress` is a pre-v2.0.0 pool
   * @throws {@link CCTParamsInvalidError} if a param is invalid, `poolAddress` has no hooks bound,
   * or `sender` is not the hooks owner
   *
   * @example
   * ```ts
   * const cct = EVMTokenManager.fromChain(chain)
   * const unsigned = await cct.generateUnsignedUpdateAdvancedPoolHooksAuthorizedCallers({
   *   advancedPoolHooks: '0xHooks...',
   *   addedCallers: ['0xPool...'],
   *   sender: '0xOwner...',
   * })
   * ```
   */
  generateUnsignedUpdateAdvancedPoolHooksAuthorizedCallers(
    opts: UpdateAdvancedPoolHooksAuthorizedCallersParams,
  ): Promise<UnsignedEVMTx> {
    return this.#updateAdvancedPoolHooksAuthorizedCallers.generate(this.chain, opts)
  }

  /**
   * Updates callers permitted to invoke hooks checks, signing + submitting as the hooks owner.
   * Use {@link generateUnsignedUpdateAdvancedPoolHooksAuthorizedCallers} for multisig or offline signing.
   *
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCTContractTypeInvalidError} if the target is not an
   * `AdvancedPoolHooks` contract
   * @throws {@link CCTOperationUnsupportedError} if `poolAddress` is a pre-v2.0.0 pool
   * @throws {@link CCTParamsInvalidError} if a param is invalid, `poolAddress` has no hooks bound,
   * `sender` differs from the wallet, or the wallet is not the hooks owner
   * @throws {@link CCIPExecTxRevertedError} if the transaction reverts on-chain
   * @throws {@link CCTTxFailedError} if submission fails before broadcast
   * @throws {@link CCTTxNotConfirmedError} if it is not confirmed in time
   *
   * @example
   * ```ts
   * const cct = EVMTokenManager.fromChain(chain)
   * const { hash } = await cct.updateAdvancedPoolHooksAuthorizedCallers({
   *   advancedPoolHooks: '0xHooks...',
   *   addedCallers: ['0xPool...'],
   *   wallet,
   * })
   * ```
   */
  updateAdvancedPoolHooksAuthorizedCallers(
    opts: EVMExecuteParams<UpdateAdvancedPoolHooksAuthorizedCallersParams>,
  ): Promise<TransactionResult> {
    return this.#updateAdvancedPoolHooksAuthorizedCallers.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned `setPolicyEngine` tx for an `AdvancedPoolHooks`; use
   * {@link setPolicyEngine} to sign and submit it directly.
   *
   * @remarks The zero address disables policy checks. A non-zero engine must have deployed code
   * and implement `attach()` / `detach()`; code presence alone cannot verify that interface. The
   * target is probed to confirm it reports `AdvancedPoolHooks`. When `sender` is supplied, it must
   * be the current hooks owner.
   *
   * @throws {@link CCTContractTypeInvalidError} if the target is not an
   * `AdvancedPoolHooks` contract
   * @throws {@link CCTOperationUnsupportedError} if `poolAddress` is a pre-v2.0.0 pool
   * @throws {@link CCTParamsInvalidError} if a param is invalid, `poolAddress` has no hooks bound,
   * a non-zero engine has no deployed code, or `sender` is not the hooks owner
   *
   * @example
   * ```ts
   * const cct = EVMTokenManager.fromChain(chain)
   * const unsigned = await cct.generateUnsignedSetPolicyEngine({
   *   advancedPoolHooks: '0xHooks...',
   *   newPolicyEngine: '0xPolicyEngine...',
   *   sender: '0xOwner...',
   * })
   * ```
   */
  generateUnsignedSetPolicyEngine(opts: SetPolicyEngineParams): Promise<UnsignedEVMTx> {
    return this.#setPolicyEngine.generate(this.chain, opts)
  }

  /**
   * Attaches a policy engine to an `AdvancedPoolHooks`, signing + submitting as its owner. Pass
   * the zero address to disable policy checks. Use {@link generateUnsignedSetPolicyEngine} for
   * multisig or offline signing.
   *
   * @remarks The hooks contract detaches the old engine before attaching the new one. A reverting
   * old-engine detach reverts this transaction; use the contract's explicit recovery setter if
   * that is intentional.
   *
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCTContractTypeInvalidError} if the target is not an
   * `AdvancedPoolHooks` contract
   * @throws {@link CCTOperationUnsupportedError} if `poolAddress` is a pre-v2.0.0 pool
   * @throws {@link CCTParamsInvalidError} if a param is invalid, `poolAddress` has no hooks bound,
   * a non-zero engine has no deployed code, `sender` differs from the wallet, or the wallet is not
   * the hooks owner
   * @throws {@link CCIPExecTxRevertedError} if the transaction reverts on-chain
   * @throws {@link CCTTxFailedError} if submission fails before broadcast
   * @throws {@link CCTTxNotConfirmedError} if it is not confirmed in time
   *
   * @example
   * ```ts
   * const cct = EVMTokenManager.fromChain(chain)
   * const { hash } = await cct.setPolicyEngine({
   *   advancedPoolHooks: '0xHooks...',
   *   newPolicyEngine: '0xPolicyEngine...',
   *   wallet,
   * })
   * ```
   */
  setPolicyEngine(opts: EVMExecuteParams<SetPolicyEngineParams>): Promise<TransactionResult> {
    return this.#setPolicyEngine.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned `setThresholdAmount` tx for an `AdvancedPoolHooks`; use
   * {@link setThresholdAmount} to sign and submit it directly.
   *
   * @remarks Zero disables threshold CCVs; base CCVs continue to apply. The target is probed to
   * confirm it reports `AdvancedPoolHooks`; when `sender` is supplied, it must be the current
   * hooks owner.
   *
   * @throws {@link CCTContractTypeInvalidError} if the target is not an
   * `AdvancedPoolHooks` contract
   * @throws {@link CCTOperationUnsupportedError} if `poolAddress` is a pre-v2.0.0 pool
   * @throws {@link CCTParamsInvalidError} if a param is invalid, `poolAddress` has no hooks bound,
   * or `sender` is not the hooks owner
   *
   * @example
   * ```ts
   * const cct = EVMTokenManager.fromChain(chain)
   * const unsigned = await cct.generateUnsignedSetThresholdAmount({
   *   advancedPoolHooks: '0xHooks...',
   *   thresholdAmount: 1_000_000n,
   *   sender: '0xOwner...',
   * })
   * ```
   */
  generateUnsignedSetThresholdAmount(opts: SetThresholdAmountParams): Promise<UnsignedEVMTx> {
    return this.#setThresholdAmount.generate(this.chain, opts)
  }

  /**
   * Sets the amount at which an `AdvancedPoolHooks` requires additional CCVs, signing + submitting
   * as its owner. Pass zero to disable threshold CCVs. Use
   * {@link generateUnsignedSetThresholdAmount} for multisig or offline signing.
   *
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCTContractTypeInvalidError} if the target is not an
   * `AdvancedPoolHooks` contract
   * @throws {@link CCTOperationUnsupportedError} if `poolAddress` is a pre-v2.0.0 pool
   * @throws {@link CCTParamsInvalidError} if a param is invalid, `poolAddress` has no hooks bound,
   * `sender` differs from the wallet, or the wallet is not the hooks owner
   * @throws {@link CCIPExecTxRevertedError} if the transaction reverts on-chain
   * @throws {@link CCTTxFailedError} if submission fails before broadcast
   * @throws {@link CCTTxNotConfirmedError} if it is not confirmed in time
   *
   * @example
   * ```ts
   * const cct = EVMTokenManager.fromChain(chain)
   * const { hash } = await cct.setThresholdAmount({
   *   advancedPoolHooks: '0xHooks...',
   *   thresholdAmount: 1_000_000n,
   *   wallet,
   * })
   * ```
   */
  setThresholdAmount(opts: EVMExecuteParams<SetThresholdAmountParams>): Promise<TransactionResult> {
    return this.#setThresholdAmount.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned pool `updateAdvancedPoolHooks` tx (for multisig / offline signing):
   * points a **v2.0.0** pool at an `AdvancedPoolHooks` contract, or detaches the current one
   * with the zero address.
   *
   * @remarks Unlike a LockRelease pool's `lockBox`, which the constructor fixes in an
   * `immutable` slot with no setter, the hooks binding is a plain storage slot this op
   * overwrites — a mis-bound lockbox needs a new pool, a mis-bound hooks contract needs one
   * transaction. Do not assume the two ctor args behave alike.
   * @remarks Read the current binding with {@link getAdvancedPoolHooks} first: a re-point to the
   * address already bound is rejected rather than burned as a no-op transaction.
   * @remarks A non-zero target is probed and must report `typeAndVersion() == "AdvancedPoolHooks
   * …"`. The pool accepts any address, so this catches an EOA or a mis-pasted token/router/pool
   * address that would otherwise brick every transfer through the pool.
   *
   * @throws {@link CCTParamsInvalidError} if `poolAddress` is zero/invalid, `advancedPoolHooks`
   * is invalid, the pool is already bound to it, or `sender` is not the pool owner
   * @throws {@link CCTContractTypeInvalidError} if the pool's reported type is not supported,
   * or a non-zero `advancedPoolHooks` is not an `AdvancedPoolHooks` contract
   * @throws {@link CCTOperationUnsupportedError} on a pre-v2.0.0 pool
   * @throws {@link CCTContractVersionUnsupportedError} if the pool reports an unknown version
   *
   * @example
   * ```ts
   * const cct = EVMTokenManager.fromChain(chain)
   * const unsigned = await cct.generateUnsignedUpdateAdvancedPoolHooks({
   *   poolAddress: '0xPool...',
   *   advancedPoolHooks: '0xHooks...',
   *   sender: '0xOwner...',
   * })
   * ```
   */
  generateUnsignedUpdateAdvancedPoolHooks(
    opts: UpdateAdvancedPoolHooksParams,
  ): Promise<UnsignedEVMTx> {
    return this.#updateAdvancedPoolHooks.generate(this.chain, opts)
  }

  /**
   * Points a **v2.0.0** pool at an `AdvancedPoolHooks` contract, or detaches the current one
   * with the zero address. Owner-only.
   *
   * @remarks This moves the pool's entire allowlist and CCV posture in one transaction: the new
   * contract's configuration takes effect for the next transfer, and the old one's stops
   * applying. Detaching leaves the pool enforcing neither.
   * @remarks The binding is re-pointable, in deliberate contrast to `i_lockBox` — see
   * {@link generateUnsignedUpdateAdvancedPoolHooks}.
   *
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to a different chain
   * @throws {@link CCTContractTypeInvalidError} if the pool's reported type is not supported,
   * or a non-zero `advancedPoolHooks` is not an `AdvancedPoolHooks` contract
   * @throws {@link CCTOperationUnsupportedError} on a pre-v2.0.0 pool
   * @throws {@link CCTParamsInvalidError} if `poolAddress` is zero/invalid, `advancedPoolHooks`
   * is invalid, the pool is already bound to it, or `sender` differs from the wallet
   * @throws {@link CCTContractVersionUnsupportedError} if the pool reports an unknown version
   * @throws {@link CCIPExecTxRevertedError} if the tx reverts on-chain
   * @throws {@link CCTTxFailedError} if submission fails before broadcast
   *
   * @example
   * ```ts
   * const cct = EVMTokenManager.fromChain(chain)
   * const { hash } = await cct.updateAdvancedPoolHooks({
   *   poolAddress: '0xPool...',
   *   advancedPoolHooks: '0xHooks...',
   *   wallet,
   * })
   * ```
   */
  updateAdvancedPoolHooks(
    opts: EVMExecuteParams<UpdateAdvancedPoolHooksParams>,
  ): Promise<TransactionResult> {
    return this.#updateAdvancedPoolHooks.execute(this.chain, opts)
  }

  /**
   * Reads the `AdvancedPoolHooks` contract a **v2.0.0+** pool is bound to.
   *
   * @remarks The zero address is a normal result: no hooks are bound, so the pool enforces no
   * sender allowlist and no CCV requirements.
   *
   * @throws {@link CCTParamsInvalidError} if `poolAddress` is not a valid address
   * @throws {@link CCTContractTypeInvalidError} if the pool's reported type is not supported
   * @throws {@link CCTOperationUnsupportedError} on a pre-v2.0.0 pool
   * @throws {@link CCTContractVersionUnsupportedError} if the pool reports an unknown version
   *
   * @example
   * ```ts
   * const cct = EVMTokenManager.fromChain(chain)
   * const hooks = await cct.getAdvancedPoolHooks({ poolAddress: '0xPool...' })
   * if (hooks === ZeroAddress) console.log('pool enforces no allowlist or CCV requirements')
   * ```
   */
  getAdvancedPoolHooks(opts: GetAdvancedPoolHooksParams): Promise<GetAdvancedPoolHooksResult> {
    return this.#getAdvancedPoolHooks.query(this.chain, opts)
  }

  /**
   * Reads a **v2.0.0+** pool's router and delegated admin roles.
   *
   * @throws {@link CCTParamsInvalidError} if `poolAddress` is not a valid address
   * @throws {@link CCTContractTypeInvalidError} if the pool's reported type is not supported
   * @throws {@link CCTOperationUnsupportedError} on a pre-v2.0.0 pool
   * @throws {@link CCTContractVersionUnsupportedError} if the pool reports an unknown version
   *
   * @example
   * ```ts
   * const cct = EVMTokenManager.fromChain(chain)
   * const config = await cct.getDynamicConfig({ poolAddress: '0xPool...' })
   * ```
   */
  getDynamicConfig(opts: GetDynamicConfigParams): Promise<GetDynamicConfigResult> {
    return this.#getDynamicConfig.query(this.chain, opts)
  }

  /**
   * Reads the fee parameters a **v2.0.0+** pool applies to a destination chain and finality.
   *
   * @remarks `getFee` reports the configured USD-cent and basis-point values, not a fee amount.
   * `finality` defaults to `'finalized'`. On a multi-token pool pass `tokenAddress` (it keys every
   * lane by token); a lane without a fee record throws there, since a send would revert. For the
   * amount the receiver gets, use `getMultiTokenPoolTransferQuote`.
   *
   * @throws {@link CCTParamsInvalidError} if a parameter is invalid, or a multi-token pool lane has
   * no fee record
   * @throws {@link CCIPLocalTokenRequiredError} if the pool is a multi-token pool and
   * `tokenAddress`
   * is omitted
   * @throws {@link CCTContractTypeInvalidError} if the pool's reported type is not supported
   * @throws {@link CCTOperationUnsupportedError} on a pre-v2.0.0 pool
   * @throws {@link CCTContractVersionUnsupportedError} if the pool reports an unknown version
   *
   * @example
   * ```ts
   * const cct = EVMTokenManager.fromChain(chain)
   * const fee = await cct.getFee({
   *   poolAddress: '0xPool...',
   *   remoteChainSelector: 16015286601757825753n,
   * })
   * ```
   */
  getFee(opts: GetFeeParams): Promise<GetFeeResult> {
    return this.#getFee.query(this.chain, opts)
  }

  /**
   * Reads token-transfer fee configuration for a destination chain from a **v2.0.0+** pool.
   *
   * @remarks The pool token is read automatically. `finality` and `tokenArgs` default to
   * `'finalized'` and `'0x'`, respectively, which are correct for standard pools. A multi-token
   * pool
   * serves many tokens: pass `tokenAddress` there.
   *
   * @throws {@link CCIPLocalTokenRequiredError} if the pool is a multi-token pool and
   * `tokenAddress`
   * is omitted
   * @throws {@link CCTParamsInvalidError} if a parameter is invalid
   * @throws {@link CCTContractTypeInvalidError} if the pool's reported type is not supported
   * @throws {@link CCTOperationUnsupportedError} on a pre-v2.0.0 pool
   * @throws {@link CCTContractVersionUnsupportedError} if the pool reports an unknown version
   *
   * @example
   * ```ts
   * const cct = EVMTokenManager.fromChain(chain)
   * const config = await cct.getTokenTransferFeeConfig({
   *   poolAddress: '0xPool...',
   *   remoteChainSelector: 16015286601757825753n,
   * })
   * ```
   */
  getTokenTransferFeeConfig(
    opts: GetTokenTransferFeeConfigParams,
  ): Promise<GetTokenTransferFeeConfigResult> {
    return this.#getTokenTransferFeeConfig.query(this.chain, opts)
  }

  /**
   * Reads token-transfer fee configuration for every lane a **v2.0.0+** pool supports, each with
   * its `remoteChainSelector`.
   *
   * @remarks The all-lanes variant of {@link getTokenTransferFeeConfig}: reads `getToken()` and
   * `getSupportedChains()` once, then each lane's `getTokenTransferFeeConfig` in parallel, with the
   * same `finality` and `tokenArgs` (defaults `'finalized'` and `'0x'`) for every lane. Lanes come
   * back in `getSupportedChains()` order, like {@link getAllSiloedLockboxConfigs}; `[]` when none
   * is supported.
   *
   * @throws {@link CCTParamsInvalidError} if a parameter is invalid
   * @throws {@link CCTContractTypeInvalidError} if the pool's reported type is not supported
   * @throws {@link CCTOperationUnsupportedError} on a pre-v2.0.0 pool
   * @throws {@link CCTContractVersionUnsupportedError} if the pool reports an unknown version
   *
   * @example
   * ```ts
   * const cct = EVMTokenManager.fromChain(chain)
   * const configs = await cct.getAllTokenTransferFeeConfigs({ poolAddress: '0xPool...' })
   * for (const { remoteChainSelector, isEnabled } of configs) {
   *   console.log(remoteChainSelector, isEnabled)
   * }
   * ```
   */
  getAllTokenTransferFeeConfigs(
    opts: GetAllTokenTransferFeeConfigsParams,
  ): Promise<GetAllTokenTransferFeeConfigsResult> {
    return this.#getAllTokenTransferFeeConfigs.query(this.chain, opts)
  }

  /**
   * Builds an unsigned ERC-20 `approve` tx (for multisig / offline signing): grants `spender` an
   * allowance over `sender`'s tokens.
   * @remarks The prerequisite for {@link generateUnsignedProvideLiquidity} — a pool deposits with
   * `safeTransferFrom`, so a rebalancer must approve the **pool** for at least the deposit first,
   * or the deposit reverts `ERC20InsufficientAllowance`. The cross-family counterpart of Solana's
   * `approveToken`, which delegates SPL spend authority for the same reason.
   * @remarks Works on **any** ERC-20, not only CCT-deployed tokens: `approve(address,uint256)` is
   * identical across `FactoryBurnMintERC20` v1.5.1 / v1.6.2 and v2.0.0's `CrossChainToken`, and a
   * LockRelease pool may escrow a third-party token. No `typeAndVersion` probe and no chain read.
   * @remarks `amount` **replaces** the current allowance (it does not add to it) and is consumed
   * as it is spent; `0n` revokes.
   * @throws {@link CCTParamsInvalidError} if `tokenAddress` or `spender` is invalid or zero, or
   * `amount` is not a `uint256`
   * @example
   * ```typescript
   * // approve a LockRelease pool for a deposit, then deposit
   * await cct.approveToken({ tokenAddress: token, spender: pool, amount, wallet })
   * await cct.provideLiquidity({ poolAddress: pool, amount, wallet })
   * ```
   */
  generateUnsignedApproveToken(opts: ApproveTokenParams): Promise<UnsignedEVMTx> {
    return this.#approveToken.generate(this.chain, opts)
  }

  /**
   * Grants an ERC-20 allowance, signing + submitting with `opts.wallet`. `sender` defaults to the
   * wallet's address and must equal it — the allowance comes out of the signing account's balance,
   * so approving on behalf of another address is rejected rather than signed.
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to a different chain
   * @throws {@link CCTParamsInvalidError} if any param is invalid, or `sender` is given and is not
   * the wallet's address
   * @throws {@link CCIPExecTxRevertedError} if the tx reverts on-chain
   * @throws {@link CCTTxFailedError} if submission fails before broadcast
   * @throws {@link CCTTxNotConfirmedError} if it is not confirmed in time
   * @example
   * ```typescript
   * const { hash } = await cct.approveToken({
   *   tokenAddress: '0xToken...',
   *   spender: '0xPool...',
   *   amount: 1_000000000000000000n,
   *   wallet, // the rebalancer
   * })
   * ```
   */
  approveToken(opts: EVMExecuteParams<ApproveTokenParams>): Promise<TransactionResult> {
    return this.#approveToken.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned pool `provideLiquidity` tx (for multisig / offline signing): deposits
   * `amount` of the pool's token into a **LockRelease** pool (v1.5.0–v1.6.1).
   * @remarks Gated on the pool's `rebalancer`, **not** its owner: the pool accepts liquidity
   * calls only from the account appointed with {@link generateUnsignedSetRebalancer}, and reverts
   * `Unauthorized` for everyone else, the owner included. A given `sender` is checked against
   * `getRebalancer()` before any calldata is built.
   * @remarks The rebalancer must hold `amount` of the pool's token **and** have approved the pool
   * for it — the deposit is a `transferFrom`. Set that allowance with
   * {@link generateUnsignedApproveToken} / {@link approveToken}, `spender` being the pool. Both
   * are read before the calldata is returned, so a missing approval is reported here instead of
   * reverting `ERC20InsufficientAllowance` in the wallet. Matches Solana's `provideLiquidity`,
   * which likewise refuses to build without the delegation behind it.
   * @remarks On a v1.5.0 / v1.5.1 pool the immutable `acceptLiquidity` flag is read too: a pool
   * deployed with it `false` can never take deposits, so that is reported before signing rather
   * than as a `LiquidityNotAccepted` revert. v1.6.x pools have no flag.
   * @remarks On a `SiloedLockReleaseTokenPool` this funds the *unsiloed* bucket, gated on the
   * unsiloed rebalancer; a silo is funded with {@link generateUnsignedProvideSiloedLiquidity}.
   * @throws {@link CCTContractTypeInvalidError} if `poolAddress` is a BurnMint pool, which has no
   * liquidity to manage
   * @throws {@link CCTOperationUnsupportedError} on a **v2.0.0** pool, which escrows through an
   * external `ERC20LockBox` instead — see {@link deployLockbox} / {@link updateLockboxAuthorizedCallers}
   * @throws {@link CCTParamsInvalidError} if any param is invalid, `amount` is zero, the pool
   * cannot accept liquidity, or `sender` is given and is not the pool's rebalancer
   * @throws {@link CCTTxFailedError} if `sender` holds less than `amount` of the pool's token, or
   * has approved the pool for less than `amount`
   * @throws {@link CCTContractVersionUnsupportedError} if the pool reports an unknown version
   * @example
   * ```typescript
   * // build only — sign later (multisig / offline). `sender` must be the pool rebalancer.
   * const unsigned = await cct.generateUnsignedProvideLiquidity({
   *   poolAddress: '0xPool...',
   *   amount: 1_000000000000000000n,
   *   sender: '0xRebalancer...',
   * })
   * ```
   */
  generateUnsignedProvideLiquidity(opts: ProvideLiquidityParams): Promise<UnsignedEVMTx> {
    return this.#provideLiquidity.generate(this.chain, opts)
  }

  /**
   * Deposits liquidity into a LockRelease pool, signing + submitting with `opts.wallet`. `sender`
   * defaults to the wallet's address and must equal it — the wallet must be the pool's
   * rebalancer, and must have approved `amount` to the pool with {@link approveToken}.
   * @remarks On a `SiloedLockReleaseTokenPool` this funds the *unsiloed* bucket only.
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to a different chain
   * @throws {@link CCTOperationUnsupportedError} on a v2.0.0 pool
   * @throws {@link CCTParamsInvalidError} if any param is invalid, `sender` is given and is not
   * the wallet's address, or the wallet is not the pool's rebalancer
   * @throws {@link CCTTxFailedError} if the wallet's token balance or its approval to the pool is
   * below `amount`
   * @throws {@link CCIPExecTxRevertedError} if the tx reverts on-chain
   * @throws {@link CCTTxFailedError} if submission fails before broadcast
   * @throws {@link CCTTxNotConfirmedError} if it is not confirmed in time
   * @example
   * ```typescript
   * const { hash } = await cct.provideLiquidity({
   *   poolAddress: '0xPool...',
   *   amount: 1_000000000000000000n,
   *   wallet, // the pool rebalancer
   * })
   * ```
   */
  provideLiquidity(opts: EVMExecuteParams<ProvideLiquidityParams>): Promise<TransactionResult> {
    return this.#provideLiquidity.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned pool `withdrawLiquidity` tx (for multisig / offline signing): pulls
   * `amount` of the pool's token back out of a **LockRelease** pool (v1.5.0–v1.6.1).
   * @remarks Gated on the pool's `rebalancer`, **not** its owner, and the tokens are sent to
   * `msg.sender` — so they land with the rebalancer, whoever signs. A given `sender` is checked
   * against `getRebalancer()` before any calldata is built.
   * @remarks The pool's withdrawable liquidity is read first (its balance, or
   * `getUnsiloedLiquidity()` on a siloed pool), so withdrawing more than it can pay is reported
   * before signing. Advisory only: every CCIP transfer moves it, so a later shortfall still
   * reverts `InsufficientLiquidity`.
   * @remarks On a `SiloedLockReleaseTokenPool` this draws on the *unsiloed* bucket only, gated on
   * the unsiloed rebalancer; a silo is drawn on with
   * {@link generateUnsignedWithdrawSiloedLiquidity}.
   * @throws {@link CCTContractTypeInvalidError} if `poolAddress` is a BurnMint pool
   * @throws {@link CCTOperationUnsupportedError} on a **v2.0.0** pool, which escrows through an
   * external `ERC20LockBox` instead
   * @throws {@link CCTParamsInvalidError} if any param is invalid, `amount` is zero, or `sender`
   * is given and is not the pool's rebalancer
   * @throws {@link CCTTxFailedError} if the pool's withdrawable liquidity is below `amount`
   * @throws {@link CCTContractVersionUnsupportedError} if the pool reports an unknown version
   * @example
   * ```typescript
   * // build only — sign later (multisig / offline). `sender` must be the pool rebalancer.
   * const unsigned = await cct.generateUnsignedWithdrawLiquidity({
   *   poolAddress: '0xPool...',
   *   amount: 1_000000000000000000n,
   *   sender: '0xRebalancer...',
   * })
   * ```
   */
  generateUnsignedWithdrawLiquidity(opts: WithdrawLiquidityParams): Promise<UnsignedEVMTx> {
    return this.#withdrawLiquidity.generate(this.chain, opts)
  }

  /**
   * Withdraws liquidity from a LockRelease pool to the signing wallet, which must be the pool's
   * rebalancer. `sender` defaults to the wallet's address and must equal it.
   * @remarks On a `SiloedLockReleaseTokenPool` this draws on the *unsiloed* bucket only.
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to a different chain
   * @throws {@link CCTOperationUnsupportedError} on a v2.0.0 pool
   * @throws {@link CCTParamsInvalidError} if any param is invalid, `sender` is given and is not
   * the wallet's address, or the wallet is not the pool's rebalancer
   * @throws {@link CCIPExecTxRevertedError} if the tx reverts on-chain, e.g.
   * `InsufficientLiquidity`
   * @throws {@link CCTTxFailedError} if submission fails before broadcast
   * @throws {@link CCTTxNotConfirmedError} if it is not confirmed in time
   * @example
   * ```typescript
   * const { hash } = await cct.withdrawLiquidity({
   *   poolAddress: '0xPool...',
   *   amount: 1_000000000000000000n,
   *   wallet, // the pool rebalancer, which also receives the tokens
   * })
   * ```
   */
  withdrawLiquidity(opts: EVMExecuteParams<WithdrawLiquidityParams>): Promise<TransactionResult> {
    return this.#withdrawLiquidity.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned pool `transferLiquidity` tx (for multisig / offline signing): moves
   * liquidity out of an older LockRelease pool (`from`) into this one (v1.5.0–v1.6.1). The
   * pool-upgrade primitive.
   * @remarks Two-step, because the new pool withdraws from the old one as its rebalancer: first
   * point the **old** pool's rebalancer at the new pool with
   * {@link generateUnsignedSetRebalancer}, then call this on the **new** pool.
   * @remarks The source pool is read before any calldata is built: it must be a LockRelease pool
   * escrowing the **same token**, hold the amount, and have `poolAddress` as its rebalancer. The
   * token check has no on-chain counterpart, and a mismatch does not revert: the destination would
   * silently receive an asset it does not manage.
   * @remarks From v1.6.1, `amount: MaxUint256` means "the source pool's whole balance"; on a
   * v1.5.x pool that sentinel does not exist and is rejected rather than left to revert.
   * @remarks A `SiloedLockReleaseTokenPool` source gives up only its *unsiloed* bucket, so "hold the
   * amount" means `getUnsiloedLiquidity()`, and `MaxUint256` is rejected: its whole balance
   * includes the per-lane silos, which its `withdrawLiquidity` cannot pay out.
   * @throws {@link CCTContractTypeInvalidError} if `poolAddress` is a BurnMint pool, or a
   * `SiloedLockReleaseTokenPool` — siloed liquidity is per-lane and has no `transferLiquidity`
   * @throws {@link CCTOperationUnsupportedError} on a **v2.0.0** pool, which escrows through an
   * external `ERC20LockBox` instead
   * @throws {@link CCTParamsInvalidError} if any param is invalid, `from` equals `poolAddress`,
   * `amount` is zero or is `MaxUint256` from a siloed `from`, `from` is a v2.0.0 pool, `from`
   * escrows a different token or does not have `poolAddress` as its rebalancer, or `sender` is
   * given and does not own `poolAddress`
   * @throws {@link CCTTxFailedError} if `from`'s withdrawable liquidity is below `amount`
   * @throws {@link CCTContractVersionUnsupportedError} if the pool reports an unknown version
   * @example
   * ```typescript
   * import { MaxUint256 } from 'ethers'
   *
   * // step 1, on the old pool: let the new pool withdraw from it
   * await cct.setRebalancer({ poolAddress: oldPool, rebalancer: newPool, wallet })
   * // step 2, on the new pool: pull everything across (v1.6.1+)
   * const unsigned = await cct.generateUnsignedTransferLiquidity({
   *   poolAddress: newPool,
   *   from: oldPool, // the source pool, not the signer — see `sender`
   *   amount: MaxUint256, // the source pool's whole balance
   *   sender: '0xOwner...',
   * })
   * ```
   */
  generateUnsignedTransferLiquidity(opts: TransferLiquidityParams): Promise<UnsignedEVMTx> {
    return this.#transferLiquidity.generate(this.chain, opts)
  }

  /**
   * Migrates liquidity from an older LockRelease pool into this one, signing + submitting with
   * `opts.wallet`. `sender` defaults to the wallet's address and must equal it — the wallet must
   * own the destination pool. See {@link generateUnsignedTransferLiquidity} for the two-step
   * rebalancer wiring this depends on.
   * @remarks A `SiloedLockReleaseTokenPool` source gives up only its *unsiloed* bucket, and
   * `MaxUint256` from one is rejected.
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to a different chain
   * @throws {@link CCTOperationUnsupportedError} on a v2.0.0 pool
   * @throws {@link CCTParamsInvalidError} if any param is invalid, `sender` is given and is not
   * the wallet's address, the source pool is not wired to `poolAddress`, `amount` is `MaxUint256`
   * from a siloed `from`, or the wallet does not own `poolAddress`
   * @throws {@link CCTTxFailedError} if `from`'s withdrawable liquidity is below `amount`
   * @throws {@link CCIPExecTxRevertedError} if the tx reverts on-chain, e.g.
   * `InsufficientLiquidity` when the source pool holds less than `amount`
   * @throws {@link CCTTxFailedError} if submission fails before broadcast
   * @throws {@link CCTTxNotConfirmedError} if it is not confirmed in time
   * @example
   * ```typescript
   * const { hash } = await cct.transferLiquidity({
   *   poolAddress: newPool,
   *   from: oldPool,
   *   amount: 1_000000000000000000n,
   *   wallet, // owner of the new pool
   * })
   * ```
   */
  transferLiquidity(opts: EVMExecuteParams<TransferLiquidityParams>): Promise<TransactionResult> {
    return this.#transferLiquidity.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned pool `setRebalancer` tx (for multisig / offline signing): appoints the
   * **LockRelease** pool role allowed to move liquidity (v1.5.0–v1.6.1).
   * @remarks Owner-only, and the appointee — not the owner — is who
   * {@link generateUnsignedProvideLiquidity} and {@link generateUnsignedWithdrawLiquidity} then
   * accept. When `sender` is supplied it is checked against the pool's `owner()` before any
   * calldata is built; omit it and no owner read is made (nothing to compare against).
   *
   * A zero `rebalancer` is accepted and revokes the role, which stops liquidity movement
   * entirely: the pool then accepts those calls from nobody.
   * @remarks On a `SiloedLockReleaseTokenPool` this sets the *unsiloed* rebalancer, which is what
   * its plain `provideLiquidity` / `withdrawLiquidity` gate on; a silo's own is set with
   * {@link generateUnsignedSetSiloRebalancer}.
   * @throws {@link CCTContractTypeInvalidError} if `poolAddress` is a BurnMint pool
   * @throws {@link CCTOperationUnsupportedError} on a **v2.0.0** pool, which authorizes liquidity
   * on its `ERC20LockBox` instead — see {@link updateLockboxAuthorizedCallers}
   * @throws {@link CCTParamsInvalidError} if any param is invalid, `poolAddress` is the zero
   * address, or `sender` is given and is not the pool owner
   * @throws {@link CCTContractVersionUnsupportedError} if the pool reports an unknown version
   * @example
   * ```typescript
   * // build only — sign later (multisig / offline). `sender` must be the pool owner.
   * const unsigned = await cct.generateUnsignedSetRebalancer({
   *   poolAddress: '0xPool...',
   *   rebalancer: '0xLiquidityOps...',
   *   sender: '0xOwner...',
   * })
   * ```
   */
  generateUnsignedSetRebalancer(opts: SetRebalancerParams): Promise<UnsignedEVMTx> {
    return this.#setRebalancer.generate(this.chain, opts)
  }

  /**
   * Appoints the pool's rebalancer, signing + submitting with `opts.wallet`. `sender` defaults to
   * the wallet's address and must equal it — the wallet must be the pool owner.
   * @remarks On a `SiloedLockReleaseTokenPool` this sets the *unsiloed* rebalancer only.
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to a different chain
   * @throws {@link CCTOperationUnsupportedError} on a v2.0.0 pool
   * @throws {@link CCTParamsInvalidError} if any param is invalid, `sender` is given and is not
   * the wallet's address, or the wallet is not the pool owner
   * @throws {@link CCIPExecTxRevertedError} if the tx reverts on-chain
   * @throws {@link CCTTxFailedError} if submission fails before broadcast
   * @throws {@link CCTTxNotConfirmedError} if it is not confirmed in time
   * @example
   * ```typescript
   * const { hash } = await cct.setRebalancer({
   *   poolAddress: '0xPool...',
   *   rebalancer: '0xLiquidityOps...',
   *   wallet, // the pool owner
   * })
   * ```
   */
  setRebalancer(opts: EVMExecuteParams<SetRebalancerParams>): Promise<TransactionResult> {
    return this.#setRebalancer.execute(this.chain, opts)
  }

  /**
   * Reads a LockRelease pool's rebalancer — the account allowed to move its liquidity
   * (v1.5.0–v1.6.1).
   * @remarks Informational, for audit and UX: the liquidity write ops make this same check
   * themselves, so there is no need to call this first.
   * @remarks On a `SiloedLockReleaseTokenPool` this is the *unsiloed* rebalancer, which is what
   * its plain `provideLiquidity` / `withdrawLiquidity` gate on; a silo's own is read with
   * {@link getChainRebalancer}.
   * @returns The rebalancer, checksummed. The zero address when none is configured, meaning the
   * pool accepts liquidity calls from nobody.
   * @throws {@link CCTContractTypeInvalidError} if `poolAddress` is a BurnMint pool
   * @throws {@link CCTOperationUnsupportedError} on a **v2.0.0** pool, which has no rebalancer —
   * its `ERC20LockBox` authorizes its own callers
   * @throws {@link CCTParamsInvalidError} if `poolAddress` is not a valid address
   * @throws {@link CCTContractVersionUnsupportedError} if the pool reports an unknown version
   * @example
   * ```typescript
   * const rebalancer = await cct.getRebalancer({ poolAddress: '0xPool...' })
   * ```
   */
  getRebalancer(opts: GetRebalancerParams): Promise<GetRebalancerResult> {
    return this.#getRebalancer.query(this.chain, opts)
  }

  /**
   * Reads whether a **v1.5.0 / v1.5.1** `LockReleaseTokenPool` accepts liquidity deposits at all.
   * @remarks `canAcceptLiquidity()` returns the immutable `i_acceptLiquidity` the constructor
   * fixed: a pool deployed with it `false` reverts every {@link provideLiquidity} with
   * `LiquidityNotAccepted` for its whole lifetime. `provideLiquidity` pre-flights this itself, so
   * this is for audit and UX. v1.6.x pools dropped the flag and always accept.
   * @returns `true` if the pool accepts deposits.
   * @throws {@link CCTParamsInvalidError} if `poolAddress` is not a valid address
   * @throws {@link CCTContractTypeInvalidError} if `poolAddress` is a BurnMint pool
   * @throws {@link CCTOperationUnsupportedError} on a v1.6.x or v2.0.0 pool, siloed pools
   * included, none of which declares the getter
   * @throws {@link CCTContractVersionUnsupportedError} if the pool reports an unknown version
   * @example
   * ```typescript
   * const accepts = await cct.canAcceptLiquidity({ poolAddress: '0xPool...' })
   * ```
   */
  canAcceptLiquidity(opts: CanAcceptLiquidityParams): Promise<CanAcceptLiquidityResult> {
    return this.#canAcceptLiquidity.query(this.chain, opts)
  }

  /**
   * Reads the `i_burnAddress` a `BurnToAddressTokenPool` (v1.5.1, v1.6.1, v2.0.0) sends every
   * outbound amount to.
   * @remarks Informational, for audit and UX: it is set in the constructor with no setter, so this
   * confirms a deployed pool burns to the address intended.
   * @returns The burn address, checksummed.
   * @throws {@link CCTContractTypeInvalidError} if `poolAddress` is not a `BurnToAddressTokenPool`
   * @throws {@link CCTParamsInvalidError} if `poolAddress` is not a valid address
   * @throws {@link CCTContractVersionUnsupportedError} if the pool reports a version BurnToAddress
   * never shipped at (1.5.0, or an unknown one)
   * @example
   * ```typescript
   * const burnAddress = await cct.getBurnAddress({ poolAddress: '0xPool...' })
   * ```
   */
  getBurnAddress(opts: GetBurnAddressParams): Promise<GetBurnAddressResult> {
    return this.#getBurnAddress.query(this.chain, opts)
  }

  /**
   * Reads the `ERC20LockBox` a v2.0.0 LockRelease pool escrows through — fixed in its constructor
   * and immutable thereafter.
   * @remarks The address {@link depositToLockbox} / {@link withdrawFromLockbox} need: those ops
   * target the lockbox, not the pool. Also the way to confirm a pool is wired to the lockbox you
   * authorized, which is where a `deployLockbox` → `deployTokenPool` sequence goes wrong quietly.
   * @returns The lockbox, checksummed.
   * @throws {@link CCTContractTypeInvalidError} if `poolAddress` is a BurnMint pool, or a
   * `SiloedLockReleaseTokenPool` — a siloed pool escrows per remote chain and declares
   * `getLockBox(uint64)` instead, so it has no single lockbox; see {@link getSiloedLockbox}
   * @throws {@link CCTOperationUnsupportedError} below **v2.0.0**, where a LockRelease pool holds
   * its liquidity itself — see {@link getRebalancer} and {@link provideLiquidity}
   * @throws {@link CCTParamsInvalidError} if `poolAddress` is not a valid address
   * @throws {@link CCTContractVersionUnsupportedError} if the pool reports an unknown version
   * @example
   * ```typescript
   * const lockbox = await cct.getLockbox({ poolAddress: '0xPool...' })
   * ```
   */
  getLockbox(opts: GetLockboxParams): Promise<GetLockboxResult> {
    return this.#getLockbox.query(this.chain, opts)
  }

  /**
   * Builds an unsigned pool `provideSiloedLiquidity` tx (for multisig / offline signing):
   * deposits `amount` of the pool's token into one lane's silo of a
   * **SiloedLockReleaseTokenPool** (v1.6.0–v1.6.1).
   * @remarks Gated on the **silo's** rebalancer (`getChainRebalancer(remoteChainSelector)`), not
   * the owner, and not the unsiloed rebalancer {@link generateUnsignedProvideLiquidity} takes. The
   * owner appoints it with {@link generateUnsignedUpdateSiloDesignations} or
   * {@link generateUnsignedSetSiloRebalancer}. The lane must be siloed; that is read whether or not
   * `sender` is given, and a given `sender` is checked against the silo rebalancer.
   * @remarks The rebalancer must hold `amount` **and** have approved the pool for it, since the
   * deposit is a `transferFrom`. Set that allowance with {@link approveToken}, `spender` being the
   * pool; both are read before the calldata is returned, as for
   * {@link generateUnsignedProvideLiquidity}.
   * @throws {@link CCTContractTypeInvalidError} if `poolAddress` is not a
   * `SiloedLockReleaseTokenPool`
   * @throws {@link CCTOperationUnsupportedError} on a **v2.0.0** pool, which escrows through a
   * lockbox per lane instead (see {@link configureSiloedLockboxes})
   * @throws {@link CCTParamsInvalidError} if any param is invalid, `remoteChainSelector` or
   * `amount` is zero, the lane is not siloed, or `sender` is given and is not the silo's
   * rebalancer
   * @throws {@link CCTTxFailedError} if `sender` holds less than `amount` of the pool's token, or
   * has approved the pool for less than `amount`
   * @throws {@link CCTContractVersionUnsupportedError} if the pool reports an unknown version
   * @example
   * ```typescript
   * // build only, sign later (multisig / offline). `sender` must be the silo rebalancer.
   * const unsigned = await cct.generateUnsignedProvideSiloedLiquidity({
   *   poolAddress: '0xPool...',
   *   remoteChainSelector: 16015286601757825753n,
   *   amount: 1_000000000000000000n,
   *   sender: '0xSiloRebalancer...',
   * })
   * ```
   */
  generateUnsignedProvideSiloedLiquidity(
    opts: ProvideSiloedLiquidityParams,
  ): Promise<UnsignedEVMTx> {
    return this.#provideSiloedLiquidity.generate(this.chain, opts)
  }

  /**
   * Deposits liquidity into one lane's silo of a siloed pool, signing + submitting with
   * `opts.wallet`. `sender` defaults to the wallet's address and must equal it: the wallet must
   * be the silo's rebalancer, and must have approved `amount` to the pool with
   * {@link approveToken}.
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to a different chain
   * @throws {@link CCTOperationUnsupportedError} on a v2.0.0 pool
   * @throws {@link CCTParamsInvalidError} if any param is invalid, the lane is not siloed, `sender`
   * is given and is not the wallet's address, or the wallet is not the silo's rebalancer
   * @throws {@link CCTTxFailedError} if the wallet's token balance or its approval to the pool is
   * below `amount`
   * @throws {@link CCIPExecTxRevertedError} if the tx reverts on-chain
   * @throws {@link CCTTxFailedError} if submission fails before broadcast
   * @throws {@link CCTTxNotConfirmedError} if it is not confirmed in time
   * @example
   * ```typescript
   * // the deposit is a transferFrom: approve the pool first
   * await cct.approveToken({
   *   tokenAddress: '0xToken...',
   *   spender: '0xPool...',
   *   amount: 1_000000000000000000n,
   *   wallet,
   * })
   * const { hash } = await cct.provideSiloedLiquidity({
   *   poolAddress: '0xPool...',
   *   remoteChainSelector: 16015286601757825753n,
   *   amount: 1_000000000000000000n,
   *   wallet, // the silo rebalancer
   * })
   * ```
   */
  provideSiloedLiquidity(
    opts: EVMExecuteParams<ProvideSiloedLiquidityParams>,
  ): Promise<TransactionResult> {
    return this.#provideSiloedLiquidity.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned pool `withdrawSiloedLiquidity` tx (for multisig / offline signing): pulls
   * `amount` of the pool's token out of one lane's silo of a **SiloedLockReleaseTokenPool**
   * (v1.6.0–v1.6.1).
   * @remarks Gated on the **silo's** rebalancer, and the tokens are sent to `msg.sender`, so they
   * land with that rebalancer, whoever signs. The lane must be siloed; a given `sender` is checked
   * against the silo rebalancer.
   * @remarks Pays out of the silo's own balance (`getAvailableTokens(remoteChainSelector)`), which
   * is read first so withdrawing more than it holds is reported before signing. Advisory only:
   * every CCIP transfer on the lane moves it. The shared unsiloed bucket is drawn on with
   * {@link generateUnsignedWithdrawLiquidity} instead.
   * @throws {@link CCTContractTypeInvalidError} if `poolAddress` is not a
   * `SiloedLockReleaseTokenPool`
   * @throws {@link CCTOperationUnsupportedError} on a **v2.0.0** pool, which escrows through a
   * lockbox per lane instead (see {@link withdrawFromLockbox})
   * @throws {@link CCTParamsInvalidError} if any param is invalid, `remoteChainSelector` or
   * `amount` is zero, the lane is not siloed, or `sender` is given and is not the silo's
   * rebalancer
   * @throws {@link CCTTxFailedError} if the silo holds less than `amount`
   * @throws {@link CCTContractVersionUnsupportedError} if the pool reports an unknown version
   * @example
   * ```typescript
   * // build only, sign later (multisig / offline). `sender` must be the silo rebalancer.
   * const unsigned = await cct.generateUnsignedWithdrawSiloedLiquidity({
   *   poolAddress: '0xPool...',
   *   remoteChainSelector: 16015286601757825753n,
   *   amount: 1_000000000000000000n,
   *   sender: '0xSiloRebalancer...',
   * })
   * ```
   */
  generateUnsignedWithdrawSiloedLiquidity(
    opts: WithdrawSiloedLiquidityParams,
  ): Promise<UnsignedEVMTx> {
    return this.#withdrawSiloedLiquidity.generate(this.chain, opts)
  }

  /**
   * Withdraws liquidity from one lane's silo to the signing wallet, which must be the silo's
   * rebalancer. `sender` defaults to the wallet's address and must equal it.
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to a different chain
   * @throws {@link CCTOperationUnsupportedError} on a v2.0.0 pool
   * @throws {@link CCTParamsInvalidError} if any param is invalid, the lane is not siloed, `sender`
   * is given and is not the wallet's address, or the wallet is not the silo's rebalancer
   * @throws {@link CCTTxFailedError} if the silo holds less than `amount`
   * @throws {@link CCIPExecTxRevertedError} if the tx reverts on-chain, e.g.
   * `InsufficientLiquidity`
   * @throws {@link CCTTxFailedError} if submission fails before broadcast
   * @throws {@link CCTTxNotConfirmedError} if it is not confirmed in time
   * @example
   * ```typescript
   * const { hash } = await cct.withdrawSiloedLiquidity({
   *   poolAddress: '0xPool...',
   *   remoteChainSelector: 16015286601757825753n,
   *   amount: 1_000000000000000000n,
   *   wallet, // the silo rebalancer, which also receives the tokens
   * })
   * ```
   */
  withdrawSiloedLiquidity(
    opts: EVMExecuteParams<WithdrawSiloedLiquidityParams>,
  ): Promise<TransactionResult> {
    return this.#withdrawSiloedLiquidity.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned pool `setSiloRebalancer` tx (for multisig / offline signing): appoints the
   * account allowed to move one lane's silo liquidity on a **SiloedLockReleaseTokenPool**
   * (v1.6.0–v1.6.1).
   * @remarks Owner-only, and the lane must already be siloed; silos are created, with a first
   * rebalancer, by {@link generateUnsignedUpdateSiloDesignations}. The appointee is who
   * {@link generateUnsignedProvideSiloedLiquidity} and
   * {@link generateUnsignedWithdrawSiloedLiquidity} then accept for that lane. A given `sender` is
   * checked against the pool's `owner()`.
   * @remarks A zero `rebalancer` is accepted only by a **v1.6.1** pool, where it revokes the role
   * and freezes the silo's liquidity until a new one is appointed; a v1.6.0 pool reverts
   * `ZeroAddressNotAllowed`, so it is rejected there before any calldata is built.
   * @throws {@link CCTContractTypeInvalidError} if `poolAddress` is not a
   * `SiloedLockReleaseTokenPool`
   * @throws {@link CCTOperationUnsupportedError} on a **v2.0.0** pool, whose lanes escrow through
   * lockboxes that authorize their own callers (see {@link updateLockboxAuthorizedCallers})
   * @throws {@link CCTParamsInvalidError} if any param is invalid, `remoteChainSelector` is zero,
   * `rebalancer` is zero on a v1.6.0 pool, the lane is not siloed, or `sender` is given and is
   * not the pool owner
   * @throws {@link CCTContractVersionUnsupportedError} if the pool reports an unknown version
   * @example
   * ```typescript
   * // build only, sign later (multisig / offline). `sender` must be the pool owner.
   * const unsigned = await cct.generateUnsignedSetSiloRebalancer({
   *   poolAddress: '0xPool...',
   *   remoteChainSelector: 16015286601757825753n,
   *   rebalancer: '0xSiloRebalancer...',
   *   sender: '0xOwner...',
   * })
   * ```
   */
  generateUnsignedSetSiloRebalancer(opts: SetSiloRebalancerParams): Promise<UnsignedEVMTx> {
    return this.#setSiloRebalancer.generate(this.chain, opts)
  }

  /**
   * Appoints one lane's silo rebalancer, signing + submitting with `opts.wallet`. `sender`
   * defaults to the wallet's address and must equal it: the wallet must be the pool owner.
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to a different chain
   * @throws {@link CCTOperationUnsupportedError} on a v2.0.0 pool
   * @throws {@link CCTParamsInvalidError} if any param is invalid, the lane is not siloed, `sender`
   * is given and is not the wallet's address, or the wallet is not the pool owner
   * @throws {@link CCIPExecTxRevertedError} if the tx reverts on-chain
   * @throws {@link CCTTxFailedError} if submission fails before broadcast
   * @throws {@link CCTTxNotConfirmedError} if it is not confirmed in time
   * @example
   * ```typescript
   * const { hash } = await cct.setSiloRebalancer({
   *   poolAddress: '0xPool...',
   *   remoteChainSelector: 16015286601757825753n,
   *   rebalancer: '0xSiloRebalancer...',
   *   wallet, // the pool owner
   * })
   * ```
   */
  setSiloRebalancer(opts: EVMExecuteParams<SetSiloRebalancerParams>): Promise<TransactionResult> {
    return this.#setSiloRebalancer.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned pool `updateSiloDesignations` tx (for multisig / offline signing): turns
   * lanes of a **SiloedLockReleaseTokenPool** (v1.6.0–v1.6.1) into silos (`adds`), or back into
   * shared-bucket lanes (`removes`). Removes are applied first.
   * @remarks Owner-only. **A remove moves the silo's whole balance into the shared unsiloed
   * bucket** and revokes its silo rebalancer. **An add starts the silo at 0**, under the given
   * rebalancer, who funds it with {@link generateUnsignedProvideSiloedLiquidity}.
   * @remarks Every lane is read before any calldata is built: a removed lane must be siloed, an
   * added one must be a supported chain (see {@link applyChainUpdates}) and not yet siloed. A lane
   * in both arrays is rejected; to change a silo's rebalancer without moving its liquidity, use
   * {@link generateUnsignedSetSiloRebalancer}.
   * @throws {@link CCTContractTypeInvalidError} if `poolAddress` is not a
   * `SiloedLockReleaseTokenPool`
   * @throws {@link CCTOperationUnsupportedError} on a **v2.0.0** pool, which binds a lockbox per
   * lane instead (see {@link configureSiloedLockboxes})
   * @throws {@link CCTParamsInvalidError} if any param is invalid, both arrays are empty, a lane is
   * duplicated, zero (in `adds`) or in both arrays, a rebalancer is zero, a lane fails one of the
   * state checks above, or `sender` is given and is not the pool owner
   * @throws {@link CCTContractVersionUnsupportedError} if the pool reports an unknown version
   * @example
   * ```typescript
   * // build only, sign later (multisig / offline). `sender` must be the pool owner.
   * const unsigned = await cct.generateUnsignedUpdateSiloDesignations({
   *   poolAddress: '0xPool...',
   *   removes: [],
   *   adds: [{ remoteChainSelector: 16015286601757825753n, rebalancer: '0xSiloRebalancer...' }],
   *   sender: '0xOwner...',
   * })
   * ```
   */
  generateUnsignedUpdateSiloDesignations(
    opts: UpdateSiloDesignationsParams,
  ): Promise<UnsignedEVMTx> {
    return this.#updateSiloDesignations.generate(this.chain, opts)
  }

  /**
   * Designates and un-designates silos, signing + submitting with `opts.wallet`. `sender`
   * defaults to the wallet's address and must equal it: the wallet must be the pool owner.
   * @remarks A remove moves the silo's balance into the shared unsiloed bucket; an add starts at 0.
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to a different chain
   * @throws {@link CCTOperationUnsupportedError} on a v2.0.0 pool
   * @throws {@link CCTParamsInvalidError} if any param is invalid, a lane fails a state check,
   * `sender` is given and is not the wallet's address, or the wallet is not the pool owner
   * @throws {@link CCIPExecTxRevertedError} if the tx reverts on-chain
   * @throws {@link CCTTxFailedError} if submission fails before broadcast
   * @throws {@link CCTTxNotConfirmedError} if it is not confirmed in time
   * @example
   * ```typescript
   * const { hash } = await cct.updateSiloDesignations({
   *   poolAddress: '0xPool...',
   *   removes: [16015286601757825753n],
   *   adds: [],
   *   wallet, // the pool owner
   * })
   * ```
   */
  updateSiloDesignations(
    opts: EVMExecuteParams<UpdateSiloDesignationsParams>,
  ): Promise<TransactionResult> {
    return this.#updateSiloDesignations.execute(this.chain, opts)
  }

  /**
   * Reads the liquidity one lane of a **SiloedLockReleaseTokenPool** can release
   * (v1.6.0–v1.6.1): the silo's own balance on a siloed lane, and on any other the shared
   * unsiloed bucket (the same value as `getUnsiloedLiquidity()`).
   * @remarks Informational, for audit and UX: {@link withdrawSiloedLiquidity} makes this same
   * check itself.
   * @returns The lane's liquidity, in the token's smallest unit.
   * @throws {@link CCTContractTypeInvalidError} if `poolAddress` is not a
   * `SiloedLockReleaseTokenPool`
   * @throws {@link CCTOperationUnsupportedError} on a **v2.0.0** pool, whose lanes escrow through
   * lockboxes (see {@link getSiloedLockbox})
   * @throws {@link CCTParamsInvalidError} if any param is invalid, or the pool does not support
   * the lane
   * @throws {@link CCTContractVersionUnsupportedError} if the pool reports an unknown version
   * @example
   * ```typescript
   * const available = await cct.getAvailableTokens({
   *   poolAddress: '0xPool...',
   *   remoteChainSelector: 16015286601757825753n,
   * })
   * ```
   */
  getAvailableTokens(opts: GetAvailableTokensParams): Promise<GetAvailableTokensResult> {
    return this.#getAvailableTokens.query(this.chain, opts)
  }

  /**
   * Reads the account one lane of a **SiloedLockReleaseTokenPool** accepts liquidity calls from
   * (v1.6.0–v1.6.1): the silo's rebalancer on a siloed lane, and on any other the unsiloed one
   * ({@link getRebalancer}).
   * @remarks Informational, for audit and UX: the per-lane liquidity ops make this same check
   * themselves.
   * @returns The rebalancer, checksummed. The zero address when none is set, meaning the lane
   * accepts liquidity calls from nobody.
   * @throws {@link CCTContractTypeInvalidError} if `poolAddress` is not a
   * `SiloedLockReleaseTokenPool`
   * @throws {@link CCTOperationUnsupportedError} on a **v2.0.0** pool, which has no rebalancer
   * @throws {@link CCTParamsInvalidError} if any param is invalid
   * @throws {@link CCTContractVersionUnsupportedError} if the pool reports an unknown version
   * @example
   * ```typescript
   * const rebalancer = await cct.getChainRebalancer({
   *   poolAddress: '0xPool...',
   *   remoteChainSelector: 16015286601757825753n,
   * })
   * ```
   */
  getChainRebalancer(opts: GetChainRebalancerParams): Promise<GetChainRebalancerResult> {
    return this.#getChainRebalancer.query(this.chain, opts)
  }

  /**
   * Reads whether one lane of a **SiloedLockReleaseTokenPool** has its own silo (v1.6.0–v1.6.1).
   * A siloed lane is funded with {@link provideSiloedLiquidity}; any other shares the unsiloed
   * bucket ({@link provideLiquidity}). Silos are set with {@link updateSiloDesignations}.
   * @returns `true` if the lane is siloed; `false` for lane 0 and for any unknown lane.
   * @throws {@link CCTContractTypeInvalidError} if `poolAddress` is not a
   * `SiloedLockReleaseTokenPool`
   * @throws {@link CCTOperationUnsupportedError} on a **v2.0.0** pool, which isolates lanes with
   * separate lockboxes instead (see {@link getAllSiloedLockboxConfigs})
   * @throws {@link CCTParamsInvalidError} if any param is invalid
   * @throws {@link CCTContractVersionUnsupportedError} if the pool reports an unknown version
   * @example
   * ```typescript
   * const siloed = await cct.isSiloed({
   *   poolAddress: '0xPool...',
   *   remoteChainSelector: 16015286601757825753n,
   * })
   * ```
   */
  isSiloed(opts: IsSiloedParams): Promise<IsSiloedResult> {
    return this.#isSiloed.query(this.chain, opts)
  }

  /**
   * Builds an unsigned pool `configureLockBoxes` tx (for multisig / offline signing): binds lanes
   * of a **SiloedLockReleaseTokenPool** (v2.0.0) to the `ERC20LockBox`es their transfers escrow
   * through. Lanes may share a lockbox or each get their own.
   * @remarks Owner-only. A lane can be re-bound but never unbound, and a lane with no lockbox
   * reverts `LockBoxNotConfigured` on every transfer. Each lockbox is read before any calldata is
   * built: it must be an `ERC20LockBox` escrowing the pool's token. A binding already in place is
   * rejected as a no-op.
   * @remarks Not checked, by the pool or here: that the pool is an authorized caller of each
   * lockbox. Until it is, every transfer on the lane reverts `UnauthorizedCaller`; add it with
   * {@link updateLockboxAuthorizedCallers}.
   * @throws {@link CCTContractTypeInvalidError} if `poolAddress` is not a
   * `SiloedLockReleaseTokenPool`, or a lockbox address is some other contract
   * @throws {@link CCTOperationUnsupportedError} below **v2.0.0**, where a siloed pool holds its
   * silos itself (see {@link updateSiloDesignations})
   * @throws {@link CCTParamsInvalidError} if any param is invalid, a lane is zero or listed twice,
   * a lockbox is zero, not a contract, escrows another token or is already bound to that lane,
   * or `sender` is given and is not the pool owner
   * @throws {@link CCTContractVersionUnsupportedError} if the pool or a lockbox reports an unknown
   * version
   * @example
   * ```typescript
   * // build only, sign later (multisig / offline). `sender` must be the pool owner.
   * const unsigned = await cct.generateUnsignedConfigureSiloedLockboxes({
   *   poolAddress: '0xPool...',
   *   lockboxConfigs: [{ remoteChainSelector: 16015286601757825753n, lockbox: '0xLockbox...' }],
   *   sender: '0xOwner...',
   * })
   * ```
   */
  generateUnsignedConfigureSiloedLockboxes(
    opts: ConfigureSiloedLockboxesParams,
  ): Promise<UnsignedEVMTx> {
    return this.#configureSiloedLockboxes.generate(this.chain, opts)
  }

  /**
   * Binds lanes of a v2.0.0 siloed pool to their lockboxes, signing + submitting with
   * `opts.wallet`. `sender` defaults to the wallet's address and must equal it: the wallet must
   * be the pool owner.
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to a different chain
   * @throws {@link CCTOperationUnsupportedError} below v2.0.0
   * @throws {@link CCTParamsInvalidError} if any param is invalid, a lockbox fails its checks,
   * `sender` is given and is not the wallet's address, or the wallet is not the pool owner
   * @throws {@link CCIPExecTxRevertedError} if the tx reverts on-chain
   * @throws {@link CCTTxFailedError} if submission fails before broadcast
   * @throws {@link CCTTxNotConfirmedError} if it is not confirmed in time
   * @example
   * ```typescript
   * const { hash } = await cct.configureSiloedLockboxes({
   *   poolAddress: '0xPool...',
   *   lockboxConfigs: [{ remoteChainSelector: 16015286601757825753n, lockbox: '0xLockbox...' }],
   *   wallet, // the pool owner
   * })
   * ```
   */
  configureSiloedLockboxes(
    opts: EVMExecuteParams<ConfigureSiloedLockboxesParams>,
  ): Promise<TransactionResult> {
    return this.#configureSiloedLockboxes.execute(this.chain, opts)
  }

  /**
   * Reads every lane → lockbox binding of a **SiloedLockReleaseTokenPool** (v2.0.0): which lanes
   * are bound, and which share a lockbox (and so share liquidity).
   * @returns Every binding in the contract's enumeration order, lockboxes checksummed; `[]` when
   * none is bound.
   * @throws {@link CCTContractTypeInvalidError} if `poolAddress` is not a
   * `SiloedLockReleaseTokenPool` (a non-siloed pool's single lockbox is {@link getLockbox})
   * @throws {@link CCTOperationUnsupportedError} below **v2.0.0** (see {@link isSiloed})
   * @throws {@link CCTParamsInvalidError} if `poolAddress` is not a valid address
   * @throws {@link CCTContractVersionUnsupportedError} if the pool reports an unknown version
   * @example
   * ```typescript
   * const bindings = await cct.getAllSiloedLockboxConfigs({ poolAddress: '0xPool...' })
   * ```
   */
  getAllSiloedLockboxConfigs(
    opts: GetAllSiloedLockboxConfigsParams,
  ): Promise<GetAllSiloedLockboxConfigsResult> {
    return this.#getAllSiloedLockboxConfigs.query(this.chain, opts)
  }

  /**
   * Reads the `ERC20LockBox` one lane of a **SiloedLockReleaseTokenPool** (v2.0.0) escrows
   * through: the pool's `getLockBox(remoteChainSelector)`.
   * @remarks The address {@link depositToLockbox} / {@link withdrawFromLockbox} need to fund or
   * drain that lane. {@link getAllSiloedLockboxConfigs} lists every lane without throwing.
   * @returns The lane's lockbox, checksummed.
   * @throws {@link CCTContractTypeInvalidError} if `poolAddress` is not a
   * `SiloedLockReleaseTokenPool` (a non-siloed pool's single lockbox is {@link getLockbox})
   * @throws {@link CCTOperationUnsupportedError} below **v2.0.0**
   * @throws {@link CCTParamsInvalidError} if any param is invalid, or no lockbox is bound to the
   * lane; bind one with {@link configureSiloedLockboxes}
   * @throws {@link CCTContractVersionUnsupportedError} if the pool reports an unknown version
   * @example
   * ```typescript
   * const lockbox = await cct.getSiloedLockbox({
   *   poolAddress: '0xPool...',
   *   remoteChainSelector: 16015286601757825753n,
   * })
   * ```
   */
  getSiloedLockbox(opts: GetSiloedLockboxParams): Promise<GetSiloedLockboxResult> {
    return this.#getSiloedLockbox.query(this.chain, opts)
  }

  /**
   * Builds an unsigned `CrossChainToken` (v2.0.0) deployment tx (for multisig / offline
   * signing). The deployed address is only known once mined, so it is NOT returned here —
   * use {@link deployToken} to deploy and receive `{ hash, contractAddress, verification }`.
   * @remarks Same post-deploy roles caveat as {@link deployToken} — the pool needs
   * `grantMintAndBurnRoles` before it can bridge.
   * @throws {@link CCTParamsInvalidError} if any param is invalid
   * @example
   * ```typescript
   * const unsigned = await cct.generateUnsignedDeployToken({
   *   name: 'My Token',
   *   symbol: 'MTK',
   *   decimals: 18,
   *   maxSupply: 0n, // 0 = unlimited
   *   owner: '0xOwner...', // CrossChainToken v2.0.0; ccipAdmin/burnMintRoleAdmin default to owner
   *   sender: '0xDeployer...',
   * })
   * ```
   */
  generateUnsignedDeployToken(opts: DeployTokenParams): Promise<UnsignedEVMTx> {
    return this.#deployToken.generate(this.chain, opts)
  }

  /**
   * Deploys a `CrossChainToken` (v2.0.0), signing + submitting with `opts.wallet`; resolves
   * to the tx hash, the newly deployed token address, and a `verification`
   * ({@link ExplorerVerificationInput}) for verifying the source on a block explorer.
   * @remarks Mint/burn are role-gated (`MINTER_ROLE`/`BURNER_ROLE`); the token grants neither
   * to any pool at deploy. `preMint` mints initial supply to `preMintRecipient`, but before a
   * pool can bridge, `burnMintRoleAdmin` must `grantMintAndBurnRoles(pool)`.
   *
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to a different chain
   * @throws {@link CCTParamsInvalidError} if any param is invalid
   * @throws {@link CCTTxFailedError} if the tx reverts, fails, or mines with no, invalid, or unexpected contract address
   *
   * @example
   * ```typescript
   * const { hash, contractAddress, verification } = await cct.deployToken({
   *   name: 'My Token',
   *   symbol: 'MTK',
   *   decimals: 18,
   *   maxSupply: 0n,
   *   owner: '0xOwner...',
   *   wallet,
   * })
   * ```
   */
  deployToken(opts: EVMExecuteParams<DeployTokenParams>): Promise<DeployResult> {
    return this.#deployToken.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned `grantMintAndBurnRoles` tx (for multisig / offline signing): grants a
   * supported CCT token's mint **and** burn roles to one account, in a single transaction. This
   * is the call that lets a freshly deployed burn/mint pool bridge the token.
   *
   * @remarks Supported by v1.5.1 / v1.6.2 and v2.0.0 `CrossChainToken`; v2 enforces the
   * mint/burn role admin through AccessControl. Rejected only when `burnAndMinter` already holds
   * *both* roles; holding just one still builds, since this call is what completes the pair.
   *
   * @see {@link deployTokenPool} — the primary use case is granting these roles to a freshly
   * deployed pool
   *
   * @throws {@link CCTContractTypeInvalidError} if `tokenAddress` is neither a BurnMintERC677
   * token nor a supported CrossChainToken
   * @throws {@link CCTContractVersionUnsupportedError} if CrossChainToken reports an unsupported version
   * @throws {@link CCTParamsInvalidError} if any param is invalid, `sender` lacks the version's
   * role-admin permission, or `burnAndMinter` already holds both roles
   *
   * @example
   * ```typescript
   * // build only — sign later (multisig / offline). `sender` must be the v1 owner or v2 role admin.
   * const cct = EVMTokenManager.fromChain(chain)
   * const unsigned = await cct.generateUnsignedGrantMintAndBurnRoles({
   *   tokenAddress: '0xToken...',
   *   burnAndMinter: '0xPool...', // the token's burn/mint pool
   *   sender: '0xTokenOwner...',
   * })
   * ```
   */
  generateUnsignedGrantMintAndBurnRoles(opts: GrantMintAndBurnRolesParams): Promise<UnsignedEVMTx> {
    return this.#grantMintAndBurnRoles.generate(this.chain, opts)
  }

  /**
   * Grants a supported CCT token's mint and burn roles to one account, signing + submitting with
   * `opts.wallet` (the v1 token owner or v2 mint/burn role admin).
   *
   * @remarks See {@link generateUnsignedGrantMintAndBurnRoles} for the version and redundancy
   * rules. `sender` defaults to the wallet's address, so the role-admin gate always runs before
   * this submits.
   *
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to a different chain
   * @throws {@link CCTContractTypeInvalidError} if `tokenAddress` is neither a BurnMintERC677
   * token nor a supported CrossChainToken
   * @throws {@link CCTContractVersionUnsupportedError} if CrossChainToken reports an unsupported version
   * @throws {@link CCTParamsInvalidError} if any param is invalid, `sender` is given and is not
   * the wallet's address, the wallet lacks the version's role-admin permission, or
   * `burnAndMinter` already holds both roles
   * @throws {@link CCIPExecTxRevertedError} if the tx reverts on-chain
   * @throws {@link CCTTxFailedError} if submission fails before broadcast
   * @throws {@link CCTTxNotConfirmedError} if it is not confirmed in time
   *
   * @example
   * ```typescript
   * const cct = EVMTokenManager.fromChain(chain)
   * const { hash } = await cct.grantMintAndBurnRoles({
   *   tokenAddress: '0xToken...',
   *   burnAndMinter: '0xPool...',
   *   wallet, // v1 token owner or v2 mint/burn role admin
   * })
   * ```
   */
  grantMintAndBurnRoles(
    opts: EVMExecuteParams<GrantMintAndBurnRolesParams>,
  ): Promise<TransactionResult> {
    return this.#grantMintAndBurnRoles.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned `grantMintRole` tx (for multisig / offline signing): grants a
   * supported CCT token's mint role to one account. Pair it with
   * {@link generateUnsignedGrantBurnRole}, or use
   * {@link generateUnsignedGrantMintAndBurnRoles} to grant both in one transaction.
   *
   * @remarks v1.5.1 / v1.6.2 tokens encode `grantMintRole` and require the token owner; a v2.0.0
   * `CrossChainToken` encodes `grantRole(MINTER_ROLE, minter)` and requires its mint-role admin.
   * A redundant grant is rejected, since the chain would mine it as a silent no-op rather than
   * revert.
   *
   * @see {@link deployTokenPool} — the primary use case is granting this role to a freshly
   * deployed pool
   *
   * @throws {@link CCTContractTypeInvalidError} if `tokenAddress` is neither a BurnMintERC677
   * token nor a supported CrossChainToken
   * @throws {@link CCTContractVersionUnsupportedError} if CrossChainToken reports an unsupported version
   * @throws {@link CCTParamsInvalidError} if any param is invalid, `sender` lacks the version's
   * role-admin permission, or `minter` already holds the mint role
   *
   * @example
   * ```typescript
   * const cct = EVMTokenManager.fromChain(chain)
   * const unsigned = await cct.generateUnsignedGrantMintRole({
   *   tokenAddress: '0xToken...',
   *   minter: '0xMinter...',
   *   sender: '0xTokenOwner...',
   * })
   * ```
   */
  generateUnsignedGrantMintRole(opts: GrantMintRoleParams): Promise<UnsignedEVMTx> {
    return this.#grantMintRole.generate(this.chain, opts)
  }

  /**
   * Grants a supported CCT token's mint role to one account, signing + submitting with
   * `opts.wallet` (the v1 token owner or v2 mint-role admin).
   *
   * @see {@link generateUnsignedGrantMintRole} for the version and redundancy rules.
   *
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to a different chain
   * @throws {@link CCTContractTypeInvalidError} if `tokenAddress` is neither a BurnMintERC677
   * token nor a supported CrossChainToken
   * @throws {@link CCTContractVersionUnsupportedError} if CrossChainToken reports an unsupported version
   * @throws {@link CCTParamsInvalidError} if any param is invalid, `sender` is given and is not
   * the wallet's address, the wallet lacks the version's role-admin permission, or `minter`
   * already holds the role
   * @throws {@link CCIPExecTxRevertedError} if the tx reverts on-chain
   * @throws {@link CCTTxFailedError} if submission fails before broadcast
   * @throws {@link CCTTxNotConfirmedError} if it is not confirmed in time
   *
   * @example
   * ```typescript
   * const cct = EVMTokenManager.fromChain(chain)
   * const { hash } = await cct.grantMintRole({
   *   tokenAddress: '0xToken...',
   *   minter: '0xMinter...',
   *   wallet, // v1 token owner or v2 mint-role admin
   * })
   * ```
   */
  grantMintRole(opts: EVMExecuteParams<GrantMintRoleParams>): Promise<TransactionResult> {
    return this.#grantMintRole.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned `grantBurnRole` tx (for multisig / offline signing): grants a
   * supported CCT token's burn role to one account. Pair it with
   * {@link generateUnsignedGrantMintRole}, or use
   * {@link generateUnsignedGrantMintAndBurnRoles} to grant both in one transaction.
   *
   * @remarks v1.5.1 / v1.6.2 tokens encode `grantBurnRole` and require the token owner; a v2.0.0
   * `CrossChainToken` encodes `grantRole(BURNER_ROLE, burner)` and requires its burn-role admin.
   * A redundant grant is rejected — see {@link generateUnsignedGrantMintRole}.
   *
   * @see {@link deployTokenPool} — the primary use case is granting this role to a freshly
   * deployed pool
   *
   * @throws {@link CCTContractTypeInvalidError} if `tokenAddress` is neither a BurnMintERC677
   * token nor a supported CrossChainToken
   * @throws {@link CCTContractVersionUnsupportedError} if CrossChainToken reports an unsupported version
   * @throws {@link CCTParamsInvalidError} if any param is invalid, `sender` lacks the version's
   * role-admin permission, or `burner` already holds the burn role
   *
   * @example
   * ```typescript
   * const cct = EVMTokenManager.fromChain(chain)
   * const unsigned = await cct.generateUnsignedGrantBurnRole({
   *   tokenAddress: '0xToken...',
   *   burner: '0xBurner...',
   *   sender: '0xTokenOwner...',
   * })
   * ```
   */
  generateUnsignedGrantBurnRole(opts: GrantBurnRoleParams): Promise<UnsignedEVMTx> {
    return this.#grantBurnRole.generate(this.chain, opts)
  }

  /**
   * Grants a supported CCT token's burn role to one account, signing + submitting with
   * `opts.wallet` (the v1 token owner or v2 burn-role admin).
   *
   * @remarks See {@link generateUnsignedGrantBurnRole} for the version and redundancy rules.
   *
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to a different chain
   * @throws {@link CCTContractTypeInvalidError} if `tokenAddress` is neither a BurnMintERC677
   * token nor a supported CrossChainToken
   * @throws {@link CCTContractVersionUnsupportedError} if CrossChainToken reports an unsupported version
   * @throws {@link CCTParamsInvalidError} if any param is invalid, `sender` is given and is not
   * the wallet's address, the wallet lacks the version's role-admin permission, or `burner`
   * already holds the role
   * @throws {@link CCIPExecTxRevertedError} if the tx reverts on-chain
   * @throws {@link CCTTxFailedError} if submission fails before broadcast
   * @throws {@link CCTTxNotConfirmedError} if it is not confirmed in time
   *
   * @example
   * ```typescript
   * const cct = EVMTokenManager.fromChain(chain)
   * const { hash } = await cct.grantBurnRole({
   *   tokenAddress: '0xToken...',
   *   burner: '0xBurner...',
   *   wallet, // v1 token owner or v2 burn-role admin
   * })
   * ```
   */
  grantBurnRole(opts: EVMExecuteParams<GrantBurnRoleParams>): Promise<TransactionResult> {
    return this.#grantBurnRole.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned `revokeMintRole` tx (for multisig / offline signing): removes a
   * supported CCT token's mint role from one account.
   *
   * @remarks v1.5.1 / v1.6.2 tokens encode `revokeMintRole`; a v2.0.0 `CrossChainToken` encodes
   * `revokeRole(MINTER_ROLE, minter)`. A missing role is rejected, since the chain would mine a
   * silent no-op.
   *
   * @see {@link deployTokenPool} — the mirror of the grant made to a freshly deployed pool
   *
   * @throws {@link CCTContractTypeInvalidError} if `tokenAddress` is neither a BurnMintERC677
   * token nor a supported CrossChainToken
   * @throws {@link CCTContractVersionUnsupportedError} if CrossChainToken reports an unsupported version
   * @throws {@link CCTParamsInvalidError} if any param is invalid, `sender` lacks the version's
   * role-admin permission, or `minter` does not currently hold the mint role
   *
   * @example
   * ```typescript
   * const cct = EVMTokenManager.fromChain(chain)
   * const unsigned = await cct.generateUnsignedRevokeMintRole({
   *   tokenAddress: '0xToken...',
   *   minter: '0xOldPool...', // must currently hold the role
   *   sender: '0xTokenOwner...',
   * })
   * ```
   */
  generateUnsignedRevokeMintRole(opts: RevokeMintRoleParams): Promise<UnsignedEVMTx> {
    return this.#revokeMintRole.generate(this.chain, opts)
  }

  /**
   * Removes a supported CCT token's mint role from one account, signing + submitting with
   * `opts.wallet` (the v1 token owner or v2 mint-role admin).
   *
   * @remarks See {@link generateUnsignedRevokeMintRole} for the version and role-state rules.
   *
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to a different chain
   * @throws {@link CCTContractTypeInvalidError} if `tokenAddress` is neither a BurnMintERC677
   * token nor a supported CrossChainToken
   * @throws {@link CCTContractVersionUnsupportedError} if CrossChainToken reports an unsupported version
   * @throws {@link CCTParamsInvalidError} if any param is invalid, `sender` is given and is not
   * the wallet's address, the wallet lacks the version's role-admin permission, or `minter` does
   * not hold the role
   * @throws {@link CCIPExecTxRevertedError} if the tx reverts on-chain
   * @throws {@link CCTTxFailedError} if submission fails before broadcast
   * @throws {@link CCTTxNotConfirmedError} if it is not confirmed in time
   *
   * @example
   * ```typescript
   * const cct = EVMTokenManager.fromChain(chain)
   * const { hash } = await cct.revokeMintRole({
   *   tokenAddress: '0xToken...',
   *   minter: '0xOldPool...',
   *   wallet, // v1 token owner or v2 mint-role admin
   * })
   * ```
   */
  revokeMintRole(opts: EVMExecuteParams<RevokeMintRoleParams>): Promise<TransactionResult> {
    return this.#revokeMintRole.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned `revokeBurnRole` tx (for multisig / offline signing): removes a
   * supported CCT token's burn role from one account.
   *
   * @remarks v1.5.1 / v1.6.2 tokens encode `revokeBurnRole`; a v2.0.0 `CrossChainToken` encodes
   * `revokeRole(BURNER_ROLE, burner)`. A missing role is rejected — see
   * {@link generateUnsignedRevokeMintRole}.
   *
   * @see {@link deployTokenPool} — the mirror of the grant made to a freshly deployed pool
   *
   * @throws {@link CCTContractTypeInvalidError} if `tokenAddress` is neither a BurnMintERC677
   * token nor a supported CrossChainToken
   * @throws {@link CCTContractVersionUnsupportedError} if CrossChainToken reports an unsupported version
   * @throws {@link CCTParamsInvalidError} if any param is invalid, `sender` lacks the version's
   * role-admin permission, or `burner` does not currently hold the burn role
   *
   * @example
   * ```typescript
   * const cct = EVMTokenManager.fromChain(chain)
   * const unsigned = await cct.generateUnsignedRevokeBurnRole({
   *   tokenAddress: '0xToken...',
   *   burner: '0xOldPool...', // must currently hold the role
   *   sender: '0xTokenOwner...',
   * })
   * ```
   */
  generateUnsignedRevokeBurnRole(opts: RevokeBurnRoleParams): Promise<UnsignedEVMTx> {
    return this.#revokeBurnRole.generate(this.chain, opts)
  }

  /**
   * Removes a supported CCT token's burn role from one account, signing + submitting with
   * `opts.wallet` (the v1 token owner or v2 burn-role admin).
   *
   * @remarks See {@link generateUnsignedRevokeBurnRole} for the version and role-state rules.
   *
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to a different chain
   * @throws {@link CCTContractTypeInvalidError} if `tokenAddress` is neither a BurnMintERC677
   * token nor a supported CrossChainToken
   * @throws {@link CCTContractVersionUnsupportedError} if CrossChainToken reports an unsupported version
   * @throws {@link CCTParamsInvalidError} if any param is invalid, `sender` is given and is not
   * the wallet's address, the wallet lacks the version's role-admin permission, or `burner` does
   * not hold the role
   * @throws {@link CCIPExecTxRevertedError} if the tx reverts on-chain
   * @throws {@link CCTTxFailedError} if submission fails before broadcast
   * @throws {@link CCTTxNotConfirmedError} if it is not confirmed in time
   *
   * @example
   * ```typescript
   * const cct = EVMTokenManager.fromChain(chain)
   * const { hash } = await cct.revokeBurnRole({
   *   tokenAddress: '0xToken...',
   *   burner: '0xOldPool...',
   *   wallet, // v1 token owner or v2 burn-role admin
   * })
   * ```
   */
  revokeBurnRole(opts: EVMExecuteParams<RevokeBurnRoleParams>): Promise<TransactionResult> {
    return this.#revokeBurnRole.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned `mint` tx (for multisig / offline signing): mints new supply of a
   * BurnMintERC677 token to `account`. The manual mint — seeding liquidity, topping up test
   * supply — not the bridge path, which mints through the pool.
   * @remarks v1.5.1 / v1.6.2 tokens only; v2.0.0's `CrossChainToken` gates minting through
   * AccessControl, which ships separately. `sender` is checked against the token's
   * `isMinter(address)`, **not** its owner: `mint` is `onlyMinter`, and the owner is the role
   * admin, who need not hold the role. Grant it first with `grantMintRole`. The full sequence:
   * {@link deployToken} → `grantMintRole` → {@link generateUnsignedMint}, checking the grant
   * landed with {@link isMinter} (or {@link getMinters} for the whole set).
   * @throws {@link CCTContractTypeInvalidError} if `tokenAddress` is not a BurnMintERC677 token
   * (a v2.0.0 `CrossChainToken` included, since it gates mint/burn through AccessControl)
   * @throws {@link CCTParamsInvalidError} if any param is invalid, or `sender` is given and does
   * not hold the token's mint role
   * @example
   * ```typescript
   * // build only — sign later (multisig / offline). `sender` must hold the mint role.
   * const unsigned = await cct.generateUnsignedMint({
   *   tokenAddress: '0xToken...',
   *   account: '0xRecipient...',
   *   amount: 1_000_000000000000000000n, // 1000 tokens at 18 decimals
   *   sender: '0xMinter...',
   * })
   * ```
   */
  generateUnsignedMint(opts: MintParams): Promise<UnsignedEVMTx> {
    return this.#mint.generate(this.chain, opts)
  }

  /**
   * Mints new supply of a BurnMintERC677 token to `account`, signing + submitting with
   * `opts.wallet` (an address holding the token's mint role).
   * @remarks See {@link generateUnsignedMint} for the version and role rules. `sender` defaults
   * to the wallet's address, so the mint-role check always runs before this submits.
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to a different chain
   * @throws {@link CCTContractTypeInvalidError} if `tokenAddress` is not a BurnMintERC677 token
   * (a v2.0.0 `CrossChainToken` included, since it gates mint/burn through AccessControl)
   * @throws {@link CCTParamsInvalidError} if any param is invalid, `sender` is given and is not
   * the wallet's address, or the wallet does not hold the token's mint role
   * @throws {@link CCIPExecTxRevertedError} if the tx reverts on-chain — e.g. the mint would
   * exceed the token's `maxSupply`, which is not pre-flighted
   * @throws {@link CCTTxFailedError} if submission fails before broadcast
   * @throws {@link CCTTxNotConfirmedError} if it is not confirmed in time
   * @example
   * ```typescript
   * const { hash } = await cct.mint({
   *   tokenAddress: '0xToken...',
   *   account: '0xRecipient...',
   *   amount: 1_000_000000000000000000n,
   *   wallet, // must hold the mint role
   * })
   * ```
   */
  mint(opts: EVMExecuteParams<MintParams>): Promise<TransactionResult> {
    return this.#mint.execute(this.chain, opts)
  }

  /**
   * Lists every account holding a BurnMintERC677 token's mint role, via `getMinters()`.
   * @remarks Informational, for audit and UX. To check *one* address, use {@link isMinter} — one
   * call instead of an unbounded set plus a client-side scan.
   * @remarks v1.5.1 / v1.6.2 tokens only: v2.0.0's `CrossChainToken` uses AccessControl, which
   * does not enumerate role members, so there is no equivalent read.
   * @throws {@link CCTParamsInvalidError} if `tokenAddress` is not a valid, non-zero address
   * @throws {@link CCTContractTypeInvalidError} if `tokenAddress` is not a BurnMintERC677 token
   * (a v2.0.0 `CrossChainToken` included, since it gates mint/burn through AccessControl)
   * @example
   * ```typescript
   * const minters = await cct.getMinters({ tokenAddress: '0xToken...' })
   * console.log(minters) // ['0xPool...', '0xOpsKey...']
   * ```
   */
  getMinters(opts: GetMintersParams): Promise<GetMintersResult> {
    return this.#getMinters.query(this.chain, opts)
  }

  /**
   * Lists every account holding a BurnMintERC677 token's burn role, via `getBurners()`.
   * @remarks Same shape and caveats as {@link getMinters}; to check one address, use
   * {@link isBurner}.
   * @throws {@link CCTParamsInvalidError} if `tokenAddress` is not a valid, non-zero address
   * @throws {@link CCTContractTypeInvalidError} if `tokenAddress` is not a BurnMintERC677 token
   * (a v2.0.0 `CrossChainToken` included, since it gates mint/burn through AccessControl)
   * @example
   * ```typescript
   * const burners = await cct.getBurners({ tokenAddress: '0xToken...' })
   * ```
   */
  getBurners(opts: GetBurnersParams): Promise<GetBurnersResult> {
    return this.#getBurners.query(this.chain, opts)
  }

  /**
   * Reads whether `account` holds a supported CCT token's mint role.
   * @remarks v1 uses `isMinter(address)`; v2 uses AccessControl `hasRole`. Use this individual
   * membership check rather than {@link getMinters}, which is v1-only.
   * @throws {@link CCTParamsInvalidError} if `tokenAddress` or `account` is not a valid, non-zero
   * address
   * @throws {@link CCTContractTypeInvalidError} if `tokenAddress` is neither a BurnMintERC677
   * token nor a supported CrossChainToken
   * @throws {@link CCTContractVersionUnsupportedError} if CrossChainToken reports an unsupported
   * version
   * @example
   * ```typescript
   * if (await cct.isMinter({ tokenAddress: '0xToken...', account: '0xOpsKey...' })) {
   *   await cct.mint({ tokenAddress: '0xToken...', account: '0xRecipient...', amount, wallet })
   * }
   * ```
   */
  isMinter(opts: IsMinterParams): Promise<IsMinterResult> {
    return this.#isMinter.query(this.chain, opts)
  }

  /**
   * Reads whether `account` holds a supported CCT token's burn role.
   * @remarks v1 uses `isBurner(address)`; v2 uses AccessControl `hasRole`. Use this individual
   * membership check rather than {@link getBurners}, which is v1-only.
   * @throws {@link CCTParamsInvalidError} if `tokenAddress` or `account` is not a valid, non-zero
   * address
   * @throws {@link CCTContractTypeInvalidError} if `tokenAddress` is neither a BurnMintERC677
   * token nor a supported CrossChainToken
   * @throws {@link CCTContractVersionUnsupportedError} if CrossChainToken reports an unsupported
   * version
   * @example
   * ```typescript
   * const poolCanBurn = await cct.isBurner({ tokenAddress: '0xToken...', account: '0xPool...' })
   * ```
   */
  isBurner(opts: IsBurnerParams): Promise<IsBurnerResult> {
    return this.#isBurner.query(this.chain, opts)
  }

  /**
   * Reads a token's current `owner()` (Ownable2Step), checksummed — the authority that grants and
   * revokes mint/burn roles on a BurnMintERC677 token.
   * @remarks Current owner only. A token's *proposed* owner is a `private` slot with no getter, so
   * a pending transfer cannot be read on EVM (same limitation as a v1 `acceptDefaultAdminTransfer`
   * / `acceptPoolOwnership`). On a v2.0.0 `CrossChainToken`, `owner()` aliases the
   * `DEFAULT_ADMIN_ROLE` holder — use {@link getTokenDefaultAdmin} for its pending transfer.
   * @throws {@link CCTParamsInvalidError} if `tokenAddress` is not a valid, non-zero address
   * @example
   * ```typescript
   * const owner = await cct.getTokenOwner({ tokenAddress: '0xToken...' })
   * ```
   */
  getTokenOwner(opts: GetTokenOwnerParams): Promise<GetTokenOwnerResult> {
    return this.#getTokenOwner.query(this.chain, opts)
  }

  /**
   * Reads a token's current `getCCIPAdmin()`, checksummed — the single-step CCIP admin the
   * `ccip-admin` registration method authorizes against.
   * @remarks Single-step: there is no pending CCIP admin slot, so this current value is complete
   * (contrast {@link getTokenDefaultAdmin}, which is two-step). `getCCIPAdmin()` is declared
   * identically across every supported token version.
   * @throws {@link CCTParamsInvalidError} if `tokenAddress` is not a valid, non-zero address
   * @example
   * ```typescript
   * const ccipAdmin = await cct.getCCIPAdmin({ tokenAddress: '0xToken...' })
   * ```
   */
  getCCIPAdmin(opts: GetCCIPAdminParams): Promise<GetCCIPAdminResult> {
    return this.#getCCIPAdmin.query(this.chain, opts)
  }

  /**
   * Reads a v2.0.0 `CrossChainToken`'s AccessControl default admin: its current `defaultAdmin` and
   * any scheduled `pendingDefaultAdmin` (`{ newAdmin, schedule }`), together.
   * @remarks `pendingDefaultAdmin` is omitted when no transfer is scheduled — test with
   * `'pendingDefaultAdmin' in result`, not a zero-address compare, mirroring
   * {@link getTokenAdminRegistry}'s `pendingAdministrator`. v2.0.0 CrossChainToken only; a v1.x
   * `FactoryBurnMintERC20` has no default admin — read its {@link getTokenOwner} instead.
   * @throws {@link CCTParamsInvalidError} if `tokenAddress` is not a valid, non-zero address
   * @example
   * ```typescript
   * const { defaultAdmin, pendingDefaultAdmin } = await cct.getTokenDefaultAdmin({
   *   tokenAddress: '0xToken...',
   * })
   * if (pendingDefaultAdmin) {
   *   console.log('pending', pendingDefaultAdmin.newAdmin, 'at', pendingDefaultAdmin.schedule)
   * }
   * ```
   */
  getTokenDefaultAdmin(opts: GetTokenDefaultAdminParams): Promise<GetTokenDefaultAdminResult> {
    return this.#getTokenDefaultAdmin.query(this.chain, opts)
  }

  /**
   * Builds an unsigned pool deployment tx (for multisig / offline signing). `type` selects
   * the pool contract — a `DeployableTokenPoolType` (`BurnMintTokenPool`, `BurnFromMintTokenPool`,
   * `BurnWithFromMintTokenPool`, `BurnToAddressTokenPool`, `BurnMintWithLockReleaseFlagTokenPool`,
   * `LockReleaseTokenPool`, or `SiloedLockReleaseTokenPool`; all v2.0.0). `BurnToAddressTokenPool`
   * additionally requires `burnAddress` ({@link DeployBurnToAddressTokenPoolParams}).
   * The deployed address is only known once mined, so it is NOT returned here; use
   * {@link deployTokenPool} to receive `{ hash, contractAddress, verification }`.
   * @remarks Same post-deploy setup caveat as {@link deployTokenPool} — a fresh pool must be
   * registered, role-granted, and lane-configured before it can bridge. `LockReleaseTokenPool`
   * additionally requires a pre-deployed `lockbox` ({@link DeployLockReleaseTokenPoolParams})
   * with the pool authorized on it. The full sequence: {@link deployToken} → {@link deployLockbox}
   * → {@link deployTokenPool} (passing the lockbox) → {@link updateLockboxAuthorizedCallers}
   * (`addedCallers: [pool]`, plus whoever funds it) → {@link setPool} → configure lanes →
   * {@link depositToLockbox}. The deposit is not optional: a v2.0.0 pool cannot release until
   * its lockbox holds liquidity. `SiloedLockReleaseTokenPool` takes no `lockbox`; its lockboxes
   * are bound per lane after deploy with {@link configureSiloedLockboxes} (see
   * {@link DeploySiloedLockReleaseTokenPoolParams}).
   * @throws {@link CCTParamsInvalidError} if any param is invalid
   * @example
   * ```typescript
   * const unsigned = await cct.generateUnsignedDeployTokenPool({
   *   type: 'BurnMintTokenPool', // burn-* variant; LockReleaseTokenPool additionally requires `lockbox`
   *   token: '0xToken...',
   *   localTokenDecimals: 18,
   *   rmnProxy: '0xRmnProxy...',
   *   router: '0xRouter...',
   *   sender: '0xDeployer...',
   * })
   * ```
   */
  generateUnsignedDeployTokenPool(opts: DeployTokenPoolParams): Promise<UnsignedEVMTx> {
    return this.#deployTokenPool.generate(this.chain, opts)
  }

  /**
   * Deploys a token pool, signing + submitting with `opts.wallet`; resolves to the tx hash, the
   * newly deployed pool address, and a `verification` ({@link ExplorerVerificationInput}) for
   * verifying the source on a block explorer. `type` selects the pool contract (a
   * `DeployableTokenPoolType`, v2.0.0).
   * @remarks Deploying the pool alone doesn't make it usable: register it with {@link setPool},
   * grant it the token's mint/burn roles (`grantMintAndBurnRoles`), and configure its remote
   * pools + rate limits before it can bridge. `LockReleaseTokenPool` also needs a pre-deployed
   * `lockbox` and the pool authorized on it ({@link DeployLockReleaseTokenPoolParams}). The full
   * sequence: {@link deployToken} → {@link deployLockbox} → {@link deployTokenPool} (passing the
   * lockbox) → {@link updateLockboxAuthorizedCallers} (`addedCallers: [pool]`, plus whoever funds it) →
   * {@link setPool} → configure lanes → {@link depositToLockbox}. The deposit is not optional: a
   * v2.0.0 pool cannot release until its lockbox holds liquidity. `SiloedLockReleaseTokenPool`
   * takes no `lockbox`; its lockboxes are bound per lane after deploy with
   * {@link configureSiloedLockboxes} (see {@link DeploySiloedLockReleaseTokenPoolParams}). `BurnToAddressTokenPool` requires an
   * immutable, non-zero `burnAddress` and burns by transferring to it, so it only needs the mint
   * role ({@link DeployBurnToAddressTokenPoolParams}). `BurnMintWithLockReleaseFlagTokenPool` only
   * fits lanes whose remote pool reads its `LOCK_RELEASE_FLAG` ({@link DeployBurnMintTokenPoolParams}).
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to a different chain
   * @throws {@link CCTParamsInvalidError} if any param is invalid
   * @throws {@link CCTTxFailedError} if the tx reverts, fails, or mines with no, invalid, or unexpected contract address
   *
   * @example
   * ```typescript
   * const { hash, contractAddress, verification } = await cct.deployTokenPool({
   *   type: 'LockReleaseTokenPool',
   *   token: '0xToken...',
   *   localTokenDecimals: 18,
   *   rmnProxy: '0xRmnProxy...',
   *   router: '0xRouter...',
   *   lockbox: '0xLockbox...', // required for LockReleaseTokenPool; must be a non-zero address
   *   wallet,
   * })
   * ```
   */
  deployTokenPool(opts: EVMExecuteParams<DeployTokenPoolParams>): Promise<DeployResult> {
    return this.#deployTokenPool.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned `CrossChainPoolToken` (v2.0.0) deployment tx (for multisig / offline
   * signing): an ERC20 that is its own token pool. The deployed address is only known once mined,
   * so it is NOT returned here: use {@link deployCrossChainPoolToken} to receive
   * `{ hash, contractAddress, verification }`.
   * @throws {@link CCTParamsInvalidError} if any param is invalid
   * @example
   * ```typescript
   * const unsigned = await cct.generateUnsignedDeployCrossChainPoolToken({
   *   name: 'My Token',
   *   symbol: 'MTK',
   *   decimals: 18,
   *   maxSupply: 0n, // 0 = unlimited
   *   rmnProxy: '0xRmnProxy...',
   *   router: '0xRouter...',
   *   sender: '0xDeployer...', // becomes the owner and, unless `ccipAdmin` is set, the CCIP admin
   * })
   * ```
   */
  generateUnsignedDeployCrossChainPoolToken(
    opts: DeployCrossChainPoolTokenParams,
  ): Promise<UnsignedEVMTx> {
    return this.#deployCrossChainPoolToken.generate(this.chain, opts)
  }

  /**
   * Deploys a `CrossChainPoolToken` (v2.0.0), an ERC20 that is its own token pool, signing +
   * submitting with `opts.wallet`; resolves to the tx hash, the newly deployed address (token and
   * pool alike), and a `verification` ({@link ExplorerVerificationInput}) for verifying the source
   * on a block explorer.
   * @remarks The deployer becomes the owner, and the CCIP admin unless `ccipAdmin` is set; there
   * are no mint/burn roles to grant. Then {@link registerAdmin} → {@link acceptAdmin} →
   * {@link setPool} (token and pool both `contractAddress`) → {@link applyChainUpdates}.
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to a different chain
   * @throws {@link CCTParamsInvalidError} if any param is invalid
   * @throws {@link CCTTxFailedError} if the tx reverts, fails, or mines with no, invalid, or unexpected contract address
   *
   * @example
   * ```typescript
   * const { hash, contractAddress, verification } = await cct.deployCrossChainPoolToken({
   *   name: 'My Token',
   *   symbol: 'MTK',
   *   decimals: 18,
   *   maxSupply: 0n,
   *   rmnProxy: '0xRmnProxy...',
   *   router: '0xRouter...',
   *   wallet,
   * })
   * ```
   */
  deployCrossChainPoolToken(
    opts: EVMExecuteParams<DeployCrossChainPoolTokenParams>,
  ): Promise<DeployResult> {
    return this.#deployCrossChainPoolToken.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned `ERC20LockBox` (v2.0.0) deployment tx (for multisig / offline signing).
   * A lockbox escrows a single `token` for `LockReleaseTokenPool`s. The deployed address is
   * only known once mined, so it is NOT returned here — use {@link deployLockbox} to receive
   * `{ hash, contractAddress, verification }`.
   * @remarks Deploy the lockbox before its pool, then authorize the pool on it with
   * {@link updateLockboxAuthorizedCallers} before the pool can lock/release.
   * @throws {@link CCTParamsInvalidError} if any param is invalid
   * @example
   * ```typescript
   * const unsigned = await cct.generateUnsignedDeployLockbox({
   *   token: '0xToken...', // must be non-zero; the same token the LockReleaseTokenPool manages
   *   sender: '0xDeployer...',
   * })
   * ```
   */
  generateUnsignedDeployLockbox(opts: DeployLockboxParams): Promise<UnsignedEVMTx> {
    return this.#deployLockbox.generate(this.chain, opts)
  }

  /**
   * Deploys an `ERC20LockBox` (v2.0.0), signing + submitting with `opts.wallet`; resolves to the
   * tx hash, the newly deployed lockbox address, and a `verification`
   * ({@link ExplorerVerificationInput}) for verifying the source on a block explorer.
   * @remarks Step two of the lock/release flow: {@link deployToken} → {@link deployLockbox} →
   * {@link deployTokenPool} (passing this lockbox) → {@link updateLockboxAuthorizedCallers}
   * (`addedCallers: [pool]`, plus whoever funds it) → {@link setPool} → configure lanes →
   * {@link depositToLockbox}. The deposit is not optional: a v2.0.0 pool cannot release until
   * its lockbox holds liquidity.
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to a different chain
   * @throws {@link CCTParamsInvalidError} if any param is invalid
   * @throws {@link CCTTxFailedError} if the tx reverts, fails, or mines with no, invalid, or unexpected contract address
   *
   * @example
   * ```typescript
   * const { hash, contractAddress, verification } = await cct.deployLockbox({
   *   token: '0xToken...',
   *   wallet,
   * })
   * ```
   */
  deployLockbox(opts: EVMExecuteParams<DeployLockboxParams>): Promise<DeployResult> {
    return this.#deployLockbox.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned `TokenPoolFactory` (v2.0.0) `deployTokenAndTokenPool` call — deploying a
   * CrossChainToken and its pool (and, for LockRelease, a lockbox) and configuring the given remote
   * lanes, all in one transaction — and returns it with the locally-predicted token, pool, and
   * (auto-deployed) lockbox addresses, known before signing.
   *
   * @remarks **Unsigned-only.** The factory salt is `keccak256(abi.encodePacked(salt, msg.sender))`,
   * so `sender` (whoever sends this) is baked into the addresses; sign with a wallet whose address
   * equals `sender`. The predicted pool address depends on the factory's `getStaticConfig()`
   * (`rmnProxy`/`ccipRouter`), read over RPC — pass `expectedStaticConfig` to pin it to trusted
   * values. Ownership is *proposed* (Ownable2Step) to `futureOwner`; batch the accepts separately.
   * @throws {@link CCTParamsInvalidError} on invalid params, empty init code, salt, static-config
   * mismatch, or an already-occupied predicted address
   * @throws {@link CCTContractTypeInvalidError} if `factory` is not a `TokenPoolFactory`
   * @throws {@link CCTContractVersionUnsupportedError} if it reports an unsupported version
   * @example
   * ```typescript
   * const { token, pool, transaction } = await cct.generateUnsignedDeployTokenAndTokenPoolViaFactory({
   *   factory: '0xFactory...',
   *   sender: '0xSafe...', // baked into the salt/addresses; must sign the tx
   *   salt: 'my-token-v1',
   *   type: 'BurnMintTokenPool',
   *   token: { name: 'My Token', symbol: 'MTK', decimals: 18, maxSupply: 0n },
   * })
   * ```
   */
  generateUnsignedDeployTokenAndTokenPoolViaFactory(
    opts: DeployTokenAndTokenPoolViaFactoryParams,
  ): Promise<FactoryDeploy> {
    return deployTokenAndTokenPoolViaFactory(this.chain, opts)
  }

  /**
   * Builds an unsigned `TokenPoolFactory` (v2.0.0) `deployTokenPoolWithExistingToken` call for an
   * already-deployed token (any ERC20 — the factory does not require a CrossChainToken), configuring
   * the given remote lanes, and returns it with the locally-predicted pool and (auto-deployed)
   * lockbox addresses, known before signing.
   *
   * @remarks Same unsigned-only, sender-bound-salt, and RPC-trust caveats as
   * {@link generateUnsignedDeployTokenAndTokenPoolViaFactory}.
   * @throws {@link CCTParamsInvalidError} on invalid params, empty init code, salt, static-config
   * mismatch, or an already-occupied predicted address
   * @throws {@link CCTContractTypeInvalidError} if `factory` is not a `TokenPoolFactory`
   * @throws {@link CCTContractVersionUnsupportedError} if it reports an unsupported version
   * @example
   * ```typescript
   * const { pool, transaction } = await cct.generateUnsignedDeployTokenPoolWithExistingTokenViaFactory({
   *   factory: '0xFactory...',
   *   sender: '0xSafe...', // baked into the salt/addresses; must sign the tx
   *   salt: 'my-pool-v1',
   *   type: 'BurnMintTokenPool',
   *   token: '0xExistingToken...',
   *   localTokenDecimals: 18,
   * })
   * ```
   */
  generateUnsignedDeployTokenPoolWithExistingTokenViaFactory(
    opts: DeployTokenPoolWithExistingTokenViaFactoryParams,
  ): Promise<FactoryDeploy> {
    return deployTokenPoolWithExistingTokenViaFactory(this.chain, opts)
  }

  /**
   * Builds an unsigned `ERC20LockBox` `applyAuthorizedCallerUpdates` tx (for multisig / offline
   * signing) that adds/removes authorized callers. Authorize a `LockReleaseTokenPool` here so it
   * can lock/release against the lockbox.
   * @remarks `lockbox` is checked on-chain before any calldata is built: a call to an EOA or an
   * undeployed address executes nothing yet mines successfully, so an address that is not a
   * deployed `ERC20LockBox` is rejected here rather than returning an unsigned tx that silently
   * authorizes nobody. When `sender` is given it is checked against the lockbox's `owner()`, since
   * `applyAuthorizedCallerUpdates` is owner-only.
   * @throws {@link CCTParamsInvalidError} if any param is invalid, if no caller is supplied, if
   * nothing at `lockbox` answers `typeAndVersion()`, or if `sender` is not the lockbox owner
   * @throws {@link CCTContractTypeInvalidError} if `lockbox` is a different contract
   * @throws {@link CCTContractVersionUnsupportedError} if `lockbox` reports an unsupported version
   * @throws {@link CCIPTypeVersionInvalidError} if `lockbox` answers `typeAndVersion()` with an
   * unparseable string
   * @example
   * ```typescript
   * // `sender` must be the lockbox owner
   * const unsigned = await cct.generateUnsignedUpdateLockboxAuthorizedCallers({
   *   lockbox: '0xLockbox...',
   *   addedCallers: ['0xPool...'], // the LockReleaseTokenPool to authorize
   *   sender: '0xLockboxOwner...',
   * })
   * ```
   */
  generateUnsignedUpdateLockboxAuthorizedCallers(
    opts: UpdateLockboxAuthorizedCallersParams,
  ): Promise<UnsignedEVMTx> {
    return this.#updateLockboxAuthorizedCallers.generate(this.chain, opts)
  }

  /**
   * Adds/removes authorized callers on an `ERC20LockBox`, signing + submitting with `opts.wallet`
   * (the lockbox owner). Authorize the `LockReleaseTokenPool` before it can lock/release.
   * @remarks Rejects a `lockbox` that is not a deployed, supported `ERC20LockBox`, and a wallet
   * that is not its owner, before the wallet is asked to sign; see
   * {@link generateUnsignedUpdateLockboxAuthorizedCallers}.
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to a different chain
   * @throws {@link CCTParamsInvalidError} if any param is invalid, if no caller is supplied, if
   * nothing at `lockbox` answers `typeAndVersion()`, if `sender` differs from the wallet, or if the
   * wallet is not the lockbox owner
   * @throws {@link CCTContractTypeInvalidError} if `lockbox` is a different contract
   * @throws {@link CCTContractVersionUnsupportedError} if `lockbox` reports an unsupported version
   * @throws {@link CCIPTypeVersionInvalidError} if `lockbox` answers `typeAndVersion()` with an
   * unparseable string
   * @throws {@link CCTTxFailedError} if the tx reverts or fails
   * @example
   * ```typescript
   * // `wallet` must sign as the lockbox owner
   * const { hash } = await cct.updateLockboxAuthorizedCallers({
   *   lockbox: '0xLockbox...',
   *   addedCallers: ['0xPool...'],
   *   wallet,
   * })
   * ```
   */
  updateLockboxAuthorizedCallers(
    opts: EVMExecuteParams<UpdateLockboxAuthorizedCallersParams>,
  ): Promise<TransactionResult> {
    return this.#updateLockboxAuthorizedCallers.execute(this.chain, opts)
  }

  /**
   * Lists callers authorized to deposit into or withdraw from an `ERC20LockBox`.
   *
   * @throws {@link CCTParamsInvalidError} if `lockbox` is invalid
   * @throws {@link CCTContractTypeInvalidError} if `lockbox` is not `ERC20LockBox`
   *
   * @example
   * ```ts
   * const cct = EVMTokenManager.fromChain(chain)
   * const callers = await cct.getAllLockboxAuthorizedCallers({ lockbox: '0xLockbox...' })
   * ```
   */
  getAllLockboxAuthorizedCallers(
    opts: GetAllLockboxAuthorizedCallersParams,
  ): Promise<GetAllLockboxAuthorizedCallersResult> {
    return this.#getAllLockboxAuthorizedCallers.query(this.chain, opts)
  }

  /**
   * Builds an unsigned `ERC20LockBox` `deposit` tx (for multisig / offline signing) that funds
   * the lockbox a v2.0.0 LockRelease pool releases from.
   * @remarks The step the deploy sequences stop short of: a v2.0.0 pool cannot release anything
   * until its lockbox holds liquidity. The v2.0.0 replacement for {@link provideLiquidity}.
   * @remarks `sender` must itself be an authorized caller of the lockbox — authorizing the pool
   * is not enough, because the lockbox gates the *depositor* too — and must have approved the
   * **lockbox** (not the pool) for `amount` via {@link generateUnsignedApproveToken} /
   * {@link approveToken}. Both are checked before any calldata is built.
   * @throws {@link CCTParamsInvalidError} if any param is invalid, if nothing at `lockbox`
   * answers `typeAndVersion()`, if the lockbox escrows a different token, or if `sender` is not
   * an authorized caller
   * @throws {@link CCTContractTypeInvalidError} if `lockbox` is a different contract
   * @throws {@link CCTContractVersionUnsupportedError} if `lockbox` reports an unsupported version
   * @throws {@link CCTTxFailedError} if `sender` holds, or has approved the lockbox for, less
   * than `amount`
   * @example
   * ```typescript
   * const unsigned = await cct.generateUnsignedDepositToLockbox({
   *   lockbox: '0xLockbox...',
   *   token: '0xToken...',
   *   amount: 1_000000000000000000n,
   *   sender: '0xAuthorizedCaller...',
   * })
   * ```
   */
  generateUnsignedDepositToLockbox(opts: DepositToLockboxParams): Promise<UnsignedEVMTx> {
    return this.#depositToLockbox.generate(this.chain, opts)
  }

  /**
   * Deposits tokens into an `ERC20LockBox`, signing + submitting with `opts.wallet` (an
   * authorized caller of the lockbox, which must have approved it for `amount`).
   * @remarks Approve first with {@link approveToken}, naming the **lockbox** as `spender`.
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to a different chain
   * @throws {@link CCTParamsInvalidError} if any param is invalid, or the wallet is not an
   * authorized caller of the lockbox
   * @throws {@link CCTTxFailedError} if the wallet's balance or its allowance to the lockbox is
   * below `amount`
   * @throws {@link CCIPExecTxRevertedError} if the tx reverts on-chain
   * @throws {@link CCTTxFailedError} if submission fails before broadcast
   * @throws {@link CCTTxNotConfirmedError} if it is not confirmed in time
   * @example
   * ```typescript
   * await cct.approveToken({ tokenAddress: token, spender: lockbox, amount, wallet })
   * const { hash } = await cct.depositToLockbox({
   *   lockbox,
   *   token,
   *   amount,
   *   wallet,
   * })
   * ```
   */
  depositToLockbox(opts: EVMExecuteParams<DepositToLockboxParams>): Promise<TransactionResult> {
    return this.#depositToLockbox.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned `ERC20LockBox` `withdraw` tx (for multisig / offline signing) that pulls
   * liquidity back out to an explicit `recipient`.
   * @remarks The v2.0.0 replacement for {@link withdrawLiquidity}, with one difference worth
   * noting: the payout address is a parameter, not `msg.sender`.
   * @remarks `amount` of `MaxUint256` withdraws the lockbox's entire balance.
   * @throws {@link CCTParamsInvalidError} if any param is invalid, if nothing at `lockbox`
   * answers `typeAndVersion()`, if the lockbox escrows a different token, or if `sender` is not
   * an authorized caller
   * @throws {@link CCTContractTypeInvalidError} if `lockbox` is a different contract
   * @throws {@link CCTContractVersionUnsupportedError} if `lockbox` reports an unsupported version
   * @throws {@link CCTTxFailedError} if the lockbox holds less than `amount`
   * @example
   * ```typescript
   * const unsigned = await cct.generateUnsignedWithdrawFromLockbox({
   *   lockbox: '0xLockbox...',
   *   token: '0xToken...',
   *   amount: 1_000000000000000000n,
   *   recipient: '0xTreasury...',
   *   sender: '0xAuthorizedCaller...',
   * })
   * ```
   */
  generateUnsignedWithdrawFromLockbox(opts: WithdrawFromLockboxParams): Promise<UnsignedEVMTx> {
    return this.#withdrawFromLockbox.generate(this.chain, opts)
  }

  /**
   * Withdraws tokens from an `ERC20LockBox` to `recipient`, signing + submitting with
   * `opts.wallet` (an authorized caller of the lockbox).
   * @remarks The tokens go to `recipient`, which need not be the wallet.
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to a different chain
   * @throws {@link CCTParamsInvalidError} if any param is invalid, or the wallet is not an
   * authorized caller of the lockbox
   * @throws {@link CCTTxFailedError} if the lockbox holds less than `amount`
   * @throws {@link CCIPExecTxRevertedError} if the tx reverts on-chain
   * @throws {@link CCTTxFailedError} if submission fails before broadcast
   * @throws {@link CCTTxNotConfirmedError} if it is not confirmed in time
   * @example
   * ```typescript
   * const { hash } = await cct.withdrawFromLockbox({
   *   lockbox,
   *   token,
   *   amount: MaxUint256, // the whole balance
   *   recipient: '0xTreasury...',
   *   wallet,
   * })
   * ```
   */
  withdrawFromLockbox(
    opts: EVMExecuteParams<WithdrawFromLockboxParams>,
  ): Promise<TransactionResult> {
    return this.#withdrawFromLockbox.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned `ERC20LockBox` `transferOwnership` tx (for multisig / offline signing).
   * @remarks Step one of two: nothing changes until `newOwner` calls
   * {@link acceptLockboxOwnership}, and until then the current owner keeps every privilege.
   * Re-proposing replaces the pending address, and proposing the zero address cancels the transfer.
   * @remarks `lockbox` is checked on-chain before any calldata is built, so a pool, token or EOA
   * address is rejected rather than having its own ownership proposed away. The lockbox's
   * `owner()` is read either way: `sender`, when given, is checked against it, and `newOwner` is
   * bounded away from it.
   * @throws {@link CCTParamsInvalidError} if any param is invalid, if nothing at `lockbox` answers
   * `typeAndVersion()`, if `sender` is not the lockbox owner, or if `newOwner` equals `sender` or
   * the current owner (the lockbox would revert `CannotTransferToSelf`)
   * @throws {@link CCTContractTypeInvalidError} if `lockbox` is a different contract
   * @throws {@link CCTContractVersionUnsupportedError} if `lockbox` reports an unsupported version
   * @throws {@link CCIPTypeVersionInvalidError} if `lockbox` answers `typeAndVersion()` with an
   * unparseable string
   * @example
   * ```typescript
   * const unsigned = await cct.generateUnsignedTransferLockboxOwnership({
   *   lockbox: '0xLockbox...',
   *   newOwner: '0xNewOwner...', // must separately call acceptLockboxOwnership
   *   sender: '0xLockboxOwner...',
   * })
   * ```
   */
  generateUnsignedTransferLockboxOwnership(
    opts: TransferLockboxOwnershipParams,
  ): Promise<UnsignedEVMTx> {
    return this.#transferLockboxOwnership.generate(this.chain, opts)
  }

  /**
   * Proposes a new `ERC20LockBox` owner, signing + submitting with `opts.wallet` (the current
   * lockbox owner, and what `sender` defaults to). Step one of two, per
   * {@link generateUnsignedTransferLockboxOwnership}.
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to a different chain
   * @throws {@link CCTParamsInvalidError} if any param is invalid, if nothing at `lockbox` answers
   * `typeAndVersion()`, if `sender` differs from the wallet, if the wallet is not the lockbox
   * owner, or if `newOwner` is the current owner
   * @throws {@link CCTContractTypeInvalidError} if `lockbox` is a different contract
   * @throws {@link CCTContractVersionUnsupportedError} if `lockbox` reports an unsupported version
   * @throws {@link CCIPExecTxRevertedError} if the tx reverts on-chain
   * @throws {@link CCTTxFailedError} if submission fails before broadcast
   * @throws {@link CCTTxNotConfirmedError} if it is not confirmed in time
   * @example
   * ```typescript
   * const { hash } = await cct.transferLockboxOwnership({
   *   lockbox: '0xLockbox...',
   *   newOwner: '0xNewOwner...',
   *   wallet, // the current lockbox owner
   * })
   * ```
   */
  transferLockboxOwnership(
    opts: EVMExecuteParams<TransferLockboxOwnershipParams>,
  ): Promise<TransactionResult> {
    return this.#transferLockboxOwnership.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned `ERC20LockBox` `acceptOwnership` tx (for multisig / offline signing),
   * completing a transfer proposed by {@link generateUnsignedTransferLockboxOwnership}.
   * @remarks `lockbox` is checked on-chain before any calldata is built, so a pool or token address
   * is rejected rather than completing that contract's pending transfer instead.
   * @remarks **Nothing about the caller can be pre-flighted:** the lockbox keeps its pending owner
   * in a `private` slot with no getter, so a tx signed by anyone other than the proposed owner is
   * only rejected on-chain. `sender` therefore just sets `tx.from`.
   * @throws {@link CCTParamsInvalidError} if `lockbox` or `sender` is invalid, or nothing at
   * `lockbox` answers `typeAndVersion()`
   * @throws {@link CCTContractTypeInvalidError} if `lockbox` is a different contract
   * @throws {@link CCTContractVersionUnsupportedError} if `lockbox` reports an unsupported version
   * @throws {@link CCIPTypeVersionInvalidError} if `lockbox` answers `typeAndVersion()` with an
   * unparseable string
   * @example
   * ```typescript
   * // signed by the address a previous transferLockboxOwnership proposed
   * const unsigned = await cct.generateUnsignedAcceptLockboxOwnership({
   *   lockbox: '0xLockbox...',
   *   sender: '0xProposedOwner...',
   * })
   * ```
   */
  generateUnsignedAcceptLockboxOwnership(
    opts: AcceptLockboxOwnershipParams,
  ): Promise<UnsignedEVMTx> {
    return this.#acceptLockboxOwnership.generate(this.chain, opts)
  }

  /**
   * Completes a pending `ERC20LockBox` ownership transfer, signing + submitting with `opts.wallet`
   * (the address {@link transferLockboxOwnership} proposed). A wallet that is not the proposed
   * owner reverts rather than failing validation, per
   * {@link generateUnsignedAcceptLockboxOwnership}.
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to a different chain
   * @throws {@link CCTParamsInvalidError} if `lockbox` is invalid, nothing at `lockbox` answers
   * `typeAndVersion()`, or `sender` is given and is not the wallet's address
   * @throws {@link CCTContractTypeInvalidError} if `lockbox` is a different contract
   * @throws {@link CCTContractVersionUnsupportedError} if `lockbox` reports an unsupported version
   * @throws {@link CCIPExecTxRevertedError} if the tx reverts on-chain, notably
   * `MustBeProposedOwner` when the wallet is not the lockbox's proposed owner
   * @throws {@link CCTTxFailedError} if submission fails before broadcast
   * @throws {@link CCTTxNotConfirmedError} if it is not confirmed in time
   * @example
   * ```typescript
   * const { hash } = await cct.acceptLockboxOwnership({
   *   lockbox: '0xLockbox...',
   *   wallet, // the proposed owner
   * })
   * ```
   */
  acceptLockboxOwnership(
    opts: EVMExecuteParams<AcceptLockboxOwnershipParams>,
  ): Promise<TransactionResult> {
    return this.#acceptLockboxOwnership.execute(this.chain, opts)
  }

  /**
   * Reads a pool's admin state, v1.5.0 through v2.0.0: the `owner` every pool write is gated on,
   * the `rateLimitAdmin` role, its token/router and configured lanes — plus, on v2.0.0 pools, the
   * `feeAdmin` role, the allowed finality window, and a lock/release pool's `lockBox`.
   * @remarks The result is a union: `state.version === '2.0.0'` gates the roles and finality
   * window that version added, and `state.type === 'LockReleaseTokenPool'` gates its `lockBox`
   * (see the example) — a `SiloedLockReleaseTokenPool` reports no `lockBox`, since it escrows per
   * remote chain (read those with {@link getAllSiloedLockboxConfigs}). For a legacy pool's
   * `allowList` / `rebalancer`, or a v1.5.0 `*AndProxy` pool's `previousPool` (it reads here as its
   * base `type`), use `cct.chain.getTokenPoolConfig()`, the tolerant transfer-flow read. No pool
   * version exposes a pending-owner getter, so a proposed owner is not readable here.
   * @remarks The one op that reads the USDC/CCTP pools (`USDC_TOKEN_POOL_TYPES`, also at v1.6.2
   * and v1.6.5): their base state, with no USDC fields. A `USDCTokenPoolProxy` is not a pool and
   * throws {@link CCTContractTypeInvalidError}: read one of its `getPools()` instead.
   * @remarks The Solana counterpart, `SolanaTokenManager.getTokenPoolState`, returns a different
   * shape: its fields nest under `state.config` where these are flat, it spells `token` /
   * `tokenDecimals` / `rmnProxy` as `config.mint` / `config.decimals` / `config.rmnRemote`, and its
   * `version` is the account-layout number, not this protocol semver. `owner`, `rateLimitAdmin`
   * and `router` are named alike on both.
   * @throws {@link CCTParamsInvalidError} if `poolAddress` is not a valid address
   * @throws {@link CCTContractTypeInvalidError} if the pool is not a supported CCT pool type
   * @throws {@link CCTContractVersionUnsupportedError} if the pool's version is not a known one
   * @example
   * ```typescript
   * const state = await cct.getTokenPoolState({ poolAddress: '0xPool...' })
   * // state.owner must sign transferPoolOwnership / lane config; state.rateLimitAdmin may set rate limits
   * if (state.version === '2.0.0') {
   *   console.log(state.feeAdmin, state.finalityDepth)
   *   if (state.type === 'LockReleaseTokenPool') console.log(state.lockBox)
   * }
   * ```
   */
  getTokenPoolState(opts: GetTokenPoolStateParams): Promise<GetTokenPoolStateResult> {
    return this.#getTokenPoolState.query(this.chain, opts)
  }

  /**
   * Reads a pool's remote-lane configuration, v1.5.0 through v2.0.0: for each configured remote
   * chain, the `remoteToken`, the `remotePools` authorized to mint/release against it, and the
   * inbound/outbound rate-limiter buckets. Keyed by remote network name.
   * @remarks Omit `remoteChainSelector` to scan every lane the pool reports through
   * `getSupportedChains()`; provide it to read one, which is the cheaper call by far on a pool with
   * many lanes. Passing a selector the pool has no config for surfaces as
   * {@link CCIPTokenPoolChainConfigNotFoundError} rather than an empty result.
   *
   * A lane's rate limiter is nullable: `inboundRateLimiterState` / `outboundRateLimiterState` are
   * `null` when that direction is unlimited, so check for `null` before reading `.capacity`.
   * Amounts are in the *local* token's smallest unit. On v2.0.0 pools each entry additionally
   * carries `fastInboundRateLimiterState` / `fastOutboundRateLimiterState`, the separate buckets
   * applied to Faster-Than-Finality and safe-finality (FCR) transfers.
   * @remarks Every pool-version difference is handled for you — v1.5.0's singular `getRemotePool`
   * vs v1.5.1+'s `getRemotePools`, and a `USDCTokenPoolProxy`'s indirection through its underlying
   * pools. Reads only; to change a lane use the lane-configuration write ops.
   * @remarks The Solana counterpart, `SolanaTokenManager.getTokenPoolRemotes`, returns this same
   * {@link TokenPoolRemote} shape, but is addressed differently: it takes the token `mint` plus a
   * pool program, where this takes the pool contract address directly.
   * @throws {@link CCTParamsInvalidError} if `poolAddress` is not a valid address, or
   * `remoteChainSelector` is given and is not a `uint64`
   * @throws {@link CCIPTokenPoolChainConfigNotFoundError} if a scanned lane has no remote token
   * configured
   * @example
   * ```typescript
   * // every configured lane
   * const remotes = await cct.getTokenPoolRemotes({ poolAddress: '0xPool...' })
   * for (const [network, lane] of Object.entries(remotes)) {
   *   const inbound = lane.inboundRateLimiterState
   *   console.log(network, lane.remoteToken, lane.remotePools, inbound?.capacity ?? 'unlimited')
   * }
   *
   * // or just one, avoiding a full scan
   * const one = await cct.getTokenPoolRemotes({
   *   poolAddress: '0xPool...',
   *   remoteChainSelector: 5009297550715157269n, // ethereum-mainnet
   * })
   * ```
   */
  getTokenPoolRemotes(opts: GetTokenPoolRemotesParams): Promise<GetTokenPoolRemotesResult> {
    return this.#getTokenPoolRemotes.query(this.chain, opts)
  }

  /**
   * Reads a token pool's Ownable2Step `owner()`: the account every owner-gated pool write must be
   * signed by.
   * @remarks Works at every pool version. One `owner()` call after the `typeAndVersion`
   * resolution, instead of the full {@link getTokenPoolState} read. No pool version exposes a
   * pending-owner getter, so a proposed owner is not readable here.
   * @returns The owner, checksummed.
   * @throws {@link CCTParamsInvalidError} if `poolAddress` is not a valid address
   * @throws {@link CCTContractTypeInvalidError} if the pool's reported type is not supported
   * @throws {@link CCTContractVersionUnsupportedError} if the pool reports an unknown version
   * @example
   * ```typescript
   * const owner = await cct.getTokenPoolOwner({ poolAddress: '0xPool...' })
   * ```
   */
  getTokenPoolOwner(opts: GetTokenPoolOwnerParams): Promise<GetTokenPoolOwnerResult> {
    return this.#getTokenPoolOwner.query(this.chain, opts)
  }

  /**
   * Reads whether a token pool serves `tokenAddress`, from its `isSupportedToken(token)`.
   * @remarks Works at every pool version. `true` only for the one token set in the pool's
   * constructor, the `token` that {@link getTokenPoolState} returns.
   * @returns `true` if `tokenAddress` is the pool's token.
   * @remarks On a multi-token pool: the token is registered with its PoolConfigManager and its
   * lock-or-burn flavor is served.
   * @throws {@link CCTParamsInvalidError} if `poolAddress` or `tokenAddress` is not a valid
   * address
   * @throws {@link CCTContractTypeInvalidError} if the pool's reported type is not supported
   * @throws {@link CCTContractVersionUnsupportedError} if the pool reports an unknown version
   * @example
   * ```typescript
   * const supported = await cct.isSupportedToken({
   *   poolAddress: '0xPool...',
   *   tokenAddress: '0xToken...',
   * })
   * ```
   */
  isSupportedToken(opts: IsSupportedTokenParams): Promise<IsSupportedTokenResult> {
    return this.#isSupportedToken.query(this.chain, opts)
  }

  /**
   * Builds an unsigned pool `setRemotePool` tx (for multisig / offline signing), replacing the
   * remote pool a lane accepts.
   * @remarks **v1.5.0 pools only.** A v1.5.0 pool holds exactly one remote pool per lane, and this
   * call overwrites it. v1.5.1 replaced it with the additive `addRemotePool` / `removeRemotePool`
   * pair and dropped `setRemotePool` from the ABI, so a v1.5.1, v1.6.1 or v2.0.0 pool throws
   * {@link CCTOperationUnsupportedError} — use {@link generateUnsignedAddRemotePool} /
   * {@link generateUnsignedRemoveRemotePool} there. No emulation is attempted: replacing a set of
   * unknown size is not one transaction.
   * @remarks `remotePoolAddress` is the *remote* chain's pool address in that chain's own format
   * (`0x…` for EVM, base58 for Solana), validated against `remoteChainSelector`'s family and
   * encoded to the 32-byte padded `bytes` the pool stores.
   * @remarks Owner-gated on-chain. When `sender` is given it is checked against the pool's current
   * `owner` before any calldata is built; omit it to build for a signer that is not known yet.
   * @throws {@link CCTParamsInvalidError} if any param is invalid, or `sender` is given and is not
   * the pool owner
   * @throws {@link CCTOperationUnsupportedError} if the pool is v1.5.1 or newer
   * @throws {@link CCTContractTypeInvalidError} if `poolAddress` is not a supported pool type
   * @example
   * ```typescript
   * const unsigned = await cct.generateUnsignedSetRemotePool({
   *   poolAddress: '0xPool...', // a v1.5.0 pool
   *   remoteChainSelector: 5009297550715157269n, // ethereum-mainnet
   *   remotePoolAddress: '0xRemotePool...', // the remote chain's own format, e.g. base58 for Solana
   *   sender: '0xPoolOwner...',
   * })
   * ```
   */
  generateUnsignedSetRemotePool(opts: SetRemotePoolParams): Promise<UnsignedEVMTx> {
    return this.#setRemotePool.generate(this.chain, opts)
  }

  /**
   * Replaces the remote pool a v1.5.0 pool accepts on one lane, signing + submitting with
   * `opts.wallet`. See {@link generateUnsignedSetRemotePool} for the version range and the
   * `remotePoolAddress` encoding.
   * @remarks `sender` defaults to the signing wallet, which must be the pool owner; passing a
   * different `sender` is rejected rather than signed — build with
   * {@link generateUnsignedSetRemotePool} for externally-signed flows.
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to a different chain
   * @throws {@link CCTParamsInvalidError} if any param is invalid, or `sender` is given and is not
   * the wallet's address / the pool owner
   * @throws {@link CCTOperationUnsupportedError} if the pool is v1.5.1 or newer
   * @throws {@link CCIPExecTxRevertedError} if the tx reverts on-chain
   * @throws {@link CCTTxFailedError} if submission fails before broadcast
   * @throws {@link CCTTxNotConfirmedError} if it is not confirmed in time
   * @example
   * ```typescript
   * const { hash } = await cct.setRemotePool({
   *   poolAddress: '0xPool...', // a v1.5.0 pool
   *   remoteChainSelector: 5009297550715157269n,
   *   remotePoolAddress: '0xRemotePool...',
   *   wallet, // the pool owner
   * })
   * ```
   */
  setRemotePool(opts: EVMExecuteParams<SetRemotePoolParams>): Promise<TransactionResult> {
    return this.#setRemotePool.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned pool `addRemotePool` tx (for multisig / offline signing), authorizing one
   * more remote pool on a lane.
   * @remarks **v1.5.1 and later pools.** From v1.5.1 a lane holds a *set* of remote
   * pools, which is what makes a zero-downtime remote-side pool upgrade possible: add the new
   * pool, drain the old one, then {@link removeRemotePool}. A v1.5.0 pool has no additive
   * primitive and throws {@link CCTOperationUnsupportedError} — it only supports the wholesale
   * {@link setRemotePool}.
   * @remarks `remotePoolAddress` is the *remote* chain's pool address in that chain's own format
   * (`0x…` for EVM, base58 for Solana), validated against `remoteChainSelector`'s family and
   * encoded to the 32-byte padded `bytes` the pool stores.
   * @remarks Pre-checked against the chain: the lane's currently registered remote pools are read
   * (scoped to `remoteChainSelector`, one call) and an address already among them is rejected
   * locally instead of reverting on-chain. A lane with no configuration yet counts as having none.
   * Owner-gated: a given `sender` is checked against the pool's `owner`.
   * @throws {@link CCTParamsInvalidError} if any param is invalid, `sender` is given and is not the
   * pool owner, or `remotePoolAddress` is already registered on that lane
   * @throws {@link CCTOperationUnsupportedError} if the pool is v1.5.0
   * @throws {@link CCTContractTypeInvalidError} if `poolAddress` is not a supported pool type
   * @example
   * ```typescript
   * const unsigned = await cct.generateUnsignedAddRemotePool({
   *   poolAddress: '0xPool...',
   *   remoteChainSelector: 16015286601757825753n, // ethereum-testnet-sepolia
   *   remotePoolAddress: '0xNewRemotePool...',
   *   sender: '0xPoolOwner...',
   * })
   * ```
   * @throws {@link CCTContractTypeInvalidError} if the pool is a multi-token pool: the reason names
   * `applyMultiTokenPoolInlineRemotePoolConfigUpdates` (or the remote pool policy op)
   */
  generateUnsignedAddRemotePool(opts: AddRemotePoolParams): Promise<UnsignedEVMTx> {
    return this.#addRemotePool.generate(this.chain, opts)
  }

  /**
   * Authorizes an additional remote pool on one lane of a v1.5.1+ pool, signing + submitting with
   * `opts.wallet`. See {@link generateUnsignedAddRemotePool} for the version range, the
   * `remotePoolAddress` encoding and the duplicate pre-check.
   * @remarks `sender` defaults to the signing wallet, which must be the pool owner; passing a
   * different `sender` is rejected rather than signed — build with
   * {@link generateUnsignedAddRemotePool} for externally-signed flows.
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to a different chain
   * @throws {@link CCTParamsInvalidError} if any param is invalid, `sender` is given and is not the
   * wallet's address / the pool owner, or `remotePoolAddress` is already registered on that lane
   * @throws {@link CCTOperationUnsupportedError} if the pool is v1.5.0
   * @throws {@link CCIPExecTxRevertedError} if the tx reverts on-chain
   * @throws {@link CCTTxFailedError} if submission fails before broadcast
   * @throws {@link CCTTxNotConfirmedError} if it is not confirmed in time
   * @example
   * ```typescript
   * const { hash } = await cct.addRemotePool({
   *   poolAddress: '0xPool...',
   *   remoteChainSelector: 16015286601757825753n,
   *   remotePoolAddress: '0xNewRemotePool...',
   *   wallet, // the pool owner
   * })
   * ```
   * @throws {@link CCTContractTypeInvalidError} if the pool is a multi-token pool: the reason names
   * `applyMultiTokenPoolInlineRemotePoolConfigUpdates` (or the remote pool policy op)
   */
  addRemotePool(opts: EVMExecuteParams<AddRemotePoolParams>): Promise<TransactionResult> {
    return this.#addRemotePool.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned pool `removeRemotePool` tx (for multisig / offline signing),
   * de-authorizing one remote pool on a lane.
   * @remarks **v1.5.1 and later pools** — the versions where a lane holds a set of remote
   * pools. The last step of a remote-side pool upgrade started with {@link addRemotePool}. A
   * v1.5.0 pool has no removal primitive and throws {@link CCTOperationUnsupportedError}; its
   * single remote pool can only be overwritten via {@link setRemotePool}.
   * @remarks `remotePoolAddress` is the *remote* chain's pool address in that chain's own format
   * (`0x…` for EVM, base58 for Solana), validated against `remoteChainSelector`'s family and
   * encoded to the 32-byte padded `bytes` the pool stores.
   * @remarks Pre-checked against the chain: the lane's registered remote pools are read (scoped to
   * `remoteChainSelector`, one call) and an address that is not among them is rejected locally
   * instead of reverting on-chain. Removing the lane's last remote pool is allowed — the contract
   * decides — but a lane with no configuration at all has nothing to remove and is rejected.
   * Owner-gated: a given `sender` is checked against the pool's `owner`.
   * @throws {@link CCTParamsInvalidError} if any param is invalid, `sender` is given and is not the
   * pool owner, or `remotePoolAddress` is not registered on that lane
   * @throws {@link CCTOperationUnsupportedError} if the pool is v1.5.0
   * @throws {@link CCTContractTypeInvalidError} if `poolAddress` is not a supported pool type
   * @example
   * ```typescript
   * const unsigned = await cct.generateUnsignedRemoveRemotePool({
   *   poolAddress: '0xPool...',
   *   remoteChainSelector: 16015286601757825753n,
   *   remotePoolAddress: '0xDrainedRemotePool...',
   *   sender: '0xPoolOwner...',
   * })
   * ```
   * @throws {@link CCTContractTypeInvalidError} if the pool is a multi-token pool: the reason names
   * `applyMultiTokenPoolInlineRemotePoolConfigUpdates` (or the remote pool policy op)
   */
  generateUnsignedRemoveRemotePool(opts: RemoveRemotePoolParams): Promise<UnsignedEVMTx> {
    return this.#removeRemotePool.generate(this.chain, opts)
  }

  /**
   * De-authorizes a remote pool on one lane of a v1.5.1+ pool, signing + submitting with
   * `opts.wallet`. See {@link generateUnsignedRemoveRemotePool} for the version range, the
   * `remotePoolAddress` encoding and the membership pre-check.
   * @remarks `sender` defaults to the signing wallet, which must be the pool owner; passing a
   * different `sender` is rejected rather than signed — build with
   * {@link generateUnsignedRemoveRemotePool} for externally-signed flows.
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to a different chain
   * @throws {@link CCTParamsInvalidError} if any param is invalid, `sender` is given and is not the
   * wallet's address / the pool owner, or `remotePoolAddress` is not registered on that lane
   * @throws {@link CCTOperationUnsupportedError} if the pool is v1.5.0
   * @throws {@link CCIPExecTxRevertedError} if the tx reverts on-chain
   * @throws {@link CCTTxFailedError} if submission fails before broadcast
   * @throws {@link CCTTxNotConfirmedError} if it is not confirmed in time
   * @example
   * ```typescript
   * const { hash } = await cct.removeRemotePool({
   *   poolAddress: '0xPool...',
   *   remoteChainSelector: 16015286601757825753n,
   *   remotePoolAddress: '0xDrainedRemotePool...',
   *   wallet, // the pool owner
   * })
   * ```
   * @throws {@link CCTContractTypeInvalidError} if the pool is a multi-token pool: the reason names
   * `applyMultiTokenPoolInlineRemotePoolConfigUpdates` (or the remote pool policy op)
   */
  removeRemotePool(opts: EVMExecuteParams<RemoveRemotePoolParams>): Promise<TransactionResult> {
    return this.#removeRemotePool.execute(this.chain, opts)
  }

  /**
   * Applies the pool's remote-lane configuration, signing + submitting with `opts.wallet`.
   * @remarks Same params as {@link generateUnsignedApplyChainUpdates} — see there for how a
   * v1.5.0 pool is handled. `opts.sender` defaults to the wallet's own address (the only address
   * `onlyOwner` can pass) and is rejected if it differs, so the wallet must be the pool owner.
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to a different chain
   * @throws {@link CCTParamsInvalidError} if any param is invalid, a lane lists several remote
   * pools for a v1.5.0 pool, or `sender` is given and is not the wallet address / pool owner. As
   * with {@link generateUnsignedApplyChainUpdates}, an enabled rate limiter on a **v1.5.0 or
   * v1.5.1** pool must satisfy the stricter `0 < rate < capacity`.
   * @throws {@link CCIPExecTxRevertedError} if the tx reverts on-chain
   * @throws {@link CCTTxFailedError} if submission fails before broadcast
   * @throws {@link CCTTxNotConfirmedError} if it is not confirmed in time
   * @example
   * ```typescript
   * // `wallet` must sign as the pool owner
   * const { hash } = await cct.applyChainUpdates({
   *   poolAddress: '0xPool...',
   *   remoteChainSelectorsToRemove: [],
   *   chainsToAdd: [
   *     {
   *       remoteChainSelector: 16015286601757825753n,
   *       remoteTokenAddress: '0xRemoteToken...',
   *       remotePoolAddresses: ['0xRemotePool...'],
   *       inboundRateLimiterConfig: { enabled: false },
   *       outboundRateLimiterConfig: { enabled: false },
   *     },
   *   ],
   *   wallet,
   * })
   * ```
   */
  applyChainUpdates(opts: EVMExecuteParams<ApplyChainUpdatesParams>): Promise<TransactionResult> {
    return this.#applyChainUpdates.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned pool `applyChainUpdates` tx (for multisig / offline signing), configuring,
   * enabling and disabling the pool's remote lanes: remote token, remote pool(s), and both
   * directional rate limits.
   *
   * @remarks One parameter shape for every pool version: removals in
   * `remoteChainSelectorsToRemove`, additions in `chainsToAdd`, each addition carrying **plural**
   * `remotePoolAddresses` — the contract's own signature from v1.5.1 up (v1.6.0, v1.6.1 and
   * v2.0.0 included). A **v1.5.0** pool, detected from its on-chain `typeAndVersion` (a read this
   * op makes anyway), has an older signature, so the params are adapted to its single `chains`
   * array: each removal becomes an `allowed: false` lane, each addition an `allowed: true` lane.
   * A v1.5.0 pool holds a single remote pool per lane, so there each `remotePoolAddresses` must
   * have exactly one entry.
   *
   * Rate limits use the SDK's `enabled` spelling, not the ABI's `isEnabled`, matching the Solana
   * counterpart; amounts are in the token's smallest unit. Pass `opts.sender` to pre-flight it
   * against the pool's `owner()` — `applyChainUpdates` is `onlyOwner`.
   * @throws {@link CCTParamsInvalidError} if any param is invalid, a lane lists several remote
   * pools for a v1.5.0 pool, or `sender` is not the pool owner. An enabled rate limiter must have
   * `rate <= capacity` on every version; on a **v1.5.0, v1.5.1 or v1.6.0** pool the bound is
   * stricter (`0 < rate < capacity`), so a `rate` of `0n` or a `rate` equal to `capacity` is also
   * rejected there — v1.6.1 and v2.0.0 allow both.
   *
   * Each lane array must also be dense (no holes) and free of repeated selectors, and a lane
   * being *added* may not use the `0n` selector — the contract would accept it as a permanently
   * unroutable lane rather than reverting. `remoteChainSelectorsToRemove` still accepts `0n`, so
   * a pool already holding such a lane can be repaired; listing one selector in both
   * `chainsToAdd` and `remoteChainSelectorsToRemove` remains the wholesale-replace idiom.
   * @throws {@link CCTContractTypeInvalidError} if `poolAddress` is not a supported pool type
   * @throws {@link CCTContractVersionUnsupportedError} if the pool reports an unknown version
   * @example Enabling a lane while retiring an old one — the same call for any pool version:
   * ```typescript
   * const unsigned = await cct.generateUnsignedApplyChainUpdates({
   *   poolAddress: '0xPool...',
   *   sender: '0xPoolOwner...',
   *   remoteChainSelectorsToRemove: [3478487238524512106n], // arbitrum-sepolia
   *   chainsToAdd: [
   *     {
   *       remoteChainSelector: 16015286601757825753n, // ethereum-sepolia
   *       remoteTokenAddress: '0xRemoteToken...',
   *       remotePoolAddresses: ['0xRemotePool...'],
   *       inboundRateLimiterConfig: { enabled: true, capacity: 100_000_000n, rate: 167_000n },
   *       outboundRateLimiterConfig: { enabled: false },
   *     },
   *   ],
   * })
   * ```
   */
  generateUnsignedApplyChainUpdates(opts: ApplyChainUpdatesParams): Promise<UnsignedEVMTx> {
    return this.#applyChainUpdates.generate(this.chain, opts)
  }

  /**
   * Builds an unsigned `applyAllowListUpdates` tx (for multisig / offline signing): removes and
   * adds entries in the pool's sender allowlist in one call. Probes the pool's on-chain
   * `typeAndVersion` to resolve which contract holds its allowlist.
   * @remarks **The target moved in v2.0.0.** On v1.5.0–v1.6.1 the tx goes to the pool, gated on
   * the pool owner. A v2.0.0 pool has no allowlist of its own: the tx goes to its bound
   * `AdvancedPoolHooks` (see {@link EVMTokenManager.getAdvancedPoolHooks}), gated on the **hooks**
   * owner, and changes the allowlist of every pool bound to those hooks. A v2.0.0 pool with no
   * hooks bound is reported unsupported.
   *
   * `removes` are applied *before* `adds` on-chain. Either array may be omitted (defaults to `[]`),
   * but at least one address is required across both. They must hold no duplicates and no zero
   * address, and share no address — an address in both would end up
   * allowlisted (removes run first), which no caller can reasonably have meant.
   *
   * The holder must have been deployed **with** an allowlist (`allowlistEnabled` is immutable, and
   * the call reverts `AllowListNotEnabled` when false), and the update must actually change
   * state: the current allowlist is read first, and an entry the holder would silently ignore — a
   * `removes` that is not allowlisted, an `adds` that already is — is rejected here.
   *
   * Owner-only (`applyAllowListUpdates` is `onlyOwner`). When `sender` is supplied it is checked
   * against the holder's `owner()` before any calldata is built; omit it and no owner read is
   * made (nothing to compare against).
   * @throws {@link CCTOperationUnsupportedError} on a v2.0.0 pool with no hooks bound
   * @throws {@link CCTParamsInvalidError} if any param is invalid, `poolAddress` is the zero
   * address, both arrays are empty or omitted, an array holds duplicates or the zero address, an address
   * appears in both arrays, the holder has no allowlist enabled, a `removes` entry is not
   * currently allowlisted, an `adds` entry already is, or `sender` is given and is not the
   * holder's owner
   * @throws {@link CCTContractVersionUnsupportedError} if the pool reports an unknown version
   * @example
   * ```typescript
   * // build only — sign later (multisig / offline). `sender` must be the holder's owner.
   * const unsigned = await cct.generateUnsignedApplyAllowlistUpdates({
   *   poolAddress: '0xPool...',
   *   removes: ['0xRevoked...'],
   *   adds: ['0xNewSender...'],
   *   sender: '0xOwner...',
   * })
   * ```
   */
  generateUnsignedApplyAllowlistUpdates(opts: ApplyAllowlistUpdatesParams): Promise<UnsignedEVMTx> {
    return this.#applyAllowlistUpdates.generate(this.chain, opts)
  }

  /**
   * Removes and adds entries in the pool's sender allowlist, signing + submitting with
   * `opts.wallet`. `sender` defaults to the wallet's address and must equal it — the wallet must
   * own the allowlist holder: the pool on v1.5.0–v1.6.1, its bound `AdvancedPoolHooks` on v2.0.0.
   *
   * `removes` are applied *before* `adds` on-chain, so an address listed in both would end up
   * allowlisted; that is rejected, as are duplicates and the zero address. The holder must have an
   * allowlist enabled (`allowlistEnabled` is immutable — a holder deployed without one can never
   * gain it), and every entry must change state: the current allowlist is read first, and a
   * `removes` that is not allowlisted or an `adds` that already is fails here rather than mining
   * as a no-op.
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to a different chain
   * @throws {@link CCTOperationUnsupportedError} on a v2.0.0 pool with no hooks bound
   * @throws {@link CCTParamsInvalidError} if any param is invalid, `sender` is given and is not
   * the wallet's address, the wallet is not the holder's owner, it has no allowlist enabled, or
   * an entry would be a no-op (see {@link EVMTokenManager.generateUnsignedApplyAllowlistUpdates})
   * @throws {@link CCIPExecTxRevertedError} if the tx reverts on-chain
   * @throws {@link CCTTxFailedError} if submission fails before broadcast
   * @throws {@link CCTTxNotConfirmedError} if it is not confirmed in time
   * @example
   * ```typescript
   * const { hash } = await cct.applyAllowlistUpdates({
   *   poolAddress: '0xPool...',
   *   removes: ['0xRevoked...'],
   *   adds: ['0xNewSender...'],
   *   wallet,
   * })
   * ```
   */
  applyAllowlistUpdates(
    opts: EVMExecuteParams<ApplyAllowlistUpdatesParams>,
  ): Promise<TransactionResult> {
    return this.#applyAllowlistUpdates.execute(this.chain, opts)
  }

  /**
   * Reads the sender allowlist the pool enforces, checksummed: its own on v1.5.0–v1.6.1, its
   * bound `AdvancedPoolHooks`' on v2.0.0. A v2.0.0 pool with no hooks bound reads `[]`.
   * @remarks `[]` does not mean "anyone may send": pair with
   * {@link EVMTokenManager.getAllowlistEnabled}, since an enabled allowlist with no entries
   * rejects every sender.
   * @throws {@link CCTParamsInvalidError} if `poolAddress` is not a valid address
   * @throws {@link CCTContractTypeInvalidError} if the pool's reported type is not supported
   * @throws {@link CCTContractVersionUnsupportedError} if the pool reports an unknown version
   * @example
   * ```typescript
   * const senders = await cct.getAllowlist({ poolAddress: '0xPool...' })
   * ```
   */
  getAllowlist(opts: GetAllowlistParams): Promise<GetAllowlistResult> {
    return this.#getAllowlist.query(this.chain, opts)
  }

  /**
   * Reads whether the pool enforces a sender allowlist: its own immutable flag on v1.5.0–v1.6.1,
   * its bound `AdvancedPoolHooks`' on v2.0.0. A v2.0.0 pool with no hooks bound reads `false`.
   * @throws {@link CCTParamsInvalidError} if `poolAddress` is not a valid address
   * @throws {@link CCTContractTypeInvalidError} if the pool's reported type is not supported
   * @throws {@link CCTContractVersionUnsupportedError} if the pool reports an unknown version
   * @example
   * ```typescript
   * if (!(await cct.getAllowlistEnabled({ poolAddress: '0xPool...' })))
   *   console.log('any sender may transfer through this pool')
   * ```
   */
  getAllowlistEnabled(opts: GetAllowlistEnabledParams): Promise<GetAllowlistEnabledResult> {
    return this.#getAllowlistEnabled.query(this.chain, opts)
  }

  // ── Multi-token pool (MTTP): detection and stack reads ──

  /**
   * Reads whether `poolAddress` is a multi-token pool: ERC-165 `IMultiTokenPool`, falling back to
   * the `typeAndVersion` name when the call is missing.
   * @remarks The only ERC-165 probe in the CCT layer; core reads keep their synchronous name test.
   * Read-only: needs no wallet and builds no transaction.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC)
   * @example
   * ```typescript
   * const result = await cct.isMultiTokenPool({ poolAddress: '0xMultiTokenPool...' })
   * ```
   * @see {@link SolanaTokenManager.getPoolGroupFeatures} (Solana; shape differs)
   */
  isMultiTokenPool(opts: MultiTokenPoolReadParams): Promise<boolean> {
    return this.#isMultiTokenPool.query(this.chain, opts)
  }

  /**
   * Reads a multi-token pool: type, version, owner, pending owner, Router, RMN proxy and PCM.
   * @remarks The pending owner has no getter: it is read from the `Ownable2Step` storage slot,
   * after
   * checking that the owner slot holds `owner()`, so a different layout is reported, never misread.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC)
   * @throws {@link CCTContractTypeInvalidError} if the pool is not a multi-token pool
   * @throws {@link CCTContractVersionUnsupportedError} if its version is unknown
   * @throws {@link CCTDataDecodeError} if its storage is not the `Ownable2Step` layout
   * @example
   * ```typescript
   * const result = await cct.getMultiTokenPoolState({ poolAddress: '0xMultiTokenPool...' })
   * ```
   * @see {@link SolanaTokenManager.getPoolGroup} (Solana)
   */
  getMultiTokenPoolState(opts: MultiTokenPoolReadParams): Promise<GetMultiTokenPoolStateResult> {
    return this.#getMultiTokenPoolState.query(this.chain, opts)
  }

  /**
   * Reads and audits the whole stack: pool, PCM, three stores, owners, pending owners, authorized
   * callers, and the pools sharing the PCM.
   * @remarks Findings: `PCM_NOT_ON_STORE`, `STALE_PCM_AUTHORIZED` (another PCM can still write a
   * store), `EXTRA_STORE_CALLER`, `OWNER_MISMATCH` (pool, stores and PCM admin differ),
   * `PENDING_OWNERSHIP`, `TAR_MISMATCH`, `REGISTRATION_DIVERGED`, `ZERO_ADMIN_DELAY` (PCM
   * governance
   * changes are instant). Reads every registered token's pool from the TokenAdminRegistry, so its
   * cost grows with the token count.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC)
   * @throws {@link CCTContractTypeInvalidError} if a contract of the stack has the wrong type
   * @throws {@link CCTContractVersionUnsupportedError} if a version is unknown
   * @throws {@link CCTDataDecodeError} if a contract's storage is not the `Ownable2Step` layout its
   * pending owner is read from
   * @example
   * ```typescript
   * const { findings } = await cct.getMultiTokenPoolStack({ poolAddress: '0xMultiTokenPool...' })
   * for (const f of findings) console.log(f.severity, f.check, f.reason)
   * ```
   */
  getMultiTokenPoolStack(opts: MultiTokenPoolReadParams): Promise<GetMultiTokenPoolStackResult> {
    return this.#getMultiTokenPoolStack.query(this.chain, opts)
  }

  /**
   * Reads the PCM: static config, TAR and default-admin state (pending admin, delays).
   * @remarks Read-only: needs no wallet and builds no transaction.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC)
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PCM, or `poolAddress` is not
   * a multi-token pool
   * @throws {@link CCTContractVersionUnsupportedError} if a version is unknown
   * @example
   * ```typescript
   * const result = await cct.getPoolConfigManagerState({ poolAddress: '0xMultiTokenPool...' })
   * ```
   */
  getPoolConfigManagerState(
    opts: PoolConfigManagerTarget,
  ): Promise<GetPoolConfigManagerStateResult> {
    return this.#getPoolConfigManagerState.query(this.chain, opts)
  }

  /**
   * Reads the PCM roles each of `accounts` holds.
   * @remarks One `hasRole` per (account, role), in parallel.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC)
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PCM, or `poolAddress` is not
   * a multi-token pool
   * @throws {@link CCTContractVersionUnsupportedError} if the pool's or the PCM's version is
   * unknown
   * @example
   * ```typescript
   * const result = await cct.getMultiTokenPoolRoles({ poolAddress: '0xMultiTokenPool...', accounts: ['0xOps...'] })
   * ```
   * @see {@link SolanaTokenManager.getPoolGroup} (Solana)
   */
  getMultiTokenPoolRoles(
    opts: GetMultiTokenPoolRolesParams,
  ): Promise<GetMultiTokenPoolRolesResult> {
    return this.#getMultiTokenPoolRoles.query(this.chain, opts)
  }

  /**
   * Lists every PCM role holder from `RoleGranted`/`RoleRevoked` logs, each confirmed with
   * `hasRole`.
   * @remarks The PCM is not enumerable. Ranges follow the chain's log paging, which shrinks on a
   * range
   * error; `complete` is `false` when the scan starts after the PCM deployment. Without `fromBlock`
   * the
   * deployment block is found from historical code, which needs an archive RPC.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), or `fromBlock` is
   * omitted and the RPC cannot find the deployment block
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PCM, or `poolAddress` is not
   * a multi-token pool
   * @throws {@link CCTContractVersionUnsupportedError} if the pool's or the PCM's version is
   * unknown
   * @example
   * ```typescript
   * // pass the PCM's deployment block (or 0) on an RPC without archive state
   * const { holders, complete } = await cct.getMultiTokenPoolRoleHolders({
   *   poolAddress: '0xMultiTokenPool...',
   *   fromBlock: 7_000_000,
   * })
   * if (!complete) console.warn('the scan may miss grants made before block 7,000,000')
   * console.log('can change fees:', holders.FEE_ROLE, holders.CONFIG_ROLE)
   * ```
   * @see {@link SolanaTokenManager.getPoolGroupRoleHolders} (Solana; one role per call)
   */
  getMultiTokenPoolRoleHolders(
    opts: GetMultiTokenPoolRoleHoldersParams,
  ): Promise<GetMultiTokenPoolRoleHoldersResult> {
    return this.#getMultiTokenPoolRoleHolders.query(this.chain, opts)
  }

  /**
   * Reads a policy store: type, owner, pending owner and authorized callers.
   * @remarks Read-only: needs no wallet and builds no transaction.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC)
   * @throws {@link CCTContractTypeInvalidError} if the address is not a policy store
   * @throws {@link CCTContractVersionUnsupportedError} if its version is unknown
   * @throws {@link CCTDataDecodeError} if its storage is not the `Ownable2Step` layout
   * @example
   * ```typescript
   * const result = await cct.getPolicyStoreState({ policyStore: '0xStore...' })
   * ```
   */
  getPolicyStoreState(opts: GetPolicyStoreStateParams): Promise<GetPolicyStoreStateResult> {
    return this.#getPolicyStoreState.query(this.chain, opts)
  }

  /**
   * Lists the global and chain pauses, from `ChainPauseSet` logs of the connection store, each
   * confirmed with a lane read.
   * @remarks A chain pause set on a chain with no record anywhere is visible only this way. Without
   * `fromBlock` the store deployment block is found from historical code (archive RPC).
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), or `fromBlock` is
   * omitted and the RPC cannot find the connection store's deployment block (pass `fromBlock`)
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PCM, or `poolAddress` is not
   * a multi-token pool
   * @throws {@link CCTContractVersionUnsupportedError} if a version is unknown
   * @example
   * ```typescript
   * const { global, chains, complete } = await cct.getMultiTokenPoolChainPauses({
   *   poolAddress: '0xMultiTokenPool...',
   *   fromBlock: 12_188_166, // the stack's deployment block, for a non-archive RPC
   * })
   * const paused = chains.filter((c) => c.outbound || c.inbound)
   * if (!complete) console.warn('scan did not reach the deployment block: older pauses may be missing')
   * ```
   * @see {@link SolanaTokenManager.getPoolGroupChain} (Solana)
   */
  getMultiTokenPoolChainPauses(
    opts: GetMultiTokenPoolChainPausesParams,
  ): Promise<GetMultiTokenPoolChainPausesResult> {
    return this.#getMultiTokenPoolChainPauses.query(this.chain, opts)
  }

  /**
   * Reads token configs in one `getTokenConfigBatch` call; an unregistered token reads
   * `isRegistered: false`.
   * @remarks Read-only: needs no wallet and builds no transaction.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC)
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PCM, or `poolAddress` is not
   * a multi-token pool
   * @throws {@link CCTContractVersionUnsupportedError} if a version is unknown
   * @throws {@link CCTDataDecodeError} if the contract returns data this SDK cannot decode (a
   * result count that does not match the lanes, an enum value or remote address out of range)
   * @example
   * ```typescript
   * const result = await cct.getMultiTokenPoolTokenConfigs({ poolAddress: '0xMultiTokenPool...', tokenAddresses: ['0xToken...'] })
   * ```
   * @see {@link SolanaTokenManager.getPoolGroupMembers} (Solana)
   */
  getMultiTokenPoolTokenConfigs(
    opts: GetMultiTokenPoolTokenConfigsParams,
  ): Promise<MultiTokenPoolTokenConfig[]> {
    return this.#getMultiTokenPoolTokenConfigs.query(this.chain, opts)
  }

  /**
   * Reads every registered token, every page at one pinned block.
   * @remarks Deregistration swap-removes, which reorders pages between blocks.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC)
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PCM, or `poolAddress` is not
   * a multi-token pool
   * @throws {@link CCTContractVersionUnsupportedError} if a version is unknown
   * @example
   * ```typescript
   * const result = await cct.getMultiTokenPoolConfiguredTokens({ poolAddress: '0xMultiTokenPool...' })
   * ```
   * @see {@link SolanaTokenManager.getPoolGroupMembers} (Solana)
   */
  getMultiTokenPoolConfiguredTokens(
    opts: GetMultiTokenPoolConfiguredTokensParams,
  ): Promise<GetMultiTokenPoolConfiguredTokensResult> {
    return this.#getMultiTokenPoolConfiguredTokens.query(this.chain, opts)
  }

  /**
   * Reads token profiles from the connection store, with pause flags and deregistered profiles.
   * @remarks Read-only: needs no wallet and builds no transaction.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC)
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PCM, or `poolAddress` is not
   * a multi-token pool
   * @throws {@link CCTContractVersionUnsupportedError} if a version is unknown
   * @throws {@link CCTDataDecodeError} if the contract returns data this SDK cannot decode (a
   * result count that does not match the lanes, an enum value or remote address out of range)
   * @example
   * ```typescript
   * const result = await cct.getMultiTokenPoolTokenProfiles({ poolAddress: '0xMultiTokenPool...', tokenAddresses: ['0xToken...'] })
   * ```
   * @see {@link SolanaTokenManager.getPoolGroupTokenMembership} (Solana)
   */
  getMultiTokenPoolTokenProfiles(
    opts: GetMultiTokenPoolTokenProfilesParams,
  ): Promise<GetMultiTokenPoolTokenProfilesResult> {
    return this.#getMultiTokenPoolTokenProfiles.query(this.chain, opts)
  }

  /**
   * Reads `getLaneConnectionBatch`: connection, pauses, pool data format, remote token and trusted
   * remote pools per lane.
   * @remarks Chunked by 100 lanes. Remote addresses come back in the remote chain's canonical
   * format, or `0x` hex for a family this bundle cannot decode.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC)
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PCM, or `poolAddress` is not
   * a multi-token pool
   * @throws {@link CCTContractVersionUnsupportedError} if a version is unknown
   * @throws {@link CCTDataDecodeError} if the contract returns data this SDK cannot decode (a
   * result count that does not match the lanes, an enum value or remote address out of range)
   * @example
   * ```typescript
   * const result = await cct.getMultiTokenPoolLaneConnections({ poolAddress: '0xMultiTokenPool...', lanes: [{ tokenAddress: '0xToken...', remoteChainSelector: 16015286601757825753n }] })
   * ```
   * @see {@link SolanaTokenManager.getPoolGroupLanes} (Solana)
   */
  getMultiTokenPoolLaneConnections(
    opts: GetMultiTokenPoolLaneBatchParams,
  ): Promise<GetMultiTokenPoolLaneConnectionsResult> {
    return this.#getMultiTokenPoolLaneConnections.query(this.chain, opts)
  }

  /**
   * Incident containment's scans for a compromised remote pool P on chain X (spec "Remote pool
   * compromise", step 5): every remote pool policy record, inline remote pool record, issuer legacy
   * pool and resolved lane that still trusts P. P must appear nowhere before X's inbound is unpaused:
   * `clear` is `true` only when all four scans ran in full and found nothing; `incomplete` says
   * what was not scanned (no `administrator`, or another multi-token pool's PCM).
   * @remarks The PoolConfigManager and registry reads are at one block (`blockNumber`); a reverted
   * read fails the scan. `administrator` adds the issuer's legacy (non-MTTP) pools (one read per
   * token in this chain's registry: thousands on a busy chain, so expect minutes); `getChain` adds
   * this pool's tokens whose registry pool on X is P (they must not send there). P itself is never
   * read: X's registry is `remoteTokenAdminRegistry`, or found from another pool the lanes trust.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC)
   * @throws {@link CCTContractTypeInvalidError} if `poolAddress` is not a multi-token pool
   * @example
   * ```typescript
   * const scan = await cct.findMultiTokenPoolRemotePoolTrust({ poolAddress: '0xMultiTokenPool...', remoteChainSelector: 14767482510784806043n, remotePool: '0xCompromisedPool...', administrator: '0xIssuer...' })
   * if (!scan.clear) console.log(scan.policyRecords, scan.inlineRecords, scan.resolvedLanes, scan.legacyPools)
   * ```
   */
  findMultiTokenPoolRemotePoolTrust(
    opts: FindMultiTokenPoolRemotePoolTrustParams,
  ): Promise<FindMultiTokenPoolRemotePoolTrustResult> {
    return this.#findMultiTokenPoolRemotePoolTrust.query(this.chain, opts)
  }

  /**
   * Reads `getLaneRecordLevelBatch`: where each record type resolves from; works before a lane
   * exists.
   * @remarks Chunked by 100 lanes.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC)
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PCM, or `poolAddress` is not
   * a multi-token pool
   * @throws {@link CCTContractVersionUnsupportedError} if a version is unknown
   * @throws {@link CCTDataDecodeError} if the contract returns data this SDK cannot decode (a
   * result count that does not match the lanes, an enum value or remote address out of range)
   * @example
   * ```typescript
   * const result = await cct.getMultiTokenPoolLaneRecordLevels({ poolAddress: '0xMultiTokenPool...', lanes: [{ tokenAddress: '0xToken...', remoteChainSelector: 16015286601757825753n }] })
   * ```
   * @see {@link SolanaTokenManager.getPoolGroupLaneRecordLevels} (Solana)
   */
  getMultiTokenPoolLaneRecordLevels(
    opts: GetMultiTokenPoolLaneBatchParams,
  ): Promise<GetMultiTokenPoolLaneRecordLevelsResult> {
    return this.#getMultiTokenPoolLaneRecordLevels.query(this.chain, opts)
  }

  /**
   * Reads `getFeeBatch` for one finality, marking lanes whose finality is not allowed instead of
   * failing the batch.
   * @remarks Chunked by 100 lanes; a batch that reverts on finality is re-read per lane.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC)
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PCM, or `poolAddress` is not
   * a multi-token pool
   * @throws {@link CCTContractVersionUnsupportedError} if a version is unknown
   * @throws {@link CCTDataDecodeError} if the contract returns data this SDK cannot decode (a
   * result count that does not match the lanes, an enum value or remote address out of range)
   * @example
   * ```typescript
   * const fees = await cct.getMultiTokenPoolLaneFees({
   *   poolAddress: '0xMultiTokenPool...',
   *   lanes: [{ tokenAddress: '0xToken...', remoteChainSelector: 16015286601757825753n }],
   *   finality: 5, // faster-than-finality: 5 blocks
   * })
   * for (const fee of fees) {
   *   if (fee.finalityNotAllowed) continue // the token does not allow 5-block finality
   *   console.log(fee.tokenAddress, fee.feeUSDCents, fee.tokenFeeBps)
   * }
   * ```
   * @see {@link SolanaTokenManager.getPoolGroupLane} (Solana)
   */
  getMultiTokenPoolLaneFees(
    opts: GetMultiTokenPoolLaneFeesParams,
  ): Promise<GetMultiTokenPoolLaneFeesResult> {
    return this.#getMultiTokenPoolLaneFees.query(this.chain, opts)
  }

  /**
   * Reads `getTokenTransferFeeConfigBatch`, both tiers per lane.
   * @remarks Chunked by 100 lanes; a lane with no fee record reads `isEnabled: false`.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC)
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PCM, or `poolAddress` is not
   * a multi-token pool
   * @throws {@link CCTContractVersionUnsupportedError} if a version is unknown
   * @throws {@link CCTDataDecodeError} if the contract returns data this SDK cannot decode (a
   * result count that does not match the lanes, an enum value or remote address out of range)
   * @example
   * ```typescript
   * const result = await cct.getMultiTokenPoolLaneTokenTransferFeeConfigs({ poolAddress: '0xMultiTokenPool...', lanes: [{ tokenAddress: '0xToken...', remoteChainSelector: 16015286601757825753n }] })
   * ```
   * @see {@link SolanaTokenManager.getPoolGroupLanes} (Solana)
   */
  getMultiTokenPoolLaneTokenTransferFeeConfigs(
    opts: GetMultiTokenPoolLaneBatchParams,
  ): Promise<GetMultiTokenPoolLaneTokenTransferFeeConfigsResult> {
    return this.#getMultiTokenPoolLaneTokenTransferFeeConfigs.query(this.chain, opts)
  }

  /**
   * Reads `getCurrentRateLimiterStateBatch`: four raw buckets per lane.
   * @remarks A pending policy change reads as a full bucket. Chunked by 100 lanes.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC)
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PCM, or `poolAddress` is not
   * a multi-token pool
   * @throws {@link CCTContractVersionUnsupportedError} if a version is unknown
   * @throws {@link CCTDataDecodeError} if the contract returns data this SDK cannot decode (a
   * result count that does not match the lanes, an enum value or remote address out of range)
   * @example
   * ```typescript
   * const result = await cct.getMultiTokenPoolLaneRateLimiterStates({ poolAddress: '0xMultiTokenPool...', lanes: [{ tokenAddress: '0xToken...', remoteChainSelector: 16015286601757825753n }] })
   * ```
   * @see {@link SolanaTokenManager.getPoolGroupLanes} (Solana)
   */
  getMultiTokenPoolLaneRateLimiterStates(
    opts: GetMultiTokenPoolLaneBatchParams,
  ): Promise<GetMultiTokenPoolLaneRateLimiterStatesResult> {
    return this.#getMultiTokenPoolLaneRateLimiterStates.query(this.chain, opts)
  }

  /**
   * Reads `getLaneVerificationBatch`: hook and CCV lists per lane.
   * @remarks The pool ignores amount and finality for CCVs. Chunked by 100 lanes.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC)
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PCM, or `poolAddress` is not
   * a multi-token pool
   * @throws {@link CCTContractVersionUnsupportedError} if a version is unknown
   * @throws {@link CCTDataDecodeError} if the contract returns data this SDK cannot decode (a
   * result count that does not match the lanes, an enum value or remote address out of range)
   * @example
   * ```typescript
   * const result = await cct.getMultiTokenPoolLaneVerifications({ poolAddress: '0xMultiTokenPool...', lanes: [{ tokenAddress: '0xToken...', remoteChainSelector: 16015286601757825753n }] })
   * ```
   * @see {@link SolanaTokenManager.getPoolGroupRequiredCCVs} (Solana)
   */
  getMultiTokenPoolLaneVerifications(
    opts: GetMultiTokenPoolLaneBatchParams,
  ): Promise<GetMultiTokenPoolLaneVerificationsResult> {
    return this.#getMultiTokenPoolLaneVerifications.query(this.chain, opts)
  }

  /**
   * Reads the family-neutral view of one lane (same params and result on both managers), every view
   * at one block.
   * @remarks Read-only: needs no wallet and builds no transaction. `sources` says where each record
   * type resolves from (the token's own record, a policy's chain record or its default); `stopped`
   * marks a direction held by an enabled 0/0 bucket; the statuses are core `LaneStatus`.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), or the registry
   * names
   * no pool for the token
   * @throws {@link CCTContractTypeInvalidError} if the pool is not a multi-token pool
   * @throws {@link CCTContractVersionUnsupportedError} if a version is unknown
   * @example
   * ```typescript
   * const lane = await cct.getMultiTokenPoolLane({
   *   poolAddress: '0xMultiTokenPool...',
   *   tokenAddress: '0xToken...',
   *   remoteChainSelector: 16015286601757825753n,
   * })
   * // a stop (an enabled 0/0 bucket) is not a pause: check both
   * if (lane.outboundStatus.status !== 'ok' || lane.stopped.outbound)
   *   console.log('outbound held:', lane.outboundStatus, lane.stopped)
   * ```
   * @see {@link SolanaTokenManager.getMultiTokenPoolLane} (Solana)
   */
  getMultiTokenPoolLane(opts: EVMMultiTokenPoolLaneParams): Promise<MultiTokenPoolLane> {
    return this.#getMultiTokenPoolLane.query(this.chain, opts)
  }

  /**
   * Runs the lane check on one lane, locally and on the remote side: the post-state rules on the
   * lane
   * as it is, the token's registration, pauses and stops, the pool's mint and burn roles, the
   * remote
   * registry's pool and data format, the reverse mapping, and the inbound limit against the remote
   * outbound one.
   * @remarks Reports, never refuses: `ok` is `false` when any finding is an error. Fails closed: a
   * remote fact that cannot be read (no `getChain`, a family the SDK cannot read yet) is an error
   * finding, and `remote` says why. A provider can change its remote token with no PCM write; only
   * this check catches that. Directions not in `expectOpen` report pauses and stops as warnings.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), or the registry
   * names
   * no pool for the token
   * @throws {@link CCTContractTypeInvalidError} if the pool is not a multi-token pool
   * @throws {@link CCTContractVersionUnsupportedError} if a version is unknown
   * @example
   * ```typescript
   * const { ok, findings, remote } = await cct.checkMultiTokenPoolLane({
   *   poolAddress: '0xMultiTokenPool...',
   *   tokenAddress: '0xToken...',
   *   remoteChainSelector: 16015286601757825753n,
   *   getChain,
   * })
   * for (const f of findings) console.log(f.severity, f.check, f.reason)
   * ```
   * @see {@link SolanaTokenManager.checkMultiTokenPoolLane} (Solana)
   */
  checkMultiTokenPoolLane(
    opts: EVMCheckMultiTokenPoolLaneParams,
  ): Promise<MultiTokenPoolLaneCheckResult> {
    return this.#checkMultiTokenPoolLane.query(this.chain, opts)
  }

  /**
   * Quotes a transfer from the pool's own `getFee`, adding the basis-point token fee the Router's
   * quote leaves out: `feeDeducted` and the `netAmount` the receiver gets.
   * @remarks A lane without a fee record makes the quote throw: a send would revert. The fee can
   * change between quote and send. Any finality but `'finalized'` is quoted at the fast tier, as
   * the pool charges it.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), the lane has no
   * fee
   * record, or the token does not allow the requested finality
   * @throws {@link CCTContractTypeInvalidError} if the pool is not a multi-token pool
   * @throws {@link CCTContractVersionUnsupportedError} if a version is unknown
   * @example
   * ```typescript
   * const { feeDeducted, netAmount } = await cct.getMultiTokenPoolTransferQuote({
   *   poolAddress: '0xMultiTokenPool...',
   *   tokenAddress: '0xToken...',
   *   remoteChainSelector: 16015286601757825753n,
   *   amount: 1_000n * 10n ** 18n,
   * })
   * ```
   * @see {@link SolanaTokenManager.getMultiTokenPoolTransferQuote} (Solana)
   */
  getMultiTokenPoolTransferQuote(
    opts: EVMGetMultiTokenPoolTransferQuoteParams,
  ): Promise<MultiTokenPoolTransferQuote> {
    return this.#getMultiTokenPoolTransferQuote.query(this.chain, opts)
  }

  /**
   * Builds an unsigned `applyInlineConnectionConfigUpdates` transaction, which sets and removes
   * inline connection records (the remote token of one lane).
   *
   * @remarks
   * Removals run first. A set opens its lane once the lane's other records resolve, so write
   * it last; it runs every lane guard, and `confirmOpening` when given.
   *
   * A removal falls the lane back to its connection policy, which must resolve the same remote
   * token (in-flight messages name it).
   *
   * `sender` is optional (multisig and offline signing): with it the gate is pre-flighted and the
   * write simulated from it; without it each store call is simulated from the PoolConfigManager
   * (`simulatedFrom: 'pcm'`), which checks everything but the role gate.
   *
   * Gate: `CONFIG_ROLE`, `TOKEN_MANAGER_ROLE` or `CONNECTION_ROLE` (`_checkTokenRoles`).
   *
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), the store would
   * refuse
   * it, `sender` holds none of the gate's roles, a guard refuses the state after the write, or the
   * write reverts when simulated; `context.param` names the field, or for a lane-guard refusal is
   * `guards` (with `context.findings`) or `getChain` / `remoteSide` (with `context.factFailures`),
   * and, for a refusal from the state, the gate or the guards, `context.recordType` is set
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PoolConfigManager (or a
   * multi-token pool with one)
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports an unknown version
   * @throws {@link CCTDataDecodeError} if `eth_simulateV1` disagrees with the projection (an SDK
   * bug)
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` was given and the state it records
   * has moved
   * @example
   * ```typescript
   * const unsigned = await cct.generateUnsignedApplyMultiTokenPoolInlineConnectionConfigUpdates({
   *   poolAddress: '0xMultiTokenPool...',
   *   set: [{ tokenAddress: '0xToken...', remoteChainSelector: 16015286601757825753n, remoteToken: '0xRemoteToken...' }],
   *   sender: '0xSafe...',
   *   getChain,
   * })
   * // for the proposal reviewer: what it changes, and the state it was judged on
   * console.log(unsigned.affectedLanes, unsigned.goingLive, unsigned.warnings)
   * ```
   * @see {@link SolanaTokenManager.generateUnsignedSetPoolGroupMemberLaneInline} (Solana)
   */
  generateUnsignedApplyMultiTokenPoolInlineConnectionConfigUpdates(
    opts: ApplyMultiTokenPoolInlineConnectionConfigUpdatesParams,
  ): Promise<MultiTokenPoolUnsignedTx> {
    return this.#applyMultiTokenPoolInlineConnectionConfigUpdates.generate(this.chain, opts)
  }

  /**
   * Signs and submits `applyInlineConnectionConfigUpdates` with `opts.wallet`, which sets and
   * removes inline connection records (the remote token of one lane). `sender` defaults to the
   * wallet
   * and, when supplied, must equal it, so the gate always runs; the state is re-read right before
   * sending. Use {@link generateUnsignedApplyMultiTokenPoolInlineConnectionConfigUpdates} for
   * multisig or offline signing.
   *
   * @remarks
   * Removals run first. A set opens its lane once the lane's other records resolve, so write
   * it last; it runs every lane guard, and `confirmOpening` when given.
   *
   * A removal falls the lane back to its connection policy, which must resolve the same remote
   * token (in-flight messages name it).
   *
   * Gate: `CONFIG_ROLE`, `TOKEN_MANAGER_ROLE` or `CONNECTION_ROLE` (`_checkTokenRoles`).
   *
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), the store would
   * refuse
   * it, `sender` holds none of the gate's roles, a guard refuses the state after the write, or the
   * write reverts when simulated; `context.param` names the field, or for a lane-guard refusal is
   * `guards` (with `context.findings`) or `getChain` / `remoteSide` (with `context.factFailures`),
   * and, for a refusal from the state, the gate or the guards, `context.recordType` is set
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PoolConfigManager (or a
   * multi-token pool with one)
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports an unknown version
   * @throws {@link CCTDataDecodeError} if `eth_simulateV1` disagrees with the projection (an SDK
   * bug)
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved, or the state changed between
   * the build and the send
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to a different chain
   * @throws {@link CCTTxFailedError} if the transaction fails before broadcast or mines without
   * effect
   * @throws {@link CCTTxNotConfirmedError} if it is broadcast but not confirmed in time (do not
   * resubmit
   * before checking the hash)
   * @throws {@link CCIPExecTxRevertedError} if it reverts on chain
   * @example
   * ```typescript
   * const { hash, affectedLanes } = await cct.applyMultiTokenPoolInlineConnectionConfigUpdates({
   *   poolAddress: '0xMultiTokenPool...',
   *   set: [{ tokenAddress: '0xToken...', remoteChainSelector: 16015286601757825753n, remoteToken: '0xRemoteToken...' }],
   *   getChain,
   *   wallet,
   * })
   * ```
   * @see {@link SolanaTokenManager.setPoolGroupMemberLaneInline} (Solana)
   */
  applyMultiTokenPoolInlineConnectionConfigUpdates(
    opts: EVMExecuteParams<ApplyMultiTokenPoolInlineConnectionConfigUpdatesParams>,
  ): Promise<MultiTokenPoolTransactionResult> {
    return this.#applyMultiTokenPoolInlineConnectionConfigUpdates.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned `applyConnectionPolicyConfigUpdates` transaction, which sets and removes
   * connection policy records, and removes whole connection policies.
   *
   * @remarks
   * Records are removed, then policies, then records set, as on chain. A record changes every
   * lane of every token of the policy on its chain, so every such lane is judged again.
   *
   * `onlySubsetTokens: false` opens the chain to every current and future token of the policy:
   * it needs `openToAllPolicyTokens: true`. A removed policy must have no token and no record
   * left.
   *
   * `sender` is optional (multisig and offline signing): with it the gate is pre-flighted and the
   * write simulated from it; without it each store call is simulated from the PoolConfigManager
   * (`simulatedFrom: 'pcm'`), which checks everything but the role gate.
   *
   * Gate: `CONFIG_ROLE`, `POLICY_ROLE` or `CONNECTION_ROLE` (`_checkPolicyRoles`).
   *
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), the store would
   * refuse
   * it, `sender` holds none of the gate's roles, a guard refuses the state after the write, or the
   * write reverts when simulated; `context.param` names the field, or for a lane-guard refusal is
   * `guards` (with `context.findings`) or `getChain` / `remoteSide` (with `context.factFailures`),
   * and, for a refusal from the state, the gate or the guards, `context.recordType` is set
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PoolConfigManager (or a
   * multi-token pool with one)
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports an unknown version
   * @throws {@link CCTDataDecodeError} if `eth_simulateV1` disagrees with the projection (an SDK
   * bug)
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` was given and the state it records
   * has moved
   * @example
   * ```typescript
   * const unsigned = await cct.generateUnsignedApplyMultiTokenPoolConnectionPolicyConfigUpdates({
   *   poolAddress: '0xMultiTokenPool...',
   *   recordsToSet: [{ policyName: 'hub', remoteChainSelector: 16015286601757825753n, onlySubsetTokens: true }],
   *   sender: '0xSafe...',
   *   getChain,
   * })
   * // for the proposal reviewer: what it changes, and the state it was judged on
   * console.log(unsigned.affectedLanes, unsigned.goingLive, unsigned.warnings)
   * ```
   * @see {@link SolanaTokenManager.generateUnsignedSetPoolGroupChainPolicy} (Solana)
   * @see {@link SolanaTokenManager.generateUnsignedEditPoolGroupPolicyChainRecord} (Solana)
   */
  generateUnsignedApplyMultiTokenPoolConnectionPolicyConfigUpdates(
    opts: ApplyMultiTokenPoolConnectionPolicyConfigUpdatesParams,
  ): Promise<MultiTokenPoolUnsignedTx> {
    return this.#applyMultiTokenPoolConnectionPolicyConfigUpdates.generate(this.chain, opts)
  }

  /**
   * Signs and submits `applyConnectionPolicyConfigUpdates` with `opts.wallet`, which sets and
   * removes connection policy records, and removes whole connection policies. `sender` defaults to
   * the wallet
   * and, when supplied, must equal it, so the gate always runs; the state is re-read right before
   * sending. Use {@link generateUnsignedApplyMultiTokenPoolConnectionPolicyConfigUpdates} for
   * multisig or offline signing.
   *
   * @remarks
   * Records are removed, then policies, then records set, as on chain. A record changes every
   * lane of every token of the policy on its chain, so every such lane is judged again.
   *
   * `onlySubsetTokens: false` opens the chain to every current and future token of the policy:
   * it needs `openToAllPolicyTokens: true`. A removed policy must have no token and no record
   * left.
   *
   * Gate: `CONFIG_ROLE`, `POLICY_ROLE` or `CONNECTION_ROLE` (`_checkPolicyRoles`).
   *
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), the store would
   * refuse
   * it, `sender` holds none of the gate's roles, a guard refuses the state after the write, or the
   * write reverts when simulated; `context.param` names the field, or for a lane-guard refusal is
   * `guards` (with `context.findings`) or `getChain` / `remoteSide` (with `context.factFailures`),
   * and, for a refusal from the state, the gate or the guards, `context.recordType` is set
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PoolConfigManager (or a
   * multi-token pool with one)
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports an unknown version
   * @throws {@link CCTDataDecodeError} if `eth_simulateV1` disagrees with the projection (an SDK
   * bug)
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved, or the state changed between
   * the build and the send
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to a different chain
   * @throws {@link CCTTxFailedError} if the transaction fails before broadcast or mines without
   * effect
   * @throws {@link CCTTxNotConfirmedError} if it is broadcast but not confirmed in time (do not
   * resubmit
   * before checking the hash)
   * @throws {@link CCIPExecTxRevertedError} if it reverts on chain
   * @example
   * ```typescript
   * const { hash, affectedLanes } = await cct.applyMultiTokenPoolConnectionPolicyConfigUpdates({
   *   poolAddress: '0xMultiTokenPool...',
   *   recordsToSet: [{ policyName: 'hub', remoteChainSelector: 16015286601757825753n, onlySubsetTokens: true }],
   *   getChain,
   *   wallet,
   * })
   * ```
   * @see {@link SolanaTokenManager.setPoolGroupChainPolicy} (Solana)
   * @see {@link SolanaTokenManager.editPoolGroupPolicyChainRecord} (Solana)
   */
  applyMultiTokenPoolConnectionPolicyConfigUpdates(
    opts: EVMExecuteParams<ApplyMultiTokenPoolConnectionPolicyConfigUpdatesParams>,
  ): Promise<MultiTokenPoolTransactionResult> {
    return this.#applyMultiTokenPoolConnectionPolicyConfigUpdates.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned `applySubsetTokenUpdates` transaction, which adds tokens to, and removes
   * them from, the subset lists of connection policy records with `onlySubsetTokens`.
   *
   * @remarks
   * Removals run first. An add opens the token's lane on that chain: the record must exist and
   * the token be assigned to the policy; it runs every lane guard, and `confirmOpening` when
   * given.
   *
   * `sender` is optional (multisig and offline signing): with it the gate is pre-flighted and the
   * write simulated from it; without it each store call is simulated from the PoolConfigManager
   * (`simulatedFrom: 'pcm'`), which checks everything but the role gate.
   *
   * Gate: `CONFIG_ROLE`, `POLICY_ROLE` or `CONNECTION_ROLE` (`_checkPolicyRoles`).
   *
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), the store would
   * refuse
   * it, `sender` holds none of the gate's roles, a guard refuses the state after the write, or the
   * write reverts when simulated; `context.param` names the field, or for a lane-guard refusal is
   * `guards` (with `context.findings`) or `getChain` / `remoteSide` (with `context.factFailures`),
   * and, for a refusal from the state, the gate or the guards, `context.recordType` is set
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PoolConfigManager (or a
   * multi-token pool with one)
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports an unknown version
   * @throws {@link CCTDataDecodeError} if `eth_simulateV1` disagrees with the projection (an SDK
   * bug)
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` was given and the state it records
   * has moved
   * @example
   * ```typescript
   * const unsigned = await cct.generateUnsignedApplyMultiTokenPoolSubsetTokenUpdates({
   *   poolAddress: '0xMultiTokenPool...',
   *   add: [{ policyName: 'hub', remoteChainSelector: 16015286601757825753n, tokenAddress: '0xToken...' }],
   *   sender: '0xSafe...',
   *   getChain,
   * })
   * // for the proposal reviewer: what it changes, and the state it was judged on
   * console.log(unsigned.affectedLanes, unsigned.goingLive, unsigned.warnings)
   * ```
   * @see {@link SolanaTokenManager.generateUnsignedSetPoolGroupChainLanes} (Solana)
   * @see {@link SolanaTokenManager.generateUnsignedSetPoolGroupPolicyChainLanes} (Solana; shape differs)
   */
  generateUnsignedApplyMultiTokenPoolSubsetTokenUpdates(
    opts: ApplyMultiTokenPoolSubsetTokenUpdatesParams,
  ): Promise<MultiTokenPoolUnsignedTx> {
    return this.#applyMultiTokenPoolSubsetTokenUpdates.generate(this.chain, opts)
  }

  /**
   * Signs and submits `applySubsetTokenUpdates` with `opts.wallet`, which adds tokens to, and
   * removes them from, the subset lists of connection policy records with `onlySubsetTokens`.
   * `sender` defaults to the wallet
   * and, when supplied, must equal it, so the gate always runs; the state is re-read right before
   * sending. Use {@link generateUnsignedApplyMultiTokenPoolSubsetTokenUpdates} for multisig or
   * offline signing.
   *
   * @remarks
   * Removals run first. An add opens the token's lane on that chain: the record must exist and
   * the token be assigned to the policy; it runs every lane guard, and `confirmOpening` when
   * given.
   *
   * Gate: `CONFIG_ROLE`, `POLICY_ROLE` or `CONNECTION_ROLE` (`_checkPolicyRoles`).
   *
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), the store would
   * refuse
   * it, `sender` holds none of the gate's roles, a guard refuses the state after the write, or the
   * write reverts when simulated; `context.param` names the field, or for a lane-guard refusal is
   * `guards` (with `context.findings`) or `getChain` / `remoteSide` (with `context.factFailures`),
   * and, for a refusal from the state, the gate or the guards, `context.recordType` is set
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PoolConfigManager (or a
   * multi-token pool with one)
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports an unknown version
   * @throws {@link CCTDataDecodeError} if `eth_simulateV1` disagrees with the projection (an SDK
   * bug)
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved, or the state changed between
   * the build and the send
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to a different chain
   * @throws {@link CCTTxFailedError} if the transaction fails before broadcast or mines without
   * effect
   * @throws {@link CCTTxNotConfirmedError} if it is broadcast but not confirmed in time (do not
   * resubmit
   * before checking the hash)
   * @throws {@link CCIPExecTxRevertedError} if it reverts on chain
   * @example
   * ```typescript
   * const { hash, affectedLanes } = await cct.applyMultiTokenPoolSubsetTokenUpdates({
   *   poolAddress: '0xMultiTokenPool...',
   *   add: [{ policyName: 'hub', remoteChainSelector: 16015286601757825753n, tokenAddress: '0xToken...' }],
   *   getChain,
   *   wallet,
   * })
   * ```
   * @see {@link SolanaTokenManager.setPoolGroupChainLanes} (Solana)
   * @see {@link SolanaTokenManager.setPoolGroupPolicyChainLanes} (Solana; shape differs)
   */
  applyMultiTokenPoolSubsetTokenUpdates(
    opts: EVMExecuteParams<ApplyMultiTokenPoolSubsetTokenUpdatesParams>,
  ): Promise<MultiTokenPoolTransactionResult> {
    return this.#applyMultiTokenPoolSubsetTokenUpdates.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned `applyRemoteTokenAddressProviderUpdates` transaction, which sets or clears
   * the remote token address provider of connection policies.
   *
   * @remarks
   * A provider answers the remote token of every policy lane at once, so every lane of the
   * policy is judged again.
   *
   * The provider must have code; a same-address provider is refused for a policy with non-EVM
   * chains, where the local token's address is not a remote token.
   *
   * `sender` is optional (multisig and offline signing): with it the gate is pre-flighted and the
   * write simulated from it; without it each store call is simulated from the PoolConfigManager
   * (`simulatedFrom: 'pcm'`), which checks everything but the role gate.
   *
   * Gate: `CONFIG_ROLE`, `POLICY_ROLE` or `CONNECTION_ROLE` (`_checkPolicyRoles`).
   *
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), the store would
   * refuse
   * it, `sender` holds none of the gate's roles, a guard refuses the state after the write, or the
   * write reverts when simulated; `context.param` names the field, or for a lane-guard refusal is
   * `guards` (with `context.findings`) or `getChain` / `remoteSide` (with `context.factFailures`),
   * and, for a refusal from the state, the gate or the guards, `context.recordType` is set
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PoolConfigManager (or a
   * multi-token pool with one)
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports an unknown version
   * @throws {@link CCTDataDecodeError} if `eth_simulateV1` disagrees with the projection (an SDK
   * bug)
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` was given and the state it records
   * has moved
   * @example
   * ```typescript
   * const unsigned = await cct.generateUnsignedApplyMultiTokenPoolRemoteTokenAddressProviderUpdates({
   *   poolAddress: '0xMultiTokenPool...',
   *   updates: [{ policyName: 'hub', remoteTokenAddressProvider: '0xSameAddressProvider...' }],
   *   sender: '0xSafe...',
   *   getChain,
   * })
   * // for the proposal reviewer: what it changes, and the state it was judged on
   * console.log(unsigned.affectedLanes, unsigned.goingLive, unsigned.warnings)
   * ```
   * @see {@link SolanaTokenManager.generateUnsignedSetPoolGroupMemberRemoteTokens} (Solana; shape differs)
   * @see {@link SolanaTokenManager.generateUnsignedSetPoolGroupProviders} (Solana; shape differs)
   */
  generateUnsignedApplyMultiTokenPoolRemoteTokenAddressProviderUpdates(
    opts: ApplyMultiTokenPoolRemoteTokenAddressProviderUpdatesParams,
  ): Promise<MultiTokenPoolUnsignedTx> {
    return this.#applyMultiTokenPoolRemoteTokenAddressProviderUpdates.generate(this.chain, opts)
  }

  /**
   * Signs and submits `applyRemoteTokenAddressProviderUpdates` with `opts.wallet`, which sets or
   * clears the remote token address provider of connection policies. `sender` defaults to the
   * wallet
   * and, when supplied, must equal it, so the gate always runs; the state is re-read right before
   * sending. Use {@link generateUnsignedApplyMultiTokenPoolRemoteTokenAddressProviderUpdates} for
   * multisig or offline signing.
   *
   * @remarks
   * A provider answers the remote token of every policy lane at once, so every lane of the
   * policy is judged again.
   *
   * The provider must have code; a same-address provider is refused for a policy with non-EVM
   * chains, where the local token's address is not a remote token.
   *
   * Gate: `CONFIG_ROLE`, `POLICY_ROLE` or `CONNECTION_ROLE` (`_checkPolicyRoles`).
   *
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), the store would
   * refuse
   * it, `sender` holds none of the gate's roles, a guard refuses the state after the write, or the
   * write reverts when simulated; `context.param` names the field, or for a lane-guard refusal is
   * `guards` (with `context.findings`) or `getChain` / `remoteSide` (with `context.factFailures`),
   * and, for a refusal from the state, the gate or the guards, `context.recordType` is set
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PoolConfigManager (or a
   * multi-token pool with one)
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports an unknown version
   * @throws {@link CCTDataDecodeError} if `eth_simulateV1` disagrees with the projection (an SDK
   * bug)
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved, or the state changed between
   * the build and the send
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to a different chain
   * @throws {@link CCTTxFailedError} if the transaction fails before broadcast or mines without
   * effect
   * @throws {@link CCTTxNotConfirmedError} if it is broadcast but not confirmed in time (do not
   * resubmit
   * before checking the hash)
   * @throws {@link CCIPExecTxRevertedError} if it reverts on chain
   * @example
   * ```typescript
   * const { hash, affectedLanes } = await cct.applyMultiTokenPoolRemoteTokenAddressProviderUpdates({
   *   poolAddress: '0xMultiTokenPool...',
   *   updates: [{ policyName: 'hub', remoteTokenAddressProvider: '0xSameAddressProvider...' }],
   *   getChain,
   *   wallet,
   * })
   * ```
   * @see {@link SolanaTokenManager.setPoolGroupMemberRemoteTokens} (Solana; shape differs)
   * @see {@link SolanaTokenManager.setPoolGroupProviders} (Solana; shape differs)
   */
  applyMultiTokenPoolRemoteTokenAddressProviderUpdates(
    opts: EVMExecuteParams<ApplyMultiTokenPoolRemoteTokenAddressProviderUpdatesParams>,
  ): Promise<MultiTokenPoolTransactionResult> {
    return this.#applyMultiTokenPoolRemoteTokenAddressProviderUpdates.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned `applyInlineRemotePoolConfigUpdates` transaction, which sets and removes
   * inline remote pool records (the pools a lane trusts, the data format it sends, and whether it
   * also trusts its policy's pools).
   *
   * @remarks
   * Removals run first. A set replaces the whole record: every pool or flag it drops from the
   * existing record must be repeated in `confirmDropped`.
   *
   * A record that sends legacy data cannot be removed: the policy it would fall back to sends
   * long data the remote pool may not read. Set `poolDataFormat: 'long'` first, once the
   * remote pool reads it.
   *
   * `sender` is optional (multisig and offline signing): with it the gate is pre-flighted and the
   * write simulated from it; without it each store call is simulated from the PoolConfigManager
   * (`simulatedFrom: 'pcm'`), which checks everything but the role gate.
   *
   * Gate: `CONFIG_ROLE`, `TOKEN_MANAGER_ROLE` or `REMOTE_POOL_ROLE` (`_checkTokenRoles`).
   *
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), the store would
   * refuse
   * it, `sender` holds none of the gate's roles, a guard refuses the state after the write, or the
   * write reverts when simulated; `context.param` names the field, or for a lane-guard refusal is
   * `guards` (with `context.findings`) or `getChain` / `remoteSide` (with `context.factFailures`),
   * and, for a refusal from the state, the gate or the guards, `context.recordType` is set
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PoolConfigManager (or a
   * multi-token pool with one)
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports an unknown version
   * @throws {@link CCTDataDecodeError} if `eth_simulateV1` disagrees with the projection (an SDK
   * bug)
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` was given and the state it records
   * has moved
   * @example
   * ```typescript
   * const unsigned = await cct.generateUnsignedApplyMultiTokenPoolInlineRemotePoolConfigUpdates({
   *   poolAddress: '0xMultiTokenPool...',
   *   set: [{
   *     tokenAddress: '0xToken...',
   *     remoteChainSelector: 16015286601757825753n,
   *     trustPolicyRemotePools: false,
   *     poolDataFormat: 'long',
   *     remotePools: [{ address: '0xRemotePool...', allowLegacyPoolData: false }],
   *   }],
   *   sender: '0xSafe...',
   *   getChain,
   * })
   * // for the proposal reviewer: what it changes, and the state it was judged on
   * console.log(unsigned.affectedLanes, unsigned.goingLive, unsigned.warnings)
   * ```
   * @see {@link SolanaTokenManager.generateUnsignedSetPoolGroupMemberLaneInline} (Solana)
   */
  generateUnsignedApplyMultiTokenPoolInlineRemotePoolConfigUpdates(
    opts: ApplyMultiTokenPoolInlineRemotePoolConfigUpdatesParams,
  ): Promise<MultiTokenPoolUnsignedTx> {
    return this.#applyMultiTokenPoolInlineRemotePoolConfigUpdates.generate(this.chain, opts)
  }

  /**
   * Signs and submits `applyInlineRemotePoolConfigUpdates` with `opts.wallet`, which sets and
   * removes inline remote pool records (the pools a lane trusts, the data format it sends, and
   * whether it also trusts its policy's pools). `sender` defaults to the wallet
   * and, when supplied, must equal it, so the gate always runs; the state is re-read right before
   * sending. Use {@link generateUnsignedApplyMultiTokenPoolInlineRemotePoolConfigUpdates} for
   * multisig or offline signing.
   *
   * @remarks
   * Removals run first. A set replaces the whole record: every pool or flag it drops from the
   * existing record must be repeated in `confirmDropped`.
   *
   * A record that sends legacy data cannot be removed: the policy it would fall back to sends
   * long data the remote pool may not read. Set `poolDataFormat: 'long'` first, once the
   * remote pool reads it.
   *
   * Gate: `CONFIG_ROLE`, `TOKEN_MANAGER_ROLE` or `REMOTE_POOL_ROLE` (`_checkTokenRoles`).
   *
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), the store would
   * refuse
   * it, `sender` holds none of the gate's roles, a guard refuses the state after the write, or the
   * write reverts when simulated; `context.param` names the field, or for a lane-guard refusal is
   * `guards` (with `context.findings`) or `getChain` / `remoteSide` (with `context.factFailures`),
   * and, for a refusal from the state, the gate or the guards, `context.recordType` is set
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PoolConfigManager (or a
   * multi-token pool with one)
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports an unknown version
   * @throws {@link CCTDataDecodeError} if `eth_simulateV1` disagrees with the projection (an SDK
   * bug)
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved, or the state changed between
   * the build and the send
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to a different chain
   * @throws {@link CCTTxFailedError} if the transaction fails before broadcast or mines without
   * effect
   * @throws {@link CCTTxNotConfirmedError} if it is broadcast but not confirmed in time (do not
   * resubmit
   * before checking the hash)
   * @throws {@link CCIPExecTxRevertedError} if it reverts on chain
   * @example
   * ```typescript
   * const { hash, affectedLanes } = await cct.applyMultiTokenPoolInlineRemotePoolConfigUpdates({
   *   poolAddress: '0xMultiTokenPool...',
   *   set: [{
   *     tokenAddress: '0xToken...',
   *     remoteChainSelector: 16015286601757825753n,
   *     trustPolicyRemotePools: false,
   *     poolDataFormat: 'long',
   *     remotePools: [{ address: '0xRemotePool...', allowLegacyPoolData: false }],
   *   }],
   *   getChain,
   *   wallet,
   * })
   * ```
   * @see {@link SolanaTokenManager.setPoolGroupMemberLaneInline} (Solana)
   */
  applyMultiTokenPoolInlineRemotePoolConfigUpdates(
    opts: EVMExecuteParams<ApplyMultiTokenPoolInlineRemotePoolConfigUpdatesParams>,
  ): Promise<MultiTokenPoolTransactionResult> {
    return this.#applyMultiTokenPoolInlineRemotePoolConfigUpdates.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned `applyRemotePoolPolicyConfigUpdates` transaction, which sets and removes
   * remote pool policy records, and removes whole remote pool policies.
   *
   * @remarks
   * Records are removed, then policies, then records set, as on chain. Policy pools never send
   * or accept legacy data, so the lanes they serve must read long data on the remote side (the
   * lane guard checks it). A record needs at least one pool.
   *
   * `sender` is optional (multisig and offline signing): with it the gate is pre-flighted and the
   * write simulated from it; without it each store call is simulated from the PoolConfigManager
   * (`simulatedFrom: 'pcm'`), which checks everything but the role gate.
   *
   * Gate: `CONFIG_ROLE`, `POLICY_ROLE` or `REMOTE_POOL_ROLE` (`_checkPolicyRoles`).
   *
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), the store would
   * refuse
   * it, `sender` holds none of the gate's roles, a guard refuses the state after the write, or the
   * write reverts when simulated; `context.param` names the field, or for a lane-guard refusal is
   * `guards` (with `context.findings`) or `getChain` / `remoteSide` (with `context.factFailures`),
   * and, for a refusal from the state, the gate or the guards, `context.recordType` is set
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PoolConfigManager (or a
   * multi-token pool with one)
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports an unknown version
   * @throws {@link CCTDataDecodeError} if `eth_simulateV1` disagrees with the projection (an SDK
   * bug)
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` was given and the state it records
   * has moved
   * @example
   * ```typescript
   * const unsigned = await cct.generateUnsignedApplyMultiTokenPoolRemotePoolPolicyConfigUpdates({
   *   poolAddress: '0xMultiTokenPool...',
   *   recordsToSet: [{ policyName: 'hub', remoteChainSelector: 16015286601757825753n, remotePoolAddresses: ['0xRemotePool...'] }],
   *   sender: '0xSafe...',
   *   getChain,
   * })
   * // for the proposal reviewer: what it changes, and the state it was judged on
   * console.log(unsigned.affectedLanes, unsigned.goingLive, unsigned.warnings)
   * ```
   * @see {@link SolanaTokenManager.generateUnsignedSetPoolGroupChainPolicy} (Solana)
   * @see {@link SolanaTokenManager.generateUnsignedEditPoolGroupPolicyChainRecord} (Solana)
   * @see {@link SolanaTokenManager.generateUnsignedSetPoolGroupPolicyRemotePoolEntry} (Solana)
   */
  generateUnsignedApplyMultiTokenPoolRemotePoolPolicyConfigUpdates(
    opts: ApplyMultiTokenPoolRemotePoolPolicyConfigUpdatesParams,
  ): Promise<MultiTokenPoolUnsignedTx> {
    return this.#applyMultiTokenPoolRemotePoolPolicyConfigUpdates.generate(this.chain, opts)
  }

  /**
   * Signs and submits `applyRemotePoolPolicyConfigUpdates` with `opts.wallet`, which sets and
   * removes remote pool policy records, and removes whole remote pool policies. `sender` defaults
   * to the wallet
   * and, when supplied, must equal it, so the gate always runs; the state is re-read right before
   * sending. Use {@link generateUnsignedApplyMultiTokenPoolRemotePoolPolicyConfigUpdates} for
   * multisig or offline signing.
   *
   * @remarks
   * Records are removed, then policies, then records set, as on chain. Policy pools never send
   * or accept legacy data, so the lanes they serve must read long data on the remote side (the
   * lane guard checks it). A record needs at least one pool.
   *
   * Gate: `CONFIG_ROLE`, `POLICY_ROLE` or `REMOTE_POOL_ROLE` (`_checkPolicyRoles`).
   *
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), the store would
   * refuse
   * it, `sender` holds none of the gate's roles, a guard refuses the state after the write, or the
   * write reverts when simulated; `context.param` names the field, or for a lane-guard refusal is
   * `guards` (with `context.findings`) or `getChain` / `remoteSide` (with `context.factFailures`),
   * and, for a refusal from the state, the gate or the guards, `context.recordType` is set
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PoolConfigManager (or a
   * multi-token pool with one)
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports an unknown version
   * @throws {@link CCTDataDecodeError} if `eth_simulateV1` disagrees with the projection (an SDK
   * bug)
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved, or the state changed between
   * the build and the send
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to a different chain
   * @throws {@link CCTTxFailedError} if the transaction fails before broadcast or mines without
   * effect
   * @throws {@link CCTTxNotConfirmedError} if it is broadcast but not confirmed in time (do not
   * resubmit
   * before checking the hash)
   * @throws {@link CCIPExecTxRevertedError} if it reverts on chain
   * @example
   * ```typescript
   * const { hash, affectedLanes } = await cct.applyMultiTokenPoolRemotePoolPolicyConfigUpdates({
   *   poolAddress: '0xMultiTokenPool...',
   *   recordsToSet: [{ policyName: 'hub', remoteChainSelector: 16015286601757825753n, remotePoolAddresses: ['0xRemotePool...'] }],
   *   getChain,
   *   wallet,
   * })
   * ```
   * @see {@link SolanaTokenManager.setPoolGroupChainPolicy} (Solana)
   * @see {@link SolanaTokenManager.editPoolGroupPolicyChainRecord} (Solana)
   * @see {@link SolanaTokenManager.setPoolGroupPolicyRemotePoolEntry} (Solana)
   */
  applyMultiTokenPoolRemotePoolPolicyConfigUpdates(
    opts: EVMExecuteParams<ApplyMultiTokenPoolRemotePoolPolicyConfigUpdatesParams>,
  ): Promise<MultiTokenPoolTransactionResult> {
    return this.#applyMultiTokenPoolRemotePoolPolicyConfigUpdates.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned `applyInlineRateLimitConfigUpdates` transaction, which sets and removes
   * inline rate limit records: a lane's four buckets.
   *
   * @remarks
   * Removals run first; a removed lane falls back to its rate limit policy. A set replaces the
   * whole record, all four buckets; for one bucket use {@link
   * generateUnsignedApplyMultiTokenPoolInlineRateLimitBucketUpdates}. A rate limit write is judged
   * only on the lanes it loosens (a stop lifted, a bucket disabled, more capacity or rate, a lane
   * left with no limit): a write that only tightens or stops a lane is never refused by a lane
   * rule, so a broken lane can always be clamped.
   *
   * `sender` is optional (multisig and offline signing): with it the gate is pre-flighted and the
   * write simulated from it; without it each store call is simulated from the PoolConfigManager
   * (`simulatedFrom: 'pcm'`), which checks everything but the role gate.
   *
   * Gate: `CONFIG_ROLE`, `TOKEN_MANAGER_ROLE` or `RATE_LIMIT_ROLE` (`_checkTokenRoles`).
   *
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), the store would
   * refuse it, `sender` holds none of the gate's roles, a guard refuses the state after the write,
   * or the write reverts when simulated; `context.param` names the field, or for a lane-guard
   * refusal is `guards` (with `context.findings`) or `getChain` / `remoteSide` (with
   * `context.factFailures`), and, for a refusal from the state, the gate or the guards,
   * `context.recordType` is set
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PoolConfigManager (or a
   * multi-token pool with one)
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports an unknown version
   * @throws {@link CCTDataDecodeError} if `eth_simulateV1` disagrees with the projection (an SDK
   * bug)
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` was given and the state it records
   * has moved
   * @example
   * ```typescript
   * const unsigned = await cct.generateUnsignedApplyMultiTokenPoolInlineRateLimitConfigUpdates({
   *   poolAddress: '0xMultiTokenPool...',
   *   set: [{ tokenAddress: '0xToken...', remoteChainSelector: 16015286601757825753n, rateLimits: { outbound: { enabled: true, capacity: 1000n * 10n ** 18n, rate: 10n ** 18n }, inbound: { enabled: true, capacity: 1000n * 10n ** 18n, rate: 10n ** 18n }, fastFinalityOutbound: { enabled: false }, fastFinalityInbound: { enabled: false } } }],
   *   sender: '0xSafe...',
   *   getChain,
   * })
   * // for the proposal reviewer: what it changes, and the state it was judged on
   * console.log(unsigned.affectedLanes, unsigned.goingLive, unsigned.warnings)
   * ```
   * @see {@link SolanaTokenManager.generateUnsignedSetPoolGroupMemberLaneInline} (Solana)
   */
  generateUnsignedApplyMultiTokenPoolInlineRateLimitConfigUpdates(
    opts: ApplyMultiTokenPoolInlineRateLimitConfigUpdatesParams,
  ): Promise<MultiTokenPoolUnsignedTx> {
    return this.#applyMultiTokenPoolInlineRateLimitConfigUpdates.generate(this.chain, opts)
  }

  /**
   * Signs and submits `applyInlineRateLimitConfigUpdates` with `opts.wallet`, which sets and
   * removes inline rate limit records: a lane's four buckets. `sender` defaults to the wallet and,
   * when supplied, must equal it, so the gate always runs; the state is re-read right before
   * sending. Use {@link generateUnsignedApplyMultiTokenPoolInlineRateLimitConfigUpdates} for
   * multisig or offline signing.
   *
   * @remarks
   * Removals run first; a removed lane falls back to its rate limit policy. A set replaces the
   * whole record, all four buckets; for one bucket use {@link
   * generateUnsignedApplyMultiTokenPoolInlineRateLimitBucketUpdates}. A rate limit write is judged
   * only on the lanes it loosens (a stop lifted, a bucket disabled, more capacity or rate, a lane
   * left with no limit): a write that only tightens or stops a lane is never refused by a lane
   * rule, so a broken lane can always be clamped.
   *
   * Gate: `CONFIG_ROLE`, `TOKEN_MANAGER_ROLE` or `RATE_LIMIT_ROLE` (`_checkTokenRoles`).
   *
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), the store would
   * refuse it, `sender` holds none of the gate's roles, a guard refuses the state after the write,
   * or the write reverts when simulated; `context.param` names the field, or for a lane-guard
   * refusal is `guards` (with `context.findings`) or `getChain` / `remoteSide` (with
   * `context.factFailures`), and, for a refusal from the state, the gate or the guards,
   * `context.recordType` is set
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PoolConfigManager (or a
   * multi-token pool with one)
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports an unknown version
   * @throws {@link CCTDataDecodeError} if `eth_simulateV1` disagrees with the projection (an SDK
   * bug)
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved, or the state changed between
   * the build and the send
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to a different chain
   * @throws {@link CCTTxFailedError} if the transaction fails before broadcast or mines without
   * effect
   * @throws {@link CCTTxNotConfirmedError} if it is broadcast but not confirmed in time (do not
   * resubmit before checking the hash)
   * @throws {@link CCIPExecTxRevertedError} if it reverts on chain
   * @example
   * ```typescript
   * const { hash, affectedLanes } = await cct.applyMultiTokenPoolInlineRateLimitConfigUpdates({
   *   poolAddress: '0xMultiTokenPool...',
   *   set: [{ tokenAddress: '0xToken...', remoteChainSelector: 16015286601757825753n, rateLimits: { outbound: { enabled: true, capacity: 1000n * 10n ** 18n, rate: 10n ** 18n }, inbound: { enabled: true, capacity: 1000n * 10n ** 18n, rate: 10n ** 18n }, fastFinalityOutbound: { enabled: false }, fastFinalityInbound: { enabled: false } } }],
   *   wallet,
   *   getChain,
   * })
   * ```
   * @see {@link SolanaTokenManager.setPoolGroupMemberLaneInline} (Solana)
   */
  applyMultiTokenPoolInlineRateLimitConfigUpdates(
    opts: EVMExecuteParams<ApplyMultiTokenPoolInlineRateLimitConfigUpdatesParams>,
  ): Promise<MultiTokenPoolTransactionResult> {
    return this.#applyMultiTokenPoolInlineRateLimitConfigUpdates.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned `applyRateLimitPolicyConfigUpdates` transaction, which sets and removes rate
   * limit policy records, and removes whole rate limit policies.
   *
   * @remarks
   * Records are removed, then policies, then records set, as on chain. A policy's first record
   * fixes its decimals, and every token assigned to it must share them
   * (`InvalidRateLimitPolicyDecimals`). A rate limit write is judged only on the lanes it loosens
   * (a stop lifted, a bucket disabled, more capacity or rate, a lane left with no limit): a write
   * that only tightens or stops a lane is never refused by a lane rule, so a broken lane can always
   * be clamped.
   *
   * `sender` is optional (multisig and offline signing): with it the gate is pre-flighted and the
   * write simulated from it; without it each store call is simulated from the PoolConfigManager
   * (`simulatedFrom: 'pcm'`), which checks everything but the role gate.
   *
   * Gate: `CONFIG_ROLE`, `POLICY_ROLE` or `RATE_LIMIT_ROLE` (`_checkPolicyRoles`).
   *
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), the store would
   * refuse it, `sender` holds none of the gate's roles, a guard refuses the state after the write,
   * or the write reverts when simulated; `context.param` names the field, or for a lane-guard
   * refusal is `guards` (with `context.findings`) or `getChain` / `remoteSide` (with
   * `context.factFailures`), and, for a refusal from the state, the gate or the guards,
   * `context.recordType` is set
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PoolConfigManager (or a
   * multi-token pool with one)
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports an unknown version
   * @throws {@link CCTDataDecodeError} if `eth_simulateV1` disagrees with the projection (an SDK
   * bug)
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` was given and the state it records
   * has moved
   * @example
   * ```typescript
   * const unsigned = await cct.generateUnsignedApplyMultiTokenPoolRateLimitPolicyConfigUpdates({
   *   poolAddress: '0xMultiTokenPool...',
   *   recordsToSet: [{ policyName: 'hub', remoteChainSelector: 16015286601757825753n, localDecimals: 18, rateLimits: { outbound: { enabled: true, capacity: 1000n * 10n ** 18n, rate: 10n ** 18n }, inbound: { enabled: true, capacity: 1000n * 10n ** 18n, rate: 10n ** 18n }, fastFinalityOutbound: { enabled: false }, fastFinalityInbound: { enabled: false } } }],
   *   sender: '0xSafe...',
   *   getChain,
   * })
   * // for the proposal reviewer: what it changes, and the state it was judged on
   * console.log(unsigned.affectedLanes, unsigned.goingLive, unsigned.warnings)
   * ```
   * @see {@link SolanaTokenManager.generateUnsignedSetPoolGroupChainPolicy} (Solana)
   * @see {@link SolanaTokenManager.generateUnsignedEditPoolGroupPolicyChainRecord} (Solana)
   */
  generateUnsignedApplyMultiTokenPoolRateLimitPolicyConfigUpdates(
    opts: ApplyMultiTokenPoolRateLimitPolicyConfigUpdatesParams,
  ): Promise<MultiTokenPoolUnsignedTx> {
    return this.#applyMultiTokenPoolRateLimitPolicyConfigUpdates.generate(this.chain, opts)
  }

  /**
   * Signs and submits `applyRateLimitPolicyConfigUpdates` with `opts.wallet`, which sets and
   * removes rate limit policy records, and removes whole rate limit policies. `sender` defaults to
   * the wallet and, when supplied, must equal it, so the gate always runs; the state is re-read
   * right before sending. Use {@link
   * generateUnsignedApplyMultiTokenPoolRateLimitPolicyConfigUpdates} for multisig or offline
   * signing.
   *
   * @remarks
   * Records are removed, then policies, then records set, as on chain. A policy's first record
   * fixes its decimals, and every token assigned to it must share them
   * (`InvalidRateLimitPolicyDecimals`). A rate limit write is judged only on the lanes it loosens
   * (a stop lifted, a bucket disabled, more capacity or rate, a lane left with no limit): a write
   * that only tightens or stops a lane is never refused by a lane rule, so a broken lane can always
   * be clamped.
   *
   * Gate: `CONFIG_ROLE`, `POLICY_ROLE` or `RATE_LIMIT_ROLE` (`_checkPolicyRoles`).
   *
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), the store would
   * refuse it, `sender` holds none of the gate's roles, a guard refuses the state after the write,
   * or the write reverts when simulated; `context.param` names the field, or for a lane-guard
   * refusal is `guards` (with `context.findings`) or `getChain` / `remoteSide` (with
   * `context.factFailures`), and, for a refusal from the state, the gate or the guards,
   * `context.recordType` is set
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PoolConfigManager (or a
   * multi-token pool with one)
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports an unknown version
   * @throws {@link CCTDataDecodeError} if `eth_simulateV1` disagrees with the projection (an SDK
   * bug)
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved, or the state changed between
   * the build and the send
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to a different chain
   * @throws {@link CCTTxFailedError} if the transaction fails before broadcast or mines without
   * effect
   * @throws {@link CCTTxNotConfirmedError} if it is broadcast but not confirmed in time (do not
   * resubmit before checking the hash)
   * @throws {@link CCIPExecTxRevertedError} if it reverts on chain
   * @example
   * ```typescript
   * const { hash, affectedLanes } = await cct.applyMultiTokenPoolRateLimitPolicyConfigUpdates({
   *   poolAddress: '0xMultiTokenPool...',
   *   recordsToSet: [{ policyName: 'hub', remoteChainSelector: 16015286601757825753n, localDecimals: 18, rateLimits: { outbound: { enabled: true, capacity: 1000n * 10n ** 18n, rate: 10n ** 18n }, inbound: { enabled: true, capacity: 1000n * 10n ** 18n, rate: 10n ** 18n }, fastFinalityOutbound: { enabled: false }, fastFinalityInbound: { enabled: false } } }],
   *   wallet,
   *   getChain,
   * })
   * ```
   * @see {@link SolanaTokenManager.setPoolGroupChainPolicy} (Solana)
   * @see {@link SolanaTokenManager.editPoolGroupPolicyChainRecord} (Solana)
   */
  applyMultiTokenPoolRateLimitPolicyConfigUpdates(
    opts: EVMExecuteParams<ApplyMultiTokenPoolRateLimitPolicyConfigUpdatesParams>,
  ): Promise<MultiTokenPoolTransactionResult> {
    return this.#applyMultiTokenPoolRateLimitPolicyConfigUpdates.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned `applyInlineRateLimitBucketUpdates` transaction, which writes single buckets
   * of existing inline rate limit records, keeping the others.
   *
   * @remarks
   * The record must exist (set it whole with {@link
   * generateUnsignedApplyMultiTokenPoolInlineRateLimitConfigUpdates} first). A bucket enabled with
   * no capacity and no rate stops its direction; to stop and lift lanes with a restorable snapshot,
   * use {@link generateUnsignedStopMultiTokenPoolLanes}. A rate limit write is judged only on the
   * lanes it loosens (a stop lifted, a bucket disabled, more capacity or rate, a lane left with no
   * limit): a write that only tightens or stops a lane is never refused by a lane rule, so a broken
   * lane can always be clamped.
   *
   * `sender` is optional (multisig and offline signing): with it the gate is pre-flighted and the
   * write simulated from it; without it each store call is simulated from the PoolConfigManager
   * (`simulatedFrom: 'pcm'`), which checks everything but the role gate.
   *
   * Gate: `CONFIG_ROLE`, `TOKEN_MANAGER_ROLE` or `RATE_LIMIT_ROLE` (`_checkTokenRoles`).
   *
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), the store would
   * refuse it, `sender` holds none of the gate's roles, a guard refuses the state after the write,
   * or the write reverts when simulated; `context.param` names the field, or for a lane-guard
   * refusal is `guards` (with `context.findings`) or `getChain` / `remoteSide` (with
   * `context.factFailures`), and, for a refusal from the state, the gate or the guards,
   * `context.recordType` is set
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PoolConfigManager (or a
   * multi-token pool with one)
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports an unknown version
   * @throws {@link CCTDataDecodeError} if `eth_simulateV1` disagrees with the projection (an SDK
   * bug)
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` was given and the state it records
   * has moved
   * @example
   * ```typescript
   * const unsigned = await cct.generateUnsignedApplyMultiTokenPoolInlineRateLimitBucketUpdates({
   *   poolAddress: '0xMultiTokenPool...',
   *   updates: [{ tokenAddress: '0xToken...', remoteChainSelector: 16015286601757825753n, direction: 'outbound', fastFinality: false, config: { enabled: true, capacity: 500n * 10n ** 18n, rate: 10n ** 17n } }],
   *   sender: '0xSafe...',
   *   getChain,
   * })
   * // for the proposal reviewer: what it changes, and the state it was judged on
   * console.log(unsigned.affectedLanes, unsigned.goingLive, unsigned.warnings)
   * ```
   * @see {@link SolanaTokenManager.generateUnsignedSetPoolGroupMemberLaneInline} (Solana)
   */
  generateUnsignedApplyMultiTokenPoolInlineRateLimitBucketUpdates(
    opts: ApplyMultiTokenPoolInlineRateLimitBucketUpdatesParams,
  ): Promise<MultiTokenPoolUnsignedTx> {
    return this.#applyMultiTokenPoolInlineRateLimitBucketUpdates.generate(this.chain, opts)
  }

  /**
   * Signs and submits `applyInlineRateLimitBucketUpdates` with `opts.wallet`, which writes single
   * buckets of existing inline rate limit records, keeping the others. `sender` defaults to the
   * wallet and, when supplied, must equal it, so the gate always runs; the state is re-read right
   * before sending. Use {@link generateUnsignedApplyMultiTokenPoolInlineRateLimitBucketUpdates} for
   * multisig or offline signing.
   *
   * @remarks
   * The record must exist (set it whole with {@link
   * generateUnsignedApplyMultiTokenPoolInlineRateLimitConfigUpdates} first). A bucket enabled with
   * no capacity and no rate stops its direction; to stop and lift lanes with a restorable snapshot,
   * use {@link generateUnsignedStopMultiTokenPoolLanes}. A rate limit write is judged only on the
   * lanes it loosens (a stop lifted, a bucket disabled, more capacity or rate, a lane left with no
   * limit): a write that only tightens or stops a lane is never refused by a lane rule, so a broken
   * lane can always be clamped.
   *
   * Gate: `CONFIG_ROLE`, `TOKEN_MANAGER_ROLE` or `RATE_LIMIT_ROLE` (`_checkTokenRoles`).
   *
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), the store would
   * refuse it, `sender` holds none of the gate's roles, a guard refuses the state after the write,
   * or the write reverts when simulated; `context.param` names the field, or for a lane-guard
   * refusal is `guards` (with `context.findings`) or `getChain` / `remoteSide` (with
   * `context.factFailures`), and, for a refusal from the state, the gate or the guards,
   * `context.recordType` is set
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PoolConfigManager (or a
   * multi-token pool with one)
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports an unknown version
   * @throws {@link CCTDataDecodeError} if `eth_simulateV1` disagrees with the projection (an SDK
   * bug)
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved, or the state changed between
   * the build and the send
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to a different chain
   * @throws {@link CCTTxFailedError} if the transaction fails before broadcast or mines without
   * effect
   * @throws {@link CCTTxNotConfirmedError} if it is broadcast but not confirmed in time (do not
   * resubmit before checking the hash)
   * @throws {@link CCIPExecTxRevertedError} if it reverts on chain
   * @example
   * ```typescript
   * const { hash, affectedLanes } = await cct.applyMultiTokenPoolInlineRateLimitBucketUpdates({
   *   poolAddress: '0xMultiTokenPool...',
   *   updates: [{ tokenAddress: '0xToken...', remoteChainSelector: 16015286601757825753n, direction: 'outbound', fastFinality: false, config: { enabled: true, capacity: 500n * 10n ** 18n, rate: 10n ** 17n } }],
   *   wallet,
   *   getChain,
   * })
   * ```
   * @see {@link SolanaTokenManager.setPoolGroupMemberLaneInline} (Solana)
   */
  applyMultiTokenPoolInlineRateLimitBucketUpdates(
    opts: EVMExecuteParams<ApplyMultiTokenPoolInlineRateLimitBucketUpdatesParams>,
  ): Promise<MultiTokenPoolTransactionResult> {
    return this.#applyMultiTokenPoolInlineRateLimitBucketUpdates.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned `applyRateLimitPolicyBucketUpdates` transaction, which writes single buckets
   * of existing rate limit policy records, keeping the others.
   *
   * @remarks
   * The record must exist. Every token on the policy follows the new bucket. A rate limit write is
   * judged only on the lanes it loosens (a stop lifted, a bucket disabled, more capacity or rate, a
   * lane left with no limit): a write that only tightens or stops a lane is never refused by a lane
   * rule, so a broken lane can always be clamped.
   *
   * `sender` is optional (multisig and offline signing): with it the gate is pre-flighted and the
   * write simulated from it; without it each store call is simulated from the PoolConfigManager
   * (`simulatedFrom: 'pcm'`), which checks everything but the role gate.
   *
   * Gate: `CONFIG_ROLE`, `POLICY_ROLE` or `RATE_LIMIT_ROLE` (`_checkPolicyRoles`).
   *
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), the store would
   * refuse it, `sender` holds none of the gate's roles, a guard refuses the state after the write,
   * or the write reverts when simulated; `context.param` names the field, or for a lane-guard
   * refusal is `guards` (with `context.findings`) or `getChain` / `remoteSide` (with
   * `context.factFailures`), and, for a refusal from the state, the gate or the guards,
   * `context.recordType` is set
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PoolConfigManager (or a
   * multi-token pool with one)
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports an unknown version
   * @throws {@link CCTDataDecodeError} if `eth_simulateV1` disagrees with the projection (an SDK
   * bug)
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` was given and the state it records
   * has moved
   * @example
   * ```typescript
   * const unsigned = await cct.generateUnsignedApplyMultiTokenPoolRateLimitPolicyBucketUpdates({
   *   poolAddress: '0xMultiTokenPool...',
   *   updates: [{ policyName: 'hub', remoteChainSelector: 16015286601757825753n, direction: 'inbound', fastFinality: false, config: { enabled: true, capacity: 500n * 10n ** 18n, rate: 10n ** 17n } }],
   *   sender: '0xSafe...',
   *   getChain,
   * })
   * // for the proposal reviewer: what it changes, and the state it was judged on
   * console.log(unsigned.affectedLanes, unsigned.goingLive, unsigned.warnings)
   * ```
   * @see {@link SolanaTokenManager.generateUnsignedSetPoolGroupPolicyRateLimitBucket} (Solana)
   */
  generateUnsignedApplyMultiTokenPoolRateLimitPolicyBucketUpdates(
    opts: ApplyMultiTokenPoolRateLimitPolicyBucketUpdatesParams,
  ): Promise<MultiTokenPoolUnsignedTx> {
    return this.#applyMultiTokenPoolRateLimitPolicyBucketUpdates.generate(this.chain, opts)
  }

  /**
   * Signs and submits `applyRateLimitPolicyBucketUpdates` with `opts.wallet`, which writes single
   * buckets of existing rate limit policy records, keeping the others. `sender` defaults to the
   * wallet and, when supplied, must equal it, so the gate always runs; the state is re-read right
   * before sending. Use {@link generateUnsignedApplyMultiTokenPoolRateLimitPolicyBucketUpdates} for
   * multisig or offline signing.
   *
   * @remarks
   * The record must exist. Every token on the policy follows the new bucket. A rate limit write is
   * judged only on the lanes it loosens (a stop lifted, a bucket disabled, more capacity or rate, a
   * lane left with no limit): a write that only tightens or stops a lane is never refused by a lane
   * rule, so a broken lane can always be clamped.
   *
   * Gate: `CONFIG_ROLE`, `POLICY_ROLE` or `RATE_LIMIT_ROLE` (`_checkPolicyRoles`).
   *
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), the store would
   * refuse it, `sender` holds none of the gate's roles, a guard refuses the state after the write,
   * or the write reverts when simulated; `context.param` names the field, or for a lane-guard
   * refusal is `guards` (with `context.findings`) or `getChain` / `remoteSide` (with
   * `context.factFailures`), and, for a refusal from the state, the gate or the guards,
   * `context.recordType` is set
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PoolConfigManager (or a
   * multi-token pool with one)
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports an unknown version
   * @throws {@link CCTDataDecodeError} if `eth_simulateV1` disagrees with the projection (an SDK
   * bug)
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved, or the state changed between
   * the build and the send
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to a different chain
   * @throws {@link CCTTxFailedError} if the transaction fails before broadcast or mines without
   * effect
   * @throws {@link CCTTxNotConfirmedError} if it is broadcast but not confirmed in time (do not
   * resubmit before checking the hash)
   * @throws {@link CCIPExecTxRevertedError} if it reverts on chain
   * @example
   * ```typescript
   * const { hash, affectedLanes } = await cct.applyMultiTokenPoolRateLimitPolicyBucketUpdates({
   *   poolAddress: '0xMultiTokenPool...',
   *   updates: [{ policyName: 'hub', remoteChainSelector: 16015286601757825753n, direction: 'inbound', fastFinality: false, config: { enabled: true, capacity: 500n * 10n ** 18n, rate: 10n ** 17n } }],
   *   wallet,
   *   getChain,
   * })
   * ```
   * @see {@link SolanaTokenManager.setPoolGroupPolicyRateLimitBucket} (Solana)
   */
  applyMultiTokenPoolRateLimitPolicyBucketUpdates(
    opts: EVMExecuteParams<ApplyMultiTokenPoolRateLimitPolicyBucketUpdatesParams>,
  ): Promise<MultiTokenPoolTransactionResult> {
    return this.#applyMultiTokenPoolRateLimitPolicyBucketUpdates.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned `applyInlineFeeConfigUpdates` transaction, which sets and removes inline fee
   * records: a lane's flat fees and transfer fee bps.
   *
   * @remarks
   * Removals run first; a removed lane falls back to its fee policy. The lane guard caps the
   * transfer fee (`maxTransferFeeBps`, default 1000 bps).
   *
   * `sender` is optional (multisig and offline signing): with it the gate is pre-flighted and the
   * write simulated from it; without it each store call is simulated from the PoolConfigManager
   * (`simulatedFrom: 'pcm'`), which checks everything but the role gate.
   *
   * Gate: `CONFIG_ROLE`, `TOKEN_MANAGER_ROLE` or `FEE_ROLE` (`_checkTokenRoles`).
   *
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), the store would
   * refuse it, `sender` holds none of the gate's roles, a guard refuses the state after the write,
   * or the write reverts when simulated; `context.param` names the field, or for a lane-guard
   * refusal is `guards` (with `context.findings`) or `getChain` / `remoteSide` (with
   * `context.factFailures`), and, for a refusal from the state, the gate or the guards,
   * `context.recordType` is set
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PoolConfigManager (or a
   * multi-token pool with one)
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports an unknown version
   * @throws {@link CCTDataDecodeError} if `eth_simulateV1` disagrees with the projection (an SDK
   * bug)
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` was given and the state it records
   * has moved
   * @example
   * ```typescript
   * const unsigned = await cct.generateUnsignedApplyMultiTokenPoolInlineFeeConfigUpdates({
   *   poolAddress: '0xMultiTokenPool...',
   *   set: [{ tokenAddress: '0xToken...', remoteChainSelector: 16015286601757825753n, feeConfig: { finalityFeeUSDCents: 50, fastFinalityFeeUSDCents: 100, finalityTransferFeeBps: 10, fastFinalityTransferFeeBps: 20 } }],
   *   sender: '0xSafe...',
   *   getChain,
   * })
   * // for the proposal reviewer: what it changes, and the state it was judged on
   * console.log(unsigned.affectedLanes, unsigned.goingLive, unsigned.warnings)
   * ```
   * @see {@link SolanaTokenManager.generateUnsignedSetPoolGroupMemberLaneInline} (Solana)
   */
  generateUnsignedApplyMultiTokenPoolInlineFeeConfigUpdates(
    opts: ApplyMultiTokenPoolInlineFeeConfigUpdatesParams,
  ): Promise<MultiTokenPoolUnsignedTx> {
    return this.#applyMultiTokenPoolInlineFeeConfigUpdates.generate(this.chain, opts)
  }

  /**
   * Signs and submits `applyInlineFeeConfigUpdates` with `opts.wallet`, which sets and removes
   * inline fee records: a lane's flat fees and transfer fee bps. `sender` defaults to the wallet
   * and, when supplied, must equal it, so the gate always runs; the state is re-read right before
   * sending. Use {@link generateUnsignedApplyMultiTokenPoolInlineFeeConfigUpdates} for multisig or
   * offline signing.
   *
   * @remarks
   * Removals run first; a removed lane falls back to its fee policy. The lane guard caps the
   * transfer fee (`maxTransferFeeBps`, default 1000 bps).
   *
   * Gate: `CONFIG_ROLE`, `TOKEN_MANAGER_ROLE` or `FEE_ROLE` (`_checkTokenRoles`).
   *
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), the store would
   * refuse it, `sender` holds none of the gate's roles, a guard refuses the state after the write,
   * or the write reverts when simulated; `context.param` names the field, or for a lane-guard
   * refusal is `guards` (with `context.findings`) or `getChain` / `remoteSide` (with
   * `context.factFailures`), and, for a refusal from the state, the gate or the guards,
   * `context.recordType` is set
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PoolConfigManager (or a
   * multi-token pool with one)
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports an unknown version
   * @throws {@link CCTDataDecodeError} if `eth_simulateV1` disagrees with the projection (an SDK
   * bug)
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved, or the state changed between
   * the build and the send
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to a different chain
   * @throws {@link CCTTxFailedError} if the transaction fails before broadcast or mines without
   * effect
   * @throws {@link CCTTxNotConfirmedError} if it is broadcast but not confirmed in time (do not
   * resubmit before checking the hash)
   * @throws {@link CCIPExecTxRevertedError} if it reverts on chain
   * @example
   * ```typescript
   * const { hash, affectedLanes } = await cct.applyMultiTokenPoolInlineFeeConfigUpdates({
   *   poolAddress: '0xMultiTokenPool...',
   *   set: [{ tokenAddress: '0xToken...', remoteChainSelector: 16015286601757825753n, feeConfig: { finalityFeeUSDCents: 50, fastFinalityFeeUSDCents: 100, finalityTransferFeeBps: 10, fastFinalityTransferFeeBps: 20 } }],
   *   wallet,
   *   getChain,
   * })
   * ```
   * @see {@link SolanaTokenManager.setPoolGroupMemberLaneInline} (Solana)
   */
  applyMultiTokenPoolInlineFeeConfigUpdates(
    opts: EVMExecuteParams<ApplyMultiTokenPoolInlineFeeConfigUpdatesParams>,
  ): Promise<MultiTokenPoolTransactionResult> {
    return this.#applyMultiTokenPoolInlineFeeConfigUpdates.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned `applyFeePolicyConfigUpdates` transaction, which sets and removes fee policy
   * records, and removes whole fee policies.
   *
   * @remarks
   * Records are removed, then policies, then records set, as on chain. The lane guard caps the
   * transfer fee each lane resolves (`maxTransferFeeBps`).
   *
   * `sender` is optional (multisig and offline signing): with it the gate is pre-flighted and the
   * write simulated from it; without it each store call is simulated from the PoolConfigManager
   * (`simulatedFrom: 'pcm'`), which checks everything but the role gate.
   *
   * Gate: `CONFIG_ROLE`, `POLICY_ROLE` or `FEE_ROLE` (`_checkPolicyRoles`).
   *
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), the store would
   * refuse it, `sender` holds none of the gate's roles, a guard refuses the state after the write,
   * or the write reverts when simulated; `context.param` names the field, or for a lane-guard
   * refusal is `guards` (with `context.findings`) or `getChain` / `remoteSide` (with
   * `context.factFailures`), and, for a refusal from the state, the gate or the guards,
   * `context.recordType` is set
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PoolConfigManager (or a
   * multi-token pool with one)
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports an unknown version
   * @throws {@link CCTDataDecodeError} if `eth_simulateV1` disagrees with the projection (an SDK
   * bug)
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` was given and the state it records
   * has moved
   * @example
   * ```typescript
   * const unsigned = await cct.generateUnsignedApplyMultiTokenPoolFeePolicyConfigUpdates({
   *   poolAddress: '0xMultiTokenPool...',
   *   recordsToSet: [{ policyName: 'hub', remoteChainSelector: 16015286601757825753n, feeConfig: { finalityFeeUSDCents: 50, fastFinalityFeeUSDCents: 100, finalityTransferFeeBps: 10, fastFinalityTransferFeeBps: 20 } }],
   *   sender: '0xSafe...',
   *   getChain,
   * })
   * // for the proposal reviewer: what it changes, and the state it was judged on
   * console.log(unsigned.affectedLanes, unsigned.goingLive, unsigned.warnings)
   * ```
   * @see {@link SolanaTokenManager.generateUnsignedSetPoolGroupChainPolicy} (Solana)
   * @see {@link SolanaTokenManager.generateUnsignedEditPoolGroupPolicyChainRecord} (Solana)
   */
  generateUnsignedApplyMultiTokenPoolFeePolicyConfigUpdates(
    opts: ApplyMultiTokenPoolFeePolicyConfigUpdatesParams,
  ): Promise<MultiTokenPoolUnsignedTx> {
    return this.#applyMultiTokenPoolFeePolicyConfigUpdates.generate(this.chain, opts)
  }

  /**
   * Signs and submits `applyFeePolicyConfigUpdates` with `opts.wallet`, which sets and removes fee
   * policy records, and removes whole fee policies. `sender` defaults to the wallet and, when
   * supplied, must equal it, so the gate always runs; the state is re-read right before sending.
   * Use {@link generateUnsignedApplyMultiTokenPoolFeePolicyConfigUpdates} for multisig or offline
   * signing.
   *
   * @remarks
   * Records are removed, then policies, then records set, as on chain. The lane guard caps the
   * transfer fee each lane resolves (`maxTransferFeeBps`).
   *
   * Gate: `CONFIG_ROLE`, `POLICY_ROLE` or `FEE_ROLE` (`_checkPolicyRoles`).
   *
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), the store would
   * refuse it, `sender` holds none of the gate's roles, a guard refuses the state after the write,
   * or the write reverts when simulated; `context.param` names the field, or for a lane-guard
   * refusal is `guards` (with `context.findings`) or `getChain` / `remoteSide` (with
   * `context.factFailures`), and, for a refusal from the state, the gate or the guards,
   * `context.recordType` is set
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PoolConfigManager (or a
   * multi-token pool with one)
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports an unknown version
   * @throws {@link CCTDataDecodeError} if `eth_simulateV1` disagrees with the projection (an SDK
   * bug)
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved, or the state changed between
   * the build and the send
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to a different chain
   * @throws {@link CCTTxFailedError} if the transaction fails before broadcast or mines without
   * effect
   * @throws {@link CCTTxNotConfirmedError} if it is broadcast but not confirmed in time (do not
   * resubmit before checking the hash)
   * @throws {@link CCIPExecTxRevertedError} if it reverts on chain
   * @example
   * ```typescript
   * const { hash, affectedLanes } = await cct.applyMultiTokenPoolFeePolicyConfigUpdates({
   *   poolAddress: '0xMultiTokenPool...',
   *   recordsToSet: [{ policyName: 'hub', remoteChainSelector: 16015286601757825753n, feeConfig: { finalityFeeUSDCents: 50, fastFinalityFeeUSDCents: 100, finalityTransferFeeBps: 10, fastFinalityTransferFeeBps: 20 } }],
   *   wallet,
   *   getChain,
   * })
   * ```
   * @see {@link SolanaTokenManager.setPoolGroupChainPolicy} (Solana)
   * @see {@link SolanaTokenManager.editPoolGroupPolicyChainRecord} (Solana)
   */
  applyMultiTokenPoolFeePolicyConfigUpdates(
    opts: EVMExecuteParams<ApplyMultiTokenPoolFeePolicyConfigUpdatesParams>,
  ): Promise<MultiTokenPoolTransactionResult> {
    return this.#applyMultiTokenPoolFeePolicyConfigUpdates.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned `applyInlineDestOverheadConfigUpdates` transaction, which sets and removes
   * inline destination overhead records: a lane's gas and bytes overhead.
   *
   * @remarks
   * Removals run first; a removed lane falls back to its overhead policy. The lane guard refuses
   * gas below `minDestGasOverhead` (raised when a hook resolves) and bytes below the pool data the
   * lane sends.
   *
   * `sender` is optional (multisig and offline signing): with it the gate is pre-flighted and the
   * write simulated from it; without it each store call is simulated from the PoolConfigManager
   * (`simulatedFrom: 'pcm'`), which checks everything but the role gate.
   *
   * Gate: `CONFIG_ROLE`, `TOKEN_MANAGER_ROLE` or `DEST_OVERHEAD_ROLE` (`_checkTokenRoles`).
   *
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), the store would
   * refuse it, `sender` holds none of the gate's roles, a guard refuses the state after the write,
   * or the write reverts when simulated; `context.param` names the field, or for a lane-guard
   * refusal is `guards` (with `context.findings`) or `getChain` / `remoteSide` (with
   * `context.factFailures`), and, for a refusal from the state, the gate or the guards,
   * `context.recordType` is set
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PoolConfigManager (or a
   * multi-token pool with one)
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports an unknown version
   * @throws {@link CCTDataDecodeError} if `eth_simulateV1` disagrees with the projection (an SDK
   * bug)
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` was given and the state it records
   * has moved
   * @example
   * ```typescript
   * const unsigned = await cct.generateUnsignedApplyMultiTokenPoolInlineDestOverheadConfigUpdates({
   *   poolAddress: '0xMultiTokenPool...',
   *   set: [{ tokenAddress: '0xToken...', remoteChainSelector: 16015286601757825753n, destOverheadConfig: { destGasOverhead: 120_000, destBytesOverhead: 192 } }],
   *   sender: '0xSafe...',
   *   getChain,
   * })
   * // for the proposal reviewer: what it changes, and the state it was judged on
   * console.log(unsigned.affectedLanes, unsigned.goingLive, unsigned.warnings)
   * ```
   * @see {@link SolanaTokenManager.generateUnsignedSetPoolGroupMemberLaneInline} (Solana)
   */
  generateUnsignedApplyMultiTokenPoolInlineDestOverheadConfigUpdates(
    opts: ApplyMultiTokenPoolInlineDestOverheadConfigUpdatesParams,
  ): Promise<MultiTokenPoolUnsignedTx> {
    return this.#applyMultiTokenPoolInlineDestOverheadConfigUpdates.generate(this.chain, opts)
  }

  /**
   * Signs and submits `applyInlineDestOverheadConfigUpdates` with `opts.wallet`, which sets and
   * removes inline destination overhead records: a lane's gas and bytes overhead. `sender` defaults
   * to the wallet and, when supplied, must equal it, so the gate always runs; the state is re-read
   * right before sending. Use {@link
   * generateUnsignedApplyMultiTokenPoolInlineDestOverheadConfigUpdates} for multisig or offline
   * signing.
   *
   * @remarks
   * Removals run first; a removed lane falls back to its overhead policy. The lane guard refuses
   * gas below `minDestGasOverhead` (raised when a hook resolves) and bytes below the pool data the
   * lane sends.
   *
   * Gate: `CONFIG_ROLE`, `TOKEN_MANAGER_ROLE` or `DEST_OVERHEAD_ROLE` (`_checkTokenRoles`).
   *
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), the store would
   * refuse it, `sender` holds none of the gate's roles, a guard refuses the state after the write,
   * or the write reverts when simulated; `context.param` names the field, or for a lane-guard
   * refusal is `guards` (with `context.findings`) or `getChain` / `remoteSide` (with
   * `context.factFailures`), and, for a refusal from the state, the gate or the guards,
   * `context.recordType` is set
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PoolConfigManager (or a
   * multi-token pool with one)
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports an unknown version
   * @throws {@link CCTDataDecodeError} if `eth_simulateV1` disagrees with the projection (an SDK
   * bug)
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved, or the state changed between
   * the build and the send
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to a different chain
   * @throws {@link CCTTxFailedError} if the transaction fails before broadcast or mines without
   * effect
   * @throws {@link CCTTxNotConfirmedError} if it is broadcast but not confirmed in time (do not
   * resubmit before checking the hash)
   * @throws {@link CCIPExecTxRevertedError} if it reverts on chain
   * @example
   * ```typescript
   * const { hash, affectedLanes } = await cct.applyMultiTokenPoolInlineDestOverheadConfigUpdates({
   *   poolAddress: '0xMultiTokenPool...',
   *   set: [{ tokenAddress: '0xToken...', remoteChainSelector: 16015286601757825753n, destOverheadConfig: { destGasOverhead: 120_000, destBytesOverhead: 192 } }],
   *   wallet,
   *   getChain,
   * })
   * ```
   * @see {@link SolanaTokenManager.setPoolGroupMemberLaneInline} (Solana)
   */
  applyMultiTokenPoolInlineDestOverheadConfigUpdates(
    opts: EVMExecuteParams<ApplyMultiTokenPoolInlineDestOverheadConfigUpdatesParams>,
  ): Promise<MultiTokenPoolTransactionResult> {
    return this.#applyMultiTokenPoolInlineDestOverheadConfigUpdates.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned `applyDestOverheadPolicyConfigUpdates` transaction, which sets and removes
   * destination overhead policy records, and removes whole overhead policies.
   *
   * @remarks
   * Records are removed, then policies, then records set, as on chain. The lane guard refuses gas
   * and bytes too low for the lanes the policy serves.
   *
   * `sender` is optional (multisig and offline signing): with it the gate is pre-flighted and the
   * write simulated from it; without it each store call is simulated from the PoolConfigManager
   * (`simulatedFrom: 'pcm'`), which checks everything but the role gate.
   *
   * Gate: `CONFIG_ROLE`, `POLICY_ROLE` or `DEST_OVERHEAD_ROLE` (`_checkPolicyRoles`).
   *
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), the store would
   * refuse it, `sender` holds none of the gate's roles, a guard refuses the state after the write,
   * or the write reverts when simulated; `context.param` names the field, or for a lane-guard
   * refusal is `guards` (with `context.findings`) or `getChain` / `remoteSide` (with
   * `context.factFailures`), and, for a refusal from the state, the gate or the guards,
   * `context.recordType` is set
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PoolConfigManager (or a
   * multi-token pool with one)
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports an unknown version
   * @throws {@link CCTDataDecodeError} if `eth_simulateV1` disagrees with the projection (an SDK
   * bug)
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` was given and the state it records
   * has moved
   * @example
   * ```typescript
   * const unsigned = await cct.generateUnsignedApplyMultiTokenPoolDestOverheadPolicyConfigUpdates({
   *   poolAddress: '0xMultiTokenPool...',
   *   recordsToSet: [{ policyName: 'hub', remoteChainSelector: 16015286601757825753n, destOverheadConfig: { destGasOverhead: 120_000, destBytesOverhead: 192 } }],
   *   sender: '0xSafe...',
   *   getChain,
   * })
   * // for the proposal reviewer: what it changes, and the state it was judged on
   * console.log(unsigned.affectedLanes, unsigned.goingLive, unsigned.warnings)
   * ```
   * @see {@link SolanaTokenManager.generateUnsignedSetPoolGroupChainPolicy} (Solana)
   * @see {@link SolanaTokenManager.generateUnsignedEditPoolGroupPolicyChainRecord} (Solana)
   */
  generateUnsignedApplyMultiTokenPoolDestOverheadPolicyConfigUpdates(
    opts: ApplyMultiTokenPoolDestOverheadPolicyConfigUpdatesParams,
  ): Promise<MultiTokenPoolUnsignedTx> {
    return this.#applyMultiTokenPoolDestOverheadPolicyConfigUpdates.generate(this.chain, opts)
  }

  /**
   * Signs and submits `applyDestOverheadPolicyConfigUpdates` with `opts.wallet`, which sets and
   * removes destination overhead policy records, and removes whole overhead policies. `sender`
   * defaults to the wallet and, when supplied, must equal it, so the gate always runs; the state is
   * re-read right before sending. Use {@link
   * generateUnsignedApplyMultiTokenPoolDestOverheadPolicyConfigUpdates} for multisig or offline
   * signing.
   *
   * @remarks
   * Records are removed, then policies, then records set, as on chain. The lane guard refuses gas
   * and bytes too low for the lanes the policy serves.
   *
   * Gate: `CONFIG_ROLE`, `POLICY_ROLE` or `DEST_OVERHEAD_ROLE` (`_checkPolicyRoles`).
   *
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), the store would
   * refuse it, `sender` holds none of the gate's roles, a guard refuses the state after the write,
   * or the write reverts when simulated; `context.param` names the field, or for a lane-guard
   * refusal is `guards` (with `context.findings`) or `getChain` / `remoteSide` (with
   * `context.factFailures`), and, for a refusal from the state, the gate or the guards,
   * `context.recordType` is set
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PoolConfigManager (or a
   * multi-token pool with one)
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports an unknown version
   * @throws {@link CCTDataDecodeError} if `eth_simulateV1` disagrees with the projection (an SDK
   * bug)
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved, or the state changed between
   * the build and the send
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to a different chain
   * @throws {@link CCTTxFailedError} if the transaction fails before broadcast or mines without
   * effect
   * @throws {@link CCTTxNotConfirmedError} if it is broadcast but not confirmed in time (do not
   * resubmit before checking the hash)
   * @throws {@link CCIPExecTxRevertedError} if it reverts on chain
   * @example
   * ```typescript
   * const { hash, affectedLanes } = await cct.applyMultiTokenPoolDestOverheadPolicyConfigUpdates({
   *   poolAddress: '0xMultiTokenPool...',
   *   recordsToSet: [{ policyName: 'hub', remoteChainSelector: 16015286601757825753n, destOverheadConfig: { destGasOverhead: 120_000, destBytesOverhead: 192 } }],
   *   wallet,
   *   getChain,
   * })
   * ```
   * @see {@link SolanaTokenManager.setPoolGroupChainPolicy} (Solana)
   * @see {@link SolanaTokenManager.editPoolGroupPolicyChainRecord} (Solana)
   */
  applyMultiTokenPoolDestOverheadPolicyConfigUpdates(
    opts: EVMExecuteParams<ApplyMultiTokenPoolDestOverheadPolicyConfigUpdatesParams>,
  ): Promise<MultiTokenPoolTransactionResult> {
    return this.#applyMultiTokenPoolDestOverheadPolicyConfigUpdates.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned `applyInlineSecurityConfigUpdates` transaction, which sets and removes
   * inline security records: a lane's CCVs and hook.
   *
   * @remarks
   * Removals run first; a removed lane falls back to its security policy. A CCV list without
   * `address(0)` drops the default CCVs, refused unless `allowDroppingDefaultCCVs`; a hook must
   * authorize every serving pool.
   *
   * `sender` is optional (multisig and offline signing): with it the gate is pre-flighted and the
   * write simulated from it; without it each store call is simulated from the PoolConfigManager
   * (`simulatedFrom: 'pcm'`), which checks everything but the role gate.
   *
   * Gate: `CONFIG_ROLE`, `TOKEN_MANAGER_ROLE` or `SECURITY_ROLE` (`_checkTokenRoles`).
   *
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), the store would
   * refuse it, `sender` holds none of the gate's roles, a guard refuses the state after the write,
   * or the write reverts when simulated; `context.param` names the field, or for a lane-guard
   * refusal is `guards` (with `context.findings`) or `getChain` / `remoteSide` (with
   * `context.factFailures`), and, for a refusal from the state, the gate or the guards,
   * `context.recordType` is set
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PoolConfigManager (or a
   * multi-token pool with one)
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports an unknown version
   * @throws {@link CCTDataDecodeError} if `eth_simulateV1` disagrees with the projection (an SDK
   * bug)
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` was given and the state it records
   * has moved
   * @example
   * ```typescript
   * const unsigned = await cct.generateUnsignedApplyMultiTokenPoolInlineSecurityConfigUpdates({
   *   poolAddress: '0xMultiTokenPool...',
   *   set: [{ tokenAddress: '0xToken...', remoteChainSelector: 16015286601757825753n, securityConfig: { outboundCCVs: ['0x0000000000000000000000000000000000000000'], inboundCCVs: ['0x0000000000000000000000000000000000000000'], hook: null } }],
   *   sender: '0xSafe...',
   *   getChain,
   * })
   * // for the proposal reviewer: what it changes, and the state it was judged on
   * console.log(unsigned.affectedLanes, unsigned.goingLive, unsigned.warnings)
   * ```
   * @see {@link SolanaTokenManager.generateUnsignedSchedulePoolGroupCCVs} (Solana)
   */
  generateUnsignedApplyMultiTokenPoolInlineSecurityConfigUpdates(
    opts: ApplyMultiTokenPoolInlineSecurityConfigUpdatesParams,
  ): Promise<MultiTokenPoolUnsignedTx> {
    return this.#applyMultiTokenPoolInlineSecurityConfigUpdates.generate(this.chain, opts)
  }

  /**
   * Signs and submits `applyInlineSecurityConfigUpdates` with `opts.wallet`, which sets and removes
   * inline security records: a lane's CCVs and hook. `sender` defaults to the wallet and, when
   * supplied, must equal it, so the gate always runs; the state is re-read right before sending.
   * Use {@link generateUnsignedApplyMultiTokenPoolInlineSecurityConfigUpdates} for multisig or
   * offline signing.
   *
   * @remarks
   * Removals run first; a removed lane falls back to its security policy. A CCV list without
   * `address(0)` drops the default CCVs, refused unless `allowDroppingDefaultCCVs`; a hook must
   * authorize every serving pool.
   *
   * Gate: `CONFIG_ROLE`, `TOKEN_MANAGER_ROLE` or `SECURITY_ROLE` (`_checkTokenRoles`).
   *
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), the store would
   * refuse it, `sender` holds none of the gate's roles, a guard refuses the state after the write,
   * or the write reverts when simulated; `context.param` names the field, or for a lane-guard
   * refusal is `guards` (with `context.findings`) or `getChain` / `remoteSide` (with
   * `context.factFailures`), and, for a refusal from the state, the gate or the guards,
   * `context.recordType` is set
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PoolConfigManager (or a
   * multi-token pool with one)
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports an unknown version
   * @throws {@link CCTDataDecodeError} if `eth_simulateV1` disagrees with the projection (an SDK
   * bug)
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved, or the state changed between
   * the build and the send
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to a different chain
   * @throws {@link CCTTxFailedError} if the transaction fails before broadcast or mines without
   * effect
   * @throws {@link CCTTxNotConfirmedError} if it is broadcast but not confirmed in time (do not
   * resubmit before checking the hash)
   * @throws {@link CCIPExecTxRevertedError} if it reverts on chain
   * @example
   * ```typescript
   * const { hash, affectedLanes } = await cct.applyMultiTokenPoolInlineSecurityConfigUpdates({
   *   poolAddress: '0xMultiTokenPool...',
   *   set: [{ tokenAddress: '0xToken...', remoteChainSelector: 16015286601757825753n, securityConfig: { outboundCCVs: ['0x0000000000000000000000000000000000000000'], inboundCCVs: ['0x0000000000000000000000000000000000000000'], hook: null } }],
   *   wallet,
   *   getChain,
   * })
   * ```
   * @see {@link SolanaTokenManager.schedulePoolGroupCCVs} (Solana)
   */
  applyMultiTokenPoolInlineSecurityConfigUpdates(
    opts: EVMExecuteParams<ApplyMultiTokenPoolInlineSecurityConfigUpdatesParams>,
  ): Promise<MultiTokenPoolTransactionResult> {
    return this.#applyMultiTokenPoolInlineSecurityConfigUpdates.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned `applySecurityPolicyConfigUpdates` transaction, which sets and removes
   * security policy records, and removes whole security policies.
   *
   * @remarks
   * Records are removed, then policies, then records set, as on chain. A CCV list without
   * `address(0)` drops the default CCVs, refused unless `allowDroppingDefaultCCVs`.
   *
   * `sender` is optional (multisig and offline signing): with it the gate is pre-flighted and the
   * write simulated from it; without it each store call is simulated from the PoolConfigManager
   * (`simulatedFrom: 'pcm'`), which checks everything but the role gate.
   *
   * Gate: `CONFIG_ROLE`, `POLICY_ROLE` or `SECURITY_ROLE` (`_checkPolicyRoles`).
   *
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), the store would
   * refuse it, `sender` holds none of the gate's roles, a guard refuses the state after the write,
   * or the write reverts when simulated; `context.param` names the field, or for a lane-guard
   * refusal is `guards` (with `context.findings`) or `getChain` / `remoteSide` (with
   * `context.factFailures`), and, for a refusal from the state, the gate or the guards,
   * `context.recordType` is set
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PoolConfigManager (or a
   * multi-token pool with one)
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports an unknown version
   * @throws {@link CCTDataDecodeError} if `eth_simulateV1` disagrees with the projection (an SDK
   * bug)
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` was given and the state it records
   * has moved
   * @example
   * ```typescript
   * const unsigned = await cct.generateUnsignedApplyMultiTokenPoolSecurityPolicyConfigUpdates({
   *   poolAddress: '0xMultiTokenPool...',
   *   recordsToSet: [{ policyName: 'hub', remoteChainSelector: 16015286601757825753n, securityConfig: { outboundCCVs: ['0x0000000000000000000000000000000000000000'], inboundCCVs: ['0x0000000000000000000000000000000000000000'], hook: null } }],
   *   sender: '0xSafe...',
   *   getChain,
   * })
   * // for the proposal reviewer: what it changes, and the state it was judged on
   * console.log(unsigned.affectedLanes, unsigned.goingLive, unsigned.warnings)
   * ```
   * @see {@link SolanaTokenManager.generateUnsignedSchedulePoolGroupCCVs} (Solana)
   */
  generateUnsignedApplyMultiTokenPoolSecurityPolicyConfigUpdates(
    opts: ApplyMultiTokenPoolSecurityPolicyConfigUpdatesParams,
  ): Promise<MultiTokenPoolUnsignedTx> {
    return this.#applyMultiTokenPoolSecurityPolicyConfigUpdates.generate(this.chain, opts)
  }

  /**
   * Signs and submits `applySecurityPolicyConfigUpdates` with `opts.wallet`, which sets and removes
   * security policy records, and removes whole security policies. `sender` defaults to the wallet
   * and, when supplied, must equal it, so the gate always runs; the state is re-read right before
   * sending. Use {@link generateUnsignedApplyMultiTokenPoolSecurityPolicyConfigUpdates} for
   * multisig or offline signing.
   *
   * @remarks
   * Records are removed, then policies, then records set, as on chain. A CCV list without
   * `address(0)` drops the default CCVs, refused unless `allowDroppingDefaultCCVs`.
   *
   * Gate: `CONFIG_ROLE`, `POLICY_ROLE` or `SECURITY_ROLE` (`_checkPolicyRoles`).
   *
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), the store would
   * refuse it, `sender` holds none of the gate's roles, a guard refuses the state after the write,
   * or the write reverts when simulated; `context.param` names the field, or for a lane-guard
   * refusal is `guards` (with `context.findings`) or `getChain` / `remoteSide` (with
   * `context.factFailures`), and, for a refusal from the state, the gate or the guards,
   * `context.recordType` is set
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PoolConfigManager (or a
   * multi-token pool with one)
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports an unknown version
   * @throws {@link CCTDataDecodeError} if `eth_simulateV1` disagrees with the projection (an SDK
   * bug)
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved, or the state changed between
   * the build and the send
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to a different chain
   * @throws {@link CCTTxFailedError} if the transaction fails before broadcast or mines without
   * effect
   * @throws {@link CCTTxNotConfirmedError} if it is broadcast but not confirmed in time (do not
   * resubmit before checking the hash)
   * @throws {@link CCIPExecTxRevertedError} if it reverts on chain
   * @example
   * ```typescript
   * const { hash, affectedLanes } = await cct.applyMultiTokenPoolSecurityPolicyConfigUpdates({
   *   poolAddress: '0xMultiTokenPool...',
   *   recordsToSet: [{ policyName: 'hub', remoteChainSelector: 16015286601757825753n, securityConfig: { outboundCCVs: ['0x0000000000000000000000000000000000000000'], inboundCCVs: ['0x0000000000000000000000000000000000000000'], hook: null } }],
   *   wallet,
   *   getChain,
   * })
   * ```
   * @see {@link SolanaTokenManager.schedulePoolGroupCCVs} (Solana)
   */
  applyMultiTokenPoolSecurityPolicyConfigUpdates(
    opts: EVMExecuteParams<ApplyMultiTokenPoolSecurityPolicyConfigUpdatesParams>,
  ): Promise<MultiTokenPoolTransactionResult> {
    return this.#applyMultiTokenPoolSecurityPolicyConfigUpdates.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned `pauseGlobally` transaction, which pauses every lane of the
   * PoolConfigManager.
   *
   * @remarks
   * A pause is the emergency action: it is gated, simulated and sealed, but never judged by a lane
   * rule and reads no remote fact.
   *
   * `sender` is optional (multisig and offline signing): with it the gate is pre-flighted and the
   * write simulated from it; without it each store call is simulated from the PoolConfigManager
   * (`simulatedFrom: 'pcm'`), which checks everything but the role gate.
   *
   * Gate: `DEFAULT_ADMIN_ROLE` or `PAUSER_ROLE`.
   *
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `sender` holds
   * none of the gate's roles, or the write reverts when simulated; `context.param` names the field
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PoolConfigManager (or a
   * multi-token pool with one)
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports an unknown version
   * @throws {@link CCTDataDecodeError} if `eth_simulateV1` disagrees with the projection (an SDK
   * bug)
   * @example
   * ```typescript
   * const unsigned = await cct.generateUnsignedPauseMultiTokenPoolGlobally({
   *   poolAddress: '0xMultiTokenPool...',
   *   sender: '0xSafe...',
   * })
   * // for the proposal reviewer: what it changes, and the state it was judged on
   * console.log(unsigned.affectedLanes, unsigned.goingLive, unsigned.warnings)
   * ```
   * @see {@link SolanaTokenManager.generateUnsignedSetPoolGroupPause} (Solana)
   */
  generateUnsignedPauseMultiTokenPoolGlobally(
    opts: PauseMultiTokenPoolGloballyParams,
  ): Promise<MultiTokenPoolUnsignedTx> {
    return this.#pauseMultiTokenPoolGlobally.generate(this.chain, opts)
  }

  /**
   * Signs and submits `pauseGlobally` with `opts.wallet`, which pauses every lane of the
   * PoolConfigManager. `sender` defaults to the wallet and, when supplied, must equal it, so the
   * gate always runs; the state is re-read right before sending. Use {@link
   * generateUnsignedPauseMultiTokenPoolGlobally} for multisig or offline signing.
   *
   * @remarks
   * A pause is the emergency action: it is gated, simulated and sealed, but never judged by a lane
   * rule and reads no remote fact.
   *
   * Gate: `DEFAULT_ADMIN_ROLE` or `PAUSER_ROLE`.
   *
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `sender` holds
   * none of the gate's roles, or the write reverts when simulated; `context.param` names the field
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PoolConfigManager (or a
   * multi-token pool with one)
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports an unknown version
   * @throws {@link CCTDataDecodeError} if `eth_simulateV1` disagrees with the projection (an SDK
   * bug)
   * @throws {@link CCTStateChangedError} if the state changed between the build and the send
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to a different chain
   * @throws {@link CCTTxFailedError} if the transaction fails before broadcast or mines without
   * effect
   * @throws {@link CCTTxNotConfirmedError} if it is broadcast but not confirmed in time (do not
   * resubmit before checking the hash)
   * @throws {@link CCIPExecTxRevertedError} if it reverts on chain
   * @example
   * ```typescript
   * const { hash, affectedLanes } = await cct.pauseMultiTokenPoolGlobally({
   *   poolAddress: '0xMultiTokenPool...',
   *   wallet,
   * })
   * ```
   * @see {@link SolanaTokenManager.setPoolGroupPause} (Solana)
   */
  pauseMultiTokenPoolGlobally(
    opts: EVMExecuteParams<PauseMultiTokenPoolGloballyParams>,
  ): Promise<MultiTokenPoolTransactionResult> {
    return this.#pauseMultiTokenPoolGlobally.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned `unpauseGlobally` transaction, which lifts the global pause.
   *
   * @remarks
   * An unpause makes lanes live again: each one it reopens is judged by the lane rules, with no
   * attestations (pass `getChain` for the remote sides).
   *
   * `sender` is optional (multisig and offline signing): with it the gate is pre-flighted and the
   * write simulated from it; without it each store call is simulated from the PoolConfigManager
   * (`simulatedFrom: 'pcm'`), which checks everything but the role gate.
   *
   * Gate: `DEFAULT_ADMIN_ROLE` or `UNPAUSER_ROLE`.
   *
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), the store would
   * refuse it, `sender` holds none of the gate's roles, a guard refuses the state after the write,
   * or the write reverts when simulated; `context.param` names the field, or for a lane-guard
   * refusal is `guards` (with `context.findings`) or `getChain` / `remoteSide` (with
   * `context.factFailures`), and, for a refusal from the state, the gate or the guards,
   * `context.recordType` is set
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PoolConfigManager (or a
   * multi-token pool with one)
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports an unknown version
   * @throws {@link CCTDataDecodeError} if `eth_simulateV1` disagrees with the projection (an SDK
   * bug)
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` was given and the state it records
   * has moved
   * @example
   * ```typescript
   * const unsigned = await cct.generateUnsignedUnpauseMultiTokenPoolGlobally({
   *   poolAddress: '0xMultiTokenPool...',
   *   sender: '0xSafe...',
   *   getChain,
   * })
   * // for the proposal reviewer: what it changes, and the state it was judged on
   * console.log(unsigned.affectedLanes, unsigned.goingLive, unsigned.warnings)
   * ```
   * @see {@link SolanaTokenManager.generateUnsignedSetPoolGroupPause} (Solana)
   */
  generateUnsignedUnpauseMultiTokenPoolGlobally(
    opts: UnpauseMultiTokenPoolGloballyParams,
  ): Promise<MultiTokenPoolUnsignedTx> {
    return this.#unpauseMultiTokenPoolGlobally.generate(this.chain, opts)
  }

  /**
   * Signs and submits `unpauseGlobally` with `opts.wallet`, which lifts the global pause. `sender`
   * defaults to the wallet and, when supplied, must equal it, so the gate always runs; the state is
   * re-read right before sending. Use {@link generateUnsignedUnpauseMultiTokenPoolGlobally} for
   * multisig or offline signing.
   *
   * @remarks
   * An unpause makes lanes live again: each one it reopens is judged by the lane rules, with no
   * attestations (pass `getChain` for the remote sides).
   *
   * Gate: `DEFAULT_ADMIN_ROLE` or `UNPAUSER_ROLE`.
   *
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), the store would
   * refuse it, `sender` holds none of the gate's roles, a guard refuses the state after the write,
   * or the write reverts when simulated; `context.param` names the field, or for a lane-guard
   * refusal is `guards` (with `context.findings`) or `getChain` / `remoteSide` (with
   * `context.factFailures`), and, for a refusal from the state, the gate or the guards,
   * `context.recordType` is set
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PoolConfigManager (or a
   * multi-token pool with one)
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports an unknown version
   * @throws {@link CCTDataDecodeError} if `eth_simulateV1` disagrees with the projection (an SDK
   * bug)
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved, or the state changed between
   * the build and the send
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to a different chain
   * @throws {@link CCTTxFailedError} if the transaction fails before broadcast or mines without
   * effect
   * @throws {@link CCTTxNotConfirmedError} if it is broadcast but not confirmed in time (do not
   * resubmit before checking the hash)
   * @throws {@link CCIPExecTxRevertedError} if it reverts on chain
   * @example
   * ```typescript
   * const { hash, affectedLanes } = await cct.unpauseMultiTokenPoolGlobally({
   *   poolAddress: '0xMultiTokenPool...',
   *   wallet,
   *   getChain,
   * })
   * ```
   * @see {@link SolanaTokenManager.setPoolGroupPause} (Solana)
   */
  unpauseMultiTokenPoolGlobally(
    opts: EVMExecuteParams<UnpauseMultiTokenPoolGloballyParams>,
  ): Promise<MultiTokenPoolTransactionResult> {
    return this.#unpauseMultiTokenPoolGlobally.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned `pauseTokens` transaction, which pauses tokens, in one direction or both.
   *
   * @remarks
   * A pause is the emergency action: it is gated, simulated and sealed, but never judged by a lane
   * rule and reads no remote fact. It works before a token is registered.
   *
   * `sender` is optional (multisig and offline signing): with it the gate is pre-flighted and the
   * write simulated from it; without it each store call is simulated from the PoolConfigManager
   * (`simulatedFrom: 'pcm'`), which checks everything but the role gate.
   *
   * Gate: `DEFAULT_ADMIN_ROLE` or `PAUSER_ROLE`.
   *
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `sender` holds
   * none of the gate's roles, or the write reverts when simulated; `context.param` names the field
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PoolConfigManager (or a
   * multi-token pool with one)
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports an unknown version
   * @throws {@link CCTDataDecodeError} if `eth_simulateV1` disagrees with the projection (an SDK
   * bug)
   * @example
   * ```typescript
   * const unsigned = await cct.generateUnsignedPauseMultiTokenPoolTokens({
   *   poolAddress: '0xMultiTokenPool...',
   *   tokenAddresses: ['0xToken...'], direction: 'outbound',
   *   sender: '0xSafe...',
   * })
   * // for the proposal reviewer: what it changes, and the state it was judged on
   * console.log(unsigned.affectedLanes, unsigned.goingLive, unsigned.warnings)
   * ```
   * @see {@link SolanaTokenManager.generateUnsignedSetPoolGroupTokenPause} (Solana)
   */
  generateUnsignedPauseMultiTokenPoolTokens(
    opts: PauseMultiTokenPoolTokensParams,
  ): Promise<MultiTokenPoolUnsignedTx> {
    return this.#pauseMultiTokenPoolTokens.generate(this.chain, opts)
  }

  /**
   * Signs and submits `pauseTokens` with `opts.wallet`, which pauses tokens, in one direction or
   * both. `sender` defaults to the wallet and, when supplied, must equal it, so the gate always
   * runs; the state is re-read right before sending. Use {@link
   * generateUnsignedPauseMultiTokenPoolTokens} for multisig or offline signing.
   *
   * @remarks
   * A pause is the emergency action: it is gated, simulated and sealed, but never judged by a lane
   * rule and reads no remote fact. It works before a token is registered.
   *
   * Gate: `DEFAULT_ADMIN_ROLE` or `PAUSER_ROLE`.
   *
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `sender` holds
   * none of the gate's roles, or the write reverts when simulated; `context.param` names the field
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PoolConfigManager (or a
   * multi-token pool with one)
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports an unknown version
   * @throws {@link CCTDataDecodeError} if `eth_simulateV1` disagrees with the projection (an SDK
   * bug)
   * @throws {@link CCTStateChangedError} if the state changed between the build and the send
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to a different chain
   * @throws {@link CCTTxFailedError} if the transaction fails before broadcast or mines without
   * effect
   * @throws {@link CCTTxNotConfirmedError} if it is broadcast but not confirmed in time (do not
   * resubmit before checking the hash)
   * @throws {@link CCIPExecTxRevertedError} if it reverts on chain
   * @example
   * ```typescript
   * const { hash, affectedLanes } = await cct.pauseMultiTokenPoolTokens({
   *   poolAddress: '0xMultiTokenPool...',
   *   tokenAddresses: ['0xToken...'], direction: 'outbound',
   *   wallet,
   * })
   * ```
   * @see {@link SolanaTokenManager.setPoolGroupTokenPause} (Solana)
   */
  pauseMultiTokenPoolTokens(
    opts: EVMExecuteParams<PauseMultiTokenPoolTokensParams>,
  ): Promise<MultiTokenPoolTransactionResult> {
    return this.#pauseMultiTokenPoolTokens.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned `unpauseTokens` transaction, which lifts token pauses, in one direction or
   * both.
   *
   * @remarks
   * An unpause makes lanes live again: each one it reopens is judged by the lane rules, with no
   * attestations (pass `getChain` for the remote sides).
   *
   * `sender` is optional (multisig and offline signing): with it the gate is pre-flighted and the
   * write simulated from it; without it each store call is simulated from the PoolConfigManager
   * (`simulatedFrom: 'pcm'`), which checks everything but the role gate.
   *
   * Gate: `DEFAULT_ADMIN_ROLE` or `UNPAUSER_ROLE`.
   *
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), the store would
   * refuse it, `sender` holds none of the gate's roles, a guard refuses the state after the write,
   * or the write reverts when simulated; `context.param` names the field, or for a lane-guard
   * refusal is `guards` (with `context.findings`) or `getChain` / `remoteSide` (with
   * `context.factFailures`), and, for a refusal from the state, the gate or the guards,
   * `context.recordType` is set
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PoolConfigManager (or a
   * multi-token pool with one)
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports an unknown version
   * @throws {@link CCTDataDecodeError} if `eth_simulateV1` disagrees with the projection (an SDK
   * bug)
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` was given and the state it records
   * has moved
   * @example
   * ```typescript
   * const unsigned = await cct.generateUnsignedUnpauseMultiTokenPoolTokens({
   *   poolAddress: '0xMultiTokenPool...',
   *   tokenAddresses: ['0xToken...'], direction: 'outbound',
   *   sender: '0xSafe...',
   *   getChain,
   * })
   * // for the proposal reviewer: what it changes, and the state it was judged on
   * console.log(unsigned.affectedLanes, unsigned.goingLive, unsigned.warnings)
   * ```
   * @see {@link SolanaTokenManager.generateUnsignedSetPoolGroupTokenPause} (Solana)
   */
  generateUnsignedUnpauseMultiTokenPoolTokens(
    opts: UnpauseMultiTokenPoolTokensParams,
  ): Promise<MultiTokenPoolUnsignedTx> {
    return this.#unpauseMultiTokenPoolTokens.generate(this.chain, opts)
  }

  /**
   * Signs and submits `unpauseTokens` with `opts.wallet`, which lifts token pauses, in one
   * direction or both. `sender` defaults to the wallet and, when supplied, must equal it, so the
   * gate always runs; the state is re-read right before sending. Use {@link
   * generateUnsignedUnpauseMultiTokenPoolTokens} for multisig or offline signing.
   *
   * @remarks
   * An unpause makes lanes live again: each one it reopens is judged by the lane rules, with no
   * attestations (pass `getChain` for the remote sides).
   *
   * Gate: `DEFAULT_ADMIN_ROLE` or `UNPAUSER_ROLE`.
   *
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), the store would
   * refuse it, `sender` holds none of the gate's roles, a guard refuses the state after the write,
   * or the write reverts when simulated; `context.param` names the field, or for a lane-guard
   * refusal is `guards` (with `context.findings`) or `getChain` / `remoteSide` (with
   * `context.factFailures`), and, for a refusal from the state, the gate or the guards,
   * `context.recordType` is set
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PoolConfigManager (or a
   * multi-token pool with one)
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports an unknown version
   * @throws {@link CCTDataDecodeError} if `eth_simulateV1` disagrees with the projection (an SDK
   * bug)
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved, or the state changed between
   * the build and the send
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to a different chain
   * @throws {@link CCTTxFailedError} if the transaction fails before broadcast or mines without
   * effect
   * @throws {@link CCTTxNotConfirmedError} if it is broadcast but not confirmed in time (do not
   * resubmit before checking the hash)
   * @throws {@link CCIPExecTxRevertedError} if it reverts on chain
   * @example
   * ```typescript
   * const { hash, affectedLanes } = await cct.unpauseMultiTokenPoolTokens({
   *   poolAddress: '0xMultiTokenPool...',
   *   tokenAddresses: ['0xToken...'], direction: 'outbound',
   *   wallet,
   *   getChain,
   * })
   * ```
   * @see {@link SolanaTokenManager.setPoolGroupTokenPause} (Solana)
   */
  unpauseMultiTokenPoolTokens(
    opts: EVMExecuteParams<UnpauseMultiTokenPoolTokensParams>,
  ): Promise<MultiTokenPoolTransactionResult> {
    return this.#unpauseMultiTokenPoolTokens.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned `pauseChains` transaction, which pauses remote chains for every token, in
   * one direction or both.
   *
   * @remarks
   * A pause is the emergency action: it is gated, simulated and sealed, but never judged by a lane
   * rule and reads no remote fact.
   *
   * `sender` is optional (multisig and offline signing): with it the gate is pre-flighted and the
   * write simulated from it; without it each store call is simulated from the PoolConfigManager
   * (`simulatedFrom: 'pcm'`), which checks everything but the role gate.
   *
   * Gate: `DEFAULT_ADMIN_ROLE` or `PAUSER_ROLE`.
   *
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `sender` holds
   * none of the gate's roles, or the write reverts when simulated; `context.param` names the field
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PoolConfigManager (or a
   * multi-token pool with one)
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports an unknown version
   * @throws {@link CCTDataDecodeError} if `eth_simulateV1` disagrees with the projection (an SDK
   * bug)
   * @example
   * ```typescript
   * const unsigned = await cct.generateUnsignedPauseMultiTokenPoolChains({
   *   poolAddress: '0xMultiTokenPool...',
   *   remoteChainSelectors: [16015286601757825753n], direction: 'both',
   *   sender: '0xSafe...',
   * })
   * // for the proposal reviewer: what it changes, and the state it was judged on
   * console.log(unsigned.affectedLanes, unsigned.goingLive, unsigned.warnings)
   * ```
   * @see {@link SolanaTokenManager.generateUnsignedSetPoolGroupChainPause} (Solana)
   */
  generateUnsignedPauseMultiTokenPoolChains(
    opts: PauseMultiTokenPoolChainsParams,
  ): Promise<MultiTokenPoolUnsignedTx> {
    return this.#pauseMultiTokenPoolChains.generate(this.chain, opts)
  }

  /**
   * Signs and submits `pauseChains` with `opts.wallet`, which pauses remote chains for every token,
   * in one direction or both. `sender` defaults to the wallet and, when supplied, must equal it, so
   * the gate always runs; the state is re-read right before sending. Use {@link
   * generateUnsignedPauseMultiTokenPoolChains} for multisig or offline signing.
   *
   * @remarks
   * A pause is the emergency action: it is gated, simulated and sealed, but never judged by a lane
   * rule and reads no remote fact.
   *
   * Gate: `DEFAULT_ADMIN_ROLE` or `PAUSER_ROLE`.
   *
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `sender` holds
   * none of the gate's roles, or the write reverts when simulated; `context.param` names the field
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PoolConfigManager (or a
   * multi-token pool with one)
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports an unknown version
   * @throws {@link CCTDataDecodeError} if `eth_simulateV1` disagrees with the projection (an SDK
   * bug)
   * @throws {@link CCTStateChangedError} if the state changed between the build and the send
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to a different chain
   * @throws {@link CCTTxFailedError} if the transaction fails before broadcast or mines without
   * effect
   * @throws {@link CCTTxNotConfirmedError} if it is broadcast but not confirmed in time (do not
   * resubmit before checking the hash)
   * @throws {@link CCIPExecTxRevertedError} if it reverts on chain
   * @example
   * ```typescript
   * const { hash, affectedLanes } = await cct.pauseMultiTokenPoolChains({
   *   poolAddress: '0xMultiTokenPool...',
   *   remoteChainSelectors: [16015286601757825753n], direction: 'both',
   *   wallet,
   * })
   * ```
   * @see {@link SolanaTokenManager.setPoolGroupChainPause} (Solana)
   */
  pauseMultiTokenPoolChains(
    opts: EVMExecuteParams<PauseMultiTokenPoolChainsParams>,
  ): Promise<MultiTokenPoolTransactionResult> {
    return this.#pauseMultiTokenPoolChains.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned `unpauseChains` transaction, which lifts chain pauses, in one direction or
   * both.
   *
   * @remarks
   * An unpause makes lanes live again: each one it reopens is judged by the lane rules, with no
   * attestations (pass `getChain` for the remote sides).
   *
   * `sender` is optional (multisig and offline signing): with it the gate is pre-flighted and the
   * write simulated from it; without it each store call is simulated from the PoolConfigManager
   * (`simulatedFrom: 'pcm'`), which checks everything but the role gate.
   *
   * Gate: `DEFAULT_ADMIN_ROLE` or `UNPAUSER_ROLE`.
   *
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), the store would
   * refuse it, `sender` holds none of the gate's roles, a guard refuses the state after the write,
   * or the write reverts when simulated; `context.param` names the field, or for a lane-guard
   * refusal is `guards` (with `context.findings`) or `getChain` / `remoteSide` (with
   * `context.factFailures`), and, for a refusal from the state, the gate or the guards,
   * `context.recordType` is set
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PoolConfigManager (or a
   * multi-token pool with one)
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports an unknown version
   * @throws {@link CCTDataDecodeError} if `eth_simulateV1` disagrees with the projection (an SDK
   * bug)
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` was given and the state it records
   * has moved
   * @example
   * ```typescript
   * const unsigned = await cct.generateUnsignedUnpauseMultiTokenPoolChains({
   *   poolAddress: '0xMultiTokenPool...',
   *   remoteChainSelectors: [16015286601757825753n], direction: 'both',
   *   sender: '0xSafe...',
   *   getChain,
   * })
   * // for the proposal reviewer: what it changes, and the state it was judged on
   * console.log(unsigned.affectedLanes, unsigned.goingLive, unsigned.warnings)
   * ```
   * @see {@link SolanaTokenManager.generateUnsignedSetPoolGroupChainPause} (Solana)
   */
  generateUnsignedUnpauseMultiTokenPoolChains(
    opts: UnpauseMultiTokenPoolChainsParams,
  ): Promise<MultiTokenPoolUnsignedTx> {
    return this.#unpauseMultiTokenPoolChains.generate(this.chain, opts)
  }

  /**
   * Signs and submits `unpauseChains` with `opts.wallet`, which lifts chain pauses, in one
   * direction or both. `sender` defaults to the wallet and, when supplied, must equal it, so the
   * gate always runs; the state is re-read right before sending. Use {@link
   * generateUnsignedUnpauseMultiTokenPoolChains} for multisig or offline signing.
   *
   * @remarks
   * An unpause makes lanes live again: each one it reopens is judged by the lane rules, with no
   * attestations (pass `getChain` for the remote sides).
   *
   * Gate: `DEFAULT_ADMIN_ROLE` or `UNPAUSER_ROLE`.
   *
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), the store would
   * refuse it, `sender` holds none of the gate's roles, a guard refuses the state after the write,
   * or the write reverts when simulated; `context.param` names the field, or for a lane-guard
   * refusal is `guards` (with `context.findings`) or `getChain` / `remoteSide` (with
   * `context.factFailures`), and, for a refusal from the state, the gate or the guards,
   * `context.recordType` is set
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PoolConfigManager (or a
   * multi-token pool with one)
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports an unknown version
   * @throws {@link CCTDataDecodeError} if `eth_simulateV1` disagrees with the projection (an SDK
   * bug)
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved, or the state changed between
   * the build and the send
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to a different chain
   * @throws {@link CCTTxFailedError} if the transaction fails before broadcast or mines without
   * effect
   * @throws {@link CCTTxNotConfirmedError} if it is broadcast but not confirmed in time (do not
   * resubmit before checking the hash)
   * @throws {@link CCIPExecTxRevertedError} if it reverts on chain
   * @example
   * ```typescript
   * const { hash, affectedLanes } = await cct.unpauseMultiTokenPoolChains({
   *   poolAddress: '0xMultiTokenPool...',
   *   remoteChainSelectors: [16015286601757825753n], direction: 'both',
   *   wallet,
   *   getChain,
   * })
   * ```
   * @see {@link SolanaTokenManager.setPoolGroupChainPause} (Solana)
   */
  unpauseMultiTokenPoolChains(
    opts: EVMExecuteParams<UnpauseMultiTokenPoolChainsParams>,
  ): Promise<MultiTokenPoolTransactionResult> {
    return this.#unpauseMultiTokenPoolChains.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned `applyInlineRateLimitConfigUpdates` transaction, which stops single lanes:
   * writes an inline rate limit record whose buckets for the direction are stopped (enabled, no
   * capacity, no rate).
   *
   * @remarks
   * The EVM contracts have no lane pause. The other buckets are copied from the lane's resolved
   * values, so only the stopped direction changes; the lane leaves its rate limit policy until
   * {@link generateUnsignedLiftMultiTokenPoolLaneStops}. The returned `snapshot` records the record
   * it replaced (or that there was none) and the buckets it copied: keep it to `restore` the lane.
   * A stop only tightens, so it is never refused by a lane rule and reads no remote fact.
   *
   * An inline record holds all four buckets, so the direction not stopped is pinned to its values
   * at the build block until the lift: policy edits no longer reach the stopped lane, an emergency
   * clamp of the policy included. On a policy lane, stop `'both'` in an incident. A pending
   * (unsigned) stop is bound to those copied values: if they move before it executes,
   * `checkMultiTokenPoolSnapshot` reports it stale (and the signed path refuses it).
   *
   * `sender` is optional (multisig and offline signing): with it the gate is pre-flighted and the
   * write simulated from it; without it each store call is simulated from the PoolConfigManager
   * (`simulatedFrom: 'pcm'`), which checks everything but the role gate.
   *
   * Gate: `CONFIG_ROLE`, `TOKEN_MANAGER_ROLE` or `RATE_LIMIT_ROLE` (`_checkTokenRoles`).
   *
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), a token is not
   * registered, a lane resolves no rate limit (no connection, or no rate limit record), a lane is
   * already stopped in the direction, `sender` holds none of the gate's roles, or the write reverts
   * when simulated; `context.param` names the field, and `context.recordType` is `'rateLimit'`
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PoolConfigManager (or a
   * multi-token pool with one)
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports an unknown version
   * @throws {@link CCTDataDecodeError} if `eth_simulateV1` disagrees with the projection (an SDK
   * bug)
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` was given and the state it records
   * has moved
   * @example
   * ```typescript
   * const unsigned = await cct.generateUnsignedStopMultiTokenPoolLanes({
   *   poolAddress: '0xMultiTokenPool...',
   *   lanes: [{ tokenAddress: '0xToken...', remoteChainSelector: 16015286601757825753n }], direction: 'outbound',
   *   sender: '0xSafe...',
   * })
   * // for the proposal reviewer: what it changes, and the state it was judged on
   * console.log(unsigned.affectedLanes, unsigned.goingLive, unsigned.warnings)
   * ```
   * @see {@link SolanaTokenManager.generateUnsignedSetPoolGroupLanePause} (Solana; shape differs)
   */
  generateUnsignedStopMultiTokenPoolLanes(
    opts: StopMultiTokenPoolLanesParams,
  ): Promise<MultiTokenPoolUnsignedTx> {
    return this.#stopMultiTokenPoolLanes.generate(this.chain, opts)
  }

  /**
   * Signs and submits `applyInlineRateLimitConfigUpdates` with `opts.wallet`, which stops single
   * lanes: writes an inline rate limit record whose buckets for the direction are stopped (enabled,
   * no capacity, no rate). `sender` defaults to the wallet and, when supplied, must equal it, so
   * the gate always runs; the state is re-read right before sending. Use {@link
   * generateUnsignedStopMultiTokenPoolLanes} for multisig or offline signing.
   *
   * @remarks
   * The EVM contracts have no lane pause. The other buckets are copied from the lane's resolved
   * values, so only the stopped direction changes; the lane leaves its rate limit policy until
   * {@link generateUnsignedLiftMultiTokenPoolLaneStops}. The returned `snapshot` records the record
   * it replaced (or that there was none) and the buckets it copied: keep it to `restore` the lane.
   * A stop only tightens, so it is never refused by a lane rule and reads no remote fact.
   *
   * An inline record holds all four buckets, so the direction not stopped is pinned to its values
   * at the build block until the lift: policy edits no longer reach the stopped lane, an emergency
   * clamp of the policy included. On a policy lane, stop `'both'` in an incident. A pending
   * (unsigned) stop is bound to those copied values: if they move before it executes,
   * `checkMultiTokenPoolSnapshot` reports it stale (and the signed path refuses it).
   *
   * Gate: `CONFIG_ROLE`, `TOKEN_MANAGER_ROLE` or `RATE_LIMIT_ROLE` (`_checkTokenRoles`).
   *
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), a token is not
   * registered, a lane resolves no rate limit (no connection, or no rate limit record), a lane is
   * already stopped in the direction, `sender` holds none of the gate's roles, or the write reverts
   * when simulated; `context.param` names the field, and `context.recordType` is `'rateLimit'`
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PoolConfigManager (or a
   * multi-token pool with one)
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports an unknown version
   * @throws {@link CCTDataDecodeError} if `eth_simulateV1` disagrees with the projection (an SDK
   * bug)
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved, or the state changed between
   * the build and the send
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to a different chain
   * @throws {@link CCTTxFailedError} if the transaction fails before broadcast or mines without
   * effect
   * @throws {@link CCTTxNotConfirmedError} if it is broadcast but not confirmed in time (do not
   * resubmit before checking the hash)
   * @throws {@link CCIPExecTxRevertedError} if it reverts on chain
   * @example
   * ```typescript
   * const { hash, affectedLanes } = await cct.stopMultiTokenPoolLanes({
   *   poolAddress: '0xMultiTokenPool...',
   *   lanes: [{ tokenAddress: '0xToken...', remoteChainSelector: 16015286601757825753n }], direction: 'outbound',
   *   wallet,
   * })
   * ```
   * @see {@link SolanaTokenManager.setPoolGroupLanePause} (Solana; shape differs)
   */
  stopMultiTokenPoolLanes(
    opts: EVMExecuteParams<StopMultiTokenPoolLanesParams>,
  ): Promise<MultiTokenPoolTransactionResult> {
    return this.#stopMultiTokenPoolLanes.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned `applyInlineRateLimitConfigUpdates` transaction, which lifts lane stops:
   * removes the inline record a stop created, or restores the buckets it replaced.
   *
   * @remarks
   * With `restore` (the stop's snapshot, verified by its hash) the record the stop replaced comes
   * back, refused if the stopped record changed since; a lane that was on a policy goes back to the
   * policy as it is now. Without `restore` the lift restores from chain state (the inline record is
   * removed when the token has a rate limit policy, else `rateLimits` is required) and **cannot
   * tell whose stop it lifts**: another operator's or an incident's stop is lifted too, so planners
   * use `restore`. It never touches a direction outside `direction`: from `rateLimits` only the
   * lifted direction's buckets are taken, and a lane also stopped in the other direction is refused
   * on the policy path. Each lane the lift makes live is judged, with no attestations (pass
   * `getChain` for the remote sides). A restore is exact in configuration, not in tokens: writing a
   * bucket's config refills it to capacity, so a drained bucket the stop held comes back full.
   *
   * `sender` is optional (multisig and offline signing): with it the gate is pre-flighted and the
   * write simulated from it; without it each store call is simulated from the PoolConfigManager
   * (`simulatedFrom: 'pcm'`), which checks everything but the role gate.
   *
   * Gate: `CONFIG_ROLE`, `TOKEN_MANAGER_ROLE` or `RATE_LIMIT_ROLE` (`_checkTokenRoles`).
   *
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `restore` is not
   * an untouched stop snapshot of these lanes on this pool (`restore`, `restore.hash`), a lane is
   * not stopped in the direction, its stopped record changed since the stop, a lift from chain
   * state would also lift the other direction's stop, a token with no rate limit policy is given no
   * `rateLimits`, `sender` holds none of the gate's roles, a lane guard refuses a lane the lift
   * loosens (`guards` with `context.findings`, or `getChain` / `remoteSide` with
   * `context.factFailures`), or the write reverts when simulated; `context.recordType` is
   * `'rateLimit'`
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PoolConfigManager (or a
   * multi-token pool with one)
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports an unknown version
   * @throws {@link CCTDataDecodeError} if `eth_simulateV1` disagrees with the projection (an SDK
   * bug)
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` was given and the state it records
   * has moved
   * @example
   * ```typescript
   * // the stop's snapshot, kept with the stop proposal
   * const stop = await cct.generateUnsignedStopMultiTokenPoolLanes({
   *   poolAddress: '0xMultiTokenPool...',
   *   lanes: [{ tokenAddress: '0xToken...', remoteChainSelector: 16015286601757825753n }],
   *   direction: 'outbound',
   * })
   * const unsigned = await cct.generateUnsignedLiftMultiTokenPoolLaneStops({
   *   poolAddress: '0xMultiTokenPool...',
   *   lanes: [{ tokenAddress: '0xToken...', remoteChainSelector: 16015286601757825753n }], direction: 'outbound', restore: stop.snapshot,
   *   sender: '0xSafe...',
   *   getChain,
   * })
   * // for the proposal reviewer: what it changes, and the state it was judged on
   * console.log(unsigned.affectedLanes, unsigned.goingLive, unsigned.warnings)
   * ```
   * @see {@link SolanaTokenManager.generateUnsignedSetPoolGroupLanePause} (Solana; shape differs)
   */
  generateUnsignedLiftMultiTokenPoolLaneStops(
    opts: LiftMultiTokenPoolLaneStopsParams,
  ): Promise<MultiTokenPoolUnsignedTx> {
    return this.#liftMultiTokenPoolLaneStops.generate(this.chain, opts)
  }

  /**
   * Signs and submits `applyInlineRateLimitConfigUpdates` with `opts.wallet`, which lifts lane
   * stops: removes the inline record a stop created, or restores the buckets it replaced. `sender`
   * defaults to the wallet and, when supplied, must equal it, so the gate always runs; the state is
   * re-read right before sending. Use {@link generateUnsignedLiftMultiTokenPoolLaneStops} for
   * multisig or offline signing.
   *
   * @remarks
   * With `restore` (the stop's snapshot, verified by its hash) the record the stop replaced comes
   * back, refused if the stopped record changed since; a lane that was on a policy goes back to the
   * policy as it is now. Without `restore` the lift restores from chain state (the inline record is
   * removed when the token has a rate limit policy, else `rateLimits` is required) and **cannot
   * tell whose stop it lifts**: another operator's or an incident's stop is lifted too, so planners
   * use `restore`. It never touches a direction outside `direction`: from `rateLimits` only the
   * lifted direction's buckets are taken, and a lane also stopped in the other direction is refused
   * on the policy path. Each lane the lift makes live is judged, with no attestations (pass
   * `getChain` for the remote sides). A restore is exact in configuration, not in tokens: writing a
   * bucket's config refills it to capacity, so a drained bucket the stop held comes back full.
   *
   * Gate: `CONFIG_ROLE`, `TOKEN_MANAGER_ROLE` or `RATE_LIMIT_ROLE` (`_checkTokenRoles`).
   *
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `restore` is not
   * an untouched stop snapshot of these lanes on this pool (`restore`, `restore.hash`), a lane is
   * not stopped in the direction, its stopped record changed since the stop, a lift from chain
   * state would also lift the other direction's stop, a token with no rate limit policy is given no
   * `rateLimits`, `sender` holds none of the gate's roles, a lane guard refuses a lane the lift
   * loosens (`guards` with `context.findings`, or `getChain` / `remoteSide` with
   * `context.factFailures`), or the write reverts when simulated; `context.recordType` is
   * `'rateLimit'`
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PoolConfigManager (or a
   * multi-token pool with one)
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports an unknown version
   * @throws {@link CCTDataDecodeError} if `eth_simulateV1` disagrees with the projection (an SDK
   * bug)
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved, or the state changed between
   * the build and the send
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to a different chain
   * @throws {@link CCTTxFailedError} if the transaction fails before broadcast or mines without
   * effect
   * @throws {@link CCTTxNotConfirmedError} if it is broadcast but not confirmed in time (do not
   * resubmit before checking the hash)
   * @throws {@link CCIPExecTxRevertedError} if it reverts on chain
   * @example
   * ```typescript
   * // the stop's snapshot, kept with the stop proposal
   * const stop = await cct.generateUnsignedStopMultiTokenPoolLanes({
   *   poolAddress: '0xMultiTokenPool...',
   *   lanes: [{ tokenAddress: '0xToken...', remoteChainSelector: 16015286601757825753n }],
   *   direction: 'outbound',
   * })
   * const { hash, affectedLanes } = await cct.liftMultiTokenPoolLaneStops({
   *   poolAddress: '0xMultiTokenPool...',
   *   lanes: [{ tokenAddress: '0xToken...', remoteChainSelector: 16015286601757825753n }], direction: 'outbound', restore: stop.snapshot,
   *   wallet,
   *   getChain,
   * })
   * ```
   * @see {@link SolanaTokenManager.setPoolGroupLanePause} (Solana; shape differs)
   */
  liftMultiTokenPoolLaneStops(
    opts: EVMExecuteParams<LiftMultiTokenPoolLaneStopsParams>,
  ): Promise<MultiTokenPoolTransactionResult> {
    return this.#liftMultiTokenPoolLaneStops.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned `grantRole` transaction, which grants a PoolConfigManager role.
   *
   * @remarks
   * `DEFAULT_ADMIN_ROLE` moves only by the two-step admin transfer. As main's token role ops,
   * granting a role the account already holds is refused (it changes nothing).
   *
   * `sender` is optional (multisig and offline signing): with it the gate is pre-flighted and the
   * write simulated from it; without it the write is not simulated (`simulatedFrom: 'none'`), since
   * it calls no store the PoolConfigManager could be simulated against.
   *
   * Gate: `DEFAULT_ADMIN_ROLE`.
   *
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), the
   * PoolConfigManager's state refuses it (`reason` names the fix), `sender` lacks the gate, or the
   * write reverts when simulated from `sender`; `context.param` names the field
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PoolConfigManager (or a
   * multi-token pool with one)
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports an unknown version
   * @throws {@link CCTDataDecodeError} if `eth_simulateV1` disagrees with the projection (an SDK
   * bug)
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` was given and the state it records
   * has moved
   * @example
   * ```typescript
   * const unsigned = await cct.generateUnsignedGrantMultiTokenPoolRole({
   *   poolAddress: '0xMultiTokenPool...',
   *   role: 'RATE_LIMIT_ROLE', account: '0xOperator...',
   *   sender: '0xSafe...',
   * })
   * // for the proposal reviewer: re-check it on current state before signing
   * const { ok, changed } = await cct.checkMultiTokenPoolSnapshot({
   *   snapshot: unsigned.snapshot,
   *   transaction: unsigned,
   *   sender: '0xSafe...',
   * })
   * ```
   * @see {@link SolanaTokenManager.generateUnsignedGrantPoolGroupRole} (Solana)
   */
  generateUnsignedGrantMultiTokenPoolRole(
    opts: GrantMultiTokenPoolRoleParams,
  ): Promise<MultiTokenPoolUnsignedTx> {
    return this.#grantMultiTokenPoolRole.generate(this.chain, opts)
  }

  /**
   * Signs and submits `grantRole` with `opts.wallet`, which grants a PoolConfigManager role.
   * `sender` defaults to the wallet and, when supplied, must equal it, so the gate always runs; the
   * state is re-read right before sending. Use {@link generateUnsignedGrantMultiTokenPoolRole} for
   * multisig or offline signing.
   *
   * @remarks
   * `DEFAULT_ADMIN_ROLE` moves only by the two-step admin transfer. As main's token role ops,
   * granting a role the account already holds is refused (it changes nothing).
   *
   * Gate: `DEFAULT_ADMIN_ROLE`.
   *
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), the
   * PoolConfigManager's state refuses it (`reason` names the fix), `sender` lacks the gate, or the
   * write reverts when simulated from `sender`; `context.param` names the field
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PoolConfigManager (or a
   * multi-token pool with one)
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports an unknown version
   * @throws {@link CCTDataDecodeError} if `eth_simulateV1` disagrees with the projection (an SDK
   * bug)
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved, or the state changed between
   * the build and the send
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to a different chain
   * @throws {@link CCTTxFailedError} if the transaction fails before broadcast or mines without
   * effect
   * @throws {@link CCTTxNotConfirmedError} if it is broadcast but not confirmed in time (do not
   * resubmit before checking the hash)
   * @throws {@link CCIPExecTxRevertedError} if it reverts on chain
   * @example
   * ```typescript
   * const { hash, blockNumber } = await cct.grantMultiTokenPoolRole({
   *   poolAddress: '0xMultiTokenPool...',
   *   role: 'RATE_LIMIT_ROLE', account: '0xOperator...',
   *   wallet,
   * })
   * ```
   * @see {@link SolanaTokenManager.grantPoolGroupRole} (Solana)
   */
  grantMultiTokenPoolRole(
    opts: EVMExecuteParams<GrantMultiTokenPoolRoleParams>,
  ): Promise<MultiTokenPoolTransactionResult> {
    return this.#grantMultiTokenPoolRole.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned `revokeRole` transaction, which revokes a PoolConfigManager role.
   *
   * @remarks
   * Revoking a role the account does not hold is refused (it changes nothing).
   *
   * `sender` is optional (multisig and offline signing): with it the gate is pre-flighted and the
   * write simulated from it; without it the write is not simulated (`simulatedFrom: 'none'`), since
   * it calls no store the PoolConfigManager could be simulated against.
   *
   * Gate: `DEFAULT_ADMIN_ROLE`.
   *
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), the
   * PoolConfigManager's state refuses it (`reason` names the fix), `sender` lacks the gate, or the
   * write reverts when simulated from `sender`; `context.param` names the field
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PoolConfigManager (or a
   * multi-token pool with one)
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports an unknown version
   * @throws {@link CCTDataDecodeError} if `eth_simulateV1` disagrees with the projection (an SDK
   * bug)
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` was given and the state it records
   * has moved
   * @example
   * ```typescript
   * const unsigned = await cct.generateUnsignedRevokeMultiTokenPoolRole({
   *   poolAddress: '0xMultiTokenPool...',
   *   role: 'RATE_LIMIT_ROLE', account: '0xOperator...',
   *   sender: '0xSafe...',
   * })
   * // for the proposal reviewer: re-check it on current state before signing
   * const { ok, changed } = await cct.checkMultiTokenPoolSnapshot({
   *   snapshot: unsigned.snapshot,
   *   transaction: unsigned,
   *   sender: '0xSafe...',
   * })
   * ```
   * @see {@link SolanaTokenManager.generateUnsignedRevokePoolGroupRole} (Solana)
   */
  generateUnsignedRevokeMultiTokenPoolRole(
    opts: RevokeMultiTokenPoolRoleParams,
  ): Promise<MultiTokenPoolUnsignedTx> {
    return this.#revokeMultiTokenPoolRole.generate(this.chain, opts)
  }

  /**
   * Signs and submits `revokeRole` with `opts.wallet`, which revokes a PoolConfigManager role.
   * `sender` defaults to the wallet and, when supplied, must equal it, so the gate always runs; the
   * state is re-read right before sending. Use {@link generateUnsignedRevokeMultiTokenPoolRole} for
   * multisig or offline signing.
   *
   * @remarks
   * Revoking a role the account does not hold is refused (it changes nothing).
   *
   * Gate: `DEFAULT_ADMIN_ROLE`.
   *
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), the
   * PoolConfigManager's state refuses it (`reason` names the fix), `sender` lacks the gate, or the
   * write reverts when simulated from `sender`; `context.param` names the field
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PoolConfigManager (or a
   * multi-token pool with one)
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports an unknown version
   * @throws {@link CCTDataDecodeError} if `eth_simulateV1` disagrees with the projection (an SDK
   * bug)
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved, or the state changed between
   * the build and the send
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to a different chain
   * @throws {@link CCTTxFailedError} if the transaction fails before broadcast or mines without
   * effect
   * @throws {@link CCTTxNotConfirmedError} if it is broadcast but not confirmed in time (do not
   * resubmit before checking the hash)
   * @throws {@link CCIPExecTxRevertedError} if it reverts on chain
   * @example
   * ```typescript
   * const { hash, blockNumber } = await cct.revokeMultiTokenPoolRole({
   *   poolAddress: '0xMultiTokenPool...',
   *   role: 'RATE_LIMIT_ROLE', account: '0xOperator...',
   *   wallet,
   * })
   * ```
   * @see {@link SolanaTokenManager.revokePoolGroupRole} (Solana)
   */
  revokeMultiTokenPoolRole(
    opts: EVMExecuteParams<RevokeMultiTokenPoolRoleParams>,
  ): Promise<MultiTokenPoolTransactionResult> {
    return this.#revokeMultiTokenPoolRole.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned `renounceRole` transaction, which drops one of `sender`'s own roles.
   *
   * @remarks
   * `sender` is required: OpenZeppelin checks `callerConfirmation == msg.sender`. For the default
   * admin use {@link generateUnsignedRenounceMultiTokenPoolDefaultAdmin}.
   *
   * Gate: the role's holder.
   *
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), the
   * PoolConfigManager's state refuses it (`reason` names the fix), `sender` lacks the gate, or the
   * write reverts when simulated from `sender`; `context.param` names the field
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PoolConfigManager (or a
   * multi-token pool with one)
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports an unknown version
   * @throws {@link CCTDataDecodeError} if `eth_simulateV1` disagrees with the projection (an SDK
   * bug)
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` was given and the state it records
   * has moved
   * @example
   * ```typescript
   * const unsigned = await cct.generateUnsignedRenounceMultiTokenPoolRole({
   *   poolAddress: '0xMultiTokenPool...',
   *   role: 'PAUSER_ROLE',
   *   sender: '0xSafe...',
   * })
   * // for the proposal reviewer: re-check it on current state before signing
   * const { ok, changed } = await cct.checkMultiTokenPoolSnapshot({
   *   snapshot: unsigned.snapshot,
   *   transaction: unsigned,
   *   sender: '0xSafe...',
   * })
   * ```
   * @see {@link SolanaTokenManager.generateUnsignedRenouncePoolGroupRole} (Solana)
   */
  generateUnsignedRenounceMultiTokenPoolRole(
    opts: RenounceMultiTokenPoolRoleParams,
  ): Promise<MultiTokenPoolUnsignedTx> {
    return this.#renounceMultiTokenPoolRole.generate(this.chain, opts)
  }

  /**
   * Signs and submits `renounceRole` with `opts.wallet`, which drops one of `sender`'s own roles.
   * `sender` defaults to the wallet and, when supplied, must equal it, so the gate always runs; the
   * state is re-read right before sending. Use {@link generateUnsignedRenounceMultiTokenPoolRole}
   * for multisig or offline signing.
   *
   * @remarks
   * `sender` is required: OpenZeppelin checks `callerConfirmation == msg.sender`. For the default
   * admin use {@link generateUnsignedRenounceMultiTokenPoolDefaultAdmin}.
   *
   * Gate: the role's holder.
   *
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), the
   * PoolConfigManager's state refuses it (`reason` names the fix), `sender` lacks the gate, or the
   * write reverts when simulated from `sender`; `context.param` names the field
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PoolConfigManager (or a
   * multi-token pool with one)
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports an unknown version
   * @throws {@link CCTDataDecodeError} if `eth_simulateV1` disagrees with the projection (an SDK
   * bug)
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved, or the state changed between
   * the build and the send
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to a different chain
   * @throws {@link CCTTxFailedError} if the transaction fails before broadcast or mines without
   * effect
   * @throws {@link CCTTxNotConfirmedError} if it is broadcast but not confirmed in time (do not
   * resubmit before checking the hash)
   * @throws {@link CCIPExecTxRevertedError} if it reverts on chain
   * @example
   * ```typescript
   * const { hash, blockNumber } = await cct.renounceMultiTokenPoolRole({
   *   poolAddress: '0xMultiTokenPool...',
   *   role: 'PAUSER_ROLE',
   *   sender: '0xPauser...',
   *   wallet,
   * })
   * ```
   * @see {@link SolanaTokenManager.renouncePoolGroupRole} (Solana)
   */
  renounceMultiTokenPoolRole(
    opts: EVMExecuteParams<RenounceMultiTokenPoolRoleParams>,
  ): Promise<MultiTokenPoolTransactionResult> {
    return this.#renounceMultiTokenPoolRole.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned `renounceRole` transaction, which gives up the default admin for good.
   *
   * @remarks
   * Refused unless `confirmPermanentFreeze` is `true`, `sender` is the default admin, and a
   * renounce is scheduled ({@link generateUnsignedBeginMultiTokenPoolDefaultAdminTransfer} with
   * `ZeroAddress`) and its delay passed. Role management and admin-only actions then freeze
   * forever: the current holders of each role keep it. A `PAUSER_ROLE` holder with no
   * `UNPAUSER_ROLE` holder (the next pause would be permanent), or holders that cannot be read in
   * full, need `confirmPermanentPauses`. A cancel invalidates a prepared renounce only until
   * someone schedules another: the old calldata is valid again once the new one matures, so
   * re-check a held proposal with {@link checkMultiTokenPoolSnapshot} (it reports `admin.pending`
   * as moved) before signing.
   *
   * `sender` is required (OpenZeppelin checks `callerConfirmation == msg.sender`): the gate is
   * pre-flighted and the write simulated from it.
   *
   * Gate: the default admin, after a scheduled renounce matured.
   *
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), the
   * PoolConfigManager's state refuses it (`reason` names the fix), `sender` lacks the gate, or the
   * write reverts when simulated from `sender`; `context.param` names the field
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PoolConfigManager (or a
   * multi-token pool with one)
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports an unknown version
   * @throws {@link CCTDataDecodeError} if `eth_simulateV1` disagrees with the projection (an SDK
   * bug)
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` was given and the state it records
   * has moved
   * @example
   * ```typescript
   * const unsigned = await cct.generateUnsignedRenounceMultiTokenPoolDefaultAdmin({
   *   poolAddress: '0xMultiTokenPool...',
   *   confirmPermanentFreeze: true,
   *   sender: '0xSafe...',
   * })
   * // for the proposal reviewer: re-check it on current state before signing
   * const { ok, changed } = await cct.checkMultiTokenPoolSnapshot({
   *   snapshot: unsigned.snapshot,
   *   transaction: unsigned,
   *   sender: '0xSafe...',
   * })
   * ```
   * @see {@link SolanaTokenManager.generateUnsignedRenouncePoolGroupOwnership} (Solana)
   */
  generateUnsignedRenounceMultiTokenPoolDefaultAdmin(
    opts: RenounceMultiTokenPoolDefaultAdminParams,
  ): Promise<MultiTokenPoolUnsignedTx> {
    return this.#renounceMultiTokenPoolDefaultAdmin.generate(this.chain, opts)
  }

  /**
   * Signs and submits `renounceRole` with `opts.wallet`, which gives up the default admin for good.
   * `sender` defaults to the wallet and, when supplied, must equal it, so the gate always runs; the
   * state is re-read right before sending. Use {@link
   * generateUnsignedRenounceMultiTokenPoolDefaultAdmin} for multisig or offline signing.
   *
   * @remarks
   * Refused unless `confirmPermanentFreeze` is `true`, `sender` is the default admin, and a
   * renounce is scheduled ({@link generateUnsignedBeginMultiTokenPoolDefaultAdminTransfer} with
   * `ZeroAddress`) and its delay passed. Role management and admin-only actions then freeze
   * forever: the current holders of each role keep it. A `PAUSER_ROLE` holder with no
   * `UNPAUSER_ROLE` holder (the next pause would be permanent), or holders that cannot be read in
   * full, need `confirmPermanentPauses`. A cancel invalidates a prepared renounce only until
   * someone schedules another: the old calldata is valid again once the new one matures, so
   * re-check a held proposal with {@link checkMultiTokenPoolSnapshot} (it reports `admin.pending`
   * as moved) before signing.
   *
   * Gate: the default admin, after a scheduled renounce matured.
   *
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), the
   * PoolConfigManager's state refuses it (`reason` names the fix), `sender` lacks the gate, or the
   * write reverts when simulated from `sender`; `context.param` names the field
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PoolConfigManager (or a
   * multi-token pool with one)
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports an unknown version
   * @throws {@link CCTDataDecodeError} if `eth_simulateV1` disagrees with the projection (an SDK
   * bug)
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved, or the state changed between
   * the build and the send
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to a different chain
   * @throws {@link CCTTxFailedError} if the transaction fails before broadcast or mines without
   * effect
   * @throws {@link CCTTxNotConfirmedError} if it is broadcast but not confirmed in time (do not
   * resubmit before checking the hash)
   * @throws {@link CCIPExecTxRevertedError} if it reverts on chain
   * @example
   * ```typescript
   * const { hash, blockNumber } = await cct.renounceMultiTokenPoolDefaultAdmin({
   *   poolAddress: '0xMultiTokenPool...',
   *   confirmPermanentFreeze: true,
   *   sender: '0xAdmin...',
   *   wallet,
   * })
   * ```
   * @see {@link SolanaTokenManager.renouncePoolGroupOwnership} (Solana)
   */
  renounceMultiTokenPoolDefaultAdmin(
    opts: EVMExecuteParams<RenounceMultiTokenPoolDefaultAdminParams>,
  ): Promise<MultiTokenPoolTransactionResult> {
    return this.#renounceMultiTokenPoolDefaultAdmin.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned `beginDefaultAdminTransfer` transaction, which schedules a default admin
   * transfer.
   *
   * @remarks
   * `ZeroAddress` schedules a renounce. The pending admin accepts once the delay
   * (`defaultAdminDelay`, see `getPoolConfigManagerState`) passed.
   *
   * `sender` is optional (multisig and offline signing): with it the gate is pre-flighted and the
   * write simulated from it; without it the write is not simulated (`simulatedFrom: 'none'`), since
   * it calls no store the PoolConfigManager could be simulated against.
   *
   * Gate: `DEFAULT_ADMIN_ROLE`.
   *
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), the
   * PoolConfigManager's state refuses it (`reason` names the fix), `sender` lacks the gate, or the
   * write reverts when simulated from `sender`; `context.param` names the field
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PoolConfigManager (or a
   * multi-token pool with one)
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports an unknown version
   * @throws {@link CCTDataDecodeError} if `eth_simulateV1` disagrees with the projection (an SDK
   * bug)
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` was given and the state it records
   * has moved
   * @example
   * ```typescript
   * const unsigned = await cct.generateUnsignedBeginMultiTokenPoolDefaultAdminTransfer({
   *   poolAddress: '0xMultiTokenPool...',
   *   newAdmin: '0xNewAdmin...',
   *   sender: '0xSafe...',
   * })
   * // for the proposal reviewer: re-check it on current state before signing
   * const { ok, changed } = await cct.checkMultiTokenPoolSnapshot({
   *   snapshot: unsigned.snapshot,
   *   transaction: unsigned,
   *   sender: '0xSafe...',
   * })
   * ```
   * @see {@link SolanaTokenManager.generateUnsignedTransferPoolGroupOwnership} (Solana)
   */
  generateUnsignedBeginMultiTokenPoolDefaultAdminTransfer(
    opts: BeginMultiTokenPoolDefaultAdminTransferParams,
  ): Promise<MultiTokenPoolUnsignedTx> {
    return this.#beginMultiTokenPoolDefaultAdminTransfer.generate(this.chain, opts)
  }

  /**
   * Signs and submits `beginDefaultAdminTransfer` with `opts.wallet`, which schedules a default
   * admin transfer. `sender` defaults to the wallet and, when supplied, must equal it, so the gate
   * always runs; the state is re-read right before sending. Use {@link
   * generateUnsignedBeginMultiTokenPoolDefaultAdminTransfer} for multisig or offline signing.
   *
   * @remarks
   * `ZeroAddress` schedules a renounce. The pending admin accepts once the delay
   * (`defaultAdminDelay`, see `getPoolConfigManagerState`) passed.
   *
   * Gate: `DEFAULT_ADMIN_ROLE`.
   *
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), the
   * PoolConfigManager's state refuses it (`reason` names the fix), `sender` lacks the gate, or the
   * write reverts when simulated from `sender`; `context.param` names the field
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PoolConfigManager (or a
   * multi-token pool with one)
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports an unknown version
   * @throws {@link CCTDataDecodeError} if `eth_simulateV1` disagrees with the projection (an SDK
   * bug)
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved, or the state changed between
   * the build and the send
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to a different chain
   * @throws {@link CCTTxFailedError} if the transaction fails before broadcast or mines without
   * effect
   * @throws {@link CCTTxNotConfirmedError} if it is broadcast but not confirmed in time (do not
   * resubmit before checking the hash)
   * @throws {@link CCIPExecTxRevertedError} if it reverts on chain
   * @example
   * ```typescript
   * const { hash, blockNumber } = await cct.beginMultiTokenPoolDefaultAdminTransfer({
   *   poolAddress: '0xMultiTokenPool...',
   *   newAdmin: '0xNewAdmin...',
   *   wallet,
   * })
   * ```
   * @see {@link SolanaTokenManager.transferPoolGroupOwnership} (Solana)
   */
  beginMultiTokenPoolDefaultAdminTransfer(
    opts: EVMExecuteParams<BeginMultiTokenPoolDefaultAdminTransferParams>,
  ): Promise<MultiTokenPoolTransactionResult> {
    return this.#beginMultiTokenPoolDefaultAdminTransfer.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned `acceptDefaultAdminTransfer` transaction, which accepts a default admin
   * transfer.
   *
   * @remarks
   * As main's token op: refused when no transfer is pending, when it is a renounce (completed with
   * {@link renounceMultiTokenPoolDefaultAdmin}), or when `sender` is not the proposed admin. The
   * schedule's time is left to the chain; with a `sender` the build also simulates the call, which
   * reverts before the delay passed, so omit `sender` to prepare it in advance.
   *
   * `sender` is optional (multisig and offline signing): with it the gate is pre-flighted and the
   * write simulated from it; without it the write is not simulated (`simulatedFrom: 'none'`), since
   * it calls no store the PoolConfigManager could be simulated against.
   *
   * Gate: the pending admin, after the delay.
   *
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), the
   * PoolConfigManager's state refuses it (`reason` names the fix), `sender` lacks the gate, or the
   * write reverts when simulated from `sender`; `context.param` names the field
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PoolConfigManager (or a
   * multi-token pool with one)
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports an unknown version
   * @throws {@link CCTDataDecodeError} if `eth_simulateV1` disagrees with the projection (an SDK
   * bug)
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` was given and the state it records
   * has moved
   * @example
   * ```typescript
   * const unsigned = await cct.generateUnsignedAcceptMultiTokenPoolDefaultAdminTransfer({
   *   poolAddress: '0xMultiTokenPool...',
   *   sender: '0xSafe...',
   * })
   * // for the proposal reviewer: re-check it on current state before signing
   * const { ok, changed } = await cct.checkMultiTokenPoolSnapshot({
   *   snapshot: unsigned.snapshot,
   *   transaction: unsigned,
   *   sender: '0xSafe...',
   * })
   * ```
   * @see {@link SolanaTokenManager.generateUnsignedAcceptPoolGroupOwnership} (Solana)
   */
  generateUnsignedAcceptMultiTokenPoolDefaultAdminTransfer(
    opts: AcceptMultiTokenPoolDefaultAdminTransferParams,
  ): Promise<MultiTokenPoolUnsignedTx> {
    return this.#acceptMultiTokenPoolDefaultAdminTransfer.generate(this.chain, opts)
  }

  /**
   * Signs and submits `acceptDefaultAdminTransfer` with `opts.wallet`, which accepts a default
   * admin transfer. `sender` defaults to the wallet and, when supplied, must equal it, so the gate
   * always runs; the state is re-read right before sending. Use {@link
   * generateUnsignedAcceptMultiTokenPoolDefaultAdminTransfer} for multisig or offline signing.
   *
   * @remarks
   * As main's token op: refused when no transfer is pending, when it is a renounce (completed with
   * {@link renounceMultiTokenPoolDefaultAdmin}), or when `sender` is not the proposed admin. The
   * schedule's time is left to the chain; with a `sender` the build also simulates the call, which
   * reverts before the delay passed, so omit `sender` to prepare it in advance.
   *
   * Gate: the pending admin, after the delay.
   *
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), the
   * PoolConfigManager's state refuses it (`reason` names the fix), `sender` lacks the gate, or the
   * write reverts when simulated from `sender`; `context.param` names the field
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PoolConfigManager (or a
   * multi-token pool with one)
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports an unknown version
   * @throws {@link CCTDataDecodeError} if `eth_simulateV1` disagrees with the projection (an SDK
   * bug)
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved, or the state changed between
   * the build and the send
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to a different chain
   * @throws {@link CCTTxFailedError} if the transaction fails before broadcast or mines without
   * effect
   * @throws {@link CCTTxNotConfirmedError} if it is broadcast but not confirmed in time (do not
   * resubmit before checking the hash)
   * @throws {@link CCIPExecTxRevertedError} if it reverts on chain
   * @example
   * ```typescript
   * const { hash, blockNumber } = await cct.acceptMultiTokenPoolDefaultAdminTransfer({
   *   poolAddress: '0xMultiTokenPool...',
   *   wallet,
   * })
   * ```
   * @see {@link SolanaTokenManager.acceptPoolGroupOwnership} (Solana)
   */
  acceptMultiTokenPoolDefaultAdminTransfer(
    opts: EVMExecuteParams<AcceptMultiTokenPoolDefaultAdminTransferParams>,
  ): Promise<MultiTokenPoolTransactionResult> {
    return this.#acceptMultiTokenPoolDefaultAdminTransfer.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned `cancelDefaultAdminTransfer` transaction, which cancels a scheduled default
   * admin transfer (or renounce).
   *
   * @remarks
   * Refused when none is scheduled.
   *
   * `sender` is optional (multisig and offline signing): with it the gate is pre-flighted and the
   * write simulated from it; without it the write is not simulated (`simulatedFrom: 'none'`), since
   * it calls no store the PoolConfigManager could be simulated against.
   *
   * Gate: `DEFAULT_ADMIN_ROLE`.
   *
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), the
   * PoolConfigManager's state refuses it (`reason` names the fix), `sender` lacks the gate, or the
   * write reverts when simulated from `sender`; `context.param` names the field
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PoolConfigManager (or a
   * multi-token pool with one)
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports an unknown version
   * @throws {@link CCTDataDecodeError} if `eth_simulateV1` disagrees with the projection (an SDK
   * bug)
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` was given and the state it records
   * has moved
   * @example
   * ```typescript
   * const unsigned = await cct.generateUnsignedCancelMultiTokenPoolDefaultAdminTransfer({
   *   poolAddress: '0xMultiTokenPool...',
   *   sender: '0xSafe...',
   * })
   * // for the proposal reviewer: re-check it on current state before signing
   * const { ok, changed } = await cct.checkMultiTokenPoolSnapshot({
   *   snapshot: unsigned.snapshot,
   *   transaction: unsigned,
   *   sender: '0xSafe...',
   * })
   * ```
   * @see {@link SolanaTokenManager.generateUnsignedCancelPoolGroupOwnershipTransfer} (Solana)
   */
  generateUnsignedCancelMultiTokenPoolDefaultAdminTransfer(
    opts: CancelMultiTokenPoolDefaultAdminTransferParams,
  ): Promise<MultiTokenPoolUnsignedTx> {
    return this.#cancelMultiTokenPoolDefaultAdminTransfer.generate(this.chain, opts)
  }

  /**
   * Signs and submits `cancelDefaultAdminTransfer` with `opts.wallet`, which cancels a scheduled
   * default admin transfer (or renounce). `sender` defaults to the wallet and, when supplied, must
   * equal it, so the gate always runs; the state is re-read right before sending. Use {@link
   * generateUnsignedCancelMultiTokenPoolDefaultAdminTransfer} for multisig or offline signing.
   *
   * @remarks
   * Refused when none is scheduled.
   *
   * Gate: `DEFAULT_ADMIN_ROLE`.
   *
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), the
   * PoolConfigManager's state refuses it (`reason` names the fix), `sender` lacks the gate, or the
   * write reverts when simulated from `sender`; `context.param` names the field
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PoolConfigManager (or a
   * multi-token pool with one)
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports an unknown version
   * @throws {@link CCTDataDecodeError} if `eth_simulateV1` disagrees with the projection (an SDK
   * bug)
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved, or the state changed between
   * the build and the send
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to a different chain
   * @throws {@link CCTTxFailedError} if the transaction fails before broadcast or mines without
   * effect
   * @throws {@link CCTTxNotConfirmedError} if it is broadcast but not confirmed in time (do not
   * resubmit before checking the hash)
   * @throws {@link CCIPExecTxRevertedError} if it reverts on chain
   * @example
   * ```typescript
   * const { hash, blockNumber } = await cct.cancelMultiTokenPoolDefaultAdminTransfer({
   *   poolAddress: '0xMultiTokenPool...',
   *   wallet,
   * })
   * ```
   * @see {@link SolanaTokenManager.cancelPoolGroupOwnershipTransfer} (Solana)
   */
  cancelMultiTokenPoolDefaultAdminTransfer(
    opts: EVMExecuteParams<CancelMultiTokenPoolDefaultAdminTransferParams>,
  ): Promise<MultiTokenPoolTransactionResult> {
    return this.#cancelMultiTokenPoolDefaultAdminTransfer.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned `changeDefaultAdminDelay` transaction, which schedules a default admin delay
   * change.
   *
   * @remarks
   * The delay governs the admin transfer only, not `grantRole`. A longer delay applies after
   * `defaultAdminDelayIncreaseWait`, a shorter one after the difference.
   *
   * `sender` is optional (multisig and offline signing): with it the gate is pre-flighted and the
   * write simulated from it; without it the write is not simulated (`simulatedFrom: 'none'`), since
   * it calls no store the PoolConfigManager could be simulated against.
   *
   * Gate: `DEFAULT_ADMIN_ROLE`.
   *
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), the
   * PoolConfigManager's state refuses it (`reason` names the fix), `sender` lacks the gate, or the
   * write reverts when simulated from `sender`; `context.param` names the field
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PoolConfigManager (or a
   * multi-token pool with one)
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports an unknown version
   * @throws {@link CCTDataDecodeError} if `eth_simulateV1` disagrees with the projection (an SDK
   * bug)
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` was given and the state it records
   * has moved
   * @example
   * ```typescript
   * const unsigned = await cct.generateUnsignedChangeMultiTokenPoolDefaultAdminDelay({
   *   poolAddress: '0xMultiTokenPool...',
   *   newDelay: 86_400,
   *   sender: '0xSafe...',
   * })
   * // for the proposal reviewer: re-check it on current state before signing
   * const { ok, changed } = await cct.checkMultiTokenPoolSnapshot({
   *   snapshot: unsigned.snapshot,
   *   transaction: unsigned,
   *   sender: '0xSafe...',
   * })
   * ```
   * @see {@link SolanaTokenManager.generateUnsignedChangePoolGroupAdminDelay} (Solana)
   */
  generateUnsignedChangeMultiTokenPoolDefaultAdminDelay(
    opts: ChangeMultiTokenPoolDefaultAdminDelayParams,
  ): Promise<MultiTokenPoolUnsignedTx> {
    return this.#changeMultiTokenPoolDefaultAdminDelay.generate(this.chain, opts)
  }

  /**
   * Signs and submits `changeDefaultAdminDelay` with `opts.wallet`, which schedules a default admin
   * delay change. `sender` defaults to the wallet and, when supplied, must equal it, so the gate
   * always runs; the state is re-read right before sending. Use {@link
   * generateUnsignedChangeMultiTokenPoolDefaultAdminDelay} for multisig or offline signing.
   *
   * @remarks
   * The delay governs the admin transfer only, not `grantRole`. A longer delay applies after
   * `defaultAdminDelayIncreaseWait`, a shorter one after the difference.
   *
   * Gate: `DEFAULT_ADMIN_ROLE`.
   *
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), the
   * PoolConfigManager's state refuses it (`reason` names the fix), `sender` lacks the gate, or the
   * write reverts when simulated from `sender`; `context.param` names the field
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PoolConfigManager (or a
   * multi-token pool with one)
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports an unknown version
   * @throws {@link CCTDataDecodeError} if `eth_simulateV1` disagrees with the projection (an SDK
   * bug)
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved, or the state changed between
   * the build and the send
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to a different chain
   * @throws {@link CCTTxFailedError} if the transaction fails before broadcast or mines without
   * effect
   * @throws {@link CCTTxNotConfirmedError} if it is broadcast but not confirmed in time (do not
   * resubmit before checking the hash)
   * @throws {@link CCIPExecTxRevertedError} if it reverts on chain
   * @example
   * ```typescript
   * const { hash, blockNumber } = await cct.changeMultiTokenPoolDefaultAdminDelay({
   *   poolAddress: '0xMultiTokenPool...',
   *   newDelay: 86_400,
   *   wallet,
   * })
   * ```
   * @see {@link SolanaTokenManager.changePoolGroupAdminDelay} (Solana)
   */
  changeMultiTokenPoolDefaultAdminDelay(
    opts: EVMExecuteParams<ChangeMultiTokenPoolDefaultAdminDelayParams>,
  ): Promise<MultiTokenPoolTransactionResult> {
    return this.#changeMultiTokenPoolDefaultAdminDelay.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned `rollbackDefaultAdminDelay` transaction, which rolls back a scheduled
   * default admin delay change.
   *
   * @remarks
   * Refused when none is scheduled.
   *
   * `sender` is optional (multisig and offline signing): with it the gate is pre-flighted and the
   * write simulated from it; without it the write is not simulated (`simulatedFrom: 'none'`), since
   * it calls no store the PoolConfigManager could be simulated against.
   *
   * Gate: `DEFAULT_ADMIN_ROLE`.
   *
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), the
   * PoolConfigManager's state refuses it (`reason` names the fix), `sender` lacks the gate, or the
   * write reverts when simulated from `sender`; `context.param` names the field
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PoolConfigManager (or a
   * multi-token pool with one)
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports an unknown version
   * @throws {@link CCTDataDecodeError} if `eth_simulateV1` disagrees with the projection (an SDK
   * bug)
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` was given and the state it records
   * has moved
   * @example
   * ```typescript
   * const unsigned = await cct.generateUnsignedRollbackMultiTokenPoolDefaultAdminDelay({
   *   poolAddress: '0xMultiTokenPool...',
   *   sender: '0xSafe...',
   * })
   * // for the proposal reviewer: re-check it on current state before signing
   * const { ok, changed } = await cct.checkMultiTokenPoolSnapshot({
   *   snapshot: unsigned.snapshot,
   *   transaction: unsigned,
   *   sender: '0xSafe...',
   * })
   * ```
   * @see {@link SolanaTokenManager.generateUnsignedRollbackPoolGroupAdminDelay} (Solana)
   */
  generateUnsignedRollbackMultiTokenPoolDefaultAdminDelay(
    opts: RollbackMultiTokenPoolDefaultAdminDelayParams,
  ): Promise<MultiTokenPoolUnsignedTx> {
    return this.#rollbackMultiTokenPoolDefaultAdminDelay.generate(this.chain, opts)
  }

  /**
   * Signs and submits `rollbackDefaultAdminDelay` with `opts.wallet`, which rolls back a scheduled
   * default admin delay change. `sender` defaults to the wallet and, when supplied, must equal it,
   * so the gate always runs; the state is re-read right before sending. Use {@link
   * generateUnsignedRollbackMultiTokenPoolDefaultAdminDelay} for multisig or offline signing.
   *
   * @remarks
   * Refused when none is scheduled.
   *
   * Gate: `DEFAULT_ADMIN_ROLE`.
   *
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), the
   * PoolConfigManager's state refuses it (`reason` names the fix), `sender` lacks the gate, or the
   * write reverts when simulated from `sender`; `context.param` names the field
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PoolConfigManager (or a
   * multi-token pool with one)
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports an unknown version
   * @throws {@link CCTDataDecodeError} if `eth_simulateV1` disagrees with the projection (an SDK
   * bug)
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved, or the state changed between
   * the build and the send
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to a different chain
   * @throws {@link CCTTxFailedError} if the transaction fails before broadcast or mines without
   * effect
   * @throws {@link CCTTxNotConfirmedError} if it is broadcast but not confirmed in time (do not
   * resubmit before checking the hash)
   * @throws {@link CCIPExecTxRevertedError} if it reverts on chain
   * @example
   * ```typescript
   * const { hash, blockNumber } = await cct.rollbackMultiTokenPoolDefaultAdminDelay({
   *   poolAddress: '0xMultiTokenPool...',
   *   wallet,
   * })
   * ```
   * @see {@link SolanaTokenManager.rollbackPoolGroupAdminDelay} (Solana)
   */
  rollbackMultiTokenPoolDefaultAdminDelay(
    opts: EVMExecuteParams<RollbackMultiTokenPoolDefaultAdminDelayParams>,
  ): Promise<MultiTokenPoolTransactionResult> {
    return this.#rollbackMultiTokenPoolDefaultAdminDelay.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned `withdrawFeeTokens` transaction, which withdraws a multi-token pool's whole
   * balance of each fee token through its PoolConfigManager.
   *
   * @remarks
   * Names the pool; `poolConfigManager` may be given and must be the pool's. The signed call
   * returns the amounts, from the pool's `FeeTokenWithdrawn` logs. Validation follows main's
   * `withdrawFeeTokens`, which redirects here for a multi-token pool.
   *
   * `sender` is optional (multisig and offline signing): with it the gate is pre-flighted and the
   * write simulated from it; without it the write is not simulated (`simulatedFrom: 'none'`), since
   * it calls no store the PoolConfigManager could be simulated against.
   *
   * Gate: `FEE_COLLECTOR_ROLE` (not `DEFAULT_ADMIN_ROLE`).
   *
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), the
   * PoolConfigManager's state refuses it (`reason` names the fix), `sender` lacks the gate, or the
   * write reverts when simulated from `sender`; `context.param` names the field
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PoolConfigManager (or a
   * multi-token pool with one)
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports an unknown version
   * @throws {@link CCTDataDecodeError} if `eth_simulateV1` disagrees with the projection (an SDK
   * bug)
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` was given and the state it records
   * has moved
   * @example
   * ```typescript
   * const unsigned = await cct.generateUnsignedWithdrawMultiTokenPoolFeeTokens({
   *   poolAddress: '0xMultiTokenPool...',
   *   feeTokens: ['0xLINK...'], recipient: '0xTreasury...',
   *   sender: '0xSafe...',
   * })
   * // for the proposal reviewer: re-check it on current state before signing
   * const { ok, changed } = await cct.checkMultiTokenPoolSnapshot({
   *   snapshot: unsigned.snapshot,
   *   transaction: unsigned,
   *   sender: '0xSafe...',
   * })
   * ```
   * @see {@link SolanaTokenManager.generateUnsignedWithdrawPoolGroupMemberFeeTokens} (Solana)
   */
  generateUnsignedWithdrawMultiTokenPoolFeeTokens(
    opts: WithdrawMultiTokenPoolFeeTokensParams,
  ): Promise<MultiTokenPoolUnsignedTx> {
    return this.#withdrawMultiTokenPoolFeeTokens.generateFrom(this.chain, opts)
  }

  /**
   * Signs and submits `withdrawFeeTokens` with `opts.wallet`, which withdraws a multi-token pool's
   * whole balance of each fee token through its PoolConfigManager. `sender` defaults to the wallet
   * and, when supplied, must equal it, so the gate always runs; the state is re-read right before
   * sending. Use {@link generateUnsignedWithdrawMultiTokenPoolFeeTokens} for multisig or offline
   * signing.
   *
   * @remarks
   * Names the pool; `poolConfigManager` may be given and must be the pool's. The signed call
   * returns the amounts, from the pool's `FeeTokenWithdrawn` logs. Validation follows main's
   * `withdrawFeeTokens`, which redirects here for a multi-token pool.
   *
   * Gate: `FEE_COLLECTOR_ROLE` (not `DEFAULT_ADMIN_ROLE`).
   *
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), the
   * PoolConfigManager's state refuses it (`reason` names the fix), `sender` lacks the gate, or the
   * write reverts when simulated from `sender`; `context.param` names the field
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PoolConfigManager (or a
   * multi-token pool with one)
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports an unknown version
   * @throws {@link CCTDataDecodeError} if `eth_simulateV1` disagrees with the projection (an SDK
   * bug)
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved, or the state changed between
   * the build and the send
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to a different chain
   * @throws {@link CCTTxFailedError} if the transaction fails before broadcast or mines without
   * effect
   * @throws {@link CCTTxNotConfirmedError} if it is broadcast but not confirmed in time (do not
   * resubmit before checking the hash)
   * @throws {@link CCIPExecTxRevertedError} if it reverts on chain
   * @example
   * ```typescript
   * const { hash, withdrawn } = await cct.withdrawMultiTokenPoolFeeTokens({
   *   poolAddress: '0xMultiTokenPool...',
   *   feeTokens: ['0xLINK...'], recipient: '0xTreasury...',
   *   wallet,
   * })
   * ```
   * @see {@link SolanaTokenManager.withdrawPoolGroupMemberFeeTokens} (Solana)
   */
  withdrawMultiTokenPoolFeeTokens(
    opts: EVMExecuteParams<WithdrawMultiTokenPoolFeeTokensParams>,
  ): Promise<WithdrawMultiTokenPoolFeeTokensResult> {
    return this.#withdrawMultiTokenPoolFeeTokens.execute(this.chain, opts)
  }

  // ── Shared planners (onboard tokens, enable a chain, remove a token) ──
  /**
   * Plans onboarding tokens onto a multi-token pool from chain state: the remaining steps, which are
   * ready, and what blocks the rest; builds nothing.
   * @remarks Each step is an existing op (`pauseMultiTokenPoolTokens`, `grantMintAndBurnRoles`,
   * `acceptAdmin`, `applyMultiTokenPoolTokenProfileUpdates`, the policy assignments and inline
   * writes, `setPool`) with its guards. A token gets lanes only to the chains its `remoteTokens`
   * list: a connection policy that opens another chain to every token is refused, a subset-only
   * record gets the token added, and a provider answer that is not the counterpart gets an inline
   * connection. New tokens are paused outbound first; `unpause: true` lifts that pause, and only
   * when this run's pause step landed (`landedStepIds` and `runId` on the unsigned path), after every
   * lane passes `checkMultiTokenPoolLane`.
   *
   * Cost: every PoolConfigManager write is one call per chunk of tokens (`evm.chunkSize`, default
   * 50), so it does not grow with N. Each token still costs three writes that take one token and
   * its own administrator: its mint and burn roles, the TokenAdminRegistry accept and `setPool`
   * (an EOA run is 10 + 3N transactions when the TokenAdminRegistry owner already proposed each
   * token's administrator; 10 + 4N with `evm.registryModule`, whose `registerAdmin` the token owner
   * sends; a lock-flavor token has no role grant). When one Safe or multisig is every token's
   * administrator, those land in its MultiSend batches with the rest
   * ({@link generateUnsignedOnboardMultiTokenPoolTokens}).
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), or a token's lane
   *   set after the plan would differ from its `remoteTokens`
   * @example
   * ```typescript
   * const plan = await cct.getMultiTokenPoolTokenOnboardingPlan({
   *   poolAddress: '0xMultiTokenPool...', registryAddress: '0xRouter...',
   *   tokens: [{ tokenAddress: '0xToken...', policy: 'core',
   *     remoteTokens: [{ remoteChainSelector: 14767482510784806043n, remoteTokenAddress: '0xRemote...', remoteTokenDecimals: 18 }],
   *     evm: { lockOrBurnFlavor: 'burn', allowedFinality: { finalityDepth: 0 }, lockOrBurnAddress: null, additionalPoolDataProvider: null } }],
   *   getChain, sender: '0xSafe...',
   * })
   * ```
   * @see {@link SolanaTokenManager.getMultiTokenPoolTokenOnboardingPlan} (Solana)
   */
  getMultiTokenPoolTokenOnboardingPlan(
    opts: OnboardMultiTokenPoolTokensParams,
  ): Promise<EVMMultiTokenPoolPlan<MultiTokenPoolTokenOnboardingStepName>> {
    return EVM_MULTI_TOKEN_POOL_PLANNERS.onboarding.plan(this.chain, opts)
  }

  /**
   * Builds every ready step of token onboarding (up to `maxReadySteps`, default 20), each with its
   * own op on current state, as the step's actor (`actors`, else `sender`). Ready steps commute: land
   * them in any order, or as one Safe MultiSend ({@link toSafeTransactions}).
   * @remarks Same plan as {@link getMultiTokenPoolTokenOnboardingPlan}. Pass `runId`,
   * `landedStepIds` and `pendingStepHashes` from earlier calls of the run. The three per-token
   * steps count toward `maxReadySteps`: past about 6 tokens they need an extra wave (one more Safe
   * approval round); a `maxReadySteps` above 20 keeps them in fewer waves.
   * @throws {@link CCTParamsInvalidError} if a param is invalid, or a step's op refuses it
   * @example
   * ```typescript
   * const { ready, runId } = await cct.generateUnsignedOnboardMultiTokenPoolTokens({ ...params, sender: safe })
   * const { batches } = toSafeTransactions({ ready, safe })
   * ```
   * @see {@link SolanaTokenManager.generateUnsignedOnboardMultiTokenPoolTokens} (Solana)
   */
  generateUnsignedOnboardMultiTokenPoolTokens(
    opts: OnboardMultiTokenPoolTokensParams,
  ): Promise<GenerateMultiTokenPoolPlanResult<MultiTokenPoolTokenOnboardingStepName>> {
    return EVM_MULTI_TOKEN_POOL_PLANNERS.onboarding.generate(this.chain, opts)
  }

  /**
   * Onboards tokens with `opts.wallet`: lands each ready step the wallet is the actor of, re-planning
   * from chain state after each one, until the plan is done or blocked (a step for another actor, a
   * lane check finding).
   * @remarks Same plan as {@link getMultiTokenPoolTokenOnboardingPlan}.
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCTParamsInvalidError} if a param is invalid, or a step's op refuses it
   * @throws {@link CCIPError} once steps have landed, carrying `context.executedSteps`
   * @example
   * ```typescript
   * const { steps, blockedBy } = await cct.onboardMultiTokenPoolTokens({ ...params, unpause: true, wallet })
   * ```
   * @see {@link SolanaTokenManager.onboardMultiTokenPoolTokens} (Solana)
   */
  onboardMultiTokenPoolTokens(
    opts: EVMExecuteParams<OnboardMultiTokenPoolTokensParams>,
  ): Promise<ExecuteMultiTokenPoolPlanResult<MultiTokenPoolTokenOnboardingStepName>> {
    return EVM_MULTI_TOKEN_POOL_PLANNERS.onboarding.execute(this.chain, opts)
  }

  /**
   * Plans enabling a remote chain on a multi-token pool from chain state: its records in the named
   * `policy`, the admitted tokens, and the lane checks; builds nothing.
   * @remarks Each step is an existing op: the chain's remote pool, rate limit (`evm.rateLimitDecimals`),
   * fee, destination overhead and security records in `policy` (per-type names in `evm.policies`), the
   * remote token address provider, then the connection record: open to every token of the policy
   * (`tokenAddresses: 'all-policy-tokens'`) or subset-only with the listed tokens added. Only records
   * that differ are written. `remoteTokens` set inline connections, for admitted tokens only. A chain
   * no token reaches yet is paused first (both ways); `unpause: true` lifts that pause only when this
   * run's pause step landed, after every lane passes `checkMultiTokenPoolLane`. The remote pools must
   * read long pool data (pass `getChain`).
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), a counterpart's
   *   token is not admitted, the rate limit decimals differ from the policy's or a token's, or a
   *   remote pool is not known to read long pool data
   * @example
   * ```typescript
   * const plan = await cct.getMultiTokenPoolChainEnablementPlan({
   *   poolAddress: '0xMultiTokenPool...', policy: 'core', tokenAddresses: 'all-policy-tokens',
   *   remoteChain: { remoteChainSelector: 14767482510784806043n, remotePools: [{ address: '0xRemotePool...', allowLegacyPoolData: false }],
   *     rateLimits, tokenTransferFeeConfig: { ...fees, isEnabled: true } },
   *   evm: { rateLimitDecimals: 18 }, getChain, sender: '0xSafe...',
   * })
   * ```
   * @see {@link SolanaTokenManager.getMultiTokenPoolChainEnablementPlan} (Solana)
   */
  getMultiTokenPoolChainEnablementPlan(
    opts: EnableMultiTokenPoolChainParams,
  ): Promise<EVMMultiTokenPoolPlan<MultiTokenPoolChainEnablementStepName>> {
    return EVM_MULTI_TOKEN_POOL_PLANNERS.chainEnablement.plan(this.chain, opts)
  }

  /**
   * Builds every ready step of chain enablement (up to `maxReadySteps`, default 20), each with its own
   * op on current state, as the step's actor. Land them in any order, or as one Safe MultiSend
   * ({@link toSafeTransactions}).
   * @remarks Same plan as {@link getMultiTokenPoolChainEnablementPlan}.
   * @throws {@link CCTParamsInvalidError} if a param is invalid, or a step's op refuses it
   * @example
   * ```typescript
   * const { ready, runId } = await cct.generateUnsignedEnableMultiTokenPoolChain({ ...params, sender: safe })
   * ```
   * @see {@link SolanaTokenManager.generateUnsignedEnableMultiTokenPoolChain} (Solana)
   */
  generateUnsignedEnableMultiTokenPoolChain(
    opts: EnableMultiTokenPoolChainParams,
  ): Promise<GenerateMultiTokenPoolPlanResult<MultiTokenPoolChainEnablementStepName>> {
    return EVM_MULTI_TOKEN_POOL_PLANNERS.chainEnablement.generate(this.chain, opts)
  }

  /**
   * Enables a remote chain with `opts.wallet`: lands each ready step the wallet is the actor of,
   * re-planning after each one, until done or blocked.
   * @remarks Same plan as {@link getMultiTokenPoolChainEnablementPlan}.
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCTParamsInvalidError} if a param is invalid, or a step's op refuses it
   * @throws {@link CCIPError} once steps have landed, carrying `context.executedSteps`
   * @example
   * ```typescript
   * const { steps, blockedBy } = await cct.enableMultiTokenPoolChain({ ...params, unpause: true, wallet })
   * ```
   * @see {@link SolanaTokenManager.enableMultiTokenPoolChain} (Solana)
   */
  enableMultiTokenPoolChain(
    opts: EVMExecuteParams<EnableMultiTokenPoolChainParams>,
  ): Promise<ExecuteMultiTokenPoolPlanResult<MultiTokenPoolChainEnablementStepName>> {
    return EVM_MULTI_TOKEN_POOL_PLANNERS.chainEnablement.execute(this.chain, opts)
  }

  /**
   * Plans removing a token from a multi-token pool (destructive) from chain state; builds nothing.
   * @remarks The token is paused outbound and its lanes' outbound buckets stopped; each lane then waits
   * (`blockedBy`) until its remote side stops sending here (read through `getChain` for an EVM
   * multi-token pool remote) and its in-flight messages drained, which the caller confirms by listing
   * the lane in `evm.confirmInFlightDrained` (an unread remote's stop in
   * `evm.confirmRemoteOutboundStopped`); the planner builds the guard's `confirmClosing` from the
   * drain. Then the
   * connection goes (subsets, the policy assignment, the inline connections), the other records, the
   * profile, and with `registryAddress` the registry entry (`setPool` to zero). The pause is never
   * lifted. Each step is an existing op with its guards.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC)
   * @example
   * ```typescript
   * const plan = await cct.getMultiTokenPoolTokenRemovalPlan({
   *   poolAddress: '0xMultiTokenPool...', tokenAddress: '0xToken...', registryAddress: '0xRouter...',
   *   getChain, sender: '0xSafe...',
   * })
   * ```
   * @see {@link SolanaTokenManager.getMultiTokenPoolTokenRemovalPlan} (Solana)
   */
  getMultiTokenPoolTokenRemovalPlan(
    opts: RemoveMultiTokenPoolTokenParams,
  ): Promise<EVMMultiTokenPoolPlan<MultiTokenPoolTokenRemovalStepName>> {
    return EVM_MULTI_TOKEN_POOL_PLANNERS.tokenRemoval.plan(this.chain, opts)
  }

  /**
   * Builds every ready step of token removal (up to `maxReadySteps`, default 20), each with its own op
   * on current state, as the step's actor.
   * @remarks Same plan as {@link getMultiTokenPoolTokenRemovalPlan}.
   * @throws {@link CCTParamsInvalidError} if a param is invalid, or a step's op refuses it
   * @example
   * ```typescript
   * const { ready } = await cct.generateUnsignedRemoveMultiTokenPoolToken({ ...params, sender: safe })
   * ```
   * @see {@link SolanaTokenManager.generateUnsignedRemoveMultiTokenPoolToken} (Solana)
   */
  generateUnsignedRemoveMultiTokenPoolToken(
    opts: RemoveMultiTokenPoolTokenParams,
  ): Promise<GenerateMultiTokenPoolPlanResult<MultiTokenPoolTokenRemovalStepName>> {
    return EVM_MULTI_TOKEN_POOL_PLANNERS.tokenRemoval.generate(this.chain, opts)
  }

  /**
   * Removes a token with `opts.wallet` (destructive): lands each ready step the wallet is the actor of,
   * re-planning after each one, until done or blocked (a remote side still sending, an unconfirmed
   * drain, a step for another actor).
   * @remarks Same plan as {@link getMultiTokenPoolTokenRemovalPlan}.
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCTParamsInvalidError} if a param is invalid, or a step's op refuses it
   * @throws {@link CCIPError} once steps have landed, carrying `context.executedSteps`
   * @example
   * ```typescript
   * const { steps, blockedBy } = await cct.removeMultiTokenPoolToken({ ...params, evm: { confirmInFlightDrained: [lane] }, wallet })
   * ```
   * @see {@link SolanaTokenManager.removeMultiTokenPoolToken} (Solana)
   */
  removeMultiTokenPoolToken(
    opts: EVMExecuteParams<RemoveMultiTokenPoolTokenParams>,
  ): Promise<ExecuteMultiTokenPoolPlanResult<MultiTokenPoolTokenRemovalStepName>> {
    return EVM_MULTI_TOKEN_POOL_PLANNERS.tokenRemoval.execute(this.chain, opts)
  }

  // ── EVM-only planners (lane close, PoolConfigManager swap, migration) ──
  /**
   * Plans closing one token's lane to one chain (destructive) from chain state; builds nothing.
   * @remarks The lane's outbound buckets stop (a full inline rate limit record, never lifted); it
   * then waits (`blockedBy`) until its remote side stops sending here (read through `getChain` for
   * an EVM multi-token pool remote) and the messages in flight either way drained, which the caller
   * confirms by listing the lane in `evm.confirmInFlightDrained` (an unread remote's stop in
   * `evm.confirmRemoteOutboundStopped`; the planner builds the guard's `confirmClosing` from the
   * drain). Then its connection goes, and only its: an
   * inline connection is removed; a subset-only policy record drops the token from that subset; a
   * policy record open to every token closes for this token only with its policy assignment, so the
   * token's other lanes from that policy first move to inline connections (same remote token) and
   * every subset of the policy drops it. The last step verifies the lane resolves no connection.
   * Each step is an existing op with its guards. To take the token out of the pool, use
   * {@link getMultiTokenPoolTokenRemovalPlan}.
   * Reopening: a close keeps no stop snapshot (its stop is never lifted by the run). Restore the
   * connection first, then any subset (a subset before the connection is refused `NO_CONNECTION`),
   * then lift the stop with {@link liftMultiTokenPoolLaneStops} without `restore` (a token on a rate
   * limit policy goes back to it; otherwise pass `rateLimits`), then unpause; the lane check
   * confirms the lane is live. A security record changed while the lane was closed is not compared
   * with the hook before the close (the allowlist gate needs a connection on both sides): compare the
   * hook's allowlist with the one it had before reopening.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC)
   * @example
   * ```typescript
   * const plan = await cct.getMultiTokenPoolLaneClosurePlan({
   *   poolAddress: '0xMultiTokenPool...', tokenAddress: '0xToken...',
   *   remoteChainSelector: 14767482510784806043n, getChain, sender: '0xSafe...',
   * })
   * ```
   * @see {@link SolanaTokenManager.getMultiTokenPoolLaneClosurePlan} (Solana)
   */
  getMultiTokenPoolLaneClosurePlan(
    opts: CloseMultiTokenPoolLaneParams,
  ): Promise<EVMMultiTokenPoolPlan<MultiTokenPoolLaneClosureStepName>> {
    return EVM_ONLY_MULTI_TOKEN_POOL_PLANNERS.laneClosure.plan(this.chain, opts)
  }

  /**
   * Builds every ready step of a lane close (up to `maxReadySteps`, default 20), each with its own
   * op on current state, as the step's actor.
   * @remarks Same plan as {@link getMultiTokenPoolLaneClosurePlan}.
   * @throws {@link CCTParamsInvalidError} if a param is invalid, or a step's op refuses it
   * @example
   * ```typescript
   * const { ready } = await cct.generateUnsignedCloseMultiTokenPoolLane({ ...params, sender: safe })
   * ```
   * @see {@link SolanaTokenManager.generateUnsignedCloseMultiTokenPoolLane} (Solana)
   */
  generateUnsignedCloseMultiTokenPoolLane(
    opts: CloseMultiTokenPoolLaneParams,
  ): Promise<GenerateMultiTokenPoolPlanResult<MultiTokenPoolLaneClosureStepName>> {
    return EVM_ONLY_MULTI_TOKEN_POOL_PLANNERS.laneClosure.generate(this.chain, opts)
  }

  /**
   * Closes one token's lane to one chain with `opts.wallet` (destructive): lands each ready step the
   * wallet is the actor of, re-planning after each one, until done or blocked (a remote side still
   * sending, an unconfirmed drain, a step for another actor).
   * @remarks Same plan as {@link getMultiTokenPoolLaneClosurePlan}.
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCTParamsInvalidError} if a param is invalid, or a step's op refuses it
   * @throws {@link CCIPError} once steps have landed, carrying `context.executedSteps`
   * @example
   * ```typescript
   * const { steps, blockedBy } = await cct.closeMultiTokenPoolLane({ ...params, evm: { confirmInFlightDrained: [lane] }, wallet })
   * ```
   * @see {@link SolanaTokenManager.closeMultiTokenPoolLane} (Solana)
   */
  closeMultiTokenPoolLane(
    opts: EVMExecuteParams<CloseMultiTokenPoolLaneParams>,
  ): Promise<ExecuteMultiTokenPoolPlanResult<MultiTokenPoolLaneClosureStepName>> {
    return EVM_ONLY_MULTI_TOKEN_POOL_PLANNERS.laneClosure.execute(this.chain, opts)
  }

  /**
   * Plans pointing a multi-token pool at another PoolConfigManager from chain state; builds nothing.
   * @remarks Five steps, each an existing op with its guards: each store of the new PCM authorizes it
   * (store owner); the roles in `roles` are granted on it (its admin; nothing carries over by
   * itself, and a copy of the old holders needs `excludeAccounts` and a complete role scan); the
   * pool switches (pool owner: the same registry, refused over other stores while the pool serves
   * lanes, every lane the new PCM resolves checked); it waits (`blockedBy`) until no other pool the
   * registry names calls the old PCM; the old PCM leaves its stores (F4). After the switch, pass the
   * replaced PCM as `previousPoolConfigManager` (the steps name it as `oldPoolConfigManager`).
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), the new PCM is not
   *   one, uses other stores while the pool serves lanes, or a role copy's scan is incomplete
   * @example
   * ```typescript
   * const plan = await cct.getPoolConfigManagerReplacementPlan({
   *   poolAddress: '0xMultiTokenPool...', newPoolConfigManager: '0xNewPcm...',
   *   roles: { grants: [{ role: 'CONFIG_ROLE', account: '0xSafe...' }] }, getChain, sender: '0xSafe...',
   * })
   * ```
   */
  getPoolConfigManagerReplacementPlan(
    opts: ReplacePoolConfigManagerParams,
  ): Promise<EVMMultiTokenPoolPlan<PoolConfigManagerReplacementStepName>> {
    return EVM_ONLY_MULTI_TOKEN_POOL_PLANNERS.pcmReplacement.plan(this.chain, opts)
  }

  /**
   * Builds every ready step of a PoolConfigManager swap (up to `maxReadySteps`, default 20), each
   * with its own op on current state, as the step's actor (store owners, the new PCM's admin, the
   * pool owner).
   * @remarks Same plan as {@link getPoolConfigManagerReplacementPlan}.
   * @throws {@link CCTParamsInvalidError} if a param is invalid, or a step's op refuses it
   * @example
   * ```typescript
   * const { ready } = await cct.generateUnsignedReplacePoolConfigManager({ ...params, sender: safe })
   * ```
   */
  generateUnsignedReplacePoolConfigManager(
    opts: ReplacePoolConfigManagerParams,
  ): Promise<GenerateMultiTokenPoolPlanResult<PoolConfigManagerReplacementStepName>> {
    return EVM_ONLY_MULTI_TOKEN_POOL_PLANNERS.pcmReplacement.generate(this.chain, opts)
  }

  /**
   * Points a multi-token pool at another PoolConfigManager with `opts.wallet`: lands each ready step
   * the wallet is the actor of, re-planning after each one, until done or blocked (another pool
   * still calls the old PCM, a step for another actor).
   * @remarks Same plan as {@link getPoolConfigManagerReplacementPlan}.
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCTParamsInvalidError} if a param is invalid, or a step's op refuses it
   * @throws {@link CCIPError} once steps have landed, carrying `context.executedSteps`
   * @example
   * ```typescript
   * const { steps, blockedBy } = await cct.replacePoolConfigManager({ ...params, wallet })
   * ```
   */
  replacePoolConfigManager(
    opts: EVMExecuteParams<ReplacePoolConfigManagerParams>,
  ): Promise<ExecuteMultiTokenPoolPlanResult<PoolConfigManagerReplacementStepName>> {
    return EVM_ONLY_MULTI_TOKEN_POOL_PLANNERS.pcmReplacement.execute(this.chain, opts)
  }

  /**
   * Plans moving one burn-and-mint token on this chain from its legacy single-token pool (1.5.1 or
   * later) to a multi-token pool, from where the migration stands; builds nothing.
   * @remarks The spec's three phases (chainlink-ccip `multi-token-pool-spec.md`, "Token pool
   * migration", `fafa17ca`), each step an existing op with its guards.
   * - Phase 1, while the registry still names the legacy pool: with `foldLegacyThresholdCCVs`, the
   *   threshold CCVs move into the base lists outbound first, then per lane, once the remote side
   *   folded its outbound and its earlier messages drained (`evm.confirmThresholdFoldDrained`; the
   *   messages in flight requested only the base CCVs), inbound, then the threshold clears. A fold
   *   the SDK cannot prove from the remote chain needs `evm.confirmRemoteThresholdFolded` too: a
   *   legacy 2.0 side's hooks refuse a base list that repeats a threshold CCV
   *   (`_assertNoDuplicatedBetweenLists`), so a folded side reads like a cleared one, unless its
   *   hooks logged the former threshold list in about the last 50,000 blocks (`CCVConfigUpdated`). The
   *   profile and every record are copied from the legacy pool or taken from `records` (nothing is
   *   copied silently; `destOverhead` is measured, never copied). A pre-2.0 allowlist moves to
   *   `hooks`, which must enforce the same list. The legacy pool trusts each remote multi-token pool,
   *   and each lane's connection waits for every remote side, a lane that stays legacy included, to
   *   trust this one. The lanes send legacy pool data and accept it from every legacy pool, and from
   *   the remote multi-token pool only where this chain switches second.
   * - Phase 2, once every remote side trusts this multi-token pool (read through `getChain`; an
   *   unreadable side through `evm.confirmRemoteReady`), the switch order holds (an unreadable side's
   *   switch through `evm.confirmRemoteSwitched`), and the pool's on-chain CCVs and hook match the
   *   legacy pool's: pause, `setPool`, the lane check, unpause, then the legacy pool's mint and burn
   *   roles go and its fees are withdrawn.
   * - Phase 3, per lane once both sides switched: long pool data goes out (overhead first) and never
   *   goes back; the second switcher stops accepting legacy data from the first's multi-token pool
   *   once those messages drained (`evm.confirmLegacyDrained`), keeping every legacy pool's
   *   permission.
   *
   * A 1.5.0 pool must be upgraded first. A side that cannot be read and is not attested holds every
   * step: it is never taken as not switched.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), the legacy pool is
   *   not a burn-and-mint pool of 1.5.1 or later, the registry names neither pool, a record source
   *   cannot be copied, `hooks` does not enforce the legacy allowlist, or an attestation names a side
   *   the SDK reads
   * @throws {@link CCIPError} (transient) if a read fails, local or remote through `getChain`: the
   *   core error is rethrown, never taken as a missing fact
   * @example
   * ```typescript
   * const plan = await cct.getMultiTokenPoolMigrationPlan({
   *   legacyPoolAddress: '0xLegacyPool...', poolAddress: '0xMultiTokenPool...', tokenAddress: '0xToken...',
   *   registryAddress: '0xRouter...',
   *   remotes: [{ remoteChainSelector: 14767482510784806043n, remoteMultiTokenPool: '0xRemoteMttp...', switchOrder: 'first' }],
   *   records: { rateLimit: 'copy-legacy', fee: 'copy-legacy', destOverhead: { inline: { destGasOverhead: 300_000, destBytesOverhead: 32 } }, security: 'copy-legacy' }, // the gas measured on the destination
   *   foldLegacyThresholdCCVs: false, getChain, sender: '0xSafe...',
   * })
   * ```
   */
  getMultiTokenPoolMigrationPlan(
    opts: MigrateTokenPoolToMultiTokenPoolParams,
  ): Promise<EVMMultiTokenPoolPlan<MultiTokenPoolMigrationStepName>> {
    return EVM_ONLY_MULTI_TOKEN_POOL_PLANNERS.migration.plan(this.chain, opts)
  }

  /**
   * Builds every ready step of a migration (up to `maxReadySteps`, default 20), each with its own op on
   * current state, as the step's actor (the PCM roles, the token's role admin, the legacy pool and
   * hooks owners, the token admin).
   * @remarks Same plan as {@link getMultiTokenPoolMigrationPlan}.
   * @throws {@link CCTParamsInvalidError} if a param is invalid, or a step's op refuses it
   * @example
   * ```typescript
   * const { ready } = await cct.generateUnsignedMigrateTokenPoolToMultiTokenPool({ ...params, sender: safe })
   * ```
   * @see {@link SolanaTokenManager.generateUnsignedJoinPoolGroup} (Solana; shape differs)
   */
  generateUnsignedMigrateTokenPoolToMultiTokenPool(
    opts: MigrateTokenPoolToMultiTokenPoolParams,
  ): Promise<GenerateMultiTokenPoolPlanResult<MultiTokenPoolMigrationStepName>> {
    return EVM_ONLY_MULTI_TOKEN_POOL_PLANNERS.migration.generate(this.chain, opts)
  }

  /**
   * Migrates a token with `opts.wallet`: lands each ready step the wallet is the actor of,
   * re-planning after each one, until done or blocked (a remote side not ready, legacy messages still
   * draining, a step for another actor).
   * @remarks Same plan as {@link getMultiTokenPoolMigrationPlan}.
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCTParamsInvalidError} if a param is invalid, or a step's op refuses it
   * @throws {@link CCIPError} once steps have landed, carrying `context.executedSteps`
   * @example
   * ```typescript
   * const { steps, blockedBy } = await cct.migrateTokenPoolToMultiTokenPool({ ...params, wallet })
   * ```
   * @see {@link SolanaTokenManager.joinPoolGroup} (Solana; shape differs)
   */
  migrateTokenPoolToMultiTokenPool(
    opts: EVMExecuteParams<MigrateTokenPoolToMultiTokenPoolParams>,
  ): Promise<ExecuteMultiTokenPoolPlanResult<MultiTokenPoolMigrationStepName>> {
    return EVM_ONLY_MULTI_TOKEN_POOL_PLANNERS.migration.execute(this.chain, opts)
  }

  /**
   * Plans changing a registered token's additional pool data provider (A24, A31), without building
   * any transaction. One provider field adds this chain's data and validates what arrives, so every
   * lane is judged both ways against the peer's provider (read through `getChain`): where the new
   * provider refuses what the peer sends, the peer's outbound toward this chain must read stopped;
   * where the peer refuses what this chain will send, this run pauses the token's outbound. Each lane
   * whose validation changes needs its in-flight messages confirmed drained
   * (`evm.confirmInFlightDrained`). A mismatched lane stays paused until the peer's provider matches:
   * this run unpauses only after the lane check passes with no transition confirmed.
   * @remarks EVM only (Solana has no provider). Run it on each side of a lane: setting a UID provider
   * on chains A and B is B's outbound toward A paused and drained, A's run, A's outbound toward B
   * drained, B's run, then each side's pauses lifted by its own run.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), the token has no
   *   registered profile, or the new provider refuses to produce data for the token
   * @example
   * ```typescript
   * const plan = await cct.getMultiTokenPoolDataProviderPlan({
   *   poolAddress: '0xMultiTokenPool...', tokenAddress: '0xToken...', provider: '0xUidProvider...',
   *   getChain, evm: { confirmInFlightDrained: [{ tokenAddress: '0xToken...', remoteChainSelector: 14767482510784806043n }] },
   * })
   * ```
   */
  getMultiTokenPoolDataProviderPlan(
    opts: SetMultiTokenPoolTokenDataProviderParams,
  ): Promise<EVMMultiTokenPoolPlan<MultiTokenPoolDataProviderStepName>> {
    return EVM_ONLY_MULTI_TOKEN_POOL_PLANNERS.dataProvider.plan(this.chain, opts)
  }

  /**
   * Builds every ready step of a provider change (up to `maxReadySteps`, default 20), each with its
   * own op on current state, as the step's actor (the PCM roles).
   * @remarks Same plan as {@link getMultiTokenPoolDataProviderPlan}.
   * @throws {@link CCTParamsInvalidError} if a param is invalid, or a step's op refuses it
   * @example
   * ```typescript
   * const { ready } = await cct.generateUnsignedSetMultiTokenPoolTokenDataProvider({ ...params, sender: safe })
   * ```
   * @see {@link SolanaTokenManager.generateUnsignedSetPoolGroupLanePoolData} (Solana)
   */
  generateUnsignedSetMultiTokenPoolTokenDataProvider(
    opts: SetMultiTokenPoolTokenDataProviderParams,
  ): Promise<GenerateMultiTokenPoolPlanResult<MultiTokenPoolDataProviderStepName>> {
    return EVM_ONLY_MULTI_TOKEN_POOL_PLANNERS.dataProvider.generate(this.chain, opts)
  }

  /**
   * Changes a token's provider with `opts.wallet`, re-planning after each step, until done or
   * blocked (a peer still sending, a drain not confirmed, a peer whose provider does not match yet).
   * @remarks Same plan as {@link getMultiTokenPoolDataProviderPlan}.
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCTParamsInvalidError} if a param is invalid, or a step's op refuses it
   * @throws {@link CCIPError} once steps have landed, carrying `context.executedSteps`
   * @example
   * ```typescript
   * const { steps, blockedBy } = await cct.setMultiTokenPoolTokenDataProvider({ ...params, wallet })
   * ```
   * @see {@link SolanaTokenManager.setPoolGroupLanePoolData} (Solana)
   */
  setMultiTokenPoolTokenDataProvider(
    opts: EVMExecuteParams<SetMultiTokenPoolTokenDataProviderParams>,
  ): Promise<ExecuteMultiTokenPoolPlanResult<MultiTokenPoolDataProviderStepName>> {
    return EVM_ONLY_MULTI_TOKEN_POOL_PLANNERS.dataProvider.execute(this.chain, opts)
  }

  /**
   * Plans deploying and wiring a multi-token pool stack (design §8.2), without building any
   * transaction: the three policy stores, the PoolConfigManager over them, the pool over the PCM,
   * the providers, the PCM authorized on its stores, the role grants, then the hand-over to
   * `newOwner` (pool and stores two-step, the PCM default admin after its delay) and the deployer's
   * renounces. Each step is an existing op.
   * @remarks A run builds on what it deploys; a later call resumes from `deployed`, or with `resume`
   * from the deployer's last `nonceWindow` CREATE addresses. Every contract taken over is held to the
   * request: its type, the SDK's vendored code (2.1.0 or 2.1.0-dev, by code hash), its wiring (the
   * pool names the PCM, the PCM the stores), the Router, RMN proxy and TokenAdminRegistry, the
   * provider's token factory, and an owner that is the deployer or `newOwner`. A `deployed` anchor
   * that fails is refused; a scanned candidate that fails is skipped, and two that pass are refused.
   * The TAR and the RMN proxy come from the Router unless given. Steps whose contracts do not exist
   * yet carry `ZeroAddress` placeholders and depend on their deploys (never ready); the result's
   * `deployed` lists what exists, and `stackFindings` the stack's audit once its pool exists (as
   * {@link getMultiTokenPoolStack} reports it: e.g. `ZERO_ADMIN_DELAY`, `OWNER_MISMATCH`).
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `sender` is missing,
   *   an anchor is not this stack's (wiring, request, owner or code), or `resume` finds two
   *   candidates of a type
   * @throws {@link CCTContractTypeInvalidError} if an anchor is not the expected contract type
   * @example
   * ```typescript
   * const { steps, deployed } = await cct.getMultiTokenPoolStackDeploymentPlan({ router: '0xRouter...', newOwner: '0xSafe...', sender: '0xDeployer...' })
   * ```
   */
  getMultiTokenPoolStackDeploymentPlan(opts: DeployMultiTokenPoolStackParams): Promise<
    EVMMultiTokenPoolPlan<MultiTokenPoolStackDeploymentStepName> & {
      /** The stack's addresses as deployed so far. */
      deployed: MultiTokenPoolStackAddresses
      /** The stack's audit once its pool exists, as {@link getMultiTokenPoolStack} reports it;
       * `undefined` when that read failed (see `stackAuditError`). */
      stackFindings?: MultiTokenPoolStackFinding[]
      /** Why the audit could not be read; the run's own result is complete. */
      stackAuditError?: string
    }
  > {
    return EVM_ONLY_MULTI_TOKEN_POOL_PLANNERS.stackDeployment.plan(this.chain, opts)
  }

  /**
   * Builds every ready step of a stack deployment (up to `maxReadySteps`, default 20), each with its
   * own op on current state, as the step's signer: the deployer's deploys and wiring first; the
   * accepts are `newOwner`'s and become ready in a later wave, after the transfers land.
   * @remarks Same plan as {@link getMultiTokenPoolStackDeploymentPlan}. The unsigned form keeps no
   * memory between calls: a later wave passes the earlier deploys' ids in `pendingStepHashes` (or
   * `landedStepIds`), which turns `resume` on, so discovery finds them from the deployer's CREATE
   * addresses instead of deploying a second stack; or pass `resume: true` (or `deployed`) yourself.
   * @throws {@link CCTParamsInvalidError} if a param is invalid, or a step's op refuses it
   * @example
   * ```typescript
   * const opts = { router: '0xRouter...', newOwner: '0xSafe...', sender: '0xDeployer...', resume: true }
   * let wave = await cct.generateUnsignedDeployMultiTokenPoolStack(opts)
   * // send wave.ready, then build the next wave from what landed
   * wave = await cct.generateUnsignedDeployMultiTokenPoolStack({ ...opts, landedStepIds: wave.ready.map((r) => r.step.id) })
   * ```
   * @see {@link SolanaTokenManager.generateUnsignedCreatePoolGroup} (Solana)
   */
  generateUnsignedDeployMultiTokenPoolStack(opts: DeployMultiTokenPoolStackParams): Promise<
    GenerateMultiTokenPoolPlanResult<MultiTokenPoolStackDeploymentStepName> & {
      /** The stack's addresses as deployed so far. */
      deployed: MultiTokenPoolStackAddresses
      /** The stack's audit once its pool exists, as {@link getMultiTokenPoolStack} reports it;
       * `undefined` when that read failed (see `stackAuditError`). */
      stackFindings?: MultiTokenPoolStackFinding[]
      /** Why the audit could not be read; the run's own result is complete. */
      stackAuditError?: string
    }
  > {
    return EVM_ONLY_MULTI_TOKEN_POOL_PLANNERS.stackDeployment.generate(this.chain, opts)
  }

  /**
   * Deploys and wires a stack with `opts.wallet` as the deployer, re-reading and re-planning after
   * every step, until done or blocked (an accept for `newOwner`, the admin delay).
   * @remarks Same plan as {@link getMultiTokenPoolStackDeploymentPlan}; a rerun resumes from chain
   * state.
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCTParamsInvalidError} if a param is invalid, or a step's op refuses it
   * @throws {@link CCIPError} once steps have landed, carrying `context.executedSteps`
   * @example
   * ```typescript
   * const { deployed, blockedBy } = await cct.deployMultiTokenPoolStack({ router: '0xRouter...', newOwner: '0xSafe...', wallet })
   * ```
   * @see {@link SolanaTokenManager.createPoolGroup} (Solana)
   */
  deployMultiTokenPoolStack(opts: EVMExecuteParams<DeployMultiTokenPoolStackParams>): Promise<
    ExecuteMultiTokenPoolPlanResult<MultiTokenPoolStackDeploymentStepName> & {
      /** The stack's addresses as deployed so far. */
      deployed: MultiTokenPoolStackAddresses
      /** The stack's audit once its pool exists, as {@link getMultiTokenPoolStack} reports it;
       * `undefined` when that read failed (see `stackAuditError`). */
      stackFindings?: MultiTokenPoolStackFinding[]
      /** Why the audit could not be read; the run's own result is complete. */
      stackAuditError?: string
    }
  > {
    return EVM_ONLY_MULTI_TOKEN_POOL_PLANNERS.stackDeployment.execute(this.chain, opts)
  }

  // ── Deploys ──
  /**
   * Builds an unsigned deployment of a multi-token pool policy store. `type` selects it (`ConnectionPolicyStore`, `FeePolicyStore` or `SecurityPolicyStore`); `authorizedCallers` (its PoolConfigManager) are a constructor argument. The deployed address is only known once mined; use
   * {@link deployPolicyStore} to receive `{ hash, contractAddress, verification }`.
   * @remarks Deploys the release `2.1.0`: bytecode pinned to chainlink-ccip `fafa17ca`
   * (chainlink-ccip#2426); stacks deployed at `2.1.0-dev` (`c950d9bc`) keep reading. An explorer verifies it with the compiler settings its artifact header names (solc 0.8.26,
   * paris, via_ir, the contract's optimizer runs). The PCM takes the stores' addresses, so a store deployed first authorizes its PCM afterwards with {@link updatePolicyStoreAuthorizedCallers}. The sequence: three stores → {@link deployPoolConfigManager} → authorize the PCM on each store → {@link deployMultiTokenPool}.
   * @throws {@link CCTParamsInvalidError} if `type` is not a store type, or a caller is invalid or duplicated
   * @example
   * ```typescript
   * const unsigned = await cct.generateUnsignedDeployPolicyStore({
   *   type: 'FeePolicyStore',
   *   authorizedCallers: [],
   *   sender: '0xDeployer...',
   * })
   * ```
   */
  generateUnsignedDeployPolicyStore(opts: DeployPolicyStoreParams): Promise<UnsignedEVMTx> {
    return this.#deployPolicyStore.generate(this.chain, opts)
  }

  /**
   * Deploys a multi-token pool policy store. `type` selects it (`ConnectionPolicyStore`, `FeePolicyStore` or `SecurityPolicyStore`); `authorizedCallers` (its PoolConfigManager) are a constructor argument. Signs and submits with `opts.wallet`; resolves to the tx hash, the deployed
   * address, and a `verification` ({@link ExplorerVerificationInput}) for a block explorer.
   * @remarks Deploys the release `2.1.0`: bytecode pinned to chainlink-ccip `fafa17ca`
   * (chainlink-ccip#2426); stacks deployed at `2.1.0-dev` (`c950d9bc`) keep reading. An explorer verifies it with the compiler settings its artifact header names (solc 0.8.26,
   * paris, via_ir, the contract's optimizer runs). The PCM takes the stores' addresses, so a store deployed first authorizes its PCM afterwards with {@link updatePolicyStoreAuthorizedCallers}. The sequence: three stores → {@link deployPoolConfigManager} → authorize the PCM on each store → {@link deployMultiTokenPool}.
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to a different chain
   * @throws {@link CCTTxFailedError} if the tx reverts, fails, or mines with no, invalid, or unexpected contract address
   * @throws {@link CCTParamsInvalidError} if `type` is not a store type, or a caller is invalid or duplicated
   * @example
   * ```typescript
   * const { hash, contractAddress, verification } = await cct.deployPolicyStore({
   *   type: 'FeePolicyStore',
   *   authorizedCallers: [],
   *   wallet,
   * })
   * ```
   */
  deployPolicyStore(opts: EVMExecuteParams<DeployPolicyStoreParams>): Promise<DeployResult> {
    return this.#deployPolicyStore.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned deployment of a PoolConfigManager over three policy stores and a TokenAdminRegistry (all immutable). `admin` (`DEFAULT_ADMIN_ROLE`) defaults to `sender`. The deployed address is only known once mined; use
   * {@link deployPoolConfigManager} to receive `{ hash, contractAddress, verification }`.
   * @remarks Deploys the release `2.1.0`: bytecode pinned to chainlink-ccip `fafa17ca`
   * (chainlink-ccip#2426); stacks deployed at `2.1.0-dev` (`c950d9bc`) keep reading. An explorer verifies it with the compiler settings its artifact header names (solc 0.8.26,
   * paris, via_ir, the contract's optimizer runs). Each store is checked against its slot (`typeAndVersion`) before the build; a given `router` must resolve to `tokenAdminRegistry`. The stores must then authorize the PCM ({@link updatePolicyStoreAuthorizedCallers}).
   * @throws {@link CCTParamsInvalidError} if an address is invalid, a store is not of its slot's type, `router` uses another registry, or neither `admin` nor `sender` is given
   * @example
   * ```typescript
   * const unsigned = await cct.generateUnsignedDeployPoolConfigManager({
   *   tokenAdminRegistry: '0xTokenAdminRegistry...',
   *   connectionPolicyStore: '0xConnectionPolicyStore...',
   *   feePolicyStore: '0xFeePolicyStore...',
   *   securityPolicyStore: '0xSecurityPolicyStore...',
   *   router: '0xRouter...', // optional cross-check
   *   sender: '0xDeployer...',
   * })
   * ```
   */
  generateUnsignedDeployPoolConfigManager(
    opts: DeployPoolConfigManagerParams,
  ): Promise<UnsignedEVMTx> {
    return this.#deployPoolConfigManager.generate(this.chain, opts)
  }

  /**
   * Deploys a PoolConfigManager over three policy stores and a TokenAdminRegistry (all immutable). `admin` (`DEFAULT_ADMIN_ROLE`) defaults to `sender`. Signs and submits with `opts.wallet`; resolves to the tx hash, the deployed
   * address, and a `verification` ({@link ExplorerVerificationInput}) for a block explorer.
   * @remarks Deploys the release `2.1.0`: bytecode pinned to chainlink-ccip `fafa17ca`
   * (chainlink-ccip#2426); stacks deployed at `2.1.0-dev` (`c950d9bc`) keep reading. An explorer verifies it with the compiler settings its artifact header names (solc 0.8.26,
   * paris, via_ir, the contract's optimizer runs). Each store is checked against its slot (`typeAndVersion`) before the build; a given `router` must resolve to `tokenAdminRegistry`. The stores must then authorize the PCM ({@link updatePolicyStoreAuthorizedCallers}).
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to a different chain
   * @throws {@link CCTTxFailedError} if the tx reverts, fails, or mines with no, invalid, or unexpected contract address
   * @throws {@link CCTParamsInvalidError} if an address is invalid, a store is not of its slot's type, `router` uses another registry, or neither `admin` nor `sender` is given
   * @example
   * ```typescript
   * const { hash, contractAddress, verification } = await cct.deployPoolConfigManager({
   *   tokenAdminRegistry: '0xTokenAdminRegistry...',
   *   connectionPolicyStore: '0xConnectionPolicyStore...',
   *   feePolicyStore: '0xFeePolicyStore...',
   *   securityPolicyStore: '0xSecurityPolicyStore...',
   *   router: '0xRouter...', // optional cross-check
   *   wallet,
   * })
   * ```
   */
  deployPoolConfigManager(
    opts: EVMExecuteParams<DeployPoolConfigManagerParams>,
  ): Promise<DeployResult> {
    return this.#deployPoolConfigManager.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned deployment of a multi-token pool (`type: 'BurnMintMultiTokenPool'`) on its PoolConfigManager. As {@link deployTokenPool}, `router` and `rmnProxy` are required and non-zero. The deployed address is only known once mined; use
   * {@link deployMultiTokenPool} to receive `{ hash, contractAddress, verification }`.
   * @remarks Deploys the release `2.1.0`: bytecode pinned to chainlink-ccip `fafa17ca`
   * (chainlink-ccip#2426); stacks deployed at `2.1.0-dev` (`c950d9bc`) keep reading. An explorer verifies it with the compiler settings its artifact header names (solc 0.8.26,
   * paris, via_ir, the contract's optimizer runs). The pool serves no token until its PCM registers one and {@link setPool} points the token at it (which runs the lane check).
   * @throws {@link CCTParamsInvalidError} if `type` is unsupported or an address is invalid or zero
   * @example
   * ```typescript
   * const unsigned = await cct.generateUnsignedDeployMultiTokenPool({
   *   type: 'BurnMintMultiTokenPool',
   *   router: '0xRouter...',
   *   rmnProxy: '0xRmnProxy...',
   *   poolConfigManager: '0xPoolConfigManager...',
   *   sender: '0xDeployer...',
   * })
   * ```
   */
  generateUnsignedDeployMultiTokenPool(opts: DeployMultiTokenPoolParams): Promise<UnsignedEVMTx> {
    return this.#deployMultiTokenPool.generate(this.chain, opts)
  }

  /**
   * Deploys a multi-token pool (`type: 'BurnMintMultiTokenPool'`) on its PoolConfigManager. As {@link deployTokenPool}, `router` and `rmnProxy` are required and non-zero. Signs and submits with `opts.wallet`; resolves to the tx hash, the deployed
   * address, and a `verification` ({@link ExplorerVerificationInput}) for a block explorer.
   * @remarks Deploys the release `2.1.0`: bytecode pinned to chainlink-ccip `fafa17ca`
   * (chainlink-ccip#2426); stacks deployed at `2.1.0-dev` (`c950d9bc`) keep reading. An explorer verifies it with the compiler settings its artifact header names (solc 0.8.26,
   * paris, via_ir, the contract's optimizer runs). The pool serves no token until its PCM registers one and {@link setPool} points the token at it (which runs the lane check).
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to a different chain
   * @throws {@link CCTTxFailedError} if the tx reverts, fails, or mines with no, invalid, or unexpected contract address
   * @throws {@link CCTParamsInvalidError} if `type` is unsupported or an address is invalid or zero
   * @example
   * ```typescript
   * const { hash, contractAddress, verification } = await cct.deployMultiTokenPool({
   *   type: 'BurnMintMultiTokenPool',
   *   router: '0xRouter...',
   *   rmnProxy: '0xRmnProxy...',
   *   poolConfigManager: '0xPoolConfigManager...',
   *   wallet,
   * })
   * ```
   */
  deployMultiTokenPool(opts: EVMExecuteParams<DeployMultiTokenPoolParams>): Promise<DeployResult> {
    return this.#deployMultiTokenPool.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned deployment of a multi-token pool provider: `type` selects `SameAddressRemoteTokenAddressProvider` (no args) or `FactoryTokenWithUIDPoolDataProvider` (`tokenFactory`). The deployed address is only known once mined; use
   * {@link deployMultiTokenPoolProvider} to receive `{ hash, contractAddress, verification }`.
   * @remarks Deploys the release `2.1.0`: bytecode pinned to chainlink-ccip `fafa17ca`
   * (chainlink-ccip#2426); stacks deployed at `2.1.0-dev` (`c950d9bc`) keep reading. An explorer verifies it with the compiler settings its artifact header names (solc 0.8.26,
   * paris, via_ir, the contract's optimizer runs). Attach it per token through the PCM's token config.
   * @throws {@link CCTParamsInvalidError} if `type` is unsupported or `tokenFactory` is invalid or zero
   * @example
   * ```typescript
   * const unsigned = await cct.generateUnsignedDeployMultiTokenPoolProvider({
   *   type: 'FactoryTokenWithUIDPoolDataProvider',
   *   tokenFactory: '0xTokenFactory...',
   *   sender: '0xDeployer...',
   * })
   * ```
   */
  generateUnsignedDeployMultiTokenPoolProvider(
    opts: DeployMultiTokenPoolProviderParams,
  ): Promise<UnsignedEVMTx> {
    return this.#deployMultiTokenPoolProvider.generate(this.chain, opts)
  }

  /**
   * Deploys a multi-token pool provider: `type` selects `SameAddressRemoteTokenAddressProvider` (no args) or `FactoryTokenWithUIDPoolDataProvider` (`tokenFactory`). Signs and submits with `opts.wallet`; resolves to the tx hash, the deployed
   * address, and a `verification` ({@link ExplorerVerificationInput}) for a block explorer.
   * @remarks Deploys the release `2.1.0`: bytecode pinned to chainlink-ccip `fafa17ca`
   * (chainlink-ccip#2426); stacks deployed at `2.1.0-dev` (`c950d9bc`) keep reading. An explorer verifies it with the compiler settings its artifact header names (solc 0.8.26,
   * paris, via_ir, the contract's optimizer runs). Attach it per token through the PCM's token config.
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to a different chain
   * @throws {@link CCTTxFailedError} if the tx reverts, fails, or mines with no, invalid, or unexpected contract address
   * @throws {@link CCTParamsInvalidError} if `type` is unsupported or `tokenFactory` is invalid or zero
   * @example
   * ```typescript
   * const { hash, contractAddress, verification } = await cct.deployMultiTokenPoolProvider({
   *   type: 'FactoryTokenWithUIDPoolDataProvider',
   *   tokenFactory: '0xTokenFactory...',
   *   wallet,
   * })
   * ```
   */
  deployMultiTokenPoolProvider(
    opts: EVMExecuteParams<DeployMultiTokenPoolProviderParams>,
  ): Promise<DeployResult> {
    return this.#deployMultiTokenPoolProvider.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned deployment of multi-token pool hooks (`MultiTokenPoolHooks`, or `MultiTokenPoolHooksExternalBlocklist` with a `blocklist`). `authorizedCallers` are the pools that call them. The deployed address is only known once mined; use
   * {@link deployMultiTokenPoolHooks} to receive `{ hash, contractAddress, verification }`.
   * @remarks Deploys the release `2.1.0`: bytecode pinned to chainlink-ccip `fafa17ca`
   * (chainlink-ccip#2426); stacks deployed at `2.1.0-dev` (`c950d9bc`) keep reading. An explorer verifies it with the compiler settings its artifact header names (solc 0.8.26,
   * paris, via_ir, the contract's optimizer runs). An empty `allowlist` disables the allowlist for the contract's life. A non-zero `policyEngine` (and `blocklist`) must have code: the constructor calls it.
   * @throws {@link CCTParamsInvalidError} if `type` is unsupported, a list is invalid or duplicated, `blocklist` is given for the base hooks, or a non-zero `policyEngine`/`blocklist` has no code
   * @example
   * ```typescript
   * const unsigned = await cct.generateUnsignedDeployMultiTokenPoolHooks({
   *   type: 'MultiTokenPoolHooks',
   *   allowlist: [], // empty: disabled for the contract's life
   *   authorizedCallers: ['0xMultiTokenPool...'],
   *   sender: '0xDeployer...',
   * })
   * ```
   * @see {@link SolanaTokenManager.generateUnsignedCreatePoolGroupAllowlist} (Solana)
   * @see {@link SolanaTokenManager.generateUnsignedCreatePoolGroupBlocklist} (Solana)
   */
  generateUnsignedDeployMultiTokenPoolHooks(
    opts: DeployMultiTokenPoolHooksParams,
  ): Promise<UnsignedEVMTx> {
    return this.#deployMultiTokenPoolHooks.generate(this.chain, opts)
  }

  /**
   * Deploys multi-token pool hooks (`MultiTokenPoolHooks`, or `MultiTokenPoolHooksExternalBlocklist` with a `blocklist`). `authorizedCallers` are the pools that call them. Signs and submits with `opts.wallet`; resolves to the tx hash, the deployed
   * address, and a `verification` ({@link ExplorerVerificationInput}) for a block explorer.
   * @remarks Deploys the release `2.1.0`: bytecode pinned to chainlink-ccip `fafa17ca`
   * (chainlink-ccip#2426); stacks deployed at `2.1.0-dev` (`c950d9bc`) keep reading. An explorer verifies it with the compiler settings its artifact header names (solc 0.8.26,
   * paris, via_ir, the contract's optimizer runs). An empty `allowlist` disables the allowlist for the contract's life. A non-zero `policyEngine` (and `blocklist`) must have code: the constructor calls it.
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to a different chain
   * @throws {@link CCTTxFailedError} if the tx reverts, fails, or mines with no, invalid, or unexpected contract address
   * @throws {@link CCTParamsInvalidError} if `type` is unsupported, a list is invalid or duplicated, `blocklist` is given for the base hooks, or a non-zero `policyEngine`/`blocklist` has no code
   * @example
   * ```typescript
   * const { hash, contractAddress, verification } = await cct.deployMultiTokenPoolHooks({
   *   type: 'MultiTokenPoolHooks',
   *   allowlist: [], // empty: disabled for the contract's life
   *   authorizedCallers: ['0xMultiTokenPool...'],
   *   wallet,
   * })
   * ```
   * @see {@link SolanaTokenManager.createPoolGroupAllowlist} (Solana)
   * @see {@link SolanaTokenManager.createPoolGroupBlocklist} (Solana)
   */
  deployMultiTokenPoolHooks(
    opts: EVMExecuteParams<DeployMultiTokenPoolHooksParams>,
  ): Promise<DeployResult> {
    return this.#deployMultiTokenPoolHooks.execute(this.chain, opts)
  }

  // ── Pool, store and hook writes ──
  /**
   * Builds an unsigned `setRouter` transaction: points the pool at a new Router.
   * @remarks Refused unless the new Router lists every OffRamp the old one lists for the pool's
   * configured chains (pending messages must still execute). A new OnRamp (or new OffRamps) makes
   * that chain's lanes live outbound (or inbound), so the lane check runs on the directions the
   * records keep live (no attestations; a paused or stopped one is a warning). A dropped OnRamp
   * closes the chain's lanes outbound: refused unless each is in `confirmClosing`, and listed in
   * `closing`. The new Router must report `Router`; pass `getChain` for the chains it opens. Takes
   * effect at once (F8). Signer: the pool owner. `sender` is optional here (multisig and offline
   * signing); when given, the gate is pre-flighted.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `sender` is given
   * and lacks the gate (the pool owner), or a guard refuses the state after the write; `reason`
   * names the fix
   * @throws {@link CCTContractTypeInvalidError} if the target is not a `BurnMintMultiTokenPool`
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports a version not in
   * `MultiTokenPoolVersion`
   * @example
   * ```typescript
   * const unsigned = await cct.generateUnsignedSetMultiTokenPoolRouter({
   *   poolAddress: '0xMultiTokenPool...', router: '0xNewRouter...', getChain,
   *   sender: '0xSigner...',
   * })
   * ```
   * @see {@link SolanaTokenManager.generateUnsignedSetMultiTokenPoolRouter} (Solana)
   */
  generateUnsignedSetMultiTokenPoolRouter(
    opts: SetMultiTokenPoolRouterParams,
  ): Promise<MultiTokenPoolUnsignedTx> {
    return this.#setMultiTokenPoolRouter.generate(this.chain, opts)
  }

  /**
   * Signs and submits `setRouter` with `opts.wallet`: points the pool at a new Router.
   * @remarks Refused unless the new Router lists every OffRamp the old one lists for the pool's
   * configured chains (pending messages must still execute). A new OnRamp (or new OffRamps) makes
   * that chain's lanes live outbound (or inbound), so the lane check runs on the directions the
   * records keep live (no attestations; a paused or stopped one is a warning). A dropped OnRamp
   * closes the chain's lanes outbound: refused unless each is in `confirmClosing`, and listed in
   * `closing`. The new Router must report `Router`; pass `getChain` for the chains it opens. Takes
   * effect at once (F8). `sender` defaults to the wallet, so the gate always runs.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `sender` is given
   * and lacks the gate (the pool owner), or a guard refuses the state after the write; `reason`
   * names the fix
   * @throws {@link CCTContractTypeInvalidError} if the target is not a `BurnMintMultiTokenPool`
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports a version not in
   * `MultiTokenPoolVersion`
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to another chain
   * @throws {@link CCTTxFailedError} if the transaction fails before broadcast or mines without
   * effect
   * @throws {@link CCIPExecTxRevertedError} if it reverts on chain (decoded through the PCM, store,
   * `PolicyConfig`, OZ and hook errors; `context.operation` set)
   * @example
   * ```typescript
   * const { hash } = await cct.setMultiTokenPoolRouter({
   *   poolAddress: '0xMultiTokenPool...', router: '0xNewRouter...', getChain,
   *   wallet,
   * })
   * ```
   * @see {@link SolanaTokenManager.setMultiTokenPoolRouter} (Solana)
   */
  setMultiTokenPoolRouter(
    opts: EVMExecuteParams<SetMultiTokenPoolRouterParams>,
  ): Promise<MultiTokenPoolTransactionResult> {
    return this.#setMultiTokenPoolRouter.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned `setPoolConfigManager` transaction: points the pool at another PCM.
   * @remarks The new PCM's TAR must equal the old one's, and it must use the same stores unless the
   * pool serves no token with lanes; over other stores, the lane check runs on every lane the new PCM
   * resolves for the pool that goes live (a paused or stopped one is a warning), and the new PCM must
   * be an authorized caller of its stores
   * (a new PCM over other stores means another configuration and no pauses). The old PCM keeps
   * write access to its stores until removed (F4): `followUps` lists each store still authorizing
   * it, unless another pool still uses the old PCM. Signer: the
   * pool owner. `sender` is optional here (multisig and offline signing); when given, the gate is
   * pre-flighted.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `sender` is given
   * and lacks the gate (the pool owner), or a guard refuses the state after the write; `reason`
   * names the fix
   * @throws {@link CCTContractTypeInvalidError} if the target is not a `BurnMintMultiTokenPool`
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports a version not in
   * `MultiTokenPoolVersion`
   * @example
   * ```typescript
   * const unsigned = await cct.generateUnsignedSetPoolConfigManager({
   *   poolAddress: '0xMultiTokenPool...', poolConfigManager: '0xNewPcm...',
   *   sender: '0xSigner...',
   * })
   * ```
   */
  generateUnsignedSetPoolConfigManager(
    opts: SetPoolConfigManagerParams,
  ): Promise<MultiTokenPoolUnsignedTx> {
    return this.#setPoolConfigManager.generate(this.chain, opts)
  }

  /**
   * Signs and submits `setPoolConfigManager` with `opts.wallet`: points the pool at another PCM.
   * @remarks The new PCM's TAR must equal the old one's, and it must use the same stores unless the
   * pool serves no token with lanes; over other stores, the lane check runs on every lane the new PCM
   * resolves for the pool that goes live (a paused or stopped one is a warning), and the new PCM must
   * be an authorized caller of its stores
   * (a new PCM over other stores means another configuration and no pauses). The old PCM keeps
   * write access to its stores until removed (F4): `followUps` lists each store still authorizing
   * it, unless another pool still uses the old PCM. `sender`
   * defaults to the wallet, so the gate always runs.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `sender` is given
   * and lacks the gate (the pool owner), or a guard refuses the state after the write; `reason`
   * names the fix
   * @throws {@link CCTContractTypeInvalidError} if the target is not a `BurnMintMultiTokenPool`
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports a version not in
   * `MultiTokenPoolVersion`
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to another chain
   * @throws {@link CCTTxFailedError} if the transaction fails before broadcast or mines without
   * effect
   * @throws {@link CCIPExecTxRevertedError} if it reverts on chain (decoded through the PCM, store,
   * `PolicyConfig`, OZ and hook errors; `context.operation` set)
   * @example
   * ```typescript
   * const { hash } = await cct.setPoolConfigManager({
   *   poolAddress: '0xMultiTokenPool...', poolConfigManager: '0xNewPcm...',
   *   wallet,
   * })
   * ```
   */
  setPoolConfigManager(
    opts: EVMExecuteParams<SetPoolConfigManagerParams>,
  ): Promise<MultiTokenPoolTransactionResult> {
    return this.#setPoolConfigManager.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned `transferOwnership` transaction: proposes a new pool owner (Ownable2Step).
   * @remarks The single-token `transferPoolOwnership` refuses a multi-token pool and names this op.
   * Signer: the pool owner. `sender` is optional here (multisig and offline signing); when given,
   * the gate is pre-flighted.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `sender` is given
   * and lacks the gate (the pool owner); `reason` names the fix
   * @throws {@link CCTContractTypeInvalidError} if the target is not a `BurnMintMultiTokenPool`
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports a version not in
   * `MultiTokenPoolVersion`
   * @example
   * ```typescript
   * const unsigned = await cct.generateUnsignedTransferMultiTokenPoolOwnership({
   *   poolAddress: '0xMultiTokenPool...', newOwner: '0xSafe...',
   *   sender: '0xSigner...',
   * })
   * ```
   * @see {@link SolanaTokenManager.generateUnsignedTransferPoolGroupOwnership} (Solana)
   */
  generateUnsignedTransferMultiTokenPoolOwnership(
    opts: TransferMultiTokenPoolOwnershipParams,
  ): Promise<MultiTokenPoolUnsealedUnsignedTx> {
    return this.#transferMultiTokenPoolOwnership.generate(this.chain, opts)
  }

  /**
   * Signs and submits `transferOwnership` with `opts.wallet`: proposes a new pool owner
   * (Ownable2Step).
   * @remarks The single-token `transferPoolOwnership` refuses a multi-token pool and names this op.
   * `sender` defaults to the wallet, so the gate always runs.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `sender` is given
   * and lacks the gate (the pool owner); `reason` names the fix
   * @throws {@link CCTContractTypeInvalidError} if the target is not a `BurnMintMultiTokenPool`
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports a version not in
   * `MultiTokenPoolVersion`
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to another chain
   * @throws {@link CCTTxFailedError} if the transaction fails before broadcast or mines without
   * effect
   * @throws {@link CCIPExecTxRevertedError} if it reverts on chain (decoded through the PCM, store,
   * `PolicyConfig`, OZ and hook errors; `context.operation` set)
   * @example
   * ```typescript
   * const { hash } = await cct.transferMultiTokenPoolOwnership({
   *   poolAddress: '0xMultiTokenPool...', newOwner: '0xSafe...',
   *   wallet,
   * })
   * ```
   * @see {@link SolanaTokenManager.transferPoolGroupOwnership} (Solana)
   */
  transferMultiTokenPoolOwnership(
    opts: EVMExecuteParams<TransferMultiTokenPoolOwnershipParams>,
  ): Promise<MultiTokenPoolUnsealedTransactionResult> {
    return this.#transferMultiTokenPoolOwnership.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned `acceptOwnership` transaction: accepts pool ownership.
   * @remarks Refused unless `sender` is the pending owner. Signer: the pending owner. `sender` is
   * optional here (multisig and offline signing); when given, the gate is pre-flighted.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `sender` is given
   * and lacks the gate (the pending owner); `reason` names the fix
   * @throws {@link CCTContractTypeInvalidError} if the target is not a `BurnMintMultiTokenPool`
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports a version not in
   * `MultiTokenPoolVersion`
   * @example
   * ```typescript
   * const unsigned = await cct.generateUnsignedAcceptMultiTokenPoolOwnership({
   *   poolAddress: '0xMultiTokenPool...',
   *   sender: '0xSigner...',
   * })
   * ```
   * @see {@link SolanaTokenManager.generateUnsignedAcceptPoolGroupOwnership} (Solana)
   */
  generateUnsignedAcceptMultiTokenPoolOwnership(
    opts: AcceptMultiTokenPoolOwnershipParams,
  ): Promise<MultiTokenPoolUnsealedUnsignedTx> {
    return this.#acceptMultiTokenPoolOwnership.generate(this.chain, opts)
  }

  /**
   * Signs and submits `acceptOwnership` with `opts.wallet`: accepts pool ownership.
   * @remarks Refused unless `sender` is the pending owner. `sender` defaults to the wallet, so the
   * gate always runs.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `sender` is given
   * and lacks the gate (the pending owner); `reason` names the fix
   * @throws {@link CCTContractTypeInvalidError} if the target is not a `BurnMintMultiTokenPool`
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports a version not in
   * `MultiTokenPoolVersion`
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to another chain
   * @throws {@link CCTTxFailedError} if the transaction fails before broadcast or mines without
   * effect
   * @throws {@link CCIPExecTxRevertedError} if it reverts on chain (decoded through the PCM, store,
   * `PolicyConfig`, OZ and hook errors; `context.operation` set)
   * @example
   * ```typescript
   * const { hash } = await cct.acceptMultiTokenPoolOwnership({
   *   poolAddress: '0xMultiTokenPool...',
   *   wallet,
   * })
   * ```
   * @see {@link SolanaTokenManager.acceptPoolGroupOwnership} (Solana)
   */
  acceptMultiTokenPoolOwnership(
    opts: EVMExecuteParams<AcceptMultiTokenPoolOwnershipParams>,
  ): Promise<MultiTokenPoolUnsealedTransactionResult> {
    return this.#acceptMultiTokenPoolOwnership.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned `applyAuthorizedCallerUpdates` transaction: adds or removes a store's
   * authorized callers.
   * @remarks An authorized caller writes the store with no PCM role and can consume buckets (F5):
   * adding anything but a PCM over this store is refused. Removing a PCM that a pool still names
   * (found through `TAR.getPool` of registered tokens) stops that pool's transfers and fails
   * in-flight inbound messages, so it needs `confirmRemovingServingCallers`. Signer: the store
   * owner. `sender` is optional here (multisig and offline signing); when given, the gate is
   * pre-flighted.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `sender` is given
   * and lacks the gate (the store owner), or a guard refuses the state after the write; `reason`
   * names the fix
   * @throws {@link CCTContractTypeInvalidError} if the target is not a policy store
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports a version not in
   * `MultiTokenPoolVersion`
   * @example
   * ```typescript
   * const unsigned = await cct.generateUnsignedUpdatePolicyStoreAuthorizedCallers({
   *   policyStore: '0xStore...', addedCallers: ['0xPoolConfigManager...'],
   *   sender: '0xSigner...',
   * })
   * ```
   */
  generateUnsignedUpdatePolicyStoreAuthorizedCallers(
    opts: UpdatePolicyStoreAuthorizedCallersParams,
  ): Promise<MultiTokenPoolUnsignedTx> {
    return this.#updatePolicyStoreAuthorizedCallers.generate(this.chain, opts)
  }

  /**
   * Signs and submits `applyAuthorizedCallerUpdates` with `opts.wallet`: adds or removes a store's
   * authorized callers.
   * @remarks An authorized caller writes the store with no PCM role and can consume buckets (F5):
   * adding anything but a PCM over this store is refused. Removing a PCM that a pool still names
   * (found through `TAR.getPool` of registered tokens) stops that pool's transfers and fails
   * in-flight inbound messages, so it needs `confirmRemovingServingCallers`. `sender` defaults to
   * the wallet, so the gate always runs.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `sender` is given
   * and lacks the gate (the store owner), or a guard refuses the state after the write; `reason`
   * names the fix
   * @throws {@link CCTContractTypeInvalidError} if the target is not a policy store
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports a version not in
   * `MultiTokenPoolVersion`
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to another chain
   * @throws {@link CCTTxFailedError} if the transaction fails before broadcast or mines without
   * effect
   * @throws {@link CCIPExecTxRevertedError} if it reverts on chain (decoded through the PCM, store,
   * `PolicyConfig`, OZ and hook errors; `context.operation` set)
   * @example
   * ```typescript
   * const { hash } = await cct.updatePolicyStoreAuthorizedCallers({
   *   policyStore: '0xStore...', addedCallers: ['0xPoolConfigManager...'],
   *   wallet,
   * })
   * ```
   */
  updatePolicyStoreAuthorizedCallers(
    opts: EVMExecuteParams<UpdatePolicyStoreAuthorizedCallersParams>,
  ): Promise<MultiTokenPoolTransactionResult> {
    return this.#updatePolicyStoreAuthorizedCallers.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned `transferOwnership` transaction: proposes a new store owner.
   * @remarks Signer: the store owner. `sender` is optional here (multisig and offline signing);
   * when given, the gate is pre-flighted.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `sender` is given
   * and lacks the gate (the store owner); `reason` names the fix
   * @throws {@link CCTContractTypeInvalidError} if the target is not a policy store
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports a version not in
   * `MultiTokenPoolVersion`
   * @example
   * ```typescript
   * const unsigned = await cct.generateUnsignedTransferPolicyStoreOwnership({
   *   policyStore: '0xStore...', newOwner: '0xSafe...',
   *   sender: '0xSigner...',
   * })
   * ```
   */
  generateUnsignedTransferPolicyStoreOwnership(
    opts: TransferPolicyStoreOwnershipParams,
  ): Promise<MultiTokenPoolUnsealedUnsignedTx> {
    return this.#transferPolicyStoreOwnership.generate(this.chain, opts)
  }

  /**
   * Signs and submits `transferOwnership` with `opts.wallet`: proposes a new store owner.
   * @remarks `sender` defaults to the wallet, so the gate always runs.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `sender` is given
   * and lacks the gate (the store owner); `reason` names the fix
   * @throws {@link CCTContractTypeInvalidError} if the target is not a policy store
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports a version not in
   * `MultiTokenPoolVersion`
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to another chain
   * @throws {@link CCTTxFailedError} if the transaction fails before broadcast or mines without
   * effect
   * @throws {@link CCIPExecTxRevertedError} if it reverts on chain (decoded through the PCM, store,
   * `PolicyConfig`, OZ and hook errors; `context.operation` set)
   * @example
   * ```typescript
   * const { hash } = await cct.transferPolicyStoreOwnership({
   *   policyStore: '0xStore...', newOwner: '0xSafe...',
   *   wallet,
   * })
   * ```
   */
  transferPolicyStoreOwnership(
    opts: EVMExecuteParams<TransferPolicyStoreOwnershipParams>,
  ): Promise<MultiTokenPoolUnsealedTransactionResult> {
    return this.#transferPolicyStoreOwnership.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned `acceptOwnership` transaction: accepts store ownership.
   * @remarks Signer: the pending owner. `sender` is optional here (multisig and offline signing);
   * when given, the gate is pre-flighted.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `sender` is given
   * and lacks the gate (the pending owner); `reason` names the fix
   * @throws {@link CCTContractTypeInvalidError} if the target is not a policy store
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports a version not in
   * `MultiTokenPoolVersion`
   * @example
   * ```typescript
   * const unsigned = await cct.generateUnsignedAcceptPolicyStoreOwnership({
   *   policyStore: '0xStore...',
   *   sender: '0xSigner...',
   * })
   * ```
   */
  generateUnsignedAcceptPolicyStoreOwnership(
    opts: AcceptPolicyStoreOwnershipParams,
  ): Promise<MultiTokenPoolUnsealedUnsignedTx> {
    return this.#acceptPolicyStoreOwnership.generate(this.chain, opts)
  }

  /**
   * Signs and submits `acceptOwnership` with `opts.wallet`: accepts store ownership.
   * @remarks `sender` defaults to the wallet, so the gate always runs.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `sender` is given
   * and lacks the gate (the pending owner); `reason` names the fix
   * @throws {@link CCTContractTypeInvalidError} if the target is not a policy store
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports a version not in
   * `MultiTokenPoolVersion`
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to another chain
   * @throws {@link CCTTxFailedError} if the transaction fails before broadcast or mines without
   * effect
   * @throws {@link CCIPExecTxRevertedError} if it reverts on chain (decoded through the PCM, store,
   * `PolicyConfig`, OZ and hook errors; `context.operation` set)
   * @example
   * ```typescript
   * const { hash } = await cct.acceptPolicyStoreOwnership({
   *   policyStore: '0xStore...',
   *   wallet,
   * })
   * ```
   */
  acceptPolicyStoreOwnership(
    opts: EVMExecuteParams<AcceptPolicyStoreOwnershipParams>,
  ): Promise<MultiTokenPoolUnsealedTransactionResult> {
    return this.#acceptPolicyStoreOwnership.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned `applyAuthorizedCallerUpdates` transaction: adds or removes the pools
   * allowed to call the hooks.
   * @remarks Removing a pool is refused while any lane of the given `poolConfigManagers` resolves
   * its hook to this contract and is served by that pool, unless the lanes are listed in
   * `confirmClosing`: `preflightCheck`/`postflightCheck` would revert and in-flight inbound
   * messages fail. Signer: the hooks owner. `sender` is optional here (multisig and offline
   * signing); when given, the gate is pre-flighted.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `sender` is given
   * and lacks the gate (the hooks owner), or a guard refuses the state after the write; `reason`
   * names the fix
   * @throws {@link CCTContractTypeInvalidError} if the target is not a multi-token pool hook
   * contract
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports a version not in
   * `MultiTokenPoolVersion`
   * @example
   * ```typescript
   * const unsigned = await cct.generateUnsignedUpdateMultiTokenPoolHooksAuthorizedCallers({
   *   hooks: '0xHooks...', addedCallers: ['0xMultiTokenPool...'],
   *   sender: '0xSigner...',
   * })
   * ```
   */
  generateUnsignedUpdateMultiTokenPoolHooksAuthorizedCallers(
    opts: UpdateMultiTokenPoolHooksAuthorizedCallersParams,
  ): Promise<MultiTokenPoolUnsignedTx> {
    return this.#updateMultiTokenPoolHooksAuthorizedCallers.generate(this.chain, opts)
  }

  /**
   * Signs and submits `applyAuthorizedCallerUpdates` with `opts.wallet`: adds or removes the pools
   * allowed to call the hooks.
   * @remarks Removing a pool is refused while any lane of the given `poolConfigManagers` resolves
   * its hook to this contract and is served by that pool, unless the lanes are listed in
   * `confirmClosing`: `preflightCheck`/`postflightCheck` would revert and in-flight inbound
   * messages fail. `sender` defaults to the wallet, so the gate always runs.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `sender` is given
   * and lacks the gate (the hooks owner), or a guard refuses the state after the write; `reason`
   * names the fix
   * @throws {@link CCTContractTypeInvalidError} if the target is not a multi-token pool hook
   * contract
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports a version not in
   * `MultiTokenPoolVersion`
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to another chain
   * @throws {@link CCTTxFailedError} if the transaction fails before broadcast or mines without
   * effect
   * @throws {@link CCIPExecTxRevertedError} if it reverts on chain (decoded through the PCM, store,
   * `PolicyConfig`, OZ and hook errors; `context.operation` set)
   * @example
   * ```typescript
   * const { hash } = await cct.updateMultiTokenPoolHooksAuthorizedCallers({
   *   hooks: '0xHooks...', addedCallers: ['0xMultiTokenPool...'],
   *   wallet,
   * })
   * ```
   */
  updateMultiTokenPoolHooksAuthorizedCallers(
    opts: EVMExecuteParams<UpdateMultiTokenPoolHooksAuthorizedCallersParams>,
  ): Promise<MultiTokenPoolTransactionResult> {
    return this.#updateMultiTokenPoolHooksAuthorizedCallers.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned `applyAllowListUpdates` transaction: adds or removes allowlisted senders.
   * @remarks Contract function `applyAllowListUpdates`; the SDK spells `Allowlist` as in
   * `applyAllowlistUpdates`. Refused on hooks built with an empty allowlist
   * (`AllowListNotEnabled`). Shared by every token on the hooks. Signer: the hooks owner. `sender`
   * is optional here (multisig and offline signing); when given, the gate is pre-flighted.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `sender` is given
   * and lacks the gate (the hooks owner); `reason` names the fix
   * @throws {@link CCTContractTypeInvalidError} if the target is not a multi-token pool hook
   * contract
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports a version not in
   * `MultiTokenPoolVersion`
   * @example
   * ```typescript
   * const unsigned = await cct.generateUnsignedApplyMultiTokenPoolHooksAllowlistUpdates({
   *   hooks: '0xHooks...', adds: ['0xSender...'],
   *   sender: '0xSigner...',
   * })
   * ```
   * @see {@link SolanaTokenManager.generateUnsignedApplyPoolGroupListUpdates} (Solana)
   */
  generateUnsignedApplyMultiTokenPoolHooksAllowlistUpdates(
    opts: ApplyMultiTokenPoolHooksAllowlistUpdatesParams,
  ): Promise<MultiTokenPoolUnsealedUnsignedTx> {
    return this.#applyMultiTokenPoolHooksAllowlistUpdates.generate(this.chain, opts)
  }

  /**
   * Signs and submits `applyAllowListUpdates` with `opts.wallet`: adds or removes allowlisted
   * senders.
   * @remarks Contract function `applyAllowListUpdates`; the SDK spells `Allowlist` as in
   * `applyAllowlistUpdates`. Refused on hooks built with an empty allowlist
   * (`AllowListNotEnabled`). Shared by every token on the hooks. `sender` defaults to the wallet,
   * so the gate always runs.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `sender` is given
   * and lacks the gate (the hooks owner); `reason` names the fix
   * @throws {@link CCTContractTypeInvalidError} if the target is not a multi-token pool hook
   * contract
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports a version not in
   * `MultiTokenPoolVersion`
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to another chain
   * @throws {@link CCTTxFailedError} if the transaction fails before broadcast or mines without
   * effect
   * @throws {@link CCIPExecTxRevertedError} if it reverts on chain (decoded through the PCM, store,
   * `PolicyConfig`, OZ and hook errors; `context.operation` set)
   * @example
   * ```typescript
   * const { hash } = await cct.applyMultiTokenPoolHooksAllowlistUpdates({
   *   hooks: '0xHooks...', adds: ['0xSender...'],
   *   wallet,
   * })
   * ```
   * @see {@link SolanaTokenManager.applyPoolGroupListUpdates} (Solana)
   */
  applyMultiTokenPoolHooksAllowlistUpdates(
    opts: EVMExecuteParams<ApplyMultiTokenPoolHooksAllowlistUpdatesParams>,
  ): Promise<MultiTokenPoolUnsealedTransactionResult> {
    return this.#applyMultiTokenPoolHooksAllowlistUpdates.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned `setPolicyEngine` transaction: attaches or detaches a policy engine.
   * @remarks `allowFailedDetach` uses `setPolicyEngineAllowFailedDetach`. Signer: the hooks owner.
   * `sender` is optional here (multisig and offline signing); when given, the gate is pre-flighted.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `sender` is given
   * and lacks the gate (the hooks owner); `reason` names the fix
   * @throws {@link CCTContractTypeInvalidError} if the target is not a multi-token pool hook
   * contract
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports a version not in
   * `MultiTokenPoolVersion`
   * @example
   * ```typescript
   * const unsigned = await cct.generateUnsignedSetMultiTokenPoolHooksPolicyEngine({
   *   hooks: '0xHooks...', newPolicyEngine: '0xEngine...',
   *   sender: '0xSigner...',
   * })
   * ```
   * @see {@link SolanaTokenManager.generateUnsignedSetPoolGroupPolicyEngine} (Solana)
   */
  generateUnsignedSetMultiTokenPoolHooksPolicyEngine(
    opts: SetMultiTokenPoolHooksPolicyEngineParams,
  ): Promise<MultiTokenPoolUnsealedUnsignedTx> {
    return this.#setMultiTokenPoolHooksPolicyEngine.generate(this.chain, opts)
  }

  /**
   * Signs and submits `setPolicyEngine` with `opts.wallet`: attaches or detaches a policy engine.
   * @remarks `allowFailedDetach` uses `setPolicyEngineAllowFailedDetach`. `sender` defaults to the
   * wallet, so the gate always runs.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `sender` is given
   * and lacks the gate (the hooks owner); `reason` names the fix
   * @throws {@link CCTContractTypeInvalidError} if the target is not a multi-token pool hook
   * contract
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports a version not in
   * `MultiTokenPoolVersion`
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to another chain
   * @throws {@link CCTTxFailedError} if the transaction fails before broadcast or mines without
   * effect
   * @throws {@link CCIPExecTxRevertedError} if it reverts on chain (decoded through the PCM, store,
   * `PolicyConfig`, OZ and hook errors; `context.operation` set)
   * @example
   * ```typescript
   * const { hash } = await cct.setMultiTokenPoolHooksPolicyEngine({
   *   hooks: '0xHooks...', newPolicyEngine: '0xEngine...',
   *   wallet,
   * })
   * ```
   * @see {@link SolanaTokenManager.setPoolGroupPolicyEngine} (Solana)
   */
  setMultiTokenPoolHooksPolicyEngine(
    opts: EVMExecuteParams<SetMultiTokenPoolHooksPolicyEngineParams>,
  ): Promise<MultiTokenPoolUnsealedTransactionResult> {
    return this.#setMultiTokenPoolHooksPolicyEngine.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned `setBlocklist` transaction: sets or clears the external blocklist.
   * @remarks `ZeroAddress` turns it off; any other value must have code. Signer: the hooks owner.
   * `sender` is optional here (multisig and offline signing); when given, the gate is pre-flighted.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `sender` is given
   * and lacks the gate (the hooks owner); `reason` names the fix
   * @throws {@link CCTContractTypeInvalidError} if the target is not a
   * `MultiTokenPoolHooksExternalBlocklist`
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports a version not in
   * `MultiTokenPoolVersion`
   * @example
   * ```typescript
   * const unsigned = await cct.generateUnsignedSetMultiTokenPoolHooksBlocklist({
   *   hooks: '0xHooks...', blocklist: '0xBlocklist...',
   *   sender: '0xSigner...',
   * })
   * ```
   * @see {@link SolanaTokenManager.generateUnsignedSetPoolGroupHookConfig} (Solana)
   */
  generateUnsignedSetMultiTokenPoolHooksBlocklist(
    opts: SetMultiTokenPoolHooksBlocklistParams,
  ): Promise<MultiTokenPoolUnsealedUnsignedTx> {
    return this.#setMultiTokenPoolHooksBlocklist.generate(this.chain, opts)
  }

  /**
   * Signs and submits `setBlocklist` with `opts.wallet`: sets or clears the external blocklist.
   * @remarks `ZeroAddress` turns it off; any other value must have code. `sender` defaults to the
   * wallet, so the gate always runs.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `sender` is given
   * and lacks the gate (the hooks owner); `reason` names the fix
   * @throws {@link CCTContractTypeInvalidError} if the target is not a
   * `MultiTokenPoolHooksExternalBlocklist`
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports a version not in
   * `MultiTokenPoolVersion`
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to another chain
   * @throws {@link CCTTxFailedError} if the transaction fails before broadcast or mines without
   * effect
   * @throws {@link CCIPExecTxRevertedError} if it reverts on chain (decoded through the PCM, store,
   * `PolicyConfig`, OZ and hook errors; `context.operation` set)
   * @example
   * ```typescript
   * const { hash } = await cct.setMultiTokenPoolHooksBlocklist({
   *   hooks: '0xHooks...', blocklist: '0xBlocklist...',
   *   wallet,
   * })
   * ```
   * @see {@link SolanaTokenManager.setPoolGroupHookConfig} (Solana)
   */
  setMultiTokenPoolHooksBlocklist(
    opts: EVMExecuteParams<SetMultiTokenPoolHooksBlocklistParams>,
  ): Promise<MultiTokenPoolUnsealedTransactionResult> {
    return this.#setMultiTokenPoolHooksBlocklist.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned `transferOwnership` transaction: proposes a new hooks owner.
   * @remarks Signer: the hooks owner. `sender` is optional here (multisig and offline signing);
   * when given, the gate is pre-flighted.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `sender` is given
   * and lacks the gate (the hooks owner); `reason` names the fix
   * @throws {@link CCTContractTypeInvalidError} if the target is not a multi-token pool hook
   * contract
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports a version not in
   * `MultiTokenPoolVersion`
   * @example
   * ```typescript
   * const unsigned = await cct.generateUnsignedTransferMultiTokenPoolHooksOwnership({
   *   hooks: '0xHooks...', newOwner: '0xSafe...',
   *   sender: '0xSigner...',
   * })
   * ```
   * @see {@link SolanaTokenManager.generateUnsignedTransferPoolGroupListAdmin} (Solana)
   */
  generateUnsignedTransferMultiTokenPoolHooksOwnership(
    opts: TransferMultiTokenPoolHooksOwnershipParams,
  ): Promise<MultiTokenPoolUnsealedUnsignedTx> {
    return this.#transferMultiTokenPoolHooksOwnership.generate(this.chain, opts)
  }

  /**
   * Signs and submits `transferOwnership` with `opts.wallet`: proposes a new hooks owner.
   * @remarks `sender` defaults to the wallet, so the gate always runs.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `sender` is given
   * and lacks the gate (the hooks owner); `reason` names the fix
   * @throws {@link CCTContractTypeInvalidError} if the target is not a multi-token pool hook
   * contract
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports a version not in
   * `MultiTokenPoolVersion`
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to another chain
   * @throws {@link CCTTxFailedError} if the transaction fails before broadcast or mines without
   * effect
   * @throws {@link CCIPExecTxRevertedError} if it reverts on chain (decoded through the PCM, store,
   * `PolicyConfig`, OZ and hook errors; `context.operation` set)
   * @example
   * ```typescript
   * const { hash } = await cct.transferMultiTokenPoolHooksOwnership({
   *   hooks: '0xHooks...', newOwner: '0xSafe...',
   *   wallet,
   * })
   * ```
   * @see {@link SolanaTokenManager.transferPoolGroupListAdmin} (Solana)
   */
  transferMultiTokenPoolHooksOwnership(
    opts: EVMExecuteParams<TransferMultiTokenPoolHooksOwnershipParams>,
  ): Promise<MultiTokenPoolUnsealedTransactionResult> {
    return this.#transferMultiTokenPoolHooksOwnership.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned `acceptOwnership` transaction: accepts hooks ownership.
   * @remarks Signer: the pending owner. `sender` is optional here (multisig and offline signing);
   * when given, the gate is pre-flighted.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `sender` is given
   * and lacks the gate (the pending owner); `reason` names the fix
   * @throws {@link CCTContractTypeInvalidError} if the target is not a multi-token pool hook
   * contract
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports a version not in
   * `MultiTokenPoolVersion`
   * @example
   * ```typescript
   * const unsigned = await cct.generateUnsignedAcceptMultiTokenPoolHooksOwnership({
   *   hooks: '0xHooks...',
   *   sender: '0xSigner...',
   * })
   * ```
   * @see {@link SolanaTokenManager.generateUnsignedAcceptPoolGroupListAdmin} (Solana)
   */
  generateUnsignedAcceptMultiTokenPoolHooksOwnership(
    opts: AcceptMultiTokenPoolHooksOwnershipParams,
  ): Promise<MultiTokenPoolUnsealedUnsignedTx> {
    return this.#acceptMultiTokenPoolHooksOwnership.generate(this.chain, opts)
  }

  /**
   * Signs and submits `acceptOwnership` with `opts.wallet`: accepts hooks ownership.
   * @remarks `sender` defaults to the wallet, so the gate always runs.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `sender` is given
   * and lacks the gate (the pending owner); `reason` names the fix
   * @throws {@link CCTContractTypeInvalidError} if the target is not a multi-token pool hook
   * contract
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports a version not in
   * `MultiTokenPoolVersion`
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to another chain
   * @throws {@link CCTTxFailedError} if the transaction fails before broadcast or mines without
   * effect
   * @throws {@link CCIPExecTxRevertedError} if it reverts on chain (decoded through the PCM, store,
   * `PolicyConfig`, OZ and hook errors; `context.operation` set)
   * @example
   * ```typescript
   * const { hash } = await cct.acceptMultiTokenPoolHooksOwnership({
   *   hooks: '0xHooks...',
   *   wallet,
   * })
   * ```
   * @see {@link SolanaTokenManager.acceptPoolGroupListAdmin} (Solana)
   */
  acceptMultiTokenPoolHooksOwnership(
    opts: EVMExecuteParams<AcceptMultiTokenPoolHooksOwnershipParams>,
  ): Promise<MultiTokenPoolUnsealedTransactionResult> {
    return this.#acceptMultiTokenPoolHooksOwnership.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned `applyTokenProfileUpdates` transaction: registers, updates and deregisters
   * tokens on a PoolConfigManager.
   * @remarks Removals run first, as on chain, so a token can be deregistered and re-registered in
   * one
   * call. The profile guards, beyond the lane guard every PCM write runs:
   * - decimals are the token's own on registration and never change while registered;
   * - a flavor, `lockOrBurnAddress` or provider change on a token with lanes needs
   *   `allowLiveProfileChange`, and its lanes are judged again with the new profile: the remote
   *   token's provider must accept what the lane sends, and the new provider what arrives;
   * - a `'burn-to-address'` target other than `0x000000000000000000000000000000000000dEaD` must be
   *   repeated in `confirmBurnAddress`; `address(0)` and a pool serving this PoolConfigManager are
   *   refused;
   * - a flavor the serving pool does not serve (`'lock'` on `BurnMintMultiTokenPool`) is refused;
   *   `servingPool` must call this PoolConfigManager;
   * - a provider must have code;
   * - a factory UID provider is refused while the token's registry shows a pool history: it serves
   *   the
   *   token from a pool not serving this PoolConfigManager, or an admin transfer is pending
   *   (`UID_MIGRATION_UNCHECKED`, an error finding whose `remoteChainSelector` is `0n`: it is about
   *   the token). It passes when the registry shows none;
   * - a token is deregistered only with no policy and no inline record left.
   *
   * Gate: `CONFIG_ROLE` or `TOKEN_MANAGER_ROLE` (`PoolConfigManager.applyTokenProfileUpdates`).
   *
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), a profile guard
   * or a
   * lane guard refuses, `sender` holds neither gate role, or the write reverts when simulated;
   * `context.param` names the field, or for a lane-guard refusal is `guards` (with
   * `context.findings`) or `getChain` / `remoteSide` (with `context.factFailures`)
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PoolConfigManager (or a
   * multi-token pool with one)
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports an unknown version
   * @throws {@link CCTDataDecodeError} if `eth_simulateV1` disagrees with the projection (an SDK
   * bug)
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` was given and the state it records
   * has moved
   * @example
   * ```typescript
   * const unsigned = await cct.generateUnsignedApplyMultiTokenPoolTokenProfileUpdates({
   *   poolAddress: '0xMultiTokenPool...',
   *   profilesToSet: [
   *     {
   *       tokenAddress: '0xToken...',
   *       lockOrBurnFlavor: 'burn',
   *       allowedFinality: { finalityDepth: 0 },
   *       lockOrBurnAddress: null,
   *       additionalPoolDataProvider: null,
   *     },
   *   ],
   *   sender: '0xSafe...',
   *   getChain,
   * })
   * ```
   * @see {@link SolanaTokenManager.generateUnsignedJoinPoolGroup} (Solana)
   * @see {@link SolanaTokenManager.generateUnsignedClosePoolGroupMembers} (Solana)
   */
  generateUnsignedApplyMultiTokenPoolTokenProfileUpdates(
    opts: ApplyMultiTokenPoolTokenProfileUpdatesParams,
  ): Promise<MultiTokenPoolUnsignedTx> {
    return this.#applyMultiTokenPoolTokenProfileUpdates.generate(this.chain, opts)
  }

  /**
   * Signs and submits `applyTokenProfileUpdates` with `opts.wallet`: registers, updates and
   * deregisters tokens on a PoolConfigManager. `sender` defaults to the wallet and, when supplied,
   * must equal it, so the gate always runs; the state is re-read right before sending. Use
   * {@link generateUnsignedApplyMultiTokenPoolTokenProfileUpdates} for multisig or offline signing.
   * @remarks Removals run first, as on chain, so a token can be deregistered and re-registered in
   * one
   * call. The profile guards, beyond the lane guard every PCM write runs:
   * - decimals are the token's own on registration and never change while registered;
   * - a flavor, `lockOrBurnAddress` or provider change on a token with lanes needs
   *   `allowLiveProfileChange`, and its lanes are judged again with the new profile: the remote
   *   token's provider must accept what the lane sends, and the new provider what arrives;
   * - a `'burn-to-address'` target other than `0x000000000000000000000000000000000000dEaD` must be
   *   repeated in `confirmBurnAddress`; `address(0)` and a pool serving this PoolConfigManager are
   *   refused;
   * - a flavor the serving pool does not serve (`'lock'` on `BurnMintMultiTokenPool`) is refused;
   *   `servingPool` must call this PoolConfigManager;
   * - a provider must have code;
   * - a factory UID provider is refused while the token's registry shows a pool history: it serves
   *   the
   *   token from a pool not serving this PoolConfigManager, or an admin transfer is pending
   *   (`UID_MIGRATION_UNCHECKED`, an error finding whose `remoteChainSelector` is `0n`: it is about
   *   the token). It passes when the registry shows none;
   * - a token is deregistered only with no policy and no inline record left.
   *
   * Gate: `CONFIG_ROLE` or `TOKEN_MANAGER_ROLE` (`PoolConfigManager.applyTokenProfileUpdates`).
   *
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), a profile guard
   * or a
   * lane guard refuses, `sender` holds neither gate role, or the write reverts when simulated;
   * `context.param` names the field, or for a lane-guard refusal is `guards` (with
   * `context.findings`) or `getChain` / `remoteSide` (with `context.factFailures`)
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PoolConfigManager (or a
   * multi-token pool with one)
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports an unknown version
   * @throws {@link CCTDataDecodeError} if `eth_simulateV1` disagrees with the projection (an SDK
   * bug)
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved, or the state changed between
   * the build and the send
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to a different chain
   * @throws {@link CCTTxFailedError} if the transaction fails before broadcast or mines without
   * effect
   * @throws {@link CCTTxNotConfirmedError} if it is broadcast but not confirmed in time (do not
   * resubmit
   * before checking the hash)
   * @throws {@link CCIPExecTxRevertedError} if it reverts on chain
   * @example
   * ```typescript
   * await cct.applyMultiTokenPoolTokenProfileUpdates({
   *   poolAddress: '0xMultiTokenPool...',
   *   profilesToUpdate: [{ tokenAddress: '0xToken...', allowedFinality: { finalityDepth: 5 } }],
   *   getChain,
   *   wallet,
   * })
   * ```
   * @see {@link SolanaTokenManager.joinPoolGroup} (Solana)
   * @see {@link SolanaTokenManager.closePoolGroupMembers} (Solana)
   */
  applyMultiTokenPoolTokenProfileUpdates(
    opts: EVMExecuteParams<ApplyMultiTokenPoolTokenProfileUpdatesParams>,
  ): Promise<MultiTokenPoolTransactionResult> {
    return this.#applyMultiTokenPoolTokenProfileUpdates.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned `applyToken<Type>PolicyUpdates` transaction for `recordType`: assigns tokens
   * to
   * a policy of that record type, or clears the assignment.
   * @remarks An assignment changes every lane of the token that has no inline record of that type,
   * and a connection assignment opens the policy's chains at once, so the post-state guards run on
   * every lane the write changes: the remote side reads the pool data the lane sends, the default
   * CCVs are kept, the fee is under `maxTransferFeeBps`, the destination overheads carry the pool
   * data and the release, no two tokens share a remote token, the hook authorizes the serving
   * pools,
   * and every open lane has all its records. A lane the write closes needs `confirmClosing`; with
   * `confirmOpening`, a lane it opens beyond the list is refused. `null` clears an assignment.
   * `sender` is optional (multisig and offline signing); when given, the gate is pre-flighted and
   * the write is simulated from it.
   *
   * Gate, from `PoolConfigManager._checkTokenRoles`: `CONFIG_ROLE`,
   * `TOKEN_MANAGER_ROLE`, or the record type's own role:
   *
   * | `recordType` | role |
   * | --- | --- |
   * | `connection` | `CONNECTION_ROLE` |
   * | `remotePool` | `REMOTE_POOL_ROLE` |
   * | `rateLimit` | `RATE_LIMIT_ROLE` |
   * | `fee` | `FEE_ROLE` |
   * | `destOverhead` | `DEST_OVERHEAD_ROLE` |
   * | `security` | `SECURITY_ROLE` |
   *
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `sender` is given
   * and holds none of the gate's roles, the write opens a lane `confirmOpening` does not list, or a
   * guard refuses the state after the write, or the write reverts when simulated; `reason` names
   * the
   * fix and, for a refusal from the state, the gate or the guards, `context.recordType` is set; a
   * lane-guard refusal's param is `guards` (with
   * `context.findings`) or `getChain` / `remoteSide` (with `context.factFailures`)
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PoolConfigManager (or a
   * multi-token pool with one)
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports an unknown version
   * @throws {@link CCTDataDecodeError} if `eth_simulateV1` disagrees with the projection (an SDK
   * bug)
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` was given and the state it records
   * has moved
   * @example
   * ```typescript
   * const unsigned = await cct.generateUnsignedApplyMultiTokenPoolTokenPolicyUpdates({
   *   poolAddress: '0xMultiTokenPool...',
   *   recordType: 'fee',
   *   assignments: [{ tokenAddress: '0xToken...', policyName: 'standard-fees' }],
   *   sender: '0xSafe...',
   *   getChain,
   * })
   * // for the proposal reviewer: what it changes, and the state it was judged on
   * console.log(unsigned.affectedLanes, unsigned.goingLive, unsigned.warnings)
   * ```
   * @see {@link SolanaTokenManager.generateUnsignedAssignPoolGroupLanePolicies} (Solana)
   * @see {@link SolanaTokenManager.generateUnsignedAssignPoolGroupMemberPolicies} (Solana; shape differs)
   */
  generateUnsignedApplyMultiTokenPoolTokenPolicyUpdates(
    opts: ApplyMultiTokenPoolTokenPolicyUpdatesParams,
  ): Promise<MultiTokenPoolUnsignedTx> {
    return this.#applyMultiTokenPoolTokenPolicyUpdates.generate(this.chain, opts)
  }

  /**
   * Signs and submits `applyToken<Type>PolicyUpdates` for `recordType` with `opts.wallet`: assigns
   * tokens to a policy of that record type, or clears the assignment.
   * @remarks An assignment changes every lane of the token that has no inline record of that type,
   * and a connection assignment opens the policy's chains at once, so the post-state guards run on
   * every lane the write changes: the remote side reads the pool data the lane sends, the default
   * CCVs are kept, the fee is under `maxTransferFeeBps`, the destination overheads carry the pool
   * data and the release, no two tokens share a remote token, the hook authorizes the serving
   * pools,
   * and every open lane has all its records. A lane the write closes needs `confirmClosing`; with
   * `confirmOpening`, a lane it opens beyond the list is refused. `null` clears an assignment.
   * `sender` defaults to the wallet and, when supplied, must equal it, so the gate always runs; the
   * state is re-read right before sending. Use
   * {@link generateUnsignedApplyMultiTokenPoolTokenPolicyUpdates} for multisig or
   * offline signing.
   *
   * Gate, from `PoolConfigManager._checkTokenRoles`: `CONFIG_ROLE`,
   * `TOKEN_MANAGER_ROLE`, or the record type's own role:
   *
   * | `recordType` | role |
   * | --- | --- |
   * | `connection` | `CONNECTION_ROLE` |
   * | `remotePool` | `REMOTE_POOL_ROLE` |
   * | `rateLimit` | `RATE_LIMIT_ROLE` |
   * | `fee` | `FEE_ROLE` |
   * | `destOverhead` | `DEST_OVERHEAD_ROLE` |
   * | `security` | `SECURITY_ROLE` |
   *
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `sender` is given
   * and holds none of the gate's roles, the write opens a lane `confirmOpening` does not list, or a
   * guard refuses the state after the write, or the write reverts when simulated; `reason` names
   * the
   * fix and, for a refusal from the state, the gate or the guards, `context.recordType` is set; a
   * lane-guard refusal's param is `guards` (with
   * `context.findings`) or `getChain` / `remoteSide` (with `context.factFailures`)
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PoolConfigManager (or a
   * multi-token pool with one)
   * @throws {@link CCTContractVersionUnsupportedError} if the target reports an unknown version
   * @throws {@link CCTDataDecodeError} if `eth_simulateV1` disagrees with the projection (an SDK
   * bug)
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved, or the state changed between
   * the build and the send
   * @throws {@link CCIPWalletInvalidError} if `wallet` is not a valid signer
   * @throws {@link CCIPWalletChainMismatchError} if `wallet` is connected to a different chain
   * @throws {@link CCTTxFailedError} if the transaction fails before broadcast or mines without
   * effect
   * @throws {@link CCTTxNotConfirmedError} if it is broadcast but not confirmed in time (do not
   * resubmit
   * before checking the hash)
   * @throws {@link CCIPExecTxRevertedError} if it reverts on chain
   * @example
   * ```typescript
   * const { hash, goingLive } = await cct.applyMultiTokenPoolTokenPolicyUpdates({
   *   poolAddress: '0xMultiTokenPool...',
   *   recordType: 'connection',
   *   assignments: [{ tokenAddress: '0xToken...', policyName: 'hub' }],
   *   confirmOpening: [{ tokenAddress: '0xToken...', remoteChainSelector: 16015286601757825753n, directions: ['outbound', 'inbound'] }],
   *   getChain,
   *   wallet,
   * })
   * ```
   * @see {@link SolanaTokenManager.assignPoolGroupLanePolicies} (Solana)
   * @see {@link SolanaTokenManager.assignPoolGroupMemberPolicies} (Solana; shape differs)
   */
  applyMultiTokenPoolTokenPolicyUpdates(
    opts: EVMExecuteParams<ApplyMultiTokenPoolTokenPolicyUpdatesParams>,
  ): Promise<MultiTokenPoolTransactionResult> {
    return this.#applyMultiTokenPoolTokenPolicyUpdates.execute(this.chain, opts)
  }

  /**
   * Re-reads the state a snapshot recorded and re-runs the full post-state guard for the exact
   * calldata from the executing account.
   * @remarks Run it right before executing a proposal: the contracts cannot compare on chain, so a
   * delayed proposal is protected only by this check. It applies the thresholds and confirmations
   * the
   * write was built with (sealed in the snapshot), simulates the call from `sender`, and
   * cross-checks
   * the projection with `eth_simulateV1` where the RPC has it. `ok` is `false` when anything the
   * guard
   * read has moved, or an error finding remains. `changed` lists `guardInputsHash` when a guard
   * input
   * moved: rebuild the proposal. The values the write keeps are bound by the snapshot's hash and
   * re-checked by the op itself when it sends with `expectedSnapshot`. Unlike
   * `checkMultiTokenPoolLane`, which reports an unreadable remote side as a finding, this throws on
   * one: a proposal is never judged without every fact.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), the snapshot is
   * not
   * the one returned with `transaction`, a remote fact cannot be read (pass `getChain`), or the
   * call
   * reverts when `sender` executes it
   * @throws {@link CCTDataDecodeError} if `eth_simulateV1` disagrees with the projection (an SDK
   * bug)
   * @throws {@link CCTContractTypeInvalidError} if the transaction does not call a
   * PoolConfigManager
   * @throws {@link CCTContractVersionUnsupportedError} if a version is unknown
   * @example
   * ```typescript
   * const { ok, changed, findings } = await cct.checkMultiTokenPoolSnapshot({
   *   snapshot: unsigned.snapshot!,
   *   transaction: unsigned,
   *   sender: SAFE,
   *   getChain,
   * })
   * // jsonStringify (from '@chainlink/ccip-sdk') writes bigints; JSON.stringify throws on them
   * if (!ok) throw new Error(`reject the proposal: ${jsonStringify({ changed, findings })}`)
   * ```
   * @see {@link SolanaTokenManager.checkMultiTokenPoolSnapshot} (Solana)
   */
  checkMultiTokenPoolSnapshot(
    opts: CheckMultiTokenPoolSnapshotParams,
  ): Promise<MultiTokenPoolSnapshotCheck> {
    return this.#checkMultiTokenPoolSnapshot.query(this.chain, opts)
  }

  /**
   * Reads a hook contract: allowlist, engine, blocklist, callers, owner and pending owner.
   * @remarks Read-only: needs no wallet and builds no transaction. Gated on type only.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC)
   * @throws {@link CCTContractTypeInvalidError} if the address is not a hook contract
   * @throws {@link CCTDataDecodeError} if its storage is not the `Ownable2Step` layout
   * @example
   * ```typescript
   * const result = await cct.getMultiTokenPoolHooksState({ hooks: '0xHooks...' })
   * ```
   * @see {@link SolanaTokenManager.getPoolGroupHooks} (Solana)
   * @see {@link SolanaTokenManager.getPoolGroupListEntries} (Solana)
   */
  getMultiTokenPoolHooksState(
    opts: GetMultiTokenPoolHooksStateParams,
  ): Promise<GetMultiTokenPoolHooksStateResult> {
    return this.#getMultiTokenPoolHooksState.query(this.chain, opts)
  }

  /**
   * Reads a provider: its type, a UID provider's factory and a token's additional pool data, or a
   * SameAddress provider's answer.
   * @remarks The UID read is the pre-flight the token profile updates run, and the value a Solana
   * lane's pool data must equal.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC)
   * @throws {@link CCTContractTypeInvalidError} if the address is not a provider
   * @throws {@link CCTDataDecodeError} if a SameAddress provider answers a remote token that is not
   * valid for the remote chain's family
   * @example
   * ```typescript
   * const result = await cct.getMultiTokenPoolProvider({ provider: '0xUidProvider...', tokenAddress: '0xToken...' })
   * ```
   */
  getMultiTokenPoolProvider(
    opts: GetMultiTokenPoolProviderParams,
  ): Promise<GetMultiTokenPoolProviderResult> {
    return this.#getMultiTokenPoolProvider.query(this.chain, opts)
  }

  /**
   * Reads every policy name per record type, including unused ones.
   * @remarks Read-only: needs no wallet and builds no transaction.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC)
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PCM, or `poolAddress` is not
   * a multi-token pool
   * @throws {@link CCTContractVersionUnsupportedError} if a version is unknown
   * @example
   * ```typescript
   * const result = await cct.getMultiTokenPoolPolicyNames({ poolAddress: '0xMultiTokenPool...' })
   * ```
   */
  getMultiTokenPoolPolicyNames(
    opts: PoolConfigManagerTarget,
  ): Promise<GetMultiTokenPoolPolicyNamesResult> {
    return this.#getMultiTokenPoolPolicyNames.query(this.chain, opts)
  }

  /**
   * Reads a connection policy, its remote token address provider and its records.
   * @remarks `tokenCount` is the blast radius of a write to it. An unknown policy (a mistyped name)
   * reads `exists: false`; a defined policy with no records reads `exists: true`.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC)
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PCM, or `poolAddress` is not
   * a multi-token pool
   * @throws {@link CCTContractVersionUnsupportedError} if a version is unknown
   * @throws {@link CCTDataDecodeError} if a stored remote address is not valid for its chain's
   * family
   * @example
   * ```typescript
   * const policy = await cct.getMultiTokenPoolConnectionPolicy({
   *   poolAddress: '0xMultiTokenPool...',
   *   policyName: 'default',
   * })
   * if (!policy.exists) throw new Error(`no connection policy named ${policy.policyName}`)
   * // connection records are per chain only: a connection policy has no chain-0 default
   * const toSolana = policy.records.find((r) => r.remoteChainSelector === 16423721717087811551n)
   * ```
   * @see {@link SolanaTokenManager.getPoolGroupPolicy} (Solana)
   * @see {@link SolanaTokenManager.getPoolGroupPolicyChainRecord} (Solana)
   */
  getMultiTokenPoolConnectionPolicy(
    opts: GetMultiTokenPoolPolicyParams,
  ): Promise<GetMultiTokenPoolConnectionPolicyResult> {
    return this.#getMultiTokenPoolConnectionPolicy.query(this.chain, opts)
  }

  /**
   * Reads a remote pool policy and its records.
   * @remarks `tokenCount` is the blast radius of a write to it. An unknown policy (a mistyped name)
   * reads `exists: false`; a defined policy with no records reads `exists: true`.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC)
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PCM, or `poolAddress` is not
   * a multi-token pool
   * @throws {@link CCTContractVersionUnsupportedError} if a version is unknown
   * @throws {@link CCTDataDecodeError} if a stored remote address is not valid for its chain's
   * family
   * @example
   * ```typescript
   * const result = await cct.getMultiTokenPoolRemotePoolPolicy({ poolAddress: '0xMultiTokenPool...', policyName: 'default' })
   * ```
   * @see {@link SolanaTokenManager.getPoolGroupPolicy} (Solana)
   * @see {@link SolanaTokenManager.getPoolGroupPolicyChainRecord} (Solana)
   */
  getMultiTokenPoolRemotePoolPolicy(
    opts: GetMultiTokenPoolPolicyParams,
  ): Promise<GetMultiTokenPoolRemotePoolPolicyResult> {
    return this.#getMultiTokenPoolRemotePoolPolicy.query(this.chain, opts)
  }

  /**
   * Reads a rate limit policy, its decimals and its records.
   * @remarks `tokenCount` is the blast radius of a write to it. An unknown policy (a mistyped name)
   * reads `exists: false`; a defined policy with no records reads `exists: true`.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC)
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PCM, or `poolAddress` is not
   * a multi-token pool
   * @throws {@link CCTContractVersionUnsupportedError} if a version is unknown
   * @example
   * ```typescript
   * const result = await cct.getMultiTokenPoolRateLimitPolicy({ poolAddress: '0xMultiTokenPool...', policyName: 'default' })
   * ```
   * @see {@link SolanaTokenManager.getPoolGroupPolicy} (Solana)
   * @see {@link SolanaTokenManager.getPoolGroupPolicyChainRecord} (Solana)
   */
  getMultiTokenPoolRateLimitPolicy(
    opts: GetMultiTokenPoolPolicyParams,
  ): Promise<GetMultiTokenPoolRateLimitPolicyResult> {
    return this.#getMultiTokenPoolRateLimitPolicy.query(this.chain, opts)
  }

  /**
   * Reads a fee policy and its records.
   * @remarks `tokenCount` is the blast radius of a write to it. An unknown policy (a mistyped name)
   * reads `exists: false`; a defined policy with no records reads `exists: true`.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC)
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PCM, or `poolAddress` is not
   * a multi-token pool
   * @throws {@link CCTContractVersionUnsupportedError} if a version is unknown
   * @example
   * ```typescript
   * const result = await cct.getMultiTokenPoolFeePolicy({ poolAddress: '0xMultiTokenPool...', policyName: 'default' })
   * ```
   * @see {@link SolanaTokenManager.getPoolGroupPolicy} (Solana)
   * @see {@link SolanaTokenManager.getPoolGroupPolicyChainRecord} (Solana)
   */
  getMultiTokenPoolFeePolicy(
    opts: GetMultiTokenPoolPolicyParams,
  ): Promise<GetMultiTokenPoolFeePolicyResult> {
    return this.#getMultiTokenPoolFeePolicy.query(this.chain, opts)
  }

  /**
   * Reads a destination overhead policy and its records.
   * @remarks `tokenCount` is the blast radius of a write to it. An unknown policy (a mistyped name)
   * reads `exists: false`; a defined policy with no records reads `exists: true`.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC)
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PCM, or `poolAddress` is not
   * a multi-token pool
   * @throws {@link CCTContractVersionUnsupportedError} if a version is unknown
   * @example
   * ```typescript
   * const result = await cct.getMultiTokenPoolDestOverheadPolicy({ poolAddress: '0xMultiTokenPool...', policyName: 'default' })
   * ```
   * @see {@link SolanaTokenManager.getPoolGroupPolicy} (Solana)
   * @see {@link SolanaTokenManager.getPoolGroupPolicyChainRecord} (Solana)
   */
  getMultiTokenPoolDestOverheadPolicy(
    opts: GetMultiTokenPoolPolicyParams,
  ): Promise<GetMultiTokenPoolDestOverheadPolicyResult> {
    return this.#getMultiTokenPoolDestOverheadPolicy.query(this.chain, opts)
  }

  /**
   * Reads a security policy and its records.
   * @remarks `tokenCount` is the blast radius of a write to it. An unknown policy (a mistyped name)
   * reads `exists: false`; a defined policy with no records reads `exists: true`.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC)
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PCM, or `poolAddress` is not
   * a multi-token pool
   * @throws {@link CCTContractVersionUnsupportedError} if a version is unknown
   * @example
   * ```typescript
   * const result = await cct.getMultiTokenPoolSecurityPolicy({ poolAddress: '0xMultiTokenPool...', policyName: 'default' })
   * ```
   * @see {@link SolanaTokenManager.getPoolGroupPolicy} (Solana)
   * @see {@link SolanaTokenManager.getPoolGroupPolicyChainRecord} (Solana)
   */
  getMultiTokenPoolSecurityPolicy(
    opts: GetMultiTokenPoolPolicyParams,
  ): Promise<GetMultiTokenPoolSecurityPolicyResult> {
    return this.#getMultiTokenPoolSecurityPolicy.query(this.chain, opts)
  }

  /**
   * Reads a connection policy's subset tokens for one chain, every page at one block.
   * @remarks The subset is kept while `onlySubsetTokens` is `false`.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC)
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PCM, or `poolAddress` is not
   * a multi-token pool
   * @throws {@link CCTContractVersionUnsupportedError} if a version is unknown
   * @example
   * ```typescript
   * const result = await cct.getMultiTokenPoolSubsetTokens({ poolAddress: '0xMultiTokenPool...', policyName: 'default', remoteChainSelector: 16015286601757825753n })
   * ```
   */
  getMultiTokenPoolSubsetTokens(
    opts: GetMultiTokenPoolSubsetTokensParams,
  ): Promise<GetMultiTokenPoolSubsetTokensResult> {
    return this.#getMultiTokenPoolSubsetTokens.query(this.chain, opts)
  }

  /**
   * Reads a token's inline records, including chains with no lane.
   * @remarks Read-only: needs no wallet and builds no transaction.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC)
   * @throws {@link CCTContractTypeInvalidError} if the target is not a PCM, or `poolAddress` is not
   * a multi-token pool
   * @throws {@link CCTContractVersionUnsupportedError} if a version is unknown
   * @throws {@link CCTDataDecodeError} if a stored remote address is not valid for its chain's
   * family
   * @example
   * ```typescript
   * const result = await cct.getMultiTokenPoolInlineConfigs({ poolAddress: '0xMultiTokenPool...', tokenAddress: '0xToken...' })
   * ```
   * @see {@link SolanaTokenManager.getPoolGroupLane} (Solana)
   */
  getMultiTokenPoolInlineConfigs(
    opts: GetMultiTokenPoolInlineConfigsParams,
  ): Promise<GetMultiTokenPoolInlineConfigsResult> {
    return this.#getMultiTokenPoolInlineConfigs.query(this.chain, opts)
  }
}

export type * from './token-admin-registry/operations/index.ts'
export type * from './token/operations/index.ts'
export type * from './token-pool/operations/index.ts'
/**
 * `GetTokenPoolRemotesResult` is a `Record<string, TokenPoolRemote>`, so a caller cannot name a
 * single lane's type without these. Declared in `../../chain.ts` (shared with the core
 * `Chain.getTokenPoolRemotes`), re-exported here so this entry point is self-sufficient.
 */
export type { RateLimiterState, TokenPoolRemote, TokenTransferFeeConfig } from '../../chain.ts'
export type { RateLimitConfig } from './token-pool/rate-limit.ts'
// Pool taxonomy and the types public op params and results reference. The `read*`, `assert*` and
// `resolve*` helpers in each `contracts.ts` stay internal: they skip param validation and version
// gating, so callers go through the query ops.
export type {
  BurnMintTokenPoolType,
  DeployableTokenPoolType,
  LaneTokenTransferFeeConfig,
  LockReleaseTokenPoolType,
  LockboxConfig,
  TokenBucket,
  TokenPoolDynamicConfig,
  TokenPoolFamily,
  TokenPoolFee,
  TokenPoolRateLimiterState,
  TokenPoolType,
  USDCTokenPoolType,
  USDCTokenPoolVersion,
} from './token-pool/contracts.ts'
export {
  DEPLOYABLE_TOKEN_POOL_TYPES,
  LegacyUSDCTokenPoolVersion,
  TOKEN_POOL_FAMILIES,
  TOKEN_POOL_TYPES,
  TokenPoolVersion,
  USDC_TOKEN_POOL_TYPES,
  getTokenPoolFamily,
  isDeployableTokenPoolType,
  isLockReleaseTokenPoolType,
  isTokenPoolType,
  isTokenPoolVersion,
} from './token-pool/contracts.ts'
export type * from './lockbox/operations/index.ts'
export type * from './advanced-pool-hooks/operations/index.ts'
export type {
  AdvancedPoolHooksTarget,
  CCVConfig,
  CCVConfigUpdate,
} from './advanced-pool-hooks/contracts.ts'
export type {
  DeployTokenAndTokenPoolViaFactoryParams,
  DeployTokenPoolWithExistingTokenViaFactoryParams,
  FactoryDeploy,
  FactoryDeployCommon,
  FactoryRateLimiterConfig,
  FactoryRemoteChainConfig,
  FactoryRemoteTokenPool,
  FactoryTokenPoolType,
} from './token-pool-factory/deploy.ts'
export type { FactoryPoolFamily } from './token-pool-factory/predict.ts'
export {
  deployTokenAndTokenPoolViaFactory,
  deployTokenAndTokenPoolViaFactoryUnchecked,
  deployTokenPoolWithExistingTokenViaFactory,
  deployTokenPoolWithExistingTokenViaFactoryUnchecked,
} from './token-pool-factory/deploy.ts'
export type {
  DeployArtifact,
  DeployResult,
  EVMExecuteParams,
  ExplorerVerificationInput,
} from './operation.ts'
export type { TransactionResult } from '../operation.ts'
export type { SimulateEVMTxOptions, SimulateEVMTxResult } from './simulate.ts'
export { simulateEVMTx } from './simulate.ts'
// Multi-token pool (MTTP) taxonomy, the op map and the shared cross-family shapes. The resolvers in
// `multi-token-pool/contracts.ts` stay internal, as the pool ones do.
export type {
  LockOrBurnFlavor,
  MultiTokenPoolContractType,
  MultiTokenPoolHooksType,
  MultiTokenPoolOperationName,
  MultiTokenPoolOperationTarget,
  MultiTokenPoolProviderType,
  MultiTokenPoolType,
  PendingOwner,
  PolicyStoreType,
  PoolConfigManagerGrantableRole,
  PoolConfigManagerRole,
} from './multi-token-pool/contracts.ts'
export {
  LOCK_OR_BURN_FLAVORS,
  MULTI_TOKEN_POOL_HOOKS_TYPES,
  MULTI_TOKEN_POOL_OPERATIONS,
  MULTI_TOKEN_POOL_PROVIDER_TYPES,
  MULTI_TOKEN_POOL_TYPES,
  MultiTokenPoolVersion,
  POLICY_STORE_TYPES,
  POOL_CONFIG_MANAGER_ROLES,
  isPoolConfigManagerRole,
  isSupportedMultiTokenPoolType,
} from './multi-token-pool/contracts.ts'
export type * from '../multi-token-pool.ts'
export type * from './multi-token-pool/operations/index.ts'
export type * from './pool-config-manager/operations/index.ts'
// the shared shapes of every PoolConfigManager write
export type {
  MultiTokenPoolGuardOptions,
  MultiTokenPoolSimulatedFrom,
  MultiTokenPoolTransactionResult,
  MultiTokenPoolUnsignedTx,
  MultiTokenPoolWriteGuards,
  PoolConfigManagerWriteParams,
} from './pool-config-manager/write-operation.ts'
// the shapes every multi-token pool write shares, whatever its target
export type {
  MultiTokenPoolFollowUp,
  MultiTokenPoolUnsealedTransactionResult,
  MultiTokenPoolUnsealedUnsignedTx,
  MultiTokenPoolWriteImpact,
} from './multi-token-pool/write-operation.ts'
export type * from './policy-store/operations/index.ts'
export type * from './multi-token-pool-hooks/operations/index.ts'
export type * from './multi-token-pool-providers/operations/index.ts'
export type * from './pool-config-manager/records.ts'
export type * from './multi-token-pool/planners/index.ts'
export {
  MULTI_TOKEN_POOL_CHAIN_ENABLEMENT_STEPS,
  MULTI_TOKEN_POOL_LANE_CLOSURE_STEPS,
  MULTI_TOKEN_POOL_MIGRATION_STEPS,
  MULTI_TOKEN_POOL_TOKEN_ONBOARDING_STEPS,
  MULTI_TOKEN_POOL_TOKEN_REMOVAL_STEPS,
  POOL_CONFIG_MANAGER_REPLACEMENT_STEPS,
  toSafeTransactions,
} from './multi-token-pool/planners/index.ts'
export type {
  MultiTokenPoolLaneDirections,
  PolicyName,
  PoolConfigManagerTarget,
} from './pool-config-manager/contracts.ts'
export {
  MULTI_TOKEN_POOL_LANE_CHECKS,
  MULTI_TOKEN_POOL_STEP_SIGNER_KINDS,
  parseMultiTokenPoolSnapshot,
  serializeMultiTokenPoolSnapshot,
} from '../multi-token-pool.ts'
