/**
 * The mint-level CCV copy (2i b3a): the `State` sections after a mint's 64-byte group tail
 * (`StateSections`), the CCV section `sync_member_ccvs` writes there (`MintCcvSection`), and what a
 * lane flagged `LANE_FLAG_CCV_FROM_MINT` is served from it.
 *
 * On a flagged lane of chain `c` the copy serves `chains[c]` when present, else the source's
 * default set (`sets[default_set]`); burn and mint compare it with the lane's own SECURITY record by
 * contents at the same clock (`GroupCcvsNotSynced` on a mismatch). When the copy cannot serve (no
 * section, a section of another group or membership, another SECURITY source, malformed bytes)
 * `get_required_ccvs` **reverts** (`MintCcvCopyMissing`, `StateSectionWrongGroup`,
 * `MintCcvCopyWrongSource`, `InvalidStateLayout`): never "no CCVs".
 *
 * Program of record: chainlink-ccip-solana `7915cf6`, `btp/groups.rs` (`StateSections`,
 * `MINT_CCV_SECTION_MARKER`) and `btp/mint_ccv.rs` (`CcvCopy`, `MintCcvSection`, `mint_ccv_copy`).
 *
 * Rent: a sync that grows a mint's `State` is paid by the sync's payer (anyone: about 1 KB per
 * maximal set plus 9 B per chain entry; one instruction grows an existing section by at most
 * 10,072 B, 2i-e U-growth, and writes a first section of at most 9,112 B); a section that shrinks
 * refunds its rent to the pool owner's wallet (passed writable then), never to the payer.
 *
 * 2i-e (chainlink-ccip-solana `19508f7`, design 46): a section holds at most
 * {@link MAX_MINT_CCV_SLOTS} (9) sets. The ninth is transient: it lets a set's chains move to their
 * new schedule a slice at a time while the eight others are in use. New entries still need a set
 * under {@link MAX_MINT_CCV_SETS} (8).
 *
 * @packageDocumentation
 */

import { Buffer } from 'buffer'

import type { IdlTypes } from '@coral-xyz/anchor'
import { PublicKey } from '@solana/web3.js'

import type { BurnmintTokenPoolGroups } from '../../../solana/idl/pool-groups-19508f7/BURN_MINT_TOKEN_POOL.ts'
import { type PoolGroupLaneExt, LANE_FLAG_CCV_FROM_MINT, poolGroupsCoder } from './accounts.ts'
import { decodeCCVs, toBigInt } from './decode.ts'
import type { PoolGroupProgramErrorName } from './program-errors.ts'

type Types = IdlTypes<BurnmintTokenPoolGroups>

/** `MINT_CCV_SECTION_MARKER`: sha256("ccip_tokenpool:mint_ccv_section")[..8]. @internal */
export const MINT_CCV_SECTION_MARKER = Buffer.from([75, 129, 129, 227, 173, 71, 89, 248])
/** `STATE_SECTION_HEADER_LEN`: marker, group, member index (u32 LE), body length (u16 LE). @internal */
export const STATE_SECTION_HEADER_LEN = 8 + 32 + 4 + 2
/** The markers a `State` may carry after its tail (any other: `InvalidStateLayout`). */
const KNOWN_STATE_SECTION_MARKERS: readonly Buffer[] = [MINT_CCV_SECTION_MARKER]
/**
 * `MAX_MINT_CCV_SETS`: distinct schedules (the default included) under which a new entry is
 * admitted, and a stale entry moves while a set is visibly pending (`btp/mint_ccv.rs:36` at
 * 19508f7). @internal
 */
export const MAX_MINT_CCV_SETS = 8
/**
 * `MAX_MINT_CCV_SLOTS` (2i-e R1, R1', R6): the most sets a section stores, the default included
 * (`btp/mint_ccv.rs:39`; a tenth push is refused `MintCcvSetCapExceeded`). @internal
 */
