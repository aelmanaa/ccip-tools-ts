/**
 * Decodes the pool-groups program's events from a transaction (S8 §2.5). No new parser: core's
 * `getTransaction` already turns `emit_cpi!` self-CPI payloads (inner instructions, with the event
 * authority checked) and `emit!` log lines (`Program data:`) into parsed logs carrying their event
 * tag as the first topic; both are decoded here with Anchor's `BorshEventCoder` over the vendored
 * IDL, as the `ListUpdated` reader does.
 *
 * @packageDocumentation
 */

import { Buffer } from 'buffer'

import { type IdlEvents, BorshEventCoder, eventDiscriminator } from '@coral-xyz/anchor'
import { type PublicKey, PublicKey as Key } from '@solana/web3.js'

import type { BaseTokenPoolGroups } from '../../../solana/idl/pool-groups-19508f7/BASE_TOKEN_POOL.ts'
import type { SolanaChain, SolanaTransaction } from '../../../solana/index.ts'
import { withRetry } from '../../../utils.ts'
import type { MultiTokenPoolLaneFinding } from '../../multi-token-pool.ts'
import { POOL_GROUPS_PROGRAM_IDL } from './program.ts'

type Events = IdlEvents<BaseTokenPoolGroups>

/**
 * One event the pool-groups program emitted in a landed transaction, by name, with its fields as the
 * vendored IDL decodes them (keys as `PublicKey`, integers as `BN`). Write results carry them in log
 * order (`events`).
 */
export type PoolGroupEvent = {
  [K in keyof Events]: {
    /** The event name. */
    name: K
    /** Its fields, as the IDL decodes them. */
    data: Events[K]
    /** The log index in the transaction. */
    index: number
    /**
     * A `MintCcvsSynced` a pre-2i-e writer emitted (no `entries_dropped`, chainlink-ccip-solana
     * 9aa10b7 or older): decoded with an empty `entriesDropped` (S-2 fallback). Absent otherwise.
     */
    pre2iE?: true
  }
}[keyof Events]

/** A {@link PoolGroupEvent} before its log index is known (distributes over the union). */
type PoolGroupEventBody = PoolGroupEvent extends infer E
  ? E extends PoolGroupEvent
    ? Omit<E, 'index' | 'pre2iE'>
    : never
  : never

/**
 * The events a transaction that worked emits as log lines (`emit!`), not as self-CPIs.
 * `LaneRateLimitConsumed` is 2h only: a 2i program (P-T a16) emits the four
 * {@link POOL_GROUP_RATE_LIMIT_EVENTS} by self-CPI instead, and keeps the struct for old slots.
 */
export const POOL_GROUP_LOG_EVENTS = [
  'LaneRateLimitConsumed',
  'LaneReleaseSaturated',
  'MemberLaneCountSaturated',
] as const

/**
 * The 2i rate-limit events (P-T a16, EVM's four `*RateLimitConsumed` plus the lane's `group`), one
 * per linked transfer, emitted by self-CPI before its `LockedOrBurned` / `ReleasedOrMinted`.
 */
export const POOL_GROUP_RATE_LIMIT_EVENTS = [
  'OutboundRateLimitConsumed',
  'InboundRateLimitConsumed',
  'FastFinalityOutboundRateLimitConsumed',
  'FastFinalityInboundRateLimitConsumed',
] as const

/** One of {@link POOL_GROUP_RATE_LIMIT_EVENTS}. */
type RateLimitEvent = Extract<
  PoolGroupEvent,
  { name: (typeof POOL_GROUP_RATE_LIMIT_EVENTS)[number] }
>
/** A transfer event a rate-limit event joins. */
type TransferEvent = Extract<PoolGroupEvent, { name: 'LockedOrBurned' | 'ReleasedOrMinted' }>

const isRateLimitEvent = (e: PoolGroupEvent): e is RateLimitEvent =>
  (POOL_GROUP_RATE_LIMIT_EVENTS as readonly string[]).includes(e.name)

/**
 * The 2i join rule (design 25 §2.3): each rate-limit event pairs with the next `LockedOrBurned`
 * (outbound) or `ReleasedOrMinted` (inbound) of the same program with the same mint and amount, so
 * an indexer learns the group of a transfer whose own event has no group field (EVM's layout).
 *
 * @param events - The program's events of one transaction, in log order.
 * @returns The pairs found, and the transfer events no rate-limit event preceded (a linked transfer
 *   on a 2i program always has one; an unlinked lane or a 2h program has none).
 * @internal
 */
