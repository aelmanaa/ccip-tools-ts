/**
 * Membership (S5, 2g roles in S7): `join_group`, `set_member_remote_tokens`, `close_group_members`.
 * Program of record: chainlink-ccip-solana 61671e4, `burnmint-token-pool/src/instructions/groups/members.rs`.
 * 2g: a closed group's join is approved by a `CONFIG_ROLE` / `TOKEN_MANAGER_ROLE` holder
 * (`group_approver`) and needs a fee recipient and an empty in-token fee vault; remote-token
 * changes are CONNECTION's (the pool owner only drops chains); a leave sweeps the in-token fees.
 *
 * A join hands the pool group's owner and admins its tokens' driven-lane CONNECTION, so the group's
 * owner must be `expectedOwner` (defaults to `authority`) and the result echoes who can change what
 * the lanes trust. A join or a member's new chain on a running chain that admits it makes its lane
 * materializable by anyone at once: refused unless acknowledged (live admission). A member's remote
 * token another member already lists on that chain is refused (`REMOTE_TOKEN_SHARED`).
 *
 * @packageDocumentation
 */

import { BN } from '@coral-xyz/anchor'
import { type TransactionInstruction, PublicKey, SystemProgram } from '@solana/web3.js'

import type { SolanaChain } from '../../../../solana/index.ts'
import { getMultipleAccountsInfoPaged } from '../../../../solana/utils.ts'
import { CCTParamsInvalidError } from '../../../errors.ts'
import type { SolanaGenerateParams } from '../../operation.ts'
import { deriveTokenAdminRegistryPda } from '../../programs/router.ts'
import { parsePublicKey } from '../../validate.ts'
import {
  type GroupChainPolicyAccount,
  type PoolGroupMemberAccount,
  GROUP_CHAIN_POLICY_FIXED_LEN,
  decodePoolGroupMember,
  decodePoolGroupRegistry,
  poolGroupPdas,
} from '../accounts.ts'
import { decodeParity, decodeSections } from '../decode.ts'
import { type PoolGroupLaneState, isUnread } from '../lane.ts'
import { createPoolGroupProgram } from '../program.ts'
import { passesGate, requireGate, roleBit } from '../roles.ts'
import type { PoolGroupLaneKey } from '../types.ts'
import { type PoolGroupWritePlan, PoolGroupWriteOperation } from '../write-operation.ts'
import type {
  ClosePoolGroupMembersParams,
  JoinPoolGroupParams,
  JoinPoolGroupResult,
  PoolGroupFollowUp,
  PoolGroupGuardOptions,
  PoolGroupUnsignedResult,
  SetPoolGroupMemberRemoteTokensParams,
  SetPoolGroupMemberRemoteTokensResult,
} from '../write-types.ts'
import {
  type ParsedPoolGroupRef,
  decodeOwned,
  decodeOwnedData,
  listPoolGroupMembers,
  parseTokenAddresses,
  readPoolGroup,
} from './common.ts'
import { readPoolGroupLaneStates } from './lane.ts'
import { feeVaultTokenAccount, laneBatchItems, meta, missingFeeVaults } from './lanes.ts'
import {
  type CloseLaneEntry,
  type MemberChains,
  CLOSE_MEMBER_ACCOUNTS,
  admitsLive,
  chainRunsDriven,
  closeLaneEntry,
  feeVaultBalances,
  memberChainsOf,
  memberEntriesOf,
  memberFeeSweeps,
  parseMemberChains,
  pausedBothWays,
  publicRemoteTokens,
  rentOwnerOf,
  requireAdmissionAcknowledged,
  requireDrained,
  requireJoinFees,
  requireOwnRemoteTokens,
  requireRentReceiver,
} from './members-common.ts'
import { requireNoBindingSession, requireRateLimitDecimals } from './parity-guards.ts'
import {
  groupOfPausedLaneIx,
  pausedLaneInstructions,
  pausedLanePdas,
  pausedLanesOf,
} from './paused-lanes.ts'
import {
  type ParsedGroupWrite,
  decodeOne,
  eventAccounts,
  everyLane,
  field,
  fittedItems,
  keyField,
  laneId,
  membershipApprover,
  optionalSigner,
  parseGroupWrite,
  parseLaneKeys,
  poolGroupTrustOf,
  proposalBase,
  readPoolStates,
  requireExpectedGroupOwner,
  sealLanes,
  signerRole,
  unsealLanes,
} from './write-common.ts'

/** The members of the group (`getProgramAccounts`, fails closed), with their chains. */
async function groupMembers(
  operation: string,
  chain: SolanaChain,
  ref: ParsedPoolGroupRef,
): Promise<{ mint: string; member: PoolGroupMemberAccount; chains: MemberChains }[]> {
  const members = await listPoolGroupMembers(operation, chain, ref.program, ref.group, {
    param: 'connection',
    fix: 'checking that no other member lists the same remote token needs it; use an RPC that serves getProgramAccounts',
  })
  return members.map(({ member }) => ({
    mint: member.mint,
    member,
    chains: memberChainsOf(member),
  }))
}

/** The chain records of `selectors` that exist, by chain, with their raw data. */
async function chainRecords(
  chain: SolanaChain,
  ref: ParsedPoolGroupRef,
  selectors: readonly bigint[],
): Promise<Map<bigint, { record: GroupChainPolicyAccount; data: Buffer }>> {
  const addresses = selectors.map((s) => poolGroupPdas.groupChain(ref.program, ref.group, s))
  const infos = await getMultipleAccountsInfoPaged(chain.connection, addresses)
  const out = new Map<bigint, { record: GroupChainPolicyAccount; data: Buffer }>()
  selectors.forEach((s, i) => {
    const info = infos[i]
    if (info)
      out.set(s, {
        record: decodeOwned('groupChainPolicy', info, addresses[i]!, ref.program),
        data: info.data,
      })
  })
  return out
}

