/**
 * `deployMultiTokenPoolStack` on EVM (design §8.2, E12): the three policy stores, the
 * PoolConfigManager, the multi-token pool and the providers, then the PCM authorized on its stores,
 * the role grants, and the hand-over to `newOwner` (pool and stores two-step, the PCM default admin
 * after its delay), the deployer renouncing its PCM roles last. Each step is an existing E7–E9 op.
 *
 * It resumes without saved addresses: every expansion looks at the deployer's last `nonceWindow`
 * CREATE addresses for contracts of each type whose wiring matches (the PCM names the stores, the pool
 * names the PCM); `deployed` anchors are type- and wiring-checked. The TAR and the RMN proxy come from
 * the Router unless given; nothing is hardcoded.
 *
 * @packageDocumentation
 */

import { ZeroAddress, getAddress, getCreateAddress } from 'ethers'

import RouterABI from '../../../../evm/abi/Router.ts'
import type { EVMChain } from '../../../../evm/index.ts'
import { CCTParamsInvalidError } from '../../../errors.ts'
import type {
  MultiTokenPoolLaneFinding,
  MultiTokenPoolPlanBlock,
} from '../../../multi-token-pool.ts'
import { readAllAuthorizedCallers } from '../../advanced-pool-hooks/contracts.ts'
import { GetMultiTokenPoolProvider } from '../../multi-token-pool-providers/operations/get-multi-token-pool-provider.ts'
import { DeployMultiTokenPoolProvider } from '../../multi-token-pool-providers/operations/index.ts'
import {
  DeployPolicyStore,
  UpdatePolicyStoreAuthorizedCallers,
} from '../../policy-store/operations/index.ts'
import {
  readPoolConfigManagerAdmin,
  readPoolConfigManagerStaticConfig,
} from '../../pool-config-manager/contracts.ts'
import {
  AcceptMultiTokenPoolDefaultAdminTransfer,
  BeginMultiTokenPoolDefaultAdminTransfer,
  DeployPoolConfigManager,
  GrantMultiTokenPoolRole,
  RenounceMultiTokenPoolRole,
} from '../../pool-config-manager/operations/index.ts'
import { getTypedContract, readContractTypeOrNull } from '../../query.ts'
import { validateAddress, validateNonZeroAddress } from '../../validate.ts'
import {
  type PolicyStoreType,
  type PoolConfigManagerGrantableRole,
  MULTI_TOKEN_POOL_TYPES,
  POLICY_STORE_TYPES,
  POOL_CONFIG_MANAGER_ROLES,
  POOL_CONFIG_MANAGER_TYPE,
  policyStoresOf,
  poolConfigManagerContract,
  readOwnership,
  readPoolConfigManagerRolesHeld,
  resolveMultiTokenPoolContract,
} from '../contracts.ts'
import {
  AcceptMultiTokenPoolOwnership,
  AcceptPolicyStoreOwnership,
  DeployMultiTokenPool,
  GetMultiTokenPoolState,
  TransferMultiTokenPoolOwnership,
  TransferPolicyStoreOwnership,
} from '../operations/index.ts'
import {
  type Expansion,
  type PlannerContext,
  type StepSpec,
  bindDeploy,
  bindOp,
  readsOf,
  specOf,
  stepId,
} from './context.ts'
import type {
  DeployMultiTokenPoolStackParams,
  MultiTokenPoolStackAddresses,
  MultiTokenPoolStackDeploymentStepName,
  MultiTokenPoolStackProvider,
} from './types.ts'

type Name = MultiTokenPoolStackDeploymentStepName

const STORE_FIELD: Record<
  PolicyStoreType,
  'connectionPolicyStore' | 'feePolicyStore' | 'securityPolicyStore'
> = {
  ConnectionPolicyStore: 'connectionPolicyStore',
  FeePolicyStore: 'feePolicyStore',
  SecurityPolicyStore: 'securityPolicyStore',
}
const STORE_STEP: Record<PolicyStoreType, Name> = {
  ConnectionPolicyStore: 'deployConnectionPolicyStore',
  FeePolicyStore: 'deployFeePolicyStore',
  SecurityPolicyStore: 'deploySecurityPolicyStore',
}

