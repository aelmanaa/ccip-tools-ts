/**
 * The 2h migration ops (S8 §2.4): the permissionless `migrate_records`, `migrate_lanes` and
 * `init_lane_ftf_buckets`, the owner's one-way `set_parity_cutover`, and the post-cutover
 * `clear_record_legacy_pools` (chainlink-ccip-solana-2h 5c9cfb9
 * `burnmint-token-pool/src/instructions/groups/migrate_2h.rs`, `lanes.rs:219-268`). Every op re-reads
 * the state it writes, so a step someone else already ran (they are permissionless) is skipped.
 *
 * @packageDocumentation
 */

import { Buffer } from 'buffer'

import { BN } from '@coral-xyz/anchor'
import {
  type AccountMeta,
  type TransactionInstruction,
  PublicKey,
  SystemProgram,
} from '@solana/web3.js'

import type { SolanaChain } from '../../../../solana/index.ts'
import {
  deriveTokenPoolChainConfigOverridePda,
  deriveTokenPoolChainConfigV2Pda,
} from '../../../../solana/token-pool.ts'
import { getMultipleAccountsInfoPaged } from '../../../../solana/utils.ts'
import { CCTParamsInvalidError } from '../../../errors.ts'
import type { MultiTokenPoolLaneFinding } from '../../../multi-token-pool.ts'
import { decodeRemoteAddress } from '../../../remote-address.ts'
import type { SolanaGenerateParams } from '../../operation.ts'
import { deriveTokenPoolChainConfigPda } from '../../programs/token-pool.ts'
import { validateInteger } from '../../validate.ts'
import {
  type GroupAccount,
  type PoolGroupLaneExt,
  LANE_FLAG_RATE_LIMIT_SYNCED,
  decodePoolGroupChainConfigV2,
  poolGroupPdas,
  poolGroupRecordView,
} from '../accounts.ts'
import { POOL_GROUP_POLICY_TYPES, decodeParity, toBigInt } from '../decode.ts'
import { flagWriterMetas, isFencedGroup } from '../fence.ts'
import { lanesByChain } from '../follow-ups.ts'
import {
  type IdlPolicySections,
  type PoolGroupLaneState,
  isMembershipCode,
  isUnread,
  laneFailsClosedFtf,
  laneSectionsFor,
} from '../lane.ts'
import { createPoolGroupProgram, requireStage, stageAtLeast } from '../program.ts'
import { isMigrated, isParityGroup, policyRole, requireGate } from '../roles.ts'
import type { PoolGroupLaneKey } from '../types.ts'
import {
  type PoolGroupWritePlan,
  type StagedPoolGroupWrite,
  PoolGroupWriteOperation,
} from '../write-operation.ts'
import type {
  ClearPoolGroupRecordLegacyPoolsParams,
  ClearPoolGroupRecordLegacyPoolsResult,
  InitPoolGroupLaneFtfBucketsParams,
  InitPoolGroupLaneFtfBucketsResult,
  MigratePoolGroupLanesParams,
  MigratePoolGroupLanesResult,
  MigratePoolGroupRecordsParams,
  MigratePoolGroupRecordsResult,
  PoolGroupFollowUp,
  PoolGroupGuardOptions,
  PoolGroupLaneConversion,
  PoolGroupLaneMigrationCase,
  PoolGroupRateLimitTarget,
  SetPoolGroupParityCutoverParams,
  SetPoolGroupParityCutoverResult,
  StampPoolGroupLaneRateLimitsParams,
  StampPoolGroupLaneRateLimitsResult,
} from '../write-types.ts'
import {
  type ParsedPoolGroupRef,
  decodeOwned,
  listPoolGroupMembers,
  parseTokenAddresses,
  readPoolGroup,
  validateSelector,
} from './common.ts'
import { listPoolGroupLaneRequests } from './get-pool-group-lane.ts'
import { type PoolGroupLaneRequest, readPoolGroupLaneStates } from './lane.ts'
import { bindingSessionOf } from './parity-guards.ts'
import { readMemberMemberships, registryView } from './token-membership.ts'
import {
  type ParsedGroupWrite,
  type PoolGroupBuild,
  LOOKUP_TABLE_MAX_ADDRESSES,
  bigField,
  decodeOne,
  eventAccounts,
  everyLane,
  field,
  fittedItems,
  laneId,
  parseGroupWrite,
  parseLaneKeys,
  proposalBase,
  requireMigratedRecords,
  sealLanes,
  sealedLaneKeys,
  signerRole,
  uniqueKeys,
  unsealLanes,
} from './write-common.ts'

/**
 * Lanes per `migrate_lanes` transaction, measured on the Devnet fork (S8d,
 * `migration-batches.fork.test.ts`, 6 real lanes plus copies, no named record): 1 lane 27.7k CU
 * and 428 B, 6 lanes 86k CU / 758 B, 10 lanes 151k CU / 1,022 B, 12 lanes 184k CU / 1,154 B, 14
 * lanes over 1,232 B; no heap failure up to 12. 10 stays under the 200k CU of a wallet that adds
 * its own compute budget and leaves room for the named records a batch passes (32 B each) and a
 * budget instruction; the packer still fits each transaction by bytes and simulation.
 */
export const MIGRATE_LANES_PER_TRANSACTION = 10

/** `MAX_LINKED_LANE_OWN_POOLS`: own pools a linked lane may hold. @internal */
export const MAX_LINKED_LANE_OWN_POOLS = 32

const meta = (pubkey: PublicKey, isWritable: boolean): AccountMeta => ({
  pubkey,
  isSigner: false,
  isWritable,
})

/**
 * Refuses a group that is not version 3 (2h): the 2h writers load a v3 `Group`.
 * @throws {@link CCTParamsInvalidError} naming `migratePoolGroup`
 * @internal
 */
export function requireParityGroup(operation: string, group: Pick<GroupAccount, 'version'>): void {
  if (!isParityGroup(group))
    throw new CCTParamsInvalidError(
      operation,
      'poolGroupAddress',
      `the pool group is at version ${group.version} (2h needs version 3): run migratePoolGroup (permissionless) first`,
    )
}

/** The mints of `ChainConfigV2` accounts (a proposal names the lanes by them). */
async function mintsOfLanes(
  operation: string,
  chain: SolanaChain,
  v2s: readonly PublicKey[],
): Promise<PublicKey[]> {
  const infos = await getMultipleAccountsInfoPaged(chain.connection, [...v2s])
  return v2s.map((address, i) => {
    const info = infos[i]
    if (!info)
      throw new CCTParamsInvalidError(
        operation,
        'transactions',
        `no ChainConfigV2 at ${address.toBase58()}`,
      )
    return new PublicKey(decodePoolGroupChainConfigV2(info.data, address.toBase58()).mint)
  })
}

/** The lanes an op names, or every lane of the group on the chain (`getProgramAccounts`). */
async function laneRequestsOf(
  operation: string,
  chain: SolanaChain,
  ref: ParsedPoolGroupRef,
  selector: bigint,
  mints: readonly PublicKey[] | undefined,
): Promise<PoolGroupLaneRequest[]> {
  if (mints) return mints.map((mint) => ({ mint, selector }))
  return listPoolGroupLaneRequests(
    operation,
    chain,
    { program: ref.program, group: ref.group, selector },
    { fix: 'pass tokenAddresses explicitly' },
  )
}

/** A lane's key. */
const keyOf = (s: { mint: PublicKey; selector: bigint }): PoolGroupLaneKey => ({
  tokenAddress: s.mint.toBase58(),
  remoteChainSelector: s.selector,
})

/** Every named `Policy` a lane tail's type sources name (each once). @internal */
export function namedTypePolicies(ext: Pick<PoolGroupLaneExt, 'typeSource' | 'policySlots'>) {
  const out: string[] = []
  for (const type of POOL_GROUP_POLICY_TYPES) {
    const source = ext.typeSource[type]
    if (source.kind !== 'policy') continue
    const policy = ext.policySlots[source.slot]
    if (policy && !out.includes(policy)) out.push(policy)
  }
  return out
}

// ─── migrate_records ─────────────────────────────────────────────────────────────────────────

type ParsedRecords = ParsedGroupWrite & { policyIds: number[] | 'all'; group: boolean }

/** Migrates a group's chain records and named policies to version 2 (`migrate_records`). */
export class MigratePoolGroupRecords extends PoolGroupWriteOperation<
  MigratePoolGroupRecordsParams,
  ParsedRecords,
  MigratePoolGroupRecordsResult
