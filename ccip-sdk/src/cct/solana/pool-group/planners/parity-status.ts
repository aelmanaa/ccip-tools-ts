/**
 * The 2h migration pre-flight (S8 §2.7.2 step 1, `getPoolGroupParityStatus`): for each pool group,
 * what its migration meets and the fix, read from its accounts only, so it runs on a 2g program
 * (before the upgrade) and on a 2h one. The rules it applies are the S8d ports: `convert_lane_2h`
 * (`predictLaneConversion`), the R5 overhead drift, G5 on the converted lane (`laneFailsClosed`),
 * the recount (`bindingMembers`, `recount`) and the G1 repair list.
 *
 * @packageDocumentation
 */

import { Buffer } from 'buffer'

import { BorshAccountsCoder } from '@coral-xyz/anchor'
import { type AccountInfo, PublicKey } from '@solana/web3.js'

import type { SolanaChain } from '../../../../solana/index.ts'
import { getMultipleAccountsInfoPaged } from '../../../../solana/utils.ts'
import { CCTParamsInvalidError } from '../../../errors.ts'
import type { MultiTokenPoolLaneKey } from '../../../multi-token-pool.ts'
import { decodeRemoteAddress } from '../../../remote-address.ts'
import {
  deriveTokenPoolConfigPda,
  deriveTokenPoolProgramDataPda,
} from '../../programs/token-pool.ts'
import {
  type GroupAccount,
  type GroupChainPolicyAccount,
  type PolicyChainRecordAccount,
  decodePoolGroupChainConfigV2,
  poolGroupPdas,
  poolGroupRecordView,
  poolStateAllowListLen,
  readStateGroupTail,
} from '../accounts.ts'
import { decodeFeeConfig, decodeParity, decodeRateLimitConfig, toBigInt } from '../decode.ts'
import {
  type IdlPolicySections,
  type PoolGroupLaneState,
  type Unread,
  isUnread,
  laneFailsClosed,
  laneFeeFailure,
  laneMembershipFailure,
  laneSectionsFor,
} from '../lane.ts'
import { decodeOwned, listProgramAccounts, memcmp } from '../operations/common.ts'
import { type PoolGroupLaneRequest, readPoolGroupLaneStates } from '../operations/lane.ts'
import { overheadDriftReason, predictLaneConversion } from '../operations/migration.ts'
import { laneId } from '../operations/write-common.ts'
import { getPoolGroupProgramFeatures } from '../program.ts'
import { bindingMembers, recount } from './bind-decimals.ts'
import type { PoolGroupParityLaneItem, PoolGroupParityStatus } from './types.ts'

/** The fix text of a 2g write, made before the upgrade with the S7 SDK. */
const BEFORE = 'before the upgrade, with SDK ≤ mttp/s7 (a 2g write): '

/**
 * A revision-0 linked lane as `migrate_lanes` leaves it (pure): revision 1, RemotePool inline (cases
 * i and ii, trusting the CONNECTION record in case ii, in its format) or on the record (case iii);
 * DestOverhead already follows FEE at revision 0. For the G5 rules of the converted lane.
 * @internal
 */
export function convertedLaneState(
  state: PoolGroupLaneState,
  conversion: Exclude<ReturnType<typeof predictLaneConversion>, { refused: unknown }>,
  recordFormat: IdlPolicySections['connection']['poolDataFormat'] | null,
): PoolGroupLaneState {
  const ext = state.ext!
  const connection = ext.typeSource.connection
  const trust = conversion.case === 'recordWithCopiedPools' && connection.kind !== 'inline'
  return {
    ...state,
    ext: {
      ...ext,
      extRevision: 1,
      typeSource: {
        ...ext.typeSource,
        remotePool: conversion.case === 'recordUnchanged' ? connection : { kind: 'inline' },
      },
      trustedPoolsSource: trust ? connection : null,
      ...(trust && recordFormat && { poolDataFormat: 'long' in recordFormat ? 'long' : 'legacy' }),
    },
  }
}

/** Everything a group's pre-flight reads. */
type GroupRead = {
  address: PublicKey
  group: GroupAccount
  records: { selector: bigint; address: PublicKey; record: GroupChainPolicyAccount }[]
  policies: {
    id: number
    address: PublicKey
    version: number
    recordTypes: string[]
    rateLimitDecimals: number | null
    records: { selector: bigint; record: PolicyChainRecordAccount }[]
  }[]
  lanes: PoolGroupLaneRequest[]
}

