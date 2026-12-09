/**
 * The post-state guard of a pool-group write: simulate the exact instructions, read back every
 * account they write, find the lanes whose state those accounts carry, and judge each lane before
 * and after (trusted remote pools dropped, lanes going live, lanes left failing closed).
 *
 * Every pool-group write runs it while building, and `checkPoolGroupSnapshot` re-runs it on a
 * proposal's transactions, so both paths judge exactly what will execute. Lane effects are never
 * projected by hand: the program computes the post-state in the simulation.
 *
 * @packageDocumentation
 */

import { Buffer } from 'buffer'

import { BorshAccountsCoder } from '@coral-xyz/anchor'
import {
  type AccountInfo,
  type TransactionInstruction,
  AddressLookupTableAccount,
  ComputeBudgetProgram,
  PACKET_DATA_SIZE,
  PublicKey,
  TransactionMessage,
  VersionedTransaction,
} from '@solana/web3.js'
import { keccak256 } from 'ethers'

import { CCIPError, CCIPHttpError } from '../../../errors/index.ts'
import type { SolanaChain } from '../../../solana/index.ts'
import { deriveTokenPoolChainConfigV2Pda } from '../../../solana/token-pool.ts'
import { MAX_COMPUTE_UNIT_LIMIT, rawCustomErrorCode } from '../../../solana/utils.ts'
import { jsonStringify } from '../../../utils.ts'
import { canonicalHash, sealMultiTokenPoolSnapshot } from '../../canonical.ts'
import { CCTParamsInvalidError, CCTStateChangedError } from '../../errors.ts'
import {
  assertDropsConfirmed,
  droppedRemotePools,
  sealConfirmDropped,
} from '../../multi-token-pool-drops.ts'
import {
  assertSnapshotHolds,
  loosensRateLimits,
  snapshotChanges,
} from '../../multi-token-pool-guard-core.ts'
import type {
  MultiTokenPoolInlineRemotePoolDrop,
  MultiTokenPoolLaneCheckResult,
  MultiTokenPoolLaneFinding,
  MultiTokenPoolSnapshot,
} from '../../multi-token-pool.ts'
import { decodeRemoteAddress } from '../../remote-address.ts'
import { deriveTokenPoolChainConfigPda, deriveTokenPoolConfigPda } from '../programs/token-pool.ts'
import { parsePublicKey } from '../validate.ts'
import {
  decodePoolGroupChainConfigV2,
  decodePoolGroupIdlAccount,
  poolGroupPdas,
} from './accounts.ts'
import { laneSendFootprint } from './lane-hooks.ts'
import {
  type LaneFailsClosed,
  type PoolGroupLaneState,
  type Unread,
  decodeLaneChainConfig,
  isMembershipCode,
  isUnread,
  laneCcvSync,
  laneFailsClosed,
  laneFailsClosedFinding,
  laneFormat,
  laneHasProvider,
  laneMergedFee,
  laneMintCcvCopy,
  laneMintCcvLists,
  lanePauses,
  laneSectionsFor,
  laneTrustSections,
} from './lane.ts'
import { isMintCcvFailure, laneOnMintCopy, scheduleInKeySpelling } from './mint-ccv.ts'
import { checkSolanaMultiTokenPoolLane } from './multi-token-pool-check.ts'
import { listPoolGroupLaneRequests } from './operations/get-pool-group-lane.ts'
import {
  type PoolGroupLaneRequest,
  type PoolGroupPostState,
  readPoolGroupLaneStates,
} from './operations/lane.ts'
import { recordTableHint } from './packer.ts'
import { poolGroupProgramError } from './program-errors.ts'
import { laneRemotePools } from './remote-lane.ts'
import { rateLimitsOf as sectionRateLimits, sectionValue } from './sections.ts'
import type { PoolGroupLaneKey } from './types.ts'
import type { PoolGroupGuardOptions, PoolGroupLiveCheckOptions } from './write-types.ts'

/** The accounts whose state a lane's transfers read: a change to one of them affects lanes. */
const LANE_ACCOUNTS = ['ChainConfig', 'ChainConfigV2', 'GroupChainPolicy', 'PolicyChainRecord'].map(
  (name) => BorshAccountsCoder.accountDiscriminator(name),
)

/** The `expected` path the guard options are sealed under (as on EVM). @internal */
export const POOL_GROUP_GUARD_OPTIONS_PATH = 'guard.options'

/** A placeholder blockhash; the simulation replaces it. */
const PLACEHOLDER_BLOCKHASH = PublicKey.default.toBase58()

/** What one lane looks like to transfers. */
type LaneView = {
  pools: { address: string; allowLegacyPoolData: boolean }[]
  outbound: boolean
  inbound: boolean
  /** Why transfers revert although the lane is not paused, per code with its directions. */
  failsClosed?: LaneFailsClosed[]
  /** When transfers start failing closed although they do not now (a CCV set the lane lacks). */
  failsClosedAt?: bigint
}

/** A lane's view; an unreadable lane is a reason, never a pass. */
function viewOf(state: PoolGroupLaneState | null | Unread): LaneView | null | Unread {
  if (state === null) return null
  if (isUnread(state)) return state
  const format = laneFormat(state)
  if (isUnread(format)) return format
  const pools = laneRemotePools(state, format)
  if (isUnread(pools)) return pools
  const fails = laneFailsClosed(state)
  if (isUnread(fails)) return fails
  const sync = laneCcvSync(state)
  if (isUnread(sync)) return sync
  // the shared drop rule keys the flag `allowLegacyPoolData` (EVM A8)
  const trusted = pools.map(({ address, allowLegacyPoolDataOnReceive }) => ({
    address,
    allowLegacyPoolData: allowLegacyPoolDataOnReceive,
  }))
  const { pausedOutbound, pausedInbound } = lanePauses(state)
  const blocks = (d: 'outbound' | 'inbound') => fails.some((f) => f.directions.includes(d))
  return {
    pools: trusted,
    outbound: !pausedOutbound && !blocks('outbound'),
    inbound: !pausedInbound && !blocks('inbound') && trusted.length > 0,
    ...(fails.length > 0 && { failsClosed: fails }),
    ...(sync?.failsClosedAt !== undefined && { failsClosedAt: sync.failsClosedAt }),
  }
}

/**
 * The fail-closed codes of a record type a lane needs and does not have (2i-c UD-3): checked before
 * a lane opens, as the program only refuses at quote and send.
 */
const RECORD_MISSING_CODES: ReadonlySet<string> = new Set([
  'RemotePoolRecordNotFound',
  'LaneFeeNotFound',
  'DestOverheadNotFound',
  'RateLimitDecimalsUnbound',
])

/** The directions a lane view is open in. */
const openOf = (v: LaneView): ('outbound' | 'inbound')[] => [
  ...(v.outbound ? (['outbound'] as const) : []),
  ...(v.inbound ? (['inbound'] as const) : []),
]

/** The policy types a class's fingerprint covers (2h: `PolicyClass::type_bits`). */
const CLASS_TYPES = {
  connection: ['connection', 'remotePool'],
  fee: ['fee', 'destOverhead'],
  security: ['security'],
} as const

/**
 * The lane's effective configuration of one class, as a stable hash: per type the class stores, the
 * record section it resolves (decoded), or its own inline fields (RemotePool inline: its own pools
 * with their legacy bits, the format, the UID and the trust record's pools); `'unread'` when a
 * record cannot be read.
 */
