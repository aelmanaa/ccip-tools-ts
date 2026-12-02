/**
 * The post-state rules of a lane-affecting PCM write, evaluated on projected lanes.
 *
 * Pure: the lanes come from the projection, the facts the projection cannot know (remote side,
 * hook callers, provider data) are supplied, and the result is findings. The framework that reads
 * the state and the facts, and refuses on an error finding, is in `guard-run.ts`.
 *
 * @packageDocumentation
 */

import { ZeroAddress, getAddress } from 'ethers'

import type { LaneRecordType, RateLimiterState, TransferDirection } from '../../../chain.ts'
import { LANE_RECORD_TYPES } from '../../../evm/multi-token-pool.ts'
import { ChainFamily } from '../../../networks.ts'
import { canonicalJson } from '../../canonical.ts'
import { CCTParamsInvalidError } from '../../errors.ts'
import { droppedRemotePools } from '../../multi-token-pool-drops.ts'
import {
  type MultiTokenPoolLaneFinding,
  type MultiTokenPoolRateLimits,
  type MultiTokenPoolRemoteAttestation,
  type MultiTokenPoolRemoteFact,
  DEFAULT_MAX_TRANSFER_FEE_BPS,
  DEFAULT_MIN_DEST_GAS_OVERHEAD,
  HOOK_DEST_GAS_OVERHEAD,
  LEGACY_POOL_DATA_BYTES,
  effectiveRateLimit,
  isLaneStopped,
  longPoolDataBytes,
  minDestGasOverheadFor,
  sortFindings,
} from '../../multi-token-pool.ts'
import { laneFamilyOf, parseUniqueRemoteAddresses } from '../../remote-address.ts'
import { type HooksAllowlist, allowlistDifferences } from '../multi-token-pool-hooks/allowlist.ts'
import { type RouterRampVersions, isV2Ramp } from '../multi-token-pool/router-ramps.ts'
import {
  assertUnique,
  validateAddress,
  validateArray,
  validateBoolean,
  validateOneOf,
  validateUint32,
  validateUint64,
} from '../validate.ts'
import {
  type MultiTokenPoolInlineRemotePoolDrop,
  type MultiTokenPoolLaneDirections,
  type MultiTokenPoolLaneKey,
  DROPPABLE_REMOTE_POOL_FLAGS,
  validateLaneKeys,
} from './contracts.ts'
import {
  type MultiTokenPoolRecordChange,
  type MultiTokenPoolRecordState,
  type ProjectedMultiTokenPoolLane,
  TRANSFER_DIRECTIONS,
  laneKey,
  multiTokenPoolRecordChains,
  multiTokenPoolSupportedChains,
  policyKey,
  resolveMultiTokenPoolLanes,
  tokenRecordsOf,
} from './projection.ts'

// the guard defaults and pool-data sizes are family-neutral: they live in the shared module, re-exported
// here so EVM importers keep their path
export {
  DEFAULT_MAX_TRANSFER_FEE_BPS,
  DEFAULT_MIN_DEST_GAS_OVERHEAD,
  HOOK_DEST_GAS_OVERHEAD,
  LEGACY_POOL_DATA_BYTES,
  LONG_POOL_DATA_BYTES,
  PROVIDER_DEST_GAS_OVERHEAD,
  longPoolDataBytes,
} from '../../multi-token-pool.ts'

/**
 * The guard thresholds and confirmations of a lane-affecting write (never switches that skip a rule);
 * part of `MultiTokenPoolWriteGuards`.
 */
export type MultiTokenPoolGuardOptions = {
  /** Accept non-empty CCV lists without the default-CCV placeholder `address(0)`. Defaults to `false`. */
  allowDroppingDefaultCCVs?: boolean
  /** Highest resolved transfer fee in bps on any affected lane, both tiers. Defaults to 1,000. */
  maxTransferFeeBps?: number
  /**
   * Lowest resolved `destGasOverhead`, on this lane and on its remote lane back: an SDK safety
   * minimum, not the gas a release needs (A27: a hooked receive measured about 154,000). Defaults to
   * 200,000, plus 100,000 when a hook resolves on the side that releases (the remote lane for this
   * record, the local lane for the remote record). EVM destinations only: toward another family
   * `destGasOverhead` is not EVM gas (the Solana OffRamp has no per-token gas limit), so no minimum applies.
   */
  minDestGasOverhead?: number
  /** Lanes the caller agrees this write closes (connection gone after the write). */
  confirmClosing?: MultiTokenPoolLaneKey[]
  /**
   * Live lanes whose resolved CCVs or hook the caller agrees this write changes (D1, the EVM side of
   * A23, amended by A32): without it an outbound change is refused unless the lane is paused or
   * stopped outbound here, and an inbound change unless the remote side stopped sending and the lane
   * is in `confirmInboundDrained` (a local inbound pause only holds pending messages back: they are
   * verified against the CCVs that hold when they execute).
   * Also the connected lanes whose remote token the caller agrees this write changes, once their
   * inbound messages from the old remote token have drained (D2): a pause does not clear those.
   */
  confirmSecurityChanges?: MultiTokenPoolLaneKey[]
  /**
   * Lanes whose remote side stopped sending toward this chain (read, not attested) and whose
   * messages sent before the caller confirms executed here: an inbound CCV or hook change on them is
   * waived (A32).
   */
  confirmInboundDrained?: MultiTokenPoolLaneKey[]
  /**
   * Connected lanes whose new hook the caller agrees gates senders differently from the old one
   * (C-4, spec:1502-1506): a different allowlist flag, different members, or a different decision on
   * a sender in neither list is otherwise refused, paused or not (an unpause does not revisit the
   * hook). `confirmSecurityChanges` does not waive it: a swap to a hook deployed with `[]` takes
   * every sender.
   */
  confirmAllowListChanges?: MultiTokenPoolLaneKey[]
  /**
   * Lanes, per direction, the caller agrees this write opens: refused when a lane it opens goes
   * live in a direction not listed. A planner passes its planned lanes.
   */
  confirmOpening?: MultiTokenPoolLaneDirections[]
  /**
   * Remote pools (and flags) the caller agrees this write drops from a lane's trusted pools: refused
   * when it drops one not listed, since in-flight inbound messages from a dropped pool revert.
   */
  confirmDropped?: MultiTokenPoolInlineRemotePoolDrop[]
  /**
   * Remote chains where a lane may accept legacy pool data from a remote multi-token pool: only for
   * a migration window.
   */
  migrationWindowChains?: bigint[]
  /**
   * Lanes, per direction, where the caller agrees a provider change leaves the two tokens' providers
   * mismatched while that direction is stopped (A31): the UID_MISMATCH of that lane and direction
   * is a warning, only while the guard reads the direction stopped (inbound: the remote side's
   * outbound toward this chain, read as the planners' close reads it, unreadable counting as live;
   * outbound: this token's outbound paused). The lane stays paused until the providers match: its
   * unpause and the lane check take no such confirmation.
   */
  confirmProviderTransition?: MultiTokenPoolLaneDirections[]
}

// the family-neutral remote fact and the lane directions; re-exported so importers keep their path
export type {
  MultiTokenPoolInlineRemotePoolDrop,
  MultiTokenPoolLaneDirections,
} from './contracts.ts'
export type { MultiTokenPoolRemoteFact } from '../../multi-token-pool.ts'

/** What the remote side of one lane does. @internal */
export type MultiTokenPoolRemoteLaneFacts = MultiTokenPoolRemoteFact<{
  /** Whether the remote pool the remote registry names reads long pool data. */
  readsLongData: boolean
  /** The pool the remote registry names for the remote token, or `null` when it names none. */
  registryPool: string | null
  /** Whether that pool's lane back points at this token and trusts a local serving pool. */
  mapsBack: boolean
  /** Why `mapsBack` is `false`, when the reader can say (e.g. the stored bytes differ). */
  mapsBackReason?: string
  /**
   * Set when every transfer on the remote lane reverts although it is not paused (Solana: a stale
   * SECURITY record or an unsynced CCV copy): the lane is not live.
   */
  failsClosed?: string
  /** The remote lane's UID (`0x` hex), which every inbound long transfer must carry; `null`: none. */
  uid?: string | null
  /** A group-driven remote lane: whether its chain record admits the member now. */
  admitted?: boolean
  /**
   * Whether the remote token's provider accepts the additional data this lane sends (`undefined`: the
   * remote token has no provider, or the reader cannot say).
   */
  remoteAcceptsOutbound?: boolean
  /** The additional data the remote side sends (`0x`: none); `undefined` when it cannot be read. */
  remoteSendsData?: string
  /** Set when the remote provider refuses to produce data for its own token. */
  remoteProviderRefused?: string
  /** Whether the remote side sends legacy pool data (no source token) toward this chain. */
  remoteSendsLegacy?: boolean
  /**
   * A remote multi-token pool's lane back: the pools it accepts legacy pool data from
   * (`allowLegacyPoolData`), for the legacy-send rule (E11 review B1).
   */
  remoteAcceptsLegacyFrom?: string[]
  /** Set when what the remote side sends and accepts cannot be read: the rules never pass on it. */
  remoteSideUnread?: string
  /** Whether the remote token has code on the remote chain (read when the registry names no pool). */
  remoteTokenHasCode?: boolean
  /** The remote pool's outbound bucket toward this chain (read for the lane check), `null` when disabled. */
  remoteOutbound?: RateLimiterState
  /**
   * The remote pool's fast-finality outbound bucket toward this chain (read with `remoteOutbound`, EVM
   * v2 pools): `null` when disabled, absent when the pool has none; fast transfers then use
   * `remoteOutbound`.
   */
  remoteFastOutbound?: RateLimiterState
  /** Decimals of the remote token (read with `remoteOutbound`), to compare the limits in one unit. */
  remoteDecimals?: number
  /** Why the remote outbound bucket could not be read, when it was asked for and the lane back exists. */
  remoteOutboundUnknownReason?: string
  /**
   * Whether a hook resolves on the remote lane back (a remote multi-token pool's lane toward this
   * chain): it runs in the remote release, under this lane's `destGasOverhead`. `undefined`: not read.
   */
  remoteHasHook?: boolean
  /**
   * The remote lane back's resolved `destGasOverhead` (its fee record enabled): the gas this chain's
   * release runs in, the local hook's `postflightCheck` included. `undefined`: not read, or no record.
   */
  remoteDestGasOverhead?: number
  /** The attestation the long-data fact came from, for a family the SDK cannot read. */
  attestation?: MultiTokenPoolRemoteAttestation
}>

