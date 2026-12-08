/**
 * Pool-group hooks (S4): `create_allowlist`, `create_blocklist`, `apply_list_updates`,
 * `transfer_list_admin`, `accept_list_admin`, `set_hook_config`, `set_policy_engine`. Program of
 * record: chainlink-ccip-solana 61671e4, `burnmint-token-pool/src/instructions/groups/hooks.rs`.
 *
 * Lists are program accounts, not lane accounts: list writes are simulated and change no lane, so
 * they list none. `set_hook_config` and `set_policy_engine` write a SECURITY section, so the write
 * guard judges every lane that reads it. The list ops not bound to one pool group (a blocklist, the
 * entries, the admin hand-over) build snapshots that bind the list instead of a group; the snapshot
 * check re-checks only the group-bound ops.
 *
 * @packageDocumentation
 */

import { Buffer } from 'buffer'

import {
  type AccountMeta,
  type TransactionInstruction,
  Keypair,
  PublicKey,
  SystemProgram,
} from '@solana/web3.js'
import { getBytes, isHexString } from 'ethers'

import type { SolanaChain } from '../../../../solana/index.ts'
import { getMultipleAccountsInfoPaged } from '../../../../solana/utils.ts'
import { CCTParamsInvalidError } from '../../../errors.ts'
import type { MultiTokenPoolLaneFinding } from '../../../multi-token-pool.ts'
import type { SolanaGenerateParams } from '../../operation.ts'
import { parseOptionalPublicKey, parsePublicKey } from '../../validate.ts'
import { poolGroupPdas } from '../accounts.ts'
import {
  ENGINE_PROVIDES_POOL_DATA,
  ENGINE_SCOPED_AUTHORITY,
  HOOK_FLAG_EXTERNAL_BLOCKLIST,
  decodeHookConfig,
  toBigInt,
} from '../decode.ts'
import { pagedBeginMetas } from '../fence.ts'
import { SQUADS_EXECUTE_LOCKS, oneTransactionChecks, transactionLockBudget } from '../packer.ts'
import {
  type PoolGroupProgramStage,
  createPoolGroupProgram,
  requireStage,
  stageAtLeast,
  withWritableKey,
} from '../program.ts'
import { isGroupOwner, policyRole, requireGate, requireSkipDetachAllowed } from '../roles.ts'
import type { PoolGroupLaneKey, PoolGroupPolicyEngine } from '../types.ts'
import type { PoolGroupJudgement } from '../write-guard.ts'
import {
  type ParsedPoolGroupWrite,
  type PoolGroupWritePlan,
  type StagedPoolGroupWrite,
  PoolGroupWriteOperation,
  parseWriteBase,
} from '../write-operation.ts'
import type {
  AcceptPoolGroupListAdminParams,
  ApplyPoolGroupListUpdatesParams,
  CreatePoolGroupAllowlistParams,
  CreatePoolGroupBlocklistParams,
  CreatePoolGroupListResult,
  FlipPoolGroupEngineScopeParams,
  FlipPoolGroupEngineScopeResult,
  PoolGroupGuardOptions,
  SetPoolGroupHookConfigParams,
  SetPoolGroupPolicyEngineParams,
  SetPoolGroupPolicyEngineResult,
  SolanaTxBudget,
  TransferPoolGroupListAdminParams,
} from '../write-types.ts'
import {
  type ParsedPoolGroupRef,
  decodeOwned,
  parsePoolGroupProgram,
  readPoolGroup,
} from './common.ts'
import { withTargetPage } from './group-sync.ts'
import { blocklistKey, readHookList } from './hooks.ts'
import { simulateProviderSends } from './provider-sends.ts'
import {
  type ReadTarget,
  type Target,
  parseTarget,
  readTarget,
  securityExpected,
  targetArgs,
  targetName,
  targetOf,
} from './security.ts'
import {
  type ParsedGroupWrite,
  decodeOne,
  eventAccounts,
  field,
  fittedItems,
  keyField,
  laneId,
  parseGroupWrite,
  parseKeyList,
  parseLaneKeys,
  proposalBase,
  signerRole,
} from './write-common.ts'

/** `MAX_POLICY_ENGINE_STATIC_ACCOUNTS` (base-token-pool `groups.rs:46`). */
const MAX_ENGINE_STATIC_ACCOUNTS = 4

/** `NOT_ENGINES` (hooks.rs): programs never accepted as a policy engine (the pool program too). */
const NOT_ENGINES = [
  SystemProgram.programId.toBase58(),
  'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
  'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb',
  'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL',
  'BPFLoader2111111111111111111111111111111111',
  'BPFLoader1111111111111111111111111111111111',
  'BPFLoaderUpgradeab1e11111111111111111111111',
  'LoaderV411111111111111111111111111111111111',
  'AddressLookupTab1e1111111111111111111111111',
  'ComputeBudget111111111111111111111111111111',
  'Ed25519SigVerify111111111111111111111111111',
  'KeccakSecp256k11111111111111111111111111111',
  'Vote111111111111111111111111111111111111111',
  'Stake11111111111111111111111111111111111111',
  'Config1111111111111111111111111111111111111',
]

/** The single-signer item of a write. */
const single = (
  ix: TransactionInstruction | TransactionInstruction[],
  role: 'pool-group-owner' | 'pool-group-role' | 'list-admin' | 'payer',
  authority: PublicKey,
  created?: PublicKey,
) => ({
  tokenAddresses: [],
  instructions: Array.isArray(ix) ? ix : [ix],
  ...(created && { createdPdas: [created] }),
  signerRoles: { [authority.toBase58()]: role },
})

/**
 * A blocklist creation binds no pool group, so its proposal is not re-checked: rebuild it with
 * `expectedSnapshot` and the same `blocklistId`.
 */
function notRecheckable(operation: string): never {
  throw new CCTParamsInvalidError(
    operation,
    'snapshot',
    'a blocklist creation binds no pool group: check it by rebuilding with expectedSnapshot and the same blocklistId',
  )
}

/**
 * The group a list write binds (its snapshot and re-check): an allowlist's pool group, or the list
 * itself for a blocklist, which every group of the program shares (pass its address as
 * `poolGroupAddress` to `checkPoolGroupSnapshot`). S4 review m8.
 */
const listGroup = (info: { poolGroupAddress?: string }, list: PublicKey) =>
  info.poolGroupAddress ? new PublicKey(info.poolGroupAddress) : list

/** A list op's re-check reads the list for the group it binds. */
async function listProposalGroup(
  operation: string,
  chain: SolanaChain,
  ix: TransactionInstruction,
): Promise<PublicKey | undefined> {
  const list = ix.keys[0]?.pubkey
  if (!list) return undefined
  const info = await readHookList(operation, chain, ix.programId, list, 'transactions')
  return listGroup(info, list)
}

/** Parses an optional list id (base58), defaulting to a fresh random key. */
const listIdOf = (operation: string, param: string, value: unknown) =>
  parseOptionalPublicKey(operation, param, value) ?? Keypair.generate().publicKey

// ─── list creation ───────────────────────────────────────────────────────────────────────────

type ParsedCreateAllowlist = ParsedGroupWrite & {
  listId: PublicKey
  enabled: boolean
  admin: PublicKey
}

/** Creates an allowlist of this pool group (`enabled` fixed for life). */
export class CreatePoolGroupAllowlist extends PoolGroupWriteOperation<
  CreatePoolGroupAllowlistParams,
  ParsedCreateAllowlist,
  CreatePoolGroupListResult
