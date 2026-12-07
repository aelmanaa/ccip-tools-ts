/**
 * 2i b1: the lane resync (`assign_lane_policies` with `follow_member`): a member's lanes follow its
 * policy assignment only after it; until then a lane with a member-following type is stale
 * (`LaneAssignmentStale`, fail closed).
 */

import { BN } from '@coral-xyz/anchor'
import { type TransactionInstruction, PublicKey, SystemProgram } from '@solana/web3.js'

import type { LaneRecordType } from '../../../../chain.ts'
import type { SolanaChain } from '../../../../solana/index.ts'
import {
  deriveTokenPoolChainConfigOverridePda,
  deriveTokenPoolChainConfigV2Pda,
} from '../../../../solana/token-pool.ts'
import { getMultipleAccountsInfoPaged } from '../../../../solana/utils.ts'
import type { MultiTokenPoolLaneFinding } from '../../../multi-token-pool.ts'
import {
  deriveTokenPoolChainConfigPda,
  deriveTokenPoolConfigPda,
} from '../../programs/token-pool.ts'
import { type PoolGroupLaneExt, poolGroupPdas } from '../accounts.ts'
import { POLICY_TYPE_INDEX, POOL_GROUP_POLICY_TYPES } from '../decode.ts'
import { type PoolGroupLaneState, isUnread } from '../lane.ts'
import { createPoolGroupProgram } from '../program.ts'
import type { PoolGroupLaneKey } from '../types.ts'
import type { ParsedPoolGroupRef } from './common.ts'
import { readPoolGroupLaneStates } from './lane.ts'
import { meta } from './lanes.ts'
import { eventAccounts } from './write-common.ts'

// ─── staleness (b1: lanes follow their member after a resync) ─────────────────────────────────

/**
 * Whether a lane type follows its member (`ChainConfigV2Ext::follows_member`): its `member_types`
 * bit is set (a resync wrote it), or it reads the group default. @internal
 */
export const followsMember = (
  ext: Pick<PoolGroupLaneExt, 'memberTypes' | 'typeSource'>,
  type: LaneRecordType,
): boolean =>
  ((ext.memberTypes >> POLICY_TYPE_INDEX[type]) & 1) === 1 ||
  ext.typeSource[type].kind === 'default'

/**
 * Whether a linked lane is stale (`require_assignment_current`): it has a type that follows its
 * member, and its assignment epoch is not the member's (the `State` tail's, while the tail binds the
 * mint to the lane's group). A resync (`resyncPoolGroupMemberLanes`, permissionless) makes it
 * current. @internal
 */
export function poolGroupLaneStale(
  ext: Pick<
    PoolGroupLaneExt,
    'memberTypes' | 'typeSource' | 'assignmentEpoch' | 'poolGroupAddress'
  >,
  tail: { group: string; member: boolean; assignmentEpoch: number } | null | undefined,
): boolean {
  if (!tail?.member || tail.group !== ext.poolGroupAddress) return false
  if (!POOL_GROUP_POLICY_TYPES.some((type) => followsMember(ext, type))) return false
  return ext.assignmentEpoch !== tail.assignmentEpoch
}

/**
 * The named records a resync of `ext` passes on `selector`: the ones the lane references now (its
 * policy slots) and the member's records of every type the lane follows. @internal
 */
export function resyncRecords(
  program: PublicKey,
  group: PublicKey,
  selector: bigint,
  ext: Pick<PoolGroupLaneExt, 'memberTypes' | 'typeSource' | 'policySlots'>,
  policyIds: readonly (number | null)[],
): PublicKey[] {
  const before = ext.policySlots.flatMap((p) =>
    p ? [poolGroupPdas.policyChain(program, new PublicKey(p), selector)] : [],
  )
  const after = POOL_GROUP_POLICY_TYPES.flatMap((type) => {
    const id = policyIds[POLICY_TYPE_INDEX[type]]
    return followsMember(ext, type) && id !== null && id !== undefined
      ? [poolGroupPdas.policyChain(program, poolGroupPdas.policy(program, group, id), selector)]
      : []
  })
  const seen = new Set<string>()
  return [...before, ...after].filter((k) => {
    const s = k.toBase58()
    if (seen.has(s)) return false
    seen.add(s)
    return true
  })
}

/** One lane to resync: its key, its accounts and its records. @internal */
export type ResyncLane = {
  key: PoolGroupLaneKey
  mint: PublicKey
  selector: bigint
  records: PublicKey[]
}

/**
 * The resync instruction of `lanes` (one chain): `assign_lane_policies` with `follow_member`, the
 * records the lanes reference before and after (writable), then per lane `[State, ChainConfig (w),
 * ChainConfigV2 (w), FTF override (w), GroupMember]`. Permissionless; `payer` signs and pays any
 * growth. @internal
 */
