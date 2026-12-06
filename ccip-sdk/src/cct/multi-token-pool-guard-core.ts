/**
 * Family-neutral pieces of the multi-token pool guards, shared by the EVM PoolConfigManager guard and
 * the Solana pool-group guard: the remote chain a lane's remote side is read on (or why it cannot be),
 * the attestation rules, the snapshot comparison, and the rate limit loosening rule. Each family
 * reads its own chains; nothing here reads one.
 *
 * @packageDocumentation
 */

import type { Chain, ChainGetter, TransferDirection } from '../chain.ts'
import { ChainFamily } from '../networks.ts'
import { canonicalHash } from './canonical.ts'
import { type CCTStateChange, CCTParamsInvalidError, CCTStateChangedError } from './errors.ts'
import {
  type MultiTokenPoolRateLimits,
  type MultiTokenPoolRemoteAttestation,
  type MultiTokenPoolSnapshot,
  effectiveRateLimit,
} from './multi-token-pool.ts'
import { laneFamilyOf } from './remote-address.ts'

/**
 * Both transfer directions, outbound first: also `IPoolV2.MessageDirection` on chain (`Outbound` is 0,
 * `Inbound` is 1), so an index here is the ABI value.
 * @internal
 */
export const TRANSFER_DIRECTIONS = [
  'outbound',
  'inbound',
] as const satisfies readonly TransferDirection[]

/** Longest an attestation may be valid for. @internal */
export const MAX_ATTESTATION_SECONDS = 24n * 60n * 60n

/** A remote family the SDK reads the remote side of (attestations are refused for it). */
const READABLE_FAMILIES: ReadonlySet<string> = new Set([ChainFamily.EVM, ChainFamily.Solana])
/** Families that always need `getChain`, readable or not yet: attestations never stand in for them. */
const GET_CHAIN_FAMILIES: ReadonlySet<string> = new Set([ChainFamily.EVM, ChainFamily.Solana])

/**
 * Resolves the remote chain, or explains why it cannot be read; a `getChain` rejection is kept as the
 * fact's `cause`.
 * @internal
 */
export async function remoteChainOf(
  { getChain }: { getChain?: ChainGetter },
  remoteChainSelector: bigint,
): Promise<Chain | { status: 'unknown'; reason: string; cause?: unknown }> {
  const family = laneFamilyOf(remoteChainSelector)
  if (family === undefined)
    return {
      status: 'unknown',
      reason: `remote chain selector ${remoteChainSelector} is not a known CCIP chain`,
    }
  if (!READABLE_FAMILIES.has(family))
    return {
      status: 'unknown',
      reason: `the SDK cannot read the remote side of a ${family} lane yet${GET_CHAIN_FAMILIES.has(family) ? '' : '; supply a remoteAttestations entry'}`,
    }
  if (!getChain)
    return {
      status: 'unknown',
      reason: `pass getChain to read the remote ${family} side of the lane`,
    }
  // a getter that cannot serve the chain leaves the side unread: fail closed, as with no getter
  return getChain(remoteChainSelector).catch((err: unknown) => ({
    status: 'unknown' as const,
    reason: `getChain could not serve ${family} chain ${remoteChainSelector}: ${err instanceof Error ? err.message : String(err)}`,
    cause: err,
  }))
}

/**
 * Checks an attestation against the attestation rules; returns why it is refused, or `undefined`.
 * @internal
 */
export function attestationRefusal(
  a: MultiTokenPoolRemoteAttestation,
  { now, makesLive }: { now: bigint; makesLive?: boolean },
): string | undefined {
  const family = laneFamilyOf(a.remoteChainSelector)
  if (makesLive) return 'a check that makes lanes live always reads the remote side'
  if (family !== undefined && GET_CHAIN_FAMILIES.has(family))
    return `${family} remotes are read with getChain; an attestation never stands in for them`
  if (now > a.validUntil) return `it expired at ${a.validUntil}`
  if (a.validUntil - a.attestedAt > MAX_ATTESTATION_SECONDS) return 'its validity exceeds 24 hours'
  if (a.attestedAt > now) return 'it is attested in the future'
  return undefined
}

/**
 * What moved between a snapshot and the state now: each kept value whose canonical form differs, and
 * the guard inputs. Non-throwing; the snapshot check reports it, {@link assertSnapshotHolds} throws.
 * @internal
 */
export function snapshotChanges(
  snapshot: MultiTokenPoolSnapshot,
  current: { guardInputsHash: string; expected: Record<string, unknown> },
  tolerate?: (change: CCTStateChange) => boolean,
): CCTStateChange[] {
  const changed: CCTStateChange[] = []
  const paths = new Set([...Object.keys(snapshot.expected), ...Object.keys(current.expected)])
  for (const path of [...paths].sort())
    if (canonicalHash([snapshot.expected[path]]) !== canonicalHash([current.expected[path]]))
      changed.push({ path, expected: snapshot.expected[path], actual: current.expected[path] })
  if (snapshot.guardInputsHash !== current.guardInputsHash)
    changed.push({
      path: 'guardInputsHash',
      expected: snapshot.guardInputsHash,
      actual: current.guardInputsHash,
    })
  return tolerate ? changed.filter((c) => !tolerate(c)) : changed
}

/**
 * Refuses a snapshot that another op built, that covers other calldata, or whose guard inputs or
 * kept values have moved.
 * @throws {@link CCTStateChangedError} listing what moved
 * @internal
 */
export function assertSnapshotHolds(
  operation: string,
  snapshot: MultiTokenPoolSnapshot,
  current: { calldataHash: string; guardInputsHash: string; expected: Record<string, unknown> },
  tolerate?: (change: CCTStateChange) => boolean,
): void {
  if (snapshot.operation !== operation)
    throw new CCTParamsInvalidError(
      operation,
      'expectedSnapshot',
      `was built by ${snapshot.operation}, not ${operation}: pass the snapshot this op returned`,
    )
  if (snapshot.calldataHash !== current.calldataHash)
    throw new CCTParamsInvalidError(
      operation,
      'expectedSnapshot',
      'covers other calldata: pass the snapshot built with these exact params',
    )
  const changed = snapshotChanges(snapshot, current, tolerate)
  if (changed.length)
    throw new CCTStateChangedError(
      operation,
      `${changed.map((c) => c.path).join(', ')} moved since block ${snapshot.observedAt}`,
      { context: { changed } },
    )
}

/**
 * Whether a write loosens a lane's rate limits: the limit any transfer consumes (each direction, each
 * finality, through {@link effectiveRateLimit}: a disabled fast-finality bucket falls back to the
 * default one) is no longer enforced, or has more capacity or rate (lifting a stop included). A lane
 * gaining its record counts, and so does a lane left with none (its transfers would revert:
 * `RECORD_MISSING` must be judged). Enforcing a limit that was not, lowering one, or stopping does
 * not loosen.
 * @internal
 */
export function loosensRateLimits(
  before: MultiTokenPoolRateLimits | null,
  after: MultiTokenPoolRateLimits | null,
): boolean {
  if (!after || !before) return before !== after
  return TRANSFER_DIRECTIONS.some((direction) =>
    [false, true].some((fastFinality) => {
      const b = effectiveRateLimit(before, direction, fastFinality)
      const a = effectiveRateLimit(after, direction, fastFinality)
      if (!a.enabled) return b.enabled
      if (!b.enabled) return false
      return a.capacity > b.capacity || a.rate > b.rate
    }),
  )
}