> {
  readonly name = 'migratePoolGroupRecords'

  /** @throws {@link CCTParamsInvalidError} if a param is invalid */
  protected override prepare(
    params: SolanaGenerateParams<MigratePoolGroupRecordsParams>,
  ): ParsedRecords {
    const ids = params.policyIds ?? 'all'
    if (ids !== 'all') {
      if (!Array.isArray(ids))
        throw new CCTParamsInvalidError(this.name, 'policyIds', "must be an array or 'all'")
      ids.forEach((id, i) => validateInteger(this.name, `policyIds[${i}]`, id, 0, 0xffff_ffff))
    }
    if (params.group !== undefined && typeof params.group !== 'boolean')
      throw new CCTParamsInvalidError(this.name, 'group', 'must be a boolean')
    return {
      ...parseGroupWrite(this.name, params),
      policyIds: ids === 'all' ? 'all' : [...new Set(ids)],
      group: params.group ?? true,
    }
  }

  /**
   * One `migrate_records` per target that still holds a version-1 account: the group's version-1
   * chain records, then each named policy (its `Policy` first, then its version-1 records).
   * @throws {@link CCTParamsInvalidError} if the group is version 1 (`migratePoolGroup` first), or
   *   a named policy does not exist
   */
  protected async plan(
    chain: SolanaChain,
    parsed: StagedPoolGroupWrite<ParsedRecords>,
  ): Promise<PoolGroupWritePlan<MigratePoolGroupRecordsResult>> {
    const { ref, payer } = parsed
    const { group } = await readPoolGroup(this.name, chain, ref)
    if (!isMigrated(group))
      throw new CCTParamsInvalidError(
        this.name,
        'poolGroupAddress',
        'the pool group is at version 1: run migratePoolGroup (permissionless) first',
      )
    const selectors = group.chainSelectors.map(toBigInt)
    const ids =
      parsed.policyIds === 'all'
        ? Array.from({ length: group.nextPolicyId }, (_, i) => i)
        : parsed.policyIds
    const gcps = parsed.group
      ? selectors.map((s) => poolGroupPdas.groupChain(ref.program, ref.group, s))
      : []
    const policies = ids.map((id) => poolGroupPdas.policy(ref.program, ref.group, id))
    const infos = await getMultipleAccountsInfoPaged(chain.connection, [...gcps, ...policies])
    const expected: Record<string, unknown> = {}
    const migrated: MigratePoolGroupRecordsResult['migrated'] = []
    const targets: { policyId: number | null; accounts: PublicKey[] }[] = []
    const v1Chains: bigint[] = []
    gcps.forEach((address, i) => {
      const info = infos[i]
      if (!info) return
      const record = decodeOwned('groupChainPolicy', info, address, ref.program)
      expected[`records.group.${selectors[i]}.version`] = record.version
      if (record.version < 2) v1Chains.push(selectors[i]!)
    })
    if (v1Chains.length) {
      targets.push({
        policyId: null,
        accounts: v1Chains.map((s) => poolGroupPdas.groupChain(ref.program, ref.group, s)),
      })
      migrated.push({ policyId: null, policy: false, remoteChainSelectors: v1Chains })
    }
    const decoded = policies.map((address, i) => {
      const info = infos[gcps.length + i]
      if (!info) {
        if (parsed.policyIds !== 'all')
          throw new CCTParamsInvalidError(this.name, 'policyIds', `policy ${ids[i]} does not exist`)
        return null
      }
      return { address, id: ids[i]!, policy: decodeOwned('policy', info, address, ref.program) }
    })
    const recordAddresses = decoded.flatMap((d) =>
      d
        ? d.policy.chainSelectors.map((s) =>
            poolGroupPdas.policyChain(ref.program, d.address, toBigInt(s)),
          )
        : [],
    )
    const recordInfos = await getMultipleAccountsInfoPaged(chain.connection, recordAddresses)
    let at = 0
    for (const d of decoded) {
      if (!d) continue
      const v1: bigint[] = []
      for (const s of d.policy.chainSelectors) {
        const address = recordAddresses[at]!
        const info = recordInfos[at++]
        if (!info) continue
        const record = decodeOwned('policyChainRecord', info, address, ref.program)
        expected[`records.policy.${d.id}.${toBigInt(s)}.version`] = record.version
        if (record.version < 2) v1.push(toBigInt(s))
      }
      expected[`policies.${d.id}.version`] = d.policy.version
      const policyV1 = d.policy.version < 2
      if (!policyV1 && !v1.length) continue
      targets.push({
        policyId: d.id,
        accounts: [
          d.address,
          ...v1.map((s) => poolGroupPdas.policyChain(ref.program, d.address, s)),
        ],
      })
      migrated.push({ policyId: d.id, policy: policyV1, remoteChainSelectors: v1 })
    }
    const program = createPoolGroupProgram(chain, ref.program, payer)
    const items = []
    for (const t of targets)
      items.push({
        tokenAddresses: [],
        instructions: [
          await program.methods
            .migrateRecords({ policyId: t.policyId })
            .accountsStrict({ group: ref.group, ...eventAccounts(ref.program) })
            .remainingAccounts(t.accounts.map((k) => meta(k, true)))
            .instruction(),
        ],
        signerRoles: { [payer.toBase58()]: 'payer' as const },
      })
    return {
      group: ref.group,
      items,
      // the mapping is fixed and changes no lane's resolution (2h §5.6)
      judge: null,
      expected,
      extra: { migrated },
    }
  }

  /** The targets a proposal migrates. */
  protected fromInstructions(
    ref: ParsedPoolGroupRef,
    instructions: readonly TransactionInstruction[],
    guardOptions: PoolGroupGuardOptions,
  ): ParsedRecords {
    const decoded = decodeOne(this.name, instructions, ['migrateRecords'], false)
    const ids: number[] = []
    let group = false
    for (const d of decoded) {
      const id = bigField(field(d.data, 'params', 'policyId'))
      if (id === undefined) group = true
      else ids.push(Number(id))
    }
    return {
      ...proposalBase(ref, PublicKey.default, guardOptions),
      policyIds: ids,
      group,
    }
  }
}

// ─── migrate_lanes ───────────────────────────────────────────────────────────────────────────

/**
 * What `convert_lane_2h` (base-token-pool `groups.rs:1870-1959`) does to a linked revision-0 lane:
 * the case, the record's flagged pools it copies into the lane's own pools (those not own already),
 * or the program error that refuses it.
 * @param ownPools - The lane's own pools (`ChainConfig.remote.pool_addresses`).
 * @param record - The CONNECTION section of the record CONNECTION comes from; `null` when inline.
 * @internal
 */
export function predictLaneConversion(
  ownPools: readonly Buffer[],
  record: Pick<IdlPolicySections['connection'], 'remotePools'> | null,
):
  | { case: PoolGroupLaneMigrationCase; copied: Buffer[] }
  | { refused: 'TooManyLaneRemotePools' | 'MigrationNeedsRecordPools' } {
  if (!record) {
    if (ownPools.length > MAX_LINKED_LANE_OWN_POOLS) return { refused: 'TooManyLaneRemotePools' }
    return { case: 'inlineConnection', copied: [] }
  }
  const flagged = record.remotePools
    .filter((p) => p.allowLegacyPoolData)
    .map((p) => Buffer.from(p.address.address))
  if (!ownPools.length && !flagged.length) {
    if (!record.remotePools.length) return { refused: 'MigrationNeedsRecordPools' }
    return { case: 'recordUnchanged', copied: [] }
  }
  const all = [...ownPools]
  const copied: Buffer[] = []
  for (const pool of flagged)
    if (!all.some((o) => o.equals(pool))) {
      all.push(pool)
      copied.push(pool)
    }
  if (all.length > MAX_LINKED_LANE_OWN_POOLS) return { refused: 'TooManyLaneRemotePools' }
  return { case: 'recordWithCopiedPools', copied }
}

/** `long_pool_data_len(false)` (base-token-pool): the long pool data a lane without a UID sends. */
const LONG_POOL_DATA_LEN = 192

/**
 * R5, the overhead drift (`migrate_lanes` re-validation, migrate_2h.rs:258-276): a case-(ii) lane
 * takes its record's format; when that is `Long` (and the lane has no UID) its new demand
 * (`PoolDataDemand::fee_inline_long`) lands on the record its DestOverhead comes from, which must
 * then hold an enabled fee with at least 192 destination bytes (`validate_pool_data_fee_of`, a
 * record carrying FEE; `require_dest_bytes_overhead`). The reason it fails, or `null`.
 * @param record - The CONNECTION record the lane converts from (`null` when inline).
 * @internal
 */
export function overheadDriftReason(
  state: PoolGroupLaneState,
  predicted: ReturnType<typeof predictLaneConversion>,
  record: Pick<IdlPolicySections['connection'], 'poolDataFormat'> | null,
): string | null {
  if ('refused' in predicted || predicted.case !== 'recordWithCopiedPools' || !record) return null
  if (!('long' in record.poolDataFormat) || state.ext?.uid) return null
  const dest = laneSectionsFor(state, 'destOverhead')
  if (!dest || isUnread(dest)) return null
  const fee = dest.fee.tokenTransferFeeConfig
  if (fee.isEnabled && fee.destBytesOverhead >= LONG_POOL_DATA_LEN) return null
  return `converted it sends long pool data (its CONNECTION record's format), and the record its DestOverhead comes from does not cover it (${fee.isEnabled ? `${fee.destBytesOverhead} destination bytes, below ${LONG_POOL_DATA_LEN}` : 'its fee is disabled'}), so migrate_lanes fails its re-validation (overhead drift, R5): give that record an enabled fee with at least ${LONG_POOL_DATA_LEN} destination bytes, then run migratePoolGroupLanes again`
}

/** One lane `migrate_lanes` converts: its accounts, records and prediction. */
type MigrateEntry = {
  mint: PublicKey
  chainConfig: PublicKey
  v2: PublicKey
  /** The named `PolicyChainRecord`s its type sources reach. */
  records: PublicKey[]
  conversion: PoolGroupLaneConversion
}

type ParsedMigrateLanes = ParsedGroupWrite & {
  selector: bigint
  lanes?: { mints: PublicKey[] } | { v2s: PublicKey[] }
  acknowledged?: PoolGroupLaneKey[]
  perTransaction: number
}

/** Converts linked revision-0 lanes of one chain to the 2h tail (`migrate_lanes`). */
export class MigratePoolGroupLanes extends PoolGroupWriteOperation<
  MigratePoolGroupLanesParams,
  ParsedMigrateLanes,
  MigratePoolGroupLanesResult
