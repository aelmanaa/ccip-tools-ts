/**
 * The base of every pool-group write: plan the items from current chain state, judge the exact
 * instructions (simulated post-state, {@link judgePoolGroupWrite}), pack them, seal the snapshot.
 * The signed form runs the same build through the rebuild-not-resend runner, so a rebuild after a
 * transaction that expired unlanded re-reads chain state.
 *
 * @packageDocumentation
 */

import {
  type AddressLookupTableAccount,
  type TransactionInstruction,
  PublicKey,
} from '@solana/web3.js'

import { CCIPWalletInvalidError } from '../../../errors/index.ts'
import type { SolanaChain } from '../../../solana/index.ts'
import { isWallet } from '../../../solana/types.ts'
import { getAccountInfoFresh } from '../../../solana/utils.ts'
import { canonicalHash } from '../../canonical.ts'
import {
  type CCTStateChange,
  CCTOperationUnsupportedError,
  CCTParamsInvalidError,
  CCTStateChangedError,
} from '../../errors.ts'
import { snapshotChanges } from '../../multi-token-pool-guard-core.ts'
import type {
  MultiTokenPoolLaneFinding,
  MultiTokenPoolSnapshot,
  MultiTokenPoolSnapshotCheck,
} from '../../multi-token-pool.ts'
import { Operation } from '../../operation.ts'
import {
  type SolanaExecuteParams,
  type SolanaGenerateParams,
  refreshAccountState,
} from '../operation.ts'
import type { SolanaDurableNonce } from '../serialize.ts'
import { parsePublicKey } from '../validate.ts'
import { type PoolGroupEvent, landedPoolGroupEvents } from './events.ts'
import { isSyncGroupRecordsInstruction } from './fence.ts'
import { type ParsedPoolGroupRef, decodeOwned } from './operations/common.ts'
import {
  type PoolGroupPackItem,
  executePoolGroupTransactions,
  hasComputeBudget,
  packPoolGroupTransactions,
  readLookupTables,
} from './packer.ts'
import {
  type PoolGroupProgramStage,
  poolGroupProgramStage,
  requireStage,
  stageAtLeast,
} from './program.ts'
import {
  type PoolGroupRoleGrant,
  type RoleGrantsByHolder,
  attachRoleGrants,
  readRoleGrants,
  stripRoleGrants,
} from './role-grants.ts'
import { holdsRole, isGroupOwner } from './roles.ts'
import { poolGroupTransactionsHash } from './snapshot.ts'
import type { PoolGroupLaneKey } from './types.ts'
import {
  type JudgePoolGroupWriteInput,
  type PoolGroupJudgement,
  POOL_GROUP_GUARD_OPTIONS_PATH,
  judgePoolGroupWrite,
  poolGroupGuardOptionsOf,
  sealPoolGroupSnapshot,
} from './write-guard.ts'
import type {
  PoolGroupExecuteResult,
  PoolGroupFollowUp,
  PoolGroupGuardOptions,
  PoolGroupLiveCheckOptions,
  PoolGroupUnsignedResult,
  SolanaTxBudget,
} from './write-types.ts'

/** The parsed fields every pool-group write carries. @internal */
export type ParsedPoolGroupWrite = {
  /** The fee payer. */
  payer: PublicKey
  /** The signer the instruction checks. */
  authority: PublicKey
  /** The pool program. */
  program: PublicKey
  /** The limits to pack under. */
  budget?: SolanaTxBudget
  /** One nonce per transaction (unsigned path). */
  durableNonces?: SolanaDurableNonce[]
  /** The guard options, in their sealed shape. */
  guardOptions: PoolGroupGuardOptions
  /** The make-live check's options (never sealed: `getChain` is a function). */
  liveCheck?: PoolGroupLiveCheckOptions
  /** The snapshot a previous build returned. */
  expectedSnapshot?: MultiTokenPoolSnapshot
  /**
   * Lanes a partitioned op leaves out (`partition`): the lanes a first judgement refused, so the
   * rest is built without them.
   */
  excludedLanes?: PoolGroupLaneKey[]
}

/**
 * A parsed write as `plan` receives it: the base resolves the program's stage
 * (`poolGroupProgramStage`) and the role grants of its signers before planning, so no op reads
 * them itself and none can forget to.
 * @internal
 */
export type StagedPoolGroupWrite<P extends ParsedPoolGroupWrite> = P & {
  /** The program's stage: it selects the encodings and account lists (`stageAtLeast`). */
  programStage: PoolGroupProgramStage
  /**
   * 2i a15: the signers' `GroupRoleGrant`s (authority and payer), by holder; empty when the
   * program is before 2i or the signers hold no grant. The gates read them, `fittedItems` counts
   * them while packing, and the base appends them to gated instructions.
   */
  signerGrants: RoleGrantsByHolder
}

