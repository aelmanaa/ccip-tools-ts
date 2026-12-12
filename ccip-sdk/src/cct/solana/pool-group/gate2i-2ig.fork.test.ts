/**
 * SDK fork run of pool-groups 2i-g (note 66): the fee claim of a former group (NM1), on the local
 * validator with the 2i-g v1 build (`f227fc7`). Each case runs through the SDK and asserts against
 * the landed transactions (their events, the token balances and the `[FEE_VAULT, mint]` account),
 * not only against the SDK's predictions. The cases are note 64 "For the later fork run" 1-10 and
 * the review-65 case (a `withdrawFirst` join over unlisted vaults no withdrawal can move); 11 (an
 * old SDK's 4-account join) is not run here.
 *
 * Fee balances are put into the vaults by plain token transfers (a mint-to of a test fee mint, or a
 * transfer of the member's own mint), which is what a send's fee receipt does to the same account.
 * Every fee mint here has a test freeze authority, so vaults, recipient and escrow accounts can be
 * frozen and thawed at will.
 *
 * Run: `FORK_TESTS=1 node --test src/cct/solana/pool-group/gate2i-2ig.fork.test.ts`
 */

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'

import {
  ExtensionType,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  createAccount,
  createAssociatedTokenAccountIdempotent,
  createInitializeMintInstruction,
  createInitializePausableConfigInstruction,
  createInitializeTransferHookInstruction,
  createMint,
  freezeAccount,
  getAssociatedTokenAddressSync,
  getMintLen,
  mintTo,
  pause,
  thawAccount,
  transfer,
} from '@solana/spl-token'
import {
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
  sendAndConfirmTransaction,
} from '@solana/web3.js'

import '../../../index.ts'
import { CCTParamsInvalidError } from '../../errors.ts'
import { deriveTokenPoolFeeVaultPda } from '../programs/token-pool.ts'
import { readTokenPoolChainConfigV2 } from '../token-pool/operations/chain-config-v2.ts'
import { type EvmRemoteMock, startEvmRemote } from './__tests__/evm-remote-mock.ts'
import { eventsOf, landRecorded } from './__tests__/local-2i-cu.ts'
import {
  type LocalGroup,
  cctOf,
  drivenGroup,
  newGroup,
  newPoolToken,
} from './__tests__/local-2i-group.ts'
import {
  type Local2i,
  POOL_GROUPS_2I_SHA256,
  POOL_GROUPS_2I_SO,
  hasLocal2i,
  startLocal2i,
  stopAll,
  wallet,
} from './__tests__/local-2i.ts'
import { poolGroupPdas } from './accounts.ts'
import {
  type PoolGroupFeeClaimEvent,
  FEE_CLAIM_DISCRIMINATOR,
  decodeFeeClaim,
  feeClaimLen,
  readPoolGroupFeeClaimEvents,
} from './fee-claim.ts'
import { poolGroupProgramStage } from './program.ts'

const evidence = (item: string, ...what: unknown[]) =>
  console.log(
    `EVIDENCE ${item}:`,
    ...what.map((w) =>
      typeof w === 'string' ? w : JSON.stringify(w, (_, v) => (typeof v === 'bigint' ? `${v}` : v)),
    ),
  )
const isParam = (param: string, text?: RegExp) => (e: unknown) => {
  const ok =
    e instanceof CCTParamsInvalidError &&
    e.context.param === param &&
    (!text || text.test(e.message))
  if (!ok) console.log('UNEXPECTED REFUSAL', e instanceof Error ? e.message.slice(0, 600) : e)
  return ok
}
/** The local validator's rent: `(128 + len) × 6,960` lamports. */
const rentOf = (len: number) => (128 + len) * 6_960

/** The 2i-f gate's v1 build (case 1: it probes `2i-d`). */
const POOL_2IF_SO = join(
  homedir(),
  'projects/docs-cct-foundry-notes/solana-groups/runs/2i-f-gate/artifacts/burnmint_token_pool-e92b2cc-v1.so',
)
const POOL_2IF_SHA256 = '7e0fe4492b7010e41414d6926a6dbd072823c42950e9b071758cc29943c82cd1'

