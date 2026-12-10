/**
 * Driven lanes (S5): `set_group_chain_lanes`, `materialize_group_lanes`, `close_group_lanes`.
 * Program of record: chainlink-ccip-solana 61671e4, `burnmint-token-pool/src/instructions/groups/`
 * `members.rs`, and `base-token-pool/src/groups.rs` (`apply_subset_updates`).
 *
 * A chain record's mode, subset and driven-lane pause decide which members' driven lanes transfer:
 * a write that admits members or lifts the pause on a running chain makes their lanes live (the
 * judge runs the lane check on each materialized one) or materializable by anyone (refused unless
 * acknowledged). Materialize and close are permissionless cranks: a lane the guard refuses is left
 * out and reported, the others are built. A close strands inbound in-flight messages, so each lane
 * must be paused outbound and confirmed drained, design §7.6 (the SDK gates only its own calls: a third
 * party can still crank a close once the record stops admitting a lane).
 *
 * @packageDocumentation
 */

import { BN } from '@coral-xyz/anchor'
import {
  type AccountMeta,
  type TransactionInstruction,
  PublicKey,
  SystemProgram,
} from '@solana/web3.js'

import type { SolanaChain } from '../../../../solana/index.ts'
import { deriveTokenPoolChainConfigV2Pda } from '../../../../solana/token-pool.ts'
import { getMultipleAccountsInfoPaged } from '../../../../solana/utils.ts'
import { CCTParamsInvalidError } from '../../../errors.ts'
import type { MultiTokenPoolLaneFinding } from '../../../multi-token-pool.ts'
import type { SolanaGenerateParams } from '../../operation.ts'
import {
  deriveTokenPoolChainConfigPda,
  deriveTokenPoolConfigPda,
} from '../../programs/token-pool.ts'
import {
  type GroupChainPolicyAccount,
  type PoolGroupMemberAccount,
  GROUP_CHAIN_POLICY_FIXED_LEN,
  decodePoolGroupMember,
  decodePoolGroupRegistry,
  policyRecordAdmits,
  poolGroupChainAdmits,
  poolGroupPdas,
  poolGroupRecordView,
  poolStateDecimals,
} from '../accounts.ts'
import { POLICY_TYPE_INDEX, decodeSections } from '../decode.ts'
import type { PoolGroupEvent } from '../events.ts'
import { requirePausedExit } from '../exits.ts'
import {
  type PoolGroupLaneState,
  type PoolGroupTokenPause,
  type Unread,
  isUnread,
} from '../lane.ts'
import { type PackPoolGroupInput, type PoolGroupPackItem, oneTransactionChecks } from '../packer.ts'
import { type PoolGroupProgramStage, createPoolGroupProgram, stageAtLeast } from '../program.ts'
import { holdsPauseRole, passesGate, policyRole, requireGate, roleBit } from '../roles.ts'
import type { PoolGroupLaneKey, PoolGroupLaneMode } from '../types.ts'
import {
  type PoolGroupWritePlan,
  type StagedPoolGroupWrite,
  PoolGroupWriteOperation,
} from '../write-operation.ts'
import type {
  ClosePoolGroupLanesParams,
  ClosePoolGroupLanesResult,
  MaterializePoolGroupLanesParams,
  PoolGroupGuardOptions,
  SetPoolGroupChainLanesParams,
} from '../write-types.ts'
import {
  type ParsedPoolGroupRef,
  decodeOwned,
  decodeOwnedData,
  listPoolGroupMembers,
  parseTokenAddresses,
  readPoolGroup,
  validateSelector,
} from './common.ts'
import { listPoolGroupLaneRequests } from './get-pool-group-lane.ts'
import { readPausedExits } from './group-exit.ts'
import { readPoolGroupLaneStates } from './lane.ts'
import { meta } from './lanes.ts'
import {
  type MemberRemoteTokenResolution,
  memberResolution,
  memberSourceReader,
  memberWants,
} from './member-sources.ts'
import {
  type CloseLaneEntry,
  chainRunsDriven,
  closeLaneEntry,
  requireAdmissionAcknowledged,
  requireDrained,
} from './members-common.ts'
import { closeLanesInstructions } from './membership.ts'
import { requireNoBindingSession, requireRateLimitDecimals } from './parity-guards.ts'
import {
  groupOfPausedLaneIx,
  materializeLaneLayout,
  materializeLaneMetas,
  pausedLaneInstructions,
  pausedLanePdas,
  pausedLanesOf,
} from './paused-lanes.ts'
import { requirePauseGate } from './pauses.ts'
import { materializeProviderPrefix } from './providers.ts'
import {
  followsMember,
  memberResyncLanes,
  poolGroupLaneStale,
  resyncInstruction,
  staleFinding,
} from './resync.ts'
import { existingRegistry } from './token-membership.ts'
import {
  type ParsedGroupWrite,
  bigField,
  byteArrayField,
  decodeOne,
  eventAccounts,
  everyLane,
  field,
  fittedItems,
  laneId,
  parseGroupWrite,
  parseLaneKeys,
  proposalBase,
  sealLanes,
  signerRole,
  uniqueKeys,
  unsealLanes,
} from './write-common.ts'

/**
 * Splits a bitmap write into the largest chunks one transaction carries, measured by the packer for
 * the real payer, budget and executor (binary search on the byte count; the probe instruction
 * carries the final mode, pause and index changes, the largest a chunk's instruction gets).
 * @throws {@link CCTParamsInvalidError} if not even one byte fits
 * @internal
 */
export async function bitmapChunks(
  operation: string,
  parsed: Pick<ParsedGroupWrite, 'payer' | 'budget' | 'durableNonces'>,
  bitmap: { byteOffset: number; bytes: Buffer },
  itemsOf: (write: { byteOffset: number; bytes: Buffer }) => Promise<PoolGroupPackItem[]>,
  chain: PackPoolGroupInput['chain'],
): Promise<{ byteOffset: number; bytes: Buffer }[]> {
  const { fits } = await oneTransactionChecks({
    operation,
    chain,
    payer: parsed.payer,
    items: [],
    ...(parsed.budget && { budget: parsed.budget }),
    ...(parsed.durableNonces && { durableNonces: parsed.durableNonces }),
  })
  const probe = async (n: number) =>
    fits(await itemsOf({ byteOffset: bitmap.byteOffset, bytes: bitmap.bytes.subarray(0, n) }))
  let lo = 0
  let hi = bitmap.bytes.length
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    if (await probe(mid)) lo = mid
    else hi = mid - 1
  }
  if (!lo)
    throw new CCTParamsInvalidError(
      operation,
      'bitmapWrite',
      'not even one bitmap byte fits a transaction with this payer and budget',
    )
  return Array.from({ length: Math.ceil(bitmap.bytes.length / lo) }, (_, i) => ({
    byteOffset: bitmap.byteOffset + i * lo,
    bytes: bitmap.bytes.subarray(i * lo, (i + 1) * lo),
  }))
}

/** The lane modes, as params name them. @internal */
export const LANE_MODES: readonly PoolGroupLaneMode[] = ['off', 'all-members', 'subset']

/** A lane mode as the IDL enum value. */
export const idlMode = (mode: PoolGroupLaneMode) =>
  mode === 'all-members' ? { allMembers: {} } : mode === 'subset' ? { subset: {} } : { off: {} }

export const modeOf = (record: Pick<GroupChainPolicyAccount, 'laneMode'>): PoolGroupLaneMode =>
  'allMembers' in record.laneMode ? 'all-members' : 'subset' in record.laneMode ? 'subset' : 'off'

/** The record's subset bitmap. */
const bitmapOf = (data: Buffer) => Buffer.from(data.subarray(GROUP_CHAIN_POLICY_FIXED_LEN))

/** The members of the group, by mint (`getProgramAccounts`, fails closed). */
async function membersByMint(
  operation: string,
  chain: SolanaChain,
  ref: ParsedPoolGroupRef,
  fix: string,
): Promise<Map<string, PoolGroupMemberAccount>> {
  const list = await listPoolGroupMembers(operation, chain, ref.program, ref.group, {
    param: 'connection',
    fix,
  })
  return new Map(list.map(({ member }) => [member.mint, member]))
}

/** The members of `mints`, each a member of the group. */
export async function namedMembers(
  operation: string,
  chain: SolanaChain,
  ref: ParsedPoolGroupRef,
  mints: readonly PublicKey[],
  param: string,
): Promise<PoolGroupMemberAccount[]> {
  const addresses = mints.map((m) => poolGroupPdas.groupMember(ref.program, m))
  const infos = await getMultipleAccountsInfoPaged(chain.connection, addresses)
  return mints.map((m, i) => {
    const info = infos[i]
    const member = info?.owner.equals(ref.program)
      ? decodePoolGroupMember(info.data, addresses[i]!.toBase58())
      : null
    if (!member || member.poolGroupAddress !== ref.group.toBase58())
      throw new CCTParamsInvalidError(
        operation,
        param,
        `${m.toBase58()} is not a member of this pool group (InvalidGroupMember)`,
      )
    return member
  })
}

