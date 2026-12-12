/**
 * Member administration by the pool group's roles (2g, S7): `withdraw_member_fee_tokens`
 * (`FEE_COLLECTOR_ROLE`) and `set_member_lane_inline` (the only writer of a linked lane's inline
 * records: `CONFIG_ROLE`, `TOKEN_MANAGER_ROLE` or the type roles of the fields it changes), plus the
 * fee-vault reads a leave needs (the in-token vault is swept on chain; every other fee token is the
 * SDK's to sweep first, D11) and the token owner's `withdraw_fee_tokens` member check.
 *
 * Program of record: chainlink-ccip-solana 61671e4,
 * `burnmint-token-pool/src/instructions/groups/member_admin.rs` and
 * `token_pool_management/fee_withdrawal.rs`.
 *
 * @packageDocumentation
 */

import { Buffer } from 'buffer'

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

import type { SolanaChain } from '../../../../solana/index.ts'
import {
  deriveTokenPoolChainConfigOverridePda,
  deriveTokenPoolChainConfigV2Pda,
} from '../../../../solana/token-pool.ts'
import { convertRateLimiter, getAccountInfoFresh, resolveATA } from '../../../../solana/utils.ts'
import { encodeAddressToAny, getAddressBytes } from '../../../../utils.ts'
import { CCTParamsInvalidError } from '../../../errors.ts'
import { parseRemoteAddress, parseUniqueRemoteAddresses } from '../../../remote-address.ts'
import type { SolanaGenerateParams } from '../../operation.ts'
import { deriveTokenPoolFeeVaultPda } from '../../programs/token-pool.ts'
import {
  parseAllowedFinality,
  parseCCVConfig,
  parseTokenTransferFeeConfig,
  readTokenPoolChainConfigV2,
} from '../../token-pool/operations/chain-config-v2.ts'
import { parseRateLimitConfig } from '../../token-pool/operations/set-chain-rate-limit.ts'
import { U64_MAX, parsePublicKey, validateBigInt, validateInteger } from '../../validate.ts'
import {
  decodePoolGroupIdlAccount,
  decodePoolGroupMember,
  poolGroupPdas,
  poolGroupRecordView,
} from '../accounts.ts'
import {
  ENGINE_PROVIDES_POOL_DATA,
  ENGINE_SCOPED_AUTHORITY,
  HOOK_FLAG_EXTERNAL_BLOCKLIST,
} from '../decode.ts'
import { isPoolGroupsProgram } from '../lane-gate.ts'
import { type PoolGroupLaneState, OVERRIDE_GROUP_RATE_LIMITED, isUnread } from '../lane.ts'
import { createPoolGroupProgram, requireStage } from '../program.ts'
import {
  type PoolGroupGate,
  ALL_CLASS_ROLES,
  FINALITY_WRITE,
  feeConfigWriteRoles,
  finalityDiffers,
  requireGate,
  requireSkipDetachAllowed,
  roleBit,
} from '../roles.ts'
import { requireInlineFeeConfig } from '../sections.ts'
import {
  type PoolGroupWritePlan,
  type StagedPoolGroupWrite,
  PoolGroupWriteOperation,
} from '../write-operation.ts'
import type {
  PoolGroupGuardOptions,
  PoolGroupTrustedPoolsSource,
  SetPoolGroupMemberLaneInlineParams,
  WithdrawPoolGroupMemberFeeTokensParams,
} from '../write-types.ts'
import { type ParsedPoolGroupRef, readPoolGroup, validateSelector } from './common.ts'
import { listPoolGroupLaneRequests } from './get-pool-group-lane.ts'
import {
  engineDetached,
  engineMetas,
  engineTx,
  optionalList,
  parseEngine,
  parseExternalBlocklist,
  requireEngineSwapFits,
  requireProviderLanesAcknowledged,
  scopedEngineFor,
} from './hook-writes.ts'
import { readPoolGroupLaneStates } from './lane.ts'
import { meta } from './lanes.ts'
import { tokenAccountAmount } from './members-common.ts'
import { CONFIRM_LEGACY_POOL_DATA, requireLegacyConfirmed } from './parity-guards.ts'
import { parseTrustedPoolsSource, sourceByte, toIdlRateLimit } from './policies.ts'
import {
  type ParsedGroupWrite,
  bigField,
  decodeOne,
  eventAccounts,
  field,
  keyField,
  laneId,
  laneKeyOf,
  parseGroupWrite,
  parseLaneKeys,
  proposalBase,
  sealLanes,
  signerRole,
  unsealLanes,
} from './write-common.ts'

// ─── fee vaults ──────────────────────────────────────────────────────────────────────────────

/**
 * The trailing account a pool-groups program's `withdraw_fee_tokens` takes (the mint's
 * `GroupMember` PDA, read-only, 2g D2), or none on a standard program, whose instruction stays as
 * it was. Refuses while the mint is a member: its fees are the group `FEE_COLLECTOR_ROLE`'s.
 * @throws {@link CCTParamsInvalidError} (param `tokenAddress`) while the mint is a group member
 * @internal
 */
export async function groupMemberWithdrawAccounts(
  operation: string,
  chain: SolanaChain,
  program: PublicKey,
  mint: PublicKey,
): Promise<AccountMeta[]> {
  if (!(await isPoolGroupsProgram(chain, program))) return []
  const info = await getAccountInfoFresh(chain.connection, poolGroupPdas.groupMember(program, mint))
  return memberWithdrawAccounts(operation, program, mint, info)
}

/**
 * 2i-g rule E for the owner's `withdrawFeeTokens`: on a pool-groups program, refuses ahead what a
 * former group's claim holds (`FeeClaimPending`, naming owed, held and free); nothing elsewhere.
 * @throws {@link CCTParamsInvalidError} (param `amount`) when only the free part could not cover it
 * @internal
 */
export async function requireOwnerFreeFees(
  operation: string,
  chain: SolanaChain,
  program: PublicKey,
  mint: PublicKey,
  feeMint: PublicKey,
  vault: PublicKey,
  amount: bigint | undefined,
): Promise<void> {
  if (!(await isPoolGroupsProgram(chain, program))) return
  await requireFreeFeeAmount(operation, chain, program, mint, feeMint, vault, amount)
}

/**
 * {@link groupMemberWithdrawAccounts} on a pool-groups program, from the `GroupMember` PDA's
 * account (or `null`).
 * @throws {@link CCTParamsInvalidError} (param `tokenAddress`) while the mint is a group member
 * @internal
 */
export function memberWithdrawAccounts(
  operation: string,
  program: PublicKey,
  mint: PublicKey,
  info: AccountInfo<Buffer> | null,
): AccountMeta[] {
  const member = poolGroupPdas.groupMember(program, mint)
  if (info?.owner.equals(program))
    throw new CCTParamsInvalidError(
      operation,
      'tokenAddress',
      `${mint.toBase58()} is a member of the pool group ${decodePoolGroupMember(info.data, member.toBase58()).poolGroupAddress} (MintIsGroupMember): its fees are withdrawn with withdrawPoolGroupMemberFeeTokens by a FEE_COLLECTOR_ROLE holder; the pool owner withdraws again once the membership is closed`,
    )
  return [meta(member, false)]
}

export { listPoolGroupMemberFeeBalances } from './fee-claims.ts'
import { requireFreeFeeAmount } from './fee-claims.ts'

// ─── withdraw_member_fee_tokens ──────────────────────────────────────────────────────────────

