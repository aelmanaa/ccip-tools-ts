/**
 * What a join, a bind and a token pause check on a mint's group slot (2h group 3, G6, S9 §2.5,
 * §2.6, §4): one group per mint (invariant M, `MintIsMemberOfOtherGroup`), the left slot's proof
 * (N2, review M3: `require_left_slot_released`, `membership.rs:239-253` at 7b2843b), and the lanes a
 * bind or join stops at once (rules 1, 2, 4 and 5 of `require_lane_membership`, the make-fail
 * guard A22/A23).
 *
 * @packageDocumentation
 */

import { PublicKey } from '@solana/web3.js'

import SELECTORS from '../../../../selectors.ts'
import type { SolanaChain } from '../../../../solana/index.ts'
import { getMultipleAccountsInfoPaged } from '../../../../solana/utils.ts'
import { CCTDataDecodeError, CCTParamsInvalidError } from '../../../errors.ts'
import type { MultiTokenPoolLaneFinding } from '../../../multi-token-pool.ts'
import { deriveTokenPoolChainConfigPda } from '../../programs/token-pool.ts'
import {
  type PoolGroupChainConfigV2,
  type PoolGroupStateTail,
  CHAIN_CONFIG_V2_MINT_AT,
  decodePoolGroupChainConfigV2,
} from '../accounts.ts'
import { decodeParity } from '../decode.ts'
import { isParityGroup } from '../roles.ts'
import type { PoolGroupLaneKey } from '../types.ts'
import { decodeOwned, listProgramAccounts, memcmp } from './common.ts'
import { laneId } from './write-common.ts'

/**
 * Refuses a `State` whose bytes past its standard length no tail explains: every tail writer
 * refuses it (`InvalidStateLayout`), and the SDK cannot fix it.
 * @throws {@link CCTDataDecodeError} for an `invalid` layout
 * @internal
 */
export function requireStateLayout(
  mint: PublicKey,
  state: PublicKey,
  tail: PoolGroupStateTail,
): void {
  if (tail.layout === 'invalid')
    throw new CCTDataDecodeError(state.toBase58(), {
      context: {
        reason: `the pool State of ${mint.toBase58()} carries ${tail.extraBytes} bytes past its standard length that no tail explains, so the program refuses to write its group slot (InvalidStateLayout): not fixable through the SDK, report it`,
      },
    })
}

/**
 * Invariant M (`MintIsMemberOfOtherGroup`): a mint bound in another group cannot join, be bound or
 * be token-paused by this one. Pure.
 * @throws {@link CCTParamsInvalidError} if the slot binds the mint to another group
 * @internal
 */
export function requireNotMemberElsewhere(
  operation: string,
  param: string,
  mint: PublicKey,
  tail: PoolGroupStateTail,
  group: PublicKey,
): void {
  if (tail.layout === 'group64' && tail.member && tail.group !== group.toBase58())
    throw new CCTParamsInvalidError(
      operation,
      param,
      `${mint.toBase58()} is a bound member of the pool group ${tail.group} (MintIsMemberOfOtherGroup): a mint is a member of one group at a time, and only its group writes its slot; it leaves that group first`,
    )
}

/** The group a slot names as left by the mint, when it is another group than `group`. @internal */
export const leftGroupOf = (tail: PoolGroupStateTail, group: PublicKey): string | null =>
  tail.layout === 'group64' && tail.left && tail.group !== group.toBase58() ? tail.group : null

/**
 * The left-slot proofs a join or bind passes (review M3): each distinct group the mints' slots name
 * as left (other than `group`), which must be this program's version-3 group with its cutover set
 * (rule 6 then stops its lanes of the mint for good). One copy serves every member that left it.
 * @throws {@link CCTParamsInvalidError} (param `param`) if such a group is missing, not at version
 *   3 or not cut over (`MintIsMemberOfOtherGroup`: cut it over first)
 * @internal
 */
