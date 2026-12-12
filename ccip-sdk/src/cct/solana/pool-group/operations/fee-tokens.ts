/**
 * The group's fee tokens (2h group 3, G6, S9 §2.3, §2.5): `set_group_fee_tokens`, and what a join
 * and a leave need from the list. Program of record: chainlink-ccip-solana-2h 7b2843b,
 * `burnmint-token-pool/src/instructions/groups/membership.rs` (the TLV walk `:311-330`, the mint
 * filter `:347-367`, the sweep `Sweep::one` + `sweep_gate` + `owner_must_fail` `:454-596`,
 * `set_group_fee_tokens` `:603-693`) and `members.rs` (the join's +2 and the leave's +4 accounts
 * per listed token).
 *
 * The SDK follows the program's own Token-2022 TLV walk, not spl-token's `getExtensionTypes`: the
 * program stops at a zero-type entry and spl-token reads past it (design m7, Q9), and only the
 * program decides what it accepts.
 *
 * @packageDocumentation
 */

import { Buffer } from 'buffer'

import { BorshAccountsCoder } from '@coral-xyz/anchor'
import {
  ExtensionType,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  createAssociatedTokenAccountIdempotentInstruction,
  getAccountLen,
  getAccountTypeOfMintType,
  getAssociatedTokenAddressSync,
  getExtensionTypes,
  unpackMint,
} from '@solana/spl-token'
import {
  type AccountInfo,
  type AccountMeta,
  type TransactionInstruction,
  PublicKey,
  SystemProgram,
} from '@solana/web3.js'

import type { SolanaChain } from '../../../../solana/index.ts'
import { getAccountInfoFresh, getMultipleAccountsInfoPaged } from '../../../../solana/utils.ts'
import { CCTParamsInvalidError } from '../../../errors.ts'
import type { MultiTokenPoolLaneFinding } from '../../../multi-token-pool.ts'
import type { SolanaGenerateParams } from '../../operation.ts'
import {
  deriveTokenPoolFeeVaultPda,
  deriveTokenPoolGlobalConfigPda,
} from '../../programs/token-pool.ts'
import { parsePublicKey } from '../../validate.ts'
import {
  GROUP_REGISTRY_V2_LEN,
  GROUP_REGISTRY_V3_LEN,
  MAX_POOL_GROUP_FEE_TOKENS,
  MAX_POOL_GROUP_FEE_TOKENS_2I,
  decodePoolGroupRegistry,
  poolGroupPdas,
} from '../accounts.ts'
import type { PoolGroupEvent } from '../events.ts'
import { heldAmount, mintFreezeAuthority } from '../fee-claim.ts'
import type { PoolGroupPackItem } from '../packer.ts'
import { type PoolGroupProgramStage, createPoolGroupProgram, stageAtLeast } from '../program.ts'
import { decodeRoleTable, isParityGroup, requireGate } from '../roles.ts'
import {
  type PoolGroupWritePlan,
  type StagedPoolGroupWrite,
  PoolGroupWriteOperation,
} from '../write-operation.ts'
import type {
  PoolGroupGuardOptions,
  PoolGroupSweepOutcome,
  SetPoolGroupFeeTokensParams,
  SetPoolGroupFeeTokensResult,
} from '../write-types.ts'
import {
  type ParsedPoolGroupRef,
  decodeOwned,
  decodeOwnedData,
  listPoolGroupMembers,
  memcmp,
  readPoolGroup,
  withAllRoleGrants,
} from './common.ts'
import { isPrefundedOnly, meta } from './lanes.ts'
import { tokenAccountAmount } from './members-common.ts'
import { existingRegistry } from './token-membership.ts'
import {
  type ParsedGroupWrite,
  decodeOne,
  eventAccounts,
  field,
  parseGroupWrite,
  proposalBase,
  readPoolStates,
} from './write-common.ts'

// ─── Token accounts and mints, read in place (membership.rs:190-330) ─────────────────────────

/** SPL Token mint: `decimals` @44, `is_initialized` @45; the base mint length. */
const MINT_INITIALIZED_AT = 45
const MINT_BASE_LEN = 82
/** SPL Token account `state` @108 (2 = frozen). */
const TOKEN_ACCOUNT_STATE_AT = 108
const TOKEN_ACCOUNT_FROZEN = 2
/** Token-2022: the account type after the 165-byte base, then the TLV extensions. */
const TOKEN_2022_ACCOUNT_TYPE_AT = 165
const TOKEN_2022_TLV_AT = 166
/** Token-2022 account types. @internal */
export const TOKEN_2022_MINT = 1
/** Token-2022 account types. @internal */
export const TOKEN_2022_ACCOUNT = 2

/** Token-2022 `ExtensionType` values the program reads (spl-token-2022 interface). @internal */
export const TOKEN_2022_EXTENSIONS = {
  MintCloseAuthority: 3,
  DefaultAccountState: 6,
  MemoTransfer: 8,
  NonTransferable: 9,
  PermanentDelegate: 12,
  TransferHook: 14,
  Pausable: 26,
} as const

/**
 * `FEE_TOKEN_FORBIDDEN_EXTENSIONS` (`membership.rs:219-226`): extensions a listed fee token may not
 * carry; each lets a third party or the mint's configuration fail a sweep or take the funds.
 * @internal
 */
export const FEE_TOKEN_FORBIDDEN_EXTENSIONS = [
  'MintCloseAuthority',
  'TransferHook',
  'Pausable',
  'NonTransferable',
  'DefaultAccountState',
  'PermanentDelegate',
] as const satisfies readonly (keyof typeof TOKEN_2022_EXTENSIONS)[]

/**
 * `token_2022_extension` (`membership.rs:473-491`), ported byte for byte: the value of extension
 * `extension` of a Token-2022 account of `accountType` (1 mint, 2 account), or `null`. The walk
 * stops at a zero type (spl-token reads past it, design m7) and at a truncated entry.
 * @internal
 */
export function token2022Extension(
  data: Uint8Array,
  accountType: number,
  extension: number,
): Buffer | null {
  if (data[TOKEN_2022_ACCOUNT_TYPE_AT] !== accountType) return null
  const buf = Buffer.from(data.buffer, data.byteOffset, data.byteLength)
  let at = TOKEN_2022_TLV_AT
  while (at + 4 <= buf.length) {
    const kind = buf.readUInt16LE(at)
    const len = buf.readUInt16LE(at + 2)
    if (kind === 0) return null
    if (at + 4 + len > buf.length) return null
    if (kind === extension) return buf.subarray(at + 4, at + 4 + len)
    at += 4 + len
  }
  return null
}

