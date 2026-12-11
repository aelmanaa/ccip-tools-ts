/**
 * Linked lanes (S5): `link_lanes`, `unlink_lanes`, `init_group_lanes`, `set_lane_pool_data`.
 * Program of record: chainlink-ccip-solana 7558722, `burnmint-token-pool/src/instructions/groups/`
 * `lanes.rs` and `lane_pool_data.rs`.
 *
 * Every write runs the shared write guard: the program computes the post-state in a simulation, and
 * a lane the write makes live (linking clears a lane's own pauses; a created lane on an unpaused
 * chain is live at once) runs the lane check as the write leaves it. Lanes the write links or
 * creates are judged although no listing before the write holds them.
 *
 * @packageDocumentation
 */

import { BN } from '@coral-xyz/anchor'
import {
  createAssociatedTokenAccountIdempotentInstruction,
  getAssociatedTokenAddressSync,
} from '@solana/spl-token'
import {
  type AccountInfo,
  type AccountMeta,
  type TransactionInstruction,
  PublicKey,
  SystemProgram,
} from '@solana/web3.js'

import { encodeAddressToAny } from '../../../../shared/codec.ts'
import type { SolanaChain } from '../../../../solana/index.ts'
import {
  deriveTokenPoolChainConfigOverridePda,
  deriveTokenPoolChainConfigV2Pda,
} from '../../../../solana/token-pool.ts'
import { getMultipleAccountsInfoPaged } from '../../../../solana/utils.ts'
import { getAddressBytes } from '../../../../utils.ts'
import { CCTParamsInvalidError } from '../../../errors.ts'
import type {
  MultiTokenPoolLaneFinding,
  MultiTokenPoolRemoteAttestation,
  PoolDataFormat,
} from '../../../multi-token-pool.ts'
import {
  decodeRemoteAddress,
  parseRemoteAddress,
  parseUniqueRemoteAddresses,
} from '../../../remote-address.ts'
import type { SolanaGenerateParams } from '../../operation.ts'
import { deriveTokenAdminRegistryPda } from '../../programs/router.ts'
import {
  deriveTokenPoolChainConfigPda,
  deriveTokenPoolFeeVaultPda,
} from '../../programs/token-pool.ts'
import {
  type ParsedRateLimitConfig,
  parseRateLimitConfig,
} from '../../token-pool/operations/set-chain-rate-limit.ts'
import { parseOptionalPublicKey, parsePublicKey } from '../../validate.ts'
import {
  type PoolGroupStateTail,
  decodePoolGroupChainConfigV2,
  decodePoolGroupMember,
  poolGroupPdas,
  poolGroupRecordView,
} from '../accounts.ts'
import { POLICY_TYPE_INDEX, POOL_GROUP_POLICY_TYPES, decodeSections } from '../decode.ts'
import { MAX_EXIT_NOTICES, requirePausedExit } from '../exits.ts'
import { type PoolGroupLaneState, isUnread, laneFormat, laneHasProvider } from '../lane.ts'
import type { PoolGroupPackItem } from '../packer.ts'
import { createPoolGroupProgram, requireStage, stageAtLeast } from '../program.ts'
import type { PoolState } from '../remote-lane.ts'
import { type PoolGroupRoleGrant, attachRoleGrants, readRoleGrants } from '../role-grants.ts'
import { type SectionRoles, requireGate, roleBit } from '../roles.ts'
import { requireInlineFeeConfig } from '../sections.ts'
import {
  type ParsedPoolGroupWrite,
  type PoolGroupWritePlan,
  type StagedPoolGroupWrite,
  PoolGroupWriteOperation,
  parseWriteBase,
} from '../write-operation.ts'
import type {
  InitPoolGroupLanesParams,
  LinkPoolGroupLanesParams,
  PoolGroupGuardOptions,
  SetPoolGroupLanePoolDataParams,
  UnlinkPoolGroupLanesParams,
} from '../write-types.ts'
import {
  type ParsedPoolGroupRef,
  decodeOwned,
  parsePoolGroupProgram,
  parseTokenAddresses,
  readPoolGroup,
  validateSelector,
} from './common.ts'
import { readPausedExits } from './group-exit.ts'
import { readPoolGroupLaneStates } from './lane.ts'
import { listMintLanes, requireStateLayout } from './member-slots.ts'
import {
  CONFIRM_LEGACY_POOL_DATA,
  requireLegacyConfirmed,
  requireLegacyTowardStandardPools,
  requireNoBindingSession,
  requireRateLimitDecimals,
} from './parity-guards.ts'
import { toIdlRateLimit } from './policies.ts'
import { readPoolGroupProviderConfig, uidEntryAddress } from './providers.ts'
import {
  type ParsedGroupWrite,
  bigField,
  byteArrayField,
  decodeOne,
  eventAccounts,
  everyLane,
  field,
  fittedItems,
  keyField,
  laneId,
  laneKeyOf,
  membershipApprover,
  mintsOfPoolStates,
  optionalSigner,
  parseGroupWrite,
  parseLaneKeys,
  poolGroupTrustOf,
  proposalBase,
  readPoolStates,
  requireExpectedGroupOwner,
  sealLanes,
  setLanePauseInstruction,
  signerRole,
  unsealLanes,
} from './write-common.ts'

/** `CLASS_SOURCE_INLINE` and `CLASS_SOURCE_GROUP_DEFAULT` (groups.rs). */
const SOURCE = { inline: 0, default: 1 } as const

/** Accounts per lane of `link_lanes` (lanes.rs:31). */
const LINK_LANE_ACCOUNTS = 6
/** Accounts per lane of `unlink_lanes` (lanes.rs:34). */
const UNLINK_LANE_ACCOUNTS = 4

/**
 * Parses a link's type sources: each of the six types `'inline'` or `'default'` (named policies are
 * assigned after linking, with `assignPoolGroupLanePolicies`), as the `type_source[6]` bytes.
 * @throws {@link CCTParamsInvalidError} if a type is missing or has another source
 */
function parseLinkTypeSource(operation: string, value: unknown): number[] {
  if (typeof value !== 'object' || value === null)
    throw new CCTParamsInvalidError(operation, 'typeSource', 'must give a source for every type')
  return POOL_GROUP_POLICY_TYPES.map((type) => {
    const v: unknown = Reflect.get(value, type)
    if (v !== 'inline' && v !== 'default')
      throw new CCTParamsInvalidError(
        operation,
        `typeSource.${type}`,
        "must be 'inline' or 'default' (assign named policies after linking, with assignPoolGroupLanePolicies)",
      )
    return SOURCE[v]
  })
}

/** Parses an optional boolean flag (default `false`). */
function parseFlag(operation: string, param: string, value: unknown): boolean {
  if (value === undefined) return false
  if (typeof value !== 'boolean')
    throw new CCTParamsInvalidError(operation, param, 'must be a boolean')
  return value
}

/** The fee vault token account of a mint's pool (`require_fee_vault`, lanes.rs:865-881). @internal */
export function feeVaultTokenAccount(program: PublicKey, pool: PoolState): PublicKey {
  return getAssociatedTokenAddressSync(
    pool.state.mint,
    deriveTokenPoolFeeVaultPda(program, pool.state.mint),
    true,
    pool.state.tokenProgram,
  )
}

/**
 * Whether an address still needs its token account created: absent, or holding only lamports
 * (system-owned, no data), as a pre-funded address does (note 45).
 * @internal
 */
export const isPrefundedOnly = (info: AccountInfo<Buffer> | null | undefined): boolean =>
  !info || (info.owner.equals(SystemProgram.programId) && info.data.length === 0)

/**
 * The idempotent creations of the fee vault token accounts that do not exist yet: a linked lane
 * must be able to collect its group's BPS fee, so the program refuses a lane without one
 * (`MissingFeeVaultTokenAccount`); any payer may create it.
 * @internal
 */
export async function missingFeeVaults(
  chain: SolanaChain,
  program: PublicKey,
  payer: PublicKey,
  pools: readonly PoolState[],
): Promise<Map<string, TransactionInstruction>> {
  const vaults = pools.map((p) => feeVaultTokenAccount(program, p))
  const infos = await getMultipleAccountsInfoPaged(chain.connection, vaults)
  const out = new Map<string, TransactionInstruction>()
  pools.forEach((pool, i) => {
    // note 45: a lamport-only (system-owned) address is no vault yet
    if (!isPrefundedOnly(infos[i])) return
    out.set(
      pool.state.mint.toBase58(),
      createAssociatedTokenAccountIdempotentInstruction(
        payer,
        vaults[i]!,
        deriveTokenPoolFeeVaultPda(program, pool.state.mint),
        pool.state.mint,
        pool.state.tokenProgram,
      ),
    )
  })
  return out
}