function classFingerprint(
  state: PoolGroupLaneState,
  cls: 'connection' | 'fee' | 'security',
): string {
  const parts: Record<string, unknown> = {}
  for (const type of CLASS_TYPES[cls]) {
    const sections = laneSectionsFor(state, type)
    if (isUnread(sections)) return 'unread'
    if (sections) {
      parts[type] = sectionValue(sections, type, state.selector)
      continue
    }
    const { remote } = state.chainConfig.base
    switch (type) {
      case 'fee':
      case 'destOverhead':
        parts[type] = 'inline'
        break
      // inline SECURITY: the lane's own CCV configuration; it has no hook (S4 H1)
      case 'security':
        parts[type] = { inline: effectiveCcvs(state) }
        break
      case 'connection':
        parts[type] = {
          token: Buffer.from(remote.tokenAddress.address).toString('hex'),
          decimals: remote.decimals,
          // review S8b m6: the inline allowed finality is CONNECTION too
          allowedFinality: state.v2?.lane.allowedFinality ?? null,
        }
        break
      case 'remotePool': {
        const trust = laneTrustSections(state)
        if (isUnread(trust)) return 'unread'
        parts[type] = {
          pools: remote.poolAddresses.map((p) => Buffer.from(p.address).toString('hex')),
          legacy: state.ext?.extRevision ? state.ext.ownPoolLegacy : null,
          format: state.ext?.poolDataFormat ?? 'legacy',
          uid: state.ext?.uid ?? null,
          trust: trust ? sectionValue(trust, 'remotePool', state.selector) : null,
        }
        break
      }
    }
  }
  return canonicalHash(parts)
}

/** Where a lane takes SECURITY from (kind, and the named record). */
function securitySource(state: PoolGroupLaneState): string {
  const source = state.ext?.poolGroupAddress ? state.ext.typeSource.security : undefined
  if (!source || source.kind !== 'policy') return source?.kind ?? 'inline'
  return `policy:${state.named.get(source.slot)?.address.toBase58() ?? source.slot}`
}

/**
 * The CCV configuration a lane applies: its body's base lists, its threshold amount and threshold
 * lists (a source change clears them, S3b N1), and a pending copy. A lane on the mint copy (2i b3a,
 * `CCV_FROM_MINT`) applies the copy's lists in force and its set still to come, not its own
 * `ccv_config`, which is stale by design (review A M-1, recheck R-m1); an unreadable copy is an unknown value (any comparison reports a change).
 */
function effectiveCcvs(state: PoolGroupLaneState) {
  const thresholds = state.v2?.lane.thresholds ?? null
  const fromMint = laneMintCcvLists(state)
  if (fromMint === null)
    return {
      current: state.v2?.lane.ccvs ?? null,
      thresholds,
      pending: state.ext?.ccvPending ?? null,
    }
  const schedule = laneMintCcvCopy(state)
  if (
    isUnread(fromMint) ||
    isMintCcvFailure(fromMint) ||
    isUnread(schedule) ||
    isMintCcvFailure(schedule)
  )
    return { current: 'unreadable mint copy', thresholds, pending: null }
  // recheck R-m1: the copy's set still to come is part of what the lane applies, as a lane copy's
  // `ccv_pending` is (a move that drops it changes the lane's CCVs)
  const upcoming =
    schedule.pending && state.now !== undefined && state.now < schedule.pending.activatesAt
      ? schedule.pending
      : null
  // review R5: in the lane copy's key spelling, so an equal set compares equal across a move
  const spelled = scheduleInKeySpelling({ current: fromMint, pending: upcoming })
  return { current: spelled.current, thresholds, pending: spelled.pending }
}

/**
 * The remote chain of a changed group or named record: `undefined` when the account is not one,
 * `null` when it is one whose chain cannot be decoded.
 */
function recordSelector(
  program: PublicKey,
  account: AccountInfo<Buffer>,
): bigint | null | undefined {
  if (!account.owner.equals(program)) return
  const disc = account.data.subarray(0, 8)
  const name = disc.equals(LANE_ACCOUNTS[2]!)
    ? 'groupChainPolicy'
    : disc.equals(LANE_ACCOUNTS[3]!)
      ? 'policyChainRecord'
      : undefined
  if (!name) return
  try {
    return BigInt(
      decodePoolGroupIdlAccount(
        name,
        account.data,
        'a changed record',
      ).remoteChainSelector.toString(),
    )
  } catch {
    // a record that does not decode names no chain
    return null
  }
}

/**
 * A lane account's configuration hash: a `ChainConfig` without its bucket state (`tokens`,
 * `lastUpdated`), which transfers rewrite; any other account (or one that does not decode) by its
 * bytes.
 */
function laneAccountConfigHash(account: AccountInfo<Buffer>, address: PublicKey): string {
  if (!account.data.subarray(0, 8).equals(LANE_ACCOUNTS[0]!)) return keccak256(account.data)
  const base = decodeLaneChainConfig(account.data, address)
  if (isUnread(base)) return keccak256(account.data)
  const strip = (b: { cfg: unknown }) => ({ cfg: b.cfg })
  return canonicalHash({
    base: {
      ...base,
      inboundRateLimit: strip(base.inboundRateLimit),
      outboundRateLimit: strip(base.outboundRateLimit),
    },
    length: account.data.length,
    tail: keccak256(account.data.subarray(Math.max(0, account.data.length - 8))),
  })
}

/** Input of {@link judgePoolGroupWrite}. @internal */
export type JudgePoolGroupWriteInput = PoolGroupGuardOptions & {
  /** The op, for errors. */
  operation: string
  /** The chain. */
  chain: SolanaChain
  /** The pool program. */
  program: PublicKey
  /** The pool group. */
  group: PublicKey
  /** The fee payer the write is simulated with. */
  payer: PublicKey
  /** The write's instructions, in order (one simulated transaction). */
  instructions: readonly TransactionInstruction[]
  /** Lookup tables the simulated transaction compiles with. */
  lookupTables?: AddressLookupTableAccount[]
  /** Severity of a lane the write leaves failing closed; defaults to `'error'` (refused). */
  failsClosedSeverity?: 'error' | 'warning'
  /**
   * Lanes the write makes live: by default (`'error'`) each runs the lane check as the write leaves
   * it and an error finding refuses the write; `'warning'` only reports them in `goingLive` (an
   * ownership accept, which must never be blocked).
   */
  goingLiveSeverity?: 'error' | 'warning'
  /** The lane check's remote reader and concurrency. */
  liveCheck?: PoolGroupLiveCheckOptions
  /** The lane check (tests inject one). */
  checkLane?: (
    ...args: Parameters<typeof checkSolanaMultiTokenPoolLane>
  ) => Promise<Pick<MultiTokenPoolLaneCheckResult, 'findings'>>
  /** Report error findings instead of refusing (the snapshot check). */
  reportFindings?: boolean
  /**
   * `'failsClosed'`: a write that keeps every lane's behaviour by construction (a layout
   * migration) runs only the lane rules of the simulated post-state (fails closed, dropped trust),
   * never the lane check of lanes it changes (their remote side is not what the write is about).
   * Defaults to `'all'`.
   */
  laneCheck?: 'all' | 'failsClosed'
  /**
   * Which lanes the lane rules judge (the write is always simulated): `'all'` (default) every lane
   * it changes; `'loosened'` (a RATE_LIMIT write) only the lanes whose effective rate limits it
   * loosens (a bucket disabled, more capacity or rate), so clamping a broken lane is never refused;
   * `'none'` no lane is listed, for a write no lane reads by construction (a new record, or a closed
   * one whose lane count the program requires to be 0).
   */
  scope?: 'all' | 'loosened' | 'none'
  /**
   * The lanes to judge, instead of listing the group's lanes (`getProgramAccounts`): a write that
   * changes exactly these lanes and nothing other lanes read (a lane's own pool-data settings).
   */
  lanes?: readonly PoolGroupLaneRequest[]
  /**
   * Lanes the write closes that passed the drain gate (paused in both directions, or confirmed
   * drained): the remote pools they trusted are dropped by the close itself, which the gate
   * already confirms (A21 is not asked twice).
   */
  drainConfirmed?: readonly PoolGroupLaneKey[]
  /**
   * Severity of a lane the write changes that cannot be read after it; defaults to
   * `failsClosedSeverity`. A write that can re-open lanes (reset, schedule) passes `'error'`, so an
   * unreadable lane never goes live unchecked (A23, S4 review M2).
   */
  unreadableSeverity?: 'error' | 'warning'
  /**
   * The membership stop list the op judged (S9c, the make-fail guard A22/A23 for rules 1-7): a lane
   * open before the write that a membership rule stops after it is refused unless listed in
   * `acknowledged` (then a warning); a lane already closed in those directions only warns. With
   * `exact`, the list must name exactly the lanes the judge sees stopped (the cutover); without it
   * the op already checked its own list, which also holds lanes outside this group.
   */
  membership?: {
    acknowledged: readonly PoolGroupLaneKey[]
    exact?: { param: string; what: string }
    /** Report every membership stop as a warning (a subset write after the cutover, rule 7). */
    severity?: 'warning'
  }
  /**
   * The pool-data size the lanes' provider returns at most (SDK-only, Q8): a lane whose provider
   * the write turns on warns when its destination bytes overhead is below `192 + pad32(n)`
   * (default 512).
   */
  expectedPoolDataBytes?: number
  /**
   * An emergency write that only closes lanes (activate-now): a lane listing or read that fails is
   * reported in `unlisted` instead of refusing the write, which an operator must always be able to
   * make (S4 review M4).
   */
  bestEffort?: boolean
}

