/**
 * Pool-group lifecycle, roles and the owner's admin rules (S3a, S7): `create_group` (with
 * `grant_role` and `add_group_chain`), `grant_role`, `revoke_role`, `renounce_role`,
 * `migrate_group`, `set_group_fee_recipient`, `set_group_settings`, and the OpenZeppelin
 * `AccessControlDefaultAdminRules` lifecycle of the owner: `transfer_group_ownership`,
 * `accept_group_ownership`, `cancel_group_ownership_transfer`, `change_group_admin_delay`,
 * `renounce_group_ownership`. Program of record: chainlink-ccip-solana 61671e4 (2g),
 * `burnmint-token-pool/src/instructions/groups/lifecycle.rs` and `chains.rs`.
 *
 * Every op pre-flights `authority` against the decoded group with the program's gate (roles.ts):
 * the owner of a migrated group for grants, settings and the owner lifecycle; the holder for a
 * renounce; `FEE_COLLECTOR_ROLE` for the fee recipient; the proposed owner, after the delay, for
 * accept; anyone for create and migrate. Then it runs the shared write guard on the exact
 * instructions and seals a snapshot whose re-check re-reads the group.
 *
 * @packageDocumentation
 */

import { Buffer } from 'buffer'

import { BN, BorshAccountsCoder } from '@coral-xyz/anchor'
import {
  type AccountMeta,
  type TransactionInstruction,
  AddressLookupTableProgram,
  Keypair,
  PublicKey,
  SYSVAR_CLOCK_PUBKEY,
  SystemProgram,
} from '@solana/web3.js'

import { CCIPWalletInvalidError } from '../../../../errors/index.ts'
import type { SolanaChain } from '../../../../solana/index.ts'
import { isWallet } from '../../../../solana/types.ts'
import { getMultipleAccountsInfoPaged } from '../../../../solana/utils.ts'
import { CCTOperationUnsupportedError, CCTParamsInvalidError } from '../../../errors.ts'
import type { SolanaExecuteParams, SolanaGenerateParams } from '../../operation.ts'
import {
  parsePublicKey,
  validateBigInt,
  validateInteger,
  validateUniqueChainSelectors,
} from '../../validate.ts'
import {
  MAX_POOL_GROUP_CHAINS,
  groupExt2i,
  legacyRolesOf,
  poolGroupPdas,
  poolGroupsCoder,
} from '../accounts.ts'
import { keyOrNull, toBigInt } from '../decode.ts'
import { flagWriterMetas, isFencedGroup } from '../fence.ts'
import { clockUnixTimestamp } from '../lane.ts'
import { type PoolGroupPackItem, firstTransactionItemCount } from '../packer.ts'
import {
  type PoolGroupProgramStage,
  createPoolGroupProgram,
  getPoolGroupProgramFeatures,
  stageAtLeast,
  withWritableKey,
} from '../program.ts'
import { type PoolGroupRoleGrant, readRoleGrants, roleWriteGrantAccounts } from '../role-grants.ts'
import {
  MAX_ROLE_HOLDERS,
  decodeAdminRules,
  decodeLegacyRoles,
  decodeRoleTable,
  holdsRole,
  idlGroupRole,
  inlineRoleHolders,
  isMigrated,
  isParityGroup,
  migratedRoles,
  parsePoolGroupRole,
  passesGate,
  policyClasses,
  requireGate,
  roleBit,
  roleOfIdl,
  schedulePassed,
} from '../roles.ts'
import {
  type PoolGroupRole,
  type PoolGroupRoles,
  POOL_GROUP_POLICY_CLASSES,
  POOL_GROUP_ROLES,
} from '../types.ts'
import {
  type ParsedPoolGroupWrite,
  type PoolGroupWritePlan,
  type StagedPoolGroupWrite,
  PoolGroupWriteOperation,
  parseWriteBase,
} from '../write-operation.ts'
import type {
  AcceptPoolGroupOwnershipParams,
  CancelPoolGroupOwnershipTransferParams,
  ChangePoolGroupAdminDelayParams,
  ChangePoolGroupAdminDelayResult,
  CreatePoolGroupParams,
  CreatePoolGroupResult,
  GrantPoolGroupRoleParams,
  MigratePoolGroupParams,
  MigratePoolGroupResult,
  PoolGroupExecuteResult,
  PoolGroupFollowUp,
  PoolGroupGuardOptions,
  PoolGroupMigrationRunbookParams,
  PoolGroupMigrationRunbookResult,
  RenouncePoolGroupOwnershipParams,
  RenouncePoolGroupRoleParams,
  RollbackPoolGroupAdminDelayParams,
  SetPoolGroupFeeRecipientParams,
  SetPoolGroupSettingsParams,
  TransferPoolGroupOwnershipParams,
  TransferPoolGroupOwnershipResult,
} from '../write-types.ts'
import {
  type ParsedPoolGroupRef,
  decodeOwned,
  orThrow,
  parsePoolGroupProgram,
  parsePoolGroupRef,
  readPoolGroup,
  validateSelector,
  withAllRoleGrants,
} from './common.ts'
import { parityMigrationFollowUps } from './migration.ts'
import {
  type ParsedGroupWrite,
  bigField,
  chainRecordMetas,
  decodeOne,
  eventAccounts,
  field,
  keyField,
  minCCVActivationDelayOf,
  parseGroupWrite,
  proposalBase,
  requireOwner,
} from './write-common.ts'

/** The `set_group_settings` instruction discriminator. */
const SET_GROUP_SETTINGS = Buffer.from(
  poolGroupsCoder.instruction.encode('setGroupSettings', {
    params: {
      maxBpsFee: 0,
      openMembership: false,
      minCcvActivationDelay: null,
      hookLookupTable: null,
    },
  }),
).subarray(0, 8)

/** `MAX_TOKEN_TRANSFER_FEE_BPS`. */
const MAX_FEE_BPS = 10_000

/**
 * The group fee-cap rules of a stage (2i P-G a19, EVM `FPS.sol:649-652`): on 2i every new cap is
 * below 10,000 bps, on create and on any change, raised or lowered, and any change passes every
 * chain record (the program rewrites each record's mirror; `IncompleteGroupChainSet` otherwise); a
 * cap kept as is checks nothing (a 10,000 stored before 2i stays, acting as 9,999). On 2h the cap
 * can only be lowered (`MaxBpsFeeCanOnlyDecrease`) and only a lowering passes the records.
 *
 * @param current - The stored cap; `undefined` on create.
 * @param next - The requested cap.
 * @returns Whether the write passes every chain record.
 * @throws {@link CCTParamsInvalidError} (param `maxBpsFee`) on a cap the stage refuses
 * @internal
 */
export function groupFeeCapWrite(
  operation: string,
  stage: PoolGroupProgramStage,
  current: number | undefined,
  next: number,
): { passRecords: boolean } {
  if (current === next) return { passRecords: false }
  if (stageAtLeast(stage, '2i')) {
    if (next >= MAX_FEE_BPS)
      throw new CCTParamsInvalidError(
        operation,
        'maxBpsFee',
        `a pool group fee cap is below ${MAX_FEE_BPS} bps (InvalidTokenTransferFeeBps): pass at most ${MAX_FEE_BPS - 1}`,
      )
    return { passRecords: current !== undefined }
  }
  if (current !== undefined && next > current)
    throw new CCTParamsInvalidError(
      operation,
      'maxBpsFee',
      `the fee cap can only be lowered on this 2h program: it is ${current} bps (MaxBpsFeeCanOnlyDecrease); a 2i program raises it`,
    )
  return { passRecords: current !== undefined && next < current }
}
/**
 * b2 W2 pre-check: refuses a lowered cap while a group chain record charges more
 * (`BpsFeeAboveGroupMax`), as the unfenced program does; a fenced group's program would accept it
 * and fail those records' transfers closed.
 * @throws {@link CCTParamsInvalidError} naming the chains
 * @internal
 */
export async function requireRecordsUnderCap(
  operation: string,
  chain: SolanaChain,
  program: PublicKey,
  records: readonly AccountMeta[],
  cap: number,
): Promise<void> {
  const infos = await getMultipleAccountsInfoPaged(
    chain.connection,
    records.map((r) => r.pubkey),
  )
  const over: string[] = []
  infos.forEach((info, i) => {
    if (!info) return
    const record = decodeOwned('groupChainPolicy', info, records[i]!.pubkey, program)
    const { finalityBpsFee, fastFinalityBpsFee } = record.policy.fee.tokenTransferFeeConfig
    const bps = Math.max(finalityBpsFee, fastFinalityBpsFee)
    if (bps > cap) over.push(`${toBigInt(record.remoteChainSelector)} (${bps} bps)`)
  })
  if (over.length)
    throw new CCTParamsInvalidError(
      operation,
      'maxBpsFee',
      `chain records charge above ${cap} bps: ${over.join(', ')} (BpsFeeAboveGroupMax). On a fenced pool group the program would accept the cap and fail those chains' transfers closed: lower their fees first`,
    )
}
/** `DEFAULT_GROUP_MAX_BPS_FEE` (`groups.rs:37`). */
const DEFAULT_MAX_BPS_FEE = 1_000
/** `MAX_MIN_CCV_ACTIVATION_DELAY` (burnmint `state.rs:536`): 30 days. */
const MAX_MIN_CCV_ACTIVATION_DELAY = 30n * 24n * 60n * 60n
/** The default notice of a CCV change: 1 day. */
const DEFAULT_MIN_CCV_ACTIVATION_DELAY = 86_400n
/** `ADMIN_DELAY_INCREASE_WAIT` (groups.rs): 5 days. */
const ADMIN_DELAY_INCREASE_WAIT = 5n * 24n * 60n * 60n
/** `i64::MAX`: the delay must keep every later schedule in range. */
const I64_MAX = (1n << 63n) - 1n
/** `Allowlist` account discriminator. */
const ALLOWLIST_DISCRIMINATOR = BorshAccountsCoder.accountDiscriminator('Allowlist')
/** The SECURITY class bit (`PolicyClass::bit`). */
const SECURITY_BIT = 8
/** Grants that go in the first transaction with `create_group`; the rest follow it. */
const FIRST_ITEM_GRANTS = 4

