/**
 * SDK stage 2i-g (program chainlink-ccip-solana `f227fc7`, design 60, implementation 61 with fix
 * rounds 1-3, review 62-B §5 and Recheck 1 R5): the fee claim of a former group (NM1). Unit level
 * only; the fork run exercises the program.
 */

import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { describe, it } from 'node:test'

import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  getAssociatedTokenAddressSync,
} from '@solana/spl-token'
import {
  type AccountInfo,
  type VersionedTransaction,
  Keypair,
  PublicKey,
  SYSVAR_CLOCK_PUBKEY,
} from '@solana/web3.js'

import '../../../all-chains.ts'
import { parseSolanaLogs } from '../../../solana/utils.ts'
import { CCTDataDecodeError, CCTParamsInvalidError } from '../../errors.ts'
import { deriveTokenPoolConfigPda, deriveTokenPoolFeeVaultPda } from '../programs/token-pool.ts'
import {
  OWNER as B1_OWNER,
  POOL_OWNER as B1_POOL_OWNER,
  base,
  groupAccounts,
  put,
} from './__tests__/b1-fixtures.ts'
import { chainFrom, ownedState, programIxs, upsertOf } from './__tests__/member-list-fixtures.ts'
import { poolGroupPdas, poolGroupsCoder } from './accounts.ts'
import { decodePoolGroupEvents } from './events.ts'
import {
  type PoolGroupFeeClaim,
  FEE_CLAIM_HEADER_LEN,
  decodeFeeClaim,
  drainStep,
  encodeFeeClaim,
  feeClaimLen,
  mintFreezeAuthority,
  planJoinClaim,
  readPoolGroupFeeClaimEvents,
  unsweptSide,
  withdrawableAmount,
} from './fee-claim.ts'
import {
  type Accounts,
  GROUP,
  MINT,
  PROGRAM,
  SEPOLIA,
  STATE,
  account,
  bn,
  chainWith,
  clockData,
  disc,
  encodeType,
} from './fixtures.test.helpers.ts'
import {
  POOL_GROUP_FEE_CLAIM_OPERATIONS,
  drainOutcomes,
  planDrainEntry,
} from './operations/fee-claim-exits.ts'
import {
  joinClaimFindings,
  leaveFeeClaim,
  leaveResidue,
  planJoinClaims,
  requireFreeFeeAmount,
  requireJoinClaimsSettle,
} from './operations/fee-claims.ts'
import { freezeAuthorityFindings } from './operations/fee-tokens.ts'
import { sameFields } from './operations/member-admin.ts'
import {
  MAX_JOIN_TRAILING_PER_MEMBER,
  POOL_GROUP_MEMBERSHIP_OPERATIONS,
  joinTrailing,
  preJoinWithdrawGate,
  requireJoinTrailingCap,
  requireJoinVaults,
} from './operations/membership.ts'
import { POOL_GROUP_PROGRAM_ERROR_RECOVERY, poolGroupProgramError } from './program-errors.ts'
import { POOL_GROUPS_PROGRAM_IDL, poolGroupProgramStage } from './program.ts'
import { roleTable } from './roles.test.helpers.ts'

const SYSVAR_OWNER = new PublicKey('Sysvar1111111111111111111111111111111111111')
const key = () => Keypair.generate().publicKey
const OWNER = key()
const COLLECTOR = key()
const POOL_OWNER = key()
const RECIPIENT = key()
const RENT_PAYER = key()
const OLD_GROUP = key()
const F = key() // a listed fee token
const H = key() // a delisted / unlisted fee token
const PDA = deriveTokenPoolFeeVaultPda(PROGRAM, MINT)

/** An SPL mint (82 bytes), initialized, with an optional freeze authority. */
function mintData(freeze?: PublicKey): Buffer {
  const d = Buffer.alloc(82)
  d[44] = 6
  d[45] = 1
  if (freeze) {
    d.writeUInt32LE(1, 46)
    freeze.toBuffer().copy(d, 50)
  }
  return d
}
/** An SPL token account (165 bytes). */
function tokenAccount(mint: PublicKey, owner: PublicKey, amount: bigint, frozen = false): Buffer {
  const d = Buffer.alloc(165)
  mint.toBuffer().copy(d, 0)
  owner.toBuffer().copy(d, 32)
  d.writeBigUInt64LE(amount, 64)
  d[108] = frozen ? 2 : 1
  return d
}
const ata = (mint: PublicKey, owner: PublicKey) =>
  getAssociatedTokenAddressSync(mint, owner, true, TOKEN_PROGRAM_ID)
const info = (data: Buffer, owner: PublicKey = TOKEN_PROGRAM_ID): AccountInfo<Buffer> => ({
  data,
  owner,
  lamports: 1,
  executable: false,
})

const claimOf = (
  group: PublicKey,
  entries: [PublicKey, bigint][],
  rentPayer = RENT_PAYER,
): PoolGroupFeeClaim => ({
  address: PDA.toBase58(),
  bump: 254,
  mint: MINT.toBase58(),
  poolGroupAddress: group.toBase58(),
  rentPayer: rentPayer.toBase58(),
  leftAt: 1_800_000_000n,
  entries: entries.map(([f, owed]) => ({ feeTokenMint: f.toBase58(), owed })),
})

const groupData = (opts: { recipient?: PublicKey; version?: number } = {}) =>
  account(
    'Group',
    encodeType('Group', (v) => {
      Object.assign(v, {
        version: opts.version ?? 3,
        owner: OWNER,
        maxBpsFee: 1000,
        chainSelectors: [bn(SEPOLIA)],
        roles: roleTable({ FEE_COLLECTOR_ROLE: [COLLECTOR] }),
      })
      Object.assign(v.admin as object, { feeRecipient: opts.recipient ?? PublicKey.default })
    }),
  )

/** Simulations succeed; `getSlot` and the rent are served. */
function chainOf(a: Accounts, features: '2i-g' | '2i-d' | '2i' = '2i-g') {
  const chain = chainWith(a, {
    features,
    getProgramAccounts: async () => [],
    simulate: async (_tx: VersionedTransaction) => ({
      context: { slot: 0 },
      value: { err: null, logs: [], unitsConsumed: 20_000, returnData: null },
    }),
  })
  Object.assign(chain.connection, {
    getSlot: async () => 100,
    getMinimumBalanceForRentExemption: async (len: number) => (128 + len) * 6960,
  })
  return chain
}

