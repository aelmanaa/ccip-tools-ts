/**
 * The 2i-g fee-claim exits (`group_exit` arms, NM1): the permissionless drain of a former group's
 * claim (`SweepFeeClaim`), its release by that group's FEE_COLLECTOR (`ReleaseFeeClaim`) and the
 * withdrawal of the group fee escrow (`WithdrawFeeEscrow`). Account orders as the program's arms
 * take them (`fee_claim.rs` at chainlink-ccip-solana `f227fc7`).
 *
 * @packageDocumentation
 */

import type { Buffer } from 'buffer'

import { BN } from '@coral-xyz/anchor'
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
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
import { getMultipleAccountsInfoPaged } from '../../../../solana/utils.ts'
import { CCTParamsInvalidError } from '../../../errors.ts'
import type { MultiTokenPoolLaneFinding } from '../../../multi-token-pool.ts'
import type { SolanaGenerateParams } from '../../operation.ts'
import { deriveTokenPoolConfigPda, deriveTokenPoolFeeVaultPda } from '../../programs/token-pool.ts'
import { U64_MAX, parsePublicKey, validateBigInt } from '../../validate.ts'
import { poolGroupPdas } from '../accounts.ts'
import type { PoolGroupEvent } from '../events.ts'
import {
  type PoolGroupFeeClaim,
  drainStep,
  readPoolGroupFeeClaimEvents,
  withdrawableAmount,
} from '../fee-claim.ts'
import { createPoolGroupProgram, requireStage } from '../program.ts'
import { decodeRoleTable, requireGate } from '../roles.ts'
import {
  type PoolGroupWritePlan,
  type StagedPoolGroupWrite,
  PoolGroupWriteOperation,
} from '../write-operation.ts'
import type {
  PoolGroupFeeClaimDrainEntry,
  PoolGroupGuardOptions,
  ReleasePoolGroupFeeClaimParams,
  ReleasePoolGroupFeeClaimResult,
  SweepPoolGroupFeeClaimParams,
  SweepPoolGroupFeeClaimResult,
  WithdrawPoolGroupFeeEscrowParams,
  WithdrawPoolGroupFeeEscrowResult,
} from '../write-types.ts'
import { type ParsedPoolGroupRef, readPoolGroup } from './common.ts'
import { feeClaimOf } from './fee-claims.ts'
import {
  destinationGate,
  feeMintGate,
  isInitializedMint,
  isTokenProgram,
  mintDefaultFrozen,
  tokenAccountState,
} from './fee-tokens.ts'
import { meta } from './lanes.ts'
import { tokenAccountAmount } from './members-common.ts'
import {
  type ParsedGroupWrite,
  decodeOne,
  eventAccounts,
  field,
  parseGroupWrite,
  proposalBase,
  singleItem,
} from './write-common.ts'

const TOKEN_ACCOUNT_STATE_AT = 108
const TOKEN_ACCOUNT_FROZEN = 2

/** A token account owned by `program` and long enough to hold its state (`token_account_exists`). */
const exists = (info: AccountInfo<Buffer> | null | undefined, program: PublicKey) =>
  !!info && info.owner.equals(program) && info.data.length > TOKEN_ACCOUNT_STATE_AT

/** What a drain's builder reads for one claim entry. */
export type DrainEntryInput = {
  feeMint: PublicKey
  owed: bigint
  mintInfo: AccountInfo<Buffer> | null | undefined
  vaultInfo: AccountInfo<Buffer> | null | undefined
  recipientInfo: AccountInfo<Buffer> | null | undefined
  escrowInfo: AccountInfo<Buffer> | null | undefined
}

/** One entry's accounts and predicted outcome. */
export type DrainEntryPlan = PoolGroupFeeClaimDrainEntry & {
  /** The 4 accounts `sweep_fee_claim` takes for the entry, in its order. */
  metas: AccountMeta[]
  /** The recipient's token account, passed as the gate proof of an escrow destination. */
  proof?: PublicKey
  /** The destination is created by the drain (the ATA program and its wallet are passed). */
  creates: boolean
}

/**
 * One claim entry as `sweep_fee_claim` (`fc:462-605`) runs it, predicted: the destination (the
 * group recipient's account; the escrow's when that one exists and is gated), and the outcome: a
 * closed fee mint clears it, no recipient or a gated source (vault frozen, mint paused or hooked)
 * or a destination that cannot receive (frozen, memo-required, born frozen) keeps it owed (a
 * per-entry no-op since fix round 1), an empty vault clears it, otherwise `held` moves. Pure.
 * @internal
 */