/** What a judged write reports. @internal */
export type PoolGroupJudgement = {
  /** Lanes whose state the write changes. */
  affectedLanes: PoolGroupLaneKey[]
  /** Lanes live in a direction after the write that were not before. */
  goingLive: PoolGroupLaneKey[]
  /** Every finding, errors included (errors refuse the write unless `reportFindings`). */
  findings: MultiTokenPoolLaneFinding[]
  /**
   * Lanes the write leaves failing closed, with why; `mintCopy` when the lane reads its CCVs from
   * the mint-level copy (2i b3a: `syncPoolGroupMemberCCVs` repairs it, not a lane-copy sync).
   */
  failingClosed: (PoolGroupLaneKey & {
    reason: string
    code: LaneFailsClosed['code']
    mintCopy?: boolean
  })[]
  /** Affected lanes that cannot be read after the write (findings at `failsClosedSeverity`). */
  unreadable: PoolGroupLaneKey[]
  /** keccak256 of every input the guard read for the affected lanes. */
  guardInputsHash: string
  /** The slot the simulation ran at. */
  slot: bigint
  /** `bestEffort`: why the lanes could not be listed or read, so none was judged. */
  unlisted?: string
  /**
   * Lanes a membership rule fails after the write, new or not (S9c): an acknowledgement of a lane
   * that fails closed anyway (`migratePoolGroupLanes`) is not refused as "not failing".
   */
  membershipFailing?: PoolGroupLaneKey[]
  /** Lanes open before the write that a membership rule stops after it (S9c), with the rule. */
  stoppedLanes?: (PoolGroupLaneKey & { code: string; rule: number })[]
  /**
   * Lanes live outbound before the write whose SECURITY engine provides pool data after it and did
   * not before (M4: every send then depends on the engine's answer).
   */
  providerOn?: PoolGroupLaneKey[]
}

/** The long pool data's size for `n` provided bytes (`btp/pool_data.rs`): 192 + n padded to 32. @internal */
export const longPoolDataBytes = (n: number): number => 192 + Math.ceil(n / 32) * 32

const laneKey = (l: PoolGroupLaneKey) => `${l.tokenAddress}:${l.remoteChainSelector}`

/** Addresses one lookup table can serve: a message indexes them with a u8. */
const TABLE_ADDRESSES = 256

/**
 * The typed refusal of a judged unit that does not fit one transaction (`bytes`, when it
 * serialized). When putting its accounts that no passed lookup table holds into one would make it
 * fit, it is the caller's to fix: param `budget.lookupTableAddresses`, `context.missingAddresses`
 * the accounts to add, and for a whole-set writer the record table named (gate 40 finding 1).
 * Otherwise the data itself is too large: param `budget` (an SDK bug when an op builds the unit).
 */
function tooLargeToJudge(
  input: JudgePoolGroupWriteInput,
  bytes: number | undefined,
  cause?: unknown,
): CCTParamsInvalidError {
  const { operation, payer } = input
  const held = new Set(
    (input.lookupTables ?? []).flatMap((t) => t.state.addresses.map((a) => a.toBase58())),
  )
  const signers = new Set(
    input.instructions.flatMap((ix) =>
      ix.keys.filter((k) => k.isSigner).map((k) => k.pubkey.toBase58()),
    ),
  )
  signers.add(payer.toBase58())
  // review G2-4: a v0 message never loads an invoked program from a table, so programs are not
  // asked for
  const invoked = new Set(input.instructions.map((ix) => ix.programId.toBase58()))
  const missing = [
    ...new Set(input.instructions.flatMap((ix) => ix.keys.map((k) => k.pubkey.toBase58()))),
  ].filter((a) => !held.has(a) && !signers.has(a) && !invoked.has(a))
  const hint = recordTableHint(input.instructions)
  // whether the unit fits once the missing accounts are in tables: compiled with tables holding
  // them, 256 each (a table's index is a u8; review G2-4)
  let tableFixes = false
  if (missing.length)
    try {
      const tables = Array.from(
        { length: Math.ceil(missing.length / TABLE_ADDRESSES) },
        (_, i) =>
          new AddressLookupTableAccount({
            key: new PublicKey(Buffer.alloc(32, i + 1)),
            state: {
              deactivationSlot: BigInt('18446744073709551615'),
              lastExtendedSlot: 0,
              lastExtendedSlotStartIndex: 0,
              addresses: missing
                .slice(i * TABLE_ADDRESSES, (i + 1) * TABLE_ADDRESSES)
                .map((a) => new PublicKey(a)),
            },
          }),
      )
      const withTable = new TransactionMessage({
        payerKey: payer,
        recentBlockhash: PLACEHOLDER_BLOCKHASH,
        instructions: [
          ComputeBudgetProgram.setComputeUnitLimit({ units: MAX_COMPUTE_UNIT_LIMIT }),
          ...input.instructions,
        ],
      }).compileToV0Message([...(input.lookupTables ?? []), ...tables])
      tableFixes = new VersionedTransaction(withTable).serialize().length <= PACKET_DATA_SIZE
    } catch {
      // still too large with every account in a table: the data itself does not fit
      tableFixes = false
    }
  const options = { cause: cause instanceof Error ? cause : undefined }
  // review G2-4: a whole-set writer cannot write less; its fix is the record tables
  if (tableFixes || (hint && missing.length))
    return new CCTParamsInvalidError(
      operation,
      'budget.lookupTableAddresses',
      `the write does not fit one transaction${bytes ? ` (${bytes} bytes, above ${PACKET_DATA_SIZE})` : ''}${hint ? " without the pool group's record lookup table" : ''}: ${missing.length} of its accounts are in no lookup table passed${hint || '; put them in a lookup table (createLookupTable, appendToLookupTable) and pass budget.lookupTableAddresses'} (context.missingAddresses lists the accounts to add)`,
      { ...options, context: { missingAddresses: missing } },
    )
  const size = bytes ? ` (${bytes} bytes, above ${PACKET_DATA_SIZE})` : ''
  // one instruction: its own data (a list it writes whole) is too large for any transaction
  if (input.instructions.length === 1)
    return new CCTParamsInvalidError(
      operation,
      'budget',
      `the write does not fit one transaction${size}, even with every account in a lookup table: its instruction data (${input.instructions[0]!.data.length} bytes) is too large; write less in one call (fewer members, chains or entries)`,
      options,
    )
  return new CCTParamsInvalidError(
    operation,
    'budget',
    `the instructions judged together do not fit one transaction to simulate${size}: judge them per transaction (an SDK bug when an op builds them), or split the write`,
    options,
  )
}

/**
 * Simulates a write and returns the post-state of `addresses`.
 * @throws {@link CCTParamsInvalidError} if the program refuses the write (param `authority` on
 *   `Unauthorized`, else `simulation`), with the error name and logs
 */
