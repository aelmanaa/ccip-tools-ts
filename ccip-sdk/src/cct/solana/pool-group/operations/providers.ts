/**
 * The pool group's providers (2i P-H a11, a17): its remote-token source and UID factory
 * (`set_group_providers`), the UID proof of a lane (`prove_lane_uid`), and the readers and account
 * prefixes the other writes need (`ProviderConfig`, the materialize prefix, the UID entry).
 *
 * @packageDocumentation
 */

import { Buffer } from 'buffer'

import { type IdlTypes, BN } from '@coral-xyz/anchor'
import {
  type AccountMeta,
  type TransactionInstruction,
  PublicKey,
  SystemProgram,
} from '@solana/web3.js'

import type { BurnmintTokenPoolGroups } from '../../../../solana/idl/pool-groups-9aa10b7/BURN_MINT_TOKEN_POOL.ts'
import type { SolanaChain } from '../../../../solana/index.ts'
import { deriveTokenPoolChainConfigV2Pda } from '../../../../solana/token-pool.ts'
import { getAccountInfoFresh } from '../../../../solana/utils.ts'
import { toLeArray } from '../../../../utils.ts'
import { CCTParamsInvalidError } from '../../../errors.ts'
import type { SolanaGenerateParams } from '../../operation.ts'
import { parsePublicKey, validateInteger } from '../../validate.ts'
import { type GroupAccount, groupExt2i, poolGroupPdas, poolGroupsCoder } from '../accounts.ts'
import { toBigInt } from '../decode.ts'
import { MAX_ATOMIC_POOL_GROUP_CHAINS, fencedRecordMetas, isFencedGroup } from '../fence.ts'
import { isUnread } from '../lane.ts'
import {
  type PoolGroupProgramStage,
  createPoolGroupProgram,
  requireStage,
  stageAtLeast,
  withWritableKey,
} from '../program.ts'
import { requireGate, roleBit } from '../roles.ts'
import {
  type PoolGroupWritePlan,
  type StagedPoolGroupWrite,
  PoolGroupWriteOperation,
} from '../write-operation.ts'
import type {
  PoolGroupFollowUp,
  PoolGroupGuardOptions,
  ProvePoolGroupLaneUidParams,
  SetPoolGroupProvidersParams,
} from '../write-types.ts'
import { type ParsedPoolGroupRef, decodeOwned, readPoolGroup, validateSelector } from './common.ts'
import { readPoolGroupLaneStates } from './lane.ts'
import { requireCarried } from './policies.ts'
import {
  type ParsedGroupWrite,
  type PoolGroupBuild,
  bigField,
  buildOf,
  decodeOne,
  eventAccounts,
  field,
  keyField,
  parseGroupWrite,
  parseKeyList,
  proposalBase,
  signerRole,
  singleItem,
} from './write-common.ts'

const meta = (pubkey: PublicKey, isWritable: boolean): AccountMeta => ({
  pubkey,
  isSigner: false,
  isWritable,
})

/** `GROUP_HAS_REMOTE_TOKEN_SOURCE` (`GroupExt2i.provider_flags` bit 0, P-H B m-1). @internal */
export const GROUP_HAS_REMOTE_TOKEN_SOURCE = 1 << 0

export type GroupProvidersRequest =
  | {
      /** a11: where materialize reads a member's remote token. */
      kind: 'remoteTokenSource'
      /** b1 (row 21): the named connection policy whose scope the source sets; omitted: the group's. */
      policyId?: number
      source:
        | { kind: 'memberList' }
        | { kind: 'memberUniform' }
        | {
            kind: 'provider'
            program: PublicKey
            staticAccounts: PublicKey[]
            perMintEntry: boolean
          }
    }
  | {
      /** a17: the UID factory every linked lane's UID is verified against (`null` removes it). */
      kind: 'uidFactory'
      factory: { program: PublicKey; statics: PublicKey[]; perUidEntry: boolean } | null
      /** The group's chain selectors: every group record is rewritten (`IncompleteGroupChainSet`). */
      chainSelectors: readonly bigint[]
      /**
       * 2i b2: the group is fenced: the factory change is a Begin (`[GroupSync, records…]`, the
       * records inline up to 48, paged above).
       */
      fenced?: boolean
    }