/** The 2f grants D1 keeps only so nobody loses a sliver of power: revocable after migrating. */
const MIGRATION_ONLY_GRANTS = [
  ['policyAdmin', 'TOKEN_MANAGER_ROLE', 'removing members (close_group_members)'],
  ['policyAdmin', 'PAUSER_ROLE', "setting a chain's driven-lane pause (set_group_chain_lanes)"],
  ['connectionAdmin', 'PAUSER_ROLE', 'the same driven-lane pause'],
] as const

/**
 * Parses role grants: known role names, each a list of at most 4 distinct keys.
 * @throws {@link CCTParamsInvalidError} if a role or key is invalid, or a role has too many holders
 */
function parseGrants(
  operation: string,
  param: string,
  value: unknown,
): Partial<Record<PoolGroupRole, PublicKey[]>> {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    throw new CCTParamsInvalidError(operation, param, 'must be an object of role → holders')
  const out: Partial<Record<PoolGroupRole, PublicKey[]>> = {}
  for (const [name, holders] of Object.entries(value)) {
    const role = parsePoolGroupRole(operation, `${param}.${name}`, name)
    if (holders === undefined) continue
    if (!Array.isArray(holders) || holders.length > MAX_ROLE_HOLDERS)
      throw new CCTParamsInvalidError(
        operation,
        `${param}.${name}`,
        `must be an array of at most ${MAX_ROLE_HOLDERS} holders (MAX_ROLE_HOLDERS)`,
      )
    const keys = holders.map((h: unknown, i) =>
      parsePublicKey(operation, `${param}.${name}[${i}]`, h),
    )
    if (new Set(keys.map((k) => k.toBase58())).size !== keys.length)
      throw new CCTParamsInvalidError(operation, `${param}.${name}`, 'must not repeat a holder')
    if (keys.some((k) => k.equals(PublicKey.default)))
      throw new CCTParamsInvalidError(
        operation,
        `${param}.${name}`,
        'must not hold the default key',
      )
    out[role] = keys
  }
  return out
}

/** Every (role, holder) pair of grants, in role index order. */
const grantPairs = (grants: Partial<Record<PoolGroupRole, PublicKey[]>>) =>
  POOL_GROUP_ROLES.flatMap((role) => (grants[role] ?? []).map((account) => ({ role, account })))

/** Validates a CCV notice in seconds (`number` or `bigint`). */
function parseDelay(operation: string, value: unknown): bigint {
  const v = typeof value === 'number' && Number.isInteger(value) ? BigInt(value) : value
  validateBigInt(operation, 'minCCVActivationDelay', v, 0n, MAX_MIN_CCV_ACTIVATION_DELAY)
  return v
}

/** The owner-signed single item of a write. */
const ownerItem = (ix: TransactionInstruction, authority: PublicKey): PoolGroupPackItem => ({
  tokenAddresses: [],
  instructions: [ix],
  signerRoles: { [authority.toBase58()]: 'pool-group-owner' },
})

/** The role-holder-signed single item of a write. */
const roleItem = (ix: TransactionInstruction, authority: PublicKey): PoolGroupPackItem => ({
  tokenAddresses: [],
  instructions: [ix],
  signerRoles: { [authority.toBase58()]: 'pool-group-role' },
})

/** The admin rules and owner fields a lifecycle snapshot seals (re-read on the re-check). */
const adminExpected = (group: Awaited<ReturnType<typeof readPoolGroup>>['group'], now: bigint) => ({
  'group.version': group.version,
  'group.owner': group.owner.toBase58(),
  'group.proposedOwner': keyOrNull(group.proposedOwner),
  'group.admin': decodeAdminRules(group.admin, now),
})

// ─── create ──────────────────────────────────────────────────────────────────────────────────

type ParsedCreate = ParsedPoolGroupWrite & {
  /** A proposal's group (its first account), when it only adds chains. */
  group?: PublicKey
  groupId: PublicKey
  callerChoseId: boolean
  maxBpsFee: number
  openMembership: boolean
  minCCVActivationDelay: bigint
  /** The group's RATE_LIMIT decimals (2h `create_group`); `undefined` = not passed. */
  rateLimitDecimals?: number
  grants: Partial<Record<PoolGroupRole, PublicKey[]>>
  chains: bigint[]
  /** What the caller passed explicitly: on a resume only these are compared and written. */
  requested: {
    maxBpsFee?: number
    openMembership?: boolean
    minCCVActivationDelay?: bigint
  }
}

/** Creates a pool group, with role grants and chains. */
export class CreatePoolGroup extends PoolGroupWriteOperation<
  CreatePoolGroupParams,
  ParsedCreate,
  CreatePoolGroupResult
