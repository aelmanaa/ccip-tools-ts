/**
 * 2h group 3 governance over a member's hand-linked lanes (S9b, S9 §5.2 `detach-exits.fork`, G11) on
 * a Surfpool fork of Solana Devnet. The Devnet group BDiS… (linked lanes; migrated, fee tokens
 * listed and members bound by the shared 2h setup) gets test role holders on the fork: an admin
 * (owner, CONFIG, pause roles), a CONNECTION holder and a POLICY holder; the lane mint's pool owner
 * becomes a test key.
 *
 * It proves: the token owner's unlink is refused under each pause the group sets (the token pause,
 * the lane's, the chain's, the group's: the SDK names it before any simulation); the detach gate
 * (`POLICY_ROLE` alone is refused, `CONNECTION_ROLE` detaches under every pause); the exact
 * acknowledgement list; the refund to the token owner's wallet, the closed lane accounts and the
 * released count, read back and from the `LaneDetached` events; and, once the lane mint (linked
 * before 2h, never a member) joins, the owner's leave refused under the group's pause
 * (`MemberPausedByGroup`) while a group admin's removal builds.
 *
 * Run: `with-private-rpcs.sh node --test src/cct/solana/pool-group/detach-exits.fork.test.ts` from
 * `ccip-sdk` (needs `surfpool`).
 */

import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'

import { Wallet as AnchorWallet } from '@coral-xyz/anchor'
import { Keypair, LAMPORTS_PER_SOL, PublicKey } from '@solana/web3.js'

import '../../../index.ts'
import { rpcEndpoint } from '../../../../../scripts/test-endpoints.ts'
import { networkInfo } from '../../../networks.ts'
import {
  type SurfpoolInstance,
  isSurfpoolAvailable,
  startFork,
  stopFork,
  surfnetRequest,
} from '../../../solana/__tests__/surfpool.ts'
import { SolanaChain } from '../../../solana/index.ts'
import { deriveTokenPoolChainConfigV2Pda } from '../../../solana/token-pool.ts'
import { CCTParamsInvalidError } from '../../errors.ts'
import { SolanaTokenManager } from '../index.ts'
import { deriveTokenPoolConfigPda } from '../programs/token-pool.ts'
import { forkTo2h, has2hBinary } from './__tests__/fork-2h.ts'
import { decodePoolGroupIdlAccount } from './accounts.ts'
import { setGroupRolesOnFork } from './roles.test.helpers.ts'

const PROGRAM = '22P6h4QV5wswBX63KCncFGctC9dyVRMjykBBDdhwXjg7'
const LINKED_GROUP = 'BDiSFAren1qkqK5BjT3JpFNbbTbawoC6YxVghrAwDGbt'
const PORT = 18_979

const isParam = (param: string, text?: RegExp) => (e: unknown) =>
  e instanceof CCTParamsInvalidError && e.context.param === param && (!text || text.test(e.message))