/** The CONNECTION pools of a chain record, decoded. */
const recordPools = (record: { policy: Parameters<typeof decodeSections>[0] }, selector: bigint) =>
  decodeSections(record.policy, 0n, selector).connection.remotePools.map((p) => p.address)

/** A writable or read-only meta. @internal */
export const meta = (pubkey: PublicKey, isWritable: boolean): AccountMeta => ({
  pubkey,
  isSigner: false,
  isWritable,
})

/**
 * Packs per-lane items: each item is one instruction of as many lanes as fit, preceded by the fee
 * vault creations its lanes need.
 * @internal
 */
export async function laneBatchItems<L extends { mint: PublicKey; metas: AccountMeta[] }>(
  operation: string,
  chain: SolanaChain,
  parsed: ParsedPoolGroupWrite,
  lanes: L[],
  build: (chunk: L[]) => Promise<TransactionInstruction>,
  signerRoles: PoolGroupPackItem['signerRoles'],
  prelude: ReadonlyMap<string, TransactionInstruction> = new Map(),
): Promise<PoolGroupPackItem[]> {
  return fittedItems(operation, chain, parsed, lanes, build, {
    ...(signerRoles && { signerRoles }),
    tokenAddressesOf: (chunk) => chunk.map((l) => l.mint.toBase58()),
    describe: (l) => `the lane of ${l.mint.toBase58()}`,
    // a lane's fee vault is created in the same transaction, first: fitted with it (the size
    // overran at 10 fresh mints on the fork) and simulated with it (an item's simulation runs its
    // prelude first, `fittedItems` `itemOf`). Review 53-B B-9: sized by bytes alone, `link_lanes`
    // and `init_group_lanes` on fresh mints with 8 + 8 group lists packed 7-9 lanes, which the
    // program aborts out of memory (6 land, note 52 heap table); simulated, such a chunk is split
    ...(prelude.size && {
      preludeOf: (chunk: L[]) =>
        chunk.flatMap((l) => {
          const ix = prelude.get(l.mint.toBase58())
          return ix ? [ix] : []
        }),
    }),
  })
}

// ─── link_lanes ──────────────────────────────────────────────────────────────────────────────

/** The lanes of a write: by mint, or (from a proposal) by their pool `State` accounts. */
type LaneMints = { mints: PublicKey[] } | { states: PublicKey[] }

/** The mints of `lanes`. */
const mintsOf = (operation: string, chain: SolanaChain, program: PublicKey, lanes: LaneMints) =>
  'mints' in lanes
    ? Promise.resolve(lanes.mints)
    : mintsOfPoolStates(operation, chain, program, lanes.states)

type ParsedJoinedLanes = ParsedGroupWrite & {
  selector: bigint
  /** `type_source[6]`, by `PolicyType` index. */
  typeSource: number[]
  /** `allow_legacy_from_own_pools`. */
  allowLegacy: boolean
  /** The lanes the caller confirms widening to legacy data (`confirmLegacyPoolData`), as ids. */
  confirmedLegacy: string[]
  groupApprover?: PublicKey
}

/** Shared parse of a link or creation: the selector, type sources, legacy flag and co-signer. */
function parseJoinedLaneBase(
  operation: string,
  params:
    | SolanaGenerateParams<LinkPoolGroupLanesParams>
    | SolanaGenerateParams<InitPoolGroupLanesParams>,
): ParsedJoinedLanes {
  return {
    ...parseGroupWrite(operation, params),
    selector: validateSelector(operation, 'remoteChainSelector', params.remoteChainSelector),
    typeSource: parseLinkTypeSource(operation, params.typeSource),
    allowLegacy: parseFlag(operation, 'allowLegacyFromOwnPools', params.allowLegacyFromOwnPools),
    confirmedLegacy: parseLaneKeys(
      operation,
      CONFIRM_LEGACY_POOL_DATA,
      params.confirmLegacyPoolData,
    ).map(laneId),
    ...(params.groupApprover !== undefined && {
      groupApprover: parsePublicKey(operation, 'groupApprover', params.groupApprover),
    }),
  }
}

/** A proposal's base for a link or creation: authority, co-signer, chain, type sources and flag. */
function joinedFromInstruction(
  ref: ParsedPoolGroupRef,
  first: { ix: TransactionInstruction; data: unknown },
  guardOptions: PoolGroupGuardOptions,
  sealed: Readonly<Record<string, unknown>>,
): ParsedJoinedLanes {
  const owner = optionalSigner(first.ix.keys[2]?.pubkey, ref.program)
  return {
    ...proposalBase(ref, first.ix.keys[3]!.pubkey, guardOptions),
    selector: bigField(field(first.data, 'params', 'remoteChainSelector')) ?? 0n,
    typeSource: byteArrayField(field(first.data, 'params', 'typeSource')),
    allowLegacy: field(first.data, 'params', 'allowLegacyFromOwnPools') === true,
    confirmedLegacy: unsealLanes(sealed, CONFIRM_LEGACY_POOL_DATA).map(laneId),
    ...(owner && { groupApprover: owner }),
  }
}

/**
 * Reads what a link or creation needs: the group (its owner must be `expectedOwner`, default
 * `authority`), the chain record, and the pools of `mints` (owned by `authority`); and runs the 2h
 * pre-flights both share (S8 §3.3, §3.4): no open binding session; RATE_LIMIT from the group needs
 * the chain record bound to each mint's decimals; own pools sending legacy data need every lane in
 * `confirmLegacyPoolData`.
 */
async function readJoinTarget(
  operation: string,
  chain: SolanaChain,
  parsed: ParsedJoinedLanes,
  mints: readonly PublicKey[],
) {
  const { ref, authority, selector } = parsed
  const gcpAddress = poolGroupPdas.groupChain(ref.program, ref.group, selector)
  const {
    group,
    extras: [gcpInfo],
  } = await readPoolGroup(operation, chain, { program: ref.program, group: ref.group }, [
    gcpAddress,
  ])
  requireExpectedGroupOwner(operation, group.owner, ref.expectedOwner ?? authority)
  if (!gcpInfo)
    throw new CCTParamsInvalidError(
      operation,
      'remoteChainSelector',
      `the pool group has no chain record for ${selector}: add it with addPoolGroupChain`,
    )
  const gcp = decodeOwned('groupChainPolicy', gcpInfo, gcpAddress, ref.program)
  requireNoBindingSession(operation, group)
  const pools = await readPoolStates(operation, chain, ref.program, mints, authority)
  if (parsed.typeSource[POLICY_TYPE_INDEX.rateLimit] === SOURCE.default) {
    const binding = poolGroupRecordView(gcp).rateLimitDecimals
    pools.forEach((pool, i) =>
      requireRateLimitDecimals(
        operation,
        `tokenAddresses[${i}]`,
        binding,
        mints[i]!.toBase58(),
        pool.state.decimals,
        `the pool group's chain record for ${selector}`,
      ),
    )
  }
  requireLegacyConfirmed(
    operation,
    parsed.allowLegacy
      ? mints.map((m) => laneId({ tokenAddress: m.toBase58(), remoteChainSelector: selector }))
      : [],
    parsed.confirmedLegacy,
  )
  // 2h group 3 (G6): only a bound member of the group links (`count_linked_lane`,
  // `MintNotGroupMember`), after the refusals above (group 3 deviation 3: the program's order)
  pools.forEach((pool, i) => {
    requireStateLayout(mints[i]!, pool.address, pool.tail)
    const t = pool.tail
    if (!(t.layout === 'group64' && t.member && t.group === ref.group.toBase58()))
      throw new CCTParamsInvalidError(
        operation,
        `tokenAddresses[${i}]`,
        `${mints[i]!.toBase58()} is not a bound member of this pool group (MintNotGroupMember): join it (joinPoolGroup), or bind a pre-2h member (bindPoolGroupMembers), before linking`,
      )
  })
  // legacy data from own pools needs the approver even under open membership (Q8)
  const owner = membershipApprover(
    operation,
    group,
    parsed.groupApprover,
    authority,
    parsed.budget,
    parsed.allowLegacy,
  )
  return { group, gcp, gcpAddress, pools, owner }
}

/** The sealed legacy confirmation of a link or creation (S8 §3.3). */
const legacySeal = (parsed: ParsedJoinedLanes) =>
  sealLanes(
    CONFIRM_LEGACY_POOL_DATA,
    parsed.confirmedLegacy.flatMap((id) => laneKeyOf(id) ?? []),
  )

/** The signers of a link or creation: the pool owner, and the group owner while membership is closed. */
const joinSigners = (authority: PublicKey, owner: PublicKey | null) => ({
  [authority.toBase58()]: 'pool-owner' as const,
  ...(owner && !owner.equals(authority) && { [owner.toBase58()]: 'pool-group-role' as const }),
})

