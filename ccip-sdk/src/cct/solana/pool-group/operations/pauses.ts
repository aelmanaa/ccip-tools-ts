/**
 * Pool-group pauses (S4): `set_group_pause`, `set_group_chain_pause`, `set_lane_pause`. Program of
 * record: chainlink-ccip-solana 61671e4, `burnmint-token-pool/src/instructions/groups/pause.rs`.
 *
 * A pause is the emergency action: it is simulated but never judged, so it never needs
 * `getProgramAccounts` and never refuses on what is wrong with the lanes it stops (as on EVM). A
 * write that clears a flag makes lanes live, so it runs the shared write guard, whose make-live
 * check runs the lane check on every lane it makes live as the write leaves it. An omitted direction
 * keeps its current flag, which the snapshot records, so a stale proposal never lifts a pause set by
 * someone else meanwhile without the snapshot check reporting it.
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
import { parsePublicKey } from '../../validate.ts'
import {
  type GroupChainPolicyAccount,
  GROUP_CHAIN_POLICY_FIXED_LEN,
  poolGroupPdas,
} from '../accounts.ts'
import { toBigInt } from '../decode.ts'
import { flagWriterMetas, foldGroupSync } from '../fence.ts'
import { isUnread } from '../lane.ts'
import { readPoolState } from '../multi-token-pool-lane.ts'
import { createPoolGroupProgram } from '../program.ts'
import { type GroupRoleFacts, type PoolGroupGate, requireGate } from '../roles.ts'
import type { PoolGroupLaneKey } from '../types.ts'
import {
  type PoolGroupWritePlan,
  type StagedPoolGroupWrite,
  PoolGroupWriteOperation,
} from '../write-operation.ts'
import type {
  PoolGroupGuardOptions,
  SetPoolGroupChainPauseParams,
  SetPoolGroupLanePauseParams,
  SetPoolGroupPauseParams,
} from '../write-types.ts'
import { type ParsedPoolGroupRef, decodeOwned, readPoolGroup, validateSelector } from './common.ts'
import { readFenceOf } from './group-sync.ts'
import { readPoolGroupLaneStates } from './lane.ts'
import { reopenedAdmissionsByLane, requireAdmissionAcknowledged } from './members-common.ts'
import {
  type ParsedGroupWrite,
  bigField,
  chainRecordMetas,
  decodeOne,
  eventAccounts,
  field,
  laneItems,
  parseGroupWrite,
  parseLaneKeys,
  proposalBase,
  sealLanes,
  setLanePauseInstruction,
  signerRole,
  unsealLanes,
} from './write-common.ts'

/** A pause direction pair: outbound, inbound. */
type Flags = readonly [boolean, boolean]

/**
 * `Group::can_set_pause`: setting a flag needs the owner or `PAUSER_ROLE`, clearing one the owner
 * or `UNPAUSER_ROLE`; an unchanged flag needs neither.
 * @throws {@link CCTParamsInvalidError} (param `authority`) otherwise
 * @internal
 */
export function requirePauseGate(
  operation: string,
  group: GroupRoleFacts,
  authority: PublicKey,
  current: readonly boolean[],
  requested: readonly boolean[],
  ix: string,
): void {
  requireGate(operation, group, authority, { kind: 'pause', current, requested }, ix)
}

/** `Group::holds_pause_role`: the owner, `PAUSER_ROLE` or `UNPAUSER_ROLE`. */
const ANY_PAUSE_ROLE: PoolGroupGate = {
  kind: 'either',
  gates: [
    { kind: 'pause', current: [false], requested: [true] },
    { kind: 'pause', current: [true], requested: [false] },
  ],
}

/**
 * The instruction writes both direction flags, so an omitted direction is merged from chain state
 * when the transaction is built. A Squads proposal, or a transaction on durable nonces, executes
 * later and could rewrite a flag someone set meanwhile: both directions must be given explicitly
 * there (the program cannot keep a flag it is not told; the snapshot check reports a moved flag
 * before execution). S4 review M3, N1.
 * @throws {@link CCTParamsInvalidError} (param of the omitted direction) under `squads-v4` or with
 *   `durableNonces`
 */