> {
  readonly name = 'migratePoolGroupLanes'

  /** @throws {@link CCTParamsInvalidError} if a param is invalid */
  protected override prepare(
    params: SolanaGenerateParams<MigratePoolGroupLanesParams>,
  ): ParsedMigrateLanes {
    const mints = parseTokenAddresses(this.name, params.tokenAddresses)
    if (params.lanesPerTransaction !== undefined)
      validateInteger(this.name, 'lanesPerTransaction', params.lanesPerTransaction, 1, 64)
    const acknowledged =
      params.acknowledgeFailClosedLanes === undefined
        ? undefined
        : parseLaneKeys(this.name, 'acknowledgeFailClosedLanes', params.acknowledgeFailClosedLanes)
    return {
      ...parseGroupWrite(this.name, params),
      selector: validateSelector(this.name, 'remoteChainSelector', params.remoteChainSelector),
      ...(mints && { lanes: { mints } }),
      ...(acknowledged && { acknowledged }),
      perTransaction: params.lanesPerTransaction ?? MIGRATE_LANES_PER_TRANSACTION,
    }
  }

  /**
   * `migrate_lanes` in batches of at most `lanesPerTransaction` lanes, each passing exactly the
   * named records its lanes' type sources reach (the program refuses one no lane uses, and needs
   * those of a named CONNECTION or FEE). Revision-1 lanes are skipped; lanes the program would
   * refuse (`MigrationNeedsRecordPools`, `TooManyLaneRemotePools`, a trust on an open binding
   * session's target) and lanes the guard finds failing closed once converted (G5) are left out
   * with a warning and a follow-up, unless acknowledged.
   * @throws {@link CCTParamsInvalidError} if the group or its chain record is not migrated, a named
   *   lane is not linked to the group, or a record a lane uses is version 1
   */
  protected async plan(
    chain: SolanaChain,
    parsed: StagedPoolGroupWrite<ParsedMigrateLanes>,
  ): Promise<PoolGroupWritePlan<MigratePoolGroupLanesResult>> {
    const { ref, payer, selector } = parsed
    const gcp = poolGroupPdas.groupChain(ref.program, ref.group, selector)
    const {
      group,
      extras: [gcpInfo],
    } = await readPoolGroup(this.name, chain, ref, [gcp])
    if (!isMigrated(group))
      throw new CCTParamsInvalidError(
        this.name,
        'poolGroupAddress',
        'the pool group is at version 1: run migratePoolGroup (permissionless) first',
      )
    if (!gcpInfo)
      throw new CCTParamsInvalidError(
        this.name,
        'remoteChainSelector',
        `the pool group has no chain record for ${selector}`,
      )
    const gcpRecord = decodeOwned('groupChainPolicy', gcpInfo, gcp, ref.program)
    if (gcpRecord.version < 2)
      throw new CCTParamsInvalidError(
        this.name,
        'remoteChainSelector',
        `the pool group's chain record for ${selector} is at version 1 (RecordNotMigrated): run migratePoolGroupRecords (permissionless) first`,
      )
    const explicit = parsed.lanes
      ? 'mints' in parsed.lanes
        ? parsed.lanes.mints
        : await mintsOfLanes(this.name, chain, parsed.lanes.v2s)
      : undefined
    const excluded = new Set((parsed.excludedLanes ?? []).map(laneId))
    const requests = (await laneRequestsOf(this.name, chain, ref, selector, explicit)).filter(
      (r) => !excluded.has(laneId(keyOf(r))),
    )
    const states = await readPoolGroupLaneStates(chain, ref.program, requests)
    const session = bindingSessionOf(group)
    const sessionTarget =
      session === null
        ? undefined
        : session.targetPolicyId === null
          ? null
          : poolGroupPdas.policy(ref.program, ref.group, session.targetPolicyId).toBase58()
    const entries: MigrateEntry[] = []
    const skipped: MigratePoolGroupLanesResult['skipped'] = []
    const findings: MultiTokenPoolLaneFinding[] = []
    const expected: Record<string, unknown> = {}
    const skip = (key: PoolGroupLaneKey, reason: string) => {
      skipped.push({ ...key, reason })
      findings.push({
        check: 'LANE_UNREADABLE',
        severity: 'warning',
        ...key,
        reason: `the lane of ${key.tokenAddress} toward ${selector} is left at revision 0: ${reason}`,
      })
    }
    requests.forEach((r, i) => {
      const key = keyOf(r)
      const where = `the lane of ${key.tokenAddress} toward ${selector}`
      const s = states[i]
      if (!s)
        throw new CCTParamsInvalidError(this.name, 'tokenAddresses', `${where} does not exist`)
      // one unreadable lane (an invalid State tail) never blocks the chain (review S8d minor 2)
      if (isUnread(s)) {
        skip(key, `it cannot be read (${s.reason}): fix it, then run migratePoolGroupLanes again`)
        return
      }
      if (s.ext?.poolGroupAddress !== ref.group.toBase58())
        throw new CCTParamsInvalidError(
          this.name,
          'tokenAddresses',
          `${where} is not linked to this pool group`,
        )
      const ext = s.ext
      expected[`lanes.${selector}.${key.tokenAddress}.extRevision`] = ext.extRevision
      // idempotent: a converted lane is skipped (the program skips it too)
      if (ext.extRevision >= 1) return
      const records: PublicKey[] = []
      for (const policy of namedTypePolicies(ext)) {
        const slot = ext.policySlots.indexOf(policy)
        const named = s.named.get(slot)
        const address = poolGroupPdas.policyChain(ref.program, new PublicKey(policy), selector)
        if (named && named.record.version < 2)
          throw new CCTParamsInvalidError(
            this.name,
            'tokenAddresses',
            `${where} uses the record of policy ${policy} on ${selector}, which is at version 1 (RecordNotMigrated): run migratePoolGroupRecords (permissionless) for that policy first`,
          )
        records.push(address)
      }
      const connection = ext.typeSource.connection
      const recordSection =
        connection.kind === 'inline'
          ? null
          : connection.kind === 'default'
            ? (s.groupChain?.record.policy.connection ?? null)
            : (s.named.get(connection.slot)?.record.sections.connection ?? null)
      if (connection.kind !== 'inline' && !recordSection)
        throw new CCTParamsInvalidError(
          this.name,
          'tokenAddresses',
          `${where} takes CONNECTION from a record that cannot be read`,
        )
      const own = s.chainConfig.base.remote.poolAddresses.map((p) => Buffer.from(p.address))
      const predicted = predictLaneConversion(own, recordSection)
      if ('refused' in predicted) {
        skip(
          key,
          predicted.refused === 'MigrationNeedsRecordPools'
            ? 'it takes CONNECTION and RemotePool from a record with no remote pools, and converted it would fail every transfer (MigrationNeedsRecordPools): give the record its pools in long format, or unlink and relink the lane with RemotePool inline'
            : `it would hold more than ${MAX_LINKED_LANE_OWN_POOLS} own pools (TooManyLaneRemotePools): remove own pools first`,
        )
        return
      }
      // N4 b: a case (ii) lane trusts its CONNECTION record, which must not be the open session's
      // target (`require_trust_not_binding_target`)
      if (
        predicted.case === 'recordWithCopiedPools' &&
        sessionTarget !== undefined &&
        (sessionTarget === null
          ? connection.kind === 'default'
          : connection.kind === 'policy' && ext.policySlots[connection.slot] === sessionTarget)
      ) {
        skip(
          key,
          'converted it would trust the target of the open RATE_LIMIT decimals binding session (RateLimitBindingInProgress): finish or cancel the binding first',
        )
        return
      }
      // R5 (review S8d minor 1): the record the converted lane's DestOverhead comes from must cover
      // the long pool data it now sends, or the batch fails its re-validation
      const drift = overheadDriftReason(s, predicted, recordSection)
      if (drift) {
        skip(key, drift)
        return
      }
      entries.push({
        mint: r.mint,
        chainConfig: deriveTokenPoolChainConfigPda(ref.program, selector, r.mint),
        v2: deriveTokenPoolChainConfigV2Pda(ref.program, selector, r.mint),
        records,
        conversion: {
          ...key,
          case: predicted.case,
          copiedPools: predicted.copied.map((b) => decodeRemoteAddress(b, selector)),
        },
      })
    })
    const program = createPoolGroupProgram(chain, ref.program, payer)
    const build = (chunk: MigrateEntry[]) => {
      const records = [
        ...new Map(chunk.flatMap((e) => e.records).map((k) => [k.toBase58(), k])).values(),
      ]
      return program.methods
        .migrateLanes({
          remoteChainSelector: new BN(selector.toString()),
          recordCount: records.length,
        })
        .accountsStrict({
          group: ref.group,
          groupChainPolicy: gcp,
          payer,
          systemProgram: SystemProgram.programId,
          ...eventAccounts(ref.program),
        })
        .remainingAccounts([
          ...records.map((k) => meta(k, true)),
          ...chunk.flatMap((e) => [meta(e.chainConfig, true), meta(e.v2, true)]),
        ])
        .instruction()
    }
    const items = []
    for (let i = 0; i < entries.length; i += parsed.perTransaction)
      items.push(
        ...(await fittedItems(
          this.name,
          chain,
          parsed,
          entries.slice(i, i + parsed.perTransaction),
          build,
          {
            signerRoles: { [payer.toBase58()]: 'payer' },
            tokenAddressesOf: (chunk) => chunk.map((e) => e.mint.toBase58()),
            describe: (e) => `the lane of ${e.mint.toBase58()}`,
          },
        )),
      )
    const acknowledged = parsed.acknowledged
    // sealed for the proposal re-check (review S8d minor 3)
    expected['migrate.acknowledgeFailClosedLanes'] = acknowledged
      ? [...new Set(acknowledged.map(laneId))].sort()
      : null
    const conversions = entries.map((e) => e.conversion)
    return {
      group: ref.group,
      items,
      // a converted lane follows the 2h rules: one that fails closed then (G5) is left out
      // (M3: it stays at revision 0 and keeps working), unless the caller acknowledged it
      judge: {
        failsClosedSeverity: acknowledged ? 'warning' : 'error',
        lanes: entries.map((e) => ({ mint: e.mint, selector })),
        // the conversion keeps every receive outcome and the send format (§3.5): only the 2h lane
        // rules of the converted lane are judged, not its remote side
        laneCheck: 'failsClosed',
      },
      judgeEach: true,
      ...(!acknowledged && {
        partition: (lanes, reason): PoolGroupFollowUp => ({
          operation: 'migratePoolGroupLanes',
          reason,
          inputs: {
            remoteChainSelector: selector,
            tokenAddresses: lanes.map((l) => l.tokenAddress),
            acknowledgeFailClosedLanes: lanes,
            // review r7 n-5: the caller's batch size, when not the default
            ...(parsed.perTransaction !== MIGRATE_LANES_PER_TRANSACTION && {
              lanesPerTransaction: parsed.perTransaction,
            }),
          },
        }),
      }),
      findings,
      expected,
      extra: { conversions, skipped },
      followUps: () =>
        skipped.length
          ? [
              {
                operation: this.name,
                reason: `${skipped.length} lane(s) were left at revision 0 (see skipped): fix each, then run it again for them; a revision-0 lane blocks the cutover`,
                inputs: {
                  remoteChainSelector: selector,
                  tokenAddresses: skipped.map((l) => l.tokenAddress),
                },
              },
            ]
          : [],
      review: (judgement) => {
        if (!acknowledged || !judgement) return undefined
        const failing = [...new Set(judgement.failingClosed.map(laneId))].sort()
        // S9c: a listed lane a membership rule fails anyway (rule 6 after the cutover) hides its G5
        // failure: listing it is accepted, never required
        const anyway = new Set((judgement.membershipFailing ?? []).map(laneId))
        const given = [...new Set(acknowledged.map(laneId))]
          .filter((id) => failing.includes(id) || !anyway.has(id))
          .sort()
        if (failing.length !== given.length || failing.some((id, i) => id !== given[i]))
          throw new CCTParamsInvalidError(
            this.name,
            'acknowledgeFailClosedLanes',
            `the lanes that fail closed once converted are ${failing.join(', ') || 'none'}; list exactly these (given: ${given.join(', ') || 'none'})`,
          )
        return undefined
      },
    }
  }

  /** The chain and lanes a proposal converts. */
  protected fromInstructions(
    ref: ParsedPoolGroupRef,
    instructions: readonly TransactionInstruction[],
    guardOptions: PoolGroupGuardOptions,
    sealed: Readonly<Record<string, unknown>>,
  ): ParsedMigrateLanes {
    const decoded = decodeOne(this.name, instructions, ['migrateLanes'], false)
    const acknowledged = sealed['migrate.acknowledgeFailClosedLanes']
    const first = decoded[0]!
    const v2s = decoded.flatMap(({ ix, data }) => {
      const count = Number(field(data, 'params', 'recordCount') ?? 0)
      return ix.keys
        .slice(6 + count)
        .filter((_, i) => i % 2 === 1)
        .map((k) => k.pubkey)
    })
    return {
      ...proposalBase(ref, first.ix.keys[2]!.pubkey, guardOptions),
      selector: bigField(field(first.data, 'params', 'remoteChainSelector')) ?? 0n,
      lanes: { v2s },
      ...(Array.isArray(acknowledged) && { acknowledged: sealedLaneKeys(acknowledged) }),
      perTransaction: MIGRATE_LANES_PER_TRANSACTION,
    }
  }
}