async function simulateWrite(
  input: JudgePoolGroupWriteInput,
  addresses: readonly PublicKey[],
  minContextSlot: number,
): Promise<{ slot: bigint; accounts: (AccountInfo<Buffer> | null)[] }> {
  const { operation, chain, payer } = input
  let tx: VersionedTransaction
  let bytes: number
  try {
    const message = new TransactionMessage({
      payerKey: payer,
      recentBlockhash: PLACEHOLDER_BLOCKHASH,
      instructions: [
        ComputeBudgetProgram.setComputeUnitLimit({ units: MAX_COMPUTE_UNIT_LIMIT }),
        ...input.instructions,
      ],
    }).compileToV0Message(input.lookupTables ?? [])
    tx = new VersionedTransaction(message)
    bytes = tx.serialize().length
  } catch (cause) {
    // web3.js throws an untyped RangeError far past a packet (live P7-S1), and refuses more than
    // 256 static keys when compiling (review G2-4): a judged unit must fit
    throw tooLargeToJudge(input, undefined, cause)
  }
  // gate 40 round 2 (F-4): web3.js serializes up to its own buffer, above the 1,232-byte packet the
  // RPC refuses with an untyped error; a judged unit must fit the packet
  if (bytes > PACKET_DATA_SIZE) throw tooLargeToJudge(input, bytes)
  const { context, value } = await chain.connection.simulateTransaction(tx, {
    sigVerify: false,
    replaceRecentBlockhash: true,
    // at least the state read as "before", so a later write is not judged on older state
    commitment: 'confirmed',
    minContextSlot,
    accounts: { encoding: 'base64', addresses: addresses.map((a) => a.toBase58()) },
  })
  if (value.err) {
    const code = rawCustomErrorCode(value.err)
    const known = code !== undefined ? poolGroupProgramError(code, value.logs) : undefined
    throw new CCTParamsInvalidError(
      operation,
      known?.name.startsWith('Unauthorized') ? 'authority' : 'simulation',
      `the write fails when simulated: ${known?.text ?? JSON.stringify(value.err)}`,
      {
        context: {
          transactionError: value.err,
          errorCode: code,
          logs: value.logs,
          ...(known && { programError: known.name }),
          ...(known?.recovery && { recovery: known.recovery }),
        },
      },
    )
  }
  // an account the write closes reads back with no lamports (system-owned, empty): it is gone
  const accounts = (value.accounts ?? []).map((a) =>
    a && a.lamports > 0
      ? {
          data: Buffer.from(a.data[0] ?? '', 'base64'),
          owner: new PublicKey(a.owner),
          lamports: a.lamports,
          executable: a.executable,
          rentEpoch: a.rentEpoch ?? 0,
        }
      : null,
  )
  return { slot: BigInt(context.slot), accounts }
}

/** Whether an account (before or after) is one whose state a lane's transfers read. */
/** A mint's pool `State`: its token pause tail (2h G9) is a lane fact of its linked lanes. */
const STATE_DISCRIMINATOR = BorshAccountsCoder.accountDiscriminator('State')

const isLaneAccount = (program: PublicKey, a: AccountInfo<Buffer> | null | undefined) =>
  !!a &&
  a.owner.equals(program) &&
  [...LANE_ACCOUNTS, STATE_DISCRIMINATOR].some((d) => a.data.subarray(0, 8).equals(d))

/** The accounts and the slot they were read at, at `confirmed`. */
async function readBefore(
  chain: SolanaChain,
  keys: readonly PublicKey[],
): Promise<{ slot: number; accounts: (AccountInfo<Buffer> | null)[] }> {
  const accounts: (AccountInfo<Buffer> | null)[] = []
  let slot = 0
  for (let i = 0; i < keys.length; i += 100) {
    const { context, value } = await chain.connection.getMultipleAccountsInfoAndContext(
      keys.slice(i, i + 100),
      'confirmed',
    )
    slot = Math.max(slot, context.slot)
    accounts.push(...value)
  }
  return { slot, accounts }
}

/** The accounts a lane's transfers read, listed or not readable: its PDAs and group chain record. */
function laneAddresses(
  program: PublicKey,
  group: PublicKey,
  mint: PublicKey,
  selector: bigint,
  states: readonly (PoolGroupLaneState | null | Unread)[],
): string[] {
  const named = states.flatMap((s) =>
    s && !isUnread(s) ? [...s.named.values()].map((n) => n.address) : [],
  )
  return [
    deriveTokenPoolChainConfigPda(program, selector, mint),
    deriveTokenPoolChainConfigV2Pda(program, selector, mint),
    poolGroupPdas.groupChain(program, group, selector),
    // the mint's State: its token pause (only `set_token_pause` writes it among the group writes)
    deriveTokenPoolConfigPda(program, mint),
    ...named,
  ].map((a) => a.toBase58())
}

/**
 * A lane the lane check judges as the write leaves it, with the directions open after it:
 * `'live'` (the write makes it live: any error refuses) or `'changed'` (live before and after, with
 * its effective CONNECTION or FEE changed: only errors the lane did not have before refuse, A23).
 */
type CheckedLane = {
  key: PoolGroupLaneKey
  mint: PublicKey
  selector: bigint
  open: ('outbound' | 'inbound')[]
  mode: 'live' | 'changed'
}

/**
 * Whether a raw (non-SDK) error is an RPC rate limit, also when ethers wraps the HTTP 429 in a
 * `CALL_EXCEPTION` ("missing revert data"): its message, cause or `info` names it (S4 review m11).
 */
function isRateLimited(err: unknown): boolean {
  const seen: unknown[] = []
  const text = (v: unknown, depth: number): string => {
    if (depth > 4 || v === null || typeof v !== 'object' || seen.includes(v))
      return typeof v === 'string' || typeof v === 'number' ? String(v) : ''
    seen.push(v)
    return ['message', 'shortMessage', 'code', 'status', 'cause', 'info', 'error', 'body']
      .map((k) => text(Reflect.get(v, k), depth + 1))
      .join(' ')
  }
  return /\b429\b|too many requests|rate limit/i.test(text(err, 0))
}

/** Findings that a fact could not be read: never waived as an error the lane already had. */
const UNREAD_CHECKS: readonly MultiTokenPoolLaneFinding['check'][] = [
  'REMOTE_UNREADABLE',
  'LANE_UNREADABLE',
]

/** Lane checks in flight at once, by default (as the shared planners' `concurrency`). */
const LIVE_CHECK_CONCURRENCY = 4

/**
 * The lane check after a write (the make-live check, and A23): `checkMultiTokenPoolLane` on each
 * lane as the write leaves it (`post`), with the directions open after it as `expectOpen`,
 * `getChain` and no attestations, at most `concurrency` at a time. A `'changed'` lane is checked
 * before the write too, and only its new errors stay errors. A lane the check cannot read (a non-transient SDK
 * error) fails closed as `LANE_UNREADABLE`; transport errors propagate.
 */
