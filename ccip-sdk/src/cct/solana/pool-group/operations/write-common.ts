/**
 * Helpers every pool-group write op shares: instruction accounts, proposal decoding for the
 * snapshot re-checks, the owner and membership gates and the parsed write base.
 *
 * @packageDocumentation
 */

import { BN } from '@coral-xyz/anchor'
import { ASSOCIATED_TOKEN_PROGRAM_ID } from '@solana/spl-token'
import {
  type AccountMeta,
  type TransactionInstruction,
  PublicKey,
  SystemProgram,
} from '@solana/web3.js'

import type { LaneRecordType } from '../../../../chain.ts'
import type { SolanaChain } from '../../../../solana/index.ts'
import {
  anchorLogError,
  customInstructionErrorCode,
  getMultipleAccountsInfoPaged,
} from '../../../../solana/utils.ts'
import { CCTParamsInvalidError } from '../../../errors.ts'
import type { SolanaGenerateParams } from '../../operation.ts'
import { deriveEventAuthorityPda, deriveTokenPoolConfigPda } from '../../programs/token-pool.ts'
import { parsePublicKey } from '../../validate.ts'
import {
  type GroupAccount,
  type PoolGroupStateTail,
  poolGroupPdas,
  poolGroupsCoder,
  poolStateAllowListLen,
  readStateGroupTail,
  uniqueKeys,
} from '../accounts.ts'
import { toBigInt } from '../decode.ts'
import { ccvSyncFollowUp, lanesByChain } from '../follow-ups.ts'
import { isUnread } from '../lane.ts'
import { isMintCcvFailureCode } from '../mint-ccv.ts'
import { type PoolGroupPackItem, oneTransactionChecks } from '../packer.ts'
import { poolGroupProgramError } from '../program-errors.ts'
import type { PoolGroupProgramStage, createPoolGroupProgram } from '../program.ts'
import { type PoolState, poolState } from '../remote-lane.ts'
import { type RoleGrantsByHolder, attachRoleGrants } from '../role-grants.ts'
import {
  type GroupRoleFacts,
  decodeRoleTable,
  isMigrated,
  passesGate,
  requireGate,
} from '../roles.ts'
import type { PoolGroupLaneKey } from '../types.ts'
import {
  type ParsedPoolGroupWrite,
  type StagedPoolGroupWrite,
  parseWriteBase,
} from '../write-operation.ts'
import type {
  PoolGroupFollowUp,
  PoolGroupGuardOptions,
  PoolGroupUnsignedResult,
  PoolGroupWriteParams,
} from '../write-types.ts'
import {
  type ParsedPoolGroupRef,
  decodeOwnedData,
  isViewRefusal,
  parsePoolGroupRef,
  withAllRoleGrants,
} from './common.ts'

/** The accounts every `#[event_cpi]` instruction ends with. @internal */
export const eventAccounts = (program: PublicKey) => ({
  eventAuthority: deriveEventAuthorityPda(program),
  program,
})

/** A field of a decoded instruction's data, as `unknown`. @internal */
export const field = (o: unknown, ...path: string[]): unknown =>
  path.reduce<unknown>(
    (v, k) => (typeof v === 'object' && v !== null ? Reflect.get(v, k) : undefined),
    o,
  )

/** A decoded integer field (`BN` or number), or `undefined`. @internal */
export function bigField(v: unknown): bigint | undefined {
  if (BN.isBN(v)) return BigInt(v.toString())
  if (typeof v === 'number') return BigInt(v)
  return undefined
}

/** A decoded `PublicKey` field. @internal */
export function keyField(operation: string, o: unknown, ...path: string[]): PublicKey {
  const v = field(o, ...path)
  if (!(v instanceof PublicKey))
    throw new CCTParamsInvalidError(
      operation,
      'transactions',
      `the instruction has no ${path.join('.')}`,
    )
  return v
}

/**
 * A proposal's pool-program instructions, decoded; each must be one of `names`.
 * @throws {@link CCTParamsInvalidError} if the proposal holds anything else
 * @internal
 */
export function decodeOne(
  operation: string,
  instructions: readonly TransactionInstruction[],
  names: readonly string[],
  single = true,
): { name: string; data: unknown; ix: TransactionInstruction }[] {
  if (!instructions.length || (single && instructions.length !== 1))
    throw new CCTParamsInvalidError(
      operation,
      'transactions',
      `must hold ${single ? 'exactly one' : 'at least one'} pool-program instruction of this op`,
    )
  return instructions.map((ix, i) => {
    const decoded = poolGroupsCoder.instruction.decode(Buffer.from(ix.data))
    if (!decoded || !names.includes(decoded.name))
      throw new CCTParamsInvalidError(
        operation,
        `transactions.instructions[${i}]`,
        `is not one of ${names.join(', ')}: pass this op's proposal`,
      )
    return { name: decoded.name, data: decoded.data, ix }
  })
}

/**
 * The pool group owner check of grants, settings and the owner lifecycle (`GroupOwnerOnly`: the
 * owner of a migrated group).
 * @throws {@link CCTParamsInvalidError} (param `authority`) otherwise
 * @internal
 */
export function requireOwner(
  operation: string,
  group: GroupRoleFacts,
  authority: PublicKey,
  ix: string,
): void {
  requireGate(operation, group, authority, { kind: 'owner' }, ix)
}

