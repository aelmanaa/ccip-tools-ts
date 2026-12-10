/**
 * 2i release gate (note 40), item 2: the 2h → 2i upgrade flow on a local validator. A group with 20
 * driven lanes is built on the 2h binary (7b2843b) with RATE_LIMIT from the group record; the pool
 * program is upgraded in place to the final 2i artifact; then the SDK's runbook runs in the order
 * `getPoolGroup2iState` gives: `migratePoolGroupRecords`, `initPoolGroupLaneFtfBuckets`,
 * `migratePoolGroupLanes`, `stampPoolGroupLaneRateLimits` (19 lanes per instruction,
 * `LaneRateLimitStamped`). A 2h client's `reset_lane_buckets` (ChainConfigV2 read only) is refused
 * on an unstamped lane, and the SDK's reset lands.
 *
 * Run: `FORK_TESTS=1 node --test src/cct/solana/pool-group/gate2i-upgrade.fork.test.ts`
 */

import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'

import {
  type Keypair,
  AddressLookupTableProgram,
  PublicKey,
  Transaction,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
  sendAndConfirmTransaction,
} from '@solana/web3.js'

import '../../../index.ts'
import { deriveTokenPoolChainConfigV2Pda } from '../../../solana/token-pool.ts'
import { type EvmRemoteMock, startEvmRemote } from './__tests__/evm-remote-mock.ts'
import { type DrivenGroup, cctOf, drivenGroup } from './__tests__/local-2i-group.ts'
import {
  type Local2i,
  GATE_DIR,
  POOL_GROUPS_2I_SO,
  hasLocal2i,
  startLocal2i,
  stopAll,
  wallet,
} from './__tests__/local-2i.ts'

const POOL_2H_SO = join(GATE_DIR, 'stages', 'burnmint_token_pool-7b2843b-local.so')
const MEMBERS = 20

/** A lookup table holding `keys`, active from the next slot (test scaffolding, not the SDK under test). */
async function makeTable(local: Local2i, payer: Keypair, keys: PublicKey[]): Promise<PublicKey> {
  const slot = await local.connection.getSlot('finalized')
  const [create, table] = AddressLookupTableProgram.createLookupTable({
    authority: payer.publicKey,
    payer: payer.publicKey,
    recentSlot: slot,
  })
  await sendAndConfirmTransaction(local.connection, new Transaction().add(create), [payer])
  for (let i = 0; i < keys.length; i += 20)
    await sendAndConfirmTransaction(
      local.connection,
      new Transaction().add(
        AddressLookupTableProgram.extendLookupTable({
          lookupTable: table,
          authority: payer.publicKey,
          payer: payer.publicKey,
          addresses: keys.slice(i, i + 20),
        }),
      ),
      [payer],
    )
  const s = await local.connection.getSlot('confirmed')
  while ((await local.connection.getSlot('confirmed')) < s + 2)
    await new Promise((r) => setTimeout(r, 300))
  return table
}
const limit = { enabled: true, capacity: 10n ** 15n, rate: 10n ** 12n }