describe(
  'pool-group detach and pause-honouring exits (2h group 3, Devnet fork, BDiS)',
  { skip: !isSurfpoolAvailable() || !has2hBinary(), timeout: 1_200_000 },
  () => {
    const fork: { surfpool?: SurfpoolInstance; connection?: SolanaChain['connection'] } = {}
    let cct: SolanaTokenManager
    let chain: SolanaChain
    const [admin, connectionHolder, policyHolder, tokenOwner] = [
      Keypair.generate(),
      Keypair.generate(),
      Keypair.generate(),
      Keypair.generate(),
    ]
    const ref = { poolProgramAddress: PROGRAM, poolGroupAddress: LINKED_GROUP }
    const w = (k: Keypair) => new AnchorWallet(k)
    let mint: string
    let lanes: { tokenAddress: string; remoteChainSelector: bigint }[]
    let first: { tokenAddress: string; remoteChainSelector: bigint }

    before(async () => {
      const started = await startFork({ upstreamUrl: rpcEndpoint('RPC_SOLANA_DEVNET'), port: PORT })
      Object.assign(fork, started)
      const { connection } = started
      chain = new SolanaChain(connection, networkInfo('solana-devnet'), { apiClient: null })
      cct = SolanaTokenManager.fromChain(chain)
      await forkTo2h(chain)
      for (const key of [admin, connectionHolder, policyHolder, tokenOwner]) {
        const sig = await connection.requestAirdrop(key.publicKey, 10 * LAMPORTS_PER_SOL)
        await connection.confirmTransaction(sig)
      }
      await setGroupRolesOnFork(
        connection,
        new PublicKey(LINKED_GROUP),
        {
          CONFIG_ROLE: [admin.publicKey],
          PAUSER_ROLE: [admin.publicKey],
          UNPAUSER_ROLE: [admin.publicKey],
          CONNECTION_ROLE: [connectionHolder.publicKey],
          POLICY_ROLE: [policyHolder.publicKey],
        },
        admin.publicKey,
      )
      const linked = (await cct.getPoolGroupLanes(ref)).filter((l) => l.kind === 'linked')
      assert.ok(linked.length, 'BDiS has a linked lane')
      mint = linked[0]!.tokenAddress
      lanes = linked
        .filter((l) => l.tokenAddress === mint)
        .map((l) => ({ tokenAddress: l.tokenAddress, remoteChainSelector: l.remoteChainSelector }))
      first = lanes[0]!
      // the lane mint's pool owner becomes the test key
      const state = deriveTokenPoolConfigPda(new PublicKey(PROGRAM), new PublicKey(mint))
      const info = await connection.getAccountInfo(state)
      assert.ok(info)
      const owner = decodePoolGroupIdlAccount('state', info.data, state.toBase58()).config.owner
      const data = Buffer.from(info.data)
      const at = data.indexOf(owner.toBuffer(), 8)
      assert.ok(at > 0)
      tokenOwner.publicKey.toBuffer().copy(data, at)
      await surfnetRequest(connection, 'surfnet_setAccount', [
        state.toBase58(),
        {
          data: data.toString('hex'),
          lamports: info.lamports,
          owner: info.owner.toBase58(),
          executable: false,
        },
      ])
    })
    after(() => stopFork(fork))

    it("the token owner's unlink is refused under each pause its group sets (token, lane, chain, group), named before any simulation", async () => {
      const unlink = () =>
        cct.generateUnsignedUnlinkPoolGroupLanes({
          ...ref,
          remoteChainSelector: first.remoteChainSelector,
          tokenAddresses: [mint],
          payer: tokenOwner.publicKey.toBase58(),
        })
      // the pauses are added from the last one the pre-flight checks to the first, so each
      // refusal names the newest (no lift, so no make-live check)
      await cct.setPoolGroupTokenPause({
        ...ref,
        tokenAddresses: [mint],
        pausedOutbound: true,
        wallet: w(admin),
      })
      await assert.rejects(unlink(), isParam('tokenAddresses[0]', /token pause.*LanePausedByGroup/))
      await cct.setPoolGroupLanePause({
        ...ref,
        tokenAddress: mint,
        remoteChainSelectors: [first.remoteChainSelector],
        pausedInbound: true,
        wallet: w(admin),
      })
      await assert.rejects(unlink(), isParam('tokenAddresses[0]', /lane's pause/))
      await cct.setPoolGroupChainPause({
        ...ref,
        remoteChainSelector: first.remoteChainSelector,
        pausedOutbound: true,
        wallet: w(admin),
      })
      await assert.rejects(unlink(), isParam('tokenAddresses[0]', /chain's pause/))
      await cct.setPoolGroupPause({ ...ref, paused: true, wallet: w(admin) })
      await assert.rejects(unlink(), isParam('tokenAddresses[0]', /group pause/))
    })

    it('detach: POLICY_ROLE alone is refused; the acknowledgement list is exact', async () => {
      const detach = {
        ...ref,
        remoteChainSelector: first.remoteChainSelector,
        tokenAddresses: [mint],
        confirmDetach: true as const,
      }
      await assert.rejects(
        cct.generateUnsignedDetachPoolGroupMemberLanes({
          ...detach,
          payer: policyHolder.publicKey.toBase58(),
        }),
        isParam('authority', /detach_member_lanes/),
      )
      const { confirmDetach: _, ...unconfirmed } = detach
      await assert.rejects(
        cct.generateUnsignedDetachPoolGroupMemberLanes({
          ...unconfirmed,
          payer: connectionHolder.publicKey.toBase58(),
        } as never),
        isParam('confirmDetach'),
      )
      await assert.rejects(
        cct.generateUnsignedDetachPoolGroupMemberLanes({
          ...detach,
          acknowledgeStoppedLanes: [{ tokenAddress: mint, remoteChainSelector: 1n }],
          payer: connectionHolder.publicKey.toBase58(),
        }),
        isParam('acknowledgeStoppedLanes', /the list is exact/),
      )
    })

    it("CONNECTION_ROLE detaches under every pause: refund to the token owner's wallet, accounts closed, count released", async () => {
      const before = await cct.getPoolGroupTokenMembership({
        poolProgramAddress: PROGRAM,
        tokenAddress: mint,
      })
      const wallet = await chain.connection.getBalance(tokenOwner.publicKey)
      let released = 0
      for (const l of lanes) {
        const unsigned = await cct.generateUnsignedDetachPoolGroupMemberLanes({
          ...ref,
          remoteChainSelector: l.remoteChainSelector,
          tokenAddresses: [mint],
          confirmDetach: true,
          payer: connectionHolder.publicKey.toBase58(),
        })
        assert.deepEqual(unsigned.expectedEvents, ['LaneDetached'])
        const r = await cct.detachPoolGroupMemberLanes({
          ...ref,
          remoteChainSelector: l.remoteChainSelector,
          tokenAddresses: [mint],
          confirmDetach: true,
          wallet: w(connectionHolder),
        })
        assert.equal(r.detached.length, 1)
        assert.equal(r.detached[0]!.refundedTo, tokenOwner.publicKey.toBase58())
        assert.ok(r.detached[0]!.lamports > 0)
        if (r.detached[0]!.countReleased) released++
        assert.ok(r.events?.some((e) => e.name === 'LaneDetached'))
        const v2 = await chain.connection.getAccountInfo(
          deriveTokenPoolChainConfigV2Pda(
            new PublicKey(PROGRAM),
            l.remoteChainSelector,
            new PublicKey(mint),
          ),
        )
        assert.equal(v2, null, 'the lane accounts are closed')
      }
      assert.ok((await chain.connection.getBalance(tokenOwner.publicKey)) > wallet)
      const after = await cct.getPoolGroupTokenMembership({
        poolProgramAddress: PROGRAM,
        tokenAddress: mint,
      })
      assert.equal(
        after.membership?.linkedLaneCount,
        (before.membership?.linkedLaneCount ?? 0) - released,
      )
    })

    it("the owner's leave is refused under its group's pause (MemberPausedByGroup); a group admin's removal is not", async () => {
      // the lane mint (linked before 2h, never a member) joins the open group, still paused
      await cct.setPoolGroupSettings({ ...ref, openMembership: true, wallet: w(admin) })
      const join = {
        ...ref,
        expectedOwner: admin.publicKey.toBase58(),
        poolGroupMembers: [{ tokenAddress: mint, remoteTokens: [] }],
      }
      let acknowledgeStoppedLanes: { tokenAddress: string; remoteChainSelector: bigint }[] = []
      try {
        await cct.generateUnsignedJoinPoolGroup({ ...join, payer: tokenOwner.publicKey.toBase58() })
      } catch (err) {
        // its lanes elsewhere stop at the join (rules 1 and 2): stated here from the refusal
        if (!isParam('acknowledgeStoppedLanes')(err)) throw err
        acknowledgeStoppedLanes = (err as CCTParamsInvalidError).context.lanes as never
      }
      await cct.joinPoolGroup({ ...join, acknowledgeStoppedLanes, wallet: w(tokenOwner) })
      await assert.rejects(
        cct.generateUnsignedClosePoolGroupMembers({
          ...ref,
          tokenAddresses: [mint],
          payer: tokenOwner.publicKey.toBase58(),
        }),
        isParam('tokenAddresses[0]', /group pause.*MemberPausedByGroup/),
      )
      const removal = await cct.generateUnsignedClosePoolGroupMembers({
        ...ref,
        tokenAddresses: [mint],
        payer: admin.publicKey.toBase58(),
      })
      assert.ok(removal.transactions.length > 0)
      assert.ok(removal.expectedEvents?.includes('GroupMemberLeft'))
    })
  },
)