/** What one trusted remote pool is. @internal */
export type MultiTokenPoolRemotePoolFacts = MultiTokenPoolRemoteFact<{
  /** Whether it is a multi-token pool (it sends long data, so it never needs legacy receive). */
  isMultiTokenPool: boolean
}>

/** The facts the rules need beyond the projection. @internal */
export type MultiTokenPoolGuardFacts = {
  /** Per lane key (`token:chain`), for the lanes {@link requiredMultiTokenPoolGuardFacts} lists. */
  remoteLanes: ReadonlyMap<string, MultiTokenPoolRemoteLaneFacts>
  /** Per `chain:pool`, for trusted pools that may send legacy data. */
  remotePools: ReadonlyMap<string, MultiTokenPoolRemotePoolFacts>
  /** Per {@link poolServesKey}: whether an added remote pool serves the remote token (absent: unread). */
  remotePoolServes?: ReadonlyMap<string, boolean>
  /** Authorized callers per resolved hook. */
  hookCallers: ReadonlyMap<string, readonly string[]>
  /** The pools that call this PCM (the target pool and every pool sharing it). */
  servingPools: readonly string[]
  /**
   * Tokens the pools of this PCM do not send yet (the registry names another pool, or none): a
   * rule about what this chain's multi-token pool sends does not apply to them.
   */
  unservedTokens?: ReadonlySet<string>
  /** Bytes of additional pool data the token's provider adds, per lane key, for lanes with one. */
  additionalPoolDataBytes: ReadonlyMap<string, number>
  /** The additional pool data itself (`0x` hex), per lane key, for lanes with a provider. */
  additionalPoolData?: ReadonlyMap<string, string>
  /** Why the token's provider refuses to produce data for it, per lane key. */
  providerDataRefused?: ReadonlyMap<string, string>
  /** Whether the token's provider accepts the data the remote side sends, per lane key. */
  localAcceptsInbound?: ReadonlyMap<string, boolean>
  /** Whether the token's provider accepts the empty data of legacy receive, per lane key. */
  localAcceptsLegacy?: ReadonlyMap<string, boolean>
  /**
   * Whether the remote side stopped sending toward this chain, per lane key, for lanes whose inbound
   * a provider transition confirms or `confirmInboundDrained` lists (`true` only when read stopped).
   */
  transitionInboundStopped?: ReadonlyMap<string, boolean>
  /** Each hook's policy engine (`ZeroAddress`: none), for hooks a write swaps one for another (D8). */
  hookEngines?: ReadonlyMap<string, string>
  /**
   * Each serving pool's Router ramps per chain selector (`String(selector)`), with the version
   * each ramp reports; absent when no lane needed them. A chain the map lacks is unknown.
   */
  rampVersions?: ReadonlyMap<string, readonly RouterRampVersions[]>
  /**
   * The allowlist of each hook a write swaps on a connected lane (old and new), by canonical address,
   * probed with one sender for all; absent when no lane's hook moves. A hook the map lacks is unknown.
   */
  hookAllowlists?: ReadonlyMap<string, HooksAllowlist>
}

/** The facts to read for a set of projected lanes. @internal */
export type MultiTokenPoolGuardFactRequests = {
  /** Lanes whose remote side to read. */
  remoteLanes: ProjectedMultiTokenPoolLane[]
  /** Trusted remote pools allowed to send legacy data, per chain. */
  remotePools: { remoteChainSelector: bigint; address: string }[]
  /** Hooks whose callers to read. */
  hooks: string[]
  /** Open lanes: the reader reads the provider data length of those whose token has a provider. */
  providerLanes: MultiTokenPoolLaneKey[]
  /** Remote pools a write adds to an open lane: whether each serves the lane's remote token (O-E2). */
  poolServes?: { remoteChainSelector: bigint; address: string; remoteToken: string }[]
  /** Chains of open lanes: the serving pools' Routers' ramps for each (C-1). */
  rampChains?: bigint[]
  /** Hooks a write swaps on a connected lane, old and new: their allowlists (C-4). */
  allowlistHooks?: string[]
}

/**
 * The pool data a lane sends against its `destBytesOverhead`: the bytes needed when they do not fit
 * (pool data longer than the overhead reverts every send), else `undefined`. `extra` is the
 * provider's additional data length (0 without one). The lane guard and the planners share it.
 * @internal
 */
export function shortBytesOverhead(
  lane: ProjectedMultiTokenPoolLane,
  extra: number,
): { needed: number } | undefined {
  const fee = lane.tokenTransferFeeConfig
  if (!fee.isEnabled) return undefined
  const needed =
    lane.connection.poolDataFormat === 'legacy' ? LEGACY_POOL_DATA_BYTES : longPoolDataBytes(extra)
  return fee.destBytesOverhead < needed ? { needed } : undefined
}

/** How the spec sizes destGasOverhead (chainlink-ccip spec, "Setting transfer budgets"; C5). */
const DEST_GAS_RECIPE =
  'Measure the release as the spec\'s "Setting transfer budgets" says: in OffRamp.executeSingleMessage, the full releaseOrMint with both TokenAdminRegistry lookups, the ERC-165 checks, getRequiredCCVs and the two balanceOf reads, for each pool data format the lane uses, from a first-transfer state with representative provider data, and take the highest'

/** Where a lane's buckets live: inline, or a policy's (each policy keeps its own). @internal */
export function rateLimitSourceOf(
  state: Pick<MultiTokenPoolRecordState, 'tokens'>,
  lane: ProjectedMultiTokenPoolLane,
): string {
  const level = lane.levels.rateLimit
  if (level === 'policy-chain' || level === 'policy-default')
    return `${level}:${tokenRecordsOf(state, lane.tokenAddress)?.policies.rateLimit ?? ''}`
  return level
}

/**
 * The buckets a write starts afresh on a lane (C7, A25 amended): an enabled bucket whose config
 * changes (a lowered capacity or a new rate included), or whose source changes (an inline record
 * removed for a policy's, a policy switched: each keeps its own bucket, so even an equal config
 * starts full). A bucket off before or after is no refill.
 * @internal
 */
export function multiTokenPoolRefills(
  l: { before: ProjectedMultiTokenPoolLane; after: ProjectedMultiTokenPoolLane },
  states: {
    before: Pick<MultiTokenPoolRecordState, 'tokens'>
    after: Pick<MultiTokenPoolRecordState, 'tokens'>
  },
): (keyof MultiTokenPoolRateLimits)[] {
  const moved =
    rateLimitSourceOf(states.before, l.before) !== rateLimitSourceOf(states.after, l.after)
  return RATE_LIMIT_BUCKETS.filter((b) => {
    const was = l.before.rateLimits?.[b]
    const now = l.after.rateLimits?.[b]
    if (!now?.enabled) return false
    // a fast-finality bucket switched on starts full beside the default bucket its traffic drew on
    // until now (P1 review minor 9: the effective bucket changes)
    if (!was?.enabled)
      return b in FAST_DEFAULT && !!l.before.rateLimits?.[FAST_DEFAULT[b as FastBucket]].enabled
    return moved || was.capacity !== now.capacity || was.rate !== now.rate
  })
}

/**
 * `RATE_LIMIT_REFILL` warnings over every lane a write affects (whatever the op judges): a bucket
 * started afresh that will hold more than it does now (chainlink-ccip spec, rate limits: "a changed
 * config refills").
 * @internal
 */
