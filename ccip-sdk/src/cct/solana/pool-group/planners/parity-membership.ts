/**
 * The 2h group-3 pre-flight lists of the migration (S9 §3.1, note 18 §1.5 items 1-8): the
 * registry, the members and their slots, the hand-linked lanes by class, the members' standalone
 * lanes, their fee vaults, the lanes the cutover stops (rules 6 and 7), the lanes the group pauses,
 * the left slots, the `State` layouts and the chain capacity. All reads, so they run on 2g too (no
 * tail there: every member reads unbound; a 2g registry is version 1 or absent).
 *
 * The read ({@link readGroupMembership}) and the lists ({@link applyGroupMembership}, pure) are
 * apart, so the goldens feed a fake read.
 *
 * @packageDocumentation
 */

import { PublicKey } from '@solana/web3.js'

import type { SolanaChain } from '../../../../solana/index.ts'
import { getMultipleAccountsInfoPaged } from '../../../../solana/utils.ts'
import { deriveTokenPoolConfigPda } from '../../programs/token-pool.ts'
import {
  type PoolGroupStateTail,
  poolGroupPdas,
  poolStateAllowListLen,
  readStateGroupTail,
  stateTailForStage,
} from '../accounts.ts'
import { type PoolGroupLaneState, type Unread, isUnread, lanePauses } from '../lane.ts'
import { listPoolGroupMembers } from '../operations/common.ts'
import { enabledBillingTokens, poolProgramRouter } from '../operations/fee-tokens.ts'
import { listPoolGroupMemberFeeBalances } from '../operations/member-admin.ts'
import {
  cutOverGroups,
  listMintLanes,
  listMintV1OnlyLanes,
  mapLimit,
} from '../operations/member-slots.ts'
import { vaultFrozen } from '../operations/membership.ts'
import { registryView } from '../operations/token-membership.ts'
import { poolGroupProgramStage } from '../program.ts'
import { cutoverMembershipRule, laneOpenDirections } from '../remote-lane.ts'
import type { PoolGroupRegistry } from '../types.ts'
import type { PoolGroupParityStatus } from './types.ts'

/** Everything the membership lists of one group read (a plain value: the goldens fake it). @internal */
export type GroupMembershipRead = {
  /** The group. */
  group: string
  /** Its parity cutover passed. */
  parityCutover: boolean
  /** Its chains and its named policies' chains. */
  chains: number
  policyChains: { policyId: number; chains: number }[]
  registry: PoolGroupRegistry | null
  /** The `GroupMember` mints. */
  members: string[]
  /** Every member's and linked mint's `State` tail (`null`: no `State` of the program). */
  tails: Map<string, PoolGroupStateTail | null>
  /** The group's lanes, as read. */
  lanes: readonly (PoolGroupLaneState | null | Unread)[]
  /** Per member: its standalone lanes (`ChainConfigV2` without a group, and 1.6-only ones). */
  standalone: Map<string, { selector: bigint; v1Only: boolean }[]>
  /** Per member: its vault balances, and whether the vault account is frozen. */
  vaults: Map<string, { feeTokenAddress: string; amount: bigint; frozen: boolean }[]>
  /** The groups among the left slots' groups that cut over. */
  cutOver: Set<string>
  /** The router's enabled billing tokens (`null`: not read). */
  billing: string[] | null
}

const STATE_FIX =
  'the pool State has bytes no 2h layout explains (std or std + 64): every group-tail path refuses the mint (InvalidStateLayout). It cannot be fixed through the SDK: report it to the program team'

/**
 * Reads one group's membership lists.
 * @param lanes - The group's lanes, as the pre-flight read them.
 * @param laneMints - The mints of those lanes.
 * @throws {@link CCTParamsInvalidError} if the RPC refuses `getProgramAccounts`
 * @internal
 */
