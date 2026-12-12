/**
 * The 2i-g fee claim of a former group (NM1), as the program keeps and reads it: the `FeeClaim`
 * bytes in the `[FEE_VAULT, mint]` PDA, the reads that clip it to the vault balance, the
 * withdrawal rule, the drain step and the join's classification of every owed entry. Pure: no RPC
 * (the reads are in `operations/fee-claims.ts`). Program of record: chainlink-ccip-solana
 * `f227fc7`, `burnmint-token-pool/src/instructions/groups/fee_claim.rs` (`fc:` below).
 *
 * @packageDocumentation
 */

import { Buffer } from 'buffer'

import { PublicKey } from '@solana/web3.js'

import { CCTDataDecodeError } from '../../errors.ts'
import type { PoolGroupEvent } from './events.ts'

/** `sha256("account:FeeClaim")[..8]` (`fc:32`, `FEE_CLAIM_DISCRIMINATOR`). @internal */
export const FEE_CLAIM_DISCRIMINATOR = Buffer.from([185, 104, 68, 76, 165, 58, 10, 171])
/** `FEE_CLAIM_V1`. @internal */
export const FEE_CLAIM_V1 = 1
/** Discriminator, version, bump, mint, group, rent payer, `left_at`, `entry_count` (`fc:36`). @internal */
export const FEE_CLAIM_HEADER_LEN = 8 + 1 + 1 + 32 + 32 + 32 + 8 + 1
/** `(fee_mint, owed)` (`fc:38`). @internal */
export const FEE_CLAIM_ENTRY_LEN = 40
/** A leave claims the mint and at most 12 listed tokens (`MAX_FEE_CLAIM_ENTRIES`). @internal */
export const MAX_FEE_CLAIM_ENTRIES = 13
/** A merge or replace (rollback era only) unions two claims (`MAX_FEE_CLAIM_ENTRIES_MERGED`). @internal */
export const MAX_FEE_CLAIM_ENTRIES_MERGED = 2 * MAX_FEE_CLAIM_ENTRIES
/**
 * The compute a leave adds per member whose sweep leaves a residue (the claim's creation and
 * write, `record_claim`): about 12.4k CU (implementation 61 §5, the MEASURE lines). @internal
 */
export const FEE_CLAIM_RECORD_CU = 12_400

const MINT_AT = 10
const GROUP_AT = 42
const RENT_PAYER_AT = 74
const LEFT_AT_AT = 106
const COUNT_AT = 114

/** The account length of a claim with `entries` entries (`fee_claim_len`). @internal */
export const feeClaimLen = (entries: number): number =>
  FEE_CLAIM_HEADER_LEN + FEE_CLAIM_ENTRY_LEN * entries

/** One owed fee token of a {@link PoolGroupFeeClaim}. */
export type PoolGroupFeeClaimEntry = {
  /** The fee mint. */
  feeTokenMint: string
  /** What the former group is still owed in it (never trusted beyond the vault's balance). */
  owed: bigint
}

/** A decoded `FeeClaim` (2i-g): fees a leave left in the mint's vaults, owed to the group it left. */
export type PoolGroupFeeClaim = {
  /** The `[FEE_VAULT, mint]` PDA holding it. */
  address: string
  /** The PDA's bump. */
  bump: number
  /** The mint that left. */
  mint: string
  /** The group it left, which the fees are owed to. */
  poolGroupAddress: string
  /** Receives the claim's rent when it closes. */
  rentPayer: string
  /** When the leave recorded it (unix seconds). */
  leftAt: bigint
  /** The owed entries, in claim order (a drain takes them in this order). */
  entries: PoolGroupFeeClaimEntry[]
}

/**
 * `FeeClaim::decode` (`fc:65-102`): the bytes of a program-owned `[FEE_VAULT, mint]` PDA.
 * @throws {@link CCTDataDecodeError} as the program's `FeeClaimInvalid` (wrong discriminator,
 *   version, count or length)
 * @internal
 */
