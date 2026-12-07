/**
 * Increment 2i (program groups P-L, P-H, P-T, P-G merged at `solana-groups-2i@6b40498`): the
 * instructions a 2h program does not have, as typed builders the write ops and planners share, and
 * {@link readPoolGroup2iState}, which tells whether a group and its lanes are still in their 2h
 * shape or written by 2i (and which runbook steps are left). Every builder refuses a 2h program
 * (`requireStage2i`) before encoding: a 2h program has none of these instructions.
 *
 * Later 2i groups extend this module: b1 (member policy assignment), b2 (paged writes and the fence)
 * and b3a (`State` sections) add their builders, their stage feature and their rows to
 * {@link POOL_GROUP_2I_WRITERS}; the detection keys on the program's answer, never the SDK version.
 *
 * @packageDocumentation
 */

import { type IdlTypes, BN } from '@coral-xyz/anchor'
import {
  type AccountMeta,
  type TransactionInstruction,
  PublicKey,
  SystemProgram,
} from '@solana/web3.js'

import type { BurnmintTokenPoolGroups } from '../../../../solana/idl/pool-groups-6b40498/BURN_MINT_TOKEN_POOL.ts'
import type { SolanaChain } from '../../../../solana/index.ts'
import {
  deriveTokenPoolChainConfigOverridePda,
  deriveTokenPoolChainConfigV2Pda,
} from '../../../../solana/token-pool.ts'
import { getMultipleAccountsInfoPaged } from '../../../../solana/utils.ts'
import { toLeArray } from '../../../../utils.ts'
import {
  deriveTokenPoolChainConfigPda,
  deriveTokenPoolConfigPda,
} from '../../programs/token-pool.ts'
import {
  type GroupAccount,
  GROUP_EXT_2I_REVISION,
  LANE_FLAG_RATE_LIMIT_SYNCED,
  groupExt2i,
  poolGroupPdas,
  poolGroupsCoder,
} from '../accounts.ts'
import { toBigInt } from '../decode.ts'
import type { PoolGroupExitNotice, PoolGroupGovernanceDelays } from '../exits.ts'
import { type PoolGroupLaneState, isUnread } from '../lane.ts'
import {
  type PoolGroupProgramStage,
  createPoolGroupProgram,
  poolGroupProgramStage,
  requireStage2i,
  withWritableKey,
} from '../program.ts'
import type { GetPoolGroup2iStateResult, PoolGroupLane2iState, PoolGroupLaneKey } from '../types.ts'
import { type ParsedPoolGroupRef, decodeOwned, readPoolGroup, simulationRefused } from './common.ts'
import { readPoolGroupLaneStates } from './lane.ts'
import { eventAccounts, uniqueKeys } from './write-common.ts'

const meta = (pubkey: PublicKey, isWritable: boolean): AccountMeta => ({
  pubkey,
  isSigner: false,
  isWritable,
})

/** `GROUP_HAS_REMOTE_TOKEN_SOURCE` (`GroupExt2i.provider_flags` bit 0, P-H B m-1). @internal */
export const GROUP_HAS_REMOTE_TOKEN_SOURCE = 1 << 0

/**
 * Lanes one `stamp_lane_rate_limits` carries at most: P-T measured 19 lanes, 62 locks and 323,956
 * CU with one record and a lookup table (`TestTokenPoolUpgradeFrom2h`, review B m5); the packer's
 * fit still decides below it.
 * @internal
 */
export const STAMP_LANES_PER_INSTRUCTION = 19

/**
 * The 2i writers that end the 2h → 2i rollback window (P-L recheck N8, P-T runbook): once one of
 * them writes 2i state, the program cannot be rolled back to 2h without losing it. Permissionless
 * ones can be run by anyone at any time after the upgrade. `detect` lists what each leaves behind.
 * @internal
 */
