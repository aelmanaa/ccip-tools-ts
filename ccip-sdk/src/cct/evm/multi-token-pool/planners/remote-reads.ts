/**
 * Where a migration's remote side stands (E11 review M5): read with the shared remote helpers
 * (`remoteChainOf`, `locateRemoteRegistry`, `readRegistryPool`, the lane read), so errors and
 * attestations follow one rule. Transport errors propagate; a side the SDK cannot read is `unread`,
 * attestable only where the read is impossible (a family it does not read, a `getChain` that failed),
 * never for an EVM remote without `getChain`.
 *
 * @packageDocumentation
 */

import { Contract, Interface, ZeroAddress, getAddress, toBeHex, zeroPadValue } from 'ethers'

import type { ChainGetter } from '../../../../chain.ts'
import { CCIPTokenPoolChainConfigNotFoundError } from '../../../../errors/index.ts'
import { interfaces } from '../../../../evm/const.ts'
import { EVMChain } from '../../../../evm/index.ts'
import { ChainFamily } from '../../../../networks.ts'
import { CCIPVersion } from '../../../../types.ts'
import { remoteChainOf } from '../../../multi-token-pool-guard-core.ts'
import type { MultiTokenPoolLane } from '../../../multi-token-pool.ts'
import { decodeRemoteAddress, laneFamilyOf } from '../../../remote-address.ts'
import { GetAllCCVConfigs, GetThresholdAmount } from '../../advanced-pool-hooks/operations/index.ts'
import { locateRemoteRegistry } from '../../pool-config-manager/guard-facts.ts'
import { GetMultiTokenPoolLaneVerifications } from '../../pool-config-manager/operations/index.ts'
import { readRegistryPool } from '../../pool-config-manager/serving-pools.ts'
import { GetAdvancedPoolHooks } from '../../token-pool/operations/index.ts'
import { reportsMultiTokenPool } from '../contracts.ts'

/** Where one remote side of a migration stands. @internal */
export type MigrationRemote =
  | {
      /** The remote registry names the remote multi-token pool for the counterpart. */
      switched: boolean
      /** The remote multi-token pool's lane back sends legacy pool data (`undefined`: no lane yet). */
      sendsLegacy?: boolean
      /** The remote registry's pool trusts this chain's multi-token pool. */
      ready: boolean
    }
  | {
      /** Why the SDK cannot read it. */
      unread: string
      /** Whether an attestation may stand in (the read is impossible, not merely not configured). */
      attestable: boolean
    }

/** The lane read the migration uses (the planners' `reads.remoteLane`). @internal */
export type RemoteLaneRead = (
  remote: EVMChain,
  lane: { poolAddress: string; tokenAddress: string; remoteChainSelector: bigint },
) => Promise<MultiTokenPoolLane>

/**
 * Reads one remote side of a migration: the remote registry's pool for the counterpart (switched or
 * not), the remote multi-token pool's lane back (the format it sends), and whether the registry's pool
 * trusts this chain's multi-token pool. Transport errors propagate.
 * @internal
 */