// ─── init_lane_ftf_buckets ───────────────────────────────────────────────────────────────────

type ParsedFtf = ParsedGroupWrite & {
  selector: bigint
  lanes?: { mints: PublicKey[] } | { v2s: PublicKey[] }
}

/** Gives linked lanes their group-governed FTF override (`init_lane_ftf_buckets`, the G1 repair). */
export class InitPoolGroupLaneFtfBuckets extends PoolGroupWriteOperation<
  InitPoolGroupLaneFtfBucketsParams,
  ParsedFtf,
  InitPoolGroupLaneFtfBucketsResult
> {
  readonly name = 'initPoolGroupLaneFtfBuckets'

  /** @throws {@link CCTParamsInvalidError} if a param is invalid */
  protected override prepare(
    params: SolanaGenerateParams<InitPoolGroupLaneFtfBucketsParams>,
  ): ParsedFtf {
    const mints = parseTokenAddresses(this.name, params.tokenAddresses)
    return {
      ...parseGroupWrite(this.name, params),
      selector: validateSelector(this.name, 'remoteChainSelector', params.remoteChainSelector),
      ...(mints && { lanes: { mints } }),
    }
  }

  /**
   * `init_lane_ftf_buckets` over as many lanes per instruction as one transaction fits: per lane
   * its `ChainConfigV2` and FTF override. A lane with a governed override is skipped; listed
   * lanes must be linked to the group with RATE_LIMIT from a record. The follow-up refills the new
   * buckets (`resetPoolGroupLaneBuckets`, by RATE_LIMIT source): they start empty.
   * @throws {@link CCTParamsInvalidError} if a named lane is not linked to the group or takes
   *   RATE_LIMIT inline (`RateLimitNotFromGroup`)
   */
  protected async plan(
    chain: SolanaChain,
    parsed: StagedPoolGroupWrite<ParsedFtf>,
  ): Promise<PoolGroupWritePlan<InitPoolGroupLaneFtfBucketsResult>> {
    const { ref, payer, selector } = parsed
    const explicit = parsed.lanes
      ? 'mints' in parsed.lanes
        ? parsed.lanes.mints
        : await mintsOfLanes(this.name, chain, parsed.lanes.v2s)
      : undefined
    const requests = await laneRequestsOf(this.name, chain, ref, selector, explicit)
    const states = await readPoolGroupLaneStates(chain, ref.program, requests)
    const gcp = poolGroupPdas.groupChain(ref.program, ref.group, selector)
    const lanes: (InitPoolGroupLaneFtfBucketsResult['lanes'][number] & {
      mint: PublicKey
      records: PublicKey[]
    })[] = []
    const expected: Record<string, unknown> = {}
    requests.forEach((r, i) => {
      const key = keyOf(r)
      const where = `the lane of ${key.tokenAddress} toward ${selector}`
      const s = states[i]
      if (!s || isUnread(s)) {
        if (explicit)
          throw new CCTParamsInvalidError(this.name, 'tokenAddresses', `${where} cannot be read`)
        return
      }
      // linked and group-driven lanes alike (`is_linked`, lanes.rs:240; review S8d M-B)
      const linked = s.ext?.poolGroupAddress === ref.group.toBase58()
      const fromRecord = !!s.ext && s.ext.classSource.rateLimit.kind !== 'inline'
      if (!linked || !fromRecord) {
        if (explicit)
          throw new CCTParamsInvalidError(
            this.name,
            'tokenAddresses',
            !linked
              ? `${where} is not linked to this pool group (LaneNotLinkedToGroup)`
              : `${where} takes RATE_LIMIT inline, so its FTF bucket is its own (RateLimitNotFromGroup)`,
          )
        return
      }
      expected[`lanes.${selector}.${key.tokenAddress}.ftfOverride`] = s.ftfOverride ?? 'unread'
      if (s.ftfOverride === 'governed') return
      const source = s.ext!.typeSource.rateLimit
      const policy = source.kind === 'policy' ? s.ext!.policySlots[source.slot] : null
      lanes.push({
        ...key,
        mint: r.mint,
        action: s.ftfOverride === 'standard' ? 'takeOver' : 'create',
        // 2i P-T: the lane's RATE_LIMIT source records lead the accounts (the group record always)
        records: [
          gcp,
          ...(policy
            ? [poolGroupPdas.policyChain(ref.program, new PublicKey(policy), selector)]
            : []),
        ],
      })
    })
    const is2i = stageAtLeast(parsed.programStage, '2i')
    if (is2i)
      await requireMigratedRecords(
        this.name,
        chain,
        ref.program,
        lanes.flatMap((l) => l.records),
      )
    const program = createPoolGroupProgram(chain, ref.program, payer)
    const items = await fittedItems(
      this.name,
      chain,
      parsed,
      lanes,
      (chunk) => {
        const records = is2i ? uniqueKeys(chunk.flatMap((l) => l.records)) : []
        return program.methods
          .initLaneFtfBuckets(new BN(selector.toString()), records.length)
          .accountsStrict({
            payer,
            systemProgram: SystemProgram.programId,
            ...eventAccounts(ref.program),
          })
          .remainingAccounts([
            ...records.map((k) => meta(k, false)),
            ...chunk.flatMap((l) => [
              meta(deriveTokenPoolChainConfigV2Pda(ref.program, selector, l.mint), false),
              meta(deriveTokenPoolChainConfigOverridePda(ref.program, selector, l.mint), true),
            ]),
          ])
          .instruction()
      },
      {
        signerRoles: { [payer.toBase58()]: 'payer' },
        tokenAddressesOf: (chunk) => chunk.map((l) => l.tokenAddress),
        describe: (l) => `the lane of ${l.tokenAddress}`,
      },
    )
    const out = lanes.map(({ mint: _m, records: _r, ...l }) => l)
    return {
      group: ref.group,
      items,
      // an empty override only narrows (FTF transfers wait for the refill): not judged
      judge: null,
      affectedLanes: out.map(({ tokenAddress, remoteChainSelector }) => ({
        tokenAddress,
        remoteChainSelector,
      })),
      expected,
      extra: { lanes: out },
      followUps: () =>
        out.length
          ? [
              {
                operation: 'resetPoolGroupLaneBuckets',
                reason:
                  "the governed FTF buckets start empty (a taken-over override is emptied too): refill them, with the default buckets, to the capacities of each lane's RATE_LIMIT source, or FTF transfers wait for the refill rate",
                inputs: {
                  remoteChainSelector: selector,
                  tokenAddresses: out.map((l) => l.tokenAddress),
                  policyId: 'bySource',
                },
              },
            ]
          : [],
    }
  }

  /** The chain and lanes a proposal repairs. */
  protected fromInstructions(
    ref: ParsedPoolGroupRef,
    instructions: readonly TransactionInstruction[],
    guardOptions: PoolGroupGuardOptions,
  ): ParsedFtf {
    const decoded = decodeOne(this.name, instructions, ['initLaneFtfBuckets'], false)
    const first = decoded[0]!
    return {
      ...proposalBase(ref, first.ix.keys[0]!.pubkey, guardOptions),
      selector: bigField(field(first.data, 'remoteChainSelector')) ?? 0n,
      lanes: {
        // 2i: the `record_count` source records lead the lanes (a 2h encoding has none)
        v2s: decoded.flatMap(({ ix, data }) =>
          ix.keys
            .slice(4 + Number(field(data, 'recordCount') ?? 0))
            .filter((_, i) => i % 2 === 0)
            .map((k) => k.pubkey),
        ),
      },
    }
  }
}

