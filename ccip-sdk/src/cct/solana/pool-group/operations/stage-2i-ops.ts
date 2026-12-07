/**
 * The public ops of increment 2i (S11): the token owner's exits (P-G a1, a2), the group's providers
 * and UID proofs (P-H a11, a17), the record entries and send budgets (P-L a15, §8A), the
 * shared-engine scope flip (P-H recheck N-1), and the reads: the 2h / 2i state, the governance
 * delays, a role's holders with its grants, and the contested pause-slot planner (P-G a3, a5). The
 * writes build on the builders of `stage-2i.ts` and the write base (stage, grants, judge, packing);
 * each refuses a 2h program before encoding.
 *
 * @packageDocumentation
 */

import { Buffer } from 'buffer'

import { type TransactionInstruction, PublicKey } from '@solana/web3.js'

import type { SolanaChain } from '../../../../solana/index.ts'
import { getAddressBytes } from '../../../../utils.ts'
import { CCTParamsInvalidError } from '../../../errors.ts'
import { parseRemoteAddress } from '../../../remote-address.ts'
import type { SolanaGenerateParams } from '../../operation.ts'
import { SolanaQuery } from '../../query.ts'
import { parseOptionalPublicKey, parsePublicKey, validateInteger } from '../../validate.ts'
import { poolGroupPdas } from '../accounts.ts'
import { ENGINE_SCOPED_AUTHORITY, toBigInt } from '../decode.ts'
import { exitNoticeStatus, readExitNotices } from '../exits.ts'
import { isUnread } from '../lane.ts'
import { createPoolGroupProgram, requireStage2i } from '../program.ts'
import {
  type GroupRoleFacts,
  type PoolGroupGate,
  parsePoolGroupRole,
  requireGate,
  roleBit,
} from '../roles.ts'
import {
  type GetPoolGroup2iStateParams,
  type GetPoolGroup2iStateResult,
  type GetPoolGroupGovernanceDelaysParams,
  type GetPoolGroupGovernanceDelaysResult,
  type GetPoolGroupRoleHoldersParams,
  type GetPoolGroupRoleHoldersResult,
  type PlanPoolGroupTokenPauseParams,
  type PlanPoolGroupTokenPauseResult,
  POOL_GROUP_ROLES,
} from '../types.ts'
import { type PoolGroupWritePlan, PoolGroupWriteOperation } from '../write-operation.ts'
import type {
  ClosePoolGroupExitNoticeParams,
  FilePoolGroupExitNoticeParams,
  FlipPoolGroupEngineScopeParams,
  FlipPoolGroupEngineScopeResult,
  PoolGroupGuardOptions,
  ProvePoolGroupLaneUidParams,
  ReleasePoolGroupLeftSlotParams,
  SetPoolGroupPolicyRemotePoolEntryParams,
  SetPoolGroupProvidersParams,
  SetPoolGroupSendBudgetParams,
} from '../write-types.ts'
import {
  type ParsedPoolGroupRef,
  decodeOwned,
  parsePoolGroupProgram,
  parsePoolGroupRef,
  readPoolGroup,
  validateSelector,
} from './common.ts'
import { engineMetas, targetEngineScope } from './hook-writes.ts'
import { readPoolGroupLaneStates } from './lane.ts'
import { type Target, readTarget, targetArgs } from './security.ts'
import {
  type GroupProvidersRequest,
  type Stage2iBuild,
  getGovernanceDelays,
  groupExitInstruction,
  proveLaneUidInstruction,
  readPoolGroup2iState,
  readPoolGroupProviderConfig,
  roleHoldersOf,
  setGroupProvidersInstruction,
  setPolicyRemotePoolEntryInstruction,
  setSendBudgetInstruction,
  uidEntryAddress,
} from './stage-2i.ts'
import {
  type ParsedGroupWrite,
  bigField,
  decodeOne,
  eventAccounts,
  field,
  keyField,
  parseGroupWrite,
  proposalBase,
  readPoolStates,
  signerRole,
} from './write-common.ts'

