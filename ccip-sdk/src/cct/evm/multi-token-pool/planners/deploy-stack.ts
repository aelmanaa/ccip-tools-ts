/**
 * `deployMultiTokenPoolStack` on EVM (design §8.2, E12): the three policy stores, the
 * PoolConfigManager, the multi-token pool and the providers, then the PCM authorized on its stores,
 * the role grants, and the hand-over to `newOwner` (pool and stores two-step, the PCM default admin
 * after its delay), the deployer renouncing its PCM roles last. Each step is an existing E7–E9 op.
 *
 * A run builds on what it deploys (`ctx.created`); a later call resumes from `deployed`, or with
 * `resume` from the deployer's last `nonceWindow` CREATE addresses (`stack-reads.ts`). Every contract
 * taken over is held to the request: type, vendored code, wiring, Router, RMN proxy, registry, provider
 * factory and owner. The TAR and the RMN proxy come from the Router unless given; nothing is
 * hardcoded.
 *
 * @packageDocumentation
 */

import { ZeroAddress, getAddress } from 'ethers'

import { CCTParamsInvalidError } from '../../../errors.ts'
import type {
  MultiTokenPoolLaneFinding,
  MultiTokenPoolPlanBlock,
} from '../../../multi-token-pool.ts'
import { DeployMultiTokenPoolProvider } from '../../multi-token-pool-providers/operations/index.ts'
import {
  DeployPolicyStore,
  UpdatePolicyStoreAuthorizedCallers,
} from '../../policy-store/operations/index.ts'
import {
  AcceptMultiTokenPoolDefaultAdminTransfer,
  BeginMultiTokenPoolDefaultAdminTransfer,
  DeployPoolConfigManager,
  GrantMultiTokenPoolRole,
  RenounceMultiTokenPoolRole,
} from '../../pool-config-manager/operations/index.ts'
import { validateNonZeroAddress } from '../../validate.ts'
import {
  type PolicyStoreType,
  MULTI_TOKEN_POOL_TYPES,
  POLICY_STORE_TYPES,
  POOL_CONFIG_MANAGER_ROLES,
  POOL_CONFIG_MANAGER_TYPE,
} from '../contracts.ts'
import {
  AcceptMultiTokenPoolOwnership,
  AcceptPolicyStoreOwnership,
  DeployMultiTokenPool,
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
  runScopedId,
  specOf,
  stepId,
} from './context.ts'
import { mergeAll } from './flow-common.ts'
import { type ParsedStack, STORE_FIELD } from './stack-reads.ts'
import type {
  DeployMultiTokenPoolStackParams,
  MultiTokenPoolStackAddresses,
  MultiTokenPoolStackDeploymentStepName,
} from './types.ts'

type Name = MultiTokenPoolStackDeploymentStepName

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
    if (d[k] !== undefined) validateNonZeroAddress(operation, `deployed.${k}`, d[k])
  // every anchor is a non-zero address of a known kind, before any RPC (E12 review m5)
  if (d.providers !== undefined) {
    if (!Array.isArray(d.providers))
      throw new CCTParamsInvalidError(operation, 'deployed.providers', 'must be an array')
    d.providers.forEach((x, i) => {
      if (
        x.type !== 'SameAddressRemoteTokenAddressProvider' &&
        x.type !== 'FactoryTokenWithUIDPoolDataProvider'
      )
        throw new CCTParamsInvalidError(
          operation,
          `deployed.providers[${i}].type`,
          'must be SameAddressRemoteTokenAddressProvider or FactoryTokenWithUIDPoolDataProvider',
        )
      validateNonZeroAddress(operation, `deployed.providers[${i}].address`, x.address)
    })
  }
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

/**
 * A deploy step's id, run-scoped (E12 re-check N6): two stacks of one deployer, each its own run,
 * never share one, so a transaction named for one never stands for the other.
 */