/**
 * Lanes one `stamp_lane_rate_limits` carries at most: P-T measured 19 lanes, 62 locks and 323,956
 * CU with one record and a lookup table (`TestTokenPoolUpgradeFrom2h`, review B m5); the packer's
 * fit still decides below it.
 * @internal
 */
export const STAMP_LANES_PER_INSTRUCTION = 19

/**
 * `stamp_lane_rate_limits` (P-T L2, permissionless): the source records (`record_count`, the group
 * record of the chain and each named RATE_LIMIT record) lead, then per lane `[ChainConfig,
 * ChainConfigV2, FTF override]`, all writable. Refused by the program on unlinked, revision-0
 * (`LaneNotMigrated`: `migrate_lanes` first) and stamped lanes (`LaneRateLimitAlreadySynced`).
 * @internal
 */
export async function stampLaneRateLimitsInstruction(
  b: PoolGroupBuild,
  authority: PublicKey,
  selector: bigint,
  records: readonly PublicKey[],
  mints: readonly PublicKey[],
): Promise<TransactionInstruction> {
  requireStage(b.stage, '2i', b.program, b.operation, 'stamp_lane_rate_limits')
  const keys = uniqueKeys(records)
  return createPoolGroupProgram(b.chain, b.program, b.payer)
    .methods.stampLaneRateLimits(new BN(selector.toString()), keys.length)
    .accountsStrict({ authority, ...eventAccounts(b.program) })
    .remainingAccounts([
      ...keys.map((k) => meta(k, false)),
      ...mints.flatMap((m) => [
        meta(deriveTokenPoolChainConfigPda(b.program, selector, m), true),
        meta(deriveTokenPoolChainConfigV2Pda(b.program, selector, m), true),
        meta(deriveTokenPoolChainConfigOverridePda(b.program, selector, m), true),
      ]),
    ])
    .instruction()
}

/** One of `group_exit`'s actions (P-G a1, a2). @internal */

// ─── stamp_lane_rate_limits (2i P-T) ─────────────────────────────────────────────────────────

/**
 * The lane lookup table of a stamp crank (gate 40 finding 5): when the crank packs fewer lanes per
 * transaction than {@link STAMP_LANES_PER_INSTRUCTION} would allow, a `createLookupTable` follow-up
 * with the accounts no passed table holds (the lanes' `ChainConfig`, `ChainConfigV2` and FTF
 * override, their source records and the event authority; never the program, which a v0 message
 * never loads from a table); passed back in
 * `budget.lookupTableAddresses`, a rerun packs 19 lanes per transaction instead of about 9. None when
 * the packing is already at the maximum.
 * @internal
 */
export async function stampTableFollowUp(
  chain: SolanaChain,
  program: PublicKey,
  selector: bigint,
  lanes: readonly { mint: PublicKey; records: readonly PublicKey[] }[],
  transactions: number,
  tables: readonly string[],
): Promise<PoolGroupFollowUp[]> {
  const best = Math.ceil(lanes.length / STAMP_LANES_PER_INSTRUCTION)
  if (!lanes.length || transactions <= best) return []
  const held = new Set<string>()
  for (const t of tables) {
    const { value } = await chain.connection.getAddressLookupTable(new PublicKey(t))
    value?.state.addresses.forEach((a) => held.add(a.toBase58()))
  }
  const addresses = uniqueKeys([
    ...lanes.flatMap((l) => [
      ...l.records,
      deriveTokenPoolChainConfigPda(program, selector, l.mint),
      deriveTokenPoolChainConfigV2Pda(program, selector, l.mint),
      deriveTokenPoolChainConfigOverridePda(program, selector, l.mint),
    ]),
    // review R3 nit: the event authority only; a v0 message never loads an invoked program
    // from a table (the program is an invoked program of every stamp instruction)
    eventAccounts(program).eventAuthority,
  ]).filter((a) => !held.has(a.toBase58()))
  if (!addresses.length) return []
  // review G2-6: a table holds 256 addresses; past that, one table per 256, all passed together
  const count = Math.ceil(addresses.length / LOOKUP_TABLE_MAX_ADDRESSES)
  return Array.from({ length: count }, (_, i) => ({
    operation: 'createLookupTable',
    reason: `the stamp packs ${lanes.length} lanes in ${transactions} transactions; with these ${addresses.length} accounts in ${count === 1 ? 'a lookup table' : `${count} lookup tables (this is table ${i + 1})`} passed in budget.lookupTableAddresses it packs ${STAMP_LANES_PER_INSTRUCTION} per transaction (${best}). Create ${count === 1 ? 'it' : 'each'} (createLookupTable, appendToLookupTable) and rerun, or run this plan as it is`,
    inputs: {
      addresses: addresses.slice(
        i * LOOKUP_TABLE_MAX_ADDRESSES,
        (i + 1) * LOOKUP_TABLE_MAX_ADDRESSES,
      ),
    },
  }))
}

/**
 * Stamps 2h-written linked lanes with the rate limits they apply (`stamp_lane_rate_limits`, the 2i
 * post-upgrade crank, permissionless).
 */
export class StampPoolGroupLaneRateLimits extends PoolGroupWriteOperation<
  StampPoolGroupLaneRateLimitsParams,
  ParsedFtf,
  StampPoolGroupLaneRateLimitsResult
> {
  readonly name = 'stampPoolGroupLaneRateLimits'

  /** @throws {@link CCTParamsInvalidError} if a param is invalid */
  protected override prepare(
    params: SolanaGenerateParams<StampPoolGroupLaneRateLimitsParams>,
  ): ParsedFtf {
    const mints = parseTokenAddresses(this.name, params.tokenAddresses)
    return {
      ...parseGroupWrite(this.name, params),
      selector: validateSelector(this.name, 'remoteChainSelector', params.remoteChainSelector),
      ...(mints && { lanes: { mints } }),
    }
  }

  /**
   * `stamp_lane_rate_limits` over at most {@link STAMP_LANES_PER_INSTRUCTION} lanes per
   * instruction (fewer when the transaction does not fit): the lanes' source records lead (the
   * group record of the chain, and each named RATE_LIMIT record, migrated), then per lane its
   * `ChainConfig`, `ChainConfigV2` and FTF override. Stamped lanes are skipped; revision-0 lanes
   * are left out with a follow-up (`migratePoolGroupLanes` first).
   * @throws {@link CCTParamsInvalidError} if a named lane is not linked to the group, or a source
   *   record is missing or not migrated
   * @throws {@link CCTOperationUnsupportedError} on a 2h program (no such instruction)
   */
  protected async plan(
    chain: SolanaChain,
    parsed: StagedPoolGroupWrite<ParsedFtf>,
  ): Promise<PoolGroupWritePlan<StampPoolGroupLaneRateLimitsResult>> {
    const { ref, payer, selector } = parsed
    requireStage(parsed.programStage, '2i', ref.program, this.name, 'stamp_lane_rate_limits')
    const explicit = parsed.lanes
      ? 'mints' in parsed.lanes
        ? parsed.lanes.mints
        : await mintsOfLanes(this.name, chain, parsed.lanes.v2s)
      : undefined
    const requests = await laneRequestsOf(this.name, chain, ref, selector, explicit)
    const states = await readPoolGroupLaneStates(chain, ref.program, requests)
    const gcp = poolGroupPdas.groupChain(ref.program, ref.group, selector)
    const lanes: (PoolGroupLaneKey & { mint: PublicKey; records: PublicKey[] })[] = []
    const notMigrated: PoolGroupLaneKey[] = []
    const expected: Record<string, unknown> = {}
    requests.forEach((r, i) => {
      const key = keyOf(r)
      const s = states[i]
      const ext = s && !isUnread(s) ? s.ext : null
      if (!ext || ext.poolGroupAddress !== ref.group.toBase58()) {
        if (explicit)
          throw new CCTParamsInvalidError(
            this.name,
            'tokenAddresses',
            `the lane of ${key.tokenAddress} toward ${selector} is not linked to this pool group (LaneNotLinkedToGroup)`,
          )
        return
      }
      const stamped = (ext.laneFlags & LANE_FLAG_RATE_LIMIT_SYNCED) !== 0
      expected[`lanes.${selector}.${key.tokenAddress}.rateLimitSynced`] = stamped
      if (stamped) return
      if (ext.extRevision === 0) {
        notMigrated.push(key)
        return
      }
      const source = ext.typeSource.rateLimit
      const policy = source.kind === 'policy' ? ext.policySlots[source.slot] : null
      lanes.push({
        ...key,
        mint: r.mint,
        records: [
          gcp,
          ...(policy
            ? [poolGroupPdas.policyChain(ref.program, new PublicKey(policy), selector)]
            : []),
        ],
      })
    })
    await requireMigratedRecords(
      this.name,
      chain,
      ref.program,
      lanes.flatMap((l) => l.records),
    )
    const b = {
      chain,
      program: ref.program,
      stage: parsed.programStage,
      payer,
      operation: this.name,
    }
    const items = await fittedItems(
      this.name,
      chain,
      parsed,
      lanes,
      (chunk) =>
        stampLaneRateLimitsInstruction(
          b,
          payer,
          selector,
          chunk.flatMap((l) => l.records),
          chunk.map((l) => l.mint),
        ),
      {
        signerRoles: { [payer.toBase58()]: 'payer' },
        tokenAddressesOf: (chunk) => chunk.map((l) => l.tokenAddress),
        describe: (l) => `the lane of ${l.tokenAddress}`,
        admits: (chunk) => chunk.length <= STAMP_LANES_PER_INSTRUCTION,
      },
    )
    const out = lanes.map(({ tokenAddress, remoteChainSelector }) => ({
      tokenAddress,
      remoteChainSelector,
    }))
    // gate 40 finding 5: without the lanes' accounts in a lookup table a transaction holds about 9
    // lanes, with them 19 (the instruction's maximum): name the table that packs fewer transactions
    const laneTable = await stampTableFollowUp(
      chain,
      ref.program,
      selector,
      lanes,
      items.length,
      parsed.budget?.lookupTableAddresses ?? [],
    )
    return {
      group: ref.group,
      items,
      // a stamp stores the applied config without a refill: it never loosens a lane
      judge: null,
      affectedLanes: out,
      expected,
      expectedEvents: out.length ? ['LaneRateLimitStamped'] : [],
      extra: { lanes: out, notMigrated },
      followUps: (): PoolGroupFollowUp[] => [
        ...lanesByChain(notMigrated).map((inputs): PoolGroupFollowUp => ({
          operation: 'migratePoolGroupLanes',
          reason:
            'these linked lanes are at revision 0: the crank refuses them (LaneNotMigrated); migrate them, then stamp',
          inputs,
        })),
        ...laneTable,
      ],
    }
  }

  /** The lanes a proposal stamps (after 3 accounts and the records: per lane, `ChainConfigV2` second). */
  protected fromInstructions(
    ref: ParsedPoolGroupRef,
    instructions: readonly TransactionInstruction[],
    guardOptions: PoolGroupGuardOptions,
  ): ParsedFtf {
    const decoded = decodeOne(this.name, instructions, ['stampLaneRateLimits'], false)
    const first = decoded[0]!
    return {
      ...proposalBase(ref, first.ix.keys[0]!.pubkey, guardOptions),
      selector: bigField(field(first.data, 'remoteChainSelector')) ?? 0n,
      lanes: {
        v2s: decoded.flatMap(({ ix, data }) =>
          everyLane([{ ix }], 3 + Number(field(data, 'recordCount') ?? 0), 3, 1),
        ),
      },
    }
  }
}

