/**
 * The typed follow-up map (round 7, note 45 decision 3): a follow-up's `inputs` are the target op's
 * own params, so the follow-up runs as `ops[operation].generate(chain, { ...ref, payer, ...inputs })`.
 *
 * @packageDocumentation
 */

import type { POOL_GROUP_BIND_OPERATIONS } from './operations/bind-members.ts'
import type { POOL_GROUP_BINDING_OPERATIONS } from './operations/binding.ts'
import type { POOL_GROUP_CHAIN_OPERATIONS } from './operations/chains.ts'
import type { POOL_GROUP_DRIVEN_LANE_OPERATIONS } from './operations/driven-lanes.ts'
import type { POOL_GROUP_FEE_TOKEN_OPERATIONS } from './operations/fee-tokens.ts'
import type { POOL_GROUP_EXIT_OPERATIONS } from './operations/group-exit.ts'
import type { POOL_GROUP_FENCE_OPERATIONS } from './operations/group-sync.ts'
import type { POOL_GROUP_HOOK_OPERATIONS } from './operations/hook-writes.ts'
import type { POOL_GROUP_LANE_OPERATIONS } from './operations/lanes.ts'
import type { POOL_GROUP_LIFECYCLE_OPERATIONS } from './operations/lifecycle.ts'
import type { POOL_GROUP_MEMBER_ADMIN_OPERATIONS } from './operations/member-admin.ts'
import type { POOL_GROUP_MEMBER_CCV_OPERATIONS } from './operations/member-ccvs.ts'
import type { POOL_GROUP_MEMBER_POLICY_OPERATIONS } from './operations/member-policies.ts'
import type { POOL_GROUP_MEMBERSHIP_OPERATIONS } from './operations/membership.ts'
import type { POOL_GROUP_MIGRATION_OPERATIONS } from './operations/migration.ts'
import type { POOL_GROUP_PAUSE_OPERATIONS } from './operations/pauses.ts'
import type { POOL_GROUP_POLICY_OPERATIONS } from './operations/policies.ts'
import type { POOL_GROUP_PROVIDER_OPERATIONS } from './operations/providers.ts'
import type { POOL_GROUP_RECORD_OPERATIONS } from './operations/record-entries.ts'
import type { POOL_GROUP_MEMBER_STATE_OPERATIONS } from './operations/router-rmn.ts'
import type { POOL_GROUP_SECURITY_OPERATIONS } from './operations/security.ts'
import type { POOL_GROUP_TOKEN_PAUSE_OPERATIONS } from './operations/token-pause.ts'
import type { GenerateBindPoolGroupRateLimitDecimalsParams } from './planners/types.ts'
import type { PoolGroupLaneKey } from './types.ts'
import type { PoolGroupFollowUp } from './write-types.ts'

/** Every pool-group write op, by name. */
export type PoolGroupWriteOperations = typeof POOL_GROUP_BIND_OPERATIONS &
  typeof POOL_GROUP_BINDING_OPERATIONS &
  typeof POOL_GROUP_CHAIN_OPERATIONS &
  typeof POOL_GROUP_DRIVEN_LANE_OPERATIONS &
  typeof POOL_GROUP_FEE_TOKEN_OPERATIONS &
  typeof POOL_GROUP_EXIT_OPERATIONS &
  typeof POOL_GROUP_FENCE_OPERATIONS &
  typeof POOL_GROUP_HOOK_OPERATIONS &
  typeof POOL_GROUP_LANE_OPERATIONS &
  typeof POOL_GROUP_LIFECYCLE_OPERATIONS &
  typeof POOL_GROUP_MEMBER_ADMIN_OPERATIONS &
  typeof POOL_GROUP_MEMBER_CCV_OPERATIONS &
  typeof POOL_GROUP_MEMBER_POLICY_OPERATIONS &
  typeof POOL_GROUP_MEMBERSHIP_OPERATIONS &
  typeof POOL_GROUP_MIGRATION_OPERATIONS &
  typeof POOL_GROUP_PAUSE_OPERATIONS &
  typeof POOL_GROUP_POLICY_OPERATIONS &
  typeof POOL_GROUP_PROVIDER_OPERATIONS &
  typeof POOL_GROUP_RECORD_OPERATIONS &
  typeof POOL_GROUP_MEMBER_STATE_OPERATIONS &
  typeof POOL_GROUP_SECURITY_OPERATIONS &
  typeof POOL_GROUP_TOKEN_PAUSE_OPERATIONS

/** A pool-group write op's name. */
export type PoolGroupWriteOperationName = Extract<keyof PoolGroupWriteOperations, string>

/**
 * The params of every op a follow-up can name: the write ops' `generate` params, and the planners
 * a follow-up names (`bindPoolGroupRateLimitDecimals`, the planner entry of the binding).
 */
