import type { SolanaChain } from '../../../../solana/index.ts'
import { SolanaQuery } from '../../query.ts'
import { groupExt2i, legacyRolesOf, poolGroupChainCapacity, poolGroupPdas } from '../accounts.ts'
import { decodeParity, decodeSections, keyOrNull, toBigInt } from '../decode.ts'
import { isFencedGroup } from '../fence.ts'
import { getPoolGroupProgramFeatures } from '../program.ts'
import {
  decodeAdminRules,
  decodeLegacyRoles,
  decodeRoleTable,
  inlineRoleHolders,
  isMigrated,
  parsePoolGroupRole,
} from '../roles.ts'
import type {
  GetPoolGroupParams,
  GetPoolGroupResult,
  GetPoolGroupRoleHoldersParams,
  GetPoolGroupRoleHoldersResult,
  PoolGroupRole,
} from '../types.ts'
import {
  type ParsedPoolGroupRef,
  parsePoolGroupRef,
  readPoolGroup,
  withAllRoleGrants,
} from './common.ts'
import { registryView } from './token-membership.ts'

/** Decodes a pool group's `Group` account. */
export class GetPoolGroup extends SolanaQuery<
  GetPoolGroupParams,
  GetPoolGroupResult,
  ParsedPoolGroupRef
> {
  readonly name = 'getPoolGroup'

  /** @throws {@link CCTParamsInvalidError} if the ref is invalid */
  protected prepare(params: GetPoolGroupParams) {
    return parsePoolGroupRef(this.name, params)
  }

  /**
   * Decodes the `Group` at the cluster clock (a superset of `observe_group`, with the delay and
   * default SECURITY in force), its registry in the same paged read, and probes the program's
   * features.
   */
  protected async read(chain: SolanaChain, ref: ParsedPoolGroupRef): Promise<GetPoolGroupResult> {
    const registryAddress = poolGroupPdas.groupRegistry(ref.program, ref.group)
    const {
      group,
      now,
      account,
      extras: [registryAccount],
    } = await readPoolGroup(this.name, chain, ref, [registryAddress])
    const pendingAt = toBigInt(group.pendingMinCcvActivationDelayAt)
    // as `min_ccv_activation_delay_at`: a pending (lower) delay whose time has come is in force
    const applied = pendingAt !== 0n && now >= pendingAt
    const pendingDelay = toBigInt(group.pendingMinCcvActivationDelay)
    return {
      poolGroupAddress: ref.group.toBase58(),
      poolGroupId: group.groupId.toBase58(),
      poolProgramAddress: ref.program.toBase58(),
      owner: group.owner.toBase58(),
      proposedOwner: keyOrNull(group.proposedOwner),
      version: group.version,
      parity: decodeParity(group.parity),
      roles: decodeRoleTable(
        await withAllRoleGrants(this.name, chain, ref.program, ref.group, group),
      ),
      legacyRoles: isMigrated(group) ? null : decodeLegacyRoles(legacyRolesOf(group)),
      admin: decodeAdminRules(group.admin, now),
      maxBpsFee: group.maxBpsFee,
      openMembership: group.openMembership,
      paused: group.paused,
      minCCVActivationDelay: applied ? pendingDelay : toBigInt(group.minCcvActivationDelay),
      pendingMinCCVActivationDelay:
        pendingAt === 0n || applied ? null : { delay: pendingDelay, appliesAt: pendingAt },
      defaultPolicy: decodeSections(group.defaultPolicy, now),
      ccvEpochCounter: toBigInt(group.ccvEpochCounter),
      nextPolicyId: group.nextPolicyId,
      securityGeneration: group.securityGeneration,
      hookLookupTable: keyOrNull(group.hookLookupTable),
      remoteChainSelectors: group.chainSelectors.map(toBigInt),
      chainCount: group.chainSelectors.length,
      // versions 1 and 2 are never grown (`migrate_group` writes version 3 at 24-chain room)
      chainCapacity:
        group.version === 3 ? poolGroupChainCapacity('group', account.data.length) : 24,
      fenced: isFencedGroup(group),
      registry: registryView(registryAccount, registryAddress, ref.program),
      features: await getPoolGroupProgramFeatures(chain, ref.program, { groupExists: true }),
    }
  }
}

/** A role's holders, inline and through 2i grants (`observe_group_role_holders`, from accounts). */
export class GetPoolGroupRoleHolders extends SolanaQuery<
  GetPoolGroupRoleHoldersParams,
  GetPoolGroupRoleHoldersResult,
  { ref: ParsedPoolGroupRef; role: PoolGroupRole }
> {
  readonly name = 'getPoolGroupRoleHolders'

  /** @throws {@link CCTParamsInvalidError} if a param is invalid */
  protected prepare(params: GetPoolGroupRoleHoldersParams) {
    return {
      ref: parsePoolGroupRef(this.name, params),
      role: parsePoolGroupRole(this.name, 'role', params.role),
    }
  }

  /** The group and, when it has grants, every grant (`getProgramAccounts`). */
  protected async read(
    chain: SolanaChain,
    { ref, role }: { ref: ParsedPoolGroupRef; role: PoolGroupRole },
  ): Promise<GetPoolGroupRoleHoldersResult> {
    const { group } = await readPoolGroup(this.name, chain, ref)
    const all = await withAllRoleGrants(this.name, chain, ref.program, ref.group, group)
    const holders = decodeRoleTable(all)[role]
    const inlineCount = inlineRoleHolders(group, role).length
    return {
      holders,
      inlineCount,
      grantHolders: holders.length - inlineCount,
      // every grant listed: the scan saw as many as the group counts
      complete: all.grants.size >= groupExt2i(group).roleGrantCount,
    }
  }
}