describe(
  'pool groups 2i-g through the SDK: the fee claim of a former group (note 66)',
  { skip: !hasLocal2i(), timeout: 7_200_000 },
  () => {
    let local: Local2i
    let evm: EvmRemoteMock
    let feeAuth: Keypair
    let tokenOwner: Keypair
    let stranger: Keypair
    let F: PublicKey
    let F2: PublicKey
    const conn = () => local.connection
    const prog = () => local.pool.toBase58()
    const pdaOf = (mint: string) => deriveTokenPoolFeeVaultPda(local.pool, new PublicKey(mint))
    const ataOf = (fee: PublicKey, owner: PublicKey, program = TOKEN_PROGRAM_ID) =>
      getAssociatedTokenAddressSync(fee, owner, true, program)
    const vaultOf = (mint: string, fee: PublicKey, program = TOKEN_PROGRAM_ID) =>
      ataOf(fee, pdaOf(mint), program)
    const escrowOf = (g: LocalGroup) =>
      poolGroupPdas.feeEscrow(local.pool, new PublicKey(g.poolGroupAddress))
    const balance = async (acc: PublicKey) =>
      BigInt(
        (
          await conn()
            .getTokenAccountBalance(acc)
            .catch(() => null)
        )?.value.amount ?? '0',
      )
    const lamports = async (k: PublicKey) => (await conn().getAccountInfo(k))?.lamports ?? 0
    /** A token account of `owner` for `fee`, created when missing (the fee authority pays). */
    const ensureAta = (fee: PublicKey, owner: PublicKey, program = TOKEN_PROGRAM_ID) =>
      createAssociatedTokenAccountIdempotent(
        conn(),
        feeAuth,
        fee,
        owner,
        { commitment: 'confirmed' },
        program,
        undefined,
        true,
      )
    /** A fee receipt: `amount` of the test fee mint into the member's vault (created when missing). */
    async function pay(mint: string, fee: PublicKey, amount: bigint, program = TOKEN_PROGRAM_ID) {
      const vault = await ensureAta(fee, pdaOf(mint), program)
      await mintTo(
        conn(),
        feeAuth,
        fee,
        vault,
        feeAuth,
        amount,
        [],
        { commitment: 'confirmed' },
        program,
      )
      return vault
    }
    const freeze = (acc: PublicKey, fee: PublicKey, auth = feeAuth) =>
      freezeAccount(conn(), auth, acc, fee, auth, [], { commitment: 'confirmed' })
    const thaw = (acc: PublicKey, fee: PublicKey, auth = feeAuth) =>
      thawAccount(conn(), auth, acc, fee, auth, [], { commitment: 'confirmed' })

    /** The `[FEE_VAULT, mint]` account as landed: raw, and decoded when it holds a claim. */
    async function claimAccount(mint: string) {
      const pda = pdaOf(mint)
      const info = await conn().getAccountInfo(pda)
      if (!info || !info.owner.equals(local.pool))
        return { pda, info, claim: null, raw: info?.data ?? null }
      assert.ok(info.data.subarray(0, 8).equals(FEE_CLAIM_DISCRIMINATOR), 'FeeClaim discriminator')
      return { pda, info, claim: decodeFeeClaim(info.data, pda.toBase58()), raw: info.data }
    }
    const entriesOf = (xs: readonly { feeTokenMint: string; owed: bigint }[]) =>
      xs.map((e) => [e.feeTokenMint, e.owed])
    /** The fee events of the landed transactions of a signed result, read again from the chain. */
    async function landedFeeEvents(r: { transactions: { hash: string }[] }) {
      const out: PoolGroupFeeClaimEvent[] = []
      const names: string[] = []
      for (const t of r.transactions) {
        const ev = await eventsOf(local, t.hash)
        names.push(...ev.map((e) => e.name))
        out.push(...readPoolGroupFeeClaimEvents(ev))
      }
      return { fee: out, names }
    }
    /** The account keys of a landed transaction (lookup tables resolved). */
    async function landedKeys(signature: string): Promise<string[]> {
      const tx = await conn().getTransaction(signature, {
        commitment: 'confirmed',
        maxSupportedTransactionVersion: 0,
      })
      assert.ok(tx && !tx.meta?.err, `${signature} landed`)
      return tx.transaction.message
        .getAccountKeys({ accountKeysFromLookups: tx.meta?.loadedAddresses })
        .keySegments()
        .flat()
        .map((k) => k.toBase58())
    }

    /** A group of a fresh owner (every role, fee recipient = owner, open membership), listing `fees`. */
    async function group(fees: PublicKey[] = []) {
      const owner = await local.funded(300)
      const g = await newGroup(local, owner, { openMembership: true })
      if (fees.length)
        await cctOf(local).setPoolGroupFeeTokens({
          ...g,
          feeTokens: fees.map((f) => f.toBase58()),
          wallet: wallet(owner),
        })
      return { owner, g }
    }
    type G = Awaited<ReturnType<typeof group>>
    /** The group's one-way cutover: a mint that left it may then join another group (review M3). */
    const cutOver = (x: G) =>
      cctOf(local).setPoolGroupParityCutover({
        ...x.g,
        cutover: true,
        confirmIrreversible: true,
        wallet: wallet(x.owner),
      })
    const memberToken = () => newPoolToken(local, tokenOwner, 9)
    const members = (mints: string[]) =>
      mints.map((tokenAddress) => ({ tokenAddress, remoteTokens: [] }))
    const join = (x: G, mints: string[], extra: { withdrawFirst?: boolean } = {}) =>
      cctOf(local).joinPoolGroup({
        ...x.g,
        poolGroupMembers: members(mints),
        expectedOwner: x.owner.publicKey.toBase58(),
        ...extra,
        wallet: wallet(tokenOwner),
      })
    const planJoin = (x: G, mints: string[], extra: { withdrawFirst?: boolean } = {}) =>
      cctOf(local).generateUnsignedJoinPoolGroup({
        ...x.g,
        poolGroupMembers: members(mints),
        expectedOwner: x.owner.publicKey.toBase58(),
        ...extra,
        payer: tokenOwner.publicKey.toBase58(),
      })
    const leave = (x: G, mints: string[], by: Keypair = tokenOwner) =>
      cctOf(local).closePoolGroupMembers({ ...x.g, tokenAddresses: mints, wallet: wallet(by) })
    const drain = (x: G, mint: string, by: Keypair = stranger) =>
      cctOf(local).sweepPoolGroupFeeClaim({ ...x.g, tokenAddress: mint, wallet: wallet(by) })
    const planDrain = (x: G, mint: string, by: Keypair = stranger) =>
      cctOf(local).generateUnsignedSweepPoolGroupFeeClaim({
        ...x.g,
        tokenAddress: mint,
        payer: by.publicKey.toBase58(),
      })
    /** A member of `x` with `amount` of `fee` in its vault, frozen, then its owner's leave: a claim. */
    async function claimed(
      x: G,
      fee: PublicKey,
      amount: bigint,
      opts: { thawAfter?: boolean } = {},
    ) {
      const mint = await memberToken()
      await join(x, [mint])
      const vault = await pay(mint, fee, amount)
      await freeze(vault, fee)
      const r = await leave(x, [mint])
      const { claim } = await claimAccount(mint)
      assert.deepEqual(
        entriesOf(claim?.entries ?? []),
        [[fee.toBase58(), amount]],
        'the leave recorded the claim',
      )
      if (opts.thawAfter) await thaw(vault, fee)
      return { mint, vault, leave: r }
    }

    before(async () => {
      local = await startLocal2i({ rpcPort: 19_660 })
      evm = await startEvmRemote()
      feeAuth = await local.funded(200)
      tokenOwner = await local.funded(800)
      stranger = await local.funded(50)
      F = await createMint(conn(), feeAuth, feeAuth.publicKey, feeAuth.publicKey, 6)
      F2 = await createMint(conn(), feeAuth, feeAuth.publicKey, feeAuth.publicKey, 6)
      const stage = await poolGroupProgramStage(local.chain, local.pool)
      evidence('pool program', { so: POOL_GROUPS_2I_SO, sha256: POOL_GROUPS_2I_SHA256, stage })
    })
    after(async () => {
      await stopAll(evm, local)
    })

    // ── 2 ─────────────────────────────────────────────────────────────────────────────────────
    let A: string
    let xA: G
    it('2 (G1/G3): a leave with residue records the claim; feeClaims rent and CU match the landed transaction', async () => {
      xA = await group([F])
      A = await memberToken()
      await join(xA, [A])
      const vault = await pay(A, F, 1_000n)
      await freeze(vault, F)
      const u = await cctOf(local).generateUnsignedClosePoolGroupMembers({
        ...xA.g,
        tokenAddresses: [A],
        payer: tokenOwner.publicKey.toBase58(),
      })
      evidence('2 plan', {
        feeClaims: u.feeClaims,
        expectedEvents: u.expectedEvents,
        txs: u.transactions.length,
      })
      assert.equal(u.feeClaims?.length, 1)
      const fc = u.feeClaims[0]!
      assert.equal(fc.tokenAddress, A)
      assert.deepEqual(entriesOf(fc.entries), [[F.toBase58(), 1_000n]])
      assert.equal(fc.accountLength, feeClaimLen(1))
      assert.ok(u.findings.some((f) => f.check === 'FEE_CLAIM_OWED' && f.tokenAddress === A))
      assert.ok(u.expectedEvents?.includes('FeeClaimRecorded'))
      const pdaBefore = await lamports(pdaOf(A))
      const rows = await landRecorded(local, '2 leave with residue', u.transactions, [tokenOwner])
      let read = await claimAccount(A)
      for (let i = 0; i < 40 && !read.claim; i++) {
        if (i === 0)
          evidence('2 first read after landing', {
            owner: read.info?.owner.toBase58() ?? null,
            len: read.info?.data.length ?? null,
            lamports: read.info?.lamports ?? null,
          })
        await new Promise((r) => setTimeout(r, 250))
        read = await claimAccount(A)
      }
      const { claim, info } = read
      assert.ok(claim && info, 'the claim account after the leave')
      assert.equal(info.data.length, fc.accountLength, 'account length as planned')
      assert.equal(info.lamports - pdaBefore, fc.rentLamports, 'rent as planned')
      assert.equal(fc.rentLamports, rentOf(feeClaimLen(1)))
      assert.equal(claim.mint, A)
      assert.equal(claim.poolGroupAddress, xA.g.poolGroupAddress)
      assert.equal(claim.rentPayer, tokenOwner.publicKey.toBase58())
      assert.deepEqual(entriesOf(claim.entries), [[F.toBase58(), 1_000n]])
      const ev = readPoolGroupFeeClaimEvents(await eventsOf(local, rows.at(-1)!.signature))
      assert.deepEqual(
        ev.map((e) =>
          e.kind === 'unswept'
            ? [e.kind, e.feeTokenMint, e.amount, e.reason, e.side]
            : e.kind === 'recorded'
              ? [e.kind, entriesOf(e.entries)]
              : [e.kind],
        ),
        [
          ['unswept', F.toBase58(), 1_000n, 'VaultFrozen', 'source'],
          ['recorded', [[F.toBase58(), 1_000n]]],
        ],
      )
      for (const r of rows) assert.ok(r.landed <= r.limit, `landed ${r.landed} within ${r.limit}`)
      evidence('2 landed', {
        rows: rows.map(({ signature: _, ...r }) => r),
        rent: fc.rentLamports,
        plannedCu: fc.computeUnits,
        claim: entriesOf(claim.entries),
      })
      assert.equal(await balance(vault), 1_000n, 'the residue stays in the vault')
    })

    // ── 3 ─────────────────────────────────────────────────────────────────────────────────────
    it('3 (G3/G5): the owner is refused FeeClaimPending before sending; None withdraws the free part only', async () => {
      const cct = cctOf(local)
      const vault = vaultOf(A, F)
      await thaw(vault, F)
      const w = (amount?: bigint) =>
        cct.withdrawFeeTokens({
          poolProgramAddress: prog(),
          tokenAddress: A,
          feeTokenAddress: F.toBase58(),
          recipient: tokenOwner.publicKey.toBase58(),
          ...(amount !== undefined && { amount }),
          wallet: wallet(tokenOwner),
        })
      await assert.rejects(w(), isParam('amount', /FeeClaimPending/))
      await assert.rejects(w(1n), isParam('amount', /FeeClaimPending/))
      assert.equal(await balance(vault), 1_000n)
      // an arrival after the leave is the owner's: None takes exactly it
      await pay(A, F, 50n)
      const ownerAta = ataOf(F, tokenOwner.publicKey)
      const before = await balance(ownerAta)
      const r = await w()
      assert.equal(await balance(ownerAta), before + 50n, 'the owner took the free 50')
      assert.equal(await balance(vault), 1_000n, 'the held 1000 stays')
      await assert.rejects(w(1n), isParam('amount', /FeeClaimPending/))
      // an unlisted token is never claimed: the owner withdraws it
      const U = await createMint(conn(), feeAuth, feeAuth.publicKey, feeAuth.publicKey, 6)
      await pay(A, U, 70n)
      await cct.withdrawFeeTokens({
        poolProgramAddress: prog(),
        tokenAddress: A,
        feeTokenAddress: U.toBase58(),
        recipient: tokenOwner.publicKey.toBase58(),
        wallet: wallet(tokenOwner),
      })
      assert.equal(await balance(ataOf(U, tokenOwner.publicKey)), 70n)
      const { claim } = await claimAccount(A)
      assert.deepEqual(
        entriesOf(claim!.entries),
        [[F.toBase58(), 1_000n]],
        'the claim is unchanged',
      )
      evidence('3', {
        freeWithdrawn: 50n,
        held: 1_000n,
        unlisted: 70n,
        tx: r.hash.slice(0, 12),
      })
    })

    // ── 4 ─────────────────────────────────────────────────────────────────────────────────────
    it('4 (G4): a drain to the recipient (ATA created), and to the escrow when the recipient is frozen; then withdrawPoolGroupFeeEscrow', async () => {
      const cct = cctOf(local)
      const recipientAta = ataOf(F, xA.owner.publicKey)
      const recipientBefore = await balance(recipientAta)
      const u = await planDrain(xA, A)
      assert.equal(u.settled, true)
      assert.deepEqual(
        u.entries.map((e) => [e.outcome, e.amount, e.toEscrow ?? false, e.destination]),
        [['moved', 1_000n, false, recipientAta.toBase58()]],
      )
      const payerBefore = await lamports(tokenOwner.publicKey)
      const claimLamports = await lamports(pdaOf(A))
      const r = await drain(xA, A)
      const ev = await landedFeeEvents(r)
      assert.deepEqual(
        ev.fee.map((e) =>
          e.kind === 'swept'
            ? [e.kind, e.feeTokenMint, e.amount, e.recipient, e.toEscrow, e.owedLeft]
            : e.kind === 'released'
              ? [e.kind, e.release]
              : [e.kind],
        ),
        [
          ['swept', F.toBase58(), 1_000n, recipientAta.toBase58(), false, 0n],
          ['released', 'drained'],
        ],
      )
      assert.equal(await balance(recipientAta), recipientBefore + 1_000n)
      assert.equal(await balance(vaultOf(A, F)), 0n)
      const after = await conn().getAccountInfo(pdaOf(A))
      assert.ok(
        !after || (after.owner.equals(SystemProgram.programId) && after.data.length === 0),
        'the claim closed',
      )
      assert.equal(
        await lamports(tokenOwner.publicKey),
        payerBefore + claimLamports,
        'every claim lamport to its rent payer',
      )
      assert.equal(r.settled, true)
      // the escrow: the recipient's account is frozen at the leave and at the drain
      const y = await group([F])
      const B = await memberToken()
      await join(y, [B])
      await pay(B, F, 300n)
      const yRecipient = await ensureAta(F, y.owner.publicKey)
      await freeze(yRecipient, F)
      const left = await leave(y, [B])
      const lev = await landedFeeEvents(left)
      assert.ok(
        lev.fee.some(
          (e) => e.kind === 'unswept' && e.reason === 'RecipientFrozen' && e.amount === 300n,
        ),
      )
      assert.deepEqual(entriesOf((await claimAccount(B)).claim!.entries), [[F.toBase58(), 300n]])
      const escrowAta = ataOf(F, escrowOf(y.g))
      const ue = await planDrain(y, B)
      assert.deepEqual(
        ue.entries.map((e) => [e.outcome, e.amount, e.toEscrow, e.destination]),
        [['moved', 300n, true, escrowAta.toBase58()]],
      )
      const re = await drain(y, B)
      const eev = await landedFeeEvents(re)
      assert.deepEqual(
        eev.fee.map((e) =>
          e.kind === 'swept'
            ? [e.kind, e.amount, e.recipient, e.toEscrow]
            : e.kind === 'released'
              ? [e.kind, e.release]
              : [e.kind],
        ),
        [
          ['swept', 300n, escrowAta.toBase58(), true],
          ['released', 'drained'],
        ],
      )
      assert.equal(await balance(escrowAta), 300n)
      assert.equal((await claimAccount(B)).claim, null)
      const R = Keypair.generate().publicKey
      const uw = await cct.generateUnsignedWithdrawPoolGroupFeeEscrow({
        ...y.g,
        feeTokenAddress: F.toBase58(),
        recipient: R.toBase58(),
        payer: y.owner.publicKey.toBase58(),
      })
      assert.equal(uw.balance, 300n)
      assert.equal(uw.amount, 300n)
      const rw = await cct.withdrawPoolGroupFeeEscrow({
        ...y.g,
        feeTokenAddress: F.toBase58(),
        recipient: R.toBase58(),
        wallet: wallet(y.owner),
      })
      const wev = await landedFeeEvents(rw)
      const ew = wev.fee.find((e) => e.kind === 'escrowWithdrawn')
      assert.ok(ew?.kind === 'escrowWithdrawn', 'an escrow withdrawal landed')
      assert.equal(ew.amount, 300n)
      assert.equal(ew.feeTokenMint, F.toBase58())
      assert.equal(ew.group, y.g.poolGroupAddress)
      assert.equal(ew.feeCollector, y.owner.publicKey.toBase58())
      assert.equal(await balance(ataOf(F, R)), 300n)
      assert.equal(await balance(escrowAta), 0n)
      evidence('4', {
        drain: { moved: 1_000n, toEscrow: false, rentBack: claimLamports },
        escrow: { moved: 300n, withdrawn: ew.amount, recipient: ew.recipient },
      })
    })

    // ── 5 ─────────────────────────────────────────────────────────────────────────────────────
    it('5 (G10/G19): no-op entries predicted unswept (VaultFrozen, RecipientFrozen); settled only when everything moved', async () => {
      const z = await group([F, F2])
      const C = await memberToken()
      await join(z, [C])
      const vF = await pay(C, F, 200n)
      await pay(C, F2, 100n)
      await freeze(vF, F)
      const recipientF2 = await ensureAta(F2, z.owner.publicKey)
      await freeze(recipientF2, F2)
      await leave(z, [C])
      assert.deepEqual(entriesOf((await claimAccount(C)).claim!.entries), [
        [F.toBase58(), 200n],
        [F2.toBase58(), 100n],
      ])
      // the escrow account for F2 exists and is frozen: F2 has no destination
      const escrowF2 = await ensureAta(F2, escrowOf(z.g))
      await freeze(escrowF2, F2)
      const step = async (tag: string) => {
        const u = await planDrain(z, C)
        const before = (await claimAccount(C)).raw
        const r = await drain(z, C)
        const ev = await landedFeeEvents(r)
        const after = await claimAccount(C)
        const row = {
          predicted: u.entries.map((e) => [
            e.feeTokenMint === F.toBase58() ? 'F' : 'F2',
            e.outcome,
            e.reason ?? null,
            e.outcome === 'moved' ? (e.toEscrow ?? false) : null,
          ]),
          settledPredicted: u.settled,
          landed: ev.fee.map((e) =>
            e.kind === 'unswept'
              ? [e.kind, e.feeTokenMint === F.toBase58() ? 'F' : 'F2', e.reason, e.side]
              : e.kind === 'swept'
                ? [e.kind, e.feeTokenMint === F.toBase58() ? 'F' : 'F2', e.amount, e.toEscrow]
                : [e.kind, (e as { release?: string }).release ?? ''],
          ),
          settled: r.settled,
          claim: after.claim ? entriesOf(after.claim.entries) : null,
        }
        evidence(`5 ${tag}`, row)
        return { u, r, ev, before, after, row }
      }
      const s1 = await step('drain 1 (vault F frozen, F2 escrow frozen)')
      assert.deepEqual(s1.row.predicted, [
        ['F', 'unswept', 'VaultFrozen', null],
        ['F2', 'unswept', 'RecipientFrozen', null],
      ])
      assert.equal(s1.u.settled, false)
      assert.deepEqual(s1.row.landed, [
        ['unswept', 'F', 'VaultFrozen', 'source'],
        ['unswept', 'F2', 'RecipientFrozen', 'destination'],
      ])
      assert.equal(s1.r.settled, false)
      assert.ok(
        s1.before && s1.after.raw && s1.before.equals(s1.after.raw),
        'the claim bytes are unchanged',
      )
      await thaw(vF, F)
      const s2 = await step('drain 2 (F thawed)')
      assert.deepEqual(
        s2.row.predicted.map((p) => p.slice(0, 2)),
        [
          ['F', 'moved'],
          ['F2', 'unswept'],
        ],
      )
      assert.equal(s2.u.settled, false)
      assert.deepEqual(s2.row.landed, [
        ['swept', 'F', 200n, false],
        ['unswept', 'F2', 'RecipientFrozen', 'destination'],
      ])
      assert.equal(s2.r.settled, false)
      assert.deepEqual(s2.row.claim, [
        [F.toBase58(), 0n],
        [F2.toBase58(), 100n],
      ])
      await thaw(escrowF2, F2)
      const s3 = await step('drain 3 (escrow thawed)')
      // the F entry is owed 0 now: nothing to do there
      assert.deepEqual(
        s3.row.predicted.map((p) => p.slice(0, 2)),
        [
          ['F', 'nothing'],
          ['F2', 'moved'],
        ],
      )
      assert.equal(s3.u.settled, true)
      assert.deepEqual(s3.row.landed, [
        ['swept', 'F2', 100n, true],
        ['released', 'drained'],
      ])
      assert.equal(s3.r.settled, true)
      assert.equal(s3.row.claim, null)
      assert.equal(await balance(ataOf(F, z.owner.publicKey)), 200n)
      assert.equal(await balance(escrowF2), 100n)
    })

    // ── 6 ─────────────────────────────────────────────────────────────────────────────────────
    it('6: a release by FEE_COLLECTOR, inline and through a grant', async () => {
      const cct = cctOf(local)
      const w = await group([F])
      const D = await memberToken()
      const E = await memberToken()
      await join(w, [D, E])
      const vD = await pay(D, F, 77n)
      const vE = await pay(E, F, 33n)
      await freeze(vD, F)
      await freeze(vE, F)
      const left = await leave(w, [D, E])
      assert.deepEqual(
        (left.feeClaims ?? []).map((c) => [c.tokenAddress, entriesOf(c.entries)]),
        [
          [D, [[F.toBase58(), 77n]]],
          [E, [[F.toBase58(), 33n]]],
        ],
      )
      const recorded = (await landedFeeEvents(left)).fee.filter((e) => e.kind === 'recorded')
      assert.equal(recorded.length, 2, 'two FeeClaimRecorded landed')
      // inline: the group owner holds FEE_COLLECTOR_ROLE inline
      const payerBefore = await lamports(tokenOwner.publicKey)
      const claimLamports = await lamports(pdaOf(D))
      const r1 = await cct.releasePoolGroupFeeClaim({
        ...w.g,
        tokenAddress: D,
        wallet: wallet(w.owner),
      })
      assert.deepEqual(entriesOf(r1.entries), [[F.toBase58(), 77n]])
      const e1 = (await landedFeeEvents(r1)).fee
      assert.deepEqual(
        e1.map((e) => (e.kind === 'released' ? [e.release, entriesOf(e.entries)] : [e.kind])),
        [['collector', [[F.toBase58(), 77n]]]],
      )
      assert.equal((await claimAccount(D)).claim, null)
      assert.equal(await lamports(tokenOwner.publicKey), payerBefore + claimLamports)
      await thaw(vD, F)
      const before = await balance(ataOf(F, tokenOwner.publicKey))
      await cct.withdrawFeeTokens({
        poolProgramAddress: prog(),
        tokenAddress: D,
        feeTokenAddress: F.toBase58(),
        recipient: tokenOwner.publicKey.toBase58(),
        wallet: wallet(tokenOwner),
      })
      assert.equal(
        await balance(ataOf(F, tokenOwner.publicKey)),
        before + 77n,
        'released fees are the owner’s',
      )
      // through a grant: four inline holders first, then K holds the role by a grant account
      for (let i = 0; i < 3; i++)
        await cct.grantPoolGroupRole({
          ...w.g,
          role: 'FEE_COLLECTOR_ROLE',
          account: (await local.funded(1)).publicKey.toBase58(),
          wallet: wallet(w.owner),
        })
      const K = await local.funded(5)
      await cct.grantPoolGroupRole({
        ...w.g,
        role: 'FEE_COLLECTOR_ROLE',
        account: K.publicKey.toBase58(),
        wallet: wallet(w.owner),
      })
      const grant = poolGroupPdas.roleGrant(
        local.pool,
        new PublicKey(w.g.poolGroupAddress),
        K.publicKey,
      )
      assert.ok(await conn().getAccountInfo(grant), 'K holds FEE_COLLECTOR_ROLE by a grant')
      const r2 = await cct.releasePoolGroupFeeClaim({ ...w.g, tokenAddress: E, wallet: wallet(K) })
      const e2 = (await landedFeeEvents(r2)).fee
      assert.deepEqual(
        e2.map((e) => (e.kind === 'released' ? [e.release, entriesOf(e.entries)] : [e.kind])),
        [['collector', [[F.toBase58(), 33n]]]],
      )
      const keys = await landedKeys(r2.transactions.at(-1)!.hash)
      assert.ok(keys.includes(grant.toBase58()), 'the grant rode in the release')
      assert.equal((await claimAccount(E)).claim, null)
      evidence('6', {
        inline: r1.transactions.length,
        grant: grant.toBase58(),
        released: [77n, 33n],
      })
    })

    // ── 7 ─────────────────────────────────────────────────────────────────────────────────────
    let v1: G
    let v2: G
    let v3: G
    it('7 (G8, G21): another group is refused FeeClaimOpen (a look-alike account changes nothing); after a drain the join lands', async () => {
      v1 = await group([F])
      v2 = await group([])
      v3 = await group([F])
      const { mint: M1 } = await claimed(v1, F, 40n, { thawAfter: true })
      await cutOver(v1)
      // G21: an empty look-alike token account of F owned by the vault PDA (not its ATA)
      const look = await createAccount(conn(), feeAuth, F, pdaOf(M1), Keypair.generate(), {
        commitment: 'confirmed',
      })
      const before = (await claimAccount(M1)).raw
      await assert.rejects(
        planJoin(v2, [M1]),
        isParam(
          'poolGroupMembers',
          new RegExp(
            `${v1.g.poolGroupAddress}.*40 of ${F.toBase58()} still drainable.*FEE_COLLECTOR: ${v1.owner.publicKey.toBase58()}.*FeeClaimOpen.*sweepPoolGroupFeeClaim.*releasePoolGroupFeeClaim`,
          ),
        ),
      )
      await assert.rejects(join(v2, [M1]), isParam('poolGroupMembers', /FeeClaimOpen/))
      assert.ok(before?.equals((await claimAccount(M1)).raw!), 'the claim bytes are unchanged')
      // the look-alike holds a balance now: D-pre reports it (not the vault's ATA), never withdraws it
      await mintTo(conn(), feeAuth, F, look, feeAuth, 5n, [], { commitment: 'confirmed' })
      await drain(v1, M1)
      assert.equal((await claimAccount(M1)).claim, null)
      const u = await planJoin(v2, [M1], { withdrawFirst: true })
      assert.deepEqual(u.withdrawn, [])
      assert.ok(
        u.findings.some(
          (f) =>
            f.check === 'FEE_VAULT_UNLISTED' &&
            /not the fee vault's associated token account/.test(f.reason),
        ),
        'the look-alike is reported',
      )
      const r = await join(v2, [M1], { withdrawFirst: true })
      const ev = await landedFeeEvents(r)
      assert.ok(ev.names.includes('GroupMemberJoined'))
      assert.equal(r.feeClaims, undefined)
      assert.equal(await balance(look), 5n, 'the look-alike is left')
      const m = await cctOf(local).getPoolGroupTokenMembership({
        poolProgramAddress: prog(),
        tokenAddress: M1,
      })
      assert.equal(m.membership?.group, v2.g.poolGroupAddress)
      evidence('7 G8/G21', { refused: 'FeeClaimOpen', drained: 40n, joined: v2.g.poolGroupAddress })
    })

    it('7 (G20 d, G20 a): a frozen entry: the join of a group listing it fails FeeVaultNotEmpty; another group drops it (Abandoned)', async () => {
      const { mint: M2, vault } = await claimed(v1, F, 60n)
      // d: v3 lists F, whose vault stays frozen with 60
      const d = await join(v3, [M2]).then(
        () => 'landed',
        (e: unknown) =>
          (e instanceof Error ? `${e.constructor.name}: ${e.message}` : String(e)).slice(0, 700),
      )
      evidence('7 G20d join of a group listing F', d)
      assert.match(d, /FeeVaultNotEmpty/)
      assert.ok((await claimAccount(M2)).claim, 'the claim stands')
      // a: v2 lists nothing: the frozen entry is dropped, the claim abandoned
      const u = await planJoin(v2, [M2])
      assert.deepEqual(
        (u.feeClaims ?? []).map((c) => [
          c.tokenAddress,
          c.poolGroupAddress,
          c.outcome,
          c.entries.map((e) => [e.feeTokenMint, e.owed, e.fate]),
        ]),
        [[M2, v1.g.poolGroupAddress, 'abandoned', [[F.toBase58(), 60n, 'dropped']]]],
      )
      const dropped = u.findings.find((f) => f.check === 'FEE_CLAIM_DROPPED')
      assert.ok(
        dropped && dropped.reason.includes(`freeze authority ${feeAuth.publicKey.toBase58()}`),
        dropped?.reason ?? 'no FEE_CLAIM_DROPPED',
      )
      const r = await join(v2, [M2])
      const ev = await landedFeeEvents(r)
      assert.deepEqual(
        ev.fee.map((e) =>
          e.kind === 'released'
            ? [e.release, e.group, entriesOf(e.entries), e.foldDrop ?? false]
            : [e.kind],
        ),
        [['abandoned', v1.g.poolGroupAddress, [[F.toBase58(), 60n]], false]],
      )
      assert.ok(ev.names.includes('GroupMemberJoined'))
      assert.equal((await claimAccount(M2)).claim, null)
      assert.equal(await balance(vault), 60n, 'the dropped 60 stays in the frozen vault')
      evidence('7 G20a', { dropped: 60n, outcome: 'abandoned' })
    })

    it("7 (G20 c): the mint's own frozen entry is never dropped; thaw, drain, then the join lands", async () => {
      const M3 = await memberToken()
      await join(v1, [M3])
      const own = new PublicKey(M3)
      const vault = ataOf(own, pdaOf(M3))
      await transfer(
        conn(),
        tokenOwner,
        ataOf(own, tokenOwner.publicKey),
        vault,
        tokenOwner,
        25n,
        [],
        {
          commitment: 'confirmed',
        },
      )
      await freezeAccount(conn(), tokenOwner, vault, own, tokenOwner, [], {
        commitment: 'confirmed',
      })
      await assert.rejects(
        cctOf(local).generateUnsignedClosePoolGroupMembers({
          ...v1.g,
          tokenAddresses: [M3],
          payer: tokenOwner.publicKey.toBase58(),
        }),
        isParam('tokenAddresses[0]', /MemberFeesFrozen/),
      )
      await leave(v1, [M3], v1.owner)
      assert.deepEqual(entriesOf((await claimAccount(M3)).claim!.entries), [[M3, 25n]])
      await assert.rejects(
        planJoin(v2, [M3]),
        isParam(
          'poolGroupMembers',
          /the mint's own entry, its vault frozen with 25 .*thaws.*FeeClaimOpen/,
        ),
      )
      await thawAccount(conn(), tokenOwner, vault, own, tokenOwner, [], { commitment: 'confirmed' })
      const r = await drain(v1, M3)
      const ev = await landedFeeEvents(r)
      assert.deepEqual(
        ev.fee.map((e) =>
          e.kind === 'swept'
            ? [e.kind, e.feeTokenMint, e.amount]
            : e.kind === 'released'
              ? [e.kind, e.release]
              : [e.kind],
        ),
        [
          ['swept', M3, 25n],
          ['released', 'drained'],
        ],
      )
      assert.equal(await balance(ataOf(own, v1.owner.publicKey)), 25n)
      const j = await join(v2, [M3])
      assert.ok((await landedFeeEvents(j)).names.includes('GroupMemberJoined'))
    })

    it('7 (G18, fold): a fold after a delist is refused; relisted, a withdrawFirst fold takes only the free part (Folded)', async () => {
      const cct = cctOf(local)
      const v4 = await group([F])
      const { mint: M4, vault } = await claimed(v4, F, 90n, { thawAfter: true })
      await cct.setPoolGroupFeeTokens({ ...v4.g, feeTokens: [], wallet: wallet(v4.owner) })
      const before = (await claimAccount(M4)).raw
      await assert.rejects(
        planJoin(v4, [M4]),
        isParam(
          'poolGroupMembers',
          new RegExp(
            `an entry of ${F.toBase58()} the group no longer lists, its vault holding 90.*FeeClaimOpen`,
          ),
        ),
      )
      assert.ok(before?.equals((await claimAccount(M4)).raw!))
      await cct.setPoolGroupFeeTokens({
        ...v4.g,
        feeTokens: [F.toBase58()],
        wallet: wallet(v4.owner),
      })
      await pay(M4, F, 15n)
      const u = await planJoin(v4, [M4], { withdrawFirst: true })
      assert.deepEqual(u.withdrawn, [{ tokenAddress: M4, feeTokenMint: F.toBase58(), amount: 15n }])
      assert.deepEqual(
        (u.feeClaims ?? []).map((c) => [c.outcome, c.entries.map((e) => [e.owed, e.fate])]),
        [['folded', [[90n, 'kept']]]],
      )
      const ownerAta = ataOf(F, tokenOwner.publicKey)
      const ownerBefore = await balance(ownerAta)
      const r = await join(v4, [M4], { withdrawFirst: true })
      assert.equal(r.transactions.length, 1, 'the withdrawal and the fold land together')
      const ev = await landedFeeEvents(r)
      assert.deepEqual(
        ev.fee.map((e) =>
          e.kind === 'released' ? [e.release, entriesOf(e.entries), e.foldDrop ?? false] : [e.kind],
        ),
        [['folded', [[F.toBase58(), 90n]], false]],
      )
      assert.equal(await balance(vault), 90n, 'the held 90 stays for the collector')
      assert.equal(await balance(ownerAta), ownerBefore + 15n, 'the owner took only the free 15')
      assert.equal((await claimAccount(M4)).claim, null)
      // the collector takes the 90 through the member path
      await cct.withdrawPoolGroupMemberFeeTokens({
        ...v4.g,
        tokenAddress: M4,
        feeTokenAddress: F.toBase58(),
        recipient: v4.owner.publicKey.toBase58(),
        wallet: wallet(v4.owner),
      })
      assert.equal(await balance(ataOf(F, v4.owner.publicKey)), 90n)
      evidence('7 G18/fold', { refused: 'FeeClaimOpen', withdrawn: 15n, folded: 90n })
    })

    it('7 (G22): recipient and escrow frozen: the drain no-ops; another group drops the entry (escrow-frozen), the balance stays', async () => {
      const v5 = await group([F])
      const M5 = await memberToken()
      await join(v5, [M5])
      const vault = await pay(M5, F, 12n)
      const recipient = await ensureAta(F, v5.owner.publicKey)
      await freeze(recipient, F)
      await leave(v5, [M5])
      assert.deepEqual(entriesOf((await claimAccount(M5)).claim!.entries), [[F.toBase58(), 12n]])
      const escrow = await ensureAta(F, escrowOf(v5.g))
      await freeze(escrow, F)
      const ud = await planDrain(v5, M5)
      assert.deepEqual(
        ud.entries.map((e) => [e.outcome, e.reason]),
        [['unswept', 'RecipientFrozen']],
      )
      const before = (await claimAccount(M5)).raw
      const rd = await drain(v5, M5)
      assert.deepEqual(
        (await landedFeeEvents(rd)).fee.map((e) =>
          e.kind === 'unswept' ? [e.reason, e.side] : [e.kind],
        ),
        [['RecipientFrozen', 'destination']],
      )
      assert.ok(before?.equals((await claimAccount(M5)).raw!), 'the claim is unchanged')
      await cutOver(v5)
      const u = await planJoin(v2, [M5])
      assert.deepEqual(
        (u.feeClaims ?? []).map((c) => [c.outcome, c.entries.map((e) => [e.owed, e.fate])]),
        [['abandoned', [[12n, 'dropped']]]],
      )
      const r = await join(v2, [M5])
      const ev = await landedFeeEvents(r)
      assert.deepEqual(
        ev.fee.map((e) => (e.kind === 'released' ? [e.release, entriesOf(e.entries)] : [e.kind])),
        [['abandoned', [[F.toBase58(), 12n]]]],
      )
      const keys = await landedKeys(r.transactions.at(-1)!.hash)
      for (const k of [v5.g.poolGroupAddress, escrow.toBase58(), recipient.toBase58()])
        assert.ok(keys.includes(k), `${k} rode in the join`)
      assert.equal((await claimAccount(M5)).claim, null)
      assert.equal(await balance(vault), 12n, 'the 12 stays in the vault')
      evidence('7 G22', { dropped: 12n, reason: 'escrowFrozen' })
    })

    it('7 (G22b): escrow frozen but the recipient thawed: FeeClaimOpen; the drain pays the recipient, then the join lands', async () => {
      const v6 = await group([F])
      const M6 = await memberToken()
      await join(v6, [M6])
      await pay(M6, F, 12n)
      const recipient = await ensureAta(F, v6.owner.publicKey)
      await freeze(recipient, F)
      await leave(v6, [M6])
      const escrow = await ensureAta(F, escrowOf(v6.g))
      await freeze(escrow, F)
      await thaw(recipient, F)
      await cutOver(v6)
      const before = (await claimAccount(M6)).raw
      await assert.rejects(
        planJoin(v2, [M6]),
        isParam(
          'poolGroupMembers',
          new RegExp(`12 of ${F.toBase58()} still drainable.*FeeClaimOpen`),
        ),
      )
      assert.ok(before?.equals((await claimAccount(M6)).raw!))
      const rd = await drain(v6, M6)
      assert.deepEqual(
        (await landedFeeEvents(rd)).fee.map((e) =>
          e.kind === 'swept'
            ? [e.amount, e.recipient, e.toEscrow]
            : e.kind === 'released'
              ? [e.release]
              : [e.kind],
        ),
        [[12n, recipient.toBase58(), false], ['drained']],
      )
      assert.equal(await balance(recipient), 12n)
      const r = await join(v2, [M6])
      assert.ok((await landedFeeEvents(r)).names.includes('GroupMemberJoined'))
    })

    it('7 (D-pre, review 65): withdrawFirst withdraws an unlisted plain vault and leaves hooked and paused Token-2022 balances, reported', async () => {
      const M7 = await memberToken()
      const U = await createMint(conn(), feeAuth, feeAuth.publicKey, feeAuth.publicKey, 6)
      await pay(M7, U, 40n)
      // a Token-2022 fee mint with a TransferHook set, and a paused Pausable one
      const t22 = async (
        ext: ExtensionType,
        init: (mint: PublicKey) => ReturnType<typeof createInitializePausableConfigInstruction>,
      ) => {
        const k = Keypair.generate()
        const space = getMintLen([ext])
        const tx = new Transaction().add(
          SystemProgram.createAccount({
            fromPubkey: feeAuth.publicKey,
            newAccountPubkey: k.publicKey,
            space,
            lamports: await conn().getMinimumBalanceForRentExemption(space),
            programId: TOKEN_2022_PROGRAM_ID,
          }),
          init(k.publicKey),
          createInitializeMintInstruction(
            k.publicKey,
            6,
            feeAuth.publicKey,
            feeAuth.publicKey,
            TOKEN_2022_PROGRAM_ID,
          ),
        )
        await sendAndConfirmTransaction(conn(), tx, [feeAuth, k], { commitment: 'confirmed' })
        return k.publicKey
      }
      const H = await t22(ExtensionType.TransferHook, (m) =>
        createInitializeTransferHookInstruction(
          m,
          feeAuth.publicKey,
          Keypair.generate().publicKey,
          TOKEN_2022_PROGRAM_ID,
        ),
      )
      const P = await t22(ExtensionType.PausableConfig, (m) =>
        createInitializePausableConfigInstruction(m, feeAuth.publicKey, TOKEN_2022_PROGRAM_ID),
      )
      const vH = await pay(M7, H, 30n, TOKEN_2022_PROGRAM_ID)
      const vP = await pay(M7, P, 20n, TOKEN_2022_PROGRAM_ID)
      await pause(
        conn(),
        feeAuth,
        P,
        feeAuth,
        [],
        { commitment: 'confirmed' },
        TOKEN_2022_PROGRAM_ID,
      )
      const plain = await planJoin(v2, [M7])
      const why = (f: { reason: string }) =>
        f.reason.includes(U.toBase58())
          ? 'U'
          : f.reason.includes(H.toBase58())
            ? 'H'
            : f.reason.includes(P.toBase58())
              ? 'P'
              : '?'
      const unlisted = (r: typeof plain) =>
        r.findings
          .filter((f) => f.check === 'FEE_VAULT_UNLISTED')
          .map((f) => [
            why(f),
            /no withdrawal can move now/.test(f.reason),
            /MintTransferHook|MintPaused/.exec(f.reason)?.[0] ?? null,
          ])
          .sort((x, y) => String(x[0]).localeCompare(String(y[0])))
      evidence('7 D-pre without withdrawFirst', unlisted(plain))
      assert.deepEqual(plain.withdrawn, [])
      const u = await planJoin(v2, [M7], { withdrawFirst: true })
      assert.deepEqual(u.withdrawn, [{ tokenAddress: M7, feeTokenMint: U.toBase58(), amount: 40n }])
      assert.deepEqual(unlisted(plain), [
        ['H', true, 'MintTransferHook'],
        ['P', true, 'MintPaused'],
        ['U', false, null],
      ])
      // with withdrawFirst U is withdrawn (no warning left for it); H and P stay reported
      assert.deepEqual(unlisted(u), [
        ['H', true, 'MintTransferHook'],
        ['P', true, 'MintPaused'],
      ])
      const r = await join(v2, [M7], { withdrawFirst: true })
      assert.ok((await landedFeeEvents(r)).names.includes('GroupMemberJoined'))
      assert.deepEqual(r.withdrawn, u.withdrawn)
      assert.equal(await balance(vaultOf(M7, U)), 0n)
      assert.equal(await balance(ataOf(U, tokenOwner.publicKey)), 40n)
      assert.equal(await balance(vH), 30n, 'the hooked balance stays in the vault')
      assert.equal(await balance(vP), 20n, 'the paused balance stays in the vault')
      evidence('7 D-pre landed', { withdrawn: r.withdrawn, left: { hooked: 30n, paused: 20n } })
    })

    // ── 8 ─────────────────────────────────────────────────────────────────────────────────────
    it('8 (RB-4): a join batch with claims: 8 members, each with a frozen vault and an escrow-frozen entry', async () => {
      const cct = cctOf(local)
      const b1 = await group([F, F2])
      const ms: string[] = []
      for (let i = 0; i < 8; i++) ms.push(await memberToken())
      await join(b1, ms)
      const recipientF2 = await ensureAta(F2, b1.owner.publicKey)
      await freeze(recipientF2, F2)
      for (const [i, m] of ms.entries()) {
        await freeze(await pay(m, F, 10n + BigInt(i)), F)
        await pay(m, F2, 20n + BigInt(i))
      }
      const left = await leave(b1, ms)
      const recorded = (await landedFeeEvents(left)).fee.filter((e) => e.kind === 'recorded')
      assert.equal(recorded.length, 8, 'eight claims recorded')
      evidence('8 leave', { txs: left.transactions.length, recorded: recorded.length })
      const escrowF2 = await ensureAta(F2, escrowOf(b1.g))
      await freeze(escrowF2, F2)
      await cutOver(b1)
      const u = await planJoin(v2, ms)
      const perTx = u.transactions.map((t) => ({
        members: t.tokenAddresses.length,
        keys: new Set(
          t.instructions.flatMap((ix) => [
            ix.programId.toBase58(),
            ...ix.keys.map((k) => k.pubkey.toBase58()),
          ]),
        ).size,
      }))
      evidence('8 plan', { txs: u.transactions.length, perTx })
      assert.ok(
        perTx.every((t) => t.keys + 1 <= 64),
        'every transaction within 64 locks',
      )
      assert.deepEqual(
        (u.feeClaims ?? []).map((c) => c.entries.map((e) => [e.fate])).flat(2),
        Array(16).fill('dropped'),
      )
      const r = await cct.joinPoolGroup({
        ...v2.g,
        poolGroupMembers: members(ms),
        expectedOwner: v2.owner.publicKey.toBase58(),
        wallet: wallet(tokenOwner),
      })
      const ev = await landedFeeEvents(r)
      const abandoned = ev.fee.filter((e) => e.kind === 'released' && e.release === 'abandoned')
      assert.equal(abandoned.length, 8)
      for (const [i, m] of ms.entries()) {
        const a = abandoned.find((e) => e.kind === 'released' && e.mint === m)
        assert.ok(a && a.kind === 'released')
        assert.deepEqual(entriesOf(a.entries), [
          [F.toBase58(), 10n + BigInt(i)],
          [F2.toBase58(), 20n + BigInt(i)],
        ])
        assert.equal((await claimAccount(m)).claim, null)
      }
      assert.equal(ev.names.filter((n) => n === 'GroupMemberJoined').length, 8)
      evidence('8 landed', {
        txs: r.transactions.length,
        membersPerTx: r.transactions.map((t) => t.tokenAddresses.length),
      })
    })

    // ── 9 ─────────────────────────────────────────────────────────────────────────────────────
    it("9: setPoolGroupFeeTokens warns DO NOT LIST when a member's pool owner is the freeze authority", async () => {
      const cct = cctOf(local)
      const v7 = await group([])
      const M9 = await memberToken()
      await join(v7, [M9])
      const FT = await createMint(conn(), feeAuth, feeAuth.publicKey, tokenOwner.publicKey, 6)
      const r = await cct.setPoolGroupFeeTokens({
        ...v7.g,
        feeTokens: [F.toBase58(), FT.toBase58()],
        wallet: wallet(v7.owner),
      })
      const warn = r.findings.filter((f) => f.check === 'FEE_TOKEN_FREEZE_AUTHORITY')
      evidence(
        '9 findings',
        warn.map((f) => f.reason.slice(0, 200)),
      )
      const ft = warn.find((f) => f.reason.includes(FT.toBase58()))
      assert.ok(
        ft && /^DO NOT LIST/.test(ft.reason) && ft.reason.includes(tokenOwner.publicKey.toBase58()),
        ft?.reason ?? 'no warning for FT',
      )
      const f = warn.find((x) => x.reason.includes(F.toBase58()))
      assert.ok(f && !/^DO NOT LIST/.test(f.reason), f?.reason ?? 'no warning for F')
      assert.ok(r.events?.some((e) => e.name === 'GroupFeeTokensSet'))
      const { registry } = await cct.getPoolGroup(v7.g)
      assert.deepEqual(registry?.feeTokens, [F.toBase58(), FT.toBase58()])
    })

    // ── 10 ────────────────────────────────────────────────────────────────────────────────────
    it('10 (A42): the RB-1 refusal on a driven lane; an identical write lands; route (i) assigns a named FEE policy and resyncs', async () => {
      const cct = cctOf(local)
      const dg = await drivenGroup(local, evm, { members: 1 })
      const mint = dg.mints[0]!
      const laneRef = {
        poolProgramAddress: prog(),
        tokenAddress: mint,
        remoteChainSelector: local.evm,
      }
      const base = {
        ...dg.group,
        tokenAddress: mint,
        remoteChainSelector: local.evm,
        getChain: evm.getChain,
      }
      await assert.rejects(
        cct.setPoolGroupMemberLaneInline({
          ...base,
          update: {
            kind: 'configV2',
            tokenTransferFeeConfig: {
              destGasOverhead: 300_000,
              destBytesOverhead: 224,
              finalityFeeUSDCents: 99,
              fastFinalityFeeUSDCents: 99,
              finalityTransferFeeBps: 100,
              fastFinalityTransferFeeBps: 100,
              isEnabled: true,
            },
          },
          wallet: wallet(dg.owner),
        }),
        isParam('update', /LaneGroupDriven.*assignPoolGroupMemberPolicies/),
      )
      // the lane's own fee sent back unchanged (review 65 i3)
      const current = await readTokenPoolChainConfigV2(
        local.chain,
        local.pool,
        new PublicKey(mint),
        local.evm,
        {
          fresh: true,
        },
      )
      assert.ok(current, 'the driven lane has a ChainConfigV2')
      const c = current.tokenTransferFeeConfig
      const same = await cct
        .setPoolGroupMemberLaneInline({
          ...base,
          update: {
            kind: 'configV2',
            tokenTransferFeeConfig: {
              isEnabled: c.isEnabled,
              fastFinalityTransferFeeBps: c.fastFinalityBpsFee,
              finalityTransferFeeBps: c.finalityBpsFee,
              fastFinalityFeeUSDCents: c.fastFinalityFee,
              finalityFeeUSDCents: c.finalityFee,
              destBytesOverhead: c.destBytesOverhead,
              destGasOverhead: c.destGasOverhead,
            },
          },
          wallet: wallet(dg.owner),
        })
        .then(
          (r) => `landed ${r.transactions.length}`,
          (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 400),
        )
      evidence('10 identical write', same)
      assert.match(same, /^landed/)
      const p = await cct.createPoolGroupPolicy({
        ...dg.group,
        recordTypes: ['fee', 'destOverhead'],
        wallet: wallet(dg.owner),
      })
      await cct.initPoolGroupPolicyChainRecord({
        ...dg.group,
        policyId: p.policyId,
        remoteChainSelector: local.evm,
        wallet: wallet(dg.owner),
      })
      for (const section of [
        { recordType: 'destOverhead' as const, destGasOverhead: 300_000, destBytesOverhead: 224 },
        {
          recordType: 'fee' as const,
          isEnabled: true,
          finalityFeeUSDCents: 25,
          fastFinalityFeeUSDCents: 40,
          finalityTransferFeeBps: 100,
          fastFinalityTransferFeeBps: 100,
        },
      ])
        await cct.editPoolGroupPolicyChainRecord({
          ...dg.group,
          policyId: p.policyId,
          remoteChainSelector: local.evm,
          section,
          detachFromPolicyDefault: true,
          wallet: wallet(dg.owner),
        })
      const before = await cct.getPoolGroupLane(laneRef)
      const a = await cct.assignPoolGroupMemberPolicies({
        ...dg.group,
        policyType: 'fee',
        policyId: p.policyId,
        tokenAddresses: [mint],
        getChain: evm.getChain,
        wallet: wallet(dg.owner),
      })
      const lane = await cct.getPoolGroupLane(laneRef)
      evidence('10 route (i)', {
        txs: a.transactions.length,
        events: a.events?.map((e) => e.name),
        feeBefore: before.typeSource?.fee,
        feeAfter: lane.typeSource?.fee,
      })
      const fee = lane.typeSource?.fee
      assert.ok(fee?.kind === 'policy', 'FEE from the named policy')
      assert.equal(fee.policyId, p.policyId)
    })
  },
)