/** What an op's plan returns: its items, the values its snapshot keeps, and how to judge it. @internal */
export type PoolGroupWritePlan<X extends object> = {
  /** The pool group the write targets (the snapshot check's ref). */
  group: PublicKey
  /** The items, in order; none: nothing to write. */
  items: PoolGroupPackItem[]
  /** Values the write keeps, merges or replaces, by dotted path. */
  expected: Record<string, unknown>
  /** Judge options (`checkLane`: tests inject the lane check); `null` skips the lane guard (a new group has no lanes). */
  judge: Pick<
    JudgePoolGroupWriteInput,
    | 'failsClosedSeverity'
    | 'goingLiveSeverity'
    | 'scope'
    | 'unreadableSeverity'
    | 'bestEffort'
    | 'checkLane'
    | 'lanes'
    | 'drainConfirmed'
    | 'laneCheck'
    | 'membership'
    | 'expectedPoolDataBytes'
  > | null
  /**
   * Judge each item as its own simulated transaction (batched lane ops whose items touch disjoint
   * lanes and do not fit one transaction together); otherwise all items are simulated as one.
   */
  judgeEach?: boolean
  /** Only these instructions are judged (the others provably change no lane, e.g. a new record). */
  judgeFilter?: (ix: TransactionInstruction) => boolean
  /**
   * The instruction groups to judge, when items do not stand alone: an account creation split into
   * an earlier transaction (`fittedItems` `splitPrelude`) is judged with the item that needs it.
   */
  judgeGroups?: TransactionInstruction[][]
  /** Op-specific result fields. */
  extra: X
  /** Follow-ups, from the judgement (`null` when the plan skips the lane guard). */
  followUps?: (judgement: PoolGroupJudgement | null) => PoolGroupFollowUp[]
  /**
   * 2i b2: the write is a Begin on a fenced group above 48 records: it passes none and pages
   * follow (`syncPoolGroupRecords`, permissionless); `null` for the group's records, a policy id,
   * or omitted for every open session (several Begins). The base adds the follow-up.
   */
  pagedBegin?: { policyId?: number | null }
  /**
   * Runs on the judgement before packing (`null` when the plan skips the lane guard): it may refuse
   * the write (throw), and the fields it returns are merged into `extra` (a make-fail write lists the
   * lanes it leaves failing closed, checked against what the caller acknowledged). It may be async
   * (the engine write's optional provider send simulations). `lookupTables`: the caller's tables
   * the judge compiled with (empty when it did not run).
   */
  review?: (
    judgement: PoolGroupJudgement | null,
    context: { lookupTables: AddressLookupTableAccount[] },
  ) => Partial<X> | undefined | Promise<Partial<X> | undefined>
  /** A measured upper bound of items per transaction. */
  maxItemsPerTransaction?: number
  /**
   * Lanes the write makes materializable on an unpaused chain (live admission, §7.6): no lane
   * account changes, so the judge cannot see them; reported in `goingLive` with the judged ones.
   */
  goingLive?: PoolGroupLaneKey[]
  /**
   * Lanes are independent (a permissionless crank): a lane the judge refuses is left out and
   * reported (a warning finding and a follow-up) instead of refusing every lane; the plan honours
   * `excludedLanes`.
   */
  partition?: { operation: string; inputs: (lanes: PoolGroupLaneKey[]) => Record<string, unknown> }
  /** Findings the plan itself makes (lanes it cannot read and leaves out). */
  findings?: MultiTokenPoolLaneFinding[]
  /**
   * Lanes the write changes that the guard does not judge (a pure pause): reported in
   * `affectedLanes` with the judged ones (live P2 O-S2).
   */
  affectedLanes?: PoolGroupLaneKey[]
  /**
   * The events the transactions emit when they land, by name (S9 §2.11): the unsigned result's
   * `expectedEvents`, so a Squads caller can check them after execution.
   */
  expectedEvents?: PoolGroupEvent['name'][]
  /**
   * Reads the op's outcome from the landed transactions' events (signed path only): result fields
   * that replace the predicted ones, and findings (a prediction the landing contradicts).
   */
  outcomes?: (events: readonly PoolGroupEvent[]) => {
    extra?: Partial<X>
    findings?: MultiTokenPoolLaneFinding[]
  }
}

/**
 * The page crank a paged Begin needs (2i b2): page its records to completion before its
 * `effective_at`, and watch `GroupSyncCompleted`.
 * @internal
 */
export const pagedBeginFollowUp = (policyId?: number | null): PoolGroupFollowUp => ({
  operation: 'syncPoolGroupRecords',
  reason: `this write began a paged session on ${policyId === undefined ? 'the targets' : policyId === null ? "the group's records" : `policy ${policyId}'s records`} (a fenced group above 48 records): page every record (permissionless, up to 56 records per transaction with the group's record lookup table) before the session's effective time and watch GroupSyncCompleted; records not paged by then fail closed for the types it changed (GroupSyncPending)`,
  inputs: policyId === undefined ? {} : { policyId },
})

/** Lanes, each once, in order. */
const uniqueLanes = <T extends PoolGroupLaneKey>(lanes: readonly T[]): T[] =>
  lanes.filter(
    (l, i) =>
      lanes.findIndex(
        (o) => o.tokenAddress === l.tokenAddress && o.remoteChainSelector === l.remoteChainSelector,
      ) === i,
  )

/** The lanes and error findings a judge refusal names (lane rules, never a simulation refusal). */
function refusedLanes(err: unknown): MultiTokenPoolLaneFinding[] {
  if (!(err instanceof CCTParamsInvalidError) || err.context.param !== 'guards') return []
  const findings: unknown = err.context.findings
  return Array.isArray(findings)
    ? findings.filter(
        (f): f is MultiTokenPoolLaneFinding =>
          typeof f === 'object' &&
          f !== null &&
          Reflect.get(f, 'severity') === 'error' &&
          typeof Reflect.get(f, 'tokenAddress') === 'string',
      )
    : []
}

