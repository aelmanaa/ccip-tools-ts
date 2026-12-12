/**
 * The 2i-g fee claim (NM1) as the writes and reads see it on chain: the claim in a mint's
 * `[FEE_VAULT, mint]` PDA, its entries against the vault balances, the group fee escrow, the free
 * part a withdrawal may take, the join's plan for a claim (the accounts it must show, what blocks,
 * what is dropped) and the claim a leave records. Program of record: chainlink-ccip-solana
 * `f227fc7` (`fee_claim.rs`, `members.rs` `settle_join_claim` / `record_claim`).
 *
 * @packageDocumentation
 */

import type { Buffer } from 'buffer'

import {
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  getAssociatedTokenAddressSync,
} from '@solana/spl-token'
import { type AccountInfo, type AccountMeta, PublicKey } from '@solana/web3.js'

import type { SolanaChain } from '../../../../solana/index.ts'
import { getAccountInfoFresh, getMultipleAccountsInfoPaged } from '../../../../solana/utils.ts'
import { CCTParamsInvalidError } from '../../../errors.ts'
import type { MultiTokenPoolLaneFinding } from '../../../multi-token-pool.ts'
import { deriveTokenPoolFeeVaultPda } from '../../programs/token-pool.ts'
import { SolanaQuery } from '../../query.ts'
import { parsePublicKey } from '../../validate.ts'
import { poolGroupPdas } from '../accounts.ts'
import {
  type JoinClaimEntry,
  type PoolGroupFeeClaim,
  FEE_CLAIM_RECORD_CU,
  MAX_FEE_CLAIM_ENTRIES_MERGED,
  decodeFeeClaim,
  feeClaimLen,
  freeAmount,
  heldAmount,
  mintFreezeAuthority,
  owedOf,
  planJoinClaim,
  withdrawableAmount,
} from '../fee-claim.ts'
import { type PoolGroupProgramStage, stageAtLeast } from '../program.ts'
import { decodeRoleTable } from '../roles.ts'
import type {
  GetPoolGroupFeeClaimParams,
  GetPoolGroupFeeClaimResult,
} from '../types.ts'
import type { PoolGroupMemberFeeBalance } from '../write-types.ts'
import { decodeOwned, parsePoolGroupProgram } from './common.ts'
import { isTokenProgram, tokenAccountState } from './fee-tokens.ts'
import { meta } from './lanes.ts'
import { tokenAccountAmount } from './members-common.ts'

const TOKEN_ACCOUNT_STATE_AT = 108
const TOKEN_ACCOUNT_FROZEN = 2

/** Whether a token account (owned by a token program) is frozen. */
const frozen = (info: AccountInfo<Buffer> | null | undefined): boolean =>
  !!info &&
  isTokenProgram(info.owner) &&
  info.data.length > TOKEN_ACCOUNT_STATE_AT &&
  info.data[TOKEN_ACCOUNT_STATE_AT] === TOKEN_ACCOUNT_FROZEN

/**
 * The claim in a mint's vault PDA, from the PDA's account (`read_claim`, `fc:186-194`): none when
 * absent or not owned by the pool program (every pre-2i-g PDA is system-owned).
 * @throws {@link CCTParamsInvalidError} (`FeeClaimInvalid`) when the program owns it and it is not
 *   this mint's claim
 * @internal
 */
export function feeClaimOf(
  operation: string,
  info: AccountInfo<Buffer> | null | undefined,
  address: PublicKey,
  program: PublicKey,
  mint: PublicKey,
): PoolGroupFeeClaim | null {
  if (!info?.owner.equals(program)) return null
  let claim
  try {
    claim = decodeFeeClaim(info.data, address.toBase58())
  } catch {
    claim = null
  }
  if (!claim || claim.mint !== mint.toBase58())
    throw new CCTParamsInvalidError(
      operation,
      'tokenAddress',
      `the fee vault PDA ${address.toBase58()} of ${mint.toBase58()} holds data that is not its FeeClaim (FeeClaimInvalid): report it`,
    )
  return claim
}

/**
 * The claims in the vault PDAs of `mints` (one paged read), by mint; `null` for none.
 * @internal
 */
