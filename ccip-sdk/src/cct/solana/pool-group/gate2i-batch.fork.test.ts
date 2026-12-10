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

import { type Keypair, PublicKey, TransactionInstruction } from '@solana/web3.js'

import '../../../index.ts'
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
import { type CuRow, landRecorded, poolInstructions } from './__tests__/local-2i-cu.ts'
import { waitSlots } from './__tests__/local-2i-fenced.ts'
import { cctOf, newPoolToken } from './__tests__/local-2i-group.ts'
import { type Local2i, hasLocal2i, startLocal2i, stopAll, wallet } from './__tests__/local-2i.ts'
import { poolGroupRecordTableAddresses } from './accounts.ts'
import type { MintCcvSchedule } from './mint-ccv.ts'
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
      local = await startLocal2i({ rpcPort: 19_800 })
      evm = await startEvmRemote()
      owner = await local.funded(1_000)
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
  },
)