/**
 * Lists the pool groups of `program` (`getProgramAccounts` on the `Group` discriminator).
 * @throws {@link CCTParamsInvalidError} if the RPC refuses `getProgramAccounts`
 * @internal
 */
export async function listPoolGroups(
  operation: string,
  chain: SolanaChain,
  program: PublicKey,
): Promise<PublicKey[]> {
  const accounts = await listProgramAccounts(
    operation,
    chain,
    program,
    [memcmp(0, BorshAccountsCoder.accountDiscriminator('Group'))],
    { param: 'poolGroupAddresses', fix: 'pass poolGroupAddresses' },
  )
  return accounts.map((a) => a.pubkey).sort((a, b) => a.toBase58().localeCompare(b.toBase58()))
}

/**
 * Every linked and driven lane of `program`, by group (`getProgramAccounts` on `ChainConfigV2`,
 * discriminator @0 and version 2 @9; the group is in the tail, past a variable body).
 * @internal
 */
export async function listProgramLanes(
  operation: string,
  chain: SolanaChain,
  program: PublicKey,
): Promise<Map<string, PoolGroupLaneRequest[]>> {
  const accounts = await listProgramAccounts(
    operation,
    chain,
    program,
    [
      memcmp(0, BorshAccountsCoder.accountDiscriminator('ChainConfigV2')),
      memcmp(9, Uint8Array.of(2)),
    ],
    {
      param: 'connection',
      fix: 'the pre-flight must see every lane: use an RPC that serves getProgramAccounts',
    },
  )
  const out = new Map<string, PoolGroupLaneRequest[]>()
  for (const { pubkey, account } of accounts) {
    let lane
    try {
      lane = decodePoolGroupChainConfigV2(account.data, pubkey.toBase58())
    } catch {
      continue // not a pool-group tail
    }
    const group = lane.ext?.poolGroupAddress
    if (!group) continue
    const list = out.get(group) ?? []
    list.push({ mint: new PublicKey(lane.mint), selector: lane.remoteChainSelector, v2: account })
    out.set(group, list)
  }
  return out
}

/** Reads one group: the group, its chain records, its named policies and their records. */
async function readGroup(
  chain: SolanaChain,
  program: PublicKey,
  address: PublicKey,
  lanes: PoolGroupLaneRequest[],
): Promise<GroupRead> {
  const [info] = await getMultipleAccountsInfoPaged(chain.connection, [address])
  if (!info)
    throw new CCTParamsInvalidError(
      'getPoolGroupParityStatus',
      'poolGroupAddresses',
      `no pool group at ${address.toBase58()}`,
    )
  const group = decodeOwned('group', info, address, program)
  const selectors = group.chainSelectors.map(toBigInt)
  const gcps = selectors.map((s) => poolGroupPdas.groupChain(program, address, s))
  const policyAddresses = Array.from({ length: group.nextPolicyId }, (_, id) =>
    poolGroupPdas.policy(program, address, id),
  )
  const infos = await getMultipleAccountsInfoPaged(chain.connection, [...gcps, ...policyAddresses])
  const records = gcps.flatMap((a, i) => {
    const r = infos[i]
    return r
      ? [
          {
            selector: selectors[i]!,
            address: a,
            record: decodeOwned('groupChainPolicy', r, a, program),
          },
        ]
      : []
  })
  const policies = policyAddresses.flatMap((a, id) => {
    const r = infos[gcps.length + id]
    if (!r) return []
    const policy = decodeOwned('policy', r, a, program)
    const view = poolGroupRecordView(policy)
    return [
      {
        id,
        address: a,
        version: policy.version,
        recordTypes: view.recordTypes as string[],
        rateLimitDecimals: view.rateLimitDecimals,
        selectors: policy.chainSelectors.map(toBigInt),
      },
    ]
  })
  const recordKeys = policies.flatMap((p) =>
    p.selectors.map((s) => poolGroupPdas.policyChain(program, p.address, s)),
  )
  const recordInfos = await getMultipleAccountsInfoPaged(chain.connection, recordKeys)
  let at = 0
  return {
    address,
    group,
    records,
    policies: policies.map(({ selectors: sels, ...p }) => ({
      ...p,
      records: sels.flatMap((s) => {
        const key = recordKeys[at]!
        const r = recordInfos[at++]
        return r ? [{ selector: s, record: decodeOwned('policyChainRecord', r, key, program) }] : []
      }),
    })),
    lanes,
  }
}