export async function resyncInstruction(
  chain: SolanaChain,
  ref: Pick<ParsedPoolGroupRef, 'program' | 'group'>,
  payer: PublicKey,
  selector: bigint,
  lanes: readonly ResyncLane[],
): Promise<TransactionInstruction> {
  const records = [
    ...new Map(lanes.flatMap((l) => l.records).map((r) => [r.toBase58(), r])).values(),
  ]
  return createPoolGroupProgram(chain, ref.program, payer)
    .methods.assignLanePolicies({
      remoteChainSelector: new BN(selector.toString()),
      // a resync builds the assignment from each lane's member (`follow_sources`): these are unread
      typeSource: [0, 0, 0, 0, 0, 0],
      policySlots: [PublicKey.default, PublicKey.default, PublicKey.default, PublicKey.default],
      recordCount: records.length,
      trustedPoolsSource: null,
      extraPolicySlots: [PublicKey.default, PublicKey.default],
      followMember: true,
    })
    .accountsStrict({
      group: ref.group,
      groupChainPolicy: poolGroupPdas.groupChain(ref.program, ref.group, selector),
      authority: payer,
      systemProgram: SystemProgram.programId,
      ...eventAccounts(ref.program),
    })
    .remainingAccounts([
      ...records.map((r) => meta(r, true)),
      ...lanes.flatMap((l) => [
        meta(deriveTokenPoolConfigPda(ref.program, l.mint), false),
        meta(deriveTokenPoolChainConfigPda(ref.program, selector, l.mint), true),
        meta(deriveTokenPoolChainConfigV2Pda(ref.program, selector, l.mint), true),
        meta(deriveTokenPoolChainConfigOverridePda(ref.program, selector, l.mint), true),
        meta(poolGroupPdas.groupMember(ref.program, l.mint), false),
      ]),
    ])
    .instruction()
}

/**
 * The lanes of `members` to resync (every chain of the group, linked to it, at tail revision 1),
 * with the records a resync passes, given the members' refs after an assignment; lanes whose
 * member record is missing on their chain (`PolicyRecordMissing`: no resync can make them current)
 * are listed apart. @internal
 */
export async function memberResyncLanes(
  chain: SolanaChain,
  ref: Pick<ParsedPoolGroupRef, 'program' | 'group'>,
  selectors: readonly bigint[],
  members: readonly { mint: PublicKey; policyIds: readonly (number | null)[] }[],
): Promise<{
  lanes: ResyncLane[]
  unresyncable: { lane: PoolGroupLaneKey; reason: string }[]
}> {
  const keys = members.flatMap((m) => selectors.map((selector) => ({ m, selector })))
  const states = await readPoolGroupLaneStates(
    chain,
    ref.program,
    keys.map(({ m, selector }) => ({ mint: m.mint, selector })),
  )
  const candidates = keys.flatMap(({ m, selector }, i) => {
    const s: PoolGroupLaneState | null | undefined =
      states[i] && !isUnread(states[i]) ? states[i] : null
    const ext = s?.ext
    if (!ext || ext.poolGroupAddress !== ref.group.toBase58() || ext.extRevision < 1) return []
    return [
      {
        key: { tokenAddress: m.mint.toBase58(), remoteChainSelector: selector },
        mint: m.mint,
        selector,
        records: resyncRecords(ref.program, ref.group, selector, ext, m.policyIds),
      },
    ]
  })
  const all = [
    ...new Map(candidates.flatMap((c) => c.records).map((r) => [r.toBase58(), r])).values(),
  ]
  const infos = await getMultipleAccountsInfoPaged(chain.connection, all)
  const missing = new Set(all.filter((_, i) => !infos[i]).map((r) => r.toBase58()))
  const lanes: ResyncLane[] = []
  const unresyncable: { lane: PoolGroupLaneKey; reason: string }[] = []
  for (const c of candidates) {
    const gone = c.records.find((r) => missing.has(r.toBase58()))
    if (gone)
      unresyncable.push({
        lane: c.key,
        reason: `the record ${gone.toBase58()} it would follow does not exist on chain ${c.selector} (PolicyRecordMissing): create it, or the token owner drops the chain and closes the lane (or the group owner closes it)`,
      })
    else lanes.push(c)
  }
  return { lanes, unresyncable }
}

/** The resync instructions of `lanes`, one per chain. @internal */
export async function resyncInstructions(
  chain: SolanaChain,
  ref: Pick<ParsedPoolGroupRef, 'program' | 'group'>,
  payer: PublicKey,
  lanes: readonly ResyncLane[],
): Promise<TransactionInstruction[]> {
  const bySelector = new Map<bigint, ResyncLane[]>()
  for (const l of lanes) bySelector.set(l.selector, [...(bySelector.get(l.selector) ?? []), l])
  return Promise.all(
    [...bySelector].map(([selector, list]) => resyncInstruction(chain, ref, payer, selector, list)),
  )
}

/** The `LANE_ASSIGNMENT_STALE` warning of one lane. @internal */
export const staleFinding = (
  lane: PoolGroupLaneKey,
  reason: string,
): MultiTokenPoolLaneFinding => ({
  check: 'LANE_ASSIGNMENT_STALE',
  severity: 'warning',
  tokenAddress: lane.tokenAddress,
  remoteChainSelector: lane.remoteChainSelector,
  reason,
})
