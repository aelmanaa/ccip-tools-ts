/**
 * `removeMultiTokenPoolToken` on Solana: one or more tokens leave the pool group (design §8.3
 * `leave`), batched across tokens (`solana.tokenAddresses`): every token joins the same waves. Their
 * lanes' outbound is paused first; each lane then waits until the remote side stopped sending (read
 * from the remote registry's pool, or attested where the SDK cannot read it) and the inbound
 * messages in flight drained (`blockedBy` until then); a linked lane sending long data gets its own
 * fee raised before it is unlinked (it then serves on its own fields); a driven lane's chain is
 * dropped from the member and the lane closed in the same transaction; with no chain filter the
 * memberships close last. No delist (design addendum §4).
 *
 * @packageDocumentation
 */

import { ASSOCIATED_TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from '@solana/spl-token'
import {
  type AccountMeta,
  AddressLookupTableAccount,
  ComputeBudgetProgram,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
} from '@solana/web3.js'

import {
  deriveTokenPoolChainConfigOverridePda,
  deriveTokenPoolChainConfigV2Pda,
} from '../../../../solana/token-pool.ts'
import { getMultipleAccountsInfoPaged } from '../../../../solana/utils.ts'
import { CCTParamsInvalidError } from '../../../errors.ts'
import { mergeBlocks, stableChunks } from '../../../multi-token-pool-plan-engine.ts'
import {
  type MultiTokenPoolLaneFinding,
  type MultiTokenPoolLaneKey,
  type MultiTokenPoolPlanBlock,
  type MultiTokenPoolStepSigner,
  LONG_POOL_DATA_BYTES,
  longPoolDataBytes,
} from '../../../multi-token-pool.ts'
import { decodeRemoteAddress } from '../../../remote-address.ts'
import {
  deriveTokenPoolChainConfigPda,
  deriveTokenPoolConfigPda,
  deriveTokenPoolFeeVaultPda,
} from '../../programs/token-pool.ts'
import { readTokenPoolChainConfigV2Fresh } from '../../token-pool/operations/chain-config-v2.ts'
import { EditChainConfigV2 } from '../../token-pool/operations/edit-chain-config-v2.ts'
import { U64_MAX, parsePublicKey, validateBigInt } from '../../validate.ts'
import { poolGroupPdas } from '../accounts.ts'
import { isUnread } from '../lane.ts'
import { POOL_GROUP_BIND_OPERATIONS } from '../operations/bind-members.ts'
import { parsePoolGroupRef } from '../operations/common.ts'
import { POOL_GROUP_DRIVEN_LANE_OPERATIONS } from '../operations/driven-lanes.ts'
import { listedFeeVault } from '../operations/fee-tokens.ts'
import { GetPoolGroupChain } from '../operations/get-pool-group-chain.ts'
import { GetPoolGroup } from '../operations/get-pool-group.ts'
import { readPoolGroupLaneStates } from '../operations/lane.ts'
import {
  POOL_GROUP_LANE_OPERATIONS,
  laneRecords,
  unlinkBlockingPause,
} from '../operations/lanes.ts'
import {
  POOL_GROUP_MEMBER_ADMIN_OPERATIONS,
  listPoolGroupMemberFeeBalances,
} from '../operations/member-admin.ts'
import { listMintLanes } from '../operations/member-slots.ts'
import { rentOwnerOf } from '../operations/members-common.ts'
import { POOL_GROUP_MEMBERSHIP_OPERATIONS } from '../operations/membership.ts'
import { POOL_GROUP_PAUSE_OPERATIONS } from '../operations/pauses.ts'
import { readPoolStates } from '../operations/write-common.ts'
import { budgetLimits, measureTransaction } from '../packer.ts'
import type { PoolState } from '../remote-lane.ts'
import { roleBit } from '../roles.ts'
import type { GetPoolGroupChainResult, PoolGroupLaneKey } from '../types.ts'
import {
  type Expansion,
  type PlannerContext,
  type PoolGroupOpLike,
  type StepSpec,
  keys,
  laneKeyOf,
  specOf,
  stepId,
  toPlannerTx,
} from './context.ts'
import {
  findLookupTable,
  groupSigner,
  lookupTableStep,
  memberRemoteTokensGate,
  membersAmong,
  oneTransactionStep,
  opBase,
  opStep,
  poolOwnerSigner,
  recordAdmits,
  resolvedAddress,
  tableHolds,
} from './flow-common.ts'
import { type RemoteStop, inFlightWaits, readRemoteStop, remoteStopOf } from './in-flight.ts'
import { MEMBERS_PER_STEP } from './onboard.ts'
import type { GenerateRemoveMultiTokenPoolTokenParams, PoolGroupLeaveStepName } from './types.ts'

const NAME = 'removeMultiTokenPoolToken'
type Name = PoolGroupLeaveStepName

export { type RemoteStop, inFlightWaits, readRemoteStop, remoteStopOf }

/**
 * Tokens per drop-and-close step: the op keeps each token's drop and its lanes' close in one
 * transaction and packs the tokens apart (as many as fit), so a step may hold many.
 * @internal
 */
export const DROPS_PER_STEP = 12

/** Parsed removal params. @internal */
export type ParsedRemoval = {
  /** The mints that leave, in the caller's order. */
  mints: string[]
  /** Only these chains; `undefined`: every lane, and the memberships close. */
  selectors?: bigint[]
  /** Lanes whose remote stop the caller attests (unreadable remotes only). */
  remoteStopped: Set<string>
  /** Lanes whose inbound drain the caller attests. */
  confirmed: Set<string>
  /** S9 revision 2: who removes the token (default `'leave'`). */
  mode: 'leave' | 'deregister'
  /** A bound member's leave: lanes whose outbound messages the caller attests executed remotely. */
  outboundDrained: Set<string>
}

/** Parses a list of lane keys at `param` into `<mint>:<selector>` keys. */
function laneKeys(operation: string, param: string, value: unknown): Set<string> {
  const out = new Set<string>()
  if (value === undefined) return out
  if (!Array.isArray(value)) throw new CCTParamsInvalidError(operation, param, 'must be an array')
  for (const [i, l] of value.entries()) {
    const m = parsePublicKey(
      operation,
      `${param}[${i}].tokenAddress`,
      Reflect.get(Object(l), 'tokenAddress'),
    ).toBase58()
    const selector: unknown = Reflect.get(Object(l), 'remoteChainSelector')
    validateBigInt(operation, `${param}[${i}].remoteChainSelector`, selector, 1n, U64_MAX)
    out.add(laneKeyOf({ tokenAddress: m, remoteChainSelector: BigInt(String(selector)) }))
  }
  return out
}

/**
 * Parses the removal params before any RPC.
 * @throws {@link CCTParamsInvalidError} with the dotted path of the bad field
 * @internal
 */
export function parseRemoval(
  params: GenerateRemoveMultiTokenPoolTokenParams,
  operation = NAME,
): {
  ref: ReturnType<typeof parsePoolGroupRef>
  parsed: ParsedRemoval
} {
  const ref = parsePoolGroupRef(operation, params)
  const first = parsePublicKey(operation, 'tokenAddress', params.tokenAddress).toBase58()
  const solana = params.solana ?? {}
  const more: unknown = solana.tokenAddresses
  if (more !== undefined && !Array.isArray(more))
    throw new CCTParamsInvalidError(operation, 'solana.tokenAddresses', 'must be an array')
  const mints = [
    first,
    ...(solana.tokenAddresses ?? []).map((t, i) =>
      parsePublicKey(operation, `solana.tokenAddresses[${i}]`, t).toBase58(),
    ),
  ]
  if (new Set(mints).size !== mints.length)
    throw new CCTParamsInvalidError(
      operation,
      'solana.tokenAddresses',
      'must name each token once (tokenAddress included)',
    )
  let selectors: bigint[] | undefined
  if (solana.remoteChainSelectors !== undefined) {
    if (!Array.isArray(solana.remoteChainSelectors) || !solana.remoteChainSelectors.length)
      throw new CCTParamsInvalidError(
        operation,
        'solana.remoteChainSelectors',
        'must be a non-empty array',
      )
    selectors = solana.remoteChainSelectors.map((s, i) => {
      validateBigInt(operation, `solana.remoteChainSelectors[${i}]`, s, 1n, U64_MAX)
      return s
    })
    if (new Set(selectors).size !== selectors.length)
      throw new CCTParamsInvalidError(
        operation,
        'solana.remoteChainSelectors',
        'must list each chain once',
      )
  }
  return {
    ref,
    parsed: {
      mints,
      ...(selectors && { selectors }),
      remoteStopped: laneKeys(
        operation,
        'solana.confirmRemoteOutboundStopped',
        solana.confirmRemoteOutboundStopped,
      ),
      confirmed: laneKeys(
        operation,
        'solana.confirmInFlightDrained',
        solana.confirmInFlightDrained,
      ),
      mode: parseMode(operation, solana.mode),
      outboundDrained: laneKeys(
        operation,
        'solana.confirmOutboundDrained',
        solana.confirmOutboundDrained,
      ),
    },
  }
}

/** The removal mode (S9 revision 2): `'leave'` by default. */
function parseMode(operation: string, value: unknown): 'leave' | 'deregister' {
  if (value === undefined || value === 'leave') return 'leave'
  if (value === 'deregister') return 'deregister'
  throw new CCTParamsInvalidError(operation, 'solana.mode', "must be 'leave' or 'deregister'")
}

/** One lane that leaves. @internal */
export type LeavingLane = {
  key: PoolGroupLaneKey
  /** The lane's own remote pools. */
  ownPools: string[]
  /** The group chain record's CONNECTION pools. */
  groupPools: string[]
  driven: boolean
  ownOutboundPaused: boolean
  ownInboundPaused: boolean
  ownFormat: 'legacy' | 'long'
  uid: string | null
  /** The named policy records the lane references (its ops pass them). */
  records?: string[]
  /**
   * A linked lane: the group pause that refuses its owner's unlink (`unlinkBlockingPause`), with
   * the lane's own pause (`all`) and without it (`besidesLane`: the pause flow lifts that one).
   */
  unlinkPause?: { all: string | null; besidesLane: string | null }
  /** A linked long lane's own fee, when it must be raised before it leaves (absent: enough). */
  raiseFee?: {
    destGasOverhead: number
    destBytesOverhead: number
    finalityFeeUSDCents: number
    fastFinalityFeeUSDCents: number
    finalityTransferFeeBps: number
    fastFinalityTransferFeeBps: number
    isEnabled: true
  }
}

/** One token that leaves, as read. @internal */
export type LeavingToken = {
  mint: string
  /** Its pool owner. */
  owner: string
  /** Present when it is a member of the pool group: the chains it lists (in scope). */
  member?: {
    chains: bigint[]
    /** Receives the rent of its closed lanes and membership. */
    rentReceiver?: string
    /** Who paid each driven lane (refunded on close). */
    lanePayers?: { remoteChainSelector: bigint; payer: string }[]
  }
  /**
   * A bound member with no lane of the group left (S9d minor 1): the chains it may have sent on
   * before an exit landed in another context (its mint's unlinked lanes, and the group's chains
   * that admit it), so the outbound drain is still awaited without `landedStepIds`.
   */
  exitHistory?: bigint[]
  /** A bound member's `dropAndUnlink`: how it fits one transaction (S9d M1). */
  exit?: ExitFit
  /** Bound in its mint's `State` slot to this group (2h group 3): its leave pauses nothing. */
  bound?: boolean
  /** The group pauses it (the group pause, or this group's token pause): the owner's leave waits. */
  pausedByGroup?: boolean
  lanes: LeavingLane[]
  /**
   * Fee tokens its fee vault holds besides the token itself, each in the vault's ATA, of a fee token
   * the pool's Router bills in: swept best-effort before the leave.
   */
  feeBalances?: { feeTokenAddress: string; amount: bigint }[]
  /** Vault accounts the sweep leaves alone (not an ATA, or not a fee token the Router bills in). */
  unswept?: { tokenAccount: string; feeTokenAddress: string; amount: bigint; why: string }[]
  /** The in-token fee vault balance (the close sweeps it to the group's fee recipient, D11). */
  inTokenFees?: bigint
}

/** What the removal expansion reads (a plain value: the goldens fake it). @internal */
export type RemovalInputs = {
  slot: bigint
  poolGroupId: string
  tokens: LeavingToken[]
  /** The group's fee recipient (`null`: unset; sweeps then wait for it). */
  feeRecipient?: string | null
  /** The fee tokens the group lists (2h group 3): the leave sweeps them besides the mint. */
  listedFeeTokens?: string[]
  /** Under Squads: the leave table to create (none exists holding these addresses), S9b finding. */
  leaveTable?: { addresses: string[] }
  /** Under Squads: an existing table holding them, added to the run's budget. */
  leaveTableFound?: string
}

/**
 * How a bound member's `dropAndUnlink` fits one transaction, estimated while planning from the
 * accounts its ops name (S9d M1): as it is; with a lookup table holding its accounts (`found`: one
 * exists and is used, else the plan creates it); or not at all (`locks`: more account locks than a
 * transaction takes, with or without a table).
 * @internal
 */
export type ExitFit =
  | { fit: 'fits' }
  | { fit: 'table'; addresses: string[]; found?: string }
  | { fit: 'locks'; locks: number; maxLocks: number }

/**
 * Reads what {@link expandRemovalFrom} needs: per token its member, lanes of this group, the chain
 * records' pools and own fees.
 * @internal
 */
export async function readRemovalInputs(
  ctx: PlannerContext,
  parsed: ParsedRemoval,
): Promise<RemovalInputs> {
  const g = ctx.ref.group
  const refParams = {
    poolProgramAddress: ctx.ref.program.toBase58(),
    poolGroupAddress: g.toBase58(),
  }
  const slot = BigInt(await ctx.chain.connection.getSlot('confirmed'))
  const group = await new GetPoolGroup().query(ctx.chain, refParams)
  const members = new Map((await membersAmong(ctx, parsed.mints)).map((m) => [m.tokenAddress, m]))
  const inScope = (s: bigint) => !parsed.selectors || parsed.selectors.includes(s)
  const pools = await readPoolStates(
    ctx.operation,
    ctx.chain,
    ctx.ref.program,
    parsed.mints.map((m) => new PublicKey(m)),
  )
  const records = new Map<bigint, GetPoolGroupChainResult>()
  const groupRecordOf = async (selector: bigint) => {
    if (!records.has(selector))
      records.set(
        selector,
        await new GetPoolGroupChain().query(ctx.chain, {
          ...refParams,
          remoteChainSelector: selector,
        }),
      )
    return records.get(selector)!
  }
  const groupPoolsOf = async (selector: bigint) =>
    (await groupRecordOf(selector)).policy.connection.remotePools.map((p) => p.address)
  const tokens: LeavingToken[] = []
  for (const [i, m] of parsed.mints.entries()) {
    const member = members.get(m)
    const memberChains = member?.remoteTokens.flatMap((t) => t.remoteChainSelectors) ?? []
    const chains = [...new Set([...group.remoteChainSelectors, ...memberChains])].filter(inScope)
    const mint = new PublicKey(m)
    const states = await readPoolGroupLaneStates(
      ctx.chain,
      ctx.ref.program,
      chains.map((selector) => ({ mint, selector })),
    )
    const lanes: LeavingLane[] = []
    for (const [j, s] of states.entries()) {
      if (!s) continue
      if (isUnread(s))
        throw new CCTParamsInvalidError(
          ctx.operation,
          i === 0 ? 'tokenAddress' : `solana.tokenAddresses[${i - 1}]`,
          `the lane of ${m} toward ${chains[j]} cannot be read: ${s.reason}`,
        )
      if (s.ext?.poolGroupAddress !== g.toBase58()) continue
      const selector = chains[j]!
      const decode = (bytes: Uint8Array) => decodeRemoteAddress(Buffer.from(bytes), selector)
      const lane: LeavingLane = {
        key: { tokenAddress: m, remoteChainSelector: selector },
        ownPools: s.chainConfig.base.remote.poolAddresses.map((p) => decode(p.address)),
        groupPools: await groupPoolsOf(selector),
        driven: s.ext.groupDriven,
        ownOutboundPaused: s.ext.pausedOutbound,
        ownInboundPaused: s.ext.pausedInbound,
        ownFormat: s.ext.poolDataFormat,
        uid: s.ext.uid,
        records: laneRecords(ctx.ref.program, s),
        ...(!s.ext.groupDriven && {
          unlinkPause: {
            all: unlinkBlockingPause(s, pools[i]!.tail, g),
            besidesLane: unlinkBlockingPause(s, pools[i]!.tail, g, { laneLifted: true }),
          },
        }),
      }
      if (!lane.driven && lane.ownFormat === 'long') {
        const own = await readTokenPoolChainConfigV2Fresh(
          ctx.chain,
          ctx.ref.program,
          mint,
          selector,
        )
        const need = lane.uid !== null ? longPoolDataBytes(32) : LONG_POOL_DATA_BYTES
        const fee = own?.tokenTransferFeeConfig
        if (!fee?.isEnabled || fee.destBytesOverhead < need)
          lane.raiseFee = {
            destGasOverhead: fee?.destGasOverhead ?? 0,
            destBytesOverhead: Math.max(need, fee?.destBytesOverhead ?? 0),
            finalityFeeUSDCents: fee?.finalityFee ?? 0,
            fastFinalityFeeUSDCents: fee?.fastFinalityFee ?? 0,
            finalityTransferFeeBps: fee?.finalityBpsFee ?? 0,
            fastFinalityTransferFeeBps: fee?.fastFinalityBpsFee ?? 0,
            isEnabled: true,
          }
      }
      lanes.push(lane)
    }
    // D11 / review S7 M2: the close sweeps the in-token vault; other fee tokens are swept only
    // from the vault's ATA of a fee token the pool's Router bills in (anyone can send dust to other
    // accounts the vault owns, or to a fresh mint's ATA: those are reported, never swept)
    const fees = member && !parsed.selectors ? await feeVaultOf(ctx, mint, pools[i]!) : undefined
    const tail = pools[i]!.tail
    const slot = tail.layout === 'group64' && tail.group === g.toBase58() ? tail : null
    // S9d minor 1: a bound member with no lane left may have exited in another context; the chains
    // it may have sent on are read from chain state (its unlinked lanes, the chains admitting it)
    const exitHistory =
      slot?.member && member && !lanes.length && parsed.mode === 'leave'
        ? await exitHistoryOf(ctx, mint, group.remoteChainSelectors, groupRecordOf, inScope)
        : []
    tokens.push({
      mint: m,
      owner: pools[i]!.state.owner.toBase58(),
      ...(member && {
        member: {
          chains: memberChains.filter(inScope),
          rentReceiver: member.rentReceiver,
          lanePayers: member.lanePayers,
        },
      }),
      ...(exitHistory.length && { exitHistory }),
      ...(slot?.member && { bound: true }),
      ...((group.paused || !!(slot && (slot.pausedOutbound || slot.pausedInbound))) && {
        pausedByGroup: true,
      }),
      lanes,
      ...(fees?.sweep.length && { feeBalances: fees.sweep }),
      ...(fees?.unswept.length && { unswept: fees.unswept }),
      ...(fees?.inToken && { inTokenFees: fees.inToken }),
    })
  }
  const listedFeeTokens = group.registry?.feeTokens ?? []
  const table = await leaveTableOf(ctx, tokens, listedFeeTokens, group.admin.feeRecipient)
  // S9d M1: a bound member's dropAndUnlink fits one transaction, with its table, or not at all
  if (parsed.mode === 'leave')
    for (const t of tokens.filter((x) => x.bound && x.lanes.length)) {
      const exit = exitFitOf(ctx, t, group.owner)
      t.exit =
        exit.fit === 'table'
          ? {
              ...exit,
              ...(await existingTable(
                ctx,
                exit.addresses.map((a) => new PublicKey(a)),
                [t.owner],
              ).then((found) => (found ? { found } : {}))),
            }
          : exit
    }
  return {
    slot,
    poolGroupId: group.poolGroupId,
    tokens,
    feeRecipient: group.admin.feeRecipient,
    listedFeeTokens,
    ...table,
  }
}

/**
 * The chains a bound member with no lane of the group left may have sent on (S9d minor 1): its
 * mint's lanes no group links (an unlink leaves them standalone), and the group's chains whose
 * record admits it (a closed driven lane leaves nothing). A member that never had lanes there waits
 * for an attestation it can give at once.
 */
async function exitHistoryOf(
  ctx: PlannerContext,
  mint: PublicKey,
  groupChains: readonly bigint[],
  recordOf: (selector: bigint) => Promise<GetPoolGroupChainResult>,
  inScope: (selector: bigint) => boolean,
): Promise<bigint[]> {
  const unlinked = (await listMintLanes(ctx.operation, ctx.chain, ctx.ref.program, mint))
    .filter((l) => !l.ext)
    .map((l) => l.remoteChainSelector)
  const admitting: bigint[] = []
  for (const c of groupChains)
    if (recordAdmits(await recordOf(c), mint.toBase58())) admitting.push(c)
  return [...new Set([...unlinked, ...admitting])].filter(inScope)
}

/**
 * An existing lookup table holding every address: one the run's budget names already (checked to
 * hold them, S9d minor 3), else one of a known signer (`lookupTablePayer`, the payer, the actor,
 * `authorities`), added to the run's budget. `undefined` when none.
 * @internal
 */
export async function existingTable(
  ctx: PlannerContext,
  addresses: readonly PublicKey[],
  authorities: readonly string[] = [],
): Promise<string | undefined> {
  for (const table of ctx.budget?.lookupTableAddresses ?? [])
    if (await tableHolds(ctx, table, addresses)) return table
  for (const authority of new Set(
    [ctx.lookupTablePayer, ctx.payer, ctx.actor, ...authorities].filter(
      (a): a is string => a !== undefined,
    ),
  )) {
    const found = await findLookupTable(ctx, authority, addresses)
    if (!found) continue
    ctx.budget = {
      ...ctx.budget,
      lookupTableAddresses: [...(ctx.budget?.lookupTableAddresses ?? []), found],
    }
    return found
  }
  return undefined
}

/**
 * Under Squads, the leave's lookup table (S9b finding): its addresses, or an existing table of a
 * known signer that holds them (added to the run's budget). Nothing outside Squads, when no fee
 * token is listed (the leave fits), without a fee recipient, or when the budget has a table already.
 */
async function leaveTableOf(
  ctx: PlannerContext,
  tokens: readonly LeavingToken[],
  listed: readonly string[],
  recipient: string | null,
): Promise<Pick<RemovalInputs, 'leaveTable' | 'leaveTableFound'>> {
  const leaving = tokens.filter((t) => t.member)
  if (!ctx.squads || !listed.length || !recipient || !leaving.length) return {}
  const feeMints = [...new Set([...leaving.map((t) => t.mint), ...listed])].map(
    (m) => new PublicKey(m),
  )
  const infos = await getMultipleAccountsInfoPaged(ctx.chain.connection, feeMints)
  const programOf = new Map(feeMints.map((m, i) => [m.toBase58(), infos[i]?.owner]))
  const addresses = leaveTableAddresses(
    ctx.ref.program,
    ctx.ref.group,
    new PublicKey(recipient),
    leaving.map((t) => ({
      mint: new PublicKey(t.mint),
      feeMints: [t.mint, ...listed].flatMap((m) => {
        const tokenProgram = programOf.get(m)
        return tokenProgram ? [{ mint: new PublicKey(m), tokenProgram }] : []
      }),
    })),
  )
  const found = await existingTable(ctx, addresses)
  if (found) return { leaveTableFound: found }
  return { leaveTable: { addresses: addresses.map((a) => a.toBase58()) } }
}

/**
 * A member's fee vault, split: the vault's ATA balances of the fee tokens its pool's Router bills in
 * (swept), the in-token balance (the close sweeps it), and every other account the vault owns
 * (reported only: a non-ATA account or an unbilled mint is anyone's dust).
 * @internal
 */
export async function feeVaultOf(ctx: PlannerContext, mint: PublicKey, pool: PoolState) {
  const vault = deriveTokenPoolFeeVaultPda(ctx.ref.program, mint)
  const balances = await listPoolGroupMemberFeeBalances(ctx.chain, ctx.ref.program, mint)
  const billed = await ctx.chain
    .getFeeTokens(pool.state.router.toBase58())
    .then((tokens) => new Set(Object.keys(tokens)))
    .catch(() => null)
  const sweep: { feeTokenAddress: string; amount: bigint }[] = []
  const unswept: NonNullable<LeavingToken['unswept']> = []
  let inToken = 0n
  for (const b of balances) {
    const ata = getAssociatedTokenAddressSync(
      new PublicKey(b.feeTokenAddress),
      vault,
      true,
      new PublicKey(b.tokenProgram),
    ).toBase58()
    if (b.tokenAccount !== ata) {
      unswept.push({ ...b, why: 'not the fee vault ATA of its mint' })
      continue
    }
    if (b.feeTokenAddress === mint.toBase58()) inToken = b.amount
    else if (!billed) unswept.push({ ...b, why: "the Router's fee tokens could not be read" })
    else if (!billed.has(b.feeTokenAddress))
      unswept.push({ ...b, why: "not a fee token the pool's Router bills in" })
    else sweep.push({ feeTokenAddress: b.feeTokenAddress, amount: b.amount })
  }
  return { sweep, unswept, inToken }
}

/**
 * Expands the removal from one state read into its steps.
 * @internal
 */
export async function expandRemoval(
  ctx: PlannerContext,
  parsed: ParsedRemoval,
): Promise<Expansion<Name>> {
  return expandRemovalFrom(ctx, parsed, await readRemovalInputs(ctx, parsed))
}

/**
 * The best-effort fee sweeps of a removal (D11, review S7 M2), listed first and depended on by
 * nothing: a `FEE_COLLECTOR_ROLE` holder withdraws each billed fee token's vault ATA to the group's
 * fee recipient before the leave, and the leave never waits for it. What stays (no recipient set,
 * dust in other accounts, in-token fees with no recipient) is a warning finding: those fees are the
 * token owner's after the leave, the program's accepted limit.
 * @internal
 */
export function feeSweeps(
  ctx: PlannerContext,
  parsed: ParsedRemoval,
  inputs: RemovalInputs,
): { specs: StepSpec<Name>[]; findings: MultiTokenPoolLaneFinding[] } {
  const specs: StepSpec<Name>[] = []
  const findings: MultiTokenPoolLaneFinding[] = []
  if (parsed.selectors) return { specs, findings }
  // a token-level FEES_UNSWEPT warning (remoteChainSelector 0n; the id routed in S9c)
  const warn = (tokenAddress: string, reason: string) =>
    findings.push({
      check: 'FEES_UNSWEPT',
      severity: 'warning',
      tokenAddress,
      remoteChainSelector: 0n,
      reason,
    })
  const recipient = inputs.feeRecipient ?? null
  for (const t of inputs.tokens) {
    for (const u of t.unswept ?? [])
      warn(
        t.mint,
        `fee vault account ${u.tokenAccount} holds ${u.amount} of ${u.feeTokenAddress} and is not swept (${u.why}): it stays with the vault, the token owner's after the leave`,
      )
    if (!recipient) {
      if (t.inTokenFees)
        warn(
          t.mint,
          `the in-token fee vault holds ${t.inTokenFees} and the pool group has no fee recipient: the close leaves it in the vault, the token owner's after the leave (D11); a FEE_COLLECTOR_ROLE holder can set one first with setPoolGroupFeeRecipient`,
        )
      for (const b of t.feeBalances ?? [])
        warn(
          t.mint,
          `${b.amount} of fee token ${b.feeTokenAddress} is not swept: the pool group has no fee recipient (setPoolGroupFeeRecipient, FEE_COLLECTOR_ROLE)`,
        )
      continue
    }
    const listed = new Set(inputs.listedFeeTokens ?? [])
    for (const b of (t.feeBalances ?? []).filter((x) => !listed.has(x.feeTokenAddress)))
      warn(
        t.mint,
        `${b.amount} of ${b.feeTokenAddress} is not a fee token the group lists: the leave does not sweep it, so a FEE_COLLECTOR_ROLE holder withdraws it first (withdrawMemberFeeTokens), else it stays the token owner's`,
      )
    // the leave sweeps the listed tokens itself (2h group 3): only the unlisted ones are withdrawn
    for (const b of (t.feeBalances ?? []).filter((x) => !listed.has(x.feeTokenAddress)))
      specs.push(
        opStep(
          ctx,
          {
            id: stepId(ctx, 'withdrawPoolGroupMemberFeeTokens', t.mint, b.feeTokenAddress),
            name: 'withdrawMemberFeeTokens',
            operation: 'withdrawPoolGroupMemberFeeTokens',
            summary: `best effort: withdraw ${b.amount} of fee token ${b.feeTokenAddress} from the fee vault of ${t.mint} to the group's fee recipient (the leave does not wait for it)`,
            writeSet: [keys.feeVault(t.mint, b.feeTokenAddress)],
            guardReads: [keys.group(ctx.ref.group)],
            signer: groupSigner(ctx, { kind: 'role', role: 'FEE_COLLECTOR_ROLE' }),
          },
          POOL_GROUP_MEMBER_ADMIN_OPERATIONS.withdrawPoolGroupMemberFeeTokens,
          {
            ...opBase(ctx),
            tokenAddress: t.mint,
            feeTokenAddress: b.feeTokenAddress,
            recipient,
          },
        ),
      )
  }
  return { specs, findings }
}

/**
 * The removal steps from what {@link readRemovalInputs} read (pure; the awaits read the remote side
 * when they are evaluated, through `remoteStop`). Chunk ids are stable over the caller's token
 * order (M1). Nothing left of the tokens in the group (a finished or resumed removal): an empty plan.
 * @internal
 */
export function expandRemovalFrom(
  ctx: PlannerContext,
  parsed: ParsedRemoval,
  inputs: RemovalInputs,
  remoteStop: (key: PoolGroupLaneKey) => Promise<RemoteStop> = (key) => readRemoteStop(ctx, key),
): Expansion<Name> {
  const g = ctx.ref.group
  const sweeps = feeSweeps(ctx, parsed, inputs)
  const flow = (tokens: LeavingToken[]) => ({ ...inputs, tokens })
  const leave = parsed.mode === 'leave'
  // the pause flow: unbound (pre-2h) members leaving
  const paused = pauseFlowSpecs(
    ctx,
    parsed,
    flow(leave ? inputs.tokens.filter((t) => !t.bound) : []),
    remoteStop,
  )
  const specs: StepSpec<Name>[] = [
    ...paused.specs,
    // S9 revision 2, M1: bound members leave without any group pause
    ...boundLeaveSpecs(
      ctx,
      parsed,
      flow(leave ? inputs.tokens.filter((t) => !!t.bound) : []),
      remoteStop,
    ),
    // M2: a group admin deregisters
    ...deregisterSpecs(ctx, parsed, flow(leave ? [] : inputs.tokens), remoteStop),
  ]
  const blocks: MultiTokenPoolPlanBlock[] = []
  // a group-paused member's own leave waits (MemberPausedByGroup); an admin's deregistration does not
  if (leave)
    for (const t of inputs.tokens.filter((x) => x.pausedByGroup && x.member && !parsed.selectors))
      blocks.push({
        reason: `groupPause: the pool group pauses ${t.mint} (the group pause, or its token pause in this group), so its owner cannot leave (MemberPausedByGroup): the group lifts the pause, or a CONFIG_ROLE or TOKEN_MANAGER_ROLE holder removes it (solana.mode 'deregister')`,
        steps: specs
          .filter(
            (sp) =>
              sp.step.name === 'closePoolGroupMembers' &&
              sp.step.writeSet.includes(keys.member(t.mint)),
          )
          .map((sp) => sp.step.id),
      })
  if (leave) blocks.push(...exitBlocks(inputs, specs, ctx.operation))
  const table = leaveTable(ctx, inputs, specs)
  const blockedBy = mergeBlocks(blocks)
  return {
    specs: [...sweeps.specs, ...table.specs, ...specs],
    ...(blockedBy && { blockedBy }),
    findings: [...sweeps.findings, ...table.findings, ...paused.findings],
    observedAt: inputs.slot,
    poolGroupId: inputs.poolGroupId,
    poolGroupAddress: g.toBase58(),
  }
}

/**
 * The blocks of a leave's exits (S9d): a group pause that refuses the owner's unlink (minor 2:
 * every one for a bound member, all but the lane pause the pause flow lifts for an unbound one), and
 * a bound member's `dropAndUnlink` that fits no transaction (M1: the lock count and the remedies).
 * @internal
 */
export function exitBlocks(
  inputs: RemovalInputs,
  specs: readonly StepSpec<Name>[],
  operation = NAME,
): MultiTokenPoolPlanBlock[] {
  const blocks: MultiTokenPoolPlanBlock[] = []
  const idsOf = (name: Name, key: string) =>
    specs
      .filter((sp) => sp.step.name === name && sp.step.writeSet.includes(key))
      .map((sp) => sp.step.id)
  for (const t of inputs.tokens) {
    for (const l of t.lanes.filter((x) => !x.driven)) {
      const c = l.key.remoteChainSelector
      const pause = t.bound ? l.unlinkPause?.all : l.unlinkPause?.besidesLane
      if (!pause) continue
      const steps = t.bound
        ? idsOf('dropAndUnlink', keys.member(t.mint))
        : idsOf('unlinkPoolGroupLanes', keys.lane(t.mint, c))
      if (steps.length)
        blocks.push({
          reason: `groupPause: ${pause} refuses the unlink of ${t.mint} → ${c} by its owner (LanePausedByGroup): the group lifts it (its owner or UNPAUSER_ROLE), or a CONFIG_ROLE, TOKEN_MANAGER_ROLE or CONNECTION_ROLE holder removes the token (solana.mode 'deregister')`,
          steps,
          remoteChainSelector: c,
        })
    }
    if (t.bound && t.exit?.fit === 'locks') {
      const steps = idsOf('dropAndUnlink', keys.member(t.mint))
      if (steps.length)
        blocks.push({
          reason: `exitTooLarge: ${t.mint} leaves ${t.lanes.length} lane(s) in one owner transaction (dropAndUnlink), which takes ${t.exit.locks} account locks, above ${t.exit.maxLocks} even with a lookup table: ${operation === 'closeMultiTokenPoolLane' ? "a group admin closes the lane instead (solana.mode 'deregister')" : "a group admin removes it chain by chain (solana.mode 'deregister'), or the owner leaves in chain batches (solana.remoteChainSelectors: each batch is one owner transaction, and its lanes stop as it lands)"}`,
          steps,
        })
    }
  }
  return blocks
}

/**
 * The pause flow of a removal (unbound, pre-2h members): the lanes' outbound paused by the group,
 * the remote stop and the drain, the unlink (S9 revision 2: with the group's lane pause lifted in
 * the same transaction, since `LanePausedByGroup` applies to every linked lane), the own fee, the
 * drop and close of driven lanes, and the membership close.
 * @internal
 */
export function pauseFlowSpecs(
  ctx: PlannerContext,
  parsed: ParsedRemoval,
  inputs: RemovalInputs,
  remoteStop: (key: PoolGroupLaneKey) => Promise<RemoteStop>,
): { specs: StepSpec<Name>[]; findings: MultiTokenPoolLaneFinding[] } {
  const g = ctx.ref.group
  const specs: StepSpec<Name>[] = []
  const findings: MultiTokenPoolLaneFinding[] = []
  const drainIdOf = new Map<string, string>()
  const ownerOf = new Map(inputs.tokens.map((t) => [t.mint, t.owner]))
  // the group's pauser lifts the lane pause before the unlink (the owner or UNPAUSER_ROLE)
  const pauser = groupSigner(ctx, { kind: 'pause', current: [true], requested: [false] })
  const pauserAddress = resolvedAddress(ctx, pauser)
  const windows: PoolGroupLaneKey[] = []
  const pauseIdOf = new Map<string, string>()

  for (const t of inputs.tokens) {
    // ── pause outbound, per mint (a Squads proposal writes both flags: inbound keeps its own) ──
    const toPause = t.lanes.filter((l) => !l.ownOutboundPaused)
    const groups = ctx.squads
      ? ([true, false] as const).map((inbound) => ({
          part: inbound ? 'inbound-paused' : 'inbound-open',
          list: toPause.filter((l) => l.ownInboundPaused === inbound),
        }))
      : [{ part: undefined, list: toPause }]
    for (const { part, list } of groups) {
      if (!list.length) continue
      const id = stepId(ctx, 'setPoolGroupLanePause', t.mint, part)
      for (const l of list) pauseIdOf.set(laneKeyOf(l.key), id)
      specs.push(
        opStep(
          ctx,
          {
            id,
            name: 'pauseLaneOutbound',
            operation: 'setPoolGroupLanePause',
            summary: `pause outbound on ${list.length} lane(s) of ${t.mint}`,
            writeSet: list.map((l) => keys.lane(t.mint, l.key.remoteChainSelector)),
            guardReads: [],
            // 2g: the group owner or PAUSER_ROLE pauses (the token owner no longer does)
            signer: groupSigner(ctx, { kind: 'pause', current: [false], requested: [true] }),
            progress: list.length,
          },
          POOL_GROUP_PAUSE_OPERATIONS.setPoolGroupLanePause,
          {
            ...opBase(ctx),
            tokenAddress: t.mint,
            remoteChainSelectors: list.map((l) => l.key.remoteChainSelector),
            pausedOutbound: true,
            ...(ctx.squads && { pausedInbound: list[0]!.ownInboundPaused }),
          },
        ),
      )
    }

    // ── await the remote stop and the drain, per lane ──
    for (const l of t.lanes) {
      const k = laneKeyOf(l.key)
      const waits = inFlightWaits<Name>(ctx, l.key, {
        dependsOn: pauseIdOf.has(k) ? [pauseIdOf.get(k)!] : [],
        attested: parsed.remoteStopped.has(k),
        drained: parsed.confirmed.has(k),
        remoteStop,
        confirmRemoteParam: 'solana.confirmRemoteOutboundStopped',
        confirmDrainParam: 'solana.confirmInFlightDrained',
      })
      drainIdOf.set(k, waits.drainId)
      specs.push(...waits.specs)
    }
  }

  // ── linked lanes: own fee first when they send long data, then unlink (per chain, batched) ──
  const leaveIdsOf = new Map<string, string[]>()
  const leaves = (mint: string, id: string) =>
    leaveIdsOf.set(mint, [...new Set([...(leaveIdsOf.get(mint) ?? []), id])])
  const linked = inputs.tokens.flatMap((t) => t.lanes.filter((l) => !l.driven))
  const unlinkIdOf = new Map<string, string>()
  for (const c of [...new Set(linked.map((l) => l.key.remoteChainSelector))]) {
    const onChain = new Map(
      linked.filter((l) => l.key.remoteChainSelector === c).map((l) => [l.key.tokenAddress, l]),
    )
    const linkedByOwner = new Map<string, string[]>()
    for (const m of parsed.mints)
      if (onChain.has(m))
        linkedByOwner.set(ownerOf.get(m)!, [...(linkedByOwner.get(ownerOf.get(m)!) ?? []), m])
    for (const [owner, list] of linkedByOwner)
      for (const { key, items: chunk } of stableChunks(
        list,
        MEMBERS_PER_STEP,
        () => true,
        (m) => m,
      ).chunks) {
        const id = stepId(ctx, 'unlinkPoolGroupLanes', c, key)
        const lanes = chunk.map((m) => onChain.get(m)!)
        for (const m of chunk) leaves(m, id)
        for (const l of lanes) unlinkIdOf.set(laneKeyOf(l.key), id)
        // unlinked, the lane trusts only its own pools: the group's others are dropped (A21)
        const dropped = lanes.flatMap((l) => {
          const pools = l.groupPools.filter((a) => !l.ownPools.includes(a))
          return pools.length ? [{ lane: l.key, remotePools: pools }] : []
        })
        // S9 revision 2 (S9d B1): the group's lane pause is lifted in the unlink's own transaction
        // (the owner cannot unlink a lane its group pauses: LanePausedByGroup), so no window reopens
        // the lane; the op skips only the lane pause it lifts and judges both instructions together
        // (the post-state is the unlinked lane). Under Squads the vault lifts it in its own
        // proposal right before (a finding names the window).
        const pausedHere = lanes.filter((l) => l.ownOutboundPaused || l.ownInboundPaused)
        const willPause = lanes.filter((l) => pauseIdOf.has(laneKeyOf(l.key)))
        const lifted = [...new Set([...pausedHere, ...willPause])]
        let liftId: 'lifted' | undefined
        if (ctx.squads && lifted.length) {
          liftId = 'lifted'
          for (const l of lifted)
            specs.push(
              opStep(
                ctx,
                {
                  id: stepId(ctx, 'unpauseLaneForUnlink', c, l.key.tokenAddress),
                  name: 'unpauseLaneForUnlink',
                  operation: 'setPoolGroupLanePause',
                  dependsOn: [drainIdOf.get(laneKeyOf(l.key))!],
                  summary: `lift the group's lane pause on ${l.key.tokenAddress} → ${c} right before its unlink (a Squads vault signs alone: the lane is open until the unlink lands)`,
                  writeSet: [keys.lane(l.key.tokenAddress, c)],
                  guardReads: [keys.chain(g, c)],
                  signer: pauser,
                  progress: 1,
                },
                POOL_GROUP_PAUSE_OPERATIONS.setPoolGroupLanePause,
                {
                  ...opBase(ctx),
                  tokenAddress: l.key.tokenAddress,
                  remoteChainSelectors: [c],
                  pausedOutbound: false,
                  pausedInbound: false,
                },
              ),
            )
          windows.push(...lifted.map((l) => l.key))
        }
        const liftIds = liftId
          ? lifted.map((l) => stepId(ctx, 'unpauseLaneForUnlink', c, l.key.tokenAddress))
          : []
        const together = !ctx.squads && lifted.length > 0
        const step = opStep(
          ctx,
          {
            id,
            name: 'unlinkPoolGroupLanes',
            operation: 'unlinkPoolGroupLanes',
            dependsOn: [...lanes.map((l) => drainIdOf.get(laneKeyOf(l.key))!), ...liftIds],
            summary: together
              ? `lift the group's lane pause and unlink ${chunk.length} lane(s) toward ${c} in one transaction, signed by the group's pauser ${pauserAddress} and the token owner ${owner} (the lanes keep their own fields)`
              : `unlink ${chunk.length} lane(s) toward ${c} (the lanes keep their own fields)`,
            writeSet: [...chunk.map((m) => keys.lane(m, c)), keys.chain(g, c)],
            guardReads: [],
            signer: poolOwnerSigner(ctx, owner),
            progress: chunk.length,
          },
          POOL_GROUP_LANE_OPERATIONS.unlinkPoolGroupLanes,
          {
            ...opBase(ctx),
            remoteChainSelector: c,
            tokenAddresses: chunk,
            ...(dropped.length && { confirmDropped: dropped }),
            ...(together && { liftLanePauseBy: pauserAddress }),
            // after the waits: a lane left not serving on its own fields is reported (raiseOwnFee
            // follows for the fee; its pools are its owner's)
            leaving: true,
          },
        )
        if (together) {
          // the signed path signs with one wallet: the pauser must be it (else both sign unsigned)
          const run = step.run!
          step.run = {
            generate: (payer) => run.generate(payer),
            execute: async (wallet, computeUnits) => {
              const signer = wallet.publicKey.toBase58()
              if (signer !== pauserAddress)
                throw new CCTParamsInvalidError(
                  ctx.operation,
                  'wallet',
                  `the unlink of ${chunk.join(', ')} toward ${c} lifts the group's lane pause in the same transaction, which the group's pauser ${pauserAddress} (its owner or UNPAUSER_ROLE) and the token owner ${owner} both sign; the signed run signs with one wallet (${signer}): build it with ${ctx.operation === 'closeMultiTokenPoolLane' ? 'generateUnsignedCloseMultiTokenPoolLane' : 'generateUnsignedRemoveMultiTokenPoolToken'} and have both sign the transaction, or run with a wallet that is both`,
                )
              return await run.execute(wallet, computeUnits)
            },
          }
        }
        specs.push(step)
      }
  }
  if (windows.length)
    findings.push({
      check: 'LANE_PAUSED',
      severity: 'warning',
      tokenAddress: '',
      remoteChainSelector: 0n,
      reason: `a Squads vault signs alone, so the group's lane pause on ${windows.map((l) => `${l.tokenAddress} → ${l.remoteChainSelector}`).join(', ')} is lifted in its own proposal right before the token owner's unlink: execute the two back to back, the lane is open between them (a wallet run lifts it in the unlink's own transaction)`,
    })

  // ── unlinked lanes that send long data: their own fee, by the token owner (2g D2) ──
  for (const l of linked) {
    if (!l.raiseFee) continue
    const m = l.key.tokenAddress
    const c = l.key.remoteChainSelector
    const id = stepId(ctx, 'editChainConfigV2', c, m)
    const params = {
      poolProgramAddress: ctx.ref.program.toBase58(),
      tokenAddress: m,
      remoteChainSelector: c,
      tokenTransferFeeConfig: l.raiseFee,
      authority: ownerOf.get(m)!,
      ...(ctx.getChain && { getChain: ctx.getChain }),
    }
    const edit = new EditChainConfigV2()
    specs.push(
      specOf(
        ctx,
        {
          id,
          name: 'raiseOwnFee',
          operation: 'editChainConfigV2',
          dependsOn: [unlinkIdOf.get(laneKeyOf(l.key))!],
          summary: `raise the own fee of ${m} → ${c} to cover the long pool data it keeps sending once unlinked (its sends fail closed until then)`,
          inputs: { ...params, getChain: undefined },
          writeSet: [keys.lane(m, c)],
          guardReads: [],
          signer: poolOwnerSigner(ctx, ownerOf.get(m), m),
        },
        {
          run: {
            generate: async (payer) => ({
              transactions: [
                toPlannerTx(
                  await edit.generate(ctx.chain, { ...params, payer }),
                  payer,
                  [m],
                  'pool-owner',
                ),
              ],
              findings: [],
            }),
            execute: async (wallet, computeUnits) => ({
              hashes: [
                (
                  await edit.execute(ctx.chain, {
                    ...params,
                    wallet,
                    ...(computeUnits !== undefined && { computeUnits }),
                  })
                ).hash,
              ],
              findings: [],
            }),
          },
        },
      ),
    )
  }
  // ── driven lanes: drop the chains and close the lanes in one transaction (tokens batched) ──
  const dropsOf = (t: LeavingToken) => {
    const driven = t.lanes.filter((l) => l.driven)
    return {
      driven,
      chains: [
        ...new Set([...driven.map((l) => l.key.remoteChainSelector), ...(t.member?.chains ?? [])]),
      ],
    }
  }
  const byOwner = new Map<string, LeavingToken[]>()
  for (const t of inputs.tokens) byOwner.set(t.owner, [...(byOwner.get(t.owner) ?? []), t])
  for (const [owner, list] of byOwner)
    for (const { key, items: chunk } of stableChunks(
      list,
      DROPS_PER_STEP,
      (t) => !!t.member && dropsOf(t).chains.length > 0,
      (t) => t.mint,
    ).chunks) {
      const id = stepId(ctx, 'setPoolGroupMemberRemoteTokens', key)
      const closing: MultiTokenPoolLaneKey[] = chunk.flatMap((t) =>
        dropsOf(t).driven.map((l) => l.key),
      )
      const removeChains = chunk.flatMap((t) =>
        dropsOf(t).chains.map((c) => ({ tokenAddress: t.mint, remoteChainSelector: c })),
      )
      for (const t of chunk) leaves(t.mint, id)
      specs.push(
        opStep(
          ctx,
          {
            id,
            name: 'dropChainsAndCloseLanes',
            operation: 'setPoolGroupMemberRemoteTokens',
            dependsOn: closing.map((l) => drainIdOf.get(laneKeyOf(l))!),
            summary: `drop ${removeChains.length} chain(s) from ${chunk.length} member(s) and close their ${closing.length} driven lane(s)`,
            writeSet: [
              ...chunk.map((t) => keys.member(t.mint)),
              ...closing.map((l) => keys.lane(l.tokenAddress, l.remoteChainSelector)),
            ],
            guardReads: [...new Set(removeChains.map((r) => keys.chain(g, r.remoteChainSelector)))],
            signer: poolOwnerSigner(ctx, owner),
            progress: removeChains.length,
          },
          POOL_GROUP_MEMBERSHIP_OPERATIONS.setPoolGroupMemberRemoteTokens,
          {
            ...opBase(ctx),
            removeChains,
            ...(closing.length && {
              confirmDroppedLanes: closing,
              closeDroppedLanes: true,
              confirmInFlightDrained: closing,
            }),
          },
        ),
      )
    }

  // ── the memberships close last (no chain filter) ──
  if (!parsed.selectors)
    for (const [owner, list] of byOwner)
      for (const { key, items: chunk } of stableChunks(
        list,
        MEMBERS_PER_STEP,
        (t) => !!t.member,
        (t) => t.mint,
      ).chunks)
        specs.push(
          opStep(
            ctx,
            {
              id: stepId(ctx, 'closePoolGroupMembers', key),
              name: 'closePoolGroupMembers',
              operation: 'closePoolGroupMembers',
              // never on the fee sweeps (D11: no FEE_COLLECTOR holds a leave hostage)
              dependsOn: chunk.flatMap((t) => leaveIdsOf.get(t.mint) ?? []),
              summary: `close ${chunk.length} membership(s) (rent to their receivers; the in-token fees to the group's fee recipient)`,
              writeSet: [...chunk.map((t) => keys.member(t.mint)), keys.registry(g)],
              guardReads: [],
              signer: poolOwnerSigner(ctx, owner),
              progress: chunk.length,
            },
            POOL_GROUP_MEMBERSHIP_OPERATIONS.closePoolGroupMembers,
            { ...opBase(ctx), tokenAddresses: chunk.map((t) => t.mint) },
          ),
        )
  return { specs, findings }
}

/** The in-flight waits of every lane of `t`; returns their drain ids by lane key. */
function waitsOf(
  ctx: PlannerContext,
  parsed: ParsedRemoval,
  t: LeavingToken,
  remoteStop: (key: PoolGroupLaneKey) => Promise<RemoteStop>,
  specs: StepSpec<Name>[],
): Map<string, string> {
  const out = new Map<string, string>()
  for (const l of t.lanes) {
    const k = laneKeyOf(l.key)
    const w = inFlightWaits<Name>(ctx, l.key, {
      attested: parsed.remoteStopped.has(k),
      drained: parsed.confirmed.has(k),
      remoteStop,
      confirmRemoteParam: 'solana.confirmRemoteOutboundStopped',
      confirmDrainParam: 'solana.confirmInFlightDrained',
    })
    out.set(k, w.drainId)
    specs.push(...w.specs)
  }
  return out
}

/** The membership close of one token (`closePoolGroupMembers`). */
function closeMemberStep(
  ctx: PlannerContext,
  t: LeavingToken,
  dependsOn: string[],
  signer: MultiTokenPoolStepSigner,
  summary: string,
): StepSpec<Name> {
  return opStep(
    ctx,
    {
      id: stepId(ctx, 'closePoolGroupMembers', t.mint),
      name: 'closePoolGroupMembers',
      operation: 'closePoolGroupMembers',
      dependsOn,
      summary,
      writeSet: [keys.member(t.mint), keys.registry(ctx.ref.group)],
      guardReads: [],
      signer,
      progress: 1,
    },
    POOL_GROUP_MEMBERSHIP_OPERATIONS.closePoolGroupMembers,
    { ...opBase(ctx), tokenAddresses: [t.mint] },
  )
}

/** Upper bounds of the instruction data the exit's ops encode (discriminator and params). */
const UNLINK_DATA_BYTES = 8 + 8 + 1
const CLOSE_LANES_DATA_BYTES = 8 + 8 + 1
const DROP_ALL_DATA_BYTES = 8 + 1 + 4 + 32 + 4

/**
 * The instructions of a bound member's `dropAndUnlink` as its ops name the accounts (S9d M1):
 * `unlink_lanes` per chain of its hand-linked lanes, `set_member_remote_tokens` dropping every
 * chain, `close_group_lanes` per chain of its driven lanes. Account shapes only (the data are upper
 * bounds), to size the transaction while planning; the step still builds with the ops.
 * @internal
 */
export function exitInstructions(
  program: PublicKey,
  group: PublicKey,
  t: LeavingToken,
  groupOwner: string,
): TransactionInstruction[] {
  const mint = new PublicKey(t.mint)
  const owner = new PublicKey(t.owner)
  const m = (pubkey: PublicKey, isWritable = false, isSigner = false): AccountMeta => ({
    pubkey,
    isSigner,
    isWritable,
  })
  const events = [
    m(PublicKey.findProgramAddressSync([Buffer.from('__event_authority')], program)[0]),
    m(program),
  ]
  const ix = (keys: AccountMeta[], bytes: number) =>
    new TransactionInstruction({ programId: program, keys, data: Buffer.alloc(bytes) })
  const laneMetas = (c: bigint) => [
    m(deriveTokenPoolChainConfigPda(program, c, mint), true),
    m(deriveTokenPoolChainConfigV2Pda(program, c, mint), true),
    m(deriveTokenPoolChainConfigOverridePda(program, c, mint), true),
  ]
  const records = (lanes: LeavingLane[]) =>
    [...new Set(lanes.flatMap((l) => l.records ?? []))].map((r) => m(new PublicKey(r), true))
  const state = deriveTokenPoolConfigPda(program, mint)
  const member = poolGroupPdas.groupMember(program, mint)
  const registry = poolGroupPdas.groupRegistry(program, group)
  const rentReceiver = new PublicKey(t.member?.rentReceiver ?? t.owner)
  const out: TransactionInstruction[] = []
  const linked = t.lanes.filter((l) => !l.driven)
  for (const c of [...new Set(linked.map((l) => l.key.remoteChainSelector))]) {
    const lanes = linked.filter((l) => l.key.remoteChainSelector === c)
    out.push(
      ix(
        [
          m(group),
          m(poolGroupPdas.groupChain(program, group, c), true),
          m(owner, true, true),
          m(SystemProgram.programId),
          ...events,
          ...records(lanes),
          m(state, true),
          ...laneMetas(c),
        ],
        UNLINK_DATA_BYTES,
      ),
    )
  }
  const driven = t.lanes.filter((l) => l.driven)
  if (t.member)
    out.push(
      ix(
        [
          m(group),
          m(registry, true),
          m(program),
          m(owner, true, true),
          m(SystemProgram.programId),
          ...events,
          m(state),
          m(member, true),
          m(rentReceiver, true),
        ],
        DROP_ALL_DATA_BYTES,
      ),
    )
  for (const c of [...new Set(driven.map((l) => l.key.remoteChainSelector))]) {
    const lanes = driven.filter((l) => l.key.remoteChainSelector === c)
    const payer = t.member?.lanePayers?.find((p) => p.remoteChainSelector === c)?.payer ?? t.owner
    out.push(
      ix(
        [
          m(group),
          m(poolGroupPdas.groupChain(program, group, c), true),
          m(registry, true),
          m(owner, true, true),
          m(SystemProgram.programId),
          ...events,
          ...records(lanes),
          m(rentOwnerOf(new PublicKey(groupOwner), owner), true),
          m(member, true),
          ...laneMetas(c),
          m(new PublicKey(payer), true),
          m(rentReceiver, true),
        ],
        CLOSE_LANES_DATA_BYTES,
      ),
    )
  }
  return out
}

/**
 * Whether a bound member's `dropAndUnlink` fits one transaction under the run's budget (S9d M1):
 * measured from {@link exitInstructions} as is; else with a lookup table holding every account but
 * the signers and the programs it invokes (a table saves bytes, never locks); else not at all.
 * @internal
 */
export function exitFitOf(ctx: PlannerContext, t: LeavingToken, groupOwner: string): ExitFit {
  const ixs = exitInstructions(ctx.ref.program, ctx.ref.group, t, groupOwner)
  const payer = new PublicKey(ctx.payer)
  const plain = budgetLimits(ctx.budget)
  const head = plain.squads
    ? []
    : [
        ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }),
        ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 1 }),
      ]
  const measure = (tables: AddressLookupTableAccount[]) => {
    try {
      return measureTransaction(payer, [...head, ...ixs], tables, plain.squads)
    } catch {
      return { bytes: Infinity, locks: Infinity }
    }
  }
  const bare = measure([])
  if (bare.bytes <= plain.maxBytes && bare.locks <= plain.maxLocks) return { fit: 'fits' }
  const invoked = new Set(ixs.map((i) => i.programId.toBase58()))
  const signers = new Set([
    ctx.payer,
    ...ixs.flatMap((i) => i.keys.filter((k) => k.isSigner).map((k) => k.pubkey.toBase58())),
  ])
  const addresses = [...new Set(ixs.flatMap((i) => i.keys.map((k) => k.pubkey.toBase58())))].filter(
    (a) => !invoked.has(a) && !signers.has(a),
  )
  const table = new AddressLookupTableAccount({
    key: PublicKey.default,
    state: {
      deactivationSlot: BigInt('18446744073709551615'),
      lastExtendedSlot: 0,
      lastExtendedSlotStartIndex: 0,
      addresses: addresses.map((a) => new PublicKey(a)),
    },
  })
  const withTable = measure([table])
  const { maxLocks } = budgetLimits(ctx.budget, 1)
  if (withTable.locks > maxLocks) return { fit: 'locks', locks: withTable.locks, maxLocks }
  return { fit: 'table', addresses }
}