> {
  readonly name = 'createPoolGroup'

  /** @throws {@link CCTParamsInvalidError} if a param is invalid */
  protected override prepare(params: SolanaGenerateParams<CreatePoolGroupParams>): ParsedCreate {
    const program = parsePoolGroupProgram(this.name, params)
    const base = parseWriteBase(this.name, program, params)
    const maxBpsFee = params.maxBpsFee ?? DEFAULT_MAX_BPS_FEE
    validateInteger(this.name, 'maxBpsFee', maxBpsFee, 0, MAX_FEE_BPS)
    if (params.openMembership !== undefined && typeof params.openMembership !== 'boolean')
      throw new CCTParamsInvalidError(this.name, 'openMembership', 'must be a boolean')
    if (params.rateLimitDecimals !== undefined)
      validateInteger(this.name, 'rateLimitDecimals', params.rateLimitDecimals, 0, 255)
    const grants =
      params.initialRoles === undefined
        ? {}
        : parseGrants(this.name, 'initialRoles', params.initialRoles)
    const chains = params.initialChains ?? []
    if (!Array.isArray(chains))
      throw new CCTParamsInvalidError(this.name, 'initialChains', 'must be an array')
    chains.forEach((c, i) => validateSelector(this.name, `initialChains[${i}]`, c))
    validateUniqueChainSelectors(this.name, 'initialChains', chains)
    if (chains.length > MAX_POOL_GROUP_CHAINS)
      throw new CCTParamsInvalidError(
        this.name,
        'initialChains',
        `a pool group has at most ${MAX_POOL_GROUP_CHAINS} chains`,
      )
    return {
      ...base,
      groupId:
        params.poolGroupId === undefined
          ? Keypair.generate().publicKey
          : parsePublicKey(this.name, 'poolGroupId', params.poolGroupId),
      callerChoseId: params.poolGroupId !== undefined,
      maxBpsFee,
      openMembership: params.openMembership ?? false,
      minCCVActivationDelay:
        params.minCCVActivationDelay === undefined
          ? DEFAULT_MIN_CCV_ACTIVATION_DELAY
          : parseDelay(this.name, params.minCCVActivationDelay),
      ...(params.rateLimitDecimals !== undefined && {
        rateLimitDecimals: params.rateLimitDecimals,
      }),
      grants,
      chains,
      requested: {
        ...(params.maxBpsFee !== undefined && { maxBpsFee }),
        ...(params.openMembership !== undefined && { openMembership: params.openMembership }),
        ...(params.minCCVActivationDelay !== undefined && {
          minCCVActivationDelay: parseDelay(this.name, params.minCCVActivationDelay),
        }),
      },
    }
  }

  /**
   * A new group: `create_group` with the first grants as the first item (atomic, so the squatting
   * guard holds), then the other grants, then one `add_group_chain` per chain. An existing group the
   * authority owns (an earlier run's first transaction landed): a resume, with `set_group_settings`
   * for what differs from the request first, the grants not held yet, then the missing chains.
   * Anyone else's: refused.
   * @throws {@link CCTParamsInvalidError} if someone else owns a group at the id, a resume asks for a
   *   higher fee cap, a role would exceed 4 holders, or chains are asked for and `authority` would
   *   hold neither `CONFIG_ROLE` nor `POLICY_ROLE` (nor all six type roles)
   * @throws {@link CCTOperationUnsupportedError} if the program has no pool groups, or no role table
   */
  protected async plan(
    chain: SolanaChain,
    parsed: StagedPoolGroupWrite<ParsedCreate>,
  ): Promise<PoolGroupWritePlan<CreatePoolGroupResult>> {
    const { program, authority, groupId } = parsed
    const group = parsed.group ?? poolGroupPdas.group(program, groupId)
    const client = createPoolGroupProgram(chain, program, parsed.payer)
    const [existing, clock] = await getMultipleAccountsInfoPaged(chain.connection, [
      group,
      SYSVAR_CLOCK_PUBKEY,
    ])
    const decoded = existing ? decodeOwned('group', existing, group, program) : null
    const extra = {
      poolGroupAddress: group.toBase58(),
      poolGroupId: (decoded?.groupId ?? groupId).toBase58(),
      resumed: !!decoded,
    }
    if (decoded && !decoded.owner.equals(authority))
      throw new CCTParamsInvalidError(
        this.name,
        'poolGroupId',
        `a pool group at ${group.toBase58()} already exists and is owned by ${decoded.owner.toBase58()}: a known id can be front-run, so leave poolGroupId unset (a fresh random id)`,
      )
    if (decoded && !isMigrated(decoded))
      requireGate(this.name, decoded, authority, { kind: 'owner' }, 'grant_role')
    if (!decoded) {
      const features = await getPoolGroupProgramFeatures(chain, program)
      for (const feature of ['groups', 'roles'] as const)
        if (!features.includes(feature))
          throw new CCTOperationUnsupportedError(this.name, 'missing', {
            context: { poolProgram: program.toBase58(), feature },
          })
      if (parsed.callerChoseId)
        chain.logger.warn(
          `${this.name}: poolGroupId ${groupId.toBase58()} was chosen by the caller; anyone who sees it can create the group first (the op then refuses). Leave it unset for a fresh random id`,
        )
    }
    const have = new Set((decoded?.chainSelectors ?? []).map((s) => toBigInt(s)))
    const missing = parsed.chains.filter((c) => !have.has(c))
    if (decoded && have.size + missing.length > MAX_POOL_GROUP_CHAINS)
      throw new CCTParamsInvalidError(
        this.name,
        'initialChains',
        `the pool group already has ${have.size} chains; ${missing.length} more exceed ${MAX_POOL_GROUP_CHAINS}`,
      )
    // the role table after the grants: chains need CONFIG, POLICY or all six type roles
    const before = decoded
      ? decodeRoleTable(decoded)
      : decodeRoleTable({ version: 2, roles: { sets: [] } })
    const grants = grantPairs(parsed.grants).filter(
      (g) => !before[g.role].includes(g.account.toBase58()),
    )
    for (const role of POOL_GROUP_ROLES) {
      const count = before[role].length + grants.filter((g) => g.role === role).length
      if (count > MAX_ROLE_HOLDERS)
        throw new CCTParamsInvalidError(
          this.name,
          `initialRoles.${role}`,
          `would hold ${count} holders, above ${MAX_ROLE_HOLDERS} (TooManyRoleHolders): revoke one first`,
        )
    }
    const after = { version: 2, owner: authority, roles: tableOf(before, grants) }
    if (missing.length && !passesGate(after, authority, policyClasses(POOL_GROUP_POLICY_CLASSES)))
      throw new CCTParamsInvalidError(
        this.name,
        'initialRoles',
        `adding chains (add_group_chain) needs CONFIG_ROLE, POLICY_ROLE or all six type roles, and a new group's owner holds no role: pass initialRoles: { CONFIG_ROLE: ['${authority.toBase58()}'] } (or POLICY_ROLE), or add the chains later with a role holder`,
      )
    const grantIx = (g: { role: PoolGroupRole; account: PublicKey }) =>
      client.methods
        .grantRole({ role: idlGroupRole(g.role), account: g.account })
        .accountsStrict({ group, authority, ...eventAccounts(program) })
        .instruction()
    const signerRoles = { [authority.toBase58()]: 'pool-group-owner' } as const
    const items: PoolGroupPackItem[] = []
    let expected: Record<string, unknown> = { 'group.exists': false }
    let judged = false
    let laterGrants = grants
    if (!decoded) {
      groupFeeCapWrite(this.name, parsed.programStage, undefined, parsed.maxBpsFee)
      if (parsed.rateLimitDecimals === undefined)
        throw new CCTParamsInvalidError(
          this.name,
          'rateLimitDecimals',
          "a new pool group needs the decimals its RATE_LIMIT records count in (create_group, 2h): pass the members' mint decimals",
        )
      const create = await client.methods
        .createGroup({
          groupId,
          maxBpsFee: parsed.maxBpsFee,
          openMembership: parsed.openMembership,
          minCcvActivationDelay: new BN(parsed.minCCVActivationDelay.toString()),
          rateLimitDecimals: parsed.rateLimitDecimals,
        })
        .accountsStrict({
          group,
          authority,
          systemProgram: SystemProgram.programId,
          ...eventAccounts(program),
        })
        .instruction()
      const first = grants.slice(0, FIRST_ITEM_GRANTS)
      laterGrants = grants.slice(FIRST_ITEM_GRANTS)
      items.push({
        tokenAddresses: [],
        instructions: [create, ...(await Promise.all(first.map(grantIx)))],
        createdPdas: [group],
        signerRoles,
      })
    } else {
      // a resume: the settings the caller asked for, where the group differs
      const now = orThrow(clockUnixTimestamp(clock), SYSVAR_CLOCK_PUBKEY.toBase58())
      const { requested } = parsed
      const current = {
        maxBpsFee: decoded.maxBpsFee,
        openMembership: decoded.openMembership,
        minCCVActivationDelay: minCCVActivationDelayOf(decoded, now),
      }
      // a decrease already scheduled (an earlier run's) is satisfied: re-sending it would push its
      // time back (`set_min_ccv_activation_delay` restarts the notice)
      const pendingAt = toBigInt(decoded.pendingMinCcvActivationDelayAt)
      const pendingDelay =
        pendingAt !== 0n && now < pendingAt
          ? toBigInt(decoded.pendingMinCcvActivationDelay)
          : undefined
      const settings = {
        maxBpsFee: requested.maxBpsFee ?? current.maxBpsFee,
        openMembership: requested.openMembership ?? current.openMembership,
        minCCVActivationDelay: requested.minCCVActivationDelay,
      }
      // 2h lowers only; 2i (a19) raises too, below 10,000, with every chain record
      const { passRecords } = groupFeeCapWrite(
        this.name,
        parsed.programStage,
        current.maxBpsFee,
        settings.maxBpsFee,
      )
      const lowering = passRecords
      if (
        lowering ||
        settings.openMembership !== current.openMembership ||
        (settings.minCCVActivationDelay !== undefined &&
          settings.minCCVActivationDelay !== current.minCCVActivationDelay &&
          settings.minCCVActivationDelay !== pendingDelay)
      ) {
        items.push({
          tokenAddresses: [],
          instructions: [
            await client.methods
              .setGroupSettings({
                maxBpsFee: settings.maxBpsFee,
                openMembership: settings.openMembership,
                minCcvActivationDelay:
                  settings.minCCVActivationDelay === undefined
                    ? null
                    : new BN(settings.minCCVActivationDelay.toString()),
                hookLookupTable: null,
              })
              .accountsStrict({ group, authority, ...eventAccounts(program) })
              .remainingAccounts(
                lowering
                  ? flagWriterMetas(
                      isFencedGroup(decoded),
                      program,
                      group,
                      chainRecordMetas(program, group, decoded.chainSelectors),
                    )
                  : [],
              )
              .instruction(),
          ],
          signerRoles,
        })
        judged = lowering
      }
      expected = {
        'group.owner': decoded.owner.toBase58(),
        'group.version': decoded.version,
        'group.chainSelectors': [...have].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
        'group.maxBpsFee': current.maxBpsFee,
        'group.openMembership': current.openMembership,
        'group.minCCVActivationDelay': current.minCCVActivationDelay,
        'group.roles': before,
      }
    }
    for (const g of laterGrants)
      items.push({ tokenAddresses: [], instructions: [await grantIx(g)], signerRoles })
    // after the settings and grants: a chain added now copies the cap, and its signer holds a role
    for (const selector of missing) {
      const record = poolGroupPdas.groupChain(program, group, selector)
      items.push({
        tokenAddresses: [],
        instructions: [
          await client.methods
            .addGroupChain({ remoteChainSelector: new BN(selector.toString()) })
            .accountsStrict({
              group,
              authority,
              groupChainPolicy: record,
              systemProgram: SystemProgram.programId,
              ...eventAccounts(program),
            })
            .instruction(),
        ],
        createdPdas: [record],
        signerRoles,
      })
    }
    // a new group: what does not fit the first transaction cannot be simulated (nor land) before
    // it, so it is a resume (same id) once it has landed; the signed form runs it at once
    let deferredChains: bigint[] = []
    let deferredGrants = false
    if (!decoded) {
      const fit = await firstTransactionItemCount({
        operation: this.name,
        chain,
        payer: parsed.payer,
        items,
        ...(parsed.budget && { budget: parsed.budget }),
        ...(parsed.durableNonces && { durableNonces: parsed.durableNonces }),
      })
      const dropped = items.length - fit
      deferredChains = missing.slice(Math.max(0, missing.length - dropped))
      deferredGrants = dropped > missing.length
      items.splice(fit)
    }
    return {
      group,
      items,
      // a new group has no lanes, and chain records start with lanes off; a resume that lowers the
      // cap changes the chain records its lanes read
      judge: judged ? { failsClosedSeverity: 'error' } : null,
      // only set_group_settings changes what lanes read; judged alone (with every chain record it
      // passes, it does not fit one simulated transaction with the chains)
      judgeEach: true,
      judgeFilter: (ix) => ix.data.subarray(0, 8).equals(SET_GROUP_SETTINGS),
      expected,
      extra,
      ...((deferredChains.length || deferredGrants) && {
        // runnable as returned: the same id, roles and chains (a resume builds only what is missing)
        followUps: (): PoolGroupFollowUp[] => [
          {
            operation: 'createPoolGroup',
            reason: `grants or chain(s) did not fit the first transaction and need the group it creates: once it has landed, run createPoolGroup again with the same poolGroupId, initialRoles and initialChains (a resume builds only what is missing)`,
            inputs: {
              poolGroupId: groupId.toBase58(),
              // review r7 m-3: a vault creator with a separate fee payer resumes as itself
              ...(!authority.equals(parsed.payer) && { authority: authority.toBase58() }),
              initialChains: deferredChains.length ? deferredChains : missing,
              ...(Object.keys(parsed.grants).length && {
                initialRoles: Object.fromEntries(
                  Object.entries(parsed.grants).map(([role, holders]) => [
                    role,
                    holders.map((h) => h.toBase58()),
                  ]),
                ),
              }),
            },
          },
        ],
      }),
    }
  }

  /**
   * Signs and sends; grants and chains that did not fit the first transaction are added by
   * resuming (same id) once it has landed, until everything is there.
   */
  override async execute(
    chain: SolanaChain,
    params: SolanaExecuteParams<CreatePoolGroupParams>,
  ): Promise<PoolGroupExecuteResult & CreatePoolGroupResult> {
    const first = await super.execute(chain, params)
    const runs = [first]
    // each resume adds at least one grant or chain
    for (let i = 0; i < MAX_POOL_GROUP_CHAINS + POOL_GROUP_ROLES.length * MAX_ROLE_HOLDERS; i++) {
      if (!runs.at(-1)!.followUps?.some((f) => f.operation === this.name)) break
      runs.push(await super.execute(chain, { ...params, poolGroupId: first.poolGroupId }))
    }
    return mergeCreateRuns(this.name, runs)
  }

  /** The create, grant, settings and chain instructions of a proposal. */
  protected fromInstructions(
    ref: ParsedPoolGroupRef,
    instructions: readonly TransactionInstruction[],
    guardOptions: PoolGroupGuardOptions,
  ): ParsedCreate {
    const ixs = decodeOne(
      this.name,
      instructions,
      ['createGroup', 'grantRole', 'setGroupSettings', 'addGroupChain'],
      false,
    )
    const authority = ixs[0]!.ix.keys[1]!.pubkey
    const create = ixs.find((i) => i.name === 'createGroup')
    const settings = ixs.find((i) => i.name === 'setGroupSettings')
    const groupId = create ? keyField(this.name, create.data, 'params', 'groupId') : null
    const source = create ?? settings
    const grants: Partial<Record<PoolGroupRole, PublicKey[]>> = {}
    for (const g of ixs.filter((i) => i.name === 'grantRole')) {
      const role = roleOfIdl(field(g.data, 'params', 'role'))
      if (!role)
        throw new CCTParamsInvalidError(
          this.name,
          'transactions',
          'a grant_role names no known role',
        )
      grants[role] = [...(grants[role] ?? []), keyField(this.name, g.data, 'params', 'account')]
    }
    const delay = bigField(field(source?.data, 'params', 'minCcvActivationDelay'))
    const maxBpsFee = field(source?.data, 'params', 'maxBpsFee')
    const openMembership = field(source?.data, 'params', 'openMembership')
    const rateLimitDecimals = field(create?.data, 'params', 'rateLimitDecimals')
    return {
      payer: authority,
      authority,
      program: ref.program,
      guardOptions,
      group: ixs[0]!.ix.keys[0]!.pubkey,
      groupId: groupId ?? PublicKey.default,
      // a proposal's id is in it already: no front-running warning on the re-check
      callerChoseId: false,
      maxBpsFee: Number(maxBpsFee ?? DEFAULT_MAX_BPS_FEE),
      openMembership: openMembership === true,
      minCCVActivationDelay: delay ?? 0n,
      ...(typeof rateLimitDecimals === 'number' && { rateLimitDecimals }),
      grants,
      chains: ixs
        .filter((i) => i.name === 'addGroupChain')
        .map((i) => bigField(field(i.data, 'params', 'remoteChainSelector')) ?? 0n),
      // a resume proposal: what its settings instruction writes
      requested: settings
        ? {
            maxBpsFee: Number(maxBpsFee),
            openMembership: openMembership === true,
            ...(delay !== undefined && { minCCVActivationDelay: delay }),
          }
        : {},
    }
  }
}