/** The admission state a snapshot keeps: each named chain record's mode and pauses. */
const admissionExpected = (
  records: Map<bigint, { record: GroupChainPolicyAccount; data: Buffer }>,
) =>
  [...records].map(([s, { record, data }]) => [
    s,
    Object.keys(record.laneMode)[0],
    record.drivenLanesPaused,
    record.groupPaused,
    record.pausedOutbound && record.pausedInbound,
    data.subarray(GROUP_CHAIN_POLICY_FIXED_LEN).toString('hex'),
  ])

/** The CONNECTION pools of each chain record, for the trust echo. */
const trustedPools = (records: Map<bigint, { record: GroupChainPolicyAccount }>) =>
  [...records].map(([remoteChainSelector, { record }]) => ({
    remoteChainSelector,
    addresses: decodeSections(record.policy, 0n, remoteChainSelector).connection.remotePools.map(
      (p) => p.address,
    ),
  }))

// ─── join_group ──────────────────────────────────────────────────────────────────────────────

type JoinEntry = { mint: PublicKey; chains: MemberChains }

/** The result fields a join adds: the predicted indices and the trust echo. */
type JoinExtra = JoinPoolGroupResult & Pick<PoolGroupUnsignedResult, 'poolGroupTrust'>

type ParsedJoin = ParsedGroupWrite & {
  rentReceiver?: PublicKey
  entries: JoinEntry[]
  groupApprover?: PublicKey
  acknowledged: PoolGroupLaneKey[]
}

/** Tokens join a pool group (batched): the pool owner signs, with a group approver unless open. */
export class JoinPoolGroup extends PoolGroupWriteOperation<
  JoinPoolGroupParams,
  ParsedJoin,
  JoinExtra
