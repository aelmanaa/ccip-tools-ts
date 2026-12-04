/**
 * What a join, a bind and a token pause check on a mint's group slot (2h group 3, G6, S9 §2.5,
 * §2.6, §4): one group per mint (invariant M, `MintIsMemberOfOtherGroup`), the left slot's proof
 * (N2, review M3: `require_left_slot_released`, `membership.rs:395-415` at c8169a8), and the lanes a
 * bind or join stops at once (rules 1, 2, 4 and 5 of `require_lane_membership`, the make-fail
 * guard A22/A23).
 *
 * @packageDocumentation
 */

import { PublicKey } from '@solana/web3.js'

import type { SolanaChain } from '../../../../solana/index.ts'
import { getMultipleAccountsInfoPaged } from '../../../../solana/utils.ts'
import { CCTDataDecodeError, CCTParamsInvalidError } from '../../../errors.ts'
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

/** A lane a write stops, with the membership rule that stops it. @internal */
export type StoppedLane = {
  key: PoolGroupLaneKey
  /** The rule of `require_lane_membership` (1, 2, 4 or 5), or 0: the write closes the lane (detach). */
  rule: 0 | 1 | 2 | 4 | 5
  /** Paused both ways already: not live, so no acknowledgement needed. */
  paused: boolean
}

/**
 * The lanes of `mint` a bind or join into `group` stops at once (invariant M, design §1.6.1): every
 * standalone lane (rule 1, `MemberLaneNotLinked`), every lane linked to another group (rule 2), and
 * in `group` the hand-linked lanes left uncounted (rule 4: `counted` names the ones the write
 * counts) and the driven lanes of another member index (rule 5). Pure.
 * @internal
 */
export function membershipStops(
  mint: PublicKey,
  lanes: readonly PoolGroupChainConfigV2[],
  group: PublicKey,
  memberIndex: number,
  counted: ReadonlySet<bigint>,
): StoppedLane[] {
  const g = group.toBase58()
  return lanes.flatMap((lane): StoppedLane[] => {
    const ext = lane.ext
    const key = { tokenAddress: mint.toBase58(), remoteChainSelector: lane.remoteChainSelector }
    const paused = !!ext?.pausedOutbound && !!ext.pausedInbound
    if (!ext?.poolGroupAddress) return [{ key, rule: 1, paused }]
    if (ext.poolGroupAddress !== g) return [{ key, rule: 2, paused }]
    if (ext.groupDriven) return ext.memberIndex === memberIndex ? [] : [{ key, rule: 5, paused }]
    return ext.memberCounted || counted.has(lane.remoteChainSelector)
      ? []
      : [{ key, rule: 4, paused }]
  })
}

const RULE_TEXT: Record<StoppedLane['rule'], string> = {
  0: 'closed',
  1: 'standalone, MemberLaneNotLinked',
  2: 'linked to another group, LaneMintNotMember',
  4: 'uncounted until bound, MemberLaneNotCounted',
  5: 'a driven lane of another member index, LaneMintNotMember',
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