/** A plan's kept values, with the pool group it writes (so a snapshot binds to one group). */
const expectedOf = (plan: PoolGroupWritePlan<object>): Record<string, unknown> => ({
  ...plan.expected,
  'group.address': plan.group.toBase58(),
})

/** The instruction groups a plan's judge simulates: per item, or all as one; filtered. */
function judgedGroups(
  plan: PoolGroupWritePlan<object>,
  items: readonly (readonly TransactionInstruction[])[],
): TransactionInstruction[][] {
  const keep = plan.judgeFilter ?? (() => true)
  if (plan.judgeGroups) return plan.judgeGroups.map((g) => g.filter(keep)).filter((g) => g.length)
  const groups = plan.judgeEach ? items.map((ixs) => ixs.filter(keep)) : [items.flat().filter(keep)]
  return groups.filter((g) => g.length)
}

/**
 * The groups a re-check judges: the proposal's own instructions (with the grants the gated handlers
 * read), never re-planned ones (review 35-phase2 MJ-5). A plan that judges grouped instructions (a
 * bundled resync with its write) has the proposal sliced into the same group sizes; a proposal that
 * does not have that shape (an instruction dropped or added) is judged as one group, so the program's
 * refusal of the altered calldata is what the re-check reports.
 */
function proposalGroups(
  plan: PoolGroupWritePlan<object>,
  proposal: readonly TransactionInstruction[],
): TransactionInstruction[][] {
  if (!plan.judgeGroups)
    return judgedGroups(
      plan,
      proposal.map((ix) => [ix]),
    )
  const keep = plan.judgeFilter ?? (() => true)
  const kept = proposal.filter(keep)
  const sizes = plan.judgeGroups.map((g) => g.filter(keep).length).filter((n) => n)
  if (sizes.reduce((a, n) => a + n, 0) !== kept.length) return kept.length ? [kept] : []
  const groups: TransactionInstruction[][] = []
  let at = 0
  for (const n of sizes) {
    groups.push(kept.slice(at, at + n))
    at += n
  }
  return groups
}

/**
 * Judges each group of instructions as its own simulated transaction, in order, and merges the
 * judgements (lanes de-duplicated; the inputs hash covers every group).
 */
async function judgeGroups(
  input: Omit<JudgePoolGroupWriteInput, 'instructions'>,
  groups: readonly (readonly TransactionInstruction[])[],
): Promise<PoolGroupJudgement> {
  const parts: PoolGroupJudgement[] = []
  for (const instructions of groups)
    parts.push(await judgePoolGroupWrite({ ...input, instructions }))
  if (parts.length === 1) return parts[0]!
  if (!parts.length)
    return {
      affectedLanes: [],
      goingLive: [],
      findings: [],
      failingClosed: [],
      unreadable: [],
      guardInputsHash: canonicalHash([]),
      slot: BigInt(await input.chain.connection.getSlot('confirmed')),
    }
  const unique = uniqueLanes
  return {
    affectedLanes: unique(parts.flatMap((p) => p.affectedLanes)),
    goingLive: unique(parts.flatMap((p) => p.goingLive)),
    findings: parts.flatMap((p) => p.findings),
    failingClosed: parts.flatMap((p) => p.failingClosed),
    unreadable: unique(parts.flatMap((p) => p.unreadable)),
    guardInputsHash: canonicalHash(parts.map((p) => p.guardInputsHash)),
    slot: parts.reduce((m, p) => (p.slot < m ? p.slot : m), parts[0]!.slot),
    ...(parts.some((p) => p.unlisted) && {
      unlisted: parts.flatMap((p) => (p.unlisted ? [p.unlisted] : [])).join('; '),
    }),
    ...(parts.some((p) => p.stoppedLanes) && {
      stoppedLanes: parts.flatMap((p) => p.stoppedLanes ?? []),
    }),
    ...(parts.some((p) => p.providerOn) && {
      providerOn: unique(parts.flatMap((p) => p.providerOn ?? [])),
    }),
    ...(parts.some((p) => p.membershipFailing) && {
      membershipFailing: unique(parts.flatMap((p) => p.membershipFailing ?? [])),
    }),
  }
}

/** The fields shared by every write's raw params. */
type RawWriteParams = {
  payer: string
  authority?: string
  budget?: SolanaTxBudget
  durableNonces?: { accounts: SolanaDurableNonce[] }
  confirmDropped?: PoolGroupGuardOptions['confirmDropped']
  confirmCCVChanges?: PoolGroupGuardOptions['confirmCCVChanges']
  expectedSnapshot?: MultiTokenPoolSnapshot
} & PoolGroupLiveCheckOptions

/**
 * Parses the make-live check's options (`getChain` a function, `concurrency` a positive integer).
 * @throws {@link CCTParamsInvalidError} if one is invalid
 * @internal
 */
