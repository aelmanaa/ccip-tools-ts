/**
 * Solana Cross-Chain Token (CCT) admin operations.
 *
 * @packageDocumentation
 */

import type { Connection } from '@solana/web3.js'

// core SolanaChain reads pool-group lanes (send pre-flight) through this registration
import './pool-group/register.ts'

import type { ChainContext } from '../../chain.ts'
import { ChainFamily } from '../../networks.ts'
import type { SolanaChain } from '../../solana/index.ts'
import type { UnsignedSolanaTx } from '../../solana/types.ts'
import type {
  MultiTokenPoolLane,
  MultiTokenPoolLaneCheckResult,
  MultiTokenPoolSnapshotCheck,
  MultiTokenPoolTransferQuote,
  SolanaCheckMultiTokenPoolLaneParams,
  SolanaGetMultiTokenPoolTransferQuoteParams,
  SolanaMultiTokenPoolLaneParams,
} from '../multi-token-pool.ts'
import { TokenManager } from '../token-manager.ts'
import {
  type ExecuteOnboardTokenParams,
  type ExecuteOnboardTokenResult,
  type GenerateOnboardTokenParams,
  type GenerateOnboardTokenResult,
  type TokenOnboardingPlan,
  OnboardToken,
} from './onboarding/onboard-token.ts'
import type { SolanaExecuteParams } from './operation.ts'
import { POOL_GROUP_BIND_OPERATIONS } from './pool-group/operations/bind-members.ts'
import { POOL_GROUP_BINDING_OPERATIONS } from './pool-group/operations/binding.ts'
import { POOL_GROUP_CHAIN_OPERATIONS } from './pool-group/operations/chains.ts'
import { POOL_GROUP_DRIVEN_LANE_OPERATIONS } from './pool-group/operations/driven-lanes.ts'
import { POOL_GROUP_FEE_CLAIM_OPERATIONS } from './pool-group/operations/fee-claim-exits.ts'
import { GetPoolGroupFeeClaim } from './pool-group/operations/fee-claims.ts'
import { POOL_GROUP_FEE_TOKEN_OPERATIONS } from './pool-group/operations/fee-tokens.ts'
import { GetPoolGroupRoleHolders } from './pool-group/operations/get-pool-group.ts'
import {
  GetPoolGroupGovernanceDelays,
  POOL_GROUP_EXIT_OPERATIONS,
} from './pool-group/operations/group-exit.ts'
import {
  GetPoolGroupChains,
  GetPoolGroupSync,
  POOL_GROUP_FENCE_OPERATIONS,
} from './pool-group/operations/group-sync.ts'
import { POOL_GROUP_HOOK_OPERATIONS } from './pool-group/operations/hook-writes.ts'
import {
  CheckMultiTokenPoolLane,
  CheckPoolGroupSnapshot,
  GetMultiTokenPoolLane,
  GetMultiTokenPoolTransferQuote,
  GetPoolGroup,
  GetPoolGroupChain,
  GetPoolGroupFeatures,
  GetPoolGroupHooks,
  GetPoolGroupLane,
  GetPoolGroupLanes,
  GetPoolGroupListEntries,
  GetPoolGroupMembers,
  GetPoolGroupPolicy,
  GetPoolGroupPolicyChainRecord,
  GetPoolGroupRequiredCCVs,
  GetPoolGroupTokenMembership,
  GetPoolGroupTransactionEvents,
  GetTokenPoolGlobalConfig,
  HasPoolGroupListEntry,
} from './pool-group/operations/index.ts'
import { POOL_GROUP_LANE_OPERATIONS } from './pool-group/operations/lanes.ts'
import {
  POOL_GROUP_LIFECYCLE_OPERATIONS,
  runPoolGroupMigrationRunbook,
} from './pool-group/operations/lifecycle.ts'
import { POOL_GROUP_MEMBER_ADMIN_OPERATIONS } from './pool-group/operations/member-admin.ts'
import { POOL_GROUP_MEMBER_CCV_OPERATIONS } from './pool-group/operations/member-ccvs.ts'
import {
  GetPoolGroupUnresyncableExitPlan,
  POOL_GROUP_MEMBER_POLICY_OPERATIONS,
} from './pool-group/operations/member-policies.ts'
import { POOL_GROUP_MEMBERSHIP_OPERATIONS } from './pool-group/operations/membership.ts'
import { POOL_GROUP_MIGRATION_OPERATIONS } from './pool-group/operations/migration.ts'
import { POOL_GROUP_PAUSE_OPERATIONS } from './pool-group/operations/pauses.ts'
import { POOL_GROUP_POLICY_OPERATIONS } from './pool-group/operations/policies.ts'
import { POOL_GROUP_PROVIDER_OPERATIONS } from './pool-group/operations/providers.ts'
import { POOL_GROUP_RECORD_OPERATIONS } from './pool-group/operations/record-entries.ts'
import { GetPoolGroupLaneRecordLevels } from './pool-group/operations/record-levels.ts'
import { POOL_GROUP_MEMBER_STATE_OPERATIONS } from './pool-group/operations/router-rmn.ts'
import { POOL_GROUP_SECURITY_OPERATIONS } from './pool-group/operations/security.ts'
import {
  GetPoolGroupTokenPausePlan,
  POOL_GROUP_TOKEN_PAUSE_OPERATIONS,
} from './pool-group/operations/token-pause.ts'
import {
  SOLANA_MULTI_TOKEN_POOL_PLANNERS,
  getPoolGroupParityStatus,
} from './pool-group/planners/index.ts'
import type {
  ExecuteBindPoolGroupRateLimitDecimalsParams,
  ExecuteCloseMultiTokenPoolLaneParams,
  ExecuteEnableMultiTokenPoolChainParams,
  ExecuteMigratePoolGroupToParityParams,
  ExecuteOnboardMultiTokenPoolTokensParams,
  ExecutePoolGroupPlanResult,
  ExecuteRemoveMultiTokenPoolTokenParams,
  GenerateBindPoolGroupRateLimitDecimalsParams,
  GenerateCloseMultiTokenPoolLaneParams,
  GenerateEnableMultiTokenPoolChainParams,
  GenerateMigratePoolGroupToParityParams,
  GenerateOnboardMultiTokenPoolTokensParams,
  GeneratePoolGroupPlanResult,
  GenerateRemoveMultiTokenPoolTokenParams,
  GetPoolGroupParityStatusParams,
  PoolGroupChainEnablementStepName,
  PoolGroupLeaveStepName,
  PoolGroupOnboardingStepName,
  PoolGroupParityMigrationStepName,
  PoolGroupParityStatus,
  PoolGroupPlan,
  PoolGroupRateLimitBindingStepName,
} from './pool-group/planners/types.ts'
import { GetPoolGroup2iState } from './pool-group/planners/upgrade-status.ts'
import type {
  CheckPoolGroupSnapshotParams,
  GetPoolGroup2iStateParams,
  GetPoolGroup2iStateResult,
  GetPoolGroupChainParams,
  GetPoolGroupChainResult,
  GetPoolGroupChainsParams,
  GetPoolGroupChainsResult,
  GetPoolGroupFeaturesParams,
  GetPoolGroupFeeClaimParams,
  GetPoolGroupFeeClaimResult,
  GetPoolGroupGovernanceDelaysParams,
  GetPoolGroupGovernanceDelaysResult,
  GetPoolGroupHooksParams,
  GetPoolGroupHooksResult,
  GetPoolGroupLaneParams,
  GetPoolGroupLaneRecordLevelsParams,
  GetPoolGroupLaneRecordLevelsResult,
  GetPoolGroupLaneResult,
  GetPoolGroupLanesParams,
  GetPoolGroupListEntriesParams,
  GetPoolGroupListEntriesResult,
  GetPoolGroupMembersParams,
  GetPoolGroupMembersResult,
  GetPoolGroupParams,
  GetPoolGroupPolicyChainRecordParams,
  GetPoolGroupPolicyChainRecordResult,
  GetPoolGroupPolicyParams,
  GetPoolGroupPolicyResult,
  GetPoolGroupRequiredCCVsParams,
  GetPoolGroupRequiredCCVsResult,
  GetPoolGroupResult,
  GetPoolGroupRoleHoldersParams,
  GetPoolGroupRoleHoldersResult,
  GetPoolGroupSyncParams,
  GetPoolGroupSyncResult,
  GetPoolGroupTokenMembershipParams,
  GetPoolGroupTokenMembershipResult,
  GetPoolGroupTokenPausePlanParams,
  GetPoolGroupTokenPausePlanResult,
  GetPoolGroupTransactionEventsParams,
  GetPoolGroupTransactionEventsResult,
  GetPoolGroupUnresyncableExitPlanParams,
  GetPoolGroupUnresyncableExitPlanResult,
  GetTokenPoolGlobalConfigParams,
  GetTokenPoolGlobalConfigResult,
  HasPoolGroupListEntryParams,
  PoolGroupFeature,
} from './pool-group/types.ts'
import type {
  ExecuteAcceptPoolGroupListAdminParams,
  ExecuteAcceptPoolGroupListAdminResult,
  ExecuteAcceptPoolGroupOwnershipParams,
  ExecuteAcceptPoolGroupOwnershipResult,
  ExecuteActivatePoolGroupCCVsNowParams,
  ExecuteActivatePoolGroupCCVsNowResult,
  ExecuteAddPoolGroupChainParams,
  ExecuteAddPoolGroupChainResult,
  ExecuteApplyPoolGroupListUpdatesParams,
  ExecuteApplyPoolGroupListUpdatesResult,
  ExecuteAssignPoolGroupLanePoliciesParams,
  ExecuteAssignPoolGroupLanePoliciesResult,
  ExecuteAssignPoolGroupMemberPoliciesParams,
  ExecuteAssignPoolGroupMemberPoliciesResult,
  ExecuteBindPoolGroupMembersParams,
  ExecuteBindPoolGroupMembersResult,
  ExecuteCancelPoolGroupOwnershipTransferParams,
  ExecuteCancelPoolGroupOwnershipTransferResult,
  ExecuteChangePoolGroupAdminDelayParams,
  ExecuteChangePoolGroupAdminDelayResult,
  ExecuteClearPoolGroupRecordLegacyPoolsParams,
  ExecuteClearPoolGroupRecordLegacyPoolsResult,
  ExecuteClosePoolGroupExitNoticeParams,
  ExecuteClosePoolGroupExitNoticeResult,
  ExecuteClosePoolGroupLanesParams,
  ExecuteClosePoolGroupLanesResult,
  ExecuteClosePoolGroupMembersParams,
  ExecuteClosePoolGroupMembersResult,
  ExecuteClosePoolGroupPolicyChainRecordParams,
  ExecuteClosePoolGroupPolicyChainRecordResult,
  ExecuteClosePoolGroupPolicyParams,
  ExecuteClosePoolGroupPolicyResult,
  ExecuteCreatePoolGroupAllowlistParams,
  ExecuteCreatePoolGroupAllowlistResult,
  ExecuteCreatePoolGroupBlocklistParams,
  ExecuteCreatePoolGroupBlocklistResult,
  ExecuteCreatePoolGroupParams,
  ExecuteCreatePoolGroupPolicyParams,
  ExecuteCreatePoolGroupPolicyResult,
  ExecuteCreatePoolGroupResult,
  ExecuteDetachPoolGroupMemberLanesParams,
  ExecuteDetachPoolGroupMemberLanesResult,
  ExecuteEditPoolGroupPolicyChainRecordParams,
  ExecuteEditPoolGroupPolicyChainRecordResult,
  ExecuteFilePoolGroupExitNoticeParams,
  ExecuteFilePoolGroupExitNoticeResult,
  ExecuteFlipPoolGroupEngineScopeParams,
  ExecuteFlipPoolGroupEngineScopeResult,
  ExecuteGrantPoolGroupRoleParams,
  ExecuteGrantPoolGroupRoleResult,
  ExecuteInheritPoolGroupDefaultParams,
  ExecuteInheritPoolGroupDefaultResult,
  ExecuteInitPoolGroupLaneFtfBucketsParams,
  ExecuteInitPoolGroupLaneFtfBucketsResult,
  ExecuteInitPoolGroupLanesParams,
  ExecuteInitPoolGroupLanesResult,
  ExecuteInitPoolGroupPolicyChainRecordParams,
  ExecuteInitPoolGroupPolicyChainRecordResult,
  ExecuteJoinPoolGroupParams,
  ExecuteJoinPoolGroupResult,
  ExecuteLinkPoolGroupLanesParams,
  ExecuteLinkPoolGroupLanesResult,
  ExecuteMaterializePoolGroupLanesParams,
  ExecuteMaterializePoolGroupLanesResult,
  ExecuteMigratePoolGroupLanesParams,
  ExecuteMigratePoolGroupLanesResult,
  ExecuteMigratePoolGroupParams,
  ExecuteMigratePoolGroupRecordsParams,
  ExecuteMigratePoolGroupRecordsResult,
  ExecuteMigratePoolGroupResult,
  ExecuteProvePoolGroupLaneUidParams,
  ExecuteProvePoolGroupLaneUidResult,
  ExecuteReleasePoolGroupFeeClaimParams,
  ExecuteReleasePoolGroupFeeClaimResult,
  ExecuteReleasePoolGroupLeftSlotParams,
  ExecuteReleasePoolGroupLeftSlotResult,
  ExecuteRemovePoolGroupChainParams,
  ExecuteRemovePoolGroupChainResult,
  ExecuteRenouncePoolGroupOwnershipParams,
  ExecuteRenouncePoolGroupOwnershipResult,
  ExecuteRenouncePoolGroupRoleParams,
  ExecuteRenouncePoolGroupRoleResult,
  ExecuteResetPoolGroupLaneBucketsParams,
  ExecuteResetPoolGroupLaneBucketsResult,
  ExecuteResetPoolGroupPolicySecurityParams,
  ExecuteResetPoolGroupPolicySecurityResult,
  ExecuteResyncPoolGroupMemberLanesParams,
  ExecuteResyncPoolGroupMemberLanesResult,
  ExecuteRevokePoolGroupRoleParams,
  ExecuteRevokePoolGroupRoleResult,
  ExecuteRollbackPoolGroupAdminDelayParams,
  ExecuteRollbackPoolGroupAdminDelayResult,
  ExecuteSchedulePoolGroupCCVsParams,
  ExecuteSchedulePoolGroupCCVsResult,
  ExecuteSetMultiTokenPoolRouterParams,
  ExecuteSetMultiTokenPoolRouterResult,
  ExecuteSetPoolGroupAllowDroppingDefaultCCVsParams,
  ExecuteSetPoolGroupAllowDroppingDefaultCCVsResult,
  ExecuteSetPoolGroupChainLanesParams,
  ExecuteSetPoolGroupChainLanesResult,
  ExecuteSetPoolGroupChainPauseParams,
  ExecuteSetPoolGroupChainPauseResult,
  ExecuteSetPoolGroupChainPolicyParams,
  ExecuteSetPoolGroupChainPolicyResult,
  ExecuteSetPoolGroupDefaultParams,
  ExecuteSetPoolGroupDefaultResult,
  ExecuteSetPoolGroupFeeRecipientParams,
  ExecuteSetPoolGroupFeeRecipientResult,
  ExecuteSetPoolGroupFeeTokensParams,
  ExecuteSetPoolGroupFeeTokensResult,
  ExecuteSetPoolGroupFenceParams,
  ExecuteSetPoolGroupFenceResult,
  ExecuteSetPoolGroupHookConfigParams,
  ExecuteSetPoolGroupHookConfigResult,
  ExecuteSetPoolGroupLanePauseParams,
  ExecuteSetPoolGroupLanePauseResult,
  ExecuteSetPoolGroupLanePoolDataParams,
  ExecuteSetPoolGroupLanePoolDataResult,
  ExecuteSetPoolGroupMemberLaneInlineParams,
  ExecuteSetPoolGroupMemberLaneInlineResult,
  ExecuteSetPoolGroupMemberRemoteTokensParams,
  ExecuteSetPoolGroupMemberRemoteTokensResult,
  ExecuteSetPoolGroupMemberRmnParams,
  ExecuteSetPoolGroupMemberRmnResult,
  ExecuteSetPoolGroupParityCutoverParams,
  ExecuteSetPoolGroupParityCutoverResult,
  ExecuteSetPoolGroupPauseParams,
  ExecuteSetPoolGroupPauseResult,
  ExecuteSetPoolGroupPolicyChainLanesParams,
  ExecuteSetPoolGroupPolicyChainLanesResult,
  ExecuteSetPoolGroupPolicyDefaultParams,
  ExecuteSetPoolGroupPolicyDefaultResult,
  ExecuteSetPoolGroupPolicyEngineParams,
  ExecuteSetPoolGroupPolicyEngineResult,
  ExecuteSetPoolGroupPolicyRateLimitBucketParams,
  ExecuteSetPoolGroupPolicyRateLimitBucketResult,
  ExecuteSetPoolGroupPolicyRemotePoolEntryParams,
  ExecuteSetPoolGroupPolicyRemotePoolEntryResult,
  ExecuteSetPoolGroupProvidersParams,
  ExecuteSetPoolGroupProvidersResult,
  ExecuteSetPoolGroupRateLimitDecimalsParams,
  ExecuteSetPoolGroupRateLimitDecimalsResult,
  ExecuteSetPoolGroupSendBudgetParams,
  ExecuteSetPoolGroupSendBudgetResult,
  ExecuteSetPoolGroupSettingsParams,
  ExecuteSetPoolGroupSettingsResult,
  ExecuteSetPoolGroupTokenPauseParams,
  ExecuteSetPoolGroupTokenPauseResult,
  ExecuteStampPoolGroupLaneRateLimitsParams,
  ExecuteStampPoolGroupLaneRateLimitsResult,
  ExecuteSweepPoolGroupFeeClaimParams,
  ExecuteSweepPoolGroupFeeClaimResult,
  ExecuteSyncPoolGroupCCVsParams,
  ExecuteSyncPoolGroupCCVsResult,
  ExecuteSyncPoolGroupMemberCCVsParams,
  ExecuteSyncPoolGroupMemberCCVsResult,
  ExecuteSyncPoolGroupPolicyCCVsParams,
  ExecuteSyncPoolGroupPolicyCCVsResult,
  ExecuteSyncPoolGroupRecordsParams,
  ExecuteSyncPoolGroupRecordsResult,
  ExecuteTransferPoolGroupListAdminParams,
  ExecuteTransferPoolGroupListAdminResult,
  ExecuteTransferPoolGroupOwnershipParams,
  ExecuteTransferPoolGroupOwnershipResult,
  ExecuteUnlinkPoolGroupLanesParams,
  ExecuteUnlinkPoolGroupLanesResult,
  ExecuteWithdrawPoolGroupFeeEscrowParams,
  ExecuteWithdrawPoolGroupFeeEscrowResult,
  ExecuteWithdrawPoolGroupMemberFeeTokensParams,
  ExecuteWithdrawPoolGroupMemberFeeTokensResult,
  GenerateAcceptPoolGroupListAdminParams,
  GenerateAcceptPoolGroupListAdminResult,
  GenerateAcceptPoolGroupOwnershipParams,
  GenerateAcceptPoolGroupOwnershipResult,
  GenerateActivatePoolGroupCCVsNowParams,
  GenerateActivatePoolGroupCCVsNowResult,
  GenerateAddPoolGroupChainParams,
  GenerateAddPoolGroupChainResult,
  GenerateApplyPoolGroupListUpdatesParams,
  GenerateApplyPoolGroupListUpdatesResult,
  GenerateAssignPoolGroupLanePoliciesParams,
  GenerateAssignPoolGroupLanePoliciesResult,
  GenerateAssignPoolGroupMemberPoliciesParams,
  GenerateAssignPoolGroupMemberPoliciesResult,
  GenerateBindPoolGroupMembersParams,
  GenerateBindPoolGroupMembersResult,
  GenerateCancelPoolGroupOwnershipTransferParams,
  GenerateCancelPoolGroupOwnershipTransferResult,
  GenerateChangePoolGroupAdminDelayParams,
  GenerateChangePoolGroupAdminDelayResult,
  GenerateClearPoolGroupRecordLegacyPoolsParams,
  GenerateClearPoolGroupRecordLegacyPoolsResult,
  GenerateClosePoolGroupExitNoticeParams,
  GenerateClosePoolGroupExitNoticeResult,
  GenerateClosePoolGroupLanesParams,
  GenerateClosePoolGroupLanesResult,
  GenerateClosePoolGroupMembersParams,
  GenerateClosePoolGroupMembersResult,
  GenerateClosePoolGroupPolicyChainRecordParams,
  GenerateClosePoolGroupPolicyChainRecordResult,
  GenerateClosePoolGroupPolicyParams,
  GenerateClosePoolGroupPolicyResult,
  GenerateCreatePoolGroupAllowlistParams,
  GenerateCreatePoolGroupAllowlistResult,
  GenerateCreatePoolGroupBlocklistParams,
  GenerateCreatePoolGroupBlocklistResult,
  GenerateCreatePoolGroupParams,
  GenerateCreatePoolGroupPolicyParams,
  GenerateCreatePoolGroupPolicyResult,
  GenerateCreatePoolGroupResult,
  GenerateDetachPoolGroupMemberLanesParams,
  GenerateDetachPoolGroupMemberLanesResult,
  GenerateEditPoolGroupPolicyChainRecordParams,
  GenerateEditPoolGroupPolicyChainRecordResult,
  GenerateFilePoolGroupExitNoticeParams,
  GenerateFilePoolGroupExitNoticeResult,
  GenerateFlipPoolGroupEngineScopeParams,
  GenerateFlipPoolGroupEngineScopeResult,
  GenerateGrantPoolGroupRoleParams,
  GenerateGrantPoolGroupRoleResult,
  GenerateInheritPoolGroupDefaultParams,
  GenerateInheritPoolGroupDefaultResult,
  GenerateInitPoolGroupLaneFtfBucketsParams,
  GenerateInitPoolGroupLaneFtfBucketsResult,
  GenerateInitPoolGroupLanesParams,
  GenerateInitPoolGroupLanesResult,
  GenerateInitPoolGroupPolicyChainRecordParams,
  GenerateInitPoolGroupPolicyChainRecordResult,
  GenerateJoinPoolGroupParams,
  GenerateJoinPoolGroupResult,
  GenerateLinkPoolGroupLanesParams,
  GenerateLinkPoolGroupLanesResult,
  GenerateMaterializePoolGroupLanesParams,
  GenerateMaterializePoolGroupLanesResult,
  GenerateMigratePoolGroupLanesParams,
  GenerateMigratePoolGroupLanesResult,
  GenerateMigratePoolGroupParams,
  GenerateMigratePoolGroupRecordsParams,
  GenerateMigratePoolGroupRecordsResult,
  GenerateMigratePoolGroupResult,
  GenerateProvePoolGroupLaneUidParams,
  GenerateProvePoolGroupLaneUidResult,
  GenerateReleasePoolGroupFeeClaimParams,
  GenerateReleasePoolGroupFeeClaimResult,
  GenerateReleasePoolGroupLeftSlotParams,
  GenerateReleasePoolGroupLeftSlotResult,
  GenerateRemovePoolGroupChainParams,
  GenerateRemovePoolGroupChainResult,
  GenerateRenouncePoolGroupOwnershipParams,
  GenerateRenouncePoolGroupOwnershipResult,
  GenerateRenouncePoolGroupRoleParams,
  GenerateRenouncePoolGroupRoleResult,
  GenerateResetPoolGroupLaneBucketsParams,
  GenerateResetPoolGroupLaneBucketsResult,
  GenerateResetPoolGroupPolicySecurityParams,
  GenerateResetPoolGroupPolicySecurityResult,
  GenerateResyncPoolGroupMemberLanesParams,
  GenerateResyncPoolGroupMemberLanesResult,
  GenerateRevokePoolGroupRoleParams,
  GenerateRevokePoolGroupRoleResult,
  GenerateRollbackPoolGroupAdminDelayParams,
  GenerateRollbackPoolGroupAdminDelayResult,
  GenerateSchedulePoolGroupCCVsParams,
  GenerateSchedulePoolGroupCCVsResult,
  GenerateSetMultiTokenPoolRouterParams,
  GenerateSetMultiTokenPoolRouterResult,
  GenerateSetPoolGroupAllowDroppingDefaultCCVsParams,
  GenerateSetPoolGroupAllowDroppingDefaultCCVsResult,
  GenerateSetPoolGroupChainLanesParams,
  GenerateSetPoolGroupChainLanesResult,
  GenerateSetPoolGroupChainPauseParams,
  GenerateSetPoolGroupChainPauseResult,
  GenerateSetPoolGroupChainPolicyParams,
  GenerateSetPoolGroupChainPolicyResult,
  GenerateSetPoolGroupDefaultParams,
  GenerateSetPoolGroupDefaultResult,
  GenerateSetPoolGroupFeeRecipientParams,
  GenerateSetPoolGroupFeeRecipientResult,
  GenerateSetPoolGroupFeeTokensParams,
  GenerateSetPoolGroupFeeTokensResult,
  GenerateSetPoolGroupFenceParams,
  GenerateSetPoolGroupFenceResult,
  GenerateSetPoolGroupHookConfigParams,
  GenerateSetPoolGroupHookConfigResult,
  GenerateSetPoolGroupLanePauseParams,
  GenerateSetPoolGroupLanePauseResult,
  GenerateSetPoolGroupLanePoolDataParams,
  GenerateSetPoolGroupLanePoolDataResult,
  GenerateSetPoolGroupMemberLaneInlineParams,
  GenerateSetPoolGroupMemberLaneInlineResult,
  GenerateSetPoolGroupMemberRemoteTokensParams,
  GenerateSetPoolGroupMemberRemoteTokensResult,
  GenerateSetPoolGroupMemberRmnParams,
  GenerateSetPoolGroupMemberRmnResult,
  GenerateSetPoolGroupParityCutoverParams,
  GenerateSetPoolGroupParityCutoverResult,
  GenerateSetPoolGroupPauseParams,
  GenerateSetPoolGroupPauseResult,
  GenerateSetPoolGroupPolicyChainLanesParams,
  GenerateSetPoolGroupPolicyChainLanesResult,
  GenerateSetPoolGroupPolicyDefaultParams,
  GenerateSetPoolGroupPolicyDefaultResult,
  GenerateSetPoolGroupPolicyEngineParams,
  GenerateSetPoolGroupPolicyEngineResult,
  GenerateSetPoolGroupPolicyRateLimitBucketParams,
  GenerateSetPoolGroupPolicyRateLimitBucketResult,
  GenerateSetPoolGroupPolicyRemotePoolEntryParams,
  GenerateSetPoolGroupPolicyRemotePoolEntryResult,
  GenerateSetPoolGroupProvidersParams,
  GenerateSetPoolGroupProvidersResult,
  GenerateSetPoolGroupRateLimitDecimalsParams,
  GenerateSetPoolGroupRateLimitDecimalsResult,
  GenerateSetPoolGroupSendBudgetParams,
  GenerateSetPoolGroupSendBudgetResult,
  GenerateSetPoolGroupSettingsParams,
  GenerateSetPoolGroupSettingsResult,
  GenerateSetPoolGroupTokenPauseParams,
  GenerateSetPoolGroupTokenPauseResult,
  GenerateStampPoolGroupLaneRateLimitsParams,
  GenerateStampPoolGroupLaneRateLimitsResult,
  GenerateSweepPoolGroupFeeClaimParams,
  GenerateSweepPoolGroupFeeClaimResult,
  GenerateSyncPoolGroupCCVsParams,
  GenerateSyncPoolGroupCCVsResult,
  GenerateSyncPoolGroupMemberCCVsParams,
  GenerateSyncPoolGroupMemberCCVsResult,
  GenerateSyncPoolGroupPolicyCCVsParams,
  GenerateSyncPoolGroupPolicyCCVsResult,
  GenerateSyncPoolGroupRecordsParams,
  GenerateSyncPoolGroupRecordsResult,
  GenerateTransferPoolGroupListAdminParams,
  GenerateTransferPoolGroupListAdminResult,
  GenerateTransferPoolGroupOwnershipParams,
  GenerateTransferPoolGroupOwnershipResult,
  GenerateUnlinkPoolGroupLanesParams,
  GenerateUnlinkPoolGroupLanesResult,
  GenerateWithdrawPoolGroupFeeEscrowParams,
  GenerateWithdrawPoolGroupFeeEscrowResult,
  GenerateWithdrawPoolGroupMemberFeeTokensParams,
  GenerateWithdrawPoolGroupMemberFeeTokensResult,
  PoolGroupMigrationRunbookParams,
  PoolGroupMigrationRunbookResult,
} from './pool-group/write-types.ts'
import {
  type SerializeUnsignedTxOptions,
  type SerializedSolanaTxEncoding,
  type SolanaDurableNonce,
  serializeUnsignedSolanaTx,
} from './serialize.ts'
import {
  type ExecuteAcceptAdminParams,
  type ExecuteAcceptAdminResult,
  type ExecuteAppendToLookupTableParams,
  type ExecuteAppendToLookupTableResult,
  type ExecuteCreateLookupTableParams,
  type ExecuteCreateLookupTableResult,
  type ExecuteFreezeLookupTableParams,
  type ExecuteFreezeLookupTableResult,
  type ExecuteOwnerOverridePendingAdministratorParams,
  type ExecuteOwnerOverridePendingAdministratorResult,
  type ExecuteRegisterAdminParams,
  type ExecuteRegisterAdminResult,
  type ExecuteSetPoolInterfaceImplementationParams,
  type ExecuteSetPoolInterfaceImplementationResult,
  type ExecuteSetPoolParams,
  type ExecuteSetPoolResult,
  type ExecuteTransferAdminParams,
  type ExecuteTransferAdminResult,
  type ExecuteUpgradeTokenAdminRegistryParams,
  type ExecuteUpgradeTokenAdminRegistryResult,
  type GenerateAcceptAdminParams,
  type GenerateAcceptAdminResult,
  type GenerateAppendToLookupTableParams,
  type GenerateAppendToLookupTableResult,
  type GenerateCreateLookupTableParams,
  type GenerateCreateLookupTableResult,
  type GenerateFreezeLookupTableParams,
  type GenerateFreezeLookupTableResult,
  type GenerateOwnerOverridePendingAdministratorParams,
  type GenerateOwnerOverridePendingAdministratorResult,
  type GenerateRegisterAdminParams,
  type GenerateRegisterAdminResult,
  type GenerateSetPoolInterfaceImplementationParams,
  type GenerateSetPoolInterfaceImplementationResult,
  type GenerateSetPoolParams,
  type GenerateSetPoolResult,
  type GenerateTransferAdminParams,
  type GenerateTransferAdminResult,
  type GenerateUpgradeTokenAdminRegistryParams,
  type GenerateUpgradeTokenAdminRegistryResult,
  type GetSupportedTokensParams,
  type GetTokenAdminRegistryParams,
  type GetTokenAdminRegistryResult,
  AcceptAdmin,
  AppendToLookupTable,
  CreateLookupTable,
  FreezeLookupTable,
  GetSupportedTokens,
  GetTokenAdminRegistry,
  OwnerOverridePendingAdministrator,
  RegisterAdmin,
  SetPool,
  SetPoolInterfaceImplementation,
  TransferAdmin,
  UpgradeTokenAdminRegistry,
} from './token-admin-registry/operations/index.ts'
import {
  type ExecuteAcceptPoolOwnershipParams,
  type ExecuteAcceptPoolOwnershipResult,
  type ExecuteAppendRemotePoolAddressesParams,
  type ExecuteAppendRemotePoolAddressesResult,
  type ExecuteApplyChainUpdatesParams,
  type ExecuteApplyChainUpdatesResult,
  type ExecuteConfigureAllowlistParams,
  type ExecuteConfigureAllowlistResult,
  type ExecuteCreateTokenMultisigParams,
  type ExecuteCreateTokenMultisigResult,
  type ExecuteDeleteChainRemoteConfigParams,
  type ExecuteDeleteChainRemoteConfigResult,
  type ExecuteDeleteFastFinalityRateLimitParams,
  type ExecuteDeleteFastFinalityRateLimitResult,
  type ExecuteDeployTokenPoolParams,
  type ExecuteDeployTokenPoolResult,
  type ExecuteEditChainConfigV2Params,
  type ExecuteEditChainConfigV2Result,
  type ExecuteEditChainRemoteConfigParams,
  type ExecuteEditChainRemoteConfigResult,
  type ExecuteInitChainConfigV2Params,
  type ExecuteInitChainConfigV2Result,
  type ExecuteInitChainRemoteConfigParams,
  type ExecuteInitChainRemoteConfigResult,
  type ExecuteInitFastFinalityRateLimitParams,
  type ExecuteInitFastFinalityRateLimitResult,
  type ExecuteProvideLiquidityParams,
  type ExecuteProvideLiquidityResult,
  type ExecuteRemoveFromAllowlistParams,
  type ExecuteRemoveFromAllowlistResult,
  type ExecuteSetCanAcceptLiquidityParams,
  type ExecuteSetCanAcceptLiquidityResult,
  type ExecuteSetChainRateLimitParams,
  type ExecuteSetChainRateLimitResult,
  type ExecuteSetFastFinalityRateLimitParams,
  type ExecuteSetFastFinalityRateLimitResult,
  type ExecuteSetRateLimitAdminParams,
  type ExecuteSetRateLimitAdminResult,
  type ExecuteSetRebalancerParams,
  type ExecuteSetRebalancerResult,
  type ExecuteTransferPoolOwnershipParams,
  type ExecuteTransferPoolOwnershipResult,
  type ExecuteWithdrawFeeTokensParams,
  type ExecuteWithdrawFeeTokensResult,
  type ExecuteWithdrawLiquidityParams,
  type ExecuteWithdrawLiquidityResult,
  type GenerateAcceptPoolOwnershipParams,
  type GenerateAcceptPoolOwnershipResult,
  type GenerateAppendRemotePoolAddressesParams,
  type GenerateAppendRemotePoolAddressesResult,
  type GenerateApplyChainUpdatesParams,
  type GenerateApplyChainUpdatesResult,
  type GenerateConfigureAllowlistParams,
  type GenerateConfigureAllowlistResult,
  type GenerateCreateTokenMultisigParams,
  type GenerateCreateTokenMultisigResult,
  type GenerateDeleteChainRemoteConfigParams,
  type GenerateDeleteChainRemoteConfigResult,
  type GenerateDeleteFastFinalityRateLimitParams,
  type GenerateDeleteFastFinalityRateLimitResult,
  type GenerateDeployTokenPoolParams,
  type GenerateDeployTokenPoolResult,
  type GenerateEditChainConfigV2Params,
  type GenerateEditChainConfigV2Result,
  type GenerateEditChainRemoteConfigParams,
  type GenerateEditChainRemoteConfigResult,
  type GenerateInitChainConfigV2Params,
  type GenerateInitChainConfigV2Result,
  type GenerateInitChainRemoteConfigParams,
  type GenerateInitChainRemoteConfigResult,
  type GenerateInitFastFinalityRateLimitParams,
  type GenerateInitFastFinalityRateLimitResult,
  type GenerateProvideLiquidityParams,
  type GenerateProvideLiquidityResult,
  type GenerateRemoveFromAllowlistParams,
  type GenerateRemoveFromAllowlistResult,
  type GenerateSetCanAcceptLiquidityParams,
  type GenerateSetCanAcceptLiquidityResult,
  type GenerateSetChainRateLimitParams,
  type GenerateSetChainRateLimitResult,
  type GenerateSetFastFinalityRateLimitParams,
  type GenerateSetFastFinalityRateLimitResult,
  type GenerateSetRateLimitAdminParams,
  type GenerateSetRateLimitAdminResult,
  type GenerateSetRebalancerParams,
  type GenerateSetRebalancerResult,
  type GenerateTransferPoolOwnershipParams,
  type GenerateTransferPoolOwnershipResult,
  type GenerateWithdrawFeeTokensParams,
  type GenerateWithdrawFeeTokensResult,
  type GenerateWithdrawLiquidityParams,
  type GenerateWithdrawLiquidityResult,
  type GetCCVConfigParams,
  type GetCCVConfigResult,
  type GetTokenPoolRemotesParams,
  type GetTokenPoolRemotesResult,
  type GetTokenPoolStateParams,
  type GetTokenPoolStateResult,
  AcceptPoolOwnership,
  AppendRemotePoolAddresses,
  ApplyChainUpdates,
  ConfigureAllowlist,
  CreateTokenMultisig,
  DeleteChainRemoteConfig,
  DeleteFastFinalityRateLimit,
  DeployTokenPool,
  EditChainConfigV2,
  EditChainRemoteConfig,
  GetCCVConfig,
  GetTokenPoolRemotes,
  GetTokenPoolState,
  InitChainConfigV2,
  InitChainRemoteConfig,
  InitFastFinalityRateLimit,
  ProvideLiquidity,
  RemoveFromAllowlist,
  SetCanAcceptLiquidity,
  SetChainRateLimit,
  SetFastFinalityRateLimit,
  SetRateLimitAdmin,
  SetRebalancer,
  TransferPoolOwnership,
  WithdrawFeeTokens,
  WithdrawLiquidity,
} from './token-pool/operations/index.ts'
import {
  type ExecuteApproveTokenParams,
  type ExecuteApproveTokenResult,
  type ExecuteCreateTokenAccountParams,
  type ExecuteCreateTokenAccountResult,
  type ExecuteDeployTokenParams,
  type ExecuteDeployTokenResult,
  type ExecuteMintTokensParams,
  type ExecuteMintTokensResult,
  type ExecuteSetTokenAuthorityParams,
  type ExecuteSetTokenAuthorityResult,
  type ExecuteUpdateMetadataAuthorityParams,
  type ExecuteUpdateMetadataAuthorityResult,
  type GenerateApproveTokenParams,
  type GenerateApproveTokenResult,
  type GenerateCreateTokenAccountParams,
  type GenerateCreateTokenAccountResult,
  type GenerateDeployTokenParams,
  type GenerateDeployTokenResult,
  type GenerateMintTokensParams,
  type GenerateMintTokensResult,
  type GenerateSetTokenAuthorityParams,
  type GenerateSetTokenAuthorityResult,
  type GenerateUpdateMetadataAuthorityParams,
  type GenerateUpdateMetadataAuthorityResult,
  type GetTokenInfoParams,
  type GetTokenInfoResult,
  ApproveToken,
  CreateTokenAccount,
  GetTokenInfo,
  MintTokens,
  SetTokenAuthority,
  UpdateMetadataAuthority,
} from './token/operations/index.ts'

/** CCT admin facade for Solana. */
export class SolanaTokenManager extends TokenManager<typeof ChainFamily.Solana> {
  /** The chain family, a literal for narrowing a union of managers (`manager.family === 'SVM'`). */
  readonly family = ChainFamily.Solana
  readonly chain: SolanaChain
  // Token operations
  readonly #approveToken = new ApproveToken()
  readonly #createTokenAccount = new CreateTokenAccount()
  readonly #getTokenInfo = new GetTokenInfo()
  readonly #mintTokens = new MintTokens()
  readonly #setTokenAuthority = new SetTokenAuthority()
  readonly #updateMetadataAuthority = new UpdateMetadataAuthority()

  // Token admin registry operations
  readonly #acceptAdmin = new AcceptAdmin()
  readonly #appendToLookupTable = new AppendToLookupTable()
  readonly #freezeLookupTable = new FreezeLookupTable()
  readonly #createLookupTable = new CreateLookupTable()
  readonly #getSupportedTokens = new GetSupportedTokens()
  readonly #getTokenAdminRegistry = new GetTokenAdminRegistry()
  readonly #ownerOverridePendingAdministrator = new OwnerOverridePendingAdministrator()
  readonly #registerAdmin = new RegisterAdmin()
  readonly #setPool = new SetPool()
  readonly #setPoolInterfaceImplementation = new SetPoolInterfaceImplementation()
  readonly #transferAdmin = new TransferAdmin()
  readonly #upgradeTokenAdminRegistry = new UpgradeTokenAdminRegistry()

  // Token pool operations
  readonly #acceptPoolOwnership = new AcceptPoolOwnership()
  readonly #appendRemotePoolAddresses = new AppendRemotePoolAddresses()
  readonly #applyChainUpdates = new ApplyChainUpdates()
  readonly #configureAllowlist = new ConfigureAllowlist()
  readonly #createTokenMultisig = new CreateTokenMultisig()
  readonly #deployTokenPool = new DeployTokenPool()
  readonly #deleteChainRemoteConfig = new DeleteChainRemoteConfig()
  readonly #editChainRemoteConfig = new EditChainRemoteConfig()
  readonly #getTokenPoolRemotes = new GetTokenPoolRemotes()
  readonly #getTokenPoolState = new GetTokenPoolState()
  readonly #initChainRemoteConfig = new InitChainRemoteConfig()
  readonly #provideLiquidity = new ProvideLiquidity()
  readonly #removeFromAllowlist = new RemoveFromAllowlist()
  readonly #setCanAcceptLiquidity = new SetCanAcceptLiquidity()
  readonly #setChainRateLimit = new SetChainRateLimit()
  readonly #setRateLimitAdmin = new SetRateLimitAdmin()
  readonly #setRebalancer = new SetRebalancer()
  readonly #transferPoolOwnership = new TransferPoolOwnership()
  readonly #withdrawLiquidity = new WithdrawLiquidity()

  // CCIP 2.0 token pool operations
  readonly #deleteFastFinalityRateLimit = new DeleteFastFinalityRateLimit()
  readonly #editChainConfigV2 = new EditChainConfigV2()
  readonly #getCCVConfig = new GetCCVConfig()
  readonly #initChainConfigV2 = new InitChainConfigV2()
  readonly #initFastFinalityRateLimit = new InitFastFinalityRateLimit()
  readonly #setFastFinalityRateLimit = new SetFastFinalityRateLimit()
  readonly #withdrawFeeTokens = new WithdrawFeeTokens()
  // Onboarding
  readonly #onboardToken = new OnboardToken()

  // Pool groups (reads)
  readonly #getPoolGroupFeatures = new GetPoolGroupFeatures()
  readonly #getPoolGroup2iState = new GetPoolGroup2iState()
  readonly #getPoolGroupGovernanceDelays = new GetPoolGroupGovernanceDelays()
  readonly #getPoolGroupFeeClaim = new GetPoolGroupFeeClaim()
  readonly #getPoolGroupSync = new GetPoolGroupSync()
  readonly #getPoolGroupChains = new GetPoolGroupChains()
  readonly #getPoolGroupLaneRecordLevels = new GetPoolGroupLaneRecordLevels()
  readonly #getPoolGroupRoleHolders = new GetPoolGroupRoleHolders()
  readonly #getPoolGroupTokenPausePlan = new GetPoolGroupTokenPausePlan()
  readonly #getPoolGroupUnresyncableExitPlan = new GetPoolGroupUnresyncableExitPlan()
  readonly #checkPoolGroupSnapshot = new CheckPoolGroupSnapshot()
  readonly #getMultiTokenPoolLane = new GetMultiTokenPoolLane()
  readonly #checkMultiTokenPoolLane = new CheckMultiTokenPoolLane()
  readonly #getMultiTokenPoolTransferQuote = new GetMultiTokenPoolTransferQuote()
  readonly #getPoolGroup = new GetPoolGroup()
  readonly #getPoolGroupChain = new GetPoolGroupChain()
  readonly #getPoolGroupPolicy = new GetPoolGroupPolicy()
  readonly #getPoolGroupPolicyChainRecord = new GetPoolGroupPolicyChainRecord()
  readonly #getPoolGroupMembers = new GetPoolGroupMembers()
  readonly #getPoolGroupTokenMembership = new GetPoolGroupTokenMembership()
  readonly #getPoolGroupTransactionEvents = new GetPoolGroupTransactionEvents()
  readonly #getPoolGroupLane = new GetPoolGroupLane()
  readonly #getPoolGroupLanes = new GetPoolGroupLanes()
  readonly #getPoolGroupHooks = new GetPoolGroupHooks()
  readonly #getPoolGroupListEntries = new GetPoolGroupListEntries()
  readonly #hasPoolGroupListEntry = new HasPoolGroupListEntry()
  readonly #getTokenPoolGlobalConfig = new GetTokenPoolGlobalConfig()
  readonly #getPoolGroupRequiredCCVs = new GetPoolGroupRequiredCCVs()

  /** Creates a Solana CCT manager for an existing chain. */
  constructor(chain: SolanaChain) {
    super()
    this.chain = chain
  }

  /** Wraps an existing {@link SolanaChain}. */
  static fromChain(chain: SolanaChain): SolanaTokenManager {
    return new SolanaTokenManager(chain)
  }

  /** Creates from a Solana web3.js connection. */
  static async fromProvider(provider: Connection, ctx?: ChainContext): Promise<SolanaTokenManager> {
    const { SolanaChain } = await import('../../solana/index.ts')
    return new SolanaTokenManager(await SolanaChain.fromConnection(provider, ctx))
  }

  /** Creates from an RPC URL. */
  static async fromUrl(url: string, ctx?: ChainContext): Promise<SolanaTokenManager> {
    const { SolanaChain } = await import('../../solana/index.ts')
    return new SolanaTokenManager(await SolanaChain.fromUrl(url, ctx))
  }

  /** Provider of the underlying chain. */
  get provider(): Connection {
    return this.chain.connection
  }

  /**
   * Builds unsigned Solana mint creation instructions, optionally with initial supply.
   * The `payer` defaults as mint, freeze, and metadata update authority.
   *
   * @see {@link updateMetadataAuthority} To transfer the initial metadata update authority.
   *
   * @throws {@link CCTParamsInvalidError} If token parameters are invalid.
   *
   * @example
   * ```ts
   * const cct = SolanaTokenManager.fromChain(chain)
   * const unsigned = await cct.generateUnsignedDeployToken({
   *   payer,
   *   decimals: 9,
   *   tokenProgram: 'spl-token',
   *   withMetaplex: true,
   *   name: 'My Token',
   *   symbol: 'MTK',
   * })
   * ```
   */
  async generateUnsignedDeployToken(
    opts: GenerateDeployTokenParams,
  ): Promise<GenerateDeployTokenResult> {
    const { DeployToken } = await import('./token/operations/index.ts')
    return new DeployToken().generate(this.chain, opts)
  }

  /**
   * Creates a Solana mint, optionally with initial supply.
   * The wallet public key defaults as mint, freeze, and metadata update authority.
   *
   * @see {@link updateMetadataAuthority} To transfer the initial metadata update authority.
   *
   * @throws {@link CCIPWalletInvalidError} If `wallet` cannot sign Solana transactions.
   * @throws {@link CCTParamsInvalidError} If token parameters are invalid.
   * @throws {@link CCTTxFailedError} If transaction simulation or submission fails.
   *
   * @example
   * ```ts
   * const cct = SolanaTokenManager.fromChain(chain)
   * await cct.deployToken({
   *   wallet,
   *   decimals: 9,
   *   tokenProgram: 'spl-token',
   *   withMetaplex: false,
   * })
   * ```
   */
  async deployToken(opts: ExecuteDeployTokenParams): Promise<ExecuteDeployTokenResult> {
    const { DeployToken } = await import('./token/operations/index.ts')
    return new DeployToken().execute(this.chain, opts)
  }

  /**
   * Builds unsigned instructions to approve a delegate to transfer SPL tokens.
   *
   * @see {@link approveToken} For wallet-based execution.
   *
   * @remarks
   * This is a prerequisite for pool liquidity operations: approve the pool signer PDA as `delegate`
   * with the maximum allowance it may transfer during `provideLiquidity`. Approval grants a trusted
   * delegate spend authority and replaces the account's existing delegate and allowance; set `amount`
   * to `0n` to clear the allowance. `tokenAccount` defaults to the authority's existing associated token
   * account. An explicitly supplied `tokenAccount` must belong to `tokenAddress`. For an SPL Token
   * multisig authority, provide `multisigSigners` and collect member signatures externally.
   *
   * @throws {@link CCTParamsInvalidError} If an address, allowance, or multisig signer is invalid.
   * @throws {@link CCIPTokenAccountNotFoundError} If the token account does not exist.
   * @throws {@link CCTTokenAccountMintMismatchError} If an explicit token account belongs to another mint.
   * @throws {@link CCIPTokenMintNotFoundError} If the mint does not exist.
   * @throws {@link CCIPTokenMintInvalidError} If the mint is not owned by an SPL Token program.
   *
   * @example
   * ```ts
   * const cct = SolanaTokenManager.fromChain(chain)
   * const unsigned = await cct.generateUnsignedApproveToken({
   *   payer: owner,
   *   tokenAddress: mint,
   *   delegate,
   *   amount: 1_000_000n,
   * })
   * ```
   */
  generateUnsignedApproveToken(
    opts: GenerateApproveTokenParams,
  ): Promise<GenerateApproveTokenResult> {
    return this.#approveToken.generate(this.chain, opts)
  }

  /**
   * Approves a delegate to transfer SPL tokens from the selected token account using the executing
   * authority wallet.
   *
   * @see {@link generateUnsignedApproveToken} For externally signed transactions.
   *
   * @remarks
   * This is a prerequisite for pool liquidity operations: approve the pool signer PDA as `delegate`
   * with the maximum allowance it may transfer during `provideLiquidity`. Approval grants a trusted
   * delegate spend authority and replaces the account's existing delegate and allowance; set `amount`
   * to `0n` to clear the allowance. `tokenAccount` defaults to the authority's existing associated token
   * account. An explicitly supplied `tokenAccount` must belong to `tokenAddress`. SPL Token multisig
   * authorities require `multisigSigners`.
   *
   * @throws {@link CCIPWalletInvalidError} If `wallet` cannot sign Solana transactions.
   * @throws {@link CCTParamsInvalidError} If an address, allowance, or multisig signer is invalid, or
   * `authority` does not match the executing wallet.
   * @throws {@link CCIPTokenAccountNotFoundError} If the token account does not exist.
   * @throws {@link CCTTokenAccountMintMismatchError} If an explicit token account belongs to another mint.
   * @throws {@link CCIPTokenMintNotFoundError} If the mint does not exist.
   * @throws {@link CCIPTokenMintInvalidError} If the mint is not owned by an SPL Token program.
   * @throws {@link CCTTxFailedError} If simulation or the SPL Token program rejects the transaction.
   *
   * @example
   * ```ts
   * const cct = SolanaTokenManager.fromChain(chain)
   * await cct.approveToken({ wallet, tokenAddress: mint, delegate, amount: 1_000_000n })
   * ```
   */
  approveToken(opts: ExecuteApproveTokenParams): Promise<ExecuteApproveTokenResult> {
    return this.#approveToken.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned idempotent associated token account create instruction.
   *
   * @remarks
   * This operation is idempotent and safe to re-run. For the canonical pool setup flow, pass the
   * `poolSignerAddress` returned by `generateUnsignedDeployTokenPool` as `ownerAddress`, then call
   * `generateUnsignedSetPool`.
   *
   * @see {@link generateUnsignedDeployTokenPool}
   * @see {@link generateUnsignedSetPool}
   *
   * @throws {@link CCTParamsInvalidError} If an address is invalid.
   * @throws {@link CCIPTokenMintNotFoundError} If the mint does not exist.
   * @throws {@link CCIPTokenMintInvalidError} If the mint is not owned by an SPL Token program.
   *
   * @example
   * ```ts
   * const cct = SolanaTokenManager.fromChain(chain)
   * const unsigned = await cct.generateUnsignedCreateTokenAccount({
   *   payer,
   *   tokenAddress: mint,
   *   ownerAddress: owner,
   * })
   * ```
   */
  generateUnsignedCreateTokenAccount(
    opts: GenerateCreateTokenAccountParams,
  ): Promise<GenerateCreateTokenAccountResult> {
    return this.#createTokenAccount.generate(this.chain, opts)
  }

  /**
   * Creates an associated token account for a wallet or PDA owner.
   *
   * @remarks
   * This operation is idempotent and safe to re-run. For the canonical pool setup flow, pass the
   * `poolSignerAddress` returned by `deployTokenPool` as `ownerAddress`, then call `setPool`.
   *
   * @see {@link deployTokenPool}
   * @see {@link setPool}
   *
   * @throws {@link CCIPWalletInvalidError} If `wallet` cannot sign Solana transactions.
   * @throws {@link CCTParamsInvalidError} If an address is invalid.
   * @throws {@link CCIPTokenMintNotFoundError} If the mint does not exist.
   * @throws {@link CCIPTokenMintInvalidError} If the mint is not owned by an SPL Token program.
   * @throws {@link CCTTxFailedError} If transaction simulation or submission fails.
   *
   * @example
   * ```ts
   * const cct = SolanaTokenManager.fromChain(chain)
   * await cct.createTokenAccount({ wallet, tokenAddress: mint, ownerAddress: owner })
   * ```
   */
  createTokenAccount(
    opts: ExecuteCreateTokenAccountParams,
  ): Promise<ExecuteCreateTokenAccountResult> {
    return this.#createTokenAccount.execute(this.chain, opts)
  }

  /**
   * Builds unsigned instructions to mint SPL tokens to a recipient's associated token account.
   *
   * @remarks
   * `amount` is in base units. Set `createRecipientATA` to create the recipient ATA idempotently
   * before minting; otherwise it must already exist. `authority` defaults to `payer`. For an SPL
   * Token multisig authority, provide `multisigSigners` and collect member signatures externally.
   *
   * @throws {@link CCTParamsInvalidError} If an address, amount, or multisig signer is invalid.
   * @throws {@link CCIPTokenMintNotFoundError} If the mint does not exist.
   * @throws {@link CCIPTokenMintInvalidError} If the mint is not owned by an SPL Token program.
   * @throws {@link CCIPTokenAccountNotFoundError} If the recipient ATA is missing and
   * `createRecipientATA` is not set.
   *
   * @example
   * ```ts
   * const cct = SolanaTokenManager.fromChain(chain)
   * const unsigned = await cct.generateUnsignedMintTokens({
   *   payer: mintAuthority,
   *   tokenAddress: mint,
   *   recipient,
   *   amount: 1_000_000n, // One token for a mint with six decimals
   * })
   * ```
   */
  generateUnsignedMintTokens(opts: GenerateMintTokensParams): Promise<GenerateMintTokensResult> {
    return this.#mintTokens.generate(this.chain, opts)
  }

  /**
   * Mints SPL tokens to a recipient's associated token account using the executing wallet.
   *
   * @remarks
   * `amount` is in base units. Set `createRecipientATA` to create the recipient ATA idempotently
   * before minting; otherwise it must already exist. SPL Token multisig authorities require
   * `multisigSigners` and external member signatures; use {@link generateUnsignedMintTokens}.
   *
   * @throws {@link CCIPWalletInvalidError} If `wallet` cannot sign Solana transactions.
   * @throws {@link CCTParamsInvalidError} If an address, amount, or multisig signer is invalid, or
   * `authority` does not match the executing wallet.
   * @throws {@link CCIPTokenMintNotFoundError} If the mint does not exist.
   * @throws {@link CCIPTokenMintInvalidError} If the mint is not owned by an SPL Token program.
   * @throws {@link CCIPTokenAccountNotFoundError} If the recipient ATA is missing and
   * `createRecipientATA` is not set.
   * @throws {@link CCTTxFailedError} If simulation or the SPL Token program rejects the transaction.
   *
   * @example
   * ```ts
   * const cct = SolanaTokenManager.fromChain(chain)
   * await cct.mintTokens({
   *   wallet,
   *   tokenAddress: mint,
   *   recipient,
   *   amount: 1_000_000n, // One token for a mint with six decimals
   * })
   * ```
   */
  mintTokens(opts: ExecuteMintTokensParams): Promise<ExecuteMintTokensResult> {
    return this.#mintTokens.execute(this.chain, opts)
  }

  /**
   * Builds unsigned instructions for an immediate SPL Token mint and/or freeze authority update.
   *
   * @see {@link setTokenAuthority} For wallet-based execution.
   *
   * @remarks
   * ⚠️ **IRREVERSIBLE:** Setting `newAuthority` to null **permanently revokes** the selected authority
   * roles for the SPL Token. Once revoked, the authority cannot be recovered or transferred.
   * Example: revoked mint authority prevents anyone from minting tokens. Use with extreme caution.
   *
   * Once confirmed, the current authority loses the selected roles. Set `authorityTypes` to
   * `['mint']`, `['freeze']`, or both. All selected roles must have the same current authority. The
   * instructions are atomic: no role changes if any selected update fails.
   * `authority` defaults to `payer`. For an SPL Token multisig authority, provide `multisigSigners`
   * and collect member signatures externally.
   *
   * @throws {@link CCTParamsInvalidError} If an address or authority role selection is invalid.
   * @throws {@link CCIPTokenMintNotFoundError} If the mint does not exist.
   * @throws {@link CCIPTokenMintInvalidError} If the mint is not owned by an SPL Token program.
   *
   * @example
   * ```ts
   * const cct = SolanaTokenManager.fromChain(chain)
   * const unsigned = await cct.generateUnsignedSetTokenAuthority({
   *   payer: currentAuthority,
   *   tokenAddress: mint,
   *   newAuthority,
   *   authorityTypes: ['mint'],
   * })
   * ```
   *
   * @example Permanently revoke mint authority
   * ```ts
   * const revokeUnsigned = await cct.generateUnsignedSetTokenAuthority({
   *   payer: currentAuthority,
   *   tokenAddress: mint,
   *   newAuthority: null, // ⚠️ PERMANENT
   *   authorityTypes: ['mint'],
   * })
   * ```
   */
  generateUnsignedSetTokenAuthority(
    opts: GenerateSetTokenAuthorityParams,
  ): Promise<GenerateSetTokenAuthorityResult> {
    return this.#setTokenAuthority.generate(this.chain, opts)
  }

  /**
   * Immediately sets SPL Token mint and/or freeze authority using the executing wallet.
   *
   * @see {@link generateUnsignedSetTokenAuthority} For externally signed transactions.
   *
   * @remarks
   * ⚠️ **IRREVERSIBLE:** Setting `newAuthority` to null **permanently revokes** the selected authority
   * roles for the SPL Token. Once revoked, the authority cannot be recovered or transferred.
   * Example: revoked mint authority prevents anyone from minting tokens. Use with extreme caution.
   *
   * Once confirmed, the current authority loses the selected roles. Set `authorityTypes` to
   * `['mint']`, `['freeze']`, or both. All selected roles must have the same current authority. The
   * transaction is atomic: no role changes if any selected update fails.
   * SPL Token multisig authorities require `multisigSigners` and external member signatures; use
   * {@link generateUnsignedSetTokenAuthority}.
   *
   * @throws {@link CCIPWalletInvalidError} If `wallet` cannot sign Solana transactions.
   * @throws {@link CCTParamsInvalidError} If an address or authority role selection is invalid, or
   * `authority` does not match the executing wallet.
   * @throws {@link CCIPTokenMintNotFoundError} If the mint does not exist.
   * @throws {@link CCIPTokenMintInvalidError} If the mint is not owned by an SPL Token program.
   * @throws {@link CCTTxFailedError} If simulation or the SPL Token program rejects the transaction.
   *
   * @example
   * ```ts
   * const cct = SolanaTokenManager.fromChain(chain)
   * await cct.setTokenAuthority({ wallet, tokenAddress: mint, newAuthority, authorityTypes: ['mint'] })
   * ```
   */
  setTokenAuthority(opts: ExecuteSetTokenAuthorityParams): Promise<ExecuteSetTokenAuthorityResult> {
    return this.#setTokenAuthority.execute(this.chain, opts)
  }

  /**
   * Builds unsigned instructions to transfer a token's Metaplex metadata update authority.
   *
   * @see {@link updateMetadataAuthority} For wallet-based execution.
   * @see {@link setTokenAuthority} For SPL mint and freeze authority changes.
   * @see {@link deployToken} To set the initial metadata update authority.
   *
   * @remarks
   * The mint must have mutable Metaplex Token Metadata and `authority` must match its current
   * update authority. `authority` defaults to `payer`; both the payer and authority must sign if
   * they differ. Use this to hand metadata control to a multisig or DAO after deployment.
   *
   * @throws {@link CCTParamsInvalidError} If an address is invalid, the mint has no Metaplex
   * metadata, or `authority` is not its current metadata update authority.
   * @throws {@link CCTTxFailedError} If the metadata is immutable.
   *
   * @example
   * ```ts
   * const cct = SolanaTokenManager.fromChain(chain)
   * const unsigned = await cct.generateUnsignedUpdateMetadataAuthority({
   *   payer: currentAuthority,
   *   tokenAddress: mint,
   *   newAuthority,
   * })
   * ```
   */
  generateUnsignedUpdateMetadataAuthority(
    opts: GenerateUpdateMetadataAuthorityParams,
  ): Promise<GenerateUpdateMetadataAuthorityResult> {
    return this.#updateMetadataAuthority.generate(this.chain, opts)
  }

  /**
   * Transfers a token's Metaplex metadata update authority using the executing wallet.
   *
   * @see {@link generateUnsignedUpdateMetadataAuthority} For externally signed transactions.
   * @see {@link setTokenAuthority} For SPL mint and freeze authority changes.
   * @see {@link deployToken} To set the initial metadata update authority.
   *
   * @remarks
   * The mint must have mutable Metaplex Token Metadata and the executing wallet must be its
   * current update authority. Use this to hand metadata control to a multisig or DAO after
   * deployment. Use {@link generateUnsignedUpdateMetadataAuthority} when payer and authority
   * differ or external signatures are required.
   *
   * @throws {@link CCIPWalletInvalidError} If `wallet` cannot sign Solana transactions.
   * @throws {@link CCTParamsInvalidError} If an address is invalid, the mint has no Metaplex
   * metadata, or `authority` does not match the metadata or executing wallet.
   * @throws {@link CCTTxFailedError} If the metadata is immutable, simulation fails, or the Metaplex
   * program rejects the transaction.
   *
   * @example
   * ```ts
   * const cct = SolanaTokenManager.fromChain(chain)
   * await cct.updateMetadataAuthority({ wallet, tokenAddress: mint, newAuthority })
   * ```
   */
  updateMetadataAuthority(
    opts: ExecuteUpdateMetadataAuthorityParams,
  ): Promise<ExecuteUpdateMetadataAuthorityResult> {
    return this.#updateMetadataAuthority.execute(this.chain, opts)
  }

  /**
   * Builds unsigned SPL Token multisig creation instructions.
   * The pool signer PDA occupies `threshold` slots; non-pool signers must meet the threshold independently.
   *
   * @remarks When `payer` differs from the mint authority, both must sign: the mint authority is
   * the `createAccountWithSeed` base account.
   *
   * @throws {@link CCTParamsInvalidError} If multisig parameters are invalid or the mint has no authority.
   * @throws {@link CCIPTokenMintNotFoundError} If the mint does not exist.
   * @throws {@link CCIPTokenMintInvalidError} If the mint is not owned by an SPL Token program.
   *
   * @example
   * ```ts
   * const cct = SolanaTokenManager.fromChain(chain)
   * const unsigned = await cct.generateUnsignedCreateTokenMultisig({
   *   payer,
   *   tokenAddress: mint,
   *   poolType: 'burn-mint',
   *   threshold: 2,
   *   additionalSigners: [admin],
   * })
   * ```
   */
  generateUnsignedCreateTokenMultisig(
    opts: GenerateCreateTokenMultisigParams,
  ): Promise<GenerateCreateTokenMultisigResult> {
    return this.#createTokenMultisig.generate(this.chain, opts)
  }

  /**
   * Creates an SPL Token multisig account.
   * The pool signer PDA occupies `threshold` slots; non-pool signers must meet the threshold independently.
   * Wallet pays fees and must match the mint authority.
   *
   * @throws {@link CCIPWalletInvalidError} If `wallet` cannot sign Solana transactions.
   * @throws {@link CCTParamsInvalidError} If multisig parameters are invalid or the wallet is not the mint authority.
   * @throws {@link CCIPTokenMintNotFoundError} If the mint does not exist.
   * @throws {@link CCIPTokenMintInvalidError} If the mint is not owned by an SPL Token program.
   * @throws {@link CCTTxFailedError} If transaction simulation or submission fails.
   *
   * @example
   * ```ts
   * const cct = SolanaTokenManager.fromChain(chain)
   * const { hash, multisigAddress } = await cct.createTokenMultisig({
   *   wallet,
   *   tokenAddress: mint,
   *   poolType: 'burn-mint',
   *   threshold: 2,
   *   additionalSigners: [admin],
   * })
   * ```
   */
  createTokenMultisig(
    opts: ExecuteCreateTokenMultisigParams,
  ): Promise<ExecuteCreateTokenMultisigResult> {
    return this.#createTokenMultisig.execute(this.chain, opts)
  }

  /**
   * Builds unsigned Solana pool lookup table instructions.
   *
   * Defaults to create+extend. Pass `poolProgramAddress` for a non-canonical pool program.
   * Use `mode: 'createEmpty'` to create an empty ALT, e.g. with an EOA payer and vault authority,
   * then populate it later through the authority. If `authority` is omitted, it defaults to `payer`.
   *
   * @throws {@link CCTParamsInvalidError} If an address or lookup table parameter is invalid.
   * @throws {@link CCIPTokenMintNotFoundError} If the mint does not exist.
   * @throws {@link CCIPTokenMintInvalidError} If the mint is not owned by an SPL Token program.
   *
   * @example
   * ```ts
   * const cct = SolanaTokenManager.fromChain(chain)
   * const unsigned = await cct.generateUnsignedCreateLookupTable({
   *   mode: 'createEmpty',
   *   payer: eoa,
   *   authority: squadsVault,
   * })
   * ```
   */
  generateUnsignedCreateLookupTable(
    opts: GenerateCreateLookupTableParams,
  ): Promise<GenerateCreateLookupTableResult> {
    return this.#createLookupTable.generate(this.chain, opts)
  }

  /**
   * Creates a Solana pool lookup table. Defaults to create+extend; pass `mode: 'createEmpty'` to
   * create an empty ALT owned by `authority` and paid by `wallet`. If `authority` is omitted, it
   * defaults to the wallet public key.
   *
   * @throws {@link CCIPWalletInvalidError} If `wallet` cannot sign Solana transactions.
   * @throws {@link CCTParamsInvalidError} If an address or lookup table parameter is invalid.
   * @throws {@link CCIPTokenMintNotFoundError} If the mint does not exist.
   * @throws {@link CCIPTokenMintInvalidError} If the mint is not owned by an SPL Token program.
   * @throws {@link CCTTxFailedError} If transaction simulation or submission fails.
   *
   * @example
   * ```ts
   * const cct = SolanaTokenManager.fromChain(chain)
   * const { hash, lookupTableAddress } = await cct.createLookupTable({
   *   mode: 'createEmpty',
   *   authority: squadsVault,
   *   wallet,
   * })
   * ```
   */
  createLookupTable(opts: ExecuteCreateLookupTableParams): Promise<ExecuteCreateLookupTableResult> {
    return this.#createLookupTable.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned instruction to append addresses to a token pool allowlist and toggle
   * enforcement. Every call overwrites enforcement; pass `add: []` to toggle it without appending
   * an address. Addresses in `add` must be unique; existing allowlist entries are rejected by the
   * program. The pool must be initialized first. Pass `poolProgramAddress` for a non-canonical
   * pool program; `authority` defaults to `payer`.
   *
   * @see {@link configureAllowlist}
   * @see {@link generateUnsignedDeployTokenPool}
   * @see {@link generateUnsignedRemoveFromAllowlist}
   *
   * @throws {@link CCTParamsInvalidError} If a pool parameter is invalid.
   *
   * @example
   * ```ts
   * const cct = SolanaTokenManager.fromChain(chain)
   * const unsigned = await cct.generateUnsignedConfigureAllowlist({
   *   tokenAddress: mint,
   *   add: [allowedSender],
   *   enabled: true,
   *   payer,
   *   authority,
   * })
   * ```
   */
  generateUnsignedConfigureAllowlist(
    opts: GenerateConfigureAllowlistParams,
  ): Promise<GenerateConfigureAllowlistResult> {
    return this.#configureAllowlist.generate(this.chain, opts)
  }

  /**
   * Appends addresses to and configures an initialized Solana token pool allowlist using the pool
   * owner wallet. Every call overwrites enforcement; pass `add: []` to toggle it without
   * appending an address. Addresses in `add` must be unique; existing allowlist entries are
   * rejected by the program.
   *
   * @see {@link generateUnsignedConfigureAllowlist}
   * @see {@link deployTokenPool}
   * @see {@link removeFromAllowlist}
   *
   * @throws {@link CCIPWalletInvalidError} If `wallet` cannot sign Solana transactions.
   * @throws {@link CCTParamsInvalidError} If a pool parameter is invalid or the authority differs
   * from the executing wallet.
   * @throws {@link CCTTxFailedError} If transaction simulation or submission fails.
   *
   * @example
   * ```ts
   * const cct = SolanaTokenManager.fromChain(chain)
   * await cct.configureAllowlist({
   *   tokenAddress: mint,
   *   add: [],
   *   enabled: false,
   *   wallet,
   * })
   * ```
   */
  configureAllowlist(
    opts: ExecuteConfigureAllowlistParams,
  ): Promise<ExecuteConfigureAllowlistResult> {
    return this.#configureAllowlist.execute(this.chain, opts)
  }

  /**
   * Builds unsigned Solana token pool initialize instructions.
   *
   * @remarks
   * This only builds the pool `initialize` instruction for the canonical `burn-mint` and
   * `lock-release` programs selected by `poolType`; custom pool deployment is unsupported. Pass
   * `poolProgramAddress` where that program is deployed at a non-canonical address. `authority`
   * must be allowed to initialize the pool.
   *
   * **Important:** The pool requires a `pool_token_account` (the pool signer PDA's associated token
   * account) to lock/release or mint on transfers. Set `createPoolSignerATA: true` to create it
   * idempotently in this transaction. If omitted (defaults to `false`), create it separately with
   * the returned `poolSignerAddress` via `generateUnsignedCreateTokenAccount` before
   * `generateUnsignedSetPool`, or transfers fail with `AccountNotInitialized (3012)`.
   *
   * When to use `createPoolSignerATA: true` vs. the separate
   * `generateUnsignedCreateTokenAccount` op:
   * - Use this option when deploying a pool that will immediately receive transfers (simplest, one tx)
   * - Use the separate op for vault-owned pools or when decoupling pool initialization from ATA setup
   *
   * This option is Solana-only (no EVM equivalent). It is analogous to `createRecipientATA` on
   * {@link mintTokens}, the same idiomatic pattern for atomicity.
   *
   * @see {@link generateUnsignedCreateTokenAccount}
   * @see {@link generateUnsignedSetPool}
   * @see {@link mintTokens}
   *
   * @throws {@link CCTParamsInvalidError} If a pool parameter is invalid.
   *
   * @example
   * ```ts
   * const cct = SolanaTokenManager.fromChain(chain)
   * const unsigned = await cct.generateUnsignedDeployTokenPool({
   *   tokenAddress: mint,
   *   poolType: 'burn-mint',
   *   payer,
   *   authority,
   *   allowlist: [allowedSender],
   *   createPoolSignerATA: true,
   * })
   * ```
   */
  generateUnsignedDeployTokenPool(
    opts: GenerateDeployTokenPoolParams,
  ): Promise<GenerateDeployTokenPoolResult> {
    return this.#deployTokenPool.generate(this.chain, opts)
  }

  /**
   * Initializes a Solana token pool.
   *
   * @remarks
   * This only sends the pool `initialize` instruction for the canonical `burn-mint` and
   * `lock-release` programs selected by `poolType`; custom pool deployment is unsupported. Pass
   * `poolProgramAddress` where that program is deployed at a non-canonical address. The signer
   * must be allowed to initialize the pool.
   *
   * **Important:** The pool requires a `pool_token_account` (the pool signer PDA's associated token
   * account) to lock/release or mint on transfers. Set `createPoolSignerATA: true` to create it
   * idempotently in this transaction. If omitted (defaults to `false`), create it separately with
   * the returned `poolSignerAddress` via `createTokenAccount` before `setPool`, or transfers fail
   * with `AccountNotInitialized (3012)`.
   *
   * When to use `createPoolSignerATA: true` vs. the separate
   * `generateUnsignedCreateTokenAccount` op:
   * - Use this option when deploying a pool that will immediately receive transfers (simplest, one tx)
   * - Use the separate op for vault-owned pools or when decoupling pool initialization from ATA setup
   *
   * This option is Solana-only (no EVM equivalent). It is analogous to `createRecipientATA` on
   * {@link mintTokens}, the same idiomatic pattern for atomicity.
   *
   * @see {@link createTokenAccount}
   * @see {@link setPool}
   * @see {@link mintTokens}
   *
   * @throws {@link CCIPWalletInvalidError} If `wallet` cannot sign Solana transactions.
   * @throws {@link CCTParamsInvalidError} If a pool parameter is invalid.
   * @throws {@link CCTTxFailedError} If transaction simulation or submission fails.
   *
   * @example
   * ```ts
   * const cct = SolanaTokenManager.fromChain(chain)
   * await cct.deployTokenPool({
   *   tokenAddress: mint,
   *   poolType: 'burn-mint',
   *   createPoolSignerATA: true,
   *   wallet,
   * })
   * ```
   */
  deployTokenPool(opts: ExecuteDeployTokenPoolParams): Promise<ExecuteDeployTokenPoolResult> {
    return this.#deployTokenPool.execute(this.chain, opts)
  }

  /**
   * Builds ordered unsigned transactions that remove remote-chain configs and add new configs with
   * their remote pools and rate limits. This accepts the same `remoteChainSelectorsToRemove` and
   * `chainsToAdd` parameters as EVM `applyChainUpdates`.
   *
   * @remarks Removals run before additions. Each added chain is initialized, configured, and
   * rate-limited as one transaction group; returns one or more packed transactions. To replace a
   * chain, include its selector in both `remoteChainSelectorsToRemove` and `chainsToAdd`.
   * Solana requires `remoteTokenDecimals`. `authority` must be the pool owner and defaults to `payer`.
   *
   * @see {@link applyChainUpdates}
   *
   * @throws {@link CCTParamsInvalidError} If a pool parameter or chain update is invalid.
   *
   * @example
   * ```ts
   * const cct = SolanaTokenManager.fromChain(chain)
   * const unsignedTxs = await cct.generateUnsignedApplyChainUpdates({
   *   tokenAddress: mint,
   *   remoteChainSelectorsToRemove: [oldSelector],
   *   chainsToAdd: [{
   *     remoteChainSelector: newSelector,
   *     remoteTokenAddress: '0x1234567890abcdef1234567890abcdef12345678',
   *     remotePoolAddresses: ['0x1234567890abcdef1234567890abcdef12345678'],
   *     remoteTokenDecimals: 18,
   *     inboundRateLimiterConfig: { enabled: false },
   *     outboundRateLimiterConfig: { enabled: true, capacity: 1_000_000n, rate: 1_000n },
   *   }],
   *   payer,
   *   authority,
   * })
   *
   * for (const unsignedTx of unsignedTxs) {
   *   // Sign and submit each transaction in order.
   * }
   * ```
   */
  generateUnsignedApplyChainUpdates(
    opts: GenerateApplyChainUpdatesParams,
  ): Promise<GenerateApplyChainUpdatesResult> {
    return this.#applyChainUpdates.generateBatch(this.chain, opts)
  }

  /**
   * Applies EVM-equivalent remote-chain configuration changes with the pool owner wallet.
   *
   * @remarks Removals run before additions. Each added chain is initialized, configured, and
   * rate-limited as one transaction group. Groups are submitted sequentially and are not atomic;
   * if a later transaction fails, earlier groups may already be committed. The result contains every
   * transaction hash. To replace a chain, include its selector in both `remoteChainSelectorsToRemove`
   * and `chainsToAdd`. `wallet` must be the
   * pool owner and is the fee payer and default authority.
   *
   * @see {@link generateUnsignedApplyChainUpdates}
   *
   * @throws {@link CCIPWalletInvalidError} If `wallet` cannot sign Solana transactions.
   * @throws {@link CCTParamsInvalidError} If a pool parameter or chain update is invalid, or the
   * authority differs from the executing wallet.
   * @throws {@link CCTTxFailedError} If a chain config already exists or is missing, the wallet is
   * not the pool owner, or simulation/submission fails.
   *
   * @example
   * ```ts
   * const cct = SolanaTokenManager.fromChain(chain)
   * await cct.applyChainUpdates({
   *   tokenAddress: mint,
   *   remoteChainSelectorsToRemove: [],
   *   chainsToAdd: [{
   *     remoteChainSelector: selector,
   *     remoteTokenAddress: '0x1234567890abcdef1234567890abcdef12345678',
   *     remotePoolAddresses: ['0x1234567890abcdef1234567890abcdef12345678'],
   *     remoteTokenDecimals: 18,
   *     inboundRateLimiterConfig: { enabled: false },
   *     outboundRateLimiterConfig: { enabled: false },
   *   }],
   *   wallet,
   * })
   * ```
   */
  applyChainUpdates(opts: ExecuteApplyChainUpdatesParams): Promise<ExecuteApplyChainUpdatesResult> {
    return this.#applyChainUpdates.executeBatch(this.chain, opts)
  }

  /**
   * Builds an unsigned instruction that appends remote pool addresses to an initialized Solana
   * token pool remote-chain config. Pass `poolProgramAddress` for a non-canonical pool program;
   * `authority` defaults to `payer`.
   *
   * @remarks `remotePoolAddresses` must be non-empty and contain no duplicates. Existing addresses
   * are retained. On-chain execution rejects addresses already present. To clear all pools, use
   * `generateUnsignedEditChainRemoteConfig` with `remotePoolAddresses: []`. The remote-chain config
   * must already exist.
   *
   * @see {@link appendRemotePoolAddresses}
   * @see {@link generateUnsignedEditChainRemoteConfig}
   *
   * @throws {@link CCTParamsInvalidError} If a pool parameter, selector, or remote pool address is invalid.
   *
   * @example
   * ```ts
   * const cct = SolanaTokenManager.fromChain(chain)
   * const unsigned = await cct.generateUnsignedAppendRemotePoolAddresses({
   *   tokenAddress: mint,
   *   remoteChainSelector: 5009297550715157269n,
   *   remotePoolAddresses: ['0x1234567890abcdef1234567890abcdef12345678'],
   *   payer,
   *   authority,
   * })
   * ```
   */
  generateUnsignedAppendRemotePoolAddresses(
    opts: GenerateAppendRemotePoolAddressesParams,
  ): Promise<GenerateAppendRemotePoolAddressesResult> {
    return this.#appendRemotePoolAddresses.generate(this.chain, opts)
  }

  /**
   * Appends remote pool addresses to an initialized Solana token pool remote-chain config with the
   * pool owner wallet.
   *
   * @remarks `remotePoolAddresses` must be non-empty and contain no duplicates. Existing addresses
   * are retained. The remote-chain config must already exist; addresses already on-chain cause the
   * transaction to fail. To clear all pools, use `editChainRemoteConfig` with
   * `remotePoolAddresses: []`.
   *
   * @see {@link generateUnsignedAppendRemotePoolAddresses}
   * @see {@link editChainRemoteConfig}
   *
   * @throws {@link CCIPWalletInvalidError} If `wallet` cannot sign Solana transactions.
   * @throws {@link CCTParamsInvalidError} If a pool parameter or remote pool address is invalid, or
   * the authority differs from the executing wallet.
   * @throws {@link CCTTxFailedError} If the chain config does not exist, the wallet is not the pool
   * owner, an address already exists, or simulation/submission fails.
   *
   * @example
   * ```ts
   * const cct = SolanaTokenManager.fromChain(chain)
   * await cct.appendRemotePoolAddresses({
   *   tokenAddress: mint,
   *   remoteChainSelector: 5009297550715157269n,
   *   remotePoolAddresses: ['0x1234567890abcdef1234567890abcdef12345678'],
   *   wallet,
   * })
   * ```
   */
  appendRemotePoolAddresses(
    opts: ExecuteAppendRemotePoolAddressesParams,
  ): Promise<ExecuteAppendRemotePoolAddressesResult> {
    return this.#appendRemotePoolAddresses.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned instruction that initializes a Solana token pool remote-chain config for a
   * previously unconfigured selector. Pass `poolProgramAddress` for a non-canonical pool program;
   * `authority` defaults to `payer`.
   *
   * @remarks This creates the chain-config PDA once and fails if it already exists. Configure
   * remote pools and rate limits separately before using the lane.
   *
   * @see {@link initChainRemoteConfig}
   * @see {@link generateUnsignedEditChainRemoteConfig}
   * @see {@link generateUnsignedDeleteChainRemoteConfig}
   *
   * @throws {@link CCTParamsInvalidError} If a pool parameter or remote config value is invalid.
   *
   * @example
   * ```ts
   * const cct = SolanaTokenManager.fromChain(chain)
   * const unsigned = await cct.generateUnsignedInitChainRemoteConfig({
   *   tokenAddress: mint,
   *   remoteChainSelector: 5009297550715157269n,
   *   remoteTokenAddress: '0x1234567890abcdef1234567890abcdef12345678',
   *   remoteTokenDecimals: 18,
   *   payer,
   *   authority,
   * })
   * ```
   */
  generateUnsignedInitChainRemoteConfig(
    opts: GenerateInitChainRemoteConfigParams,
  ): Promise<GenerateInitChainRemoteConfigResult> {
    return this.#initChainRemoteConfig.generate(this.chain, opts)
  }

  /**
   * Initializes a Solana token pool remote-chain config for a previously unconfigured selector
   * with the pool owner wallet.
   *
   * @remarks This creates the chain-config PDA once and fails if it already exists. Configure
   * remote pools and rate limits separately before using the lane.
   *
   * @see {@link generateUnsignedInitChainRemoteConfig}
   * @see {@link editChainRemoteConfig}
   * @see {@link deleteChainRemoteConfig}
   *
   * @throws {@link CCIPWalletInvalidError} If `wallet` cannot sign Solana transactions.
   * @throws {@link CCTParamsInvalidError} If a pool parameter is invalid or the authority differs
   * from the executing wallet.
   * @throws {@link CCTTxFailedError} If simulation or the pool rejects the transaction.
   *
   * @example
   * ```ts
   * const cct = SolanaTokenManager.fromChain(chain)
   * await cct.initChainRemoteConfig({
   *   tokenAddress: mint,
   *   remoteChainSelector: 5009297550715157269n,
   *   remoteTokenAddress: '0x1234567890abcdef1234567890abcdef12345678',
   *   remoteTokenDecimals: 18,
   *   wallet,
   * })
   * ```
   */
  initChainRemoteConfig(
    opts: ExecuteInitChainRemoteConfigParams,
  ): Promise<ExecuteInitChainRemoteConfigResult> {
    return this.#initChainRemoteConfig.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned instruction that closes a Solana token pool remote-chain config. Pass
   * `poolProgramAddress` for a non-canonical pool program; `authority` defaults to `payer`.
   *
   * @remarks
   * Destructive: this closes the remote-chain config account and returns its rent to `authority`.
   * CCIP transfers for `remoteChainSelector` fail until the config is recreated with
   * `generateUnsignedInitChainRemoteConfig`. On-chain execution requires `authority` to be the
   * token pool owner and the chain config to exist.
   *
   * @see {@link deleteChainRemoteConfig}
   * @see {@link generateUnsignedInitChainRemoteConfig}
   * @see {@link generateUnsignedEditChainRemoteConfig}
   *
   * @throws {@link CCTParamsInvalidError} If a pool parameter or remote chain selector is invalid.
   *
   * @example
   * ```ts
   * const cct = SolanaTokenManager.fromChain(chain)
   * const unsigned = await cct.generateUnsignedDeleteChainRemoteConfig({
   *   tokenAddress: mint,
   *   remoteChainSelector: 5009297550715157269n,
   *   payer,
   *   authority,
   * })
   * ```
   */
  generateUnsignedDeleteChainRemoteConfig(
    opts: GenerateDeleteChainRemoteConfigParams,
  ): Promise<GenerateDeleteChainRemoteConfigResult> {
    return this.#deleteChainRemoteConfig.generate(this.chain, opts)
  }

  /**
   * Closes an initialized Solana token pool remote-chain config with the pool owner wallet.
   *
   * @remarks
   * Destructive: this closes the remote-chain config account and returns its rent to the wallet.
   * CCIP transfers for `remoteChainSelector` fail until the config is recreated with
   * `initChainRemoteConfig`.
   *
   * @see {@link generateUnsignedDeleteChainRemoteConfig}
   * @see {@link initChainRemoteConfig}
   * @see {@link editChainRemoteConfig}
   *
   * @throws {@link CCIPWalletInvalidError} If `wallet` cannot sign Solana transactions.
   * @throws {@link CCTParamsInvalidError} If a pool parameter is invalid or the authority differs
   * from the executing wallet.
   * @throws {@link CCTTxFailedError} If the chain config does not exist, the wallet is not the pool
   * owner, or simulation/submission fails.
   *
   * @example
   * ```ts
   * const cct = SolanaTokenManager.fromChain(chain)
   * await cct.deleteChainRemoteConfig({
   *   tokenAddress: mint,
   *   remoteChainSelector: 5009297550715157269n,
   *   wallet,
   * })
   * ```
   */
  deleteChainRemoteConfig(
    opts: ExecuteDeleteChainRemoteConfigParams,
  ): Promise<ExecuteDeleteChainRemoteConfigResult> {
    return this.#deleteChainRemoteConfig.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned instruction that assigns the rate-limit admin for an initialized Solana
   * token pool. Pass `poolProgramAddress` for a non-canonical pool program; `authority`
   * defaults to `payer`.
   *
   * @remarks On-chain execution requires `authority` to be the pool owner. This assignment takes
   * effect immediately; unlike ownership transfer, it has no acceptance step. The new rate-limit
   * admin may configure chain rate limits but cannot change this role.
   *
   * @see {@link setRateLimitAdmin}
   * @see {@link generateUnsignedSetChainRateLimit}
   *
   * @throws {@link CCTParamsInvalidError} If a pool parameter or public key is invalid.
   *
   * @example
   * ```ts
   * const cct = SolanaTokenManager.fromChain(chain)
   * const unsigned = await cct.generateUnsignedSetRateLimitAdmin({
   *   tokenAddress: mint,
   *   newRateLimitAdmin,
   *   payer,
   *   authority,
   * })
   * ```
   */
  generateUnsignedSetRateLimitAdmin(
    opts: GenerateSetRateLimitAdminParams,
  ): Promise<GenerateSetRateLimitAdminResult> {
    return this.#setRateLimitAdmin.generate(this.chain, opts)
  }

  /**
   * Assigns the rate-limit admin for an initialized Solana token pool with the pool owner wallet.
   *
   * @remarks This assignment takes effect immediately; unlike ownership transfer, it has no
   * acceptance step. The new rate-limit admin may configure chain rate limits but cannot change
   * this role.
   *
   * @see {@link generateUnsignedSetRateLimitAdmin}
   * @see {@link setChainRateLimit}
   *
   * @throws {@link CCIPWalletInvalidError} If `wallet` cannot sign Solana transactions.
   * @throws {@link CCTParamsInvalidError} If a pool parameter is invalid or the authority differs
   * from the executing wallet.
   * @throws {@link CCTTxFailedError} If the pool does not exist, the wallet is not the pool owner,
   * or simulation/submission fails.
   *
   * @example
   * ```ts
   * const cct = SolanaTokenManager.fromChain(chain)
   * await cct.setRateLimitAdmin({
   *   tokenAddress: mint,
   *   newRateLimitAdmin,
   *   wallet,
   * })
   * ```
   */
  setRateLimitAdmin(opts: ExecuteSetRateLimitAdminParams): Promise<ExecuteSetRateLimitAdminResult> {
    return this.#setRateLimitAdmin.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned instruction to deposit a rebalancer's tokens into a lock-release pool.
   * Pass `poolProgramAddress` only for a custom program; a custom program must
   * have the canonical lock-release `provideLiquidity` instruction and account layout. `authority`
   * defaults to `payer`. `amount` is a positive u64 in base units.
   *
   * @remarks The pool config must have a `rebalancer` equal to the transaction authority, and on
   * pools before CCIP 2.0 also `canAcceptLiquidity: true`. The authority's ATA for `tokenAddress`
   * must exist, hold at least `amount`, and delegate at least `amount` to the pool signer PDA. Set
   * `includeApproval: true` to bundle that approval before the liquidity instruction in this
   * transaction.
   *
   * @see {@link provideLiquidity}
   * @see {@link generateUnsignedApproveToken}
   * @see {@link setRebalancer}
   * @see {@link setCanAcceptLiquidity}
   *
   * @throws {@link CCTParamsInvalidError} If a pool parameter, address, or amount is invalid.
   * @throws {@link CCIPTokenMintNotFoundError} If the mint does not exist.
   * @throws {@link CCIPTokenMintInvalidError} If the mint is not owned by an SPL Token program.
   * @throws {@link CCIPTokenPoolStateNotFoundError} If the token pool state is missing.
   * @throws {@link CCIPTokenAccountNotFoundError} If the rebalancer or pool vault ATA is missing; create it first.
   *
   * @example Generate bundled approval and liquidity instructions
   * ```ts
   * const cct = SolanaTokenManager.fromChain(chain)
   * const liquidity = await cct.generateUnsignedProvideLiquidity({
   *   payer: rebalancer,
   *   tokenAddress: mint,
   *   amount: 1_000_000n,
   *   includeApproval: true,
   * })
   * ```
   */
  generateUnsignedProvideLiquidity(
    opts: GenerateProvideLiquidityParams,
  ): Promise<GenerateProvideLiquidityResult> {
    return this.#provideLiquidity.generate(this.chain, opts)
  }

  /**
   * Deposits tokens from the executing rebalancer wallet into a lock-release pool.
   * Pass `poolProgramAddress` only for a custom program; a custom program must
   * have the canonical lock-release `provideLiquidity` instruction and account layout. The wallet's
   * associated token account must exist and hold the positive u64 `amount` in base units.
   *
   * @remarks The pool config must have a `rebalancer` equal to the transaction authority, and on
   * pools before CCIP 2.0 also `canAcceptLiquidity: true`. Before this operation, the rebalancer
   * ATA must delegate at least `amount` to the pool signer PDA, unless `includeApproval: true`
   * bundles that approval in this transaction.
   *
   * @see {@link generateUnsignedProvideLiquidity}
   * @see {@link approveToken}
   * @see {@link setRebalancer}
   * @see {@link setCanAcceptLiquidity}
   *
   * @throws {@link CCIPWalletInvalidError} If `wallet` cannot sign Solana transactions.
   * @throws {@link CCTParamsInvalidError} If a pool parameter, address, or amount is invalid, or
   * the authority differs from the executing wallet.
   * @throws {@link CCIPTokenMintNotFoundError} If the mint does not exist.
   * @throws {@link CCIPTokenMintInvalidError} If the mint is not owned by an SPL Token program.
   * @throws {@link CCIPTokenPoolStateNotFoundError} If the token pool state is missing.
   * @throws {@link CCIPTokenAccountNotFoundError} If the rebalancer or pool vault ATA is missing; create it first.
   * @throws {@link CCTTxFailedError} If the source ATA does not delegate enough tokens to the pool
   * signer and `includeApproval` is false, the pool rejects the rebalancer, a pre-2.0 pool has
   * liquidity disabled, the token account lacks funds, or simulation/submission fails.
   *
   * @example Approve and provide liquidity in one transaction
   * ```ts
   * const cct = SolanaTokenManager.fromChain(chain)
   * await cct.provideLiquidity({
   *   wallet,
   *   tokenAddress: mint,
   *   amount: 1_000_000n,
   *   includeApproval: true,
   * })
   * ```
   */
  provideLiquidity(opts: ExecuteProvideLiquidityParams): Promise<ExecuteProvideLiquidityResult> {
    return this.#provideLiquidity.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned instruction to withdraw tokens from a lock-release pool to a rebalancer's
   * associated token account. Pass `poolProgramAddress` only for a custom program;
   * a custom program must have the canonical lock-release `withdrawLiquidity` instruction and account
   * layout. `authority` defaults to `payer`. `amount` is a positive u64 in base units.
   *
   * @remarks The pool config must have a `rebalancer` equal to the transaction authority, and on
   * pools before CCIP 2.0 also `canAcceptLiquidity: true`. The rebalancer's associated token
   * account must already exist.
   *
   * @see {@link withdrawLiquidity}
   * @see {@link generateUnsignedSetRebalancer}
   * @see {@link generateUnsignedSetCanAcceptLiquidity}
   *
   * @throws {@link CCTParamsInvalidError} If a pool parameter, address, or amount is invalid.
   * @throws {@link CCIPTokenMintNotFoundError} If the mint does not exist.
   * @throws {@link CCIPTokenMintInvalidError} If the mint is not owned by an SPL Token program.
   *
   * @example Generate a liquidity withdrawal instruction
   * ```ts
   * const cct = SolanaTokenManager.fromChain(chain)
   * const withdrawal = await cct.generateUnsignedWithdrawLiquidity({
   *   payer: rebalancer,
   *   tokenAddress: mint,
   *   amount: 1_000_000n,
   * })
   * ```
   */
  generateUnsignedWithdrawLiquidity(
    opts: GenerateWithdrawLiquidityParams,
  ): Promise<GenerateWithdrawLiquidityResult> {
    return this.#withdrawLiquidity.generate(this.chain, opts)
  }

  /**
   * Withdraws tokens from a lock-release pool into the executing rebalancer wallet's associated
   * token account. Pass `poolProgramAddress` only for a custom program; a custom
   * program must have the canonical lock-release `withdrawLiquidity` instruction and account layout.
   * The wallet's associated token account must exist. `amount` is a positive u64 in base units.
   *
   * @remarks The pool config must have a `rebalancer` equal to the transaction authority, and on
   * pools before CCIP 2.0 also `canAcceptLiquidity: true`.
   *
   * @see {@link generateUnsignedWithdrawLiquidity}
   * @see {@link setRebalancer}
   * @see {@link setCanAcceptLiquidity}
   *
   * @throws {@link CCIPWalletInvalidError} If `wallet` cannot sign Solana transactions.
   * @throws {@link CCTParamsInvalidError} If a pool parameter, address, or amount is invalid, or
   * the authority differs from the executing wallet.
   * @throws {@link CCIPTokenMintNotFoundError} If the mint does not exist.
   * @throws {@link CCIPTokenMintInvalidError} If the mint is not owned by an SPL Token program.
   * @throws {@link CCTTxFailedError} If the pool rejects the rebalancer, a pre-2.0 pool has
   * liquidity disabled, the pool lacks liquidity, the token account does not exist, or
   * simulation/submission fails.
   *
   * @example Withdraw liquidity
   * ```ts
   * const cct = SolanaTokenManager.fromChain(chain)
   * await cct.withdrawLiquidity({
   *   wallet,
   *   tokenAddress: mint,
   *   amount: 1_000_000n,
   * })
   * ```
   */
  withdrawLiquidity(opts: ExecuteWithdrawLiquidityParams): Promise<ExecuteWithdrawLiquidityResult> {
    return this.#withdrawLiquidity.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned instruction that sets whether an initialized Solana lock-release token pool
   * accepts `provideLiquidity` deposits and `withdrawLiquidity` transfers. Pass
   * `poolProgramAddress` only for a custom program; `authority` defaults to `payer`.
   *
   * @remarks
   * CCIP 2.0 lock-release pools removed this setting: they always accept liquidity, and this
   * operation throws {@link CCTOperationUnsupportedError} for them. To stop rebalancing on a 2.0
   * pool, set the rebalancer to the default address with {@link setRebalancer}.
   *
   * ⚠️ **Consequence:** Setting `allow` to `true` lets the rebalancer both `provideLiquidity` and
   * `withdrawLiquidity`. Setting `allow` to `false` **disables both** — liquidity already in the pool cannot be
   * withdrawn until `allow` is re-enabled. Verify the current liquidity balance before flipping to `false`.
   *
   * @see {@link setCanAcceptLiquidity}
   * @see {@link generateUnsignedSetRebalancer}
   *
   * @throws {@link CCTParamsInvalidError} If `allow`, a pool parameter, or public key is invalid.
   * @throws {@link CCTOperationUnsupportedError} If the pool is CCIP 2.0 or later.
   *
   * @example
   * ```ts
   * const cct = SolanaTokenManager.fromChain(chain)
   * const unsigned = await cct.generateUnsignedSetCanAcceptLiquidity({
   *   tokenAddress: mint,
   *   allow: true,
   *   payer,
   *   authority,
   * })
   * ```
   */
  generateUnsignedSetCanAcceptLiquidity(
    opts: GenerateSetCanAcceptLiquidityParams,
  ): Promise<GenerateSetCanAcceptLiquidityResult> {
    return this.#setCanAcceptLiquidity.generate(this.chain, opts)
  }

  /**
   * Sets whether an initialized Solana lock-release token pool accepts `provideLiquidity` deposits
   * and `withdrawLiquidity` transfers using the pool owner wallet.
   *
   * @remarks
   * CCIP 2.0 lock-release pools removed this setting: they always accept liquidity, and this
   * operation throws {@link CCTOperationUnsupportedError} for them. To stop rebalancing on a 2.0
   * pool, set the rebalancer to the default address with {@link setRebalancer}.
   *
   * ⚠️ **Consequence:** Setting `allow` to `true` lets the rebalancer both `provideLiquidity` and
   * `withdrawLiquidity`. Setting `allow` to `false` **disables both** — liquidity already in the pool cannot be
   * withdrawn until `allow` is re-enabled. Verify the current liquidity balance before flipping to `false`.
   *
   * @see {@link generateUnsignedSetCanAcceptLiquidity}
   * @see {@link setRebalancer}
   *
   * @throws {@link CCIPWalletInvalidError} If `wallet` cannot sign Solana transactions.
   * @throws {@link CCTParamsInvalidError} If `allow` or a pool parameter is invalid, or the authority differs
   * from the executing wallet.
   * @throws {@link CCTOperationUnsupportedError} If the pool is CCIP 2.0 or later.
   * @throws {@link CCTTxFailedError} If the wallet is not the pool owner or simulation/submission fails.
   *
   * @example
   * ```ts
   * const cct = SolanaTokenManager.fromChain(chain)
   * await cct.setCanAcceptLiquidity({
   *   tokenAddress: mint,
   *   allow: true,
   *   wallet,
   * })
   * ```
   */
  setCanAcceptLiquidity(
    opts: ExecuteSetCanAcceptLiquidityParams,
  ): Promise<ExecuteSetCanAcceptLiquidityResult> {
    return this.#setCanAcceptLiquidity.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned instruction that sets the address authorized to provide or withdraw
   * liquidity for an initialized Solana lock-release token pool. Pass
   * `poolProgramAddress` only for a custom program; `authority` defaults to
   * `payer`. The default/zero public key (`11111111111111111111111111111111`) disables
   * rebalancing.
   *
   * @remarks
   * ⚠️ **Consequence:** Rebalancer is the address allowed to provide or withdraw liquidity.
   * Setting the zero address (`11111111111111111111111111111111`) removes the rebalancer; until a new one
   * is set, **no account can provide or withdraw liquidity**, even liquidity already in the pool.
   * This does not affect whether the pool accepts liquidity — see {@link setCanAcceptLiquidity}.
   *
   * @see {@link setRebalancer}
   * @see {@link setCanAcceptLiquidity}
   * @see {@link generateUnsignedSetCanAcceptLiquidity}
   *
   * @throws {@link CCTParamsInvalidError} If a pool parameter or public key is invalid.
   *
   * @example
   * ```ts
   * const cct = SolanaTokenManager.fromChain(chain)
   * const unsigned = await cct.generateUnsignedSetRebalancer({
   *   tokenAddress: mint,
   *   rebalancer,
   *   payer,
   *   authority,
   * })
   * ```
   */
  generateUnsignedSetRebalancer(
    opts: GenerateSetRebalancerParams,
  ): Promise<GenerateSetRebalancerResult> {
    return this.#setRebalancer.generate(this.chain, opts)
  }

  /**
   * Sets the address authorized to provide or withdraw liquidity for an initialized Solana
   * lock-release token pool using the pool owner wallet. Pass `poolProgramAddress` only for a
   * custom program; set `rebalancer` to the default/zero public key
   * (`11111111111111111111111111111111`) to disable rebalancing.
   *
   * @remarks
   * ⚠️ **Consequence:** Rebalancer is the address allowed to provide or withdraw liquidity.
   * Setting the zero address (`11111111111111111111111111111111`) removes the rebalancer; until a new one
   * is set, **no account can provide or withdraw liquidity**, even liquidity already in the pool.
   * This does not affect whether the pool accepts liquidity — see {@link setCanAcceptLiquidity}.
   *
   * @see {@link generateUnsignedSetRebalancer}
   * @see {@link setCanAcceptLiquidity}
   * @see {@link generateUnsignedSetCanAcceptLiquidity}
   *
   * @throws {@link CCIPWalletInvalidError} If `wallet` cannot sign Solana transactions.
   * @throws {@link CCTParamsInvalidError} If a pool parameter is invalid or the authority differs
   * from the executing wallet.
   * @throws {@link CCTTxFailedError} If the wallet is not the pool owner or simulation/submission fails.
   *
   * @example
   * ```ts
   * const cct = SolanaTokenManager.fromChain(chain)
   * await cct.setRebalancer({
   *   tokenAddress: mint,
   *   rebalancer,
   *   wallet,
   * })
   * ```
   *
   * @example Disable rebalancing
   * ```ts
   * const cct = SolanaTokenManager.fromChain(chain)
   * await cct.setRebalancer({
   *   tokenAddress: mint,
   *   rebalancer: PublicKey.default.toBase58(), // disable
   *   wallet,
   * })
   * ```
   */
  setRebalancer(opts: ExecuteSetRebalancerParams): Promise<ExecuteSetRebalancerResult> {
    return this.#setRebalancer.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned instruction that proposes a new owner for an initialized Solana token pool.
   * Pass `poolProgramAddress` for a non-canonical pool program; `authority` defaults to `payer`.
   * The operation reads pool state and rejects the current owner or default public key. The proposed
   * owner must accept ownership separately before the transfer takes effect.
   *
   * @see {@link transferPoolOwnership}
   * @see {@link generateUnsignedAcceptPoolOwnership}
   *
   * @throws {@link CCTParamsInvalidError} If a pool parameter or public key is invalid.
   * @throws {@link CCIPTokenPoolStateNotFoundError} If the token pool account does not exist.
   *
   * @example
   * ```ts
   * const cct = SolanaTokenManager.fromChain(chain)
   * const unsigned = await cct.generateUnsignedTransferPoolOwnership({
   *   tokenAddress: mint,
   *   newOwner,
   *   payer,
   *   authority,
   * })
   * ```
   */
  generateUnsignedTransferPoolOwnership(
    opts: GenerateTransferPoolOwnershipParams,
  ): Promise<GenerateTransferPoolOwnershipResult> {
    return this.#transferPoolOwnership.generate(this.chain, opts)
  }

  /**
   * Proposes a new owner for an initialized Solana token pool using the current owner wallet.
   * It rejects the current owner or default public key. The proposed owner must accept ownership
   * separately before the transfer takes effect.
   *
   * @see {@link generateUnsignedTransferPoolOwnership}
   * @see {@link acceptPoolOwnership}
   *
   * @throws {@link CCIPWalletInvalidError} If `wallet` cannot sign Solana transactions.
   * @throws {@link CCTParamsInvalidError} If a pool parameter is invalid or the authority differs
   * from the executing wallet.
   * @throws {@link CCIPTokenPoolStateNotFoundError} If the token pool account does not exist.
   * @throws {@link CCTTxFailedError} If the wallet is not the pool owner or simulation/submission fails.
   *
   * @example
   * ```ts
   * const cct = SolanaTokenManager.fromChain(chain)
   * await cct.transferPoolOwnership({
   *   tokenAddress: mint,
   *   newOwner,
   *   wallet,
   * })
   * ```
   */
  transferPoolOwnership(
    opts: ExecuteTransferPoolOwnershipParams,
  ): Promise<ExecuteTransferPoolOwnershipResult> {
    return this.#transferPoolOwnership.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned instruction that accepts pending ownership of an initialized Solana token
   * pool. Pass `poolProgramAddress` for a non-canonical pool program; `authority` defaults to
   * `payer`. The operation reads pool state and requires it to be the proposed owner.
   *
   * @see {@link acceptPoolOwnership}
   * @see {@link generateUnsignedTransferPoolOwnership}
   *
   * @throws {@link CCTParamsInvalidError} If a pool parameter or public key is invalid.
   * @throws {@link CCIPTokenPoolStateNotFoundError} If the token pool account does not exist.
   *
   * @example
   * ```ts
   * const cct = SolanaTokenManager.fromChain(chain)
   * const unsigned = await cct.generateUnsignedAcceptPoolOwnership({
   *   tokenAddress: mint,
   *   payer,
   *   authority,
   * })
   * ```
   */
  generateUnsignedAcceptPoolOwnership(
    opts: GenerateAcceptPoolOwnershipParams,
  ): Promise<GenerateAcceptPoolOwnershipResult> {
    return this.#acceptPoolOwnership.generate(this.chain, opts)
  }

  /**
   * Accepts pending ownership of an initialized Solana token pool using the proposed owner wallet.
   * It verifies the wallet is the proposed owner before submitting.
   *
   * @see {@link generateUnsignedAcceptPoolOwnership}
   * @see {@link transferPoolOwnership}
   *
   * @throws {@link CCIPWalletInvalidError} If `wallet` cannot sign Solana transactions.
   * @throws {@link CCTParamsInvalidError} If a pool parameter is invalid or the authority differs
   * from the executing wallet.
   * @throws {@link CCIPTokenPoolStateNotFoundError} If the token pool account does not exist.
   * @throws {@link CCTTxFailedError} If the wallet is not the proposed owner or
   * simulation/submission fails.
   *
   * @example
   * ```ts
   * const cct = SolanaTokenManager.fromChain(chain)
   * await cct.acceptPoolOwnership({
   *   tokenAddress: mint,
   *   wallet,
   * })
   * ```
   */
  acceptPoolOwnership(
    opts: ExecuteAcceptPoolOwnershipParams,
  ): Promise<ExecuteAcceptPoolOwnershipResult> {
    return this.#acceptPoolOwnership.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned instruction that sets inbound and outbound rate limits for an initialized
   * Solana token pool remote-chain config. Pass `poolProgramAddress` for a non-canonical pool
   * program; `authority` defaults to `payer`.
   *
   * @remarks On-chain execution requires `authority` to be the pool owner or rate-limit admin.
   * The remote-chain config must already exist. Enabled limits require `rate <= capacity`;
   * disabled limits default omitted values to zero and reject nonzero values.
   *
   * @see {@link setChainRateLimit}
   * @see {@link generateUnsignedInitChainRemoteConfig}
   *
   * @throws {@link CCTParamsInvalidError} If a pool parameter, rate limit, or selector is invalid.
   *
   * @example
   * ```ts
   * const cct = SolanaTokenManager.fromChain(chain)
   * const unsigned = await cct.generateUnsignedSetChainRateLimit({
   *   tokenAddress: mint,
   *   remoteChainSelector: 5009297550715157269n,
   *   inbound: { enabled: true, capacity: 1_000_000n, rate: 1_000n },
   *   outbound: { enabled: false }, // Disabled limits default capacity and rate to zero.
   *   payer,
   *   authority,
   * })
   * ```
   */
  generateUnsignedSetChainRateLimit(
    opts: GenerateSetChainRateLimitParams,
  ): Promise<GenerateSetChainRateLimitResult> {
    return this.#setChainRateLimit.generate(this.chain, opts)
  }

  /**
   * Sets inbound and outbound rate limits for an initialized Solana token pool remote-chain config
   * with the pool owner or rate-limit admin wallet.
   *
   * @remarks The remote-chain config must already exist. Enabled limits require `rate <= capacity`;
   * disabled limits default omitted values to zero and reject nonzero values.
   *
   * @see {@link generateUnsignedSetChainRateLimit}
   * @see {@link initChainRemoteConfig}
   *
   * @throws {@link CCIPWalletInvalidError} If `wallet` cannot sign Solana transactions.
   * @throws {@link CCTParamsInvalidError} If a pool parameter or rate limit is invalid, or the
   * authority differs from the executing wallet.
   * @throws {@link CCTTxFailedError} If the chain config does not exist, the wallet is neither the
   * pool owner nor rate-limit admin, or simulation/submission fails.
   *
   * @example
   * ```ts
   * const cct = SolanaTokenManager.fromChain(chain)
   * await cct.setChainRateLimit({
   *   tokenAddress: mint,
   *   remoteChainSelector: 5009297550715157269n,
   *   inbound: { enabled: true, capacity: 1_000_000n, rate: 1_000n },
   *   outbound: { enabled: false }, // Disabled limits default capacity and rate to zero.
   *   wallet,
   * })
   * ```
   */
  setChainRateLimit(opts: ExecuteSetChainRateLimitParams): Promise<ExecuteSetChainRateLimitResult> {
    return this.#setChainRateLimit.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned instruction that creates a CCIP 2.0 token pool's `ChainConfigV2` for a
   * remote chain: the lane's allowed finality, token transfer fees, and CCVs. It also creates, if
   * missing, the fee vault token account where the lane's in-token BPS fee accrues. Pass
   * `poolProgramAddress` for a non-canonical pool program; `authority` defaults to `payer`.
   *
   * @remarks On-chain execution requires `authority` to be the pool owner, who pays the rent. The
   * config must not exist yet. Omitted fields default to full finality only, no token transfer
   * fees, and no pool CCVs.
   *
   * @see {@link initChainConfigV2}
   * @see {@link generateUnsignedEditChainConfigV2}
   *
   * @throws {@link CCTParamsInvalidError} If a parameter is malformed, the pool program would
   * reject the config, or the pool is a CCTP or Lombard pool, which keeps no fee vault.
   * @throws {@link CCTOperationUnsupportedError} If the pool program predates CCIP 2.0.
   *
   * @example
   * ```ts
   * const cct = SolanaTokenManager.fromChain(chain)
   * const unsigned = await cct.generateUnsignedInitChainConfigV2({
   *   tokenAddress: mint,
   *   remoteChainSelector: 16015286601757825753n,
   *   allowedFinality: { finalityDepth: 10 }, // FTF from 10 blocks deep
   *   ccvConfig: { outboundCCVs: [committeeVerifier], inboundCCVs: [committeeVerifier] },
   *   payer,
   *   authority,
   * })
   * ```
   */
  generateUnsignedInitChainConfigV2(
    opts: GenerateInitChainConfigV2Params,
  ): Promise<GenerateInitChainConfigV2Result> {
    return this.#initChainConfigV2.generate(this.chain, opts)
  }

  /**
   * Creates a CCIP 2.0 token pool's `ChainConfigV2` for a remote chain with the pool owner wallet.
   *
   * @remarks The config must not exist yet. Omitted fields default to full finality only, no
   * token transfer fees, and no pool CCVs.
   *
   * @see {@link generateUnsignedInitChainConfigV2}
   * @see {@link editChainConfigV2}
   *
   * @throws {@link CCIPWalletInvalidError} If `wallet` cannot sign Solana transactions.
   * @throws {@link CCTParamsInvalidError} If a parameter is invalid, the pool is a CCTP or Lombard
   * pool, or the authority differs from the executing wallet.
   * @throws {@link CCTOperationUnsupportedError} If the pool program predates CCIP 2.0.
   * @throws {@link CCTTxFailedError} If the config already exists, the wallet is not the pool
   * owner, or simulation/submission fails.
   *
   * @example
   * ```ts
   * const cct = SolanaTokenManager.fromChain(chain)
   * await cct.initChainConfigV2({
   *   tokenAddress: mint,
   *   remoteChainSelector: 16015286601757825753n,
   *   allowedFinality: { finalityDepth: 10 },
   *   wallet,
   * })
   * ```
   */
  initChainConfigV2(opts: ExecuteInitChainConfigV2Params): Promise<ExecuteInitChainConfigV2Result> {
    return this.#initChainConfigV2.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned instruction that edits a CCIP 2.0 token pool's `ChainConfigV2` for a remote
   * chain. Pass `poolProgramAddress` for a non-canonical pool program; `authority` defaults to
   * `payer`.
   *
   * @remarks On-chain execution requires `authority` to be the pool owner. Each of
   * `allowedFinality`, `tokenTransferFeeConfig` and `ccvConfig` replaces that part of the config in
   * full when passed, and keeps its current value when omitted (`ccvConfig: {}` clears the CCVs).
   * Kept values are read when the instruction is built, so build it close to execution if the
   * config may change meanwhile. Read them with `chain.getTokenPoolConfig` (finality and fees) and
   * {@link getCCVConfig}. The config must exist.
   *
   * @see {@link editChainConfigV2}
   * @see {@link getCCVConfig}
   * @see {@link generateUnsignedInitChainConfigV2}
   *
   * @throws {@link CCTParamsInvalidError} If a parameter is malformed or the pool program would
   * reject the config.
   * @throws {@link CCTOperationUnsupportedError} If the pool program predates CCIP 2.0.
   * @throws {@link CCIPTokenPoolChainConfigNotFoundError} If a config field is omitted and the lane
   * has no `ChainConfigV2`.
   * @throws {@link CCTDataDecodeError} If a config field is omitted and the lane's `ChainConfigV2`
   * cannot be decoded.
   *
   * @example
   * ```ts
   * const cct = SolanaTokenManager.fromChain(chain)
   * const unsigned = await cct.generateUnsignedEditChainConfigV2({
   *   tokenAddress: mint,
   *   remoteChainSelector: 16015286601757825753n,
   *   allowedFinality: { finalityDepth: 10, finalitySafe: true },
   *   payer,
   *   authority,
   * })
   * ```
   */
  generateUnsignedEditChainConfigV2(
    opts: GenerateEditChainConfigV2Params,
  ): Promise<GenerateEditChainConfigV2Result> {
    return this.#editChainConfigV2.generate(this.chain, opts)
  }

  /**
   * Edits a CCIP 2.0 token pool's `ChainConfigV2` for a remote chain with the pool owner wallet.
   *
   * @remarks Each of `allowedFinality`, `tokenTransferFeeConfig` and `ccvConfig` replaces that part
   * of the config in full when passed, and keeps its current value when omitted (`ccvConfig: {}`
   * clears the CCVs). The config must exist.
   *
   * @see {@link generateUnsignedEditChainConfigV2}
   * @see {@link getCCVConfig}
   * @see {@link initChainConfigV2}
   *
   * @throws {@link CCIPWalletInvalidError} If `wallet` cannot sign Solana transactions.
   * @throws {@link CCTParamsInvalidError} If a parameter is invalid or the authority differs from
   * the executing wallet.
   * @throws {@link CCTOperationUnsupportedError} If the pool program predates CCIP 2.0.
   * @throws {@link CCIPTokenPoolChainConfigNotFoundError} If a config field is omitted and the lane
   * has no `ChainConfigV2`.
   * @throws {@link CCTDataDecodeError} If a config field is omitted and the lane's `ChainConfigV2`
   * cannot be decoded.
   * @throws {@link CCTTxFailedError} If the config does not exist, the wallet is not the pool
   * owner, or simulation/submission fails.
   *
   * @example
   * ```ts
   * const cct = SolanaTokenManager.fromChain(chain)
   * await cct.editChainConfigV2({
   *   tokenAddress: mint,
   *   remoteChainSelector: 16015286601757825753n,
   *   allowedFinality: { finalityDepth: 10, finalitySafe: true },
   *   wallet,
   * })
   * ```
   */
  editChainConfigV2(opts: ExecuteEditChainConfigV2Params): Promise<ExecuteEditChainConfigV2Result> {
    return this.#editChainConfigV2.execute(this.chain, opts)
  }

  /**
   * Reads the CCVs a CCIP 2.0 token pool requires on a remote chain's lane, from its
   * `ChainConfigV2`. Pass `poolProgramAddress` for a non-canonical pool program.
   *
   * @remarks The result has the shape of the `ccvConfig` param of {@link editChainConfigV2} and
   * {@link initChainConfigV2}, so it can be modified and passed back; edit keeps the lane's
   * finality and fees when they are omitted. A lane without a
   * `ChainConfigV2` returns empty lists and a `0n` `thresholdAmount`: the pool requires no CCVs of
   * its own on it. Base lists apply to every transfer; threshold lists add CCVs from
   * `thresholdAmount` (local mint base units) when it is positive. These are the pool's own CCVs,
   * required on top of the lane's.
   *
   * @see {@link generateUnsignedEditChainConfigV2}
   *
   * @throws {@link CCTParamsInvalidError} If the token or pool program address or remote selector is
   * invalid.
   * @throws {@link CCIPTokenPoolStateNotFoundError} If the pool state account does not exist.
   * @throws {@link CCTOperationUnsupportedError} If the pool program predates CCIP 2.0.
   * @throws {@link CCTDataDecodeError} If the lane's `ChainConfigV2` cannot be decoded.
   *
   * @example
   * ```ts
   * const cct = SolanaTokenManager.fromChain(chain)
   * const { inboundCCVs, outboundCCVs, thresholdAmount } = await cct.getCCVConfig({
   *   tokenAddress: mint,
   *   remoteChainSelector: 16015286601757825753n,
   * })
   * console.log({ inboundCCVs, outboundCCVs, thresholdAmount })
   * ```
   */
  getCCVConfig(opts: GetCCVConfigParams): Promise<GetCCVConfigResult> {
    return this.#getCCVConfig.query(this.chain, opts)
  }

  /**
   * Builds an unsigned instruction that creates a CCIP 2.0 token pool's faster-than-finality (FTF)
   * rate limits for a remote chain, held in its FTF `ChainConfigOverride`. Pass
   * `poolProgramAddress` for a non-canonical pool program; `authority` defaults to `payer`.
   *
   * @remarks On-chain execution requires `authority` to be the pool owner, who pays the rent. The
   * FTF rate limits must not exist yet. Enabled limits require `rate <= capacity`; disabled limits
   * default omitted values to zero and reject nonzero values.
   *
   * @see {@link initFastFinalityRateLimit}
   * @see {@link generateUnsignedSetFastFinalityRateLimit}
   * @see {@link generateUnsignedDeleteFastFinalityRateLimit}
   *
   * @throws {@link CCTParamsInvalidError} If a pool parameter, rate limit, or selector is invalid.
   * @throws {@link CCTOperationUnsupportedError} If the pool program predates CCIP 2.0.
   *
   * @example
   * ```ts
   * const cct = SolanaTokenManager.fromChain(chain)
   * const unsigned = await cct.generateUnsignedInitFastFinalityRateLimit({
   *   tokenAddress: mint,
   *   remoteChainSelector: 16015286601757825753n,
   *   inbound: { enabled: true, capacity: 1_000_000n, rate: 1_000n },
   *   outbound: { enabled: true, capacity: 1_000_000n, rate: 1_000n },
   *   payer,
   *   authority,
   * })
   * ```
   */
  generateUnsignedInitFastFinalityRateLimit(
    opts: GenerateInitFastFinalityRateLimitParams,
  ): Promise<GenerateInitFastFinalityRateLimitResult> {
    return this.#initFastFinalityRateLimit.generate(this.chain, opts)
  }

  /**
   * Creates a CCIP 2.0 token pool's faster-than-finality (FTF) rate limits for a remote chain with
   * the pool owner wallet.
   *
   * @remarks The FTF rate limits must not exist yet.
   *
   * @see {@link generateUnsignedInitFastFinalityRateLimit}
   * @see {@link setFastFinalityRateLimit}
   *
   * @throws {@link CCIPWalletInvalidError} If `wallet` cannot sign Solana transactions.
   * @throws {@link CCTParamsInvalidError} If a pool parameter or rate limit is invalid, or the
   * authority differs from the executing wallet.
   * @throws {@link CCTOperationUnsupportedError} If the pool program predates CCIP 2.0.
   * @throws {@link CCTTxFailedError} If the FTF rate limits already exist, the wallet is not the
   * pool owner, or simulation/submission fails.
   *
   * @example
   * ```ts
   * const cct = SolanaTokenManager.fromChain(chain)
   * await cct.initFastFinalityRateLimit({
   *   tokenAddress: mint,
   *   remoteChainSelector: 16015286601757825753n,
   *   inbound: { enabled: true, capacity: 1_000_000n, rate: 1_000n },
   *   outbound: { enabled: false },
   *   wallet,
   * })
   * ```
   */
  initFastFinalityRateLimit(
    opts: ExecuteInitFastFinalityRateLimitParams,
  ): Promise<ExecuteInitFastFinalityRateLimitResult> {
    return this.#initFastFinalityRateLimit.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned instruction that sets a CCIP 2.0 token pool's faster-than-finality (FTF)
   * rate limits for a remote chain. Pass `poolProgramAddress` for a non-canonical pool program;
   * `authority` defaults to `payer`.
   *
   * @remarks On-chain execution requires `authority` to be the pool owner or rate-limit admin. The
   * FTF rate limits must already exist. Enabled limits require `rate <= capacity`; disabled limits
   * default omitted values to zero and reject nonzero values.
   *
   * @see {@link setFastFinalityRateLimit}
   * @see {@link generateUnsignedInitFastFinalityRateLimit}
   *
   * @throws {@link CCTParamsInvalidError} If a pool parameter, rate limit, or selector is invalid.
   * @throws {@link CCTOperationUnsupportedError} If the pool program predates CCIP 2.0.
   *
   * @example
   * ```ts
   * const cct = SolanaTokenManager.fromChain(chain)
   * const unsigned = await cct.generateUnsignedSetFastFinalityRateLimit({
   *   tokenAddress: mint,
   *   remoteChainSelector: 16015286601757825753n,
   *   inbound: { enabled: true, capacity: 2_000_000n, rate: 2_000n },
   *   outbound: { enabled: false },
   *   payer,
   *   authority,
   * })
   * ```
   */
  generateUnsignedSetFastFinalityRateLimit(
    opts: GenerateSetFastFinalityRateLimitParams,
  ): Promise<GenerateSetFastFinalityRateLimitResult> {
    return this.#setFastFinalityRateLimit.generate(this.chain, opts)
  }

  /**
   * Sets a CCIP 2.0 token pool's faster-than-finality (FTF) rate limits for a remote chain with
   * the pool owner or rate-limit admin wallet.
   *
   * @remarks The FTF rate limits must already exist.
   *
   * @see {@link generateUnsignedSetFastFinalityRateLimit}
   * @see {@link initFastFinalityRateLimit}
   *
   * @throws {@link CCIPWalletInvalidError} If `wallet` cannot sign Solana transactions.
   * @throws {@link CCTParamsInvalidError} If a pool parameter or rate limit is invalid, or the
   * authority differs from the executing wallet.
   * @throws {@link CCTOperationUnsupportedError} If the pool program predates CCIP 2.0.
   * @throws {@link CCTTxFailedError} If the FTF rate limits do not exist, the wallet is neither the
   * pool owner nor rate-limit admin, or simulation/submission fails.
   *
   * @example
   * ```ts
   * const cct = SolanaTokenManager.fromChain(chain)
   * await cct.setFastFinalityRateLimit({
   *   tokenAddress: mint,
   *   remoteChainSelector: 16015286601757825753n,
   *   inbound: { enabled: true, capacity: 2_000_000n, rate: 2_000n },
   *   outbound: { enabled: false },
   *   wallet,
   * })
   * ```
   */
  setFastFinalityRateLimit(
    opts: ExecuteSetFastFinalityRateLimitParams,
  ): Promise<ExecuteSetFastFinalityRateLimitResult> {
    return this.#setFastFinalityRateLimit.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned instruction that deletes a CCIP 2.0 token pool's faster-than-finality (FTF)
   * rate limits for a remote chain, closing its FTF `ChainConfigOverride`. Pass
   * `poolProgramAddress` for a non-canonical pool program; `authority` defaults to `payer`.
   *
   * @remarks On-chain execution requires `authority` to be the pool owner, who receives the rent.
   *
   * @see {@link deleteFastFinalityRateLimit}
   * @see {@link generateUnsignedInitFastFinalityRateLimit}
   *
   * @throws {@link CCTParamsInvalidError} If a pool parameter or selector is invalid.
   * @throws {@link CCTOperationUnsupportedError} If the pool program predates CCIP 2.0.
   *
   * @example
   * ```ts
   * const cct = SolanaTokenManager.fromChain(chain)
   * const unsigned = await cct.generateUnsignedDeleteFastFinalityRateLimit({
   *   tokenAddress: mint,
   *   remoteChainSelector: 16015286601757825753n,
   *   payer,
   *   authority,
   * })
   * ```
   */
  generateUnsignedDeleteFastFinalityRateLimit(
    opts: GenerateDeleteFastFinalityRateLimitParams,
  ): Promise<GenerateDeleteFastFinalityRateLimitResult> {
    return this.#deleteFastFinalityRateLimit.generate(this.chain, opts)
  }

  /**
   * Deletes a CCIP 2.0 token pool's faster-than-finality (FTF) rate limits for a remote chain with
   * the pool owner wallet.
   *
   * @see {@link generateUnsignedDeleteFastFinalityRateLimit}
   *
   * @throws {@link CCIPWalletInvalidError} If `wallet` cannot sign Solana transactions.
   * @throws {@link CCTParamsInvalidError} If a pool parameter is invalid or the authority differs
   * from the executing wallet.
   * @throws {@link CCTOperationUnsupportedError} If the pool program predates CCIP 2.0.
   * @throws {@link CCTTxFailedError} If the FTF rate limits do not exist, the wallet is not the
   * pool owner, or simulation/submission fails.
   *
   * @example
   * ```ts
   * const cct = SolanaTokenManager.fromChain(chain)
   * await cct.deleteFastFinalityRateLimit({
   *   tokenAddress: mint,
   *   remoteChainSelector: 16015286601757825753n,
   *   wallet,
   * })
   * ```
   */
  deleteFastFinalityRateLimit(
    opts: ExecuteDeleteFastFinalityRateLimitParams,
  ): Promise<ExecuteDeleteFastFinalityRateLimitResult> {
    return this.#deleteFastFinalityRateLimit.execute(this.chain, opts)
  }

  /**
   * Builds unsigned instructions that withdraw the fees a CCIP 2.0 token pool accrued in one fee
   * token, into the `recipient`'s associated token account, which is created first if missing.
   * Pass `poolProgramAddress` for a non-canonical pool program; `authority` defaults to `payer`.
   *
   * @remarks On-chain execution requires `authority` to be the pool owner. The pool's balance in
   * the fee token must be positive and at least `amount`, which defaults to the whole balance.
   *
   * @see {@link withdrawFeeTokens}
   *
   * @throws {@link CCTParamsInvalidError} If a public key or the amount is invalid, or the pool is
   * a CCTP or Lombard pool, which withdraws fees with its own instruction.
   * @throws {@link CCTOperationUnsupportedError} If the pool program predates CCIP 2.0.
   *
   * @example
   * ```ts
   * const cct = SolanaTokenManager.fromChain(chain)
   * const unsigned = await cct.generateUnsignedWithdrawFeeTokens({
   *   tokenAddress: mint,
   *   feeTokenAddress: linkMint,
   *   recipient: treasury,
   *   payer,
   *   authority,
   * })
   * ```
   */
  generateUnsignedWithdrawFeeTokens(
    opts: GenerateWithdrawFeeTokensParams,
  ): Promise<GenerateWithdrawFeeTokensResult> {
    return this.#withdrawFeeTokens.generate(this.chain, opts)
  }

  /**
   * Withdraws the fees a CCIP 2.0 token pool accrued in one fee token with the pool owner wallet.
   *
   * @remarks The pool's balance in the fee token must be positive and at least `amount`, which
   * defaults to the whole balance.
   *
   * @see {@link generateUnsignedWithdrawFeeTokens}
   *
   * @throws {@link CCIPWalletInvalidError} If `wallet` cannot sign Solana transactions.
   * @throws {@link CCTParamsInvalidError} If a public key or the amount is invalid, the pool is a
   * CCTP or Lombard pool, or the authority differs from the executing wallet.
   * @throws {@link CCTOperationUnsupportedError} If the pool program predates CCIP 2.0.
   * @throws {@link CCTTxFailedError} If there are no fees to withdraw, the wallet is not the pool
   * owner, or simulation/submission fails.
   *
   * @example
   * ```ts
   * const cct = SolanaTokenManager.fromChain(chain)
   * await cct.withdrawFeeTokens({
   *   tokenAddress: mint,
   *   feeTokenAddress: linkMint,
   *   recipient: treasury,
   *   wallet,
   * })
   * ```
   */
  withdrawFeeTokens(opts: ExecuteWithdrawFeeTokensParams): Promise<ExecuteWithdrawFeeTokensResult> {
    return this.#withdrawFeeTokens.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned instruction that replaces an initialized Solana token pool remote-chain
   * config. Initialize the config first with `generateUnsignedInitChainRemoteConfig`. Each call
   * replaces the remote token address, pool addresses, and decimals. Pass `poolProgramAddress`
   * for a non-canonical pool program; `authority` defaults to `payer`.
   *
   * @see {@link editChainRemoteConfig}
   * @see {@link generateUnsignedInitChainRemoteConfig}
   * @see {@link generateUnsignedDeleteChainRemoteConfig}
   *
   * @throws {@link CCTParamsInvalidError} If a pool parameter or remote config value is invalid.
   *
   * @example
   * ```ts
   * const cct = SolanaTokenManager.fromChain(chain)
   * const unsigned = await cct.generateUnsignedEditChainRemoteConfig({
   *   tokenAddress: mint,
   *   remoteChainSelector: 5009297550715157269n,
   *   remoteTokenAddress: '0x1234567890abcdef1234567890abcdef12345678',
   *   remotePoolAddresses: ['0x1234567890abcdef1234567890abcdef12345678'],
   *   remoteTokenDecimals: 18,
   *   payer,
   *   authority,
   * })
   * ```
   */
  generateUnsignedEditChainRemoteConfig(
    opts: GenerateEditChainRemoteConfigParams,
  ): Promise<GenerateEditChainRemoteConfigResult> {
    return this.#editChainRemoteConfig.generate(this.chain, opts)
  }

  /**
   * Replaces an initialized Solana token pool remote-chain config with the pool owner wallet.
   * Initialize the config first with `initChainRemoteConfig`. Each call replaces the remote token
   * address, pool addresses, and decimals.
   *
   * @see {@link generateUnsignedEditChainRemoteConfig}
   * @see {@link initChainRemoteConfig}
   * @see {@link deleteChainRemoteConfig}
   *
   * @throws {@link CCIPWalletInvalidError} If `wallet` cannot sign Solana transactions.
   * @throws {@link CCTParamsInvalidError} If a pool parameter is invalid or the authority differs
   * from the executing wallet.
   * @throws {@link CCTTxFailedError} If simulation or the pool rejects the transaction.
   *
   * @example
   * ```ts
   * const cct = SolanaTokenManager.fromChain(chain)
   * await cct.editChainRemoteConfig({
   *   tokenAddress: mint,
   *   remoteChainSelector: 5009297550715157269n,
   *   remoteTokenAddress: '0x1234567890abcdef1234567890abcdef12345678',
   *   remotePoolAddresses: ['0x1234567890abcdef1234567890abcdef12345678'],
   *   remoteTokenDecimals: 18,
   *   wallet,
   * })
   * ```
   */
  editChainRemoteConfig(
    opts: ExecuteEditChainRemoteConfigParams,
  ): Promise<ExecuteEditChainRemoteConfigResult> {
    return this.#editChainRemoteConfig.execute(this.chain, opts)
  }

  /**
   * Builds unsigned Solana lookup table extend instructions.
   *
   * Pass `tokenAddress` (plus `poolProgramAddress` for a non-canonical pool program) to append the
   * standard CCIP pool addresses; pass `additionalAddresses` to append manual addresses. `authority`
   * defaults to `payer`.
   *
   * @throws {@link CCTParamsInvalidError} If an address or lookup table parameter is invalid.
   * @throws {@link CCIPTokenMintNotFoundError} If the mint does not exist.
   * @throws {@link CCIPTokenMintInvalidError} If the mint is not owned by an SPL Token program.
   *
   * @example
   * ```ts
   * const cct = SolanaTokenManager.fromChain(chain)
   * const unsigned = await cct.generateUnsignedAppendToLookupTable({
   *   lookupTableAddress,
   *   payer: squadsVault,
   *   authority: squadsVault,
   *   tokenAddress: mint,
   *   poolProgramAddress: poolProgram,
   *   additionalAddresses: [extraAccount],
   * })
   * ```
   */
  generateUnsignedAppendToLookupTable(
    opts: GenerateAppendToLookupTableParams,
  ): Promise<GenerateAppendToLookupTableResult> {
    return this.#appendToLookupTable.generate(this.chain, opts)
  }

  /**
   * Extends a Solana lookup table.
   *
   * Pass `tokenAddress` (plus `poolProgramAddress` for a non-canonical pool program) to append the
   * standard CCIP pool addresses.
   *
   * @throws {@link CCIPWalletInvalidError} If `wallet` cannot sign Solana transactions.
   * @throws {@link CCTParamsInvalidError} If an address or lookup table parameter is invalid.
   * @throws {@link CCIPTokenMintNotFoundError} If the mint does not exist.
   * @throws {@link CCIPTokenMintInvalidError} If the mint is not owned by an SPL Token program.
   * @throws {@link CCTTxFailedError} If transaction simulation or submission fails.
   *
   * @example
   * ```ts
   * const cct = SolanaTokenManager.fromChain(chain)
   * await cct.appendToLookupTable({
   *   lookupTableAddress,
   *   wallet,
   *   tokenAddress: mint,
   *   poolProgramAddress: poolProgram,
   *   additionalAddresses: [extraAccount],
   * })
   * ```
   */
  appendToLookupTable(
    opts: ExecuteAppendToLookupTableParams,
  ): Promise<ExecuteAppendToLookupTableResult> {
    return this.#appendToLookupTable.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned Solana instruction that accepts a pending token administrator role.
   *
   * The supplied authority must be the pending token administrator.
   *
   * @remarks
   * Call this after {@link generateUnsignedRegisterAdmin} or {@link generateUnsignedTransferAdmin}
   * and before {@link generateUnsignedSetPool}. `authority` defaults to `payer`; Squads/vault
   * flows should use this method with their fee payer and signing authority explicitly.
   *
   * @see {@link generateUnsignedRegisterAdmin}
   * @see {@link generateUnsignedTransferAdmin}
   * @see {@link generateUnsignedSetPool}
   *
   * @throws {@link CCTParamsInvalidError} If an address is invalid or the authority is not the
   * pending token administrator.
   * @throws {@link CCIPContractNotRouterError} If `address` does not resolve to a Router.
   * @throws {@link CCIPTokenNotConfiguredError} If the token is not registered.
   *
   * @example
   * ```ts
   * const cct = SolanaTokenManager.fromChain(chain)
   * const unsigned = await cct.generateUnsignedAcceptAdmin({
   *   tokenAddress: mint,
   *   address: router,
   *   payer: pendingAdmin,
   * })
   * ```
   */
  generateUnsignedAcceptAdmin(opts: GenerateAcceptAdminParams): Promise<GenerateAcceptAdminResult> {
    return this.#acceptAdmin.generate(this.chain, opts)
  }

  /**
   * Accepts a pending token administrator role using the pending administrator wallet.
   *
   * @remarks
   * Call this after {@link registerAdmin} or {@link transferAdmin} and before {@link setPool}.
   * `authority` defaults to `wallet`; Squads/vault flows should use
   * {@link generateUnsignedAcceptAdmin} instead.
   *
   * @see {@link registerAdmin}
   * @see {@link transferAdmin}
   * @see {@link setPool}
   *
   * @throws {@link CCIPWalletInvalidError} If `wallet` cannot sign Solana transactions.
   * @throws {@link CCTParamsInvalidError} If an address is invalid or `authority` does not match
   * the executing wallet/pending token administrator.
   * @throws {@link CCIPContractNotRouterError} If `address` does not resolve to a Router.
   * @throws {@link CCIPTokenNotConfiguredError} If the token is not registered.
   * @throws {@link CCTTxFailedError} If simulation or the Router rejects the transaction.
   *
   * @example
   * ```ts
   * const cct = SolanaTokenManager.fromChain(chain)
   * await cct.acceptAdmin({ tokenAddress: mint, address: router, wallet: pendingAdminWallet })
   * ```
   */
  acceptAdmin(opts: ExecuteAcceptAdminParams): Promise<ExecuteAcceptAdminResult> {
    return this.#acceptAdmin.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned instruction that replaces an initial pending registry administrator.
   *
   * @remarks
   * Only the mint authority may authorize this recovery path, and only while the registry has no
   * accepted administrator. When the mint authority is a 1-of-N SPL multisig, `authority` is one of
   * its signers, and the Router's multisig instruction is used. It replaces the initial pending
   * administrator; the replacement must still call {@link generateUnsignedAcceptAdmin}.
   * `authority` defaults to `payer`; use this unsigned method for Squads/vault signatures.
   *
   * @see {@link ownerOverridePendingAdministrator} For wallet-based execution.
   * @see {@link generateUnsignedAcceptAdmin} The replacement administrator must accept separately.
   *
   * @throws {@link CCTParamsInvalidError} If an address is invalid, the registry already has an
   * accepted administrator, or the mint authority is a multisig whose threshold is not 1 or that
   * `authority` does not sign for.
   * @throws {@link CCIPContractNotRouterError} If `address` does not resolve to a Router.
   * @throws {@link CCIPTokenNotConfiguredError} If the token is not registered.
   * @throws {@link CCIPTokenMintNotFoundError} If the mint does not exist.
   *
   * @example
   * ```ts
   * const cct = SolanaTokenManager.fromChain(chain)
   * const unsigned = await cct.generateUnsignedOwnerOverridePendingAdministrator({
   *   tokenAddress: mint,
   *   address: router,
   *   newAdmin: replacementAdmin,
   *   payer: mintAuthority,
   * })
   * ```
   */
  generateUnsignedOwnerOverridePendingAdministrator(
    opts: GenerateOwnerOverridePendingAdministratorParams,
  ): Promise<GenerateOwnerOverridePendingAdministratorResult> {
    return this.#ownerOverridePendingAdministrator.generate(this.chain, opts)
  }

  /**
   * Replaces an initial pending registry administrator using the mint authority wallet.
   *
   * @remarks
   * This recovery path only works while the registry has no accepted administrator. It replaces the
   * initial pending administrator; it does not make the replacement an administrator. The replacement
   * must call {@link acceptAdmin} separately. `authority` defaults to `wallet`, which may also be
   * a signer of a 1-of-N SPL multisig mint authority; use
   * {@link generateUnsignedOwnerOverridePendingAdministrator} for Squads/vault flows.
   *
   * @see {@link generateUnsignedOwnerOverridePendingAdministrator} For externally signed transactions.
   * @see {@link acceptAdmin} The replacement administrator must accept the role separately.
   *
   * @throws {@link CCIPWalletInvalidError} If `wallet` cannot sign Solana transactions.
   * @throws {@link CCTParamsInvalidError} If an address is invalid, the registry already has an accepted
   * administrator, `authority` differs from the wallet, or the mint authority is a multisig whose
   * threshold is not 1 or that `authority` does not sign for.
   * @throws {@link CCIPContractNotRouterError} If `address` does not resolve to a Router.
   * @throws {@link CCIPTokenNotConfiguredError} If the token is not registered.
   * @throws {@link CCTTxFailedError} If the Router rejects a non-mint authority or the registry changes.
   *
   * @example
   * ```ts
   * const cct = SolanaTokenManager.fromChain(chain)
   * await cct.ownerOverridePendingAdministrator({
   *   tokenAddress: mint,
   *   address: router,
   *   newAdmin: replacementAdmin,
   *   wallet: mintAuthorityWallet,
   * })
   * ```
   */
  ownerOverridePendingAdministrator(
    opts: ExecuteOwnerOverridePendingAdministratorParams,
  ): Promise<ExecuteOwnerOverridePendingAdministratorResult> {
    return this.#ownerOverridePendingAdministrator.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned Solana token registration instruction.
   *
   * This proposes the registry administrator. The proposed admin must accept the role using
   * {@link generateUnsignedAcceptAdmin} before calling {@link generateUnsignedSetPool}. The
   * administrator defaults to the mint authority and the method to `owner`;
   * choose `ccip-admin` when the Router CCIP admin signs. Provide `administrator`
   * to nominate a different admin or register a mint with no mint authority.
   *
   * @remarks When the mint authority is a 1-of-N SPL multisig, the `owner` method takes one of its
   * signers as `authority` and uses the Router's multisig instruction. The administrator then
   * defaults to `authority`, as the multisig cannot accept the role; `ccip-admin` requires an
   * explicit `administrator`.
   *
   * @see {@link generateUnsignedAcceptAdmin}
   * @see {@link generateUnsignedSetPool}
   *
   * @throws {@link CCTParamsInvalidError} If an address or `registrationMethod` is invalid, the
   * authority does not match the selected registration method, `administrator` is required, or a
   * registry entry already exists for the token.
   * @throws {@link CCIPContractNotRouterError} If `address` does not resolve to a Router.
   * @throws {@link CCIPTokenMintNotFoundError} If the mint does not exist.
   * @throws {@link CCIPTokenMintInvalidError} If the mint is not owned by an SPL Token program.
   *
   * @example
   * ```ts
   * const cct = SolanaTokenManager.fromChain(chain)
   * const unsigned = await cct.generateUnsignedRegisterAdmin({
   *   tokenAddress: mint,
   *   address: router,
   *   payer: mintAuthority,
   * })
   * ```
   */
  generateUnsignedRegisterAdmin(
    opts: GenerateRegisterAdminParams,
  ): Promise<GenerateRegisterAdminResult> {
    return this.#registerAdmin.generate(this.chain, opts)
  }

  /**
   * Proposes a token registry administrator using the executing wallet as registration authority
   * and fee payer. The proposed admin must {@link acceptAdmin} before calling {@link setPool}.
   *
   * @remarks With a 1-of-N SPL multisig mint authority, the wallet registers as one of its signers
   * and is the default administrator; see {@link generateUnsignedRegisterAdmin}.
   *
   * @see {@link acceptAdmin}
   * @see {@link setPool}
   *
   * @throws {@link CCIPWalletInvalidError} If `wallet` cannot sign Solana transactions.
   * @throws {@link CCTParamsInvalidError} If an address or `registrationMethod` is invalid, the
   * authority does not match the selected registration method or executing wallet,
   * `administrator` is required, or a registry entry already exists for the token.
   * @throws {@link CCIPContractNotRouterError} If `address` does not resolve to a Router.
   * @throws {@link CCIPTokenMintNotFoundError} If the mint does not exist.
   * @throws {@link CCIPTokenMintInvalidError} If the mint is not owned by an SPL Token program.
   * @throws {@link CCTTxFailedError} If simulation or the Router rejects the transaction.
   *
   * @example
   * ```ts
   * const cct = SolanaTokenManager.fromChain(chain)
   * await cct.registerAdmin({
   *   tokenAddress: mint,
   *   address: router,
   *   wallet,
   * })
   * ```
   */
  registerAdmin(opts: ExecuteRegisterAdminParams): Promise<ExecuteRegisterAdminResult> {
    return this.#registerAdmin.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned instruction to remove addresses from a token pool allowlist. The pool must
   * be initialized first. Pass `poolProgramAddress` for a non-canonical pool program;
   * `authority` defaults to `payer`. Every removed address must already be allowlisted or the
   * transaction reverts.
   *
   * @remarks Removal does not change enforcement; removing the last allowed sender while the
   * allowlist is enabled blocks all senders — use `configureAllowlist` to toggle.
   *
   * @see {@link generateUnsignedConfigureAllowlist}
   * @see {@link removeFromAllowlist}
   *
   * @throws {@link CCTParamsInvalidError} If a pool parameter is invalid.
   *
   * @example
   * ```ts
   * const cct = SolanaTokenManager.fromChain(chain)
   * const unsigned = await cct.generateUnsignedRemoveFromAllowlist({
   *   tokenAddress: mint,
   *   remove: [sender],
   *   payer,
   *   authority,
   * })
   * ```
   */
  generateUnsignedRemoveFromAllowlist(
    opts: GenerateRemoveFromAllowlistParams,
  ): Promise<GenerateRemoveFromAllowlistResult> {
    return this.#removeFromAllowlist.generate(this.chain, opts)
  }

  /**
   * Removes addresses from an initialized Solana token pool allowlist using the pool owner wallet.
   * Every removed address must already be allowlisted or the transaction reverts.
   *
   * @remarks Removal does not change enforcement; removing the last allowed sender while the
   * allowlist is enabled blocks all senders — use `configureAllowlist` to toggle.
   *
   * @see {@link configureAllowlist}
   * @see {@link generateUnsignedRemoveFromAllowlist}
   *
   * @throws {@link CCIPWalletInvalidError} If `wallet` cannot sign Solana transactions.
   * @throws {@link CCTParamsInvalidError} If a pool parameter is invalid or the authority differs
   * from the executing wallet.
   * @throws {@link CCTTxFailedError} If transaction simulation or submission fails.
   *
   * @example
   * ```ts
   * const cct = SolanaTokenManager.fromChain(chain)
   * await cct.removeFromAllowlist({
   *   tokenAddress: mint,
   *   remove: [sender],
   *   wallet,
   * })
   * ```
   */
  removeFromAllowlist(
    opts: ExecuteRemoveFromAllowlistParams,
  ): Promise<ExecuteRemoveFromAllowlistResult> {
    return this.#removeFromAllowlist.execute(this.chain, opts)
  }

  /**
   * Builds unsigned Solana `setPool` instructions.
   *
   * The token must first be registered and its proposed administrator accepted. The `payer` pays
   * transaction fees; `authority` defaults to `payer`, while Squads/multisig flows should pass
   * the token admin/vault authority explicitly. For a newly deployed canonical pool, create the
   * pool signer's ATA before calling this operation.
   *
   * @see {@link generateUnsignedRegisterAdmin}
   * @see {@link generateUnsignedAcceptAdmin}
   * @see {@link generateUnsignedDeployTokenPool}
   * @see {@link generateUnsignedCreateTokenAccount}
   *
   * @throws {@link CCTParamsInvalidError} If an address or `writableIndexes` is invalid.
   * @throws {@link CCIPContractNotRouterError} If `address` does not resolve to a Router.
   *
   * @example
   * ```ts
   * const cct = SolanaTokenManager.fromChain(chain)
   * const unsigned = await cct.generateUnsignedSetPool({
   *   tokenAddress: mint,
   *   address: router,
   *   poolLookupTableAddress: lookupTable,
   *   payer: squadsVault,
   *   authority: tokenAdmin,
   * })
   * ```
   */
  generateUnsignedSetPool(opts: GenerateSetPoolParams): Promise<GenerateSetPoolResult> {
    return this.#setPool.generate(this.chain, opts)
  }

  /**
   * Registers a token pool. The token must first be registered and its proposed administrator
   * accepted; the wallet must be the token admin authority. For a newly deployed canonical pool,
   * create the pool signer's ATA before calling this operation.
   *
   * @see {@link registerAdmin}
   * @see {@link acceptAdmin}
   * @see {@link deployTokenPool}
   * @see {@link createTokenAccount}
   *
   * @throws {@link CCIPWalletInvalidError} If `wallet` cannot sign Solana transactions.
   * @throws {@link CCTParamsInvalidError} If an address or `writableIndexes` is invalid.
   * @throws {@link CCIPContractNotRouterError} If `address` does not resolve to a Router.
   * @throws {@link CCTTxFailedError} If simulation or the Router rejects the transaction.
   *
   * @example
   * ```ts
   * const cct = SolanaTokenManager.fromChain(chain)
   * await cct.setPool({
   *   tokenAddress: mint,
   *   address: router,
   *   poolLookupTableAddress: lookupTable,
   *   wallet,
   * })
   * ```
   */
  setPool(opts: ExecuteSetPoolParams): Promise<ExecuteSetPoolResult> {
    return this.#setPool.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned Solana instruction that transfers a token administrator role.
   *
   * @remarks
   * This transfers an already accepted administrator role; it does not register a token. The
   * proposed administrator must call {@link generateUnsignedAcceptAdmin} before becoming the
   * current administrator.
   *
   * @see {@link generateUnsignedAcceptAdmin}
   *
   * @throws {@link CCTParamsInvalidError} If an address is invalid or the authority is not the
   * current token administrator.
   * @throws {@link CCIPContractNotRouterError} If `address` does not resolve to a Router.
   * @throws {@link CCIPTokenNotConfiguredError} If the token is not registered.
   *
   * @example
   * ```ts
   * const cct = SolanaTokenManager.fromChain(chain)
   * const unsigned = await cct.generateUnsignedTransferAdmin({
   *   tokenAddress: mint,
   *   address: router,
   *   newAdmin,
   *   payer: currentAdmin,
   * })
   * ```
   */
  generateUnsignedTransferAdmin(
    opts: GenerateTransferAdminParams,
  ): Promise<GenerateTransferAdminResult> {
    return this.#transferAdmin.generate(this.chain, opts)
  }

  /**
   * Transfers a token administrator role using the executing wallet as the current administrator.
   *
   * @remarks
   * This transfers an already accepted administrator role; it does not register a token. The
   * proposed administrator must call {@link acceptAdmin} before becoming the current administrator.
   *
   * @see {@link acceptAdmin}
   *
   * @throws {@link CCIPWalletInvalidError} If `wallet` cannot sign Solana transactions.
   * @throws {@link CCTParamsInvalidError} If an address is invalid or `authority` does not match
   * the executing wallet/current token administrator.
   * @throws {@link CCIPContractNotRouterError} If `address` does not resolve to a Router.
   * @throws {@link CCIPTokenNotConfiguredError} If the token is not registered.
   * @throws {@link CCTTxFailedError} If simulation or the Router rejects the transaction.
   *
   * @example
   * ```ts
   * const cct = SolanaTokenManager.fromChain(chain)
   * await cct.transferAdmin({
   *   tokenAddress: mint,
   *   address: router,
   *   newAdmin,
   *   wallet: currentAdminWallet,
   * })
   * ```
   */
  transferAdmin(opts: ExecuteTransferAdminParams): Promise<ExecuteTransferAdminResult> {
    return this.#transferAdmin.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned instruction that records in a token's CCIP 2.0 TokenAdminRegistry which
   * pool interface its pool implements, and how the Router resolves the pool's accounts.
   * `authority` defaults to `payer`.
   *
   * @remarks On-chain execution requires `authority` to be the token administrator, and the
   * registry to be at the Router's latest layout; migrate an older one with
   * `generateUnsignedUpgradeTokenAdminRegistry`. The Router accepts one account resolution per
   * interface version, which `accountResolution` defaults to: `NoResolution` for 1,
   * `WithoutExtendedLookupTable` for 2.
   *
   * @see {@link setPoolInterfaceImplementation}
   * @see {@link generateUnsignedUpgradeTokenAdminRegistry}
   *
   * @throws {@link CCTParamsInvalidError} If a public key, the interface version, or the account
   * resolution is invalid.
   *
   * @example
   * ```ts
   * const cct = SolanaTokenManager.fromChain(chain)
   * const unsigned = await cct.generateUnsignedSetPoolInterfaceImplementation({
   *   tokenAddress: mint,
   *   address: router,
   *   interfaceVersion: 2,
   *   accountResolution: 'WithoutExtendedLookupTable',
   *   payer,
   *   authority,
   * })
   * ```
   */
  generateUnsignedSetPoolInterfaceImplementation(
    opts: GenerateSetPoolInterfaceImplementationParams,
  ): Promise<GenerateSetPoolInterfaceImplementationResult> {
    return this.#setPoolInterfaceImplementation.generate(this.chain, opts)
  }

  /**
   * Records in a token's CCIP 2.0 TokenAdminRegistry which pool interface its pool implements,
   * and how the Router resolves the pool's accounts, with the token administrator wallet.
   *
   * @remarks The registry must be at the Router's latest layout; migrate an older one with
   * {@link upgradeTokenAdminRegistry}.
   *
   * @see {@link generateUnsignedSetPoolInterfaceImplementation}
   *
   * @throws {@link CCIPWalletInvalidError} If `wallet` cannot sign Solana transactions.
   * @throws {@link CCTParamsInvalidError} If a parameter is invalid or the authority differs from
   * the executing wallet.
   * @throws {@link CCTTxFailedError} If the wallet is not the token administrator, the registry is
   * not at the latest layout, or simulation/submission fails.
   *
   * @example
   * ```ts
   * const cct = SolanaTokenManager.fromChain(chain)
   * await cct.setPoolInterfaceImplementation({
   *   tokenAddress: mint,
   *   address: router,
   *   interfaceVersion: 2,
   *   accountResolution: 'WithoutExtendedLookupTable',
   *   wallet,
   * })
   * ```
   */
  setPoolInterfaceImplementation(
    opts: ExecuteSetPoolInterfaceImplementationParams,
  ): Promise<ExecuteSetPoolInterfaceImplementationResult> {
    return this.#setPoolInterfaceImplementation.execute(this.chain, opts)
  }

  /**
   * Builds an unsigned instruction that migrates a token's TokenAdminRegistry from an older
   * layout to the CCIP 2.0 Router's latest, keeping its administrator, pool, and account
   * resolution. `authority` defaults to `payer`.
   *
   * @remarks Permissionless: `authority` only pays for the account's growth. The Router rejects a
   * registry already at the latest layout.
   *
   * @see {@link upgradeTokenAdminRegistry}
   * @see {@link generateUnsignedSetPoolInterfaceImplementation}
   *
   * @throws {@link CCTParamsInvalidError} If a public key is invalid.
   *
   * @example
   * ```ts
   * const cct = SolanaTokenManager.fromChain(chain)
   * const unsigned = await cct.generateUnsignedUpgradeTokenAdminRegistry({
   *   tokenAddress: mint,
   *   address: router,
   *   payer,
   * })
   * ```
   */
  generateUnsignedUpgradeTokenAdminRegistry(
    opts: GenerateUpgradeTokenAdminRegistryParams,
  ): Promise<GenerateUpgradeTokenAdminRegistryResult> {
    return this.#upgradeTokenAdminRegistry.generate(this.chain, opts)
  }

  /**
   * Migrates a token's TokenAdminRegistry to the CCIP 2.0 Router's latest layout, paid by the
   * wallet.
   *
   * @see {@link generateUnsignedUpgradeTokenAdminRegistry}
   *
   * @throws {@link CCIPWalletInvalidError} If `wallet` cannot sign Solana transactions.
   * @throws {@link CCTParamsInvalidError} If a public key is invalid or the authority differs
   * from the executing wallet.
   * @throws {@link CCTTxFailedError} If the registry is already at the latest layout, or
   * simulation/submission fails.
   *
   * @example
   * ```ts
   * const cct = SolanaTokenManager.fromChain(chain)
   * await cct.upgradeTokenAdminRegistry({ tokenAddress: mint, address: router, wallet })
   * ```
   */
  upgradeTokenAdminRegistry(
    opts: ExecuteUpgradeTokenAdminRegistryParams,
  ): Promise<ExecuteUpgradeTokenAdminRegistryResult> {
    return this.#upgradeTokenAdminRegistry.execute(this.chain, opts)
  }

  /**
   * Plans the CCIP 2.0 onboarding steps a token still needs, from on-chain state, without building
   * any transaction. See {@link onboardToken} for the steps.
   *
   * @remarks Before the pool is deployed, the plan reads the token's registry under the Router
   * the pool program assigns new pools.
   *
   * @see {@link generateUnsignedOnboardToken}
   *
   * @throws {@link CCTParamsInvalidError} If a parameter is invalid, or `authority` is not the mint
   * authority, pool owner, token administrator, or (for a pool program without self-served pools)
   * the program's upgrade authority where a remaining step needs it.
   * @throws {@link CCTOperationUnsupportedError} If the pool program predates CCIP 2.0.
   *
   * @example
   * ```ts
   * const cct = SolanaTokenManager.fromChain(chain)
   * const { steps } = await cct.getTokenOnboardingPlan({ ...onboarding, payer: vault })
   * console.log(steps.map(({ name }) => name)) // e.g. ['applyChainUpdates', 'initChainConfigV2', …]
   * ```
   */
  getTokenOnboardingPlan(opts: GenerateOnboardTokenParams): Promise<TokenOnboardingPlan> {
    return this.#onboardToken.plan(this.chain, opts)
  }

  /**
   * Builds the unsigned transactions of the next CCIP 2.0 onboarding step, for an external signer
   * such as a Squads vault. Land every returned transaction in order, then call again with the same
   * params, until `step` is `undefined`. See {@link onboardToken} for the steps.
   *
   * @remarks Each call plans from on-chain state, so it returns the step after the last one that
   * landed; one step at a time, since each operation validates the state the previous ones leave.
   * `authority` (defaulting to `payer`) must be the token's mint authority: it deploys and
   * registers the pool and becomes its owner and token administrator. A lookup table is created
   * from a recent slot that Solana accepts for about 3 minutes, so for a vault awaiting approvals,
   * pass a hot wallet as `lookupTablePayer`: it creates the table in a `createLookupTable` step it
   * signs alone (the result's `payer`), and the vault fills and sets it in `setPool`. Whenever a
   * result has a `lookupTableAddress`, pass it as `poolLookupTableAddress` from then on.
   *
   * @see {@link onboardToken}
   * @see {@link getTokenOnboardingPlan}
   *
   * @throws {@link CCTParamsInvalidError} If a parameter is invalid, a precondition fails, or the
   * next step's operation rejects the current state.
   * @throws {@link CCTOperationUnsupportedError} If the pool program predates CCIP 2.0.
   *
   * @example
   * ```ts
   * const cct = SolanaTokenManager.fromChain(chain)
   * const onboarding: GenerateOnboardTokenParams = {
   *   tokenAddress: mint,
   *   poolType: 'burn-mint',
   *   remoteChains: [{
   *     remoteChainSelector: 16015286601757825753n,
   *     remoteTokenAddress: '0x1234567890abcdef1234567890abcdef12345678',
   *     remotePoolAddresses: ['0x1234567890abcdef1234567890abcdef12345678'],
   *     remoteTokenDecimals: 18,
   *     inboundRateLimiterConfig: { enabled: false },
   *     outboundRateLimiterConfig: { enabled: false },
   *     ccvConfig: { outboundCCVs: [committeeVerifier], inboundCCVs: [committeeVerifier] },
   *   }],
   *   payer: vault, // the Squads vault: mint authority, payer, and future pool owner
   *   lookupTablePayer: hotWallet, // creates the pool lookup table, without the vault's delay
   * }
   * for (;;) {
   *   const { step, transactions, payer, lookupTableAddress } =
   *     await cct.generateUnsignedOnboardToken(onboarding)
   *   if (!step) break
   *   for (const tx of transactions) {
   *     const serialized = await cct.serializeUnsignedTx(tx, payer)
   *     // createLookupTable: sign with the hot wallet and send it now;
   *     // otherwise: propose `serialized` to Squads and wait until it executes
   *   }
   *   if (lookupTableAddress) onboarding.poolLookupTableAddress = lookupTableAddress
   * }
   * ```
   */
  generateUnsignedOnboardToken(
    opts: GenerateOnboardTokenParams,
  ): Promise<GenerateOnboardTokenResult> {
    return this.#onboardToken.generate(this.chain, opts)
  }

  /**
   * Onboards a token on CCIP 2.0 with its mint authority's wallet, running every remaining step:
   * 1. `deployTokenPool`, with the pool signer's token account (and `allowlist`, if any)
   * 2. `registerAdmin` and `acceptAdmin`, making the wallet the token administrator, with
   *    `upgradeTokenAdminRegistry` first for a registry an older Router created
   * 3. `setPool`, after creating the pool's lookup table; it also replaces another pool the
   *    registry points at
   * 4. `applyChainUpdates`, connecting each remote chain with its pools and rate limits
   * 5. `initChainConfigV2` per remote chain: allowed finality, fees and CCVs
   * 6. `initFastFinalityRateLimit` per remote chain with `fastFinalityRateLimits`
   * 7. `setPoolInterfaceImplementation` to the 2.0 interface, with `WithoutExtendedLookupTable`
   * 8. `createTokenMultisig` and `setTokenAuthority` (burn-mint only), making the mint authority a
   *    1-of-2 SPL multisig of the pool signer, which mints through it alone, and the wallet, which
   *    keeps its own path to mint or move the mint authority
   *
   * @remarks Plans from on-chain state before every step, so a re-run after a failure resumes where
   * it stopped. Steps already done are skipped; remote chains the pool already has are left as they
   * are. The wallet must be the token's mint authority, and stays the pool owner and token
   * administrator.
   *
   * @see {@link generateUnsignedOnboardToken}
   *
   * @throws {@link CCIPWalletInvalidError} If `wallet` cannot sign Solana transactions.
   * @throws {@link CCTParamsInvalidError} If a parameter is invalid or a precondition fails.
   * @throws {@link CCTOperationUnsupportedError} If the pool program predates CCIP 2.0.
   * @throws {@link CCTTxFailedError} If a step fails. Once the steps start, every error carries
   * the steps that landed before it in `context.executedSteps`, and a failed `setPool` the lookup
   * table it created in `context.lookupTableAddress`: pass it as `poolLookupTableAddress` to
   * resume with it.
   *
   * @example
   * ```ts
   * const cct = SolanaTokenManager.fromChain(chain)
   * const { steps, poolAddress } = await cct.onboardToken({
   *   tokenAddress: mint,
   *   poolType: 'lock-release',
   *   remoteChains: [{
   *     remoteChainSelector: 16015286601757825753n,
   *     remoteTokenAddress: '0x1234567890abcdef1234567890abcdef12345678',
   *     remotePoolAddresses: ['0x1234567890abcdef1234567890abcdef12345678'],
   *     remoteTokenDecimals: 18,
   *     inboundRateLimiterConfig: { enabled: true, capacity: 1_000_000n, rate: 1_000n },
   *     outboundRateLimiterConfig: { enabled: true, capacity: 1_000_000n, rate: 1_000n },
   *   }],
   *   wallet,
   * })
   * ```
   */
  onboardToken(opts: ExecuteOnboardTokenParams): Promise<ExecuteOnboardTokenResult> {
    return this.#onboardToken.execute(this.chain, opts)
  }

  /**
   * Reads an SPL token mint's metadata, program, supply, initialization state, and mint/freeze
   * authorities.
   *
   * @remarks Metadata comes from {@link SolanaChain.getTokenInfo}; mint state comes directly from
   * the SPL Token or Token-2022 mint account. Supply is in base units. Solana-only; no EVM CCT
   * equivalent exists.
   *
   * @see {@link setTokenAuthority} Sets the mint or freeze authorities returned here.
   * @see {@link updateMetadataAuthority} Updates the Metaplex metadata associated with this mint.
   * @see {@link getTokenPoolState} Reads pool configuration rather than mint state.
   * @see {@link SolanaChain.getTokenInfo} Reads the underlying token metadata.
   *
   * @throws {@link CCTParamsInvalidError} If `tokenAddress` is not a valid Solana public key.
   * @throws {@link CCIPSplTokenInvalidError} If the token metadata is not a valid SPL token.
   * @throws {@link CCIPTokenMintNotFoundError} If the mint account does not exist.
   * @throws {@link CCIPTokenMintInvalidError} If the mint is not owned by an SPL Token program.
   * @throws {@link CCIPTokenDataParseError} If the mint data cannot be parsed.
   *
   * @example
   * ```ts
   * const cct = SolanaTokenManager.fromChain(chain)
   * const info = await cct.getTokenInfo({ tokenAddress: mint })
   * console.log(`${info.symbol}: ${info.decimals} decimals`)
   * ```
   */
  getTokenInfo(opts: GetTokenInfoParams): Promise<GetTokenInfoResult> {
    return this.#getTokenInfo.query(this.chain, opts)
  }

  /**
   * Reads all, or one selected, Solana token pool remote-chain configurations.
   *
   * @remarks Results are keyed by remote network name. Omit `remoteChainSelector` to scan all
   * configured remotes; provide it to query one. Rate-limit amounts use the local mint's smallest
   * unit. On a pool-groups program, a lane whose `ChainConfig` carries a marker also returns
   * `poolGroup` (`'linked'` or `'driven'`, and the group its tail names), from the accounts the read
   * already fetched.
   *
   * @throws {@link CCTParamsInvalidError} If the token or pool program address or remote selector is invalid.
   * @throws {@link CCIPTokenPoolStateNotFoundError} If the pool state account does not exist.
   * @throws {@link CCIPTokenPoolChainConfigNotFoundError} If the selected remote-chain config does not exist.
   * @throws {@link CCTDataDecodeError} If a lane's marker and its `ChainConfigV2` tail disagree, or the
   *   tail does not decode.
   *
   * @example
   * ```ts
   * const cct = SolanaTokenManager.fromChain(chain)
   * const remotes = await cct.getTokenPoolRemotes({
   *   tokenAddress: mint,
   *   remoteChainSelector: 5009297550715157269n,
   * })
   * console.log(remotes)
   * ```
   */
  getTokenPoolRemotes(opts: GetTokenPoolRemotesParams): Promise<GetTokenPoolRemotesResult> {
    return this.#getTokenPoolRemotes.query(this.chain, opts)
  }

  /**
   * Reads a token pool's state account. A lock-release pool's config also reports its liquidity
   * fields (`rebalancer`, `canAcceptLiquidity`); narrow on their presence.
   *
   * @remarks The EVM counterpart, `EVMTokenManager.getTokenPoolState`, returns a different shape:
   * its fields are flat where these nest under `state.config`, it spells `config.mint` /
   * `config.decimals` / `config.rmnRemote` as `token` / `tokenDecimals` / `rmnProxy`, and its
   * `version` is the pool's protocol semver (`'2.0.0'`), not the account-layout number returned
   * here. `owner`, `rateLimitAdmin` and `router` are named alike on both.
   *
   * @throws {@link CCTParamsInvalidError} If the token or pool program address is invalid.
   * @throws {@link CCIPTokenPoolStateNotFoundError} If the pool state account does not exist.
   * @throws {@link CCTDataDecodeError} If the pool state account cannot be decoded.
   *
   * @example
   * ```ts
   * const cct = SolanaTokenManager.fromChain(chain)
   * const state = await cct.getTokenPoolState({
   *   tokenAddress: mint,
   * })
   * // config.owner must sign pool writes; config.rateLimitAdmin may set rate limits
   * console.log(state.config.owner, state.config.mint, state.config.decimals)
   * // lock-release only: who rebalances the pool, and whether it accepts liquidity
   * if ('rebalancer' in state.config) {
   *   console.log(state.config.rebalancer, state.config.canAcceptLiquidity)
   * }
   * ```
   */
  getTokenPoolState(opts: GetTokenPoolStateParams): Promise<GetTokenPoolStateResult> {
    return this.#getTokenPoolState.query(this.chain, opts)
  }

  /**
   * Reads a token's TokenAdminRegistry administrator, pending administrator, and pool lookup table.
   *
   * @throws {@link CCTParamsInvalidError} If `address` or `tokenAddress` is not a valid Solana public key.
   * @throws {@link CCIPContractNotRouterError} If `address` does not resolve to a Router.
   * @throws {@link CCIPTokenNotConfiguredError} If the token is not registered.
   *
   * @example
   * ```ts
   * const cct = SolanaTokenManager.fromChain(chain)
   * const config = await cct.getTokenAdminRegistry({
   *   address: router,
   *   tokenAddress: mint,
   * })
   * ```
   */
  getTokenAdminRegistry(opts: GetTokenAdminRegistryParams): Promise<GetTokenAdminRegistryResult> {
    return this.#getTokenAdminRegistry.query(this.chain, opts)
  }

  /**
   * Lists all SPL token mints configured in a Router's TokenAdminRegistry in a single scan;
   * pagination is not supported.
   *
   * @throws {@link CCTParamsInvalidError} If `address` is not a valid Solana public key.
   * @throws {@link CCIPContractNotRouterError} If `address` does not resolve to a Router.
   *
   * @example
   * ```ts
   * const cct = SolanaTokenManager.fromChain(chain)
   * const tokens = await cct.getSupportedTokens({ address: router })
   * ```
   */
  getSupportedTokens(opts: GetSupportedTokensParams): Promise<string[]> {
    return this.#getSupportedTokens.query(this.chain, opts)
  }

  /**
   * Serializes an unsigned Solana CCT tx for external signing (e.g. a Squads proposal or a
   * hardware wallet).
   *
   * @remarks The message is legacy, or v0 when the transaction carries `lookupTables`; tell them
   * apart by the first byte, whose high bit (`0x80`) is set only on a v0 message. A transaction
   * built on a durable nonce carries `durableNonce` (set by the CCT builders that take nonces) and
   * needs the nonce's current value as `nonce`, which becomes the message's blockhash; the
   * `AdvanceNonceAccount` instruction is the builder's, and is never added here. Every
   * positional-encoding call keeps working.
   *
   * @param unsigned - The unsigned transaction, as a `generateUnsigned*` builder returned it.
   * @param payer - The fee payer (e.g. the Squads vault).
   * @param encodingOrOpts - An encoding (`'base58'` by default), or {@link SerializeUnsignedTxOptions}.
   * @returns The encoded legacy or v0 message.
   * @throws {@link CCTParamsInvalidError} If the encoding is unsupported; the transaction has a
   * durable nonce and no valid `nonce` value, or does not start by advancing that nonce; it starts
   * with `AdvanceNonceAccount` but carries no `durableNonce`; or a `nonce` is given for a
   * transaction without one.
   *
   * @example
   * ```ts
   * const cct = SolanaTokenManager.fromChain(chain)
   * const unsigned = await cct.generateUnsignedSetPool({ ...params, payer })
   * const base58 = await cct.serializeUnsignedTx(unsigned, payer)
   * const base64 = await cct.serializeUnsignedTx(unsigned, payer, 'base64')
   * // a transaction built on a durable nonce: pass the nonce's current value
   * const { nonce } = (await connection.getNonce(new PublicKey(tx.durableNonce.nonceAccount)))!
   * const onNonce = await cct.serializeUnsignedTx(tx, payer, { encoding: 'base64', nonce })
   * ```
   */
  serializeUnsignedTx(
    unsigned: Pick<UnsignedSolanaTx, 'instructions' | 'lookupTables'> & {
      durableNonce?: SolanaDurableNonce
    },
    payer: string,
    encodingOrOpts?: SerializedSolanaTxEncoding | SerializeUnsignedTxOptions,
  ): Promise<string> {
    return serializeUnsignedSolanaTx(this.provider, unsigned, payer, encodingOrOpts)
  }

  // ── Pool groups: reads ──

  /**
   * Probes which pool-group features the pool program has.
   * @remarks Unknown (an RPC failure, a missing simulation payer) is an error, never "absent".
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @throws {@link CCTOperationUnsupportedError} if a probe answers neither present nor absent, or the program has
   *   no upgradeable program data
   * @example
   * ```ts
   * const result = await cct.getPoolGroupFeatures({})
   * ```
   * @see {@link EVMTokenManager.isMultiTokenPool} (EVM)
   */
  getPoolGroupFeatures(opts: GetPoolGroupFeaturesParams): Promise<PoolGroupFeature[]> {
    return this.#getPoolGroupFeatures.query(this.chain, opts)
  }

  /**
   * Reads where a pool group and its lanes stand between 2h and 2i (the program stage, the group's shape, the records, each lane's revision and stamp) and the runbook steps left, in order.
   * @remarks Read-only. `rollbackWindow` is `'closed'` once any 2i write shows in what was read (the group's 2i fields, a record's remote pool entries, WIDE mode or UID generation, a stamped or revision-2 lane), `'unknown'` when nothing shows and no lane was read; exit notices, governed FTF overrides and left slots are not read. `steps` are follow-ups by full op name, in order.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @throws {@link CCTOperationUnsupportedError} if the pool program refuses a probe or view
   * @example
   * ```ts
   * const result = await cct.getPoolGroup2iState({ poolGroupId, lanes: [{ tokenAddress, remoteChainSelector }] })
   * ```
   */
  getPoolGroup2iState(opts: GetPoolGroup2iStateParams): Promise<GetPoolGroup2iStateResult> {
    return this.#getPoolGroup2iState.query(this.chain, opts)
  }

  /**
   * Reads the exit and release delays the deployed pool program enforces (2i P-G `get_governance_delays`).
   * @remarks A release build answers 604,800 s three times with `testBuild: false`; refuse anything else before relying on a window.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @throws {@link CCTOperationUnsupportedError} if the pool program refuses a probe or view
   * @example
   * ```ts
   * const result = await cct.getPoolGroupGovernanceDelays({})
   * ```
   */
  getPoolGroupGovernanceDelays(
    opts: GetPoolGroupGovernanceDelaysParams,
  ): Promise<GetPoolGroupGovernanceDelaysResult> {
    return this.#getPoolGroupGovernanceDelays.query(this.chain, opts)
  }

  /**
   * Reads the fee claim a former pool group holds on a token's fee vault (2i-g): the owed entries, each one's vault balance, held and free part, and the claim group's fee escrow balances.
   * @remarks Read-only. `claim` is `null` when nothing is owed to a former group (every pool before 2i-g). The owner withdraws only `free`; the held part goes to the group by `sweepPoolGroupFeeClaim` (anyone) or becomes the owner's when the group's FEE_COLLECTOR runs `releasePoolGroupFeeClaim`.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), or the PDA holds data that is not the token's claim
   * @example
   * ```ts
   * const { claim, balances } = await cct.getPoolGroupFeeClaim({ poolProgramAddress, tokenAddress: mint })
   * ```
   */
  getPoolGroupFeeClaim(opts: GetPoolGroupFeeClaimParams): Promise<GetPoolGroupFeeClaimResult> {
    return this.#getPoolGroupFeeClaim.query(this.chain, opts)
  }

  /**
   * Reads a pool group's `GroupSync` and its open paged sessions (2i b2 fenced groups).
   * @remarks Read-only. `groupSync` is `null` before `setPoolGroupFence` `createSync`. Per open session: the records not stamped yet and whether lanes reading them fail closed now (`closingNow`: past its effective time); page them with `syncPoolGroupRecords` (permissionless).
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @example
   * ```ts
   * const { fenced, sessions } = await cct.getPoolGroupSync({ poolGroupId })
   * ```
   */
  getPoolGroupSync(opts: GetPoolGroupSyncParams): Promise<GetPoolGroupSyncResult> {
    return this.#getPoolGroupSync.query(this.chain, opts)
  }

  /**
   * Lists every chain of a pool group through `observe_group_chains` (2i b2: `observe_group` lists at most 64).
   * @remarks Read-only: one view simulation per 120 chains.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC)
   * @throws {@link CCTOperationUnsupportedError} if the pool program refuses the view (before b2)
   * @example
   * ```ts
   * const { chains } = await cct.getPoolGroupChains({ poolGroupId })
   * ```
   */
  getPoolGroupChains(opts: GetPoolGroupChainsParams): Promise<GetPoolGroupChainsResult> {
    return this.#getPoolGroupChains.query(this.chain, opts)
  }

  /**
   * Where each record type of each lane resolves from, before the lane opens or after (2i-c G14):
   * the group's chain record, a named policy's record (following its default or not), the lane's
   * own value, or none. A lane not linked yet resolves through its member's assignment, as
   * `link_lanes` and `materialize` will give it; `observe_lane_group` answers only for an existing
   * lane. `unusable` lists the types whose record holds a value a transfer refuses (fee disabled,
   * no destination gas, no remote pools), and, with no group chain record for the chain, every type
   * a named record or the lane would serve (`GroupChainPolicyMissing`: such a lane cannot be linked
   * and no transfer of it lands).
   * @remarks Read-only: account reads, no simulation. Two differences from EVM: the prediction for a
   * lane not yet linked is the member-following link, but `link_lanes` may choose inline sources per
   * type (`LinkLanesParams.type_source`), and the lane then reads `inline`; and the CONNECTION level
   * does not fold in the chain record's admission (its lane mode or subset), which EVM's
   * `_hasPolicyLane` does: check admission with `getPoolGroupChain` (a lane not admitted fails
   * `SubsetTokenNotFound` or stays closed).
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC)
   * @example
   * ```ts
   * const [lane] = await cct.getPoolGroupLaneRecordLevels({ poolGroupId, lanes: [{ tokenAddress: mint, remoteChainSelector }] })
   * ```
   * @see {@link EVMTokenManager.getMultiTokenPoolLaneRecordLevels} (EVM)
   */
  getPoolGroupLaneRecordLevels(
    opts: GetPoolGroupLaneRecordLevelsParams,
  ): Promise<GetPoolGroupLaneRecordLevelsResult> {
    return this.#getPoolGroupLaneRecordLevels.query(this.chain, opts)
  }

  /**
   * Reads a pool group role's holders: the inline ones, then those holding it through a 2i grant.
   * @remarks On a group with grants the grants are listed with `getProgramAccounts`.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @throws {@link CCTOperationUnsupportedError} if the pool program refuses a probe or view
   * @example
   * ```ts
   * const result = await cct.getPoolGroupRoleHolders({ poolGroupId, role: 'PAUSER_ROLE' })
   * ```
   * @see {@link EVMTokenManager.getMultiTokenPoolRoleHolders} (EVM; every role at once)
   */
  getPoolGroupRoleHolders(
    opts: GetPoolGroupRoleHoldersParams,
  ): Promise<GetPoolGroupRoleHoldersResult> {
    return this.#getPoolGroupRoleHolders.query(this.chain, opts)
  }

  /**
   * Plans a token pause for the pool group over the token's one pause slot (2i P-G a3, a5): free, held by this group, or contested, with the ways forward (the token owner's co-signature, a join or bind, lane pauses, a left-slot release).
   * @remarks Read-only; writes nothing.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @throws {@link CCTOperationUnsupportedError} if the pool program refuses a probe or view
   * @example
   * ```ts
   * const result = await cct.getPoolGroupTokenPausePlan({ poolGroupId, tokenAddress })
   * ```
   */
  getPoolGroupTokenPausePlan(
    opts: GetPoolGroupTokenPausePlanParams,
  ): Promise<GetPoolGroupTokenPausePlanResult> {
    return this.#getPoolGroupTokenPausePlan.query(this.chain, opts)
  }

  /**
   * Plans the exit of a member whose lanes no resync can make current (2i b1: a record a following type would read is missing): the token owner drops those chains and closes their lanes in one signed write, then, with `leave`, leaves (the leave passes every assigned `Policy`).
   * @remarks Read-only; needs a 2i pool program with b1. The steps are follow-ups by op name with their inputs; `removeMultiTokenPoolToken` orders the whole removal (pauses, drains, closes, the leave).
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), or the token is not a member
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @throws {@link CCTOperationUnsupportedError} if the pool program is before b1
   * @example
   * ```ts
   * const { unresyncable, steps } = await cct.getPoolGroupUnresyncableExitPlan({ poolGroupId, tokenAddress, leave: true })
   * ```
   */
  getPoolGroupUnresyncableExitPlan(
    opts: GetPoolGroupUnresyncableExitPlanParams,
  ): Promise<GetPoolGroupUnresyncableExitPlanResult> {
    return this.#getPoolGroupUnresyncableExitPlan.query(this.chain, opts)
  }

  /**
   * Decodes a pool group, including the default policy, CCV epoch counter and pending notice that
   * `observe_group` omits.
   * @remarks Read-only: needs no wallet and builds no transaction. Values are those in force at the
   * cluster clock, as `observe_group` reports them: a lowered CCV notice whose time has come is
   * `minCCVActivationDelay`, and the default SECURITY's activated pending set is its `current`.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @throws {@link CCTOperationUnsupportedError} if a feature probe answers neither present nor absent
   * @example
   * ```ts
   * const result = await cct.getPoolGroup({ poolGroupId })
   * ```
   * @see {@link EVMTokenManager.getMultiTokenPoolState} (EVM)
   * @see {@link EVMTokenManager.getMultiTokenPoolRoles} (EVM)
   */
  getPoolGroup(opts: GetPoolGroupParams): Promise<GetPoolGroupResult> {
    return this.#getPoolGroup.query(this.chain, opts)
  }

  /**
   * Decodes a pool group chain record with lane mode, `drivenLanesPaused`, and the subset as live
   * mints plus raw and stale indices.
   * @remarks Read-only: needs no wallet and builds no transaction. With any subset bit set and no
   * `tokenAddresses`, the subset is joined with every member through `getProgramAccounts`; pass
   * `tokenAddresses` on an RPC that refuses it. SECURITY is reported as in force at the cluster
   * clock.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), or the RPC refuses
   *   `getProgramAccounts` (pass `tokenAddresses`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @example
   * ```ts
   * const result = await cct.getPoolGroupChain({ poolGroupId, remoteChainSelector })
   * ```
   * @see {@link EVMTokenManager.getMultiTokenPoolChainPauses} (EVM)
   */
  getPoolGroupChain(opts: GetPoolGroupChainParams): Promise<GetPoolGroupChainResult> {
    return this.#getPoolGroupChain.query(this.chain, opts)
  }

  /**
   * Decodes a named policy, optionally with its chain records.
   * @remarks Enumerate policies over `0..nextPolicyId`; closed ids are skipped.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @example
   * ```ts
   * const result = await cct.getPoolGroupPolicy({ poolGroupId, policyId: 0, withChainRecords: true })
   * ```
   * @see {@link EVMTokenManager.getMultiTokenPoolConnectionPolicy} (EVM)
   * @see {@link EVMTokenManager.getMultiTokenPoolRemotePoolPolicy} (EVM)
   * @see {@link EVMTokenManager.getMultiTokenPoolRateLimitPolicy} (EVM)
   * @see {@link EVMTokenManager.getMultiTokenPoolFeePolicy} (EVM)
   * @see {@link EVMTokenManager.getMultiTokenPoolDestOverheadPolicy} (EVM)
   * @see {@link EVMTokenManager.getMultiTokenPoolSecurityPolicy} (EVM)
   */
  getPoolGroupPolicy(opts: GetPoolGroupPolicyParams): Promise<GetPoolGroupPolicyResult> {
    return this.#getPoolGroupPolicy.query(this.chain, opts)
  }

  /**
   * Decodes one policy chain record.
   * @remarks Read-only: needs no wallet and builds no transaction.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @example
   * ```ts
   * const result = await cct.getPoolGroupPolicyChainRecord({ poolGroupId, policyId: 0, remoteChainSelector })
   * ```
   * @see {@link EVMTokenManager.getMultiTokenPoolConnectionPolicy} (EVM)
   * @see {@link EVMTokenManager.getMultiTokenPoolRemotePoolPolicy} (EVM)
   * @see {@link EVMTokenManager.getMultiTokenPoolRateLimitPolicy} (EVM)
   * @see {@link EVMTokenManager.getMultiTokenPoolFeePolicy} (EVM)
   * @see {@link EVMTokenManager.getMultiTokenPoolDestOverheadPolicy} (EVM)
   * @see {@link EVMTokenManager.getMultiTokenPoolSecurityPolicy} (EVM)
   */
  getPoolGroupPolicyChainRecord(
    opts: GetPoolGroupPolicyChainRecordParams,
  ): Promise<GetPoolGroupPolicyChainRecordResult> {
    return this.#getPoolGroupPolicyChainRecord.query(this.chain, opts)
  }

  /**
   * Lists the pool group members and registry (`getProgramAccounts`, memcmp on the pool group at
   * offset 10), or the given `tokenAddresses` by their member PDAs.
   * @remarks Read-only: needs no wallet and builds no transaction.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @example
   * ```ts
   * const result = await cct.getPoolGroupMembers({ poolGroupId })
   * ```
   * @see {@link EVMTokenManager.getMultiTokenPoolTokenConfigs} (EVM)
   * @see {@link EVMTokenManager.getMultiTokenPoolConfiguredTokens} (EVM)
   */
  getPoolGroupMembers(opts: GetPoolGroupMembersParams): Promise<GetPoolGroupMembersResult> {
    return this.#getPoolGroupMembers.query(this.chain, opts)
  }

  /**
   * Reads a mint's group slot, program-wide (2h group 3): the group that holds it, whether the mint
   * is a bound member or left that group, its token pause there, and the group whose parity cutover
   * releases a left slot. Answers "which group can this mint use?": a mint is a bound member of at
   * most one group per pool program.
   * @remarks Read-only: one account (the mint's pool `State`), plus the left group's `Group` when
   *   the slot names a group the mint left.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), or the mint has no
   *   readable pool `State` under the program
   * @example
   * ```ts
   * const { membership, heldUntilCutoverOf } = await cct.getPoolGroupTokenMembership({
   *   tokenAddress: mint,
   *   poolProgramAddress,
   * })
   * ```
   * @see {@link EVMTokenManager.getMultiTokenPoolTokenProfiles} (EVM)
   */
  getPoolGroupTokenMembership(
    opts: GetPoolGroupTokenMembershipParams,
  ): Promise<GetPoolGroupTokenMembershipResult> {
    return this.#getPoolGroupTokenMembership.query(this.chain, opts)
  }

  /**
   * Reads the pool-group events a landed transaction emitted, decoded with the vendored IDL (S9
   * §2.11): the self-CPI events and the log events (`LaneReleaseSaturated`,
   * `MemberLaneCountSaturated`), in log order. Signed ops return their events in `events`; use this
   * after executing a transaction built unsigned, e.g. a Squads vault execution, to compare with the
   * build's `expectedEvents` and to read the outcome (a bind's counts, a leave's sweeps).
   * @remarks Read-only: one `getTransaction`, retried briefly while the RPC does not serve it yet. A
   *   transaction that still cannot be read gives a warning finding (`EVENTS_UNREAD`), not an error.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC)
   * @example
   * ```ts
   * const { events, findings } = await cct.getPoolGroupTransactionEvents({
   *   signature,
   *   poolProgramAddress,
   * })
   * ```
   */
  getPoolGroupTransactionEvents(
    opts: GetPoolGroupTransactionEventsParams,
  ): Promise<GetPoolGroupTransactionEventsResult> {
    return this.#getPoolGroupTransactionEvents.query(this.chain, opts)
  }

  /**
   * Decodes one lane: marker, tail, admission, CCV sync state and current buckets.
   * @remarks Naive IDL decoders see a linked lane as standard.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @throws {@link CCTOperationUnsupportedError} if the program refuses the `observe_lane_group` simulation of a
   *   linked or driven lane
   * @example
   * ```ts
   * const result = await cct.getPoolGroupLane({ tokenAddress: mint, remoteChainSelector })
   * ```
   * @see {@link EVMTokenManager.getMultiTokenPoolLaneFees} (EVM)
   * @see {@link EVMTokenManager.getMultiTokenPoolInlineConfigs} (EVM)
   */
  getPoolGroupLane(opts: GetPoolGroupLaneParams): Promise<GetPoolGroupLaneResult> {
    return this.#getPoolGroupLane.query(this.chain, opts)
  }

  /**
   * Lists every linked and driven lane of a pool group, optionally for one chain.
   * @remarks Used by the sync and cleanup ops when no mints are given. One `getProgramAccounts` over
   * every version-2 `ChainConfigV2` of the program, then the lanes' accounts and their group records
   * in a few paged reads, and one bucket simulation per lane (four at a time). A tail whose
   * `ChainConfig` is gone is no lane and is left out.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @throws {@link CCTParamsInvalidError} also when the RPC refuses `getProgramAccounts` (use an RPC
   *   that serves it, or read each lane with `getPoolGroupLane`)
   * @throws {@link CCTOperationUnsupportedError} if the program refuses a lane's bucket simulation
   * @example
   * ```ts
   * const result = await cct.getPoolGroupLanes({ poolGroupId, remoteChainSelector })
   * ```
   * @see {@link EVMTokenManager.getMultiTokenPoolLaneConnections} (EVM)
   * @see {@link EVMTokenManager.getMultiTokenPoolLaneTokenTransferFeeConfigs} (EVM)
   * @see {@link EVMTokenManager.getMultiTokenPoolLaneRateLimiterStates} (EVM)
   */
  getPoolGroupLanes(opts: GetPoolGroupLanesParams): Promise<GetPoolGroupLaneResult[]> {
    return this.#getPoolGroupLanes.query(this.chain, opts)
  }

  /**
   * Reads a SECURITY record's hook config, its lists and the hook authority.
   * @remarks Read-only: needs no wallet and builds no transaction.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @example
   * ```ts
   * const result = await cct.getPoolGroupHooks({ record: chainRecord })
   * ```
   * @see {@link EVMTokenManager.getMultiTokenPoolHooksState} (EVM)
   */
  getPoolGroupHooks(opts: GetPoolGroupHooksParams): Promise<GetPoolGroupHooksResult> {
    return this.#getPoolGroupHooks.query(this.chain, opts)
  }

  /**
   * Lists a hook list's entries.
   * @remarks Blocklist entries store only a hash; addresses come from `ListUpdated` events since
   * `fromSlot`. Cost: one `getTransaction` per transaction touching the list (four at a time,
   * newest first, stopping once every entry has an address), none for an empty list. `complete` is
   * false when an entry has no address, or the listing is shorter than the list's `entryCount`.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @example
   * ```ts
   * const result = await cct.getPoolGroupListEntries({ list, fromSlot: 300_000_000n })
   * ```
   * @see {@link EVMTokenManager.getMultiTokenPoolHooksState} (EVM)
   */
  getPoolGroupListEntries(
    opts: GetPoolGroupListEntriesParams,
  ): Promise<GetPoolGroupListEntriesResult> {
    return this.#getPoolGroupListEntries.query(this.chain, opts)
  }

  /**
   * Reads whether an address is on a hook list (the entry PDA exists).
   * @remarks Blocklist keys are normalized (32-byte padded EVM folds to 20 bytes).
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @example
   * ```ts
   * const result = await cct.hasPoolGroupListEntry({ list, address: '0xSender...' })
   * ```
   */
  hasPoolGroupListEntry(opts: HasPoolGroupListEntryParams): Promise<boolean> {
    return this.#hasPoolGroupListEntry.query(this.chain, opts)
  }

  /**
   * Reads the program-wide `PoolConfig`: default router, default RMN and whether pools are
   * self-served.
   * @remarks Reading needs no authority; writing it is the upgrade authority's (not exposed).
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @example
   * ```ts
   * const result = await cct.getTokenPoolGlobalConfig({})
   * ```
   */
  getTokenPoolGlobalConfig(
    opts: GetTokenPoolGlobalConfigParams,
  ): Promise<GetTokenPoolGlobalConfigResult> {
    return this.#getTokenPoolGlobalConfig.query(this.chain, opts)
  }

  /**
   * Simulates `get_required_ccvs` for a lane, amount, direction and finality, and says where the
   * answer came from.
   * @remarks With SECURITY from the pool group the answer is the lane's synced copy (amount and
   * finality ignored); `synced` and `failsClosedAt` tell whether transfers enforce the same set.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @throws {@link CCTOperationUnsupportedError} if the program refuses the simulation
   * @throws {@link CCTLaneFailsClosedError} if the lane reads its CCVs from a mint-level copy that
   * cannot serve it (2i b3a): `context.programError` and `context.recovery` name the crank
   * @example
   * ```ts
   * const result = await cct.getPoolGroupRequiredCCVs({ tokenAddress: mint, remoteChainSelector, amount: 1_000n, direction: 'outbound', finality: 'finalized' })
   * ```
   * @see {@link EVMTokenManager.getMultiTokenPoolLaneVerifications} (EVM)
   */
  getPoolGroupRequiredCCVs(
    opts: GetPoolGroupRequiredCCVsParams,
  ): Promise<GetPoolGroupRequiredCCVsResult> {
    return this.#getPoolGroupRequiredCCVs.query(this.chain, opts)
  }

  /**
   * Re-reads the values a snapshot recorded and reports which moved.
   * @remarks Run it right before a Squads proposal executes; the program cannot compare on chain.
   * `transaction` is the proposal's (or `transactions`, every transaction of a multi-transaction
   * write or Squads batch step, in order): their instructions (compute budget and nonce aside) must
   * hash to the snapshot's `calldataHash`. The snapshot's op then re-reads its state and re-runs its
   * guard on those exact transactions.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), the snapshot covers
   *   other instructions, or it was not built by a Solana pool-group op
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @example
   * ```ts
   * const result = await cct.checkMultiTokenPoolSnapshot({ poolGroupId, snapshot, transaction })
   * ```
   * @see {@link EVMTokenManager.checkMultiTokenPoolSnapshot} (EVM)
   */
  checkMultiTokenPoolSnapshot(
    opts: CheckPoolGroupSnapshotParams,
  ): Promise<MultiTokenPoolSnapshotCheck> {
    return this.#checkPoolGroupSnapshot.query(this.chain, opts)
  }

  /**
   * Re-reads the values a snapshot recorded and reports which moved.
   * @deprecated Use {@link checkMultiTokenPoolSnapshot}, the name EVM uses too; this alias stays
   * for existing callers.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), the snapshot covers
   *   other instructions, or it was not built by a Solana pool-group op
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @example
   * ```ts
   * const result = await cct.checkPoolGroupSnapshot({ poolGroupId, snapshot, transaction })
   * ```
   */
  checkPoolGroupSnapshot(opts: CheckPoolGroupSnapshotParams): Promise<MultiTokenPoolSnapshotCheck> {
    return this.checkMultiTokenPoolSnapshot(opts)
  }

  // Pool groups (lifecycle and roles)

  /**
   * Builds the unsigned `create_group` transaction, with `grant_role` for `initialRoles` and
   * `add_group_chain` for `initialChains` packed after it.
   * @remarks The id defaults to a fresh random key (a known id can be front-run by anyone, since
   * `create_group` is permissionless). A new group has no role holder, not even its owner (EVM
   * parity): chains need `authority` to get `CONFIG_ROLE` or `POLICY_ROLE` in `initialRoles`.
   * Refused when someone else owns a group at the id; on a group `authority` owns (an earlier run
   * landed), the op resumes (`resumed: true`) with the missing grants, chains and the passed
   * settings that differ. Grants and chains
   * that do not fit the first transaction need the group it creates: the unsigned form returns that
   * transaction and a `createPoolGroup` follow-up (same id, run once it has landed); the signed form
   * runs the resume itself. Signer: anyone (becomes the owner).
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @example
   * ```ts
   * const { poolGroupAddress, poolGroupId } = await sol.generateUnsignedCreatePoolGroup({
   *   initialRoles: { CONFIG_ROLE: [admin], FEE_ROLE: [ops], PAUSER_ROLE: [ops] },
   *   initialChains: [sepolia],
   *   payer: vault,
   * })
   * ```
   * @see {@link EVMTokenManager.generateUnsignedDeployMultiTokenPoolStack} (EVM)
   */
  generateUnsignedCreatePoolGroup(
    opts: GenerateCreatePoolGroupParams,
  ): Promise<GenerateCreatePoolGroupResult> {
    return POOL_GROUP_LIFECYCLE_OPERATIONS.createPoolGroup.generate(this.chain, opts)
  }
  /**
   * Creates a pool group with `opts.wallet` as owner, with initial role grants and chains.
   * @remarks See `generateUnsignedCreatePoolGroup`.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails; a partially applied batch carries
   * `context.committedHashes`
   * @throws {@link CCTTxNotConfirmedError} if a transaction is not confirmed in time
   * @example
   * ```ts
   * const { poolGroupAddress } = await sol.createPoolGroup({ initialChains: [sepolia], wallet })
   * ```
   * @see {@link EVMTokenManager.deployMultiTokenPoolStack} (EVM)
   */
  createPoolGroup(opts: ExecuteCreatePoolGroupParams): Promise<ExecuteCreatePoolGroupResult> {
    return POOL_GROUP_LIFECYCLE_OPERATIONS.createPoolGroup.execute(this.chain, opts)
  }

  /**
   * Builds the unsigned `grant_role` transactions: grants a pool group role (EVM `grantMultiTokenPoolRole`).
   * @remarks Signer: the pool group owner (`DEFAULT_ADMIN_ROLE`) of a migrated group. At most 4 inline holders per role (on a 2i program a fifth holder is written to a `GroupRoleGrant` the authority pays for); a grant that changes nothing is refused. Each transaction lists `requiredSigners` and carries its compute estimate.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @example
   * ```ts
   * const { transactions } = await sol.generateUnsignedGrantPoolGroupRole({
   *   poolGroupId, role: 'FEE_ROLE', account: ops,
   *   payer: vault,
   * })
   * ```
   * @see {@link EVMTokenManager.generateUnsignedGrantMultiTokenPoolRole} (EVM)
   */
  generateUnsignedGrantPoolGroupRole(
    opts: GenerateGrantPoolGroupRoleParams,
  ): Promise<GenerateGrantPoolGroupRoleResult> {
    return POOL_GROUP_LIFECYCLE_OPERATIONS.grantPoolGroupRole.generate(this.chain, opts)
  }
  /**
   * Signs and sends `grant_role` with `opts.wallet` as payer and default authority: grants a pool group role (EVM `grantMultiTokenPoolRole`).
   * @remarks Signer: the pool group owner (`DEFAULT_ADMIN_ROLE`) of a migrated group. At most 4 inline holders per role (on a 2i program a fifth holder is written to a `GroupRoleGrant` the authority pays for); a grant that changes nothing is refused. Re-reads the group right before sending.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails; a partially applied batch carries
   * `context.committedHashes`
   * @throws {@link CCTTxNotConfirmedError} if a transaction is not confirmed in time
   * @example
   * ```ts
   * const { transactions } = await sol.grantPoolGroupRole({
   *   poolGroupId, role: 'FEE_ROLE', account: ops,
   *   wallet,
   * })
   * ```
   * @see {@link EVMTokenManager.grantMultiTokenPoolRole} (EVM)
   */
  grantPoolGroupRole(
    opts: ExecuteGrantPoolGroupRoleParams,
  ): Promise<ExecuteGrantPoolGroupRoleResult> {
    return POOL_GROUP_LIFECYCLE_OPERATIONS.grantPoolGroupRole.execute(this.chain, opts)
  }

  /**
   * Builds the unsigned `revoke_role` transactions: revokes a pool group role (EVM `revokeMultiTokenPoolRole`).
   * @remarks Signer: the pool group owner. A revoke that changes nothing is refused. Each transaction lists `requiredSigners` and carries its compute estimate.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @example
   * ```ts
   * const { transactions } = await sol.generateUnsignedRevokePoolGroupRole({
   *   poolGroupId, role: 'FEE_ROLE', account: ops,
   *   payer: vault,
   * })
   * ```
   * @see {@link EVMTokenManager.generateUnsignedRevokeMultiTokenPoolRole} (EVM)
   */
  generateUnsignedRevokePoolGroupRole(
    opts: GenerateRevokePoolGroupRoleParams,
  ): Promise<GenerateRevokePoolGroupRoleResult> {
    return POOL_GROUP_LIFECYCLE_OPERATIONS.revokePoolGroupRole.generate(this.chain, opts)
  }
  /**
   * Signs and sends `revoke_role` with `opts.wallet` as payer and default authority: revokes a pool group role (EVM `revokeMultiTokenPoolRole`).
   * @remarks Signer: the pool group owner. A revoke that changes nothing is refused. Re-reads the group right before sending.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails; a partially applied batch carries
   * `context.committedHashes`
   * @throws {@link CCTTxNotConfirmedError} if a transaction is not confirmed in time
   * @example
   * ```ts
   * const { transactions } = await sol.revokePoolGroupRole({
   *   poolGroupId, role: 'FEE_ROLE', account: ops,
   *   wallet,
   * })
   * ```
   * @see {@link EVMTokenManager.revokeMultiTokenPoolRole} (EVM)
   */
  revokePoolGroupRole(
    opts: ExecuteRevokePoolGroupRoleParams,
  ): Promise<ExecuteRevokePoolGroupRoleResult> {
    return POOL_GROUP_LIFECYCLE_OPERATIONS.revokePoolGroupRole.execute(this.chain, opts)
  }

  /**
   * Builds the unsigned `renounce_role` transactions: gives up a role `authority` holds (EVM `renounceMultiTokenPoolRole`).
   * @remarks Signer: the holder. Renouncing a role not held is refused. Each transaction lists `requiredSigners` and carries its compute estimate.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @example
   * ```ts
   * const { transactions } = await sol.generateUnsignedRenouncePoolGroupRole({
   *   poolGroupId, role: 'PAUSER_ROLE',
   *   payer: vault,
   * })
   * ```
   * @see {@link EVMTokenManager.generateUnsignedRenounceMultiTokenPoolRole} (EVM)
   */
  generateUnsignedRenouncePoolGroupRole(
    opts: GenerateRenouncePoolGroupRoleParams,
  ): Promise<GenerateRenouncePoolGroupRoleResult> {
    return POOL_GROUP_LIFECYCLE_OPERATIONS.renouncePoolGroupRole.generate(this.chain, opts)
  }
  /**
   * Signs and sends `renounce_role` with `opts.wallet` as payer and default authority: gives up a role `authority` holds (EVM `renounceMultiTokenPoolRole`).
   * @remarks Signer: the holder. Renouncing a role not held is refused. Re-reads the group right before sending.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails; a partially applied batch carries
   * `context.committedHashes`
   * @throws {@link CCTTxNotConfirmedError} if a transaction is not confirmed in time
   * @example
   * ```ts
   * const { transactions } = await sol.renouncePoolGroupRole({
   *   poolGroupId, role: 'PAUSER_ROLE',
   *   wallet,
   * })
   * ```
   * @see {@link EVMTokenManager.renounceMultiTokenPoolRole} (EVM)
   */
  renouncePoolGroupRole(
    opts: ExecuteRenouncePoolGroupRoleParams,
  ): Promise<ExecuteRenouncePoolGroupRoleResult> {
    return POOL_GROUP_LIFECYCLE_OPERATIONS.renouncePoolGroupRole.execute(this.chain, opts)
  }

  /**
   * Builds the unsigned `migrate_group` transactions: migrates a pool group created before the role table to it, in place.
   * @remarks Permissionless; `payer` pays the table rent. `migratedRoles` is the table written; `followUps` is the runbook (grant `FEE_COLLECTOR_ROLE`, set the fee recipient, optional revokes of the migration-only grants). Each transaction lists `requiredSigners` and carries its compute estimate.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @example
   * ```ts
   * const { transactions } = await sol.generateUnsignedMigratePoolGroup({
   *   poolGroupId,
   *   payer: vault,
   * })
   * ```
   */
  generateUnsignedMigratePoolGroup(
    opts: GenerateMigratePoolGroupParams,
  ): Promise<GenerateMigratePoolGroupResult> {
    return POOL_GROUP_LIFECYCLE_OPERATIONS.migratePoolGroup.generate(this.chain, opts)
  }
  /**
   * Signs and sends `migrate_group` with `opts.wallet` as payer and default authority: migrates a pool group created before the role table to it, in place.
   * @remarks Permissionless; `payer` pays the table rent. `migratedRoles` is the table written; `followUps` is the runbook (grant `FEE_COLLECTOR_ROLE`, set the fee recipient, optional revokes of the migration-only grants). Re-reads the group right before sending.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails; a partially applied batch carries
   * `context.committedHashes`
   * @throws {@link CCTTxNotConfirmedError} if a transaction is not confirmed in time
   * @example
   * ```ts
   * const { transactions } = await sol.migratePoolGroup({
   *   poolGroupId,
   *   wallet,
   * })
   * ```
   */
  migratePoolGroup(opts: ExecuteMigratePoolGroupParams): Promise<ExecuteMigratePoolGroupResult> {
    return POOL_GROUP_LIFECYCLE_OPERATIONS.migratePoolGroup.execute(this.chain, opts)
  }

  /**
   * Runs the post-migration runbook with `opts.wallet`: `migratePoolGroup` (version 1 only),
   * `grantPoolGroupRole(FEE_COLLECTOR_ROLE)` (the owner signs) and `setPoolGroupFeeRecipient` (the
   * fee collector signs), each only when needed.
   * @remarks Joins are refused until a fee recipient is set. A step the wallet cannot sign is
   * returned in `followUps`, with the optional revokes of the migration-only grants (the former
   * policy admin holds `TOKEN_MANAGER_ROLE` and `PAUSER_ROLE`, the connection admin `PAUSER_ROLE`).
   * @throws {@link CCTParamsInvalidError} if a param is invalid or a step's gate refuses
   * @throws {@link CCTOperationUnsupportedError} if the program has no role table
   * @throws {@link CCTDataDecodeError} if the group cannot be decoded
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails
   * @throws {@link CCTTxNotConfirmedError} if a transaction is not confirmed in time
   * @example
   * ```ts
   * const { ran, followUps } = await sol.runPoolGroupMigrationRunbook({ poolGroupId, wallet })
   * ```
   */
  runPoolGroupMigrationRunbook(
    opts: SolanaExecuteParams<PoolGroupMigrationRunbookParams>,
  ): Promise<PoolGroupMigrationRunbookResult> {
    return runPoolGroupMigrationRunbook(this.chain, opts)
  }

  /**
   * Builds the unsigned `set_group_fee_recipient` transactions: sets the wallet leaving members' in-token fees go to.
   * @remarks Signer: a `FEE_COLLECTOR_ROLE` holder (N1); joins are refused until it is set. Each transaction lists `requiredSigners` and carries its compute estimate.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @example
   * ```ts
   * const { transactions } = await sol.generateUnsignedSetPoolGroupFeeRecipient({
   *   poolGroupId, feeRecipient: treasury,
   *   payer: vault,
   * })
   * ```
   */
  generateUnsignedSetPoolGroupFeeRecipient(
    opts: GenerateSetPoolGroupFeeRecipientParams,
  ): Promise<GenerateSetPoolGroupFeeRecipientResult> {
    return POOL_GROUP_LIFECYCLE_OPERATIONS.setPoolGroupFeeRecipient.generate(this.chain, opts)
  }
  /**
   * Signs and sends `set_group_fee_recipient` with `opts.wallet` as payer and default authority: sets the wallet leaving members' in-token fees go to.
   * @remarks Signer: a `FEE_COLLECTOR_ROLE` holder (N1); joins are refused until it is set. Re-reads the group right before sending.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails; a partially applied batch carries
   * `context.committedHashes`
   * @throws {@link CCTTxNotConfirmedError} if a transaction is not confirmed in time
   * @example
   * ```ts
   * const { transactions } = await sol.setPoolGroupFeeRecipient({
   *   poolGroupId, feeRecipient: treasury,
   *   wallet,
   * })
   * ```
   */
  setPoolGroupFeeRecipient(
    opts: ExecuteSetPoolGroupFeeRecipientParams,
  ): Promise<ExecuteSetPoolGroupFeeRecipientResult> {
    return POOL_GROUP_LIFECYCLE_OPERATIONS.setPoolGroupFeeRecipient.execute(this.chain, opts)
  }

  /**
   * Builds the unsigned `set_router` transactions: points members' pool `State`s at a new Router.
   * @remarks A member's transfers go through its own `State.config.router`, so on Solana the
   * Router changes per member (`tokenAddresses`). Refused unless the new Router is a CCIP Router
   * (not an OffRamp) whose registry names each member's pool on interface 2 or above, and it lists
   * every OffRamp the old Router lists for the group's chains (pending messages must still execute;
   * best effort: Solana discovers OffRamps from their marker accounts). The Router is the OnRamp:
   * a chain the current Router has a 2.0 lane to and the new one does not closes that lane
   * outbound, refused unless it is in `confirmClosing`. Takes effect at
   * once. Signer: the pool program's upgrade authority, owning each member's pool. Each
   * transaction lists `requiredSigners` and carries its compute estimate.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), a token is not a
   * member of the pool group, `authority` is not both the pool program's upgrade authority and
   * each member's pool owner (the program's only signer), or a guard refuses the state; `reason`
   * names the fix
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @example
   * ```ts
   * const { transactions, snapshot } = await sol.generateUnsignedSetMultiTokenPoolRouter({
   *   poolGroupId, tokenAddresses: [mint], router: newRouter,
   *   payer: upgradeAuthority,
   * })
   * ```
   * @see {@link EVMTokenManager.generateUnsignedSetMultiTokenPoolRouter} (EVM)
   */
  generateUnsignedSetMultiTokenPoolRouter(
    opts: GenerateSetMultiTokenPoolRouterParams,
  ): Promise<GenerateSetMultiTokenPoolRouterResult> {
    return POOL_GROUP_MEMBER_STATE_OPERATIONS.setMultiTokenPoolRouter.generate(this.chain, opts)
  }
  /**
   * Signs and sends `set_router` with `opts.wallet` as payer and default authority: points
   * members' pool `State`s at a new Router.
   * @remarks As {@link generateUnsignedSetMultiTokenPoolRouter}; re-reads the members right before
   * sending.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), a token is not a
   * member of the pool group, `authority` is not both the pool program's upgrade authority and
   * each member's pool owner (the program's only signer), or a guard refuses the state; `reason`
   * names the fix
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails; a partially applied batch carries
   * `context.committedHashes`
   * @throws {@link CCTTxNotConfirmedError} if a transaction is not confirmed in time
   * @example
   * ```ts
   * await sol.setMultiTokenPoolRouter({ poolGroupId, tokenAddresses: [mint], router: newRouter, wallet })
   * ```
   * @see {@link EVMTokenManager.setMultiTokenPoolRouter} (EVM)
   */
  setMultiTokenPoolRouter(
    opts: ExecuteSetMultiTokenPoolRouterParams,
  ): Promise<ExecuteSetMultiTokenPoolRouterResult> {
    return POOL_GROUP_MEMBER_STATE_OPERATIONS.setMultiTokenPoolRouter.execute(this.chain, opts)
  }

  /**
   * Builds the unsigned `set_rmn` transactions: points members' pool `State`s at a new RMN Remote.
   * @remarks Solana only: an EVM pool's RMN proxy is immutable. Takes effect at once. Signer: the
   * pool program's upgrade authority, owning each member's pool. Each transaction lists
   * `requiredSigners` and carries its compute estimate.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), a token is not a
   * member of the pool group, `authority` is not both the pool program's upgrade authority and
   * each member's pool owner (the program's only signer), or a guard refuses the state; `reason`
   * names the fix
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @example
   * ```ts
   * const { transactions } = await sol.generateUnsignedSetPoolGroupMemberRmn({
   *   poolGroupId, tokenAddresses: [mint], rmnRemote, payer: upgradeAuthority,
   * })
   * ```
   */
  generateUnsignedSetPoolGroupMemberRmn(
    opts: GenerateSetPoolGroupMemberRmnParams,
  ): Promise<GenerateSetPoolGroupMemberRmnResult> {
    return POOL_GROUP_MEMBER_STATE_OPERATIONS.setPoolGroupMemberRmn.generate(this.chain, opts)
  }
  /**
   * Signs and sends `set_rmn` with `opts.wallet` as payer and default authority: points members'
   * pool `State`s at a new RMN Remote.
   * @remarks As {@link generateUnsignedSetPoolGroupMemberRmn}.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), a token is not a
   * member of the pool group, `authority` is not both the pool program's upgrade authority and
   * each member's pool owner (the program's only signer), or a guard refuses the state; `reason`
   * names the fix
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails; a partially applied batch carries
   * `context.committedHashes`
   * @throws {@link CCTTxNotConfirmedError} if a transaction is not confirmed in time
   * @example
   * ```ts
   * await sol.setPoolGroupMemberRmn({ poolGroupId, tokenAddresses: [mint], rmnRemote, wallet })
   * ```
   */
  setPoolGroupMemberRmn(
    opts: ExecuteSetPoolGroupMemberRmnParams,
  ): Promise<ExecuteSetPoolGroupMemberRmnResult> {
    return POOL_GROUP_MEMBER_STATE_OPERATIONS.setPoolGroupMemberRmn.execute(this.chain, opts)
  }

  /**
   * Builds the unsigned `cancel_group_ownership_transfer` transactions: cancels a pending ownership transfer or renounce (EVM `cancelMultiTokenPoolDefaultAdminTransfer`).
   * @remarks Signer: the pool group owner. Each transaction lists `requiredSigners` and carries its compute estimate.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @example
   * ```ts
   * const { transactions } = await sol.generateUnsignedCancelPoolGroupOwnershipTransfer({
   *   poolGroupId,
   *   payer: vault,
   * })
   * ```
   * @see {@link EVMTokenManager.generateUnsignedCancelMultiTokenPoolDefaultAdminTransfer} (EVM)
   */
  generateUnsignedCancelPoolGroupOwnershipTransfer(
    opts: GenerateCancelPoolGroupOwnershipTransferParams,
  ): Promise<GenerateCancelPoolGroupOwnershipTransferResult> {
    return POOL_GROUP_LIFECYCLE_OPERATIONS.cancelPoolGroupOwnershipTransfer.generate(
      this.chain,
      opts,
    )
  }
  /**
   * Signs and sends `cancel_group_ownership_transfer` with `opts.wallet` as payer and default authority: cancels a pending ownership transfer or renounce (EVM `cancelMultiTokenPoolDefaultAdminTransfer`).
   * @remarks Signer: the pool group owner. Re-reads the group right before sending.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails; a partially applied batch carries
   * `context.committedHashes`
   * @throws {@link CCTTxNotConfirmedError} if a transaction is not confirmed in time
   * @example
   * ```ts
   * const { transactions } = await sol.cancelPoolGroupOwnershipTransfer({
   *   poolGroupId,
   *   wallet,
   * })
   * ```
   * @see {@link EVMTokenManager.cancelMultiTokenPoolDefaultAdminTransfer} (EVM)
   */
  cancelPoolGroupOwnershipTransfer(
    opts: ExecuteCancelPoolGroupOwnershipTransferParams,
  ): Promise<ExecuteCancelPoolGroupOwnershipTransferResult> {
    return POOL_GROUP_LIFECYCLE_OPERATIONS.cancelPoolGroupOwnershipTransfer.execute(
      this.chain,
      opts,
    )
  }

  /**
   * Builds the unsigned `change_group_admin_delay` transactions: changes the admin delay (EVM `changeMultiTokenPoolDefaultAdminDelay`).
   * @remarks Signer: the pool group owner. An increase applies after `min(delay, 5 days)`, a decrease after the difference (`appliesAfter`). Each transaction lists `requiredSigners` and carries its compute estimate.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @example
   * ```ts
   * const { transactions } = await sol.generateUnsignedChangePoolGroupAdminDelay({
   *   poolGroupId, delay: 86_400n,
   *   payer: vault,
   * })
   * ```
   * @see {@link EVMTokenManager.generateUnsignedChangeMultiTokenPoolDefaultAdminDelay} (EVM)
   */
  generateUnsignedChangePoolGroupAdminDelay(
    opts: GenerateChangePoolGroupAdminDelayParams,
  ): Promise<GenerateChangePoolGroupAdminDelayResult> {
    return POOL_GROUP_LIFECYCLE_OPERATIONS.changePoolGroupAdminDelay.generate(this.chain, opts)
  }
  /**
   * Signs and sends `change_group_admin_delay` with `opts.wallet` as payer and default authority: changes the admin delay (EVM `changeMultiTokenPoolDefaultAdminDelay`).
   * @remarks Signer: the pool group owner. An increase applies after `min(delay, 5 days)`, a decrease after the difference (`appliesAfter`). Re-reads the group right before sending.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails; a partially applied batch carries
   * `context.committedHashes`
   * @throws {@link CCTTxNotConfirmedError} if a transaction is not confirmed in time
   * @example
   * ```ts
   * const { transactions } = await sol.changePoolGroupAdminDelay({
   *   poolGroupId, delay: 86_400n,
   *   wallet,
   * })
   * ```
   * @see {@link EVMTokenManager.changeMultiTokenPoolDefaultAdminDelay} (EVM)
   */
  changePoolGroupAdminDelay(
    opts: ExecuteChangePoolGroupAdminDelayParams,
  ): Promise<ExecuteChangePoolGroupAdminDelayResult> {
    return POOL_GROUP_LIFECYCLE_OPERATIONS.changePoolGroupAdminDelay.execute(this.chain, opts)
  }

  /**
   * Builds the unsigned `change_group_admin_delay` transactions: rolls back a pending admin delay change (EVM `rollbackMultiTokenPoolDefaultAdminDelay`).
   * @remarks Signer: the pool group owner; refused with no pending change. Each transaction lists `requiredSigners` and carries its compute estimate.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @example
   * ```ts
   * const { transactions } = await sol.generateUnsignedRollbackPoolGroupAdminDelay({
   *   poolGroupId,
   *   payer: vault,
   * })
   * ```
   * @see {@link EVMTokenManager.generateUnsignedRollbackMultiTokenPoolDefaultAdminDelay} (EVM)
   */
  generateUnsignedRollbackPoolGroupAdminDelay(
    opts: GenerateRollbackPoolGroupAdminDelayParams,
  ): Promise<GenerateRollbackPoolGroupAdminDelayResult> {
    return POOL_GROUP_LIFECYCLE_OPERATIONS.rollbackPoolGroupAdminDelay.generate(this.chain, opts)
  }
  /**
   * Signs and sends `change_group_admin_delay` with `opts.wallet` as payer and default authority: rolls back a pending admin delay change (EVM `rollbackMultiTokenPoolDefaultAdminDelay`).
   * @remarks Signer: the pool group owner; refused with no pending change. Re-reads the group right before sending.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails; a partially applied batch carries
   * `context.committedHashes`
   * @throws {@link CCTTxNotConfirmedError} if a transaction is not confirmed in time
   * @example
   * ```ts
   * const { transactions } = await sol.rollbackPoolGroupAdminDelay({
   *   poolGroupId,
   *   wallet,
   * })
   * ```
   * @see {@link EVMTokenManager.rollbackMultiTokenPoolDefaultAdminDelay} (EVM)
   */
  rollbackPoolGroupAdminDelay(
    opts: ExecuteRollbackPoolGroupAdminDelayParams,
  ): Promise<ExecuteRollbackPoolGroupAdminDelayResult> {
    return POOL_GROUP_LIFECYCLE_OPERATIONS.rollbackPoolGroupAdminDelay.execute(this.chain, opts)
  }

  /**
   * Builds the unsigned `renounce_group_ownership` transactions: completes a scheduled renounce of the pool group ownership, for good (EVM `renounceMultiTokenPoolDefaultAdmin`).
   * @remarks Signer: the pool group owner, after `transferPoolGroupOwnership({ proposedOwner: null })` and the delay, with a fee recipient set. Nobody grants, revokes or pauses as owner afterwards; holders keep their roles. Each transaction lists `requiredSigners` and carries its compute estimate.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @example
   * ```ts
   * const { transactions } = await sol.generateUnsignedRenouncePoolGroupOwnership({
   *   poolGroupId,
   *   payer: vault,
   * })
   * ```
   * @see {@link EVMTokenManager.generateUnsignedRenounceMultiTokenPoolDefaultAdmin} (EVM)
   */
  generateUnsignedRenouncePoolGroupOwnership(
    opts: GenerateRenouncePoolGroupOwnershipParams,
  ): Promise<GenerateRenouncePoolGroupOwnershipResult> {
    return POOL_GROUP_LIFECYCLE_OPERATIONS.renouncePoolGroupOwnership.generate(this.chain, opts)
  }
  /**
   * Signs and sends `renounce_group_ownership` with `opts.wallet` as payer and default authority: completes a scheduled renounce of the pool group ownership, for good (EVM `renounceMultiTokenPoolDefaultAdmin`).
   * @remarks Signer: the pool group owner, after `transferPoolGroupOwnership({ proposedOwner: null })` and the delay, with a fee recipient set. Nobody grants, revokes or pauses as owner afterwards; holders keep their roles. Re-reads the group right before sending.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails; a partially applied batch carries
   * `context.committedHashes`
   * @throws {@link CCTTxNotConfirmedError} if a transaction is not confirmed in time
   * @example
   * ```ts
   * const { transactions } = await sol.renouncePoolGroupOwnership({
   *   poolGroupId,
   *   wallet,
   * })
   * ```
   * @see {@link EVMTokenManager.renounceMultiTokenPoolDefaultAdmin} (EVM)
   */
  renouncePoolGroupOwnership(
    opts: ExecuteRenouncePoolGroupOwnershipParams,
  ): Promise<ExecuteRenouncePoolGroupOwnershipResult> {
    return POOL_GROUP_LIFECYCLE_OPERATIONS.renouncePoolGroupOwnership.execute(this.chain, opts)
  }

  /**
   * Builds the unsigned `set_group_settings` transactions: changes the fee cap, membership, CCV
   * notice or hook lookup table.
   * @remarks `maxBpsFee` and `openMembership` are always written, so omitted ones are read and
   * kept; lowering the cap passes every chain record and is refused below any record's fee; the
   * hook table must be active and frozen. Signer: the pool group owner. Each transaction lists
   * `requiredSigners` and carries its compute estimate.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @example
   * ```ts
   * const { transactions } = await sol.generateUnsignedSetPoolGroupSettings({
   *   poolGroupId, minCCVActivationDelay: 172_800,
   *   payer: vault,
   * })
   * ```
   */
  generateUnsignedSetPoolGroupSettings(
    opts: GenerateSetPoolGroupSettingsParams,
  ): Promise<GenerateSetPoolGroupSettingsResult> {
    return POOL_GROUP_LIFECYCLE_OPERATIONS.setPoolGroupSettings.generate(this.chain, opts)
  }
  /**
   * Signs and sends `set_group_settings` with `opts.wallet` as payer and default authority: changes
   * the fee cap, membership, CCV notice or hook lookup table.
   * @remarks `maxBpsFee` and `openMembership` are always written, so omitted ones are read and
   * kept; lowering the cap passes every chain record and is refused below any record's fee; the
   * hook table must be active and frozen. Re-reads merged and snapshotted state right before
   * sending.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails; a partially applied batch carries
   * `context.committedHashes`
   * @throws {@link CCTTxNotConfirmedError} if a transaction is not confirmed in time
   * @example
   * ```ts
   * const { transactions } = await sol.setPoolGroupSettings({
   *   poolGroupId, minCCVActivationDelay: 172_800,
   *   wallet,
   * })
   * ```
   */
  setPoolGroupSettings(
    opts: ExecuteSetPoolGroupSettingsParams,
  ): Promise<ExecuteSetPoolGroupSettingsResult> {
    return POOL_GROUP_LIFECYCLE_OPERATIONS.setPoolGroupSettings.execute(this.chain, opts)
  }

  /**
   * Builds the unsigned `transfer_group_ownership` transactions: schedules an ownership transfer
   * after the admin delay (EVM `beginMultiTokenPoolDefaultAdminTransfer`); `proposedOwner: null`
   * schedules a renounce.
   * @remarks Replaces a pending one; `cancelPoolGroupOwnershipTransfer` cancels. `acceptAfter` is
   * when it can complete. Signer: the pool group owner. Each transaction
   * lists `requiredSigners` and carries its compute estimate.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @example
   * ```ts
   * const { transactions } = await sol.generateUnsignedTransferPoolGroupOwnership({
   *   poolGroupId, proposedOwner: newOwner,
   *   payer: vault,
   * })
   * ```
   * @see {@link EVMTokenManager.generateUnsignedBeginMultiTokenPoolDefaultAdminTransfer} (EVM)
   * @see {@link EVMTokenManager.generateUnsignedTransferMultiTokenPoolOwnership} (EVM)
   */
  generateUnsignedTransferPoolGroupOwnership(
    opts: GenerateTransferPoolGroupOwnershipParams,
  ): Promise<GenerateTransferPoolGroupOwnershipResult> {
    return POOL_GROUP_LIFECYCLE_OPERATIONS.transferPoolGroupOwnership.generate(this.chain, opts)
  }
  /**
   * Signs and sends `transfer_group_ownership` with `opts.wallet` as payer and default authority:
   * schedules an ownership transfer after the admin delay; `proposedOwner: null` schedules a renounce.
   * @remarks Replaces a pending one; `cancelPoolGroupOwnershipTransfer` cancels. Re-reads merged and snapshotted state right before
   * sending.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails; a partially applied batch carries
   * `context.committedHashes`
   * @throws {@link CCTTxNotConfirmedError} if a transaction is not confirmed in time
   * @example
   * ```ts
   * const { transactions } = await sol.transferPoolGroupOwnership({
   *   poolGroupId, proposedOwner: newOwner,
   *   wallet,
   * })
   * ```
   * @see {@link EVMTokenManager.beginMultiTokenPoolDefaultAdminTransfer} (EVM)
   * @see {@link EVMTokenManager.transferMultiTokenPoolOwnership} (EVM)
   */
  transferPoolGroupOwnership(
    opts: ExecuteTransferPoolGroupOwnershipParams,
  ): Promise<ExecuteTransferPoolGroupOwnershipResult> {
    return POOL_GROUP_LIFECYCLE_OPERATIONS.transferPoolGroupOwnership.execute(this.chain, opts)
  }

  /**
   * Builds the unsigned `accept_group_ownership` transactions: accepts ownership.
   * @remarks Only once the admin delay has passed (`AdminDelayNotPassed`). Every role is kept and
   * nothing is reset: `followUps` lists the previous team's roles to revoke, list admin
   * hand-overs and the hook table. Signer: the proposed owner. Each transaction lists
   * `requiredSigners` and carries its compute estimate.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @example
   * ```ts
   * const { transactions } = await sol.generateUnsignedAcceptPoolGroupOwnership({
   *   poolGroupId,
   *   payer: vault,
   * })
   * ```
   * @see {@link EVMTokenManager.generateUnsignedAcceptMultiTokenPoolDefaultAdminTransfer} (EVM)
   * @see {@link EVMTokenManager.generateUnsignedAcceptMultiTokenPoolOwnership} (EVM)
   */
  generateUnsignedAcceptPoolGroupOwnership(
    opts: GenerateAcceptPoolGroupOwnershipParams,
  ): Promise<GenerateAcceptPoolGroupOwnershipResult> {
    return POOL_GROUP_LIFECYCLE_OPERATIONS.acceptPoolGroupOwnership.generate(this.chain, opts)
  }
  /**
   * Signs and sends `accept_group_ownership` with `opts.wallet` as payer and default authority:
   * accepts ownership.
   * @remarks Only once the admin delay has passed (`AdminDelayNotPassed`). Every role is kept and
   * nothing is reset: `followUps` lists the previous team's roles to revoke, list admin
   * hand-overs and the hook table. Re-reads merged and snapshotted state right before
   * sending.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails; a partially applied batch carries
   * `context.committedHashes`
   * @throws {@link CCTTxNotConfirmedError} if a transaction is not confirmed in time
   * @example
   * ```ts
   * const { transactions } = await sol.acceptPoolGroupOwnership({
   *   poolGroupId,
   *   wallet,
   * })
   * ```
   * @see {@link EVMTokenManager.acceptMultiTokenPoolDefaultAdminTransfer} (EVM)
   * @see {@link EVMTokenManager.acceptMultiTokenPoolOwnership} (EVM)
   */
  acceptPoolGroupOwnership(
    opts: ExecuteAcceptPoolGroupOwnershipParams,
  ): Promise<ExecuteAcceptPoolGroupOwnershipResult> {
    return POOL_GROUP_LIFECYCLE_OPERATIONS.acceptPoolGroupOwnership.execute(this.chain, opts)
  }

  // Pool groups (chain records, the default, named policies and lane assignments)
  /**
   * Builds the unsigned `add_group_chain` transactions: adds a chain record (a copy of the default,
   * lanes off).
   * @remarks At most 24 chains. A lookup table in `budget.lookupTableAddresses` that holds the pool
   * group's chain records gets an extend follow-up. Signer: `CONFIG_ROLE`, `POLICY_ROLE`, or the role of every policy type the record carries. Each transaction
   * lists `requiredSigners` and carries its compute estimate.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @example
   * ```ts
   * const { transactions } = await sol.generateUnsignedAddPoolGroupChain({
   *   poolGroupId, remoteChainSelector: sepolia,
   *   payer: vault,
   * })
   * ```
   */
  generateUnsignedAddPoolGroupChain(
    opts: GenerateAddPoolGroupChainParams,
  ): Promise<GenerateAddPoolGroupChainResult> {
    return POOL_GROUP_CHAIN_OPERATIONS.addPoolGroupChain.generate(this.chain, opts)
  }
  /**
   * Signs and sends `add_group_chain` with `opts.wallet` as payer and default authority: adds a
   * chain record (a copy of the default, lanes off).
   * @remarks At most 24 chains. A lookup table in `budget.lookupTableAddresses` that holds the pool
   * group's chain records gets an extend follow-up. Signer: `CONFIG_ROLE`, `POLICY_ROLE`, or the role of every policy type the record carries. Re-reads merged
   * and snapshotted state right before sending.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails; a partially applied batch carries
   * `context.committedHashes`
   * @throws {@link CCTTxNotConfirmedError} if a transaction is not confirmed in time
   * @example
   * ```ts
   * const { transactions } = await sol.addPoolGroupChain({
   *   poolGroupId, remoteChainSelector: sepolia,
   *   wallet,
   * })
   * ```
   */
  addPoolGroupChain(opts: ExecuteAddPoolGroupChainParams): Promise<ExecuteAddPoolGroupChainResult> {
    return POOL_GROUP_CHAIN_OPERATIONS.addPoolGroupChain.execute(this.chain, opts)
  }
  /**
   * Builds the unsigned `remove_group_chain` transactions: removes a chain record no lane uses.
   * @remarks Needs `memberLaneCount == 0`; rent goes to the owner. Named policies that keep a
   * record for the chain get a close follow-up. Signer: `CONFIG_ROLE`, `POLICY_ROLE`, or the role of every policy type the record carries. Each transaction
   * lists `requiredSigners` and carries its compute estimate.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @example
   * ```ts
   * const { transactions } = await sol.generateUnsignedRemovePoolGroupChain({
   *   poolGroupId, remoteChainSelector: sepolia,
   *   payer: vault,
   * })
   * ```
   */
  generateUnsignedRemovePoolGroupChain(
    opts: GenerateRemovePoolGroupChainParams,
  ): Promise<GenerateRemovePoolGroupChainResult> {
    return POOL_GROUP_CHAIN_OPERATIONS.removePoolGroupChain.generate(this.chain, opts)
  }
  /**
   * Signs and sends `remove_group_chain` with `opts.wallet` as payer and default authority: removes
   * a chain record no lane uses.
   * @remarks Needs `memberLaneCount == 0`; rent goes to the owner. Named policies that keep a
   * record for the chain get a close follow-up. Signer: `CONFIG_ROLE`, `POLICY_ROLE`, or the role of every policy type the record carries. Re-reads merged and
   * snapshotted state right before sending.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails; a partially applied batch carries
   * `context.committedHashes`
   * @throws {@link CCTTxNotConfirmedError} if a transaction is not confirmed in time
   * @example
   * ```ts
   * const { transactions } = await sol.removePoolGroupChain({
   *   poolGroupId, remoteChainSelector: sepolia,
   *   wallet,
   * })
   * ```
   */
  removePoolGroupChain(
    opts: ExecuteRemovePoolGroupChainParams,
  ): Promise<ExecuteRemovePoolGroupChainResult> {
    return POOL_GROUP_CHAIN_OPERATIONS.removePoolGroupChain.execute(this.chain, opts)
  }
  /**
   * Builds the unsigned `set_group_chain_policy` transactions: writes one class of a chain record,
   * merged with its current section.
   * @remarks Detaching a class that follows the default needs `detachFromPoolGroupDefault`.
   * `'long'` needs the fee floor; a BPS fee over the cap is refused. A RATE_LIMIT write judges only
   * the lanes it loosens. Signer: `CONFIG_ROLE`, `POLICY_ROLE`, or the role of the policy type it writes (one section per type since program 2h; a finality change is `CONFIG_ROLE`'s). Each transaction lists `requiredSigners` and carries its compute estimate.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @example
   * ```ts
   * const { transactions } = await sol.generateUnsignedSetPoolGroupChainPolicy({
   *   poolGroupId, remoteChainSelector: sepolia,
   *   section: { recordType: 'rateLimit', rateLimit: { outbound } },
   *   detachFromPoolGroupDefault: true,
   *   payer: vault,
   * })
   * ```
   * @see {@link EVMTokenManager.generateUnsignedApplyMultiTokenPoolConnectionPolicyConfigUpdates} (EVM)
   * @see {@link EVMTokenManager.generateUnsignedApplyMultiTokenPoolRemotePoolPolicyConfigUpdates} (EVM)
   * @see {@link EVMTokenManager.generateUnsignedApplyMultiTokenPoolRateLimitPolicyConfigUpdates} (EVM)
   * @see {@link EVMTokenManager.generateUnsignedApplyMultiTokenPoolFeePolicyConfigUpdates} (EVM)
   * @see {@link EVMTokenManager.generateUnsignedApplyMultiTokenPoolDestOverheadPolicyConfigUpdates} (EVM)
   */
  generateUnsignedSetPoolGroupChainPolicy(
    opts: GenerateSetPoolGroupChainPolicyParams,
  ): Promise<GenerateSetPoolGroupChainPolicyResult> {
    return POOL_GROUP_CHAIN_OPERATIONS.setPoolGroupChainPolicy.generate(this.chain, opts)
  }
  /**
   * Signs and sends `set_group_chain_policy` with `opts.wallet` as payer and default authority:
   * writes one class of a chain record, merged with its current section.
   * @remarks Detaching a class that follows the default needs `detachFromPoolGroupDefault`.
   * `'long'` needs the fee floor; a BPS fee over the cap is refused. A RATE_LIMIT write judges only
   * the lanes it loosens. Signer: `CONFIG_ROLE`, `POLICY_ROLE`, or the role of the policy type it writes (one section per type since program 2h; a finality change is `CONFIG_ROLE`'s). Re-reads merged and snapshotted state right before sending.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails; a partially applied batch carries
   * `context.committedHashes`
   * @throws {@link CCTTxNotConfirmedError} if a transaction is not confirmed in time
   * @example
   * ```ts
   * const { transactions } = await sol.setPoolGroupChainPolicy({
   *   poolGroupId, remoteChainSelector: sepolia,
   *   section: { recordType: 'rateLimit', rateLimit: { outbound } },
   *   detachFromPoolGroupDefault: true,
   *   wallet,
   * })
   * ```
   * @see {@link EVMTokenManager.applyMultiTokenPoolConnectionPolicyConfigUpdates} (EVM)
   * @see {@link EVMTokenManager.applyMultiTokenPoolRemotePoolPolicyConfigUpdates} (EVM)
   * @see {@link EVMTokenManager.applyMultiTokenPoolRateLimitPolicyConfigUpdates} (EVM)
   * @see {@link EVMTokenManager.applyMultiTokenPoolFeePolicyConfigUpdates} (EVM)
   * @see {@link EVMTokenManager.applyMultiTokenPoolDestOverheadPolicyConfigUpdates} (EVM)
   */
  setPoolGroupChainPolicy(
    opts: ExecuteSetPoolGroupChainPolicyParams,
  ): Promise<ExecuteSetPoolGroupChainPolicyResult> {
    return POOL_GROUP_CHAIN_OPERATIONS.setPoolGroupChainPolicy.execute(this.chain, opts)
  }
  /**
   * Builds the unsigned `inherit_group_default` transactions: makes a class of a chain record
   * follow the group default again (copied now).
   * @remarks Not SECURITY (the record would take the default's CCVs without notice). Signer: `CONFIG_ROLE`, `POLICY_ROLE`, or the role of the policy type it writes (one section per type since program 2h; a finality change is `CONFIG_ROLE`'s). Each transaction lists
   * `requiredSigners` and carries its compute estimate.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @example
   * ```ts
   * const { transactions } = await sol.generateUnsignedInheritPoolGroupDefault({
   *   poolGroupId, remoteChainSelector: sepolia, recordType: 'fee',
   *   payer: vault,
   * })
   * ```
   */
  generateUnsignedInheritPoolGroupDefault(
    opts: GenerateInheritPoolGroupDefaultParams,
  ): Promise<GenerateInheritPoolGroupDefaultResult> {
    return POOL_GROUP_CHAIN_OPERATIONS.inheritPoolGroupDefault.generate(this.chain, opts)
  }
  /**
   * Signs and sends `inherit_group_default` with `opts.wallet` as payer and default authority:
   * makes a class of a chain record follow the group default again (copied now).
   * @remarks Not SECURITY (the record would take the default's CCVs without notice). Signer: `CONFIG_ROLE`, `POLICY_ROLE`, or the role of the policy type it writes (one section per type since program 2h; a finality change is `CONFIG_ROLE`'s). Re-reads merged and
   * snapshotted state right before sending.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails; a partially applied batch carries
   * `context.committedHashes`
   * @throws {@link CCTTxNotConfirmedError} if a transaction is not confirmed in time
   * @example
   * ```ts
   * const { transactions } = await sol.inheritPoolGroupDefault({
   *   poolGroupId, remoteChainSelector: sepolia, recordType: 'fee',
   *   wallet,
   * })
   * ```
   */
  inheritPoolGroupDefault(
    opts: ExecuteInheritPoolGroupDefaultParams,
  ): Promise<ExecuteInheritPoolGroupDefaultResult> {
    return POOL_GROUP_CHAIN_OPERATIONS.inheritPoolGroupDefault.execute(this.chain, opts)
  }
  /**
   * Builds the unsigned `set_group_default` transactions: writes one class of the group default,
   * merged, into every chain record that follows it.
   * @remarks Passes every chain record; near 24 chains it needs a chain-record lookup table. Remote
   * pools of the default are `0x` hex (no chain). Signer: `CONFIG_ROLE`, `POLICY_ROLE`, or the type roles of the fields it changes. Each transaction lists
   * `requiredSigners` and carries its compute estimate.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @example
   * ```ts
   * const { transactions } = await sol.generateUnsignedSetPoolGroupDefault({
   *   poolGroupId, section: { recordType: 'fee', finalityTransferFeeBps: 10 },
   *   payer: vault,
   * })
   * ```
   */
  generateUnsignedSetPoolGroupDefault(
    opts: GenerateSetPoolGroupDefaultParams,
  ): Promise<GenerateSetPoolGroupDefaultResult> {
    return POOL_GROUP_CHAIN_OPERATIONS.setPoolGroupDefault.generate(this.chain, opts)
  }
  /**
   * Signs and sends `set_group_default` with `opts.wallet` as payer and default authority: writes
   * one class of the group default, merged, into every chain record that follows it.
   * @remarks Passes every chain record; near 24 chains it needs a chain-record lookup table. Remote
   * pools of the default are `0x` hex (no chain). Signer: `CONFIG_ROLE`, `POLICY_ROLE`, or the type roles of the fields it changes. Re-reads merged and
   * snapshotted state right before sending.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails; a partially applied batch carries
   * `context.committedHashes`
   * @throws {@link CCTTxNotConfirmedError} if a transaction is not confirmed in time
   * @example
   * ```ts
   * const { transactions } = await sol.setPoolGroupDefault({
   *   poolGroupId, section: { recordType: 'fee', finalityTransferFeeBps: 10 },
   *   wallet,
   * })
   * ```
   */
  setPoolGroupDefault(
    opts: ExecuteSetPoolGroupDefaultParams,
  ): Promise<ExecuteSetPoolGroupDefaultResult> {
    return POOL_GROUP_CHAIN_OPERATIONS.setPoolGroupDefault.execute(this.chain, opts)
  }
  /**
   * Builds the unsigned `create_policy` transactions: creates a named policy at `nextPolicyId`.
   * @remarks The id is read now and sealed: two concurrent creators collide, and the loser fails
   * with "`nextPolicyId` moved; re-plan". Signer: `CONFIG_ROLE`, `POLICY_ROLE`, or the role of every policy type the record carries. Each transaction lists
   * `requiredSigners` and carries its compute estimate.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @example
   * ```ts
   * const { transactions } = await sol.generateUnsignedCreatePoolGroupPolicy({
   *   poolGroupId, recordTypes: ['fee', 'destOverhead'],
   *   payer: vault,
   * })
   * ```
   */
  generateUnsignedCreatePoolGroupPolicy(
    opts: GenerateCreatePoolGroupPolicyParams,
  ): Promise<GenerateCreatePoolGroupPolicyResult> {
    return POOL_GROUP_POLICY_OPERATIONS.createPoolGroupPolicy.generate(this.chain, opts)
  }
  /**
   * Signs and sends `create_policy` with `opts.wallet` as payer and default authority: creates a
   * named policy at `nextPolicyId`.
   * @remarks The id is read now and sealed: two concurrent creators collide, and the loser fails
   * with "`nextPolicyId` moved; re-plan". Signer: `CONFIG_ROLE`, `POLICY_ROLE`, or the role of every policy type the record carries. Re-reads merged and
   * snapshotted state right before sending.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails; a partially applied batch carries
   * `context.committedHashes`
   * @throws {@link CCTTxNotConfirmedError} if a transaction is not confirmed in time
   * @example
   * ```ts
   * const { transactions } = await sol.createPoolGroupPolicy({
   *   poolGroupId, recordTypes: ['fee', 'destOverhead'],
   *   wallet,
   * })
   * ```
   */
  createPoolGroupPolicy(
    opts: ExecuteCreatePoolGroupPolicyParams,
  ): Promise<ExecuteCreatePoolGroupPolicyResult> {
    return POOL_GROUP_POLICY_OPERATIONS.createPoolGroupPolicy.execute(this.chain, opts)
  }
  /**
   * Builds the unsigned `close_policy` transactions: closes a policy with no chain records.
   * @remarks Rent goes to the owner. Signer: `CONFIG_ROLE`, `POLICY_ROLE`, or the role of every policy type the record carries. Each transaction lists
   * `requiredSigners` and carries its compute estimate.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @example
   * ```ts
   * const { transactions } = await sol.generateUnsignedClosePoolGroupPolicy({
   *   poolGroupId, policyId: 0,
   *   payer: vault,
   * })
   * ```
   */
  generateUnsignedClosePoolGroupPolicy(
    opts: GenerateClosePoolGroupPolicyParams,
  ): Promise<GenerateClosePoolGroupPolicyResult> {
    return POOL_GROUP_POLICY_OPERATIONS.closePoolGroupPolicy.generate(this.chain, opts)
  }
  /**
   * Signs and sends `close_policy` with `opts.wallet` as payer and default authority: closes a
   * policy with no chain records.
   * @remarks Rent goes to the owner. Signer: `CONFIG_ROLE`, `POLICY_ROLE`, or the role of every policy type the record carries. Re-reads merged and snapshotted
   * state right before sending.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails; a partially applied batch carries
   * `context.committedHashes`
   * @throws {@link CCTTxNotConfirmedError} if a transaction is not confirmed in time
   * @example
   * ```ts
   * const { transactions } = await sol.closePoolGroupPolicy({
   *   poolGroupId, policyId: 0,
   *   wallet,
   * })
   * ```
   */
  closePoolGroupPolicy(
    opts: ExecuteClosePoolGroupPolicyParams,
  ): Promise<ExecuteClosePoolGroupPolicyResult> {
    return POOL_GROUP_POLICY_OPERATIONS.closePoolGroupPolicy.execute(this.chain, opts)
  }
  /**
   * Builds the unsigned `init_policy_chain_record` transactions: creates a policy chain record (a
   * copy of the policy default, following it).
   * @remarks The pool group must have the chain; a default FEE above the cap is refused. Signer: `CONFIG_ROLE`, `POLICY_ROLE`, or the role of every policy type the record carries. Each transaction lists `requiredSigners` and carries its compute
   * estimate.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @example
   * ```ts
   * const { transactions } = await sol.generateUnsignedInitPoolGroupPolicyChainRecord({
   *   poolGroupId, policyId: 0, remoteChainSelector: sepolia,
   *   payer: vault,
   * })
   * ```
   */
  generateUnsignedInitPoolGroupPolicyChainRecord(
    opts: GenerateInitPoolGroupPolicyChainRecordParams,
  ): Promise<GenerateInitPoolGroupPolicyChainRecordResult> {
    return POOL_GROUP_POLICY_OPERATIONS.initPoolGroupPolicyChainRecord.generate(this.chain, opts)
  }
  /**
   * Signs and sends `init_policy_chain_record` with `opts.wallet` as payer and default authority:
   * creates a policy chain record (a copy of the policy default, following it).
   * @remarks The pool group must have the chain; a default FEE above the cap is refused. Signer: `CONFIG_ROLE`, `POLICY_ROLE`, or the role of every policy type the record carries. Re-reads merged and snapshotted state right before sending.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails; a partially applied batch carries
   * `context.committedHashes`
   * @throws {@link CCTTxNotConfirmedError} if a transaction is not confirmed in time
   * @example
   * ```ts
   * const { transactions } = await sol.initPoolGroupPolicyChainRecord({
   *   poolGroupId, policyId: 0, remoteChainSelector: sepolia,
   *   wallet,
   * })
   * ```
   */
  initPoolGroupPolicyChainRecord(
    opts: ExecuteInitPoolGroupPolicyChainRecordParams,
  ): Promise<ExecuteInitPoolGroupPolicyChainRecordResult> {
    return POOL_GROUP_POLICY_OPERATIONS.initPoolGroupPolicyChainRecord.execute(this.chain, opts)
  }
  /**
   * Builds the unsigned `close_policy_chain_record` transactions: closes a policy chain record no
   * lane references.
   * @remarks Rent goes to the owner. Signer: `CONFIG_ROLE`, `POLICY_ROLE`, or the role of every policy type the record carries. Each transaction lists
   * `requiredSigners` and carries its compute estimate.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @example
   * ```ts
   * const { transactions } = await sol.generateUnsignedClosePoolGroupPolicyChainRecord({
   *   poolGroupId, policyId: 0, remoteChainSelector: sepolia,
   *   payer: vault,
   * })
   * ```
   */
  generateUnsignedClosePoolGroupPolicyChainRecord(
    opts: GenerateClosePoolGroupPolicyChainRecordParams,
  ): Promise<GenerateClosePoolGroupPolicyChainRecordResult> {
    return POOL_GROUP_POLICY_OPERATIONS.closePoolGroupPolicyChainRecord.generate(this.chain, opts)
  }
  /**
   * Signs and sends `close_policy_chain_record` with `opts.wallet` as payer and default authority:
   * closes a policy chain record no lane references.
   * @remarks Rent goes to the owner. Signer: `CONFIG_ROLE`, `POLICY_ROLE`, or the role of every policy type the record carries. Re-reads merged and snapshotted
   * state right before sending.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails; a partially applied batch carries
   * `context.committedHashes`
   * @throws {@link CCTTxNotConfirmedError} if a transaction is not confirmed in time
   * @example
   * ```ts
   * const { transactions } = await sol.closePoolGroupPolicyChainRecord({
   *   poolGroupId, policyId: 0, remoteChainSelector: sepolia,
   *   wallet,
   * })
   * ```
   */
  closePoolGroupPolicyChainRecord(
    opts: ExecuteClosePoolGroupPolicyChainRecordParams,
  ): Promise<ExecuteClosePoolGroupPolicyChainRecordResult> {
    return POOL_GROUP_POLICY_OPERATIONS.closePoolGroupPolicyChainRecord.execute(this.chain, opts)
  }
  /**
   * Builds the unsigned `edit_policy_chain_record` transactions: writes one class of a policy chain
   * record, merged.
   * @remarks The policy must carry the class; detaching from the policy default is explicit
   * (`detachFromPolicyDefault`). A RATE_LIMIT write judges only the lanes it loosens. Signer: `CONFIG_ROLE`, `POLICY_ROLE`, or the type roles of the fields it changes. Each transaction lists `requiredSigners` and carries its compute estimate.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @example
   * ```ts
   * const { transactions } = await sol.generateUnsignedEditPoolGroupPolicyChainRecord({
   *   poolGroupId, policyId: 0, remoteChainSelector: sepolia,
   *   section: { recordType: 'fee', finalityTransferFeeBps: 20 },
   *   detachFromPolicyDefault: true,
   *   payer: vault,
   * })
   * ```
   * @see {@link EVMTokenManager.generateUnsignedApplyMultiTokenPoolConnectionPolicyConfigUpdates} (EVM)
   * @see {@link EVMTokenManager.generateUnsignedApplyMultiTokenPoolRemotePoolPolicyConfigUpdates} (EVM)
   * @see {@link EVMTokenManager.generateUnsignedApplyMultiTokenPoolRateLimitPolicyConfigUpdates} (EVM)
   * @see {@link EVMTokenManager.generateUnsignedApplyMultiTokenPoolFeePolicyConfigUpdates} (EVM)
   * @see {@link EVMTokenManager.generateUnsignedApplyMultiTokenPoolDestOverheadPolicyConfigUpdates} (EVM)
   */
  generateUnsignedEditPoolGroupPolicyChainRecord(
    opts: GenerateEditPoolGroupPolicyChainRecordParams,
  ): Promise<GenerateEditPoolGroupPolicyChainRecordResult> {
    return POOL_GROUP_POLICY_OPERATIONS.editPoolGroupPolicyChainRecord.generate(this.chain, opts)
  }
  /**
   * Signs and sends `edit_policy_chain_record` with `opts.wallet` as payer and default authority:
   * writes one class of a policy chain record, merged.
   * @remarks The policy must carry the class; detaching from the policy default is explicit
   * (`detachFromPolicyDefault`). A RATE_LIMIT write judges only the lanes it loosens. Signer: `CONFIG_ROLE`, `POLICY_ROLE`, or the type roles of the fields it changes. Re-reads merged and snapshotted state right before sending.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails; a partially applied batch carries
   * `context.committedHashes`
   * @throws {@link CCTTxNotConfirmedError} if a transaction is not confirmed in time
   * @example
   * ```ts
   * const { transactions } = await sol.editPoolGroupPolicyChainRecord({
   *   poolGroupId, policyId: 0, remoteChainSelector: sepolia,
   *   section: { recordType: 'fee', finalityTransferFeeBps: 20 },
   *   detachFromPolicyDefault: true,
   *   wallet,
   * })
   * ```
   * @see {@link EVMTokenManager.applyMultiTokenPoolConnectionPolicyConfigUpdates} (EVM)
   * @see {@link EVMTokenManager.applyMultiTokenPoolRemotePoolPolicyConfigUpdates} (EVM)
   * @see {@link EVMTokenManager.applyMultiTokenPoolRateLimitPolicyConfigUpdates} (EVM)
   * @see {@link EVMTokenManager.applyMultiTokenPoolFeePolicyConfigUpdates} (EVM)
   * @see {@link EVMTokenManager.applyMultiTokenPoolDestOverheadPolicyConfigUpdates} (EVM)
   */
  editPoolGroupPolicyChainRecord(
    opts: ExecuteEditPoolGroupPolicyChainRecordParams,
  ): Promise<ExecuteEditPoolGroupPolicyChainRecordResult> {
    return POOL_GROUP_POLICY_OPERATIONS.editPoolGroupPolicyChainRecord.execute(this.chain, opts)
  }
  /**
   * Builds the unsigned `set_policy_default` transactions: writes one class of a policy default,
   * merged, into every chain record of the policy that follows it.
   * @remarks Passes every chain record of the policy. Signer: `CONFIG_ROLE`, `POLICY_ROLE`, or the type roles of the fields it changes. Each transaction
   * lists `requiredSigners` and carries its compute estimate.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @example
   * ```ts
   * const { transactions } = await sol.generateUnsignedSetPoolGroupPolicyDefault({
   *   poolGroupId, policyId: 0, section: { recordType: 'fee', finalityTransferFeeBps: 20 },
   *   payer: vault,
   * })
   * ```
   */
  generateUnsignedSetPoolGroupPolicyDefault(
    opts: GenerateSetPoolGroupPolicyDefaultParams,
  ): Promise<GenerateSetPoolGroupPolicyDefaultResult> {
    return POOL_GROUP_POLICY_OPERATIONS.setPoolGroupPolicyDefault.generate(this.chain, opts)
  }
  /**
   * Signs and sends `set_policy_default` with `opts.wallet` as payer and default authority: writes
   * one class of a policy default, merged, into every chain record of the policy that follows it.
   * @remarks Passes every chain record of the policy. Signer: `CONFIG_ROLE`, `POLICY_ROLE`, or the type roles of the fields it changes. Re-reads merged and
   * snapshotted state right before sending.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails; a partially applied batch carries
   * `context.committedHashes`
   * @throws {@link CCTTxNotConfirmedError} if a transaction is not confirmed in time
   * @example
   * ```ts
   * const { transactions } = await sol.setPoolGroupPolicyDefault({
   *   poolGroupId, policyId: 0, section: { recordType: 'fee', finalityTransferFeeBps: 20 },
   *   wallet,
   * })
   * ```
   */
  setPoolGroupPolicyDefault(
    opts: ExecuteSetPoolGroupPolicyDefaultParams,
  ): Promise<ExecuteSetPoolGroupPolicyDefaultResult> {
    return POOL_GROUP_POLICY_OPERATIONS.setPoolGroupPolicyDefault.execute(this.chain, opts)
  }
  /**
   * Builds the unsigned `assign_lane_policies` transactions: assigns lanes' classes to inline, the
   * group default or named policies.
   * @remarks Refuses a pool group whose owner is not `expectedOwner`, when given; the
   * result echoes the owner, the CONNECTION writers and pools (`poolGroupTrust`). Lanes go as many per instruction as one transaction fits. Signer: `CONFIG_ROLE`, `TOKEN_MANAGER_ROLE`, or the role of every policy type whose source changes (`REMOTE_POOL_ROLE` for a trust record change; `CONFIG_ROLE` or `TOKEN_MANAGER_ROLE` when the lane's effective finality changes); no lane owner signs. Every lane must be at tail revision 1 (run the migration first); a RemotePool from a record trusts only that record's pools, while an inline RemotePool trusts the lane's own pools and its `trustedPoolsSource` record. A RATE_LIMIT source switch never refills the buckets (they keep what they hold, capped at the new capacity): a bucket that comes out below its new capacity is logged as a warning with what it holds and when it is full; refill it by writing the inline limits (`setPoolGroupMemberLaneInline`) or, on a record, `resetPoolGroupLaneBuckets`. Each transaction lists `requiredSigners` and
   * carries its compute estimate.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @example
   * ```ts
   * const { transactions } = await sol.generateUnsignedAssignPoolGroupLanePolicies({
   *   poolGroupId, remoteChainSelector: sepolia, tokenAddresses: [mint],
   *   typeSource: { connection: { kind: 'default' }, remotePool: { kind: 'default' },
   *     fee: { kind: 'policy', policyId: 0 }, destOverhead: { kind: 'policy', policyId: 0 },
   *     rateLimit: { kind: 'default' }, security: { kind: 'inline' } },
   *   payer: vault,
   * })
   * ```
   * @see {@link EVMTokenManager.generateUnsignedApplyMultiTokenPoolTokenPolicyUpdates} (EVM)
   */
  generateUnsignedAssignPoolGroupLanePolicies(
    opts: GenerateAssignPoolGroupLanePoliciesParams,
  ): Promise<GenerateAssignPoolGroupLanePoliciesResult> {
    return POOL_GROUP_POLICY_OPERATIONS.assignPoolGroupLanePolicies.generate(this.chain, opts)
  }
  /**
   * Signs and sends `assign_lane_policies` with `opts.wallet` as payer and default authority:
   * assigns lanes' classes to inline, the group default or named policies.
   * @remarks Refuses a pool group whose owner is not `expectedOwner`, when given; the
   * result echoes the owner, the CONNECTION writers and pools (`poolGroupTrust`). Lanes go as many per instruction as one transaction fits. Signer: `CONFIG_ROLE`, `TOKEN_MANAGER_ROLE`, or the role of every policy type whose source changes (`REMOTE_POOL_ROLE` for a trust record change; `CONFIG_ROLE` or `TOKEN_MANAGER_ROLE` when the lane's effective finality changes); no lane owner signs. Every lane must be at tail revision 1 (run the migration first); a RemotePool from a record trusts only that record's pools, while an inline RemotePool trusts the lane's own pools and its `trustedPoolsSource` record. A RATE_LIMIT source switch never refills the buckets (they keep what they hold, capped at the new capacity): a bucket that comes out below its new capacity is logged as a warning with what it holds and when it is full; refill it by writing the inline limits (`setPoolGroupMemberLaneInline`) or, on a record, `resetPoolGroupLaneBuckets`. Re-reads merged and snapshotted state right
   * before sending.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails; a partially applied batch carries
   * `context.committedHashes`
   * @throws {@link CCTTxNotConfirmedError} if a transaction is not confirmed in time
   * @example
   * ```ts
   * const { transactions } = await sol.assignPoolGroupLanePolicies({
   *   poolGroupId, remoteChainSelector: sepolia, tokenAddresses: [mint],
   *   typeSource: { connection: { kind: 'default' }, remotePool: { kind: 'default' },
   *     fee: { kind: 'policy', policyId: 0 }, destOverhead: { kind: 'policy', policyId: 0 },
   *     rateLimit: { kind: 'default' }, security: { kind: 'inline' } },
   *   wallet,
   * })
   * ```
   * @see {@link EVMTokenManager.applyMultiTokenPoolTokenPolicyUpdates} (EVM)
   */
  assignPoolGroupLanePolicies(
    opts: ExecuteAssignPoolGroupLanePoliciesParams,
  ): Promise<ExecuteAssignPoolGroupLanePoliciesResult> {
    return POOL_GROUP_POLICY_OPERATIONS.assignPoolGroupLanePolicies.execute(this.chain, opts)
  }
  /**
   * Builds the unsigned `reset_lane_buckets` transactions: refills lanes' buckets to the capacities
   * of the record they take RATE_LIMIT from.
   * @remarks The only refill on such lanes (F7). Each lane must take RATE_LIMIT from the target
   * (`policyId`, or the group default). Signer: `CONFIG_ROLE`, `POLICY_ROLE` or `RATE_LIMIT_ROLE`. Each transaction lists `requiredSigners` and carries its compute estimate.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @example
   * ```ts
   * const { transactions } = await sol.generateUnsignedResetPoolGroupLaneBuckets({
   *   poolGroupId, remoteChainSelector: sepolia, tokenAddresses: [mint],
   *   payer: vault,
   * })
   * ```
   */
  generateUnsignedResetPoolGroupLaneBuckets(
    opts: GenerateResetPoolGroupLaneBucketsParams,
  ): Promise<GenerateResetPoolGroupLaneBucketsResult> {
    return POOL_GROUP_POLICY_OPERATIONS.resetPoolGroupLaneBuckets.generate(this.chain, opts)
  }
  /**
   * Signs and sends `reset_lane_buckets` with `opts.wallet` as payer and default authority: refills
   * lanes' buckets to the capacities of the record they take RATE_LIMIT from.
   * @remarks The only refill on such lanes (F7). Each lane must take RATE_LIMIT from the target
   * (`policyId`, or the group default). Signer: `CONFIG_ROLE`, `POLICY_ROLE` or `RATE_LIMIT_ROLE`. Re-reads merged and snapshotted state right before sending.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails; a partially applied batch carries
   * `context.committedHashes`
   * @throws {@link CCTTxNotConfirmedError} if a transaction is not confirmed in time
   * @example
   * ```ts
   * const { transactions } = await sol.resetPoolGroupLaneBuckets({
   *   poolGroupId, remoteChainSelector: sepolia, tokenAddresses: [mint],
   *   wallet,
   * })
   * ```
   */
  resetPoolGroupLaneBuckets(
    opts: ExecuteResetPoolGroupLaneBucketsParams,
  ): Promise<ExecuteResetPoolGroupLaneBucketsResult> {
    return POOL_GROUP_POLICY_OPERATIONS.resetPoolGroupLaneBuckets.execute(this.chain, opts)
  }
  /**
   * Builds the unsigned `set_policy_rate_limit_bucket` transaction: one bucket of a RATE_LIMIT
   * default or record, the other buckets kept.
   * @remarks Signer: `CONFIG_ROLE`, `POLICY_ROLE` or `RATE_LIMIT_ROLE`. A default write (no
   * `remoteChainSelector`) passes every chain record of the target and reaches those that follow
   * the default; a record write detaches a record that follows its default (pass
   * `detachFromDefault`). A bucket whose config changes is refilled on each lane; an unchanged one
   * is kept (program 2h). Allowed on targets whose decimals are not bound. The guard judges only
   * the lanes the write loosens. Each transaction lists `requiredSigners` and carries its compute
   * estimate.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate, the target does not exist, does not carry RATE_LIMIT or is version 1
   * (`migratePoolGroupRecords` first), or a guard refuses
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @example
   * ```ts
   * const { transactions } = await sol.generateUnsignedSetPoolGroupPolicyRateLimitBucket({
   *   poolGroupId, remoteChainSelector: sepolia, direction: 'outbound', fastFinality: false,
   *   config: { enabled: true, capacity: 1_000_000n, rate: 100n }, detachFromDefault: true,
   *   payer: vault,
   * })
   * ```
   * @see {@link EVMTokenManager.generateUnsignedApplyMultiTokenPoolRateLimitPolicyBucketUpdates} (EVM)
   */
  generateUnsignedSetPoolGroupPolicyRateLimitBucket(
    opts: GenerateSetPoolGroupPolicyRateLimitBucketParams,
  ): Promise<GenerateSetPoolGroupPolicyRateLimitBucketResult> {
    return POOL_GROUP_POLICY_OPERATIONS.setPoolGroupPolicyRateLimitBucket.generate(this.chain, opts)
  }
  /**
   * Signs and sends `set_policy_rate_limit_bucket` with `opts.wallet` as payer and default
   * authority: one bucket of a RATE_LIMIT default or record, the other buckets kept.
   * @remarks Signer: `CONFIG_ROLE`, `POLICY_ROLE` or `RATE_LIMIT_ROLE`. A bucket whose config
   * changes is refilled on each lane; an unchanged one is kept. A record write on a record that
   * follows its default needs `detachFromDefault`. Re-reads merged and snapshotted state right
   * before sending.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate, the target does not exist, does not carry RATE_LIMIT or is version 1, or a
   * guard refuses
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails
   * @throws {@link CCTTxNotConfirmedError} if a transaction is not confirmed in time
   * @example
   * ```ts
   * const { transactions } = await sol.setPoolGroupPolicyRateLimitBucket({
   *   poolGroupId, policyId: 0, direction: 'inbound', fastFinality: true,
   *   config: { enabled: true, capacity: 1_000_000n, rate: 100n },
   *   wallet,
   * })
   * ```
   * @see {@link EVMTokenManager.applyMultiTokenPoolRateLimitPolicyBucketUpdates} (EVM)
   */
  setPoolGroupPolicyRateLimitBucket(
    opts: ExecuteSetPoolGroupPolicyRateLimitBucketParams,
  ): Promise<ExecuteSetPoolGroupPolicyRateLimitBucketResult> {
    return POOL_GROUP_POLICY_OPERATIONS.setPoolGroupPolicyRateLimitBucket.execute(this.chain, opts)
  }

  // Pool groups (S4: pauses, CCVs, hooks) and lookup-table freezing
  /**
   * Builds the unsigned `set_group_pause` transactions: sets or clears the pool group pause.
   * @remarks Passes every chain record. Clearing a flag makes lanes live, so the op runs the lane
   * check on every lane it makes live (needs `getChain`, no attestations) and refuses an error
   * finding; `goingLive` and `findings` are returned. A lift that re-opens admission (members
   * admitted on a chain whose driven lanes run again) needs those pairs in
   * `acknowledgeLiveAdmission`. Signer: the owner or `PAUSER_ROLE` to set, the owner or `UNPAUSER_ROLE` to clear. Each transaction lists `requiredSigners` and carries its compute estimate.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @example
   * ```ts
   * const { transactions } = await sol.generateUnsignedSetPoolGroupPause({
   *   poolGroupId, paused: true,
   *   payer: vault,
   * })
   * ```
   * @see {@link EVMTokenManager.generateUnsignedPauseMultiTokenPoolGlobally} (EVM)
   * @see {@link EVMTokenManager.generateUnsignedUnpauseMultiTokenPoolGlobally} (EVM)
   */
  generateUnsignedSetPoolGroupPause(
    opts: GenerateSetPoolGroupPauseParams,
  ): Promise<GenerateSetPoolGroupPauseResult> {
    return POOL_GROUP_PAUSE_OPERATIONS.setPoolGroupPause.generate(this.chain, opts)
  }
  /**
   * Signs and sends `set_group_pause` with `opts.wallet` as payer and default authority: sets or
   * clears the pool group pause.
   * @remarks Passes every chain record. Clearing a flag makes lanes live, so the op runs the lane
   * check on every lane it makes live (needs `getChain`, no attestations) and refuses an error
   * finding; `goingLive` and `findings` are returned. Re-reads merged and snapshotted state right
   * before sending.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails; a partially applied batch carries
   * `context.committedHashes`
   * @throws {@link CCTTxNotConfirmedError} if a transaction is not confirmed in time
   * @example
   * ```ts
   * const { transactions } = await sol.setPoolGroupPause({
   *   poolGroupId, paused: true,
   *   wallet,
   * })
   * ```
   * @see {@link EVMTokenManager.pauseMultiTokenPoolGlobally} (EVM)
   * @see {@link EVMTokenManager.unpauseMultiTokenPoolGlobally} (EVM)
   */
  setPoolGroupPause(opts: ExecuteSetPoolGroupPauseParams): Promise<ExecuteSetPoolGroupPauseResult> {
    return POOL_GROUP_PAUSE_OPERATIONS.setPoolGroupPause.execute(this.chain, opts)
  }
  /**
   * Builds the unsigned `set_group_chain_pause` transactions: sets one or both direction flags of a
   * chain record; an omitted direction keeps its flag.
   * @remarks The instruction writes both directions: with `executor: 'squads-v4'` give both
   * (an omitted one is refused), and run `checkMultiTokenPoolSnapshot` before executing, which reports a
   * flag set by someone else meanwhile. Clearing a flag makes lanes live, so the op runs the lane check on every lane
   * it makes live (needs `getChain`, no attestations) and refuses an error finding; `goingLive` and
   * `findings` are returned. Signer: the owner or `PAUSER_ROLE` to set, the owner or `UNPAUSER_ROLE` to clear. Each
   * transaction lists `requiredSigners` and carries its compute estimate.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved (with the `'squads-v4'`
   * executor every written field must be given explicitly instead of merged)
   * @example
   * ```ts
   * const { transactions } = await sol.generateUnsignedSetPoolGroupChainPause({
   *   poolGroupId, remoteChainSelector, pausedOutbound: true,
   *   payer: vault,
   * })
   * ```
   * @see {@link EVMTokenManager.generateUnsignedPauseMultiTokenPoolChains} (EVM)
   * @see {@link EVMTokenManager.generateUnsignedUnpauseMultiTokenPoolChains} (EVM)
   */
  generateUnsignedSetPoolGroupChainPause(
    opts: GenerateSetPoolGroupChainPauseParams,
  ): Promise<GenerateSetPoolGroupChainPauseResult> {
    return POOL_GROUP_PAUSE_OPERATIONS.setPoolGroupChainPause.generate(this.chain, opts)
  }
  /**
   * Signs and sends `set_group_chain_pause` with `opts.wallet` as payer and default authority: sets
   * one or both direction flags of a chain record; an omitted direction keeps its flag.
   * @remarks The instruction writes both directions: with `executor: 'squads-v4'` give both
   * (an omitted one is refused), and run `checkMultiTokenPoolSnapshot` before executing, which reports a
   * flag set by someone else meanwhile. Clearing a flag makes lanes live, so the op runs the lane check on every lane
   * it makes live (needs `getChain`, no attestations) and refuses an error finding; `goingLive` and
   * `findings` are returned. Re-reads merged and snapshotted state right before sending.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved (with the `'squads-v4'`
   * executor every written field must be given explicitly instead of merged)
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails; a partially applied batch carries
   * `context.committedHashes`
   * @throws {@link CCTTxNotConfirmedError} if a transaction is not confirmed in time
   * @example
   * ```ts
   * const { transactions } = await sol.setPoolGroupChainPause({
   *   poolGroupId, remoteChainSelector, pausedOutbound: true,
   *   wallet,
   * })
   * ```
   * @see {@link EVMTokenManager.pauseMultiTokenPoolChains} (EVM)
   * @see {@link EVMTokenManager.unpauseMultiTokenPoolChains} (EVM)
   */
  setPoolGroupChainPause(
    opts: ExecuteSetPoolGroupChainPauseParams,
  ): Promise<ExecuteSetPoolGroupChainPauseResult> {
    return POOL_GROUP_PAUSE_OPERATIONS.setPoolGroupChainPause.execute(this.chain, opts)
  }
  /**
   * Builds the unsigned `set_lane_pause` transactions: sets a mint's lane pause flags on some
   * chains; omitted directions keep their flag.
   * @remarks Clearing a flag makes lanes live, so the op runs the lane check on every lane it makes
   * live (needs `getChain`, no attestations) and refuses an error finding; `goingLive` and
   * `findings` are returned. Signer: the owner or `PAUSER_ROLE` to set, the owner or `UNPAUSER_ROLE` to clear (not the lane's pool owner). Each transaction lists
   * `requiredSigners` and carries its compute estimate.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved (with the `'squads-v4'`
   * executor every written field must be given explicitly instead of merged)
   * @example
   * ```ts
   * const { transactions } = await sol.generateUnsignedSetPoolGroupLanePause({
   *   poolGroupId, tokenAddress: mint, remoteChainSelectors: [sepolia], pausedOutbound: true,
   *   payer: vault,
   * })
   * ```
   * @see {@link EVMTokenManager.generateUnsignedStopMultiTokenPoolLanes} (EVM)
   * @see {@link EVMTokenManager.generateUnsignedLiftMultiTokenPoolLaneStops} (EVM)
   */
  generateUnsignedSetPoolGroupLanePause(
    opts: GenerateSetPoolGroupLanePauseParams,
  ): Promise<GenerateSetPoolGroupLanePauseResult> {
    return POOL_GROUP_PAUSE_OPERATIONS.setPoolGroupLanePause.generate(this.chain, opts)
  }
  /**
   * Signs and sends `set_lane_pause` with `opts.wallet` as payer and default authority: sets a
   * mint's lane pause flags on some chains; omitted directions keep their flag.
   * @remarks Clearing a flag makes lanes live, so the op runs the lane check on every lane it makes
   * live (needs `getChain`, no attestations) and refuses an error finding; `goingLive` and
   * `findings` are returned. Re-reads merged and snapshotted state right before sending.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved (with the `'squads-v4'`
   * executor every written field must be given explicitly instead of merged)
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails; a partially applied batch carries
   * `context.committedHashes`
   * @throws {@link CCTTxNotConfirmedError} if a transaction is not confirmed in time
   * @example
   * ```ts
   * const { transactions } = await sol.setPoolGroupLanePause({
   *   poolGroupId, tokenAddress: mint, remoteChainSelectors: [sepolia], pausedOutbound: true,
   *   wallet,
   * })
   * ```
   * @see {@link EVMTokenManager.stopMultiTokenPoolLanes} (EVM)
   * @see {@link EVMTokenManager.liftMultiTokenPoolLaneStops} (EVM)
   */
  setPoolGroupLanePause(
    opts: ExecuteSetPoolGroupLanePauseParams,
  ): Promise<ExecuteSetPoolGroupLanePauseResult> {
    return POOL_GROUP_PAUSE_OPERATIONS.setPoolGroupLanePause.execute(this.chain, opts)
  }
  /**
   * Builds the unsigned `set_token_pause` transactions: sets or clears the token-wide pause of
   * mints in the pool group, per direction (an omitted direction is not written). The pause lives
   * in a tail of each mint's pool `State`; transfers check it on the mint's lanes linked to this
   * pool group only, and fee quotes ignore it.
   * @remarks A mint needs a relationship with the pool group: its membership or a linked lane (the
   * op finds them), else its token owner co-signs (`tokenOwner`). The `State` holds one pool group's
   * pause: taking it from another pool group that pauses the mint needs the token owner too.
   * Clearing a direction makes lanes live, so the op runs the lane check on the mints' linked lanes
   * (needs `getChain`) and refuses an error finding. Signer: the owner or `PAUSER_ROLE` to set, the
   * owner or `UNPAUSER_ROLE` to clear; `authority` pays the rent of a new tail. Each transaction
   * lists `requiredSigners`.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate, a mint has no pool `State` or needs a co-signing token owner, or a guard
   * refuses the state; `reason` names the fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded, or a mint's `State` carries
   * bytes no tail explains (`InvalidStateLayout`)
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @example
   * ```ts
   * const { transactions } = await sol.generateUnsignedSetPoolGroupTokenPause({
   *   poolGroupId, tokenAddresses: [mint], pausedOutbound: true, pausedInbound: true,
   *   payer: vault,
   * })
   * ```
   * @see {@link EVMTokenManager.generateUnsignedPauseMultiTokenPoolTokens} (EVM)
   * @see {@link EVMTokenManager.generateUnsignedUnpauseMultiTokenPoolTokens} (EVM)
   */
  generateUnsignedSetPoolGroupTokenPause(
    opts: GenerateSetPoolGroupTokenPauseParams,
  ): Promise<GenerateSetPoolGroupTokenPauseResult> {
    return POOL_GROUP_TOKEN_PAUSE_OPERATIONS.setPoolGroupTokenPause.generate(this.chain, opts)
  }
  /**
   * Signs and sends `set_token_pause` with `opts.wallet` as payer and default authority: sets or
   * clears the token-wide pause of mints in the pool group, per direction.
   * @remarks As {@link SolanaTokenManager.generateUnsignedSetPoolGroupTokenPause}; a mint that needs
   * its token owner's signature can be paused here only when the wallet is that owner (pass
   * `tokenOwner` as the wallet's address), else build it unsigned and have the owner co-sign.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate, a mint has no pool `State` or needs a co-signing token owner, or a guard
   * refuses the state; `reason` names the fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded, or a mint's `State` carries
   * bytes no tail explains (`InvalidStateLayout`)
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails; a partially applied batch carries
   * `context.committedHashes`
   * @throws {@link CCTTxNotConfirmedError} if a transaction is not confirmed in time
   * @example
   * ```ts
   * const { transactions } = await sol.setPoolGroupTokenPause({
   *   poolGroupId, tokenAddresses: [mint], pausedOutbound: false, wallet,
   * })
   * ```
   * @see {@link EVMTokenManager.pauseMultiTokenPoolTokens} (EVM)
   * @see {@link EVMTokenManager.unpauseMultiTokenPoolTokens} (EVM)
   */
  setPoolGroupTokenPause(
    opts: ExecuteSetPoolGroupTokenPauseParams,
  ): Promise<ExecuteSetPoolGroupTokenPauseResult> {
    return POOL_GROUP_TOKEN_PAUSE_OPERATIONS.setPoolGroupTokenPause.execute(this.chain, opts)
  }
  /**
   * Builds the unsigned `migrate_records` transactions: migrates the pool group's version-1 chain records and named policies (with their records) to the 2h format (version 2) in place.
   * @remarks Permissionless: the payer signs and pays nothing (no account grows). One transaction per target that still holds a version-1 account; version-2 records are skipped, so a target someone else migrated builds nothing. The 2h writers refuse version-1 records (`RecordNotMigrated`), except the pause writers. Each transaction lists `requiredSigners`.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate, or a guard refuses the state; `reason` names the fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @example
   * ```ts
   * const { transactions } = await sol.generateUnsignedMigratePoolGroupRecords({ poolGroupId, payer: crank })
   * ```
   */
  generateUnsignedMigratePoolGroupRecords(
    opts: GenerateMigratePoolGroupRecordsParams,
  ): Promise<GenerateMigratePoolGroupRecordsResult> {
    return POOL_GROUP_MIGRATION_OPERATIONS.migratePoolGroupRecords.generate(this.chain, opts)
  }
  /**
   * Signs and sends `migrate_records` with `opts.wallet` as payer and default authority: migrates the pool group's version-1 chain records and named policies (with their records) to the 2h format (version 2) in place.
   * @remarks As {@link SolanaTokenManager.generateUnsignedMigratePoolGroupRecords}.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate, or a guard refuses the state; `reason` names the fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails; a partially applied batch carries
   * `context.committedHashes`
   * @throws {@link CCTTxNotConfirmedError} if a transaction is not confirmed in time
   * @example
   * ```ts
   * const { transactions } = await sol.migratePoolGroupRecords({ poolGroupId, wallet })
   * ```
   */
  migratePoolGroupRecords(
    opts: ExecuteMigratePoolGroupRecordsParams,
  ): Promise<ExecuteMigratePoolGroupRecordsResult> {
    return POOL_GROUP_MIGRATION_OPERATIONS.migratePoolGroupRecords.execute(this.chain, opts)
  }
  /**
   * Builds the unsigned `migrate_lanes` transactions: converts linked revision-0 lanes of one chain to the 2h lane tail (revision 1), keeping their receive outcomes and send format.
   * @remarks Permissionless; the payer pays the lanes' growth (about 6,960 lamports per lane, 250,560 per copied EVM pool). Each batch passes exactly the named records its lanes use. `conversions` lists each lane's case (`convert_lane_2h`, confirmed by `LaneMigrated2h` on landing). Lanes the program would refuse, and lanes that would fail closed once converted (an enabled fee missing or without gas, G5), are left at revision 0 with a warning and a follow-up (`skipped`), unless listed exactly in `acknowledgeFailClosedLanes`. Run `initPoolGroupLaneFtfBuckets` and `resetPoolGroupLaneBuckets` first for lanes with RATE_LIMIT from a record (else their FTF transfers fail closed once converted), and never while a binding session of the group is open. Each transaction lists `requiredSigners`.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate, or a guard refuses the state; `reason` names the fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @example
   * ```ts
   * const { transactions } = await sol.generateUnsignedMigratePoolGroupLanes({ poolGroupId, remoteChainSelector, payer: crank })
   * ```
   */
  generateUnsignedMigratePoolGroupLanes(
    opts: GenerateMigratePoolGroupLanesParams,
  ): Promise<GenerateMigratePoolGroupLanesResult> {
    return POOL_GROUP_MIGRATION_OPERATIONS.migratePoolGroupLanes.generate(this.chain, opts)
  }
  /**
   * Signs and sends `migrate_lanes` with `opts.wallet` as payer and default authority: converts linked revision-0 lanes of one chain to the 2h lane tail (revision 1), keeping their receive outcomes and send format.
   * @remarks As {@link SolanaTokenManager.generateUnsignedMigratePoolGroupLanes}.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate, or a guard refuses the state; `reason` names the fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails; a partially applied batch carries
   * `context.committedHashes`
   * @throws {@link CCTTxNotConfirmedError} if a transaction is not confirmed in time
   * @example
   * ```ts
   * const { transactions } = await sol.migratePoolGroupLanes({ poolGroupId, remoteChainSelector, wallet })
   * ```
   */
  migratePoolGroupLanes(
    opts: ExecuteMigratePoolGroupLanesParams,
  ): Promise<ExecuteMigratePoolGroupLanesResult> {
    return POOL_GROUP_MIGRATION_OPERATIONS.migratePoolGroupLanes.execute(this.chain, opts)
  }
  /**
   * Builds the unsigned `init_lane_ftf_buckets` transactions: gives linked lanes whose RATE_LIMIT comes from a record their group-governed FTF override (the G1 repair).
   * @remarks Permissionless; the payer donates the rent (the override belongs to the lane). A missing override is created empty; a standard one is taken over and emptied (`lanes[].action`); a governed one is skipped. The follow-up `resetPoolGroupLaneBuckets` (by source) refills the new buckets. Each transaction lists `requiredSigners`.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate, or a guard refuses the state; `reason` names the fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @example
   * ```ts
   * const { transactions } = await sol.generateUnsignedInitPoolGroupLaneFtfBuckets({ poolGroupId, remoteChainSelector, payer: crank })
   * ```
   */
  generateUnsignedInitPoolGroupLaneFtfBuckets(
    opts: GenerateInitPoolGroupLaneFtfBucketsParams,
  ): Promise<GenerateInitPoolGroupLaneFtfBucketsResult> {
    return POOL_GROUP_MIGRATION_OPERATIONS.initPoolGroupLaneFtfBuckets.generate(this.chain, opts)
  }
  /**
   * Signs and sends `init_lane_ftf_buckets` with `opts.wallet` as payer and default authority: gives linked lanes whose RATE_LIMIT comes from a record their group-governed FTF override (the G1 repair).
   * @remarks As {@link SolanaTokenManager.generateUnsignedInitPoolGroupLaneFtfBuckets}.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate, or a guard refuses the state; `reason` names the fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails; a partially applied batch carries
   * `context.committedHashes`
   * @throws {@link CCTTxNotConfirmedError} if a transaction is not confirmed in time
   * @example
   * ```ts
   * const { transactions } = await sol.initPoolGroupLaneFtfBuckets({ poolGroupId, remoteChainSelector, wallet })
   * ```
   */
  initPoolGroupLaneFtfBuckets(
    opts: ExecuteInitPoolGroupLaneFtfBucketsParams,
  ): Promise<ExecuteInitPoolGroupLaneFtfBucketsResult> {
    return POOL_GROUP_MIGRATION_OPERATIONS.initPoolGroupLaneFtfBuckets.execute(this.chain, opts)
  }
  /**
   * Builds the unsigned `stamp_lane_rate_limits` transactions: the 2i post-upgrade crank that stamps linked lanes written under 2h with the rate limits they apply (`RATE_LIMIT_SYNCED`), so a later record edit refills them on next use as on EVM.
   * @remarks Permissionless; needs a 2i pool program. Stamped lanes are skipped; revision-0 lanes are left out (`notMigrated`, with a `migratePoolGroupLanes` follow-up). Each instruction passes the lanes' source records (migrated: run `migratePoolGroupRecords` first on a 2g-era group) and carries at most 19 lanes. Run it before any older client's `reset_lane_buckets`. Each transaction lists `requiredSigners`.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), a named lane is
   * not linked to the group, or a source record is missing or not migrated; `reason` names the fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program is not at 2i (feature
   * `parity2i` missing)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @example
   * ```ts
   * const { transactions } = await sol.generateUnsignedStampPoolGroupLaneRateLimits({ poolGroupId, remoteChainSelector, payer: crank })
   * ```
   */
  generateUnsignedStampPoolGroupLaneRateLimits(
    opts: GenerateStampPoolGroupLaneRateLimitsParams,
  ): Promise<GenerateStampPoolGroupLaneRateLimitsResult> {
    return POOL_GROUP_MIGRATION_OPERATIONS.stampPoolGroupLaneRateLimits.generate(this.chain, opts)
  }
  /**
   * Signs and sends `stamp_lane_rate_limits` with `opts.wallet` as payer: stamps 2h-written linked lanes with the rate limits they apply (the 2i crank).
   * @remarks As {@link SolanaTokenManager.generateUnsignedStampPoolGroupLaneRateLimits}.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), or a guard
   * refuses the state; `reason` names the fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program is not at 2i
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails; a partially applied batch carries
   * `context.committedHashes`
   * @throws {@link CCTTxNotConfirmedError} if a transaction is not confirmed in time
   * @example
   * ```ts
   * const { transactions } = await sol.stampPoolGroupLaneRateLimits({ poolGroupId, remoteChainSelector, wallet })
   * ```
   */
  stampPoolGroupLaneRateLimits(
    opts: ExecuteStampPoolGroupLaneRateLimitsParams,
  ): Promise<ExecuteStampPoolGroupLaneRateLimitsResult> {
    return POOL_GROUP_MIGRATION_OPERATIONS.stampPoolGroupLaneRateLimits.execute(this.chain, opts)
  }
  /**
   * Builds the unsigned `group_exit(FileNotice)`: the token owner files an exit notice against a pause of the pool group that covers its token (2i P-G a1).
   * @remarks Needs a 2i pool program. After 7 days the notice lets the owner's unlink, opt-out close and leave pass the pause, for 7 days; the clock is immune to unpausing. Signer: the token's pool owner, who pays the notice. Pass `remoteChainSelector` when a chain or lane pause covers the token. Each transaction lists `requiredSigners`.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate, or a guard refuses the state; `reason` names the fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program is not at 2i (feature
   * `parity2i` missing)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @example
   * ```ts
   * const { transactions } = await sol.generateUnsignedFilePoolGroupExitNotice({ poolGroupId, tokenAddress: mint, payer })
   * ```
   */
  generateUnsignedFilePoolGroupExitNotice(
    opts: GenerateFilePoolGroupExitNoticeParams,
  ): Promise<GenerateFilePoolGroupExitNoticeResult> {
    return POOL_GROUP_EXIT_OPERATIONS.filePoolGroupExitNotice.generate(this.chain, opts)
  }
  /**
   * Signs and sends `group_exit(FileNotice)`: the token owner files an exit notice against a pause of the pool group that covers its token (2i P-G a1).
   * @remarks As {@link SolanaTokenManager.generateUnsignedFilePoolGroupExitNotice}.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), or a guard
   * refuses the state; `reason` names the fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program is not at 2i
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails; a partially applied batch carries
   * `context.committedHashes`
   * @throws {@link CCTTxNotConfirmedError} if a transaction is not confirmed in time
   * @example
   * ```ts
   * const { transactions } = await sol.filePoolGroupExitNotice({ poolGroupId, tokenAddress: mint, wallet })
   * ```
   */
  filePoolGroupExitNotice(
    opts: ExecuteFilePoolGroupExitNoticeParams,
  ): Promise<ExecuteFilePoolGroupExitNoticeResult> {
    return POOL_GROUP_EXIT_OPERATIONS.filePoolGroupExitNotice.execute(this.chain, opts)
  }
  /**
   * Builds the unsigned `group_exit(CloseNotice)`: closes an exit notice; the rent returns to the filer (2i P-G a1).
   * @remarks Needs a 2i pool program. The token owner closes it at any time; anyone once it expired. Each transaction lists `requiredSigners`.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate, or a guard refuses the state; `reason` names the fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program is not at 2i (feature
   * `parity2i` missing)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @example
   * ```ts
   * const { transactions } = await sol.generateUnsignedClosePoolGroupExitNotice({ poolGroupId, tokenAddress: mint, payer })
   * ```
   */
  generateUnsignedClosePoolGroupExitNotice(
    opts: GenerateClosePoolGroupExitNoticeParams,
  ): Promise<GenerateClosePoolGroupExitNoticeResult> {
    return POOL_GROUP_EXIT_OPERATIONS.closePoolGroupExitNotice.generate(this.chain, opts)
  }
  /**
   * Signs and sends `group_exit(CloseNotice)`: closes an exit notice; the rent returns to the filer (2i P-G a1).
   * @remarks As {@link SolanaTokenManager.generateUnsignedClosePoolGroupExitNotice}.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), or a guard
   * refuses the state; `reason` names the fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program is not at 2i
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails; a partially applied batch carries
   * `context.committedHashes`
   * @throws {@link CCTTxNotConfirmedError} if a transaction is not confirmed in time
   * @example
   * ```ts
   * const { transactions } = await sol.closePoolGroupExitNotice({ poolGroupId, tokenAddress: mint, wallet })
   * ```
   */
  closePoolGroupExitNotice(
    opts: ExecuteClosePoolGroupExitNoticeParams,
  ): Promise<ExecuteClosePoolGroupExitNoticeResult> {
    return POOL_GROUP_EXIT_OPERATIONS.closePoolGroupExitNotice.execute(this.chain, opts)
  }
  /**
   * Builds the unsigned `group_exit(ReleaseLeftSlot)`: the token owner frees the slot of a group its token left (2i P-G a2).
   * @remarks Needs a 2i pool program. `poolGroupAddress` / `poolGroupId` name the old group. Refused before the release delay, or while a lane of the token is still linked to the old group; every chain of the old group is proved by the token's lane PDA. Signer: the token's pool owner. Each transaction lists `requiredSigners`.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate, or a guard refuses the state; `reason` names the fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program is not at 2i (feature
   * `parity2i` missing)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @example
   * ```ts
   * const { transactions } = await sol.generateUnsignedReleasePoolGroupLeftSlot({ poolGroupId, tokenAddress: mint, payer })
   * ```
   */
  generateUnsignedReleasePoolGroupLeftSlot(
    opts: GenerateReleasePoolGroupLeftSlotParams,
  ): Promise<GenerateReleasePoolGroupLeftSlotResult> {
    return POOL_GROUP_EXIT_OPERATIONS.releasePoolGroupLeftSlot.generate(this.chain, opts)
  }
  /**
   * Signs and sends `group_exit(ReleaseLeftSlot)`: the token owner frees the slot of a group its token left (2i P-G a2).
   * @remarks As {@link SolanaTokenManager.generateUnsignedReleasePoolGroupLeftSlot}.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), or a guard
   * refuses the state; `reason` names the fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program is not at 2i
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails; a partially applied batch carries
   * `context.committedHashes`
   * @throws {@link CCTTxNotConfirmedError} if a transaction is not confirmed in time
   * @example
   * ```ts
   * const { transactions } = await sol.releasePoolGroupLeftSlot({ poolGroupId, tokenAddress: mint, wallet })
   * ```
   */
  releasePoolGroupLeftSlot(
    opts: ExecuteReleasePoolGroupLeftSlotParams,
  ): Promise<ExecuteReleasePoolGroupLeftSlotResult> {
    return POOL_GROUP_EXIT_OPERATIONS.releasePoolGroupLeftSlot.execute(this.chain, opts)
  }
  /**
   * Builds the unsigned `group_exit(SweepFeeClaim)`: drains a former pool group's fee claim on a token's fee vault to the group's fee recipient, or its fee escrow when the recipient's account is frozen or memo-required (2i-g R13, permissionless).
   * @remarks Needs a 2i-g pool program. `poolGroupAddress` / `poolGroupId` name the claim's group. An entry that cannot move now (a gated vault or mint, a destination that cannot receive, no recipient) stays owed and is reported in `entries`, never refused; `settled` says whether the claim closes. Signer: anyone (`authority`). Each transaction lists `requiredSigners`.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate, or the state refuses it; `reason` names the fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program is not at 2i-g (feature
   * `parity2iG` missing)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @example
   * ```ts
   * const { transactions } = await sol.generateUnsignedSweepPoolGroupFeeClaim({ poolGroupId, tokenAddress: mint, payer })
   * ```
   */
  generateUnsignedSweepPoolGroupFeeClaim(
    opts: GenerateSweepPoolGroupFeeClaimParams,
  ): Promise<GenerateSweepPoolGroupFeeClaimResult> {
    return POOL_GROUP_FEE_CLAIM_OPERATIONS.sweepPoolGroupFeeClaim.generate(this.chain, opts)
  }
  /**
   * Signs and sends `group_exit(SweepFeeClaim)`: drains a former pool group's fee claim on a token's fee vault to the group's fee recipient, or its fee escrow when the recipient's account is frozen or memo-required (2i-g R13, permissionless).
   * @remarks As {@link SolanaTokenManager.generateUnsignedSweepPoolGroupFeeClaim}.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), or the state
   * refuses it; `reason` names the fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program is not at 2i-g
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails
   * @throws {@link CCTTxNotConfirmedError} if a transaction is not confirmed in time
   * @example
   * ```ts
   * const { transactions } = await sol.sweepPoolGroupFeeClaim({ poolGroupId, tokenAddress: mint, wallet })
   * ```
   */
  sweepPoolGroupFeeClaim(
    opts: ExecuteSweepPoolGroupFeeClaimParams,
  ): Promise<ExecuteSweepPoolGroupFeeClaimResult> {
    return POOL_GROUP_FEE_CLAIM_OPERATIONS.sweepPoolGroupFeeClaim.execute(this.chain, opts)
  }
  /**
   * Builds the unsigned `group_exit(ReleaseFeeClaim)`: releases a former pool group's fee claim on a token's fee vault: the owed fees become the token owner's (2i-g R14).
   * @remarks Needs a 2i-g pool program. `poolGroupAddress` / `poolGroupId` name the claim's group. Signer: a FEE_COLLECTOR_ROLE holder of that group. Each transaction lists `requiredSigners`.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate, or the state refuses it; `reason` names the fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program is not at 2i-g (feature
   * `parity2iG` missing)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @example
   * ```ts
   * const { transactions } = await sol.generateUnsignedReleasePoolGroupFeeClaim({ poolGroupId, tokenAddress: mint, payer })
   * ```
   */
  generateUnsignedReleasePoolGroupFeeClaim(
    opts: GenerateReleasePoolGroupFeeClaimParams,
  ): Promise<GenerateReleasePoolGroupFeeClaimResult> {
    return POOL_GROUP_FEE_CLAIM_OPERATIONS.releasePoolGroupFeeClaim.generate(this.chain, opts)
  }
  /**
   * Signs and sends `group_exit(ReleaseFeeClaim)`: releases a former pool group's fee claim on a token's fee vault: the owed fees become the token owner's (2i-g R14).
   * @remarks As {@link SolanaTokenManager.generateUnsignedReleasePoolGroupFeeClaim}.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), or the state
   * refuses it; `reason` names the fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program is not at 2i-g
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails
   * @throws {@link CCTTxNotConfirmedError} if a transaction is not confirmed in time
   * @example
   * ```ts
   * const { transactions } = await sol.releasePoolGroupFeeClaim({ poolGroupId, tokenAddress: mint, wallet })
   * ```
   */
  releasePoolGroupFeeClaim(
    opts: ExecuteReleasePoolGroupFeeClaimParams,
  ): Promise<ExecuteReleasePoolGroupFeeClaimResult> {
    return POOL_GROUP_FEE_CLAIM_OPERATIONS.releasePoolGroupFeeClaim.execute(this.chain, opts)
  }
  /**
   * Builds the unsigned `group_exit(WithdrawFeeEscrow)`: withdraws owed fees the pool group's fee escrow holds in one fee token to any recipient (2i-g R14a).
   * @remarks Needs a 2i-g pool program. The recipient's token account is created first if missing. Signer: a FEE_COLLECTOR_ROLE holder of the group. Each transaction lists `requiredSigners`.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate, or the state refuses it; `reason` names the fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program is not at 2i-g (feature
   * `parity2iG` missing)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @example
   * ```ts
   * const { transactions } = await sol.generateUnsignedWithdrawPoolGroupFeeEscrow({ poolGroupId, feeTokenAddress, recipient, payer })
   * ```
   */
  generateUnsignedWithdrawPoolGroupFeeEscrow(
    opts: GenerateWithdrawPoolGroupFeeEscrowParams,
  ): Promise<GenerateWithdrawPoolGroupFeeEscrowResult> {
    return POOL_GROUP_FEE_CLAIM_OPERATIONS.withdrawPoolGroupFeeEscrow.generate(this.chain, opts)
  }
  /**
   * Signs and sends `group_exit(WithdrawFeeEscrow)`: withdraws owed fees the pool group's fee escrow holds in one fee token to any recipient (2i-g R14a).
   * @remarks As {@link SolanaTokenManager.generateUnsignedWithdrawPoolGroupFeeEscrow}.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), or the state
   * refuses it; `reason` names the fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program is not at 2i-g
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails
   * @throws {@link CCTTxNotConfirmedError} if a transaction is not confirmed in time
   * @example
   * ```ts
   * const { transactions } = await sol.withdrawPoolGroupFeeEscrow({ poolGroupId, feeTokenAddress, recipient, wallet })
   * ```
   */
  withdrawPoolGroupFeeEscrow(
    opts: ExecuteWithdrawPoolGroupFeeEscrowParams,
  ): Promise<ExecuteWithdrawPoolGroupFeeEscrowResult> {
    return POOL_GROUP_FEE_CLAIM_OPERATIONS.withdrawPoolGroupFeeEscrow.execute(this.chain, opts)
  }
  /**
   * Builds the unsigned `set_group_providers`: sets the pool group's remote-token source or UID factory (2i P-H a11, a17).
   * @remarks Needs a 2i pool program. The source takes CONNECTION's policy gate; the factory CONFIG or TOKEN_MANAGER and rewrites every chain record (linked lanes not yet proved then fail closed: `provePoolGroupLaneUid`). The authority pays a new `ProviderConfig`. Each transaction lists `requiredSigners`.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate, or a guard refuses the state; `reason` names the fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program is not at 2i (feature
   * `parity2i` missing)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @example
   * ```ts
   * const { transactions } = await sol.generateUnsignedSetPoolGroupProviders({ poolGroupId, remoteTokenSource: { kind: 'memberUniform' }, payer })
   * ```
   * @see {@link EVMTokenManager.generateUnsignedApplyMultiTokenPoolRemoteTokenAddressProviderUpdates} (EVM; shape differs)
   */
  generateUnsignedSetPoolGroupProviders(
    opts: GenerateSetPoolGroupProvidersParams,
  ): Promise<GenerateSetPoolGroupProvidersResult> {
    return POOL_GROUP_PROVIDER_OPERATIONS.setPoolGroupProviders.generate(this.chain, opts)
  }
  /**
   * Signs and sends `set_group_providers`: sets the pool group's remote-token source or UID factory (2i P-H a11, a17).
   * @remarks As {@link SolanaTokenManager.generateUnsignedSetPoolGroupProviders}.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), or a guard
   * refuses the state; `reason` names the fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program is not at 2i
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails; a partially applied batch carries
   * `context.committedHashes`
   * @throws {@link CCTTxNotConfirmedError} if a transaction is not confirmed in time
   * @example
   * ```ts
   * const { transactions } = await sol.setPoolGroupProviders({ poolGroupId, remoteTokenSource: { kind: 'memberUniform' }, wallet })
   * ```
   * @see {@link EVMTokenManager.applyMultiTokenPoolRemoteTokenAddressProviderUpdates} (EVM; shape differs)
   */
  setPoolGroupProviders(
    opts: ExecuteSetPoolGroupProvidersParams,
  ): Promise<ExecuteSetPoolGroupProvidersResult> {
    return POOL_GROUP_PROVIDER_OPERATIONS.setPoolGroupProviders.execute(this.chain, opts)
  }
  /**
   * Builds the unsigned `group_fence`: creates the pool group's `GroupSync`, enables the fence (one way), sets the paged writes' grace, or abandons an open paged session (2i b2).
   * @remarks Needs a 2i pool program with b2. Signer: the pool group owner (it pays the `GroupSync`). `createSync`: from then on every linked lane's transfer carries the `GroupSync` (a program sender at 64 locks breaks there); wait one inbound execution window before `enable`; add the `GroupSync` to the record lookup table. `enable` is one way: pause, cutover and cap become O(1) writes and group-wide copy writes are paged, up to 256 chains. `abandonSession`: unstamped records keep their values; re-Begin each abandoned type (the follow-ups) before a per-chain write on a named follower. Each transaction lists `requiredSigners`.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate, or a guard refuses the state; `reason` names the fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program is not at the needed stage
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @example
   * ```ts
   * const { transactions, warnings } = await sol.generateUnsignedSetPoolGroupFence({ poolGroupId, action: 'createSync', payer })
   * ```
   */
  generateUnsignedSetPoolGroupFence(
    opts: GenerateSetPoolGroupFenceParams,
  ): Promise<GenerateSetPoolGroupFenceResult> {
    return POOL_GROUP_FENCE_OPERATIONS.setPoolGroupFence.generate(this.chain, opts)
  }
  /**
   * Signs and sends `group_fence`: creates the pool group's `GroupSync`, enables the fence (one way), sets the paged writes' grace, or abandons an open paged session (2i b2).
   * @remarks As {@link SolanaTokenManager.generateUnsignedSetPoolGroupFence}.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), or a guard
   * refuses the state; `reason` names the fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program is not at the needed stage
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails; a partially applied batch carries
   * `context.committedHashes`
   * @throws {@link CCTTxNotConfirmedError} if a transaction is not confirmed in time
   * @example
   * ```ts
   * const { transactions } = await sol.setPoolGroupFence({ poolGroupId, action: 'enable', wallet })
   * ```
   */
  setPoolGroupFence(opts: ExecuteSetPoolGroupFenceParams): Promise<ExecuteSetPoolGroupFenceResult> {
    return POOL_GROUP_FENCE_OPERATIONS.setPoolGroupFence.execute(this.chain, opts)
  }
  /**
   * Builds the unsigned `sync_group_records` pages: stamps the records a fenced pool group's open paged sessions have not reached (2i b2).
   * @remarks Permissionless: the payer signs. Up to 56 records per page with the group's record lookup table (`budget.lookupTableAddresses`), about 25 without; page every session before its effective time and watch `GroupSyncCompleted` (signed path: `completed`); a record the program rejects stays unstamped (`rejectedRecords`). Each transaction lists `requiredSigners`.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate, or a guard refuses the state; `reason` names the fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program is not at the needed stage
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @example
   * ```ts
   * const { transactions, sessions } = await sol.generateUnsignedSyncPoolGroupRecords({ poolGroupId, payer })
   * ```
   */
  generateUnsignedSyncPoolGroupRecords(
    opts: GenerateSyncPoolGroupRecordsParams,
  ): Promise<GenerateSyncPoolGroupRecordsResult> {
    return POOL_GROUP_FENCE_OPERATIONS.syncPoolGroupRecords.generate(this.chain, opts)
  }
  /**
   * Signs and sends `sync_group_records` pages: stamps the records a fenced pool group's open paged sessions have not reached (2i b2).
   * @remarks As {@link SolanaTokenManager.generateUnsignedSyncPoolGroupRecords}.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), or a guard
   * refuses the state; `reason` names the fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program is not at the needed stage
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails; a partially applied batch carries
   * `context.committedHashes`
   * @throws {@link CCTTxNotConfirmedError} if a transaction is not confirmed in time
   * @example
   * ```ts
   * const { completed } = await sol.syncPoolGroupRecords({ poolGroupId, wallet })
   * ```
   */
  syncPoolGroupRecords(
    opts: ExecuteSyncPoolGroupRecordsParams,
  ): Promise<ExecuteSyncPoolGroupRecordsResult> {
    return POOL_GROUP_FENCE_OPERATIONS.syncPoolGroupRecords.execute(this.chain, opts)
  }
  /**
   * Builds the unsigned `sync_member_ccvs`: copies a SECURITY source into its members' mint-level CCV sections and moves their eligible lanes onto it (2i b3a).
   * @remarks Needs a 2i pool program with b3a. Permissionless: the payer signs and pays any `State` growth; a shrinking section refunds the pool owner. Run it after each CCV schedule on the source, before it activates (it re-flags eligible lanes taken off since); `lanesOff` lanes go back to their own lane copy, synced first in the same transaction. On a fenced group an owed record is paged first in the same transaction. Batches fit 64 locks, 1,232 bytes and the program heap; a refused batch is split. Each transaction lists `requiredSigners`.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate, or a guard refuses the state; `reason` names the fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program is not at the needed stage
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @example
   * ```ts
   * const { transactions } = await sol.generateUnsignedSyncPoolGroupMemberCCVs({ poolGroupId, payer })
   * ```
   */
  generateUnsignedSyncPoolGroupMemberCCVs(
    opts: GenerateSyncPoolGroupMemberCCVsParams,
  ): Promise<GenerateSyncPoolGroupMemberCCVsResult> {
    return POOL_GROUP_MEMBER_CCV_OPERATIONS.syncPoolGroupMemberCCVs.generate(this.chain, opts)
  }
  /**
   * Signs and sends `sync_member_ccvs`: copies a SECURITY source into its members' mint-level CCV sections and moves their eligible lanes onto it (2i b3a).
   * @remarks As {@link SolanaTokenManager.generateUnsignedSyncPoolGroupMemberCCVs}.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), or a guard
   * refuses the state; `reason` names the fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program is not at the needed stage
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails; a partially applied batch carries
   * `context.committedHashes`
   * @throws {@link CCTTxNotConfirmedError} if a transaction is not confirmed in time
   * @example
   * ```ts
   * const { reflagged } = await sol.syncPoolGroupMemberCCVs({ poolGroupId, policyId: 2, wallet })
   * ```
   */
  syncPoolGroupMemberCCVs(
    opts: ExecuteSyncPoolGroupMemberCCVsParams,
  ): Promise<ExecuteSyncPoolGroupMemberCCVsResult> {
    return POOL_GROUP_MEMBER_CCV_OPERATIONS.syncPoolGroupMemberCCVs.execute(this.chain, opts)
  }
  /**
   * Builds the unsigned `prove_lane_uid`: proves a linked lane's UID against the pool group's factory (2i P-H a17).
   * @remarks Permissionless; needs a 2i pool program and a factory on the group, and a UID on the lane. Each transaction lists `requiredSigners`.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), or the lane is
   * not linked, has no UID or the group has no factory; `reason` names the fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program is not at 2i (feature
   * `parity2i` missing)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @example
   * ```ts
   * const { transactions } = await sol.generateUnsignedProvePoolGroupLaneUid({ poolGroupId, tokenAddress: mint, remoteChainSelector, payer })
   * ```
   */
  generateUnsignedProvePoolGroupLaneUid(
    opts: GenerateProvePoolGroupLaneUidParams,
  ): Promise<GenerateProvePoolGroupLaneUidResult> {
    return POOL_GROUP_PROVIDER_OPERATIONS.provePoolGroupLaneUid.generate(this.chain, opts)
  }
  /**
   * Signs and sends `prove_lane_uid`: proves a linked lane's UID against the pool group's factory (2i P-H a17).
   * @remarks As {@link SolanaTokenManager.generateUnsignedProvePoolGroupLaneUid}.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), or a guard
   * refuses the state; `reason` names the fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program is not at 2i
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails; a partially applied batch carries
   * `context.committedHashes`
   * @throws {@link CCTTxNotConfirmedError} if a transaction is not confirmed in time
   * @example
   * ```ts
   * const { transactions } = await sol.provePoolGroupLaneUid({ poolGroupId, tokenAddress: mint, remoteChainSelector, wallet })
   * ```
   */
  provePoolGroupLaneUid(
    opts: ExecuteProvePoolGroupLaneUidParams,
  ): Promise<ExecuteProvePoolGroupLaneUidResult> {
    return POOL_GROUP_PROVIDER_OPERATIONS.provePoolGroupLaneUid.execute(this.chain, opts)
  }
  /**
   * Builds the unsigned `set_policy_remote_pool_entry`: adds or removes a chain record's trusted remote pool beyond its 8 inline ones (2i P-L a15).
   * @remarks Needs a 2i pool program. Long format only. Signer: a `REMOTE_POOL_ROLE` policy-gate holder; adding pays the entry. Each transaction lists `requiredSigners`.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate, or a guard refuses the state; `reason` names the fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program is not at 2i (feature
   * `parity2i` missing)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @example
   * ```ts
   * const { transactions } = await sol.generateUnsignedSetPoolGroupPolicyRemotePoolEntry({ poolGroupId, remoteChainSelector, remotePoolAddress, add: true, payer })
   * ```
   * @see {@link EVMTokenManager.generateUnsignedApplyMultiTokenPoolRemotePoolPolicyConfigUpdates} (EVM)
   */
  generateUnsignedSetPoolGroupPolicyRemotePoolEntry(
    opts: GenerateSetPoolGroupPolicyRemotePoolEntryParams,
  ): Promise<GenerateSetPoolGroupPolicyRemotePoolEntryResult> {
    return POOL_GROUP_RECORD_OPERATIONS.setPoolGroupPolicyRemotePoolEntry.generate(this.chain, opts)
  }
  /**
   * Signs and sends `set_policy_remote_pool_entry`: adds or removes a chain record's trusted remote pool beyond its 8 inline ones (2i P-L a15).
   * @remarks As {@link SolanaTokenManager.generateUnsignedSetPoolGroupPolicyRemotePoolEntry}.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), or a guard
   * refuses the state; `reason` names the fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program is not at 2i
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails; a partially applied batch carries
   * `context.committedHashes`
   * @throws {@link CCTTxNotConfirmedError} if a transaction is not confirmed in time
   * @example
   * ```ts
   * const { transactions } = await sol.setPoolGroupPolicyRemotePoolEntry({ poolGroupId, remoteChainSelector, remotePoolAddress, add: true, wallet })
   * ```
   * @see {@link EVMTokenManager.applyMultiTokenPoolRemotePoolPolicyConfigUpdates} (EVM)
   */
  setPoolGroupPolicyRemotePoolEntry(
    opts: ExecuteSetPoolGroupPolicyRemotePoolEntryParams,
  ): Promise<ExecuteSetPoolGroupPolicyRemotePoolEntryResult> {
    return POOL_GROUP_RECORD_OPERATIONS.setPoolGroupPolicyRemotePoolEntry.execute(this.chain, opts)
  }
  /**
   * Builds the unsigned `set_send_budget`: sets a chain record's send-budget mode, or the owner's recount of its wide lanes (2i P-L §8A).
   * @remarks Needs a 2i pool program. A mode takes SECURITY's policy gate; a recount the owner. Close or remove a WIDE record only after setting it NARROW. Each transaction lists `requiredSigners`.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate, or a guard refuses the state; `reason` names the fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program is not at 2i (feature
   * `parity2i` missing)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @example
   * ```ts
   * const { transactions } = await sol.generateUnsignedSetPoolGroupSendBudget({ poolGroupId, remoteChainSelector, mode: 'wide', payer })
   * ```
   */
  generateUnsignedSetPoolGroupSendBudget(
    opts: GenerateSetPoolGroupSendBudgetParams,
  ): Promise<GenerateSetPoolGroupSendBudgetResult> {
    return POOL_GROUP_RECORD_OPERATIONS.setPoolGroupSendBudget.generate(this.chain, opts)
  }
  /**
   * Signs and sends `set_send_budget`: sets a chain record's send-budget mode, or the owner's recount of its wide lanes (2i P-L §8A).
   * @remarks As {@link SolanaTokenManager.generateUnsignedSetPoolGroupSendBudget}.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), or a guard
   * refuses the state; `reason` names the fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program is not at 2i
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails; a partially applied batch carries
   * `context.committedHashes`
   * @throws {@link CCTTxNotConfirmedError} if a transaction is not confirmed in time
   * @example
   * ```ts
   * const { transactions } = await sol.setPoolGroupSendBudget({ poolGroupId, remoteChainSelector, mode: 'wide', wallet })
   * ```
   */
  setPoolGroupSendBudget(
    opts: ExecuteSetPoolGroupSendBudgetParams,
  ): Promise<ExecuteSetPoolGroupSendBudgetResult> {
    return POOL_GROUP_RECORD_OPERATIONS.setPoolGroupSendBudget.execute(this.chain, opts)
  }
  /**
   * Builds the unsigned `assign_member_policies`: assigns one policy type of a batch of members to a named policy or to the group's own records (2i b1, EVM `applyTokenPolicyUpdates` per token), then resyncs their lanes.
   * @remarks Needs a 2i pool program with b1. Signer: `CONFIG_ROLE`, `TOKEN_MANAGER_ROLE` or the type's role; CONNECTION needs `CONFIG_ROLE` or `TOKEN_MANAGER_ROLE`. The members must share their current source. Each transaction resyncs its members' lanes right after the assignment where it fits; lanes left stale are reported (`LANE_ASSIGNMENT_STALE`). Members per transaction: ⌊(64 − 8 − records − grants) / 2⌋, the records (CONNECTION subset proof, SECURITY under a notice) in a lookup table. Each transaction lists `requiredSigners`.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate, or a guard refuses the state; `reason` names the fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program is before b1 (feature
   * `parity2iB1` missing)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @example
   * ```ts
   * const { transactions } = await sol.generateUnsignedAssignPoolGroupMemberPolicies({ poolGroupId, policyType: 'connection', policyId: 3, tokenAddresses: [mint], payer })
   * ```
   * @see {@link EVMTokenManager.generateUnsignedApplyMultiTokenPoolTokenPolicyUpdates} (EVM; shape differs)
   */
  generateUnsignedAssignPoolGroupMemberPolicies(
    opts: GenerateAssignPoolGroupMemberPoliciesParams,
  ): Promise<GenerateAssignPoolGroupMemberPoliciesResult> {
    return POOL_GROUP_MEMBER_POLICY_OPERATIONS.assignPoolGroupMemberPolicies.generate(
      this.chain,
      opts,
    )
  }
  /**
   * Signs and sends `assign_member_policies`: assigns one policy type of a batch of members to a named policy or to the group's own records (2i b1, EVM `applyTokenPolicyUpdates` per token), then resyncs their lanes.
   * @remarks As {@link SolanaTokenManager.generateUnsignedAssignPoolGroupMemberPolicies}.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), or a guard
   * refuses the state; `reason` names the fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program is before b1
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails; a partially applied batch carries
   * `context.committedHashes`
   * @throws {@link CCTTxNotConfirmedError} if a transaction is not confirmed in time
   * @example
   * ```ts
   * const { transactions } = await sol.assignPoolGroupMemberPolicies({ poolGroupId, policyType: 'connection', policyId: 3, tokenAddresses: [mint], wallet })
   * ```
   * @see {@link EVMTokenManager.applyMultiTokenPoolTokenPolicyUpdates} (EVM; shape differs)
   */
  assignPoolGroupMemberPolicies(
    opts: ExecuteAssignPoolGroupMemberPoliciesParams,
  ): Promise<ExecuteAssignPoolGroupMemberPoliciesResult> {
    return POOL_GROUP_MEMBER_POLICY_OPERATIONS.assignPoolGroupMemberPolicies.execute(
      this.chain,
      opts,
    )
  }
  /**
   * Builds the unsigned `assign_lane_policies` with `follow_member`: resyncs members' lanes to their current policy assignment (2i b1, permissionless).
   * @remarks Needs a 2i pool program with b1. Permissionless: the payer signs and pays any growth. One instruction per chain; lanes whose record is missing are reported (`LANE_ASSIGNMENT_STALE`), not resynced. Each transaction lists `requiredSigners`.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), or a guard refuses the state; `reason` names the fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program is before b1 (feature
   * `parity2iB1` missing)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @example
   * ```ts
   * const { transactions } = await sol.generateUnsignedResyncPoolGroupMemberLanes({ poolGroupId, tokenAddresses: [mint], payer })
   * ```
   */
  generateUnsignedResyncPoolGroupMemberLanes(
    opts: GenerateResyncPoolGroupMemberLanesParams,
  ): Promise<GenerateResyncPoolGroupMemberLanesResult> {
    return POOL_GROUP_MEMBER_POLICY_OPERATIONS.resyncPoolGroupMemberLanes.generate(this.chain, opts)
  }
  /**
   * Signs and sends `assign_lane_policies` with `follow_member`: resyncs members' lanes to their current policy assignment (2i b1, permissionless).
   * @remarks As {@link SolanaTokenManager.generateUnsignedResyncPoolGroupMemberLanes}.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), or a guard
   * refuses the state; `reason` names the fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program is before b1
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails; a partially applied batch carries
   * `context.committedHashes`
   * @throws {@link CCTTxNotConfirmedError} if a transaction is not confirmed in time
   * @example
   * ```ts
   * const { transactions } = await sol.resyncPoolGroupMemberLanes({ poolGroupId, tokenAddresses: [mint], wallet })
   * ```
   */
  resyncPoolGroupMemberLanes(
    opts: ExecuteResyncPoolGroupMemberLanesParams,
  ): Promise<ExecuteResyncPoolGroupMemberLanesResult> {
    return POOL_GROUP_MEMBER_POLICY_OPERATIONS.resyncPoolGroupMemberLanes.execute(this.chain, opts)
  }
  /**
   * Builds the unsigned `set_group_chain_lanes` with `policy_id`: sets the lane mode, driven pause and subset of a named connection policy's chain record (2i b1, EVM `applySubsetTokenUpdates` per policy).
   * @remarks Needs a 2i pool program with b1. Signer: `CONFIG_ROLE`, `POLICY_ROLE` or `CONNECTION_ROLE` for lane changes; a pause role for the pause. An added member must be assigned this connection policy (`TokenNotInPolicy`); a removed one is passed so its subset count stays exact. Enabling from `'off'` starts paused. Each transaction lists `requiredSigners`.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate, or a guard refuses the state; `reason` names the fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program is before b1 (feature
   * `parity2iB1` missing)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @example
   * ```ts
   * const { transactions } = await sol.generateUnsignedSetPoolGroupPolicyChainLanes({ poolGroupId, policyId: 3, remoteChainSelector, laneMode: 'subset', addTokens: [mint], payer })
   * ```
   * @see {@link EVMTokenManager.generateUnsignedApplyMultiTokenPoolSubsetTokenUpdates} (EVM; shape differs)
   */
  generateUnsignedSetPoolGroupPolicyChainLanes(
    opts: GenerateSetPoolGroupPolicyChainLanesParams,
  ): Promise<GenerateSetPoolGroupPolicyChainLanesResult> {
    return POOL_GROUP_MEMBER_POLICY_OPERATIONS.setPoolGroupPolicyChainLanes.generate(
      this.chain,
      opts,
    )
  }
  /**
   * Signs and sends `set_group_chain_lanes` with `policy_id`: sets the lane mode, driven pause and subset of a named connection policy's chain record (2i b1, EVM `applySubsetTokenUpdates` per policy).
   * @remarks As {@link SolanaTokenManager.generateUnsignedSetPoolGroupPolicyChainLanes}.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), or a guard
   * refuses the state; `reason` names the fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program is before b1
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails; a partially applied batch carries
   * `context.committedHashes`
   * @throws {@link CCTTxNotConfirmedError} if a transaction is not confirmed in time
   * @example
   * ```ts
   * const { transactions } = await sol.setPoolGroupPolicyChainLanes({ poolGroupId, policyId: 3, remoteChainSelector, laneMode: 'subset', addTokens: [mint], wallet })
   * ```
   * @see {@link EVMTokenManager.applyMultiTokenPoolSubsetTokenUpdates} (EVM; shape differs)
   */
  setPoolGroupPolicyChainLanes(
    opts: ExecuteSetPoolGroupPolicyChainLanesParams,
  ): Promise<ExecuteSetPoolGroupPolicyChainLanesResult> {
    return POOL_GROUP_MEMBER_POLICY_OPERATIONS.setPoolGroupPolicyChainLanes.execute(
      this.chain,
      opts,
    )
  }
  /**
   * Builds the unsigned `set_policy_engine` flip: every SECURITY section of the pool group that uses one policy-engine instance unscoped is set to its scoped signer, in one transaction (2i P-H a13, recheck N-1).
   * @remarks Needs a 2i pool program; the owner signs. The first section detaches the 2h attach; the rest skip their detach, which a latching engine would refuse after the first scoped attach. Refused when no section uses the instance unscoped, or when the sections do not fit one transaction. Each transaction lists `requiredSigners`.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate, or a guard refuses the state; `reason` names the fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program is not at 2i (feature
   * `parity2i` missing)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @example
   * ```ts
   * const { transactions } = await sol.generateUnsignedFlipPoolGroupEngineScope({ poolGroupId, engineProgram, payer })
   * ```
   */
  generateUnsignedFlipPoolGroupEngineScope(
    opts: GenerateFlipPoolGroupEngineScopeParams,
  ): Promise<GenerateFlipPoolGroupEngineScopeResult> {
    return POOL_GROUP_HOOK_OPERATIONS.flipPoolGroupEngineScope.generate(this.chain, opts)
  }
  /**
   * Signs and sends the `set_policy_engine` flip: every SECURITY section of the pool group that uses one policy-engine instance unscoped is set to its scoped signer, in one transaction (2i P-H a13, recheck N-1).
   * @remarks As {@link SolanaTokenManager.generateUnsignedFlipPoolGroupEngineScope}.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), or a guard
   * refuses the state; `reason` names the fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program is not at 2i
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails; a partially applied batch carries
   * `context.committedHashes`
   * @throws {@link CCTTxNotConfirmedError} if a transaction is not confirmed in time
   * @example
   * ```ts
   * const { transactions } = await sol.flipPoolGroupEngineScope({ poolGroupId, engineProgram, wallet })
   * ```
   */
  flipPoolGroupEngineScope(
    opts: ExecuteFlipPoolGroupEngineScopeParams,
  ): Promise<ExecuteFlipPoolGroupEngineScopeResult> {
    return POOL_GROUP_HOOK_OPERATIONS.flipPoolGroupEngineScope.execute(this.chain, opts)
  }
  /**
   * Builds the unsigned `set_parity_cutover` transactions: sets the pool group owner's one-way 2h cutover.
   * @remarks Irreversible: needs `cutover: true` and `confirmIrreversible: true`. Refused while a linked revision-0 lane remains, an unbound RATE_LIMIT target has lanes drawing from it, or a chain record is version 1, unless `acknowledge` lists exactly those lanes and targets (they then fail closed, listed in `failsClosed`). Warns on lanes whose FTF transfers keep failing closed (G1) and on unbound targets no lane draws from. Signer: the owner. Needs `getProgramAccounts`. Each transaction lists `requiredSigners`.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate, or a guard refuses the state; `reason` names the fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @example
   * ```ts
   * const { transactions } = await sol.generateUnsignedSetPoolGroupParityCutover({ poolGroupId, cutover: true, confirmIrreversible: true, payer: owner })
   * ```
   */
  generateUnsignedSetPoolGroupParityCutover(
    opts: GenerateSetPoolGroupParityCutoverParams,
  ): Promise<GenerateSetPoolGroupParityCutoverResult> {
    return POOL_GROUP_MIGRATION_OPERATIONS.setPoolGroupParityCutover.generate(this.chain, opts)
  }
  /**
   * Signs and sends `set_parity_cutover` with `opts.wallet` as payer and default authority: sets the pool group owner's one-way 2h cutover.
   * @remarks As {@link SolanaTokenManager.generateUnsignedSetPoolGroupParityCutover}.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate, or a guard refuses the state; `reason` names the fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails; a partially applied batch carries
   * `context.committedHashes`
   * @throws {@link CCTTxNotConfirmedError} if a transaction is not confirmed in time
   * @example
   * ```ts
   * const { transactions } = await sol.setPoolGroupParityCutover({ poolGroupId, cutover: true, confirmIrreversible: true, wallet })
   * ```
   */
  setPoolGroupParityCutover(
    opts: ExecuteSetPoolGroupParityCutoverParams,
  ): Promise<ExecuteSetPoolGroupParityCutoverResult> {
    return POOL_GROUP_MIGRATION_OPERATIONS.setPoolGroupParityCutover.execute(this.chain, opts)
  }
  /**
   * Builds the unsigned `clear_record_legacy_pools` transactions: clears the legacy flags a record's remote pools carry from 2g, after the cutover.
   * @remarks Refused before the cutover (`ParityCutoverNotSet`) and while a revision-0 lane still takes CONNECTION from a record it clears (that lane would lose the legacy data those pools send). Only flagged records are passed. Signer: `REMOTE_POOL_ROLE` (or `CONFIG_ROLE` / `POLICY_ROLE`). Each transaction lists `requiredSigners`.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate, or a guard refuses the state; `reason` names the fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @example
   * ```ts
   * const { transactions } = await sol.generateUnsignedClearPoolGroupRecordLegacyPools({ poolGroupId, payer: remotePoolAdmin })
   * ```
   */
  generateUnsignedClearPoolGroupRecordLegacyPools(
    opts: GenerateClearPoolGroupRecordLegacyPoolsParams,
  ): Promise<GenerateClearPoolGroupRecordLegacyPoolsResult> {
    return POOL_GROUP_MIGRATION_OPERATIONS.clearPoolGroupRecordLegacyPools.generate(
      this.chain,
      opts,
    )
  }
  /**
   * Signs and sends `clear_record_legacy_pools` with `opts.wallet` as payer and default authority: clears the legacy flags a record's remote pools carry from 2g, after the cutover.
   * @remarks As {@link SolanaTokenManager.generateUnsignedClearPoolGroupRecordLegacyPools}.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate, or a guard refuses the state; `reason` names the fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails; a partially applied batch carries
   * `context.committedHashes`
   * @throws {@link CCTTxNotConfirmedError} if a transaction is not confirmed in time
   * @example
   * ```ts
   * const { transactions } = await sol.clearPoolGroupRecordLegacyPools({ poolGroupId, wallet })
   * ```
   */
  clearPoolGroupRecordLegacyPools(
    opts: ExecuteClearPoolGroupRecordLegacyPoolsParams,
  ): Promise<ExecuteClearPoolGroupRecordLegacyPoolsResult> {
    return POOL_GROUP_MIGRATION_OPERATIONS.clearPoolGroupRecordLegacyPools.execute(this.chain, opts)
  }
  /**
   * Builds the unsigned `set_rate_limit_decimals` transactions: runs one step of a RATE_LIMIT decimals binding session (`begin`, `prove`, `finish`, `cancel`).
   * @remarks Low level: `bindPoolGroupRateLimitDecimals` plans the whole session. `begin` and `finish` need `RATE_LIMIT_ROLE` (or `CONFIG_ROLE` / `POLICY_ROLE`), `finish` with `acceptProved` the owner (a raise-only repair of a drifted lane total), `cancel` either; `prove` is permissionless and leaves out lanes the session counted already. An open session freezes the group's links, lane creations, joins, materializations and assignments touching the target (`freezes`). `finish` with stranded lanes (a forced session) makes them fail every transfer at once: list exactly them in `strandedLanes` with `confirmFailClosed: true`. Each transaction lists `requiredSigners`.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate, or a guard refuses the state; `reason` names the fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @example
   * ```ts
   * const { transactions } = await sol.generateUnsignedSetPoolGroupRateLimitDecimals({ poolGroupId, step: { kind: 'begin', decimals: 9 }, payer: rateLimitAdmin })
   * ```
   */
  generateUnsignedSetPoolGroupRateLimitDecimals(
    opts: GenerateSetPoolGroupRateLimitDecimalsParams,
  ): Promise<GenerateSetPoolGroupRateLimitDecimalsResult> {
    return POOL_GROUP_BINDING_OPERATIONS.setPoolGroupRateLimitDecimals.generate(this.chain, opts)
  }
  /**
   * Signs and sends `set_rate_limit_decimals` with `opts.wallet` as payer and default authority: runs one step of a RATE_LIMIT decimals binding session (`begin`, `prove`, `finish`, `cancel`).
   * @remarks As {@link SolanaTokenManager.generateUnsignedSetPoolGroupRateLimitDecimals}.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate, or a guard refuses the state; `reason` names the fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` moved
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails; a partially applied batch carries
   * `context.committedHashes`
   * @throws {@link CCTTxNotConfirmedError} if a transaction is not confirmed in time
   * @example
   * ```ts
   * const { transactions } = await sol.setPoolGroupRateLimitDecimals({ poolGroupId, step: { kind: 'cancel' }, wallet })
   * ```
   */
  setPoolGroupRateLimitDecimals(
    opts: ExecuteSetPoolGroupRateLimitDecimalsParams,
  ): Promise<ExecuteSetPoolGroupRateLimitDecimalsResult> {
    return POOL_GROUP_BINDING_OPERATIONS.setPoolGroupRateLimitDecimals.execute(this.chain, opts)
  }
  /**
   * Builds the unsigned `schedule_group_ccvs` transactions: schedules a CCV set on a SECURITY
   * target.
   * @remarks Non-empty lists keep `'default'` unless dropping is allowed (F2). With the
   * `'squads-v4'` executor, `activatesAt` or `approvalWindowSeconds` is required; the time is
   * checked at execution, so a proposal executed after the window fails (`CcvActivationTooSoon`)
   * and must be rebuilt. A replaced
   * pending set is reported in `followUps` (re-sync). Signer: `CONFIG_ROLE`, `POLICY_ROLE` or `SECURITY_ROLE`. Each
   * transaction lists `requiredSigners` and carries its compute estimate.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @example
   * ```ts
   * const { transactions } = await sol.generateUnsignedSchedulePoolGroupCCVs({
   *   poolGroupId, outbound: ['default'], inbound: ['default', verifier], approvalWindowSeconds: 86_400,
   *   payer: vault,
   * })
   * ```
   * @see {@link EVMTokenManager.generateUnsignedApplyMultiTokenPoolInlineSecurityConfigUpdates} (EVM)
   * @see {@link EVMTokenManager.generateUnsignedApplyMultiTokenPoolSecurityPolicyConfigUpdates} (EVM)
   */
  generateUnsignedSchedulePoolGroupCCVs(
    opts: GenerateSchedulePoolGroupCCVsParams,
  ): Promise<GenerateSchedulePoolGroupCCVsResult> {
    return POOL_GROUP_SECURITY_OPERATIONS.schedulePoolGroupCCVs.generate(this.chain, opts)
  }
  /**
   * Signs and sends `schedule_group_ccvs` with `opts.wallet` as payer and default authority:
   * schedules a CCV set on a SECURITY target.
   * @remarks Non-empty lists keep `'default'` unless dropping is allowed (F2). With the
   * `'squads-v4'` executor, `activatesAt` or `approvalWindowSeconds` is required; the time is
   * checked at execution, so a proposal executed after the window fails (`CcvActivationTooSoon`)
   * and must be rebuilt. A replaced
   * pending set is reported in `followUps` (re-sync). Re-reads merged and snapshotted state right
   * before sending.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails; a partially applied batch carries
   * `context.committedHashes`
   * @throws {@link CCTTxNotConfirmedError} if a transaction is not confirmed in time
   * @example
   * ```ts
   * const { transactions } = await sol.schedulePoolGroupCCVs({
   *   poolGroupId, outbound: ['default'], inbound: ['default', verifier], approvalWindowSeconds: 86_400,
   *   wallet,
   * })
   * ```
   * @see {@link EVMTokenManager.applyMultiTokenPoolInlineSecurityConfigUpdates} (EVM)
   * @see {@link EVMTokenManager.applyMultiTokenPoolSecurityPolicyConfigUpdates} (EVM)
   */
  schedulePoolGroupCCVs(
    opts: ExecuteSchedulePoolGroupCCVsParams,
  ): Promise<ExecuteSchedulePoolGroupCCVsResult> {
    return POOL_GROUP_SECURITY_OPERATIONS.schedulePoolGroupCCVs.execute(this.chain, opts)
  }
  /**
   * Builds the unsigned `activate_group_ccvs_now` transactions: activates a CCV set at once
   * (emergency).
   * @remarks Unsynced lanes fail closed at once; `followUps` lists the syncs. Signer: the pool
   * group owner. Each transaction lists `requiredSigners` and carries its compute estimate.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @example
   * ```ts
   * const { transactions } = await sol.generateUnsignedActivatePoolGroupCCVsNow({
   *   poolGroupId, outbound: ['default'], inbound: ['default'],
   *   payer: vault,
   * })
   * ```
   */
  generateUnsignedActivatePoolGroupCCVsNow(
    opts: GenerateActivatePoolGroupCCVsNowParams,
  ): Promise<GenerateActivatePoolGroupCCVsNowResult> {
    return POOL_GROUP_SECURITY_OPERATIONS.activatePoolGroupCCVsNow.generate(this.chain, opts)
  }
  /**
   * Signs and sends `activate_group_ccvs_now` with `opts.wallet` as payer and default authority:
   * activates a CCV set at once (emergency).
   * @remarks Unsynced lanes fail closed at once; `followUps` lists the syncs. Re-reads merged and
   * snapshotted state right before sending.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails; a partially applied batch carries
   * `context.committedHashes`
   * @throws {@link CCTTxNotConfirmedError} if a transaction is not confirmed in time
   * @example
   * ```ts
   * const { transactions } = await sol.activatePoolGroupCCVsNow({
   *   poolGroupId, outbound: ['default'], inbound: ['default'],
   *   wallet,
   * })
   * ```
   */
  activatePoolGroupCCVsNow(
    opts: ExecuteActivatePoolGroupCCVsNowParams,
  ): Promise<ExecuteActivatePoolGroupCCVsNowResult> {
    return POOL_GROUP_SECURITY_OPERATIONS.activatePoolGroupCCVsNow.execute(this.chain, opts)
  }
  /**
   * Builds the unsigned `set_allow_dropping_default_ccvs` transactions: allows or forbids dropping
   * the default CCVs in later schedules.
   * @remarks Refused on a record that still inherits SECURITY. Signer: the pool group owner. Each
   * transaction lists `requiredSigners` and carries its compute estimate.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @example
   * ```ts
   * const { transactions } = await sol.generateUnsignedSetPoolGroupAllowDroppingDefaultCCVs({
   *   poolGroupId, remoteChainSelector, allow: false,
   *   payer: vault,
   * })
   * ```
   */
  generateUnsignedSetPoolGroupAllowDroppingDefaultCCVs(
    opts: GenerateSetPoolGroupAllowDroppingDefaultCCVsParams,
  ): Promise<GenerateSetPoolGroupAllowDroppingDefaultCCVsResult> {
    return POOL_GROUP_SECURITY_OPERATIONS.setPoolGroupAllowDroppingDefaultCCVs.generate(
      this.chain,
      opts,
    )
  }
  /**
   * Signs and sends `set_allow_dropping_default_ccvs` with `opts.wallet` as payer and default
   * authority: allows or forbids dropping the default CCVs in later schedules.
   * @remarks Refused on a record that still inherits SECURITY. Re-reads merged and snapshotted
   * state right before sending.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails; a partially applied batch carries
   * `context.committedHashes`
   * @throws {@link CCTTxNotConfirmedError} if a transaction is not confirmed in time
   * @example
   * ```ts
   * const { transactions } = await sol.setPoolGroupAllowDroppingDefaultCCVs({
   *   poolGroupId, remoteChainSelector, allow: false,
   *   wallet,
   * })
   * ```
   */
  setPoolGroupAllowDroppingDefaultCCVs(
    opts: ExecuteSetPoolGroupAllowDroppingDefaultCCVsParams,
  ): Promise<ExecuteSetPoolGroupAllowDroppingDefaultCCVsResult> {
    return POOL_GROUP_SECURITY_OPERATIONS.setPoolGroupAllowDroppingDefaultCCVs.execute(
      this.chain,
      opts,
    )
  }
  /**
   * Builds the unsigned `reset_policy_security` transactions: resets a named SECURITY policy after
   * an ownership acceptance.
   * @remarks  Signer: the pool group owner. Each transaction lists `requiredSigners` and carries
   * its compute estimate.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @example
   * ```ts
   * const { transactions } = await sol.generateUnsignedResetPoolGroupPolicySecurity({
   *   poolGroupId, policyId: 0,
   *   payer: vault,
   * })
   * ```
   */
  generateUnsignedResetPoolGroupPolicySecurity(
    opts: GenerateResetPoolGroupPolicySecurityParams,
  ): Promise<GenerateResetPoolGroupPolicySecurityResult> {
    return POOL_GROUP_SECURITY_OPERATIONS.resetPoolGroupPolicySecurity.generate(this.chain, opts)
  }
  /**
   * Signs and sends `reset_policy_security` with `opts.wallet` as payer and default authority:
   * resets a named SECURITY policy after an ownership acceptance.
   * @remarks  Re-reads merged and snapshotted state right before sending.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails; a partially applied batch carries
   * `context.committedHashes`
   * @throws {@link CCTTxNotConfirmedError} if a transaction is not confirmed in time
   * @example
   * ```ts
   * const { transactions } = await sol.resetPoolGroupPolicySecurity({
   *   poolGroupId, policyId: 0,
   *   wallet,
   * })
   * ```
   */
  resetPoolGroupPolicySecurity(
    opts: ExecuteResetPoolGroupPolicySecurityParams,
  ): Promise<ExecuteResetPoolGroupPolicySecurityResult> {
    return POOL_GROUP_SECURITY_OPERATIONS.resetPoolGroupPolicySecurity.execute(this.chain, opts)
  }
  /**
   * Builds the unsigned `sync_group_ccvs` transactions: copies the record's CCV set into its lanes.
   * @remarks Without mints, every unsynced lane on the record (`getPoolGroupLanes`). Signer:
   * anyone. Each transaction lists `requiredSigners` and carries its compute estimate.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @example
   * ```ts
   * const { transactions } = await sol.generateUnsignedSyncPoolGroupCCVs({
   *   poolGroupId, remoteChainSelector,
   *   payer: vault,
   * })
   * ```
   */
  generateUnsignedSyncPoolGroupCCVs(
    opts: GenerateSyncPoolGroupCCVsParams,
  ): Promise<GenerateSyncPoolGroupCCVsResult> {
    return POOL_GROUP_SECURITY_OPERATIONS.syncPoolGroupCCVs.generate(this.chain, opts)
  }
  /**
   * Signs and sends `sync_group_ccvs` with `opts.wallet` as payer and default authority: copies the
   * record's CCV set into its lanes.
   * @remarks Without mints, every unsynced lane on the record (`getPoolGroupLanes`). Re-reads
   * merged and snapshotted state right before sending.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails; a partially applied batch carries
   * `context.committedHashes`
   * @throws {@link CCTTxNotConfirmedError} if a transaction is not confirmed in time
   * @example
   * ```ts
   * const { transactions } = await sol.syncPoolGroupCCVs({
   *   poolGroupId, remoteChainSelector,
   *   wallet,
   * })
   * ```
   */
  syncPoolGroupCCVs(opts: ExecuteSyncPoolGroupCCVsParams): Promise<ExecuteSyncPoolGroupCCVsResult> {
    return POOL_GROUP_SECURITY_OPERATIONS.syncPoolGroupCCVs.execute(this.chain, opts)
  }
  /**
   * Builds the unsigned `sync_policy_ccvs` transactions: copies a named policy chain record's CCV
   * set into its lanes.
   * @remarks  Signer: anyone. Each transaction lists `requiredSigners` and carries its compute
   * estimate.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @example
   * ```ts
   * const { transactions } = await sol.generateUnsignedSyncPoolGroupPolicyCCVs({
   *   poolGroupId, policyId: 0, remoteChainSelector,
   *   payer: vault,
   * })
   * ```
   */
  generateUnsignedSyncPoolGroupPolicyCCVs(
    opts: GenerateSyncPoolGroupPolicyCCVsParams,
  ): Promise<GenerateSyncPoolGroupPolicyCCVsResult> {
    return POOL_GROUP_SECURITY_OPERATIONS.syncPoolGroupPolicyCCVs.generate(this.chain, opts)
  }
  /**
   * Signs and sends `sync_policy_ccvs` with `opts.wallet` as payer and default authority: copies a
   * named policy chain record's CCV set into its lanes.
   * @remarks  Re-reads merged and snapshotted state right before sending.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails; a partially applied batch carries
   * `context.committedHashes`
   * @throws {@link CCTTxNotConfirmedError} if a transaction is not confirmed in time
   * @example
   * ```ts
   * const { transactions } = await sol.syncPoolGroupPolicyCCVs({
   *   poolGroupId, policyId: 0, remoteChainSelector,
   *   wallet,
   * })
   * ```
   */
  syncPoolGroupPolicyCCVs(
    opts: ExecuteSyncPoolGroupPolicyCCVsParams,
  ): Promise<ExecuteSyncPoolGroupPolicyCCVsResult> {
    return POOL_GROUP_SECURITY_OPERATIONS.syncPoolGroupPolicyCCVs.execute(this.chain, opts)
  }
  /**
   * Builds the unsigned `create_allowlist` transactions: creates an allowlist of this pool group.
   * @remarks `enabled` is fixed for life; `listId` defaults to a random key. Signer: `CONFIG_ROLE`, `POLICY_ROLE` or `SECURITY_ROLE`. Each transaction lists `requiredSigners` and carries its compute estimate.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @example
   * ```ts
   * const { transactions } = await sol.generateUnsignedCreatePoolGroupAllowlist({
   *   poolGroupId, enabled: true, admin: ops,
   *   payer: vault,
   * })
   * ```
   * @see {@link EVMTokenManager.generateUnsignedDeployMultiTokenPoolHooks} (EVM)
   */
  generateUnsignedCreatePoolGroupAllowlist(
    opts: GenerateCreatePoolGroupAllowlistParams,
  ): Promise<GenerateCreatePoolGroupAllowlistResult> {
    return POOL_GROUP_HOOK_OPERATIONS.createPoolGroupAllowlist.generate(this.chain, opts)
  }
  /**
   * Signs and sends `create_allowlist` with `opts.wallet` as payer and default authority: creates
   * an allowlist of this pool group.
   * @remarks `enabled` is fixed for life; `listId` defaults to a random key. Re-reads merged and
   * snapshotted state right before sending.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails; a partially applied batch carries
   * `context.committedHashes`
   * @throws {@link CCTTxNotConfirmedError} if a transaction is not confirmed in time
   * @example
   * ```ts
   * const { transactions } = await sol.createPoolGroupAllowlist({
   *   poolGroupId, enabled: true, admin: ops,
   *   wallet,
   * })
   * ```
   * @see {@link EVMTokenManager.deployMultiTokenPoolHooks} (EVM)
   */
  createPoolGroupAllowlist(
    opts: ExecuteCreatePoolGroupAllowlistParams,
  ): Promise<ExecuteCreatePoolGroupAllowlistResult> {
    return POOL_GROUP_HOOK_OPERATIONS.createPoolGroupAllowlist.execute(this.chain, opts)
  }
  /**
   * Builds the unsigned `create_blocklist` transactions: creates a blocklist shared by every pool
   * group of the program.
   * @remarks  Signer: anyone (`creator`). Each transaction lists `requiredSigners` and carries its
   * compute estimate.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @example
   * ```ts
   * const { transactions } = await sol.generateUnsignedCreatePoolGroupBlocklist({
   *   admin: ops,
   *   payer: vault,
   * })
   * ```
   * @see {@link EVMTokenManager.generateUnsignedDeployMultiTokenPoolHooks} (EVM)
   */
  generateUnsignedCreatePoolGroupBlocklist(
    opts: GenerateCreatePoolGroupBlocklistParams,
  ): Promise<GenerateCreatePoolGroupBlocklistResult> {
    return POOL_GROUP_HOOK_OPERATIONS.createPoolGroupBlocklist.generate(this.chain, opts)
  }
  /**
   * Signs and sends `create_blocklist` with `opts.wallet` as payer and default authority: creates a
   * blocklist shared by every pool group of the program.
   * @remarks  Re-reads merged and snapshotted state right before sending.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails; a partially applied batch carries
   * `context.committedHashes`
   * @throws {@link CCTTxNotConfirmedError} if a transaction is not confirmed in time
   * @example
   * ```ts
   * const { transactions } = await sol.createPoolGroupBlocklist({
   *   admin: ops,
   *   wallet,
   * })
   * ```
   * @see {@link EVMTokenManager.deployMultiTokenPoolHooks} (EVM)
   */
  createPoolGroupBlocklist(
    opts: ExecuteCreatePoolGroupBlocklistParams,
  ): Promise<ExecuteCreatePoolGroupBlocklistResult> {
    return POOL_GROUP_HOOK_OPERATIONS.createPoolGroupBlocklist.execute(this.chain, opts)
  }
  /**
   * Builds the unsigned `apply_list_updates` transactions: adds and removes list entries.
   * @remarks Existing adds and absent removes are dropped; blocklist keys are normalized. Signer:
   * the list admin (pays entry rent). Each transaction lists `requiredSigners` and carries its
   * compute estimate.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @example
   * ```ts
   * const { transactions } = await sol.generateUnsignedApplyPoolGroupListUpdates({
   *   list, add: ['0xSender...'],
   *   payer: vault,
   * })
   * ```
   * @see {@link EVMTokenManager.generateUnsignedApplyMultiTokenPoolHooksAllowlistUpdates} (EVM)
   */
  generateUnsignedApplyPoolGroupListUpdates(
    opts: GenerateApplyPoolGroupListUpdatesParams,
  ): Promise<GenerateApplyPoolGroupListUpdatesResult> {
    return POOL_GROUP_HOOK_OPERATIONS.applyPoolGroupListUpdates.generate(this.chain, opts)
  }
  /**
   * Signs and sends `apply_list_updates` with `opts.wallet` as payer and default authority: adds
   * and removes list entries.
   * @remarks Existing adds and absent removes are dropped; blocklist keys are normalized. Re-reads
   * merged and snapshotted state right before sending.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails; a partially applied batch carries
   * `context.committedHashes`
   * @throws {@link CCTTxNotConfirmedError} if a transaction is not confirmed in time
   * @example
   * ```ts
   * const { transactions } = await sol.applyPoolGroupListUpdates({
   *   list, add: ['0xSender...'],
   *   wallet,
   * })
   * ```
   * @see {@link EVMTokenManager.applyMultiTokenPoolHooksAllowlistUpdates} (EVM)
   */
  applyPoolGroupListUpdates(
    opts: ExecuteApplyPoolGroupListUpdatesParams,
  ): Promise<ExecuteApplyPoolGroupListUpdatesResult> {
    return POOL_GROUP_HOOK_OPERATIONS.applyPoolGroupListUpdates.execute(this.chain, opts)
  }
  /**
   * Builds the unsigned `transfer_list_admin` transactions: proposes a new list admin.
   * @remarks On a hand-over, land it with the accept in one transaction. Signer: the list admin, or
   * the owner for an allowlist. Each transaction lists `requiredSigners` and carries its compute
   * estimate.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @example
   * ```ts
   * const { transactions } = await sol.generateUnsignedTransferPoolGroupListAdmin({
   *   list, proposedAdmin: newAdmin,
   *   payer: vault,
   * })
   * ```
   * @see {@link EVMTokenManager.generateUnsignedTransferMultiTokenPoolHooksOwnership} (EVM)
   */
  generateUnsignedTransferPoolGroupListAdmin(
    opts: GenerateTransferPoolGroupListAdminParams,
  ): Promise<GenerateTransferPoolGroupListAdminResult> {
    return POOL_GROUP_HOOK_OPERATIONS.transferPoolGroupListAdmin.generate(this.chain, opts)
  }
  /**
   * Signs and sends `transfer_list_admin` with `opts.wallet` as payer and default authority:
   * proposes a new list admin.
   * @remarks On a hand-over, land it with the accept in one transaction. Re-reads merged and
   * snapshotted state right before sending.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails; a partially applied batch carries
   * `context.committedHashes`
   * @throws {@link CCTTxNotConfirmedError} if a transaction is not confirmed in time
   * @example
   * ```ts
   * const { transactions } = await sol.transferPoolGroupListAdmin({
   *   list, proposedAdmin: newAdmin,
   *   wallet,
   * })
   * ```
   * @see {@link EVMTokenManager.transferMultiTokenPoolHooksOwnership} (EVM)
   */
  transferPoolGroupListAdmin(
    opts: ExecuteTransferPoolGroupListAdminParams,
  ): Promise<ExecuteTransferPoolGroupListAdminResult> {
    return POOL_GROUP_HOOK_OPERATIONS.transferPoolGroupListAdmin.execute(this.chain, opts)
  }
  /**
   * Builds the unsigned `accept_list_admin` transactions: accepts list administration.
   * @remarks  Signer: the proposed admin. Each transaction lists `requiredSigners` and carries its
   * compute estimate.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @example
   * ```ts
   * const { transactions } = await sol.generateUnsignedAcceptPoolGroupListAdmin({
   *   list,
   *   payer: vault,
   * })
   * ```
   * @see {@link EVMTokenManager.generateUnsignedAcceptMultiTokenPoolHooksOwnership} (EVM)
   */
  generateUnsignedAcceptPoolGroupListAdmin(
    opts: GenerateAcceptPoolGroupListAdminParams,
  ): Promise<GenerateAcceptPoolGroupListAdminResult> {
    return POOL_GROUP_HOOK_OPERATIONS.acceptPoolGroupListAdmin.generate(this.chain, opts)
  }
  /**
   * Signs and sends `accept_list_admin` with `opts.wallet` as payer and default authority: accepts
   * list administration.
   * @remarks  Re-reads merged and snapshotted state right before sending.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails; a partially applied batch carries
   * `context.committedHashes`
   * @throws {@link CCTTxNotConfirmedError} if a transaction is not confirmed in time
   * @example
   * ```ts
   * const { transactions } = await sol.acceptPoolGroupListAdmin({
   *   list,
   *   wallet,
   * })
   * ```
   * @see {@link EVMTokenManager.acceptMultiTokenPoolHooksOwnership} (EVM)
   */
  acceptPoolGroupListAdmin(
    opts: ExecuteAcceptPoolGroupListAdminParams,
  ): Promise<ExecuteAcceptPoolGroupListAdminResult> {
    return POOL_GROUP_HOOK_OPERATIONS.acceptPoolGroupListAdmin.execute(this.chain, opts)
  }
  /**
   * Builds the unsigned `set_hook_config` transactions: sets a SECURITY target's allowlist and
   * blocklist.
   * @remarks Applies at once; the allowlist must be enabled and of this pool group. Signer: `CONFIG_ROLE`, `POLICY_ROLE` or `SECURITY_ROLE` for any allowlist change; those or the owner for a blocklist-only change. Each transaction lists `requiredSigners`
   * and carries its compute estimate.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @example
   * ```ts
   * const { transactions } = await sol.generateUnsignedSetPoolGroupHookConfig({
   *   poolGroupId, remoteChainSelector, allowlist,
   *   payer: vault,
   * })
   * ```
   * @see {@link EVMTokenManager.generateUnsignedSetMultiTokenPoolHooksBlocklist} (EVM)
   */
  generateUnsignedSetPoolGroupHookConfig(
    opts: GenerateSetPoolGroupHookConfigParams,
  ): Promise<GenerateSetPoolGroupHookConfigResult> {
    return POOL_GROUP_HOOK_OPERATIONS.setPoolGroupHookConfig.generate(this.chain, opts)
  }
  /**
   * Signs and sends `set_hook_config` with `opts.wallet` as payer and default authority: sets a
   * SECURITY target's allowlist and blocklist.
   * @remarks Applies at once; the allowlist must be enabled and of this pool group. Re-reads merged
   * and snapshotted state right before sending.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails; a partially applied batch carries
   * `context.committedHashes`
   * @throws {@link CCTTxNotConfirmedError} if a transaction is not confirmed in time
   * @example
   * ```ts
   * const { transactions } = await sol.setPoolGroupHookConfig({
   *   poolGroupId, remoteChainSelector, allowlist,
   *   wallet,
   * })
   * ```
   * @see {@link EVMTokenManager.setMultiTokenPoolHooksBlocklist} (EVM)
   */
  setPoolGroupHookConfig(
    opts: ExecuteSetPoolGroupHookConfigParams,
  ): Promise<ExecuteSetPoolGroupHookConfigResult> {
    return POOL_GROUP_HOOK_OPERATIONS.setPoolGroupHookConfig.execute(this.chain, opts)
  }
  /**
   * Builds the unsigned `set_policy_engine` transactions: attaches, replaces or removes a policy
   * engine on a SECURITY target.
   * @remarks CPIs `attach` on the new engine and `detach` on the old unless `skipDetach`;
   * deny-listed programs refused. Signer: the pool group owner. Each transaction lists
   * `requiredSigners` and carries its compute estimate.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @example
   * ```ts
   * const { transactions } = await sol.generateUnsignedSetPoolGroupPolicyEngine({
   *   poolGroupId, engine,
   *   payer: vault,
   * })
   * ```
   * @see {@link EVMTokenManager.generateUnsignedSetMultiTokenPoolHooksPolicyEngine} (EVM)
   */
  generateUnsignedSetPoolGroupPolicyEngine(
    opts: GenerateSetPoolGroupPolicyEngineParams,
  ): Promise<GenerateSetPoolGroupPolicyEngineResult> {
    return POOL_GROUP_HOOK_OPERATIONS.setPoolGroupPolicyEngine.generate(this.chain, opts)
  }
  /**
   * Signs and sends `set_policy_engine` with `opts.wallet` as payer and default authority:
   * attaches, replaces or removes a policy engine on a SECURITY target.
   * @remarks CPIs `attach` on the new engine and `detach` on the old unless `skipDetach`;
   * deny-listed programs refused. Re-reads merged and snapshotted state right before sending.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails; a partially applied batch carries
   * `context.committedHashes`
   * @throws {@link CCTTxNotConfirmedError} if a transaction is not confirmed in time
   * @example
   * ```ts
   * const { transactions } = await sol.setPoolGroupPolicyEngine({
   *   poolGroupId, engine,
   *   wallet,
   * })
   * ```
   * @see {@link EVMTokenManager.setMultiTokenPoolHooksPolicyEngine} (EVM)
   */
  setPoolGroupPolicyEngine(
    opts: ExecuteSetPoolGroupPolicyEngineParams,
  ): Promise<ExecuteSetPoolGroupPolicyEngineResult> {
    return POOL_GROUP_HOOK_OPERATIONS.setPoolGroupPolicyEngine.execute(this.chain, opts)
  }
  /**
   * Builds an unsigned `FreezeLookupTable` instruction (ALT program).
   * @remarks Generic, not pool-group specific (CLI ADR §15 item 10). Refused on an empty table.
   * Signer: the table authority.
   * @throws {@link CCTParamsInvalidError} if the table is empty, frozen or not owned by `authority`
   * @example
   * ```ts
   * const unsigned = await sol.generateUnsignedFreezeLookupTable({
   *   lookupTableAddress,
   *   payer,
   *   confirmPermanentFreeze: true,
   * })
   * ```
   */
  generateUnsignedFreezeLookupTable(
    opts: GenerateFreezeLookupTableParams,
  ): Promise<GenerateFreezeLookupTableResult> {
    return this.#freezeLookupTable.generate(this.chain, opts)
  }
  /**
   * Freezes a lookup table with `opts.wallet`.
   * @remarks See `generateUnsignedFreezeLookupTable`.
   * @throws {@link CCTParamsInvalidError} as above
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails; a partially applied batch carries
   * `context.committedHashes`
   * @throws {@link CCTTxNotConfirmedError} if a transaction is not confirmed in time
   * @example
   * ```ts
   * const { hash } = await sol.freezeLookupTable({
   *   lookupTableAddress,
   *   wallet,
   *   confirmPermanentFreeze: true,
   * })
   * ```
   */
  freezeLookupTable(opts: ExecuteFreezeLookupTableParams): Promise<ExecuteFreezeLookupTableResult> {
    return this.#freezeLookupTable.execute(this.chain, opts)
  }
  /**
   * Builds the unsigned `link_lanes` transactions: links existing lanes of one chain to the
   * pool group.
   * @remarks Linking clears the lanes' own pauses, so a lane on a running chain goes live: the
   * op runs the lane check on it (needs `getChain`). `expectedOwner` defaults to `authority`;
   * the result echoes `poolGroupTrust`. A missing fee vault token account is created first.
   * Signer: the pool owner, plus a `CONFIG_ROLE` / `TOKEN_MANAGER_ROLE` holder (`groupApprover`) unless membership is open. Each transaction
   * lists `requiredSigners` and carries its compute estimate.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @example
   * ```ts
   * const { transactions } = await sol.generateUnsignedLinkPoolGroupLanes({
   *   poolGroupId, remoteChainSelector, tokenAddresses: [mint],
   *   typeSource: { connection: 'default', remotePool: 'default', fee: 'default', destOverhead: 'default', rateLimit: 'default', security: 'inline' },
   *   getChain,
   *   payer: vault,
   * })
   * ```
   */
  generateUnsignedLinkPoolGroupLanes(
    opts: GenerateLinkPoolGroupLanesParams,
  ): Promise<GenerateLinkPoolGroupLanesResult> {
    return POOL_GROUP_LANE_OPERATIONS.linkPoolGroupLanes.generate(this.chain, opts)
  }
  /**
   * Signs and sends `link_lanes` with `opts.wallet` as payer and default authority: links
   * existing lanes of one chain to the pool group.
   * @remarks Linking clears the lanes' own pauses, so a lane on a running chain goes live: the
   * op runs the lane check on it (needs `getChain`). `expectedOwner` defaults to `authority`;
   * the result echoes `poolGroupTrust`. A missing fee vault token account is created first.
   * Signer: the pool owner, plus a `CONFIG_ROLE` / `TOKEN_MANAGER_ROLE` holder (`groupApprover`) unless membership is open. Re-reads merged and
   * snapshotted state right before sending.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails; a partially applied batch carries
   * `context.committedHashes`
   * @throws {@link CCTTxNotConfirmedError} if a transaction is not confirmed in time
   * @example
   * ```ts
   * const { transactions } = await sol.linkPoolGroupLanes({
   *   poolGroupId, remoteChainSelector, tokenAddresses: [mint],
   *   typeSource: { connection: 'default', remotePool: 'default', fee: 'default', destOverhead: 'default', rateLimit: 'default', security: 'inline' },
   *   getChain,
   *   wallet,
   * })
   * ```
   */
  linkPoolGroupLanes(
    opts: ExecuteLinkPoolGroupLanesParams,
  ): Promise<ExecuteLinkPoolGroupLanesResult> {
    return POOL_GROUP_LANE_OPERATIONS.linkPoolGroupLanes.execute(this.chain, opts)
  }
  /**
   * Builds the unsigned `unlink_lanes` transactions: unlinks lanes of one chain from the pool
   * group.
   * @remarks The lanes keep their own fields and the format they sent; pools they trusted
   * through the group and no longer trust need `confirmDropped`. A driven lane is refused
   * (close it with `closePoolGroupLanes`). Signer: the pool owner alone. Each transaction lists
   * `requiredSigners` and carries its compute estimate.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @example
   * ```ts
   * const { transactions } = await sol.generateUnsignedUnlinkPoolGroupLanes({
   *   poolGroupId, remoteChainSelector, tokenAddresses: [mint],
   *   payer: vault,
   * })
   * ```
   */
  generateUnsignedUnlinkPoolGroupLanes(
    opts: GenerateUnlinkPoolGroupLanesParams,
  ): Promise<GenerateUnlinkPoolGroupLanesResult> {
    return POOL_GROUP_LANE_OPERATIONS.unlinkPoolGroupLanes.generate(this.chain, opts)
  }
  /**
   * Signs and sends `unlink_lanes` with `opts.wallet` as payer and default authority: unlinks
   * lanes of one chain from the pool group.
   * @remarks The lanes keep their own fields and the format they sent; pools they trusted
   * through the group and no longer trust need `confirmDropped`. A driven lane is refused
   * (close it with `closePoolGroupLanes`). Signer: the pool owner alone. Re-reads merged and
   * snapshotted state right before sending.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails; a partially applied batch carries
   * `context.committedHashes`
   * @throws {@link CCTTxNotConfirmedError} if a transaction is not confirmed in time
   * @example
   * ```ts
   * const { transactions } = await sol.unlinkPoolGroupLanes({
   *   poolGroupId, remoteChainSelector, tokenAddresses: [mint],
   *   wallet,
   * })
   * ```
   */
  unlinkPoolGroupLanes(
    opts: ExecuteUnlinkPoolGroupLanesParams,
  ): Promise<ExecuteUnlinkPoolGroupLanesResult> {
    return POOL_GROUP_LANE_OPERATIONS.unlinkPoolGroupLanes.execute(this.chain, opts)
  }
  /**
   * Builds the unsigned `init_group_lanes` transactions: creates linked lanes of one chain
   * directly in the pool group.
   * @remarks A lane created on a running chain is live at once: the op runs the lane check on
   * it (needs `getChain`). The result echoes `poolGroupTrust`. Signer: the pool owner, plus a
   * `CONFIG_ROLE` / `TOKEN_MANAGER_ROLE` holder (`groupApprover`) unless membership is open. Each transaction lists `requiredSigners` and carries
   * its compute estimate.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @example
   * ```ts
   * const { transactions } = await sol.generateUnsignedInitPoolGroupLanes({
   *   poolGroupId, remoteChainSelector,
   *   lanes: [{ tokenAddress: mint, remoteTokenAddress, remoteTokenDecimals: 18, remotePoolAddresses: [pool] }],
   *   typeSource: { connection: 'inline', remotePool: 'inline', fee: 'default', destOverhead: 'default', rateLimit: 'default', security: 'inline' },
   *   getChain,
   *   payer: vault,
   * })
   * ```
   */
  generateUnsignedInitPoolGroupLanes(
    opts: GenerateInitPoolGroupLanesParams,
  ): Promise<GenerateInitPoolGroupLanesResult> {
    return POOL_GROUP_LANE_OPERATIONS.initPoolGroupLanes.generate(this.chain, opts)
  }
  /**
   * Signs and sends `init_group_lanes` with `opts.wallet` as payer and default authority:
   * creates linked lanes of one chain directly in the pool group.
   * @remarks A lane created on a running chain is live at once: the op runs the lane check on
   * it (needs `getChain`). The result echoes `poolGroupTrust`. Signer: the pool owner, plus a
   * `CONFIG_ROLE` / `TOKEN_MANAGER_ROLE` holder (`groupApprover`) unless membership is open. Re-reads merged and snapshotted state right before
   * sending.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails; a partially applied batch carries
   * `context.committedHashes`
   * @throws {@link CCTTxNotConfirmedError} if a transaction is not confirmed in time
   * @example
   * ```ts
   * const { transactions } = await sol.initPoolGroupLanes({
   *   poolGroupId, remoteChainSelector,
   *   lanes: [{ tokenAddress: mint, remoteTokenAddress, remoteTokenDecimals: 18, remotePoolAddresses: [pool] }],
   *   typeSource: { connection: 'inline', remotePool: 'inline', fee: 'default', destOverhead: 'default', rateLimit: 'default', security: 'inline' },
   *   getChain,
   *   wallet,
   * })
   * ```
   */
  initPoolGroupLanes(
    opts: ExecuteInitPoolGroupLanesParams,
  ): Promise<ExecuteInitPoolGroupLanesResult> {
    return POOL_GROUP_LANE_OPERATIONS.initPoolGroupLanes.execute(this.chain, opts)
  }
  /**
   * Builds the unsigned `set_lane_pool_data` transactions: sets a lane's own pool-data format
   * and factory UID.
   * @remarks Used while the lane's CONNECTION is inline; works on a standard lane too. A change
   * on a live lane runs the lane check (needs `getChain`). Signer: the pool owner of an unlinked
   * lane; on a linked lane `CONFIG_ROLE` / `TOKEN_MANAGER_ROLE` (UID) or `REMOTE_POOL_ROLE`
   * (format). Each
   * transaction lists `requiredSigners` and carries its compute estimate.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @example
   * ```ts
   * const { transactions } = await sol.generateUnsignedSetPoolGroupLanePoolData({
   *   tokenAddress: mint, remoteChainSelector, poolDataFormat: 'long', uid: null, getChain,
   *   payer: vault,
   * })
   * ```
   * @see {@link EVMTokenManager.generateUnsignedSetMultiTokenPoolTokenDataProvider} (EVM)
   */
  generateUnsignedSetPoolGroupLanePoolData(
    opts: GenerateSetPoolGroupLanePoolDataParams,
  ): Promise<GenerateSetPoolGroupLanePoolDataResult> {
    return POOL_GROUP_LANE_OPERATIONS.setPoolGroupLanePoolData.generate(this.chain, opts)
  }
  /**
   * Signs and sends `set_lane_pool_data` with `opts.wallet` as payer and default authority:
   * sets a lane's own pool-data format and factory UID.
   * @remarks Used while the lane's CONNECTION is inline; works on a standard lane too. A change
   * on a live lane runs the lane check (needs `getChain`). Signer: the pool owner of an unlinked
   * lane; on a linked lane `CONFIG_ROLE` / `TOKEN_MANAGER_ROLE` (UID) or `REMOTE_POOL_ROLE`
   * (format). Re-reads
   * merged and snapshotted state right before sending.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails; a partially applied batch carries
   * `context.committedHashes`
   * @throws {@link CCTTxNotConfirmedError} if a transaction is not confirmed in time
   * @example
   * ```ts
   * const { transactions } = await sol.setPoolGroupLanePoolData({
   *   tokenAddress: mint, remoteChainSelector, poolDataFormat: 'long', uid: null, getChain,
   *   wallet,
   * })
   * ```
   * @see {@link EVMTokenManager.setMultiTokenPoolTokenDataProvider} (EVM)
   */
  setPoolGroupLanePoolData(
    opts: ExecuteSetPoolGroupLanePoolDataParams,
  ): Promise<ExecuteSetPoolGroupLanePoolDataResult> {
    return POOL_GROUP_LANE_OPERATIONS.setPoolGroupLanePoolData.execute(this.chain, opts)
  }
  /**
   * Builds the unsigned `withdraw_member_fee_tokens` transaction: withdraws a pool group member's
   * fees in one fee token.
   * @remarks Signer: a `FEE_COLLECTOR_ROLE` holder of the group (EVM `withdrawFeeTokens`); the
   * member's pool owner cannot while the mint is a member. The recipient's token account is
   * created first when missing. Each transaction lists `requiredSigners` and carries its compute
   * estimate.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @example
   * ```ts
   * const { transactions } = await sol.generateUnsignedWithdrawPoolGroupMemberFeeTokens({
   *   poolGroupId, tokenAddress: mint, feeTokenAddress: mint, recipient: treasury, payer: vault,
   * })
   * ```
   * @see {@link EVMTokenManager.generateUnsignedWithdrawMultiTokenPoolFeeTokens} (EVM)
   */
  generateUnsignedWithdrawPoolGroupMemberFeeTokens(
    opts: GenerateWithdrawPoolGroupMemberFeeTokensParams,
  ): Promise<GenerateWithdrawPoolGroupMemberFeeTokensResult> {
    return POOL_GROUP_MEMBER_ADMIN_OPERATIONS.withdrawPoolGroupMemberFeeTokens.generate(
      this.chain,
      opts,
    )
  }
  /**
   * Signs and sends `withdraw_member_fee_tokens` with `opts.wallet` as payer and default
   * authority: withdraws a pool group member's fees in one fee token.
   * @remarks Signer: a `FEE_COLLECTOR_ROLE` holder of the group. Re-reads the group right before
   * sending.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails; a partially applied batch carries
   * `context.committedHashes`
   * @throws {@link CCTTxNotConfirmedError} if a transaction is not confirmed in time
   * @example
   * ```ts
   * await sol.withdrawPoolGroupMemberFeeTokens({
   *   poolGroupId, tokenAddress: mint, feeTokenAddress: linkMint, recipient: treasury, wallet,
   * })
   * ```
   * @see {@link EVMTokenManager.withdrawMultiTokenPoolFeeTokens} (EVM)
   */
  withdrawPoolGroupMemberFeeTokens(
    opts: ExecuteWithdrawPoolGroupMemberFeeTokensParams,
  ): Promise<ExecuteWithdrawPoolGroupMemberFeeTokensResult> {
    return POOL_GROUP_MEMBER_ADMIN_OPERATIONS.withdrawPoolGroupMemberFeeTokens.execute(
      this.chain,
      opts,
    )
  }
  /**
   * Builds the unsigned `set_member_lane_inline` transaction: writes one inline record (remote,
   * rate limits, fast-finality rate limits or `ChainConfigV2`) of a lane linked to the group.
   * @remarks The only writer of a linked lane's inline records (the per-mint lane ops refuse a
   * linked lane, `LaneConfiguredByGroup`). Omitted fields keep the lane's values. Signer:
   * `CONFIG_ROLE`, `TOKEN_MANAGER_ROLE`, or the type roles of the fields changed (remote token
   * `CONNECTION_ROLE`, pools `REMOTE_POOL_ROLE`, rate limits `RATE_LIMIT_ROLE`, fees `FEE_ROLE` /
   * `DEST_OVERHEAD_ROLE`, CCVs `SECURITY_ROLE`; finality only the first two). The lane guard
   * judges the lane (needs `getChain` when it is live). Each transaction lists `requiredSigners`.
   * Since program 2h a rate-limit write refills only a bucket whose config changes (as an EVM
   * MTTP write); a write equal to the lane's configs builds nothing (with a warning). The 2h
   * variants: `remotePools` (own pools with legacy flags and the trust record, `REMOTE_POOL_ROLE`),
   * `rateLimitBucket` (one bucket), `securityHooks` and `securityPolicyEngine` (`SECURITY_ROLE`, or
   * the group owner for a blocklist-only change and for the engine); all but the bucket need tail
   * revision 1.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @example
   * ```ts
   * const { transactions } = await sol.generateUnsignedSetPoolGroupMemberLaneInline({
   *   poolGroupId, tokenAddress: mint, remoteChainSelector,
   *   update: { kind: 'rateLimits', inbound, outbound }, getChain, payer: vault,
   * })
   * ```
   * @see {@link EVMTokenManager.generateUnsignedApplyMultiTokenPoolInlineConnectionConfigUpdates} (EVM)
   * @see {@link EVMTokenManager.generateUnsignedApplyMultiTokenPoolInlineRemotePoolConfigUpdates} (EVM)
   * @see {@link EVMTokenManager.generateUnsignedApplyMultiTokenPoolInlineRateLimitConfigUpdates} (EVM)
   * @see {@link EVMTokenManager.generateUnsignedApplyMultiTokenPoolInlineFeeConfigUpdates} (EVM)
   * @see {@link EVMTokenManager.generateUnsignedApplyMultiTokenPoolInlineDestOverheadConfigUpdates} (EVM)
   * @see {@link EVMTokenManager.generateUnsignedApplyMultiTokenPoolInlineRateLimitBucketUpdates} (EVM)
   */
  generateUnsignedSetPoolGroupMemberLaneInline(
    opts: GenerateSetPoolGroupMemberLaneInlineParams,
  ): Promise<GenerateSetPoolGroupMemberLaneInlineResult> {
    return POOL_GROUP_MEMBER_ADMIN_OPERATIONS.setPoolGroupMemberLaneInline.generate(
      this.chain,
      opts,
    )
  }
  /**
   * Signs and sends `set_member_lane_inline` with `opts.wallet` as payer and default authority:
   * writes one inline record of a lane linked to the group.
   * @remarks Signer: `CONFIG_ROLE`, `TOKEN_MANAGER_ROLE` or the type roles of the fields changed.
   * Re-reads merged and snapshotted state right before sending.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails; a partially applied batch carries
   * `context.committedHashes`
   * @throws {@link CCTTxNotConfirmedError} if a transaction is not confirmed in time
   * @example
   * ```ts
   * await sol.setPoolGroupMemberLaneInline({
   *   poolGroupId, tokenAddress: mint, remoteChainSelector,
   *   update: { kind: 'remote', remotePoolAddresses: [pool] }, getChain, wallet,
   * })
   * ```
   * @see {@link EVMTokenManager.applyMultiTokenPoolInlineConnectionConfigUpdates} (EVM)
   * @see {@link EVMTokenManager.applyMultiTokenPoolInlineRemotePoolConfigUpdates} (EVM)
   * @see {@link EVMTokenManager.applyMultiTokenPoolInlineRateLimitConfigUpdates} (EVM)
   * @see {@link EVMTokenManager.applyMultiTokenPoolInlineFeeConfigUpdates} (EVM)
   * @see {@link EVMTokenManager.applyMultiTokenPoolInlineDestOverheadConfigUpdates} (EVM)
   * @see {@link EVMTokenManager.applyMultiTokenPoolInlineRateLimitBucketUpdates} (EVM)
   */
  setPoolGroupMemberLaneInline(
    opts: ExecuteSetPoolGroupMemberLaneInlineParams,
  ): Promise<ExecuteSetPoolGroupMemberLaneInlineResult> {
    return POOL_GROUP_MEMBER_ADMIN_OPERATIONS.setPoolGroupMemberLaneInline.execute(this.chain, opts)
  }
  /**
   * Builds the unsigned `join_group` transactions: tokens join the pool group.
   * @remarks Indices are predicted (`memberIndices`); read `GroupMember` after landing before
   * using one. A join on a running chain that admits the member is refused unless the lane is
   * in `acknowledgeLiveAdmission`; a remote token another member lists on the chain is refused
   * (`REMOTE_TOKEN_SHARED`, needs `getProgramAccounts`). `expectedOwner` defaults to
   * `authority`. 2h group 3: the join binds each mint in its slot (64 bytes of rent, the signer);
   * its fee vault must be empty in its own mint and every listed fee token (`withdrawFirst` empties
   * it in the same transaction); a mint bound in another group, or that left a group not cut over,
   * is refused; the lanes it stops (its standalone lanes and its lanes in other groups) must be
   * paused or listed in `acknowledgeStoppedLanes`. Signer: the pool owner, plus a `CONFIG_ROLE` / `TOKEN_MANAGER_ROLE` holder (`groupApprover`) unless membership is open. Each
   * transaction lists `requiredSigners` and carries its compute estimate.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @example
   * ```ts
   * const { transactions } = await sol.generateUnsignedJoinPoolGroup({
   *   poolGroupId,
   *   poolGroupMembers: [{ tokenAddress: mint, remoteTokens: [{ remoteChainSelectors: [sepolia], token, decimals: 18 }] }],
   *   payer: vault,
   * })
   * ```
   * @see {@link EVMTokenManager.generateUnsignedMigrateTokenPoolToMultiTokenPool} (EVM)
   * @see {@link EVMTokenManager.generateUnsignedApplyMultiTokenPoolTokenProfileUpdates} (EVM)
   */
  generateUnsignedJoinPoolGroup(
    opts: GenerateJoinPoolGroupParams,
  ): Promise<GenerateJoinPoolGroupResult> {
    return POOL_GROUP_MEMBERSHIP_OPERATIONS.joinPoolGroup.generate(this.chain, opts)
  }
  /**
   * Signs and sends `join_group` with `opts.wallet` as payer and default authority: tokens join
   * the pool group.
   * @remarks Indices are predicted (`memberIndices`); read `GroupMember` after landing before
   * using one. A join on a running chain that admits the member is refused unless the lane is
   * in `acknowledgeLiveAdmission`; a remote token another member lists on the chain is refused
   * (`REMOTE_TOKEN_SHARED`, needs `getProgramAccounts`). `expectedOwner` defaults to
   * `authority`. 2h group 3: the join binds each mint in its slot (64 bytes of rent, the signer);
   * its fee vault must be empty in its own mint and every listed fee token (`withdrawFirst` empties
   * it in the same transaction); a mint bound in another group, or that left a group not cut over,
   * is refused; the lanes it stops (its standalone lanes and its lanes in other groups) must be
   * paused or listed in `acknowledgeStoppedLanes`. Signer: the pool owner, plus a `CONFIG_ROLE` / `TOKEN_MANAGER_ROLE` holder (`groupApprover`) unless membership is open.
   * Re-reads merged and snapshotted state right before sending.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails; a partially applied batch carries
   * `context.committedHashes`
   * @throws {@link CCTTxNotConfirmedError} if a transaction is not confirmed in time
   * @example
   * ```ts
   * const { transactions } = await sol.joinPoolGroup({
   *   poolGroupId,
   *   poolGroupMembers: [{ tokenAddress: mint, remoteTokens: [{ remoteChainSelectors: [sepolia], token, decimals: 18 }] }],
   *   wallet,
   * })
   * ```
   * @see {@link EVMTokenManager.migrateTokenPoolToMultiTokenPool} (EVM)
   * @see {@link EVMTokenManager.applyMultiTokenPoolTokenProfileUpdates} (EVM)
   */
  joinPoolGroup(opts: ExecuteJoinPoolGroupParams): Promise<ExecuteJoinPoolGroupResult> {
    return POOL_GROUP_MEMBERSHIP_OPERATIONS.joinPoolGroup.execute(this.chain, opts)
  }
  /**
   * Builds the unsigned `set_member_remote_tokens` transactions: adds, replaces or drops a
   * member's remote tokens by chain.
   * @remarks A dropped live driven lane needs `confirmDroppedLanes`; `closeDroppedLanes` closes
   * them in the same transaction (each paused outbound and listed in `confirmInFlightDrained`: a pause is not a drain). A
   * re-pointed lane keeps its token until re-synced (a follow-up). Signer: a `CONFIG_ROLE`,
   * `TOKEN_MANAGER_ROLE` or `CONNECTION_ROLE` holder; the pool owner only drops chains and alone
   * replaces the rent receiver. Each
   * transaction lists `requiredSigners` and carries its compute estimate.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @example
   * ```ts
   * const { transactions } = await sol.generateUnsignedSetPoolGroupMemberRemoteTokens({
   *   poolGroupId, removeChains: [{ tokenAddress: mint, remoteChainSelector }],
   *   confirmDroppedLanes: [{ tokenAddress: mint, remoteChainSelector }],
   *   payer: vault,
   * })
   * ```
   * @see {@link EVMTokenManager.generateUnsignedApplyMultiTokenPoolRemoteTokenAddressProviderUpdates} (EVM)
   */
  generateUnsignedSetPoolGroupMemberRemoteTokens(
    opts: GenerateSetPoolGroupMemberRemoteTokensParams,
  ): Promise<GenerateSetPoolGroupMemberRemoteTokensResult> {
    return POOL_GROUP_MEMBERSHIP_OPERATIONS.setPoolGroupMemberRemoteTokens.generate(
      this.chain,
      opts,
    )
  }
  /**
   * Signs and sends `set_member_remote_tokens` with `opts.wallet` as payer and default
   * authority: adds, replaces or drops a member's remote tokens by chain.
   * @remarks A dropped live driven lane needs `confirmDroppedLanes`; `closeDroppedLanes` closes
   * them in the same transaction (each paused outbound and listed in `confirmInFlightDrained`: a pause is not a drain). A
   * re-pointed lane keeps its token until re-synced (a follow-up). Signer: a `CONFIG_ROLE`,
   * `TOKEN_MANAGER_ROLE` or `CONNECTION_ROLE` holder; the pool owner only drops chains.
   * Re-reads merged and snapshotted state right before sending.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails; a partially applied batch carries
   * `context.committedHashes`
   * @throws {@link CCTTxNotConfirmedError} if a transaction is not confirmed in time
   * @example
   * ```ts
   * const { transactions } = await sol.setPoolGroupMemberRemoteTokens({
   *   poolGroupId, removeChains: [{ tokenAddress: mint, remoteChainSelector }],
   *   confirmDroppedLanes: [{ tokenAddress: mint, remoteChainSelector }],
   *   wallet,
   * })
   * ```
   * @see {@link EVMTokenManager.applyMultiTokenPoolRemoteTokenAddressProviderUpdates} (EVM)
   */
  setPoolGroupMemberRemoteTokens(
    opts: ExecuteSetPoolGroupMemberRemoteTokensParams,
  ): Promise<ExecuteSetPoolGroupMemberRemoteTokensResult> {
    return POOL_GROUP_MEMBERSHIP_OPERATIONS.setPoolGroupMemberRemoteTokens.execute(this.chain, opts)
  }
  /**
   * Builds the unsigned `close_group_members` transactions: closes memberships with no driven
   * lane left.
   * @remarks Rent returns to each member's rent receiver. The fee vault balances (its own mint
   * and every listed fee token) move to the group fee recipient in the same instruction, whose
   * token accounts are created first; `sweeps` predicts each (read from the landed events when
   * signed), and a gated amount stays the owner's (a warning). The token owner cannot leave while
   * the group pauses it, or while its own mint's gate would stop the sweep (`MemberFeesFrozen`); a
   * member with counted hand-linked lanes is refused (`GroupMemberHasLinkedLanes`). The slot is
   * marked `left` until the group cuts over. Signer: the pool owner (leaving), or a `CONFIG_ROLE` / `TOKEN_MANAGER_ROLE` holder. Each transaction lists `requiredSigners` and carries its compute
   * estimate.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @example
   * ```ts
   * const { transactions } = await sol.generateUnsignedClosePoolGroupMembers({
   *   poolGroupId, tokenAddresses: [mint],
   *   payer: vault,
   * })
   * ```
   * @see {@link EVMTokenManager.generateUnsignedApplyMultiTokenPoolTokenProfileUpdates} (EVM)
   */
  generateUnsignedClosePoolGroupMembers(
    opts: GenerateClosePoolGroupMembersParams,
  ): Promise<GenerateClosePoolGroupMembersResult> {
    return POOL_GROUP_MEMBERSHIP_OPERATIONS.closePoolGroupMembers.generate(this.chain, opts)
  }
  /**
   * Signs and sends `close_group_members` with `opts.wallet` as payer and default authority:
   * closes memberships with no driven lane left.
   * @remarks Rent returns to each member's rent receiver. The fee vault balances (its own mint
   * and every listed fee token) move to the group fee recipient in the same instruction, whose
   * token accounts are created first; `sweeps` predicts each (read from the landed events when
   * signed), and a gated amount stays the owner's (a warning). The token owner cannot leave while
   * the group pauses it, or while its own mint's gate would stop the sweep (`MemberFeesFrozen`); a
   * member with counted hand-linked lanes is refused (`GroupMemberHasLinkedLanes`). The slot is
   * marked `left` until the group cuts over. Signer: the pool owner (leaving), or a `CONFIG_ROLE` / `TOKEN_MANAGER_ROLE` holder. Re-reads merged and snapshotted state right before sending.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails; a partially applied batch carries
   * `context.committedHashes`
   * @throws {@link CCTTxNotConfirmedError} if a transaction is not confirmed in time
   * @example
   * ```ts
   * const { transactions } = await sol.closePoolGroupMembers({
   *   poolGroupId, tokenAddresses: [mint],
   *   wallet,
   * })
   * ```
   * @see {@link EVMTokenManager.applyMultiTokenPoolTokenProfileUpdates} (EVM)
   */
  closePoolGroupMembers(
    opts: ExecuteClosePoolGroupMembersParams,
  ): Promise<ExecuteClosePoolGroupMembersResult> {
    return POOL_GROUP_MEMBERSHIP_OPERATIONS.closePoolGroupMembers.execute(this.chain, opts)
  }
  /**
   * Builds the unsigned `set_group_fee_tokens` transactions: lists the fee tokens a leaving member's vault is swept in, besides its own mint (2h group 3).
   * @remarks Signer: a `FEE_COLLECTOR_ROLE` holder. At most 4 mints on a 2h program, 12 on 2i, each an initialized SPL Token mint or a Token-2022 mint without TransferHook, Pausable, NonTransferable, DefaultAccountState, PermanentDelegate or MintCloseAuthority (refused naming the extension); `'billing'` lists the router's enabled billing tokens. Findings name each member's vault balance the change moves at its leave, and each billing token left unlisted. Set the list before the first join: a join requires each listed vault empty. Each transaction lists `requiredSigners` and carries its compute estimate.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @example
   * ```ts
   * const { transactions } = await sol.generateUnsignedSetPoolGroupFeeTokens({
   *   poolGroupId, feeTokens: [wsol, link], payer: feeCollector,
   * })
   * ```
   */
  generateUnsignedSetPoolGroupFeeTokens(
    opts: GenerateSetPoolGroupFeeTokensParams,
  ): Promise<GenerateSetPoolGroupFeeTokensResult> {
    return POOL_GROUP_FEE_TOKEN_OPERATIONS.setPoolGroupFeeTokens.generate(this.chain, opts)
  }
  /**
   * Signs and sends `set_group_fee_tokens` with `opts.wallet` as payer and default authority: lists the fee tokens a leaving member's vault is swept in, besides its own mint (2h group 3).
   * @remarks Signer: a `FEE_COLLECTOR_ROLE` holder. At most 4 mints on a 2h program, 12 on 2i, each an initialized SPL Token mint or a Token-2022 mint without TransferHook, Pausable, NonTransferable, DefaultAccountState, PermanentDelegate or MintCloseAuthority (refused naming the extension); `'billing'` lists the router's enabled billing tokens. Findings name each member's vault balance the change moves at its leave, and each billing token left unlisted. Set the list before the first join: a join requires each listed vault empty. Re-reads state right before sending; the result's fields come from the
   * landed events.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails; a partially applied batch carries
   * `context.committedHashes`
   * @throws {@link CCTTxNotConfirmedError} if a transaction is not confirmed in time
   * @example
   * ```ts
   * await sol.setPoolGroupFeeTokens({ poolGroupId, feeTokens: 'billing', wallet })
   * ```
   */
  setPoolGroupFeeTokens(
    opts: ExecuteSetPoolGroupFeeTokensParams,
  ): Promise<ExecuteSetPoolGroupFeeTokensResult> {
    return POOL_GROUP_FEE_TOKEN_OPERATIONS.setPoolGroupFeeTokens.execute(this.chain, opts)
  }
  /**
   * Builds the unsigned `bind_group_member` transactions: binds members in their mint's slot and counts their hand-linked lanes (2h group 3).
   * @remarks Signer: the token owner, or a `CONFIG_ROLE` / `TOKEN_MANAGER_ROLE` holder (binds every member). Bind pre-2h members before they link again and before the group's cutover (`MembersNotBound`). A member's lanes go in one transaction when they fit (pass `budget.lookupTableAddresses` with a table holding them); otherwise later pages' lanes fail closed until their page lands, and must be acknowledged. The bind stops the mint's standalone lanes and its lanes in other groups at once: refused unless each is paused both ways or listed in `acknowledgeStoppedLanes`. A new slot costs 64 bytes of rent (the signer). Each transaction lists `requiredSigners` and carries its compute estimate.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @example
   * ```ts
   * const { transactions } = await sol.generateUnsignedBindPoolGroupMembers({
   *   poolGroupId, payer: configHolder,
   * })
   * ```
   */
  generateUnsignedBindPoolGroupMembers(
    opts: GenerateBindPoolGroupMembersParams,
  ): Promise<GenerateBindPoolGroupMembersResult> {
    return POOL_GROUP_BIND_OPERATIONS.bindPoolGroupMembers.generate(this.chain, opts)
  }
  /**
   * Signs and sends `bind_group_member` with `opts.wallet` as payer and default authority: binds members in their mint's slot and counts their hand-linked lanes (2h group 3).
   * @remarks Signer: the token owner, or a `CONFIG_ROLE` / `TOKEN_MANAGER_ROLE` holder (binds every member). Bind pre-2h members before they link again and before the group's cutover (`MembersNotBound`). A member's lanes go in one transaction when they fit (pass `budget.lookupTableAddresses` with a table holding them); otherwise later pages' lanes fail closed until their page lands, and must be acknowledged. The bind stops the mint's standalone lanes and its lanes in other groups at once: refused unless each is paused both ways or listed in `acknowledgeStoppedLanes`. A new slot costs 64 bytes of rent (the signer). Re-reads state right before sending; the result's fields come from the
   * landed events.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails; a partially applied batch carries
   * `context.committedHashes`
   * @throws {@link CCTTxNotConfirmedError} if a transaction is not confirmed in time
   * @example
   * ```ts
   * const { bound } = await sol.bindPoolGroupMembers({ poolGroupId, tokenAddresses: [mint], wallet })
   * ```
   */
  bindPoolGroupMembers(
    opts: ExecuteBindPoolGroupMembersParams,
  ): Promise<ExecuteBindPoolGroupMembersResult> {
    return POOL_GROUP_BIND_OPERATIONS.bindPoolGroupMembers.execute(this.chain, opts)
  }
  /**
   * Builds the unsigned `detach_member_lanes` transactions: the group closes hand-linked lanes of one chain (2h group 3, EVM removal of a token's inline records).
   * @remarks Signer: a `CONFIG_ROLE`, `TOKEN_MANAGER_ROLE` or `CONNECTION_ROLE` holder; works under any pause and after the cutover. The lanes' accounts close, rent to each token owner's wallet: the owner's inline settings are lost, and a relink starts unpaused. Always make-fail: each lane must be paused both ways or listed in `acknowledgeStoppedLanes`. A group-driven lane is closed with `closePoolGroupLanes` (`asGroupRole`). Each transaction lists `requiredSigners` and carries its compute estimate.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @example
   * ```ts
   * const { transactions } = await sol.generateUnsignedDetachPoolGroupMemberLanes({
   *   poolGroupId, remoteChainSelector, tokenAddresses: [mint], confirmDetach: true, payer: admin,
   * })
   * ```
   */
  generateUnsignedDetachPoolGroupMemberLanes(
    opts: GenerateDetachPoolGroupMemberLanesParams,
  ): Promise<GenerateDetachPoolGroupMemberLanesResult> {
    return POOL_GROUP_BIND_OPERATIONS.detachPoolGroupMemberLanes.generate(this.chain, opts)
  }
  /**
   * Signs and sends `detach_member_lanes` with `opts.wallet` as payer and default authority: the group closes hand-linked lanes of one chain (2h group 3, EVM removal of a token's inline records).
   * @remarks Signer: a `CONFIG_ROLE`, `TOKEN_MANAGER_ROLE` or `CONNECTION_ROLE` holder; works under any pause and after the cutover. The lanes' accounts close, rent to each token owner's wallet: the owner's inline settings are lost, and a relink starts unpaused. Always make-fail: each lane must be paused both ways or listed in `acknowledgeStoppedLanes`. A group-driven lane is closed with `closePoolGroupLanes` (`asGroupRole`). Re-reads state right before sending; the result's fields come from the
   * landed events.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails; a partially applied batch carries
   * `context.committedHashes`
   * @throws {@link CCTTxNotConfirmedError} if a transaction is not confirmed in time
   * @example
   * ```ts
   * await sol.detachPoolGroupMemberLanes({
   *   poolGroupId, remoteChainSelector, tokenAddresses: [mint], confirmDetach: true,
   *   acknowledgeStoppedLanes: [{ tokenAddress: mint, remoteChainSelector }], wallet,
   * })
   * ```
   */
  detachPoolGroupMemberLanes(
    opts: ExecuteDetachPoolGroupMemberLanesParams,
  ): Promise<ExecuteDetachPoolGroupMemberLanesResult> {
    return POOL_GROUP_BIND_OPERATIONS.detachPoolGroupMemberLanes.execute(this.chain, opts)
  }
  /**
   * Builds the unsigned `set_group_chain_lanes` transactions: sets a chain record's driven
   * lanes: mode, pause and subset.
   * @remarks Every field is merged and snapshotted. Enabling from `'off'` must pause the driven
   * lanes; unpausing or admitting makes lanes live: the op runs the lane check on each
   * materialized one (needs `getChain`) and refuses members made materializable on a running
   * chain unless acknowledged. Bitmap writes are bounds-checked; one split over transactions on
   * a running chain needs `acknowledgeNonAtomicBitmapWrite`. Third parties can still close a
   * lane the record stops admitting. Signer: a CONNECTION writer for lane changes; the pauser
   * or unpauser for the pause. Each transaction lists `requiredSigners` and carries its compute
   * estimate.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @example
   * ```ts
   * const { transactions } = await sol.generateUnsignedSetPoolGroupChainLanes({
   *   poolGroupId, remoteChainSelector, laneMode: 'all-members', drivenLanesPaused: true,
   *   payer: vault,
   * })
   * ```
   * @see {@link EVMTokenManager.generateUnsignedApplyMultiTokenPoolSubsetTokenUpdates} (EVM)
   */
  generateUnsignedSetPoolGroupChainLanes(
    opts: GenerateSetPoolGroupChainLanesParams,
  ): Promise<GenerateSetPoolGroupChainLanesResult> {
    return POOL_GROUP_DRIVEN_LANE_OPERATIONS.setPoolGroupChainLanes.generate(this.chain, opts)
  }
  /**
   * Signs and sends `set_group_chain_lanes` with `opts.wallet` as payer and default authority:
   * sets a chain record's driven lanes: mode, pause and subset.
   * @remarks Every field is merged and snapshotted. Enabling from `'off'` must pause the driven
   * lanes; unpausing or admitting makes lanes live: the op runs the lane check on each
   * materialized one (needs `getChain`) and refuses members made materializable on a running
   * chain unless acknowledged. Bitmap writes are bounds-checked; one split over transactions on
   * a running chain needs `acknowledgeNonAtomicBitmapWrite`. Third parties can still close a
   * lane the record stops admitting. Signer: a CONNECTION writer for lane changes; the pauser
   * or unpauser for the pause. Re-reads merged and snapshotted state right before sending.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails; a partially applied batch carries
   * `context.committedHashes`
   * @throws {@link CCTTxNotConfirmedError} if a transaction is not confirmed in time
   * @example
   * ```ts
   * const { transactions } = await sol.setPoolGroupChainLanes({
   *   poolGroupId, remoteChainSelector, laneMode: 'all-members', drivenLanesPaused: true,
   *   wallet,
   * })
   * ```
   * @see {@link EVMTokenManager.applyMultiTokenPoolSubsetTokenUpdates} (EVM)
   */
  setPoolGroupChainLanes(
    opts: ExecuteSetPoolGroupChainLanesParams,
  ): Promise<ExecuteSetPoolGroupChainLanesResult> {
    return POOL_GROUP_DRIVEN_LANE_OPERATIONS.setPoolGroupChainLanes.execute(this.chain, opts)
  }
  /**
   * Builds the unsigned `materialize_group_lanes` transactions: creates the driven lanes the
   * pool group admits (permissionless).
   * @remarks A lane created on a running chain is live at once: the op runs the lane check on
   * it (needs `getChain`); a refused lane is left out and reported. `resync` re-points existing
   * lanes, only while the chain's driven lanes are paused. Without `tokenAddresses` the members
   * are listed (`getProgramAccounts`). Signer: anyone (pays the rent, refunded on close). Each
   * transaction lists `requiredSigners` and carries its compute estimate.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @example
   * ```ts
   * const { transactions } = await sol.generateUnsignedMaterializePoolGroupLanes({
   *   poolGroupId, remoteChainSelector, getChain,
   *   payer: vault,
   * })
   * ```
   */
  generateUnsignedMaterializePoolGroupLanes(
    opts: GenerateMaterializePoolGroupLanesParams,
  ): Promise<GenerateMaterializePoolGroupLanesResult> {
    return POOL_GROUP_DRIVEN_LANE_OPERATIONS.materializePoolGroupLanes.generate(this.chain, opts)
  }
  /**
   * Signs and sends `materialize_group_lanes` with `opts.wallet` as payer and default
   * authority: creates the driven lanes the pool group admits (permissionless).
   * @remarks A lane created on a running chain is live at once: the op runs the lane check on
   * it (needs `getChain`); a refused lane is left out and reported. `resync` re-points existing
   * lanes, only while the chain's driven lanes are paused. Without `tokenAddresses` the members
   * are listed (`getProgramAccounts`). Signer: anyone (pays the rent, refunded on close).
   * Re-reads merged and snapshotted state right before sending.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails; a partially applied batch carries
   * `context.committedHashes`
   * @throws {@link CCTTxNotConfirmedError} if a transaction is not confirmed in time
   * @example
   * ```ts
   * const { transactions } = await sol.materializePoolGroupLanes({
   *   poolGroupId, remoteChainSelector, getChain,
   *   wallet,
   * })
   * ```
   */
  materializePoolGroupLanes(
    opts: ExecuteMaterializePoolGroupLanesParams,
  ): Promise<ExecuteMaterializePoolGroupLanesResult> {
    return POOL_GROUP_DRIVEN_LANE_OPERATIONS.materializePoolGroupLanes.execute(this.chain, opts)
  }
  /**
   * Builds the unsigned `close_group_lanes` transactions: closes driven lanes the pool group no
   * longer admits or the member no longer lists (permissionless).
   * @remarks Closing strands inbound in-flight messages: each lane must be paused outbound and
   * listed in `confirmInFlightDrained` (a pause is not a drain). With `asGroupRole`, a
   * `CONFIG_ROLE`, `TOKEN_MANAGER_ROLE` or `CONNECTION_ROLE` holder also closes named lanes the
   * group still admits, under any pause (2h G11); a member's opt-out of an admitted lane waits
   * while the group pauses it (`LanePausedByGroup`). Rent goes back to the lane's payer. A refused
   * lane is left out and reported. Signer: anyone. Each transaction lists `requiredSigners` and
   * carries its compute estimate.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @example
   * ```ts
   * const { transactions } = await sol.generateUnsignedClosePoolGroupLanes({
   *   poolGroupId, remoteChainSelector, tokenAddresses: [mint],
   *   payer: vault,
   * })
   * ```
   */
  generateUnsignedClosePoolGroupLanes(
    opts: GenerateClosePoolGroupLanesParams,
  ): Promise<GenerateClosePoolGroupLanesResult> {
    return POOL_GROUP_DRIVEN_LANE_OPERATIONS.closePoolGroupLanes.generate(this.chain, opts)
  }
  /**
   * Signs and sends `close_group_lanes` with `opts.wallet` as payer and default authority:
   * closes driven lanes the pool group no longer admits or the member no longer lists
   * (permissionless).
   * @remarks Closing strands inbound in-flight messages: each lane must be paused outbound and
   * listed in `confirmInFlightDrained` (a pause is not a drain). With `asGroupRole`, a
   * `CONFIG_ROLE`, `TOKEN_MANAGER_ROLE` or `CONNECTION_ROLE` holder also closes named lanes the
   * group still admits, under any pause (2h G11); a member's opt-out of an admitted lane waits
   * while the group pauses it (`LanePausedByGroup`). Rent goes back to the lane's payer. A refused
   * lane is left out and reported. Signer: anyone. Re-reads merged and snapshotted state right
   * before sending.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), `authority` does
   * not hold the gate on the decoded pool group, or a guard refuses the state; `reason` names the
   * fix
   * @throws {@link CCTOperationUnsupportedError} if the pool program lacks the pool-group feature
   * the op needs (probe result `missing`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded or its marker and tail
   * disagree
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails; a partially applied batch carries
   * `context.committedHashes`
   * @throws {@link CCTTxNotConfirmedError} if a transaction is not confirmed in time
   * @example
   * ```ts
   * const { transactions } = await sol.closePoolGroupLanes({
   *   poolGroupId, remoteChainSelector, tokenAddresses: [mint],
   *   wallet,
   * })
   * ```
   */
  closePoolGroupLanes(
    opts: ExecuteClosePoolGroupLanesParams,
  ): Promise<ExecuteClosePoolGroupLanesResult> {
    return POOL_GROUP_DRIVEN_LANE_OPERATIONS.closePoolGroupLanes.execute(this.chain, opts)
  }

  /**
   * Plans onboarding N tokens into a pool group (`create_group`, `onboardToken`'s steps, `join_group` or `init_group_lanes`, `materialize_group_lanes`, `assign_lane_policies`, the lane check).
   * @remarks `remoteTokens` is each token's exact lane set: every chain must already serve driven lanes (enable it first), or be one `solana.create` adds with a `laneMode`. A live chain is never paused: its new lanes need `solana.acknowledgeLiveAdmission`, else `blockedBy`. Plans from chain state; builds nothing.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC, with the dotted
   * path), or a step's op refuses the state; `reason` names the fix
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @example
   * ```ts
   * const { steps, blockedBy } = await sol.getMultiTokenPoolTokenOnboardingPlan({ poolGroupId, tokens: [{ tokenAddress: mint, remoteTokens }], getChain, payer: vault })
   * ```
   * @see {@link EVMTokenManager.getMultiTokenPoolTokenOnboardingPlan} (EVM)
   */
  getMultiTokenPoolTokenOnboardingPlan(
    opts: GenerateOnboardMultiTokenPoolTokensParams,
  ): Promise<PoolGroupPlan<PoolGroupOnboardingStepName>> {
    return SOLANA_MULTI_TOKEN_POOL_PLANNERS.onboarding.plan(this.chain, opts)
  }
  /**
   * Builds every ready step of plans onboarding N tokens into a pool group (`create_group`, `onboardToken`'s steps, `join_group` or `init_group_lanes`, `materialize_group_lanes`, `assign_lane_policies`, the lane check): each by its own op on current state, with every guard.
   * @remarks `remoteTokens` is each token's exact lane set: every chain must already serve driven lanes (enable it first), or be one `solana.create` adds with a `laneMode`. A live chain is never paused: its new lanes need `solana.acknowledgeLiveAdmission`, else `blockedBy`. Ready steps commute (one Squads batch: map `ready` to `toPoolGroupSquadsBatch`
   * as `{ id: step.id, transactions }`). Pass back `pendingStepHashes` and `landedStepIds`:
   * a pause is lifted only when its own pause step is listed as landed.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC, with the dotted
   * path), or a step's op refuses the state; `reason` names the fix
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @example
   * ```ts
   * const r = await sol.generateUnsignedOnboardMultiTokenPoolTokens({ poolGroupId, tokens: [{ tokenAddress: mint, remoteTokens }], getChain, payer: vault, maxReadySteps: 20, landedStepIds })
   * ```
   * @see {@link EVMTokenManager.generateUnsignedOnboardMultiTokenPoolTokens} (EVM)
   */
  generateUnsignedOnboardMultiTokenPoolTokens(
    opts: GenerateOnboardMultiTokenPoolTokensParams,
  ): Promise<GeneratePoolGroupPlanResult<PoolGroupOnboardingStepName>> {
    return SOLANA_MULTI_TOKEN_POOL_PLANNERS.onboarding.generate(this.chain, opts)
  }
  /**
   * Runs plans onboarding N tokens into a pool group (`create_group`, `onboardToken`'s steps, `join_group` or `init_group_lanes`, `materialize_group_lanes`, `assign_lane_policies`, the lane check) with `opts.wallet`: lands each ready step it is the actor of and re-plans.
   * @remarks `remoteTokens` is each token's exact lane set: every chain must already serve driven lanes (enable it first), or be one `solana.create` adds with a `laneMode`. A live chain is never paused: its new lanes need `solana.acknowledgeLiveAdmission`, else `blockedBy`. Stops at a step for another actor or a block (`blockedBy`); `onStep` and
   * `signal` apply; it lifts only the pauses it landed itself.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC, with the dotted
   * path), or a step's op refuses the state; `reason` names the fix
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails (`context.executedSteps` lists the landed steps)
   * @example
   * ```ts
   * const { steps, blockedBy } = await sol.onboardMultiTokenPoolTokens({ poolGroupId, tokens: [{ tokenAddress: mint, remoteTokens }], getChain, wallet })
   * ```
   * @see {@link EVMTokenManager.onboardMultiTokenPoolTokens} (EVM)
   */
  onboardMultiTokenPoolTokens(
    opts: ExecuteOnboardMultiTokenPoolTokensParams,
  ): Promise<ExecutePoolGroupPlanResult<PoolGroupOnboardingStepName>> {
    return SOLANA_MULTI_TOKEN_POOL_PLANNERS.onboarding.execute(this.chain, opts)
  }

  /**
   * Plans enabling a remote chain for a pool group (`add_group_chain`, `set_group_chain_policy`, the policy's chain record, member remote tokens, `set_group_chain_lanes`, materialize, assign, sync, the lane check).
   * @remarks A record in `'off'` leaves it with its driven lanes paused (the program requires it); a live record is never paused, and lanes it newly admits need `solana.acknowledgeLiveAdmission`. Plans from chain state; builds nothing.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC, with the dotted
   * path), or a step's op refuses the state; `reason` names the fix
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @example
   * ```ts
   * const { steps, blockedBy } = await sol.getMultiTokenPoolChainEnablementPlan({ poolGroupId, remoteChain, tokenAddresses: 'all-members', getChain, payer: vault })
   * ```
   * @see {@link EVMTokenManager.getMultiTokenPoolChainEnablementPlan} (EVM)
   */
  getMultiTokenPoolChainEnablementPlan(
    opts: GenerateEnableMultiTokenPoolChainParams,
  ): Promise<PoolGroupPlan<PoolGroupChainEnablementStepName>> {
    return SOLANA_MULTI_TOKEN_POOL_PLANNERS.chainEnablement.plan(this.chain, opts)
  }
  /**
   * Builds every ready step of plans enabling a remote chain for a pool group (`add_group_chain`, `set_group_chain_policy`, the policy's chain record, member remote tokens, `set_group_chain_lanes`, materialize, assign, sync, the lane check): each by its own op on current state, with every guard.
   * @remarks A record in `'off'` leaves it with its driven lanes paused (the program requires it); a live record is never paused, and lanes it newly admits need `solana.acknowledgeLiveAdmission`. Ready steps commute (one Squads batch: map `ready` to `toPoolGroupSquadsBatch`
   * as `{ id: step.id, transactions }`). Pass back `pendingStepHashes` and `landedStepIds`:
   * a pause is lifted only when its own pause step is listed as landed.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC, with the dotted
   * path), or a step's op refuses the state; `reason` names the fix
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @example
   * ```ts
   * const r = await sol.generateUnsignedEnableMultiTokenPoolChain({ poolGroupId, remoteChain, tokenAddresses: 'all-members', getChain, payer: vault, maxReadySteps: 20, landedStepIds })
   * ```
   * @see {@link EVMTokenManager.generateUnsignedEnableMultiTokenPoolChain} (EVM)
   */
  generateUnsignedEnableMultiTokenPoolChain(
    opts: GenerateEnableMultiTokenPoolChainParams,
  ): Promise<GeneratePoolGroupPlanResult<PoolGroupChainEnablementStepName>> {
    return SOLANA_MULTI_TOKEN_POOL_PLANNERS.chainEnablement.generate(this.chain, opts)
  }
  /**
   * Runs plans enabling a remote chain for a pool group (`add_group_chain`, `set_group_chain_policy`, the policy's chain record, member remote tokens, `set_group_chain_lanes`, materialize, assign, sync, the lane check) with `opts.wallet`: lands each ready step it is the actor of and re-plans.
   * @remarks A record in `'off'` leaves it with its driven lanes paused (the program requires it); a live record is never paused, and lanes it newly admits need `solana.acknowledgeLiveAdmission`. Stops at a step for another actor or a block (`blockedBy`); `onStep` and
   * `signal` apply; it lifts only the pauses it landed itself.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC, with the dotted
   * path), or a step's op refuses the state; `reason` names the fix
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails (`context.executedSteps` lists the landed steps)
   * @example
   * ```ts
   * const { steps, blockedBy } = await sol.enableMultiTokenPoolChain({ poolGroupId, remoteChain, tokenAddresses: 'all-members', getChain, wallet })
   * ```
   * @see {@link EVMTokenManager.enableMultiTokenPoolChain} (EVM)
   */
  enableMultiTokenPoolChain(
    opts: ExecuteEnableMultiTokenPoolChainParams,
  ): Promise<ExecutePoolGroupPlanResult<PoolGroupChainEnablementStepName>> {
    return SOLANA_MULTI_TOKEN_POOL_PLANNERS.chainEnablement.execute(this.chain, opts)
  }

  /**
   * Plans a token leaving its pool group (`set_lane_pause`, own fee for long linked lanes, `unlink_lanes`, `set_member_remote_tokens` with `close_group_lanes`, `close_group_members`). Destructive.
   * @remarks Each lane waits (`blockedBy`) until the remote side stopped sending and the caller lists it in `solana.confirmInFlightDrained`. No delist. Plans from chain state; builds nothing.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC, with the dotted
   * path), or a step's op refuses the state; `reason` names the fix
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @example
   * ```ts
   * const { steps, blockedBy } = await sol.getMultiTokenPoolTokenRemovalPlan({ poolGroupId, tokenAddress: mint, getChain, payer: vault })
   * ```
   * @see {@link EVMTokenManager.getMultiTokenPoolTokenRemovalPlan} (EVM)
   */
  getMultiTokenPoolTokenRemovalPlan(
    opts: GenerateRemoveMultiTokenPoolTokenParams,
  ): Promise<PoolGroupPlan<PoolGroupLeaveStepName>> {
    return SOLANA_MULTI_TOKEN_POOL_PLANNERS.tokenRemoval.plan(this.chain, opts)
  }
  /**
   * Builds every ready step of plans a token leaving its pool group (`set_lane_pause`, own fee for long linked lanes, `unlink_lanes`, `set_member_remote_tokens` with `close_group_lanes`, `close_group_members`). Destructive: each by its own op on current state, with every guard.
   * @remarks Each lane waits (`blockedBy`) until the remote side stopped sending and the caller lists it in `solana.confirmInFlightDrained`. No delist. Ready steps commute (one Squads batch: map `ready` to `toPoolGroupSquadsBatch`
   * as `{ id: step.id, transactions }`). Pass back `pendingStepHashes` and `landedStepIds`:
   * a pause is lifted only when its own pause step is listed as landed.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC, with the dotted
   * path), or a step's op refuses the state; `reason` names the fix
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @example
   * ```ts
   * const r = await sol.generateUnsignedRemoveMultiTokenPoolToken({ poolGroupId, tokenAddress: mint, getChain, payer: vault, maxReadySteps: 20, landedStepIds })
   * ```
   * @see {@link EVMTokenManager.generateUnsignedRemoveMultiTokenPoolToken} (EVM)
   */
  generateUnsignedRemoveMultiTokenPoolToken(
    opts: GenerateRemoveMultiTokenPoolTokenParams,
  ): Promise<GeneratePoolGroupPlanResult<PoolGroupLeaveStepName>> {
    return SOLANA_MULTI_TOKEN_POOL_PLANNERS.tokenRemoval.generate(this.chain, opts)
  }
  /**
   * Runs plans a token leaving its pool group (`set_lane_pause`, own fee for long linked lanes, `unlink_lanes`, `set_member_remote_tokens` with `close_group_lanes`, `close_group_members`). Destructive with `opts.wallet`: lands each ready step it is the actor of and re-plans.
   * @remarks Each lane waits (`blockedBy`) until the remote side stopped sending and the caller lists it in `solana.confirmInFlightDrained`. No delist. Stops at a step for another actor or a block (`blockedBy`); `onStep` and
   * `signal` apply; it lifts only the pauses it landed itself.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC, with the dotted
   * path), or a step's op refuses the state; `reason` names the fix
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails (`context.executedSteps` lists the landed steps)
   * @example
   * ```ts
   * const { steps, blockedBy } = await sol.removeMultiTokenPoolToken({ poolGroupId, tokenAddress: mint, getChain, wallet })
   * ```
   * @see {@link EVMTokenManager.removeMultiTokenPoolToken} (EVM)
   */
  removeMultiTokenPoolToken(
    opts: ExecuteRemoveMultiTokenPoolTokenParams,
  ): Promise<ExecutePoolGroupPlanResult<PoolGroupLeaveStepName>> {
    return SOLANA_MULTI_TOKEN_POOL_PLANNERS.tokenRemoval.execute(this.chain, opts)
  }

  /**
   * Plans closing one token's lane to one chain (destructive): the lane leaves the pool group, the
   * token's other lanes and its membership stay.
   * @remarks The plan of {@link getMultiTokenPoolTokenRemovalPlan} with
   * `solana.remoteChainSelectors: [remoteChainSelector]`: the lane waits (`blockedBy`) until the
   * remote side stopped sending and the caller lists it in `solana.confirmInFlightDrained`. To batch
   * tokens or chains, use the removal planner. Plans from chain state; builds nothing.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC, with the dotted
   * path), or a step's op refuses the state; `reason` names the fix
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @example
   * ```ts
   * const { steps, blockedBy } = await sol.getMultiTokenPoolLaneClosurePlan({ poolGroupId, tokenAddress: mint, remoteChainSelector, getChain, payer: vault })
   * ```
   * @see {@link EVMTokenManager.getMultiTokenPoolLaneClosurePlan} (EVM)
   */
  getMultiTokenPoolLaneClosurePlan(
    opts: GenerateCloseMultiTokenPoolLaneParams,
  ): Promise<PoolGroupPlan<PoolGroupLeaveStepName>> {
    return SOLANA_MULTI_TOKEN_POOL_PLANNERS.laneClosure.plan(this.chain, opts)
  }
  /**
   * Builds every ready step of closing one token's lane to one chain (destructive), each by its
   * own op on current state, with every guard.
   * @remarks Same plan as {@link getMultiTokenPoolLaneClosurePlan}. Ready steps commute (one Squads
   * batch: map `ready` to `toPoolGroupSquadsBatch` as `{ id: step.id, transactions }`). Pass back
   * `pendingStepHashes` and `landedStepIds`.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC, with the dotted
   * path), or a step's op refuses the state; `reason` names the fix
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @example
   * ```ts
   * const r = await sol.generateUnsignedCloseMultiTokenPoolLane({ poolGroupId, tokenAddress: mint, remoteChainSelector, getChain, payer: vault, landedStepIds })
   * ```
   * @see {@link EVMTokenManager.generateUnsignedCloseMultiTokenPoolLane} (EVM)
   */
  generateUnsignedCloseMultiTokenPoolLane(
    opts: GenerateCloseMultiTokenPoolLaneParams,
  ): Promise<GeneratePoolGroupPlanResult<PoolGroupLeaveStepName>> {
    return SOLANA_MULTI_TOKEN_POOL_PLANNERS.laneClosure.generate(this.chain, opts)
  }
  /**
   * Closes one token's lane to one chain with `opts.wallet` (destructive): lands each ready step it
   * is the actor of and re-plans, until done or blocked.
   * @remarks Same plan as {@link getMultiTokenPoolLaneClosurePlan}. Stops at a step for another
   * actor or a block (`blockedBy`); `onStep` and `signal` apply.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC, with the dotted
   * path), or a step's op refuses the state; `reason` names the fix
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails (`context.executedSteps` lists the landed steps)
   * @example
   * ```ts
   * const { steps, blockedBy } = await sol.closeMultiTokenPoolLane({ poolGroupId, tokenAddress: mint, remoteChainSelector, getChain, wallet })
   * ```
   * @see {@link EVMTokenManager.closeMultiTokenPoolLane} (EVM)
   */
  closeMultiTokenPoolLane(
    opts: ExecuteCloseMultiTokenPoolLaneParams,
  ): Promise<ExecutePoolGroupPlanResult<PoolGroupLeaveStepName>> {
    return SOLANA_MULTI_TOKEN_POOL_PLANNERS.laneClosure.execute(this.chain, opts)
  }
  /**
   * Plans binding a RATE_LIMIT target's decimals (`set_rate_limit_decimals`: Begin, Prove waves, Finish). Builds nothing.
   * @remarks Lanes drawing RATE_LIMIT from the target with other decimals move to inline RATE_LIMIT first (fix-first; they must be at revision 1), with the record's limit they have now written into their inline buckets in the same transaction (`strandedLimits: 'scaled'` scales it to the mint's decimals; a loosening needs `confirmLooserStrandedLimits`); `force` strands them instead (they fail every transfer once Finish lands). The session freezes links, lane creations, joins, materializations and assignments touching the target until it finishes. A drifted lane total above the stored one is repaired by the owner at Finish (raise only); one below blocks.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC, with the dotted
   * path), `force` does not list exactly the stranded lanes, or a step's op refuses the state;
   * `reason` names the fix
   * @throws {@link CCTStateChangedError} if the target's lanes changed between the read the session
   * was begun on and now (`context.next` is `cancelBindingSession`: plan again with
   * `cancelOpenSession`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @example
   * ```ts
   * const { steps, blockedBy } = await sol.getPoolGroupRateLimitDecimalsBindingPlan({ poolGroupId, payer: vault })
   * ```
   */
  getPoolGroupRateLimitDecimalsBindingPlan(
    opts: GenerateBindPoolGroupRateLimitDecimalsParams,
  ): Promise<PoolGroupPlan<PoolGroupRateLimitBindingStepName>> {
    return SOLANA_MULTI_TOKEN_POOL_PLANNERS.rateLimitBinding.plan(this.chain, opts)
  }
  /**
   * Builds every ready step of binding a RATE_LIMIT target's decimals (`set_rate_limit_decimals`), each by its own op on current state.
   * @remarks Lanes drawing RATE_LIMIT from the target with other decimals move to inline RATE_LIMIT first (fix-first; they must be at revision 1), with the record's limit they have now written into their inline buckets in the same transaction (`strandedLimits: 'scaled'` scales it to the mint's decimals; a loosening needs `confirmLooserStrandedLimits`); `force` strands them instead (they fail every transfer once Finish lands). The session freezes links, lane creations, joins, materializations and assignments touching the target until it finishes. A drifted lane total above the stored one is repaired by the owner at Finish (raise only); one below blocks. Pass back `landedStepIds`: the begin step's id seals the lane set the re-read after it compares with.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC, with the dotted
   * path), `force` does not list exactly the stranded lanes, or a step's op refuses the state;
   * `reason` names the fix
   * @throws {@link CCTStateChangedError} if the target's lanes changed between the read the session
   * was begun on and now (`context.next` is `cancelBindingSession`: plan again with
   * `cancelOpenSession`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @example
   * ```ts
   * const r = await sol.generateUnsignedBindPoolGroupRateLimitDecimals({ poolGroupId, payer: vault, landedStepIds })
   * ```
   */
  generateUnsignedBindPoolGroupRateLimitDecimals(
    opts: GenerateBindPoolGroupRateLimitDecimalsParams,
  ): Promise<GeneratePoolGroupPlanResult<PoolGroupRateLimitBindingStepName>> {
    return SOLANA_MULTI_TOKEN_POOL_PLANNERS.rateLimitBinding.generate(this.chain, opts)
  }
  /**
   * Runs the binding of a RATE_LIMIT target's decimals with `opts.wallet`: lands each ready step it is the actor of and re-plans.
   * @remarks Lanes drawing RATE_LIMIT from the target with other decimals move to inline RATE_LIMIT first (fix-first; they must be at revision 1), with the record's limit they have now written into their inline buckets in the same transaction (`strandedLimits: 'scaled'` scales it to the mint's decimals; a loosening needs `confirmLooserStrandedLimits`); `force` strands them instead (they fail every transfer once Finish lands). The session freezes links, lane creations, joins, materializations and assignments touching the target until it finishes. A drifted lane total above the stored one is repaired by the owner at Finish (raise only); one below blocks. Stops at a step for another actor or a block (`blockedBy`).
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC, with the dotted
   * path), `force` does not list exactly the stranded lanes, or a step's op refuses the state;
   * `reason` names the fix
   * @throws {@link CCTStateChangedError} if the target's lanes changed between the read the session
   * was begun on and now (`context.next` is `cancelBindingSession`: plan again with
   * `cancelOpenSession`)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails (`context.executedSteps` lists the landed steps)
   * @example
   * ```ts
   * const { steps, blockedBy } = await sol.bindPoolGroupRateLimitDecimals({ poolGroupId, wallet })
   * ```
   */
  bindPoolGroupRateLimitDecimals(
    opts: ExecuteBindPoolGroupRateLimitDecimalsParams,
  ): Promise<ExecutePoolGroupPlanResult<PoolGroupRateLimitBindingStepName>> {
    return SOLANA_MULTI_TOKEN_POOL_PLANNERS.rateLimitBinding.execute(this.chain, opts)
  }

  /**
   * Reads the 2h migration pre-flight of pool groups (every group of the program by default): per
   * group its versions and parity state, and the lists the migration meets with their fixes (flagged
   * records, decimals per RATE_LIMIT target, case (iii) lanes on empty records, the overhead drift,
   * the G1 FTF repair, lanes that fail closed once migrated, revision-0 lanes, lane total drift).
   * @remarks Read-only; works on a 2g program (before the upgrade: the fixes it lists are made with
   * SDK ≤ mttp/s7, `beforeUpgrade`) and on a 2h one. The same object the migration plan reports.
   * @throws {@link CCTParamsInvalidError} if a param is invalid, a group does not exist, or the RPC
   * refuses `getProgramAccounts` (pass `poolGroupAddresses`; the lanes need it)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @example
   * ```ts
   * const status = await sol.getPoolGroupParityStatus({ poolProgramAddress })
   * console.log(status.blockers)
   * ```
   */
  getPoolGroupParityStatus(opts: GetPoolGroupParityStatusParams): Promise<PoolGroupParityStatus> {
    return getPoolGroupParityStatus(this.chain, opts)
  }
  /**
   * Plans the 2h migration of pool groups (S8 §2.7.2): the group and records, the uniform
   * RATE_LIMIT bindings, the FTF repair and refill, the lanes, the mixed bindings, the post-check,
   * and with `cutover` the one-way cutover and the legacy clear. Builds nothing.
   * @remarks On a 2g program it stops at `awaitProgramUpgrade`, with the fixes to make before the
   * upgrade. The ordering is advisory (the permissionless steps can be run by anyone): every step
   * re-reads the state. A lane that fails closed once converted (G5) stays at revision 0 unless
   * `acknowledge.failClosedLanes` lists it, and blocks the cutover. A RATE_LIMIT target whose lanes
   * have mixed decimals binds after the lanes, at `bindingDecimals` (the plan blocks without it).
   * The legacy clear runs per record and skips, with a finding, a record a revision-0 lane still
   * reads. An interrupted FTF repair is resumed from its step id: pass back `landedStepIds`.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), or a step's op
   * refuses the state; `reason` names the fix
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @example
   * ```ts
   * const plan = await sol.getPoolGroupParityMigrationPlan({ poolProgramAddress, payer })
   * ```
   */
  getPoolGroupParityMigrationPlan(
    opts: GenerateMigratePoolGroupToParityParams,
  ): Promise<PoolGroupPlan<PoolGroupParityMigrationStepName>> {
    return SOLANA_MULTI_TOKEN_POOL_PLANNERS.parityMigration.plan(this.chain, opts)
  }
  /**
   * Builds every ready step of the 2h migration of pool groups, each by its own op on current state.
   * @remarks Pass back `landedStepIds` (the bindings seal their lane set in the begin step id, and
   * the FTF refill follows this run's repair) and, once `createPoolGroupRecordTable` landed, its
   * `created.recordLookupTable` in `solana.budget.lookupTableAddresses`.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), or a step's op
   * refuses the state; `reason` names the fix
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @example
   * ```ts
   * const r = await sol.generateUnsignedMigratePoolGroupToParity({ poolProgramAddress, payer: vault, landedStepIds })
   * ```
   */
  generateUnsignedMigratePoolGroupToParity(
    opts: GenerateMigratePoolGroupToParityParams,
  ): Promise<GeneratePoolGroupPlanResult<PoolGroupParityMigrationStepName>> {
    return SOLANA_MULTI_TOKEN_POOL_PLANNERS.parityMigration.generate(this.chain, opts)
  }
  /**
   * Runs the 2h migration of pool groups with `opts.wallet`: lands each ready step it is the actor
   * of and re-plans.
   * @remarks Stops at a step for another actor (a `crankPayer`, the owner of another group) or a
   * block (`blockedBy`): run it again with that signer. With `cutover: true` and
   * `confirmIrreversible: true` it ends with the one-way cutover once the post-check passes.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), or a step's op
   * refuses the state; `reason` names the fix
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTTxFailedError} if a transaction fails (`context.executedSteps` lists the landed steps)
   * @example
   * ```ts
   * const { steps, blockedBy } = await sol.migratePoolGroupToParity({ poolProgramAddress, wallet })
   * ```
   */
  migratePoolGroupToParity(
    opts: ExecuteMigratePoolGroupToParityParams,
  ): Promise<ExecutePoolGroupPlanResult<PoolGroupParityMigrationStepName>> {
    return SOLANA_MULTI_TOKEN_POOL_PLANNERS.parityMigration.execute(this.chain, opts)
  }

  /**
   * Reads the family-neutral view of one lane (same params and result as on EVM).
   * @remarks Read-only: needs no wallet and builds no transaction. `poolAddress` is the pool
   * program; omitted, the program of the mint's existing pool. Buckets and the fee config are what
   * the program applies (`observe_lane_group`); a standard lane of a program without pool groups is
   * read through core.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), or the mint has no
   *   pool
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @throws {@link CCTOperationUnsupportedError} if the program refuses `observe_lane_group` on a
   *   linked or driven lane
   * @example
   * ```ts
   * const result = await cct.getMultiTokenPoolLane({ tokenAddress: mint, remoteChainSelector })
   * ```
   * @see {@link EVMTokenManager.getMultiTokenPoolLane} (EVM)
   */
  getMultiTokenPoolLane(opts: SolanaMultiTokenPoolLaneParams): Promise<MultiTokenPoolLane> {
    return this.#getMultiTokenPoolLane.query(this.chain, opts)
  }

  /**
   * Runs the lane checks the router does not: kind, admission, pauses, CCV sync, long-data fee
   * floor, 32-byte EVM token bytes, the remote pool's long-data acceptance (F14), account-lock
   * budget, and mint authority.
   * @remarks Fails closed on an unread, unattested remote. The EVM side is read with the EVM reads
   * on `getChain`'s chain: the registry pool and its type, the remote lane (`getMultiTokenPoolLane`
   * on a multi-token pool: what it trusts, accepts and sends), and its token provider's verdicts on
   * what this lane sends, so both directions of the pool data format and the UID pairing are judged.
   * Mint authority is judged on burn-mint pools only.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC)
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @throws {@link CCIPError} (transient) when a remote read fails
   * @example
   * ```ts
   * const result = await cct.checkMultiTokenPoolLane({ tokenAddress: mint, remoteChainSelector, getChain })
   * ```
   * @see {@link EVMTokenManager.checkMultiTokenPoolLane} (EVM)
   */
  checkMultiTokenPoolLane(
    opts: SolanaCheckMultiTokenPoolLaneParams,
  ): Promise<MultiTokenPoolLaneCheckResult> {
    return this.#checkMultiTokenPoolLane.query(this.chain, opts)
  }

  /**
   * Quotes a transfer by simulating `get_pool_fee` with the lane's pool group records, with the
   * token fee and net amount.
   * @remarks Read-only: needs no wallet and builds no transaction. Without an enabled pool fee
   * record the router charges the FeeQuoter fallback (the token's per-chain config, else the
   * destination chain's defaults), read by simulating the FeeQuoter's
   * `get_fallback_token_transfer_fee_v2`: the quote then has `hasFeeRecord: false`, the fallback's
   * fee and overheads, and no token fee. A long lane needs an enabled record covering its pool data.
   * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC), the lane does not
   *   exist or allow the finality, or it sends long data without a fee record covering it
   * @throws {@link CCTDataDecodeError} if an account cannot be decoded
   * @throws {@link CCTOperationUnsupportedError} if the program refuses the simulation
   * @example
   * ```ts
   * const result = await cct.getMultiTokenPoolTransferQuote({ tokenAddress: mint, remoteChainSelector, amount: 1_000n })
   * ```
   * @see {@link EVMTokenManager.getMultiTokenPoolTransferQuote} (EVM)
   */
  getMultiTokenPoolTransferQuote(
    opts: SolanaGetMultiTokenPoolTransferQuoteParams,
  ): Promise<MultiTokenPoolTransferQuote> {
    return this.#getMultiTokenPoolTransferQuote.query(this.chain, opts)
  }
}

export {
  type TokenPoolType,
  SOLANA_TOKEN_POOL_TYPES,
  TOKEN_POOL_PROGRAMS,
  deriveTokenPoolSignerPda,
  isSolanaTokenPoolType,
  resolveTokenPoolProgram,
} from './programs/token-pool.ts'
export { TOKEN_AUTHORITY_TYPES } from './token/constants.ts'
export { DEFAULT_WRITABLE_INDEXES, REGISTRATION_METHODS } from './token-admin-registry/constants.ts'
export type { TransactionResult } from '../operation.ts'
export type {
  SerializeUnsignedTxOptions,
  SerializedSolanaTxEncoding,
  SolanaDurableNonce,
} from './serialize.ts'
export type * from './token/operations/index.ts'
export type * from './token-pool/operations/index.ts'
export type * from './token-admin-registry/operations/index.ts'
export {
  type ExecuteOnboardTokenParams,
  type ExecuteOnboardTokenResult,
  type ExecutedTokenOnboardingStep,
  type GenerateOnboardTokenParams,
  type GenerateOnboardTokenResult,
  type TokenOnboardingPlan,
  type TokenOnboardingRemoteChain,
  type TokenOnboardingStep,
  type TokenOnboardingStepName,
  TOKEN_ONBOARDING_STEPS,
} from './onboarding/onboard-token.ts'
export type * from './pool-group/types.ts'
export {
  type ExecuteBindPoolGroupRateLimitDecimalsParams,
  type ExecuteCloseMultiTokenPoolLaneParams,
  type ExecuteEnableMultiTokenPoolChainParams,
  type ExecuteMigratePoolGroupToParityParams,
  type ExecuteOnboardMultiTokenPoolTokensParams,
  type ExecutePoolGroupPlanResult,
  type ExecuteRemoveMultiTokenPoolTokenParams,
  type GenerateBindPoolGroupRateLimitDecimalsParams,
  type GenerateCloseMultiTokenPoolLaneParams,
  type GenerateEnableMultiTokenPoolChainParams,
  type GenerateMigratePoolGroupToParityParams,
  type GenerateOnboardMultiTokenPoolTokensParams,
  type GeneratePoolGroupPlanResult,
  type GenerateRemoveMultiTokenPoolTokenParams,
  type GetPoolGroupParityStatusParams,
  type PoolGroupChainEnablementStepName,
  type PoolGroupExecutedPlanStep,
  type PoolGroupLeaveStepName,
  type PoolGroupOnboardingCreate,
  type PoolGroupOnboardingCreateChain,
  type PoolGroupOnboardingStepName,
  type PoolGroupParityLaneItem,
  type PoolGroupParityMigrationStepName,
  type PoolGroupParityRecordRef,
  type PoolGroupParityStatus,
  type PoolGroupPlan,
  type PoolGroupRateLimitBindingStepName,
  type PoolGroupReadyStep,
  type PoolGroupRunIds,
  type SolanaBindPoolGroupRateLimitDecimalsParams,
  type SolanaCloseMultiTokenPoolLaneOptions,
  type SolanaCloseMultiTokenPoolLaneParams,
  type SolanaEnableMultiTokenPoolChainParams,
  type SolanaMigratePoolGroupToParityParams,
  type SolanaMultiTokenPoolChainRemoteToken,
  type SolanaMultiTokenPoolOnboardingToken,
  type SolanaMultiTokenPoolPlannerExecutionOptions,
  type SolanaMultiTokenPoolRemoteChainConfig,
  type SolanaMultiTokenPoolRemoteToken,
  type SolanaOnboardMultiTokenPoolTokensParams,
  type SolanaRemoveMultiTokenPoolTokenParams,
  POOL_GROUP_CHAIN_ENABLEMENT_STEPS,
  POOL_GROUP_LEAVE_STEPS,
  POOL_GROUP_ONBOARDING_STEPS,
  POOL_GROUP_PARITY_MIGRATION_STEPS,
  POOL_GROUP_RATE_LIMIT_BINDING_STEPS,
} from './pool-group/planners/types.ts'
export type * from './pool-group/write-types.ts'
export type {
  PoolGroupExternalStep,
  PoolGroupFollowUpCaller,
  PoolGroupFollowUpInputs,
  PoolGroupFollowUpOperation,
  PoolGroupFollowUpTargets,
  PoolGroupWriteFollowUp,
  PoolGroupWriteOperationName,
} from './pool-group/follow-ups.ts'
// the event reader stays internal (the runtime surface is pinned); the shapes are public
export type {
  PoolGroupFeeClaim,
  PoolGroupFeeClaimEntry,
  PoolGroupFeeClaimEvent,
  PoolGroupFeeClaimReleaseKind,
  PoolGroupFeeUnsweptSide,
} from './pool-group/fee-claim.ts'
export { poolGroupFollowUpParams } from './pool-group/follow-ups.ts'
export { withPoolGroupDurableNonce } from './pool-group/packer.ts'
export { toPoolGroupSquadsBatch, toPoolGroupSquadsTransaction } from './pool-group/squads.ts'
export { POOL_GROUP_FEATURES, POOL_GROUP_POLICY_CLASSES } from './pool-group/types.ts'
// Shared cross-family multi-token pool shapes, as on `cct/evm`.
export type * from '../multi-token-pool.ts'
export {
  MULTI_TOKEN_POOL_LANE_CHECKS,
  MULTI_TOKEN_POOL_STEP_SIGNER_KINDS,
  parseMultiTokenPoolSnapshot,
  serializeMultiTokenPoolSnapshot,
} from '../multi-token-pool.ts'