/** The chain record, required. */
async function readChainRecord(
  operation: string,
  chain: SolanaChain,
  ref: ParsedPoolGroupRef,
  selector: bigint,
) {
  const address = poolGroupPdas.groupChain(ref.program, ref.group, selector)
  const registry = poolGroupPdas.groupRegistry(ref.program, ref.group)
  const { group, extras } = await readPoolGroup(operation, chain, ref, [address, registry])
  if (!extras[0])
    throw new CCTParamsInvalidError(
      operation,
      'remoteChainSelector',
      `the pool group has no chain record for ${selector}: add it with addPoolGroupChain`,
    )
  const record = decodeOwned('groupChainPolicy', extras[0], address, ref.program)
  const registryInfo = existingRegistry(extras[1], ref.program)
  const next = registryInfo
    ? decodePoolGroupRegistry(
        decodeOwnedData(registryInfo, registry, ref.program),
        registry.toBase58(),
      ).nextMemberIndex
    : 0
  return { group, address, record, data: extras[0].data, registry, nextMemberIndex: next }
}

// ─── set_group_chain_lanes ───────────────────────────────────────────────────────────────────

type ParsedChainLanes = ParsedGroupWrite & {
  selector: bigint
  mode?: PoolGroupLaneMode
  paused?: boolean
  addTokens: PublicKey[]
  removeTokens: PublicKey[]
  addIndices: number[]
  removeIndices: number[]
  bitmap?: { byteOffset: number; bytes: Buffer }
  acknowledgeNonAtomic: boolean
  acknowledged: PoolGroupLaneKey[]
  createLanesPaused: boolean
}

/** An optional boolean param (`undefined` is false). */
function parseFlag(operation: string, param: string, value: unknown): boolean {
  if (value !== undefined && typeof value !== 'boolean')
    throw new CCTParamsInvalidError(operation, param, 'must be a boolean')
  return value === true
}

/** Parses a list of `u32` member indices. */
function parseIndices(operation: string, param: string, value: unknown): number[] {
  if (value === undefined) return []
  if (
    !Array.isArray(value) ||
    value.some((v) => typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > 0xffff_ffff)
  )
    throw new CCTParamsInvalidError(operation, param, 'must be an array of u32 member indices')
  return value.filter((v): v is number => typeof v === 'number')
}

/**
 * Pre-flights indices and a bitmap write against the program's bounds (`apply_subset_updates`):
 * indices below `nextMemberIndex`; `byteOffset + length <= ceil(nextMemberIndex / 8)`; the spare bits
 * of the last member byte clear.
 * @throws {@link CCTParamsInvalidError} otherwise (`InvalidMemberIndex`)
 * @internal
 */
export function checkSubsetBounds(
  operation: string,
  nextMemberIndex: number,
  indices: { param: string; values: readonly number[] }[],
  bitmap?: { byteOffset: number; bytes: Uint8Array },
): void {
  for (const { param, values } of indices)
    for (const v of values)
      if (v >= nextMemberIndex)
        throw new CCTParamsInvalidError(
          operation,
          param,
          `member index ${v} is not below the next member index ${nextMemberIndex} (InvalidMemberIndex)`,
        )
  if (!bitmap) return
  const memberBytes = Math.ceil(nextMemberIndex / 8)
  const end = bitmap.byteOffset + bitmap.bytes.length
  if (end > memberBytes)
    throw new CCTParamsInvalidError(
      operation,
      'bitmapWrite',
      `the write ends at byte ${end}, past the ${memberBytes} byte(s) the ${nextMemberIndex} member index(es) use (InvalidMemberIndex)`,
    )
  if (end === memberBytes && nextMemberIndex % 8 !== 0) {
    const spare = ~((1 << (nextMemberIndex % 8)) - 1) & 0xff
    const last = bitmap.bytes[bitmap.bytes.length - 1]
    if (last !== undefined && (last & spare) !== 0)
      throw new CCTParamsInvalidError(
        operation,
        'bitmapWrite',
        `the last byte sets bits from index ${nextMemberIndex} on, which no member holds yet (InvalidMemberIndex)`,
      )
  }
}

/** The subset bitmap after the program's update (`apply_subset_updates` order). @internal */
export function applySubset(
  bitmap: Buffer,
  write: { byteOffset: number; bytes: Uint8Array } | undefined,
  remove: readonly number[],
  add: readonly number[],
): Buffer {
  let out = Buffer.from(bitmap)
  if (write) {
    const end = write.byteOffset + write.bytes.length
    if (out.length < end) out = Buffer.concat([out, Buffer.alloc(end - out.length)])
    Buffer.from(write.bytes).copy(out, write.byteOffset)
  }
  for (const i of remove) if (out[i >> 3] !== undefined) out[i >> 3]! &= ~(1 << (i & 7)) & 0xff
  for (const i of add) {
    if (out.length <= i >> 3) out = Buffer.concat([out, Buffer.alloc((i >> 3) + 1 - out.length)])
    out[i >> 3]! |= 1 << (i & 7)
  }
  return out
}

/** Whether a record in `mode` with `bitmap` admits `index`. */
const admits = (mode: PoolGroupLaneMode, bitmap: Buffer, index: number) =>
  mode === 'all-members' ||
  (mode === 'subset' && ((bitmap[index >> 3] ?? 0) >> (index & 7)) & 1) === 1

/** Sets a chain record's driven lanes: mode, pause, subset (merged and snapshotted). */
export class SetPoolGroupChainLanes extends PoolGroupWriteOperation<
  SetPoolGroupChainLanesParams,
  ParsedChainLanes
