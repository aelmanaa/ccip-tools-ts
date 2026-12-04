/**
 * Membership, driven lanes and linked lanes (S5) on a Surfpool fork of Solana Devnet, against the
 * pool-groups program of record (22P6h4…, fork 61671e4, stage 2g) as deployed there. Every write lands on the
 * local fork.
 *
 * Fixture: the Devnet group G2 (AgaDKRcg…, CONNECTION long toward the Sepolia MTTP that holds TKD)
 * and the mints D and E (pools under 22P6h4, registered on interface 2, members of nothing), handed
 * to a test key on the fork (group owner and role table, and pool owners, rewritten). Through the SDK alone: D and E
 * join, the Sepolia chain record admits every member paused, both lanes materialize, and the lift
 * makes D's lane live through the SDK op, judged by the real lane check (needs Surfpool 1.6+, which
 * runs the Devnet Router's SBPF v3 ELF).
 * Then the round trip: pause, E dropped from the subset and its lane closed (drain gate), D's
 * chain dropped and its lane closed in the same transaction, both memberships closed.
 *
 * Run: `with-private-rpcs.sh node --test src/cct/solana/pool-group/driven-lanes.fork.test.ts` from
 * `ccip-sdk` (needs `surfpool`).
 */

import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'

import { Wallet as AnchorWallet } from '@coral-xyz/anchor'
import { Keypair, LAMPORTS_PER_SOL, PublicKey } from '@solana/web3.js'

import '../../../index.ts'
import { reachableRpcEndpoint, rpcEndpoint } from '../../../../../scripts/test-endpoints.ts'
import type { ChainGetter } from '../../../chain.ts'
import { EVMChain } from '../../../evm/index.ts'
import { networkInfo } from '../../../networks.ts'
import {
  type SurfpoolInstance,
  isSurfpoolAvailable,
  startFork,
  stopFork,
} from '../../../solana/__tests__/surfpool.ts'
import { SolanaChain } from '../../../solana/index.ts'
import { deriveTokenPoolChainConfigV2Pda } from '../../../solana/token-pool.ts'
import { CCTParamsInvalidError } from '../../errors.ts'
import { decodeRemoteAddress } from '../../remote-address.ts'
import { SolanaTokenManager } from '../index.ts'
import { forkTo2h, has2hBinary, patchForkState, stateRentExcess } from './__tests__/fork-2h.ts'
import { allowStandInOffRamp, poolStateOf, receiveOutcome } from './__tests__/receive-outcome.ts'
import { isUnread } from './lane.ts'
import { readPoolGroupLaneStates } from './operations/lane.ts'
import { allRoles, setGroupRolesOnFork } from './roles.test.helpers.ts'

const PROGRAM = '22P6h4QV5wswBX63KCncFGctC9dyVRMjykBBDdhwXjg7'
const G2 = 'AgaDKRcgS8HhC3ZxphuKGouFqHUgx6yyj2z3vaX31nmY'
const D = '9f8hfytiF6aiEgVuvPyGLEztWjipruyeF2H3JZmMBQEh'
const E = 'E1hE7Kxs6AuURHA9MmK9te8Yr7up8gcnUdNqQgvetKu8'
/** The Sepolia MTTP tokens of D and E (live-tested in the 2f Devnet run). */
const TKD = '0xcd686cd10978a16d0a93375ac8de9aa141eed2f1'
const TKE = '0x347453eb3cadc615b97cbca1f6f57383678566d5'
const SEPOLIA = networkInfo('ethereum-testnet-sepolia').chainSelector
const PORT = 18_963
/** `State.config.owner`: discriminator, version, token program, mint, decimals, signer, token account. */
const STATE_OWNER_OFFSET = 8 + 1 + 32 + 32 + 1 + 32 + 32

const isParam = (param: string) => (e: unknown) =>
  e instanceof CCTParamsInvalidError && e.context.param === param