> {
  readonly name = 'joinPoolGroup'

  /** @throws {@link CCTParamsInvalidError} if a param is invalid */
  protected override prepare(params: SolanaGenerateParams<JoinPoolGroupParams>): ParsedJoin {
    const members: unknown = params.poolGroupMembers
    if (!Array.isArray(members) || !members.length)
      throw new CCTParamsInvalidError(this.name, 'poolGroupMembers', 'must be a non-empty array')
    const entries = members.map((m: unknown, i): JoinEntry => ({
      mint: parsePublicKey(
        this.name,
        `poolGroupMembers[${i}].tokenAddress`,
        Reflect.get(Object(m), 'tokenAddress'),
      ),
      chains: parseMemberChains(
        this.name,
        `poolGroupMembers[${i}].remoteTokens`,
        Reflect.get(Object(m), 'remoteTokens'),
      ),
    }))
    if (new Set(entries.map((e) => e.mint.toBase58())).size !== entries.length)
      throw new CCTParamsInvalidError(this.name, 'poolGroupMembers', 'must name each token once')
    return {
      ...parseGroupWrite(this.name, params),
      entries,
      ...(params.rentReceiver !== undefined && {
        rentReceiver: parsePublicKey(this.name, 'rentReceiver', params.rentReceiver),
      }),
      ...(params.groupApprover !== undefined && {
        groupApprover: parsePublicKey(this.name, 'groupApprover', params.groupApprover),
      }),
      acknowledged: parseLaneKeys(
        this.name,
        'acknowledgeLiveAdmission',
        params.acknowledgeLiveAdmission,
      ),
    }
  }

  /**
   * `join_group`, as many members per instruction as one transaction fits (a member's missing fee
   * vault token account created first). Indices are predicted from the registry in this order.
   * @throws {@link CCTParamsInvalidError} if the group's owner is not `expectedOwner`, `authority`
   *   does not own a pool, a token is a member already, the rent receiver cannot be credited, a
   *   remote token is another member's, or a running chain admits a member unacknowledged
   */
  protected async plan(
    chain: SolanaChain,
    parsed: ParsedJoin,
  ): Promise<PoolGroupWritePlan<JoinExtra>> {
    const { ref, authority, entries } = parsed
    const rentReceiver = parsed.rentReceiver ?? authority
    const registryAddress = poolGroupPdas.groupRegistry(ref.program, ref.group)
    const memberAddresses = entries.map((e) => poolGroupPdas.groupMember(ref.program, e.mint))
    const {
      group,
      extras: [registryInfo, receiverInfo, ...memberInfos],
    } = await readPoolGroup(this.name, chain, { program: ref.program, group: ref.group }, [
      registryAddress,
      rentReceiver,
      ...memberAddresses,
    ])
    requireExpectedGroupOwner(this.name, group.owner, ref.expectedOwner ?? authority)
    requireRentReceiver(this.name, rentReceiver, receiverInfo)
    const owner = membershipApprover(
      this.name,
      group,
      parsed.groupApprover,
      authority,
      parsed.budget,
    )
    entries.forEach((e, i) => {
      const info = memberInfos[i]
      if (info?.owner.equals(ref.program))
        throw new CCTParamsInvalidError(
          this.name,
          `poolGroupMembers[${i}].tokenAddress`,
          `${e.mint.toBase58()} is a member of ${decodePoolGroupMember(info.data, memberAddresses[i]!.toBase58()).poolGroupAddress} already: a mint is a member of one group at a time`,
        )
    })
    const pools = await readPoolStates(
      this.name,
      chain,
      ref.program,
      entries.map((e) => e.mint),
      authority,
    )
    // 2h: a binding session freezes joins; group-driven lanes take RATE_LIMIT from the group,
    // which must be bound to each joining mint's decimals (members.rs:300-309)
    requireNoBindingSession(this.name, group)
    const binding = decodeParity(group.parity).rateLimitDecimals
    pools.forEach((pool, i) =>
      requireRateLimitDecimals(
        this.name,
        `poolGroupMembers[${i}].tokenAddress`,
        binding,
        entries[i]!.mint.toBase58(),
        pool.state.decimals,
        'the pool group',
      ),
    )
    requireJoinFees(this.name, group, await feeVaultBalances(chain, ref.program, pools))
    const next = registryInfo
      ? decodePoolGroupRegistry(
          decodeOwnedData(registryInfo, registryAddress, ref.program),
          registryAddress.toBase58(),
        ).nextMemberIndex
      : 0
    const memberIndices = Object.fromEntries(entries.map((e, i) => [e.mint.toBase58(), next + i]))
    requireOwnRemoteTokens(
      this.name,
      'poolGroupMembers',
      entries.map((e) => ({ mint: e.mint.toBase58(), chains: e.chains })),
      await groupMembers(this.name, chain, ref),
    )
    const records = await chainRecords(chain, ref, [
      ...new Set(entries.flatMap((e) => [...e.chains.keys()])),
    ])
    const admitted = entries.flatMap((e) =>
      [...e.chains.keys()].flatMap((s) => {
        const r = records.get(s)
        return r && admitsLive(r.record, r.data, memberIndices[e.mint.toBase58()]!)
          ? [{ tokenAddress: e.mint.toBase58(), remoteChainSelector: s }]
          : []
      }),
    )
    requireAdmissionAcknowledged(this.name, admitted, parsed.acknowledged)
    const indexSensitive = joinIndexSensitive(
      entries.map((e) => [...e.chains.keys()]),
      records,
    )
    const client = createPoolGroupProgram(chain, ref.program, parsed.payer)
    const lanes = entries.map((e, i) => {
      const pool = pools[i]!
      return {
        mint: e.mint,
        entry: { mint: e.mint, remoteTokens: memberEntriesOf(e.chains) },
        metas: [
          meta(pool.address, true), // 2h group 3: the join writes the bound `State` tail
          meta(memberAddresses[i]!, true),
          meta(deriveTokenAdminRegistryPda(pool.state.router, e.mint), false),
          meta(feeVaultTokenAccount(ref.program, pool), false),
        ],
      }
    })
    const items = await laneBatchItems(
      this.name,
      chain,
      parsed,
      lanes,
      (chunk) =>
        client.methods
          .joinGroup({ rentReceiver, members: chunk.map((l) => l.entry) })
          .accountsStrict({
            group: ref.group,
            groupRegistry: registryAddress,
            groupApprover: owner,
            authority,
            systemProgram: SystemProgram.programId,
            ...eventAccounts(ref.program),
          })
          .remainingAccounts([meta(rentReceiver, true), ...chunk.flatMap((l) => l.metas)])
          .instruction(),
      {
        [authority.toBase58()]: 'pool-owner',
        ...(owner && !owner.equals(authority) && { [owner.toBase58()]: 'pool-group-role' }),
      },
      await missingFeeVaults(chain, ref.program, parsed.payer, pools),
    )
    return {
      group: ref.group,
      items: items.map((item, i) => ({
        ...item,
        createdPdas: [
          ...(i === 0 && !registryInfo ? [registryAddress] : []),
          ...item.tokenAddresses.map((m) =>
            poolGroupPdas.groupMember(ref.program, new PublicKey(m)),
          ),
        ],
      })),
      judge: { failsClosedSeverity: 'error' },
      // the items do not fit one simulated transaction together; a join changes no lane, so each
      // is judged on its own (found at 10 members on the fork)
      judgeEach: items.length > 1,
      expected: {
        'group.owner': group.owner.toBase58(),
        'group.openMembership': group.openMembership,
        ...(indexSensitive && { 'registry.nextMemberIndex': next }),
        'group.feeRecipient': group.admin.feeRecipient.toBase58(),
        'chains.admission': admissionExpected(records),
        ...sealLanes('acknowledgeLiveAdmission', parsed.acknowledged),
      },
      goingLive: admitted,
      extra: {
        memberIndices,
        poolGroupTrust: poolGroupTrustOf(group, trustedPools(records)),
      },
    }
  }

  /** The members a proposal joins (their remote tokens from the instruction data). */
  protected fromInstructions(
    ref: ParsedPoolGroupRef,
    instructions: readonly TransactionInstruction[],
    guardOptions: PoolGroupGuardOptions,
    sealed: Readonly<Record<string, unknown>>,
  ): ParsedJoin {
    const ixs = decodeOne(this.name, instructions, ['joinGroup'], false)
    const first = ixs[0]!
    const owner = optionalSigner(first.ix.keys[2]?.pubkey, ref.program)
    const entries = ixs.flatMap((d) => {
      const members = field(d.data, 'params', 'members')
      return (Array.isArray(members) ? members : []).map((m: unknown): JoinEntry => ({
        mint: keyField(this.name, m, 'mint'),
        chains: chainsOfData(field(m, 'remoteTokens')),
      }))
    })
    return {
      ...proposalBase(ref, first.ix.keys[3]!.pubkey, guardOptions),
      rentReceiver: keyField(this.name, first.data, 'params', 'rentReceiver'),
      entries,
      ...(owner && { groupApprover: owner }),
      // the admission gate runs again with what the caller acknowledged (S5 review M1)
      acknowledged: unsealLanes(sealed, 'acknowledgeLiveAdmission'),
    }
  }
}

/** Decoded `Vec<MemberRemoteToken>` instruction data, per chain. */
function chainsOfData(v: unknown): MemberChains {
  const out: MemberChains = new Map()
  for (const t of Array.isArray(v) ? v : []) {
    const token = field(t, 'token', 'address')
    const selectors = field(t, 'remoteChainSelectors')
    for (const s of Array.isArray(selectors) ? selectors : [])
      out.set(BigInt(String(s)), {
        token: Buffer.from(token instanceof Uint8Array ? token : []),
        decimals: Number(field(t, 'decimals') ?? 0),
      })
  }
  return out
}