type ParsedMemberWithdraw = ParsedGroupWrite & {
  mint: PublicKey
  feeMint: PublicKey
  /** The receiving wallet (its ATA); or, from a proposal, the token account itself. */
  recipient: { owner: PublicKey } | { account: PublicKey }
  amount?: bigint
}

/** Withdraws a group member's fees in one fee token: `FEE_COLLECTOR_ROLE` only. */
export class WithdrawPoolGroupMemberFeeTokens extends PoolGroupWriteOperation<
  WithdrawPoolGroupMemberFeeTokensParams,
  ParsedMemberWithdraw
> {
  readonly name = 'withdrawPoolGroupMemberFeeTokens'

  /** @throws {@link CCTParamsInvalidError} if a param is invalid */
  protected override prepare(
    params: SolanaGenerateParams<WithdrawPoolGroupMemberFeeTokensParams>,
  ): ParsedMemberWithdraw {
    if (params.amount !== undefined) validateBigInt(this.name, 'amount', params.amount, 1n, U64_MAX)
    return {
      ...parseGroupWrite(this.name, params),
      mint: parsePublicKey(this.name, 'tokenAddress', params.tokenAddress),
      feeMint: parsePublicKey(this.name, 'feeTokenAddress', params.feeTokenAddress),
      recipient: { owner: parsePublicKey(this.name, 'recipient', params.recipient) },
      ...(params.amount !== undefined && { amount: params.amount }),
    }
  }

  /**
   * `withdraw_member_fee_tokens` after the idempotent creation of the recipient's token account.
   * Changes no lane, so no lane guard runs.
   * @throws {@link CCTParamsInvalidError} if `authority` does not hold `FEE_COLLECTOR_ROLE`, the
   *   mint is not a member of this group, or the vault holds less than `amount` (or nothing)
   */
  protected async plan(
    chain: SolanaChain,
    parsed: StagedPoolGroupWrite<ParsedMemberWithdraw>,
  ): Promise<PoolGroupWritePlan<object>> {
    const { ref, authority, mint, feeMint } = parsed
    const memberAddress = poolGroupPdas.groupMember(ref.program, mint)
    const {
      group,
      extras: [memberInfo],
    } = await readPoolGroup(this.name, chain, ref, [memberAddress])
    requireGate(
      this.name,
      group,
      authority,
      { kind: 'role', role: 'FEE_COLLECTOR_ROLE' },
      'withdraw_member_fee_tokens',
    )
    const member =
      memberInfo?.owner.equals(ref.program) &&
      decodePoolGroupMember(memberInfo.data, memberAddress.toBase58())
    if (!member || member.poolGroupAddress !== ref.group.toBase58())
      throw new CCTParamsInvalidError(
        this.name,
        'tokenAddress',
        `${mint.toBase58()} is not a member of this pool group (InvalidGroupMember)`,
      )
    const vault = deriveTokenPoolFeeVaultPda(ref.program, mint)
    const { ata: vaultAccount, tokenProgram } = await resolveATA(chain.connection, feeMint, vault)
    const vaultInfo = await getAccountInfoFresh(chain.connection, vaultAccount)
    const balance = tokenAccountAmount(vaultInfo)
    if (balance === 0n || (parsed.amount !== undefined && parsed.amount > balance))
      throw new CCTParamsInvalidError(
        this.name,
        'amount',
        `the member's fee vault holds ${balance} of ${feeMint.toBase58()}${parsed.amount !== undefined ? `, less than ${parsed.amount}` : ''}`,
      )
    // 2i-g rule E: a former group's claim (rollback era) reserves its held part on this path too
    await requireFreeFeeAmount(
      this.name,
      chain,
      ref.program,
      mint,
      feeMint,
      vaultAccount,
      parsed.amount,
      vaultInfo,
    )
    const prelude: TransactionInstruction[] = []
    let recipient: PublicKey
    if ('owner' in parsed.recipient) {
      recipient = getAssociatedTokenAddressSync(feeMint, parsed.recipient.owner, true, tokenProgram)
      prelude.push(
        createAssociatedTokenAccountIdempotentInstruction(
          parsed.payer,
          recipient,
          parsed.recipient.owner,
          feeMint,
          tokenProgram,
        ),
      )
    } else recipient = parsed.recipient.account
    const ix = await createPoolGroupProgram(chain, ref.program, parsed.payer)
      .methods.withdrawMemberFeeTokens(
        parsed.amount === undefined ? null : new BN(parsed.amount.toString()),
      )
      .accountsStrict({
        group: ref.group,
        groupMember: memberAddress,
        mint,
        feeVault: vault,
        feeVaultTokenAccount: vaultAccount,
        recipient,
        feeTokenMint: feeMint,
        feeTokenProgram: tokenProgram,
        authority,
        ...eventAccounts(ref.program),
      })
      .instruction()
    return {
      group: ref.group,
      items: [
        {
          tokenAddresses: [mint.toBase58()],
          instructions: [...prelude, ix],
          signerRoles: { [authority.toBase58()]: signerRole(group.owner, authority) },
        },
      ],
      judge: null,
      expected: { 'member.group': member.poolGroupAddress },
      extra: {},
    }
  }

  /** The withdrawal a proposal makes (the recipient as its token account). */
  protected fromInstructions(
    ref: ParsedPoolGroupRef,
    instructions: readonly TransactionInstruction[],
    guardOptions: PoolGroupGuardOptions,
  ): ParsedMemberWithdraw {
    const [one] = decodeOne(this.name, instructions, ['withdrawMemberFeeTokens'])
    const keys = one!.ix.keys
    const amount = bigField(field(one!.data, 'amount'))
    return {
      ...proposalBase(ref, keys[8]!.pubkey, guardOptions),
      mint: keys[2]!.pubkey,
      feeMint: keys[6]!.pubkey,
      recipient: { account: keys[5]!.pubkey },
      ...(amount !== undefined && { amount }),
    }
  }
}

/**
 * Whether two flat records hold the same values field by field, whatever their key order (review
 * 65 i3: a parsed and a decoded fee config may order their keys differently). Pure.
 * @internal
 */
export function sameFields(a: object, b: object): boolean {
  const ka = Object.keys(a)
  if (ka.length !== Object.keys(b).length) return false
  return ka.every((k) => String(Reflect.get(a, k)) === String(Reflect.get(b, k)))
}

// ─── set_member_lane_inline ──────────────────────────────────────────────────────────────────

/** `MAX_LINKED_LANE_OWN_POOLS`: a linked lane's own pools (own-pool legacy bits are a u32). */
const MAX_LINKED_LANE_OWN_POOLS = 32

type IdlRateLimit = { enabled: boolean; capacity: BN; rate: BN }
type IdlRemote = {
  poolAddresses: { address: Buffer }[]
  tokenAddress: { address: Buffer }
  decimals: number
}
type IdlFee = ReturnType<typeof parseTokenTransferFeeConfig>
type IdlCcv = {
  thresholdAmount: BN
  outboundCcvs: PublicKey[]
  thresholdOutboundCcvs: PublicKey[]
  inboundCcvs: PublicKey[]
  thresholdInboundCcvs: PublicKey[]
}
/** The `MemberLaneInlineUpdate` instruction argument. */
type IdlUpdate =
  | { remote: { 0: IdlRemote } }
  | { rateLimits: { inbound: IdlRateLimit; outbound: IdlRateLimit } }
  | { ftfRateLimits: { inbound: IdlRateLimit; outbound: IdlRateLimit } }
  | {
      configV2: {
        allowedFinalityConfig: { flags: number; blockDepth: number }
        tokenTransferFeeConfig: IdlFee
        ccvConfig: IdlCcv
      }
    }
  | {
      remotePools: {
        pools: { address: { address: Buffer }; allowLegacyPoolDataOnReceive: boolean }[]
        trustedPoolsSource: number
      }
    }
  | {
      rateLimitBucket: {
        direction: { outbound: Record<string, never> } | { inbound: Record<string, never> }
        fastFinality: boolean
        config: IdlRateLimit
      }
    }
  | { securityHooks: { allowlist: PublicKey | null; blocklist: PublicKey | null } }
  | { securityPolicyEngine: { engine: IdlEngine | null; skipDetach: boolean } }
  | { securityExternalBlocklist: { external: IdlExternal | null } }

