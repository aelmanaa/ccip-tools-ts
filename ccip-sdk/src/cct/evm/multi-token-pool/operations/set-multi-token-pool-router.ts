/**
 * setMultiTokenPoolRouter — `pool.setRouter(newRouter)`: points a multi-token pool at a new Router.
 *
 * @remarks The pool accepts `lockOrBurn` from the Router's OnRamps (`_onlyOnRamp`) and
 * `releaseOrMint` from its OffRamps, for every chain at once and from the next block (F8). For each
 * chain a lane the pool serves goes to (its PCM's lanes for the tokens the registry routes to it):
 * - every OffRamp the current Router lists must stay listed, or the messages in flight from that
 *   chain can no longer execute;
 * - a chain the new Router drops the OnRamp of has those lanes closed outbound: refused unless each
 *   is listed in `confirmClosing` (F11), and reported in `closing`;
 * - a chain the new Router adds an OnRamp (or OffRamps) for has those lanes made live in that
 *   direction, only where the records keep it live (not paused, not stopped: E6's rule); each runs
 *   the lane check (`checkMultiTokenPoolLane`, no attestations) in those directions, and any error
 *   finding refuses the write. A held direction is a warning: its unpause or lift check judges it;
 * - an OnRamp swapped for another one is a warning (`RAMP_CHANGED`).
 * The new Router must report `Router` (`typeAndVersion`). Its ramps are read from the chain at the
 * build block, never from an address table. What the write is judged on is sealed: the snapshot
 * check re-reads it.
 *
 * @packageDocumentation
 */

import { type Result, ZeroAddress, getAddress } from 'ethers'

import type { ChainGetter } from '../../../../chain.ts'
import type { EVMChain } from '../../../../evm/index.ts'
import { resultToObject } from '../../../../evm/types.ts'
import { CCTParamsInvalidError } from '../../../errors.ts'
import type { MultiTokenPoolLaneFinding, MultiTokenPoolLaneKey } from '../../../multi-token-pool.ts'
import type { MultiTokenPoolLaneDirections } from '../../pool-config-manager/contracts.ts'
import {
  multiTokenPoolRampFindings,
  validateMultiTokenPoolGuardOptions,
} from '../../pool-config-manager/guards.ts'
import { CheckMultiTokenPoolLane } from '../../pool-config-manager/operations/check-multi-token-pool-lane.ts'
import { laneKey } from '../../pool-config-manager/projection.ts'
import { readMultiTokenPoolRecordState } from '../../pool-config-manager/record-state.ts'
import { validateNonZeroAddress } from '../../validate.ts'
import {
  POOL_CONFIG_MANAGER_TYPE,
  multiTokenPoolContract,
  multiTokenPoolFunctionOf,
  resolveMultiTokenPoolContract,
} from '../contracts.ts'
import {
  type MultiTokenPoolLaneHolds,
  checkLanesGoingLive,
  multiTokenPoolLaneHolds,
  multiTokenPoolLanesServedBy,
  splitGoingLive,
} from '../lanes-going-live.ts'
import {
  type MultiTokenPoolOwnedWriteContext,
  type MultiTokenPoolOwnedWriteImpact,
  MultiTokenPoolOwnedWriteOperation,
  SEALED_OWNED_WRITE,
  ownedTargetInterface,
} from '../owned-write-operation.ts'
import { type RouterRampVersions, readRampVersions, readRouterRamps } from '../router-ramps.ts'
import { assertRouterRegistry } from '../router-registries.ts'
import type { MultiTokenPoolUnsignedTx } from '../write-operation.ts'

/** `setMultiTokenPoolRouter`. Pool owner. */
export type SetMultiTokenPoolRouterParams = {
  /** The multi-token pool. */
  poolAddress: string
  /** The new Router; it must list every OffRamp the current one lists for the pool's chains. */
  router: string
  /** Resolves the remote chains the lane check reads, for chains the new Router opens. */
  getChain?: ChainGetter
  /** Lanes the caller agrees the new Router closes outbound (it lists no OnRamp to their chain). */
  confirmClosing?: MultiTokenPoolLaneKey[]
  /** The pool owner; optional when generating an unsigned transaction. */
  sender?: string
}

type Parsed = SetMultiTokenPoolRouterParams & { confirmClosing: MultiTokenPoolLaneKey[] }

/** One chain's ramps on the current and the new Router, as sealed. */
type ChainRamps = { onRamp: [string, string]; offRamps: [string[], string[]] }

const PATHS = {
  router: 'pool.router',
  pcm: 'pool.poolConfigManager',
  served: 'lanes.served',
  holds: 'lanes.holds',
  ramps: (chain: bigint) => `ramps.${chain}`,
  /** The new Router's ramps for the chain, with the versions they report (C-1, review B1). */
  versions: (chain: bigint) => `rampVersions.${chain}`,
} as const