/** The group chain records of every chain, in `chain_selectors` order, writable. @internal */
export function chainRecordMetas(
  program: PublicKey,
  group: PublicKey,
  selectors: readonly BN[],
): AccountMeta[] {
  return selectors.map((s) => ({
    pubkey: poolGroupPdas.groupChain(program, group, toBigInt(s)),
    isSigner: false,
    isWritable: true,
  }))
}

/** The CCV notice in force at `now`: a pending decrease applies once its time has come. @internal */
export function minCCVActivationDelayOf(
  group: {
    minCcvActivationDelay: { toString(): string }
    pendingMinCcvActivationDelay: { toString(): string }
    pendingMinCcvActivationDelayAt: { toString(): string }
  },
  now: bigint,
): bigint {
  const pendingAt = toBigInt(group.pendingMinCcvActivationDelayAt)
  return pendingAt !== 0n && now >= pendingAt
    ? toBigInt(group.pendingMinCcvActivationDelay)
    : toBigInt(group.minCcvActivationDelay)
}

/** A write on an existing pool group, parsed. @internal */
export type ParsedGroupWrite = ParsedPoolGroupWrite & { ref: ParsedPoolGroupRef }

/** Parses the ref and the shared write fields. @internal */
export function parseGroupWrite(
  operation: string,
  params: SolanaGenerateParams<PoolGroupWriteParams>,
): ParsedGroupWrite {
  const ref = parsePoolGroupRef(operation, params)
  return { ...parseWriteBase(operation, ref.program, params), ref }
}

/** A ref for a proposal's group, from the check's ref. @internal */
export const proposalBase = (
  ref: ParsedPoolGroupRef,
  authority: PublicKey,
  guardOptions: PoolGroupGuardOptions,
): ParsedGroupWrite => ({ payer: authority, authority, program: ref.program, guardOptions, ref })

/** The role a pool-group signer acts in, for `requiredSigners`. @internal */
export const signerRole = (
  owner: PublicKey,
  authority: PublicKey,
): 'pool-group-owner' | 'pool-group-role' =>
  owner.equals(authority) ? 'pool-group-owner' : 'pool-group-role'

/** `PolicyType` as the IDL enum value. @internal */
export function idlPolicyType(type: LaneRecordType) {
  switch (type) {
    case 'connection':
      return { connection: {} }
    case 'fee':
      return { fee: {} }
    case 'rateLimit':
      return { rateLimit: {} }
    case 'security':
      return { security: {} }
    case 'remotePool':
      return { remotePool: {} }
    case 'destOverhead':
      return { destOverhead: {} }
  }
}

/**
 * Refuses a version-1 (2a-2g) record: every 2h writer but the pauses refuses it
 * (`RecordNotMigrated`).
 * @throws {@link CCTParamsInvalidError} naming `migratePoolGroupRecords`
 * @internal
 */
export function requireRecordMigrated(
  operation: string,
  record: { version: number },
  what: string,
): void {
  if (record.version < 2)
    throw new CCTParamsInvalidError(
      operation,
      'remoteChainSelector',
      `${what} is at version ${record.version} (RecordNotMigrated): run migratePoolGroupRecords (permissionless) for it first`,
    )
}

export { uniqueKeys } from '../accounts.ts'

/**
 * Reads chain records (`GroupChainPolicy` / `PolicyChainRecord`) and refuses one that is missing
 * or not migrated ({@link requireRecordMigrated}): the 2i stampers (`init_lane_ftf_buckets`,
 * `stamp_lane_rate_limits`) load each source record with `require_migrated`, so a 2g-era group
 * runs `migrate_records` first.
 * @throws {@link CCTParamsInvalidError} naming the record and `migratePoolGroupRecords`
 * @internal
 */
export async function requireMigratedRecords(
  operation: string,
  chain: SolanaChain,
  program: PublicKey,
  records: readonly PublicKey[],
): Promise<void> {
  const keys = uniqueKeys(records)
  const infos = await getMultipleAccountsInfoPaged(chain.connection, keys)
  keys.forEach((key, i) => {
    const info = infos[i]
    if (!info)
      throw new CCTParamsInvalidError(
        operation,
        'remoteChainSelector',
        `the chain record ${key.toBase58()} does not exist`,
      )
    const data = decodeOwnedData(info, key, program)
    requireRecordMigrated(
      operation,
      { version: data[8] ?? 0 },
      `the chain record ${key.toBase58()}`,
    )
  })
}

/**
 * Splits entries into instructions of as many entries as one transaction fits, each built by
 * `build`; every instruction is one item (judged alone: the entries are disjoint). Greedy by bytes,
 * locks, trace and heap; then each instruction is simulated, and one that runs out of compute, heap
 * or trace is split in halves and rebuilt (S3b M6), since a built instruction cannot be split.
 * @param simulate - `false` for an instruction whose simulation needs an earlier transaction landed.
 * @throws {@link CCTParamsInvalidError} (param `budget`) if one entry does not fit a transaction
 * @internal
 */