/**
 * `set_group_providers(update)` on `GroupWrite`: remaining `[ProviderConfig (w, created if
 * missing), system program, the provider or factory program, the group records (w) for a factory
 * change]`; the authority pays the config (writable). CONNECTION's policy gate for the remote-token
 * source, CONFIG or TOKEN_MANAGER for the factory.
 * @internal
 */
export async function setGroupProvidersInstruction(
  b: PoolGroupBuild,
  group: PublicKey,
  authority: PublicKey,
  request: GroupProvidersRequest,
): Promise<TransactionInstruction> {
  requireStage(b.stage, '2i', b.program, b.operation, 'set_group_providers')
  const config = poolGroupPdas.providerConfig(b.program, group, PublicKey.default)
  const lead = [meta(config, true), meta(SystemProgram.programId, false)]
  let update
  let rest: AccountMeta[]
  if (request.kind === 'remoteTokenSource') {
    const s = request.source
    const source =
      s.kind === 'memberList'
        ? { memberList: {} }
        : s.kind === 'memberUniform'
          ? { memberUniform: {} }
          : {
              provider: {
                0: {
                  program: s.program,
                  staticAccounts: s.staticAccounts,
                  perMintEntry: s.perMintEntry,
                },
              },
            }
    const policyId = request.policyId
    if (policyId !== undefined) {
      // b1 `PolicyRemoteTokenSource`: `[ProviderConfig(group, Policy) (w), system, Policy (w),
      // provider?]`
      requireStage(b.stage, '2i-b1', b.program, b.operation, "a named policy's remote-token source")
      const policy = poolGroupPdas.policy(b.program, group, policyId)
      lead.splice(0, 1, meta(poolGroupPdas.providerConfig(b.program, group, policy), true))
      lead.push(meta(policy, true))
      update = { policyRemoteTokenSource: { policyId, source } }
    } else update = { remoteTokenSource: { source } }
    rest = s.kind === 'provider' ? [meta(s.program, false)] : []
  } else {
    const f = request.factory
    update = {
      uidFactory: {
        factory: f && { program: f.program, statics: f.statics, perUidEntry: f.perUidEntry },
      },
    }
    rest = [
      ...(f ? [meta(f.program, false)] : []),
      ...fencedRecordMetas(
        !!request.fenced,
        b.program,
        group,
        request.chainSelectors.map((s) =>
          meta(poolGroupPdas.groupChain(b.program, group, s), true),
        ),
      ).metas,
    ]
  }
  const ix = await createPoolGroupProgram(b.chain, b.program, b.payer)
    .methods.setGroupProviders(update)
    .accountsStrict({ group, authority, ...eventAccounts(b.program) })
    .remainingAccounts([...lead, ...rest])
    .instruction()
  return withWritableKey(ix, authority)
}

/**
 * `prove_lane_uid` (P-H a17, permissionless): remaining `[ProviderConfig, the lane's ChainConfigV2
 * (w), the factory program, its statics.., the UID entry when the factory keeps one per UID]`.
 * @internal
 */
export async function proveLaneUidInstruction(
  b: PoolGroupBuild,
  group: PublicKey,
  authority: PublicKey,
  lane: { mint: PublicKey; selector: bigint },
  factory: { program: PublicKey; statics: PublicKey[]; uidEntry?: PublicKey },
): Promise<TransactionInstruction> {
  requireStage(b.stage, '2i', b.program, b.operation, 'prove_lane_uid')
  return createPoolGroupProgram(b.chain, b.program, b.payer)
    .methods.proveLaneUid({
      mint: lane.mint,
      remoteChainSelector: new BN(lane.selector.toString()),
    })
    .accountsStrict({ group, authority, ...eventAccounts(b.program) })
    .remainingAccounts([
      meta(poolGroupPdas.providerConfig(b.program, group, PublicKey.default), false),
      meta(deriveTokenPoolChainConfigV2Pda(b.program, lane.selector, lane.mint), true),
      meta(factory.program, false),
      ...factory.statics.map((k) => meta(k, false)),
      ...(factory.uidEntry ? [meta(factory.uidEntry, false)] : []),
    ])
    .instruction()
}

