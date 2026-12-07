/**
 * `onboardMultiTokenPoolTokens` on Solana: N tokens into a pool group (design addendum §3.1). Per
 * token: `onboardToken`'s steps while the mint has no registered 2.0 pool; then `join_group` with
 * the token's `remoteTokens` (driven lanes, the default) or `init_group_lanes` (linked lanes),
 * `materialize_group_lanes`, the policy assignment, the lane check and the unpause of a pause this run
 * landed. `remoteTokens` is the exact lane set: a chain must already serve driven lanes (enable it
 * first), and a live chain needs `solana.acknowledgeLiveAdmission`. A live chain is never paused.
 *
 * @packageDocumentation
 */

import { unpackMint } from '@solana/spl-token'
import { ComputeBudgetProgram, PublicKey } from '@solana/web3.js'

import type { LaneRecordType } from '../../../../chain.ts'
import type { FinalityAllowed } from '../../../../extra-args.ts'
import type { UnsignedSolanaTx } from '../../../../solana/types.ts'
import { getMultipleAccountsInfoPaged } from '../../../../solana/utils.ts'
import { CCTParamsInvalidError } from '../../../errors.ts'
import {
  mergeBlocks,
  stableChunks,
  unpauseDecision,
} from '../../../multi-token-pool-plan-engine.ts'
import type {
  MultiTokenPoolLaneFinding,
  MultiTokenPoolPlanBlock,
} from '../../../multi-token-pool.ts'
import {
  laneFamilyOf,
  parseRemoteAddress,
  parseUniqueRemoteAddresses,
} from '../../../remote-address.ts'
import {
  type TokenOnboardingStepName,
  OnboardToken,
  parseOnboardTokenParams,
  planTokenOnboarding,
  readTokenOnboardingState,
} from '../../onboarding/onboard-token.ts'
import { deriveTokenPoolConfigPda } from '../../programs/token-pool.ts'
import { U64_MAX, validateBigInt, validateInteger } from '../../validate.ts'
import { poolGroupPdas } from '../accounts.ts'
import { POOL_GROUP_CHAIN_OPERATIONS } from '../operations/chains.ts'
import { parsePoolGroupProgram, parsePoolGroupRef } from '../operations/common.ts'
import {
  POOL_GROUP_FEE_TOKEN_OPERATIONS,
  parseFeeTokenList,
  requireStageFeeTokenCap,
} from '../operations/fee-tokens.ts'
import { GetPoolGroupPolicy } from '../operations/get-pool-group-policy.ts'
import { POOL_GROUP_LANE_OPERATIONS } from '../operations/lanes.ts'
import { POOL_GROUP_LIFECYCLE_OPERATIONS } from '../operations/lifecycle.ts'
import { parseMemberChains } from '../operations/members-common.ts'
import { POOL_GROUP_MEMBERSHIP_OPERATIONS } from '../operations/membership.ts'
import { parseLaneKeys } from '../operations/write-common.ts'
import { packPoolGroupTransactions } from '../packer.ts'
import { poolGroupProgramStage, stageAtLeast } from '../program.ts'
import { policyRole } from '../roles.ts'
import type {
  GetPoolGroupChainResult,
  PoolGroupLaneKey,
  PoolGroupMemberRemoteToken,
} from '../types.ts'
import type {
  PoolGroupMemberEntry,
  PoolGroupSectionUpdate,
  PoolGroupUnsignedTx,
} from '../write-types.ts'
import {
  type Expansion,
  type PlannerContext,
  type StepSpec,
  keys,
  laneKeyOf,
  runScopedId,
  specOf,
  stepId,
  toPlannerTx,
} from './context.ts'
import {
  type LaneCheckInputs,
  type PlanState,
  assignSteps,
  assignmentHolds,
  chainLanesStep,
  checkStep,
  feeTokensToWrite,
  groupSigner,
  laneCheckOptions,
  laneOf,
  lanePausedAsCreated,
  laneUnpauseStep,
  materializeSteps,
  memberRemoteTokensGate,
  membershipApproverOf,
  membershipStepSigner,
  noFeeTokensFinding,
  opBase,
  opStep,
  orderSections,
  readPlanState,
  recordAdmits,
  recordRuns,
  resolvedAddress,
  sectionGate,
  sectionHolds,
  securityCopiedFindings,
} from './flow-common.ts'
import { inFlightWaits } from './in-flight.ts'
import type {
  GenerateOnboardMultiTokenPoolTokensParams,
  PoolGroupOnboardingCreate,
  PoolGroupOnboardingStepName,
} from './types.ts'

const NAME = 'onboardMultiTokenPoolTokens'
type Name = PoolGroupOnboardingStepName

/** Tokens per `joinPoolGroup` step (the op packs them, about 3 per transaction). @internal */
export const MEMBERS_PER_STEP = 12

/**
 * `onboardToken`'s step names under the onboarding tuple. `applyChainUpdates`, `initChainConfigV2`
 * and `initFastFinalityRateLimit` never occur (the planner passes `remoteChains: []`: the pool group
 * drives the lanes); the map is total only because the name union is.
 */
const TOKEN_STEP_NAMES: Record<TokenOnboardingStepName, Name> = {
  deployTokenPool: 'tokenDeployPool',
  registerAdmin: 'tokenRegisterAdmin',
  upgradeTokenAdminRegistry: 'tokenRegisterAdmin',
  acceptAdmin: 'tokenAcceptAdmin',
  applyChainUpdates: 'tokenRegisterAdmin',
  initChainConfigV2: 'tokenRegisterAdmin',
  initFastFinalityRateLimit: 'tokenRegisterAdmin',
  createTokenMultisig: 'tokenCreateMintMultisig',
  setTokenAuthority: 'tokenSetMintAuthority',
  createLookupTable: 'tokenCreateLookupTable',
  setPool: 'tokenSetPool',
  setPoolInterfaceImplementation: 'tokenSetPoolInterface',
}

/** A parsed token to onboard. @internal */
export type ParsedOnboardingToken = {
  mint: string
  /** Remote token and decimals by chain, in the caller's order. */
  remotes: { selector: bigint; token: string; decimals: number }[]
  policy?: number
  poolType: 'burn-mint'
  allowlist?: string[]
  poolLookupTableAddress?: string
  remotePoolAddresses: string[]
}

/** Parsed onboarding params (the shared parts and Solana's). @internal */
export type ParsedOnboarding = {
  tokens: ParsedOnboardingToken[]
  laneKind: 'driven' | 'linked'
  acknowledgeLiveAdmission: boolean
  unpause: boolean
  create?: PoolGroupOnboardingCreate
  /** The group id when created (given, or generated on this call). */
  poolGroupId?: string
  check: LaneCheckInputs
  /** The fee tokens the group lists before the first join (S9d; default `'billing'`). */
  feeTokens: string[] | 'billing'
  /** Lanes the joins may stop (rules 1, 2: the tokens' standalone and other-group lanes), exact per join. */
  acknowledgeStoppedLanes: PoolGroupLaneKey[]
  /** Lanes a join stops whose remote stop the caller attests (S9d minor 4). */
  remoteStopped: Set<string>
  /** Lanes a join stops whose inbound drain the caller attests. */
  drained: Set<string>
}

/**
 * Parses the onboarding params before any RPC: the group ref (`poolGroupId` is required with
 * `solana.create` on the plan and unsigned forms, S6 review m2), the tokens and their exact lane
 * sets, the Solana options.
 * @throws {@link CCTParamsInvalidError} with the dotted path of the bad field
 * @internal
 */
