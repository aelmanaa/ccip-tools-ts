/**
 * The token pause (2h G9, S8 §2.4, §3.5; S9 §2.6): `set_token_pause`, a token-wide pause per
 * direction of mints in a pool group, kept in the 64-byte group slot of each mint's pool `State`
 * (`StateGroupTail`, chainlink-ccip-solana-2h 7b2843b `base-token-pool/src/groups.rs:2390-2406`,
 * `burnmint-token-pool/src/instructions/groups/pause.rs:280-387`). Since 2h group 3 the slot also
 * holds the mint's bound membership: a mint bound in another group is refused
 * (`MintIsMemberOfOtherGroup`), and a slot whose mint left another group is taken only with the
 * token owner's signature and that group cut over, whose `Group` is the mint's proof account (N2).
 * A new slot costs 64 bytes of rent, paid by `authority`.
 *
 * The `State` has one slot. A group creates it, or takes it from another group, only with a proof
 * of relationship per mint: its `GroupMember` in this group, else one of its `ChainConfigV2`s linked
 * to this group, else the token owner's signature (a pause before join). Taking a slot another group
 * holds with a direction paused needs the token owner's signature
 * (`TokenPauseHeldByOtherGroup`). Transfers check it between the group pause and the chain record
 * pause, on a linked lane of the slot's group only; `get_fee` ignores it.
 *
 * As the other pause ops: a pure pause is not judged (an emergency stop never waits on lane reads);
 * clearing a direction makes lanes live, so it runs the guard and its make-live check on every
 * linked lane of the mints in this group. No `getProgramAccounts`: a mint's lanes are its
 * `ChainConfigV2` PDAs on the chains the group lists.
 *
 * @packageDocumentation
 */

import type { Buffer } from 'buffer'

import {
  type AccountInfo,
  type TransactionInstruction,
  PublicKey,
  SystemProgram,
} from '@solana/web3.js'

import type { SolanaChain } from '../../../../solana/index.ts'
import { deriveTokenPoolChainConfigV2Pda } from '../../../../solana/token-pool.ts'
import { getMultipleAccountsInfoPaged } from '../../../../solana/utils.ts'
import { CCTDataDecodeError, CCTParamsInvalidError } from '../../../errors.ts'
import type { MultiTokenPoolLaneFinding } from '../../../multi-token-pool.ts'
import type { SolanaGenerateParams } from '../../operation.ts'
import { deriveTokenPoolConfigPda } from '../../programs/token-pool.ts'
import { SolanaQuery } from '../../query.ts'
import { parsePublicKey } from '../../validate.ts'
import {
  POOL_GROUP_MEMBER_DISCRIMINATOR,
  decodePoolGroupChainConfigV2,
  decodePoolGroupMember,
  poolGroupPdas,
  poolStateAllowListLen,
  readStateGroupTail,
  stateTailPause,
} from '../accounts.ts'
import { decodeParity, toBigInt } from '../decode.ts'
import { isUnread } from '../lane.ts'
import type { PoolGroupLaneRequest } from '../operations/lane.ts'
import type { PoolGroupPackItem } from '../packer.ts'
import { type PoolGroupProgramStage, createPoolGroupProgram, stageAtLeast } from '../program.ts'
import { poolState } from '../remote-lane.ts'
import { isParityGroup, requireGate } from '../roles.ts'
import type {
  GetPoolGroupTokenPausePlanParams,
  GetPoolGroupTokenPausePlanResult,
  PoolGroupLaneKey,
  PoolGroupTokenPauseProposal,
} from '../types.ts'
import {
  type PoolGroupWritePlan,
  type StagedPoolGroupWrite,
  PoolGroupWriteOperation,
} from '../write-operation.ts'
import type {
  PoolGroupGuardOptions,
  SetPoolGroupTokenPauseParams,
  SetPoolGroupTokenPauseResult,
} from '../write-types.ts'
import {
  type ParsedPoolGroupRef,
  decodeOwned,
  parsePoolGroupRef,
  readPoolGroup,
  validateSelector,
} from './common.ts'
import { requirePauseGate } from './pauses.ts'
import {
  type ParsedGroupWrite,
  decodeOne,
  eventAccounts,
  field,
  fittedItems,
  mintsOfPoolStates,
  optionalSigner,
  parseGroupWrite,
  proposalBase,
  readPoolStates,
  signerRole,
} from './write-common.ts'

/** A pause direction pair: outbound, inbound. */
type Flags = readonly [boolean, boolean]

