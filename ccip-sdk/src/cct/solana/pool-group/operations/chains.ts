/**
 * Pool-group chain records and the group default (S3b; per-type sections since 2h, S8b):
 * `add_group_chain`, `remove_group_chain`, `set_group_chain_policy`, `inherit_group_default`,
 * `set_group_default`. Program of record: chainlink-ccip-solana 5c9cfb9,
 * `burnmint-token-pool/src/instructions/groups/chains.rs`.
 *
 * Each op pre-flights `authority` with the program's gate (`can_manage_policies` for the record
 * lifecycle, `can_write_class` for a section), merges a section update over the record's current
 * section, runs the shared write guard on the exact instructions and seals a snapshot.
 *
 * @packageDocumentation
 */

import { BN } from '@coral-xyz/anchor'
import { type TransactionInstruction, PublicKey, SystemProgram } from '@solana/web3.js'

import type { SolanaChain } from '../../../../solana/index.ts'
import { getMultipleAccountsInfoPaged } from '../../../../solana/utils.ts'
import { CCTParamsInvalidError } from '../../../errors.ts'
import type { SolanaGenerateParams } from '../../operation.ts'
import { poolGroupPdas, poolGroupRecordView } from '../accounts.ts'
import { POOL_GROUP_POLICY_TYPES, toBigInt } from '../decode.ts'
import {
  counterHookMetas,
  fencedRecordMetas,
  isFencedGroup,
  requireBindingTargetOpen,
  requireChainRoom,
} from '../fence.ts'
import { createPoolGroupProgram } from '../program.ts'
import { policyTypes, requireGate, sectionWriteRoles } from '../roles.ts'
import {
  type SectionWrite,
  exactSection,
  mergedPoolDataFee,
  parseSectionUpdate,
  r9Findings,
  requirePoolDataFee,
  sectionArg,
  sectionJudge,
  sectionType,
  sectionValue,
} from '../sections.ts'
import {
  type PoolGroupWritePlan,
  type StagedPoolGroupWrite,
  PoolGroupWriteOperation,
} from '../write-operation.ts'
import type {
  AddPoolGroupChainParams,
  InheritPoolGroupDefaultParams,
  PoolGroupFollowUp,
  PoolGroupGuardOptions,
  RemovePoolGroupChainParams,
  SetPoolGroupChainPolicyParams,
  SetPoolGroupDefaultParams,
} from '../write-types.ts'
import { type ParsedPoolGroupRef, decodeOwned, readPoolGroup, validateSelector } from './common.ts'
import { readFenceOf } from './group-sync.ts'
import { fanOutRemovalItems, flaggedRecordRemovals } from './parity-guards.ts'
import {
  type ParsedGroupWrite,
  bigField,
  chainRecordMetas,
  decodeOne,
  eventAccounts,
  field,
  idlPolicyType,
  parseGroupWrite,
  proposalBase,
  requireRecordMigrated,
  signerRole,
} from './write-common.ts'

/** A proposal's chain selector (`params.remoteChainSelector`). */
const selectorOf = (data: unknown) => bigField(field(data, 'params', 'remoteChainSelector')) ?? 0n

/** Reads the group and one chain record; refuses a chain the group does not have. */
async function readGroupChain(
  operation: string,
  chain: SolanaChain,
  ref: ParsedPoolGroupRef,
  selector: bigint,
) {
  const address = poolGroupPdas.groupChain(ref.program, ref.group, selector)
  const { group, now, extras } = await readPoolGroup(operation, chain, ref, [address])
  const info = extras[0]
  if (!info)
    throw new CCTParamsInvalidError(
      operation,
      'remoteChainSelector',
      `the pool group has no chain record for ${selector}: add it with addPoolGroupChain`,
    )
  return {
    group,
    now,
    address,
    record: decodeOwned('groupChainPolicy', info, address, ref.program),
  }
}

// ─── add / remove ────────────────────────────────────────────────────────────────────────────

type ParsedChain = ParsedGroupWrite & { selector: bigint }

/** Parses the shared fields and the chain selector. */
function parseChainWrite(
  operation: string,
  params: SolanaGenerateParams<AddPoolGroupChainParams>,
): ParsedChain {
  return {
    ...parseGroupWrite(operation, params),
    selector: validateSelector(operation, 'remoteChainSelector', params.remoteChainSelector),
  }
}