export function decodeFeeClaim(data: Buffer, address: string): PoolGroupFeeClaim {
  const fail = (reason: string) =>
    new CCTDataDecodeError(address, { context: { reason: `${reason} (FeeClaimInvalid)` } })
  if (
    data.length < FEE_CLAIM_HEADER_LEN ||
    !data.subarray(0, 8).equals(FEE_CLAIM_DISCRIMINATOR) ||
    data[8] !== FEE_CLAIM_V1
  )
    throw fail('not a version-1 FeeClaim')
  const count = data[COUNT_AT]!
  if (count > MAX_FEE_CLAIM_ENTRIES_MERGED || data.length < feeClaimLen(count))
    throw fail(`claims ${count} entries in ${data.length} bytes`)
  const key = (at: number) => new PublicKey(data.subarray(at, at + 32)).toBase58()
  const entries: PoolGroupFeeClaimEntry[] = []
  for (let i = 0; i < count; i++) {
    const at = FEE_CLAIM_HEADER_LEN + FEE_CLAIM_ENTRY_LEN * i
    entries.push({ feeTokenMint: key(at), owed: data.readBigUInt64LE(at + 32) })
  }
  return {
    address,
    bump: data[9]!,
    mint: key(MINT_AT),
    poolGroupAddress: key(GROUP_AT),
    rentPayer: key(RENT_PAYER_AT),
    leftAt: data.readBigInt64LE(LEFT_AT_AT),
    entries,
  }
}

/**
 * `FeeClaim::encode` (`fc:105-125`), for tests and fixtures: the bytes the program writes.
 * @internal
 */
export function encodeFeeClaim(claim: Omit<PoolGroupFeeClaim, 'address'>): Buffer {
  const data = Buffer.alloc(feeClaimLen(claim.entries.length))
  FEE_CLAIM_DISCRIMINATOR.copy(data, 0)
  data[8] = FEE_CLAIM_V1
  data[9] = claim.bump
  new PublicKey(claim.mint).toBuffer().copy(data, MINT_AT)
  new PublicKey(claim.poolGroupAddress).toBuffer().copy(data, GROUP_AT)
  new PublicKey(claim.rentPayer).toBuffer().copy(data, RENT_PAYER_AT)
  data.writeBigInt64LE(claim.leftAt, LEFT_AT_AT)
  data[COUNT_AT] = claim.entries.length
  claim.entries.forEach((e, i) => {
    const at = FEE_CLAIM_HEADER_LEN + FEE_CLAIM_ENTRY_LEN * i
    new PublicKey(e.feeTokenMint).toBuffer().copy(data, at)
    data.writeBigUInt64LE(e.owed, at + 32)
  })
  return data
}

/** `owed` of `feeMint` in `claim` (0 without an entry, `FeeClaim::owed`). @internal */
export const owedOf = (claim: PoolGroupFeeClaim | null | undefined, feeMint: string): bigint =>
  claim?.entries.find((e) => e.feeTokenMint === feeMint)?.owed ?? 0n

/** `held = min(owed, balance)` (`fc:146`, I1: every read clips). @internal */
export const heldAmount = (owed: bigint, balance: bigint): bigint =>
  owed < balance ? owed : balance

/** The free part of a vault balance: `balance - held`, never negative (`free_amount`). @internal */
export const freeAmount = (balance: bigint, held: bigint): bigint =>
  balance > held ? balance - held : 0n

/** Why {@link withdrawableAmount} refuses, by the program's error name. @internal */
export type FeeWithdrawalRefusal =
  | 'NoFeesToWithdraw'
  | 'InvalidFeeWithdrawAmount'
  | 'InsufficientFeesToWithdraw'
  | 'FeeClaimPending'

/**
 * `withdrawable` (`fc:157-180`, R1/R11): what a withdrawal of `requested` (`undefined`: all that is
 * free) takes from a vault of `balance` of which `held` is owed, or why the program refuses it (the
 * pre-2i-g names first, in the program's order).
 * @internal
 */
