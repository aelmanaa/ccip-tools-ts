import { Buffer } from 'buffer'

import { type IdlTypes, BN } from '@coral-xyz/anchor'
import {
  type AccountInfo,
  type AddressLookupTableAccount,
  type PublicKey,
  type TransactionInstruction,
  SYSVAR_CLOCK_PUBKEY,
} from '@solana/web3.js'

import type { LaneRecordType } from '../../../../chain.ts'
import type { BurnmintTokenPoolGroups } from '../../../../solana/idl/pool-groups-224494d/BURN_MINT_TOKEN_POOL.ts'
import type { SolanaChain } from '../../../../solana/index.ts'
import {
  deriveTokenPoolChainConfigOverridePda,
  deriveTokenPoolChainConfigV2Pda,
} from '../../../../solana/token-pool.ts'
import {
  SIMULATION_PAYER,
  getMultipleAccountsInfoPaged,
  simulateTransaction,
} from '../../../../solana/utils.ts'
import {
  CCTDataDecodeError,
  CCTOperationUnsupportedError,
  CCTParamsInvalidError,
} from '../../../errors.ts'
import { decodeRemoteAddress } from '../../../remote-address.ts'
import {
  deriveTokenPoolChainConfigPda,
  deriveTokenPoolConfigPda,
} from '../../programs/token-pool.ts'
import {
  type PoolGroupClassSourceByte,
  decodePoolGroupIdlAccount,
  poolStateAllowListLen,
  poolStateDecimals,
  readStateGroupTail,
  stateTailPause,
} from '../accounts.ts'
import { toBigInt } from '../decode.ts'
import {
  type PoolGroupLaneState,
  type Unread,
  OVERRIDE_GROUP_RATE_LIMITED,
  attachPoolGroupLaneRecords,
  attachPoolGroupLaneToken,
  clockUnixTimestamp,
  decodePoolGroupLaneBase,
  isUnread,
  laneCcvSync,
  laneFailsClosed,
  laneFailsClosedFtf,
  laneFormat,
  lanePauses,
  laneRateLimitBinding,
  laneRemoteLegacy,
  poolGroupLaneRecordKeys,
  poolGroupLaneTokenKeys,
} from '../lane.ts'
import { laneOnMintCopy } from '../mint-ccv.ts'
import { createPoolGroupProgram, hasParity2h } from '../program.ts'
import {
  type GetPoolGroupLaneResult,
  type PoolGroupClassSource,
  type PoolGroupPolicyClass,
  POOL_GROUP_POLICY_CLASSES,
} from '../types.ts'
import {
  decodeOwned,
  decodeOwnedData,
  isViewRefusal,
  orThrow,
  simulationRefused,
} from './common.ts'
import { tokenSlotOf } from './token-membership.ts'

const deriveV2 = (state: PoolGroupLaneState): PublicKey =>
  deriveTokenPoolChainConfigV2Pda(state.program, state.selector, state.mint)

/** Simulations of a lane listing in flight at once. */
const SIMULATION_CONCURRENCY = 4

/**
 * The policy id of each named record's `Policy`, read in one paged call (none when no lane names
 * one).
 * @throws {@link CCTDataDecodeError} if a lane names a `Policy` that does not exist or is not the
 *   program's: inconsistent on-chain state
 * @internal
 */
export async function readPolicyIds(
  chain: SolanaChain,
  states: readonly PoolGroupLaneState[],
): Promise<Map<string, number>> {
  const policies = new Map<string, { policy: PublicKey; program: PublicKey }>()
  for (const state of states)
    for (const { policy } of state.named.values())
      policies.set(policy.toBase58(), { policy, program: state.program })
  const ids = new Map<string, number>()
  if (!policies.size) return ids
  const entries = [...policies.values()]
  const accounts = await getMultipleAccountsInfoPaged(
    chain.connection,
    entries.map((e) => e.policy),
  )
  accounts.forEach((account, i) => {
    const { policy, program } = entries[i]!
    const decoded =
      account?.owner.equals(program) &&
      decodePoolGroupIdlAccount('policy', account.data, policy.toBase58())
    if (!decoded)
      throw new CCTDataDecodeError(policy.toBase58(), {
        context: { reason: "a lane's policy slot names this Policy, which does not exist" },
      })
    ids.set(policy.toBase58(), decoded.policyId)
  })
  return ids
}