export async function leftSlotProofs(
  operation: string,
  param: string,
  chain: SolanaChain,
  program: PublicKey,
  group: PublicKey,
  slots: readonly { mint: PublicKey; tail: PoolGroupStateTail }[],
): Promise<PublicKey[]> {
  const left = [...new Set(slots.flatMap((s) => leftGroupOf(s.tail, group) ?? []))].map(
    (g) => new PublicKey(g),
  )
  if (!left.length) return []
  const infos = await getMultipleAccountsInfoPaged(chain.connection, left)
  left.forEach((l, i) => {
    const info = infos[i]
    let cutOver = false
    if (info?.owner.equals(program)) {
      const decoded = decodeOwned('group', info, l, program)
      cutOver = isParityGroup(decoded) && decodeParity(decoded.parity).parityCutover
    }
    if (!cutOver) {
      const mints = slots.filter((s) => leftGroupOf(s.tail, group) === l.toBase58())
      throw new CCTParamsInvalidError(
        operation,
        param,
        `${mints.map((s) => s.mint.toBase58()).join(', ')} left the pool group ${l.toBase58()}, which has not cut over: its slot holds the mint there (its lanes in that group stay stopped only while it does), so the mint cannot join or be bound in another group of this pool program until ${l.toBase58()} cuts over (MintIsMemberOfOtherGroup): cut it over first (setPoolGroupParityCutover)`,
      )
    }
  })
  return left
}

/**
 * A mint's lanes under the program (`getProgramAccounts` on `ChainConfigV2`, memcmp on the mint),
 * decoded; a lane that does not decode is skipped.
 * @throws {@link CCTParamsInvalidError} (param `connection`) if the RPC refuses `getProgramAccounts`
 * @internal
 */
export async function listMintLanes(
  operation: string,
  chain: SolanaChain,
  program: PublicKey,
  mint: PublicKey,
): Promise<PoolGroupChainConfigV2[]> {
  const accounts = await listProgramAccounts(
    operation,
    chain,
    program,
    [memcmp(CHAIN_CONFIG_V2_MINT_AT, mint.toBytes())],
    {
      param: 'connection',
      fix: "listing the mint's lanes that the write stops needs it; use an RPC that serves getProgramAccounts",
    },
  )
  return accounts.flatMap(({ pubkey, account }) => {
    try {
      const lane = decodePoolGroupChainConfigV2(account.data, pubkey.toBase58())
      return lane.mint === mint.toBase58() ? [lane] : []
    } catch {
      return []
    }
  })
}

/**
 * The mint's standalone lanes that only the 1.6 entry points serve: a `ChainConfig` with no
 * `ChainConfigV2` (S9b review M1). A `ChainConfig` holds no mint, so no `getProgramAccounts` finds
 * them: their PDAs are derived for every chain selector the SDK knows on the chain's network type
 * (as core's `getTokenPoolRemotes` does) and read in pages. Rule 1 stops them at a join or bind
 * (`require_unlinked_lane_allowed`). A lane toward a chain the SDK does not know is not found:
 * {@link v1LanesUncheckedFinding} says so on every join and bind.
 * @param v2Selectors - The chains of the mint's lanes that have a `ChainConfigV2` (already listed).
 * @returns The selectors of the 1.6-only lanes.
 * @internal
 */
export async function listMintV1OnlyLanes(
  chain: SolanaChain,
  program: PublicKey,
  mint: PublicKey,
  v2Selectors: ReadonlySet<bigint>,
): Promise<bigint[]> {
  const selectors = Object.values(SELECTORS).flatMap(({ selector, network_type }) =>
    network_type === chain.network.networkType && !v2Selectors.has(selector) ? [selector] : [],
  )
  if (!selectors.length) return []
  const infos = await getMultipleAccountsInfoPaged(
    chain.connection,
    selectors.map((sel) => deriveTokenPoolChainConfigPda(program, sel, mint)),
  )
  return selectors.filter((_, i) => !!infos[i]?.owner.equals(program))
}

/**
 * The warning a join or a bind carries (S9b review M1; S9c review minor 2: its own id, only when
 * relevant): 1.6-only lanes toward chains the SDK does not know are not found, so not on the stop
 * list. Relevant only for a mint that has standalone lanes in this pool program already (one with a
 * `ChainConfigV2`, or a 1.6-only one toward a known chain): a pool used standalone may serve chains
 * this SDK does not know; a mint with none gets no warning.
 * @param standalone - The mint's standalone lanes found (`ChainConfigV2` lanes without a group, and
 *   1.6-only lanes).
 * @internal
 */