export async function readFeeClaims(
  operation: string,
  chain: SolanaChain,
  program: PublicKey,
  mints: readonly PublicKey[],
): Promise<Map<string, PoolGroupFeeClaim | null>> {
  const pdas = mints.map((m) => deriveTokenPoolFeeVaultPda(program, m))
  const infos = mints.length ? await getMultipleAccountsInfoPaged(chain.connection, pdas) : []
  return new Map(
    mints.map((m, i) => [m.toBase58(), feeClaimOf(operation, infos[i], pdas[i]!, program, m)]),
  )
}

/**
 * The entries of `claim` against their vaults, and the claim group's escrow balances in the same
 * tokens (one paged read of the mints, then one of the vaults and escrow accounts).
 * @internal
 */
export async function readFeeClaimBalances(
  chain: SolanaChain,
  program: PublicKey,
  claim: PoolGroupFeeClaim,
): Promise<Pick<GetPoolGroupFeeClaimResult, 'balances' | 'escrow'>> {
  const feeMints = claim.entries.map((e) => new PublicKey(e.feeTokenMint))
  const mintInfos = await getMultipleAccountsInfoPaged(chain.connection, feeMints)
  const pda = new PublicKey(claim.address)
  const escrow = poolGroupPdas.feeEscrow(program, new PublicKey(claim.poolGroupAddress))
  const owners = mintInfos.map((m) => m?.owner ?? PublicKey.default)
  const vaults = feeMints.map((f, i) => getAssociatedTokenAddressSync(f, pda, true, owners[i]))
  const escrows = feeMints.map((f, i) => getAssociatedTokenAddressSync(f, escrow, true, owners[i]))
  const infos = await getMultipleAccountsInfoPaged(chain.connection, [...vaults, ...escrows])
  const n = feeMints.length
  return {
    balances: claim.entries.map((e, i) => {
      const balance = tokenAccountAmount(infos[i])
      const held = heldAmount(e.owed, balance)
      return {
        feeTokenMint: e.feeTokenMint,
        tokenProgram: owners[i]!.toBase58(),
        vault: vaults[i]!.toBase58(),
        owed: e.owed,
        balance,
        held,
        free: freeAmount(balance, held),
        frozen: frozen(infos[i]),
      }
    }),
    escrow: {
      address: escrow.toBase58(),
      balances: escrows.map((a, i) => ({
        feeTokenMint: claim.entries[i]!.feeTokenMint,
        account: a.toBase58(),
        balance: tokenAccountAmount(infos[n + i]),
        frozen: frozen(infos[n + i]),
      })),
    },
  }
}

/**
 * The fee claim a former group holds on a mint's fee vault (2i-g), with each owed token's vault
 * balance, the held and the free part, and the claim group's escrow balances.
 */
export class GetPoolGroupFeeClaim extends SolanaQuery<
  GetPoolGroupFeeClaimParams,
  GetPoolGroupFeeClaimResult,
  { program: PublicKey; mint: PublicKey }
> {
  readonly name = 'getPoolGroupFeeClaim'

  /** @throws {@link CCTParamsInvalidError} if a param is invalid */
  protected prepare(params: GetPoolGroupFeeClaimParams) {
    return {
      program: parsePoolGroupProgram(this.name, params),
      mint: parsePublicKey(this.name, 'tokenAddress', params.tokenAddress),
    }
  }

  /** One read of the PDA; with a claim, one of the fee mints and one of the vaults and escrow. */
  protected async read(
    chain: SolanaChain,
    { program, mint }: { program: PublicKey; mint: PublicKey },
  ): Promise<GetPoolGroupFeeClaimResult> {
    const pda = deriveTokenPoolFeeVaultPda(program, mint)
    const claim = feeClaimOf(
      this.name,
      await getAccountInfoFresh(chain.connection, pda),
      pda,
      program,
      mint,
    )
    if (!claim) return { feeVault: pda.toBase58(), claim: null, balances: [], escrow: null }
    return {
      feeVault: pda.toBase58(),
      claim,
      ...(await readFeeClaimBalances(chain, program, claim)),
    }
  }
}