export const MAX_MINT_CCV_SLOTS = 9
/** `MINT_CCV_SECTION_V1`. */
const MINT_CCV_SECTION_VERSION = 1
/** The 64-byte group tail before the sections (`StateGroupTail::LEN`). */
const STATE_TAIL_LEN = 64

/** One section after a `State` tail. @internal */
export type StateSection = {
  marker: Buffer
  /** The group that wrote it. */
  group: string
  /** The membership it was written for (`StateGroupTail.member_index`). */
  memberIndex: number
  /** Offset of its header in the account data. */
  at: number
  body: Buffer
}

/** Why a `State` cannot serve a flagged lane's CCVs (the program's error names). @internal */
export type MintCcvFailureCode = Extract<
  PoolGroupProgramErrorName,
  'MintCcvCopyMissing' | 'MintCcvCopyWrongSource' | 'StateSectionWrongGroup' | 'InvalidStateLayout'
>

/** The copy refusals, by program error name. @internal */
export const MINT_CCV_FAILURE_CODES: readonly MintCcvFailureCode[] = [
  'MintCcvCopyMissing',
  'MintCcvCopyWrongSource',
  'StateSectionWrongGroup',
  'InvalidStateLayout',
]

/** Whether a program error name is a copy refusal. @internal */
export const isMintCcvFailureCode = (name: string): name is MintCcvFailureCode =>
  MINT_CCV_FAILURE_CODES.some((c) => c === name)

/** A refusal of the copy: the program error and why. @internal */
export type MintCcvFailure = { code: MintCcvFailureCode; reason: string }

/**
 * `StateSections::parse`: every section after the 64-byte tail at `stdLen`. An unknown or repeated
 * marker, a length past the end, or trailing bytes fail (`InvalidStateLayout`, here a failure).
 * `[]` for a `State` with nothing after its tail.
 * @internal
 */
export function parseStateSections(data: Buffer, stdLen: number): StateSection[] | MintCcvFailure {
  let at = stdLen + STATE_TAIL_LEN
  if (data.length < at)
    return { code: 'InvalidStateLayout', reason: 'the State has no 64-byte group tail' }
  const sections: StateSection[] = []
  while (at < data.length) {
    if (at + STATE_SECTION_HEADER_LEN > data.length)
      return { code: 'InvalidStateLayout', reason: `a section header at ${at} is cut short` }
    const marker = data.subarray(at, at + 8)
    if (!KNOWN_STATE_SECTION_MARKERS.some((m) => m.equals(marker)))
      return { code: 'InvalidStateLayout', reason: `an unknown State section marker at ${at}` }
    if (sections.some((s) => s.marker.equals(marker)))
      return { code: 'InvalidStateLayout', reason: `a repeated State section at ${at}` }
    const len = data.readUInt16LE(at + 44)
    const bodyAt = at + STATE_SECTION_HEADER_LEN
    if (bodyAt + len > data.length)
      return { code: 'InvalidStateLayout', reason: `the section at ${at} runs past the account` }
    sections.push({
      marker: Buffer.from(marker),
      group: new PublicKey(data.subarray(at + 8, at + 40)).toBase58(),
      memberIndex: data.readUInt32LE(at + 40),
      at,
      body: Buffer.from(data.subarray(bodyAt, bodyAt + len)),
    })
    at = bodyAt + len
  }
  return sections
}

/** A CCV schedule (`CcvCopy`): the set in force and a set still to come. @internal */
export type MintCcvSchedule = {
  current: { outbound: string[]; inbound: string[]; epoch: bigint }
  pending: { outbound: string[]; inbound: string[]; epoch: bigint; activatesAt: bigint } | null
}

/**
 * A CCV list in the program's key spelling: `decodeCCVs` spells `INCLUDE_DEFAULT_CCVS` as
 * `'default'` (the mint copy), the raw readers (records, lane copies) as the all-zero key. Every
 * comparison of a mint copy with a record or a lane copy goes through this one normaliser (gate 40
 * F-15, review R5, R6). @internal
 */