/** The IDL `PauseDirection` of one `set_token_pause` instruction. */
type Direction = 'outbound' | 'inbound' | 'both'

/** One `set_token_pause` instruction to build: the direction it writes and the value. */
type Write = { direction: Direction; paused: boolean }

type ParsedTokenPause = ParsedGroupWrite & {
  /** The mints, or (a proposal) their pool `State`s, resolved when planned. */
  tokens: { mints: PublicKey[] } | { states: PublicKey[] }
  pausedOutbound?: boolean
  pausedInbound?: boolean
  /** The co-signing token owners (one per transaction). */
  tokenOwners: PublicKey[]
}

/** Parses an optional pause flag. */
function optionalFlag(operation: string, param: string, value: unknown): boolean | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'boolean')
    throw new CCTParamsInvalidError(operation, param, 'must be a boolean')
  return value
}

/**
 * The instructions a request writes, in order: one `Both` when both directions are given the same
 * value, else one per given direction.
 * @internal
 */
export function tokenPauseWrites(outbound?: boolean, inbound?: boolean): Write[] {
  if (outbound !== undefined && outbound === inbound)
    return [{ direction: 'both', paused: outbound }]
  return [
    ...(outbound !== undefined ? [{ direction: 'outbound' as const, paused: outbound }] : []),
    ...(inbound !== undefined ? [{ direction: 'inbound' as const, paused: inbound }] : []),
  ]
}

/** `PauseDirection::apply`: the flags after setting `write`'s direction on `current`. @internal */
export function applyTokenPause(current: Flags, write: Write): Flags {
  switch (write.direction) {
    case 'outbound':
      return [write.paused, current[1]]
    case 'inbound':
      return [current[0], write.paused]
    case 'both':
      return [write.paused, write.paused]
  }
}

/** What one mint looks like to `set_token_pause`, read before the write. @internal */
export type MintFacts = {
  mint: PublicKey
  state: PublicKey
  /** The token owner (`State.config.owner`). */
  owner: PublicKey
  /**
   * The slot as stored: the group holding it, its flags, and the membership fields (the mint is a
   * bound member of that group, or left it); `null` when there is none.
   */
  held: { group: string; flags: Flags; member?: boolean; left?: boolean } | null
  /** When the slot names a group the mint left: whether that group has cut over (N2's proof). */
  leftCutOver?: boolean
  /** The proof of relationship with this group: the member, else a linked lane, else none. */
  proof: PublicKey | null
  /** The mint's lanes linked to this group (the make-live check's lanes). */
  lanes: PoolGroupLaneRequest[]
}

/** One mint of one instruction: its pair of remaining accounts and whether the owner co-signs. */
/**
 * Review 57 (2i-f round 3): the CU a mint's `set_token_pause` may need once an earlier direction's
 * write of it has landed beyond its simulation before it, for a later direction too large to be
 * simulated after the earlier one in one transaction: its `State` group slot was already written
 * (created or resized by the earlier write: one system transfer, the slot's 64 bytes, its event).
 * A bound, not a measure: only the compute limit (and its fee) grows with it. @internal
 */
export const TOKEN_PAUSE_AFTER_CU_PER_MINT = 10_000

type Entry = {
  mint: PublicKey
  state: PublicKey
  proof: PublicKey
  /** The token owner who co-signs for this mint, if one must. */
  cosigner?: PublicKey
}

/**
 * Plans each mint through the instructions in order, as the program applies them
 * (`TokenPauseCall::set`): the flags of the slot this group holds after each one, which mints each
 * instruction changes, and which need the token owner's signature. Nothing is built for a mint no
 * instruction changes.
 * @throws {@link CCTParamsInvalidError} if `authority` may not move a flag, a mint has no
 *   relationship with the group and no co-signing owner on 2h (`TokenPauseNoRelationship`; on 2i
 *   the PAUSER takes a free slot alone, P-G a3), or another
 *   group holds its slot with a pause in force and its owner does not co-sign
 *   (`TokenPauseHeldByOtherGroup`)
 * @internal
 */
