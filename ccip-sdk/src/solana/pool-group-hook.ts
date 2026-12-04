/**
 * The hook through which `@chainlink/ccip-sdk/cct/solana` lets core `SolanaChain` read pool-group
 * lanes (multi-token pools), without core importing `cct/`: utility-only and core-only bundles stay
 * free of the CCT code. With nothing registered, core reads every lane as a standard one.
 */

import { Buffer } from 'buffer'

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
  /**
   * Why every send (and fee quote) reverts although the lane is not paused: the program error and
   * its values. The outbound status is then `'incomplete'`, naming the record at fault.
   */
  outboundFailsClosed?: { code: string; reason: string }
  /** Why every receive reverts although the lane is not paused; likewise. */
  inboundFailsClosed?: { code: string; reason: string }
  /**
   * Why faster-than-finality transfers revert in a direction (`FtfRateLimitBucketMissing`), while
   * full-finality ones pass.
   */
  ftfFailsClosed?: { outbound?: string; inbound?: string }
}

/** The pool-group lane resolver `cct/solana` registers. @internal */
export type SolanaPoolGroupResolver = {
  /**
   * Per pool-group lane: its status, and the buckets transfers consume. Per unlinked lane of a mint
   * bound to a pool group (2h, rule 1): its `'incomplete'` status (`MemberLaneNotLinked`), read
   * from `state`, the mint's pool `State` data core already read.
   */
  remoteBuckets: (
    connection: Connection,
    program: PublicKey,
    mint: PublicKey,
    lanes: readonly { selector: bigint; chainConfig: Buffer; override: Buffer | null }[],
    state?: Buffer,
  ) => Promise<Map<bigint, SolanaPoolGroupRemoteView>>
  /**
   * A pool-group lane's allowed finality and fee from its records, or `null` for a standard lane.
   * `failsClosed`: why every send and fee quote of the lane reverts. Faster-than-finality sends
   * that revert (`FtfRateLimitBucketMissing`) keep the record's allowed finality: `remoteBuckets`'
   * `ftfFailsClosed` carries their reason, which the send pre-flight refuses with.
   */
  laneConfig: (
    connection: Connection,
    program: PublicKey,
    mint: PublicKey,
    selector: bigint,
    chainConfig: Buffer,
  ) => Promise<{
    allowedFinalityConfig?: { flags: number; blockDepth: number }
    tokenTransferFeeConfig?: TokenTransferFeeConfig
    failsClosed?: { code: string; reason: string }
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

/** `ChainConfig` marker of a lane whose `ChainConfigV2` carries a tail: sha256("ccip_tokenpool:lane_extended")[..8]. @internal */
export const LANE_LINKED_MARKER = Buffer.from('9addeb7061135af4', 'hex')
/** `ChainConfig` marker of a group-driven lane: sha256("ccip_tokenpool:lane_group_driven")[..8]. @internal */
export const LANE_DRIVEN_MARKER = Buffer.from('081f1f6e7b0e9308', 'hex')

/**
 * `ChainConfig::INIT_SPACE`: the remote config (pool vec prefix 4, token address 4 + 64, decimals 1)
 * and two rate-limit buckets (tokens 8, last updated 8, config: enabled 1, capacity 8, rate 8).
 */
const CHAIN_CONFIG_INIT_SPACE = 4 + 4 + 64 + 1 + 2 * (8 + 8 + 17)

/**
 * The standard length of a `ChainConfig` (`ChainConfig::standard_len`): the discriminator, the init
 * space and each remote pool address (4 + its length), read from the raw data; `undefined` when
 * the data is too short to hold the pool list.
 * @internal
 */
export function chainConfigStandardLength(chainConfig: Buffer): number | undefined {
  let at = 8
  if (chainConfig.length < at + 4) return undefined
  const count = chainConfig.readUInt32LE(at)
  at += 4
  let pools = 0
  for (let i = 0; i < count; i++) {
    if (chainConfig.length < at + 4) return undefined
    const len = chainConfig.readUInt32LE(at)
    pools += 4 + len
    at += 4 + len
  }
  return 8 + CHAIN_CONFIG_INIT_SPACE + pools
}

/**
 * Whether a lane's `ChainConfig` data carries a pool-group marker where the program reads it
 * (`ChainConfig::marker`): right after the standard length, the data exactly 8 bytes longer. No RPC.
 * @internal
 */
export function hasPoolGroupMarker(chainConfig: Buffer): boolean {
  const len = chainConfigStandardLength(chainConfig)
  if (len === undefined || chainConfig.length !== len + 8) return false
  const marker = chainConfig.subarray(len)
  return marker.equals(LANE_LINKED_MARKER) || marker.equals(LANE_DRIVEN_MARKER)
}

const warned = new Set<string>()

/**
 * Warns once per lane when no resolver is registered and the lane's `ChainConfig` (already read)
 * marks it as a pool-group lane: the send pre-flight then reads it as a standard one.
 * @internal
 */
export function warnUnresolvedPoolGroupLane(
  logger: { warn: (...args: unknown[]) => void },
  lane: { tokenPool: string; mint: string; remoteChainSelector: bigint; chainConfig: Buffer },
): void {
  if (registered || !hasPoolGroupMarker(lane.chainConfig)) return
  const key = `${lane.tokenPool}:${lane.mint}:${lane.remoteChainSelector}`
  if (warned.has(key)) return
  warned.add(key)
  logger.warn(
    `the lane of ${lane.mint} toward ${lane.remoteChainSelector} may be a pool-group lane; import @chainlink/ccip-sdk/cct/solana for the full pre-flight (without it the lane is read as a standard one: its own buckets, fee and finality, no pause check)`,
  )
}