/** The builder context of a parsed write. */
const buildOf = (
  chain: SolanaChain,
  parsed: ParsedGroupWrite,
  operation: string,
): Stage2iBuild => ({
  chain,
  program: parsed.ref.program,
  stage: parsed.programStage,
  payer: parsed.payer,
  operation,
})

/** One single-instruction item. */
const one = (
  ix: TransactionInstruction,
  signer: PublicKey,
  role: 'pool-owner' | 'pool-group-owner' | 'pool-group-role' | 'payer',
  tokenAddresses: string[] = [],
) => ({ tokenAddresses, instructions: [ix], signerRoles: { [signer.toBase58()]: role } })

/** Refuses a 2h program for `what` (before any read). */
const require2i = (parsed: ParsedGroupWrite, operation: string, what: string) =>
  requireStage2i(parsed.programStage ?? '2h', parsed.ref.program, operation, what)

// ─── exits (P-G a1, a2) ──────────────────────────────────────────────────────────────────────

type ParsedExit = ParsedGroupWrite & { mint: PublicKey; selector?: bigint }

/** Files the token owner's exit notice against a pause of the pool group (2i P-G a1). */
export class FilePoolGroupExitNotice extends PoolGroupWriteOperation<
  FilePoolGroupExitNoticeParams,
  ParsedExit
> {
  readonly name = 'filePoolGroupExitNotice'

  /** @throws {@link CCTParamsInvalidError} if a param is invalid */
  protected override prepare(
    params: SolanaGenerateParams<FilePoolGroupExitNoticeParams>,
  ): ParsedExit {
    return {
      ...parseGroupWrite(this.name, params),
      mint: parsePublicKey(this.name, 'tokenAddress', params.tokenAddress),
      ...(params.remoteChainSelector !== undefined && {
        selector: validateSelector(this.name, 'remoteChainSelector', params.remoteChainSelector),
      }),
    }
  }

  /**
   * `group_exit(FileNotice)`, signed by the token's pool owner, who pays the notice.
   * @throws {@link CCTParamsInvalidError} if `authority` does not own the token's pool, a notice
   *   exists already, or no pause of the group covers the token (`ExitNoticeNoPause`)
   */
  protected async plan(
    chain: SolanaChain,
    parsed: ParsedExit,
  ): Promise<PoolGroupWritePlan<object>> {
    require2i(parsed, this.name, 'group_exit')
    const { ref, authority, mint, selector } = parsed
    const { group } = await readPoolGroup(this.name, chain, ref)
    const [pool] = await readPoolStates(this.name, chain, ref.program, [mint], authority)
    const notices = await readExitNotices(chain, ref.program, ref.group, [mint])
    if (notices.size)
      throw new CCTParamsInvalidError(
        this.name,
        'tokenAddress',
        `${mint.toBase58()} has an exit notice against this group already (filed at ${notices.get(mint.toBase58())!.filedAt}): close it first to file again`,
      )
    const t = pool!.tail
    const tokenPaused =
      t.layout === 'group64' &&
      t.group === ref.group.toBase58() &&
      (t.pausedOutbound || t.pausedInbound)
    if (!group.paused && !tokenPaused && selector === undefined)
      throw new CCTParamsInvalidError(
        this.name,
        'remoteChainSelector',
        `no pause of the pool group covers ${mint.toBase58()} (ExitNoticeNoPause): pass the chain whose chain or lane pause covers it`,
      )
    const ix = await groupExitInstruction(buildOf(chain, parsed, this.name), authority, {
      action: 'fileNotice',
      group: ref.group,
      mint,
      ...(selector !== undefined && { pausedLane: { selector } }),
    })
    return {
      group: ref.group,
      items: [one(ix, authority, 'pool-owner', [mint.toBase58()])],
      judge: null,
      expected: {
        [`exit.${mint.toBase58()}.notice`]: null,
        ...(selector !== undefined && { 'exit.remoteChainSelector': selector }),
      },
      expectedEvents: ['GroupExitEvent'],
      extra: {},
    }
  }

  /** The token and chain a proposal files for (the chain from the sealed values). */
  protected fromInstructions(
    ref: ParsedPoolGroupRef,
    instructions: readonly TransactionInstruction[],
    guardOptions: PoolGroupGuardOptions,
    sealed: Readonly<Record<string, unknown>>,
  ): ParsedExit {
    const [d] = decodeOne(this.name, instructions, ['groupExit'])
    const selector = sealed['exit.remoteChainSelector']
    return {
      ...proposalBase(ref, d!.ix.keys[3]!.pubkey, guardOptions),
      mint: keyField(this.name, d!.data, 'action', 'fileNotice', 'mint'),
      ...(typeof selector === 'bigint' && { selector }),
    }
  }
}

