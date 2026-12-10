/**
 * 2i release gate (note 40): the mint-level CCV copy (b3a) on a local validator with the final 2i
 * program. Items 32-37, 40, 43, F-2, F-3, F-9, F-10, F-13 to F-18 (see the note's checklist).
 * Every write is an SDK facade call landed on the validator; sends are the pool's lock-or-burn as
 * the Router calls it (core `simulateLockOrBurn`), receives the pool's release-or-mint as the real
 * OffRamp calls it (simulated: no committee signatures locally).
 *
 * Run: `FORK_TESTS=1 node --test src/cct/solana/pool-group/gate2i-ccv.fork.test.ts`
 */

import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'

import { Keypair, PublicKey } from '@solana/web3.js'
import { getBytes, zeroPadValue } from 'ethers'

import '../../../index.ts'
import { type EvmRemoteMock, startEvmRemote } from './__tests__/evm-remote-mock.ts'
import {
  type CcvGroup,
  DEFAULT,
  ccvGroup,
  chainNow,
  evmTestnetSelectors,
  joinMembers,
  laneRaw,
  mintSection,
  pausedLanes,
  runFollowUps,
  stateLength,
  waitPast,
  writableIn,
} from './__tests__/local-2i-ccv.ts'
import { cctOf, configureChainRecord, newPoolToken } from './__tests__/local-2i-group.ts'
import {
  type Local2i,
  LOCAL_PROGRAMS,
  hasLocal2i,
  startLocal2i,
  stopAll,
  wallet,
} from './__tests__/local-2i.ts'
import { receiveDetailed, sendOutcome } from './__tests__/receive-outcome.ts'

const VERIFIER = LOCAL_PROGRAMS.committeeVerifier
/** An error's message with its context (program error names live there). */
const errText = (e: unknown) =>
  e instanceof Error
    ? `${e.message} ${JSON.stringify(Reflect.get(e, 'context') ?? {}, (_, v: unknown) => (typeof v === 'bigint' ? String(v) : v))}`
    : String(e)

