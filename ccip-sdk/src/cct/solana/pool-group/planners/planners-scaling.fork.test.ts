/**
 * Planner scaling on a Surfpool fork of Solana Devnet (S6 fixes, PRD): N fresh mints (pools under
 * 22P6h4 onboarded with `onboardToken`, registered on interface 2, owned by the test signer) go
 * through the planners on the Devnet group G2 toward Sepolia, once signed with a wallet and once
 * through a 2-of-3 Squads vault (unsigned planners, default `maxReadySteps`, ready steps batched
 * with `toPoolGroupSquadsBatch`). Per mode:
 * 1. enable Sepolia from `'off'` (its pause), onboard the N behind that pause (join, materialize,
 *    the configuration check; no lift: the make-live check refuses fresh mints, whose Sepolia
 *    counterparts do not exist, so the lift is 1 transaction per chain, measured at N = 2 in
 *    `planners.fork.test.ts`), remove the N (batched: the remote registry names no pool for them,
 *    so the remote side reads as stopped);
 * 2. lift the chain pause (no member left: the check has no lane), so Sepolia is live;
 * 3. onboard the N onto the live Sepolia (join without it, then paused creation), lift the N lane
 *    pauses (the planner's lift op, one `set_lane_pause` per mint, run under a chain pause so the
 *    fresh lanes do not go live: their make-live check refuses them), remove them.
 * It prints the transaction, signature and approval-round counts, the lanes per materialize and
 * paused-creation transaction, and the Squads execute CU.
 *
 * Run: `SCALING=1 SCALING_N=2,10,30 with-private-rpcs.sh node --test
 * src/cct/solana/pool-group/planners/planners-scaling.fork.test.ts` from `ccip-sdk` (long).
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { Wallet as AnchorWallet } from '@coral-xyz/anchor'
import {
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SYSVAR_CLOCK_PUBKEY,
  SYSVAR_RENT_PUBKEY,
  SystemProgram,
  TransactionMessage,
  VersionedTransaction,
} from '@solana/web3.js'

import '../../../../index.ts'
import { reachableRpcEndpoint, rpcEndpoint } from '../../../../../../scripts/test-endpoints.ts'
import type { ChainGetter } from '../../../../chain.ts'
import { EVMChain } from '../../../../evm/index.ts'
import { networkInfo } from '../../../../networks.ts'
import {
  isSurfpoolAvailable,
  startFork,
  stopFork,
  surfnetRequest,
} from '../../../../solana/__tests__/surfpool.ts'
import { SolanaChain } from '../../../../solana/index.ts'
import { CCTParamsInvalidError } from '../../../errors.ts'
import type { MultiTokenPoolSnapshot } from '../../../multi-token-pool.ts'
import { SolanaTokenManager } from '../../index.ts'
import { deriveTokenPoolConfigPda } from '../../programs/token-pool.ts'
import { forkTo2h, has2hBinary } from '../__tests__/fork-2h.ts'
import { createForkGroup48, createForkLookupTable, sendIxs } from '../__tests__/group-48.ts'
import {
  TEST_POLICY_ENGINE,
  initRulesIx,
  rulesAddress,
  upgradeForkTestEngine,
} from '../__tests__/test-policy-engine.ts'
import { poolGroupAccountLenForChains, poolGroupRecordTableAddresses } from '../accounts.ts'
import { allRoles, setGroupRolesOnFork } from '../roles.test.helpers.ts'
import { SquadsHarness } from '../squads.test.helpers.ts'
import { toPoolGroupSquadsBatch, toPoolGroupSquadsTransaction } from '../squads.ts'
import type { PoolGroupUnsignedTx } from '../write-types.ts'
import type { GeneratePoolGroupPlanResult, SolanaMultiTokenPoolRemoteChainConfig } from './types.ts'

const PROGRAM = '22P6h4QV5wswBX63KCncFGctC9dyVRMjykBBDdhwXjg7'
const G2 = 'AgaDKRcgS8HhC3ZxphuKGouFqHUgx6yyj2z3vaX31nmY'
const SEPOLIA = networkInfo('ethereum-testnet-sepolia').chainSelector
const STATE_OWNER_OFFSET = 8 + 1 + 32 + 32 + 1 + 32 + 32
const SIZES = (process.env.SCALING_N ?? '2,10,30').split(',').map(Number)
const g = { poolProgramAddress: PROGRAM, poolGroupAddress: G2 }

/** One flow's counts. */
type Row = { flow: string; steps: number; txs: number; signatures: number; rounds: number }