// ─── set_parity_cutover ──────────────────────────────────────────────────────────────────────

/** A target's spelling in reasons and acknowledgements. */
const targetId = (t: PoolGroupRateLimitTarget) => (t === 'group' ? 'group' : `policy:${t.policyId}`)

type ParsedCutover = ParsedGroupWrite & {
  acknowledged: {
    lanes: PoolGroupLaneKey[]
    targets: PoolGroupRateLimitTarget[]
    /** Live lanes the membership rules 6 and 7 stop (S9c). */
    stopped: PoolGroupLaneKey[]
  }
}

/** What the cutover pre-flight finds (S8 §3.4). @internal */
export type CutoverFindings = {
  /** Linked lanes at revision 0. */
  revisionZeroLanes: PoolGroupLaneKey[]
  /** Unbound targets with lanes drawing RATE_LIMIT from them. */
  unboundTargets: PoolGroupRateLimitTarget[]
  /** Warnings: G1 lanes, unbound targets with no lane drawing from them. */
  warnings: MultiTokenPoolLaneFinding[]
}

/**
 * The cutover pre-flight over a group's linked lanes (pure): revision-0 lanes, unbound targets
 * with lanes drawing RATE_LIMIT from them, and the warnings (a revision-1 lane whose FTF transfers
 * fail closed for want of its governed override, G1; an unbound target no lane draws from).
 * @param groupBound - The group's chain records are bound.
 * @param policies - Every named policy carrying RATE_LIMIT: its id, address and binding.
 * @internal
 */
export function cutoverFindings(
  states: readonly PoolGroupLaneState[],
  groupBound: boolean,
  policies: readonly { id: number; address: string; bound: boolean }[],
): CutoverFindings {
  const revisionZeroLanes: PoolGroupLaneKey[] = []
  const drawing = new Set<string>()
  const warnings: MultiTokenPoolLaneFinding[] = []
  for (const s of states) {
    if (!s.ext?.poolGroupAddress) continue
    const key = keyOf(s)
    if (s.ext.extRevision < 1) revisionZeroLanes.push(key)
    const source = s.ext.typeSource.rateLimit
    if (source.kind === 'default') drawing.add('group')
    if (source.kind === 'policy') {
      const policy = policies.find((p) => p.address === s.ext!.policySlots[source.slot])
      if (policy) drawing.add(targetId({ policyId: policy.id }))
    }
    if (s.ext.extRevision >= 1) {
      const ftf = laneFailsClosedFtf(s)
      const reason = !isUnread(ftf) ? (ftf.outbound ?? ftf.inbound) : null
      if (reason)
        warnings.push({
          check: 'FTF_BUCKET_MISSING',
          severity: 'warning',
          ...key,
          recordType: 'rateLimit',
          reason: `after the cutover its faster-than-finality transfers keep failing closed: ${reason}; full finality is unaffected (initPoolGroupLaneFtfBuckets, then resetPoolGroupLaneBuckets)`,
        })
    }
  }
  const targets: { target: PoolGroupRateLimitTarget; bound: boolean }[] = [
    { target: 'group', bound: groupBound },
    ...policies.map((p) => ({ target: { policyId: p.id }, bound: p.bound })),
  ]
  const unboundTargets: PoolGroupRateLimitTarget[] = []
  for (const { target, bound } of targets) {
    if (bound) continue
    if (drawing.has(targetId(target))) unboundTargets.push(target)
    else
      warnings.push({
        check: 'DECIMALS_UNBOUND',
        severity: 'warning',
        tokenAddress: '',
        remoteChainSelector: 0n,
        recordType: 'rateLimit',
        reason: `the RATE_LIMIT target ${targetId(target)} is unbound and no lane draws from it: after the cutover any later link drawing RATE_LIMIT from it fails (RateLimitDecimalsUnbound); bind it with bindPoolGroupRateLimitDecimals`,
      })
  }
  return { revisionZeroLanes, unboundTargets, warnings }
}

/** Whether two lists name the same items (by id), whatever the order. */
function sameIds(a: readonly string[], b: readonly string[]): boolean {
  const x = [...new Set(a)].sort()
  const y = [...new Set(b)].sort()
  return x.length === y.length && x.every((v, i) => v === y[i])
}

/** Parses the acknowledged targets. */
function parseTargets(operation: string, value: unknown): PoolGroupRateLimitTarget[] {
  if (value === undefined) return []
  if (!Array.isArray(value))
    throw new CCTParamsInvalidError(operation, 'acknowledge.unboundTargets', 'must be an array')
  return value.map((t: unknown, i) => {
    if (t === 'group') return 'group'
    const id: unknown = Reflect.get(Object(t), 'policyId')
    validateInteger(operation, `acknowledge.unboundTargets[${i}].policyId`, id, 0, 0xffff_ffff)
    return { policyId: Number(id) }
  })
}

/** The owner's one-way 2h cutover (`set_parity_cutover`). */
export class SetPoolGroupParityCutover extends PoolGroupWriteOperation<
  SetPoolGroupParityCutoverParams,
  ParsedCutover,
  SetPoolGroupParityCutoverResult
