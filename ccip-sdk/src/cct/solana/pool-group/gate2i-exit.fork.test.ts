/**
 * 2i release gate (note 40), item 4: `group_exit` on the short-delays build of the final 2i sources
 * (`7915cf6`, feature `short-governance-delays`): the token owner files an exit notice against a
 * pause, closes it; a stranger's close is refused until the notice expires, then lands; the token
 * leaves under a matured notice, and its left slot is released with the lane-PDA proof once the
 * release delay passed.
 *
 * Run: `FORK_TESTS=1 node --test src/cct/solana/pool-group/gate2i-exit.fork.test.ts`
 */

import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { after, before, describe, it } from 'node:test'

import {
  type Keypair,
  PublicKey,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from '@solana/web3.js'

import '../../../index.ts'
import { deriveTokenPoolChainConfigV2Pda } from '../../../solana/token-pool.ts'
import { type EvmRemoteMock, startEvmRemote } from './__tests__/evm-remote-mock.ts'
import {
  type DrivenGroup,
  cctOf,
  configureChainRecord,
  drivenGroup,
  newGroup,
  newPoolToken,
  openDrivenLanes,
} from './__tests__/local-2i-group.ts'
import {
  type Local2i,
  POOL_GROUPS_2I_SHORT_SHA256,
  POOL_GROUPS_2I_SHORT_SO,
  hasLocal2i,
  startLocal2i,
  stopAll,
  wallet,
} from './__tests__/local-2i.ts'
import { poolGroupPdas } from './accounts.ts'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

describe(
  'gate 2i: group_exit on the short-delays build (item 4)',
  {
    skip: !hasLocal2i() || !existsSync(POOL_GROUPS_2I_SHORT_SO),
    timeout: 1_800_000,
  },
  () => {
    let local: Local2i
    let evm: EvmRemoteMock
    let g: DrivenGroup
    let stranger: Keypair
    let delays: {
      ownerExitDelay: bigint
      ownerExitWindow: bigint
      leftSlotReleaseDelay: bigint
      testBuild: boolean
    }
    const mint = () => g.mints[0]!

    /** Waits until the validator clock passes `unix`. */
    async function waitClock(unix: bigint) {
      for (;;) {
        const slot = await local.connection.getSlot('confirmed')
        const t = await local.connection.getBlockTime(slot)
        if (t !== null && BigInt(t) > unix) return
        await sleep(1_000)
      }
    }
    const now = async () =>
      BigInt((await local.connection.getBlockTime(await local.connection.getSlot('confirmed')))!)
    before(async () => {
      local = await startLocal2i({
        poolSo: POOL_GROUPS_2I_SHORT_SO,
        poolSha256: POOL_GROUPS_2I_SHORT_SHA256,
      })
      evm = await startEvmRemote()
      stranger = await local.funded()
      g = await drivenGroup(local, evm, { members: 1 })
      delays = await cctOf(local).getPoolGroupGovernanceDelays({
        poolProgramAddress: local.pool.toBase58(),
      })
      console.log('governance delays (short build):', delays)
      assert.equal(delays.testBuild, true)
      assert.ok(delays.ownerExitDelay < 3_600n && delays.leftSlotReleaseDelay < 3_600n)
      // the group pauses the token (a token pause covers every lane of the mint)
      await cctOf(local).setPoolGroupTokenPause({
        ...g.group,
        tokenAddresses: [mint()],
        pausedOutbound: true,
        pausedInbound: true,
        wallet: wallet(g.owner),
      })
    })
    after(async () => {
      await stopAll(evm, local)
    })

    it('the token owner files a notice against the pause and closes it', async () => {
      const cct = cctOf(local)
      const filed = await cct.filePoolGroupExitNotice({
        ...g.group,
        tokenAddress: mint(),
        wallet: wallet(g.owner),
      })
      assert.ok(filed.transactions.length >= 1)
      const notices = await local.connection.getProgramAccounts(local.pool, {
        filters: [{ dataSize: 8 + 1 + 1 + 32 + 32 + 32 + 8 + 16 }],
      })
      assert.equal(notices.length, 1, 'one GroupExitNotice')
      await cct.closePoolGroupExitNotice({
        ...g.group,
        tokenAddress: mint(),
        wallet: wallet(g.owner),
      })
      const after = await local.connection.getProgramAccounts(local.pool, {
        filters: [{ dataSize: 8 + 1 + 1 + 32 + 32 + 32 + 8 + 16 }],
      })
      assert.equal(after.length, 0, 'closed by the owner')
    })

    it('a stranger cannot close a live notice; once expired, anyone closes it (rent to the filer)', async () => {
      const cct = cctOf(local)
      await cct.filePoolGroupExitNotice({
        ...g.group,
        tokenAddress: mint(),
        wallet: wallet(g.owner),
      })
      const filedAt = await now()
      await assert.rejects(
        cct.closePoolGroupExitNotice({
          ...g.group,
          tokenAddress: mint(),
          wallet: wallet(stranger),
        }),
        (e: unknown) => e instanceof Error,
      )
      await waitClock(filedAt + delays.ownerExitDelay + delays.ownerExitWindow + 2n)
      const before = await local.connection.getBalance(g.owner.publicKey)
      await cct.closePoolGroupExitNotice({
        ...g.group,
        tokenAddress: mint(),
        wallet: wallet(stranger),
      })
      const afterBal = await local.connection.getBalance(g.owner.publicKey)
      assert.ok(afterBal > before, 'the rent went back to the filer')
    })

    it("item 3: the token owner's opt-out close under a token pause: no notice, immature, matured, expired", async () => {
      const cct = cctOf(local)
      // a token owner holding no group role (a role's close passes any pause, G11)
      const tokenOwner = await local.funded(100)
      const group = await newGroup(local, g.owner, { openMembership: true })
      const mints: string[] = []
      for (let i = 0; i < 4; i++) mints.push(await newPoolToken(local, tokenOwner, 9))
      const remotes: { remoteToken: string; remotePool: string }[] = []
      for (const m of mints)
        remotes.push(
          await evm.addLane({
            solanaMint: m,
            solanaPoolProgram: local.pool.toBase58(),
            solanaSelector: local.chain.network.chainSelector,
          }),
        )
      await configureChainRecord(local, g.owner, group, { remotePools: [remotes[0]!.remotePool] })
      await cct.joinPoolGroup({
        ...group,
        poolGroupMembers: mints.map((tokenAddress, i) => ({
          tokenAddress,
          remoteTokens: [
            { remoteChainSelectors: [local.evm], token: remotes[i]!.remoteToken, decimals: 18 },
          ],
        })),
        expectedOwner: g.owner.publicKey.toBase58(),
        wallet: wallet(tokenOwner),
      })
      await openDrivenLanes(local, g.owner, group, evm.getChain, { tokenAddresses: mints })
      const [none, immature, matured, expired] = mints as [string, string, string, string]
      await cct.setPoolGroupTokenPause({
        ...group,
        tokenAddresses: mints,
        pausedOutbound: true,
        pausedInbound: true,
        wallet: wallet(g.owner),
      })
      const optOut = (m: string) => {
        const lane = { tokenAddress: m, remoteChainSelector: local.evm }
        return cct
          .setPoolGroupMemberRemoteTokens({
            ...group,
            removeChains: [lane],
            confirmDroppedLanes: [lane],
            closeDroppedLanes: true,
            confirmInFlightDrained: [lane],
            confirmRemoteOutboundStopped: [lane],
            getChain: evm.getChain,
            wallet: wallet(tokenOwner),
          })
          .then(
            () => 'landed',
            (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 240),
          )
      }
      const laneExists = async (m: string) =>
        !!(await local.connection.getAccountInfo(
          deriveTokenPoolChainConfigV2Pda(local.pool, local.evm, new PublicKey(m)),
        ))
      const file = (m: string) =>
        cct.filePoolGroupExitNotice({ ...group, tokenAddress: m, wallet: wallet(tokenOwner) })
      await file(expired)
      const expiredAt = await now()
      await file(matured)
      const maturedAt = await now()
      const outcomes: Record<string, string> = {}
      outcomes.none = await optOut(none)
      await file(immature)
      outcomes.immature = await optOut(immature)
      await waitClock(maturedAt + delays.ownerExitDelay + 1n)
      outcomes.matured = await optOut(matured)
      await waitClock(expiredAt + delays.ownerExitDelay + delays.ownerExitWindow + 2n)
      outcomes.expired = await optOut(expired)
      const lanes = {
        none: await laneExists(none),
        immature: await laneExists(immature),
        matured: await laneExists(matured),
        expired: await laneExists(expired),
      }
      console.log('EVIDENCE 3 notice variants:', JSON.stringify({ outcomes, lanes }))
      assert.notEqual(outcomes.none, 'landed')
      assert.notEqual(outcomes.immature, 'landed')
      assert.equal(outcomes.matured, 'landed')
      assert.notEqual(outcomes.expired, 'landed')
      assert.deepEqual(lanes, { none: true, immature: true, matured: false, expired: true })
    })

    it('the token leaves under a matured notice; its left slot is released after the delay (lane-PDA proof)', async () => {
      const cct = cctOf(local)
      await cct.filePoolGroupExitNotice({
        ...g.group,
        tokenAddress: mint(),
        wallet: wallet(g.owner),
      })
      const filedAt = await now()
      await waitClock(filedAt + delays.ownerExitDelay + 1n)
      const lane = { tokenAddress: mint(), remoteChainSelector: local.evm }
      // the token owner's opt-out: drop the chain from its member list and close the lane in the
      // same transaction (the token pause holds it paused; the matured notice stands in for "not paused")
      await cct.setPoolGroupMemberRemoteTokens({
        ...g.group,
        removeChains: [lane],
        confirmDroppedLanes: [lane],
        closeDroppedLanes: true,
        confirmInFlightDrained: [lane],
        confirmRemoteOutboundStopped: [lane],
        getChain: evm.getChain,
        wallet: wallet(g.owner),
      })
      await cct.closePoolGroupMembers({
        ...g.group,
        tokenAddresses: [mint()],
        wallet: wallet(g.owner),
      })
      const member = await local.connection.getAccountInfo(
        poolGroupPdas.groupMember(local.pool, new PublicKey(mint())),
      )
      assert.equal(member, null, 'the GroupMember is closed')
      // another group sees the slot as left by g
      const other = await newGroup(local, g.owner)
      const plan = await cct.getPoolGroupTokenPausePlan({ ...other, tokenAddress: mint() })
      console.log(
        'slot from another group after the leave:',
        plan.slot,
        plan.proposals.map((p) => p.operation),
      )
      assert.equal(plan.slot, 'otherLeft')
      const leftAt = await now()
      // before the release delay: refused (client-side by the planner's delay check, or by the program)
      if (delays.leftSlotReleaseDelay > 5n)
        await assert.rejects(
          cct.releasePoolGroupLeftSlot({
            ...g.group,
            tokenAddress: mint(),
            wallet: wallet(g.owner),
          }),
          (e: unknown) => e instanceof Error,
        )
      await waitClock(leftAt + delays.leftSlotReleaseDelay + 2n)
      const unsigned = await cct.generateUnsignedReleasePoolGroupLeftSlot({
        ...g.group,
        tokenAddress: mint(),
        payer: g.owner.publicKey.toBase58(),
      })
      // the proof: the token's lane PDA for every chain of the old group
      const laneV2 = deriveTokenPoolChainConfigV2Pda(local.pool, local.evm, new PublicKey(mint()))
      const ix = unsigned.transactions[0]!.instructions.find((i) => i.programId.equals(local.pool))!
      assert.ok(
        ix.keys.some((k) => k.pubkey.equals(laneV2)),
        'the release proves the chain by the lane PDA',
      )
      // the test bites: the same release without the lane-PDA proof is refused by the program
      const { blockhash } = await local.connection.getLatestBlockhash()
      const bad = new VersionedTransaction(
        new TransactionMessage({
          payerKey: g.owner.publicKey,
          recentBlockhash: blockhash,
          instructions: [
            new TransactionInstruction({
              programId: ix.programId,
              data: ix.data,
              keys: ix.keys.filter((k) => !k.pubkey.equals(laneV2)),
            }),
          ],
        }).compileToV0Message(),
      )
      bad.sign([g.owner])
      const sim = await local.connection.simulateTransaction(bad)
      console.log(
        'release without the lane proof:',
        sim.value.logs?.filter((l) => /Error/.test(l)).slice(-1),
      )
      assert.ok(sim.value.err, 'refused without the proof')
      await cct.releasePoolGroupLeftSlot({
        ...g.group,
        tokenAddress: mint(),
        wallet: wallet(g.owner),
      })
      const plan2 = await cct.getPoolGroupTokenPausePlan({ ...other, tokenAddress: mint() })
      assert.equal(plan2.slot, 'free', 'the slot is free after the release')
    })
  },
)