export function parseLiveCheck(
  operation: string,
  params: PoolGroupLiveCheckOptions,
): PoolGroupLiveCheckOptions | undefined {
  const { getChain, concurrency } = params
  if (getChain !== undefined && typeof getChain !== 'function')
    throw new CCTParamsInvalidError(operation, 'getChain', 'must be a function')
  if (
    concurrency !== undefined &&
    (typeof concurrency !== 'number' || !Number.isInteger(concurrency) || concurrency < 1)
  )
    throw new CCTParamsInvalidError(operation, 'concurrency', 'must be a positive integer')
  if (getChain === undefined && concurrency === undefined) return undefined
  return { ...(getChain && { getChain }), ...(concurrency !== undefined && { concurrency }) }
}

/**
 * Parses the fields every write takes: payer, authority (defaults to the payer), durable nonces and
 * the guard options.
 * @throws {@link CCTParamsInvalidError} if one is invalid
 * @internal
 */
export function parseWriteBase(
  operation: string,
  program: PublicKey,
  params: RawWriteParams,
): ParsedPoolGroupWrite {
  const payer = parsePublicKey(operation, 'payer', params.payer)
  const authority =
    params.authority === undefined
      ? payer
      : parsePublicKey(operation, 'authority', params.authority)
  const nonces = params.durableNonces?.accounts
  if (params.durableNonces !== undefined && !Array.isArray(nonces))
    throw new CCTParamsInvalidError(operation, 'durableNonces.accounts', 'must be an array')
  nonces?.forEach((n, i) => {
    parsePublicKey(
      operation,
      `durableNonces.accounts[${i}].nonceAccount`,
      Reflect.get(Object(n), 'nonceAccount'),
    )
    parsePublicKey(
      operation,
      `durableNonces.accounts[${i}].nonceAuthority`,
      Reflect.get(Object(n), 'nonceAuthority'),
    )
  })
  const liveCheck = parseLiveCheck(operation, params)
  return {
    payer,
    authority,
    program,
    ...(liveCheck && { liveCheck }),
    ...(params.budget && { budget: params.budget }),
    ...(nonces && { durableNonces: nonces }),
    guardOptions: poolGroupGuardOptionsOf(operation, params),
    ...(params.expectedSnapshot && { expectedSnapshot: params.expectedSnapshot }),
  }
}

/** The pool-program instructions of a proposal's transactions (compute budget and nonce left out). */
function proposalInstructions(
  program: PublicKey,
  transactions: readonly { instructions: readonly TransactionInstruction[] }[],
): TransactionInstruction[] {
  return transactions
    .flatMap((tx) => tx.instructions)
    .filter((ix) => !hasComputeBudget([ix]) && ix.programId.equals(program))
}

/**
 * A pool-group write. Subclasses supply `prepare` (to a {@link ParsedPoolGroupWrite}), `plan` (the
 * items and kept values from current chain state) and `fromInstructions` (the parsed params a
 * proposal's instructions encode, for `checkPoolGroupSnapshot`).
 * @internal
 */
export abstract class PoolGroupWriteOperation<
  P extends object,
  Parsed extends ParsedPoolGroupWrite,
  X extends object = Record<never, never>,
> extends Operation<
  SolanaChain,
  SolanaGenerateParams<P>,
  PoolGroupUnsignedResult & X,
  PoolGroupExecuteResult & X,
  Parsed
