/**
 * S9b units (S9 §5.1, the S9b rows): the program's Token-2022 TLV walk (with the m7 zero-type vector)
 * and the fee-mint filter, the leave's sweep prediction (every branch of `Sweep::one`), the join's
 * and leave's accounts per listed token, the membership guards (one group per mint, the left slot,
 * the make-fail stop list), the join's vault rule, the token pause on the 64-byte slot, the unlink's
 * pause guard, bind paging, outcomes read from events, and the S9a review fixes. Vectors are ported
 * from the program's Rust tests at c8169a8 where they exist (named in each case).
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { BN } from '@coral-xyz/anchor'
import {
  ExtensionType,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  getAssociatedTokenAddressSync,
  getExtensionTypes,
} from '@solana/spl-token'
import {
  type AccountInfo,
  Keypair,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
} from '@solana/web3.js'

import { CCIPTransactionNotFoundError } from '../../../errors/index.ts'
import { CCTParamsInvalidError } from '../../errors.ts'
import type { PoolGroupChainConfigV2, PoolGroupStateTail } from './accounts.ts'
import { type PoolGroupEvent, landedPoolGroupEvents } from './events.ts'
import { bindOutcomes, bindPages, laneStoppedByPause } from './operations/bind-members.ts'
import {
  FEE_TOKEN_FORBIDDEN_EXTENSIONS,
  TOKEN_2022_ACCOUNT,
  TOKEN_2022_EXTENSIONS,
  TOKEN_2022_MINT,
  feeTokenRefusal,
  joinListedMetas,
  leaveListedMetas,
  listedFeeVault,
  missingListedFeeVaults,
  ownerMustFail,
  predictSweep,
  recipientAtaCreations,
  requireFeeTokenList,
  token2022Extension,
} from './operations/fee-tokens.ts'
import { providerDroppedFinding } from './operations/hook-writes.ts'
import { unlinkBlockingPause } from './operations/lanes.ts'
import { mergeCreateRuns } from './operations/lifecycle.ts'
import {
  leftGroupOf,
  membershipStops,
  requireNotMemberElsewhere,
  requireStopsAcknowledged,
} from './operations/member-slots.ts'
import {
  joinNeedsDecimals,
  judgedWithPreludes,
  leaveOutcomes,
  requireJoinVaults,
  takenSlotFindings,
} from './operations/membership.ts'
import { existingRegistry, registryView } from './operations/token-membership.ts'
import { type MintFacts, planTokenPause } from './operations/token-pause.ts'
import { fittedItems } from './operations/write-common.ts'
import { roleTable } from './roles.test.helpers.ts'
import { POOL_GROUP_ROLES } from './types.ts'

const PROGRAM = new PublicKey('22P6h4QV5wswBX63KCncFGctC9dyVRMjykBBDdhwXjg7')
const key = (n: number) => new PublicKey(Buffer.alloc(32, n))
const G = key(1)
const OTHER = key(2)
const MINT = key(3)
const FEE = key(4)
const RECIPIENT = key(5)

/** A Token-2022 mint or account with `extensions` (type, value), laid out as the program does (`token_2022`). */
function token2022(accountType: number, extensions: [number, number[]][], initialized = true) {
  const data = Buffer.alloc(165)
  if (initialized) data[45] = 1
  const parts: Buffer[] = [data, Buffer.from([accountType])]
  for (const [kind, value] of extensions) {
    const head = Buffer.alloc(4)
    head.writeUInt16LE(kind, 0)
    head.writeUInt16LE(value.length, 2)
    parts.push(head, Buffer.from(value))
  }
  return Buffer.concat(parts)
}
const info = (owner: PublicKey, data: Buffer, lamports = 1): AccountInfo<Buffer> => ({
  owner,
  data,
  lamports,
  executable: false,
})
const splMint = () => {
  const d = Buffer.alloc(82)
  d[45] = 1
  return info(TOKEN_PROGRAM_ID, d)
}
/** An SPL token account: amount @64, state @108. */
function tokenAccount(owner: PublicKey, amount: bigint, state = 1, extra?: Buffer) {
  const d = Buffer.alloc(165)
  d.writeBigUInt64LE(amount, 64)
  d[108] = state
  return info(owner, extra ? Buffer.concat([d, extra]) : d)
}
const isParam = (param: string, text?: RegExp) => (e: unknown) =>
  e instanceof CCTParamsInvalidError && e.context.param === param && (!text || text.test(e.message))