export function parseOnboarding(params: GenerateOnboardMultiTokenPoolTokensParams): {
  ref: ReturnType<typeof parsePoolGroupRef>
  parsed: ParsedOnboarding
} {
  const solana = params.solana ?? {}
  const program = parsePoolGroupProgram(NAME, params)
  const poolGroupId = params.poolGroupId
  if (poolGroupId === undefined && params.poolGroupAddress === undefined)
    throw new CCTParamsInvalidError(
      NAME,
      'poolGroupAddress',
      solana.create
        ? 'pass poolGroupId (any fresh base58 key) with solana.create: a plan or unsigned build that drew its own would target a new pool group on every call (the signed form draws one)'
        : 'pass poolGroupId or poolGroupAddress, or solana.create to create the pool group',
    )
  if (params.poolGroupAddress !== undefined && params.poolGroupId !== undefined)
    throw new CCTParamsInvalidError(
      NAME,
      'poolGroupAddress',
      'pass exactly one of poolGroupAddress and poolGroupId',
    )
  const ref = parsePoolGroupRef(
    NAME,
    params.poolGroupAddress !== undefined
      ? {
          poolProgramAddress: program.toBase58(),
          poolGroupAddress: params.poolGroupAddress,
          ...(params.expectedOwner !== undefined && { expectedOwner: params.expectedOwner }),
        }
      : {
          poolProgramAddress: program.toBase58(),
          poolGroupId: poolGroupId ?? '',
          ...(params.expectedOwner !== undefined && { expectedOwner: params.expectedOwner }),
        },
  )
  if (!Array.isArray(params.tokens) || !params.tokens.length)
    throw new CCTParamsInvalidError(NAME, 'tokens', 'must be a non-empty array')
  const kind: unknown = solana.laneKind ?? 'driven'
  if (kind !== 'driven' && kind !== 'linked')
    throw new CCTParamsInvalidError(NAME, 'solana.laneKind', "must be 'driven' or 'linked'")
  const laneKind = kind
  const seen = new Set<string>()
  const tokens = params.tokens.map((t, i): ParsedOnboardingToken => {
    const at = `tokens[${i}]`
    const raw: unknown = t
    if (typeof raw !== 'object' || raw === null)
      throw new CCTParamsInvalidError(NAME, at, 'must be an object')
    if (Reflect.get(raw, 'evm') !== undefined)
      throw new CCTParamsInvalidError(
        NAME,
        `${at}.evm`,
        'an EVM block on a Solana token: use `solana`',
      )
    const mint = new PublicKey(parseRemoteAddressOrThrow(at, t.tokenAddress)).toBase58()
    if (seen.has(mint))
      throw new CCTParamsInvalidError(NAME, `${at}.tokenAddress`, 'must name each token once')
    seen.add(mint)
    if (!Array.isArray(t.remoteTokens))
      throw new CCTParamsInvalidError(NAME, `${at}.remoteTokens`, 'must be an array')
    const chains = new Set<bigint>()
    const remotes = t.remoteTokens.map((r, j) => {
      const rp = `${at}.remoteTokens[${j}]`
      validateBigInt(NAME, `${rp}.remoteChainSelector`, r.remoteChainSelector, 1n, U64_MAX)
      if (chains.has(r.remoteChainSelector))
        throw new CCTParamsInvalidError(
          NAME,
          `${rp}.remoteChainSelector`,
          'must list each chain once',
        )
      chains.add(r.remoteChainSelector)
      validateInteger(NAME, `${rp}.remoteTokenDecimals`, r.remoteTokenDecimals, 0, 255)
      return {
        selector: r.remoteChainSelector,
        token: parseRemoteAddress(
          NAME,
          `${rp}.remoteTokenAddress`,
          r.remoteTokenAddress,
          r.remoteChainSelector,
        ),
        decimals: r.remoteTokenDecimals,
      }
    })
    if (t.policy !== undefined) validateInteger(NAME, `${at}.policy`, t.policy, 0, 255)
    const s = t.solana ?? {}
    const poolType: unknown = s.poolType
    if (poolType !== undefined && poolType !== 'burn-mint')
      throw new CCTParamsInvalidError(
        NAME,
        `${at}.solana.poolType`,
        "only 'burn-mint' pools join a pool group",
      )
    // the pools are in one chain's address format: one chain per token here (S6 review m5)
    if (laneKind === 'linked' && s.remotePoolAddresses && remotes.length > 1)
      throw new CCTParamsInvalidError(
        NAME,
        `${at}.solana.remotePoolAddresses`,
        "are one chain's pools, in its address format: onboard a linked token with remotePoolAddresses one remote chain at a time",
      )
    const remotePoolAddresses =
      laneKind === 'linked' && s.remotePoolAddresses
        ? remotes.length
          ? parseUniqueRemoteAddresses(
              NAME,
              `${at}.solana.remotePoolAddresses`,
              s.remotePoolAddresses,
              remotes[0]!.selector,
            )
          : []
        : []
    return {
      mint,
      remotes,
      ...(t.policy !== undefined && { policy: t.policy }),
      poolType: 'burn-mint',
      ...(s.allowlist && { allowlist: s.allowlist }),
      ...(s.poolLookupTableAddress && { poolLookupTableAddress: s.poolLookupTableAddress }),
      remotePoolAddresses,
    }
  })
  const create = solana.create
  const rawCreate: unknown = create
  if (create !== undefined) {
    if (typeof rawCreate !== 'object' || rawCreate === null)
      throw new CCTParamsInvalidError(NAME, 'solana.create', 'must be an object')
    for (const [i, c] of (create.chains ?? []).entries()) {
      validateBigInt(
        NAME,
        `solana.create.chains[${i}].remoteChainSelector`,
        c.remoteChainSelector,
        1n,
        U64_MAX,
      )
      const laneMode: unknown = c.laneMode
      if (laneMode !== undefined && laneMode !== 'all-members')
        throw new CCTParamsInvalidError(
          NAME,
          `solana.create.chains[${i}].laneMode`,
          "only 'all-members' at creation: a subset needs member indices, which exist only after the joins (add them with enableMultiTokenPoolChain)",
        )
      const pools = c.sections?.find((x) => x.recordType === 'remotePool')
      if (c.laneMode && !(pools?.recordType === 'remotePool' && pools.remotePools?.length))
        throw new CCTParamsInvalidError(
          NAME,
          `solana.create.chains[${i}].sections`,
          "a chain that starts in a lane mode needs remote pools (a 'remotePool' section; GroupChainHasNoRemotePools)",
        )
    }
  }
  return {
    ref,
    parsed: {
      tokens,
      laneKind,
      acknowledgeLiveAdmission: solana.acknowledgeLiveAdmission === true,
      unpause: params.unpause === true,
      feeTokens: parseFeeTokenList(NAME, 'solana.feeTokens', solana.feeTokens),
      acknowledgeStoppedLanes: parseLaneKeys(
        NAME,
        'solana.acknowledgeStoppedLanes',
        solana.acknowledgeStoppedLanes,
      ),
      remoteStopped: new Set(
        parseLaneKeys(
          NAME,
          'solana.confirmRemoteOutboundStopped',
          solana.confirmRemoteOutboundStopped,
        ).map(laneKeyOf),
      ),
      drained: new Set(
        parseLaneKeys(NAME, 'solana.confirmInFlightDrained', solana.confirmInFlightDrained).map(
          laneKeyOf,
        ),
      ),
      ...(create && { create }),
      ...(poolGroupId !== undefined && params.poolGroupAddress === undefined && { poolGroupId }),
      check: laneCheckOptions(params),
    },
  }
}

/** A mint, or the param error. */
function parseRemoteAddressOrThrow(at: string, value: unknown): string {
  try {
    return new PublicKey(String(value)).toBase58()
  } catch {
    throw new CCTParamsInvalidError(NAME, `${at}.tokenAddress`, 'must be a Solana mint (base58)')
  }
}

/**
 * The member entries of a token's remote tokens: chains of one family with the same token and
 * decimals share one entry (the program stores one token per chain).
 * @internal
 */
export function memberRemoteTokensOf(
  remotes: ParsedOnboardingToken['remotes'],
): PoolGroupMemberRemoteToken[] {
  const groups = new Map<string, PoolGroupMemberRemoteToken>()
  for (const r of remotes) {
    const k = `${laneFamilyOf(r.selector) ?? r.selector}:${r.token.toLowerCase()}:${r.decimals}`
    const g = groups.get(k)
    if (g) g.remoteChainSelectors.push(r.selector)
    else groups.set(k, { remoteChainSelectors: [r.selector], token: r.token, decimals: r.decimals })
  }
  return [...groups.values()]
}

/**
 * Whether a member's stored remote tokens are `remotes`, except for `pending` chains the plan still
 * lists in the transaction that creates their lanes paused (a stored one must still match).
 */