describe(
  'planner scaling on the Devnet fork',
  { skip: !isSurfpoolAvailable() || !has2hBinary() || !process.env.SCALING, timeout: 7_200_000 },
  () => {
    for (const N of SIZES)
      it(`N = ${N}`, async () => {
        const owner = Keypair.generate()
        const started = await startFork({ upstreamUrl: rpcEndpoint('RPC_SOLANA_DEVNET') })
        const conn = started.connection
        try {
          const chain = new SolanaChain(conn, networkInfo('solana-devnet'), { apiClient: null })
          const cct = SolanaTokenManager.fromChain(chain)
          // S8a: the fork runs the 2h program, the fixture groups migrated (the shared 2h setup)
          await forkTo2h(chain)
          const sepolia = await EVMChain.fromUrl(await reachableRpcEndpoint('RPC_SEPOLIA'))
          const getChain: ChainGetter = async (selector) => {
            if (selector === SEPOLIA) return sepolia
            throw new CCTParamsInvalidError('test', 'getChain', `no RPC for ${selector}`)
          }
          await conn.confirmTransaction(
            await conn.requestAirdrop(owner.publicKey, 100 * LAMPORTS_PER_SOL),
          )
          const rewrite = async (address: string, offset: number, to: PublicKey) => {
            const info = await conn.getAccountInfo(new PublicKey(address))
            assert.ok(info, `${address} exists`)
            const data = Buffer.from(info.data)
            to.toBuffer().copy(data, offset)
            await surfnetRequest(conn, 'surfnet_setAccount', [
              address,
              {
                data: data.toString('hex'),
                lamports: info.lamports,
                owner: info.owner.toBase58(),
                executable: false,
              },
            ])
          }
          await setGroupRolesOnFork(
            conn,
            new PublicKey(G2),
            allRoles(owner.publicKey),
            owner.publicKey,
          )
          // 22P6h4 allows no self-served pools: on the fork, its upgrade authority deploys them
          await surfnetRequest(conn, 'surfnet_setProgramAuthority', [
            PROGRAM,
            owner.publicKey.toBase58(),
          ])
          const wallet = new AnchorWallet(owner)

          // ── setup (not counted): N fresh mints, pools onboarded on interface 2 ──
          const mints: string[] = []
          for (let i = 0; i < N; i++) {
            const { tokenAddress } = await cct.deployToken({
              decimals: 9,
              withMetaplex: false,
              wallet,
            })
            await cct.onboardToken({
              tokenAddress,
              poolType: 'burn-mint',
              poolProgramAddress: PROGRAM,
              remoteChains: [],
              wallet,
            })
            mints.push(tokenAddress)
          }
          const tokens = mints.map((tokenAddress, i) => ({
            tokenAddress,
            remoteTokens: [
              {
                remoteChainSelector: SEPOLIA,
                remoteTokenAddress: `0x${(0xa000 + i).toString(16).padStart(40, '0')}`,
                remoteTokenDecimals: 18,
              },
            ],
          }))
          const record = await cct.getPoolGroupChain({ ...g, remoteChainSelector: SEPOLIA })
          const { connection, fee, rateLimit } = record.policy
          const remoteChain: SolanaMultiTokenPoolRemoteChainConfig = {
            remoteChainSelector: SEPOLIA,
            remotePools: connection.remotePools,
            poolDataFormat: connection.poolDataFormat,
            rateLimits: rateLimit,
            tokenTransferFeeConfig: fee.tokenTransferFeeConfig,
          }
          const lanes = mints.map((tokenAddress) => ({
            tokenAddress,
            remoteChainSelector: SEPOLIA,
          }))
          const removal = {
            ...g,
            tokenAddress: mints[0]!,
            getChain,
          }
          // S9d: a bound member's leave waits for its outbound drain after the exit lands (the fresh
          // mints never sent, so the run attests it with the other waits)
          const removalSolana = {
            tokenAddresses: mints.slice(1),
            confirmInFlightDrained: lanes,
            confirmOutboundDrained: lanes,
          }
          const rows: Row[] = []
          const perTx: Record<string, number[]> = {}
          const lanesPerTx = (
            name: string,
            steps: { name: string; progress: number; n: number }[],
          ) => {
            for (const s of steps)
              if (s.name === name && s.n) (perTx[name] ??= []).push(s.progress / s.n)
          }

          // ── wallet (signed planners) ──
          {
            const tally = (
              flow: string,
              steps: { name: string; progress: number; hashes: string[] }[],
            ) => {
              const txs = steps.reduce((n, s) => n + s.hashes.length, 0)
              rows.push({
                flow: `${flow} (wallet)`,
                steps: steps.length,
                txs,
                signatures: txs,
                rounds: 0,
              })
              lanesPerTx(
                'materializePoolGroupLanes',
                steps.map((s) => ({ ...s, n: s.hashes.length })),
              )
              lanesPerTx(
                'admitPausedLanes',
                steps.map((s) => ({ ...s, n: s.hashes.length })),
              )
            }
            const base = { ...g, remoteChain, tokenAddresses: 'all-members' as const, getChain }
            const enable = await cct.enableMultiTokenPoolChain({ ...base, wallet })
            assert.equal(enable.blockedBy, undefined, enable.blockedBy?.reason ?? '')
            tally('enable from off', enable.steps)
            const runId = enable.runId
            const landed = enable.steps.map((s) => s.id)
            const onboard = await cct.onboardMultiTokenPoolTokens({
              ...g,
              tokens,
              runId,
              landedStepIds: landed,
              getChain,
              wallet,
            })
            // fresh mints have no Sepolia counterpart: the configuration check may refuse them
            assert.match(onboard.blockedBy?.reason ?? 'lane check refuses', /lane check refuses/)
            tally(`onboard ${N} behind the chain pause (no lift)`, onboard.steps)
            const removed = await cct.removeMultiTokenPoolToken({
              ...removal,
              solana: removalSolana,
              wallet,
            })
            assert.equal(removed.blockedBy, undefined, removed.blockedBy?.reason ?? '')
            tally(`remove ${N}`, removed.steps)
            const lift = await cct.enableMultiTokenPoolChain({
              ...base,
              unpause: true,
              runId,
              landedStepIds: landed,
              wallet,
            })
            assert.equal(lift.blockedBy, undefined, lift.blockedBy?.reason ?? '')
            tally('lift the chain pause', lift.steps)
            const live = await cct.onboardMultiTokenPoolTokens({
              ...g,
              tokens,
              runId,
              getChain,
              solana: { acknowledgeLiveAdmission: true },
              wallet,
            })
            // fresh mints have no Sepolia counterpart: the configuration check may refuse them
            assert.match(live.blockedBy?.reason ?? 'lane check refuses', /lane check refuses/)
            tally(`onboard ${N} onto the live chain (no lift)`, live.steps)
            // the lift: the planner's unpausePoolGroupLanes op, one per mint, under a chain pause so
            // the fresh lanes do not go live (their make-live check would refuse them)
            const chainPause = { ...g, remoteChainSelector: SEPOLIA, getChain, wallet }
            await cct.setPoolGroupChainPause({
              ...chainPause,
              pausedOutbound: true,
              pausedInbound: true,
            })
            const lifts = []
            for (const tokenAddress of mints)
              lifts.push(
                await cct.setPoolGroupLanePause({
                  ...g,
                  tokenAddress,
                  remoteChainSelectors: [SEPOLIA],
                  pausedOutbound: false,
                  pausedInbound: false,
                  wallet,
                }),
              )
            const liftTxs = lifts.reduce((n, r) => n + r.transactions.length, 0)
            rows.push({
              flow: `lift ${N} lane pauses (wallet)`,
              steps: N,
              txs: liftTxs,
              signatures: liftTxs,
              rounds: 0,
            })
            const removedLive = await cct.removeMultiTokenPoolToken({
              ...removal,
              solana: removalSolana,
              wallet,
            })
            assert.equal(removedLive.blockedBy, undefined, removedLive.blockedBy?.reason ?? '')
            tally(`remove ${N} (live chain)`, removedLive.steps)
            // no member left: lifting the chain pause re-opens nothing
            await cct.setPoolGroupChainPause({
              ...chainPause,
              pausedOutbound: false,
              pausedInbound: false,
            })
            // back to 'off' for the Squads run
            await cct.setPoolGroupChainLanes({
              ...g,
              remoteChainSelector: SEPOLIA,
              laneMode: 'off',
              wallet,
            })
          }

          // ── Squads v4 vault (unsigned planners) ──
          const [creator, m1, m2, m3] = [0, 1, 2, 3].map(() => Keypair.generate())
          for (const key of [creator!, m1!, m2!, m3!])
            await conn.confirmTransaction(
              await conn.requestAirdrop(key.publicKey, 10 * LAMPORTS_PER_SOL),
            )
          const squads = new SquadsHarness(conn)
          await squads.create(
            creator!,
            Keypair.generate(),
            [m1!.publicKey, m2!.publicKey, m3!.publicKey],
            2,
          )
          const vault = squads.vault.toBase58()
          await squads.send(
            'fundVault',
            [creator!],
            [
              SystemProgram.transfer({
                fromPubkey: creator!.publicKey,
                toPubkey: squads.vault,
                lamports: 5 * LAMPORTS_PER_SOL,
              }),
            ],
          )
          await setGroupRolesOnFork(conn, new PublicKey(G2), allRoles(squads.vault), squads.vault)
          for (const m of mints)
            await rewrite(
              deriveTokenPoolConfigPda(new PublicKey(PROGRAM), new PublicKey(m)).toBase58(),
              STATE_OWNER_OFFSET,
              squads.vault,
            )
          const landed: string[] = []
          const runId = `scaling-${N}`
          const budget = { executor: 'squads-v4' as const }
          async function waves<Nm extends string>(
            flow: string,
            build: () => Promise<GeneratePoolGroupPlanResult<Nm>>,
          ) {
            const row: Row = {
              flow: `${flow} (Squads)`,
              steps: 0,
              txs: 0,
              signatures: 0,
              rounds: 0,
            }
            let last: GeneratePoolGroupPlanResult<Nm> | undefined
            for (let wave = 0; wave < 20; wave++) {
              last = await build()
              if (!last.ready.length) break
              const { batches, otherActorSteps } = toPoolGroupSquadsBatch({
                ready: last.ready.map((r) => ({ id: r.step.id, transactions: r.transactions })),
                vault,
                snapshots: Object.fromEntries(
                  last.ready.flatMap((r) => (r.snapshot ? [[r.step.id, r.snapshot]] : [])),
                ),
              })
              // S9b/S9d: the leave lookup table (G2 lists fee tokens) is the lookup-table payer's step:
              // a plain wallet transaction of that key, before the vault's batches
              for (const other of otherActorSteps) {
                assert.equal(other.address, creator!.publicKey.toBase58(), JSON.stringify(other))
                for (const id of other.stepIds)
                  for (const tx of last.ready.find((r) => r.step.id === id)!.transactions) {
                    const { blockhash } = await conn.getLatestBlockhash()
                    const v0 = new VersionedTransaction(
                      new TransactionMessage({
                        payerKey: creator!.publicKey,
                        recentBlockhash: blockhash,
                        instructions: tx.instructions,
                      }).compileToV0Message(tx.lookupTables ?? []),
                    )
                    v0.sign([creator!])
                    await conn.confirmTransaction(await conn.sendTransaction(v0), 'confirmed')
                  }
                landed.push(...other.stepIds)
              }
              lanesPerTx(
                'materializePoolGroupLanes',
                last.ready.map((r) => ({ ...r.step, n: r.transactions.length })),
              )
              lanesPerTx(
                'admitPausedLanes',
                last.ready.map((r) => ({ ...r.step, n: r.transactions.length })),
              )
              for (const b of batches) {
                const index = await squads.proposeBatch(m1!, b.transactions)
                await squads.approve(index, m1!, m2!)
                await squads.executeBatch(m3!, index, b.transactions)
                row.rounds++
                // a proposal and two approvals, then an execute per transaction
                row.signatures += 3 + b.transactions.length
                row.txs += b.transactions.length
              }
              row.steps += last.ready.length
              landed.push(...last.ready.map((r) => r.step.id))
            }
            rows.push(row)
            return last!
          }
          const common = { payer: vault, getChain, runId, landedStepIds: landed }
          const base = { ...g, remoteChain, tokenAddresses: 'all-members' as const }
          const enable = await waves('enable from off', () =>
            cct.generateUnsignedEnableMultiTokenPoolChain({
              ...base,
              ...common,
              solana: { budget },
            }),
          )
          assert.equal(enable.blockedBy, undefined, enable.blockedBy?.reason ?? '')
          const onboard = await waves(`onboard ${N} behind the chain pause (no lift)`, () =>
            cct.generateUnsignedOnboardMultiTokenPoolTokens({
              ...g,
              tokens,
              ...common,
              solana: { budget },
            }),
          )
          // fresh mints have no Sepolia counterpart: the configuration check may refuse them
          assert.match(onboard.blockedBy?.reason ?? 'lane check refuses', /lane check refuses/)
          const removed = await waves(`remove ${N}`, () =>
            cct.generateUnsignedRemoveMultiTokenPoolToken({
              ...removal,
              ...common,
              solana: { budget, ...removalSolana, lookupTablePayer: creator!.publicKey.toBase58() },
            }),
          )
          assert.equal(removed.blockedBy, undefined, removed.blockedBy?.reason ?? '')
          await waves('lift the chain pause', () =>
            cct.generateUnsignedEnableMultiTokenPoolChain({
              ...base,
              ...common,
              unpause: true,
              solana: { budget },
            }),
          )
          const live = await waves(`onboard ${N} onto the live chain (no lift)`, () =>
            cct.generateUnsignedOnboardMultiTokenPoolTokens({
              ...g,
              tokens,
              ...common,
              solana: { budget, acknowledgeLiveAdmission: true },
            }),
          )
          // fresh mints have no Sepolia counterpart: the configuration check may refuse them
          assert.match(live.blockedBy?.reason ?? 'lane check refuses', /lane check refuses/)
          // the lift, as on the wallet path: every mint's lift is a ready step of one wave
          const pause = await cct.generateUnsignedSetPoolGroupChainPause({
            ...g,
            remoteChainSelector: SEPOLIA,
            pausedOutbound: true,
            pausedInbound: true,
            payer: vault,
            budget,
          })
          const proposeAll = async (
            ready: { id: string; transactions: typeof pause.transactions }[],
          ) => {
            const { batches } = toPoolGroupSquadsBatch({ ready, vault })
            for (const b of batches) {
              const index = await squads.proposeBatch(m1!, b.transactions)
              await squads.approve(index, m1!, m2!)
              await squads.executeBatch(m3!, index, b.transactions)
            }
            return batches
          }
          await proposeAll([{ id: 'chain-pause', transactions: pause.transactions }])
          const liftReady = []
          for (const tokenAddress of mints)
            liftReady.push({
              id: tokenAddress,
              transactions: (
                await cct.generateUnsignedSetPoolGroupLanePause({
                  ...g,
                  tokenAddress,
                  remoteChainSelectors: [SEPOLIA],
                  pausedOutbound: false,
                  pausedInbound: false,
                  payer: vault,
                  budget,
                })
              ).transactions,
            })
          const liftBatches = await proposeAll(liftReady)
          const liftTxs = liftBatches.reduce((n, b) => n + b.transactions.length, 0)
          rows.push({
            flow: `lift ${N} lane pauses (Squads)`,
            steps: N,
            txs: liftTxs,
            signatures: liftBatches.length * 3 + liftTxs,
            rounds: liftBatches.length,
          })
          await waves(`remove ${N} (live chain)`, () =>
            cct.generateUnsignedRemoveMultiTokenPoolToken({
              ...removal,
              ...common,
              solana: { budget, ...removalSolana, lookupTablePayer: creator!.publicKey.toBase58() },
            }),
          )
          console.log(`S6 scaling N=${N}`, JSON.stringify(rows))
          console.log(`S6 scaling N=${N} lanes per tx`, JSON.stringify(perTx))
          console.log(`S6 scaling N=${N} Squads execute CU`, JSON.stringify(squads.executeCU))
          for (const x of squads.executeCU) assert.ok(x.consumed <= x.limit, JSON.stringify(x))
        } finally {
          await new Promise((r) => setTimeout(r, 1_500))
          await stopFork(started)
        }
      })
  },
)