describe('S9b: the program Token-2022 TLV walk and the fee-mint filter', () => {
  it('fee_token_extension_filter: harmless extensions pass, each of the six is refused by name', () => {
    assert.equal(feeTokenRefusal(splMint()), null)
    const harmless = token2022(TOKEN_2022_MINT, [
      [1, Array(108).fill(0)],
      [18, Array(64).fill(0)],
    ])
    assert.equal(feeTokenRefusal(info(TOKEN_2022_PROGRAM_ID, harmless)), null)
    for (const name of FEE_TOKEN_FORBIDDEN_EXTENSIONS) {
      const data = token2022(TOKEN_2022_MINT, [
        [18, Array(64).fill(0)],
        [TOKEN_2022_EXTENSIONS[name], [0, 0, 0, 0]],
      ])
      assert.match(feeTokenRefusal(info(TOKEN_2022_PROGRAM_ID, data)) ?? '', new RegExp(name))
    }
  })

  it('an account (type 2) is not a mint; a truncated TLV stops the scan; uninitialized and foreign mints are refused', () => {
    const account = token2022(TOKEN_2022_ACCOUNT, [[14, Array(64).fill(0)]])
    assert.equal(token2022Extension(account, TOKEN_2022_MINT, 14), null)
    const truncated = token2022(TOKEN_2022_MINT, [[26, Array(33).fill(0)]]).subarray(0, -1)
    assert.equal(token2022Extension(truncated, TOKEN_2022_MINT, 26), null)
    assert.match(feeTokenRefusal(info(TOKEN_2022_PROGRAM_ID, account)) ?? '', /not an initialized/)
    const uninit = Buffer.alloc(82)
    assert.match(feeTokenRefusal(info(TOKEN_PROGRAM_ID, uninit)) ?? '', /not an initialized/)
    assert.match(feeTokenRefusal(info(SystemProgram.programId, splMint().data)) ?? '', /not an/)
    assert.match(feeTokenRefusal(null) ?? '', /does not exist/)
  })

  it('token_2022_extension_values: the memo and pause flags are read from the values', () => {
    const memo = token2022(TOKEN_2022_ACCOUNT, [[8, [1]]])
    assert.deepEqual([...token2022Extension(memo, TOKEN_2022_ACCOUNT, 8)!], [1])
    const pause = Array(33).fill(0)
    pause[32] = 1
    const paused = token2022(TOKEN_2022_MINT, [[26, pause]])
    assert.equal(token2022Extension(paused, TOKEN_2022_MINT, 26)![32], 1)
    assert.equal(token2022Extension(paused, TOKEN_2022_MINT, 8), null)
  })

  it('m7: a zero-type entry before a forbidden extension stops the program walk (accepted); spl-token reads past it', () => {
    const data = token2022(TOKEN_2022_MINT, [
      [0, [0, 0]],
      [TOKEN_2022_EXTENSIONS.TransferHook, Array(64).fill(0)],
    ])
    // the program's walk (and so the SDK's) stops at type 0: no forbidden extension, accepted
    assert.equal(token2022Extension(data, TOKEN_2022_MINT, 14), null)
    assert.equal(feeTokenRefusal(info(TOKEN_2022_PROGRAM_ID, data)), null)
    // spl-token's helper reads past the zero entry and sees the hook: the two disagree (Q9)
    const tlv = data.subarray(166)
    assert.ok(getExtensionTypes(tlv).includes(ExtensionType.TransferHook))
  })

  it('requireFeeTokenList: at most 4 on 2h (12 on 2i, S11), no default key, each once', () => {
    requireFeeTokenList('op', [key(1), key(2), key(3), key(4)], 4)
    assert.throws(
      () => requireFeeTokenList('op', [key(1), key(2), key(3), key(4), key(5)], 4),
      isParam('feeTokens', /TooManyGroupFeeTokens/),
    )
    assert.throws(
      () => requireFeeTokenList('op', [PublicKey.default], 4),
      isParam('feeTokens[0]', /InvalidFeeToken/),
    )
    assert.throws(
      () => requireFeeTokenList('op', [key(1), key(1)], 4),
      isParam('feeTokens[1]', /twice/),
    )
  })
})

describe('S9b: the leave sweep prediction (Sweep::one)', () => {
  const vaultPda = key(9)
  const base = (feeMintInfo: AccountInfo<Buffer> | null, inMint: boolean, over = {}) => {
    const program = feeMintInfo?.owner ?? TOKEN_PROGRAM_ID
    return {
      feeMint: FEE,
      feeMintInfo,
      tokenProgram: program,
      vault: getAssociatedTokenAddressSync(FEE, vaultPda, true, program),
      vaultInfo: tokenAccount(program, 100n),
      recipient: getAssociatedTokenAddressSync(FEE, RECIPIENT, true, program),
      recipientInfo: tokenAccount(program, 0n),
      feeVaultPda: vaultPda,
      recipientWallet: RECIPIENT,
      inMint,
      byGroupAdmin: false,
      ...over,
    }
  }

  it('moves a funded vault; nothing for an absent or empty vault, no recipient, a closed mint', () => {
    assert.deepEqual(predictSweep(base(splMint(), true)).kind, 'moved')
    assert.equal(predictSweep(base(splMint(), true, { vaultInfo: null })).kind, 'nothing')
    assert.equal(
      predictSweep(base(splMint(), true, { vaultInfo: tokenAccount(TOKEN_PROGRAM_ID, 0n) })).kind,
      'nothing',
    )
    assert.equal(
      predictSweep(base(splMint(), true, { recipientWallet: PublicKey.default })).kind,
      'nothing',
    )
    assert.equal(predictSweep(base(null, false)).kind, 'nothing')
  })

  it('owner_must_fail_only_on_the_member_mints_gates: a frozen vault fails the owner on its mint, skips on a listed token and for an admin', () => {
    const frozen = { vaultInfo: tokenAccount(TOKEN_PROGRAM_ID, 100n, 2) }
    const owner = predictSweep(base(splMint(), true, frozen))
    assert.ok(owner.kind === 'refused' && owner.error === 'MemberFeesFrozen')
    assert.equal(predictSweep(base(splMint(), false, frozen)).kind, 'unswept')
    assert.equal(
      predictSweep(base(splMint(), true, { ...frozen, byGroupAdmin: true })).kind,
      'unswept',
    )
    assert.equal(ownerMustFail('RecipientRequiresMemo', true), false)
    assert.equal(ownerMustFail('VaultFrozen', true), true)
    assert.equal(ownerMustFail('VaultFrozen', false), false)
  })

  it('gates in order: frozen recipient, memo recipient (a skip on every path), paused mint, hook with and without a program', () => {
    const t22 = (ext: [number, number[]][]) => info(TOKEN_2022_PROGRAM_ID, token2022(1, ext))
    const frozenRecipient = predictSweep(
      base(splMint(), false, { recipientInfo: tokenAccount(TOKEN_PROGRAM_ID, 0n, 2) }),
    )
    assert.ok(frozenRecipient.kind === 'unswept' && frozenRecipient.reason === 'RecipientFrozen')
    const memoTail = Buffer.concat([Buffer.from([2]), Buffer.from([8, 0, 1, 0, 1])])
    const memo = predictSweep(
      base(t22([]), true, {
        recipientInfo: tokenAccount(TOKEN_2022_PROGRAM_ID, 0n, 1, memoTail),
      }),
    )
    assert.ok(memo.kind === 'unswept' && memo.reason === 'RecipientRequiresMemo')
    const pause = Array(33).fill(0)
    pause[32] = 1
    const paused = predictSweep(base(t22([[26, pause]]), false))
    assert.ok(paused.kind === 'unswept' && paused.reason === 'MintPaused')
    const hook = Array(64).fill(0)
    assert.equal(predictSweep(base(t22([[14, hook]]), false)).kind, 'moved')
    hook[40] = 7
    const hooked = predictSweep(base(t22([[14, hook]]), true))
    assert.ok(hooked.kind === 'refused' && hooked.gate === 'MintTransferHook')
  })

  it('poc_listed_sweep_wrong_token_program_skips_funded_vault: B1 refuses a token program other than the mint owner', () => {
    const p = predictSweep(base(splMint(), false, { tokenProgram: TOKEN_2022_PROGRAM_ID }))
    assert.ok(p.kind === 'refused' && p.error === 'InvalidInputs')
  })

  it('a recipient created in the same transaction is frozen only under a frozen DefaultAccountState', () => {
    const t22 = info(TOKEN_2022_PROGRAM_ID, token2022(1, [[6, [2]]]))
    const p = predictSweep(base(t22, false, { recipientInfo: null }))
    assert.ok(p.kind === 'unswept' && p.reason === 'RecipientFrozen')
    assert.equal(predictSweep(base(splMint(), false, { recipientInfo: null })).kind, 'moved')
  })
})

