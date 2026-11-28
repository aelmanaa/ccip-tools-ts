/**
 * The lanes a pool-level change (a Router, a PoolConfigManager) makes live, and their lane check:
 * shared by `setMultiTokenPoolRouter` and `setPoolConfigManager`.
 *
 * A direction goes live only when the PCM's records keep it live (E6's rule, `liveIn`: connected,
 * not paused, not stopped) and the change opens it. A held direction (paused or stopped) is
 * reported as a warning: the unpause or lift check judges it when it goes live (A25), so the safe
 * "pause, then switch" order is never refused.
 *
 * @packageDocumentation
 */

import { getAddress } from 'ethers'

import type { ChainGetter } from '../../../chain.ts'
import type { EVMChain } from '../../../evm/index.ts'
import { CCTParamsInvalidError } from '../../errors.ts'
import {
  type MultiTokenPoolLaneFinding,
  type MultiTokenPoolLaneKey,
  isLaneStopped,
} from '../../multi-token-pool.ts'
import type { MultiTokenPoolLaneDirections } from '../pool-config-manager/contracts.ts'
import { liveIn } from '../pool-config-manager/guards.ts'
import type { CheckMultiTokenPoolLane } from '../pool-config-manager/operations/check-multi-token-pool-lane.ts'
import {
  laneKey,
  multiTokenPoolSupportedChains,
  resolveMultiTokenPoolLanes,
} from '../pool-config-manager/projection.ts'
import {
  type readMultiTokenPoolRecordState,
  fillProviderAnswers,
} from '../pool-config-manager/record-state.ts'
import { readPoolsServingPoolConfigManager } from '../pool-config-manager/serving-pools.ts'
import type { MultiTokenPoolVersion } from './contracts.ts'

type RecordState = Awaited<ReturnType<typeof readMultiTokenPoolRecordState>>['state']
type Direction = 'outbound' | 'inbound'
const DIRECTIONS: readonly Direction[] = ['outbound', 'inbound']

/**
 * The lanes a PCM resolves for the tokens the registry routes to `pool`, sorted by key: a token the
 * registry routes to another pool sharing the PCM is not this pool's (m1).
 * @internal
 */
export async function multiTokenPoolLanesServedBy(
  chain: EVMChain,
  {
    poolConfigManager,
    version,
    state,
    tokenAdminRegistry,
    pool,
    blockTag,
  }: {
    poolConfigManager: string
    version: MultiTokenPoolVersion
    state: RecordState
    tokenAdminRegistry: string
    pool: string
    blockTag: number
  },
): Promise<(MultiTokenPoolLaneKey & { key: string })[]> {
  const tokens = state.tokens.map((t) => t.tokenAddress)
  const { entries } = await readPoolsServingPoolConfigManager(chain, {
    poolConfigManager,
    version,
    tokenAdminRegistry,
    tokens,
    blockTag,
  })
  return tokens
    .filter((t) => entries.get(getAddress(t))?.pool === getAddress(pool))
    .flatMap((tokenAddress) =>
      multiTokenPoolSupportedChains(state, tokenAddress).map((remoteChainSelector) => ({
        tokenAddress,
        remoteChainSelector,
        key: laneKey(tokenAddress, remoteChainSelector),
      })),
    )
    .sort((a, b) => a.key.localeCompare(b.key))
}

/** Per lane key, how its records hold each direction: `'live'`, `'paused'` or `'stopped'`. */
export type MultiTokenPoolLaneHolds = Record<
  string,
  Record<Direction, 'live' | 'paused' | 'stopped'>
>

/**
 * How the PCM's records hold each direction of `lanes` (E6's `liveIn`), at `blockTag`; `state` gains
 * the provider answers its policy lanes need.
 * @internal
 */
export async function multiTokenPoolLaneHolds(
  chain: EVMChain,
  state: RecordState,
  lanes: readonly MultiTokenPoolLaneKey[],
  blockTag: number,
): Promise<MultiTokenPoolLaneHolds> {
  await fillProviderAnswers(chain, state, lanes, blockTag)
  return Object.fromEntries(
    resolveMultiTokenPoolLanes(state, lanes).map((l) => [
      laneKey(l.tokenAddress, l.remoteChainSelector),
      Object.fromEntries(
        DIRECTIONS.map((d) => [
          d,
          liveIn(l, d)
            ? 'live'
            : isLaneStopped(l.rateLimits, d) && l.connection.hasConnection
              ? 'stopped'
              : 'paused',
        ]),
      ) as Record<Direction, 'live' | 'paused' | 'stopped'>,
    ]),
  )
}

/**
 * Splits the directions a change opens into those that go live (the records keep them live) and
 * warnings for those held: a held direction is judged by the unpause or lift check.
 * @internal
 */
export function splitGoingLive(
  opens: readonly MultiTokenPoolLaneDirections[],
  holds: MultiTokenPoolLaneHolds,
  what: string,
): { goingLive: MultiTokenPoolLaneDirections[]; held: MultiTokenPoolLaneFinding[] } {
  const goingLive: MultiTokenPoolLaneDirections[] = []
  const held: MultiTokenPoolLaneFinding[] = []
  for (const lane of opens) {
    const hold = holds[laneKey(lane.tokenAddress, lane.remoteChainSelector)]
    const live = lane.directions.filter((d) => hold?.[d] === 'live')
    if (live.length) goingLive.push({ ...lane, directions: live })
    for (const d of lane.directions.filter((d) => hold?.[d] !== 'live'))
      held.push({
        check: hold?.[d] === 'stopped' ? 'LANE_STOPPED' : 'LANE_PAUSED',
        severity: 'warning',
        tokenAddress: lane.tokenAddress,
        remoteChainSelector: lane.remoteChainSelector,
        reason: `${what} opens ${d}, but it stays ${hold?.[d] ?? 'held'}: it goes live only when lifted, and that check judges it`,
      })
  }
  return { goingLive, held }
}

/**
 * Runs the lane check on each lane going live, in the directions it goes live; any error finding
 * refuses the write with one formatted message (`param: 'guards'`), the rest are returned.
 * @throws {@link CCTParamsInvalidError} if a lane going live has an error finding
 * @internal
 */
export async function checkLanesGoingLive(
  operation: string,
  laneCheck: CheckMultiTokenPoolLane,
  chain: EVMChain,
  {
    pool,
    pcm,
    goingLive,
    getChain,
    what,
  }: {
    pool: string
    pcm: { address: string; version: MultiTokenPoolVersion }
    goingLive: readonly MultiTokenPoolLaneDirections[]
    getChain?: ChainGetter
    what: string
  },
): Promise<MultiTokenPoolLaneFinding[]> {
  const findings: MultiTokenPoolLaneFinding[] = []
  for (const lane of goingLive) {
    const { findings: f } = await laneCheck.checkWith(
      chain,
      {
        poolAddress: pool,
        tokenAddress: lane.tokenAddress,
        remoteChainSelector: lane.remoteChainSelector,
        expectOpen: lane.directions,
        ...(getChain && { getChain }),
      },
      pool,
      pcm,
    )
    findings.push(...f)
  }
  const errors = findings.filter((f) => f.severity === 'error')
  if (errors.length)
    throw new CCTParamsInvalidError(
      operation,
      'guards',
      `${what} makes ${goingLive.length} lane(s) live with ${errors.length} problem(s): ${errors
        .map((f) => `${f.check} on ${f.tokenAddress} → ${f.remoteChainSelector}: ${f.reason}`)
        .join('; ')}`,
      { context: { findings: errors } },
    )
  return findings.filter((f) => f.severity !== 'error')
}