/** Adds a chain record (a copy of the default, lanes off). */
export class AddPoolGroupChain extends PoolGroupWriteOperation<
  AddPoolGroupChainParams,
  ParsedChain
> {
  readonly name = 'addPoolGroupChain'

  /** @throws {@link CCTParamsInvalidError} if a param is invalid */
  protected override prepare(params: SolanaGenerateParams<AddPoolGroupChainParams>): ParsedChain {
    return parseChainWrite(this.name, params)
  }

  /**
   * `add_group_chain`. A lookup table in `budget.lookupTableAddresses` that holds the group's
   * other chain records gets an extend follow-up.
   * @throws {@link CCTParamsInvalidError} if `authority` holds neither `CONFIG_ROLE`, `POLICY_ROLE` nor every type role, the
   *   chain exists, or the group has 24 chains
   */
  protected async plan(
    chain: SolanaChain,
    parsed: StagedPoolGroupWrite<ParsedChain>,
  ): Promise<PoolGroupWritePlan<object>> {
    const { ref, authority, selector } = parsed
    const { group } = await readPoolGroup(this.name, chain, ref)
    requireGate(
      this.name,
      group,
      authority,
      policyTypes(POOL_GROUP_POLICY_TYPES),
      'add_group_chain',
    )
    const selectors = group.chainSelectors.map(toBigInt)
    if (selectors.includes(selector))
      throw new CCTParamsInvalidError(
        this.name,
        'remoteChainSelector',
        `the pool group already has a chain record for ${selector} (GroupChainAlreadyExists)`,
      )
    // 2i b2: 48 unfenced (GroupFenceRequired at the 49th), 256 fenced
    const fenced = isFencedGroup(group)
    requireChainRoom(this.name, parsed.programStage, fenced, selectors.length, { kind: 'group' })
    requireBindingTargetOpen(this.name, group, null)
    const record = poolGroupPdas.groupChain(ref.program, ref.group, selector)
    const ix = await createPoolGroupProgram(chain, ref.program, parsed.payer)
      .methods.addGroupChain({ remoteChainSelector: new BN(selector.toString()) })
      .accountsStrict({
        group: ref.group,
        authority,
        groupChainPolicy: record,
        systemProgram: SystemProgram.programId,
        ...eventAccounts(ref.program),
      })
      // b2 (review M1): a fenced group's create hook stamps and counts the record
      .remainingAccounts(counterHookMetas(fenced, ref.program, ref.group))
      .instruction()
    // a table that holds the other chain records (for set_group_default) needs the new one too
    const others = new Set(
      chainRecordMetas(ref.program, ref.group, group.chainSelectors).map((m) =>
        m.pubkey.toBase58(),
      ),
    )
    const tables: string[] = []
    for (const table of parsed.budget?.lookupTableAddresses ?? []) {
      const { value } = await chain.connection.getAddressLookupTable(new PublicKey(table))
      if (value?.state.addresses.some((a) => others.has(a.toBase58()))) tables.push(table)
    }
    const followUps: PoolGroupFollowUp[] = [
      // 2h (G14): Connection and RemotePool have no default: the record starts with no pools,
      // `Legacy32` and full finality, so its lanes need both written before they carry transfers
      {
        operation: 'setPoolGroupChainPolicy',
        reason: `the new chain record has no remote pools and full finality (Connection and RemotePool have no default): write recordType 'remotePool' (pools in 'long') and, if needed, 'connection' for chain ${selector}; a long record needs an enabled fee with destBytesOverhead >= 192 (224 when a member lane has a factory UID) first, or the RemotePool write is refused (LongPoolDataNeedsDestBytesOverhead)`,
        inputs: { remoteChainSelector: selector },
      },
      ...tables.map((lookupTable) => ({
        operation: 'extendLookupTable',
        reason: `the lookup table ${lookupTable} holds the pool group's chain records: add the new one, or setPoolGroupDefault will not find it there`,
        inputs: { lookupTable, addresses: [record.toBase58()] },
      })),
    ]
    return {
      group: ref.group,
      items: [
        {
          tokenAddresses: [],
          instructions: [ix],
          createdPdas: [record],
          signerRoles: { [authority.toBase58()]: signerRole(group.owner, authority) },
        },
      ],
      // a new record starts with lanes off: no lane reads it
      judge: { scope: 'none' },
      expected: { 'group.chainSelectors': selectors },
      extra: {},
      followUps: () => followUps,
    }
  }

  /** The chain a proposal adds. */
  protected fromInstructions(
    ref: ParsedPoolGroupRef,
    instructions: readonly TransactionInstruction[],
    guardOptions: PoolGroupGuardOptions,
  ): ParsedChain {
    const [one] = decodeOne(this.name, instructions, ['addGroupChain'])
    return {
      ...proposalBase(ref, one!.ix.keys[1]!.pubkey, guardOptions),
      selector: selectorOf(one!.data),
    }
  }
}