function memberMatches(
  stored: PoolGroupMemberRemoteToken[],
  remotes: ParsedOnboardingToken['remotes'],
  pending: ReadonlySet<bigint>,
) {
  const have = parseMemberChains(NAME, 'member', stored)
  const want = parseMemberChains(NAME, 'tokens', memberRemoteTokensOf(remotes))
  for (const s of have.keys()) if (!want.has(s)) return false
  for (const [s, w] of want) {
    const h = have.get(s)
    if (!h) {
      if (pending.has(s)) continue
      return false
    }
    if (!h.token.equals(w.token) || h.decimals !== w.decimals) return false
  }
  return true
}

/**
 * The `onboardToken` steps a mint still needs, or none when its 2.0 pool is registered. A registry
 * that names another pool which serves lanes is refused (S6 review M5): `setPool` to the group pool,
 * which runs before the group lanes exist and are checked, would fail those transfers and inbound
 * messages in flight.
 */
async function tokenOnboardingSteps(
  ctx: PlannerContext,
  token: ParsedOnboardingToken,
  index: number,
): Promise<TokenOnboardingStepName[]> {
  const params = tokenParams(ctx, token)
  let parsedToken
  try {
    parsedToken = parseOnboardTokenParams({ ...params, payer: ctx.payer })
  } catch (err) {
    throw underToken(err, index)
  }
  const state = await readTokenOnboardingState(ctx.chain, parsedToken)
  const poolPda = deriveTokenPoolConfigPda(ctx.ref.program, new PublicKey(token.mint))
  // a mint whose 2.0 pool is registered is onboarded: its lanes come from the pool group
  if (
    state.pool &&
    state.registry?.tokenPool?.equals(poolPda) &&
    state.registry.interfaceVersion === 2 &&
    state.registry.accountResolution === 'WithoutExtendedLookupTable'
  )
    return []
  const other = state.registry?.tokenPool
  if (other && !other.equals(poolPda) && !other.equals(PublicKey.default))
    await refuseLivePool(ctx, token, index, other, 'other')
  // this pool on interface 1: the switch to interface 2 moves its standard lanes onto the v2 path,
  // which serves a lane with no ChainConfigV2 on defaults (full finality only; its own fee and CCV
  // rules: burn_v2/processor.rs:90-91 at 7558722), before any group lane exists (S6 re-check R-major 1)
  if (state.pool && other?.equals(poolPda) && state.registry?.interfaceVersion !== 2)
    await refuseLivePool(ctx, token, index, poolPda, 'interface')
  try {
    return planTokenOnboarding(parsedToken, state).map((s) => s.name)
  } catch (err) {
    throw underToken(err, index)
  }
}

/**
 * Refuses a mint whose registry names `pool` while that pool serves lanes (or cannot be read):
 * `'other'`, another pool (`setPool` to the group pool would fail its transfers); `'interface'`,
 * this program's pool on interface 1 (the interface switch would change how its live lanes run).
 * @internal
 */
export async function refuseLivePool(
  ctx: PlannerContext,
  token: ParsedOnboardingToken,
  index: number,
  pool: PublicKey,
  kind: 'other' | 'interface' = 'other',
): Promise<void> {
  const param = `tokens[${index}].tokenAddress`
  let remotes
  try {
    remotes = await ctx.chain.getTokenPoolRemotes(pool.toBase58())
  } catch (err) {
    throw new CCTParamsInvalidError(
      NAME,
      param,
      `${token.mint}'s registry names ${kind === 'other' ? 'another pool' : 'this pool on interface 1'}, ${pool.toBase58()}, whose lanes cannot be read (${err instanceof Error ? err.message : String(err)}): moving the token to the group pool unchecked could fail live transfers, so it is refused. Read that pool, then migrate the token off it first`,
      { cause: err instanceof Error ? err : undefined },
    )
  }
  const live = Object.entries(remotes).filter(([, r]) => r.remotePools.length)
  if (live.length && kind === 'interface')
    throw new CCTParamsInvalidError(
      NAME,
      param,
      `${token.mint}'s registry names this pool on interface 1, and it serves ${live.length} lane(s) (${live.map(([n]) => n).join(', ')}): onboarding switches it to interface 2 before any group lane exists, which moves those lanes onto the v2 path (full finality only, their own fee and CCV rules) unchecked. Migrate first: check each lane on interface 2 (checkMultiTokenPoolLane) and switch it yourself (setPoolInterfaceImplementation), or stop and drain them and remove their chain configs, then onboard`,
    )
  if (live.length)
    throw new CCTParamsInvalidError(
      NAME,
      param,
      `${token.mint}'s registry names another pool, ${pool.toBase58()}, which serves ${live.length} lane(s) (${live.map(([n]) => n).join(', ')}): setPool to the group pool runs before the group lanes exist and pass the lane check, so those transfers, and inbound messages in flight, would fail. Migrate it first: stop and drain those lanes and remove their remote chain configs, then onboard`,
    )
}

/** `onboardToken`'s params for a token (no remote chains: the pool group drives the lanes). */
function tokenParams(ctx: PlannerContext, token: ParsedOnboardingToken) {
  return {
    tokenAddress: token.mint,
    poolType: token.poolType,
    poolProgramAddress: ctx.ref.program.toBase58(),
    remoteChains: [],
    ...(token.allowlist && { allowlist: token.allowlist }),
    ...(token.poolLookupTableAddress && { poolLookupTableAddress: token.poolLookupTableAddress }),
  }
}

/** Rethrows an `onboardToken` param error under `tokens[i]`. */
function underToken(err: unknown, index: number): unknown {
  if (!(err instanceof CCTParamsInvalidError)) return err
  const { param, reason } = err.context as { param: string; reason: string }
  return new CCTParamsInvalidError(NAME, `tokens[${index}].${param}`, reason, { cause: err })
}

/** The token steps of one mint, chained (each depends on the one before). */
function tokenSpecs(
  ctx: PlannerContext,
  token: ParsedOnboardingToken,
  names: TokenOnboardingStepName[],
  dependsOn: string[],
): StepSpec<Name>[] {
  const onboard = new OnboardToken()
  const params = tokenParams(ctx, token)
  let previous = dependsOn
  return names.map((op, i) => {
    const id = stepId(ctx, op, token.mint)
    const spec = specOf<Name>(
      ctx,
      {
        id,
        name: TOKEN_STEP_NAMES[op],
        operation: op,
        dependsOn: previous,
        summary: `onboardToken ${op} for ${token.mint}`,
        inputs: { ...params, authority: ctx.actor },
        writeSet: [keys.poolState(token.mint), keys.mintAuthority(token.mint)],
        guardReads: [],
        signer: { kind: 'token-admin', tokenAddress: token.mint },
      },
      i === 0
        ? {
            run: {
              generate: async (payer) => {
                const r = await onboard.generate(ctx.chain, {
                  ...params,
                  payer,
                  authority: ctx.actor,
                  ...(ctx.lookupTablePayer && { lookupTablePayer: ctx.lookupTablePayer }),
                })
                return {
                  // onboardToken builds for a wallet: under Squads, each transaction is rebuilt
                  // for the vault message, so the batcher takes it (docs review 2)
                  transactions: ctx.squads
                    ? (
                        await Promise.all(
                          r.transactions.map((tx) => squadsTokenTx(ctx, tx, r.payer, token.mint)),
                        )
                      ).flat()
                    : r.transactions.map((tx) =>
                        toPlannerTx(tx, r.payer, [token.mint], 'token-admin'),
                      ),
                  findings: [],
                  ...(r.lookupTableAddress && {
                    created: { lookupTableAddress: r.lookupTableAddress },
                  }),
                }
              },
              // the signed form runs every remaining onboardToken step of the mint at once
              execute: async (wallet, computeUnits) => {
                const r = await onboard.execute(ctx.chain, {
                  ...params,
                  wallet,
                  ...(computeUnits !== undefined && { computeUnits }),
                })
                return { hashes: r.steps.flatMap((s) => s.hashes), findings: [] }
              },
            },
          }
        : {
            // later steps of the mint are built after the earlier ones land
            evaluate: () =>
              Promise.resolve({
                reason: `waits for the earlier onboardToken steps of ${token.mint}`,
              }),
          },
    )
    previous = [id]
    return spec
  })
}

/**
 * A wallet-built `onboardToken` transaction rebuilt for a Squads vault message: its compute-budget
 * instructions dropped (the execute carries its own), its instructions packed as one item under the
 * run's `'squads-v4'` budget (vault payer, the Squads byte and lock margins, the execute's CU
 * overhead). A transaction another key must also sign keeps that signer, so the batcher hands its
 * step to that signer (`otherActorSteps`).
 */