export const POOL_GROUP_2I_WRITERS = [
  {
    instruction: 'stamp_lane_rate_limits',
    permissionless: true,
    leaves: 'RATE_LIMIT_SYNCED lanes',
  },
  {
    instruction: 'init_lane_ftf_buckets',
    permissionless: true,
    leaves: "overrides holding the record's FTF configs",
  },
  {
    instruction: 'materialize_group_lanes',
    permissionless: true,
    leaves: 'RATE_LIMIT_SYNCED driven lanes',
  },
  { instruction: 'prove_lane_uid', permissionless: true, leaves: 'verified lane UIDs' },
  { instruction: 'link_lanes', permissionless: false, leaves: 'RATE_LIMIT_SYNCED lanes' },
  { instruction: 'init_group_lanes', permissionless: false, leaves: 'RATE_LIMIT_SYNCED lanes' },
  {
    instruction: 'assign_lane_policies',
    permissionless: false,
    leaves: 'stamped lanes, revision-2 lanes (a4 lock)',
  },
  { instruction: 'reset_lane_buckets', permissionless: false, leaves: 'RATE_LIMIT_SYNCED lanes' },
  { instruction: 'unlink_lanes (own_limits)', permissionless: false, leaves: 'own limits set' },
  {
    instruction: 'grant_role (fifth holder)',
    permissionless: false,
    leaves: 'GroupRoleGrant accounts',
  },
  {
    instruction: 'set_group_providers',
    permissionless: false,
    leaves: 'ProviderConfig, Group.ext',
  },
  { instruction: 'set_send_budget', permissionless: false, leaves: 'WIDE records' },
  {
    instruction: 'set_policy_remote_pool_entry',
    permissionless: false,
    leaves: 'PolicyRemotePoolEntry accounts',
  },
  { instruction: 'group_exit', permissionless: false, leaves: 'exit notices, released slots' },
] as const

// ─── builders ────────────────────────────────────────────────────────────────────────────────

/** What every 2i builder takes. @internal */
export type Stage2iBuild = {
  chain: SolanaChain
  program: PublicKey
  stage: PoolGroupProgramStage | undefined
  payer: PublicKey
  operation: string
}

const client = (b: Stage2iBuild) => createPoolGroupProgram(b.chain, b.program, b.payer)

/**
 * `stamp_lane_rate_limits` (P-T L2, permissionless): the source records (`record_count`, the group
 * record of the chain and each named RATE_LIMIT record) lead, then per lane `[ChainConfig,
 * ChainConfigV2, FTF override]`, all writable. Refused by the program on unlinked, revision-0
 * (`LaneNotMigrated`: `migrate_lanes` first) and stamped lanes (`LaneRateLimitAlreadySynced`).
 * @internal
 */