async function checkLanesAfter(
  input: JudgePoolGroupWriteInput,
  lanes: readonly CheckedLane[],
  post: PoolGroupPostState,
): Promise<MultiTokenPoolLaneFinding[]> {
  const { operation, chain, program } = input
  const getChain = input.liveCheck?.getChain
  const concurrency = input.liveCheck?.concurrency ?? LIVE_CHECK_CONCURRENCY
  const check = input.checkLane ?? checkSolanaMultiTokenPoolLane
  const findings: MultiTokenPoolLaneFinding[] = []
  for (let i = 0; i < lanes.length; i += concurrency) {
    const chunk = lanes.slice(i, i + concurrency)
    const results = await Promise.all(
      chunk.map(async ({ key, mint, selector, open, mode }) => {
        const params = {
          ...key,
          poolAddress: program.toBase58(),
          expectOpen: open,
          ...(getChain && { getChain }),
        }
        try {
          const { findings: found } = await check(
            operation,
            chain,
            params,
            { program, mint, selector },
            post,
          )
          if (mode === 'live' || !found.some((f) => f.severity === 'error')) return found
          // a lane live before and after: only the errors the write brings refuse (A23)
          // the same fact: the code, the record type and the reason (which names the direction,
          // the pool and the values), never the code alone (S3b N2)
          const fact = (f: MultiTokenPoolLaneFinding) =>
            `${f.check}|${f.recordType ?? ''}|${f.reason}`
          const had = new Set(
            (await check(operation, chain, params, { program, mint, selector })).findings
              .filter((f) => f.severity === 'error')
              .map(fact),
          )
          // a fact that cannot be read is never "the same as before": it fails closed
          return found.map((f) =>
            f.severity === 'error' && had.has(fact(f)) && !UNREAD_CHECKS.includes(f.check)
              ? {
                  ...f,
                  severity: 'warning' as const,
                  reason: `${f.reason} (already so before the write)`,
                }
              : f,
          )
        } catch (err) {
          if (!(err instanceof CCIPError) && isRateLimited(err))
            throw new CCIPHttpError(
              429,
              `a remote RPC rate-limited the lane check of ${laneKey(key)} (the write is not judged): retry, or pass a getChain with another endpoint`,
              { cause: err instanceof Error ? err : undefined },
            )
          if (!(err instanceof CCIPError) || err.isTransient) throw err
          return [
            {
              check: 'LANE_UNREADABLE' as const,
              severity: 'error' as const,
              ...key,
              reason: `the lane could not be checked as the write leaves it (${err.message}): the write is refused`,
            },
          ]
        }
      }),
    )
    findings.push(...results.flat())
  }
  return findings
}

/**
 * The lanes a write creates or links to `group` that a listing before it does not hold: each
 * changed `ChainConfigV2` that names the group after the write.
 */
function lanesJoining(
  program: PublicKey,
  group: PublicKey,
  changed: ReadonlyMap<string, AccountInfo<Buffer> | null>,
  listed: readonly PoolGroupLaneRequest[],
): PoolGroupLaneRequest[] {
  const known = new Set(listed.map((l) => `${l.mint.toBase58()}:${l.selector}`))
  const out: PoolGroupLaneRequest[] = []
  for (const [address, account] of changed) {
    if (!account?.owner.equals(program) || !account.data.subarray(0, 8).equals(LANE_ACCOUNTS[1]!))
      continue
    let lane
    try {
      lane = decodePoolGroupChainConfigV2(account.data, address)
    } catch {
      // a changed account that does not decode is judged through the lanes that read it
      continue
    }
    if (lane.ext?.poolGroupAddress !== group.toBase58()) continue
    const key = `${lane.mint}:${lane.remoteChainSelector}`
    if (known.has(key)) continue
    known.add(key)
    out.push({ mint: new PublicKey(lane.mint), selector: lane.remoteChainSelector })
  }
  return out
}

/** A lane's remote token as stored: compared byte for byte (base58 is case-sensitive, S5 m6). */
function remoteTokenOf(state: PoolGroupLaneState): string {
  return Buffer.from(state.chainConfig.base.remote.tokenAddress.address).toString('hex')
}

/** A lane's remote token in its chain's spelling, for reasons (raw hex when it cannot decode). */
function remoteTokenSpelling(state: PoolGroupLaneState): string {
  const bytes = Buffer.from(state.chainConfig.base.remote.tokenAddress.address)
  try {
    return decodeRemoteAddress(bytes, state.selector)
  } catch {
    return `0x${bytes.toString('hex')}`
  }
}

/**
 * `REMOTE_TOKEN_SHARED` (as EVM, `guards.ts`): a lane open after the write whose remote token is
 * also another lane's of the group on that chain, so the destination cannot tell them apart. An
 * error on a lane the write makes live, or when the write brings the sharing; else a warning.
 */
function sharedRemoteTokens(
  open: readonly { key: PoolGroupLaneKey; state: PoolGroupLaneState; live: boolean }[],
  lanes: readonly {
    r: PoolGroupLaneRequest
    s0: PoolGroupLaneState | null | Unread
    s1: PoolGroupLaneState | null | Unread
  }[],
): MultiTokenPoolLaneFinding[] {
  const tokens = (pick: 's0' | 's1', selector: bigint, except: string) =>
    lanes.flatMap((l) => {
      const s = l[pick]
      return s && !isUnread(s) && s.selector === selector && s.mint.toBase58() !== except
        ? [{ mint: s.mint.toBase58(), token: remoteTokenOf(s) }]
        : []
    })
  return open.flatMap(({ key, state, live }) => {
    const token = remoteTokenOf(state)
    const shared = tokens('s1', key.remoteChainSelector, key.tokenAddress).filter(
      (o) => o.token === token,
    )
    if (!shared.length) return []
    const before = lanes.find(
      (l) =>
        laneKey({ tokenAddress: l.r.mint.toBase58(), remoteChainSelector: l.r.selector }) ===
        laneKey(key),
    )?.s0
    const had =
      !!before &&
      !isUnread(before) &&
      tokens('s0', key.remoteChainSelector, key.tokenAddress).some(
        (o) => o.token === remoteTokenOf(before),
      )
    return [
      {
        check: 'REMOTE_TOKEN_SHARED' as const,
        severity: live || !had ? ('error' as const) : ('warning' as const),
        ...key,
        recordType: 'connection' as const,
        reason: `remote token ${remoteTokenSpelling(state)} is also the remote token of ${shared.map((o) => o.mint).join(', ')} on this chain in the pool group, so the destination cannot tell them apart: give each local token its own remote token${had && !live ? ' (already so before the write)' : ''}`,
      },
    ]
  })
}

/**
 * Runs the post-state guard of one pool-group write: simulates it, reads back the accounts it
 * writes, and judges every lane whose state one of them carries (its `ChainConfig`, `ChainConfigV2`,
 * group chain record or named policy records): A21 dropped trusted remote pools (refused unless in
 * `confirmDropped`), lanes going live (the make-live check: the lane check on each as the write
 * leaves it, whose error findings refuse; only reported with `goingLiveSeverity: 'warning'`), lanes left failing closed now or from a later time (refused, or a warning
 * with `failsClosedSeverity: 'warning'`), and affected lanes that cannot be read
 * (`LANE_UNREADABLE` at the same severity: never passed silently; an accept warns and lists them). Lanes are listed only when
 * the write changes a lane account; that listing needs `getProgramAccounts` and fails closed
 * without it. Fails closed compares the program error, not its text.
 * @throws {@link CCTParamsInvalidError} if the simulation refuses the write, a drop is unconfirmed,
 *   a lane it makes live fails the lane check, or an error finding remains (unless `reportFindings`)
 * @internal
 */