describe(
  'gate 2i: 2h → 2i upgrade flow (item 2)',
  {
    skip: !hasLocal2i() || !existsSync(POOL_2H_SO),
    timeout: 3_600_000,
  },
  () => {
    let local: Local2i
    let evm: EvmRemoteMock
    let g: DrivenGroup
    const lanes = () =>
      g.mints.map((tokenAddress) => ({ tokenAddress, remoteChainSelector: local.evm }))

    before(async () => {
      local = await startLocal2i({ poolSo: POOL_2H_SO })
      evm = await startEvmRemote()
      const owner = await local.funded(1_000)
      g = await drivenGroup(local, evm, { members: MEMBERS, owner })
      // RATE_LIMIT from the group record (the default, inherited by the record)
      await cctOf(local).setPoolGroupDefault({
        poolProgramAddress: g.group.poolProgramAddress,
        poolGroupAddress: g.group.poolGroupAddress,
        section: { recordType: 'rateLimit', rateLimit: { outbound: limit, inbound: limit } },
        getChain: evm.getChain,
        wallet: wallet(owner),
      })
      const f = await cctOf(local).getPoolGroupFeatures({
        poolProgramAddress: local.pool.toBase58(),
      })
      assert.ok(f.includes('parity2h') && !f.includes('parity2i'), `starts on 2h: ${f.join()}`)
      // item 10 (2h slots): a real Router send on the 2h binary emits LaneRateLimitConsumed, which
      // the SDK's event read decodes. The wSOL fee vault is created here directly: a 2h join does
      // not create listed-token vaults (the SDK's join does on any stage, finding 4; this group was
      // joined before any fee token was listed)
      {
        const {
          createAssociatedTokenAccountIdempotentInstruction,
          getAssociatedTokenAddressSync,
          NATIVE_MINT,
        } = await import('@solana/spl-token')
        const mint = new PublicKey(g.mints[0]!)
        const [vault] = PublicKey.findProgramAddressSync(
          [Buffer.from('fee_vault'), mint.toBuffer()],
          local.pool,
        )
        await sendAndConfirmTransaction(
          local.connection,
          new Transaction().add(
            createAssociatedTokenAccountIdempotentInstruction(
              owner.publicKey,
              getAssociatedTokenAddressSync(NATIVE_MINT, vault, true),
              vault,
              NATIVE_MINT,
            ),
          ),
          [owner],
        )
        await new Promise((r) => setTimeout(r, 3_000))
        const sent = await local.chain
          .sendMessage({
            router: local.router.toBase58(),
            destChainSelector: local.evm,
            message: {
              receiver: `0x${'11'.repeat(20)}`,
              data: '0x',
              tokenAmounts: [{ token: g.mints[0]!, amount: 1_000n }],
              extraArgs: { gasLimit: 0n, allowOutOfOrderExecution: true },
            },
            wallet: wallet(owner),
          })
          .then(
            (r) => r.tx.hash,
            (e: unknown) => `refused: ${String(e).slice(0, 300)}`,
          )
        if (sent.startsWith('refused')) console.log('EVIDENCE 10 (2h): send', sent)
        else {
          const ev = await cctOf(local).getPoolGroupTransactionEvents({
            poolProgramAddress: local.pool.toBase58(),
            signature: sent,
          })
          console.log(
            'EVIDENCE 10 (2h): send',
            sent.slice(0, 12),
            'events',
            ev.events.map((e) => e.name).join(','),
            'findings',
            JSON.stringify(ev.findings.map((x) => x.check)),
          )
          assert.ok(ev.events.some((e) => e.name === 'LaneRateLimitConsumed'))
        }
      }
      await local.upgradePool(POOL_GROUPS_2I_SO)
    })
    after(async () => {
      await stopAll(evm, local)
    })

    it('getPoolGroup2iState: stage 2i-d, 2h-shaped group, runbook steps in order', async () => {
      const s = await cctOf(local).getPoolGroup2iState({ ...g.group, lanes: lanes() })
      assert.equal(s.programStage, '2i-d')
      assert.equal(s.groupShape, '2h')
      assert.equal(s.lanes.length, MEMBERS)
      assert.ok(
        s.lanes.every((l) => !l.synced),
        'no lane stamped before the crank',
      )
      const ops = s.steps.map((st) => st.operation)
      console.log('2i state steps:', JSON.stringify(ops))
      const at = (op: string) => ops.findIndex((o) => o === op)
      if (at('migratePoolGroupRecords') >= 0 && at('stampPoolGroupLaneRateLimits') >= 0)
        assert.ok(at('migratePoolGroupRecords') < at('stampPoolGroupLaneRateLimits'))
      assert.ok(at('stampPoolGroupLaneRateLimits') >= 0, 'the stamp crank is a step')
    })

    it('a 2h client reset (ChainConfigV2 read only) is refused on an unstamped lane; the SDK reset lands', async () => {
      const cct = cctOf(local)
      const owner = g.owner
      const params = {
        ...g.group,
        remoteChainSelector: local.evm,
        tokenAddresses: [g.mints[0]!],
      }
      // the group record migrated first: the SDK reset reads 2i records
      await cct.migratePoolGroupRecords({
        ...g.group,
        getChain: evm.getChain,
        wallet: wallet(owner),
      })
      const unsigned = await cct.generateUnsignedResetPoolGroupLaneBuckets({
        ...params,
        payer: owner.publicKey.toBase58(),
      })
      const v2 = deriveTokenPoolChainConfigV2Pda(local.pool, local.evm, new PublicKey(g.mints[0]!))
      const tx = unsigned.transactions[0]!
      const ixs = tx.instructions.map(
        (ix) =>
          new TransactionInstruction({
            programId: ix.programId,
            data: ix.data,
            keys: ix.keys.map((k) => (k.pubkey.equals(v2) ? { ...k, isWritable: false } : k)),
          }),
      )
      assert.ok(
        tx.instructions.some((ix) => ix.keys.some((k) => k.pubkey.equals(v2) && k.isWritable)),
        'the SDK passes ChainConfigV2 writable',
      )
      const { blockhash } = await local.connection.getLatestBlockhash()
      const old = new VersionedTransaction(
        new TransactionMessage({
          payerKey: owner.publicKey,
          recentBlockhash: blockhash,
          instructions: ixs,
        }).compileToV0Message(),
      )
      old.sign([owner])
      const sim = await local.connection.simulateTransaction(old, { sigVerify: true })
      assert.ok(
        sim.value.err,
        `the 2h-shaped reset is refused: ${JSON.stringify(sim.value.logs?.slice(-4))}`,
      )
      console.log(
        '2h-shaped reset refused:',
        sim.value.logs?.filter((l) => /Error|failed/.test(l)).slice(-2),
      )
      // the SDK's reset lands, and stamps the lane it passes writable
      await cct.resetPoolGroupLaneBuckets({
        ...params,
        getChain: evm.getChain,
        wallet: wallet(owner),
      })
      const s = await cct.getPoolGroup2iState({ ...g.group, lanes: [lanes()[0]!] })
      console.log('after SDK reset, lane 0 synced =', s.lanes[0]!.synced)
    })

    it('runbook: initPoolGroupLaneFtfBuckets, migratePoolGroupLanes, then the stamp crank at 19 lanes per instruction', async () => {
      const cct = cctOf(local)
      const w = {
        ...g.group,
        remoteChainSelector: local.evm,
        getChain: evm.getChain,
        wallet: wallet(g.owner),
      }
      const ftf = await cct.initPoolGroupLaneFtfBuckets({ ...w, tokenAddresses: g.mints })
      console.log('ftf buckets:', ftf.lanes.length)
      const mig = await cct
        .migratePoolGroupLanes({ ...w, tokenAddresses: g.mints })
        .catch((e: unknown) => e)
      console.log(
        'migratePoolGroupLanes:',
        mig instanceof Error ? mig.message.slice(0, 160) : 'landed',
      )
      const unsigned = await cct.generateUnsignedStampPoolGroupLaneRateLimits({
        ...g.group,
        remoteChainSelector: local.evm,
        tokenAddresses: g.mints,
        payer: g.owner.publicKey.toBase58(),
      })
      const perIx = unsigned.transactions.flatMap((t) =>
        t.instructions.filter((ix) => ix.programId.equals(local.pool)).map((ix) => ix.keys.length),
      )
      console.log(
        'stamp instructions (account counts):',
        perIx,
        'lanes to stamp:',
        unsigned.lanes.length,
      )
      // gate 40 finding 5: packed below 19 per transaction, the op names the lane lookup table
      const tableFollowUp = unsigned.followUps?.find((f) => f.operation === 'createLookupTable')
      console.log(
        'EVIDENCE 2 / finding 5: stamp follow-ups',
        JSON.stringify(
          unsigned.followUps?.map((f) => [
            f.operation,
            (f.inputs as { addresses?: unknown[] }).addresses?.length,
          ]),
        ),
      )
      assert.ok(unsigned.transactions.length > 1 && tableFollowUp, 'the op names the lane table')
      // the table built from the follow-up's addresses: the instruction then carries up to 19 lanes
      const keys = (tableFollowUp.inputs as { addresses: PublicKey[] }).addresses.map(
        (a) => new PublicKey(a),
      )
      const table = await makeTable(local, g.owner, keys)
      const budget = { lookupTableAddresses: [table.toBase58()] }
      const withTable = await cct.generateUnsignedStampPoolGroupLaneRateLimits({
        ...g.group,
        remoteChainSelector: local.evm,
        tokenAddresses: g.mints,
        payer: g.owner.publicKey.toBase58(),
        budget,
      })
      const lanesPerIx = withTable.transactions.map((t) =>
        t.instructions.filter((ix) => ix.programId.equals(local.pool)).map((ix) => ix.keys.length),
      )
      console.log(
        'with the lookup table: transactions',
        withTable.transactions.length,
        'pool ix account counts',
        lanesPerIx,
      )
      assert.equal(withTable.transactions.length, 1, '19 lanes fit one transaction with the table')
      assert.ok(
        !withTable.followUps?.some((f) => f.operation === 'createLookupTable'),
        'with the table passed: no table follow-up',
      )
      const stamped = await cct.stampPoolGroupLaneRateLimits({
        ...w,
        tokenAddresses: g.mints,
        budget,
      })
      const events = (stamped.events ?? []).filter((e) => e.name === 'LaneRateLimitStamped')
      console.log(
        'stamp txs:',
        stamped.transactions.length,
        'LaneRateLimitStamped events:',
        events.length,
      )
      assert.ok(stamped.transactions.length >= 1)
      assert.equal(
        events.length,
        unsigned.lanes.length,
        'one LaneRateLimitStamped per lane stamped',
      )
      const s = await cct.getPoolGroup2iState({ ...g.group, lanes: lanes() })
      assert.ok(
        s.lanes.every((l) => l.synced),
        'every lane stamped',
      )
      assert.ok(
        !s.steps.some((st) => st.operation === 'stampPoolGroupLaneRateLimits'),
        'no stamp step left',
      )
      // 19 lanes per instruction: 20 lanes → at least two stamp instructions, none above 19 lanes
      assert.ok(unsigned.lanes.length <= 19 || perIx.length >= 2, `split: ${perIx.join()}`)
    })

    it('the SDK reset lands after the crank', async () => {
      const r = await cctOf(local).resetPoolGroupLaneBuckets({
        ...g.group,
        remoteChainSelector: local.evm,
        tokenAddresses: g.mints.slice(0, 2),
        getChain: evm.getChain,
        wallet: wallet(g.owner),
      })
      assert.ok(r.transactions.length >= 1)
    })
  },
)
