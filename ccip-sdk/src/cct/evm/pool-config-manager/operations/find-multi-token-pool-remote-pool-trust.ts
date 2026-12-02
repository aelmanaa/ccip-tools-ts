/**
 * findMultiTokenPoolRemotePoolTrust — incident containment's scans (spec:2140-2152): every place a
 * compromised remote pool P on chain X is still trusted.
 *
 * @packageDocumentation
 */

import { Contract, ZeroAddress, getAddress } from 'ethers'

import type { Chain, ChainGetter } from '../../../../chain.ts'
import { CCIPTokenPoolChainConfigNotFoundError } from '../../../../errors/index.ts'
import { interfaces } from '../../../../evm/const.ts'
import type { EVMChain } from '../../../../evm/index.ts'
import {
  type DecodedLaneConnection,
  decodeLaneConnection,
  isMultiTokenPoolType,
} from '../../../../evm/multi-token-pool.ts'
import { resultToObject } from '../../../../evm/types.ts'
import { CCTParamsInvalidError } from '../../../errors.ts'
import { decodeRemoteAddress, parseRemoteAddress } from '../../../remote-address.ts'
import { latestBlock } from '../../mined-block.ts'
import { poolConfigManagerContract } from '../../multi-token-pool/contracts.ts'
import { EVMQuery } from '../../query.ts'
import { validateNonZeroAddress } from '../../validate.ts'
import { readLaneBatches, resolvePoolConfigManagerTarget, toAbiLaneKey } from '../contracts.ts'
import type { MultiTokenPoolRecordState } from '../projection.ts'
import { readMultiTokenPoolRecordState } from '../record-state.ts'
import type { InlineRemotePool } from '../records.ts'

/** Parameters for {@link FindMultiTokenPoolRemotePoolTrust}. */
export type FindMultiTokenPoolRemotePoolTrustParams = {
  /** A multi-token pool whose PoolConfigManager to scan. */
  poolAddress: string
  /** Chain X, where the compromised pool lives. */
  remoteChainSelector: bigint
  /** The compromised pool P on chain X, in X's address format. */
  remotePool: string
  /**
   * The issuer: its tokens in this chain's TokenAdminRegistry are scanned for legacy (non-MTTP) pools
   * that trust P. Omitted: that scan is skipped (`legacyPools` absent).
   */
  administrator?: string
  /** Reads chain X: lists this pool's tokens whose remote registry pool is P (steps 5 and 7). */
  getChain?: ChainGetter
  /**
   * Chain X's TokenAdminRegistry. Omitted: located from a pool the lanes trust other than P (P itself
   * is never asked: it is compromised).
   */
  remoteTokenAdminRegistry?: string
}

/** A token and the pool its registry names, as the scans report it. */
export type RemotePoolTrustTokenPool = {
  /** The token, on this chain. */
  tokenAddress: string
  /** The pool this chain's registry names for it. */
  pool: string
}

/** Every place P appears (spec:2140-2152); `clear` when the four scans find it nowhere. */
export type FindMultiTokenPoolRemotePoolTrustResult = {
  /** The block the PoolConfigManager and registry scans read at. */
  blockNumber: number
  /** P, in X's canonical address format. */
  remotePool: string
  /** Remote pool policy records for X that list P. */
  policyRecords: {
    /** The remote pool policy whose record for X lists P. */
    policyName: string
  }[]
  /** Inline remote pool records for X that list P. */
  inlineRecords: {
    /** The token whose inline record lists P. */
    tokenAddress: string
    /** The record's entry for P, with its `allowLegacyPoolData` flag. */
    entry: InlineRemotePool
  }[]
  /** Lanes to X whose resolved connection trusts P (`getLaneConnectionBatch`, policy pools included). */
  resolvedLanes: {
    /** The token of the lane. */
    tokenAddress: string
    /** Its remote token on X (`null`: none resolves). */
    remoteToken: string | null
  }[]
  /** The issuer's tokens in this chain's registry, scanned for P. Absent without `administrator`. */
  legacyPools?: {
    /** Tokens whose registry pool is a non-MTTP pool that trusts P on X. */
    trusting: RemotePoolTrustTokenPool[]
    /** Tokens on another multi-token pool: scan its PoolConfigManager too. */
    otherMultiTokenPools: RemotePoolTrustTokenPool[]
  }
  /**
   * This pool's tokens whose registry pool on X is P (they must not send there: step 7). Absent
   * without `getChain`.
   */
  remoteRegistry?:
    | {
        /** X's TokenAdminRegistry. */
        registry: string
        /** This pool's tokens pooled at P on X. */
        tokens: {
          /** The token, on this chain. */
          tokenAddress: string
          /** Its remote token on X. */
          remoteToken: string
        }[]
      }
    | {
        /** Why X's registry could not be found (pass `remoteTokenAdminRegistry`). */
        unlocated: string
      }
  /**
   * Why the scans are not complete (empty: all four ran in full): the legacy pool scan skipped
   * without `administrator`, or other multi-token pools of the issuer whose PCMs were not scanned.
   */
  incomplete: string[]
  /**
   * Every scan ran in full and P appears in no policy record, inline record, legacy pool or resolved
   * lane: the inbound unpause may proceed (step 6). `false` while `incomplete` lists anything.
   */
  clear: boolean
}