> {
  readonly name = 'setPoolGroupChainLanes'

  /** @throws {@link CCTParamsInvalidError} if a param is invalid */
  protected override prepare(
    params: SolanaGenerateParams<SetPoolGroupChainLanesParams>,
  ): ParsedChainLanes {
    const mode: unknown = params.laneMode
    if (mode !== undefined && !(LANE_MODES as unknown[]).includes(mode))
      throw new CCTParamsInvalidError(
        this.name,
        'laneMode',
        "must be 'off', 'all-members' or 'subset'",
      )
    const paused: unknown = params.drivenLanesPaused
    if (paused !== undefined && typeof paused !== 'boolean')
      throw new CCTParamsInvalidError(this.name, 'drivenLanesPaused', 'must be a boolean')
    const ack: unknown = params.acknowledgeNonAtomicBitmapWrite
    if (ack !== undefined && typeof ack !== 'boolean')
      throw new CCTParamsInvalidError(
        this.name,
        'acknowledgeNonAtomicBitmapWrite',
        'must be a boolean',
      )
    let bitmap: ParsedChainLanes['bitmap']
    if (params.bitmapWrite !== undefined) {
      const { byteOffset, bytes } = params.bitmapWrite
      if (
        !Number.isInteger(byteOffset) ||
        byteOffset < 0 ||
        !(bytes instanceof Uint8Array) ||
        !bytes.length
      )
        throw new CCTParamsInvalidError(
          this.name,
          'bitmapWrite',
          'must be { byteOffset: non-negative integer, bytes: non-empty Uint8Array }',
        )
      bitmap = { byteOffset, bytes: Buffer.from(bytes) }
    }
    return {
      ...parseGroupWrite(this.name, params),
      selector: validateSelector(this.name, 'remoteChainSelector', params.remoteChainSelector),
      ...(mode !== undefined && { mode: params.laneMode }),
      ...(typeof paused === 'boolean' && { paused }),
      addTokens: parseTokenAddresses(this.name, params.addTokens) ?? [],
      removeTokens: parseTokenAddresses(this.name, params.removeTokens) ?? [],
      addIndices: parseIndices(this.name, 'addMemberIndices', params.addMemberIndices),
      removeIndices: parseIndices(this.name, 'removeMemberIndices', params.removeMemberIndices),
      ...(bitmap && { bitmap }),
      acknowledgeNonAtomic: ack === true,
      acknowledged: parseLaneKeys(
        this.name,
        'acknowledgeLiveAdmission',
        params.acknowledgeLiveAdmission,
      ),
      createLanesPaused: parseFlag(this.name, 'createLanesPaused', params.createLanesPaused),
    }
  }

  /** `set_lane_pause` names the pool group second; the other instructions name it first. */
  protected override proposalGroup(ix: TransactionInstruction): PublicKey | undefined {
    return groupOfPausedLaneIx(ix)
  }

  /**
   * `set_group_chain_lanes` with every field merged from the record; a bitmap write larger than one
   * transaction is split over instructions (the earlier ones keep the record's mode and pause, the
   * last carries the final mode, pause and index changes). Lanes it makes live run the lane check
   * as the write leaves them; members it makes materializable on a running chain need
   * `acknowledgeLiveAdmission`, unless `createLanesPaused` creates them paused in the same
   * transaction (S6 review M6). A write that only lifts the driven-lane pause asks it only for
   * members without a lane: their existing lanes are judged by the live check.
   * @throws {@link CCTParamsInvalidError} if `authority` lacks the gate (`CONFIG_ROLE`, `POLICY_ROLE`
   *   or `CONNECTION_ROLE` for lane changes; the owner or `PAUSER_ROLE` / `UNPAUSER_ROLE` for the
   *   pause flag, which a lane writer may set only in the enabling write), a bound is broken, enabling from `'off'` is not
   *   paused (`GroupLanesMustStartPaused`), the chain trusts no remote pool, a split bitmap write on
   *   a running chain is not acknowledged, an admission is not acknowledged, or a guard refuses
   */
  protected async plan(
    chain: SolanaChain,
    parsed: StagedPoolGroupWrite<ParsedChainLanes>,
  ): Promise<PoolGroupWritePlan<object>> {
    const { ref, authority, selector } = parsed
    const { group, address, record, data, registry, nextMemberIndex } = await readChainRecord(
      this.name,
      chain,
      ref,
      selector,
    )
    const before = {
      mode: modeOf(record),
      paused: record.drivenLanesPaused,
      bitmap: bitmapOf(data),
    }
    const mode = parsed.mode ?? before.mode
    const paused = parsed.paused ?? before.paused
    const named = [...parsed.addTokens, ...parsed.removeTokens]
    const members = named.length
      ? await namedMembers(this.name, chain, ref, named, 'addTokens')
      : []
    const indexOf = (m: PublicKey) => members.find((x) => x.mint === m.toBase58())!.memberIndex
    const add = [...parsed.addIndices, ...parsed.addTokens.map(indexOf)]
    const remove = [...parsed.removeIndices, ...parsed.removeTokens.map(indexOf)]
    checkSubsetBounds(
      this.name,
      nextMemberIndex,
      [
        { param: 'addMemberIndices', values: add },
        { param: 'removeMemberIndices', values: remove },
      ],
      parsed.bitmap,
    )
    const lanesChange =
      mode !== before.mode || !!parsed.bitmap || add.length > 0 || remove.length > 0
    // members.rs set_group_chain_lanes: lanes are `policy_gate(CONNECTION)` (EVM
    // `applySubsetTokenUpdates`); the pause flag is the pause roles', which a connection writer
    // sets only in the write that enables the chain (it must start paused)
    const connectionGate = policyRole('CONNECTION_ROLE')
    const connectionWriter = passesGate(group, authority, connectionGate)
    if (lanesChange)
      requireGate(this.name, group, authority, connectionGate, 'set_group_chain_lanes (lanes)')
    const enables = before.mode === 'off' && mode !== 'off'
    if (paused !== before.paused && !(paused && enables && connectionWriter))
      requirePauseGate(
        this.name,
        group,
        authority,
        [before.paused],
        [paused],
        'set_group_chain_lanes (the driven-lane pause flag)',
      )
    if (!connectionWriter && !holdsPauseRole(group, authority))
      requireGate(this.name, group, authority, connectionGate, 'set_group_chain_lanes')
    if (before.mode === 'off' && mode !== 'off' && !paused)
      throw new CCTParamsInvalidError(
        this.name,
        'drivenLanesPaused',
        "enabling a chain from 'off' must pause its driven lanes (GroupLanesMustStartPaused): materialize and check them, then unpause",
      )
    if (
      mode !== 'off' &&
      !decodeSections(record.policy, 0n, selector).connection.remotePools.length
    )
      throw new CCTParamsInvalidError(
        this.name,
        'laneMode',
        `the chain record trusts no remote pool (GroupChainHasNoRemotePools): set its CONNECTION pools first (setPoolGroupChainPolicy)`,
      )
    const after = applySubset(before.bitmap, parsed.bitmap, remove, add)
    const runningAfter = chainRunsDriven({ ...record, drivenLanesPaused: paused })
    // members it makes materializable (or live) on a running chain: their lanes go live with no
    // further write of theirs
    // every flag the admission gate reads, and the acknowledgement, are sealed (S5 review M1)
    const expected = {
      [`groupChain.${selector}.laneMode`]: before.mode,
      [`groupChain.${selector}.drivenLanesPaused`]: before.paused,
      [`groupChain.${selector}.pauses`]: [
        record.groupPaused,
        record.pausedOutbound,
        record.pausedInbound,
      ],
      [`groupChain.${selector}.bitmap`]: before.bitmap.toString('hex'),
      'registry.nextMemberIndex': nextMemberIndex,
      ...sealLanes('acknowledgeLiveAdmission', parsed.acknowledged),
    }
    if (!lanesChange && paused === before.paused)
      return { group: ref.group, items: [], judge: null, expected, extra: {} }
    let admitted: PoolGroupLaneKey[] = []
    let createPaused: PoolGroupLaneKey[] = []
    const opens =
      runningAfter &&
      (!chainRunsDriven(record) ||
        Array.from({ length: nextMemberIndex }, (_, i) => i).some(
          (i) => admits(mode, after, i) && !admits(before.mode, before.bitmap, i),
        ))
    if (opens) {
      const all = await membersByMint(
        this.name,
        chain,
        ref,
        'finding the members this write admits needs it; use an RPC that serves getProgramAccounts',
      )
      // note 45: a member wants the chain under its scope's remote-token source (`member_wants`),
      // not only when its list names it (a uniform entry or a provider serves it too)
      const resolveOf = await sourceResolver(chain, parsed.programStage, ref, group, [
        ...all.values(),
      ])
      const opened = [...all.values()].filter(
        (m) =>
          memberWants(resolveOf(m, selector)) &&
          admits(mode, after, m.memberIndex) &&
          (!chainRunsDriven(record) || !admits(before.mode, before.bitmap, m.memberIndex)),
      )
      const key = (m: PoolGroupMemberAccount) => ({
        tokenAddress: m.mint,
        remoteChainSelector: selector,
      })
      const hasLane = (m: PoolGroupMemberAccount) =>
        m.lanePayers.some((p) => p.remoteChainSelector === selector)
      if (parsed.createLanesPaused) {
        createPaused = opened.filter((m) => !hasLane(m)).map(key)
        admitted = opened.filter(hasLane).map(key)
      } else admitted = opened.map(key)
      // gate 40 finding 2: a pause-only lift admits nobody new (`admits` is unchanged): the lanes
      // that exist go live and the judge runs the live check on them; only a member without a
      // lane needs the acknowledgement (anyone can materialize it live after the lift)
      requireAdmissionAcknowledged(
        this.name,
        lanesChange
          ? admitted
          : opened
              .filter((m) => !hasLane(m) && !createPaused.some((l) => l.tokenAddress === m.mint))
              .map(key),
        parsed.acknowledged,
      )
    }
    if (createPaused.length)
      requirePauseGate(this.name, group, authority, [false, false], [true, true], 'set_lane_pause')
    const client = createPoolGroupProgram(chain, ref.program, parsed.payer)
    const ixOf = (args: {
      mode: PoolGroupLaneMode
      paused: boolean
      bitmapWrite: { byteOffset: number; bytes: Buffer } | null
      remove: number[]
      add: number[]
    }) =>
      client.methods
        .setGroupChainLanes(new BN(selector.toString()), {
          mode: idlMode(args.mode),
          drivenLanesPaused: args.paused,
          bitmapWrite: args.bitmapWrite,
          remove: args.remove,
          add: args.add,
          // b1: the group's own record (a named record is `setPoolGroupPolicyChainLanes`)
          policyId: null,
        })
        .accountsStrict({
          group: ref.group,
          groupChainPolicy: address,
          groupRegistry: registry,
          authority,
          systemProgram: SystemProgram.programId,
          ...eventAccounts(ref.program),
        })
        .instruction()
    // chunks sized by the packer's own measurement of the real transaction (payer, budget,
    // executor, compute budget): the largest byte count whose instruction fits (S5 review M6)
    const chunks = parsed.bitmap
      ? await bitmapChunks(
          this.name,
          parsed,
          parsed.bitmap,
          async (bytes) => [
            {
              tokenAddresses: [],
              instructions: [await ixOf({ mode, paused, bitmapWrite: bytes, remove, add })],
              signerRoles: { [authority.toBase58()]: signerRole(group.owner, authority) },
            },
          ],
          chain,
        )
      : []
    if (chunks.length > 1 && createPaused.length)
      throw new CCTParamsInvalidError(
        this.name,
        'createLanesPaused',
        'the lanes are created in the transaction that admits them, which a split bitmap write is not: admit them with addTokens',
      )
    if (
      chunks.length > 1 &&
      (runningAfter || chainRunsDriven(record)) &&
      !parsed.acknowledgeNonAtomic
    )
      throw new CCTParamsInvalidError(
        this.name,
        'acknowledgeNonAtomicBitmapWrite',
        `the bitmap write takes ${chunks.length} transactions, and the chain's driven lanes run between them: pause them first, or pass acknowledgeNonAtomicBitmapWrite`,
      )
    const ixs: TransactionInstruction[] = []
    for (const [i, c] of chunks.entries())
      if (i < chunks.length - 1)
        ixs.push(
          await ixOf({
            mode: before.mode,
            paused: before.paused,
            bitmapWrite: c,
            remove: [],
            add: [],
          }),
        )
    ixs.push(
      await ixOf({ mode, paused, bitmapWrite: chunks[chunks.length - 1] ?? null, remove, add }),
    )
    // the admission and every lane it opens are one transaction: no slot to materialize unpaused
    const pausedIxs = createPaused.length
      ? [
          ...(
            await pausedLaneInstructions(
              chain,
              ref,
              parsed.payer,
              authority,
              createPaused,
              await materializeProviderPrefix(
                chain,
                parsed.programStage,
                ref.program,
                ref.group,
                group,
              ),
            )
          ).values(),
        ].flat()
      : []
    const signerRoles = { [authority.toBase58()]: signerRole(group.owner, authority) }
    return {
      group: ref.group,
      items: ixs.map((ix, i) => ({
        tokenAddresses:
          i === ixs.length - 1 ? [...new Set(createPaused.map((l) => l.tokenAddress))] : [],
        instructions: i === ixs.length - 1 ? [ix, ...pausedIxs] : [ix],
        signerRoles,
        ...(i === ixs.length - 1 &&
          createPaused.length && { createdPdas: pausedLanePdas(ref.program, createPaused) }),
      })),
      // after the cutover a subset change stops the hand-linked lanes that take CONNECTION from the
      // record and whose member it drops (rule 7): reported as warnings (S9 §4 Minor 7)
      judge: {
        failsClosedSeverity: 'error',
        membership: { acknowledged: [], severity: 'warning' },
      },
      judgeEach: ixs.length > 1,
      expected: { ...expected, ...sealLanes('createLanesPaused', createPaused) },
      goingLive: admitted,
      extra: {},
    }
  }

  /** The record a proposal writes (its last instruction's mode and pause; every index and byte). */
  protected fromInstructions(
    ref: ParsedPoolGroupRef,
    instructions: readonly TransactionInstruction[],
    guardOptions: PoolGroupGuardOptions,
    sealed: Readonly<Record<string, unknown>>,
  ): ParsedChainLanes {
    const decoded = decodeOne(
      this.name,
      instructions,
      ['setGroupChainLanes', 'materializeGroupLanes', 'setLanePause'],
      false,
    )
    const ixs = decoded.filter((d) => d.name === 'setGroupChainLanes')
    const last = ixs[ixs.length - 1]
    if (!last)
      throw new CCTParamsInvalidError(this.name, 'transactions', 'the proposal sets no chain lanes')
    const createLanesPaused = decoded.some((d) => d.name === 'materializeGroupLanes')
    if (createLanesPaused) {
      const created = pausedLanesOf(ref.program, decoded).map(laneId).sort()
      const sealedLanes = unsealLanes(sealed, 'createLanesPaused').map(laneId).sort()
      if (created.join() !== sealedLanes.join())
        throw new CCTParamsInvalidError(
          this.name,
          'transactions',
          'the proposal creates lanes it does not pause both ways, or other lanes than it sealed',
        )
    }
    const rawMode = field(last.data, 'params', 'mode')
    const mode: PoolGroupLaneMode =
      typeof rawMode === 'object' && rawMode !== null && 'allMembers' in rawMode
        ? 'all-members'
        : typeof rawMode === 'object' && rawMode !== null && 'subset' in rawMode
          ? 'subset'
          : 'off'
    const writes = ixs.flatMap((d) => {
      const w = field(d.data, 'params', 'bitmapWrite')
      return w
        ? [
            {
              byteOffset: Number(field(w, 'byteOffset') ?? 0),
              bytes: Buffer.from(byteArrayField(field(w, 'bytes'))),
            },
          ]
        : []
    })
    const bitmap = writes.length
      ? { byteOffset: writes[0]!.byteOffset, bytes: Buffer.concat(writes.map((w) => w.bytes)) }
      : undefined
    const indices = (name: 'add' | 'remove') =>
      ixs.flatMap((d) => {
        const v = field(d.data, 'params', name)
        return Array.isArray(v) ? v.filter((x): x is number => typeof x === 'number') : []
      })
    return {
      ...proposalBase(ref, last.ix.keys[3]!.pubkey, guardOptions),
      selector: bigField(field(last.data, 'remoteChainSelector')) ?? 0n,
      mode,
      paused: field(last.data, 'params', 'drivenLanesPaused') === true,
      addTokens: [],
      removeTokens: [],
      addIndices: indices('add'),
      removeIndices: indices('remove'),
      ...(bitmap && { bitmap }),
      acknowledgeNonAtomic: true,
      // the gate runs again with what the caller acknowledged when the proposal was built
      acknowledged: unsealLanes(sealed, 'acknowledgeLiveAdmission'),
      createLanesPaused,
    }
  }
}

