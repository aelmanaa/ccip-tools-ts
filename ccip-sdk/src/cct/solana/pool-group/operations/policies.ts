/**
 * Named pool-group policies and lane assignments (S3b): `create_policy`, `close_policy`,
 * `init_policy_chain_record`, `close_policy_chain_record`, `edit_policy_chain_record`,
 * `set_policy_default`, `assign_lane_policies`, `reset_lane_buckets` (2h: six policy types and
 * a trust record, S8b). Program of record: chainlink-ccip-solana 5c9cfb9, `burnmint-token-pool/src/instructions/groups/policies.rs`,
 * `assign.rs` and `lanes.rs:634-743`.
 *
 * @packageDocumentation
 */

import { BN } from '@coral-xyz/anchor'
import {
  type AccountMeta,
  type TransactionInstruction,
  PublicKey,
  SystemProgram,
} from '@solana/web3.js'

import type { LaneRecordType } from '../../../../chain.ts'
import type { SolanaChain } from '../../../../solana/index.ts'
import {
  deriveTokenPoolChainConfigOverridePda,
  deriveTokenPoolChainConfigV2Pda,
} from '../../../../solana/token-pool.ts'
import { type convertRateLimiter, getMultipleAccountsInfoPaged } from '../../../../solana/utils.ts'
import { CCTParamsInvalidError, CCTStateChangedError } from '../../../errors.ts'
import { decodeRemoteAddress } from '../../../remote-address.ts'
import type { SolanaGenerateParams } from '../../operation.ts'
import {
  deriveTokenPoolChainConfigPda,
  deriveTokenPoolConfigPda,
} from '../../programs/token-pool.ts'
import { parseRateLimitConfig } from '../../token-pool/operations/set-chain-rate-limit.ts'
import { parsePublicKey, validateInteger } from '../../validate.ts'
import {
  type PolicyChainRecordAccount,
  type PoolGroupClassSourceByte,
  type PoolGroupLaneExt,
  classSourceByte,
  decodePoolGroupIdlAccount,
  poolGroupPdas,
  poolGroupRecordView,
  poolStateAllowListLen,
  readStateGroupTail,
} from '../accounts.ts'
import {
  POLICY_TYPE_INDEX,
  POOL_GROUP_POLICY_TYPES,
  decodeSections,
  decodeTypeBits,
  toBigInt,
  typeBit,
} from '../decode.ts'
import {
  counterHookMetas,
  fencedRecordMetas,
  groupSyncCopyPending,
  groupSyncMeta,
  groupSyncOpenSlot,
  isFencedGroup,
  requireBindingTargetOpen,
  requireChainRoom,
} from '../fence.ts'
import {
  type IdlPolicySections,
  type PoolGroupLaneState,
  isUnread,
  laneSectionsFor,
} from '../lane.ts'
import { createPoolGroupProgram, stageAtLeast } from '../program.ts'
import { poolState } from '../remote-lane.ts'
import {
  type SectionRoles,
  ALL_CLASS_ROLES,
  FINALITY_WRITE,
  finalityDiffers,
  isGroupOwner,
  policyRole,
  policyTypes,
  requireGate,
  sectionWriteRoles,
  typeRolesMask,
} from '../roles.ts'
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
  toIdlBucket,
} from '../sections.ts'
import {
  type PoolGroupWritePlan,
  type StagedPoolGroupWrite,
  PoolGroupWriteOperation,
} from '../write-operation.ts'
import type {
  AssignPoolGroupLanePoliciesParams,
  ClosePoolGroupPolicyParams,
  CreatePoolGroupPolicyParams,
  CreatePoolGroupPolicyResult,
  EditPoolGroupPolicyChainRecordParams,
  PoolGroupClassSourceInputEntry,
  PoolGroupGuardOptions,
  PoolGroupPolicyChainParams,
  PoolGroupTrustedPoolsSource,
  PoolGroupTypeSource,
  ResetPoolGroupLaneBucketsParams,
  ResetPoolGroupLaneBucketsResult,
  SetPoolGroupPolicyDefaultParams,
  SetPoolGroupPolicyRateLimitBucketParams,
} from '../write-types.ts'
import {
  type ParsedPoolGroupRef,
  decodeOwned,
  parseTokenAddresses,
  readPoolGroup,
  validateSelector,
} from './common.ts'
import { readFenceOf, requireSyncSlot, withTargetPage } from './group-sync.ts'
import { readPoolGroupLaneStates } from './lane.ts'
import {
  bindingSessionOf,
  fanOutRemovalItems,
  flaggedRecordRemovals,
  requireRateLimitDecimals,
  requireTargetRefsUnchanged,
} from './parity-guards.ts'
import {
  type ParsedGroupWrite,
  bigField,
  chainRecordMetas,
  decodeOne,
  eventAccounts,
  field,
  fittedItems,
  keyField,
  laneItems,
  minCCVActivationDelayOf,
  mintsOfPoolStates,
  parseGroupWrite,
  poolGroupTrustOf,
  proposalBase,
  requireRecordMigrated,
  signerRole,
} from './write-common.ts'

/** `MAX_NAMED_POLICY_SLOTS` (groups.rs:50). */
const MAX_NAMED_POLICY_SLOTS = 4
/** `Policy.provider_flags` bit 0 (b1 `POLICY_HAS_PROVIDER_CONFIG`): a named-scope `ProviderConfig` exists. */
const POLICY_HAS_PROVIDER_CONFIG = 1 << 0
/** `CLASS_SOURCE_*` (groups.rs:107-111). */
const SOURCE_INLINE = 0
const SOURCE_DEFAULT = 1
const SOURCE_FIRST_NAMED = 2

const u32 = (data: unknown, name: string) => Number(bigField(field(data, 'params', name)) ?? -1)

type ParsedPolicy = ParsedGroupWrite & { policyId: number }

/** Parses the shared fields and a policy id. */
function parsePolicyWrite(
  operation: string,
  params: SolanaGenerateParams<ClosePoolGroupPolicyParams>,
): ParsedPolicy {
  validateInteger(operation, 'policyId', params.policyId, 0, 0xffff_ffff)
  return { ...parseGroupWrite(operation, params), policyId: params.policyId }
}

/** Reads the group and one policy; refuses a policy that does not exist. @internal */
export async function readPolicy(
  operation: string,
  chain: SolanaChain,
  ref: ParsedPoolGroupRef,
  policyId: number,
  extra: PublicKey[] = [],
) {
  const address = poolGroupPdas.policy(ref.program, ref.group, policyId)
  const { group, now, extras } = await readPoolGroup(operation, chain, ref, [address, ...extra])
  const info = extras[0]
  if (!info)
    throw new CCTParamsInvalidError(
      operation,
      'policyId',
      `the pool group has no policy ${policyId}`,
    )
  return {
    group,
    now,
    address,
    policy: decodeOwned('policy', info, address, ref.program),
    extras: extras.slice(1),
  }
}

/** The single owner-or-policy-admin item of a write. */
const item = (
  ix: TransactionInstruction | TransactionInstruction[],
  owner: PublicKey,
  authority: PublicKey,
  created?: PublicKey,
) => ({
  tokenAddresses: [],
  instructions: Array.isArray(ix) ? ix : [ix],
  ...(created && { createdPdas: [created] }),
  signerRoles: { [authority.toBase58()]: signerRole(owner, authority) },
})

/**
 * The lanes one `assign_lane_policies` takes when the signer holds its role by a grant (b1 rule):
 * at the 48-record cap the grant is the 65th account lock even with a lookup table.
 */
export const ASSIGN_LANES_PER_TRANSACTION_VIA_GRANT = 3

// ─── policies ────────────────────────────────────────────────────────────────────────────────

type ParsedCreatePolicy = ParsedGroupWrite & {
  /** The `PolicyType` mask the policy carries. */
  classes: number
  policyId?: number
  /** The RATE_LIMIT decimals, exactly when the policy carries `rateLimit`. */
  rateLimitDecimals?: number
}

/** Creates a named policy at `nextPolicyId`. */
export class CreatePoolGroupPolicy extends PoolGroupWriteOperation<
  CreatePoolGroupPolicyParams,
  ParsedCreatePolicy,
  CreatePoolGroupPolicyResult
> {
  readonly name = 'createPoolGroupPolicy'

  /** @throws {@link CCTParamsInvalidError} if a param is invalid */
  protected override prepare(
    params: SolanaGenerateParams<CreatePoolGroupPolicyParams>,
  ): ParsedCreatePolicy {
    const types: unknown = params.recordTypes
    if (!Array.isArray(types) || !types.length)
      throw new CCTParamsInvalidError(this.name, 'recordTypes', 'must name at least one type')
    let bits = 0
    types.forEach((t: unknown, i) => {
      const type = POOL_GROUP_POLICY_TYPES.find((k) => k === t)
      if (!type)
        throw new CCTParamsInvalidError(
          this.name,
          `recordTypes[${i}]`,
          `must be one of ${POOL_GROUP_POLICY_TYPES.join(', ')}`,
        )
      bits |= typeBit(type)
    })
    const carriesRateLimit = (bits & typeBit('rateLimit')) !== 0
    if (carriesRateLimit && params.rateLimitDecimals === undefined)
      throw new CCTParamsInvalidError(
        this.name,
        'rateLimitDecimals',
        'a policy carrying rateLimit needs the decimals its records count in (RateLimitDecimalsRequired)',
      )
    if (!carriesRateLimit && params.rateLimitDecimals !== undefined)
      throw new CCTParamsInvalidError(
        this.name,
        'rateLimitDecimals',
        'only a policy carrying rateLimit takes decimals (RateLimitDecimalsRequired)',
      )
    if (params.rateLimitDecimals !== undefined)
      validateInteger(this.name, 'rateLimitDecimals', params.rateLimitDecimals, 0, 255)
    return {
      ...parseGroupWrite(this.name, params),
      classes: bits,
      ...(params.rateLimitDecimals !== undefined && {
        rateLimitDecimals: params.rateLimitDecimals,
      }),
    }
  }

  /**
   * `create_policy` at the group's `nextPolicyId` (sealed: a concurrent creator moves it).
   * @throws {@link CCTParamsInvalidError} if `authority` fails `policy_gate_types` over the policy's types (`CONFIG_ROLE`, `POLICY_ROLE`, or the role of every one)
   * @throws {@link CCTStateChangedError} if a proposal's id is no longer `nextPolicyId`
   */
  protected async plan(
    chain: SolanaChain,
    parsed: StagedPoolGroupWrite<ParsedCreatePolicy>,
  ): Promise<PoolGroupWritePlan<CreatePoolGroupPolicyResult>> {
    const { ref, authority } = parsed
    const { group } = await readPoolGroup(this.name, chain, ref)
    requireGate(
      this.name,
      group,
      authority,
      policyTypes(decodeTypeBits(parsed.classes)),
      'create_policy',
    )
    const policyId = parsed.policyId ?? group.nextPolicyId
    if (policyId !== group.nextPolicyId)
      throw new CCTStateChangedError(
        this.name,
        `group.nextPolicyId moved to ${group.nextPolicyId} (the proposal creates ${policyId}): re-plan`,
        {
          context: {
            changed: [
              { path: 'group.nextPolicyId', expected: policyId, actual: group.nextPolicyId },
            ],
          },
        },
      )
    const policy = poolGroupPdas.policy(ref.program, ref.group, policyId)
    const ix = await createPoolGroupProgram(chain, ref.program, parsed.payer)
      .methods.createPolicy({
        policyId,
        classes: parsed.classes,
        rateLimitDecimals: parsed.rateLimitDecimals ?? null,
      })
      .accountsStrict({
        group: ref.group,
        authority,
        policy,
        systemProgram: SystemProgram.programId,
        ...eventAccounts(ref.program),
      })
      .instruction()
    return {
      group: ref.group,
      items: [item(ix, group.owner, authority, policy)],
      // a policy is no lane account; its records come later
      judge: { scope: 'none' },
      expected: { 'group.nextPolicyId': group.nextPolicyId },
      extra: { policyId, policyAddress: policy.toBase58() },
    }
  }

  /** The policy a proposal creates. */
  protected fromInstructions(
    ref: ParsedPoolGroupRef,
    instructions: readonly TransactionInstruction[],
    guardOptions: PoolGroupGuardOptions,
  ): ParsedCreatePolicy {
    const [one] = decodeOne(this.name, instructions, ['createPolicy'])
    return {
      ...proposalBase(ref, one!.ix.keys[1]!.pubkey, guardOptions),
      classes: u32(one!.data, 'classes') & 0b11_1111,
      policyId: u32(one!.data, 'policyId'),
      ...(typeof field(one!.data, 'params', 'rateLimitDecimals') === 'number' && {
        rateLimitDecimals: Number(field(one!.data, 'params', 'rateLimitDecimals')),
      }),
    }
  }
}

