/**
 * Where a pool group stands on the 2h → 2i upgrade (`getPoolGroup2iState`): the program's stage,
 * the group's and lanes' shapes, the runbook steps left in their required order, and the writers
 * that end the rollback window (P-L N8, P-T runbook).
 *
 * @packageDocumentation
 */

import type { PublicKey } from '@solana/web3.js'

import type { SolanaChain } from '../../../../solana/index.ts'
import { getMultipleAccountsInfoPaged } from '../../../../solana/utils.ts'
import { CCTParamsInvalidError } from '../../../errors.ts'
import { SolanaQuery } from '../../query.ts'
import { parsePublicKey } from '../../validate.ts'
import {
  GROUP_EXT_2I_REVISION,
  LANE_FLAG_DRIVER,
  LANE_FLAG_RATE_LIMIT_SYNCED,
  groupExt2i,
  poolGroupPdas,
} from '../accounts.ts'
import { POOL_GROUP_POLICY_TYPES, toBigInt } from '../decode.ts'
import { isFencedGroup } from '../fence.ts'
import { type PoolGroupLaneState, isUnread } from '../lane.ts'
import { laneOnMintCopy } from '../mint-ccv.ts'
import {
  type ParsedPoolGroupRef,
  decodeOwned,
  parsePoolGroupRef,
  readPoolGroup,
  validateSelector,
} from '../operations/common.ts'
import { readPoolGroupLaneStates } from '../operations/lane.ts'
import { GROUP_HAS_REMOTE_TOKEN_SOURCE } from '../operations/providers.ts'
import { poolGroupLaneStale } from '../operations/resync.ts'
import { poolGroupProgramStage, stageAtLeast } from '../program.ts'
import type {
  GetPoolGroup2iStateParams,
  GetPoolGroup2iStateResult,
  PoolGroupLane2iState,
} from '../types.ts'
import type { PoolGroupFollowUp } from '../write-types.ts'

/**
 * The 2i writers that end the 2h → 2i rollback window (P-L recheck N8, P-T runbook): once one of
 * them writes 2i state, the program cannot be rolled back to 2h without losing it. Permissionless
 * ones can be run by anyone at any time after the upgrade. `detect` lists what each leaves behind.
 * @internal
 */
export const POOL_GROUP_2I_WRITERS = [
  {
    instruction: 'stamp_lane_rate_limits',
    permissionless: true,
    leaves: 'RATE_LIMIT_SYNCED lanes',
  },
  {
    instruction: 'init_lane_ftf_buckets',
    permissionless: true,
    leaves: "overrides holding the record's FTF configs",
  },
  {
    instruction: 'materialize_group_lanes',
    permissionless: true,
    leaves: 'RATE_LIMIT_SYNCED driven lanes',
  },
  { instruction: 'prove_lane_uid', permissionless: true, leaves: 'verified lane UIDs' },
  { instruction: 'link_lanes', permissionless: false, leaves: 'RATE_LIMIT_SYNCED lanes' },
  { instruction: 'init_group_lanes', permissionless: false, leaves: 'RATE_LIMIT_SYNCED lanes' },
  {
    instruction: 'assign_lane_policies',
    permissionless: false,
    leaves: 'stamped lanes, revision-2 lanes (a4 lock)',
  },
  { instruction: 'reset_lane_buckets', permissionless: false, leaves: 'RATE_LIMIT_SYNCED lanes' },
  { instruction: 'unlink_lanes (own_limits)', permissionless: false, leaves: 'own limits set' },
  {
    instruction: 'grant_role (fifth holder)',
    permissionless: false,
    leaves: 'GroupRoleGrant accounts',
  },
  {
    instruction: 'set_group_providers',
    permissionless: false,
    leaves: 'ProviderConfig, Group.ext',
  },
  { instruction: 'set_send_budget', permissionless: false, leaves: 'WIDE records' },
  {
    instruction: 'set_policy_remote_pool_entry',
    permissionless: false,
    leaves: 'PolicyRemotePoolEntry accounts',
  },
  { instruction: 'group_exit', permissionless: false, leaves: 'exit notices, released slots' },
  // 2i b1
  {
    instruction: 'assign_member_policies',
    permissionless: false,
    leaves: 'version-2 GroupMember policy refs, assignment epochs',
  },
  {
    instruction: 'set_group_chain_lanes (policy_id)',
    permissionless: false,
    leaves: 'named records in a lane mode',
  },
  // 2i b2
  { instruction: 'group_fence', permissionless: false, leaves: 'GroupSync, a fenced group' },
  { instruction: 'sync_group_records', permissionless: true, leaves: 'stamped fenced records' },
  // 2i b3a: past P-L's layout for good (FR.6 rollback floor)
  {
    instruction: 'sync_member_ccvs',
    permissionless: true,
    leaves: 'State sections (mint CCV copy), CCV_FROM_MINT lanes',
  },
] as const