export function multiTokenPoolRefillFindings(
  lanes: readonly { before: ProjectedMultiTokenPoolLane; after: ProjectedMultiTokenPoolLane }[],
  states: {
    before: Pick<MultiTokenPoolRecordState, 'tokens'>
    after: Pick<MultiTokenPoolRecordState, 'tokens'>
  },
  bucketTokens: ReadonlyMap<string, Partial<Record<keyof MultiTokenPoolRateLimits, bigint>>>,
): MultiTokenPoolLaneFinding[] {
  return lanes.flatMap((l) =>
    multiTokenPoolRefills(l, states).flatMap((bucket): MultiTokenPoolLaneFinding[] => {
      const switchedOn = !l.before.rateLimits?.[bucket].enabled
      // a bucket switched on: its traffic drew on the default bucket until now
      const from = switchedOn ? FAST_DEFAULT[bucket as FastBucket] : bucket
      const was = l.before.rateLimits![from]!
      const now = l.after.rateLimits![bucket]!
      const held = bucketTokens.get(guardLaneKey(l.after))?.[from]
      if (held === undefined || (now.capacity ?? 0n) <= held) return []
      const source = rateLimitSourceOf(states.after, l.after)
      return [
        {
          check: 'RATE_LIMIT_REFILL',
          severity: 'warning',
          tokenAddress: l.after.tokenAddress,
          remoteChainSelector: l.after.remoteChainSelector,
          recordType: 'rateLimit',
          reason: `${switchedOn ? `the ${bucket} bucket is switched on: its traffic drew on the ${from} bucket, which holds ${held} now, and gets ${now.capacity} of its own` : `the ${bucket} bucket holds ${held} now and ${now.capacity} after this write`} (capacity ${was.capacity} → ${now.capacity}, rate ${was.rate} → ${now.rate}${source !== rateLimitSourceOf(states.before, l.before) ? `; now from ${source}` : ''}): a bucket started afresh is full, so more can move at once than before`,
        },
      ]
    }),
  )
}

type FastBucket = 'fastFinalityOutbound' | 'fastFinalityInbound'
/** The default bucket each fast-finality bucket stands beside. */
const FAST_DEFAULT: Record<FastBucket, 'outbound' | 'inbound'> = {
  fastFinalityOutbound: 'outbound',
  fastFinalityInbound: 'inbound',
}

/** The four buckets of a lane. @internal */
export const RATE_LIMIT_BUCKETS = [
  'outbound',
  'inbound',
  'fastFinalityOutbound',
  'fastFinalityInbound',
] as const satisfies readonly (keyof MultiTokenPoolRateLimits)[]

/** The lane key the facts maps use. @internal */
export const guardLaneKey = ({ tokenAddress, remoteChainSelector }: MultiTokenPoolLaneKey) =>
  laneKey(tokenAddress, remoteChainSelector)
/** The remote pool key the facts maps use. @internal */
export const guardPoolKey = (remoteChainSelector: bigint, address: string) =>
  `${remoteChainSelector}:${address}`

/** Every (token, chain) a state names, for the lanes a write could reach. */
function candidateLanes(states: readonly MultiTokenPoolRecordState[]): MultiTokenPoolLaneKey[] {
  const tokens = new Set(states.flatMap((s) => s.tokens.map((t) => getAddress(t.tokenAddress))))
  const chains = new Set(states.flatMap(multiTokenPoolRecordChains))
  return [...tokens].flatMap((tokenAddress) =>
    [...chains].map((remoteChainSelector) => ({ tokenAddress, remoteChainSelector })),
  )
}

/** Field-by-field equality of two projected lanes, remote pools as a set. */
function sameLane(a: ProjectedMultiTokenPoolLane, b: ProjectedMultiTokenPoolLane): boolean {
  const norm = (l: ProjectedMultiTokenPoolLane) => ({
    ...l,
    connection: {
      ...l.connection,
      remotePools: [...l.connection.remotePools].sort((x, y) => x.address.localeCompare(y.address)),
    },
  })
  return canonicalJson(norm(a)) === canonicalJson(norm(b))
}

/**
 * The lanes a write changes: every (token, chain) either state names whose projection differs
 * before and after, with both projections.
 *
 * @remarks Exact by construction: a policy record masked by an inline record changes no lane, a pair
 * with no connection before or after is not a lane, and a
 * remote pool policy reaches the lanes whose inline record trusts policy pools. A chain-0 default
 * reaches every chain of the policy's tokens. Both states need provider answers for their
 * policy-resolved lanes.
 * @internal
 */
export function multiTokenPoolAffectedLanes(
  before: MultiTokenPoolRecordState,
  after: MultiTokenPoolRecordState,
): { before: ProjectedMultiTokenPoolLane; after: ProjectedMultiTokenPoolLane }[] {
  const lanes = candidateLanes([before, after])
  const b = resolveMultiTokenPoolLanes(before, lanes)
  const a = resolveMultiTokenPoolLanes(after, lanes)
  return lanes.flatMap((_, i) => {
    const [x, y] = [b[i]!, a[i]!]
    // a lane with no connection on either side is not a lane: its pause flags alone change nothing
    if (!x.connection.hasConnection && !y.connection.hasConnection) return []
    return sameLane(x, y) ? [] : [{ before: x, after: y }]
  })
}

/**
 * Every (token, chain) a state names, for the lane projections the rules compare against (the shared-remote-token rule reads
 * every token's lane on a chain).
 * @internal
 */
export function multiTokenPoolCandidateLanes(
  ...states: MultiTokenPoolRecordState[]
): MultiTokenPoolLaneKey[] {
  return candidateLanes(states)
}

/**
 * The facts the rules need for these lanes after the write.
 * @internal
 */
export function requiredMultiTokenPoolGuardFacts(
  after: readonly ProjectedMultiTokenPoolLane[],
  before?: readonly ProjectedMultiTokenPoolLane[],
): MultiTokenPoolGuardFactRequests {
  const open = after.filter((l) => l.connection.hasConnection && l.connection.remoteToken !== null)
  // the pools a write adds to an open lane toward an EVM chain: read whether each serves the token
  const poolServes = before
    ? open.flatMap((l) => {
        if (laneFamilyOf(l.remoteChainSelector) !== ChainFamily.EVM) return []
        const was = before.find(
          (b) =>
            b.tokenAddress === l.tokenAddress && b.remoteChainSelector === l.remoteChainSelector,
        )
        return l.connection.remotePools
          .filter(
            (p) =>
              !was?.connection.remotePools.some(
                (q) => q.address.toLowerCase() === p.address.toLowerCase(),
              ),
          )
          .map((p) => ({
            remoteChainSelector: l.remoteChainSelector,
            address: p.address,
            remoteToken: l.connection.remoteToken!,
          }))
      })
    : []
  // the hooks swapped on a connected lane, both sides: their allowlists are compared (C-4)
  const swapped = [
    ...new Set(
      (before ?? []).flatMap((b) => {
        const l = after.find(
          (a) =>
            a.tokenAddress === b.tokenAddress && a.remoteChainSelector === b.remoteChainSelector,
        )
        if (!l || !hookSwapped(b, l)) return []
        return [b.verification.hook, l.verification.hook].flatMap((h) => (h ? [getAddress(h)] : []))
      }),
    ),
  ].sort()
  const pools = new Map<string, { remoteChainSelector: bigint; address: string }>()
  for (const l of open)
    for (const p of l.connection.remotePools)
      if (p.allowLegacyPoolData)
        pools.set(guardPoolKey(l.remoteChainSelector, p.address), {
          remoteChainSelector: l.remoteChainSelector,
          address: p.address,
        })
  return {
    remoteLanes: open,
    remotePools: [...pools.values()],
    hooks: [...new Set(open.flatMap((l) => (l.verification.hook ? [l.verification.hook] : [])))],
    providerLanes: open.map(({ tokenAddress, remoteChainSelector }) => ({
      tokenAddress,
      remoteChainSelector,
    })),
    ...(poolServes.length && { poolServes }),
    ...(open.length && {
      rampChains: [...new Set(open.map((l) => l.remoteChainSelector))],
    }),
    ...(swapped.length && { allowlistHooks: swapped }),
  }
}

/**
 * C-1 (spec:1314): each direction in `directions` needs v2 ramps on every serving pool's Router: an
 * OnRamp 2.x to the chain outbound, and an OffRamp 2.x from it inbound (earlier OffRamps the Router
 * keeps for messages already sent through them may stay listed beside it). A pre-v2 ramp is an
 * error; no ramp at all is a warning (the Router reverts every transfer, nothing unguarded goes
 * through, and a staged order stays possible). A pre-v2
 * ramp prices and verifies the lane without the PoolConfigManager's records. Writes judge the
 * directions a lane goes live in; the lane check, those it is live in. Not judged when the ramps
 * were not read (`facts.rampVersions` absent); a chain they lack is a fact failure.
 * @internal
 */
