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

import { Buffer } from 'buffer'

import { BN } from '@coral-xyz/anchor'
import { ASSOCIATED_TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from '@solana/spl-token'
import {
  type AccountInfo,
  type AccountMeta,
  type TransactionInstruction,
  PublicKey,
  SystemProgram,
} from '@solana/web3.js'

import type { SolanaChain } from '../../../../solana/index.ts'
import { getMultipleAccountsInfoPaged } from '../../../../solana/utils.ts'
import { CCTParamsInvalidError } from '../../../errors.ts'
import type { MultiTokenPoolLaneFinding } from '../../../multi-token-pool.ts'
import type { SolanaGenerateParams } from '../../operation.ts'
import { deriveTokenAdminRegistryPda } from '../../programs/router.ts'
import { deriveTokenPoolConfigPda, deriveTokenPoolFeeVaultPda } from '../../programs/token-pool.ts'
import { parsePublicKey } from '../../validate.ts'
import {
  type GroupChainPolicyAccount,
  type PoolGroupChainConfigV2,
  type PoolGroupMemberAccount,
  type PoolGroupStateTail,
  GROUP_CHAIN_POLICY_FIXED_LEN,
  decodePoolGroupMember,
  decodePoolGroupRegistry,
  poolGroupPdas,
} from '../accounts.ts'
import { POLICY_TYPE_INDEX, decodeParity, decodeSections } from '../decode.ts'
import type { PoolGroupEvent } from '../events.ts'
import { MAX_EXIT_NOTICES, readExitNotices, requirePausedExit } from '../exits.ts'
import {
  type PoolGroupFeeClaim,
  MAX_FEE_CLAIM_ENTRIES_MERGED,
  heldAmount,
  owedOf,
} from '../fee-claim.ts'
import { followUp, lanesByChain } from '../follow-ups.ts'
import { type PoolGroupLaneState, isUnread } from '../lane.ts'
import {
  type MemberRemoteTokensUpdate,
  type MemberUpdateStep,
  meaningOf,
  memberUpdateSteps,
} from '../member-remote-tokens.ts'
import { type PoolGroupPackItem, oneTransactionChecks } from '../packer.ts'
import {
  type PoolGroupProgramStage,
  createPoolGroupProgram,
  requireStage,
  stageAtLeast,
} from '../program.ts'
import type { PoolState } from '../remote-lane.ts'
import { attachRoleGrants } from '../role-grants.ts'
import { decodeRoleTable, finalityNarrower, passesGate, requireGate, roleBit } from '../roles.ts'
import type { PoolGroupLaneKey, PoolGroupRole } from '../types.ts'
import {
  type PoolGroupWritePlan,
  type StagedPoolGroupWrite,
  PoolGroupWriteOperation,
} from '../write-operation.ts'
import type {
  ClosePoolGroupMembersParams,
  ClosePoolGroupMembersResult,
  JoinPoolGroupParams,
  JoinPoolGroupResult,
  PoolGroupFollowUp,
  PoolGroupGuardOptions,
  PoolGroupSweepOutcome,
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
import {
  type JoinClaimPlan,
  type PoolGroupLeaveFeeClaim,
  feeClaimOf,
  joinClaimFindings,
  leaveFeeClaim,
  leaveResidue,
  listPoolGroupMemberFeeBalances,
  planJoinClaims,
  readFreezeAuthorities,
  requireJoinClaimsSettle,
} from './fee-claims.ts'
import {
  type ListedFeeToken,
  type SweepPrediction,
  ATA_CREATION_CPIS,
  feeMintGate,
  feeMintOwner,
  isInitializedMint,
  isTokenProgram,
  joinListedMetas,
  leaveListedMetas,
  listedFeeVault,
  missingListedFeeVaults,
  predictSweep,
  readListedFeeTokens,
  recipientAtaCreations,
  sweepOutcomeOf,
  sweepRecipient,
  tokenAccountExists,
  tokenAccountIsFrozen,
} from './fee-tokens.ts'
import { readPausedExits } from './group-exit.ts'
import { readPoolGroupLaneStates } from './lane.ts'
import { feeVaultTokenAccount, meta, missingFeeVaults } from './lanes.ts'
import {
  leftGroupOf,
  leftSlotProofs,
  listMintLanes,
  mapLimit,
  mintStops,
  requireNotMemberElsewhere,
  requireStateLayout,
  requireStopsAcknowledged,
  standaloneLaneCount,
  v1LanesUncheckedFinding,
} from './member-slots.ts'
import {
  memberSourceReader,
  memberWants,
  resolveMemberRemoteToken,
  sameResolvedToken,
} from './member-sources.ts'
import {
  decodedMemberUpdate,
  memberSectionOf,
  memberUniformOf,
  memberUpdateItems,
  replayMemberUpdates,
  uniformOfData,
  updateMemberRemoteTokensInstruction,
} from './member-updates.ts'
import {
  type CloseLaneEntry,
  type MemberChainToken,
  type MemberChains,
  CLOSE_MEMBER_ACCOUNTS,
  admitsLive,
  chainRunsDriven,
  closeLaneEntry,
  memberChainsOf,
  memberEntriesOf,
  parseMemberChains,
  pausedBothWays,
  publicRemoteTokens,
  rentOwnerOf,
  requireAdmissionAcknowledged,
  requireDrained,
  requireJoinFees,
  requireMemberChainCap,
  requireOwnRemoteTokens,
  requireRentReceiver,
  tokenAccountAmount,
} from './members-common.ts'
import { requireNoBindingSession, requireRateLimitDecimals } from './parity-guards.ts'
import {
  groupOfPausedLaneIx,
  pausedLaneInstructions,
  pausedLanePdas,
  pausedLanesOf,
} from './paused-lanes.ts'
import { materializeProviderPrefix } from './providers.ts'
import { existingRegistry } from './token-membership.ts'
import {
  type ParsedGroupWrite,
  decodeOne,
  eventAccounts,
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
  uniqueKeys,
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
  withdrawFirst: boolean
  stoppedAcknowledged: PoolGroupLaneKey[]
}

/**
 * `joinNeedsDecimals` (S8 §6 seam, design Q2): the program checks the RATE_LIMIT decimals binding
 * only for a member that lists remote tokens (group-driven lanes; `members.rs:318-334`, group 3
 * deviation 1, kept in the merge). A member with only hand-linked lanes may keep RATE_LIMIT inline.
 * @internal
 */
export const joinNeedsDecimals = (entry: { chains: MemberChains }): boolean => entry.chains.size > 0

/** Tokens join a pool group (batched): the pool owner signs, with a group approver unless open. */
/**
 * 2i-c UD-2 (G4): a joining token's lanes take their allowed finality from their CONNECTION source
 * once linked (the group's chain record, per chain), not from the pool's own lane any more. A
 * warning per chain where the record refuses a finality the token's existing lane allowed:
 * EVM keeps finality per token, a pool group per CONNECTION source (a named CONNECTION policy per
 * finality class keeps a token's own).
 * @internal
 */
export function inheritedFinalityFindings(
  entry: { mint: PublicKey; chains: MemberChains },
  lanes: readonly PoolGroupChainConfigV2[],
  records: ReadonlyMap<bigint, { record: GroupChainPolicyAccount }>,
): MultiTokenPoolLaneFinding[] {
  return lanes.flatMap((lane) => {
    const record = records.get(lane.remoteChainSelector)
    if (!entry.chains.has(lane.remoteChainSelector) || !record) return []
    const inherited = record.record.policy.connection.allowedFinalityConfig
    // recheck R-n3: only a record that refuses something the lane allowed
    if (!finalityNarrower(lane.allowedFinality, inherited)) return []
    const text = (f: { flags: number; blockDepth: number }) =>
      `flags ${f.flags}, block depth ${f.blockDepth}`
    return [
      {
        check: 'FINALITY_INHERITED',
        severity: 'warning',
        tokenAddress: entry.mint.toBase58(),
        remoteChainSelector: lane.remoteChainSelector,
        recordType: 'connection',
        reason: `once linked, the lane takes its allowed finality from the pool group's chain record of ${lane.remoteChainSelector} (${text(inherited)}), narrower than its own (${text(lane.allowedFinality)}): transfers at a finality the record does not allow are refused (InvalidRequestedFinality). Assign the member a named CONNECTION policy with its finality to keep it`,
      },
    ]
  })
}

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
      withdrawFirst: parseFlag(this.name, 'withdrawFirst', params.withdrawFirst),
      stoppedAcknowledged: parseLaneKeys(
        this.name,
        'acknowledgeStoppedLanes',
        params.acknowledgeStoppedLanes,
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
    parsed: StagedPoolGroupWrite<ParsedJoin>,
  ): Promise<PoolGroupWritePlan<JoinExtra>> {
    const { ref, authority, entries } = parsed
    requireMemberChainCap(
      this.name,
      'poolGroupMembers',
      entries.map((e) => ({ mint: e.mint.toBase58(), chains: e.chains })),
      parsed.programStage,
    )
    const rentReceiver = parsed.rentReceiver ?? authority
    const registryAddress = poolGroupPdas.groupRegistry(ref.program, ref.group)
    const memberAddresses = entries.map((e) => poolGroupPdas.groupMember(ref.program, e.mint))
    const {
      group,
      extras: [registryRead, receiverInfo, ...memberInfos],
    } = await readPoolGroup(this.name, chain, { ...ref, expectedOwner: undefined }, [
      registryAddress,
      rentReceiver,
      ...memberAddresses,
    ])
    // lamports sent to the registry PDA are no registry (S9a review major 4)
    const registryInfo = existingRegistry(registryRead, ref.program)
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
    // 2h group 3 (G6): one group per mint, and the slot must be writable
    pools.forEach((pool, i) => {
      requireStateLayout(entries[i]!.mint, pool.address, pool.tail)
      requireNotMemberElsewhere(
        this.name,
        `poolGroupMembers[${i}].tokenAddress`,
        entries[i]!.mint,
        pool.tail,
        ref.group,
      )
    })
    // 2h: a binding session freezes joins; group-driven lanes take RATE_LIMIT from the group,
    // which must be bound to the decimals of each joining mint that lists remote tokens
    // (members.rs:318-334, group 3 deviation 1: `joinNeedsDecimals`)
    requireNoBindingSession(this.name, group)
    const binding = decodeParity(group.parity).rateLimitDecimals
    pools.forEach((pool, i) => {
      if (!joinNeedsDecimals(entries[i]!)) return
      requireRateLimitDecimals(
        this.name,
        `poolGroupMembers[${i}].tokenAddress`,
        binding,
        entries[i]!.mint.toBase58(),
        pool.state.decimals,
        'the pool group',
      )
    })
    requireJoinFees(this.name, group, [])
    const listed = await readListedFeeTokens(chain, ref.program, {
      info: registryInfo,
      address: registryAddress,
    })
    // 2i-g R15 (fix rounds 1-3): each joining mint's claim of a former group, planned as
    // `settle_join_claim` will run it: what blocks is refused here (`FeeClaimOpen`)
    const claimPlans = await planJoinClaims(
      this.name,
      chain,
      parsed.programStage,
      ref.program,
      {
        address: ref.group,
        feeRecipient: group.admin.feeRecipient,
        feeCollectors: decodeRoleTable(group).FEE_COLLECTOR_ROLE,
      },
      listed.map((t) => t.mint),
      authority,
      pools.map((pool) => ({
        mint: pool.state.mint,
        shown: [
          feeVaultTokenAccount(ref.program, pool),
          ...listed.map((t) =>
            listedFeeVault(ref.program, pool.state.mint, t.mint, feeMintOwner(t)),
          ),
        ],
      })),
    )
    requireJoinClaimsSettle(this.name, claimPlans)
    // a fold's kept entries may stay in their vaults up to what the claim holds; any claim's held
    // part is never withdrawable (rule E)
    const vaults = (await joinVaults(chain, ref.program, pools, listed)).map((v) => {
      const plan = claimPlans.get(v.tokenAddress)
      const held = plan?.heldOf.get(v.feeTokenMint) ?? 0n
      const escrowDropped = plan?.entries.some(
        (e) => e.feeTokenMint === v.feeTokenMint && e.dropReason === 'escrowFrozen',
      )
      return {
        ...v,
        held,
        allowed: plan?.sameGroup ? held : 0n,
        ...(escrowDropped && { escrowDropped: true as const }),
      }
    })
    const withdrawn = requireJoinVaults(this.name, vaults, parsed.withdrawFirst)
    // 2i-g D-pre: every other non-empty vault of the PDA, withdrawn first with withdrawFirst (the
    // group's FEE_COLLECTOR could take it during the membership), reported otherwise
    const preJoin = await preJoinVaults(
      this.name,
      chain,
      parsed.programStage,
      ref.program,
      entries.map((e) => e.mint),
      vaults,
      claimPlans,
    )
    if (parsed.withdrawFirst) withdrawn.push(...preJoin.withdrawable)
    const next = registryInfo
      ? decodePoolGroupRegistry(
          decodeOwnedData(registryInfo, registryAddress, ref.program),
          registryAddress.toBase58(),
        ).nextMemberIndex
      : 0
    const memberIndices = Object.fromEntries(entries.map((e, i) => [e.mint.toBase58(), next + i]))
    // review M3: a slot naming a group the mint left needs that group cut over, passed as a proof
    const proofs = await leftSlotProofs(
      this.name,
      'poolGroupMembers',
      chain,
      ref.program,
      ref.group,
      pools.map((p, i) => ({ mint: entries[i]!.mint, tail: p.tail })),
    )
    // make-fail (A22/A23): the lanes the join stops at once (rules 1, 2, 4, 5), the 1.6-only
    // standalone lanes included (S9b review M1); the per-member reads at most 2 at a time (m6)
    const perMint = await mapLimit(entries, 2, (e, i) =>
      mintStops(
        this.name,
        chain,
        ref.program,
        ref.group,
        e.mint,
        pools[i]!.tail,
        memberIndices[e.mint.toBase58()]!,
        new Set(),
      ),
    )
    const stops = perMint.flatMap((m) => m.stops)
    const stoppedLanes = requireStopsAcknowledged(
      this.name,
      'acknowledgeStoppedLanes',
      'the join',
      stops,
      parsed.stoppedAcknowledged,
    )
    // review 43 m-9: an existing member's uniform entry serves the chains it does not list
    const existing = await groupMembers(this.name, chain, ref)
    const sourceOf = await memberSourceReader(
      chain,
      parsed.programStage,
      ref.program,
      ref.group,
      group,
      existing.flatMap(({ member }) => {
        const scope = connectionScopeOf(ref, member)
        return scope ? [scope] : []
      }),
    )
    requireOwnRemoteTokens(
      this.name,
      'poolGroupMembers',
      entries.map((e) => ({ mint: e.mint.toBase58(), chains: e.chains })),
      existing.map(({ mint, member, chains }) => ({
        mint,
        chains,
        uniform:
          sourceOf(connectionScopeOf(ref, member)).kind === 'memberUniform'
            ? memberUniformOf(member)
            : null,
      })),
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
    const is2iG = stageAtLeast(parsed.programStage, '2i-g')
    const freezeAuthorities = await readFreezeAuthorities(
      chain,
      [...claimPlans.values()].flatMap((p) =>
        p.entries.filter((e) => e.fate === 'dropped').map((e) => e.feeTokenMint),
      ),
    )
    const lanes = entries.map((e, i) => {
      const pool = pools[i]!
      return {
        mint: e.mint,
        left: leftGroupOf(pool.tail, ref.group),
        entry: { mint: e.mint, remoteTokens: memberEntriesOf(e.chains) },
        metas: [
          meta(pool.address, true), // 2h group 3: the join writes the bound `State` tail
          meta(memberAddresses[i]!, true),
          meta(deriveTokenAdminRegistryPda(pool.state.router, e.mint), false),
          meta(feeVaultTokenAccount(ref.program, pool), false),
          // 2i-g R15: the [FEE_VAULT, mint] PDA, writable (a fold or an abandon closes its claim)
          ...(is2iG ? [meta(deriveTokenPoolFeeVaultPda(ref.program, e.mint), true)] : []),
          // G6: +2 per listed fee token, in list order
          ...joinListedMetas(ref.program, e.mint, listed),
        ],
        // 2i-g: the claim's accounts the join shows after the members (matched by key)
        claimTrailing: claimPlans.get(e.mint.toBase58())?.trailing ?? [],
      }
    })
    // review 65 m3, program fix round 5: at most 3 + 3 x 26 trailing accounts per member
    requireJoinTrailingCap(this.name, lanes, proofs)
    // per mint, before its join: its fee vault's creation, then `withdrawFirst`'s withdrawals
    const created = await missingFeeVaults(chain, ref.program, parsed.payer, pools)
    // gate 40 finding 4: the vaults a send's fee receipt in a listed fee token pays into
    const listedVaults = await missingListedFeeVaults(
      chain,
      ref.program,
      parsed.payer,
      entries.map((e) => e.mint),
      listed,
    )
    const prelude = new Map<string, TransactionInstruction[]>()
    const withdrawals = new Map<string, TransactionInstruction[]>()
    // review G2-3: the in-mint vaults the join's simulation needs (a listed vault may be absent)
    const inMintVaults = new Set([...created.values()].map((ix) => ix.keys[1]!.pubkey.toBase58()))
    for (const [i, e] of entries.entries()) {
      const withdraw = await withdrawInstructions(
        chain,
        ref.program,
        parsed.payer,
        authority,
        withdrawn.filter((w) => w.tokenAddress === e.mint.toBase58()),
        pools[i]!,
      )
      const ixs = [
        ...(created.get(e.mint.toBase58()) ? [created.get(e.mint.toBase58())!] : []),
        ...(listedVaults.get(e.mint.toBase58()) ?? []),
        ...withdraw,
      ]
      if (ixs.length) prelude.set(e.mint.toBase58(), ixs)
      if (withdraw.length) withdrawals.set(e.mint.toBase58(), withdraw)
    }
    const joinIx = (chunk: typeof lanes) =>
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
        .remainingAccounts([
          meta(rentReceiver, true),
          ...chunk.flatMap((l) => l.metas),
          ...joinTrailing(
            // the left groups the chunk's members name, once each (members.rs:296-305)
            proofs.filter((p) => chunk.some((l) => l.left === p.toBase58())),
            chunk.map((l) => l.claimTrailing),
          ),
        ])
        .instruction()
    // 2i-d (design §7): a member list too large for join_group joins with what fits; the rest is
    // the follow-up's update_member_remote_tokens chunks, once the join has landed
    const deferred = stageAtLeast(parsed.programStage, '2i-d')
      ? await trimJoinLists(
          this.name,
          chain,
          parsed,
          lanes,
          (i) => entries[i]!.chains,
          joinIx,
          // with the member's prelude, so a trimmed member is never split from it (its judgement
          // simulates them together)
          (i) => prelude.get(entries[i]!.mint.toBase58()) ?? [],
        )
      : []
    const deferredLane = new Set(
      deferred.flatMap((d) => [...d.chains.keys()].map((c) => `${d.mint}:${c}`)),
    )
    const items = await fittedItems(this.name, chain, parsed, lanes, joinIx, {
      signerRoles: {
        [authority.toBase58()]: 'pool-owner',
        ...(owner && !owner.equals(authority) && { [owner.toBase58()]: 'pool-group-role' }),
      },
      tokenAddressesOf: (chunk) => chunk.map((l) => l.mint.toBase58()),
      describe: (l) =>
        `the member ${l.mint.toBase58()}${listed.length ? ` (with 2 accounts per each of the ${listed.length} listed fee token(s); pass budget.lookupTableAddresses with a table holding the group, its registry, the fee mints and the member's fee vaults)` : ''}${l.claimTrailing.length ? ` (with ${l.claimTrailing.length} accounts proving its former group's claim; past 4 escrow-frozen entries pass budget.lookupTableAddresses with a table holding them, which fits up to 16 under the 64 account locks; beyond that have the former group's FEE_COLLECTOR release the claim, releasePoolGroupFeeClaim)` : ''}`,
      // a fee vault created or emptied in the same transaction, first: simulated with it (the item
      // carries its prelude; review 57 n-3, as B-9 for the lanes). A chunk whose prelude was moved
      // to an earlier transaction is not simulated here (`fittedItems`)
      ...joinPackOptions(
        ref.program,
        prelude,
        withdrawals,
        inMintVaults,
        new Set(memberAddresses.map((a) => a.toBase58())),
      ),
      // review G2-3: the member PDAs (and a missing registry) weigh in the fitted trace
      createdPdasOf: (chunk) => [
        ...(!registryInfo ? [registryAddress] : []),
        ...chunk.map((l) => poolGroupPdas.groupMember(ref.program, l.mint)),
      ],
    })
    const rule4 = stops.filter((st) => st.rule === 4)
    return {
      group: ref.group,
      items: items.map((item) => {
        // a split prelude (a fee vault's creation alone) creates no pool-group PDA
        const joins = item.instructions.some((ix) => ix.programId.equals(ref.program))
        const first = items.find((i) =>
          i.instructions.some((ix) => ix.programId.equals(ref.program)),
        )
        return {
          ...item,
          createdPdas: joins
            ? [
                ...(item === first && !registryInfo ? [registryAddress] : []),
                ...item.tokenAddresses.map((m) =>
                  poolGroupPdas.groupMember(ref.program, new PublicKey(m)),
                ),
              ]
            : [],
        }
      }),
      // the judge sees the group's lanes the join stops (rule 4, 5): the op's stop list covers them
      judge: {
        failsClosedSeverity: 'error',
        membership: { acknowledged: stops.map((st) => st.key) },
      },
      // the items do not fit one simulated transaction together; a join changes no lane, so each
      // is judged on its own (found at 10 members on the fork)
      judgeEach: items.length > 1,
      ...(withSplit(items, ref.program) && {
        judgeGroups: judgedWithPreludes(items, ref.program, inMintVaults),
      }),
      expected: {
        'group.owner': group.owner.toBase58(),
        'group.openMembership': group.openMembership,
        ...(indexSensitive && { 'registry.nextMemberIndex': next }),
        'group.feeRecipient': group.admin.feeRecipient.toBase58(),
        'chains.admission': admissionExpected(records),
        'registry.feeTokens': listed.map((t) => t.mint.toBase58()),
        'members.slots': pools.map((p, i) => [entries[i]!.mint.toBase58(), slotSeal(p.tail)]),
        'members.vaults': vaults.map((v) => [v.tokenAddress, v.feeTokenMint, String(v.amount)]),
        ...sealLanes('acknowledgeLiveAdmission', parsed.acknowledged),
        ...sealLanes('acknowledgeStoppedLanes', parsed.stoppedAcknowledged),
        ...(parsed.withdrawFirst && { 'join.withdrawFirst': true }),
        ...(claimPlans.size && {
          'members.feeClaims': [...claimPlans.values()].map((p) => [
            p.mint,
            p.claim.poolGroupAddress,
            p.claim.entries.map((e) => [e.feeTokenMint, String(e.owed)]),
          ]),
        }),
      },
      goingLive: admitted.filter((l) => !deferredLane.has(laneId(l))),
      findings: [
        ...takenSlotFindings(
          pools.map((p, i) => ({ mint: entries[i]!.mint, tail: p.tail })),
          ref.group,
        ),
        ...entries.flatMap((e, i) =>
          v1LanesUncheckedFinding(
            e.mint,
            'the join',
            standaloneLaneCount(perMint[i]!.lanes, perMint[i]!.v1Only),
          ),
        ),
        ...entries.flatMap((e, i) => inheritedFinalityFindings(e, perMint[i]!.lanes, records)),
        ...joinClaimFindings(
          claimPlans,
          listed.map((t) => t.mint),
          (fee) => freezeAuthorities.get(fee) ?? null,
        ),
        ...(parsed.withdrawFirst ? [] : preJoin.findings),
        ...preJoin.skipped,
      ],
      expectedEvents: [
        'GroupMemberJoined',
        ...(claimPlans.size ? (['FeeClaimReleased'] as const) : []),
      ],
      ...((rule4.length || deferred.length) && {
        followUps: (): PoolGroupFollowUp[] => [
          ...(rule4.length
            ? [
                followUp({
                  operation: 'bindPoolGroupMembers',
                  reason: `${rule4.length} hand-linked lane(s) of the joining mints in this group fail closed until counted (MemberLaneNotCounted): bind the members after the join`,
                  inputs: {
                    tokenAddresses: [...new Set(rule4.map((st) => st.key.tokenAddress))],
                  },
                }),
              ]
            : []),
          ...(deferred.length
            ? [
                followUp({
                  operation: 'setPoolGroupMemberRemoteTokens',
                  reason: `${deferred.length} member list(s) did not fit join_group whole: the join lists the chains that fit, and the rest stay unlisted (no lane) until this follow-up lands. Adding chains is not the pool owner's (owner_transition_ok): a CONNECTION_ROLE, CONFIG_ROLE or TOKEN_MANAGER_ROLE holder signs it (update_member_remote_tokens chunks)`,
                  signerRoles: MEMBER_LIST_WRITERS,
                  inputs: {
                    upsert: deferred.map((d) => ({
                      tokenAddress: d.mint,
                      remoteTokens: publicRemoteTokens(d.chains),
                    })),
                    acknowledgeLiveAdmission: admitted.filter((l) => deferredLane.has(laneId(l))),
                  },
                }),
              ]
            : []),
        ],
      }),
      extra: {
        memberIndices,
        stoppedLanes,
        withdrawn,
        ...(claimPlans.size && { feeClaims: joinFeeClaimsResult(claimPlans) }),
        poolGroupTrust: await poolGroupTrustOf(this.name, chain, ref, group, trustedPools(records)),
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
    const decoded = decodeOne(this.name, instructions, ['joinGroup', 'withdrawFeeTokens'], false)
    const ixs = decoded.filter((d) => d.name === 'joinGroup')
    const first = ixs[0]
    if (!first)
      throw new CCTParamsInvalidError(this.name, 'transactions', 'the proposal joins no member')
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
      withdrawFirst: decoded.some((d) => d.name === 'withdrawFeeTokens'),
      stoppedAcknowledged: unsealLanes(sealed, 'acknowledgeStoppedLanes'),
    }
  }
}

/**
 * 2i-d: trims each member list that does not fit one `join_group` alone (with the member's prelude)
 * to the longest prefix that does (its chains in entry order, so whole addresses go first), and
 * returns the rest per mint. A member that does not fit even with an empty list is left whole
 * (`fittedItems` refuses it).
 * @internal
 */
export async function trimJoinLists<
  L extends { mint: PublicKey; entry: { mint: PublicKey; remoteTokens: unknown[] } },
>(
  operation: string,
  chain: SolanaChain,
  parsed: StagedPoolGroupWrite<ParsedGroupWrite>,
  lanes: L[],
  chainsOf: (i: number) => MemberChains,
  joinIx: (chunk: L[]) => Promise<TransactionInstruction>,
  preludeOf: (i: number) => TransactionInstruction[],
): Promise<{ mint: string; chains: MemberChains }[]> {
  const checks = await oneTransactionChecks({
    operation,
    chain,
    payer: parsed.payer,
    items: [],
    ...(parsed.budget && { budget: parsed.budget }),
    ...(parsed.durableNonces && { durableNonces: parsed.durableNonces }),
  })
  const out: { mint: string; chains: MemberChains }[] = []
  for (const [i, lane] of lanes.entries()) {
    const fitsWith = async (chains: MemberChains) => {
      const l = { ...lane, entry: { mint: lane.mint, remoteTokens: memberEntriesOf(chains) } }
      return checks.fits([
        {
          tokenAddresses: [],
          instructions: attachRoleGrants(parsed.program, parsed.signerGrants, [
            ...preludeOf(i),
            await joinIx([l]),
          ]),
        },
      ])
    }
    const all = chainsOf(i)
    if (await fitsWith(all)) continue
    // per address, in entry order
    const ordered = memberEntriesOf(all).flatMap((e) =>
      e.remoteChainSelectors.map((s): [bigint, MemberChainToken] => [
        BigInt(s.toString()),
        all.get(BigInt(s.toString()))!,
      ]),
    )
    if (!(await fitsWith(new Map()))) continue
    let lo = 0
    let hi = ordered.length - 1
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2)
      if (await fitsWith(new Map(ordered.slice(0, mid)))) lo = mid
      else hi = mid - 1
    }
    lane.entry = { mint: lane.mint, remoteTokens: memberEntriesOf(new Map(ordered.slice(0, lo))) }
    out.push({ mint: lane.mint.toBase58(), chains: new Map(ordered.slice(lo)) })
  }
  return out
}

/**
 * The join's prelude options for {@link fittedItems} (review G2-3): per member, the in-mint vault's
 * creation and the listed fee tokens' vault creations (`created first, may go on their own`), and
 * `withdrawFirst`'s withdrawals (kept in the join's transaction: nothing can dust the vault in
 * between, review m5). Each idempotent creation weighs {@link ATA_CREATION_CPIS} CPIs in the trace
 * besides its account's creation (a created PDA: 1, or 3 pre-funded);
 * a pool-program instruction 2 per member it names (the `State` tail's rent transfer and the
 * `GroupMemberJoined` event CPI, `members.rs` `join_group`) plus 1 (the registry's growth); the
 * PDAs' creations are counted apart (`createdPdas`). The join's simulation runs after the
 * in-mint vaults' creations only: a listed vault may be absent (`require_listed_vault_empty`).
 * @internal
 */
export function joinPackOptions<L extends { mint: PublicKey }>(
  program: PublicKey,
  prelude: ReadonlyMap<string, TransactionInstruction[]>,
  withdrawals: ReadonlyMap<string, TransactionInstruction[]>,
  inMintVaults: ReadonlySet<string>,
  /** The joining members' `GroupMember` PDAs. */
  memberKeys: ReadonlySet<string>,
): {
  preludeOf?: (chunk: L[]) => TransactionInstruction[]
  splitPrelude?: () => boolean
  keptPreludeOf?: (l: L) => TransactionInstruction[]
  simulatedPrelude?: (ix: TransactionInstruction) => boolean
  cpisOf: (instructions: readonly TransactionInstruction[]) => number
} {
  const members = (ix: TransactionInstruction) =>
    ix.keys.filter((k) => memberKeys.has(k.pubkey.toBase58())).length
  return {
    cpisOf: (instructions) =>
      instructions.reduce(
        (n, ix) =>
          n +
          (ix.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID)
            ? ATA_CREATION_CPIS
            : ix.programId.equals(program)
              ? 2 * Math.max(1, members(ix)) + 1
              : 0),
        0,
      ),
    ...(prelude.size && {
      preludeOf: (chunk: L[]) => chunk.flatMap((l) => prelude.get(l.mint.toBase58()) ?? []),
      splitPrelude: () => true,
      keptPreludeOf: (l: L) => withdrawals.get(l.mint.toBase58()) ?? [],
      simulatedPrelude: (ix: TransactionInstruction) =>
        !ix.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID) ||
        inMintVaults.has(ix.keys[1]?.pubkey.toBase58() ?? ''),
    }),
  }
}