/** Removes a chain record no lane uses. */
export class RemovePoolGroupChain extends PoolGroupWriteOperation<
  RemovePoolGroupChainParams,
  ParsedChain
> {
  readonly name = 'removePoolGroupChain'

  /** @throws {@link CCTParamsInvalidError} if a param is invalid */
  protected override prepare(
    params: SolanaGenerateParams<RemovePoolGroupChainParams>,
  ): ParsedChain {
    return parseChainWrite(this.name, params)
  }

  /**
   * `remove_group_chain` (rent to the owner). Named policies that still have a record for the
   * chain get a close follow-up.
   * @throws {@link CCTParamsInvalidError} if `authority` holds neither `CONFIG_ROLE`, `POLICY_ROLE` nor every type role, the
   *   chain record does not exist, or lanes still use it
   */
  protected async plan(
    chain: SolanaChain,
    parsed: StagedPoolGroupWrite<ParsedChain>,
  ): Promise<PoolGroupWritePlan<object>> {
    const { ref, authority, selector } = parsed
    const { group, address, record } = await readGroupChain(this.name, chain, ref, selector)
    requireGate(
      this.name,
      group,
      authority,
      policyTypes(POOL_GROUP_POLICY_TYPES),
      'remove_group_chain',
    )
    if (record.memberLaneCount !== 0)
      throw new CCTParamsInvalidError(
        this.name,
        'remoteChainSelector',
        `${record.memberLaneCount} lane(s) still use the chain record (GroupChainHasMembers): pause the chain, drain, turn its lanes off and close them first`,
      )
    requireBindingTargetOpen(this.name, group, null)
    const ix = await createPoolGroupProgram(chain, ref.program, parsed.payer)
      .methods.removeGroupChain({ remoteChainSelector: new BN(selector.toString()) })
      .accountsStrict({
        group: ref.group,
        groupChainPolicy: address,
        authority,
        rentReceiver: group.owner,
        ...eventAccounts(ref.program),
      })
      // b2 (review M1): a fenced group's close hook uncounts the record (it may complete a session)
      .remainingAccounts(counterHookMetas(isFencedGroup(group), ref.program, ref.group))
      .instruction()
    // named policies keep their records for the chain: the program does not close them
    const policies = Array.from({ length: group.nextPolicyId }, (_, id) => ({
      id,
      address: poolGroupPdas.policy(ref.program, ref.group, id),
    }))
    const infos = await getMultipleAccountsInfoPaged(
      chain.connection,
      policies.map((p) => p.address),
    )
    const followUps: PoolGroupFollowUp[] = policies.flatMap((p, i) => {
      const info = infos[i]
      if (!info) return []
      const policy = decodeOwned('policy', info, p.address, ref.program)
      return policy.chainSelectors.some((c) => toBigInt(c) === selector)
        ? [
            {
              operation: 'closePoolGroupPolicyChainRecord',
              reason: `named policy ${p.id} still has a record for chain ${selector}: close it (rent to the owner)`,
              inputs: { policyId: p.id, remoteChainSelector: selector },
            },
          ]
        : []
    })
    return {
      group: ref.group,
      items: [
        {
          tokenAddresses: [],
          instructions: [ix],
          signerRoles: { [authority.toBase58()]: signerRole(group.owner, authority) },
        },
      ],
      // the program closes it only with no member lanes: no lane reads it
      judge: { scope: 'none' },
      expected: {
        'group.chainSelectors': group.chainSelectors.map(toBigInt),
        'group.owner': group.owner.toBase58(),
        [`chainRecord.${selector}.memberLaneCount`]: record.memberLaneCount,
      },
      extra: {},
      ...(followUps.length && { followUps: () => followUps }),
    }
  }

  /** The chain a proposal removes. */
  protected fromInstructions(
    ref: ParsedPoolGroupRef,
    instructions: readonly TransactionInstruction[],
    guardOptions: PoolGroupGuardOptions,
  ): ParsedChain {
    const [one] = decodeOne(this.name, instructions, ['removeGroupChain'])
    return {
      ...proposalBase(ref, one!.ix.keys[2]!.pubkey, guardOptions),
      selector: selectorOf(one!.data),
    }
  }
}

