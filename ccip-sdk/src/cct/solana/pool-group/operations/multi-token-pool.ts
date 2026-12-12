/**
 * The shared multi-token pool reads on Solana: `getMultiTokenPoolLane`, `checkMultiTokenPoolLane`
 * and `getMultiTokenPoolTransferQuote`, with the params and results of `cct/multi-token-pool.ts`, and
 * `checkPoolGroupSnapshot`.
 *
 * @packageDocumentation
 */

import { PublicKey } from '@solana/web3.js'

import { encodeFinality } from '../../../../extra-args.ts'
import type { SolanaChain } from '../../../../solana/index.ts'
import type { UnsignedSolanaTx } from '../../../../solana/types.ts'
import { CCTParamsInvalidError } from '../../../errors.ts'
import {
  type CheckMultiTokenPoolLaneParams,
  type GetMultiTokenPoolTransferQuoteParams,
  type MultiTokenPoolLane,
  type MultiTokenPoolLaneCheckResult,
  type MultiTokenPoolLaneParams,
  type MultiTokenPoolSnapshot,
  type MultiTokenPoolSnapshotCheck,
  type MultiTokenPoolTransferQuote,
  parseMultiTokenPoolSnapshot,
  serializeMultiTokenPoolSnapshot,
} from '../../../multi-token-pool.ts'
import { SolanaQuery } from '../../query.ts'
import {
  U32_MAX,
  U64_MAX,
  parseOptionalPublicKey,
  parsePublicKey,
  resolveExistingPoolProgram,
  validateBigInt,
  validateInteger,
} from '../../validate.ts'
import { checkSolanaMultiTokenPoolLane } from '../multi-token-pool-check.ts'
import {
  type ParsedSolanaLaneKey,
  quoteSolanaMultiTokenPoolTransfer,
  readSolanaMultiTokenPoolLane,
} from '../multi-token-pool-lane.ts'
import { poolGroupTransactionsHash } from '../snapshot.ts'
import type { CheckPoolGroupSnapshotParams } from '../types.ts'
import { parseLiveCheck } from '../write-operation.ts'
import type { PoolGroupLiveCheckOptions } from '../write-types.ts'
import { type ParsedPoolGroupRef, parsePoolGroupRef, validateSelector } from './common.ts'

const DIRECTIONS: readonly unknown[] = ['outbound', 'inbound']

/**
 * Parses the shared lane params on Solana: the mint, the selector and the optional pool program
 * (`poolAddress`). `evm` (`evm.registryAddress`) is EVM-only.
 * @throws {@link CCTParamsInvalidError} if a param is invalid
 */
function parseLaneKey(operation: string, params: MultiTokenPoolLaneParams): ParsedSolanaLaneKey {
  // the EVM block and its deprecated top-level field, from a JS caller (the type has neither)
  for (const param of ['evm', 'registryAddress'])
    if (Reflect.get(params, param) !== undefined)
      throw new CCTParamsInvalidError(
        operation,
        param,
        "is EVM-only: on Solana pass poolAddress (the pool program), or omit it to use the program of the mint's pool",
      )
  const program = parseOptionalPublicKey(operation, 'poolAddress', params.poolAddress)
  return {
    ...(program && { program }),
    mint: parsePublicKey(operation, 'tokenAddress', params.tokenAddress),
    selector: validateSelector(operation, 'remoteChainSelector', params.remoteChainSelector),
  }
}

/** The pool program of a lane: `poolAddress`, or the program of the mint's existing pool. */
const programOf = (operation: string, chain: SolanaChain, key: ParsedSolanaLaneKey) =>
  resolveExistingPoolProgram(operation, chain, key.mint, key.program)

/** Reads the family-neutral view of one lane (same params and result as on EVM). */
export class GetMultiTokenPoolLane extends SolanaQuery<
  MultiTokenPoolLaneParams,
  MultiTokenPoolLane,
  ParsedSolanaLaneKey
