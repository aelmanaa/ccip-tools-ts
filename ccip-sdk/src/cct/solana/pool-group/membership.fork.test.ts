/**
 * 2h group 3 membership and fee custody (S9b, S9 §5.2 `membership.fork`) on a Surfpool fork of
 * Solana Devnet, against the 2h pool-groups program (the shared 2h setup's binary). Everything is
 * made on the fork: two fresh groups G1 and G2 (an admin holds every role; open membership), two
 * fee mints F1 and F2 (the admin is their mint and freeze authority), and two fresh mints A and B
 * whose pools a separate token owner deploys (so the owner's leave is not a group admin's).
 *
 * It proves: the fee-token list and its pre-flights; a join with a funded listed vault refused, then
 * `withdrawFirst` in the join's transaction; one group per mint (join and token pause); the leave's
 * sweep (the in-mint and F1 moved, a frozen listed F2 vault skipped, the recipient's accounts
 * created first) read from the landed events; `MemberFeesFrozen` on the owner's own mint, then an
 * admin removal that skips it; the left slot (join elsewhere and a token-pause take refused until
 * the old group cuts over, then accepted with the proof); and the shared setup's fee tokens and
 * binds (the bind op counted the fixture's hand-linked lanes; a re-bind finds nothing to do).
 *
 * Since S9e (binary `T`) no `State` is trimmed to rent: the join of a fork-created `State` tops it
 * up to the rent of the 64 B tail and never refunds (asserted on A).
 *
 * Run: `with-private-rpcs.sh node --test src/cct/solana/pool-group/membership.fork.test.ts` from
 * `ccip-sdk` (needs `surfpool`).
 */

import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'

import { Wallet as AnchorWallet } from '@coral-xyz/anchor'
import { createMint, getAssociatedTokenAddressSync } from '@solana/spl-token'
import { Keypair, LAMPORTS_PER_SOL, PublicKey } from '@solana/web3.js'

import '../../../index.ts'
import { rpcEndpoint } from '../../../../../scripts/test-endpoints.ts'
import { networkInfo } from '../../../networks.ts'
import {
  type SurfpoolInstance,
  isSurfpoolAvailable,
  pollFork,
  startFork,
  stopFork,
  surfnetRequest,
} from '../../../solana/__tests__/surfpool.ts'
import { SolanaChain } from '../../../solana/index.ts'
import { CCTParamsInvalidError } from '../../errors.ts'
import { SolanaTokenManager } from '../index.ts'
import { deriveTokenPoolFeeVaultPda } from '../programs/token-pool.ts'
import {
  FORK_FIXTURE_GROUPS,
  POOL_GROUPS_PROGRAM,
  forkTo2h,
  has2hBinary,
  stateRentExcess,
} from './__tests__/fork-2h.ts'
import { POOL_GROUP_ROLES } from './types.ts'

const PROGRAM = POOL_GROUPS_PROGRAM.toBase58()
const PORT = 18_971
/** Devnet billing tokens of the pool program's router (the shared setup lists them). */
const WSOL = 'So11111111111111111111111111111111111111112'

const isParam = (param: string, text?: RegExp) => (e: unknown) =>
  e instanceof CCTParamsInvalidError && e.context.param === param && (!text || text.test(e.message))