/** A stored source in public form: a named slot with its policy account and id. */
function publicSource(
  state: PoolGroupLaneState,
  source: PoolGroupClassSourceByte,
  policyIds: ReadonlyMap<string, number>,
): PoolGroupClassSource {
  if (source.kind !== 'policy') return source
  const named = state.named.get(source.slot)!
  return {
    kind: 'policy',
    slot: source.slot,
    policyAddress: named.policy.toBase58(),
    policyId: policyIds.get(named.policy.toBase58())!,
  }
}

/** Each class's source, with the named records' policy accounts and ids. @internal */
export function classSources(
  state: PoolGroupLaneState,
  policyIds: ReadonlyMap<string, number>,
): Record<PoolGroupPolicyClass, PoolGroupClassSource> | null {
  const ext = state.ext
  if (!ext) return null
  const out = {} as Record<PoolGroupPolicyClass, PoolGroupClassSource>
  for (const cls of POOL_GROUP_POLICY_CLASSES)
    out[cls] = publicSource(state, ext.classSource[cls], policyIds)
  return out
}

/** Each type's source (2h; revision 0 derived), in public form. @internal */
export function typeSources(
  state: PoolGroupLaneState,
  policyIds: ReadonlyMap<string, number>,
): Record<LaneRecordType, PoolGroupClassSource> | null {
  const ext = state.ext
  if (!ext) return null
  const at = (type: LaneRecordType) => publicSource(state, ext.typeSource[type], policyIds)
  return {
    connection: at('connection'),
    remotePool: at('remotePool'),
    rateLimit: at('rateLimit'),
    fee: at('fee'),
    destOverhead: at('destOverhead'),
    security: at('security'),
  }
}

/** The mint's pool `State` and the lane's FTF override, as one paged read returned them. */
type LaneAccounts2h = {
  state: AccountInfo<Buffer> | null
  override: AccountInfo<Buffer> | null
}

/** The 2h lane facts (§2.5): tail revision, type sources, own-pool flags, token pause, FTF override. */
function lane2hFields(
  state: PoolGroupLaneState,
  policyIds: ReadonlyMap<string, number>,
  accounts: LaneAccounts2h,
  ownPools: string[],
) {
  const where = `the lane of ${state.mint.toBase58()} toward ${state.selector}`
  const ext = state.ext
  if (!accounts.state)
    throw new CCTDataDecodeError(where, { context: { reason: "the mint's pool State is missing" } })
  const stateData = decodeOwnedData(
    accounts.state,
    deriveTokenPoolConfigPda(state.program, state.mint),
    state.program,
  )
  const tail = readStateGroupTail(stateData, poolStateAllowListLen(stateData))
  // an unexplained tail (48 bytes, slack): the token pause is unknown, never "none" (S8c m4)
  if (tail.layout === 'invalid')
    throw new CCTDataDecodeError(where, {
      context: {
        reason: `the mint's pool State carries ${tail.extraBytes} bytes past its standard length that no known tail explains, so its token pause cannot be read`,
      },
    })
  const override = accounts.override
    ? decodeOwned(
        'chainConfigOverride',
        accounts.override,
        deriveTokenPoolChainConfigOverridePda(state.program, state.selector, state.mint),
        state.program,
      )
    : null
  const bit = (mask: number, i: number) => i < 32 && ((mask >>> i) & 1) === 1
  const legacy = laneRemoteLegacy(state, orThrow(laneFormat(state), where))
  const failsClosed = orThrow(laneFailsClosed(state), where)
  const ftf = orThrow(laneFailsClosedFtf(state), where)
  const failure = (d: 'outbound' | 'inbound') => {
    const f = failsClosed.find((x) => x.directions.includes(d))
    return f ? { code: f.code, reason: f.reason } : null
  }
  const trusted = ext?.trustedPoolsSource
    ? publicSource(state, ext.trustedPoolsSource, policyIds)
    : null
  return {
    extRevision: ext ? ext.extRevision : null,
    typeSource: typeSources(state, policyIds),
    trustedPoolsSource: trusted && trusted.kind !== 'inline' ? trusted : null,
    ownPools: ownPools.map((address, i) => ({
      address,
      // revision 1: the stored flag (it round-trips into an inline `remotePools` write); before,
      // what the lane's legacy rule accepts from it
      allowLegacyPoolDataOnReceive:
        ext && ext.extRevision >= 1 ? bit(ext.ownPoolLegacy, i) : legacy.own(i),
      copiedByMigration: !!ext && bit(ext.ownPoolCopied, i),
    })),
    inlineHook: ext?.inlineHook ?? null,
    membership: tokenSlotOf(tail).slot,
    memberCounted: !!ext?.memberCounted,
    tokenPause: stateTailPause(tail),
    tokenDecimals: poolStateDecimals(stateData),
    rateLimitDecimals: laneRateLimitBinding(state) ?? null,
    parityCutover: !!state.groupChain?.record.parityCutover,
    ftfOverride: !override
      ? ('missing' as const)
      : override.version === OVERRIDE_GROUP_RATE_LIMITED
        ? ('governed' as const)
        : ('standard' as const),
    ftfOverridePaidByLane: !!ext?.ftfOverridePaidByLane,
    rateLimitProofSession: ext?.rateLimitProofSession ?? 0,
    failsClosed: { outbound: failure('outbound'), inbound: failure('inbound') },
    failsClosedFtf: { outbound: ftf.outbound ?? null, inbound: ftf.inbound ?? null },
  }
}