export function multiTokenPoolRampFindings(
  key: MultiTokenPoolLaneKey,
  directions: readonly TransferDirection[],
  facts: Pick<MultiTokenPoolGuardFacts, 'rampVersions'>,
): { findings: MultiTokenPoolLaneFinding[]; failures: MultiTokenPoolGuardFactFailure[] } {
  const findings: MultiTokenPoolLaneFinding[] = []
  const failures: MultiTokenPoolGuardFactFailure[] = []
  if (!directions.length || !facts.rampVersions) return { findings, failures }
  const routers = facts.rampVersions.get(String(key.remoteChainSelector))
  if (!routers) {
    failures.push({
      ...key,
      status: 'unknown',
      scope: 'local',
      reason: `the Router ramps for chain ${key.remoteChainSelector} were not read`,
    })
    return { findings, failures }
  }
  const named = (r: { address: string; version: string | undefined }) =>
    `${r.address} (${r.version ? `v${r.version}` : 'no version'})`
  for (const { router, onRamp, offRamps } of routers) {
    // a pre-v2 ramp is the risk (an error); a missing one only means no transfer goes through yet
    // (the Router reverts it), a warning that keeps a staged order (unpause, then the Router swap)
    const pre: string[] = []
    const none: string[] = []
    if (directions.includes('outbound')) {
      if (!onRamp) none.push(`no OnRamp to chain ${key.remoteChainSelector}`)
      else if (!isV2Ramp(onRamp.version)) pre.push(`the OnRamp ${named(onRamp)} is not v2`)
    }
    // a Router keeps its earlier OffRamps for messages already sent through them (the live
    // Sepolia Router lists 1.2, 1.5 and 2.0 from Fuji): inbound needs one v2 OffRamp, not only v2
    if (directions.includes('inbound') && !offRamps.some((o) => isV2Ramp(o.version))) {
      if (offRamps.length)
        pre.push(
          `no v2 OffRamp from chain ${key.remoteChainSelector} (it lists ${offRamps.map(named).join(', ')})`,
        )
      else none.push(`no OffRamp from chain ${key.remoteChainSelector}`)
    }
    if (pre.length)
      findings.push({
        check: 'RAMP_NOT_V2',
        severity: 'error',
        ...key,
        reason: `Router ${router}: ${pre.join('; ')}. A multi-token pool lane needs v2 ramps both ways: a pre-v2 ramp prices and verifies it without this PoolConfigManager's fee and CCV records; open the lane once the Router routes the chain through v2 ramps`,
      })
    if (none.length)
      findings.push({
        check: 'RAMP_NOT_V2',
        severity: 'warning',
        ...key,
        reason: `Router ${router}: ${none.join('; ')}: no transfer goes through in that direction until the Router lists a v2 ramp for the chain`,
      })
  }
  return { findings, failures }
}

/** A connected lane whose resolved hook the write changes (C-4). */
function hookSwapped(before: ProjectedMultiTokenPoolLane, after: ProjectedMultiTokenPoolLane) {
  return (
    before.connection.hasConnection &&
    after.connection.hasConnection &&
    (before.verification.hook ?? ZeroAddress).toLowerCase() !==
      (after.verification.hook ?? ZeroAddress).toLowerCase()
  )
}

/** The key of a pool-serves fact: `chain:pool:remoteToken`, lowercase. @internal */
export const poolServesKey = (remoteChainSelector: bigint, pool: string, remoteToken: string) =>
  `${remoteChainSelector}:${pool.toLowerCase()}:${remoteToken.toLowerCase()}`

/** A rule's failure to read a fact: the framework throws it as `CCTParamsInvalidError`. @internal */
export type MultiTokenPoolGuardFactFailure = MultiTokenPoolLaneKey & {
  /** `'missing'` or `'unknown'`. */
  status: 'missing' | 'unknown'
  /** Whether the fact is about the remote side of the lane, or a local contract (a hook). */
  scope: 'remote' | 'local'
  /** What could not be read. */
  reason: string
  /** The error that left it unread, when one did; see {@link MultiTokenPoolRemoteFact}. */
  cause?: unknown
}

/** Inputs of {@link evaluateMultiTokenPoolGuards}. @internal */
export type EvaluateMultiTokenPoolGuardsInput = {
  /** The records after the write. */
  after: MultiTokenPoolRecordState
  /** The affected lanes, before and after. */
  lanes: readonly { before: ProjectedMultiTokenPoolLane; after: ProjectedMultiTokenPoolLane }[]
  /** Every token's lane after the write on the affected chains (for the shared-remote-token rule). */
  chainLanes: readonly ProjectedMultiTokenPoolLane[]
  /** The facts {@link requiredMultiTokenPoolGuardFacts} asked for. */
  facts: MultiTokenPoolGuardFacts
  /** The write's thresholds and confirmations. */
  options?: MultiTokenPoolGuardOptions
  /**
   * Tokens whose pool data provider the write changes (A32: a dest-gas floor the write raises is
   * the write's to meet, an error; one a lane already missed is a warning).
   */
  providerChanged?: ReadonlySet<string>
}

/**
 * Evaluates the post-state rules on the affected lanes.
 *
 * @remarks Known gaps (chainlink-ccip spec at fafa17ca, not judged yet): a raised transfer-fee bps
 * on a live lane is not reported below `maxTransferFeeBps` (D4); a trusted legacy remote pool that
 * sends empty pool data (1.5.0) with decimals other than the local token's is not refused (D5); and
 * the provider rules ask with `ANY_FINALITY_CONFIG` and empty token args, so a custom provider that
 * answers per finality or token args can pass here and refuse a send of another finality (D9; the
 * factory UID provider ignores both).
 *
 * @returns Findings (errors refuse the write; warnings are reported) and fact failures (the framework
 *   refuses with `CCTParamsInvalidError`: a guard never passes on a fact it could not read).
 * @internal
 */