> {
  readonly name = 'getMultiTokenPoolLane'

  /** @throws {@link CCTParamsInvalidError} if a param is invalid */
  protected prepare(params: MultiTokenPoolLaneParams): ParsedSolanaLaneKey {
    return parseLaneKey(this.name, params)
  }

  /** Reads the lane as its transfer paths resolve it, on the pool program of the mint. */
  protected async read(chain: SolanaChain, key: ParsedSolanaLaneKey): Promise<MultiTokenPoolLane> {
    const program = await programOf(this.name, chain, key)
    return (await readSolanaMultiTokenPoolLane(this.name, chain, program, key.mint, key.selector))
      .lane
  }
}

type ParsedCheck = { key: ParsedSolanaLaneKey; params: CheckMultiTokenPoolLaneParams }

/** Runs the lane check on one Solana lane, locally and on the remote side. */
export class CheckMultiTokenPoolLane extends SolanaQuery<
  CheckMultiTokenPoolLaneParams,
  MultiTokenPoolLaneCheckResult,
  ParsedCheck
> {
  readonly name = 'checkMultiTokenPoolLane'

  /** @throws {@link CCTParamsInvalidError} if a param is invalid */
  protected prepare(params: CheckMultiTokenPoolLaneParams): ParsedCheck {
    const key = parseLaneKey(this.name, params)
    if (params.expectOpen !== undefined) {
      if (!Array.isArray(params.expectOpen))
        throw new CCTParamsInvalidError(this.name, 'expectOpen', 'must be an array')
      params.expectOpen.forEach((d, i) => {
        if (!DIRECTIONS.includes(d))
          throw new CCTParamsInvalidError(
            this.name,
            `expectOpen[${i}]`,
            "must be 'outbound' or 'inbound'",
          )
      })
    }
    for (const name of ['minDestGasOverhead', 'maxTransferFeeBps'] as const)
      if (params[name] !== undefined) validateInteger(this.name, name, params[name], 0, U32_MAX)
    if (params.getChain !== undefined && typeof params.getChain !== 'function')
      throw new CCTParamsInvalidError(this.name, 'getChain', 'must be a function')
    if (params.remoteAttestations !== undefined && !Array.isArray(params.remoteAttestations))
      throw new CCTParamsInvalidError(this.name, 'remoteAttestations', 'must be an array')
    const budget = params.lockBudget
    if (budget?.extraAccounts !== undefined)
      validateInteger(this.name, 'lockBudget.extraAccounts', budget.extraAccounts, 0, 256)
    if (budget?.feeToken !== undefined)
      parsePublicKey(this.name, 'lockBudget.feeToken', budget.feeToken)
    return { key, params }
  }

  /** Reads the lane, its pool and the remote side, and evaluates every rule. */
  protected async read(
    chain: SolanaChain,
    { key, params }: ParsedCheck,
  ): Promise<MultiTokenPoolLaneCheckResult> {
    const program = await programOf(this.name, chain, key)
    return checkSolanaMultiTokenPoolLane(this.name, chain, params, { ...key, program })
  }
}

type ParsedQuote = {
  key: ParsedSolanaLaneKey & { feeToken?: PublicKey }
  params: GetMultiTokenPoolTransferQuoteParams
}

/** Quotes a transfer by simulating `get_pool_fee` with the lane's pool group records. */
export class GetMultiTokenPoolTransferQuote extends SolanaQuery<
  GetMultiTokenPoolTransferQuoteParams,
  MultiTokenPoolTransferQuote,
  ParsedQuote