/** A chain record of the group (`policyId` unset) or of a named policy. @internal */

const REMOTE_TOKEN_ENTRY_SEED = 'ccip_remote_token'
/** The UID factory's per-UID entry `[seed, uid]` under the factory. */
const UID_ENTRY_SEED = 'ccip_uid'

/** A decoded group-scope `ProviderConfig` (2i P-H). @internal */
export type PoolGroupProviderConfig = {
  address: PublicKey
  source:
    | { kind: 'memberList' }
    | { kind: 'memberUniform' }
    | { kind: 'provider'; program: PublicKey; staticAccounts: PublicKey[]; perMintEntry: boolean }
  uidFactory: { program: PublicKey; statics: PublicKey[]; perUidEntry: boolean } | null
  uidFactoryGeneration: number
}

/**
 * A `ProviderConfig` (`[providers, group, scope]`): the group's (default `scope`) or, on b1, a
 * named connection policy's (`scope` = the `Policy`); `null` while none was written (the 2h
 * `MemberList` behaviour).
 * @internal
 */
export async function readPoolGroupProviderConfig(
  chain: SolanaChain,
  program: PublicKey,
  group: PublicKey,
  scope: PublicKey = PublicKey.default,
): Promise<PoolGroupProviderConfig | null> {
  const address = poolGroupPdas.providerConfig(program, group, scope)
  const info = await getAccountInfoFresh(chain.connection, address)
  if (!info || !info.owner.equals(program)) return null
  const c = poolGroupsCoder.types.decode<IdlTypes<BurnmintTokenPoolGroups>['ProviderConfig']>(
    'ProviderConfig',
    info.data.subarray(8),
  )
  const s = c.remoteTokenSource
  const provider = 'provider' in s ? s.provider?.[0] : undefined
  const source: PoolGroupProviderConfig['source'] = provider
    ? {
        kind: 'provider',
        program: provider.program,
        staticAccounts: provider.staticAccounts,
        perMintEntry: provider.perMintEntry,
      }
    : 'memberUniform' in s
      ? { kind: 'memberUniform' }
      : { kind: 'memberList' }
  return {
    address,
    source,
    uidFactory: c.uidFactory && {
      program: c.uidFactory.program,
      statics: c.uidFactory.statics,
      perUidEntry: c.uidFactory.perUidEntry,
    },
    uidFactoryGeneration: c.uidFactoryGeneration,
  }
}

/**
 * The provider prefix of `materialize_group_lanes` (P-H a11, `split_provider_prefix`): on a 2i
 * program whose group set a remote-token source, `[ProviderConfig, provider program, statics..]`
 * leads the lanes and, for a provider with per-mint entries, each lane adds its entry
 * `PDA(provider, [ccip_remote_token, mint, chain_le])` after its five accounts. Without it the
 * program resolves every lane as `MemberList`. Empty on 2h and on groups without a source.
 * @internal
 */
export async function materializeProviderPrefix(
  chain: SolanaChain,
  stage: PoolGroupProgramStage,
  program: PublicKey,
  group: PublicKey,
  groupAccount: Pick<GroupAccount, 'ext'>,
  scope?: { policy: PublicKey; hasConfig: boolean },
): Promise<{
  prefix: AccountMeta[]
  laneEntry: (mint: PublicKey, selector: bigint) => AccountMeta[]
}> {
  const none = { prefix: [], laneEntry: () => [] }
  // b1: a named scope's created config serves the lanes of its policy's members only
  if (scope) {
    if (!stageAtLeast(stage, '2i-b1') || !scope.hasConfig) return none
  } else if (
    !stageAtLeast(stage, '2i') ||
    !(groupExt2i(groupAccount).providerFlags & GROUP_HAS_REMOTE_TOKEN_SOURCE)
  )
    return none
  const config = await readPoolGroupProviderConfig(chain, program, group, scope?.policy)
  if (!config) return none
  const s = config.source
  if (s.kind !== 'provider') return { prefix: [meta(config.address, false)], laneEntry: () => [] }
  return {
    prefix: [
      meta(config.address, false),
      meta(s.program, false),
      ...s.staticAccounts.map((k) => meta(k, false)),
    ],
    laneEntry: (mint, selector) =>
      s.perMintEntry
        ? [
            meta(
              PublicKey.findProgramAddressSync(
                [Buffer.from(REMOTE_TOKEN_ENTRY_SEED), mint.toBuffer(), toLeArray(selector, 8)],
                s.program,
              )[0],
              false,
            ),
          ]
        : [],
  }
}