/** A decoded-shaped role table: `roles` plus `grants`, for the gates. */
function tableOf(
  roles: PoolGroupRoles,
  grants: readonly { role: PoolGroupRole; account: PublicKey }[],
) {
  return {
    sets: POOL_GROUP_ROLES.map((role) => {
      const holders = [
        ...roles[role].map((h) => new PublicKey(h)),
        ...grants.filter((g) => g.role === role).map((g) => g.account),
      ]
      return { count: holders.length, holders }
    }),
  }
}

// ─── roles ───────────────────────────────────────────────────────────────────────────────────

/** `ix` with `authority` writable when it pays (a new `GroupRoleGrant`, 2i a15). */
const payingAuthority = (
  ix: TransactionInstruction,
  authority: PublicKey,
  pays: boolean,
): TransactionInstruction => (pays ? withWritableKey(ix, authority) : ix)

type ParsedRoleWrite = ParsedGroupWrite & { role: PoolGroupRole; account: PublicKey }

/** `grant_role` or `revoke_role`: the owner changes one holder of one role. */
abstract class RoleWrite extends PoolGroupWriteOperation<
  GrantPoolGroupRoleParams,
  ParsedRoleWrite
> {
  protected abstract readonly grants: boolean

  /** @throws {@link CCTParamsInvalidError} if a param is invalid */
  protected override prepare(
    params: SolanaGenerateParams<GrantPoolGroupRoleParams>,
  ): ParsedRoleWrite {
    const account = parsePublicKey(this.name, 'account', params.account)
    if (account.equals(PublicKey.default))
      throw new CCTParamsInvalidError(this.name, 'account', 'must not be the default key')
    return {
      ...parseGroupWrite(this.name, params),
      role: parsePoolGroupRole(this.name, 'role', params.role),
      account,
    }
  }

  /**
   * One `grant_role` / `revoke_role`; a write that changes nothing (already held, or not held) is
   * refused, as on EVM, and so is a fifth holder (`TooManyRoleHolders`).
   * @throws {@link CCTParamsInvalidError} if `authority` is not the owner of a migrated group, or
   *   the write changes nothing
   */
  protected async plan(
    chain: SolanaChain,
    parsed: StagedPoolGroupWrite<ParsedRoleWrite>,
  ): Promise<PoolGroupWritePlan<object>> {
    const { ref, authority, role, account } = parsed
    const { group } = await readPoolGroup(this.name, chain, ref)
    const ixName = this.grants ? 'grant_role' : 'revoke_role'
    requireOwner(this.name, group, authority, ixName)
    // the sealed holders list every grant holder too (2i a15); the inline set decides a fifth holder
    const roles = decodeRoleTable(
      await withAllRoleGrants(this.name, chain, ref.program, ref.group, group),
    )
    // 2i a15: a role held through the account's grant counts as held
    const held = holdsRole(group, account, role)
    if (held === this.grants)
      throw new CCTParamsInvalidError(
        this.name,
        'account',
        held
          ? `${account.toBase58()} already holds ${role} on the pool group; granting it again changes nothing`
          : `${account.toBase58()} does not hold ${role} on the pool group; revoking it changes nothing`,
      )
    const inlineFull = inlineRoleHolders(group, role).length >= MAX_ROLE_HOLDERS
    // a fifth holder: a 2i program keeps it in the account's GroupRoleGrant (a15, the owner pays)
    if (this.grants && inlineFull && !stageAtLeast(parsed.programStage, '2i'))
      throw new CCTParamsInvalidError(
        this.name,
        'role',
        `${role} has ${MAX_ROLE_HOLDERS} holders already (TooManyRoleHolders): revoke one first, or upgrade the pool program to 2i (holders beyond four go to grants)`,
      )
    const methods = createPoolGroupProgram(chain, ref.program, parsed.payer).methods
    const args = { role: idlGroupRole(role), account }
    const extra = await roleWriteGrantAccounts(
      chain,
      ref.program,
      ref.group,
      group,
      this.grants ? 'grant' : 'revoke',
      account,
      roleBit(role),
      inlineFull,
    )
    const ix = payingAuthority(
      await (this.grants ? methods.grantRole(args) : methods.revokeRole(args))
        .accountsStrict({ group: ref.group, authority, ...eventAccounts(ref.program) })
        .remainingAccounts(extra.accounts)
        .instruction(),
      authority,
      extra.authorityPays,
    )
    return {
      group: ref.group,
      items: [ownerItem(ix, authority)],
      // a role changes who may write, never what a lane reads
      judge: null,
      expected: {
        'group.version': group.version,
        'group.owner': group.owner.toBase58(),
        [`group.roles.${role}`]: roles[role],
      },
      extra: {},
    }
  }

  /** The role and account a proposal grants or revokes. */
  protected fromInstructions(
    ref: ParsedPoolGroupRef,
    instructions: readonly TransactionInstruction[],
    guardOptions: PoolGroupGuardOptions,
  ): ParsedRoleWrite {
    const [one] = decodeOne(this.name, instructions, [this.grants ? 'grantRole' : 'revokeRole'])
    const role = roleOfIdl(field(one!.data, 'params', 'role'))
    if (!role) throw new CCTParamsInvalidError(this.name, 'transactions', 'names no known role')
    return {
      ...proposalBase(ref, one!.ix.keys[1]!.pubkey, guardOptions),
      role,
      account: keyField(this.name, one!.data, 'params', 'account'),
    }
  }
}

/** Grants a pool group role (owner only). */
export class GrantPoolGroupRole extends RoleWrite {
  readonly name = 'grantPoolGroupRole'
  protected readonly grants = true
}

/** Revokes a pool group role (owner only). */
export class RevokePoolGroupRole extends RoleWrite {
  readonly name = 'revokePoolGroupRole'
  protected readonly grants = false
}

type ParsedRenounce = ParsedGroupWrite & { role: PoolGroupRole }

/** Gives up a pool group role `authority` holds. */
export class RenouncePoolGroupRole extends PoolGroupWriteOperation<
  RenouncePoolGroupRoleParams,
  ParsedRenounce
> {
  readonly name = 'renouncePoolGroupRole'

  /** @throws {@link CCTParamsInvalidError} if a param is invalid */
  protected override prepare(
    params: SolanaGenerateParams<RenouncePoolGroupRoleParams>,
  ): ParsedRenounce {
    return {
      ...parseGroupWrite(this.name, params),
      role: parsePoolGroupRole(this.name, 'role', params.role),
    }
  }

  /**
   * `renounce_role` by the holder.
   * @throws {@link CCTParamsInvalidError} if the group is not migrated or `authority` does not hold
   *   the role (renouncing changes nothing)
   */
  protected async plan(
    chain: SolanaChain,
    parsed: StagedPoolGroupWrite<ParsedRenounce>,
  ): Promise<PoolGroupWritePlan<object>> {
    const { ref, authority, role } = parsed
    const { group } = await readPoolGroup(this.name, chain, ref)
    requireGate(this.name, group, authority, { kind: 'role', role }, 'renounce_role')
    const all = decodeRoleTable(
      await withAllRoleGrants(this.name, chain, ref.program, ref.group, group),
    )
    if (role === 'CONFIG_ROLE' && all.CONFIG_ROLE.length === 1)
      chain.logger.warn(
        `${this.name}: ${authority.toBase58()} is the last CONFIG_ROLE holder; only the owner can grant it again`,
      )
    const extra = await roleWriteGrantAccounts(
      chain,
      ref.program,
      ref.group,
      group,
      'renounce',
      authority,
      roleBit(role),
    )
    const ix = await createPoolGroupProgram(chain, ref.program, parsed.payer)
      .methods.renounceRole({ role: idlGroupRole(role) })
      .accountsStrict({ group: ref.group, authority, ...eventAccounts(ref.program) })
      .remainingAccounts(extra.accounts)
      .instruction()
    return {
      group: ref.group,
      items: [roleItem(ix, authority)],
      judge: null,
      expected: {
        'group.version': group.version,
        [`group.roles.${role}`]: all[role],
      },
      extra: {},
    }
  }

  /** The role a proposal renounces (its signer is the holder). */
  protected fromInstructions(
    ref: ParsedPoolGroupRef,
    instructions: readonly TransactionInstruction[],
    guardOptions: PoolGroupGuardOptions,
  ): ParsedRenounce {
    const [one] = decodeOne(this.name, instructions, ['renounceRole'])
    const role = roleOfIdl(field(one!.data, 'params', 'role'))
    if (!role) throw new CCTParamsInvalidError(this.name, 'transactions', 'names no known role')
    return { ...proposalBase(ref, one!.ix.keys[1]!.pubkey, guardOptions), role }
  }
}