/**
 * The four scans of spec:2140-2152 for a compromised remote pool P on chain X: remote pool policy
 * records, inline remote pool records, the issuer's legacy pools (`getRemotePools`/`getRemotePool`
 * through the core reader, at the latest block), and every token's resolved lane
 * (`getLaneConnectionBatch`); the PoolConfigManager and registry reads at one block. A reverted read
 * fails the scan (it throws); P must appear nowhere before the inbound unpause (step 6). With
 * `getChain`, also this pool's tokens whose registry pool on X is P.
 */
export class FindMultiTokenPoolRemotePoolTrust extends EVMQuery<
  FindMultiTokenPoolRemotePoolTrustParams,
  FindMultiTokenPoolRemotePoolTrustResult
> {
  readonly name = 'findMultiTokenPoolRemotePoolTrust'

  protected prepare(
    params: FindMultiTokenPoolRemotePoolTrustParams,
  ): FindMultiTokenPoolRemotePoolTrustParams {
    validateNonZeroAddress(this.name, 'poolAddress', params.poolAddress)
    if (typeof params.remoteChainSelector !== 'bigint' || params.remoteChainSelector <= 0n)
      throw new CCTParamsInvalidError(this.name, 'remoteChainSelector', 'must be a positive bigint')
    if (params.administrator !== undefined)
      validateNonZeroAddress(this.name, 'administrator', params.administrator)
    return {
      ...params,
      remotePool: parseRemoteAddress(
        this.name,
        'remotePool',
        params.remotePool,
        params.remoteChainSelector,
      ),
      ...(params.remoteTokenAdminRegistry !== undefined && {
        remoteTokenAdminRegistry: parseRemoteAddress(
          this.name,
          'remoteTokenAdminRegistry',
          params.remoteTokenAdminRegistry,
          params.remoteChainSelector,
        ),
      }),
    }
  }

  protected async read(
    chain: EVMChain,
    params: FindMultiTokenPoolRemotePoolTrustParams,
  ): Promise<FindMultiTokenPoolRemotePoolTrustResult> {
    const { remoteChainSelector: X, remotePool: P } = params
    const pcm = await resolvePoolConfigManagerTarget(chain, { poolAddress: params.poolAddress })
    const blockTag = await latestBlock(chain)
    const {
      state,
      staticConfig: { tokenAdminRegistry },
    } = await readMultiTokenPoolRecordState(chain, pcm.address, pcm.version, {
      blockTag,
      extraChains: [X],
    })
    const isP = (a: string) => sameRemote(a, P, X)
    // 1, 2: the policy and inline records
    const { policyRecords, inlineRecords } = scanRecordState(state, X, isP)
    // 4: every token's resolved lane to X (policy pools brought in by trustPolicyRemotePools too)
    const reader = poolConfigManagerContract(chain, pcm.address, pcm.version)
    const lanes = state.tokens.map(({ tokenAddress }) => ({ tokenAddress, remoteChainSelector: X }))
    const connections = await readLaneBatches(lanes, async (chunk) =>
      (await reader.getLaneConnectionBatch(chunk.map(toAbiLaneKey), { blockTag })).map((c) =>
        decodeLaneConnection(resultToObject(c), (bytes) => decodeRemoteAddress(bytes, X)),
      ),
    )
    const resolved = lanes.map(({ tokenAddress }, i) => ({
      tokenAddress,
      connection: connections[i]!,
    }))
    const resolvedLanes = scanResolvedLanes(resolved, isP)
    // 3: the issuer's legacy pools
    const legacyPools =
      params.administrator === undefined
        ? undefined
        : await scanLegacyPools(
            chain,
            registryReader(chain, tokenAdminRegistry, blockTag),
            params.administrator,
            params.poolAddress,
            X,
            isP,
          )
    // X's registry: this pool's tokens whose pool there is P
    const remoteRegistry = params.getChain
      ? await scanRemoteRegistry(
          await params.getChain(X),
          params.remoteTokenAdminRegistry,
          resolved,
          isP,
        )
      : undefined
    return {
      blockNumber: blockTag,
      remotePool: P,
      policyRecords,
      inlineRecords,
      resolvedLanes,
      ...(legacyPools && { legacyPools }),
      ...(remoteRegistry && { remoteRegistry }),
      ...trustVerdict({ policyRecords, inlineRecords, resolvedLanes, legacyPools }),
    }
  }
}

