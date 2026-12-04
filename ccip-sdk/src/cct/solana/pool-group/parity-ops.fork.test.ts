/**
 * S8c on a Surfpool fork of Solana Devnet, upgraded in place to the 2h program (the shared 2h
 * setup): the token pause (a lane proof, a co-signed pause before any relationship, a pause another
 * group holds, the lift judged by the make-live check), the lane reads' fail-closed codes and token
 * pause, and the G2 / G7 pre-flights. Every write lands on the local fork only.
 *
 * Run (through the private-RPC wrapper): `FORK_TESTS=1 node --test
 * src/cct/solana/pool-group/parity-ops.fork.test.ts` (needs `surfpool` and the 2h binary).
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
  surfnetRequest,
} from '../../../solana/__tests__/surfpool.ts'
import { SolanaChain } from '../../../solana/index.ts'
import { CCTParamsInvalidError } from '../../errors.ts'
import { SolanaTokenManager } from '../index.ts'
import { deriveTokenPoolConfigPda } from '../programs/token-pool.ts'
import { FORK_FIXTURE_GROUPS, forkTo2h, has2hBinary, stateRentExcess } from './__tests__/fork-2h.ts'
import { decodePoolGroupIdlAccount } from './accounts.ts'
import { setGroupRolesOnFork } from './roles.test.helpers.ts'

const PROGRAM = '22P6h4QV5wswBX63KCncFGctC9dyVRMjykBBDdhwXjg7'
const [G2, BDIS] = FORK_FIXTURE_GROUPS.map((g) => g.toBase58()) as [string, string]
const PORT = 18_991
const SEPOLIA = networkInfo('ethereum-testnet-sepolia').chainSelector

const isParam = (param: string, text?: RegExp) => (e: unknown) =>
  e instanceof CCTParamsInvalidError &&
  e.context.param === param &&
  (!text || text.test(String(e.message)))

describe(
  'S8c parity ops: token pause, fail-closed reads, pre-flights (Devnet fork, 2h)',
  { skip: !isSurfpoolAvailable() || !has2hBinary(), timeout: 900_000 },
  () => {
    const fork: { surfpool?: SurfpoolInstance; connection?: SolanaChain['connection'] } = {}
    let cct: SolanaTokenManager
    let getChain: ChainGetter
    const [pauser, tokenOwner] = [Keypair.generate(), Keypair.generate()]
    const wallet = (k: Keypair) => new AnchorWallet(k)
    const ref = (poolGroupAddress: string) => ({ poolProgramAddress: PROGRAM, poolGroupAddress })
    let bdisLanes: { tokenAddress: string; remoteChainSelector: bigint }[]
    let g2Mint: string

    /** Rewrites a pool `State` on the fork: its owner, or its decimals byte. */
    async function patchState(mint: string, patch: (data: Buffer, owner: PublicKey) => void) {
      const connection = fork.connection!
      const state = deriveTokenPoolConfigPda(new PublicKey(PROGRAM), new PublicKey(mint))
      const info = await connection.getAccountInfo(state)
      assert.ok(info, `${mint} has a pool State`)
      const owner = decodePoolGroupIdlAccount('state', info.data, state.toBase58()).config.owner
      const data = Buffer.from(info.data)
      patch(data, owner)
      await surfnetRequest(connection, 'surfnet_setAccount', [
        state.toBase58(),
        {
          data: data.toString('hex'),
          lamports: info.lamports,
          owner: info.owner.toBase58(),
          executable: false,
        },
      ])
    }

    before(async () => {
      const started = await startFork({ upstreamUrl: rpcEndpoint('RPC_SOLANA_DEVNET'), port: PORT })
      Object.assign(fork, started)
      const chain = new SolanaChain(started.connection, networkInfo('solana-devnet'), {
        apiClient: null,
      })
      cct = SolanaTokenManager.fromChain(chain)
      await forkTo2h(chain)
      const sepolia = await EVMChain.fromUrl(await reachableRpcEndpoint('RPC_SEPOLIA'))
      getChain = async (selector) => {
        if (selector === SEPOLIA) return sepolia
        throw new CCTParamsInvalidError('test', 'getChain', `no RPC for ${selector}`)
      }
      for (const key of [pauser, tokenOwner]) {
        const sig = await started.connection.requestAirdrop(key.publicKey, 10 * LAMPORTS_PER_SOL)
        await started.connection.confirmTransaction(sig)
      }
      await setGroupRolesOnFork(started.connection, new PublicKey(BDIS), {
        PAUSER_ROLE: [pauser.publicKey, tokenOwner.publicKey],
        UNPAUSER_ROLE: [pauser.publicKey],
        CONFIG_ROLE: [pauser.publicKey],
      })
      await setGroupRolesOnFork(started.connection, new PublicKey(G2), {
        PAUSER_ROLE: [pauser.publicKey],
      })
      bdisLanes = (await cct.getPoolGroupLanes(ref(BDIS))).map((l) => ({
        tokenAddress: l.tokenAddress,
        remoteChainSelector: l.remoteChainSelector,
      }))
      assert.ok(bdisLanes.length >= 2, 'BDiS has two linked lanes')
      const g2 = await cct.getPoolGroupLanes(ref(G2))
      const other = g2.find((l) => !bdisLanes.some((b) => b.tokenAddress === l.tokenAddress))
      assert.ok(other, 'G2 has a lane of a mint BDiS does not hold')
      g2Mint = other.tokenAddress
    })
    after(() => stopFork(fork))

    it('the migrated lanes read healthy: no fail-closed code, decimals bound and equal', async () => {
      for (const lane of bdisLanes) {
        const r = await cct.getPoolGroupLane({ poolProgramAddress: PROGRAM, ...lane })
        assert.equal(r.extRevision, 1)
        assert.deepEqual(r.failsClosedFtf.inbound, null)
        assert.equal(r.tokenPause, null)
        if (r.rateLimitDecimals !== null) assert.equal(r.rateLimitDecimals, r.tokenDecimals)
        assert.equal(r.failsClosed.inbound, null, r.failsClosed.inbound?.reason ?? 'none')
      }
    })

    it('S9e: a two-pair token pause on over-funded Devnet States lands in one instruction (top-up only)', async () => {
      const mints = [...new Set(bdisLanes.map((l) => l.tokenAddress))].slice(0, 2)
      assert.equal(mints.length, 2, "BDiS's lanes hold two mints")
      // a mint without a slot gets one (64 B): the resize
      const slotted = await Promise.all(
        mints.map(
          async (m) =>
            (
              await cct.getPoolGroupTokenMembership({
                poolProgramAddress: PROGRAM,
                tokenAddress: m,
              })
            ).membership !== null,
        ),
      )
      const grows = slotted.map((x) => (x ? 0 : 64))
      const funded = await Promise.all(
        mints.map((m, i) => stateRentExcess(fork.connection!, new PublicKey(m), grows[i])),
      )
      // the case the c8169a8 build refunded (and failed beside a top-up, UnbalancedInstruction)
      for (const f of funded) assert.ok(f.excess > 0, `an over-funded State (${f.excess})`)
      const r = await cct.setPoolGroupTokenPause({
        ...ref(BDIS),
        tokenAddresses: mints,
        pausedInbound: true,
        wallet: wallet(pauser),
      })
      assert.equal(r.transactions.length, 1, 'both pairs in one transaction')
      const paused = await Promise.all(
        mints.map((m) => stateRentExcess(fork.connection!, new PublicKey(m))),
      )
      for (const [i, p] of paused.entries()) {
        assert.equal(p.length, funded[i]!.length + grows[i]!, 'the 64 B slot was written')
        assert.equal(p.lamports, funded[i]!.lamports, 'no lamport refunded')
      }
      // lifted again (judged going live), so the cases below start from no pause
      await cct.setPoolGroupTokenPause({
        ...ref(BDIS),
        tokenAddresses: mints,
        pausedInbound: false,
        getChain,
        wallet: wallet(pauser),
      })
      for (const lane of bdisLanes.filter((l) => mints.includes(l.tokenAddress))) {
        const read = await cct.getPoolGroupLane({ poolProgramAddress: PROGRAM, ...lane })
        assert.deepEqual(read.tokenPause, { group: BDIS, outbound: false, inbound: false })
      }
    })

    it('token pause by lane proof: the lane pauses outbound (scope token), a lift is judged', async () => {
      const lane = bdisLanes[0]!
      const r = await cct.setPoolGroupTokenPause({
        ...ref(BDIS),
        tokenAddresses: [lane.tokenAddress],
        pausedOutbound: true,
        wallet: wallet(pauser),
      })
      assert.equal(r.transactions.length, 1)
      const read = await cct.getPoolGroupLane({ poolProgramAddress: PROGRAM, ...lane })
      assert.deepEqual(read.tokenPause, { group: BDIS, outbound: true, inbound: false })
      assert.equal(read.pausedOutbound, true)
      assert.equal(read.pausedInbound, false)
      // nothing changes: nothing built
      const again = await cct.generateUnsignedSetPoolGroupTokenPause({
        ...ref(BDIS),
        tokenAddresses: [lane.tokenAddress],
        pausedOutbound: true,
        payer: pauser.publicKey.toBase58(),
      })
      assert.equal(again.transactions.length, 0)
      // a stranger without a pause role is refused before any simulation
      await assert.rejects(
        cct.generateUnsignedSetPoolGroupTokenPause({
          ...ref(BDIS),
          tokenAddresses: [lane.tokenAddress],
          pausedOutbound: false,
          payer: Keypair.generate().publicKey.toBase58(),
        }),
        isParam('authority'),
      )
    })

    it('review S8c M2: the lift of a healthy lane lands, judged (the make-live check ran on it)', async () => {
      const lane = bdisLanes[0]!
      // precondition: the lane is healthy, and its lane check passes (else the lift is refused)
      const pre = await cct.getPoolGroupLane({ poolProgramAddress: PROGRAM, ...lane })
      assert.equal(pre.failsClosed.outbound, null, pre.failsClosed.outbound?.reason ?? 'none')
      assert.equal(pre.failsClosed.inbound, null, pre.failsClosed.inbound?.reason ?? 'none')
      const check = await cct.checkMultiTokenPoolLane({ ...lane, poolAddress: PROGRAM, getChain })
      // the paused direction is reported as such; nothing else may fail
      const errors = check.findings.filter(
        (f) => f.severity === 'error' && f.check !== 'LANE_PAUSED',
      )
      assert.deepEqual(errors, [], 'the lane check passes on the paused lane')
      const lifted = await cct.setPoolGroupTokenPause({
        ...ref(BDIS),
        tokenAddresses: [lane.tokenAddress],
        pausedOutbound: false,
        getChain,
        wallet: wallet(pauser),
      })
      assert.ok(lifted.transactions.length > 0)
      assert.ok(
        lifted.affectedLanes.some((l) => l.tokenAddress === lane.tokenAddress),
        'the lift reports the lane',
      )
      assert.ok(
        lifted.goingLive.some((l) => l.tokenAddress === lane.tokenAddress),
        'the judgement saw the lane go live',
      )
      const back = await cct.getPoolGroupLane({ poolProgramAddress: PROGRAM, ...lane })
      assert.deepEqual(back.tokenPause, { group: BDIS, outbound: false, inbound: false })
      assert.equal(back.pausedOutbound, false)
      assert.equal(back.failsClosed.outbound, null)
    })

    it('review S8c M2: the lift of a lane that fails its going-live check is refused by the guard', async () => {
      const lane = bdisLanes[1]!
      await cct.setPoolGroupTokenPause({
        ...ref(BDIS),
        tokenAddresses: [lane.tokenAddress],
        pausedOutbound: true,
        wallet: wallet(pauser),
      })
      // without getChain the going-live check cannot read the lane's remote side (an EVM chain the
      // SDK reads, so no attestation stands in): REMOTE_UNREADABLE, an error finding
      await assert.rejects(
        cct.setPoolGroupTokenPause({
          ...ref(BDIS),
          tokenAddresses: [lane.tokenAddress],
          pausedOutbound: false,
          wallet: wallet(pauser),
        }),
        (e: unknown) =>
          e instanceof CCTParamsInvalidError &&
          e.context.param === 'guards' &&
          /REMOTE_UNREADABLE/.test(e.message),
      )
      const still = await cct.getPoolGroupLane({ poolProgramAddress: PROGRAM, ...lane })
      assert.equal(still.tokenPause?.outbound, true, 'the refused lift kept the pause')
      // with the remote readable, the same lift lands
      await cct.setPoolGroupTokenPause({
        ...ref(BDIS),
        tokenAddresses: [lane.tokenAddress],
        pausedOutbound: false,
        getChain,
        wallet: wallet(pauser),
      })
    })

    it('a pause before any relationship needs the token owner; another group cannot take it', async () => {
      // G2's mint has no relationship with BDiS: refused without its owner
      await assert.rejects(
        cct.generateUnsignedSetPoolGroupTokenPause({
          ...ref(BDIS),
          tokenAddresses: [g2Mint],
          pausedInbound: true,
          payer: pauser.publicKey.toBase58(),
        }),
        isParam('tokenAddresses[0]', /TokenPauseNoRelationship/),
      )
      // the test key owns the mint's pool on the fork, holds PAUSER in BDiS, and co-signs
      await patchState(g2Mint, (data, owner) => {
        const at = data.indexOf(owner.toBuffer(), 8)
        assert.ok(at > 0)
        tokenOwner.publicKey.toBuffer().copy(data, at)
      })
      await cct.setPoolGroupTokenPause({
        ...ref(BDIS),
        tokenAddresses: [g2Mint],
        pausedInbound: true,
        tokenOwner: tokenOwner.publicKey.toBase58(),
        wallet: wallet(tokenOwner),
      })
      // G2's lane of the mint ignores another group's tail
      const g2Lane = (await cct.getPoolGroupLanes(ref(G2))).find((l) => l.tokenAddress === g2Mint)!
      assert.deepEqual(g2Lane.tokenPause, { group: BDIS, outbound: false, inbound: true })
      // G2 (related by its lane) cannot take a slot BDiS holds with a pause in force
      await assert.rejects(
        cct.generateUnsignedSetPoolGroupTokenPause({
          ...ref(G2),
          tokenAddresses: [g2Mint],
          pausedOutbound: true,
          payer: pauser.publicKey.toBase58(),
        }),
        isParam('tokenAddresses[0]', /TokenPauseHeldByOtherGroup/),
      )
    })

    it('G2 on the read: a mint whose decimals differ from its bound record fails closed both ways', async () => {
      const lane = bdisLanes[1]!
      const before = await cct.getPoolGroupLane({ poolProgramAddress: PROGRAM, ...lane })
      // precondition (review S8c m7): the lane draws RATE_LIMIT from a bound record
      assert.notEqual(before.typeSource?.rateLimit.kind, 'inline')
      assert.notEqual(before.rateLimitDecimals, null)
      const decimals = before.tokenDecimals
      // State.config.decimals: discriminator, version, token program, mint
      await patchState(lane.tokenAddress, (data) => data.writeUInt8((decimals + 1) % 256, 73))
      const read = await cct.getPoolGroupLane({ poolProgramAddress: PROGRAM, ...lane })
      assert.equal(read.failsClosed.outbound?.code, 'InvalidRateLimitPolicyDecimals')
      assert.equal(read.failsClosed.inbound?.code, 'InvalidRateLimitPolicyDecimals')
      await patchState(lane.tokenAddress, (data) => data.writeUInt8(decimals, 73))
    })

    it('G7: a record fee at 100% BPS is refused before any simulation', async () => {
      await assert.rejects(
        cct.generateUnsignedSetPoolGroupChainPolicy({
          ...ref(BDIS),
          remoteChainSelector: bdisLanes[0]!.remoteChainSelector,
          section: { recordType: 'fee', finalityTransferFeeBps: 10_000 },
          detachFromPoolGroupDefault: true,
          payer: pauser.publicKey.toBase58(),
        }),
        // the parser already holds a BPS fee below 100% (G7), before any read
        isParam('section.finalityTransferFeeBps', /9999/),
      )
    })
  },
)