> {
  readonly name = 'getMultiTokenPoolTransferQuote'

  /** @throws {@link CCTParamsInvalidError} if a param is invalid */
  protected prepare(params: GetMultiTokenPoolTransferQuoteParams): ParsedQuote {
    const key = parseLaneKey(this.name, params)
    validateBigInt(this.name, 'amount', params.amount, 0n, U64_MAX)
    if (params.finality !== undefined) {
      try {
        encodeFinality(params.finality)
      } catch {
        throw new CCTParamsInvalidError(
          this.name,
          'finality',
          "must be 'finalized', 'safe' or a block depth",
        )
      }
    }
    const feeToken = parseOptionalPublicKey(this.name, 'feeToken', params.feeToken)
    return { key: { ...key, ...(feeToken && { feeToken }) }, params }
  }

  /** Simulates `get_pool_fee` on the lane's accounts. */
  protected async read(
    chain: SolanaChain,
    { key, params }: ParsedQuote,
  ): Promise<MultiTokenPoolTransferQuote> {
    const program = await programOf(this.name, chain, key)
    return quoteSolanaMultiTokenPoolTransfer(this.name, chain, params, { ...key, program })
  }
}

/**
 * One proposal transaction, as the snapshot check takes it: its instructions and the addresses of
 * the lookup tables it compiles with (a whole-set writer above 24 records needs its record table to
 * fit, so the re-check judges with it too). @internal
 */
export type PoolGroupProposalTx = Pick<UnsignedSolanaTx, 'instructions'> & {
  lookupTableAddresses: string[]
}

/** One op's snapshot re-check (`PoolGroupWriteOperation.recheck`). */
type PoolGroupRecheck = (
  chain: SolanaChain,
  ref: ParsedPoolGroupRef,
  snapshot: MultiTokenPoolSnapshot,
  transactions: readonly PoolGroupProposalTx[],
  liveCheck?: PoolGroupLiveCheckOptions,
) => Promise<MultiTokenPoolSnapshotCheck>

/** A module's write ops, by name, each with its re-check. */
type RecheckTable = Record<string, { recheck: PoolGroupRecheck }>

/**
 * The re-checks of `names`, from the module `load` imports on first use (the write ops import this
 * module's neighbours).
 */
const lazyRechecks = (names: readonly string[], load: () => Promise<RecheckTable>) =>
  names.map((name) => {
    const recheck: PoolGroupRecheck = async (...args) => (await load())[name]!.recheck(...args)
    return [name, recheck] as const
  })

/**
 * The re-checks of the Solana ops that build snapshots, by operation name: each re-reads what its
 * snapshot recorded and re-runs its guard on the exact transactions, in order.
 * @internal
 */
