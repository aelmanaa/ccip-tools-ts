/**
 * The registry every ramp a Router uses reports (C-7): a stack's TokenAdminRegistry must be the one
 * of each chain's OnRamp and newest OffRamp, as Chainlink's `MTTP-changeset` checks
 * (`tar_consistency.go:49-109@43c93198`). The PCM accepts validation only from its registry's pool,
 * so an OffRamp on another registry fails every receive through it.
 *
 * @packageDocumentation
 */

import { Contract, getAddress } from 'ethers'
import type { TypedContract } from 'ethers-abitype'

import type Router_ABI from '../../../evm/abi/Router.ts'
import { interfaces } from '../../../evm/const.ts'
import type { EVMChain } from '../../../evm/index.ts'
import { type RampVersion, type RouterRampVersions, readRampVersions } from './router-ramps.ts'

/** Compares two `x.y.z` versions numerically (a missing version sorts first). @internal */
export function compareVersions(a: string | undefined, b: string | undefined): number {
  const parts = (v: string | undefined) =>
    (v ?? '')
      .split(/[.-]/)
      .slice(0, 3)
      .map((p) => Number(p) || 0)
  const [x, y] = [parts(a), parts(b)]
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0)
  return 0
}

/**
 * The ramps whose registry a Router's lanes use: per chain, its OnRamp and its newest OffRamp (the
 * earlier ones the Router keeps for messages already sent are retired: not checked), distinct.
 * @internal
 */
export function rampsInUse(
  byChain: ReadonlyMap<string, readonly RouterRampVersions[]>,
): RampVersion[] {
  const out = new Map<string, RampVersion>()
  for (const routers of byChain.values())
    for (const { onRamp, offRamps } of routers) {
      if (onRamp) out.set(onRamp.address, onRamp)
      const newest = [...offRamps].sort((a, b) => compareVersions(b.version, a.version))[0]
      if (newest) out.set(newest.address, newest)
    }
  return [...out.values()].sort((a, b) => a.address.localeCompare(b.address))
}

/**
 * The ramps of `router` in use whose registry is not `registry`, with the registry each reports
 * (empty: all agree). Every chain the Router lists an OffRamp from is read. Transport errors
 * propagate.
 * @internal
 */
export async function routerRegistryMismatches(
  chain: EVMChain,
  router: string,
  registry: string,
  blockTag: number,
): Promise<{ ramp: string; version: string | undefined; registry: string }[]> {
  const contract = new Contract(
    router,
    interfaces.Router,
    chain.provider,
  ) as unknown as TypedContract<typeof Router_ABI>
  const chains = [
    ...new Set(
      (await contract.getOffRamps({ blockTag })).map((o) => o.sourceChainSelector as bigint),
    ),
  ]
  const ramps = rampsInUse(await readRampVersions(chain, [router], chains, blockTag))
  const out: { ramp: string; version: string | undefined; registry: string }[] = []
  for (const r of ramps) {
    const reported = getAddress(await chain.getTokenAdminRegistryFor(r.address))
    if (reported !== getAddress(registry))
      out.push({ ramp: r.address, version: r.version, registry: reported })
  }
  return out
}
