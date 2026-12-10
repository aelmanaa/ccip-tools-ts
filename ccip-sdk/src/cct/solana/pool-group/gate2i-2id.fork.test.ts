/**
 * Final SDK fork rerun (note 45) on the 2i-d program (9aa10b7): member-list changes written in
 * `update_member_remote_tokens` chunks with lanes, uniform entries, providers and receivers
 * (note 43 scenarios 2, 3 a-g, 5, 6, 7, 10). Two unfenced groups on one validator:
 * - G2 (`memberList` source, Sepolia live through the EVM mock, 12 more chains): scenarios 2, 6, 10;
 * - G3 (`memberUniform`, then a provider: the local test policy engine's `get_remote_token`):
 *   scenarios 3, 5, 7.
 * Squads v4 is loaded for scenario 2's batch export.
 *
 * Run: `FORK_TESTS=1 node --test src/cct/solana/pool-group/gate2i-2id.fork.test.ts`
 */

import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'

import { Keypair, PublicKey } from '@solana/web3.js'

import '../../../index.ts'
import { deriveTokenPoolConfigPda } from '../programs/token-pool.ts'
import { type EvmRemoteMock, startEvmRemote } from './__tests__/evm-remote-mock.ts'
import { runFollowUps } from './__tests__/local-2i-ccv.ts'
import { type CuRow, landOne, landRecorded, poolInstructions } from './__tests__/local-2i-cu.ts'
import { LOCAL_ENGINE, localRulesAddress, localSetExtIx } from './__tests__/local-2i-engine.ts'
import { evmSelectors, sendRaw } from './__tests__/local-2i-fenced.ts'
import {
  type LocalGroup,
  cctOf,
  configureChainRecord,
  newGroup,
  newPoolToken,
  openDrivenLanes,
} from './__tests__/local-2i-group.ts'
import { squadsArgs } from './__tests__/local-2i-squads.ts'
import { type Local2i, hasLocal2i, startLocal2i, stopAll, wallet } from './__tests__/local-2i.ts'
import { decodePoolGroupMember, poolGroupPdas } from './accounts.ts'
import { inputOf } from './fixtures.test.helpers.ts'
import { type PoolGroupWriteFollowUp, poolGroupFollowUpParams } from './follow-ups.ts'
import {
  decodedMemberUpdate,
  updateMemberRemoteTokensInstruction,
} from './operations/member-updates.ts'
import { createPoolGroupProgram } from './program.ts'
import { SQUADS_V4_PROGRAM_ID } from './squads-v4-idl.test.helpers.ts'
import { SquadsHarness, squadsPdas } from './squads.test.helpers.ts'
import { toPoolGroupSquadsBatch } from './squads.ts'
import type { PoolGroupLaneKey } from './types.ts'
import type { PoolGroupUnsignedTx } from './write-types.ts'

const evidence = (item: string, ...what: unknown[]) =>
  console.log(
    `EVIDENCE ${item}:`,
    ...what.map((w) =>
      typeof w === 'string' ? w : JSON.stringify(w, (_, v) => (typeof v === 'bigint' ? `${v}` : v)),
    ),
  )
const errText = (e: unknown) =>
  e instanceof Error ? `${e.constructor.name}: ${e.message}` : String(e)
const tok = (prefix: string, i: number) => `0x${prefix}${(i + 1).toString(16).padStart(38, '0')}`
/** The 32-byte ABI word of an EVM address, as `uniformRemoteTokens.token` takes it. */
const word = (address: string) => `0x${'00'.repeat(12)}${address.slice(2).toLowerCase()}`
const lane = (tokenAddress: string, remoteChainSelector: bigint): PoolGroupLaneKey => ({
  tokenAddress,
  remoteChainSelector,
})

/** The updates of a planned transaction (decoded from its instructions). */
const updatesOf = (local: Local2i, t: PoolGroupUnsignedTx) =>
  poolInstructions(local, t)
    .filter((p) => p.decoded?.name === 'updateMemberRemoteTokens')
    .map((p) => decodedMemberUpdate(p.decoded!.data).update)
const namesOf = (local: Local2i, t: PoolGroupUnsignedTx) =>
  poolInstructions(local, t).map((p) => p.decoded?.name ?? '?')