function deployIdOf(ctx: PlannerContext, type: string): string {
  if (type in STORE_FIELD) return runScopedId(ctx, 'deployPolicyStore', type)
  if (type === POOL_CONFIG_MANAGER_TYPE) return runScopedId(ctx, 'deployPoolConfigManager')
  if (type === MULTI_TOKEN_POOL_TYPES[0]) return runScopedId(ctx, 'deployMultiTokenPool')
  return runScopedId(ctx, 'deployMultiTokenPoolProvider', type)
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
  // a grant to the deployer with a hand-over never converges: the hand-over renounces it, and the
  // next plan grants it again as an admin the deployer no longer is (E12 review m1)
  if (parsed.newOwner)
    parsed.roleGrants.forEach((g, i) => {
      if (g.account === getAddress(deployer))
        throw new CCTParamsInvalidError(
          ctx.operation,
          `roleGrants[${i}].account`,
          'is the deployer, which renounces every role at the hand-over to newOwner: grant it to another account',
        )
    })
  const blockTag = await readsOf(ctx).latestBlock(chain)
  const specs: StepSpec<Name>[] = []
  const blocks: MultiTokenPoolPlanBlock[] = []
  const findings: MultiTokenPoolLaneFinding[] = []
  // a later round (E12 re-check N1, N6, N7): its deploys are known exactly, never guessed. The
  // deploy ids are run-scoped, so another run's (another stack's) never match; a deploy the caller
  // names in landedTxHashes is read from its receipt (mined, sent by the deployer, a contract
  // created) and its address joins the anchors, checked as any anchor is (type, vendored code,
  // wiring, Router/RMN/TAR, owner); a landed deploy this call cannot place blocks. A deployer scan
  // stays the caller's opt-in (resume)
  const deployTypes = [
    ...POLICY_STORE_TYPES,
    POOL_CONFIG_MANAGER_TYPE,
    MULTI_TOKEN_POOL_TYPES[0],
    ...parsed.providers.map((p) => (typeof p === 'string' ? p : p.type)),
  ].map((type) => [deployIdOf(ctx, type), type] as const)
  const anchors: MultiTokenPoolStackAddresses = {
    ...parsed.deployed,
    ...(parsed.deployed.providers && { providers: [...parsed.deployed.providers] }),
  }
  let readAt = blockTag
  for (const [id, type] of deployTypes) {
    const hash = ctx.landedTx?.get(id)
    if (!hash) continue
    const refuse = (why: string): never => {
      throw new CCTParamsInvalidError(ctx.operation, `landedTxHashes.${id}`, why)
    }
    const r = await readsOf(ctx).receiptOf(chain, hash)
    if (!r)
      return {
        specs: [],
        blockedBy: {
          reason: `${id} is named landed by ${hash}, which is not mined yet: retry once it is`,
        },
        findings,
        observedAt: BigInt(blockTag),
        deployed: {},
      }
    // a hash the node does not know never turns into a deploy: refused, not waited for (N10)
    if ('unknown' in r)
      return refuse(
        `${hash} is not a transaction this chain's node knows: check the hash (a typo, another chain's transaction, or one never sent)`,
      )
    if (!r.ok) refuse(`${hash} reverted: the ${type} was not deployed`)
    if (r.from !== getAddress(deployer))
      refuse(`${hash} was sent by ${r.from}, not the deployer ${getAddress(deployer)}`)
    if (!r.contractAddress) refuse(`${hash} created no contract`)
    const address = r.contractAddress!
    // read at the receipt's block or later (N8): an address it created has no code before
    readAt = Math.max(readAt, r.blockNumber)
    const set = (current: string | undefined, assign: () => void) => {
      if (current && getAddress(current) !== address)
        refuse(`${hash} created ${address}, but deployed names ${current}`)
      assign()
    }
    if (type === POOL_CONFIG_MANAGER_TYPE)
      set(anchors.poolConfigManager, () => (anchors.poolConfigManager = address))
    else if (type === MULTI_TOKEN_POOL_TYPES[0]) set(anchors.pool, () => (anchors.pool = address))
    else if (type in STORE_FIELD) {
      const field = STORE_FIELD[type as PolicyStoreType]
      set(anchors[field], () => (anchors[field] = address))
    } else {
      const named = anchors.providers?.find((x) => x.type === type)
      set(named?.address, () => {
        if (!named) anchors.providers = [...(anchors.providers ?? []), { type, address }]
      })
    }
  }
  const state = await readsOf(ctx).stackState(
    chain,
    { ...parsed, deployed: anchors },
    deployer,
    readAt,
    ctx.created,
  )
  if (!parsed.resume) {
    const found = (type: string) =>
      type === POOL_CONFIG_MANAGER_TYPE
        ? !!state.deployed.poolConfigManager
        : type === MULTI_TOKEN_POOL_TYPES[0]
          ? !!state.deployed.pool
          : type in STORE_FIELD
            ? !!state.deployed[STORE_FIELD[type as PolicyStoreType]]
            : !!state.deployed.providers?.some((x) => x.type === type)
    const lost = deployTypes.filter(([id, type]) => ctx.landed.has(id) && !found(type))
    if (lost.length)
      return {
        specs: [],
        blockedBy: {
          reason: `${lost.map(([, t]) => t).join(', ')} landed (${lost.map(([id]) => id).join(', ')}), but this call does not know where: pass landedTxHashes with each one's transaction, or deployed with their addresses, or resume: true to find them among the deployer's CREATE addresses; never deployed twice`,
        },
        findings,
        observedAt: BigInt(readAt),
        deployed: state.deployed,
      }
  }
  const { rmnProxy, deployed: s0 } = state
  const tar = state.tar
  const s = s0
  const deployerSigner = { kind: 'deployer' as const, ...(deployer && { address: deployer }) }

  // ── the contracts ──
  const storeIds: string[] = []
  for (const type of POLICY_STORE_TYPES) {
    const id = deployIdOf(ctx, type)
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
  const pcmId = deployIdOf(ctx, POOL_CONFIG_MANAGER_TYPE)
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
  const poolId = deployIdOf(ctx, MULTI_TOKEN_POOL_TYPES[0])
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
          id: deployIdOf(ctx, type),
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
  const hasPcm = !!pcm
  const wiringIds: string[] = []
  for (const [k, type] of POLICY_STORE_TYPES.entries()) {
    const store = s[STORE_FIELD[type]]
    if (store && pcm && (state.storeCallers[type] ?? []).includes(pcm)) continue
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
            // the store's owner now (after a hand-over, not the deployer; E12 review m2)
            address: (store && state.ownership[store]?.owner) ?? deployer,
          },
        },
        { run: bindOp(chain, OPS.authorize, inputs) },
      ),
    )
  }
  for (const g of parsed.roleGrants) {
    if (hasPcm && (state.rolesHeld[g.account] ?? []).includes(g.role)) continue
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
            // the PCM's default admin now (E12 review m2)
            address: state.admin?.defaultAdmin ?? deployer,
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
      const held = o.address ? state.ownership[o.address] : undefined
      if (held?.owner === owner) continue
      if (held?.pendingOwner !== owner) {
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
              signer: { kind: 'contract-owner', on: at, address: held?.owner ?? deployer },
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
    const admin = state.admin
    if (admin?.defaultAdmin !== owner) {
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
      const now = admin ? state.now : 0n
      const notBefore = admin?.pending.newAdmin === owner ? admin.pending.schedule : undefined
      // the accept stays in the plan; before the schedule passes, a block holds it (and with it the
      // renounces) for newOwner (E12 review m3)
      if (notBefore !== undefined && now < notBefore)
        blocks.push({
          reason: `the PoolConfigManager's default admin transfer to ${owner} can be accepted from unix ${notBefore} (now ${now}); rerun then`,
          steps: [acceptAdminId],
          actor: { kind: 'pcm-role', on: pcmRef, anyOf: ['DEFAULT_ADMIN_ROLE'], address: owner },
        })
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
    }
    // the deployer gives up every PCM role it still holds, after the admin accept (planned, or
    // landed; read once the PCM exists: a planned-only PCM lists none yet)
    if (hasPcm) {
      const held = state.rolesHeld[getAddress(deployer)] ?? []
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
    ...(blocks.length && { blockedBy: mergeAll(blocks) }),
    findings,
    observedAt: BigInt(readAt),
    deployed: s,
  }
}