export function planDrainEntry(
  vaultPda: PublicKey,
  recipientWallet: PublicKey,
  escrow: PublicKey,
  e: DrainEntryInput,
): DrainEntryPlan {
  const feeTokenMint = e.feeMint.toBase58()
  const program = e.mintInfo?.owner
  const closed = !isTokenProgram(program)
  // a closed mint: the program checks only the fee mint's key; the rest is any account
  const prog = closed ? TOKEN_PROGRAM_ID : program!
  const vault = getAssociatedTokenAddressSync(e.feeMint, vaultPda, true, prog)
  const recipientAta = getAssociatedTokenAddressSync(e.feeMint, recipientWallet, true, prog)
  const escrowAta = getAssociatedTokenAddressSync(e.feeMint, escrow, true, prog)
  const balance = exists(e.vaultInfo, prog) ? tokenAccountAmount(e.vaultInfo) : 0n
  const base = { feeTokenMint, owed: e.owed, balance }
  const metas = (destination: PublicKey) => [
    meta(e.feeMint, false),
    meta(prog, false),
    meta(vault, true),
    meta(destination, true),
  ]
  if (e.owed === 0n)
    return { ...base, outcome: 'nothing', owedLeft: 0n, metas: metas(recipientAta), creates: false }
  if (closed)
    return { ...base, outcome: 'cleared', owedLeft: 0n, metas: metas(recipientAta), creates: false }
  const held = e.owed < balance ? e.owed : balance
  if (recipientWallet.equals(PublicKey.default))
    return {
      ...base,
      outcome: 'unswept',
      reason: 'NoRecipient',
      owedLeft: held,
      metas: metas(recipientAta),
      creates: false,
    }
  // R13 a/b: the recipient's account, created when missing; the escrow's only when it is gated
  const recipient = tokenAccountState(e.recipientInfo, prog)
  const toEscrow = recipient === 'gated'
  const destination = toEscrow ? escrowAta : recipientAta
  const destinationInfo = toEscrow ? e.escrowInfo : e.recipientInfo
  const creates = !exists(destinationInfo, prog)
  const at = {
    metas: metas(destination),
    destination: destination.toBase58(),
    toEscrow,
    creates,
    ...(toEscrow && { proof: recipientAta }),
  }
  // R13 c: a gated source moves nothing, whatever the destination
  const sourceGate =
    balance === 0n || !isInitializedMint(e.mintInfo)
      ? null
      : e.vaultInfo!.data[TOKEN_ACCOUNT_STATE_AT] === TOKEN_ACCOUNT_FROZEN
        ? 'VaultFrozen'
        : feeMintGate(e.mintInfo!)
  const step = drainStep(e.owed, balance, !!sourceGate)
  if (sourceGate)
    return { ...base, ...at, outcome: 'unswept', reason: sourceGate, owedLeft: step.owedLeft }
  if (step.moved === 0n) return { ...base, ...at, outcome: 'cleared', owedLeft: 0n }
  // fix round 1 (A MAJ-1): a destination that cannot receive (one created frozen included)
  const gate = creates
    ? mintDefaultFrozen(e.mintInfo)
      ? 'RecipientFrozen'
      : null
    : destinationGate(destinationInfo!)
  if (gate) return { ...base, ...at, outcome: 'unswept', reason: gate, owedLeft: held }
  return { ...base, ...at, outcome: 'moved', amount: step.moved, owedLeft: 0n }
}

/**
 * Reads a mint's claim against `group` (the PDA, then its fee mints, vaults and destinations).
 * @throws {@link CCTParamsInvalidError} if the mint's PDA holds no claim, or one of another group
 * @internal
 */