/** Whether `fittedItems` split a prelude into an item of its own (an item without a pool-program instruction). */
const withSplit = (items: readonly PoolGroupPackItem[], program: PublicKey) =>
  items.some((i) => !i.instructions.some((ix) => ix.programId.equals(program)))

/**
 * The judge groups of items with split preludes: each pool-program item with the split
 * preludes before it (account creations its simulation needs), so no item is judged without them.
 * @internal
 */
export function judgedWithPreludes(
  items: readonly PoolGroupPackItem[],
  program: PublicKey,
  /**
   * The created accounts the judged item needs (a leave: the recipients of the sweeps that move
   * fees); other creations of its split prelude are left out, so the judged unit stays within
   * one transaction's instruction trace (gate 40 round 2, item 15). Omitted: every one.
   */
  needed?: ReadonlySet<string>,
): TransactionInstruction[][] {
  return items
    .filter((i) => i.instructions.some((ix) => ix.programId.equals(program)))
    .map((i) => {
      const mints = new Set(i.tokenAddresses)
      const own = items
        .filter(
          (p) =>
            !p.instructions.some((ix) => ix.programId.equals(program)) &&
            p.tokenAddresses.some((m) => mints.has(m)),
        )
        .flatMap((p) => p.instructions)
        .filter(
          (ix) =>
            !needed ||
            !ix.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID) ||
            needed.has(ix.keys[1]?.pubkey.toBase58() ?? ''),
        )
      return [...own, ...i.instructions]
    })
}