> {
  readonly name = 'createPoolGroupAllowlist'

  /** @throws {@link CCTParamsInvalidError} if a param is invalid */
  protected override prepare(
    params: SolanaGenerateParams<CreatePoolGroupAllowlistParams>,
  ): ParsedCreateAllowlist {
    if (typeof params.enabled !== 'boolean')
      throw new CCTParamsInvalidError(this.name, 'enabled', 'must be a boolean')
    return {
      ...parseGroupWrite(this.name, params),
      listId: listIdOf(this.name, 'listId', params.listId),
      enabled: params.enabled,
      admin: parsePublicKey(this.name, 'admin', params.admin),
    }
  }

  /**
   * `create_allowlist` at `[ALLOWLIST_SEED, group, listId]`; the authority pays.
   * @throws {@link CCTParamsInvalidError} if `authority` holds none of `CONFIG_ROLE`, `POLICY_ROLE`
   *   and `SECURITY_ROLE`, or the list exists
   */
  protected async plan(
    chain: SolanaChain,
    parsed: StagedPoolGroupWrite<ParsedCreateAllowlist>,
  ): Promise<PoolGroupWritePlan<CreatePoolGroupListResult>> {
    const { ref, authority, listId } = parsed
    const allowlist = poolGroupPdas.allowlist(ref.program, ref.group, listId)
    const { group, extras } = await readPoolGroup(this.name, chain, ref, [allowlist])
    requireGate(this.name, group, authority, policyRole('SECURITY_ROLE'), 'create_allowlist')
    const extra = { listAddress: allowlist.toBase58(), listId: listId.toBase58() }
    if (extras[0]) {
      // a create that landed unconfirmed: the same list (id, admin, enabled) is done (S4 review m4)
      const list = decodeOwned('allowlist', extras[0], allowlist, ref.program)
      if (list.admin.equals(parsed.admin) && list.enabled === parsed.enabled)
        return {
          group: ref.group,
          items: [],
          judge: null,
          expected: { [`allowlist.${allowlist.toBase58()}.exists`]: true },
          extra,
        }
      throw new CCTParamsInvalidError(
        this.name,
        'listId',
        `an allowlist exists at ${allowlist.toBase58()} with another admin or enabled flag`,
      )
    }
    const ix = await createPoolGroupProgram(chain, ref.program, parsed.payer)
      .methods.createAllowlist({ listId, enabled: parsed.enabled, admin: parsed.admin })
      .accountsStrict({
        group: ref.group,
        allowlist,
        authority,
        systemProgram: SystemProgram.programId,
        ...eventAccounts(ref.program),
      })
      .instruction()
    return {
      group: ref.group,
      items: [single(ix, signerRole(group.owner, authority), authority, allowlist)],
      judge: { scope: 'none' },
      expected: { [`allowlist.${allowlist.toBase58()}.exists`]: false },
      extra,
    }
  }

  /** The list a proposal creates. */
  protected fromInstructions(
    ref: ParsedPoolGroupRef,
    instructions: readonly TransactionInstruction[],
    guardOptions: PoolGroupGuardOptions,
  ): ParsedCreateAllowlist {
    const [one] = decodeOne(this.name, instructions, ['createAllowlist'])
    return {
      ...proposalBase(ref, one!.ix.keys[2]!.pubkey, guardOptions),
      listId: keyField(this.name, one!.data, 'params', 'listId'),
      enabled: field(one!.data, 'params', 'enabled') === true,
      admin: keyField(this.name, one!.data, 'params', 'admin'),
    }
  }
}

type ParsedCreateBlocklist = ParsedPoolGroupWrite & { blocklistId: PublicKey; admin: PublicKey }

/** Creates a blocklist shared by every pool group of the program (anyone pays). */
export class CreatePoolGroupBlocklist extends PoolGroupWriteOperation<
  CreatePoolGroupBlocklistParams,
  ParsedCreateBlocklist,
  CreatePoolGroupListResult
> {
  readonly name = 'createPoolGroupBlocklist'

  /** @throws {@link CCTParamsInvalidError} if a param is invalid */
  protected override prepare(
    params: SolanaGenerateParams<CreatePoolGroupBlocklistParams>,
  ): ParsedCreateBlocklist {
    const program = parsePoolGroupProgram(this.name, params)
    return {
      ...parseWriteBase(this.name, program, { ...params, authority: params.creator }),
      blocklistId: listIdOf(this.name, 'blocklistId', params.blocklistId),
      admin: parsePublicKey(this.name, 'admin', params.admin),
    }
  }

  /**
   * `create_blocklist` at `[BLOCKLIST_SEED, creator, blocklistId]`.
   * @throws {@link CCTParamsInvalidError} if the list exists
   */
  protected async plan(
    chain: SolanaChain,
    parsed: StagedPoolGroupWrite<ParsedCreateBlocklist>,
  ): Promise<PoolGroupWritePlan<CreatePoolGroupListResult>> {
    const creator = parsed.authority
    const blocklist = poolGroupPdas.blocklist(parsed.program, creator, parsed.blocklistId)
    const [existing] = await getMultipleAccountsInfoPaged(chain.connection, [blocklist])
    const extra = { listAddress: blocklist.toBase58(), listId: parsed.blocklistId.toBase58() }
    if (existing) {
      // a create that landed unconfirmed: the same list (id, admin) is done (S4 review m4)
      if (decodeOwned('blocklist', existing, blocklist, parsed.program).admin.equals(parsed.admin))
        return {
          group: blocklist,
          items: [],
          judge: null,
          expected: { [`blocklist.${blocklist.toBase58()}.exists`]: true },
          extra,
        }
      throw new CCTParamsInvalidError(
        this.name,
        'blocklistId',
        `a blocklist exists at ${blocklist.toBase58()} with another admin`,
      )
    }
    const ix = await createPoolGroupProgram(chain, parsed.program, parsed.payer)
      .methods.createBlocklist({ blocklistId: parsed.blocklistId, admin: parsed.admin })
      .accountsStrict({
        blocklist,
        creator,
        systemProgram: SystemProgram.programId,
        ...eventAccounts(parsed.program),
      })
      .instruction()
    return {
      group: blocklist,
      items: [single(ix, 'payer', creator, blocklist)],
      judge: { scope: 'none' },
      expected: { [`blocklist.${blocklist.toBase58()}.exists`]: false },
      extra,
    }
  }

  /** Not re-checked (no pool group). */
  protected fromInstructions(): ParsedCreateBlocklist {
    return notRecheckable(this.name)
  }
}

// ─── list entries and admins ─────────────────────────────────────────────────────────────────

type ListEntry = { kind: 'add' | 'remove'; bytes: Buffer; pda: PublicKey }
type ParsedListUpdates = ParsedPoolGroupWrite & { list: PublicKey; add: string[]; remove: string[] }

/** An address as list bytes: a base58 key (32 bytes) or `0x` hex of any family (blocklists). */
function listBytes(operation: string, param: string, value: unknown, allowlist: boolean): Buffer {
  if (typeof value === 'string' && isHexString(value) && value.length > 2) {
    if (allowlist)
      throw new CCTParamsInvalidError(
        operation,
        param,
        'an allowlist holds Solana senders (base58 keys)',
      )
    return Buffer.from(getBytes(value))
  }
  return parsePublicKey(operation, param, value).toBuffer()
}

/** Adds and removes list entries; existing adds and absent removes are dropped. */
export class ApplyPoolGroupListUpdates extends PoolGroupWriteOperation<
  ApplyPoolGroupListUpdatesParams,
  ParsedListUpdates
> {
  readonly name = 'applyPoolGroupListUpdates'

  /** @throws {@link CCTParamsInvalidError} if a param is invalid */
  protected override prepare(
    params: SolanaGenerateParams<ApplyPoolGroupListUpdatesParams>,
  ): ParsedListUpdates {
    const program = parsePoolGroupProgram(this.name, params)
    const asList = (name: 'add' | 'remove'): string[] => {
      const v: unknown = params[name]
      if (v === undefined) return []
      if (!Array.isArray(v) || v.some((x) => typeof x !== 'string'))
        throw new CCTParamsInvalidError(this.name, name, 'must be an array of addresses')
      return v
    }
    const add = asList('add')
    const remove = asList('remove')
    if (!add.length && !remove.length)
      throw new CCTParamsInvalidError(this.name, 'add', 'give add, remove or both')
    return {
      ...parseWriteBase(this.name, program, params),
      list: parsePublicKey(this.name, 'list', params.list),
      add,
      remove,
    }
  }

  /**
   * `apply_list_updates`, as many entries per instruction as fit (adds, then removes). The admin
   * pays the entries' rent and receives it back on removal.
   * @throws {@link CCTParamsInvalidError} if the list is not a hook list of the program, `authority`
   *   is not its admin, or an address is malformed for the list
   */
  protected async plan(
    chain: SolanaChain,
    parsed: StagedPoolGroupWrite<ParsedListUpdates>,
  ): Promise<PoolGroupWritePlan<object>> {
    const { program, authority, list } = parsed
    const info = await readHookList(this.name, chain, program, list, 'list')
    if (info.admin !== authority.toBase58())
      throw new CCTParamsInvalidError(
        this.name,
        'authority',
        `${authority.toBase58()} is not the list admin (${info.admin}), who signs apply_list_updates`,
      )
    const allowlist = info.kind === 'allowlist'
    const entryOf = (kind: ListEntry['kind'], v: string, i: number): ListEntry => {
      const bytes = listBytes(this.name, `${kind}[${i}]`, v, allowlist)
      const pda = allowlist
        ? poolGroupPdas.allowlistEntry(program, list, new PublicKey(bytes))
        : poolGroupPdas.blocklistEntry(program, list, blocklistKey(bytes))
      return { kind, bytes, pda }
    }
    const unique = (entries: ListEntry[]) => [
      ...new Map(entries.map((e) => [e.pda.toBase58(), e])).values(),
    ]
    const adds = unique(parsed.add.map((v, i) => entryOf('add', v, i)))
    const removes = unique(parsed.remove.map((v, i) => entryOf('remove', v, i)))
    const clash = adds.find((a) => removes.some((r) => r.pda.equals(a.pda)))
    if (clash)
      throw new CCTParamsInvalidError(
        this.name,
        'remove',
        `${clash.pda.toBase58()} is both added and removed`,
      )
    const infos = await getMultipleAccountsInfoPaged(chain.connection, [
      ...adds.map((e) => e.pda),
      ...removes.map((e) => e.pda),
    ])
    const listed = (i: number) => !!infos[i]?.owner.equals(program)
    const entries = [
      ...adds.filter((_, i) => !listed(i)),
      ...removes.filter((_, i) => listed(adds.length + i)),
    ]
    const expected = {
      [`list.${list.toBase58()}.admin`]: info.admin,
      [`list.${list.toBase58()}.entries`]: entries.map((e) => [e.kind, e.pda.toBase58()]),
    }
    const group = listGroup(info, list)
    if (!entries.length) return { group, items: [], judge: null, expected, extra: {} }
    const client = createPoolGroupProgram(chain, program, parsed.payer)
    const build = (chunk: ListEntry[]) => {
      const a = chunk.filter((e) => e.kind === 'add')
      const r = chunk.filter((e) => e.kind === 'remove')
      return client.methods
        .applyListUpdates({ adds: a.map((e) => e.bytes), removes: r.map((e) => e.bytes) })
        .accountsStrict({
          list,
          admin: authority,
          systemProgram: SystemProgram.programId,
          ...eventAccounts(program),
        })
        .remainingAccounts(
          [...a, ...r].map((e): AccountMeta => ({
            pubkey: e.pda,
            isSigner: false,
            isWritable: true,
          })),
        )
        .instruction()
    }
    const items = await fittedItems(this.name, chain, parsed, entries, build, {
      signerRoles: { [authority.toBase58()]: 'list-admin' },
      describe: (e) => `the entry ${e.pda.toBase58()}`,
    })
    return { group, items, judge: { scope: 'none' }, judgeEach: true, expected, extra: {} }
  }

  /** The list's group (read from the list). */
  protected override proposalGroupOf(chain: SolanaChain, ix: TransactionInstruction) {
    return listProposalGroup(this.name, chain, ix)
  }

  /** The adds and removes a proposal writes (allowlist keys as base58, blocklist bytes as hex). */
  protected fromInstructions(
    ref: ParsedPoolGroupRef,
    instructions: readonly TransactionInstruction[],
    guardOptions: PoolGroupGuardOptions,
  ): ParsedListUpdates {
    const ixs = decodeOne(this.name, instructions, ['applyListUpdates'], false)
    const first = ixs[0]!
    const spell = (v: unknown) => {
      const bytes = Buffer.from(v instanceof Uint8Array ? v : [])
      return bytes.length === 32 ? new PublicKey(bytes).toBase58() : `0x${bytes.toString('hex')}`
    }
    const list = (name: 'adds' | 'removes') =>
      ixs.flatMap((d) => {
        const v = field(d.data, 'params', name)
        return Array.isArray(v) ? v.map(spell) : []
      })
    return {
      payer: first.ix.keys[1]!.pubkey,
      authority: first.ix.keys[1]!.pubkey,
      program: ref.program,
      guardOptions,
      list: first.ix.keys[0]!.pubkey,
      add: list('adds'),
      remove: list('removes'),
    }
  }
}