/** Whether `owner` is SPL Token or Token-2022. @internal */
export const isTokenProgram = (owner: PublicKey | undefined) =>
  !!owner && (owner.equals(TOKEN_PROGRAM_ID) || owner.equals(TOKEN_2022_PROGRAM_ID))

/**
 * `is_initialized_mint` (`membership.rs:494-504`): an SPL Token or Token-2022 mint, initialized; an
 * extended Token-2022 account must carry the mint account type.
 * @internal
 */
export function isInitializedMint(info: AccountInfo<Buffer> | null | undefined): boolean {
  if (!info || !isTokenProgram(info.owner)) return false
  const d = info.data
  return (
    d.length >= MINT_BASE_LEN &&
    d[MINT_INITIALIZED_AT] === 1 &&
    (d.length === MINT_BASE_LEN || d[TOKEN_2022_ACCOUNT_TYPE_AT] === TOKEN_2022_MINT)
  )
}

/**
 * Why a mint cannot be a listed fee token (`require_safe_fee_token`, `membership.rs:509-528`), or
 * `null` when it can: an initialized SPL Token mint, or a Token-2022 mint without the
 * {@link FEE_TOKEN_FORBIDDEN_EXTENSIONS}. The reason names the extension.
 * @internal
 */
export function feeTokenRefusal(info: AccountInfo<Buffer> | null | undefined): string | null {
  if (!info) return 'does not exist'
  if (!isInitializedMint(info)) return 'is not an initialized SPL Token or Token-2022 mint'
  if (!info.owner.equals(TOKEN_2022_PROGRAM_ID)) return null
  const found = FEE_TOKEN_FORBIDDEN_EXTENSIONS.filter(
    (name) => token2022Extension(info.data, TOKEN_2022_MINT, TOKEN_2022_EXTENSIONS[name]) !== null,
  )
  return found.length
    ? `is a Token-2022 mint with ${found.join(', ')}, which lets a third party gate or take a sweep`
    : null
}

/** `token_account_exists`: owned by `program` and long enough to hold its state byte. @internal */
export const tokenAccountExists = (
  info: AccountInfo<Buffer> | null | undefined,
  program: PublicKey,
): info is AccountInfo<Buffer> =>
  !!info && info.owner.equals(program) && info.data.length > TOKEN_ACCOUNT_STATE_AT

/** The state byte of an existing token account says frozen. @internal */
export const tokenAccountFrozen = (info: AccountInfo<Buffer>) =>
  info.data[TOKEN_ACCOUNT_STATE_AT] === TOKEN_ACCOUNT_FROZEN

/**
 * A token account owned by either token program, as `associated_token_state` shows it: `null` when
 * absent or not a token account, else whether it is frozen. Pure. @internal
 */
export const shownTokenAccount = (
  info: AccountInfo<Buffer> | null | undefined,
): { frozen: boolean } | null =>
  info && isTokenProgram(info.owner) && tokenAccountExists(info, info.owner)
    ? { frozen: tokenAccountFrozen(info) }
    : null

/** Whether a token account (of either token program) exists and is frozen. Pure. @internal */
export const tokenAccountIsFrozen = (info: AccountInfo<Buffer> | null | undefined): boolean =>
  !!shownTokenAccount(info)?.frozen

/**
 * Whether a token account requires memos on incoming transfers (Token-2022 `MemoTransfer`
 * enabled; `token_account_requires_memo`).
 */
const tokenAccountRequiresMemo = (info: AccountInfo<Buffer>): boolean => {
  const memo = token2022Extension(info.data, TOKEN_2022_ACCOUNT, TOKEN_2022_EXTENSIONS.MemoTransfer)
  return !!memo && memo.length > 0 && memo[0] !== 0
}

/**
 * `recipient_state` (2i-g, `fee_claim.rs`): a destination token account of `program` is missing,
 * usable, or gated (frozen or memo-required): where a drain sends an owed fee. Pure.
 * @internal
 */
export function tokenAccountState(
  info: AccountInfo<Buffer> | null | undefined,
  program: PublicKey,
): 'missing' | 'usable' | 'gated' {
  if (!tokenAccountExists(info, program)) return 'missing'
  return tokenAccountFrozen(info!) || tokenAccountRequiresMemo(info!) ? 'gated' : 'usable'
}

/**
 * `destination_gate` (2i-g): why an existing destination cannot take a drain transfer, if it
 * cannot (frozen first, then memo-required). Pure.
 * @internal
 */
export function destinationGate(info: AccountInfo<Buffer>): PoolGroupFeeUnsweptReason | null {
  if (tokenAccountFrozen(info)) return 'RecipientFrozen'
  return tokenAccountRequiresMemo(info) ? 'RecipientRequiresMemo' : null
}

/** Whether a mint makes new token accounts frozen (Token-2022 `DefaultAccountState = Frozen`). @internal */
export function mintDefaultFrozen(info: AccountInfo<Buffer> | null | undefined): boolean {
  if (!info?.owner.equals(TOKEN_2022_PROGRAM_ID)) return false
  const state = token2022Extension(
    info.data,
    TOKEN_2022_MINT,
    TOKEN_2022_EXTENSIONS.DefaultAccountState,
  )
  return !!state && state[0] === TOKEN_ACCOUNT_FROZEN
}

/**
 * `mint_gate` as a drain's source gate (2i-g R13 c): a TransferHook with a program set, or a paused
 * Pausable mint. Pure.
 * @internal
 */
export const feeMintGate = (info: AccountInfo<Buffer>): PoolGroupFeeUnsweptReason | null =>
  mintGate(info)

/** `mint_gate` (`membership.rs:558-573`): a TransferHook with a program set, or a paused Pausable. */
function mintGate(info: AccountInfo<Buffer>): PoolGroupFeeUnsweptReason | null {
  if (!info.owner.equals(TOKEN_2022_PROGRAM_ID)) return null
  const hook = token2022Extension(info.data, TOKEN_2022_MINT, TOKEN_2022_EXTENSIONS.TransferHook)
  if (hook && hook.length >= 64 && hook.subarray(32, 64).some((b) => b !== 0))
    return 'MintTransferHook'
  const pause = token2022Extension(info.data, TOKEN_2022_MINT, TOKEN_2022_EXTENSIONS.Pausable)
  return pause && pause.length > 32 && pause[32] !== 0 ? 'MintPaused' : null
}

/** A `FeeUnsweptReason` of the program (`base_token_pool` events), by name. */
export type PoolGroupFeeUnsweptReason =
  | 'VaultFrozen'
  | 'RecipientFrozen'
  | 'RecipientRequiresMemo'
  | 'MintPaused'
  | 'MintTransferHook'