export function planTokenPause(
  operation: string,
  group: Parameters<typeof requireGate>[1],
  groupAddress: PublicKey,
  authority: PublicKey,
  facts: readonly MintFacts[],
  writes: readonly Write[],
  tokenOwners: readonly PublicKey[],
  stage: PoolGroupProgramStage,
): { entries: Entry[][]; cleared: boolean; changed: MintFacts[] } {
  const entries: Entry[][] = writes.map(() => [])
  let cleared = false
  const changed: MintFacts[] = []
  facts.forEach((f, m) => {
    const param = `tokenAddresses[${m}]`
    let held = f.held
    writes.forEach((write, w) => {
      // G9 (Q13): once a mint is bound, only its group writes the slot (owner or not)
      if (held?.member && held.group !== groupAddress.toBase58())
        throw new CCTParamsInvalidError(
          operation,
          param,
          `${f.mint.toBase58()} is a bound member of the pool group ${held.group} (MintIsMemberOfOtherGroup): only its own group pauses it`,
        )
      const ours = held?.group === groupAddress.toBase58() ? held : null
      const flags: Flags = ours ? ours.flags : [false, false]
      const next = applyTokenPause(flags, write)
      // `can_set_pause` on this group's flags (a slot it does not hold reads as clear)
      requirePauseGate(operation, group, authority, flags, next, 'set_token_pause')
      let cosigner: PublicKey | undefined
      if (!ours) {
        // nothing to clear in a slot the group does not hold
        if (!next[0] && !next[1]) return
        const ownerSigns = tokenOwners.some((o) => o.equals(f.owner))
        // 2i P-G a3 (`slot_take_rule`): the PAUSER takes a free slot alone; 2h needed a
        // relationship (member or linked lane) or the owner's signature
        if (!ownerSigns && !f.proof && !stageAtLeast(stage, '2i'))
          throw new CCTParamsInvalidError(
            operation,
            param,
            `${f.mint.toBase58()} is neither a member of the pool group nor linked to it, so pausing it needs its token owner ${f.owner.toBase58()} to co-sign: pass tokenOwner (TokenPauseNoRelationship), or join or link it first`,
          )
        if (!ownerSigns && held && (held.flags[0] || held.flags[1]))
          throw new CCTParamsInvalidError(
            operation,
            param,
            `the pool group ${held.group} pauses ${f.mint.toBase58()} (outbound ${held.flags[0]}, inbound ${held.flags[1]}); taking its token pause would lift that pause, so its token owner ${f.owner.toBase58()} must co-sign: pass tokenOwner (TokenPauseHeldByOtherGroup)`,
          )
        if (ownerSigns) cosigner = f.owner
        // N2: the slot of a mint that left another group moves only with the owner and that
        // group cut over (rule 6 then stops its lanes there for good)
        if (held?.left && !(ownerSigns && f.leftCutOver))
          throw new CCTParamsInvalidError(
            operation,
            param,
            `${f.mint.toBase58()} left the pool group ${held.group}, whose slot still holds it (its lanes there stay stopped only while it does) (MintIsMemberOfOtherGroup): taking it needs ${[
              ...(ownerSigns
                ? []
                : [`its token owner ${f.owner.toBase58()} to co-sign (tokenOwner)`]),
              ...(f.leftCutOver
                ? []
                : [`${held.group} cut over first (setPoolGroupParityCutover)`]),
            ].join(' and ')}`,
          )
      } else if (flags[0] === next[0] && flags[1] === next[1]) return
      if (flags.some((c, i) => c && !next[i])) cleared = true
      entries[w]!.push({
        mint: f.mint,
        state: f.state,
        // a left slot's proof is the left group (N2); any account when the owner co-signs: the
        // group stands in for a missing proof
        proof: !ours && held?.left ? new PublicKey(held.group) : (f.proof ?? groupAddress),
        ...(cosigner && { cosigner }),
      })
      // Minor 2: the group's own slot keeps its membership fields; a taken slot has none
      held = ours ? { ...ours, flags: next } : { group: groupAddress.toBase58(), flags: next }
    })
    if (entries.some((list) => list.some((e) => e.mint.equals(f.mint)))) changed.push(f)
  })
  return { entries, cleared, changed }
}

/**
 * One mint's facts from its `State`, `GroupMember` and lane accounts, as read: the token owner, the
 * slot as stored, and the proof of relationship (its membership of this group, else a lane of its
 * linked to this group, else none).
 * @throws {@link CCTParamsInvalidError} if the mint has no pool `State` under the program
 * @throws {@link CCTDataDecodeError} if the `State` carries bytes no tail explains
 * @internal
 */