function requireBothWhenDeferred(
  operation: string,
  params: { budget?: { executor?: string }; durableNonces?: unknown },
  outbound: boolean | undefined,
  inbound: boolean | undefined,
): void {
  const deferred = params.budget?.executor === 'squads-v4' || params.durableNonces !== undefined
  if (!deferred || (outbound !== undefined && inbound !== undefined)) return
  throw new CCTParamsInvalidError(
    operation,
    outbound === undefined ? 'pausedOutbound' : 'pausedInbound',
    'the instruction writes both directions, and a Squads proposal or a durable-nonce transaction executes later: give both pausedOutbound and pausedInbound, so it never rewrites a flag set after it was built (run checkMultiTokenPoolSnapshot before executing)',
  )
}

/** Whether a write clears any flag (so it may make lanes live and is judged). */
const clears = (current: readonly boolean[], requested: readonly boolean[]) =>
  current.some((c, i) => c && !requested[i])

/**
 * The judge of a pause write: a pure pause is never judged (an emergency stop must never wait on
 * lane listings or remote reads); clearing a flag runs the guard and its make-live check.
 */
const pauseJudge = (current: readonly boolean[], requested: readonly boolean[]) =>
  clears(current, requested) ? ({ failsClosedSeverity: 'error' } as const) : null

/** Parses an optional pause flag. */
function optionalFlag(operation: string, param: string, value: unknown): boolean | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'boolean')
    throw new CCTParamsInvalidError(operation, param, 'must be a boolean')
  return value
}

/** A proposal's chain selector (`params.remoteChainSelector`). */
const selectorOf = (data: unknown) => bigField(field(data, 'params', 'remoteChainSelector')) ?? 0n

/** A proposal's flag (`params.<name>`), as a boolean. */
const flagOf = (data: unknown, name: string) => field(data, 'params', name) === true

/** What a lift's admission gate reads of each chain record: mode, driven pause and bitmap. */
const admissionOf = (
  records: readonly { selector: bigint; record: GroupChainPolicyAccount; data: Buffer }[],
) =>
  records.map(({ selector, record, data }) => [
    selector,
    Object.keys(record.laneMode)[0],
    record.drivenLanesPaused,
    data.subarray(GROUP_CHAIN_POLICY_FIXED_LEN).toString('hex'),
  ])

// ─── the group pause ─────────────────────────────────────────────────────────────────────────

type ParsedGroupPause = ParsedGroupWrite & { paused: boolean; acknowledged: PoolGroupLaneKey[] }

/** Sets or clears the pool group pause (every chain record's `group_paused`). */
export class SetPoolGroupPause extends PoolGroupWriteOperation<
  SetPoolGroupPauseParams,
  ParsedGroupPause