// ── 1 ─────────────────────────────────────────────────────────────────────────────────────────
describe(
  'case 1: the stage probe (2i-f binary 2i-d, upgraded in place to 2i-g)',
  { skip: !hasLocal2i() || !existsSync(POOL_2IF_SO), timeout: 900_000 },
  () => {
    let local: Local2i
    const dumpSha = () => {
      const dir = mkdtempSync(join(tmpdir(), 'dump-'))
      try {
        const out = join(dir, 'p.so')
        execFileSync(
          'solana',
          ['program', 'dump', '-u', local.rpcUrl, local.pool.toBase58(), out],
          { stdio: 'pipe' },
        )
        return createHash('sha256').update(readFileSync(out)).digest('hex')
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    }
    before(async () => {
      local = await startLocal2i({
        rpcPort: 19_680,
        poolSo: POOL_2IF_SO,
        poolSha256: POOL_2IF_SHA256,
      })
    })
    after(() => stopAll(local))
    it('1: e92b2cc probes 2i-d; after an in-place upgrade to f227fc7 it probes 2i-g', async () => {
      const a = await poolGroupProgramStage(local.chain, local.pool)
      const shaA = dumpSha()
      await local.upgradePool(POOL_GROUPS_2I_SO)
      const b = await poolGroupProgramStage(local.chain, local.pool)
      const shaB = dumpSha()
      evidence('1', { before: { stage: a, dump: shaA }, after: { stage: b, dump: shaB } })
      assert.equal(shaA, POOL_2IF_SHA256)
      assert.equal(a, '2i-d')
      assert.equal(shaB, POOL_GROUPS_2I_SHA256)
      assert.equal(b, '2i-g')
    })
  },
)