/**
 * Rule E ahead of a withdrawal (`withdraw_from_fee_vault`, `fee_withdrawal.rs:107-114`): reads the
 * claim in the mint's vault PDA (any group's) and refuses what only the free part cannot cover,
 * naming owed, held and free. A PDA without a claim (every pool before 2i-g) passes untouched.
 * @param operation - The write, for the error.
 * @param vaultInfo - The vault token account, when the caller read it (else it is read here).
 * @returns The free part, or `undefined` when no claim stands.
 * @throws {@link CCTParamsInvalidError} (`FeeClaimPending`) when `amount` (or, `undefined`, any
 *   amount) exceeds the free part
 * @internal
 */
export async function requireFreeFeeAmount(
  operation: string,
  chain: SolanaChain,
  program: PublicKey,
  mint: PublicKey,
  feeMint: PublicKey,
  vault: PublicKey,
  amount: bigint | undefined,
  vaultInfo?: AccountInfo<Buffer> | null,
): Promise<bigint | undefined> {
  const pda = deriveTokenPoolFeeVaultPda(program, mint)
  const [pdaInfo, info] =
    vaultInfo === undefined
      ? await getMultipleAccountsInfoPaged(chain.connection, [pda, vault])
      : [await getAccountInfoFresh(chain.connection, pda), vaultInfo]
  const claim = feeClaimOf(operation, pdaInfo, pda, program, mint)
  if (!claim) return undefined
  const owed = owedOf(claim, feeMint.toBase58())
  const balance = tokenAccountAmount(info)
  const held = heldAmount(owed, balance)
  const w = withdrawableAmount(balance, held, amount)
  if ('refused' in w && w.refused === 'FeeClaimPending')
    throw new CCTParamsInvalidError(
      operation,
      'amount',
      `${owed} of ${feeMint.toBase58()} is owed to the former group ${claim.poolGroupAddress} (FeeClaim in ${pda.toBase58()}): of the vault's ${balance}, ${held} is held and ${w.free} is free (FeeClaimPending)${amount === undefined ? '' : `, less than ${amount}`}. Withdraw at most the free part; the held part goes to the group by a drain (sweepPoolGroupFeeClaim, anyone) or becomes the owner's once its FEE_COLLECTOR releases the claim (releasePoolGroupFeeClaim)`,
      { context: { owed, balance, held, free: w.free } },
    )
  return freeAmount(balance, held)
}

/**
 * Every fee-token balance of a mint's fee vault (`[FEE_VAULT, mint]` PDA): its token accounts
 * under both token programs, with a positive balance. The removal planner sweeps them with
 * `withdrawPoolGroupMemberFeeTokens` before a leave: the program sweeps only the in-token vault
 * (`close_group_members`, D11), and cannot enumerate the others.
 *
 * @param chain - The Solana chain.
 * @param program - The pool program.
 * @param mint - The member's mint.
 * @returns The non-zero balances (the in-token one included), sorted by `feeTokenAddress`; a
 *   frozen account is marked `frozen`.
 */
export async function listPoolGroupMemberFeeBalances(
  chain: SolanaChain,
  program: PublicKey,
  mint: PublicKey,
): Promise<PoolGroupMemberFeeBalance[]> {
  const vault = deriveTokenPoolFeeVaultPda(program, mint)
  const lists = await Promise.all(
    [TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID].map((programId) =>
      chain.connection.getTokenAccountsByOwner(vault, { programId }),
    ),
  )
  const out: PoolGroupMemberFeeBalance[] = []
  lists.forEach((list, i) => {
    for (const { pubkey, account } of list.value) {
      const amount = tokenAccountAmount(account)
      if (amount === 0n || account.data.length < 32) continue
      out.push({
        feeTokenAddress: new PublicKey(account.data.subarray(0, 32)).toBase58(),
        tokenAccount: pubkey.toBase58(),
        tokenProgram: (i === 0 ? TOKEN_PROGRAM_ID : TOKEN_2022_PROGRAM_ID).toBase58(),
        amount,
        ...(frozen(account) && { frozen: true as const }),
      })
    }
  })
  return out.sort((a, b) =>
    a.feeTokenAddress < b.feeTokenAddress ? -1 : a.feeTokenAddress > b.feeTokenAddress ? 1 : 0,
  )
}