/** An `ExternalBlocklistRef` as the IDL takes it. */
type IdlExternal = { program: PublicKey; list: PublicKey; entries: boolean; rawEntry: boolean }

/** A policy engine as the IDL takes it. */
type IdlEngine = NonNullable<ReturnType<typeof parseEngine>>

/** A parsed update: given fields to merge over the lane, or a proposal's exact argument. */
type InlineRequest =
  | {
      kind: 'remote'
      token?: Buffer
      decimals?: number
      pools?: Buffer[]
    }
  | { kind: 'rateLimits' | 'fastFinalityRateLimits'; inbound: IdlRateLimit; outbound: IdlRateLimit }
  | {
      kind: 'configV2'
      finality?: { flags: number; blockDepth: number }
      fee?: IdlFee
      ccv?: IdlCcv
    }
  | {
      kind: 'remotePools'
      pools: { address: Buffer; legacy: boolean }[]
      /** The trust source asked for; omitted keeps the lane's (always re-encoded). */
      trust?: PoolGroupTrustedPoolsSource | { byte: number }
    }
  | {
      kind: 'rateLimitBucket'
      direction: 'outbound' | 'inbound'
      fastFinality: boolean
      config: IdlRateLimit
    }
  | { kind: 'securityHooks'; allowlist?: PublicKey | null; blocklist?: PublicKey | null }
  | {
      kind: 'securityPolicyEngine'
      engine: IdlEngine | null
      skipDetach: boolean
      /** M4: accept the lane's sends drawing pool data from the engine. */
      confirmProvider?: boolean
    }
  | { kind: 'securityExternalBlocklist'; external: IdlExternal | null }
  | { kind: 'exact'; idl: IdlUpdate }