describe('S9b: the accounts per listed fee token', () => {
  const listed = [
    { mint: FEE, info: splMint() },
    { mint: key(6), info: info(TOKEN_2022_PROGRAM_ID, token2022(1, [])) },
  ]
  it('join: +2 per listed token (fee mint, vault under its owner program), read-only', () => {
    const metas = joinListedMetas(PROGRAM, MINT, listed)
    assert.equal(metas.length, 4)
    assert.ok(metas[0]!.pubkey.equals(FEE) && !metas[0]!.isWritable)
    assert.ok(metas[1]!.pubkey.equals(listedFeeVault(PROGRAM, MINT, FEE, TOKEN_PROGRAM_ID)))
    assert.ok(metas[3]!.pubkey.equals(listedFeeVault(PROGRAM, MINT, key(6), TOKEN_2022_PROGRAM_ID)))
    assert.ok(metas.every((m) => !m.isWritable))
  })
  it("leave: +4 per listed token (mint, its owner program, vault w, the recipient's account w)", () => {
    const metas = leaveListedMetas(PROGRAM, MINT, listed, RECIPIENT)
    assert.equal(metas.length, 8)
    assert.ok(metas[5]!.pubkey.equals(TOKEN_2022_PROGRAM_ID))
    assert.ok(
      metas[7]!.pubkey.equals(
        getAssociatedTokenAddressSync(key(6), RECIPIENT, true, TOKEN_2022_PROGRAM_ID),
      ),
    )
    assert.ok(metas[6]!.isWritable && metas[7]!.isWritable)
    // no recipient set: the vault stands in (the program never checks it then)
    const none = leaveListedMetas(PROGRAM, MINT, listed, PublicKey.default)
    assert.ok(none[3]!.pubkey.equals(none[2]!.pubkey))
  })
  it('gate 40 finding 4: the join creates the missing vaults of the listed fee tokens (the Router pays fee receipts there)', async () => {
    const existing = listedFeeVault(PROGRAM, MINT, FEE, TOKEN_PROGRAM_ID)
    const chain = {
      connection: {
        getMultipleAccountsInfo: async (keys: PublicKey[]) =>
          keys.map((k) => (k.equals(existing) ? splMint() : null)),
      },
    } as unknown as Parameters<typeof missingListedFeeVaults>[0]
    const payer = Keypair.generate().publicKey
    const created = await missingListedFeeVaults(
      chain,
      PROGRAM,
      payer,
      [MINT],
      [
        ...listed,
        // the member's own mint (its in-mint vault is created apart) and a closed mint: none
        { mint: MINT, info: splMint() },
        { mint: key(7), info: info(SystemProgram.programId, Buffer.alloc(0)) },
      ],
    )
    const ixs = created.get(MINT.toBase58()) ?? []
    // FEE's vault exists; key(6) (Token-2022) is created idempotently under its owner program
    assert.equal(ixs.length, 1)
    // review G2-8: the Router's `vault_ata` (ccip-common seed.rs:80-95, qualifier = the pool's
    // mint): the ATA, under the fee mint's token program, of PDA[b"fee_vault", mint] of the pool
    const [vaultAuthority] = PublicKey.findProgramAddressSync(
      [Buffer.from('fee_vault'), MINT.toBuffer()],
      PROGRAM,
    )
    const want = getAssociatedTokenAddressSync(key(6), vaultAuthority, true, TOKEN_2022_PROGRAM_ID)
    assert.ok(ixs[0]!.keys[1]!.pubkey.equals(want))
    assert.ok(ixs[0]!.keys[2]!.pubkey.equals(vaultAuthority))
    assert.deepEqual([...ixs[0]!.data], [1])
  })
  it('review G2-3: a join of 3 members x 4 listed fee tokens, or 1 x 12 (no vaults), plans transactions within the 64-entry instruction trace', async () => {
    const { createAssociatedTokenAccountIdempotentInstruction } = await import('@solana/spl-token')
    const { oneTransactionChecks, packPoolGroupTransactions } = await import('./packer.ts')
    const { joinPackOptions } = await import('./operations/membership.ts')
    const { poolGroupPdas } = await import('./accounts.ts')
    const payer = Keypair.generate().publicKey
    const run = async (mints: PublicKey[], feeMints: PublicKey[], prefunded = false) => {
      // the Router's `vault_ata` (ccip-common seed.rs): PDA[b"fee_vault", mint] of the pool, its ATA
      const vaultOf = (mint: PublicKey, fee: PublicKey) =>
        getAssociatedTokenAddressSync(
          fee,
          PublicKey.findProgramAddressSync([Buffer.from('fee_vault'), mint.toBuffer()], PROGRAM)[0],
          true,
          TOKEN_PROGRAM_ID,
        )
      const create = (mint: PublicKey, fee: PublicKey) =>
        createAssociatedTokenAccountIdempotentInstruction(
          payer,
          vaultOf(mint, fee),
          PublicKey.findProgramAddressSync([Buffer.from('fee_vault'), mint.toBuffer()], PROGRAM)[0],
          fee,
          TOKEN_PROGRAM_ID,
        )
      // per member: its in-mint vault, then the 4 listed vaults
      const prelude = new Map(
        mints.map((m) => [m.toBase58(), [create(m, m), ...feeMints.map((f) => create(m, f))]]),
      )
      const inMint = new Set(mints.map((m) => vaultOf(m, m).toBase58()))
      const vaults = new Set(
        [...prelude.values()].flat().map((ix) => ix.keys[1]!.pubkey.toBase58()),
      )
      const memberKeys = mints.map((m) => poolGroupPdas.groupMember(PROGRAM, m))
      const join = (chunk: { mint: PublicKey }[]) =>
        new TransactionInstruction({
          programId: PROGRAM,
          keys: chunk.map((l) => ({
            pubkey: poolGroupPdas.groupMember(PROGRAM, l.mint),
            isSigner: false,
            isWritable: true,
          })),
          data: Buffer.alloc(40),
        })
      const conn = {
        // with `prefunded`, every vault address already holds lamports (a system account)
        getMultipleAccountsInfo: async (keys: PublicKey[]) =>
          keys.map((k) =>
            prefunded && vaults.has(k.toBase58())
              ? {
                  lamports: 1,
                  owner: SystemProgram.programId,
                  data: Buffer.alloc(0),
                  executable: false,
                }
              : null,
          ),
        getRecentPrioritizationFees: async () => [],
        getSlot: async () => 1,
        simulateTransaction: async () => ({
          context: { slot: 1 },
          value: { err: null, logs: [], unitsConsumed: 50_000, returnData: null },
        }),
      }
      const chain = { connection: conn, logger: { debug() {}, info() {}, warn() {}, error() {} } }
      const parsed = { payer, program: PROGRAM } as never
      const checks = await oneTransactionChecks({
        operation: 'joinPoolGroup',
        chain: chain as never,
        payer,
        items: [],
      })
      const items = await fittedItems(
        'joinPoolGroup',
        chain as never,
        parsed,
        mints.map((mint) => ({ mint })),
        async (chunk) => join(chunk),
        {
          describe: () => 'the member',
          checks,
          simulate: false,
          ...joinPackOptions(
            PROGRAM,
            prelude,
            new Map(),
            inMint,
            new Set(memberKeys.map((k) => k.toBase58())),
          ),
          createdPdasOf: (chunk) => chunk.map((l) => poolGroupPdas.groupMember(PROGRAM, l.mint)),
        },
      )
      const { transactions } = await packPoolGroupTransactions({
        operation: 'joinPoolGroup',
        chain: chain as never,
        payer,
        items,
      })
      // the runtime's trace (64 entries): each top-level instruction; an idempotent creation's
      // CPIs (spl-associated-token-account 8.0.0 `process_create_associated_token_account`:
      // `GetAccountDataSize`, `InitializeImmutableOwner`, `InitializeAccount3`, and
      // `tools/account.rs` `create_pda_account`: `create_account`, or on an address holding
      // lamports `transfer` + `allocate` + `assign`); the join's 2 per member (State tail rent,
      // event) + 1 (registry growth) and 1 per member PDA it creates (`create_pda_account`)
      const ata = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL'
      for (const tx of transactions) {
        const trace = tx.instructions.reduce((n, ix) => {
          if (ix.programId.toBase58() === ata) return n + 1 + 3 + (prefunded ? 3 : 1)
          if (!ix.programId.equals(PROGRAM)) return n + 1
          const members = ix.keys.filter((k) => memberKeys.some((m) => m.equals(k.pubkey))).length
          return n + 1 + 2 * members + 1 + members
        }, 0)
        assert.ok(trace <= 64, `a transaction of ${trace} trace entries`)
      }
      // every creation is sent, and every member joins
      const sent = transactions.flatMap((t) => t.instructions)
      assert.equal(
        sent.filter((ix) => ix.programId.toBase58() === ata).length,
        mints.length * (1 + feeMints.length),
      )
      assert.equal(
        sent.filter((ix) => ix.programId.equals(PROGRAM)).flatMap((ix) => ix.keys).length,
        mints.length,
      )
      // review G2-3: the join is simulated, and judged, after only the in-mint vaults (a listed
      // vault may be absent: `require_listed_vault_empty`)
      const joins = items.filter((i) => i.instructions.some((ix) => ix.programId.equals(PROGRAM)))
      for (const j of joins)
        for (const ix of j.simulateAfter ?? []) assert.ok(inMint.has(ix.keys[1]!.pubkey.toBase58()))
      judgedWithPreludes(items, PROGRAM, inMint).forEach((group, i) => {
        const moved = group.slice(0, group.length - joins[i]!.instructions.length)
        for (const ix of moved) assert.ok(inMint.has(ix.keys[1]!.pubkey.toBase58()))
      })
      return joins
    }
    // (a) 3 members x 4 listed tokens, 5 creations a member (5 entries each when created): two
    // members fit one join (10 x 5 + the join 1 + 2 x 2 + 1 + 2 PDAs = 58), the third its own
    const a = await run([key(31), key(32), key(33)], [key(41), key(42), key(43), key(44)])
    assert.equal(a.length, 2)
    // (b) 1 member x 12 listed tokens: 13 creations (78 entries) go first over two transactions;
    // the join is simulated after its in-mint vault only
    const b = await run(
      [key(34)],
      Array.from({ length: 12 }, (_, i) => key(50 + i)),
    )
    assert.equal(b.length, 1)
    assert.equal(b[0]!.simulateAfter?.length, 1)
    // review R3 nit: every vault address pre-funded (7 entries a creation): two members would
    // take 2 x 35 + 8 = 78 entries, so each joins alone, still within 64
    assert.equal(
      (await run([key(35), key(36), key(37)], [key(41), key(42), key(43), key(44)], true)).length,
      3,
    )
    // and 1 x 12 pre-funded: 13 creations of 7 entries go first, at most 9 a transaction
    assert.equal(
      (
        await run(
          [key(38)],
          Array.from({ length: 12 }, (_, i) => key(70 + i)),
          true,
        )
      ).length,
      1,
    )
  })
  it('gate 40 round 2 (item 15): the judged leave carries only the recipient creations its moving sweeps need', () => {
    const recipients = Array.from({ length: 13 }, (_, i) => key(40 + i))
    const creations = recipientAtaCreations(
      Keypair.generate().publicKey,
      RECIPIENT,
      recipients.map((mint) => ({ mint, owner: TOKEN_PROGRAM_ID })),
    )
    const leave = new TransactionInstruction({
      programId: PROGRAM,
      keys: [],
      data: Buffer.alloc(8),
    })
    const items = [
      { tokenAddresses: [MINT.toBase58()], instructions: creations },
      { tokenAddresses: [MINT.toBase58()], instructions: [leave] },
    ]
    const moving = getAssociatedTokenAddressSync(recipients[3]!, RECIPIENT, true, TOKEN_PROGRAM_ID)
    const [judged] = judgedWithPreludes(items, PROGRAM, new Set([moving.toBase58()]))
    assert.equal(judged!.length, 2)
    assert.ok(judged![0]!.keys[1]!.pubkey.equals(moving))
    assert.equal(judged![1], leave)
  })
  it('m2: one recipient ATA creation per fee mint, deduplicated; none without a recipient or for a closed mint', () => {
    const ixs = recipientAtaCreations(Keypair.generate().publicKey, RECIPIENT, [
      { mint: MINT, owner: TOKEN_PROGRAM_ID },
      { mint: FEE, owner: TOKEN_PROGRAM_ID },
      { mint: FEE, owner: TOKEN_PROGRAM_ID },
      { mint: key(7), owner: SystemProgram.programId },
    ])
    assert.equal(ixs.length, 2)
    assert.deepEqual(
      recipientAtaCreations(key(8), PublicKey.default, [{ mint: MINT, owner: TOKEN_PROGRAM_ID }]),
      [],
    )
  })
})