> {
  readonly name = 'setPoolGroupPause'
  /** Identical encoding on 2g and 2h: allowed on both (back-compat B). */
  protected override readonly writesTo2g = true
  protected override readonly pauseGated = true

  /** @throws {@link CCTParamsInvalidError} if a param is invalid */
  protected override prepare(
    params: SolanaGenerateParams<SetPoolGroupPauseParams>,
  ): ParsedGroupPause {
    const paused = optionalFlag(this.name, 'paused', params.paused)
    if (paused === undefined)
      throw new CCTParamsInvalidError(this.name, 'paused', 'must be a boolean')
    return {
      ...parseGroupWrite(this.name, params),
      paused,
      acknowledged: parseLaneKeys(
        this.name,
        'acknowledgeLiveAdmission',
        params.acknowledgeLiveAdmission,
      ),
    }
  }

  /**
   * `set_group_pause` with every chain record (writable). Nothing is built when the group and every
   * record already hold the flag.
   * @throws {@link CCTParamsInvalidError} if `authority` may not move the flag, or a lane it makes
   *   live fails the lane check
   */
  protected async plan(
    chain: SolanaChain,
    parsed: StagedPoolGroupWrite<ParsedGroupPause>,
  ): Promise<PoolGroupWritePlan<object>> {
    const { ref, authority, paused } = parsed
    // one read: the chain list and the record flags come from the same slot (S4 review m7); a
    // record of a chain the group lists is at its PDA
    const { group: listed } = await readPoolGroup(this.name, chain, ref)
    const guess = chainRecordMetas(ref.program, ref.group, listed.chainSelectors)
    const { group, extras: read } = await readPoolGroup(
      this.name,
      chain,
      ref,
      guess.map((m) => m.pubkey),
    )
    const metas = chainRecordMetas(ref.program, ref.group, group.chainSelectors)
    if (metas.some((m, i) => !guess[i]?.pubkey.equals(m.pubkey)) || metas.length !== guess.length)
      throw new CCTStateChangedError(
        this.name,
        'the pool group chain list moved while it was read: run it again',
      )
    // 2i b2: a fenced group's pause lives in its GroupSync (records no longer mirror it): fold it
    const sync = await readFenceOf(this.name, chain, ref, group)
    const records = read.map((info, i) => {
      if (!info)
        throw new CCTParamsInvalidError(
          this.name,
          'poolGroupAddress',
          `the pool group lists chain ${toBigInt(group.chainSelectors[i]!)} but has no record for it`,
        )
      const record = decodeOwned('groupChainPolicy', info, metas[i]!.pubkey, ref.program)
      return {
        selector: toBigInt(group.chainSelectors[i]!),
        record: sync && record.fenced ? foldGroupSync(record, sync) : record,
        data: info.data,
      }
    })
    const recordFlags = records.map((r) => r.record.groupPaused)
    // the program's constraint (holds_pause_role) and can_set_pause (review S7 m2)
    requireGate(
      this.name,
      group,
      authority,
      {
        kind: 'both',
        gates: [ANY_PAUSE_ROLE, { kind: 'pause', current: [group.paused], requested: [paused] }],
      },
      'set_group_pause',
    )
    const expected = {
      'group.paused': group.paused,
      'group.chainSelectors': group.chainSelectors.map(toBigInt),
      'groupChains.groupPaused': recordFlags,
      // the admission a lift re-opens reads these (S5 review M3)
      'groupChains.admission': admissionOf(records),
      ...sealLanes('acknowledgeLiveAdmission', parsed.acknowledged),
    }
    if (group.paused === paused && recordFlags.every((f) => f === paused))
      return { group: ref.group, items: [], judge: null, expected, extra: {} }
    const { all: reopened, laneless } = paused
      ? { all: [], laneless: [] }
      : await reopenedAdmissionsByLane(
          this.name,
          chain,
          ref,
          records.map((r) => ({ ...r, after: { ...r.record, groupPaused: false } })),
        )
    // decision 40-4 (as 77d5d2d5 for setPoolGroupChainLanes): a lift changes no admission; the
    // lanes that exist go live under the guard's live check, so only a member without a lane (which
    // anyone could materialize live after the lift) needs the acknowledgement
    requireAdmissionAcknowledged(this.name, laneless, parsed.acknowledged)
    // b2 W1: a fenced group's pause is one write to its GroupSync, at any chain count
    const ix = await createPoolGroupProgram(chain, ref.program, parsed.payer)
      .methods.setGroupPause({ paused })
      .accountsStrict({ group: ref.group, authority, ...eventAccounts(ref.program) })
      .remainingAccounts(flagWriterMetas(!!sync, ref.program, ref.group, metas))
      .instruction()
    const current = [group.paused, ...recordFlags]
    return {
      group: ref.group,
      items: [
        {
          tokenAddresses: [],
          instructions: [ix],
          signerRoles: { [authority.toBase58()]: signerRole(group.owner, authority) },
        },
      ],
      judge: pauseJudge(
        current,
        current.map(() => paused),
      ),
      expected,
      goingLive: reopened,
      extra: {},
    }
  }

  /** The flag a proposal sets, with the admissions the caller acknowledged. */
  protected fromInstructions(
    ref: ParsedPoolGroupRef,
    instructions: readonly TransactionInstruction[],
    guardOptions: PoolGroupGuardOptions,
    sealed: Readonly<Record<string, unknown>>,
  ): ParsedGroupPause {
    const [one] = decodeOne(this.name, instructions, ['setGroupPause'])
    return {
      ...proposalBase(ref, one!.ix.keys[1]!.pubkey, guardOptions),
      paused: flagOf(one!.data, 'paused'),
      acknowledged: unsealLanes(sealed, 'acknowledgeLiveAdmission'),
    }
  }
}

