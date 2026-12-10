/**
 * A chain record's remote pool entries (2i P-L a15: trusted pools beyond the 8 inline ones,
 * `set_policy_remote_pool_entry`) and send-budget mode (P-L §8A, `set_send_budget`).
 *
 * @packageDocumentation
 */

import { Buffer } from 'buffer'

import { BN } from '@coral-xyz/anchor'
import { type TransactionInstruction, PublicKey, SystemProgram } from '@solana/web3.js'

import type { SolanaChain } from '../../../../solana/index.ts'
import { getAccountInfoFresh } from '../../../../solana/utils.ts'
import { getAddressBytes } from '../../../../utils.ts'
import { CCTParamsInvalidError } from '../../../errors.ts'
import { parseRemoteAddress } from '../../../remote-address.ts'
import type { SolanaGenerateParams } from '../../operation.ts'
import { parseOptionalPublicKey, validateInteger } from '../../validate.ts'
import { poolGroupPdas } from '../accounts.ts'
import { createPoolGroupProgram, requireStage } from '../program.ts'
import { requireGate, roleBit } from '../roles.ts'
import {
  type PoolGroupWritePlan,
  type StagedPoolGroupWrite,
  PoolGroupWriteOperation,
} from '../write-operation.ts'
import type {
  PoolGroupGuardOptions,
  SetPoolGroupPolicyRemotePoolEntryParams,
  SetPoolGroupSendBudgetParams,
} from '../write-types.ts'
import { type ParsedPoolGroupRef, readPoolGroup, validateSelector } from './common.ts'
import {
  type ParsedGroupWrite,
  type PoolGroupBuild,
  bigField,
  buildOf,
  decodeOne,
  eventAccounts,
  field,
  parseGroupWrite,
  proposalBase,
  signerRole,
  singleItem,
} from './write-common.ts'

/** `PolicyRemotePoolEntry::PAYER_AT`: the payer an entry's removal refunds. */
const ENTRY_PAYER_AT = 110

export type RecordTargetRef = { selector: bigint; policyId?: number }

const recordAddress = (program: PublicKey, group: PublicKey, t: RecordTargetRef) =>
  t.policyId === undefined
    ? poolGroupPdas.groupChain(program, group, t.selector)
    : poolGroupPdas.policyChain(
        program,
        poolGroupPdas.policy(program, group, t.policyId),
        t.selector,
      )

const recordTarget = (t: RecordTargetRef) => ({
  remoteChainSelector: new BN(t.selector.toString()),
  policyId: t.policyId ?? null,
})

/**
 * `set_policy_remote_pool_entry` (P-L a15): a remote pool of a chain record beyond its 8 inline
 * pools, long format only (`PolicyRemotePoolEntryNeedsLong`), never both inline and an entry
 * (`PolicyRemotePoolDuplicate`). Adding pays the entry (the signer, writable); removing refunds
 * `rentReceiver`. Gate: `policy_gate(REMOTE_POOL)`.
 * @internal
 */
export async function setPolicyRemotePoolEntryInstruction(
  b: PoolGroupBuild,
  group: PublicKey,
  authority: PublicKey,
  target: RecordTargetRef,
  address: Uint8Array,
  add: boolean,
  rentReceiver: PublicKey,
): Promise<TransactionInstruction> {
  requireStage(b.stage, '2i', b.program, b.operation, 'set_policy_remote_pool_entry')
  const record = recordAddress(b.program, group, target)
  return createPoolGroupProgram(b.chain, b.program, b.payer)
    .methods.setPolicyRemotePoolEntry({
      target: recordTarget(target),
      address: { address: Buffer.from(address) },
      add,
    })
    .accountsStrict({
      group,
      record,
      entry: poolGroupPdas.policyRemotePoolEntry(b.program, record, address),
      authority,
      rentReceiver,
      systemProgram: SystemProgram.programId,
      ...eventAccounts(b.program),
    })
    .instruction()
}

/**
 * `set_send_budget` (P-L §8A): a record's send-budget mode (`NARROW` 0 / `WIDE` 1), or the owner's
 * recount of its wide lanes. Gate: `policy_gate(SECURITY)` (mode), the owner (recount).
 * @internal
 */
export async function setSendBudgetInstruction(
  b: PoolGroupBuild,
  group: PublicKey,
  authority: PublicKey,
  target: RecordTargetRef,
  op: { mode: 'narrow' | 'wide' } | { recount: number },
): Promise<TransactionInstruction> {
  requireStage(b.stage, '2i', b.program, b.operation, 'set_send_budget')
  return createPoolGroupProgram(b.chain, b.program, b.payer)
    .methods.setSendBudget({
      target: recordTarget(target),
      op:
        'mode' in op
          ? { mode: { mode: op.mode === 'wide' ? 1 : 0 } }
          : { recount: { wideLaneCount: op.recount } },
    })
    .accountsStrict({
      group,
      record: recordAddress(b.program, group, target),
      authority,
      ...eventAccounts(b.program),
    })
    .instruction()
}