/** Closes an exit notice (2i P-G a1): the token owner at any time, anyone once expired. */
export class ClosePoolGroupExitNotice extends PoolGroupWriteOperation<
  ClosePoolGroupExitNoticeParams,
  ParsedExit
> {
  readonly name = 'closePoolGroupExitNotice'

  /** @throws {@link CCTParamsInvalidError} if a param is invalid */
  protected override prepare(
    params: SolanaGenerateParams<ClosePoolGroupExitNoticeParams>,
  ): ParsedExit {
    return {
      ...parseGroupWrite(this.name, params),
      mint: parsePublicKey(this.name, 'tokenAddress', params.tokenAddress),
    }
  }

  /**
   * `group_exit(CloseNotice)`; the rent goes back to the filer.
   * @throws {@link CCTParamsInvalidError} if no notice exists, or it has not expired and
   *   `authority` does not own the token's pool
   */
  protected async plan(
    chain: SolanaChain,
    parsed: ParsedExit,
  ): Promise<PoolGroupWritePlan<object>> {
    require2i(parsed, this.name, 'group_exit')
    const { ref, authority, mint } = parsed
    const { now } = await readPoolGroup(this.name, chain, ref)
    const notice = (await readExitNotices(chain, ref.program, ref.group, [mint])).get(
      mint.toBase58(),
    )
    if (!notice)
      throw new CCTParamsInvalidError(
        this.name,
        'tokenAddress',
        `${mint.toBase58()} has no exit notice against this group`,
      )
    const delays = await getGovernanceDelays(chain, ref.program, this.name)
    const expired = exitNoticeStatus(notice.filedAt, now, delays).status === 'expired'
    // before it expires, only the token owner closes it (`Unauthorized`)
    if (!expired) await readPoolStates(this.name, chain, ref.program, [mint], authority)
    const ix = await groupExitInstruction(buildOf(chain, parsed, this.name), authority, {
      action: 'closeNotice',
      notice,
    })
    return {
      group: ref.group,
      items: [one(ix, authority, expired ? 'payer' : 'pool-owner', [mint.toBase58()])],
      judge: null,
      expected: { [`exit.${mint.toBase58()}.notice`]: notice.filedAt },
      expectedEvents: ['GroupExitEvent'],
      extra: {},
    }
  }

  /** The token a proposal closes the notice of (the sealed path names it). */
  protected fromInstructions(
    ref: ParsedPoolGroupRef,
    instructions: readonly TransactionInstruction[],
    guardOptions: PoolGroupGuardOptions,
    sealed: Readonly<Record<string, unknown>>,
  ): ParsedExit {
    const [d] = decodeOne(this.name, instructions, ['groupExit'])
    const path = Object.keys(sealed).find((k) => k.startsWith('exit.') && k.endsWith('.notice'))
    if (!path)
      throw new CCTParamsInvalidError(this.name, 'transactions', 'the snapshot names no notice')
    return {
      ...proposalBase(ref, d!.ix.keys[3]!.pubkey, guardOptions),
      mint: new PublicKey(path.slice('exit.'.length, -'.notice'.length)),
    }
  }
}

/** Frees the slot of a group the token left (2i P-G a2), with the lane-PDA proof. */
export class ReleasePoolGroupLeftSlot extends PoolGroupWriteOperation<
  ReleasePoolGroupLeftSlotParams,
  ParsedExit