> {
  /**
   * Whether the op also writes to a 2g program (no `parity2h`): only the pause ops, whose encoding
   * is identical on both, so incident response works across the upgrade window (back-compat B).
   */
  protected readonly writesTo2g: boolean = false
  /**
   * A pause op (`PAUSER_ROLE` / `UNPAUSER_ROLE` or the owner): the emergency path must not depend on
   * the stage probe when the signer's role is inline (recheck N6).
   */
  protected readonly pauseGated: boolean = false

  /** Plans the write from current chain state. */
  protected abstract plan(
    chain: SolanaChain,
    parsed: StagedPoolGroupWrite<Parsed>,
  ): Promise<PoolGroupWritePlan<X>>

  /**
   * The stage and signer grants of a parsed write (or a proposal's): the stage gates every op but
   * the pause ops (`writesTo2g`) on 2h; the grants are read by PDA, one `getMultipleAccounts`, only
   * on a 2i program and for a write that names its group.
   */
  private async stage(chain: SolanaChain, parsed: Parsed): Promise<StagedPoolGroupWrite<Parsed>> {
    const ref = refOf(parsed)
    // a pause whose signer holds its role inline needs no grant: no probe, no grant read, so an
    // RPC that fails the probe cannot block an emergency pause (recheck N6)
    const inline =
      this.pauseGated && ref ? await inlinePauseSigner(chain, ref, parsed.authority) : 'none'
    if (inline === 'all')
      return {
        ...parsed,
        programStage: '2g',
        signerGrants: new Map(),
        ...(ref && { ref: { ...ref, signerGrants: new Map() } }),
      }
    // a pause works on every stage (back-compat B): an unknown stage reads as 2g there (no grants);
    // with one pause role inline, a failed probe falls back to the inline roles
    const programStage = this.writesTo2g
      ? await poolGroupProgramStage(chain, parsed.program).catch((err: unknown) => {
          if (err instanceof CCTOperationUnsupportedError || inline === 'some') return '2g' as const
          throw err
        })
      : await poolGroupProgramStage(chain, parsed.program)
    if (!this.writesTo2g)
      requireStage(
        programStage,
        '2h',
        parsed.program,
        this.name,
        'every pool-group write but a pause',
      )
    const signerGrants =
      stageAtLeast(programStage, '2i') && ref
        ? await readRoleGrants(chain, parsed.program, ref.group, [parsed.authority, parsed.payer])
        : new Map<string, PoolGroupRoleGrant>()
    return {
      ...parsed,
      programStage,
      signerGrants,
      ...(ref && { ref: { ...ref, signerGrants } }),
    }
  }

  /**
   * The parsed params a proposal's pool-program instructions encode (payer = authority), so the
   * snapshot check re-plans against current state and judges those exact instructions. `sealed` is
   * the snapshot's `expected`: an op reads back the confirmations it sealed there (`sealLanes`), so
   * its gates run again on the re-check with exactly what the caller confirmed.
   * @throws {@link CCTParamsInvalidError} if the instructions are not this op's
   */
  protected abstract fromInstructions(
    ref: ParsedPoolGroupRef,
    instructions: readonly TransactionInstruction[],
    guardOptions: PoolGroupGuardOptions,
    sealed: Readonly<Record<string, unknown>>,
  ): Parsed

  /** The pool group an instruction of this op names: its first account (overridden where not). */
  protected proposalGroup(ix: TransactionInstruction): PublicKey | undefined {
    return ix.keys[0]?.pubkey
  }

  /** {@link proposalGroup}, for ops whose group is read from an account the instruction names. */
  protected proposalGroupOf(
    _chain: SolanaChain,
    ix: TransactionInstruction,
  ): Promise<PublicKey | undefined> {
    return Promise.resolve(this.proposalGroup(ix))
  }

  /** Builds the unsigned transactions; no signing. */
  async generate(
    chain: SolanaChain,
    params: SolanaGenerateParams<P>,
  ): Promise<PoolGroupUnsignedResult & X> {
    refreshAccountState(chain)
    return this.build(chain, this.prepare(params))
  }

  /** Plans, judges, packs and seals. */
  protected async build(chain: SolanaChain, parsed: Parsed): Promise<PoolGroupUnsignedResult & X> {
    const { result, extra } = await this.buildParts(chain, parsed)
    return { ...result, ...extra }
  }

  /** {@link build}, with the op's own result fields apart. */
  private async buildParts(
    chain: SolanaChain,
    parsed: Parsed,
  ): Promise<{
    result: PoolGroupUnsignedResult
    extra: X
    outcomes?: PoolGroupWritePlan<X>['outcomes']
  }> {
    // the program's stage picks the encodings; the signers' grants are read once (2i a15)
    const staged = await this.stage(chain, parsed)
    // the caller's lookup tables compile the judged simulation too (S9e: a whole-set writer above
    // 24 records does not fit a transaction without its record table); read once, when a plan is
    // judged, and packed with (S9e review m4: a no-op write reads none)
    let tables: AddressLookupTableAccount[] | undefined
    const lookupTables = async () =>
      (tables ??= await readLookupTables(
        this.name,
        chain.connection,
        parsed.budget?.lookupTableAddresses ?? [],
      ))
    let current = staged
    const left: MultiTokenPoolLaneFinding[] = []
    let plan: PoolGroupWritePlan<X>
    let judgement: PoolGroupJudgement | null
    for (let round = 0; ; round++) {
      plan = await this.plan(chain, current)
      // 2i a15: every gated instruction carries its signers' grants (trailing; `fittedItems`
      // already counted and appended them, so this only completes items built outside it)
      if (staged.signerGrants.size)
        plan = {
          ...plan,
          items: plan.items.map((item) => ({
            ...item,
            instructions: attachRoleGrants(parsed.program, staged.signerGrants, item.instructions),
          })),
        }
      if (!plan.items.length) {
        judgement = null
        break
      }
      try {
        const judgeTables = plan.judge ? await lookupTables() : []
        judgement = plan.judge
          ? await judgeGroups(
              {
                operation: this.name,
                chain,
                program: parsed.program,
                group: plan.group,
                payer: parsed.payer,
                ...plan.judge,
                ...parsed.guardOptions,
                ...(parsed.liveCheck && { liveCheck: parsed.liveCheck }),
                ...(judgeTables.length && { lookupTables: judgeTables }),
              },
              judgedGroups(
                plan,
                plan.items.map((i) => i.instructions),
              ),
            )
          : null
        break
      } catch (err) {
        // one refused lane of a crank never blocks the others (S4 review M5)
        // each round leaves at least one more lane out, so it ends within the plan's lane count
        // (S4 re-check N2: no fixed round cap)
        const refused = plan.partition ? refusedLanes(err) : []
        const lanes = new Set(plan.items.flatMap((i) => i.tokenAddresses)).size
        const known = new Set(
          (current.excludedLanes ?? []).map((l) => `${l.tokenAddress}:${l.remoteChainSelector}`),
        )
        const fresh = refused.filter(
          (f) => !known.has(`${f.tokenAddress}:${f.remoteChainSelector}`),
        )
        if (!fresh.length || round > lanes) throw err
        left.push(...fresh)
        current = {
          ...current,
          excludedLanes: uniqueLanes([
            ...(current.excludedLanes ?? []),
            ...fresh.map((f) => ({
              tokenAddress: f.tokenAddress,
              remoteChainSelector: f.remoteChainSelector,
            })),
          ]),
        }
      }
    }
    const extra = {
      ...plan.extra,
      ...(await plan.review?.(judgement, { lookupTables: tables ?? [] })),
    }
    const leftOut = uniqueLanes(
      left.map((f) => ({
        tokenAddress: f.tokenAddress,
        remoteChainSelector: f.remoteChainSelector,
      })),
    )
    const partitioned = {
      findings: [
        ...(plan.findings ?? []),
        ...left.map((f) => ({
          ...f,
          severity: 'warning' as const,
          reason: `${f.reason} (this lane was left out of the write; the others were built)`,
        })),
      ],
      followUps:
        leftOut.length && plan.partition
          ? [
              {
                operation: plan.partition.operation,
                reason: `${leftOut.length} lane(s) were left out because the lane check refused them: fix the findings, then run it again for them`,
                inputs: plan.partition.inputs(leftOut),
              },
            ]
          : [],
    }
    // every lane was refused: that is the refusal, never a silent success (S4 re-check N3)
    if (!plan.items.length && left.length)
      throw new CCTParamsInvalidError(
        this.name,
        'guards',
        `every lane was refused, so nothing is built: ${left
          .map((f) => `${f.check} on ${f.tokenAddress} → ${f.remoteChainSelector}: ${f.reason}`)
          .join('; ')}`,
        { context: { findings: left } },
      )
    if (!plan.items.length)
      return {
        result: {
          transactions: [],
          affectedLanes: [],
          goingLive: [],
          findings: partitioned.findings,
          ...(partitioned.followUps.length && { followUps: partitioned.followUps }),
        },
        extra,
      }
    const packed = await packPoolGroupTransactions({
      operation: this.name,
      chain,
      payer: parsed.payer,
      items: plan.items,
      ...(parsed.budget && { budget: parsed.budget }),
      ...(parsed.durableNonces && { durableNonces: parsed.durableNonces }),
      ...(tables && { lookupTables: tables }),
      ...(plan.maxItemsPerTransaction && { maxItemsPerTransaction: plan.maxItemsPerTransaction }),
    })
    const snapshot = await sealPoolGroupSnapshot({
      operation: this.name,
      slot: judgement?.slot ?? BigInt(await chain.connection.getSlot()),
      expected: expectedOf(plan),
      guardOptions: parsed.guardOptions,
      guardInputsHash: judgement?.guardInputsHash ?? 'none',
      calldataHash: poolGroupTransactionsHash(packed.transactions),
      ...(parsed.expectedSnapshot && { expectedSnapshot: parsed.expectedSnapshot }),
    })
    // S8 §3.4: an unbound group with linked lanes is visible on every write before the cutover
    const unbound = await (
      await import('./operations/parity-guards.ts')
    ).rateLimitUnboundFindings(chain, parsed.program, plan.group)
    const followUps = [
      ...(plan.followUps ? plan.followUps(judgement) : []),
      ...partitioned.followUps,
      ...unbound.followUps,
      ...(plan.pagedBegin ? [pagedBeginFollowUp(plan.pagedBegin.policyId)] : []),
    ]
    return {
      result: {
        ...packed,
        snapshot,
        affectedLanes: uniqueLanes([
          ...(judgement?.affectedLanes ?? []),
          ...(plan.affectedLanes ?? []),
        ]),
        goingLive: uniqueLanes([...(judgement?.goingLive ?? []), ...(plan.goingLive ?? [])]),
        findings: [
          ...(judgement?.findings ?? []).filter((f) => f.severity === 'warning'),
          ...partitioned.findings,
          ...unbound.findings,
        ],
        ...(followUps.length && { followUps }),
        ...(plan.expectedEvents?.length && { expectedEvents: [...new Set(plan.expectedEvents)] }),
      },
      extra,
      ...(plan.outcomes && { outcomes: plan.outcomes }),
    }
  }

  /**
   * Signs and sends with `wallet` as payer and default authority. The build runs again right
   * before the first send (and after a transaction that expired unlanded), so merged and
   * snapshotted state is re-read; with `expectedSnapshot` a move throws `CCTStateChangedError`.
   * @throws {@link CCIPWalletInvalidError} if `wallet` cannot sign Solana transactions
   * @throws {@link CCTParamsInvalidError} if durable nonces or the Squads executor are given (the
   *   signed form signs at once, with the wallet), or a transaction needs another signer
   */
  async execute(
    chain: SolanaChain,
    params: SolanaExecuteParams<P>,
  ): Promise<PoolGroupExecuteResult & X> {
    const { wallet } = params
    const rest = params
    if (!isWallet(wallet)) throw new CCIPWalletInvalidError(wallet)
    if (Reflect.get(rest, 'durableNonces') !== undefined)
      throw new CCTParamsInvalidError(
        this.name,
        'durableNonces',
        'a signed write signs at once: durable nonces exist only on generateUnsigned*',
      )
    const budget: unknown = Reflect.get(rest, 'budget')
    if (
      typeof budget === 'object' &&
      budget !== null &&
      Reflect.get(budget, 'executor') === 'squads-v4'
    )
      throw new CCTParamsInvalidError(
        this.name,
        'budget.executor',
        "a Squads vault executes proposals: use the generateUnsigned form with executor 'squads-v4' and toPoolGroupSquadsTransaction",
      )
    refreshAccountState(chain)
    const parsed = this.prepare({ ...rest, payer: wallet.publicKey.toBase58() })
    let extra: X | undefined
    let outcomes: PoolGroupWritePlan<X>['outcomes']
    const result = await executePoolGroupTransactions({
      operation: this.name,
      chain,
      wallet,
      build: async () => {
        refreshAccountState(chain)
        const parts = await this.buildParts(chain, parsed)
        extra = parts.extra
        outcomes = parts.outcomes
        return parts.result
      },
    })
    // the landed transactions' events, and the accounting anomalies among them (S9 §2.11)
    const landed = await landedPoolGroupEvents(
      chain,
      parsed.program,
      result.transactions.map((t) => t.hash),
    )
    // the op's outcome as landed (bind, detach, the leave's sweeps, fee tokens)
    const outcome = outcomes?.(landed.events)
    return {
      ...result,
      ...extra!,
      ...outcome?.extra,
      events: landed.events,
      findings: [...result.findings, ...landed.findings, ...(outcome?.findings ?? [])],
    }
  }

  /**
   * The snapshot check of this op: re-plans against current state from the params the proposal's
   * instructions encode, judges those exact instructions (with the sealed guard options), and
   * reports what moved and every finding. Lanes the proposal makes live run the make-live check
   * with `liveCheck` (without `getChain` their remote side fails closed).
   * @throws {@link CCTParamsInvalidError} if the instructions are not this op's, or the program
   *   now refuses them
   * @internal
   */
  async recheck(
    chain: SolanaChain,
    ref: ParsedPoolGroupRef,
    snapshot: MultiTokenPoolSnapshot,
    transactions: readonly {
      instructions: readonly TransactionInstruction[]
      lookupTableAddresses?: readonly string[]
    }[],
    liveCheck?: PoolGroupLiveCheckOptions,
  ): Promise<MultiTokenPoolSnapshotCheck> {
    // the proposal's own lookup tables (a whole-set writer above 24 records compiles with its
    // record table): the exact instructions are judged with them, read by address (S9e review M1)
    const proposalTables = await readLookupTables(
      this.name,
      chain.connection,
      [...new Set(transactions.flatMap((t) => t.lookupTableAddresses ?? []))],
      'transactions.lookupTableAddresses',
    )
    // the role grants the build appended (2i a15) are not part of an op's positional parse
    const proposal = proposalInstructions(ref.program, transactions)
    const instructions = proposal.map((ix) => stripRoleGrants(ref.program, ref.group, ix))
    // every instruction of these ops names its pool group: it must be the one checked
    const groups = await Promise.all(instructions.map((ix) => this.proposalGroupOf(chain, ix)))
    const foreign = groups.findIndex((g) => !g?.equals(ref.group))
    if (foreign >= 0)
      throw new CCTParamsInvalidError(
        this.name,
        'transactions',
        `instruction ${foreign} of the proposal writes the pool group ${groups[foreign]?.toBase58() ?? '(none)'}, not ${ref.group.toBase58()}: pass the pool group the proposal targets`,
      )
    const sealed: unknown = snapshot.expected[POOL_GROUP_GUARD_OPTIONS_PATH]
    const options = typeof sealed === 'object' && sealed !== null ? sealed : {}
    const guardOptions = poolGroupGuardOptionsOf(this.name, {
      confirmDropped: Reflect.get(options, 'confirmDropped'),
      confirmCCVChanges: Reflect.get(options, 'confirmCCVChanges'),
    })
    // 2i b2: a record page a write carries first ("page then write") is not part of its parse
    const parseable =
      this.name === 'syncPoolGroupRecords'
        ? instructions
        : instructions.filter((ix) => !isSyncGroupRecordsInstruction(ix, ref.program))
    const parsed = await this.stage(
      chain,
      this.fromInstructions(ref, parseable, guardOptions, snapshot.expected),
    )
    let plan: PoolGroupWritePlan<X>
    let judgement: PoolGroupJudgement | null
    try {
      plan = await this.plan(chain, parsed)
      judgement = plan.judge
        ? await judgeGroups(
            {
              operation: this.name,
              chain,
              program: ref.program,
              group: plan.group,
              payer: parsed.payer,
              ...plan.judge,
              ...guardOptions,
              ...(liveCheck && { liveCheck }),
              reportFindings: true,
              // the proposal's own lookup tables
              ...(proposalTables.length && { lookupTables: proposalTables }),
            },
            proposalGroups(plan, proposal),
          )
        : null
    } catch (err) {
      // a re-plan (or its guard) that refuses on moved state reports it as moved, never throws
      // (S3b m4; live P2 O-S1): the moved sealed paths, then the refusal itself
      const changed: unknown = err instanceof CCTStateChangedError ? err.context.changed : undefined
      if (Array.isArray(changed)) return { ok: false, changed, findings: [] }
      if (!(err instanceof CCTParamsInvalidError)) throw err
      return { ok: false, changed: await refusalChanges(chain, ref, snapshot, err), findings: [] }
    }
    const changed = snapshotChanges(snapshot, {
      guardInputsHash: judgement?.guardInputsHash ?? 'none',
      expected: { ...expectedOf(plan), [POOL_GROUP_GUARD_OPTIONS_PATH]: guardOptions },
    })
    const findings = judgement?.findings ?? []
    return {
      ok: !changed.length && !findings.some((f) => f.severity === 'error'),
      changed,
      findings,
    }
  }
}