/** The UID entry of a factory that keeps one per UID (`PDA(factory, [ccip_uid, uid])`). @internal */
export const uidEntryAddress = (factory: PublicKey, uid: Uint8Array): PublicKey =>
  PublicKey.findProgramAddressSync([Buffer.from(UID_ENTRY_SEED), uid], factory)[0]

type ParsedProviders = ParsedGroupWrite & {
  update:
    | Extract<GroupProvidersRequest, { kind: 'remoteTokenSource' }>
    | Omit<Extract<GroupProvidersRequest, { kind: 'uidFactory' }>, 'chainSelectors'>
}

/** Sets the pool group's remote-token source or UID factory (2i P-H). */
export class SetPoolGroupProviders extends PoolGroupWriteOperation<
  SetPoolGroupProvidersParams,
  ParsedProviders
> {
  readonly name = 'setPoolGroupProviders'

  /** @throws {@link CCTParamsInvalidError} if a param is invalid, or both or neither are given */
  protected override prepare(
    params: SolanaGenerateParams<SetPoolGroupProvidersParams>,
  ): ParsedProviders {
    const base = parseGroupWrite(this.name, params)
    const src = params.remoteTokenSource
    if ((src === undefined) === (params.uidFactory === undefined))
      throw new CCTParamsInvalidError(
        this.name,
        'remoteTokenSource',
        'give exactly one of remoteTokenSource and uidFactory',
      )
    if (src !== undefined) {
      const policyId = params.policyId
      if (policyId !== undefined) validateInteger(this.name, 'policyId', policyId, 0, 0xffff_fffe)
      const scope = policyId !== undefined ? { policyId } : {}
      if (src.kind === 'provider')
        return {
          ...base,
          update: {
            kind: 'remoteTokenSource',
            ...scope,
            source: {
              kind: 'provider',
              program: parsePublicKey(this.name, 'remoteTokenSource.program', src.program),
              staticAccounts: parseKeyList(
                this.name,
                'remoteTokenSource.staticAccounts',
                src.staticAccounts,
                2,
              ),
              perMintEntry: src.perMintEntry === true,
            },
          },
        }
      const kind: unknown = src.kind
      if (kind !== 'memberList' && kind !== 'memberUniform')
        throw new CCTParamsInvalidError(
          this.name,
          'remoteTokenSource.kind',
          "must be 'memberList', 'memberUniform' or 'provider'",
        )
      return { ...base, update: { kind: 'remoteTokenSource', ...scope, source: { kind } } }
    }
    const f = params.uidFactory
    return {
      ...base,
      update: {
        kind: 'uidFactory',
        factory: f
          ? {
              program: parsePublicKey(this.name, 'uidFactory.program', f.program),
              statics: parseKeyList(this.name, 'uidFactory.staticAccounts', f.staticAccounts, 2),
              perUidEntry: f.perUidEntry === true,
            }
          : null,
      },
    }
  }

  /**
   * `set_group_providers`: CONNECTION's policy gate for the source, CONFIG or TOKEN_MANAGER for the
   * factory (which rewrites every chain record). The authority pays a new `ProviderConfig`.
   * @throws {@link CCTParamsInvalidError} if `authority` fails the gate
   */
  protected async plan(
    chain: SolanaChain,
    parsed: StagedPoolGroupWrite<ParsedProviders>,
  ): Promise<PoolGroupWritePlan<object>> {
    requireStage(parsed.programStage, '2i', parsed.ref.program, this.name, 'set_group_providers')
    const { ref, authority, update } = parsed
    const { group } = await readPoolGroup(this.name, chain, ref)
    const gate =
      update.kind === 'remoteTokenSource'
        ? ({ kind: 'policy', needed: { all: roleBit('CONNECTION_ROLE') } } as const)
        : ({ kind: 'token', needed: { any: 0 } } as const)
    requireGate(this.name, group, authority, gate, this.name)
    // b1 (row 21): a named scope's policy must carry CONNECTION
    if (update.kind === 'remoteTokenSource' && update.policyId !== undefined) {
      const address = poolGroupPdas.policy(ref.program, ref.group, update.policyId)
      const info = await getAccountInfoFresh(chain.connection, address)
      if (!info)
        throw new CCTParamsInvalidError(
          this.name,
          'policyId',
          `policy ${update.policyId} does not exist`,
        )
      requireCarried(
        this.name,
        decodeOwned('policy', info, address, ref.program),
        'connection',
        update.policyId,
      )
    }
    const selectors = group.chainSelectors.map(toBigInt)
    // 2i b2 (P-H a17, FR1 mn-1): on a fenced group a factory change is a Begin with grace 0 (set or
    // changed: unstamped records close at once); removal keeps the routine grace
    const fenced = update.kind === 'uidFactory' && isFencedGroup(group)
    const paged = fenced && selectors.length > MAX_ATOMIC_POOL_GROUP_CHAINS
    const ix = await setGroupProvidersInstruction(
      buildOf(chain, parsed, this.name),
      ref.group,
      authority,
      update.kind === 'uidFactory' ? { ...update, chainSelectors: selectors, fenced } : update,
    )
    return {
      group: ref.group,
      items: [singleItem(ix, authority, signerRole(group.owner, authority))],
      ...(paged && { pagedBegin: { policyId: null } }),
      // a source changes only what later materializations resolve; a factory stops lanes not yet
      // proved: judged so a live lane left failing closed is reported
      judge: update.kind === 'uidFactory' ? { failsClosedSeverity: 'warning' } : null,
      expected: {
        'group.chainSelectors': selectors,
        'group.providerFlags': group.ext.providerFlags,
      },
      extra: {},
      // one proof per lane (tokenAddress, remoteChainSelector), which the write does not list
      followUps: (): PoolGroupFollowUp[] =>
        update.kind === 'uidFactory' && update.factory
          ? [
              {
                operation: 'provePoolGroupLaneUid',
                reason:
                  'while a factory is set, a linked lane whose UID is not proved at the new generation fails closed on send and receive (UidNotVerified): prove each lane (permissionless; tokenAddress and remoteChainSelector per lane)',
              },
            ]
          : [],
    }
  }

  /** The update a proposal writes. */
  protected fromInstructions(
    ref: ParsedPoolGroupRef,
    instructions: readonly TransactionInstruction[],
    guardOptions: PoolGroupGuardOptions,
  ): ParsedProviders {
    const [d] = decodeOne(this.name, instructions, ['setGroupProviders'])
    const update = field(d!.data, 'update')
    const base = proposalBase(ref, d!.ix.keys[1]!.pubkey, guardOptions)
    const factory = field(update, 'uidFactory', 'factory')
    if (field(update, 'uidFactory') !== undefined)
      return {
        ...base,
        update: {
          kind: 'uidFactory',
          factory:
            factory === null || factory === undefined
              ? null
              : {
                  program: keyField(this.name, factory, 'program'),
                  statics: keyList(field(factory, 'statics')),
                  perUidEntry: field(factory, 'perUidEntry') === true,
                },
        },
      }
    const named = field(update, 'policyRemoteTokenSource')
    const source =
      named !== undefined ? field(named, 'source') : field(update, 'remoteTokenSource', 'source')
    const provider = field(source, 'provider', '0')
    const policyId = named !== undefined ? bigField(field(named, 'policyId')) : undefined
    return {
      ...base,
      update: {
        kind: 'remoteTokenSource',
        ...(policyId !== undefined && { policyId: Number(policyId) }),
        source: provider
          ? {
              kind: 'provider',
              program: keyField(this.name, provider, 'program'),
              staticAccounts: keyList(field(provider, 'staticAccounts')),
              perMintEntry: field(provider, 'perMintEntry') === true,
            }
          : field(source, 'memberUniform') !== undefined
            ? { kind: 'memberUniform' }
            : { kind: 'memberList' },
      },
    }
  }
}

