/**
 * Round 7 fork scenario (note 45 decision 8, G2-2 gap 2): the batched-members shape of
 * `sync_member_ccvs` on chain, at the sizes where the planner puts several members in one call
 * (members of 19-37 entries; at 255-256 entries every later slice is its own call). Mirrors the
 * unit plan of `s11u.test.ts` ("round 7, G2-2 gap 2").
 *
 * A (the `ccvGroup` member) lists 37 chains and is first synced while every chain record is on one
 * old set (OLD), so its section holds 37 entries on OLD; then each record moves to one of three new
 * sets (chain i: set i % 3) and B (31 chains), C (25) and D (19), never synced, are cranked with A
 * in one write (`tokenAddresses` B, C, D, A). Expected (the unit model): several calls carry two
 * members, a member's later slice shares a call with another member's slice, a record in that call
 * moves A's stored entry off OLD, A's wallet is writable there; every transaction lands under its
 * limit, no `MintCcvBatchTooLarge`; after landing every member's entries sit on their record's set
 * and no section holds OLD.
 *
 * SDK stage 2i-e (program 19508f7, review 46-B R1.8 gate): the members' stored entries go with their
 * records alone (no lane passed, S-5). A second case fills B's and C's copies to 8 sets, makes a
 * set visibly pending (R1' off) and moves one chain at once to a ninth schedule: one shared call
 * drops that stale entry on both members (both owner wallets writable, S-7); the same call with C's
 * wallet read only is refused `MintCcvOwnerWalletReadOnly` (6217) by name; the next plan re-adds the
 * chain with its lane (its lane copy synced first, 8 sets in use: it moves off onto it, S-5, S-6).
 *
 * Written for the orchestrator to run (not run by its author):
 * `FORK_TESTS=1 node --test src/cct/solana/pool-group/gate2i-batch.fork.test.ts`
 */

import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'

import { Keypair, PublicKey, TransactionInstruction } from '@solana/web3.js'

import '../../../index.ts'
import { deriveTokenPoolChainConfigV2Pda } from '../../../solana/token-pool.ts'
import { deriveTokenPoolConfigPda } from '../programs/token-pool.ts'
import { type EvmRemoteMock, startEvmRemote } from './__tests__/evm-remote-mock.ts'
import {
  type CcvGroup,
  DEFAULT,
  ccvGroup,
  chainNow,
  evmTestnetSelectors,
  joinMembers,
  mintSection,
  pausedLanes,
} from './__tests__/local-2i-ccv.ts'
import {
  type CuRow,
  landRecorded,
  poolInstructions,
  simulateAtMax,
} from './__tests__/local-2i-cu.ts'
import { waitSlots } from './__tests__/local-2i-fenced.ts'
import { cctOf, newPoolToken } from './__tests__/local-2i-group.ts'
import { squadsArgs } from './__tests__/local-2i-squads.ts'
import { type Local2i, hasLocal2i, startLocal2i, stopAll, wallet } from './__tests__/local-2i.ts'
import { poolGroupPdas, poolGroupRecordTableAddresses } from './accounts.ts'
import { type MintCcvSchedule, MINT_CCV_SECTION_MARKER } from './mint-ccv.ts'
import { memberCcvHeapSpare, memberCcvRecordHeap } from './operations/member-ccvs.ts'
import { RESYNC_SOURCE_MOVE_CU_PER_LANE } from './operations/member-policies.ts'
import { TOKEN_PAUSE_AFTER_CU_PER_MINT } from './operations/token-pause.ts'
import { SQUADS_V4_PROGRAM_ID } from './squads-v4-idl.test.helpers.ts'
import { SquadsHarness, squadsPdas } from './squads.test.helpers.ts'
import { toPoolGroupSquadsBatch } from './squads.ts'
import type { PoolGroupUnsignedTx } from './write-types.ts'

const evidence = (item: string, ...what: unknown[]) =>
  console.log(
    `EVIDENCE ${item}:`,
    ...what.map((w) =>
      typeof w === 'string' ? w : JSON.stringify(w, (_, v) => (typeof v === 'bigint' ? `${v}` : v)),
    ),
  )

const key = (n: number) => new PublicKey(Buffer.alloc(32, n)).toBase58()
/** The old set every record starts on, and the three sets they move to (chain i: i % 3). */
const OLD = key(50)
const NEW = [key(60), key(61), key(62)]
/** 2i-e case: the schedules that fill the copies (0-3), the ninth one (4), the default's pending. */
const EXTRA = [key(70), key(71), key(72), key(73), key(74)]
const LATER = key(80)
const listOf = (k: string) => [DEFAULT, k]
/** The `sync_member_ccvs` params of a decoded instruction. */
const paramsIn = (data: unknown): unknown =>
  typeof data === 'object' && data && 'params' in data ? data.params : undefined
/** How many member requests a decoded `sync_member_ccvs` carries. */
const membersIn = (data: unknown): number => {
  const params = paramsIn(data)
  const members =
    typeof params === 'object' && params && 'members' in params ? params.members : undefined
  return Array.isArray(members) ? members.length : 0
}
/** How many records a decoded `sync_member_ccvs` passes. */
const recordsIn = (data: unknown): number => {
  const params = paramsIn(data)
  return typeof params === 'object' && params && 'recordCount' in params
    ? Number(params.recordCount)
    : 0
}
/** The lane count of the `i`-th member request of a decoded `sync_member_ccvs`. */
const lanesIn = (data: unknown, i: number): number => {
  const params = typeof data === 'object' && data && 'params' in data ? data.params : undefined
  const members =
    typeof params === 'object' && params && 'members' in params ? params.members : undefined
  const m: unknown = Array.isArray(members) ? members[i] : undefined
  return typeof m === 'object' && m && 'laneCount' in m ? Number(m.laneCount) : 0
}