export async function fittedItems<E>(
  operation: string,
  chain: SolanaChain,
  parsed: ParsedPoolGroupWrite & { signerGrants?: RoleGrantsByHolder },
  entries: readonly E[],
  build: (chunk: E[]) => Promise<TransactionInstruction>,
  {
    signerRoles,
    tokenAddressesOf = () => [],
    describe,
    simulate = true,
    checks: injected,
    preludeOf,
    postludeOf,
    splitPrelude,
    keptPreludeOf,
    admits,
    cpisOf,
    createdPdasOf,
    computeExtraOf,
    simulatedPrelude,
    shorter,
    landsAfter,
  }: {
    /** The signers' roles of every item. */
    signerRoles?: PoolGroupPackItem['signerRoles']
    /** The mints an item's entries touch. */
    tokenAddressesOf?: (chunk: E[]) => string[]
    /** An entry, for the error when one does not fit alone. */
    describe: (entry: E) => string
    /** Whether to size by simulation too; defaults to `true`. */
    simulate?: boolean
    /** The one-transaction checks (tests inject them); defaults to {@link oneTransactionChecks}. */
    checks?: Omit<Awaited<ReturnType<typeof oneTransactionChecks>>, 'why'> &
      Partial<Pick<Awaited<ReturnType<typeof oneTransactionChecks>>, 'why'>>
    /**
     * Instructions a chunk's transaction carries before its own (fee vault creations): counted when
     * the chunk is fitted, so the item with them still fits one transaction.
     */
    preludeOf?: (chunk: E[]) => TransactionInstruction[]
    /**
     * Instructions a chunk's transaction carries after its own, in the same transaction (the
     * inline bucket writes of an assignment that moves RATE_LIMIT inline): counted when fitted.
     */
    postludeOf?: (chunk: E[]) => Promise<TransactionInstruction[]>
    /**
     * Entries whose prelude may go in a transaction of its own, before, when the entry does not
     * fit one transaction with it (idempotent account creations, e.g. a leave's recipient token
     * accounts under Squads): the prelude items come first.
     */
    splitPrelude?: (entry: E) => boolean
    /**
     * The part of a split entry's prelude that stays in its own transaction (`withdrawFirst`'s
     * withdrawals: nothing may dust the vault in between); only the rest goes first (S9b review m5).
     */
    keptPreludeOf?: (entry: E) => TransactionInstruction[]
    /**
     * Whether one instruction may carry `chunk` besides its fit (a program cap on the entries of one
     * instruction, e.g. at most `MAX_EXIT_NOTICES` exit notices): a chunk it refuses is closed.
     */
    admits?: (chunk: E[]) => boolean
    /**
     * The inner instructions (CPIs) of instructions an item carries, for its instruction trace (a
     * leave's recipient token-account creations and sweeps, gate 40 round 2): without it only the
     * top-level instructions count.
     */
    cpisOf?: (instructions: readonly TransactionInstruction[]) => number
    /**
     * The PDAs a chunk's instruction creates (1 trace entry each, 3 when pre-funded), counted when
     * the chunk is fitted (review G2-3: a join's member PDAs).
     */
    createdPdasOf?: (chunk: E[]) => PublicKey[]
    /**
     * The CU a chunk working on state an earlier item of the write grows needs beyond its
     * simulation (which ran on the smaller state); `undefined` for none.
     */
    computeExtraOf?: (chunk: E[]) => number | undefined
    /**
     * Which instructions of a moved prelude an item's simulation runs first (default: all): a
     * leave needs only the recipient accounts its moving sweeps pay, and all of them would overflow
     * the simulated transaction's trace (gate 40 round 2, item 15).
     */
    simulatedPrelude?: (ix: TransactionInstruction) => boolean
    /**
     * Smaller entries doing an entry's work, tried in order when the entry alone runs out of
     * compute, heap or trace (a member's later CCV slice as one-chain slices, review 43 m-5).
     */
    shorter?: (entry: E) => E[] | undefined
    /**
     * Instructions an earlier item of the write lands first and every item here follows (an
     * assignment its unbundled lane resyncs follow). Simulated on the state before them, a resync
     * under-measured its compute (2i-f fork run r2c: `assign_lane_policies` exceeded its limit).
     * Review 57 M-1: an item that fits one transaction with them is simulated after them (here and
     * by the packer: `simulateAfter`, `simulateAfterFits`), its CU read as its own (m-1); one that
     * does not (a full assignment chunk takes every lock) is simulated alone and given
     * `computeExtra` for what the earlier item changes, the existing bound for state an earlier
     * transaction grows.
     */
    landsAfter?: {
      /** What lands first, for a chunk (all of it, or only what touches the chunk's mints). */
      instructions: (chunk: E[]) => readonly TransactionInstruction[]
      /** The CU a chunk may need on the state after them beyond its simulation before them. */
      computeExtra: (chunk: E[]) => number
    }
  },
): Promise<PoolGroupPackItem[]> {
  if (!entries.length) return []
  const split = new Set<E>()
  const kept = (list: E[]) => list.flatMap((e) => keptPreludeOf?.(e) ?? [])
  // the part of the split entries' preludes that goes first: every instruction but the kept ones
  const movedOf = (list: E[]) => {
    const stay = new Set(kept(list))
    return (preludeOf?.(list) ?? []).filter((ix) => !stay.has(ix))
  }
  // review 57 M-1: chunks whose simulation after `landsAfter` ran out of compute: simulated alone
  const alone = new Set<string>()
  const itemOf = async (chunk: E[]): Promise<PoolGroupPackItem> => {
    const earlier = chunk.filter((e) => split.has(e))
    // 2i a15: the signers' grants are counted while fitting (review A m2)
    // a prelude only for the entries whose prelude was not moved out (none when all were)
    const unsplit = chunk.filter((e) => !split.has(e))
    const instructions = attachRoleGrants(parsed.program, parsed.signerGrants ?? new Map(), [
      ...((unsplit.length && preludeOf?.(unsplit)) || []),
      ...kept(earlier),
      await build(chunk),
      ...((await postludeOf?.(chunk)) ?? []),
    ])
    const item: PoolGroupPackItem = {
      tokenAddresses: tokenAddressesOf(chunk),
      instructions,
      ...(cpisOf && { cpis: cpisOf(instructions) }),
      ...(createdPdasOf || instructions.some(isAtaCreation)
        ? { createdPdas: [...(createdPdasOf?.(chunk) ?? []), ...ataCreationsOf(instructions)] }
        : {}),
      ...(computeExtraOf?.(chunk) !== undefined && { computeExtra: computeExtraOf(chunk) }),
      ...(signerRoles && { signerRoles }),
      // a split prelude lands in an earlier transaction: simulated before this item
      ...(earlier.length &&
        preludeOf && { simulateAfter: movedOf(earlier).filter(simulatedPrelude ?? (() => true)) }),
    }
    const first = landsAfter?.instructions(chunk) ?? []
    if (!landsAfter || !first.length) return item
    const before: PoolGroupPackItem = { tokenAddresses: [], instructions: [...first] }
    // review 57 M-1: after them only when both fit one transaction (and it did not run out)
    if (!alone.has(chunkKey(chunk)) && (await checks.fits([before, item])))
      return {
        ...item,
        simulateAfter: [...first, ...(item.simulateAfter ?? [])],
        simulateAfterFits: true,
        computeExtraAlone: landsAfter.computeExtra(chunk),
      }
    return { ...item, computeExtra: (item.computeExtra ?? 0) + landsAfter.computeExtra(chunk) }
  }
  const chunkKey = (chunk: E[]) => chunk.map((e) => entries.indexOf(e)).join(',')
  // gate 40 round 2 (item 15): the refusal says which limit (a lookup table helps bytes, not locks)
  const tooBig = async (entry: E) => {
    const why = await checks.why?.([await itemOf([entry])])
    return new CCTParamsInvalidError(
      operation,
      'budget',
      `${describe(entry)} does not fit a transaction alone${why ? ` (${why})` : ''}`,
    )
  }
  const checks =
    injected ??
    (await oneTransactionChecks({
      operation,
      chain,
      payer: parsed.payer,
      items: [],
      ...(parsed.budget && { budget: parsed.budget }),
      ...(parsed.durableNonces && { durableNonces: parsed.durableNonces }),
    }))
  const chunks: E[][] = []
  let current: E[] = []
  for (const entry of entries) {
    const next = [...current, entry]
    if ((!current.length || !admits || admits(next)) && (await checks.fits([await itemOf(next)]))) {
      current.push(entry)
      continue
    }
    if (!current.length) {
      if (preludeOf && splitPrelude?.(entry) && movedOf([entry]).length) {
        split.add(entry)
        if (await checks.fits([await itemOf([entry])])) {
          current.push(entry)
          continue
        }
      }
      throw await tooBig(entry)
    }
    chunks.push(current)
    current = [entry]
    // the new chunk's first entry: if it fits only without its prelude, the prelude goes first;
    // if it does not fit even then, it fits no transaction (review m5)
    if (!(await checks.fits([await itemOf(current)]))) {
      if (!(preludeOf && splitPrelude?.(entry) && movedOf([entry]).length))
        throw await tooBig(entry)
      split.add(entry)
      if (!(await checks.fits([await itemOf(current)]))) throw await tooBig(entry)
    }
  }
  if (current.length) chunks.push(current)
  const items: PoolGroupPackItem[] = []
  // split preludes: their own transactions, first (greedy by fit; each one alone fits by construction)
  let pending: E[] = []
  const preludeItem = (list: E[], instructions = movedOf(list)): PoolGroupPackItem => ({
    tokenAddresses: tokenAddressesOf(list),
    instructions,
    ...(cpisOf && { cpis: cpisOf(instructions) }),
    ...(instructions.some(isAtaCreation) && { createdPdas: ataCreationsOf(instructions) }),
  })
  // one entry's moved prelude that fits no transaction whole (many idempotent creations, each
  // with its CPIs) goes over several, greedily by instruction
  const pushPrelude = async (list: E[]) => {
    const whole = preludeItem(list)
    if (await checks.fits([whole])) {
      items.push(whole)
      return
    }
    let part: TransactionInstruction[] = []
    for (const ix of whole.instructions) {
      if (part.length && !(await checks.fits([preludeItem(list, [...part, ix])]))) {
        items.push(preludeItem(list, part))
        part = []
      }
      part.push(ix)
    }
    if (part.length) items.push(preludeItem(list, part))
  }
  for (const entry of entries.filter((e) => split.has(e))) {
    if (pending.length && !(await checks.fits([preludeItem([...pending, entry])]))) {
      await pushPrelude(pending)
      pending = []
    }
    pending.push(entry)
  }
  if (pending.length) await pushPrelude(pending)
  const heavy = async (item: PoolGroupPackItem): Promise<boolean> => {
    try {
      return await checks.tooHeavy([item])
    } catch (err) {
      // a program refusal is the write's, with its error name (not a raw "Simulation failed")
      if (!isViewRefusal(err)) throw err
      const logs: unknown = Reflect.get(Object(err), 'logs')
      const lines = Array.isArray(logs)
        ? logs.filter((l): l is string => typeof l === 'string')
        : []
      const code = customInstructionErrorCode(err)
      const known = code !== undefined ? poolGroupProgramError(code, lines) : undefined
      const logged = anchorLogError(lines)
      const named = known?.text ?? (logged && `${logged.name} (${logged.code}): ${logged.message}`)
      throw new CCTParamsInvalidError(
        operation,
        'simulation',
        `the write fails when simulated: ${named ?? (err instanceof Error ? err.message : String(err))}`,
        {
          cause: err instanceof Error ? err : undefined,
          context: {
            logs: lines,
            ...(known && { programError: known.name }),
            ...(known?.recovery && { recovery: known.recovery }),
          },
        },
      )
    }
  }
  const sized = async (chunk: E[]): Promise<void> => {
    const item = await itemOf(chunk)
    // a split prelude lands in an earlier transaction: this one cannot be simulated alone
    if (!simulate || chunk.some((e) => split.has(e)) || !(await heavy(item))) {
      items.push(item)
      return
    }
    if (chunk.length === 1 && item.simulateAfterFits) {
      // review 57 M-1: the earlier item and this one out of compute together: this one alone,
      // with its `computeExtra`
      alone.add(chunkKey(chunk))
      await sized(chunk)
      return
    }
    if (chunk.length === 1) {
      const parts = shorter?.(chunk[0]!)
      if (parts?.length) {
        for (const part of parts) await sized([part])
        return
      }
      throw new CCTParamsInvalidError(
        operation,
        'budget',
        `${describe(chunk[0]!)} exceeds the compute, heap or instruction-trace limit alone`,
      )
    }
    // splitting after a simulation failure is safe: nothing landed
    const half = Math.ceil(chunk.length / 2)
    await sized(chunk.slice(0, half))
    await sized(chunk.slice(half))
  }
  for (const chunk of chunks) await sized(chunk)
  return items
}

