/**
 * The reads of the stack deployment (E12 review B1, M4): finding the stack as deployed so far, held
 * to the request, and everything an expansion reads, in one place the goldens inject. Kept apart
 * from the planner, so the planners' read table imports it without a cycle.
 *
 * @packageDocumentation
 */

import { ZeroAddress, getAddress, getCreateAddress, isError, keccak256 } from 'ethers'

import RouterABI from '../../../../evm/abi/Router.ts'
import type { EVMChain } from '../../../../evm/index.ts'
import { CCTParamsInvalidError } from '../../../errors.ts'
import { readAllAuthorizedCallers } from '../../advanced-pool-hooks/contracts.ts'
import { GetMultiTokenPoolProvider } from '../../multi-token-pool-providers/operations/get-multi-token-pool-provider.ts'
import {
  type PoolConfigManagerAdminState,
  readPoolConfigManagerAdmin,
  readPoolConfigManagerStaticConfig,
} from '../../pool-config-manager/contracts.ts'
import { getTypedContract, readContractTypeOrNull } from '../../query.ts'
import {
  type MultiTokenPoolContractType,
  type PolicyStoreType,
  type PoolConfigManagerGrantableRole,
  MULTI_TOKEN_POOL_TYPES,
  MultiTokenPoolVersion,
  POLICY_STORE_TYPES,
  POOL_CONFIG_MANAGER_ROLES,
  POOL_CONFIG_MANAGER_TYPE,
  policyStoresOf,
  poolConfigManagerContract,
  readOwnership,
  readPoolConfigManagerRolesHeld,
  resolveMultiTokenPoolContract,
} from '../contracts.ts'
import { getMultiTokenPoolArtifact } from '../deploy-artifacts.ts'
import { GetMultiTokenPoolState } from '../operations/get-multi-token-pool-state.ts'
import { assertRouterRegistry } from '../router-registries.ts'
import type { MultiTokenPoolStackAddresses, MultiTokenPoolStackProvider } from './types.ts'

/** Each store type's field of {@link MultiTokenPoolStackAddresses}. @internal */
export const STORE_FIELD: Record<
  PolicyStoreType,
  'connectionPolicyStore' | 'feePolicyStore' | 'securityPolicyStore'
> = {
  ConnectionPolicyStore: 'connectionPolicyStore',
  FeePolicyStore: 'feePolicyStore',
  SecurityPolicyStore: 'securityPolicyStore',
}

/** Parsed `deployMultiTokenPoolStack` params. @internal */
export type ParsedStack = {
  router: string
  tokenAdminRegistry?: string
  rmnProxy?: string
  providers: MultiTokenPoolStackProvider[]
  roleGrants: { role: PoolConfigManagerGrantableRole; account: string }[]
  newOwner?: string
  deployed: MultiTokenPoolStackAddresses
  nonceWindow: number
  deployer?: string
  resume: boolean
}

/** What the stack must be wired to: the request (E12 review B1). @internal */
type StackRequest = {
  router: string
  tar: string
  rmnProxy: string
  deployer: string
  newOwner?: string
  blockTag: number
}

/** The accounts a stack of this request may belong to: the deployer, or the hand-over's owner. */
const ownsIt = (req: StackRequest, account: string) =>
  getAddress(account) === getAddress(req.deployer) ||
  (!!req.newOwner && getAddress(account) === getAddress(req.newOwner))

/** Why a pool is not this request's (`undefined`: it is), and the PCM it names. */
/** Contracts already found to carry the vendored code, per chain (code never changes). */
const VERIFIED = new WeakMap<EVMChain, Set<string>>()

/**
 * Why `address` does not run the SDK's vendored bytecode of `type` (`undefined`: it does; E12 review
 * M1, A28): its init code, rebuilt from the artifact of each known version with the constructor args
 * its getters return, run through `eth_call`, must yield exactly the runtime code at the address
 * (immutables included), compared by keccak. A contract built from other source that answers the
 * same `typeAndVersion()` fails it. Read at the plan's block (N5); simulated from `from`, an account
 * with no code (N4: a node that enforces EIP-3607 in `eth_call` refuses a sender with code). No code
 * at the plan's block is its own, retryable reason. Transport errors propagate.
 * @internal
 */