// ─── join_group ──────────────────────────────────────────────────────────────────────────────

/** What a join does with one joining mint's claim, as `settle_join_claim` will. @internal */
export type JoinClaimPlan = {
  mint: string
  claim: PoolGroupFeeClaim
  /** The join's group is the claim's (a fold). */
  sameGroup: boolean
  entries: JoinClaimEntry[]
  /** The trailing accounts the join passes for this member (matched by key). */
  trailing: AccountMeta[]
  /** What the vault holds per fee mint, reserved by the claim (`held`), for the vault rule. */
  heldOf: Map<string, bigint>
  /** The claim group's FEE_COLLECTOR_ROLE holders (inline), for the refusal. */
  feeCollectors: string[]
}

/** One joining member, as {@link planJoinClaims} takes it. */
type JoinMint = {
  mint: PublicKey
  /** The vault token accounts the member's own accounts already show (in-mint and listed). */
  shown: readonly PublicKey[]
}

/**
 * Plans each joining mint's claim (2i-g R15 with fix rounds 1, 1b, 2 and 3): reads the claims,
 * their fee mints, vaults, the claim group (for a foreign claim) and its escrow and recipient
 * accounts, then classifies every owed entry as `plan_join_claim` does and lists the trailing
 * accounts the join must show: the vault of every entry it does not keep (unless the member's own
 * accounts show it), the claim group, escrow and recipient accounts when an escrow-frozen drop
 * applies, and the claim's rent payer when it is not `authority`. Nothing before 2i-g (no claim can
 * exist). Pure apart from the reads.
 * @returns The plans of the mints with a claim, by mint.
 * @internal
 */