/** A record's fee, as the 2h rules judge a dormant one (10,000 bps, or enabled without gas). */
function feeRecordFailure(sections: IdlPolicySections): string | null {
  const fee = decodeFeeConfig(sections.fee.tokenTransferFeeConfig)
  if (Math.max(fee.finalityTransferFeeBps, fee.fastFinalityTransferFeeBps) >= 10_000)
    return `its fee charges ${Math.max(fee.finalityTransferFeeBps, fee.fastFinalityTransferFeeBps)} bps (InvalidTokenTransferFeeBps once a revision-1 lane reads it)`
  if (fee.isEnabled && fee.destGasOverhead === 0)
    return 'its fee is enabled without a destination gas overhead (DestOverheadNotFound once a revision-1 lane reads it)'
  return null
}

/**
 * The pre-flight of the given groups (every group of the program by default).
 * @throws {@link CCTParamsInvalidError} if a group does not exist, or the RPC refuses
 *   `getProgramAccounts`
 * @internal
 */
export async function readParityStatus(
  operation: string,
  chain: SolanaChain,
  program: PublicKey,
  opts: { groups?: PublicKey[]; newProgramSize?: number; pendingInboundFtf?: boolean } = {},
): Promise<PoolGroupParityStatus> {
  const observedAt = BigInt(await chain.connection.getSlot('confirmed'))
  const parity2h = (await getPoolGroupProgramFeatures(chain, program)).includes('parity2h')
  const groups = opts.groups ?? (await listPoolGroups(operation, chain, program))
  const lanesByGroup = await listProgramLanes(operation, chain, program)
  const status: PoolGroupParityStatus = {
    poolProgramAddress: program.toBase58(),
    parity2h,
    observedAt,
    groups: [],
    records: [],
    policies: [],
    flaggedRecords: [],
    stateSlack: [],
    ownPoolsOverflow: [],
    decimalsPerTarget: [],
    onboardingFrozen: [],
    laneTotalDrift: [],
    emptyRemotePoolRecords: [],
    overheadDrift: [],
    ftfRepair: [],
    failClosedAfterMigration: [],
    failClosedRecords: [],
    legacyRecords: [],
    revisionZeroLanes: [],
    ftfRefill: [],
    unreadableLanes: [],
    extend: parity2h ? null : await extendOf(chain, program, opts.newProgramSize),
    blockers: [],
  }
  const before = (fix: string) => (parity2h ? fix : `${BEFORE}${fix}`)
  for (const address of groups) {
    const read = await readGroup(
      chain,
      program,
      address,
      lanesByGroup.get(address.toBase58()) ?? [],
    )
    applyGroup(status, read, await readPoolGroupLaneStates(chain, program, read.lanes), before)
    status.stateSlack.push(...(await stateSlackOf(chain, program, read.lanes)))
  }
  if (opts.pendingInboundFtf) status.pendingInboundFtf = await pendingInbound(chain, status)
  status.blockers = blockersOf(status)
  return status
}