// ─── set_member_remote_tokens ────────────────────────────────────────────────────────────────

type ParsedSetRemoteTokens = ParsedGroupWrite & {
  rentReceiver?: PublicKey
  /** Per mint: chains to add or replace, and chains to drop (or, from a proposal, the full list). */
  updates: Map<string, { upsert: MemberChains; remove: Set<bigint>; replace?: MemberChains }>
  confirmDroppedLanes: PoolGroupLaneKey[]
  closeDroppedLanes: boolean
  confirmInFlightDrained: PoolGroupLaneKey[]
  acknowledged: PoolGroupLaneKey[]
  createLanesPaused: boolean
}

/** A member's remote tokens, with add/remove semantics (CONNECTION; the token owner only drops). */
export class SetPoolGroupMemberRemoteTokens extends PoolGroupWriteOperation<
  SetPoolGroupMemberRemoteTokensParams,
  ParsedSetRemoteTokens,
  SetPoolGroupMemberRemoteTokensResult
> {
  readonly name = 'setPoolGroupMemberRemoteTokens'

  /** @throws {@link CCTParamsInvalidError} if a param is invalid */
  protected override prepare(
    params: SolanaGenerateParams<SetPoolGroupMemberRemoteTokensParams>,
  ): ParsedSetRemoteTokens {
    const updates: ParsedSetRemoteTokens['updates'] = new Map()
    const slot = (mint: string) => {
      const u = updates.get(mint) ?? { upsert: new Map(), remove: new Set<bigint>() }
      updates.set(mint, u)
      return u
    }
    const upsert: unknown = params.upsert ?? []
    if (!Array.isArray(upsert))
      throw new CCTParamsInvalidError(this.name, 'upsert', 'must be an array')
    upsert.forEach((m: unknown, i) => {
      const mint = parsePublicKey(
        this.name,
        `upsert[${i}].tokenAddress`,
        Reflect.get(Object(m), 'tokenAddress'),
      ).toBase58()
      for (const [s, t] of parseMemberChains(
        this.name,
        `upsert[${i}].remoteTokens`,
        Reflect.get(Object(m), 'remoteTokens'),
      ))
        slot(mint).upsert.set(s, t)
    })
    for (const l of parseLaneKeys(this.name, 'removeChains', params.removeChains)) {
      if (slot(l.tokenAddress).upsert.has(l.remoteChainSelector))
        throw new CCTParamsInvalidError(
          this.name,
          'removeChains',
          `${laneId(l)} is both upserted and removed`,
        )
      slot(l.tokenAddress).remove.add(l.remoteChainSelector)
    }
    if (!updates.size && params.rentReceiver === undefined)
      throw new CCTParamsInvalidError(
        this.name,
        'upsert',
        'give upsert, removeChains or rentReceiver',
      )
    const close: unknown = params.closeDroppedLanes
    if (close !== undefined && typeof close !== 'boolean')
      throw new CCTParamsInvalidError(this.name, 'closeDroppedLanes', 'must be a boolean')
    const createPaused: unknown = params.createLanesPaused
    if (createPaused !== undefined && typeof createPaused !== 'boolean')
      throw new CCTParamsInvalidError(this.name, 'createLanesPaused', 'must be a boolean')
    if (createPaused === true && close === true)
      throw new CCTParamsInvalidError(
        this.name,
        'createLanesPaused',
        'creates lanes and closes dropped ones: run the close as its own write',
      )
    return {
      ...parseGroupWrite(this.name, params),
      updates,
      ...(params.rentReceiver !== undefined && {
        rentReceiver: parsePublicKey(this.name, 'rentReceiver', params.rentReceiver),
      }),
      confirmDroppedLanes: parseLaneKeys(
        this.name,
        'confirmDroppedLanes',
        params.confirmDroppedLanes,
      ),
      closeDroppedLanes: close === true,
      confirmInFlightDrained: parseLaneKeys(
        this.name,
        'confirmInFlightDrained',
        params.confirmInFlightDrained,
      ),
      acknowledged: parseLaneKeys(
        this.name,
        'acknowledgeLiveAdmission',
        params.acknowledgeLiveAdmission,
      ),
      createLanesPaused: createPaused === true,
    }
  }

  /** `set_lane_pause` names the pool group second; the other instructions name it first. */
  protected override proposalGroup(ix: TransactionInstruction): PublicKey | undefined {
    return groupOfPausedLaneIx(ix)
  }

  /**
   * `set_member_remote_tokens` with each member's merged list, then (with `closeDroppedLanes`)
   * `close_group_lanes` per chain for the lanes the write drops, in the same transaction. With
   * `createLanesPaused`, each member's write goes in its own transaction with
   * `materialize_group_lanes` and `set_lane_pause(true, true)` for every lane a running chain admits
   * and the member lists without a lane yet: those lanes exist, paused, from the moment they become
   * materializable, so they never go live here and need no acknowledgement (S6 review M6).
   * @throws {@link CCTParamsInvalidError} if a token is not a member of the group, `authority`
   *   does not own its pool, a remote token is another member's, a dropped live lane is not in
   *   `confirmDroppedLanes`, a lane to close is not paused outbound and confirmed drained, or
   *   a running chain admits a new chain unacknowledged
   */
  protected async plan(
    chain: SolanaChain,
    parsed: ParsedSetRemoteTokens,
  ): Promise<PoolGroupWritePlan<SetPoolGroupMemberRemoteTokensResult>> {
    const { ref, authority } = parsed
    const { group } = await readPoolGroup(this.name, chain, {
      program: ref.program,
      group: ref.group,
    })
    const all = await groupMembers(this.name, chain, ref)
    const mints = [...parsed.updates.keys()]
    const members = mints.map((m) => {
      const found = all.find((a) => a.mint === m)
      if (!found)
        throw new CCTParamsInvalidError(
          this.name,
          'upsert',
          `${m} is not a member of this pool group (InvalidGroupMember)`,
        )
      return found
    })
    const pools = await readPoolStates(
      this.name,
      chain,
      ref.program,
      mints.map((m) => new PublicKey(m)),
    )
    if (parsed.rentReceiver) {
      const [info] = await getMultipleAccountsInfoPaged(chain.connection, [parsed.rentReceiver])
      requireRentReceiver(this.name, parsed.rentReceiver, info)
    }
    // the lists after the write
    const after = members.map(({ mint, member, chains }) => {
      const u = parsed.updates.get(mint)!
      if (u.replace) return { mint, member, before: chains, chains: u.replace }
      const next: MemberChains = new Map(chains)
      for (const s of u.remove) next.delete(s)
      for (const [s, t] of u.upsert) next.set(s, t)
      return { mint, member, before: chains, chains: next }
    })
    requireOwnRemoteTokens(
      this.name,
      'upsert',
      after.map(({ mint, chains }) => ({ mint, chains })),
      all,
    )
    // 2g (members.rs set_member_remote_tokens): any change is CONNECTION's (token_gate); the pool
    // owner may only drop chains (its opt-out), and alone replaces the rent receiver
    const byTokenOwner = pools.every((p) => p.state.owner.equals(authority))
    const onlyDrops = after.every(({ before, chains }) =>
      [...chains].every(([s, t]) => {
        const old = before.get(s)
        return !!old && old.token.equals(t.token) && old.decimals === t.decimals
      }),
    )
    if (parsed.rentReceiver && !byTokenOwner)
      throw new CCTParamsInvalidError(
        this.name,
        'rentReceiver',
        `only each member's pool owner replaces its rent receiver; ${authority.toBase58()} does not own every pool named`,
      )
    if (!(byTokenOwner && onlyDrops))
      requireGate(
        this.name,
        group,
        authority,
        { kind: 'token', needed: { all: roleBit('CONNECTION_ROLE') } },
        `set_member_remote_tokens${byTokenOwner ? ' beyond dropping chains (the pool owner only drops)' : ''}`,
      )
    // the member's driven lanes (its payer entries): dropped, re-pointed, or new chains admitted
    const laneKeys = after.flatMap(({ mint, member }) =>
      member.lanePayers.map((p) => ({
        mint: new PublicKey(mint),
        selector: p.remoteChainSelector,
      })),
    )
    const states = await readPoolGroupLaneStates(chain, ref.program, laneKeys)
    const stateOf = new Map(
      laneKeys.map((k, i) => [`${k.mint.toBase58()}:${k.selector}`, states[i]]),
    )
    const records = await chainRecords(chain, ref, [
      ...new Set(after.flatMap(({ chains, before }) => [...chains.keys(), ...before.keys()])),
    ])
    const dropped: {
      key: PoolGroupLaneKey
      live: boolean
      entry?: CloseLaneEntry
      state?: PoolGroupLaneState
    }[] = []
    const repointed: PoolGroupLaneKey[] = []
    const admitted: PoolGroupLaneKey[] = []
    // lanes a running chain admits, listed after the write, with no lane yet: created paused here
    const createPaused: PoolGroupLaneKey[] = []
    for (const { mint, member, before, chains } of after) {
      const lanes = new Set(member.lanePayers.map((p) => p.remoteChainSelector))
      for (const s of lanes) {
        const key = { tokenAddress: mint, remoteChainSelector: s }
        const st = stateOf.get(laneId(key))
        if (!chains.has(s)) {
          const readable = st && !isUnread(st) ? st : undefined
          const live = !readable || !pausedBothWays(readable)
          dropped.push({
            key,
            live,
            ...(readable && {
              state: readable,
              entry: closeLaneEntry(this.name, ref.program, member, readable),
            }),
          })
        } else if (
          !before.get(s)!.token.equals(chains.get(s)!.token) ||
          before.get(s)!.decimals !== chains.get(s)!.decimals
        )
          repointed.push(key)
      }
      for (const s of chains.keys()) {
        const r = records.get(s)
        const live = !lanes.has(s) && !!r && admitsLive(r.record, r.data, member.memberIndex)
        if (live && parsed.createLanesPaused)
          createPaused.push({ tokenAddress: mint, remoteChainSelector: s })
        else if (live && !before.has(s))
          admitted.push({ tokenAddress: mint, remoteChainSelector: s })
      }
    }
    requireAdmissionAcknowledged(this.name, admitted, parsed.acknowledged)
    const confirmed = new Set(parsed.confirmDroppedLanes.map(laneId))
    const unconfirmed = dropped.filter((d) => d.live && !confirmed.has(laneId(d.key)))
    if (unconfirmed.length)
      throw new CCTParamsInvalidError(
        this.name,
        'confirmDroppedLanes',
        `the write drops ${unconfirmed.length} live driven lane(s) (${unconfirmed.map((d) => laneId(d.key)).join(', ')}): a dropped lane keeps working until anyone closes it, and closing strands inbound messages in flight. List them in confirmDroppedLanes`,
        { context: { lanes: unconfirmed.map((d) => d.key) } },
      )
    const toClose = parsed.closeDroppedLanes ? dropped : []
    if (toClose.some((d) => !d.entry))
      throw new CCTParamsInvalidError(
        this.name,
        'closeDroppedLanes',
        'a dropped lane cannot be read, so it is not closed here: close it with closePoolGroupLanes',
      )
    requireDrained(
      this.name,
      toClose.map((d) => ({ key: d.key, state: d.state! })),
      parsed.confirmInFlightDrained,
    )
    const client = createPoolGroupProgram(chain, ref.program, parsed.payer)
    const registry = poolGroupPdas.groupRegistry(ref.program, ref.group)
    const setIxOf = (indices: number[]) =>
      client.methods
        .setMemberRemoteTokens({
          rentReceiver: parsed.rentReceiver ?? null,
          members: indices.map((i) => ({
            mint: new PublicKey(after[i]!.mint),
            remoteTokens: memberEntriesOf(after[i]!.chains),
          })),
        })
        .accountsStrict({
          group: ref.group,
          groupRegistry: registry,
          groupApprover: null,
          authority,
          systemProgram: SystemProgram.programId,
          ...eventAccounts(ref.program),
        })
        .remainingAccounts(
          indices.flatMap((i) => [
            meta(pools[i]!.address, false),
            meta(
              poolGroupPdas.groupMember(ref.program, new PublicKey(after[i]!.member.mint)),
              true,
            ),
            meta(parsed.rentReceiver ?? new PublicKey(after[i]!.member.rentReceiver), true),
          ]),
        )
        .instruction()
    const closeIxs = await closeLanesInstructions(
      chain,
      ref,
      parsed.payer,
      authority,
      group.owner,
      toClose.map((d) => d.entry!),
    )
    const staleLanes = dropped.map((d) => d.key)
    const lanesToClose = toClose.map((d) => d.key)
    const followUps: PoolGroupFollowUp[] = [
      ...(repointed.length
        ? [
            {
              operation: 'materializePoolGroupLanes',
              reason: `${repointed.length} driven lane(s) keep their old remote token until re-synced, which the program applies only while the chain's driven lanes are paused: pause them, then materialize with resync`,
              inputs: { lanes: repointed, resync: true },
            },
          ]
        : []),
      ...(staleLanes.length && !lanesToClose.length
        ? [
            {
              operation: 'closePoolGroupLanes',
              reason:
                'the dropped lanes keep working until closed; anyone can close them, which strands inbound messages in flight: pause and drain first',
              inputs: { lanes: staleLanes },
            },
          ]
        : []),
    ]
    const signerRoles = {
      [authority.toBase58()]:
        byTokenOwner && onlyDrops ? ('pool-owner' as const) : signerRole(group.owner, authority),
    }
    // the paused creation's set_lane_pause(true, true): the owner or PAUSER_ROLE (2g pause.rs)
    if (parsed.createLanesPaused && createPaused.length)
      requireGate(
        this.name,
        group,
        authority,
        { kind: 'pause', current: [false, false], requested: [true, true] },
        'set_lane_pause (the paused creation)',
      )
    // created paused: each member's write with its lanes' creation and pause, one transaction each
    const pausedIxs = parsed.createLanesPaused
      ? await pausedLaneInstructions(chain, ref, parsed.payer, authority, createPaused)
      : undefined
    const items = pausedIxs
      ? await Promise.all(
          after.map(async ({ mint }, i) => {
            const own = createPaused.filter((l) => l.tokenAddress === mint)
            return {
              tokenAddresses: [mint],
              instructions: [await setIxOf([i]), ...(pausedIxs.get(mint) ?? [])],
              signerRoles,
              ...(own.length && { createdPdas: pausedLanePdas(ref.program, own) }),
            }
          }),
        )
      : toClose.length && after.length > 1
        ? // each member's drop and its lanes' close stay one transaction; members pack apart
          await Promise.all(
            after.map(async ({ mint }, i) => ({
              tokenAddresses: [mint],
              instructions: [
                await setIxOf([i]),
                ...(await closeLanesInstructions(
                  chain,
                  ref,
                  parsed.payer,
                  authority,
                  group.owner,
                  toClose.filter((d) => d.key.tokenAddress === mint).map((d) => d.entry!),
                )),
              ],
              signerRoles,
            })),
          )
        : [
            {
              tokenAddresses: mints,
              instructions: [await setIxOf(after.map((_, i) => i)), ...closeIxs],
              signerRoles,
            },
          ]
    return {
      group: ref.group,
      items,
      judge: { failsClosedSeverity: 'error', drainConfirmed: lanesToClose },
      ...(items.length > 1 && { judgeEach: true }),
      expected: {
        [`members.remoteTokens`]: after.map(({ mint, before }) => [
          mint,
          publicRemoteTokens(before),
        ]),
        [`members.lanePayers`]: after.map(({ mint, member }) => [
          mint,
          member.lanePayers.map((p) => p.remoteChainSelector),
        ]),
        'chains.admission': admissionExpected(records),
        // the flags the drop and drain gates read, and the confirmations (S5 review M1)
        'lanes.pauses': dropped.map((d) => [
          laneId(d.key),
          !!d.state?.ext?.pausedOutbound,
          !!d.state?.ext?.pausedInbound,
        ]),
        ...sealLanes('acknowledgeLiveAdmission', parsed.acknowledged),
        ...sealLanes('confirmDroppedLanes', parsed.confirmDroppedLanes),
        ...sealLanes('confirmInFlightDrained', parsed.confirmInFlightDrained),
        ...sealLanes('createLanesPaused', createPaused),
      },
      goingLive: admitted,
      followUps: () => followUps,
      extra: { staleLanes, lanesToClose },
    }
  }

  /** The full lists a proposal writes, and the lanes it closes after. */
  protected fromInstructions(
    ref: ParsedPoolGroupRef,
    instructions: readonly TransactionInstruction[],
    guardOptions: PoolGroupGuardOptions,
    sealed: Readonly<Record<string, unknown>>,
  ): ParsedSetRemoteTokens {
    const ixs = decodeOne(
      this.name,
      instructions,
      ['setMemberRemoteTokens', 'closeGroupLanes', 'materializeGroupLanes', 'setLanePause'],
      false,
    )
    const sets = ixs.filter((d) => d.name === 'setMemberRemoteTokens')
    const set = sets[0]
    if (!set)
      throw new CCTParamsInvalidError(
        this.name,
        'transactions',
        'the proposal sets no remote tokens',
      )
    const updates: ParsedSetRemoteTokens['updates'] = new Map()
    for (const s of sets) {
      const members = field(s.data, 'params', 'members')
      for (const m of Array.isArray(members) ? members : [])
        updates.set(keyField(this.name, m, 'mint').toBase58(), {
          upsert: new Map(),
          remove: new Set(),
          replace: chainsOfData(field(m, 'remoteTokens')),
        })
    }
    const receiver = field(set.data, 'params', 'rentReceiver')
    const closes = ixs.some((d) => d.name === 'closeGroupLanes')
    // the paused creation is re-planned from current state: the proposal must create exactly
    // the lanes the plan does (the sealed list), each paused both ways
    const createLanesPaused = ixs.some((d) => d.name === 'materializeGroupLanes')
    if (createLanesPaused) {
      const created = pausedLanesOf(ref.program, ixs).map(laneId).sort()
      const sealedLanes = unsealLanes(sealed, 'createLanesPaused').map(laneId).sort()
      if (created.join() !== sealedLanes.join())
        throw new CCTParamsInvalidError(
          this.name,
          'transactions',
          'the proposal creates lanes it does not pause both ways, or other lanes than it sealed',
        )
    }
    return {
      ...proposalBase(ref, set.ix.keys[3]!.pubkey, guardOptions),
      updates,
      ...(receiver instanceof PublicKey && { rentReceiver: receiver }),
      // every gate runs again with what the caller confirmed when it was built (S5 review M1)
      confirmDroppedLanes: unsealLanes(sealed, 'confirmDroppedLanes'),
      closeDroppedLanes: closes,
      confirmInFlightDrained: unsealLanes(sealed, 'confirmInFlightDrained'),
      acknowledged: unsealLanes(sealed, 'acknowledgeLiveAdmission'),
      createLanesPaused,
    }
  }
}

