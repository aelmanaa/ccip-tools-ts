/**
 * S8d: the RATE_LIMIT decimals binding planner (`bindPoolGroupRateLimitDecimals`) and its op
 * (`setPoolGroupRateLimitDecimals`) on a Surfpool fork of Devnet upgraded to the 2h program, on real
 * 2g groups migrated with the S8d ops (not bound): 8vAdkK (6 linked lanes on Sepolia), 2vT87r (1
 * linked lane) and 7MsUX8 (5 driven lanes on 2 chains, 6 named policies). A test key holds every
 * role (and, where the owner repair is tested, the ownership) through the role-table cheatcode: the
 * fork has no key of a real holder. Every write lands on the local fork only.
 *
 * Run (through the private-RPC wrapper): `FORK_TESTS=1 node --test
 * src/cct/solana/pool-group/rate-limit-binding.fork.test.ts` (needs `surfpool` and the 2h binary).
 */

import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'

import { Wallet as AnchorWallet } from '@coral-xyz/anchor'
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey } from '@solana/web3.js'

import '../../../index.ts'
import { reachableRpcEndpoint, rpcEndpoint } from '../../../../../scripts/test-endpoints.ts'
import { EVMChain } from '../../../evm/index.ts'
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
import { CCTParamsInvalidError, CCTStateChangedError } from '../../errors.ts'
import { SolanaTokenManager } from '../index.ts'
import { deriveTokenPoolConfigPda } from '../programs/token-pool.ts'
import {
  POOL_GROUPS_PROGRAM,
  has2hBinary,
  migrateForkGroupTo2h,
  upgradeForkTo2h,
} from './__tests__/fork-2h.ts'
import { decodePoolGroupIdlAccount, poolGroupPdas, poolGroupsCoder } from './accounts.ts'
import { decodeRateLimitConfig } from './decode.ts'
import { isUnread } from './lane.ts'
import { readPoolGroupLaneStates } from './operations/lane.ts'
import { laneSetHash } from './planners/bind-decimals.ts'
import { allRoles, setGroupRolesOnFork } from './roles.test.helpers.ts'

const EIGHT = new PublicKey('8vAdkKLVbYvrfpNF7bZYAHGuBs3T4GwBrT36cK8u7raH')
const ONE = new PublicKey('2vT87rBXGGNfWgWTvLNT8HthcPQ1FcEaKqNu2nBMmU6B')
const DRIVEN = new PublicKey('7MsUX86t1XDNjKdc9HvsLwUXp9QUuQr4Li24jmXm8Uge')
const PORT = 18_997
const SEPOLIA = networkInfo('ethereum-testnet-sepolia').chainSelector
const program = POOL_GROUPS_PROGRAM.toBase58()