/**
 * Splits lane metas into instructions of as many lanes as one transaction fits ({@link fittedItems}).
 * @internal
 */
export const laneItems = (
  operation: string,
  chain: SolanaChain,
  parsed: ParsedPoolGroupWrite,
  lanes: { mint: PublicKey; metas: AccountMeta[] }[],
  build: (metas: AccountMeta[]) => Promise<TransactionInstruction>,
  signerRoles: PoolGroupPackItem['signerRoles'],
): Promise<PoolGroupPackItem[]> =>
  fittedItems(operation, chain, parsed, lanes, (chunk) => build(chunk.flatMap((l) => l.metas)), {
    ...(signerRoles && { signerRoles }),
    tokenAddressesOf: (chunk) => chunk.map((l) => l.mint.toBase58()),
    describe: (l) => `the lane of ${l.mint.toBase58()}`,
  })

/**
 * The CCV-sync follow-ups of the lanes a judgement leaves failing closed for want of the new CCV
 * copy (`GroupCcvsNotSynced`), by chain; with `policyId`, the named policy's sync
 * (`syncPoolGroupPolicyCCVs`), which alone syncs its lanes (security.rs:336-341).
 * @internal
 */
export function ccvSyncFollowUps(
  judgement: {
    failingClosed: (PoolGroupLaneKey & { code?: string; mintCopy?: boolean })[]
  } | null,
  reason: string,
  policyId?: number,
): PoolGroupFollowUp[] {
  const laneCopy: PoolGroupLaneKey[] = []
  // 2i b3a (review B M-1, FR3.3): lanes on the mint copy are repaired by one member sync of the
  // source, before `activates_at`; a lane-copy sync changes nothing for them
  const members = new Set<string>()
  const selectors = new Set<bigint>()
  for (const l of judgement?.failingClosed ?? []) {
    const ccv = l.code === undefined || l.code === 'GroupCcvsNotSynced'
    if (l.mintCopy && (ccv || isMintCcvFailureCode(l.code ?? ''))) {
      members.add(l.tokenAddress)
      selectors.add(l.remoteChainSelector)
    } else if (ccv) laneCopy.push(l)
  }
  const memberSync: PoolGroupFollowUp[] = members.size
    ? [
        {
          operation: 'syncPoolGroupMemberCCVs',
          reason: `${reason} (these lanes read the mint-level copy: sync their members for the source, permissionless; it also re-flags lanes taken off)`,
          inputs: {
            ...(policyId !== undefined && { policyId }),
            tokenAddresses: [...members],
            remoteChainSelectors: [...selectors],
          },
        },
      ]
    : []
  return [
    ...memberSync,
    ...lanesByChain(laneCopy).map(({ remoteChainSelector, tokenAddresses }) =>
      ccvSyncFollowUp(policyId, remoteChainSelector, reason, tokenAddresses),
    ),
  ]
}