type ParsedLink = ParsedJoinedLanes & { lanes: LaneMints }

/** Links existing lanes of one chain to the pool group, in place. */
export class LinkPoolGroupLanes extends PoolGroupWriteOperation<
  LinkPoolGroupLanesParams,
  ParsedLink
> {
  readonly name = 'linkPoolGroupLanes'

  /** @throws {@link CCTParamsInvalidError} if a param is invalid */
  protected override prepare(params: SolanaGenerateParams<LinkPoolGroupLanesParams>): ParsedLink {
    const mints = parseTokenAddresses(this.name, params.tokenAddresses)
    if (!mints?.length)
      throw new CCTParamsInvalidError(this.name, 'tokenAddresses', 'must name at least one lane')
    return { ...parseJoinedLaneBase(this.name, params), lanes: { mints } }
  }

  /**
   * `link_lanes`, as many lanes per instruction as one transaction fits; a missing fee vault token
   * account is created first in the same transaction. Linking clears the lanes' own pauses: a lane
   * on an unpaused chain goes live, and the make-live check runs on it.
   * @throws {@link CCTParamsInvalidError} if the group's owner is not `expectedOwner`, `authority`
   *   does not own a lane's pool, a lane has no `ChainConfigV2` or is already linked, two signers
   *   would be needed under Squads, or a guard refuses
   */
  protected async plan(
    chain: SolanaChain,
    parsed: StagedPoolGroupWrite<ParsedLink>,
  ): Promise<PoolGroupWritePlan<object>> {
    const { ref, authority, selector } = parsed
    const mints = await mintsOf(this.name, chain, ref.program, parsed.lanes)
    const { group, gcp, gcpAddress, pools, owner } = await readJoinTarget(
      this.name,
      chain,
      parsed,
      mints,
    )
    const states = await readPoolGroupLaneStates(
      chain,
      ref.program,
      mints.map((mint) => ({ mint, selector })),
    )
    const findings: MultiTokenPoolLaneFinding[] = []
    const lanes = mints.map((mint, i) => {
      const where = `the lane of ${mint.toBase58()} toward ${selector}`
      const s = states[i]
      if (!s)
        throw new CCTParamsInvalidError(
          this.name,
          `tokenAddresses[${i}]`,
          `${where} does not exist: create it in the group with initPoolGroupLanes`,
        )
      // a lane with a factory UID refuses legacy pool data whatever the flag (S8c leftover)
      if (parsed.allowLegacy && !isUnread(s) && s.ext?.uid)
        findings.push({
          check: 'POOL_DATA_FORMAT_MISMATCH',
          severity: 'warning',
          tokenAddress: mint.toBase58(),
          remoteChainSelector: selector,
          reason: `${where} has a factory UID, which refuses legacy pool data whatever allowLegacyFromOwnPools says: its own pools still need long data`,
        })
      if (isUnread(s))
        throw new CCTParamsInvalidError(this.name, `tokenAddresses[${i}]`, `${where}: ${s.reason}`)
      if (!s.v2)
        throw new CCTParamsInvalidError(
          this.name,
          `tokenAddresses[${i}]`,
          `${where} has no ChainConfigV2 (LaneConfigV2Missing): create it with initChainConfigV2`,
        )
      if (s.ext?.poolGroupAddress)
        throw new CCTParamsInvalidError(
          this.name,
          `tokenAddresses[${i}]`,
          `${where} is already linked to the pool group ${s.ext.poolGroupAddress} (LaneAlreadyLinked)`,
        )
      // review S8b m1: G7 on the fee parts the lane keeps inline, which go live at link
      // (`require_linkable_inline_fee`)
      const f = s.v2.lane.fee
      requireInlineFeeConfig(
        this.name,
        `tokenAddresses[${i}]`,
        {
          destGasOverhead: f.destGasOverhead,
          destBytesOverhead: f.destBytesOverhead,
          finalityFee: f.finalityFeeUSDCents,
          fastFinalityFee: f.fastFinalityFeeUSDCents,
          finalityBpsFee: f.finalityTransferFeeBps,
          fastFinalityBpsFee: f.fastFinalityTransferFeeBps,
          isEnabled: f.isEnabled,
        },
        {
          fee: parsed.typeSource[POLICY_TYPE_INDEX.fee] === SOURCE.inline,
          overhead: parsed.typeSource[POLICY_TYPE_INDEX.destOverhead] === SOURCE.inline,
        },
      )
      const pool = pools[i]!
      return {
        mint,
        ownPools: s.chainConfig.base.remote.poolAddresses.map((p) =>
          decodeRemoteAddress(Buffer.from(p.address), selector),
        ),
        metas: [
          meta(pool.address, true), // 2h group 3: `State` writable (`count_linked_lane`)
          meta(deriveTokenPoolChainConfigPda(ref.program, selector, mint), true),
          meta(deriveTokenPoolChainConfigV2Pda(ref.program, selector, mint), true),
          meta(deriveTokenPoolChainConfigOverridePda(ref.program, selector, mint), true),
          meta(deriveTokenAdminRegistryPda(pool.state.router, mint), false),
          meta(feeVaultTokenAccount(ref.program, pool), false),
        ],
      }
    })
    const client = createPoolGroupProgram(chain, ref.program, parsed.payer)
    const items = await laneBatchItems(
      this.name,
      chain,
      parsed,
      lanes,
      (chunk) =>
        client.methods
          .linkLanes({
            remoteChainSelector: new BN(selector.toString()),
            typeSource: parsed.typeSource,
            allowLegacyFromOwnPools: parsed.allowLegacy,
          })
          .accountsStrict({
            group: ref.group,
            groupChainPolicy: gcpAddress,
            groupApprover: owner,
            authority,
            systemProgram: SystemProgram.programId,
            ...eventAccounts(ref.program),
          })
          .remainingAccounts(chunk.flatMap((l) => l.metas))
          .instruction(),
      joinSigners(authority, owner),
      await missingFeeVaults(chain, ref.program, parsed.payer, pools),
    )
    const trusted =
      parsed.typeSource[POLICY_TYPE_INDEX.remotePool] === SOURCE.default
        ? recordPools(gcp, selector)
        : [...new Set(lanes.flatMap((l) => l.ownPools))]
    // b1 (note 33 open item 2): a hand-linked lane of an assigned member reads the group default
    // as its member's policy, and starts stale until resynced
    const assigned = stageAtLeast(parsed.programStage, '2i-b1')
      ? await assignedMembers(chain, ref.program, ref.group, mints)
      : []
    return {
      group: ref.group,
      items,
      judge: { failsClosedSeverity: 'error' },
      judgeEach: true,
      ...(findings.length && { findings }),
      ...(assigned.length && {
        followUps: () => [
          {
            operation: 'resyncPoolGroupMemberLanes',
            reason:
              'these members were assigned policies: their new lanes stay stale (fail closed) until resynced (permissionless)',
            inputs: { tokenAddresses: assigned, remoteChainSelectors: [selector] },
          },
        ],
      }),
      expected: {
        'group.owner': group.owner.toBase58(),
        'group.openMembership': group.openMembership,
        [`lanes.${selector}.linked`]: mints.map((m) => [m.toBase58(), false]),
        ...legacySeal(parsed),
      },
      extra: {
        poolGroupTrust: await poolGroupTrustOf(this.name, chain, ref, group, [
          { remoteChainSelector: selector, addresses: trusted },
        ]),
      },
    }
  }

  /** The lanes and class sources a proposal links (per lane: `State` first, after 7 accounts). */
  protected fromInstructions(
    ref: ParsedPoolGroupRef,
    instructions: readonly TransactionInstruction[],
    guardOptions: PoolGroupGuardOptions,
    sealed: Readonly<Record<string, unknown>>,
  ): ParsedLink {
    const ixs = decodeOne(this.name, instructions, ['linkLanes'], false)
    return {
      ...joinedFromInstruction(ref, ixs[0]!, guardOptions, sealed),
      lanes: { states: everyLane(ixs, 7, LINK_LANE_ACCOUNTS) },
    }
  }
}

// ─── unlink_lanes ────────────────────────────────────────────────────────────────────────────

type ParsedUnlink = ParsedGroupWrite & {
  selector: bigint
  lanes: LaneMints
  /** The pauser lifting the lanes' own group pause in the same transaction (S9d B1). */
  liftBy?: PublicKey
  /** The token leaves (the removal's pause flow): lanes left not serving are warnings (S9d B1). */
  leaving: boolean
  /** 2i P-T: the own limits the unlinked lanes keep (`own_limits`). */
  ownLimits?: ParsedLaneOwnLimits
}