export async function readMigrationRemote(
  local: EVMChain,
  getChain: ChainGetter | undefined,
  input: {
    remoteChainSelector: bigint
    /**
     * The remote multi-token pool; absent for a lane that stays legacy (the registry is found from
     * `remotePool`, and the side never switches).
     */
    remoteMultiTokenPool?: string
    /** A remote pool of the legacy lane, to find the registry from when no multi-token pool is named. */
    remotePool?: string
    remoteToken: string
    localPool: string
    remoteLane: RemoteLaneRead
  },
): Promise<MigrationRemote> {
  const c = input.remoteChainSelector
  const remote = await remoteChainOf({ ...(getChain && { getChain }) }, c)
  if ('status' in remote)
    return { unread: remote.reason, attestable: !!getChain || laneFamilyOf(c) !== ChainFamily.EVM }
  if (!(remote instanceof EVMChain))
    return {
      unread: `the SDK reads the migration state of an EVM remote only (${c})`,
      attestable: true,
    }
  const self = local.network.chainSelector
  const token = getAddress(decodeRemoteAddress(input.remoteToken, c))
  const locator = input.remoteMultiTokenPool ?? input.remotePool
  if (!locator) return { unread: 'the lane trusts no remote pool', attestable: true }
  const registry = await locateRemoteRegistry(remote, locator)
  if (typeof registry !== 'string') return { unread: registry.reason, attestable: true }
  const registryPool = await readRegistryPool(remote, registry, token)
  const view = input.remoteMultiTokenPool
    ? await input.remoteLane(remote, {
        poolAddress: input.remoteMultiTokenPool,
        tokenAddress: token,
        remoteChainSelector: self,
      })
    : undefined
  let ready = false
  if (registryPool) {
    const back = await remote.getTokenPoolRemotes(registryPool, self, { token }).then(
      (r) => Object.values(r)[0],
      (err: unknown) => {
        if (err instanceof CCIPTokenPoolChainConfigNotFoundError) return undefined
        throw err
      },
    )
    ready = !!back?.remotePools.some((p) => p.toLowerCase() === input.localPool.toLowerCase())
  }
  return {
    switched:
      !!input.remoteMultiTokenPool && registryPool === getAddress(input.remoteMultiTokenPool),
    ...(view?.exists && { sendsLegacy: view.poolDataFormat === 'legacy' }),
    ready,
  }
}

/** A remote side's gas budget toward this chain, or why it cannot be read. @internal */
export type RemoteGasBudget =
  | {
      /** The `destGasOverhead` the remote side prices transfers to this chain with. */
      gas: number
      /** Where it comes from. */
      source: 'pool' | 'fee-quoter token' | 'fee-quoter default'
    }
  | {
      /** The remote registry names no pool: nothing is sent toward this chain. */
      none: true
    }
  | { unread: string; attestable: boolean }

/**
 * The gas a remote side budgets for a token transfer toward this chain (spec "Setting transfer
 * budgets", step 2; D10): its registry pool's enabled fee config (2.0 and later, a multi-token pool
 * included), else the FeeQuoter's token config, else the FeeQuoter's default for this chain. An
 * execution sized below the multi-token pool's release runs out of gas here and needs manual
 * execution. Transport errors propagate.
 * @internal
 */
export async function readRemoteGasBudget(
  local: EVMChain,
  getChain: ChainGetter | undefined,
  input: { remoteChainSelector: bigint; remoteToken: string; remotePool: string },
): Promise<RemoteGasBudget> {
  const c = input.remoteChainSelector
  const remote = await remoteChainOf({ ...(getChain && { getChain }) }, c)
  if ('status' in remote)
    return { unread: remote.reason, attestable: !!getChain || laneFamilyOf(c) !== ChainFamily.EVM }
  if (!(remote instanceof EVMChain))
    return { unread: `the SDK reads the gas budget of an EVM remote only (${c})`, attestable: true }
  const self = local.network.chainSelector
  const token = getAddress(decodeRemoteAddress(input.remoteToken, c))
  const registry = await locateRemoteRegistry(remote, input.remotePool)
  if (typeof registry !== 'string') return { unread: registry.reason, attestable: true }
  const registryPool = await readRegistryPool(remote, registry, token)
  if (!registryPool) return { none: true }
  const config = await remote.getTokenPoolConfig(registryPool, { token, destChainSelector: self })
  if (config.tokenTransferFeeConfig?.isEnabled)
    return { gas: config.tokenTransferFeeConfig.destGasOverhead, source: 'pool' }
  const feeQuoter = await remote.getFeeQuoterFor(config.router)
  const [, version] = await remote.typeAndVersion(feeQuoter)
  const quoter = new Contract(
    feeQuoter,
    version < CCIPVersion.V2_0 ? interfaces.FeeQuoter_v1_6 : interfaces.FeeQuoter_v2_0,
    remote.provider,
  )
  const tokenConfig = (await quoter.getFunction('getTokenTransferFeeConfig')(self, token)) as {
    destGasOverhead: bigint
    isEnabled: boolean
  }
  if (tokenConfig.isEnabled)
    return { gas: Number(tokenConfig.destGasOverhead), source: 'fee-quoter token' }
  const dest = await remote._getFeeQuoterDest(feeQuoter, self)
  return {
    gas: Number(
      (dest as { defaultTokenDestGasOverhead?: bigint }).defaultTokenDestGasOverhead ?? 0,
    ),
    source: 'fee-quoter default',
  }
}