/** One fee token's sweep at a leave, as {@link predictSweep} sees it before sending. @internal */
export type SweepInput = {
  /** The fee mint (the member's own mint for the in-mint sweep). */
  feeMint: PublicKey
  feeMintInfo: AccountInfo<Buffer> | null | undefined
  /** The token program passed for it (the SDK passes the fee mint's owner, B1). */
  tokenProgram: PublicKey
  /** The vault token account passed, and its account. */
  vault: PublicKey
  vaultInfo: AccountInfo<Buffer> | null | undefined
  /** The recipient token account passed, and its account (`null`: the op creates it first). */
  recipient: PublicKey
  recipientInfo: AccountInfo<Buffer> | null | undefined
  /** The `[FEE_VAULT, mint]` PDA of the leaving mint. */
  feeVaultPda: PublicKey
  /** The group fee recipient's wallet (`PublicKey.default`: none set). */
  recipientWallet: PublicKey
  /** The member's own mint (the token owner controls its gates). */
  inMint: boolean
  /** The signer may manage members (`CONFIG`, `TOKEN_MANAGER`): every gate is a skip. */
  byGroupAdmin: boolean
  /**
   * 2i-g R5: what a claim already in the vault PDA (rollback era only) holds of this fee token at
   * the vault's balance: it stays in the vault (the sweep moves `balance - held`).
   */
  held?: bigint
}

/** What {@link predictSweep} predicts for one fee token. @internal */
export type SweepPrediction =
  | { kind: 'nothing' }
  | { kind: 'moved'; amount: bigint; recipient: PublicKey }
  | { kind: 'unswept'; amount: bigint; reason: PoolGroupFeeUnsweptReason }
  /** The program refuses the leave: `MemberFeesFrozen` (the owner on its own mint's gate) or `InvalidInputs` (B1, a wrong account). */
  | {
      kind: 'refused'
      error: 'MemberFeesFrozen' | 'InvalidInputs'
      reason: string
      amount?: bigint
      gate?: PoolGroupFeeUnsweptReason
    }

/**
 * `Sweep::one` + `sweep_gate` + `owner_must_fail` (`membership.rs:454-596`), ported as a pure
 * prediction over accounts read once. A recipient account the op creates in the same transaction
 * (`recipientInfo` null) is predicted as created: frozen only when the mint's DefaultAccountState
 * is frozen, never memo-gated.
 * @internal
 */
export function predictSweep(s: SweepInput): SweepPrediction {
  const mintProgram = s.feeMintInfo?.owner
  // a fee mint owned by neither token program (a closed mint) has nothing to move
  if (!isTokenProgram(mintProgram)) return { kind: 'nothing' }
  const program = mintProgram!
  if (!s.tokenProgram.equals(program))
    return {
      kind: 'refused',
      error: 'InvalidInputs',
      reason: `the token program passed for ${s.feeMint.toBase58()} is not its owner ${program.toBase58()} (review B1)`,
    }
  if (!s.vault.equals(getAssociatedTokenAddressSync(s.feeMint, s.feeVaultPda, true, program)))
    return {
      kind: 'refused',
      error: 'InvalidInputs',
      reason: `the vault passed for ${s.feeMint.toBase58()} is not the fee vault's token account`,
    }
  if (!tokenAccountExists(s.vaultInfo, program)) return { kind: 'nothing' }
  const balance = tokenAccountAmount(s.vaultInfo)
  const amount = balance - heldAmount(s.held ?? 0n, balance)
  if (
    amount === 0n ||
    s.recipientWallet.equals(PublicKey.default) ||
    !isInitializedMint(s.feeMintInfo)
  )
    return { kind: 'nothing' }
  if (
    !s.recipient.equals(getAssociatedTokenAddressSync(s.feeMint, s.recipientWallet, true, program))
  )
    return {
      kind: 'refused',
      error: 'InvalidInputs',
      reason: `the recipient passed for ${s.feeMint.toBase58()} is not the fee recipient's token account`,
    }
  const gate = sweepGate(s, program)
  if (gate) {
    if (!s.byGroupAdmin && ownerMustFail(gate, s.inMint))
      return {
        kind: 'refused',
        error: 'MemberFeesFrozen',
        amount,
        gate,
        reason: `the member's own mint ${s.feeMint.toBase58()} holds ${amount} in its fee vault, and ${gateText(gate)} stops its sweep (MemberFeesFrozen): its token owner thaws the vault or recipient, unpauses the mint or clears its hook; or a CONFIG_ROLE or TOKEN_MANAGER_ROLE holder removes the member (the amount stays the owner's)`,
      }
    return { kind: 'unswept', amount, reason: gate }
  }
  return { kind: 'moved', amount, recipient: s.recipient }
}

/** `sweep_gate`, in its order: vault frozen, mint gated, recipient frozen, recipient memo-gated. */
function sweepGate(s: SweepInput, program: PublicKey): PoolGroupFeeUnsweptReason | null {
  if (tokenAccountFrozen(s.vaultInfo!)) return 'VaultFrozen'
  const gate = mintGate(s.feeMintInfo!)
  if (gate) return gate
  const r = s.recipientInfo
  if (r === null || r === undefined)
    // created in the same transaction: initialized frozen when the mint says so
    return mintDefaultFrozen(s.feeMintInfo) ? 'RecipientFrozen' : null
  return tokenAccountExists(r, program) ? destinationGate(r) : null
}

/** `owner_must_fail`: every gate of the member's own mint except the memo-gated recipient. @internal */
export const ownerMustFail = (reason: PoolGroupFeeUnsweptReason, inMint: boolean): boolean =>
  inMint && reason !== 'RecipientRequiresMemo'

const gateText = (gate: PoolGroupFeeUnsweptReason) =>
  ({
    VaultFrozen: 'a frozen fee vault',
    RecipientFrozen: "a frozen fee recipient's token account",
    RecipientRequiresMemo: "a memo-requiring fee recipient's token account",
    MintPaused: 'a paused mint',
    MintTransferHook: 'a transfer hook',
  })[gate]

/** A sweep prediction as the leave reports it. @internal */
export function sweepOutcomeOf(feeMint: PublicKey, p: SweepPrediction): PoolGroupSweepOutcome {
  const feeTokenMint = feeMint.toBase58()
  switch (p.kind) {
    case 'nothing':
      return { feeTokenMint, outcome: 'nothing', amount: 0n }
    case 'moved':
      return { feeTokenMint, outcome: 'moved', amount: p.amount, recipient: p.recipient.toBase58() }
    case 'unswept':
      return { feeTokenMint, outcome: 'unswept', amount: p.amount, reason: p.reason }
    case 'refused':
      return { feeTokenMint, outcome: 'refused', amount: p.amount ?? 0n, reason: p.reason }
  }
}

// ─── the join's and the leave's accounts per listed token ────────────────────────────────────