export function withdrawableAmount(
  balance: bigint,
  held: bigint,
  requested?: bigint,
): { amount: bigint } | { refused: FeeWithdrawalRefusal; free: bigint } {
  const free = freeAmount(balance, held)
  if (balance <= 0n) return { refused: 'NoFeesToWithdraw', free }
  if (requested === undefined)
    return free > 0n ? { amount: free } : { refused: 'FeeClaimPending', free }
  if (requested <= 0n) return { refused: 'InvalidFeeWithdrawAmount', free }
  if (requested > balance) return { refused: 'InsufficientFeesToWithdraw', free }
  if (requested > free) return { refused: 'FeeClaimPending', free }
  return { amount: requested }
}

/**
 * `drain_step` (`fc:233-240`, R13): what a drain does with one entry, `(moved, owedLeft)`: it moves
 * `held` unless the source is gated, and writes the clip back.
 * @internal
 */
export function drainStep(
  owed: bigint,
  balance: bigint,
  sourceGated: boolean,
): { moved: bigint; owedLeft: bigint } {
  const held = heldAmount(owed, balance)
  return sourceGated ? { moved: 0n, owedLeft: held } : { moved: held, owedLeft: 0n }
}

/** A claimed vault token account as a join sees it: shown or not, and if shown `(frozen, balance)`. */
export type JoinVaultState = { frozen: boolean; balance: bigint } | null

/** How a join treats one owed entry of a claim ({@link planJoinClaim}). */
export type JoinClaimEntryFate =
  /** Same group, the mint or a token listed now: the fold keeps it (the collector takes it). */
  | 'kept'
  /** A frozen vault (never the mint's own entry), or an escrow-frozen drop: closed unpaid. */
  | 'dropped'
  /** An empty vault: nothing to drain. */
  | 'empty'
  /** Anything else, or a vault not shown: the join fails `FeeClaimOpen`. */
  | 'blocks'

/** One owed entry and its fate at a join. */
export type JoinClaimEntry = PoolGroupFeeClaimEntry & {
  fate: JoinClaimEntryFate
  /** For `'dropped'`: the vault is frozen, or the claim group's escrow and recipient are. */
  dropReason?: 'vaultFrozen' | 'escrowFrozen'
  /** The vault as shown (`null`: not shown). */
  vault: JoinVaultState
}

/**
 * `plan_join_claim` (`fc:297-335`, fix rounds 1, 1b, 2 and 3), entry by entry over the owed
 * entries (an entry owed 0 is skipped, as the program skips it): kept on a same-group fold when
 * the mint or listed now; else a non-mint entry with an unfrozen, funded vault whose escrow is
 * frozen while the recipient is gated is dropped; else its vault decides: frozen (never the mint's
 * own entry) dropped, empty nothing, anything else or not shown blocks. Pure.
 * @param claim - The claim in the mint's vault PDA.
 * @param sameGroup - The join's group is the claim's (a fold).
 * @param kept - Whether a fee mint is kept on a fold (the mint, or listed by the group now).
 * @param vault - The fee mint's vault token account as the join shows it (`null`: not shown).
 * @param escrowFrozen - Whether the claim group's escrow account for the fee mint is shown frozen
 *   and its recipient's account shown gated (the fix-round-3 condition).
 * @returns Every owed entry with its fate; `blocks` and `dropped` are the program's answer.
 * @internal
 */