describe(
  'gate 2i-d: chunked member lists with lanes, uniform entries and providers (note 45)',
  { skip: !hasLocal2i(), timeout: 7_200_000 },
  () => {
    let local: Local2i
    let evm: EvmRemoteMock
    let owner: Keypair
    /** A token owner without any group role. */
    let tw: Keypair
    let squads: SquadsHarness
    let m1: Keypair
    let m2: Keypair
    let g2: LocalGroup
    let g3: LocalGroup
    let X: bigint[] = []
    let Y: bigint[] = []
    /** EVM selectors no group lists. */
    let N: bigint[] = []
    const cu: CuRow[] = []
    const cct = () => cctOf(local)

    const member = async (mint: string) => {
      const address = poolGroupPdas.groupMember(local.pool, new PublicKey(mint))
      const info = (await local.connection.getMultipleAccountsInfo([address]))[0]
      if (!info) throw new Error(`no member ${mint}`)
      return decodePoolGroupMember(info.data, address.toBase58())
    }
    const listed = async (mint: string) => {
      const m = await member(mint)
      const out = new Map<string, string>()
      for (const t of m.remoteTokens)
        for (const c of t.remoteChainSelectors)
          out.set(String(c), t.token.length ? t.token.toString('hex') : 'excluded')
      return out
    }
    const uniformOf = async (mint: string) =>
      (await member(mint)).remoteTokens.find(
        (t) => !t.remoteChainSelectors.length && t.token.length,
      )
    const lanesOf = async (mint: string) =>
      (await member(mint)).lanePayers.map((p) => p.remoteChainSelector)
    const remoteTokenOf = async (mint: string, s: bigint) => {
      const state = deriveTokenPoolConfigPda(local.pool, new PublicKey(mint)).toBase58()
      const remotes = await local.chain.getTokenPoolRemotes(state, s)
      return Object.values(remotes)[0]?.remoteToken
    }

    before(async () => {
      local = await startLocal2i({
        rpcPort: 19_600,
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
      await local.fund(owner.publicKey, 1_000)
      tw = await local.funded(200)
      m1 = await local.funded(50)
      m2 = await local.funded(50)
      squads = new SquadsHarness(local.connection)
      await squads.create(m1, Keypair.generate(), [m1.publicKey, m2.publicKey], 2)
      await local.fund(squads.vault, 200)
      X = evmSelectors(13, [local.evm]).slice(0, 12)
      Y = evmSelectors(60, [local.evm]).slice(13, 55)
      N = evmSelectors(230, [local.evm, ...X, ...Y])
      g2 = await newGroup(local, owner, { chains: [local.evm, ...X], openMembership: true })
      g3 = await newGroup(local, owner, { chains: [local.evm, ...Y], openMembership: true })
      for (const g of [g2, g3])
        await cct().grantPoolGroupRole({
          ...g,
          role: 'CONNECTION_ROLE',
          account: squads.vault.toBase58(),
          wallet: wallet(owner),
        })
      for (const [g, chains] of [
        [g2, [local.evm, ...X]],
        [g3, [local.evm, ...Y]],
      ] as const)
        for (const s of chains)
          await configureChainRecord(local, owner, g, {
            remoteChainSelector: s,
            remotePools: [evm.pool],
          })
      evidence('setup', { X: X.length, Y: Y.length, N: N.length, vault: 'created' })
    })
    after(async () => {
      evidence(
        'CU table',
        cu.map((r) => ({ ...r, signature: undefined })),
      )
      await stopAll(evm, local)
    })

    // ---------------------------------------------------------------- scenario 2 (G2, memberList)

    let D: string
    let rD: { remoteToken: string; remotePool: string }

    it('scenario 2 (part 1): a list change crossing chunks with lanes: closes in the chunk that drops their chain; no lane chain unlisted between chunks; resume after chunk 1 (the re-check reports members.remoteTokens moved)', async () => {
      D = await newPoolToken(local, owner, 9)
      rD = await evm.addLane({
        solanaMint: D,
        solanaPoolProgram: local.pool.toBase58(),
        solanaSelector: local.chain.network.chainSelector,
      })
      // D: Sepolia (live) + X0..X9 (distinct tokens), then 89 chains of one token; on 2i-d the
      // join lists what fits and returns the rest as a follow-up, run as returned
      const joined = await cct().joinPoolGroup({
        ...g2,
        poolGroupMembers: [
          {
            tokenAddress: D,
            remoteTokens: [
              { remoteChainSelectors: [local.evm], token: rD.remoteToken, decimals: 18 },
              ...X.slice(0, 10).map((s, i) => ({
                remoteChainSelectors: [s],
                token: tok('d0', i),
                decimals: 18,
              })),
            ],
          },
        ],
        wallet: wallet(owner),
      })
      const ran = await runFollowUps(local, owner, g2, joined.followUps)
      evidence('2 join', {
        txs: joined.transactions.length,
        followUps: ran,
        listed: (await listed(D)).size,
      })
      await cct().setPoolGroupMemberRemoteTokens({
        ...g2,
        upsert: [
          {
            tokenAddress: D,
            remoteTokens: [
              { remoteChainSelectors: N.slice(0, 89), token: tok('d1', 0), decimals: 18 },
            ],
          },
        ],
        wallet: wallet(owner),
      })
      assert.equal((await listed(D)).size, 100)
      // Sepolia live; X0..X5 lanes paused both ways
      await openDrivenLanes(local, owner, g2, evm.getChain, { tokenAddresses: [D] })
      for (const s of X.slice(0, 6)) {
        await cct().setPoolGroupChainLanes({
          ...g2,
          remoteChainSelector: s,
          laneMode: 'all-members',
          drivenLanesPaused: true,
          wallet: wallet(owner),
        })
        await cct().materializePoolGroupLanes({
          ...g2,
          remoteChainSelector: s,
          tokenAddresses: [D],
          wallet: wallet(owner),
        })
      }
      // the live lane's outbound paused (a close requires it), still live inbound
      await cct().setPoolGroupLanePause({
        ...g2,
        tokenAddress: D,
        remoteChainSelectors: [local.evm],
        pausedOutbound: true,
        wallet: wallet(owner),
      })
      const dropped = [local.evm, X[0]!, X[1]!]
      const params = {
        ...g2,
        // 40 of the one-token chains repointed to distinct tokens (several chunks)
        upsert: [
          {
            tokenAddress: D,
            remoteTokens: N.slice(0, 40).map((s, i) => ({
              remoteChainSelectors: [s],
              token: tok('d2', i),
              decimals: 18,
            })),
          },
        ],
        removeChains: dropped.map((s) => lane(D, s)),
        confirmDroppedLanes: dropped.map((s) => lane(D, s)),
        closeDroppedLanes: true,
        confirmInFlightDrained: dropped.map((s) => lane(D, s)),
      }
      const plan = await cct().generateUnsignedSetPoolGroupMemberRemoteTokens({
        ...params,
        payer: owner.publicKey.toBase58(),
      })
      const shape = plan.transactions.map((t) => ({
        ixs: namesOf(local, t),
        removes: updatesOf(local, t).flatMap((u) => u.remove.map(String)),
        sets: updatesOf(local, t).reduce((n, u) => n + u.set.length, 0),
      }))
      evidence('2 plan', { txs: plan.transactions.length, shape, lanesToClose: plan.lanesToClose })
      assert.ok(plan.transactions.length >= 3, 'at least 3 chunks')
      // each close in the transaction of the update that drops its chain
      for (const t of shape) {
        const closes = t.ixs.filter((n) => n === 'closeGroupLanes').length
        if (t.removes.length) assert.ok(closes > 0, `the removing chunk carries its closes`)
        else assert.equal(closes, 0, 'no close before its removal')
      }
      // land chunk 1 only, then the re-check of the whole proposal
      const first = await landOne(local, plan.transactions[0]!, [owner])
      const re = await cct().checkMultiTokenPoolSnapshot({
        ...g2,
        snapshot: plan.snapshot!,
        transactions: plan.transactions,
      })
      const paths = re.changed.map((c) => c.path)
      evidence('2 re-check after chunk 1', {
        landed: first.landed,
        ok: re.ok,
        changed: paths,
        findings: re.findings.map((f) => f.check),
      })
      assert.equal(re.ok, false)
      assert.ok(paths.includes('members.remoteTokens'), JSON.stringify(paths))
      assert.ok(
        paths.every((c) => !c.startsWith('refused')),
        `no refused.*: ${JSON.stringify(paths)}`,
      )
      // every lane's chain still listed between chunks
      const lanes1 = await lanesOf(D)
      const l1 = await listed(D)
      assert.ok(
        lanes1.every((s) => l1.has(String(s))),
        'no lane chain unlisted after chunk 1',
      )
      // the rerun resumes from the account and ends at the same list
      const rerun = await cct().generateUnsignedSetPoolGroupMemberRemoteTokens({
        ...params,
        payer: owner.publicKey.toBase58(),
      })
      evidence('2 resume plan', {
        txs: rerun.transactions.length,
        shape: rerun.transactions.map((t) => namesOf(local, t)),
      })
      assert.ok(rerun.transactions.length < plan.transactions.length + 1)
      const rows = await landRecorded(local, '2 resume', rerun.transactions, [owner], async () => {
        const ls = await lanesOf(D)
        const l = await listed(D)
        assert.ok(
          ls.every((s) => l.has(String(s))),
          'no lane chain unlisted between chunks',
        )
      })
      cu.push(...rows)
      const end = await listed(D)
      evidence('2 end', { listed: end.size, lanes: (await lanesOf(D)).map(String) })
      assert.equal(end.size, 97)
      for (const s of dropped) assert.ok(!end.has(String(s)))
      for (const [i, s] of N.slice(0, 40).entries())
        assert.equal(end.get(String(s)), word(tok('d2', i)).slice(2))
      assert.deepEqual(
        (await lanesOf(D)).map(String).sort(),
        X.slice(2, 6).map(String).sort(),
        'the dropped lanes closed, the others kept',
      )
    })

    it('scenario 2 (part 2): new chains on a running chain created paused in the chunk that lists them (createLanesPaused; the SDK refuses it with closeDroppedLanes)', async () => {
      // X10, X11 run with no member lane (a chain leaves 'off' paused, then runs)
      for (const s of X.slice(10, 12))
        for (const drivenLanesPaused of [true, false])
          await cct().setPoolGroupChainLanes({
            ...g2,
            remoteChainSelector: s,
            ...(drivenLanesPaused && { laneMode: 'all-members' as const }),
            drivenLanesPaused,
            getChain: evm.getChain,
            wallet: wallet(owner),
          })
      const both = await cct()
        .generateUnsignedSetPoolGroupMemberRemoteTokens({
          ...g2,
          upsert: [
            {
              tokenAddress: D,
              remoteTokens: [{ remoteChainSelectors: [X[10]!], token: tok('e0', 0), decimals: 18 }],
            },
          ],
          createLanesPaused: true,
          closeDroppedLanes: true,
          payer: owner.publicKey.toBase58(),
        })
        .then(
          () => 'built',
          (e: unknown) => errText(e),
        )
      assert.match(both, /createLanesPaused/)
      const params = {
        ...g2,
        upsert: [
          {
            tokenAddress: D,
            remoteTokens: [
              ...N.slice(100, 140).map((s, i) => ({
                remoteChainSelectors: [s],
                token: tok('e1', i),
                decimals: 18,
              })),
              { remoteChainSelectors: [X[10]!], token: tok('e2', 0), decimals: 18 },
              { remoteChainSelectors: [X[11]!], token: tok('e2', 1), decimals: 18 },
            ],
          },
        ],
        createLanesPaused: true,
      }
      const plan = await cct().generateUnsignedSetPoolGroupMemberRemoteTokens({
        ...params,
        payer: owner.publicKey.toBase58(),
      })
      const shape = plan.transactions.map((t) => ({
        ixs: namesOf(local, t),
        chains: updatesOf(local, t).flatMap((u) => u.set.flatMap((e) => e.chains.map(String))),
      }))
      evidence('2b plan', shape)
      assert.ok(plan.transactions.length >= 3)
      for (const s of X.slice(10, 12)) {
        const at = shape.findIndex((x) => x.chains.includes(String(s)))
        assert.ok(at >= 0)
        assert.ok(
          shape[at]!.ixs.includes('materializeGroupLanes') &&
            shape[at]!.ixs.includes('setLanePause'),
          `the paused creation of ${s} rides in the chunk that lists it`,
        )
        assert.ok(
          shape.slice(0, at).every((x) => !x.ixs.includes('materializeGroupLanes')) ||
            shape.slice(0, at).every((x) => !x.chains.includes(String(s))),
        )
      }
      const rows = await landRecorded(local, '2b', plan.transactions, [owner])
      cu.push(...rows)
      for (const s of X.slice(10, 12)) {
        const v = await cct().getPoolGroupLane({
          poolProgramAddress: g2.poolProgramAddress,
          tokenAddress: D,
          remoteChainSelector: s,
        })
        evidence('2b lane', { s, paused: [v.pausedOutbound, v.pausedInbound] })
        assert.ok(v.pausedOutbound && v.pausedInbound, 'created paused both ways')
      }
    })

    it('scenario 2 (part 3): the Squads export of the chunks re-checks before landing, and executes', async () => {
      const vault = squads.vault.toBase58()
      const plan = await cct().generateUnsignedSetPoolGroupMemberRemoteTokens({
        ...g2,
        upsert: [
          {
            tokenAddress: D,
            remoteTokens: N.slice(0, 40).map((s, i) => ({
              remoteChainSelectors: [s],
              token: tok('f0', i),
              decimals: 18,
            })),
          },
        ],
        payer: vault,
        budget: { executor: 'squads-v4' },
      })
      const batch = toPoolGroupSquadsBatch({
        ready: [{ id: 'repoint', transactions: plan.transactions }],
        vault,
        snapshots: { repoint: plan.snapshot! },
      })
      const pre = await cct().checkMultiTokenPoolSnapshot({
        ...g2,
        snapshot: plan.snapshot!,
        transactions: plan.transactions,
      })
      evidence('2 squads', {
        txs: plan.transactions.length,
        batches: batch.batches.map((b) => b.transactions.length),
        recheck: { ok: pre.ok, changed: pre.changed.map((c) => c.path) },
      })
      assert.ok(plan.transactions.length >= 3)
      assert.equal(pre.ok, true, JSON.stringify(pre.changed))
      for (const b of batch.batches) {
        const index = await squads.proposeBatch(m1, b.transactions)
        await squads.approve(index, m1, m2)
        await squads.executeBatch(m1, index, b.transactions)
      }
      const end = await listed(D)
      for (const [i, s] of N.slice(0, 40).entries())
        assert.equal(end.get(String(s)), word(tok('f0', i)).slice(2))
    })

    // --------------------------------------------------------------- scenario 10 (G2, receiver)

    it('scenario 10: a pool owner holding CONNECTION adds ~100 chains and a new receiver: only the last chunk carries it; stop after chunk 1 and rerun: the receiver lands with the last chunk', async () => {
      const E = await newPoolToken(local, owner, 9)
      await cct().joinPoolGroup({
        ...g2,
        poolGroupMembers: [{ tokenAddress: E, remoteTokens: [] }],
        wallet: wallet(owner),
      })
      const was = (await member(E)).rentReceiver
      const receiver = Keypair.generate().publicKey.toBase58()
      const params = {
        ...g2,
        upsert: [
          {
            tokenAddress: E,
            remoteTokens: N.slice(0, 100).map((s, i) => ({
              remoteChainSelectors: [s],
              token: tok('a0', i),
              decimals: 18,
            })),
          },
        ],
        rentReceiver: receiver,
      }
      const plan = await cct().generateUnsignedSetPoolGroupMemberRemoteTokens({
        ...params,
        payer: owner.publicKey.toBase58(),
      })
      const carry = (txs: PoolGroupUnsignedTx[]) =>
        txs.map((t) => updatesOf(local, t).map((u) => u.rentReceiver?.toBase58() ?? null))
      const shape = carry(plan.transactions)
      evidence('10 plan', { txs: plan.transactions.length, receivers: shape })
      assert.ok(plan.transactions.length >= 3)
      assert.ok(
        shape
          .slice(0, -1)
          .flat()
          .every((r) => r === null),
      )
      assert.equal(shape[shape.length - 1]!.flat().pop(), receiver)
      const first = await landOne(local, plan.transactions[0]!, [owner])
      assert.equal((await member(E)).rentReceiver, was, 'the receiver unchanged after chunk 1')
      const rerun = await cct().generateUnsignedSetPoolGroupMemberRemoteTokens({
        ...params,
        payer: owner.publicKey.toBase58(),
      })
      const shape2 = carry(rerun.transactions)
      evidence('10 rerun', {
        chunk1CU: first.landed,
        txs: rerun.transactions.length,
        receivers: shape2,
      })
      assert.ok(
        shape2
          .slice(0, -1)
          .flat()
          .every((r) => r === null),
      )
      assert.equal(shape2[shape2.length - 1]!.flat().pop(), receiver)
      // earlier chunks only grow the member: no shrink refund before the last
      const balance = await local.connection.getBalance(new PublicKey(was))
      const rows = await landRecorded(local, '10', rerun.transactions, [owner])
      cu.push(...rows)
      const m = await member(E)
      evidence('10 end', {
        receiver: m.rentReceiver,
        chains: m.remoteTokens.reduce((n, t) => n + t.remoteChainSelectors.length, 0),
        oldReceiverDelta: (await local.connection.getBalance(new PublicKey(was))) - balance,
      })
      assert.equal(m.rentReceiver, receiver)
      assert.equal(
        m.remoteTokens.reduce((n, t) => n + t.remoteChainSelectors.length, 0),
        100,
      )
    })

    // ------------------------------------------------------------------- scenario 6 (G2, exclusion)

    it('scenario 6: the pool owner moves a listed chain with a live lane into the exclusion; its lane is reported dropped; a CONNECTION close lands; in a chunked write the exclusion is one set entry with an empty token', async () => {
      const W = await newPoolToken(local, tw, 9)
      const rW = await evm.addLane({
        solanaMint: W,
        solanaPoolProgram: local.pool.toBase58(),
        solanaSelector: local.chain.network.chainSelector,
      })
      await cct().joinPoolGroup({
        ...g2,
        poolGroupMembers: [
          {
            tokenAddress: W,
            remoteTokens: [
              { remoteChainSelectors: [local.evm], token: rW.remoteToken, decimals: 18 },
              { remoteChainSelectors: N.slice(170, 180), token: tok('b0', 0), decimals: 18 },
            ],
          },
        ],
        acknowledgeLiveAdmission: [lane(W, local.evm)],
        expectedOwner: owner.publicKey.toBase58(),
        wallet: wallet(tw),
      })
      // a lane goes live paused first, then through the live check (openDrivenLanes' order)
      await cct().setPoolGroupChainLanes({
        ...g2,
        remoteChainSelector: local.evm,
        drivenLanesPaused: true,
        getChain: evm.getChain,
        wallet: wallet(owner),
      })
      await cct().materializePoolGroupLanes({
        ...g2,
        remoteChainSelector: local.evm,
        tokenAddresses: [W],
        getChain: evm.getChain,
        wallet: wallet(owner),
      })
      await cct().setPoolGroupChainLanes({
        ...g2,
        remoteChainSelector: local.evm,
        drivenLanesPaused: false,
        acknowledgeLiveAdmission: [lane(W, local.evm)],
        getChain: evm.getChain,
        wallet: wallet(owner),
      })
      const r = await cct().setPoolGroupMemberRemoteTokens({
        ...g2,
        excludeChains: [lane(W, local.evm)],
        confirmDroppedLanes: [lane(W, local.evm)],
        wallet: wallet(tw),
      })
      const l = await listed(W)
      evidence('6 exclusion', {
        staleLanes: r.staleLanes.map((x) => String(x.remoteChainSelector)),
        sepolia: l.get(String(local.evm)),
      })
      assert.deepEqual(
        r.staleLanes.map((x) => x.remoteChainSelector),
        [local.evm],
      )
      assert.equal(l.get(String(local.evm)), 'excluded')
      const close = await cct().closePoolGroupLanes({
        ...g2,
        remoteChainSelector: local.evm,
        tokenAddresses: [W],
        confirmInFlightDrained: [lane(W, local.evm)],
        confirmRemoteOutboundStopped: [lane(W, local.evm)],
        asGroupRole: true,
        wallet: wallet(owner),
      })
      assert.ok(close.transactions.length >= 1)
      assert.deepEqual(await lanesOf(W), [])
      // chunked: 40 distinct additions and 3 more chains into the exclusion
      const plan = await cct().generateUnsignedSetPoolGroupMemberRemoteTokens({
        ...g2,
        upsert: [
          {
            tokenAddress: W,
            remoteTokens: N.slice(180, 220).map((s, i) => ({
              remoteChainSelectors: [s],
              token: tok('b1', i),
              decimals: 18,
            })),
          },
        ],
        excludeChains: N.slice(170, 173).map((s) => lane(W, s)),
        payer: owner.publicKey.toBase58(),
      })
      const exclusions = plan.transactions.flatMap((t) =>
        updatesOf(local, t).flatMap((u) => u.set.filter((e) => e.token.length === 0)),
      )
      evidence('6 chunked', {
        txs: plan.transactions.length,
        exclusionEntries: exclusions.map((e) => ({ chains: e.chains.map(String), d: e.decimals })),
      })
      assert.ok(plan.transactions.length >= 3)
      assert.equal(exclusions.length, 1, 'one set entry with an empty token')
      assert.deepEqual(
        exclusions[0]!.chains.map(String).sort(),
        N.slice(170, 173).map(String).sort(),
      )
      assert.equal(exclusions[0]!.decimals, 0)
      cu.push(...(await landRecorded(local, '6', plan.transactions, [owner])))
      const after6 = await listed(W)
      for (const s of N.slice(170, 173)) assert.equal(after6.get(String(s)), 'excluded')
      assert.equal(after6.get(String(local.evm)), 'excluded')
    })

    // ---------------------------------------------------------------- scenario 3 (G3, memberUniform)

    let U: string
    let U2: string
    let V: string
    const u1 = tok('c1', 0)
    const u2 = tok('c2', 0)
    const u3 = tok('f3', 0)
    const u4 = tok('f4', 0)
    const u5 = tok('f5', 0)
    const u6 = tok('f6', 0)
    const u7 = tok('f7', 0)

    it('scenario 3 (a, f): replacing the uniform with a list too large for one transaction: one Set, no Clear; served lanes never closable in between; the resync follow-up; resync takes the new token', async () => {
      await cct().setPoolGroupProviders({
        ...g3,
        remoteTokenSource: { kind: 'memberUniform' },
        wallet: wallet(owner),
      })
      U2 = await newPoolToken(local, owner, 9)
      await cct().joinPoolGroup({
        ...g3,
        poolGroupMembers: [
          {
            tokenAddress: U2,
            remoteTokens: [
              { remoteChainSelectors: N.slice(0, 120), token: tok('c0', 0), decimals: 18 },
            ],
          },
        ],
        wallet: wallet(owner),
      })
      await cct().setPoolGroupMemberRemoteTokens({
        ...g3,
        uniformRemoteTokens: [{ tokenAddress: U2, remoteToken: { token: word(u1), decimals: 18 } }],
        wallet: wallet(owner),
      })
      // lanes the uniform serves: Y40, Y41 (U2 does not list them)
      const served = Y.slice(40, 42)
      for (const s of served) {
        await cct().setPoolGroupChainLanes({
          ...g3,
          remoteChainSelector: s,
          laneMode: 'all-members',
          drivenLanesPaused: true,
          wallet: wallet(owner),
        })
        await cct().materializePoolGroupLanes({
          ...g3,
          remoteChainSelector: s,
          tokenAddresses: [U2],
          wallet: wallet(owner),
        })
        assert.equal((await remoteTokenOf(U2, s))?.toLowerCase(), u1.toLowerCase())
      }
      const plan = await cct().generateUnsignedSetPoolGroupMemberRemoteTokens({
        ...g3,
        upsert: [
          {
            tokenAddress: U2,
            remoteTokens: N.slice(130, 170).map((s, i) => ({
              remoteChainSelectors: [s],
              token: tok('c3', i),
              decimals: 18,
            })),
          },
        ],
        uniformRemoteTokens: [{ tokenAddress: U2, remoteToken: { token: word(u2), decimals: 18 } }],
        payer: owner.publicKey.toBase58(),
      })
      const kinds = plan.transactions.map((t) => updatesOf(local, t).map((u) => u.uniform.kind))
      evidence('3a plan', {
        txs: plan.transactions.length,
        uniform: kinds,
        followUps: plan.followUps,
      })
      assert.ok(plan.transactions.length >= 2)
      assert.equal(kinds.flat().filter((k) => k === 'set').length, 1)
      assert.equal(kinds.flat().filter((k) => k === 'clear').length, 0)
      // one runnable resync follow-up per chain (round 7, note 45 decision 3)
      const resyncs = (plan.followUps ?? []).filter(
        (f): f is PoolGroupWriteFollowUp<'materializePoolGroupLanes'> =>
          f.operation === 'materializePoolGroupLanes',
      )
      assert.ok(resyncs.length, '3f: the resync follow-ups')
      const resyncLanes = resyncs.map((f) => String(inputOf(f, 'remoteChainSelector')))
      assert.deepEqual(resyncLanes.sort(), served.map(String).sort())
      for (const f of resyncs) assert.equal(inputOf(f, 'resync'), true)
      cu.push(
        ...(await landRecorded(local, '3a', plan.transactions, [owner], async () => {
          assert.ok(await uniformOf(U2), 'the uniform present between chunks (served lanes kept)')
        })),
      )
      const u = await uniformOf(U2)
      assert.equal(u?.token.toString('hex'), word(u2).slice(2))
      // the resync follow-ups run as returned (round 7: their inputs are the op's params)
      for (const f of resyncs) {
        const params = poolGroupFollowUpParams(f, g3)
        assert.ok(params, 'a runnable resync follow-up')
        await cct().materializePoolGroupLanes({ ...params, wallet: wallet(owner) })
      }
      for (const s of served)
        assert.equal(
          (await remoteTokenOf(U2, s))?.toLowerCase(),
          u2.toLowerCase(),
          'resync took u2',
        )
    })

    it('scenario 3 (b): the pool owner (no role) drops the uniform: accepted; sets one: refused', async () => {
      const Wt = await newPoolToken(local, tw, 9)
      await cct().joinPoolGroup({
        ...g3,
        poolGroupMembers: [
          {
            tokenAddress: Wt,
            remoteTokens: [
              { remoteChainSelectors: N.slice(0, 3), token: tok('c4', 0), decimals: 18 },
            ],
          },
        ],
        expectedOwner: owner.publicKey.toBase58(),
        wallet: wallet(tw),
      })
      await cct().setPoolGroupMemberRemoteTokens({
        ...g3,
        uniformRemoteTokens: [{ tokenAddress: Wt, remoteToken: { token: word(u5), decimals: 18 } }],
        wallet: wallet(owner),
      })
      const set = await cct()
        .generateUnsignedSetPoolGroupMemberRemoteTokens({
          ...g3,
          uniformRemoteTokens: [
            { tokenAddress: Wt, remoteToken: { token: word(u6), decimals: 18 } },
          ],
          payer: tw.publicKey.toBase58(),
        })
        .then(
          () => 'built',
          (e: unknown) => errText(e),
        )
      await cct().setPoolGroupMemberRemoteTokens({
        ...g3,
        uniformRemoteTokens: [{ tokenAddress: Wt, remoteToken: null }],
        wallet: wallet(tw),
      })
      evidence('3b', { ownerSets: set.slice(0, 240), afterDrop: !!(await uniformOf(Wt)) })
      assert.match(set, /CCTParamsInvalidError/)
      assert.equal(await uniformOf(Wt), undefined)
    })

    it('scenario 3 (c, d): a set entry with the uniform token and decimals keeps the uniform (M14); a whole-list set keeps it', async () => {
      // c: an update (U2 is large) setting a chain to u2/18
      const c = await cct().generateUnsignedSetPoolGroupMemberRemoteTokens({
        ...g3,
        upsert: [
          {
            tokenAddress: U2,
            remoteTokens: [{ remoteChainSelectors: [N[180]!], token: u2, decimals: 18 }],
          },
        ],
        payer: owner.publicKey.toBase58(),
      })
      const cNames = c.transactions.flatMap((t) => namesOf(local, t))
      cu.push(...(await landRecorded(local, '3c', c.transactions, [owner])))
      const uc = await uniformOf(U2)
      evidence('3c', { ixs: cNames, uniform: uc?.token.toString('hex') })
      assert.ok(cNames.includes('updateMemberRemoteTokens'))
      assert.equal(uc?.token.toString('hex'), word(u2).slice(2))
      assert.equal((await listed(U2)).get(String(N[180]!)), word(u2).slice(2))
      // d: a small member with a uniform, changed by a whole-list set
      const S = await newPoolToken(local, owner, 9)
      await cct().joinPoolGroup({
        ...g3,
        poolGroupMembers: [
          {
            tokenAddress: S,
            remoteTokens: [
              { remoteChainSelectors: N.slice(0, 2), token: tok('c5', 0), decimals: 18 },
            ],
          },
        ],
        wallet: wallet(owner),
      })
      await cct().setPoolGroupMemberRemoteTokens({
        ...g3,
        uniformRemoteTokens: [{ tokenAddress: S, remoteToken: { token: word(u7), decimals: 18 } }],
        wallet: wallet(owner),
      })
      const d = await cct().generateUnsignedSetPoolGroupMemberRemoteTokens({
        ...g3,
        upsert: [
          {
            tokenAddress: S,
            remoteTokens: [{ remoteChainSelectors: [N[5]!], token: tok('c5', 1), decimals: 18 }],
          },
        ],
        payer: owner.publicKey.toBase58(),
      })
      const dNames = d.transactions.flatMap((t) => namesOf(local, t))
      await landRecorded(local, '3d', d.transactions, [owner])
      evidence('3d', { ixs: dNames, uniform: (await uniformOf(S))?.token.toString('hex') })
      assert.deepEqual(dNames, ['setMemberRemoteTokens'])
      assert.equal((await uniformOf(S))?.token.toString('hex'), word(u7).slice(2))
    })

    it('scenario 3 (e): with closeDroppedLanes and a CONNECTION signer, adding an unrelated chain plans no close of a uniform-served lane on an unlisted chain', async () => {
      const r = await cct().generateUnsignedSetPoolGroupMemberRemoteTokens({
        ...g3,
        upsert: [
          {
            tokenAddress: U2,
            remoteTokens: [{ remoteChainSelectors: [N[190]!], token: tok('c6', 0), decimals: 18 }],
          },
        ],
        closeDroppedLanes: true,
        payer: squads.vault.toBase58(),
      })
      const names = r.transactions.flatMap((t) => namesOf(local, t))
      evidence('3e', { staleLanes: r.staleLanes, lanesToClose: r.lanesToClose, ixs: names })
      assert.deepEqual(r.staleLanes, [])
      assert.deepEqual(r.lanesToClose, [])
      assert.ok(!names.includes('closeGroupLanes'))
    })

    it('scenario 3 (g): at the cap, a new uniform plus 40 removals it will serve: the Set lands in or before the first chunk carrying a removal; no served lane closable in between', async () => {
      U = await newPoolToken(local, owner, 9)
      await cct().joinPoolGroup({
        ...g3,
        poolGroupMembers: [{ tokenAddress: U, remoteTokens: [] }],
        wallet: wallet(owner),
      })
      // 256 chains: Y0..Y39 (lanes) and 216 unlisted-by-the-group chains, one token; uniform u1
      const fill = await cct().generateUnsignedSetPoolGroupMemberRemoteTokens({
        ...g3,
        upsert: [
          {
            tokenAddress: U,
            remoteTokens: [
              {
                remoteChainSelectors: [...Y.slice(0, 40), ...N.slice(0, 216)],
                token: tok('c7', 0),
                decimals: 18,
              },
            ],
          },
        ],
        uniformRemoteTokens: [{ tokenAddress: U, remoteToken: { token: word(u3), decimals: 18 } }],
        payer: owner.publicKey.toBase58(),
      })
      cu.push(...(await landRecorded(local, '3g fill', fill.transactions, [owner])))
      assert.equal((await listed(U)).size, 256)
      for (const s of Y.slice(0, 40)) {
        await cct().setPoolGroupChainLanes({
          ...g3,
          remoteChainSelector: s,
          laneMode: 'all-members',
          drivenLanesPaused: true,
          wallet: wallet(owner),
        })
        await cct().materializePoolGroupLanes({
          ...g3,
          remoteChainSelector: s,
          tokenAddresses: [U],
          wallet: wallet(owner),
        })
      }
      // the write: a new uniform, 40 removals the uniform then serves, 30 chains repointed
      const plan = await cct().generateUnsignedSetPoolGroupMemberRemoteTokens({
        ...g3,
        upsert: [
          {
            tokenAddress: U,
            remoteTokens: N.slice(0, 30).map((s, i) => ({
              remoteChainSelectors: [s],
              token: tok('c8', i),
              decimals: 18,
            })),
          },
        ],
        removeChains: Y.slice(0, 40).map((s) => lane(U, s)),
        uniformRemoteTokens: [{ tokenAddress: U, remoteToken: { token: word(u4), decimals: 18 } }],
        payer: owner.publicKey.toBase58(),
      })
      const shape = plan.transactions
        .map((t) =>
          updatesOf(local, t).map((u) => ({
            uniform: u.uniform.kind,
            removes: u.remove.length,
            sets: u.set.length,
          })),
        )
        .flat()
      evidence('3g plan', { txs: plan.transactions.length, shape, staleLanes: plan.staleLanes })
      const setAt = shape.findIndex((x) => x.uniform === 'set')
      const removeAt = shape.findIndex((x) => x.removes > 0)
      assert.ok(
        setAt >= 0 && removeAt >= 0 && setAt <= removeAt,
        'the Set in or before the first removal',
      )
      assert.deepEqual(
        plan.staleLanes,
        [],
        'the uniform serves the removed chains: no lane dropped',
      )
      cu.push(
        ...(await landRecorded(local, '3g', plan.transactions, [owner], async () => {
          const l = await listed(U)
          const uni = await uniformOf(U)
          for (const s of await lanesOf(U))
            assert.ok(l.has(String(s)) || !!uni, `lane ${s} served between chunks`)
        })),
      )
      const end = await listed(U)
      assert.ok(Y.slice(0, 40).every((s) => !end.has(String(s))))
      assert.equal((await uniformOf(U))?.token.toString('hex'), word(u4).slice(2))
      assert.equal((await lanesOf(U)).length, 40)
    })

    // --------------------------------------------------------------- scenario 7 (G3, shared uniform)

    it("scenario 7: a second member listing the first member's uniform token on a chain the first does not list is refused client-side; the program itself, sent unchecked", async () => {
      V = await newPoolToken(local, owner, 9)
      await cct().joinPoolGroup({
        ...g3,
        poolGroupMembers: [{ tokenAddress: V, remoteTokens: [] }],
        wallet: wallet(owner),
      })
      // U's uniform is u4; U does not list Y41
      const sdk = await cct()
        .generateUnsignedSetPoolGroupMemberRemoteTokens({
          ...g3,
          upsert: [
            {
              tokenAddress: V,
              remoteTokens: [{ remoteChainSelectors: [Y[41]!], token: u4, decimals: 18 }],
            },
          ],
          payer: owner.publicKey.toBase58(),
        })
        .then(
          () => 'built',
          (e: unknown) => errText(e),
        )
      const client = createPoolGroupProgram(local.chain, local.pool, owner.publicKey)
      const ix = await updateMemberRemoteTokensInstruction(
        client,
        { program: local.pool, group: new PublicKey(g3.poolGroupAddress) },
        owner.publicKey,
        {
          mint: new PublicKey(V),
          state: deriveTokenPoolConfigPda(local.pool, new PublicKey(V)),
          rentReceiver: new PublicKey((await member(V)).rentReceiver),
        },
        {
          remove: [],
          set: [{ chains: [Y[41]!], token: Buffer.from(word(u4).slice(2), 'hex'), decimals: 18 }],
          uniform: { kind: 'keep' },
        },
      )
      const raw = await sendRaw(local.connection, [ix], [owner])
      evidence('7', { sdk: sdk.slice(0, 260), program: raw.ok ? 'landed' : raw.error })
      assert.match(sdk, /REMOTE_TOKEN_SHARED|shared|another member/i)
    })

    // ------------------------------------------------------------------ scenario 5 (G3, provider)

    it('scenario 5: a provider-served lane on an unlisted chain survives a write with closeDroppedLanes', async () => {
      const rulesId = Keypair.generate().publicKey
      const { localInitRulesIx } = await import('./__tests__/local-2i-engine.ts')
      const init = await sendRaw(
        local.connection,
        [
          localInitRulesIx(owner.publicKey, rulesId, {
            poolProgram: local.pool,
            group: new PublicKey(g3.poolGroupAddress),
          }),
        ],
        [owner],
      )
      assert.ok(init.ok, init.ok ? '' : init.error)
      const rules = localRulesAddress(rulesId)
      const answer = Buffer.concat([
        Buffer.from([1]),
        Buffer.from([32, 0, 0, 0]),
        Buffer.from(word(tok('c9', 0)).slice(2), 'hex'),
        Buffer.from([1, 18]),
      ])
      const ext = await sendRaw(
        local.connection,
        [localSetExtIx(owner.publicKey, rules, { remoteTokenAnswer: answer })],
        [owner],
      )
      assert.ok(ext.ok, ext.ok ? '' : ext.error)
      await cct().setPoolGroupProviders({
        ...g3,
        remoteTokenSource: {
          kind: 'provider',
          program: LOCAL_ENGINE.toBase58(),
          staticAccounts: [rules.toBase58()],
        },
        wallet: wallet(owner),
      })
      const P = await newPoolToken(local, owner, 9)
      await cct().joinPoolGroup({
        ...g3,
        poolGroupMembers: [
          {
            tokenAddress: P,
            remoteTokens: [
              { remoteChainSelectors: N.slice(0, 2), token: tok('ca', 0), decimals: 18 },
            ],
          },
        ],
        wallet: wallet(owner),
      })
      // Y41's lane from the provider (P does not list Y41)
      await cct().setPoolGroupChainLanes({
        ...g3,
        remoteChainSelector: Y[41]!,
        laneMode: 'all-members',
        drivenLanesPaused: true,
        wallet: wallet(owner),
      })
      await cct().materializePoolGroupLanes({
        ...g3,
        remoteChainSelector: Y[41]!,
        tokenAddresses: [P],
        wallet: wallet(owner),
      })
      assert.deepEqual((await lanesOf(P)).map(String), [String(Y[41]!)])
      const r = await cct().setPoolGroupMemberRemoteTokens({
        ...g3,
        upsert: [
          {
            tokenAddress: P,
            remoteTokens: [{ remoteChainSelectors: [N[50]!], token: tok('cb', 0), decimals: 18 }],
          },
        ],
        closeDroppedLanes: true,
        wallet: wallet(owner),
      })
      evidence('5', {
        staleLanes: r.staleLanes,
        lanesToClose: r.lanesToClose,
        lanes: (await lanesOf(P)).map(String),
        remoteToken: await remoteTokenOf(P, Y[41]!),
      })
      assert.deepEqual(r.staleLanes, [])
      assert.deepEqual((await lanesOf(P)).map(String), [String(Y[41]!)])
    })
  },
)