/** What `observe_lane_group` returns: what a lane applies per class, as the program resolves it. @internal */
type IdlLaneGroupObservation = IdlTypes<BurnmintTokenPoolGroups>['LaneGroupObservation']

/** The fields 2h appended to `LaneGroupObservation`: a 2g program returns none of them. */
const OBSERVATION_FIELDS_2H = [
  'extRevision',
  'typeSource',
  'trustedPoolsSource',
  'ownPoolLegacy',
  'rateLimitProofSession',
  'inlineHook',
  'tokenPauseGroup',
  'tokenPausedOutbound',
  'tokenPausedInbound',
  'tokenDecimals',
  'rateLimitDecimals',
  'parityCutover',
] as const satisfies readonly (keyof IdlLaneGroupObservation)[]

/**
 * `observe_lane_group`'s return value; the 2h fields are `undefined` when a 2g program answered
 * (its return data ends before them).
 * @internal
 */
export type LaneGroupObservation = Omit<
  IdlLaneGroupObservation,
  (typeof OBSERVATION_FIELDS_2H)[number]
> &
  Partial<Pick<IdlLaneGroupObservation, (typeof OBSERVATION_FIELDS_2H)[number]>>

/**
 * Drops the 2h fields of an observation a 2g program returned: decoded over padding they would read
 * as zero, which is a value, not an absence (review S8a minor 7). A program whose stage cannot be
 * probed (no program data) keeps them.
 */
async function observationOfStage(
  chain: SolanaChain,
  program: PublicKey,
  observation: IdlLaneGroupObservation,
): Promise<LaneGroupObservation> {
  let is2h = true
  try {
    is2h = await hasParity2h(chain, program)
  } catch (err) {
    if (!(err instanceof CCTOperationUnsupportedError)) throw err
  }
  if (is2h) return observation
  const out: LaneGroupObservation = { ...observation }
  for (const field of OBSERVATION_FIELDS_2H) delete out[field]
  return out
}

/**
 * A write's simulated post-state, to read a lane as the write leaves it: the accounts it changes
 * (read in place of the chain's) and the write itself (run before a view in one simulation).
 * @internal
 */
export type PoolGroupPostState = {
  /** Accounts as the simulated write leaves them, by address. */
  overlay: ReadonlyMap<string, AccountInfo<Buffer> | null>
  /** The write's instructions, in order. */
  instructions: readonly TransactionInstruction[]
  /** The write's fee payer. */
  payer: PublicKey
  /** Lookup tables the write compiles with. */
  lookupTables?: AddressLookupTableAccount[]
}

/**
 * Room for the trailing zero bytes the runtime drops from return data: the observation is decoded
 * from its prefix, so zeros past its end are never read.
 */
const RETURN_DATA_PADDING = 2048