/**
 * `close_group_lanes` instructions for `entries`, one per chain, each with the named records its
 * lanes reference and the group owner's wallet (the fallback refund receiver). @internal
 */
export async function closeLanesInstructions(
  chain: SolanaChain,
  ref: ParsedPoolGroupRef,
  payer: PublicKey,
  authority: PublicKey,
  groupOwner: PublicKey,
  entries: readonly CloseLaneEntry[],
): Promise<TransactionInstruction[]> {
  const bySelector = new Map<bigint, CloseLaneEntry[]>()
  for (const e of entries)
    bySelector.set(e.key.remoteChainSelector, [
      ...(bySelector.get(e.key.remoteChainSelector) ?? []),
      e,
    ])
  const client = createPoolGroupProgram(chain, ref.program, payer)
  const out: TransactionInstruction[] = []
  for (const [selector, lanes] of bySelector) {
    const records = [...new Set(lanes.flatMap((l) => l.refs))].map((r) =>
      meta(new PublicKey(r), true),
    )
    out.push(
      await client.methods
        .closeGroupLanes(new BN(selector.toString()), { recordCount: records.length })
        .accountsStrict({
          group: ref.group,
          groupChainPolicy: poolGroupPdas.groupChain(ref.program, ref.group, selector),
          groupRegistry: poolGroupPdas.groupRegistry(ref.program, ref.group),
          authority,
          systemProgram: SystemProgram.programId,
          ...eventAccounts(ref.program),
        })
        .remainingAccounts([
          ...records,
          meta(rentOwnerOf(groupOwner, authority), true),
          ...lanes.flatMap((l) => l.metas),
        ])
        .instruction(),
    )
  }
  return out
}