export async function planJoinClaims(
  operation: string,
  chain: SolanaChain,
  stage: PoolGroupProgramStage,
  program: PublicKey,
  joinGroup: { address: PublicKey; feeRecipient: PublicKey; feeCollectors: string[] },
  listed: readonly PublicKey[],
  authority: PublicKey,
  members: readonly JoinMint[],
): Promise<Map<string, JoinClaimPlan>> {
  const out = new Map<string, JoinClaimPlan>()
  if (!stageAtLeast(stage, '2i-g') || !members.length) return out
  const claims = await readFeeClaims(
    operation,
    chain,
    program,
    members.map((m) => m.mint),
  )
  const withClaim = members.filter((m) => claims.get(m.mint.toBase58()))
  if (!withClaim.length) return out
  // the fee mints (their token program derives the vault), and every foreign claim's group
  const feeMints = [
    ...new Set(
      withClaim.flatMap((m) => claims.get(m.mint.toBase58())!.entries.map((e) => e.feeTokenMint)),
    ),
  ]
  const groups = [
    ...new Set(
      withClaim
        .map((m) => claims.get(m.mint.toBase58())!.poolGroupAddress)
        .filter((g) => g !== joinGroup.address.toBase58()),
    ),
  ]
  const read = await getMultipleAccountsInfoPaged(chain.connection, [
    ...feeMints.map((k) => new PublicKey(k)),
    ...groups.map((k) => new PublicKey(k)),
  ])
  const ownerOf = new Map(feeMints.map((k, i) => [k, read[i]?.owner ?? PublicKey.default]))
  const factsOf = new Map<string, { recipient: PublicKey | null; collectors: string[] }>([
    [
      joinGroup.address.toBase58(),
      { recipient: joinGroup.feeRecipient, collectors: joinGroup.feeCollectors },
    ],
  ])
  groups.forEach((g, i) => {
    const info = read[feeMints.length + i]
    try {
      const decoded = info ? decodeOwned('group', info, new PublicKey(g), program) : null
      factsOf.set(g, {
        recipient: decoded?.admin.feeRecipient ?? null,
        collectors: decoded ? decodeRoleTable(decoded).FEE_COLLECTOR_ROLE : [],
      })
    } catch {
      // not a group of this program: the program finds no recipient either
      factsOf.set(g, { recipient: null, collectors: [] })
    }
  })
  const ata = (fee: string, wallet: PublicKey) =>
    getAssociatedTokenAddressSync(new PublicKey(fee), wallet, true, ownerOf.get(fee))
  // per member: the vaults of its owed entries, and the claim group's escrow and recipient accounts
  const wanted = withClaim.map((m) => {
    const claim = claims.get(m.mint.toBase58())!
    const pda = new PublicKey(claim.address)
    const recipient = factsOf.get(claim.poolGroupAddress)?.recipient
    const hasRecipient = !!recipient && !recipient.equals(PublicKey.default)
    const escrow = poolGroupPdas.feeEscrow(program, new PublicKey(claim.poolGroupAddress))
    return {
      m,
      claim,
      recipient: hasRecipient ? recipient : null,
      entries: claim.entries.map((e) => ({
        fee: e.feeTokenMint,
        vault: ata(e.feeTokenMint, pda),
        escrow: hasRecipient ? ata(e.feeTokenMint, escrow) : null,
        recipientAta: hasRecipient ? ata(e.feeTokenMint, recipient) : null,
      })),
    }
  })
  const keys = wanted.flatMap((w) =>
    w.entries.flatMap((e) => [e.vault, ...(e.escrow ? [e.escrow, e.recipientAta!] : [])]),
  )
  const infos = await getMultipleAccountsInfoPaged(chain.connection, keys)
  const byKey = new Map(keys.map((k, i) => [k.toBase58(), infos[i]]))
  const listedSet = new Set(listed.map((k) => k.toBase58()))
  for (const w of wanted) {
    const { m, claim } = w
    const sameGroup = claim.poolGroupAddress === joinGroup.address.toBase58()
    const at = new Map(w.entries.map((e) => [e.fee, e]))
    // `associated_token_state`: shown only when a token program owns it (the derivation is ours)
    const vaultState = (fee: string) => {
      const info = byKey.get(at.get(fee)!.vault.toBase58())
      return info && isTokenProgram(info.owner) && info.data.length > TOKEN_ACCOUNT_STATE_AT
        ? { frozen: frozen(info), balance: tokenAccountAmount(info) }
        : null
    }
    const escrowFrozen = (fee: string) => {
      const e = at.get(fee)!
      if (!e.escrow || !e.recipientAta) return false
      const owner = ownerOf.get(fee)!
      return (
        frozen(byKey.get(e.escrow.toBase58())) &&
        tokenAccountState(byKey.get(e.recipientAta.toBase58()), owner) === 'gated'
      )
    }
    const plan = planJoinClaim(
      claim,
      sameGroup,
      (fee) => fee === m.mint.toBase58() || listedSet.has(fee),
      vaultState,
      escrowFrozen,
    )
    const shown = new Set(m.shown.map((k) => k.toBase58()))
    const trailing: AccountMeta[] = []
    const add = (k: PublicKey, writable = false) => {
      if (shown.has(k.toBase58()) || trailing.some((t) => t.pubkey.equals(k))) return
      trailing.push(meta(k, writable))
    }
    for (const e of plan.entries) {
      if (e.fate === 'kept') continue
      const acc = at.get(e.feeTokenMint)!
      add(acc.vault)
      if (e.dropReason === 'escrowFrozen') {
        if (!sameGroup) add(new PublicKey(claim.poolGroupAddress))
        add(acc.escrow!)
        add(acc.recipientAta!)
      }
    }
    if (!plan.blocks && claim.rentPayer !== authority.toBase58())
      add(new PublicKey(claim.rentPayer), true)
    const heldOf = new Map(
      claim.entries.map((e) => {
        const v = vaultState(e.feeTokenMint)
        return [e.feeTokenMint, heldAmount(e.owed, v?.balance ?? 0n)]
      }),
    )
    out.set(m.mint.toBase58(), {
      mint: m.mint.toBase58(),
      claim,
      sameGroup,
      entries: plan.entries,
      trailing,
      heldOf,
      feeCollectors: factsOf.get(claim.poolGroupAddress)?.collectors ?? [],
    })
  }
  return out
}

/**
 * Refuses a join that `settle_join_claim` would fail `FeeClaimOpen`, naming the claim's group, the
 * entries that block, and what to do: a drain or a release; for the member mint's own frozen
 * entry, a thaw first. Pure.
 * @throws {@link CCTParamsInvalidError} (`FeeClaimOpen`)
 * @internal
 */