/** Whether a remote side requests this chain's threshold CCVs for every amount (S11), or why not. @internal */
export type RemoteOutboundFold =
  | { folded: true }
  | { folded: false; why: string }
  | { unread: string; attestable: boolean }

/** `a` ⊇ `b`, addresses compared in one chain's own address space. */
const covers = (a: readonly unknown[], b: readonly unknown[]) => {
  const have = new Set(a.map((x) => getAddress(String(x))))
  return b.every((x) => have.has(getAddress(String(x))))
}

/** A legacy 2.0 pool's hooks and their CCV config toward this chain, or why there is none. @internal */
export type LegacyThreshold =
  | { hooks: string; threshold: bigint; base: unknown[]; thresholdCCVs: unknown[] }
  | { none: string }

/**
 * The fold verdict from what was read on the remote chain (N-B1; see
 * {@link readRemoteOutboundFold}): never `folded` without proof.
 * @internal
 */
export function judgeRemoteFold(
  read:
    | {
        multiTokenPool: false
        legacy: LegacyThreshold
        /**
         * The last non-empty threshold outbound list toward this chain the hooks logged
         * (`CCVConfigUpdated`), recovered best-effort; absent when not found.
         */
        formerThreshold?: readonly unknown[]
      }
    | {
        multiTokenPool: true
        pool: string
        /** The trusted legacy pool's config; absent when the lane trusts the MTTP only. */
        legacy?: LegacyThreshold
        /** The MTTP's resolved outbound CCVs toward this chain. */
        outboundCCVs?: readonly unknown[]
      },
): RemoteOutboundFold {
  if (read.multiTokenPool) {
    const { legacy, pool, outboundCCVs } = read
    if (!legacy || 'none' in legacy || !legacy.thresholdCCVs.length || !outboundCCVs)
      return {
        unread: `the remote multi-token pool ${pool} cannot be compared: the former threshold CCVs of its legacy pool are not readable (${legacy && 'none' in legacy ? legacy.none : 'no threshold list left'})`,
        attestable: true,
      }
    if (covers(outboundCCVs, legacy.thresholdCCVs)) return { folded: true }
    return {
      folded: false,
      why: `the remote multi-token pool ${pool} requests ${outboundCCVs.join(', ') || 'no CCVs'} toward this chain, not all of ${legacy.thresholdCCVs.join(', ')}`,
    }
  }
  const { legacy, formerThreshold } = read
  if ('none' in legacy) return { unread: legacy.none, attestable: true }
  if (legacy.thresholdCCVs.length)
    return {
      folded: false,
      why: `its hooks ${legacy.hooks} still request ${legacy.thresholdCCVs.join(', ')} only above ${legacy.threshold}`,
    }
  // the threshold list the hooks logged last: folded when today's base list covers it
  if (formerThreshold?.length)
    return covers(legacy.base, formerThreshold)
      ? { folded: true }
      : {
          folded: false,
          why: `its hooks ${legacy.hooks} cleared threshold CCVs ${formerThreshold.join(', ')} without folding them into the base list (${legacy.base.join(', ') || 'empty'})`,
        }
  return {
    unread: `its hooks ${legacy.hooks} have no threshold CCVs toward this chain, which reads the same whether they were folded into ${legacy.base.join(', ') || 'an empty base list'} or cleared (the hooks refuse a base list that repeats a threshold CCV: _assertNoDuplicatedBetweenLists)`,
    attestable: true,
  }
}

/** Blocks back from the remote head the fold's log recovery searches (best-effort). @internal */
export const FOLD_LOG_WINDOW = 50_000