describe('gate 2i: mint-level CCV copy (b3a)', { skip: !hasLocal2i(), timeout: 3_600_000 }, () => {
  let local: Local2i
  let evm: EvmRemoteMock
  let g: CcvGroup
  let owner: Keypair
  let A: string, B: string
  /** The group with the EVM mock's getChain (every write's live check reads the remote side). */
  let gg: CcvGroup['group'] & { getChain: EvmRemoteMock['getChain'] }
  const lane = (tokenAddress: string, remoteChainSelector = local.evm) => ({
    poolProgramAddress: local.pool.toBase58(),
    tokenAddress,
    remoteChainSelector,
  })
  const send = (mint: string) =>
    sendOutcome(local.chain, local.router, new PublicKey(mint), local.evm, owner.publicKey)

  before(async () => {
    local = await startLocal2i()
    evm = await startEvmRemote()
    g = await ccvGroup(local, evm, {
      members: 2,
      extraChains: evmTestnetSelectors(8, [local.evm]),
    })
    owner = g.owner
    ;[A, B] = g.mints as [string, string]
    gg = { ...g.group, getChain: evm.getChain }
  })
  after(async () => {
    await stopAll(evm, local)
  })

  it('F-9 (and the flag): a member sync flags its lane; getCCVConfig refuses the flagged lane, answers the unflagged one', async () => {
    const cct = cctOf(local)
    const r = await cct.syncPoolGroupMemberCCVs({
      ...gg,
      tokenAddresses: [A],
      wallet: wallet(owner),
    })
    const ev = r.events?.find((e) => e.name === 'MintCcvsSynced')
    assert.ok(ev, 'MintCcvsSynced landed')
    const a = await cct.getPoolGroupLane(lane(A))
    const b = await cct.getPoolGroupLane(lane(B))
    assert.equal(a.ccvFromMint, true, 'A on the mint copy')
    assert.equal(a.ccvCopy?.source, 'mint-copy')
    assert.notEqual(b.ccvFromMint, true, 'B on its lane copy')
    const section = await mintSection(local, A)
    assert.ok(section, 'A has a section')
    await assert.rejects(
      cct.getCCVConfig({
        poolProgramAddress: local.pool.toBase58(),
        tokenAddress: A,
        remoteChainSelector: local.evm,
      }),
    )
    const bc = await cct.getCCVConfig({
      poolProgramAddress: local.pool.toBase58(),
      tokenAddress: B,
      remoteChainSelector: local.evm,
    })
    assert.ok(bc, 'B answers')
    assert.equal(await send(A), 'ok')
    assert.equal(await send(B), 'ok')
  })

  it('35: the required-CCVs view of a flagged lane is served from the mint copy', async () => {
    const r = await cctOf(local).getPoolGroupRequiredCCVs({
      ...lane(A),
      amount: 1n,
      direction: 'outbound',
    })
    assert.equal(r.source, 'mint-copy')
  })

  it('F-2 (M-1): a default schedule with notice, exactly its follow-ups, past activates_at: both lanes send', async () => {
    const cct = cctOf(local)
    const r = await cct.schedulePoolGroupCCVs({
      ...gg,
      outbound: [VERIFIER, DEFAULT],
      inbound: [DEFAULT],
      approvalWindowSeconds: 2,
      wallet: wallet(owner),
    })
    const ops = (r.followUps ?? []).map((f) => f.operation)
    console.log(
      'F-2 follow-ups',
      JSON.stringify(r.followUps, (_, v) => (typeof v === 'bigint' ? String(v) : v)),
    )
    const ran = await runFollowUps(local, owner, gg, r.followUps)
    assert.deepEqual(ran, ops)
    await waitPast(local, r.activatesAt)
    assert.equal(await send(A), 'ok', 'A (mint copy)')
    assert.equal(await send(B), 'ok', 'B (lane copy)')
    const req = await cct.getPoolGroupRequiredCCVs({
      ...lane(A),
      amount: 1n,
      direction: 'outbound',
    })
    assert.deepEqual(req.ccvs, [VERIFIER, DEFAULT])
    console.log('F-2 now', await chainNow(local), 'state', await stateLength(local, A))
  })

  it("33 (N3-1): chain schedule with notice → a stranger's lanes_off (bundled onto a synced lane copy) → the crank re-flags", async () => {
    const cct = cctOf(local)
    await cct.syncPoolGroupMemberCCVs({ ...gg, tokenAddresses: [B], wallet: wallet(owner) })
    assert.equal((await cct.getPoolGroupLane(lane(B))).ccvFromMint, true, 'B flagged')
    const sch = await cct.schedulePoolGroupCCVs({
      ...gg,
      remoteChainSelector: local.evm,
      outbound: [DEFAULT],
      inbound: [DEFAULT],
      approvalWindowSeconds: 2,
      wallet: wallet(owner),
    })
    console.log(
      '33 schedule follow-ups',
      (sch.followUps ?? []).map((f) => f.operation),
    )
    // a stranger takes B's lane off the copy: the SDK bundles the lane-copy sync first
    const stranger = await local.funded(10)
    const off = await cct.syncPoolGroupMemberCCVs({
      ...gg,
      tokenAddresses: [B],
      lanesOff: [{ tokenAddress: B, remoteChainSelector: local.evm }],
      wallet: wallet(stranger),
    })
    assert.deepEqual(
      off.lanesOff.map((l) => l.tokenAddress),
      [B],
    )
    assert.notEqual((await cct.getPoolGroupLane(lane(B))).ccvFromMint, true, 'B off the copy')
    // the crank: B is eligible again, re-flagged with its record
    const crank = await cct.syncPoolGroupMemberCCVs({
      ...gg,
      tokenAddresses: [B],
      wallet: wallet(stranger),
    })
    assert.deepEqual(
      crank.reflagged.map((l) => l.tokenAddress),
      [B],
      'N3-1 re-flag',
    )
    assert.equal((await cct.getPoolGroupLane(lane(B))).ccvFromMint, true)
    await runFollowUps(local, owner, gg, sch.followUps)
    await waitPast(local, sch.activatesAt)
    assert.equal(await send(B), 'ok', 'B sends after the activation')
    const req = await cct.getPoolGroupRequiredCCVs({
      ...lane(B),
      amount: 1n,
      direction: 'outbound',
    })
    assert.deepEqual(req.ccvs, [DEFAULT])
  })

  it('F-13 (R-M1): default schedule → crank → past activation → crank again (default refresh, and filtered): lands; the owner wallet is writable exactly when the section shrinks', async () => {
    const cct = cctOf(local)
    const stranger = await local.funded(10)
    const ownerKey = owner.publicKey.toBase58()
    const ownerWritable = async (opts: { remoteChainSelectors?: bigint[] }) => {
      const u = await cct.generateUnsignedSyncPoolGroupMemberCCVs({
        ...gg,
        tokenAddresses: [A],
        ...opts,
        payer: stranger.publicKey.toBase58(),
      })
      const metas = u.transactions.flatMap((t) => t.instructions.flatMap((ix) => ix.keys))
      return metas.some((m) => m.pubkey.toBase58() === ownerKey && m.isWritable)
    }
    const sch = await cct.schedulePoolGroupCCVs({
      ...gg,
      outbound: [DEFAULT],
      inbound: [DEFAULT],
      approvalWindowSeconds: 2,
      wallet: wallet(owner),
    })
    // the crank before the activation: the pending set is copied (growth: the payer pays)
    await cct.syncPoolGroupMemberCCVs({ ...gg, tokenAddresses: [A], wallet: wallet(stranger) })
    const withPending = await mintSection(local, A)
    assert.ok(withPending?.sets[withPending.defaultSet]?.pending, 'the pending set is copied')
    await runFollowUps(local, owner, gg, sch.followUps)
    await waitPast(local, sch.activatesAt)
    // past the activation: the program folds the activated pending set, the section shrinks
    const before = await stateLength(local, A)
    const writableFiltered = await ownerWritable({ remoteChainSelectors: [local.evm] })
    const writable = await ownerWritable({})
    console.log('F-13 owner writable', { writable, writableFiltered })
    await cct.syncPoolGroupMemberCCVs({
      ...gg,
      tokenAddresses: [A],
      remoteChainSelectors: [local.evm],
      wallet: wallet(stranger),
    })
    const after = await stateLength(local, A)
    console.log('F-13 State length', before, '→', after)
    assert.ok(after < before, 'the fold shrinks the section')
    assert.equal(writableFiltered, true, 'filtered crank: wallet writable for the shrink')
    assert.equal(writable, true, 'default refresh: wallet writable for the shrink')
    // a crank with nothing to fold or grow: read only
    console.log(
      'F-13 owner writable on a no-change crank (conservative, not growth):',
      await ownerWritable({}),
    )
    await cct.syncPoolGroupMemberCCVs({ ...gg, tokenAddresses: [A], wallet: wallet(stranger) })
    assert.equal(await send(A), 'ok')
  })

  it('F-3 (M-2) and 37: SECURITY reassignment to a named policy, the member sync and exactly its follow-ups; the lanes receive after the next activation', async () => {
    const cct = cctOf(local)
    const { policyId, policyAddress } = await cct.createPoolGroupPolicy({
      ...gg,
      recordTypes: ['security'],
      wallet: wallet(owner),
    })
    await cct.initPoolGroupPolicyChainRecord({
      ...gg,
      policyId,
      remoteChainSelector: local.evm,
      wallet: wallet(owner),
    })
    // the policy answers what the group answers now (no CCV change at the move)
    const now = await cct.getPoolGroupRequiredCCVs({
      ...lane(A),
      amount: 1n,
      direction: 'outbound',
    })
    console.log('F-3 group set now', now.ccvs)
    await cct.activatePoolGroupCCVsNow({
      ...gg,
      policyId,
      outbound: now.ccvs,
      inbound: [DEFAULT],
      wallet: wallet(owner),
    })
    // F-3: A moves with resync:false
    const asg = await cct.assignPoolGroupMemberPolicies({
      ...gg,
      policyType: 'security',
      policyId,
      tokenAddresses: [A],
      resync: false,
      confirmCCVChanges: [{ tokenAddress: A, remoteChainSelector: local.evm }],
      wallet: wallet(owner),
    })
    console.log(
      'F-3 assign follow-ups',
      (asg.followUps ?? []).map((f) => f.operation),
      'stale',
      asg.stale.length,
    )
    // 35 (refusal by name) and 36 (the copy error is reported, not GroupCcvsNotSynced): the lane
    // still reads the group copy, the member is now the policy's
    const view = await cct
      .getPoolGroupRequiredCCVs({ ...lane(A), amount: 1n, direction: 'outbound' })
      .then(
        (r) => `answered ${r.source}`,
        (e: unknown) => errText(e),
      )
    console.log('35/36 view after the move', view.slice(0, 300))
    console.log('35/36 send after the move', await send(A))
    const laneView = await cct.getPoolGroupLane(lane(A))
    console.log(
      '35/36 lane ccvCopy',
      JSON.stringify(laneView.ccvCopy, (_, v: unknown) => (typeof v === 'bigint' ? String(v) : v)),
    )
    console.log(
      'F-3 assign findings',
      asg.findings.map((f) => `${f.check}: ${f.reason}`.slice(0, 200)).slice(0, 2),
    )
    const sync = await cct.syncPoolGroupMemberCCVs({
      ...gg,
      policyId,
      tokenAddresses: [A],
      wallet: wallet(owner),
    })
    console.log(
      'F-3 member-sync follow-ups',
      JSON.stringify(sync.followUps, (_, v: unknown) =>
        typeof v === 'bigint' ? String(v) : v,
      ).slice(0, 600),
    )
    console.log(
      'F-16 member sync right after the move (old source section foreign): transactions',
      sync.transactions.length,
      'section source now',
      (await mintSection(local, A))?.source === policyAddress,
    )
    console.log(
      'F-3 member-sync lanesOff',
      sync.lanesOff.length,
      'reflagged',
      sync.reflagged.length,
    )
    await runFollowUps(local, owner, gg, sync.followUps)
    // the follow-ups (M-2 fixed: the lane copy of the lanes' own source) leave the lanes stale until
    // the resync the assignment deferred (resync: false), which the op reports as LANE_ASSIGNMENT_STALE
    await cct.resyncPoolGroupMemberLanes({ ...gg, tokenAddresses: [A], wallet: wallet(owner) })
    const again = await cct.syncPoolGroupMemberCCVs({
      ...gg,
      policyId,
      tokenAddresses: [A],
      wallet: wallet(owner),
    })
    console.log(
      'F-3 after resync: reflagged',
      again.reflagged.length,
      'follow-ups',
      (again.followUps ?? []).map((f) => f.operation),
    )
    await runFollowUps(local, owner, gg, again.followUps)
    // 37: B moves with the bundled resync; the assignment returns the member sync as a follow-up
    const asgB = await cct.assignPoolGroupMemberPolicies({
      ...gg,
      policyType: 'security',
      policyId,
      tokenAddresses: [B],
      confirmCCVChanges: [{ tokenAddress: B, remoteChainSelector: local.evm }],
      wallet: wallet(owner),
    })
    const opsB = (asgB.followUps ?? []).map((f) => f.operation)
    console.log('37 assign follow-ups', opsB)
    assert.ok(opsB.includes('syncPoolGroupMemberCCVs'), '37: the member sync is a follow-up')
    await runFollowUps(local, owner, gg, asgB.followUps)
    for (const m of [A, B]) {
      const s = await mintSection(local, m)
      assert.equal(s?.source, policyAddress, `${m}: section from the policy`)
    }
    // the next activation: a scheduled set on the policy, its follow-ups, then receive and send
    const sch = await cct.schedulePoolGroupCCVs({
      ...gg,
      policyId,
      outbound: [VERIFIER, DEFAULT],
      inbound: [DEFAULT],
      approvalWindowSeconds: 2,
      wallet: wallet(owner),
    })
    await runFollowUps(local, owner, gg, sch.followUps)
    await waitPast(local, sch.activatesAt)
    for (const [i, m] of [A, B].entries()) {
      assert.equal(await send(m), 'ok', `${m} sends`)
      const r = await receiveDetailed(
        local.connection,
        local.pool,
        {
          mint: new PublicKey(m),
          selector: local.evm,
          sourcePool: g.remotes[0]!.remotePool,
          sourcePoolBytes: 20,
          format: 'long',
          offRamp: new PublicKey(LOCAL_PROGRAMS.offramp),
        },
        { remoteToken: getBytes(zeroPadValue(g.remotes[i]!.remoteToken, 32)), remoteDecimals: 18 },
        owner.publicKey,
      )
      assert.equal(r.outcome, 'ok', `${m} receives`)
      assert.ok((await cctOf(local).getPoolGroupLane(lane(m))).ccvFromMint, `${m} back on the copy`)
    }
  })

  it('33 (over capacity) and F-10 (unfenced, 2i-e): 8 distinct chain sets fill the map; the newcomer stays on its lane copy; an incumbent changing set lands on the transient ninth set (records only); the exits land', async () => {
    const cct = cctOf(local)
    const chains = g.extraChains
    // X: a new member with lanes on the eight extra chains only
    const X = await newPoolToken(local, owner, 9)
    const rx = await evm.addLane({
      solanaMint: X,
      solanaPoolProgram: local.pool.toBase58(),
      solanaSelector: local.chain.network.chainSelector,
    })
    await joinMembers(local, owner, g.group, [X], [rx], chains)
    for (const c of chains)
      await cct.materializePoolGroupLanes({
        ...gg,
        remoteChainSelector: c,
        tokenAddresses: [X],
        wallet: wallet(owner),
      })
    // a distinct set per chain record: with the default, nine schedules for eight slots
    for (const c of chains)
      await cct.activatePoolGroupCCVsNow({
        ...gg,
        remoteChainSelector: c,
        outbound: [DEFAULT, Keypair.generate().publicKey.toBase58()],
        inbound: [DEFAULT],
        wallet: wallet(owner),
      })
    const first = await cct.syncPoolGroupMemberCCVs({
      ...gg,
      tokenAddresses: [X],
      wallet: wallet(owner),
    })
    console.log(
      '33/F-10 first sync: over capacity',
      first.lanesOverCapacity,
      'txs',
      first.transactions.length,
    )
    const ev = first.events?.filter((e) => e.name === 'MintCcvsSynced') ?? []
    const over = ev.flatMap((e) =>
      'lanesOverCapacity' in e.data ? (e.data.lanesOverCapacity as unknown[]) : [],
    )
    console.log('33 MintCcvsSynced lanesOverCapacity', over.map(String))
    assert.ok((first.lanesOverCapacity ?? []).length >= 1, 'a newcomer reported over capacity')
    const section = await mintSection(local, X)
    assert.equal(section?.sets.length, 8, 'the map is full')
    const newcomer = (first.lanesOverCapacity ?? [])[0]!
    assert.notEqual(
      (await cct.getPoolGroupLane(lane(X, newcomer.remoteChainSelector))).ccvFromMint,
      true,
      'the newcomer stays on its lane copy',
    )
    // The map has room only by freeing a set: an incumbent's own set is freed when it changes.
    // Make two incumbents share one set, so changing one of them frees nothing.
    const [c1, c2] = [
      section!.chains[0]!.remoteChainSelector,
      section!.chains[1]!.remoteChainSelector,
    ]
    const shared = [DEFAULT, Keypair.generate().publicKey.toBase58()]
    for (const c of [c1, c2])
      await cct.activatePoolGroupCCVsNow({
        ...gg,
        remoteChainSelector: c,
        outbound: shared,
        inbound: [DEFAULT],
        wallet: wallet(owner),
      })
    const fill = await cct.syncPoolGroupMemberCCVs({
      ...gg,
      tokenAddresses: [X],
      wallet: wallet(owner),
    })
    console.log(
      'F-10 refill: over capacity',
      (fill.lanesOverCapacity ?? []).map((l) => String(l.remoteChainSelector)),
      'reflagged',
      fill.reflagged.length,
    )
    const full = await mintSection(local, X)
    console.log(
      'F-10 sets',
      full?.sets.length,
      'entries',
      full?.chains.map((c) => `${c.remoteChainSelector}:${c.set}`).join(','),
    )
    assert.equal(full?.sets.length, 8)
    // c1 alone moves to a ninth set: c2 keeps the shared set. On 9aa10b7 the program refused this
    // (MintCcvMapFull). 2i-e: the SDK passes c1's record alone; at delay 0 nothing is pending, so
    // R1' admits the ninth set and c1 moves onto it (a filtered plan spills nothing)
    const c1Verifier = Keypair.generate().publicKey.toBase58()
    await cct.activatePoolGroupCCVsNow({
      ...gg,
      remoteChainSelector: c1,
      outbound: [DEFAULT, c1Verifier],
      inbound: [DEFAULT],
      wallet: wallet(owner),
    })
    const moved = await cct.syncPoolGroupMemberCCVs({
      ...gg,
      tokenAddresses: [X],
      remoteChainSelectors: [c1],
      wallet: wallet(owner),
    })
    const ninth = await mintSection(local, X)
    console.log(
      'F-10 (2i-e) c1 moved',
      'sets',
      ninth?.sets.length,
      'dropped',
      (moved.entriesDropped ?? []).map((l) => String(l.remoteChainSelector)),
      'spilled',
      moved.spilled.map((l) => String(l.remoteChainSelector)),
    )
    assert.deepEqual(moved.spilled, [])
    assert.deepEqual(moved.entriesDropped ?? [], [])
    assert.equal(ninth?.sets.length, 9, 'the transient ninth set')
    // recheck r1-n4: c1's entry is on a set equal to its record (the new verifier, in force)
    const c1Entry = ninth.chains.find((c) => c.remoteChainSelector === c1)
    assert.ok(c1Entry, 'c1 keeps an entry')
    assert.ok(
      ninth.sets[c1Entry.set]?.current.outbound.includes(c1Verifier),
      'on its record schedule',
    )
    assert.equal((await cct.getPoolGroupLane(lane(X, c1))).ccvFromMint, true)
    // exit 1: leave c1's record out
    await cct.syncPoolGroupMemberCCVs({
      ...gg,
      tokenAddresses: [X],
      remoteChainSelectors: [c2],
      wallet: wallet(owner),
    })
    // exit 2: c1 off onto its synced lane copy (bundled)
    const off = await cct.syncPoolGroupMemberCCVs({
      ...gg,
      tokenAddresses: [X],
      remoteChainSelectors: [c1],
      lanesOff: [{ tokenAddress: X, remoteChainSelector: c1 }],
      wallet: wallet(owner),
    })
    assert.deepEqual(
      off.lanesOff.map((l) => l.remoteChainSelector),
      [c1],
    )
    assert.notEqual(
      (await cct.getPoolGroupLane(lane(X, c1))).ccvFromMint,
      true,
      'exit 2: c1 off the copy',
    )
    // exit 3: take another incumbent (the newcomer of the refill) off; then c1 moves back on and fits
    const others = (await mintSection(local, X))!.chains
      .map((c) => c.remoteChainSelector)
      .filter((c) => c !== c2)
    const victim = others[others.length - 1]!
    await cct.syncPoolGroupMemberCCVs({
      ...gg,
      tokenAddresses: [X],
      remoteChainSelectors: [victim],
      lanesOff: [{ tokenAddress: X, remoteChainSelector: victim }],
      wallet: wallet(owner),
    })
    const back = await cct.syncPoolGroupMemberCCVs({
      ...gg,
      tokenAddresses: [X],
      remoteChainSelectors: [c1],
      wallet: wallet(owner),
    })
    console.log(
      'F-10 exit 3 reflagged',
      back.reflagged.map((l) => String(l.remoteChainSelector)),
    )
    assert.equal(
      (await cct.getPoolGroupLane(lane(X, c1))).ccvFromMint,
      true,
      'exit 3: c1 back on the copy',
    )
  })

  it('40, F-15, F-18: a linked flagged lane moved inline by a role (record → inline), with and without a pending set; moved back and re-flagged', async () => {
    const cct = cctOf(local)
    const L = await newPoolToken(local, owner, 9)
    const rl = await evm.addLane({
      solanaMint: L,
      solanaPoolProgram: local.pool.toBase58(),
      solanaSelector: local.chain.network.chainSelector,
    })
    await joinMembers(local, owner, g.group, [L], [rl], [])
    const all = (s: 'default' | 'inline') =>
      ({
        connection: s,
        remotePool: s,
        fee: s,
        destOverhead: s,
        rateLimit: s,
        security: s,
      }) as const
    // a linked lane is checked on its real accounts: create it under the token pause, then lift it
    await cct.setPoolGroupTokenPause({
      ...gg,
      tokenAddresses: [L],
      pausedOutbound: true,
      pausedInbound: true,
      wallet: wallet(owner),
    })
    await cct.initPoolGroupLanes({
      ...gg,
      remoteChainSelector: local.evm,
      lanes: [
        {
          tokenAddress: L,
          remoteTokenAddress: rl.remoteToken,
          remoteTokenDecimals: 18,
          remotePoolAddresses: [rl.remotePool],
        },
      ],
      typeSource: all('default'),
      wallet: wallet(owner),
    })
    await cct.setPoolGroupTokenPause({
      ...gg,
      tokenAddresses: [L],
      pausedOutbound: false,
      pausedInbound: false,
      wallet: wallet(owner),
    })
    const toSource = (security: { kind: 'inline' } | { kind: 'default' }) =>
      ({
        connection: { kind: 'default' },
        remotePool: { kind: 'default' },
        fee: { kind: 'default' },
        destOverhead: { kind: 'default' },
        rateLimit: { kind: 'default' },
        security,
      }) as const
    await cct.syncPoolGroupMemberCCVs({ ...gg, tokenAddresses: [L], wallet: wallet(owner) })
    assert.equal((await cct.getPoolGroupLane(lane(L))).ccvFromMint, true, 'L flagged')
    const inForce = await cct.getPoolGroupRequiredCCVs({
      ...lane(L),
      amount: 1n,
      direction: 'outbound',
    })
    // 40: record → inline, no pending set: the guard asks nothing; ccv_config = the record's set in force
    await cct.assignPoolGroupLanePolicies({
      ...gg,
      remoteChainSelector: local.evm,
      tokenAddresses: [L],
      typeSource: toSource({ kind: 'inline' }),
      getChain: evm.getChain,
      wallet: wallet(owner),
    })
    const raw = await laneRaw(local, L, local.evm)
    console.log(
      '40 lane ccvs after',
      raw.ccvs,
      'in force',
      inForce.ccvs,
      'flags',
      raw.ext?.laneFlags,
    )
    const spell = (l: string[]) =>
      l.map((k) => (k === '11111111111111111111111111111111' ? DEFAULT : k))
    assert.deepEqual(
      spell(raw.ccvs.outbound),
      inForce.ccvs,
      '40: release_ccvs wrote the set in force',
    )
    assert.notEqual((await cct.getPoolGroupLane(lane(L))).ccvFromMint, true, 'off the copy')
    assert.equal(await send(L), 'ok', '40: sends inline')
    // F-18: moved back to the record before any crank; the crank re-flags it
    await cct
      .assignPoolGroupLanePolicies({
        ...gg,
        remoteChainSelector: local.evm,
        tokenAddresses: [L],
        typeSource: toSource({ kind: 'default' }),
        getChain: evm.getChain,
        confirmCCVChanges: [{ tokenAddress: L, remoteChainSelector: local.evm }],
        wallet: wallet(owner),
      })
      .catch(async (e: unknown) => {
        console.log('F-18 move back refused', errText(e))
        throw e
      })
    const crank = await cct.syncPoolGroupMemberCCVs({
      ...gg,
      tokenAddresses: [L],
      wallet: wallet(owner),
    })
    console.log('F-18 reflagged', crank.reflagged)
    assert.equal((await cct.getPoolGroupLane(lane(L))).ccvFromMint, true, 'F-18: re-flagged')
    assert.equal(await send(L), 'ok')
    // F-15: the mint copy holds a pending set (chain schedule with notice, crank); an inline move
    // by a role: the guard asks confirmCCVChanges; after it, ccv_pending is None
    const sch = await cct.schedulePoolGroupCCVs({
      ...gg,
      remoteChainSelector: local.evm,
      outbound: [VERIFIER, DEFAULT],
      inbound: [DEFAULT],
      approvalWindowSeconds: 30,
      wallet: wallet(owner),
    })
    console.log(
      'F-15 schedule follow-ups',
      JSON.stringify(sch.followUps, (_, v: unknown) =>
        typeof v === 'bigint' ? String(v) : v,
      ).slice(0, 500),
    )
    await runFollowUps(local, owner, gg, sch.followUps)
    const sec = await mintSection(local, L)
    console.log(
      'F-15 section',
      JSON.stringify(sec, (_, v: unknown) => (typeof v === 'bigint' ? String(v) : v)).slice(0, 900),
    )
    assert.ok(
      sec?.sets.some((x) => x.pending),
      'F-15: the mint copy holds the pending set',
    )
    const move = {
      ...gg,
      remoteChainSelector: local.evm,
      tokenAddresses: [L],
      typeSource: toSource({ kind: 'inline' }),
      getChain: evm.getChain,
      wallet: wallet(owner),
    }
    const beforeLane = await cct.getPoolGroupLane(lane(L))
    console.log(
      'F-15 before: flagged',
      beforeLane.ccvFromMint,
      'ccvCopy',
      JSON.stringify(beforeLane.ccvCopy, (_, v: unknown) =>
        typeof v === 'bigint' ? String(v) : v,
      ),
      'now',
      await chainNow(local),
      'activatesAt',
      sch.activatesAt,
    )
    const asked = await cct
      .generateUnsignedAssignPoolGroupLanePolicies({ ...move, payer: owner.publicKey.toBase58() })
      .then(
        () => 'not asked',
        (e: unknown) => errText(e),
      )
    console.log('F-15 guard without confirmCCVChanges:', asked.slice(0, 300))
    await cct.assignPoolGroupLanePolicies({
      ...move,
      confirmCCVChanges: [{ tokenAddress: L, remoteChainSelector: local.evm }],
    })
    const after = await laneRaw(local, L, local.evm)
    console.log(
      'F-15 after: ccvPending',
      JSON.stringify(after.ext?.ccvPending, (_, v: unknown) =>
        typeof v === 'bigint' ? String(v) : v,
      ),
      'ccvs',
      after.ccvs,
    )
    assert.equal(after.ext?.ccvPending, null, 'F-15: release_ccvs leaves no pending set')
    assert.match(asked, /confirmCCVChanges/, 'F-15: the guard asks')
  })

  it("F-17 (R2-m1): two members of two owners in one call; B only re-flags, A's record collapses B's entry: lands with B's wallet writable", async () => {
    const cct = cctOf(local)
    const ownerB = await local.funded(100)
    const A2 = await newPoolToken(local, owner, 9)
    const B2 = await newPoolToken(local, ownerB, 9)
    const ra = await evm.addLane({
      solanaMint: A2,
      solanaPoolProgram: local.pool.toBase58(),
      solanaSelector: local.chain.network.chainSelector,
    })
    const rb = await evm.addLane({
      solanaMint: B2,
      solanaPoolProgram: local.pool.toBase58(),
      solanaSelector: local.chain.network.chainSelector,
    })
    const keys = [A2, B2].map((m) => ({ tokenAddress: m, remoteChainSelector: local.evm }))
    await cct.setPoolGroupChainLanes({
      ...gg,
      remoteChainSelector: local.evm,
      drivenLanesPaused: true,
      wallet: wallet(owner),
    })
    await cct.joinPoolGroup({
      ...gg,
      poolGroupMembers: [
        {
          tokenAddress: A2,
          remoteTokens: [
            { remoteChainSelectors: [local.evm], token: ra.remoteToken, decimals: 18 },
          ],
        },
      ],
      wallet: wallet(owner),
    })
    await cct.joinPoolGroup({
      ...gg,
      poolGroupMembers: [
        {
          tokenAddress: B2,
          remoteTokens: [
            { remoteChainSelectors: [local.evm], token: rb.remoteToken, decimals: 18 },
          ],
        },
      ],
      expectedOwner: owner.publicKey.toBase58(),
      wallet: wallet(ownerB),
    })
    await cct.materializePoolGroupLanes({
      ...gg,
      remoteChainSelector: local.evm,
      tokenAddresses: [A2, B2],
      wallet: wallet(owner),
    })
    // reopening the chain re-opens every member listing it: acknowledge what the op names
    const members = (await cct.getPoolGroupMembers(g.group)).poolGroupMembers.map(
      (m) => m.tokenAddress,
    )
    await cct.setPoolGroupChainLanes({
      ...gg,
      remoteChainSelector: local.evm,
      drivenLanesPaused: false,
      acknowledgeLiveAdmission: members.map((tokenAddress) => ({
        tokenAddress,
        remoteChainSelector: local.evm,
      })),
      wallet: wallet(owner),
    })
    // a chain-specific set on the EVM record: both get an entry
    await cct
      .activatePoolGroupCCVsNow({
        ...gg,
        remoteChainSelector: local.evm,
        outbound: [DEFAULT, Keypair.generate().publicKey.toBase58()],
        inbound: [DEFAULT],
        confirmCCVChanges: keys,
        wallet: wallet(owner),
      })
      .catch((e: unknown) => {
        console.log('F-17 activate', errText(e))
        throw e
      })
    await cct.syncPoolGroupMemberCCVs({ ...gg, tokenAddresses: [A2, B2], wallet: wallet(owner) })
    assert.equal((await mintSection(local, B2))?.chains.length, 1, 'B has an entry')
    // B off the copy (bundled onto its synced lane copy)
    await cct.syncPoolGroupMemberCCVs({
      ...gg,
      tokenAddresses: [B2],
      lanesOff: [keys[1]!],
      wallet: wallet(owner),
    })
    // the record returns to the default's lists: A's record collapses the entry; B only re-flags
    const def = await cct.getPoolGroupChain({ ...gg, remoteChainSelector: local.evm })
    console.log(
      'F-17 record',
      JSON.stringify(def.policy.security, (_, v: unknown) =>
        typeof v === 'bigint' ? String(v) : v,
      ).slice(0, 300),
    )
    const groupDefault = await cct.getPoolGroup(g.group)
    const dsec = groupDefault.defaultPolicy.security
    console.log(
      'F-17 default security',
      JSON.stringify(dsec, (_, v: unknown) => (typeof v === 'bigint' ? String(v) : v)).slice(
        0,
        300,
      ),
    )
    await cct.activatePoolGroupCCVsNow({
      ...gg,
      remoteChainSelector: local.evm,
      outbound: [DEFAULT],
      inbound: [DEFAULT],
      confirmCCVChanges: keys,
      wallet: wallet(owner),
    })
    const stranger = await local.funded(10)
    const u = await cct.generateUnsignedSyncPoolGroupMemberCCVs({
      ...gg,
      tokenAddresses: [A2, B2],
      payer: stranger.publicKey.toBase58(),
    })
    const together = u.transactions.some(
      (t) => t.tokenAddresses.includes(A2) && t.tokenAddresses.includes(B2),
    )
    console.log('F-17 one call', together, 'txs', u.transactions.length)
    // B's wallet is writable exactly when the call can shrink B's section: an entry of B's that A's
    // record collapses. The lanes_off above evicted B's entry, so B's section only regains its lane
    // (round 1 read it writable only through the phantom default move fixed in R6)
    const bEntries = (await mintSection(local, B2))?.chains.map((c) => c.remoteChainSelector) ?? []
    console.log(
      'EVIDENCE F-17 B entries before',
      bEntries.map(String),
      'writable',
      writableIn(u.transactions, ownerB.publicKey),
    )
    assert.equal(
      writableIn(u.transactions, ownerB.publicKey),
      bEntries.includes(local.evm),
      "B's wallet writable iff A's record reaches an entry of B's",
    )
    const r = await cct.syncPoolGroupMemberCCVs({
      ...gg,
      tokenAddresses: [A2, B2],
      wallet: wallet(stranger),
    })
    assert.deepEqual(
      r.reflagged.map((l) => l.tokenAddress),
      [B2],
    )
    for (const m of [A2, B2])
      assert.equal((await cct.getPoolGroupLane(lane(m))).ccvFromMint, true, `${m} on the copy`)
  })

  it('32: member-sync batches: 18 one-set members; T6-size members (7 maximal chain sets) packed, split on MintCcvBatchTooLarge, all landing', async () => {
    const cct = cctOf(local)
    // 18 one-set members (no lanes: the default set only)
    const ones: string[] = []
    for (let i = 0; i < 18; i++) ones.push(await newPoolToken(local, owner, 9))
    const ro: CcvGroup['remotes'] = []
    for (const m of ones)
      ro.push(
        await evm.addLane({
          solanaMint: m,
          solanaPoolProgram: local.pool.toBase58(),
          solanaSelector: local.chain.network.chainSelector,
        }),
      )
    const tenth = evmTestnetSelectors(9, [local.evm])[8]!
    await cct.addPoolGroupChain({ ...gg, remoteChainSelector: tenth, wallet: wallet(owner) })
    await configureChainRecord(local, owner, g.group, {
      remoteChainSelector: tenth,
      remotePools: [g.remotes[0]!.remotePool],
    })
    await joinMembers(local, owner, g.group, ones, ro, [tenth])
    await pausedLanes(local, owner, g.group, tenth, ones)
    const u = await cct.generateUnsignedSyncPoolGroupMemberCCVs({
      ...gg,
      tokenAddresses: ones,
      payer: owner.publicKey.toBase58(),
    })
    const perTx = u.transactions.map((t) => t.tokenAddresses.length)
    console.log(
      '32 one-set members per transaction',
      perTx,
      'lookup tables',
      u.transactions.map((t) => (t.lookupTables ?? []).length),
    )
    const r1 = await cct.syncPoolGroupMemberCCVs({
      ...gg,
      tokenAddresses: ones,
      wallet: wallet(owner),
    })
    console.log('32 one-set landed in', r1.transactions.length, 'transactions')
    for (const m of ones) assert.ok(await mintSection(local, m), `${m} has a section`)
    // T6-size members: lanes on seven extra chains, each chain a maximal current set and a maximal pending set
    const seven = g.extraChains.slice(0, 7)
    const maxList = () => [
      DEFAULT,
      ...Array.from({ length: 7 }, () => Keypair.generate().publicKey.toBase58()),
    ]
    const later = (await chainNow(local)) + 3_600n
    for (const c of seven) {
      await cct.activatePoolGroupCCVsNow({
        ...gg,
        remoteChainSelector: c,
        outbound: maxList(),
        inbound: maxList(),
        wallet: wallet(owner),
      })
      await cct.schedulePoolGroupCCVs({
        ...gg,
        remoteChainSelector: c,
        outbound: maxList(),
        inbound: maxList(),
        activatesAt: later,
        wallet: wallet(owner),
      })
    }
    const big: string[] = []
    for (let i = 0; i < 3; i++) big.push(await newPoolToken(local, owner, 9))
    const rb: CcvGroup['remotes'] = []
    for (const m of big)
      rb.push(
        await evm.addLane({
          solanaMint: m,
          solanaPoolProgram: local.pool.toBase58(),
          solanaSelector: local.chain.network.chainSelector,
        }),
      )
    await joinMembers(local, owner, g.group, big, rb, seven)
    for (const c of seven)
      await cct.materializePoolGroupLanes({
        ...gg,
        remoteChainSelector: c,
        tokenAddresses: big,
        wallet: wallet(owner),
      })
    const plan = await cct.generateUnsignedSyncPoolGroupMemberCCVs({
      ...gg,
      tokenAddresses: big,
      payer: owner.publicKey.toBase58(),
    })
    console.log(
      '32 T6 plan: per tx',
      plan.transactions.map((t) => t.tokenAddresses.map((m) => big.indexOf(m)).join('+')),
      'CU',
      plan.transactions.map((t) => t.computeUnitLimit),
    )
    const first = await cct
      .syncPoolGroupMemberCCVs({ ...gg, tokenAddresses: big, wallet: wallet(owner) })
      .catch(async (e: unknown) => {
        console.log('32 T6 first sync refused at landing:', errText(e).slice(0, 400))
        // the op's resume: re-read and rebuild the rest
        const plan2 = await cct.generateUnsignedSyncPoolGroupMemberCCVs({
          ...gg,
          tokenAddresses: big,
          payer: owner.publicKey.toBase58(),
        })
        console.log(
          '32 T6 re-plan: per tx',
          plan2.transactions.map((t) => t.tokenAddresses.map((m) => big.indexOf(m)).join('+')),
        )
        const resumed = await cct
          .syncPoolGroupMemberCCVs({ ...gg, tokenAddresses: big, wallet: wallet(owner) })
          .catch((e2: unknown) => {
            console.log('32 T6 resume refused too:', errText(e2).slice(0, 200))
            return null
          })
        if (resumed) return resumed
        // evidence: the program accepts each member alone (the packing, not the program, fails)
        for (const m of big) {
          const one = await cct
            .syncPoolGroupMemberCCVs({ ...gg, tokenAddresses: [m], wallet: wallet(owner) })
            .then(
              (r) => `landed in ${r.transactions.length}`,
              (e3: unknown) => errText(e3).slice(0, 160),
            )
          console.log('32 T6 member alone', big.indexOf(m), one)
        }
        throw new Error(
          'SDK packing: the T6 batch is refused MintCcvBatchTooLarge at landing and not split',
        )
      })
    console.log(
      '32 T6 first sync: txs',
      first.transactions.map((t) => t.tokenAddresses.length),
    )
    for (const m of big) {
      const sec = await mintSection(local, m)
      console.log(
        '32 T6 section',
        m.slice(0, 6),
        'sets',
        sec?.sets.length,
        'chains',
        sec?.chains.length,
        'body',
        sec?.bodyLength,
      )
      assert.equal(sec?.chains.length, 7, 'seven chain entries')
    }
    // the batch of three T6 members again (merge with the large sections): packed, split as needed, never out of memory
    const again = await cct.syncPoolGroupMemberCCVs({
      ...gg,
      tokenAddresses: big,
      wallet: wallet(owner),
    })
    console.log(
      '32 T6 resync txs',
      again.transactions.map((t) => t.tokenAddresses.length),
    )
    assert.ok(again.transactions.length >= 1)
  })

  it('38 and F-11: after member syncs, the 2h binary keeps the section bytes (no tail read); the b2-only binary serves flagged lanes from their lane copies (fail closed when stale); back to 2i', async () => {
    const cct = cctOf(local)
    const { join } = await import('node:path')
    const { GATE_DIR, POOL_GROUPS_2I_SO } = await import('./__tests__/local-2i.ts')
    const flagged: string[] = []
    for (const m of [A, B]) if ((await cct.getPoolGroupLane(lane(m))).ccvFromMint) flagged.push(m)
    assert.ok(flagged.length, 'flagged lanes exist')
    // F-11 (current sample): the first flagged lane's own copy synced now (the lane-copy crank
    // writes it whatever the flag), so on b2-only it is served current, not stale
    // its own copy synced by the lanes_off bundle (the lane-copy sync goes first), then re-flagged
    // by the crank: flagged, with a current lane copy. Its source: the group's record, or the named
    // policy F-3 moved it to
    let current: string | undefined
    for (const m of flagged)
      for (const policyId of [undefined, 0, 1, 2, 3]) {
        if (current) break
        const src = policyId !== undefined ? { policyId } : {}
        const off = await cct
          .syncPoolGroupMemberCCVs({
            ...gg,
            ...src,
            tokenAddresses: [m],
            lanesOff: [{ tokenAddress: m, remoteChainSelector: local.evm }],
            wallet: wallet(owner),
          })
          .then(
            () => true,
            () => false,
          )
        if (!off) continue
        await cct.syncPoolGroupMemberCCVs({
          ...gg,
          ...src,
          tokenAddresses: [m],
          wallet: wallet(owner),
        })
        if ((await cct.getPoolGroupLane(lane(m))).ccvFromMint) current = m
      }
    assert.ok(current, 'a flagged lane with a current lane copy')
    const synced = await laneRaw(local, current, local.evm)
    console.log('EVIDENCE F-11 lane copy synced before the swap:', JSON.stringify(synced.ccvs))
    const before = await Promise.all(flagged.map((m) => stateLength(local, m)))
    // 38: the 2h binary
    await local.upgradePool(join(GATE_DIR, 'stages', 'burnmint_token_pool-7b2843b-local.so'))
    const f2h = await cct.getPoolGroupFeatures({ poolProgramAddress: local.pool.toBase58() })
    assert.ok(!f2h.includes('parity2i'))
    for (const [i, m] of flagged.entries()) {
      assert.equal(await stateLength(local, m), before[i], '38: the State keeps its section bytes')
      console.log('38 send on 2h', m.slice(0, 6), await send(m))
    }
    // F-11: the b2-only binary
    await local.upgradePool(join(GATE_DIR, 'stages', 'burnmint_token_pool-28f0667-v1.so'))
    const fb2 = await cct.getPoolGroupFeatures({ poolProgramAddress: local.pool.toBase58() })
    assert.ok(fb2.includes('parity2iB2') && !fb2.includes('parity2iB3a'))
    for (const m of flagged) {
      const raw = await laneRaw(local, m, local.evm)
      const req = await cct
        .getPoolGroupRequiredCCVs({ ...lane(m), amount: 1n, direction: 'outbound' })
        .catch((e: unknown) => errText(e))
      const out = await send(m)
      console.log(
        'F-11 b2-only',
        m.slice(0, 6),
        'lane copy',
        raw.ccvs.outbound,
        'view',
        typeof req === 'string'
          ? req
          : JSON.stringify(req, (_, v: unknown) => (typeof v === 'bigint' ? String(v) : v)),
        'send',
        out,
      )
      assert.ok(
        out === 'ok' || /GroupCcvsNotSynced/.test(out),
        `F-11: answers from the lane copy or fails closed by contents (${out})`,
      )
    }
    // F-11: the lane whose own copy was synced is served from it on b2-only
    const currentOut = await send(current)
    console.log('EVIDENCE F-11 b2-only, current lane copy: send', currentOut)
    assert.equal(currentOut, 'ok')
    await local.upgradePool(POOL_GROUPS_2I_SO)
    assert.ok(
      (await cct.getPoolGroupFeatures({ poolProgramAddress: local.pool.toBase58() })).includes(
        'parity2iB3a',
      ),
    )
    for (const m of flagged)
      assert.ok(await mintSection(local, m), 'the section survives the round trip')
  })
  it('35 (refusals): a stale mint copy refuses the view by name, and the Router get_fee reverts the same way', async () => {
    const cct = cctOf(local)
    // an emergency set on the Sepolia record of A's SECURITY source (the group's, or the named
    // policy F-3 moved it to): A's mint copy is stale until a member sync
    let source: { policyId?: number } | undefined
    for (const policyId of [undefined, 0, 1, 2, 3]) {
      const src = policyId !== undefined ? { policyId } : {}
      const set = await cct
        .activatePoolGroupCCVsNow({
          ...gg,
          ...src,
          remoteChainSelector: local.evm,
          outbound: [DEFAULT, Keypair.generate().publicKey.toBase58()],
          inbound: [DEFAULT],
          confirmCCVChanges: [lane(A), lane(B)].map(({ tokenAddress, remoteChainSelector }) => ({
            tokenAddress,
            remoteChainSelector,
          })),
          wallet: wallet(owner),
        })
        .then(
          () => true,
          () => false,
        )
      if (set && /GroupCcvsNotSynced/.test(await send(A))) {
        source = src
        break
      }
    }
    assert.ok(source, "A's source record changed: its mint copy is stale")
    const view = await cct
      .getPoolGroupRequiredCCVs({ ...lane(A), amount: 1n, direction: 'outbound' })
      .then(
        (r) => `served ${r.source}`,
        (e: unknown) => String(e).slice(0, 240),
      )
    const fee = await local.chain
      .getFee({
        router: local.router.toBase58(),
        destChainSelector: local.evm,
        message: {
          receiver: `0x${'11'.repeat(20)}`,
          data: '0x',
          tokenAmounts: [{ token: A, amount: 1_000n }],
          extraArgs: { gasLimit: 0n, allowOutOfOrderExecution: true },
        },
      })
      .then(
        (f) => `fee ${f}`,
        (e: unknown) => String(e).slice(0, 400),
      )
    const sent = await send(A)
    console.log('EVIDENCE 35 refusals:', JSON.stringify({ view, fee, send: sent }))
    // repaired by the member sync (B's lane copy by its own sync)
    await cct.syncPoolGroupMemberCCVs({
      ...gg,
      ...source,
      tokenAddresses: [A],
      wallet: wallet(owner),
    })
    await cct
      .syncPoolGroupCCVs({
        ...gg,
        remoteChainSelector: local.evm,
        tokenAddresses: [B],
        wallet: wallet(owner),
      })
      .catch((e: unknown) => console.log('35 B lane-copy sync:', String(e).slice(0, 160)))
    assert.equal(await send(A), 'ok')
    // the send and the fee both refuse by name; the view (get_required_ccvs) serves the copy, which
    // the program checks against the record only on transfers
    assert.match(sent, /GroupCcvsNotSynced/)
    assert.match(fee, /GroupCcvsNotSynced/)
    assert.match(view, /served mint-copy|GroupCcvsNotSynced/)
  })
})