/** The new Router's sealed ramps for a chain, back as the C-1 rule reads them. */
const rampVersionsOf = (facts: Record<string, unknown>, c: bigint): RouterRampVersions[] =>
  (
    facts[PATHS.versions(c)] as {
      router: string
      onRamp: { address: string; version: string | null } | null
      offRamps: { address: string; version: string | null }[]
    }[]
  ).map((r) => ({
    router: r.router,
    onRamp: r.onRamp && { address: r.onRamp.address, version: r.onRamp.version ?? undefined },
    offRamps: r.offRamps.map((o) => ({ address: o.address, version: o.version ?? undefined })),
  }))

/** The sealed served lane keys, back as lanes. */
const lanesOf = (keys: readonly string[]): MultiTokenPoolLaneKey[] =>
  keys.map((k) => {
    const [tokenAddress, chain] = k.split(':')
    return { tokenAddress: tokenAddress!, remoteChainSelector: BigInt(chain!) }
  })

/** The sealed ramps, per chain. */
const rampsOf = (facts: Record<string, unknown>): [bigint, ChainRamps][] =>
  Object.entries(facts)
    .filter(([path]) => path.startsWith('ramps.'))
    .map(([path, value]) => [BigInt(path.slice('ramps.'.length)), value as ChainRamps])

/** Points a multi-token pool at a new Router. Pool owner. */
export class SetMultiTokenPoolRouter extends MultiTokenPoolOwnedWriteOperation<
  'pool',
  SetMultiTokenPoolRouterParams,
  Parsed,
  MultiTokenPoolUnsignedTx