/** A 64-byte slot as the decoder reports it. */
const slot = (
  o: Partial<Extract<PoolGroupStateTail, { layout: 'group64' }>>,
): PoolGroupStateTail => ({
  layout: 'group64',
  group: G.toBase58(),
  pausedOutbound: false,
  pausedInbound: false,
  member: false,
  left: false,
  memberIndex: 0,
  linkedLaneCount: 0,
  assignmentEpoch: 0,
  leftAt: 0n,
  suffixBytes: 0,
  ...o,
})

/** A decoded lane of MINT. */
function lane(
  selector: bigint,
  ext: Partial<NonNullable<PoolGroupChainConfigV2['ext']>> | null,
): PoolGroupChainConfigV2 {
  return {
    version: ext ? 2 : 1,
    remoteChainSelector: selector,
    mint: MINT.toBase58(),
    ext:
      ext &&
      ({
        poolGroupAddress: null,
        pausedOutbound: false,
        pausedInbound: false,
        groupDriven: false,
        memberIndex: 0,
        memberCounted: false,
        ...ext,
      } as never),
  } as PoolGroupChainConfigV2
}

describe('S9b: membership guards (invariant M, the left slot, the make-fail stops)', () => {
  it('MintIsMemberOfOtherGroup only for a member slot of another group', () => {
    requireNotMemberElsewhere('op', 'p', MINT, { layout: 'none' }, G)
    requireNotMemberElsewhere('op', 'p', MINT, slot({ member: true }), G)
    requireNotMemberElsewhere('op', 'p', MINT, slot({ group: OTHER.toBase58(), left: true }), G)
    assert.throws(
      () =>
        requireNotMemberElsewhere(
          'op',
          'p',
          MINT,
          slot({ group: OTHER.toBase58(), member: true }),
          G,
        ),
      isParam('p', /MintIsMemberOfOtherGroup/),
    )
    assert.equal(leftGroupOf(slot({ group: OTHER.toBase58(), left: true }), G), OTHER.toBase58())
    // a rejoin of the group the mint left needs no proof
    assert.equal(leftGroupOf(slot({ left: true }), G), null)
  })

  it('membershipStops: rule 1 standalone, 2 other group, 4 uncounted hand-linked, 5 driven of another index', () => {
    const stops = membershipStops(
      MINT,
      [
        lane(1n, null),
        lane(2n, { poolGroupAddress: OTHER.toBase58() }),
        lane(3n, { poolGroupAddress: G.toBase58() }),
        lane(4n, { poolGroupAddress: G.toBase58(), memberCounted: true }),
        lane(5n, { poolGroupAddress: G.toBase58(), groupDriven: true, memberIndex: 9 }),
        lane(6n, { poolGroupAddress: G.toBase58(), groupDriven: true, memberIndex: 4 }),
        lane(7n, { poolGroupAddress: G.toBase58() }),
      ],
      G,
      4,
      new Set([7n]),
    )
    assert.deepEqual(
      stops.map((s) => [s.key.remoteChainSelector, s.rule]),
      [
        [1n, 1],
        [2n, 2],
        [3n, 4],
        [5n, 5],
      ],
    )
  })

  it('requireStopsAcknowledged: paused lanes need nothing; live ones listed; the list is exact', () => {
    const k = (s: bigint) => ({ tokenAddress: MINT.toBase58(), remoteChainSelector: s })
    const stops = [
      { key: k(1n), rule: 1 as const, paused: false },
      { key: k(2n), rule: 2 as const, paused: true },
    ]
    assert.throws(
      () => requireStopsAcknowledged('op', 'acknowledgeStoppedLanes', 'the join', stops, []),
      isParam('acknowledgeStoppedLanes', /MemberLaneNotLinked/),
    )
    assert.deepEqual(
      requireStopsAcknowledged('op', 'acknowledgeStoppedLanes', 'the join', stops, [k(1n)]),
      [k(1n), k(2n)],
    )
    assert.throws(
      () =>
        requireStopsAcknowledged('op', 'acknowledgeStoppedLanes', 'the join', stops, [
          k(1n),
          k(3n),
        ]),
      isParam('acknowledgeStoppedLanes', /does not stop: the list is exact/),
    )
  })

  it('joinNeedsDecimals: only a member that lists remote tokens (group 3 deviation 1)', () => {
    assert.equal(joinNeedsDecimals({ chains: new Map() }), false)
    assert.equal(
      joinNeedsDecimals({ chains: new Map([[1n, { token: Buffer.alloc(32), decimals: 18 }]]) }),
      true,
    )
  })

  it('requireJoinVaults: a funded vault needs withdrawFirst; a frozen funded one blocks with "thaw first"', () => {
    const v = (amount: bigint, frozen = false) => ({
      tokenAddress: MINT.toBase58(),
      feeTokenMint: FEE.toBase58(),
      amount,
      frozen,
    })
    assert.deepEqual(requireJoinVaults('op', [v(0n), v(0n, true)], false), [])
    assert.throws(
      () => requireJoinVaults('op', [v(5n)], false),
      isParam('withdrawFirst', /FeeVaultNotEmpty/),
    )
    assert.deepEqual(requireJoinVaults('op', [v(5n)], true), [
      { tokenAddress: MINT.toBase58(), feeTokenMint: FEE.toBase58(), amount: 5n },
    ])
    assert.throws(
      () => requireJoinVaults('op', [v(5n, true)], true),
      isParam('poolGroupMembers', /thaw the vault first/),
    )
  })

  it("a join or bind that takes another group's paused slot warns that its token pause drops", () => {
    const f = takenSlotFindings(
      [
        { mint: MINT, tail: slot({ group: OTHER.toBase58(), pausedOutbound: true }) },
        { mint: key(8), tail: slot({ pausedOutbound: true }) },
      ],
      G,
    )
    assert.equal(f.length, 1)
    assert.match(f[0]!.reason, /rule 2/)
  })
})