export async function vendoredCodeMismatch(
  chain: EVMChain,
  address: string,
  type: MultiTokenPoolContractType,
  constructorArgs: unknown[],
  at: { from: string; blockTag: number },
): Promise<string | undefined> {
  const seen = VERIFIED.get(chain) ?? new Set<string>()
  VERIFIED.set(chain, seen)
  const key = `${type}:${getAddress(address)}`
  if (seen.has(key)) return undefined
  const code = await chain.provider.getCode(address, at.blockTag)
  if (code === '0x') return NO_CODE
  for (const version of Object.values(MultiTokenPoolVersion)) {
    const { bytecode, iface } = getMultiTokenPoolArtifact(type, version)
    const runtime = await chain.provider
      // the constructors take the sender as the owner (in storage, not the code): any EOA but zero
      .call({
        from: at.from,
        data: bytecode + iface.encodeDeploy(constructorArgs).slice(2),
        blockTag: at.blockTag,
      })
      .catch((err: unknown) => {
        if (isError(err, 'CALL_EXCEPTION')) return undefined
        throw err
      })
    if (runtime !== undefined && keccak256(runtime) === keccak256(code)) {
      seen.add(key)
      return undefined
    }
  }
  return NOT_VENDORED
}

/** {@link vendoredCodeMismatch} as a reason list, from the request's deployer at its block. */
async function vendoredReasons(
  chain: EVMChain,
  address: string,
  type: MultiTokenPoolContractType,
  req: StackRequest,
  constructorArgs: unknown[],
): Promise<string[]> {
  const why = await vendoredCodeMismatch(chain, address, type, constructorArgs, {
    from: req.deployer,
    blockTag: req.blockTag,
  })
  return why ? [why] : []
}

const NO_CODE =
  "it has no code at the plan's block (not mined yet, or another chain's address): retry once it is"
const NOT_VENDORED = "its code is not the SDK's vendored bytecode (2.1.0 or 2.1.0-dev)"

async function poolMismatch(
  chain: EVMChain,
  pool: string,
  req: StackRequest,
): Promise<{ pcm: string; why?: string }> {
  // Router, RMN proxy and PCM are immutable once deployed; the owner is read at the plan's block
  // (E12 review m4)
  const [state, { owner }] = await Promise.all([
    new GetMultiTokenPoolState().query(chain, { poolAddress: pool }),
    readOwnership(chain, pool, req.blockTag),
  ])
  const why = [
    ...(getAddress(state.router) !== req.router ? [`its Router is ${state.router}`] : []),
    ...(getAddress(state.rmnProxy) !== req.rmnProxy ? [`its RMN proxy is ${state.rmnProxy}`] : []),
    ...(ownsIt(req, owner) ? [] : [`it is owned by ${owner}`]),
    ...(await vendoredReasons(chain, pool, MULTI_TOKEN_POOL_TYPES[0], req, [
      state.rmnProxy,
      state.router,
      state.poolConfigManager,
    ])),
  ].join(', ')
  return { pcm: getAddress(state.poolConfigManager), ...(why && { why }) }
}

/** Why a PCM is not this request's, and the stores it names. */
async function pcmMismatch(
  chain: EVMChain,
  pcm: string,
  req: StackRequest,
): Promise<{ stores: Map<PolicyStoreType, string>; why?: string }> {
  const { version } = await resolveMultiTokenPoolContract(
    chain,
    pcm,
    [POOL_CONFIG_MANAGER_TYPE],
    req.blockTag,
  )
  const config = await readPoolConfigManagerStaticConfig(chain, pcm, version, {
    blockTag: req.blockTag,
  })
  const admin = await readPoolConfigManagerAdmin(
    poolConfigManagerContract(chain, pcm, version),
    req.blockTag,
  )
  const why = [
    ...(getAddress(config.tokenAdminRegistry) !== req.tar
      ? [`its TokenAdminRegistry is ${config.tokenAdminRegistry}`]
      : []),
    ...(ownsIt(req, admin.defaultAdmin) ? [] : [`its default admin is ${admin.defaultAdmin}`]),
    ...(await vendoredReasons(chain, pcm, POOL_CONFIG_MANAGER_TYPE, req, [
      config.tokenAdminRegistry,
      ...POLICY_STORE_TYPES.map((t) => new Map(policyStoresOf(config)).get(t) ?? ZeroAddress),
      // the admin lives in storage: any non-zero account rebuilds the same runtime code
      admin.defaultAdmin === ZeroAddress ? req.deployer : admin.defaultAdmin,
    ])),
  ].join(', ')
  return {
    stores: new Map(
      [...policyStoresOf(config)].map(([t, a]) => [t, getAddress(a)] as [PolicyStoreType, string]),
    ),
    ...(why && { why }),
  }
}