/** Parses an optional boolean flag (defaults to `false`). */
function parseFlag(operation: string, param: string, value: unknown): boolean {
  if (value !== undefined && typeof value !== 'boolean')
    throw new CCTParamsInvalidError(operation, param, 'must be a boolean')
  return value === true
}

/** One fee vault a join requires empty: the in-mint vault, or a listed token's. */
type JoinVault = {
  tokenAddress: string
  feeTokenMint: string
  amount: bigint
  frozen: boolean
  /** 2i-g: what a claim in the vault PDA holds of it (never withdrawable, rule E); 0 without. */
  held?: bigint
  /** 2i-g: what may stay in it at the join (a fold: the held part; otherwise 0). */
  allowed?: bigint
  /** 2i-g: the join drops this token's claim entry because the claim group's escrow is frozen. */
  escrowDropped?: true
}

/**
 * The vaults a join requires absent or empty (`require_fee_vault`, `require_listed_vault_empty`):
 * per joining mint, its in-mint vault and each listed token's (one paged read; a listed token equal
 * to the mint is its in-mint vault).
 */
/**
 * Whether a vault is frozen: the account-state byte (108) of a token account, read only when a
 * token program owns it (review m6). Pure.
 * @internal
 */
export const vaultFrozen = (a: AccountInfo<Buffer> | null | undefined): boolean =>
  tokenAccountIsFrozen(a)

async function joinVaults(
  chain: SolanaChain,
  program: PublicKey,
  pools: readonly PoolState[],
  listed: readonly ListedFeeToken[],
): Promise<JoinVault[]> {
  const wanted = pools.flatMap((pool) => {
    const mint = pool.state.mint
    const own = feeVaultTokenAccount(program, pool)
    return [
      { mint, feeMint: mint, vault: own },
      ...listed
        .filter((t) => !t.mint.equals(mint))
        .map((t) => ({
          mint,
          feeMint: t.mint,
          vault: listedFeeVault(program, mint, t.mint, feeMintOwner(t)),
        })),
    ]
  })
  const infos = await getMultipleAccountsInfoPaged(
    chain.connection,
    wanted.map((w) => w.vault),
  )
  return wanted.map((w, i) => ({
    tokenAddress: w.mint.toBase58(),
    feeTokenMint: w.feeMint.toBase58(),
    amount: tokenAccountAmount(infos[i]),
    frozen: vaultFrozen(infos[i]),
  }))
}

/**
 * The join's vault rule (2g B5, G6 Q11; 2i-g R15): every vault absent, empty, or (a fold) holding
 * at most what the folded claim holds. A funded vault is emptied first with `withdrawFirst`, which
 * takes only its free part (`balance - held`, rule E); a frozen funded vault cannot be (thaw
 * first), and neither can a held part another group is owed. Pure.
 * @returns The vaults `withdrawFirst` empties, each with the free amount it withdraws.
 * @throws {@link CCTParamsInvalidError} otherwise (`FeeVaultNotEmpty`)
 * @internal
 */
export function requireJoinVaults(
  operation: string,
  vaults: readonly JoinVault[],
  withdrawFirst: boolean,
): { tokenAddress: string; feeTokenMint: string; amount: bigint }[] {
  const over = vaults.filter((v) => v.amount > (v.allowed ?? 0n))
  const frozen = over.filter((v) => v.frozen)
  if (frozen.length)
    throw new CCTParamsInvalidError(
      operation,
      'poolGroupMembers',
      `${frozen.map((v) => `${v.tokenAddress}'s fee vault holds ${v.amount} of ${v.feeTokenMint}, frozen`).join('; ')} (FeeVaultNotEmpty): no withdrawal can move a frozen balance, so thaw the vault first (the fee mint's freeze authority), then withdraw it (withdrawFirst)${frozen.some((v) => (v.held ?? 0n) > 0n) ? "; a former group's dropped entry of a token this group lists keeps the join refused while that vault stays frozen with a balance: join a group that does not list it, or have the vault thawed and drained" : ''}`,
    )
  // what stays once the free part is withdrawn: the held part, which only a fold may keep
  const stuck = over.filter((v) => (v.held ?? 0n) > (v.allowed ?? 0n))
  if (stuck.length)
    throw new CCTParamsInvalidError(
      operation,
      'poolGroupMembers',
      `${stuck.map((v) => `${v.tokenAddress}'s fee vault holds ${v.amount} of ${v.feeTokenMint}, ${v.held} of it owed to a former group`).join('; ')} (FeeVaultNotEmpty): the owed part is never withdrawable (FeeClaimPending); drain the claim (sweepPoolGroupFeeClaim) or have its FEE_COLLECTOR release it first${stuck.some((v) => v.escrowDropped) ? ". A drain cannot move an entry whose former group's escrow is frozen while its recipient's account is gated: only a release by that group's FEE_COLLECTOR, a thaw of the escrow or the recipient's account, or a join of a group that does not list the token gets past it" : ''}`,
    )
  const funded = over.map((v) => ({ ...v, free: v.amount - (v.held ?? 0n) }))
  if (funded.length && !withdrawFirst)
    throw new CCTParamsInvalidError(
      operation,
      'withdrawFirst',
      `${funded.map((v) => `${v.tokenAddress}'s fee vault holds ${v.amount} of ${v.feeTokenMint}${v.held ? ` (${v.free} free, ${v.held} owed to the group it left)` : ''}`).join('; ')} (FeeVaultNotEmpty): fees earned before a join are the token owner's, swept to the group at its leave otherwise. Pass withdrawFirst: true to withdraw them to authority in the join's transaction, or withdraw them first with withdrawFeeTokens`,
      {
        context: {
          vaults: funded.map(({ tokenAddress, feeTokenMint, amount }) => ({
            tokenAddress,
            feeTokenMint,
            amount,
          })),
        },
      },
    )
  return funded.map(({ tokenAddress, feeTokenMint, free }) => ({
    tokenAddress,
    feeTokenMint,
    amount: free,
  }))
}

/**
 * 2i-g D-pre: the other non-empty vaults of each joining mint's PDA (a token the group does not
 * list): their free part, unfrozen, is what `withdrawFirst` also withdraws, since the group's
 * FEE_COLLECTOR can take it during the membership (`withdraw_member_fee_tokens`); without
 * `withdrawFirst` they are reported (`FEE_VAULT_UNLISTED`). A listing the RPC refuses is reported.
 * Nothing before 2i-g. @internal
 */
async function preJoinVaults(
  operation: string,
  chain: SolanaChain,
  stage: PoolGroupProgramStage,
  program: PublicKey,
  mints: readonly PublicKey[],
  required: readonly JoinVault[],
  claims: ReadonlyMap<string, JoinClaimPlan>,
): Promise<{
  withdrawable: { tokenAddress: string; feeTokenMint: string; amount: bigint }[]
  findings: MultiTokenPoolLaneFinding[]
  skipped: MultiTokenPoolLaneFinding[]
}> {
  const withdrawable: { tokenAddress: string; feeTokenMint: string; amount: bigint }[] = []
  const findings: MultiTokenPoolLaneFinding[] = []
  // review 65 m1: what no withdrawal can move now is reported, never withdrawn (it would revert
  // the whole join)
  const skipped: MultiTokenPoolLaneFinding[] = []
  if (!stageAtLeast(stage, '2i-g')) return { withdrawable, findings, skipped }
  const finding = (tokenAddress: string, reason: string): MultiTokenPoolLaneFinding => ({
    check: 'FEE_VAULT_UNLISTED',
    severity: 'warning',
    tokenAddress,
    remoteChainSelector: 0n,
    reason,
  })
  for (const mint of mints) {
    const m = mint.toBase58()
    let balances
    try {
      balances = await listPoolGroupMemberFeeBalances(chain, program, mint)
    } catch (err) {
      findings.push(
        finding(
          m,
          `the fee vault of ${m} could not be listed (${err instanceof Error ? err.message : String(err)}): a balance in a token the group does not list stays in it, and the group's FEE_COLLECTOR can withdraw it during the membership; withdraw such balances first with withdrawFeeTokens`,
        ),
      )
      continue
    }
    const plan = claims.get(m)
    const others = balances.filter(
      (b) => !required.some((v) => v.tokenAddress === m && v.feeTokenMint === b.feeTokenAddress),
    )
    const mintInfos = others.length
      ? await getMultipleAccountsInfoPaged(
          chain.connection,
          others.map((b) => new PublicKey(b.feeTokenAddress)),
        )
      : []
    const pda = deriveTokenPoolFeeVaultPda(program, mint)
    for (const [i, b] of others.entries()) {
      const free = b.amount - heldAmount(plan?.heldOf.get(b.feeTokenAddress) ?? 0n, b.amount)
      if (free <= 0n) continue
      const why = preJoinWithdrawGate(pda, b, mintInfos[i])
      if (why) {
        skipped.push(
          finding(
            m,
            `the fee vault of ${m} holds ${free} of ${b.feeTokenAddress}, a token the group does not list, which no withdrawal can move now (${why}): the join leaves it, and the group's FEE_COLLECTOR can withdraw it during the membership once it can move (D-pre)`,
          ),
        )
        continue
      }
      withdrawable.push({ tokenAddress: m, feeTokenMint: b.feeTokenAddress, amount: free })
      findings.push(
        finding(
          m,
          `the fee vault of ${m} holds ${free} of ${b.feeTokenAddress}, a token the group does not list: it stays the token owner's only until the join; the group's FEE_COLLECTOR can withdraw it during the membership (D-pre). Pass withdrawFirst: true to withdraw it in the join's transaction`,
        ),
      )
    }
  }
  return { withdrawable, findings, skipped }
}