// ─── a chain record's pause ──────────────────────────────────────────────────────────────────

type ParsedChainPause = ParsedGroupWrite & {
  selector: bigint
  pausedOutbound?: boolean
  pausedInbound?: boolean
  acknowledged: PoolGroupLaneKey[]
}

/** Sets one or both direction flags of a chain record; an omitted direction keeps its flag. */
export class SetPoolGroupChainPause extends PoolGroupWriteOperation<
  SetPoolGroupChainPauseParams,
  ParsedChainPause
> {
  readonly name = 'setPoolGroupChainPause'
  /** Identical encoding on 2g and 2h: allowed on both (back-compat B). */
  protected override readonly writesTo2g = true
  protected override readonly pauseGated = true

  /** @throws {@link CCTParamsInvalidError} if a param is invalid or no direction is given */
  protected override prepare(
    params: SolanaGenerateParams<SetPoolGroupChainPauseParams>,
  ): ParsedChainPause {
    const pausedOutbound = optionalFlag(this.name, 'pausedOutbound', params.pausedOutbound)
    const pausedInbound = optionalFlag(this.name, 'pausedInbound', params.pausedInbound)
    if (pausedOutbound === undefined && pausedInbound === undefined)
      throw new CCTParamsInvalidError(
        this.name,
        'pausedOutbound',
        'give pausedOutbound, pausedInbound or both',
      )
    requireBothWhenDeferred(this.name, params, pausedOutbound, pausedInbound)
    return {
      ...parseGroupWrite(this.name, params),
      selector: validateSelector(this.name, 'remoteChainSelector', params.remoteChainSelector),
      ...(pausedOutbound !== undefined && { pausedOutbound }),
      ...(pausedInbound !== undefined && { pausedInbound }),
      acknowledged: parseLaneKeys(
        this.name,
        'acknowledgeLiveAdmission',
        params.acknowledgeLiveAdmission,
      ),
    }
  }

  /**
   * `set_group_chain_pause` with both flags (an omitted one merged from the record). Nothing is
   * built when the record already holds them.
   * @throws {@link CCTParamsInvalidError} if the chain record does not exist, `authority` may not
   *   move a flag, or a lane it makes live fails the lane check
   */
  protected async plan(
    chain: SolanaChain,
    parsed: StagedPoolGroupWrite<ParsedChainPause>,
  ): Promise<PoolGroupWritePlan<object>> {
    const { ref, authority, selector } = parsed
    const address = poolGroupPdas.groupChain(ref.program, ref.group, selector)
    const { group, extras } = await readPoolGroup(this.name, chain, ref, [address])
    if (!extras[0])
      throw new CCTParamsInvalidError(
        this.name,
        'remoteChainSelector',
        `the pool group has no chain record for ${selector}: add it with addPoolGroupChain`,
      )
    const record = decodeOwned('groupChainPolicy', extras[0], address, ref.program)
    const current: Flags = [record.pausedOutbound, record.pausedInbound]
    const requested: Flags = [
      parsed.pausedOutbound ?? record.pausedOutbound,
      parsed.pausedInbound ?? record.pausedInbound,
    ]
    requirePauseGate(this.name, group, authority, current, requested, 'set_group_chain_pause')
    const expected = {
      [`groupChain.${selector}.pausedOutbound`]: record.pausedOutbound,
      [`groupChain.${selector}.pausedInbound`]: record.pausedInbound,
      [`groupChain.${selector}.admission`]: admissionOf([
        { selector, record, data: extras[0].data },
      ]),
      ...sealLanes('acknowledgeLiveAdmission', parsed.acknowledged),
    }
    if (current[0] === requested[0] && current[1] === requested[1])
      return { group: ref.group, items: [], judge: null, expected, extra: {} }
    const { all: reopened, laneless } = await reopenedAdmissionsByLane(this.name, chain, ref, [
      {
        selector,
        record,
        data: extras[0].data,
        after: { ...record, pausedOutbound: requested[0], pausedInbound: requested[1] },
      },
    ])
    // review R3-6 (as decision 40-4 for setPoolGroupPause): `set_group_chain_pause` writes only the
    // two direction flags, never `lane_mode` or the subset, so a lift admits nobody new; the lanes
    // that exist go live under the guard's live check, and only a member without a lane (which
    // anyone could materialize live after the lift) needs the acknowledgement
    requireAdmissionAcknowledged(this.name, laneless, parsed.acknowledged)
    const ix = await createPoolGroupProgram(chain, ref.program, parsed.payer)
      .methods.setGroupChainPause({
        remoteChainSelector: new BN(selector.toString()),
        pausedOutbound: requested[0],
        pausedInbound: requested[1],
      })
      .accountsStrict({
        group: ref.group,
        groupChainPolicy: address,
        authority,
        ...eventAccounts(ref.program),
      })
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
      judge: pauseJudge(current, requested),
      expected,
      goingLive: reopened,
      extra: {},
    }
  }

  /** The exact flags a proposal writes, with the admissions the caller acknowledged. */
  protected fromInstructions(
    ref: ParsedPoolGroupRef,
    instructions: readonly TransactionInstruction[],
    guardOptions: PoolGroupGuardOptions,
    sealed: Readonly<Record<string, unknown>>,
  ): ParsedChainPause {
    const [one] = decodeOne(this.name, instructions, ['setGroupChainPause'])
    return {
      ...proposalBase(ref, one!.ix.keys[2]!.pubkey, guardOptions),
      selector: selectorOf(one!.data),
      pausedOutbound: flagOf(one!.data, 'pausedOutbound'),
      pausedInbound: flagOf(one!.data, 'pausedInbound'),
      acknowledged: unsealLanes(sealed, 'acknowledgeLiveAdmission'),
    }
  }
}