/** `LaneOwnLimits`, family-neutral. @internal */
export type ParsedLaneOwnLimits = {
  inbound: ParsedRateLimitConfig
  outbound: ParsedRateLimitConfig
  ftf?: { inbound: ParsedRateLimitConfig; outbound: ParsedRateLimitConfig }
}

/** Parses `ownLimits` (both FTF configs or neither). @internal */
export function parseLaneOwnLimits(
  operation: string,
  value: unknown,
): ParsedLaneOwnLimits | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'object' || value === null)
    throw new CCTParamsInvalidError(operation, 'ownLimits', 'must be an object')
  const at = (k: string): unknown => Reflect.get(value, k)
  const ftfIn = at('ftfInbound')
  const ftfOut = at('ftfOutbound')
  if ((ftfIn === undefined) !== (ftfOut === undefined))
    throw new CCTParamsInvalidError(
      operation,
      'ownLimits',
      'ftfInbound and ftfOutbound go together (the FTF pair of a lane with an override)',
    )
  return {
    inbound: parseRateLimitConfig(operation, 'ownLimits.inbound', at('inbound')),
    outbound: parseRateLimitConfig(operation, 'ownLimits.outbound', at('outbound')),
    ...(ftfIn !== undefined && {
      ftf: {
        inbound: parseRateLimitConfig(operation, 'ownLimits.ftfInbound', ftfIn),
        outbound: parseRateLimitConfig(operation, 'ownLimits.ftfOutbound', ftfOut),
      },
    }),
  }
}

const rlOf = (v: unknown): ParsedRateLimitConfig | undefined => {
  const capacity = bigField(field(v, 'capacity'))
  const rate = bigField(field(v, 'rate'))
  const enabled = field(v, 'enabled')
  return typeof enabled === 'boolean' && capacity !== undefined && rate !== undefined
    ? { enabled, capacity, rate }
    : undefined
}

/**
 * The `own_limits` of a proposal's unlink instructions (each sends one; the FTF pair only where a
 * lane has an override): the default pair from any, the FTF pair from one that carries it.
 * @internal
 */
export function ownLimitsOfData(values: readonly unknown[]): ParsedLaneOwnLimits | undefined {
  const sent = values.filter((v) => v !== null && v !== undefined)
  const inbound = rlOf(field(sent[0], 'inbound'))
  const outbound = rlOf(field(sent[0], 'outbound'))
  if (!inbound || !outbound) return undefined
  const withFtf = sent.find((v) => rlOf(field(v, 'ftfInbound')) && rlOf(field(v, 'ftfOutbound')))
  return {
    inbound,
    outbound,
    ...(withFtf && {
      ftf: {
        inbound: rlOf(field(withFtf, 'ftfInbound'))!,
        outbound: rlOf(field(withFtf, 'ftfOutbound'))!,
      },
    }),
  }
}

/** The sealed form of own limits (strings, so the snapshot hash is stable). */
const ownLimitsSeal = (l: ParsedLaneOwnLimits) => {
  const rl = (c: ParsedRateLimitConfig) => [c.enabled, String(c.capacity), String(c.rate)]
  return [rl(l.inbound), rl(l.outbound), ...(l.ftf ? [rl(l.ftf.inbound), rl(l.ftf.outbound)] : [])]
}

/**
 * The `own_limits` one unlink instruction sends: the FTF pair only for lanes with an FTF override
 * (`hasOverride`), as the program requires (`InvalidInputs` otherwise). @internal
 */
export const idlLaneOwnLimits = (limits: ParsedLaneOwnLimits, hasOverride: boolean) => ({
  inbound: toIdlRateLimit(limits.inbound),
  outbound: toIdlRateLimit(limits.outbound),
  ftfInbound: hasOverride && limits.ftf ? toIdlRateLimit(limits.ftf.inbound) : null,
  ftfOutbound: hasOverride && limits.ftf ? toIdlRateLimit(limits.ftf.outbound) : null,
})

/** The named policy records a lane references on its chain (the unlink's derivation, reused by detach). @internal */
export const laneRecords = (program: PublicKey, s: PoolGroupLaneState) =>
  (s.ext?.policySlots ?? []).flatMap((p) =>
    p ? [poolGroupPdas.policyChain(program, new PublicKey(p), s.selector).toBase58()] : [],
  )

/** Unlinks lanes of one chain from the pool group; the lane owner signs alone. */
export class UnlinkPoolGroupLanes extends PoolGroupWriteOperation<
  UnlinkPoolGroupLanesParams,
  ParsedUnlink
