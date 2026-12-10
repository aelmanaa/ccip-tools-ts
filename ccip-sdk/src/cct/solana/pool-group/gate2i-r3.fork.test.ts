/**
 * Final SDK fork rerun (note 45), round-3 fork list (note 42): G2-3 / ATA nit (join vault
 * creations), decision 2 / R3-3 (fee-token back-fill and its rerun), decision 4 / R3-6 (pause
 * lifts). G2-7 / R3-5 has no live part on 9aa10b7 (see note 45).
 *
 * Run: `FORK_TESTS=1 node --test src/cct/solana/pool-group/gate2i-r3.fork.test.ts`
 */

import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'

import { NATIVE_MINT, getAssociatedTokenAddressSync } from '@solana/spl-token'
import { type Keypair, ComputeBudgetProgram, PublicKey, SystemProgram } from '@solana/web3.js'

import '../../../index.ts'
import { type EvmRemoteMock, startEvmRemote } from './__tests__/evm-remote-mock.ts'
import { runTableFollowUps, sendRaw } from './__tests__/local-2i-fenced.ts'
import { cctOf, drivenGroup, newGroup, newPoolToken } from './__tests__/local-2i-group.ts'
import { type Local2i, hasLocal2i, startLocal2i, stopAll, wallet } from './__tests__/local-2i.ts'
import { poolGroupPdas } from './accounts.ts'
import type { PoolGroupLaneKey } from './types.ts'

const evidence = (item: string, ...what: unknown[]) =>
  console.log(
    `EVIDENCE ${item}:`,
    ...what.map((w) =>
      typeof w === 'string' ? w : JSON.stringify(w, (_, v) => (typeof v === 'bigint' ? `${v}` : v)),
    ),
  )
const errText = (e: unknown) =>
  e instanceof Error ? `${e.constructor.name}: ${e.message}` : String(e)
const ATA_PROGRAM = new PublicKey('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL')
const lane = (tokenAddress: string, remoteChainSelector: bigint): PoolGroupLaneKey => ({
  tokenAddress,
  remoteChainSelector,
})