// ─── migration and fee recipient ─────────────────────────────────────────────────────────────

/** Migrates a 2a-2f pool group to the role table (permissionless). */
export class MigratePoolGroup extends PoolGroupWriteOperation<
  MigratePoolGroupParams,
  ParsedGroupWrite,
  MigratePoolGroupResult
> {
  readonly name = 'migratePoolGroup'

  /** @throws {@link CCTParamsInvalidError} if a param is invalid */
  protected override prepare(
    params: SolanaGenerateParams<MigratePoolGroupParams>,
  ): ParsedGroupWrite {
    return parseGroupWrite(this.name, params)
  }

  /**
   * `migrate_group` (v1/v2 → v3), paid by `payer`. `followUps`: on a version-1 group the 2g runbook
   * (grant `FEE_COLLECTOR_ROLE`, set the fee recipient, the optional revokes of the migration-only
   * grants, D1), then the 2h steps (`migratePoolGroupRecords`, `bindPoolGroupRateLimitDecimals`,
   * `migratePoolGroupLanes` per chain).
   * @throws {@link CCTParamsInvalidError} if the group is migrated already (`GroupAlreadyMigrated`)
   * @throws {@link CCTOperationUnsupportedError} if the program has no role table (pre-2g)
   */
  protected async plan(
    chain: SolanaChain,
    parsed: StagedPoolGroupWrite<ParsedGroupWrite>,
  ): Promise<PoolGroupWritePlan<MigratePoolGroupResult>> {
    const { ref, payer } = parsed
    const { group } = await readPoolGroup(this.name, chain, ref)
    if (isParityGroup(group))
      throw new CCTParamsInvalidError(
        this.name,
        'poolGroupAddress',
        `the pool group is migrated already (version ${group.version}, GroupAlreadyMigrated)`,
      )
    // 2h: a version-2 group keeps its role table and gains the parity state (v2 → v3)
    const fromV2 = isMigrated(group)
    const features = await getPoolGroupProgramFeatures(chain, ref.program, { groupExists: true })
    if (!features.includes('roles'))
      throw new CCTOperationUnsupportedError(this.name, 'missing', {
        context: { poolProgram: ref.program.toBase58(), feature: 'roles' },
      })
    const legacy = decodeLegacyRoles(legacyRolesOf(group))
    const owner = group.owner.toBase58()
    const roles = fromV2 ? decodeRoleTable(group) : migratedRoles(owner, legacy)
    const ix = await createPoolGroupProgram(chain, ref.program, payer)
      .methods.migrateGroup()
      .accountsStrict({
        group: ref.group,
        payer,
        systemProgram: SystemProgram.programId,
        ...eventAccounts(ref.program),
      })
      .instruction()
    return {
      group: ref.group,
      items: [
        { tokenAddresses: [], instructions: [ix], signerRoles: { [payer.toBase58()]: 'payer' } },
      ],
      // the transfer path never reads the Group: no lane changes
      judge: null,
      expected: {
        'group.version': group.version,
        'group.owner': owner,
        'group.legacyRoles': legacy,
      },
      extra: { migratedRoles: roles },
      // the 2g runbook only for a version-1 group (a version-2 one has its fee collector already),
      // then the 2h steps: records, the decimals binding, the lanes per chain
      followUps: () => [
        ...(fromV2 ? [] : postMigrationFollowUps(owner, legacy, null)),
        ...parityMigrationFollowUps({ chainSelectors: group.chainSelectors.map(toBigInt) }),
      ],
    }
  }

  /** A proposal's group (its payer signs). */
  protected fromInstructions(
    ref: ParsedPoolGroupRef,
    instructions: readonly TransactionInstruction[],
    guardOptions: PoolGroupGuardOptions,
  ): ParsedGroupWrite {
    const [one] = decodeOne(this.name, instructions, ['migrateGroup'])
    return proposalBase(ref, one!.ix.keys[1]!.pubkey, guardOptions)
  }
}

/**
 * The runbook after `migratePoolGroup` (12 §4, N1): grant `FEE_COLLECTOR_ROLE` (the owner may grant
 * it to itself), set the fee recipient as that holder (joins refuse until then, and a 2f member
 * leaving before it keeps its fees in its vault), and the optional revokes of the migration-only
 * grants (D1: each brings a whole EVM role for a 2f sliver).
 * @param feeCollector - Who will hold `FEE_COLLECTOR_ROLE`; defaults to the owner.
 * @internal
 */
export function postMigrationFollowUps(
  owner: string,
  legacy: Pick<ReturnType<typeof decodeLegacyRoles>, 'policyAdmin' | 'connectionAdmin'>,
  feeCollector: string | null,
): PoolGroupFollowUp[] {
  const collector = feeCollector ?? owner
  return [
    {
      operation: 'grantPoolGroupRole',
      reason:
        'only a FEE_COLLECTOR_ROLE holder sets the fee recipient (N1), and the migration grants nobody that role',
      inputs: { role: 'FEE_COLLECTOR_ROLE', account: collector },
    },
    feeRecipientFollowUp(collector, collector),
    ...MIGRATION_ONLY_GRANTS.flatMap(([key, role, sliver]): PoolGroupFollowUp[] => {
      const holder = legacy[key]
      return holder
        ? [
            {
              operation: 'revokePoolGroupRole',
              reason: `optional (D1): ${key} ${holder} got ${role} only for ${sliver}; revoke it if that power is not wanted`,
              inputs: { role, account: holder },
            },
          ]
        : []
    }),
  ]
}

/** The `setPoolGroupFeeRecipient` step the FEE_COLLECTOR_ROLE holder `collector` runs. */
const feeRecipientFollowUp = (collector: string, feeRecipient: string): PoolGroupFollowUp => ({
  operation: 'setPoolGroupFeeRecipient',
  reason:
    'join_group refuses a group with no fee recipient (GroupFeeRecipientRequired), and leaving members sweep their in-token fees to it: set it as the FEE_COLLECTOR_ROLE holder',
  inputs: { authority: collector, feeRecipient },
})

type ParsedFeeRecipient = ParsedGroupWrite & { feeRecipient: PublicKey }

/** Sets the pool group's fee recipient (`FEE_COLLECTOR_ROLE` only). */
export class SetPoolGroupFeeRecipient extends PoolGroupWriteOperation<
  SetPoolGroupFeeRecipientParams,
  ParsedFeeRecipient
> {
  readonly name = 'setPoolGroupFeeRecipient'

  /** @throws {@link CCTParamsInvalidError} if a param is invalid */
  protected override prepare(
    params: SolanaGenerateParams<SetPoolGroupFeeRecipientParams>,
  ): ParsedFeeRecipient {
    const feeRecipient = parsePublicKey(this.name, 'feeRecipient', params.feeRecipient)
    if (feeRecipient.equals(PublicKey.default))
      throw new CCTParamsInvalidError(
        this.name,
        'feeRecipient',
        'must not be the default key (InvalidInputs)',
      )
    return { ...parseGroupWrite(this.name, params), feeRecipient }
  }

  /**
   * `set_group_fee_recipient`.
   * @throws {@link CCTParamsInvalidError} if `authority` does not hold `FEE_COLLECTOR_ROLE`, or the
   *   recipient is already set to it
   */
  protected async plan(
    chain: SolanaChain,
    parsed: StagedPoolGroupWrite<ParsedFeeRecipient>,
  ): Promise<PoolGroupWritePlan<object>> {
    const { ref, authority, feeRecipient } = parsed
    const { group, now } = await readPoolGroup(this.name, chain, ref)
    requireGate(
      this.name,
      group,
      authority,
      { kind: 'role', role: 'FEE_COLLECTOR_ROLE' },
      'set_group_fee_recipient',
    )
    const current = decodeAdminRules(group.admin, now).feeRecipient
    if (current === feeRecipient.toBase58())
      throw new CCTParamsInvalidError(
        this.name,
        'feeRecipient',
        `is the fee recipient already; setting it again changes nothing`,
      )
    const ix = await createPoolGroupProgram(chain, ref.program, parsed.payer)
      .methods.setGroupFeeRecipient(feeRecipient)
      .accountsStrict({ group: ref.group, authority, ...eventAccounts(ref.program) })
      .instruction()
    return {
      group: ref.group,
      items: [roleItem(ix, authority)],
      judge: null,
      expected: {
        'group.version': group.version,
        'group.roles.FEE_COLLECTOR_ROLE': decodeRoleTable(group).FEE_COLLECTOR_ROLE,
        'group.admin.feeRecipient': current,
      },
      extra: {},
    }
  }

  /** The recipient a proposal sets. */
  protected fromInstructions(
    ref: ParsedPoolGroupRef,
    instructions: readonly TransactionInstruction[],
    guardOptions: PoolGroupGuardOptions,
  ): ParsedFeeRecipient {
    const [one] = decodeOne(this.name, instructions, ['setGroupFeeRecipient'])
    return {
      ...proposalBase(ref, one!.ix.keys[1]!.pubkey, guardOptions),
      feeRecipient: keyField(this.name, one!.data, 'feeRecipient'),
    }
  }
}

// ─── settings ────────────────────────────────────────────────────────────────────────────────

type ParsedSettings = ParsedGroupWrite & {
  maxBpsFee?: number
  openMembership?: boolean
  minCCVActivationDelay?: bigint
  /** `null` clears; `undefined` keeps. */
  hookLookupTable?: PublicKey | null
}

/** Changes the fee cap, membership, CCV notice or hook lookup table. */
export class SetPoolGroupSettings extends PoolGroupWriteOperation<
  SetPoolGroupSettingsParams,
  ParsedSettings