// ─── a mint's lane pauses ────────────────────────────────────────────────────────────────────

type ParsedLanePause = ParsedGroupWrite & {
  mint: PublicKey
  /** The lanes, by chain (or, from a proposal, by their `ChainConfigV2` accounts). */
  lanes: { selectors: bigint[] } | { v2s: PublicKey[] }
  pausedOutbound?: boolean
  pausedInbound?: boolean
}

/** The chains of lane `ChainConfigV2` accounts a proposal names (owner-checked). */
async function selectorsOfV2s(
  chain: SolanaChain,
  program: PublicKey,
  mint: PublicKey,
  v2s: readonly PublicKey[],
): Promise<bigint[]> {
  const infos = await getMultipleAccountsInfoPaged(chain.connection, [...v2s])
  return v2s.map((address, i) => {
    const info = infos[i]
    if (!info)
      throw new CCTParamsInvalidError(
        'setPoolGroupLanePause',
        'transactions',
        `no ChainConfigV2 at ${address.toBase58()}`,
      )
    const v2 = decodeOwned('chainConfigV2', info, address, program)
    if (!v2.mint.equals(mint))
      throw new CCTParamsInvalidError(
        'setPoolGroupLanePause',
        'transactions',
        `${address.toBase58()} is a lane of ${v2.mint.toBase58()}, not ${mint.toBase58()}`,
      )
    return toBigInt(v2.remoteChainSelector)
  })
}

/** Sets a mint's lane pause flags on some chains; omitted directions keep each lane's flag. */
export class SetPoolGroupLanePause extends PoolGroupWriteOperation<
  SetPoolGroupLanePauseParams,
  ParsedLanePause