/**
 * Why the owner's `withdraw_fee_tokens` cannot move a D-pre balance now (review 65 m1), or `null`:
 * an account that is not the vault's ATA (the instruction derives the ATA), a closed or
 * uninitialized fee mint, a frozen account, or a gated mint (TransferHook, paused). Pure.
 * @internal
 */
export function preJoinWithdrawGate(
  pda: PublicKey,
  b: { feeTokenAddress: string; tokenAccount: string; tokenProgram: string; frozen?: true },
  mintInfo: AccountInfo<Buffer> | null | undefined,
): string | null {
  const feeMint = new PublicKey(b.feeTokenAddress)
  if (!mintInfo || !isTokenProgram(mintInfo.owner) || !isInitializedMint(mintInfo))
    return 'its fee mint is closed or not initialized'
  if (
    b.tokenAccount !== getAssociatedTokenAddressSync(feeMint, pda, true, mintInfo.owner).toBase58()
  )
    return "the account is not the fee vault's associated token account"
  if (b.frozen) return 'the account is frozen'
  const gate = feeMintGate(mintInfo)
  return gate ? `the fee mint is gated: ${gate}` : null
}

/**
 * `join_group`'s trailing allowance per member (program fix round 5, `JOIN_TRAILING_PER_MEMBER`,
 * `members.rs:66-83`): 3 (the left group's proof, the claim's rent payer, its former group) plus 3
 * per entry (the vault token account; for an escrow-frozen drop also the former group's escrow and
 * its recipient's token accounts), so every claim the program can hold fits the cap (81). The
 * transaction's 64 account locks bind first: the packer counts the real accounts. @internal
 */
export const MAX_JOIN_TRAILING_PER_MEMBER = 3 + 3 * MAX_FEE_CLAIM_ENTRIES_MERGED

/**
 * The join's trailing cap (`members.rs:384`, review 65 m3, program fix round 5): at most
 * {@link MAX_JOIN_TRAILING_PER_MEMBER} trailing accounts per member. A member's own (its left
 * group's proof and its claim's accounts) are checked alone: within that, any chunk of members fits
 * its cap, deduplicated or not. Over it, the program would fail with a generic code whose recovery
 * text names an old SDK; this names the claim instead. Pure.
 * @throws {@link CCTParamsInvalidError} (param `poolGroupMembers`) for a member over the cap
 * @internal
 */
export function requireJoinTrailingCap(
  operation: string,
  lanes: readonly {
    mint: PublicKey
    left: string | null | undefined
    claimTrailing: readonly AccountMeta[]
  }[],
  proofs: readonly PublicKey[],
): void {
  for (const l of lanes) {
    const own = joinTrailing(
      proofs.filter((p) => p.toBase58() === l.left),
      [l.claimTrailing],
    ).length
    if (own > MAX_JOIN_TRAILING_PER_MEMBER)
      throw new CCTParamsInvalidError(
        operation,
        'poolGroupMembers',
        `${l.mint.toBase58()} needs ${own} trailing accounts to show its former group's claim (its left group's proof, the claim's rent payer and former group, its dropped entries' vaults, escrow and recipient accounts), over the ${MAX_JOIN_TRAILING_PER_MEMBER} join_group takes per member: have the former group's FEE_COLLECTOR release the claim (releasePoolGroupFeeClaim), or drain what can move first (sweepPoolGroupFeeClaim), then join`,
        { context: { trailing: own, cap: MAX_JOIN_TRAILING_PER_MEMBER } },
      )
  }
}

/**
 * The trailing accounts of one `join_group` (all matched by key): the left groups' proofs, then
 * each member's claim accounts (2i-g), each key once. @internal
 */
export function joinTrailing(
  proofs: readonly PublicKey[],
  claimTrailing: readonly (readonly AccountMeta[])[],
): AccountMeta[] {
  const out: AccountMeta[] = proofs.map((p) => meta(p, false))
  for (const m of claimTrailing.flat()) {
    const at = out.findIndex((o) => o.pubkey.equals(m.pubkey))
    if (at < 0) out.push(m)
    else if (m.isWritable) out[at] = { ...out[at]!, isWritable: true }
  }
  return out
}

/** The claims a join folds or abandons, for its result. @internal */
export function joinFeeClaimsResult(
  plans: ReadonlyMap<string, JoinClaimPlan>,
): NonNullable<JoinPoolGroupResult['feeClaims']> {
  return [...plans.values()].map((p) => ({
    tokenAddress: p.mint,
    poolGroupAddress: p.claim.poolGroupAddress,
    outcome: p.sameGroup ? ('folded' as const) : ('abandoned' as const),
    entries: p.entries.map(({ feeTokenMint, owed, fate }) => ({ feeTokenMint, owed, fate })),
  }))
}

/** `withdrawFirst`'s instructions for one mint: the owner's `withdrawFeeTokens` per funded vault, to `authority`. */
async function withdrawInstructions(
  chain: SolanaChain,
  program: PublicKey,
  payer: PublicKey,
  authority: PublicKey,
  vaults: readonly { tokenAddress: string; feeTokenMint: string }[],
  pool: PoolState,
): Promise<TransactionInstruction[]> {
  if (!vaults.length) return []
  const { WithdrawFeeTokens } = await import('../../token-pool/operations/withdraw-fee-tokens.ts')
  const op = new WithdrawFeeTokens()
  const out: TransactionInstruction[] = []
  for (const v of vaults)
    out.push(
      ...(
        await op.generate(chain, {
          tokenAddress: pool.state.mint.toBase58(),
          poolProgramAddress: program.toBase58(),
          feeTokenAddress: v.feeTokenMint,
          recipient: authority.toBase58(),
          payer: payer.toBase58(),
          authority: authority.toBase58(),
        })
      ).instructions,
    )
  return out
}

/** A slot as the join's snapshot seals it (what the slot guards read). */
const slotSeal = (tail: PoolGroupStateTail) =>
  tail.layout === 'group64'
    ? [tail.group, tail.member, tail.left, tail.pausedOutbound, tail.pausedInbound]
    : tail.layout

/**
 * A join or bind that takes a slot another group holds with a pause in force drops that group's
 * token pause on the mint (harmless: rule 2 stops the mint's lanes there): one warning per mint.
 * @internal
 */