async function squadsTokenTx(
  ctx: PlannerContext,
  tx: UnsignedSolanaTx,
  payer: string,
  mint: string,
): Promise<PoolGroupUnsignedTx[]> {
  const instructions = tx.instructions.filter(
    (ix) => !ix.programId.equals(ComputeBudgetProgram.programId),
  )
  const signerRoles: Record<string, 'token-admin'> = {}
  for (const ix of instructions)
    for (const k of ix.keys)
      if (k.isSigner && k.pubkey.toBase58() !== payer)
        signerRoles[k.pubkey.toBase58()] = 'token-admin'
  const { transactions } = await packPoolGroupTransactions({
    operation: NAME,
    chain: ctx.chain,
    payer: new PublicKey(payer),
    items: [{ tokenAddresses: [mint], instructions, signerRoles }],
    budget: {
      ...ctx.budget,
      lookupTableAddresses: [
        ...(ctx.budget?.lookupTableAddresses ?? []),
        ...(tx.lookupTables ?? []).map((t) => t.key.toBase58()),
      ],
    },
  })
  return transactions
}

/**
 * Why a Squads onboarding waits for the pool's lookup table (review R3-M1): the table must exist
 * before the vault batch that sets the pool, and is created outside it.
 * @internal
 */
export function squadsLookupTableReason(mint: string): string {
  return `${mint}'s pool needs its lookup table before setPool, and a Squads vault batch cannot create it: create_lookup_table takes a recent slot, valid for about 3 minutes, and the batch executes only after the multisig approves. Create it first from any fee payer, outside the vault (createLookupTable({ tokenAddress: '${mint}', wallet }) creates and fills it, and freezeLookupTable then removes its authority, which could otherwise deactivate and close it; or create it empty with mode 'createEmpty' and authority: the vault, and fill it from the vault with generateUnsignedAppendToLookupTable, which takes no recent slot), and pass its address as tokens[i].poolLookupTableAddress`
}

/** The chains a create adds and the sections per chain. */
const createChains = (create?: PoolGroupOnboardingCreate) =>
  new Map((create?.chains ?? []).map((c) => [c.remoteChainSelector, c]))

/** What the onboarding expansion reads from chain state (a plain value: the goldens fake it). @internal */
export type OnboardingInputs = {
  /** The pool group, records, members, lanes and pool owners. */
  state: PlanState
  /** Per mint, the `onboardToken` steps it still needs (absent: none). */
  tokenSteps: Map<string, TokenOnboardingStepName[]>
  /** The named policies: the types each carries and the chains it has records for. */
  policies: Map<number, { recordTypes: LaneRecordType[]; remoteChainSelectors: bigint[] }>
  /** The tokens' mint decimals, by mint (those that could be read). */
  mintDecimals?: Map<string, number>
  /** The program is 2h (`parity2h`): a group then lists its fee tokens before the first join (S9d). */
  parity2h?: boolean
}

/** The selectors an onboarding reads: every token's chains and the chains `create` adds. */
function onboardingSelectors(parsed: ParsedOnboarding): bigint[] {
  return [
    ...new Set([
      ...parsed.tokens.flatMap((t) => t.remotes.map((r) => r.selector)),
      ...createChains(parsed.create).keys(),
    ]),
  ]
}

/**
 * Reads what {@link expandOnboardingFrom} needs: one state read, the token steps (with the M5
 * registry check), the named policies.
 * @internal
 */
export async function readOnboardingInputs(
  ctx: PlannerContext,
  parsed: ParsedOnboarding,
): Promise<OnboardingInputs> {
  const selectors = onboardingSelectors(parsed)
  const state = await readPlanState(ctx, { selectors, mints: parsed.tokens.map((t) => t.mint) })
  const tokenSteps = new Map<string, TokenOnboardingStepName[]>()
  for (const [i, token] of parsed.tokens.entries()) {
    const names = await tokenOnboardingSteps(ctx, token, i)
    if (names.length) tokenSteps.set(token.mint, names)
  }
  const policies: OnboardingInputs['policies'] = new Map()
  if (state.group)
    for (const policyId of new Set(
      parsed.tokens.flatMap((t) => (t.policy !== undefined ? [t.policy] : [])),
    )) {
      const policy = await new GetPoolGroupPolicy().query(ctx.chain, {
        poolProgramAddress: ctx.ref.program.toBase58(),
        poolGroupAddress: ctx.ref.group.toBase58(),
        policyId,
      })
      policies.set(policyId, {
        recordTypes: policy.recordTypes,
        remoteChainSelectors: policy.remoteChainSelectors,
      })
    }
  const mintDecimals = new Map<string, number>()
  const mints = parsed.tokens.map((t) => new PublicKey(t.mint))
  const infos = await getMultipleAccountsInfoPaged(ctx.chain.connection, mints)
  mints.forEach((mint, i) => {
    const info = infos[i]
    if (!info) return
    try {
      mintDecimals.set(mint.toBase58(), unpackMint(mint, info, info.owner).decimals)
    } catch {
      // not a mint: the token steps refuse it with their own reason
    }
  })
  const stage = await poolGroupProgramStage(ctx.chain, ctx.ref.program)
  const parity2h = stageAtLeast(stage, '2h')
  requireStageFeeTokenCap(NAME, 'solana.feeTokens', stage, parsed.feeTokens)
  return { state, tokenSteps, policies, mintDecimals, parity2h }
}

/**
 * The RATE_LIMIT decimals of a group the run creates: the caller's, else the one value every token's
 * mint has (2h: a group's RATE_LIMIT counts in one decimals value; a token with other decimals needs
 * RATE_LIMIT inline or a named policy bound to its decimals).
 * @throws {@link CCTParamsInvalidError} if the tokens disagree or a mint cannot be read
 */
function createRateLimitDecimals(
  parsed: ParsedOnboarding,
  mintDecimals: ReadonlyMap<string, number> | undefined,
): number {
  if (parsed.create?.rateLimitDecimals !== undefined) return parsed.create.rateLimitDecimals
  const unread = parsed.tokens.filter((t) => !mintDecimals?.has(t.mint))
  if (unread.length || !parsed.tokens.length)
    throw new CCTParamsInvalidError(
      NAME,
      'solana.create.rateLimitDecimals',
      `pass the decimals the group's RATE_LIMIT counts in${unread.length ? ` (the mint decimals of ${unread.map((t) => t.mint).join(', ')} could not be read)` : ''}`,
    )
  const values = [...new Set(parsed.tokens.map((t) => mintDecimals!.get(t.mint)!))]
  if (values.length > 1)
    throw new CCTParamsInvalidError(
      NAME,
      'solana.create.rateLimitDecimals',
      `the tokens have different mint decimals (${parsed.tokens.map((t) => `${t.mint}: ${mintDecimals!.get(t.mint)}`).join(', ')}): a group's RATE_LIMIT counts in one decimals value, so onboard the tokens with other decimals into another group, or give them RATE_LIMIT inline or a named policy bound to their decimals, and pass rateLimitDecimals`,
    )
  return values[0]!
}

/**
 * Expands the onboarding from one state read into its steps.
 * @internal
 */
export async function expandOnboarding(
  ctx: PlannerContext,
  parsed: ParsedOnboarding,
): Promise<Expansion<Name>> {
  return expandOnboardingFrom(ctx, parsed, await readOnboardingInputs(ctx, parsed))
}

/**
 * The onboarding steps from what {@link readOnboardingInputs} read: pure and deterministic (the
 * caller's token order is kept and every chunk id is stable, so `pendingStepHashes` survive a
 * re-plan after a partial landing).
 *
 * On a chain that is already live (its record runs its driven lanes and admits the token), a lane
 * must never be materializable before it is paused (S6 review M6): the token joins without listing
 * that chain, then one pool-owner-signed transaction per member lists it, creates the lane and
 * pauses it (`admitPausedLanes`, `createLanesPaused`), the lane check runs on the real accounts, and
 * `unpausePoolGroupLanes` lifts the lane pause (an op that runs the make-live check).
 * @internal
 */