/**
 * A bound member's leave (S9 revision 2, M1): no Solana group pause at all. Per token: (1) the remote
 * side stops sending, (2) the inbound drains, (3) **one owner transaction** unlinks its hand-linked
 * lanes, drops its chains and closes its driven lanes (`dropAndUnlink`, never split: a lookup table
 * when it does not fit), (4) its outbound messages drain (`awaitOutboundDrain`), (5) the leave.
 * @internal
 */
export function boundLeaveSpecs(
  ctx: PlannerContext,
  parsed: ParsedRemoval,
  inputs: RemovalInputs,
  remoteStop: (key: PoolGroupLaneKey) => Promise<RemoteStop>,
): StepSpec<Name>[] {
  const specs: StepSpec<Name>[] = []
  for (const t of inputs.tokens) {
    const drains = waitsOf(ctx, parsed, t, remoteStop, specs)
    const linked = t.lanes.filter((l) => !l.driven)
    const driven = t.lanes.filter((l) => l.driven).map((l) => l.key)
    const chains = [
      ...new Set([...driven.map((l) => l.remoteChainSelector), ...(t.member?.chains ?? [])]),
    ]
    const removeChains = chains.map((c) => ({ tokenAddress: t.mint, remoteChainSelector: c }))
    const owner = poolOwnerSigner(ctx, t.owner, t.mint)
    const parts: Parameters<typeof oneTransactionStep>[2][number][] = []
    for (const c of [...new Set(linked.map((l) => l.key.remoteChainSelector))]) {
      const lanes = linked.filter((l) => l.key.remoteChainSelector === c)
      const dropped = lanes.flatMap((l) => {
        const pools = l.groupPools.filter((a) => !l.ownPools.includes(a))
        return pools.length ? [{ lane: l.key, remotePools: pools }] : []
      })
      parts.push({
        op: POOL_GROUP_LANE_OPERATIONS.unlinkPoolGroupLanes as PoolGroupOpLike<{
          authority?: string
        }>,
        params: {
          ...opBase(ctx),
          remoteChainSelector: c,
          tokenAddresses: [t.mint],
          ...(dropped.length && { confirmDropped: dropped }),
        },
      })
    }
    if (removeChains.length && t.member)
      parts.push({
        op: POOL_GROUP_MEMBERSHIP_OPERATIONS.setPoolGroupMemberRemoteTokens as PoolGroupOpLike<{
          authority?: string
        }>,
        params: {
          ...opBase(ctx),
          removeChains,
          ...(driven.length && {
            confirmDroppedLanes: driven,
            closeDroppedLanes: true,
            confirmInFlightDrained: driven,
            confirmRemoteOutboundStopped: driven,
          }),
        },
      })
    const exitIds: string[] = []
    // the step id names the chains it leaves, so the outbound drain is still awaited once the lanes
    // are gone (a re-plan after it landed reads no lane of the mint)
    const exitPrefix = `${stepId(ctx, 'dropAndUnlink', t.mint)}/`
    const leftChains = [
      ...new Set([
        ...t.lanes.map((l) => l.key.remoteChainSelector),
        // S9d minor 1: no lane left and no exit landed here: the chains read from chain state
        ...(t.exitHistory ?? []),
        ...[...ctx.landed]
          .filter((x) => x.startsWith(exitPrefix))
          .flatMap((x) =>
            x
              .slice(exitPrefix.length)
              .split('.')
              .filter((c) => /^\d+$/.test(c))
              .map(BigInt),
          ),
      ]),
    ]
    if (parts.length) {
      const id = `${exitPrefix}${t.lanes.map((l) => l.key.remoteChainSelector).join('.')}`
      exitIds.push(id)
      // S9d M1: an exit that fits one transaction only with a lookup table gets one first
      const tableIds: string[] = []
      if (t.exit?.fit === 'table' && !t.exit.found) {
        const tableId = stepId(ctx, 'createExitLookupTable', t.mint)
        tableIds.push(tableId)
        specs.push(
          lookupTableStep<Name>(ctx, ctx, {
            id: tableId,
            name: 'createExitLookupTable',
            summary: `create the lookup table of ${t.mint}'s exit (${t.exit.addresses.length} addresses): its unlinks, drop and closes fit one transaction only with it`,
            addresses: t.exit.addresses.map((a) => new PublicKey(a)),
            createdKey: `exitLookupTable:${t.mint}`,
          }),
        )
      }
      specs.push(
        oneTransactionStep<Name>(
          ctx,
          {
            id,
            name: 'dropAndUnlink',
            operation: 'dropAndUnlink',
            dependsOn: [...t.lanes.map((l) => drains.get(laneKeyOf(l.key))!), ...tableIds],
            summary: `${t.mint} leaves its lanes in one owner transaction: unlink ${linked.length} hand-linked lane(s), drop ${removeChains.length} chain(s), close ${driven.length} driven lane(s) (no group pause; from here every lane of the mint stops)`,
            writeSet: [
              keys.member(t.mint),
              ...t.lanes.map((l) => keys.lane(t.mint, l.key.remoteChainSelector)),
            ],
            guardReads: [],
            signer: owner,
            progress: t.lanes.length,
          },
          parts,
        ),
      )
    }
    // (4) the outbound drain: messages this chain sent before (3) executed on the remote side
    const outIds = leftChains.map((c) => {
      const l = { key: { tokenAddress: t.mint, remoteChainSelector: c } }
      const k = laneKeyOf(l.key)
      const id = stepId(ctx, 'awaitOutboundDrain', l.key.remoteChainSelector, t.mint)
      specs.push(
        specOf(
          ctx,
          {
            id,
            name: 'awaitOutboundDrain',
            operation: 'confirmOutboundDrained',
            dependsOn: exitIds,
            summary: `wait until the messages ${t.mint} sent toward ${l.key.remoteChainSelector} before the unlink executed there`,
            inputs: { lane: [t.mint, l.key.remoteChainSelector] },
            writeSet: [],
            guardReads: [keys.lane(t.mint, l.key.remoteChainSelector)],
            signer: { kind: 'anyone' },
          },
          {
            evaluate: () =>
              Promise.resolve(
                parsed.outboundDrained.has(k)
                  ? null
                  : {
                      reason: `messages ${t.mint} sent toward ${l.key.remoteChainSelector} may still be in flight: once each executed (CCIP Explorer or API), list the lane in solana.confirmOutboundDrained`,
                      remoteChainSelector: l.key.remoteChainSelector,
                    },
              ),
          },
        ),
      )
      return id
    })
    if (t.member && !parsed.selectors)
      specs.push(
        closeMemberStep(
          ctx,
          t,
          [...exitIds, ...outIds],
          owner,
          `${t.mint} leaves the pool group (its vault swept in its mint and the listed fee tokens)`,
        ),
      )
  }
  return specs
}