/** Fills the lists of one group (pure over what was read). */
function applyGroup(
  status: PoolGroupParityStatus,
  read: GroupRead,
  read2: readonly (PoolGroupLaneState | null | Unread)[],
  before: (fix: string) => string,
): void {
  const g = read.address.toBase58()
  const parity = decodeParity(read.group.parity)
  status.groups.push({
    poolGroupAddress: g,
    version: read.group.version,
    owner: read.group.owner.toBase58(),
    parityCutover: parity.parityCutover,
    rateLimitDecimals: parity.rateLimitDecimals,
    bindingSession: parity.bindingSession,
  })
  // review S8e minor 5: on 2g, the prediction for the upgrade (every pre-2h group is unbound)
  if (parity.rateLimitDecimals === null && !parity.parityCutover)
    status.onboardingFrozen.push({
      poolGroupAddress: g,
      reason: `${status.parity2h ? '' : 'from the upgrade on: '}the group's RATE_LIMIT decimals are unbound: links and lane creations drawing RATE_LIMIT from it, joins and materializations refuse it (RateLimitDecimalsUnbound) until it is bound (step 5b, or 11 when its lanes' decimals are mixed)`,
    })
  const recordList: {
    ref: { policyId: number | null; remoteChainSelector: bigint }
    sections: IdlPolicySections
    version: number
    total: number
  }[] = [
    ...read.records.map((r) => ({
      ref: { policyId: null, remoteChainSelector: r.selector },
      sections: r.record.policy,
      version: r.record.version,
      total: r.record.memberLaneCount,
    })),
    ...read.policies.flatMap((p) =>
      p.records.map((r) => ({
        ref: { policyId: p.id, remoteChainSelector: r.selector },
        sections: r.record.sections,
        version: r.record.version,
        total: r.record.laneRefCount,
      })),
    ),
  ]
  for (const p of read.policies)
    status.policies.push({
      poolGroupAddress: g,
      policyId: p.id,
      version: p.version,
      recordTypes: p.recordTypes,
      rateLimitDecimals: p.rateLimitDecimals,
    })
  const states: PoolGroupLaneState[] = []
  read2.forEach((s, i) => {
    const r = read.lanes[i]!
    const key = { tokenAddress: r.mint.toBase58(), remoteChainSelector: r.selector }
    if (!s) return
    if (isUnread(s)) status.unreadableLanes.push({ ...key, poolGroupAddress: g, reason: s.reason })
    else states.push(s)
  })
  const policyIdOf = (address: string | null | undefined) =>
    read.policies.find((p) => p.address.toBase58() === address)?.id
  for (const r of recordList) {
    status.records.push({ poolGroupAddress: g, ...r.ref, version: r.version })
    const pools = r.sections.connection.remotePools
    const flagged = pools.filter((p) => p.allowLegacyPoolData)
    if (flagged.length) {
      const lanes = states
        .filter((s) => {
          const ext = s.ext!
          const on = (src: { kind: string; slot?: number } | null) =>
            !!src &&
            (r.ref.policyId === null
              ? src.kind === 'default'
              : src.kind === 'policy' && policyIdOf(ext.policySlots[src.slot!]) === r.ref.policyId)
          return (
            s.selector === r.ref.remoteChainSelector &&
            (ext.extRevision < 1
              ? on(ext.typeSource.connection)
              : on(ext.typeSource.remotePool) || on(ext.trustedPoolsSource))
          )
        })
        .map((s) => ({ tokenAddress: s.mint.toBase58(), remoteChainSelector: s.selector }))
      status.flaggedRecords.push({
        poolGroupAddress: g,
        ...r.ref,
        pools: flagged.map((p) =>
          decodeRemoteAddress(Buffer.from(p.address.address), r.ref.remoteChainSelector),
        ),
        lanes,
      })
    }
    if ('legacy32' in r.sections.connection.poolDataFormat && pools.length && r.version < 2)
      status.legacyRecords.push({
        poolGroupAddress: g,
        ...r.ref,
        pools: pools.length,
        fix: 'a pre-2h Legacy32 record can only lose pools, or move to long (G8): write its RemotePool in long format to add pools',
      })
    const failure = feeRecordFailure(r.sections)
    if (failure)
      status.failClosedRecords.push({
        poolGroupAddress: g,
        ...r.ref,
        reason: failure,
        fix: before('write a fee below 10,000 bps with a destination gas overhead on the record'),
        ...(!status.parity2h && { beforeUpgrade: true }),
      })
  }
  // per lane: revision 0, the conversion, its G5 rules, the G1 repair
  for (const s of states) {
    const ext = s.ext!
    const key = { tokenAddress: s.mint.toBase58(), remoteChainSelector: s.selector }
    const item = (
      reason: string,
      fix: string,
      beforeUpgrade: boolean,
    ): PoolGroupParityLaneItem => ({
      ...key,
      poolGroupAddress: g,
      reason,
      fix: beforeUpgrade ? before(fix) : fix,
      ...(beforeUpgrade && !status.parity2h && { beforeUpgrade: true }),
    })
    if (ext.typeSource.rateLimit.kind !== 'inline' && s.ftfOverride !== 'governed')
      status.ftfRepair.push({
        ...key,
        poolGroupAddress: g,
        action: s.ftfOverride === 'standard' ? 'takeOver' : 'create',
      })
    if (
      ext.typeSource.rateLimit.kind !== 'inline' &&
      s.ftfOverride === 'governed' &&
      ftfBucketsEmpty(s)
    )
      status.ftfRefill.push({ ...key, poolGroupAddress: g })
    if (ext.extRevision >= 1) {
      const fails = laneFailsClosed(s)
      if (!isUnread(fails))
        for (const f of fails) {
          if (f.code === 'RemotePoolRecordNotFound')
            status.emptyRemotePoolRecords.push(
              item(
                f.reason,
                "give the record its remote pools (in 'long'), or move RemotePool inline",
                false,
              ),
            )
        }
      // review S8e minor 3: G5 judged alone, not behind an earlier failure of the lane
      const fee = laneFeeFailure(s)
      if (fee && !isUnread(fee))
        status.failClosedAfterMigration.push({
          ...item(
            fee.reason,
            "enable the fee and set a gas overhead on the lane's FEE / DestOverhead source",
            false,
          ),
          code: fee.code,
        })
      continue
    }
    status.revisionZeroLanes.push({ ...key, poolGroupAddress: g, groupDriven: ext.groupDriven })
    const connection = ext.typeSource.connection
    const record =
      connection.kind === 'inline'
        ? null
        : connection.kind === 'default'
          ? (s.groupChain?.record.policy.connection ?? null)
          : (s.named.get(connection.slot)?.record.sections.connection ?? null)
    if (connection.kind !== 'inline' && !record) {
      status.unreadableLanes.push({
        ...key,
        poolGroupAddress: g,
        reason: 'it takes CONNECTION from a record that cannot be read',
      })
      continue
    }
    const own = s.chainConfig.base.remote.poolAddresses.map((p) => Buffer.from(p.address))
    const predicted = predictLaneConversion(own, record)
    if ('refused' in predicted) {
      if (predicted.refused === 'MigrationNeedsRecordPools')
        status.emptyRemotePoolRecords.push(
          item(
            'it takes CONNECTION and RemotePool from a record with no remote pools and has no own pools: migrate_lanes refuses it (MigrationNeedsRecordPools), where on 2g it still sends',
            record && 'legacy32' in record.poolDataFormat
              ? 'toward a standard (legacy) remote: unlink it and link it again with RemotePool inline in Legacy32 (note 17 D5)'
              : "give the record its remote pools in 'long' format (G8)",
            true,
          ),
        )
      else
        status.ownPoolsOverflow.push(
          item(
            `converted it would hold more than 32 own pools (TooManyLaneRemotePools)`,
            'remove own pools first',
            true,
          ),
        )
      continue
    }
    const drift = overheadDriftReason(s, predicted, record)
    if (drift)
      status.overheadDrift.push(
        item(
          drift,
          'give the record its DestOverhead comes from an enabled fee with at least 192 destination bytes',
          true,
        ),
      )
    // review S8e minor 3: G5 on the converted lane, judged alone; S9c: a lane a membership rule
    // stops (a mint that is not a bound member after the cutover, rule 6) fails closed whatever
    // its fee, so its conversion brings no new failure (as the migration's judge sees it)
    const convertedState = convertedLaneState(s, predicted, record?.poolDataFormat ?? null)
    const stopped = laneMembershipFailure(convertedState)
    const converted = stopped && !isUnread(stopped) ? undefined : laneFeeFailure(convertedState)
    if (converted && isUnread(converted))
      status.unreadableLanes.push({
        ...key,
        poolGroupAddress: g,
        reason: `its fee once migrated cannot be judged: ${converted.reason}`,
      })
    else if (converted)
      status.failClosedAfterMigration.push({
        ...item(
          `once migrated: ${converted.reason}`,
          "enable the fee and set a gas overhead (below 10,000 bps, at least 32 bytes) on the lane's FEE / DestOverhead source; unfixed, migratePoolGroupToParity leaves it at revision 0 unless acknowledge.failClosedLanes lists it",
          true,
        ),
        code: converted.code,
      })
  }
  // RATE_LIMIT targets: the group and every named policy carrying it
  const targets: {
    target: 'group' | { policyId: number }
    address: string | null
    bound: number | null
  }[] = [
    { target: 'group', address: null, bound: parity.rateLimitDecimals },
    ...read.policies
      .filter((p) => p.recordTypes.includes('rateLimit'))
      .map((p) => ({
        target: { policyId: p.id },
        address: p.address.toBase58(),
        bound: p.rateLimitDecimals,
      })),
  ]
  for (const t of targets) {
    const members = (() => {
      try {
        return bindingMembers(states, g, t.address)
      } catch {
        return null // a member whose mint cannot be read (listed in unreadableLanes)
      }
    })()
    if (!members) continue
    const drawing = members.filter((m) => m.refs & (1 << 2))
    const values = [...new Set(drawing.map((m) => m.decimals))].sort((a, b) => a - b)
    status.decimalsPerTarget.push({
      poolGroupAddress: g,
      target: t.target,
      bound: t.bound,
      lanes: drawing.map((m) => ({
        tokenAddress: m.tokenAddress,
        remoteChainSelector: m.remoteChainSelector,
        decimals: m.decimals,
      })),
      values,
      uniform: values.length <= 1,
    })
    const found = new Map<bigint, number>()
    for (const m of members)
      found.set(m.remoteChainSelector, (found.get(m.remoteChainSelector) ?? 0) + 1)
    const stored = recordList
      .filter((r) => r.ref.policyId === (t.target === 'group' ? null : t.target.policyId))
      .map((r) => ({ remoteChainSelector: r.ref.remoteChainSelector, total: r.total }))
    const { up, down } = recount(found, stored)
    for (const sel of up)
      status.laneTotalDrift.push({
        poolGroupAddress: g,
        policyId: t.target === 'group' ? null : t.target.policyId,
        remoteChainSelector: sel,
        stored: stored.find((x) => x.remoteChainSelector === sel)!.total,
        found: found.get(sel) ?? 0,
        fix: "the binding's Finish goes to the owner, whose raise-only repair sets the total to the lanes proved",
      })
    for (const d of down)
      status.laneTotalDrift.push({
        poolGroupAddress: g,
        policyId: t.target === 'group' ? null : t.target.policyId,
        remoteChainSelector: d.remoteChainSelector,
        stored: d.total,
        found: d.found,
        fix: 'check the enumeration (an RPC that served getProgramAccounts partially); if the lanes do not exist the total is an accounting error: report it to the program team (the binding cannot finish, a cutover blocker for the group)',
      })
  }
}