// ─── materialize_group_lanes ─────────────────────────────────────────────────────────────────

type ParsedMaterialize = ParsedGroupWrite & {
  selector: bigint
  mints?: PublicKey[] | { members: PublicKey[] }
  resync: boolean
}

/** Creates the driven lanes the group admits (permissionless), and re-syncs existing ones. */
export class MaterializePoolGroupLanes extends PoolGroupWriteOperation<
  MaterializePoolGroupLanesParams,
  ParsedMaterialize
> {
  readonly name = 'materializePoolGroupLanes'

  /** @throws {@link CCTParamsInvalidError} if a param is invalid */
  protected override prepare(
    params: SolanaGenerateParams<MaterializePoolGroupLanesParams>,
  ): ParsedMaterialize {
    const resync: unknown = params.resync
    if (resync !== undefined && typeof resync !== 'boolean')
      throw new CCTParamsInvalidError(this.name, 'resync', 'must be a boolean')
    const mints = parseTokenAddresses(this.name, params.tokenAddresses)
    return {
      ...parseGroupWrite(this.name, params),
      selector: validateSelector(this.name, 'remoteChainSelector', params.remoteChainSelector),
      ...(mints && { mints }),
      resync: resync === true,
    }
  }

  /** `materialize_group_lanes` names the group first, then the chain record. */
  protected override proposalGroup(ix: TransactionInstruction): PublicKey | undefined {
    return ix.keys[0]?.pubkey
  }

  /**
   * `materialize_group_lanes`, as many lanes per instruction as fit (per lane: `GroupMember`,
   * `ChainConfig`, `ChainConfigV2`). Without `tokenAddresses`, every admitted member that lists the
   * chain and has no lane yet (with `resync`, also driven lanes whose remote token or decimals
   * differ from the member's). A lane created on a running chain is live at once: the lane check
   * runs on it; a refused lane is left out and reported.
   * @throws {@link CCTParamsInvalidError} if a member is not the group's, is not admitted
   *   (`GroupLaneNotEnabled`), does not list the chain (`MemberRemoteTokenMissing`), its payer
   *   entries disagree with its lanes, a re-sync is asked on a running chain (the program defers
   *   it), or every lane is refused
   */
  protected async plan(
    chain: SolanaChain,
    parsed: StagedPoolGroupWrite<ParsedMaterialize>,
  ): Promise<PoolGroupWritePlan<object>> {
    const { ref, selector } = parsed
    const { group, address, record, data, registry } = await readChainRecord(
      this.name,
      chain,
      ref,
      selector,
    )
    // 2h: a binding session freezes materialization (RateLimitBindingInProgress)
    requireNoBindingSession(this.name, group)
    const excluded = new Set((parsed.excludedLanes ?? []).map((l) => l.tokenAddress))
    const named = parsed.mints
    const explicit = Array.isArray(named)
    const members = named
      ? Array.isArray(named)
        ? await namedMembers(this.name, chain, ref, named, 'tokenAddresses')
        : await namedMembers(
            this.name,
            chain,
            ref,
            await mintsOfMembers(chain, ref, named.members),
            'transactions',
          )
      : [
          ...(
            await membersByMint(
              this.name,
              chain,
              ref,
              'listing the members to materialize needs it; pass tokenAddresses, or use an RPC that serves getProgramAccounts',
            )
          ).values(),
        ]
    const states = await readPoolGroupLaneStates(
      chain,
      ref.program,
      members.map((m) => ({ mint: new PublicKey(m.mint), selector })),
    )
    // 2i P-H a11: the group's remote-token source leads the lanes (else MemberList is applied)
    const provider = await materializeProviderPrefix(
      chain,
      parsed.programStage,
      ref.program,
      ref.group,
      group,
    )
    // b1: a member on a named connection policy is admitted by that policy's record on the chain,
    // passed read-only after the provider prefix (`materialize_group_lanes`, 27 §3.4)
    const b1 = stageAtLeast(parsed.programStage, '2i-b1')
    const connectionId = (m: PoolGroupMemberAccount) =>
      b1 ? (m.policyIds[POLICY_TYPE_INDEX.connection] ?? null) : null
    const namedIds = [...new Set(members.flatMap((m) => connectionId(m) ?? []))]
    const namedPolicies = namedIds.map((id) => poolGroupPdas.policy(ref.program, ref.group, id))
    const namedKeys = namedPolicies.map((p) => poolGroupPdas.policyChain(ref.program, p, selector))
    const [namedInfos, namedPolicyInfos] = await Promise.all([
      getMultipleAccountsInfoPaged(chain.connection, namedKeys),
      getMultipleAccountsInfoPaged(chain.connection, namedPolicies),
    ])
    const namedRecords = new Map(
      namedIds.map((id, i) => {
        const info = namedInfos[i]
        const policyInfo = namedPolicyInfos[i]
        return [
          id,
          {
            address: namedKeys[i]!,
            info,
            record: info
              ? decodeOwned('policyChainRecord', info, namedKeys[i]!, ref.program)
              : null,
            // a named scope's ProviderConfig serves only its lanes (`ProviderPrefix.scope`)
            scoped: policyInfo
              ? (decodeOwned('policy', policyInfo, namedPolicies[i]!, ref.program).providerFlags &
                  1) !==
                0
              : false,
          },
        ] as const
      }),
    )
    // the program re-syncs only under driven_lanes_paused (members.rs:630), not under a group pause;
    // b1 (mn-5): of the member's connection source (its named record, else the group record)
    const sourcePaused = (m: PoolGroupMemberAccount) => {
      const id = connectionId(m)
      return id === null
        ? record.drivenLanesPaused
        : !!namedRecords.get(id)?.record?.drivenLanesPaused
    }
    if (parsed.resync && !members.some(sourcePaused))
      throw new CCTParamsInvalidError(
        this.name,
        'resync',
        "a re-sync applies only while the chain's driven lanes are paused (the program skips it silently otherwise): pause them with setPoolGroupChainLanes drivenLanesPaused, then re-sync",
      )
    const admitsOf = (m: PoolGroupMemberAccount): boolean => {
      const id = connectionId(m)
      if (id === null) return poolGroupChainAdmits(record, data, m.memberIndex)
      const named = namedRecords.get(id)
      return policyRecordAdmits(named?.record, named?.info?.data, m.memberIndex)
    }
    const lanes: {
      mint: PublicKey
      member: PoolGroupMemberAccount
      metas: AccountMeta[]
      /** The lane does not exist yet (the program creates it). */
      created: boolean
    }[] = []
    const skipped: { tokenAddress: string; reason: string }[] = []
    // b1: each lane's remote token resolves in its member's connection scope (the group's, or its
    // named policy's); a prefix serves only its own scope's lanes, so instructions go per scope
    const scopeKey = (m: PoolGroupMemberAccount) => {
      const id = connectionId(m)
      return id === null ? 'group' : String(id)
    }
    const prefixes = new Map<string, Awaited<ReturnType<typeof materializeProviderPrefix>>>([
      ['group', provider],
    ])
    for (const id of namedIds)
      prefixes.set(
        String(id),
        await materializeProviderPrefix(chain, parsed.programStage, ref.program, ref.group, group, {
          policy: poolGroupPdas.policy(ref.program, ref.group, id),
          hasConfig: namedRecords.get(id)?.scoped ?? false,
        }),
      )
    const prefixOf = (m: PoolGroupMemberAccount) => prefixes.get(scopeKey(m)) ?? provider
    // note 45: a new lane needs the member to want the chain under its scope's source (its list,
    // its uniform entry, or the provider), as `resolve_remote_token` resolves it
    const resolveOf = await sourceResolver(chain, parsed.programStage, ref, group, members, (m) =>
      connectionId(m),
    )
    members.forEach((m, i) => {
      if (excluded.has(m.mint)) return
      const mint = new PublicKey(m.mint)
      const where = `the driven lane of ${m.mint} toward ${selector}`
      const s = states[i]
      const resolved = resolveOf(m, selector)
      const listed = memberWants(resolved)
      const admitted = admitsOf(m)
      const paid = m.lanePayers.some((p) => p.remoteChainSelector === selector)
      if (!s) {
        // a new lane: admitted, listed, and no payer entry left behind (InvalidGroupMember)
        if (!admitted || !listed) {
          if (!explicit) return
          throw new CCTParamsInvalidError(
            this.name,
            'tokenAddresses',
            !admitted
              ? `${where} is not admitted by the chain record (GroupLaneNotEnabled): admit it with setPoolGroupChainLanes`
              : `${m.mint} has no remote token for chain ${selector} under its remote-token source (MemberRemoteTokenMissing): add it with setPoolGroupMemberRemoteTokens`,
          )
        }
        if (paid) {
          const reason = `${m.mint} records a payer for chain ${selector} but has no lane there: its member account disagrees with its lanes (InvalidGroupMember)`
          // a crank never aborts on one inconsistent member (S5 review m2)
          if (!explicit) {
            skipped.push({ tokenAddress: m.mint, reason })
            return
          }
          throw new CCTParamsInvalidError(this.name, 'tokenAddresses', reason)
        }
      } else {
        if (isUnread(s) || s.kind !== 'driven' || s.ext?.memberIndex !== m.memberIndex) {
          // a hand-made lane keeps precedence: the program leaves it alone
          if (explicit && !parsed.resync)
            chain.logger.warn(
              `${this.name}: ${where} exists and is not this member's driven lane: skipped`,
            )
          return
        }
        if (!parsed.resync || !listed || !sourcePaused(m)) return
        const remote = s.chainConfig.base.remote
        // a provider's answer is known only to the program: its lanes are always re-synced
        if (
          resolved.kind === 'entry' &&
          Buffer.from(remote.tokenAddress.address).equals(resolved.token) &&
          remote.decimals === resolved.decimals
        )
          return
        if (!paid) {
          const reason = `${m.mint} has a driven lane toward ${selector} but records no payer for it (InvalidGroupMember)`
          if (!explicit) {
            skipped.push({ tokenAddress: m.mint, reason })
            return
          }
          throw new CCTParamsInvalidError(this.name, 'tokenAddresses', reason)
        }
      }
      if (!admitted) return
      lanes.push({
        mint,
        member: m,
        metas: [
          ...materializeLaneMetas(ref.program, selector, mint),
          ...prefixOf(m).laneEntry(mint, selector),
        ],
        created: !s,
      })
    })
    // G2: a new driven lane takes RATE_LIMIT from the chain record, which must be bound to the
    // mint's decimals (members.rs:801-813); a crank leaves a mismatched member out with a warning
    const binding = poolGroupRecordView(record).rateLimitDecimals
    // b1 (MJ-3a): a member whose RATE_LIMIT is named is checked at its resync (the named record's
    // binding); every other new lane by the group record, as the program (`policy_refs[RateLimit]`)
    const created = lanes.filter(
      (l) => l.created && !(b1 && l.member.policyIds[POLICY_TYPE_INDEX.rateLimit] != null),
    )
    if (created.length) {
      const stateInfos = await getMultipleAccountsInfoPaged(
        chain.connection,
        created.map((l) => deriveTokenPoolConfigPda(ref.program, l.mint)),
      )
      const refused = new Set<string>()
      created.forEach((l, i) => {
        const info = stateInfos[i]
        const decimals = info?.owner.equals(ref.program) ? poolStateDecimals(info.data) : undefined
        try {
          if (decimals === undefined)
            throw new CCTParamsInvalidError(
              this.name,
              'tokenAddresses',
              `${l.mint.toBase58()} has no pool State under ${ref.program.toBase58()}`,
            )
          requireRateLimitDecimals(
            this.name,
            'tokenAddresses',
            binding,
            l.mint.toBase58(),
            decimals,
            `the pool group's chain record for ${selector}`,
          )
        } catch (err) {
          // unbound refuses every new lane: a crank cannot work around it either
          if (explicit || binding === null || !(err instanceof CCTParamsInvalidError)) throw err
          refused.add(l.mint.toBase58())
          skipped.push({ tokenAddress: l.mint.toBase58(), reason: err.message })
        }
      })
      if (refused.size)
        lanes.splice(0, lanes.length, ...lanes.filter((l) => !refused.has(l.mint.toBase58())))
    }
    const expected = {
      [`groupChain.${selector}.admission`]: [
        modeOf(record),
        record.drivenLanesPaused,
        bitmapOf(data).toString('hex'),
      ],
    }
    // b1 (MJ-3b): a new lane of a member with a named ref is resynced in the same transaction; a
    // member whose records are missing on the chain is left out (its resync would fail the chunk)
    const needsResync = (l: (typeof lanes)[number]) =>
      b1 && l.created && l.member.policyIds.some((id) => id !== null)
    const resyncRecordsOf = new Map(
      lanes
        .filter(needsResync)
        .map((l) => [l.mint.toBase58(), resyncRecordsOfNewLane(ref, selector, l.member.policyIds)]),
    )
    const allRecords = uniqueKeys([...resyncRecordsOf.values()].flat())
    const recordInfos = await getMultipleAccountsInfoPaged(chain.connection, allRecords)
    const missingRecords = new Set(allRecords.filter((_, i) => !recordInfos[i]).map(String))
    const unresyncable: { tokenAddress: string; record: string }[] = []
    for (const [mint, records] of resyncRecordsOf) {
      const gone = records.find((r) => missingRecords.has(r.toBase58()))
      if (!gone) continue
      if (explicit)
        throw new CCTParamsInvalidError(
          this.name,
          'tokenAddresses',
          `the new lane of ${mint} toward ${selector} would follow ${gone.toBase58()}, which does not exist (PolicyRecordMissing): create the record, or reassign the member`,
        )
      unresyncable.push({ tokenAddress: mint, record: gone.toBase58() })
    }
    if (unresyncable.length)
      lanes.splice(
        0,
        lanes.length,
        ...lanes.filter((l) => !unresyncable.some((u) => u.tokenAddress === l.mint.toBase58())),
      )
    const findings: MultiTokenPoolLaneFinding[] = [
      ...skipped.map((x) => ({
        check: 'LANE_UNREADABLE' as const,
        severity: 'warning' as const,
        tokenAddress: x.tokenAddress,
        remoteChainSelector: selector,
        reason: `${x.reason}; left out of the crank`,
      })),
      ...unresyncable.map((u) =>
        staleFinding(
          { tokenAddress: u.tokenAddress, remoteChainSelector: selector },
          `its new lane would follow ${u.record}, which does not exist on this chain (PolicyRecordMissing): left out of the crank until the record is created or the member reassigned`,
        ),
      ),
    ]
    if (!lanes.length)
      return { group: ref.group, items: [], judge: null, expected, extra: {}, findings }
    const client = createPoolGroupProgram(chain, ref.program, parsed.payer)
    const byScope = new Map<string, typeof lanes>()
    for (const l of lanes)
      byScope.set(scopeKey(l.member), [...(byScope.get(scopeKey(l.member)) ?? []), l])
    const items = []
    for (const [scope, scopeLanes] of byScope)
      items.push(
        ...(await fittedItems(
          this.name,
          chain,
          parsed,
          scopeLanes,
          (chunk) =>
            client.methods
              .materializeGroupLanes(new BN(selector.toString()))
              .accountsStrict({
                group: ref.group,
                groupChainPolicy: address,
                groupRegistry: registry,
                authority: parsed.authority,
                systemProgram: SystemProgram.programId,
                ...eventAccounts(ref.program),
              })
              .remainingAccounts([
                ...(prefixes.get(scope) ?? provider).prefix,
                // b1: the named CONNECTION records of the chunk's members on a connection policy
                ...[...new Set(chunk.flatMap((l) => connectionId(l.member) ?? []))].flatMap(
                  (id) => {
                    const named = namedRecords.get(id)
                    return named?.info ? [meta(named.address, false)] : []
                  },
                ),
                ...chunk.flatMap((l) => l.metas),
              ])
              .instruction(),
          {
            signerRoles: { [parsed.authority.toBase58()]: 'payer' },
            tokenAddressesOf: (chunk) => chunk.map((l) => l.mint.toBase58()),
            describe: (l) => `the lane of ${l.mint.toBase58()}`,
            // b1: a new lane of a member with a named ref is stale until resynced: bundled after
            ...(b1 && {
              postludeOf: async (chunk) => {
                // MJ-3c: only new lanes (an existing lane's follow state is not materialize's)
                const named = chunk.filter(needsResync)
                if (!named.length) return []
                return [
                  await resyncInstruction(
                    chain,
                    ref,
                    parsed.payer,
                    selector,
                    named.map((l) => ({
                      key: { tokenAddress: l.mint.toBase58(), remoteChainSelector: selector },
                      mint: l.mint,
                      selector,
                      records: resyncRecordsOf.get(l.mint.toBase58()) ?? [],
                    })),
                  ),
                ]
              },
            }),
          },
        )),
      )
    return {
      group: ref.group,
      items: items.map((item) => ({
        ...item,
        createdPdas: item.tokenAddresses.flatMap((m) => {
          const mint = new PublicKey(m)
          return [
            deriveTokenPoolChainConfigPda(ref.program, selector, mint),
            deriveTokenPoolChainConfigV2Pda(ref.program, selector, mint),
          ]
        }),
      })),
      judge: { failsClosedSeverity: 'error' },
      judgeEach: true,
      // b1: a lane's creation and its resync are judged together, as built and as re-checked
      ...(b1 && { judgeGroups: items.map((i) => i.instructions) }),
      expected,
      extra: {},
      findings,
      // the same write for the lanes left out, with its own options (note 45 decision 3)
      partition: (left, reason) => ({
        operation: 'materializePoolGroupLanes',
        reason,
        inputs: {
          remoteChainSelector: selector,
          tokenAddresses: left.map((l) => l.tokenAddress),
          ...(parsed.resync && { resync: true }),
        },
      }),
    }
  }

  /** The members a proposal materializes (per lane: `GroupMember` first, after 7 accounts). */
  protected fromInstructions(
    ref: ParsedPoolGroupRef,
    instructions: readonly TransactionInstruction[],
    guardOptions: PoolGroupGuardOptions,
  ): ParsedMaterialize {
    // b1: the new lanes' resync (`assign_lane_policies`) follows in the same transaction
    const ixs = decodeOne(
      this.name,
      instructions,
      ['materializeGroupLanes', 'assignLanePolicies'],
      false,
    ).filter((d) => d.name === 'materializeGroupLanes')
    const first = ixs[0]
    if (!first)
      throw new CCTParamsInvalidError(this.name, 'transactions', 'holds no materialize_group_lanes')
    return {
      ...proposalBase(ref, first.ix.keys[3]!.pubkey, guardOptions),
      selector: bigField(field(first.data, 'remoteChainSelector')) ?? 0n,
      mints: {
        members: ixs.flatMap((d) => {
          const { start, stride } = materializeLaneLayout(d.ix)
          return everyLane([d], start, stride)
        }),
      },
      resync: false,
    }
  }
}

