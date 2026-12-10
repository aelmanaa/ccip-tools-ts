/**
 * 2i release gate items 43 and F-14 at 256 entries (note 45, the 2i-d program 9aa10b7: the 256-chain
 * member list is written through `update_member_remote_tokens` chunks), and the member CCV sync
 * rows of the final rerun: round 3's G2-1/G2-2/R3-1/R3-4 (landed CU against the SDK's limit,
 * the 3-member batch of later slices, a moved-default sync), R3-2 (every set gains a pending set),
 * G2-2 gap 2 (a foreign record in a batch with a later slice), note 43 scenario 8 (a lone heavy
 * later slice retried one chain at a time), the Squads nit (a Squads-executed member crank), F-10
 * (the `MintCcvMapFull` exits during an open fenced SECURITY session) and F-16 (a batch refused in
 * simulation, then split).
 *
 * SDK stage 2i-e (program 19508f7, review 46-B R1.8 gate; the binary `local-2i.ts` pins): R3-2 must
 * land with no 6214 and no drop, its classes moving through the transient ninth set (records only);
 * a delay-0 variant (E2-0 shape: every set moves at once) needs records only and ends at 8 sets;
 * F-10's mid-session case now lands: opted out of the spill the stale entry is dropped (owner
 * writable), a read-only owner is refused 6217 by name, and the next plan re-adds the chain onto
 * its lane copy.
 *
 * A fenced group grows to 256 chains; every record inherits a FEE and overhead default and gets
 * its CONNECTION pools; members A, B, C list every chain (A's list written in update chunks, CU
 * recorded) and have a driven lane (paused) on each; each chain record carries one of seven
 * chain-specific maximal sets and the group default is maximal too, so each section holds 8
 * maximal sets and 256 entries.
 *
 * Run: `FORK_TESTS=1 node --test src/cct/solana/pool-group/gate2i-scale.fork.test.ts`
 */

import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'

import { Keypair, PublicKey, TransactionInstruction } from '@solana/web3.js'

import '../../../index.ts'
import { deriveTokenPoolConfigPda } from '../programs/token-pool.ts'
import { type EvmRemoteMock, startEvmRemote } from './__tests__/evm-remote-mock.ts'
import { DEFAULT, ccvGroup, chainNow, laneRaw, mintSection } from './__tests__/local-2i-ccv.ts'
import { type CuRow, landRecorded, poolInstructions } from './__tests__/local-2i-cu.ts'
import { evmSelectors, runTableFollowUps, waitSlots } from './__tests__/local-2i-fenced.ts'
import { cctOf, newPoolToken } from './__tests__/local-2i-group.ts'
import { squadsArgs } from './__tests__/local-2i-squads.ts'
import { type Local2i, hasLocal2i, startLocal2i, stopAll, wallet } from './__tests__/local-2i.ts'
import { poolGroupRecordTableAddresses } from './accounts.ts'
import type { MintCcvSchedule } from './mint-ccv.ts'
import { SQUADS_V4_PROGRAM_ID } from './squads-v4-idl.test.helpers.ts'
import { SquadsHarness, squadsPdas } from './squads.test.helpers.ts'
import { toPoolGroupSquadsTransaction } from './squads.ts'
import type { PoolGroupSectionUpdate, PoolGroupUnsignedTx } from './write-types.ts'

const evidence = (item: string, ...what: unknown[]) =>
  console.log(
    `EVIDENCE ${item}:`,
    ...what.map((w) =>
      typeof w === 'string' ? w : JSON.stringify(w, (_, v) => (typeof v === 'bigint' ? `${v}` : v)),
    ),
  )
const errText = (e: unknown) =>
  e instanceof Error ? `${e.constructor.name}: ${e.message}` : String(e)

/** The member list: every chain of the group (2i-d: written in update chunks). */
const CHAINS = 256

const key = (n: number) => new PublicKey(Buffer.alloc(32, n)).toBase58()
/** A maximal list: the defaults and seven verifiers (8 entries), distinct per `set`. */
const maxList = (set: number) => [
  DEFAULT,
  ...Array.from({ length: 7 }, (_, i) => key(10 + set * 8 + i)),
]

/** The chains each `syncMemberCcvs` instruction of a planned transaction covers, per member. */
const slicesOf = (local: Local2i, t: PoolGroupUnsignedTx) =>
  poolInstructions(local, t)
    .filter((p) => p.decoded?.name === 'syncMemberCcvs')
    .map((p) => {
      const d = p.decoded!.data as {
        params?: { recordCount?: number; members?: { laneCount?: number }[] }
      }
      return (d.params?.members ?? []).map((m) => m.laneCount ?? 0)
    })