/**
 * Whether a governed FTF override is empty where it matters: every direction whose record FTF limit
 * is enabled with a capacity holds 0, and there is one (a disabled record FTF limit keeps 0 tokens
 * after any refill, review S8g fork run). An unread record counts both directions.
 * @internal
 */
export function ftfBucketsEmpty(s: PoolGroupLaneState): boolean {
  const tokens = s.ftfOverrideTokens
  if (!tokens) return false
  const record = laneSectionsFor(s, 'rateLimit')
  if (!record || isUnread(record)) return tokens.inbound === 0n && tokens.outbound === 0n
  const limited = (
    [
      ['inbound', record.rateLimit.ftfInbound],
      ['outbound', record.rateLimit.ftfOutbound],
    ] as const
  ).filter(([, cfg]) => {
    const c = decodeRateLimitConfig(cfg)
    return c.enabled && c.capacity > 0n
  })
  return limited.length > 0 && limited.every(([d]) => tokens[d] === 0n)
}

/** `State` accounts with bytes no known tail explains (the token pause refuses them). */
async function stateSlackOf(
  chain: SolanaChain,
  program: PublicKey,
  lanes: readonly PoolGroupLaneRequest[],
): Promise<PoolGroupParityStatus['stateSlack']> {
  const mints = [...new Set(lanes.map((l) => l.mint.toBase58()))]
  const infos = await getMultipleAccountsInfoPaged(
    chain.connection,
    mints.map((m) => deriveTokenPoolConfigPda(program, new PublicKey(m))),
  )
  return mints.flatMap((m, i) => {
    const info = infos[i]
    if (!info?.owner.equals(program)) return []
    let tail
    try {
      tail = readStateGroupTail(info.data, poolStateAllowListLen(info.data))
    } catch {
      return []
    }
    return tail.layout === 'invalid'
      ? [
          {
            tokenAddress: m,
            extraBytes: tail.extraBytes,
            fix: 'the pool State has bytes no known layout explains: setPoolGroupTokenPause refuses the mint (InvalidStateLayout); not fixable through the SDK, report it',
          },
        ]
      : []
  })
}

