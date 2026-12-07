/**
 * The group's hold on its members' hand-linked lanes (2h group 3, S9 §2.3): `bind_group_member`
 * (G6: a member's slot names the group as bound, and its hand-linked lanes are counted) and
 * `detach_member_lanes` (G11: the group closes hand-linked lanes, EVM removal of a token's inline
 * records). Program of record: chainlink-ccip-solana-2h 7b2843b,
 * `burnmint-token-pool/src/instructions/groups/membership.rs:694-904`.
 *
 * @packageDocumentation
 */

import { BN } from '@coral-xyz/anchor'
import { type TransactionInstruction, PublicKey, SystemProgram } from '@solana/web3.js'

import type { SolanaChain } from '../../../../solana/index.ts'
import {
  deriveTokenPoolChainConfigOverridePda,
  deriveTokenPoolChainConfigV2Pda,
} from '../../../../solana/token-pool.ts'
import { getMultipleAccountsInfoPaged } from '../../../../solana/utils.ts'
import { CCTParamsInvalidError } from '../../../errors.ts'
import type { SolanaGenerateParams } from '../../operation.ts'
import { deriveTokenPoolChainConfigPda } from '../../programs/token-pool.ts'
import {
  type PoolGroupChainConfigV2,
  type PoolGroupStateTail,
  decodePoolGroupMember,
  poolGroupPdas,
} from '../accounts.ts'
import type { PoolGroupEvent } from '../events.ts'
import { type PoolGroupLaneState, isUnread } from '../lane.ts'
import { type PoolGroupPackItem, oneTransactionChecks } from '../packer.ts'
import { createPoolGroupProgram } from '../program.ts'
import type { PoolState } from '../remote-lane.ts'
import { passesGate, requireGate, roleBit } from '../roles.ts'
import type { PoolGroupLaneKey } from '../types.ts'
import {
  type PoolGroupWritePlan,
  type StagedPoolGroupWrite,
  PoolGroupWriteOperation,
} from '../write-operation.ts'
import type {
  BindPoolGroupMembersParams,
  BindPoolGroupMembersResult,
  DetachPoolGroupMemberLanesParams,
  DetachPoolGroupMemberLanesResult,
  PoolGroupGuardOptions,
} from '../write-types.ts'
import {
  type ParsedPoolGroupRef,
  listPoolGroupMembers,
  parseTokenAddresses,
  readPoolGroup,
  validateSelector,
} from './common.ts'
import { readPoolGroupLaneStates } from './lane.ts'
import { laneRecords, meta } from './lanes.ts'
import {
  type StoppedLane,
  cutOverGroups,
  leftGroupOf,
  leftSlotProofs,
  listMintLanes,
  listMintV1OnlyLanes,
  membershipStops,
  requireNotMemberElsewhere,
  requireStateLayout,
  requireStopsAcknowledged,
  standaloneLaneCount,
  v1LanesUncheckedFinding,
} from './member-slots.ts'
import { rentOwnerOf } from './members-common.ts'
import { takenSlotFindings } from './membership.ts'
import {
  type ParsedGroupWrite,
  bigField,
  decodeOne,
  eventAccounts,
  everyLane,
  field,
  fittedItems,
  laneId,
  mintsOfPoolStates,
  parseGroupWrite,
  parseLaneKeys,
  proposalBase,
  readPoolStates,
  sealLanes,
  unsealLanes,
} from './write-common.ts'

/** `detach_member_lanes`'s fixed accounts: group, chain record, authority, system, event authority, program. */
const DETACH_FIXED_ACCOUNTS = 6
/** Accounts per detached lane (`DETACH_LANE_ACCOUNTS`). */
const DETACH_LANE_ACCOUNTS = 5

// ─── bind_group_member ───────────────────────────────────────────────────────────────────────