> {
  readonly name = 'setPoolGroupParityCutover'

  /**
   * @throws {@link CCTParamsInvalidError} if `cutover` or `confirmIrreversible` is not `true`, or a
   *   param is invalid
   */
  protected override prepare(
    params: SolanaGenerateParams<SetPoolGroupParityCutoverParams>,
  ): ParsedCutover {
    const cutover: unknown = Reflect.get(params, 'cutover')
    const irreversible: unknown = Reflect.get(params, 'confirmIrreversible')
    if (cutover !== true)
      throw new CCTParamsInvalidError(
        this.name,
        'cutover',
        'must be true: the cutover is asked for explicitly',
      )
    if (irreversible !== true)
      throw new CCTParamsInvalidError(
        this.name,
        'confirmIrreversible',
        'must be true: the cutover is one-way (revision-0 lanes and unbound RATE_LIMIT records fail closed from then on)',
      )
    const ack: unknown = params.acknowledge
    if (ack !== undefined && (typeof ack !== 'object' || ack === null))
      throw new CCTParamsInvalidError(this.name, 'acknowledge', 'must be an object')
    return {
      ...parseGroupWrite(this.name, params),
      acknowledged: {
        lanes: parseLaneKeys(
          this.name,
          'acknowledge.revisionZeroLanes',
          params.acknowledge?.revisionZeroLanes,
        ),
        targets: parseTargets(this.name, params.acknowledge?.unboundTargets),
        stopped: parseLaneKeys(
          this.name,
          'acknowledge.stoppedLanes',
          params.acknowledge?.stoppedLanes,
        ),
      },
    }
  }

  /**
   * `set_parity_cutover` with every chain record. Refused while a linked revision-0 lane remains, a
   * RATE_LIMIT target with lanes drawing from it is unbound, or a chain record is version 1,
   * unless `acknowledge` lists exactly those lanes and targets; G1 lanes and unbound targets with no
   * lane warn. A group already cut over builds nothing.
   * @throws {@link CCTParamsInvalidError} if `authority` is not the owner, the group or a record is
   *   not migrated, the acknowledgements do not match, or the RPC refuses `getProgramAccounts`
   */
  protected async plan(
    chain: SolanaChain,
    parsed: StagedPoolGroupWrite<ParsedCutover>,
  ): Promise<PoolGroupWritePlan<SetPoolGroupParityCutoverResult>> {
    const { ref, authority } = parsed
    const { group } = await readPoolGroup(this.name, chain, ref)
    requireParityGroup(this.name, group)
    requireGate(this.name, group, authority, { kind: 'owner' }, 'set_parity_cutover')
    const parity = decodeParity(group.parity)
    const expected: Record<string, unknown> = { 'group.parity.parityCutover': parity.parityCutover }
    if (parity.parityCutover)
      return { group: ref.group, items: [], judge: null, expected, extra: { failsClosed: [] } }
    const selectors = group.chainSelectors.map(toBigInt)
    const gcps = selectors.map((s) => poolGroupPdas.groupChain(ref.program, ref.group, s))
    const policyAddresses = Array.from({ length: group.nextPolicyId }, (_, id) =>
      poolGroupPdas.policy(ref.program, ref.group, id),
    )
    // 2h group 3: the registry goes last (an uninitialized one = no member, passed as is)
    const registryAddress = poolGroupPdas.groupRegistry(ref.program, ref.group)
    const infos = await getMultipleAccountsInfoPaged(chain.connection, [
      ...gcps,
      ...policyAddresses,
      registryAddress,
    ])
    const registry = registryView(infos.at(-1), registryAddress, ref.program)
    // `MembersNotBound` (migrate_2h.rs `set_parity_cutover`, `>=`): after the cutover rule 6 stops
    // every lane whose mint is not a bound member
    if (registry && registry.boundMemberCount < registry.memberCount) {
      const members = await listPoolGroupMembers(this.name, chain, ref.program, ref.group)
      const memberships = await readMemberMemberships(
        chain,
        ref.program,
        ref.group,
        members.map(({ member }) => member.mint),
      )
      const unbound = members
        .filter((_, i) => !memberships[i]?.bound)
        .map(({ member }) => member.mint)
      throw new CCTParamsInvalidError(
        this.name,
        'poolGroupAddress',
        `${registry.memberCount - registry.boundMemberCount} of ${registry.memberCount} members are not bound to the group (MembersNotBound): ${unbound.join(', ') || 'none found by the listing'}; bind them (bindPoolGroupMembers), or remove them, before the cutover`,
      )
    }
    gcps.forEach((address, i) => {
      const info = infos[i]
      if (!info)
        throw new CCTParamsInvalidError(
          this.name,
          'poolGroupAddress',
          `the chain record for ${selectors[i]} is missing`,
        )
      const record = decodeOwned('groupChainPolicy', info, address, ref.program)
      if (record.version < 2)
        throw new CCTParamsInvalidError(
          this.name,
          'poolGroupAddress',
          `the chain record for ${selectors[i]} is at version 1 (RecordNotMigrated): run migratePoolGroupRecords (permissionless) first`,
        )
    })
    const policies = policyAddresses.flatMap((address, i) => {
      const info = infos[gcps.length + i]
      if (!info) return []
      const view = poolGroupRecordView(decodeOwned('policy', info, address, ref.program))
      if (!view.recordTypes.includes('rateLimit')) return []
      return [{ id: i, address: address.toBase58(), bound: view.rateLimitDecimals !== null }]
    })
    const requests = await listPoolGroupLaneRequests(
      this.name,
      chain,
      { program: ref.program, group: ref.group },
      { fix: 'the cutover must see every linked lane: use an RPC that serves getProgramAccounts' },
    )
    const states = (await readPoolGroupLaneStates(chain, ref.program, requests)).flatMap((s, i) => {
      if (s === null) return []
      if (isUnread(s))
        throw new CCTParamsInvalidError(
          this.name,
          'poolGroupAddress',
          `the lane of ${requests[i]!.mint.toBase58()} toward ${requests[i]!.selector} cannot be read (${s.reason}), so the cutover cannot be judged`,
        )
      return [s]
    })
    const found = cutoverFindings(states, parity.rateLimitDecimals !== null, policies)
    const { lanes, targets } = parsed.acknowledged
    const blockers: string[] = []
    if (!sameIds(found.revisionZeroLanes.map(laneId), lanes.map(laneId)))
      blockers.push(
        `linked lanes still at revision 0 fail LaneNotMigrated after it: ${found.revisionZeroLanes.map(laneId).join(', ') || 'none'} (acknowledged: ${lanes.map(laneId).join(', ') || 'none'}); run migratePoolGroupLanes, or list exactly these in acknowledge.revisionZeroLanes`,
      )
    if (!sameIds(found.unboundTargets.map(targetId), targets.map(targetId)))
      blockers.push(
        `unbound RATE_LIMIT targets with lanes drawing from them fail RateLimitDecimalsUnbound after it: ${found.unboundTargets.map(targetId).join(', ') || 'none'} (acknowledged: ${targets.map(targetId).join(', ') || 'none'}); bind them with bindPoolGroupRateLimitDecimals, or list exactly these in acknowledge.unboundTargets`,
      )
    if (blockers.length)
      throw new CCTParamsInvalidError(
        this.name,
        'acknowledge',
        `the cutover is refused: ${blockers.join('; ')}`,
      )
    const ix = await createPoolGroupProgram(chain, ref.program, parsed.payer)
      .methods.setParityCutover()
      .accountsStrict({ group: ref.group, authority, ...eventAccounts(ref.program) })
      // b2 W10: a fenced group's cutover is one GroupSync write (the registry still last)
      .remainingAccounts([
        ...flagWriterMetas(
          isFencedGroup(group),
          ref.program,
          ref.group,
          gcps.map((k) => meta(k, true)),
        ),
        meta(registryAddress, false),
      ])
      .instruction()
    const acknowledged = lanes.length > 0 || targets.length > 0
    return {
      group: ref.group,
      items: [
        {
          tokenAddresses: [],
          instructions: [ix],
          signerRoles: { [authority.toBase58()]: signerRole(group.owner, authority) },
        },
      ],
      // the acknowledged lanes fail closed by intent; any other lane failing closed refuses it
      judge: {
        failsClosedSeverity: acknowledged ? 'warning' : 'error',
        lanes: requests,
        laneCheck: 'failsClosed',
        // S9c: rules 6 and 7 stop live lanes at the cutover: the list must name exactly them
        membership: {
          acknowledged: parsed.acknowledged.stopped,
          exact: { param: 'acknowledge.stoppedLanes', what: 'the cutover' },
        },
      },
      findings: found.warnings,
      expected: {
        ...expected,
        'cutover.revisionZeroLanes': found.revisionZeroLanes.map(laneId).sort(),
        'cutover.unboundTargets': found.unboundTargets.map(targetId).sort(),
        ...sealLanes('acknowledge.stoppedLanes', parsed.acknowledged.stopped),
      },
      extra: { failsClosed: [] },
      review: (judgement) => {
        if (!judgement) return undefined
        const allowed = new Set(lanes.map(laneId))
        const drawingUnbound = new Set(
          states
            .filter((s) => {
              const src = s.ext?.typeSource.rateLimit
              if (!src || src.kind === 'inline') return false
              const t: PoolGroupRateLimitTarget =
                src.kind === 'default'
                  ? 'group'
                  : {
                      policyId:
                        policies.find((p) => p.address === s.ext!.policySlots[src.slot])?.id ?? -1,
                    }
              return targets.some((a) => targetId(a) === targetId(t))
            })
            .map((s) => laneId(keyOf(s))),
        )
        // the membership rules' stops are judged exactly by the judge (S9c)
        const unexpected = judgement.failingClosed.filter(
          (f) =>
            !isMembershipCode(f.code) && !allowed.has(laneId(f)) && !drawingUnbound.has(laneId(f)),
        )
        if (unexpected.length)
          throw new CCTParamsInvalidError(
            this.name,
            'guards',
            `the cutover makes lanes fail closed that are not acknowledged: ${unexpected.map((f) => `${laneId(f)} (${f.code}: ${f.reason})`).join('; ')}`,
          )
        return {
          failsClosed: judgement.failingClosed.map((f) => ({
            tokenAddress: f.tokenAddress,
            remoteChainSelector: f.remoteChainSelector,
            code: f.code,
            reason: f.reason,
          })),
        }
      },
    }
  }

  /** A proposal's owner (its signer). */
  protected fromInstructions(
    ref: ParsedPoolGroupRef,
    instructions: readonly TransactionInstruction[],
    guardOptions: PoolGroupGuardOptions,
    sealed: Readonly<Record<string, unknown>>,
  ): ParsedCutover {
    const [one] = decodeOne(this.name, instructions, ['setParityCutover'])
    const ids = (path: string) => {
      const v = sealed[path]
      return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
    }
    return {
      ...proposalBase(ref, one!.ix.keys[1]!.pubkey, guardOptions),
      acknowledged: {
        lanes: ids('cutover.revisionZeroLanes').flatMap((id) => {
          const [tokenAddress, selector] = id.split(':')
          return tokenAddress && selector
            ? [{ tokenAddress, remoteChainSelector: BigInt(selector) }]
            : []
        }),
        targets: ids('cutover.unboundTargets').map((id) =>
          id === 'group' ? 'group' : { policyId: Number(id.split(':')[1]) },
        ),
        stopped: unsealLanes(sealed, 'acknowledge.stoppedLanes'),
      },
    }
  }
}