/** The ProgramData allocation (2g, for the extend). */
async function extendOf(
  chain: SolanaChain,
  program: PublicKey,
  newProgramSize: number | undefined,
): Promise<PoolGroupParityStatus['extend']> {
  let info: AccountInfo<Buffer> | null
  try {
    info = await chain.connection.getAccountInfo(deriveTokenPoolProgramDataPda(program))
  } catch {
    return null
  }
  if (!info) return null
  // UpgradeableLoaderState::ProgramData: 45 header bytes, then the ELF
  const allocatedBytes = info.data.length - 45
  return {
    allocatedBytes,
    ...(newProgramSize !== undefined && {
      newProgramSize,
      extendBytes: Math.max(0, newProgramSize - allocatedBytes),
    }),
  }
}

/**
 * Step 2 (best effort): messages toward this chain the CCIP API reports not executed, for the G1
 * lanes' remote tokens. The API filters by source token but not by finality.
 */
async function pendingInbound(
  chain: SolanaChain,
  status: PoolGroupParityStatus,
): Promise<NonNullable<PoolGroupParityStatus['pendingInboundFtf']>> {
  const api = chain.apiClient
  if (!api)
    return {
      available: false,
      note: 'no CCIP API client on the chain: list the pending faster-than-finality messages toward the G1 lanes yourself before the upgrade',
      messages: [],
    }
  const messages: NonNullable<PoolGroupParityStatus['pendingInboundFtf']>['messages'] = []
  // review S8e minor 7: every page (up to a bound), and what was left out is said
  const truncated: string[] = []
  const failed: string[] = []
  for (const lane of status.ftfRepair) {
    try {
      let page = await api.searchMessages(
        {
          sourceChainSelector: lane.remoteChainSelector,
          destChainSelector: chain.network.chainSelector,
          q: lane.tokenAddress,
        },
        { limit: PENDING_PAGE },
      )
      for (let pages = 1; ; pages++) {
        for (const m of page.data)
          if (m.status !== 'SUCCESS')
            messages.push({
              messageId: m.messageId,
              status: m.status,
              remoteChainSelector: lane.remoteChainSelector,
              tokenAddress: lane.tokenAddress,
            })
        if (!page.hasNextPage || !page.cursor) break
        if (pages >= PENDING_MAX_PAGES) {
          truncated.push(laneId(lane))
          break
        }
        page = await api.searchMessages(undefined, { cursor: page.cursor, limit: PENDING_PAGE })
      }
    } catch {
      // best effort: an API failure lists nothing more for that lane, and says so
      failed.push(laneId(lane))
    }
  }
  return {
    available: true,
    note: [
      'filtered by token and chain, not by finality: each listed message may or may not have asked for faster-than-finality; one that fails after the migration is re-executed manually (ccip-cli manual-exec)',
      ...(truncated.length
        ? [
            `truncated after ${PENDING_MAX_PAGES * PENDING_PAGE} messages for: ${truncated.join(', ')}`,
          ]
        : []),
      ...(failed.length ? [`the CCIP API failed for: ${failed.join(', ')}`] : []),
    ].join('; '),
    messages,
  }
}