export function expandOnboardingFrom(
  ctx: PlannerContext,
  parsed: ParsedOnboarding,
  { state, tokenSteps, policies, mintDecimals, parity2h }: OnboardingInputs,
): Expansion<Name> {
  const created = createChains(parsed.create)
  // the initial roles the create step passes (one source for the step and the approver): the
  // caller's, or CONFIG_ROLE for the creator of a NEW group, which a new group's owner lacks (2g)
  const creatorRoles: Partial<Record<string, string[]>> | undefined = parsed.create?.initialRoles
    ? parsed.create.initialRoles
    : created.size > 0 && !state.group
      ? {
          CONFIG_ROLE: [
            resolvedAddress(ctx, { kind: 'pool-group-owner', on: ctx.ref.group.toBase58() }),
          ],
        }
      : undefined
  const selectors = onboardingSelectors(parsed)
  const g = ctx.ref.group
  const specs: StepSpec<Name>[] = []
  const findings: MultiTokenPoolLaneFinding[] = []
  const blocks: MultiTokenPoolPlanBlock[] = []

  // ── the pool group ──
  if (!state.group && !parsed.create)
    throw new CCTParamsInvalidError(
      NAME,
      'poolGroupAddress',
      `no pool group at ${g.toBase58()}: pass solana.create to create it`,
    )
  if (state.group && parsed.create && state.group.owner !== ctx.actor)
    throw new CCTParamsInvalidError(
      NAME,
      'solana.create',
      `the pool group at ${g.toBase58()} exists and is owned by ${state.group.owner}, not ${ctx.actor}: it may be a squatter's; pick another id`,
    )
  const missingChains = [...created.keys()].filter(
    (c) => !state.group?.remoteChainSelectors.includes(c),
  )
  let createId: string | undefined
  if (parsed.create && (!state.group || missingChains.length)) {
    createId = stepId(ctx, 'createPoolGroup')
    const c = parsed.create
    const poolGroupId = parsed.poolGroupId ?? state.group?.poolGroupId
    specs.push(
      opStep(
        ctx,
        {
          id: createId,
          name: 'createPoolGroup',
          operation: 'createPoolGroup',
          summary: state.group
            ? `add ${missingChains.length} chain(s) to the pool group`
            : `create the pool group ${g.toBase58()}`,
          writeSet: [keys.group(g), ...[...created.keys()].map((s) => keys.chain(g, s))],
          guardReads: [],
          signer: { kind: 'pool-group-owner', on: g.toBase58() },
        },
        POOL_GROUP_LIFECYCLE_OPERATIONS.createPoolGroup,
        {
          poolProgramAddress: ctx.ref.program.toBase58(),
          ...(poolGroupId && { poolGroupId }),
          ...(c.maxBpsFee !== undefined && { maxBpsFee: c.maxBpsFee }),
          ...(c.openMembership !== undefined && { openMembership: c.openMembership }),
          // a group this run creates is bound at creation (create_group): the caller's decimals,
          // or the tokens' when every mint agrees
          ...(!state.group && { rateLimitDecimals: createRateLimitDecimals(parsed, mintDecimals) }),
          ...(c.minCCVActivationDelay !== undefined && {
            minCCVActivationDelay: c.minCCVActivationDelay,
          }),
          // a new group's owner holds no role (2g): the chains it adds need CONFIG_ROLE, which the
          // run grants the creator of a NEW group unless the caller passes initialRoles; an existing
          // group's owner may have revoked it on purpose, so a resume grants nothing (review S7 m6)
          ...(creatorRoles && { initialRoles: creatorRoles }),
          ...(created.size && { initialChains: [...created.keys()] }),
          ...(ctx.budget && { budget: ctx.budget }),
        },
        {
          created: (r) => {
            const out: Record<string, string> = {}
            const id: unknown = Reflect.get(r, 'poolGroupId')
            const address: unknown = Reflect.get(r, 'poolGroupAddress')
            if (typeof id === 'string') out.poolGroupId = id
            if (typeof address === 'string') out.poolGroupAddress = address
            return out
          },
        },
      ),
    )
  }
  const afterCreate = createId ? [createId] : []

  // ── chain record sections of the chains create adds ──
  const sectionIds = new Map<bigint, string[]>()
  for (const [selector, chainInput] of created)
    // written dependencies first, whatever the input order (FEE before a long CONNECTION)
    for (const section of orderSections(chainInput.sections ?? [])) {
      const record = state.records.get(selector)
      if (record && sectionHolds(record.policy, section)) continue
      const id = stepId(ctx, 'setPoolGroupChainPolicy', selector, section.recordType)
      sectionIds.set(selector, [...(sectionIds.get(selector) ?? []), id])
      // a new record copies the group default (its finality included)
      const finality = (record?.policy ?? state.group?.defaultPolicy)?.connection.allowedFinality
      specs.push(
        sectionStep(
          ctx,
          'setPoolGroupDefaults',
          id,
          selector,
          section,
          afterCreate,
          true,
          finality,
        ),
      )
    }

  // ── per token: onboardToken's steps ──
  const lastTokenStep = new Map<string, string>()
  for (const token of parsed.tokens) {
    const names = tokenSteps.get(token.mint)
    if (!names?.length) continue
    const ts = tokenSpecs(ctx, token, names, [])
    specs.push(...ts)
    lastTokenStep.set(token.mint, ts.at(-1)!.step.id)
    // review R3-M1: under Squads the pool's lookup table is never created in the vault batch:
    // create_lookup_table takes a recent slot, valid for about 3 minutes, and a multisig approval
    // can take longer (the execute then fails, and the planned table address goes stale)
    if (ctx.squads && names.includes('setPool') && !token.poolLookupTableAddress)
      blocks.push({
        reason: squadsLookupTableReason(token.mint),
        steps: [
          stepId(
            ctx,
            names.includes('createLookupTable') ? 'createLookupTable' : 'setPool',
            token.mint,
          ),
        ],
      })
  }
  const afterToken = (mint: string) => [
    ...afterCreate,
    ...(lastTokenStep.has(mint) ? [lastTokenStep.get(mint)!] : []),
  ]

  // ── the driven-lanes pause of chains create moves out of 'off' (run-scoped id, M2) ──
  const pauseIdOf = (selector: bigint) => runScopedId(ctx, 'pausePoolGroupChainLanes', selector)
  const pauseIds = new Map<bigint, string>()
  for (const [selector, chainInput] of created) {
    if (!chainInput.laneMode) continue
    const record = state.records.get(selector)
    if (record && record.laneMode !== 'off') continue
    const id = pauseIdOf(selector)
    pauseIds.set(selector, id)
    specs.push(
      chainLanesStep(ctx, 'pausePoolGroupChainLanes', {
        selector,
        laneMode: chainInput.laneMode,
        drivenLanesPaused: true,
        dependsOn: [...afterCreate, ...(sectionIds.get(selector) ?? [])],
        summary: `move the chain record of ${selector} out of 'off' (${chainInput.laneMode}) with its driven lanes paused`,
        id,
      }),
    )
  }

  // ── exact lane set: every listed chain serves the lanes ──
  const modeOf = (selector: bigint) =>
    pauseIds.has(selector)
      ? created.get(selector)!.laneMode!
      : (state.records.get(selector)?.laneMode ?? 'off')
  for (const [i, token] of parsed.tokens.entries())
    for (const [j, r] of token.remotes.entries()) {
      const param = `tokens[${i}].remoteTokens[${j}]`
      if (!state.records.has(r.selector) && !created.has(r.selector))
        throw new CCTParamsInvalidError(
          NAME,
          param,
          `the pool group has no chain record for ${r.selector}: enable the chain first (enableMultiTokenPoolChain)`,
        )
      if (parsed.laneKind === 'linked') continue
      const mode = modeOf(r.selector)
      if (mode === 'off')
        throw new CCTParamsInvalidError(
          NAME,
          param,
          `the chain record of ${r.selector} is 'off': enable the chain first (enableMultiTokenPoolChain), so the token's driven lane can exist`,
        )
      const record = state.records.get(r.selector)
      if (mode === 'subset' && record && !recordAdmits(record, token.mint))
        throw new CCTParamsInvalidError(
          NAME,
          param,
          `the chain record of ${r.selector} admits a subset that lacks ${token.mint}, so its lane would not exist: add it with enableMultiTokenPoolChain`,
        )
    }

  // ── membership (driven) or linked lanes ──
  const laneStepOf = new Map<string, string>()
  // a running record that admits the token and has no lane for it: created paused (M6)
  const liveLane = (t: ParsedOnboardingToken, selector: bigint) => {
    const record = state.records.get(selector)
    return (
      parsed.laneKind === 'driven' &&
      !!record &&
      !pauseIds.has(selector) &&
      recordRuns(record) &&
      recordAdmits(record, t.mint) &&
      !laneOf(state, t.mint, selector)
    )
  }
  const liveOf = (t: ParsedOnboardingToken) => t.remotes.filter((r) => liveLane(t, r.selector))
  const ownerOf = (t: ParsedOnboardingToken) => state.poolOwners.get(t.mint) ?? ctx.actor
  const byOwner = new Map<string, ParsedOnboardingToken[]>()
  for (const t of parsed.tokens) byOwner.set(ownerOf(t), [...(byOwner.get(ownerOf(t)) ?? []), t])
  // the paused-creation step of each token (planned or not): its id is stable and run-scoped
  const admitIdOf = new Map<string, string>()
  for (const tokens of byOwner.values())
    for (const [t, key] of stableChunks(
      tokens,
      MEMBERS_PER_STEP,
      () => true,
      (x) => x.mint,
    ).chunkKeyOf)
      admitIdOf.set(t.mint, runScopedId(ctx, 'admitPausedLanes', key))
  // live P4-S1: a closed group's membership writes are co-signed by a CONFIG/TOKEN_MANAGER holder
  const approverOrNone = membershipApproverOf(
    ctx,
    state.group ??
      (parsed.create
        ? {
            created: {
              ...(parsed.create.openMembership !== undefined && {
                openMembership: parsed.create.openMembership,
              }),
              // the roles the create step grants: the caller's, or CONFIG_ROLE for the creator
              ...(creatorRoles && { initialRoles: creatorRoles }),
            },
          }
        : null),
  )
  const approver = approverOrNone ?? undefined
  if (parsed.laneKind === 'driven') {
    const joinIdOf = new Map<string, string>()
    for (const [i, token] of parsed.tokens.entries()) {
      const member = state.members.get(token.mint)
      if (!member) continue
      if (member.poolGroupAddress !== g.toBase58())
        throw new CCTParamsInvalidError(
          NAME,
          `tokens[${i}].tokenAddress`,
          `${token.mint} is a member of another pool group (${member.poolGroupAddress}): remove it there first`,
        )
      // a member may lack the live chains still to be listed by its paused creation
      const live = new Set(liveOf(token).map((r) => r.selector))
      if (!memberMatches(member.remoteTokens, token.remotes, live))
        throw new CCTParamsInvalidError(
          NAME,
          `tokens[${i}].remoteTokens`,
          `${token.mint} is a member already, listing other remote tokens: change them with enableMultiTokenPoolChain's remoteTokens, or remove the token first`,
        )
    }
    for (const [owner, tokens] of byOwner)
      for (const { key, items: chunk } of stableChunks(
        tokens,
        MEMBERS_PER_STEP,
        (t) => !state.members.has(t.mint),
        (t) => t.mint,
      ).chunks) {
        const id = stepId(ctx, 'joinPoolGroup', key)
        for (const t of chunk) joinIdOf.set(t.mint, id)
        const joinSigner = membershipStepSigner(ctx, owner, approver)
        // S9d minor 4: the stops of this chunk's mints the caller acknowledged (the op's list is
        // exact), each after its remote stop and inbound drain (the in-flight runbook)
        const stopped = parsed.acknowledgeStoppedLanes.filter((l) =>
          chunk.some((t) => t.mint === l.tokenAddress),
        )
        const waitIds = stopped.map((l) => {
          const w = inFlightWaits<Name>(ctx, l, {
            attested: parsed.remoteStopped.has(laneKeyOf(l)),
            drained: parsed.drained.has(laneKeyOf(l)),
            confirmRemoteParam: 'solana.confirmRemoteOutboundStopped',
            confirmDrainParam: 'solana.confirmInFlightDrained',
            what: 'the join',
          })
          specs.push(...w.specs)
          return w.drainId
        })
        // a live chain is listed later, in the transaction that creates its lane paused (M6)
        const members: PoolGroupMemberEntry[] = chunk.map((t) => {
          const live = new Set(liveOf(t).map((r) => r.selector))
          return {
            tokenAddress: t.mint,
            remoteTokens: memberRemoteTokensOf(t.remotes.filter((r) => !live.has(r.selector))),
          }
        })
        specs.push(
          opStep(
            ctx,
            {
              id,
              name: 'joinPoolGroup',
              operation: 'joinPoolGroup',
              dependsOn: [...chunk.flatMap((t) => afterToken(t.mint)), ...waitIds],
              summary: `${chunk.length} token(s) join the pool group${stopped.length ? `; stops ${stopped.length} lane(s) (rules 1, 2)` : ''}`,
              writeSet: chunk.map((t) => keys.member(t.mint)),
              guardReads: [
                ...new Set(chunk.flatMap((t) => t.remotes.map((r) => keys.chain(g, r.selector)))),
              ],
              signer: joinSigner.signer,
              progress: chunk.length,
            },
            POOL_GROUP_MEMBERSHIP_OPERATIONS.joinPoolGroup,
            {
              ...opBase(ctx),
              poolGroupMembers: members,
              ...(approver && { groupApprover: approver }),
              ...(stopped.length && { acknowledgeStoppedLanes: stopped }),
            },
            { authority: joinSigner.authority },
          ),
        )
      }
    // live chains: list, create and pause each lane in one transaction per member
    const unacknowledged: string[] = []
    for (const [, tokens] of byOwner)
      for (const { items: chunk } of stableChunks(
        tokens,
        MEMBERS_PER_STEP,
        (t) => liveOf(t).length > 0,
        (t) => t.mint,
      ).chunks) {
        const id = admitIdOf.get(chunk[0]!.mint)!
        const lanes = chunk.flatMap((t) =>
          liveOf(t).map((r) => ({ tokenAddress: t.mint, remoteChainSelector: r.selector })),
        )
        for (const l of lanes) laneStepOf.set(keys.lane(l.tokenAddress, l.remoteChainSelector), id)
        if (!parsed.acknowledgeLiveAdmission) unacknowledged.push(id)
        specs.push(
          opStep(
            ctx,
            {
              id,
              name: 'admitPausedLanes',
              operation: 'setPoolGroupMemberRemoteTokens',
              dependsOn: chunk.flatMap((t) => [
                ...(joinIdOf.has(t.mint) ? [joinIdOf.get(t.mint)!] : []),
                ...afterToken(t.mint),
              ]),
              summary: `list ${lanes.length} live lane(s) on ${chunk.length} member(s), creating each lane paused in the same transaction`,
              writeSet: [
                ...chunk.map((t) => keys.member(t.mint)),
                ...lanes.map((l) => keys.lane(l.tokenAddress, l.remoteChainSelector)),
              ],
              guardReads: [...new Set(lanes.map((l) => keys.chain(g, l.remoteChainSelector)))],
              signer: groupSigner(ctx, memberRemoteTokensGate(true)),
              progress: lanes.length,
            },
            POOL_GROUP_MEMBERSHIP_OPERATIONS.setPoolGroupMemberRemoteTokens,
            {
              ...opBase(ctx),
              upsert: chunk.map((t) => ({
                tokenAddress: t.mint,
                remoteTokens: memberRemoteTokensOf(liveOf(t)),
              })),
              createLanesPaused: true,
            },
          ),
        )
      }
    // N1: join_group refuses a group with no fee recipient, which only FEE_COLLECTOR_ROLE sets
    const joins = [...new Set(joinIdOf.values())]
    if (joins.length && !state.group?.admin.feeRecipient)
      blocks.push({
        reason:
          'the pool group has no fee recipient, so join_group refuses (GroupFeeRecipientRequired): a FEE_COLLECTOR_ROLE holder sets it with setPoolGroupFeeRecipient (the owner may grant itself FEE_COLLECTOR_ROLE first)',
        actor: groupSigner(ctx, { kind: 'role', role: 'FEE_COLLECTOR_ROLE' }),
        steps: joins,
      })
    if (unacknowledged.length)
      blocks.push({
        reason: `${unacknowledged.length} step(s) admit lanes on a chain that is already live: a live chain is never paused, so each lane is created paused with its admission and lifted after the lane check; pass solana.acknowledgeLiveAdmission: true to admit them`,
        steps: unacknowledged,
      })
    // materialize behind a chain pause: listed, admitted (now or by this plan), no lane yet
    for (const selector of selectors) {
      if (
        state.records.get(selector) &&
        !pauseIds.has(selector) &&
        recordRuns(state.records.get(selector)!)
      )
        continue
      const candidates = parsed.tokens.filter((t) => t.remotes.some((r) => r.selector === selector))
      for (const spec of materializeSteps(
        ctx,
        'materializePoolGroupLanes',
        selector,
        candidates.map((t) => t.mint),
        (m) =>
          !laneOf(state, m, selector) &&
          (pauseIds.has(selector) || recordAdmitsMint(state, selector, m)),
        (chunk) => [
          ...(pauseIds.has(selector) ? [pauseIds.get(selector)!] : []),
          ...chunk.flatMap((m) => [
            ...(joinIdOf.has(m) ? [joinIdOf.get(m)!] : []),
            ...afterToken(m),
          ]),
        ],
      )) {
        specs.push(spec)
        for (const key of spec.step.writeSet)
          if (key.startsWith('lane:')) laneStepOf.set(key, spec.step.id)
      }
    }
  } else {
    for (const selector of selectors) {
      const needs = parsed.tokens.filter((t) => t.remotes.some((r) => r.selector === selector))
      for (const t of needs) {
        const lane = laneOf(state, t.mint, selector)
        if (lane && lane.poolGroupAddress !== g.toBase58())
          throw new CCTParamsInvalidError(
            NAME,
            'tokens',
            `${t.mint} has a lane toward ${selector} that is not linked to this pool group: link it with linkPoolGroupLanes, or remove it`,
          )
      }
      const linkedByOwner = new Map<string, ParsedOnboardingToken[]>()
      for (const t of needs)
        linkedByOwner.set(ownerOf(t), [...(linkedByOwner.get(ownerOf(t)) ?? []), t])
      for (const [owner, tokens] of linkedByOwner)
        for (const { key, items: chunk } of stableChunks(
          tokens,
          MEMBERS_PER_STEP,
          (t) => !laneOf(state, t.mint, selector),
          (t) => t.mint,
        ).chunks) {
          const id = stepId(ctx, 'initPoolGroupLanes', selector, key)
          for (const t of chunk) laneStepOf.set(keys.lane(t.mint, selector), id)
          const initSigner = membershipStepSigner(ctx, owner, approver)
          specs.push(
            opStep(
              ctx,
              {
                id,
                name: 'initPoolGroupLanes',
                operation: 'initPoolGroupLanes',
                dependsOn: chunk.flatMap((t) => afterToken(t.mint)),
                summary: `create ${chunk.length} linked lane(s) toward ${selector}`,
                writeSet: chunk.map((t) => keys.lane(t.mint, selector)),
                guardReads: [keys.chain(g, selector)],
                signer: initSigner.signer,
                progress: chunk.length,
              },
              POOL_GROUP_LANE_OPERATIONS.initPoolGroupLanes,
              {
                ...opBase(ctx),
                ...(approver && { groupApprover: approver }),
                remoteChainSelector: selector,
                lanes: chunk.map((t) => {
                  const r = t.remotes.find((x) => x.selector === selector)!
                  return {
                    tokenAddress: t.mint,
                    remoteTokenAddress: r.token,
                    remoteTokenDecimals: r.decimals,
                    remotePoolAddresses: t.remotePoolAddresses,
                  }
                }),
                // every type from the group chain record (its RemotePool trusts the record's pools)
                typeSource: {
                  connection: 'default',
                  remotePool: 'default',
                  fee: 'default',
                  destOverhead: 'default',
                  rateLimit: 'default',
                  security: 'default',
                },
              },
              { authority: initSigner.authority },
            ),
          )
        }
    }
  }

  // ── policies ──
  for (const [policyId, policy] of policies) {
    const carried: LaneRecordType[] = policy.recordTypes
    for (const selector of selectors) {
      const tokens = parsed.tokens.filter(
        (t) => t.policy === policyId && t.remotes.some((r) => r.selector === selector),
      )
      if (!tokens.length) continue
      if (!policy.remoteChainSelectors.includes(selector))
        throw new CCTParamsInvalidError(
          NAME,
          `tokens[${parsed.tokens.indexOf(tokens[0]!)}].policy`,
          `policy ${policyId} has no chain record for ${selector}: run enableMultiTokenPoolChain with policy ${policyId} first`,
        )
      const lanes = tokens.map((t) => {
        const current = laneOf(state, t.mint, selector)?.typeSource ?? null
        return {
          mint: t.mint,
          owner: ownerOf(t),
          current,
          done: assignmentHolds(current, policyId, carried),
        }
      })
      const todo = lanes.filter((l) => !l.done)
      if (!todo.length) continue
      if (carried.includes('security'))
        findings.push(
          ...securityCopiedFindings(
            todo.map((l) => ({ tokenAddress: l.mint, remoteChainSelector: selector })),
            policyId,
          ),
        )
      specs.push(
        ...assignSteps(ctx, 'assignPoolGroupLanePolicies', {
          selector,
          policyId,
          carried,
          lanes,
          dependsOn: (chunk) =>
            chunk.flatMap((m) => {
              const s = laneStepOf.get(keys.lane(m, selector))
              return s ? [s] : []
            }),
        }),
      )
    }
  }

  // ── check, then lift this run's pauses ──
  const writes = specs.filter((s) => s.run).map((s) => s.step.id)
  const allLanes = parsed.tokens.flatMap((t) =>
    t.remotes.map((r) => ({ tokenAddress: t.mint, remoteChainSelector: r.selector })),
  )
  const check = checkStep<Name>(ctx, 'checkLanes', allLanes, writes, parsed.check)
  specs.push(check)
  if (parsed.unpause) {
    // chain pauses: from create in this plan, or from an earlier step of this run (enable)
    for (const selector of selectors) {
      const record = state.records.get(selector)
      const pausedNow =
        pauseIds.has(selector) || (record?.laneMode !== 'off' && record?.drivenLanesPaused)
      if (!pausedNow) continue
      const unpauseStepId = runScopedId(ctx, 'unpausePoolGroupChainLanes', selector)
      const decision = unpauseDecision({
        pauseStepIds: [pauseIdOf(selector)],
        pausePlanned: pauseIds.has(selector) ? [pauseIdOf(selector)] : [],
        unpauseStepId,
        landed: ctx.landed,
        what: `the driven lanes of ${selector}`,
        ...(record && { onChain: chainPausedAsSet(record) }),
      })
      if (!decision.lift) {
        blocks.push(decision.block)
        continue
      }
      specs.push(
        chainLanesStep(ctx, 'unpausePoolGroupChainLanes', {
          selector,
          drivenLanesPaused: false,
          acknowledgeLiveAdmission: allLanes.filter((l) => l.remoteChainSelector === selector),
          dependsOn: [check.step.id, ...decision.dependsOn],
          summary: `lift the driven-lanes pause of ${selector} this run set`,
          id: unpauseStepId,
        }),
      )
    }
    // lane pauses this run's paused creation set (M6)
    if (parsed.laneKind === 'driven')
      for (const t of parsed.tokens) {
        const admitId = admitIdOf.get(t.mint)!
        const planned = specs.some((s) => s.step.id === admitId)
        const selectorsToLift = t.remotes
          .map((r) => r.selector)
          .filter((c) => {
            const record = state.records.get(c)
            if (!record || pauseIds.has(c) || !recordRuns(record)) return false
            if (liveLane(t, c)) return true
            const lane = laneOf(state, t.mint, c)
            return !!lane && lane.kind === 'driven' && lane.pausedOutbound && lane.pausedInbound
          })
        if (!selectorsToLift.length) continue
        const unpauseStepId = runScopedId(ctx, 'unpausePoolGroupLanes', t.mint)
        const existing = selectorsToLift.flatMap((c) => {
          const lane = laneOf(state, t.mint, c)
          return lane ? [lane] : []
        })
        const unsettled = existing
          .map((l) => lanePausedAsCreated(l, g))
          .find((x): x is { ok: false; reason: string } => !x.ok)
        const decision = unpauseDecision({
          pauseStepIds: [admitId],
          pausePlanned: planned ? [admitId] : [],
          unpauseStepId,
          landed: ctx.landed,
          what: `the lanes of ${t.mint} toward ${selectorsToLift.join(', ')}`,
          onChain: unsettled ?? { ok: true },
        })
        if (!decision.lift) {
          blocks.push(decision.block)
          continue
        }
        specs.push(
          laneUnpauseStep(ctx, 'unpausePoolGroupLanes', {
            mint: t.mint,
            owner: state.poolOwners.get(t.mint),
            selectors: selectorsToLift,
            dependsOn: [check.step.id, ...decision.dependsOn],
            id: unpauseStepId,
          }),
        )
      }
  }

  // S9d (2h group 3, G6): the group lists its fee tokens before the first join, so a leave sweeps
  // members' fees in them (default the router's enabled billing tokens; FEE_COLLECTOR_ROLE)
  const joins = specs.filter((sp) => ['joinPoolGroup', 'initPoolGroupLanes'].includes(sp.step.name))
  const v3 = state.group ? state.group.version >= 3 : !!parsed.create
  // S9d M3: a version-2 registry holds its list already (an empty one is a value)
  const writeFees = feeTokensToWrite(state.group?.registry, parsed.feeTokens, false)
  if (parity2h && v3 && joins.length && !writeFees && !state.group?.registry?.feeTokens.length)
    findings.push(noFeeTokensFinding(g.toBase58()))
  if (parity2h && v3 && joins.length && writeFees) {
    if (Array.isArray(parsed.feeTokens) && !parsed.feeTokens.length)
      findings.push(noFeeTokensFinding(g.toBase58()))
    const id = stepId(ctx, 'setPoolGroupFeeTokens')
    specs.push(
      opStep(
        ctx,
        {
          id,
          name: 'setPoolGroupFeeTokens',
          operation: 'setPoolGroupFeeTokens',
          dependsOn: afterCreate,
          summary: `list the fee tokens a leave sweeps (${Array.isArray(parsed.feeTokens) ? parsed.feeTokens.join(', ') || 'none' : "the router's enabled billing tokens"}) before the first join`,
          writeSet: [keys.registry(g)],
          guardReads: [keys.group(g)],
          signer: groupSigner(ctx, { kind: 'role', role: 'FEE_COLLECTOR_ROLE' }),
        },
        POOL_GROUP_FEE_TOKEN_OPERATIONS.setPoolGroupFeeTokens,
        { ...opBase(ctx), feeTokens: parsed.feeTokens },
      ),
    )
    for (const j of joins) j.step.dependsOn = [...new Set([...j.step.dependsOn, id])]
  }
  // review minor 3: a closed group no one can approve for blocks its membership writes
  const membership = specs
    .filter((sp) => ['joinPoolGroup', 'initPoolGroupLanes'].includes(sp.step.name))
    .map((sp) => sp.step.id)
  if (approverOrNone === null && membership.length)
    blocks.push({
      reason:
        'the pool group is closed and no one holds CONFIG_ROLE or TOKEN_MANAGER_ROLE, so no one can co-sign its membership writes (group_approver): grant one of them (grantPoolGroupRole), or open membership',
      actor: groupSigner(ctx, { kind: 'role', role: 'CONFIG_ROLE' }),
      steps: membership,
    })
  // M2: on a 2h program every pre-2h group is unbound until bindPoolGroupRateLimitDecimals runs;
  // link/init with RATE_LIMIT from the group, join and materialize refuse it meanwhile
  const frozen = specs
    .filter((sp) =>
      [
        'joinPoolGroup',
        'initPoolGroupLanes',
        // review S8b m5: a link with RATE_LIMIT from the group is frozen alike
        'linkPoolGroupLanes',
        'materializePoolGroupLanes',
      ].includes(sp.step.name),
    )
    .map((sp) => sp.step.id)
  if (state.group && state.group.parity.rateLimitDecimals === null && frozen.length)
    blocks.push({
      reason:
        "rateLimitDecimalsUnbound: the pool group's RATE_LIMIT decimals are not bound (a group created before program 2h), so joins and lane creations refuse it (RateLimitDecimalsUnbound): bind them with bindPoolGroupRateLimitDecimals first",
      actor: groupSigner(ctx, policyRole('RATE_LIMIT_ROLE')),
      steps: frozen,
    })
  // review S8b m4: a mint whose decimals differ from the group's binding (bound, or the explicit
  // create.rateLimitDecimals of a new group) is refused by joins and lane creations
  // (InvalidRateLimitPolicyDecimals)
  const binding = state.group
    ? state.group.parity.rateLimitDecimals
    : parsed.create?.rateLimitDecimals
  const mismatched =
    binding === null || binding === undefined
      ? []
      : parsed.tokens.filter((t) => {
          const d = mintDecimals?.get(t.mint)
          return d !== undefined && d !== binding
        })
  if (mismatched.length && frozen.length)
    blocks.push({
      reason: `rateLimitDecimalsMismatch: the pool group's RATE_LIMIT counts in ${binding} decimals, but ${mismatched.map((t) => `${t.mint} has ${mintDecimals!.get(t.mint)}`).join(', ')}, so its joins and lane creations refuse it (InvalidRateLimitPolicyDecimals): onboard those tokens into a group bound to their decimals, or give them RATE_LIMIT inline`,
      steps: frozen,
    })
  if (state.group?.parity.bindingSession && frozen.length)
    blocks.push({
      reason:
        'rateLimitBindingSession: a RATE_LIMIT decimals binding session is open on the pool group, which freezes joins and lane creations (RateLimitBindingInProgress): finish or cancel it first',
      steps: frozen,
    })
  const blockedBy = mergeBlocks(blocks)
  return {
    specs,
    ...(blockedBy && { blockedBy }),
    findings,
    observedAt: state.slot,
    ...(state.group
      ? { poolGroupId: state.group.poolGroupId }
      : parsed.poolGroupId
        ? { poolGroupId: parsed.poolGroupId }
        : {}),
    poolGroupAddress: g.toBase58(),
  }
}

