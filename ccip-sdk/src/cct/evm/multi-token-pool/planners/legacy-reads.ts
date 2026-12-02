/**
 * The legacy side of a migration, read in one place (E11 review M5): the legacy pool's type, the
 * registry entry, the lanes, fees, hooks and their CCVs, and what the switch revokes. The migration
 * expansion reads it through `ctx.reads`, so its goldens inject it.
 *
 * @packageDocumentation
 */

import { Contract, ZeroAddress, getAddress } from 'ethers'

import type { EVMChain } from '../../../../evm/index.ts'
import { networkInfo } from '../../../../networks.ts'
import { readAllAuthorizedCallers } from '../../advanced-pool-hooks/contracts.ts'
import { GetAllCCVConfigs, GetThresholdAmount } from '../../advanced-pool-hooks/operations/index.ts'
import { readRegistryPool } from '../../pool-config-manager/serving-pools.ts'
import { TokenPoolVersion, resolveTokenPool } from '../../token-pool/contracts.ts'
import type { GetAllowedFinalityConfigResult } from '../../token-pool/operations/get-allowed-finality-config.ts'
import {
  GetAdvancedPoolHooks,
  GetAllTokenTransferFeeConfigs,
  GetAllowedFinalityConfig,
  GetAllowlist,
  GetAllowlistEnabled,
  GetBurnAddress,
} from '../../token-pool/operations/index.ts'
import { IsBurner, IsMinter } from '../../token/operations/index.ts'

const OPS = {
  fees: new GetAllTokenTransferFeeConfigs(),
  hooksOf: new GetAdvancedPoolHooks(),
  ccvs: new GetAllCCVConfigs(),
  threshold: new GetThresholdAmount(),
  finality: new GetAllowedFinalityConfig(),
  burnAddress: new GetBurnAddress(),
  isMinter: new IsMinter(),
  isBurner: new IsBurner(),
  allowlistEnabled: new GetAllowlistEnabled(),
  allowlist: new GetAllowlist(),
} as const

/** A legacy pool's lane, as core reads it. @internal */
export type LegacyRemote = Awaited<ReturnType<EVMChain['getTokenPoolRemotes']>>[string]
/** A legacy pool's fee config of one chain. @internal */
export type LegacyFee = Awaited<ReturnType<GetAllTokenTransferFeeConfigs['query']>>[number]
/** A legacy hooks' CCV config of one chain. @internal */
export type LegacyCCVs = Awaited<ReturnType<GetAllCCVConfigs['query']>>[number]

/** The legacy pool's type and version (read first: a pool the migration refuses reads no more). @internal */
export async function readMigrationLegacyPool(
  chain: EVMChain,
  legacy: string,
): Promise<{ type: string; version: string }> {
  return resolveTokenPool(chain, legacy)
}

/** The legacy side of a migration. @internal */
export type MigrationLegacy = {
  /** The registry (the Router's, or the one given). */
  tar: string
  /** The pool the registry names for the token. */
  registryPool: string | null
  /** The token's registry administrator, unset when zero. */
  administrator?: string
  /** The legacy lanes, keyed by chain selector. */
  remotes: Record<string, LegacyRemote>
  /** The legacy fee configs (2.0 pools). */
  fees: LegacyFee[]
  /** The legacy hooks (`ZeroAddress`: none). */
  hooks: string
  /** The hooks' CCVs per chain. */
  ccvs: LegacyCCVs[]
  /** The hooks' threshold amount (0: none). */
  threshold: bigint
  /** The hooks' authorized callers. */
  hooksCallers: string[]
  /** The token's decimals. */
  decimals: number
  /** The legacy pool's allowed finality. */
  finality: GetAllowedFinalityConfigResult
  /** The burn address of a burn-to-address pool. */
  burnAddress: string | null
  /** Whether the legacy pool holds the mint and burn roles. */
  mints: boolean
  burns: boolean
  /**
   * A pre-2.0 pool's own sender allowlist (a 2.0 pool delegates it to its hooks, copied as the
   * security hook): the flag and its members (E11 review M2, spec S10).
   */
  allowlist?: { enabled: boolean; members: string[] }
  /** The legacy pool's owner (its `addRemotePool` and fee withdrawal sign as it; E11 review M6). */
  owner: string
  /** The legacy hooks' owner, when it has hooks (the fold and the authorization sign as it). */
  hooksOwner?: string
}