export async function judgePoolGroupWrite(
  input: JudgePoolGroupWriteInput,
): Promise<PoolGroupJudgement> {
  const { operation, chain, program, group } = input
  const writable = [
    ...new Map(
      input.instructions
        .flatMap((ix) => ix.keys)
        .filter((k) => k.isWritable && !k.isSigner)
        .map((k) => [k.pubkey.toBase58(), k.pubkey] as const),
    ).values(),
  ]
  const { slot: beforeSlot, accounts: before } = await readBefore(chain, writable)
  const { slot, accounts: after } = await simulateWrite(input, writable, beforeSlot)
  const changed = new Map<string, AccountInfo<Buffer> | null>()
  writable.forEach((key, i) => {
    const [b, a] = [before[i], after[i]]
    const same = b && a ? b.data.equals(a.data) && b.owner.equals(a.owner) : !b && !a
    if (!same && (isLaneAccount(program, b) || isLaneAccount(program, a)))
      changed.set(key.toBase58(), a ?? null)
  })
  // a lane's ChainConfig carries its bucket state, which every transfer rewrites: the snapshot
  // keeps its configuration only, so a transfer never marks a proposal changed (A23)
  const changedInputs = [...changed.keys()].sort().map((k) => {
    const b = before[writable.findIndex((w) => w.toBase58() === k)]
    return [k, b ? laneAccountConfigHash(b, new PublicKey(k)) : null]
  })
  if (input.scope === 'none') {
    // a write judged as touching no lane only creates or closes lane accounts, never edits one
    // a closed account reads back without lamports (or no longer the program's)
    const edited = writable.find(
      (k, i) =>
        changed.has(k.toBase58()) &&
        isLaneAccount(program, before[i]) &&
        isLaneAccount(program, after[i]) &&
        after[i]!.lamports > 0,
    )
    if (edited)
      throw new CCTParamsInvalidError(
        operation,
        'guards',
        `the write edits the lane account ${edited.toBase58()} in place, which a write that no lane reads must not: report this as an SDK bug`,
      )
  }
  // the chains of the changed group and named records: a lane on one that cannot be read is
  // touched (its named records are unknown), so it is judged failing closed, never skipped (A23)
  const changedSelectors = new Set<bigint>()
  // a changed record whose chain cannot be decoded may be any unreadable lane's
  let changedRecordUnknown = false
  for (const [k, a] of changed) {
    const b = before[writable.findIndex((w) => w.toBase58() === k)]
    for (const acc of [b, a]) {
      const sel = acc ? recordSelector(program, acc) : undefined
      if (sel === null) changedRecordUnknown = true
      else if (sel !== undefined) changedSelectors.add(sel)
    }
  }
  if (!changed.size || input.scope === 'none')
    return {
      affectedLanes: [],
      goingLive: [],
      findings: [],
      failingClosed: [],
      unreadable: [],
      guardInputsHash: canonicalHash({ lanes: [], changed: changedInputs }),
      slot,
    }

  const listAndRead = async () => {
    const listed = input.lanes
      ? [...input.lanes]
      : await listPoolGroupLaneRequests(
          operation,
          chain,
          { program, group },
          {
            fix: 'judging the lanes this write changes needs it; use an RPC that serves getProgramAccounts',
          },
        )
    // lanes the write creates or links to this group are not listed before it: found from the
    // ChainConfigV2 accounts it leaves naming this group
    const requests = [...listed, ...lanesJoining(program, group, changed, listed)]
    const [before, after] = await Promise.all([
      readPoolGroupLaneStates(chain, program, requests),
      readPoolGroupLaneStates(chain, program, requests, { overlay: changed }),
    ])
    return { requests, statesBefore: before, statesAfter: after }
  }
  let read
  try {
    read = await listAndRead()
  } catch (err) {
    if (!input.bestEffort) throw err
    const unlisted = err instanceof Error ? err.message : String(err)
    chain.logger.warn(`${operation}: the lanes this write changes were not judged (${unlisted})`)
    return {
      affectedLanes: [],
      goingLive: [],
      findings: [],
      failingClosed: [],
      unreadable: [],
      guardInputsHash: canonicalHash({ lanes: 'unlisted', changed: changedInputs }),
      slot,
      unlisted,
    }
  }
  const { requests, statesBefore, statesAfter } = read
  const severity = input.failsClosedSeverity ?? 'error'
  const unreadableSeverity = input.unreadableSeverity ?? severity
  const loosens = input.scope === 'loosened' ? loosensRateLimits : undefined
  const rateLimitsOf = (s: PoolGroupLaneState | null | Unread) => {
    if (!s || isUnread(s)) return null
    const sections = laneSectionsFor(s, 'rateLimit')
    return sections && !isUnread(sections) ? sectionRateLimits(sections) : null
  }
  // a RATE_LIMIT section that cannot be read after the write is judged, never taken as a clamp
  const rateLimitUnread = (s: PoolGroupLaneState | null | Unread) =>
    !!s && !isUnread(s) && isUnread(laneSectionsFor(s, 'rateLimit'))
  const findings: MultiTokenPoolLaneFinding[] = []
  const affectedLanes: PoolGroupLaneKey[] = []
  const goingLive: PoolGroupLaneKey[] = []
  const failingClosed: PoolGroupJudgement['failingClosed'] = []
  const unreadable: PoolGroupLaneKey[] = []
  const dropped: MultiTokenPoolInlineRemotePoolDrop[] = []
  const checkedLanes: CheckedLane[] = []
  const ccvChanges: { lane: PoolGroupLaneKey; before: unknown; after: unknown }[] = []
  const inputs: unknown[] = []
  const nothing: LaneView = { pools: [], outbound: false, inbound: false }
  const drainConfirmed = new Set((input.drainConfirmed ?? []).map(laneKey))
  const stopsAcknowledged = new Set((input.membership?.acknowledged ?? []).map(laneKey))
  const stoppedLanes: NonNullable<PoolGroupJudgement['stoppedLanes']> = []
  const providerOn: PoolGroupLaneKey[] = []
  const membershipFailing: PoolGroupLaneKey[] = []
  // lanes open after the write, for the shared remote-token rule below
  const openAfter: { key: PoolGroupLaneKey; state: PoolGroupLaneState; live: boolean }[] = []
  requests.forEach(({ mint, selector }, i) => {
    const key = { tokenAddress: mint.toBase58(), remoteChainSelector: selector }
    const s0 = statesBefore[i] ?? null
    const s1 = statesAfter[i] ?? null
    // 2i b3a: a flagged lane is repaired by the member sync (review B M-1)
    const mintCopy =
      !!s1 && !isUnread(s1) && !!s1.ext && laneOnMintCopy(s1.ext) ? { mintCopy: true } : {}
    // a listed lane is linked to this group: its PDAs and chain record are known even when its
    // state cannot be read, so an unreadable lane is never skipped (it fails closed below)
    const touches =
      laneAddresses(program, group, mint, selector, [s0, s1]).some((a) => changed.has(a)) ||
      (isUnread(s1) && (changedRecordUnknown || changedSelectors.has(selector)))
    if (!touches) return
    affectedLanes.push(key)
    // a RATE_LIMIT write judges only the lanes it loosens: a clamp always builds
    if (
      loosens &&
      !isUnread(s1) &&
      !rateLimitUnread(s1) &&
      !loosens(rateLimitsOf(s0), rateLimitsOf(s1))
    ) {
      inputs.push({ lane: laneKey(key), clamped: true })
      return
    }
    const v0 = viewOf(s0)
    const v1 = viewOf(s1)
    inputs.push({ lane: laneKey(key), before: isUnread(v0) ? { unread: v0.reason } : v0 })
    // LANE_UNREADABLE (a local lane fact), at the fails-closed severity, so an accept (warning) is
    // never blocked by a lane it cannot read
    if (isUnread(v1)) {
      unreadable.push(key)
      findings.push({
        check: 'LANE_UNREADABLE',
        severity: unreadableSeverity,
        ...key,
        reason: `the local lane this write changes cannot be read after it (${v1.reason}), so it is not judged${unreadableSeverity === 'error' ? ': the write is refused' : ': check it with checkMultiTokenPoolLane'}`,
      })
      return
    }
    // a lane unreadable before the write is judged as nothing trusted and nothing live
    const before0 = v0 && !isUnread(v0) ? v0 : nothing
    const after1 = v1 ?? nothing
    if (s1 && !isUnread(s1) && (after1.outbound || after1.inbound))
      openAfter.push({
        key,
        state: s1,
        live: (after1.outbound && !before0.outbound) || (after1.inbound && !before0.inbound),
      })
    if ((after1.outbound && !before0.outbound) || (after1.inbound && !before0.inbound)) {
      goingLive.push(key)
      checkedLanes.push({ key, mint, selector, open: openOf(after1), mode: 'live' })
    } else if (
      (after1.outbound || after1.inbound) &&
      s0 &&
      !isUnread(s0) &&
      s1 &&
      !isUnread(s1) &&
      // CONNECTION and FEE (A23), and SECURITY: the lane check judges its hooks (the accounts
      // they need, an empty enabled allowlist) and measures the send lock budget on the
      // post-state, named records and hook accounts included (S4 review M1)
      ((['connection', 'fee', 'security'] as const).some(
        (cls) => classFingerprint(s0, cls) !== classFingerprint(s1, cls),
      ) ||
        // what a send resolves changed (records, hook accounts): its lock budget is re-measured
        [...laneSendFootprint(s0)].sort().join() !== [...laneSendFootprint(s1)].sort().join())
    )
      checkedLanes.push({ key, mint, selector, open: openOf(after1), mode: 'changed' })
    // a SECURITY source change swaps the lane's CCVs at once (no notice): refused on a lane live
    // before and after unless its effective CCVs are unchanged or the caller confirms it (A23)
    if (
      s0 &&
      !isUnread(s0) &&
      s1 &&
      !isUnread(s1) &&
      (before0.outbound || before0.inbound) &&
      (after1.outbound || after1.inbound) &&
      securitySource(s0) !== securitySource(s1)
    ) {
      const ccvs = { before: effectiveCcvs(s0), after: effectiveCcvs(s1) }
      if (canonicalHash(ccvs.before) !== canonicalHash(ccvs.after))
        ccvChanges.push({ lane: key, ...ccvs })
    }
    // a lane closed after the drain gate: its close drops its pools, which the gate confirms
    const drained = s1 === null && drainConfirmed.has(laneKey(key))
    if (!drained)
      dropped.push(
        ...droppedRemotePools([{ lane: key, before: before0.pools, after: after1.pools }]),
      )
    if (v1?.failsClosed?.some((f) => isMembershipCode(f.code))) membershipFailing.push(key)
    // a code (with its directions) the lane did not fail with before the write
    const failsNow = (v1?.failsClosed ?? []).filter(
      (f) =>
        !before0.failsClosed?.some(
          (b) => b.code === f.code && f.directions.every((d) => b.directions.includes(d)),
        ),
    )
    for (const fails of failsNow) {
      failingClosed.push({ ...key, reason: fails.reason, code: fails.code, ...mintCopy })
      const { check, recordType, fix } = laneFailsClosedFinding(fails.code)
      const what =
        fails.directions.length > 1
          ? 'every transfer'
          : fails.directions[0] === 'outbound'
            ? 'every send'
            : 'every receive'
      // a membership rule (S9c): the stop list the op judged; a lane already closed only warns
      let level = severity
      let note = ''
      if (isMembershipCode(fails.code)) {
        const wasOpen = fails.directions.some((d) => before0[d])
        if (!wasOpen) {
          level = 'warning'
          note = ' (the lane was not open before the write)'
        } else {
          stoppedLanes.push({ ...key, code: fails.code, rule: fails.rule ?? 0 })
          if (stopsAcknowledged.has(laneKey(key))) {
            level = 'warning'
            note = ' (acknowledged)'
          } else if (input.membership?.severity === 'warning') level = 'warning'
        }
      }
      findings.push({
        check,
        severity: level,
        ...key,
        recordType,
        reason: `after the write ${what} on the lane reverts: ${fails.reason}; ${fix}${note}`,
      })
    }
    // 2i-c UD-3 (G2/G14, the `getLaneRecordLevelBatch` analog): a direction this write opens (its
    // pause lifted, or a lane created open) on a lane still missing a record type it needs. The
    // program fails such a lane closed only at quote and send, so the pre-open check is the SDK's;
    // a code the write itself introduced was reported above
    if (!isUnread(s1) && s1) {
      // shut in a direction: paused, or out of the group's membership rules (a lane mode or
      // subset that does not serve it), or absent
      const shut = (state: typeof s0, view: typeof before0, d: 'outbound' | 'inbound') =>
        !state ||
        isUnread(state) ||
        (d === 'outbound' ? lanePauses(state).pausedOutbound : lanePauses(state).pausedInbound) ||
        !!view.failsClosed?.some((f) => isMembershipCode(f.code) && f.directions.includes(d))
      const opened = (['outbound', 'inbound'] as const).filter(
        (d) => shut(s0, before0, d) && !shut(s1, after1, d),
      )
      for (const fails of after1.failsClosed ?? []) {
        if (!RECORD_MISSING_CODES.has(fails.code) || failsNow.includes(fails)) continue
        const directions = fails.directions.filter((d) => opened.includes(d))
        if (!directions.length) continue
        const { check, recordType, fix } = laneFailsClosedFinding(fails.code)
        findings.push({
          check,
          severity,
          ...key,
          recordType,
          reason: `the write opens the lane (${directions.join(' and ')}) while it misses a record it needs: ${fails.reason}; ${fix}. Configure every type before opening it (the program only fails it closed at quote and send)`,
        })
      }
    }
    // M4: a provider turned on for a lane live outbound before (its sends depend on the engine)
    if (s0 && !isUnread(s0) && s1 && !isUnread(s1) && before0.outbound) {
      const [p0, p1] = [laneHasProvider(s0), laneHasProvider(s1)]
      if (p1 === true && p0 === false) {
        providerOn.push(key)
        // Q8: the long pool data grows to 192 + pad32(n): the DestOverhead must carry it
        const fee = laneMergedFee(s1)
        const need = longPoolDataBytes(input.expectedPoolDataBytes ?? 512)
        if (!isUnread(fee) && fee && fee.destBytesOverhead < need)
          findings.push({
            check: 'DEST_BYTES_OVERHEAD_TOO_LOW',
            severity: 'warning',
            ...key,
            recordType: 'destOverhead',
            reason: `the lane's provider makes its sends carry up to ${need} pool-data bytes (192 + ${input.expectedPoolDataBytes ?? 512} padded to 32), above its destination bytes overhead of ${fee.destBytesOverhead}: a send with that much data fails closed at the size check; raise the DestOverhead, or pass expectedPoolDataBytes`,
          })
      }
    }
    if (
      !failsNow.length &&
      !v1?.failsClosed?.length &&
      v1?.failsClosedAt !== undefined &&
      v1.failsClosedAt !== before0.failsClosedAt
    ) {
      const reason = `GroupCcvsNotSynced from ${v1.failsClosedAt}: the lane's CCV copy activates a set its SECURITY record does not (a pending set cancelled or replaced), so every transfer reverts from then until the lane syncs`
      failingClosed.push({ ...key, reason, code: 'GroupCcvsNotSynced', ...mintCopy })
      findings.push({
        check: 'CCVS_NOT_SYNCED',
        severity,
        ...key,
        recordType: 'security',
        reason: `after the write ${reason}; sync the lane`,
      })
    }
  })

  findings.push(
    ...sharedRemoteTokens(
      openAfter,
      requests.map((r, i) => ({ r, s0: statesBefore[i] ?? null, s1: statesAfter[i] ?? null })),
    ),
  )
  assertDropsConfirmed(operation, dropped, input.confirmDropped ?? [])
  const exact = input.membership?.exact
  if (exact) {
    const stopped = new Set(stoppedLanes.map(laneKey))
    const missing = stoppedLanes.filter((l) => !stopsAcknowledged.has(laneKey(l)))
    if (missing.length)
      throw new CCTParamsInvalidError(
        operation,
        exact.param,
        `${exact.what} stops ${missing.length} live lane(s) at once: ${missing.map((l) => `${laneKey(l)} (rule ${l.rule}, ${l.code})`).join(', ')}. Pause each both ways, or list it in ${exact.param} once its remote side stopped sending and no message is in flight`,
        {
          context: {
            lanes: missing.map(({ tokenAddress, remoteChainSelector }) => ({
              tokenAddress,
              remoteChainSelector,
            })),
          },
        },
      )
    const extra = (input.membership?.acknowledged ?? []).filter((l) => !stopped.has(laneKey(l)))
    if (extra.length)
      throw new CCTParamsInvalidError(
        operation,
        exact.param,
        `lists ${extra.map(laneKey).join(', ')}, which the write does not stop: the list is exact`,
        { context: { lanes: extra } },
      )
  }
  const confirmedCcvs = new Set((input.confirmCCVChanges ?? []).map(laneKey))
  const unconfirmedCcvs = ccvChanges.filter((c) => !confirmedCcvs.has(laneKey(c.lane)))
  if (unconfirmedCcvs.length)
    throw new CCTParamsInvalidError(
      operation,
      'confirmCCVChanges',
      `the write changes the SECURITY source of ${unconfirmedCcvs.length} live lane(s) (${unconfirmedCcvs.map((c) => laneKey(c.lane)).join(', ')}), which swaps their CCVs at once, without the notice a schedule gives: in-flight messages may need verifiers that never attested them. Pause the lanes first, or list them in confirmCCVChanges`,
      { context: { ccvChanges: unconfirmedCcvs } },
    )
  for (const c of ccvChanges)
    chain.logger.warn(
      `${operation}: the CCVs of ${laneKey(c.lane)} change at once (confirmed): ${jsonStringify(c.before)} → ${jsonStringify(c.after)}`,
    )
  if (ccvChanges.length) inputs.push({ ccvChanges })
  const lanesToCheck =
    input.laneCheck === 'failsClosed'
      ? []
      : (input.goingLiveSeverity ?? 'error') === 'error'
        ? checkedLanes
        : checkedLanes.filter((l) => l.mode === 'changed')
  if (lanesToCheck.length) {
    const found = await checkLanesAfter(input, lanesToCheck, {
      overlay: changed,
      instructions: input.instructions,
      payer: input.payer,
      ...(input.lookupTables && { lookupTables: input.lookupTables }),
    })
    // a write that must never be blocked (an ownership accept, A22) reports what it changes
    const checked =
      (input.goingLiveSeverity ?? 'error') === 'warning'
        ? found.map((f) =>
            f.severity === 'error'
              ? {
                  ...f,
                  severity: 'warning' as const,
                  reason: `${f.reason} (reported: this write is never blocked)`,
                }
              : f,
          )
        : found
    // a fact the judge already reports on the lane (a CCV copy out of step) is reported once
    const own = new Set(findings.map((f) => `${laneKey(f)}|${f.check}`))
    findings.push(...checked.filter((f) => !own.has(`${laneKey(f)}|${f.check}`)))
    inputs.push({ live: checked.map((f) => [laneKey(f), f.check, f.severity]) })
    const failing = checked.filter((f) => f.severity === 'error')
    if (failing.length && !input.reportFindings)
      throw new CCTParamsInvalidError(
        operation,
        'guards',
        `the lane check fails on ${failing.length} problem(s) as the write leaves the lanes it makes live or whose CONNECTION or FEE it changes: ${failing
          .map((f) => `${f.check} on ${f.tokenAddress} → ${f.remoteChainSelector}: ${f.reason}`)
          .join('; ')}${
          !input.liveCheck?.getChain && failing.some((f) => f.check === 'REMOTE_UNREADABLE')
            ? '. Pass getChain: every remote chain of these lanes must be readable (writes accept no attestations)'
            : ''
        }`,
        { context: { goingLive, findings: failing } },
      )
  }
  if (goingLive.length && (input.goingLiveSeverity ?? 'error') === 'warning')
    chain.logger.warn(
      `${operation}: the write makes ${goingLive.length} lane(s) live (${goingLive.map(laneKey).join(', ')}); check them with checkMultiTokenPoolLane`,
    )
  const errors = findings.filter((f) => f.severity === 'error')
  if (errors.length && !input.reportFindings)
    throw new CCTParamsInvalidError(
      operation,
      'guards',
      `the write would leave ${errors.length} problem(s) on the lanes it changes: ${errors
        .map((f) => `${f.check} on ${f.tokenAddress} → ${f.remoteChainSelector}: ${f.reason}`)
        .join('; ')}`,
      { context: { findings: errors } },
    )
  return {
    affectedLanes,
    goingLive,
    findings,
    failingClosed,
    unreadable,
    guardInputsHash: canonicalHash({ lanes: inputs, changed: changedInputs }),
    slot,
    ...(stoppedLanes.length > 0 && { stoppedLanes }),
    ...(providerOn.length > 0 && { providerOn }),
    ...(membershipFailing.length > 0 && { membershipFailing }),
  }
}