> {
  readonly name = 'unlinkPoolGroupLanes'

  /** @throws {@link CCTParamsInvalidError} if a param is invalid */
  protected override prepare(
    params: SolanaGenerateParams<UnlinkPoolGroupLanesParams>,
  ): ParsedUnlink {
    const mints = parseTokenAddresses(this.name, params.tokenAddresses)
    if (!mints?.length)
      throw new CCTParamsInvalidError(this.name, 'tokenAddresses', 'must name at least one lane')
    const liftBy = parseOptionalPublicKey(this.name, 'liftLanePauseBy', params.liftLanePauseBy)
    if (liftBy && params.budget?.executor === 'squads-v4')
      throw new CCTParamsInvalidError(
        this.name,
        'liftLanePauseBy',
        'a Squads vault signs alone: lift the lane pause in its own proposal first (setPoolGroupLanePause), then unlink',
      )
    const ownLimits = parseLaneOwnLimits(this.name, params.ownLimits)
    return {
      ...parseGroupWrite(this.name, params),
      selector: validateSelector(this.name, 'remoteChainSelector', params.remoteChainSelector),
      lanes: { mints },
      ...(liftBy && { liftBy }),
      leaving: params.leaving === true,
      ...(ownLimits && { ownLimits }),
    }
  }

  /**
   * `unlink_lanes`: the named records the lanes reference first (writable), then per lane its
   * `State`, `ChainConfig`, `ChainConfigV2` and FTF override. A lane that trusted the group's pools
   * and keeps only its own drops them: confirm with `confirmDropped` (A21).
   * @throws {@link CCTParamsInvalidError} if a lane is not linked to the group, is group-driven
   *   (close it with closePoolGroupLanes), `authority` does not own its pool, or a guard refuses
   */
  protected async plan(
    chain: SolanaChain,
    parsed: StagedPoolGroupWrite<ParsedUnlink>,
  ): Promise<PoolGroupWritePlan<object>> {
    const { ref, authority, selector } = parsed
    const mints = await mintsOf(this.name, chain, ref.program, parsed.lanes)
    const gcpAddress = poolGroupPdas.groupChain(ref.program, ref.group, selector)
    const { group } = await readPoolGroup(this.name, chain, ref)
    const pools = await readPoolStates(this.name, chain, ref.program, mints, authority)
    const states = await readPoolGroupLaneStates(
      chain,
      ref.program,
      mints.map((mint) => ({ mint, selector })),
    )
    if (parsed.ownLimits)
      requireStage(parsed.programStage, '2i', ref.program, this.name, 'ownLimits (own_limits)')
    // 2i P-G a1: a paused unlink passes with the owner's matured, unexpired exit notice
    const exits = await readPausedExits(chain, parsed.programStage, ref.program, ref.group, mints)
    const boundLanes: string[] = []
    const lanes = mints.map((mint, i) => {
      const where = `the lane of ${mint.toBase58()} toward ${selector}`
      const s = states[i]
      if (!s || isUnread(s) || s.ext?.poolGroupAddress !== ref.group.toBase58())
        throw new CCTParamsInvalidError(
          this.name,
          `tokenAddresses[${i}]`,
          `${where} is not linked to this pool group${s && isUnread(s) ? ` (${s.reason})` : ''} (LaneNotLinkedToGroup)`,
        )
      if (s.ext.groupDriven)
        throw new CCTParamsInvalidError(
          this.name,
          `tokenAddresses[${i}]`,
          `${where} is group-driven (LaneGroupDriven): it leaves with closePoolGroupLanes, after the member drops the chain or the group stops admitting it`,
        )
      // G11 (lanes.rs:478-488): the token owner cannot move a lane out of its group's pause; with
      // `liftLanePauseBy` the lane's own pause is lifted first in the same transaction (S9d B1)
      const pause = unlinkBlockingPause(s, pools[i]!.tail, ref.group, {
        laneLifted: !!parsed.liftBy,
      })
      const notice = pause
        ? requirePausedExit(this.name, `tokenAddresses[${i}]`, where, pause, mint.toBase58(), exits)
        : undefined
      const t = pools[i]!.tail
      if (t.layout === 'group64' && t.member && t.group === ref.group.toBase58())
        boundLanes.push(mint.toBase58())
      const paused: readonly [boolean, boolean] = [s.ext.pausedOutbound, s.ext.pausedInbound]
      if (parsed.liftBy && (paused[0] || paused[1]))
        requireGate(
          this.name,
          group,
          parsed.liftBy,
          { kind: 'pause', current: paused, requested: [false, false] },
          'set_lane_pause',
        )
      return {
        mint,
        lifted: !!parsed.liftBy && (paused[0] || paused[1]),
        refs: laneRecords(ref.program, s),
        // read-only: the unlink only reads it (the leave closes its notice)
        notice: notice && meta(new PublicKey(notice.address), false),
        hasOverride: s.ftfOverride === 'standard' || s.ftfOverride === 'governed',
        metas: [
          meta(pools[i]!.address, true), // 2h group 3: `State` writable (releases the count)
          meta(deriveTokenPoolChainConfigPda(ref.program, selector, mint), true),
          meta(deriveTokenPoolChainConfigV2Pda(ref.program, selector, mint), true),
          meta(deriveTokenPoolChainConfigOverridePda(ref.program, selector, mint), true),
        ],
      }
    })
    const client = createPoolGroupProgram(chain, ref.program, parsed.payer)
    // S9d B1: each paused lane's `set_lane_pause(false, false)` by the pauser, in the unlink's own
    // transaction and before it (the prelude), so the judge simulates both: the post-state is the
    // unlinked lane, never a live linked one
    const lifts = new Map<string, TransactionInstruction>()
    for (const l of lanes.filter((x) => x.lifted))
      lifts.set(
        l.mint.toBase58(),
        await setLanePauseInstruction(
          client,
          ref,
          l.mint,
          parsed.liftBy!,
          [false, false],
          [meta(deriveTokenPoolChainConfigV2Pda(ref.program, selector, l.mint), true)],
        ),
      )
    const ownLimits = parsed.ownLimits
    if (ownLimits && !ownLimits.ftf && lanes.some((l) => l.hasOverride))
      throw new CCTParamsInvalidError(
        this.name,
        'ownLimits',
        `${lanes
          .filter((l) => l.hasOverride)
          .map((l) => l.mint.toBase58())
          .join(', ')} have an FTF override: pass ftfInbound and ftfOutbound too`,
      )
    // one `own_limits` per instruction, its FTF pair exactly for lanes with an override (31 A mi-6)
    const kinds = ownLimits
      ? [false, true].map((o) => lanes.filter((l) => l.hasOverride === o))
      : [lanes]
    const items = (
      await Promise.all(
        kinds.map((kind) =>
          fittedItems(
            this.name,
            chain,
            parsed,
            kind,
            (chunk) => {
              const records = [...new Set(chunk.flatMap((l) => l.refs))].map((r) =>
                meta(new PublicKey(r), true),
              )
              return (
                client.methods
                  .unlinkLanes({
                    remoteChainSelector: new BN(selector.toString()),
                    recordCount: records.length,
                    ownLimits: ownLimits
                      ? idlLaneOwnLimits(ownLimits, chunk[0]!.hasOverride)
                      : null,
                  })
                  .accountsStrict({
                    group: ref.group,
                    groupChainPolicy: gcpAddress,
                    authority,
                    systemProgram: SystemProgram.programId,
                    ...eventAccounts(ref.program),
                  })
                  // 2i: records, then the exit notices (peeled by discriminator), then the lanes
                  .remainingAccounts([
                    ...records,
                    ...chunk.flatMap((l) => (l.notice ? [l.notice] : [])),
                    ...chunk.flatMap((l) => l.metas),
                  ])
                  .instruction()
              )
            },
            {
              admits: (chunk) => chunk.filter((l) => l.notice).length <= MAX_EXIT_NOTICES,
              signerRoles: {
                [authority.toBase58()]: 'pool-owner',
                ...(parsed.liftBy &&
                  lifts.size && {
                    [parsed.liftBy.toBase58()]: signerRole(group.owner, parsed.liftBy),
                  }),
              },
              tokenAddressesOf: (chunk) => chunk.map((l) => l.mint.toBase58()),
              describe: (l) => `the lane of ${l.mint.toBase58()}`,
              ...(lifts.size && {
                preludeOf: (chunk: typeof lanes) =>
                  chunk.flatMap((l) => {
                    const ix = lifts.get(l.mint.toBase58())
                    return ix ? [ix] : []
                  }),
              }),
            },
          ),
        ),
      )
    ).flat()
    return {
      group: ref.group,
      items,
      // a bound member's lane the unlink leaves failing closed (rule 1) is the owner's act: the
      // judge reports it as the warning below, never a refusal
      judge: {
        // a leaving token's lane (after its in-flight waits) may be left not serving: reported
        failsClosedSeverity: parsed.leaving ? 'warning' : 'error',
        ...(parsed.leaving && { goingLiveSeverity: 'warning' as const }),
        membership: {
          acknowledged: boundLanes.map((m) => ({ tokenAddress: m, remoteChainSelector: selector })),
        },
      },
      judgeEach: true,
      expected: {
        [`lanes.${selector}.linked`]: mints.map((m) => [m.toBase58(), true]),
        [`lanes.${selector}.records`]: lanes.map((l) => [l.mint.toBase58(), l.refs]),
        ...(lifts.size && { [`lanes.${selector}.pauseLiftedBy`]: parsed.liftBy!.toBase58() }),
        ...(parsed.leaving && { [`lanes.${selector}.leaving`]: true }),
        // the limits the proposal sets are bound to it (review A m1)
        ...(parsed.ownLimits && {
          [`lanes.${selector}.ownLimits`]: ownLimitsSeal(parsed.ownLimits),
        }),
      },
      // a bound member's unlinked lane fails closed (rule 1): the owner's own act, a warning
      findings: boundLanes.map((mint) => ({
        check: 'MEMBER_LANE_UNLINKED' as const,
        severity: 'warning' as const,
        tokenAddress: mint,
        remoteChainSelector: selector,
        reason: `after the unlink, the lane of ${mint} toward ${selector} fails closed (MemberLaneNotLinked) while the mint is a bound member of this group: a member has no standalone lane; close it, or leave the group to use it standalone`,
      })),
      expectedEvents: ['LaneUnlinked'],
      extra: {},
    }
  }

  /** The lanes a proposal unlinks (after 6 accounts and the records: per lane, `State` first). */
  protected fromInstructions(
    ref: ParsedPoolGroupRef,
    instructions: readonly TransactionInstruction[],
    guardOptions: PoolGroupGuardOptions,
    sealed: Readonly<Record<string, unknown>>,
  ): ParsedUnlink {
    const ixs = decodeOne(this.name, instructions, ['unlinkLanes'], false)
    const first = ixs[0]!
    const states = ixs.flatMap((d) => {
      const records = Number(bigField(field(d.data, 'params', 'recordCount')) ?? 0)
      // 2i a1: the exit notices (read-only) sit between the records and the lanes, whose `State`
      // comes first and is writable (review A m1)
      return everyLane([d], unlinkLanesStart(d.ix.keys, records), UNLINK_LANE_ACCOUNTS)
    })
    const selector = bigField(field(first.data, 'params', 'remoteChainSelector')) ?? 0n
    const ownLimits = ownLimitsOfData(ixs.map((d) => field(d.data, 'params', 'ownLimits')))
    return {
      ...proposalBase(ref, first.ix.keys[2]!.pubkey, guardOptions),
      selector,
      lanes: { states },
      ...(ownLimits && { ownLimits }),
      // the leave's reporting as sealed (a Squads leave re-checks with it)
      leaving: sealed[`lanes.${selector}.leaving`] === true,
    }
  }
}

// ─── init_group_lanes ────────────────────────────────────────────────────────────────────────

type InitEntry = {
  mint: PublicKey
  remoteToken: string
  decimals: number
  remotePools: string[]
}

type ParsedInit = ParsedJoinedLanes & {
  entries: InitEntry[]
  /** The format the lanes send while RemotePool is inline (`pool_data_format`, no implicit value). */
  format: PoolDataFormat
  /** `'legacy'` lanes toward an unreadable remote family: the attestations. */
  attestations?: MultiTokenPoolRemoteAttestation[]
}