export function v1LanesUncheckedFinding(
  mint: PublicKey,
  what: string,
  standalone: number,
): MultiTokenPoolLaneFinding[] {
  if (!standalone) return []
  return [
    {
      check: 'V1_LANES_UNCHECKED',
      severity: 'warning',
      tokenAddress: mint.toBase58(),
      remoteChainSelector: 0n,
      reason: `${what} stops every standalone lane of ${mint.toBase58()} (rule 1, MemberLaneNotLinked), and it has ${standalone} already. Lanes with a ChainConfigV2 are listed by mint, and 1.6-only lanes (a ChainConfig alone) toward every chain this SDK knows on this network: a 1.6-only lane toward a chain the SDK does not know is not checked (check the pool's chains yourself)`,
    },
  ]
}

/** The standalone lanes found of a mint: its `ChainConfigV2` lanes without a group, and its 1.6-only ones. @internal */
export const standaloneLaneCount = (
  lanes: readonly PoolGroupChainConfigV2[],
  v1Only: readonly bigint[],
): number => lanes.filter((l) => !l.ext?.poolGroupAddress).length + v1Only.length

/** A lane a write stops, with the membership rule that stops it. @internal */
export type StoppedLane = {
  key: PoolGroupLaneKey
  /** The rule of `require_lane_membership` (1-7), or 0: the write closes the lane (detach). */
  rule: 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7
  /** Paused both ways already, or already stopped by a rule: not live, so no acknowledgement needed. */
  paused: boolean
}

/** What a mint's slot and the other groups say about its lanes before the write (S9b review m1). */
export type StopContext = {
  /** The mint's slot before the write. */
  tail?: PoolGroupStateTail
  /** The groups (base58) that have passed their parity cutover, among those the lanes link to. */
  cutOver?: ReadonlySet<string>
  /** The mint's 1.6-only standalone lanes ({@link listMintV1OnlyLanes}). */
  v1Only?: readonly bigint[]
}

/**
 * The lanes of `mint` a bind or join into `group` stops at once (invariant M, design §1.6.1): every
 * standalone lane (rule 1, `MemberLaneNotLinked`; with `ctx.v1Only`, the 1.6-only ones too), every
 * lane linked to another group (rule 2), and in `group` the hand-linked lanes left uncounted (rule
 * 4: `counted` names the ones the write counts) and the driven lanes of another member index (rule
 * 5). A lane another rule already stops (3: the mint left that group; 6: that group cut over and the
 * mint is no member of it) is marked `paused` (S9b review m1). A mint already bound to `group`
 * stops nothing new: its standalone and other-group lanes and its uncounted lanes already fail. Pure.
 * @internal
 */
export function membershipStops(
  mint: PublicKey,
  lanes: readonly PoolGroupChainConfigV2[],
  group: PublicKey,
  memberIndex: number,
  counted: ReadonlySet<bigint>,
  ctx: StopContext = {},
): StoppedLane[] {
  const g = group.toBase58()
  const tail = ctx.tail?.layout === 'group64' ? ctx.tail : null
  if (tail?.member && tail.group === g) return []
  const stoppedBefore = (other: string) =>
    (!!tail && !tail.member && tail.left && tail.group === other) ||
    (!!ctx.cutOver?.has(other) && !(tail?.member && tail.group === other))
  const v1 = (ctx.v1Only ?? []).map((sel): StoppedLane => ({
    key: { tokenAddress: mint.toBase58(), remoteChainSelector: sel },
    rule: 1,
    paused: false,
  }))
  return [
    ...lanes.flatMap((lane): StoppedLane[] => {
      const ext = lane.ext
      const key = { tokenAddress: mint.toBase58(), remoteChainSelector: lane.remoteChainSelector }
      const paused = !!ext?.pausedOutbound && !!ext.pausedInbound
      if (!ext?.poolGroupAddress) return [{ key, rule: 1, paused }]
      const before = stoppedBefore(ext.poolGroupAddress)
      if (ext.poolGroupAddress !== g) return [{ key, rule: 2, paused: paused || before }]
      if (ext.groupDriven)
        return ext.memberIndex === memberIndex ? [] : [{ key, rule: 5, paused: paused || before }]
      return ext.memberCounted || counted.has(lane.remoteChainSelector)
        ? []
        : [{ key, rule: 4, paused: paused || before }]
    }),
    ...v1,
  ]
}

const RULE_TEXT: Record<StoppedLane['rule'], string> = {
  0: 'closed',
  1: 'standalone, MemberLaneNotLinked',
  2: 'linked to another group, LaneMintNotMember',
  3: 'left group, LaneMintNotMember',
  4: 'uncounted until bound, MemberLaneNotCounted',
  5: 'a driven lane of another member index, LaneMintNotMember',
  6: 'after the cutover, LaneMintNotMember',
  7: 'outside the subset after the cutover, SubsetTokenNotFound',
}