// ─── sections ────────────────────────────────────────────────────────────────────────────────

type ParsedChainSection = ParsedChain & { section: SectionWrite; detach: boolean; fanOut?: boolean }

/** Writes one policy type of a chain record, merged; detaching from the default is explicit. */
export class SetPoolGroupChainPolicy extends PoolGroupWriteOperation<
  SetPoolGroupChainPolicyParams,
  ParsedChainSection
> {
  readonly name = 'setPoolGroupChainPolicy'

  /** @throws {@link CCTParamsInvalidError} if a param is invalid */
  protected override prepare(
    params: SolanaGenerateParams<SetPoolGroupChainPolicyParams>,
  ): ParsedChainSection {
    const base = parseChainWrite(this.name, params)
    if (
      params.detachFromPoolGroupDefault !== undefined &&
      typeof params.detachFromPoolGroupDefault !== 'boolean'
    )
      throw new CCTParamsInvalidError(this.name, 'detachFromPoolGroupDefault', 'must be a boolean')
    return {
      ...base,
      section: {
        kind: 'update',
        update: parseSectionUpdate(this.name, params.section, base.selector),
      },
      detach: params.detachFromPoolGroupDefault === true,
      fanOut: params.fanOutRemovals === true,
    }
  }

  /**
   * `set_group_chain_policy` with the section merged over the record's.
   * @throws {@link CCTParamsInvalidError} if `authority` fails the field-level policy gate (`CONFIG_ROLE`, `POLICY_ROLE` or the type roles of the fields it changes), the class still
   *   follows the default without `detachFromPoolGroupDefault`, the fee is above the cap, or a lane
   *   guard refuses
   */
  protected async plan(
    chain: SolanaChain,
    parsed: StagedPoolGroupWrite<ParsedChainSection>,
  ): Promise<PoolGroupWritePlan<object>> {
    const { ref, authority, selector, section } = parsed
    const type = sectionType(section)
    const { group, address, record } = await readGroupChain(this.name, chain, ref, selector)
    requireRecordMigrated(this.name, record, `the chain record for ${selector}`)
    const view = poolGroupRecordView(record)
    const follows = view.inherits[type]
    const arg = sectionArg(this.name, section, record.policy, group.maxBpsFee)
    // review S8b M3: the record after the write must cover the long pool data it serves
    if (section.kind === 'update')
      requirePoolDataFee(
        this.name,
        mergedPoolDataFee(record.policy, arg),
        record.poolDataDemand,
        true,
      )
    const r9 =
      section.kind === 'update'
        ? r9Findings(arg, mergedPoolDataFee(record.policy, arg), `the chain record for ${selector}`)
        : []
    requireGate(
      this.name,
      group,
      authority,
      { kind: 'policy', needed: sectionWriteRoles(record.policy, arg, follows) },
      'set_group_chain_policy',
    )
    if (follows && !parsed.detach)
      throw new CCTParamsInvalidError(
        this.name,
        'detachFromPoolGroupDefault',
        `the chain record follows the pool group default for ${type}: writing it detaches it, so later setPoolGroupDefault writes no longer reach chain ${selector}. Pass detachFromPoolGroupDefault: true, or write the default`,
      )
    const ix = await createPoolGroupProgram(chain, ref.program, parsed.payer)
      .methods.setGroupChainPolicy({
        remoteChainSelector: new BN(selector.toString()),
        section: arg,
      })
      .accountsStrict({
        group: ref.group,
        groupChainPolicy: address,
        authority,
        ...eventAccounts(ref.program),
      })
      .instruction()
    // N5: a removal on a record with legacy-flagged pools leaves converted lanes trusting the
    // removed pool (their copy): warned, with a removal follow-up per lane (S8 §3.3)
    const removals = await flaggedRecordRemovals(
      this.name,
      chain,
      ref.program,
      ref.group,
      selector,
      record.policy,
      arg,
    )
    return {
      group: ref.group,
      items: [
        {
          tokenAddresses: [],
          instructions: [ix],
          signerRoles: { [authority.toBase58()]: signerRole(group.owner, authority) },
        },
        ...(parsed.fanOut
          ? await fanOutRemovalItems(
              chain,
              {
                poolProgramAddress: ref.program.toBase58(),
                poolGroupAddress: ref.group.toBase58(),
                payer: parsed.payer.toBase58(),
                authority: authority.toBase58(),
              },
              removals.writes,
            )
          : []),
      ],
      judge: sectionJudge(section),
      ...((removals.findings.length || r9.length) && {
        findings: [...removals.findings, ...r9],
      }),
      ...(removals.followUps.length && !parsed.fanOut && { followUps: () => removals.followUps }),
      expected: {
        [`chainRecord.${selector}.${type}`]: sectionValue(record.policy, type, selector),
        [`chainRecord.${selector}.inherits`]: view.inherits,
        'group.maxBpsFee': group.maxBpsFee,
      },
      extra: {},
    }
  }

  /** The exact section a proposal writes. */
  protected fromInstructions(
    ref: ParsedPoolGroupRef,
    instructions: readonly TransactionInstruction[],
    guardOptions: PoolGroupGuardOptions,
  ): ParsedChainSection {
    const [one] = decodeOne(this.name, instructions, ['setGroupChainPolicy'])
    return {
      ...proposalBase(ref, one!.ix.keys[2]!.pubkey, guardOptions),
      selector: selectorOf(one!.data),
      section: exactSection(this.name, field(one!.data, 'params', 'section')),
      detach: true,
    }
  }
}