describe('S9b: the token pause on the 64-byte slot', () => {
  const owner = key(11)
  const authority = key(12)
  const group = {
    owner: authority,
    roles: roleTable(Object.fromEntries(POOL_GROUP_ROLES.map((r) => [r, []]))),
    version: 3,
  }
  const facts = (held: MintFacts['held'], o: Partial<MintFacts> = {}): MintFacts => ({
    mint: MINT,
    state: key(13),
    owner,
    held,
    proof: null,
    lanes: [],
    ...o,
  })
  const pause = [{ direction: 'both' as const, paused: true }]

  it('MintIsMemberOfOtherGroup: a bound member of another group, owner or not', () => {
    assert.throws(
      () =>
        planTokenPause(
          'op',
          group,
          G,
          authority,
          [facts({ group: OTHER.toBase58(), flags: [false, false], member: true })],
          pause,
          [owner],
          '2h',
        ),
      isParam('tokenAddresses[0]', /MintIsMemberOfOtherGroup/),
    )
  })

  it('N2: a left slot of another group moves only with the owner and that group cut over; the proof is the left group', () => {
    const left = { group: OTHER.toBase58(), flags: [false, false] as const, left: true }
    assert.throws(
      () =>
        planTokenPause(
          'op',
          group,
          G,
          authority,
          [facts(left, { leftCutOver: true })],
          pause,
          [],
          '2h',
        ),
      isParam('tokenAddresses[0]', /TokenPauseNoRelationship|co-sign/),
    )
    assert.throws(
      () =>
        planTokenPause(
          'op',
          group,
          G,
          authority,
          [facts(left, { leftCutOver: false })],
          pause,
          [owner],
          '2h',
        ),
      isParam('tokenAddresses[0]', /cut over first/),
    )
    const ok = planTokenPause(
      'op',
      group,
      G,
      authority,
      [facts(left, { leftCutOver: true })],
      pause,
      [owner],
      '2h',
    )
    assert.ok(ok.entries[0]![0]!.proof.equals(OTHER))
  })

  it("the group's own slot (a bound member) keeps its membership and needs no proof", () => {
    const ok = planTokenPause(
      'op',
      group,
      G,
      authority,
      [facts({ group: G.toBase58(), flags: [false, false], member: true })],
      [
        { direction: 'outbound', paused: true },
        { direction: 'inbound', paused: true },
      ],
      [],
      '2h',
    )
    assert.equal(ok.entries.flat().length, 2)
  })
})