/**
 * Membership writes hand the pool group's role holders the lanes' configuration: refuse a group
 * whose owner (who grants every role) is not `expectedOwner` (defaults to `authority`).
 * @throws {@link CCTParamsInvalidError} (param `expectedOwner`) otherwise
 * @internal
 */
export function requireExpectedGroupOwner(
  operation: string,
  owner: PublicKey,
  expectedOwner: PublicKey,
): void {
  if (!owner.equals(expectedOwner))
    throw new CCTParamsInvalidError(
      operation,
      'expectedOwner',
      `the pool group is owned by ${owner.toBase58()}, not ${expectedOwner.toBase58()}: its owner grants the roles that configure these lanes (CONFIG_ROLE, TOKEN_MANAGER_ROLE and the type roles). To proceed, pass expectedOwner: ${owner.toBase58()}`,
    )
}

/**
 * The `group_approver` who co-signs a membership write (`require_membership_approved`: a
 * `CONFIG_ROLE` or `TOKEN_MANAGER_ROLE` holder), or `null` with open membership. Defaults to
 * `authority` when it holds one of them. One Squads vault signs for one key, so a second signer is
 * refused there.
 * @throws {@link CCTParamsInvalidError} (param `groupApprover`) if it holds neither role, none is
 *   given and `authority` holds neither, or two signers would be needed under Squads
 * @internal
 */