> {
  readonly name = 'setPoolGroupSettings'

  /** @throws {@link CCTParamsInvalidError} if a param is invalid, or none is given */
  protected override prepare(
    params: SolanaGenerateParams<SetPoolGroupSettingsParams>,
  ): ParsedSettings {
    const base = parseGroupWrite(this.name, params)
    if (params.maxBpsFee !== undefined)
      validateInteger(this.name, 'maxBpsFee', params.maxBpsFee, 0, MAX_FEE_BPS)
    if (params.openMembership !== undefined && typeof params.openMembership !== 'boolean')
      throw new CCTParamsInvalidError(this.name, 'openMembership', 'must be a boolean')
    const parsed: ParsedSettings = {
      ...base,
      ...(params.maxBpsFee !== undefined && { maxBpsFee: params.maxBpsFee }),
      ...(params.openMembership !== undefined && { openMembership: params.openMembership }),
      ...(params.minCCVActivationDelay !== undefined && {
        minCCVActivationDelay: parseDelay(this.name, params.minCCVActivationDelay),
      }),
      ...(params.hookLookupTable !== undefined && {
        hookLookupTable:
          params.hookLookupTable === null
            ? null
            : parsePublicKey(this.name, 'hookLookupTable', params.hookLookupTable),
      }),
    }
    if (
      parsed.maxBpsFee === undefined &&
      parsed.openMembership === undefined &&
      parsed.minCCVActivationDelay === undefined &&
      parsed.hookLookupTable === undefined
    )
      throw new CCTParamsInvalidError(
        this.name,
        'maxBpsFee',
        'pass at least one of maxBpsFee, openMembership, minCCVActivationDelay and hookLookupTable',
      )
    return parsed
  }

  /**
   * `set_group_settings` with the cap and membership merged; a lower cap passes every chain record
   * (writable); a new hook table goes last, after it is checked active and frozen.
   * @throws {@link CCTParamsInvalidError} if the cap would rise, the table is not an active frozen
   *   lookup table, or a lane is left failing closed (a named FEE policy above the new cap)
   */
  protected async plan(
    chain: SolanaChain,
    parsed: StagedPoolGroupWrite<ParsedSettings>,
  ): Promise<PoolGroupWritePlan<object>> {
    const { ref, authority } = parsed
    const { group, now } = await readPoolGroup(this.name, chain, ref)
    requireOwner(this.name, group, authority, 'set_group_settings')
    const maxBpsFee = parsed.maxBpsFee ?? group.maxBpsFee
    // 2h lowers only; 2i (a19) raises too, below 10,000, with every chain record on any change
    const { passRecords: lowering } = groupFeeCapWrite(
      this.name,
      parsed.programStage,
      group.maxBpsFee,
      maxBpsFee,
    )
    const records = lowering ? chainRecordMetas(ref.program, ref.group, group.chainSelectors) : []
    // 2i b2 (W2, deviation 4): a fenced group's cap is one GroupSync write; the program then fails
    // a record charging above a lowered cap closed instead of refusing the change, so the SDK
    // refuses it here as the unfenced program does
    const fenced = lowering && isFencedGroup(group)
    if (fenced && maxBpsFee < group.maxBpsFee)
      await requireRecordsUnderCap(this.name, chain, ref.program, records, maxBpsFee)
    const remaining: AccountMeta[] = flagWriterMetas(fenced, ref.program, ref.group, records)
    if (parsed.hookLookupTable) {
      const table = parsed.hookLookupTable
      const { value } = await chain.connection.getAddressLookupTable(table)
      const [info] = await getMultipleAccountsInfoPaged(chain.connection, [table])
      if (!value || !info?.owner.equals(AddressLookupTableProgram.programId))
        throw new CCTParamsInvalidError(
          this.name,
          'hookLookupTable',
          `${table.toBase58()} is not an address lookup table`,
        )
      if (!value.isActive())
        throw new CCTParamsInvalidError(this.name, 'hookLookupTable', 'the table is deactivated')
      if (value.state.authority)
        throw new CCTParamsInvalidError(
          this.name,
          'hookLookupTable',
          `the table still has an authority (${value.state.authority.toBase58()}), who could change or close it under the pool group: freeze it first (freezeLookupTable)`,
        )
      remaining.push({ pubkey: table, isSigner: false, isWritable: false })
    }
    const ix = await createPoolGroupProgram(chain, ref.program, parsed.payer)
      .methods.setGroupSettings({
        maxBpsFee,
        openMembership: parsed.openMembership ?? group.openMembership,
        minCcvActivationDelay:
          parsed.minCCVActivationDelay === undefined
            ? null
            : new BN(parsed.minCCVActivationDelay.toString()),
        hookLookupTable:
          parsed.hookLookupTable === undefined
            ? null
            : (parsed.hookLookupTable ?? PublicKey.default),
      })
      .accountsStrict({ group: ref.group, authority, ...eventAccounts(ref.program) })
      .remainingAccounts(remaining)
      .instruction()
    return {
      group: ref.group,
      items: [
        {
          tokenAddresses: [],
          instructions: [ix],
          signerRoles: { [authority.toBase58()]: 'pool-group-owner' },
        },
      ],
      // a lower cap makes a lane whose FEE policy charges more fail closed: refused, not a warning
      judge: { failsClosedSeverity: 'error' },
      expected: {
        'group.owner': group.owner.toBase58(),
        'group.maxBpsFee': group.maxBpsFee,
        'group.openMembership': group.openMembership,
        'group.minCCVActivationDelay': minCCVActivationDelayOf(group, now),
        'group.hookLookupTable': keyOrNull(group.hookLookupTable),
        ...(lowering && { 'group.chainSelectors': group.chainSelectors.map(toBigInt) }),
      },
      extra: {},
    }
  }

  /** The settings a proposal writes. */
  protected fromInstructions(
    ref: ParsedPoolGroupRef,
    instructions: readonly TransactionInstruction[],
    guardOptions: PoolGroupGuardOptions,
  ): ParsedSettings {
    const [one] = decodeOne(this.name, instructions, ['setGroupSettings'])
    const data = one!.data
    const delay = field(data, 'params', 'minCcvActivationDelay')
    const table = field(data, 'params', 'hookLookupTable')
    return {
      ...proposalBase(ref, one!.ix.keys[1]!.pubkey, guardOptions),
      maxBpsFee: Number(field(data, 'params', 'maxBpsFee')),
      openMembership: field(data, 'params', 'openMembership') === true,
      ...(bigField(delay) !== undefined && { minCCVActivationDelay: bigField(delay) }),
      ...(table instanceof PublicKey && {
        hookLookupTable: table.equals(PublicKey.default) ? null : table,
      }),
    }
  }
}

// ─── ownership (OpenZeppelin AccessControlDefaultAdminRules) ────────────────────────────────

type ParsedTransfer = ParsedGroupWrite & { proposedOwner: PublicKey | null }

/** Schedules a pool group ownership transfer (or, with `proposedOwner: null`, a renounce). */
export class TransferPoolGroupOwnership extends PoolGroupWriteOperation<
  TransferPoolGroupOwnershipParams,
  ParsedTransfer,
  TransferPoolGroupOwnershipResult
> {
  readonly name = 'transferPoolGroupOwnership'

  /** @throws {@link CCTParamsInvalidError} if a param is invalid */
  protected override prepare(
    params: SolanaGenerateParams<TransferPoolGroupOwnershipParams>,
  ): ParsedTransfer {
    const proposedOwner =
      params.proposedOwner === null
        ? null
        : parsePublicKey(this.name, 'proposedOwner', params.proposedOwner)
    if (proposedOwner?.equals(PublicKey.default))
      throw new CCTParamsInvalidError(
        this.name,
        'proposedOwner',
        'pass null to schedule a renounce, not the default key',
      )
    return { ...parseGroupWrite(this.name, params), proposedOwner }
  }

  /**
   * `transfer_group_ownership`, scheduled after the admin delay in force; a pending transfer is
   * replaced (warned).
   * @throws {@link CCTParamsInvalidError} if `authority` is not the owner of a migrated group, or
   *   proposes itself
   */
  protected async plan(
    chain: SolanaChain,
    parsed: StagedPoolGroupWrite<ParsedTransfer>,
  ): Promise<PoolGroupWritePlan<TransferPoolGroupOwnershipResult>> {
    const { ref, authority, proposedOwner } = parsed
    const { group, now } = await readPoolGroup(this.name, chain, ref)
    requireOwner(this.name, group, authority, 'transfer_group_ownership')
    if (proposedOwner?.equals(group.owner))
      throw new CCTParamsInvalidError(this.name, 'proposedOwner', 'is already the owner')
    const admin = decodeAdminRules(group.admin, now)
    const pending = keyOrNull(group.proposedOwner)
    if (admin.transferSchedule !== null)
      chain.logger.warn(
        `${this.name}: replaces the pending ${pending ? `transfer to ${pending}` : 'renounce'} (cancelled)`,
      )
    if (!proposedOwner && admin.feeRecipient === null)
      chain.logger.warn(
        `${this.name}: renounce_group_ownership will refuse until a FEE_COLLECTOR_ROLE holder sets the fee recipient (GroupFeeRecipientRequired)`,
      )
    const ix = await createPoolGroupProgram(chain, ref.program, parsed.payer)
      .methods.transferGroupOwnership({ proposedOwner: proposedOwner ?? PublicKey.default })
      .accountsStrict({ group: ref.group, authority, ...eventAccounts(ref.program) })
      .instruction()
    return {
      group: ref.group,
      items: [ownerItem(ix, authority)],
      judge: null,
      expected: adminExpected(group, now),
      extra: { acceptAfter: now + admin.delay },
    }
  }

  /** The owner a proposal proposes. */
  protected fromInstructions(
    ref: ParsedPoolGroupRef,
    instructions: readonly TransactionInstruction[],
    guardOptions: PoolGroupGuardOptions,
  ): ParsedTransfer {
    const [one] = decodeOne(this.name, instructions, ['transferGroupOwnership'])
    const proposed = keyField(this.name, one!.data, 'params', 'proposedOwner')
    return {
      ...proposalBase(ref, one!.ix.keys[1]!.pubkey, guardOptions),
      proposedOwner: proposed.equals(PublicKey.default) ? null : proposed,
    }
  }
}

type ParsedAccept = ParsedGroupWrite

/** Accepts pool group ownership once the admin delay passed; roles are kept. */
export class AcceptPoolGroupOwnership extends PoolGroupWriteOperation<
  AcceptPoolGroupOwnershipParams,
  ParsedAccept