export function evaluateMultiTokenPoolGuards({
  after,
  lanes,
  chainLanes,
  facts,
  options = {},
  providerChanged,
}: EvaluateMultiTokenPoolGuardsInput): {
  findings: MultiTokenPoolLaneFinding[]
  factFailures: MultiTokenPoolGuardFactFailure[]
} {
  const findings: MultiTokenPoolLaneFinding[] = []
  const factFailures: MultiTokenPoolGuardFactFailure[] = []
  const maxBps = options.maxTransferFeeBps ?? DEFAULT_MAX_TRANSFER_FEE_BPS
  const confirmed = new Set((options.confirmClosing ?? []).map(guardLaneKey))
  const migration = new Set(options.migrationWindowChains ?? [])
  const transitions = new Map(
    (options.confirmProviderTransition ?? []).map((l) => [guardLaneKey(l), new Set(l.directions)]),
  )
  const securityConfirmed = new Set((options.confirmSecurityChanges ?? []).map(guardLaneKey))
  const inboundDrained = new Set((options.confirmInboundDrained ?? []).map(guardLaneKey))
  const allowListConfirmed = new Set((options.confirmAllowListChanges ?? []).map(guardLaneKey))
  const serving = facts.servingPools.map((p) => getAddress(p))

  for (const { before, after: lane } of lanes) {
    const key = { tokenAddress: lane.tokenAddress, remoteChainSelector: lane.remoteChainSelector }
    const add = (
      check: MultiTokenPoolLaneFinding['check'],
      severity: MultiTokenPoolLaneFinding['severity'],
      reason: string,
      recordType?: LaneRecordType,
    ) => findings.push({ check, severity, ...key, ...(recordType && { recordType }), reason })
    const c = lane.connection

    // ramps: a direction going live needs v2 ramps on every serving pool's Router (C-1)
    {
      const newly = DIRECTIONS.filter((d) => liveIn(lane, d) && !liveIn(before, d))
      const ramps = multiTokenPoolRampFindings(key, newly, facts)
      findings.push(...ramps.findings)
      factFailures.push(...ramps.failures)
    }

    // a change of the CCVs or the hook a lane resolves (D1, the EVM side of A23, amended by A32):
    // outbound, refused while the lane sends here (a local outbound pause or stop waives it);
    // inbound, refused while the lane is connected, since pending messages are verified against the
    // CCVs that hold when they execute: waived only by the remote side's stop (read) with the drain
    // confirmed (confirmInboundDrained); either way, confirmSecurityChanges turns it into a warning.
    // The effective lists are compared: an empty list and [address(0)] both resolve the defaults
    {
      const was = before.verification
      const now = lane.verification
      const laneKey = guardLaneKey(key)
      const confirmedSecurity = securityConfirmed.has(laneKey)
      const effective = (l: readonly string[]) =>
        new Set((l.length ? l : [ZeroAddress]).map((v) => v.toLowerCase()))
      const sameSet = (a: readonly string[], b: readonly string[]) => {
        const x = effective(a)
        const y = effective(b)
        return x.size === y.size && [...x].every((v) => y.has(v))
      }
      const inboundHeld =
        inboundDrained.has(laneKey) && facts.transitionInboundStopped?.get(laneKey) === true
      const judgedIn = (d: TransferDirection) =>
        d === 'outbound'
          ? liveIn(before, 'outbound') && liveIn(lane, 'outbound')
          : before.connection.hasConnection && c.hasConnection && !inboundHeld
      const remedy = (d: readonly TransferDirection[]) =>
        confirmedSecurity
          ? ' (confirmed in confirmSecurityChanges)'
          : `; ${[
              ...(d.includes('outbound') ? ['pause or stop the lane outbound here first'] : []),
              ...(d.includes('inbound')
                ? [
                    'for inbound, stop the remote side sending toward this chain, wait until its earlier messages executed here, and list the lane in confirmInboundDrained (a pause here only holds them back)',
                  ]
                : []),
            ].join('; ')}; or list it in confirmSecurityChanges`
      const moved = (['outbound', 'inbound'] as const).filter(
        (d) =>
          judgedIn(d) &&
          !sameSet(
            d === 'outbound' ? was.outboundCCVs : was.inboundCCVs,
            d === 'outbound' ? now.outboundCCVs : now.inboundCCVs,
          ),
      )
      if (moved.length)
        add(
          'SECURITY_CHANGED',
          confirmedSecurity ? 'warning' : 'error',
          `the write changes the ${moved.join(' and ')} CCVs of this lane (${moved
            .map(
              (d) =>
                `${d}: ${(d === 'outbound' ? was.outboundCCVs : was.inboundCCVs).join(', ') || 'none'} → ${(d === 'outbound' ? now.outboundCCVs : now.inboundCCVs).join(', ') || 'none'}`,
            )
            .join('; ')}): pending messages that lack the new CCVs revert${remedy(moved)}`,
          'security',
        )
      // the hook runs in this chain's sends and in its releases
      const hookDirections = (['outbound', 'inbound'] as const).filter(judgedIn)
      const hookMoved =
        (was.hook ?? ZeroAddress).toLowerCase() !== (now.hook ?? ZeroAddress).toLowerCase() &&
        hookDirections.length > 0
      if (hookMoved) {
        add(
          'HOOK_CHANGED',
          confirmedSecurity ? 'warning' : 'error',
          `the write changes this lane's hook ${was.hook ?? 'none'} → ${now.hook ?? 'none'} (${hookDirections.join(' and ')}): its allowlist and policy checks change with it${now.hook ? '' : ' (none: any sender, no policy)'}${remedy(hookDirections)}`,
          'security',
        )
        // the policy engine keys its policies by hook address (D8)
        const engine = was.hook && facts.hookEngines?.get(getAddress(was.hook))
        if (
          engine &&
          engine !== ZeroAddress &&
          now.hook &&
          facts.hookEngines?.get(getAddress(now.hook)) === engine
        )
          add(
            'HOOK_CHANGED',
            'warning',
            `hooks ${was.hook} and ${now.hook} share policy engine ${engine}, which keys its policies by hook address: the ACE policies of ${was.hook} do not apply to ${now.hook}; copy them (addPolicy) before the swap`,
            'security',
          )
      }
    }

    // the sender gate of a swapped hook (C-4, spec:1502-1506): the old and new allowlists must gate
    // alike, on any connected lane (a paused one goes live later with the hook it has now); not read
    // when the write was judged without the allowlists
    if (hookSwapped(before, lane) && facts.hookAllowlists) {
      const [was, now] = [before.verification.hook, lane.verification.hook]
      const read = (h: string | null | undefined) =>
        h ? facts.hookAllowlists!.get(getAddress(h)) : null
      const [a, b] = [read(was), read(now)]
      const unread = [...(a === undefined ? [was] : []), ...(b === undefined ? [now] : [])]
      if (unread.length)
        factFailures.push({
          ...key,
          status: 'unknown',
          scope: 'local',
          reason: `the allowlist of hook ${unread.join(', ')} was not read`,
        })
      else {
        const diffs = allowlistDifferences(a!, b!)
        if (diffs.length) {
          const ok = allowListConfirmed.has(guardLaneKey(key))
          add(
            'HOOK_CHANGED',
            ok ? 'warning' : 'error',
            `the new hook ${now ?? 'none'} gates senders differently from ${was ?? 'none'}: ${diffs.join('; ')}${
              ok
                ? ' (confirmed in confirmAllowListChanges)'
                : '; give the new hook the same allowlist (applyMultiTokenPoolHooksAllowlistUpdates), or list the lane in confirmAllowListChanges'
            }`,
            'security',
          )
        }
      }
    }

    // the remote token of a connected lane (D2): inbound long-format messages name their source
    // token, so those the old one sent revert until the mapping is restored; a pause does not help
    // (a remote token set where there was none is no change: nothing was in flight from one; A32)
    if (
      before.connection.hasConnection &&
      c.hasConnection &&
      before.connection.remoteToken !== null &&
      before.connection.remoteToken !== c.remoteToken
    ) {
      const ok = securityConfirmed.has(guardLaneKey(key))
      add(
        'REMOTE_TOKEN_CHANGED',
        ok ? 'warning' : 'error',
        `the write changes this lane's remote token ${before.connection.remoteToken} → ${c.remoteToken}: inbound messages the old remote token sent revert (SourceTokenMismatch) until the mapping is restored${ok ? ' (confirmed in confirmSecurityChanges)' : '; pause the lane inbound on both sides, wait until nothing the old remote token sent is pending, then list the lane in confirmSecurityChanges'}`,
        'connection',
      )
    }

    // a lane the write closes strands in-flight inbound messages
    if (before.connection.hasConnection && !c.hasConnection) {
      if (confirmed.has(guardLaneKey(key)))
        add(
          'LANE_CLOSED',
          'warning',
          'the write closes this lane (confirmed in confirmClosing)',
          'connection',
        )
      else
        add(
          'LANE_CLOSED',
          'error',
          'the write closes this lane: in-flight inbound messages would fail to execute; drain it, or list it in confirmClosing',
          'connection',
        )
    }
    // teardown: a lane with no connection after the write has no other rule
    if (!c.hasConnection) continue

    // a lane with a connection and a missing record reverts every transfer that reads it
    const missing = LANE_RECORD_TYPES.filter((t) => lane.levels[t] === 'none')
    if (missing.length)
      add(
        'RECORD_MISSING',
        'error',
        `the lane stays open with no ${missing.join(', ')} record: every transfer that reads it reverts`,
        missing[0],
      )
    if (c.remoteToken === null) {
      add(
        'NO_CONNECTION',
        'error',
        "the connection resolves but its remote token does not (the policy's provider has none, or answers an invalid address): every send reverts",
        'connection',
      )
      continue
    }

    const fee = lane.tokenTransferFeeConfig
    if (fee.isEnabled) {
      const short = shortBytesOverhead(
        lane,
        facts.additionalPoolDataBytes.get(guardLaneKey(key)) ?? 0,
      )
      if (short)
        add(
          'DEST_BYTES_OVERHEAD_TOO_LOW',
          'error',
          `destBytesOverhead ${fee.destBytesOverhead} is below the ${short.needed} bytes of ${c.poolDataFormat} pool data this lane sends: every send reverts`,
          'destOverhead',
        )
      // toward a non-MTTP pool exactly 32 bytes, so the size check refuses an accidental long send
      // before the burn (spec:526, spec:2025; C-2)
      const toward = facts.remoteLanes.get(guardLaneKey(key))
      if (
        c.poolDataFormat === 'legacy' &&
        toward?.status === 'known' &&
        !toward.readsLongData &&
        fee.destBytesOverhead > LEGACY_POOL_DATA_BYTES
      )
        add(
          'DEST_BYTES_OVERHEAD_ABOVE_LEGACY',
          'warning',
          `destBytesOverhead ${fee.destBytesOverhead} is above the ${LEGACY_POOL_DATA_BYTES} bytes of legacy pool data toward ${toward.registryPool ?? 'the remote pool'}, which reads no long pool data: set it to ${LEGACY_POOL_DATA_BYTES} so the size check refuses an accidental long-format send before the burn`,
          'destOverhead',
        )
      // too little gas for the destination releaseOrMint: it runs on the remote chain, with the
      // remote lane's hook (A26), never this lane's (that one runs in sends and local releases).
      // EVM destinations only (A27): toward another family destGasOverhead is not EVM gas (the
      // Solana OffRamp has no per-token gas limit), so no floor applies; an unknown family keeps it
      const remoteAt = facts.remoteLanes.get(guardLaneKey(key))
      const remoteHook = remoteAt?.status === 'known' && !!remoteAt.remoteHasHook
      // the remote token's provider validates in the remote release (C5)
      const remoteProvider =
        remoteAt?.status === 'known' &&
        (remoteAt.remoteAcceptsOutbound !== undefined ||
          remoteAt.remoteProviderRefused !== undefined)
      const family = laneFamilyOf(key.remoteChainSelector)
      const evmDestination = family === undefined || family === ChainFamily.EVM
      const minGas = minDestGasOverheadFor(
        { hook: remoteHook, provider: remoteProvider },
        options.minDestGasOverhead,
      )
      // the write's to meet when it sets this lane's gas config, or takes the lane live outbound
      // (an unpause, a lift, an open, an admission: a short lane never goes live on a warning); a
      // floor a lane already missed, under a write that leaves its gas alone and the lane held or
      // as live as before, is a warning (A32)
      const gasSet =
        (!liveIn(before, 'outbound') && liveIn(lane, 'outbound')) ||
        !before.tokenTransferFeeConfig.isEnabled ||
        before.levels.destOverhead !== lane.levels.destOverhead ||
        before.tokenTransferFeeConfig.destGasOverhead !== fee.destGasOverhead
      if (evmDestination && fee.destGasOverhead < minGas)
        add(
          'DEST_GAS_OVERHEAD_TOO_LOW',
          gasSet ? 'error' : 'warning',
          `destGasOverhead ${fee.destGasOverhead} is below the SDK minimum ${minGas}${options.minDestGasOverhead === undefined ? ` (200,000, +100,000 when a hook resolves, +30,000 when the token has a pool data provider${remoteHook ? '; a hook resolves on the remote lane' : ''}${remoteProvider ? '; the remote token has a provider' : ''})` : ''}: a backstop, not a measurement. ${DEST_GAS_RECIPE}; raise this lane's destGasOverhead (applyMultiTokenPoolInlineDestOverheadConfigUpdates), or pass minDestGasOverhead`,
          'destOverhead',
        )
      // a remote hook the SDK cannot read (another pool type, Solana, an attestation) is never taken
      // as none: below the hook floor, it is reported (A27: fail toward the margin)
      else if (
        evmDestination &&
        options.minDestGasOverhead === undefined &&
        !(remoteAt?.status === 'known' && remoteAt.remoteHasHook !== undefined) &&
        fee.destGasOverhead < DEFAULT_MIN_DEST_GAS_OVERHEAD + HOOK_DEST_GAS_OVERHEAD
      )
        add(
          'DEST_GAS_OVERHEAD_TOO_LOW',
          'warning',
          `destGasOverhead ${fee.destGasOverhead} meets the SDK minimum 200,000, but the remote lane's hook could not be read: if one resolves there, the minimum is ${DEFAULT_MIN_DEST_GAS_OVERHEAD + HOOK_DEST_GAS_OVERHEAD} for a safety margin; check the remote lane, or raise this lane's destGasOverhead`,
          'destOverhead',
        )
      // the resolved token fee, both tiers
      const bps = Math.max(fee.finalityTransferFeeBps, fee.fastFinalityTransferFeeBps)
      if (bps > maxBps)
        add(
          'TRANSFER_FEE_ABOVE_CAP',
          'error',
          `the resolved transfer fee is ${bps} bps, above maxTransferFeeBps ${maxBps}`,
          'fee',
        )
    }

    // a CCV list without address(0) drops the ramps' default CCVs
    if (!options.allowDroppingDefaultCCVs)
      for (const [direction, list] of [
        ['outbound', lane.verification.outboundCCVs],
        ['inbound', lane.verification.inboundCCVs],
      ] as const)
        if (list.length && !list.some((a) => getAddress(a) === ZeroAddress))
          add(
            'DEFAULT_CCVS_DROPPED',
            'error',
            `the ${direction} CCV list${policyBlastRadius(after, lane, 'security')} has no address(0), so it drops the default CCVs; include address(0), or set allowDroppingDefaultCCVs`,
            'security',
          )

    // hooks: a hook that does not list a serving pool reverts that pool's transfers
    if (lane.verification.hook) {
      const callers = facts.hookCallers.get(getAddress(lane.verification.hook))
      if (!callers)
        factFailures.push({
          ...key,
          status: 'unknown',
          scope: 'local',
          reason: `hook ${lane.verification.hook} callers were not read`,
        })
      else {
        const absent = serving.filter((p) => !callers.some((a) => getAddress(a) === p))
        if (absent.length)
          add(
            'HOOK_CALLER_MISSING',
            'error',
            `hook ${lane.verification.hook} does not authorize the serving pool(s) ${absent.join(', ')}: their transfers revert`,
            'security',
          )
      }
    }

    // two local tokens resolving the same remote token: the destination mints the wrong one
    const shared = chainLanes.filter(
      (o) =>
        o.remoteChainSelector === lane.remoteChainSelector &&
        getAddress(o.tokenAddress) !== getAddress(lane.tokenAddress) &&
        o.connection.hasConnection &&
        o.connection.remoteToken === c.remoteToken,
    )
    if (shared.length)
      add(
        'REMOTE_TOKEN_SHARED',
        'error',
        `remote token ${c.remoteToken} is also the remote token of ${shared.map((o) => o.tokenAddress).join(', ')} on this chain, so the destination cannot tell them apart: give each local token its own remote token`,
        'connection',
      )

    // a remote pool the write adds that does not serve the remote token (O-E2)
    for (const p of c.remotePools)
      if (
        facts.remotePoolServes?.get(
          poolServesKey(lane.remoteChainSelector, p.address, c.remoteToken),
        ) === false
      )
        add(
          'REMOTE_LANE_MISMATCH',
          'warning',
          `remote pool ${p.address} does not serve remote token ${c.remoteToken} (isSupportedToken is false): it never sends this token here, and a send to it is refused there; trust the pool that serves the token`,
          'remotePool',
        )

    // legacy data received from a remote multi-token pool cannot identify the source token
    for (const p of c.remotePools) {
      if (!p.allowLegacyPoolData || migration.has(lane.remoteChainSelector)) continue
      const pool = facts.remotePools.get(guardPoolKey(lane.remoteChainSelector, p.address))
      if (!pool || pool.status !== 'known') {
        factFailures.push({
          ...key,
          scope: 'remote',
          status: pool?.status ?? 'unknown',
          reason: pool?.status ? pool.reason : `remote pool ${p.address} was not read`,
          ...(pool?.cause !== undefined && { cause: pool.cause }),
        })
        continue
      }
      if (pool.isMultiTokenPool)
        add(
          'LEGACY_RECEIVE_FROM_MULTI_TOKEN_POOL',
          'error',
          `remote pool ${p.address} is a multi-token pool but may send legacy pool data, which names no source token; only during a migration (migrationWindowChains)`,
          'remotePool',
        )
    }

    // remote side: the registry's pool, its pool data format, and the reverse mapping
    // a lane that trusts no remote pool accepts nothing inbound, and its remote side cannot be
    // located to check: allowed on chain, refused here (the SDK never opens what it cannot check)
    if (!c.remotePools.length) {
      add(
        'NO_REMOTE_POOL',
        'error',
        'the lane trusts no remote pool: an empty list is allowed on chain, but the SDK refuses a lane that trusts no remote pool, since nothing inbound is accepted and its remote side cannot be checked; add the remote pool (applyMultiTokenPoolInlineRemotePoolConfigUpdates, or a remote pool policy record)',
        'remotePool',
      )
      continue
    }
    const remote = facts.remoteLanes.get(guardLaneKey(key))
    if (!remote || remote.status !== 'known') {
      factFailures.push({
        ...key,
        scope: 'remote',
        status: remote?.status ?? 'unknown',
        reason: remote?.status ? remote.reason : 'the remote side of this lane was not read',
        ...(remote?.cause !== undefined && { cause: remote.cause }),
      })
      continue
    }
    // the local hook runs in this chain's release (postflightCheck), under the remote lane back's
    // destGasOverhead: that record must carry it (A26); only the remote side can raise it
    // this token's provider validates in this chain's release too (C5)
    const localProvider =
      facts.additionalPoolData?.has(guardLaneKey(key)) === true ||
      facts.providerDataRefused?.has(guardLaneKey(key)) === true
    // the write's to meet when it raises this floor (a hook or a provider it sets) or takes the lane
    // live inbound; a floor the lane already missed is a warning (A32): only the remote side can
    // raise its gas
    const floorRaised =
      (!liveIn(before, 'inbound') && liveIn(lane, 'inbound')) ||
      (before.verification.hook ?? ZeroAddress).toLowerCase() !==
        (lane.verification.hook ?? ZeroAddress).toLowerCase() ||
      !!providerChanged?.has(getAddress(key.tokenAddress))
    if ((lane.verification.hook || localProvider) && remote.remoteDestGasOverhead !== undefined) {
      const minInbound = minDestGasOverheadFor(
        { hook: !!lane.verification.hook, provider: localProvider },
        options.minDestGasOverhead,
      )
      const runs = [
        ...(lane.verification.hook ? [`hook ${lane.verification.hook}`] : []),
        ...(localProvider ? ["this token's pool data provider"] : []),
      ]
      if (remote.remoteDestGasOverhead < minInbound)
        add(
          'DEST_GAS_OVERHEAD_TOO_LOW',
          floorRaised ? 'error' : 'warning',
          `the remote lane back's destGasOverhead ${remote.remoteDestGasOverhead} is below the SDK minimum ${minInbound}${options.minDestGasOverhead === undefined ? ' (200,000, +100,000 when a hook resolves, +30,000 when the token has a pool data provider)' : ''}, and ${runs.join(' and ')} run${runs.length > 1 ? '' : 's'} in this chain's release (a release that runs short needs manual execution). ${DEST_GAS_RECIPE}. Only the remote side can raise it: raise its destGasOverhead toward this chain first, then retry this write`,
          'destOverhead',
        )
    }
    if (remote.attestation)
      add(
        'REMOTE_ATTESTED',
        'warning',
        `the remote long-data fact comes from an attestation, not a read: ${remote.attestation.reason}`,
      )
    // a token paused or stopped outbound whose remote registry names no pool yet may wait (the MTTP
    // spec's onboarding exception, as on Solana): nothing is sent, so nothing burns; the unpause or
    // lift re-check runs with no exception
    const waiting =
      (c.isTokenOutboundPaused || isLaneStopped(lane.rateLimits, 'outbound')) &&
      remote.registryPool === null
    if (remote.registryPool === null) {
      if (!waiting)
        add(
          'NO_REMOTE_POOL',
          'error',
          `the remote registry names no pool for ${c.remoteToken}${remote.remoteTokenHasCode === false ? ', which has no code on the remote chain' : ''}: a send burns here and nothing releases it there; register the remote side first, or keep the token paused or stopped outbound`,
          'connection',
        )
      continue
    }
    if (!c.remotePools.some((p) => p.address === remote.registryPool))
      add(
        'REMOTE_LANE_MISMATCH',
        'error',
        `the remote registry names pool ${remote.registryPool} for ${c.remoteToken}, which this lane does not trust: inbound messages from it revert`,
        'remotePool',
      )
    if (c.poolDataFormat === 'long' && !remote.readsLongData)
      add(
        'POOL_DATA_FORMAT_MISMATCH',
        'error',
        `the lane sends long pool data but remote pool ${remote.registryPool} reads only legacy data: the destination release reverts and the burned tokens are stuck`,
        'remotePool',
      )
    // the EVM reader judges the reverse mapping only on legacy lanes (`true` on long ones); a reader
    // that compares the stored bytes judges both, and says why
    if (!remote.mapsBack)
      add(
        'REMOTE_LANE_MISMATCH',
        'error',
        remote.mapsBackReason ??
          'the lane sends legacy pool data (no source token), but the remote lane back does not point at this token and a serving pool: the destination cannot tell which token was sent',
        'connection',
      )
    // the lane has a connection here: live outbound unless paused
    const liveOutbound = !c.isOutboundPaused
    if (remote.failsClosed !== undefined)
      add(
        'REMOTE_LANE_MISMATCH',
        // a send into a lane that reverts is stuck; a write that leaves the lane paused may proceed
        liveOutbound ? 'error' : 'warning',
        `the remote lane reverts every transfer in both directions: ${remote.failsClosed}`,
        'security',
      )
    if (remote.admitted === false)
      add(
        'LANE_NOT_ADMITTED',
        'warning',
        "the remote group's chain record does not admit this member now, so the remote lane is paused: transfers wait until it is admitted",
        'connection',
      )
    // the additional pool data, judged by the providers that judge it on chain: the remote token's on
    // what this lane sends, this token's on what arrives (legacy receive arrives empty)
    const laneKeyStr = guardLaneKey(key)
    const refused = facts.providerDataRefused?.get(laneKeyStr)
    if (refused !== undefined)
      add(
        'UID_MISMATCH',
        'error',
        `this token's additional pool data provider refuses to produce data for it (${refused}): every send reverts; use a provider that maps the token (a UID factory must have deployed it)`,
        'connection',
      )
    // a provider transition the caller confirmed for a direction read stopped (A31): a warning that
    // names the lane; any other lane, a live direction or an unread remote stays an error
    const transition = (direction: TransferDirection) =>
      transitions.get(laneKeyStr)?.has(direction) === true &&
      (direction === 'outbound'
        ? c.isOutboundPaused
        : facts.transitionInboundStopped?.get(laneKeyStr) === true)
    const stays = (direction: TransferDirection) =>
      ` (confirmed in confirmProviderTransition while the ${direction} is stopped: the lane stays paused until the providers match)`
    if (remote.remoteAcceptsOutbound === false)
      add(
        'UID_MISMATCH',
        transition('outbound') ? 'warning' : 'error',
        `the remote token's provider refuses the additional pool data this lane sends (${c.poolDataFormat === 'legacy' ? 'none: the lane sends legacy data' : (facts.additionalPoolData?.get(laneKeyStr) ?? 'none')}): the release there reverts (InvalidAdditionalPoolData) and the burned tokens are stuck; pair the providers, or send long data${transition('outbound') ? stays('outbound') : ''}`,
        'connection',
      )
    if (facts.localAcceptsInbound?.get(laneKeyStr) === false)
      add(
        'UID_MISMATCH',
        transition('inbound') ? 'warning' : 'error',
        `this token's provider refuses the additional pool data the remote side sends (${remote.remoteSendsData}): inbound releases revert here (InvalidAdditionalPoolData); pair the providers${transition('inbound') ? stays('inbound') : ''}`,
        'connection',
      )
    if (facts.localAcceptsLegacy?.get(laneKeyStr) === false)
      add(
        'UID_MISMATCH',
        'error',
        "a trusted remote pool may send legacy pool data, which carries no additional data, and this token's provider refuses empty data: such inbound releases revert; use no provider, or one that accepts empty data (the spec keeps allowLegacyPoolData on while a pool may still send legacy data) (C9)",
        'remotePool',
      )
    const hasProvider = facts.additionalPoolData?.has(laneKeyStr) === true || refused !== undefined
    if (remote.remoteProviderRefused !== undefined)
      add(
        'UID_MISMATCH',
        'warning',
        `${remote.remoteProviderRefused}: sends from the remote side revert there`,
        'connection',
      )
    // what the remote sends and accepts could not be read: fail closed, never pass
    if (
      remote.remoteSideUnread !== undefined ||
      (hasProvider && remote.remoteSendsData === undefined)
    )
      factFailures.push({
        ...key,
        scope: 'remote',
        status: 'unknown',
        reason:
          remote.remoteSideUnread ??
          "the additional pool data the remote side sends cannot be read, so this token's provider cannot be checked against it",
      })
    // a legacy send toward a remote multi-token pool that refuses legacy data from every pool serving
    // this PCM: each release there reverts (LegacyPoolDataNotAllowed; E11 review B1)
    if (
      c.poolDataFormat === 'legacy' &&
      remote.readsLongData &&
      !facts.unservedTokens?.has(getAddress(lane.tokenAddress)) &&
      remote.remoteAcceptsLegacyFrom !== undefined &&
      !remote.remoteAcceptsLegacyFrom.some((p) => serving.includes(getAddress(p)))
    )
      add(
        'POOL_DATA_FORMAT_MISMATCH',
        'error',
        `the lane sends legacy pool data, which remote multi-token pool ${remote.registryPool} refuses from this chain's pools (LegacyPoolDataNotAllowed): every release there reverts and the burned tokens are stuck; send long data`,
        'remotePool',
      )
    // legacy data names no source token: the lane must trust the sending pool with allowLegacyPoolData
    // (chainlink-ccip c950d9bc ConnectionPolicyStore._checkPoolData, LegacyPoolDataNotAllowed)
    const sender = c.remotePools.find((p) => p.address === remote.registryPool)
    if (remote.remoteSendsLegacy && sender && !sender.allowLegacyPoolData)
      add(
        'POOL_DATA_FORMAT_MISMATCH',
        'error',
        `remote pool ${remote.registryPool} sends legacy pool data, which this lane refuses from it (LegacyPoolDataNotAllowed): every inbound release reverts here; set allowLegacyPoolData on that remote pool, or have the remote side send long data`,
        'remotePool',
      )
    if (remote.uid != null && c.poolDataFormat === 'long') {
      const data = facts.additionalPoolData?.get(guardLaneKey(key))
      if (data === undefined || data.toLowerCase() !== remote.uid.toLowerCase())
        add(
          'UID_MISMATCH',
          'error',
          `the remote lane requires UID ${remote.uid} as the additional pool data of every inbound transfer, but this lane sends ${data ?? 'none'}: the destination refuses it (InvalidAdditionalPoolData); give the token the provider that answers this UID`,
          'connection',
        )
    }
  }
  return { findings: sortFindings(findings), factFailures }
}