describe('S11 2i-g: the stage', () => {
  it('a 2i-g program (f227fc7) probes 2i-g; a 2i-d program stays 2i-d', async () => {
    assert.equal(await poolGroupProgramStage(chainOf(new Map(), '2i-g'), PROGRAM), '2i-g')
    assert.equal(await poolGroupProgramStage(chainOf(new Map(), '2i-d'), PROGRAM), '2i-d')
  })

  it('the vendored IDL carries the 2i-g variants, events and errors 6218-6222', () => {
    const exit = POOL_GROUPS_PROGRAM_IDL.types.find((t) => t.name === 'GroupExitAction')!
    assert.deepEqual('variants' in exit.type ? exit.type.variants.map((v) => v.name) : [], [
      'FileNotice',
      'CloseNotice',
      'ReleaseLeftSlot',
      'SweepFeeClaim',
      'ReleaseFeeClaim',
      'WithdrawFeeEscrow',
    ])
    for (const e of ['FeeClaimRecorded', 'FeeClaimSwept', 'FeeClaimReleased'])
      assert.ok(
        POOL_GROUPS_PROGRAM_IDL.events.some((x) => x.name === e),
        e,
      )
    assert.deepEqual(
      [6218, 6219, 6220, 6221, 6222].map((c) => poolGroupProgramError(c).name),
      [
        'FeeClaimPending',
        'FeeClaimOpen',
        'FeeClaimInvalid',
        'FeeClaimRecordMissing',
        'FeeVaultNotWritable',
      ],
    )
  })

  it('names 6218-6222 with remedies; a join InvalidInputs / FeeTokenVaultMissing says the layout changed (RB-7)', () => {
    for (const n of [
      'FeeClaimPending',
      'FeeClaimOpen',
      'FeeClaimInvalid',
      'FeeClaimRecordMissing',
      'FeeVaultNotWritable',
    ] as const)
      assert.ok(POOL_GROUP_PROGRAM_ERROR_RECOVERY[n], n)
    assert.match(poolGroupProgramError(6222).text, /writable.*older than stage 2i-g/)
    const joinLogs = [`Program log: Instruction: JoinGroup`]
    const invalid = POOL_GROUPS_PROGRAM_IDL.errors.find((e) => e.name === 'InvalidInputs')!.code
    const missing = POOL_GROUPS_PROGRAM_IDL.errors.find(
      (e) => e.name === 'FeeTokenVaultMissing',
    )!.code
    assert.match(poolGroupProgramError(invalid, joinLogs).text, /per-member layout changed/)
    assert.match(poolGroupProgramError(missing, joinLogs).text, /5 accounts/)
    // elsewhere the generic text stays
    assert.doesNotMatch(poolGroupProgramError(invalid).text, /per-member layout/)
  })
})

describe('S11 2i-g: the FeeClaim and its rules (pure)', () => {
  it('decodes what the program encodes (header 115 B, 40 B per entry); refuses bad bytes (FeeClaimInvalid)', () => {
    const c = claimOf(GROUP, [
      [MINT, 25n],
      [F, 7n],
    ])
    const bytes = encodeFeeClaim(c)
    assert.equal(FEE_CLAIM_HEADER_LEN, 115)
    assert.equal(bytes.length, feeClaimLen(2))
    assert.equal(bytes.length, 195)
    // the discriminator is sha256("account:FeeClaim")[..8]
    assert.deepEqual(
      [...bytes.subarray(0, 8)],
      [...createHash('sha256').update('account:FeeClaim').digest().subarray(0, 8)],
    )
    assert.deepEqual(decodeFeeClaim(bytes, PDA.toBase58()), c)
    const bad = Buffer.from(bytes)
    bad[8] = 2
    const invalid = (e: unknown) =>
      e instanceof CCTDataDecodeError && /FeeClaimInvalid/.test(String(e.context.reason))
    assert.throws(() => decodeFeeClaim(bad, 'x'), invalid)
    assert.throws(() => decodeFeeClaim(bytes.subarray(0, 150), 'x'), invalid)
  })

  it('withdrawable: None = all that is free; the pre-2i-g error order; FeeClaimPending past the free part', () => {
    assert.deepEqual(withdrawableAmount(10n, 4n), { amount: 6n })
    assert.deepEqual(withdrawableAmount(4n, 4n), { refused: 'FeeClaimPending', free: 0n })
    assert.deepEqual(withdrawableAmount(0n, 0n), { refused: 'NoFeesToWithdraw', free: 0n })
    assert.deepEqual(withdrawableAmount(10n, 4n, 0n), {
      refused: 'InvalidFeeWithdrawAmount',
      free: 6n,
    })
    assert.deepEqual(withdrawableAmount(10n, 4n, 11n), {
      refused: 'InsufficientFeesToWithdraw',
      free: 6n,
    })
    assert.deepEqual(withdrawableAmount(10n, 4n, 7n), { refused: 'FeeClaimPending', free: 6n })
    assert.deepEqual(withdrawableAmount(10n, 4n, 6n), { amount: 6n })
  })

  it('drain_step moves held unless the source is gated (the clip is written back)', () => {
    assert.deepEqual(drainStep(12n, 8n, false), { moved: 8n, owedLeft: 0n })
    assert.deepEqual(drainStep(12n, 8n, true), { moved: 0n, owedLeft: 8n })
  })

  it('the freeze authority of a mint, and the unswept side of each reason', () => {
    assert.equal(mintFreezeAuthority(mintData()), null)
    assert.equal(mintFreezeAuthority(mintData(OWNER)), OWNER.toBase58())
    assert.deepEqual(
      [
        'VaultFrozen',
        'MintPaused',
        'MintTransferHook',
        'RecipientFrozen',
        'RecipientRequiresMemo',
      ].map(unsweptSide),
      ['source', 'source', 'source', 'destination', 'destination'],
    )
  })
})