/**
 * A listed fee token's vault of `mint`: the `[FEE_VAULT, mint]` PDA's token account under the fee
 * mint's owner program (`fee_vault_ata`, `membership.rs:576-579`). A mint owned by neither token
 * program (closed) derives under its owner, as the program does; the account is then absent.
 * @internal
 */
export function listedFeeVault(
  program: PublicKey,
  mint: PublicKey,
  feeMint: PublicKey,
  feeMintOwner: PublicKey,
): PublicKey {
  return getAssociatedTokenAddressSync(
    feeMint,
    deriveTokenPoolFeeVaultPda(program, mint),
    true,
    feeMintOwner,
  )
}

/** A listed fee token as read once: its mint account (owner = its token program). @internal */
export type ListedFeeToken = { mint: PublicKey; info: AccountInfo<Buffer> | null | undefined }

/** The owner program of a listed fee mint (the system program when the mint is gone). */
export const feeMintOwner = (t: ListedFeeToken): PublicKey =>
  t.info?.owner ?? SystemProgram.programId

/**
 * The join's two accounts per listed token, in list order (`members.rs` `join_group`): the fee mint
 * and the member's vault for it (read-only; never read for existence: absent is allowed).
 * @internal
 */
export function joinListedMetas(
  program: PublicKey,
  mint: PublicKey,
  listed: readonly ListedFeeToken[],
): AccountMeta[] {
  return listed.flatMap((t) => [
    meta(t.mint, false),
    meta(listedFeeVault(program, mint, t.mint, feeMintOwner(t)), false),
  ])
}

/**
 * The leave's four accounts per listed token, in list order (`sweep_member_fees`): the fee mint,
 * its owner token program (B1), the vault (w) and the fee recipient's token account (w; the vault
 * stands in when no recipient is set, which the program then never checks).
 * @internal
 */
/**
 * The token account a leave's sweep pays a fee token into (`leaveListedMetas` and the sweep
 * prediction share it, review m6): the recipient wallet's ATA under the fee mint's token program;
 * the vault itself without a recipient, or for a fee mint no token program owns (closed). Pure.
 * @internal
 */
export function sweepRecipient(
  feeMint: PublicKey,
  owner: PublicKey | undefined,
  recipientWallet: PublicKey,
  vault: PublicKey,
): PublicKey {
  return recipientWallet.equals(PublicKey.default) || !isTokenProgram(owner)
    ? vault
    : getAssociatedTokenAddressSync(feeMint, recipientWallet, true, owner)
}

/**
 * The fee vault balances a fee-list change moves (review m2): per member and changed token whose
 * mint a token program owns, except the member's own mint (its in-mint vault is always swept). Pure.
 * @internal
 */
export function vaultFindingPairs(
  program: PublicKey,
  members: readonly string[],
  changed: readonly string[],
  owners: ReadonlyMap<string, PublicKey | undefined>,
): { mint: string; token: string; vault: PublicKey }[] {
  return members.flatMap((mint) =>
    changed.flatMap((t) => {
      const owner = owners.get(t)
      return isTokenProgram(owner) && t !== mint
        ? [
            {
              mint,
              token: t,
              vault: listedFeeVault(program, new PublicKey(mint), new PublicKey(t), owner!),
            },
          ]
        : []
    }),
  )
}

export function leaveListedMetas(
  program: PublicKey,
  mint: PublicKey,
  listed: readonly ListedFeeToken[],
  recipientWallet: PublicKey,
): AccountMeta[] {
  return listed.flatMap((t) => {
    const owner = feeMintOwner(t)
    const vault = listedFeeVault(program, mint, t.mint, owner)
    const recipient = sweepRecipient(t.mint, owner, recipientWallet, vault)
    return [meta(t.mint, false), meta(owner, false), meta(vault, true), meta(recipient, true)]
  })
}

/**
 * The fee recipient's token account creations a leave carries before the instruction (m2): one per
 * fee mint (the members' mints and every listed token), whatever the prediction, so a vault funded
 * between read and landing still moves. None without a recipient, or for a closed mint.
 * @internal
 */
export function recipientAtaCreations(
  payer: PublicKey,
  recipientWallet: PublicKey,
  mints: readonly { mint: PublicKey; owner: PublicKey | undefined }[],
): TransactionInstruction[] {
  if (recipientWallet.equals(PublicKey.default)) return []
  const seen = new Set<string>()
  return mints.flatMap(({ mint, owner }) => {
    if (!isTokenProgram(owner) || seen.has(mint.toBase58())) return []
    seen.add(mint.toBase58())
    return [
      createAssociatedTokenAccountIdempotentInstruction(
        payer,
        getAssociatedTokenAddressSync(mint, recipientWallet, true, owner),
        recipientWallet,
        mint,
        owner!,
      ),
    ]
  })
}

/**
 * CPIs one idempotent associated-token-account creation runs when it creates, besides creating the
 * account (spl-associated-token-account `process_create_associated_token_account`: the token
 * program's `GetAccountDataSize`, `InitializeImmutableOwner` and `InitializeAccount3`): its
 * instruction trace weight beside its own top-level entry (gate 40 round 2, item 15). The account
 * itself is a created PDA (`createdPdas`, which `fittedItems` fills from the creation): its
 * `create_pda_account` runs `create_account` (1 CPI), or, on an address already holding lamports,
 * `transfer`, `allocate` and `assign` (3; review R3 nit). @internal
 */
export const ATA_CREATION_CPIS = 3

/**
 * The idempotent creations of a member's missing vaults for the group's listed fee tokens (gate 40
 * finding 4): the Router pays a send's fee receipt to the pool in the message's fee token, into the
 * `[FEE_VAULT, mint]` PDA's token account for that fee mint (`ccip_common::seed::vault_ata`, Router
 * `transfer_receipt_fee_to_issuer_ata`), and fails the send (`InvalidAccountData`) while it does not
 * exist. Any payer may create it; a created vault is empty, which the join accepts
 * (`require_listed_vault_empty`). A fee mint no token program owns (closed) gets none.
 * @internal
 */