/** ` (policy P, N tokens)` when the record resolves from a shared policy, for blast-radius reasons. */
function policyBlastRadius(
  state: MultiTokenPoolRecordState,
  lane: ProjectedMultiTokenPoolLane,
  type: LaneRecordType,
): string {
  if (lane.levels[type] !== 'policy-chain' && lane.levels[type] !== 'policy-default') return ''
  const token = tokenRecordsOf(state, lane.tokenAddress)
  const name = token?.policies[type]
  if (!name) return ''
  const word = policyKey(name, 'policyName')
  const count = state.tokens.filter((t) => {
    const p = t.policies[type]
    return p !== null && policyKey(p, 'policyName') === word
  }).length
  return ` (from ${type} policy ${name}, shared by ${count} token${count === 1 ? '' : 's'})`
}

/** Every token's lane on the given chains, after the write, for the shared-remote-token rule. @internal */
export function multiTokenPoolChainLanes(
  state: MultiTokenPoolRecordState,
  chains: readonly bigint[],
): ProjectedMultiTokenPoolLane[] {
  const want = new Set(chains)
  const lanes = state.tokens.flatMap((t) =>
    multiTokenPoolSupportedChains(state, t.tokenAddress)
      .filter((c) => want.has(c))
      .map((remoteChainSelector) => ({ tokenAddress: t.tokenAddress, remoteChainSelector })),
  )
  return resolveMultiTokenPoolLanes(state, lanes)
}

