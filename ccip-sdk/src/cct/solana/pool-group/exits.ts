/**
 * Increment 2i P-G (a1, a2): the token owner's exits from a pool group. A token owner files an exit
 * notice against a pause that covers its mint (`group_exit(FileNotice)`); once it has matured
 * (`OWNER_EXIT_DELAY` after the filing) and until it expires (`OWNER_EXIT_WINDOW` later), the three
 * exits (`unlink_lanes`, the opt-out `close_group_lanes`, the leave `close_group_members`) accept it
 * in place of "not paused". The exits peel at most {@link MAX_EXIT_NOTICES} notices each, by
 * discriminator, so a 2h account list stays valid.
 *
 * @packageDocumentation
 */

import type { Buffer } from 'buffer'

import { BorshAccountsCoder } from '@coral-xyz/anchor'
import { type AccountInfo, PublicKey } from '@solana/web3.js'

import type { SolanaChain } from '../../../solana/index.ts'
import { getMultipleAccountsInfoPaged } from '../../../solana/utils.ts'
import { CCTDataDecodeError, CCTParamsInvalidError } from '../../errors.ts'
import { poolGroupPdas } from './accounts.ts'

/** `MAX_EXIT_NOTICES`: notices one exit instruction peels (the SDK splits larger batches). @internal */
export const MAX_EXIT_NOTICES = 8

/** `GroupExitNotice::DISCRIMINATOR`. @internal */
export const GROUP_EXIT_NOTICE_DISCRIMINATOR =
  BorshAccountsCoder.accountDiscriminator('GroupExitNotice')

/** `GROUP_EXIT_NOTICE_V`. */
const GROUP_EXIT_NOTICE_VERSION = 1

/** Bytes of a `GroupExitNotice` (discriminator + `INIT_SPACE`). @internal */
export const GROUP_EXIT_NOTICE_LEN = 8 + 1 + 1 + 32 + 32 + 32 + 8 + 16

/**
 * The release build's governance delays (`get_governance_delays`, seconds): a notice matures after
 * `ownerExitDelay`, is accepted for `ownerExitWindow`, and a left slot is releasable
 * `leftSlotReleaseDelay` after the leave. A test build (`short-governance-delays`) answers less;
 * read the program's own with `getGovernanceDelays` before relying on a window.
 * @internal
 */
export const RELEASE_GOVERNANCE_DELAYS = {
  ownerExitDelay: 604_800n,
  ownerExitWindow: 604_800n,
  leftSlotReleaseDelay: 604_800n,
  testBuild: false,
} as const

/** What `get_governance_delays` returns. @internal */
export type PoolGroupGovernanceDelays = {
  ownerExitDelay: bigint
  ownerExitWindow: bigint
  leftSlotReleaseDelay: bigint
  testBuild: boolean
}

/** A decoded `GroupExitNotice`. @internal */
export type PoolGroupExitNotice = {
  address: string
  group: string
  mint: string
  /** Receives the rent when the notice closes (the token owner who filed it). */
  rentPayer: string
  /** Unix time of the filing: the clock unpausing and re-pausing never resets. */
  filedAt: bigint
}

/**
 * Decodes a `GroupExitNotice` by its fixed offsets (the program's `load_notice`).
 * @throws {@link CCTDataDecodeError} on a wrong discriminator, version or length
 * @internal
 */
export function decodePoolGroupExitNotice(data: Buffer, address: string): PoolGroupExitNotice {
  if (
    data.length !== GROUP_EXIT_NOTICE_LEN ||
    !data.subarray(0, 8).equals(GROUP_EXIT_NOTICE_DISCRIMINATOR) ||
    data[8] !== GROUP_EXIT_NOTICE_VERSION
  )
    throw new CCTDataDecodeError(address, { context: { reason: 'not a GroupExitNotice' } })
  const key = (at: number) => new PublicKey(data.subarray(at, at + 32)).toBase58()
  return {
    address,
    group: key(10),
    mint: key(42),
    rentPayer: key(74),
    filedAt: data.readBigInt64LE(106),
  }
}

/** Where a notice stands at `now`. @internal */
export type ExitNoticeStatus = 'immature' | 'usable' | 'expired'

/**
 * `notice_window` and `require_exit_allowed`: immature before `filedAt + ownerExitDelay`, usable
 * until `+ ownerExitWindow` (exclusive), expired after.
 * @internal
 */