export async function missingListedFeeVaults(
  chain: SolanaChain,
  program: PublicKey,
  payer: PublicKey,
  mints: readonly PublicKey[],
  listed: readonly ListedFeeToken[],
): Promise<Map<string, TransactionInstruction[]>> {
  const pairs = mints.flatMap((mint) =>
    listed
      .filter((t) => isTokenProgram(t.info?.owner) && !t.mint.equals(mint))
      .map((t) => ({
        mint,
        t,
        vault: listedFeeVault(program, mint, t.mint, t.info!.owner),
      })),
  )
  const infos = pairs.length
    ? await getMultipleAccountsInfoPaged(
        chain.connection,
        pairs.map((p) => p.vault),
      )
    : []
  const out = new Map<string, TransactionInstruction[]>()
  pairs.forEach(({ mint, t, vault }, i) => {
    // note 45: a lamport-only (system-owned) address is no vault yet: the idempotent creation
    // allocates and assigns it (spl-associated-token-account `create_pda_account`)
    if (!isPrefundedOnly(infos[i])) return
    const ixs = out.get(mint.toBase58()) ?? []
    ixs.push(
      createAssociatedTokenAccountIdempotentInstruction(
        payer,
        vault,
        deriveTokenPoolFeeVaultPda(program, mint),
        t.mint,
        t.info!.owner,
      ),
    )
    out.set(mint.toBase58(), ixs)
  })
  return out
}

/**
 * The rent of new associated token accounts for `mints` (one per entry): a Token account is
 * 165 bytes; a Token-2022 one carries the account extensions its mint's extensions require plus
 * `ImmutableOwner`, which the associated token account program initializes (its size query).
 * @internal
 */
export async function vaultsRent(
  chain: SolanaChain,
  mints: readonly { mint: PublicKey; info: AccountInfo<Buffer> }[],
): Promise<number> {
  const lens = mints.map(({ mint, info }) => {
    if (!info.owner.equals(TOKEN_2022_PROGRAM_ID)) return getAccountLen([])
    const types = getExtensionTypes(unpackMint(mint, info, TOKEN_2022_PROGRAM_ID).tlvData)
      .map(getAccountTypeOfMintType)
      .filter((t) => t !== ExtensionType.Uninitialized)
    return getAccountLen([...new Set([...types, ExtensionType.ImmutableOwner])])
  })
  const rentOf = new Map<number, number>()
  for (const len of new Set(lens))
    rentOf.set(len, await chain.connection.getMinimumBalanceForRentExemption(len))
  return lens.reduce((a, len) => a + rentOf.get(len)!, 0)
}

/**
 * The group's listed fee tokens and their mint accounts (one registry read, one paged mint read).
 * A missing registry lists none.
 * @internal
 */
export async function readListedFeeTokens(
  chain: SolanaChain,
  program: PublicKey,
  registry: { info: AccountInfo<Buffer> | null | undefined; address: PublicKey },
): Promise<ListedFeeToken[]> {
  const info = existingRegistry(registry.info, program)
  if (!info) return []
  const { feeTokens } = decodePoolGroupRegistry(
    decodeOwnedData(info, registry.address, program),
    registry.address.toBase58(),
  )
  const mints = feeTokens.map((t) => new PublicKey(t))
  const infos = mints.length ? await getMultipleAccountsInfoPaged(chain.connection, mints) : []
  return mints.map((mint, i) => ({ mint, info: infos[i] }))
}

/**
 * The enabled billing tokens of a router's FeeQuoter (design m1, Q3): `BillingTokenConfigWrapper`
 * accounts (discriminator, version @8, `enabled` @9, mint @10), the enabled ones only. Core
 * `getFeeTokens` lists every billing token, enabled or not; this reuses its router read.
 * @internal
 */
export async function enabledBillingTokens(
  chain: SolanaChain,
  router: PublicKey,
): Promise<string[]> {
  const { feeQuoter } = await chain._getRouterConfig(router.toBase58())
  const accounts = await chain.connection.getProgramAccounts(feeQuoter, {
    filters: [
      memcmp(0, BorshAccountsCoder.accountDiscriminator('BillingTokenConfigWrapper')),
      memcmp(9, Uint8Array.of(1)),
    ],
  })
  return [
    ...new Set(accounts.map((a) => new PublicKey(a.account.data.subarray(10, 42)).toBase58())),
  ].sort()
}

/**
 * A planner's fee-token list param: `'billing'` (the default) or at most 12 mints (the 2i cap),
 * parsed before any RPC (S9d: onboarding and migration); the planner then applies its program's
 * cap with {@link requireStageFeeTokenCap} before planning any step (review B M1). @internal
 */
export function parseFeeTokenList(
  operation: string,
  param: string,
  value: unknown,
): string[] | 'billing' {
  if (value === undefined || value === 'billing') return 'billing'
  if (!Array.isArray(value))
    throw new CCTParamsInvalidError(operation, param, "must be an array of mints, or 'billing'")
  const list = value.map((t: unknown, i) => parsePublicKey(operation, `${param}[${i}]`, t))
  requireFeeTokenList(operation, list, MAX_POOL_GROUP_FEE_TOKENS_2I)
  return list.map((k) => k.toBase58())
}

/** The fee-token cap of a program stage: 4 before 2i, 12 on 2i (a19). @internal */
export const feeTokenCap = (stage: PoolGroupProgramStage): number =>
  stageAtLeast(stage, '2i') ? MAX_POOL_GROUP_FEE_TOKENS_2I : MAX_POOL_GROUP_FEE_TOKENS

/**
 * A planner's fee-token list against its program's cap (4 on 2h, 12 on 2i), up front: a planner
 * must not plan earlier steps a later fee-token step would refuse (review B M1).
 * @throws {@link CCTParamsInvalidError} if the list is longer than the program lists
 * @internal
 */
export function requireStageFeeTokenCap(
  operation: string,
  param: string,
  stage: PoolGroupProgramStage,
  feeTokens: readonly string[] | 'billing',
): void {
  const max = feeTokenCap(stage)
  if (feeTokens !== 'billing' && feeTokens.length > max)
    throw new CCTParamsInvalidError(
      operation,
      param,
      `lists ${feeTokens.length} fee tokens; this ${stage} program lists at most ${max} (TooManyGroupFeeTokens; a 2i program lists 12)`,
    )
}

/**
 * The router the pool program's `PoolConfig` names (the default of `'billing'`); `undefined` when
 * there is no `PoolConfig` or it names none (the default key). A failed read throws: the caller
 * decides whether that is an error or informational (S9e review m2: a failed read is never "no
 * router").
 * @throws the RPC's error, or a decode error for an account that is not a `PoolConfig`
 * @internal
 */
export async function poolProgramRouter(
  chain: SolanaChain,
  program: PublicKey,
): Promise<PublicKey | undefined> {
  const address = deriveTokenPoolGlobalConfigPda(program)
  const info = await getAccountInfoFresh(chain.connection, address)
  const router = info ? decodeOwned('poolConfig', info, address, program).router : undefined
  return router && !router.equals(PublicKey.default) ? router : undefined
}

// ─── set_group_fee_tokens ────────────────────────────────────────────────────────────────────

type ParsedFeeTokens = ParsedGroupWrite & {
  /** The list, or `'billing'` (the router's enabled billing tokens). */
  feeTokens: PublicKey[] | 'billing'
  router?: PublicKey
}