export function membershipApprover(
  operation: string,
  group: GroupRoleFacts & { openMembership: boolean },
  groupApprover: PublicKey | undefined,
  authority: PublicKey,
  budget: ParsedPoolGroupWrite['budget'],
  required = false,
): PublicKey | null {
  if (group.openMembership && !required) return null
  const approver =
    groupApprover ?? (passesGate(group, authority, { kind: 'members' }) ? authority : undefined)
  if (!approver || !passesGate(group, approver, { kind: 'members' }))
    throw new CCTParamsInvalidError(
      operation,
      'groupApprover',
      `${group.openMembership ? 'legacy pool data from own pools needs approval' : 'membership is closed'}: a CONFIG_ROLE or TOKEN_MANAGER_ROLE holder of the pool group co-signs (GroupOwnerSignatureRequired); ${approver ? `${approver.toBase58()} holds neither` : 'pass groupApprover'}${isMigrated(group) ? '' : ' (the group is not migrated: migratePoolGroup first)'}`,
    )
  if (!approver.equals(authority) && budget?.executor === 'squads-v4')
    throw new CCTParamsInvalidError(
      operation,
      'groupApprover',
      'the pool owner and the group approver must both sign, and one Squads vault signs for one key: open the membership (setPoolGroupSettings openMembership), or hold both in one vault',
    )
  return approver
}

/**
 * The pool `State`s of `mints` under `program`, in one paged read; with `owner`, each must be
 * owned by it (the lane owner gate of the membership and lane writes).
 * @throws {@link CCTParamsInvalidError} if a mint has no pool there, or `owner` does not own it
 * @internal
 */
export async function readPoolStates(
  operation: string,
  chain: SolanaChain,
  program: PublicKey,
  mints: readonly PublicKey[],
  owner?: PublicKey,
): Promise<(PoolState & { tail: PoolGroupStateTail })[]> {
  const addresses = mints.map((m) => deriveTokenPoolConfigPda(program, m))
  const infos = await getMultipleAccountsInfoPaged(chain.connection, addresses)
  return mints.map((mint, i) => {
    const info = infos[i]
    const pool =
      info?.owner.equals(program) &&
      poolState(addresses[i]!, info, `the pool State of ${mint.toBase58()}`)
    if (!pool || isUnread(pool))
      throw new CCTParamsInvalidError(
        operation,
        'tokenAddresses',
        `${mint.toBase58()} has no pool State under ${program.toBase58()}${pool ? ` (${pool.reason})` : ''}`,
      )
    if (owner && !pool.state.owner.equals(owner))
      throw new CCTParamsInvalidError(
        operation,
        'authority',
        `${owner.toBase58()} does not own the pool of ${mint.toBase58()} (owner ${pool.state.owner.toBase58()}), who signs for its lanes`,
      )
    // 2h group 3: the mint's group slot (its token pause and bound membership)
    return { ...pool, tail: readStateGroupTail(info!.data, poolStateAllowListLen(info!.data)) }
  })
}

/** The roles that can rewrite what a linked lane trusts (its CONNECTION source and inline remote). */
const TRUST_ROLES = [
  'CONFIG_ROLE',
  'POLICY_ROLE',
  'TOKEN_MANAGER_ROLE',
  'CONNECTION_ROLE',
  'REMOTE_POOL_ROLE',
] as const

/**
 * The trust echo of a membership write: the owner (who grants every role), the holders of the roles
 * that can rewrite CONNECTION, and the CONNECTION pools the lanes trust by chain.
 * @internal
 */
export async function poolGroupTrustOf(
  operation: string,
  chain: SolanaChain,
  ref: ParsedPoolGroupRef,
  group: GroupAccount,
  remotePools: { remoteChainSelector: bigint; addresses: string[] }[],
): Promise<NonNullable<PoolGroupUnsignedResult['poolGroupTrust']>> {
  // every holder, grant holders included (2i a15): the echo lists who can rewrite the trust
  const roles = decodeRoleTable(
    await withAllRoleGrants(operation, chain, ref.program, ref.group, group),
  )
  return {
    owner: group.owner.toBase58(),
    connectionWriters: Object.fromEntries(TRUST_ROLES.map((r) => [r, roles[r]])),
    remotePools,
  }
}

/** The key of a lane, for sets. @internal */
export const laneId = (l: PoolGroupLaneKey) => `${l.tokenAddress}:${l.remoteChainSelector}`

/**
 * Parses an optional list of lanes (`acknowledgeLiveAdmission`, `confirmInFlightDrained`, ...):
 * canonical mints, each lane once.
 * @throws {@link CCTParamsInvalidError} if it is not an array of lane keys
 * @internal
 */