/** Why a store is not this request's: another type, another owner, or callers other than `pcm`. */
async function storeMismatch(
  chain: EVMChain,
  store: string,
  type: PolicyStoreType,
  req: StackRequest,
  pcm?: string,
): Promise<string | undefined> {
  await resolveMultiTokenPoolContract(chain, store, [type], req.blockTag)
  const [{ owner }, callers] = await Promise.all([
    readOwnership(chain, store, req.blockTag),
    readAllAuthorizedCallers(chain, store, { blockTag: req.blockTag }),
  ])
  const foreign = callers.map((c) => getAddress(c)).filter((c) => c !== pcm)
  return (
    [
      ...(ownsIt(req, owner) ? [] : [`it is owned by ${owner}`]),
      ...(foreign.length ? [`it authorizes ${foreign.join(', ')}`] : []),
      // the callers live in storage: an empty list rebuilds the same runtime code
      ...(await vendoredReasons(chain, store, type, req, [[]])),
    ].join(', ') || undefined
  )
}

/** Why a provider is not the requested one: another type, or another token factory. */
async function providerMismatch(
  chain: EVMChain,
  address: string,
  want: MultiTokenPoolStackProvider,
  req: StackRequest,
): Promise<string | undefined> {
  const type = typeof want === 'string' ? want : want.type
  const read = await new GetMultiTokenPoolProvider().query(chain, { provider: address })
  if (read.type !== type) return `it is a ${read.type}`
  if (
    typeof want !== 'string' &&
    getAddress(read.tokenFactory ?? ZeroAddress) !== want.tokenFactory
  )
    return `its token factory is ${read.tokenFactory}`
  const args = typeof want === 'string' ? [] : [want.tokenFactory]
  return vendoredCodeMismatch(chain, address, type as MultiTokenPoolContractType, args, {
    from: req.deployer,
    blockTag: req.blockTag,
  })
}

/**
 * The stack as deployed so far, from three sources (E12 review B1), each held to the request:
 * - `deployed` anchors: a type, wiring or request mismatch is refused;
 * - this run's own deploys (`ctx.created`);
 * - with `resume`, the deployer's last `nonceWindow` CREATE addresses: a candidate that does not
 *   match the request (Router, RMN proxy, TokenAdminRegistry, owner or admin, store callers, the
 *   provider's factory) is skipped, two that match are refused (pass `deployed`), and a stack
 *   already handed to someone else is never adopted.
 * @throws {@link CCTParamsInvalidError} on an anchor that does not match, or two candidates
 * @internal
 */