/** Closes a named policy with no chain records. */
export class ClosePoolGroupPolicy extends PoolGroupWriteOperation<
  ClosePoolGroupPolicyParams,
  ParsedPolicy
> {
  readonly name = 'closePoolGroupPolicy'

  /** @throws {@link CCTParamsInvalidError} if a param is invalid */
  protected override prepare(
    params: SolanaGenerateParams<ClosePoolGroupPolicyParams>,
  ): ParsedPolicy {
    return parsePolicyWrite(this.name, params)
  }

  /**
   * `close_policy` (rent to the owner).
   * @throws {@link CCTParamsInvalidError} if `authority` fails `policy_gate` over the policy's classes (`CONFIG_ROLE`, `POLICY_ROLE`, or every type role of them), or the
   *   policy still has chain records
   */
  protected async plan(
    chain: SolanaChain,
    parsed: StagedPoolGroupWrite<ParsedPolicy>,
  ): Promise<PoolGroupWritePlan<object>> {
    const { ref, authority, policyId } = parsed
    const { group, address, policy } = await readPolicy(this.name, chain, ref, policyId)
    requireGate(
      this.name,
      group,
      authority,
      policyTypes(poolGroupRecordView(policy).recordTypes),
      'close_policy',
    )
    const chains = policy.chainSelectors.map(toBigInt)
    if (chains.length)
      throw new CCTParamsInvalidError(
        this.name,
        'policyId',
        `policy ${policyId} still has records for chains ${chains.join(', ')} (PolicyHasRecords): close them with closePoolGroupPolicyChainRecord first`,
      )
    // b1: no member may stay assigned; a named-scope ProviderConfig closes with the policy
    if (policy.memberRefCount > 0)
      throw new CCTParamsInvalidError(
        this.name,
        'policyId',
        `${policy.memberRefCount} member assignment(s) still name policy ${policyId} (PolicyHasMembers): move them off with assignPoolGroupMemberPolicies first`,
      )
    const hasProviderConfig = (policy.providerFlags & POLICY_HAS_PROVIDER_CONFIG) !== 0
    const ix = await createPoolGroupProgram(chain, ref.program, parsed.payer)
      .methods.closePolicy({ policyId })
      .accountsStrict({
        group: ref.group,
        policy: address,
        authority,
        rentReceiver: group.owner,
        ...eventAccounts(ref.program),
      })
      .remainingAccounts(
        hasProviderConfig
          ? [
              {
                pubkey: poolGroupPdas.providerConfig(ref.program, ref.group, address),
                isSigner: false,
                isWritable: true,
              },
            ]
          : [],
      )
      .instruction()
    return {
      group: ref.group,
      items: [item(ix, group.owner, authority)],
      judge: { scope: 'none' },
      expected: {
        [`policy.${policyId}.chainSelectors`]: chains,
        'group.owner': group.owner.toBase58(),
      },
      extra: {},
    }
  }

  /** The policy a proposal closes. */
  protected fromInstructions(
    ref: ParsedPoolGroupRef,
    instructions: readonly TransactionInstruction[],
    guardOptions: PoolGroupGuardOptions,
  ): ParsedPolicy {
    const [one] = decodeOne(this.name, instructions, ['closePolicy'])
    return {
      ...proposalBase(ref, one!.ix.keys[2]!.pubkey, guardOptions),
      policyId: u32(one!.data, 'policyId'),
    }
  }
}

// ─── policy chain records ────────────────────────────────────────────────────────────────────

type ParsedPolicyChain = ParsedPolicy & { selector: bigint }

/** Parses the shared fields, a policy id and a chain. */
function parsePolicyChainWrite(
  operation: string,
  params: SolanaGenerateParams<PoolGroupPolicyChainParams>,
): ParsedPolicyChain {
  return {
    ...parsePolicyWrite(operation, params),
    selector: validateSelector(operation, 'remoteChainSelector', params.remoteChainSelector),
  }
}

/** A proposal's policy and chain. */
const policyChainOf = (data: unknown) => ({
  policyId: u32(data, 'policyId'),
  selector: bigField(field(data, 'params', 'remoteChainSelector')) ?? 0n,
})

/** Creates a policy's record for one of the group's chains. */
export class InitPoolGroupPolicyChainRecord extends PoolGroupWriteOperation<
  PoolGroupPolicyChainParams,
  ParsedPolicyChain
> {
  readonly name = 'initPoolGroupPolicyChainRecord'

  /** @throws {@link CCTParamsInvalidError} if a param is invalid */
  protected override prepare(
    params: SolanaGenerateParams<PoolGroupPolicyChainParams>,
  ): ParsedPolicyChain {
    return parsePolicyChainWrite(this.name, params)
  }

  /**
   * `init_policy_chain_record` (a copy of the policy default, following it).
   * @throws {@link CCTParamsInvalidError} if `authority` fails `policy_gate` over the policy's classes (`CONFIG_ROLE`, `POLICY_ROLE`, or every type role of them), the group
   *   lacks the chain, the record exists, or the default fee is above the cap
   */
  protected async plan(
    chain: SolanaChain,
    parsed: StagedPoolGroupWrite<ParsedPolicyChain>,
  ): Promise<PoolGroupWritePlan<object>> {
    const { ref, authority, policyId, selector } = parsed
    const { group, address, policy } = await readPolicy(this.name, chain, ref, policyId)
    requireGate(
      this.name,
      group,
      authority,
      policyTypes(poolGroupRecordView(policy).recordTypes),
      'init_policy_chain_record',
    )
    if (!group.chainSelectors.some((c) => toBigInt(c) === selector))
      throw new CCTParamsInvalidError(
        this.name,
        'remoteChainSelector',
        `the pool group has no chain record for ${selector} (UnknownGroupChain): add it with addPoolGroupChain`,
      )
    const chains = policy.chainSelectors.map(toBigInt)
    if (chains.includes(selector))
      throw new CCTParamsInvalidError(
        this.name,
        'remoteChainSelector',
        `policy ${policyId} already has a record for chain ${selector}`,
      )
    const fenced = isFencedGroup(group)
    requireChainRoom(this.name, parsed.programStage, fenced, chains.length, {
      kind: 'policy',
      policyId,
    })
    requireBindingTargetOpen(this.name, group, policyId)
    if (poolGroupRecordView(policy).recordTypes.includes('fee')) {
      const fee = policy.defaultPolicy.fee.tokenTransferFeeConfig
      const bps = Math.max(fee.finalityBpsFee, fee.fastFinalityBpsFee)
      if (bps > group.maxBpsFee)
        throw new CCTParamsInvalidError(
          this.name,
          'policyId',
          `policy ${policyId}'s default FEE charges ${bps} bps, above the cap of ${group.maxBpsFee} (BpsFeeAboveGroupMax): lower it with setPoolGroupPolicyDefault first`,
        )
    }
    const record = poolGroupPdas.policyChain(ref.program, address, selector)
    const ix = await createPoolGroupProgram(chain, ref.program, parsed.payer)
      .methods.initPolicyChainRecord({ policyId, remoteChainSelector: new BN(selector.toString()) })
      .accountsStrict({
        group: ref.group,
        policy: address,
        authority,
        policyChainRecord: record,
        systemProgram: SystemProgram.programId,
        ...eventAccounts(ref.program),
      })
      // b2 (review M1): the create hook on a fenced group
      .remainingAccounts(counterHookMetas(fenced, ref.program, ref.group))
      .instruction()
    return {
      group: ref.group,
      items: [item(ix, group.owner, authority, record)],
      // a new record: no lane references it yet (assignments need it to exist)
      judge: { scope: 'none' },
      expected: {
        [`policy.${policyId}.chainSelectors`]: chains,
        'group.chainSelectors': group.chainSelectors.map(toBigInt),
      },
      extra: {},
    }
  }

  /** The record a proposal creates. */
  protected fromInstructions(
    ref: ParsedPoolGroupRef,
    instructions: readonly TransactionInstruction[],
    guardOptions: PoolGroupGuardOptions,
  ): ParsedPolicyChain {
    const [one] = decodeOne(this.name, instructions, ['initPolicyChainRecord'])
    return {
      ...proposalBase(ref, one!.ix.keys[2]!.pubkey, guardOptions),
      ...policyChainOf(one!.data),
    }
  }
}

/** Closes a policy chain record no lane references. */
export class ClosePoolGroupPolicyChainRecord extends PoolGroupWriteOperation<
  PoolGroupPolicyChainParams,
  ParsedPolicyChain
> {
  readonly name = 'closePoolGroupPolicyChainRecord'

  /** @throws {@link CCTParamsInvalidError} if a param is invalid */
  protected override prepare(
    params: SolanaGenerateParams<PoolGroupPolicyChainParams>,
  ): ParsedPolicyChain {
    return parsePolicyChainWrite(this.name, params)
  }

  /**
   * `close_policy_chain_record` (rent to the owner).
   * @throws {@link CCTParamsInvalidError} if `authority` fails `policy_gate` over the policy's classes (`CONFIG_ROLE`, `POLICY_ROLE`, or every type role of them), the
   *   record does not exist, or lanes reference it
   */
  protected async plan(
    chain: SolanaChain,
    parsed: StagedPoolGroupWrite<ParsedPolicyChain>,
  ): Promise<PoolGroupWritePlan<object>> {
    const { ref, authority, policyId, selector } = parsed
    const recordAddress = poolGroupPdas.policyChain(
      ref.program,
      poolGroupPdas.policy(ref.program, ref.group, policyId),
      selector,
    )
    const { group, address, policy, extras } = await readPolicy(this.name, chain, ref, policyId, [
      recordAddress,
    ])
    requireGate(
      this.name,
      group,
      authority,
      policyTypes(poolGroupRecordView(policy).recordTypes),
      'close_policy_chain_record',
    )
    if (!extras[0])
      throw new CCTParamsInvalidError(
        this.name,
        'remoteChainSelector',
        `policy ${policyId} has no record for chain ${selector}`,
      )
    const record = decodeOwned('policyChainRecord', extras[0], recordAddress, ref.program)
    if (record.laneRefCount !== 0)
      throw new CCTParamsInvalidError(
        this.name,
        'remoteChainSelector',
        `${record.laneRefCount} lane(s) still take classes from the record (PolicyInUse): reassign them with assignPoolGroupLanePolicies first`,
      )
    requireBindingTargetOpen(this.name, group, policyId)
    const ix = await createPoolGroupProgram(chain, ref.program, parsed.payer)
      .methods.closePolicyChainRecord({
        policyId,
        remoteChainSelector: new BN(selector.toString()),
      })
      .accountsStrict({
        group: ref.group,
        policy: address,
        policyChainRecord: recordAddress,
        authority,
        rentReceiver: group.owner,
        ...eventAccounts(ref.program),
      })
      // b2 (review M1): the close hook on a fenced group
      .remainingAccounts(counterHookMetas(isFencedGroup(group), ref.program, ref.group))
      .instruction()
    return {
      group: ref.group,
      items: [item(ix, group.owner, authority)],
      // the program closes it only with no lane references: no lane reads it
      judge: { scope: 'none' },
      expected: {
        [`policyChainRecord.${policyId}.${selector}.laneRefCount`]: record.laneRefCount,
        'group.owner': group.owner.toBase58(),
      },
      extra: {},
    }
  }

  /** The record a proposal closes. */
  protected fromInstructions(
    ref: ParsedPoolGroupRef,
    instructions: readonly TransactionInstruction[],
    guardOptions: PoolGroupGuardOptions,
  ): ParsedPolicyChain {
    const [one] = decodeOne(this.name, instructions, ['closePolicyChainRecord'])
    return {
      ...proposalBase(ref, one!.ix.keys[3]!.pubkey, guardOptions),
      ...policyChainOf(one!.data),
    }
  }
}

type ParsedPolicySection = ParsedPolicyChain & {
  section: SectionWrite
  detach: boolean
  fanOut?: boolean
}

/** Requires a policy (or its chain record) to carry a type, of any version. @internal */
export function requireCarried(
  operation: string,
  record: Parameters<typeof poolGroupRecordView>[0],
  type: LaneRecordType,
  id: number,
) {
  const { recordTypes } = poolGroupRecordView(record)
  if (!recordTypes.includes(type))
    throw new CCTParamsInvalidError(
      operation,
      'section.recordType',
      `policy ${id} does not carry ${type} (PolicyClassNotCarried); it carries ${recordTypes.join(', ')}`,
    )
}