export function takenSlotFindings(
  slots: readonly { mint: PublicKey; tail: PoolGroupStateTail }[],
  group: PublicKey,
): MultiTokenPoolLaneFinding[] {
  return slots.flatMap(({ mint, tail }) =>
    tail.layout === 'group64' &&
    tail.group !== group.toBase58() &&
    (tail.pausedOutbound || tail.pausedInbound)
      ? [
          {
            check: 'SLOT_TAKEN' as const,
            severity: 'warning' as const,
            tokenAddress: mint.toBase58(),
            remoteChainSelector: 0n,
            reason: `the write takes the slot of ${mint.toBase58()} from the pool group ${tail.group}, dropping its token pause there (outbound ${tail.pausedOutbound}, inbound ${tail.pausedInbound}); harmless: the mint's lanes in ${tail.group} stop anyway (rule 2, LaneMintNotMember)`,
          },
        ]
      : [],
  )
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

/**
 * Parses a uniform entry: `null` (drop) or `{ token, decimals }`, the token as the hex of its stored
 * bytes (1-64, not all zero).
 * @throws {@link CCTParamsInvalidError} if it is malformed (`InvalidMemberRemoteTokens`)
 */
function parseUniformRemoteToken(operation: string, param: string, v: unknown): MemberUniform {
  if (v === null) return null
  const token: unknown = Reflect.get(Object(v), 'token')
  const decimals: unknown = Reflect.get(Object(v), 'decimals')
  if (typeof token !== 'string' || !/^0x([0-9a-fA-F]{2}){1,64}$/.test(token))
    throw new CCTParamsInvalidError(
      operation,
      `${param}.token`,
      'must be the hex of 1-64 bytes (0x…), as each lane stores it',
    )
  const bytes = Buffer.from(token.slice(2), 'hex')
  if (bytes.every((b) => b === 0))
    throw new CCTParamsInvalidError(
      operation,
      `${param}.token`,
      'must not be all zero (InvalidMemberRemoteTokens)',
    )
  if (typeof decimals !== 'number' || !Number.isInteger(decimals) || decimals < 0 || decimals > 255)
    throw new CCTParamsInvalidError(operation, `${param}.decimals`, 'must be an integer 0-255')
  return { token: bytes, decimals }
}

const sameUniform = (a: MemberUniform, b: MemberUniform) =>
  !a || !b ? !a && !b : a.token.equals(b.token) && a.decimals === b.decimals

/** A list's entries for an instruction: the per-chain entries, then the uniform entry. */
const entriesWithUniform = (chains: MemberChains, uniform: MemberUniform) => [
  ...memberEntriesOf(chains),
  ...(uniform
    ? [{ remoteChainSelectors: [], token: { address: uniform.token }, decimals: uniform.decimals }]
    : []),
]

/** A member's named connection policy (b1: the scope its following lanes are judged by), if any. */
function connectionScopeOf(
  ref: ParsedPoolGroupRef,
  member: PoolGroupMemberAccount,
): PublicKey | undefined {
  const id = member.policyIds[POLICY_TYPE_INDEX.connection]
  return id === null || id === undefined
    ? undefined
    : poolGroupPdas.policy(ref.program, ref.group, id)
}

/**
 * Who may add chains to a member's list (`update_member_remote_tokens`, `token_gate` with
 * CONNECTION: `state.rs:2008-2012`); the pool owner only drops (`owner_transition_ok`).
 */
const MEMBER_LIST_WRITERS: PoolGroupRole[] = [
  'CONNECTION_ROLE',
  'CONFIG_ROLE',
  'TOKEN_MANAGER_ROLE',
]

// ─── set_member_remote_tokens ────────────────────────────────────────────────────────────────

/** A member's uniform entry (no chain, a token), or none. */
type MemberUniform = { token: Buffer; decimals: number } | null

/**
 * One member's change: chains to add or replace, chains to drop, the uniform entry's change
 * (`undefined` keeps it); from a proposal, the full list (`replace`, with its uniform entry) or the
 * `update_member_remote_tokens` chunks it replays (`deltas`, 2i-d).
 */
type MemberWrite = {
  upsert: MemberChains
  remove: Set<bigint>
  uniform?: MemberUniform
  replace?: MemberChains
  replaceUniform?: MemberUniform
  deltas?: MemberRemoteTokensUpdate[]
}

type ParsedSetRemoteTokens = ParsedGroupWrite & {
  rentReceiver?: PublicKey
  /** `excludeChains` named a chain (a 2i exclusion entry). */
  excludes?: boolean
  /** Per mint. */
  updates: Map<string, MemberWrite>
  confirmDroppedLanes: PoolGroupLaneKey[]
  closeDroppedLanes: boolean
  confirmInFlightDrained: PoolGroupLaneKey[]
  confirmRemoteOutboundStopped: PoolGroupLaneKey[]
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
      const u: MemberWrite = updates.get(mint) ?? { upsert: new Map(), remove: new Set<bigint>() }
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
      // named even with no entry: `remoteTokens: []` with `rentReceiver` changes only the receiver
      const u = slot(mint)
      for (const [s, t] of parseMemberChains(
        this.name,
        `upsert[${i}].remoteTokens`,
        Reflect.get(Object(m), 'remoteTokens'),
      ))
        u.upsert.set(s, t)
    })
    const uniforms: unknown = params.uniformRemoteTokens ?? []
    if (!Array.isArray(uniforms))
      throw new CCTParamsInvalidError(this.name, 'uniformRemoteTokens', 'must be an array')
    uniforms.forEach((u: unknown, i) => {
      const at = `uniformRemoteTokens[${i}]`
      const mint = parsePublicKey(
        this.name,
        `${at}.tokenAddress`,
        Reflect.get(Object(u), 'tokenAddress'),
      ).toBase58()
      if (slot(mint).uniform !== undefined)
        throw new CCTParamsInvalidError(this.name, at, `${mint} is named twice`)
      slot(mint).uniform = parseUniformRemoteToken(
        this.name,
        `${at}.remoteToken`,
        Reflect.get(Object(u), 'remoteToken'),
      )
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
    // 2i a11: the exclusion entry (an empty token, decimals 0) holds the member's opt-outs
    const excluded = parseLaneKeys(this.name, 'excludeChains', params.excludeChains)
    for (const l of excluded) {
      const u = slot(l.tokenAddress)
      if (u.upsert.has(l.remoteChainSelector) || u.remove.has(l.remoteChainSelector))
        throw new CCTParamsInvalidError(
          this.name,
          'excludeChains',
          `${laneId(l)} is also upserted or removed`,
        )
      u.upsert.set(l.remoteChainSelector, { token: Buffer.alloc(0), decimals: 0 })
    }
    if (!updates.size)
      throw new CCTParamsInvalidError(
        this.name,
        'upsert',
        params.rentReceiver === undefined
          ? 'give upsert, removeChains, excludeChains or uniformRemoteTokens'
          : 'name the members whose rent receiver changes: upsert with remoteTokens: [] changes only the receiver',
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
      excludes: excluded.length > 0,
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
      confirmRemoteOutboundStopped: parseLaneKeys(
        this.name,
        'confirmRemoteOutboundStopped',
        params.confirmRemoteOutboundStopped,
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
   * `set_member_remote_tokens` with each member's merged list (its uniform entry kept unless
   * `uniformRemoteTokens` names it), then (with `closeDroppedLanes`)
   * `close_group_lanes` per chain for the lanes the write drops, in the same transaction. On a 2i-d
   * program, a member whose list does not fit one transaction is written in
   * `update_member_remote_tokens` chunks instead ({@link memberUpdateItems}): each chain's change in
   * one chunk with the lanes it closes or creates paused, removals last unless the 256-chain cap
   * needs room, a uniform replacement in one chunk; every chunk is valid on the current list, so a
   * partial run leaves a valid list and running the write again resumes it. A proposal's re-check
   * after part of its batch landed replays only the chunks that do not already hold and reports
   * the member list as moved (the snapshot binds the list the chunks were planned on): generate the
   * write again for the rest (review 43 m-8). With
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
    parsed: StagedPoolGroupWrite<ParsedSetRemoteTokens>,
  ): Promise<PoolGroupWritePlan<SetPoolGroupMemberRemoteTokensResult>> {
    const { ref, authority } = parsed
    const { group } = await readPoolGroup(this.name, chain, { ...ref, expectedOwner: undefined })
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
    // the lists after the write (2i: with the uniform entry, kept unless named)
    const after = members.map(({ mint, member, chains }) => {
      const u = parsed.updates.get(mint)!
      const uniformBefore = memberUniformOf(member)
      const base = { mint, member, before: chains, uniformBefore }
      if (u.deltas) {
        // a proposal's update chunks, replayed on the current list (2i-d)
        const m = meaningOf(replayMemberUpdates(this.name, mint, memberSectionOf(member), u.deltas))
        return { ...base, chains: m.chains, uniform: m.uniform }
      }
      if (u.replace) return { ...base, chains: u.replace, uniform: u.replaceUniform ?? null }
      const next: MemberChains = new Map(chains)
      for (const s of u.remove) next.delete(s)
      for (const [s, t] of u.upsert) next.set(s, t)
      return { ...base, chains: next, uniform: u.uniform === undefined ? uniformBefore : u.uniform }
    })
    if (parsed.excludes)
      requireStage(
        parsed.programStage,
        '2i',
        ref.program,
        this.name,
        'a member exclusion entry (excludeChains)',
      )
    if ([...parsed.updates.values()].some((u) => u.uniform !== undefined))
      requireStage(
        parsed.programStage,
        '2i',
        ref.program,
        this.name,
        'a member uniform entry (uniformRemoteTokens)',
      )
    requireMemberChainCap(this.name, 'upsert', after, parsed.programStage)
    // each member's scope source (b1: its connection policy's): which lanes it wants (review M-2)
    // and whether its uniform entry serves unlisted chains (review 43 m-9)
    const sourceOf = await memberSourceReader(
      chain,
      parsed.programStage,
      ref.program,
      ref.group,
      group,
      all.flatMap(({ member }) => {
        const scope = connectionScopeOf(ref, member)
        return scope ? [scope] : []
      }),
    )
    const served = (member: PoolGroupMemberAccount, uniform: MemberUniform) =>
      sourceOf(connectionScopeOf(ref, member)).kind === 'memberUniform' ? uniform : null
    requireOwnRemoteTokens(
      this.name,
      'upsert',
      after.map(({ mint, member, chains, uniform }) => ({
        mint,
        chains,
        uniform: served(member, uniform),
      })),
      all.map(({ mint, member, chains }) => ({
        mint,
        chains,
        uniform: served(member, memberUniformOf(member)),
      })),
    )
    // 2g (members.rs set_member_remote_tokens): any change is CONNECTION's (token_gate); the pool
    // owner may only drop chains (its opt-out), and alone replaces the rent receiver
    const byTokenOwner = pools.every((p) => p.state.owner.equals(authority))
    // 2i: the uniform entry kept or dropped, never set anew (`owner_uniform_ok`); a chain moved
    // into the exclusion entry is the owner's opt-out (`owner_transition_ok`, `owner_may_write`)
    const onlyDrops = after.every(
      ({ before, chains, uniform, uniformBefore }) =>
        [...chains].every(([s, t]) => {
          const old = before.get(s)
          if (!t.token.length) return true
          return !!old && old.token.equals(t.token) && old.decimals === t.decimals
        }) &&
        (!uniform || sameUniform(uniform, uniformBefore)),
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
    // review M-2: a lane is dropped iff the program's `member_wants` is false after the write (an
    // exclusion, or no token under the lane's scope source), re-pointed iff its resolved token
    // changes; a lane a uniform entry or a provider serves on a chain the list never names is
    // neither
    for (const { mint, member, before, chains, uniform, uniformBefore } of after) {
      const lanes = new Set(member.lanePayers.map((p) => p.remoteChainSelector))
      for (const s of lanes) {
        const key = { tokenAddress: mint, remoteChainSelector: s }
        const st = stateOf.get(laneId(key))
        const readable = st && !isUnread(st) ? st : undefined
        const entry = readable && closeLaneEntry(this.name, ref.program, member, readable)
        // a lane read follows its scope (b1: its member's connection policy); an unread one is
        // judged by every scope it may follow (dropped when any drops it: confirmed, never closed)
        const scopes = entry
          ? [stageAtLeast(parsed.programStage, '2i-b1') ? entry.connectionPolicy : undefined]
          : [undefined, connectionScopeOf(ref, member)]
        const resolved = scopes.map((scope) => ({
          was: resolveMemberRemoteToken(before, uniformBefore, s, sourceOf(scope)),
          now: resolveMemberRemoteToken(chains, uniform, s, sourceOf(scope)),
        }))
        if (resolved.some((r) => !memberWants(r.now))) {
          const live = !readable || !pausedBothWays(readable)
          dropped.push({ key, live, ...(readable && entry && { state: readable, entry }) })
        } else if (resolved.some((r) => memberWants(r.now) && !sameResolvedToken(r.was, r.now)))
          repointed.push(key)
      }
      for (const s of chains.keys()) {
        // an excluded chain is the member's opt-out: no lane goes live there
        if (!chains.get(s)!.token.length) continue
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
      parsed.confirmRemoteOutboundStopped,
    )
    const client = createPoolGroupProgram(chain, ref.program, parsed.payer)
    const registry = poolGroupPdas.groupRegistry(ref.program, ref.group)
    const setIxOf = (indices: number[]) =>
      client.methods
        .setMemberRemoteTokens({
          rentReceiver: parsed.rentReceiver ?? null,
          members: indices.map((i) => ({
            mint: new PublicKey(after[i]!.mint),
            // the uniform entry is part of the list: a set without it would drop it
            remoteTokens: entriesWithUniform(after[i]!.chains, after[i]!.uniform),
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
      parsed.programStage,
    )
    const staleLanes = dropped.map((d) => d.key)
    const lanesToClose = toClose.map((d) => d.key)
    // one follow-up per chain: each op takes one chain and its mints (note 45 decision 3)
    const followUps: PoolGroupFollowUp[] = [
      ...lanesByChain(repointed).map((lanes): PoolGroupFollowUp => ({
        operation: 'materializePoolGroupLanes',
        reason: `${lanes.tokenAddresses.length} driven lane(s) on chain ${lanes.remoteChainSelector} keep their old remote token until re-synced, which the program applies only while the chain's driven lanes are paused: pause them, then materialize with resync`,
        inputs: { ...lanes, resync: true },
      })),
      ...(lanesToClose.length ? [] : lanesByChain(staleLanes)).map((lanes): PoolGroupFollowUp => ({
        operation: 'closePoolGroupLanes',
        reason:
          'the dropped lanes keep working until closed; anyone can close them, which strands inbound messages in flight: pause and drain first, then add confirmInFlightDrained (each lane), which only the caller can give',
        // review r7 m-2: the close refuses a lane not confirmed drained, so the inputs are partial
        knownInputs: lanes,
      })),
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
    const pausedPrefix = parsed.createLanesPaused
      ? await materializeProviderPrefix(chain, parsed.programStage, ref.program, ref.group, group)
      : undefined
    const pausedIxs = pausedPrefix
      ? await pausedLaneInstructions(
          chain,
          ref,
          parsed.payer,
          authority,
          createPaused,
          pausedPrefix,
        )
      : undefined
    const whole = pausedIxs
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
                  parsed.programStage,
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
    // 2i-d: a member whose write does not fit one transaction is written in
    // update_member_remote_tokens chunks instead (design 2i-d §12)
    const items = stageAtLeast(parsed.programStage, '2i-d')
      ? await this.chunkedItems(chain, parsed, whole, {
          after,
          pools,
          setIxOf,
          signerRoles,
          closeIxsOf: (entries) =>
            closeLanesInstructions(
              chain,
              ref,
              parsed.payer,
              authority,
              group.owner,
              entries,
              parsed.programStage,
            ),
          toClose,
          createPaused,
          pausedIxsOf: async (lanes) =>
            pausedLaneInstructions(chain, ref, parsed.payer, authority, lanes, pausedPrefix!),
        })
      : whole
    const uniforms = after.filter((a) => a.uniformBefore || a.uniform)
    return {
      group: ref.group,
      items,
      judge: { failsClosedSeverity: 'error', drainConfirmed: lanesToClose },
      // review 43 m-8: a proposal's update chunks are judged one transaction each, even when the
      // re-plan from a partly executed batch needs fewer
      ...((items.length > 1 || [...parsed.updates.values()].some((u) => u.deltas)) && {
        judgeEach: true,
      }),
      expected: {
        [`members.remoteTokens`]: after.map(({ mint, before }) => [
          mint,
          publicRemoteTokens(before),
        ]),
        // 2i: the uniform entries the write keeps, replaces or drops
        ...(uniforms.length && {
          'members.uniformRemoteTokens': uniforms.map(({ mint, uniformBefore }) => [
            mint,
            uniformBefore
              ? `0x${uniformBefore.token.toString('hex')}:${uniformBefore.decimals}`
              : null,
          ]),
        }),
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
        ...sealLanes('confirmRemoteOutboundStopped', parsed.confirmRemoteOutboundStopped),
        ...sealLanes('createLanesPaused', createPaused),
      },
      goingLive: admitted,
      followUps: () => followUps,
      extra: { staleLanes, lanesToClose },
    }
  }

  /**
   * 2i-d: the write's items when each fits one transaction; otherwise, per member, its
   * `set_member_remote_tokens` item when that one fits, else its list change as
   * `update_member_remote_tokens` chunks ({@link memberUpdateItems}), each with the lanes it closes
   * (`closeDroppedLanes`) or creates paused (`createLanesPaused`) for the chains it touches. Lanes
   * whose chain no chunk touches (a lane on a chain the list did not hold; a listed chain without
   * a lane) follow in their own items. A new rent receiver rides in a member's last chunk (2i-d fix
   * round 1); a member whose list does not change gets a receiver-only update instead of a
   * whole-list `set_member_remote_tokens`, whatever its list's size.
   * @throws {@link CCTParamsInvalidError} (`budget`) if one chain's change does not fit a
   *   transaction
   */
  private async chunkedItems(
    chain: SolanaChain,
    parsed: StagedPoolGroupWrite<ParsedSetRemoteTokens>,
    whole: PoolGroupPackItem[],
    o: {
      after: {
        mint: string
        member: PoolGroupMemberAccount
        before: MemberChains
        chains: MemberChains
        uniform: MemberUniform
      }[]
      pools: { address: PublicKey }[]
      setIxOf: (indices: number[]) => Promise<TransactionInstruction>
      signerRoles: PoolGroupPackItem['signerRoles']
      closeIxsOf: (entries: CloseLaneEntry[]) => Promise<TransactionInstruction[]>
      toClose: { key: PoolGroupLaneKey; entry?: CloseLaneEntry }[]
      createPaused: PoolGroupLaneKey[]
      pausedIxsOf: (lanes: PoolGroupLaneKey[]) => Promise<Map<string, TransactionInstruction[]>>
    },
  ): Promise<PoolGroupPackItem[]> {
    const checks = await oneTransactionChecks({
      operation: this.name,
      chain,
      payer: parsed.payer,
      items: [],
      ...(parsed.budget && { budget: parsed.budget }),
      ...(parsed.durableNonces && { durableNonces: parsed.durableNonces }),
    })
    const fits = (item: PoolGroupPackItem) =>
      checks.fits([
        {
          ...item,
          instructions: attachRoleGrants(parsed.program, parsed.signerGrants, item.instructions),
        },
      ])
    // a member whose list does not change and whose rent receiver does: a receiver-only update
    const receiverOnly = (a: (typeof o.after)[number]) =>
      !!parsed.rentReceiver &&
      !memberUpdateSteps(memberSectionOf(a.member), { chains: a.chains, uniform: a.uniform }).length
    let allFit = !o.after.some(receiverOnly)
    for (const item of whole) if (allFit && !(await fits(item))) allFit = false
    if (allFit) return whole
    const { ref, authority } = parsed
    const client = createPoolGroupProgram(chain, ref.program, parsed.payer)
    const items: PoolGroupPackItem[] = []
    for (const [i, a] of o.after.entries()) {
      const closes = o.toClose.filter((d) => d.key.tokenAddress === a.mint)
      const paused = o.createPaused.filter((l) => l.tokenAddress === a.mint)
      const lanesOf = async (closing: typeof closes, creating: PoolGroupLaneKey[]) => ({
        instructions: [
          ...(closing.length ? await o.closeIxsOf(closing.map((d) => d.entry!)) : []),
          ...(creating.length ? ((await o.pausedIxsOf(creating)).get(a.mint) ?? []) : []),
        ],
        ...(creating.length && { createdPdas: pausedLanePdas(ref.program, creating) }),
      })
      const own = await lanesOf(closes, paused)
      const setItem: PoolGroupPackItem = {
        tokenAddresses: [a.mint],
        instructions: [await o.setIxOf([i]), ...own.instructions],
        ...(own.createdPdas && { createdPdas: own.createdPdas }),
        ...(o.signerRoles && { signerRoles: o.signerRoles }),
      }
      if (!receiverOnly(a) && (await fits(setItem))) {
        items.push(setItem)
        continue
      }
      const mint = new PublicKey(a.mint)
      const member = {
        mint,
        state: o.pools[i]!.address,
        rentReceiver: new PublicKey(a.member.rentReceiver),
        ...(parsed.rentReceiver && { newRentReceiver: parsed.rentReceiver }),
      }
      const touched = new Set<bigint>()
      // review M-2: a lane on a chain neither list names is served (or no longer) by the uniform
      // entry: its close goes with the update that changes the uniform entry
      const unlisted = (c: bigint) => !a.before.has(c) && !a.chains.has(c)
      let uniformTouched = false
      const inChunk = (c: bigint) => touched.has(c) || (uniformTouched && unlisted(c))
      items.push(
        ...(await memberUpdateItems(
          this.name,
          chain,
          parsed,
          { ...member, section: memberSectionOf(a.member) },
          { chains: a.chains, uniform: a.uniform },
          (update) => updateMemberRemoteTokensInstruction(client, ref, authority, member, update),
          (steps: readonly MemberUpdateStep[]) => {
            const chains = new Set(steps.flatMap((s) => (s.kind === 'uniform' ? [] : [s.chain])))
            const uniform = steps.some((s) => s.kind === 'uniform')
            for (const c of chains) touched.add(c)
            if (uniform) uniformTouched = true
            return lanesOf(
              closes.filter(
                (d) =>
                  chains.has(d.key.remoteChainSelector) ||
                  (uniform && unlisted(d.key.remoteChainSelector)),
              ),
              paused.filter((l) => chains.has(l.remoteChainSelector)),
            )
          },
          o.signerRoles,
        )),
      )
      // lanes on chains no chunk touches: their own items, after the chunks
      for (const d of closes.filter((x) => !inChunk(x.key.remoteChainSelector))) {
        const lane = await lanesOf([d], [])
        items.push({ tokenAddresses: [a.mint], instructions: lane.instructions })
      }
      for (const l of paused.filter((x) => !touched.has(x.remoteChainSelector))) {
        const lane = await lanesOf([], [l])
        items.push({
          tokenAddresses: [a.mint],
          instructions: lane.instructions,
          ...(lane.createdPdas && { createdPdas: lane.createdPdas }),
          ...(o.signerRoles && { signerRoles: o.signerRoles }),
        })
      }
    }
    return items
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
      [
        'setMemberRemoteTokens',
        'updateMemberRemoteTokens',
        'closeGroupLanes',
        'materializeGroupLanes',
        'setLanePause',
      ],
      false,
    )
    const sets = ixs.filter((d) => d.name === 'setMemberRemoteTokens')
    const chunks = ixs.filter((d) => d.name === 'updateMemberRemoteTokens')
    const first = sets[0] ?? chunks[0]
    if (!first)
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
          replaceUniform: uniformOfData(field(m, 'remoteTokens')),
        })
    }
    // 2i-d: a member's update chunks, in order, replayed on its list at the re-check
    for (const c of chunks) {
      const { mint, update } = decodedMemberUpdate(c.data)
      if (!mint)
        throw new CCTParamsInvalidError(this.name, 'transactions', 'an update names no mint')
      const at = updates.get(mint.toBase58())
      if (at?.replace)
        throw new CCTParamsInvalidError(
          this.name,
          'transactions',
          `the proposal both sets and updates the list of ${mint.toBase58()}`,
        )
      if (at) at.deltas!.push(update)
      else updates.set(mint.toBase58(), { upsert: new Map(), remove: new Set(), deltas: [update] })
    }
    // the new rent receiver: a set's, or (2i-d) the update chunk that carries it
    const receiver = [
      ...sets.map((s) => field(s.data, 'params', 'rentReceiver')),
      ...chunks.map((c) => decodedMemberUpdate(c.data).update.rentReceiver),
    ].find((r) => r instanceof PublicKey)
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
      ...proposalBase(ref, first.ix.keys[3]!.pubkey, guardOptions),
      updates,
      ...(receiver instanceof PublicKey && { rentReceiver: receiver }),
      // every gate runs again with what the caller confirmed when it was built (S5 review M1)
      confirmDroppedLanes: unsealLanes(sealed, 'confirmDroppedLanes'),
      closeDroppedLanes: closes,
      confirmInFlightDrained: unsealLanes(sealed, 'confirmInFlightDrained'),
      confirmRemoteOutboundStopped: unsealLanes(sealed, 'confirmRemoteOutboundStopped'),
      acknowledged: unsealLanes(sealed, 'acknowledgeLiveAdmission'),
      createLanesPaused,
    }
  }
}

/**
 * `close_group_lanes` instructions for `entries`, one per chain, each with the named records its
 * lanes reference and the group owner's wallet (the fallback refund receiver). On a 2i program
 * (`stage`), the merged account order follows the wallet (P-G Step 0, review 32-B M2): the group's
 * `ProviderConfig` (P-H B1, found by key, initialized or not), then the peel zone, the lanes' mint
 * `State`s (P-G m5: the opt-out close reads the token pause from them and fails
 * `ExitTokenStateMissing` without, even with no pause) and their exit notices (at most
 * {@link MAX_EXIT_NOTICES}), then the lanes. A 2h program reads none of them. @internal
 */
export async function closeLanesInstructions(
  chain: SolanaChain,
  ref: ParsedPoolGroupRef,
  payer: PublicKey,
  authority: PublicKey,
  groupOwner: PublicKey,
  entries: readonly CloseLaneEntry[],
  stage: PoolGroupProgramStage,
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
    const b1 = stageAtLeast(stage, '2i-b1')
      ? await closeLanesB1Extras(chain, ref, selector, lanes)
      : { records: [], extras: [] }
    const records = [...new Set([...lanes.flatMap((l) => l.refs), ...b1.records])].map((r) =>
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
          ...(stageAtLeast(stage, '2i-b1')
            ? [...(await closeLanes2iZone(chain, ref, lanes, false)), ...b1.extras]
            : stageAtLeast(stage, '2i')
              ? await closeLanes2iZone(chain, ref, lanes, true)
              : []),
          ...lanes.flatMap((l) => l.metas),
        ])
        .instruction(),
    )
  }
  return out
}

