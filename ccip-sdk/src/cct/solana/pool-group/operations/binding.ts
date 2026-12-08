/**
 * `set_rate_limit_decimals` (2h G2, S8 §2.4): one step of a RATE_LIMIT decimals binding session
 * (chainlink-ccip-solana-2h 5c9cfb9 `burnmint-token-pool/src/instructions/groups/binding.rs`).
 * `Begin` opens a session on a target (the group's chain records or a named policy), the
 * permissionless `Prove` counts lanes of one chain into it (each lane once per session,
 * `rate_limit_proof_session`), `Finish` binds once every record proved its lane total, `Cancel`
 * closes it. The planner `bindPoolGroupRateLimitDecimals` is the normal entry.
 *
 * @packageDocumentation
 */

import { BN } from '@coral-xyz/anchor'
import { type AccountMeta, type TransactionInstruction, PublicKey } from '@solana/web3.js'

import type { SolanaChain } from '../../../../solana/index.ts'
import { deriveTokenPoolChainConfigV2Pda } from '../../../../solana/token-pool.ts'
import { getMultipleAccountsInfoPaged } from '../../../../solana/utils.ts'
import { CCTParamsInvalidError, CCTStateChangedError } from '../../../errors.ts'
import type { SolanaGenerateParams } from '../../operation.ts'
import { deriveTokenPoolConfigPda } from '../../programs/token-pool.ts'
import { validateInteger } from '../../validate.ts'
import { decodePoolGroupChainConfigV2, poolGroupPdas, poolGroupRecordView } from '../accounts.ts'
import { POLICY_TYPE_INDEX, toBigInt } from '../decode.ts'
import { MAX_ATOMIC_POOL_GROUP_CHAINS, SYNC_PAGE_RECORDS } from '../fence.ts'
import { isUnread } from '../lane.ts'
import { createPoolGroupProgram, stageAtLeast } from '../program.ts'
import { type PoolGroupGate, policyRole, requireGate } from '../roles.ts'
import type { PoolGroupLaneKey } from '../types.ts'
import {
  type PoolGroupWritePlan,
  type StagedPoolGroupWrite,
  PoolGroupWriteOperation,
} from '../write-operation.ts'
import type {
  PoolGroupGuardOptions,
  SetPoolGroupRateLimitDecimalsParams,
  SetPoolGroupRateLimitDecimalsResult,
} from '../write-types.ts'
import {
  type ParsedPoolGroupRef,
  decodeOwned,
  parseTokenAddresses,
  readPoolGroup,
  validateSelector,
} from './common.ts'
import { readPoolGroupLaneStates } from './lane.ts'
import { requireParityGroup } from './migration.ts'
import { bindingSessionOf, targetRefs } from './parity-guards.ts'
import {
  type ParsedGroupWrite,
  bigField,
  decodeOne,
  eventAccounts,
  field,
  fittedItems,
  laneId,
  parseGroupWrite,
  parseLaneKeys,
  proposalBase,
  sealedLaneKeys,
  signerRole,
} from './write-common.ts'

/**
 * Lanes per `Prove` transaction, measured on the Devnet fork (S8d,
 * `migration-batches.fork.test.ts`): 1 lane 27.4k CU / 396 B, 10 lanes 90k CU / 990 B, 12 lanes
 * 109k CU / 1,122 B, 14 lanes over 1,232 B; no heap failure. 10 (the design default) leaves room
 * for a nonce or a budget instruction; the packer still fits each one by bytes and simulation.
 */
export const PROVE_LANES_PER_TRANSACTION = 10

/** What an open session freezes (`Group::require_no_binding_session`, N4 b). @internal */
export const BINDING_FREEZES = ['link', 'init', 'join', 'materialize', 'assign touching the target']

/** The RATE_LIMIT bit of `target_refs`. */
const RATE_LIMIT_REF = 1 << POLICY_TYPE_INDEX.rateLimit

/** The gate of `Begin` / `Finish`: `policy_gate(RATE_LIMIT)`. */
const RATE_LIMIT_GATE = policyRole('RATE_LIMIT_ROLE')

type ParsedStep =
  | { kind: 'begin'; decimals: number; force: boolean }
  | { kind: 'prove'; selector: bigint; lanes: { mints: PublicKey[] } | { v2s: PublicKey[] } }
  | {
      kind: 'finish'
      acceptProved: boolean
      stranded?: PoolGroupLaneKey[]
      confirmFailClosed: boolean
    }
  | { kind: 'cancel' }

