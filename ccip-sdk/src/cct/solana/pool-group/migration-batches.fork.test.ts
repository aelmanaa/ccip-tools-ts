/**
 * S8d: measures the CU, heap and bytes of `migrate_lanes` and `Prove` batches on a Surfpool fork of
 * Devnet upgraded to the 2h program, to fix the batch sizes (`MIGRATE_LANES_PER_TRANSACTION`,
 * `PROVE_LANES_PER_TRANSACTION`). The group 8vAdkK holds 6 linked revision-0 lanes on one chain;
 * larger batches use copies of them under fresh mints (their `ChainConfig`, `ChainConfigV2` and
 * pool `State` with the mint bytes replaced: the program checks each account at its PDA and its
 * mint, nothing else ties a lane to a real token). Every batch is simulated only; this suite uses
 * its own fork, since the copies would show up as lanes of the group in later suites.
 *
 * Run (through the private-RPC wrapper): `FORK_TESTS=1 node --test
 * src/cct/solana/pool-group/migration-batches.fork.test.ts` (needs `surfpool` and the 2h binary).
 */

import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'

import { BN, Wallet as AnchorWallet } from '@coral-xyz/anchor'
import {
  type Connection,
  type TransactionInstruction,
  ComputeBudgetProgram,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  TransactionMessage,
  VersionedTransaction,
} from '@solana/web3.js'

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
import { deriveTokenPoolChainConfigV2Pda } from '../../../solana/token-pool.ts'
import { SolanaTokenManager } from '../index.ts'
import { deriveTokenPoolChainConfigPda, deriveTokenPoolConfigPda } from '../programs/token-pool.ts'
import { POOL_GROUPS_PROGRAM, has2hBinary, upgradeForkTo2h } from './__tests__/fork-2h.ts'
import { decodePoolGroupIdlAccount, poolGroupPdas } from './accounts.ts'
import { eventAccounts } from './operations/write-common.ts'
import { createPoolGroupProgram } from './program.ts'
import { allRoles, setGroupRolesOnFork } from './roles.test.helpers.ts'

const GROUP = new PublicKey('8vAdkKLVbYvrfpNF7bZYAHGuBs3T4GwBrT36cK8u7raH')
const PORT = 18_995
const SEPOLIA = networkInfo('ethereum-testnet-sepolia').chainSelector
/** Batch sizes measured (lanes per instruction). */
const SIZES = [1, 2, 4, 6, 8, 10, 12, 14, 16]

/** A u64 selector as 8 little-endian bytes (a PDA seed). */
const toLe8 = (v: bigint) => {
  const b = Buffer.alloc(8)
  b.writeBigUInt64LE(v)
  return b
}

type Measure = { lanes: number; cu: number | null; bytes: number; error: string | null }