export async function discoverStack(
  chain: EVMChain,
  parsed: ParsedStack,
  req: StackRequest,
  created: Record<string, string> = {},
): Promise<MultiTokenPoolStackAddresses> {
  const op = 'deployMultiTokenPoolStack'
  const found: Record<string, string[]> = {}
  if (parsed.resume) {
    const nonce = await chain.provider.getTransactionCount(req.deployer, req.blockTag)
    for (let n = nonce - 1; n >= Math.max(0, nonce - parsed.nonceWindow); n--) {
      const address = getCreateAddress({ from: req.deployer, nonce: n })
      const type = await readContractTypeOrNull(chain, address, req.blockTag)
      if (type) (found[type] ??= []).push(address)
    }
  }
  /** The one candidate that passes, or none; two are refused. */
  const unique = async (type: string, passes: (a: string) => Promise<boolean>) => {
    const ok: string[] = []
    for (const a of found[type] ?? []) if (await passes(a)) ok.push(a)
    if (ok.length > 1)
      throw new CCTParamsInvalidError(
        op,
        'deployed',
        `${ok.length} ${type} contracts of this deployer match the request (${ok.join(', ')}): name the one to resume in deployed`,
      )
    return ok[0]
  }
  const a = parsed.deployed
  const refuse = (param: string, address: string, why: string) => {
    throw new CCTParamsInvalidError(op, param, `${address} is not this stack's: ${why}`)
  }

  // ── the pool, and the PCM it names ──
  let pool = a.pool && getAddress(a.pool)
  let pcm = a.poolConfigManager && getAddress(a.poolConfigManager)
  if (pool) {
    const r = await poolMismatch(chain, pool, req)
    if (r.why) refuse('deployed.pool', pool, r.why)
    if (pcm && r.pcm !== pcm) refuse('deployed.pool', pool, `it names PoolConfigManager ${r.pcm}`)
    pcm = r.pcm
  } else {
    pool = created[MULTI_TOKEN_POOL_TYPES[0]]
    pool ??= await unique(MULTI_TOKEN_POOL_TYPES[0], async (c) => {
      const r = await poolMismatch(chain, c, req)
      // a pool on another PCM than the anchored one is another stack's (m6: skipped, not refused)
      return !r.why && (!pcm || r.pcm === pcm) && !(await pcmMismatch(chain, r.pcm, req)).why
    })
    if (pool) pcm ??= (await poolMismatch(chain, pool, req)).pcm
  }

  // ── the PCM, and the stores it names ──
  let stores = new Map<PolicyStoreType, string>()
  if (pcm) {
    const r = await pcmMismatch(chain, pcm, req)
    if (r.why)
      refuse(a.poolConfigManager ? 'deployed.poolConfigManager' : 'deployed.pool', pcm, r.why)
    stores = r.stores
  } else {
    pcm = created[POOL_CONFIG_MANAGER_TYPE]
    pcm ??= await unique(
      POOL_CONFIG_MANAGER_TYPE,
      async (c) => !(await pcmMismatch(chain, c, req)).why,
    )
    if (pcm) stores = (await pcmMismatch(chain, pcm, req)).stores
  }
  for (const type of POLICY_STORE_TYPES) {
    const anchor = a[STORE_FIELD[type]] && getAddress(a[STORE_FIELD[type]]!)
    const named = stores.get(type)
    if (anchor) {
      if (named && named !== anchor)
        refuse(`deployed.${STORE_FIELD[type]}`, anchor, `PoolConfigManager ${pcm} names ${named}`)
      const why = await storeMismatch(chain, anchor, type, req, pcm)
      if (why) refuse(`deployed.${STORE_FIELD[type]}`, anchor, why)
      stores.set(type, anchor)
    } else if (!named) {
      const at =
        created[type] ??
        (await unique(type, async (c) => !(await storeMismatch(chain, c, type, req, pcm))))
      if (at) stores.set(type, at)
    }
  }

  // ── the providers: the requested type, and for a UID provider the requested factory ──
  const providers: { type: string; address: string }[] = []
  for (const [i, want] of parsed.providers.entries()) {
    const type = typeof want === 'string' ? want : want.type
    const anchor = a.providers?.find((x) => x.type === type)?.address
    if (anchor) {
      const why = await providerMismatch(chain, getAddress(anchor), want, req)
      if (why) refuse(`deployed.providers[${i}]`, anchor, why)
      providers.push({ type, address: getAddress(anchor) })
      continue
    }
    const at =
      created[type] ??
      (await unique(type, async (c) => !(await providerMismatch(chain, c, want, req))))
    if (at) providers.push({ type, address: getAddress(at) })
  }
  return {
    ...(stores.get('ConnectionPolicyStore') && {
      connectionPolicyStore: stores.get('ConnectionPolicyStore')!,
    }),
    ...(stores.get('FeePolicyStore') && { feePolicyStore: stores.get('FeePolicyStore')! }),
    ...(stores.get('SecurityPolicyStore') && {
      securityPolicyStore: stores.get('SecurityPolicyStore')!,
    }),
    ...(pcm && { poolConfigManager: pcm }),
    ...(pool && { pool }),
    ...(providers.length && { providers }),
  }
}