export const ccvKeySpelling = (list: readonly string[]): string[] =>
  list.map((k) => (k === 'default' ? PublicKey.default.toBase58() : k))

/** A CCV schedule (mint copy) with its lists in the program's key spelling. @internal */
export const scheduleInKeySpelling = <
  T extends {
    current: { outbound: readonly string[]; inbound: readonly string[] }
    pending: { outbound: readonly string[]; inbound: readonly string[] } | null
  },
>(
  c: T,
): T => ({
  ...c,
  current: {
    ...c.current,
    outbound: ccvKeySpelling(c.current.outbound),
    inbound: ccvKeySpelling(c.current.inbound),
  },
  pending: c.pending && {
    ...c.pending,
    outbound: ccvKeySpelling(c.pending.outbound),
    inbound: ccvKeySpelling(c.pending.inbound),
  },
})

/** A decoded `MintCcvSection`. @internal */
export type MintCcvSection = {
  /** The SECURITY source: the default key for the group's own records, else the `Policy`. */
  source: string
  sets: MintCcvSchedule[]
  defaultSet: number
  /** Chains served by another set than the default, by selector. */
  chains: { remoteChainSelector: bigint; set: number }[]
  /** The section's body length (rent and heap estimates). */
  bodyLength: number
}

const scheduleOf = (c: Types['CcvCopy']): MintCcvSchedule => ({
  current: {
    outbound: decodeCCVs(c.current.outbound),
    inbound: decodeCCVs(c.current.inbound),
    epoch: toBigInt(c.current.epoch),
  },
  pending: c.pending
    ? {
        outbound: decodeCCVs(c.pending.outbound),
        inbound: decodeCCVs(c.pending.inbound),
        epoch: toBigInt(c.pending.epoch),
        activatesAt: toBigInt(c.pending.activatesAt),
      }
    : null,
})

/**
 * `MintCcvSection::decode` (`btp/mint_ccv.rs:174` at `19508f7`): the body as the program's writers
 * accept it (version 1, 1-9 sets since 2i-e, a default index inside them, chains sorted, unique and pointing at
 * a set, no trailing byte). The transfer path's `MintCcvSectionView::parse` (`:639`) checks less (no
 * sort or per-entry set check), so on bytes no writer produces the SDK may report
 * `InvalidStateLayout` where a transfer still reads the section (review A n-3: fails closed, kept).
 * @internal
 */
export function decodeMintCcvSection(body: Buffer): MintCcvSection | MintCcvFailure {
  let s: Types['MintCcvSection']
  try {
    s = poolGroupsCoder.types.decode<Types['MintCcvSection']>('MintCcvSection', body)
  } catch (err) {
    return {
      code: 'InvalidStateLayout',
      reason: `the CCV section does not decode: ${err instanceof Error ? err.message : String(err)}`,
    }
  }
  const encodedLen = poolGroupsCoder.types.encode('MintCcvSection', s).length
  const selectors = s.chains.map((c) => toBigInt(c.remoteChainSelector))
  const sorted = selectors.every((c, i) => i === 0 || c > selectors[i - 1]!)
  if (
    s.version !== MINT_CCV_SECTION_VERSION ||
    s.sets.length < 1 ||
    s.sets.length > MAX_MINT_CCV_SLOTS ||
    s.defaultSet >= s.sets.length ||
    !sorted ||
    s.chains.some((c) => c.set >= s.sets.length) ||
    encodedLen !== body.length
  )
    return { code: 'InvalidStateLayout', reason: 'the CCV section is malformed' }
  return {
    source: s.source.toBase58(),
    sets: s.sets.map(scheduleOf),
    defaultSet: s.defaultSet,
    chains: s.chains.map((c) => ({
      remoteChainSelector: toBigInt(c.remoteChainSelector),
      set: c.set,
    })),
    bodyLength: body.length,
  }
}

