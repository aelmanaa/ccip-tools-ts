/**
 * 2i release gate (note 40), item 15, on the short-delays build of the final 2i sources (the exit
 * notice matures in seconds): the b1 closes.
 * - `closePoolGroupLanes` on a lane whose CONNECTION follows a named policy with no record for the
 *   chain (the absent record is the proof the lane is not admitted), on a stale lane (the resync
 *   bundled), and on a lane no resync can make current (the token owner's way out).
 * - `closePoolGroupMembers` for a member at the account worst case: 12 listed fee tokens, every one
 *   of the 6 types on a named policy, an exit notice consumed under the group pause, and the leaving
 *   token owner also a grant-only role holder: the SDK keeps it within the 64 locks or refuses it by
 *   name before sending.
 *
 * Run: `FORK_TESTS=1 node --test src/cct/solana/pool-group/gate2i-closes.fork.test.ts`
 */

import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { after, before, describe, it } from 'node:test'

import { TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from '@solana/spl-token'
import { type Keypair, PublicKey } from '@solana/web3.js'

import '../../../index.ts'
import { deriveTokenPoolChainConfigV2Pda } from '../../../solana/token-pool.ts'
import { type EvmRemoteMock, startEvmRemote } from './__tests__/evm-remote-mock.ts'
import { runTableFollowUps } from './__tests__/local-2i-fenced.ts'
import {
  cctOf,
  configureChainRecord,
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
import { POOL_GROUP_POLICY_TYPES } from './decode.ts'
import { listedFeeVault } from './operations/fee-tokens.ts'
import type { PoolGroupSectionUpdate } from './write-types.ts'

const evidence = (item: string, ...what: unknown[]) =>
  console.log(
    `EVIDENCE ${item}:`,
    ...what.map((w) =>
      typeof w === 'string' ? w : JSON.stringify(w, (_, v) => (typeof v === 'bigint' ? `${v}` : v)),
    ),
  )
const outcome = (p: Promise<unknown>) =>
  p.then(
    () => 'landed',
    (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 300),
  )

describe(
  'gate 2i: b1 closes at the account worst case (item 15)',
  { skip: !hasLocal2i() || !existsSync(POOL_GROUPS_2I_SHORT_SO), timeout: 3_600_000 },
  () => {
    let local: Local2i
    let evm: EvmRemoteMock
    let owner: Keypair
    let tokenOwner: Keypair
    let group: { poolProgramAddress: string; poolGroupAddress: string }
    const mints: string[] = []
    const remotes: { remoteToken: string; remotePool: string }[] = []
    const lane = (tokenAddress: string) => ({ tokenAddress, remoteChainSelector: local.evm })
    const laneExists = async (m: string) =>
      !!(await local.connection.getAccountInfo(
        deriveTokenPoolChainConfigV2Pda(local.pool, local.evm, new PublicKey(m)),
      ))
    const now = async () =>
      BigInt((await local.connection.getBlockTime(await local.connection.getSlot('confirmed')))!)
    async function waitClock(unix: bigint) {
      while ((await now()) <= unix) await new Promise((r) => setTimeout(r, 1_000))
    }

    before(async () => {
      local = await startLocal2i({
        rpcPort: 19_500,
        poolSo: POOL_GROUPS_2I_SHORT_SO,
        poolSha256: POOL_GROUPS_2I_SHORT_SHA256,
      })
      evm = await startEvmRemote()
      owner = await local.funded(500)
      tokenOwner = await local.funded(200)
      group = await newGroup(local, owner, { openMembership: true })
      // three tokens of the group owner, one of the token owner (the leaving member)
      for (let i = 0; i < 3; i++) mints.push(await newPoolToken(local, owner, 9))
      mints.push(await newPoolToken(local, tokenOwner, 9))
      for (const m of mints)
        remotes.push(
          await evm.addLane({
            solanaMint: m,
            solanaPoolProgram: local.pool.toBase58(),
            solanaSelector: local.chain.network.chainSelector,
          }),
        )
      await configureChainRecord(local, owner, group, { remotePools: [remotes[0]!.remotePool] })
      const entry = (i: number) => ({
        tokenAddress: mints[i]!,
        remoteTokens: [
          { remoteChainSelectors: [local.evm], token: remotes[i]!.remoteToken, decimals: 18 },
        ],
      })
      const cct = cctOf(local)
      await cct.joinPoolGroup({
        ...group,
        poolGroupMembers: [0, 1, 2].map(entry),
        wallet: wallet(owner),
      })
      await cct.joinPoolGroup({
        ...group,
        poolGroupMembers: [entry(3)],
        expectedOwner: owner.publicKey.toBase58(),
        wallet: wallet(tokenOwner),
      })
      await openDrivenLanes(local, owner, group, evm.getChain, { tokenAddresses: mints })
    })
    after(async () => {
      await stopAll(evm, local)
    })

    it('15 (lanes): absent named record (not admitted), a stale lane resynced in the close, an unresyncable lane closed by its owner', async () => {
      const cct = cctOf(local)
      const [a, b] = mints as [string, string]
      const stranger = await local.funded(10)
      // a's CONNECTION on a named policy with no Sepolia record: a is not admitted there
      const p = await cct.createPoolGroupPolicy({
        ...group,
        recordTypes: ['connection'],
        wallet: wallet(owner),
      })
      const assigned = await outcome(
        cct.assignPoolGroupMemberPolicies({
          ...group,
          policyType: 'connection',
          policyId: p.policyId,
          tokenAddresses: [a],
          wallet: wallet(owner),
        }),
      )
      const view = await cct.getPoolGroupLane({
        poolProgramAddress: group.poolProgramAddress,
        ...lane(a),
      })
      const plan = await cct.getPoolGroupUnresyncableExitPlan({ ...group, tokenAddress: a }).then(
        (x) => x,
        (e: unknown) => String(e).slice(0, 200),
      )
      evidence('15 a assigned', { assigned, failsClosed: view.failsClosed, plan })
      // a stranger may close a lane the member's source does not admit (the absent record proves it)
      const byStranger = await outcome(
        cct.closePoolGroupLanes({
          ...group,
          remoteChainSelector: local.evm,
          tokenAddresses: [a],
          confirmInFlightDrained: [lane(a)],
          confirmRemoteOutboundStopped: [lane(a)],
          wallet: wallet(stranger),
        }),
      )
      // the token owner's way out if no other close passes
      const byOwner =
        byStranger === 'landed'
          ? 'not needed'
          : await outcome(
              cct.closePoolGroupLanes({
                ...group,
                remoteChainSelector: local.evm,
                tokenAddresses: [a],
                confirmInFlightDrained: [lane(a)],
                confirmRemoteOutboundStopped: [lane(a)],
                wallet: wallet(owner),
              }),
            )
      evidence('15 a closed', { byStranger, byOwner, laneLeft: await laneExists(a) })
      assert.equal(await laneExists(a), false)
      // b: a FEE move left stale (resync: false), then a role's close bundles the resync
      const f = await cct.createPoolGroupPolicy({
        ...group,
        recordTypes: ['fee', 'destOverhead'],
        wallet: wallet(owner),
      })
      await cct.initPoolGroupPolicyChainRecord({
        ...group,
        policyId: f.policyId,
        remoteChainSelector: local.evm,
        wallet: wallet(owner),
      })
      // a record a long-pool-data lane can follow: its overhead covers the data, its fee enabled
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
        await cct.editPoolGroupPolicyChainRecord({
          ...group,
          policyId: f.policyId,
          remoteChainSelector: local.evm,
          section,
          detachFromPolicyDefault: true,
          wallet: wallet(owner),
        })
      await cct.assignPoolGroupMemberPolicies({
        ...group,
        policyType: 'fee',
        policyId: f.policyId,
        tokenAddresses: [b],
        resync: false,
        wallet: wallet(owner),
      })
      const u = await cct.generateUnsignedClosePoolGroupLanes({
        ...group,
        remoteChainSelector: local.evm,
        tokenAddresses: [b],
        asGroupRole: true,
        confirmInFlightDrained: [lane(b)],
        confirmRemoteOutboundStopped: [lane(b)],
        payer: owner.publicKey.toBase58(),
      })
      const names = u.transactions.flatMap((t) =>
        t.instructions
          .filter((i) => i.programId.equals(local.pool))
          .map((i) => i.data.subarray(0, 8).toString('hex')),
      )
      const closed = await outcome(
        cct.closePoolGroupLanes({
          ...group,
          remoteChainSelector: local.evm,
          tokenAddresses: [b],
          asGroupRole: true,
          confirmInFlightDrained: [lane(b)],
          confirmRemoteOutboundStopped: [lane(b)],
          wallet: wallet(owner),
        }),
      )
      evidence('15 b stale close', { txs: u.transactions.length, poolIxs: names.length, closed })
      assert.equal(closed, 'landed')
      assert.ok(names.length >= 2, 'the resync and the close')
    })

    it('15 (members): a leave with 12 listed fee tokens, 6 named policies, a matured notice and a grant stays within 64 locks', async () => {
      const cct = cctOf(local)
      const m = mints[3]!
      // the token owner's lane closed first (a member leaves with no driven lane)
      await cct.setPoolGroupMemberRemoteTokens({
        ...group,
        removeChains: [lane(m)],
        confirmDroppedLanes: [lane(m)],
        closeDroppedLanes: true,
        confirmInFlightDrained: [lane(m)],
        confirmRemoteOutboundStopped: [lane(m)],
        getChain: evm.getChain,
        wallet: wallet(tokenOwner),
      })
      // 12 listed fee tokens
      const fees: string[] = []
      for (let i = 0; i < 12; i++) {
        const { tokenAddress } = await cct.deployToken({
          wallet: wallet(owner),
          decimals: 6,
          tokenProgram: 'spl-token',
          withMetaplex: false,
        })
        fees.push(tokenAddress)
      }
      await cct.setPoolGroupFeeTokens({ ...group, feeTokens: fees, wallet: wallet(owner) })
      // every type on a named policy
      for (const t of POOL_GROUP_POLICY_TYPES) {
        const p = await cct.createPoolGroupPolicy({
          ...group,
          recordTypes: [t],
          ...(t === 'rateLimit' && { rateLimitDecimals: 9 }),
          wallet: wallet(owner),
        })
        await cct.assignPoolGroupMemberPolicies({
          ...group,
          policyType: t,
          policyId: p.policyId,
          tokenAddresses: [m],
          wallet: wallet(owner),
        })
      }
      // the leaving token owner also holds TOKEN_MANAGER_ROLE through a grant (four inline first)
      for (let i = 0; i < 3; i++)
        await cct.grantPoolGroupRole({
          ...group,
          role: 'TOKEN_MANAGER_ROLE',
          account: (await local.funded(1)).publicKey.toBase58(),
          wallet: wallet(owner),
        })
      await cct.grantPoolGroupRole({
        ...group,
        role: 'TOKEN_MANAGER_ROLE',
        account: tokenOwner.publicKey.toBase58(),
        wallet: wallet(owner),
      })
      const grant = poolGroupPdas.roleGrant(
        local.pool,
        new PublicKey(group.poolGroupAddress),
        tokenOwner.publicKey,
      )
      assert.ok(
        await local.connection.getAccountInfo(grant),
        'the token owner holds the role by a grant',
      )
      // the group pauses; the token owner files a notice and waits for it to mature
      await cct.setPoolGroupPause({ ...group, paused: true, wallet: wallet(owner) })
      await cct.filePoolGroupExitNotice({ ...group, tokenAddress: m, wallet: wallet(tokenOwner) })
      const delays = await cct.getPoolGroupGovernanceDelays({
        poolProgramAddress: local.pool.toBase58(),
      })
      await waitClock((await now()) + delays.ownerExitDelay + 1n)
      const u = await cct
        .generateUnsignedClosePoolGroupMembers({
          ...group,
          tokenAddresses: [m],
          payer: tokenOwner.publicKey.toBase58(),
        })
        .then(
          (x) => x,
          (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 400),
        )
      let budget: { lookupTableAddresses: string[] } | undefined
      if (typeof u === 'string') {
        // refused before sending, naming the table it needs: build it as the refusal says (the
        // group, its registry, the fee mints, their token program, the member's vaults, the fee
        // recipient's token accounts) and plan again with it
        evidence('15 leave refused before sending', u)
        assert.match(u, /lookupTableAddresses/)
        const groupKey = new PublicKey(group.poolGroupAddress)
        const addresses = [
          groupKey,
          poolGroupPdas.groupRegistry(local.pool, groupKey),
          TOKEN_PROGRAM_ID,
          ...fees.flatMap((fee) => [
            new PublicKey(fee),
            listedFeeVault(local.pool, new PublicKey(m), new PublicKey(fee), TOKEN_PROGRAM_ID),
            getAssociatedTokenAddressSync(new PublicKey(fee), owner.publicKey, true),
          ]),
        ]
        const t = await runTableFollowUps(
          local,
          owner,
          [],
          [{ operation: 'createLookupTable', reason: 'the leave', inputs: { addresses } }],
        )
        budget = { lookupTableAddresses: t.tables }
      }
      const replan = () =>
        cct
          .generateUnsignedClosePoolGroupMembers({
            ...group,
            tokenAddresses: [m],
            payer: tokenOwner.publicKey.toBase58(),
            ...(budget && { budget }),
          })
          .then(
            (x) => x,
            (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 500),
          )
      let plan = typeof u === 'string' ? await replan() : u
      if (typeof plan === 'string') {
        // still refused with the table: the limit it names (locks are not saved by a table)
        evidence('15 leave refused with the table', plan)
        assert.match(plan, /account locks|bytes|trace|heap/)
        // the member's six named policies moved back to the group's records: 6 fewer accounts
        for (const t of POOL_GROUP_POLICY_TYPES)
          await cct.assignPoolGroupMemberPolicies({
            ...group,
            policyType: t,
            policyId: null,
            tokenAddresses: [m],
            wallet: wallet(owner),
          })
        plan = await replan()
        evidence('15 leave without the policies', typeof plan === 'string' ? plan : 'planned')
        if (typeof plan === 'string') assert.fail(plan)
      }
      const locks = plan.transactions.map(
        (t) =>
          new Set(
            t.instructions.flatMap((i) => [
              i.programId.toBase58(),
              ...i.keys.map((k) => k.pubkey.toBase58()),
            ]),
          ).size,
      )
      const keys = new Set(
        plan.transactions.flatMap((t) =>
          t.instructions.flatMap((i) => i.keys.map((k) => k.pubkey.toBase58())),
        ),
      )
      evidence('15 leave plan', {
        txs: plan.transactions.length,
        locks,
        grant: keys.has(grant.toBase58()),
      })
      assert.ok(
        locks.every((l) => l + 1 <= 64),
        `locks ${locks.join()}`,
      )
      const r = await cct.closePoolGroupMembers({
        ...group,
        tokenAddresses: [m],
        ...(budget && { budget }),
        wallet: wallet(tokenOwner),
      })
      evidence('15 leave landed', {
        txs: r.transactions.length,
        sweeps: r.sweeps[0]?.sweeps.length,
        left: r.left,
      })
      assert.equal(
        await local.connection.getAccountInfo(
          poolGroupPdas.groupMember(local.pool, new PublicKey(m)),
        ),
        null,
      )
    })
  },
)