describe(
  'S8d: the RATE_LIMIT decimals binding (Devnet fork, 2h)',
  { skip: !isSurfpoolAvailable() || !has2hBinary(), timeout: 1_200_000 },
  () => {
    const fork: { surfpool?: SurfpoolInstance; connection?: Connection } = {}
    let chain: SolanaChain
    let cct: SolanaTokenManager
    const key = Keypair.generate()
    const wallet = () => new AnchorWallet(key)
    const ref = (g: PublicKey) => ({ poolProgramAddress: program, poolGroupAddress: g.toBase58() })
    const payer = key.publicKey.toBase58()
    let lanes: { tokenAddress: string; remoteChainSelector: bigint }[] = []

    const readGroup = (g: PublicKey) => async () =>
      decodePoolGroupIdlAccount('group', (await chain.connection.getAccountInfo(g))!.data, 'g')
    /** A fresh manager: SolanaChain caches account reads for 5 s. */
    const fresh = () => {
      chain = new SolanaChain(
        new Connection(fork.connection!.rpcEndpoint, 'confirmed'),
        networkInfo('solana-devnet'),
        { apiClient: null },
      )
      cct = SolanaTokenManager.fromChain(chain)
    }
    /** Rewrites an account on the fork from its current data. */
    async function patch(address: PublicKey, edit: (data: Buffer) => Buffer) {
      const info = (await fork.connection!.getAccountInfo(address))!
      const data = edit(Buffer.from(info.data))
      await surfnetRequest(fork.connection!, 'surfnet_setAccount', [
        address.toBase58(),
        {
          data: data.toString('hex'),
          lamports: info.lamports,
          owner: info.owner.toBase58(),
          executable: false,
        },
      ])
    }
    /** Sets a mint's `State.config.decimals` (byte 73: discriminator, version, token program, mint). */
    const setDecimals = (mint: string, decimals: number) =>
      patch(deriveTokenPoolConfigPda(POOL_GROUPS_PROGRAM, new PublicKey(mint)), (d) => {
        d.writeUInt8(decimals, 73)
        return d
      })
    /** Sets a group chain record's `member_lane_count`. */
    const setLaneTotal = (g: PublicKey, selector: bigint, total: number) =>
      patch(poolGroupPdas.groupChain(POOL_GROUPS_PROGRAM, g, selector), (d) => {
        const v = poolGroupsCoder.types.decode<Record<string, unknown>>(
          'GroupChainPolicy',
          d.subarray(8),
        )
        v.memberLaneCount = total
        poolGroupsCoder.types.encode('GroupChainPolicy', v).copy(d, 8)
        return d
      })
    /** Rewrites one IDL type stored at offset 8 of an account. */
    const patchType = (
      address: PublicKey,
      type: string,
      edit: (v: Record<string, unknown>) => void,
    ) =>
      patch(address, (d) => {
        const v = poolGroupsCoder.types.decode<Record<string, unknown>>(type, d.subarray(8))
        edit(v)
        poolGroupsCoder.types.encode(type, v).copy(d, 8)
        return d
      })
    /** Unbinds a bound group on the fork (its parity and its chain records' mirror), to reuse it. */
    async function unbind(g: PublicKey) {
      const decoded = await readGroup(g)()
      await patchType(g, 'Group', (v) => {
        const parity = v.parity as Record<string, unknown>
        parity.rateLimitDecimalsSet = false
        parity.rateLimitDecimals = 0
      })
      for (const sel of decoded.chainSelectors)
        await patchType(
          poolGroupPdas.groupChain(POOL_GROUPS_PROGRAM, g, BigInt(sel.toString())),
          'GroupChainPolicy',
          (v) => {
            v.rateLimitDecimalsSet = false
            v.rateLimitDecimals = 0
          },
        )
      await pollFork(readGroup(g), (x) => !x.parity.rateLimitDecimalsSet)
      fresh()
    }
    /** Makes a 2h policy (bound at creation) and its records unbound, as a pre-2h policy is. */
    async function unbindPolicy(g: PublicKey, policyId: number, selectors: bigint[]) {
      const policy = poolGroupPdas.policy(POOL_GROUPS_PROGRAM, g, policyId)
      await patchType(policy, 'Policy', (v) => {
        v.rateLimitDecimalsSet = false
        v.rateLimitDecimals = 0
      })
      for (const sel of selectors)
        await patchType(
          poolGroupPdas.policyChain(POOL_GROUPS_PROGRAM, policy, sel),
          'PolicyChainRecord',
          (v) => {
            v.rateLimitDecimalsSet = false
            v.rateLimitDecimals = 0
          },
        )
      await pollFork(
        () => cct.getPoolGroupPolicy({ ...ref(g), policyId }),
        (p) => p.rateLimitDecimals === null,
      )
      fresh()
    }
    /** The test key holds every role, and owns the group. */
    async function takeOver(g: PublicKey) {
      await setGroupRolesOnFork(chain.connection, g, allRoles(key.publicKey), key.publicKey)
      await pollFork(readGroup(g), (x) => x.owner.equals(key.publicKey))
    }
    /** Opens a session on the group with the low-level op. */
    async function begin(g: PublicKey, decimals = 9, force = false) {
      await cct.setPoolGroupRateLimitDecimals({
        ...ref(g),
        step: { kind: 'begin', decimals, force },
        wallet: wallet(),
      })
      await pollFork(readGroup(g), (x) => x.parity.bindingActive)
      fresh()
    }
    async function cancel(g: PublicKey) {
      await cct.setPoolGroupRateLimitDecimals({
        ...ref(g),
        step: { kind: 'cancel' },
        wallet: wallet(),
      })
      await pollFork(readGroup(g), (x) => !x.parity.bindingActive)
      fresh()
    }

    before(async () => {
      const started = await startFork({ upstreamUrl: rpcEndpoint('RPC_SOLANA_DEVNET'), port: PORT })
      Object.assign(fork, started)
      chain = new SolanaChain(started.connection, networkInfo('solana-devnet'), { apiClient: null })
      cct = SolanaTokenManager.fromChain(chain)
      await upgradeForkTo2h(chain)
      const sig = await started.connection.requestAirdrop(key.publicKey, 50 * LAMPORTS_PER_SOL)
      await started.connection.confirmTransaction(sig, 'confirmed')
      for (const g of [EIGHT, ONE, DRIVEN]) {
        const m = await migrateForkGroupTo2h(chain, g, key)
        assert.deepEqual(m.lanesRefused, [], `${g.toBase58()}: lanes left at revision 0`)
        await takeOver(g)
      }
      fresh()
      lanes = (await cct.getPoolGroupLanes(ref(EIGHT))).map((l) => ({
        tokenAddress: l.tokenAddress,
        remoteChainSelector: l.remoteChainSelector,
      }))
      assert.equal(lanes.length, 6)
    })
    after(() => stopFork(fork))

    it('uniform group: Begin, two disjoint Prove waves, Finish; the session freezes onboarding', async () => {
      const plan = await cct.getPoolGroupRateLimitDecimalsBindingPlan({
        ...ref(EIGHT),
        payer,
        lanesPerTransaction: 4,
      })
      assert.equal(plan.blockedBy, undefined, plan.blockedBy?.reason ?? '')
      assert.deepEqual(
        plan.steps.map((s) => s.name),
        ['beginBinding', 'proveLanes', 'proveLanes', 'finishBinding'],
      )
      const waves = plan.steps.filter((s) => s.name === 'proveLanes')
      assert.deepEqual(
        waves.map((w) => w.progress),
        [4, 2],
      )
      const [w1, w2] = waves.map((w) => new Set(w.writeSet))
      assert.ok(
        [...w1!].every((k) => !w2!.has(k)),
        'the waves hold disjoint lanes',
      )
      assert.match(plan.steps[0]!.summary, /freezes links, lane creations, joins, materializations/)
    })

    it('review S8d minor 13 / S8d leftover: the open session freezes a link and the onboarding planner; the resumed run lands the binding', async () => {
      await begin(EIGHT)
      const all = 'default' as const
      // a link refused before any simulation (RateLimitBindingInProgress)
      await assert.rejects(
        cct.generateUnsignedLinkPoolGroupLanes({
          ...ref(EIGHT),
          remoteChainSelector: SEPOLIA,
          tokenAddresses: [lanes[0]!.tokenAddress],
          typeSource: {
            connection: all,
            remotePool: all,
            rateLimit: all,
            fee: all,
            destOverhead: all,
            security: 'inline',
          },
          payer,
        }),
        (e: unknown) => e instanceof CCTParamsInvalidError && /binding session/.test(e.message),
      )
      // the onboarding planner reports the freeze (blockedBy), never builds the frozen steps
      const onboarding = await cct.getMultiTokenPoolTokenOnboardingPlan({
        ...ref(EIGHT),
        payer,
        tokens: [
          {
            tokenAddress: '9f8hfytiF6aiEgVuvPyGLEztWjipruyeF2H3JZmMBQEh',
            remoteTokens: [
              {
                remoteChainSelector: SEPOLIA,
                remoteTokenAddress: '0xcd686cd10978a16d0a93375ac8de9aa141eed2f1',
                remoteTokenDecimals: 18,
              },
            ],
          },
        ],
        solana: { laneKind: 'linked' },
      })
      assert.match(onboarding.blockedBy?.reason ?? '', /rateLimitBindingSession/)
      // the run resumes the session it did not begin (no cancel): proves, finishes, lands bound
      const run = await cct.bindPoolGroupRateLimitDecimals({ ...ref(EIGHT), wallet: wallet() })
      assert.equal(run.blockedBy, undefined, run.blockedBy?.reason ?? '')
      assert.deepEqual(
        run.steps.map((x) => x.name),
        ['proveLanes', 'finishBinding'],
      )
      const g = await pollFork(readGroup(EIGHT), (x) => x.parity.rateLimitDecimalsSet)
      assert.equal(g.parity.rateLimitDecimals, 9)
      assert.equal(g.parity.bindingActive, false)
      // unbound again for the next tests (fork cheatcode)
      await unbind(EIGHT)
    })

    it('M5: a lane set changed between the read and Begin is a CCTStateChangedError; cancel recovers', async () => {
      const planned = await cct.generateUnsignedBindPoolGroupRateLimitDecimals({
        ...ref(EIGHT),
        payer,
      })
      const beginStep = planned.ready.find((r) => r.step.name === 'beginBinding')
      assert.ok(beginStep, `the begin is ready: ${planned.blockedBy?.reason ?? ''}`)
      // the run sealed another lane set than the one the chain now holds (a lane linked or unlinked
      // between the read and Begin): the begin id carries the set it was planned on
      const sealedOther = beginStep.step.id.replace(/[^/]+$/, laneSetHash(lanes.slice(0, 5)))
      await begin(EIGHT)
      // after Begin the full listing finds 6: the sealed set moved
      await assert.rejects(
        cct.generateUnsignedBindPoolGroupRateLimitDecimals({
          ...ref(EIGHT),
          payer,
          landedStepIds: [sealedOther],
        }),
        (e: unknown) =>
          e instanceof CCTStateChangedError && e.context.next === 'cancelBindingSession',
      )
      // the recovery: cancelOpenSession plans the cancel first
      const recovery = await cct.getPoolGroupRateLimitDecimalsBindingPlan({
        ...ref(EIGHT),
        payer,
        cancelOpenSession: true,
      })
      assert.equal(recovery.steps[0]!.name, 'cancelBindingSession')
      await cancel(EIGHT)
    })

    it('M5: a resent Prove drops the lanes the session counted; a resumed plan proves only the rest', async () => {
      await begin(EIGHT)
      const proveStep = (tokenAddresses: string[]) => ({
        kind: 'prove' as const,
        remoteChainSelector: SEPOLIA,
        tokenAddresses,
      })
      const two = lanes.slice(0, 2).map((l) => l.tokenAddress)
      const first = await cct.setPoolGroupRateLimitDecimals({
        ...ref(EIGHT),
        step: proveStep(two),
        wallet: wallet(),
      })
      assert.equal(first.proved.length, 2)
      await pollFork(
        async () =>
          (await cct.getPoolGroupLane({ poolProgramAddress: program, ...lanes[0]! }))
            .rateLimitProofSession,
        (s) => s > 0,
      )
      fresh()
      // the overlapping batch: only the third lane is built (LaneAlreadyProved would fail it all)
      const again = await cct.generateUnsignedSetPoolGroupRateLimitDecimals({
        ...ref(EIGHT),
        step: proveStep(lanes.slice(0, 3).map((l) => l.tokenAddress)),
        payer,
      })
      assert.deepEqual(
        again.proved.map((l) => l.tokenAddress),
        [lanes[2]!.tokenAddress],
      )
      // the resumed plan: no begin, the recheck, waves over the 4 lanes left, finish
      const plan = await cct.getPoolGroupRateLimitDecimalsBindingPlan({ ...ref(EIGHT), payer })
      assert.deepEqual(
        plan.steps.map((s) => s.name),
        ['proveLanes', 'finishBinding'],
      )
      assert.equal(plan.steps[0]!.progress, 4)
      await cancel(EIGHT)
    })

    it('mixed decimals (review S8e M3): fix-first moves the minority lanes inline with the raw record limit in the same transaction as the assignment; scaled limits are opt-in, a loosening refused unless confirmed', async () => {
      const fewer = lanes[5]!
      const more = lanes[4]!
      fresh()
      // the group's Sepolia record limits both directions (written before the binding)
      const getChain = async () => EVMChain.fromUrl(await reachableRpcEndpoint('RPC_SEPOLIA'))
      const record = { enabled: true, capacity: 5_000_000_000_000n, rate: 1_000_000_000n }
      for (const direction of ['outbound', 'inbound'] as const) {
        fresh()
        await cct.setPoolGroupPolicyRateLimitBucket({
          ...ref(EIGHT),
          remoteChainSelector: SEPOLIA,
          direction,
          fastFinality: false,
          config: record,
          detachFromDefault: true,
          getChain,
          wallet: wallet(),
        })
      }
      await setDecimals(fewer.tokenAddress, 6)
      await setDecimals(more.tokenAddress, 18)
      fresh()
      const plan = await cct.getPoolGroupRateLimitDecimalsBindingPlan({
        ...ref(EIGHT),
        payer,
        decimals: 9,
      })
      assert.deepEqual(
        [...new Set(plan.steps.map((s) => s.name))],
        ['moveStrandedLanesInline', 'beginBinding', 'proveLanes', 'finishBinding'],
      )
      // one move: the bucket writes ride in it, no separate step (no unlimited window)
      assert.equal(plan.steps.filter((s) => s.name === 'moveStrandedLanesInline').length, 1)
      // scaled: the 18-decimals lane would get 10^9 times the limit it has now: refused unless confirmed
      fresh()
      const scaled = await cct.getPoolGroupRateLimitDecimalsBindingPlan({
        ...ref(EIGHT),
        payer,
        decimals: 9,
        strandedLimits: 'scaled',
      })
      assert.match(scaled.blockedBy?.reason ?? '', /confirmLooserStrandedLimits/)
      assert.match(scaled.blockedBy?.reason ?? '', new RegExp(more.tokenAddress))
      // force with a wrong list is refused: it must name exactly the stranded lanes
      await assert.rejects(
        cct.getPoolGroupRateLimitDecimalsBindingPlan({
          ...ref(EIGHT),
          payer,
          decimals: 9,
          force: { strandedLanes: [lanes[0]!], confirmFailClosed: true },
        }),
        (e: unknown) =>
          e instanceof CCTParamsInvalidError && e.context.param === 'force.strandedLanes',
      )
      fresh()
      const run = await cct.bindPoolGroupRateLimitDecimals({
        ...ref(EIGHT),
        decimals: 9,
        wallet: wallet(),
      })
      assert.equal(run.blockedBy, undefined, run.blockedBy?.reason ?? '')
      assert.deepEqual(
        run.steps.map((s) => s.name).filter((n, i, a) => a.indexOf(n) === i),
        ['moveStrandedLanesInline', 'beginBinding', 'proveLanes', 'finishBinding'],
      )
      // the move's one transaction holds the assignment and the bucket writes
      const move = run.steps.find((s) => s.name === 'moveStrandedLanesInline')!
      assert.equal(move.hashes.length, 1)
      const tx = await fork.connection!.getTransaction(move.hashes[0]!, {
        commitment: 'confirmed',
        maxSupportedTransactionVersion: 0,
      })
      const keys = tx!.transaction.message.getAccountKeys()
      const names = tx!.transaction.message.compiledInstructions
        .filter((ix) => keys.get(ix.programIdIndex)!.equals(POOL_GROUPS_PROGRAM))
        .map((ix) => poolGroupsCoder.instruction.decode(Buffer.from(ix.data))?.name)
      assert.deepEqual(
        names.sort((a, b) => String(a).localeCompare(String(b))),
        [
          'assignLanePolicies',
          'setMemberLaneInline',
          'setMemberLaneInline',
          'setMemberLaneInline',
          'setMemberLaneInline',
        ],
      )
      const g = await pollFork(readGroup(EIGHT), (x) => x.parity.rateLimitDecimalsSet)
      assert.equal(g.parity.rateLimitDecimals, 9)
      // the written capacity and rate: exactly the raw record limit each lane had on the record
      fresh()
      const states = await readPoolGroupLaneStates(chain, POOL_GROUPS_PROGRAM, [
        { mint: new PublicKey(fewer.tokenAddress), selector: SEPOLIA },
        { mint: new PublicKey(more.tokenAddress), selector: SEPOLIA },
      ])
      for (const st of states) {
        assert.ok(st && !isUnread(st) && st.ext)
        assert.equal(st.ext.typeSource.rateLimit.kind, 'inline')
        for (const b of [
          st.chainConfig.base.outboundRateLimit,
          st.chainConfig.base.inboundRateLimit,
        ])
          assert.deepEqual(decodeRateLimitConfig(b.cfg), record, 'the raw record limit, written')
      }
      for (const moved of [fewer, more]) {
        const r = await cct.getPoolGroupLane({ poolProgramAddress: program, ...moved })
        assert.equal(r.failsClosed.outbound, null, r.failsClosed.outbound?.reason ?? '')
        assert.equal(r.failsClosed.inbound, null)
      }
      for (const l of lanes.slice(0, 4)) {
        const r = await cct.getPoolGroupLane({ poolProgramAddress: program, ...l })
        assert.equal(r.rateLimitDecimals, 9)
        assert.equal(r.failsClosed.inbound, null)
      }
    })

    it('forced with the exact stranded list: the stranded lane fails closed at once, before any cutover', async () => {
      fresh()
      const [lane] = (await cct.getPoolGroupLanes(ref(ONE))).map((l) => ({
        tokenAddress: l.tokenAddress,
        remoteChainSelector: l.remoteChainSelector,
      }))
      assert.ok(lane)
      await setDecimals(lane.tokenAddress, 6)
      fresh()
      // the default (fix-first) path for it: the move inline first
      const plan = await cct.getPoolGroupRateLimitDecimalsBindingPlan({
        ...ref(ONE),
        payer,
        decimals: 9,
      })
      assert.equal(plan.steps[0]!.name, 'moveStrandedLanesInline')
      const run = await cct.bindPoolGroupRateLimitDecimals({
        ...ref(ONE),
        decimals: 9,
        force: { strandedLanes: [lane], confirmFailClosed: true },
        wallet: wallet(),
      })
      assert.equal(run.blockedBy, undefined, run.blockedBy?.reason ?? '')
      assert.deepEqual(
        run.steps.map((s) => s.name),
        ['beginBinding', 'proveLanes', 'finishBinding'],
      )
      await pollFork(readGroup(ONE), (x) => x.parity.rateLimitDecimalsSet)
      fresh()
      const read = await cct.getPoolGroupLane({ poolProgramAddress: program, ...lane })
      assert.equal(read.failsClosed.outbound?.code, 'InvalidRateLimitPolicyDecimals')
      assert.equal(read.failsClosed.inbound?.code, 'InvalidRateLimitPolicyDecimals')
      const g = await cct.getPoolGroup(ref(ONE))
      assert.equal(g.parity.parityCutover, false)
    })

    it('recount: a total below the lanes found routes Finish to the owner (raise-only repair); above blocks', async () => {
      fresh()
      const [selector] = (await cct.getPoolGroup(ref(DRIVEN))).remoteChainSelectors
      assert.ok(selector)
      const record = await cct.getPoolGroupChain({ ...ref(DRIVEN), remoteChainSelector: selector })
      const total = record.memberLaneCount
      assert.ok(total > 0, 'the chain has driven lanes')
      // above the lanes found: blocked, with the recovery text
      await setLaneTotal(DRIVEN, selector, total + 1)
      await pollFork(
        () => cct.getPoolGroupChain({ ...ref(DRIVEN), remoteChainSelector: selector }),
        (r) => r.memberLaneCount === total + 1,
      )
      fresh()
      const down = await cct.getPoolGroupRateLimitDecimalsBindingPlan({ ...ref(DRIVEN), payer })
      if (!down.blockedBy)
        assert.fail(
          `not blocked: ${JSON.stringify({ steps: down.steps.map((x) => [x.name, x.progress]), findings: down.findings.map((f) => f.reason), total, selector: String(selector) })}`,
        )
      assert.match(down.blockedBy.reason, /the enumeration found \d+ < \d+/)
      assert.match(down.blockedBy.reason, /cancel the session and report it to the program team/)
      // below: the owner finishes with the repair
      await setLaneTotal(DRIVEN, selector, total - 1)
      await pollFork(
        () => cct.getPoolGroupChain({ ...ref(DRIVEN), remoteChainSelector: selector }),
        (r) => r.memberLaneCount === total - 1,
      )
      fresh()
      const up = await cct.getPoolGroupRateLimitDecimalsBindingPlan({ ...ref(DRIVEN), payer })
      assert.equal(up.blockedBy, undefined, up.blockedBy?.reason ?? '')
      const finish = up.steps.find((s) => s.name === 'finishBinding')!
      // the owner's gate (DEFAULT_ADMIN_ROLE in the shared vocabulary, A26)
      assert.deepEqual(finish.signer.anyOf, ['DEFAULT_ADMIN_ROLE'])
      assert.deepEqual((finish.inputs.step as { acceptProved: boolean }).acceptProved, true)
      assert.ok(up.findings.some((f) => /drifted total/.test(f.reason)))
      const run = await cct.bindPoolGroupRateLimitDecimals({ ...ref(DRIVEN), wallet: wallet() })
      assert.equal(run.blockedBy, undefined, run.blockedBy?.reason ?? '')
      await pollFork(readGroup(DRIVEN), (x) => x.parity.rateLimitDecimalsSet)
      fresh()
      const repaired = await cct.getPoolGroupChain({
        ...ref(DRIVEN),
        remoteChainSelector: selector,
      })
      assert.equal(repaired.memberLaneCount, total)
    })

    it('a named policy with no lane: the decimals are required, then Begin and Finish bind it', async () => {
      fresh()
      // no Devnet group holds a live pre-2h RATE_LIMIT policy: one created on 2h (bound at creation)
      // is made pre-2h-like (unbound) with the account cheatcode
      const created = await cct.createPoolGroupPolicy({
        ...ref(DRIVEN),
        recordTypes: ['rateLimit'],
        rateLimitDecimals: 9,
        wallet: wallet(),
      })
      const policyId: number | undefined = created.policyId
      await patch(new PublicKey(created.policyAddress), (d) => {
        const v = poolGroupsCoder.types.decode<Record<string, unknown>>('Policy', d.subarray(8))
        v.rateLimitDecimalsSet = false
        v.rateLimitDecimals = 0
        poolGroupsCoder.types.encode('Policy', v).copy(d, 8)
        return d
      })
      await pollFork(
        () => cct.getPoolGroupPolicy({ ...ref(DRIVEN), policyId: policyId }),
        (p) => p.rateLimitDecimals === null,
      )
      fresh()
      const blocked = await cct.getPoolGroupRateLimitDecimalsBindingPlan({
        ...ref(DRIVEN),
        policyId: policyId!,
        payer,
      })
      assert.match(blocked.blockedBy?.reason ?? '', /no lane draws RATE_LIMIT/)
      const run = await cct.bindPoolGroupRateLimitDecimals({
        ...ref(DRIVEN),
        policyId: policyId!,
        decimals: 6,
        wallet: wallet(),
      })
      assert.equal(run.blockedBy, undefined, run.blockedBy?.reason ?? '')
      assert.deepEqual(
        run.steps.map((s) => s.name),
        ['beginBinding', 'finishBinding'],
      )
      const bound = await pollFork(
        () => cct.getPoolGroupPolicy({ ...ref(DRIVEN), policyId: policyId! }),
        (p) => p.rateLimitDecimals !== null,
      )
      assert.equal(bound.rateLimitDecimals, 6)
    })

    it('review S8d M-A: cancelOpenSession cancels the stale session once, then lands its own Begin and Finish', async () => {
      fresh()
      const created = await cct.createPoolGroupPolicy({
        ...ref(DRIVEN),
        recordTypes: ['rateLimit'],
        rateLimitDecimals: 9,
        wallet: wallet(),
      })
      await unbindPolicy(DRIVEN, created.policyId, [])
      // someone else's session on it, at other decimals
      await cct.setPoolGroupRateLimitDecimals({
        ...ref(DRIVEN),
        policyId: created.policyId,
        step: { kind: 'begin', decimals: 6, force: false },
        wallet: wallet(),
      })
      await pollFork(readGroup(DRIVEN), (x) => x.parity.bindingActive)
      fresh()
      const run = await cct.bindPoolGroupRateLimitDecimals({
        ...ref(DRIVEN),
        policyId: created.policyId,
        decimals: 9,
        cancelOpenSession: true,
        wallet: wallet(),
      })
      assert.equal(run.blockedBy, undefined, run.blockedBy?.reason ?? '')
      assert.deepEqual(
        run.steps.map((x) => x.name),
        ['cancelBindingSession', 'beginBinding', 'finishBinding'],
      )
      const bound = await pollFork(
        () => cct.getPoolGroupPolicy({ ...ref(DRIVEN), policyId: created.policyId }),
        (p) => p.rateLimitDecimals !== null,
      )
      assert.equal(bound.rateLimitDecimals, 9)
      assert.equal((await readGroup(DRIVEN)()).parity.bindingActive, false)
    })

    it('review S8d minor 13: a named target with chain records and lanes proves through its PolicyChainRecord', async () => {
      fresh()
      const created = await cct.createPoolGroupPolicy({
        ...ref(EIGHT),
        recordTypes: ['rateLimit'],
        rateLimitDecimals: 9,
        wallet: wallet(),
      })
      const policyId = created.policyId
      await cct.initPoolGroupPolicyChainRecord({
        ...ref(EIGHT),
        policyId,
        remoteChainSelector: SEPOLIA,
        wallet: wallet(),
      })
      fresh()
      const named = lanes.slice(0, 2)
      const dflt = { kind: 'default' } as const
      await cct.assignPoolGroupLanePolicies({
        ...ref(EIGHT),
        remoteChainSelector: SEPOLIA,
        tokenAddresses: named.map((l) => l.tokenAddress),
        typeSource: {
          connection: dflt,
          remotePool: { kind: 'inline' },
          rateLimit: { kind: 'policy', policyId },
          fee: dflt,
          destOverhead: dflt,
          security: { kind: 'inline' },
        },
        // the lanes' trust as migrate_lanes left it (case ii)
        trustedPoolsSource: { kind: 'default' },
        getChain: async () => EVMChain.fromUrl(await reachableRpcEndpoint('RPC_SEPOLIA')),
        wallet: wallet(),
      })
      await unbindPolicy(EIGHT, policyId, [SEPOLIA])
      const plan = await cct.getPoolGroupRateLimitDecimalsBindingPlan({
        ...ref(EIGHT),
        policyId,
        payer,
      })
      assert.equal(plan.blockedBy, undefined, plan.blockedBy?.reason ?? '')
      assert.deepEqual(
        plan.steps.map((x) => [x.name, x.progress]),
        [
          ['beginBinding', 1],
          ['proveLanes', 2],
          ['finishBinding', 1],
        ],
      )
      const run = await cct.bindPoolGroupRateLimitDecimals({
        ...ref(EIGHT),
        policyId,
        wallet: wallet(),
      })
      assert.equal(run.blockedBy, undefined, run.blockedBy?.reason ?? '')
      const bound = await pollFork(
        () => cct.getPoolGroupPolicy({ ...ref(EIGHT), policyId }),
        (p) => p.rateLimitDecimals !== null,
      )
      assert.equal(bound.rateLimitDecimals, 9)
      fresh()
      const record = await cct.getPoolGroupPolicyChainRecord({
        ...ref(EIGHT),
        policyId,
        remoteChainSelector: SEPOLIA,
      })
      assert.equal(record.rateLimitDecimals, 9)
    })

    it('review S8d M-B: the G1 repair governs the driven lanes too; their FTF transfers pass', async () => {
      fresh()
      const selectors = (await cct.getPoolGroup(ref(DRIVEN))).remoteChainSelectors
      for (const remoteChainSelector of selectors) {
        await cct.initPoolGroupLaneFtfBuckets({
          ...ref(DRIVEN),
          remoteChainSelector,
          wallet: wallet(),
        })
        fresh()
      }
      const read = await pollFork(
        async () => {
          fresh()
          return cct.getPoolGroupLanes(ref(DRIVEN))
        },
        (ls) => ls.every((l) => l.ftfOverride === 'governed'),
      )
      assert.ok(read.some((l) => l.kind === 'driven'))
      for (const l of read) {
        assert.equal(l.ftfOverride, 'governed', `${l.tokenAddress} → ${l.remoteChainSelector}`)
        assert.deepEqual(l.failsClosedFtf, { outbound: null, inbound: null })
      }
    })
  },
)