export function joinPoolGroupRateLimitEvents(events: readonly PoolGroupEvent[]): {
  pairs: { rateLimit: RateLimitEvent; transfer: TransferEvent }[]
  unpaired: TransferEvent[]
} {
  const pairs: { rateLimit: RateLimitEvent; transfer: TransferEvent }[] = []
  const unpaired: TransferEvent[] = []
  let pending: RateLimitEvent | undefined
  for (const e of events) {
    if (isRateLimitEvent(e)) {
      pending = e
      continue
    }
    if (e.name !== 'LockedOrBurned' && e.name !== 'ReleasedOrMinted') continue
    const outbound = e.name === 'LockedOrBurned'
    const matches =
      pending &&
      pending.name.includes('Outbound') === outbound &&
      pending.data.mint.equals(e.data.mint) &&
      pending.data.amount.eq(e.data.amount)
    if (pending && matches) pairs.push({ rateLimit: pending, transfer: e })
    else unpaired.push(e)
    pending = undefined
  }
  return { pairs, unpaired }
}

const eventCoder = new BorshEventCoder(POOL_GROUPS_PROGRAM_IDL)

/** `MintCcvsSynced`'s Anchor event tag. */
const MINT_CCVS_SYNCED_TAG = Buffer.from(eventDiscriminator('MintCcvsSynced'))

/**
 * S-2 (review 46-B §2.2): a `MintCcvsSynced` emitted before 2i-e lacks the trailing
 * `entries_dropped` (`Vec<u64>`), so the 2i-e IDL reads past its end. Such an event (a local ledger
 * of a 9aa10b7 binary: 9aa10b7 was never deployed) decodes again with 4 zero bytes appended, an
 * empty `entries_dropped`, as the program's Go fixture does (`parseSyncedAnyVersion`).
 */
function decodePre2iE(
  data: string,
): Extract<PoolGroupEventBody, { name: 'MintCcvsSynced' }> | null {
  const bytes = Buffer.from(data, 'base64')
  if (!bytes.subarray(0, 8).equals(MINT_CCVS_SYNCED_TAG)) return null
  let event
  try {
    event = eventCoder.decode(Buffer.concat([bytes, Buffer.alloc(4)]).toString('base64'))
  } catch {
    return null
  }
  if (!event || !isPoolGroupEvent(event) || event.name !== 'MintCcvsSynced') return null
  // review 48 n-3: only an event that ends exactly where `entries_dropped` would start
  const d = event.data
  const list = (xs: readonly unknown[]) => 4 + 8 * xs.length
  const pre2iELength =
    8 +
    32 +
    32 +
    1 +
    (d.policy ? 32 : 0) +
    list(d.changedChains) +
    1 +
    2 +
    list(d.lanesOnMintCopy) +
    list(d.lanesOffMintCopy) +
    list(d.lanesOverCapacity)
  return pre2iELength === bytes.length && d.entriesDropped.length === 0 ? event : null
}

/** Whether a decoded event is one of the IDL's (narrows the coder's untyped result). */
function isPoolGroupEvent(event: { name: string; data: unknown }): event is PoolGroupEventBody {
  return POOL_GROUPS_PROGRAM_IDL.events.some((e) => e.name === event.name)
}

/**
 * Every pool-group event of `program` in a transaction, in log order: the self-CPI events
 * (`emit_cpi!`, most events) and the log events (`emit!`: {@link POOL_GROUP_LOG_EVENTS}). Logs of
 * other programs, and data the coder does not recognize, are skipped.
 *
 * @param tx - The transaction as core `SolanaChain.getTransaction` returns it.
 * @param program - The pool-groups program.
 * @returns The decoded events.
 * @internal
 */
export function decodePoolGroupEvents(
  tx: Pick<SolanaTransaction, 'logs'>,
  program: PublicKey,
): PoolGroupEvent[] {
  const out: PoolGroupEvent[] = []
  const address = program.toBase58()
  for (const log of tx.logs) {
    if (log.address !== address || typeof log.data !== 'string' || !log.topics.length) continue
    let event
    try {
      event = eventCoder.decode(log.data)
    } catch {
      event = null
    }
    const pre = event ? null : decodePre2iE(log.data)
    if (pre) out.push({ ...pre, index: log.index, pre2iE: true })
    else if (event && isPoolGroupEvent(event)) out.push({ ...event, index: log.index })
  }
  return out
}

/**
 * The warning a landed accounting anomaly gives (S9 §2.11): `LaneReleaseSaturated` (a lane total
 * released below zero, clamped) and `MemberLaneCountSaturated` (a member's counted-lane total
 * released below zero, clamped). Both are `emit!` log events; the write landed, so they are
 * warnings, never errors. `null` for every other event.
 * @internal
 */