/** Messages per CCIP API page, and the pages read per lane, of the pending-inbound list. */
const PENDING_PAGE = 50
const PENDING_MAX_PAGES = 20

/** One line per blocker. */
function blockersOf(status: PoolGroupParityStatus): string[] {
  const out: string[] = []
  const lanes = (xs: readonly MultiTokenPoolLaneKey[]) => xs.map(laneId).join(', ')
  if (status.emptyRemotePoolRecords.length)
    out.push(
      `case (iii) lanes on records with no remote pools: ${lanes(status.emptyRemotePoolRecords)}`,
    )
  if (status.overheadDrift.length) out.push(`overhead drift (R5): ${lanes(status.overheadDrift)}`)
  if (status.ownPoolsOverflow.length)
    out.push(`more than 32 own pools: ${lanes(status.ownPoolsOverflow)}`)
  if (status.failClosedAfterMigration.length)
    out.push(
      `fail closed once migrated (G5; left at revision 0 unless acknowledged): ${lanes(status.failClosedAfterMigration)}`,
    )
  if (status.stateSlack.length)
    out.push(`pool States with slack: ${status.stateSlack.map((s) => s.tokenAddress).join(', ')}`)
  const down = status.laneTotalDrift.filter((d) => d.found < d.stored)
  if (down.length)
    out.push(
      `lane totals above the lanes found (the binding cannot finish): ${down.map((d) => `${d.poolGroupAddress}/${d.policyId ?? 'group'}/${d.remoteChainSelector}`).join(', ')}`,
    )
  if (status.unreadableLanes.length) out.push(`unreadable lanes: ${lanes(status.unreadableLanes)}`)
  return out
}