/** Parses the lanes to create: unique mints, remote addresses of the chain's family. */
function parseInitEntries(operation: string, value: unknown, selector: bigint): InitEntry[] {
  if (!Array.isArray(value) || !value.length)
    throw new CCTParamsInvalidError(operation, 'lanes', 'must be a non-empty array')
  const entries = value.map((e: unknown, i): InitEntry => {
    const at = `lanes[${i}]`
    const decimals: unknown = Reflect.get(Object(e), 'remoteTokenDecimals')
    if (
      typeof decimals !== 'number' ||
      !Number.isInteger(decimals) ||
      decimals < 0 ||
      decimals > 255
    )
      throw new CCTParamsInvalidError(
        operation,
        `${at}.remoteTokenDecimals`,
        'must be an integer 0-255',
      )
    const pools: unknown = Reflect.get(Object(e), 'remotePoolAddresses')
    if (!Array.isArray(pools))
      throw new CCTParamsInvalidError(operation, `${at}.remotePoolAddresses`, 'must be an array')
    return {
      mint: parsePublicKey(operation, `${at}.tokenAddress`, Reflect.get(Object(e), 'tokenAddress')),
      remoteToken: parseRemoteAddress(
        operation,
        `${at}.remoteTokenAddress`,
        Reflect.get(Object(e), 'remoteTokenAddress'),
        selector,
      ),
      decimals,
      remotePools: parseUniqueRemoteAddresses(
        operation,
        `${at}.remotePoolAddresses`,
        pools,
        selector,
      ),
    }
  })
  const seen = new Set<string>()
  entries.forEach((e, i) => {
    if (seen.has(e.mint.toBase58()))
      throw new CCTParamsInvalidError(
        operation,
        `lanes[${i}].tokenAddress`,
        'must name each mint once',
      )
    seen.add(e.mint.toBase58())
  })
  return entries
}

/** Creates linked lanes of one chain directly in the pool group. */
export class InitPoolGroupLanes extends PoolGroupWriteOperation<
  InitPoolGroupLanesParams,
  ParsedInit
> {
  readonly name = 'initPoolGroupLanes'

  /** @throws {@link CCTParamsInvalidError} if a param is invalid */
  protected override prepare(params: SolanaGenerateParams<InitPoolGroupLanesParams>): ParsedInit {
    const base = parseJoinedLaneBase(this.name, params)
    const format: unknown = params.poolDataFormat ?? 'long'
    if (format !== 'legacy' && format !== 'long')
      throw new CCTParamsInvalidError(this.name, 'poolDataFormat', "must be 'legacy' or 'long'")
    const attestations: unknown = params.remoteAttestations
    if (attestations !== undefined && !Array.isArray(attestations))
      throw new CCTParamsInvalidError(this.name, 'remoteAttestations', 'must be an array')
    return {
      ...base,
      entries: parseInitEntries(this.name, params.lanes, base.selector),
      format,
      ...(params.remoteAttestations && { attestations: params.remoteAttestations }),
    }
  }

  /**
   * `init_group_lanes`: per lane `State`, `ChainConfig`, `ChainConfigV2`, fee vault token account
   * and the mint's `TokenAdminRegistry`. A lane created on an unpaused chain is live at once: the
   * make-live check runs on it as the write leaves it.
   * @throws {@link CCTParamsInvalidError} if the group's owner is not `expectedOwner`, `authority`
   *   does not own a pool, a lane already exists (link it instead), or a guard refuses
   */
  protected async plan(
    chain: SolanaChain,
    parsed: StagedPoolGroupWrite<ParsedInit>,
  ): Promise<PoolGroupWritePlan<object>> {
    const { ref, authority, selector, entries } = parsed
    const mints = entries.map((e) => e.mint)
    // G4/G16: lanes sending 'legacy' from their own RemotePool must point at standard pools
    if (
      parsed.format === 'legacy' &&
      parsed.typeSource[POLICY_TYPE_INDEX.remotePool] === SOURCE.inline
    )
      await requireLegacyTowardStandardPools(
        this.name,
        parsed.liveCheck?.getChain,
        selector,
        entries.map((e) => ({
          mint: e.mint.toBase58(),
          remoteToken: e.remoteToken,
          remotePools: e.remotePools,
        })),
        parsed.attestations,
      )
    const { group, gcp, gcpAddress, pools, owner } = await readJoinTarget(
      this.name,
      chain,
      parsed,
      mints,
    )
    const existing = await getMultipleAccountsInfoPaged(
      chain.connection,
      mints.flatMap((m) => [
        deriveTokenPoolChainConfigPda(ref.program, selector, m),
        deriveTokenPoolChainConfigV2Pda(ref.program, selector, m),
      ]),
    )
    mints.forEach((m, i) => {
      if (existing[2 * i] || existing[2 * i + 1])
        throw new CCTParamsInvalidError(
          this.name,
          `lanes[${i}]`,
          `${m.toBase58()} already has a lane (or a ChainConfigV2) toward ${selector}: link it with linkPoolGroupLanes`,
        )
    })
    const lanes = entries.map((e, i) => {
      const pool = pools[i]!
      return {
        mint: e.mint,
        entry: {
          mint: e.mint,
          remote: {
            poolAddresses: e.remotePools.map((p) => ({ address: Buffer.from(getAddressBytes(p)) })),
            tokenAddress: { address: encodeAddressToAny(e.remoteToken) },
            decimals: e.decimals,
          },
        },
        metas: [
          meta(pool.address, true), // 2h group 3: `State` writable (`count_linked_lane`)
          meta(deriveTokenPoolChainConfigPda(ref.program, selector, e.mint), true),
          meta(deriveTokenPoolChainConfigV2Pda(ref.program, selector, e.mint), true),
          meta(feeVaultTokenAccount(ref.program, pool), false),
          meta(deriveTokenAdminRegistryPda(pool.state.router, e.mint), false),
          // 2h: the FTF override, always passed (created when RATE_LIMIT comes from the group)
          meta(deriveTokenPoolChainConfigOverridePda(ref.program, selector, e.mint), true),
        ],
      }
    })
    const client = createPoolGroupProgram(chain, ref.program, parsed.payer)
    const items = await laneBatchItems(
      this.name,
      chain,
      parsed,
      lanes,
      (chunk) =>
        client.methods
          .initGroupLanes({
            remoteChainSelector: new BN(selector.toString()),
            typeSource: parsed.typeSource,
            allowLegacyFromOwnPools: parsed.allowLegacy,
            poolDataFormat: parsed.format === 'long' ? { long: {} } : { legacy32: {} },
            lanes: chunk.map((l) => l.entry),
          })
          .accountsStrict({
            group: ref.group,
            groupChainPolicy: gcpAddress,
            groupApprover: owner,
            authority,
            systemProgram: SystemProgram.programId,
            ...eventAccounts(ref.program),
          })
          .remainingAccounts(chunk.flatMap((l) => l.metas))
          .instruction(),
      joinSigners(authority, owner),
      await missingFeeVaults(chain, ref.program, parsed.payer, pools),
    )
    const trusted =
      parsed.typeSource[POLICY_TYPE_INDEX.remotePool] === SOURCE.default
        ? recordPools(gcp, selector)
        : [...new Set(entries.flatMap((e) => e.remotePools))]
    return {
      group: ref.group,
      items: items.map((item) => ({
        ...item,
        createdPdas: item.tokenAddresses.flatMap((m) => {
          const mint = new PublicKey(m)
          return [
            deriveTokenPoolChainConfigPda(ref.program, selector, mint),
            deriveTokenPoolChainConfigV2Pda(ref.program, selector, mint),
          ]
        }),
      })),
      judge: { failsClosedSeverity: 'error' },
      judgeEach: true,
      expected: {
        'group.owner': group.owner.toBase58(),
        'group.openMembership': group.openMembership,
        [`lanes.${selector}.exists`]: mints.map((m) => [m.toBase58(), false]),
        ...legacySeal(parsed),
      },
      extra: {
        poolGroupTrust: await poolGroupTrustOf(this.name, chain, ref, group, [
          { remoteChainSelector: selector, addresses: trusted },
        ]),
      },
    }
  }

  /** The lanes a proposal creates (entries from the instruction data). */
  protected fromInstructions(
    ref: ParsedPoolGroupRef,
    instructions: readonly TransactionInstruction[],
    guardOptions: PoolGroupGuardOptions,
    sealed: Readonly<Record<string, unknown>>,
  ): ParsedInit {
    const ixs = decodeOne(this.name, instructions, ['initGroupLanes'], false)
    const base = joinedFromInstruction(ref, ixs[0]!, guardOptions, sealed)
    const rawFormat = field(ixs[0]!.data, 'params', 'poolDataFormat')
    const format: PoolDataFormat =
      typeof rawFormat === 'object' && rawFormat !== null && 'long' in rawFormat ? 'long' : 'legacy'
    const bytes = (v: unknown) => Buffer.from(v instanceof Uint8Array ? v : [])
    const entries = ixs.flatMap((d) => {
      const lanes = field(d.data, 'params', 'lanes')
      return (Array.isArray(lanes) ? lanes : []).map((l: unknown): InitEntry => {
        const pools = field(l, 'remote', 'poolAddresses')
        return {
          mint: keyField(this.name, l, 'mint'),
          remoteToken: decodeRemoteAddress(
            bytes(field(l, 'remote', 'tokenAddress', 'address')),
            base.selector,
          ),
          decimals: Number(field(l, 'remote', 'decimals') ?? 0),
          remotePools: (Array.isArray(pools) ? pools : []).map((p: unknown) =>
            decodeRemoteAddress(bytes(field(p, 'address')), base.selector),
          ),
        }
      })
    })
    return { ...base, entries, format }
  }
}