export async function readGroupMembership(
  operation: string,
  chain: SolanaChain,
  program: PublicKey,
  group: {
    address: PublicKey
    parityCutover: boolean
    chains: number
    policyChains: { policyId: number; chains: number }[]
  },
  lanes: readonly (PoolGroupLaneState | null | Unread)[],
  laneMints: readonly string[],
  billing: string[] | null,
): Promise<GroupMembershipRead> {
  const g = group.address
  const [registryInfo] = await getMultipleAccountsInfoPaged(chain.connection, [
    poolGroupPdas.groupRegistry(program, g),
  ])
  let registry: PoolGroupRegistry | null = null
  try {
    registry = registryView(registryInfo, poolGroupPdas.groupRegistry(program, g), program)
  } catch {
    registry = null // a registry that does not decode: listed as none (the cutover op refuses it)
  }
  const members = (await listPoolGroupMembers(operation, chain, program, g)).map(({ member }) =>
    String(member.mint),
  )
  const mints = [...new Set([...members, ...laneMints])]
  const infos = await getMultipleAccountsInfoPaged(
    chain.connection,
    mints.map((m) => deriveTokenPoolConfigPda(program, new PublicKey(m))),
  )
  const tails = new Map<string, PoolGroupStateTail | null>()
  const stage = await poolGroupProgramStage(chain, program)
  mints.forEach((m, i) => {
    const info = infos[i]
    if (!info?.owner.equals(program)) return tails.set(m, null)
    try {
      // the pre-flight judges the tail as this program reads it (2h: exactly std + 64)
      tails.set(
        m,
        stateTailForStage(readStateGroupTail(info.data, poolStateAllowListLen(info.data)), stage),
      )
    } catch {
      tails.set(m, { layout: 'invalid', extraBytes: 0 })
    }
  })
  // per member, at most 2 at a time: its standalone lanes (by mint, and 1.6-only) and its vault
  const standalone = new Map<string, { selector: bigint; v1Only: boolean }[]>()
  const vaults = new Map<string, { feeTokenAddress: string; amount: bigint; frozen: boolean }[]>()
  await mapLimit(members, 2, async (m) => {
    const mint = new PublicKey(m)
    const listed = await listMintLanes(operation, chain, program, mint)
    const v1 = await listMintV1OnlyLanes(
      chain,
      program,
      mint,
      new Set(listed.map((l) => l.remoteChainSelector)),
    )
    standalone.set(m, [
      ...listed
        .filter((l) => !l.ext?.poolGroupAddress)
        .map((l) => ({ selector: l.remoteChainSelector, v1Only: false })),
      ...v1.map((selector) => ({ selector, v1Only: true })),
    ])
    const balances = await listPoolGroupMemberFeeBalances(chain, program, mint)
    const accounts = await getMultipleAccountsInfoPaged(
      chain.connection,
      balances.map((b) => new PublicKey(b.tokenAccount)),
    )
    vaults.set(
      m,
      balances.map((b, i) => ({
        feeTokenAddress: b.feeTokenAddress,
        amount: b.amount,
        frozen: vaultFrozen(accounts[i]),
      })),
    )
  })
  const leftGroups = [...tails.values()].flatMap((t) =>
    t?.layout === 'group64' && t.left ? [t.group] : [],
  )
  return {
    group: g.toBase58(),
    parityCutover: group.parityCutover,
    chains: group.chains,
    policyChains: group.policyChains,
    registry,
    members,
    tails,
    lanes,
    standalone,
    vaults,
    cutOver: await cutOverGroups(chain, program, leftGroups),
    billing,
  }
}

/**
 * The router's enabled billing tokens for the registries' coverage (`null` when they cannot be
 * read: the list is informational). @internal
 */
export async function readBillingTokens(
  chain: SolanaChain,
  program: PublicKey,
): Promise<string[] | null> {
  const router = await poolProgramRouter(chain, program).catch(() => undefined)
  if (!router) return null
  return enabledBillingTokens(chain, router).catch(() => null)
}

/**
 * Fills the membership lists of one group (pure over what was read).
 * @param lanesOfMint - Program-wide: each mint's groups (for `mintsInTwoGroups`).
 * @internal
 */