export function parseLaneKeys(
  operation: string,
  param: string,
  value: unknown,
): PoolGroupLaneKey[] {
  if (value === undefined) return []
  if (!Array.isArray(value)) throw new CCTParamsInvalidError(operation, param, 'must be an array')
  const lanes = value.map((l: unknown, i) => {
    const selector: unknown = Reflect.get(Object(l), 'remoteChainSelector')
    if (typeof selector !== 'bigint' || selector < 1n)
      throw new CCTParamsInvalidError(
        operation,
        `${param}[${i}].remoteChainSelector`,
        'must be a bigint selector',
      )
    return {
      tokenAddress: parsePublicKey(
        operation,
        `${param}[${i}].tokenAddress`,
        Reflect.get(Object(l), 'tokenAddress'),
      ).toBase58(),
      remoteChainSelector: selector,
    }
  })
  return [...new Map(lanes.map((l) => [laneId(l), l])).values()]
}

/** The snapshot path a sealed lane confirmation of `name` is kept at. @internal */
export const sealedPath = (name: string) => `confirm.${name}`

/**
 * A lane confirmation (`acknowledgeLiveAdmission`, `confirmInFlightDrained`, `confirmDroppedLanes`)
 * as an `expected` entry, so the snapshot seals it and the re-check reads it back (M1, as A21 does
 * for `confirmDropped`). @internal
 */
export const sealLanes = (name: string, lanes: readonly PoolGroupLaneKey[]) => ({
  [sealedPath(name)]: [...new Set(lanes.map(laneId))].sort(),
})

/** A lane id ({@link laneId}) as its key; `undefined` when it is not one. @internal */
export function laneKeyOf(id: string): PoolGroupLaneKey | undefined {
  const at = id.lastIndexOf(':')
  const selector = id.slice(at + 1)
  return at > 0 && /^\d+$/.test(selector)
    ? { tokenAddress: id.slice(0, at), remoteChainSelector: BigInt(selector) }
    : undefined
}

/** The lanes a snapshot sealed under `name` (none when absent). @internal */
export function unsealLanes(
  sealed: Readonly<Record<string, unknown>>,
  name: string,
): PoolGroupLaneKey[] {
  const v = sealed[sealedPath(name)]
  if (!Array.isArray(v)) return []
  return v.flatMap((id: unknown) => {
    const key = typeof id === 'string' ? laneKeyOf(id) : undefined
    return key ? [key] : []
  })
}

/**
 * The mints of pool `State` accounts a proposal names (each a pool State of the program).
 * @throws {@link CCTParamsInvalidError} if one is not
 * @internal
 */
export async function mintsOfPoolStates(
  operation: string,
  chain: SolanaChain,
  program: PublicKey,
  states: readonly PublicKey[],
): Promise<PublicKey[]> {
  const infos = await getMultipleAccountsInfoPaged(chain.connection, [...states])
  return states.map((address, i) => {
    const info = infos[i]
    const pool = info ? poolState(address, info, `the pool State ${address.toBase58()}`) : null
    if (!pool || isUnread(pool) || !pool.program.equals(program))
      throw new CCTParamsInvalidError(
        operation,
        'transactions',
        `${address.toBase58()} is not a pool State of the program`,
      )
    return pool.state.mint
  })
}

/**
 * Every `stride`-th remaining account of a proposal's instructions, from `fixed` (the lanes' first
 * account each, e.g. their pool `State`).
 * @internal
 */
export const everyLane = (
  instructions: readonly { ix: TransactionInstruction }[],
  fixed: number,
  stride: number,
  offset = 0,
): PublicKey[] =>
  instructions.flatMap(({ ix }) =>
    ix.keys
      .slice(fixed)
      .filter((_, i) => i % stride === offset)
      .map((k) => k.pubkey),
  )

/** A decoded `[u8; N]` / `Vec<u8>` field, as numbers. @internal */
export const byteArrayField = (v: unknown): number[] =>
  Array.isArray(v) ? v.filter((b): b is number => typeof b === 'number') : []

/** An optional signer a proposal passes (the program ID stands for "none"). @internal */
export const optionalSigner = (key: PublicKey | undefined, program: PublicKey) =>
  key && !key.equals(program) ? key : undefined

/**
 * Lane keys sealed in a snapshot's `expected` as `mint:selector` ids (an acknowledgement list the
 * re-check compares with exactly). Anything else reads as no lane.
 * @internal
 */
export function sealedLaneKeys(value: unknown): PoolGroupLaneKey[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((id: unknown) => {
    if (typeof id !== 'string') return []
    const [tokenAddress, selector] = id.split(':')
    return tokenAddress && selector && /^\d+$/.test(selector)
      ? [{ tokenAddress, remoteChainSelector: BigInt(selector) }]
      : []
  })
}

/**
 * One `set_lane_pause` instruction: the lanes of `mint` whose `ChainConfigV2`s `metas` names set to
 * `flags` by `authority` (the pause op's builder; the removal's unlink lifts the group's lane pause
 * with it in its own transaction, S9d B1).
 * @internal
 */
export function setLanePauseInstruction(
  program: ReturnType<typeof createPoolGroupProgram>,
  ref: Pick<ParsedPoolGroupRef, 'program' | 'group'>,
  mint: PublicKey,
  authority: PublicKey,
  flags: readonly [boolean, boolean],
  metas: AccountMeta[],
): Promise<TransactionInstruction> {
  return program.methods
    .setLanePause({ mint, pausedOutbound: flags[0], pausedInbound: flags[1] })
    .accountsStrict({
      state: deriveTokenPoolConfigPda(ref.program, mint),
      group: ref.group,
      authority,
      systemProgram: SystemProgram.programId,
      ...eventAccounts(ref.program),
    })
    .remainingAccounts(metas)
    .instruction()
}