export function tokenPauseMintFacts(
  operation: string,
  ref: ParsedPoolGroupRef,
  mint: PublicKey,
  stateAddress: PublicKey,
  accounts: readonly (AccountInfo<Buffer> | null | undefined)[],
  selectors: readonly bigint[],
  m: number,
): MintFacts {
  const [stateInfo, memberInfo, ...laneInfos] = accounts
  const pool =
    stateInfo?.owner.equals(ref.program) &&
    poolState(stateAddress, stateInfo, `the pool State of ${mint.toBase58()}`)
  if (!stateInfo || !pool || isUnread(pool))
    throw new CCTParamsInvalidError(
      operation,
      `tokenAddresses[${m}]`,
      `${mint.toBase58()} has no pool State under ${ref.program.toBase58()}${pool && isUnread(pool) ? ` (${pool.reason})` : ''}`,
    )
  const tail = readStateGroupTail(stateInfo.data, poolStateAllowListLen(stateInfo.data))
  if (tail.layout === 'invalid')
    throw new CCTDataDecodeError(stateAddress.toBase58(), {
      context: {
        reason: `the pool State of ${mint.toBase58()} carries ${tail.extraBytes} bytes past its standard length that no tail explains, so set_token_pause refuses it (InvalidStateLayout): not fixable through the SDK, report it`,
      },
    })
  const group = ref.group.toBase58()
  const member =
    memberInfo?.owner.equals(ref.program) &&
    memberInfo.data.subarray(0, 8).equals(POOL_GROUP_MEMBER_DISCRIMINATOR)
      ? decodePoolGroupMember(memberInfo.data, mint.toBase58())
      : null
  const isMember = !!member && member.poolGroupAddress === group && member.mint === mint.toBase58()
  const lanes: PoolGroupLaneRequest[] = []
  let laneProof: PublicKey | null = null
  selectors.forEach((selector, i) => {
    const info = laneInfos[i]
    if (!info?.owner.equals(ref.program)) return
    const address = deriveTokenPoolChainConfigV2Pda(ref.program, selector, mint)
    let lane
    try {
      lane = decodePoolGroupChainConfigV2(info.data, address.toBase58())
    } catch {
      return // not a pool-groups lane: no proof, not this group's
    }
    if (lane.ext?.poolGroupAddress !== group) return
    laneProof ??= address
    lanes.push({ mint, selector, v2: info })
  })
  return {
    mint,
    state: stateAddress,
    owner: pool.state.owner,
    held: heldOf(tail),
    proof: isMember ? poolGroupPdas.groupMember(ref.program, mint) : laneProof,
    lanes,
  }
}

/** A slot as the pause planner reads it ({@link stateTailPause} plus the membership fields). */
function heldOf(tail: Parameters<typeof stateTailPause>[0]): MintFacts['held'] {
  const pause = stateTailPause(tail)
  if (!pause || tail.layout !== 'group64') return null
  return {
    group: pause.group,
    flags: [pause.outbound, pause.inbound],
    member: tail.member,
    left: tail.left,
  }
}

/** The IDL enum of a direction. */
const idlDirection = (d: Direction) =>
  d === 'outbound' ? { outbound: {} } : d === 'inbound' ? { inbound: {} } : { both: {} }

/** A decoded IDL direction, by its variant name. */
function directionOf(data: unknown): Direction {
  const d = field(data, 'params', 'direction')
  if (d && typeof d === 'object') {
    if ('outbound' in d) return 'outbound'
    if ('inbound' in d) return 'inbound'
  }
  return 'both'
}

/**
 * Sets or clears the token pause of mints in a pool group, per direction (`set_token_pause`); an
 * omitted direction is not written.
 */
export class SetPoolGroupTokenPause extends PoolGroupWriteOperation<
  SetPoolGroupTokenPauseParams,
  ParsedTokenPause,
  SetPoolGroupTokenPauseResult