/**
 * `StateSections::find` for the CCV section of the lane's group and the tail's membership:
 * `null` when there is none, a failure for one of another group or membership
 * (`StateSectionWrongGroup`) or malformed sections.
 * @internal
 */
export function readMintCcvSection(
  data: Buffer,
  stdLen: number,
  group: string,
  memberIndex: number,
): MintCcvSection | null | MintCcvFailure {
  if (data.length < stdLen + STATE_TAIL_LEN) return null
  const sections = parseStateSections(data, stdLen)
  if (!Array.isArray(sections)) return sections
  const section = sections.find((s) => s.marker.equals(MINT_CCV_SECTION_MARKER))
  if (!section) return null
  if (section.group !== group || section.memberIndex !== memberIndex)
    return {
      code: 'StateSectionWrongGroup',
      reason: `the CCV section was written for group ${section.group} membership ${section.memberIndex}, not ${group} membership ${memberIndex}`,
    }
  return decodeMintCcvSection(section.body)
}

/** `MintCcvSectionView::copy_for`: `chains[c]`'s set, else the default. @internal */
export function mintCcvScheduleFor(section: MintCcvSection, selector: bigint): MintCcvSchedule {
  const entry = section.chains.find((c) => c.remoteChainSelector === selector)
  return section.sets[entry ? entry.set : section.defaultSet]!
}

/** `CcvCopy::effective_at`: the lists in force at `now`. @internal */
export function mintCcvEffective(
  schedule: MintCcvSchedule,
  now: bigint,
): { outbound: string[]; inbound: string[]; epoch: bigint } {
  const p = schedule.pending
  return p && now >= p.activatesAt ? p : schedule.current
}

/** A lane answers its CCVs from the mint copy (`answers_from_mint_copy`). @internal */
export const laneOnMintCopy = (ext: Pick<PoolGroupLaneExt, 'laneFlags'>): boolean =>
  (ext.laneFlags & LANE_FLAG_CCV_FROM_MINT) !== 0

/**
 * `lane_security_source`: the SECURITY source a lane names, as a section's `source` (the default
 * key for the group's records, the `Policy` of its named slot); `null` when SECURITY is inline.
 * @internal
 */
export function laneSecuritySource(
  ext: Pick<PoolGroupLaneExt, 'typeSource' | 'policySlots'>,
): string | null {
  const source = ext.typeSource.security
  if (source.kind === 'inline') return null
  if (source.kind === 'default') return PublicKey.default.toBase58()
  return ext.policySlots[source.slot] ?? null
}

/**
 * `mint_ccv_copy`: the schedule a flagged lane of `selector` is served, or the program's refusal
 * (the view reverts: callers report it, never as "no CCVs").
 * @internal
 */
export function laneMintCcvSchedule(
  data: Buffer,
  stdLen: number,
  ext: Pick<PoolGroupLaneExt, 'typeSource' | 'policySlots' | 'poolGroupAddress'>,
  memberIndex: number,
  selector: bigint,
): MintCcvSchedule | MintCcvFailure {
  const section = readMintCcvSection(data, stdLen, ext.poolGroupAddress ?? '', memberIndex)
  if (section === null)
    return {
      code: 'MintCcvCopyMissing',
      reason:
        "the lane reads its CCVs from the mint's State and it has no CCV section: run syncPoolGroupMemberCCVs",
    }
  if ('code' in section) return section
  const source = laneSecuritySource(ext)
  if (source !== section.source)
    return {
      code: 'MintCcvCopyWrongSource',
      reason: `the mint's CCV section was copied from ${section.source}, the lane's SECURITY source is ${source ?? 'inline'}: run syncPoolGroupMemberCCVs for the lane's source with the lane (it moves it back on, or off)`,
    }
  return mintCcvScheduleFor(section, selector)
}

/** Whether `x` is a copy refusal. @internal */
export const isMintCcvFailure = (x: unknown): x is MintCcvFailure =>
  typeof x === 'object' && x !== null && 'code' in x && 'reason' in x