/**
 * The guard options in a stable shape (defaults dropped, lanes and pools sorted, mints canonical,
 * lanes each once),
 * sealed into the snapshot so a re-check judges with the same confirmations.
 * @throws {@link CCTParamsInvalidError} if `confirmDropped` or `confirmCCVChanges` is malformed
 * @internal
 */
export function poolGroupGuardOptionsOf(
  operation: string,
  o: PoolGroupGuardOptions,
): PoolGroupGuardOptions {
  const out: PoolGroupGuardOptions = {}
  if (o.confirmDropped !== undefined) {
    if (!Array.isArray(o.confirmDropped))
      throw new CCTParamsInvalidError(operation, 'confirmDropped', 'must be an array')
    const confirmDropped = sealConfirmDropped(operation, o.confirmDropped, (t, param) =>
      parsePublicKey(operation, param, t).toBase58(),
    )
    if (confirmDropped) out.confirmDropped = confirmDropped
  }
  if (o.confirmCCVChanges !== undefined) {
    if (!Array.isArray(o.confirmCCVChanges))
      throw new CCTParamsInvalidError(operation, 'confirmCCVChanges', 'must be an array')
    const lanes = o.confirmCCVChanges.map((l, i) => {
      const param = `confirmCCVChanges[${i}]`
      const selector: unknown = Reflect.get(Object(l), 'remoteChainSelector')
      if (typeof selector !== 'bigint' || selector < 0n)
        throw new CCTParamsInvalidError(
          operation,
          `${param}.remoteChainSelector`,
          'must be a bigint selector',
        )
      return {
        tokenAddress: parsePublicKey(
          operation,
          `${param}.tokenAddress`,
          Reflect.get(Object(l), 'tokenAddress'),
        ).toBase58(),
        remoteChainSelector: selector,
      }
    })
    const unique = [...new Map(lanes.map((l) => [laneKey(l), l])).values()].sort((a, b) =>
      laneKey(a).localeCompare(laneKey(b)),
    )
    if (unique.length) out.confirmCCVChanges = unique
  }
  return out
}

