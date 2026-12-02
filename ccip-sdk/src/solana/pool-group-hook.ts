/**
 * The hook through which `@chainlink/ccip-sdk/cct/solana` lets core `SolanaChain` read pool-group
 * lanes (multi-token pools), without core importing `cct/`: utility-only and core-only bundles stay
 * free of the CCT code. With nothing registered, core reads every lane as a standard one.
 */

import type { Buffer } from 'buffer'

import type { Connection, PublicKey } from '@solana/web3.js'

import type { LaneStatus, RateLimiterState, TokenTransferFeeConfig } from '../chain.ts'

/** What the send pre-flight reads for one pool-group lane. @internal */
export type SolanaPoolGroupRemoteView = {
  /** The buckets transfers consume when RATE_LIMIT comes from a policy record, else `null`. */
  buckets: {
    outbound: RateLimiterState
    inbound: RateLimiterState
    fastOutbound: RateLimiterState
    fastInbound: RateLimiterState
  } | null
  /** The lane's status each way. */
  outboundStatus: LaneStatus
  /** The lane's status inbound. */
  inboundStatus: LaneStatus
}

/** The pool-group lane resolver `cct/solana` registers. @internal */
export type SolanaPoolGroupResolver = {
  /** Per pool-group lane: its status, and the buckets transfers consume. */
  remoteBuckets: (
    connection: Connection,
    program: PublicKey,
    mint: PublicKey,
    lanes: readonly { selector: bigint; chainConfig: Buffer; override: Buffer | null }[],
  ) => Promise<Map<bigint, SolanaPoolGroupRemoteView>>
  /** A pool-group lane's allowed finality and fee from its records, or `null` for a standard lane. */
  laneConfig: (
    connection: Connection,
    program: PublicKey,
    mint: PublicKey,
    selector: bigint,
    chainConfig: Buffer,
  ) => Promise<{
    allowedFinalityConfig?: { flags: number; blockDepth: number }
    tokenTransferFeeConfig?: TokenTransferFeeConfig
  } | null>
}

let registered: SolanaPoolGroupResolver | undefined

/**
 * Registers the pool-group lane resolver (done by `@chainlink/ccip-sdk/cct/solana` when imported).
 * @param resolver - The resolver; replaces any earlier one.
 * @internal
 */
export function registerSolanaPoolGroupResolver(resolver: SolanaPoolGroupResolver): void {
  registered = resolver
}

/** The registered resolver, or `undefined` (every lane read as standard). @internal */
export function solanaPoolGroupResolver(): SolanaPoolGroupResolver | undefined {
  return registered
}