/**
 * A group admin's deregistration (S9 revision 2, M2; S9d M2): a member with driven lanes waits for
 * each lane's remote stop and inbound drain, then **one** `CONNECTION_ROLE` transaction drops every
 * remote token and closes the driven lanes (a dropped lane is anyone's to close, so dropping first
 * would let a crank close it before the drain, members.rs:1160-1172). A member with no driven lane
 * drops its remote tokens first (no crank can recreate one after it). Per chain, after its waits,
 * the hand-linked lanes are detached as a group role (pauses never block; the owner's inline settings
 * are lost); then the admin's membership close (`MemberFeesUnswept` reported, never refused).
 * @internal
 */
export function deregisterSpecs(
  ctx: PlannerContext,
  parsed: ParsedRemoval,
  inputs: RemovalInputs,
  remoteStop: (key: PoolGroupLaneKey) => Promise<RemoteStop>,
): StepSpec<Name>[] {
  const specs: StepSpec<Name>[] = []
  const role = groupSigner(ctx, { kind: 'token', needed: { any: roleBit('CONNECTION_ROLE') } })
  for (const t of inputs.tokens) {
    const driven = t.lanes.filter((l) => l.driven).map((l) => l.key)
    const chains = t.member?.chains ?? []
    // the drop first only when it closes nothing; with driven lanes it waits for their drains
    const dropFirst = !driven.length
    let dropId: string | undefined
    const dropStep = (dependsOn: string[]) => {
      dropId = stepId(ctx, 'dropMemberRemoteTokens', t.mint)
      return opStep(
        ctx,
        {
          id: dropId,
          name: 'dropMemberRemoteTokens',
          operation: 'setPoolGroupMemberRemoteTokens',
          dependsOn,
          summary: driven.length
            ? `drop every remote token of ${t.mint} (${chains.length} chain(s)) and close its ${driven.length} driven lane(s) in one transaction, after their drains (no crank closes a dropped lane before)`
            : `drop every remote token of ${t.mint} (${chains.length} chain(s)): no crank can recreate its driven lanes from here`,
          writeSet: [
            keys.member(t.mint),
            ...driven.map((l) => keys.lane(t.mint, l.remoteChainSelector)),
          ],
          guardReads: chains.map((c) => keys.chain(ctx.ref.group, c)),
          signer: groupSigner(ctx, memberRemoteTokensGate(false)),
          progress: chains.length,
        },
        POOL_GROUP_MEMBERSHIP_OPERATIONS.setPoolGroupMemberRemoteTokens,
        {
          ...opBase(ctx),
          removeChains: chains.map((c) => ({ tokenAddress: t.mint, remoteChainSelector: c })),
          ...(driven.length && {
            confirmDroppedLanes: driven,
            closeDroppedLanes: true,
            confirmInFlightDrained: driven,
            confirmRemoteOutboundStopped: driven,
          }),
        },
      )
    }
    if (t.member && chains.length && dropFirst) specs.push(dropStep([]))
    const drains = waitsOf(ctx, parsed, t, remoteStop, specs)
    const exitIds: string[] = []
    if (t.member && chains.length && !dropFirst) {
      specs.push(dropStep(driven.map((l) => drains.get(laneKeyOf(l))!)))
      exitIds.push(dropId!)
    }
    for (const c of [...new Set(t.lanes.map((l) => l.key.remoteChainSelector))]) {
      const lanes = t.lanes.filter((l) => l.key.remoteChainSelector === c)
      const hand = lanes.filter((l) => !l.driven).map((l) => l.key)
      const drv = lanes.filter((l) => l.driven).map((l) => l.key)
      const after = [
        ...(dropFirst && dropId ? [dropId] : []),
        ...lanes.map((l) => drains.get(laneKeyOf(l.key))!),
      ]
      if (hand.length) {
        const id = stepId(ctx, 'detachPoolGroupMemberLanes', c, t.mint)
        exitIds.push(id)
        specs.push(
          opStep(
            ctx,
            {
              id,
              name: 'detachAndCloseLanes',
              operation: 'detachPoolGroupMemberLanes',
              dependsOn: after,
              summary: `detach ${hand.length} hand-linked lane(s) of ${t.mint} toward ${c} (group role; rent to the token owner)`,
              writeSet: [keys.chain(ctx.ref.group, c), keys.lane(t.mint, c)],
              guardReads: [],
              signer: role,
              progress: hand.length,
            },
            POOL_GROUP_BIND_OPERATIONS.detachPoolGroupMemberLanes,
            {
              ...opBase(ctx),
              remoteChainSelector: c,
              tokenAddresses: [t.mint],
              confirmDetach: true as const,
              acknowledgeStoppedLanes: hand,
            },
          ),
        )
      }
      // driven lanes of a member that lists no chain any more (a resumed run): closed as a group
      // role; otherwise the drop above closes them in its own transaction
      if (drv.length && !(t.member && chains.length)) {
        const id = stepId(ctx, 'closePoolGroupLanes', c, t.mint)
        exitIds.push(id)
        specs.push(
          opStep(
            ctx,
            {
              id,
              name: 'detachAndCloseLanes',
              operation: 'closePoolGroupLanes',
              dependsOn: after,
              summary: `close ${drv.length} driven lane(s) of ${t.mint} toward ${c} as a group role (pauses never block)`,
              writeSet: [keys.lane(t.mint, c)],
              guardReads: [keys.chain(ctx.ref.group, c)],
              signer: role,
              progress: drv.length,
            },
            POOL_GROUP_DRIVEN_LANE_OPERATIONS.closePoolGroupLanes,
            {
              ...opBase(ctx),
              remoteChainSelector: c,
              tokenAddresses: [t.mint],
              asGroupRole: true,
              confirmInFlightDrained: drv,
              confirmRemoteOutboundStopped: drv,
            },
          ),
        )
      }
    }
    if (t.member && !parsed.selectors)
      specs.push(
        closeMemberStep(
          ctx,
          t,
          [...new Set([...(dropId ? [dropId] : []), ...exitIds])],
          groupSigner(ctx, { kind: 'members' }),
          `a group admin removes ${t.mint} (pauses never block; fees a gate skips stay the token owner's: MemberFeesUnswept)`,
        ),
      )
  }
  return specs
}