export const POOL_GROUP_SNAPSHOT_RECHECKS: ReadonlyMap<string, PoolGroupRecheck> = new Map([
  ...lazyRechecks(
    ['setMultiTokenPoolRouter', 'setPoolGroupMemberRmn'],
    async () => (await import('./router-rmn.ts')).POOL_GROUP_MEMBER_STATE_OPERATIONS,
  ),
  ...lazyRechecks(
    [
      'createPoolGroup',
      'grantPoolGroupRole',
      'revokePoolGroupRole',
      'renouncePoolGroupRole',
      'migratePoolGroup',
      'setPoolGroupFeeRecipient',
      'setPoolGroupSettings',
      'transferPoolGroupOwnership',
      'acceptPoolGroupOwnership',
      'cancelPoolGroupOwnershipTransfer',
      'changePoolGroupAdminDelay',
      'rollbackPoolGroupAdminDelay',
      'renouncePoolGroupOwnership',
    ],
    async () => (await import('./lifecycle.ts')).POOL_GROUP_LIFECYCLE_OPERATIONS,
  ),
  ...lazyRechecks(
    [
      'addPoolGroupChain',
      'removePoolGroupChain',
      'setPoolGroupChainPolicy',
      'inheritPoolGroupDefault',
      'setPoolGroupDefault',
    ],
    async () => (await import('./chains.ts')).POOL_GROUP_CHAIN_OPERATIONS,
  ),
  ...lazyRechecks(
    [
      'createPoolGroupPolicy',
      'closePoolGroupPolicy',
      'initPoolGroupPolicyChainRecord',
      'closePoolGroupPolicyChainRecord',
      'editPoolGroupPolicyChainRecord',
      'setPoolGroupPolicyDefault',
      'assignPoolGroupLanePolicies',
      'resetPoolGroupLaneBuckets',
    ],
    async () => (await import('./policies.ts')).POOL_GROUP_POLICY_OPERATIONS,
  ),
  ...lazyRechecks(
    ['setPoolGroupPause', 'setPoolGroupChainPause', 'setPoolGroupLanePause'],
    async () => (await import('./pauses.ts')).POOL_GROUP_PAUSE_OPERATIONS,
  ),
  ...lazyRechecks(
    [
      'migratePoolGroupRecords',
      'migratePoolGroupLanes',
      'initPoolGroupLaneFtfBuckets',
      'stampPoolGroupLaneRateLimits',
      'setPoolGroupParityCutover',
      'clearPoolGroupRecordLegacyPools',
    ],
    async () => (await import('./migration.ts')).POOL_GROUP_MIGRATION_OPERATIONS,
  ),
  ...lazyRechecks(
    ['setPoolGroupRateLimitDecimals'],
    async () => (await import('./binding.ts')).POOL_GROUP_BINDING_OPERATIONS,
  ),
  ...lazyRechecks(
    ['setPoolGroupTokenPause'],
    async () => (await import('./token-pause.ts')).POOL_GROUP_TOKEN_PAUSE_OPERATIONS,
  ),
  ...lazyRechecks(
    ['filePoolGroupExitNotice', 'closePoolGroupExitNotice', 'releasePoolGroupLeftSlot'],
    async () => (await import('./group-exit.ts')).POOL_GROUP_EXIT_OPERATIONS,
  ),
  ...lazyRechecks(
    ['sweepPoolGroupFeeClaim', 'releasePoolGroupFeeClaim', 'withdrawPoolGroupFeeEscrow'],
    async () => (await import('./fee-claim-exits.ts')).POOL_GROUP_FEE_CLAIM_OPERATIONS,
  ),
  ...lazyRechecks(
    ['setPoolGroupProviders', 'provePoolGroupLaneUid'],
    async () => (await import('./providers.ts')).POOL_GROUP_PROVIDER_OPERATIONS,
  ),
  ...lazyRechecks(
    ['setPoolGroupPolicyRemotePoolEntry', 'setPoolGroupSendBudget'],
    async () => (await import('./record-entries.ts')).POOL_GROUP_RECORD_OPERATIONS,
  ),
  ...lazyRechecks(
    ['setPoolGroupFence', 'syncPoolGroupRecords'],
    async () => (await import('./group-sync.ts')).POOL_GROUP_FENCE_OPERATIONS,
  ),
  ...lazyRechecks(
    ['syncPoolGroupMemberCCVs'],
    async () => (await import('./member-ccvs.ts')).POOL_GROUP_MEMBER_CCV_OPERATIONS,
  ),
  ...lazyRechecks(
    ['assignPoolGroupMemberPolicies', 'resyncPoolGroupMemberLanes', 'setPoolGroupPolicyChainLanes'],
    async () => (await import('./member-policies.ts')).POOL_GROUP_MEMBER_POLICY_OPERATIONS,
  ),
  ...lazyRechecks(
    [
      'schedulePoolGroupCCVs',
      'activatePoolGroupCCVsNow',
      'setPoolGroupAllowDroppingDefaultCCVs',
      'resetPoolGroupPolicySecurity',
      'syncPoolGroupCCVs',
      'syncPoolGroupPolicyCCVs',
    ],
    async () => (await import('./security.ts')).POOL_GROUP_SECURITY_OPERATIONS,
  ),
  ...lazyRechecks(
    [
      'createPoolGroupAllowlist',
      'applyPoolGroupListUpdates',
      'transferPoolGroupListAdmin',
      'acceptPoolGroupListAdmin',
      'setPoolGroupHookConfig',
      'setPoolGroupPolicyEngine',
      'flipPoolGroupEngineScope',
    ],
    async () => (await import('./hook-writes.ts')).POOL_GROUP_HOOK_OPERATIONS,
  ),
  ...lazyRechecks(
    [
      'linkPoolGroupLanes',
      'unlinkPoolGroupLanes',
      'initPoolGroupLanes',
      'setPoolGroupLanePoolData',
    ],
    async () => (await import('./lanes.ts')).POOL_GROUP_LANE_OPERATIONS,
  ),
  ...lazyRechecks(
    ['joinPoolGroup', 'setPoolGroupMemberRemoteTokens', 'closePoolGroupMembers'],
    async () => (await import('./membership.ts')).POOL_GROUP_MEMBERSHIP_OPERATIONS,
  ),
  ...lazyRechecks(
    ['setPoolGroupFeeTokens'],
    async () => (await import('./fee-tokens.ts')).POOL_GROUP_FEE_TOKEN_OPERATIONS,
  ),
  ...lazyRechecks(
    ['bindPoolGroupMembers', 'detachPoolGroupMemberLanes'],
    async () => (await import('./bind-members.ts')).POOL_GROUP_BIND_OPERATIONS,
  ),
  ...lazyRechecks(
    ['withdrawPoolGroupMemberFeeTokens', 'setPoolGroupMemberLaneInline'],
    async () => (await import('./member-admin.ts')).POOL_GROUP_MEMBER_ADMIN_OPERATIONS,
  ),
  ...lazyRechecks(
    ['setPoolGroupChainLanes', 'materializePoolGroupLanes', 'closePoolGroupLanes'],
    async () => (await import('./driven-lanes.ts')).POOL_GROUP_DRIVEN_LANE_OPERATIONS,
  ),
])