type ParsedListAdmin = ParsedPoolGroupWrite & {
  list: PublicKey
  proposedAdmin?: PublicKey
  poolGroup?: PublicKey
}

/** Proposes a new list admin (the admin, or the pool group owner for an allowlist). */
export class TransferPoolGroupListAdmin extends PoolGroupWriteOperation<
  TransferPoolGroupListAdminParams,
  ParsedListAdmin
> {
  readonly name = 'transferPoolGroupListAdmin'

  /** @throws {@link CCTParamsInvalidError} if a param is invalid */
  protected override prepare(
    params: SolanaGenerateParams<TransferPoolGroupListAdminParams>,
  ): ParsedListAdmin {
    const program = parsePoolGroupProgram(this.name, params)
    const poolGroup = parseOptionalPublicKey(this.name, 'poolGroupAddress', params.poolGroupAddress)
    return {
      ...parseWriteBase(this.name, program, params),
      list: parsePublicKey(this.name, 'list', params.list),
      proposedAdmin: parsePublicKey(this.name, 'proposedAdmin', params.proposedAdmin),
      ...(poolGroup && { poolGroup }),
    }
  }

  /**
   * `transfer_list_admin`; the pool group is passed only when its owner signs for an allowlist.
   * @throws {@link CCTParamsInvalidError} if `authority` is neither the admin nor (for an allowlist)
   *   its pool group's owner
   */
  protected async plan(
    chain: SolanaChain,
    parsed: StagedPoolGroupWrite<ParsedListAdmin>,
  ): Promise<PoolGroupWritePlan<object>> {
    const { program, authority, list } = parsed
    const info = await readHookList(this.name, chain, program, list, 'list')
    let group: PublicKey | null = null
    let role: 'list-admin' | 'pool-group-owner' = 'list-admin'
    if (info.admin !== authority.toBase58()) {
      // the list was decoded once (S4 review m6)
      const owningGroup = info.poolGroupAddress ? new PublicKey(info.poolGroupAddress) : undefined
      if (parsed.poolGroup && owningGroup && !parsed.poolGroup.equals(owningGroup))
        throw new CCTParamsInvalidError(
          this.name,
          'poolGroupAddress',
          `the allowlist belongs to ${owningGroup.toBase58()}, not ${parsed.poolGroup.toBase58()}`,
        )
      const owner = owningGroup
        ? (await readPoolGroup(this.name, chain, { program, group: owningGroup })).group.owner
        : undefined
      if (!owningGroup || !owner?.equals(authority))
        throw new CCTParamsInvalidError(
          this.name,
          'authority',
          `${authority.toBase58()} is not the list admin (${info.admin})${owningGroup ? ` nor the owner of its pool group ${owningGroup.toBase58()}` : ''}, who sign transfer_list_admin`,
        )
      group = owningGroup
      role = 'pool-group-owner'
    }
    const ix = await createPoolGroupProgram(chain, program, parsed.payer)
      .methods.transferListAdmin({ proposedAdmin: parsed.proposedAdmin! })
      .accountsStrict({ list, authority, group, ...eventAccounts(program) })
      .instruction()
    return {
      group: listGroup(info, list),
      items: [single(ix, role, authority)],
      judge: { scope: 'none' },
      expected: {
        [`list.${list.toBase58()}.admin`]: info.admin,
        [`list.${list.toBase58()}.proposedAdmin`]: info.proposedAdmin,
      },
      extra: {},
    }
  }

  /** The list's group (read from the list). */
  protected override proposalGroupOf(chain: SolanaChain, ix: TransactionInstruction) {
    return listProposalGroup(this.name, chain, ix)
  }

  /** The admin a proposal proposes, and the group its owner signs for. */
  protected fromInstructions(
    ref: ParsedPoolGroupRef,
    instructions: readonly TransactionInstruction[],
    guardOptions: PoolGroupGuardOptions,
  ): ParsedListAdmin {
    const [one] = decodeOne(this.name, instructions, ['transferListAdmin'])
    const authority = one!.ix.keys[1]!.pubkey
    const poolGroup = one!.ix.keys[2]?.pubkey
    return {
      payer: authority,
      authority,
      program: ref.program,
      guardOptions,
      list: one!.ix.keys[0]!.pubkey,
      proposedAdmin: keyField(this.name, one!.data, 'params', 'proposedAdmin'),
      ...(poolGroup && !poolGroup.equals(ref.program) && { poolGroup }),
    }
  }
}

/** Accepts list administration (the proposed admin). */
export class AcceptPoolGroupListAdmin extends PoolGroupWriteOperation<
  AcceptPoolGroupListAdminParams,
  ParsedListAdmin
> {
  readonly name = 'acceptPoolGroupListAdmin'

  /** @throws {@link CCTParamsInvalidError} if a param is invalid */
  protected override prepare(
    params: SolanaGenerateParams<AcceptPoolGroupListAdminParams>,
  ): ParsedListAdmin {
    const program = parsePoolGroupProgram(this.name, params)
    return {
      ...parseWriteBase(this.name, program, params),
      list: parsePublicKey(this.name, 'list', params.list),
    }
  }

  /**
   * `accept_list_admin`.
   * @throws {@link CCTParamsInvalidError} if `authority` is not the proposed admin
   */
  protected async plan(
    chain: SolanaChain,
    parsed: StagedPoolGroupWrite<ParsedListAdmin>,
  ): Promise<PoolGroupWritePlan<object>> {
    const { program, authority, list } = parsed
    const info = await readHookList(this.name, chain, program, list, 'list')
    if (info.proposedAdmin !== authority.toBase58())
      throw new CCTParamsInvalidError(
        this.name,
        'authority',
        `${authority.toBase58()} is not the proposed admin (${info.proposedAdmin ?? 'none'}): propose it with transferPoolGroupListAdmin first`,
      )
    const ix = await createPoolGroupProgram(chain, program, parsed.payer)
      .methods.acceptListAdmin()
      .accountsStrict({ list, authority, group: null, ...eventAccounts(program) })
      .instruction()
    return {
      group: listGroup(info, list),
      items: [single(ix, 'list-admin', authority)],
      judge: { scope: 'none' },
      expected: { [`list.${list.toBase58()}.proposedAdmin`]: info.proposedAdmin },
      extra: {},
    }
  }

  /** The list's group (read from the list). */
  protected override proposalGroupOf(chain: SolanaChain, ix: TransactionInstruction) {
    return listProposalGroup(this.name, chain, ix)
  }

  /** The proposed admin who accepts. */
  protected fromInstructions(
    ref: ParsedPoolGroupRef,
    instructions: readonly TransactionInstruction[],
    guardOptions: PoolGroupGuardOptions,
  ): ParsedListAdmin {
    const [one] = decodeOne(this.name, instructions, ['acceptListAdmin'])
    const authority = one!.ix.keys[1]!.pubkey
    return {
      payer: authority,
      authority,
      program: ref.program,
      guardOptions,
      list: one!.ix.keys[0]!.pubkey,
    }
  }
}