describe('S9b: exits under a group pause, detach, bind paging', () => {
  const record = (o: Record<string, boolean> = {}) =>
    ({ record: { groupPaused: false, pausedOutbound: false, pausedInbound: false, ...o } }) as never
  it('unlinkBlockingPause: group, chain, lane, then the token pause of this group only', () => {
    assert.equal(
      unlinkBlockingPause({ groupChain: record(), ext: null } as never, { layout: 'none' }, G),
      null,
    )
    assert.match(
      unlinkBlockingPause(
        { groupChain: record({ groupPaused: true }) } as never,
        { layout: 'none' },
        G,
      )!,
      /group pause/,
    )
    assert.match(
      unlinkBlockingPause(
        { groupChain: record({ pausedInbound: true }) } as never,
        { layout: 'none' },
        G,
      )!,
      /chain/,
    )
    assert.match(
      unlinkBlockingPause(
        { groupChain: record(), ext: { pausedOutbound: true } } as never,
        { layout: 'none' },
        G,
      )!,
      /lane/,
    )
    assert.match(
      unlinkBlockingPause({ groupChain: record() } as never, slot({ pausedInbound: true }), G)!,
      /token/,
    )
    assert.equal(
      unlinkBlockingPause(
        { groupChain: record() } as never,
        slot({ group: OTHER.toBase58(), pausedInbound: true }),
        G,
      ),
      null,
    )
  })
  it('laneStoppedByPause: both ways only', () => {
    assert.equal(
      laneStoppedByPause({ groupChain: record({ pausedOutbound: true }) } as never, null),
      false,
    )
    assert.equal(
      laneStoppedByPause(
        { groupChain: record({ pausedOutbound: true, pausedInbound: true }) } as never,
        null,
      ),
      true,
    )
    assert.equal(
      laneStoppedByPause({ groupChain: record() } as never, { outbound: true, inbound: true }),
      true,
    )
  })
  it('M3 bindPages: every lane in one page when it fits, else greedy pages', async () => {
    assert.deepEqual(await bindPages([1, 2, 3], async () => true), [[1, 2, 3]])
    assert.deepEqual(await bindPages([1, 2, 3], async (p) => p.length <= 2), [[1, 2], [3]])
    assert.deepEqual(await bindPages([], async () => true), [[]])
    await assert.rejects(
      bindPages([1], async () => false),
      isParam('budget'),
    )
  })
})