// one owner (projection.ts); re-exported for the importers of the guard
export { TRANSFER_DIRECTIONS }
const DIRECTIONS = TRANSFER_DIRECTIONS

/**
 * Validates guard options before any RPC: a write's own params (`prefix` empty) or the options a
 * snapshot sealed (`prefix` naming where they sit), with the same validators the reads use.
 * @throws {@link CCTParamsInvalidError} naming the first invalid option
 * @internal
 */
export function validateMultiTokenPoolGuardOptions(
  operation: string,
  prefix: string,
  o: Record<string, unknown>,
): asserts o is MultiTokenPoolGuardOptions {
  const at = (name: string) => `${prefix}${name}`
  if (o.allowDroppingDefaultCCVs !== undefined)
    validateBoolean(operation, at('allowDroppingDefaultCCVs'), o.allowDroppingDefaultCCVs)
  if (o.maxTransferFeeBps !== undefined)
    validateUint32(operation, at('maxTransferFeeBps'), o.maxTransferFeeBps)
  if (o.minDestGasOverhead !== undefined)
    validateUint32(operation, at('minDestGasOverhead'), o.minDestGasOverhead)
  if (o.confirmClosing !== undefined)
    validateLaneKeys(operation, at('confirmClosing'), o.confirmClosing, 0)
  if (o.confirmSecurityChanges !== undefined)
    validateLaneKeys(operation, at('confirmSecurityChanges'), o.confirmSecurityChanges, 0)
  if (o.confirmInboundDrained !== undefined)
    validateLaneKeys(operation, at('confirmInboundDrained'), o.confirmInboundDrained, 0)
  if (o.confirmAllowListChanges !== undefined)
    validateLaneKeys(operation, at('confirmAllowListChanges'), o.confirmAllowListChanges, 0)
  if (o.confirmOpening !== undefined) {
    validateLaneKeys(operation, at('confirmOpening'), o.confirmOpening, 0)
    o.confirmOpening.forEach((l, i) => {
      const { directions } = l as { directions?: unknown }
      validateArray(operation, at(`confirmOpening[${i}].directions`), directions)
      Array.from(directions, (d, j) =>
        validateOneOf(operation, at(`confirmOpening[${i}].directions[${j}]`), d, DIRECTIONS),
      )
    })
  }
  if (o.confirmDropped !== undefined) {
    validateArray(operation, at('confirmDropped'), o.confirmDropped)
    Array.from(o.confirmDropped, (d, i) => {
      const entry = at(`confirmDropped[${i}]`)
      const { lane, remotePools, flags } = (d ?? {}) as Record<string, unknown>
      if (lane === undefined)
        throw new CCTParamsInvalidError(
          operation,
          `${entry}.lane`,
          'is required: the lane the write drops pools from',
        )
      const { tokenAddress, remoteChainSelector } = lane as Record<string, unknown>
      validateAddress(operation, `${entry}.lane.tokenAddress`, tokenAddress)
      validateUint64(operation, `${entry}.lane.remoteChainSelector`, remoteChainSelector)
      if (remotePools !== undefined) {
        validateArray(operation, `${entry}.remotePools`, remotePools)
        parseUniqueRemoteAddresses(
          operation,
          `${entry}.remotePools`,
          remotePools,
          (lane as MultiTokenPoolLaneKey).remoteChainSelector,
        )
      }
      if (flags !== undefined) {
        validateArray(operation, `${entry}.flags`, flags)
        Array.from(flags, (f, j) =>
          validateOneOf(operation, `${entry}.flags[${j}]`, f, DROPPABLE_REMOTE_POOL_FLAGS),
        )
      }
    })
    assertUnique(
      operation,
      at('confirmDropped'),
      o.confirmDropped as readonly MultiTokenPoolInlineRemotePoolDrop[],
      (d) => guardLaneKey(d.lane),
      'lane',
    )
  }
  if (o.confirmProviderTransition !== undefined) {
    validateLaneKeys(operation, at('confirmProviderTransition'), o.confirmProviderTransition, 0)
    o.confirmProviderTransition.forEach((l, i) => {
      const { directions } = l as { directions?: unknown }
      validateArray(operation, at(`confirmProviderTransition[${i}].directions`), directions)
      Array.from(directions, (d, j) =>
        validateOneOf(
          operation,
          at(`confirmProviderTransition[${i}].directions[${j}]`),
          d,
          DIRECTIONS,
        ),
      )
    })
  }
  if (o.migrationWindowChains !== undefined) {
    validateArray(operation, at('migrationWindowChains'), o.migrationWindowChains)
    Array.from(o.migrationWindowChains, (c, i) =>
      validateUint64(operation, at(`migrationWindowChains[${i}]`), c),
    )
  }
}