/** The mints of `GroupMember` accounts a proposal names. */
async function mintsOfMembers(
  chain: SolanaChain,
  ref: ParsedPoolGroupRef,
  members: readonly PublicKey[],
): Promise<PublicKey[]> {
  const infos = await getMultipleAccountsInfoPaged(chain.connection, [...members])
  return members.map((a, i) => {
    const info = infos[i]
    if (!info?.owner.equals(ref.program))
      throw new CCTParamsInvalidError(
        'materializePoolGroupLanes',
        'transactions',
        `${a.toBase58()} is not a GroupMember`,
      )
    return new PublicKey(decodePoolGroupMember(info.data, a.toBase58()).mint)
  })
}

// ─── close_group_lanes ───────────────────────────────────────────────────────────────────────

type ParsedCloseLanes = ParsedGroupWrite & {
  selector: bigint
  mints?: PublicKey[] | { members: PublicKey[] }
  confirmInFlightDrained: PoolGroupLaneKey[]
  confirmRemoteOutboundStopped: PoolGroupLaneKey[]
  asGroupRole: boolean
}

/**
 * A landed close's `byGroupRole` (review m3): whether any `GroupLaneClosed` of the group says a
 * role closed it; no event: the prediction stands.
 * @internal
 */
export function closeLanesOutcome(
  events: readonly PoolGroupEvent[],
  group: PublicKey,
): { extra?: { byGroupRole: boolean } } {
  const closed = events.filter(
    (e): e is Extract<PoolGroupEvent, { name: 'GroupLaneClosed' }> =>
      e.name === 'GroupLaneClosed' && e.data.group.equals(group),
  )
  return closed.length ? { extra: { byGroupRole: closed.some((e) => e.data.byGroupRole) } } : {}
}