describe('S9b: outcomes read from the landed events', () => {
  const ev = (name: string, data: Record<string, unknown>, index = 0) =>
    ({ name, data, index }) as unknown as PoolGroupEvent
  it('the leave: moved and unswept from the events; a difference from the prediction warns', () => {
    const predicted = [
      {
        tokenAddress: MINT.toBase58(),
        sweeps: [
          { feeTokenMint: MINT.toBase58(), outcome: 'moved' as const, amount: 10n },
          { feeTokenMint: FEE.toBase58(), outcome: 'nothing' as const, amount: 0n },
        ],
      },
    ]
    const out = leaveOutcomes(
      [
        ev('MemberFeesWithdrawn', {
          group: G,
          mint: MINT,
          feeTokenMint: MINT,
          amount: new BN(10),
          recipient: RECIPIENT,
        }),
        ev('MemberFeesUnswept', {
          group: G,
          mint: MINT,
          feeTokenMint: FEE,
          amount: new BN(3),
          reason: { vaultFrozen: {} },
        }),
      ],
      G,
      predicted,
    )
    assert.deepEqual(
      out.extra.sweeps![0]!.sweeps.map((s) => [s.outcome, s.amount]),
      [
        ['moved', 10n],
        ['unswept', 3n],
      ],
    )
    assert.equal(out.findings.length, 1)
    assert.match(out.findings[0]!.reason, /landed as unswept 3, predicted nothing 0/)
  })
  it('the bind: a paged member sums its GroupMemberBound counts', () => {
    const out = bindOutcomes(
      [
        ev('GroupMemberBound', { group: G, mint: MINT, memberIndex: 4, lanesCounted: 30 }),
        ev('GroupMemberBound', { group: G, mint: MINT, memberIndex: 4, lanesCounted: 18 }),
      ],
      G,
      [{ tokenAddress: MINT.toBase58(), memberIndex: 0, lanesCounted: 48, newTail: true }],
    )
    assert.deepEqual(out.extra.bound, [
      { tokenAddress: MINT.toBase58(), memberIndex: 4, lanesCounted: 48, newTail: true },
    ])
  })
})

