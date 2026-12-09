/**
 * 2i release gate (note 40), item 28: the paged rate-limit binding `Finish` over 256 chain records
 * of a fenced group. A group created before 2h (2g binary `61671e4`, no binding) is the only kind
 * still unbound on a 2i program (2h and 2i bind at creation), so the suite creates one on the 2g
 * binary (raw `create_group`: the SDK refuses 2g writes), upgrades in place to 2h (`7b2843b`,
 * `migratePoolGroup`), then to the final 2i artifact, fences it and grows it to 256 chains with the
 * SDK's record-table follow-ups. Then: a binding session whose first `Finish` page the owner lands is
 * cancelled by the owner (a stranger's cancel is refused once the paged Finish started); a second
 * session's first page is the owner's (with `acceptProved`), every later page a stranger's; the
 * group ends bound.
 *
 * Run: `FORK_TESTS=1 node --test src/cct/solana/pool-group/gate2i-binding.fork.test.ts`
 */

import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'

import { type Keypair, PublicKey, SystemProgram, TransactionInstruction } from '@solana/web3.js'

import '../../../index.ts'
import { CCTParamsInvalidError } from '../../errors.ts'
import { evmSelectors, runTableFollowUps, sendRaw, waitSlots } from './__tests__/local-2i-fenced.ts'
import { cctOf } from './__tests__/local-2i-group.ts'
import {
  type Local2i,
  GATE_DIR,
  POOL_GROUPS_2I_SO,
  hasLocal2i,
  startLocal2i,
  stopAll,
  wallet,
} from './__tests__/local-2i.ts'
import { poolGroupPdas, poolGroupRecordTableAddresses } from './accounts.ts'
import { POOL_GROUP_ROLES } from './types.ts'

const POOL_2G_SO = join(
  homedir(),
  'projects/docs-cct-foundry-notes/solana-groups/artifacts/burnmint_token_pool-61671e4-local.so',
)
const POOL_2G_SHA256 = 'a14b882c48a4c13f71c4f8878cef5c501be95fb857635b21c52b978f3b0ddd5f'
const POOL_2H_SO = join(GATE_DIR, 'stages', 'burnmint_token_pool-7b2843b-local.so')

const evidence = (item: string, ...what: unknown[]) =>
  console.log(
    `EVIDENCE ${item}:`,
    ...what.map((w) =>
      typeof w === 'string' ? w : JSON.stringify(w, (_, v) => (typeof v === 'bigint' ? `${v}` : v)),
    ),
  )

const sighash = (name: string) =>
  createHash('sha256').update(`global:${name}`).digest().subarray(0, 8)

/** 2g `create_group(CreateGroupParams { group_id, max_bps_fee: None, open_membership, min_ccv_activation_delay })`. */
function createGroup2g(program: PublicKey, authority: PublicKey, groupId: PublicKey) {
  const group = poolGroupPdas.group(program, groupId)
  const [eventAuthority] = PublicKey.findProgramAddressSync(
    [Buffer.from('__event_authority')],
    program,
  )
  const data = Buffer.concat([
    sighash('create_group'),
    groupId.toBuffer(),
    Buffer.from([0]), // max_bps_fee: None
    Buffer.from([0]), // open_membership: false
    Buffer.alloc(8), // min_ccv_activation_delay: 0
  ])
  return {
    group,
    ix: new TransactionInstruction({
      programId: program,
      keys: [
        { pubkey: group, isSigner: false, isWritable: true },
        { pubkey: authority, isSigner: true, isWritable: true },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
        { pubkey: eventAuthority, isSigner: false, isWritable: false },
        { pubkey: program, isSigner: false, isWritable: false },
      ],
      data,
    }),
  }
}