/** Writes one type of a policy chain record, merged; detaching from the policy default is explicit. */
export class EditPoolGroupPolicyChainRecord extends PoolGroupWriteOperation<
  EditPoolGroupPolicyChainRecordParams,
  ParsedPolicySection
> {
  readonly name = 'editPoolGroupPolicyChainRecord'

  /** @throws {@link CCTParamsInvalidError} if a param is invalid */
  protected override prepare(
    params: SolanaGenerateParams<EditPoolGroupPolicyChainRecordParams>,
  ): ParsedPolicySection {
    const base = parsePolicyChainWrite(this.name, params)
    if (
      params.detachFromPolicyDefault !== undefined &&
      typeof params.detachFromPolicyDefault !== 'boolean'
    )
      throw new CCTParamsInvalidError(this.name, 'detachFromPolicyDefault', 'must be a boolean')
    return {
      ...base,
      section: {
        kind: 'update',
        update: parseSectionUpdate(this.name, params.section, base.selector),
      },
      detach: params.detachFromPolicyDefault === true,
      fanOut: params.fanOutRemovals === true,
    }
  }

  /**
   * `edit_policy_chain_record` with the section merged over the record's.
   * @throws {@link CCTParamsInvalidError} if `authority` fails the field-level policy gate, the policy does
   *   not carry it, the class follows the policy default without `detachFromPolicyDefault`, the fee
   *   is above the cap, or a lane guard refuses
   */
  protected async plan(
    chain: SolanaChain,
    parsed: StagedPoolGroupWrite<ParsedPolicySection>,
  ): Promise<PoolGroupWritePlan<object>> {
    const { ref, authority, policyId, selector, section } = parsed
    const type = sectionType(section)
    const recordAddress = poolGroupPdas.policyChain(
      ref.program,
      poolGroupPdas.policy(ref.program, ref.group, policyId),
      selector,
    )
    const { group, address, policy, extras } = await readPolicy(this.name, chain, ref, policyId, [
      recordAddress,
    ])
    requireCarried(this.name, policy, type, policyId)
    if (!extras[0])
      throw new CCTParamsInvalidError(
        this.name,
        'remoteChainSelector',
        `policy ${policyId} has no record for chain ${selector}: create it with initPoolGroupPolicyChainRecord`,
      )
    const record = decodeOwned('policyChainRecord', extras[0], recordAddress, ref.program)
    requireRecordMigrated(this.name, record, `policy ${policyId}'s record for ${selector}`)
    const view = poolGroupRecordView(record)
    const follows = view.inherits[type]
    const arg = sectionArg(this.name, section, record.sections, group.maxBpsFee)
    // review S8b M3: the record after the write must cover the long pool data it serves
    // (`PolicyChainRecord::validate_pool_data`: FEE read only when the record carries it)
    if (section.kind === 'update')
      requirePoolDataFee(
        this.name,
        mergedPoolDataFee(record.sections, arg),
        record.poolDataDemand,
        view.recordTypes.includes('fee'),
      )
    const r9 =
      section.kind === 'update'
        ? r9Findings(
            arg,
            mergedPoolDataFee(record.sections, arg),
            `the record of policy ${policyId} for ${selector}`,
          )
        : []
    requireGate(
      this.name,
      group,
      authority,
      { kind: 'policy', needed: sectionWriteRoles(record.sections, arg, follows) },
      'edit_policy_chain_record',
    )
    if (follows && !parsed.detach)
      throw new CCTParamsInvalidError(
        this.name,
        'detachFromPolicyDefault',
        `the record follows policy ${policyId}'s default for ${type}: writing it detaches it, so later setPoolGroupPolicyDefault writes no longer reach chain ${selector}. Pass detachFromPolicyDefault: true, or write the policy default`,
      )
    const ix = await createPoolGroupProgram(chain, ref.program, parsed.payer)
      .methods.editPolicyChainRecord({
        policyId,
        remoteChainSelector: new BN(selector.toString()),
        section: arg,
      })
      .accountsStrict({
        group: ref.group,
        policy: address,
        policyChainRecord: recordAddress,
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
      record.sections,
      arg,
    )
    return {
      group: ref.group,
      items: [
        item(ix, group.owner, authority),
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
        [`policyChainRecord.${policyId}.${selector}.${type}`]: sectionValue(
          record.sections,
          type,
          selector,
        ),
        [`policyChainRecord.${policyId}.${selector}.inherits`]: view.inherits,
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
  ): ParsedPolicySection {
    const [one] = decodeOne(this.name, instructions, ['editPolicyChainRecord'])
    return {
      ...proposalBase(ref, one!.ix.keys[3]!.pubkey, guardOptions),
      ...policyChainOf(one!.data),
      section: exactSection(this.name, field(one!.data, 'params', 'section')),
      detach: true,
    }
  }
}

type ParsedPolicyDefault = ParsedPolicy & { section: SectionWrite }

/** Writes one type of a policy default, into every chain record of the policy that follows it. */
export class SetPoolGroupPolicyDefault extends PoolGroupWriteOperation<
  SetPoolGroupPolicyDefaultParams,
  ParsedPolicyDefault
> {
  readonly name = 'setPoolGroupPolicyDefault'

  /** @throws {@link CCTParamsInvalidError} if a param is invalid */
  protected override prepare(
    params: SolanaGenerateParams<SetPoolGroupPolicyDefaultParams>,
  ): ParsedPolicyDefault {
    return {
      ...parsePolicyWrite(this.name, params),
      section: { kind: 'update', update: parseSectionUpdate(this.name, params.section, undefined) },
    }
  }

  /**
   * `set_policy_default` with every chain record of the policy (writable).
   * @throws {@link CCTParamsInvalidError} if `authority` fails the field-level policy gate, the policy does
   *   not carry it, the fee is above the cap, or a lane guard refuses
   */
  protected async plan(
    chain: SolanaChain,
    parsed: StagedPoolGroupWrite<ParsedPolicyDefault>,
  ): Promise<PoolGroupWritePlan<object>> {
    const { ref, authority, policyId, section } = parsed
    const type = sectionType(section)
    const { group, address, policy } = await readPolicy(this.name, chain, ref, policyId)
    requireCarried(this.name, policy, type, policyId)
    const arg = sectionArg(this.name, section, policy.defaultPolicy, group.maxBpsFee)
    // review S8b M3: the policy default after the write (no members of its own)
    if (section.kind === 'update')
      requirePoolDataFee(
        this.name,
        mergedPoolDataFee(policy.defaultPolicy, arg),
        undefined,
        poolGroupRecordView(policy).recordTypes.includes('fee'),
      )
    const r9 =
      section.kind === 'update'
        ? r9Findings(
            arg,
            mergedPoolDataFee(policy.defaultPolicy, arg),
            `policy ${policyId}'s default`,
          )
        : []
    requireGate(
      this.name,
      group,
      authority,
      { kind: 'policy', needed: sectionWriteRoles(policy.defaultPolicy, arg, false) },
      'set_policy_default',
    )
    const records: AccountMeta[] = policy.chainSelectors.map((c) => ({
      pubkey: poolGroupPdas.policyChain(ref.program, address, toBigInt(c)),
      isSigner: false,
      isWritable: true,
    }))
    // 2i b2: a fenced group's policy default write is a Begin in the policy's slot
    const sync = await readFenceOf(this.name, chain, ref, group)
    requireSyncSlot(this.name, sync, address, typeBit(type))
    const fenced = fencedRecordMetas(!!sync, ref.program, ref.group, records)
    const ix = await createPoolGroupProgram(chain, ref.program, parsed.payer)
      .methods.setPolicyDefault({
        policyId,
        section: arg,
      })
      .accountsStrict({
        group: ref.group,
        policy: address,
        authority,
        ...eventAccounts(ref.program),
      })
      .remainingAccounts(fenced.metas)
      .instruction()
    return {
      group: ref.group,
      items: [item(ix, group.owner, authority)],
      ...(fenced.paged && { pagedBegin: { policyId } }),
      judge: sectionJudge(section),
      ...(r9.length && { findings: r9 }),
      expected: {
        [`policy.${policyId}.defaultPolicy.${type}`]: sectionValue(
          policy.defaultPolicy,
          type,
          undefined,
        ),
        [`policy.${policyId}.chainSelectors`]: policy.chainSelectors.map(toBigInt),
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
  ): ParsedPolicyDefault {
    const [one] = decodeOne(this.name, instructions, ['setPolicyDefault'])
    return {
      ...proposalBase(ref, one!.ix.keys[2]!.pubkey, guardOptions),
      policyId: u32(one!.data, 'policyId'),
      section: exactSection(this.name, field(one!.data, 'params', 'section')),
    }
  }
}

// ─── lanes: assignments and bucket resets ────────────────────────────────────────────────────

/** The type sources an assignment writes: bytes per type, the slots they use, and the trust byte. */
type RawSources = {
  /** Per `PolicyType` index (`type_source[6]`). */
  typeSource: number[]
  policySlots: PublicKey[]
  /** `trusted_pools_source`: `null` keeps each lane's own. */
  trust: number | null
}

/**
 * A lane's tail sources after an assignment, as `target_refs` reads them: the written type sources
 * and slots, and the written trust (or the lane's own when the write keeps it).
 */
function sourcesAfter(ext: PoolGroupLaneExt, sources: RawSources): PoolGroupLaneExt {
  const at = (t: LaneRecordType): PoolGroupClassSourceByte =>
    classSourceByte(sources.typeSource[POLICY_TYPE_INDEX[t]]!) ?? { kind: 'inline' }
  const trust = sources.trust === null ? ext.trustedPoolsSource : classSourceByte(sources.trust)
  return {
    ...ext,
    extRevision: 1,
    typeSource: {
      connection: at('connection'),
      remotePool: at('remotePool'),
      rateLimit: at('rateLimit'),
      fee: at('fee'),
      destOverhead: at('destOverhead'),
      security: at('security'),
    },
    trustedPoolsSource: trust && trust.kind !== 'inline' ? trust : null,
    policySlots: sources.policySlots.map((p) =>
      p.equals(PublicKey.default) ? null : p.toBase58(),
    ),
  }
}

/** The policy a source names through the tail's slots (`null` when not a named slot). */
const namedPolicyOf = (ext: PoolGroupLaneExt, source: PoolGroupClassSourceByte) =>
  source.kind === 'policy' ? ext.policySlots[source.slot] : null

type ParsedAssign = ParsedGroupWrite & {
  selector: bigint
  /** The lanes, by mint (or, from a proposal, by pool `State`). */
  lanes: { mints: PublicKey[] } | { states: PublicKey[] }
  sources: { input: PoolGroupTypeSource; trust?: PoolGroupTrustedPoolsSource } | { raw: RawSources }
  /** Inline default buckets written after the assignment, in the same transaction. */
  buckets: InlineBucket[]
}

/** An inline default bucket an assignment writes with it (`inlineRateLimitBuckets`). */
type InlineBucket = {
  mint: PublicKey
  direction: 'outbound' | 'inbound'
  config: IdlRateLimit
  /** The lane's fast-finality (FTF) bucket, in its override (S9 §3.3, Q6). */
  fastFinality: boolean
}

/** A rate-limit config as the program's IDL takes it. */
type IdlRateLimit = { enabled: boolean; capacity: BN; rate: BN }

/** Whether a decoded value is an IDL rate-limit config. */
const isIdlRateLimit = (v: unknown): v is IdlRateLimit =>
  typeof Reflect.get(Object(v), 'enabled') === 'boolean' &&
  BN.isBN(Reflect.get(Object(v), 'capacity')) &&
  BN.isBN(Reflect.get(Object(v), 'rate'))

/** A family-neutral rate-limit config as the program's IDL takes it. @internal */
export const toIdlRateLimit = (c: {
  enabled: boolean
  capacity: bigint
  rate: bigint
}): IdlRateLimit => ({
  enabled: c.enabled,
  capacity: new BN(c.capacity.toString()),
  rate: new BN(c.rate.toString()),
})

/**
 * `require_per_lane_security_write_allowed` (2i P-G `g/assign.rs`, `6b40498`): on a group-driven
 * lane, a per-lane assignment may leave SECURITY where it is or bring it home (the group record),
 * never move it elsewhere (inline or a named record). Hand-linked lanes are unrestricted. b1 makes
 * the home the member's assigned SECURITY policy (`driven_security_home`).
 * @throws {@link CCTParamsInvalidError} (`LaneGroupDriven`) otherwise
 * @internal
 */
export function requireDrivenSecurityHome(
  operation: string,
  where: string,
  before: Pick<PoolGroupLaneExt, 'groupDriven' | 'typeSource' | 'policySlots'>,
  after: Pick<PoolGroupLaneExt, 'typeSource' | 'policySlots'>,
): void {
  if (!before.groupDriven) return
  const home = (e: Pick<PoolGroupLaneExt, 'typeSource' | 'policySlots'>) => {
    const s = e.typeSource.security
    return s.kind === 'policy' ? `policy:${e.policySlots[s.slot]}` : s.kind
  }
  const was = home(before)
  const next = home(after)
  if (next === was || next === 'default') return
  throw new CCTParamsInvalidError(
    operation,
    'typeSource.security',
    `${where} is group-driven: its SECURITY stays on the group record (LaneGroupDriven, 2i); assign the group record's CCVs instead, or close the lane`,
  )
}

/** Parses one source entry: inline, the group default or a policy id. */
function parseSourceEntry(
  operation: string,
  param: string,
  v: unknown,
): PoolGroupClassSourceInputEntry {
  const kind: unknown = typeof v === 'object' && v !== null ? Reflect.get(v, 'kind') : undefined
  if (kind === 'inline') return { kind: 'inline' }
  if (kind === 'default') return { kind: 'default' }
  if (kind === 'policy') {
    const id: unknown = Reflect.get(Object(v), 'policyId')
    if (typeof id !== 'number' || !Number.isInteger(id) || id < 0 || id > 0xffff_ffff)
      throw new CCTParamsInvalidError(operation, `${param}.policyId`, 'must be a policy id (u32)')
    return { kind: 'policy', policyId: id }
  }
  throw new CCTParamsInvalidError(
    operation,
    param,
    "must be { kind: 'inline' }, { kind: 'default' } or { kind: 'policy', policyId }",
  )
}

/** Parses a type-source assignment: every one of the six types, each inline, default or a policy. */
function parseTypeSource(operation: string, value: unknown): PoolGroupTypeSource {
  if (typeof value !== 'object' || value === null)
    throw new CCTParamsInvalidError(operation, 'typeSource', 'must give a source for every type')
  const out = {} as PoolGroupTypeSource
  for (const type of POOL_GROUP_POLICY_TYPES)
    out[type] = parseSourceEntry(operation, `typeSource.${type}`, Reflect.get(value, type))
  return out
}

/** Parses a trust source: none, the group record or a policy id. @internal */
export function parseTrustedPoolsSource(
  operation: string,
  param: string,
  value: unknown,
): PoolGroupTrustedPoolsSource {
  if (typeof value === 'object' && value !== null && Reflect.get(value, 'kind') === 'none')
    return { kind: 'none' }
  const entry = parseSourceEntry(operation, param, value)
  if (entry.kind === 'inline')
    throw new CCTParamsInvalidError(
      operation,
      param,
      "must be { kind: 'none' }, { kind: 'default' } or { kind: 'policy', policyId }",
    )
  return entry
}

type IdlFinality = PolicyChainRecordAccount['sections']['connection']['allowedFinalityConfig']
/** A record's RATE_LIMIT section. */
type IdlRateLimitSection = PolicyChainRecordAccount['sections']['rateLimit']

/** `ChainConfigV2.allowed_finality_config` (after discriminator, bump, version, selector, mint). */
function inlineFinality(data: Buffer | undefined): IdlFinality | undefined {
  if (!data || data.length < 54) return undefined
  return { flags: data.readUInt16LE(50), blockDepth: data.readUInt16LE(52) }
}

/** A lane's stored source byte (`ClassSource` encoding). @internal */
export const sourceByte = (s: PoolGroupClassSourceByte): number =>
  s.kind === 'inline'
    ? SOURCE_INLINE
    : s.kind === 'default'
      ? SOURCE_DEFAULT
      : SOURCE_FIRST_NAMED + s.slot

/** The policy a source byte names on `slots` (`null` for inline, the group record and none). */
const slotPolicy = (byte: number | null, slots: readonly (string | null)[]) =>
  byte !== null && byte >= SOURCE_FIRST_NAMED ? (slots[byte - SOURCE_FIRST_NAMED] ?? null) : null

/** The lane's trust byte after an assignment (`assign_lane`): only while RemotePool is inline. */
const trustAfter = (ext: PoolGroupLaneExt, next: RawSources): number | null => {
  if (next.typeSource[POLICY_TYPE_INDEX.remotePool] !== SOURCE_INLINE) return null
  const byte =
    next.trust ?? (ext.trustedPoolsSource ? sourceByte(ext.trustedPoolsSource) : SOURCE_INLINE)
  return byte === SOURCE_INLINE ? null : byte
}

/**
 * `assignment_roles` (assign.rs): the role of every type whose source byte or named policy changes,
 * `REMOTE_POOL_ROLE` when the trusted record changes (M4), plus `FINALITY_WRITE` when the lane's
 * effective allowed finality changes; a no-op assignment needs any one type role.
 */
function assignmentRoles(
  ext: PoolGroupLaneExt,
  next: RawSources,
  finalityChanges: boolean,
): SectionRoles {
  const nextSlots = next.policySlots.map((p) => (p.equals(PublicKey.default) ? null : p.toBase58()))
  const changed = POOL_GROUP_POLICY_TYPES.filter((type) => {
    const before = sourceByte(ext.typeSource[type])
    const after = next.typeSource[POLICY_TYPE_INDEX[type]]!
    return before !== after || slotPolicy(before, ext.policySlots) !== slotPolicy(after, nextSlots)
  })
  const trustBefore = ext.trustedPoolsSource ? sourceByte(ext.trustedPoolsSource) : null
  const trust = trustAfter(ext, next)
  if (
    (trustBefore !== trust ||
      slotPolicy(trustBefore, ext.policySlots) !== slotPolicy(trust, nextSlots)) &&
    !changed.includes('remotePool')
  )
    changed.push('remotePool')
  if (!changed.length) return { any: ALL_CLASS_ROLES }
  return { all: typeRolesMask(changed) | (finalityChanges ? FINALITY_WRITE : 0) }
}

/**
 * The program's type-source bytes, policy slots and trust byte of an assignment: distinct policies
 * in type order, then the trust record. `reserved` keeps a policy the lanes' kept trust names at its
 * slot (`validate_sources`: the trust slot must hold it).
 */
function rawSources(
  program: PublicKey,
  group: PublicKey,
  input: PoolGroupTypeSource,
  trust: PoolGroupTrustedPoolsSource | undefined,
  reserved?: { slot: number; policy: PublicKey },
): RawSources {
  const slots: (PublicKey | null)[] = Array.from({ length: MAX_NAMED_POLICY_SLOTS }, () => null)
  if (reserved) slots[reserved.slot] = reserved.policy
  const slotOf = (policyId: number) => {
    const policy = poolGroupPdas.policy(program, group, policyId)
    let at = slots.findIndex((p) => p?.equals(policy))
    if (at < 0) {
      at = slots.findIndex((p) => p === null)
      if (at < 0)
        throw new CCTParamsInvalidError(
          'assignPoolGroupLanePolicies',
          'typeSource',
          `a lane holds at most ${MAX_NAMED_POLICY_SLOTS} named policies (its type sources and trust record together)`,
        )
      slots[at] = policy
    }
    return SOURCE_FIRST_NAMED + at
  }
  const typeSource = POOL_GROUP_POLICY_TYPES.map((type) => {
    const s = input[type]
    return s.kind === 'inline'
      ? SOURCE_INLINE
      : s.kind === 'default'
        ? SOURCE_DEFAULT
        : slotOf(s.policyId)
  })
  const trustByte =
    trust === undefined
      ? null
      : trust.kind === 'none'
        ? SOURCE_INLINE
        : trust.kind === 'default'
          ? SOURCE_DEFAULT
          : slotOf(trust.policyId)
  // `validate_sources`: a reserved slot no source uses any more is left empty
  if (reserved && trustByte !== null) {
    const used = [...typeSource, trustByte].includes(SOURCE_FIRST_NAMED + reserved.slot)
    if (!used) slots[reserved.slot] = null
  }
  return {
    typeSource,
    policySlots: slots.map((p) => p ?? PublicKey.default),
    trust: trustByte,
  }
}

/** Assigns lanes' six policy types to inline, the group default or named policies. */
export class AssignPoolGroupLanePolicies extends PoolGroupWriteOperation<
  AssignPoolGroupLanePoliciesParams,
  ParsedAssign
> {
  readonly name = 'assignPoolGroupLanePolicies'

  /** @throws {@link CCTParamsInvalidError} if a param is invalid */
  protected override prepare(
    params: SolanaGenerateParams<AssignPoolGroupLanePoliciesParams>,
  ): ParsedAssign {
    const base = parseGroupWrite(this.name, params)
    const mints = parseTokenAddresses(this.name, params.tokenAddresses)
    if (!mints?.length)
      throw new CCTParamsInvalidError(this.name, 'tokenAddresses', 'must name at least one lane')
    const input = parseTypeSource(this.name, params.typeSource)
    const trust =
      params.trustedPoolsSource === undefined
        ? undefined
        : parseTrustedPoolsSource(this.name, 'trustedPoolsSource', params.trustedPoolsSource)
    if (trust && trust.kind !== 'none' && input.remotePool.kind !== 'inline')
      throw new CCTParamsInvalidError(
        this.name,
        'trustedPoolsSource',
        'a trust record applies only while RemotePool is inline (InvalidClassSource): set typeSource.remotePool to inline, or omit trustedPoolsSource',
      )
    const buckets: InlineBucket[] = (params.inlineRateLimitBuckets ?? []).map((b, i) => {
      const at = `inlineRateLimitBuckets[${i}]`
      if (input.rateLimit.kind !== 'inline')
        throw new CCTParamsInvalidError(
          this.name,
          at,
          'inline buckets go with an assignment that moves RATE_LIMIT inline (typeSource.rateLimit inline)',
        )
      const mint = parsePublicKey(this.name, `${at}.tokenAddress`, b.tokenAddress)
      if (!mints.some((m) => m.equals(mint)))
        throw new CCTParamsInvalidError(
          this.name,
          `${at}.tokenAddress`,
          'must be one of tokenAddresses',
        )
      const direction: unknown = b.direction
      if (direction !== 'outbound' && direction !== 'inbound')
        throw new CCTParamsInvalidError(
          this.name,
          `${at}.direction`,
          "must be 'outbound' or 'inbound'",
        )
      const fastFinality: unknown = b.fastFinality
      if (fastFinality !== undefined && typeof fastFinality !== 'boolean')
        throw new CCTParamsInvalidError(this.name, `${at}.fastFinality`, 'must be a boolean')
      return {
        mint,
        direction,
        config: toIdlRateLimit(parseRateLimitConfig(this.name, `${at}.config`, b.config)),
        fastFinality: fastFinality === true,
      }
    })
    const seen = new Set(
      buckets.map(
        (b) => `${b.mint.toBase58()}/${b.direction}/${b.fastFinality ? 'ftf' : 'default'}`,
      ),
    )
    if (seen.size !== buckets.length)
      throw new CCTParamsInvalidError(
        this.name,
        'inlineRateLimitBuckets',
        'names one bucket of a lane twice',
      )
    return {
      ...base,
      selector: validateSelector(this.name, 'remoteChainSelector', params.remoteChainSelector),
      lanes: { mints },
      sources: { input, ...(trust && { trust }) },
      buckets,
    }
  }

  /**
   * `assign_lane_policies`, as many lanes per instruction as one transaction fits. Passes every
   * named record the lanes reference before or after (writable), then per lane its `State`,
   * `ChainConfig`, `ChainConfigV2` and FTF override.
   * @throws {@link CCTParamsInvalidError} if a lane is not linked to the group or not at tail
   *   revision 1 (`LaneNotMigrated`), a policy does not exist, carry its type or have a record for
   *   the chain, the lanes keep different trust records in conflicting slots, `authority` fails the
   *   gate, two multisigs would have to co-sign, or a lane guard refuses
   */
  protected async plan(
    chain: SolanaChain,
    parsed: StagedPoolGroupWrite<ParsedAssign>,
  ): Promise<PoolGroupWritePlan<object>> {
    const { ref, authority, selector } = parsed
    const {
      group,
      now,
      extras: [gcpInfo],
    } = await readPoolGroup(this.name, chain, ref, [
      poolGroupPdas.groupChain(ref.program, ref.group, selector),
    ])
    if (!gcpInfo)
      throw new CCTParamsInvalidError(
        this.name,
        'remoteChainSelector',
        `the pool group has no chain record for ${selector}`,
      )
    const gcpAddress = poolGroupPdas.groupChain(ref.program, ref.group, selector)
    const gcp = decodeOwned('groupChainPolicy', gcpInfo, gcpAddress, ref.program)

    // the lanes: linked to this group, at tail revision 1 (6-type assignments need the 2h tail)
    const mints =
      'mints' in parsed.lanes
        ? parsed.lanes.mints
        : await mintsOfPoolStates(this.name, chain, ref.program, parsed.lanes.states)
    const states = await readPoolGroupLaneStates(
      chain,
      ref.program,
      mints.map((mint) => ({ mint, selector })),
    )
    const linked = mints.map((mint, i) => {
      const where = `the lane of ${mint.toBase58()} toward ${selector}`
      const s = states[i]
      if (!s || isUnread(s))
        throw new CCTParamsInvalidError(
          this.name,
          'tokenAddresses',
          `${where} cannot be read${s ? ` (${s.reason})` : ': it does not exist'}`,
        )
      if (!s.ext || s.ext.poolGroupAddress !== ref.group.toBase58())
        throw new CCTParamsInvalidError(
          this.name,
          'tokenAddresses',
          `${where} is not linked to this pool group (LaneNotLinkedToGroup): link it first`,
        )
      if (s.ext.extRevision < 1)
        throw new CCTParamsInvalidError(
          this.name,
          'tokenAddresses',
          `${where} is at tail revision 0 (LaneNotMigrated): run migratePoolGroupLanes (permissionless) for chain ${selector} first`,
        )
      return { mint, where, s, ext: s.ext }
    })

    let sources: RawSources
    if ('raw' in parsed.sources) sources = parsed.sources.raw
    else {
      const { input, trust } = parsed.sources
      // a kept named trust (trust omitted, RemotePool inline) keeps its slot: every lane's must agree
      let reserved: { slot: number; policy: PublicKey } | undefined
      if (trust === undefined && input.remotePool.kind === 'inline')
        for (const { ext, where } of linked) {
          const t = ext.trustedPoolsSource
          if (t?.kind !== 'policy') continue
          const policy = new PublicKey(ext.policySlots[t.slot]!)
          if (reserved && (reserved.slot !== t.slot || !reserved.policy.equals(policy)))
            throw new CCTParamsInvalidError(
              this.name,
              'trustedPoolsSource',
              `${where} trusts policy ${policy.toBase58()} in slot ${t.slot}, another lane a different slot or policy: one assignment writes one slot table, so pass trustedPoolsSource explicitly or assign the lanes separately`,
            )
          reserved = { slot: t.slot, policy }
        }
      // review S8b M2: a kept trust slot that no type source names is in the one slot table the
      // whole batch writes, so a lane without that trust would hold an unused slot
      // (`validate_sources`: InvalidClassSource); every lane must keep the same trust
      if (reserved) {
        const named = POOL_GROUP_POLICY_TYPES.some((type) => {
          const src = input[type]
          return (
            src.kind === 'policy' &&
            poolGroupPdas.policy(ref.program, ref.group, src.policyId).equals(reserved.policy)
          )
        })
        const without = linked.find(({ ext }) => {
          const t = ext.trustedPoolsSource
          return t?.kind !== 'policy' || ext.policySlots[t.slot] !== reserved.policy.toBase58()
        })
        if (!named && without)
          throw new CCTParamsInvalidError(
            this.name,
            'trustedPoolsSource',
            `the batch keeps the trust record of policy ${reserved.policy.toBase58()} (slot ${reserved.slot}), which ${without.where} does not trust: its lanes would hold an unused slot (InvalidClassSource); assign the lanes that keep the trust separately from the others, or pass trustedPoolsSource explicitly`,
          )
      }
      sources = rawSources(ref.program, ref.group, input, trust, reserved)
    }

    // the named policies and their records on this chain: each must carry the types assigned to it
    const slotRecords = sources.policySlots.map((p) =>
      p.equals(PublicKey.default) ? null : poolGroupPdas.policyChain(ref.program, p, selector),
    )
    const named = sources.policySlots.flatMap((p, slot) =>
      p.equals(PublicKey.default) ? [] : [{ slot, p }],
    )
    const namedInfos = await getMultipleAccountsInfoPaged(chain.connection, [
      ...named.map((n) => n.p),
      ...named.map((n) => slotRecords[n.slot]!),
    ])
    named.forEach(({ slot, p }, i) => {
      const policyInfo = namedInfos[i]
      const recordInfo = namedInfos[named.length + i]
      if (!policyInfo)
        throw new CCTParamsInvalidError(
          this.name,
          'typeSource',
          `no policy at ${p.toBase58()} (slot ${slot})`,
        )
      const policy = decodeOwned('policy', policyInfo, p, ref.program)
      if (!recordInfo)
        throw new CCTParamsInvalidError(
          this.name,
          'typeSource',
          `policy ${policy.policyId} has no record for chain ${selector} (PolicyRecordMissing): create it with initPoolGroupPolicyChainRecord`,
        )
      POOL_GROUP_POLICY_TYPES.forEach((type) => {
        if (sources.typeSource[POLICY_TYPE_INDEX[type]] === SOURCE_FIRST_NAMED + slot)
          requireCarried(this.name, policy, type, policy.policyId)
      })
      if (sources.trust === SOURCE_FIRST_NAMED + slot)
        requireCarried(this.name, policy, 'remotePool', policy.policyId)
    })
    /** The decoded named record of a source byte, if it names a slot. */
    const namedRecordOf = (byte: number) => {
      const at = named.findIndex((n) => n.slot === byte - SOURCE_FIRST_NAMED)
      if (byte < SOURCE_FIRST_NAMED || at < 0) return undefined
      return decodeOwned(
        'policyChainRecord',
        namedInfos[named.length + at]!,
        slotRecords[named[at]!.slot]!,
        ref.program,
      ).sections
    }
    /** The bound RATE_LIMIT decimals of the named record a source byte names (`null`: unbound). */
    const namedBindingOf = (byte: number) => {
      const at = named.findIndex((n) => n.slot === byte - SOURCE_FIRST_NAMED)
      return at < 0
        ? undefined
        : poolGroupRecordView(
            decodeOwned(
              'policyChainRecord',
              namedInfos[named.length + at]!,
              slotRecords[named[at]!.slot]!,
              ref.program,
            ),
          ).rateLimitDecimals
    }
    /** The sections a source byte reads after the assignment (`null`: inline). */
    const sectionsAfter = (byte: number) =>
      byte === SOURCE_INLINE ? null : byte === SOURCE_DEFAULT ? gcp.policy : namedRecordOf(byte)

    const overrideAddresses = mints.map((m) =>
      deriveTokenPoolChainConfigOverridePda(ref.program, selector, m),
    )
    const [stateInfos, v2Infos, overrideInfos] = await Promise.all([
      getMultipleAccountsInfoPaged(
        chain.connection,
        mints.map((m) => deriveTokenPoolConfigPda(ref.program, m)),
      ),
      getMultipleAccountsInfoPaged(
        chain.connection,
        mints.map((m) => deriveTokenPoolChainConfigV2Pda(ref.program, selector, m)),
      ),
      // the fast-finality overrides: their buckets settle on a RATE_LIMIT switch too (PX-S1)
      getMultipleAccountsInfoPaged(chain.connection, overrideAddresses),
    ])
    const afterNamedFinality = sectionsAfter(sources.typeSource[POLICY_TYPE_INDEX.connection]!)
      ?.connection.allowedFinalityConfig
    // the RATE_LIMIT configs the lanes apply after the assignment (`null`: their own, inline)
    const rateLimitByte = sources.typeSource[POLICY_TYPE_INDEX.rateLimit]!
    const rateLimitSections = sectionsAfter(rateLimitByte)
    const rateLimitAfter: IdlRateLimitSection | null | undefined =
      rateLimitSections === null ? null : rateLimitSections?.rateLimit
    const before = new Set<string>()
    // 2h: an open binding session freezes each lane's references to its target (Q10 / N4 b)
    const session = bindingSessionOf(group)
    const sessionTarget =
      session &&
      (session.targetPolicyId === null
        ? null
        : poolGroupPdas.policy(ref.program, ref.group, session.targetPolicyId).toBase58())
    // G2: RATE_LIMIT moving to a record needs it bound to the mint's decimals (assign.rs:293-319)
    const rateLimitBinding =
      rateLimitByte === SOURCE_INLINE
        ? undefined
        : rateLimitByte === SOURCE_DEFAULT
          ? poolGroupRecordView(gcp).rateLimitDecimals
          : namedBindingOf(rateLimitByte)
    const lanes = linked.map(({ mint, where, s, ext }, i) => {
      const info = stateInfos[i]
      const stateAddress = deriveTokenPoolConfigPda(ref.program, mint)
      const pool = info
        ? poolState(stateAddress, info, `the pool State of ${mint.toBase58()}`)
        : null
      if (!pool || isUnread(pool))
        throw new CCTParamsInvalidError(
          this.name,
          'tokenAddresses',
          `${mint.toBase58()} has no pool State`,
        )
      const after = sourcesAfter(ext, sources)
      // 2i P-G (MJ-1, N-2): a group-driven lane keeps SECURITY on its home, the group record; a
      // per-lane move elsewhere fails `LaneGroupDriven` for every signer, the owner included
      if (stageAtLeast(parsed.programStage, '2i'))
        requireDrivenSecurityHome(this.name, where, ext, after)
      // b1: a driven lane takes no per-lane assignment: its sources follow its member
      if (stageAtLeast(parsed.programStage, '2i-b1') && ext.groupDriven)
        throw new CCTParamsInvalidError(
          this.name,
          'tokenAddresses',
          `${where} is group-driven: on b1 its sources follow its member (LaneGroupDriven): assign the member (assignPoolGroupMemberPolicies), its lanes resync; or hand-link the lane`,
        )
      // b1 RB.2-1 (FR3.3 re-homing): under the CCV notice, a role cannot move a hand-linked lane's
      // SECURITY back to the group default once its member was ever assigned; it pins the member's
      // named SECURITY policy explicitly, or the group owner acts
      if (
        stageAtLeast(parsed.programStage, '2i-b1') &&
        after.typeSource.security.kind === 'default' &&
        ext.typeSource.security.kind !== 'default' &&
        !isGroupOwner(group, authority) &&
        minCCVActivationDelayOf(group, now) > 0n &&
        info
      ) {
        const tail = readStateGroupTail(info.data, poolStateAllowListLen(info.data))
        if (tail.layout === 'group64' && tail.assignmentEpoch !== 0)
          throw new CCTParamsInvalidError(
            this.name,
            'typeSource.security',
            `${where}: under the CCV notice a role cannot move SECURITY back to the group default once the member was assigned (CcvChangeNeedsNotice): pin the member's named SECURITY policy explicitly, or the group owner moves it`,
          )
      }
      requireTargetRefsUnchanged(
        this.name,
        'typeSource',
        session ? sessionTarget : undefined,
        ext,
        after,
        where,
      )
      const rateLimitMoves =
        rateLimitByte !== SOURCE_INLINE &&
        (sourceByte(ext.typeSource.rateLimit) !== rateLimitByte ||
          namedPolicyOf(ext, ext.typeSource.rateLimit) !==
            namedPolicyOf(after, after.typeSource.rateLimit))
      if (rateLimitMoves && rateLimitBinding !== undefined)
        requireRateLimitDecimals(
          this.name,
          'typeSource.rateLimit',
          rateLimitBinding,
          mint.toBase58(),
          pool.state.decimals,
          rateLimitByte === SOURCE_DEFAULT
            ? `the pool group's chain record for ${selector}`
            : 'the RATE_LIMIT policy record',
        )
      // the gate (`token_gate(assignment_roles)`, assign.rs): the role of every type whose source
      // changes, and the token-profile writers when the effective finality changes (D7)
      const inline = inlineFinality(v2Infos[i]?.data)
      const finalitySource = laneSectionsFor(s, 'connection')
      const finalityBefore = isUnread(finalitySource)
        ? undefined
        : finalitySource
          ? finalitySource.connection.allowedFinalityConfig
          : inline
      const finalityAfter =
        sources.typeSource[POLICY_TYPE_INDEX.connection] === SOURCE_INLINE
          ? inline
          : afterNamedFinality
      // an effective finality that cannot be read counts as changing (fail closed)
      const finalityChanges =
        !finalityBefore || !finalityAfter || finalityDiffers(finalityBefore, finalityAfter)
      requireGate(
        this.name,
        group,
        authority,
        { kind: 'token', needed: assignmentRoles(ext, sources, finalityChanges) },
        `assign_lane_policies for ${where}`,
      )
      // live PX-S1: a RATE_LIMIT source switch never refills (settle_config_switch): warn when a
      // bucket comes out below its new capacity, with what it holds and when it is full again
      if (rateLimitAfter !== undefined && sourceByte(ext.typeSource.rateLimit) !== rateLimitByte)
        warnLowBuckets(
          chain,
          this.name,
          where,
          s,
          rateLimitAfter,
          overrideInfos[i]?.owner.equals(ref.program)
            ? decodePoolGroupIdlAccount(
                'chainConfigOverride',
                overrideInfos[i]!.data,
                overrideAddresses[i]!.toBase58(),
              ).base
            : null,
        )
      // records the lane references now: their counts move, so they are passed too
      const refs = ext.policySlots.flatMap((p) =>
        p ? [poolGroupPdas.policyChain(ref.program, new PublicKey(p), selector).toBase58()] : [],
      )
      for (const r of refs) before.add(r)
      return {
        mint,
        refs,
        ownPools: s.chainConfig.base.remote.poolAddresses.map((p) =>
          decodeRemoteAddress(Buffer.from(p.address), selector),
        ),
        sources: [
          ...POOL_GROUP_POLICY_TYPES.map((type) => sourceByte(ext.typeSource[type])),
          ext.trustedPoolsSource ? sourceByte(ext.trustedPoolsSource) : null,
          ext.policySlots,
        ],
        metas: [
          { pubkey: stateAddress, isSigner: false, isWritable: false },
          {
            pubkey: deriveTokenPoolChainConfigPda(ref.program, selector, mint),
            isSigner: false,
            isWritable: true,
          },
          {
            pubkey: deriveTokenPoolChainConfigV2Pda(ref.program, selector, mint),
            isSigner: false,
            isWritable: true,
          },
          {
            pubkey: deriveTokenPoolChainConfigOverridePda(ref.program, selector, mint),
            isSigner: false,
            isWritable: true,
          },
        ],
      }
    })
    const records = [
      ...new Set([...slotRecords.flatMap((r) => (r ? [r.toBase58()] : [])), ...before]),
    ].map((r) => ({ pubkey: new PublicKey(r), isSigner: false, isWritable: true }))
    const recordInfos = await getMultipleAccountsInfoPaged(
      chain.connection,
      records.map((r) => r.pubkey),
    )

    const client = createPoolGroupProgram(chain, ref.program, parsed.payer)
    // each instruction passes the slot records and the records its own lanes reference (S3b m6)
    const slotRecordKeys = slotRecords.flatMap((r) => (r ? [r.toBase58()] : []))
    const build = (chunk: typeof lanes) => {
      const own = [...new Set([...slotRecordKeys, ...chunk.flatMap((l) => l.refs)])].map((r) => ({
        pubkey: new PublicKey(r),
        isSigner: false,
        isWritable: true,
      }))
      return client.methods
        .assignLanePolicies({
          remoteChainSelector: new BN(selector.toString()),
          typeSource: sources.typeSource,
          policySlots: sources.policySlots,
          recordCount: own.length,
          trustedPoolsSource: sources.trust,
          // slots 4-5 (2i a15) are b1's: trailing bytes a 2h program ignores, empty on 2i
          extraPolicySlots: [PublicKey.default, PublicKey.default],
          // b1: a per-lane assignment (the resync is `resyncPoolGroupMemberLanes`)
          followMember: false,
        })
        .accountsStrict({
          group: ref.group,
          groupChainPolicy: gcpAddress,
          authority,
          systemProgram: SystemProgram.programId,
          ...eventAccounts(ref.program),
        })
        .remainingAccounts([...own, ...chunk.flatMap((l) => l.metas)])
        .instruction()
    }
    // review S8e M3: the inline buckets of lanes whose RATE_LIMIT moves inline, written right after
    // the assignment in the same transaction (the program refuses them before it: RateLimitFromGroup)
    for (const b of parsed.buckets)
      requireGate(
        this.name,
        group,
        authority,
        { kind: 'token', needed: { all: typeRolesMask(['rateLimit']) } },
        `set_member_lane_inline (RateLimitBucket) for the lane of ${b.mint.toBase58()} toward ${selector}`,
      )
    const bucketIxs = (chunk: typeof lanes) =>
      Promise.all(
        parsed.buckets
          .filter((b) => chunk.some((l) => l.mint.equals(b.mint)))
          .map((b) =>
            client.methods
              .setMemberLaneInline({
                mint: b.mint,
                remoteChainSelector: new BN(selector.toString()),
                update: {
                  rateLimitBucket: {
                    direction: b.direction === 'outbound' ? { outbound: {} } : { inbound: {} },
                    fastFinality: b.fastFinality,
                    config: b.config,
                  },
                },
              })
              .accountsStrict({
                group: ref.group,
                chainConfig: deriveTokenPoolChainConfigPda(ref.program, selector, b.mint),
                chainConfigV2: deriveTokenPoolChainConfigV2Pda(ref.program, selector, b.mint),
                authority,
                systemProgram: SystemProgram.programId,
                ...eventAccounts(ref.program),
              })
              // an FTF bucket lives in the lane's override, the one remaining account
              .remainingAccounts(
                b.fastFinality
                  ? [
                      {
                        pubkey: deriveTokenPoolChainConfigOverridePda(
                          ref.program,
                          selector,
                          b.mint,
                        ),
                        isSigner: false,
                        isWritable: true,
                      },
                    ]
                  : [],
              )
              .instruction(),
          ),
      )
    // b1 rule (2i): a grant adds a read-only account, which tips a lane batch at the 48-record cap
    // from 64 to 65 account locks even with a lookup table: at most 3 lanes per instruction then
    const viaGrant = parsed.signerGrants.has(authority.toBase58())
    const items = await fittedItems(this.name, chain, parsed, lanes, build, {
      signerRoles: { [authority.toBase58()]: signerRole(group.owner, authority) },
      tokenAddressesOf: (chunk) => chunk.map((l) => l.mint.toBase58()),
      describe: (l) => `the lane of ${l.mint.toBase58()}`,
      ...(viaGrant && {
        admits: (chunk: readonly unknown[]) =>
          chunk.length <= ASSIGN_LANES_PER_TRANSACTION_VIA_GRANT,
      }),
      ...(parsed.buckets.length && { postludeOf: bucketIxs }),
    })
    // the pools these lanes trust after the assignment: the RemotePool record, or (inline) their
    // own pools and the trust record's (§5.4)
    const remotePoolSections = sectionsAfter(sources.typeSource[POLICY_TYPE_INDEX.remotePool]!)
    const recordPools = (sections: IdlPolicySections | undefined) =>
      sections
        ? decodeSections(sections, 0n, selector).connection.remotePools.map((p) => p.address)
        : []
    const trusted = remotePoolSections
      ? recordPools(remotePoolSections)
      : [
          ...new Set([
            ...lanes.flatMap((l) => l.ownPools),
            ...(sources.trust !== null && sources.trust !== SOURCE_INLINE
              ? recordPools(sectionsAfter(sources.trust) ?? undefined)
              : []),
          ]),
        ]
    return {
      group: ref.group,
      items,
      judge: { failsClosedSeverity: 'error' },
      judgeEach: true,
      expected: {
        'group.owner': group.owner.toBase58(),
        'group.openMembership': group.openMembership,
        [`lanes.${selector}.typeSources`]: lanes.map((l) => [l.mint.toBase58(), l.sources]),
        [`lanes.${selector}.records`]: records.map((r, i) => [
          r.pubkey.toBase58(),
          !!recordInfos[i],
        ]),
      },
      extra: {
        poolGroupTrust: await poolGroupTrustOf(this.name, chain, ref, group, [
          { remoteChainSelector: selector, addresses: trusted },
        ]),
      },
    }
  }

  /** The assignment a proposal writes, and its lanes by pool `State`. */
  protected fromInstructions(
    ref: ParsedPoolGroupRef,
    instructions: readonly TransactionInstruction[],
    guardOptions: PoolGroupGuardOptions,
  ): ParsedAssign {
    const all = decodeOne(
      this.name,
      instructions,
      ['assignLanePolicies', 'setMemberLaneInline'],
      false,
    )
    const ixs = all.filter((x) => x.name === 'assignLanePolicies')
    if (!ixs.length)
      throw new CCTParamsInvalidError(
        this.name,
        'transactions',
        'must hold at least one assign_lane_policies',
      )
    const first = ixs[0]!
    // the inline buckets written with it (inlineRateLimitBuckets)
    const buckets: InlineBucket[] = all
      .filter((x) => x.name === 'setMemberLaneInline')
      .map(({ data }) => {
        const b: unknown = Reflect.get(Object(field(data, 'params', 'update')), 'rateLimitBucket')
        const config: unknown = Reflect.get(Object(b), 'config')
        const fastFinality: unknown = Reflect.get(Object(b), 'fastFinality')
        if (!b || typeof fastFinality !== 'boolean' || !isIdlRateLimit(config))
          throw new CCTParamsInvalidError(
            this.name,
            'transactions',
            'an assignment carries only set_member_lane_inline RateLimitBucket writes',
          )
        return {
          mint: keyField(this.name, data, 'params', 'mint'),
          config,
          fastFinality,
          direction:
            'outbound' in Object(Reflect.get(Object(b), 'direction'))
              ? ('outbound' as const)
              : ('inbound' as const),
        }
      })
    const raw = field(first.data, 'params', 'typeSource')
    const slots = field(first.data, 'params', 'policySlots')
    const trust = field(first.data, 'params', 'trustedPoolsSource')
    return {
      ...proposalBase(ref, first.ix.keys[2]!.pubkey, guardOptions),
      selector: bigField(field(first.data, 'params', 'remoteChainSelector')) ?? 0n,
      // per lane, after the 6 fixed accounts and the records: State, ChainConfig, V2, override
      lanes: {
        states: ixs.flatMap(({ ix, data }) =>
          ix.keys
            .slice(6 + u32(data, 'recordCount'))
            .filter((_, i) => i % 4 === 0)
            .map((k) => k.pubkey),
        ),
      },
      sources: {
        raw: {
          typeSource: Array.isArray(raw) ? raw.map(Number) : [],
          policySlots: Array.isArray(slots)
            ? slots.map((_, i) =>
                keyField(this.name, first.data, 'params', 'policySlots', String(i)),
              )
            : [],
          trust: typeof trust === 'number' ? trust : null,
        },
      },
      buckets,
    }
  }
}

/** The mints of pool `State` accounts (a proposal names lanes by them). */

type ParsedReset = ParsedGroupWrite & {
  selector: bigint
  /** The lanes, by mint (or, from a proposal, by `ChainConfigV2`). */
  lanes: { mints: PublicKey[] } | { v2s: PublicKey[] }
  /** The named policy, or every lane's own RATE_LIMIT source (`'bySource'`); omitted, the default. */
  policyId?: number | 'bySource'
}

/** A lane's buckets a reset refills (both FTF ones only when it has an override). */
const RESET_BUCKETS = ['outbound', 'inbound'] as const
const RESET_FTF_BUCKETS = ['ftfOutbound', 'ftfInbound'] as const

/** Refills lanes' buckets to the capacities of the record they take RATE_LIMIT from. */
export class ResetPoolGroupLaneBuckets extends PoolGroupWriteOperation<
  ResetPoolGroupLaneBucketsParams,
  ParsedReset,
  ResetPoolGroupLaneBucketsResult
> {
  readonly name = 'resetPoolGroupLaneBuckets'

  /** @throws {@link CCTParamsInvalidError} if a param is invalid */
  protected override prepare(
    params: SolanaGenerateParams<ResetPoolGroupLaneBucketsParams>,
  ): ParsedReset {
    const base = parseGroupWrite(this.name, params)
    const mints = parseTokenAddresses(this.name, params.tokenAddresses)
    if (!mints?.length)
      throw new CCTParamsInvalidError(this.name, 'tokenAddresses', 'must name at least one lane')
    if (params.policyId !== undefined && params.policyId !== 'bySource')
      validateInteger(this.name, 'policyId', params.policyId, 0, 0xffff_ffff)
    return {
      ...base,
      selector: validateSelector(this.name, 'remoteChainSelector', params.remoteChainSelector),
      lanes: { mints },
      ...(params.policyId !== undefined && { policyId: params.policyId }),
    }
  }

  /**
   * `reset_lane_buckets`, as many lanes per instruction as one transaction fits: the named record
   * first when the source is a policy, then per lane its `ChainConfig`, `ChainConfigV2` and
   * override. With `policyId: 'bySource'` the lanes are grouped by their own RATE_LIMIT source (the
   * group record or each named record), one set of instructions per source; the result lists the
   * resets per source and every bucket it refills (`refills`).
   * @throws {@link CCTParamsInvalidError} if `authority` may not write RATE_LIMIT, a lane is not
   *   linked to the group or does not take RATE_LIMIT from the target record (any record, with
   *   `'bySource'`), or the record is missing or does not carry RATE_LIMIT
   */
  protected async plan(
    chain: SolanaChain,
    parsed: StagedPoolGroupWrite<ParsedReset>,
  ): Promise<PoolGroupWritePlan<ResetPoolGroupLaneBucketsResult>> {
    const { ref, authority, selector } = parsed
    const gcpAddress = poolGroupPdas.groupChain(ref.program, ref.group, selector)
    const {
      group,
      extras: [gcpInfo],
    } = await readPoolGroup(this.name, chain, ref, [gcpAddress])
    requireGate(this.name, group, authority, policyRole('RATE_LIMIT_ROLE'), 'reset_lane_buckets')
    if (!gcpInfo)
      throw new CCTParamsInvalidError(
        this.name,
        'remoteChainSelector',
        `the pool group has no chain record for ${selector}`,
      )
    const mints =
      'mints' in parsed.lanes
        ? parsed.lanes.mints
        : await mintsOfV2s(chain, ref.program, parsed.lanes.v2s)
    const states = await readPoolGroupLaneStates(
      chain,
      ref.program,
      mints.map((mint) => ({ mint, selector })),
    )
    const bySource = parsed.policyId === 'bySource'
    // per source (the Policy address, or '' for the group default): its lanes
    const sources = new Map<string, { mint: PublicKey; override: boolean }[]>()
    mints.forEach((mint, i) => {
      const where = `the lane of ${mint.toBase58()} toward ${selector}`
      const s = states[i]
      if (!s || isUnread(s))
        throw new CCTParamsInvalidError(this.name, 'tokenAddresses', `${where} cannot be read`)
      if (s.ext?.poolGroupAddress !== ref.group.toBase58())
        throw new CCTParamsInvalidError(
          this.name,
          'tokenAddresses',
          `${where} is not linked to this pool group`,
        )
      const source = s.ext.classSource.rateLimit
      const sourcePolicy = source.kind === 'policy' ? s.ext.policySlots[source.slot] : undefined
      const wanted =
        typeof parsed.policyId === 'number'
          ? poolGroupPdas.policy(ref.program, ref.group, parsed.policyId).toBase58()
          : undefined
      const fromTarget = bySource
        ? source.kind !== 'inline' && (source.kind === 'default' || !!sourcePolicy)
        : wanted
          ? sourcePolicy === wanted
          : source.kind === 'default'
      if (!fromTarget)
        throw new CCTParamsInvalidError(
          this.name,
          'tokenAddresses',
          `${where} does not take RATE_LIMIT from ${bySource ? 'a record' : wanted ? `policy ${parsed.policyId}` : 'the group default'} (RateLimitNotFromGroup): ${source.kind === 'policy' ? "pass its policyId, or 'bySource'" : 'its buckets are its own'}`,
        )
      const key = source.kind === 'default' ? '' : (sourcePolicy ?? '')
      sources.set(key, [
        ...(sources.get(key) ?? []),
        { mint, override: !!s.ftfOverride && s.ftfOverride !== 'missing' },
      ])
    })
    const policyKeys = [...sources.keys()].filter((k) => k)
    const policyInfos = await getMultipleAccountsInfoPaged(
      chain.connection,
      policyKeys.flatMap((k) => [
        new PublicKey(k),
        poolGroupPdas.policyChain(ref.program, new PublicKey(k), selector),
      ]),
    )
    const policyIdOf = new Map<string, number>()
    policyKeys.forEach((k, i) => {
      const info = policyInfos[2 * i]
      const recordInfo = policyInfos[2 * i + 1]
      if (!info)
        throw new CCTParamsInvalidError(this.name, 'policyId', `the policy ${k} does not exist`)
      const policyId = decodeOwned('policy', info, new PublicKey(k), ref.program).policyId
      if (!recordInfo)
        throw new CCTParamsInvalidError(
          this.name,
          'policyId',
          `policy ${policyId} has no record for chain ${selector} (PolicyRecordMissing)`,
        )
      const record = poolGroupPdas.policyChain(ref.program, new PublicKey(k), selector)
      requireCarried(
        this.name,
        decodeOwned('policyChainRecord', recordInfo, record, ref.program),
        'rateLimit',
        policyId,
      )
      policyIdOf.set(k, policyId)
    })
    const client = createPoolGroupProgram(chain, ref.program, parsed.payer)
    const items = []
    const resets: ResetPoolGroupLaneBucketsResult['resets'] = []
    const refills: ResetPoolGroupLaneBucketsResult['refills'] = []
    for (const [key, list] of sources) {
      const policyId = key ? policyIdOf.get(key)! : undefined
      const record = key
        ? poolGroupPdas.policyChain(ref.program, new PublicKey(key), selector)
        : null
      const build = (metas: AccountMeta[]) =>
        client.methods
          .resetLaneBuckets({
            remoteChainSelector: new BN(selector.toString()),
            policyId: policyId ?? null,
          })
          .accountsStrict({
            group: ref.group,
            groupChainPolicy: gcpAddress,
            authority,
            ...eventAccounts(ref.program),
          })
          .remainingAccounts([
            ...(record ? [{ pubkey: record, isSigner: false, isWritable: false }] : []),
            ...metas,
          ])
          .instruction()
      const lanes = list.map(({ mint }) => ({
        mint,
        metas: [
          {
            pubkey: deriveTokenPoolChainConfigPda(ref.program, selector, mint),
            isSigner: false,
            isWritable: true,
          },
          {
            pubkey: deriveTokenPoolChainConfigV2Pda(ref.program, selector, mint),
            isSigner: false,
            // 2i P-T: the reset stamps an unsynced revision-1+ lane (`RATE_LIMIT_SYNCED`), so its
            // ChainConfigV2 is written (a read-only one is refused, InvalidInputs)
            isWritable: stageAtLeast(parsed.programStage, '2i'),
          },
          {
            pubkey: deriveTokenPoolChainConfigOverridePda(ref.program, selector, mint),
            isSigner: false,
            isWritable: true,
          },
        ],
      }))
      items.push(
        ...(await laneItems(this.name, chain, parsed, lanes, build, {
          [authority.toBase58()]: signerRole(group.owner, authority),
        })),
      )
      resets.push({
        source: policyId === undefined ? 'group' : { policyId },
        tokenAddresses: list.map((l) => l.mint.toBase58()),
      })
      for (const l of list)
        refills.push({
          tokenAddress: l.mint.toBase58(),
          remoteChainSelector: selector,
          buckets: [...RESET_BUCKETS, ...(l.override ? RESET_FTF_BUCKETS : [])],
        })
    }
    return {
      group: ref.group,
      items,
      // a refill loosens every lane it resets: all are judged
      judge: { failsClosedSeverity: 'error' },
      judgeEach: true,
      expected: {
        [`lanes.${selector}.rateLimitFrom`]: bySource
          ? resets.map((r) => (r.source === 'group' ? 'default' : r.source.policyId))
          : (parsed.policyId ?? 'default'),
      },
      extra: { resets, refills },
    }
  }

  /** The lanes a proposal resets, by `ChainConfigV2`. */
  protected fromInstructions(
    ref: ParsedPoolGroupRef,
    instructions: readonly TransactionInstruction[],
    guardOptions: PoolGroupGuardOptions,
  ): ParsedReset {
    const ixs = decodeOne(this.name, instructions, ['resetLaneBuckets'], false)
    const first = ixs[0]!
    const idOf = (d: (typeof ixs)[number]) => bigField(field(d.data, 'params', 'policyId'))
    const policyRaw = idOf(first)
    const mixed = ixs.some((d) => idOf(d) !== policyRaw)
    return {
      ...proposalBase(ref, first.ix.keys[2]!.pubkey, guardOptions),
      selector: bigField(field(first.data, 'params', 'remoteChainSelector')) ?? 0n,
      lanes: {
        v2s: ixs.flatMap((d) =>
          d.ix.keys
            .slice(5 + (idOf(d) === undefined ? 0 : 1))
            .filter((_, i) => i % 3 === 1)
            .map((k) => k.pubkey),
        ),
      },
      ...(mixed
        ? { policyId: 'bySource' as const }
        : policyRaw !== undefined && { policyId: Number(policyRaw) }),
    }
  }
}

/** The mints of `ChainConfigV2` accounts. */
async function mintsOfV2s(chain: SolanaChain, program: PublicKey, v2s: PublicKey[]) {
  const infos = await getMultipleAccountsInfoPaged(chain.connection, v2s)
  return v2s.map((address, i) => {
    const info = infos[i]
    if (!info)
      throw new CCTParamsInvalidError(
        'resetPoolGroupLaneBuckets',
        'transactions',
        `no ChainConfigV2 at ${address.toBase58()}`,
      )
    return decodeOwned('chainConfigV2', info, address, program).mint
  })
}

/** The named-policy and lane ops, by name: the snapshot check runs their re-checks. @internal */
// ─── set_policy_rate_limit_bucket ────────────────────────────────────────────────────────────

type ParsedBucket = ParsedGroupWrite & {
  policyId?: number
  selector?: bigint
  direction: 'outbound' | 'inbound'
  fastFinality: boolean
  config: ReturnType<typeof toIdlBucket>
  detach: boolean
}

/** The `RateLimitPolicy` field a bucket write sets. */
const bucketKey = (direction: 'outbound' | 'inbound', fastFinality: boolean) =>
  fastFinality ? (direction === 'outbound' ? 'ftfOutbound' : 'ftfInbound') : direction

/** Sets one bucket of a RATE_LIMIT default or record (G17: only a changed config refills). */
export class SetPoolGroupPolicyRateLimitBucket extends PoolGroupWriteOperation<
  SetPoolGroupPolicyRateLimitBucketParams,
  ParsedBucket
> {
  readonly name = 'setPoolGroupPolicyRateLimitBucket'

  /** @throws {@link CCTParamsInvalidError} if a param is invalid */
  protected override prepare(
    params: SolanaGenerateParams<SetPoolGroupPolicyRateLimitBucketParams>,
  ): ParsedBucket {
    const base = parseGroupWrite(this.name, params)
    if (params.policyId !== undefined)
      validateInteger(this.name, 'policyId', params.policyId, 0, 0xffff_ffff)
    const direction: unknown = params.direction
    if (direction !== 'outbound' && direction !== 'inbound')
      throw new CCTParamsInvalidError(this.name, 'direction', "must be 'outbound' or 'inbound'")
    if (typeof params.fastFinality !== 'boolean')
      throw new CCTParamsInvalidError(this.name, 'fastFinality', 'must be a boolean')
    if (params.detachFromDefault !== undefined && typeof params.detachFromDefault !== 'boolean')
      throw new CCTParamsInvalidError(this.name, 'detachFromDefault', 'must be a boolean')
    return {
      ...base,
      ...(params.policyId !== undefined && { policyId: params.policyId }),
      ...(params.remoteChainSelector !== undefined && {
        selector: validateSelector(this.name, 'remoteChainSelector', params.remoteChainSelector),
      }),
      direction,
      fastFinality: params.fastFinality,
      config: toIdlBucket(parseRateLimitConfig(this.name, 'config', params.config)),
      detach: params.detachFromDefault === true,
    }
  }

  /**
   * `set_policy_rate_limit_bucket`: a default passes every chain record that may follow it
   * (writable; a named policy's `Policy` first), a record write passes that record.
   * @throws {@link CCTParamsInvalidError} if `authority` fails `policy_gate(RATE_LIMIT)`, the target
   *   does not exist, does not carry RATE_LIMIT or is version 1, a record follows its default
   *   without `detachFromDefault`, or a lane guard refuses
   */
  protected async plan(
    chain: SolanaChain,
    parsed: StagedPoolGroupWrite<ParsedBucket>,
  ): Promise<PoolGroupWritePlan<object>> {
    const { ref, authority, policyId, selector } = parsed
    const key = bucketKey(parsed.direction, parsed.fastFinality)
    const policy =
      policyId === undefined ? undefined : poolGroupPdas.policy(ref.program, ref.group, policyId)
    const record =
      selector === undefined
        ? undefined
        : policy
          ? poolGroupPdas.policyChain(ref.program, policy, selector)
          : poolGroupPdas.groupChain(ref.program, ref.group, selector)
    const reads = [...(policy ? [policy] : []), ...(record ? [record] : [])]
    const { group, extras } = await readPoolGroup(this.name, chain, ref, reads)
    requireGate(
      this.name,
      group,
      authority,
      policyRole('RATE_LIMIT_ROLE'),
      'set_policy_rate_limit_bucket',
    )
    const what =
      `${policyId === undefined ? 'the pool group' : `policy ${policyId}`}'s ` +
      (selector === undefined ? 'default' : `record for ${selector}`)
    let metas: AccountMeta[]
    let current: unknown
    // 2i b2: the GroupSync of a fenced group; the page a named record is owed; a paged Begin
    const sync = await readFenceOf(this.name, chain, ref, group)
    let pageFirst: { policyId: number; record: PublicKey } | undefined
    let paged: { policyId: number | null } | undefined
    if (policy) {
      if (!extras[0])
        throw new CCTParamsInvalidError(
          this.name,
          'policyId',
          `the pool group has no policy ${policyId}`,
        )
      const p = decodeOwned('policy', extras[0], policy, ref.program)
      requireCarried(this.name, p, 'rateLimit', policyId!)
      if (record) {
        if (!extras[1])
          throw new CCTParamsInvalidError(
            this.name,
            'remoteChainSelector',
            `policy ${policyId} has no record for chain ${selector} (PolicyRecordMissing)`,
          )
        const r = decodeOwned('policyChainRecord', extras[1], record, ref.program)
        requireRecordMigrated(this.name, r, what)
        const inherits = poolGroupRecordView(r).inherits.rateLimit
        requireDetach(this.name, what, inherits, parsed.detach)
        metas = [{ pubkey: record, isSigner: false, isWritable: true }]
        current = r.sections.rateLimit[key]
        // 2i b2 FR3 (N-2 for RATE_LIMIT): on a fenced group the GroupSync follows the record, and
        // a follower the open session still owes the RATE_LIMIT copy is paged first, in this
        // transaction (`require_rate_limit_copied`, else GroupSyncPending)
        if (sync) {
          metas.push(groupSyncMeta(ref.program, ref.group, false))
          const slot = groupSyncOpenSlot(sync, policy)
          if (slot && groupSyncCopyPending(slot, r.syncedEpoch, inherits, typeBit('rateLimit'))) {
            pageFirst = { policyId: policyId!, record }
            current = p.defaultPolicy.rateLimit[key]
          }
        }
      } else {
        requireSyncSlot(this.name, sync, policy, typeBit('rateLimit'))
        const fenced = fencedRecordMetas(
          !!sync,
          ref.program,
          ref.group,
          p.chainSelectors.map((c) => ({
            pubkey: poolGroupPdas.policyChain(ref.program, policy, toBigInt(c)),
            isSigner: false,
            isWritable: true,
          })),
        )
        metas = [{ pubkey: policy, isSigner: false, isWritable: true }, ...fenced.metas]
        if (fenced.paged) paged = { policyId: policyId! }
        current = p.defaultPolicy.rateLimit[key]
      }
    } else if (record) {
      if (!extras[0])
        throw new CCTParamsInvalidError(
          this.name,
          'remoteChainSelector',
          `the pool group has no chain record for ${selector}`,
        )
      const r = decodeOwned('groupChainPolicy', extras[0], record, ref.program)
      requireRecordMigrated(this.name, r, what)
      const inherits = poolGroupRecordView(r).inherits.rateLimit
      requireDetach(this.name, what, inherits, parsed.detach)
      metas = [{ pubkey: record, isSigner: false, isWritable: true }]
      // b2 FR3: a fenced group follower's detaching write starts from the group default
      current = sync && inherits ? group.defaultPolicy.rateLimit[key] : r.policy.rateLimit[key]
    } else {
      const fenced = fencedRecordMetas(
        !!sync,
        ref.program,
        ref.group,
        chainRecordMetas(ref.program, ref.group, group.chainSelectors),
      )
      metas = fenced.metas
      if (fenced.paged) paged = { policyId: null }
      current = group.defaultPolicy.rateLimit[key]
    }
    const ix = await createPoolGroupProgram(chain, ref.program, parsed.payer)
      .methods.setPolicyRateLimitBucket({
        remoteChainSelector: selector === undefined ? null : new BN(selector.toString()),
        policyId: policyId ?? null,
        direction: parsed.direction === 'outbound' ? { outbound: {} } : { inbound: {} },
        fastFinality: parsed.fastFinality,
        config: parsed.config,
      })
      .accountsStrict({ group: ref.group, authority, ...eventAccounts(ref.program) })
      .remainingAccounts(metas)
      .instruction()
    return {
      group: ref.group,
      items: [
        item(
          await withTargetPage(chain, parsed, this.name, pageFirst ? { pageFirst } : {}, ix),
          group.owner,
          authority,
        ),
      ],
      ...(paged && { pagedBegin: paged }),
      judge: { scope: 'loosened', failsClosedSeverity: 'error' },
      expected: {
        [`rateLimitBucket.${policyId ?? 'group'}.${selector ?? 'default'}.${key}`]: current,
        'group.chainSelectors': group.chainSelectors.map(toBigInt),
      },
      extra: {},
    }
  }

  /** The bucket a proposal writes. */
  protected fromInstructions(
    ref: ParsedPoolGroupRef,
    instructions: readonly TransactionInstruction[],
    guardOptions: PoolGroupGuardOptions,
  ): ParsedBucket {
    const [one] = decodeOne(this.name, instructions, ['setPolicyRateLimitBucket'])
    const data = one!.data
    const policyId = field(data, 'params', 'policyId')
    const selector = bigField(field(data, 'params', 'remoteChainSelector'))
    const direction = field(data, 'params', 'direction')
    const config = field(data, 'params', 'config') as ReturnType<typeof toIdlBucket>
    return {
      ...proposalBase(ref, one!.ix.keys[1]!.pubkey, guardOptions),
      ...(typeof policyId === 'number' && { policyId }),
      ...(selector !== undefined && { selector }),
      direction:
        typeof direction === 'object' && direction !== null && 'inbound' in direction
          ? 'inbound'
          : 'outbound',
      fastFinality: field(data, 'params', 'fastFinality') === true,
      config,
      detach: true,
    }
  }
}

/** A record write on a record that follows its default detaches it: an explicit consent. */
function requireDetach(operation: string, what: string, follows: boolean, detach: boolean) {
  if (follows && !detach)
    throw new CCTParamsInvalidError(
      operation,
      'detachFromDefault',
      `${what} follows its default for RATE_LIMIT: writing a bucket detaches it, so later default writes no longer reach it. Pass detachFromDefault: true, or write the default`,
    )
}

export const POOL_GROUP_POLICY_OPERATIONS = {
  createPoolGroupPolicy: new CreatePoolGroupPolicy(),
  closePoolGroupPolicy: new ClosePoolGroupPolicy(),
  initPoolGroupPolicyChainRecord: new InitPoolGroupPolicyChainRecord(),
  closePoolGroupPolicyChainRecord: new ClosePoolGroupPolicyChainRecord(),
  editPoolGroupPolicyChainRecord: new EditPoolGroupPolicyChainRecord(),
  setPoolGroupPolicyDefault: new SetPoolGroupPolicyDefault(),
  assignPoolGroupLanePolicies: new AssignPoolGroupLanePolicies(),
  resetPoolGroupLaneBuckets: new ResetPoolGroupLaneBuckets(),
  setPoolGroupPolicyRateLimitBucket: new SetPoolGroupPolicyRateLimitBucket(),
}

/** A stored bucket: tokens, last update, config (BN fields, as decoded). */
type StoredBucket = Parameters<typeof convertRateLimiter>[0]
/** A bucket config, as decoded. */
type BucketCfg = StoredBucket['cfg']

/**
 * What a bucket holds right after a RATE_LIMIT source switch (`settle_config_switch`): its tokens
 * refilled to now under the old config, capped at the old capacity (0 under a disabled old config,
 * which `adopt_config_without_refill` caps at capacity 0), then capped at the new capacity.
 */
function heldAfterSwitch(stored: StoredBucket, before: BucketCfg, after: BucketCfg): bigint {
  const newCapacity = BigInt(after.capacity.toString())
  if (!before.enabled) return 0n
  const oldCapacity = BigInt(before.capacity.toString())
  const elapsed = BigInt(
    Math.max(0, Math.floor(Date.now() / 1000) - Number(stored.lastUpdated.toString())),
  )
  const refilled = BigInt(stored.tokens.toString()) + BigInt(before.rate.toString()) * elapsed
  const underOld = refilled < oldCapacity ? refilled : oldCapacity
  return underOld < newCapacity ? underOld : newCapacity
}

/**
 * Warns, per bucket, when a lane's buckets come out of a RATE_LIMIT source switch below their new
 * capacity (live PX-S1, EVM's RATE_LIMIT_REFILL): the switch carries the tokens over (see
 * {@link heldAfterSwitch}) and never refills. The fast-finality override's buckets settle the same
 * way (`settle_lane_buckets`).
 */
function warnLowBuckets(
  chain: SolanaChain,
  operation: string,
  where: string,
  state: PoolGroupLaneState,
  after: IdlRateLimitSection | null,
  override: { inboundRateLimit: StoredBucket; outboundRateLimit: StoredBucket } | null,
): void {
  const record = laneSectionsFor(state, 'rateLimit')
  if (isUnread(record)) return
  const before = record ? record.rateLimit : null
  const { base } = state.chainConfig
  const buckets = [
    { name: 'outbound', key: 'outbound', stored: base.outboundRateLimit },
    { name: 'inbound', key: 'inbound', stored: base.inboundRateLimit },
    ...(override
      ? ([
          {
            name: 'fast-finality outbound',
            key: 'ftfOutbound',
            stored: override.outboundRateLimit,
          },
          { name: 'fast-finality inbound', key: 'ftfInbound', stored: override.inboundRateLimit },
        ] as const)
      : []),
  ] as const
  for (const { name, key, stored } of buckets) {
    const oldCfg = before ? before[key] : stored.cfg
    const newCfg = after ? after[key] : stored.cfg
    if (!newCfg.enabled) {
      // a source switch onto a disabled config turns that bucket's limit off: a loosening, never
      // silent (review S8d M-C)
      if (oldCfg.enabled)
        chain.logger.warn(
          `${operation}: after the assignment, ${where}'s ${name} bucket is disabled (${after ? 'the new RATE_LIMIT record' : "the lane's stored inline config"}), where its RATE_LIMIT source limited it to ${oldCfg.capacity.toString()} at ${oldCfg.rate.toString()}/s: transfers that way are no longer rate limited. To keep a limit, write one (setPoolGroupMemberLaneInline, rateLimitBucket)`,
        )
      continue
    }
    const capacity = BigInt(newCfg.capacity.toString())
    // 2h (Q4): a lane moving from inline onto a record's limits joins them with empty buckets
    const held = !before && after ? 0n : heldAfterSwitch(stored, oldCfg, newCfg)
    if (held >= capacity) continue
    const rate = BigInt(newCfg.rate.toString())
    const seconds = rate > 0n ? (capacity - held + rate - 1n) / rate : undefined
    const fast = key.startsWith('ftf')
    const refill = after
      ? 'reset the buckets (resetPoolGroupLaneBuckets)'
      : fast
        ? 'write a changed inline fast-finality limit (setPoolGroupMemberLaneInline, rateLimitBucket): program 2h refills only a changed config'
        : 'write a changed inline limit (setPoolGroupMemberLaneInline, rateLimitBucket): program 2h refills only a changed config'
    chain.logger.warn(
      `${operation}: after the assignment, ${where}'s ${name} bucket holds ${held} of ${capacity} (a RATE_LIMIT source switch never refills)${seconds !== undefined ? `; it refills at ${rate}/s, full in about ${seconds} s` : ''}. Transfers above what it holds are refused until then. To refill now, ${refill}`,
    )
  }
}