// ─── SECURITY hooks: lists and the policy engine ─────────────────────────────────────────────

type ParsedHookConfig = ParsedGroupWrite & {
  target: Target
  allowlist?: PublicKey | null
  blocklist?: PublicKey | null
  /** 2i P-H a12: an external blocklist (`ExternalBlocklistRef`). */
  external?: { program: PublicKey; list: PublicKey; entries: boolean; rawEntry: boolean }
}

/** Parses `externalBlocklist` (2i a12). @internal */
export function parseExternalBlocklist(
  operation: string,
  value: unknown,
): ParsedHookConfig['external'] {
  if (value === undefined) return undefined
  if (typeof value !== 'object' || value === null)
    throw new CCTParamsInvalidError(operation, 'externalBlocklist', 'must be an object')
  const at = (k: string): unknown => Reflect.get(value, k)
  for (const k of ['entries', 'rawEntry'])
    if (at(k) !== undefined && typeof at(k) !== 'boolean')
      throw new CCTParamsInvalidError(operation, `externalBlocklist.${k}`, 'must be a boolean')
  return {
    program: parsePublicKey(operation, 'externalBlocklist.program', at('program')),
    list: parsePublicKey(operation, 'externalBlocklist.list', at('list')),
    entries: at('entries') === true,
    rawEntry: at('rawEntry') === true,
  }
}

/** The target's hook (decoded), or none. */
const hookOf = (t: ReadTarget) => {
  const hook = t.sections.security.hook
  return hook ? decodeHookConfig(hook) : { allowlist: null, blocklist: null, policyEngine: null }
}

/** Parses an optional list: `undefined` keeps it, `null` removes it. @internal */
export function optionalList(
  operation: string,
  param: string,
  value: unknown,
): PublicKey | null | undefined {
  if (value === undefined || value === null) return value
  return parsePublicKey(operation, param, value)
}

/** Sets a SECURITY target's allowlist and blocklist; applies at once. */
export class SetPoolGroupHookConfig extends PoolGroupWriteOperation<
  SetPoolGroupHookConfigParams,
  ParsedHookConfig