type ParsedBinding = ParsedGroupWrite & {
  policyId: number | null
  step: ParsedStep
  perTransaction: number
}

/** A binding step as the IDL enum. */
function idlStep(step: ParsedStep) {
  switch (step.kind) {
    case 'begin':
      return { begin: { decimals: step.decimals, force: step.force } }
    case 'prove':
      return { prove: { remoteChainSelector: new BN(step.selector.toString()) } }
    case 'finish':
      return { finish: { acceptProved: step.acceptProved } }
    case 'cancel':
      return { cancel: {} }
  }
}

/** Parses a binding step. @internal */
export function parseStep(operation: string, raw: unknown): ParsedStep {
  const kind: unknown = Reflect.get(Object(raw), 'kind')
  const get = (k: string): unknown => Reflect.get(Object(raw), k)
  switch (kind) {
    case 'begin': {
      validateInteger(operation, 'step.decimals', get('decimals'), 0, 255)
      const force = get('force')
      if (force !== undefined && typeof force !== 'boolean')
        throw new CCTParamsInvalidError(operation, 'step.force', 'must be a boolean')
      return { kind, decimals: Number(get('decimals')), force: force === true }
    }
    case 'prove': {
      const mints = parseTokenAddresses(operation, get('tokenAddresses'))
      if (!mints?.length)
        throw new CCTParamsInvalidError(
          operation,
          'step.tokenAddresses',
          'must name at least one lane',
        )
      return {
        kind,
        selector: validateSelector(
          operation,
          'step.remoteChainSelector',
          get('remoteChainSelector'),
        ),
        lanes: { mints },
      }
    }
    case 'finish': {
      const accept = get('acceptProved')
      const confirm = get('confirmFailClosed')
      if (accept !== undefined && typeof accept !== 'boolean')
        throw new CCTParamsInvalidError(operation, 'step.acceptProved', 'must be a boolean')
      if (confirm !== undefined && confirm !== true)
        throw new CCTParamsInvalidError(
          operation,
          'step.confirmFailClosed',
          'must be true when given',
        )
      const stranded =
        get('strandedLanes') === undefined
          ? undefined
          : parseLaneKeys(operation, 'step.strandedLanes', get('strandedLanes'))
      if (stranded?.length && confirm !== true)
        throw new CCTParamsInvalidError(
          operation,
          'step.confirmFailClosed',
          'strandedLanes fail every transfer as soon as finish lands: pass confirmFailClosed: true',
        )
      return {
        kind,
        acceptProved: accept === true,
        ...(stranded && { stranded }),
        confirmFailClosed: confirm === true,
      }
    }
    case 'cancel':
      return { kind }
    default:
      throw new CCTParamsInvalidError(
        operation,
        'step.kind',
        "must be 'begin', 'prove', 'finish' or 'cancel'",
      )
  }
}

/** The binding counters of a target's record (`member_lane_count` or `lane_ref_count`). @internal */
export type BindingRecordFacts = {
  remoteChainSelector: bigint
  version: number
  session: number
  proved: number
  stranded: number
  total: number
}

/**
 * `finish_record` for every record of the target, pure: the records whose total the owner's
 * repair raises (`repaired_total`, raise only) and the ones that would still fail
 * `RateLimitBindingIncomplete`.
 * @internal
 */
export function finishCheck(
  records: readonly BindingRecordFacts[],
  session: number,
  acceptProved: boolean,
): {
  incomplete: (BindingRecordFacts & { counted: number })[]
  repaired: (BindingRecordFacts & { counted: number })[]
  stranded: number
} {
  const incomplete: (BindingRecordFacts & { counted: number })[] = []
  const repaired: (BindingRecordFacts & { counted: number })[] = []
  let stranded = 0
  for (const r of records) {
    const counted = r.session === session ? r.proved : 0
    if (r.session === session) stranded += r.stranded
    let total = r.total
    if (acceptProved && counted > total) {
      repaired.push({ ...r, counted })
      total = counted
    }
    if (total !== counted) incomplete.push({ ...r, counted })
  }
  return { incomplete, repaired, stranded }
}

/** Runs one step of a RATE_LIMIT decimals binding session (`set_rate_limit_decimals`). */
export class SetPoolGroupRateLimitDecimals extends PoolGroupWriteOperation<
  SetPoolGroupRateLimitDecimalsParams,
  ParsedBinding,
  SetPoolGroupRateLimitDecimalsResult