> {
  readonly name = 'releasePoolGroupLeftSlot'

  /** @throws {@link CCTParamsInvalidError} if a param is invalid */
  protected override prepare(
    params: SolanaGenerateParams<ReleasePoolGroupLeftSlotParams>,
  ): ParsedExit {
    return {
      ...parseGroupWrite(this.name, params),
      mint: parsePublicKey(this.name, 'tokenAddress', params.tokenAddress),
    }
  }

  /**
   * The release planner: the token's slot must be a `left` slot of this (old) group, the release
   * delay past (`left_at == 0`: a 2h leave, at once), and no lane of the token linked to it; every
   * chain of the old group is proved by the token's lane PDA on it.
   * @throws {@link CCTParamsInvalidError} naming `LeftSlotNotHeld`, `LeftSlotReleaseTooEarly` or
   *   `LeftSlotLaneStillLinked`
   */
  protected async plan(
    chain: SolanaChain,
    parsed: ParsedExit,
  ): Promise<PoolGroupWritePlan<object>> {
    require2i(parsed, this.name, 'group_exit')
    const { ref, authority, mint } = parsed
    const { group, now } = await readPoolGroup(this.name, chain, ref)
    const [pool] = await readPoolStates(this.name, chain, ref.program, [mint], authority)
    const t = pool!.tail
    if (t.layout !== 'group64' || !t.left || t.member || t.group !== ref.group.toBase58())
      throw new CCTParamsInvalidError(
        this.name,
        'tokenAddress',
        `${mint.toBase58()} holds no left slot of this pool group (LeftSlotNotHeld)`,
      )
    const { leftSlotReleaseDelay } = await getGovernanceDelays(chain, ref.program, this.name)
    if (t.leftAt !== 0n && now < t.leftAt + leftSlotReleaseDelay)
      throw new CCTParamsInvalidError(
        this.name,
        'tokenAddress',
        `the left slot of ${mint.toBase58()} is releasable from ${t.leftAt + leftSlotReleaseDelay} (LeftSlotReleaseTooEarly)`,
      )
    const selectors = group.chainSelectors.map(toBigInt)
    const states = await readPoolGroupLaneStates(
      chain,
      ref.program,
      selectors.map((selector) => ({ mint, selector })),
    )
    const linked = selectors.filter((_, i) => {
      const s = states[i]
      return !!s && !isUnread(s) && s.ext?.poolGroupAddress === ref.group.toBase58()
    })
    if (linked.length)
      throw new CCTParamsInvalidError(
        this.name,
        'tokenAddress',
        `lanes of ${mint.toBase58()} toward ${linked.join(', ')} are still linked to the old group (LeftSlotLaneStillLinked): unlink or close them first`,
      )
    const ix = await groupExitInstruction(buildOf(chain, parsed, this.name), authority, {
      action: 'releaseLeftSlot',
      group: ref.group,
      mint,
      chainSelectors: selectors,
    })
    return {
      group: ref.group,
      items: [one(ix, authority, 'pool-owner', [mint.toBase58()])],
      judge: null,
      expected: { 'group.chainSelectors': selectors, [`exit.${mint.toBase58()}.leftAt`]: t.leftAt },
      expectedEvents: ['GroupExitEvent'],
      extra: {},
    }
  }

  /** The token whose slot a proposal releases (sealed). */
  protected fromInstructions(
    ref: ParsedPoolGroupRef,
    instructions: readonly TransactionInstruction[],
    guardOptions: PoolGroupGuardOptions,
    sealed: Readonly<Record<string, unknown>>,
  ): ParsedExit {
    const [d] = decodeOne(this.name, instructions, ['groupExit'])
    const path = Object.keys(sealed).find((k) => k.startsWith('exit.') && k.endsWith('.leftAt'))
    if (!path)
      throw new CCTParamsInvalidError(this.name, 'transactions', 'the snapshot names no slot')
    return {
      ...proposalBase(ref, d!.ix.keys[3]!.pubkey, guardOptions),
      mint: new PublicKey(path.slice('exit.'.length, -'.leftAt'.length)),
    }
  }
}

// ─── providers and UIDs (P-H a11, a17) ──────────────────────────────────────────────────────

type ParsedProviders = ParsedGroupWrite & {
  update:
    | Extract<GroupProvidersRequest, { kind: 'remoteTokenSource' }>
    | Omit<Extract<GroupProvidersRequest, { kind: 'uidFactory' }>, 'chainSelectors'>
}