> {
  readonly name = 'setPoolGroupTokenPause'

  /** @throws {@link CCTParamsInvalidError} if a param is invalid or no direction is given */
  protected override prepare(
    params: SolanaGenerateParams<SetPoolGroupTokenPauseParams>,
  ): ParsedTokenPause {
    const pausedOutbound = optionalFlag(this.name, 'pausedOutbound', params.pausedOutbound)
    const pausedInbound = optionalFlag(this.name, 'pausedInbound', params.pausedInbound)
    if (pausedOutbound === undefined && pausedInbound === undefined)
      throw new CCTParamsInvalidError(
        this.name,
        'pausedOutbound',
        'give pausedOutbound, pausedInbound or both',
      )
    if (!Array.isArray(params.tokenAddresses) || !params.tokenAddresses.length)
      throw new CCTParamsInvalidError(this.name, 'tokenAddresses', 'must be a non-empty array')
    const mints = params.tokenAddresses.map((t, i) =>
      parsePublicKey(this.name, `tokenAddresses[${i}]`, t),
    )
    if (new Set(mints.map((m) => m.toBase58())).size !== mints.length)
      throw new CCTParamsInvalidError(this.name, 'tokenAddresses', 'must list each mint once')
    return {
      ...parseGroupWrite(this.name, params),
      tokens: { mints },
      ...(pausedOutbound !== undefined && { pausedOutbound }),
      ...(pausedInbound !== undefined && { pausedInbound }),
      tokenOwners: (params.tokenOwner === undefined
        ? []
        : Array.isArray(params.tokenOwner)
          ? params.tokenOwner
          : [params.tokenOwner]
      ).map((o, i) =>
        parsePublicKey(
          this.name,
          Array.isArray(params.tokenOwner) ? `tokenOwner[${i}]` : 'tokenOwner',
          o,
        ),
      ),
    }
  }

  /**
   * One `set_token_pause` per direction written, each over as many mints as fit, the mints the
   * token owner co-signs for in their own instructions. Mints whose slot already holds the flags are
   * left out.
   * @throws {@link CCTParamsInvalidError} if a mint has no pool `State` under the program, the gate
   *   or a relationship check fails ({@link planTokenPause}), or a lane it makes live fails the lane
   *   check
   * @throws {@link CCTDataDecodeError} if a `State` carries bytes no tail explains
   *   (`InvalidStateLayout`: not fixable through the SDK)
   */
  protected async plan(
    chain: SolanaChain,
    parsed: StagedPoolGroupWrite<ParsedTokenPause>,
  ): Promise<PoolGroupWritePlan<SetPoolGroupTokenPauseResult>> {
    const { ref, authority } = parsed
    const mints =
      'mints' in parsed.tokens
        ? parsed.tokens.mints
        : await mintsOfPoolStates(this.name, chain, ref.program, parsed.tokens.states)
    const { group: listed } = await readPoolGroup(this.name, chain, ref)
    const selectors = listed.chainSelectors.map(toBigInt)
    // per mint: its State, its member PDA and its lane on each chain the group lists
    const stride = 2 + selectors.length
    const keys = mints.flatMap((mint) => [
      deriveTokenPoolConfigPda(ref.program, mint),
      poolGroupPdas.groupMember(ref.program, mint),
      ...selectors.map((s) => deriveTokenPoolChainConfigV2Pda(ref.program, s, mint)),
    ])
    const { group, extras } = await readPoolGroup(this.name, chain, ref, keys)
    // the program's `holds_pause_role` before any per-mint gate
    requireGate(
      this.name,
      group,
      authority,
      {
        kind: 'either',
        gates: [
          { kind: 'pause', current: [false], requested: [true] },
          { kind: 'pause', current: [true], requested: [false] },
        ],
      },
      'set_token_pause',
    )
    const facts = mints.map((mint, m) =>
      tokenPauseMintFacts(
        this.name,
        ref,
        mint,
        keys[m * stride]!,
        extras.slice(m * stride, (m + 1) * stride),
        selectors,
        m,
      ),
    )
    // N2: the groups the mints left (other than this one), and whether each has cut over
    const leftGroups = [
      ...new Set(
        facts.flatMap((f) =>
          f.held?.left && f.held.group !== ref.group.toBase58() ? [f.held.group] : [],
        ),
      ),
    ]
    const cutOver = new Map<string, boolean>()
    if (leftGroups.length) {
      const infos = await getMultipleAccountsInfoPaged(
        chain.connection,
        leftGroups.map((g) => new PublicKey(g)),
      )
      leftGroups.forEach((g, i) => {
        const info = infos[i]
        let done = false
        if (info?.owner.equals(ref.program)) {
          const d = decodeOwned('group', info, new PublicKey(g), ref.program)
          done = isParityGroup(d) && decodeParity(d.parity).parityCutover
        }
        cutOver.set(g, done)
      })
      for (const f of facts) if (f.held?.left) f.leftCutOver = cutOver.get(f.held.group) ?? false
    }
    const writes = tokenPauseWrites(parsed.pausedOutbound, parsed.pausedInbound)
    const { entries, cleared, changed } = planTokenPause(
      this.name,
      group,
      ref.group,
      authority,
      facts,
      writes,
      parsed.tokenOwners,
      parsed.programStage,
    )
    const expected = {
      'tokens.pause': Object.fromEntries(
        facts.map((f) => [f.mint.toBase58(), f.held && [f.held.group, ...f.held.flags]]),
      ),
      'tokens.proof': Object.fromEntries(
        facts.map((f) => [f.mint.toBase58(), f.proof?.toBase58() ?? null]),
      ),
    }
    if (!changed.length)
      return { group: ref.group, items: [], judge: null, expected, extra: { otherActorSteps: [] } }
    const program = createPoolGroupProgram(chain, ref.program, parsed.payer)
    const roles = { [authority.toBase58()]: signerRole(group.owner, authority) }
    const items: PoolGroupPackItem[] = []
    for (const [w, write] of writes.entries()) {
      // review 57 (2i-f round 3): a later direction lands after the earlier one's items on the same
      // mints; it is simulated after them when both fit one transaction, else alone with a bound
      const earlier = [...items]
      // one token owner per instruction: the uncosigned mints, then each co-signing owner's
      const owners = [
        undefined,
        ...new Map(
          entries[w]!.flatMap((e) =>
            e.cosigner ? [[e.cosigner.toBase58(), e.cosigner] as const] : [],
          ),
        ).values(),
      ]
      for (const owner of owners) {
        const list = entries[w]!.filter((e) => (owner ? !!e.cosigner?.equals(owner) : !e.cosigner))
        items.push(
          ...(await fittedItems(
            this.name,
            chain,
            parsed,
            list,
            (chunk) =>
              program.methods
                .setTokenPause({ direction: idlDirection(write.direction), paused: write.paused })
                .accountsStrict({
                  group: ref.group,
                  authority,
                  tokenOwner: owner ?? ref.program,
                  systemProgram: SystemProgram.programId,
                  ...eventAccounts(ref.program),
                })
                .remainingAccounts(
                  chunk.flatMap((e) => [
                    { pubkey: e.state, isSigner: false, isWritable: true },
                    { pubkey: e.proof, isSigner: false, isWritable: false },
                  ]),
                )
                .instruction(),
            {
              signerRoles: owner ? { ...roles, [owner.toBase58()]: 'pool-owner' } : roles,
              tokenAddressesOf: (chunk) => chunk.map((e) => e.mint.toBase58()),
              describe: (e) => `the token pause of ${e.mint.toBase58()}`,
              // a later direction's simulation needs the earlier one landed
              simulate: w === 0,
              ...(w > 0 && {
                landsAfter: {
                  instructions: (chunk: Entry[]) =>
                    earlier
                      .filter((i) =>
                        chunk.some((e) => i.tokenAddresses.includes(e.mint.toBase58())),
                      )
                      .flatMap((i) => i.instructions),
                  computeExtra: (chunk: Entry[]) => TOKEN_PAUSE_AFTER_CU_PER_MINT * chunk.length,
                },
              }),
            },
          )),
        )
      }
    }
    // the co-signing owners other than the authority: their transactions are theirs to sign
    const otherActorSteps = [
      ...new Map(
        entries
          .flat()
          .filter((e) => e.cosigner && !e.cosigner.equals(authority))
          .map((e) => [e.cosigner!.toBase58(), [] as string[]] as const),
      ),
    ].map(([signer]) => ({
      signer,
      tokenAddresses: [
        ...new Set(
          entries
            .flat()
            .filter((e) => e.cosigner?.toBase58() === signer)
            .map((e) => e.mint.toBase58()),
        ),
      ],
    }))
    const findings = await this.takenPauseFindings(chain, ref, changed, parsed.tokenOwners)
    const lanes = changed.flatMap((f) => f.lanes)
    const affectedLanes: PoolGroupLaneKey[] = lanes.map((l) => ({
      tokenAddress: l.mint.toBase58(),
      remoteChainSelector: l.selector,
    }))
    return {
      group: ref.group,
      items,
      // clearing a direction makes the mints' lanes in this group live: the make-live check runs
      // on them (they are named, so no listing); a pure pause is not judged
      judge: cleared ? { failsClosedSeverity: 'error', lanes } : null,
      affectedLanes,
      findings,
      expected,
      extra: { otherActorSteps },
    }
  }

  /**
   * A co-signed take of a slot another group holds with a pause in force lifts that group's token
   * pause on the mint (review S8c m5): one warning per such mint, listing the other group's lanes of
   * the mint (its `ChainConfigV2` PDAs on that group's chains, linked to it).
   */
  private async takenPauseFindings(
    chain: SolanaChain,
    ref: ParsedPoolGroupRef,
    changed: readonly MintFacts[],
    tokenOwners: readonly PublicKey[],
  ): Promise<MultiTokenPoolLaneFinding[]> {
    const taken = takenPausedMints(changed, tokenOwners, ref.group.toBase58())
    const findings: MultiTokenPoolLaneFinding[] = []
    for (const f of taken) {
      const other = new PublicKey(f.held!.group)
      let names: string[] = []
      try {
        const { group } = await readPoolGroup(this.name, chain, {
          program: ref.program,
          group: other,
        })
        const selectors = group.chainSelectors.map(toBigInt)
        const infos = await getMultipleAccountsInfoPaged(
          chain.connection,
          selectors.map((s) => deriveTokenPoolChainConfigV2Pda(ref.program, s, f.mint)),
        )
        names = selectors.flatMap((s, i) => {
          const info = infos[i]
          if (!info?.owner.equals(ref.program)) return []
          try {
            const lane = decodePoolGroupChainConfigV2(info.data, 'lane')
            return lane.ext?.poolGroupAddress === other.toBase58() ? [String(s)] : []
          } catch {
            return []
          }
        })
      } catch {
        names = []
      }
      findings.push({
        check: 'SLOT_TAKEN',
        severity: 'warning',
        tokenAddress: f.mint.toBase58(),
        remoteChainSelector: 0n,
        reason: `the token owner takes the token pause of ${f.mint.toBase58()} from the pool group ${other.toBase58()}, which pauses it (outbound ${f.held!.flags[0]}, inbound ${f.held!.flags[1]}): that group's token pause is lifted on its lanes of the mint${names.length ? ` (toward ${names.join(', ')})` : ''}; pause them there with setPoolGroupLanePause if they must stay stopped`,
      })
    }
    return findings
  }

  /** The mints (by their `State`s), directions and co-signing owner a proposal writes. */
  protected fromInstructions(
    ref: ParsedPoolGroupRef,
    instructions: readonly TransactionInstruction[],
    guardOptions: PoolGroupGuardOptions,
  ): ParsedTokenPause {
    const decoded = decodeOne(this.name, instructions, ['setTokenPause'], false)
    let pausedOutbound: boolean | undefined
    let pausedInbound: boolean | undefined
    for (const d of decoded) {
      const paused = field(d.data, 'params', 'paused') === true
      const direction = directionOf(d.data)
      if (direction !== 'inbound') pausedOutbound = paused
      if (direction !== 'outbound') pausedInbound = paused
    }
    // after the 6 fixed accounts: (State, proof) per mint
    const states = [
      ...new Map(
        decoded
          .flatMap((d) => d.ix.keys.slice(6).filter((_, i) => i % 2 === 0))
          .map((k) => [k.pubkey.toBase58(), k.pubkey] as const),
      ).values(),
    ]
    const owners = [
      ...new Map(
        decoded
          .map((d) => optionalSigner(d.ix.keys[2]?.pubkey, ref.program))
          .filter((k): k is PublicKey => !!k)
          .map((k) => [k.toBase58(), k] as const),
      ).values(),
    ]
    return {
      ...proposalBase(ref, decoded[0]!.ix.keys[1]!.pubkey, guardOptions),
      tokens: { states },
      ...(pausedOutbound !== undefined && { pausedOutbound }),
      ...(pausedInbound !== undefined && { pausedInbound }),
      tokenOwners: owners,
    }
  }
}