/** Closes driven lanes the group no longer admits or the member no longer lists (permissionless). */
export class ClosePoolGroupLanes extends PoolGroupWriteOperation<
  ClosePoolGroupLanesParams,
  ParsedCloseLanes,
  ClosePoolGroupLanesResult
> {
  readonly name = 'closePoolGroupLanes'

  /** @throws {@link CCTParamsInvalidError} if a param is invalid */
  protected override prepare(
    params: SolanaGenerateParams<ClosePoolGroupLanesParams>,
  ): ParsedCloseLanes {
    const mints = parseTokenAddresses(this.name, params.tokenAddresses)
    const asGroupRole: unknown = params.asGroupRole
    if (asGroupRole !== undefined && typeof asGroupRole !== 'boolean')
      throw new CCTParamsInvalidError(this.name, 'asGroupRole', 'must be a boolean')
    // a role closes lanes the group still runs: never by default, only the ones named
    if (asGroupRole && !mints?.length)
      throw new CCTParamsInvalidError(
        this.name,
        'tokenAddresses',
        'a group role closing lanes the group still admits names each one',
      )
    return {
      ...parseGroupWrite(this.name, params),
      selector: validateSelector(this.name, 'remoteChainSelector', params.remoteChainSelector),
      ...(mints && { mints }),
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
      asGroupRole: asGroupRole === true,
    }
  }

  /**
   * `close_group_lanes`, as many lanes per instruction as fit: the named records the lanes
   * reference, the group owner's wallet, then per lane its member, `ChainConfig`, `ChainConfigV2`,
   * FTF override, payer and the member's rent receiver. Without `tokenAddresses`, every closable
   * driven lane of the chain (`getProgramAccounts`).
   * 2h group 3 (G11): with `asGroupRole`, a `CONFIG` / `TOKEN_MANAGER` / `CONNECTION` holder also
   * closes lanes the group still admits, under any pause; without it, the member's opt-out of a lane
   * the chain still admits is refused while the group pauses it (`LanePausedByGroup`). The refusal
   * is conservative: the program lets a role holder close such a lane without the flag too (the
   * role path is the signer's, not an argument), but the SDK asks a role holder to say so with
   * `asGroupRole`, so an opt-out is never mistaken for a role's close (S9b review m3). A signed
   * result's `byGroupRole` is what landed (`GroupLaneClosed.byGroupRole`), not the input flag.
   * @throws {@link CCTParamsInvalidError} if a lane is not a driven lane of the group, is still
   *   enabled (`GroupLaneStillEnabled`, without `asGroupRole`), is an opt-out under the group's
   *   pause (`LanePausedByGroup`), has no payer entry, is not paused outbound and confirmed
   *   drained, `asGroupRole` is passed without the role, or every lane is refused
   */
  protected async plan(
    chain: SolanaChain,
    parsed: StagedPoolGroupWrite<ParsedCloseLanes>,
  ): Promise<PoolGroupWritePlan<ClosePoolGroupLanesResult>> {
    const { ref, selector } = parsed
    const { group, record, data } = await readChainRecord(this.name, chain, ref, selector)
    if (parsed.asGroupRole)
      requireGate(
        this.name,
        group,
        parsed.authority,
        { kind: 'token', needed: { any: roleBit('CONNECTION_ROLE') } },
        'close_group_lanes as a group role',
      )
    const excluded = new Set((parsed.excludedLanes ?? []).map((l) => l.tokenAddress))
    const named = parsed.mints
    const explicit = !!named
    const mints = named
      ? Array.isArray(named)
        ? named
        : await mintsOfMembers(chain, ref, named.members)
      : (
          await listPoolGroupLaneRequests(
            this.name,
            chain,
            { program: ref.program, group: ref.group, selector, kind: 'driven' },
            {
              fix: 'listing the lanes to close needs it; pass tokenAddresses, or use an RPC that serves getProgramAccounts',
            },
          )
        ).map((r) => r.mint)
    const members = await namedMembers(this.name, chain, ref, mints, 'tokenAddresses')
    const states = await readPoolGroupLaneStates(
      chain,
      ref.program,
      mints.map((mint) => ({ mint, selector })),
    )
    // b1 (review 35-phase2 MJ-2): a lane that follows its member's CONNECTION is admitted by the
    // member's named record (`member_source`), not the group record; a missing record admits none
    const b1 = stageAtLeast(parsed.programStage, '2i-b1')
    const namedIdOf = (
      m: PoolGroupMemberAccount,
      s: PoolGroupLaneState | Unread | null | undefined,
    ) => {
      const id = m.policyIds[POLICY_TYPE_INDEX.connection] ?? null
      return b1 && id !== null && s && !isUnread(s) && s.ext && followsMember(s.ext, 'connection')
        ? id
        : null
    }
    const namedIds = [...new Set(members.flatMap((m, i) => namedIdOf(m, states[i]) ?? []))]
    const namedKeys = namedIds.map((id) =>
      poolGroupPdas.policyChain(
        ref.program,
        poolGroupPdas.policy(ref.program, ref.group, id),
        selector,
      ),
    )
    const namedInfos = await getMultipleAccountsInfoPaged(chain.connection, namedKeys)
    const namedAdmits = new Map(
      namedIds.map((id, i) => {
        const info = namedInfos[i]
        return [
          id,
          (index: number) =>
            policyRecordAdmits(
              info ? decodeOwned('policyChainRecord', info, namedKeys[i]!, ref.program) : null,
              info?.data,
              index,
            ),
        ] as const
      }),
    )
    // note 45: `close_group_lanes` judges the member under the lane's scope source
    // (`member_wants_in_place`), so a lane a uniform entry or a provider serves is still enabled
    const resolveOf = await sourceResolver(chain, parsed.programStage, ref, group, members, (m) =>
      namedIdOf(m, states[members.indexOf(m)]),
    )
    const lanes: { entry: CloseLaneEntry; state: PoolGroupLaneState }[] = []
    // 2i P-G a1: a paused opt-out waits for the owner's exit notice (checked after the loop)
    const paused: {
      m: (typeof members)[number]
      s: PoolGroupLaneState
      where: string
      pause: string
    }[] = []
    members.forEach((m, i) => {
      if (excluded.has(m.mint)) return
      const where = `the driven lane of ${m.mint} toward ${selector}`
      const s = states[i]
      if (!s || isUnread(s) || s.kind !== 'driven' || s.ext?.memberIndex !== m.memberIndex) {
        if (!explicit) return
        throw new CCTParamsInvalidError(
          this.name,
          'tokenAddresses',
          `${where} is not a driven lane of this member (NotGroupDrivenLane)${s && isUnread(s) ? `: ${s.reason}` : ''}`,
        )
      }
      const namedId = namedIdOf(m, s)
      const admitted =
        namedId === null
          ? poolGroupChainAdmits(record, data, m.memberIndex)
          : (namedAdmits.get(namedId)?.(m.memberIndex) ?? false)
      const enabled = admitted && memberWants(resolveOf(m, selector, namedId))
      if (enabled && !parsed.asGroupRole) {
        if (!explicit) return
        throw new CCTParamsInvalidError(
          this.name,
          'tokenAddresses',
          `${where} is still enabled (GroupLaneStillEnabled): the chain record must stop admitting it, or the member drop the chain; or a CONFIG_ROLE, TOKEN_MANAGER_ROLE or CONNECTION_ROLE holder closes it with asGroupRole`,
        )
      }
      // G11 (members.rs:1131-1176): the opt-out of a lane the chain still admits honours the
      // group's pauses (the record's group or chain pause, or the lane's; on 2i also the group's
      // token pause, P-G m5)
      const pause = optOutPause(record, s.ext, s.token?.pause, parsed.programStage, ref.group)
      if (admitted && !parsed.asGroupRole && pause) {
        paused.push({ m, s, where, pause })
        return
      }
      lanes.push({ entry: closeLaneEntry(this.name, ref.program, m, s), state: s })
    })
    if (paused.length) {
      const exits = await readPausedExits(
        chain,
        parsed.programStage,
        ref.program,
        ref.group,
        paused.map((p) => new PublicKey(p.m.mint)),
      )
      for (const { m, s, where, pause } of paused)
        try {
          requirePausedExit(
            this.name,
            'tokenAddresses',
            `${where} (still admitted)`,
            pause,
            m.mint,
            exits,
          )
          lanes.push({ entry: closeLaneEntry(this.name, ref.program, m, s), state: s })
        } catch (err) {
          // a crank leaves a lane the program would refuse; a named lane is refused
          if (explicit || !(err instanceof CCTParamsInvalidError)) throw err
        }
    }
    requireDrained(
      this.name,
      lanes.map((l) => ({ key: l.entry.key, state: l.state })),
      parsed.confirmInFlightDrained,
      parsed.confirmRemoteOutboundStopped,
    )
    // the pauses the drain gate reads, and the confirmation, are sealed (S5 review M1)
    const expected = {
      [`groupChain.${selector}.admission`]: [modeOf(record), bitmapOf(data).toString('hex')],
      [`groupChain.${selector}.pauses`]: [
        record.groupPaused,
        record.drivenLanesPaused,
        record.pausedOutbound,
        record.pausedInbound,
      ],
      [`lanes.${selector}.closing`]: lanes.map((l) => laneId(l.entry.key)),
      [`lanes.${selector}.pauses`]: lanes.map((l) => [
        laneId(l.entry.key),
        !!l.state.ext?.pausedOutbound,
        !!l.state.ext?.pausedInbound,
      ]),
      ...sealLanes('confirmInFlightDrained', parsed.confirmInFlightDrained),
      ...sealLanes('confirmRemoteOutboundStopped', parsed.confirmRemoteOutboundStopped),
    }
    const extra = { byGroupRole: parsed.asGroupRole }
    if (!lanes.length) return { group: ref.group, items: [], judge: null, expected, extra }
    // b1 (FR3.3 "resync before closing"): a stale lane is resynced first, in the same transaction,
    // so a role's or a crank's close is not refused (`LaneAssignmentStale`, or off home under a
    // notice); a lane no resync can fix is left to the token owner's or the group owner's close
    const resyncs = new Map<string, TransactionInstruction>()
    const staleFindings: MultiTokenPoolLaneFinding[] = []
    if (stageAtLeast(parsed.programStage, '2i-b1'))
      for (const { entry, state } of lanes) {
        const ext = state.ext
        const slot = state.token?.slot
        if (!ext || !poolGroupLaneStale(ext, slot)) continue
        const member = members.find((m) => m.mint === entry.mint.toBase58())
        if (!member) continue
        const { lanes: ok, unresyncable } = await memberResyncLanes(
          chain,
          ref,
          [selector],
          [{ mint: entry.mint, policyIds: member.policyIds }],
        )
        if (ok[0]) {
          resyncs.set(
            entry.mint.toBase58(),
            await resyncInstruction(chain, ref, parsed.payer, selector, [ok[0]]),
          )
          // MJ-1: the close reads the lane after its resync: every record it then references
          // (`release_lane_references` / `require_records_passed`) goes with the close
          entry.refs = [...new Set([...entry.refs, ...ok[0].records.map((r) => r.toBase58())])]
        }
        for (const u of unresyncable)
          staleFindings.push({
            check: 'LANE_ASSIGNMENT_STALE',
            severity: 'warning',
            tokenAddress: u.lane.tokenAddress,
            remoteChainSelector: u.lane.remoteChainSelector,
            reason: `${u.reason}; only the token owner's signed close or the group owner's passes it`,
          })
      }
    const items = await fittedItems(
      this.name,
      chain,
      parsed,
      lanes.map((l) => l.entry),
      async (chunk) =>
        (
          await closeLanesInstructions(
            chain,
            ref,
            parsed.payer,
            parsed.authority,
            group.owner,
            chunk,
            parsed.programStage,
          )
        )[0]!,
      {
        signerRoles: {
          [parsed.authority.toBase58()]: parsed.asGroupRole ? 'pool-group-role' : 'payer',
        },
        tokenAddressesOf: (chunk) => chunk.map((l) => l.mint.toBase58()),
        describe: (l) => `the lane of ${l.mint.toBase58()}`,
        ...(resyncs.size && {
          preludeOf: (chunk: CloseLaneEntry[]) =>
            chunk.flatMap((l) => resyncs.get(l.mint.toBase58()) ?? []),
        }),
      },
    )
    return {
      group: ref.group,
      items,
      ...(staleFindings.length && { findings: staleFindings }),
      judge: { failsClosedSeverity: 'error', drainConfirmed: lanes.map((l) => l.entry.key) },
      judgeEach: true,
      // b1: a resync and its close are judged together, as built and as re-checked
      ...(resyncs.size && { judgeGroups: items.map((i) => i.instructions) }),
      expected: { ...expected, ...(parsed.asGroupRole && { 'close.asGroupRole': true }) },
      expectedEvents: ['GroupLaneClosed'],
      extra,
      // review m3: what landed, from the events (a role path on any lane)
      outcomes: (events) => closeLanesOutcome(events, ref.group),
      // the same write for the lanes left out, with its confirmations (note 45 decision 3)
      partition: (left, reason) => {
        const isLeft = (l: PoolGroupLaneKey) =>
          left.some(
            (k) =>
              k.tokenAddress === l.tokenAddress && k.remoteChainSelector === l.remoteChainSelector,
          )
        const drained = parsed.confirmInFlightDrained.filter(isLeft)
        const stopped = parsed.confirmRemoteOutboundStopped.filter(isLeft)
        return {
          operation: 'closePoolGroupLanes',
          reason,
          inputs: {
            remoteChainSelector: selector,
            tokenAddresses: left.map((l) => l.tokenAddress),
            ...(drained.length && { confirmInFlightDrained: drained }),
            ...(stopped.length && { confirmRemoteOutboundStopped: stopped }),
            ...(parsed.asGroupRole && { asGroupRole: true }),
          },
        }
      },
    }
  }

  /** The lanes a proposal closes (after 7 accounts, the records and the owner's wallet). */
  protected fromInstructions(
    ref: ParsedPoolGroupRef,
    instructions: readonly TransactionInstruction[],
    guardOptions: PoolGroupGuardOptions,
    sealed: Readonly<Record<string, unknown>>,
  ): ParsedCloseLanes {
    // b1: a stale lane's resync (`assign_lane_policies`) precedes its close in the same transaction
    const ixs = decodeOne(
      this.name,
      instructions,
      ['closeGroupLanes', 'assignLanePolicies'],
      false,
    ).filter((d) => d.name === 'closeGroupLanes')
    const first = ixs[0]
    if (!first)
      throw new CCTParamsInvalidError(this.name, 'transactions', 'holds no close_group_lanes')
    const members = ixs.flatMap((d) => {
      const records = Number(bigField(field(d.data, 'params', 'recordCount')) ?? 0)
      // 2i: the read-only zone after the wallet (ProviderConfig, States, notices) ends at the
      // first lane's writable GroupMember
      let start = 7 + records + 1
      while (d.ix.keys[start] && !d.ix.keys[start]!.isWritable) start++
      return everyLane([d], start, 6)
    })
    return {
      ...proposalBase(ref, first.ix.keys[3]!.pubkey, guardOptions),
      selector: bigField(field(first.data, 'remoteChainSelector')) ?? 0n,
      mints: { members },
      confirmInFlightDrained: unsealLanes(sealed, 'confirmInFlightDrained'),
      confirmRemoteOutboundStopped: unsealLanes(sealed, 'confirmRemoteOutboundStopped'),
      asGroupRole: sealed['close.asGroupRole'] === true,
    }
  }
}