const CCV_CONFIG_UPDATED = new Interface([
  'event CCVConfigUpdated(uint64 indexed remoteChainSelector, address[] outboundCCVs, address[] thresholdOutboundCCVs, address[] inboundCCVs, address[] thresholdInboundCCVs)',
])

/**
 * The last non-empty threshold outbound list toward `self` the hooks logged in the
 * {@link FOLD_LOG_WINDOW} blocks up to the finalized one (chainlink-ccip
 * `AdvancedPoolHooks.CCVConfigUpdated`; each log's decoded selector is checked), or `undefined`
 * when this lane's config changed after the finalized block (the state is read at the head), or
 * `undefined`: none in the window, or the logs could not be read (a range limit, a pruned node).
 * Never throws: a log read failure leaves the side undeterminable, never refused.
 * @internal
 */
export async function formerThresholdFromLogs(
  remote: EVMChain,
  hooks: string,
  self: bigint,
): Promise<unknown[] | undefined> {
  try {
    // the proof rests on finalized logs; the state is read at the head, so a change of this lane's
    // config after the finalized block (a list set and cleared within the finality window) leaves
    // the side undeterminable rather than read from logs that predate it (E11 follow-up F2)
    const [finalized, head] = await Promise.all([
      remote.provider.getBlock('finalized').then((b) => b?.number),
      remote.provider.getBlockNumber(),
    ])
    if (finalized === undefined) return undefined
    const event = CCV_CONFIG_UPDATED.getEvent('CCVConfigUpdated')!
    let last: { at: [number, number]; list: unknown[] } | undefined
    for await (const log of remote.getLogs({
      address: hooks,
      // positional: topic0 AND the selector (an all-strings list would be read as topic0
      // alternatives); the selector is checked again after decoding, never trusted to the filter
      topics: [[event.topicHash], zeroPadValue(toBeHex(self), 32)],
      startBlock: Math.max(0, finalized - FOLD_LOG_WINDOW),
      endBlock: Math.max(head, finalized),
    })) {
      if (typeof log.data !== 'string') continue
      const parsed = CCV_CONFIG_UPDATED.parseLog({ topics: [...log.topics], data: log.data })
      // this lane's config only (E11 re-check N2-B1): another chain's list proves nothing here
      if (!parsed || BigInt(parsed.args.remoteChainSelector as bigint) !== self) continue
      // not final yet: nothing after it can be trusted to stand
      if (Number(log.blockNumber) > finalized) return undefined
      const list = [...(parsed.args.thresholdOutboundCCVs as unknown[])]
      if (!list.length) continue
      // the newest list, by block and log index, whatever order the logs come in (Z6)
      const at: [number, number] = [Number(log.blockNumber), Number(log.index)]
      if (!last || at[0] > last.at[0] || (at[0] === last.at[0] && at[1] > last.at[1]))
        last = { at, list }
    }
    return last?.list
  } catch {
    return undefined
  }
}

/** A legacy 2.0 pool's hooks and their CCV config toward `self`, or why there is none. */
async function legacyThresholdOf(
  remote: EVMChain,
  pool: string,
  self: bigint,
): Promise<LegacyThreshold> {
  const [type, version] = await remote.typeAndVersion(pool)
  if (reportsMultiTokenPool(type)) return { none: `${pool} is a multi-token pool` }
  if (version < CCIPVersion.V2_0)
    return { none: `its ${type} ${version} requests no CCVs: upgrade it to 2.0 with hooks first` }
  const hooks = await new GetAdvancedPoolHooks().query(remote, { poolAddress: pool })
  if (hooks === ZeroAddress)
    return { none: `its pool ${pool} has no hooks, so it requests no CCVs` }
  const [threshold, configs] = await Promise.all([
    new GetThresholdAmount().query(remote, { advancedPoolHooks: hooks }),
    new GetAllCCVConfigs().query(remote, { advancedPoolHooks: hooks }),
  ])
  const lane = configs.find((x) => x.remoteChainSelector === self)
  if (!lane) return { none: `its hooks ${hooks} have no CCV config toward this chain` }
  return {
    hooks,
    threshold,
    base: [...lane.outboundCCVs],
    thresholdCCVs: [...lane.thresholdOutboundCCVs],
  }
}