/**
 * Seals a pool-group write's snapshot: the op's `expected` values plus the sealed guard options, the
 * guard inputs and the ordered transactions' instruction hash. With `expectedSnapshot`, refuses
 * when anything moved (the EVM helper, loaded lazily).
 * @throws {@link CCTStateChangedError} if `expectedSnapshot` no longer holds
 * @throws {@link CCTParamsInvalidError} if `expectedSnapshot` was built by another op or covers
 *   other instructions
 * @internal
 */
export async function sealPoolGroupSnapshot(input: {
  operation: string
  slot: bigint
  expected: Record<string, unknown>
  guardOptions: PoolGroupGuardOptions
  guardInputsHash: string
  calldataHash: string
  expectedSnapshot?: MultiTokenPoolSnapshot
}): Promise<MultiTokenPoolSnapshot> {
  const expected = { ...input.expected, [POOL_GROUP_GUARD_OPTIONS_PATH]: input.guardOptions }
  if (input.expectedSnapshot) {
    // a merged write's instructions differ once the state it merged moved: report the move, not
    // the instructions
    const changed =
      input.expectedSnapshot.operation === input.operation
        ? snapshotChanges(input.expectedSnapshot, {
            guardInputsHash: input.guardInputsHash,
            expected,
          })
        : []
    if (changed.length)
      throw new CCTStateChangedError(
        input.operation,
        `${changed.map((c) => c.path).join(', ')} moved since slot ${input.expectedSnapshot.observedAt}`,
        { context: { changed } },
      )
    assertSnapshotHolds(input.operation, input.expectedSnapshot, {
      calldataHash: input.calldataHash,
      guardInputsHash: input.guardInputsHash,
      expected,
    })
  }
  return sealMultiTokenPoolSnapshot({
    observedAt: input.slot,
    operation: input.operation,
    expected,
    guardInputsHash: input.guardInputsHash,
    calldataHash: input.calldataHash,
  })
}