/**
 * What moved when a re-check's re-plan refuses (live P2 O-S1): the sealed `group.*` paths whose
 * current value differs, read from the group as the ops seal them, then the refusal as the path
 * `refused.<param>` (its reason as the actual value), so a stale proposal is reported, not thrown.
 */
async function refusalChanges(
  chain: SolanaChain,
  ref: ParsedPoolGroupRef,
  snapshot: MultiTokenPoolSnapshot,
  err: CCTParamsInvalidError,
): Promise<CCTStateChange[]> {
  const changes: CCTStateChange[] = []
  const current = await sealedGroupState(chain, ref).catch(() => undefined)
  if (current)
    for (const [path, actual] of Object.entries(current)) {
      if (!(path in snapshot.expected)) continue
      const expected = snapshot.expected[path]
      const norm = (v: unknown) =>
        path === 'group.chainSelectors' && Array.isArray(v)
          ? v.map((x: unknown) => String(x)).sort()
          : v
      if (canonicalHash([norm(expected)]) !== canonicalHash([norm(actual)]))
        changes.push({ path, expected, actual })
    }
  const { param: rawParam, reason } = err.context
  const param = typeof rawParam === 'string' ? rawParam : 'proposal'
  changes.push({
    path: `refused.${param}`,
    expected: 'the proposal applies',
    actual: typeof reason === 'string' ? reason : err.message,
  })
  return changes
}