> {
  readonly name = 'acceptPoolGroupOwnership'

  /** @throws {@link CCTParamsInvalidError} if a param is invalid */
  protected override prepare(
    params: SolanaGenerateParams<AcceptPoolGroupOwnershipParams>,
  ): ParsedAccept {
    return parseGroupWrite(this.name, params)
  }

  /**
   * `accept_group_ownership`: swaps the owner and changes nothing else (D3, D6), so no lane is
   * judged. `followUps` lists the roles the previous team holds (kept: revoke what is not wanted)
   * and the hook lists and lookup table it administers.
   * @throws {@link CCTParamsInvalidError} if `authority` is not the proposed owner, a renounce is
   *   pending, or the admin delay has not passed (`AdminDelayNotPassed`)
   */
  protected async plan(
    chain: SolanaChain,
    parsed: StagedPoolGroupWrite<ParsedAccept>,
  ): Promise<PoolGroupWritePlan<object>> {
    const { ref, authority } = parsed
    const { group, now } = await readPoolGroup(this.name, chain, ref)
    if (!isMigrated(group))
      requireGate(this.name, group, authority, { kind: 'owner' }, 'accept_group_ownership')
    const proposed = keyOrNull(group.proposedOwner)
    const admin = decodeAdminRules(group.admin, now)
    if (proposed !== authority.toBase58())
      throw new CCTParamsInvalidError(
        this.name,
        'authority',
        proposed
          ? `${authority.toBase58()} is not the proposed owner (${proposed}), who alone signs accept_group_ownership`
          : admin.transferSchedule !== null
            ? 'a renounce is scheduled, not a transfer: the owner completes it with renouncePoolGroupOwnership'
            : 'no ownership transfer is pending: the owner proposes one with transferPoolGroupOwnership',
      )
    if (admin.transferSchedule === null || !schedulePassed(admin.transferSchedule, now))
      throw new CCTParamsInvalidError(
        this.name,
        'authority',
        `the admin delay has not passed (AdminDelayNotPassed): the transfer can be accepted after unix time ${admin.transferSchedule ?? 0n} (the cluster time is ${now})`,
      )
    const records = chainRecordMetas(ref.program, ref.group, group.chainSelectors)
    const policyIds = Array.from({ length: group.nextPolicyId }, (_, i) => i)
    const policyKeys = policyIds.map((id) => poolGroupPdas.policy(ref.program, ref.group, id))
    const infos = await getMultipleAccountsInfoPaged(chain.connection, [
      ...records.map((r) => r.pubkey),
      ...policyKeys,
    ])
    // the hook lists the default and the chain records name: their admins keep them
    const lists = new Set<string>()
    const addLists = (
      hook: { allowlist: PublicKey | null; blocklist: PublicKey | null } | null,
    ) => {
      for (const l of [hook?.allowlist, hook?.blocklist]) if (l) lists.add(l.toBase58())
    }
    addLists(group.defaultPolicy.security.hook)
    records.forEach((r, i) => {
      const info = infos[i]
      if (info)
        addLists(decodeOwned('groupChainPolicy', info, r.pubkey, ref.program).policy.security.hook)
    })
    const policies = policyIds.flatMap((policyId, i) => {
      const info = infos[records.length + i]
      return info
        ? [{ policyId, policy: decodeOwned('policy', info, policyKeys[i]!, ref.program) }]
        : []
    })
    // named SECURITY policies name hook lists too: their defaults and their chain records
    const policyRecords = policies.flatMap(({ policyId, policy }) =>
      (policy.classes & SECURITY_BIT) === 0
        ? []
        : policy.chainSelectors.map((c) =>
            poolGroupPdas.policyChain(
              ref.program,
              poolGroupPdas.policy(ref.program, ref.group, policyId),
              toBigInt(c),
            ),
          ),
    )
    for (const { policy } of policies)
      if ((policy.classes & SECURITY_BIT) !== 0) addLists(policy.defaultPolicy.security.hook)
    const recordInfos = await getMultipleAccountsInfoPaged(chain.connection, policyRecords)
    recordInfos.forEach((info, i) => {
      if (info)
        addLists(
          decodeOwned('policyChainRecord', info, policyRecords[i]!, ref.program).sections.security
            .hook,
        )
    })
    const listInfos = await getMultipleAccountsInfoPaged(
      chain.connection,
      [...lists].map((l) => new PublicKey(l)),
    )
    const previousOwner = group.owner.toBase58()
    const ownerLists = [...lists].filter((l, i) => {
      const info = listInfos[i]
      if (!info?.owner.equals(ref.program)) return false
      const kind = info.data.subarray(0, 8).equals(ALLOWLIST_DISCRIMINATOR)
        ? 'allowlist'
        : 'blocklist'
      const admin = decodeOwned(kind, info, new PublicKey(l), ref.program).admin
      return admin.toBase58() === previousOwner
    })
    // every holder that keeps a role, grant holders included (recheck N2): a listing
    const roles = decodeRoleTable(
      await withAllRoleGrants(this.name, chain, ref.program, ref.group, group),
    )
    const hookTable = keyOrNull(group.hookLookupTable)
    const ix = await createPoolGroupProgram(chain, ref.program, parsed.payer)
      .methods.acceptGroupOwnership()
      .accountsStrict({ group: ref.group, authority, ...eventAccounts(ref.program) })
      .instruction()
    const kept = POOL_GROUP_ROLES.flatMap((role) =>
      roles[role].filter((h) => h !== authority.toBase58()).map((account) => ({ role, account })),
    )
    const settingsCheck = (table: string): PoolGroupFollowUp => ({
      operation: 'setPoolGroupSettings',
      reason: `the hook lookup table ${table} was set by the previous team: check its contents, or replace it with hookLookupTable`,
    })
    const followUps = (): PoolGroupFollowUp[] => [
      ...kept.map(({ role, account }): PoolGroupFollowUp => ({
        operation: 'revokePoolGroupRole',
        reason: `accepting keeps every role (D3): ${account} still holds ${role}; revoke it if the new team does not want it`,
        inputs: { role, account },
      })),
      ...ownerLists.map((list): PoolGroupFollowUp => ({
        operation: 'transferPoolGroupListAdmin',
        reason: `the hook list ${list} is administered by the previous owner ${previousOwner}, who must hand it over (acceptPoolGroupListAdmin by the new admin)`,
        inputs: { list, proposedAdmin: authority.toBase58() },
      })),
      ...(hookTable ? [settingsCheck(hookTable)] : []),
    ]
    return {
      group: ref.group,
      items: [ownerItem(ix, authority)],
      // accepting only swaps the owner (D6): no lane reads it
      judge: null,
      expected: adminExpected(group, now),
      followUps,
      extra: {},
    }
  }

  /** The proposed owner of a proposal (its signer). */
  protected fromInstructions(
    ref: ParsedPoolGroupRef,
    instructions: readonly TransactionInstruction[],
    guardOptions: PoolGroupGuardOptions,
  ): ParsedAccept {
    const [one] = decodeOne(this.name, instructions, ['acceptGroupOwnership'])
    return proposalBase(ref, one!.ix.keys[1]!.pubkey, guardOptions)
  }
}

/** An owner-only lifecycle write with no params beyond the group. */
abstract class OwnerAdminWrite<
  P extends object,
  X extends object = object,
> extends PoolGroupWriteOperation<
  P & CancelPoolGroupOwnershipTransferParams,
  ParsedGroupWrite & { delay?: bigint },
  X
> {
  /** The IDL instruction. */
  protected abstract readonly ix:
    | 'cancelGroupOwnershipTransfer'
    | 'renounceGroupOwnership'
    | 'changeGroupAdminDelay'
  /** The program's instruction name, for errors. */
  protected abstract readonly ixName: string

  /** @throws {@link CCTParamsInvalidError} if a param is invalid */
  protected override prepare(
    params: SolanaGenerateParams<P & CancelPoolGroupOwnershipTransferParams>,
  ) {
    return parseGroupWrite(this.name, params)
  }

  /** The precondition at `now`, and the result fields; throws when the write cannot succeed. */
  protected abstract check(
    admin: ReturnType<typeof decodeAdminRules>,
    now: bigint,
    parsed: ParsedGroupWrite & { delay?: bigint },
    proposedOwner: string | null,
  ): X

  /**
   * The owner-signed instruction.
   * @throws {@link CCTParamsInvalidError} if `authority` is not the owner of a migrated group, or
   *   the precondition fails
   */
  protected async plan(
    chain: SolanaChain,
    parsed: ParsedGroupWrite & { delay?: bigint },
  ): Promise<PoolGroupWritePlan<X>> {
    const { ref, authority } = parsed
    const { group, now } = await readPoolGroup(this.name, chain, ref)
    requireOwner(this.name, group, authority, this.ixName)
    const admin = decodeAdminRules(group.admin, now)
    const extra = this.check(admin, now, parsed, keyOrNull(group.proposedOwner))
    const methods = createPoolGroupProgram(chain, ref.program, parsed.payer).methods
    const builder =
      this.ix === 'changeGroupAdminDelay'
        ? methods.changeGroupAdminDelay(
            parsed.delay === undefined ? null : new BN(parsed.delay.toString()),
          )
        : this.ix === 'renounceGroupOwnership'
          ? methods.renounceGroupOwnership()
          : methods.cancelGroupOwnershipTransfer()
    const ix = await builder
      .accountsStrict({ group: ref.group, authority, ...eventAccounts(ref.program) })
      .instruction()
    return {
      group: ref.group,
      items: [ownerItem(ix, authority)],
      judge: null,
      expected: adminExpected(group, now),
      extra,
    }
  }

  /** A proposal of this instruction (its signer is the owner). */
  protected fromInstructions(
    ref: ParsedPoolGroupRef,
    instructions: readonly TransactionInstruction[],
    guardOptions: PoolGroupGuardOptions,
  ): ParsedGroupWrite & { delay?: bigint } {
    const [one] = decodeOne(this.name, instructions, [this.ix])
    const delay = bigField(field(one!.data, 'newDelay'))
    return {
      ...proposalBase(ref, one!.ix.keys[1]!.pubkey, guardOptions),
      ...(delay !== undefined && { delay }),
    }
  }
}

/** Cancels a pending ownership transfer or renounce. */
export class CancelPoolGroupOwnershipTransfer extends OwnerAdminWrite<CancelPoolGroupOwnershipTransferParams> {
  readonly name = 'cancelPoolGroupOwnershipTransfer'
  protected readonly ix = 'cancelGroupOwnershipTransfer'
  protected readonly ixName = 'cancel_group_ownership_transfer'