describe(
  'round 7: several 19-37-entry members per sync_member_ccvs (G2-2 gap 2, decision 8)',
  { skip: !hasLocal2i(), timeout: 3_600_000 },
  () => {
    let local: Local2i
    let evm: EvmRemoteMock
    let owner: Keypair
    let g: CcvGroup
    let chains: bigint[] = []
    const sizes = new Map<string, number>()
    const cu: CuRow[] = []
    let squads: SquadsHarness
    let m1: Keypair
    let m2: Keypair
    const cct = () => cctOf(local)
    const ref = () => g.group
    /** Every member's lane chains: A lists all 37, B, C and D the first 31, 25 and 19 extra chains. */
    const laneChains = (m: string) => {
      const n = sizes.get(m)!
      return m === g.mints[0] ? chains : chains.slice(1, 1 + n)
    }
    const lanesOn = (s: bigint) =>
      [...sizes.keys()]
        .filter((m) => laneChains(m).includes(s))
        .map((tokenAddress) => ({ tokenAddress, remoteChainSelector: s }))
    const moveRecords = async (setOf: (i: number) => string) => {
      for (const [i, s] of chains.entries())
        await cct().activatePoolGroupCCVsNow({
          ...ref(),
          remoteChainSelector: s,
          outbound: listOf(setOf(i)),
          inbound: listOf(setOf(i)),
          confirmCCVChanges: lanesOn(s),
          wallet: wallet(owner),
        })
    }

    before(async () => {
      // round 4c: Squads v4 is loaded (as gate2i-2id) for the N-2 token-pause variant under a vault
      local = await startLocal2i({
        rpcPort: 19_800,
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
      m1 = await local.funded(50)
      m2 = await local.funded(50)
      squads = new SquadsHarness(local.connection)
      await squads.create(m1, Keypair.generate(), [m1.publicKey, m2.publicKey], 2)
      await local.fund(squads.vault, 200)
      const extra = evmTestnetSelectors(36, [local.evm])
      // A: joined on the EVM lane (open) and the 36 extra chains (paused lanes)
      g = await ccvGroup(local, evm, { members: 1, owner, extraChains: extra })
      chains = [local.evm, ...extra]
      const A = g.mints[0]!
      sizes.set(A, 37)
      for (const n of [31, 25, 19]) {
        const m = await newPoolToken(local, owner, 9)
        const remote = await evm.addLane({
          solanaMint: m,
          solanaPoolProgram: local.pool.toBase58(),
          solanaSelector: local.chain.network.chainSelector,
        })
        sizes.set(m, n)
        await joinMembers(local, owner, g.group, [m], [remote], extra.slice(0, n))
        for (const s of extra.slice(0, n)) await pausedLanes(local, owner, g.group, s, [m])
      }
      // A's section: every chain on OLD
      await moveRecords(() => OLD)
      await cct().syncPoolGroupMemberCCVs({ ...ref(), tokenAddresses: [A], wallet: wallet(owner) })
      const a = await mintSection(local, A)
      assert.equal(a?.chains.length, 37)
      assert.ok(a!.sets.some((x) => x.current.outbound.includes(OLD)))
      // the records move: chain i to NEW[i % 3]
      await moveRecords((i) => NEW[i % 3]!)
      evidence('setup', { chains: chains.length, members: [...sizes.values()] })
    })
    after(async () => {
      evidence(
        'CU table',
        cu.map((r) => ({ ...r, signature: undefined })),
      )
      await stopAll(evm, local)
    })

    it('B, C, D and A in one write: shared calls, a later slice beside a refresh of A off OLD, all landing', async () => {
      const [A, B, C, D] = [...sizes.keys()]
      const order = [B!, C!, D!, A!]
      const plan = await cct().generateUnsignedSyncPoolGroupMemberCCVs({
        ...ref(),
        tokenAddresses: order,
        payer: owner.publicKey.toBase58(),
      })
      const names = new Map([
        [A!, 'A'],
        [B!, 'B'],
        [C!, 'C'],
        [D!, 'D'],
      ])
      /** Per call: each member's name, lane count and whether its wallet is writable. */
      const callsOf = (t: PoolGroupUnsignedTx) =>
        poolInstructions(local, t)
          .filter((p) => p.decoded?.name === 'syncMemberCcvs')
          .map(({ ix, decoded }) =>
            [...names.entries()]
              .map(([m, name]) => ({
                name,
                at: ix.keys.findIndex((k) =>
                  k.pubkey.equals(deriveTokenPoolConfigPda(local.pool, new PublicKey(m))),
                ),
              }))
              .filter((x) => x.at >= 0)
              .sort((x, y) => x.at - y.at)
              .map((x, i) => ({
                name: x.name,
                ownerWritable: ix.keys[x.at + 1]!.isWritable,
                lanes: lanesIn(decoded?.data, i),
              })),
          )
      const shape = plan.transactions.flatMap(callsOf)
      evidence('plan', {
        txs: plan.transactions.length,
        calls: shape.map((c) => c.map((m) => `${m.name}${m.ownerWritable ? 'w' : ''}`).join(' ')),
      })
      // several members per call, a member at most once per call
      assert.ok(shape.filter((c) => c.length >= 2).length >= 1, 'no call carries two members')
      for (const c of shape) assert.equal(new Set(c.map((m) => m.name)).size, c.length)
      // a member's later slice beside another member's slice
      const seen = new Set<string>()
      let laterShared = 0
      for (const c of shape) {
        if (c.length >= 2 && c.some((m) => seen.has(m.name))) laterShared++
        for (const m of c) seen.add(m.name)
      }
      evidence('later slices in shared calls', laterShared)
      assert.ok(laterShared >= 1, 'no later slice shares a call')
      // A's wallet is writable in every call that names A (its OLD entries move or shrink)
      for (const c of shape)
        for (const m of c) if (m.name === 'A') assert.equal(m.ownerWritable, true)
      // 2i-e S-5: A's stored entries go with their records alone, never with their lanes
      for (const c of shape) for (const m of c) if (m.name === 'A') assert.equal(m.lanes, 0)
      const rows = await landRecorded(local, 'batch', plan.transactions, [owner])
      cu.push(...rows)
      assert.ok(rows.every((r) => r.landed <= r.limit))
      assert.ok(
        rows.every((r) => typeof r.simulated === 'number'),
        'a planned transaction is refused',
      )
      // every member's entries on its record's set; OLD gone
      for (const m of order) {
        const sec = await mintSection(local, m)
        assert.ok(sec, `${names.get(m)} has a section`)
        const on = new Map<bigint, number>(sec.chains.map((c) => [c.remoteChainSelector, c.set]))
        for (const [i, s] of chains.entries()) {
          if (!laneChains(m).includes(s)) continue
          const schedule: MintCcvSchedule | undefined = sec.sets[on.get(s) ?? sec.defaultSet]
          assert.ok(schedule?.current.outbound.includes(NEW[i % 3]!), `${names.get(m)} chain ${s}`)
        }
        assert.ok(
          !sec.sets.some((x) => x.current.outbound.includes(OLD)),
          `${names.get(m)} still holds OLD`,
        )
        evidence(`${names.get(m)} section`, {
          sets: sec.sets.length,
          entries: sec.chains.length,
          body: sec.bodyLength,
        })
      }
    })

    it('2i-e: a shared call drops a stale entry on two members (owners writable); a read-only owner is refused 6217 by name; the next plan re-adds it', async () => {
      const [, B, C] = [...sizes.keys()]
      const moveOne = (s: bigint, k: string) =>
        cct().activatePoolGroupCCVsNow({
          ...ref(),
          remoteChainSelector: s,
          outbound: listOf(k),
          inbound: listOf(k),
          confirmCCVChanges: lanesOn(s),
          wallet: wallet(owner),
        })
      // B's and C's copies to 8 sets: the default, NEW 0-2 and four more schedules
      for (const [k, s] of chains.slice(1, 5).entries()) await moveOne(s, EXTRA[k]!)
      await cct().syncPoolGroupMemberCCVs({
        ...ref(),
        tokenAddresses: [B!, C!],
        wallet: wallet(owner),
      })
      for (const m of [B!, C!]) assert.equal((await mintSection(local, m))?.sets.length, 8)
      // something visibly pending (R1' off): the group default gains a pending set. Fix round 3:
      // a default schedule over 37 records needs the group's record lookup table (the SDK refuses
      // it by name without one), as the other fork cases build it
      const { lookupTableAddress } = await cct().createLookupTable({
        mode: 'createEmpty',
        wallet: wallet(owner),
      })
      await waitSlots(local.connection)
      await cct().appendToLookupTable({
        lookupTableAddress,
        additionalAddresses: poolGroupRecordTableAddresses(
          local.pool,
          new PublicKey(ref().poolGroupAddress),
          chains,
          [],
        ).map(String),
        wallet: wallet(owner),
      })
      await waitSlots(local.connection)
      await cct().schedulePoolGroupCCVs({
        getChain: evm.getChain,
        ...ref(),
        outbound: listOf(LATER),
        inbound: listOf(LATER),
        activatesAt: (await chainNow(local)) + 86_400n,
        budget: { lookupTableAddresses: [lookupTableAddress] },
        wallet: wallet(owner),
      })
      // chain 6 (on NEW[0] with other chains) moves at once to a ninth schedule: its entry is
      // stale, never heals, and nothing fits (R2)
      const y = chains[6]!
      await moveOne(y, EXTRA[4]!)
      const plan = await cct().generateUnsignedSyncPoolGroupMemberCCVs({
        ...ref(),
        tokenAddresses: [B!, C!],
        remoteChainSelectors: [y],
        // opted out: by default the T4 rule takes the chain to its lane copy instead
        spillToLaneCopies: false,
        payer: owner.publicKey.toBase58(),
      })
      const stateOf = (m: string) => deriveTokenPoolConfigPda(local.pool, new PublicKey(m))
      const calls = plan.transactions.flatMap((t) =>
        poolInstructions(local, t).filter((p) => p.decoded?.name === 'syncMemberCcvs'),
      )
      const shared = calls.find(({ ix }) =>
        [B!, C!].every((m) => ix.keys.some((k) => k.pubkey.equals(stateOf(m)))),
      )
      evidence('2i-e drop plan', {
        txs: plan.transactions.length,
        calls: calls.length,
        shared: !!shared,
      })
      assert.ok(shared, 'B and C in one call')
      for (const m of [B!, C!]) {
        const at = shared.ix.keys.findIndex((k) => k.pubkey.equals(stateOf(m)))
        assert.equal(shared.ix.keys[at + 1]!.isWritable, true, 'owner writable (S-7)')
      }
      // 6217: the same plan with the owner wallet read only. Fix round 3 (fork F-2): a fee payer is
      // always writable in the compiled message, and B and C share one pool owner (an account is
      // writable when any of its metas is), so the plan is paid by a separate wallet and every
      // member's owner meta is read only
      const feePayer = await local.funded(10)
      const roPlan = await cct().generateUnsignedSyncPoolGroupMemberCCVs({
        ...ref(),
        tokenAddresses: [B!, C!],
        remoteChainSelectors: [y],
        spillToLaneCopies: false,
        payer: feePayer.publicKey.toBase58(),
      })
      // recheck 3 R3.4: the read-only plan bundles no lane-copy sync (that instruction would carry
      // the owner writable)
      assert.ok(
        roPlan.transactions.every((t) =>
          poolInstructions(local, t).every((p) => p.decoded?.name !== 'syncGroupCcvs'),
        ),
        'a lane-copy sync in the read-only plan',
      )
      const states = [stateOf(B!), stateOf(C!)]
      const readOnly = roPlan.transactions.map((t) => ({
        ...t,
        instructions: t.instructions.map((ix) => {
          if (!ix.programId.equals(local.pool)) return ix
          const owners = new Set(
            states
              .map((st) => ix.keys.findIndex((k) => k.pubkey.equals(st)) + 1)
              .filter((i) => i > 0),
          )
          if (!owners.size) return ix
          return new TransactionInstruction({
            programId: ix.programId,
            data: ix.data,
            keys: ix.keys.map((k, i) => (owners.has(i) ? { ...k, isWritable: false } : k)),
          })
        }),
      }))
      const refused = await landRecorded(local, '6217', readOnly, [feePayer]).then(
        () => 'landed',
        (e: unknown) => (e instanceof Error ? e.message : String(e)),
      )
      evidence('6217', refused.slice(0, 300))
      assert.match(refused, /MintCcvOwnerWalletReadOnly/)
      // as planned: both entries dropped, both lanes still flagged (failing until re-added)
      cu.push(...(await landRecorded(local, '2i-e drop', plan.transactions, [owner])))
      for (const m of [B!, C!]) {
        const sec = await mintSection(local, m)
        assert.ok(!sec?.chains.some((c) => c.remoteChainSelector === y), 'dropped')
        const lane = await cct().getPoolGroupLane({
          poolProgramAddress: local.pool.toBase58(),
          tokenAddress: m,
          remoteChainSelector: y,
        })
        assert.equal(lane.ccvFromMint, true)
      }
      // S-6: the next plan re-adds the chain with its lane; 8 sets are in use, so its lane copy is
      // synced first and it moves off onto it (working), never MintCcvMapFull
      const readd = await cct().syncPoolGroupMemberCCVs({
        ...ref(),
        tokenAddresses: [B!, C!],
        remoteChainSelectors: [y],
        wallet: wallet(owner),
      })
      evidence('2i-e re-add', {
        txs: readd.transactions.length,
        over: readd.lanesOverCapacity,
        dropped: readd.entriesDropped,
      })
      for (const m of [B!, C!]) {
        const lane = await cct().getPoolGroupLane({
          poolProgramAddress: local.pool.toBase58(),
          tokenAddress: m,
          remoteChainSelector: y,
        })
        assert.notEqual(lane.ccvFromMint, true)
      }
    })

    /** A maximal CCV list (the default and 7 verifiers), distinct per `n` (0-15). */
    const wide = (n: number) => [
      DEFAULT,
      ...Array.from({ length: 7 }, (_, j) => key(100 + 8 * n + j)),
    ]
    /**
     * A record's pending list in the near-limit cases (2i-f fix round, note 54): the default and 3
     * verifiers, distinct per `n`. Chosen from the heap model. The packer shares a call only at a
     * member boundary (one member's last slice beside the next one's first). With maximal pending
     * lists (8 + 8) every boundary carries 7 or more maximal records beside a grown 9-set section,
     * and the 2i-f fork run planned no shared call (`membersPerCall` all 1); the unit replica
     * (`s11w.test.ts`) admits one boundary with about 150 B to spare. With 4 + 4 the replica admits
     * two. The fork runs share A's last slice with B's first (7 records) over the same 7 maximal
     * sets in force: 3,465 B to spare by the model on the sections as they stood at landing (round
     * 3, e92b2cc; the planner's projection had given 2,480 B with 32-B refund entries).
     */
    const pendingList = (n: number) => wide(n).slice(0, 4)
    /** Lands a plan, recording every transaction's CU (a refusal names its index). */
    const landAll = async (tag: string, txs: PoolGroupUnsignedTx[]) => {
      const rows = await landRecorded(local, tag, txs, [owner])
      cu.push(...rows)
      assert.ok(rows.every((r) => r.landed <= r.limit))
      return rows
    }
    /** The members of each `syncMemberCcvs` of a plan, per call. */
    const membersPerCall = (txs: PoolGroupUnsignedTx[]) =>
      txs.flatMap((t) =>
        poolInstructions(local, t)
          .filter((p) => p.decoded?.name === 'syncMemberCcvs')
          .map((p) => membersIn(p.decoded?.data)),
      )

    /** The largest record count of a slice in the group-source plan below (recheck 4 R4-6). */
    let groupMaxRecords = 0
    /** The H-2 SECURITY policy and the table of its records (review 57 m-4 reuses them). */
    let named: { policyId: number; budget: { lookupTableAddresses: string[] } } | undefined
    /** The 9 mints the link_lanes heap-cliff case links (SECURITY from the group); N-2 moves them. */
    let linkedFresh: string[] = []

    it('fix rounds 4-5 (recheck 3 H-1, recheck 4 R4-6, review 57 m-3): a later slice shares a call with another member over 7 maximal sets (4 + 4 pending) and lands, within 4 KB of the modelled heap at landing', async () => {
      const all = [...sizes.keys()]
      // every record on one of six maximal schedules (seven sets with the default), then a maximal
      // pending set on each: the near-limit shape of the sweep (7 maximal sets, a few maximal
      // records a slice), every member's later slices landing on sections their earlier ones grew
      const at = (await chainNow(local)) + 86_400n
      for (const [i, s] of chains.entries())
        await cct().activatePoolGroupCCVsNow({
          ...ref(),
          remoteChainSelector: s,
          outbound: wide(i % 6),
          inbound: wide(6 + (i % 6)),
          confirmCCVChanges: lanesOn(s),
          wallet: wallet(owner),
        })
      await landAll(
        'H-1 maximal sets',
        (
          await cct().generateUnsignedSyncPoolGroupMemberCCVs({
            ...ref(),
            tokenAddresses: all,
            payer: owner.publicKey.toBase58(),
          })
        ).transactions,
      )
      for (const [i, s] of chains.entries())
        await cct().schedulePoolGroupCCVs({
          getChain: evm.getChain,
          ...ref(),
          remoteChainSelector: s,
          // distinct per set and from every list in force
          outbound: pendingList(12 + ((i % 6) % 4)),
          inbound: pendingList(((i % 6) + 1) % 6),
          activatesAt: at,
          wallet: wallet(owner),
        })
      const plan = await cct().generateUnsignedSyncPoolGroupMemberCCVs({
        ...ref(),
        tokenAddresses: all,
        payer: owner.publicKey.toBase58(),
      })
      const calls = membersPerCall(plan.transactions)
      groupMaxRecords = Math.max(
        ...plan.transactions.flatMap((t) =>
          poolInstructions(local, t)
            .filter((p) => p.decoded?.name === 'syncMemberCcvs')
            .map((p) => recordsIn(p.decoded?.data)),
        ),
      )
      evidence('H-1 plan', {
        txs: plan.transactions.length,
        membersPerCall: calls,
        groupMaxRecords,
      })
      // each shared call: its members and records (the model's room for them is in note 54)
      const shared = plan.transactions.flatMap((t, tx) =>
        poolInstructions(local, t)
          .filter((p) => p.decoded?.name === 'syncMemberCcvs' && membersIn(p.decoded.data) >= 2)
          .map((p) => ({
            tx,
            members: membersIn(p.decoded?.data),
            records: recordsIn(p.decoded?.data),
          })),
      )
      evidence('H-1 shared calls', shared)
      assert.ok(
        calls.some((n) => n >= 2),
        'no call carries several members: the near-limit batch is not exercised',
      )
      // review 57 m-3: the heap model's room for each shared call, on the sections as they stand
      // when it lands (its earlier transactions landed): the program's own shape, not a projection
      const sharedTxs = new Set(shared.map((x) => x.tx))
      const spares: { tx: number; spare: number; records: number; members: unknown[] }[] = []
      const measure = async (tx: number) => {
        for (const { ix, decoded } of poolInstructions(local, plan.transactions[tx]!).filter(
          (p) => p.decoded?.name === 'syncMemberCcvs' && membersIn(p.decoded.data) >= 2,
        )) {
          const chainsIn = chains.filter((c) =>
            ix.keys.some((k) =>
              k.pubkey.equals(
                poolGroupPdas.groupChain(local.pool, new PublicKey(ref().poolGroupAddress), c),
              ),
            ),
          )
          // in the order the instruction passes them
          const members = all
            .map((m) => ({
              m,
              at: ix.keys.findIndex((k) =>
                k.pubkey.equals(deriveTokenPoolConfigPda(local.pool, new PublicKey(m))),
              ),
            }))
            .filter((x) => x.at >= 0)
            .sort((x, y) => x.at - y.at)
          const shapes = []
          for (const [i, { m }] of members.entries()) {
            const [info] = await local.connection.getMultipleAccountsInfo([
              deriveTokenPoolConfigPda(local.pool, new PublicKey(m)),
            ])
            const at = info!.data.indexOf(MINT_CCV_SECTION_MARKER)
            const section = await mintSection(local, m)
            const entries = new Set(section?.chains.map((c) => c.remoteChainSelector) ?? [])
            shapes.push({
              lanes: lanesIn(decoded?.data, i),
              evict: 0,
              bodyLength: at < 0 ? 0 : info!.data.readUInt16LE(at + 8 + 32 + 4),
              entries: entries.size,
              sets: section?.sets.length ?? 0,
              defaultMoves: false,
              foreignHits: chainsIn.filter((c) => entries.has(c)).length,
            })
          }
          // every record: 8 + 8 in force, 4 + 4 pending
          const heap = memberCcvRecordHeap({
            outbound: wide(0),
            inbound: wide(0),
            upcoming: { outbound: pendingList(0), inbound: pendingList(0) },
          })
          spares.push({
            tx,
            records: chainsIn.length,
            members: shapes,
            spare: memberCcvHeapSpare(
              chainsIn.map(() => heap),
              shapes,
              chains.length,
            ),
          })
        }
      }
      if (sharedTxs.has(0)) await measure(0)
      const rows = await landRecorded(
        local,
        'H-1 pending everywhere',
        plan.transactions,
        [owner],
        async (i) => {
          if (sharedTxs.has(i + 1)) await measure(i + 1)
        },
      )
      cu.push(...rows)
      assert.ok(rows.every((r) => r.landed <= r.limit))
      assert.ok(
        rows.every((r) => typeof r.simulated === 'number'),
        'a planned transaction is refused',
      )
      evidence('H-1 modelled spare at landing', spares)
      // the model admitted each shared call on the state it lands on, and it used most of the
      // modelled heap there (fork run r3 on e92b2cc, 4 + 4: 3,465 B of ~26 KB to spare)
      assert.ok(spares.length > 0)
      for (const x of spares) assert.ok(x.spare >= 0 && x.spare < 4_000, JSON.stringify(x))
      // recheck 4 R4-6: on the heap-log program build (POOL_GROUPS_2I_HEAPLOG, note 48 "Fix round
      // 5"), each member's free heap at the merge check, per call: member 2's is the figure no
      // measure had (the tail the SDK charges between members)
      if (process.env.POOL_GROUPS_2I_HEAPLOG)
        for (const r of rows) {
          const got = await local.connection.getTransaction(r.signature, {
            commitment: 'confirmed',
            maxSupportedTransactionVersion: 0,
          })
          const h1 = (got?.meta?.logMessages ?? []).flatMap((l) => {
            const m = /HEAPLOG H1-before-decode (\d+) old_len (\d+) sets (\d+) need (\d+)/.exec(l)
            return m
              ? [
                  {
                    free: Number(m[1]),
                    oldLen: Number(m[2]),
                    sets: Number(m[3]),
                    need: Number(m[4]),
                  },
                ]
              : []
          })
          if (h1.length >= 2)
            evidence('H-1 heap-log, member 2 at the merge check', {
              tx: r.tx,
              members: h1.map((x) => ({ ...x, spare: x.free - x.need })),
            })
        }
      for (const m of all)
        assert.equal((await mintSection(local, m))?.chains.length, laneChains(m).length)
    })

    it('fix rounds 4-5 (recheck 3 H-2, recheck 4 R4-6): R3-2 on a named SECURITY policy (D, 37 chains, the same 7-set shape): never more records a slice than the group source, every slice lands', async () => {
      const D = [...sizes.keys()][3]!
      const { policyId } = await cct().createPoolGroupPolicy({
        ...ref(),
        recordTypes: ['security'],
        wallet: wallet(owner),
      })
      for (const [i, s] of chains.entries()) {
        await cct().initPoolGroupPolicyChainRecord({
          ...ref(),
          policyId,
          remoteChainSelector: s,
          wallet: wallet(owner),
        })
        await cct().activatePoolGroupCCVsNow({
          ...ref(),
          policyId,
          remoteChainSelector: s,
          outbound: wide(i % 6),
          inbound: wide(6 + (i % 6)),
          wallet: wallet(owner),
        })
      }
      // fork run (r5-batch): a write over every record of the policy needs a lookup table with the
      // policy and its 37 records (the SDK refuses it by name without one)
      const { lookupTableAddress: policyTable } = await cct().createLookupTable({
        mode: 'createEmpty',
        wallet: wallet(owner),
      })
      await waitSlots(local.connection)
      await cct().appendToLookupTable({
        lookupTableAddress: policyTable,
        additionalAddresses: poolGroupRecordTableAddresses(
          local.pool,
          new PublicKey(ref().poolGroupAddress),
          [],
          [{ policyId, selectors: chains }],
        ).map(String),
        wallet: wallet(owner),
      })
      await waitSlots(local.connection)
      const budget = { lookupTableAddresses: [policyTable] }
      named = { policyId, budget }
      // a maximal default on the policy (its Policy decode is what the heap model must charge)
      await cct().activatePoolGroupCCVsNow({
        ...ref(),
        policyId,
        outbound: wide(15),
        inbound: wide(14),
        budget,
        wallet: wallet(owner),
      })
      // 2i-f round 3: planned unsigned and landed row by row, so the assignment's and each resync's
      // CU are recorded (the first live check of the resync sizing, review 57 M-1)
      const assign = await cct().generateUnsignedAssignPoolGroupMemberPolicies({
        ...ref(),
        policyType: 'security',
        policyId,
        tokenAddresses: [D],
        // 2i-f fork run: with `resync: false` D's lanes kept the group as their SECURITY source,
        // so the first named sync took every lane off the copy (its source moved) and D's section
        // ended with no entry; resynced, the lanes serve the policy and go onto the copy
        budget,
        confirmCCVChanges: laneChains(D).map((s) => ({ tokenAddress: D, remoteChainSelector: s })),
        payer: owner.publicKey.toBase58(),
      })
      evidence(
        'H-2 assign plan',
        assign.transactions.map((t) => ({
          names: poolInstructions(local, t).map((p) => p.decoded?.name),
          limit: t.computeUnitLimit,
        })),
      )
      await landAll('H-2 assign', assign.transactions)
      await landAll(
        'H-2 first sync',
        (
          await cct().generateUnsignedSyncPoolGroupMemberCCVs({
            ...ref(),
            policyId,
            tokenAddresses: [D],
            payer: owner.publicKey.toBase58(),
          })
        ).transactions,
      )
      // 2i-f fork run: the first named sync puts every lane of D on the copy, from the policy
      const first = await mintSection(local, D)
      evidence('H-2 first sync section', {
        source: first?.source,
        sets: first?.sets.length,
        entries: first?.chains.length,
      })
      assert.equal(first?.chains.length, laneChains(D).length)
      // every policy record gains a pending set (the near-limit lists of the group case) and the
      // default a maximal one (R3-2)
      const at = (await chainNow(local)) + 86_400n
      for (const [i, s] of chains.entries())
        await cct().schedulePoolGroupCCVs({
          getChain: evm.getChain,
          ...ref(),
          policyId,
          remoteChainSelector: s,
          outbound: pendingList(12 + ((i % 6) % 4)),
          inbound: pendingList(((i % 6) + 1) % 6),
          activatesAt: at,
          wallet: wallet(owner),
        })
      await cct().schedulePoolGroupCCVs({
        getChain: evm.getChain,
        ...ref(),
        policyId,
        outbound: wide(13),
        inbound: wide(12),
        activatesAt: at,
        budget,
        wallet: wallet(owner),
      })
      const plan = await cct().generateUnsignedSyncPoolGroupMemberCCVs({
        ...ref(),
        policyId,
        tokenAddresses: [D],
        payer: owner.publicKey.toBase58(),
      })
      evidence('H-2 plan', {
        txs: plan.transactions.length,
        records: plan.transactions.flatMap((t) =>
          poolInstructions(local, t)
            .filter((p) => p.decoded?.name === 'syncMemberCcvs')
            .map((p) => recordsIn(p.decoded?.data)),
        ),
      })
      // recheck 4 R4-6: the Policy decode is charged: never more records a slice than the
      // group-source plan of the same shape (at 37 entries both may sit at the 6-chain slice cap)
      const namedMax = Math.max(
        ...plan.transactions.flatMap((t) =>
          poolInstructions(local, t)
            .filter((p) => p.decoded?.name === 'syncMemberCcvs')
            .map((p) => recordsIn(p.decoded?.data)),
        ),
      )
      evidence('H-2 records per slice', { named: namedMax, group: groupMaxRecords })
      if (groupMaxRecords) assert.ok(namedMax <= groupMaxRecords)
      const rows = await landAll('H-2 named R3-2', plan.transactions)
      assert.ok(
        rows.every((r) => typeof r.simulated === 'number'),
        'a planned transaction is refused',
      )
      assert.equal((await mintSection(local, D))?.chains.length, laneChains(D).length)
    })

    it("link_lanes heap cliff (review 57 m-5): 9 lanes over a table split by simulation into calls of 6 or fewer, all landing (B-9's vault path: s11x only)", async () => {
      // B-9's own path (a member without its fee vault, created in the lanes' transaction) cannot be
      // built on 2i-f: the join requires the vault (`members.rs:387`) and the SDK's join creates it
      // first (s11x covers that path). This case proves the heap cliff on chain: with a lookup
      // table, bytes allow 9 lanes a `link_lanes` call and the program holds 6 (the Go measure);
      // the plan must split by simulation and every call land.
      const off = { enabled: false as const }
      const fresh: string[] = []
      linkedFresh = fresh
      const remotes: Awaited<ReturnType<typeof evm.addLane>>[] = []
      for (let i = 0; i < 9; i++) {
        const { tokenAddress } = await cct().deployToken({
          wallet: wallet(owner),
          decimals: 9,
          tokenProgram: 'spl-token',
          withMetaplex: false,
          preMint: 10n ** 15n,
          preMintRecipient: owner.publicKey.toBase58(),
        })
        const remote = await evm.addLane({
          solanaMint: tokenAddress,
          solanaPoolProgram: local.pool.toBase58(),
          solanaSelector: local.chain.network.chainSelector,
        })
        // a standalone lane toward the EVM chain (its `init_chain_config_v2` creates the fee vault)
        await cct().onboardToken({
          tokenAddress,
          poolType: 'burn-mint',
          poolProgramAddress: local.pool.toBase58(),
          remoteChains: [
            {
              remoteChainSelector: local.evm,
              remoteTokenAddress: remote.remoteToken,
              remotePoolAddresses: [remote.remotePool],
              remoteTokenDecimals: 18,
              inboundRateLimiterConfig: off,
              outboundRateLimiterConfig: off,
            },
          ],
          wallet: wallet(owner),
        })
        fresh.push(tokenAddress)
        remotes.push(remote)
      }
      const lanesOf = fresh.map((tokenAddress) => ({
        tokenAddress,
        remoteChainSelector: local.evm,
      }))
      await cct().joinPoolGroup({
        ...ref(),
        poolGroupMembers: fresh.map((tokenAddress, i) => ({
          tokenAddress,
          remoteTokens: [
            { remoteChainSelectors: [local.evm], token: remotes[i]!.remoteToken, decimals: 18 },
          ],
        })),
        acknowledgeStoppedLanes: lanesOf,
        // the EVM chain is all-members (earlier cases): the join admits the lanes, linked below
        acknowledgeLiveAdmission: lanesOf,
        wallet: wallet(owner),
      })
      // linked under the token pause (as gate2i-lanes `joinAndLink`); left paused at the end
      await cct().setPoolGroupTokenPause({
        ...ref(),
        tokenAddresses: fresh,
        pausedOutbound: true,
        pausedInbound: true,
        wallet: wallet(owner),
      })
      // SECURITY from the group: the EVM chain's record holds 8 + 8 lists (H-1), each lane grows
      const link = {
        ...ref(),
        remoteChainSelector: local.evm,
        tokenAddresses: fresh,
        typeSource: {
          connection: 'default',
          remotePool: 'inline',
          fee: 'default',
          destOverhead: 'default',
          rateLimit: 'inline',
          security: 'default',
        } as const,
        allowLegacyFromOwnPools: true,
        confirmLegacyPoolData: lanesOf,
        getChain: evm.getChain,
        payer: owner.publicKey.toBase58(),
      }
      // a lookup table of every account the plan names (bar programs and the signer)
      const first = await cct().generateUnsignedLinkPoolGroupLanes(link)
      const programs = new Set(
        first.transactions.flatMap((t) => t.instructions.map((ix) => ix.programId.toBase58())),
      )
      const named = [
        ...new Set(
          first.transactions.flatMap((t) =>
            t.instructions.flatMap((ix) => ix.keys.map((k) => k.pubkey.toBase58())),
          ),
        ),
      ].filter((k) => !programs.has(k) && k !== owner.publicKey.toBase58())
      const { lookupTableAddress } = await cct().createLookupTable({
        mode: 'createEmpty',
        wallet: wallet(owner),
      })
      await waitSlots(local.connection)
      await cct().appendToLookupTable({
        lookupTableAddress,
        additionalAddresses: named,
        wallet: wallet(owner),
      })
      await waitSlots(local.connection)
      const plan = await cct().generateUnsignedLinkPoolGroupLanes({
        ...link,
        budget: { lookupTableAddresses: [lookupTableAddress] },
      })
      const lanesPerCall = plan.transactions.flatMap((t) =>
        poolInstructions(local, t)
          .filter((p) => p.decoded?.name === 'linkLanes')
          .map(
            ({ ix }) =>
              fresh.filter((m) =>
                ix.keys.some((k) =>
                  k.pubkey.equals(deriveTokenPoolConfigPda(local.pool, new PublicKey(m))),
                ),
              ).length,
          ),
      )
      evidence('B-9 plan', {
        txs: plan.transactions.length,
        lanesPerCall,
        tableAddresses: named.length,
        withoutTable: first.transactions.length,
      })
      // the heap is the instruction's: 9 lanes go over several `link_lanes` calls (fork run r2e:
      // 3, 2 and 4 after 9 and 5 aborted out of memory in simulation), which may share a
      // transaction
      assert.ok(lanesPerCall.length >= 2, `${lanesPerCall.length} link_lanes calls`)
      assert.ok(
        lanesPerCall.every((n) => n <= 6),
        `${JSON.stringify(lanesPerCall)}`,
      )
      assert.equal(
        lanesPerCall.reduce((a, b) => a + b, 0),
        9,
      )
      const rows = await landAll('B-9 link', plan.transactions)
      assert.ok(
        rows.every((r) => typeof r.simulated === 'number'),
        'a planned transaction is refused',
      )
    })

    it('review 57 m-4: lanes still sourced from the group are taken off the copy by a named sync, and their entries evicted (SDK and program agree)', async () => {
      // C (25 lanes on the group's copy) moves to the H-2 policy without its lane resync: its lanes
      // keep the group as their SECURITY source (`mint_ccvs.rs:322,331`; `member-ccvs.ts` !serves)
      const C = [...sizes.keys()][2]!
      // recheck 1 N-5: this case reuses the H-2 case's policy and record table; run the whole file
      // (a filtered run that skips H-2 fails here, by name, not on a defect)
      assert.ok(
        named,
        'needs the H-2 case (fix rounds 4-5, recheck 3 H-2) run first in this file: it reuses its named SECURITY policy',
      )
      const before = await mintSection(local, C)
      assert.equal(before?.chains.length, laneChains(C).length)
      await cct().assignPoolGroupMemberPolicies({
        ...ref(),
        policyType: 'security',
        policyId: named.policyId,
        tokenAddresses: [C],
        resync: false,
        budget: named.budget,
        confirmCCVChanges: laneChains(C).map((s) => ({ tokenAddress: C, remoteChainSelector: s })),
        wallet: wallet(owner),
      })
      const plan = await cct().generateUnsignedSyncPoolGroupMemberCCVs({
        ...ref(),
        policyId: named.policyId,
        tokenAddresses: [C],
        payer: owner.publicKey.toBase58(),
      })
      // every lane of C is passed, none asked off (the program takes it off: its source moved)
      const requests = plan.transactions.flatMap((t) =>
        poolInstructions(local, t)
          .filter((p) => p.decoded?.name === 'syncMemberCcvs')
          .map((p) => {
            const params = paramsIn(p.decoded?.data)
            const members =
              typeof params === 'object' && params && 'members' in params ? params.members : []
            const m: unknown = Array.isArray(members) ? members[0] : undefined
            return {
              lanes: typeof m === 'object' && m && 'laneCount' in m ? Number(m.laneCount) : 0,
              off: typeof m === 'object' && m && 'lanesOff' in m ? String(m.lanesOff) : 'missing',
            }
          }),
      )
      evidence('m-4 requests', requests)
      assert.equal(
        requests.reduce((n, r) => n + r.lanes, 0),
        laneChains(C).length,
      )
      assert.ok(requests.every((r) => r.off === '0'))
      await landAll('m-4 named sync, moved-source lanes', plan.transactions)
      const after = await mintSection(local, C)
      evidence('m-4 section after', {
        source: after?.source,
        entries: after?.chains.length,
        sets: after?.sets.length,
      })
      assert.equal(after?.chains.length ?? 0, 0)
      for (const s of laneChains(C)) {
        const lane = await cct().getPoolGroupLane({
          poolProgramAddress: local.pool.toBase58(),
          tokenAddress: C,
          remoteChainSelector: s,
        })
        assert.notEqual(lane.ccvFromMint, true, `${s}: still on the mint copy`)
      }
    })

    it('recheck 1 N-2: the alone-path bounds on chain: resyncs too large to simulate with their assignment (20k a lane); a later token-pause direction sized after the earlier one (signed), and under a Squads vault too large to share a vault message with it (10k a mint)', async () => {
      // needs the H-2 policy (named) and the heap-cliff case's 9 linked mints: run the whole file
      assert.ok(
        named && linkedFresh.length === 9,
        'needs the H-2 and link_lanes heap-cliff cases run first',
      )
      // recheck 2 R2-1: `extra` is the limit less 1.1 × the harness's own simulation, not the
      // planner's: up to 1,000 CU of drift between the two is allowed
      const EXTRA_SLACK = 1_000
      /** Per transaction: the lanes (or mints) of its pool instructions named `name`. */
      const countIn = (t: PoolGroupUnsignedTx, name: string, keys: PublicKey[]) =>
        poolInstructions(local, t)
          .filter((p) => p.decoded?.name === name)
          .reduce(
            (n, { ix }) => n + keys.filter((k) => ix.keys.some((m) => m.pubkey.equals(k))).length,
            0,
          )

      // (1) the 9 mints' SECURITY moves to the H-2 policy, with their lane resync (the default): the
      // assignment of 9 members leaves the full resync chunks no room in one simulated transaction
      // with it, so they are sized alone with RESYNC_SOURCE_MOVE_CU_PER_LANE
      const assign = await cct().generateUnsignedAssignPoolGroupMemberPolicies({
        ...ref(),
        policyType: 'security',
        policyId: named.policyId,
        tokenAddresses: linkedFresh,
        budget: named.budget,
        confirmCCVChanges: linkedFresh.map((tokenAddress) => ({
          tokenAddress,
          remoteChainSelector: local.evm,
        })),
        payer: owner.publicKey.toBase58(),
      })
      // recheck 2: the move's chain records, read statically from this fixture: the group owner moves
      // SECURITY (no CCV notice: `notice` needs a non-owner authority) on an unfenced group (no
      // GroupSync), so the assignment passes 0 records and one instruction takes all 9 members
      // (⌊(56 − 0) / 2⌋ = 28 ≥ 9; the case would fail in setup above 56 records). The resyncs then
      // reach the alone path by bytes: a resync chunk filled to the packet alone cannot also carry
      // the assignment
      const assignIxs = assign.transactions.flatMap((t) =>
        poolInstructions(local, t).filter((p) => p.decoded?.name === 'assignMemberPolicies'),
      )
      const recordCounts = assignIxs.map((p) => {
        const params = paramsIn(p.decoded?.data)
        return typeof params === 'object' && params && 'recordCount' in params
          ? Number(params.recordCount)
          : -1
      })
      evidence('N-2 assignment', { instructions: assignIxs.length, recordCounts })
      assert.ok(
        assignIxs.length === 1 && recordCounts.every((n) => n >= 0 && n <= 38),
        `N-2 expects one assignment of the 9 mints with at most 38 chain records (the owner's move on an unfenced group passes 0): got ${JSON.stringify({ instructions: assignIxs.length, recordCounts })}`,
      )
      const v2s = linkedFresh.map((m) =>
        deriveTokenPoolChainConfigV2Pda(local.pool, local.evm, new PublicKey(m)),
      )
      const assignRows = await landRecorded(local, 'N-2 assign', assign.transactions, [owner])
      cu.push(...assignRows)
      const resyncs = assign.transactions.map((t, i) => ({
        tx: i,
        assigns: poolInstructions(local, t).some((p) => p.decoded?.name === 'assignMemberPolicies'),
        lanes: countIn(t, 'assignLanePolicies', v2s),
        row: assignRows[i]!,
      }))
      evidence(
        'N-2 resync rows',
        resyncs.map(({ tx, assigns, lanes, row }) => ({
          tx,
          assigns,
          lanes,
          simulated: row.simulated,
          limit: row.limit,
          extra: row.extra,
          landed: row.landed,
        })),
      )
      assert.ok(assignRows.every((r) => r.landed <= r.limit))
      // at least one resync transaction sent alone took the bound: its limit carries 20k a lane over
      // 1.1 × its simulation before the assignment (`extra`, the harness's measure)
      const alone = resyncs.filter(
        (r) =>
          !r.assigns &&
          r.lanes > 0 &&
          (r.row.extra ?? 0) >= RESYNC_SOURCE_MOVE_CU_PER_LANE * r.lanes - EXTRA_SLACK,
      )
      assert.ok(alone.length > 0, 'no resync took the alone path')

      // (2) the later token-pause direction (round 4c, the coordinator's decision on r4-batch). A
      // two-direction pause always clears one flag, so the write guard judges it as one
      // transaction: the whole write must fit one, with a lookup table. Its later direction then
      // always fits one transaction with the earlier one, and is sized after it (combined path,
      // `simulateAfterFits`): (a) below. Only under Squads is the packer's vault-message budget
      // smaller than that transaction, so a later-direction chunk too large to share it takes the
      // alone path with TOKEN_PAUSE_AFTER_CU_PER_MINT: (b) below
      /** `n` joined mints with no lane (a clear makes nothing live), outbound paused, and (`withTable`) a table of their accounts. */
      const pausedBare = async (n: number, withTable: boolean) => {
        const mints: string[] = []
        for (let i = 0; i < n; i++) mints.push(await newPoolToken(local, owner, 9))
        await joinMembers(local, owner, g.group, mints, [], [])
        await cct().setPoolGroupTokenPause({
          ...ref(),
          tokenAddresses: mints,
          pausedOutbound: true,
          pausedInbound: false,
          wallet: wallet(owner),
        })
        if (!withTable) return { mints, table: undefined }
        const { lookupTableAddress } = await cct().createLookupTable({
          mode: 'createEmpty',
          wallet: wallet(owner),
        })
        await waitSlots(local.connection)
        await cct().appendToLookupTable({
          lookupTableAddress,
          additionalAddresses: mints.flatMap((m) => [
            deriveTokenPoolConfigPda(local.pool, new PublicKey(m)).toBase58(),
            poolGroupPdas.groupMember(local.pool, new PublicKey(m)).toBase58(),
          ]),
          wallet: wallet(owner),
        })
        await waitSlots(local.connection)
        return { mints, table: lookupTableAddress }
      }
      /** The mints of a transaction's `set_token_pause` instructions in direction `d`. */
      const mintsIn = (t: PoolGroupUnsignedTx, d: 'outbound' | 'inbound', mints: string[]) =>
        poolInstructions(local, t)
          .filter(
            (p) =>
              p.decoded?.name === 'setTokenPause' && JSON.stringify(p.decoded.data).includes(d),
          )
          .reduce(
            (n, { ix }) =>
              n +
              mints.filter((m) =>
                ix.keys.some((k) =>
                  k.pubkey.equals(deriveTokenPoolConfigPda(local.pool, new PublicKey(m))),
                ),
              ).length,
            0,
          )
      const flagsEnd = async (mints: string[]) => {
        for (const m of mints) {
          const [info] = await local.connection.getMultipleAccountsInfo([
            deriveTokenPoolConfigPda(local.pool, new PublicKey(m)),
          ])
          const tail = info!.data.subarray(info!.data.length - 64)
          assert.deepEqual([tail[40], tail[41]], [0, 1], `${m}: outbound clear, inbound paused`)
        }
      }

      // (a) signed, with the table: outbound clear and inbound paused; the inbound direction is
      // sized after the outbound one (in its transaction, or after it), never with the bound
      const a = await pausedBare(20, true)
      const planA = await cct().generateUnsignedSetPoolGroupTokenPause({
        ...ref(),
        tokenAddresses: a.mints,
        pausedOutbound: false,
        pausedInbound: true,
        budget: { lookupTableAddresses: [a.table!] },
        payer: owner.publicKey.toBase58(),
      })
      const rowsA = await landRecorded(local, 'N-2 pause (a)', planA.transactions, [owner])
      cu.push(...rowsA)
      const shapeA = planA.transactions.map((t, i) => ({
        tx: i,
        outbound: mintsIn(t, 'outbound', a.mints),
        inbound: mintsIn(t, 'inbound', a.mints),
        simulated: rowsA[i]!.simulated,
        limit: rowsA[i]!.limit,
        // 1.1 × the CU the planner read as the transaction's own
        own: Math.floor(rowsA[i]!.limit / 1.1),
        extra: rowsA[i]!.extra,
        landed: rowsA[i]!.landed,
      }))
      evidence('N-2 token pause rows (a)', shapeA)
      assert.ok(rowsA.every((r) => r.landed <= r.limit))
      assert.equal(
        shapeA.reduce((n, r) => n + r.inbound, 0),
        a.mints.length,
      )
      // combined path: no inbound transaction carries the alone path's bound
      for (const r of shapeA.filter((x) => x.inbound > 0))
        assert.ok(
          (r.extra ?? 0) < TOKEN_PAUSE_AFTER_CU_PER_MINT * r.inbound - EXTRA_SLACK,
          `tx ${r.tx} took the alone path: ${JSON.stringify(r)}`,
        )
      await flagsEnd(a.mints)

      // (b) the same write proposed by a Squads vault (PAUSER_ROLE and UNPAUSER_ROLE, to clear), 8
      // member mints and no table (the planner with the real Squads budget, `s11y`): the outbound
      // and inbound writes of 8 mints do not share one vault message, so the inbound one is sized
      // alone with 10k a mint; each batch transaction lands under the SDK's limit
      for (const role of ['PAUSER_ROLE', 'UNPAUSER_ROLE'] as const)
        await cct().grantPoolGroupRole({
          ...ref(),
          role,
          account: squads.vault.toBase58(),
          wallet: wallet(owner),
        })
      const b = await pausedBare(8, false)
      const vault = squads.vault.toBase58()
      const planB = await cct().generateUnsignedSetPoolGroupTokenPause({
        ...ref(),
        tokenAddresses: b.mints,
        pausedOutbound: false,
        pausedInbound: true,
        budget: { executor: 'squads-v4' },
        payer: vault,
      })
      // the harness's own simulation of each inner transaction, on the state before any lands
      const simsB: Awaited<ReturnType<typeof simulateAtMax>>[] = []
      for (const t of planB.transactions) simsB.push(await simulateAtMax(local, t, squads.vault))
      const batch = toPoolGroupSquadsBatch({
        ready: [{ id: 'pause', transactions: planB.transactions }],
        vault,
        snapshots: { pause: planB.snapshot! },
      })
      const from = squads.executeCU.length
      for (const bt of batch.batches) {
        const index = await squads.proposeBatch(m1, bt.transactions)
        await squads.approve(index, m1, m2)
        await squads.executeBatch(m1, index, bt.transactions)
      }
      const executed = squads.executeCU.slice(from)
      const shapeB = planB.transactions.map((t, i) => ({
        tx: i,
        outbound: mintsIn(t, 'outbound', b.mints),
        inbound: mintsIn(t, 'inbound', b.mints),
        simulated: simsB[i]!.units,
        limit: t.computeUnitLimit,
        extra: t.computeUnitLimit - Math.ceil(1.1 * simsB[i]!.units),
        landed: executed[i]?.consumed,
      }))
      evidence('N-2 token pause rows (b, squads-v4)', shapeB)
      assert.equal(executed.length, planB.transactions.length)
      assert.ok(
        executed.every((e) => e.consumed <= e.limit),
        JSON.stringify(executed),
      )
      const aloneB = shapeB.filter(
        (r) =>
          r.inbound > 0 &&
          r.outbound === 0 &&
          r.extra >= TOKEN_PAUSE_AFTER_CU_PER_MINT * r.inbound - EXTRA_SLACK,
      )
      assert.ok(aloneB.length > 0, 'no later-direction vault transaction took the alone path')
      await flagsEnd(b.mints)
    })
  },
)