/**
 * The lookup-table addresses one proposal transaction carries: its `lookupTables` (an unsigned
 * transaction's, read by their `key`, so a table from another copy of web3.js or a plain
 * `{ key }` counts) and its `lookupTableAddresses` (a Squads transaction's), each once.
 * @throws {@link CCTParamsInvalidError} if an entry is not a public key
 */
function proposalLookupTableAddresses(operation: string, param: string, tx: unknown): string[] {
  const out = new Set<string>()
  const tables: unknown = typeof tx === 'object' && tx ? Reflect.get(tx, 'lookupTables') : undefined
  const addresses: unknown =
    typeof tx === 'object' && tx ? Reflect.get(tx, 'lookupTableAddresses') : undefined
  for (const [name, list, keyOf] of [
    [
      'lookupTables',
      tables,
      (t: unknown) => (typeof t === 'object' && t ? Reflect.get(t, 'key') : t),
    ],
    ['lookupTableAddresses', addresses, (t: unknown) => t],
  ] as const) {
    if (list === undefined) continue
    if (!Array.isArray(list))
      throw new CCTParamsInvalidError(operation, `${param}.${name}`, 'must be an array')
    list.forEach((t: unknown, i) => {
      // a PublicKey of any web3.js copy (its toBase58); any other object is refused as not a key
      const key: unknown = keyOf(t)
      const text: unknown =
        key instanceof PublicKey
          ? key.toBase58()
          : typeof key === 'object' &&
              key &&
              'toBase58' in key &&
              typeof key.toBase58 === 'function'
            ? String(key.toBase58())
            : key
      out.add(parsePublicKey(operation, `${param}.${name}[${i}]`, text).toBase58())
    })
  }
  return [...out]
}

/**
 * The proposal's transactions: `transaction`, or `transactions` (every transaction of the write, in
 * order); each must carry instructions, and keeps the lookup tables it compiles with.
 * @throws {@link CCTParamsInvalidError} if neither or both are given, or one has no instructions
 */