/**
 * The leave's lookup table under Squads (S9b finding): a leave of a group that lists fee tokens takes
 * 8 + 4 accounts per listed token, which a vault transaction fits only with a table. Holds the
 * group, its registry, the members, the event authority, the program, the ATA program, the fee
 * recipient, and per fee mint (the token and each listed one) the mint, its token program, the
 * member's vault and the recipient's account. Created by `lookupTablePayer` (slot-bound: never a
 * vault step); an existing table of a known signer holding them is used instead.
 * @internal
 */
export function leaveTableAddresses(
  program: PublicKey,
  group: PublicKey,
  recipient: PublicKey,
  members: readonly { mint: PublicKey; feeMints: { mint: PublicKey; tokenProgram: PublicKey }[] }[],
): PublicKey[] {
  const out = [
    group,
    poolGroupPdas.groupRegistry(program, group),
    PublicKey.findProgramAddressSync([Buffer.from('__event_authority')], program)[0],
    program,
    ASSOCIATED_TOKEN_PROGRAM_ID,
    recipient,
    ...members.flatMap((m) => [
      poolGroupPdas.groupMember(program, m.mint),
      ...m.feeMints.flatMap((f) => [
        f.mint,
        f.tokenProgram,
        listedFeeVault(program, m.mint, f.mint, f.tokenProgram),
        getAssociatedTokenAddressSync(f.mint, recipient, true, f.tokenProgram),
      ]),
    ]),
  ]
  const seen = new Set<string>()
  return out.filter((k) => !seen.has(k.toBase58()) && !!seen.add(k.toBase58()))
}