async function readGroupClaim(
  operation: string,
  chain: SolanaChain,
  program: PublicKey,
  group: PublicKey,
  mint: PublicKey,
): Promise<PoolGroupFeeClaim> {
  const pda = deriveTokenPoolFeeVaultPda(program, mint)
  const [info] = await getMultipleAccountsInfoPaged(chain.connection, [pda])
  const claim = feeClaimOf(operation, info, pda, program, mint)
  if (!claim)
    throw new CCTParamsInvalidError(
      operation,
      'tokenAddress',
      `${mint.toBase58()}'s fee vault PDA ${pda.toBase58()} holds no fee claim (FeeClaimRecordMissing): nothing is owed to a former group`,
    )
  if (claim.poolGroupAddress !== group.toBase58())
    throw new CCTParamsInvalidError(
      operation,
      'poolGroupAddress',
      `${mint.toBase58()}'s fee claim is owed to ${claim.poolGroupAddress}, not this pool group (FeeClaimRecordMissing): pass that group`,
    )
  return claim
}

/** The claim's sealed form (the snapshot check re-reads it). */
const sealClaim = (claim: PoolGroupFeeClaim) => [
  claim.rentPayer,
  claim.entries.map((e) => [e.feeTokenMint, String(e.owed)]),
]

type ParsedClaimExit = ParsedGroupWrite & { mint: PublicKey }

/**
 * Drains a former group's fee claim on a token's fee vault (2i-g R13, permissionless): every owed
 * entry moves to the group's fee recipient, or to the group fee escrow when the recipient's account
 * is frozen or memo-required. An entry that cannot move now (a gated source or destination, no
 * recipient) stays owed; the claim closes when nothing is owed any more.
 */
export class SweepPoolGroupFeeClaim extends PoolGroupWriteOperation<
  SweepPoolGroupFeeClaimParams,
  ParsedClaimExit,
  SweepPoolGroupFeeClaimResult
