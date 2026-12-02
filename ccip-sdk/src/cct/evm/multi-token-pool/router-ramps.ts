/**
 * A Router's ramps per remote chain: the one reader the Router swap and the ramp lane rule share.
 *
 * @packageDocumentation
 */

import { Contract, ZeroAddress, getAddress } from 'ethers'
import type { TypedContract } from 'ethers-abitype'

import type Router_ABI from '../../../evm/abi/Router.ts'
import { interfaces } from '../../../evm/const.ts'
import type { EVMChain } from '../../../evm/index.ts'
import { isNotCcipContract } from '../query.ts'

/** A Router's OnRamp and sorted OffRamps per chain, at `blockTag`: one `getOffRamps` per Router. @internal */
export async function readRouterRamps(
  chain: EVMChain,
  router: string,
  chains: readonly bigint[],
  blockTag: number,
): Promise<{ onRamp: string; offRamps: string[] }[]> {
  const contract = new Contract(
    router,
    interfaces.Router,
    chain.provider,
  ) as unknown as TypedContract<typeof Router_ABI>
  const [offRamps, onRamps] = await Promise.all([
    chains.length ? contract.getOffRamps({ blockTag }) : [],
    Promise.all(chains.map((c) => contract.getOnRamp(c, { blockTag }))),
  ])
  return chains.map((c, i) => ({
    onRamp: getAddress(onRamps[i] as string),
    offRamps: offRamps
      .filter((o) => o.sourceChainSelector === c)
      .map((o) => getAddress(o.offRamp as string))
      .sort(),
  }))
}

/** A ramp and its version (`undefined`: it reports none). @internal */
export type RampVersion = { address: string; version: string | undefined }

/** One Router's ramps toward and from a chain, with their versions (C-1). @internal */
export type RouterRampVersions = {
  router: string
  /** `null`: the Router has no OnRamp to the chain. */
  onRamp: RampVersion | null
  offRamps: RampVersion[]
}

/**
 * Each Router's ramps for each chain, with the version each ramp reports (`typeAndVersion`), keyed
 * by chain selector. A ramp that reports no version (no `typeAndVersion`, or an unparseable one) is
 * kept with `version: undefined`, which the rule reads as not v2. Transport errors propagate: an
 * unread version is never "not v2" (review M3).
 * @internal
 */
export async function readRampVersions(
  chain: EVMChain,
  routers: readonly string[],
  chains: readonly bigint[],
  blockTag: number,
): Promise<Map<string, RouterRampVersions[]>> {
  const versionOf = (address: string) => rampVersionOf(chain, address)
  const out = new Map<string, RouterRampVersions[]>()
  for (const router of routers) {
    const ramps = await readRouterRamps(chain, router, chains, blockTag)
    await Promise.all(
      ramps.map(async ({ onRamp, offRamps }, i) => {
        const entry: RouterRampVersions = {
          router,
          onRamp: onRamp === ZeroAddress ? null : await versionOf(onRamp),
          offRamps: await Promise.all(offRamps.map(versionOf)),
        }
        const key = String(chains[i])
        out.set(key, [...(out.get(key) ?? []), entry])
      }),
    )
  }
  return out
}

/** Whether a ramp version is 2.x or later. @internal */
export function isV2Ramp(version: string | undefined): boolean {
  const major = Number(version?.split('.')[0])
  return Number.isInteger(major) && major >= 2
}

/**
 * A ramp and the version it reports: `undefined` only when it is not a CCIP contract (no
 * `typeAndVersion`, or an unparseable one). Transport errors propagate (review M3).
 * @internal
 */
export async function rampVersionOf(
  chain: Pick<EVMChain, 'typeAndVersion'>,
  address: string,
): Promise<RampVersion> {
  const version = await chain.typeAndVersion(address).then(
    ([, v]) => v,
    (err: unknown) => {
      if (isNotCcipContract(err)) return undefined
      throw err
    },
  )
  return { address, version }
}