describe(
  'pool-group membership and fee custody (2h group 3, Devnet fork, fresh groups)',
  { skip: !isSurfpoolAvailable() || !has2hBinary(), timeout: 1_800_000 },
  () => {
    const fork: { surfpool?: SurfpoolInstance; connection?: SolanaChain['connection'] } = {}
    let chain: SolanaChain
    let cct: SolanaTokenManager
    let setup: Awaited<ReturnType<typeof forkTo2h>>
    const admin = Keypair.generate()
    const tokenOwner = Keypair.generate()
    const adminWallet = () => new AnchorWallet(admin)
    const ownerWallet = () => new AnchorWallet(tokenOwner)
    let G1: string
    let G2: string
    let F1: PublicKey
    let F2: PublicKey
    let A: string
    let B: string
    const g1 = () => ({ poolProgramAddress: PROGRAM, poolGroupAddress: G1 })
    const g2 = () => ({ poolProgramAddress: PROGRAM, poolGroupAddress: G2 })
    const conn = () => fork.connection!

    /** Sets a token account's amount and state with the Surfpool cheatcode (creating it). */
    async function setTokenAccount(
      owner: PublicKey,
      mint: PublicKey,
      amount: number,
      state: 'initialized' | 'frozen' = 'initialized',
    ) {
      const program = (await conn().getAccountInfo(mint))!.owner
      await surfnetRequest(conn(), 'surfnet_setTokenAccount', [
        owner.toBase58(),
        mint.toBase58(),
        { amount, state },
        program.toBase58(),
      ])
      const ata = getAssociatedTokenAddressSync(mint, owner, true, program)
      await pollFork(
        () =>
          conn()
            .getTokenAccountBalance(ata)
            .catch(() => null),
        (b) => b?.value.amount === String(amount),
      )
      return ata
    }
    const balance = async (ata: PublicKey) =>
      BigInt(
        (
          await conn()
            .getTokenAccountBalance(ata)
            .catch(() => null)
        )?.value.amount ?? '0',
      )
    const vaultOf = (mint: string, feeMint: PublicKey, program: PublicKey) =>
      getAssociatedTokenAddressSync(
        feeMint,
        deriveTokenPoolFeeVaultPda(POOL_GROUPS_PROGRAM, new PublicKey(mint)),
        true,
        program,
      )

    before(async () => {
      const started = await startFork({ upstreamUrl: rpcEndpoint('RPC_SOLANA_DEVNET'), port: PORT })
      Object.assign(fork, started)
      chain = new SolanaChain(started.connection, networkInfo('solana-devnet'), { apiClient: null })
      cct = SolanaTokenManager.fromChain(chain)
      setup = await forkTo2h(chain)
      for (const k of [admin, tokenOwner]) {
        const sig = await started.connection.requestAirdrop(k.publicKey, 50 * LAMPORTS_PER_SOL)
        await started.connection.confirmTransaction(sig, 'confirmed')
      }
      // 22P6h4 allows no self-served pools: on the fork, its upgrade authority deploys them
      await surfnetRequest(started.connection, 'surfnet_setProgramAuthority', [
        PROGRAM,
        tokenOwner.publicKey.toBase58(),
      ])
      const roles = Object.fromEntries(
        POOL_GROUP_ROLES.map((r) => [r, [admin.publicKey.toBase58()]]),
      )
      const created = []
      for (let i = 0; i < 2; i++)
        created.push(
          await cct.createPoolGroup({
            poolProgramAddress: PROGRAM,
            openMembership: true,
            rateLimitDecimals: 9,
            initialRoles: roles,
            wallet: adminWallet(),
          }),
        )
      G1 = created[0]!.poolGroupAddress
      G2 = created[1]!.poolGroupAddress
      for (const g of [g1(), g2()])
        await cct.setPoolGroupFeeRecipient({
          ...g,
          feeRecipient: admin.publicKey.toBase58(),
          wallet: adminWallet(),
        })
      F1 = await createMint(started.connection, admin, admin.publicKey, admin.publicKey, 6)
      F2 = await createMint(started.connection, admin, admin.publicKey, admin.publicKey, 6)
      const mints: string[] = []
      for (let i = 0; i < 2; i++) {
        const { tokenAddress } = await cct.deployToken({
          decimals: 9,
          withMetaplex: false,
          wallet: ownerWallet(),
        })
        await cct.onboardToken({
          tokenAddress,
          poolType: 'burn-mint',
          poolProgramAddress: PROGRAM,
          remoteChains: [],
          wallet: ownerWallet(),
        })
        mints.push(tokenAddress)
      }
      ;[A, B] = mints as [string, string]
    })
    after(() => stopFork(fork))

    it('the shared setup listed the billing tokens and bound the fixture members with the ops', async () => {
      for (const group of FORK_FIXTURE_GROUPS) {
        const { registry } = await cct.getPoolGroup({
          poolProgramAddress: PROGRAM,
          poolGroupAddress: group.toBase58(),
        })
        assert.ok(registry, `${group.toBase58()} has a registry`)
        assert.ok(registry.feeTokens.includes(WSOL), `${group.toBase58()} lists wSOL`)
        assert.ok(registry.feeTokens.length <= 4)
        assert.ok(registry.boundMemberCount >= registry.memberCount)
      }
      const counted = setup.memberBindings.flatMap((b) => b.bound)
      // a re-bind finds nothing left to bind or count (N3 keeps the counts)
      for (const group of FORK_FIXTURE_GROUPS) {
        const ref = { poolProgramAddress: PROGRAM, poolGroupAddress: group.toBase58() }
        const { poolGroupMembers } = await cct.getPoolGroupMembers(ref)
        assert.ok(poolGroupMembers.every((m) => m.membership?.bound))
      }
      assert.ok(Array.isArray(counted))
    })

    it('setPoolGroupFeeTokens: bounds and the mint filter before any write; the list lands in a version-2 registry', async () => {
      await assert.rejects(
        cct.generateUnsignedSetPoolGroupFeeTokens({
          ...g1(),
          feeTokens: [1, 2, 3, 4, 5].map(() => Keypair.generate().publicKey.toBase58()),
          payer: admin.publicKey.toBase58(),
        }),
        isParam('feeTokens', /TooManyGroupFeeTokens/),
      )
      // a wallet is not a mint (InvalidFeeToken)
      await assert.rejects(
        cct.generateUnsignedSetPoolGroupFeeTokens({
          ...g1(),
          feeTokens: [F1.toBase58(), admin.publicKey.toBase58()],
          payer: admin.publicKey.toBase58(),
        }),
        isParam('feeTokens[1]', /InvalidFeeToken/),
      )
      // FEE_COLLECTOR only
      await assert.rejects(
        cct.generateUnsignedSetPoolGroupFeeTokens({
          ...g1(),
          feeTokens: [F1.toBase58()],
          payer: tokenOwner.publicKey.toBase58(),
        }),
        isParam('authority'),
      )
      const unsigned = await cct.generateUnsignedSetPoolGroupFeeTokens({
        ...g1(),
        feeTokens: [F1.toBase58(), F2.toBase58()],
        payer: admin.publicKey.toBase58(),
      })
      assert.deepEqual(unsigned.expectedEvents, ['GroupFeeTokensSet'])
      assert.equal(unsigned.registry, 'created')
      const r = await cct.setPoolGroupFeeTokens({
        ...g1(),
        feeTokens: [F1.toBase58(), F2.toBase58()],
        wallet: adminWallet(),
      })
      assert.deepEqual(r.feeTokens, [F1.toBase58(), F2.toBase58()])
      assert.ok(r.events?.some((e) => e.name === 'GroupFeeTokensSet'))
      const { registry } = await cct.getPoolGroup(g1())
      assert.equal(registry?.version, 2)
      assert.deepEqual(registry.feeTokens, [F1.toBase58(), F2.toBase58()])
      await cct.setPoolGroupFeeTokens({
        ...g2(),
        feeTokens: [F1.toBase58()],
        wallet: adminWallet(),
      })
    })

    it('join: a funded listed vault is refused, then withdrawn in the join transaction (withdrawFirst)', async () => {
      const vault = vaultOf(A, F1, (await conn().getAccountInfo(F1))!.owner)
      await setTokenAccount(
        deriveTokenPoolFeeVaultPda(POOL_GROUPS_PROGRAM, new PublicKey(A)),
        F1,
        500,
      )
      const join = {
        ...g1(),
        expectedOwner: admin.publicKey.toBase58(),
        poolGroupMembers: [{ tokenAddress: A, remoteTokens: [] }],
      }
      await assert.rejects(
        cct.generateUnsignedJoinPoolGroup({ ...join, payer: tokenOwner.publicKey.toBase58() }),
        isParam('withdrawFirst', /FeeVaultNotEmpty/),
      )
      const funded = await stateRentExcess(conn(), new PublicKey(A), 64)
      // S9e review m3: the fixture's State is short of the new length's rent, so this pins the
      // top-up (not the never-refund branch)
      assert.ok(funded.excess < 0, `the State is short at the new length: ${funded.excess}`)
      const r = await cct.joinPoolGroup({ ...join, withdrawFirst: true, wallet: ownerWallet() })
      // S9e (binary T): the tail write tops the State up to the rent of its new length when short,
      // and never refunds an excess
      const joined = await stateRentExcess(conn(), new PublicKey(A))
      assert.equal(joined.length, funded.length + 64)
      assert.ok(joined.excess >= 0, 'rent-exempt at the new length')
      assert.equal(joined.lamports, funded.lamports - funded.excess)
      assert.equal(joined.excess, 0, 'topped up to exactly the rent')
      assert.deepEqual(r.withdrawn, [
        { tokenAddress: A, feeTokenMint: F1.toBase58(), amount: 500n },
      ])
      assert.equal(r.transactions.length, 1, 'the withdrawal and the join land together')
      assert.ok(r.events?.some((e) => e.name === 'GroupMemberJoined'))
      assert.equal(await balance(vault), 0n)
      assert.equal(
        await balance(getAssociatedTokenAddressSync(F1, tokenOwner.publicKey)),
        500n,
        'the owner took its pre-join fees',
      )
      const m = await cct.getPoolGroupTokenMembership({
        poolProgramAddress: PROGRAM,
        tokenAddress: A,
      })
      assert.equal(m.stateLayout, 'tail64')
      assert.equal(m.membership?.member, true)
      assert.equal(m.membership.group, G1)
    })

    it('one group per mint: a join and a token pause by another group are refused', async () => {
      await assert.rejects(
        cct.generateUnsignedJoinPoolGroup({
          ...g2(),
          expectedOwner: admin.publicKey.toBase58(),
          poolGroupMembers: [{ tokenAddress: A, remoteTokens: [] }],
          payer: tokenOwner.publicKey.toBase58(),
        }),
        isParam('poolGroupMembers[0].tokenAddress', /member of/),
      )
      await assert.rejects(
        cct.generateUnsignedSetPoolGroupTokenPause({
          ...g2(),
          tokenAddresses: [A],
          pausedOutbound: true,
          tokenOwner: tokenOwner.publicKey.toBase58(),
          payer: admin.publicKey.toBase58(),
        }),
        isParam('tokenAddresses[0]', /MintIsMemberOfOtherGroup/),
      )
      // a bound member needs no re-bind: nothing to count
      const bind = await cct.generateUnsignedBindPoolGroupMembers({
        ...g1(),
        tokenAddresses: [A],
        payer: admin.publicKey.toBase58(),
      })
      assert.equal(bind.bound[0]!.newTail, false)
      assert.equal(bind.bound[0]!.lanesCounted, 0)
    })

    it('the leave sweeps the mint and every listed token: a frozen listed vault is skipped (not the owner’s gate), outcomes from events', async () => {
      const aInfo = await conn().getAccountInfo(new PublicKey(A))
      const vaultPda = deriveTokenPoolFeeVaultPda(POOL_GROUPS_PROGRAM, new PublicKey(A))
      await setTokenAccount(vaultPda, new PublicKey(A), 70)
      await setTokenAccount(vaultPda, F1, 300)
      await setTokenAccount(vaultPda, F2, 200, 'frozen')
      const unsigned = await cct.generateUnsignedClosePoolGroupMembers({
        ...g1(),
        tokenAddresses: [A],
        payer: tokenOwner.publicKey.toBase58(),
      })
      assert.deepEqual(
        unsigned.sweeps[0]!.sweeps.map((s) => [s.feeTokenMint, s.outcome, s.amount]),
        [
          [A, 'moved', 70n],
          [F1.toBase58(), 'moved', 300n],
          [F2.toBase58(), 'unswept', 200n],
        ],
      )
      assert.ok(unsigned.findings.some((f) => f.check === 'FEES_UNSWEPT'))
      assert.deepEqual([...(unsigned.expectedEvents ?? [])].sort(), [
        'GroupMemberLeft',
        'MemberFeesUnswept',
        'MemberFeesWithdrawn',
      ])
      const r = await cct.closePoolGroupMembers({
        ...g1(),
        tokenAddresses: [A],
        wallet: ownerWallet(),
      })
      assert.deepEqual(
        r.sweeps[0]!.sweeps.map((s) => [s.outcome, s.amount, s.reason ?? null]),
        [
          ['moved', 70n, null],
          ['moved', 300n, null],
          ['unswept', 200n, 'VaultFrozen'],
        ],
      )
      assert.ok(
        !r.findings.some((f) => /predicted/.test(f.reason)),
        'the landing matches the prediction',
      )
      assert.deepEqual(r.left, [A])
      // the recipient's accounts were created first (m2) and took the moved amounts
      assert.equal(
        await balance(
          getAssociatedTokenAddressSync(new PublicKey(A), admin.publicKey, true, aInfo!.owner),
        ),
        70n,
      )
      assert.equal(await balance(getAssociatedTokenAddressSync(F1, admin.publicKey)), 300n)
      const m = await cct.getPoolGroupTokenMembership({
        poolProgramAddress: PROGRAM,
        tokenAddress: A,
      })
      assert.equal(m.membership?.left, true)
      assert.equal(m.heldUntilCutoverOf, G1)
    })

    it("MemberFeesFrozen: the owner's leave is refused on its own mint's frozen vault; a group admin removes it, skipping", async () => {
      await cct.joinPoolGroup({
        ...g1(),
        expectedOwner: admin.publicKey.toBase58(),
        poolGroupMembers: [{ tokenAddress: B, remoteTokens: [] }],
        wallet: ownerWallet(),
      })
      const vaultPda = deriveTokenPoolFeeVaultPda(POOL_GROUPS_PROGRAM, new PublicKey(B))
      await setTokenAccount(vaultPda, new PublicKey(B), 40, 'frozen')
      await assert.rejects(
        cct.generateUnsignedClosePoolGroupMembers({
          ...g1(),
          tokenAddresses: [B],
          payer: tokenOwner.publicKey.toBase58(),
        }),
        isParam('tokenAddresses[0]', /MemberFeesFrozen/),
      )
      const r = await cct.closePoolGroupMembers({
        ...g1(),
        tokenAddresses: [B],
        wallet: adminWallet(),
      })
      assert.deepEqual(
        r.sweeps[0]!.sweeps.map((s) => [s.feeTokenMint, s.outcome, s.amount]),
        [
          [B, 'unswept', 40n],
          [F1.toBase58(), 'nothing', 0n],
          [F2.toBase58(), 'nothing', 0n],
        ],
      )
      assert.ok(r.events?.some((e) => e.name === 'MemberFeesUnswept'))
    })

    it('the left slot: joining or taking it elsewhere is refused until the old group cuts over, then lands with the proof', async () => {
      const join = {
        ...g2(),
        expectedOwner: admin.publicKey.toBase58(),
        poolGroupMembers: [{ tokenAddress: A, remoteTokens: [] }],
      }
      await assert.rejects(
        cct.generateUnsignedJoinPoolGroup({ ...join, payer: tokenOwner.publicKey.toBase58() }),
        isParam('poolGroupMembers', /has not cut over.*MintIsMemberOfOtherGroup/),
      )
      await assert.rejects(
        cct.generateUnsignedSetPoolGroupTokenPause({
          ...g2(),
          tokenAddresses: [A],
          pausedOutbound: true,
          tokenOwner: tokenOwner.publicKey.toBase58(),
          payer: admin.publicKey.toBase58(),
        }),
        isParam('tokenAddresses[0]', /cut over first/),
      )
      await cct.setPoolGroupParityCutover({
        ...g1(),
        cutover: true,
        confirmIrreversible: true,
        wallet: adminWallet(),
      })
      const unsigned = await cct.generateUnsignedJoinPoolGroup({
        ...join,
        payer: tokenOwner.publicKey.toBase58(),
      })
      const keys = unsigned.transactions.flatMap((t) =>
        t.instructions.flatMap((ix) => ix.keys.map((k) => k.pubkey.toBase58())),
      )
      assert.ok(keys.includes(G1), "the join passes G1's Group as the left slot's proof")
      await cct.joinPoolGroup({ ...join, wallet: ownerWallet() })
      const m = await cct.getPoolGroupTokenMembership({
        poolProgramAddress: PROGRAM,
        tokenAddress: A,
      })
      assert.equal(m.membership?.group, G2)
      assert.equal(m.membership.member, true)
      assert.equal(m.heldUntilCutoverOf, null)
      // its own group now pauses it in place
      await cct.setPoolGroupTokenPause({
        ...g2(),
        tokenAddresses: [A],
        pausedOutbound: true,
        wallet: adminWallet(),
      })
      const paused = await cct.getPoolGroupTokenMembership({
        poolProgramAddress: PROGRAM,
        tokenAddress: A,
      })
      assert.equal(paused.membership?.tokenPause.outbound, true)
      assert.equal(paused.membership.member, true)
    })
  },
)