describe(
  'gate 2i: the paged binding Finish over 256 records (item 28)',
  {
    skip: !hasLocal2i() || !existsSync(POOL_2G_SO) || !existsSync(POOL_2H_SO),
    timeout: 5_400_000,
  },
  () => {
    let local: Local2i
    let owner: Keypair
    let stranger: Keypair
    let ref: { poolProgramAddress: string; poolGroupAddress: string }
    let tables: string[] = []

    before(async () => {
      local = await startLocal2i({
        rpcPort: 19_300,
        poolSo: POOL_2G_SO,
        poolSha256: POOL_2G_SHA256,
      })
      owner = await local.funded(1_000)
      stranger = await local.funded(50)
    })
    after(async () => {
      await stopAll(local)
    })

    it('a 2g group (unbound), upgraded to 2h and migrated, then to 2i: still unbound', async () => {
      const cct = cctOf(local)
      const before2h = await cct.getPoolGroupFeatures({ poolProgramAddress: local.pool.toBase58() })
      const { group, ix } = createGroup2g(local.pool, owner.publicKey, PublicKey.unique())
      const r = await sendRaw(local.connection, [ix], [owner])
      assert.ok(r.ok, r.ok ? '' : r.error)
      ref = { poolProgramAddress: local.pool.toBase58(), poolGroupAddress: group.toBase58() }
      await local.upgradePool(POOL_2H_SO)
      await cct.migratePoolGroup({ ...ref, wallet: wallet(owner) })
      const on2h = await cct.getPoolGroup(ref)
      await local.upgradePool(POOL_GROUPS_2I_SO)
      const on2i = await cct.getPoolGroup(ref)
      const state = await cct.getPoolGroup2iState({ ...ref, lanes: [] })
      evidence('28 setup', {
        before2h,
        version2h: on2h.version,
        bound2h: on2h.parity.rateLimitDecimals,
        bound2i: on2i.parity.rateLimitDecimals,
        stage: state.programStage,
        steps: state.steps.map((s) => s.operation),
      })
      assert.equal(on2i.parity.rateLimitDecimals, null, 'unbound after both upgrades')
      assert.equal(state.programStage, '2i-b3a')
    })

    it('fenced and grown to 256 chains with the SDK record-table follow-ups', async () => {
      const cct = cctOf(local)
      // a migrated 2g group has its owner as admin only: the owner takes every policy role
      for (const role of POOL_GROUP_ROLES)
        await cct.grantPoolGroupRole({
          ...ref,
          role,
          account: owner.publicKey.toBase58(),
          wallet: wallet(owner),
        })
      const { lookupTableAddress } = await cct.createLookupTable({
        mode: 'createEmpty',
        wallet: wallet(owner),
      })
      await waitSlots(local.connection)
      await cct.appendToLookupTable({
        lookupTableAddress,
        additionalAddresses: poolGroupRecordTableAddresses(
          local.pool,
          new PublicKey(ref.poolGroupAddress),
          [],
          [],
        ).map(String),
        wallet: wallet(owner),
      })
      tables = [lookupTableAddress]
      await waitSlots(local.connection)
      const created = await cct.setPoolGroupFence({
        ...ref,
        action: 'createSync',
        graceSecs: 0,
        budget: { lookupTableAddresses: tables },
        wallet: wallet(owner),
      })
      tables = (await runTableFollowUps(local, owner, tables, created.followUps)).tables
      await cct.setPoolGroupFence({ ...ref, action: 'enable', wallet: wallet(owner) })
      for (const s of evmSelectors(256, [])) {
        const r = await cct.addPoolGroupChain({
          ...ref,
          remoteChainSelector: s,
          budget: { lookupTableAddresses: tables },
          wallet: wallet(owner),
        })
        tables = (await runTableFollowUps(local, owner, tables, r.followUps)).tables
      }
      const g = await cct.getPoolGroup(ref)
      evidence('28 grown', { chains: g.remoteChainSelectors.length, fenced: g.fenced, tables })
      assert.equal(g.remoteChainSelectors.length, 256)
      assert.equal(g.fenced, true)
      // the group's records span two tables, built from the follow-ups (the first held only the
      // group before any chain: round 2's fix of the record-table marker)
      assert.equal(tables.length, 2, tables.join())
    })

    it('session 1: the owner lands the first Finish page, a stranger cannot cancel, the owner cancels', async () => {
      const cct = cctOf(local)
      await cct.setPoolGroupRateLimitDecimals({
        ...ref,
        step: { kind: 'begin', decimals: 9 },
        budget: { lookupTableAddresses: tables },
        wallet: wallet(owner),
      })
      const finish = await cct.generateUnsignedSetPoolGroupRateLimitDecimals({
        ...ref,
        step: { kind: 'finish' },
        payer: owner.publicKey.toBase58(),
        budget: { lookupTableAddresses: tables },
      })
      const locks = finish.transactions.map(
        (t) =>
          new Set(
            t.instructions.flatMap((i) => [
              i.programId.toBase58(),
              ...i.keys.map((k) => k.pubkey.toBase58()),
            ]),
          ).size,
      )
      evidence('28 session 1 finish plan', { pages: finish.transactions.length, locks })
      assert.ok(finish.transactions.length >= 5, 'paged: 256 records over pages')
      assert.ok(locks.every((l) => l + 1 <= 64))
      const first = finish.transactions[0]!
      const r = await sendRaw(local.connection, first.instructions, [owner], first.lookupTables)
      assert.ok(r.ok, r.ok ? '' : r.error)
      const g = await cct.getPoolGroup(ref)
      assert.equal(g.parity.rateLimitDecimals, null, 'not bound after one page')
      // once the paged Finish started, only the owner cancels (2i b2 fix round 1, M-1)
      const refused = await cct
        .generateUnsignedSetPoolGroupRateLimitDecimals({
          ...ref,
          step: { kind: 'cancel' },
          payer: stranger.publicKey.toBase58(),
        })
        .then(
          () => 'built',
          (e: unknown) =>
            e instanceof CCTParamsInvalidError
              ? `${String(e.context.param)}: ${e.message.slice(0, 160)}`
              : String(e),
        )
      evidence('28 stranger cancel', refused)
      assert.match(refused, /^authority/)
      await cct.setPoolGroupRateLimitDecimals({
        ...ref,
        step: { kind: 'cancel' },
        wallet: wallet(owner),
      })
      const after1 = await cct.getPoolGroup(ref)
      evidence('28 cancelled', {
        session: after1.parity.bindingSession,
        bound: after1.parity.rateLimitDecimals,
      })
      assert.equal(after1.parity.bindingSession, null)
      assert.equal(after1.parity.rateLimitDecimals, null)
    })

    it("session 2: the owner's first page (acceptProved), every later page a stranger's; the group ends bound", async () => {
      const cct = cctOf(local)
      await cct.setPoolGroupRateLimitDecimals({
        ...ref,
        step: { kind: 'begin', decimals: 9 },
        budget: { lookupTableAddresses: tables },
        wallet: wallet(owner),
      })
      const ownerPlan = await cct.generateUnsignedSetPoolGroupRateLimitDecimals({
        ...ref,
        step: { kind: 'finish', acceptProved: true },
        payer: owner.publicKey.toBase58(),
        budget: { lookupTableAddresses: tables },
      })
      const first = ownerPlan.transactions[0]!
      const r = await sendRaw(local.connection, first.instructions, [owner], first.lookupTables)
      assert.ok(r.ok, r.ok ? '' : r.error)
      // the rest by anyone: re-planned with the stranger as payer and signer
      const rest = await cct.generateUnsignedSetPoolGroupRateLimitDecimals({
        ...ref,
        step: { kind: 'finish' },
        payer: stranger.publicKey.toBase58(),
        budget: { lookupTableAddresses: tables },
      })
      const landed: string[] = []
      for (const tx of rest.transactions) {
        const p = await sendRaw(local.connection, tx.instructions, [stranger], tx.lookupTables)
        landed.push(p.ok ? 'ok' : p.error)
      }
      const g = await cct.getPoolGroup(ref)
      evidence('28 session 2', {
        ownerPages: 1,
        strangerPages: rest.transactions.length,
        landed,
        bound: g.parity.rateLimitDecimals,
        session: g.parity.bindingSession,
      })
      assert.ok(
        landed.every((x) => x === 'ok'),
        landed.join(),
      )
      assert.equal(g.parity.rateLimitDecimals, 9)
      assert.equal(g.parity.bindingSession, null)
    })
  },
)