/**
 * Whether the scans are complete, and P found nowhere (review M2): a skipped legacy scan, or another
 * multi-token pool whose PCM was not scanned, leaves them incomplete, never clear.
 * @internal
 */
export function trustVerdict(
  scans: Pick<
    FindMultiTokenPoolRemotePoolTrustResult,
    'policyRecords' | 'inlineRecords' | 'resolvedLanes' | 'legacyPools'
  >,
): Pick<FindMultiTokenPoolRemotePoolTrustResult, 'incomplete' | 'clear'> {
  const incomplete = [
    ...(scans.legacyPools
      ? []
      : ["the issuer's legacy pools were not scanned: pass administrator"]),
    ...(scans.legacyPools?.otherMultiTokenPools.length
      ? [
          `the PoolConfigManagers of other multi-token pools were not scanned: ${scans.legacyPools.otherMultiTokenPools
            .map((p) => `${p.pool} (${p.tokenAddress})`)
            .join(', ')}; run this scan on each`,
        ]
      : []),
  ]
  const found =
    scans.policyRecords.length +
    scans.inlineRecords.length +
    scans.resolvedLanes.length +
    (scans.legacyPools?.trusting.length ?? 0)
  return { incomplete, clear: !incomplete.length && !found }
}

/**
 * Whether `a` names P on chain `X` (both in X's canonical format; EVM case-insensitive).
 * @internal
 */
export function sameRemote(a: string, b: string, X: bigint): boolean {
  try {
    return parseRemoteAddress('', '', a, X) === b
  } catch {
    return false
  }
}

/**
 * Scans 1 and 2: the remote pool policy records for X, and the inline remote pool records for X,
 * that list P.
 * @internal
 */
export function scanRecordState(
  state: Pick<MultiTokenPoolRecordState, 'policies' | 'tokens'>,
  X: bigint,
  isP: (a: string) => boolean,
): Pick<FindMultiTokenPoolRemotePoolTrustResult, 'policyRecords' | 'inlineRecords'> {
  return {
    policyRecords: state.policies.remotePool
      .filter((r) => r.remoteChainSelector === X && r.remotePoolAddresses.some(isP))
      .map(({ policyName }) => ({ policyName })),
    inlineRecords: state.tokens.flatMap(({ tokenAddress, inline }) =>
      inline.remotePool
        .filter((r) => r.remoteChainSelector === X)
        .flatMap((r) => r.remotePools.filter((e) => isP(e.address)))
        .map((entry) => ({ tokenAddress, entry })),
    ),
  }
}

/** Scan 4: the lanes whose resolved connection trusts P. @internal */
export function scanResolvedLanes(
  resolved: readonly { tokenAddress: string; connection: DecodedLaneConnection }[],
  isP: (a: string) => boolean,
): FindMultiTokenPoolRemotePoolTrustResult['resolvedLanes'] {
  return resolved
    .filter(({ connection }) => connection.remotePools.some((p) => isP(p.address)))
    .map(({ tokenAddress, connection }) => ({ tokenAddress, remoteToken: connection.remoteToken }))
}

/** A TokenAdminRegistry at one block: its tokens, and each token's administrator and pool. @internal */
export type RegistryReader = {
  tokens(): Promise<string[]>
  config(token: string): Promise<{ administrator: string; tokenPool: string }>
}