/**
 * Simulates `observe_lane_group` with the lane's group and named records: the effective fee config,
 * pauses and buckets as of now under the configs the lane applies.
 * @returns The observation; `undefined` when the program refuses the view on a standard lane (a
 *   program without pool groups).
 * @throws {@link CCTOperationUnsupportedError} if the program refuses it on a linked or driven lane,
 *   which only a pool-groups program writes: a real failure, never an absent value
 * @throws the RPC's errors, unchanged
 * @internal
 */
export async function observeLane(
  operation: string,
  chain: SolanaChain,
  state: PoolGroupLaneState,
  post?: PoolGroupPostState,
): Promise<LaneGroupObservation | undefined> {
  const program = createPoolGroupProgram(chain, state.program)
  const remaining = [
    ...(state.groupChain ? [state.groupChain.address] : []),
    ...[...state.named.values()].map((n) => n.address),
  ].map((pubkey) => ({ pubkey, isSigner: false, isWritable: false }))
  const view = program.methods
    .observeLaneGroup({
      remoteChainSelector: new BN(state.selector.toString()),
      mint: state.mint,
    })
    .accountsStrict({
      chainConfig: state.chainConfig.address,
      chainConfigV2: state.v2?.address ?? deriveV2(state),
      chainConfigOverride: deriveTokenPoolChainConfigOverridePda(
        state.program,
        state.selector,
        state.mint,
      ),
      // 2h: the mint's pool `State` (its token pause and decimals); a 2g program takes it as an
      // ignored remaining account, so the same view works on both
      state: deriveTokenPoolConfigPda(state.program, state.mint),
    })
    .remainingAccounts(remaining)
  try {
    // the view alone, or after the write (the write's instructions, then the view, in one
    // simulation); the return data is the last instruction's (the view). Decoded from its prefix
    // over padding, never by Anchor's exact view decode: a 2g program returns the shorter 2g
    // observation, whose 2h fields then read zero (S8 §1.4 note 6)
    const result = await simulateTransaction(chain, {
      payerKey: post?.payer ?? SIMULATION_PAYER,
      instructions: [...(post?.instructions ?? []), await view.instruction()],
      ...(post?.lookupTables && { addressLookupTableAccounts: post.lookupTables }),
    })
    // the return data field, else the last `Program return:` log line (as Anchor's view reads it)
    const logged = result.logs
      ?.findLast((l) => l.startsWith('Program return: '))
      ?.slice('Program return: '.length)
      .split(' ')
    const ret =
      result.returnData ??
      (logged?.length === 2 ? { programId: logged[0]!, data: [logged[1]!, 'base64'] } : null)
    if (ret?.programId !== state.program.toBase58())
      throw new CCTDataDecodeError(state.program.toBase58(), {
        context: {
          reason: `observe_lane_group${post ? ' after the write' : ''} returned ${ret ? `data from ${ret.programId}` : 'no data'}`,
        },
      })
    const raw = Buffer.from(ret.data[0], 'base64')
    return await observationOfStage(
      chain,
      state.program,
      program.coder.types.decode<IdlLaneGroupObservation>(
        'LaneGroupObservation',
        Buffer.concat([raw, Buffer.alloc(RETURN_DATA_PADDING)]),
      ),
    )
  } catch (err) {
    if (err instanceof CCTDataDecodeError) throw err
    if (state.kind === 'standard' && isViewRefusal(err)) return undefined
    return simulationRefused(operation, err, 'observe_lane_group')
  }
}

/** The lane's buckets as of now, from {@link observeLane}; only linked and driven lanes. */
async function observeBuckets(
  operation: string,
  chain: SolanaChain,
  state: PoolGroupLaneState,
): Promise<GetPoolGroupLaneResult['rateLimits']> {
  if (state.kind === 'standard') return undefined
  const view = (await observeLane(operation, chain, state))!
  return {
    inbound: toBigInt(view.inboundRateLimit.tokens),
    outbound: toBigInt(view.outboundRateLimit.tokens),
    ...(view.ftfInboundRateLimit && {
      fastFinalityInbound: toBigInt(view.ftfInboundRateLimit.tokens),
    }),
    ...(view.ftfOutboundRateLimit && {
      fastFinalityOutbound: toBigInt(view.ftfOutboundRateLimit.tokens),
    }),
  }
}

