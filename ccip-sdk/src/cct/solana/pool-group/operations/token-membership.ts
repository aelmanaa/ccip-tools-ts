/**
 * Membership reads of 2h group 3 (S9 §2.2): a mint's group slot (its pool `State` tail), the
 * registry view, and `getPoolGroupTokenMembership`. The decoders are `readStateGroupTail` and
 * `decodePoolGroupRegistry`; this file only shapes their output for the read results.
 *
 * @packageDocumentation
 */

import { type AccountInfo, PublicKey } from '@solana/web3.js'

import type { SolanaChain } from '../../../../solana/index.ts'
import { getMultipleAccountsInfoPaged } from '../../../../solana/utils.ts'
import { CCTParamsInvalidError } from '../../../errors.ts'
import { deriveTokenPoolConfigPda } from '../../programs/token-pool.ts'
import { SolanaQuery } from '../../query.ts'
import {
  parseOptionalPublicKey,
  parsePublicKey,
  resolveExistingPoolProgram,
} from '../../validate.ts'
import {
  type PoolGroupStateTail,
  decodePoolGroupIdlAccount,
  decodePoolGroupRegistry,
  poolStateAllowListLen,
  readStateGroupTail,
} from '../accounts.ts'
import type {
  GetPoolGroupTokenMembershipParams,
  GetPoolGroupTokenMembershipResult,
  PoolGroupMemberMembership,
  PoolGroupRegistry,
  PoolGroupStateLayout,
  PoolGroupTokenSlot,
} from '../types.ts'
import { decodeOwnedData } from './common.ts'

/**
 * A State tail as the reads report it: its layout and the slot it carries.
 * @internal
 */
export function tokenSlotOf(tail: PoolGroupStateTail): {
  stateLayout: PoolGroupStateLayout
  slot: PoolGroupTokenSlot | null
} {
  if (tail.layout === 'none') return { stateLayout: 'standard', slot: null }
  if (tail.layout === 'invalid') return { stateLayout: 'invalid', slot: null }
  return {
    stateLayout: 'tail64',
    slot: {
      group: tail.group,
      member: tail.member,
      left: tail.left,
      memberIndex: tail.memberIndex,
      linkedLaneCount: tail.linkedLaneCount,
      tokenPause: { outbound: tail.pausedOutbound, inbound: tail.pausedInbound },
    },
  }
}

/**
 * The slot a raw pool `State` carries, or `null` when the account is missing, not the program's, or
 * too short to hold its allowlist.
 * @internal
 */
export function stateSlotOf(
  info: AccountInfo<Buffer> | null | undefined,
  program: PublicKey,
): ReturnType<typeof tokenSlotOf> | null {
  if (!info?.owner.equals(program)) return null
  try {
    return tokenSlotOf(readStateGroupTail(info.data, poolStateAllowListLen(info.data)))
  } catch {
    return null
  }
}

/**
 * A member's bound membership in `group`, from its mint's `State` (invariant M: bound iff the slot
 * names `group` with `member` set).
 * @internal
 */
export function memberMembershipOf(
  info: AccountInfo<Buffer> | null | undefined,
  program: PublicKey,
  group: string,
): PoolGroupMemberMembership | null {
  const read = stateSlotOf(info, program)
  if (!read) return null
  const bound = !!read.slot && read.slot.member && read.slot.group === group
  return {
    bound,
    memberIndex: bound ? read.slot!.memberIndex : null,
    linkedLaneCount: bound ? read.slot!.linkedLaneCount : 0,
    stateLayout: read.stateLayout,
    slot: read.slot,
  }
}

/**
 * A registry PDA's account when it holds a registry: `null` when absent, or when another program
 * owns it with no data (lamports sent to the address before the registry exists), as the program
 * reads it (`migrate_2h.rs:526`: an uninitialized registry is no member; `join_group` creates over
 * a pre-funded PDA). Anything else is returned for the decoder to check.
 * @internal
 */
export function existingRegistry(
  account: AccountInfo<Buffer> | null | undefined,
  program: PublicKey,
): AccountInfo<Buffer> | null {
  if (!account) return null
  if (!account.owner.equals(program) && account.data.length === 0) return null
  return account
}