/** What a builder of one pool-program instruction takes: the program, its stage and the signer context. @internal */
export type PoolGroupBuild = {
  chain: SolanaChain
  program: PublicKey
  stage: PoolGroupProgramStage
  payer: PublicKey
  operation: string
}

/** The builder context of a staged write. @internal */
export const buildOf = (
  chain: SolanaChain,
  parsed: StagedPoolGroupWrite<ParsedGroupWrite>,
  operation: string,
): PoolGroupBuild => ({
  chain,
  program: parsed.ref.program,
  stage: parsed.programStage,
  payer: parsed.payer,
  operation,
})

/** One item of a single instruction and its one signer. @internal */
export const singleItem = (
  ix: TransactionInstruction,
  signer: PublicKey,
  role: 'pool-owner' | 'pool-group-owner' | 'pool-group-role' | 'payer',
  tokenAddresses: string[] = [],
): PoolGroupPackItem => ({
  tokenAddresses,
  instructions: [ix],
  signerRoles: { [signer.toBase58()]: role },
})

/**
 * Parses an optional list of at most `max` public keys (an engine's or provider's static accounts).
 * @throws {@link CCTParamsInvalidError} if it is not such a list
 * @internal
 */
export function parseKeyList(
  operation: string,
  param: string,
  v: unknown,
  max: number,
): PublicKey[] {
  if (v === undefined) return []
  if (!Array.isArray(v) || v.length > max)
    throw new CCTParamsInvalidError(operation, param, `must be an array of at most ${max} accounts`)
  return v.map((k: unknown, i) => parsePublicKey(operation, `${param}[${i}]`, k))
}

/** Solana's address lookup table capacity (`LOOKUP_TABLE_MAX_ADDRESSES`). @internal */
export const LOOKUP_TABLE_MAX_ADDRESSES = 256

/** An associated-token-account creation (its account at `keys[1]`). */
const isAtaCreation = (ix: TransactionInstruction) =>
  ix.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID)

/**
 * The accounts an item's associated-token-account creations create (review R3 nit): each a created
 * PDA for the trace (`create_account`, or 3 CPIs on an address already holding lamports).
 */
const ataCreationsOf = (instructions: readonly TransactionInstruction[]) =>
  instructions.filter(isAtaCreation).map((ix) => ix.keys[1]!.pubkey)

/**
 * The follow-ups that keep the caller's record lookup tables complete when `addresses` join the
 * group (review B m-9): the addresses no passed table holds go into the first table holding one of
 * `records` that has room; what none has room for (256 keys: a fenced group past about 250 chains)
 * goes into a new table. At 256
 * chains the group's records, `GroupSync`, registry, event authority and program take two tables.
 * @internal
 */
export async function recordTableFollowUps(
  chain: SolanaChain,
  tables: readonly string[] | undefined,
  records: ReadonlySet<string>,
  addresses: readonly PublicKey[],
  why: string,
  /**
   * The group PDA among `records` (review G2-5): a table holding it but no chain record (a join,
   * member or group-only table) is a record table only when no passed table holds a chain record.
   */
  group?: string,
): Promise<PoolGroupFollowUp[]> {
  // gate 40 round 2 (F-7): the record tables are one set: an address any of them holds is held; the
  // rest goes once, into the first record table with room, and only what none has room for into a
  // new table (each table used to be extended, and each full one to ask for a new table, per write)
  const chainTables: { lookupTable: string; size: number; records: number }[] = []
  const groupTables: { lookupTable: string; size: number }[] = []
  const held = new Set<string>()
  for (const lookupTable of tables ?? []) {
    const { value } = await chain.connection.getAddressLookupTable(new PublicKey(lookupTable))
    if (!value) continue
    const keys = value.state.addresses.map((a) => a.toBase58())
    keys.forEach((k) => held.add(k))
    const chainRecords = keys.filter((k) => records.has(k) && k !== group).length
    if (chainRecords) chainTables.push({ lookupTable, size: keys.length, records: chainRecords })
    else if (keys.some((k) => records.has(k))) groupTables.push({ lookupTable, size: keys.length })
  }
  // review R3-7: the table holding the most chain records first (a stamp table holds a few lanes'
  // source records; the record table holds them all), the caller's order among equals
  chainTables.sort((a, b) => b.records - a.records)
  const recordTables = chainTables.length ? chainTables : groupTables
  if (!recordTables.length) return []
  let missing = [...new Set(addresses.map((a) => a.toBase58()))].filter((a) => !held.has(a))
  const out: PoolGroupFollowUp[] = []
  for (const { lookupTable, size } of recordTables) {
    const room = LOOKUP_TABLE_MAX_ADDRESSES - size
    if (!missing.length || room <= 0) continue
    out.push({
      operation: 'extendLookupTable',
      reason: `the lookup table ${lookupTable} holds the pool group's records: ${why}`,
      inputs: { lookupTable, addresses: missing.slice(0, room) },
    })
    missing = missing.slice(room)
  }
  if (missing.length)
    out.push({
      operation: 'createLookupTable',
      reason: `the record lookup tables passed are full (${LOOKUP_TABLE_MAX_ADDRESSES} addresses each): create another record table with these and pass it in budget.lookupTableAddresses with the others (${why})`,
      inputs: { addresses: missing },
    })
  return out
}