/** One lane in public form, from its state, policy ids and observed buckets. */
function toLaneResult(
  state: PoolGroupLaneState,
  policyIds: ReadonlyMap<string, number>,
  rateLimits: GetPoolGroupLaneResult['rateLimits'],
  accounts: LaneAccounts2h,
): GetPoolGroupLaneResult {
  const where = `the lane of ${state.mint.toBase58()} toward ${state.selector}`
  const { remote } = state.chainConfig.base
  const ext = state.ext
  const ccvCopy = orThrow(laneCcvSync(state), where)
  const decode = (bytes: Uint8Array) => decodeRemoteAddress(Buffer.from(bytes), state.selector)
  const { admitted, ...pauses } = lanePauses(state)
  const ownRemotePools = remote.poolAddresses.map((p) => decode(p.address))
  return {
    tokenAddress: state.mint.toBase58(),
    remoteChainSelector: state.selector,
    kind: state.kind,
    poolGroupAddress: ext?.poolGroupAddress ?? null,
    classSource: classSources(state, policyIds),
    ...pauses,
    poolDataFormat: orThrow(laneFormat(state), where),
    uid: ext?.uid ?? null,
    ...(state.kind === 'driven' && ext && { memberIndex: ext.memberIndex, admitted }),
    ccvCopy,
    ...(ext && { ccvFromMint: laneOnMintCopy(ext) }),
    remoteToken: decode(remote.tokenAddress.address),
    remoteTokenDecimals: remote.decimals,
    ownRemotePools,
    ...lane2hFields(state, policyIds, accounts, ownRemotePools),
    ...(rateLimits && { rateLimits }),
  }
}

/** A lane to read: its mint and remote chain, with its `ChainConfigV2` when already in hand. */
export type PoolGroupLaneRequest = {
  mint: PublicKey
  selector: bigint
  /** The lane's `ChainConfigV2`, when a listing already returned it. */
  v2?: AccountInfo<Buffer> | null
}

/**
 * Reads the states of many lanes of `program` in a few paged calls, all at one point: their
 * `ChainConfig`s (and `ChainConfigV2`s not in hand), then every group chain record and named record
 * they link to, each once, with the cluster clock.
 * @returns Each lane's state, `null` when it has no `ChainConfig`, or why it cannot be read.
 * @internal
 */
export async function readPoolGroupLaneStates(
  chain: SolanaChain,
  program: PublicKey,
  lanes: readonly PoolGroupLaneRequest[],
  { overlay }: { overlay?: ReadonlyMap<string, AccountInfo<Buffer> | null> } = {},
): Promise<(PoolGroupLaneState | null | Unread)[]> {
  // `overlay`: accounts as a simulated write leaves them, read in place of the chain's
  const read = async (keys: PublicKey[]) => {
    const infos = await getMultipleAccountsInfoPaged(chain.connection, keys)
    return keys.map((k, i) => {
      const o = overlay?.get(k.toBase58())
      return o !== undefined ? o : infos[i]
    })
  }
  const keys = lanes.flatMap(({ mint, selector, v2 }) => [
    deriveTokenPoolChainConfigPda(program, selector, mint),
    ...(v2 === undefined || overlay
      ? [deriveTokenPoolChainConfigV2Pda(program, selector, mint)]
      : []),
  ])
  const accounts = await read(keys)
  let at = 0
  const states = lanes.map(({ mint, selector, v2 }) => {
    const cc = accounts[at++]
    const v2Account = v2 === undefined || overlay ? accounts[at++] : v2
    return decodePoolGroupLaneBase(program, mint, selector, cc, v2Account)
  })
  const recordKeys = states.map((s) => (s && !isUnread(s) ? poolGroupLaneRecordKeys(s) : null))
  const addresses = new Map<string, PublicKey>()
  recordKeys.forEach((k, i) => {
    const state = states[i]
    if (!state || isUnread(state) || isUnread(k)) return
    const token = poolGroupLaneTokenKeys(state)
    // an unlinked lane: its mint State only (S9c: rule 1 of the membership rules reads its slot)
    if (!k) {
      addresses.set(token.state.toBase58(), token.state)
      return
    }
    // a linked lane's mint State (decimals, token pause) and FTF override, read with its records
    for (const a of [
      k.gcpAddress,
      ...k.entries.map((e) => e.address),
      token.state,
      token.override,
      k.syncAddress,
    ])
      addresses.set(a.toBase58(), a)
  })
  if (!addresses.size) return states.map((s, i) => (isUnread(recordKeys[i]) ? recordKeys[i]! : s))
  const list = [...addresses.values()]
  const [clock, ...infos] = await read([SYSVAR_CLOCK_PUBKEY, ...list])
  const now = clockUnixTimestamp(clock)
  const byAddress = new Map(list.map((a, i) => [a.toBase58(), infos[i] ?? null]))
  return states.map((state, i) => {
    const k = recordKeys[i] ?? null
    if (state === null || isUnread(state)) return state
    if (isUnread(k)) return k
    if (k === null) return attachPoolGroupLaneToken(state, byAddress)
    if (isUnread(now)) return now
    const attached = attachPoolGroupLaneRecords(state, k, byAddress, now)
    return isUnread(attached) ? attached : attachPoolGroupLaneToken(attached, byAddress)
  })
}