/** Whether the record of `selector` admits `mint` now. */
function recordAdmitsMint(state: PlanState, selector: bigint, mint: string): boolean {
  const record = state.records.get(selector)
  return !!record && recordAdmits(record, mint)
}

/**
 * Whether a chain record still holds the driven-lanes pause as a pause step left it: out of `'off'`
 * with the driven lanes paused (the `onChain` input of `unpauseDecision`). The record keeps no
 * author, so a pause re-set by someone else after this run's lift is caught by the landed unpause
 * id instead. @internal
 */
export function chainPausedAsSet(
  record: GetPoolGroupChainResult,
): { ok: true } | { ok: false; reason: string } {
  if (record.laneMode === 'off') return { ok: false, reason: "the record is back in 'off'" }
  if (!record.drivenLanesPaused) return { ok: false, reason: 'its driven lanes are not paused' }
  return { ok: true }
}

/** A `set_group_chain_policy` step (detached from the group default: the caller set the values). @internal */
export function sectionStep<N extends string>(
  ctx: PlannerContext,
  name: N,
  id: string,
  selector: bigint,
  section: PoolGroupSectionUpdate,
  dependsOn: string[],
  detach = true,
  currentFinality?: FinalityAllowed,
): StepSpec<N> {
  return opStep(
    ctx,
    {
      id,
      name,
      operation: 'setPoolGroupChainPolicy',
      dependsOn,
      summary: `write ${section.recordType} of the chain record of ${selector}`,
      writeSet: [keys.chain(ctx.ref.group, selector)],
      guardReads: [],
      signer: groupSigner(ctx, sectionGate(section, detach, currentFinality)),
    },
    POOL_GROUP_CHAIN_OPERATIONS.setPoolGroupChainPolicy,
    {
      ...opBase(ctx),
      remoteChainSelector: selector,
      section,
      ...(detach && { detachFromPoolGroupDefault: true }),
    },
  )
}

/** The pool group PDA of an id under a program. @internal */
export const poolGroupOf = (program: PublicKey, id: string) =>
  poolGroupPdas.group(program, new PublicKey(id))