// ─── close_group_members ─────────────────────────────────────────────────────────────────────

type ParsedCloseMembers = ParsedGroupWrite & {
  lanes: { mints: PublicKey[] } | { members: PublicKey[] }
}

/** Closes memberships: the token owner (leaving), or a `CONFIG_ROLE` / `TOKEN_MANAGER_ROLE` holder (removing). */
export class ClosePoolGroupMembers extends PoolGroupWriteOperation<
  ClosePoolGroupMembersParams,
  ParsedCloseMembers
> {
  readonly name = 'closePoolGroupMembers'

  /** @throws {@link CCTParamsInvalidError} if a param is invalid */
  protected override prepare(
    params: SolanaGenerateParams<ClosePoolGroupMembersParams>,
  ): ParsedCloseMembers {
    const mints = parseTokenAddresses(this.name, params.tokenAddresses)
    if (!mints?.length)
      throw new CCTParamsInvalidError(this.name, 'tokenAddresses', 'must name at least one member')
    return { ...parseGroupWrite(this.name, params), lanes: { mints } }
  }

  /**
   * `close_group_members`: the group owner's wallet (the fallback receiver; the signer once the
   * owner renounced), then per member its `GroupMember`, pool `State`, rent receiver and the five
   * fee-sweep accounts (mint, token program, fee vault PDA, its token account, the fee recipient's
   * token account, created first when the vault holds fees).
   * @throws {@link CCTParamsInvalidError} if a token is not a member, still has driven lanes
   *   (close them with closePoolGroupLanes), or `authority` is neither its pool owner nor a
   *   `CONFIG_ROLE` / `TOKEN_MANAGER_ROLE` holder
   */
  protected async plan(
    chain: SolanaChain,
    parsed: ParsedCloseMembers,
  ): Promise<PoolGroupWritePlan<object>> {
    const { ref, authority } = parsed
    const addresses =
      'members' in parsed.lanes
        ? parsed.lanes.members
        : parsed.lanes.mints.map((m) => poolGroupPdas.groupMember(ref.program, m))
    const { group, extras } = await readPoolGroup(
      this.name,
      chain,
      { program: ref.program, group: ref.group },
      addresses,
    )
    const members = addresses.map((a, i) => {
      const info = extras[i]
      const member = info?.owner.equals(ref.program)
        ? decodePoolGroupMember(info.data, a.toBase58())
        : null
      if (!member || member.poolGroupAddress !== ref.group.toBase58())
        throw new CCTParamsInvalidError(
          this.name,
          `tokenAddresses[${i}]`,
          `${a.toBase58()} is not a member of this pool group`,
        )
      if (member.laneCount)
        throw new CCTParamsInvalidError(
          this.name,
          `tokenAddresses[${i}]`,
          `${member.mint} still has ${member.laneCount} driven lane(s) (GroupMemberHasLanes): drop the chains and close them with closePoolGroupLanes first`,
        )
      return member
    })
    const mints = members.map((m) => new PublicKey(m.mint))
    const pools = await readPoolStates(this.name, chain, ref.program, mints)
    const admin = passesGate(group, authority, { kind: 'members' })
    pools.forEach((p, i) => {
      if (!admin && !p.state.owner.equals(authority))
        throw new CCTParamsInvalidError(
          this.name,
          'authority',
          `${authority.toBase58()} is neither the pool owner of ${members[i]!.mint} (leaving) nor a CONFIG_ROLE or TOKEN_MANAGER_ROLE holder of the pool group (removing), who close a membership`,
        )
    })
    // 2g D11: each member's in-token fee vault balance moves to the group fee recipient in the
    // same instruction (members.rs sweep_member_fees); its token account must exist then
    const sweeps = await memberFeeSweeps(chain, ref.program, parsed.payer, group, pools)
    const client = createPoolGroupProgram(chain, ref.program, parsed.payer)
    const entries = members.map((m, i) => ({
      mint: mints[i]!,
      metas: [
        meta(addresses[i]!, true),
        meta(pools[i]!.address, true), // 2h group 3: the leave marks the `State` tail `left`
        meta(new PublicKey(m.rentReceiver), true),
        ...sweeps[i]!.metas,
      ],
    }))
    const prelude = new Map(
      sweeps.flatMap((sw, i) => (sw.create ? [[mints[i]!.toBase58(), sw.create] as const] : [])),
    )
    const items = await fittedItems(
      this.name,
      chain,
      parsed,
      entries,
      (chunk) =>
        client.methods
          .closeGroupMembers()
          .accountsStrict({
            group: ref.group,
            groupRegistry: poolGroupPdas.groupRegistry(ref.program, ref.group),
            groupApprover: null,
            authority,
            systemProgram: SystemProgram.programId,
            ...eventAccounts(ref.program),
          })
          .remainingAccounts([
            meta(rentOwnerOf(group.owner, authority), true),
            ...chunk.flatMap((e) => e.metas),
          ])
          .instruction(),
      {
        signerRoles: { [authority.toBase58()]: admin ? 'pool-group-role' : 'pool-owner' },
        tokenAddressesOf: (chunk) => chunk.map((e) => e.mint.toBase58()),
        describe: (e) => `the member ${e.mint.toBase58()}`,
        ...(prelude.size && {
          simulate: false,
          preludeOf: (chunk: typeof entries) =>
            chunk.flatMap((e) => {
              const ix = prelude.get(e.mint.toBase58())
              return ix ? [ix] : []
            }),
        }),
      },
    )
    return {
      group: ref.group,
      items,
      judge: { failsClosedSeverity: 'error' },
      // each item fits one transaction; all together do not (10 members overflow a packet, live
      // P7-S1): judge each as its own simulated transaction, as the other batched member ops do
      judgeEach: true,
      expected: {
        'members.laneCount': members.map((m) => [m.mint, m.laneCount]),
        'group.feeRecipient': group.admin.feeRecipient.toBase58(),
      },
      extra: {},
    }
  }

  /** The members a proposal closes (after 7 accounts and the owner's wallet: 8 per member, member first). */
  protected fromInstructions(
    ref: ParsedPoolGroupRef,
    instructions: readonly TransactionInstruction[],
    guardOptions: PoolGroupGuardOptions,
  ): ParsedCloseMembers {
    const ixs = decodeOne(this.name, instructions, ['closeGroupMembers'], false)
    return {
      ...proposalBase(ref, ixs[0]!.ix.keys[3]!.pubkey, guardOptions),
      lanes: { members: everyLane(ixs, 8, CLOSE_MEMBER_ACCOUNTS) },
    }
  }
}