/** What a stack expansion reads, in one place (E12 review M4: the goldens inject it). @internal */
export type StackState = {
  /** The registry and the RMN proxy the stack is wired to. */
  tar: string
  rmnProxy: string
  /** The stack as deployed so far. */
  deployed: MultiTokenPoolStackAddresses
  /** Each existing store's authorized callers. */
  storeCallers: Partial<Record<PolicyStoreType, string[]>>
  /** The PCM roles each account of interest holds (the grants' accounts, the deployer). */
  rolesHeld: Record<string, PoolConfigManagerGrantableRole[]>
  /** Each existing pool and store's owner and pending owner. */
  ownership: Record<string, Awaited<ReturnType<typeof readOwnership>>>
  /** The PCM's default admin state, once the PCM exists. */
  admin?: PoolConfigManagerAdminState
  /** The block's timestamp (unix seconds). */
  now: bigint
}

/**
 * Reads everything a stack expansion needs at `blockTag`. Transport errors propagate.
 * @internal
 */
export async function readStackState(
  chain: EVMChain,
  parsed: ParsedStack,
  deployer: string,
  blockTag: number,
  created?: Record<string, string>,
): Promise<StackState> {
  const tar =
    parsed.tokenAdminRegistry ?? getAddress(await chain.getTokenAdminRegistryFor(parsed.router))
  const rmnProxy =
    parsed.rmnProxy ??
    getAddress((await getTypedContract(chain, parsed.router, RouterABI).getArmProxy()) as string)
  const deployed = await discoverStack(
    chain,
    parsed,
    {
      router: parsed.router,
      tar,
      rmnProxy,
      deployer: getAddress(deployer),
      ...(parsed.newOwner && { newOwner: parsed.newOwner }),
      blockTag,
    },
    created,
  )
  // a PCM to deploy fixes its registry for good: every ramp the Router uses must report it (C-7),
  // refused before any store of the stack is deployed
  if (!deployed.poolConfigManager)
    await assertRouterRegistry(
      chain,
      'deployMultiTokenPoolStack',
      parsed.tokenAdminRegistry ? 'tokenAdminRegistry' : 'router',
      parsed.router,
      tar,
      blockTag,
    )
  const storeCallers: StackState['storeCallers'] = {}
  const ownership: StackState['ownership'] = {}
  for (const type of POLICY_STORE_TYPES) {
    const store = deployed[STORE_FIELD[type]]
    if (!store) continue
    storeCallers[type] = (await readAllAuthorizedCallers(chain, store, { blockTag })).map((c) =>
      getAddress(c),
    )
    ownership[store] = await readOwnership(chain, store, blockTag)
  }
  if (deployed.pool) ownership[deployed.pool] = await readOwnership(chain, deployed.pool, blockTag)
  const rolesHeld: StackState['rolesHeld'] = {}
  let admin: PoolConfigManagerAdminState | undefined
  if (deployed.poolConfigManager) {
    const { version } = await resolveMultiTokenPoolContract(
      chain,
      deployed.poolConfigManager,
      [POOL_CONFIG_MANAGER_TYPE],
      blockTag,
    )
    const pcm = poolConfigManagerContract(chain, deployed.poolConfigManager, version)
    const grantable = POOL_CONFIG_MANAGER_ROLES.filter(
      (r) => r !== 'DEFAULT_ADMIN_ROLE',
    ) as PoolConfigManagerGrantableRole[]
    for (const account of new Set([
      getAddress(deployer),
      ...parsed.roleGrants.map((g) => g.account),
    ]))
      rolesHeld[account] = (await readPoolConfigManagerRolesHeld(
        pcm,
        account,
        grantable,
        blockTag,
      )) as PoolConfigManagerGrantableRole[]
    admin = await readPoolConfigManagerAdmin(pcm, blockTag)
  }
  const now = BigInt((await chain.provider.getBlock(blockTag))?.timestamp ?? 0)
  return {
    tar,
    rmnProxy,
    deployed,
    storeCallers,
    rolesHeld,
    ownership,
    ...(admin && { admin }),
    now,
  }
}