/** @internal */
export type PoolGroup2iState = GetPoolGroup2iStateResult

/**
 * Reads where a pool group and the named lanes stand between 2h and 2i (`detect2iState`): the
 * program's stage, the group's shape, the records' versions, each lane's revision and stamp, and
 * the runbook steps left in their required order. Read-only, one group read plus one batch per
 * account kind.
 *
 * @param lanes - The lanes to classify (none: the group and its records only).
 * @internal
 */
export async function readPoolGroup2iState(
  chain: SolanaChain,
  ref: ParsedPoolGroupRef,
  lanes: readonly { mint: PublicKey; selector: bigint }[] = [],
  operation = 'getPoolGroup2iState',
): Promise<PoolGroup2iState> {
  const programStage = await poolGroupProgramStage(chain, ref.program)
  const { group } = await readPoolGroup(operation, chain, ref)
  const ext = groupExt2i(group)
  const selectors = group.chainSelectors.map(toBigInt)
  const recordKeys = selectors.map((s) => poolGroupPdas.groupChain(ref.program, ref.group, s))
  const [recordInfos, states] = await Promise.all([
    getMultipleAccountsInfoPaged(chain.connection, recordKeys),
    readPoolGroupLaneStates(chain, ref.program, lanes),
  ])
  const records = recordKeys.flatMap((key, i) => {
    const info = recordInfos[i]
    if (!info) return []
    const r = decodeOwned('groupChainPolicy', info, key, ref.program)
    return [
      {
        remoteChainSelector: selectors[i]!,
        version: r.version,
        saturatedReleases: r.saturatedReleases,
        sendBudgetMode: r.sendBudgetMode === 1 ? ('wide' as const) : ('narrow' as const),
        uidFactoryGeneration: r.uidFactoryGeneration,
        remotePoolEntryCount: r.remotePoolEntryCount,
      },
    ]
  })
  const laneStates = states.flatMap((s): PoolGroupLane2iState[] =>
    s && !isUnread(s) && s.ext?.poolGroupAddress === ref.group.toBase58() ? [lane2iState(s)] : [],
  )
  const v1PolicyIds = await v1NamedPolicies(chain, ref, group.nextPolicyId)
  return {
    programStage,
    groupShape: group.ext.extRevision === GROUP_EXT_2I_REVISION ? '2i' : '2h',
    ext: {
      extRevision: ext.extRevision,
      wideRecordCount: ext.wideRecordCount,
      nextAssignmentEpoch: ext.nextAssignmentEpoch,
      roleGrantCount: ext.roleGrantCount,
      uidFactoryGeneration: ext.uidFactoryGeneration,
      providerFlags: ext.providerFlags,
      fenceFlags: ext.fenceFlags,
    },
    fenced: isFencedGroup(group),
    hasRoleGrants: ext.roleGrantCount > 0,
    hasRemoteTokenSource: (ext.providerFlags & GROUP_HAS_REMOTE_TOKEN_SOURCE) !== 0,
    maxBpsFee10000: group.maxBpsFee >= 10_000,
    records: records.map(({ remotePoolEntryCount: _e, ...r }) => r),
    lanes: laneStates,
    steps: runbookSteps(records, laneStates, v1PolicyIds, {
      memberSync: stageAtLeast(programStage, '2i-b3a'),
    }),
    rollbackWindow:
      group.ext.extRevision === GROUP_EXT_2I_REVISION ||
      records.some(
        (r) => r.remotePoolEntryCount || r.sendBudgetMode === 'wide' || r.uidFactoryGeneration,
      ) ||
      laneStates.some((l) => l.synced || l.revision >= 2 || l.ccvFromMint || l.stateSections)
        ? 'closed'
        : laneStates.length
          ? 'open'
          : 'unknown',
    rollbackFloor: laneStates.some((l) => l.stateSections) ? 'P-L' : null,
    pinnedDrivenLanes: laneStates
      .filter((l) => l.pinnedDriven2h)
      .map((l) => ({ tokenAddress: l.tokenAddress, remoteChainSelector: l.remoteChainSelector })),
  }
}