type ParsedLaneInline = ParsedGroupWrite & {
  mint: PublicKey
  selector: bigint
  request: InlineRequest
  /** The lanes the caller confirms widening to legacy data (`confirmLegacyPoolData`), as ids. */
  confirmedLegacy: string[]
  /** M4: the caller accepts the inline engine's provider turning on for the lane. */
  confirmProvider?: boolean
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

/** Parses `update` for the lane's chain. */
function parseInlineUpdate(
  operation: string,
  value: unknown,
  selector: bigint,
  program: PublicKey,
): InlineRequest {
  if (!isRecord(value)) throw new CCTParamsInvalidError(operation, 'update', 'must be an object')
  switch (value.kind) {
    case 'remote': {
      const out: Extract<InlineRequest, { kind: 'remote' }> = { kind: 'remote' }
      if (value.remoteTokenAddress !== undefined)
        out.token = Buffer.from(
          encodeAddressToAny(
            parseRemoteAddress(
              operation,
              'update.remoteTokenAddress',
              value.remoteTokenAddress,
              selector,
            ),
          ),
        )
      if (value.remoteDecimals !== undefined) {
        validateInteger(operation, 'update.remoteDecimals', value.remoteDecimals, 0, 255)
        out.decimals = Number(value.remoteDecimals)
      }
      if (value.remotePoolAddresses !== undefined) {
        if (!Array.isArray(value.remotePoolAddresses))
          throw new CCTParamsInvalidError(
            operation,
            'update.remotePoolAddresses',
            'must be an array',
          )
        out.pools = parseUniqueRemoteAddresses(
          operation,
          'update.remotePoolAddresses',
          value.remotePoolAddresses,
          selector,
        ).map((a) => Buffer.from(getAddressBytes(a)))
      }
      if (Object.keys(out).length === 1)
        throw new CCTParamsInvalidError(operation, 'update', 'must set at least one remote field')
      return out
    }
    case 'rateLimits':
    case 'fastFinalityRateLimits':
      return {
        kind: value.kind,
        inbound: toIdlRateLimit(parseRateLimitConfig(operation, 'update.inbound', value.inbound)),
        outbound: toIdlRateLimit(
          parseRateLimitConfig(operation, 'update.outbound', value.outbound),
        ),
      }
    case 'configV2': {
      const out: Extract<InlineRequest, { kind: 'configV2' }> = { kind: 'configV2' }
      if (value.allowedFinality !== undefined)
        out.finality = parseAllowedFinality(operation, value.allowedFinality)
      if (value.tokenTransferFeeConfig !== undefined)
        out.fee = parseTokenTransferFeeConfig(operation, value.tokenTransferFeeConfig)
      if (value.ccvConfig !== undefined) {
        const c = parseCCVConfig(operation, value.ccvConfig)
        out.ccv = {
          thresholdAmount: new BN(c.thresholdAmount.toString()),
          outboundCcvs: c.outboundCCVs,
          thresholdOutboundCcvs: c.thresholdOutboundCCVs,
          inboundCcvs: c.inboundCCVs,
          thresholdInboundCcvs: c.thresholdInboundCCVs,
        }
      }
      if (Object.keys(out).length === 1)
        throw new CCTParamsInvalidError(
          operation,
          'update',
          'must set at least one ChainConfigV2 field',
        )
      return out
    }
    case 'remotePools': {
      if (!Array.isArray(value.pools))
        throw new CCTParamsInvalidError(operation, 'update.pools', 'must be an array')
      if (value.pools.length > MAX_LINKED_LANE_OWN_POOLS)
        throw new CCTParamsInvalidError(
          operation,
          'update.pools',
          `a linked lane holds at most ${MAX_LINKED_LANE_OWN_POOLS} own pools (TooManyLaneRemotePools)`,
        )
      const pools: unknown[] = value.pools
      const addresses = parseUniqueRemoteAddresses(
        operation,
        'update.pools',
        pools.map((p) => (isRecord(p) ? p.address : undefined)),
        selector,
      )
      return {
        kind: 'remotePools',
        pools: pools.map((p, i) => {
          const legacy = isRecord(p) ? p.allowLegacyPoolDataOnReceive : undefined
          if (typeof legacy !== 'boolean')
            throw new CCTParamsInvalidError(
              operation,
              `update.pools[${i}].allowLegacyPoolDataOnReceive`,
              'must be a boolean',
            )
          return { address: Buffer.from(getAddressBytes(addresses[i]!)), legacy }
        }),
        ...(value.trustedPoolsSource !== undefined && {
          trust: parseTrustedPoolsSource(
            operation,
            'update.trustedPoolsSource',
            value.trustedPoolsSource,
          ),
        }),
      }
    }
    case 'rateLimitBucket': {
      if (value.direction !== 'outbound' && value.direction !== 'inbound')
        throw new CCTParamsInvalidError(
          operation,
          'update.direction',
          "must be 'outbound' or 'inbound'",
        )
      if (typeof value.fastFinality !== 'boolean')
        throw new CCTParamsInvalidError(operation, 'update.fastFinality', 'must be a boolean')
      return {
        kind: 'rateLimitBucket',
        direction: value.direction,
        fastFinality: value.fastFinality,
        config: toIdlRateLimit(parseRateLimitConfig(operation, 'update.config', value.config)),
      }
    }
    case 'securityHooks': {
      if (value.allowlist === undefined && value.blocklist === undefined)
        throw new CCTParamsInvalidError(operation, 'update', 'give allowlist, blocklist or both')
      const allowlist = optionalList(operation, 'update.allowlist', value.allowlist)
      const blocklist = optionalList(operation, 'update.blocklist', value.blocklist)
      return {
        kind: 'securityHooks',
        ...(allowlist !== undefined && { allowlist }),
        ...(blocklist !== undefined && { blocklist }),
      }
    }
    case 'securityPolicyEngine': {
      if (value.skipDetach !== undefined && typeof value.skipDetach !== 'boolean')
        throw new CCTParamsInvalidError(operation, 'update.skipDetach', 'must be a boolean')
      if (value.confirmProvider !== undefined && typeof value.confirmProvider !== 'boolean')
        throw new CCTParamsInvalidError(operation, 'update.confirmProvider', 'must be a boolean')
      return {
        kind: 'securityPolicyEngine',
        engine: parseEngine(operation, program, value.engine),
        skipDetach: value.skipDetach === true,
        ...(value.confirmProvider === true && { confirmProvider: true }),
      }
    }
    case 'securityExternalBlocklist': {
      if (value.external === undefined)
        throw new CCTParamsInvalidError(
          operation,
          'update.external',
          'must be an external list, or null to remove it',
        )
      return {
        kind: 'securityExternalBlocklist',
        external:
          value.external === null
            ? null
            : (parseExternalBlocklist(operation, value.external) ?? null),
      }
    }
    default:
      throw new CCTParamsInvalidError(
        operation,
        'update.kind',
        "must be 'remote', 'rateLimits', 'fastFinalityRateLimits', 'configV2', 'remotePools', 'rateLimitBucket', 'securityHooks', 'securityPolicyEngine' or 'securityExternalBlocklist'",
      )
  }
}

/** A proposal's 2h variant as the request it encodes (so one code path plans both). */
function requestOfIdl(idl: IdlUpdate): InlineRequest {
  if ('remotePools' in idl)
    return {
      kind: 'remotePools',
      pools: idl.remotePools.pools.map((p) => ({
        address: Buffer.from(p.address.address),
        legacy: p.allowLegacyPoolDataOnReceive,
      })),
      trust: { byte: idl.remotePools.trustedPoolsSource },
    }
  if ('rateLimitBucket' in idl) {
    const b = idl.rateLimitBucket
    return {
      kind: 'rateLimitBucket',
      direction: 'outbound' in b.direction ? 'outbound' : 'inbound',
      fastFinality: b.fastFinality,
      config: b.config,
    }
  }
  if ('securityHooks' in idl)
    return {
      kind: 'securityHooks',
      allowlist: idl.securityHooks.allowlist,
      blocklist: idl.securityHooks.blocklist,
    }
  if ('securityExternalBlocklist' in idl)
    return { kind: 'securityExternalBlocklist', external: idl.securityExternalBlocklist.external }
  if ('securityPolicyEngine' in idl)
    return {
      kind: 'securityPolicyEngine',
      engine: idl.securityPolicyEngine.engine,
      skipDetach: idl.securityPolicyEngine.skipDetach,
    }
  return { kind: 'exact', idl }
}

const bytesEq = (a: readonly Buffer[], b: readonly Buffer[]) =>
  a.length === b.length && a.every((x, i) => x.equals(b[i]!))
const keysOf = (keys: readonly PublicKey[]) => keys.map((k) => k.toBase58()).join(',')
const ccvKey = (c: IdlCcv) =>
  [
    c.thresholdAmount.toString(),
    keysOf(c.outboundCcvs),
    keysOf(c.thresholdOutboundCcvs),
    keysOf(c.inboundCcvs),
    keysOf(c.thresholdInboundCcvs),
  ].join('|')
const rateKey = (r: IdlRateLimit) => `${r.enabled}:${r.capacity.toString()}:${r.rate.toString()}`

/**
 * The `RemotePools` variant (2h §3.3): the lane's own pools with their legacy bits, and its trust
 * byte, always encoded (omitted: the lane's current one, never a silent 0, m14). A changed trust
 * passes every named record the lane references (`require_records_passed`, before and after).
 * @throws {@link CCTParamsInvalidError} when the program would refuse: a trust record while
 *   RemotePool is not inline, a named policy no slot holds, a trust-only slot left behind, or more
 *   than a removal / flag clear on a group-driven lane
 */
function remotePoolsUpdate(
  operation: string,
  where: string,
  program: PublicKey,
  selector: bigint,
  s: PoolGroupLaneState,
  request: Extract<InlineRequest, { kind: 'remotePools' }>,
) {
  const ext = s.ext!
  const current = ext.trustedPoolsSource ? sourceByte(ext.trustedPoolsSource) : 0
  let trust = current
  const t = request.trust
  if (t && 'byte' in t) trust = t.byte
  else if (t?.kind === 'none') trust = 0
  else if (t?.kind === 'default') trust = 1
  else if (t?.kind === 'policy') {
    const policy = poolGroupPdas.policy(program, new PublicKey(ext.poolGroupAddress!), t.policyId)
    const slot = ext.policySlots.findIndex((p) => p === policy.toBase58())
    if (slot < 0)
      throw new CCTParamsInvalidError(
        operation,
        'update.trustedPoolsSource',
        `${where} holds policy ${t.policyId} in none of its slots: assign the trust with assignPoolGroupLanePolicies (trustedPoolsSource), which places the policy in a slot`,
      )
    trust = 2 + slot
  }
  // review S8b m2: a named trust record must carry RemotePool (`load_lane_named_records`)
  if (trust >= 2) {
    const named = s.named.get(trust - 2)
    if (named && !poolGroupRecordView(named.record).recordTypes.includes('remotePool'))
      throw new CCTParamsInvalidError(
        operation,
        'update.trustedPoolsSource',
        `${where}'s trust names policy ${named.policy.toBase58()}, which does not carry remotePool (PolicyClassNotCarried)`,
      )
  }
  if (trust !== 0 && ext.typeSource.remotePool.kind !== 'inline')
    throw new CCTParamsInvalidError(
      operation,
      'update.trustedPoolsSource',
      `${where} takes RemotePool from a record: a trust record applies only while RemotePool is inline (InvalidClassSource)`,
    )
  // `validate_sources`: a slot only the old trust used must be emptied, which only an assignment does
  if (current >= 2 && trust !== current) {
    const slot = current - 2
    const used = Object.values(ext.typeSource).some(
      (src) => src.kind === 'policy' && src.slot === slot,
    )
    if (!used)
      throw new CCTParamsInvalidError(
        operation,
        'update.trustedPoolsSource',
        `${where}'s trust record is the only use of its policy slot ${slot}, which this write cannot empty (InvalidClassSource): change the trust with assignPoolGroupLanePolicies instead`,
      )
  }
  const old = s.chainConfig.base.remote.poolAddresses.map((p) => Buffer.from(p.address))
  const legacyBits = request.pools.reduce((m, p, i) => (p.legacy ? m | (1 << i) : m), 0) >>> 0
  if (ext.groupDriven) {
    const kept = request.pools.every((p) => {
      const j = old.findIndex((o) => o.equals(p.address))
      return j >= 0 && (!p.legacy || ((ext.ownPoolLegacy >>> j) & 1) === 1)
    })
    if (!kept || trust !== current)
      throw new CCTParamsInvalidError(
        operation,
        'update',
        `${where} is group-driven (LaneGroupDriven): its own pools can only be removed or lose their legacy flag, and its trust record stays`,
      )
  }
  const remaining: AccountMeta[] =
    trust !== current
      ? ext.policySlots.flatMap((p) =>
          p ? [meta(poolGroupPdas.policyChain(program, new PublicKey(p), selector), true)] : [],
        )
      : []
  const unchanged =
    trust === current &&
    legacyBits === ext.ownPoolLegacy >>> 0 &&
    old.length === request.pools.length &&
    old.every((o, i) => o.equals(request.pools[i]!.address))
  return {
    idl: {
      remotePools: {
        pools: request.pools.map((p) => ({
          address: { address: p.address },
          allowLegacyPoolDataOnReceive: p.legacy,
        })),
        trustedPoolsSource: trust,
      },
    } satisfies IdlUpdate,
    remaining,
    unchanged,
    // an own pool newly allowed to send legacy data (added with it, or its bit set)
    widensLegacy: request.pools.some((p) => {
      if (!p.legacy) return false
      const j = old.findIndex((o) => o.equals(p.address))
      return j < 0 || ((ext.ownPoolLegacy >>> j) & 1) === 0
    }),
    expected: [old.map((o) => o.toString('hex')), ext.ownPoolLegacy, current],
  }
}

/**
 * The named policy records an inline `configV2` write passes for the program's fee-coverage check:
 * one per distinct slot named by RemotePool, DestOverhead and, while RemotePool is inline, the
 * trust (`load_lane_named_records` with RemotePool and DestOverhead).
 * @internal
 */
export function feeCoverageRecords(s: PoolGroupLaneState): PublicKey[] {
  const ext = s.ext
  if (!ext) return []
  const sources = [ext.typeSource.remotePool, ext.typeSource.destOverhead]
  if (ext.typeSource.remotePool.kind === 'inline' && ext.trustedPoolsSource)
    sources.push(ext.trustedPoolsSource)
  const slots = new Set(sources.flatMap((src) => (src.kind === 'policy' ? [src.slot] : [])))
  return [...slots].flatMap((slot) => {
    const named = s.named.get(slot)
    return named ? [named.address] : []
  })
}

/** Writes one inline record of a lane linked to the group (`set_member_lane_inline`). */
export class SetPoolGroupMemberLaneInline extends PoolGroupWriteOperation<
  SetPoolGroupMemberLaneInlineParams,
  ParsedLaneInline
> {
  readonly name = 'setPoolGroupMemberLaneInline'

  /** @throws {@link CCTParamsInvalidError} if a param is invalid */
  protected override prepare(
    params: SolanaGenerateParams<SetPoolGroupMemberLaneInlineParams>,
  ): ParsedLaneInline {
    const selector = validateSelector(this.name, 'remoteChainSelector', params.remoteChainSelector)
    const base = parseGroupWrite(this.name, params)
    return {
      ...base,
      mint: parsePublicKey(this.name, 'tokenAddress', params.tokenAddress),
      selector,
      request: parseInlineUpdate(this.name, params.update, selector, base.ref.program),
      confirmedLegacy: parseLaneKeys(
        this.name,
        CONFIRM_LEGACY_POOL_DATA,
        params.confirmLegacyPoolData,
      ).map(laneId),
      ...(Reflect.get(params.update, 'confirmProvider') === true && { confirmProvider: true }),
    }
  }

  /**
   * `set_member_lane_inline` with the accounts its record needs (the FTF override first; for
   * ConfigV2 the group chain record and a named CONNECTION record, which the fee-coverage check
   * reads). Gate: `token_gate` of the fields it changes, as member_admin.rs computes it. The lane
   * guard judges the lane (every lane of the group on the chain for a remote-token change, so
   * `REMOTE_TOKEN_SHARED` sees the others).
   * @throws {@link CCTParamsInvalidError} if the lane is not linked to this group, the record is
   *   governed by a policy (`RateLimitFromGroup`) or the lane is group-driven for a remote write
   *   (`LaneGroupDriven`), `authority` fails the gate, or a guard refuses
   */
  protected async plan(
    chain: SolanaChain,
    parsed: StagedPoolGroupWrite<ParsedLaneInline>,
  ): Promise<PoolGroupWritePlan<object>> {
    const { ref, authority, mint, selector } = parsed
    const request =
      parsed.request.kind === 'exact' ? requestOfIdl(parsed.request.idl) : parsed.request
    const overrideAddress = deriveTokenPoolChainConfigOverridePda(ref.program, selector, mint)
    const {
      group,
      extras: [overrideInfo],
    } = await readPoolGroup(this.name, chain, ref, [overrideAddress])
    const [s] = await readPoolGroupLaneStates(chain, ref.program, [{ mint, selector }])
    const where = `the lane of ${mint.toBase58()} toward ${selector}`
    if (!s || isUnread(s))
      throw new CCTParamsInvalidError(
        this.name,
        'tokenAddress',
        `${where} cannot be read${s ? ` (${s.reason})` : ': it does not exist'}`,
      )
    if (s.ext?.poolGroupAddress !== ref.group.toBase58() || !s.v2)
      throw new CCTParamsInvalidError(
        this.name,
        'tokenAddress',
        `${where} is not linked to this pool group (LaneNotLinkedToGroup): its pool owner writes it with the per-mint lane ops`,
      )
    const ext = s.ext
    const remote = s.chainConfig.base.remote
    const kind = request.kind === 'exact' ? Object.keys(request.idl)[0] : request.kind
    let idl: IdlUpdate
    let needed = 0
    /** A gate other than `token_gate(needed)` (the inline SECURITY hooks). */
    let gate: PoolGroupGate | undefined
    const remaining: AccountMeta[] = []
    const expected: Record<string, unknown> = {}
    // a rate-limit write that sets the configs already there: the program would still refill the
    // bucket to capacity (set_token_bucket_config starts full; live P5-S1), so it is skipped
    let unchanged = false
    let inlineSwap: { old: IdlEngine | null; next: IdlEngine | null; detached: boolean } | undefined
    let refillOnly = ''
    const at = `lane.${mint.toBase58()}.${selector}`
    if (kind === 'remote') {
      if (s.kind === 'driven')
        throw new CCTParamsInvalidError(
          this.name,
          'update',
          `${where} is group-driven (LaneGroupDriven): its remote token comes from its member (setPoolGroupMemberRemoteTokens) and its pools from the group's chain record`,
        )
      const now: IdlRemote = {
        poolAddresses: remote.poolAddresses.map((p) => ({ address: Buffer.from(p.address) })),
        tokenAddress: { address: Buffer.from(remote.tokenAddress.address) },
        decimals: remote.decimals,
      }
      const next: IdlRemote =
        request.kind === 'exact' && 'remote' in request.idl
          ? request.idl.remote[0]
          : request.kind === 'remote'
            ? {
                poolAddresses: request.pools
                  ? request.pools.map((address) => ({ address }))
                  : now.poolAddresses,
                tokenAddress: request.token ? { address: request.token } : now.tokenAddress,
                decimals: request.decimals ?? now.decimals,
              }
            : now
      if (
        !next.tokenAddress.address.equals(now.tokenAddress.address) ||
        next.decimals !== now.decimals
      )
        needed |= roleBit('CONNECTION_ROLE')
      if (
        !bytesEq(
          next.poolAddresses.map((p) => Buffer.from(p.address)),
          now.poolAddresses.map((p) => p.address),
        )
      )
        needed |= roleBit('REMOTE_POOL_ROLE')
      idl = { remote: { 0: next } }
      expected[`${at}.remote`] = [
        now.tokenAddress.address.toString('hex'),
        now.decimals,
        now.poolAddresses.map((p) => p.address.toString('hex')),
      ]
    } else if (
      kind === 'rateLimits' ||
      kind === 'ftfRateLimits' ||
      kind === 'fastFinalityRateLimits'
    ) {
      const ftf = kind !== 'rateLimits'
      const inline = ext.classSource.rateLimit.kind === 'inline'
      const pair =
        request.kind === 'exact'
          ? 'rateLimits' in request.idl
            ? request.idl.rateLimits
            : 'ftfRateLimits' in request.idl
              ? request.idl.ftfRateLimits
              : undefined
          : request.kind === 'rateLimits' || request.kind === 'fastFinalityRateLimits'
            ? { inbound: request.inbound, outbound: request.outbound }
            : undefined
      if (!pair) throw new CCTParamsInvalidError(this.name, 'transactions', 'malformed update')
      needed |= roleBit('RATE_LIMIT_ROLE')
      if (!ftf) {
        if (!inline)
          throw new CCTParamsInvalidError(
            this.name,
            'update',
            `${where} takes RATE_LIMIT from a policy (RateLimitFromGroup): write it on the record (setPoolGroupChainPolicy, editPoolGroupPolicyChainRecord)`,
          )
        idl = { rateLimits: pair }
        const base = s.chainConfig.base
        const stored = [
          rateKey(toIdlRateLimit(bucketCfg(base.inboundRateLimit))),
          rateKey(toIdlRateLimit(bucketCfg(base.outboundRateLimit))),
        ]
        expected[`${at}.rateLimits`] = stored
        // 2h (G17, Q9): only a changed config refills its bucket, so an equal write does nothing
        unchanged = rateKey(pair.inbound) === stored[0] && rateKey(pair.outbound) === stored[1]
        if (unchanged && !bucketsFull(base.inboundRateLimit, base.outboundRateLimit))
          refillOnly = describeRefill(base.inboundRateLimit, base.outboundRateLimit)
      } else {
        const override =
          overrideInfo?.owner.equals(ref.program) &&
          decodePoolGroupIdlAccount(
            'chainConfigOverride',
            overrideInfo.data,
            overrideAddress.toBase58(),
          )
        if (!override && !inline)
          throw new CCTParamsInvalidError(
            this.name,
            'update',
            `${where} has no fast-finality override and takes RATE_LIMIT from a policy (RateLimitFromGroup): transfers ignore an override created after the link; write the record's fast-finality buckets instead`,
          )
        if (override && override.version === OVERRIDE_GROUP_RATE_LIMITED)
          throw new CCTParamsInvalidError(
            this.name,
            'update',
            `${where}'s fast-finality override is governed by the group (RateLimitFromGroup): write the record's fast-finality buckets instead`,
          )
        remaining.push(meta(overrideAddress, true))
        idl = { ftfRateLimits: pair }
        expected[`${at}.ftfOverride`] = override ? override.version : null
        const equal =
          !!override &&
          rateKey(pair.inbound) ===
            rateKey(toIdlRateLimit(bucketCfg(override.base.inboundRateLimit))) &&
          rateKey(pair.outbound) ===
            rateKey(toIdlRateLimit(bucketCfg(override.base.outboundRateLimit)))
        unchanged = equal
        if (
          override &&
          equal &&
          !bucketsFull(override.base.inboundRateLimit, override.base.outboundRateLimit)
        )
          refillOnly = describeRefill(
            override.base.inboundRateLimit,
            override.base.outboundRateLimit,
          )
      }
    } else if (
      kind === 'remotePools' ||
      kind === 'rateLimitBucket' ||
      kind === 'securityHooks' ||
      kind === 'securityPolicyEngine'
    ) {
      // 2h variants: every one but the bucket needs the 2h tail (`LaneNotMigrated`)
      if (kind !== 'rateLimitBucket' && ext.extRevision < 1)
        throw new CCTParamsInvalidError(
          this.name,
          'tokenAddress',
          `${where} is at tail revision 0 (LaneNotMigrated): run migratePoolGroupLanes (permissionless) for chain ${selector} first`,
        )
      if (request.kind === 'remotePools') {
        needed |= roleBit('REMOTE_POOL_ROLE')
        const built = remotePoolsUpdate(this.name, where, ref.program, selector, s, request)
        idl = built.idl
        remaining.push(...built.remaining)
        unchanged = built.unchanged
        expected[`${at}.remotePools`] = built.expected
        // a pool newly allowed to send legacy data widens the lane (S8 §3.3): confirmed, sealed
        const lane = laneId({ tokenAddress: mint.toBase58(), remoteChainSelector: selector })
        requireLegacyConfirmed(this.name, built.widensLegacy ? [lane] : [], parsed.confirmedLegacy)
        Object.assign(
          expected,
          sealLanes(
            CONFIRM_LEGACY_POOL_DATA,
            parsed.confirmedLegacy.flatMap((id) => laneKeyOf(id) ?? []),
          ),
        )
        if (built.widensLegacy && ext.uid !== null)
          chain.logger.warn(
            `${this.name}: ${where} has a factory UID, which refuses legacy pool data whatever the flag`,
          )
      } else if (request.kind === 'rateLimitBucket') {
        needed |= roleBit('RATE_LIMIT_ROLE')
        const inline = ext.typeSource.rateLimit.kind === 'inline'
        const key = request.direction === 'outbound' ? 'outboundRateLimit' : 'inboundRateLimit'
        let stored: Parameters<typeof bucketCfg>[0] | undefined
        if (!request.fastFinality) {
          if (!inline)
            throw new CCTParamsInvalidError(
              this.name,
              'update',
              `${where} takes RATE_LIMIT from a policy (RateLimitFromGroup): write the record's bucket with setPoolGroupPolicyRateLimitBucket`,
            )
          stored = s.chainConfig.base[key]
        } else {
          const override =
            overrideInfo?.owner.equals(ref.program) &&
            decodePoolGroupIdlAccount(
              'chainConfigOverride',
              overrideInfo.data,
              overrideAddress.toBase58(),
            )
          if (!override && !inline)
            throw new CCTParamsInvalidError(
              this.name,
              'update',
              `${where} has no fast-finality override and takes RATE_LIMIT from a policy (RateLimitFromGroup): write the record's fast-finality bucket instead`,
            )
          if (override && override.version === OVERRIDE_GROUP_RATE_LIMITED)
            throw new CCTParamsInvalidError(
              this.name,
              'update',
              `${where}'s fast-finality override is governed by the group (RateLimitFromGroup): write the record's fast-finality bucket instead`,
            )
          remaining.push(meta(overrideAddress, true))
          stored = override ? override.base[key] : undefined
        }
        expected[`${at}.bucket.${request.direction}.${request.fastFinality}`] = stored
          ? rateKey(toIdlRateLimit(bucketCfg(stored)))
          : null
        // 2h: an unchanged config is kept, not refilled (Q9): the write would do nothing
        unchanged =
          !!stored && rateKey(toIdlRateLimit(bucketCfg(stored))) === rateKey(request.config)
        idl = {
          rateLimitBucket: {
            direction: request.direction === 'outbound' ? { outbound: {} } : { inbound: {} },
            fastFinality: request.fastFinality,
            config: request.config,
          },
        }
      } else if (request.kind === 'securityHooks') {
        const current = ext.inlineHook ?? { allowlist: null, blocklist: null, policyEngine: null }
        const key = (v: PublicKey | null | undefined, now: string | null) =>
          v === undefined ? now : (v?.toBase58() ?? null)
        const next = {
          allowlist: key(request.allowlist, current.allowlist),
          blocklist: key(request.blocklist, current.blocklist),
        }
        // SECURITY's token gate, or the owner for a blocklist-only change (`set_lane_hook`)
        gate =
          next.allowlist === current.allowlist
            ? {
                kind: 'either',
                gates: [
                  { kind: 'token', needed: { all: roleBit('SECURITY_ROLE') } },
                  { kind: 'owner' },
                ],
              }
            : { kind: 'token', needed: { all: roleBit('SECURITY_ROLE') } }
        unchanged = next.allowlist === current.allowlist && next.blocklist === current.blocklist
        // the lists the write newly names are passed (`require_hook_lists`)
        for (const k of ['allowlist', 'blocklist'] as const)
          if (next[k] && next[k] !== current[k]) remaining.push(meta(new PublicKey(next[k]), false))
        expected[`${at}.inlineHook.lists`] = [current.allowlist, current.blocklist]
        const pk = (v: string | null) => (v ? new PublicKey(v) : null)
        idl = { securityHooks: { allowlist: pk(next.allowlist), blocklist: pk(next.blocklist) } }
      } else if (request.kind === 'securityExternalBlocklist') {
        requireStage(parsed.programStage, '2i', ref.program, this.name, 'securityExternalBlocklist')
        // `set_lane_hook`'s blocklist rule: SECURITY's token gate, or the group owner
        gate = {
          kind: 'either',
          gates: [{ kind: 'token', needed: { all: roleBit('SECURITY_ROLE') } }, { kind: 'owner' }],
        }
        const e = request.external
        const commitment = e && poolGroupPdas.externalBlocklist(ref.program, e.program, e.list)
        const current = ext.inlineHook?.blocklist ?? null
        unchanged = !e && !(ext.inlineHookFlags & HOOK_FLAG_EXTERNAL_BLOCKLIST)
        // a12 (`ensure_external_blocklist`): the commitment (w, created if missing), list, program
        if (e && commitment)
          remaining.push(meta(commitment, true), meta(e.list, false), meta(e.program, false))
        expected[`${at}.inlineHook.blocklist`] = current
        idl = { securityExternalBlocklist: { external: e } }
      } else {
        const r = request as Extract<InlineRequest, { kind: 'securityPolicyEngine' }>
        gate = {
          kind: 'either',
          gates: [{ kind: 'token', needed: { all: roleBit('SECURITY_ROLE') } }, { kind: 'owner' }],
        }
        const oldHook = ext.inlineHook?.policyEngine ?? null
        const old: IdlEngine | null = oldHook
          ? {
              program: new PublicKey(oldHook.program),
              staticAccounts: oldHook.staticAccounts.map((k) => new PublicKey(k)),
              writableStatics:
                oldHook.writableStatics.reduce((m, i) => m | (1 << i), 0) |
                (oldHook.providesPoolData ? ENGINE_PROVIDES_POOL_DATA : 0) |
                (oldHook.scopedAuthority ? ENGINE_SCOPED_AUTHORITY : 0),
              onSend: oldHook.onSend,
              onReceive: oldHook.onReceive,
            }
          : null
        // 2i a13: a new attachment is scoped, signed for (the lane's ChainConfigV2, chain)
        const nextEngine = scopedEngineFor(parsed.programStage, old, r.engine)
        const scope = {
          policy: deriveTokenPoolChainConfigV2Pda(ref.program, selector, mint),
          chain: selector,
        }
        // 2i a6: skip_detach is the owner's
        if (r.skipDetach) requireSkipDetachAllowed(this.name, parsed.programStage, group, authority)
        const engineKey = (e: IdlEngine | null) =>
          e
            ? [
                e.program.toBase58(),
                keysOf(e.staticAccounts),
                e.writableStatics,
                e.onSend,
                e.onReceive,
              ].join('|')
            : ''
        unchanged = engineKey(old) === engineKey(nextEngine)
        // the fix round: a new config of the same engine instance is not detached
        inlineSwap = {
          old,
          next: nextEngine,
          detached: engineDetached(old, nextEngine, r.skipDetach),
        }
        const byKey = new Map<string, AccountMeta>()
        for (const m of [
          ...(nextEngine ? engineMetas(ref.program, ref.group, nextEngine, scope) : []),
          ...(old && inlineSwap.detached ? engineMetas(ref.program, ref.group, old, scope) : []),
        ]) {
          const k = m.pubkey.toBase58()
          byKey.set(k, { ...m, isWritable: m.isWritable || !!byKey.get(k)?.isWritable })
        }
        remaining.push(...byKey.values())
        expected[`${at}.inlineHook.engine`] = engineKey(old)
        idl = { securityPolicyEngine: { engine: nextEngine, skipDetach: r.skipDetach } }
      }
    } else {
      const current = await readTokenPoolChainConfigV2(chain, ref.program, mint, selector, {
        fresh: true,
      })
      if (!current)
        throw new CCTParamsInvalidError(this.name, 'tokenAddress', `${where} has no ChainConfigV2`)
      const now = {
        allowedFinalityConfig: current.allowedFinalityConfig,
        tokenTransferFeeConfig: current.tokenTransferFeeConfig,
        ccvConfig: {
          thresholdAmount: new BN(current.ccvConfig.thresholdAmount.toString()),
          outboundCcvs: current.ccvConfig.outboundCCVs,
          thresholdOutboundCcvs: current.ccvConfig.thresholdOutboundCCVs,
          inboundCcvs: current.ccvConfig.inboundCCVs,
          thresholdInboundCcvs: current.ccvConfig.thresholdInboundCCVs,
        },
      }
      const next =
        request.kind === 'exact' && 'configV2' in request.idl
          ? request.idl.configV2
          : request.kind === 'configV2'
            ? {
                allowedFinalityConfig: request.finality ?? now.allowedFinalityConfig,
                tokenTransferFeeConfig: request.fee ?? now.tokenTransferFeeConfig,
                ccvConfig: request.ccv ?? now.ccvConfig,
              }
            : now
      // 2i-g RB-1: a group-driven lane takes FEE, DEST_OVERHEAD and finality from its member's
      // assignment and never reads its body's: a changed write is refused (`LaneGroupDriven` on a
      // 2i-g program; stored and ignored before), an identical one still lands
      const feeChanged = !sameFields(now.tokenTransferFeeConfig, next.tokenTransferFeeConfig)
      if (
        ext.groupDriven &&
        (feeChanged || finalityDiffers(now.allowedFinalityConfig, next.allowedFinalityConfig))
      )
        throw new CCTParamsInvalidError(
          this.name,
          'update',
          `${where} is group-driven (LaneGroupDriven): its fee, destination overhead and finality come from its member's assignment, so an inline write there is never read. Per token, with a role only: assign the member a named FEE policy carrying this chain's record (assignPoolGroupMemberPolicies), then resync its lanes; per lane: the token owner opts the chain out, closes the driven lane and hand-links it (initPoolGroupLanes with FEE inline), then write the inline fee`,
        )
      needed |= feeConfigWriteRoles(now.tokenTransferFeeConfig, next.tokenTransferFeeConfig)
      // review S8b m1: G7 on the lane's inline fee when it changes (`require_policy_fee_config`)
      if (parsed.request.kind !== 'exact' && feeChanged)
        requireInlineFeeConfig(this.name, 'update.fee', next.tokenTransferFeeConfig)
      if (finalityDiffers(now.allowedFinalityConfig, next.allowedFinalityConfig))
        needed |= FINALITY_WRITE
      if (
        ext.classSource.security.kind === 'inline' &&
        ccvKey(now.ccvConfig) !== ccvKey(next.ccvConfig)
      )
        needed |= roleBit('SECURITY_ROLE')
      idl = { configV2: next }
      // the fee-coverage check of an inline-FEE lane reads the chain record and the named records of
      // RemotePool, DestOverhead and (RemotePool inline) the trust slot (`load_lane_named_records`,
      // state.rs:1162; review S8b M1)
      remaining.push(meta(poolGroupPdas.groupChain(ref.program, ref.group, selector), false))
      if (ext.typeSource.fee.kind === 'inline')
        for (const address of feeCoverageRecords(s)) remaining.push(meta(address, false))
      expected[`${at}.configV2`] = [
        now.allowedFinalityConfig.flags,
        now.allowedFinalityConfig.blockDepth,
        Object.values(now.tokenTransferFeeConfig).join(','),
        ccvKey(now.ccvConfig),
      ]
    }
    requireGate(
      this.name,
      group,
      authority,
      gate ?? { kind: 'token', needed: needed === 0 ? { any: ALL_CLASS_ROLES } : { all: needed } },
      `set_member_lane_inline (${kind})`,
    )
    if (refillOnly)
      chain.logger.warn(
        `${this.name}: ${where}'s ${kind} configs are unchanged and an unchanged config is not refilled (program 2h), so the buckets stay below capacity (${refillOnly}); they refill at their rate`,
      )
    if (unchanged && parsed.request.kind !== 'exact') {
      // not silent (review minor 2): the caller sees why no transaction came back
      chain.logger.warn(
        `${this.name}: ${where}'s ${kind} already equal the requested configs; no transaction built`,
      )
      return { group: ref.group, items: [], judge: null, expected, extra: {} }
    }
    const ix = await createPoolGroupProgram(chain, ref.program, parsed.payer)
      .methods.setMemberLaneInline({
        mint,
        remoteChainSelector: new BN(selector.toString()),
        update: idl,
      })
      .accountsStrict({
        group: ref.group,
        chainConfig: s.chainConfig.address,
        chainConfigV2: deriveTokenPoolChainConfigV2Pda(ref.program, selector, mint),
        authority,
        systemProgram: SystemProgram.programId,
        ...eventAccounts(ref.program),
      })
      .remainingAccounts(remaining)
      .instruction()
    if (inlineSwap)
      requireEngineSwapFits(this.name, ix, parsed.payer, engineTx(parsed), {
        records: 0,
        ...inlineSwap,
      })
    const confirmProvider = !!parsed.confirmProvider
    if (inlineSwap) expected['provider.confirm'] = confirmProvider
    const lanes =
      kind === 'remote'
        ? await listPoolGroupLaneRequests(
            this.name,
            chain,
            { program: ref.program, group: ref.group, selector },
            {
              fix: "judging the lane's remote token against the group's other lanes needs it; use an RPC that serves getProgramAccounts",
            },
          )
        : []
    if (!lanes.some((l) => l.mint.equals(mint) && l.selector === selector))
      lanes.push({ mint, selector })
    return {
      group: ref.group,
      items: [
        {
          tokenAddresses: [mint.toBase58()],
          instructions: [ix],
          signerRoles: { [authority.toBase58()]: signerRole(group.owner, authority) },
        },
      ],
      judge: {
        failsClosedSeverity: 'error',
        lanes,
        ...((kind === 'rateLimits' ||
          kind === 'ftfRateLimits' ||
          kind === 'fastFinalityRateLimits' ||
          kind === 'rateLimitBucket') && { scope: 'loosened' as const }),
      },
      expected,
      extra: {},
      // M4: an inline engine whose provider turns on for this live lane needs confirmProvider
      ...(inlineSwap && {
        review: (judgement) => {
          requireProviderLanesAcknowledged(
            this.name,
            judgement,
            [],
            confirmProvider,
            'update.confirmProvider',
          )
          return undefined
        },
      }),
    }
  }

  /** The exact update a proposal writes. */
  protected fromInstructions(
    ref: ParsedPoolGroupRef,
    instructions: readonly TransactionInstruction[],
    guardOptions: PoolGroupGuardOptions,
    sealed: Readonly<Record<string, unknown>>,
  ): ParsedLaneInline {
    const [one] = decodeOne(this.name, instructions, ['setMemberLaneInline'])
    const update = field(one!.data, 'params', 'update')
    if (!isIdlUpdate(update))
      throw new CCTParamsInvalidError(
        this.name,
        'transactions',
        'the instruction carries no update',
      )
    return {
      ...proposalBase(ref, one!.ix.keys[3]!.pubkey, guardOptions),
      mint: keyField(this.name, one!.data, 'params', 'mint'),
      selector: bigField(field(one!.data, 'params', 'remoteChainSelector')) ?? 0n,
      request: { kind: 'exact', idl: update },
      confirmedLegacy: unsealLanes(sealed, CONFIRM_LEGACY_POOL_DATA).map(laneId),
      ...(sealed['provider.confirm'] === true && { confirmProvider: true }),
    }
  }
}

/**
 * Whether every enabled bucket holds its capacity as of now (refill accrued): a write of the same
 * configs then changes nothing, since `set_token_bucket_config` would refill a full bucket to full.
 */
function bucketsFull(...buckets: Parameters<typeof convertRateLimiter>[0][]): boolean {
  return buckets.every((b) => {
    const state = convertRateLimiter(b)
    return !state || state.tokens >= state.capacity
  })
}

/** Each enabled bucket's refill as `held → capacity`, as of now (for the refill-only log). */
function describeRefill(...buckets: Parameters<typeof convertRateLimiter>[0][]): string {
  return buckets
    .map((b) => convertRateLimiter(b))
    .flatMap((st, i) =>
      st && st.tokens < st.capacity
        ? [`${i === 0 ? 'inbound' : 'outbound'} ${st.tokens} → ${st.capacity}`]
        : [],
    )
    .join(', ')
}

/** A decoded bucket's config, for comparison. */
const bucketCfg = (b: { cfg: { enabled: boolean; capacity: BN; rate: BN } }) => ({
  enabled: b.cfg.enabled,
  capacity: BigInt(b.cfg.capacity.toString()),
  rate: BigInt(b.cfg.rate.toString()),
})

/** Whether a decoded instruction argument is a `MemberLaneInlineUpdate` (one known variant). */
function isIdlUpdate(v: unknown): v is IdlUpdate {
  if (!isRecord(v)) return false
  const keys = Object.keys(v)
  return (
    keys.length === 1 &&
    [
      'remote',
      'rateLimits',
      'ftfRateLimits',
      'configV2',
      'remotePools',
      'rateLimitBucket',
      'securityHooks',
      'securityPolicyEngine',
    ].includes(keys[0]!)
  )
}

/** The member-administration ops, by name: the snapshot check runs their re-checks. @internal */
export const POOL_GROUP_MEMBER_ADMIN_OPERATIONS = {
  withdrawPoolGroupMemberFeeTokens: new WithdrawPoolGroupMemberFeeTokens(),
  setPoolGroupMemberLaneInline: new SetPoolGroupMemberLaneInline(),
} as const