const OPS = {
  store: new DeployPolicyStore(),
  pcm: new DeployPoolConfigManager(),
  pool: new DeployMultiTokenPool(),
  provider: new DeployMultiTokenPoolProvider(),
  authorize: new UpdatePolicyStoreAuthorizedCallers(),
  grant: new GrantMultiTokenPoolRole(),
  transferPool: new TransferMultiTokenPoolOwnership(),
  transferStore: new TransferPolicyStoreOwnership(),
  acceptPool: new AcceptMultiTokenPoolOwnership(),
  acceptStore: new AcceptPolicyStoreOwnership(),
  beginAdmin: new BeginMultiTokenPoolDefaultAdminTransfer(),
  acceptAdmin: new AcceptMultiTokenPoolDefaultAdminTransfer(),
  renounce: new RenounceMultiTokenPoolRole(),
} as const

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

/**
 * Validates the input before any RPC.
 * @throws {@link CCTParamsInvalidError} naming the param
 * @internal
 */
export function parseStack(
  operation: string,
  params: DeployMultiTokenPoolStackParams,
): ParsedStack {
  validateNonZeroAddress(operation, 'router', params.router)
  if (params.tokenAdminRegistry !== undefined)
    validateNonZeroAddress(operation, 'tokenAdminRegistry', params.tokenAdminRegistry)
  if (params.rmnProxy !== undefined) validateNonZeroAddress(operation, 'rmnProxy', params.rmnProxy)
  if (params.newOwner !== undefined) validateNonZeroAddress(operation, 'newOwner', params.newOwner)
  if (params.deployer !== undefined) validateNonZeroAddress(operation, 'deployer', params.deployer)
  const providers = (params.providers ?? []).map((p, i) => {
    if (p === 'SameAddressRemoteTokenAddressProvider') return p
    if (typeof p !== 'object' || (p.type as string) !== 'FactoryTokenWithUIDPoolDataProvider')
      throw new CCTParamsInvalidError(
        operation,
        `providers[${i}]`,
        'is not a provider this stack deploys',
      )
    validateNonZeroAddress(operation, `providers[${i}].tokenFactory`, p.tokenFactory)
    return { type: p.type, tokenFactory: getAddress(p.tokenFactory) }
  })
  const roleGrants = (params.roleGrants ?? []).map((g, i) => {
    if (
      !(POOL_CONFIG_MANAGER_ROLES as readonly string[]).includes(g.role) ||
      g.role === ('DEFAULT_ADMIN_ROLE' as string)
    )
      throw new CCTParamsInvalidError(
        operation,
        `roleGrants[${i}].role`,
        'must be a grantable PoolConfigManager role (DEFAULT_ADMIN_ROLE moves with newOwner)',
      )
    validateNonZeroAddress(operation, `roleGrants[${i}].account`, g.account)
    return { role: g.role, account: getAddress(g.account) }
  })
  const d = params.deployed ?? {}
  for (const k of [
    'connectionPolicyStore',
    'feePolicyStore',
    'securityPolicyStore',
    'poolConfigManager',
    'pool',
  ] as const)
    if (d[k] !== undefined) validateAddress(operation, `deployed.${k}`, d[k])
  const nonceWindow = params.nonceWindow ?? 64
  if (!Number.isInteger(nonceWindow) || nonceWindow < 1 || nonceWindow > 1024)
    throw new CCTParamsInvalidError(operation, 'nonceWindow', 'must be an integer 1-1024')
  return {
    router: getAddress(params.router),
    ...(params.tokenAdminRegistry && { tokenAdminRegistry: getAddress(params.tokenAdminRegistry) }),
    ...(params.rmnProxy && { rmnProxy: getAddress(params.rmnProxy) }),
    providers,
    roleGrants,
    ...(params.newOwner && { newOwner: getAddress(params.newOwner) }),
    deployed: d,
    nonceWindow,
    ...(params.deployer && { deployer: getAddress(params.deployer) }),
    resume: params.resume ?? false,
  }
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
async function poolMismatch(
  chain: EVMChain,
  pool: string,
  req: StackRequest,
): Promise<{ pcm: string; why?: string }> {
  const state = await new GetMultiTokenPoolState().query(chain, { poolAddress: pool })
  const why = [
    ...(getAddress(state.router) !== req.router ? [`its Router is ${state.router}`] : []),
    ...(getAddress(state.rmnProxy) !== req.rmnProxy ? [`its RMN proxy is ${state.rmnProxy}`] : []),
    ...(ownsIt(req, state.owner) ? [] : [`it is owned by ${state.owner}`]),
  ].join(', ')
  return { pcm: getAddress(state.poolConfigManager), ...(why && { why }) }
}

/** Why a PCM is not this request's, and the stores it names. */
async function pcmMismatch(
  chain: EVMChain,
  pcm: string,
  req: StackRequest,
): Promise<{ stores: Map<PolicyStoreType, string>; why?: string }> {
  const { version } = await resolveMultiTokenPoolContract(chain, pcm, [POOL_CONFIG_MANAGER_TYPE])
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
  await resolveMultiTokenPoolContract(chain, store, [type])
  const [{ owner }, callers] = await Promise.all([
    readOwnership(chain, store, req.blockTag),
    readAllAuthorizedCallers(chain, store, { blockTag: req.blockTag }),
  ])
  const foreign = callers.map((c) => getAddress(c)).filter((c) => c !== pcm)
  return (
    [
      ...(ownsIt(req, owner) ? [] : [`it is owned by ${owner}`]),
      ...(foreign.length ? [`it authorizes ${foreign.join(', ')}`] : []),
    ].join(', ') || undefined
  )
}

/** Why a provider is not the requested one: another type, or another token factory. */
async function providerMismatch(
  chain: EVMChain,
  address: string,
  want: MultiTokenPoolStackProvider,
): Promise<string | undefined> {
  const type = typeof want === 'string' ? want : want.type
  const read = await new GetMultiTokenPoolProvider().query(chain, { provider: address })
  if (read.type !== type) return `it is a ${read.type}`
  if (
    typeof want !== 'string' &&
    getAddress(read.tokenFactory ?? ZeroAddress) !== want.tokenFactory
  )
    return `its token factory is ${read.tokenFactory}`
  return undefined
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
      const type = await readContractTypeOrNull(chain, address)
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
      const why = await providerMismatch(chain, getAddress(anchor), want)
      if (why) refuse(`deployed.providers[${i}]`, anchor, why)
      providers.push({ type, address: getAddress(anchor) })
      continue
    }
    const at =
      created[type] ?? (await unique(type, async (c) => !(await providerMismatch(chain, c, want))))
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

/**
 * The stack deployment expansion from one state read.
 * @internal
 */
export async function expandStack(
  ctx: PlannerContext,
  parsed: ParsedStack,
): Promise<Expansion<Name> & { deployed: MultiTokenPoolStackAddresses }> {
  const { chain } = ctx
  const deployer = parsed.deployer ?? ctx.actor
  if (!deployer)
    throw new CCTParamsInvalidError(
      ctx.operation,
      'sender',
      'is required (or deployer): the stack is discovered from the deployer’s CREATE addresses',
    )
  const blockTag = await readsOf(ctx).latestBlock(chain)
  const specs: StepSpec<Name>[] = []
  const blocks: MultiTokenPoolPlanBlock[] = []
  const findings: MultiTokenPoolLaneFinding[] = []
  const tar =
    parsed.tokenAdminRegistry ?? getAddress(await chain.getTokenAdminRegistryFor(parsed.router))
  const rmnProxy =
    parsed.rmnProxy ??
    getAddress((await getTypedContract(chain, parsed.router, RouterABI).getArmProxy()) as string)
  const s = await discoverStack(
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
    ctx.created,
  )
  const deployerSigner = { kind: 'deployer' as const, ...(deployer && { address: deployer }) }

  // ── the contracts ──
  const storeIds: string[] = []
  for (const type of POLICY_STORE_TYPES) {
    const id = stepId(ctx, 'deployPolicyStore', type)
    storeIds.push(id)
    if (s[STORE_FIELD[type]]) continue
    const inputs = { type, authorizedCallers: [] as string[] }
    specs.push(
      specOf(
        ctx,
        {
          id,
          name: STORE_STEP[type],
          operation: 'deployPolicyStore',
          summary: `deploy the ${type}`,
          inputs,
          writeSet: [`stack:${type}`],
          guardReads: [],
          signer: deployerSigner,
        },
        { run: bindDeploy(chain, OPS.store, inputs, type) },
      ),
    )
  }
  const pcmId = stepId(ctx, 'deployPoolConfigManager')
  if (!s.poolConfigManager) {
    const inputs = {
      tokenAdminRegistry: tar,
      connectionPolicyStore: s.connectionPolicyStore ?? ZeroAddress,
      feePolicyStore: s.feePolicyStore ?? ZeroAddress,
      securityPolicyStore: s.securityPolicyStore ?? ZeroAddress,
      router: parsed.router,
    }
    specs.push(
      specOf(
        ctx,
        {
          id: pcmId,
          name: 'deployPoolConfigManager',
          operation: 'deployPoolConfigManager',
          dependsOn: storeIds,
          summary: 'deploy the PoolConfigManager over the three stores',
          inputs,
          writeSet: ['stack:PoolConfigManager'],
          guardReads: POLICY_STORE_TYPES.map((t) => `stack:${t}`),
          signer: deployerSigner,
        },
        { run: bindDeploy(chain, OPS.pcm, inputs, POOL_CONFIG_MANAGER_TYPE) },
      ),
    )
  }
  const poolId = stepId(ctx, 'deployMultiTokenPool')
  if (!s.pool) {
    const inputs = {
      type: MULTI_TOKEN_POOL_TYPES[0],
      router: parsed.router,
      rmnProxy,
      poolConfigManager: s.poolConfigManager ?? ZeroAddress,
    }
    specs.push(
      specOf(
        ctx,
        {
          id: poolId,
          name: 'deployMultiTokenPool',
          operation: 'deployMultiTokenPool',
          dependsOn: [pcmId],
          summary: 'deploy the multi-token pool over the PoolConfigManager',
          inputs,
          writeSet: ['stack:pool'],
          guardReads: ['stack:PoolConfigManager'],
          signer: deployerSigner,
        },
        { run: bindDeploy(chain, OPS.pool, inputs as never, MULTI_TOKEN_POOL_TYPES[0]) },
      ),
    )
  }
  for (const p of parsed.providers) {
    const type = typeof p === 'string' ? p : p.type
    if (s.providers?.some((x) => x.type === type)) continue
    const inputs =
      typeof p === 'string' ? { type: p } : { type: p.type, tokenFactory: p.tokenFactory }
    specs.push(
      specOf(
        ctx,
        {
          id: stepId(ctx, 'deployMultiTokenPoolProvider', type),
          name: 'deployMultiTokenPoolProvider',
          operation: 'deployMultiTokenPoolProvider',
          summary: `deploy the ${type}`,
          inputs,
          writeSet: [`stack:${type}`],
          guardReads: [],
          signer: deployerSigner,
        },
        { run: bindDeploy(chain, OPS.provider, inputs as never, type) },
      ),
    )
  }

  // ── wiring: the PCM on its stores, the role grants ──
  // Planned on placeholders (`ZeroAddress`) until the contracts exist: each depends on its deploys,
  // and the expansion after they land rebuilds it on the real addresses.
  const pcm = s.poolConfigManager
  const pcmRef = pcm ?? ZeroAddress
  const pcmContract = pcm
    ? poolConfigManagerContract(
        chain,
        pcm,
        (await resolveMultiTokenPoolContract(chain, pcm, [POOL_CONFIG_MANAGER_TYPE])).version,
      )
    : undefined
  const wiringIds: string[] = []
  for (const [k, type] of POLICY_STORE_TYPES.entries()) {
    const store = s[STORE_FIELD[type]]
    if (
      store &&
      pcm &&
      (await readAllAuthorizedCallers(chain, store, { blockTag }))
        .map((c) => getAddress(c))
        .includes(pcm)
    )
      continue
    const id = stepId(ctx, 'updatePolicyStoreAuthorizedCallers', type)
    wiringIds.push(id)
    const inputs = { policyStore: store ?? ZeroAddress, addedCallers: [pcmRef] }
    specs.push(
      specOf(
        ctx,
        {
          id,
          name: 'authorizePoolConfigManagerOnStores',
          operation: 'updatePolicyStoreAuthorizedCallers',
          dependsOn: [pcmId, storeIds[k]!],
          summary: `authorize the PoolConfigManager ${pcm ?? '(to deploy)'} on the ${type}`,
          inputs,
          writeSet: [`stack:${type}:callers`],
          guardReads: [],
          signer: {
            kind: 'contract-owner',
            on: store ?? ZeroAddress,
            ...(deployer && { address: deployer }),
          },
        },
        { run: bindOp(chain, OPS.authorize, inputs) },
      ),
    )
  }
  for (const g of parsed.roleGrants) {
    if (
      pcmContract &&
      (await readPoolConfigManagerRolesHeld(pcmContract, g.account, [g.role], blockTag)).length
    )
      continue
    const id = stepId(ctx, 'grantMultiTokenPoolRole', g.role, g.account)
    wiringIds.push(id)
    const inputs = { poolConfigManager: pcmRef, role: g.role, account: g.account }
    specs.push(
      specOf(
        ctx,
        {
          id,
          name: 'grantMultiTokenPoolRoles',
          operation: 'grantMultiTokenPoolRole',
          dependsOn: [pcmId],
          summary: `grant ${g.role} to ${g.account}`,
          inputs,
          writeSet: [`stack:role:${g.role}:${g.account}`],
          guardReads: [],
          signer: {
            kind: 'pcm-role',
            on: pcmRef,
            anyOf: ['DEFAULT_ADMIN_ROLE'],
            ...(deployer && { address: deployer }),
          },
        },
        { run: bindOp(chain, OPS.grant, inputs as never) },
      ),
    )
  }

  // ── the hand-over to newOwner: the pool and the stores two-step, the PCM admin after its delay,
  // the deployer's renounces last; every step after every deploy and every wiring step ──
  const owner = parsed.newOwner
  if (owner && deployer && owner !== getAddress(deployer)) {
    const before = [...storeIds, pcmId, poolId, ...wiringIds]
    const owned = [
      { address: s.pool, deployId: poolId, kind: 'pool' as const, label: 'MultiTokenPool' },
      ...POLICY_STORE_TYPES.map((t, k) => ({
        address: s[STORE_FIELD[t]],
        deployId: storeIds[k]!,
        kind: 'store' as const,
        label: t,
      })),
    ]
    const handOverIds: string[] = []
    const transferIds: string[] = []
    for (const o of owned) {
      const op = o.kind === 'pool' ? 'MultiTokenPool' : 'PolicyStore'
      const transferId = stepId(ctx, `transfer${op}Ownership`, o.label)
      const acceptId = stepId(ctx, `accept${op}Ownership`, o.label)
      const at = o.address ?? ZeroAddress
      const state = o.address ? await readOwnership(chain, o.address, blockTag) : undefined
      if (state?.owner === owner) continue
      if (state?.pendingOwner !== owner) {
        handOverIds.push(transferId)
        transferIds.push(transferId)
        const inputs =
          o.kind === 'pool'
            ? { poolAddress: at, newOwner: owner }
            : { policyStore: at, newOwner: owner }
        specs.push(
          specOf(
            ctx,
            {
              id: transferId,
              name: 'transferStackOwnership',
              operation: `transfer${op}Ownership`,
              dependsOn: before,
              summary: `propose ${owner} as the owner of the ${o.label} ${o.address ?? '(to deploy)'}`,
              inputs,
              writeSet: [`stack:owner:${o.label}`],
              guardReads: [],
              signer: { kind: 'contract-owner', on: at, address: state?.owner ?? deployer },
            },
            {
              run: bindOp(
                chain,
                (o.kind === 'pool' ? OPS.transferPool : OPS.transferStore) as never,
                inputs as never,
              ),
            },
          ),
        )
      }
      handOverIds.push(acceptId)
      const inputs = o.kind === 'pool' ? { poolAddress: at } : { policyStore: at }
      specs.push(
        specOf(
          ctx,
          {
            id: acceptId,
            name: 'acceptStackOwnership',
            operation: `accept${op}Ownership`,
            dependsOn: [transferId],
            summary: `accept the ownership of the ${o.label} ${o.address ?? '(to deploy)'} as ${owner}`,
            inputs,
            writeSet: [`stack:owner:${o.label}`],
            guardReads: [],
            signer: { kind: 'contract-owner', on: at, address: owner },
          },
          {
            run: bindOp(
              chain,
              (o.kind === 'pool' ? OPS.acceptPool : OPS.acceptStore) as never,
              inputs as never,
            ),
          },
        ),
      )
    }

    const beginId = stepId(ctx, 'beginMultiTokenPoolDefaultAdminTransfer', owner)
    const acceptAdminId = stepId(ctx, 'acceptMultiTokenPoolDefaultAdminTransfer', owner)
    const admin = pcmContract ? await readPoolConfigManagerAdmin(pcmContract, blockTag) : undefined
    let adminMoved = admin?.defaultAdmin === owner
    if (!adminMoved) {
      if (admin?.pending.newAdmin !== owner) {
        const inputs = { poolConfigManager: pcmRef, newAdmin: owner }
        specs.push(
          specOf(
            ctx,
            {
              id: beginId,
              name: 'beginDefaultAdminTransfer',
              operation: 'beginMultiTokenPoolDefaultAdminTransfer',
              dependsOn: [...before, ...transferIds],
              summary: `schedule ${owner} as the PoolConfigManager's default admin${admin ? ` (after its ${admin.delay} s delay)` : ''}`,
              inputs,
              writeSet: [`stack:admin`],
              guardReads: [],
              signer: {
                kind: 'pcm-role',
                on: pcmRef,
                anyOf: ['DEFAULT_ADMIN_ROLE'],
                address: admin?.defaultAdmin ?? deployer,
              },
            },
            { run: bindOp(chain, OPS.beginAdmin, inputs as never) },
          ),
        )
      }
      // the accept lands only once the schedule has passed: until then the run blocks on it
      const now = admin ? BigInt((await chain.provider.getBlock(blockTag))?.timestamp ?? 0) : 0n
      const notBefore = admin?.pending.newAdmin === owner ? admin.pending.schedule : undefined
      if (notBefore !== undefined && now < notBefore)
        blocks.push({
          reason: `the PoolConfigManager's default admin transfer to ${owner} can be accepted from unix ${notBefore} (now ${now}); rerun then`,
        })
      else {
        const inputs = { poolConfigManager: pcmRef }
        specs.push(
          specOf(
            ctx,
            {
              id: acceptAdminId,
              name: 'acceptDefaultAdminTransfer',
              operation: 'acceptMultiTokenPoolDefaultAdminTransfer',
              dependsOn: [beginId],
              summary: `accept the PoolConfigManager's default admin as ${owner}`,
              inputs,
              writeSet: [`stack:admin`],
              guardReads: [],
              signer: {
                kind: 'pcm-role',
                on: pcmRef,
                anyOf: ['DEFAULT_ADMIN_ROLE'],
                address: owner,
              },
              ...(notBefore !== undefined && { notBefore }),
            },
            { run: bindOp(chain, OPS.acceptAdmin, inputs as never) },
          ),
        )
        adminMoved = true
      }
    }
    // the deployer gives up every PCM role it still holds once the admin moved (read once the PCM
    // exists: a planned-only PCM lists none yet)
    if (pcmContract && adminMoved) {
      const held = (await readPoolConfigManagerRolesHeld(
        pcmContract,
        deployer,
        POOL_CONFIG_MANAGER_ROLES.filter((r) => r !== 'DEFAULT_ADMIN_ROLE'),
        blockTag,
      )) as PoolConfigManagerGrantableRole[]
      for (const role of held) {
        const inputs = { poolConfigManager: pcm!, role }
        specs.push(
          specOf(
            ctx,
            {
              id: stepId(ctx, 'renounceMultiTokenPoolRole', role),
              name: 'renounceDeployerRoles',
              operation: 'renounceMultiTokenPoolRole',
              dependsOn: [beginId, acceptAdminId, ...handOverIds],
              summary: `the deployer renounces ${role}`,
              inputs,
              writeSet: [`stack:role:${role}:${deployer}`],
              guardReads: [],
              signer: { kind: 'pcm-role', on: pcm!, anyOf: [role], address: deployer },
            },
            { run: bindOp(chain, OPS.renounce, inputs as never) },
          ),
        )
      }
    }
  }

  return {
    specs,
    ...(blocks.length && { blockedBy: { reason: blocks.map((b) => b.reason).join('; ') } }),
    findings,
    observedAt: BigInt(blockTag),
    deployed: s,
  }
}