/** The types a chain record may follow the default for again (`require_default_type`, not SECURITY). */
const INHERIT_TYPES = ['fee', 'destOverhead', 'rateLimit'] as const
type InheritType = (typeof INHERIT_TYPES)[number]

type ParsedInherit = ParsedChain & { recordType: InheritType }

/** Parses an inherit's type: Connection and RemotePool have no default, SECURITY is scheduled. */
function parseInheritType(operation: string, value: unknown): InheritType {
  if (value === 'security')
    throw new CCTParamsInvalidError(
      operation,
      'recordType',
      'SECURITY never follows the default again this way: the record would take its CCVs at once, without notice (SecurityPolicyNotSupported); schedule the set instead',
    )
  if (value === 'connection' || value === 'remotePool')
    throw new CCTParamsInvalidError(
      operation,
      'recordType',
      `${value} has no pool group default to follow (NoDefaultForPolicyType): write it per chain record`,
    )
  const type = INHERIT_TYPES.find((t) => t === value)
  if (!type)
    throw new CCTParamsInvalidError(
      operation,
      'recordType',
      `must be one of ${INHERIT_TYPES.join(', ')}`,
    )
  return type
}

/** Makes one type of a chain record follow the group default again (copied now). */
export class InheritPoolGroupDefault extends PoolGroupWriteOperation<
  InheritPoolGroupDefaultParams,
  ParsedInherit