// ─── clear_record_legacy_pools ───────────────────────────────────────────────────────────────

type ParsedClear = ParsedGroupWrite & { selector?: bigint; policyId?: number }

/** Clears the legacy flags of records' remote pools after the cutover (`clear_record_legacy_pools`). */
export class ClearPoolGroupRecordLegacyPools extends PoolGroupWriteOperation<
  ClearPoolGroupRecordLegacyPoolsParams,
  ParsedClear,
  ClearPoolGroupRecordLegacyPoolsResult
> {
  readonly name = 'clearPoolGroupRecordLegacyPools'

  /** @throws {@link CCTParamsInvalidError} if a param is invalid */
  protected override prepare(
    params: SolanaGenerateParams<ClearPoolGroupRecordLegacyPoolsParams>,
  ): ParsedClear {
    if (params.policyId !== undefined)
      validateInteger(this.name, 'policyId', params.policyId, 0, 0xffff_ffff)
    return {
      ...parseGroupWrite(this.name, params),
      ...(params.remoteChainSelector !== undefined && {
        selector: validateSelector(this.name, 'remoteChainSelector', params.remoteChainSelector),
      }),
      ...(params.policyId !== undefined && { policyId: params.policyId }),
    }
  }

  /**
   * One `clear_record_legacy_pools` over the flagged records of the target (or the one record of
   * `remoteChainSelector`). Refused before the cutover (`ParityCutoverNotSet`) and while a linked
   * revision-0 lane takes CONNECTION from a record it clears (R8: the program cannot check it, and
   * migrated after the clear that lane would lose the legacy data those pools sent).
   * @throws {@link CCTParamsInvalidError} if `authority` may not write REMOTE_POOL, the group is not
   *   cut over, a record is missing, a revision-0 lane uses a record, or nothing is flagged
   */
  protected async plan(
    chain: SolanaChain,
    parsed: StagedPoolGroupWrite<ParsedClear>,
  ): Promise<PoolGroupWritePlan<ClearPoolGroupRecordLegacyPoolsResult>> {
    const { ref, authority, policyId, selector } = parsed
    const { group } = await readPoolGroup(this.name, chain, ref)
    requireParityGroup(this.name, group)
    requireGate(
      this.name,
      group,
      authority,
      policyRole('REMOTE_POOL_ROLE'),
      'clear_record_legacy_pools',
    )
    if (!decodeParity(group.parity).parityCutover)
      throw new CCTParamsInvalidError(
        this.name,
        'poolGroupAddress',
        'the pool group is not cut over (ParityCutoverNotSet): run setPoolGroupParityCutover first; until then revision-0 lanes still read the flags',
      )
    const policy =
      policyId === undefined ? null : poolGroupPdas.policy(ref.program, ref.group, policyId)
    let selectors: bigint[]
    if (policy) {
      const [info] = await getMultipleAccountsInfoPaged(chain.connection, [policy])
      if (!info)
        throw new CCTParamsInvalidError(this.name, 'policyId', `policy ${policyId} does not exist`)
      selectors = decodeOwned('policy', info, policy, ref.program).chainSelectors.map(toBigInt)
    } else selectors = group.chainSelectors.map(toBigInt)
    if (selector !== undefined) {
      if (!selectors.includes(selector))
        throw new CCTParamsInvalidError(
          this.name,
          'remoteChainSelector',
          `${policy ? `policy ${policyId}` : 'the pool group'} has no record for ${selector}`,
        )
      selectors = [selector]
    }
    const addresses = selectors.map((s) =>
      policy
        ? poolGroupPdas.policyChain(ref.program, policy, s)
        : poolGroupPdas.groupChain(ref.program, ref.group, s),
    )
    const infos = await getMultipleAccountsInfoPaged(chain.connection, addresses)
    const cleared: ClearPoolGroupRecordLegacyPoolsResult['cleared'] = []
    const flagged: PublicKey[] = []
    addresses.forEach((address, i) => {
      const info = infos[i]
      if (!info)
        throw new CCTParamsInvalidError(
          this.name,
          'remoteChainSelector',
          `the record for ${selectors[i]} is missing`,
        )
      const pools = policy
        ? decodeOwned('policyChainRecord', info, address, ref.program).sections.connection
            .remotePools
        : decodeOwned('groupChainPolicy', info, address, ref.program).policy.connection.remotePools
      const count = pools.filter((p) => p.allowLegacyPoolData).length
      if (!count) return
      flagged.push(address)
      cleared.push({ remoteChainSelector: selectors[i]!, pools: count })
    })
    const expected = {
      'records.flagged': cleared.map((c) => `${c.remoteChainSelector}:${c.pools}`),
    }
    if (!flagged.length)
      return { group: ref.group, items: [], judge: null, expected, extra: { cleared } }
    // R8: no linked revision-0 lane may still take CONNECTION from a record cleared here
    const target = policy?.toBase58() ?? null
    const waiting: string[] = []
    for (const c of cleared) {
      const requests = await listPoolGroupLaneRequests(
        this.name,
        chain,
        { program: ref.program, group: ref.group, selector: c.remoteChainSelector },
        {
          fix: 'the clear must see every revision-0 lane of the record: use an RPC that serves getProgramAccounts',
        },
      )
      for (const r of requests) {
        const ext = decodePoolGroupChainConfigV2(Buffer.from(r.v2!.data), 'lane').ext
        if (!ext || ext.extRevision >= 1) continue
        const source = ext.classSource.connection
        const onRecord =
          target === null
            ? source.kind === 'default'
            : source.kind === 'policy' && ext.policySlots[source.slot] === target
        if (onRecord) waiting.push(laneId(keyOf(r)))
      }
    }
    if (waiting.length)
      throw new CCTParamsInvalidError(
        this.name,
        'remoteChainSelector',
        `revision-0 lanes still take CONNECTION from a record this clears: ${waiting.join(', ')}; migrated after the clear they would lose the legacy data its flagged pools send (R8): run migratePoolGroupLanes for them first`,
      )
    const ix = await createPoolGroupProgram(chain, ref.program, parsed.payer)
      .methods.clearRecordLegacyPools({
        remoteChainSelector: selector === undefined ? null : new BN(selector.toString()),
        policyId: policyId ?? null,
      })
      .accountsStrict({ group: ref.group, authority, ...eventAccounts(ref.program) })
      .remainingAccounts(flagged.map((k) => meta(k, true)))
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
      // after the cutover no live transfer reads the flags (revision-0 lanes fail closed first)
      judge: null,
      expected,
      extra: { cleared },
    }
  }

  /** The target a proposal clears. */
  protected fromInstructions(
    ref: ParsedPoolGroupRef,
    instructions: readonly TransactionInstruction[],
    guardOptions: PoolGroupGuardOptions,
  ): ParsedClear {
    const [one] = decodeOne(this.name, instructions, ['clearRecordLegacyPools'])
    const selector = bigField(field(one!.data, 'params', 'remoteChainSelector'))
    const policyId = bigField(field(one!.data, 'params', 'policyId'))
    return {
      ...proposalBase(ref, one!.ix.keys[1]!.pubkey, guardOptions),
      ...(selector !== undefined && { selector }),
      ...(policyId !== undefined && { policyId: Number(policyId) }),
    }
  }
}

/** The 2h follow-ups of a migrated group: records, lanes per chain, the binding. @internal */
export function parityMigrationFollowUps(group: {
  chainSelectors: readonly bigint[]
}): PoolGroupFollowUp[] {
  return [
    {
      operation: 'migratePoolGroupRecords',
      reason:
        'the 2h writers refuse version-1 chain records and policies (RecordNotMigrated): migrate them (permissionless)',
      inputs: { policyIds: 'all', group: true },
    },
    {
      operation: 'bindPoolGroupRateLimitDecimals',
      reason:
        "the group's RATE_LIMIT records are unbound, which freezes onboarding (links, joins, materializations) until bound: bind them once the records are migrated (uniform targets right away; mixed ones after the lanes)",
    },
    // per chain, before the lanes: the G1 repair and the refill (review S8d minor 10)
    ...group.chainSelectors.flatMap((remoteChainSelector): PoolGroupFollowUp[] => [
      {
        operation: 'initPoolGroupLaneFtfBuckets',
        reason: `give the lanes toward ${remoteChainSelector} with RATE_LIMIT from a record their group-governed FTF override before migrating them (permissionless): a lane migrated without it refuses faster-than-finality transfers (FtfRateLimitBucketMissing)`,
        inputs: { remoteChainSelector },
      },
      {
        operation: 'resetPoolGroupLaneBuckets',
        reason: `refill the repaired lanes toward ${remoteChainSelector} (the new FTF buckets start empty): the lanes initPoolGroupLaneFtfBuckets lists (tokenAddresses), by RATE_LIMIT source`,
        knownInputs: { remoteChainSelector, policyId: 'bySource' },
      },
      {
        operation: 'migratePoolGroupLanes',
        reason: `convert the linked revision-0 lanes toward ${remoteChainSelector} (permissionless; after the FTF repair and refill above)`,
        inputs: { remoteChainSelector },
      },
    ]),
  ]
}

/** The migration ops, by name: the snapshot check runs their re-checks. @internal */
export const POOL_GROUP_MIGRATION_OPERATIONS = {
  migratePoolGroupRecords: new MigratePoolGroupRecords(),
  migratePoolGroupLanes: new MigratePoolGroupLanes(),
  initPoolGroupLaneFtfBuckets: new InitPoolGroupLaneFtfBuckets(),
  stampPoolGroupLaneRateLimits: new StampPoolGroupLaneRateLimits(),
  setPoolGroupParityCutover: new SetPoolGroupParityCutover(),
  clearPoolGroupRecordLegacyPools: new ClearPoolGroupRecordLegacyPools(),
} as const