/** The group fields as the ops seal them under `group.*` (read now). */
async function sealedGroupState(
  chain: SolanaChain,
  ref: ParsedPoolGroupRef,
): Promise<Record<string, unknown>> {
  const [{ readPoolGroup }, { decodeAdminRules, decodeLegacyRoles, decodeRoleTable, isMigrated }] =
    await Promise.all([import('./operations/common.ts'), import('./roles.ts')])
  const { keyOrNull, toBigInt } = await import('./decode.ts')
  const { legacyRolesOf } = await import('./accounts.ts')
  const { minCCVActivationDelayOf } = await import('./operations/write-common.ts')
  const { group, now } = await readPoolGroup('checkPoolGroupSnapshot', chain, ref)
  const admin = decodeAdminRules(group.admin, now)
  const { withAllRoleGrants } = await import('./operations/common.ts')
  const roles = decodeRoleTable(
    await withAllRoleGrants('checkPoolGroupSnapshot', chain, ref.program, ref.group, group),
  )
  return {
    'group.version': group.version,
    'group.owner': group.owner.toBase58(),
    'group.proposedOwner': keyOrNull(group.proposedOwner),
    'group.admin': admin,
    'group.admin.feeRecipient': admin.feeRecipient,
    'group.feeRecipient': group.admin.feeRecipient.toBase58(),
    ...(!isMigrated(group) && { 'group.legacyRoles': decodeLegacyRoles(legacyRolesOf(group)) }),
    'group.roles': roles,
    ...Object.fromEntries(Object.entries(roles).map(([r, h]) => [`group.roles.${r}`, h])),
    'group.maxBpsFee': group.maxBpsFee,
    'group.openMembership': group.openMembership,
    'group.minCCVActivationDelay': minCCVActivationDelayOf(group, now),
    'group.hookLookupTable': keyOrNull(group.hookLookupTable),
    'group.chainSelectors': group.chainSelectors.map(toBigInt),
    'group.nextPolicyId': group.nextPolicyId,
    'group.paused': group.paused,
    'group.securityGeneration': group.securityGeneration,
  }
}