describe(
  'gate 2i: member CCV sync at 256 entries (items 43, F-14, note 45 CCV rows)',
  { skip: !hasLocal2i(), timeout: 10_800_000 },
  () => {
    let local: Local2i
    let evm: EvmRemoteMock
    let owner: Keypair
    let squads: SquadsHarness
    let m1: Keypair
    let m2: Keypair
    let ref: { poolProgramAddress: string; poolGroupAddress: string }
    let A: string
    let B: string
    let C: string
    let tables: string[] = []
    let chains: bigint[] = []
    const cu: CuRow[] = []
    const cct = () => cctOf(local)
    /** The chain-specific set chain `i` is on before the delay-0 move. */
    const baseSet = (i: number) =>
      i === 50 && moved50 ? 3 : i >= 1 && i <= 40 && moved40 ? (i + 1) % 7 : i % 7
    /**
     * The chain-specific set chain `i` is on: i % 7, chains 1-40 moved one on, chain 50 on 3; after
     * the 2i-e delay-0 move, 18 more (lists 18-24, distinct from every other list here).
     */
    const currentSet = (i: number) => baseSet(i) + (delay0Moved ? 18 : 0)
    /** Whether the 2i-e delay-0 variant ran. */
    let delay0Moved = false
    /** Whether the G2-1 change (chains 1-40) and F-14's (chain 50) ran (a filtered run skips them). */
    let moved40 = false
    let moved50 = false
    /** A lists Sepolia too (256 entries); B and C list the other 255 chains. */
    const entriesOf = (m: string) => (m === A ? CHAINS : CHAINS - 1)
    /** R3-2's activation time (every record's pending set). */
    let pendingAt = 0n

    const sync = async (tag: string, mints: string[], extra: Record<string, unknown> = {}) => {
      const plan = await cct().generateUnsignedSyncPoolGroupMemberCCVs({
        ...ref,
        tokenAddresses: mints,
        payer: owner.publicKey.toBase58(),
        budget: { lookupTableAddresses: tables },
        ...extra,
      })
      const shape = plan.transactions.map((t) => slicesOf(local, t))
      evidence(`${tag} plan`, { txs: plan.transactions.length, slices: shape })
      const rows = await landRecorded(local, tag, plan.transactions, [owner])
      cu.push(...rows)
      return { plan, rows, shape }
    }
    /**
     * Fork-run F-1/F-2 follow-up: A's 256 lanes on the mint copy with an entry each, as item 43's
     * first sync leaves them. A case run alone (a name filter) has no such sync behind it: its
     * plan would be A's first sync (every lane passed with its record) and no entry could drop.
     */
    const ensureOnCopy = async (tag: string) => {
      const sec = await mintSection(local, A)
      if (!sec || sec.chains.length < CHAINS) await sync(`${tag}: A's first sync`, [A])
      assert.equal((await mintSection(local, A))?.chains.length, CHAINS, `${tag}: A on the copy`)
    }
    const confirmAll = (s: bigint) =>
      [A, B, C].map((tokenAddress) => ({ tokenAddress, remoteChainSelector: s }))

    before(async () => {
      local = await startLocal2i({
        rpcPort: 19_400,
        extraArgs: (work) =>
          squadsArgs(
            work,
            SQUADS_V4_PROGRAM_ID,
            squadsPdas.programConfig().toBase58(),
            Keypair.generate().publicKey.toBase58(),
          ),
      })
      evm = await startEvmRemote()
      owner = await local.funded(1_000)
      for (let i = 0; i < 3; i++) await local.fund(owner.publicKey, 1_000)
      m1 = await local.funded(50)
      m2 = await local.funded(50)
      squads = new SquadsHarness(local.connection)
      await squads.create(m1, Keypair.generate(), [m1.publicKey, m2.publicKey], 2)
      await local.fund(squads.vault, 200)
      const g = await ccvGroup(local, evm, { members: 1, owner })
      ref = g.group
      A = g.mints[0]!
      const { lookupTableAddress } = await cct().createLookupTable({
        mode: 'createEmpty',
        wallet: wallet(owner),
      })
      await waitSlots(local.connection)
      await cct().appendToLookupTable({
        lookupTableAddress,
        additionalAddresses: poolGroupRecordTableAddresses(
          local.pool,
          new PublicKey(ref.poolGroupAddress),
          [local.evm],
          [],
        ).map(String),
        wallet: wallet(owner),
      })
      tables = [lookupTableAddress]
      await waitSlots(local.connection)
      const created = await cct().setPoolGroupFence({
        ...ref,
        action: 'createSync',
        graceSecs: 0,
        budget: { lookupTableAddresses: tables },
        wallet: wallet(owner),
      })
      tables = (await runTableFollowUps(local, owner, tables, created.followUps)).tables
      await cct().setPoolGroupFence({ ...ref, action: 'enable', wallet: wallet(owner) })
      const remotePool = g.remotes[0]!.remotePool
      const sections: PoolGroupSectionUpdate[] = [
        { recordType: 'destOverhead', destGasOverhead: 300_000, destBytesOverhead: 224 },
        {
          recordType: 'fee',
          isEnabled: true,
          finalityFeeUSDCents: 25,
          fastFinalityFeeUSDCents: 40,
          finalityTransferFeeBps: 10,
          fastFinalityTransferFeeBps: 10,
        },
      ]
      for (const section of sections)
        await cct().setPoolGroupDefault({
          ...ref,
          section,
          budget: { lookupTableAddresses: tables },
          getChain: evm.getChain,
          wallet: wallet(owner),
        })
      chains = [local.evm, ...evmSelectors(CHAINS - 1, [local.evm])]
      for (const s of chains.slice(1)) {
        const r = await cct().addPoolGroupChain({
          ...ref,
          remoteChainSelector: s,
          budget: { lookupTableAddresses: tables },
          wallet: wallet(owner),
        })
        tables = (await runTableFollowUps(local, owner, tables, r.followUps)).tables
      }
      await cct()
        .syncPoolGroupRecords({
          ...ref,
          budget: { lookupTableAddresses: tables },
          wallet: wallet(owner),
        })
        .catch(() => undefined)
      B = await newPoolToken(local, owner, 9)
      C = await newPoolToken(local, owner, 9)
      await cct().joinPoolGroup({
        ...ref,
        poolGroupMembers: [B, C].map((tokenAddress) => ({ tokenAddress, remoteTokens: [] })),
        wallet: wallet(owner),
      })
      // every member lists every chain: 2i-d update chunks (A keeps its Sepolia entry)
      for (const m of [A, B, C]) {
        const plan = await cct().generateUnsignedSetPoolGroupMemberRemoteTokens({
          ...ref,
          upsert: [
            {
              tokenAddress: m,
              remoteTokens: [
                {
                  remoteChainSelectors: chains.slice(1),
                  // a remote token of its own per member (REMOTE_TOKEN_SHARED)
                  token:
                    m === A ? g.remotes[0]!.remoteToken : `0x${(m === B ? 'b1' : 'c1').repeat(20)}`,
                  decimals: 18,
                },
              ],
            },
          ],
          payer: owner.publicKey.toBase58(),
          budget: { lookupTableAddresses: tables },
        })
        cu.push(
          ...(await landRecorded(
            local,
            `list ${m === A ? 'A' : m === B ? 'B' : 'C'}`,
            plan.transactions,
            [owner],
          )),
        )
      }
      // a driven lane (paused) on every other chain; one chain-specific maximal set per record
      for (const [i, s] of chains.entries()) {
        if (i > 0) {
          const base = { ...ref, remoteChainSelector: s, wallet: wallet(owner) }
          await cct().setPoolGroupChainPolicy({
            ...base,
            section: {
              recordType: 'remotePool',
              remotePools: [remotePool],
              poolDataFormat: 'long',
            },
          })
          await cct().setPoolGroupChainLanes({
            ...base,
            laneMode: 'all-members',
            drivenLanesPaused: true,
          })
          await cct().materializePoolGroupLanes({ ...base, tokenAddresses: [A, B, C] })
        }
        await cct().activatePoolGroupCCVsNow({
          ...ref,
          remoteChainSelector: s,
          outbound: maxList(i % 7),
          inbound: maxList(i % 7),
          confirmCCVChanges:
            i === 0 ? [{ tokenAddress: A, remoteChainSelector: s }] : confirmAll(s),
          wallet: wallet(owner),
        })
      }
      await cct().activatePoolGroupCCVsNow({
        ...ref,
        outbound: maxList(7),
        inbound: maxList(7),
        confirmCCVChanges: [{ tokenAddress: A, remoteChainSelector: local.evm }],
        wallet: wallet(owner),
      })
      await cct().syncPoolGroupRecords({
        ...ref,
        budget: { lookupTableAddresses: tables },
        wallet: wallet(owner),
      })
      evidence('setup', { chains: chains.length, tables: tables.length })
    })
    after(async () => {
      evidence(
        'CU table',
        cu.map((r) => ({ ...r, signature: undefined })),
      )
      await stopAll(evm, local)
    })

    it('43, G2-1/R3-1/R3-4: the first sync of a member at 256 entries, 8 maximal sets: every transaction lands under its limit, no MintCcvBatchTooLarge', async () => {
      const { rows } = await sync('43 first sync A', [A])
      const sec = await mintSection(local, A)
      evidence('43 landed', {
        txs: rows.length,
        sets: sec?.sets.length,
        entries: sec?.chains.length,
        body: sec?.bodyLength,
      })
      assert.equal(sec!.sets.length, 8)
      assert.equal(sec!.chains.length, CHAINS)
      assert.ok(rows.every((r) => r.landed <= r.limit))
    })

    it('F-16: the member sync of B (256 entries, 8 maximal sets) plans with the simulation deciding each batch: refusals in planning counted, every planned transaction lands', async () => {
      // every simulation the SDK runs while planning, and its outcome: a batch the heap model
      // admits but the program refuses (MintCcvBatchTooLarge, compute) closes the chunk there and
      // the rest goes to the next one (write-common fittedItems)
      const conn = local.connection
      const original = conn.simulateTransaction.bind(conn)
      const outcomes: string[] = []
      conn.simulateTransaction = (async (...args: Parameters<typeof original>) => {
        const r = await original(...args)
        const logs = r.value.logs ?? []
        outcomes.push(
          r.value.err
            ? `refused ${logs.find((l) => /Error Code|exceeded|memory/i.test(l)) ?? JSON.stringify(r.value.err)}`.slice(
                0,
                160,
              )
            : 'ok',
        )
        return r
      }) as typeof conn.simulateTransaction
      let plan
      try {
        plan = await cct().generateUnsignedSyncPoolGroupMemberCCVs({
          ...ref,
          tokenAddresses: [B],
          payer: owner.publicKey.toBase58(),
          budget: { lookupTableAddresses: tables },
        })
      } finally {
        conn.simulateTransaction = original
      }
      const refused = outcomes.filter((o) => o.startsWith('refused'))
      evidence('F-16', {
        simulations: outcomes.length,
        refused: refused.length,
        refusals: [...new Set(refused)].slice(0, 4),
        txs: plan.transactions.length,
      })
      cu.push(...(await landRecorded(local, 'F-16 B first sync', plan.transactions, [owner])))
      assert.equal((await mintSection(local, B))?.chains.length, entriesOf(B))
    })

    it('G2-1 (3-member batch of later slices), G2-2 gap 2: C first, then a change on 40 chains: A, B, C synced together', async () => {
      await sync('C first sync', [C])
      // 40 chains move to the next chain-specific set (a set the map holds: no ninth set)
      for (const [k, s] of chains.slice(1, 41).entries())
        await cct().activatePoolGroupCCVsNow({
          ...ref,
          remoteChainSelector: s,
          outbound: maxList((k + 2) % 7),
          inbound: maxList((k + 2) % 7),
          confirmCCVChanges: confirmAll(s),
          wallet: wallet(owner),
        })
      moved40 = true
      const { shape, rows } = await sync('3-member later slices', [A, B, C])
      const multi = shape.flat().filter((ix) => ix.length >= 2).length
      evidence('G2-1 3-member', { instructionsWithSeveralMembers: multi, txs: rows.length })
      assert.ok(rows.every((r) => r.landed <= r.limit))
      for (const m of [A, B, C])
        assert.equal((await mintSection(local, m))?.chains.length, entriesOf(m))
    })

    it('moved-default sync: the group default changes; A, B, C synced (review 48 M-1: a chain on the old default schedule goes with its lane copy)', async () => {
      // review 48 M-1: chain 60's own record takes the current default's lists (not inheriting):
      // its entries collapse into the default; once the default moves, its flagged lanes have no
      // entry and need the old default's schedule, which the program no longer holds (8 sets in
      // use): the plan must bundle their lane-copy syncs, or the whole call is refused MintCcvMapFull
      const c60 = chains[60]!
      await cct().activatePoolGroupCCVsNow({
        getChain: evm.getChain,
        ...ref,
        remoteChainSelector: c60,
        outbound: maxList(7),
        inbound: maxList(7),
        confirmCCVChanges: confirmAll(c60),
        budget: { lookupTableAddresses: tables },
        wallet: wallet(owner),
      })
      await sync('M-1 chain 60 onto the default', [A, B, C])
      await cct().activatePoolGroupCCVsNow({
        ...ref,
        outbound: maxList(8),
        inbound: maxList(8),
        confirmCCVChanges: [{ tokenAddress: A, remoteChainSelector: local.evm }],
        wallet: wallet(owner),
      })
      await cct().syncPoolGroupRecords({
        ...ref,
        budget: { lookupTableAddresses: tables },
        wallet: wallet(owner),
      })
      const { rows, plan } = await sync('moved default', [A, B, C])
      assert.ok(rows.every((r) => r.landed <= r.limit))
      assert.ok(
        rows.every((r) => typeof r.simulated === 'number'),
        'a planned transaction is refused (M-1: MintCcvMapFull)',
      )
      const laneSyncs = plan.transactions.flatMap((t) =>
        poolInstructions(local, t).filter((p) => p.decoded?.name === 'syncGroupCcvs'),
      )
      evidence('M-1 moved default', { laneCopySyncs: laneSyncs.length })
      assert.ok(laneSyncs.length >= 1, "chain 60's lane copies synced in the plan")
      // recheck r1-n5: each member's chain-60 lane is placed (an entry on the old default's lists)
      // or off the copy on its own lane copy, never flagged without an entry
      for (const m of [A, B, C]) {
        const l = await cct().getPoolGroupLane({
          poolProgramAddress: ref.poolProgramAddress,
          tokenAddress: m,
          remoteChainSelector: c60,
        })
        const sec = await mintSection(local, m)
        const entry = sec?.chains.find((c) => c.remoteChainSelector === c60)
        evidence('M-1 chain 60 lane', { member: m, ccvFromMint: l.ccvFromMint, entry: !!entry })
        if (l.ccvFromMint === true) {
          assert.ok(entry, `${m}: chain 60 flagged without an entry`)
          assert.ok(
            sec?.sets[entry.set]?.current.outbound.includes(maxList(7)[1]!),
            `${m}: chain 60 placed on the old default's lists`,
          )
        } else {
          // recheck 2 r2-n1: off the copy, the member's own lane copy is current (a member whose
          // lane-copy sync was lost to chunking would sit on a stale or empty copy)
          assert.ok(l.ccvCopy, `${m}: chain 60 has a CCV copy`)
          assert.equal(l.ccvCopy.source, 'lane-copy', `${m}: chain 60 reads its lane copy`)
          assert.equal(l.ccvCopy.synced, true, `${m}: chain 60 lane copy synced`)
          assert.equal(l.ccvCopy.failure, undefined, `${m}: chain 60 lane copy serves`)
          const raw = await laneRaw(local, m, c60)
          evidence('M-1 chain 60 lane copy', { member: m, outbound: raw.ccvs.outbound.length })
          assert.ok(
            raw.ccvs.outbound.includes(maxList(7)[1]!),
            `${m}: chain 60 lane copy holds its record's lists`,
          )
        }
      }
      // chain 60 back on its set (later cases count on it), every lane back on the copy
      await cct().activatePoolGroupCCVsNow({
        getChain: evm.getChain,
        ...ref,
        remoteChainSelector: c60,
        outbound: maxList(currentSet(60)),
        inbound: maxList(currentSet(60)),
        confirmCCVChanges: confirmAll(c60),
        budget: { lookupTableAddresses: tables },
        wallet: wallet(owner),
      })
      await sync('M-1 chain 60 back', [A, B, C])
      for (const m of [A, B, C])
        assert.ok(
          (await mintSection(local, m))?.chains.some((c) => c.remoteChainSelector === c60),
          'chain 60 back on its set',
        )
    })

    it('F-14: a crank on the MaxSection member lands (one chain refreshed, then the whole member)', async () => {
      const c = chains[50]!
      moved50 = true
      await cct().activatePoolGroupCCVsNow({
        ...ref,
        remoteChainSelector: c,
        outbound: maxList(3),
        inbound: maxList(3),
        confirmCCVChanges: confirmAll(c),
        wallet: wallet(owner),
      })
      const one = await sync('F-14 filtered', [A], { remoteChainSelectors: [c] })
      const all = await sync('F-14 full', [A])
      const sec = await mintSection(local, A)
      evidence('F-14', {
        filtered: one.rows.length,
        full: all.rows.length,
        sets: sec?.sets.length,
        entries: sec?.chains.length,
      })
      assert.equal(sec!.chains.length, CHAINS)
      assert.equal(sec!.sets.length, 8)
    })

    it('Squads nit: a Squads-executed member crank with later slices near the bound: split, executes', async () => {
      const vault = squads.vault.toBase58()
      const plan = await cct().generateUnsignedSyncPoolGroupMemberCCVs({
        ...ref,
        tokenAddresses: [B, C],
        payer: vault,
        budget: { executor: 'squads-v4', lookupTableAddresses: tables },
      })
      evidence('Squads plan', {
        txs: plan.transactions.length,
        limits: plan.transactions.map((t) => t.computeUnitLimit),
        slices: plan.transactions.map((t) => slicesOf(local, t)),
      })
      for (const t of plan.transactions) {
        const tx = toPoolGroupSquadsTransaction(t, vault, plan.snapshot)
        const index = await squads.propose(m1, tx)
        await squads.approve(index, m1, m2)
        await squads.execute(m1, index, tx)
      }
      evidence('Squads executed', { executeCU: squads.executeCU })
      for (const m of [B, C])
        assert.equal((await mintSection(local, m))?.chains.length, entriesOf(m))
    })

    it('2i-e R3-2 delay 0 (E2-0 shape): every set moves at once to a new schedule; the crank needs records only, no drop, and ends at 8 sets', async () => {
      await ensureOnCopy('R3-2 delay 0')
      // nothing pending anywhere (R1' on): each set's chains move to a schedule no set holds
      for (const [i, s] of chains.entries())
        await cct().activatePoolGroupCCVsNow({
          getChain: evm.getChain,
          ...ref,
          remoteChainSelector: s,
          outbound: maxList(18 + baseSet(i)),
          inbound: maxList(18 + baseSet(i)),
          confirmCCVChanges:
            i === 0 ? [{ tokenAddress: A, remoteChainSelector: s }] : confirmAll(s),
          budget: { lookupTableAddresses: tables },
          wallet: wallet(owner),
        })
      delay0Moved = true
      await cct()
        .syncPoolGroupRecords({
          ...ref,
          budget: { lookupTableAddresses: tables },
          wallet: wallet(owner),
        })
        .catch(() => undefined)
      const { rows, shape } = await sync('R3-2 delay 0', [A])
      const sec = await mintSection(local, A)
      evidence('R3-2 delay 0', {
        txs: rows.length,
        lanesPassed: shape.flat(2).reduce((a, b) => a + b, 0),
        sets: sec?.sets.length,
        entries: sec?.chains.length,
      })
      assert.ok(rows.every((r) => r.landed <= r.limit))
      // records only: no lane passed (no drop to re-add, no lane-copy sync)
      assert.ok(
        shape.flat(2).every((lanes) => lanes === 0),
        'a lane was passed',
      )
      // no drop: every chain keeps an entry, on its record's schedule; the old sets are gone
      assert.equal(sec?.chains.length, CHAINS)
      assert.equal(sec.sets.length, 8)
      const on = new Map<bigint, number>(sec.chains.map((c) => [c.remoteChainSelector, c.set]))
      for (const [i, s] of chains.entries()) {
        const set: MintCcvSchedule | undefined = sec.sets[on.get(s) ?? -1]
        assert.ok(set?.current.outbound.includes(maxList(currentSet(i))[1]!), `chain ${i}`)
      }
    })

    it('F-10 (fenced, mid-session, 2i-e): during an open SECURITY session a chain moved to a ninth schedule lands: a read-only owner is refused 6217; opted out of the spill its stale entry is dropped; the next plan re-adds it onto its lane copy', async () => {
      await ensureOnCopy('F-10')
      // a SECURITY Begin on the 256-record group: the session stays open (not cranked); the
      // default's pending set switches R1' off
      await cct().schedulePoolGroupCCVs({
        getChain: evm.getChain,
        ...ref,
        outbound: maxList(17),
        inbound: maxList(17),
        activatesAt: (await chainNow(local)) + 172_800n,
        budget: { lookupTableAddresses: tables },
        wallet: wallet(owner),
      })
      const session = await cct().getPoolGroupSync(ref)
      const [c1, c2] = [chains[20]!, chains[21]!]
      await cct().activatePoolGroupCCVsNow({
        getChain: evm.getChain,
        ...ref,
        remoteChainSelector: c1,
        outbound: [DEFAULT, Keypair.generate().publicKey.toBase58()],
        inbound: [DEFAULT],
        confirmCCVChanges: confirmAll(c1),
        budget: { lookupTableAddresses: tables },
        wallet: wallet(owner),
      })
      // c1's entry is stale, never heals, and the 8 sets are all in use: the sync drops it (R2)
      // fork-run F-2 follow-up: 6217 needs a drop, which needs c1's entry (and the 8 sets)
      const before6217 = await mintSection(local, A)
      assert.ok(before6217, 'A has a section')
      assert.ok(
        before6217.chains.some((c) => c.remoteChainSelector === c1),
        'c1 has an entry that can drop',
      )
      assert.equal(before6217.sets.length, 8)
      const plan = await cct().generateUnsignedSyncPoolGroupMemberCCVs({
        ...ref,
        tokenAddresses: [A],
        remoteChainSelectors: [c1],
        spillToLaneCopies: false,
        payer: owner.publicKey.toBase58(),
        budget: { lookupTableAddresses: tables },
      })
      // 6217 by name: the same plan with A's owner wallet read only. Fix round 3 (fork F-2): the
      // pool owner also paid, and a fee payer is always writable in the compiled message, so this
      // plan is paid by a separate wallet
      const feePayer = await local.funded(10)
      const roPlan = await cct().generateUnsignedSyncPoolGroupMemberCCVs({
        ...ref,
        tokenAddresses: [A],
        remoteChainSelectors: [c1],
        spillToLaneCopies: false,
        payer: feePayer.publicKey.toBase58(),
        budget: { lookupTableAddresses: tables },
      })
      // recheck 3 R3.4: the read-only plan bundles no lane-copy sync (that instruction would carry
      // the owner writable)
      assert.ok(
        roPlan.transactions.every((t) =>
          poolInstructions(local, t).every((p) => p.decoded?.name !== 'syncGroupCcvs'),
        ),
        'a lane-copy sync in the read-only plan',
      )
      const aState = deriveTokenPoolConfigPda(local.pool, new PublicKey(A))
      const readOnly = roPlan.transactions.map((t) => ({
        ...t,
        instructions: t.instructions.map((ix) => {
          const at = ix.keys.findIndex((k) => k.pubkey.equals(aState))
          if (at < 0 || !ix.programId.equals(local.pool)) return ix
          return new TransactionInstruction({
            programId: ix.programId,
            data: ix.data,
            keys: ix.keys.map((k, i) => (i === at + 1 ? { ...k, isWritable: false } : k)),
          })
        }),
      }))
      const refused = await landRecorded(local, 'F-10 6217', readOnly, [feePayer]).then(
        () => 'landed',
        (e: unknown) => errText(e),
      )
      cu.push(...(await landRecorded(local, 'F-10 drop', plan.transactions, [owner])))
      const dropped = await mintSection(local, A)
      const lane0 = await cct().getPoolGroupLane({
        poolProgramAddress: ref.poolProgramAddress,
        tokenAddress: A,
        remoteChainSelector: c1,
      })
      const exit1 = await cct().syncPoolGroupMemberCCVs({
        ...ref,
        tokenAddresses: [A],
        remoteChainSelectors: [c2],
        budget: { lookupTableAddresses: tables },
        wallet: wallet(owner),
      })
      // S-6: the re-add (N, its lane copy synced first at 8 sets): it moves off onto its lane copy
      const readd = await cct().syncPoolGroupMemberCCVs({
        ...ref,
        tokenAddresses: [A],
        remoteChainSelectors: [c1],
        budget: { lookupTableAddresses: tables },
        wallet: wallet(owner),
      })
      const lane1 = await cct().getPoolGroupLane({
        poolProgramAddress: ref.poolProgramAddress,
        tokenAddress: A,
        remoteChainSelector: c1,
      })
      // exit 3: c1's record back on the set its set-mates hold (a set the map holds); c1 back on
      // the copy
      await cct().activatePoolGroupCCVsNow({
        getChain: evm.getChain,
        ...ref,
        remoteChainSelector: c1,
        outbound: maxList(currentSet(20)),
        inbound: maxList(currentSet(20)),
        confirmCCVChanges: confirmAll(c1),
        budget: { lookupTableAddresses: tables },
        wallet: wallet(owner),
      })
      const exit3 = await cct().syncPoolGroupMemberCCVs({
        ...ref,
        tokenAddresses: [A],
        remoteChainSelectors: [c1],
        budget: { lookupTableAddresses: tables },
        wallet: wallet(owner),
      })
      const after3 = await cct().getPoolGroupLane({
        poolProgramAddress: ref.poolProgramAddress,
        tokenAddress: A,
        remoteChainSelector: c1,
      })
      evidence('F-10 fenced', {
        session: JSON.parse(
          JSON.stringify(session, (_, v) => (typeof v === 'bigint' ? `${v}` : v)),
        ),
        refused: refused.slice(0, 300),
        dropped: {
          txs: plan.transactions.length,
          entry: dropped?.chains.some((c) => c.remoteChainSelector === c1),
          ccvFromMint: lane0.ccvFromMint,
        },
        exit1: exit1.transactions.length,
        readd: { txs: readd.transactions.length, ccvFromMint: lane1.ccvFromMint },
        exit3: {
          txs: exit3.transactions.length,
          reflagged: exit3.reflagged.length,
          ccvFromMint: after3.ccvFromMint,
        },
      })
      assert.match(refused, /MintCcvOwnerWalletReadOnly/)
      assert.ok(!dropped?.chains.some((c) => c.remoteChainSelector === c1), 'c1 dropped')
      assert.equal(lane0.ccvFromMint, true, 'a dropped lane stays flagged (failing until re-added)')
      assert.notEqual(lane1.ccvFromMint, true)
      assert.equal(after3.ccvFromMint, true)
    })
    it('R3-2 and scenario 8: every set gains a pending set (a timelocked SECURITY change on every record), the crank lands with no 6214; a lone heavy later slice is retried one chain at a time', async () => {
      await ensureOnCopy('R3-2')
      const now = await chainNow(local)
      pendingAt = now + 86_400n
      // each set's chains get one pending set (keyed by the set they are on): 8 sets, each with
      // a pending one, never a ninth pair
      for (const [i, s] of chains.entries())
        await cct().schedulePoolGroupCCVs({
          getChain: evm.getChain,
          ...ref,
          remoteChainSelector: s,
          outbound: maxList(9 + baseSet(i)),
          inbound: maxList(9 + baseSet(i)),
          activatesAt: pendingAt,
          wallet: wallet(owner),
        })
      await cct().schedulePoolGroupCCVs({
        getChain: evm.getChain,
        ...ref,
        outbound: maxList(16),
        inbound: maxList(16),
        activatesAt: pendingAt,
        budget: { lookupTableAddresses: tables },
        wallet: wallet(owner),
      })
      await cct()
        .syncPoolGroupRecords({
          ...ref,
          budget: { lookupTableAddresses: tables },
          wallet: wallet(owner),
        })
        .catch(() => undefined)
      const { rows, shape } = await sync('R3-2 pending everywhere', [A])
      const lone = shape.filter(
        (t) => t.length === 1 && t[0]!.length === 1 && t[0]![0] === 1,
      ).length
      const sec = await mintSection(local, A)
      evidence('R3-2 / 8', {
        txs: rows.length,
        oneChainSlices: lone,
        sets: sec?.sets.length,
        entries: sec?.chains.length,
      })
      assert.ok(rows.every((r) => r.landed <= r.limit))
      assert.ok(
        rows.every((r) => typeof r.simulated === 'number'),
        'a planned transaction is refused (R3-2: 6211 on 9aa10b7)',
      )
      // 2i-e: no drop (every chain keeps an entry), records only (no lane re-add), the classes
      // through the transient ninth set and back to 8
      assert.equal(sec?.chains.length, CHAINS)
      assert.ok(
        shape.flat(2).every((lanes) => lanes === 0),
        'a lane was passed',
      )
      assert.ok(sec.sets.length <= 8)
      // note 49: no wrong CCVs (each chain's entry holds its record's current and pending lists,
      // pending at the scheduled time) and every lane still works (flagged, the mint copy serves)
      const on = new Map<bigint, number>(sec.chains.map((c) => [c.remoteChainSelector, c.set]))
      let wrong = 0
      let failing = 0
      for (const [i, s] of chains.entries()) {
        const set: MintCcvSchedule | undefined = sec.sets[on.get(s) ?? -1]
        const ok =
          !!set?.current.outbound.includes(maxList(currentSet(i))[1]!) &&
          !!set.current.inbound.includes(maxList(currentSet(i))[1]!) &&
          !!set.pending?.outbound.includes(maxList(9 + baseSet(i))[1]!) &&
          !!set.pending.inbound.includes(maxList(9 + baseSet(i))[1]!) &&
          set.pending.activatesAt === pendingAt
        if (!ok) wrong++
        if (i === 0) continue
        const l = await cct().getPoolGroupLane({
          poolProgramAddress: ref.poolProgramAddress,
          tokenAddress: A,
          remoteChainSelector: s,
        })
        if (l.ccvFromMint !== true || !l.ccvCopy || l.ccvCopy.failure) failing++
      }
      evidence('R3-2 after', { wrongSchedules: wrong, failingLanes: failing })
      assert.equal(wrong, 0, 'a chain sits on a set other than its record')
      assert.equal(failing, 0, 'a lane does not serve from the mint copy')
    })
  },
)