export function planJoinClaim(
  claim: Pick<PoolGroupFeeClaim, 'mint' | 'entries'>,
  sameGroup: boolean,
  kept: (feeMint: string) => boolean,
  vault: (feeMint: string) => JoinVaultState,
  escrowFrozen: (feeMint: string) => boolean,
): { entries: JoinClaimEntry[]; blocks: boolean; dropped: PoolGroupFeeClaimEntry[] } {
  const entries: JoinClaimEntry[] = []
  for (const entry of claim.entries.filter((e) => e.owed > 0n)) {
    const v = sameGroup && kept(entry.feeTokenMint) ? null : vault(entry.feeTokenMint)
    if (sameGroup && kept(entry.feeTokenMint)) {
      entries.push({ ...entry, fate: 'kept', vault: v })
      continue
    }
    const notMint = entry.feeTokenMint !== claim.mint
    if (notMint && v && !v.frozen && v.balance > 0n && escrowFrozen(entry.feeTokenMint)) {
      entries.push({ ...entry, fate: 'dropped', dropReason: 'escrowFrozen', vault: v })
      continue
    }
    if (v?.frozen && notMint)
      entries.push({ ...entry, fate: 'dropped', dropReason: 'vaultFrozen', vault: v })
    else if (v && v.balance === 0n) entries.push({ ...entry, fate: 'empty', vault: v })
    else entries.push({ ...entry, fate: 'blocks', vault: v })
  }
  return {
    entries,
    blocks: entries.some((e) => e.fate === 'blocks'),
    dropped: entries
      .filter((e) => e.fate === 'dropped')
      .map(({ feeTokenMint, owed }) => ({ feeTokenMint, owed })),
  }
}

// ─── events ──────────────────────────────────────────────────────────────────────────────────

/** `FeeClaimReleaseKind` (Borsh order: Drained 0, Collector 1, Folded 2, Replaced 3, Abandoned 4). */
export type PoolGroupFeeClaimReleaseKind =
  | 'drained'
  | 'collector'
  | 'folded'
  | 'replaced'
  | 'abandoned'

/** Which side stopped a `MemberFeesUnswept` entry: its vault or mint (source), or the destination. */
export type PoolGroupFeeUnsweptSide = 'source' | 'destination'

/**
 * The side a `FeeUnsweptReason` names (2i-g recheck R2: a drain emits destination reasons too):
 * `VaultFrozen`, `MintPaused`, `MintTransferHook` are the source; `RecipientFrozen` and
 * `RecipientRequiresMemo` the destination (an escrow account born frozen included). Pure.
 * @internal
 */
export const unsweptSide = (reason: string): PoolGroupFeeUnsweptSide =>
  reason === 'RecipientFrozen' || reason === 'RecipientRequiresMemo' ? 'destination' : 'source'

/** An IDL enum value (`{ vaultFrozen: {} }`) as its variant name (`VaultFrozen`). */
const variantName = (v: object): string => {
  const k = Object.keys(v)[0] ?? 'unknown'
  return k.charAt(0).toUpperCase() + k.slice(1)
}

/** One 2i-g fee event, read for a caller (see {@link readPoolGroupFeeClaimEvents}). */
export type PoolGroupFeeClaimEvent =
  | {
      kind: 'recorded'
      group: string
      mint: string
      leftAt: bigint
      entries: PoolGroupFeeClaimEntry[]
    }
  | {
      kind: 'swept'
      group: string
      mint: string
      feeTokenMint: string
      amount: bigint
      recipient: string
      toEscrow: boolean
      owedLeft: bigint
    }
  | {
      kind: 'released'
      release: PoolGroupFeeClaimReleaseKind
      group: string
      mint: string
      entries: PoolGroupFeeClaimEntry[]
      /**
       * An `Abandoned` that a `Folded` of the same claim follows in the transaction: the entries a
       * same-group fold dropped (review B RB-5), not a whole claim closed.
       */
      foldDrop?: true
    }
  | {
      /** An entry the leave, or (2i-g) a drain, left owed: its `side` stopped it. */
      kind: 'unswept'
      group: string
      mint: string
      feeTokenMint: string
      amount: bigint
      reason: string
      side: PoolGroupFeeUnsweptSide
    }
  | {
      /** `MemberFeesWithdrawn` with the default mint: a withdrawal from the group fee escrow (R14a). */
      kind: 'escrowWithdrawn'
      group: string
      feeTokenMint: string
      amount: bigint
      recipient: string
      feeCollector: string
    }

const entriesOf = (xs: readonly { feeMint: PublicKey; owed: { toString(): string } }[]) =>
  xs.map((e) => ({ feeTokenMint: e.feeMint.toBase58(), owed: BigInt(e.owed.toString()) }))