export function requireJoinClaimsSettle(
  operation: string,
  plans: ReadonlyMap<string, JoinClaimPlan>,
): void {
  const blocked = [...plans.values()].filter((p) => p.entries.some((e) => e.fate === 'blocks'))
  if (!blocked.length) return
  const text = blocked
    .map((p) => {
      const why = p.entries
        .filter((e) => e.fate === 'blocks')
        .map((e) => {
          const v = e.vault
          const what =
            e.feeTokenMint === p.mint && v?.frozen
              ? `the mint's own entry, its vault frozen with ${v.balance} (never dropped: the token owner thaws its mint's vault, then a drain pays the group)`
              : p.sameGroup
                ? `an entry of ${e.feeTokenMint} the group no longer lists, its vault holding ${v?.balance ?? 0n} (a fold keeps only the mint and the listed tokens)`
                : `${e.owed} of ${e.feeTokenMint} still drainable (vault ${v ? `holds ${v.balance}` : 'not readable'})`
          return what
        })
        .join('; ')
      const collectors = p.feeCollectors
      return `${p.mint} owes fees to its former group ${p.claim.poolGroupAddress}: ${why}`.concat(
        collectors.length ? ` (its FEE_COLLECTOR: ${collectors.join(', ')})` : '',
      )
    })
    .join('. ')
  throw new CCTParamsInvalidError(
    operation,
    'poolGroupMembers',
    `${text} (FeeClaimOpen): drain the claim first (sweepPoolGroupFeeClaim, anyone: owed fees go to the former group's recipient or escrow), or have the former group's FEE_COLLECTOR release it (releasePoolGroupFeeClaim), then join`,
    {
      context: {
        claims: blocked.map((p) => ({
          tokenAddress: p.mint,
          poolGroupAddress: p.claim.poolGroupAddress,
          blocking: p.entries.filter((e) => e.fate === 'blocks').map((e) => e.feeTokenMint),
        })),
      },
    },
  )
}

/**
 * The join's warnings for its claims: entries it drops (each with its owed amount and the fee
 * mint's freeze authority; their tokens stay in the frozen vault and, once thawed, are owed to no
 * one), and a dropped token the joining group lists (the join then fails `FeeVaultNotEmpty` while
 * the vault stays frozen with a balance: RB-2 b). Pure.
 * @internal
 */
export function joinClaimFindings(
  plans: ReadonlyMap<string, JoinClaimPlan>,
  listed: readonly PublicKey[],
  freezeAuthorityOf: (feeMint: string) => string | null,
): MultiTokenPoolLaneFinding[] {
  const listedSet = new Set(listed.map((k) => k.toBase58()))
  return [...plans.values()].flatMap((p) =>
    p.entries
      .filter((e) => e.fate === 'dropped')
      .map((e) => {
        const auth = freezeAuthorityOf(e.feeTokenMint)
        return {
          check: 'FEE_CLAIM_DROPPED' as const,
          severity: 'warning' as const,
          tokenAddress: p.mint,
          remoteChainSelector: 0n,
          reason: `the join drops ${e.owed} of ${e.feeTokenMint} owed to ${p.claim.poolGroupAddress} (${e.dropReason === 'escrowFrozen' ? "the group's escrow and recipient accounts are frozen" : 'its vault is frozen'}; FeeClaimReleased Abandoned): these fees stay in a frozen vault, and if thawed they are no longer owed to the former group (freeze authority ${auth ?? 'none'})${listedSet.has(e.feeTokenMint) && e.vault?.frozen && e.vault.balance > 0n ? `; this group lists ${e.feeTokenMint}, so the join fails FeeVaultNotEmpty while that vault stays frozen with ${e.vault.balance}` : ''}`,
        }
      }),
  )
}

/** The freeze authorities of `feeMints` (one paged read), by mint. @internal */
export async function readFreezeAuthorities(
  chain: SolanaChain,
  feeMints: readonly string[],
): Promise<Map<string, string | null>> {
  const unique = [...new Set(feeMints)]
  const infos = unique.length
    ? await getMultipleAccountsInfoPaged(
        chain.connection,
        unique.map((k) => new PublicKey(k)),
      )
    : []
  return new Map(unique.map((k, i) => [k, mintFreezeAuthority(infos[i]?.data)]))
}

