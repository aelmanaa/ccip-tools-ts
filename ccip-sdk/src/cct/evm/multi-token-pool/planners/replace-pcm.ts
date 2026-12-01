/**
 * `replacePoolConfigManager` on EVM (design §8.2): points a multi-token pool at another
 * PoolConfigManager in five steps, each an existing op with its guards:
 * 1. each store of the new PCM authorizes it (`updatePolicyStoreAuthorizedCallers`, store owner);
 * 2. the listed roles are granted on the new PCM (`grantMultiTokenPoolRole`, its admin). Nothing
 *    carries over by itself: a swap is the usual answer to a compromised or departed role holder,
 *    so `roles` is explicit grants, or a copy of the old PCM's holders minus `excludeAccounts`,
 *    refused unless the role scan is complete;
 * 3. the pool switches (`setPoolConfigManager`, pool owner): same registry, the new PCM authorized
 *    on its stores, refused over other stores while the pool serves lanes, every lane the new PCM
 *    resolves checked;
 * 4. it waits (`blockedBy`) until no other pool the registry names still calls the old PCM (a pool
 *    that names it but serves no registered token cannot be found: reported);
 * 5. the old PCM is removed from each of its stores that still authorizes it (F4).
 *
 * After the switch the pool names the new PCM, so a later call (another run, or the unsigned path
 * after step 3 landed) passes the replaced one as `previousPoolConfigManager`; every plan's steps
 * name it in their inputs.
 *
 * @packageDocumentation
 */

import { getAddress } from 'ethers'

import { CCTParamsInvalidError } from '../../../errors.ts'
import type {
  MultiTokenPoolLaneFinding,
  MultiTokenPoolPlanBlock,
} from '../../../multi-token-pool.ts'
import { readAllAuthorizedCallers } from '../../advanced-pool-hooks/contracts.ts'
import { latestBlock } from '../../mined-block.ts'
import { UpdatePolicyStoreAuthorizedCallers } from '../../policy-store/operations/index.ts'
import { readPoolConfigManagerStaticConfig } from '../../pool-config-manager/contracts.ts'
import {
  GetMultiTokenPoolRoleHolders,
  GrantMultiTokenPoolRole,
} from '../../pool-config-manager/operations/index.ts'
import { readMultiTokenPoolRecordState } from '../../pool-config-manager/record-state.ts'
import {
  readPoolConfigManagerAddress,
  readPoolsServingPoolConfigManager,
} from '../../pool-config-manager/serving-pools.ts'
import { validateAddress, validateNonZeroAddress } from '../../validate.ts'
import {
  type PoolConfigManagerGrantableRole,
  MULTI_TOKEN_POOL_TYPES,
  POOL_CONFIG_MANAGER_ROLES,
  POOL_CONFIG_MANAGER_TYPE,
  policyStoresOf,
  poolConfigManagerContract,
  readOwnership,
  readPoolConfigManagerRolesHeld,
  resolveMultiTokenPoolContract,
} from '../contracts.ts'
import { multiTokenPoolLanesServedBy } from '../lanes-going-live.ts'
import { SetPoolConfigManager } from '../operations/index.ts'
import {
  type Expansion,
  type PlannerContext,
  type StepSpec,
  bindOp,
  specOf,
  stepId,
} from './context.ts'
import type {
  PoolConfigManagerReplacementStepName,
  ReplacePoolConfigManagerParams,
} from './types.ts'

type Name = PoolConfigManagerReplacementStepName

const OPS = {
  callers: new UpdatePolicyStoreAuthorizedCallers(),
  grant: new GrantMultiTokenPoolRole(),
  swap: new SetPoolConfigManager(),
  holders: new GetMultiTokenPoolRoleHolders(),
} as const

/** One role grant on the new PCM. */
type Grant = { role: PoolConfigManagerGrantableRole; account: string }

/** Parsed `replacePoolConfigManager` params. @internal */
export type ParsedReplacement = {
  pool: string
  next: string
  previous?: string
  roles:
    | { grants: Grant[] }
    | { copyFrom: 'old-pool-config-manager'; excludeAccounts: Set<string>; fromBlock?: number }
}

/**
 * Validates the input before any RPC.
 * @throws {@link CCTParamsInvalidError} naming the param
 * @internal
 */