export async function stampLaneRateLimitsInstruction(
  b: Stage2iBuild,
  authority: PublicKey,
  selector: bigint,
  records: readonly PublicKey[],
  mints: readonly PublicKey[],
): Promise<TransactionInstruction> {
  requireStage2i(b.stage ?? '2h', b.program, b.operation, 'stamp_lane_rate_limits')
  const keys = uniqueKeys(records)
  return client(b)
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
export type GroupExitRequest =
  | {
      /** The token owner files a notice against a pause of `group` covering `mint`. */
      action: 'fileNotice'
      group: PublicKey
      mint: PublicKey
      /** A chain or lane pause's proof: the group chain record and the mint's lane on it. */
      pausedLane?: { selector: bigint }
    }
  | {
      /** Closes a notice: the token owner any time, anyone once expired (rent to its payer). */
      action: 'closeNotice'
      notice: PoolGroupExitNotice
    }
  | {
      /**
       * The token owner frees its `left` slot of `group` (the old group), once
       * `LEFT_SLOT_RELEASE_DELAY` passed; `chainSelectors` are the old group's chains (every one
       * is proved by the mint's lane PDA on it).
       */
      action: 'releaseLeftSlot'
      group: PublicKey
      mint: PublicKey
      chainSelectors: readonly bigint[]
    }

/**
 * `group_exit(action)` (P-G fix round 1, C7): `group`, the mint's `State` (writable), the exit
 * notice (writable: the PDA to create, the notice to close, or for the release the notice PDA as
 * the program's unused writable slot), the signer (writable: it pays a filing), the system program,
 * then the action's remaining accounts.
 * @internal
 */
export async function groupExitInstruction(
  b: Stage2iBuild,
  authority: PublicKey,
  request: GroupExitRequest,
): Promise<TransactionInstruction> {
  requireStage2i(b.stage ?? '2h', b.program, b.operation, 'group_exit')
  const { program } = b
  let group: PublicKey
  let mint: PublicKey
  let notice: PublicKey
  let remaining: AccountMeta[]
  let action
  switch (request.action) {
    case 'fileNotice':
      ;({ group, mint } = request)
      notice = poolGroupPdas.exitNotice(program, group, mint)
      remaining = request.pausedLane
        ? [
            meta(poolGroupPdas.groupChain(program, group, request.pausedLane.selector), false),
            meta(
              deriveTokenPoolChainConfigV2Pda(program, request.pausedLane.selector, mint),
              false,
            ),
          ]
        : []
      action = { fileNotice: { mint } }
      break
    case 'closeNotice':
      group = new PublicKey(request.notice.group)
      mint = new PublicKey(request.notice.mint)
      notice = new PublicKey(request.notice.address)
      remaining = [meta(new PublicKey(request.notice.rentPayer), true)]
      action = { closeNotice: {} }
      break
    case 'releaseLeftSlot':
      ;({ group, mint } = request)
      notice = poolGroupPdas.exitNotice(program, group, mint)
      remaining = request.chainSelectors.map((s) =>
        meta(deriveTokenPoolChainConfigV2Pda(program, s, mint), false),
      )
      action = { releaseLeftSlot: {} }
      break
  }
  const ix = await client(b)
    .methods.groupExit(action)
    .accountsStrict({
      group,
      state: deriveTokenPoolConfigPda(program, mint),
      exitNotice: notice,
      authority,
      systemProgram: SystemProgram.programId,
      ...eventAccounts(program),
    })
    .remainingAccounts(remaining)
    .instruction()
  return ix
}

/** What `set_group_providers` sets (P-H fix round 1, S-3). @internal */
export type GroupProvidersRequest =
  | {
      /** a11: where materialize reads a member's remote token. */
      kind: 'remoteTokenSource'
      source:
        | { kind: 'memberList' }
        | { kind: 'memberUniform' }
        | {
            kind: 'provider'
            program: PublicKey
            staticAccounts: PublicKey[]
            perMintEntry: boolean
          }
    }
  | {
      /** a17: the UID factory every linked lane's UID is verified against (`null` removes it). */
      kind: 'uidFactory'
      factory: { program: PublicKey; statics: PublicKey[]; perUidEntry: boolean } | null
      /** The group's chain selectors: every group record is rewritten (`IncompleteGroupChainSet`). */
      chainSelectors: readonly bigint[]
    }

/**
 * `set_group_providers(update)` on `GroupWrite`: remaining `[ProviderConfig (w, created if
 * missing), system program, the provider or factory program, the group records (w) for a factory
 * change]`; the authority pays the config (writable). CONNECTION's policy gate for the remote-token
 * source, CONFIG or TOKEN_MANAGER for the factory.
 * @internal
 */
export async function setGroupProvidersInstruction(
  b: Stage2iBuild,
  group: PublicKey,
  authority: PublicKey,
  request: GroupProvidersRequest,
): Promise<TransactionInstruction> {
  requireStage2i(b.stage ?? '2h', b.program, b.operation, 'set_group_providers')
  const config = poolGroupPdas.providerConfig(b.program, group, PublicKey.default)
  const lead = [meta(config, true), meta(SystemProgram.programId, false)]
  let update
  let rest: AccountMeta[]
  if (request.kind === 'remoteTokenSource') {
    const s = request.source
    update = {
      remoteTokenSource: {
        source:
          s.kind === 'memberList'
            ? { memberList: {} }
            : s.kind === 'memberUniform'
              ? { memberUniform: {} }
              : {
                  provider: {
                    0: {
                      program: s.program,
                      staticAccounts: s.staticAccounts,
                      perMintEntry: s.perMintEntry,
                    },
                  },
                },
      },
    }
    rest = s.kind === 'provider' ? [meta(s.program, false)] : []
  } else {
    const f = request.factory
    update = {
      uidFactory: {
        factory: f && { program: f.program, statics: f.statics, perUidEntry: f.perUidEntry },
      },
    }
    rest = [
      ...(f ? [meta(f.program, false)] : []),
      ...request.chainSelectors.map((s) =>
        meta(poolGroupPdas.groupChain(b.program, group, s), true),
      ),
    ]
  }
  const ix = await client(b)
    .methods.setGroupProviders(update)
    .accountsStrict({ group, authority, ...eventAccounts(b.program) })
    .remainingAccounts([...lead, ...rest])
    .instruction()
  return withWritableKey(ix, authority)
}

/**
 * `prove_lane_uid` (P-H a17, permissionless): remaining `[ProviderConfig, the lane's ChainConfigV2
 * (w), the factory program, its statics.., the UID entry when the factory keeps one per UID]`.
 * @internal
 */
export async function proveLaneUidInstruction(
  b: Stage2iBuild,
  group: PublicKey,
  authority: PublicKey,
  lane: { mint: PublicKey; selector: bigint },
  factory: { program: PublicKey; statics: PublicKey[]; uidEntry?: PublicKey },
): Promise<TransactionInstruction> {
  requireStage2i(b.stage ?? '2h', b.program, b.operation, 'prove_lane_uid')
  return client(b)
    .methods.proveLaneUid({
      mint: lane.mint,
      remoteChainSelector: new BN(lane.selector.toString()),
    })
    .accountsStrict({ group, authority, ...eventAccounts(b.program) })
    .remainingAccounts([
      meta(poolGroupPdas.providerConfig(b.program, group, PublicKey.default), false),
      meta(deriveTokenPoolChainConfigV2Pda(b.program, lane.selector, lane.mint), true),
      meta(factory.program, false),
      ...factory.statics.map((k) => meta(k, false)),
      ...(factory.uidEntry ? [meta(factory.uidEntry, false)] : []),
    ])
    .instruction()
}

/** A chain record of the group (`policyId` unset) or of a named policy. @internal */
export type RecordTargetRef = { selector: bigint; policyId?: number }

const recordAddress = (program: PublicKey, group: PublicKey, t: RecordTargetRef) =>
  t.policyId === undefined
    ? poolGroupPdas.groupChain(program, group, t.selector)
    : poolGroupPdas.policyChain(
        program,
        poolGroupPdas.policy(program, group, t.policyId),
        t.selector,
      )

const recordTarget = (t: RecordTargetRef) => ({
  remoteChainSelector: new BN(t.selector.toString()),
  policyId: t.policyId ?? null,
})

/**
 * `set_policy_remote_pool_entry` (P-L a15): a remote pool of a chain record beyond its 8 inline
 * pools, long format only (`PolicyRemotePoolEntryNeedsLong`), never both inline and an entry
 * (`PolicyRemotePoolDuplicate`). Adding pays the entry (the signer, writable); removing refunds
 * `rentReceiver`. Gate: `policy_gate(REMOTE_POOL)`.
 * @internal
 */
export async function setPolicyRemotePoolEntryInstruction(
  b: Stage2iBuild,
  group: PublicKey,
  authority: PublicKey,
  target: RecordTargetRef,
  address: Uint8Array,
  add: boolean,
  rentReceiver: PublicKey,
): Promise<TransactionInstruction> {
  requireStage2i(b.stage ?? '2h', b.program, b.operation, 'set_policy_remote_pool_entry')
  const record = recordAddress(b.program, group, target)
  return client(b)
    .methods.setPolicyRemotePoolEntry({
      target: recordTarget(target),
      address: { address: Buffer.from(address) },
      add,
    })
    .accountsStrict({
      group,
      record,
      entry: poolGroupPdas.policyRemotePoolEntry(b.program, record, address),
      authority,
      rentReceiver,
      systemProgram: SystemProgram.programId,
      ...eventAccounts(b.program),
    })
    .instruction()
}

/**
 * `set_send_budget` (P-L §8A): a record's send-budget mode (`NARROW` 0 / `WIDE` 1), or the owner's
 * recount of its wide lanes. Gate: `policy_gate(SECURITY)` (mode), the owner (recount).
 * @internal
 */
export async function setSendBudgetInstruction(
  b: Stage2iBuild,
  group: PublicKey,
  authority: PublicKey,
  target: RecordTargetRef,
  op: { mode: 'narrow' | 'wide' } | { recount: number },
): Promise<TransactionInstruction> {
  requireStage2i(b.stage ?? '2h', b.program, b.operation, 'set_send_budget')
  return client(b)
    .methods.setSendBudget({
      target: recordTarget(target),
      op:
        'mode' in op
          ? { mode: { mode: op.mode === 'wide' ? 1 : 0 } }
          : { recount: { wideLaneCount: op.recount } },
    })
    .accountsStrict({
      group,
      record: recordAddress(b.program, group, target),
      authority,
      ...eventAccounts(b.program),
    })
    .instruction()
}

// ─── views ───────────────────────────────────────────────────────────────────────────────────

/**
 * `get_governance_delays` (P-G, no accounts): the exit and release delays the deployed binary
 * enforces, and whether it is a test build (`short-governance-delays`). The release runbook refuses
 * a program that answers anything but 604,800 s three times with `testBuild: false`.
 * @throws {@link CCTOperationUnsupportedError} if the program refuses the view (a 2h program has
 *   no such instruction)
 * @internal
 */
export async function getGovernanceDelays(
  chain: SolanaChain,
  program: PublicKey,
  operation = 'getPoolGroupGovernanceDelays',
): Promise<PoolGroupGovernanceDelays> {
  const delays = await createPoolGroupProgram(chain, program)
    .methods.getGovernanceDelays()
    .accountsStrict({})
    .view()
    .catch((err: unknown) => simulationRefused(operation, err, 'get_governance_delays'))
  return {
    ownerExitDelay: toBigInt(delays.ownerExitDelay),
    ownerExitWindow: toBigInt(delays.ownerExitWindow),
    leftSlotReleaseDelay: toBigInt(delays.leftSlotReleaseDelay),
    testBuild: delays.testBuild,
  }
}

// ─── 2h / 2i detection ───────────────────────────────────────────────────────────────────────

/** @internal */
export type PoolGroup2iState = GetPoolGroup2iStateResult

/**
 * Reads where a pool group and the named lanes stand between 2h and 2i (`detect2iState`): the
 * program's stage, the group's shape, the records' versions, each lane's revision and stamp, and
 * the runbook steps left in their required order. Read-only, one group read plus one batch per
 * account kind.
 *
 * @param lanes - The lanes to classify (none: the group and its records only).
 * @internal
 */
export async function readPoolGroup2iState(
  chain: SolanaChain,
  ref: ParsedPoolGroupRef,
  lanes: readonly { mint: PublicKey; selector: bigint }[] = [],
  operation = 'getPoolGroup2iState',
): Promise<PoolGroup2iState> {
  const programStage = await poolGroupProgramStage(chain, ref.program, operation)
  const { group } = await readPoolGroup(operation, chain, ref)
  const ext = groupExt2i(group)
  const selectors = group.chainSelectors.map(toBigInt)
  const recordKeys = selectors.map((s) => poolGroupPdas.groupChain(ref.program, ref.group, s))
  const [recordInfos, states] = await Promise.all([
    getMultipleAccountsInfoPaged(chain.connection, recordKeys),
    readPoolGroupLaneStates(chain, ref.program, lanes),
  ])
  const records = recordKeys.flatMap((key, i) => {
    const info = recordInfos[i]
    if (!info) return []
    const r = decodeOwned('groupChainPolicy', info, key, ref.program)
    return [
      {
        remoteChainSelector: selectors[i]!,
        version: r.version,
        saturatedReleases: r.saturatedReleases,
        sendBudgetMode: r.sendBudgetMode === 1 ? ('wide' as const) : ('narrow' as const),
        uidFactoryGeneration: r.uidFactoryGeneration,
      },
    ]
  })
  const laneStates = states.flatMap((s): PoolGroupLane2iState[] =>
    s && !isUnread(s) && s.ext?.poolGroupAddress === ref.group.toBase58() ? [lane2iState(s)] : [],
  )
  return {
    programStage,
    groupShape: group.ext.extRevision === GROUP_EXT_2I_REVISION ? '2i' : '2h',
    ext: {
      extRevision: ext.extRevision,
      wideRecordCount: ext.wideRecordCount,
      nextAssignmentEpoch: ext.nextAssignmentEpoch,
      roleGrantCount: ext.roleGrantCount,
      uidFactoryGeneration: ext.uidFactoryGeneration,
      providerFlags: ext.providerFlags,
    },
    hasRoleGrants: ext.roleGrantCount > 0,
    hasRemoteTokenSource: (ext.providerFlags & GROUP_HAS_REMOTE_TOKEN_SOURCE) !== 0,
    maxBpsFee10000: group.maxBpsFee >= 10_000,
    records,
    lanes: laneStates,
    steps: runbookSteps(records, laneStates),
    rollbackWindowOpen:
      group.ext.extRevision !== GROUP_EXT_2I_REVISION &&
      laneStates.every((l) => !l.synced && l.revision < 2),
  }
}

/** One linked lane's 2i facts. @internal */
export function lane2iState(
  s: Pick<PoolGroupLaneState, 'mint' | 'selector' | 'ext' | 'v2'>,
): PoolGroupLane2iState {
  const ext = s.ext!
  const fee = s.v2?.lane.fee
  return {
    tokenAddress: s.mint.toBase58(),
    remoteChainSelector: s.selector,
    revision: ext.extRevision,
    synced: (ext.laneFlags & LANE_FLAG_RATE_LIMIT_SYNCED) !== 0,
    ccvInlineLockedUntil: ext.ccvInlineLockedUntil,
    feeBps10000:
      !!fee && (fee.finalityTransferFeeBps >= 10_000 || fee.fastFinalityTransferFeeBps >= 10_000),
  }
}

/**
 * The runbook steps left (P-T post-upgrade runbook, pure): version-1 records first
 * (`migrate_records`, which `init_lane_ftf_buckets` and the crank need), revision-0 lanes next
 * (`migrate_lanes`: the crank refuses them), then the crank over every linked lane not stamped.
 * @internal
 */
export function runbookSteps(
  records: readonly { remoteChainSelector: bigint; version: number }[],
  lanes: readonly PoolGroupLane2iState[],
): PoolGroup2iState['steps'] {
  const key = (l: PoolGroupLane2iState): PoolGroupLaneKey => ({
    tokenAddress: l.tokenAddress,
    remoteChainSelector: l.remoteChainSelector,
  })
  const steps: PoolGroup2iState['steps'] = []
  const oldRecords = records.filter((r) => r.version < 2).map((r) => r.remoteChainSelector)
  if (oldRecords.length) steps.push({ step: 'migrateRecords', lanes: [], selectors: oldRecords })
  const rev0 = lanes.filter((l) => l.revision === 0)
  if (rev0.length)
    steps.push({
      step: 'migrateLanes',
      lanes: rev0.map(key),
      selectors: [...new Set(rev0.map((l) => l.remoteChainSelector))],
    })
  const unstamped = lanes.filter((l) => !l.synced)
  if (unstamped.length)
    steps.push({
      step: 'stampLaneRateLimits',
      lanes: unstamped.map(key),
      selectors: [...new Set(unstamped.map((l) => l.remoteChainSelector))],
    })
  return steps
}

// ─── providers, external lists, role holders (2i readers) ───────────────────────────────────

/** `HOOK_FLAG_EXTERNAL_BLOCKLIST` / `_ENTRIES` / `_RAW_ENTRY` (`btp/groups.rs:578-582`). @internal */
export const HOOK_FLAG_EXTERNAL_BLOCKLIST = 1 << 0
/** @internal */
export const HOOK_FLAG_EXTERNAL_ENTRIES = 1 << 1
/** @internal */
export const HOOK_FLAG_EXTERNAL_RAW_ENTRY = 1 << 2

/** `REMOTE_TOKEN_ENTRY_SEED`: a provider's per-mint entry `[seed, mint, chain_le]` under the provider. */
const REMOTE_TOKEN_ENTRY_SEED = 'ccip_remote_token'
/** The UID factory's per-UID entry `[seed, uid]` under the factory. */
const UID_ENTRY_SEED = 'ccip_uid'

/** A decoded group-scope `ProviderConfig` (2i P-H). @internal */
export type PoolGroupProviderConfig = {
  address: PublicKey
  source:
    | { kind: 'memberList' }
    | { kind: 'memberUniform' }
    | { kind: 'provider'; program: PublicKey; staticAccounts: PublicKey[]; perMintEntry: boolean }
  uidFactory: { program: PublicKey; statics: PublicKey[]; perUidEntry: boolean } | null
  uidFactoryGeneration: number
}

/**
 * The group-scope `ProviderConfig` (`[providers, group, default key]`), or `null` while none was
 * written (the 2h `MemberList` behaviour).
 * @internal
 */
export async function readPoolGroupProviderConfig(
  chain: SolanaChain,
  program: PublicKey,
  group: PublicKey,
): Promise<PoolGroupProviderConfig | null> {
  const address = poolGroupPdas.providerConfig(program, group, PublicKey.default)
  const info = await chain.connection.getAccountInfo(address)
  if (!info || !info.owner.equals(program)) return null
  const c = poolGroupsCoder.types.decode<IdlTypes<BurnmintTokenPoolGroups>['ProviderConfig']>(
    'ProviderConfig',
    info.data.subarray(8),
  )
  const s = c.remoteTokenSource
  const provider = 'provider' in s ? s.provider?.[0] : undefined
  const source: PoolGroupProviderConfig['source'] = provider
    ? {
        kind: 'provider',
        program: provider.program,
        staticAccounts: provider.staticAccounts,
        perMintEntry: provider.perMintEntry,
      }
    : 'memberUniform' in s
      ? { kind: 'memberUniform' }
      : { kind: 'memberList' }
  return {
    address,
    source,
    uidFactory: c.uidFactory && {
      program: c.uidFactory.program,
      statics: c.uidFactory.statics,
      perUidEntry: c.uidFactory.perUidEntry,
    },
    uidFactoryGeneration: c.uidFactoryGeneration,
  }
}

/**
 * The provider prefix of `materialize_group_lanes` (P-H a11, `split_provider_prefix`): on a 2i
 * program whose group set a remote-token source, `[ProviderConfig, provider program, statics..]`
 * leads the lanes and, for a provider with per-mint entries, each lane adds its entry
 * `PDA(provider, [ccip_remote_token, mint, chain_le])` after its five accounts. Without it the
 * program resolves every lane as `MemberList`. Empty on 2h and on groups without a source.
 * @internal
 */
export async function materializeProviderPrefix(
  chain: SolanaChain,
  stage: PoolGroupProgramStage | undefined,
  program: PublicKey,
  group: PublicKey,
  groupAccount: Pick<GroupAccount, 'ext'>,
): Promise<{
  prefix: AccountMeta[]
  laneEntry: (mint: PublicKey, selector: bigint) => AccountMeta[]
}> {
  const none = { prefix: [], laneEntry: () => [] }
  if (stage !== '2i' || !(groupExt2i(groupAccount).providerFlags & GROUP_HAS_REMOTE_TOKEN_SOURCE))
    return none
  const config = await readPoolGroupProviderConfig(chain, program, group)
  if (!config) return none
  const s = config.source
  if (s.kind !== 'provider') return { prefix: [meta(config.address, false)], laneEntry: () => [] }
  return {
    prefix: [
      meta(config.address, false),
      meta(s.program, false),
      ...s.staticAccounts.map((k) => meta(k, false)),
    ],
    laneEntry: (mint, selector) =>
      s.perMintEntry
        ? [
            meta(
              PublicKey.findProgramAddressSync(
                [Buffer.from(REMOTE_TOKEN_ENTRY_SEED), mint.toBuffer(), toLeArray(selector, 8)],
                s.program,
              )[0],
              false,
            ),
          ]
        : [],
  }
}

/** The UID entry of a factory that keeps one per UID (`PDA(factory, [ccip_uid, uid])`). @internal */
export const uidEntryAddress = (factory: PublicKey, uid: Uint8Array): PublicKey =>
  PublicKey.findProgramAddressSync([Buffer.from(UID_ENTRY_SEED), uid], factory)[0]

/** A decoded `ExternalBlocklist` commitment (`[version, bump, program, list]`). @internal */
export async function readExternalBlocklist(
  chain: SolanaChain,
  program: PublicKey,
  commitment: PublicKey,
): Promise<{ program: string; list: string } | null> {
  const info = await chain.connection.getAccountInfo(commitment)
  if (!info || !info.owner.equals(program) || info.data.length < 8 + 2 + 64) return null
  return {
    program: new PublicKey(info.data.subarray(10, 42)).toBase58(),
    list: new PublicKey(info.data.subarray(42, 74)).toBase58(),
  }
}

/**
 * `observe_group_role_holders` computed from accounts (P-L R6): a role's inline holders, then its
 * grant holders; `complete` once every grant of the group was listed (`role_grant_count`).
 * @internal
 */
export function roleHoldersOf(
  group: Pick<GroupAccount, 'roles' | 'ext'>,
  grants: ReadonlyMap<string, number>,
  roleIndex: number,
): { holders: string[]; inlineCount: number; grantHolders: number; complete: boolean } {
  const set = group.roles.sets[roleIndex]
  const inline = (set?.holders ?? []).slice(0, set?.count ?? 0).map((k) => k.toBase58())
  const bit = 1 << roleIndex
  const viaGrant = [...grants]
    .filter(([h, mask]) => mask & bit && !inline.includes(h))
    .map(([h]) => h)
  return {
    holders: [...inline, ...viaGrant],
    inlineCount: inline.length,
    grantHolders: viaGrant.length,
    complete: grants.size >= groupExt2i(group).roleGrantCount,
  }
}