// ─── close_group_members ─────────────────────────────────────────────────────────────────────

/** The claim a leave records for one member (2i-g rule D, `record_claim`). */
export type PoolGroupLeaveFeeClaim = {
  tokenAddress: string
  /** What stays owed to the group, per swept token (beyond an existing claim's held part). */
  entries: { feeTokenMint: string; owed: bigint }[]
  /** The claim account's length once written. */
  accountLength: number
  /** The rent the signer pays for it (a new claim; the growth of an existing one). */
  rentLamports: number
  /** About {@link FEE_CLAIM_RECORD_CU} more compute for the member. */
  computeUnits: number
}

/** One swept token of a leave, as {@link leaveResidue} takes it. */
type SweptVault = {
  feeMint: string
  /** The vault exists under its fee mint's token program. */
  exists: boolean
  balance: bigint
  /** The sweep's predicted move (0 when nothing moves). */
  moved: bigint
}

/**
 * `sweep_member_fees`' remainder (R5): per swept token whose vault exists, what stays after the
 * sweep beyond what an existing claim holds; the entries a leave's claim records. Pure.
 * @internal
 */
export function leaveResidue(
  existing: PoolGroupFeeClaim | null,
  swept: readonly SweptVault[],
): { feeTokenMint: string; owed: bigint }[] {
  return swept.flatMap((v) => {
    if (!v.exists) return []
    const balance = v.balance - v.moved
    const owed = balance - heldAmount(owedOf(existing, v.feeMint), balance)
    return owed > 0n ? [{ feeTokenMint: v.feeMint, owed }] : []
  })
}

/**
 * The claim a leave writes for a member from its residue (`merge_entries` + `record_claim`): the
 * merged entries, the account length, the signer's rent (a new claim's whole rent; an existing
 * claim's growth only) and the compute. `null` without residue (the leave writes nothing).
 * @throws {@link CCTParamsInvalidError} if the merge would exceed the program's 26 entries
 * @internal
 */
export async function leaveFeeClaim(
  operation: string,
  chain: Pick<SolanaChain, 'connection'>,
  tokenAddress: string,
  existing: PoolGroupFeeClaim | null,
  pdaInfo: AccountInfo<Buffer> | null | undefined,
  residue: readonly { feeTokenMint: string; owed: bigint }[],
): Promise<PoolGroupLeaveFeeClaim | null> {
  if (!residue.length) return null
  const merged = new Map((existing?.entries ?? []).map((e) => [e.feeTokenMint, e.owed]))
  for (const r of residue) merged.set(r.feeTokenMint, (merged.get(r.feeTokenMint) ?? 0n) + r.owed)
  if (merged.size > MAX_FEE_CLAIM_ENTRIES_MERGED)
    throw new CCTParamsInvalidError(
      operation,
      'tokenAddresses',
      `the leave of ${tokenAddress} would record ${merged.size} owed tokens, over the claim's ${MAX_FEE_CLAIM_ENTRIES_MERGED} (InvalidInputs): drain or release its standing claim first`,
    )
  const accountLength = feeClaimLen(merged.size)
  let rentLamports = 0
  if (!existing) {
    // `create_pda_account` is pre-fund safe: lamports already at the PDA count
    const need = await chain.connection.getMinimumBalanceForRentExemption(accountLength)
    rentLamports = Math.max(0, need - (pdaInfo?.lamports ?? 0))
  } else if ((pdaInfo?.data.length ?? 0) < accountLength) {
    const need = await chain.connection.getMinimumBalanceForRentExemption(accountLength)
    rentLamports = Math.max(0, need - (pdaInfo?.lamports ?? 0))
  }
  return {
    tokenAddress,
    entries: [...merged].map(([feeTokenMint, owed]) => ({ feeTokenMint, owed })),
    accountLength,
    rentLamports,
    computeUnits: FEE_CLAIM_RECORD_CU,
  }
}