/** The token pause op, by name: the snapshot check runs its re-check. @internal */
export const POOL_GROUP_TOKEN_PAUSE_OPERATIONS = {
  setPoolGroupTokenPause: new SetPoolGroupTokenPause(),
} as const

/**
 * The mints whose co-signed write takes a slot another group holds with a pause in force (review
 * S8c m5): the token owner co-signs, the slot is held by another group, and that group pauses a
 * direction. Pure.
 * @internal
 */
export function takenPausedMints<F extends Pick<MintFacts, 'owner' | 'held'>>(
  changed: readonly F[],
  tokenOwners: readonly PublicKey[],
  ourGroup: string,
): F[] {
  return changed.filter(
    (f) =>
      tokenOwners.some((o) => o.equals(f.owner)) &&
      !!f.held &&
      f.held.group !== ourGroup &&
      (f.held.flags[0] || f.held.flags[1]),
  )
}

// ─── the contested pause slot (2i P-G a3, a5) ───────────────────────────────────────────────

type ParsedSlotPlan = { ref: ParsedPoolGroupRef; mint: PublicKey; selectors: bigint[] }

/** The contested pause-slot planner (2i P-G a3, a5): who may take a token's pause slot, and how. */
export class GetPoolGroupTokenPausePlan extends SolanaQuery<
  GetPoolGroupTokenPausePlanParams,
  GetPoolGroupTokenPausePlanResult,
  ParsedSlotPlan