/** The driven-lane ops, by name: the snapshot check runs their re-checks. @internal */
export const POOL_GROUP_DRIVEN_LANE_OPERATIONS = {
  setPoolGroupChainLanes: new SetPoolGroupChainLanes(),
  materializePoolGroupLanes: new MaterializePoolGroupLanes(),
  closePoolGroupLanes: new ClosePoolGroupLanes(),
} as const

/**
 * The group pause an opt-out close of a still-admitted lane honours (G11, `members.rs`): the
 * record's group or chain pause, the lane's, and on 2i the group's token pause of the lane's mint
 * (P-G m5); `null` when none holds it.
 * @internal
 */
export function optOutPause(
  record: { groupPaused: boolean; pausedOutbound: boolean; pausedInbound: boolean },
  lane: { pausedOutbound: boolean; pausedInbound: boolean },
  token: PoolGroupTokenPause | null | undefined,
  stage: PoolGroupProgramStage,
  group: PublicKey,
): string | null {
  if (record.groupPaused) return 'the group pause'
  if (record.pausedOutbound || record.pausedInbound) return "the chain's pause"
  if (lane.pausedOutbound || lane.pausedInbound) return "the lane's pause"
  return stageAtLeast(stage, '2i') &&
    token?.group === group.toBase58() &&
    (token.outbound || token.inbound)
    ? 'the token pause'
    : null
}