/**
 * The pre-flight of a fee-token list (`set_group_fee_tokens`): at most `max` (4 on 2h, 12 on 2i a14:
 * `TooManyGroupFeeTokens`),
 * no default key (`InvalidFeeToken`), each once (`InvalidInputs`). Pure.
 * @throws {@link CCTParamsInvalidError} (param `feeTokens`) otherwise
 * @internal
 */
export function requireFeeTokenList(
  operation: string,
  list: readonly PublicKey[],
  max: number,
): void {
  if (list.length > max)
    throw new CCTParamsInvalidError(
      operation,
      'feeTokens',
      `lists ${list.length} tokens (${list.map((k) => k.toBase58()).join(', ')}); a group lists at most ${max} (TooManyGroupFeeTokens${max < MAX_POOL_GROUP_FEE_TOKENS_2I ? '; a 2i program lists 12' : ''}): pass an explicit list of the ones to sweep`,
    )
  list.forEach((k, i) => {
    if (k.equals(PublicKey.default))
      throw new CCTParamsInvalidError(
        operation,
        `feeTokens[${i}]`,
        'is the default key (InvalidFeeToken)',
      )
    if (list.slice(0, i).some((o) => o.equals(k)))
      throw new CCTParamsInvalidError(
        operation,
        `feeTokens[${i}]`,
        `${k.toBase58()} is listed twice (InvalidInputs)`,
      )
  })
}

/**
 * Lists the fee tokens a leaving member's vault is swept in (G6): `FEE_COLLECTOR_ROLE` only. The
 * registry is created at version 2 when missing, or resized from version 1; the list is replaced
 * whole.
 */
export class SetPoolGroupFeeTokens extends PoolGroupWriteOperation<
  SetPoolGroupFeeTokensParams,
  ParsedFeeTokens,
  SetPoolGroupFeeTokensResult