/** The pool group a parsed write names, when it names one (`parsed.ref`). */
function refOf(parsed: object): ParsedPoolGroupRef | undefined {
  const ref: unknown = Reflect.get(parsed, 'ref')
  return isPoolGroupRef(ref) ? ref : undefined
}

const isPoolGroupRef = (v: unknown): v is ParsedPoolGroupRef =>
  v instanceof Object &&
  Reflect.get(v, 'group') instanceof PublicKey &&
  Reflect.get(v, 'program') instanceof PublicKey

/**
 * What a pause signer holds inline (no grant): `'all'` when it is the owner or holds both pause
 * roles, `'some'` with one of them, `'none'` otherwise or when the group cannot be read here (the
 * plan reports that).
 */
async function inlinePauseSigner(
  chain: SolanaChain,
  ref: ParsedPoolGroupRef,
  authority: PublicKey,
): Promise<'all' | 'some' | 'none'> {
  let group
  try {
    const info = await getAccountInfoFresh(chain.connection, ref.group)
    if (!info) return 'none'
    group = decodeOwned('group', info, ref.group, ref.program)
  } catch {
    return 'none'
  }
  if (isGroupOwner(group, authority)) return 'all'
  const pauser = holdsRole(group, authority, 'PAUSER_ROLE')
  const unpauser = holdsRole(group, authority, 'UNPAUSER_ROLE')
  return pauser && unpauser ? 'all' : pauser || unpauser ? 'some' : 'none'
}