describe('S11 2i-g: plan_join_claim mirrored (G18, G20, G22, G22b)', () => {
  const m = MINT.toBase58()
  const f = F.toBase58()
  const h = H.toBase58()
  const v = (frozen: boolean, balance: bigint) => ({ frozen, balance })
  const never = () => false
  const fates = (r: ReturnType<typeof planJoinClaim>) =>
    r.entries.map((e) => [e.feeTokenMint, e.fate])

  it('G18: a same-group fold keeps the mint and listed tokens; a delisted, unfrozen, non-empty entry blocks', () => {
    const c = claimOf(GROUP, [
      [MINT, 5n],
      [F, 3n],
      [H, 2n],
    ])
    const kept = (x: string) => x === m || x === f
    const r = planJoinClaim(c, true, kept, () => v(false, 9n), never)
    assert.deepEqual(fates(r), [
      [m, 'kept'],
      [f, 'kept'],
      [h, 'blocks'],
    ])
    assert.equal(r.blocks, true)
    // once H's vault is empty, the fold lands
    assert.equal(
      planJoinClaim(c, true, kept, (x) => v(false, x === h ? 0n : 9n), never).blocks,
      false,
    )
  })

  it('G20 a: another group, a frozen listed entry is dropped and the claim abandoned', () => {
    const c = claimOf(OLD_GROUP, [[F, 7n]])
    const r = planJoinClaim(
      c,
      false,
      () => true,
      () => v(true, 7n),
      never,
    )
    assert.deepEqual(fates(r), [[f, 'dropped']])
    assert.equal(r.blocks, false)
    assert.deepEqual(r.dropped, [{ feeTokenMint: f, owed: 7n }])
  })

  it("G20 c: the mint's own frozen entry is never dropped (it blocks); once empty it does not block", () => {
    const c = claimOf(OLD_GROUP, [[MINT, 25n]])
    assert.deepEqual(fates(planJoinClaim(c, false, never, () => v(true, 25n), never)), [
      [m, 'blocks'],
    ])
    assert.deepEqual(fates(planJoinClaim(c, false, never, () => v(true, 0n), never)), [
      [m, 'empty'],
    ])
  })

  it('a vault not shown blocks; an entry owed 0 is skipped', () => {
    const c = claimOf(OLD_GROUP, [
      [F, 7n],
      [H, 0n],
    ])
    const r = planJoinClaim(c, false, never, () => null, never)
    assert.deepEqual(fates(r), [[f, 'blocks']])
  })

  it('G22: escrow frozen and recipient gated drop an unfrozen funded non-mint entry; G22b: a usable recipient keeps it blocking', () => {
    const c = claimOf(OLD_GROUP, [
      [F, 12n],
      [MINT, 3n],
    ])
    const g22 = planJoinClaim(
      c,
      false,
      never,
      () => v(false, 12n),
      () => true,
    )
    assert.deepEqual(fates(g22), [
      [f, 'dropped'],
      [m, 'blocks'],
    ])
    assert.equal(g22.entries[0]!.dropReason, 'escrowFrozen')
    // fix round 3 (G22b): the recipient thawed, so a drain pays: no drop
    const g22b = planJoinClaim(
      c,
      false,
      never,
      () => v(false, 12n),
      () => false,
    )
    assert.deepEqual(fates(g22b), [
      [f, 'blocks'],
      [m, 'blocks'],
    ])
  })
})