describe('S9b: S9a review fixes', () => {
  it('major 4: a lamport-only registry PDA (system-owned, no data) is no registry', () => {
    const donated = info(SystemProgram.programId, Buffer.alloc(0), 5_000)
    assert.equal(existingRegistry(donated, PROGRAM), null)
    assert.equal(registryView(donated, key(20), PROGRAM), null)
    assert.equal(existingRegistry(null, PROGRAM), null)
    const owned = info(PROGRAM, Buffer.alloc(82))
    assert.equal(existingRegistry(owned, PROGRAM), owned)
  })

  it('major 1: createPoolGroup keeps every run’s transactions, events and findings', () => {
    const run = (n: number, follow: boolean) =>
      ({
        poolGroupAddress: `g${n}`,
        poolGroupId: `id${n}`,
        resumed: false,
        transactions: [{ hash: `h${n}`, tokenAddresses: [] }],
        events: [{ name: `E${n}`, data: {}, index: 0 }],
        findings: [
          {
            check: 'LANE_UNREADABLE',
            severity: 'warning',
            tokenAddress: '',
            remoteChainSelector: 0n,
            reason: `f${n}`,
          },
        ],
        affectedLanes: [],
        goingLive: [],
        ...(follow && { followUps: [{ operation: 'createPoolGroup', reason: 'more' }] }),
      }) as never
    const merged = mergeCreateRuns('createPoolGroup', [run(1, true), run(2, false)])
    assert.deepEqual(
      merged.transactions.map((t) => t.hash),
      ['h1', 'h2'],
    )
    assert.deepEqual(
      merged.events!.map((e) => e.name),
      ['E1', 'E2'],
    )
    assert.deepEqual(
      merged.findings.map((f) => f.reason),
      ['f1', 'f2'],
    )
    assert.equal(merged.poolGroupAddress, 'g1')
    assert.equal(merged.followUps, undefined)
  })

  it('major 2: a record not served yet is retried; reads keep transaction order; a lasting failure is EVENTS_UNREAD', async () => {
    let tries = 0
    const chain = {
      getTransaction: async (hash: string) => {
        if (hash === 'late' && tries++ < 1) throw new CCIPTransactionNotFoundError(hash)
        if (hash === 'never') throw new CCIPTransactionNotFoundError(hash)
        return { logs: [] } as never
      },
    }
    const out = await landedPoolGroupEvents(chain, PROGRAM, ['a', 'late', 'b', 'c', 'd', 'never'], {
      maxAttempts: 2,
      initialDelayMs: 1,
    })
    assert.equal(tries, 2)
    assert.equal(out.findings.length, 1)
    assert.equal(out.findings[0]!.check, 'EVENTS_UNREAD')
    assert.match(out.findings[0]!.reason, /never/)
  })

  it('minor: an omitted providesPoolData that turns a provider off warns (PROVIDER_DROPPED)', () => {
    assert.equal(
      providerDroppedFinding(0x81, true, 0x01, 'the group default')!.check,
      'PROVIDER_DROPPED',
    )
    assert.equal(providerDroppedFinding(0x81, false, 0x01, 'x'), null)
    assert.equal(providerDroppedFinding(0x01, true, 0x01, 'x'), null)
    assert.equal(providerDroppedFinding(0x81, true, null, 'x'), null)
  })
})

describe('S9b: a prelude that does not fit with its entry goes first, on its own', () => {
  it('fittedItems splitPrelude: the split preludes are their own items, before the entries', async () => {
    const ix = (n: number) =>
      new TransactionInstruction({ programId: key(n), keys: [], data: Buffer.alloc(0) })
    // one instruction per transaction: an entry with its prelude never fits, alone it does
    const checks = {
      fits: async (items: { instructions: unknown[] }[]) =>
        items.flatMap((i) => i.instructions).length <= 1,
      tooHeavy: async () => false,
    }
    const items = await fittedItems(
      'op',
      {} as never,
      { payer: key(1) } as never,
      [1, 2],
      async () => ix(9),
      {
        describe: (e) => `entry ${e}`,
        tokenAddressesOf: (chunk) => chunk.map(String),
        preludeOf: (chunk) => chunk.map((e) => ix(20 + e)),
        splitPrelude: () => true,
        simulate: false,
        checks,
      },
    )
    assert.deepEqual(
      items.map((i) => i.instructions.map((x) => x.programId.toBase58())),
      [[key(21).toBase58()], [key(22).toBase58()], [key(9).toBase58()], [key(9).toBase58()]],
    )
    await assert.rejects(
      fittedItems('op', {} as never, { payer: key(1) } as never, [1], async () => ix(9), {
        describe: (e) => `entry ${e}`,
        preludeOf: (chunk) => chunk.map((e) => ix(20 + e)),
        simulate: false,
        checks,
      }),
      isParam('budget', /does not fit a transaction alone/),
    )
  })
})