describe(
  'gate 2i: round-3 fork list (note 45)',
  { skip: !hasLocal2i(), timeout: 3_600_000 },
  () => {
    let local: Local2i
    let evm: EvmRemoteMock
    let owner: Keypair
    const cct = () => cctOf(local)
    const vaultOf = (mint: string, feeMint: string) => {
      const [v] = PublicKey.findProgramAddressSync(
        [Buffer.from('fee_vault'), new PublicKey(mint).toBuffer()],
        local.pool,
      )
      return getAssociatedTokenAddressSync(new PublicKey(feeMint), v, true)
    }
    const exists = async (a: PublicKey) =>
      !!(await local.connection.getMultipleAccountsInfo([a]))[0]
    const feeMints = async (n: number) => {
      const out: string[] = []
      for (let i = 0; i < n; i++) {
        const { tokenAddress } = await cct().deployToken({
          wallet: wallet(owner),
          decimals: 6,
          tokenProgram: 'spl-token',
          withMetaplex: false,
        })
        out.push(tokenAddress)
      }
      return out
    }

    before(async () => {
      local = await startLocal2i({ rpcPort: 19_700 })
      evm = await startEvmRemote()
      owner = await local.funded(1_000)
    })
    after(async () => {
      await stopAll(evm, local)
    })

    it('G2-3 / ATA nit: 3 members × 4 listed tokens and 1 × 12, no vaults: planned, landed, vaults created; one pre-funded vault address', async () => {
      // 3 × 4
      const g = await newGroup(local, owner, { openMembership: true })
      const four = await feeMints(4)
      await cct().setPoolGroupFeeTokens({ ...g, feeTokens: four, wallet: wallet(owner) })
      const mints = [
        await newPoolToken(local, owner),
        await newPoolToken(local, owner),
        await newPoolToken(local, owner),
      ]
      const params = {
        ...g,
        poolGroupMembers: mints.map((tokenAddress) => ({ tokenAddress, remoteTokens: [] })),
      }
      const plan = await cct().generateUnsignedJoinPoolGroup({
        ...params,
        payer: owner.publicKey.toBase58(),
      })
      const joins = plan.transactions.map(
        (t) => t.instructions.filter((i) => i.programId.equals(local.pool)).length,
      )
      const atas = plan.transactions.map(
        (t) => t.instructions.filter((i) => i.programId.equals(ATA_PROGRAM)).length,
      )
      const r = await cct().joinPoolGroup({ ...params, wallet: wallet(owner) })
      const made = await Promise.all(mints.flatMap((m) => four.map((f) => exists(vaultOf(m, f)))))
      evidence('G2-3 3x4', {
        txs: plan.transactions.length,
        joins,
        atas,
        landed: r.transactions.length,
        vaults: made.filter(Boolean).length,
      })
      // without a table each member's join (5 vault creations) is a packet of its own
      assert.equal(
        joins.reduce((a, b) => a + b, 0),
        3,
      )
      assert.ok(made.every(Boolean), '12 vaults created')
      // with the accounts in a lookup table the packer puts members together (trace and heap)
      const more = [
        await newPoolToken(local, owner),
        await newPoolToken(local, owner),
        await newPoolToken(local, owner),
      ]
      const moreParams = {
        ...g,
        poolGroupMembers: more.map((tokenAddress) => ({ tokenAddress, remoteTokens: [] })),
      }
      const bare = await cct().generateUnsignedJoinPoolGroup({
        ...moreParams,
        payer: owner.publicKey.toBase58(),
      })
      const accounts = [
        ...new Set(
          bare.transactions.flatMap((t) =>
            t.instructions.flatMap((i) =>
              i.keys.filter((k) => !k.isSigner).map((k) => k.pubkey.toBase58()),
            ),
          ),
        ),
      ]
      const t = await runTableFollowUps(
        local,
        owner,
        [],
        [
          {
            operation: 'createLookupTable',
            reason: 'join accounts',
            inputs: { addresses: accounts },
          },
        ],
      )
      const withTable = await cct().generateUnsignedJoinPoolGroup({
        ...moreParams,
        payer: owner.publicKey.toBase58(),
        budget: { lookupTableAddresses: t.tables },
      })
      const joins2 = withTable.transactions.map(
        (x) => x.instructions.filter((i) => i.programId.equals(local.pool)).length,
      )
      await cct().joinPoolGroup({
        ...moreParams,
        budget: { lookupTableAddresses: t.tables },
        wallet: wallet(owner),
      })
      const made2 = await Promise.all(more.flatMap((m) => four.map((f) => exists(vaultOf(m, f)))))
      evidence('G2-3 3x4 with a table', {
        txs: withTable.transactions.length,
        joins: joins2,
        vaults: made2.filter(Boolean).length,
      })
      assert.ok(withTable.transactions.length < 3, 'members share transactions with the table')
      assert.ok(made2.every(Boolean))
      // 1 × 12, one vault address pre-funded
      const g12 = await newGroup(local, owner, { openMembership: true })
      const twelve = await feeMints(12)
      await cct().setPoolGroupFeeTokens({ ...g12, feeTokens: twelve, wallet: wallet(owner) })
      const m12 = await newPoolToken(local, owner)
      const pre = vaultOf(m12, twelve[3]!)
      const fund = await sendRaw(
        local.connection,
        [
          SystemProgram.transfer({
            fromPubkey: owner.publicKey,
            toPubkey: pre,
            lamports: 1_000_000,
          }),
        ],
        [owner],
      )
      assert.ok(fund.ok)
      // without a table the member alone does not fit: refused by name, pointing at the table
      const bare12 = await cct()
        .generateUnsignedJoinPoolGroup({
          ...g12,
          poolGroupMembers: [{ tokenAddress: m12, remoteTokens: [] }],
          payer: owner.publicKey.toBase58(),
        })
        .then(
          () => 'built',
          (e: unknown) => (e instanceof Error ? e.message : String(e)),
        )
      assert.match(bare12, /lookupTableAddresses/)
      const [feeVault] = PublicKey.findProgramAddressSync(
        [Buffer.from('fee_vault'), new PublicKey(m12).toBuffer()],
        local.pool,
      )
      const t12 = await runTableFollowUps(
        local,
        owner,
        [],
        [
          {
            operation: 'createLookupTable',
            reason: 'the group, registry, fee mints and the member fee vaults',
            inputs: {
              addresses: [
                g12.poolGroupAddress,
                poolGroupPdas
                  .groupRegistry(local.pool, new PublicKey(g12.poolGroupAddress))
                  .toBase58(),
                feeVault.toBase58(),
                ...twelve,
                ...twelve.map((f) => vaultOf(m12, f).toBase58()),
              ],
            },
          },
        ],
      )
      const plan12 = await cct().generateUnsignedJoinPoolGroup({
        ...g12,
        poolGroupMembers: [{ tokenAddress: m12, remoteTokens: [] }],
        payer: owner.publicKey.toBase58(),
        budget: { lookupTableAddresses: t12.tables },
      })
      const r12 = await cct().joinPoolGroup({
        ...g12,
        poolGroupMembers: [{ tokenAddress: m12, remoteTokens: [] }],
        budget: { lookupTableAddresses: t12.tables },
        wallet: wallet(owner),
      })
      const made12 = await Promise.all(twelve.map((f) => exists(vaultOf(m12, f))))
      const preInfo = (await local.connection.getMultipleAccountsInfo([pre]))[0]
      evidence('G2-3 1x12 (one pre-funded)', {
        planned: plan12.transactions.length,
        landed: r12.transactions.length,
        vaults: made12.filter(Boolean).length,
        preFundedOwner: preInfo?.owner.toBase58(),
      })
      assert.ok(made12.every(Boolean))
      assert.ok(
        preInfo && !preInfo.owner.equals(SystemProgram.programId),
        'the pre-funded address became the vault',
      )
    })

    it("decision 2 / R3-3: listing a token on a group with members creates their vaults; a skipped creation is made by a rerun with the same list; vaultRentLamports equals the payer's outlay; a send in that token lands", async () => {
      const dg = await drivenGroup(local, evm, { owner: await local.funded(500) })
      const o = dg.owner
      const [A, B] = dg.mints as [string, string]
      const wsol = NATIVE_MINT.toBase58()
      assert.ok(!(await exists(vaultOf(A, wsol))) && !(await exists(vaultOf(B, wsol))))
      const plan = await cct().generateUnsignedSetPoolGroupFeeTokens({
        ...dg.group,
        feeTokens: [wsol],
        payer: o.publicKey.toBase58(),
      })
      const skip = vaultOf(B, wsol)
      const body = plan.transactions.flatMap((t) =>
        t.instructions.filter(
          (i) =>
            !i.programId.equals(ComputeBudgetProgram.programId) &&
            !(i.programId.equals(ATA_PROGRAM) && i.keys.some((k) => k.pubkey.equals(skip))),
        ),
      )
      const skipped = await sendRaw(
        local.connection,
        body,
        [o],
        plan.transactions[0]!.lookupTables ?? [],
      )
      assert.ok(skipped.ok, skipped.ok ? '' : skipped.error)
      assert.ok(await exists(vaultOf(A, wsol)))
      assert.ok(!(await exists(skip)), 'B skipped')
      const before = await local.connection.getBalance(o.publicKey)
      const rerun = await cct().setPoolGroupFeeTokens({
        ...dg.group,
        feeTokens: [wsol],
        wallet: wallet(o),
      })
      let fees = 0
      for (const t of rerun.transactions) {
        const got = await local.connection.getTransaction(t.hash, {
          commitment: 'confirmed',
          maxSupportedTransactionVersion: 0,
        })
        fees += got?.meta?.fee ?? 0
      }
      const spent = before - (await local.connection.getBalance(o.publicKey))
      evidence('decision 2 / R3-3', {
        registry: rerun.registry,
        created: rerun.vaultsCreated.map((v) => v.tokenAddress === B),
        vaultRentLamports: rerun.vaultRentLamports,
        rentLamports: rerun.rentLamports,
        spentMinusFees: spent - fees,
      })
      assert.deepEqual(
        rerun.vaultsCreated.map((v) => v.tokenAddress),
        [B],
      )
      assert.ok(await exists(skip))
      assert.equal(spent - fees, rerun.vaultRentLamports)
      // a send paying in that token (SOL, wrapped) lands
      const sent = await local.chain.sendMessage({
        router: local.router.toBase58(),
        destChainSelector: local.evm,
        message: {
          receiver: `0x${'11'.repeat(20)}`,
          data: '0x',
          tokenAmounts: [{ token: B, amount: 1_000n }],
          extraArgs: { gasLimit: 0n, allowOutOfOrderExecution: true },
        },
        wallet: wallet(o),
      })
      evidence('decision 2 send', { landed: !!sent.tx.hash })
      assert.ok(sent.tx.hash)
    })

    it('decision 4 / R3-6: pause and chain-pause lifts with existing lanes ask no acknowledgement and run the live check; with a laneless admitted member they are refused without it', async () => {
      const dg = await drivenGroup(local, evm, { owner: await local.funded(500) })
      const o = dg.owner
      const base = { ...dg.group, getChain: evm.getChain, wallet: wallet(o) }
      await cct().setPoolGroupPause({ ...base, paused: true })
      const lift = await cct().setPoolGroupPause({ ...base, paused: false })
      await cct().setPoolGroupChainPause({
        ...base,
        remoteChainSelector: local.evm,
        pausedOutbound: true,
        pausedInbound: true,
      })
      const liftChain = await cct().setPoolGroupChainPause({
        ...base,
        remoteChainSelector: local.evm,
        pausedOutbound: false,
        pausedInbound: false,
      })
      evidence('decision 4 lifts', {
        group: { affected: lift.affectedLanes.length, findings: lift.findings.map((f) => f.check) },
        chain: {
          affected: liftChain.affectedLanes.length,
          findings: liftChain.findings.map((f) => f.check),
        },
      })
      assert.ok(lift.affectedLanes.length >= 2, 'the live check ran over the lanes')
      // a laneless admitted member (joined while the group is paused)
      await cct().setPoolGroupPause({ ...base, paused: true })
      const C = await newPoolToken(local, o)
      const rC = await evm.addLane({
        solanaMint: C,
        solanaPoolProgram: local.pool.toBase58(),
        solanaSelector: local.chain.network.chainSelector,
      })
      await cct().joinPoolGroup({
        ...dg.group,
        poolGroupMembers: [
          {
            tokenAddress: C,
            remoteTokens: [
              { remoteChainSelectors: [local.evm], token: rC.remoteToken, decimals: 18 },
            ],
          },
        ],
        wallet: wallet(o),
      })
      const refused = await cct()
        .setPoolGroupPause({ ...base, paused: false })
        .then(
          () => 'landed',
          (e: unknown) => errText(e),
        )
      await cct().setPoolGroupPause({
        ...base,
        paused: false,
        acknowledgeLiveAdmission: [lane(C, local.evm)],
      })
      // the chain pause, same rule
      await cct().setPoolGroupChainPause({
        ...base,
        remoteChainSelector: local.evm,
        pausedOutbound: true,
        pausedInbound: true,
      })
      const D = await newPoolToken(local, o)
      const rD = await evm.addLane({
        solanaMint: D,
        solanaPoolProgram: local.pool.toBase58(),
        solanaSelector: local.chain.network.chainSelector,
      })
      await cct().joinPoolGroup({
        ...dg.group,
        poolGroupMembers: [
          {
            tokenAddress: D,
            remoteTokens: [
              { remoteChainSelectors: [local.evm], token: rD.remoteToken, decimals: 18 },
            ],
          },
        ],
        wallet: wallet(o),
      })
      const refusedChain = await cct()
        .setPoolGroupChainPause({
          ...base,
          remoteChainSelector: local.evm,
          pausedOutbound: false,
          pausedInbound: false,
        })
        .then(
          () => 'landed',
          (e: unknown) => errText(e),
        )
      evidence('decision 4 laneless', {
        group: refused.slice(0, 240),
        chain: refusedChain.slice(0, 240),
      })
      assert.match(refused, /acknowledgeLiveAdmission/)
      assert.match(refusedChain, /acknowledgeLiveAdmission/)
      assert.ok(!refused.includes(dg.mints[0]!), 'only the laneless member is asked')
      await cct().setPoolGroupChainPause({
        ...base,
        remoteChainSelector: local.evm,
        pausedOutbound: false,
        pausedInbound: false,
        acknowledgeLiveAdmission: [lane(C, local.evm), lane(D, local.evm)],
      })
    })
  },
)
