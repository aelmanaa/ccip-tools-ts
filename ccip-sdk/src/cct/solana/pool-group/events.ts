/**
 * Decodes the pool-groups program's events from a transaction (S8 §2.5). No new parser: core's
 * `getTransaction` already turns `emit_cpi!` self-CPI payloads (inner instructions, with the event
 * authority checked) and `emit!` log lines (`Program data:`) into parsed logs carrying their event
 * tag as the first topic; both are decoded here with Anchor's `BorshEventCoder` over the vendored
 * IDL, as the `ListUpdated` reader does.
 *
 * @packageDocumentation
 */

import { type IdlEvents, BorshEventCoder } from '@coral-xyz/anchor'
import { type PublicKey, PublicKey as Key } from '@solana/web3.js'

import type { BaseTokenPoolGroups } from '../../../solana/idl/pool-groups-c8169a8/BASE_TOKEN_POOL.ts'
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
  }
}[keyof Events]

/** A {@link PoolGroupEvent} before its log index is known (distributes over the union). */
type PoolGroupEventBody = PoolGroupEvent extends infer E
  ? E extends PoolGroupEvent
    ? Omit<E, 'index'>
    : never
  : never

/** The events a transaction that worked emits as log lines (`emit!`), not as self-CPIs. */
export const POOL_GROUP_LOG_EVENTS = [
  'LaneRateLimitConsumed',
  'LaneReleaseSaturated',
  'MemberLaneCountSaturated',
] as const

const eventCoder = new BorshEventCoder(POOL_GROUPS_PROGRAM_IDL)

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
      continue
    }
    if (event && isPoolGroupEvent(event)) out.push({ ...event, index: log.index })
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
      check: 'LANE_UNREADABLE',
      severity: 'warning',
      tokenAddress: '',
      remoteChainSelector: BigInt(d.remoteChainSelector.toString()),
      reason: `LaneReleaseSaturated: the chain record of ${target} released a lane demand (${d.demand.toString()}) above its lane total (${d.laneTotal.toString()}), so the total was clamped at zero; its lane accounting drifted: recount it (getPoolGroupParityStatus laneTotalDrift) and report it`,
    }
  }
  if (event.name === 'MemberLaneCountSaturated') {
    const d = event.data
    return {
      check: 'LANE_UNREADABLE',
      severity: 'warning',
      tokenAddress: key(d.mint),
      remoteChainSelector: 0n,
      reason: `MemberLaneCountSaturated: the counted hand-linked lanes of ${key(d.mint)} in pool group ${key(d.group)} were released below zero and clamped; its membership accounting drifted: report it`,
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
 * The warning for a landed transaction whose events cannot be read. Its check id is
 * `LANE_UNREADABLE` with the reason prefixed `EVENTS_UNREAD:` until the shared lane-check ids gain
 * `EVENTS_UNREAD` (routed with the Q12 diff).
 * @internal
 */
export function eventsUnreadFinding(hash: string, cause: unknown): MultiTokenPoolLaneFinding {
  return {
    check: 'LANE_UNREADABLE',
    severity: 'warning',
    tokenAddress: '',
    remoteChainSelector: 0n,
    reason: `EVENTS_UNREAD: the events of the landed transaction ${hash} could not be read (${cause instanceof Error ? cause.message : String(cause)}): read them with getPoolGroupTransactionEvents`,
  }
}