describe(
  'S8d: migrate_lanes and Prove batch measurement (Devnet fork, 2h)',
  { skip: !isSurfpoolAvailable() || !has2hBinary(), timeout: 900_000 },
  () => {
    const fork: { surfpool?: SurfpoolInstance; connection?: Connection } = {}
    let chain: SolanaChain
    const payer = Keypair.generate()
    const program = POOL_GROUPS_PROGRAM
    /** The group's lanes: the 6 real ones, then the copies. */
    const mints: PublicKey[] = []

    /**
     * Copies an account under `to` with every occurrence of `from`'s bytes replaced by `mint`;
     * `bumps` gives the stored PDA bump to rewrite (a `ChainConfigV2` keeps its bump at byte 8).
     */
    async function copy(
      source: PublicKey,
      to: PublicKey,
      from: PublicKey,
      mint: PublicKey,
      bumps?: { at: number; from: number; to: number },
    ) {
      const info = (await fork.connection!.getAccountInfo(source))!
      const data = Buffer.from(info.data)
      const needle = from.toBuffer()
      for (let at = data.indexOf(needle); at >= 0; at = data.indexOf(needle, at + 32))
        mint.toBuffer().copy(data, at)
      if (bumps) {
        assert.equal(data[bumps.at], bumps.from, 'the stored bump')
        data[bumps.at] = bumps.to
      }
      await surfnetRequest(fork.connection!, 'surfnet_setAccount', [
        to.toBase58(),
        {
          data: data.toString('hex'),
          lamports: info.lamports,
          owner: info.owner.toBase58(),
          executable: false,
        },
      ])
    }

    /** Simulates `ixs` (payer signs, 1.4M CU): the CU, the bytes, the error with its last logs. */
    async function measure(lanes: number, ixs: TransactionInstruction[]): Promise<Measure> {
      const { blockhash } = await fork.connection!.getLatestBlockhash()
      const message = new TransactionMessage({
        payerKey: payer.publicKey,
        recentBlockhash: blockhash,
        instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }), ...ixs],
      }).compileToV0Message()
      const tx = new VersionedTransaction(message)
      let bytes: number
      try {
        bytes = tx.serialize().length
      } catch {
        return { lanes, cu: null, bytes: -1, error: 'does not serialize (over 1,232 B)' }
      }
      if (bytes > 1_232) return { lanes, cu: null, bytes, error: 'over 1,232 B' }
      const sim = await fork.connection!.simulateTransaction(tx, {
        sigVerify: false,
        replaceRecentBlockhash: true,
      })
      const logs = sim.value.logs ?? []
      return {
        lanes,
        cu: sim.value.unitsConsumed ?? null,
        bytes,
        error: sim.value.err
          ? `${JSON.stringify(sim.value.err)} ${logs
              .filter((l) => /memory|heap|exceeded|Error|failed/i.test(l))
              .slice(-2)
              .join(' | ')}`
          : null,
      }
    }

    before(async () => {
      const started = await startFork({ upstreamUrl: rpcEndpoint('RPC_SOLANA_DEVNET'), port: PORT })
      Object.assign(fork, started)
      chain = new SolanaChain(started.connection, networkInfo('solana-devnet'), { apiClient: null })
      await upgradeForkTo2h(chain)
      const sig = await started.connection.requestAirdrop(payer.publicKey, 50 * LAMPORTS_PER_SOL)
      await started.connection.confirmTransaction(sig, 'confirmed')
      const cct = SolanaTokenManager.fromChain(chain)
      const ref = { poolProgramAddress: program.toBase58(), poolGroupAddress: GROUP.toBase58() }
      const wallet = new AnchorWallet(payer)
      await cct.migratePoolGroup({ ...ref, wallet })
      await pollFork(
        async () =>
          decodePoolGroupIdlAccount(
            'group',
            (await chain.connection.getAccountInfo(GROUP))!.data,
            'g',
          ),
        (g) => g.version === 3,
      )
      await cct.migratePoolGroupRecords({ ...ref, wallet })
      const lanes = await cct.getPoolGroupLanes({ ...ref, remoteChainSelector: SEPOLIA })
      assert.equal(lanes.length, 6, 'the group holds 6 lanes toward Sepolia')
      mints.push(...lanes.map((l) => new PublicKey(l.tokenAddress)))
      // copies of the real lanes under fresh mints, up to the largest batch
      for (let i = 0; mints.length < Math.max(...SIZES); i++) {
        const from = mints[i % 6]!
        const mint = Keypair.generate().publicKey
        await copy(
          deriveTokenPoolChainConfigPda(program, SEPOLIA, from),
          deriveTokenPoolChainConfigPda(program, SEPOLIA, mint),
          from,
          mint,
        )
        const bumpOf = (m: PublicKey) =>
          PublicKey.findProgramAddressSync(
            [Buffer.from('ccip_tokenpool_chainconfig_2_0'), toLe8(SEPOLIA), m.toBuffer()],
            program,
          )
        const [fromV2, fromBump] = bumpOf(from)
        assert.ok(fromV2.equals(deriveTokenPoolChainConfigV2Pda(program, SEPOLIA, from)))
        await copy(fromV2, bumpOf(mint)[0], from, mint, {
          at: 8,
          from: fromBump,
          to: bumpOf(mint)[1],
        })
        await copy(
          deriveTokenPoolConfigPda(program, from),
          deriveTokenPoolConfigPda(program, mint),
          from,
          mint,
        )
        mints.push(mint)
      }
    })
    after(() => stopFork(fork))

    it('migrate_lanes: CU, bytes and heap per batch size', async () => {
      const client = createPoolGroupProgram(chain, program, payer.publicKey)
      const out: Measure[] = []
      for (const n of SIZES) {
        const batch = mints.slice(0, n)
        const ix = await client.methods
          .migrateLanes({ remoteChainSelector: new BN(SEPOLIA.toString()), recordCount: 0 })
          .accountsStrict({
            group: GROUP,
            groupChainPolicy: poolGroupPdas.groupChain(program, GROUP, SEPOLIA),
            payer: payer.publicKey,
            systemProgram: SystemProgram.programId,
            ...eventAccounts(program),
          })
          .remainingAccounts(
            batch.flatMap((mint) => [
              {
                pubkey: deriveTokenPoolChainConfigPda(program, SEPOLIA, mint),
                isSigner: false,
                isWritable: true,
              },
              {
                pubkey: deriveTokenPoolChainConfigV2Pda(program, SEPOLIA, mint),
                isSigner: false,
                isWritable: true,
              },
            ]),
          )
          .instruction()
        out.push(await measure(n, [ix]))
      }
      console.log(`MEASURE migrate_lanes ${JSON.stringify(out)}`)
      // the default batch (10) lands under a 200k-CU wallet budget, in one transaction
      const ten = out.find((m) => m.lanes === 10)!
      assert.equal(ten.error, null, ten.error ?? '')
      assert.ok(ten.cu! < 200_000, `10 lanes: ${ten.cu} CU`)
    })

    it('Prove: CU, bytes and heap per batch size (a session open on the group)', async () => {
      // a test key holds RATE_LIMIT_ROLE for the session (the fork has no real holder's key)
      await setGroupRolesOnFork(chain.connection, GROUP, allRoles(payer.publicKey))
      await pollFork(
        async () =>
          decodePoolGroupIdlAccount(
            'group',
            (await chain.connection.getAccountInfo(GROUP))!.data,
            'g',
          ),
        (g) => g.roles.sets.some((s) => s.holders.some((h) => h.equals(payer.publicKey))),
      )
      const cct = SolanaTokenManager.fromChain(chain)
      await cct.setPoolGroupRateLimitDecimals({
        poolProgramAddress: program.toBase58(),
        poolGroupAddress: GROUP.toBase58(),
        step: { kind: 'begin', decimals: 9, force: true },
        wallet: new AnchorWallet(payer),
      })
      await pollFork(
        async () =>
          decodePoolGroupIdlAccount(
            'group',
            (await chain.connection.getAccountInfo(GROUP))!.data,
            'g',
          ),
        (g) => g.parity.bindingActive,
      )
      const client = createPoolGroupProgram(chain, program, payer.publicKey)
      const out: Measure[] = []
      for (const n of SIZES) {
        const ix = await client.methods
          .setRateLimitDecimals({
            policyId: null,
            step: { prove: { remoteChainSelector: new BN(SEPOLIA.toString()) } },
          })
          .accountsStrict({ group: GROUP, authority: payer.publicKey, ...eventAccounts(program) })
          .remainingAccounts([
            {
              pubkey: poolGroupPdas.groupChain(program, GROUP, SEPOLIA),
              isSigner: false,
              isWritable: true,
            },
            ...mints.slice(0, n).flatMap((mint) => [
              {
                pubkey: deriveTokenPoolConfigPda(program, mint),
                isSigner: false,
                isWritable: false,
              },
              {
                pubkey: deriveTokenPoolChainConfigV2Pda(program, SEPOLIA, mint),
                isSigner: false,
                isWritable: true,
              },
            ]),
          ])
          .instruction()
        out.push(await measure(n, [ix]))
      }
      console.log(`MEASURE prove ${JSON.stringify(out)}`)
      const ten = out.find((m) => m.lanes === 10)!
      assert.equal(ten.error, null, ten.error ?? '')
      assert.ok(ten.cu! < 200_000, `10 lanes: ${ten.cu} CU`)
    })
  },
)