> {
  readonly name = 'setPoolGroupFeeTokens'

  /** @throws {@link CCTParamsInvalidError} if a param is invalid (the list's bounds before any RPC) */
  protected override prepare(
    params: SolanaGenerateParams<SetPoolGroupFeeTokensParams>,
  ): ParsedFeeTokens {
    const raw: unknown = params.feeTokens
    let feeTokens: ParsedFeeTokens['feeTokens']
    if (raw === 'billing') feeTokens = 'billing'
    else if (Array.isArray(raw)) {
      feeTokens = raw.map((t: unknown, i) => parsePublicKey(this.name, `feeTokens[${i}]`, t))
      // the 2i bound at parse time; the plan applies the program's (B M1)
      requireFeeTokenList(this.name, feeTokens, MAX_POOL_GROUP_FEE_TOKENS_2I)
    } else
      throw new CCTParamsInvalidError(
        this.name,
        'feeTokens',
        "must be an array of mints, or 'billing'",
      )
    return {
      ...parseGroupWrite(this.name, params),
      feeTokens,
      ...(params.router !== undefined && {
        router: parsePublicKey(this.name, 'router', params.router),
      }),
    }
  }

  /**
   * `set_group_fee_tokens` with each fee mint as a remaining account, in list order.
   * @throws {@link CCTParamsInvalidError} if `authority` does not hold `FEE_COLLECTOR_ROLE`, the
   *   group is not at version 3, the list is out of bounds, or a mint is not a safe fee token
   *   (`InvalidFeeToken`, naming the extension)
   */
  protected async plan(
    chain: SolanaChain,
    parsed: StagedPoolGroupWrite<ParsedFeeTokens>,
  ): Promise<PoolGroupWritePlan<SetPoolGroupFeeTokensResult>> {
    const { ref, authority } = parsed
    const registryAddress = poolGroupPdas.groupRegistry(ref.program, ref.group)
    const {
      group,
      extras: [registryRead],
    } = await readPoolGroup(this.name, chain, ref, [registryAddress])
    // lamports sent to the PDA are no registry: the program creates it over them
    const registryInfo = existingRegistry(registryRead, ref.program)
    if (!isParityGroup(group))
      throw new CCTParamsInvalidError(
        this.name,
        'poolGroupAddress',
        `the pool group is at version ${group.version} (GroupNotMigrated): migratePoolGroup first`,
      )
    requireGate(
      this.name,
      group,
      authority,
      { kind: 'role', role: 'FEE_COLLECTOR_ROLE' },
      'set_group_fee_tokens',
    )
    // the router whose enabled billing tokens the default lists and the coverage warning reads
    // a failed read refuses 'billing' with the RPC's error; an explicit list only loses the warning
    const router =
      parsed.router ??
      (await poolProgramRouter(chain, ref.program).catch((err: unknown) => {
        if (parsed.feeTokens === 'billing') throw err
        return undefined
      }))
    let billing: string[] | undefined
    if (router)
      billing = await enabledBillingTokens(chain, router).catch((err: unknown) => {
        if (parsed.feeTokens === 'billing') throw err
        return undefined
      })
    // 2i a14: a version-3 registry lists 12 (the authority pays the growth); 2h: 4
    const maxTokens = feeTokenCap(parsed.programStage)
    let list: PublicKey[]
    if (parsed.feeTokens === 'billing') {
      if (!billing)
        throw new CCTParamsInvalidError(
          this.name,
          'router',
          router
            ? "'billing' lists the enabled billing tokens of the pool program's router, which cannot be read: pass router, or an explicit list"
            : "'billing' lists the enabled billing tokens of the pool program's router, and its PoolConfig names none: pass router, or an explicit list",
        )
      list = billing.map((t) => new PublicKey(t))
      if (list.length > maxTokens)
        throw new CCTParamsInvalidError(
          this.name,
          'feeTokens',
          `the router enables ${list.length} billing tokens (${billing.join(', ')}); a group lists at most ${maxTokens} (TooManyGroupFeeTokens): pass an explicit list of the ones to sweep`,
        )
      requireFeeTokenList(this.name, list, maxTokens)
    } else {
      list = parsed.feeTokens
      requireFeeTokenList(this.name, list, maxTokens)
    }
    const mintInfos = list.length ? await getMultipleAccountsInfoPaged(chain.connection, list) : []
    list.forEach((mint, i) => {
      const why = feeTokenRefusal(mintInfos[i])
      if (why)
        throw new CCTParamsInvalidError(
          this.name,
          `feeTokens[${i}]`,
          `${mint.toBase58()} ${why} (InvalidFeeToken): list an initialized SPL Token mint, or a Token-2022 mint without TransferHook, Pausable, NonTransferable, DefaultAccountState, PermanentDelegate or MintCloseAuthority`,
        )
    })
    const registry = registryInfo
      ? decodePoolGroupRegistry(
          decodeOwnedData(registryInfo, registryAddress, ref.program),
          registryAddress.toBase58(),
        )
      : null
    const previous = registry?.feeTokens ?? []
    const next = list.map((k) => k.toBase58())
    const change: SetPoolGroupFeeTokensResult['registry'] = !registry
      ? 'created'
      : registry.version === 1
        ? 'resized'
        : 'replaced'
    // the raw read: a lamport-only account at the PDA keeps its lamports (S9b review m6)
    const rent = await registryRent(
      chain,
      registryRead,
      list.length > MAX_POOL_GROUP_FEE_TOKENS ? GROUP_REGISTRY_V3_LEN : GROUP_REGISTRY_V2_LEN,
    )
    const findings: MultiTokenPoolLaneFinding[] = [
      ...(billing
        ? billing
            .filter((t) => !next.includes(t))
            .map((t): MultiTokenPoolLaneFinding => ({
              check: 'FEE_TOKEN_UNLISTED',
              severity: 'warning',
              tokenAddress: '',
              remoteChainSelector: 0n,
              reason: `the router's billing token ${t} is not listed: a leaving member's fees in it are not swept to the group (the FEE_COLLECTOR withdraws them first with withdrawPoolGroupMemberFeeTokens)${stageAtLeast(parsed.programStage, '2i-g') ? "; nor are they claimed for it (2i-g D-R): list every billing token ('billing') so a leave's residue stays owed to the group" : ''}`,
            }))
        : []),
    ]
    // the members a changed token concerns, and every member a listed token's vault may be
    // missing for: listed once (getProgramAccounts)
    const added = next.filter((t) => !previous.includes(t))
    const changed = [...added, ...previous.filter((t) => !next.includes(t))]
    let members: PublicKey[] | undefined
    if (changed.length || list.length)
      try {
        members = (await listPoolGroupMembers(this.name, chain, ref.program, ref.group)).map(
          ({ member }) => new PublicKey(member.mint),
        )
      } catch (err) {
        // a finding, not a gate: an RPC without getProgramAccounts skips it, said once (review m2)
        findings.push({
          check: 'FEE_LIST_MOVES_BALANCE',
          severity: 'warning',
          tokenAddress: '',
          remoteChainSelector: 0n,
          reason: `the members could not be listed (${err instanceof Error ? err.message : String(err)}): the fee vault balances the change moves were not checked, and no member's missing vault for a listed token was created (a join creates only the joining member's); check the balances, and rerun setPoolGroupFeeTokens with the same list on an RPC that serves getProgramAccounts before sends pay in the listed tokens`,
        })
      }
    if (members?.length && changed.length)
      findings.push(...(await this.vaultFindings(chain, ref, members, added, changed)))
    // 2i-g D-drop (round 1b): a listed token with a freeze authority can turn a former group's owed
    // fees into a loss at a member's next join; loudly when the authority is an insider
    if (stageAtLeast(parsed.programStage, '2i-g') && list.length) {
      const skippedCheck = (reason: string): MultiTokenPoolLaneFinding => ({
        check: 'FEE_TOKEN_FREEZE_AUTHORITY',
        severity: 'warning',
        tokenAddress: '',
        remoteChainSelector: 0n,
        reason,
      })
      const insiders = new Map<string, string>([[group.owner.toBase58(), 'the group owner']])
      // review 65 m2: every holder, grants included (the signer's alone otherwise)
      let roles = decodeRoleTable(group)
      try {
        roles = decodeRoleTable(
          await withAllRoleGrants(this.name, chain, ref.program, ref.group, { ...group }),
        )
      } catch (err) {
        findings.push(
          skippedCheck(
            `the pool group's role grants could not be listed (${err instanceof Error ? err.message : String(err)}): a fee token's freeze authority was compared with the inline role holders only`,
          ),
        )
      }
      for (const [role, holders] of Object.entries(roles))
        for (const h of holders) if (!insiders.has(h)) insiders.set(h, `a ${role} holder`)
      // per member, so one unreadable State does not drop the others (review 65 m2)
      for (const m of members ?? [])
        try {
          const [pool] = await readPoolStates(this.name, chain, ref.program, [m])
          const o = pool!.state.owner.toBase58()
          if (!insiders.has(o)) insiders.set(o, `the pool owner of member ${m.toBase58()}`)
        } catch (err) {
          findings.push(
            skippedCheck(
              `the pool State of member ${m.toBase58()} could not be read (${err instanceof Error ? err.message : String(err)}): its pool owner was not compared with the listed tokens' freeze authorities`,
            ),
          )
        }
      findings.push(...freezeAuthorityFindings(list, mintInfos, insiders))
    }
    // decision 40-2, review R3-3: every listed token's vault for every member lacking it (a send
    // paying in it fails while it is missing), not only the newly listed ones: a creation that
    // did not land, or a member that joined before the back-fill, is created by a rerun with the
    // same list; idempotent (existing vaults skipped), after the list
    const created = members?.length
      ? await missingListedFeeVaults(
          chain,
          ref.program,
          parsed.payer,
          members,
          list.map((mint, i) => ({ mint, info: mintInfos[i] })),
        )
      : new Map<string, TransactionInstruction[]>()
    const vaultItems: PoolGroupPackItem[] = [...created].flatMap(([mint, ixs]) =>
      ixs.map((ix) => ({
        tokenAddresses: [mint],
        instructions: [ix],
        cpis: ATA_CREATION_CPIS,
        createdPdas: [ix.keys[1]!.pubkey],
        signerRoles: { [parsed.payer.toBase58()]: 'payer' as const },
      })),
    )
    const vaultsCreated = [...created].flatMap(([mint, ixs]) =>
      ixs.map((ix) => ({
        tokenAddress: mint,
        feeTokenMint: ix.keys[3]!.pubkey.toBase58(),
        vault: ix.keys[1]!.pubkey.toBase58(),
      })),
    )
    // review R3-3: the rent `payer` puts into the vaults it creates
    // a pre-funded vault address needs only the rest of its rent (note 45)
    const vaultInfos = vaultsCreated.length
      ? await getMultipleAccountsInfoPaged(
          chain.connection,
          vaultsCreated.map((v) => new PublicKey(v.vault)),
        )
      : []
    let vaultRent = 0
    for (const [k, v] of vaultsCreated.entries()) {
      const i = next.indexOf(v.feeTokenMint)
      const rent = await vaultsRent(chain, [{ mint: list[i]!, info: mintInfos[i]! }])
      vaultRent += Math.max(0, rent - (vaultInfos[k]?.lamports ?? 0))
    }
    const ix = await createPoolGroupProgram(chain, ref.program, parsed.payer)
      .methods.setGroupFeeTokens(list)
      .accountsStrict({
        group: ref.group,
        groupRegistry: registryAddress,
        authority,
        systemProgram: SystemProgram.programId,
        ...eventAccounts(ref.program),
      })
      .remainingAccounts(list.map((k) => meta(k, false)))
      .instruction()
    return {
      group: ref.group,
      items: [
        {
          tokenAddresses: [],
          instructions: [ix],
          signerRoles: { [authority.toBase58()]: 'pool-group-role' },
          ...(!registryInfo && { createdPdas: [registryAddress] }),
        },
        ...vaultItems,
      ],
      judge: null,
      findings,
      expected: {
        'group.version': group.version,
        'group.roles.FEE_COLLECTOR_ROLE': decodeRoleTable(group).FEE_COLLECTOR_ROLE,
        'registry.feeTokens': previous,
      },
      expectedEvents: ['GroupFeeTokensSet'],
      extra: {
        registry: change,
        rentLamports: rent + vaultRent,
        vaultRentLamports: vaultRent,
        previousFeeTokens: previous,
        feeTokens: next,
        vaultsCreated,
      },
      outcomes: (events) => feeTokensOutcome(events, ref.group),
    }
  }

  /**
   * Per current member and changed token, the vault balance the change moves at its leave (Minor
   * 4): an added token's whole balance goes to the group (pre-join earnings included); a removed
   * token's stays the owner's.
   */
  private async vaultFindings(
    chain: SolanaChain,
    ref: ParsedPoolGroupRef,
    members: readonly PublicKey[],
    added: readonly string[],
    changed: readonly string[],
  ): Promise<MultiTokenPoolLaneFinding[]> {
    if (!members.length) return []
    const mintInfos = await getMultipleAccountsInfoPaged(
      chain.connection,
      changed.map((t) => new PublicKey(t)),
    )
    const owners = new Map(changed.map((t, i) => [t, mintInfos[i]?.owner]))
    const pairs = vaultFindingPairs(
      ref.program,
      members.map((m) => m.toBase58()),
      changed,
      owners,
    )
    const infos = await getMultipleAccountsInfoPaged(
      chain.connection,
      pairs.map((p) => p.vault),
    )
    return pairs.flatMap((p, i) => {
      const amount = tokenAccountAmount(infos[i])
      if (!amount) return []
      return [
        {
          check: 'FEE_LIST_MOVES_BALANCE' as const,
          severity: 'warning' as const,
          tokenAddress: p.mint,
          remoteChainSelector: 0n,
          reason: added.includes(p.token)
            ? `the member ${p.mint} holds ${amount} of ${p.token} in its fee vault: once listed, the whole balance (earnings before the listing included) goes to the group fee recipient at its leave; its token owner may withdraw it first while it is a member only through the FEE_COLLECTOR`
            : `the member ${p.mint} holds ${amount} of ${p.token} in its fee vault: once unlisted, it is no longer swept at its leave and becomes the token owner's (the FEE_COLLECTOR withdraws it first with withdrawPoolGroupMemberFeeTokens to keep it)`,
        },
      ]
    })
  }

  /** The list a proposal sets. */
  protected fromInstructions(
    ref: ParsedPoolGroupRef,
    instructions: readonly TransactionInstruction[],
    guardOptions: PoolGroupGuardOptions,
  ): ParsedFeeTokens {
    const [one] = decodeOne(this.name, instructions, ['setGroupFeeTokens'])
    const raw = field(one!.data, 'feeTokens')
    return {
      ...proposalBase(ref, one!.ix.keys[2]!.pubkey, guardOptions),
      feeTokens: (Array.isArray(raw) ? raw : []).filter(
        (k): k is PublicKey => k instanceof PublicKey,
      ),
    }
  }
}