> {
  readonly name = 'setPoolGroupHookConfig'

  /** @throws {@link CCTParamsInvalidError} if a param is invalid or sets nothing */
  protected override prepare(
    params: SolanaGenerateParams<SetPoolGroupHookConfigParams>,
  ): ParsedHookConfig {
    const external = parseExternalBlocklist(this.name, params.externalBlocklist)
    if (params.allowlist === undefined && params.blocklist === undefined && !external)
      throw new CCTParamsInvalidError(
        this.name,
        'allowlist',
        'give allowlist, blocklist (or externalBlocklist) or both',
      )
    if (external && params.blocklist !== undefined)
      throw new CCTParamsInvalidError(
        this.name,
        'blocklist',
        'give blocklist or externalBlocklist, not both',
      )
    const allowlist = optionalList(this.name, 'allowlist', params.allowlist)
    const blocklist = optionalList(this.name, 'blocklist', params.blocklist)
    return {
      ...parseGroupWrite(this.name, params),
      target: parseTarget(this.name, params),
      ...(allowlist !== undefined && { allowlist }),
      ...(blocklist !== undefined && { blocklist }),
      ...(external && { external }),
    }
  }

  /**
   * `set_hook_config`, merged over the target's current lists. Nothing is built when they already
   * hold.
   * @throws {@link CCTParamsInvalidError} if `authority` may not make the change (an allowlist
   *   change: `CONFIG_ROLE`, `POLICY_ROLE` or `SECURITY_ROLE`; a blocklist-only change: those or
   *   the owner), the target still inherits SECURITY, the
   *   allowlist is not an enabled allowlist of this pool group, or the blocklist is not one
   */
  protected async plan(
    chain: SolanaChain,
    parsed: StagedPoolGroupWrite<ParsedHookConfig>,
  ): Promise<PoolGroupWritePlan<object>> {
    const { ref, authority, target } = parsed
    const t = await readTarget(this.name, chain, ref, target)
    if (t.inherits)
      throw new CCTParamsInvalidError(
        this.name,
        'remoteChainSelector',
        `the record ${targetName(target)} still inherits SECURITY from its default (SecurityInheritsDefault): set the hook on the default, or detach the record with a targeted schedule first`,
      )
    const current = hookOf(t)
    const { external } = parsed
    if (external)
      requireStage(parsed.programStage, '2i', ref.program, this.name, 'externalBlocklist')
    // a12: the record's blocklist is the commitment to (program, list), created if missing; it
    // leads the records with the list, its program and the system program
    const commitment = external
      ? poolGroupPdas.externalBlocklist(ref.program, external.program, external.list)
      : undefined
    const externalMetas: AccountMeta[] =
      external && commitment
        ? [
            { pubkey: commitment, isSigner: false, isWritable: true },
            { pubkey: external.list, isSigner: false, isWritable: false },
            { pubkey: external.program, isSigner: false, isWritable: false },
            { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
          ]
        : []
    const next = {
      allowlist:
        parsed.allowlist === undefined ? current.allowlist : (parsed.allowlist?.toBase58() ?? null),
      blocklist: commitment
        ? commitment.toBase58()
        : parsed.blocklist === undefined
          ? current.blocklist
          : (parsed.blocklist?.toBase58() ?? null),
    }
    // hooks.rs set_hook_config: `policy_gate(SECURITY)`, or the owner (EVM hooks owner
    // `setBlocklist`) when the allowlist pointer stays (D8)
    if (!(isGroupOwner(t.group, authority) && current.allowlist === next.allowlist))
      requireGate(
        this.name,
        t.group,
        authority,
        policyRole('SECURITY_ROLE'),
        current.allowlist === next.allowlist
          ? 'set_hook_config (the owner may also change the blocklist)'
          : 'set_hook_config (an allowlist change)',
      )
    if (next.allowlist) {
      const list = await readHookList(
        this.name,
        chain,
        ref.program,
        new PublicKey(next.allowlist),
        'allowlist',
      )
      const [account] = await getMultipleAccountsInfoPaged(chain.connection, [
        new PublicKey(next.allowlist),
      ])
      if (list.kind !== 'allowlist' || !list.enabled)
        throw new CCTParamsInvalidError(
          this.name,
          'allowlist',
          `${next.allowlist} is not an enabled allowlist (AllowlistDisabled)`,
        )
      if (
        !account ||
        !decodeOwned('allowlist', account, new PublicKey(next.allowlist), ref.program).group.equals(
          ref.group,
        )
      )
        throw new CCTParamsInvalidError(
          this.name,
          'allowlist',
          `${next.allowlist} is an allowlist of another pool group`,
        )
    }
    // the record keeps its external list (M4): same commitment, `HOOK_FLAG_EXTERNAL_BLOCKLIST` set
    const keptExternal =
      !external &&
      !!next.blocklist &&
      next.blocklist === current.blocklist &&
      (t.sections.security.hookFlags & HOOK_FLAG_EXTERNAL_BLOCKLIST) !== 0
    // a pool blocklist the write names is checked; a kept one (maybe an external commitment) is not
    if (next.blocklist && !commitment && next.blocklist !== current.blocklist) {
      const list = await readHookList(
        this.name,
        chain,
        ref.program,
        new PublicKey(next.blocklist),
        'blocklist',
      )
      if (list.kind !== 'blocklist')
        throw new CCTParamsInvalidError(
          this.name,
          'blocklist',
          `${next.blocklist} is not a blocklist`,
        )
    }
    const expected = securityExpected(target, t)
    if (!external && next.allowlist === current.allowlist && next.blocklist === current.blocklist)
      return { group: ref.group, items: [], judge: null, expected, extra: {} }
    const key = (v: string | null) => (v ? new PublicKey(v) : null)
    const ix = await createPoolGroupProgram(chain, ref.program, parsed.payer)
      .methods.setHookConfig({
        ...targetArgs(target),
        allowlist: key(next.allowlist),
        blocklist: key(next.blocklist),
        // 2i P-H a12 (appended: a 2h program ignores the trailing `None`)
        external: external ?? null,
      })
      .accountsStrict({
        group: ref.group,
        authority,
        allowlist: key(next.allowlist),
        // review A M1: an external list (new, or kept: M4) is no `Blocklist` account; the program
        // finds the commitment among the remaining accounts, or keeps it by its flags
        blocklist: external || keptExternal ? null : key(next.blocklist),
        ...eventAccounts(ref.program),
      })
      .remainingAccounts([...externalMetas, ...t.metas])
      .instruction()
      // the authority pays a new commitment: writable
      .then((built) => (external ? withWritableKey(built, authority) : built))
    return {
      group: ref.group,
      items: [
        single(
          await withTargetPage(chain, parsed, this.name, t, ix),
          signerRole(t.group.owner, authority),
          authority,
        ),
      ],
      ...(t.pagedBegin && { pagedBegin: t.pagedBegin }),
      judge: { failsClosedSeverity: 'error' },
      expected,
      extra: {},
    }
  }

  /** The exact lists a proposal sets. */
  protected fromInstructions(
    ref: ParsedPoolGroupRef,
    instructions: readonly TransactionInstruction[],
    guardOptions: PoolGroupGuardOptions,
  ): ParsedHookConfig {
    const [one] = decodeOne(this.name, instructions, ['setHookConfig'])
    const list = (name: string) => {
      const v = field(one!.data, 'params', name)
      return v instanceof PublicKey ? v : null
    }
    const external = field(one!.data, 'params', 'external')
    const program = field(external, 'program')
    const listKey = field(external, 'list')
    return {
      ...proposalBase(ref, one!.ix.keys[1]!.pubkey, guardOptions),
      target: targetOf(one!.data),
      allowlist: list('allowlist'),
      ...(program instanceof PublicKey && listKey instanceof PublicKey
        ? {
            external: {
              program,
              list: listKey,
              entries: field(external, 'entries') === true,
              rawEntry: field(external, 'rawEntry') === true,
            },
          }
        : { blocklist: list('blocklist') }),
    }
  }
}

type ParsedEngine = ParsedGroupWrite & {
  target: Target
  engine: {
    program: PublicKey
    staticAccounts: PublicKey[]
    writableStatics: number
    onSend: boolean
    onReceive: boolean
  } | null
  skipDetach: boolean
  /** `engine.providesPoolData` was omitted (a read-then-write that drops it is warned, S9a review). */
  providerOmitted?: boolean
  /** M4: the live lanes the caller lists as turning to the provider, exact. */
  providerAcknowledged?: PoolGroupLaneKey[]
  /** M4: every lane accepted. */
  confirmProvider?: boolean
  /** Q8: the provider's largest answer, after the marker. */
  expectedPoolDataBytes?: number
  /** Simulate one send per provider lane against the new config (S9e). */
  simulateProviderSends?: boolean
}

type ParsedEngineConfig = NonNullable<ParsedEngine['engine']>

/** The budget and nonce an engine write's lock guard counts with. @internal */
export function engineTx(parsed: { budget?: SolanaTxBudget; durableNonces?: readonly unknown[] }): {
  budget?: SolanaTxBudget
  durableNonce: boolean
} {
  return {
    ...(parsed.budget && { budget: parsed.budget }),
    durableNonce: !!parsed.durableNonces?.length,
  }
}

/**
 * Whether a swap detaches the old engine (`detached`, `groups/hooks.rs:605-620` at
 * chainlink-ccip-solana-2h 5c03c42): there is one, `skipDetach` is off, and the new config is not
 * the same engine instance (same program and static accounts: an engine keys its state by them, so
 * a new config of it, such as the provider bit flipped, keeps it attached). Pure.
 * @internal
 */
export function engineDetached(
  old: ParsedEngineConfig | null,
  next: ParsedEngineConfig | null,
  skipDetach: boolean,
): boolean {
  if (!old || skipDetach) return false
  // 2i a13: the same instance in the same signer mode (a flip detaches the 2h signer's attach)
  return !(
    next &&
    sameEngineInstance(old, next) &&
    (next.writableStatics & ENGINE_SCOPED_AUTHORITY) ===
      (old.writableStatics & ENGINE_SCOPED_AUTHORITY)
  )
}

/**
 * The program's count for a swap that detaches (`engine_swap_accounts`, `base-token-pool/src/
 * groups.rs:495-509` at 5c03c42): the group writer's 4, the records, the hook authority, the
 * distinct programs and statics of both engines, and the compute-budget program. Pure.
 * @internal
 */
export function engineSwapAccounts(
  records: number,
  old: ParsedEngineConfig,
  next: ParsedEngineConfig | null,
): number {
  const keys = new Set(
    [old, ...(next ? [next] : [])].flatMap((e) => [e.program, ...e.staticAccounts].map(String)),
  )
  // 2i a13 (`engine_swap_accounts` at 6b40498): two signers when the engines sign apart (a scoped
  // signer is per engine program; the 2h one is the group's)
  const signer = (e: ParsedEngineConfig) =>
    e.writableStatics & ENGINE_SCOPED_AUTHORITY ? e.program.toBase58() : null
  const authorities = 1 + (next && signer(next) !== signer(old) ? 1 : 0)
  return 4 + records + authorities + keys.size + 1
}

/**
 * The lock-budget guard of an engine write (design S9 §2.8, M5): the transaction's locks as the
 * packer counts them, within the packer's limit for the budget ({@link transactionLockBudget}:
 * wallet, 64 with the compute budget and any durable nonce; Squads, 64 less the 7 execute
 * accounts and one per lookup table). Refused before any send, with the program's count
 * (`EngineSwapTooManyAccounts` backstops a swap with detach) and the fixes, so the packer's generic
 * refusal is never the one a caller sees (S9e review m1).
 * @returns the locks counted
 * @throws {@link CCTParamsInvalidError} above the limit
 * @internal
 */
export function requireEngineSwapFits(
  operation: string,
  ix: TransactionInstruction,
  payer: PublicKey,
  tx: { budget?: SolanaTxBudget; durableNonce?: boolean },
  swap: {
    records: number
    old: ParsedEngineConfig | null
    next: ParsedEngineConfig | null
    detached: boolean
  },
): number {
  const { locks, maxLocks, squads, tables } = transactionLockBudget(
    payer,
    [ix],
    tx.budget,
    !!tx.durableNonce,
  )
  if (locks <= maxLocks) return locks
  const detaching = swap.detached && !!swap.old
  const program = detaching ? engineSwapAccounts(swap.records, swap.old!, swap.next) : null
  const over = `the engine write needs ${locks} account locks, above the ${maxLocks} ${squads ? `a Squads vault transaction leaves (Solana's 64, less the ${SQUADS_EXECUTE_LOCKS} execute accounts and ${tables} lookup table(s))` : "of Solana's 64 a transaction allows"}`
  // S9c review minor 3: the detach fixes help only when the old engine's detach is in the write
  if (!detaching)
    throw new CCTParamsInvalidError(
      operation,
      'engine',
      `${over}, with no old engine detached (${swap.records} record(s) and the new engine's accounts alone): pass fewer of the engine's static accounts, write the engine on fewer records (a named policy instead of the group default)${squads ? ', or send it outside Squads' : ''}`,
      { context: { locks } },
    )
  throw new CCTParamsInvalidError(
    operation,
    'skipDetach',
    `${over} (the program counts ${program}: 4 + ${swap.records} records + the hook authority + the engines' distinct keys + the compute budget; EngineSwapTooManyAccounts): pass skipDetach: true (the old engine keeps its attach record), set a new config of the same engine instance (no detach), or remove the engine (engine: null) and then set the new one, pausing the affected lanes for the window without an engine`,
    { context: { locks } },
  )
}

/**
 * M4: turning a provider on is make-fail for every live lane drawing SECURITY from the target (each
 * send then depends on the engine's answer): refused unless `confirmProvider`, or the list names
 * exactly the lanes (paused lanes are not listed). Pure.
 * @throws {@link CCTParamsInvalidError} (param `acknowledgeProviderLanes`) otherwise
 * @internal
 */
export function requireProviderLanesAcknowledged(
  operation: string,
  judgement: Pick<PoolGroupJudgement, 'providerOn'> | null,
  acknowledged: readonly PoolGroupLaneKey[],
  confirm: boolean,
  param = 'acknowledgeProviderLanes',
): PoolGroupLaneKey[] {
  const lanes = judgement?.providerOn ?? []
  if (confirm) return lanes
  const listed = new Set(acknowledged.map(laneId))
  const missing = lanes.filter((l) => !listed.has(laneId(l)))
  if (missing.length)
    throw new CCTParamsInvalidError(
      operation,
      param,
      `the write makes ${missing.length} live lane(s) draw pool data from the engine on every send: ${missing.map(laneId).join(', ')}. A send whose engine returns no data, or data without the 0x01 marker, fails EnginePoolDataMissing: ${param === 'acknowledgeProviderLanes' ? 'list exactly these lanes in acknowledgeProviderLanes, or pass confirmProvider: true' : `pass ${param}: true`}`,
      { context: { lanes: missing } },
    )
  const on = new Set(lanes.map(laneId))
  const extra = acknowledged.filter((l) => !on.has(laneId(l)))
  if (extra.length)
    throw new CCTParamsInvalidError(
      operation,
      param,
      `lists ${extra.map(laneId).join(', ')}, which the write does not turn to the provider: the list is exact`,
      { context: { lanes: extra } },
    )
  return lanes
}

/** Parses the M4 inputs of an engine write. @internal */
export function parseProviderInputs(
  operation: string,
  params: {
    acknowledgeProviderLanes?: unknown
    confirmProvider?: unknown
    expectedPoolDataBytes?: unknown
  },
): Pick<ParsedEngine, 'providerAcknowledged' | 'confirmProvider' | 'expectedPoolDataBytes'> {
  if (params.confirmProvider !== undefined && typeof params.confirmProvider !== 'boolean')
    throw new CCTParamsInvalidError(operation, 'confirmProvider', 'must be a boolean')
  const n = params.expectedPoolDataBytes
  if (n !== undefined && (typeof n !== 'number' || !Number.isInteger(n) || n < 0 || n > 512))
    throw new CCTParamsInvalidError(
      operation,
      'expectedPoolDataBytes',
      'must be an integer from 0 to 512 (MAX_ENGINE_POOL_DATA_LEN)',
    )
  return {
    providerAcknowledged: parseLaneKeys(
      operation,
      'acknowledgeProviderLanes',
      params.acknowledgeProviderLanes,
    ),
    confirmProvider: params.confirmProvider === true,
    ...(n !== undefined && { expectedPoolDataBytes: n as number }),
  }
}

/**
 * The warning when a write turns an existing provider off only because `providesPoolData` was
 * omitted (S9a review minor): the old engine had bit 7, the new one omits the field. Pure.
 * @internal
 */
export function providerDroppedFinding(
  oldWritableStatics: number | null,
  omitted: boolean,
  newWritableStatics: number | null,
  where: string,
): MultiTokenPoolLaneFinding | null {
  if (!omitted || oldWritableStatics === null || newWritableStatics === null) return null
  if ((oldWritableStatics & ENGINE_PROVIDES_POOL_DATA) === 0) return null
  if ((newWritableStatics & ENGINE_PROVIDES_POOL_DATA) !== 0) return null
  return {
    check: 'PROVIDER_DROPPED',
    severity: 'warning',
    tokenAddress: '',
    remoteChainSelector: 0n,
    reason: `the policy engine of ${where} provides pool data today, and the write omits engine.providesPoolData, so the provider is turned off: the lanes' sends stop carrying the engine's pool data. Pass providesPoolData: true to keep it`,
  }
}

/**
 * Parses a policy engine: its program (not a deny-listed one), at most 4 static accounts, writable
 * ones by index (a bitmask), and the two hook points.
 * @throws {@link CCTParamsInvalidError} otherwise
 * @internal
 */
export function parseEngine(
  operation: string,
  program: PublicKey,
  value: unknown,
): ParsedEngine['engine'] {
  if (value === null) return null
  if (typeof value !== 'object')
    throw new CCTParamsInvalidError(operation, 'engine', 'must be an engine, or null to remove it')
  const e = (k: keyof PoolGroupPolicyEngine): unknown => Reflect.get(value, k)
  const engineProgram = parsePublicKey(operation, 'engine.program', e('program'))
  if (engineProgram.equals(program) || NOT_ENGINES.includes(engineProgram.toBase58()))
    throw new CCTParamsInvalidError(
      operation,
      'engine.program',
      `${engineProgram.toBase58()} may not be a policy engine (EngineProgramNotAllowed)`,
    )
  const statics = e('staticAccounts')
  if (!Array.isArray(statics) || statics.length > MAX_ENGINE_STATIC_ACCOUNTS)
    throw new CCTParamsInvalidError(
      operation,
      'engine.staticAccounts',
      `must be an array of at most ${MAX_ENGINE_STATIC_ACCOUNTS} accounts (TooManyEngineAccounts)`,
    )
  const staticAccounts = statics.map((a: unknown, i) =>
    parsePublicKey(operation, `engine.staticAccounts[${i}]`, a),
  )
  const indices: unknown = e('writableStatics') ?? []
  if (
    !Array.isArray(indices) ||
    indices.some(
      (i: unknown) =>
        typeof i !== 'number' || !Number.isInteger(i) || i < 0 || i >= staticAccounts.length,
    )
  )
    throw new CCTParamsInvalidError(
      operation,
      'engine.writableStatics',
      'must list indices of staticAccounts',
    )
  const onSend = e('onSend')
  const onReceive = e('onReceive')
  if (typeof onSend !== 'boolean')
    throw new CCTParamsInvalidError(operation, 'engine.onSend', 'must be a boolean')
  if (typeof onReceive !== 'boolean')
    throw new CCTParamsInvalidError(operation, 'engine.onReceive', 'must be a boolean')
  const provides = e('providesPoolData') ?? false
  if (typeof provides !== 'boolean')
    throw new CCTParamsInvalidError(operation, 'engine.providesPoolData', 'must be a boolean')
  // `check_engine` (groups/hooks.rs:561-582 at 7b2843b): a provider is called both ways
  if (provides && !(onSend && onReceive))
    throw new CCTParamsInvalidError(
      operation,
      'engine.providesPoolData',
      'a pool-data provider must be called on send and on receive (ProviderNeedsBothDirections)',
    )
  const scoped = e('scopedAuthority') ?? false
  if (typeof scoped !== 'boolean')
    throw new CCTParamsInvalidError(operation, 'engine.scopedAuthority', 'must be a boolean')
  return {
    program: engineProgram,
    staticAccounts,
    writableStatics:
      indices.reduce((m: number, i: number) => m | (1 << i), 0) |
      (provides ? ENGINE_PROVIDES_POOL_DATA : 0) |
      (scoped ? ENGINE_SCOPED_AUTHORITY : 0),
    onSend,
    onReceive,
  }
}

/** An engine section's scope for its scoped hook authority (2i a13): the policy scope and chain. @internal */
export type EngineScope = { policy: PublicKey; chain: bigint }

/**
 * The scope of a SECURITY target's engine (`swap_engines`' `HookScope`): the default key for the
 * group's sections, the `Policy` for a named policy's; chain 0 for a default section. @internal
 */
export const targetEngineScope = (
  program: PublicKey,
  group: PublicKey,
  t: Target,
): EngineScope => ({
  policy:
    t.policyId === undefined ? PublicKey.default : poolGroupPdas.policy(program, group, t.policyId),
  chain: t.selector ?? 0n,
})

/**
 * The engine config a 2i program accepts for `next` over `old` (P-H Q5, `require_scoped`): a new
 * attachment is scoped (`ENGINE_SCOPED_AUTHORITY`); an edit of the same unscoped instance stays
 * unscoped unless `flip`. A 2h program has no scoped engines: `next` unchanged.
 * @internal
 */
export function scopedEngineFor<E extends ParsedEngineConfig | null>(
  stage: PoolGroupProgramStage,
  old: ParsedEngineConfig | null,
  next: E,
  flip = false,
): E {
  if (!stageAtLeast(stage, '2i') || !next || next.writableStatics & ENGINE_SCOPED_AUTHORITY)
    return next
  const editOfUnscoped =
    !!old && !(old.writableStatics & ENGINE_SCOPED_AUTHORITY) && sameEngineInstance(old, next)
  return editOfUnscoped && !flip
    ? next
    : { ...next, writableStatics: next.writableStatics | ENGINE_SCOPED_AUTHORITY }
}

/** The same engine instance: program and static accounts (an engine keys its state by them). */
const sameEngineInstance = (a: ParsedEngineConfig, b: ParsedEngineConfig): boolean =>
  a.program.equals(b.program) &&
  a.staticAccounts.length === b.staticAccounts.length &&
  a.staticAccounts.every((k, i) => k.equals(b.staticAccounts[i]!))

/**
 * The accounts an engine CPI (`attach`, `detach`) needs: its program, its signer (the group's hook
 * authority, or with `ENGINE_SCOPED_AUTHORITY` the scoped one of `scope`, 2i a13), its statics.
 * @internal
 */
export function engineMetas(
  program: PublicKey,
  group: PublicKey,
  engine: NonNullable<ParsedEngine['engine']>,
  scope: EngineScope = { policy: PublicKey.default, chain: 0n },
): AccountMeta[] {
  const signer =
    engine.writableStatics & ENGINE_SCOPED_AUTHORITY
      ? poolGroupPdas.scopedHookAuthority(program, group, engine.program, scope.policy, scope.chain)
      : poolGroupPdas.hookAuthority(program, group)
  return [
    { pubkey: engine.program, isSigner: false, isWritable: false },
    { pubkey: signer, isSigner: false, isWritable: false },
    ...engine.staticAccounts.map((pubkey, i) => ({
      pubkey,
      isSigner: false,
      isWritable: ((engine.writableStatics >> i) & 1) === 1,
    })),
  ]
}

/** Attaches, replaces or removes a SECURITY target's policy engine (the owner, or `CONFIG_ROLE`, `POLICY_ROLE` or `SECURITY_ROLE`). */
export class SetPoolGroupPolicyEngine extends PoolGroupWriteOperation<
  SetPoolGroupPolicyEngineParams,
  ParsedEngine,
  SetPoolGroupPolicyEngineResult
> {
  readonly name = 'setPoolGroupPolicyEngine'

  /** @throws {@link CCTParamsInvalidError} if a param is invalid */
  protected override prepare(
    params: SolanaGenerateParams<SetPoolGroupPolicyEngineParams>,
  ): ParsedEngine {
    const base = parseGroupWrite(this.name, params)
    if (params.skipDetach !== undefined && typeof params.skipDetach !== 'boolean')
      throw new CCTParamsInvalidError(this.name, 'skipDetach', 'must be a boolean')
    if (
      params.simulateProviderSends !== undefined &&
      typeof params.simulateProviderSends !== 'boolean'
    )
      throw new CCTParamsInvalidError(this.name, 'simulateProviderSends', 'must be a boolean')
    return {
      ...(params.simulateProviderSends && { simulateProviderSends: true }),
      ...base,
      target: parseTarget(this.name, params),
      engine: parseEngine(this.name, base.program, params.engine),
      skipDetach: params.skipDetach ?? false,
      providerOmitted:
        typeof params.engine === 'object' &&
        params.engine !== null &&
        params.engine.providesPoolData === undefined,
      ...parseProviderInputs(this.name, params),
    }
  }

  /**
   * `set_policy_engine`: the target's records, then the accounts of the new engine's `attach` and,
   * unless `skipDetach` or unchanged, the old engine's `detach` (both CPIs signed by the hook
   * authority).
   * @throws {@link CCTParamsInvalidError} if `authority` is neither the owner nor a `CONFIG_ROLE`, `POLICY_ROLE` or `SECURITY_ROLE` holder, the target still inherits
   *   SECURITY, or the engine program is not an executable program
   */
  protected async plan(
    chain: SolanaChain,
    parsed: StagedPoolGroupWrite<ParsedEngine>,
  ): Promise<PoolGroupWritePlan<SetPoolGroupPolicyEngineResult>> {
    const { ref, authority, target, engine: requested } = parsed
    let t = await readTarget(this.name, chain, ref, target)
    // 2i a6: `skip_detach` is the group owner's (or CONFIG's once renounced)
    if (parsed.skipDetach)
      requireSkipDetachAllowed(this.name, parsed.programStage, t.group, authority)
    // `policy_gate(SECURITY)` or the owner (EVM hooks owner `setPolicyEngine`, D8)
    if (!isGroupOwner(t.group, authority))
      requireGate(
        this.name,
        t.group,
        authority,
        policyRole('SECURITY_ROLE'),
        'set_policy_engine (or the pool group owner)',
      )
    if (t.inherits)
      throw new CCTParamsInvalidError(
        this.name,
        'remoteChainSelector',
        `the record ${targetName(target)} still inherits SECURITY from its default (SecurityInheritsDefault)`,
      )
    if (requested) {
      const [info] = await getMultipleAccountsInfoPaged(chain.connection, [requested.program])
      if (!info?.executable)
        throw new CCTParamsInvalidError(
          this.name,
          'engine.program',
          `${requested.program.toBase58()} is not an executable program (HookAccountMissing)`,
        )
    }
    const oldHook = t.sections.security.hook?.policyEngine ?? null
    const old = oldHook
      ? {
          program: oldHook.program,
          staticAccounts: oldHook.staticAccounts,
          writableStatics: oldHook.writableStatics,
          onSend: oldHook.onSend,
          onReceive: oldHook.onReceive,
        }
      : null
    // 2i a13: a new attachment is scoped (an edit of the same unscoped instance stays unscoped)
    const engine = scopedEngineFor(parsed.programStage, old, requested)
    const same = (a: typeof old, b: typeof old) =>
      JSON.stringify(
        a && { ...a, program: a.program.toBase58(), staticAccounts: a.staticAccounts.map(String) },
      ) ===
      JSON.stringify(
        b && { ...b, program: b.program.toBase58(), staticAccounts: b.staticAccounts.map(String) },
      )
    const expected = securityExpected(target, t)
    if (same(old, engine))
      return {
        group: ref.group,
        items: [],
        judge: null,
        expected,
        extra: { detached: false, providerLanes: [] },
      }
    // the program fix round: a new config of the same engine instance keeps it attached, so its
    // accounts are passed only when it is detached
    // 2i a13: its signer and the old one's are passed by key
    const detached = engineDetached(old, engine, parsed.skipDetach)
    const scope = targetEngineScope(ref.program, ref.group, target)
    const byKey = new Map<string, AccountMeta>()
    for (const m of [
      ...(engine ? engineMetas(ref.program, ref.group, engine, scope) : []),
      ...(old && detached ? engineMetas(ref.program, ref.group, old, scope) : []),
    ]) {
      const k = m.pubkey.toBase58()
      byKey.set(k, { ...m, isWritable: m.isWritable || !!byKey.get(k)?.isWritable })
    }
    const build = (metas: readonly AccountMeta[]) =>
      createPoolGroupProgram(chain, ref.program, parsed.payer)
        .methods.setPolicyEngine({
          ...targetArgs(target),
          engine,
          skipDetach: parsed.skipDetach,
          recordCount: metas.length,
        })
        .accountsStrict({ group: ref.group, authority, ...eventAccounts(ref.program) })
        .remainingAccounts([...metas, ...byKey.values()])
        .instruction()
    let ix = await build(t.metas)
    // review B m-1: a fenced Begin that inlined its records but breaks the lock or size budget falls back
    // to the O(1) Begin (no record; the pages follow), which the program takes on a fenced group
    const paged = pagedBeginMetas(t.metas, ref.program, ref.group)
    const tx = engineTx(parsed)
    if (
      paged &&
      !(await (
        await oneTransactionChecks({
          operation: this.name,
          chain,
          payer: parsed.payer,
          items: [],
          ...(tx.budget && { budget: tx.budget }),
        })
      ).fits([{ tokenAddresses: [], instructions: [ix] }]))
    ) {
      t = { ...t, metas: paged, pagedBegin: { policyId: target.policyId ?? null } }
      ix = await build(paged)
    }
    // the lock budget, counted before any send (M5)
    requireEngineSwapFits(this.name, ix, parsed.payer, tx, {
      records: t.metas.length,
      old,
      next: engine,
      detached,
    })
    const dropped = providerDroppedFinding(
      old?.writableStatics ?? null,
      !!parsed.providerOmitted,
      engine?.writableStatics ?? null,
      targetName(target),
    )
    return {
      group: ref.group,
      items: [
        single(
          await withTargetPage(chain, parsed, this.name, t, ix),
          'pool-group-owner',
          authority,
        ),
      ],
      ...(t.pagedBegin && { pagedBegin: t.pagedBegin }),
      judge: {
        failsClosedSeverity: 'error',
        ...(parsed.expectedPoolDataBytes !== undefined && {
          expectedPoolDataBytes: parsed.expectedPoolDataBytes,
        }),
      },
      expected: {
        ...expected,
        ...sealProviderInputs(parsed),
      },
      ...(dropped && { findings: [dropped] }),
      extra: { detached, providerLanes: [] },
      // M4: the live lanes the provider turns on, acknowledged exactly or confirmed; with
      // simulateProviderSends, one send each against the new config (S9e)
      review: async (judgement, { lookupTables }) => {
        const providerLanes = requireProviderLanesAcknowledged(
          this.name,
          judgement,
          parsed.providerAcknowledged ?? [],
          !!parsed.confirmProvider,
        )
        if (!parsed.simulateProviderSends || !providerLanes.length) return { providerLanes }
        return {
          providerLanes,
          providerSends: await simulateProviderSends(
            chain,
            ref.program,
            providerLanes,
            // the caller's tables the judge compiled with: a write on many records does not fit
            // a transaction with a send without them (S9e review M2)
            { instructions: [ix], lookupTables },
            parsed.payer,
          ),
        }
      },
    }
  }

  /** The exact engine a proposal sets. */
  protected fromInstructions(
    ref: ParsedPoolGroupRef,
    instructions: readonly TransactionInstruction[],
    guardOptions: PoolGroupGuardOptions,
    sealed: Readonly<Record<string, unknown>>,
  ): ParsedEngine {
    const [one] = decodeOne(this.name, instructions, ['setPolicyEngine'])
    const e = field(one!.data, 'params', 'engine')
    const engine =
      e && typeof e === 'object'
        ? {
            program: keyField(this.name, e, 'program'),
            staticAccounts: [field(e, 'staticAccounts')]
              .flatMap((v) => (Array.isArray(v) ? v : []))
              .filter((k): k is PublicKey => k instanceof PublicKey),
            writableStatics: Number(field(e, 'writableStatics') ?? 0),
            onSend: field(e, 'onSend') === true,
            onReceive: field(e, 'onReceive') === true,
          }
        : null
    return {
      ...proposalBase(ref, one!.ix.keys[1]!.pubkey, guardOptions),
      target: targetOf(one!.data),
      engine,
      skipDetach: field(one!.data, 'params', 'skipDetach') === true,
      ...unsealProviderInputs(sealed),
    }
  }
}

/** The M4 inputs, sealed so a proposal's re-check judges with them. @internal */
export function sealProviderInputs(
  parsed: Pick<ParsedEngine, 'providerAcknowledged' | 'confirmProvider' | 'expectedPoolDataBytes'>,
): Record<string, unknown> {
  return {
    'provider.acknowledged': [...new Set((parsed.providerAcknowledged ?? []).map(laneId))].sort(),
    'provider.confirm': !!parsed.confirmProvider,
    ...(parsed.expectedPoolDataBytes !== undefined && {
      'provider.expectedPoolDataBytes': parsed.expectedPoolDataBytes,
    }),
  }
}

/** The M4 inputs back from a sealed snapshot. @internal */
export function unsealProviderInputs(
  sealed: Readonly<Record<string, unknown>>,
): Pick<ParsedEngine, 'providerAcknowledged' | 'confirmProvider' | 'expectedPoolDataBytes'> {
  const ids = sealed['provider.acknowledged']
  const n = sealed['provider.expectedPoolDataBytes']
  return {
    providerAcknowledged: Array.isArray(ids)
      ? ids.flatMap((id: unknown) => {
          if (typeof id !== 'string') return []
          const at = id.lastIndexOf(':')
          return at > 0
            ? [{ tokenAddress: id.slice(0, at), remoteChainSelector: BigInt(id.slice(at + 1)) }]
            : []
        })
      : [],
    confirmProvider: sealed['provider.confirm'] === true,
    ...(typeof n === 'number' && { expectedPoolDataBytes: n }),
  }
}

type ParsedFlip = ParsedGroupWrite & { engine: PublicKey; statics?: PublicKey[] }

/** Flips every SECURITY section of the group using one engine instance to its scoped signer. */
export class FlipPoolGroupEngineScope extends PoolGroupWriteOperation<
  FlipPoolGroupEngineScopeParams,
  ParsedFlip,
  FlipPoolGroupEngineScopeResult
> {
  readonly name = 'flipPoolGroupEngineScope'

  /** @throws {@link CCTParamsInvalidError} if a param is invalid */
  protected override prepare(
    params: SolanaGenerateParams<FlipPoolGroupEngineScopeParams>,
  ): ParsedFlip {
    return {
      ...parseGroupWrite(this.name, params),
      engine: parsePublicKey(this.name, 'engineProgram', params.engineProgram),
      ...(params.staticAccounts && {
        statics: parseKeyList(this.name, 'staticAccounts', params.staticAccounts, 6),
      }),
    }
  }

  /**
   * One transaction, owner-signed: per section using the instance unscoped, `set_policy_engine`
   * with the same config scoped; the first detaches the 2h attach (detach first, then the scoped
   * attach latches), the others skip their detach, which the latched engine would refuse.
   * @throws {@link CCTParamsInvalidError} if `authority` is not the group owner, no section uses
   *   the instance unscoped, or the flip does not fit one transaction
   */
  protected async plan(
    chain: SolanaChain,
    parsed: StagedPoolGroupWrite<ParsedFlip>,
  ): Promise<PoolGroupWritePlan<FlipPoolGroupEngineScopeResult>> {
    requireStage(parsed.programStage, '2i', parsed.ref.program, this.name, 'a scoped engine')
    const { ref, authority } = parsed
    const { group } = await readPoolGroup(this.name, chain, ref)
    requireGate(this.name, group, authority, { kind: 'owner' }, this.name)
    const targets: Target[] = [{}, ...group.chainSelectors.map((s) => ({ selector: toBigInt(s) }))]
    // named policies: their defaults and chain records
    const policies = Array.from({ length: group.nextPolicyId }, (_, id) => id)
    const infos = await Promise.all(
      policies.map((id) =>
        chain.connection.getAccountInfo(poolGroupPdas.policy(ref.program, ref.group, id)),
      ),
    )
    policies.forEach((id, i) => {
      const info = infos[i]
      if (!info) return
      const policy = decodeOwned(
        'policy',
        info,
        poolGroupPdas.policy(ref.program, ref.group, id),
        ref.program,
      )
      targets.push(
        { policyId: id },
        ...policy.chainSelectors.map((s) => ({ policyId: id, selector: toBigInt(s) })),
      )
    })
    const matches = (e: {
      program: PublicKey
      staticAccounts: PublicKey[]
      writableStatics: number
    }) =>
      e.program.equals(parsed.engine) &&
      !(e.writableStatics & ENGINE_SCOPED_AUTHORITY) &&
      (!parsed.statics ||
        (e.staticAccounts.length === parsed.statics.length &&
          e.staticAccounts.every((k, i) => k.equals(parsed.statics![i]!))))
    const client = createPoolGroupProgram(chain, ref.program, parsed.payer)
    const found: { target: Target; t: ReadTarget; old: ParsedEngineConfig }[] = []
    for (const target of targets) {
      let t
      try {
        t = await readTarget(this.name, chain, ref, target)
      } catch (err) {
        // a record of a policy that does not carry SECURITY, or is gone: not a section
        if (err instanceof CCTParamsInvalidError) continue
        throw err
      }
      const old = t.sections.security.hook?.policyEngine
      if (t.inherits || !old || !matches(old)) continue
      found.push({ target, t, old })
    }
    // review A M5: one instance per flip (program and statics: an engine keys its state by them);
    // a latching engine refuses only the instance's own second 2h detach
    const instances = new Set(found.map(({ old }) => old.staticAccounts.map(String).join(',')))
    if (instances.size > 1)
      throw new CCTParamsInvalidError(
        this.name,
        'staticAccounts',
        `${instances.size} instances of ${parsed.engine.toBase58()} are attached unscoped (static accounts ${[...instances].map((i) => `[${i}]`).join(', ')}): flip one at a time, naming its staticAccounts`,
      )
    const ixs: TransactionInstruction[] = []
    const sections: FlipPoolGroupEngineScopeResult['sections'] = []
    const skippedDetach: FlipPoolGroupEngineScopeResult['sections'] = []
    for (const { target, t, old } of found) {
      const scoped = { ...old, writableStatics: old.writableStatics | ENGINE_SCOPED_AUTHORITY }
      const scope = targetEngineScope(ref.program, ref.group, target)
      const first = !sections.length
      const metas = new Map(
        [
          ...engineMetas(ref.program, ref.group, scoped, scope),
          ...(first ? engineMetas(ref.program, ref.group, old, scope) : []),
        ].map((m) => [m.pubkey.toBase58(), m]),
      )
      // 2i b2: a named record the open session still owes is paged first, in this transaction
      ixs.push(
        ...(await withTargetPage(
          chain,
          parsed,
          this.name,
          t,
          await client.methods
            .setPolicyEngine({
              ...targetArgs(target),
              engine: scoped,
              skipDetach: !first,
              recordCount: t.metas.length,
            })
            .accountsStrict({ group: ref.group, authority, ...eventAccounts(ref.program) })
            .remainingAccounts([...t.metas, ...metas.values()])
            .instruction(),
        )),
      )
      const section = {
        ...(target.selector !== undefined && { remoteChainSelector: target.selector }),
        ...(target.policyId !== undefined && { policyId: target.policyId }),
      }
      sections.push(section)
      if (!first) skippedDetach.push(section)
    }
    if (!ixs.length)
      throw new CCTParamsInvalidError(
        this.name,
        'engineProgram',
        `no SECURITY section of the pool group uses ${parsed.engine.toBase58()} unscoped`,
      )
    return {
      group: ref.group,
      // one transaction: the packer refuses an item that does not fit (split the instance by hand)
      items: [
        {
          tokenAddresses: [],
          instructions: ixs,
          signerRoles: { [authority.toBase58()]: 'pool-group-owner' },
        },
      ],
      ...(found.some(({ t }) => t.pagedBegin) && { pagedBegin: {} }),
      judge: { failsClosedSeverity: 'error' },
      expected: { 'flip.sections': sections.length },
      expectedEvents: ['PolicyEngineSet'],
      extra: { sections, skippedDetach },
    }
  }

  /** The engine a proposal flips (the first instruction's). */
  protected fromInstructions(
    ref: ParsedPoolGroupRef,
    instructions: readonly TransactionInstruction[],
    guardOptions: PoolGroupGuardOptions,
  ): ParsedFlip {
    const ds = decodeOne(this.name, instructions, ['setPolicyEngine'], false)
    return {
      ...proposalBase(ref, ds[0]!.ix.keys[1]!.pubkey, guardOptions),
      engine: keyField(this.name, ds[0]!.data, 'params', 'engine', 'program'),
    }
  }
}

/** The hook ops, by name: the snapshot check runs the group-bound ones' re-checks. @internal */
export const POOL_GROUP_HOOK_OPERATIONS = {
  createPoolGroupAllowlist: new CreatePoolGroupAllowlist(),
  createPoolGroupBlocklist: new CreatePoolGroupBlocklist(),
  applyPoolGroupListUpdates: new ApplyPoolGroupListUpdates(),
  transferPoolGroupListAdmin: new TransferPoolGroupListAdmin(),
  acceptPoolGroupListAdmin: new AcceptPoolGroupListAdmin(),
  setPoolGroupHookConfig: new SetPoolGroupHookConfig(),
  setPoolGroupPolicyEngine: new SetPoolGroupPolicyEngine(),
  flipPoolGroupEngineScope: new FlipPoolGroupEngineScope(),
} as const