/** The leave table step of a Squads removal, when a close is planned and the group lists fee tokens. */
function leaveTable(
  ctx: PlannerContext,
  inputs: RemovalInputs,
  specs: StepSpec<Name>[],
): { specs: StepSpec<Name>[]; findings: MultiTokenPoolLaneFinding[] } {
  const closes = specs.filter((sp) => sp.step.name === 'closePoolGroupMembers')
  if (!closes.length) return { specs: [], findings: [] }
  if (inputs.leaveTableFound)
    return {
      specs: [],
      findings: [
        {
          check: 'ACCOUNT_LOCKS_EXCEEDED',
          severity: 'warning',
          tokenAddress: '',
          remoteChainSelector: 0n,
          reason: `the leave lookup table ${inputs.leaveTableFound} exists already and this plan uses it (a leave of a group listing fee tokens fits a Squads vault transaction only with it): pass it in solana.budget.lookupTableAddresses on every call`,
        },
      ],
    }
  if (!inputs.leaveTable) return { specs: [], findings: [] }
  const id = stepId(ctx, 'createLeaveLookupTable')
  for (const c of closes) c.step.dependsOn = [...new Set([...c.step.dependsOn, id])]
  return {
    specs: [
      lookupTableStep<Name>(ctx, ctx, {
        id,
        name: 'createLeaveLookupTable',
        summary: `create the leave lookup table (${inputs.leaveTable.addresses.length} addresses): a leave of a group listing fee tokens fits a Squads vault transaction only with it`,
        addresses: inputs.leaveTable.addresses.map((a) => new PublicKey(a)),
        createdKey: 'leaveLookupTable',
      }),
    ],
    findings: [],
  }
}