export function applyGroupMembership(
  status: PoolGroupParityStatus,
  read: GroupMembershipRead,
  groupsOfMint: ReadonlyMap<string, ReadonlySet<string>>,
): void {
  const G = read.group
  const slotOf = (mint: string) => {
    const t = read.tails.get(mint)
    return t?.layout === 'group64' ? t : null
  }
  status.registries.push({
    poolGroupAddress: G,
    version: read.registry?.version ?? null,
    memberCount: read.registry?.memberCount ?? 0,
    boundMemberCount: read.registry?.boundMemberCount ?? 0,
    feeTokens: read.registry?.feeTokens ?? [],
    unlistedBillingTokens: read.billing
      ? read.billing.filter((t) => !(read.registry?.feeTokens ?? []).includes(t))
      : null,
  })
  for (const m of read.members) {
    const slot = slotOf(m)
    const bound = !!slot?.member && slot.group === G
    status.members.push({
      poolGroupAddress: G,
      tokenAddress: m,
      status: bound ? 'bound' : slot?.member ? 'boundElsewhere' : slot?.left ? 'left' : 'unbound',
      ...(slot && slot.group !== G && { slotGroup: slot.group }),
      linkedLaneCount: bound ? slot.linkedLaneCount : 0,
    })
    for (const l of read.standalone.get(m) ?? [])
      status.memberStandaloneLanes.push({
        tokenAddress: m,
        remoteChainSelector: l.selector,
        poolGroupAddress: G,
        v1Only: l.v1Only,
      })
    const listed = new Set([m, ...(read.registry?.feeTokens ?? [])])
    for (const v of read.vaults.get(m) ?? [])
      status.feeVaults.push({
        poolGroupAddress: G,
        tokenAddress: m,
        feeTokenAddress: v.feeTokenAddress,
        amount: v.amount,
        listed: listed.has(v.feeTokenAddress),
        frozen: v.frozen,
      })
  }
  for (const s of read.lanes) {
    if (!s || isUnread(s) || s.ext?.poolGroupAddress !== G) continue
    const key = { tokenAddress: s.mint.toBase58(), remoteChainSelector: s.selector }
    const open = laneOpenDirections(s)
    const live = !!open && (open.outbound || open.inbound)
    if (!s.ext.groupDriven) {
      const slot = slotOf(key.tokenAddress)
      status.handLinkedLanes.push({
        ...key,
        poolGroupAddress: G,
        class:
          slot?.member && slot.group === G
            ? 'member'
            : slot?.member
              ? 'otherGroupMember'
              : 'nonMember',
        counted: s.ext.memberCounted,
        live,
      })
      const { pausedOutbound, pausedInbound } = lanePauses(s)
      if (pausedOutbound || pausedInbound)
        status.pausedOwnerExits.push({ ...key, poolGroupAddress: G })
    }
    if (!read.parityCutover && live) {
      const rule = cutoverMembershipRule(s)
      if (rule === 6) status.cutoverMembershipStops.push({ ...key, poolGroupAddress: G })
      if (rule === 7) status.subsetStops.push({ ...key, poolGroupAddress: G })
    }
  }
  for (const [m, t] of read.tails) {
    if (t?.layout === 'invalid' && !status.stateLayout.some((x) => x.tokenAddress === m))
      status.stateLayout.push({ tokenAddress: m, extraBytes: t.extraBytes, fix: STATE_FIX })
    if (t?.layout === 'group64' && t.left && !status.leftSlots.some((x) => x.tokenAddress === m))
      status.leftSlots.push({
        tokenAddress: m,
        poolGroupAddress: t.group,
        cutOver: read.cutOver.has(t.group) || (t.group === G && read.parityCutover),
      })
    const groups = groupsOfMint.get(m)
    if (groups && groups.size > 1 && !status.mintsInTwoGroups.some((x) => x.tokenAddress === m))
      status.mintsInTwoGroups.push({ tokenAddress: m, poolGroupAddresses: [...groups].sort() })
  }
  if (read.chains > 24)
    status.chainCapacity.push({ poolGroupAddress: G, policyId: null, chains: read.chains })
  for (const p of read.policyChains)
    if (p.chains > 24)
      status.chainCapacity.push({ poolGroupAddress: G, policyId: p.policyId, chains: p.chains })
}