// ─── set_lane_pool_data ──────────────────────────────────────────────────────────────────────

type ParsedPoolData = ParsedPoolGroupWrite & {
  mint: PublicKey
  selector: bigint
  format: PoolDataFormat
  uid: Buffer | null
  /** One UID per mint (group 4 Q3): a UID other than the mint's other lanes' is accepted. */
  allowDistinctUid?: boolean
}

/**
 * The UID rules of a lane's pool data (S9 §2.4, group 4): a lane whose SECURITY engine provides
 * pool data sends neither a UID (`AdditionalPoolDataConflict`) nor the legacy format
 * (`ProviderRequiresLongPoolData`) at send; and one UID per mint (group 4 Q3, the planner check):
 * a UID that differs from another lane's of the same mint is refused unless `allowDistinctUid`.
 * Pure.
 * @param next - The lane after the write: the format it **sends** (its own only while RemotePool is
 *   inline, else its record's: `laneFormat` of the post-write lane) and its UID.
 * @param others - The UIDs (`0x` hex) of the mint's other lanes that carry one.
 * @throws {@link CCTParamsInvalidError} otherwise
 * @internal
 */
export function requireLaneUidRules(
  operation: string,
  where: string,
  provider: boolean,
  next: { format: PoolDataFormat; uid: string | null },
  others: readonly { selector: bigint; uid: string }[],
  allowDistinctUid: boolean,
): void {
  if (provider && next.uid)
    throw new CCTParamsInvalidError(
      operation,
      'uid',
      `${where} takes SECURITY from an engine that provides pool data, and a lane with a UID fails every send with it (AdditionalPoolDataConflict): clear the UID, or the engine's providesPoolData`,
    )
  if (provider && next.format !== 'long')
    throw new CCTParamsInvalidError(
      operation,
      'poolDataFormat',
      `${where} takes SECURITY from an engine that provides pool data, which needs the long format (ProviderRequiresLongPoolData): keep poolDataFormat 'long'`,
    )
  if (!next.uid || allowDistinctUid) return
  const distinct = others.filter((o) => o.uid.toLowerCase() !== next.uid!.toLowerCase())
  if (distinct.length)
    throw new CCTParamsInvalidError(
      operation,
      'uid',
      `${where} would carry a UID other than the mint's lanes toward ${distinct.map((o) => `${o.selector} (${o.uid})`).join(', ')}: a token has one UID (group 4 Q3); use the same UID, or pass allowDistinctUid: true`,
    )
}

/** Parses a factory UID: 32-byte hex, or `null`. */
function parseUid(operation: string, value: unknown): Buffer | null {
  if (value === null) return null
  if (typeof value !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(value))
    throw new CCTParamsInvalidError(
      operation,
      'uid',
      'must be 32-byte hex (0x + 64 digits) or null',
    )
  return Buffer.from(value.slice(2), 'hex')
}

/** Sets a lane's own pool-data format and factory UID (unlinked: the pool owner; linked: the group's token roles). */
export class SetPoolGroupLanePoolData extends PoolGroupWriteOperation<
  SetPoolGroupLanePoolDataParams,
  ParsedPoolData