function registryReader(chain: EVMChain, registry: string, blockTag: number): RegistryReader {
  const tar = new Contract(registry, interfaces.TokenAdminRegistry, chain.provider)
  return {
    tokens: async () => {
      const all: string[] = []
      for (const page = 1000n; ;) {
        const batch = (await tar.getFunction('getAllConfiguredTokens')(BigInt(all.length), page, {
          blockTag,
        })) as string[]
        all.push(...batch.map((t) => getAddress(t)))
        if (BigInt(batch.length) < page) return all
      }
    },
    config: async (token) =>
      resultToObject(await tar.getFunction('getTokenConfig')(token, { blockTag })) as {
        administrator: string
        tokenPool: string
      },
  }
}

/**
 * Scan 3: the issuer's tokens whose registry pool is a non-MTTP pool trusting P on X
 * (`getRemotePools(X)`, or `getRemotePool(X)` on 1.5.0, through the core reader); tokens without a
 * pool and tokens of the scanned pool itself (`ownPool`) are skipped, another MTTP is listed for
 * its own PCM scan. A chain the pool does not support
 * trusts nothing there; any other failure fails the scan.
 * @internal
 */
export async function scanLegacyPools(
  chain: Pick<EVMChain, 'typeAndVersion' | 'getTokenPoolRemotes'>,
  registry: RegistryReader,
  administrator: string,
  ownPool: string,
  X: bigint,
  isP: (a: string) => boolean,
): Promise<NonNullable<FindMultiTokenPoolRemotePoolTrustResult['legacyPools']>> {
  const trusting: RemotePoolTrustTokenPool[] = []
  const otherMultiTokenPools: RemotePoolTrustTokenPool[] = []
  for (const tokenAddress of await registry.tokens()) {
    const config = await registry.config(tokenAddress)
    if (getAddress(config.administrator) !== getAddress(administrator)) continue
    if (getAddress(config.tokenPool) === ZeroAddress) continue // no pool: skipped (spec)
    const pool = getAddress(config.tokenPool)
    if (pool === getAddress(ownPool)) continue // the pool being scanned: its PCM is scans 1, 2, 4
    const [type] = await chain.typeAndVersion(pool)
    if (isMultiTokenPoolType(type)) {
      otherMultiTokenPools.push({ tokenAddress, pool })
      continue
    }
    const remotes = await chain
      .getTokenPoolRemotes(pool, X, { token: tokenAddress })
      .catch((err: unknown) => {
        if (err instanceof CCIPTokenPoolChainConfigNotFoundError) return {}
        throw err
      })
    if (Object.values(remotes).some((r) => r.remotePools.some((p) => isP(p))))
      trusting.push({ tokenAddress, pool })
  }
  return { trusting, otherMultiTokenPools }
}

/**
 * X's registry: this pool's tokens whose pool there is P. The registry is the caller's, or found
 * from a trusted pool other than P (P is compromised: never asked).
 * @internal
 */
export async function scanRemoteRegistry(
  remote: Pick<Chain, 'getTokenAdminRegistryFor' | 'getRegistryTokenConfig'>,
  given: string | undefined,
  resolved: readonly { tokenAddress: string; connection: DecodedLaneConnection }[],
  isP: (a: string) => boolean,
): Promise<NonNullable<FindMultiTokenPoolRemotePoolTrustResult['remoteRegistry']>> {
  let registry = given
  if (!registry) {
    const witness = resolved
      .flatMap((l) => l.connection.remotePools.map((p) => p.address))
      .find((p) => !isP(p))
    if (!witness)
      return {
        unlocated:
          'no lane trusts a pool on X other than P, and P is not asked (it is compromised): pass remoteTokenAdminRegistry',
      }
    registry = await remote.getTokenAdminRegistryFor(witness)
  }
  const tokens: { tokenAddress: string; remoteToken: string }[] = []
  for (const { tokenAddress, connection } of resolved) {
    if (!connection.remoteToken) continue
    const { tokenPool } = await remote.getRegistryTokenConfig(registry, connection.remoteToken)
    if (tokenPool && isP(tokenPool))
      tokens.push({ tokenAddress, remoteToken: connection.remoteToken })
  }
  return { registry, tokens }
}