> {
  readonly name = 'setPoolGroupRateLimitDecimals'

  /** @throws {@link CCTParamsInvalidError} if a param is invalid */
  protected override prepare(
    params: SolanaGenerateParams<SetPoolGroupRateLimitDecimalsParams>,
  ): ParsedBinding {
    if (params.policyId !== undefined && params.policyId !== null)
      validateInteger(this.name, 'policyId', params.policyId, 0, 0xffff_ffff)
    if (params.lanesPerTransaction !== undefined)
      validateInteger(this.name, 'lanesPerTransaction', params.lanesPerTransaction, 1, 32)
    return {
      ...parseGroupWrite(this.name, params),
      policyId: params.policyId ?? null,
      step: parseStep(this.name, params.step),
      perTransaction: params.lanesPerTransaction ?? PROVE_LANES_PER_TRANSACTION,
    }
  }

  /**
   * The step's one instruction, or for `prove` as many as its lanes need: `Begin` refuses an open
   * session, a bound target and version-1 records; `Prove` leaves out the lanes the session counted
   * already (a resent or overlapping wave would fail `LaneAlreadyProved` as a whole) and refuses a
   * lane not linked to the group, one that does not reference a named target, and, without
   * `force`, a lane drawing RATE_LIMIT from the target with other decimals; `Finish` refuses
   * records that have not proved their totals and, with stranded lanes, needs exactly those in
   * `strandedLanes` (they fail closed at once); `Cancel` needs the session open on this target.
   * @throws {@link CCTParamsInvalidError} on a refusal above, or a missing gate
   * @throws {@link CCTStateChangedError} if `Finish` finds a record whose lanes are not all proved
   */
  protected async plan(
    chain: SolanaChain,
    parsed: StagedPoolGroupWrite<ParsedBinding>,
  ): Promise<PoolGroupWritePlan<SetPoolGroupRateLimitDecimalsResult>> {
    const { ref, authority, policyId, step } = parsed
    const { group } = await readPoolGroup(this.name, chain, ref)
    requireParityGroup(this.name, group)
    const what = policyId === null ? 'the pool group' : `policy ${policyId}`
    const policy = policyId === null ? null : poolGroupPdas.policy(ref.program, ref.group, policyId)
    let selectors = group.chainSelectors.map(toBigInt)
    let bound = group.parity.rateLimitDecimalsSet
    if (policy) {
      const [info] = await getMultipleAccountsInfoPaged(chain.connection, [policy])
      if (!info)
        throw new CCTParamsInvalidError(this.name, 'policyId', `policy ${policyId} does not exist`)
      const decoded = decodeOwned('policy', info, policy, ref.program)
      const view = poolGroupRecordView(decoded)
      if (decoded.version < 2)
        throw new CCTParamsInvalidError(
          this.name,
          'policyId',
          `policy ${policyId} is at version 1 (RecordNotMigrated): run migratePoolGroupRecords (permissionless) first`,
        )
      if (!view.recordTypes.includes('rateLimit'))
        throw new CCTParamsInvalidError(
          this.name,
          'policyId',
          `policy ${policyId} does not carry RATE_LIMIT (PolicyClassNotCarried)`,
        )
      selectors = decoded.chainSelectors.map(toBigInt)
      bound = view.rateLimitDecimals !== null
    }
    const recordOf = (s: bigint) =>
      policy
        ? poolGroupPdas.policyChain(ref.program, policy, s)
        : poolGroupPdas.groupChain(ref.program, ref.group, s)
    const readRecords = async (list: readonly bigint[]): Promise<BindingRecordFacts[]> => {
      const addresses = list.map(recordOf)
      const infos = await getMultipleAccountsInfoPaged(chain.connection, addresses)
      return addresses.map((address, i) => {
        const info = infos[i]
        if (!info)
          throw new CCTParamsInvalidError(
            this.name,
            'remoteChainSelector',
            `${what} has no record for ${list[i]}`,
          )
        if (policy) {
          const r = decodeOwned('policyChainRecord', info, address, ref.program)
          return {
            remoteChainSelector: list[i]!,
            version: r.version,
            session: r.bindingSession,
            proved: r.bindingProved,
            stranded: r.bindingStranded,
            total: r.laneRefCount,
          }
        }
        const r = decodeOwned('groupChainPolicy', info, address, ref.program)
        return {
          remoteChainSelector: list[i]!,
          version: r.version,
          session: r.bindingSession,
          proved: r.bindingProved,
          stranded: r.bindingStranded,
          total: r.memberLaneCount,
        }
      })
    }
    const requireV2 = (records: readonly BindingRecordFacts[]) => {
      const v1 = records.filter((r) => r.version < 2)
      if (v1.length)
        throw new CCTParamsInvalidError(
          this.name,
          'policyId',
          `${what} has version-1 records (${v1.map((r) => r.remoteChainSelector).join(', ')}; RecordNotMigrated): run migratePoolGroupRecords (permissionless) first`,
        )
    }
    const session = bindingSessionOf(group)
    const ours = !!session && session.targetPolicyId === policyId
    const requireOurs = () => {
      if (!ours)
        throw new CCTParamsInvalidError(
          this.name,
          'step',
          session
            ? `the open binding session (${session.id}) binds ${session.targetPolicyId === null ? 'the pool group' : `policy ${session.targetPolicyId}`}, not ${what}`
            : `no binding session is open on ${what}: begin one first`,
        )
      return session
    }
    const program = createPoolGroupProgram(chain, ref.program, parsed.payer)
    const ix = (remaining: AccountMeta[]) =>
      program.methods
        .setRateLimitDecimals({ policyId, step: idlStep(step) })
        .accountsStrict({ group: ref.group, authority, ...eventAccounts(ref.program) })
        .remainingAccounts(remaining)
        .instruction()
    const roles = { [authority.toBase58()]: signerRole(group.owner, authority) }
    const one = async (remaining: AccountMeta[]) => [
      { tokenAddresses: [], instructions: [await ix(remaining)], signerRoles: roles },
    ]
    const expected: Record<string, unknown> = {
      'group.parity.bindingSession': session ? [session.id, session.targetPolicyId] : null,
      'binding.bound': bound,
    }
    const extra: SetPoolGroupRateLimitDecimalsResult = { freezes: [], proved: [], failsClosed: [] }
    const w = (pubkey: PublicKey, isWritable = true): AccountMeta => ({
      pubkey,
      isSigner: false,
      isWritable,
    })

    switch (step.kind) {
      case 'begin': {
        requireGate(this.name, group, authority, RATE_LIMIT_GATE, 'set_rate_limit_decimals')
        if (session)
          throw new CCTParamsInvalidError(
            this.name,
            'step',
            `a binding session (${session.id}) is open already (RateLimitBindingInProgress): finish or cancel it first`,
          )
        if (bound)
          throw new CCTParamsInvalidError(
            this.name,
            'policyId',
            `${what} is bound already (RateLimitDecimalsAlreadySet): rebinding is not supported`,
          )
        requireV2(await readRecords(selectors))
        return {
          group: ref.group,
          items: await one(policy ? [w(policy, false)] : []),
          judge: null,
          expected,
          extra: { ...extra, freezes: BINDING_FREEZES },
        }
      }
      case 'cancel': {
        // 2i b2 (fix round 1, M-1): once the paged Finish started, only the group owner cancels
        const started =
          stageAtLeast(parsed.programStage, '2i-b2') && group.parity.bindingFinishStarted
        const gate: PoolGroupGate = started
          ? { kind: 'owner' }
          : { kind: 'either', gates: [RATE_LIMIT_GATE, { kind: 'owner' }] }
        requireGate(this.name, group, authority, gate, 'set_rate_limit_decimals')
        requireOurs()
        return { group: ref.group, items: await one([]), judge: null, expected, extra }
      }
      case 'prove': {
        const s = requireOurs()
        const [record] = await readRecords([step.selector])
        requireV2([record!])
        const mints =
          'mints' in step.lanes
            ? step.lanes.mints
            : (await getMultipleAccountsInfoPaged(chain.connection, step.lanes.v2s)).map(
                (info, i) => {
                  if (!info)
                    throw new CCTParamsInvalidError(
                      this.name,
                      'transactions',
                      `no ChainConfigV2 at ${(step.lanes as { v2s: PublicKey[] }).v2s[i]!.toBase58()}`,
                    )
                  return new PublicKey(decodePoolGroupChainConfigV2(info.data, 'lane').mint)
                },
              )
        const states = await readPoolGroupLaneStates(
          chain,
          ref.program,
          mints.map((mint) => ({ mint, selector: step.selector })),
        )
        const target = policy?.toBase58() ?? null
        const lanes: { mint: PublicKey }[] = []
        const mismatched: string[] = []
        mints.forEach((mint, i) => {
          const where = `the lane of ${mint.toBase58()} toward ${step.selector}`
          const st = states[i]
          if (!st || isUnread(st))
            throw new CCTParamsInvalidError(
              this.name,
              'step.tokenAddresses',
              `${where} cannot be read`,
            )
          if (st.ext?.poolGroupAddress !== ref.group.toBase58())
            throw new CCTParamsInvalidError(
              this.name,
              'step.tokenAddresses',
              `${where} is not linked to this pool group (LaneNotLinkedToGroup)`,
            )
          expected[`lanes.${step.selector}.${mint.toBase58()}.proofSession`] =
            st.ext.rateLimitProofSession
          // a lane counted in this session already would fail the whole transaction
          if (st.ext.rateLimitProofSession === s.id) return
          const refs = targetRefs(st.ext, target)
          if (target !== null && refs === 0)
            throw new CCTParamsInvalidError(
              this.name,
              'step.tokenAddresses',
              `${where} does not reference policy ${policyId}, so it is not one of its lanes (PolicyRecordMissing)`,
            )
          if (refs & RATE_LIMIT_REF && st.token && st.token.decimals !== s.decimals && !s.force)
            mismatched.push(`${mint.toBase58()} (${st.token.decimals} decimals)`)
          lanes.push({ mint })
        })
        if (mismatched.length)
          throw new CCTParamsInvalidError(
            this.name,
            'step.tokenAddresses',
            `lanes drawing RATE_LIMIT from ${what} have other decimals than the session's ${s.decimals}: ${mismatched.join(', ')} (InvalidRateLimitPolicyDecimals): move their RATE_LIMIT inline first, or cancel and begin with force (they then fail every transfer once bound)`,
          )
        const recordMeta = w(recordOf(step.selector))
        const items = []
        for (let i = 0; i < lanes.length; i += parsed.perTransaction)
          items.push(
            ...(await fittedItems(
              this.name,
              chain,
              parsed,
              lanes.slice(i, i + parsed.perTransaction),
              (chunk) =>
                ix([
                  recordMeta,
                  ...chunk.flatMap((l) => [
                    w(deriveTokenPoolConfigPda(ref.program, l.mint), false),
                    w(deriveTokenPoolChainConfigV2Pda(ref.program, step.selector, l.mint)),
                  ]),
                ]),
              {
                signerRoles: roles,
                tokenAddressesOf: (chunk) => chunk.map((l) => l.mint.toBase58()),
                describe: (l) => `the lane of ${l.mint.toBase58()}`,
              },
            )),
          )
        return {
          group: ref.group,
          items,
          judge: null,
          expected,
          extra: {
            ...extra,
            freezes: BINDING_FREEZES,
            proved: lanes.map((l) => ({
              tokenAddress: l.mint.toBase58(),
              remoteChainSelector: step.selector,
            })),
          },
        }
      }
      case 'finish': {
        // 2i b2 (§4.6): `Finish` is paged; the first page is role-gated (the owner's with
        // `acceptProved`), later pages are anyone's, and any owner-signed page may turn the repair
        // on (fix round 1)
        const paged = stageAtLeast(parsed.programStage, '2i-b2')
        const started = paged && group.parity.bindingFinishStarted
        if (step.acceptProved || !started)
          requireGate(
            this.name,
            group,
            authority,
            step.acceptProved ? { kind: 'owner' } : RATE_LIMIT_GATE,
            'set_rate_limit_decimals',
          )
        const s = requireOurs()
        const records = await readRecords(selectors)
        requireV2(records)
        const { incomplete, repaired, stranded } = finishCheck(records, s.id, step.acceptProved)
        for (const r of records)
          expected[`records.${r.remoteChainSelector}.binding`] = [r.session, r.proved, r.total]
        if (incomplete.length)
          throw new CCTStateChangedError(
            this.name,
            `${incomplete
              .map(
                (r) =>
                  `the record for ${r.remoteChainSelector} counts ${r.total} lane(s), ${r.counted} proved`,
              )
              .join(
                '; ',
              )} (RateLimitBindingIncomplete): prove the remaining lanes, or cancel; a total below the lanes proved is the owner's to repair (acceptProved)`,
            { context: { incomplete } },
          )
        for (const r of repaired)
          chain.logger.warn(
            `${this.name}: the owner's repair raises the lane total of the record for ${r.remoteChainSelector} from ${r.total} to ${r.counted} (LaneTotalRepaired)`,
          )
        const given = step.stranded ?? []
        // sealed for the proposal re-check: the list the review compares with (review S8d minor 3)
        expected['finish.strandedLanes'] = [...new Set(given.map(laneId))].sort()
        if (stranded > 0 && !step.confirmFailClosed)
          throw new CCTParamsInvalidError(
            this.name,
            'step.strandedLanes',
            `the session stranded ${stranded} lane(s) (forced): binding makes them fail every transfer at once, before any cutover (InvalidRateLimitPolicyDecimals); list exactly them in strandedLanes with confirmFailClosed: true, or cancel and move them inline first`,
          )
        const recordMetas = selectors.map((sel) => w(recordOf(sel)))
        // b2: above the 48 records one transaction holds (a fenced group), pages of records, each
        // with the Policy first; the last page binds the target (the program skips records bound
        // in this session already)
        const items =
          paged && recordMetas.length > MAX_ATOMIC_POOL_GROUP_CHAINS
            ? await fittedItems(
                this.name,
                chain,
                parsed,
                recordMetas,
                (chunk) => ix([...(policy ? [w(policy)] : []), ...chunk]),
                {
                  signerRoles: roles,
                  describe: (m) => `the record ${m.pubkey.toBase58()}`,
                  admits: (chunk) => chunk.length <= SYNC_PAGE_RECORDS,
                },
              )
            : await one([...(policy ? [w(policy)] : []), ...recordMetas])
        return {
          group: ref.group,
          items,
          // b2: pages do not fit one simulated transaction together: each is judged on its own
          ...(items.length > 1 && { judgeEach: true }),
          // binding is a make-fail write for the stranded lanes only (A22/A23)
          judge: {
            failsClosedSeverity: stranded > 0 ? 'warning' : 'error',
            laneCheck: 'failsClosed',
          },
          expected,
          extra,
          review: (judgement) => {
            if (!judgement) return undefined
            const failing = judgement.failingClosed.map(laneId).sort()
            const listed = [...new Set(given.map(laneId))].sort()
            if (
              stranded > 0 &&
              (failing.length !== listed.length || failing.some((id, i) => id !== listed[i]))
            )
              throw new CCTParamsInvalidError(
                this.name,
                'step.strandedLanes',
                `binding makes these lanes fail closed: ${failing.join(', ') || 'none'}; list exactly them in strandedLanes (given: ${listed.join(', ') || 'none'})`,
              )
            return {
              failsClosed: judgement.failingClosed.map((f) => ({
                tokenAddress: f.tokenAddress,
                remoteChainSelector: f.remoteChainSelector,
              })),
            }
          },
        }
      }
    }
  }

  /** The target and step a proposal runs. */
  protected fromInstructions(
    ref: ParsedPoolGroupRef,
    instructions: readonly TransactionInstruction[],
    guardOptions: PoolGroupGuardOptions,
    sealed: Readonly<Record<string, unknown>>,
  ): ParsedBinding {
    const decoded = decodeOne(this.name, instructions, ['setRateLimitDecimals'], false)
    const first = decoded[0]!
    const policyRaw = bigField(field(first.data, 'params', 'policyId'))
    const raw = field(first.data, 'params', 'step')
    const variant = raw && typeof raw === 'object' ? Object.keys(raw)[0] : undefined
    const inner = (k: string) => field(raw, variant ?? '', k)
    let step: ParsedStep
    switch (variant) {
      case 'begin':
        step = {
          kind: 'begin',
          decimals: Number(inner('decimals')),
          force: inner('force') === true,
        }
        break
      case 'prove':
        step = {
          kind: 'prove',
          selector: bigField(inner('remoteChainSelector')) ?? 0n,
          lanes: {
            v2s: decoded.flatMap(({ ix }) =>
              ix.keys
                .slice(5)
                .filter((_, i) => i % 2 === 1)
                .map((k) => k.pubkey),
            ),
          },
        }
        break
      case 'finish':
        step = {
          kind: 'finish',
          acceptProved: inner('acceptProved') === true,
          confirmFailClosed: true,
          stranded: sealedLaneKeys(sealed['finish.strandedLanes']),
        }
        break
      default:
        step = { kind: 'cancel' }
    }
    return {
      ...proposalBase(ref, first.ix.keys[1]!.pubkey, guardOptions),
      policyId: policyRaw === undefined ? null : Number(policyRaw),
      step,
      perTransaction: PROVE_LANES_PER_TRANSACTION,
    }
  }
}

/** The binding op, by name: the snapshot check runs its re-check. @internal */
export const POOL_GROUP_BINDING_OPERATIONS = {
  setPoolGroupRateLimitDecimals: new SetPoolGroupRateLimitDecimals(),
} as const