type ParsedRecordTarget = ParsedGroupWrite & { selector: bigint; policyId?: number }

const parseRecordTarget = (
  operation: string,
  params: { remoteChainSelector: unknown; policyId?: unknown },
) => {
  const selector = validateSelector(operation, 'remoteChainSelector', params.remoteChainSelector)
  if (params.policyId !== undefined)
    validateInteger(operation, 'policyId', params.policyId, 0, 0xffff_ffff)
  return {
    selector,
    ...(params.policyId !== undefined && { policyId: Number(params.policyId) }),
  }
}

const targetOfData = (data: unknown) => {
  const policyId = bigField(field(data, 'params', 'target', 'policyId'))
  return {
    selector: bigField(field(data, 'params', 'target', 'remoteChainSelector')) ?? 0n,
    ...(policyId !== undefined && { policyId: Number(policyId) }),
  }
}

type ParsedEntry = ParsedRecordTarget & { address: Buffer; add: boolean; rentReceiver?: PublicKey }

/** Adds or removes a chain record's remote pool entry (2i P-L a15). */
export class SetPoolGroupPolicyRemotePoolEntry extends PoolGroupWriteOperation<
  SetPoolGroupPolicyRemotePoolEntryParams,
  ParsedEntry
> {
  readonly name = 'setPoolGroupPolicyRemotePoolEntry'

  /** @throws {@link CCTParamsInvalidError} if a param is invalid */
  protected override prepare(
    params: SolanaGenerateParams<SetPoolGroupPolicyRemotePoolEntryParams>,
  ): ParsedEntry {
    if (typeof params.add !== 'boolean')
      throw new CCTParamsInvalidError(this.name, 'add', 'must be a boolean')
    const target = parseRecordTarget(this.name, params)
    const rentReceiver = parseOptionalPublicKey(this.name, 'rentReceiver', params.rentReceiver)
    return {
      ...parseGroupWrite(this.name, params),
      ...target,
      address: Buffer.from(
        getAddressBytes(
          parseRemoteAddress(
            this.name,
            'remotePoolAddress',
            params.remotePoolAddress,
            target.selector,
          ),
        ),
      ),
      add: params.add,
      ...(rentReceiver && { rentReceiver }),
    }
  }

  /**
   * `set_policy_remote_pool_entry` (`REMOTE_POOL_ROLE`'s policy gate).
   * @throws {@link CCTParamsInvalidError} if `authority` fails the gate, or the entry already
   *   exists (add) or does not (remove)
   */
  protected async plan(
    chain: SolanaChain,
    parsed: StagedPoolGroupWrite<ParsedEntry>,
  ): Promise<PoolGroupWritePlan<object>> {
    requireStage(
      parsed.programStage,
      '2i',
      parsed.ref.program,
      this.name,
      'set_policy_remote_pool_entry',
    )
    const { ref, authority, selector, policyId, address, add } = parsed
    const { group } = await readPoolGroup(this.name, chain, ref)
    requireGate(
      this.name,
      group,
      authority,
      { kind: 'policy', needed: { all: roleBit('REMOTE_POOL_ROLE') } },
      this.name,
    )
    const record =
      policyId === undefined
        ? poolGroupPdas.groupChain(ref.program, ref.group, selector)
        : poolGroupPdas.policyChain(
            ref.program,
            poolGroupPdas.policy(ref.program, ref.group, policyId),
            selector,
          )
    const entry = poolGroupPdas.policyRemotePoolEntry(ref.program, record, address)
    const entryInfo = await getAccountInfoFresh(chain.connection, entry)
    const exists = !!entryInfo
    if (exists === add)
      throw new CCTParamsInvalidError(
        this.name,
        'remotePoolAddress',
        add ? 'the record has this entry already' : 'the record has no such entry',
      )
    // a removal refunds the entry's stored payer (`PolicyRemotePoolEntry::PAYER_AT`, review A m3)
    const storedPayer =
      entryInfo && entryInfo.data.length >= ENTRY_PAYER_AT + 32
        ? new PublicKey(entryInfo.data.subarray(ENTRY_PAYER_AT, ENTRY_PAYER_AT + 32))
        : undefined
    const rentReceiver = add ? (parsed.rentReceiver ?? authority) : (storedPayer ?? authority)
    if (!add && parsed.rentReceiver && storedPayer && !parsed.rentReceiver.equals(storedPayer))
      throw new CCTParamsInvalidError(
        this.name,
        'rentReceiver',
        `the entry refunds its payer ${storedPayer.toBase58()} (InvalidPolicyRemotePoolEntry): leave rentReceiver unset`,
      )
    const ix = await setPolicyRemotePoolEntryInstruction(
      buildOf(chain, parsed, this.name),
      ref.group,
      authority,
      { selector, ...(policyId !== undefined && { policyId }) },
      address,
      add,
      rentReceiver,
    )
    return {
      group: ref.group,
      items: [singleItem(ix, authority, signerRole(group.owner, authority))],
      // the record's trusted pools change for every lane reading it: judged
      judge: { failsClosedSeverity: 'error' },
      expected: {
        [`records.${selector}.${policyId ?? 'group'}.entry.${address.toString('hex')}`]: exists,
      },
      extra: {},
    }
  }

  /** The entry a proposal writes. */
  protected fromInstructions(
    ref: ParsedPoolGroupRef,
    instructions: readonly TransactionInstruction[],
    guardOptions: PoolGroupGuardOptions,
  ): ParsedEntry {
    const [d] = decodeOne(this.name, instructions, ['setPolicyRemotePoolEntry'])
    const raw = field(d!.data, 'params', 'address', 'address')
    return {
      ...proposalBase(ref, d!.ix.keys[3]!.pubkey, guardOptions),
      ...targetOfData(d!.data),
      address: Buffer.from(raw instanceof Uint8Array ? raw : []),
      add: field(d!.data, 'params', 'add') === true,
      rentReceiver: d!.ix.keys[4]!.pubkey,
    }
  }
}