> {
  readonly name = 'sweepPoolGroupFeeClaim'

  /** @throws {@link CCTParamsInvalidError} if a param is invalid */
  protected override prepare(
    params: SolanaGenerateParams<SweepPoolGroupFeeClaimParams>,
  ): ParsedClaimExit {
    return {
      ...parseGroupWrite(this.name, params),
      mint: parsePublicKey(this.name, 'tokenAddress', params.tokenAddress),
    }
  }

  /**
   * `group_exit(SweepFeeClaim)`: `group` (the claim's), `state` (the token's pool `State`: unused,
   * writable), `exit_notice` = the `[FEE_VAULT, mint]` PDA, the signer, then 4 accounts per entry in
   * claim order (fee mint, its token program, the vault's token account (w), the destination (w)),
   * the claim's rent payer (w), then the associated-token program, the recipient wallet, the escrow
   * PDA and, per escrow destination, the recipient's token account (the gate proof). Predicts each
   * entry; an entry that cannot move is reported, never refused.
   * @throws {@link CCTParamsInvalidError} if the token's PDA holds no claim of this group
   */
  protected async plan(
    chain: SolanaChain,
    parsed: StagedPoolGroupWrite<ParsedClaimExit>,
  ): Promise<PoolGroupWritePlan<SweepPoolGroupFeeClaimResult>> {
    requireStage(parsed.programStage, '2i-g', parsed.ref.program, this.name, 'SweepFeeClaim')
    const { ref, authority, mint } = parsed
    const { group } = await readPoolGroup(this.name, chain, ref)
    const claim = await readGroupClaim(this.name, chain, ref.program, ref.group, mint)
    const pda = new PublicKey(claim.address)
    const recipientWallet = group.admin.feeRecipient
    const escrow = poolGroupPdas.feeEscrow(ref.program, ref.group)
    const feeMints = claim.entries.map((e) => new PublicKey(e.feeTokenMint))
    const mintInfos = await getMultipleAccountsInfoPaged(chain.connection, feeMints)
    const owners = mintInfos.map((m) => (isTokenProgram(m?.owner) ? m!.owner : TOKEN_PROGRAM_ID))
    const ata = (i: number, wallet: PublicKey) =>
      getAssociatedTokenAddressSync(feeMints[i]!, wallet, true, owners[i])
    const keys = feeMints.flatMap((_, i) => [ata(i, pda), ata(i, recipientWallet), ata(i, escrow)])
    const infos = await getMultipleAccountsInfoPaged(chain.connection, keys)
    const entries = claim.entries.map((e, i) =>
      planDrainEntry(pda, recipientWallet, escrow, {
        feeMint: feeMints[i]!,
        owed: e.owed,
        mintInfo: mintInfos[i],
        vaultInfo: infos[3 * i],
        recipientInfo: infos[3 * i + 1],
        escrowInfo: infos[3 * i + 2],
      }),
    )
    const settled = entries.every((e) => e.owedLeft === 0n)
    const proofs = entries.flatMap((e) => (e.proof ? [meta(e.proof, false)] : []))
    const ix = await createPoolGroupProgram(chain, ref.program, parsed.payer)
      .methods.groupExit({ sweepFeeClaim: {} })
      .accountsStrict({
        group: ref.group,
        state: deriveTokenPoolConfigPda(ref.program, mint),
        exitNotice: pda,
        authority,
        systemProgram: SystemProgram.programId,
        ...eventAccounts(ref.program),
      })
      .remainingAccounts([
        ...entries.flatMap((e) => e.metas),
        meta(new PublicKey(claim.rentPayer), true),
        meta(ASSOCIATED_TOKEN_PROGRAM_ID, false),
        meta(recipientWallet, false),
        meta(escrow, false),
        ...proofs,
      ])
      .instruction()
    const result: SweepPoolGroupFeeClaimResult = {
      claim: claim.address,
      entries: entries.map(({ metas: _m, proof: _p, creates: _c, ...e }) => e),
      settled,
    }
    const findings: MultiTokenPoolLaneFinding[] = entries
      .filter((e) => e.outcome === 'unswept')
      .map((e) => ({
        check: 'FEE_CLAIM_OWED',
        severity: 'warning',
        tokenAddress: mint.toBase58(),
        remoteChainSelector: 0n,
        reason: `${e.owedLeft} of ${e.feeTokenMint} stays owed to ${ref.group.toBase58()} (${e.reason}): ${e.reason === 'NoRecipient' ? 'the group has no fee recipient; its FEE_COLLECTOR sets one or releases the claim' : e.reason === 'VaultFrozen' || e.reason === 'MintPaused' || e.reason === 'MintTransferHook' ? 'the source is gated; drain again once it lifts' : 'the destination cannot receive; drain again once it can, or the FEE_COLLECTOR releases the claim'}`,
      }))
    const moved = entries.some((e) => e.outcome === 'moved')
    return {
      group: ref.group,
      items: [
        {
          tokenAddresses: [mint.toBase58()],
          instructions: [ix],
          signerRoles: { [authority.toBase58()]: 'payer' },
          ...(entries.some((e) => e.creates && e.outcome === 'moved') && {
            createdPdas: entries
              .filter((e) => e.creates && e.outcome === 'moved')
              .map((e) => new PublicKey(e.destination!)),
          }),
        },
      ],
      judge: null,
      findings,
      expected: {
        'group.feeRecipient': recipientWallet.toBase58(),
        [`feeClaim.${mint.toBase58()}`]: sealClaim(claim),
      },
      expectedEvents: [
        ...(moved ? (['FeeClaimSwept'] as const) : []),
        ...(entries.some((e) => e.outcome === 'unswept' && e.reason !== 'NoRecipient')
          ? (['MemberFeesUnswept'] as const)
          : []),
        ...(settled ? (['FeeClaimReleased'] as const) : []),
      ],
      extra: result,
      outcomes: (events) => drainOutcomes(events, ref.group, mint, result),
    }
  }

  /** The token whose claim a proposal drains (the `exit_notice` PDA's sealed path names it). */
  protected fromInstructions(
    ref: ParsedPoolGroupRef,
    instructions: readonly TransactionInstruction[],
    guardOptions: PoolGroupGuardOptions,
    sealed: Readonly<Record<string, unknown>>,
  ): ParsedClaimExit {
    const [d] = decodeOne(this.name, instructions, ['groupExit'])
    return {
      ...proposalBase(ref, d!.ix.keys[3]!.pubkey, guardOptions),
      mint: sealedClaimMint(this.name, sealed),
    }
  }
}

/** The mint a fee-claim proposal names (its sealed `feeClaim.<mint>` path). */
function sealedClaimMint(operation: string, sealed: Readonly<Record<string, unknown>>): PublicKey {
  const path = Object.keys(sealed).find((k) => k.startsWith('feeClaim.'))
  if (!path)
    throw new CCTParamsInvalidError(operation, 'transactions', 'the snapshot names no claim')
  return new PublicKey(path.slice('feeClaim.'.length))
}

/**
 * A landed drain, from its events: each entry's moved amount and what stays owed; a difference
 * from the prediction is a warning. Pure.
 * @internal
 */
