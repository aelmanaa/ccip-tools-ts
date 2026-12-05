/**
 * checkMultiTokenPoolLane — the lane check: the post-state rules on the current state, plus the
 * token's registration, pauses and stops, the pool's mint and burn roles, and the remote inbound
 * limit against the remote outbound one.
 *
 * @packageDocumentation
 */

import { getAddress } from 'ethers'

import type { RateLimiterState } from '../../../../chain.ts'
import type { EVMChain } from '../../../../evm/index.ts'
import { resultToObject } from '../../../../evm/types.ts'
import { scaleDecimals } from '../../../../utils.ts'
import { CCTContractTypeInvalidError, CCTContractVersionUnsupportedError } from '../../../errors.ts'
import {
  type EVMCheckMultiTokenPoolLaneParams,
  type MultiTokenPoolFact,
  type MultiTokenPoolLaneCheckResult,
  type MultiTokenPoolLaneFinding,
  type MultiTokenPoolLaneRateLimits,
  sortFindings,
} from '../../../multi-token-pool.ts'
import { latestBlock } from '../../mined-block.ts'
import {
  type MultiTokenPoolVersion,
  poolConfigManagerContract,
} from '../../multi-token-pool/contracts.ts'
import { EVMQuery } from '../../query.ts'
import { IsBurner } from '../../token/operations/is-burner.ts'
import { IsMinter } from '../../token/operations/is-minter.ts'
import { validateArray, validateOneOf } from '../../validate.ts'
import { decodeTokenProfile, resolvePoolConfigManagerTarget } from '../contracts.ts'
import { readMultiTokenPoolGuardFacts } from '../guard-facts.ts'
import {
  type MultiTokenPoolGuardFactFailure,
  type MultiTokenPoolRemoteLaneFacts,
  TRANSFER_DIRECTIONS,
  evaluateMultiTokenPoolGuards,
  guardLaneKey,
  liveIn,
  multiTokenPoolChainLanes,
  multiTokenPoolRampFindings,
  requiredMultiTokenPoolGuardFacts,
  validateMultiTokenPoolGuardOptions,
} from '../guards.ts'
import { resolveMultiTokenPoolLanes } from '../projection.ts'
import { readMultiTokenPoolRecordState } from '../record-state.ts'
import {
  laneViewReads,
  readMultiTokenPoolLane,
  resolveLanePool,
  validateLaneParams,
} from './get-multi-token-pool-lane.ts'

const DIRECTIONS = TRANSFER_DIRECTIONS

/**
 * Runs the lane check on one lane, locally and on the remote side.
 * @throws {@link CCTParamsInvalidError} if a param is invalid (before any RPC)
 * @throws {@link CCTContractTypeInvalidError} if the pool is not a multi-token pool
 */
export class CheckMultiTokenPoolLane extends EVMQuery<
  EVMCheckMultiTokenPoolLaneParams,
  MultiTokenPoolLaneCheckResult