/** One whole-set writer's measured transaction. */
type Measured = {
  writer: string
  mode: 'wallet' | 'squads'
  bytes: number
  locks: number
  cu: number
}

/** The wire size and account locks of an unsigned transaction compiled for `payer`. */
function measure(
  writer: string,
  payer: PublicKey,
  tx: PoolGroupUnsignedTx,
): Omit<Measured, 'mode'> & { mode: 'wallet' } {
  const message = new TransactionMessage({
    payerKey: payer,
    recentBlockhash: PublicKey.default.toBase58(),
    instructions: tx.instructions,
  }).compileToV0Message(tx.lookupTables ?? [])
  const bytes = 1 + 64 * message.header.numRequiredSignatures + message.serialize().length
  const locks =
    message.staticAccountKeys.length +
    message.addressTableLookups.reduce(
      (n, l) => n + l.writableIndexes.length + l.readonlyIndexes.length,
      0,
    )
  return { writer, mode: 'wallet', bytes, locks, cu: tx.computeUnitLimit }
}

describe(
  'S9e: a pool group at the 48-chain cap on the Devnet fork (the 25th chain, whole-set writers at 48 records, wallet and Squads)',
  { skip: !isSurfpoolAvailable() || !has2hBinary() || !process.env.SCALING, timeout: 3_600_000 },
  () => {
    it('48 chains: growth top-up only; every writer fits with the record table, locks measured (Q16)', async () => {
      const owner = Keypair.generate()
      const started = await startFork({ upstreamUrl: rpcEndpoint('RPC_SOLANA_DEVNET') })
      const conn = started.connection
      const rows: Measured[] = []
      try {
        const chain = new SolanaChain(conn, networkInfo('solana-devnet'), { apiClient: null })
        const cctOf = () =>
          SolanaTokenManager.fromChain(
            new SolanaChain(
              new Connection(conn.rpcEndpoint, 'confirmed'),
              networkInfo('solana-devnet'),
              {
                apiClient: null,
              },
            ),
          )
        await forkTo2h(chain)
        await conn.confirmTransaction(
          await conn.requestAirdrop(owner.publicKey, 200 * LAMPORTS_PER_SOL),
        )
        const wallet = new AnchorWallet(owner)

        // ── the 25th chain grows the group once, 192 B, top-up only ──
        const { group, selectors, growth } = await createForkGroup48(cctOf(), PROGRAM, wallet)
        console.log('S9e 48 chains: the 25th chain', JSON.stringify(growth))
        assert.equal(growth.lengthBefore, poolGroupAccountLenForChains('group', 24))
        assert.equal(growth.lengthAfter, poolGroupAccountLenForChains('group', 48))
        assert.equal(growth.lengthAfter - growth.lengthBefore, 192)
        assert.equal(growth.lamportsAfter, Math.max(growth.lamportsBefore, growth.rentAfter))
        const ref = { poolProgramAddress: PROGRAM, poolGroupAddress: group }
        let read = await cctOf().getPoolGroup(ref)
        assert.equal(read.chainCount, 48)
        assert.equal(read.chainCapacity, 48)
        // every grant for the writes below; the record table above 24 records
        await setGroupRolesOnFork(
          conn,
          new PublicKey(group),
          allRoles(owner.publicKey),
          owner.publicKey,
        )
        const table = await createForkLookupTable(
          conn,
          owner,
          poolGroupRecordTableAddresses(
            new PublicKey(PROGRAM),
            new PublicKey(group),
            selectors,
            [],
          ),
        )
        const budget = { lookupTableAddresses: [table.toBase58()] }

        // ── wallet: the whole-set writers at 48 records ──
        const writers: [
          string,
          (
            payer: string,
            extra: Record<string, unknown>,
          ) => Promise<{ transactions: PoolGroupUnsignedTx[]; snapshot?: MultiTokenPoolSnapshot }>,
        ][] = [
          [
            'set_group_default (fee)',
            (payer, extra) =>
              cctOf().generateUnsignedSetPoolGroupDefault({
                ...ref,
                section: {
                  recordType: 'fee',
                  finalityFeeUSDCents: 5 + rows.length,
                  isEnabled: true,
                },
                payer,
                ...extra,
              }),
          ],
          [
            'set_group_default (destOverhead)',
            (payer, extra) =>
              cctOf().generateUnsignedSetPoolGroupDefault({
                ...ref,
                section: {
                  recordType: 'destOverhead',
                  destGasOverhead: 150_000 + rows.length,
                  destBytesOverhead: 224,
                },
                payer,
                ...extra,
              }),
          ],
          [
            'set_group_settings',
            (payer, extra) =>
              cctOf().generateUnsignedSetPoolGroupSettings({
                ...ref,
                minCCVActivationDelay: 86_400 + rows.length,
                payer,
                ...extra,
              }),
          ],
        ]
        for (const [i, [name, build]] of writers.entries()) {
          const unsigned = await build(owner.publicKey.toBase58(), { budget })
          assert.equal(unsigned.transactions.length, 1, `${name}: one transaction`)
          if (i === 0) {
            // S9e review M1: the re-check judges the transaction with the tables it carries
            const check = await cctOf().checkPoolGroupSnapshot({
              ...ref,
              snapshot: unsigned.snapshot!,
              transaction: unsigned.transactions[0]!,
            })
            assert.equal(check.ok, true, `${name}: ${JSON.stringify(check.changed)}`)
          }
          const m = measure(name, owner.publicKey, unsigned.transactions[0]!)
          rows.push(m)
          assert.ok(m.locks <= 64 && m.bytes <= 1232, JSON.stringify(m))
          // and it lands
          const tx = unsigned.transactions[0]!
          const { blockhash } = await conn.getLatestBlockhash()
          const v0 = new VersionedTransaction(
            new TransactionMessage({
              payerKey: owner.publicKey,
              recentBlockhash: blockhash,
              instructions: tx.instructions,
            }).compileToV0Message(tx.lookupTables ?? []),
          )
          v0.sign([owner])
          await conn.confirmTransaction(await conn.sendTransaction(v0), 'confirmed')
        }

        // ── set_member_remote_tokens at 48 chains: a fresh member lists all 48, then drops them ──
        // (a join needs the group's fee recipient)
        await cctOf().setPoolGroupFeeRecipient({
          ...ref,
          feeRecipient: owner.publicKey.toBase58(),
          wallet,
        })
        await surfnetRequest(conn, 'surfnet_setProgramAuthority', [
          PROGRAM,
          owner.publicKey.toBase58(),
        ])
        const { tokenAddress } = await cctOf().deployToken({
          decimals: 9,
          withMetaplex: false,
          wallet,
        })
        await cctOf().onboardToken({
          tokenAddress,
          poolType: 'burn-mint',
          poolProgramAddress: PROGRAM,
          remoteChains: [],
          wallet,
        })
        await cctOf().joinPoolGroup({
          ...ref,
          poolGroupMembers: [{ tokenAddress, remoteTokens: [] }],
          wallet,
        })
        const all = [
          { remoteChainSelectors: selectors, token: `0x${'5a'.repeat(20)}`, decimals: 18 },
        ]
        const upsert = await cctOf().generateUnsignedSetPoolGroupMemberRemoteTokens({
          ...ref,
          upsert: [{ tokenAddress, remoteTokens: all }],
          payer: owner.publicKey.toBase58(),
          budget,
        })
        for (const [i, t] of upsert.transactions.entries())
          rows.push(measure(`set_member_remote_tokens (add 48) tx ${i}`, owner.publicKey, t))
        await cctOf().setPoolGroupMemberRemoteTokens({
          ...ref,
          upsert: [{ tokenAddress, remoteTokens: all }],
          budget,
          wallet,
        })
        const [member] = (
          await cctOf().getPoolGroupMembers({ ...ref, tokenAddresses: [tokenAddress] })
        ).poolGroupMembers
        assert.equal(member?.remoteTokens.flatMap((r) => r.remoteChainSelectors).length, 48)
        const drop = await cctOf().setPoolGroupMemberRemoteTokens({
          ...ref,
          removeChains: selectors.map((remoteChainSelector) => ({
            tokenAddress,
            remoteChainSelector,
          })),
          budget,
          wallet,
        })
        rows.push({
          writer: 'set_member_remote_tokens (drop 48)',
          mode: 'wallet',
          bytes: 0,
          locks: 0,
          cu: drop.transactions.length,
        })

        // ── a bound exit too large for one transaction without a table (S9d M1): createExitLookupTable ──
        const EXIT_CHAINS = selectors.slice(0, 10)
        const { tokenAddress: Y } = await cctOf().deployToken({
          decimals: 9,
          withMetaplex: false,
          wallet,
        })
        await cctOf().onboardToken({
          tokenAddress: Y,
          poolType: 'burn-mint',
          poolProgramAddress: PROGRAM,
          remoteChains: [],
          wallet,
        })
        await cctOf().joinPoolGroup({
          ...ref,
          poolGroupMembers: [
            {
              tokenAddress: Y,
              remoteTokens: [
                { remoteChainSelectors: EXIT_CHAINS, token: `0x${'6b'.repeat(20)}`, decimals: 18 },
              ],
            },
          ],
          wallet,
        })
        for (const remoteChainSelector of EXIT_CHAINS) {
          // the record's pools (driven lanes trust them); the remote sides are never read here
          await cctOf().setPoolGroupChainPolicy({
            ...ref,
            remoteChainSelector,
            section: {
              recordType: 'remotePool',
              remotePools: [`0x${'7c'.repeat(20)}`],
              poolDataFormat: 'long',
            },
            wallet,
          })
          await cctOf().setPoolGroupChainLanes({
            ...ref,
            remoteChainSelector,
            laneMode: 'all-members',
            drivenLanesPaused: true,
            wallet,
          })
          await cctOf().materializePoolGroupLanes({
            ...ref,
            remoteChainSelector,
            tokenAddresses: [Y],
            wallet,
          })
        }
        const exitLanes = EXIT_CHAINS.map((remoteChainSelector) => ({
          tokenAddress: Y,
          remoteChainSelector,
        }))
        assert.equal(
          (await cctOf().getPoolGroupLanes(ref)).filter((l) => l.tokenAddress === Y).length,
          EXIT_CHAINS.length,
        )
        const unreadable: ChainGetter = (selector) =>
          Promise.reject(new CCTParamsInvalidError('test', 'getChain', `unreadable ${selector}`))
        const exitPlan = await cctOf().getMultiTokenPoolTokenRemovalPlan({
          ...ref,
          tokenAddress: Y,
          getChain: unreadable,
          solana: {
            confirmRemoteOutboundStopped: exitLanes,
            confirmInFlightDrained: exitLanes,
            confirmOutboundDrained: exitLanes,
          },
          payer: owner.publicKey.toBase58(),
        })
        console.log(
          'S9e 48 chains: exit of 10 driven lanes, planned',
          exitPlan.steps.map((x) => x.name).join(','),
          exitPlan.blockedBy?.reason ?? '',
        )
        assert.ok(
          exitPlan.steps.some((x) => x.name === 'createExitLookupTable'),
          'the exit needs its table',
        )
        const exited = await cctOf().removeMultiTokenPoolToken({
          ...ref,
          tokenAddress: Y,
          getChain: unreadable,
          solana: {
            confirmRemoteOutboundStopped: exitLanes,
            confirmInFlightDrained: exitLanes,
            confirmOutboundDrained: exitLanes,
          },
          wallet,
        })
        assert.equal(exited.blockedBy, undefined, exited.blockedBy?.reason ?? '')
        const names = exited.steps.map((x) => x.name)
        console.log('S9e 48 chains: exit landed', names.join(','))
        assert.ok(names.indexOf('createExitLookupTable') < names.indexOf('dropAndUnlink'))
        assert.equal(exited.steps.find((x) => x.name === 'dropAndUnlink')!.hashes.length, 1)
        assert.ok(
          !(await cctOf().getPoolGroupLanes(ref)).some((l) => l.tokenAddress === Y),
          'every lane closed',
        )
        assert.ok(
          !(await cctOf().getPoolGroupMembers(ref)).poolGroupMembers.some(
            (m) => m.tokenAddress === Y,
          ),
          'Y left',
        )

        // ── Squads: the same writers inside vaultTransactionExecute ──
        const [creator, m1, m2, m3] = [0, 1, 2, 3].map(() => Keypair.generate())
        for (const k of [creator!, m1!, m2!, m3!])
          await conn.confirmTransaction(
            await conn.requestAirdrop(k.publicKey, 10 * LAMPORTS_PER_SOL),
          )
        const squads = new SquadsHarness(conn)
        await squads.create(
          creator!,
          Keypair.generate(),
          [m1!.publicKey, m2!.publicKey, m3!.publicKey],
          2,
        )
        const vault = squads.vault
        await squads.send(
          'fundVault',
          [creator!],
          [
            SystemProgram.transfer({
              fromPubkey: creator!.publicKey,
              toPubkey: vault,
              lamports: 5 * LAMPORTS_PER_SOL,
            }),
          ],
        )
        await setGroupRolesOnFork(conn, new PublicKey(group), allRoles(vault), vault)
        const squadsBudget = {
          executor: 'squads-v4' as const,
          lookupTableAddresses: [table.toBase58()],
        }
        const viaSquads = async (
          name: string,
          unsigned: { transactions: PoolGroupUnsignedTx[]; snapshot?: MultiTokenPoolSnapshot },
          recheck = false,
        ) => {
          assert.equal(unsigned.transactions.length, 1, `${name}: one vault transaction`)
          const tx = toPoolGroupSquadsTransaction(unsigned.transactions[0]!, vault.toBase58())
          if (recheck) {
            // S9e review M1: the proposal's re-check judges it with its record table (the vault
            // transaction carries the addresses); without the table the 48 records do not fit
            const check = await cctOf().checkPoolGroupSnapshot({
              ...ref,
              snapshot: unsigned.snapshot!,
              transaction: tx,
            })
            assert.equal(check.ok, true, `${name}: ${JSON.stringify(check.changed)}`)
            const bare = await cctOf().checkPoolGroupSnapshot({
              ...ref,
              snapshot: unsigned.snapshot!,
              transaction: { instructions: tx.instructions },
            })
            assert.equal(bare.ok, false, `${name}: re-checked without its table`)
            console.log(
              `S9e 48 chains: ${name} re-checked without its table:`,
              JSON.stringify(bare.changed),
            )
          }
          const index = await squads.propose(m1!, tx)
          await squads.approve(index, m1!, m2!)
          await squads.execute(m3!, index, tx)
          const size = squads.sizes.get('vaultTransactionExecute')!
          rows.push({
            writer: name,
            mode: 'squads',
            bytes: size.bytes,
            locks: size.locks,
            cu: tx.computeUnitLimit,
          })
          assert.ok(size.locks <= 64, `${name}: ${size.locks} locks`)
        }
        for (const [i, [name, build]] of writers.entries())
          await viaSquads(name, await build(vault.toBase58(), { budget: squadsBudget }), i === 0)
        read = await cctOf().getPoolGroup(ref)
        if (!read.parity.parityCutover)
          await viaSquads(
            'set_parity_cutover',
            await cctOf().generateUnsignedSetPoolGroupParityCutover({
              ...ref,
              cutover: true,
              confirmIrreversible: true,
              payer: vault.toBase58(),
              budget: squadsBudget,
            }),
          )
        // engine writes on the group default under Squads: the op's lock guard is the packer's
        await upgradeForkTestEngine(conn)
        const rulesId = Keypair.generate().publicKey
        await sendIxs(
          conn,
          [owner],
          initRulesIx(owner.publicKey, rulesId, {
            poolProgram: new PublicKey(PROGRAM),
            group: new PublicKey(group),
          }),
        )
        const engineOf = (statics: PublicKey[]) => ({
          program: TEST_POLICY_ENGINE.toBase58(),
          staticAccounts: [rulesAddress(rulesId), ...statics].map(String),
          writableStatics: [],
          onSend: true,
          onReceive: true,
        })
        // a 4-static engine's attach at the 48-record default does not fit a Squads execute (58
        // inner locks; 64 less the 7 execute accounts and the table leave 56): the op refuses it
        // before any send with the engine fixes, not the packer (S9e review m1)
        let attachRefusal = ''
        await assert.rejects(
          cctOf().generateUnsignedSetPoolGroupPolicyEngine({
            ...ref,
            engine: engineOf([SYSVAR_RENT_PUBKEY, SYSVAR_CLOCK_PUBKEY, SystemProgram.programId]),
            payer: vault.toBase58(),
            budget: squadsBudget,
          }),
          (e: unknown) => {
            attachRefusal = e instanceof Error ? e.message : String(e)
            return (
              e instanceof CCTParamsInvalidError &&
              e.context.param === 'engine' &&
              /58 account locks, above the 56 a Squads vault transaction leaves/.test(e.message) &&
              /1 lookup table/.test(e.message) &&
              /fewer of the engine's static accounts/.test(e.message)
            )
          },
        )
        console.log('S9e 48 chains: Squads attach of a 4-static engine:', attachRefusal)
        // a 1-static engine (its rules account) attaches through the vault
        await viaSquads(
          'set_policy_engine (attach, 1 static, group default)',
          await cctOf().generateUnsignedSetPoolGroupPolicyEngine({
            ...ref,
            engine: engineOf([]),
            payer: vault.toBase58(),
            budget: squadsBudget,
          }),
        )
        let swapRefusal = ''
        await assert.rejects(
          cctOf().generateUnsignedSetPoolGroupPolicyEngine({
            ...ref,
            engine: {
              // SPL Memo v2: an executable program the pool allows as an engine
              program: 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr',
              staticAccounts: [0, 1, 2, 3].map(() => Keypair.generate().publicKey.toBase58()),
              writableStatics: [],
              onSend: true,
              onReceive: true,
            },
            payer: vault.toBase58(),
            budget: squadsBudget,
          }),
          (e: unknown) => {
            swapRefusal = e instanceof Error ? e.message : String(e)
            return (
              e instanceof CCTParamsInvalidError &&
              e.context.param === 'skipDetach' &&
              /60 account locks, above the 56/.test(e.message) &&
              /remove the engine \(engine: null\)/.test(e.message)
            )
          },
        )
        console.log('S9e 48 chains: Squads engine swap with detach:', swapRefusal)
      } finally {
        console.log('S9e 48 chains: measured', JSON.stringify(rows))
        await new Promise((r) => setTimeout(r, 1_500))
        await stopFork(started)
      }
    })
  },
)
