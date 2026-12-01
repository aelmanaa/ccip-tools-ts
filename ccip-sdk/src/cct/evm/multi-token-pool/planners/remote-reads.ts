/**
 * Where a migration's remote side stands (E11 review M5): read with the shared remote helpers
 * (`remoteChainOf`, `locateRemoteRegistry`, `readRegistryPool`, the lane read), so errors and
 * attestations follow one rule. Transport errors propagate; a side the SDK cannot read is `unread`,
 * attestable only where the read is impossible (a family it does not read, a `getChain` that failed),
 * never for an EVM remote without `getChain`.
 *
 * @packageDocumentation
 */

import { Contract, getAddress } from 'ethers'

import type { ChainGetter } from '../../../../chain.ts'
import { CCIPTokenPoolChainConfigNotFoundError } from '../../../../errors/index.ts'
import { interfaces } from '../../../../evm/const.ts'
import { EVMChain } from '../../../../evm/index.ts'
import { ChainFamily } from '../../../../networks.ts'
import { CCIPVersion } from '../../../../types.ts'
import type { MultiTokenPoolLane } from '../../../multi-token-pool.ts'
import { decodeRemoteAddress, laneFamilyOf } from '../../../remote-address.ts'
import { locateRemoteRegistry, remoteChainOf } from '../../pool-config-manager/guard-facts.ts'
import { readRegistryPool } from '../../pool-config-manager/serving-pools.ts'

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