/** One linked lane's 2i facts. @internal */
export function lane2iState(
  s: Pick<PoolGroupLaneState, 'mint' | 'selector' | 'ext' | 'v2' | 'ftfOverride' | 'token'>,
): PoolGroupLane2iState {
  const ext = s.ext!
  const fee = s.v2?.lane.fee
  return {
    tokenAddress: s.mint.toBase58(),
    remoteChainSelector: s.selector,
    revision: ext.extRevision,
    synced: (ext.laneFlags & LANE_FLAG_RATE_LIMIT_SYNCED) !== 0,
    ccvInlineLockedUntil: ext.ccvInlineLockedUntil,
    // only when the override was read and is not the group's (unread: not claimed)
    needsFtfBuckets:
      ext.typeSource.rateLimit.kind !== 'inline' &&
      (s.ftfOverride === 'missing' || s.ftfOverride === 'standard'),
    feeBps10000:
      !!fee && (fee.finalityTransferFeeBps >= 10_000 || fee.fastFinalityTransferFeeBps >= 10_000),
    memberTypes: ext.memberTypes,
    driver: (ext.laneFlags & LANE_FLAG_DRIVER) !== 0,
    pinnedDriven2h:
      ext.groupDriven &&
      ext.memberTypes === 0 &&
      // review 33-B m-2: any type not on the group default (a named slot or inline) loses the
      // follow-member admission
      POOL_GROUP_POLICY_TYPES.some((type) => ext.typeSource[type].kind !== 'default'),
    ccvFromMint: laneOnMintCopy(ext),
    securityFromRecord: ext.typeSource.security.kind !== 'inline',
    ...(s.token && {
      stale: poolGroupLaneStale(ext, s.token.slot),
      stateSections: (s.token.slot?.suffixBytes ?? 0) > 0,
    }),
  }
}

/**
 * The runbook steps left (P-T post-upgrade runbook, pure), as follow-ups in their required order:
 * `migratePoolGroupRecords` for version-1 records (the stampers need migrated records), then
 * `initPoolGroupLaneFtfBuckets` for lanes on a record without a governed FTF override, then
 * `migratePoolGroupLanes` for revision-0 lanes (the crank refuses them), then
 * `stampPoolGroupLaneRateLimits` for every unstamped lane, one follow-up per chain.
 * @internal
 */