/**
 * The groups among `groups` (base58) that have passed their parity cutover (rule 6 stops their
 * lanes of non-members already). A group that cannot be read is not counted.
 * @internal
 */
export async function cutOverGroups(
  chain: SolanaChain,
  program: PublicKey,
  groups: readonly string[],
): Promise<Set<string>> {
  const unique = [...new Set(groups)]
  if (!unique.length) return new Set()
  const infos = await getMultipleAccountsInfoPaged(
    chain.connection,
    unique.map((g) => new PublicKey(g)),
  )
  return new Set(
    unique.filter((g, i) => {
      const info = infos[i]
      if (!info?.owner.equals(program)) return false
      try {
        const decoded = decodeOwned('group', info, new PublicKey(g), program)
        return isParityGroup(decoded) && decodeParity(decoded.parity).parityCutover
      } catch {
        return false
      }
    }),
  )
}

/**
 * The lanes a join or bind of `mint` stops (S9b review M1, m1): the mint's lanes by
 * `ChainConfigV2`, its 1.6-only lanes, the cutover of every other group they link to, and the
 * slot before the write. Returns the stops and the lanes listed.
 * @internal
 */
export async function mintStops(
  operation: string,
  chain: SolanaChain,
  program: PublicKey,
  group: PublicKey,
  mint: PublicKey,
  tail: PoolGroupStateTail,
  memberIndex: number,
  counted: ReadonlySet<bigint>,
  lanes?: readonly PoolGroupChainConfigV2[],
): Promise<{ stops: StoppedLane[]; lanes: PoolGroupChainConfigV2[]; v1Only: bigint[] }> {
  const listed = lanes ? [...lanes] : await listMintLanes(operation, chain, program, mint)
  const v1Only = await listMintV1OnlyLanes(
    chain,
    program,
    mint,
    new Set(listed.map((l) => l.remoteChainSelector)),
  )
  const cutOver = await cutOverGroups(
    chain,
    program,
    listed.flatMap((l) =>
      l.ext?.poolGroupAddress && l.ext.poolGroupAddress !== group.toBase58()
        ? [l.ext.poolGroupAddress]
        : [],
    ),
  )
  return {
    stops: membershipStops(mint, listed, group, memberIndex, counted, { tail, cutOver, v1Only }),
    lanes: listed,
    v1Only,
  }
}

/** Runs `fn` over `items` at most `limit` at a time, results in order (S9b review m6). @internal */
export async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, i: number) => Promise<R>,
): Promise<R[]> {
  const out: R[] = []
  for (let i = 0; i < items.length; i += limit)
    out.push(...(await Promise.all(items.slice(i, i + limit).map((x, j) => fn(x, i + j)))))
  return out
}

/**
 * The make-fail guard (A22/A23, design §4): a write that stops live lanes is refused unless each is
 * paused both ways or listed in `acknowledged`; the list is exact (a listed lane the write does not
 * stop is refused). Pure.
 * @returns The stopped lanes' keys.
 * @throws {@link CCTParamsInvalidError} (param `param`) otherwise, with the lanes in
 *   `context.lanes`
 * @internal
 */
export function requireStopsAcknowledged(
  operation: string,
  param: string,
  what: string,
  stops: readonly StoppedLane[],
  acknowledged: readonly PoolGroupLaneKey[],
): PoolGroupLaneKey[] {
  const listed = new Set(acknowledged.map(laneId))
  const missing = stops.filter((s) => !s.paused && !listed.has(laneId(s.key)))
  if (missing.length)
    throw new CCTParamsInvalidError(
      operation,
      param,
      `${what} stops ${missing.length} live lane(s) at once: ${missing.map((s) => `${laneId(s.key)} (${RULE_TEXT[s.rule]})`).join(', ')}. Pause each both ways, or list it in ${param} once its remote side stopped sending and no message is in flight`,
      { context: { lanes: missing.map((s) => s.key) } },
    )
  const stopped = new Set(stops.map((s) => laneId(s.key)))
  const extra = acknowledged.filter((l) => !stopped.has(laneId(l)))
  if (extra.length)
    throw new CCTParamsInvalidError(
      operation,
      param,
      `lists ${extra.map(laneId).join(', ')}, which the write does not stop: the list is exact`,
      { context: { lanes: extra } },
    )
  return stops.map((s) => s.key)
}