/**
 * 2i-g round 1b: per listed fee token with a freeze authority, a warning that a frozen vault entry
 * of it is dropped at a member's next join (its owed fees become a loss to the group, a leak to
 * whoever thaws it); an insistent one, recommending not to list it, when the authority is an
 * insider (`insiders`: the group owner, role holders, members' pool owners). Pure.
 * @internal
 */
export function freezeAuthorityFindings(
  list: readonly PublicKey[],
  mintInfos: readonly (AccountInfo<Buffer> | null | undefined)[],
  insiders: ReadonlyMap<string, string>,
): MultiTokenPoolLaneFinding[] {
  return list.flatMap((mint, i) => {
    const authority = mintFreezeAuthority(mintInfos[i]?.data)
    if (!authority) return []
    const who = insiders.get(authority)
    return [
      {
        check: 'FEE_TOKEN_FREEZE_AUTHORITY' as const,
        severity: 'warning' as const,
        tokenAddress: '',
        remoteChainSelector: 0n,
        reason: who
          ? `DO NOT LIST ${mint.toBase58()}: its freeze authority ${authority} is ${who}. A frozen vault entry of a listed token is dropped at a member's next join (2i-g D-drop), so that key can turn the group's owed fees in it into a loss (and take them after a thaw). A group should not list fee tokens its members or role holders issue`
          : `${mint.toBase58()} has a freeze authority (${authority}): a frozen vault entry of it is dropped at a member's next join (2i-g D-drop), so whoever holds that authority can turn the group's owed fees in it into a loss; the authority can change after listing, so re-check it periodically`,
      },
    ]
  })
}

/**
 * The rent `set_group_fee_tokens` pays: a new 211-byte registry (467 on 2i above 4 tokens), or the top-up; the
 * lamports already at the PDA (a lamport-only account, or the old registry) count (review m6).
 * @internal
 */
export async function registryRent(
  chain: Pick<SolanaChain, 'connection'>,
  info: AccountInfo<Buffer> | null | undefined,
  len: number = GROUP_REGISTRY_V2_LEN,
): Promise<number> {
  if (info && info.data.length >= len) return 0
  const need = await chain.connection.getMinimumBalanceForRentExemption(len)
  if (!info) return need
  return Math.max(0, need - info.lamports)
}

/** The landed list, from `GroupFeeTokensSet` (S9 §2.11). */
function feeTokensOutcome(
  events: readonly PoolGroupEvent[],
  group: PublicKey,
): { extra?: Partial<SetPoolGroupFeeTokensResult> } {
  const set = events.find(
    (e): e is Extract<PoolGroupEvent, { name: 'GroupFeeTokensSet' }> =>
      e.name === 'GroupFeeTokensSet' && e.data.group.equals(group),
  )
  return set ? { extra: { feeTokens: set.data.feeTokens.map((k) => k.toBase58()) } } : {}
}

/** The fee-token op, by name: the snapshot check runs its re-check. @internal */
export const POOL_GROUP_FEE_TOKEN_OPERATIONS = {
  setPoolGroupFeeTokens: new SetPoolGroupFeeTokens(),
} as const