> {
  readonly name = 'inheritPoolGroupDefault'

  /** @throws {@link CCTParamsInvalidError} if a param is invalid, or the type has no default */
  protected override prepare(
    params: SolanaGenerateParams<InheritPoolGroupDefaultParams>,
  ): ParsedInherit {
    return {
      ...parseChainWrite(this.name, params),
      recordType: parseInheritType(this.name, params.recordType),
    }
  }

  /**
   * `inherit_group_default`, one instruction per type: `fee` re-follows Fee and DestOverhead (the 2g
   * FEE class), skipping a type that already follows the default.
   * @throws {@link CCTParamsInvalidError} if `authority` fails `policy_gate_types` (`CONFIG_ROLE`,
   *   `POLICY_ROLE` or the role of each type), the record is version 1, every type already follows
   *   the default, or a lane guard refuses
   */
  protected async plan(
    chain: SolanaChain,
    parsed: StagedPoolGroupWrite<ParsedInherit>,
  ): Promise<PoolGroupWritePlan<object>> {
    const { ref, authority, selector, recordType } = parsed
    const { group, address, record } = await readGroupChain(this.name, chain, ref, selector)
    requireRecordMigrated(this.name, record, `the chain record for ${selector}`)
    const view = poolGroupRecordView(record)
    // `fee` re-follows the whole fee config, as the 2g FEE class did: Fee and DestOverhead
    const asked: InheritType[] = recordType === 'fee' ? ['fee', 'destOverhead'] : [recordType]
    const types = asked.filter((t) => !view.inherits[t])
    if (!types.length)
      throw new CCTParamsInvalidError(
        this.name,
        'recordType',
        `the chain record already follows the pool group default for ${asked.join(' and ')}`,
      )
    // following the default again moves every field of each type
    requireGate(this.name, group, authority, policyTypes(types), 'inherit_group_default')
    const client = createPoolGroupProgram(chain, ref.program, parsed.payer)
    const instructions = await Promise.all(
      types.map((type) =>
        client.methods
          .inheritGroupDefault({
            remoteChainSelector: new BN(selector.toString()),
            policyType: idlPolicyType(type),
          })
          .accountsStrict({
            group: ref.group,
            groupChainPolicy: address,
            authority,
            ...eventAccounts(ref.program),
          })
          .instruction(),
      ),
    )
    return {
      group: ref.group,
      items: [
        {
          tokenAddresses: [],
          instructions,
          signerRoles: { [authority.toBase58()]: signerRole(group.owner, authority) },
        },
      ],
      judge:
        recordType === 'rateLimit'
          ? { scope: 'loosened', failsClosedSeverity: 'error' }
          : { failsClosedSeverity: 'error' },
      expected: {
        ...Object.fromEntries(
          types.flatMap((type) => [
            [`chainRecord.${selector}.${type}`, sectionValue(record.policy, type, selector)],
            [`group.defaultPolicy.${type}`, sectionValue(group.defaultPolicy, type, undefined)],
          ]),
        ),
        [`chainRecord.${selector}.inherits`]: view.inherits,
      },
      extra: {},
    }
  }

  /** The type a proposal re-attaches. */
  protected fromInstructions(
    ref: ParsedPoolGroupRef,
    instructions: readonly TransactionInstruction[],
    guardOptions: PoolGroupGuardOptions,
  ): ParsedInherit {
    const ixs = decodeOne(this.name, instructions, ['inheritGroupDefault'], false)
    const one = ixs[0]
    const named = ixs.map(({ data }) => {
      const raw = field(data, 'params', 'policyType')
      return INHERIT_TYPES.find((t) => typeof raw === 'object' && raw !== null && t in raw)
    })
    // a Fee re-follow carries its DestOverhead; read back as `fee`
    const type = named.includes('fee') ? 'fee' : named[0]
    if (!type || named.some((t) => !t))
      throw new CCTParamsInvalidError(this.name, 'transactions', 'an instruction names no type')
    return {
      ...proposalBase(ref, one!.ix.keys[2]!.pubkey, guardOptions),
      selector: selectorOf(one!.data),
      recordType: type,
    }
  }
}

type ParsedDefault = ParsedGroupWrite & { section: SectionWrite }

/** Writes one type of the group default, into every chain record that follows it. */
export class SetPoolGroupDefault extends PoolGroupWriteOperation<
  SetPoolGroupDefaultParams,
  ParsedDefault