type ParsedBudget = ParsedRecordTarget & { op: { mode: 'narrow' | 'wide' } | { recount: number } }

/** Sets a record's send-budget mode, or recounts its wide lanes (2i P-L §8A). */
export class SetPoolGroupSendBudget extends PoolGroupWriteOperation<
  SetPoolGroupSendBudgetParams,
  ParsedBudget
> {
  readonly name = 'setPoolGroupSendBudget'

  /** @throws {@link CCTParamsInvalidError} if a param is invalid, or both or neither are given */
  protected override prepare(
    params: SolanaGenerateParams<SetPoolGroupSendBudgetParams>,
  ): ParsedBudget {
    if ((params.mode === undefined) === (params.recountWideLanes === undefined))
      throw new CCTParamsInvalidError(
        this.name,
        'mode',
        'give exactly one of mode and recountWideLanes',
      )
    const mode: unknown = params.mode
    if (mode !== undefined && mode !== 'narrow' && mode !== 'wide')
      throw new CCTParamsInvalidError(this.name, 'mode', "must be 'narrow' or 'wide'")
    if (params.recountWideLanes !== undefined)
      validateInteger(this.name, 'recountWideLanes', params.recountWideLanes, 0, 0xffff_ffff)
    return {
      ...parseGroupWrite(this.name, params),
      ...parseRecordTarget(this.name, params),
      op:
        params.mode !== undefined
          ? { mode: params.mode }
          : { recount: Number(params.recountWideLanes) },
    }
  }

  /**
   * `set_send_budget`: SECURITY's policy gate for a mode, the owner for a recount.
   * @throws {@link CCTParamsInvalidError} if `authority` fails the gate
   */
  protected async plan(
    chain: SolanaChain,
    parsed: StagedPoolGroupWrite<ParsedBudget>,
  ): Promise<PoolGroupWritePlan<object>> {
    requireStage(parsed.programStage, '2i', parsed.ref.program, this.name, 'set_send_budget')
    const { ref, authority, selector, policyId, op } = parsed
    const { group } = await readPoolGroup(this.name, chain, ref)
    requireGate(
      this.name,
      group,
      authority,
      'mode' in op
        ? { kind: 'policy', needed: { all: roleBit('SECURITY_ROLE') } }
        : { kind: 'owner' },
      this.name,
    )
    const ix = await setSendBudgetInstruction(
      buildOf(chain, parsed, this.name),
      ref.group,
      authority,
      { selector, ...(policyId !== undefined && { policyId }) },
      op,
    )
    return {
      group: ref.group,
      items: [singleItem(ix, authority, signerRole(group.owner, authority))],
      judge: null,
      expected: {},
      extra: {},
    }
  }

  /** The record and op a proposal writes. */
  protected fromInstructions(
    ref: ParsedPoolGroupRef,
    instructions: readonly TransactionInstruction[],
    guardOptions: PoolGroupGuardOptions,
  ): ParsedBudget {
    const [d] = decodeOne(this.name, instructions, ['setSendBudget'])
    const mode = field(d!.data, 'params', 'op', 'mode', 'mode')
    const recount = field(d!.data, 'params', 'op', 'recount', 'wideLaneCount')
    return {
      ...proposalBase(ref, d!.ix.keys[2]!.pubkey, guardOptions),
      ...targetOfData(d!.data),
      op:
        typeof mode === 'number'
          ? { mode: mode === 1 ? 'wide' : 'narrow' }
          : { recount: Number(recount ?? 0) },
    }
  }
}

/** The record-entry and send-budget ops, by name: the snapshot check runs their re-checks. @internal */
export const POOL_GROUP_RECORD_OPERATIONS = {
  setPoolGroupPolicyRemotePoolEntry: new SetPoolGroupPolicyRemotePoolEntry(),
  setPoolGroupSendBudget: new SetPoolGroupSendBudget(),
} as const