> {
  readonly name = 'setPoolGroupLanePoolData'

  /** @throws {@link CCTParamsInvalidError} if a param is invalid */
  protected override prepare(
    params: SolanaGenerateParams<SetPoolGroupLanePoolDataParams>,
  ): ParsedPoolData {
    const program = parsePoolGroupProgram(this.name, params)
    const format: unknown = params.poolDataFormat
    if (format !== 'legacy' && format !== 'long')
      throw new CCTParamsInvalidError(this.name, 'poolDataFormat', "must be 'legacy' or 'long'")
    const uid = parseUid(this.name, params.uid)
    if (uid && format !== 'long')
      throw new CCTParamsInvalidError(
        this.name,
        'uid',
        'a lane with a UID sends long pool data (UidRequiresLongPoolData): set poolDataFormat long',
      )
    return {
      ...parseWriteBase(this.name, program, params),
      mint: parsePublicKey(this.name, 'tokenAddress', params.tokenAddress),
      selector: validateSelector(this.name, 'remoteChainSelector', params.remoteChainSelector),
      format,
      uid,
      ...(params.allowDistinctUid === true && { allowDistinctUid: true }),
    }
  }

  /**
   * `set_lane_pool_data`, with the group chain record (when linked) and the named CONNECTION and
   * FEE records the lane reaches (writable: they count its pool-data demand). The guard judges
   * this lane only: the records' demand counters are read by later record writes, not by transfers.
   * @throws {@link CCTParamsInvalidError} if the lane has no `ChainConfigV2`, `authority` does not
   *   own the pool of an unlinked lane or fails the token gate of a linked one, or a guard refuses
   *   (the format change on a live lane runs the lane check)
   */
  protected async plan(
    chain: SolanaChain,
    parsed: StagedPoolGroupWrite<ParsedPoolData>,
  ): Promise<PoolGroupWritePlan<object>> {
    const { program, authority, mint, selector } = parsed
    const [pool] = await readPoolStates(this.name, chain, program, [mint])
    const [s] = await readPoolGroupLaneStates(chain, program, [{ mint, selector }])
    const where = `the lane of ${mint.toBase58()} toward ${selector}`
    if (!s || isUnread(s))
      throw new CCTParamsInvalidError(
        this.name,
        'tokenAddress',
        `${where} cannot be read${s ? ` (${s.reason})` : ': it does not exist'}`,
      )
    if (!s.v2)
      throw new CCTParamsInvalidError(
        this.name,
        'tokenAddress',
        `${where} has no ChainConfigV2 (LaneConfigV2Missing): create it with initChainConfigV2`,
      )
    const group = s.ext?.poolGroupAddress ? new PublicKey(s.ext.poolGroupAddress) : null
    // the named records the lane's RemotePool, Fee or DestOverhead reach (they count its demand)
    const named = (['remotePool', 'fee', 'destOverhead'] as const).flatMap((type) => {
      const src = s.ext?.typeSource[type]
      const n = src?.kind === 'policy' ? s.named.get(src.slot) : undefined
      return n ? [n.address.toBase58()] : []
    })
    const remaining = [
      ...(group ? [meta(poolGroupPdas.groupChain(program, group, selector), true)] : []),
      ...[...new Set(named)].map((a) => meta(new PublicKey(a), true)),
    ]
    const current = { format: s.ext?.poolDataFormat ?? 'legacy', uid: s.ext?.uid ?? null }
    const uidHex = parsed.uid ? `0x${parsed.uid.toString('hex')}` : null
    // the lane's own format applies only while RemotePool is inline: under a record, a format the
    // record does not send would be stored and never used (live P5-S3), so say where it lives
    const remotePool = s.ext?.poolGroupAddress ? s.ext.typeSource.remotePool : undefined
    if (remotePool && remotePool.kind !== 'inline') {
      const effective = laneFormat(s)
      if (isUnread(effective))
        throw new CCTParamsInvalidError(this.name, 'tokenAddress', `${where}: ${effective.reason}`)
      if (parsed.format !== effective)
        throw new CCTParamsInvalidError(
          this.name,
          'poolDataFormat',
          `${where} takes RemotePool from ${remotePool.kind === 'default' ? 'its group chain record' : 'a named policy record'}, which sends '${effective}': the lane's own format applies only while RemotePool is inline. Change the format on the record (setPoolGroupChainPolicy or editPoolGroupPolicyChainRecord, recordType 'remotePool'), or assign RemotePool inline first (assignPoolGroupLanePolicies)`,
        )
    }
    // 2h: a linked lane's pool data needs the 2h tail
    if (s.ext?.poolGroupAddress && s.ext.extRevision < 1)
      throw new CCTParamsInvalidError(
        this.name,
        'tokenAddress',
        `${where} is at tail revision 0 (LaneNotMigrated): run migratePoolGroupLanes (permissionless) for chain ${selector} first`,
      )
    // 2g lane_pool_data.rs: a linked lane's pool data is the group's token side (a UID change is
    // CONFIG_ROLE / TOKEN_MANAGER_ROLE's, a format change REMOTE_POOL_ROLE's); unlinked, the pool owner
    let signer: 'pool-owner' | 'pool-group-owner' | 'pool-group-role' = 'pool-owner'
    // the op finds its group from the lane, so the write base read no grant: on 2i the signer's
    // grant is read here, judged by the gate and attached (review recheck N1)
    const signerGrants =
      group && stageAtLeast(parsed.programStage, '2i')
        ? await readRoleGrants(chain, program, group, [authority, parsed.payer])
        : new Map<string, PoolGroupRoleGrant>()
    if (group) {
      const { group: g } = await readPoolGroup(this.name, chain, { program, group, signerGrants })
      const needed: SectionRoles =
        current.uid !== uidHex
          ? { any: 0 }
          : current.format !== parsed.format
            ? { all: roleBit('REMOTE_POOL_ROLE') }
            : { any: roleBit('REMOTE_POOL_ROLE') }
      requireGate(
        this.name,
        g,
        authority,
        { kind: 'token', needed },
        'set_lane_pool_data on a linked lane',
      )
      signer = signerRole(g.owner, authority)
    } else if (!pool!.state.owner.equals(authority))
      throw new CCTParamsInvalidError(
        this.name,
        'authority',
        `${authority.toBase58()} does not own the pool of ${mint.toBase58()} (owner ${pool!.state.owner.toBase58()}), who sets an unlinked lane's pool data`,
      )
    const expected = { [`lane.${mint.toBase58()}.${selector}.poolData`]: current }
    // the program owns the binding: a lane without a group binds its ChainConfigV2
    const bound = group ?? s.v2.address
    if (current.format === parsed.format && current.uid === uidHex)
      return { group: bound, items: [], judge: null, expected, extra: {} }
    // the UID rules (S9c): a provider's lane, and one UID per mint
    const provider = laneHasProvider(s)
    if (isUnread(provider))
      throw new CCTParamsInvalidError(this.name, 'tokenAddress', `${where}: ${provider.reason}`)
    const others =
      uidHex && uidHex !== current.uid && !parsed.allowDistinctUid
        ? (await listMintLanes(this.name, chain, program, mint)).flatMap((l) =>
            l.remoteChainSelector !== selector && l.ext?.uid
              ? [{ selector: l.remoteChainSelector, uid: l.ext.uid }]
              : [],
          )
        : []
    // S9c review minor 1: the provider rule judges the format the lane sends after the write (its
    // own only while RemotePool is inline; a record's otherwise), not the own field alone
    const sends = laneFormat(s.ext ? { ...s, ext: { ...s.ext, poolDataFormat: parsed.format } } : s)
    if (isUnread(sends))
      throw new CCTParamsInvalidError(this.name, 'tokenAddress', `${where}: ${sends.reason}`)
    requireLaneUidRules(
      this.name,
      where,
      provider,
      { format: sends, uid: uidHex },
      others,
      !!parsed.allowDistinctUid,
    )
    // 2i P-H a17 (review A m4): a new UID on a linked lane of a group with a UID factory is proved
    // in the same write when the group's ProviderConfig and the factory's accounts are passed
    const factory =
      parsed.uid && group && stageAtLeast(parsed.programStage, '2i')
        ? (await readPoolGroupProviderConfig(chain, program, group))?.uidFactory
        : undefined
    if (factory && parsed.uid)
      remaining.push(
        meta(poolGroupPdas.providerConfig(program, group!, PublicKey.default), false),
        meta(factory.program, false),
        ...factory.statics.map((k) => meta(k, false)),
        ...(factory.perUidEntry ? [meta(uidEntryAddress(factory.program, parsed.uid), false)] : []),
      )
    const ix = await createPoolGroupProgram(chain, program, parsed.payer)
      .methods.setLanePoolData({
        mint,
        remoteChainSelector: new BN(selector.toString()),
        poolDataFormat: parsed.format === 'long' ? { long: {} } : { legacy32: {} },
        uid: parsed.uid ? [...parsed.uid] : null,
      })
      .accountsStrict({
        state: pool!.address,
        chainConfigV2: s.v2.address,
        chainConfig: s.chainConfig.address,
        group,
        authority,
        systemProgram: SystemProgram.programId,
        ...eventAccounts(program),
      })
      .remainingAccounts(remaining)
      .instruction()
    const withGrants = attachRoleGrants(program, signerGrants, [ix])[0]!
    return {
      group: bound,
      items: [
        {
          tokenAddresses: [mint.toBase58()],
          instructions: [withGrants],
          signerRoles: { [authority.toBase58()]: signer },
        },
      ],
      judge: { failsClosedSeverity: 'error', lanes: [{ mint, selector }] },
      expected,
      extra: {},
    }
  }

  /** The lane's group, or its `ChainConfigV2` for a lane without one. */
  protected override async proposalGroupOf(chain: SolanaChain, ix: TransactionInstruction) {
    const v2 = ix.keys[1]?.pubkey
    if (!v2) return undefined
    const [info] = await getMultipleAccountsInfoPaged(chain.connection, [v2])
    if (!info?.owner.equals(ix.programId)) return v2
    const lane = decodePoolGroupChainConfigV2(info.data, v2.toBase58())
    return lane.ext?.poolGroupAddress ? new PublicKey(lane.ext.poolGroupAddress) : v2
  }

  /** The format and UID a proposal sets. */
  protected fromInstructions(
    ref: ParsedPoolGroupRef,
    instructions: readonly TransactionInstruction[],
    guardOptions: PoolGroupGuardOptions,
  ): ParsedPoolData {
    const [one] = decodeOne(this.name, instructions, ['setLanePoolData'])
    // state, chain_config_v2, chain_config, group (2g, optional), authority
    const authority = one!.ix.keys[4]!.pubkey
    const uid = field(one!.data, 'params', 'uid')
    const format = field(one!.data, 'params', 'poolDataFormat')
    return {
      payer: authority,
      authority,
      program: ref.program,
      guardOptions,
      mint: keyField(this.name, one!.data, 'params', 'mint'),
      selector: bigField(field(one!.data, 'params', 'remoteChainSelector')) ?? 0n,
      format: typeof format === 'object' && format !== null && 'long' in format ? 'long' : 'legacy',
      uid: Array.isArray(uid) ? Buffer.from(byteArrayField(uid)) : null,
    }
  }
}

/** The linked-lane ops, by name: the snapshot check runs their re-checks. @internal */
export const POOL_GROUP_LANE_OPERATIONS = {
  linkPoolGroupLanes: new LinkPoolGroupLanes(),
  unlinkPoolGroupLanes: new UnlinkPoolGroupLanes(),
  initPoolGroupLanes: new InitPoolGroupLanes(),
  setPoolGroupLanePoolData: new SetPoolGroupLanePoolData(),
} as const

/**
 * The pause of its group that refuses the token owner's unlink of a lane (`lane_paused_by_group` +
 * the token pause, `lanes.rs:478-488`): the record's group or chain pause (either direction), the
 * lane's own pause, or the group's token pause on the mint; `null` when none. Pure.
 * @internal
 */
export function unlinkBlockingPause(
  state: Pick<PoolGroupLaneState, 'groupChain' | 'ext'>,
  tail: PoolGroupStateTail,
  group: PublicKey,
  opts: {
    /** The lane's own pause is lifted in the unlink's transaction (S9d B1): only it is skipped. */
    laneLifted?: boolean
  } = {},
): string | null {
  const r = state.groupChain?.record
  if (r?.groupPaused) return 'the group pause'
  if (r?.pausedOutbound || r?.pausedInbound) return "the chain's pause"
  if (!opts.laneLifted && (state.ext?.pausedOutbound || state.ext?.pausedInbound))
    return "the lane's pause"
  if (
    tail.layout === 'group64' &&
    tail.group === group.toBase58() &&
    (tail.pausedOutbound || tail.pausedInbound)
  )
    return 'the token pause'
  return null
}

/**
 * Where an unlink's lanes start: after the 6 named accounts, the records, and the read-only exit
 * notices (2i a1); each lane's `State` comes first and is writable (review A m1).
 * @internal
 */
export function unlinkLanesStart(
  keys: readonly { isWritable: boolean }[],
  records: number,
): number {
  let start = 6 + records
  while (keys[start] && !keys[start]!.isWritable) start++
  return start
}

/** The mints among `mints` whose `GroupMember` (of `group`) has an assignment epoch (b1). @internal */
async function assignedMembers(
  chain: SolanaChain,
  program: PublicKey,
  group: PublicKey,
  mints: readonly PublicKey[],
): Promise<string[]> {
  const addresses = mints.map((m) => poolGroupPdas.groupMember(program, m))
  const infos = await getMultipleAccountsInfoPaged(chain.connection, addresses)
  return mints.flatMap((m, i) => {
    const info = infos[i]
    if (!info?.owner.equals(program)) return []
    try {
      const member = decodePoolGroupMember(info.data, addresses[i]!.toBase58())
      return member.poolGroupAddress === group.toBase58() && member.assignmentEpoch !== 0
        ? [m.toBase58()]
        : []
    } catch {
      return []
    }
  })
}