export function proposalTransactions(
  operation: string,
  params: CheckPoolGroupSnapshotParams,
): PoolGroupProposalTx[] {
  const one = params.transaction !== undefined
  if (one === (params.transactions !== undefined))
    throw new CCTParamsInvalidError(
      operation,
      'transaction',
      "pass exactly one of transaction and transactions (the proposal's transactions, in order)",
    )
  const list: unknown[] = one
    ? [params.transaction]
    : Array.isArray(params.transactions)
      ? params.transactions
      : []
  if (!list.length)
    throw new CCTParamsInvalidError(operation, 'transactions', 'must be a non-empty array')
  return list.map((tx, i) => {
    const param = one ? 'transaction' : `transactions[${i}]`
    const instructions = (tx as Partial<PoolGroupProposalTx> | undefined)?.instructions
    if (!Array.isArray(instructions) || !instructions.length)
      throw new CCTParamsInvalidError(
        operation,
        param,
        "must be a proposal's unsigned transaction, with its instructions",
      )
    return {
      instructions,
      lookupTableAddresses: proposalLookupTableAddresses(operation, param, tx),
    }
  })
}

type ParsedSnapshot = ParsedPoolGroupRef & {
  snapshot: MultiTokenPoolSnapshot
  transactions: PoolGroupProposalTx[]
  liveCheck?: PoolGroupLiveCheckOptions
}

/** Re-reads the values a snapshot recorded and reports which moved. */
export class CheckPoolGroupSnapshot extends SolanaQuery<
  CheckPoolGroupSnapshotParams,
  MultiTokenPoolSnapshotCheck,
  ParsedSnapshot
> {
  readonly name = 'checkPoolGroupSnapshot'

  /**
   * Checks the snapshot's shape and hash (the canonical round trip, as on EVM) and that a Solana
   * pool-group op built it.
   * @throws {@link CCTParamsInvalidError} if the ref or the snapshot is invalid
   */
  protected prepare(params: CheckPoolGroupSnapshotParams): ParsedSnapshot {
    let snapshot: MultiTokenPoolSnapshot
    try {
      snapshot = parseMultiTokenPoolSnapshot(serializeMultiTokenPoolSnapshot(params.snapshot))
    } catch (cause) {
      throw new CCTParamsInvalidError(
        this.name,
        'snapshot',
        cause instanceof CCTParamsInvalidError
          ? `is not the snapshot an op returned: ${String(cause.context.reason)}`
          : 'is not a snapshot',
        { cause: cause instanceof Error ? cause : undefined },
      )
    }
    const transactions = proposalTransactions(this.name, params)
    if (poolGroupTransactionsHash(transactions) !== snapshot.calldataHash)
      throw new CCTParamsInvalidError(
        this.name,
        params.transactions !== undefined ? 'transactions' : 'transaction',
        "covers other instructions than the snapshot: pass the snapshot returned with these transactions, and a multi-transaction write's transactions all, in order",
      )
    if (!POOL_GROUP_SNAPSHOT_RECHECKS.has(snapshot.operation))
      throw new CCTParamsInvalidError(
        this.name,
        'snapshot',
        `was built by ${snapshot.operation}, which is not a Solana pool-group op that builds snapshots, so the state it recorded cannot be re-read`,
      )
    const liveCheck = parseLiveCheck(this.name, params)
    return {
      ...parsePoolGroupRef(this.name, params),
      snapshot,
      transactions,
      ...(liveCheck && { liveCheck }),
    }
  }

  /** Reads the pool group, then runs the building op's re-check. */
  protected async read(
    chain: SolanaChain,
    ref: ParsedSnapshot,
  ): Promise<MultiTokenPoolSnapshotCheck> {
    // each re-check reads the group itself (a create proposal's group does not exist yet)
    return POOL_GROUP_SNAPSHOT_RECHECKS.get(ref.snapshot.operation)!(
      chain,
      ref,
      ref.snapshot,
      ref.transactions,
      ref.liveCheck,
    )
  }
}