/** A decoded key list. */
const keyList = (v: unknown): PublicKey[] =>
  Array.isArray(v) ? v.filter((k): k is PublicKey => k instanceof PublicKey) : []

type ParsedLaneKey = ParsedGroupWrite & { mint: PublicKey; selector: bigint }

/** Proves a linked lane's UID against the group's factory (2i P-H a17, permissionless). */
export class ProvePoolGroupLaneUid extends PoolGroupWriteOperation<
  ProvePoolGroupLaneUidParams,
  ParsedLaneKey
> {
  readonly name = 'provePoolGroupLaneUid'

  /** @throws {@link CCTParamsInvalidError} if a param is invalid */
  protected override prepare(
    params: SolanaGenerateParams<ProvePoolGroupLaneUidParams>,
  ): ParsedLaneKey {
    return {
      ...parseGroupWrite(this.name, params),
      mint: parsePublicKey(this.name, 'tokenAddress', params.tokenAddress),
      selector: validateSelector(this.name, 'remoteChainSelector', params.remoteChainSelector),
    }
  }

  /**
   * `prove_lane_uid`: the group's factory (program, statics, the UID entry when it keeps one).
   * @throws {@link CCTParamsInvalidError} if the group has no factory, or the lane is not linked
   *   or has no UID
   */
  protected async plan(
    chain: SolanaChain,
    parsed: StagedPoolGroupWrite<ParsedLaneKey>,
  ): Promise<PoolGroupWritePlan<object>> {
    requireStage(parsed.programStage, '2i', parsed.ref.program, this.name, 'prove_lane_uid')
    const { ref, authority, mint, selector } = parsed
    const config = await readPoolGroupProviderConfig(chain, ref.program, ref.group)
    if (!config?.uidFactory)
      throw new CCTParamsInvalidError(
        this.name,
        'poolGroupAddress',
        'the pool group has no UID factory',
      )
    const [s] = await readPoolGroupLaneStates(chain, ref.program, [{ mint, selector }])
    const ext = s && !isUnread(s) ? s.ext : null
    if (!ext || ext.poolGroupAddress !== ref.group.toBase58())
      throw new CCTParamsInvalidError(
        this.name,
        'tokenAddress',
        `the lane of ${mint.toBase58()} toward ${selector} is not linked to this pool group`,
      )
    if (!ext.uid)
      throw new CCTParamsInvalidError(
        this.name,
        'tokenAddress',
        `the lane of ${mint.toBase58()} toward ${selector} has no UID: set it (setPoolGroupLanePoolData) first`,
      )
    const f = config.uidFactory
    const uid = Buffer.from(ext.uid.slice(2), 'hex')
    const ix = await proveLaneUidInstruction(
      buildOf(chain, parsed, this.name),
      ref.group,
      authority,
      { mint, selector },
      {
        program: f.program,
        statics: f.statics,
        ...(f.perUidEntry && { uidEntry: uidEntryAddress(f.program, uid) }),
      },
    )
    return {
      group: ref.group,
      items: [singleItem(ix, authority, 'payer', [mint.toBase58()])],
      judge: null,
      expected: { [`lanes.${selector}.${mint.toBase58()}.uid`]: ext.uid },
      expectedEvents: ['LaneUidVerified'],
      extra: {},
    }
  }

  /** The lane a proposal proves. */
  protected fromInstructions(
    ref: ParsedPoolGroupRef,
    instructions: readonly TransactionInstruction[],
    guardOptions: PoolGroupGuardOptions,
  ): ParsedLaneKey {
    const [d] = decodeOne(this.name, instructions, ['proveLaneUid'])
    return {
      ...proposalBase(ref, d!.ix.keys[1]!.pubkey, guardOptions),
      mint: keyField(this.name, d!.data, 'params', 'mint'),
      selector: bigField(field(d!.data, 'params', 'remoteChainSelector')) ?? 0n,
    }
  }
}

/** The provider ops, by name: the snapshot check runs their re-checks. @internal */
export const POOL_GROUP_PROVIDER_OPERATIONS = {
  setPoolGroupProviders: new SetPoolGroupProviders(),
  provePoolGroupLaneUid: new ProvePoolGroupLaneUid(),
} as const