export function exitNoticeStatus(
  filedAt: bigint,
  now: bigint,
  delays: Pick<
    PoolGroupGovernanceDelays,
    'ownerExitDelay' | 'ownerExitWindow'
  > = RELEASE_GOVERNANCE_DELAYS,
): { status: ExitNoticeStatus; maturesAt: bigint; expiresAt: bigint } {
  const maturesAt = filedAt + delays.ownerExitDelay
  const expiresAt = maturesAt + delays.ownerExitWindow
  return {
    status: now < maturesAt ? 'immature' : now < expiresAt ? 'usable' : 'expired',
    maturesAt,
    expiresAt,
  }
}

/**
 * The exit notices of `mints` against `group` (one `getMultipleAccounts`), by mint; a mint with no
 * notice is absent. A notice not owned by the program is ignored, as the program's peel ignores it.
 * @internal
 */
export async function readExitNotices(
  chain: SolanaChain,
  program: PublicKey,
  group: PublicKey,
  mints: readonly PublicKey[],
): Promise<Map<string, PoolGroupExitNotice>> {
  const addresses = mints.map((m) => poolGroupPdas.exitNotice(program, group, m))
  const infos = await getMultipleAccountsInfoPaged(chain.connection, addresses)
  const out = new Map<string, PoolGroupExitNotice>()
  infos.forEach((info: AccountInfo<Buffer> | null, i) => {
    if (!info || !info.owner.equals(program)) return
    out.set(mints[i]!.toBase58(), decodePoolGroupExitNotice(info.data, addresses[i]!.toBase58()))
  })
  return out
}

/**
 * What a paused exit needs to know (`ExitPeel::allows`): the program's stage, the mints' notices
 * against the group, the cluster's time and the program's delays (`get_governance_delays`, so a
 * short-delays test build is judged by its own window, review A m6).
 * @internal
 */
export type PausedExits = {
  /** The program has P-G (2i); before it no notice exists and the 2h refusal stands. */
  is2i: boolean
  /** The notices against the group, by mint. */
  notices: ReadonlyMap<string, PoolGroupExitNotice>
  /** The cluster's unix time. */
  now: bigint
  /** The program's delays. */
  delays: Pick<PoolGroupGovernanceDelays, 'ownerExitDelay' | 'ownerExitWindow'>
}

/**
 * The paused-exit rule of one lane or member (`ExitPeel::allows`): refuses unless a 2i program
 * holds a usable notice of the mint. The refusals name the program's errors: no notice (the exit's
 * own pause error, with the exit-notice remedy on 2i), `ExitNoticeNotMatured`, `ExitNoticeExpired`.
 *
 * @param pause - What pauses the exit (for the message).
 * @param mint - The token (base58).
 * @param refusal - The program error of a paused exit without a notice.
 * @returns The notice that lets the exit through.
 * @throws {@link CCTParamsInvalidError} unless a usable notice lets the exit through
 * @internal
 */
export function requirePausedExit(
  operation: string,
  param: string,
  where: string,
  pause: string,
  mint: string,
  exits: PausedExits,
  refusal: 'LanePausedByGroup' | 'MemberPausedByGroup' = 'LanePausedByGroup',
): PoolGroupExitNotice {
  const notice = exits.notices.get(mint)
  const remedy = exits.is2i
    ? '; or the token owner files an exit notice (filePoolGroupExitNotice) and exits once it matures, within its window'
    : ''
  if (!notice)
    throw new CCTParamsInvalidError(
      operation,
      param,
      `${where} is paused by the pool group (${pause}) (${refusal}): the group lifts that pause (its owner or UNPAUSER_ROLE), or a group role closes or detaches it${remedy}`,
    )
  const { status, maturesAt, expiresAt } = exitNoticeStatus(notice.filedAt, exits.now, exits.delays)
  if (status === 'immature')
    throw new CCTParamsInvalidError(
      operation,
      param,
      `${where} is paused by the pool group (${pause}) and its exit notice matures at ${maturesAt} (ExitNoticeNotMatured)`,
    )
  if (status === 'expired')
    throw new CCTParamsInvalidError(
      operation,
      param,
      `${where} is paused by the pool group (${pause}) and its exit notice expired at ${expiresAt} (ExitNoticeExpired): close it and file a new one`,
    )
  return notice
}