/**
 * Whether a remote side's outbound toward this chain requests this chain's threshold CCVs for every
 * amount (chainlink-ccip spec, prerequisites "Hook owner" and the failure row "Make threshold CCVs
 * mandatory during migration"; E11 re-check N-B1). CCVs are compared in the remote chain's own
 * address space, never across chains:
 * - a legacy 2.0 remote with hooks: its threshold outbound list toward this chain is not empty, so
 *   those CCVs are still requested only above the threshold: not folded. The hooks refuse a base
 *   list that repeats a threshold CCV, so a folded side has an empty threshold list, and an empty
 *   list cannot tell a fold from a threshold cleared without one. The hooks' last logged
 *   non-empty threshold list (`CCVConfigUpdated`, within {@link FOLD_LOG_WINDOW} blocks) settles
 *   it: folded when today's base list covers it, not folded when it does not; without that log
 *   (none in the window, or the logs cannot be read): undeterminable;
 * - a remote multi-token pool: its resolved outbound CCVs for this lane must cover the threshold
 *   outbound list of the legacy remote pool the lane still trusts, while that list is readable;
 *   otherwise undeterminable;
 * - no CCV config, a pool without hooks or before 2.0: undeterminable (it requests no CCVs).
 * An undeterminable side is never `folded`: the caller attests it (`evm.confirmRemoteThresholdFolded`,
 * with the drain). Transport errors propagate.
 * @internal
 */
export async function readRemoteOutboundFold(
  local: EVMChain,
  getChain: ChainGetter | undefined,
  input: { remoteChainSelector: bigint; remoteToken: string; remotePool: string },
): Promise<RemoteOutboundFold> {
  const c = input.remoteChainSelector
  const remote = await remoteChainOf({ ...(getChain && { getChain }) }, c)
  if ('status' in remote)
    return { unread: remote.reason, attestable: !!getChain || laneFamilyOf(c) !== ChainFamily.EVM }
  if (!(remote instanceof EVMChain))
    return { unread: `the SDK reads the CCVs of an EVM remote only (${c})`, attestable: true }
  const self = local.network.chainSelector
  const token = getAddress(decodeRemoteAddress(input.remoteToken, c))
  const registry = await locateRemoteRegistry(remote, input.remotePool)
  if (typeof registry !== 'string') return { unread: registry.reason, attestable: true }
  const pool = await readRegistryPool(remote, registry, token)
  if (!pool) return { unread: `the remote registry names no pool for ${token}`, attestable: true }
  const [type] = await remote.typeAndVersion(pool)
  if (reportsMultiTokenPool(type)) {
    // the legacy remote pool this lane trusts, if it is another pool: its threshold list, still set
    const trusted = getAddress(decodeRemoteAddress(input.remotePool, c))
    const legacy =
      trusted === getAddress(pool) ? undefined : await legacyThresholdOf(remote, trusted, self)
    const comparable = !!legacy && !('none' in legacy) && legacy.thresholdCCVs.length > 0
    const lane = comparable
      ? (
          await new GetMultiTokenPoolLaneVerifications().query(remote, {
            poolAddress: pool,
            lanes: [{ tokenAddress: token, remoteChainSelector: self }],
          })
        )[0]
      : undefined
    return judgeRemoteFold({
      multiTokenPool: true,
      pool,
      ...(legacy && { legacy }),
      ...(lane && { outboundCCVs: lane.outboundCCVs }),
    })
  }
  const legacy = await legacyThresholdOf(remote, pool, self)
  const formerThreshold =
    'none' in legacy || legacy.thresholdCCVs.length
      ? undefined
      : await formerThresholdFromLogs(remote, legacy.hooks, self)
  return judgeRemoteFold({
    multiTokenPool: false,
    legacy,
    ...(formerThreshold && { formerThreshold }),
  })
}