/**
 * The records a fresh driven lane's resync passes: every type of a new lane reads the group default
 * (it follows its member), so the member's named records on the chain. @internal
 */
function resyncRecordsOfNewLane(
  ref: Pick<ParsedPoolGroupRef, 'program' | 'group'>,
  selector: bigint,
  policyIds: readonly (number | null)[],
): PublicKey[] {
  return uniqueKeys(
    policyIds.flatMap((id) =>
      id === null
        ? []
        : [
            poolGroupPdas.policyChain(
              ref.program,
              poolGroupPdas.policy(ref.program, ref.group, id),
              selector,
            ),
          ],
    ),
  )
}

/**
 * `resolve_member_remote_token` for each member under its scope's remote-token source (note 45):
 * the group's source, or (b1) the named connection policy `scopeId` names. Sources are read once.
 * @internal
 */
async function sourceResolver(
  chain: SolanaChain,
  stage: PoolGroupProgramStage,
  ref: ParsedPoolGroupRef,
  group: Parameters<typeof memberSourceReader>[4],
  members: readonly PoolGroupMemberAccount[],
  scopeId: (m: PoolGroupMemberAccount) => number | null = () => null,
): Promise<
  (m: PoolGroupMemberAccount, selector: bigint, id?: number | null) => MemberRemoteTokenResolution
> {
  const scopeOf = (id: number | null) =>
    id === null ? undefined : poolGroupPdas.policy(ref.program, ref.group, id)
  const sourceOf = await memberSourceReader(
    chain,
    stage,
    ref.program,
    ref.group,
    group,
    members.flatMap((m) => scopeOf(scopeId(m)) ?? []),
  )
  return (m, selector, id) =>
    memberResolution(m, selector, sourceOf(scopeOf(id === undefined ? scopeId(m) : id)))
}