const keys = (operation: string, param: string, v: unknown, max: number): PublicKey[] => {
  if (v === undefined) return []
  if (!Array.isArray(v) || v.length > max)
    throw new CCTParamsInvalidError(operation, param, `must be an array of at most ${max} accounts`)
  return v.map((k: unknown, i) => parsePublicKey(operation, `${param}[${i}]`, k))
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
      if (src.kind === 'provider')
        return {
          ...base,
          update: {
            kind: 'remoteTokenSource',
            source: {
              kind: 'provider',
              program: parsePublicKey(this.name, 'remoteTokenSource.program', src.program),
              staticAccounts: keys(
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
      return { ...base, update: { kind: 'remoteTokenSource', source: { kind } } }
    }
    const f = params.uidFactory
    return {
      ...base,
      update: {
        kind: 'uidFactory',
        factory: f
          ? {
              program: parsePublicKey(this.name, 'uidFactory.program', f.program),
              statics: keys(this.name, 'uidFactory.statics', f.statics, 2),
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
    parsed: ParsedProviders,
  ): Promise<PoolGroupWritePlan<object>> {
    require2i(parsed, this.name, 'set_group_providers')
    const { ref, authority, update } = parsed
    const { group } = await readPoolGroup(this.name, chain, ref)
    const gate =
      update.kind === 'remoteTokenSource'
        ? ({ kind: 'policy', needed: { all: roleBit('CONNECTION_ROLE') } } as const)
        : ({ kind: 'token', needed: { any: 0 } } as const)
    requireGateOf(this.name, group, authority, gate)
    const selectors = group.chainSelectors.map(toBigInt)
    const ix = await setGroupProvidersInstruction(
      buildOf(chain, parsed, this.name),
      ref.group,
      authority,
      update.kind === 'uidFactory' ? { ...update, chainSelectors: selectors } : update,
    )
    return {
      group: ref.group,
      items: [one(ix, authority, signerRole(group.owner, authority))],
      // a source changes only what later materializations resolve; a factory stops lanes not yet
      // proved: judged so a live lane left failing closed is reported
      judge: update.kind === 'uidFactory' ? { failsClosedSeverity: 'warning' } : null,
      expected: {
        'group.chainSelectors': selectors,
        'group.providerFlags': group.ext.providerFlags,
      },
      extra: {},
      followUps: () =>
        update.kind === 'uidFactory' && update.factory
          ? [
              {
                operation: 'provePoolGroupLaneUid',
                reason:
                  'while a factory is set, a linked lane whose UID is not proved at the new generation fails closed on send and receive (UidNotVerified): prove each lane (permissionless)',
                inputs: {},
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
    const source = field(update, 'remoteTokenSource', 'source')
    const provider = field(source, 'provider', '0')
    return {
      ...base,
      update: {
        kind: 'remoteTokenSource',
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

/** Refuses `authority` unless it passes `gate`, naming the op. */
const requireGateOf = (
  operation: string,
  group: GroupRoleFacts,
  authority: PublicKey,
  gate: PoolGroupGate,
) => requireGate(operation, group, authority, gate, operation)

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
    parsed: ParsedLaneKey,
  ): Promise<PoolGroupWritePlan<object>> {
    require2i(parsed, this.name, 'prove_lane_uid')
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
      items: [one(ix, authority, 'payer', [mint.toBase58()])],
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

// ─── record entries and send budgets (P-L) ──────────────────────────────────────────────────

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
    parsed: ParsedEntry,
  ): Promise<PoolGroupWritePlan<object>> {
    require2i(parsed, this.name, 'set_policy_remote_pool_entry')
    const { ref, authority, selector, policyId, address, add } = parsed
    const { group } = await readPoolGroup(this.name, chain, ref)
    requireGateOf(this.name, group, authority, {
      kind: 'policy',
      needed: { all: roleBit('REMOTE_POOL_ROLE') },
    })
    const record =
      policyId === undefined
        ? poolGroupPdas.groupChain(ref.program, ref.group, selector)
        : poolGroupPdas.policyChain(
            ref.program,
            poolGroupPdas.policy(ref.program, ref.group, policyId),
            selector,
          )
    const entry = poolGroupPdas.policyRemotePoolEntry(ref.program, record, address)
    const exists = !!(await chain.connection.getAccountInfo(entry))
    if (exists === add)
      throw new CCTParamsInvalidError(
        this.name,
        'remotePoolAddress',
        add ? 'the record has this entry already' : 'the record has no such entry',
      )
    const ix = await setPolicyRemotePoolEntryInstruction(
      buildOf(chain, parsed, this.name),
      ref.group,
      authority,
      { selector, ...(policyId !== undefined && { policyId }) },
      address,
      add,
      parsed.rentReceiver ?? authority,
    )
    return {
      group: ref.group,
      items: [one(ix, authority, signerRole(group.owner, authority))],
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
    parsed: ParsedBudget,
  ): Promise<PoolGroupWritePlan<object>> {
    require2i(parsed, this.name, 'set_send_budget')
    const { ref, authority, selector, policyId, op } = parsed
    const { group } = await readPoolGroup(this.name, chain, ref)
    requireGateOf(
      this.name,
      group,
      authority,
      'mode' in op
        ? { kind: 'policy', needed: { all: roleBit('SECURITY_ROLE') } }
        : { kind: 'owner' },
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
      items: [one(ix, authority, signerRole(group.owner, authority))],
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

// ─── the shared-engine scope flip (P-H recheck N-1) ─────────────────────────────────────────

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
        statics: keys(this.name, 'staticAccounts', params.staticAccounts, 6),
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
    parsed: ParsedFlip,
  ): Promise<PoolGroupWritePlan<FlipPoolGroupEngineScopeResult>> {
    require2i(parsed, this.name, 'a scoped engine')
    const { ref, authority } = parsed
    const { group } = await readPoolGroup(this.name, chain, ref)
    requireGateOf(this.name, group, authority, { kind: 'owner' })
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
    const ixs: TransactionInstruction[] = []
    const sections: FlipPoolGroupEngineScopeResult['sections'] = []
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
      const scoped = { ...old, writableStatics: old.writableStatics | ENGINE_SCOPED_AUTHORITY }
      const scope = targetEngineScope(ref.program, ref.group, target)
      const first = !ixs.length
      const metas = new Map(
        [
          ...engineMetas(ref.program, ref.group, scoped, scope),
          ...(first ? engineMetas(ref.program, ref.group, old, scope) : []),
        ].map((m) => [m.pubkey.toBase58(), m]),
      )
      ixs.push(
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
      )
      sections.push({
        ...(target.selector !== undefined && { remoteChainSelector: target.selector }),
        ...(target.policyId !== undefined && { policyId: target.policyId }),
      })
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
      judge: { failsClosedSeverity: 'error' },
      expected: { 'flip.sections': sections.length },
      expectedEvents: ['PolicyEngineSet'],
      extra: { sections },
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

/** The 2i write ops, by name: the snapshot check runs their re-checks. @internal */
export const POOL_GROUP_2I_OPERATIONS = {
  filePoolGroupExitNotice: new FilePoolGroupExitNotice(),
  closePoolGroupExitNotice: new ClosePoolGroupExitNotice(),
  releasePoolGroupLeftSlot: new ReleasePoolGroupLeftSlot(),
  setPoolGroupProviders: new SetPoolGroupProviders(),
  provePoolGroupLaneUid: new ProvePoolGroupLaneUid(),
  setPoolGroupPolicyRemotePoolEntry: new SetPoolGroupPolicyRemotePoolEntry(),
  setPoolGroupSendBudget: new SetPoolGroupSendBudget(),
  flipPoolGroupEngineScope: new FlipPoolGroupEngineScope(),
} as const

// ─── reads ───────────────────────────────────────────────────────────────────────────────────

type ParsedStateRead = { ref: ParsedPoolGroupRef; lanes: { mint: PublicKey; selector: bigint }[] }

/** Where a pool group and its lanes stand between 2h and 2i (`detect2iState`). */
export class GetPoolGroup2iState extends SolanaQuery<
  GetPoolGroup2iStateParams,
  GetPoolGroup2iStateResult,
  ParsedStateRead
> {
  readonly name = 'getPoolGroup2iState'

  /** @throws {@link CCTParamsInvalidError} if a param is invalid */
  protected prepare(params: GetPoolGroup2iStateParams): ParsedStateRead {
    const lanes = params.lanes ?? []
    if (!Array.isArray(lanes))
      throw new CCTParamsInvalidError(this.name, 'lanes', 'must be an array')
    return {
      ref: parsePoolGroupRef(this.name, params),
      lanes: lanes.map((l, i) => ({
        mint: parsePublicKey(this.name, `lanes[${i}].tokenAddress`, l.tokenAddress),
        selector: validateSelector(
          this.name,
          `lanes[${i}].remoteChainSelector`,
          l.remoteChainSelector,
        ),
      })),
    }
  }

  /** The program's stage, the group, its records and the lanes read. */
  protected read(chain: SolanaChain, { ref, lanes }: ParsedStateRead) {
    return readPoolGroup2iState(chain, ref, lanes, this.name)
  }
}

/** The governance delays the deployed program enforces (2i P-G, `get_governance_delays`). */
export class GetPoolGroupGovernanceDelays extends SolanaQuery<
  GetPoolGroupGovernanceDelaysParams,
  GetPoolGroupGovernanceDelaysResult,
  { program: PublicKey }
> {
  readonly name = 'getPoolGroupGovernanceDelays'

  /** @throws {@link CCTParamsInvalidError} if the program is invalid */
  protected prepare(params: GetPoolGroupGovernanceDelaysParams) {
    return { program: parsePoolGroupProgram(this.name, params) }
  }

  /** One simulation of the view. */
  protected read(chain: SolanaChain, { program }: { program: PublicKey }) {
    return getGovernanceDelays(chain, program, this.name)
  }
}

/** A role's holders, inline and through 2i grants. */
export class GetPoolGroupRoleHolders extends SolanaQuery<
  GetPoolGroupRoleHoldersParams,
  GetPoolGroupRoleHoldersResult,
  { ref: ParsedPoolGroupRef; role: number }
> {
  readonly name = 'getPoolGroupRoleHolders'

  /** @throws {@link CCTParamsInvalidError} if a param is invalid */
  protected prepare(params: GetPoolGroupRoleHoldersParams) {
    const role = parsePoolGroupRole(this.name, 'role', params.role)
    return { ref: parsePoolGroupRef(this.name, params), role: POOL_GROUP_ROLES.indexOf(role) }
  }

  /** The group (with its grants listed when it has any). */
  protected async read(
    chain: SolanaChain,
    { ref, role }: { ref: ParsedPoolGroupRef; role: number },
  ) {
    const { group } = await readPoolGroup(this.name, chain, ref)
    return roleHoldersOf(group, group.grants, role)
  }
}

type ParsedSlotPlan = { ref: ParsedPoolGroupRef; mint: PublicKey; selectors: bigint[] }

/** The contested pause-slot planner (2i P-G a3, a5): who may take a token's pause slot, and how. */
export class PlanPoolGroupTokenPause extends SolanaQuery<
  PlanPoolGroupTokenPauseParams,
  PlanPoolGroupTokenPauseResult,
  ParsedSlotPlan
> {
  readonly name = 'planPoolGroupTokenPause'

  /** @throws {@link CCTParamsInvalidError} if a param is invalid */
  protected prepare(params: PlanPoolGroupTokenPauseParams): ParsedSlotPlan {
    return {
      ref: parsePoolGroupRef(this.name, params),
      mint: parsePublicKey(this.name, 'tokenAddress', params.tokenAddress),
      selectors: (params.remoteChainSelectors ?? []).map((s, i) =>
        validateSelector(this.name, `remoteChainSelectors[${i}]`, s),
      ),
    }
  }

  /** `slot_take_rule` over the token's `State` tail, then the ways forward. */
  protected async read(
    chain: SolanaChain,
    { ref, mint, selectors }: ParsedSlotPlan,
  ): Promise<PlanPoolGroupTokenPauseResult> {
    const { group } = await readPoolGroup(this.name, chain, ref)
    const [pool] = await readPoolStates(this.name, chain, ref.program, [mint])
    return pauseSlotPlan(ref.group, group.owner, pool!.state.owner, pool!.tail, mint, selectors)
  }
}

/**
 * The pause-slot plan (pure, `slot_take_rule` at `6b40498` `g/pause.rs`): a free slot is the
 * group's PAUSER's alone; another group's bound member, live pause or left slot needs the token
 * owner (co-signature), a join or bind into this group, or, for lanes linked here, lane pauses.
 * @internal
 */
export function pauseSlotPlan(
  group: PublicKey,
  groupOwner: PublicKey,
  tokenOwner: PublicKey,
  tail: Awaited<ReturnType<typeof readPoolStates>>[number]['tail'],
  mint: PublicKey,
  selectors: readonly bigint[],
): PlanPoolGroupTokenPauseResult {
  const token = mint.toBase58()
  const owner = tokenOwner.toBase58()
  const pauser = `PAUSER_ROLE of ${group.toBase58()} (or its owner ${groupOwner.toBase58()})`
  const pause = (signers: string[], reason: string) => ({
    operation: 'setPoolGroupTokenPause' as const,
    signers,
    reason,
    inputs: { tokenAddress: token, pausedOutbound: true, pausedInbound: true },
  })
  const lanePauses = selectors.length
    ? [
        {
          operation: 'setPoolGroupLanePause' as const,
          signers: [pauser],
          reason: "the token's lanes linked to this group pause without the slot (P-G a5)",
          inputs: {
            tokenAddresses: [token],
            remoteChainSelectors: [...selectors],
            pausedOutbound: true,
            pausedInbound: true,
          },
        },
      ]
    : []
  const join = {
    operation: 'joinPoolGroup' as const,
    signers: [owner],
    reason: 'the token joins this group, whose bound membership takes the slot',
    inputs: { tokenAddress: token },
  }
  if (tail.layout !== 'group64')
    return {
      slot: 'free',
      tokenOwner: owner,
      proposals: [pause([pauser], 'no group holds the slot: the PAUSER takes it alone')],
    }
  const holder = tail.group
  if (holder === group.toBase58())
    return {
      slot: 'own',
      tokenOwner: owner,
      proposals: [
        pause([pauser], 'this group holds the slot'),
        ...(tail.member || tail.left
          ? []
          : [
              {
                operation: 'bindPoolGroupMembers' as const,
                signers: [pauser],
                reason: "an unbound member: binding it keeps the slot this group's for good",
                inputs: { tokenAddresses: [token] },
              },
            ]),
      ],
    }
  if (tail.member)
    return {
      slot: 'otherMember',
      holder,
      tokenOwner: owner,
      proposals: [
        ...lanePauses,
        {
          ...join,
          reason: `the token is a bound member of ${holder} (MintIsMemberOfOtherGroup): it leaves that group first, then joins this one`,
        },
      ],
    }
  if (tail.left)
    return {
      slot: 'otherLeft',
      holder,
      tokenOwner: owner,
      proposals: [
        {
          operation: 'releasePoolGroupLeftSlot' as const,
          signers: [owner],
          reason: `the token left ${holder}: its owner releases the slot (after the release delay, no lane linked there), then the PAUSER takes it alone`,
          inputs: { tokenAddress: token, poolGroupAddress: holder },
        },
        pause(
          [pauser, owner],
          'or the token owner co-signs the pause (the old group must have cut over)',
        ),
        ...lanePauses,
      ],
    }
  if (tail.pausedOutbound || tail.pausedInbound)
    return {
      slot: 'otherPaused',
      holder,
      tokenOwner: owner,
      proposals: [
        pause(
          [pauser, owner],
          `${holder} holds the slot paused (TokenPauseHeldByOtherGroup): the token owner co-signs`,
        ),
        ...lanePauses,
        join,
      ],
    }
  return {
    slot: 'free',
    holder,
    tokenOwner: owner,
    proposals: [pause([pauser], `${holder}'s idle slot is free: the PAUSER takes it alone`)],
  }
}