export function parseReplacement(
  operation: string,
  params: ReplacePoolConfigManagerParams,
): ParsedReplacement {
  validateNonZeroAddress(operation, 'poolAddress', params.poolAddress)
  validateNonZeroAddress(operation, 'newPoolConfigManager', params.newPoolConfigManager)
  if (params.previousPoolConfigManager !== undefined)
    validateNonZeroAddress(operation, 'previousPoolConfigManager', params.previousPoolConfigManager)
  const next = getAddress(params.newPoolConfigManager)
  const roles: unknown = params.roles
  if (typeof roles !== 'object' || roles === null)
    throw new CCTParamsInvalidError(
      operation,
      'roles',
      'must be { grants } or { copyFrom, excludeAccounts }',
    )
  let parsedRoles: ParsedReplacement['roles']
  if ('grants' in roles) {
    const grants = (roles as { grants: unknown }).grants
    if (!Array.isArray(grants))
      throw new CCTParamsInvalidError(operation, 'roles.grants', 'must be an array')
    const seen = new Set<string>()
    parsedRoles = {
      grants: grants.map((g: Grant, i) => {
        if (
          !(POOL_CONFIG_MANAGER_ROLES as readonly string[]).includes(g.role) ||
          g.role === ('DEFAULT_ADMIN_ROLE' as string)
        )
          throw new CCTParamsInvalidError(
            operation,
            `roles.grants[${i}].role`,
            'must be a grantable PoolConfigManager role (DEFAULT_ADMIN_ROLE moves by the two-step admin transfer)',
          )
        validateNonZeroAddress(operation, `roles.grants[${i}].account`, g.account)
        const key = `${g.role}:${getAddress(g.account)}`
        if (seen.has(key))
          throw new CCTParamsInvalidError(operation, `roles.grants[${i}]`, 'is listed twice')
        seen.add(key)
        return { role: g.role, account: getAddress(g.account) }
      }),
    }
  } else if ('copyFrom' in roles) {
    const r = roles as { copyFrom: unknown; excludeAccounts: unknown; fromBlock?: unknown }
    if (r.copyFrom !== 'old-pool-config-manager')
      throw new CCTParamsInvalidError(
        operation,
        'roles.copyFrom',
        "must be 'old-pool-config-manager'",
      )
    // the exclude list is required: a copy is an explicit review of who keeps a role
    if (!Array.isArray(r.excludeAccounts))
      throw new CCTParamsInvalidError(
        operation,
        'roles.excludeAccounts',
        'must be an array (empty only after reviewing every holder of the old PCM)',
      )
    if (
      r.fromBlock !== undefined &&
      (!Number.isInteger(r.fromBlock) || (r.fromBlock as number) < 0)
    )
      throw new CCTParamsInvalidError(
        operation,
        'roles.fromBlock',
        'must be a non-negative integer',
      )
    parsedRoles = {
      copyFrom: 'old-pool-config-manager',
      excludeAccounts: new Set(
        (r.excludeAccounts as string[]).map((a, i) => {
          validateAddress(operation, `roles.excludeAccounts[${i}]`, a)
          return getAddress(a)
        }),
      ),
      ...(r.fromBlock !== undefined && { fromBlock: r.fromBlock as number }),
    }
  } else
    throw new CCTParamsInvalidError(
      operation,
      'roles',
      'must be { grants } or { copyFrom, excludeAccounts }',
    )
  if ((params as { solana?: unknown }).solana !== undefined)
    throw new CCTParamsInvalidError(operation, 'solana', 'is a Solana option: use evm on EVM')
  return {
    pool: getAddress(params.poolAddress),
    next,
    ...(params.previousPoolConfigManager !== undefined && {
      previous: getAddress(params.previousPoolConfigManager),
    }),
    roles: parsedRoles,
  }
}

/**
 * The PCM swap expansion from one state read.
 * @internal
 */