/** One member a bind plans for: its pool, the lanes found, the ones to count, and its index. */
type BindPlan = {
  mint: PublicKey
  pool: PoolState & { tail: PoolGroupStateTail }
  lanes: PoolGroupChainConfigV2[]
  toCount: PoolGroupChainConfigV2[]
  bound: boolean
  memberIndex: number
  /** Its 1.6-only standalone lanes (S9b review M1). */
  v1Only: bigint[]
  /** The other groups its lanes link to that cut over (review m1). */
  cutOver: Set<string>
}

type ParsedBind = ParsedGroupWrite & {
  /** The mints, or (a proposal) their `State`s; `undefined`: every member that needs it. */
  tokens?: { mints: PublicKey[] } | { states: PublicKey[] }
  stoppedAcknowledged: PoolGroupLaneKey[]
}

/**
 * Splits a member's lanes to count into pages that each fit one `bind_group_member` transaction
 * (M3: all in one with a lookup table when it fits). Pure over `fits`.
 * @internal
 */
export async function bindPages<L>(
  lanes: readonly L[],
  fits: (page: L[]) => Promise<boolean>,
): Promise<L[][]> {
  if (await fits([...lanes])) return [[...lanes]]
  const pages: L[][] = []
  let current: L[] = []
  for (const lane of lanes) {
    if (await fits([...current, lane])) {
      current.push(lane)
      continue
    }
    if (!current.length)
      throw new CCTParamsInvalidError(
        'bindPoolGroupMembers',
        'budget',
        'a lane does not fit a bind transaction alone',
      )
    pages.push(current)
    current = [lane]
  }
  if (current.length || !pages.length) pages.push(current)
  return pages
}

/** Binds members of a pool group and counts their hand-linked lanes (`bind_group_member`). */
export class BindPoolGroupMembers extends PoolGroupWriteOperation<
  BindPoolGroupMembersParams,
  ParsedBind,
  BindPoolGroupMembersResult