describe(
  'pool-group membership and driven lanes (Devnet fork, G2 with D and E)',
  { skip: !isSurfpoolAvailable() || !has2hBinary(), timeout: 1_200_000 },
  () => {
    const fork: { surfpool?: SurfpoolInstance; connection?: SolanaChain['connection'] } = {}
    let cct: SolanaTokenManager
    let chain: SolanaChain
    let getChain: ChainGetter
    const owner = Keypair.generate()
    const wallet = () => new AnchorWallet(owner)
    const g = { poolProgramAddress: PROGRAM, poolGroupAddress: G2 }
    const lane = (tokenAddress: string) => ({ tokenAddress, remoteChainSelector: SEPOLIA })

    before(async () => {
      const started = await startFork({ upstreamUrl: rpcEndpoint('RPC_SOLANA_DEVNET'), port: PORT })
      Object.assign(fork, started)
      chain = new SolanaChain(started.connection, networkInfo('solana-devnet'), { apiClient: null })
      cct = SolanaTokenManager.fromChain(chain)
      // S8a: the fork runs the 2h program, the fixture groups migrated (the shared 2h setup)
      await forkTo2h(chain)
      const sepolia = await EVMChain.fromUrl(await reachableRpcEndpoint('RPC_SEPOLIA'))
      getChain = async (selector) => {
        if (selector === SEPOLIA) return sepolia
        throw new CCTParamsInvalidError('test', 'getChain', `no RPC for ${selector}`)
      }
      const sig = await started.connection.requestAirdrop(owner.publicKey, 20 * LAMPORTS_PER_SOL)
      await started.connection.confirmTransaction(sig)
      // the group (migrated to 2g on Devnet) goes to the test key: owner and every role; its fee
      // recipient (set on Devnet) is kept, so joins are allowed (N1)
      await setGroupRolesOnFork(
        started.connection,
        new PublicKey(G2),
        allRoles(owner.publicKey),
        owner.publicKey,
      )
      // the owner rewrite (data only: since S9e no State is trimmed to rent, binary T writes the
      // group tail top-up only)
      for (const mint of [D, E])
        await patchForkState(
          started.connection,
          new PublicKey(mint),
          (d) => owner.publicKey.toBuffer().copy(d, STATE_OWNER_OFFSET),
          new PublicKey(PROGRAM),
        )
    })
    after(() => stopFork(fork))

    it('join: a remote token another member lists is refused; D and E join with predicted indices', async () => {
      const remote = (token: string) => [{ remoteChainSelectors: [SEPOLIA], token, decimals: 18 }]
      await assert.rejects(
        cct.generateUnsignedJoinPoolGroup({
          ...g,
          poolGroupMembers: [
            { tokenAddress: D, remoteTokens: remote(TKD) },
            { tokenAddress: E, remoteTokens: remote(TKD) },
          ],
          payer: owner.publicKey.toBase58(),
        }),
        (e: unknown) => isParam('poolGroupMembers')(e) && /REMOTE_TOKEN_SHARED/.test(String(e)),
      )
      // review M2: no listed chain runs its driven lanes, so the indices are not sealed and joins
      // of one wave may land in either order without a stale re-check
      const unsigned = await cct.generateUnsignedJoinPoolGroup({
        ...g,
        poolGroupMembers: [{ tokenAddress: D, remoteTokens: remote(TKD) }],
        payer: owner.publicKey.toBase58(),
      })
      assert.ok(unsigned.snapshot)
      assert.ok(!('registry.nextMemberIndex' in unsigned.snapshot.expected))
      const before = await cct.getPoolGroupMembers(g)
      // S9e (binary T, no trim): both States hold more than the rent of their length with the 64 B
      // tail, the case c8169a8 refunded beside the GroupMember's System CPI (UnbalancedInstruction)
      const funded = await Promise.all(
        [D, E].map((m) =>
          stateRentExcess(fork.connection!, new PublicKey(m), 64, new PublicKey(PROGRAM)),
        ),
      )
      for (const f of funded) assert.ok(f.excess > 0, `an over-funded State (${f.excess})`)
      const r = await cct.joinPoolGroup({
        ...g,
        poolGroupMembers: [
          { tokenAddress: D, remoteTokens: remote(TKD) },
          { tokenAddress: E, remoteTokens: remote(TKE) },
        ],
        wallet: wallet(),
      })
      // one join instruction for both members; the tail writes kept every lamport (top-up only)
      assert.equal(r.transactions.length, 1)
      const after = await Promise.all(
        [D, E].map((m) =>
          stateRentExcess(fork.connection!, new PublicKey(m), 0, new PublicKey(PROGRAM)),
        ),
      )
      assert.deepEqual(
        after.map((a) => a.lamports),
        funded.map((f) => f.lamports),
      )
      // the chain record is off: nothing is admitted, nothing goes live
      assert.deepEqual(r.goingLive, [])
      assert.equal(r.poolGroupTrust?.owner, owner.publicKey.toBase58())
      const next = before.registry?.nextMemberIndex ?? 0
      assert.deepEqual(r.memberIndices, { [D]: next, [E]: next + 1 })
      const { poolGroupMembers } = await cct.getPoolGroupMembers(g)
      assert.deepEqual(
        Object.fromEntries(poolGroupMembers.map((m) => [m.tokenAddress, m.memberIndex])),
        { [D]: next, [E]: next + 1 },
      )
    })

    it('chain lanes: enabling from off must pause; bounds are pre-flighted', async () => {
      const c = { ...g, remoteChainSelector: SEPOLIA }
      await assert.rejects(
        cct.generateUnsignedSetPoolGroupChainLanes({
          ...c,
          laneMode: 'all-members',
          drivenLanesPaused: false,
          payer: owner.publicKey.toBase58(),
        }),
        isParam('drivenLanesPaused'),
      )
      await assert.rejects(
        cct.generateUnsignedSetPoolGroupChainLanes({
          ...c,
          laneMode: 'subset',
          drivenLanesPaused: true,
          addMemberIndices: [1_000],
          payer: owner.publicKey.toBase58(),
        }),
        isParam('addMemberIndices'),
      )
      await cct.setPoolGroupChainLanes({
        ...c,
        laneMode: 'all-members',
        drivenLanesPaused: true,
        wallet: wallet(),
      })
      const record = await cct.getPoolGroupChain(c)
      assert.equal(record.laneMode, 'all-members')
      assert.equal(record.drivenLanesPaused, true)
    })

    it('materialize (crank): both lanes are created paused, nothing goes live', async () => {
      const r = await cct.materializePoolGroupLanes({
        ...g,
        remoteChainSelector: SEPOLIA,
        tokenAddresses: [D, E],
        getChain,
        wallet: wallet(),
      })
      assert.deepEqual(r.goingLive, [])
      const lanes = await cct.getPoolGroupLanes({
        ...g,
        remoteChainSelector: SEPOLIA,
        kind: 'driven',
      })
      assert.deepEqual(new Set(lanes.map((l) => l.tokenAddress)), new Set([D, E]))
      // a repeat builds nothing: both lanes exist
      const again = await cct.generateUnsignedMaterializePoolGroupLanes({
        ...g,
        remoteChainSelector: SEPOLIA,
        payer: owner.publicKey.toBase58(),
      })
      assert.deepEqual(again.transactions, [])
    })

    it('make-live: the SDK lift op lands (fails when the op is refused)', async () => {
      const c = { ...g, remoteChainSelector: SEPOLIA }
      // the subset keeps D only: E's lane stays closed when the chain runs
      const { poolGroupMembers } = await cct.getPoolGroupMembers(g)
      const d = poolGroupMembers.find((m) => m.tokenAddress === D)!
      await cct.setPoolGroupChainLanes({
        ...c,
        laneMode: 'subset',
        addMemberIndices: [d.memberIndex],
        wallet: wallet(),
      })
      await assert.rejects(
        cct.generateUnsignedSetPoolGroupChainLanes({
          ...c,
          drivenLanesPaused: false,
          getChain,
          payer: owner.publicKey.toBase58(),
        }),
        isParam('acknowledgeLiveAdmission'),
      )
      let r
      try {
        r = await cct.setPoolGroupChainLanes({
          ...c,
          drivenLanesPaused: false,
          acknowledgeLiveAdmission: [lane(D)],
          getChain,
          wallet: wallet(),
        })
      } catch (err) {
        const findings = err instanceof CCTParamsInvalidError ? (err.context.findings ?? []) : []
        assert.fail(
          `the SDK lift was refused: ${String(err)}; findings ${JSON.stringify(findings, (_, v: unknown) => (typeof v === 'bigint' ? String(v) : v))}`,
        )
      }
      assert.ok(r.goingLive.some((l) => l.tokenAddress === D))
    })

    it('close: refused while outbound runs, refused paused but unconfirmed (a pause is not a drain), lands paused and confirmed', async () => {
      const c = { ...g, remoteChainSelector: SEPOLIA }
      // E is out of the subset (closable), and its outbound runs
      await assert.rejects(
        cct.generateUnsignedClosePoolGroupLanes({
          ...c,
          tokenAddresses: [E],
          confirmInFlightDrained: [lane(E)],
          payer: owner.publicKey.toBase58(),
        }),
        (e: unknown) => isParam('confirmInFlightDrained')(e) && /outbound runs/.test(String(e)),
      )
      await cct.setPoolGroupLanePause({
        ...g,
        tokenAddress: E,
        remoteChainSelectors: [SEPOLIA],
        pausedOutbound: true,
        wallet: wallet(),
      })
      await assert.rejects(
        cct.generateUnsignedClosePoolGroupLanes({
          ...c,
          tokenAddresses: [E],
          payer: owner.publicKey.toBase58(),
        }),
        (e: unknown) =>
          isParam('confirmInFlightDrained')(e) && /a pause is not a drain/.test(String(e)),
      )
      // a lane still admitted is refused
      await assert.rejects(
        cct.generateUnsignedClosePoolGroupLanes({
          ...c,
          tokenAddresses: [D],
          confirmInFlightDrained: [lane(D)],
          payer: owner.publicKey.toBase58(),
        }),
        (err: unknown) =>
          isParam('tokenAddresses')(err) && /GroupLaneStillEnabled/.test(String(err)),
      )
      // a re-check runs the gate again with the sealed confirmation: it holds
      const built = await cct.generateUnsignedClosePoolGroupLanes({
        ...c,
        tokenAddresses: [E],
        confirmInFlightDrained: [lane(E)],
        payer: owner.publicKey.toBase58(),
      })
      const check = await cct.checkPoolGroupSnapshot({
        ...g,
        snapshot: built.snapshot!,
        transactions: built.transactions,
        getChain,
      })
      assert.equal(check.ok, true, JSON.stringify(check.changed))
      const r = await cct.closePoolGroupLanes({
        ...c,
        tokenAddresses: [E],
        confirmInFlightDrained: [lane(E)],
        getChain,
        wallet: wallet(),
      })
      assert.ok(r.affectedLanes.some((l) => l.tokenAddress === E))
      const lanes = await cct.getPoolGroupLanes({
        ...g,
        remoteChainSelector: SEPOLIA,
        kind: 'driven',
      })
      assert.deepEqual(
        lanes.map((l) => l.tokenAddress),
        [D],
      )
    })

    it('a group role closes an admitted driven lane (asGroupRole, G11): byGroupRole from the landed event; the crank brings it back', async () => {
      const c = { ...g, remoteChainSelector: SEPOLIA }
      // D's lane is admitted and live: the role pauses the chain's driven lanes, then closes it
      await cct.setPoolGroupChainLanes({ ...c, drivenLanesPaused: true, wallet: wallet() })
      // without the flag a still-admitted lane is the member's opt-out: refused
      await assert.rejects(
        cct.generateUnsignedClosePoolGroupLanes({
          ...c,
          tokenAddresses: [D],
          confirmInFlightDrained: [lane(D)],
          payer: owner.publicKey.toBase58(),
        }),
        (err: unknown) => isParam('tokenAddresses')(err) && /asGroupRole/.test(String(err)),
      )
      const r = await cct.closePoolGroupLanes({
        ...c,
        tokenAddresses: [D],
        asGroupRole: true,
        confirmInFlightDrained: [lane(D)],
        getChain,
        wallet: wallet(),
      })
      assert.equal(r.byGroupRole, true)
      assert.ok(
        r.events?.some((e) => e.name === 'GroupLaneClosed' && e.data.byGroupRole),
        'the landed GroupLaneClosed says a role closed it',
      )
      assert.deepEqual(
        await cct.getPoolGroupLanes({ ...g, remoteChainSelector: SEPOLIA, kind: 'driven' }),
        [],
      )
      // the member is still admitted: the crank rematerializes it (paused), and the lift makes it
      // live again for the round trip
      await cct.materializePoolGroupLanes({
        ...c,
        tokenAddresses: [D],
        getChain,
        wallet: wallet(),
      })
      await cct.setPoolGroupChainLanes({
        ...c,
        drivenLanesPaused: false,
        acknowledgeLiveAdmission: [lane(D)],
        getChain,
        wallet: wallet(),
      })
      const back = await cct.getPoolGroupLanes({ ...c, kind: 'driven' })
      assert.deepEqual(
        back.map((l) => l.tokenAddress),
        [D],
      )
    })

    it('round trip: pause, D drops its chain and closes its lane in one write, memberships close', async () => {
      const c = { ...g, remoteChainSelector: SEPOLIA }
      // dropping a live lane needs its confirmation
      await assert.rejects(
        cct.generateUnsignedSetPoolGroupMemberRemoteTokens({
          ...g,
          removeChains: [lane(D)],
          payer: owner.publicKey.toBase58(),
        }),
        isParam('confirmDroppedLanes'),
      )
      await cct.setPoolGroupChainLanes({ ...c, drivenLanesPaused: true, wallet: wallet() })
      // paused is not drained: the close in the same write still needs the confirmation
      await assert.rejects(
        cct.generateUnsignedSetPoolGroupMemberRemoteTokens({
          ...g,
          removeChains: [lane(D)],
          closeDroppedLanes: true,
          payer: owner.publicKey.toBase58(),
        }),
        isParam('confirmInFlightDrained'),
      )
      const r = await cct.setPoolGroupMemberRemoteTokens({
        ...g,
        removeChains: [lane(D)],
        closeDroppedLanes: true,
        confirmInFlightDrained: [lane(D)],
        getChain,
        wallet: wallet(),
      })
      assert.deepEqual(r.staleLanes, [lane(D)])
      assert.deepEqual(r.lanesToClose, [lane(D)])
      assert.deepEqual(
        await cct.getPoolGroupLanes({ ...g, remoteChainSelector: SEPOLIA, kind: 'driven' }),
        [],
      )
      const closed = await cct.closePoolGroupMembers({
        ...g,
        tokenAddresses: [D, E],
        wallet: wallet(),
      })
      assert.ok(closed.transactions.length >= 1)
      const { poolGroupMembers } = await cct.getPoolGroupMembers(g)
      assert.ok(!poolGroupMembers.some((m) => m.tokenAddress === D || m.tokenAddress === E))
    })

    it('linked lanes (M7): init, pool data long with a UID, unlink refused without confirmDropped and on a lane that trusts no pool', async () => {
      const c = { ...g, remoteChainSelector: SEPOLIA }
      // 2h group 3: linking needs the bound membership (MintNotGroupMember). D and E left in the
      // round trip, so their slots are marked left in this group: they rejoin it (no proof needed,
      // the slot names this group) without remote tokens, i.e. with hand-linked lanes only
      await cct.joinPoolGroup({
        ...g,
        poolGroupMembers: [
          { tokenAddress: D, remoteTokens: [] },
          { tokenAddress: E, remoteTokens: [] },
        ],
        wallet: wallet(),
      })
      for (const t of [D, E]) {
        const m = await cct.getPoolGroupTokenMembership({
          poolProgramAddress: PROGRAM,
          tokenAddress: t,
        })
        assert.equal(m.membership?.member, true)
        assert.equal(m.membership.group, G2)
      }
      // the chain paused both ways: no linked lane goes live, so no make-live check runs
      await cct.setPoolGroupChainPause({
        ...c,
        pausedOutbound: true,
        pausedInbound: true,
        wallet: wallet(),
      })
      const typeSource = {
        connection: 'default',
        remotePool: 'default',
        fee: 'default',
        destOverhead: 'default',
        rateLimit: 'default',
        security: 'default',
      } as const
      const init = await cct.initPoolGroupLanes({
        ...c,
        lanes: [
          {
            tokenAddress: D,
            remoteTokenAddress: TKD,
            remoteTokenDecimals: 18,
            remotePoolAddresses: [],
          },
        ],
        typeSource,
        getChain,
        wallet: wallet(),
      })
      assert.deepEqual(init.goingLive, [])
      let l = await cct.getPoolGroupLane({ poolProgramAddress: PROGRAM, ...lane(D) })
      assert.equal(l.kind, 'linked')
      assert.equal(l.poolGroupAddress, G2)
      // long data with a UID needs a FEE destBytesOverhead of 224 on the record the lane uses
      // (the test key holds DEST_OVERHEAD_ROLE among every role)
      const recordFee = (await cct.getPoolGroupChain(c)).policy.fee.tokenTransferFeeConfig
      for (const section of [
        {
          recordType: 'destOverhead',
          destGasOverhead: recordFee.destGasOverhead || 90_000,
          destBytesOverhead: 224,
        },
        { recordType: 'fee', isEnabled: true },
      ] as const)
        await cct.setPoolGroupChainPolicy({
          ...c,
          section,
          detachFromPoolGroupDefault: true,
          getChain,
          wallet: wallet(),
        })
      const uid = `0x${'ab'.repeat(32)}`
      await cct.setPoolGroupLanePoolData({
        poolProgramAddress: PROGRAM,
        ...lane(D),
        poolDataFormat: 'long',
        uid,
        getChain,
        wallet: wallet(),
      })
      l = await cct.getPoolGroupLane({ poolProgramAddress: PROGRAM, ...lane(D) })
      assert.equal(l.uid, uid)
      // unlinked, the lane sends long data with its UID on its own fields: its own fee must cover it
      // while linked, the lane's inline fee is the group roles' (2g: the token owner's per-mint
      // writes refuse a linked lane, LaneConfiguredByGroup)
      await cct.setPoolGroupMemberLaneInline({
        ...g,
        ...lane(D),
        update: {
          kind: 'configV2',
          tokenTransferFeeConfig: {
            destGasOverhead: 200_000,
            destBytesOverhead: 224,
            finalityFeeUSDCents: 0,
            fastFinalityFeeUSDCents: 0,
            finalityTransferFeeBps: 0,
            fastFinalityTransferFeeBps: 0,
            isEnabled: true,
          },
        },
        getChain,
        wallet: wallet(),
      })
      // 2h group 3 G11: the token owner cannot unlink a lane its group holds paused (the chain is
      // paused both ways here): the SDK's pre-flight names the pause before any simulation (S9b);
      // the confirmDropped and NO_REMOTE_POOL coverage runs on the unpaused chain below
      await assert.rejects(
        cct.generateUnsignedUnlinkPoolGroupLanes({
          ...c,
          tokenAddresses: [D],
          payer: owner.publicKey.toBase58(),
        }),
        (e: unknown) =>
          isParam('tokenAddresses[0]')(e) &&
          /LanePausedByGroup.*chain's pause|chain's pause.*LanePausedByGroup/.test(String(e)),
      )
    })

    it('linked lanes (M7): a lane with its own pools and fee unlinks, and links back', async () => {
      const c = { ...g, remoteChainSelector: SEPOLIA }
      const record = await cct.getPoolGroupChain(c)
      const pools = record.policy.connection.remotePools.map((p) => p.address)
      const typeSource = {
        connection: 'default',
        remotePool: 'default',
        fee: 'default',
        destOverhead: 'default',
        rateLimit: 'default',
        security: 'default',
      } as const
      await cct.initPoolGroupLanes({
        ...c,
        lanes: [
          {
            tokenAddress: E,
            remoteTokenAddress: TKE,
            remoteTokenDecimals: 18,
            remotePoolAddresses: pools,
          },
        ],
        typeSource,
        getChain,
        wallet: wallet(),
      })
      await cct.setPoolGroupLanePoolData({
        poolProgramAddress: PROGRAM,
        ...lane(E),
        poolDataFormat: 'long',
        uid: null,
        getChain,
        wallet: wallet(),
      })
      // while linked, the lane's inline fee is the group roles' (2g: the token owner's per-mint
      // writes refuse a linked lane, LaneConfiguredByGroup)
      await cct.setPoolGroupMemberLaneInline({
        ...g,
        ...lane(E),
        update: {
          kind: 'configV2',
          tokenTransferFeeConfig: {
            destGasOverhead: 200_000,
            destBytesOverhead: 192,
            finalityFeeUSDCents: 0,
            fastFinalityFeeUSDCents: 0,
            finalityTransferFeeBps: 0,
            fastFinalityTransferFeeBps: 0,
            isEnabled: true,
          },
        },
        getChain,
        wallet: wallet(),
      })
      // G11: the owner's unlink needs the chain unpaused (the earlier test left it paused); D's
      // lane drops its UID first, or the lift's make-live check refuses it (UID_MISMATCH)
      await cct.setPoolGroupLanePoolData({
        poolProgramAddress: PROGRAM,
        ...lane(D),
        poolDataFormat: 'long',
        uid: null,
        getChain,
        wallet: wallet(),
      })
      await cct.setPoolGroupChainPause({
        ...c,
        pausedOutbound: false,
        pausedInbound: false,
        getChain,
        wallet: wallet(),
      })
      // on the unpaused chain (S9a review exit item): unlinked, D's lane trusts only its own pools
      // (none), so the group's are dropped (A21). S9c: D is a bound member, so its unlinked lane
      // fails closed both ways (rule 1, MemberLaneNotLinked): the owner's own act, a warning, and
      // no lane check runs on a lane that is not open after the write (no NO_REMOTE_POOL refusal)
      const chainRecord = await cct.getPoolGroupChain(c)
      const dropped = chainRecord.policy.connection.remotePools.map((p) => p.address)
      await assert.rejects(
        cct.generateUnsignedUnlinkPoolGroupLanes({
          ...c,
          tokenAddresses: [D],
          payer: owner.publicKey.toBase58(),
        }),
        isParam('confirmDropped'),
      )
      const unlinkD = {
        ...c,
        tokenAddresses: [D],
        confirmDropped: [{ lane: lane(D), remotePools: dropped }],
        getChain,
      }
      const built = await cct.generateUnsignedUnlinkPoolGroupLanes({
        ...unlinkD,
        payer: owner.publicKey.toBase58(),
      })
      assert.ok(
        built.findings.some(
          (f) =>
            f.check === 'MEMBER_LANE_UNLINKED' && f.tokenAddress === D && f.severity === 'warning',
        ),
      )
      await cct.unlinkPoolGroupLanes({ ...unlinkD, wallet: wallet() })
      // the seven rules in a lane read on the fork: rule 1 both ways
      const dLane = await cct.getPoolGroupLane({ poolProgramAddress: PROGRAM, ...lane(D) })
      assert.equal(dLane.poolGroupAddress, null)
      assert.equal(dLane.failsClosed.outbound?.code, 'MemberLaneNotLinked')
      assert.equal(dLane.failsClosed.inbound?.code, 'MemberLaneNotLinked')
      // S9c review M2: the program itself refuses a transfer on D's unlinked lane (rule 1), a
      // simulated receive through the S8f harness
      {
        const conn = fork.connection!
        const program = new PublicKey(PROGRAM)
        const dMint = new PublicKey(D)
        const pool = await poolStateOf(conn, program, dMint)
        await allowStandInOffRamp(conn, pool.router, SEPOLIA)
        const [st] = await readPoolGroupLaneStates(chain, program, [
          { mint: dMint, selector: SEPOLIA },
        ])
        assert.ok(st && !isUnread(st), "D's lane reads")
        const remote = st.chainConfig.base.remote
        const own = remote.poolAddresses[0]?.address
        const outcome = await receiveOutcome(
          conn,
          program,
          {
            mint: dMint,
            selector: SEPOLIA,
            sourcePool: own
              ? decodeRemoteAddress(Buffer.from(own), SEPOLIA)
              : '0x00000000000000000000000000000000000000ab',
            sourcePoolBytes: own?.length ?? 20,
            format: 'long',
          },
          {
            remoteToken: Buffer.from(remote.tokenAddress.address),
            remoteDecimals: remote.decimals,
          },
          owner.publicKey,
        )
        assert.equal(outcome, 'MemberLaneNotLinked', 'the program refuses the receive (rule 1)')
      }
      await cct.unlinkPoolGroupLanes({ ...c, tokenAddresses: [E], getChain, wallet: wallet() })
      let l = await cct.getPoolGroupLane({ poolProgramAddress: PROGRAM, ...lane(E) })
      assert.equal(l.poolGroupAddress, null)
      await cct.linkPoolGroupLanes({
        ...c,
        tokenAddresses: [E],
        typeSource,
        getChain,
        wallet: wallet(),
      })
      l = await cct.getPoolGroupLane({ poolProgramAddress: PROGRAM, ...lane(E) })
      assert.equal(l.kind, 'linked')
      assert.equal(l.poolGroupAddress, G2)
    })

    it("S9e: relink after a detach: a group role detaches E's linked lane (accounts closed, count released), then the lane is created and linked again (under the chain pause) and goes live when it lifts", async () => {
      const c = { ...g, remoteChainSelector: SEPOLIA }
      const before = await cct.getPoolGroupTokenMembership({
        poolProgramAddress: PROGRAM,
        tokenAddress: E,
      })
      assert.equal(before.membership?.member, true)
      const linked = before.membership.linkedLaneCount
      assert.ok(linked > 0, 'E counts its linked lane')
      const chainRecord = await cct.getPoolGroupChain(c)
      assert.equal(chainRecord.pausedOutbound, false, 'the chain is unpaused')
      const detached = await cct.detachPoolGroupMemberLanes({
        ...c,
        tokenAddresses: [E],
        confirmDetach: true,
        acknowledgeStoppedLanes: [lane(E)],
        wallet: wallet(),
      })
      assert.equal(detached.detached.length, 1)
      assert.equal(detached.detached[0]!.countReleased, true)
      const v2 = await fork.connection!.getAccountInfo(
        deriveTokenPoolChainConfigV2Pda(new PublicKey(PROGRAM), SEPOLIA, new PublicKey(E)),
      )
      assert.equal(v2, null, 'the lane accounts are closed')
      const mid = await cct.getPoolGroupTokenMembership({
        poolProgramAddress: PROGRAM,
        tokenAddress: E,
      })
      assert.equal(mid.membership?.linkedLaneCount, linked - 1)
      // linked again: created under the chain pause (a new lane's send budget is measured on its
      // real accounts), then the pause lifted, the make-live check running on the relinked lane
      const pools = chainRecord.policy.connection.remotePools.map((p) => p.address)
      await cct.setPoolGroupChainPause({
        ...c,
        pausedOutbound: true,
        pausedInbound: true,
        getChain,
        wallet: wallet(),
      })
      await cct.initPoolGroupLanes({
        ...c,
        lanes: [
          {
            tokenAddress: E,
            remoteTokenAddress: TKE,
            remoteTokenDecimals: 18,
            remotePoolAddresses: pools,
          },
        ],
        typeSource: {
          connection: 'default',
          remotePool: 'default',
          fee: 'default',
          destOverhead: 'default',
          rateLimit: 'default',
          security: 'default',
        },
        getChain,
        wallet: wallet(),
      })
      const lifted = await cct.setPoolGroupChainPause({
        ...c,
        pausedOutbound: false,
        pausedInbound: false,
        getChain,
        wallet: wallet(),
      })
      assert.ok(
        lifted.goingLive.some((l) => l.tokenAddress === E),
        'the relinked lane goes live through the make-live check',
      )
      const relinked = await cct.getPoolGroupLane({ poolProgramAddress: PROGRAM, ...lane(E) })
      assert.equal(relinked.kind, 'linked')
      assert.equal(relinked.poolGroupAddress, G2)
      assert.equal(relinked.memberCounted, true)
      assert.equal(relinked.pausedOutbound, false)
      const after = await cct.getPoolGroupTokenMembership({
        poolProgramAddress: PROGRAM,
        tokenAddress: E,
      })
      assert.equal(after.membership?.linkedLaneCount, linked)
    })
  },
)