/** The membership ops, by name: the snapshot check runs their re-checks. @internal */
export const POOL_GROUP_MEMBERSHIP_OPERATIONS = {
  joinPoolGroup: new JoinPoolGroup(),
  setPoolGroupMemberRemoteTokens: new SetPoolGroupMemberRemoteTokens(),
  closePoolGroupMembers: new ClosePoolGroupMembers(),
} as const

/** The chain-record fields {@link joinIndexSensitive} reads. @internal */
export type JoinChainRecord = Parameters<typeof chainRunsDriven>[0] &
  Pick<GroupChainPolicyAccount, 'laneMode'>

/**
 * Whether a join's member indices decide what it admits: a listed chain whose record runs its
 * driven lanes over a subset admits by index (`admitsLive`; `'all-members'` admits every index and
 * `'off'` none). Only then does the snapshot seal the registry's next index; otherwise the program
 * assigns indices at execution in landing order, and joins of one wave commute, e.g. in
 * independent Squads batches (review M2).
 * @internal
 */
export function joinIndexSensitive(
  listed: readonly (readonly bigint[])[],
  records: ReadonlyMap<bigint, { record: JoinChainRecord }>,
): boolean {
  return listed.some((chains) =>
    chains.some((s) => {
      const r = records.get(s)
      return !!r && 'subset' in r.record.laneMode && chainRunsDriven(r.record)
    }),
  )
}
