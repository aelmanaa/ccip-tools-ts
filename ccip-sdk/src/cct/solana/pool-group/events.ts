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
import type { PublicKey } from '@solana/web3.js'

import type { BaseTokenPoolGroups } from '../../../solana/idl/pool-groups-5c9cfb9/BASE_TOKEN_POOL.ts'
import type { SolanaTransaction } from '../../../solana/index.ts'
import { POOL_GROUPS_PROGRAM_IDL } from './program.ts'

type Events = IdlEvents<BaseTokenPoolGroups>

/** One decoded pool-group event, by name (the IDL's events). @internal */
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
export const POOL_GROUP_LOG_EVENTS = ['LaneRateLimitConsumed', 'LaneReleaseSaturated'] as const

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