export function poolGroupEventWarning(event: PoolGroupEvent): MultiTokenPoolLaneFinding | null {
  const key = (k: unknown) => (k instanceof Key ? k.toBase58() : String(k))
  if (event.name === 'LaneReleaseSaturated') {
    const d = event.data
    const target = d.policy ? `named policy ${key(d.policy)}` : `pool group ${key(d.group)}`
    return {
      check: 'LANE_COUNT_DRIFT',
      severity: 'warning',
      tokenAddress: '',
      remoteChainSelector: BigInt(d.remoteChainSelector.toString()),
      reason: `LaneReleaseSaturated: the chain record of ${target} released a lane demand (${d.demand.toString()}) above its lane total (${d.laneTotal.toString()}), so the total was clamped at zero; its lane accounting drifted: recount it (getPoolGroupParityStatus laneTotalDrift) and report it`,
    }
  }
  if (event.name === 'MemberLaneCountSaturated') {
    const d = event.data
    return {
      check: 'LANE_COUNT_DRIFT',
      severity: 'warning',
      tokenAddress: key(d.mint),
      remoteChainSelector: 0n,
      reason: `MemberLaneCountSaturated: the counted hand-linked lanes of ${key(d.mint)} in pool group ${key(d.group)} were released below zero and clamped; its membership accounting drifted: report it`,
    }
  }
  if (event.name === 'RegistryCountSaturated') {
    return {
      check: 'LANE_COUNT_DRIFT',
      severity: 'warning',
      tokenAddress: '',
      remoteChainSelector: 0n,
      reason: `RegistryCountSaturated: the bound-member count of pool group ${key(event.data.group)} was already 0 when a member left, so it stayed 0; its membership accounting drifted: report it`,
    }
  }
  if (event.name === 'PolicyEngineLeftAttached') {
    const d = event.data
    const where = d.policy
      ? `named policy ${key(d.policy)}`
      : d.remoteChainSelector
        ? `chain ${d.remoteChainSelector.toString()} of pool group ${key(d.group)}`
        : `the default of pool group ${key(d.group)}`
    return {
      check: 'HOOK_CHANGED',
      severity: 'warning',
      tokenAddress: '',
      remoteChainSelector: d.remoteChainSelector ? BigInt(d.remoteChainSelector.toString()) : 0n,
      reason: `PolicyEngineLeftAttached: the owner's skip_detach left policy engine ${key(d.engine.program)} attached for ${where}; detach it on the engine's side if it keeps state for the pool`,
    }
  }
  return null
}

/** Transactions read back at once (`getTransaction`), as the write guard's lane checks chunk. */
const EVENT_READ_CONCURRENCY = 4

/**
 * The pool-group events of landed transactions, read back with core `getTransaction` (S9 §2.11),
 * and the warnings they carry ({@link poolGroupEventWarning}). A record the RPC does not serve yet
 * (`null` right after confirmation) is retried briefly (`withRetry`, 3 attempts); a transaction
 * whose record still cannot be read gives a warning naming it (`EVENTS_UNREAD`), never an error: the
 * write landed. At most 4 reads run at once.
 * @param chain - The chain.
 * @param program - The pool-groups program.
 * @param hashes - The landed transaction signatures, in order.
 * @returns The events in transaction then log order, and the warnings.
 * @internal
 */
export async function landedPoolGroupEvents(
  chain: Pick<SolanaChain, 'getTransaction'> & Partial<Pick<SolanaChain, 'logger'>>,
  program: PublicKey,
  hashes: readonly string[],
  retry: { maxAttempts?: number; initialDelayMs?: number } = {},
): Promise<{ events: PoolGroupEvent[]; findings: MultiTokenPoolLaneFinding[] }> {
  const read = async (hash: string) => {
    try {
      const tx = await withRetry(() => chain.getTransaction(hash), {
        maxAttempts: retry.maxAttempts ?? 3,
        initialDelayMs: retry.initialDelayMs ?? 500,
        maxDelayMs: 2_000,
        respectRetryAfterHint: false,
        logger: chain.logger ?? { debug: () => {}, warn: () => {} },
      })
      return { ok: true as const, tx }
    } catch (cause) {
      return { ok: false as const, cause }
    }
  }
  const reads: Awaited<ReturnType<typeof read>>[] = []
  for (let i = 0; i < hashes.length; i += EVENT_READ_CONCURRENCY)
    reads.push(...(await Promise.all(hashes.slice(i, i + EVENT_READ_CONCURRENCY).map(read))))
  const events: PoolGroupEvent[] = []
  const findings: MultiTokenPoolLaneFinding[] = []
  reads.forEach((r, i) => {
    if (!r.ok) {
      findings.push(eventsUnreadFinding(hashes[i]!, r.cause))
      return
    }
    for (const event of decodePoolGroupEvents(r.tx, program)) {
      events.push(event)
      const warning = poolGroupEventWarning(event)
      if (warning) findings.push(warning)
    }
  })
  return { events, findings }
}

/**
 * The warning for a landed transaction whose events cannot be read (`EVENTS_UNREAD`).
 * @internal
 */
export function eventsUnreadFinding(hash: string, cause: unknown): MultiTokenPoolLaneFinding {
  return {
    check: 'EVENTS_UNREAD',
    severity: 'warning',
    tokenAddress: '',
    remoteChainSelector: 0n,
    reason: `the events of the landed transaction ${hash} could not be read (${cause instanceof Error ? cause.message : String(cause)}): read them with getPoolGroupTransactionEvents`,
  }
}