> {
  readonly name = 'checkMultiTokenPoolLane'
  readonly #reads = laneViewReads()
  readonly #isMinter = new IsMinter()
  readonly #isBurner = new IsBurner()

  protected prepare(params: EVMCheckMultiTokenPoolLaneParams): EVMCheckMultiTokenPoolLaneParams {
    validateLaneParams(this.name, params)
    if (params.expectOpen !== undefined) {
      validateArray(this.name, 'expectOpen', params.expectOpen)
      Array.from(params.expectOpen, (d, i) =>
        validateOneOf(this.name, `expectOpen[${i}]`, d, DIRECTIONS),
      )
    }
    validateMultiTokenPoolGuardOptions(this.name, '', {
      minDestGasOverhead: params.minDestGasOverhead,
      maxTransferFeeBps: params.maxTransferFeeBps,
      migrationWindowChains: params.migrationWindowChains,
    })
    return params
  }

  protected async read(
    chain: EVMChain,
    params: EVMCheckMultiTokenPoolLaneParams,
  ): Promise<MultiTokenPoolLaneCheckResult> {
    const poolAddress = await resolveLanePool(this.name, chain, params)
    const pcm = await resolvePoolConfigManagerTarget(chain, { poolAddress })
    return this.checkWith(chain, params, poolAddress, pcm)
  }

  /**
   * The lane check of `poolAddress`'s lane, judged on the records of `pcm` (the pool's own PCM, or a
   * PCM it would call after `setPoolConfigManager`).
   * @internal
   */
  async checkWith(
    chain: EVMChain,
    params: EVMCheckMultiTokenPoolLaneParams,
    poolAddress: string,
    pcm: { address: string; version: MultiTokenPoolVersion },
  ): Promise<MultiTokenPoolLaneCheckResult> {
    const blockTag = await latestBlock(chain)
    const key = {
      tokenAddress: getAddress(params.tokenAddress),
      remoteChainSelector: params.remoteChainSelector,
    }
    const [
      lane,
      {
        state,
        staticConfig: { tokenAdminRegistry },
      },
      [config],
    ] = await Promise.all([
      readMultiTokenPoolLane(chain, pcm, key, blockTag, this.#reads),
      readMultiTokenPoolRecordState(chain, pcm.address, pcm.version, {
        blockTag,
        extraChains: [key.remoteChainSelector],
      }),
      poolConfigManagerContract(chain, pcm.address, pcm.version).getTokenConfigBatch(
        [key.tokenAddress],
        { blockTag },
      ),
    ])
    const findings: MultiTokenPoolLaneFinding[] = []
    const add = (
      check: MultiTokenPoolLaneFinding['check'],
      severity: MultiTokenPoolLaneFinding['severity'],
      reason: string,
    ) => findings.push({ check, severity, ...key, reason })

    // one decode: an unknown flavor is a decode error, never a silently skipped role check
    const token = decodeTokenProfile(key.tokenAddress, resultToObject(config!), pcm.address)
    if (!token.isRegistered)
      add(
        'TOKEN_NOT_REGISTERED',
        'error',
        `the PoolConfigManager does not register ${key.tokenAddress}`,
      )

    // the post-state rules, on the lane as it is
    const [projected] = resolveMultiTokenPoolLanes(state, [key])
    let remote: MultiTokenPoolFact = 'unknown'
    if (!projected!.connection.hasConnection)
      add(
        'NO_CONNECTION',
        'error',
        'no connection resolves for this token and chain: the lane does not exist',
      )
    else {
      const facts = await readMultiTokenPoolGuardFacts({
        chain,
        poolConfigManager: pcm.address,
        version: pcm.version,
        tokenAdminRegistry,
        blockTag,
        poolAddress,
        requests: requiredMultiTokenPoolGuardFacts([projected!]),
        ...(params.getChain && { getChain: params.getChain }),
        ...(params.remoteAttestations && { remoteAttestations: params.remoteAttestations }),
        now: BigInt(Math.floor(Date.now() / 1000)),
        readRemoteRateLimits: true,
      })
      const evaluated = evaluateMultiTokenPoolGuards({
        after: state,
        lanes: [{ before: projected!, after: projected! }],
        chainLanes: multiTokenPoolChainLanes(state, [key.remoteChainSelector]),
        facts,
        options: {
          ...(params.minDestGasOverhead !== undefined && {
            minDestGasOverhead: params.minDestGasOverhead,
          }),
          ...(params.maxTransferFeeBps !== undefined && {
            maxTransferFeeBps: params.maxTransferFeeBps,
          }),
          ...(params.migrationWindowChains?.length && {
            migrationWindowChains: params.migrationWindowChains,
          }),
        },
      })
      findings.push(...evaluated.findings)
      // ramps: every direction the lane is live in needs v2 ramps (C-1)
      const ramps = multiTokenPoolRampFindings(
        key,
        TRANSFER_DIRECTIONS.filter((d) => liveIn(projected!, d)),
        facts,
      )
      findings.push(...ramps.findings)
      evaluated.factFailures.push(...ramps.failures)
      // fail closed: a fact that could not be read is an error finding, never a pass
      for (const f of evaluated.factFailures)
        if (f.scope === 'remote')
          add(
            'REMOTE_UNREADABLE',
            'error',
            `the remote side could not be checked (${f.reason}): pass getChain for ${key.remoteChainSelector}, or a remoteAttestations entry where the family has no reader`,
          )
        else add('LANE_UNREADABLE', 'error', `a local fact could not be read: ${f.reason}`)
      const read = facts.remoteLanes.get(guardLaneKey(key))
      remote = laneCheckRemote(evaluated.factFailures, read)
      // a remote burst the local inbound cannot absorb waits here until the bucket refills; the
      // remote limit is in remote token units, so compare in local units
      if (read?.status === 'known' && read.remoteOutboundUnknownReason !== undefined)
        add(
          'REMOTE_UNREADABLE',
          'warning',
          `the remote outbound limit could not be read (${read.remoteOutboundUnknownReason}), so the inbound limit was not compared with it`,
        )
      // both buckets, each side's fast-finality one falling back to its default one when it has none
      // or it is disabled, as the store does (C-3; CLD sets each inbound from the counterpart's
      // outbound, default and FTF alike)
      if (read?.status === 'known')
        for (const reason of inboundCoverReasons(lane.rateLimits, read, token.localDecimals))
          add('INBOUND_BELOW_REMOTE_OUTBOUND', 'warning', reason)
    }

    // pauses and stops, by the directions that must be open
    const expected = new Set(params.expectOpen ?? DIRECTIONS)
    for (const direction of DIRECTIONS) {
      const status = direction === 'outbound' ? lane.outboundStatus : lane.inboundStatus
      const severity = expected.has(direction) ? 'error' : 'warning'
      if (status.status === 'paused')
        add(
          'LANE_PAUSED',
          severity,
          `${direction} is paused (${status.scope} pause): lift it with the matching unpause`,
        )
      else if (lane.stopped[direction])
        add(
          'LANE_STOPPED',
          severity,
          `${direction} is stopped: its rate limit bucket is enabled with no capacity and no rate; lift it by writing a non-zero bucket (liftMultiTokenPoolLaneStops)`,
        )
    }

    // the pool must hold the roles its flavor uses: burn to send, mint to receive
    if (token.isRegistered) {
      const flavor = token.lockOrBurnFlavor
      if (flavor !== 'lock') {
        const needs = [
          ...(flavor !== 'burn-to-address' ? [['burn', this.#isBurner] as const] : []),
          ['mint', this.#isMinter] as const,
        ]
        for (const [role, op] of needs) {
          const holds = await op
            .query(chain, { tokenAddress: key.tokenAddress, account: poolAddress })
            .catch((err: unknown) => {
              // a token type the role reads do not know; anything else (transport) propagates
              if (
                err instanceof CCTContractTypeInvalidError ||
                err instanceof CCTContractVersionUnsupportedError
              )
                return undefined
              throw err
            })
          if (holds === false)
            add(
              'POOL_CANNOT_MINT_BURN',
              'error',
              `the pool ${poolAddress} lacks the ${role} role on ${key.tokenAddress}`,
            )
          else if (holds === undefined)
            add(
              'POOL_CANNOT_MINT_BURN',
              'warning',
              `the ${role} role of the pool on ${key.tokenAddress} cannot be read for this token type`,
            )
        }
      }
    }

    const sorted = sortFindings(findings)
    return { lane, findings: sorted, remote, ok: !sorted.some((f) => f.severity === 'error') }
  }
}

/**
 * The lane check's remote fact: a remote failure's status, else the read's. A remote registry that
 * names no pool for the token is `'missing'`, even while a token-scope pause or stop waives it (so
 * `ok` can be `true` with `'missing'`); nothing read is `'unknown'`.
 * @internal
 */
export function laneCheckRemote(
  factFailures: readonly Pick<MultiTokenPoolGuardFactFailure, 'scope' | 'status'>[],
  read: MultiTokenPoolRemoteLaneFacts | undefined,
): MultiTokenPoolFact {
  const failed = factFailures.find((f) => f.scope === 'remote')
  if (failed) return failed.status
  if (!read) return 'unknown'
  if (read.status === 'known' && read.registryPool === null) return 'missing'
  return read.status
}

/**
 * Where the local inbound limits do not cover the remote outbound ones (the spec's "each inbound
 * limit covers the other side's outbound limit", spec:1634): the default buckets, and the
 * fast-finality ones (each side's falling back to its default bucket when it has none or it is
 * disabled, as the store does; skipped when neither side has one in force); a remote bucket
 * disabled while the local one is enabled lets an unbounded burst out (C-3). The remote limits are
 * in remote token units, compared in local units. Empty when the remote outbound was not read.
 * @internal
 */
export function inboundCoverReasons(
  local: Pick<MultiTokenPoolLaneRateLimits, 'inbound' | 'fastFinalityInbound'>,
  remote: {
    remoteOutbound?: RateLimiterState
    remoteFastOutbound?: RateLimiterState
    remoteDecimals?: number
  },
  localDecimals: number,
): string[] {
  const { remoteOutbound, remoteDecimals } = remote
  if (remoteOutbound === undefined || remoteDecimals === undefined) return []
  const toLocal = (amount: bigint) => scaleDecimals(amount, remoteDecimals, localDecimals)
  const out: string[] = []
  const compare = (label: string, mine: RateLimiterState, theirs: RateLimiterState) => {
    if (!mine) return // no local limit: nothing waits here
    if (!theirs) {
      out.push(
        `the ${label}inbound limit (capacity ${mine.capacity}, rate ${mine.rate}) is enabled while the remote ${label}outbound one is disabled: any burst the remote side lets out waits here for the bucket to refill; set the remote ${label}outbound limit`,
      )
      return
    }
    const [capacity, rate] = [toLocal(theirs.capacity), toLocal(theirs.rate)]
    if (mine.capacity < capacity || mine.rate < rate)
      out.push(
        `the ${label}inbound limit (capacity ${mine.capacity}, rate ${mine.rate}) is below the remote ${label}outbound one (capacity ${capacity}, rate ${rate} in local units): a burst the remote side lets out waits here for the bucket to refill; raise the ${label}inbound limit`,
      )
  }
  compare('', local.inbound, remoteOutbound)
  const localFast = local.fastFinalityInbound ?? undefined
  const remoteFast = remote.remoteFastOutbound ?? undefined
  if (localFast || remoteFast)
    compare('fast-finality ', localFast ?? local.inbound, remoteFast ?? remoteOutbound)
  return out
}