> {
  readonly name = 'setPoolGroupDefault'

  /** @throws {@link CCTParamsInvalidError} if a param is invalid */
  protected override prepare(
    params: SolanaGenerateParams<SetPoolGroupDefaultParams>,
  ): ParsedDefault {
    return {
      ...parseGroupWrite(this.name, params),
      section: { kind: 'update', update: parseSectionUpdate(this.name, params.section, undefined) },
    }
  }

  /**
   * `set_group_default` with every chain record (writable), merged over the default.
   * @throws {@link CCTParamsInvalidError} if `authority` fails the field-level policy gate (`CONFIG_ROLE`, `POLICY_ROLE` or the type roles of the fields it changes), the fee is above
   *   the cap, or a lane guard refuses
   */
  protected async plan(
    chain: SolanaChain,
    parsed: StagedPoolGroupWrite<ParsedDefault>,
  ): Promise<PoolGroupWritePlan<object>> {
    const { ref, authority, section } = parsed
    const type = sectionType(section)
    const { group } = await readPoolGroup(this.name, chain, ref)
    const arg = sectionArg(this.name, section, group.defaultPolicy, group.maxBpsFee)
    // review S8b M3: the default after the write (no members of its own)
    if (section.kind === 'update')
      requirePoolDataFee(this.name, mergedPoolDataFee(group.defaultPolicy, arg), undefined, true)
    const r9 =
      section.kind === 'update'
        ? r9Findings(arg, mergedPoolDataFee(group.defaultPolicy, arg), "the pool group's default")
        : []
    requireGate(
      this.name,
      group,
      authority,
      { kind: 'policy', needed: sectionWriteRoles(group.defaultPolicy, arg, false) },
      'set_group_default',
    )
    const records = chainRecordMetas(ref.program, ref.group, group.chainSelectors)
    const infos = await getMultipleAccountsInfoPaged(
      chain.connection,
      records.map((r) => r.pubkey),
    )
    const following = group.chainSelectors.map(toBigInt).filter((_, i) => {
      const info = infos[i]
      return (
        !!info &&
        poolGroupRecordView(decodeOwned('groupChainPolicy', info, records[i]!.pubkey, ref.program))
          .inherits[type]
      )
    })
    // 2i b2: a fenced group's default write is a Begin (GroupSync, then the records it pages)
    const fenced = fencedRecordMetas(
      !!(await readFenceOf(this.name, chain, ref, group)),
      ref.program,
      ref.group,
      records,
    )
    const ix = await createPoolGroupProgram(chain, ref.program, parsed.payer)
      .methods.setGroupDefault({ section: arg })
      .accountsStrict({ group: ref.group, authority, ...eventAccounts(ref.program) })
      .remainingAccounts(fenced.metas)
      .instruction()
    return {
      group: ref.group,
      items: [
        {
          tokenAddresses: [],
          instructions: [ix],
          signerRoles: { [authority.toBase58()]: signerRole(group.owner, authority) },
        },
      ],
      ...(fenced.paged && { pagedBegin: { policyId: null } }),
      judge: sectionJudge(section),
      ...(r9.length && { findings: r9 }),
      expected: {
        [`group.defaultPolicy.${type}`]: sectionValue(group.defaultPolicy, type, undefined),
        'group.chainSelectors': group.chainSelectors.map(toBigInt),
        [`group.chainsFollowingDefault.${type}`]: following,
        'group.maxBpsFee': group.maxBpsFee,
      },
      extra: {},
    }
  }

  /** The exact section a proposal writes. */
  protected fromInstructions(
    ref: ParsedPoolGroupRef,
    instructions: readonly TransactionInstruction[],
    guardOptions: PoolGroupGuardOptions,
  ): ParsedDefault {
    const [one] = decodeOne(this.name, instructions, ['setGroupDefault'])
    return {
      ...proposalBase(ref, one!.ix.keys[1]!.pubkey, guardOptions),
      section: exactSection(this.name, field(one!.data, 'params', 'section')),
    }
  }
}

/** The chain-record ops, by name: the snapshot check runs their re-checks. @internal */
export const POOL_GROUP_CHAIN_OPERATIONS = {
  addPoolGroupChain: new AddPoolGroupChain(),
  removePoolGroupChain: new RemovePoolGroupChain(),
  setPoolGroupChainPolicy: new SetPoolGroupChainPolicy(),
  inheritPoolGroupDefault: new InheritPoolGroupDefault(),
  setPoolGroupDefault: new SetPoolGroupDefault(),
}