export function drainOutcomes(
  events: readonly PoolGroupEvent[],
  group: PublicKey,
  mint: PublicKey,
  predicted: SweepPoolGroupFeeClaimResult,
): { extra: Partial<SweepPoolGroupFeeClaimResult>; findings: MultiTokenPoolLaneFinding[] } {
  const fee = readPoolGroupFeeClaimEvents(events).filter(
    (e) => e.group === group.toBase58() && 'mint' in e && e.mint === mint.toBase58(),
  )
  const findings: MultiTokenPoolLaneFinding[] = []
  const entries = predicted.entries.map((p): PoolGroupFeeClaimDrainEntry => {
    const swept = fee.find((e) => e.kind === 'swept' && e.feeTokenMint === p.feeTokenMint)
    const unswept = fee.find((e) => e.kind === 'unswept' && e.feeTokenMint === p.feeTokenMint)
    const actual: PoolGroupFeeClaimDrainEntry =
      swept?.kind === 'swept'
        ? {
            ...p,
            outcome: 'moved',
            amount: swept.amount,
            destination: swept.recipient,
            toEscrow: swept.toEscrow,
            owedLeft: swept.owedLeft,
          }
        : unswept?.kind === 'unswept'
          ? { ...p, outcome: 'unswept', reason: unswept.reason, owedLeft: unswept.amount }
          : p
    if (actual.outcome !== p.outcome || actual.owedLeft !== p.owedLeft)
      findings.push({
        check: 'SWEEP_DIFFERS',
        severity: 'warning',
        tokenAddress: mint.toBase58(),
        remoteChainSelector: 0n,
        reason: `the drain of ${p.feeTokenMint} landed as ${actual.outcome} (owed left ${actual.owedLeft}), predicted ${p.outcome} (owed left ${p.owedLeft}): a vault, gate or destination changed between read and landing`,
      })
    return actual
  })
  const settled = fee.some((e) => e.kind === 'released' && e.release === 'drained')
  return { extra: { entries, settled }, findings }
}

/**
 * Releases a former group's fee claim on a token's fee vault (2i-g R14): that group's
 * FEE_COLLECTOR gives the owed fees up to the token owner; the claim closes, its rent to its payer.
 */
export class ReleasePoolGroupFeeClaim extends PoolGroupWriteOperation<
  ReleasePoolGroupFeeClaimParams,
  ParsedClaimExit,
  ReleasePoolGroupFeeClaimResult
> {
  readonly name = 'releasePoolGroupFeeClaim'

  /** @throws {@link CCTParamsInvalidError} if a param is invalid */
  protected override prepare(
    params: SolanaGenerateParams<ReleasePoolGroupFeeClaimParams>,
  ): ParsedClaimExit {
    return {
      ...parseGroupWrite(this.name, params),
      mint: parsePublicKey(this.name, 'tokenAddress', params.tokenAddress),
    }
  }

  /**
   * `group_exit(ReleaseFeeClaim)`: `group`, `state` (unused, writable), `exit_notice` = the vault
   * PDA, the signer, then the claim's rent payer (w); the signer's role grant trails.
   * @throws {@link CCTParamsInvalidError} if the token's PDA holds no claim of this group, or
   *   `authority` does not hold `FEE_COLLECTOR_ROLE`
   */
  protected async plan(
    chain: SolanaChain,
    parsed: StagedPoolGroupWrite<ParsedClaimExit>,
  ): Promise<PoolGroupWritePlan<ReleasePoolGroupFeeClaimResult>> {
    requireStage(parsed.programStage, '2i-g', parsed.ref.program, this.name, 'ReleaseFeeClaim')
    const { ref, authority, mint } = parsed
    const { group } = await readPoolGroup(this.name, chain, ref)
    requireGate(
      this.name,
      group,
      authority,
      { kind: 'role', role: 'FEE_COLLECTOR_ROLE' },
      'group_exit (ReleaseFeeClaim)',
    )
    const claim = await readGroupClaim(this.name, chain, ref.program, ref.group, mint)
    const ix = await createPoolGroupProgram(chain, ref.program, parsed.payer)
      .methods.groupExit({ releaseFeeClaim: {} })
      .accountsStrict({
        group: ref.group,
        state: deriveTokenPoolConfigPda(ref.program, mint),
        exitNotice: new PublicKey(claim.address),
        authority,
        systemProgram: SystemProgram.programId,
        ...eventAccounts(ref.program),
      })
      .remainingAccounts([
        meta(new PublicKey(claim.rentPayer), true),
        // `RoleGrants::split` takes the grants off the end (group_exit is not grant-gated for its
        // other arms, so the base does not append them)
        ...grantMetas(parsed, authority),
      ])
      .instruction()
    return {
      group: ref.group,
      items: [singleItem(ix, authority, 'pool-group-role', [mint.toBase58()])],
      judge: null,
      findings: [
        {
          check: 'FEE_CLAIM_OWED',
          severity: 'warning',
          tokenAddress: mint.toBase58(),
          remoteChainSelector: 0n,
          reason: `the release gives ${claim.entries.map((e) => `${e.owed} of ${e.feeTokenMint}`).join(', ')} up to the token owner of ${mint.toBase58()}: the group no longer collects them`,
        },
      ],
      expected: {
        'group.roles.FEE_COLLECTOR_ROLE': decodeRoleTable(group).FEE_COLLECTOR_ROLE,
        [`feeClaim.${mint.toBase58()}`]: sealClaim(claim),
      },
      expectedEvents: ['FeeClaimReleased'],
      extra: { claim: claim.address, entries: claim.entries },
    }
  }

  /** The token whose claim a proposal releases (sealed). */
  protected fromInstructions(
    ref: ParsedPoolGroupRef,
    instructions: readonly TransactionInstruction[],
    guardOptions: PoolGroupGuardOptions,
    sealed: Readonly<Record<string, unknown>>,
  ): ParsedClaimExit {
    const [d] = decodeOne(this.name, instructions, ['groupExit'])
    return {
      ...proposalBase(ref, d!.ix.keys[3]!.pubkey, guardOptions),
      mint: sealedClaimMint(this.name, sealed),
    }
  }
}