export async function expandReplacement(
  ctx: PlannerContext,
  parsed: ParsedReplacement,
): Promise<Expansion<Name>> {
  const { chain } = ctx
  const { pool, next } = parsed
  const blockTag = await latestBlock(chain)
  const specs: StepSpec<Name>[] = []
  const findings: MultiTokenPoolLaneFinding[] = []
  const { version: poolVersion } = await resolveMultiTokenPoolContract(
    chain,
    pool,
    MULTI_TOKEN_POOL_TYPES,
    blockTag,
  )
  const current = await readPoolConfigManagerAddress(chain, pool, poolVersion, blockTag)
  if (!current)
    throw new CCTParamsInvalidError(
      ctx.operation,
      'poolAddress',
      `${pool} has no PoolConfigManager`,
    )
  const swapped = current === next
  if (!swapped && parsed.previous !== undefined && parsed.previous !== current)
    throw new CCTParamsInvalidError(
      ctx.operation,
      'previousPoolConfigManager',
      `the pool still calls ${current}: previousPoolConfigManager is only for calls after the switch landed`,
    )
  if (swapped && parsed.previous === next)
    throw new CCTParamsInvalidError(
      ctx.operation,
      'previousPoolConfigManager',
      'is the new PoolConfigManager',
    )
  // remembered for the rest of this call: a signed run expands again after its own switch landed
  if (!swapped) parsed.previous = current
  const old = parsed.previous
  const { version: nextVersion } = await resolveMultiTokenPoolContract(
    chain,
    next,
    [POOL_CONFIG_MANAGER_TYPE],
    blockTag,
  ).catch((cause: unknown) => {
    throw new CCTParamsInvalidError(
      ctx.operation,
      'newPoolConfigManager',
      `${next} is not a PoolConfigManager`,
      {
        cause: cause instanceof Error ? cause : undefined,
      },
    )
  })
  const nextStatic = await readPoolConfigManagerStaticConfig(chain, next, nextVersion, { blockTag })
  const nextStores = policyStoresOf(nextStatic).map(([type, a]) => [type, getAddress(a)] as const)
  const oldRead =
    old === undefined
      ? undefined
      : await (async () => {
          const { version } = await resolveMultiTokenPoolContract(
            chain,
            old,
            [POOL_CONFIG_MANAGER_TYPE],
            blockTag,
          )
          const read = await readMultiTokenPoolRecordState(chain, old, version, { blockTag })
          return {
            version,
            ...read,
            stores: policyStoresOf(read.staticConfig).map(
              ([type, a]) => [type, getAddress(a)] as const,
            ),
          }
        })()
  const inputsOf = {
    poolAddress: pool,
    newPoolConfigManager: next,
    oldPoolConfigManager: old ?? null,
  }

  // a new PCM over other stores starts with none of the configuration: refused while the pool
  // serves lanes through the old one (the swap op refuses it too; the plan says so up front)
  if (!swapped && oldRead) {
    const sameStores = oldRead.stores.every(
      ([t, a]) => nextStores.find(([u]) => u === t)?.[1] === a,
    )
    if (!sameStores) {
      const served = await multiTokenPoolLanesServedBy(chain, {
        poolConfigManager: current,
        version: oldRead.version,
        state: oldRead.state,
        tokenAdminRegistry: getAddress(oldRead.staticConfig.tokenAdminRegistry),
        pool,
        blockTag,
      })
      if (served.length)
        throw new CCTParamsInvalidError(
          ctx.operation,
          'newPoolConfigManager',
          `${next} uses other policy stores, so none of the ${served.length} lane(s) the pool serves through ${current} would exist: move the configuration first, or keep the stores`,
        )
    }
  }

  // ── 1. each store of the new PCM authorizes it ──
  const authorizeIds: string[] = []
  for (const [type, store] of nextStores) {
    const callers = await readAllAuthorizedCallers(chain, store, { blockTag })
    if (callers.map((c) => getAddress(c)).includes(next)) continue
    const id = stepId(ctx, 'updatePolicyStoreAuthorizedCallers', 'add', store)
    authorizeIds.push(id)
    const { owner } = await readOwnership(chain, store, blockTag)
    const inputs = { policyStore: store, addedCallers: [next] }
    specs.push(
      specOf(
        ctx,
        {
          id,
          name: 'authorizeNewPoolConfigManager',
          operation: 'updatePolicyStoreAuthorizedCallers',
          summary: `authorize ${next} on its ${type} ${store}`,
          inputs: { ...inputs, ...inputsOf },
          writeSet: [`store:${store}:callers`],
          guardReads: [],
          signer: { kind: 'contract-owner', on: store, address: owner },
        },
        { run: bindOp(chain, OPS.callers, inputs) },
      ),
    )
  }

  // ── 2. the listed roles on the new PCM (nothing carries over by itself) ──
  let grants: Grant[]
  if ('grants' in parsed.roles) grants = parsed.roles.grants
  else {
    if (!oldRead)
      throw new CCTParamsInvalidError(
        ctx.operation,
        'previousPoolConfigManager',
        'a copy of the old holders needs the replaced PoolConfigManager: pass it after the switch landed',
      )
    const { holders, complete } = await OPS.holders.query(chain, {
      poolConfigManager: old!,
      ...(parsed.roles.fromBlock !== undefined && { fromBlock: parsed.roles.fromBlock }),
    })
    if (!complete)
      throw new CCTParamsInvalidError(
        ctx.operation,
        'roles.copyFrom',
        `the role scan of ${old} is not complete, so a copy could miss or keep a holder: pass roles.fromBlock (its deployment block), or list roles.grants`,
      )
    const exclude = parsed.roles.excludeAccounts
    grants = POOL_CONFIG_MANAGER_ROLES.filter((r) => r !== 'DEFAULT_ADMIN_ROLE').flatMap((role) =>
      holders[role]
        .map((a) => getAddress(a))
        .filter((a) => !exclude.has(a))
        .map((account) => ({ role: role as PoolConfigManagerGrantableRole, account })),
    )
  }
  const nextPcm = poolConfigManagerContract(chain, next, nextVersion)
  const grantIds: string[] = []
  for (const g of grants) {
    if ((await readPoolConfigManagerRolesHeld(nextPcm, g.account, [g.role], blockTag)).length)
      continue
    const id = stepId(ctx, 'grantMultiTokenPoolRole', g.role, g.account)
    grantIds.push(id)
    const inputs = { poolConfigManager: next, role: g.role, account: g.account }
    specs.push(
      specOf(
        ctx,
        {
          id,
          name: 'grantNewPoolConfigManagerRoles',
          operation: 'grantMultiTokenPoolRole',
          summary: `grant ${g.role} on ${next} to ${g.account}${'copyFrom' in parsed.roles ? ` (held on ${old})` : ''}`,
          inputs: { ...inputs, ...inputsOf },
          writeSet: [`pcm:${next}:role:${g.role}:${g.account}`],
          guardReads: [],
          signer: { kind: 'pcm-role', on: next, anyOf: ['DEFAULT_ADMIN_ROLE'] },
        },
        { run: bindOp(chain, OPS.grant, inputs as never) },
      ),
    )
  }

  // ── 3. the switch ──
  const swapId = stepId(ctx, 'setPoolConfigManager', next)
  if (!swapped) {
    const { owner } = await readOwnership(chain, pool, blockTag)
    const inputs = {
      poolAddress: pool,
      poolConfigManager: next,
      ...(ctx.getChain && { getChain: ctx.getChain }),
    }
    specs.push(
      specOf(
        ctx,
        {
          id: swapId,
          name: 'setPoolConfigManager',
          operation: 'setPoolConfigManager',
          dependsOn: [...authorizeIds, ...grantIds],
          summary: `point ${pool} at ${next} (from ${current})`,
          inputs: { ...inputsOf },
          writeSet: [`pool:${pool}:pcm`],
          guardReads: nextStores.map(([, s]) => `store:${s}:callers`),
          signer: { kind: 'pool-owner', on: pool, address: owner },
        },
        { run: bindOp(chain, OPS.swap, inputs) },
      ),
    )
  }

  // ── 4. no other pool still calls the old PCM ──
  const awaitId = stepId(ctx, 'await', 'otherPools', old ?? 'unknown')
  if (old === undefined) {
    return {
      specs,
      blockedBy: {
        reason: `${pool} already calls ${next}: pass the replaced PoolConfigManager as previousPoolConfigManager to wait for its other pools and de-authorize it on its stores`,
      },
      findings,
      observedAt: BigInt(blockTag),
    }
  }
  specs.push(
    specOf(
      ctx,
      {
        id: awaitId,
        name: 'awaitOtherPools',
        operation: 'await',
        dependsOn: [swapId],
        summary: `wait until no other pool the registry names calls ${old}`,
        inputs: { ...inputsOf },
        writeSet: [],
        guardReads: [`pcm:${old}:pools`],
        signer: { kind: 'anyone' },
      },
      {
        evaluate: async (): Promise<MultiTokenPoolPlanBlock | null> => {
          const { serving } = await readPoolsServingPoolConfigManager(chain, {
            poolConfigManager: old,
            version: oldRead!.version,
            tokenAdminRegistry: getAddress(oldRead!.staticConfig.tokenAdminRegistry),
            tokens: oldRead!.state.tokens.map((t) => t.tokenAddress),
            targetPool: pool,
            blockTag,
          })
          return serving.length
            ? {
                reason: `${serving.join(', ')} still call ${old}: switch them too (each pool owner), then retry; its stores keep authorizing it until then`,
              }
            : null
        },
      },
    ),
  )

  // ── 5. the old PCM leaves each of its stores that still authorizes it ──
  for (const [type, store] of oldRead!.stores) {
    const callers = (await readAllAuthorizedCallers(chain, store, { blockTag })).map((c) =>
      getAddress(c),
    )
    if (!callers.includes(old)) continue
    const { owner } = await readOwnership(chain, store, blockTag)
    const inputs = { policyStore: store, removedCallers: [old] }
    specs.push(
      specOf(
        ctx,
        {
          id: stepId(ctx, 'updatePolicyStoreAuthorizedCallers', 'remove', store),
          name: 'removeOldPoolConfigManagerFromStores',
          operation: 'updatePolicyStoreAuthorizedCallers',
          dependsOn: [swapId, awaitId],
          summary: `remove ${old} from its ${type} ${store} (F4: it would keep write access)`,
          inputs: { ...inputs, ...inputsOf },
          writeSet: [`store:${store}:callers`],
          guardReads: [`pcm:${old}:pools`],
          signer: { kind: 'contract-owner', on: store, address: owner },
        },
        { run: bindOp(chain, OPS.callers, inputs) },
      ),
    )
  }
  return { specs, findings, observedAt: BigInt(blockTag) }
}