> {
  readonly name = 'bindPoolGroupMembers'

  /** @throws {@link CCTParamsInvalidError} if a param is invalid */
  protected override prepare(params: SolanaGenerateParams<BindPoolGroupMembersParams>): ParsedBind {
    const mints = parseTokenAddresses(this.name, params.tokenAddresses)
    return {
      ...parseGroupWrite(this.name, params),
      ...(mints && { tokens: { mints } }),
      stoppedAcknowledged: parseLaneKeys(
        this.name,
        'acknowledgeStoppedLanes',
        params.acknowledgeStoppedLanes,
      ),
    }
  }

  /**
   * One `bind_group_member` per member: its hand-linked lanes in the group not counted yet, all in
   * one transaction when they fit (pass `budget.lookupTableAddresses` with a table holding them,
   * design M3), else re-called per page; then the left group's `Group` when its slot names one.
   * @throws {@link CCTParamsInvalidError} if a token is not a member of the group, is bound in
   *   another group (`MintIsMemberOfOtherGroup`), left a group that has not cut over, `authority`
   *   is neither its token owner nor a `CONFIG_ROLE` / `TOKEN_MANAGER_ROLE` holder, or the bind
   *   stops live lanes not acknowledged
   * @throws {@link CCTDataDecodeError} if a `State` carries bytes no tail explains
   */
  protected async plan(
    chain: SolanaChain,
    parsed: StagedPoolGroupWrite<ParsedBind>,
  ): Promise<PoolGroupWritePlan<BindPoolGroupMembersResult>> {
    const { ref, authority } = parsed
    const g = ref.group.toBase58()
    const named = parsed.tokens
      ? 'mints' in parsed.tokens
        ? parsed.tokens.mints
        : await mintsOfPoolStates(this.name, chain, ref.program, parsed.tokens.states)
      : (await listPoolGroupMembers(this.name, chain, ref.program, ref.group)).map(
          ({ member }) => new PublicKey(member.mint),
        )
    const memberAddresses = named.map((m) => poolGroupPdas.groupMember(ref.program, m))
    const { group, extras } = await readPoolGroup(this.name, chain, ref, memberAddresses)
    const members = named.map((mint, i) => {
      const info = extras[i]
      const member = info?.owner.equals(ref.program)
        ? decodePoolGroupMember(info.data, memberAddresses[i]!.toBase58())
        : null
      if (!member || member.poolGroupAddress !== g)
        throw new CCTParamsInvalidError(
          this.name,
          `tokenAddresses[${i}]`,
          `${mint.toBase58()} is not a member of this pool group (InvalidGroupMember): join it first`,
        )
      return member
    })
    const pools = await readPoolStates(this.name, chain, ref.program, named)
    const admin = passesGate(group, authority, { kind: 'members' })
    const plans: BindPlan[] = []
    for (const [i, mint] of named.entries()) {
      const pool = pools[i]!
      const param = `tokenAddresses[${i}]`
      if (!admin && !pool.state.owner.equals(authority))
        throw new CCTParamsInvalidError(
          this.name,
          'authority',
          `${authority.toBase58()} is neither the token owner of ${mint.toBase58()} nor a CONFIG_ROLE or TOKEN_MANAGER_ROLE holder of the pool group, who bind a member`,
        )
      requireStateLayout(mint, pool.address, pool.tail)
      requireNotMemberElsewhere(this.name, param, mint, pool.tail, ref.group)
      const lanes = await listMintLanes(this.name, chain, ref.program, mint)
      // S9b review M1: the 1.6-only standalone lanes (rule 1), and the other groups' cutover (m1)
      const v1Only = await listMintV1OnlyLanes(
        chain,
        ref.program,
        mint,
        new Set(lanes.map((l) => l.remoteChainSelector)),
      )
      const cutOver = await cutOverGroups(
        chain,
        ref.program,
        lanes.flatMap((l) =>
          l.ext?.poolGroupAddress && l.ext.poolGroupAddress !== g ? [l.ext.poolGroupAddress] : [],
        ),
      )
      const toCount = lanes.filter(
        (l) => l.ext?.poolGroupAddress === g && !l.ext.groupDriven && !l.ext.memberCounted,
      )
      const bound = pool.tail.layout === 'group64' && pool.tail.member && pool.tail.group === g
      plans.push({
        mint,
        pool,
        lanes,
        v1Only,
        cutOver,
        toCount,
        bound,
        memberIndex:
          bound && pool.tail.layout === 'group64' ? pool.tail.memberIndex : members[i]!.memberIndex,
      })
    }
    // the default: members not bound here, and bound ones with uncounted lanes
    const todo = parsed.tokens ? plans : plans.filter((p) => !p.bound || p.toCount.length)
    const proofs = await leftSlotProofs(
      this.name,
      'tokenAddresses',
      chain,
      ref.program,
      ref.group,
      todo.map((p) => ({ mint: p.mint, tail: p.pool.tail })),
    )
    const client = createPoolGroupProgram(chain, ref.program, parsed.payer)
    const signerRoles: PoolGroupPackItem['signerRoles'] = {
      [authority.toBase58()]: admin ? 'pool-group-role' : 'pool-owner',
    }
    const build = (p: BindPlan, page: readonly PoolGroupChainConfigV2[]) => {
      const left = leftGroupOf(p.pool.tail, ref.group)
      return client.methods
        .bindGroupMember()
        .accountsStrict({
          group: ref.group,
          groupMember: poolGroupPdas.groupMember(ref.program, p.mint),
          state: p.pool.address,
          groupRegistry: poolGroupPdas.groupRegistry(ref.program, ref.group),
          authority,
          systemProgram: SystemProgram.programId,
          ...eventAccounts(ref.program),
        })
        .remainingAccounts([
          ...page.map((l) =>
            meta(deriveTokenPoolChainConfigV2Pda(ref.program, l.remoteChainSelector, p.mint), true),
          ),
          ...proofs.filter((q) => q.toBase58() === left).map((q) => meta(q, false)),
        ])
        .instruction()
    }
    const checks = await oneTransactionChecks({
      operation: this.name,
      chain,
      payer: parsed.payer,
      items: [],
      ...(parsed.budget && { budget: parsed.budget }),
      ...(parsed.durableNonces && { durableNonces: parsed.durableNonces }),
    })
    const items: PoolGroupPackItem[] = []
    const stops: StoppedLane[] = []
    const bound: BindPoolGroupMembersResult['bound'] = []
    for (const p of todo) {
      const pages = await bindPages(p.toCount, async (page) =>
        checks.fits([
          {
            tokenAddresses: [p.mint.toBase58()],
            instructions: [await build(p, page)],
            signerRoles,
          },
        ]),
      )
      // M3: a later page's lanes stay uncounted, so fail closed (rule 4), until it lands
      const first = new Set(pages[0]!.map((l) => l.remoteChainSelector))
      // a member already bound here stops nothing new (review m1): its uncounted lanes already fail
      stops.push(
        ...(p.bound
          ? []
          : membershipStops(p.mint, p.lanes, ref.group, p.memberIndex, first, {
              tail: p.pool.tail,
              cutOver: p.cutOver,
              v1Only: p.v1Only,
            })),
      )
      for (const page of pages)
        items.push({
          tokenAddresses: [p.mint.toBase58()],
          instructions: [await build(p, page)],
          signerRoles,
        })
      bound.push({
        tokenAddress: p.mint.toBase58(),
        memberIndex: p.memberIndex,
        lanesCounted: p.toCount.length,
        newTail: p.pool.tail.layout !== 'group64',
      })
    }
    const stoppedLanes = requireStopsAcknowledged(
      this.name,
      'acknowledgeStoppedLanes',
      'the bind',
      stops,
      parsed.stoppedAcknowledged,
    )
    return {
      group: ref.group,
      items,
      // the judge sees the group's lanes the bind stops: the op's stop list covers them
      judge: {
        failsClosedSeverity: 'error',
        membership: { acknowledged: stops.map((st) => st.key) },
      },
      judgeEach: items.length > 1,
      findings: [
        ...takenSlotFindings(
          todo.map((p) => ({ mint: p.mint, tail: p.pool.tail })),
          ref.group,
        ),
        ...todo
          .filter((p) => !p.bound)
          .flatMap((p) =>
            v1LanesUncheckedFinding(p.mint, 'the bind', standaloneLaneCount(p.lanes, p.v1Only)),
          ),
      ],
      expected: {
        'members.slots': todo.map((p) => [
          p.mint.toBase58(),
          p.pool.tail.layout === 'group64'
            ? [p.pool.tail.group, p.pool.tail.member, p.pool.tail.left, p.pool.tail.linkedLaneCount]
            : p.pool.tail.layout,
        ]),
        'members.uncounted': todo.map((p) => [
          p.mint.toBase58(),
          p.toCount.map((l) => String(l.remoteChainSelector)),
        ]),
        ...sealLanes('acknowledgeStoppedLanes', parsed.stoppedAcknowledged),
      },
      expectedEvents: ['GroupMemberBound'],
      extra: { bound, stoppedLanes },
      outcomes: (events) => bindOutcomes(events, ref.group, bound),
    }
  }

  /** The members a proposal binds (their `State`, the third fixed account). */
  protected fromInstructions(
    ref: ParsedPoolGroupRef,
    instructions: readonly TransactionInstruction[],
    guardOptions: PoolGroupGuardOptions,
    sealed: Readonly<Record<string, unknown>>,
  ): ParsedBind {
    const ixs = decodeOne(this.name, instructions, ['bindGroupMember'], false)
    const states = [
      ...new Map(ixs.map((d) => [d.ix.keys[2]!.pubkey.toBase58(), d.ix.keys[2]!.pubkey])).values(),
    ]
    return {
      ...proposalBase(ref, ixs[0]!.ix.keys[4]!.pubkey, guardOptions),
      tokens: { states },
      stoppedAcknowledged: unsealLanes(sealed, 'acknowledgeStoppedLanes'),
    }
  }
}