/**
 * Reads the legacy side of a migration at `blockTag` where a read takes one. Transport errors
 * propagate.
 * @internal
 */
export async function readMigrationLegacy(
  chain: EVMChain,
  input: {
    legacy: string
    token: string
    registry: string
    version: string
    burnToAddress: boolean
  },
  blockTag: number,
): Promise<MigrationLegacy> {
  const { legacy, token } = input
  const isV2 = input.version === TokenPoolVersion.V2_0_0
  const tar = getAddress(await chain.getTokenAdminRegistryFor(input.registry))
  const [
    registryPool,
    entry,
    remotesByName,
    fees,
    hooks,
    info,
    finality,
    burnAddress,
    mints,
    burns,
  ] = await Promise.all([
    readRegistryPool(chain, tar, token),
    chain.getRegistryTokenConfig(tar, token),
    chain.getTokenPoolRemotes(legacy),
    isV2 ? OPS.fees.query(chain, { poolAddress: legacy }) : Promise.resolve([]),
    isV2 ? OPS.hooksOf.query(chain, { poolAddress: legacy }) : Promise.resolve(ZeroAddress),
    chain.getTokenInfo(token),
    isV2
      ? OPS.finality.query(chain, { poolAddress: legacy })
      : Promise.resolve({ finalityDepth: 0 }),
    input.burnToAddress
      ? OPS.burnAddress.query(chain, { poolAddress: legacy })
      : Promise.resolve(null),
    OPS.isMinter.query(chain, { tokenAddress: token, account: legacy }),
    OPS.isBurner.query(chain, { tokenAddress: token, account: legacy }),
  ])
  const allowlist = isV2
    ? undefined
    : await OPS.allowlistEnabled.query(chain, { poolAddress: legacy }).then(async (enabled) => ({
        enabled,
        members: enabled
          ? (await OPS.allowlist.query(chain, { poolAddress: legacy })).map((a) => getAddress(a))
          : [],
      }))
  const hasHooks = hooks !== ZeroAddress
  const ownerOf = async (address: string) =>
    getAddress(
      String(
        await new Contract(
          address,
          ['function owner() view returns (address)'],
          chain.provider,
        ).getFunction('owner')({ blockTag }),
      ),
    )
  const [owner, hooksOwner] = await Promise.all([
    ownerOf(legacy),
    hasHooks ? ownerOf(hooks) : Promise.resolve(undefined),
  ])
  const [ccvs, threshold, hooksCallers] = hasHooks
    ? await Promise.all([
        OPS.ccvs.query(chain, { advancedPoolHooks: hooks }),
        OPS.threshold.query(chain, { advancedPoolHooks: hooks }),
        readAllAuthorizedCallers(chain, hooks, { blockTag }),
      ])
    : [[], 0n, []]
  // core keys the remotes by chain name; the planner works by selector
  const remotes = Object.fromEntries(
    Object.entries(remotesByName).map(([name, r]) => [String(networkInfo(name).chainSelector), r]),
  )
  return {
    tar,
    registryPool,
    ...(entry.administrator &&
      entry.administrator !== ZeroAddress && { administrator: entry.administrator }),
    remotes,
    fees,
    hooks,
    ccvs,
    threshold,
    hooksCallers: hooksCallers.map((a) => getAddress(a)),
    decimals: info.decimals,
    finality,
    burnAddress,
    mints,
    burns,
    ...(allowlist && { allowlist }),
    owner,
    ...(hooksOwner && { hooksOwner }),
  }
}