/**
 * The registry of a group as the reads report it; `null` when the account does not exist (before
 * the first join or fee list), or is only a lamport balance at the PDA ({@link existingRegistry}).
 * @throws {@link CCTDataDecodeError} if another program owns it with data, or it does not decode
 *   at its version's length
 * @internal
 */
export function registryView(
  maybe: AccountInfo<Buffer> | null | undefined,
  address: PublicKey,
  program: PublicKey,
): PoolGroupRegistry | null {
  const account = existingRegistry(maybe, program)
  if (!account) return null
  const r = decodePoolGroupRegistry(decodeOwnedData(account, address, program), address.toBase58())
  return {
    address: address.toBase58(),
    poolGroupAddress: r.poolGroupAddress,
    version: r.version,
    nextMemberIndex: r.nextMemberIndex,
    memberCount: r.memberCount,
    boundMemberCount: r.boundMemberCount,
    feeTokens: r.feeTokens,
  }
}

type ParsedMembership = { program?: PublicKey; mint: PublicKey }

/**
 * A mint's group slot, program-wide: which group holds it, whether the mint is a bound member or
 * left, and the group whose cutover releases a left slot.
 */
export class GetPoolGroupTokenMembership extends SolanaQuery<
  GetPoolGroupTokenMembershipParams,
  GetPoolGroupTokenMembershipResult,
  ParsedMembership
> {
  readonly name = 'getPoolGroupTokenMembership'

  /** @throws {@link CCTParamsInvalidError} if the mint or program is invalid */
  protected prepare(params: GetPoolGroupTokenMembershipParams): ParsedMembership {
    const program = parseOptionalPublicKey(
      this.name,
      'poolProgramAddress',
      params.poolProgramAddress,
    )
    return {
      ...(program && { program }),
      mint: parsePublicKey(this.name, 'tokenAddress', params.tokenAddress),
    }
  }

  /**
   * Reads the mint's pool `State` (one account), and the left group's `Group` only when the slot
   * names a group the mint left.
   */
  protected async read(
    chain: SolanaChain,
    { program, mint }: ParsedMembership,
  ): Promise<GetPoolGroupTokenMembershipResult> {
    const poolProgram = await resolveExistingPoolProgram(this.name, chain, mint, program)
    const state = deriveTokenPoolConfigPda(poolProgram, mint)
    const [info] = await getMultipleAccountsInfoPaged(chain.connection, [state])
    const read = stateSlotOf(info, poolProgram)
    if (!read)
      throw new CCTParamsInvalidError(
        this.name,
        'tokenAddress',
        `${mint.toBase58()} has no readable pool State under ${poolProgram.toBase58()}`,
      )
    let heldUntilCutoverOf: string | null = null
    if (read.slot?.left && !read.slot.member) {
      const left = new PublicKey(read.slot.group)
      const [groupInfo] = await getMultipleAccountsInfoPaged(chain.connection, [left])
      // the left group decides: until it cuts over, the slot holds the mint (N2); a group that no
      // longer decodes as the program's cannot release it either
      let cutOver = false
      if (groupInfo?.owner.equals(poolProgram))
        try {
          cutOver = decodePoolGroupIdlAccount('group', groupInfo.data, left.toBase58()).parity
            .parityCutover
        } catch {
          cutOver = false
        }
      if (!cutOver) heldUntilCutoverOf = read.slot.group
    }
    return {
      tokenAddress: mint.toBase58(),
      poolProgramAddress: poolProgram.toBase58(),
      stateLayout: read.stateLayout,
      membership: read.slot,
      heldUntilCutoverOf,
    }
  }
}

/**
 * Each member's bound membership in `group`, from its mint's pool `State`, in one paged read (S9a
 * review DRY: the members read and the cutover's `MembersNotBound` list share it).
 * @internal
 */
export async function readMemberMemberships(
  chain: SolanaChain,
  program: PublicKey,
  group: PublicKey,
  mints: readonly string[],
): Promise<(PoolGroupMemberMembership | null)[]> {
  const states = await getMultipleAccountsInfoPaged(
    chain.connection,
    mints.map((m) => deriveTokenPoolConfigPda(program, new PublicKey(m))),
  )
  return mints.map((_, i) => memberMembershipOf(states[i], program, group.toBase58()))
}