/**
 * The bind as landed (`GroupMemberBound` per instruction; a paged member's counts are summed).
 * @internal
 */
export function bindOutcomes(
  events: readonly PoolGroupEvent[],
  group: PublicKey,
  predicted: BindPoolGroupMembersResult['bound'],
): { extra: Partial<BindPoolGroupMembersResult> } {
  const bound = predicted.map((b) => {
    const mine = events.filter(
      (e): e is Extract<PoolGroupEvent, { name: 'GroupMemberBound' }> =>
        e.name === 'GroupMemberBound' &&
        e.data.group.equals(group) &&
        e.data.mint.toBase58() === b.tokenAddress,
    )
    if (!mine.length) return b
    return {
      ...b,
      memberIndex: mine[0]!.data.memberIndex,
      lanesCounted: mine.reduce((n, e) => n + e.data.lanesCounted, 0),
    }
  })
  return { extra: { bound } }
}

// ─── detach_member_lanes ─────────────────────────────────────────────────────────────────────

type ParsedDetach = ParsedGroupWrite & {
  selector: bigint
  /** The lanes' mints, or (a proposal) their `State`s. */
  tokens: { mints: PublicKey[] } | { states: PublicKey[] }
  stoppedAcknowledged: PoolGroupLaneKey[]
}