/**
 * The 2i accounts of `close_group_lanes` between the owner wallet and the lanes: the group-scope
 * `ProviderConfig`, then each mint's `State` and its exit notice against the group, if one exists
 * (the program uses a notice only for a paused opt-out, and checks its window itself).
 * @throws {@link CCTParamsInvalidError} if more than {@link MAX_EXIT_NOTICES} notices would be passed
 */
async function closeLanes2iZone(
  chain: SolanaChain,
  ref: ParsedPoolGroupRef,
  lanes: readonly CloseLaneEntry[],
  groupProviderConfig: boolean,
): Promise<AccountMeta[]> {
  const mints = uniqueKeys(lanes.map((l) => l.mint))
  const notices = await readExitNotices(chain, ref.program, ref.group, mints)
  if (notices.size > MAX_EXIT_NOTICES)
    throw new CCTParamsInvalidError(
      'closePoolGroupLanes',
      'lanes',
      `${notices.size} of these tokens have exit notices; one close passes at most ${MAX_EXIT_NOTICES}: close fewer tokens' lanes at once`,
    )
  return [
    // 2i before b1: the group-scope config leads the zone; b1 moves it among the extras
    ...(groupProviderConfig
      ? [meta(poolGroupPdas.providerConfig(ref.program, ref.group, PublicKey.default), false)]
      : []),
    ...mints.map((m) => meta(deriveTokenPoolConfigPda(ref.program, m), false)),
    ...[...notices.values()].map((n) => meta(new PublicKey(n.address), false)),
  ]
}

/** b1's close extras after the exit zone: at most `len % 6` = 5 (`CLOSE_LANE_ACCOUNTS` = 6). */
const MAX_CLOSE_EXTRAS = 5

/**
 * b1's `close_group_lanes` additions on one chain: each lane's connection scope `ProviderConfig`
 * (the group's, or its member's named policy's; created or not), and the member's named CONNECTION
 * record of a lane that follows it: among the records when it exists, else its PDA among the
 * extras as an absent-record proof (note 33 §8, FR3).
 * @throws {@link CCTParamsInvalidError} if more than five extras would be passed
 */
async function closeLanesB1Extras(
  chain: SolanaChain,
  ref: ParsedPoolGroupRef,
  selector: bigint,
  lanes: readonly CloseLaneEntry[],
): Promise<{ records: string[]; extras: AccountMeta[] }> {
  const scopes = uniqueKeys(lanes.map((l) => l.connectionPolicy ?? PublicKey.default))
  const named = uniqueKeys(lanes.flatMap((l) => (l.connectionPolicy ? [l.connectionPolicy] : [])))
  const recordKeys = named.map((p) => poolGroupPdas.policyChain(ref.program, p, selector))
  const infos = await getMultipleAccountsInfoPaged(chain.connection, recordKeys)
  const records = recordKeys.filter((_, i) => !!infos[i]).map((r) => r.toBase58())
  const extras = [
    ...scopes.map((s) => meta(poolGroupPdas.providerConfig(ref.program, ref.group, s), false)),
    ...recordKeys.filter((_, i) => !infos[i]).map((r) => meta(r, false)),
  ]
  if (extras.length > MAX_CLOSE_EXTRAS)
    throw new CCTParamsInvalidError(
      'closePoolGroupLanes',
      'tokenAddresses',
      `the lanes toward ${selector} need ${extras.length} scope configs and absent-record proofs; one close passes at most ${MAX_CLOSE_EXTRAS}: close the lanes of fewer connection policies at once`,
    )
  return { records, extras }
}

// ─── close_group_members ─────────────────────────────────────────────────────────────────────

type ParsedCloseMembers = ParsedGroupWrite & {
  lanes: { mints: PublicKey[] } | { members: PublicKey[] }
}