export function runbookSteps(
  records: readonly { remoteChainSelector: bigint; version: number }[],
  lanes: readonly PoolGroupLane2iState[],
  v1PolicyIds: readonly number[] = [],
  opts: { memberSync?: boolean } = {},
): PoolGroupFollowUp[] {
  const byChain = (
    operation: string,
    reason: string,
    of: readonly PoolGroupLane2iState[],
  ): PoolGroupFollowUp[] =>
    [...new Set(of.map((l) => l.remoteChainSelector))].map((remoteChainSelector) => ({
      operation,
      reason,
      inputs: {
        remoteChainSelector,
        tokenAddresses: of
          .filter((l) => l.remoteChainSelector === remoteChainSelector)
          .map((l) => l.tokenAddress),
      },
    }))
  const oldRecords = records.filter((r) => r.version < 2).map((r) => r.remoteChainSelector)
  // one follow-up in the op's own params (`group`, `policyIds`), recheck N5
  const migrate: PoolGroupFollowUp[] =
    oldRecords.length || v1PolicyIds.length
      ? [
          {
            operation: 'migratePoolGroupRecords',
            reason: `version-1 (2g-era) records the 2i stampers need migrated: ${[
              ...(oldRecords.length
                ? [`the group's chain records of ${oldRecords.join(', ')}`]
                : []),
              ...(v1PolicyIds.length ? [`named policies ${v1PolicyIds.join(', ')}`] : []),
            ].join('; ')}`,
            inputs: { group: oldRecords.length > 0, policyIds: [...v1PolicyIds] },
          },
        ]
      : []
  return [
    ...migrate,
    ...byChain(
      'initPoolGroupLaneFtfBuckets',
      'these lanes take RATE_LIMIT from a record and have no governed FTF override',
      lanes.filter((l) => l.needsFtfBuckets),
    ),
    ...byChain(
      'migratePoolGroupLanes',
      'these linked lanes are at revision 0: the stamp crank refuses them',
      lanes.filter((l) => l.revision === 0),
    ),
    ...byChain(
      'stampPoolGroupLaneRateLimits',
      'these linked lanes are not stamped: they keep the 2h no-refill rule until stamped; stamp them before any older client resets their buckets',
      lanes.filter((l) => !l.synced),
    ),
    // 2i b3a (36-B S11 item 8, review B m-11): the first flagging is the member sync; lanes with
    // SECURITY from a record not yet on the mint copy
    ...(opts.memberSync
      ? memberSyncStep(
          lanes.filter((l) => l.securityFromRecord && !l.ccvFromMint && l.revision > 0),
        )
      : []),
  ]
}

/** The first member sync of the lanes' members (one per SECURITY source; permissionless). */
function memberSyncStep(lanes: readonly PoolGroupLane2iState[]): PoolGroupFollowUp[] {
  if (!lanes.length) return []
  return [
    {
      operation: 'syncPoolGroupMemberCCVs',
      reason:
        "these lanes take SECURITY from a record and still read their own lane copy: run the member sync for each SECURITY source their members are assigned (the group's records, then each named policy) to move them onto the mint-level copy (one crank per source per change instead of one per lane). The first sync raises the rollback floor past P-L (FR.6)",
      inputs: { tokenAddresses: [...new Set(lanes.map((l) => l.tokenAddress))] },
    },
  ]
}

type ParsedStateRead = { ref: ParsedPoolGroupRef; lanes: { mint: PublicKey; selector: bigint }[] }

/** Where a pool group and its lanes stand between 2h and 2i (`detect2iState`). */
export class GetPoolGroup2iState extends SolanaQuery<
  GetPoolGroup2iStateParams,
  GetPoolGroup2iStateResult,
  ParsedStateRead
> {
  readonly name = 'getPoolGroup2iState'

  /** @throws {@link CCTParamsInvalidError} if a param is invalid */
  protected prepare(params: GetPoolGroup2iStateParams): ParsedStateRead {
    const lanes = params.lanes ?? []
    if (!Array.isArray(lanes))
      throw new CCTParamsInvalidError(this.name, 'lanes', 'must be an array')
    return {
      ref: parsePoolGroupRef(this.name, params),
      lanes: lanes.map((l, i) => ({
        mint: parsePublicKey(this.name, `lanes[${i}].tokenAddress`, l.tokenAddress),
        selector: validateSelector(
          this.name,
          `lanes[${i}].remoteChainSelector`,
          l.remoteChainSelector,
        ),
      })),
    }
  }

  /** The program's stage, the group, its records and the lanes read. */
  protected read(chain: SolanaChain, { ref, lanes }: ParsedStateRead) {
    return readPoolGroup2iState(chain, ref, lanes, this.name)
  }
}

/**
 * The named policies with a version-1 `Policy` or chain record (what `migratePoolGroupRecords`
 * migrates for them), by id.
 * @internal
 */
async function v1NamedPolicies(
  chain: SolanaChain,
  ref: ParsedPoolGroupRef,
  nextPolicyId: number,
): Promise<number[]> {
  if (!nextPolicyId) return []
  const ids = Array.from({ length: nextPolicyId }, (_, i) => i)
  const addresses = ids.map((id) => poolGroupPdas.policy(ref.program, ref.group, id))
  const infos = await getMultipleAccountsInfoPaged(chain.connection, addresses)
  const policies = ids.flatMap((id, i) => {
    const info = infos[i]
    return info
      ? [
          {
            id,
            address: addresses[i]!,
            policy: decodeOwned('policy', info, addresses[i]!, ref.program),
          },
        ]
      : []
  })
  const recordKeys = policies.flatMap((p) =>
    p.policy.chainSelectors.map((s) => ({
      id: p.id,
      key: poolGroupPdas.policyChain(ref.program, p.address, toBigInt(s)),
    })),
  )
  const recordInfos = await getMultipleAccountsInfoPaged(
    chain.connection,
    recordKeys.map((r) => r.key),
  )
  const v1 = new Set(policies.filter((p) => p.policy.version < 2).map((p) => p.id))
  recordKeys.forEach((r, i) => {
    const info = recordInfos[i]
    if (info && decodeOwned('policyChainRecord', info, r.key, ref.program).version < 2) v1.add(r.id)
  })
  return [...v1].sort((a, b) => a - b)
}