> {
  readonly name = 'setMultiTokenPoolRouter'
  protected readonly kind = 'pool'
  protected readonly sealing = SEALED_OWNED_WRITE
  readonly #laneCheck = new CheckMultiTokenPoolLane()

  /** Validates the Router as main's `setDynamicConfig` (non-zero), and the confirmed lanes. */
  protected override prepare(params: SetMultiTokenPoolRouterParams): Parsed {
    super.prepare(params)
    validateNonZeroAddress(this.name, 'router', params.router)
    const { confirmClosing = [] } = params
    validateMultiTokenPoolGuardOptions(this.name, '', { confirmClosing })
    return { ...params, router: getAddress(params.router), confirmClosing }
  }

  /**
   * The current Router and PCM, the lanes the pool serves (registry-routed) and how their records
   * hold each direction, and for each of their chains the OnRamp and OffRamps on both Routers, all
   * at the build block.
   */
  protected override async readFacts(
    chain: EVMChain,
    { router }: Parsed,
    { address, version, blockTag }: Omit<MultiTokenPoolOwnedWriteContext, 'facts'>,
  ): Promise<Record<string, unknown>> {
    await this.#assertRouter(chain, router)
    const pool = multiTokenPoolContract(chain, address, version)
    const [current, pcmAddress] = await Promise.all([
      pool.getRouter({ blockTag }).then((r) => getAddress(resultToObject(r))),
      pool.getPoolConfigManager({ blockTag }).then((r) => getAddress(resultToObject(r))),
    ])
    const pcm = await resolveMultiTokenPoolContract(chain, pcmAddress, [POOL_CONFIG_MANAGER_TYPE])
    const { state, staticConfig } = await readMultiTokenPoolRecordState(
      chain,
      pcmAddress,
      pcm.version,
      { blockTag },
    )
    // the PCM's registry is immutable: every ramp the new Router uses must report it (C-7, review M4)
    await assertRouterRegistry(
      chain,
      this.name,
      'router',
      router,
      getAddress(staticConfig.tokenAdminRegistry),
      blockTag,
    )
    const served = await multiTokenPoolLanesServedBy(chain, {
      poolConfigManager: pcmAddress,
      version: pcm.version,
      state,
      tokenAdminRegistry: getAddress(staticConfig.tokenAdminRegistry),
      pool: address,
      blockTag,
    })
    const chains = [...new Set(served.map((l) => l.remoteChainSelector))].sort((a, b) =>
      a < b ? -1 : a > b ? 1 : 0,
    )
    const [holds, before, after, versions] = await Promise.all([
      multiTokenPoolLaneHolds(chain, state, served, blockTag),
      readRouterRamps(chain, current, chains, blockTag),
      readRouterRamps(chain, router, chains, blockTag),
      readRampVersions(chain, [router], chains, blockTag),
    ])
    return {
      [PATHS.router]: current,
      [PATHS.pcm]: pcmAddress,
      [PATHS.served]: served.map((l) => l.key),
      [PATHS.holds]: holds,
      ...Object.fromEntries(
        chains.map((c, i): [string, ChainRamps] => [
          PATHS.ramps(c),
          {
            onRamp: [before[i]!.onRamp, after[i]!.onRamp],
            offRamps: [before[i]!.offRamps, after[i]!.offRamps],
          },
        ]),
      ),
      // sealed: a version that moves before the send is a state change
      ...Object.fromEntries(
        chains.map((c) => [
          PATHS.versions(c),
          (versions.get(String(c)) ?? []).map((r) => ({
            router: r.router,
            onRamp: r.onRamp && { address: r.onRamp.address, version: r.onRamp.version ?? null },
            offRamps: r.offRamps.map((o) => ({ address: o.address, version: o.version ?? null })),
          })),
        ]),
      ),
    }
  }

  /** Refuses a contract that does not report `Router` (the settled trust rule: `typeAndVersion`). */
  async #assertRouter(chain: EVMChain, router: string): Promise<void> {
    let type: string | undefined
    try {
      ;[type] = await chain.typeAndVersion(router)
    } catch (cause) {
      throw new CCTParamsInvalidError(
        this.name,
        'router',
        `${router} is not a Router: it reports no typeAndVersion`,
        {
          cause: cause instanceof Error ? cause : undefined,
        },
      )
    }
    if (type !== 'Router')
      throw new CCTParamsInvalidError(
        this.name,
        'router',
        `${router} is not a Router: it reports ${type}`,
      )
  }

  /**
   * Refuses a chain whose current OffRamps the new Router drops (messages in flight would strand),
   * and lanes it closes outbound that `confirmClosing` does not list.
   */
  protected encode(
    _chain: EVMChain,
    { router, confirmClosing }: Parsed,
    ctx: MultiTokenPoolOwnedWriteContext,
  ): string {
    for (const [c, { offRamps }] of rampsOf(ctx.facts)) {
      const dropped = offRamps[0].filter((o) => !offRamps[1].includes(o))
      if (dropped.length)
        throw this.refuse(
          'router',
          `${router} does not list the OffRamps ${dropped.join(', ')} the current Router lists for chain ${c}: messages in flight from it could no longer execute on this pool`,
        )
    }
    const confirmed = new Set(
      confirmClosing.map((l) => laneKey(l.tokenAddress, l.remoteChainSelector)),
    )
    const unconfirmed = this.#closing(ctx.facts)
      .map((l) => laneKey(l.tokenAddress, l.remoteChainSelector))
      .filter((k) => !confirmed.has(k))
    if (unconfirmed.length)
      throw new CCTParamsInvalidError(
        this.name,
        'confirmClosing',
        `${router} lists no OnRamp to the chain of ${unconfirmed.length} lane(s) the pool serves (${unconfirmed.join(', ')}): every send on them reverts (CallerIsNotARampOnRouter). List them in confirmClosing to proceed`,
        { context: { lanes: unconfirmed } },
      )
    return ownedTargetInterface(ctx).encodeFunctionData(multiTokenPoolFunctionOf(this.name), [
      router,
    ])
  }

  /** The served lanes on chains whose OnRamp the new Router drops: closed outbound. */
  #closing(facts: Record<string, unknown>): MultiTokenPoolLaneDirections[] {
    const closes = new Set(
      rampsOf(facts)
        .filter(([, { onRamp }]) => onRamp[0] !== ZeroAddress && onRamp[1] === ZeroAddress)
        .map(([c]) => c),
    )
    return lanesOf(facts[PATHS.served] as string[])
      .filter((l) => closes.has(l.remoteChainSelector))
      .map((l) => ({ ...l, directions: ['outbound'] }))
  }

  /**
   * The lanes the new Router opens (an OnRamp, or OffRamps, where the current Router has none) go
   * live where the records keep them live; those run the lane check, and an error finding refuses
   * the write. Held directions, closures and swapped OnRamps are reported.
   */
  protected override async judge(
    chain: EVMChain,
    { getChain }: Parsed,
    ctx: MultiTokenPoolOwnedWriteContext,
  ): Promise<MultiTokenPoolOwnedWriteImpact> {
    const served = lanesOf(ctx.facts[PATHS.served] as string[])
    const opens = new Map<bigint, ('outbound' | 'inbound')[]>()
    const swapped = new Set<bigint>()
    for (const [c, { onRamp, offRamps }] of rampsOf(ctx.facts)) {
      const directions: ('outbound' | 'inbound')[] = []
      if (onRamp[0] === ZeroAddress && onRamp[1] !== ZeroAddress) directions.push('outbound')
      if (!offRamps[0].length && offRamps[1].length) directions.push('inbound')
      if (directions.length) opens.set(c, directions)
      if (onRamp[0] !== ZeroAddress && onRamp[1] !== ZeroAddress && onRamp[0] !== onRamp[1])
        swapped.add(c)
    }
    const { goingLive, held } = splitGoingLive(
      served
        .filter((l) => opens.has(l.remoteChainSelector))
        .map((l) => ({ ...l, directions: opens.get(l.remoteChainSelector)! })),
      ctx.facts[PATHS.holds] as MultiTokenPoolLaneHolds,
      'the new Router',
    )
    const warnings = goingLive.length
      ? await checkLanesGoingLive(this.name, this.#laneCheck, chain, {
          pool: ctx.address,
          pcm: {
            address: ctx.facts[PATHS.pcm] as string,
            version: (
              await resolveMultiTokenPoolContract(chain, ctx.facts[PATHS.pcm] as string, [
                POOL_CONFIG_MANAGER_TYPE,
              ])
            ).version,
          },
          goingLive,
          ...(getChain && { getChain }),
          what: 'the new Router',
        })
      : []
    // C-1 on the new Router (review B1): every direction the records keep live after the swap,
    // already live or going live, needs v2 ramps there; a pre-v2 ramp refuses the swap
    const ramps = new Map(
      rampsOf(ctx.facts).map(([c]) => [String(c), rampVersionsOf(ctx.facts, c)] as const),
    )
    const rampFindings = served.flatMap((l) => {
      const hold = (ctx.facts[PATHS.holds] as MultiTokenPoolLaneHolds)[
        laneKey(l.tokenAddress, l.remoteChainSelector)
      ]
      const live = (['outbound', 'inbound'] as const).filter((d) => hold?.[d] === 'live')
      const r = multiTokenPoolRampFindings(l, live, { rampVersions: ramps })
      return [
        ...r.findings,
        ...r.failures.map((f): MultiTokenPoolLaneFinding => ({
          check: 'RAMP_NOT_V2',
          severity: 'error',
          tokenAddress: f.tokenAddress,
          remoteChainSelector: f.remoteChainSelector,
          reason: f.reason,
        })),
      ]
    })
    const rampErrors = rampFindings.filter((f) => f.severity === 'error')
    if (rampErrors.length)
      throw new CCTParamsInvalidError(
        this.name,
        'router',
        `the new Router routes live lanes through pre-v2 ramps: ${rampErrors
          .map((f) => `${f.tokenAddress} → ${f.remoteChainSelector}: ${f.reason}`)
          .join('; ')}`,
        { context: { findings: rampErrors } },
      )
    const closing = this.#closing(ctx.facts)
    const reported: MultiTokenPoolLaneFinding[] = [
      ...rampFindings,
      ...closing.map((l): MultiTokenPoolLaneFinding => ({
        check: 'LANE_CLOSED',
        severity: 'warning',
        tokenAddress: l.tokenAddress,
        remoteChainSelector: l.remoteChainSelector,
        reason:
          'the new Router lists no OnRamp to this chain: the lane closes outbound (confirmed in confirmClosing)',
      })),
      ...served
        .filter((l) => swapped.has(l.remoteChainSelector))
        .map((l): MultiTokenPoolLaneFinding => ({
          check: 'RAMP_CHANGED',
          severity: 'warning',
          tokenAddress: l.tokenAddress,
          remoteChainSelector: l.remoteChainSelector,
          reason: `the new Router swaps the OnRamp to this chain for another one: sends go through ${(ctx.facts[PATHS.ramps(l.remoteChainSelector)] as ChainRamps).onRamp[1]}`,
        })),
    ]
    const affected = new Map<string, MultiTokenPoolLaneKey>()
    for (const l of [...goingLive, ...held, ...closing])
      affected.set(laneKey(l.tokenAddress, l.remoteChainSelector), {
        tokenAddress: l.tokenAddress,
        remoteChainSelector: l.remoteChainSelector,
      })
    return {
      affectedLanes: [...affected.values()],
      goingLive,
      ...(closing.length && { closing }),
      warnings: [...warnings, ...held, ...reported],
    }
  }

  /** The confirmed closures (no calldata carries them). */
  protected override confirmations({ confirmClosing }: Parsed): Record<string, unknown> {
    return confirmClosing.length
      ? {
          closing: confirmClosing.map((l) => laneKey(l.tokenAddress, l.remoteChainSelector)).sort(),
        }
      : {}
  }

  /** The pool and the Router are the calldata; the closures the proposal confirmed are sealed. */
  override paramsFromCalldata(
    args: Result,
    target: string,
    sender: string,
    sealed: Record<string, unknown>,
  ): SetMultiTokenPoolRouterParams {
    const closing = sealed['confirm.closing']
    return {
      poolAddress: target,
      router: getAddress(String(args[0])),
      ...(Array.isArray(closing) && { confirmClosing: lanesOf(closing as string[]) }),
      sender,
    }
  }
}