/** Closes memberships: the token owner (leaving), or a `CONFIG_ROLE` / `TOKEN_MANAGER_ROLE` holder (removing). */
export class ClosePoolGroupMembers extends PoolGroupWriteOperation<
  ClosePoolGroupMembersParams,
  ParsedCloseMembers,
  ClosePoolGroupMembersResult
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
   * owner renounced), then per member its `GroupMember`, pool `State` (w: marked `left`), rent
   * receiver, the five in-mint sweep accounts (mint, token program, fee vault PDA, its token
   * account, the fee recipient's token account) and four per listed fee token (fee mint, its owner
   * token program, the vault, the recipient's account). The fee recipient's token accounts of the
   * mints and every listed token are created first, idempotently (design m2). The sweep is predicted
   * from the accounts read once (`Sweep::one`).
   * @throws {@link CCTParamsInvalidError} if a token is not a member, still has driven lanes
   *   (close them with closePoolGroupLanes) or counted hand-linked lanes
   *   (`GroupMemberHasLinkedLanes`), `authority` is neither its pool owner nor a `CONFIG_ROLE` /
   *   `TOKEN_MANAGER_ROLE` holder, the token owner leaves under the group's pause
   *   (`MemberPausedByGroup`), or the sweep would fail on the member's own mint
   *   (`MemberFeesFrozen`)
   */
  protected async plan(
    chain: SolanaChain,
    parsed: StagedPoolGroupWrite<ParsedCloseMembers>,
  ): Promise<PoolGroupWritePlan<ClosePoolGroupMembersResult>> {
    const { ref, authority } = parsed
    const addresses =
      'members' in parsed.lanes
        ? parsed.lanes.members
        : parsed.lanes.mints.map((m) => poolGroupPdas.groupMember(ref.program, m))
    const registryAddress = poolGroupPdas.groupRegistry(ref.program, ref.group)
    const {
      group,
      extras: [registryRead, ...extras],
    } = await readPoolGroup(this.name, chain, { ...ref, expectedOwner: undefined }, [
      registryAddress,
      ...addresses,
    ])
    const registryInfo = existingRegistry(registryRead, ref.program)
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
    const g = ref.group.toBase58()
    // 2i P-G a1: the members the group's pause holds, let through by the owner's exit notice
    const pausedLeaves: { i: number; pause: string }[] = []
    for (const [i, p] of pools.entries()) {
      if (!admin && !p.state.owner.equals(authority))
        throw new CCTParamsInvalidError(
          this.name,
          'authority',
          `${authority.toBase58()} is neither the pool owner of ${members[i]!.mint} (leaving) nor a CONFIG_ROLE or TOKEN_MANAGER_ROLE holder of the pool group (removing), who close a membership`,
        )
      requireStateLayout(mints[i]!, p.address, p.tail)
      const bound = p.tail.layout === 'group64' && p.tail.member && p.tail.group === g
      if (bound && p.tail.layout === 'group64' && p.tail.linkedLaneCount > 0) {
        const counted = (await listMintLanes(this.name, chain, ref.program, mints[i]!))
          .filter((l) => l.ext?.poolGroupAddress === g && !l.ext.groupDriven && l.ext.memberCounted)
          .map((l) => String(l.remoteChainSelector))
        throw new CCTParamsInvalidError(
          this.name,
          `tokenAddresses[${i}]`,
          `${members[i]!.mint} still counts ${p.tail.linkedLaneCount} hand-linked lane(s) in this group${counted.length ? ` (toward ${counted.join(', ')})` : ''} (GroupMemberHasLinkedLanes): its token owner unlinks them (unlinkPoolGroupLanes), or a group role detaches them (detachPoolGroupMemberLanes), then it leaves`,
        )
      }
      // G11: the token owner cannot leave a pause its group set (the group, or its token pause)
      const tokenPaused =
        p.tail.layout === 'group64' &&
        p.tail.group === g &&
        (p.tail.pausedOutbound || p.tail.pausedInbound)
      if (!admin && (group.paused || tokenPaused))
        pausedLeaves.push({ i, pause: group.paused ? 'the group pause' : 'its token pause' })
    }
    const exits = await readPausedExits(
      chain,
      parsed.programStage,
      ref.program,
      ref.group,
      pausedLeaves.map(({ i }) => mints[i]!),
    )
    // the leave consumes the notice: (notice, its rent payer), both writable, after the wallet
    const noticeOf = new Map(
      pausedLeaves.map(({ i, pause }) => {
        const n = requirePausedExit(
          this.name,
          `tokenAddresses[${i}]`,
          `the leave of ${members[i]!.mint}`,
          pause,
          members[i]!.mint,
          exits,
          'MemberPausedByGroup',
        )
        return [i, [meta(new PublicKey(n.address), true), meta(new PublicKey(n.rentPayer), true)]]
      }),
    )
    const listed = await readListedFeeTokens(chain, ref.program, {
      info: registryInfo,
      address: registryAddress,
    })
    const recipientWallet = group.admin.feeRecipient
    // 2g D11 + G6: each member's vaults move to the group fee recipient in the same instruction
    // (sweep_member_fees); predicted from the accounts read once
    const swept = await predictLeaveSweeps(
      this.name,
      chain,
      ref.program,
      pools,
      listed,
      recipientWallet,
      admin,
    )
    swept.forEach((sw, i) => {
      const refused = sw.predictions.find((p) => p.kind === 'refused')
      if (refused?.kind === 'refused')
        throw new CCTParamsInvalidError(
          this.name,
          `tokenAddresses[${i}]`,
          `${refused.reason}${refused.error === 'InvalidInputs' ? ' (InvalidInputs): report it' : ''}`,
        )
    })
    // 2i-g rule D: the claim each member's residue becomes (the program writes none before 2i-g)
    const is2iG = stageAtLeast(parsed.programStage, '2i-g')
    const feeClaims = is2iG
      ? (
          await Promise.all(
            swept.map((sw, i) =>
              leaveFeeClaim(
                this.name,
                chain,
                mints[i]!.toBase58(),
                sw.claim,
                sw.pdaInfo,
                sw.residue,
              ),
            ),
          )
        ).filter((c): c is PoolGroupLeaveFeeClaim => !!c)
      : []
    // a claim's creation is one CPI (three over a pre-funded PDA), as a created PDA counts
    const claimCpis = new Map(
      feeClaims.map((c) => {
        const i = mints.findIndex((m) => m.toBase58() === c.tokenAddress)
        const sw = swept[i]!
        const created = !sw.claim
        return [addresses[i]!.toBase58(), created ? ((sw.pdaInfo?.lamports ?? 0) > 0 ? 3 : 1) : 0]
      }),
    )
    const client = createPoolGroupProgram(chain, ref.program, parsed.payer)
    // b1: a leaving member's named policies trail the members (`MemberPolicyMissing` otherwise)
    const memberPolicies = (m: (typeof members)[number]) =>
      stageAtLeast(parsed.programStage, '2i-b1')
        ? [...new Set(m.policyIds.filter((id): id is number => id !== null))].map((id) =>
            poolGroupPdas.policy(ref.program, ref.group, id).toBase58(),
          )
        : []
    const stride = CLOSE_MEMBER_ACCOUNTS + 4 * listed.length
    const policiesOf = (chunk: readonly { policies: string[] }[]) => [
      ...new Set(chunk.flatMap((e) => e.policies)),
    ]
    const entries = members.map((m, i) => ({
      mint: mints[i]!,
      policies: memberPolicies(m),
      notice: noticeOf.get(i) ?? [],
      metas: [
        meta(addresses[i]!, true),
        meta(pools[i]!.address, true), // 2h group 3: the leave marks the `State` tail `left`
        meta(new PublicKey(m.rentReceiver), true),
        ...swept[i]!.inMint,
        // G6: +4 per listed fee token, in list order
        ...leaveListedMetas(ref.program, mints[i]!, listed, recipientWallet),
      ],
    }))
    // m2: the recipient's token account of every mint and listed token, whatever the prediction
    // (none for no member: a split prelude moved out of the leave leaves nothing behind)
    const creations = (chunk: typeof entries) =>
      !chunk.length
        ? []
        : recipientAtaCreations(parsed.payer, recipientWallet, [
            ...chunk.map((e) => ({
              mint: e.mint,
              owner: pools.find((p) => p.state.mint.equals(e.mint))!.state.tokenProgram,
            })),
            ...listed.map((t) => ({ mint: t.mint, owner: t.info?.owner })),
          ])
    const withPrelude = !recipientWallet.equals(PublicKey.default)
    const memberKeys = new Set(addresses.map((a) => a.toBase58()))
    // the recipients the leave's sweeps pay (only those creations matter to its simulation)
    const movingRecipients = new Set(
      swept.flatMap((sw) =>
        sw.predictions.flatMap((p) => (p.kind === 'moved' ? [p.recipient.toBase58()] : [])),
      ),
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
            groupRegistry: registryAddress,
            groupApprover: null,
            authority,
            systemProgram: SystemProgram.programId,
            ...eventAccounts(ref.program),
          })
          .remainingAccounts([
            meta(rentOwnerOf(group.owner, authority), true),
            ...chunk.flatMap((e) => e.notice),
            ...chunk.flatMap((e) => e.metas),
            ...policiesOf(chunk).map((p) => meta(new PublicKey(p), true)),
          ])
          .instruction(),
      {
        signerRoles: { [authority.toBase58()]: admin ? 'pool-group-role' : 'pool-owner' },
        // the policy suffix is read as `len % stride` (review 33-A Nit-1): fewer than a member's
        admits: (chunk) =>
          chunk.filter((e) => e.notice.length).length <= MAX_EXIT_NOTICES &&
          policiesOf(chunk).length < stride,
        tokenAddressesOf: (chunk) => chunk.map((e) => e.mint.toBase58()),
        describe: (e) =>
          `the member ${e.mint.toBase58()}${listed.length ? ` (8 + 4 accounts per each of the ${listed.length} listed fee token(s); pass budget.lookupTableAddresses with a table holding the group, its registry, the fee mints, their token programs, the member's vaults and the fee recipient's token accounts)` : ''}`,
        // the recipient's accounts (idempotent) go first on their own when a member does not fit
        // one transaction with them (Squads)
        ...(withPrelude && {
          simulate: false,
          preludeOf: creations,
          splitPrelude: () => true,
          simulatedPrelude: (ix: TransactionInstruction) =>
            !ix.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID) ||
            movingRecipients.has(ix.keys[1]?.pubkey.toBase58() ?? ''),
        }),
        // gate 40 round 2 (item 15): an idempotent token-account creation runs the token
        // program's size query, the immutable owner and the init, and creates its account (1 CPI,
        // or 3 pre-funded: a created PDA, review R3 nit); the leave per member and swept token
        // about 2 (the transfer, the event)
        cpisOf: (instructions) =>
          instructions.reduce(
            (n, ix) =>
              n +
              (ix.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID)
                ? ATA_CREATION_CPIS
                : ix.programId.equals(ref.program)
                  ? 2 *
                      (1 + listed.length) *
                      ix.keys.filter((k) => memberKeys.has(k.pubkey.toBase58())).length +
                    2 +
                    ix.keys.reduce((c, k) => c + (claimCpis.get(k.pubkey.toBase58()) ?? 0), 0)
                  : 0),
            0,
          ),
      },
    )
    const sweeps = swept.map((sw, i) => ({
      tokenAddress: mints[i]!.toBase58(),
      sweeps: sw.predictions.map((p, j) => sweepOutcomeOf(sw.feeMints[j]!, p)),
    }))
    const left = pools.flatMap((p, i) =>
      p.tail.layout === 'group64' && p.tail.member && p.tail.group === g
        ? [mints[i]!.toBase58()]
        : [],
    )
    const findings: MultiTokenPoolLaneFinding[] = [
      ...sweeps.flatMap((m) =>
        m.sweeps
          .filter((sw) => sw.outcome === 'unswept')
          .map((sw) =>
            unsweptFinding(m.tokenAddress, sw.feeTokenMint, sw.amount, sw.reason, is2iG),
          ),
      ),
      ...feeClaims.map(leaveClaimFinding(g)),
      ...(is2iG ? await unlistedVaultFindings(chain, ref.program, mints, swept) : []),
      ...left.map((mint) => ({
        check: 'LEFT_SLOT' as const,
        severity: 'warning' as const,
        tokenAddress: mint,
        remoteChainSelector: 0n,
        reason: `the slot of ${mint} now holds it in ${g} until that group cuts over: the mint cannot join or be bound in another group of this pool program before (its lanes still linked here fail closed, rule 3)`,
      })),
    ]
    return {
      group: ref.group,
      items,
      judge: { failsClosedSeverity: 'error' },
      // each item fits one transaction; all together do not (10 members overflow a packet, live
      // P7-S1): judge each as its own simulated transaction, as the other batched member ops do
      judgeEach: true,
      ...(withSplit(items, ref.program) && {
        judgeGroups: judgedWithPreludes(
          items,
          ref.program,
          new Set(
            sweeps.flatMap((m) => m.sweeps.flatMap((sw) => (sw.recipient ? [sw.recipient] : []))),
          ),
        ),
      }),
      findings,
      expected: {
        'members.laneCount': members.map((m) => [m.mint, m.laneCount]),
        'group.feeRecipient': group.admin.feeRecipient.toBase58(),
        'group.paused': group.paused,
        'registry.feeTokens': listed.map((t) => t.mint.toBase58()),
        'members.slots': pools.map((p, i) => [mints[i]!.toBase58(), slotSeal(p.tail)]),
        // the notices the leave consumes (the re-check skips them before the members)
        ...(noticeOf.size && {
          'exit.notices': [...noticeOf.values()].map(([n]) => n!.pubkey.toBase58()),
        }),
      },
      expectedEvents: [
        'GroupMemberLeft',
        ...(sweeps.some((m) => m.sweeps.some((sw) => sw.outcome === 'moved'))
          ? (['MemberFeesWithdrawn'] as const)
          : []),
        ...(sweeps.some((m) => m.sweeps.some((sw) => sw.outcome === 'unswept'))
          ? (['MemberFeesUnswept'] as const)
          : []),
        ...(feeClaims.length ? (['FeeClaimRecorded'] as const) : []),
      ],
      extra: { sweeps, left, ...(feeClaims.length && { feeClaims }) },
      outcomes: (events) => leaveOutcomes(events, ref.group, sweeps),
    }
  }

  /** The members a proposal closes (after 7 accounts and the owner's wallet: member first; 8 + 4 per listed token each). */
  protected fromInstructions(
    ref: ParsedPoolGroupRef,
    instructions: readonly TransactionInstruction[],
    guardOptions: PoolGroupGuardOptions,
    sealed: Readonly<Record<string, unknown>>,
  ): ParsedCloseMembers {
    const ixs = decodeOne(this.name, instructions, ['closeGroupMembers'], false)
    // the stride follows the listed fee tokens the snapshot sealed (a changed list is reported moved)
    const listed = sealed['registry.feeTokens']
    const stride = CLOSE_MEMBER_ACCOUNTS + 4 * (Array.isArray(listed) ? listed.length : 0)
    // 2i a1: sealed notices (each with its payer) follow the wallet
    const sealedNotices = sealed['exit.notices']
    const notices = new Set(Array.isArray(sealedNotices) ? sealedNotices.map(String) : [])
    const members = ixs.flatMap((d) => {
      const keys = d.ix.keys.slice(leaveMembersStart(d.ix.keys, notices))
      // b1: the trailing `Policy` suffix (fewer than a member's accounts) is not a member
      const whole = keys.length - (keys.length % stride)
      return keys
        .slice(0, whole)
        .filter((_, i) => i % stride === 0)
        .map((k) => k.pubkey)
    })
    return {
      ...proposalBase(ref, ixs[0]!.ix.keys[3]!.pubkey, guardOptions),
      lanes: { members },
    }
  }
}