/**
 * The 2i-g fee events of a transaction, read: `FeeClaimRecorded`, `FeeClaimSwept`,
 * `FeeClaimReleased` (its kind, and an `Abandoned` paired with a later `Folded` of the same claim
 * marked `foldDrop`), `MemberFeesUnswept` (with its side) and the escrow withdrawals
 * (`MemberFeesWithdrawn` with the default mint). Other events are left out. Pure.
 * @param events - The decoded events (`decodePoolGroupEvents`), in log order.
 * @returns The fee events, in log order.
 */
export function readPoolGroupFeeClaimEvents(
  events: readonly PoolGroupEvent[],
): PoolGroupFeeClaimEvent[] {
  const out: PoolGroupFeeClaimEvent[] = []
  for (const [i, e] of events.entries()) {
    switch (e.name) {
      case 'FeeClaimRecorded':
        out.push({
          kind: 'recorded',
          group: e.data.group.toBase58(),
          mint: e.data.mint.toBase58(),
          leftAt: BigInt(e.data.leftAt.toString()),
          entries: entriesOf(e.data.entries),
        })
        break
      case 'FeeClaimSwept':
        out.push({
          kind: 'swept',
          group: e.data.group.toBase58(),
          mint: e.data.mint.toBase58(),
          feeTokenMint: e.data.feeTokenMint.toBase58(),
          amount: BigInt(e.data.amount.toString()),
          recipient: e.data.recipient.toBase58(),
          toEscrow: e.data.toEscrow,
          owedLeft: BigInt(e.data.owedLeft.toString()),
        })
        break
      case 'FeeClaimReleased': {
        const release = variantName(e.data.kind).toLowerCase() as PoolGroupFeeClaimReleaseKind
        const group = e.data.group.toBase58()
        const mint = e.data.mint.toBase58()
        const foldDrop =
          release === 'abandoned' &&
          events
            .slice(i + 1)
            .some(
              (f) =>
                f.name === 'FeeClaimReleased' &&
                'folded' in f.data.kind &&
                f.data.group.toBase58() === group &&
                f.data.mint.toBase58() === mint,
            )
        out.push({
          kind: 'released',
          release,
          group,
          mint,
          entries: entriesOf(e.data.entries),
          ...(foldDrop && { foldDrop: true as const }),
        })
        break
      }
      case 'MemberFeesUnswept': {
        const reason = variantName(e.data.reason)
        out.push({
          kind: 'unswept',
          group: e.data.group.toBase58(),
          mint: e.data.mint.toBase58(),
          feeTokenMint: e.data.feeTokenMint.toBase58(),
          amount: BigInt(e.data.amount.toString()),
          reason,
          side: unsweptSide(reason),
        })
        break
      }
      case 'MemberFeesWithdrawn':
        if (e.data.mint.equals(PublicKey.default))
          out.push({
            kind: 'escrowWithdrawn',
            group: e.data.group.toBase58(),
            feeTokenMint: e.data.feeTokenMint.toBase58(),
            amount: BigInt(e.data.amount.toString()),
            recipient: e.data.recipient.toBase58(),
            feeCollector: e.data.feeCollector.toBase58(),
          })
        break
      default:
        break
    }
  }
  return out
}

// ─── mints ───────────────────────────────────────────────────────────────────────────────────

/** `COption<Pubkey>` freeze authority of an SPL / Token-2022 mint: tag at 46, key at 50. */
const FREEZE_AUTHORITY_TAG_AT = 46
const FREEZE_AUTHORITY_AT = 50

/**
 * A mint's freeze authority (`null`: none, or not a mint's length), from its base layout (shared by
 * SPL Token and Token-2022). Pure.
 * @internal
 */
export function mintFreezeAuthority(data: Buffer | null | undefined): string | null {
  if (!data || data.length < FREEZE_AUTHORITY_AT + 32) return null
  if (data.readUInt32LE(FREEZE_AUTHORITY_TAG_AT) !== 1) return null
  return new PublicKey(data.subarray(FREEZE_AUTHORITY_AT, FREEZE_AUTHORITY_AT + 32)).toBase58()
}