/**
 * Whether a lane is live in a direction: it has a connection, and neither a pause nor a rate limit
 * stop holds that direction (so lifting a stop shows in `goingLive`). Shared with the pool-level
 * switches (a Router or a PCM), which make live only what the records keep live.
 * @internal
 */
export function liveIn(l: ProjectedMultiTokenPoolLane, d: TransferDirection): boolean {
  return (
    l.connection.hasConnection &&
    !(d === 'outbound' ? l.connection.isOutboundPaused : l.connection.isInboundPaused) &&
    !isLaneStopped(l.rateLimits, d)
  )
}

/**
 * What a write opens and makes live, per direction: `opened` gains a connection (with the directions
 * live after it), `goingLive` is live in a direction it was not live in before (an opened lane, or an
 * unpause).
 * @internal
 */
export function multiTokenPoolLaneTransitions(
  lanes: readonly { before: ProjectedMultiTokenPoolLane; after: ProjectedMultiTokenPoolLane }[],
): { opened: MultiTokenPoolLaneDirections[]; goingLive: MultiTokenPoolLaneDirections[] } {
  const entry = (l: ProjectedMultiTokenPoolLane, directions: TransferDirection[]) => ({
    tokenAddress: l.tokenAddress,
    remoteChainSelector: l.remoteChainSelector,
    directions,
  })
  const opened: MultiTokenPoolLaneDirections[] = []
  const goingLive: MultiTokenPoolLaneDirections[] = []
  for (const { before, after } of lanes) {
    if (!before.connection.hasConnection && after.connection.hasConnection)
      opened.push(
        entry(
          after,
          DIRECTIONS.filter((d) => liveIn(after, d)),
        ),
      )
    const newly = DIRECTIONS.filter((d) => liveIn(after, d) && !liveIn(before, d))
    if (newly.length) goingLive.push(entry(after, newly))
  }
  return { opened, goingLive }
}

/**
 * What a write drops from each lane's trusted remote pools: pools trusted before and not after, and
 * `allowLegacyPoolData` turned off on a pool kept. Lanes closed or opened by the write are not
 * drops (`confirmClosing` and `confirmOpening` cover them). Addresses are canonical spellings.
 * @internal
 */
export function multiTokenPoolDroppedPools(
  lanes: readonly { before: ProjectedMultiTokenPoolLane; after: ProjectedMultiTokenPoolLane }[],
): { lane: MultiTokenPoolLaneKey; remotePools: string[]; flags: 'allowLegacyPoolData'[] }[] {
  return droppedRemotePools(
    lanes
      .filter(
        ({ before, after }) => before.connection.hasConnection && after.connection.hasConnection,
      )
      .map(({ before, after }) => ({
        lane: { tokenAddress: after.tokenAddress, remoteChainSelector: after.remoteChainSelector },
        before: before.connection.remotePools,
        after: after.connection.remotePools,
      })),
  )
}

/** The record types the PCM's post-write `_checkLane` requires (each store's `checkLaneRecords`). */
const PCM_CHECKED_RECORD_TYPES = [
  'remotePool',
  'fee',
  'destOverhead',
  'rateLimit',
  'security',
] as const

/**
 * The PoolConfigManager's own post-write lane check (`_checkLane`), on the projection: every lane an
 * inline connection sets or a subset adds must resolve a record of each type the three stores check
 * (chainlink-ccip c950d9bc `PoolConfigManager.sol:852`; it runs even while `onlySubsetTokens` is
 * false). Returns a `RECORD_MISSING` error per missing record, so no RPC or `eth_simulateV1` is needed.
 * @internal
 */
export function multiTokenPoolPcmLaneCheck(
  after: MultiTokenPoolRecordState,
  changes: readonly MultiTokenPoolRecordChange[],
): MultiTokenPoolLaneFinding[] {
  return resolveMultiTokenPoolLanes(after, multiTokenPoolPcmCheckedLanes(changes)).flatMap((lane) =>
    PCM_CHECKED_RECORD_TYPES.filter((type) => lane.levels[type] === 'none').map(
      (type): MultiTokenPoolLaneFinding => ({
        check: 'RECORD_MISSING',
        severity: 'error',
        tokenAddress: lane.tokenAddress,
        remoteChainSelector: lane.remoteChainSelector,
        recordType: type,
        reason: `the lane resolves no ${type} record, and the PoolConfigManager checks every record after this write (_checkLane), so it reverts: write the ${type} record first (inline or through a policy)`,
      }),
    ),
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

/**
 * The lanes the PCM's post-write `_checkLane` runs on (chainlink-ccip c950d9bc
 * `PoolConfigManager.sol:587,603`, its only callers): each inline connection set, and each token a
 * subset update adds. The projected check and the `eth_simulateV1` bundle both use it.
 * @internal
 */
export function multiTokenPoolPcmCheckedLanes(
  changes: readonly MultiTokenPoolRecordChange[],
): MultiTokenPoolLaneKey[] {
  const keys = new Map<string, MultiTokenPoolLaneKey>()
  for (const c of changes) {
    if (c.kind === 'setInline' && c.type === 'connection')
      keys.set(guardLaneKey(c.record), {
        tokenAddress: getAddress(c.record.tokenAddress),
        remoteChainSelector: c.record.remoteChainSelector,
      })
    if (c.kind === 'updateSubsetTokens')
      for (const t of c.add ?? [])
        keys.set(guardLaneKey({ tokenAddress: t, remoteChainSelector: c.remoteChainSelector }), {
          tokenAddress: getAddress(t),
          remoteChainSelector: c.remoteChainSelector,
        })
  }
  return [...keys.values()]
}

/**
 * Whether a write makes an existing lane live again in some direction: an unpause, a lift, or a
 * bucket or record write that lifts a stop. Such a write always reads the remote side (no
 * attestations). A newly opened lane does not count: attesting the remote side of a lane being
 * opened toward a family the SDK cannot read is what attestations are for.
 * @internal
 */
export function multiTokenPoolMakesLive(
  lanes: readonly { before: ProjectedMultiTokenPoolLane; after: ProjectedMultiTokenPoolLane }[],
): boolean {
  const live = new Set(multiTokenPoolLaneTransitions(lanes).goingLive.map((l) => guardLaneKey(l)))
  return lanes.some((l) => l.before.connection.hasConnection && live.has(guardLaneKey(l.after)))
}