/** A predicted unswept amount, as the leave's warning (`FEES_UNSWEPT` until the id is routed, Q12). */
function unsweptFinding(
  mint: string,
  feeMint: string,
  amount: bigint,
  reason: string | undefined,
  claimed = false,
): MultiTokenPoolLaneFinding {
  return {
    check: 'FEES_UNSWEPT',
    severity: 'warning',
    tokenAddress: mint,
    remoteChainSelector: 0n,
    reason: claimed
      ? `the leave leaves ${amount} of ${feeMint} in the fee vault of ${mint} (${reason ?? 'a gate'}); it stays owed to the group (2i-g FeeClaim): a drain pays the group's recipient once the gate lifts (sweepPoolGroupFeeClaim, anyone), and the owner may withdraw only the free part meanwhile`
      : `the leave leaves ${amount} of ${feeMint} in the fee vault of ${mint} (${reason ?? 'a gate'}), which becomes the token owner's after the leave; the FEE_COLLECTOR can withdraw it first with withdrawPoolGroupMemberFeeTokens`,
  }
}

/** A leave's recorded claim, as its warning (2i-g rule D). */
const leaveClaimFinding =
  (group: string) =>
  (c: PoolGroupLeaveFeeClaim): MultiTokenPoolLaneFinding => ({
    check: 'FEE_CLAIM_OWED',
    severity: 'warning',
    tokenAddress: c.tokenAddress,
    remoteChainSelector: 0n,
    reason: `the leave of ${c.tokenAddress} records a FeeClaim in its fee vault PDA: ${c.entries.map((e) => `${e.owed} of ${e.feeTokenMint}`).join(', ')} stay owed to ${group} (drained to its recipient or escrow by anyone with sweepPoolGroupFeeClaim, or released by its FEE_COLLECTOR); the signer pays ${c.rentLamports} lamports of rent (returned when the claim closes) and the leave needs about ${c.computeUnits} more compute units. Until it is settled the mint cannot join another group that it still owes a drainable entry (FeeClaimOpen)`,
  })

/**
 * 2i-g D-R: balances in tokens the group does not list stay in a leaving member's vault and become
 * the owner's (only the mint and the listed tokens are swept and claimed): reported, so the
 * collector withdraws them first (withdrawPoolGroupMemberFeeTokens). A listing the RPC refuses
 * reports nothing.
 */
async function unlistedVaultFindings(
  chain: SolanaChain,
  program: PublicKey,
  mints: readonly PublicKey[],
  swept: readonly { feeMints: PublicKey[] }[],
): Promise<MultiTokenPoolLaneFinding[]> {
  const out: MultiTokenPoolLaneFinding[] = []
  for (const [i, mint] of mints.entries()) {
    let balances
    try {
      balances = await listPoolGroupMemberFeeBalances(chain, program, mint)
    } catch {
      continue
    }
    const swepts = new Set(swept[i]!.feeMints.map((k) => k.toBase58()))
    for (const b of balances.filter((x) => !swepts.has(x.feeTokenAddress)))
      out.push({
        check: 'FEE_VAULT_UNLISTED',
        severity: 'warning',
        tokenAddress: mint.toBase58(),
        remoteChainSelector: 0n,
        reason: `the fee vault of ${mint.toBase58()} holds ${b.amount} of ${b.feeTokenAddress}, a token the group does not list: the leave neither sweeps nor claims it, so it becomes the token owner's (D-R); the group's FEE_COLLECTOR withdraws it first with withdrawPoolGroupMemberFeeTokens, and listing every billing token (setPoolGroupFeeTokens 'billing') avoids it`,
      })
  }
  return out
}

/**
 * Each leaving member's sweep, predicted (`Sweep::one` over accounts read once): its five in-mint
 * accounts as the program takes them (2i-g: the vault PDA writable, as a leave with a residue
 * writes its claim there), per fee mint (the mint, then each listed token other than it) the
 * prediction, and (2i-g rule D) what each swept vault keeps after the sweep beyond a standing
 * claim's held part: the entries the leave's claim records.
 */
async function predictLeaveSweeps(
  operation: string,
  chain: SolanaChain,
  program: PublicKey,
  pools: readonly PoolState[],
  listed: readonly ListedFeeToken[],
  recipientWallet: PublicKey,
  byGroupAdmin: boolean,
): Promise<
  {
    inMint: AccountMeta[]
    feeMints: PublicKey[]
    predictions: SweepPrediction[]
    claim: PoolGroupFeeClaim | null
    pdaInfo: AccountInfo<Buffer> | null | undefined
    residue: { feeTokenMint: string; owed: bigint }[]
  }[]
> {
  const hasRecipient = !recipientWallet.equals(PublicKey.default)
  const plans = pools.map((pool) => {
    const { mint, tokenProgram } = pool.state
    const feeVaultPda = deriveTokenPoolFeeVaultPda(program, mint)
    const own = {
      feeMint: mint,
      owner: tokenProgram,
      vault: feeVaultTokenAccount(program, pool),
    }
    const others = listed
      .filter((t) => !t.mint.equals(mint))
      .map((t) => ({
        feeMint: t.mint,
        owner: feeMintOwner(t),
        vault: listedFeeVault(program, mint, t.mint, feeMintOwner(t)),
      }))
    // the recipient as the instruction's metas derive it (`leaveListedMetas`, review m6): the
    // vault itself without a recipient or for a closed fee mint (no token program owns it)
    const all = [own, ...others].map((x) => ({
      ...x,
      recipient: sweepRecipient(x.feeMint, x.owner, recipientWallet, x.vault),
    }))
    return { mint, feeVaultPda, all }
  })
  const keys = plans.flatMap((p) => [
    p.feeVaultPda,
    ...p.all.flatMap((x) => [x.feeMint, x.vault, x.recipient]),
  ])
  const infos = await getMultipleAccountsInfoPaged(chain.connection, keys)
  let at = 0
  return plans.map((p) => {
    const pdaInfo = infos[at++]
    // 2i-g: a claim already in the PDA (rollback era only) keeps its held part in the vaults
    const claim = feeClaimOf(operation, pdaInfo, p.feeVaultPda, program, p.mint)
    const swept: Parameters<typeof leaveResidue>[1][number][] = []
    const predictions = p.all.map((x, j) => {
      const [mintInfo, vaultInfo, recipientInfo] = [infos[at], infos[at + 1], infos[at + 2]]
      at += 3
      const balance = tokenAccountAmount(vaultInfo)
      const held = claim ? heldAmount(owedOf(claim, x.feeMint.toBase58()), balance) : undefined
      const prediction = predictSweep({
        feeMint: x.feeMint,
        feeMintInfo: mintInfo,
        tokenProgram: x.owner,
        vault: x.vault,
        vaultInfo,
        recipient: x.recipient,
        recipientInfo: hasRecipient ? recipientInfo : undefined,
        feeVaultPda: p.feeVaultPda,
        recipientWallet,
        inMint: j === 0,
        byGroupAdmin,
        ...(held !== undefined && { held }),
      })
      const program = mintInfo?.owner
      swept.push({
        feeMint: x.feeMint.toBase58(),
        exists: isTokenProgram(program) && tokenAccountExists(vaultInfo, program!),
        balance,
        moved: prediction.kind === 'moved' ? prediction.amount : 0n,
      })
      return prediction
    })
    const own = p.all[0]!
    return {
      inMint: [
        meta(p.mint, false),
        meta(own.owner, false),
        // 2i-g R6 (`FeeVaultNotWritable`): always writable, so a residue can be recorded
        meta(p.feeVaultPda, true),
        meta(own.vault, true),
        meta(own.recipient, true),
      ],
      feeMints: p.all.map((x) => x.feeMint),
      predictions,
      claim,
      pdaInfo,
      residue: leaveResidue(claim, swept),
    }
  })
}

/** An IDL enum value (`{ vaultFrozen: {} }`) as the program's variant name (`VaultFrozen`). */
const reasonName = (v: object): string => {
  const k = Object.keys(v)[0] ?? 'unknown'
  return k.charAt(0).toUpperCase() + k.slice(1)
}

/**
 * The leave's sweeps as landed (`MemberFeesWithdrawn`, `MemberFeesUnswept`), replacing the
 * predicted ones; a difference from the prediction is a warning naming both (S9 §2.5).
 * @internal
 */
export function leaveOutcomes(
  events: readonly PoolGroupEvent[],
  group: PublicKey,
  predicted: ClosePoolGroupMembersResult['sweeps'],
): { extra: Partial<ClosePoolGroupMembersResult>; findings: MultiTokenPoolLaneFinding[] } {
  const findings: MultiTokenPoolLaneFinding[] = []
  const sweeps = predicted.map((m) => ({
    tokenAddress: m.tokenAddress,
    sweeps: m.sweeps.map((p): PoolGroupSweepOutcome => {
      const landed = events.find(
        (e) =>
          (e.name === 'MemberFeesWithdrawn' || e.name === 'MemberFeesUnswept') &&
          e.data.group.equals(group) &&
          e.data.mint.toBase58() === m.tokenAddress &&
          e.data.feeTokenMint.toBase58() === p.feeTokenMint,
      )
      const actual: PoolGroupSweepOutcome = !landed
        ? { feeTokenMint: p.feeTokenMint, outcome: 'nothing', amount: 0n }
        : landed.name === 'MemberFeesWithdrawn'
          ? {
              feeTokenMint: p.feeTokenMint,
              outcome: 'moved',
              amount: BigInt(landed.data.amount.toString()),
              recipient: landed.data.recipient.toBase58(),
            }
          : landed.name === 'MemberFeesUnswept'
            ? {
                feeTokenMint: p.feeTokenMint,
                outcome: 'unswept',
                amount: BigInt(landed.data.amount.toString()),
                reason: reasonName(landed.data.reason),
              }
            : p
      if (actual.outcome !== p.outcome || actual.amount !== p.amount)
        findings.push({
          check: 'SWEEP_DIFFERS',
          severity: 'warning',
          tokenAddress: m.tokenAddress,
          remoteChainSelector: 0n,
          reason: `the leave's sweep of ${p.feeTokenMint} landed as ${actual.outcome} ${actual.amount}, predicted ${p.outcome} ${p.amount} (the vault or a gate changed between read and landing)`,
        })
      return actual
    }),
  }))
  return { extra: { sweeps }, findings }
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

/**
 * Where a leave's members start: after the 7 named accounts, the owner's wallet and the (notice,
 * rent payer) pairs of the sealed exit notices (2i a1).
 * @internal
 */
export function leaveMembersStart(
  keys: readonly { pubkey: PublicKey }[],
  notices: ReadonlySet<string>,
): number {
  let start = 8
  while (keys[start] && notices.has(keys[start]!.pubkey.toBase58())) start += 2
  return start
}
