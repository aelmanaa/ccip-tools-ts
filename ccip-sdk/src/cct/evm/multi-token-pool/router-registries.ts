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
import { CCTParamsInvalidError } from '../../errors.ts'
import { type RampVersion, type RouterRampVersions, readRampVersions } from './router-ramps.ts'

/**
 * The ramps whose registry a Router's lanes use: per chain, its OnRamp and every OffRamp at the
 * newest major version the chain lists when that is v2 or later (a 2.0 OffRamp beside a 2.1 one
 * still executes v2 messages); before v2, the OffRamps at the newest version only, as upstream
 * (a 1.2 OffRamp predates the registry). Earlier ones the Router keeps for messages already sent are
 * retired: not checked. At least upstream's newest-version rule (review M1). Distinct, by address.
 * @internal
 */
export function rampsInUse(
  byChain: ReadonlyMap<string, readonly RouterRampVersions[]>,
): RampVersion[] {
  const major = (v: string | undefined) => Number(v?.split('.')[0]) || 0
  const out = new Map<string, RampVersion>()
  for (const routers of byChain.values())
    for (const { onRamp, offRamps } of routers) {
      if (onRamp) out.set(onRamp.address, onRamp)
      const newest = Math.max(0, ...offRamps.map((o) => major(o.version)))
      // v2 and later: every OffRamp at the newest major; before v2 (out of scope, spec:2213), the
      // newest version only, as upstream (a 1.2 OffRamp predates the registry: it reports none)
      const top = offRamps
        .map((o) => o.version ?? '')
        .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))[0]
      for (const o of offRamps)
        if (newest >= 2 ? major(o.version) === newest : o.version === top) out.set(o.address, o)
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

/**
 * Refuses a registry some ramp `router` uses does not report (C-7): it is immutable on the PCM, and
 * the PCM accepts validation only from its registry's pool.
 * @throws {@link CCTParamsInvalidError} on `param` naming the ramps and the registry each reports
 * @internal
 */
export async function assertRouterRegistry(
  chain: EVMChain,
  operation: string,
  param: string,
  router: string,
  registry: string,
  blockTag: number,
): Promise<void> {
  const off = await routerRegistryMismatches(chain, router, registry, blockTag)
  if (!off.length) return
  const shown = off
    .slice(0, 5)
    .map((m) => `${m.ramp} (${m.version ? `v${m.version}` : 'no version'}) reports ${m.registry}`)
    .join('; ')
  throw new CCTParamsInvalidError(
    operation,
    param,
    `${registry} is not the registry every ramp of Router ${router} uses: ${shown}${off.length > 5 ? `; and ${off.length - 5} more` : ''}. The PCM accepts validation only from its registry's pool, so transfers through those ramps would fail; deploy against the registry the Router's ramps share`,
  )
}