> {
  readonly name = 'getPoolGroupTokenPausePlan'

  /** @throws {@link CCTParamsInvalidError} if a param is invalid */
  protected prepare(params: GetPoolGroupTokenPausePlanParams): ParsedSlotPlan {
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
  ): Promise<GetPoolGroupTokenPausePlanResult> {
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
): GetPoolGroupTokenPausePlanResult {
  const token = mint.toBase58()
  const owner = tokenOwner.toBase58()
  const pauser = `PAUSER_ROLE of ${group.toBase58()} (or its owner ${groupOwner.toBase58()})`
  const pause = (signers: string[], reason: string): PoolGroupTokenPauseProposal => ({
    operation: 'setPoolGroupTokenPause',
    signers,
    reason,
    inputs: { tokenAddresses: [token], pausedOutbound: true, pausedInbound: true },
  })
  const lanePauses: PoolGroupTokenPauseProposal[] = selectors.length
    ? [
        {
          operation: 'setPoolGroupLanePause',
          signers: [pauser],
          reason: "the token's lanes linked to this group pause without the slot (P-G a5)",
          inputs: {
            tokenAddress: token,
            remoteChainSelectors: [...selectors],
            pausedOutbound: true,
            pausedInbound: true,
          },
        },
      ]
    : []
  // the join needs the member's remote tokens (poolGroupMembers), which only its owner knows
  const join = (reason: string): PoolGroupTokenPauseProposal => ({
    operation: 'joinPoolGroup',
    signers: [owner],
    reason: `${reason} (joinPoolGroup with poolGroupMembers: this token and its remote tokens)`,
    context: { tokenAddress: token },
  })
  if (tail.layout !== 'group64')
    return {
      slot: 'free',
      tokenOwner: owner,
      proposals: [pause([pauser], 'no group holds the slot: the PAUSER takes it alone')],
    }
  const holder = tail.group
  // a slot released by `group_exit(ReleaseLeftSlot)` names no group (review A n2)
  if (holder === PublicKey.default.toBase58())
    return {
      slot: 'free',
      tokenOwner: owner,
      proposals: [pause([pauser], 'the slot was released: the PAUSER takes it alone')],
    }
  const bind: PoolGroupTokenPauseProposal = {
    operation: 'bindPoolGroupMembers',
    signers: [pauser],
    reason: "an unbound member: binding it keeps the slot this group's for good",
    inputs: { tokenAddresses: [token] },
  }
  if (holder === group.toBase58())
    return {
      slot: 'own',
      tokenOwner: owner,
      proposals: [
        pause([pauser], 'this group holds the slot'),
        ...(tail.member || tail.left ? [] : [bind]),
      ],
    }
  if (tail.member)
    return {
      slot: 'otherMember',
      holder,
      tokenOwner: owner,
      proposals: [
        ...lanePauses,
        join(
          `the token is a bound member of ${holder} (MintIsMemberOfOtherGroup): it leaves that group first, then joins this one`,
        ),
      ],
    }
  if (tail.left)
    return {
      slot: 'otherLeft',
      holder,
      tokenOwner: owner,
      proposals: [
        {
          operation: 'releasePoolGroupLeftSlot',
          signers: [owner],
          reason: `the token left ${holder}: its owner releases the slot on that group (after the release delay, no lane linked there; the caller's expectedOwner does not apply), then the PAUSER takes it alone`,
          // review r7 m-1: it runs on the group the token left, not the caller's
          poolGroupAddress: holder,
          inputs: { tokenAddress: token },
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
        join('the token joins this group, whose bound membership takes the slot'),
      ],
    }
  return {
    slot: 'free',
    holder,
    tokenOwner: owner,
    proposals: [pause([pauser], `${holder}'s idle slot is free: the PAUSER takes it alone`)],
  }
}