export type PoolGroupFollowUpTargets = {
  [K in PoolGroupWriteOperationName]: Parameters<PoolGroupWriteOperations[K]['generate']>[1]
} & {
  bindPoolGroupRateLimitDecimals: GenerateBindPoolGroupRateLimitDecimalsParams
}

/** The name of an op a follow-up can run. */
export type PoolGroupFollowUpOperation = Extract<keyof PoolGroupFollowUpTargets, string>

/** The signing form's params, the caller's alone (`payer` or `wallet`, the budget, a snapshot). */
type SignerKey = 'payer' | 'budget' | 'expectedSnapshot'
/** The group a follow-up runs on: the caller's ref, which a follow-up may name. */
type RefKey = 'poolProgramAddress' | 'poolGroupAddress' | 'expectedOwner'

/** `poolGroupId` names the group of a ref (the caller's); `createPoolGroup`'s own id is a param. */
type GroupIdKey<P> = 'poolGroupAddress' extends keyof P ? 'poolGroupId' : never

/**
 * A follow-up's `inputs` for op `K`: every param of the op but the signing form's and the group ref
 * (which it may name), so `{ ...ref, payer, ...inputs }` (or `wallet`) is the op's params.
 */
export type PoolGroupFollowUpInputs<K extends PoolGroupFollowUpOperation> = Omit<
  PoolGroupFollowUpTargets[K],
  SignerKey | RefKey | GroupIdKey<PoolGroupFollowUpTargets[K]>
> &
  Partial<Pick<PoolGroupFollowUpTargets[K], RefKey & keyof PoolGroupFollowUpTargets[K]>>

/**
 * Steps a follow-up or a runbook names that are not pool-group write ops: reads, lookup tables
 * (`ccip-sdk` table ops) and actions outside the SDK.
 */
export type PoolGroupExternalStep =
  | 'createLookupTable'
  | 'extendLookupTable'
  | 'checkMultiTokenPoolLane'
  | 'getMultiTokenPoolLane'
  | 'getPoolGroupLanes'
  | 'confirmInFlightDrained'
  | 'confirmOutboundDrained'
  | 'dropAndUnlink'
  | 'resolveMemberLanes'

/**
 * A follow-up to the pool-group write op `K`. `inputs` are runnable: `{ ...ref, payer, ...inputs }`
 * is the op's params. When the write cannot know all of them (a value only the caller chooses, named
 * in `reason`), `knownInputs` carries the ones it knows instead, and `context` any data that is not a
 * param (e.g. the value a write left unstamped).
 */
export type PoolGroupWriteFollowUp<K extends PoolGroupFollowUpOperation> = {
  /** The op to run. */
  operation: K
  /** Why. */
  reason: string
  /** Its params without the caller's: pass them back to the op as they are. */
  inputs?: PoolGroupFollowUpInputs<K>
  /** The params known, when not all are: the caller adds the rest (`reason` names them). */
  knownInputs?: Partial<PoolGroupFollowUpInputs<K>>
  /** Data for the caller that is not a param of the op. */
  context?: Record<string, unknown>
}

/**
 * The lane-copy CCV sync of one chain record: the group's (`syncPoolGroupCCVs`) or, with
 * `policyId`, the named policy's (`syncPoolGroupPolicyCCVs`). Without `tokenAddresses`, every lane
 * on the record not yet synced.
 * @internal
 */
export function ccvSyncFollowUp(
  policyId: number | null | undefined,
  remoteChainSelector: bigint,
  reason: string,
  tokenAddresses?: string[],
): PoolGroupFollowUp {
  const lanes = { remoteChainSelector, ...(tokenAddresses && { tokenAddresses }) }
  return policyId === null || policyId === undefined
    ? { operation: 'syncPoolGroupCCVs', reason, inputs: lanes }
    : { operation: 'syncPoolGroupPolicyCCVs', reason, inputs: { ...lanes, policyId } }
}

/**
 * Lanes grouped by chain, in first-seen order: the ops on driven lanes take one chain and its mints
 * (`remoteChainSelector`, `tokenAddresses`), so a follow-up over lanes of several chains is one
 * follow-up per chain.
 * @internal
 */
export function lanesByChain(
  lanes: readonly PoolGroupLaneKey[],
): { remoteChainSelector: bigint; tokenAddresses: string[] }[] {
  const byChain = new Map<bigint, string[]>()
  for (const l of lanes)
    byChain.set(l.remoteChainSelector, [
      ...(byChain.get(l.remoteChainSelector) ?? []),
      l.tokenAddress,
    ])
  return [...byChain].map(([remoteChainSelector, tokenAddresses]) => ({
    remoteChainSelector,
    tokenAddresses: [...new Set(tokenAddresses)],
  }))
}

/**
 * A follow-up, typed where it is built (a literal inside a conditional spread is not checked
 * against {@link PoolGroupFollowUp} otherwise).
 * @internal
 */
export const followUp = (step: PoolGroupFollowUp): PoolGroupFollowUp => step