/**
 * Whether a hand-linked lane is stopped both ways already (no new transfer starts in either
 * direction): its own pause, the record's group pause or chain pause both ways, or the group's
 * token pause both ways on the mint. Pure.
 * @internal
 */
export function laneStoppedByPause(
  state: Pick<PoolGroupLaneState, 'groupChain' | 'ext'>,
  tokenPause: { outbound: boolean; inbound: boolean } | null,
): boolean {
  const r = state.groupChain?.record
  return (
    !!(state.ext?.pausedOutbound && state.ext.pausedInbound) ||
    !!r?.groupPaused ||
    !!(r?.pausedOutbound && r.pausedInbound) ||
    !!(tokenPause?.outbound && tokenPause.inbound)
  )
}

/** The group closes hand-linked lanes of one chain (`detach_member_lanes`). */
export class DetachPoolGroupMemberLanes extends PoolGroupWriteOperation<
  DetachPoolGroupMemberLanesParams,
  ParsedDetach,
  DetachPoolGroupMemberLanesResult
> {
  readonly name = 'detachPoolGroupMemberLanes'

  /** @throws {@link CCTParamsInvalidError} if a param is invalid, or `confirmDetach` is not `true` */
  protected override prepare(
    params: SolanaGenerateParams<DetachPoolGroupMemberLanesParams>,
  ): ParsedDetach {
    if ((params.confirmDetach as unknown) !== true)
      throw new CCTParamsInvalidError(
        this.name,
        'confirmDetach',
        "must be true: the lanes' accounts close (the owner's inline settings are lost; a relink starts unpaused)",
      )
    const mints = parseTokenAddresses(this.name, params.tokenAddresses)
    if (!mints?.length)
      throw new CCTParamsInvalidError(this.name, 'tokenAddresses', 'must name at least one lane')
    return {
      ...parseGroupWrite(this.name, params),
      selector: validateSelector(this.name, 'remoteChainSelector', params.remoteChainSelector),
      tokens: { mints },
      stoppedAcknowledged: parseLaneKeys(
        this.name,
        'acknowledgeStoppedLanes',
        params.acknowledgeStoppedLanes,
      ),
    }
  }

  /**
   * `detach_member_lanes`: the named records the batch's lanes reference (w), the group's rent owner
   * wallet (w), then per lane its `State`, `ChainConfig`, `ChainConfigV2`, FTF override and the
   * token owner's wallet (all w), as many lanes per instruction as fit.
   * @throws {@link CCTParamsInvalidError} if `authority` holds none of `CONFIG_ROLE`,
   *   `TOKEN_MANAGER_ROLE`, `CONNECTION_ROLE`, a lane is not linked to the group
   *   (`LaneNotLinkedToGroup`) or is group-driven (`LaneGroupDriven`: close it with
   *   closePoolGroupLanes `asGroupRole`), or a live lane is not acknowledged
   */
  protected async plan(
    chain: SolanaChain,
    parsed: StagedPoolGroupWrite<ParsedDetach>,
  ): Promise<PoolGroupWritePlan<DetachPoolGroupMemberLanesResult>> {
    const { ref, authority, selector } = parsed
    const g = ref.group.toBase58()
    const mints =
      'mints' in parsed.tokens
        ? parsed.tokens.mints
        : await mintsOfPoolStates(this.name, chain, ref.program, parsed.tokens.states)
    const gcpAddress = poolGroupPdas.groupChain(ref.program, ref.group, selector)
    const {
      group,
      extras: [gcpInfo],
    } = await readPoolGroup(this.name, chain, ref, [gcpAddress])
    requireGate(
      this.name,
      group,
      authority,
      { kind: 'token', needed: { any: roleBit('CONNECTION_ROLE') } },
      'detach_member_lanes',
    )
    if (!gcpInfo)
      throw new CCTParamsInvalidError(
        this.name,
        'remoteChainSelector',
        `the pool group has no chain record for ${selector}`,
      )
    const pools = await readPoolStates(this.name, chain, ref.program, mints)
    const states = await readPoolGroupLaneStates(
      chain,
      ref.program,
      mints.map((mint) => ({ mint, selector })),
    )
    const closing = mints.flatMap((mint) => [
      deriveTokenPoolChainConfigPda(ref.program, selector, mint),
      deriveTokenPoolChainConfigV2Pda(ref.program, selector, mint),
      deriveTokenPoolChainConfigOverridePda(ref.program, selector, mint),
    ])
    const wallets = pools.map((p) => p.state.owner)
    const infos = await getMultipleAccountsInfoPaged(chain.connection, [...closing, ...wallets])
    const ownerWallet = rentOwnerOf(group.owner, authority)
    const stops: StoppedLane[] = []
    const lanes = mints.map((mint, i) => {
      const where = `the lane of ${mint.toBase58()} toward ${selector}`
      const s = states[i]
      if (!s || isUnread(s) || s.ext?.poolGroupAddress !== g)
        throw new CCTParamsInvalidError(
          this.name,
          `tokenAddresses[${i}]`,
          `${where} is not linked to this pool group${s && isUnread(s) ? ` (${s.reason})` : ''} (LaneNotLinkedToGroup)`,
        )
      if (s.ext.groupDriven)
        throw new CCTParamsInvalidError(
          this.name,
          `tokenAddresses[${i}]`,
          `${where} is group-driven (LaneGroupDriven): a group role closes it with closePoolGroupLanes (asGroupRole)`,
        )
      const pool = pools[i]!
      const tail = pool.tail
      stops.push({
        key: { tokenAddress: mint.toBase58(), remoteChainSelector: selector },
        rule: 0,
        paused: laneStoppedByPause(
          s,
          tail.layout === 'group64' && tail.group === g
            ? { outbound: tail.pausedOutbound, inbound: tail.pausedInbound }
            : null,
        ),
      })
      const walletInfo = infos[closing.length + i]
      const refundedTo = walletInfo?.executable ? ownerWallet : pool.state.owner
      const lamports = [0, 1, 2].reduce((n, k) => n + (infos[i * 3 + k]?.lamports ?? 0), 0)
      return {
        mint,
        refs: laneRecords(ref.program, s),
        result: {
          tokenAddress: mint.toBase58(),
          remoteChainSelector: selector,
          refundedTo: refundedTo.toBase58(),
          lamports,
          countReleased: s.ext.memberCounted,
        },
        metas: [
          meta(pool.address, true),
          meta(closing[i * 3]!, true),
          meta(closing[i * 3 + 1]!, true),
          meta(closing[i * 3 + 2]!, true),
          meta(pool.state.owner, true),
        ],
      }
    })
    // always make-fail: each lane closes; live ones must be acknowledged exactly (m6)
    requireStopsAcknowledged(
      this.name,
      'acknowledgeStoppedLanes',
      'the detach',
      stops,
      parsed.stoppedAcknowledged,
    )
    const client = createPoolGroupProgram(chain, ref.program, parsed.payer)
    const items = await fittedItems(
      this.name,
      chain,
      parsed,
      lanes,
      (chunk) => {
        const records = [...new Set(chunk.flatMap((l) => l.refs))].map((r) =>
          meta(new PublicKey(r), true),
        )
        return client.methods
          .detachMemberLanes(new BN(selector.toString()), { recordCount: records.length })
          .accountsStrict({
            group: ref.group,
            groupChainPolicy: gcpAddress,
            authority,
            systemProgram: SystemProgram.programId,
            ...eventAccounts(ref.program),
          })
          .remainingAccounts([
            ...records,
            meta(ownerWallet, true),
            ...chunk.flatMap((l) => l.metas),
          ])
          .instruction()
      },
      {
        signerRoles: { [authority.toBase58()]: 'pool-group-role' },
        tokenAddressesOf: (chunk) => chunk.map((l) => l.mint.toBase58()),
        describe: (l) => `the lane of ${l.mint.toBase58()}`,
      },
    )
    return {
      group: ref.group,
      items,
      // the lanes close after the stop gate (paused both ways, or acknowledged): the pools they
      // trusted are dropped by the close itself, which that gate confirms (A21 is not asked twice)
      judge: { failsClosedSeverity: 'warning', drainConfirmed: stops.map((st) => st.key) },
      judgeEach: items.length > 1,
      expected: {
        [`lanes.${selector}.linked`]: mints.map((m) => [m.toBase58(), g]),
        [`lanes.${selector}.records`]: lanes.map((l) => [l.mint.toBase58(), l.refs]),
        [`lanes.${selector}.stopped`]: stops.map((st) => [laneId(st.key), st.paused]),
        ...sealLanes('acknowledgeStoppedLanes', parsed.stoppedAcknowledged),
      },
      expectedEvents: ['LaneDetached'],
      extra: { detached: lanes.map((l) => l.result) },
      outcomes: (events) => ({
        extra: {
          detached: lanes.map((l) => {
            const e = events.find(
              (ev): ev is Extract<PoolGroupEvent, { name: 'LaneDetached' }> =>
                ev.name === 'LaneDetached' &&
                ev.data.group.equals(ref.group) &&
                ev.data.mint.equals(l.mint),
            )
            return e ? { ...l.result, refundedTo: e.data.refundedTo.toBase58() } : l.result
          }),
        },
      }),
    }
  }

  /** The lanes a proposal detaches (after 6 accounts, the records and the wallet: 5 per lane, `State` first). */
  protected fromInstructions(
    ref: ParsedPoolGroupRef,
    instructions: readonly TransactionInstruction[],
    guardOptions: PoolGroupGuardOptions,
    sealed: Readonly<Record<string, unknown>>,
  ): ParsedDetach {
    const ixs = decodeOne(this.name, instructions, ['detachMemberLanes'], false)
    const first = ixs[0]!
    const states = ixs.flatMap((d) => {
      const records = Number(bigField(field(d.data, 'params', 'recordCount')) ?? 0)
      return everyLane([d], DETACH_FIXED_ACCOUNTS + records + 1, DETACH_LANE_ACCOUNTS)
    })
    return {
      ...proposalBase(ref, first.ix.keys[2]!.pubkey, guardOptions),
      selector: bigField(field(first.data, 'remoteChainSelector')) ?? 0n,
      tokens: { states },
      stoppedAcknowledged: unsealLanes(sealed, 'acknowledgeStoppedLanes'),
    }
  }
}

/** The bind and detach ops, by name: the snapshot check runs their re-checks. @internal */
export const POOL_GROUP_BIND_OPERATIONS = {
  bindPoolGroupMembers: new BindPoolGroupMembers(),
  detachPoolGroupMemberLanes: new DetachPoolGroupMemberLanes(),
} as const