describe('S11 2i-g: the join planner (accounts, refusals, warnings)', () => {
  const vaultF = ata(F, PDA)
  const vaultH = ata(H, PDA)
  const escrow = poolGroupPdas.feeEscrow(PROGRAM, OLD_GROUP)

  function joinAccounts(o: {
    hFrozen?: boolean
    escrowFrozen?: boolean
    recipientFrozen?: boolean
    hBalance?: bigint
  }) {
    const claim = claimOf(OLD_GROUP, [
      [F, 4n],
      [H, 12n],
    ])
    const a: Accounts = new Map([
      [PDA.toBase58(), { data: encodeFeeClaim(claim), owner: PROGRAM }],
      [F.toBase58(), { data: mintData(), owner: TOKEN_PROGRAM_ID }],
      [H.toBase58(), { data: mintData(OWNER), owner: TOKEN_PROGRAM_ID }],
      [OLD_GROUP.toBase58(), { data: groupData({ recipient: RECIPIENT }), owner: PROGRAM }],
      [vaultF.toBase58(), { data: tokenAccount(F, PDA, 0n), owner: TOKEN_PROGRAM_ID }],
      [
        vaultH.toBase58(),
        { data: tokenAccount(H, PDA, o.hBalance ?? 12n, o.hFrozen), owner: TOKEN_PROGRAM_ID },
      ],
      [
        ata(H, escrow).toBase58(),
        { data: tokenAccount(H, escrow, 0n, o.escrowFrozen), owner: TOKEN_PROGRAM_ID },
      ],
      [
        ata(H, RECIPIENT).toBase58(),
        { data: tokenAccount(H, RECIPIENT, 0n, o.recipientFrozen), owner: TOKEN_PROGRAM_ID },
      ],
    ])
    return a
  }
  const plan = (a: Accounts, listed: PublicKey[] = [F], shown: PublicKey[] = [vaultF]) =>
    planJoinClaims(
      'joinPoolGroup',
      chainOf(a),
      '2i-g',
      PROGRAM,
      { address: GROUP, feeRecipient: RECIPIENT, feeCollectors: [COLLECTOR.toBase58()] },
      listed,
      POOL_OWNER,
      [{ mint: MINT, shown }],
    )

  it('a frozen entry is dropped: the vault shown after the members, the rent payer writable; a warning names the freeze authority', async () => {
    const plans = await plan(joinAccounts({ hFrozen: true }))
    const p = plans.get(MINT.toBase58())!
    assert.deepEqual(
      p.entries.map((e) => e.fate),
      ['empty', 'dropped'],
    )
    // F's vault is among the member's own accounts (listed): not repeated
    assert.deepEqual(
      p.trailing.map((t) => [t.pubkey.toBase58(), t.isWritable]),
      [
        [vaultH.toBase58(), false],
        [RENT_PAYER.toBase58(), true],
      ],
    )
    requireJoinClaimsSettle('joinPoolGroup', plans)
    const [w] = joinClaimFindings(plans, [F], () => OWNER.toBase58())
    assert.equal(w?.check, 'FEE_CLAIM_DROPPED')
    assert.match(w!.reason, /no longer owed to the former group \(freeze authority/)
    // G20 d: the joining group lists H: FeeVaultNotEmpty while the vault stays frozen
    const [d] = joinClaimFindings(plans, [H], () => null)
    assert.match(d!.reason, /fails FeeVaultNotEmpty while that vault stays frozen with 12/)
  })

  it('G22: the escrow drop shows the claim group, its escrow and its recipient accounts', async () => {
    const plans = await plan(joinAccounts({ escrowFrozen: true, recipientFrozen: true }))
    const p = plans.get(MINT.toBase58())!
    assert.equal(p.entries[1]!.dropReason, 'escrowFrozen')
    assert.deepEqual(
      p.trailing.map((t) => t.pubkey.toBase58()),
      [vaultH, OLD_GROUP, ata(H, escrow), ata(H, RECIPIENT), RENT_PAYER].map((k) => k.toBase58()),
    )
  })

  it('review 65 i1: an unmigrated former group (version 2) gives no recipient, so no escrow drop (the entry blocks)', async () => {
    const a = joinAccounts({ escrowFrozen: true, recipientFrozen: true })
    a.set(OLD_GROUP.toBase58(), {
      data: groupData({ recipient: RECIPIENT, version: 2 }),
      owner: PROGRAM,
    })
    const p = (await plan(a)).get(MINT.toBase58())!
    assert.equal(p.entries[1]!.fate, 'blocks')
  })

  it('G22b: escrow frozen, recipient usable: FeeClaimOpen, naming the group, its collector and the drain/release', async () => {
    const plans = await plan(joinAccounts({ escrowFrozen: true }))
    assert.throws(
      () => requireJoinClaimsSettle('joinPoolGroup', plans),
      (e: unknown) =>
        e instanceof CCTParamsInvalidError &&
        /FeeClaimOpen/.test(e.message) &&
        e.message.includes(OLD_GROUP.toBase58()) &&
        /sweepPoolGroupFeeClaim/.test(e.message) &&
        /releasePoolGroupFeeClaim/.test(e.message),
    )
    // a blocked claim passes no rent payer
    assert.ok(!plans.get(MINT.toBase58())!.trailing.some((t) => t.pubkey.equals(RENT_PAYER)))
  })

  it('nothing before 2i-g, and nothing without a claim', async () => {
    const a = joinAccounts({})
    const none = await planJoinClaims(
      'joinPoolGroup',
      chainOf(a, '2i-d'),
      '2i-d',
      PROGRAM,
      { address: GROUP, feeRecipient: RECIPIENT, feeCollectors: [] },
      [],
      POOL_OWNER,
      [{ mint: MINT, shown: [] }],
    )
    assert.equal(none.size, 0)
    a.delete(PDA.toBase58())
    assert.equal((await plan(a)).size, 0)
  })

  it('the vault rule: a fold keeps up to held; withdrawFirst takes only the free part; a held part of another group never goes', () => {
    const vault = { tokenAddress: 'm', feeTokenMint: 'f', frozen: false }
    // fold: 10 in the vault, 4 held → 6 withdrawn
    assert.deepEqual(
      requireJoinVaults('j', [{ ...vault, amount: 10n, held: 4n, allowed: 4n }], true),
      [{ tokenAddress: 'm', feeTokenMint: 'f', amount: 6n }],
    )
    // fold, all held: nothing to withdraw, even frozen (no longer a refusal)
    assert.deepEqual(
      requireJoinVaults(
        'j',
        [{ ...vault, frozen: true, amount: 4n, held: 4n, allowed: 4n }],
        false,
      ),
      [],
    )
    // another group's held part
    assert.throws(
      () => requireJoinVaults('j', [{ ...vault, amount: 10n, held: 4n, allowed: 0n }], true),
      /owed to a former group \(FeeVaultNotEmpty\)/,
    )
    // without a claim, as before
    assert.throws(() => requireJoinVaults('j', [{ ...vault, amount: 3n }], false), /withdrawFirst/)
  })

  it('the trailing accounts: proofs first, each key once, writable wins', () => {
    const p = key()
    const t = joinTrailing(
      [p],
      [
        [
          { pubkey: p, isSigner: false, isWritable: false },
          { pubkey: RENT_PAYER, isSigner: false, isWritable: false },
        ],
        [{ pubkey: RENT_PAYER, isSigner: false, isWritable: true }],
      ],
    )
    assert.deepEqual(
      t.map((m) => [m.pubkey.toBase58(), m.isWritable]),
      [
        [p.toBase58(), false],
        [RENT_PAYER.toBase58(), true],
      ],
    )
  })
})

describe('S11 2i-g: the leave records a claim', () => {
  it('leaveResidue: what stays after the sweep, beyond a standing claim', () => {
    const existing = claimOf(GROUP, [[F, 3n]])
    assert.deepEqual(
      leaveResidue(existing, [
        { feeMint: MINT.toBase58(), exists: true, balance: 10n, moved: 10n },
        { feeMint: F.toBase58(), exists: true, balance: 8n, moved: 0n },
        { feeMint: H.toBase58(), exists: false, balance: 5n, moved: 0n },
      ]),
      [{ feeTokenMint: F.toBase58(), owed: 5n }],
    )
  })

  it('leaveFeeClaim: the rent of a new claim (pre-funded lamports count), the CU, the 26-entry cap', async () => {
    const chain = chainOf(new Map())
    const entry = [{ feeTokenMint: 'f', owed: 5n }]
    const c = await leaveFeeClaim('l', chain, 'm', null, null, entry)
    assert.ok(c)
    assert.deepEqual(
      [c.accountLength, c.rentLamports, c.computeUnits],
      [155, (128 + 155) * 6960, 12_400],
    )
    const pda = info(Buffer.alloc(0), PublicKey.default)
    const pre = await leaveFeeClaim('l', chain, 'm', null, pda, entry)
    assert.equal(pre?.rentLamports, (128 + 155) * 6960 - 1)
    assert.equal(await leaveFeeClaim('l', chain, 'm', null, null, []), null)
    const many = Array.from({ length: 27 }, (_, i) => ({ feeTokenMint: String(i), owed: 1n }))
    await assert.rejects(leaveFeeClaim('l', chain, 'm', null, null, many), /26/)
  })

  function leaveAccounts(): Accounts {
    const state = account(
      'State',
      encodeType('State', (v) => {
        v.version = 1
        Object.assign(v.config as object, {
          mint: MINT,
          decimals: 9,
          owner: POOL_OWNER,
          tokenProgram: TOKEN_PROGRAM_ID,
        })
      }),
    )
    const u32 = (n: number) => {
      const b = Buffer.alloc(4)
      b.writeUInt32LE(n)
      return b
    }
    const member = Buffer.concat([
      disc('GroupMember'),
      Buffer.from([1, 255]),
      GROUP.toBuffer(),
      MINT.toBuffer(),
      u32(0),
      u32(0),
      POOL_OWNER.toBuffer(),
      u32(0),
      u32(0),
    ])
    return new Map([
      [GROUP.toBase58(), { data: groupData(), owner: PROGRAM }],
      [SYSVAR_CLOCK_PUBKEY.toBase58(), { data: clockData(), owner: SYSVAR_OWNER }],
      [poolGroupPdas.groupMember(PROGRAM, MINT).toBase58(), { data: member, owner: PROGRAM }],
      [STATE.toBase58(), { data: state, owner: PROGRAM }],
      [MINT.toBase58(), { data: mintData(), owner: TOKEN_PROGRAM_ID }],
      [ata(MINT, PDA).toBase58(), { data: tokenAccount(MINT, PDA, 25n), owner: TOKEN_PROGRAM_ID }],
    ])
  }
  const leave = POOL_GROUP_MEMBERSHIP_OPERATIONS.closePoolGroupMembers
  const params = {
    poolProgramAddress: PROGRAM.toBase58(),
    poolGroupAddress: GROUP.toBase58(),
    payer: POOL_OWNER.toBase58(),
    tokenAddresses: [MINT.toBase58()],
    budget: { computeUnitPrice: 0 },
  }

  it('2i-g: a residue (no recipient: nothing moves) becomes a FeeClaim; the vault PDA is writable', async () => {
    const r = await leave.generate(chainOf(leaveAccounts()), params)
    const ix = r.transactions
      .flatMap((t) => t.instructions)
      .find((i) => i.programId.equals(PROGRAM))!
    const pda = ix.keys.find((k) => k.pubkey.equals(PDA))!
    assert.equal(pda.isWritable, true)
    assert.deepEqual(r.feeClaims, [
      {
        tokenAddress: MINT.toBase58(),
        entries: [{ feeTokenMint: MINT.toBase58(), owed: 25n }],
        accountLength: 155,
        rentLamports: (128 + 155) * 6960,
        computeUnits: 12_400,
      },
    ])
    assert.ok(r.findings.some((f) => f.check === 'FEE_CLAIM_OWED' && /stay owed to/.test(f.reason)))
  })

  it('2i: no claim is predicted, but the PDA is writable all the same (harmless before 2i-g)', async () => {
    const r = await leave.generate(chainOf(leaveAccounts(), '2i'), params)
    assert.equal(r.feeClaims, undefined)
    const ix = r.transactions
      .flatMap((t) => t.instructions)
      .find((i) => i.programId.equals(PROGRAM))!
    assert.equal(ix.keys.find((k) => k.pubkey.equals(PDA))!.isWritable, true)
  })
})

describe('S11 2i-g: the drain (planner and accounts)', () => {
  const escrow = poolGroupPdas.feeEscrow(PROGRAM, GROUP)
  const base = { feeMint: F, owed: 12n, mintInfo: info(mintData(), TOKEN_PROGRAM_ID) }
  const vaultOf = (n: bigint, frozen = false) => info(tokenAccount(F, PDA, n, frozen))

  it('moves held to the recipient (created when missing)', () => {
    const p = planDrainEntry(PDA, RECIPIENT, escrow, {
      ...base,
      vaultInfo: vaultOf(8n),
      recipientInfo: null,
      escrowInfo: null,
    })
    assert.equal(p.outcome, 'moved')
    assert.equal(p.amount, 8n)
    assert.equal(p.creates, true)
    assert.deepEqual(
      p.metas.map((m) => [m.pubkey.toBase58(), m.isWritable]),
      [
        [F.toBase58(), false],
        [TOKEN_PROGRAM_ID.toBase58(), false],
        [ata(F, PDA).toBase58(), true],
        [ata(F, RECIPIENT).toBase58(), true],
      ],
    )
  })

  it('a gated recipient sends to the escrow, with the recipient account as proof', () => {
    const p = planDrainEntry(PDA, RECIPIENT, escrow, {
      ...base,
      vaultInfo: vaultOf(12n),
      recipientInfo: info(tokenAccount(F, RECIPIENT, 0n, true)),
      escrowInfo: null,
    })
    assert.equal(p.outcome, 'moved')
    assert.equal(p.toEscrow, true)
    assert.equal(p.destination, ata(F, escrow).toBase58())
    assert.equal(p.proof?.toBase58(), ata(F, RECIPIENT).toBase58())
  })

  it('per-entry no-ops are predicted, not refused: a frozen escrow, a frozen vault, no recipient', () => {
    const frozenEscrow = planDrainEntry(PDA, RECIPIENT, escrow, {
      ...base,
      vaultInfo: vaultOf(12n),
      recipientInfo: info(tokenAccount(F, RECIPIENT, 0n, true)),
      escrowInfo: info(tokenAccount(F, escrow, 0n, true)),
    })
    assert.deepEqual(
      [frozenEscrow.outcome, frozenEscrow.reason, frozenEscrow.owedLeft],
      ['unswept', 'RecipientFrozen', 12n],
    )
    const frozenVault = planDrainEntry(PDA, RECIPIENT, escrow, {
      ...base,
      vaultInfo: vaultOf(5n, true),
      recipientInfo: null,
      escrowInfo: null,
    })
    assert.deepEqual(
      [frozenVault.outcome, frozenVault.reason, frozenVault.owedLeft],
      ['unswept', 'VaultFrozen', 5n],
    )
    const none = planDrainEntry(PDA, PublicKey.default, escrow, {
      ...base,
      vaultInfo: vaultOf(5n),
      recipientInfo: null,
      escrowInfo: null,
    })
    assert.deepEqual([none.outcome, none.reason], ['unswept', 'NoRecipient'])
    const empty = planDrainEntry(PDA, RECIPIENT, escrow, {
      ...base,
      vaultInfo: null,
      recipientInfo: null,
      escrowInfo: null,
    })
    assert.deepEqual([empty.outcome, empty.owedLeft], ['cleared', 0n])
    const closed = planDrainEntry(PDA, RECIPIENT, escrow, {
      ...base,
      mintInfo: null,
      vaultInfo: null,
      recipientInfo: null,
      escrowInfo: null,
    })
    assert.equal(closed.outcome, 'cleared')
  })

  function drainAccounts(): Accounts {
    const claim = claimOf(GROUP, [
      [F, 12n],
      [H, 3n],
    ])
    return new Map([
      [GROUP.toBase58(), { data: groupData({ recipient: RECIPIENT }), owner: PROGRAM }],
      [SYSVAR_CLOCK_PUBKEY.toBase58(), { data: clockData(), owner: SYSVAR_OWNER }],
      [PDA.toBase58(), { data: encodeFeeClaim(claim), owner: PROGRAM }],
      [F.toBase58(), { data: mintData(), owner: TOKEN_PROGRAM_ID }],
      [H.toBase58(), { data: mintData(), owner: TOKEN_PROGRAM_ID }],
      [ata(F, PDA).toBase58(), { data: tokenAccount(F, PDA, 12n), owner: TOKEN_PROGRAM_ID }],
      [ata(H, PDA).toBase58(), { data: tokenAccount(H, PDA, 3n, true), owner: TOKEN_PROGRAM_ID }],
      [
        ata(F, RECIPIENT).toBase58(),
        { data: tokenAccount(F, RECIPIENT, 0n), owner: TOKEN_PROGRAM_ID },
      ],
    ])
  }
  const ref = {
    poolProgramAddress: PROGRAM.toBase58(),
    poolGroupAddress: GROUP.toBase58(),
    budget: { computeUnitPrice: 0 },
  }

  it('sweepPoolGroupFeeClaim: the group_exit accounts in the program order; a gated entry stays owed (reported, not refused)', async () => {
    const r = await POOL_GROUP_FEE_CLAIM_OPERATIONS.sweepPoolGroupFeeClaim.generate(
      chainOf(drainAccounts()),
      {
        ...ref,
        payer: COLLECTOR.toBase58(),
        tokenAddress: MINT.toBase58(),
      },
    )
    const ix = r.transactions
      .flatMap((t) => t.instructions)
      .find((i) => i.programId.equals(PROGRAM))!
    const keys = ix.keys.map((k) => k.pubkey.toBase58())
    assert.deepEqual(
      keys.slice(0, 3),
      [GROUP, deriveTokenPoolConfigPda(PROGRAM, MINT), PDA].map((k) => k.toBase58()),
    )
    assert.equal(ix.keys[1]!.isWritable && ix.keys[2]!.isWritable, true)
    // after the 7 named accounts: 4 per entry, the rent payer, the ATA program, the wallet, the escrow
    assert.deepEqual(
      keys.slice(7),
      [
        F,
        TOKEN_PROGRAM_ID,
        ata(F, PDA),
        ata(F, RECIPIENT),
        H,
        TOKEN_PROGRAM_ID,
        ata(H, PDA),
        ata(H, RECIPIENT),
        RENT_PAYER,
        ASSOCIATED_TOKEN_PROGRAM_ID,
        RECIPIENT,
        poolGroupPdas.feeEscrow(PROGRAM, GROUP),
      ].map((k) => k.toBase58()),
    )
    assert.equal(poolGroupsCoder.instruction.decode(Buffer.from(ix.data))?.name, 'groupExit')
    assert.equal(ix.data[8], 3)
    assert.deepEqual(
      r.entries.map((e) => [e.outcome, e.owedLeft]),
      [
        ['moved', 0n],
        ['unswept', 3n],
      ],
    )
    assert.equal(r.settled, false)
    assert.ok(r.findings.some((f) => f.check === 'FEE_CLAIM_OWED'))
  })

  it('sweep and release refuse a claim of another group (FeeClaimRecordMissing); release needs FEE_COLLECTOR', async () => {
    const a = drainAccounts()
    a.set(PDA.toBase58(), { data: encodeFeeClaim(claimOf(OLD_GROUP, [[F, 1n]])), owner: PROGRAM })
    await assert.rejects(
      POOL_GROUP_FEE_CLAIM_OPERATIONS.sweepPoolGroupFeeClaim.generate(chainOf(a), {
        ...ref,
        payer: COLLECTOR.toBase58(),
        tokenAddress: MINT.toBase58(),
      }),
      /FeeClaimRecordMissing/,
    )
    await assert.rejects(
      POOL_GROUP_FEE_CLAIM_OPERATIONS.releasePoolGroupFeeClaim.generate(chainOf(drainAccounts()), {
        ...ref,
        payer: key().toBase58(),
        tokenAddress: MINT.toBase58(),
      }),
      /FEE_COLLECTOR_ROLE/,
    )
  })

  it('releasePoolGroupFeeClaim: the rent payer (w) after the named accounts', async () => {
    const r = await POOL_GROUP_FEE_CLAIM_OPERATIONS.releasePoolGroupFeeClaim.generate(
      chainOf(drainAccounts()),
      {
        ...ref,
        payer: COLLECTOR.toBase58(),
        tokenAddress: MINT.toBase58(),
      },
    )
    const ix = r.transactions
      .flatMap((t) => t.instructions)
      .find((i) => i.programId.equals(PROGRAM))!
    assert.equal(ix.data[8], 4)
    assert.equal(ix.keys[2]!.pubkey.toBase58(), PDA.toBase58())
    assert.deepEqual(
      ix.keys.slice(7).map((k) => [k.pubkey.toBase58(), k.isWritable]),
      [[RENT_PAYER.toBase58(), true]],
    )
    assert.deepEqual(
      r.entries.map((e) => e.owed),
      [12n, 3n],
    )
  })

  it('withdrawPoolGroupFeeEscrow: the escrow PDA as exit_notice; fee mint, program, escrow account (w), recipient (w)', async () => {
    const a = drainAccounts()
    const esc = poolGroupPdas.feeEscrow(PROGRAM, GROUP)
    a.set(ata(F, esc).toBase58(), { data: tokenAccount(F, esc, 9n), owner: TOKEN_PROGRAM_ID })
    const dest = key()
    const r = await POOL_GROUP_FEE_CLAIM_OPERATIONS.withdrawPoolGroupFeeEscrow.generate(
      chainOf(a),
      {
        ...ref,
        payer: COLLECTOR.toBase58(),
        feeTokenAddress: F.toBase58(),
        recipient: dest.toBase58(),
      },
    )
    const ix = r.transactions
      .flatMap((t) => t.instructions)
      .find((i) => i.programId.equals(PROGRAM))!
    assert.equal(ix.data[8], 5)
    assert.equal(ix.keys[2]!.pubkey.toBase58(), esc.toBase58())
    assert.deepEqual(
      ix.keys.slice(7).map((k) => [k.pubkey.toBase58(), k.isWritable]),
      [
        [F.toBase58(), false],
        [TOKEN_PROGRAM_ID.toBase58(), false],
        [ata(F, esc).toBase58(), true],
        [ata(F, dest).toBase58(), true],
      ],
    )
    assert.equal(r.amount, 9n)
    await assert.rejects(
      POOL_GROUP_FEE_CLAIM_OPERATIONS.withdrawPoolGroupFeeEscrow.generate(chainOf(a), {
        ...ref,
        payer: COLLECTOR.toBase58(),
        feeTokenAddress: F.toBase58(),
        recipient: dest.toBase58(),
        amount: 10n,
      }),
      /InsufficientFeesToWithdraw/,
    )
  })
})

describe('S11 2i-g: events', () => {
  const tag = (n: string) => createHash('sha256').update(`event:${n}`).digest().subarray(0, 8)
  const u64 = (v: bigint) => {
    const b = Buffer.alloc(8)
    b.writeBigUInt64LE(v)
    return b
  }
  const entries = (xs: [PublicKey, bigint][]) => {
    const n = Buffer.alloc(4)
    n.writeUInt32LE(xs.length)
    return Buffer.concat([n, ...xs.flatMap(([k, v]) => [k.toBuffer(), u64(v)])])
  }
  const released = (kind: number, xs: [PublicKey, bigint][]) =>
    Buffer.concat([
      tag('FeeClaimReleased'),
      Buffer.from([kind]),
      GROUP.toBuffer(),
      MINT.toBuffer(),
      entries(xs),
    ])
  const unswept = (reason: number) =>
    Buffer.concat([
      tag('MemberFeesUnswept'),
      GROUP.toBuffer(),
      MINT.toBuffer(),
      F.toBuffer(),
      u64(5n),
      Buffer.from([reason]),
    ])
  const swept = Buffer.concat([
    tag('FeeClaimSwept'),
    GROUP.toBuffer(),
    MINT.toBuffer(),
    F.toBuffer(),
    u64(8n),
    RECIPIENT.toBuffer(),
    Buffer.from([1]),
    u64(0n),
  ])
  const escrowOut = Buffer.concat([
    tag('MemberFeesWithdrawn'),
    GROUP.toBuffer(),
    PublicKey.default.toBuffer(),
    F.toBuffer(),
    u64(9n),
    RECIPIENT.toBuffer(),
    COLLECTOR.toBuffer(),
  ])
  const decode = (...bodies: Buffer[]) =>
    decodePoolGroupEvents(
      {
        logs: parseSolanaLogs([
          `Program ${PROGRAM.toBase58()} invoke [1]`,
          ...bodies.map((b) => `Program data: ${b.toString('base64')}`),
          `Program ${PROGRAM.toBase58()} success`,
        ]).map((l) => ({ ...l, transactionHash: '', blockNumber: 0, blockTimestamp: 0 })),
      },
      PROGRAM,
    )

  it('reads every release kind (Abandoned is index 4); Abandoned then Folded is a fold drop (RB-5)', () => {
    const fee = readPoolGroupFeeClaimEvents(decode(released(4, [[H, 7n]]), released(2, [[F, 5n]])))
    assert.deepEqual(
      fee.map((e) => (e.kind === 'released' ? [e.release, e.foldDrop ?? false] : e.kind)),
      [
        ['abandoned', true],
        ['folded', false],
      ],
    )
    const kinds = [0, 1, 3, 4].map((k) => readPoolGroupFeeClaimEvents(decode(released(k, [])))[0])
    assert.deepEqual(
      kinds.map((e) => (e?.kind === 'released' ? [e.release, e.foldDrop ?? false] : null)),
      [
        ['drained', false],
        ['collector', false],
        ['replaced', false],
        ['abandoned', false],
      ],
    )
  })

  it('MemberFeesUnswept keeps its side (drains emit destination reasons); a default-mint MemberFeesWithdrawn is an escrow withdrawal', () => {
    const fee = readPoolGroupFeeClaimEvents(
      decode(unswept(0), unswept(1), unswept(2), swept, escrowOut),
    )
    assert.deepEqual(
      fee.map((e) =>
        e.kind === 'unswept'
          ? [e.reason, e.side]
          : e.kind === 'swept'
            ? ['swept', e.toEscrow]
            : [e.kind],
      ),
      [
        ['VaultFrozen', 'source'],
        ['RecipientFrozen', 'destination'],
        ['RecipientRequiresMemo', 'destination'],
        ['swept', true],
        ['escrowWithdrawn'],
      ],
    )
  })

  it("a landed drain's events replace the prediction; a difference is a warning", () => {
    const predicted = {
      claim: PDA.toBase58(),
      settled: false,
      entries: [
        {
          feeTokenMint: F.toBase58(),
          owed: 12n,
          balance: 8n,
          outcome: 'unswept' as const,
          reason: 'VaultFrozen',
          owedLeft: 8n,
        },
      ],
    }
    const { extra, findings } = drainOutcomes(decode(swept), GROUP, MINT, predicted)
    assert.equal(extra.entries?.[0]?.outcome, 'moved')
    assert.equal(findings[0]?.check, 'SWEEP_DIFFERS')
  })
})

describe('S11 2i-g: withdrawals and the fee-token list', () => {
  it('requireFreeFeeAmount: refuses past the free part (FeeClaimPending, naming owed/held/free); passes without a claim', async () => {
    const vault = ata(MINT, PDA)
    const a: Accounts = new Map([
      [PDA.toBase58(), { data: encodeFeeClaim(claimOf(OLD_GROUP, [[MINT, 6n]])), owner: PROGRAM }],
      [vault.toBase58(), { data: tokenAccount(MINT, PDA, 10n), owner: TOKEN_PROGRAM_ID }],
    ])
    const chain = chainOf(a)
    assert.equal(await requireFreeFeeAmount('w', chain, PROGRAM, MINT, MINT, vault, 4n), 4n)
    await assert.rejects(
      requireFreeFeeAmount('w', chain, PROGRAM, MINT, MINT, vault, 5n),
      (e: unknown) =>
        e instanceof CCTParamsInvalidError &&
        /6 of .* is owed .* 6 is held and 4 is free \(FeeClaimPending\)/.test(e.message),
    )
    a.delete(PDA.toBase58())
    assert.equal(
      await requireFreeFeeAmount('w', chainOf(a), PROGRAM, MINT, MINT, vault, 10n),
      undefined,
    )
  })

  it('setPoolGroupFeeTokens warns on a freeze authority, insistently when an insider holds it', () => {
    const insiders = new Map([[POOL_OWNER.toBase58(), 'the pool owner of member x']])
    const out = freezeAuthorityFindings(
      [F, H, MINT],
      [info(mintData(POOL_OWNER)), info(mintData(key())), info(mintData())],
      insiders,
    )
    assert.deepEqual(
      out.map((f) => f.check),
      ['FEE_TOKEN_FREEZE_AUTHORITY', 'FEE_TOKEN_FREEZE_AUTHORITY'],
    )
    assert.match(out[0]!.reason, /^DO NOT LIST/)
    assert.match(out[1]!.reason, /re-check it periodically/)
  })
})

describe('S11 2i-g: join_group accounts (op level)', () => {
  const join = POOL_GROUP_MEMBERSHIP_OPERATIONS.joinPoolGroup
  const accountsOf = () => {
    const a = groupAccounts({
      patch: (g) => {
        Object.assign(g, { openMembership: true })
        Object.assign(g.parity as object, { rateLimitDecimals: 9, rateLimitDecimalsSet: true })
        Object.assign(g.admin as object, { feeRecipient: B1_OWNER })
      },
    })
    put(a, STATE, ownedState())
    return a
  }
  const params = () => ({
    ...base(B1_POOL_OWNER),
    expectedOwner: B1_OWNER.toBase58(),
    poolGroupMembers: upsertOf(0, 1),
  })
  const joinIx = (r: Parameters<typeof programIxs>[0]) =>
    programIxs(r).find((i) => poolGroupsCoder.instruction.decode(i.data)?.name === 'joinGroup')!

  it('2i-g: 5 accounts per member, the 5th the [FEE_VAULT, mint] PDA (writable); 2i-d: 4', async () => {
    const g = joinIx(await join.generate(chainFrom(accountsOf(), '2i-g'), params()))
    // 7 named accounts, the rent receiver, then the member: State, GroupMember, TAR, vault, PDA
    assert.equal(g.keys[12]!.pubkey.toBase58(), PDA.toBase58())
    assert.equal(g.keys[12]!.isWritable, true)
    assert.equal(g.keys.length, 13)
    const d = joinIx(await join.generate(chainFrom(accountsOf(), '2i-d'), params()))
    assert.equal(d.keys.length, 12)
    assert.ok(!d.keys.some((k) => k.pubkey.equals(PDA)))
  })

  it("a fold of this group's claim: its rent payer trails (writable), the result names the fold", async () => {
    const a = accountsOf()
    put(a, PDA, encodeFeeClaim(claimOf(GROUP, [[MINT, 4n]])))
    const r = await join.generate(chainFrom(a, '2i-g'), params())
    const g = joinIx(r)
    assert.deepEqual(
      g.keys.slice(13).map((k) => [k.pubkey.toBase58(), k.isWritable]),
      [[RENT_PAYER.toBase58(), true]],
    )
    assert.deepEqual(r.feeClaims, [
      {
        tokenAddress: MINT.toBase58(),
        poolGroupAddress: GROUP.toBase58(),
        outcome: 'folded',
        entries: [{ feeTokenMint: MINT.toBase58(), owed: 4n, fate: 'kept' }],
      },
    ])
  })

  it("another group's claim with a drainable entry not shown: refused FeeClaimOpen before any send", async () => {
    const a = accountsOf()
    put(a, PDA, encodeFeeClaim(claimOf(OLD_GROUP, [[H, 4n]])))
    await assert.rejects(join.generate(chainFrom(a, '2i-g'), params()), /FeeClaimOpen/)
  })

  it('review 65 m1: withdrawFirst skips an unlisted vault no withdrawal can move (a closed fee mint) and reports it', async () => {
    const a = accountsOf()
    const closed = key()
    const account = ata(closed, PDA)
    const chain = chainFrom(a, '2i-g')
    Object.assign(chain.connection, {
      getTokenAccountsByOwner: async (
        _owner: PublicKey,
        { programId }: { programId: PublicKey },
      ) => ({
        context: { slot: 0 },
        value: programId.equals(TOKEN_PROGRAM_ID)
          ? [{ pubkey: account, account: info(tokenAccount(closed, PDA, 9n)) }]
          : [],
      }),
    })
    const r = await join.generate(chain, { ...params(), withdrawFirst: true })
    assert.ok(
      !programIxs(r).some(
        (i) => poolGroupsCoder.instruction.decode(i.data)?.name === 'withdrawFeeTokens',
      ),
    )
    assert.deepEqual(r.withdrawn, [])
    assert.ok(
      r.findings.some(
        (f) =>
          f.check === 'FEE_VAULT_UNLISTED' &&
          /no withdrawal can move now \(its fee mint is closed/.test(f.reason),
      ),
    )
  })
})

describe('S11 2i-g fix round 1 (review 65)', () => {
  const b = (tokenAccount: PublicKey, frozen?: true) => ({
    feeTokenAddress: F.toBase58(),
    tokenAccount: tokenAccount.toBase58(),
    tokenProgram: TOKEN_PROGRAM_ID.toBase58(),
    ...(frozen && { frozen }),
  })
  it('m1: preJoinWithdrawGate names a closed or uninitialized mint, a non-ATA account, a frozen account; passes a plain one', () => {
    const vault = ata(F, PDA)
    const mint = info(mintData())
    assert.match(preJoinWithdrawGate(PDA, b(vault), null)!, /closed or not initialized/)
    assert.match(
      preJoinWithdrawGate(PDA, b(vault), info(Buffer.alloc(82)))!,
      /closed or not initialized/,
    )
    assert.match(
      preJoinWithdrawGate(PDA, b(key()), mint)!,
      /not the fee vault's associated token account/,
    )
    assert.match(preJoinWithdrawGate(PDA, b(vault, true), mint)!, /frozen/)
    assert.equal(preJoinWithdrawGate(PDA, b(vault), mint), null)
  })

  it('m3 (program FR5): a member whose claim needs more than 3 + 3 x 26 = 81 trailing accounts is refused, naming the release', () => {
    const metas = (n: number) =>
      Array.from({ length: n }, () => ({ pubkey: key(), isSigner: false, isWritable: false }))
    const many = metas(82)
    assert.equal(MAX_JOIN_TRAILING_PER_MEMBER, 81)
    assert.equal(MAX_JOIN_TRAILING_PER_MEMBER, 3 + 3 * 26)
    assert.throws(
      () => requireJoinTrailingCap('j', [{ mint: MINT, left: null, claimTrailing: many }], []),
      (e: unknown) =>
        e instanceof CCTParamsInvalidError &&
        /needs 82 trailing accounts/.test(e.message) &&
        /over the 81 join_group takes per member/.test(e.message) &&
        /releasePoolGroupFeeClaim/.test(e.message),
    )
    // 81: at the cap
    requireJoinTrailingCap('j', [{ mint: MINT, left: null, claimTrailing: many.slice(1) }], [])
    // the left group's proof counts with the member's own: 1 + 81 is over
    const left = key()
    assert.throws(
      () =>
        requireJoinTrailingCap(
          'j',
          [{ mint: MINT, left: left.toBase58(), claimTrailing: many.slice(1) }],
          [left],
        ),
      /needs 82 trailing accounts/,
    )
    // a proof another member names does not count against this one
    requireJoinTrailingCap('j', [{ mint: MINT, left: null, claimTrailing: many.slice(1) }], [left])
  })

  it('m3 (program FR5, G24): a one-member join with 12 escrow-frozen entries (37 trailing) passes the cap that 28 refused', () => {
    // the former group is the left group's proof and the claim's former group (one key); the rent
    // payer is the signer; 3 accounts per escrow-frozen entry: vault, escrow, recipient
    const former = key()
    const perEntry = Array.from({ length: 12 }, () =>
      [key(), key(), key()].map((pubkey) => ({ pubkey, isSigner: false, isWritable: false })),
    ).flat()
    const claimTrailing = [{ pubkey: former, isSigner: false, isWritable: false }, ...perEntry]
    const lane = { mint: MINT, left: former.toBase58(), claimTrailing }
    assert.equal(joinTrailing([former], [claimTrailing]).length, 37)
    assert.ok(37 > 2 + 26, 'refused under the old cap (2 + 26)')
    requireJoinTrailingCap('j', [lane], [former])
  })

  it('i2: the refusal of an escrow-dropped entry of a listed token names the release, a thaw or another group', () => {
    assert.throws(
      () =>
        requireJoinVaults(
          'j',
          [
            {
              tokenAddress: 'm',
              feeTokenMint: 'f',
              frozen: false,
              amount: 9n,
              held: 9n,
              allowed: 0n,
              escrowDropped: true,
            },
          ],
          true,
        ),
      /A drain cannot move an entry whose former group's escrow is frozen/,
    )
  })

  it('i3: the fee change check ignores key order', () => {
    assert.equal(sameFields({ a: 1, b: bn(2) }, { b: 2n, a: '1' }), true)
    assert.equal(sameFields({ a: 1, b: 2 }, { a: 1, b: 3 }), false)
    assert.equal(sameFields({ a: 1 }, { a: 1, b: 3 }), false)
  })
})