/** The signer's role grant, as a trailing account (`RoleGrants::split`). */
function grantMetas(parsed: StagedPoolGroupWrite<ParsedGroupWrite>, authority: PublicKey) {
  const grant = parsed.signerGrants.get(authority.toBase58())
  return grant ? [meta(new PublicKey(grant.address), false)] : []
}

type ParsedEscrowWithdraw = ParsedGroupWrite & {
  feeMint: PublicKey
  /** The receiving wallet (its ATA); or, from a proposal, the token account itself. */
  recipient: { owner: PublicKey } | { account: PublicKey }
  amount?: bigint
}

/**
 * Withdraws owed fees the group fee escrow holds in one fee token (2i-g R14a): the group's
 * FEE_COLLECTOR, to any recipient.
 */
export class WithdrawPoolGroupFeeEscrow extends PoolGroupWriteOperation<
  WithdrawPoolGroupFeeEscrowParams,
  ParsedEscrowWithdraw,
  WithdrawPoolGroupFeeEscrowResult
> {
  readonly name = 'withdrawPoolGroupFeeEscrow'

  /** @throws {@link CCTParamsInvalidError} if a param is invalid */
  protected override prepare(
    params: SolanaGenerateParams<WithdrawPoolGroupFeeEscrowParams>,
  ): ParsedEscrowWithdraw {
    if (params.amount !== undefined) validateBigInt(this.name, 'amount', params.amount, 1n, U64_MAX)
    return {
      ...parseGroupWrite(this.name, params),
      feeMint: parsePublicKey(this.name, 'feeTokenAddress', params.feeTokenAddress),
      recipient: { owner: parsePublicKey(this.name, 'recipient', params.recipient) },
      ...(params.amount !== undefined && { amount: params.amount }),
    }
  }

  /**
   * The recipient's idempotent token-account creation, then `group_exit(WithdrawFeeEscrow
   * { amount })`: `group`, `state` (unused: the signer, writable), `exit_notice` = the escrow PDA,
   * the signer, then the fee mint, its token program, the escrow's token account (w) and the
   * recipient's (w); the signer's role grant trails.
   * @throws {@link CCTParamsInvalidError} if `authority` does not hold `FEE_COLLECTOR_ROLE`, or the
   *   escrow holds nothing or less than `amount` of the token
   */
  protected async plan(
    chain: SolanaChain,
    parsed: StagedPoolGroupWrite<ParsedEscrowWithdraw>,
  ): Promise<PoolGroupWritePlan<WithdrawPoolGroupFeeEscrowResult>> {
    requireStage(parsed.programStage, '2i-g', parsed.ref.program, this.name, 'WithdrawFeeEscrow')
    const { ref, authority, feeMint } = parsed
    const { group } = await readPoolGroup(this.name, chain, ref)
    requireGate(
      this.name,
      group,
      authority,
      { kind: 'role', role: 'FEE_COLLECTOR_ROLE' },
      'group_exit (WithdrawFeeEscrow)',
    )
    const escrow = poolGroupPdas.feeEscrow(ref.program, ref.group)
    const [mintInfo] = await getMultipleAccountsInfoPaged(chain.connection, [feeMint])
    if (!isTokenProgram(mintInfo?.owner))
      throw new CCTParamsInvalidError(
        this.name,
        'feeTokenAddress',
        `${feeMint.toBase58()} is not a token mint (InvalidInputs)`,
      )
    const tokenProgram = mintInfo!.owner
    const escrowAta = getAssociatedTokenAddressSync(feeMint, escrow, true, tokenProgram)
    const [escrowInfo] = await getMultipleAccountsInfoPaged(chain.connection, [escrowAta])
    const balance = exists(escrowInfo, tokenProgram) ? tokenAccountAmount(escrowInfo) : 0n
    const w = withdrawableAmount(balance, 0n, parsed.amount)
    if ('refused' in w)
      throw new CCTParamsInvalidError(
        this.name,
        'amount',
        `the group fee escrow ${escrow.toBase58()} holds ${balance} of ${feeMint.toBase58()}${parsed.amount !== undefined ? `, less than ${parsed.amount}` : ''} (${w.refused})`,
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
      .methods.groupExit({
        withdrawFeeEscrow: {
          amount: parsed.amount === undefined ? null : new BN(parsed.amount.toString()),
        },
      })
      .accountsStrict({
        group: ref.group,
        // unused by this arm, but `#[account(mut)]`: the signer is a writable account
        state: authority,
        exitNotice: escrow,
        authority,
        systemProgram: SystemProgram.programId,
        ...eventAccounts(ref.program),
      })
      .remainingAccounts([
        meta(feeMint, false),
        meta(tokenProgram, false),
        meta(escrowAta, true),
        meta(recipient, true),
        ...grantMetas(parsed, authority),
      ])
      .instruction()
    return {
      group: ref.group,
      items: [
        {
          tokenAddresses: [],
          instructions: [...prelude, ix],
          signerRoles: { [authority.toBase58()]: 'pool-group-role' },
        },
      ],
      judge: null,
      expected: {
        'group.roles.FEE_COLLECTOR_ROLE': decodeRoleTable(group).FEE_COLLECTOR_ROLE,
        'feeEscrow.feeTokenMint': feeMint.toBase58(),
      },
      expectedEvents: ['MemberFeesWithdrawn'],
      extra: {
        escrow: escrow.toBase58(),
        balance,
        amount: w.amount,
        recipient: recipient.toBase58(),
      },
    }
  }

  /** The withdrawal a proposal makes (the recipient as its token account). */
  protected fromInstructions(
    ref: ParsedPoolGroupRef,
    instructions: readonly TransactionInstruction[],
    guardOptions: PoolGroupGuardOptions,
  ): ParsedEscrowWithdraw {
    const [d] = decodeOne(this.name, instructions, ['groupExit'])
    const keys = d!.ix.keys
    const raw = field(d!.data, 'action', 'withdrawFeeEscrow', 'amount')
    // after the 7 named accounts: the fee mint, its program, the escrow account, the recipient
    return {
      ...proposalBase(ref, keys[3]!.pubkey, guardOptions),
      feeMint: keys[7]!.pubkey,
      recipient: { account: keys[10]!.pubkey },
      ...(raw instanceof BN && { amount: BigInt(raw.toString()) }),
    }
  }
}

/** The fee-claim exits, by name: the snapshot check runs their re-checks. @internal */
export const POOL_GROUP_FEE_CLAIM_OPERATIONS = {
  sweepPoolGroupFeeClaim: new SweepPoolGroupFeeClaim(),
  releasePoolGroupFeeClaim: new ReleasePoolGroupFeeClaim(),
  withdrawPoolGroupFeeEscrow: new WithdrawPoolGroupFeeEscrow(),
} as const