  /** @throws {@link CCTParamsInvalidError} if nothing is pending */
  protected check(admin: ReturnType<typeof decodeAdminRules>) {
    if (admin.transferSchedule === null)
      throw new CCTParamsInvalidError(
        this.name,
        'poolGroupAddress',
        'has no pending ownership transfer or renounce to cancel',
      )
    return {}
  }
}

/** Completes a scheduled renounce of the pool group's ownership, for good. */
export class RenouncePoolGroupOwnership extends OwnerAdminWrite<RenouncePoolGroupOwnershipParams> {
  readonly name = 'renouncePoolGroupOwnership'
  protected readonly ix = 'renounceGroupOwnership'
  protected readonly ixName = 'renounce_group_ownership'

  /**
   * @throws {@link CCTParamsInvalidError} if no renounce is scheduled, its delay has not passed
   *   (`AdminDelayNotPassed`), or no fee recipient is set (`GroupFeeRecipientRequired`)
   */
  protected check(
    admin: ReturnType<typeof decodeAdminRules>,
    now: bigint,
    _parsed: unknown,
    proposedOwner: string | null,
  ) {
    // the program renounces only a scheduled renounce (proposed_owner == default; review S7 m1)
    if (proposedOwner !== null)
      throw new CCTParamsInvalidError(
        this.name,
        'poolGroupAddress',
        `a transfer to ${proposedOwner} is pending, not a renounce: cancel it (cancelPoolGroupOwnershipTransfer), then schedule a renounce with transferPoolGroupOwnership({ proposedOwner: null })`,
      )
    if (admin.transferSchedule === null)
      throw new CCTParamsInvalidError(
        this.name,
        'poolGroupAddress',
        'no renounce is scheduled: run transferPoolGroupOwnership with proposedOwner: null first',
      )
    if (!schedulePassed(admin.transferSchedule, now))
      throw new CCTParamsInvalidError(
        this.name,
        'poolGroupAddress',
        `the admin delay has not passed (AdminDelayNotPassed): renounce after unix time ${admin.transferSchedule} (the cluster time is ${now})`,
      )
    if (admin.feeRecipient === null)
      throw new CCTParamsInvalidError(
        this.name,
        'poolGroupAddress',
        'no fee recipient is set (GroupFeeRecipientRequired): a FEE_COLLECTOR_ROLE holder sets it with setPoolGroupFeeRecipient first, so leaving members never strand their fees',
      )
    return {}
  }
}

/** Changes the admin delay (OZ `changeDefaultAdminDelay`). */
export class ChangePoolGroupAdminDelay extends OwnerAdminWrite<
  ChangePoolGroupAdminDelayParams,
  ChangePoolGroupAdminDelayResult
> {
  readonly name = 'changePoolGroupAdminDelay'
  protected readonly ix = 'changeGroupAdminDelay'
  protected readonly ixName = 'change_group_admin_delay'

  /** @throws {@link CCTParamsInvalidError} if `delay` is invalid */
  protected override prepare(params: SolanaGenerateParams<ChangePoolGroupAdminDelayParams>) {
    validateBigInt(this.name, 'delay', params.delay, 0n, I64_MAX)
    return { ...parseGroupWrite(this.name, params), delay: params.delay }
  }

  /** When the new delay applies: an increase after `min(delay, 5 days)`, a decrease after the difference. */
  protected check(
    admin: ReturnType<typeof decodeAdminRules>,
    now: bigint,
    parsed: ParsedGroupWrite & { delay?: bigint },
  ): ChangePoolGroupAdminDelayResult {
    const delay = parsed.delay ?? 0n
    const wait =
      delay > admin.delay
        ? delay < ADMIN_DELAY_INCREASE_WAIT
          ? delay
          : ADMIN_DELAY_INCREASE_WAIT
        : admin.delay - delay
    return { appliesAfter: now + wait }
  }
}

/** Rolls back a pending admin delay change (OZ `rollbackDefaultAdminDelay`). */
export class RollbackPoolGroupAdminDelay extends OwnerAdminWrite<RollbackPoolGroupAdminDelayParams> {
  readonly name = 'rollbackPoolGroupAdminDelay'
  protected readonly ix = 'changeGroupAdminDelay'
  protected readonly ixName = 'change_group_admin_delay'

  /** @throws {@link CCTParamsInvalidError} if no delay change is pending */
  protected check(admin: ReturnType<typeof decodeAdminRules>) {
    if (admin.pendingDelay === null)
      throw new CCTParamsInvalidError(
        this.name,
        'poolGroupAddress',
        'has no pending admin delay change to roll back',
      )
    return {}
  }
}

/**
 * Runs the post-migration runbook with `wallet` (see {@link PoolGroupMigrationRunbookParams}): each
 * step re-reads the group, runs only when needed, and is skipped into `followUps` when the wallet
 * is not its signer.
 * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
 * @throws the errors of the ops it runs
 * @internal
 */
export async function runPoolGroupMigrationRunbook(
  chain: SolanaChain,
  params: SolanaExecuteParams<PoolGroupMigrationRunbookParams>,
): Promise<PoolGroupMigrationRunbookResult> {
  const { wallet, feeCollector: collectorParam, feeRecipient: recipientParam, ...rest } = params
  if (!isWallet(wallet)) throw new CCIPWalletInvalidError(wallet)
  const name = 'runPoolGroupMigrationRunbook'
  const me = wallet.publicKey.toBase58()
  const ops = POOL_GROUP_LIFECYCLE_OPERATIONS
  const read = async () => (await readPoolGroup(name, chain, parsePoolGroupRef(name, rest))).group
  const transactions: PoolGroupMigrationRunbookResult['transactions'] = []
  const ran: PoolGroupMigrationRunbookResult['ran'] = []
  let group = await read()
  const legacy = decodeLegacyRoles(legacyRolesOf(group))
  if (!isMigrated(group)) {
    transactions.push(
      ...(await ops.migratePoolGroup.execute(chain, { ...rest, wallet })).transactions,
    )
    ran.push('migratePoolGroup')
    group = await read()
  }
  const owner = group.owner.toBase58()
  const collector = collectorParam
    ? parsePublicKey(name, 'feeCollector', collectorParam).toBase58()
    : owner
  const explicitRecipient = recipientParam
    ? parsePublicKey(name, 'feeRecipient', recipientParam).toBase58()
    : undefined
  const recipient = explicitRecipient ?? collector
  const followUps: PoolGroupFollowUp[] = []
  const all = postMigrationFollowUps(owner, legacy, collector)
  // the collector may hold the role by a 2i grant (read by its PDA; nothing on an older group)
  const groupRef = parsePoolGroupRef(name, rest)
  const collectorGrants = groupExt2i(group).roleGrantCount
    ? await readRoleGrants(chain, groupRef.program, groupRef.group, [new PublicKey(collector)])
    : new Map<string, PoolGroupRoleGrant>()
  const withCollector = {
    ...group,
    grants: new Map([...collectorGrants].map(([h, g]) => [h, g.roles])),
  }
  if (!decodeRoleTable(withCollector).FEE_COLLECTOR_ROLE.includes(collector)) {
    if (me === owner) {
      transactions.push(
        ...(
          await ops.grantPoolGroupRole.execute(chain, {
            ...rest,
            role: 'FEE_COLLECTOR_ROLE',
            account: collector,
            wallet,
          })
        ).transactions,
      )
      ran.push('grantPoolGroupRole')
    } else followUps.push(all[0]!)
  }
  const { now } = await readPoolGroup(name, chain, parsePoolGroupRef(name, rest))
  const current = decodeAdminRules((await read()).admin, now).feeRecipient
  // a recipient already set is kept unless an explicit feeRecipient differs (review S7 M3): a rerun
  // never moves it back to the default
  if (explicitRecipient === undefined ? current === null : current !== explicitRecipient) {
    if (me === collector && !followUps.length) {
      transactions.push(
        ...(
          await ops.setPoolGroupFeeRecipient.execute(chain, {
            ...rest,
            feeRecipient: recipient,
            wallet,
          })
        ).transactions,
      )
      ran.push('setPoolGroupFeeRecipient')
    } else followUps.push(feeRecipientFollowUp(collector, recipient))
  }
  return { transactions, ran, followUps: [...followUps, ...all.slice(2)] }
}

/** The lifecycle ops, by name: the snapshot check runs their re-checks. @internal */
export const POOL_GROUP_LIFECYCLE_OPERATIONS = {
  createPoolGroup: new CreatePoolGroup(),
  grantPoolGroupRole: new GrantPoolGroupRole(),
  revokePoolGroupRole: new RevokePoolGroupRole(),
  renouncePoolGroupRole: new RenouncePoolGroupRole(),
  migratePoolGroup: new MigratePoolGroup(),
  setPoolGroupFeeRecipient: new SetPoolGroupFeeRecipient(),
  setPoolGroupSettings: new SetPoolGroupSettings(),
  transferPoolGroupOwnership: new TransferPoolGroupOwnership(),
  acceptPoolGroupOwnership: new AcceptPoolGroupOwnership(),
  cancelPoolGroupOwnershipTransfer: new CancelPoolGroupOwnershipTransfer(),
  changePoolGroupAdminDelay: new ChangePoolGroupAdminDelay(),
  rollbackPoolGroupAdminDelay: new RollbackPoolGroupAdminDelay(),
  renouncePoolGroupOwnership: new RenouncePoolGroupOwnership(),
}

/**
 * The signed `createPoolGroup` result over its first run and every resume (S9a review major 1):
 * transactions, events and findings of all runs, in order; the last run's other fields; the
 * group's address and id from the first.
 * @internal
 */
export function mergeCreateRuns(
  operation: string,
  runs: readonly (PoolGroupExecuteResult & CreatePoolGroupResult)[],
): PoolGroupExecuteResult & CreatePoolGroupResult {
  const first = runs[0]!
  const last = runs.at(-1)!
  const { followUps: lastFollowUps, ...rest } = last
  const followUps = lastFollowUps?.filter((f) => f.operation !== operation) ?? []
  return {
    ...rest,
    poolGroupAddress: first.poolGroupAddress,
    poolGroupId: first.poolGroupId,
    resumed: first.resumed,
    transactions: runs.flatMap((r) => r.transactions),
    events: runs.flatMap((r) => r.events ?? []),
    findings: runs.flatMap((r) => r.findings),
    ...(followUps.length && { followUps }),
  }
}