/**
 * Reads many lanes of `program` in public form (marker, tail, admission, CCV sync, buckets): the
 * accounts in a few paged calls ({@link readPoolGroupLaneStates}), the bucket simulations of linked
 * and driven lanes at most {@link SIMULATION_CONCURRENCY} at a time.
 * @param opts - `skipMissing`: leave out a lane with no `ChainConfig` instead of refusing it.
 * @throws {@link CCTParamsInvalidError} if a lane has no `ChainConfig` (without `skipMissing`)
 * @throws {@link CCTDataDecodeError} if its accounts are not as the program writes them
 * @throws {@link CCTOperationUnsupportedError} if the program refuses a lane's bucket simulation
 * @internal
 */
export async function readPoolGroupLanes(
  operation: string,
  chain: SolanaChain,
  program: PublicKey,
  lanes: readonly PoolGroupLaneRequest[],
  { skipMissing = false }: { skipMissing?: boolean } = {},
): Promise<GetPoolGroupLaneResult[]> {
  const read = await readPoolGroupLaneStates(chain, program, lanes)
  const states = read.flatMap((r, i) => {
    const { mint, selector } = lanes[i]!
    if (r === null && skipMissing) return []
    if (r === null)
      throw new CCTParamsInvalidError(
        operation,
        'remoteChainSelector',
        `${mint.toBase58()} has no lane toward ${selector} on ${program.toBase58()}`,
      )
    return [orThrow(r, `the lane of ${mint.toBase58()} toward ${selector}`)]
  })
  const policyIds = await readPolicyIds(chain, states)
  const buckets: GetPoolGroupLaneResult['rateLimits'][] = new Array(states.length)
  let next = 0
  await Promise.all(
    Array.from({ length: Math.min(SIMULATION_CONCURRENCY, states.length) }, async () => {
      while (next < states.length) {
        const i = next++
        buckets[i] = await observeBuckets(operation, chain, states[i]!)
      }
    }),
  )
  // each lane's mint State (token pause, decimals) and FTF override, in one paged read
  const extra = await getMultipleAccountsInfoPaged(
    chain.connection,
    states.flatMap((s) => [
      deriveTokenPoolConfigPda(program, s.mint),
      deriveTokenPoolChainConfigOverridePda(program, s.selector, s.mint),
    ]),
  )
  return states.map((state, i) =>
    toLaneResult(state, policyIds, buckets[i], {
      state: extra[2 * i] ?? null,
      override: extra[2 * i + 1] ?? null,
    }),
  )
}

/**
 * Reads one lane of `program` in public form (marker, tail, admission, CCV sync, buckets).
 * @throws {@link CCTParamsInvalidError} if the lane has no `ChainConfig`
 * @throws {@link CCTDataDecodeError} if its accounts are not as the program writes them
 * @throws {@link CCTOperationUnsupportedError} if the program refuses the bucket simulation
 * @internal
 */
export async function readPoolGroupLane(
  operation: string,
  chain: SolanaChain,
  program: PublicKey,
  mint: PublicKey,
  selector: bigint,
): Promise<GetPoolGroupLaneResult> {
  const [lane] = await readPoolGroupLanes(operation, chain, program, [{ mint, selector }])
  return lane!
}