> {
  readonly name = 'setPoolGroupLanePause'
  /** Identical encoding on 2g and 2h: allowed on both (back-compat B). */
  protected override readonly writesTo2g = true
  protected override readonly pauseGated = true

  /** @throws {@link CCTParamsInvalidError} if a param is invalid or no direction is given */
  protected override prepare(
    params: SolanaGenerateParams<SetPoolGroupLanePauseParams>,
  ): ParsedLanePause {
    const pausedOutbound = optionalFlag(this.name, 'pausedOutbound', params.pausedOutbound)
    const pausedInbound = optionalFlag(this.name, 'pausedInbound', params.pausedInbound)
    if (pausedOutbound === undefined && pausedInbound === undefined)
      throw new CCTParamsInvalidError(
        this.name,
        'pausedOutbound',
        'give pausedOutbound, pausedInbound or both',
      )
    if (!Array.isArray(params.remoteChainSelectors) || !params.remoteChainSelectors.length)
      throw new CCTParamsInvalidError(
        this.name,
        'remoteChainSelectors',
        'must be a non-empty array',
      )
    requireBothWhenDeferred(this.name, params, pausedOutbound, pausedInbound)
    const selectors = params.remoteChainSelectors.map((c, i) =>
      validateSelector(this.name, `remoteChainSelectors[${i}]`, c),
    )
    if (new Set(selectors).size !== selectors.length)
      throw new CCTParamsInvalidError(
        this.name,
        'remoteChainSelectors',
        'must list each chain once',
      )
    return {
      ...parseGroupWrite(this.name, params),
      mint: parsePublicKey(this.name, 'tokenAddress', params.tokenAddress),
      lanes: { selectors },
      ...(pausedOutbound !== undefined && { pausedOutbound }),
      ...(pausedInbound !== undefined && { pausedInbound }),
    }
  }

  /** `set_lane_pause` names the mint's pool `State` first, the pool group second. */
  protected override proposalGroup(ix: TransactionInstruction): PublicKey | undefined {
    return ix.keys[1]?.pubkey
  }

  /**
   * `set_lane_pause`, one instruction per distinct (outbound, inbound) pair after the merge, each
   * with as many lanes as fit. Lanes that already hold their flags are left out.
   * @throws {@link CCTParamsInvalidError} if a lane is missing or not linked to the pool group,
   *   `authority` may not move a flag (the owner or `PAUSER_ROLE` sets, the owner or
   *   `UNPAUSER_ROLE` clears; the lanes' pool owner no longer does), or a lane it makes live
   *   fails the lane check
   */
  protected async plan(
    chain: SolanaChain,
    parsed: StagedPoolGroupWrite<ParsedLanePause>,
  ): Promise<PoolGroupWritePlan<object>> {
    const { ref, authority, mint } = parsed
    const selectors =
      'selectors' in parsed.lanes
        ? parsed.lanes.selectors
        : await selectorsOfV2s(chain, ref.program, mint, parsed.lanes.v2s)
    // the mint's pool State must exist (the instruction's first account); its owner signs nothing
    const [{ group }, , states] = await Promise.all([
      readPoolGroup(this.name, chain, ref),
      readPoolState(this.name, chain, ref.program, mint),
      readPoolGroupLaneStates(
        chain,
        ref.program,
        selectors.map((selector) => ({ mint, selector })),
      ),
    ])
    // `holds_pause_role` signs at all; the token owner no longer does (2g, pause.rs)
    requireGate(this.name, group, authority, ANY_PAUSE_ROLE, 'set_lane_pause')
    const byFlags = new Map<string, { flags: Flags; selectors: bigint[] }>()
    const current: Record<string, Flags> = {}
    const cleared: boolean[] = []
    selectors.forEach((selector, i) => {
      const state = states[i]
      const ext = state && !isUnread(state) ? state.ext : undefined
      if (!ext?.poolGroupAddress || ext.poolGroupAddress !== ref.group.toBase58())
        throw new CCTParamsInvalidError(
          this.name,
          `remoteChainSelectors[${i}]`,
          `the lane of ${mint.toBase58()} toward ${selector} is not linked to the pool group ${ref.group.toBase58()}${state && isUnread(state) ? ` (${state.reason})` : ''} (LaneNotLinkedToGroup)`,
        )
      const was: Flags = [ext.pausedOutbound, ext.pausedInbound]
      const next: Flags = [parsed.pausedOutbound ?? was[0], parsed.pausedInbound ?? was[1]]
      current[String(selector)] = was
      requirePauseGate(this.name, group, authority, was, next, 'set_lane_pause')
      if (was[0] === next[0] && was[1] === next[1]) return
      cleared.push(clears(was, next))
      const key = next.join()
      byFlags.set(key, {
        flags: next,
        selectors: [...(byFlags.get(key)?.selectors ?? []), selector],
      })
    })
    const expected = { [`lanes.${mint.toBase58()}.paused`]: current }
    if (!byFlags.size) return { group: ref.group, items: [], judge: null, expected, extra: {} }
    const program = createPoolGroupProgram(chain, ref.program, parsed.payer)
    const items = []
    for (const { flags, selectors: chunk } of byFlags.values()) {
      const lanes = chunk.map((selector) => ({
        mint,
        metas: [
          {
            pubkey: deriveTokenPoolChainConfigV2Pda(ref.program, selector, mint),
            isSigner: false,
            isWritable: true,
          } satisfies AccountMeta,
        ],
      }))
      items.push(
        ...(await laneItems(
          this.name,
          chain,
          parsed,
          lanes,
          (metas) => setLanePauseInstruction(program, ref, mint, authority, flags, metas),
          {
            [authority.toBase58()]: signerRole(group.owner, authority),
          },
        )),
      )
    }
    return {
      group: ref.group,
      items,
      judge: cleared.some(Boolean) ? { failsClosedSeverity: 'error' } : null,
      judgeEach: true,
      // a pure pause is not judged, but it changes these lanes (live P2 O-S2)
      affectedLanes: [...byFlags.values()].flatMap(({ selectors }) =>
        selectors.map((remoteChainSelector) => ({
          tokenAddress: mint.toBase58(),
          remoteChainSelector,
        })),
      ),
      expected,
      extra: {},
    }
  }

  /** The exact flags and lanes a proposal writes (one instruction per flag pair). */
  protected fromInstructions(
    ref: ParsedPoolGroupRef,
    instructions: readonly TransactionInstruction[],
    guardOptions: PoolGroupGuardOptions,
  ): ParsedLanePause {
    const decoded = decodeOne(this.name, instructions, ['setLanePause'], false)
    const first = decoded[0]!
    const mint = field(first.data, 'params', 'mint')
    if (!(mint instanceof PublicKey))
      throw new CCTParamsInvalidError(this.name, 'transactions', 'the instruction has no mint')
    const pairs = new Set(
      decoded.map((d) => `${flagOf(d.data, 'pausedOutbound')},${flagOf(d.data, 'pausedInbound')}`),
    )
    if (pairs.size !== 1)
      throw new CCTParamsInvalidError(
        this.name,
        'transactions',
        'the proposal sets lanes to different flags: check each transaction as its own proposal',
      )
    return {
      ...proposalBase(ref, first.ix.keys[2]!.pubkey, guardOptions),
      mint,
      // after the 6 fixed accounts: each lane's ChainConfigV2
      lanes: { v2s: decoded.flatMap((d) => d.ix.keys.slice(6).map((k) => k.pubkey)) },
      pausedOutbound: flagOf(first.data, 'pausedOutbound'),
      pausedInbound: flagOf(first.data, 'pausedInbound'),
    }
  }
}

/** The pause ops, by name: the snapshot check runs their re-checks. @internal */
export const POOL_GROUP_PAUSE_OPERATIONS = {
  setPoolGroupPause: new SetPoolGroupPause(),
  setPoolGroupChainPause: new SetPoolGroupChainPause(),
  setPoolGroupLanePause: new SetPoolGroupLanePause(),
} as const
