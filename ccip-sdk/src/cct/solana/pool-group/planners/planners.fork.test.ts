/**
 * The shared planners on a Surfpool fork of Solana Devnet (S6), on the S5 fixture: the Devnet group
 * G2 (AgaDKRcg…, CONNECTION long toward the Sepolia MTTP) and the mints D and E (pools under 22P6h4,
 * registered on interface 2), handed to a signer on the fork. Each run: enable Sepolia, onboard D
 * and E through the planner (the §5.1 order), then remove D. Once with a wallet (signed planners), once with a 2-of-3
 * Squads vault (unsigned planners, ready steps batched with `toPoolGroupSquadsBatch`). The
 * transaction and approval counts are printed for the PRD.
 *
 * Enablement moves Sepolia out of 'off' behind its own pause; onboarding (the same `runId`, and
 * that pause's id in `landedStepIds`) joins and materializes behind it, checks every lane, then
 * lifts it: the lanes go live through the real lane check (Surfpool 1.6+ runs the Devnet Router).
 * Removal reads the Sepolia side first (it still sends: blocked, and a drain confirmation does not
 * stand in for the remote stop), then a `getChain` that cannot serve Sepolia makes the remote side
 * unreadable and the caller attests it (`confirmRemoteOutboundStopped`) and the drain. Then D
 * onboards again onto the now live Sepolia: refused without `acknowledgeLiveAdmission`, and with it
 * D joins without Sepolia, one transaction lists Sepolia, creates the lane and pauses it, the lane
 * check runs on the real accounts, and the lane pause is lifted (S6 review M6).
 *
 * Run: `with-private-rpcs.sh node --test src/cct/solana/pool-group/planners/planners.fork.test.ts`
 * from `ccip-sdk` (needs `surfpool`).
 */

import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'

import { Wallet as AnchorWallet } from '@coral-xyz/anchor'
import { createMint } from '@solana/spl-token'
import {
  Keypair,
  LAMPORTS_PER_SOL,
  NONCE_ACCOUNT_LENGTH,
  PACKET_DATA_SIZE,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from '@solana/web3.js'

import '../../../../index.ts'
import { reachableRpcEndpoint } from '../../../../../../scripts/test-endpoints.ts'
import type { ChainGetter } from '../../../../chain.ts'
import { EVMChain } from '../../../../evm/index.ts'
import {
  isSurfpoolAvailable,
  stopFork,
  surfnetRequest,
} from '../../../../solana/__tests__/surfpool.ts'
import { CCTParamsInvalidError } from '../../../errors.ts'
import { SolanaTokenManager } from '../../index.ts'
import { deriveTokenPoolConfigPda } from '../../programs/token-pool.ts'
import { has2hBinary } from '../__tests__/fork-2h.ts'
import { withPoolGroupDurableNonce } from '../packer.ts'
import { allRoles, patchGroupData, roleTable, setGroupRolesOnFork } from '../roles.test.helpers.ts'
import { SquadsHarness } from '../squads.test.helpers.ts'
import { toPoolGroupSquadsBatch } from '../squads.ts'
import {
  D,
  E,
  G2,
  PROGRAM,
  SEPOLIA,
  STATE_OWNER_OFFSET,
  TKD,
  TKE,
  forkFixture,
  sepoliaConfig,
} from './__tests__/devnet-fork.ts'
import { leaveTableAddresses } from './remove-token.ts'
import type { GeneratePoolGroupPlanResult } from './types.ts'

const onboardingTokens = [
  {
    tokenAddress: D,
    remoteTokens: [
      {
        remoteChainSelector: SEPOLIA,
        remoteTokenAddress: TKD,
        remoteTokenDecimals: 18,
      },
    ],
  },
  {
    tokenAddress: E,
    remoteTokens: [
      {
        remoteChainSelector: SEPOLIA,
        remoteTokenAddress: TKE,
        remoteTokenDecimals: 18,
      },
    ],
  },
]
const g = { poolProgramAddress: PROGRAM, poolGroupAddress: G2 }

/** Transaction and approval counts of one flow. */
type Counts = { steps: number; transactions: number; approvals: number }
const counts: Record<string, Counts> = {}

describe(
  'shared planners, signed (wallet), on the Devnet fork',
  { skip: !isSurfpoolAvailable() || !has2hBinary(), timeout: 1_200_000 },
  () => {
    const owner = Keypair.generate()
    const wallet = () => new AnchorWallet(owner)
    let fx: Awaited<ReturnType<typeof forkFixture>>
    let cct: SolanaTokenManager
    let getChain: ChainGetter
    let runId = ''
    before(async () => {
      fx = await forkFixture(18_971, owner.publicKey)
      cct = SolanaTokenManager.fromChain(fx.chain)
      const sig = await fx.chain.connection.requestAirdrop(owner.publicKey, 20 * LAMPORTS_PER_SOL)
      await fx.chain.connection.confirmTransaction(sig)
      const sepolia = await EVMChain.fromUrl(await reachableRpcEndpoint('RPC_SEPOLIA'))
      getChain = async (selector) => {
        if (selector === SEPOLIA) return sepolia
        throw new CCTParamsInvalidError('test', 'getChain', `no RPC for ${selector}`)
      }
    })
    after(() => stopFork(fx.fork))

    const tally = (name: string, steps: { hashes: string[] }[]) => {
      const transactions = steps.reduce((n, s) => n + s.hashes.length, 0)
      // a wallet signs every transaction once
      counts[name] = {
        steps: steps.length,
        transactions,
        approvals: transactions,
      }
    }

    it('onboarding before the chain is enabled is refused: remoteTokens is the exact lane set', async () => {
      await assert.rejects(
        cct.getMultiTokenPoolTokenOnboardingPlan({
          ...g,
          tokens: onboardingTokens,
          payer: owner.publicKey.toBase58(),
        }),
        (e: unknown) =>
          e instanceof CCTParamsInvalidError && /enable the chain first/.test(e.message),
      )
    })

    let pauseId = ''
    it("enable Sepolia: the record leaves off behind this run's pause; a re-plan never lifts it without the landed id", async () => {
      const remoteChain = await sepoliaConfig(cct)
      const base = {
        ...g,
        remoteChain,
        tokenAddresses: 'all-members' as const,
      }
      const r = await cct.enableMultiTokenPoolChain({
        ...base,
        getChain,
        wallet: wallet(),
      })
      assert.equal(r.blockedBy, undefined, r.blockedBy?.reason ?? '')
      assert.deepEqual(
        r.steps.map((s) => s.name),
        ['pausePoolGroupChainLanes'],
      )
      tally('enable (wallet)', r.steps)
      pauseId = r.steps[0]!.id
      runId = r.runId
      assert.ok(pauseId.endsWith(`/run-${runId}`), pauseId)
      const record = await cct.getPoolGroupChain({
        ...g,
        remoteChainSelector: SEPOLIA,
      })
      assert.equal(record.laneMode, 'all-members')
      assert.equal(record.drivenLanesPaused, true)
      // another run (a new runId) never lifts it, even with the old landed id (M2)
      const again = await cct.getMultiTokenPoolChainEnablementPlan({
        ...base,
        unpause: true,
        landedStepIds: [pauseId],
        payer: owner.publicKey.toBase58(),
      })
      assert.match(again.blockedBy?.reason ?? '', /landedStepIds/)
      assert.notEqual(again.runId, runId)
    })

    it('onboard D and E behind that pause: join, materialize paused, check, then lift the landed pause; lanes live (§5.1 check)', async () => {
      const r = await cct.onboardMultiTokenPoolTokens({
        ...g,
        tokens: onboardingTokens,
        unpause: true,
        runId,
        landedStepIds: [pauseId],
        getChain,
        wallet: wallet(),
      })
      assert.equal(r.blockedBy, undefined, r.blockedBy?.reason ?? '')
      assert.deepEqual(
        r.steps.map((s) => s.name),
        ['joinPoolGroup', 'materializePoolGroupLanes', 'unpausePoolGroupChainLanes'],
      )
      tally('onboard 2 tokens (wallet)', r.steps)
      for (const { tokenAddress } of onboardingTokens) {
        const check = await cct.checkMultiTokenPoolLane({
          poolAddress: PROGRAM,
          tokenAddress,
          remoteChainSelector: SEPOLIA,
          getChain,
          expectOpen: ['outbound', 'inbound'],
        })
        assert.ok(
          check.ok,
          `${tokenAddress}: ${check.findings.map((f) => `${f.check}: ${f.reason}`).join('; ')}`,
        )
      }
      const plan = await cct.getMultiTokenPoolTokenOnboardingPlan({
        ...g,
        tokens: onboardingTokens,
        getChain,
        payer: owner.publicKey.toBase58(),
      })
      assert.deepEqual(plan.steps, [])
    })

    it('remove D (bound, S9 revision 2): no group pause; await the remote stop and the drain, one owner transaction, the outbound drain, the leave', async () => {
      const lane = { tokenAddress: D, remoteChainSelector: SEPOLIA }
      // read through getChain, the Sepolia side still sends: blocked at the remote stop, nothing
      // paused (a bound member's leave pauses nothing)
      const blocked = await cct.removeMultiTokenPoolToken({
        ...g,
        tokenAddress: D,
        getChain,
        wallet: wallet(),
      })
      assert.deepEqual(
        blocked.steps.map((s) => s.name),
        [],
      )
      assert.match(blocked.blockedBy?.reason ?? '', /still sends/)
      // M4: the drain attestation never stands in for the remote stop of a readable remote
      const drainOnly = await cct.getMultiTokenPoolTokenRemovalPlan({
        ...g,
        tokenAddress: D,
        getChain,
        solana: { confirmInFlightDrained: [lane] },
        payer: owner.publicKey.toBase58(),
      })
      assert.match(drainOnly.blockedBy?.reason ?? '', /still sends/)
      // ... nor does omitting getChain: an EVM side the SDK reads needs it
      const noGetChain = await cct.getMultiTokenPoolTokenRemovalPlan({
        ...g,
        tokenAddress: D,
        solana: {
          confirmRemoteOutboundStopped: [lane],
          confirmInFlightDrained: [lane],
        },
        payer: owner.publicKey.toBase58(),
      })
      assert.match(noGetChain.blockedBy?.reason ?? '', /pass getChain/)
      // a getChain that cannot serve Sepolia leaves the remote unread: the caller attests it
      const unreachable: ChainGetter = (selector) =>
        Promise.reject(new CCTParamsInvalidError('test', 'getChain', `unreachable ${selector}`))
      // the outbound drain waits for its attestation once the lanes are left
      const outbound = await cct.removeMultiTokenPoolToken({
        ...g,
        tokenAddress: D,
        getChain: unreachable,
        solana: {
          confirmRemoteOutboundStopped: [lane],
          confirmInFlightDrained: [lane],
        },
        wallet: wallet(),
      })
      assert.deepEqual(
        outbound.steps.map((s) => s.name),
        ['dropAndUnlink'],
      )
      assert.match(outbound.blockedBy?.reason ?? '', /solana\.confirmOutboundDrained/)
      const r = await cct.removeMultiTokenPoolToken({
        ...g,
        tokenAddress: D,
        getChain: unreachable,
        solana: {
          confirmRemoteOutboundStopped: [lane],
          confirmInFlightDrained: [lane],
          confirmOutboundDrained: [lane],
        },
        wallet: wallet(),
      })
      assert.equal(r.blockedBy, undefined, r.blockedBy?.reason ?? '')
      assert.deepEqual(
        r.steps.map((s) => s.name),
        ['closePoolGroupMembers'],
      )
      r.steps.unshift(...outbound.steps)
      tally('remove 1 token (wallet)', [...blocked.steps, ...r.steps])
      const { poolGroupMembers } = await cct.getPoolGroupMembers(g)
      const mints = poolGroupMembers.map((m) => m.tokenAddress)
      assert.ok(mints.includes(E) && !mints.includes(D), String(mints))
    })

    it('onboard D onto the live Sepolia: refused without the acknowledgement; with it, created paused in one tx, checked, lifted (M6)', async () => {
      const record = await cct.getPoolGroupChain({
        ...g,
        remoteChainSelector: SEPOLIA,
      })
      assert.equal(record.drivenLanesPaused, false, 'Sepolia is live')
      const tokens = [onboardingTokens[0]!]
      const refused = await cct.onboardMultiTokenPoolTokens({
        ...g,
        tokens,
        unpause: true,
        getChain,
        wallet: wallet(),
      })
      assert.deepEqual(
        refused.steps.map((s) => s.name),
        ['joinPoolGroup'],
      )
      assert.match(refused.blockedBy?.reason ?? '', /acknowledgeLiveAdmission/)
      // the join listed no live chain: no one can materialize D's Sepolia lane
      const [joined] = (await cct.getPoolGroupMembers({ ...g, tokenAddresses: [D] }))
        .poolGroupMembers
      assert.deepEqual(joined?.remoteTokens, [])
      const r = await cct.onboardMultiTokenPoolTokens({
        ...g,
        tokens,
        unpause: true,
        getChain,
        solana: { acknowledgeLiveAdmission: true },
        wallet: wallet(),
      })
      assert.equal(r.blockedBy, undefined, r.blockedBy?.reason ?? '')
      assert.deepEqual(
        r.steps.map((s) => s.name),
        ['admitPausedLanes', 'unpausePoolGroupLanes'],
      )
      // one transaction listed Sepolia, created the lane and paused it
      assert.equal(r.steps[0]!.hashes.length, 1)
      tally('onboard 1 token onto a live chain (wallet)', [...refused.steps, ...r.steps])
      const check = await cct.checkMultiTokenPoolLane({
        poolAddress: PROGRAM,
        tokenAddress: D,
        remoteChainSelector: SEPOLIA,
        getChain,
        expectOpen: ['outbound', 'inbound'],
      })
      assert.ok(check.ok, check.findings.map((f) => `${f.check}: ${f.reason}`).join('; '))
    })

    it('M2 deregister D (a live driven lane): no third party closes the lane before the drop; after the waits one CONNECTION transaction drops the chain and closes the lane; the membership closes', async () => {
      const lane = { tokenAddress: D, remoteChainSelector: SEPOLIA }
      const c = { ...g, remoteChainSelector: SEPOLIA }
      const stranger = Keypair.generate()
      await fx.chain.connection.confirmTransaction(
        await fx.chain.connection.requestAirdrop(stranger.publicKey, LAMPORTS_PER_SOL),
      )
      assert.ok(
        (await cct.getPoolGroupLanes(g)).some((l) => l.tokenAddress === D && l.kind === 'driven'),
        'D has its driven Sepolia lane',
      )
      // before the drop, the lane is still enabled: a stranger's permissionless close and a
      // stranger's role close are refused by the op ...
      await assert.rejects(
        cct.generateUnsignedClosePoolGroupLanes({
          ...c,
          tokenAddresses: [D],
          payer: stranger.publicKey.toBase58(),
        }),
        (e: unknown) =>
          e instanceof CCTParamsInvalidError && /GroupLaneStillEnabled/.test(String(e.message)),
      )
      await assert.rejects(
        cct.generateUnsignedClosePoolGroupLanes({
          ...c,
          tokenAddresses: [D],
          asGroupRole: true,
          confirmInFlightDrained: [lane],
          confirmRemoteOutboundStopped: [lane],
          payer: stranger.publicKey.toBase58(),
        }),
        // as a role: the stranger holds none (S9e review m3: the reason, not just the type)
        (e: unknown) =>
          e instanceof CCTParamsInvalidError &&
          e.message.includes(`${stranger.publicKey.toBase58()} may not sign`) &&
          /close_group_lanes as a group role/.test(e.message) &&
          /CONNECTION_ROLE/.test(e.message),
      )
      // ... and by the program: the role's own close, signed by the stranger instead
      const roleClose = await cct.generateUnsignedClosePoolGroupLanes({
        ...c,
        tokenAddresses: [D],
        asGroupRole: true,
        confirmInFlightDrained: [lane],
        confirmRemoteOutboundStopped: [lane],
        payer: owner.publicKey.toBase58(),
      })
      // only the signing authority changes: the group owner's wallet stays the rent fallback
      const swap = (m: { pubkey: PublicKey; isSigner: boolean }) =>
        m.isSigner && m.pubkey.equals(owner.publicKey) ? stranger.publicKey : m.pubkey
      const forged = roleClose.transactions[0]!.instructions.map(
        (ix) =>
          new TransactionInstruction({
            programId: ix.programId,
            data: ix.data,
            keys: ix.keys.map((m) => ({ ...m, pubkey: swap(m) })),
          }),
      )
      const { blockhash } = await fx.chain.connection.getLatestBlockhash()
      const sim = await fx.chain.connection.simulateTransaction(
        new VersionedTransaction(
          new TransactionMessage({
            payerKey: stranger.publicKey,
            recentBlockhash: blockhash,
            instructions: forged,
          }).compileToV0Message(roleClose.transactions[0]!.lookupTables ?? []),
        ),
        { sigVerify: false, replaceRecentBlockhash: true },
      )
      assert.ok(sim.value.err, 'the program refuses a stranger closing the lane')
      // without a role the program takes the permissionless path, which refuses a lane the
      // group still runs (members.rs close_group_lanes: GroupLaneStillEnabled)
      assert.ok(
        (sim.value.logs ?? []).some((l) => /GroupLaneStillEnabled/.test(l)),
        (sim.value.logs ?? []).join(' | '),
      )
      console.log(
        'stranger close (program):',
        (sim.value.logs ?? []).filter((l) => /Error/.test(l)).join(' | '),
      )
      // deregistration: unattested waits block before anything lands
      const unreachable: ChainGetter = (selector) =>
        Promise.reject(new CCTParamsInvalidError('test', 'getChain', `unreachable ${selector}`))
      const waiting = await cct.removeMultiTokenPoolToken({
        ...g,
        tokenAddress: D,
        getChain: unreachable,
        solana: { mode: 'deregister' },
        wallet: wallet(),
      })
      assert.deepEqual(
        waiting.steps.map((s) => s.name),
        [],
      )
      assert.match(waiting.blockedBy?.reason ?? '', /confirmRemoteOutboundStopped/)
      assert.ok(
        (await cct.getPoolGroupLanes(g)).some((l) => l.tokenAddress === D),
        'nothing dropped while waiting',
      )
      const r = await cct.removeMultiTokenPoolToken({
        ...g,
        tokenAddress: D,
        getChain: unreachable,
        solana: {
          mode: 'deregister',
          confirmRemoteOutboundStopped: [lane],
          confirmInFlightDrained: [lane],
          confirmOutboundDrained: [lane],
        },
        wallet: wallet(),
      })
      assert.equal(r.blockedBy, undefined, r.blockedBy?.reason ?? '')
      const names = r.steps.map((s) => s.name)
      assert.deepEqual(names, ['dropMemberRemoteTokens', 'closePoolGroupMembers'])
      assert.equal(r.steps[0]!.hashes.length, 1, 'the drop and the close in one transaction')
      tally('deregister 1 token with a driven lane (wallet)', r.steps)
      assert.ok(!(await cct.getPoolGroupLanes(g)).some((l) => l.tokenAddress === D), 'lane closed')
      const { poolGroupMembers } = await cct.getPoolGroupMembers(g)
      assert.ok(!poolGroupMembers.some((m) => m.tokenAddress === D))
    })
  },
)

describe(
  'shared planners, unsigned (Squads v4 vault), on the Devnet fork',
  { skip: !isSurfpoolAvailable() || !has2hBinary(), timeout: 1_200_000 },
  () => {
    const [creator, m1, m2, m3] = [
      Keypair.generate(),
      Keypair.generate(),
      Keypair.generate(),
      Keypair.generate(),
    ]
    let squads: SquadsHarness
    let fx: Awaited<ReturnType<typeof forkFixture>>
    let cct: SolanaTokenManager
    let vault: string
    const landed: string[] = []
    const runId = 'squads-fork-run'
    let getChain: ChainGetter
    before(async () => {
      const sepolia = await EVMChain.fromUrl(await reachableRpcEndpoint('RPC_SEPOLIA'))
      getChain = async (selector) => {
        if (selector === SEPOLIA) return sepolia
        throw new CCTParamsInvalidError('test', 'getChain', `no RPC for ${selector}`)
      }
      fx = await forkFixture(18_973, PublicKey.default)
      for (const key of [creator, m1, m2, m3]) {
        const sig = await fx.chain.connection.requestAirdrop(key.publicKey, 10 * LAMPORTS_PER_SOL)
        await fx.chain.connection.confirmTransaction(sig)
      }
      squads = new SquadsHarness(fx.chain.connection)
      // CALIBRATE=1: run executes at the maximum limit and print what each consumed
      if (process.env.CALIBRATE) squads.computeUnitLimitOverride = 1_400_000
      await squads.create(
        creator,
        Keypair.generate(),
        [m1.publicKey, m2.publicKey, m3.publicKey],
        2,
      )
      vault = squads.vault.toBase58()
      await squads.send(
        'fundVault',
        [creator],
        [
          SystemProgram.transfer({
            fromPubkey: creator.publicKey,
            toPubkey: squads.vault,
            lamports: 3 * LAMPORTS_PER_SOL,
          }),
        ],
      )
      // hand G2 and the pools to the vault
      const rewrite = async (address: string, offset: number) => {
        const info = await fx.chain.connection.getAccountInfo(new PublicKey(address))
        const data = Buffer.from(info!.data)
        squads.vault.toBuffer().copy(data, offset)
        await surfnetRequest(fx.chain.connection, 'surfnet_setAccount', [
          address,
          {
            data: data.toString('hex'),
            lamports: info!.lamports,
            owner: info!.owner.toBase58(),
            executable: false,
          },
        ])
      }
      await setGroupRolesOnFork(
        fx.chain.connection,
        new PublicKey(G2),
        allRoles(squads.vault),
        squads.vault,
      )
      for (const mint of [D, E])
        await rewrite(
          deriveTokenPoolConfigPda(new PublicKey(PROGRAM), new PublicKey(mint)).toBase58(),
          STATE_OWNER_OFFSET,
        )
      cct = SolanaTokenManager.fromChain(fx.chain)
    })
    after(() => stopFork(fx.fork))

    /** One approval wave per call: build the ready steps, batch them, propose, approve, execute. */
    async function waves<N extends string>(
      name: string,
      build: () => Promise<GeneratePoolGroupPlanResult<N>>,
    ) {
      const c: Counts = { steps: 0, transactions: 0, approvals: 0 }
      let last: GeneratePoolGroupPlanResult<N> | undefined
      for (let wave = 0; wave < 10; wave++) {
        last = await build()
        if (!last.ready.length) break
        const { batches, otherActorSteps } = toPoolGroupSquadsBatch({
          ready: last.ready.map((r) => ({
            id: r.step.id,
            transactions: r.transactions,
          })),
          vault,
          snapshots: Object.fromEntries(
            last.ready.flatMap((r) => (r.snapshot ? [[r.step.id, r.snapshot]] : [])),
          ),
        })
        assert.deepEqual(otherActorSteps, [])
        for (const b of batches) {
          const index = await squads.proposeBatch(m1, b.transactions)
          await squads.approve(index, m1, m2)
          await squads.executeBatch(m3, index, b.transactions)
          c.approvals++
          c.transactions += b.transactions.length
        }
        c.steps += last.ready.length
        landed.push(...last.ready.map((r) => r.step.id))
      }
      counts[name] = c
      return last!
    }

    it('enable, onboard 2, remove 1 through Squads batches', async () => {
      const remoteChain = await sepoliaConfig(cct)
      const budget = { executor: 'squads-v4' as const }
      const enable = await waves('enable (Squads)', () =>
        cct.generateUnsignedEnableMultiTokenPoolChain({
          ...g,
          remoteChain,
          tokenAddresses: 'all-members',
          payer: vault,
          getChain,
          runId,
          landedStepIds: landed,
          solana: { budget },
        }),
      )
      assert.equal(enable.blockedBy, undefined, enable.blockedBy?.reason ?? '')
      const onboard = await waves('onboard 2 tokens (Squads)', () =>
        cct.generateUnsignedOnboardMultiTokenPoolTokens({
          ...g,
          tokens: onboardingTokens,
          unpause: true,
          payer: vault,
          getChain,
          runId,
          landedStepIds: landed,
          solana: { budget },
        }),
      )
      assert.equal(onboard.blockedBy, undefined, onboard.blockedBy?.reason ?? '')
      assert.equal(
        (await cct.getPoolGroupChain({ ...g, remoteChainSelector: SEPOLIA })).drivenLanesPaused,
        false,
      )
      const lane = { tokenAddress: D, remoteChainSelector: SEPOLIA }
      const unreachable: ChainGetter = (selector) =>
        Promise.reject(new CCTParamsInvalidError('test', 'getChain', `unreachable ${selector}`))
      // S9b: G2 lists fee tokens (the shared 2h setup), so D's leave takes 4 more accounts per
      // listed token: inside a Squads vault transaction it fits only with a lookup table holding
      // them; the planner makes it with the lookup-table payer (units), here the test makes it with
      // the planner's address list, since its creator is not the vault
      const leaveTable = await leaveLookupTable(cct, creator, G2, D)
      const removed = await waves('remove 1 token (Squads)', () =>
        cct.generateUnsignedRemoveMultiTokenPoolToken({
          ...g,
          tokenAddress: D,
          payer: vault,
          getChain: unreachable,
          runId,
          landedStepIds: landed,
          solana: {
            budget: { ...budget, lookupTableAddresses: [leaveTable] },
            confirmRemoteOutboundStopped: [lane],
            confirmInFlightDrained: [lane],
            confirmOutboundDrained: [lane],
          },
        }),
      )
      assert.equal(removed.blockedBy, undefined, removed.blockedBy?.reason ?? '')
      const { poolGroupMembers } = await cct.getPoolGroupMembers(g)
      const mints = poolGroupMembers.map((m) => m.tokenAddress)
      assert.ok(mints.includes(E) && !mints.includes(D), String(mints))
      // D again, onto the live Sepolia: paused creation in one vault transaction, then the lift
      const live = await waves('onboard 1 token onto a live chain (Squads)', () =>
        cct.generateUnsignedOnboardMultiTokenPoolTokens({
          ...g,
          tokens: [onboardingTokens[0]!],
          unpause: true,
          payer: vault,
          getChain,
          runId,
          landedStepIds: landed,
          solana: { budget, acknowledgeLiveAdmission: true },
        }),
      )
      assert.equal(live.blockedBy, undefined, live.blockedBy?.reason ?? '')
      const check = await cct.checkMultiTokenPoolLane({
        poolAddress: PROGRAM,
        tokenAddress: D,
        remoteChainSelector: SEPOLIA,
        getChain,
        expectOpen: ['outbound', 'inbound'],
      })
      assert.ok(check.ok, check.findings.map((f) => `${f.check}: ${f.reason}`).join('; '))
      console.log('S6 planner counts', JSON.stringify(counts))
      console.log('S6 Squads execute CU', JSON.stringify(squads.executeCU))
      // the SDK's outer limit covers what each execute consumed (the calibrated overhead)
      if (!process.env.CALIBRATE)
        for (const x of squads.executeCU) assert.ok(x.consumed <= x.limit, JSON.stringify(x))
    })
  },
)

describe(
  'live P4-S1: a closed pool group with a separate approver (Devnet fork)',
  { skip: !isSurfpoolAvailable() || !has2hBinary(), timeout: 1_200_000 },
  () => {
    const owner = Keypair.generate()
    const approver = Keypair.generate()
    let fx: Awaited<ReturnType<typeof forkFixture>>
    let cct: SolanaTokenManager
    let getChain: ChainGetter
    before(async () => {
      fx = await forkFixture(18_975, owner.publicKey)
      cct = SolanaTokenManager.fromChain(fx.chain)
      for (const key of [owner, approver]) {
        const sig = await fx.chain.connection.requestAirdrop(key.publicKey, 20 * LAMPORTS_PER_SOL)
        await fx.chain.connection.confirmTransaction(sig)
      }
      // closed membership; the pool owner holds every role but CONFIG and TOKEN_MANAGER, which a
      // separate key holds (one write: owner, roles and the setting together)
      const info = (await fx.chain.connection.getAccountInfo(new PublicKey(G2)))!
      const { CONFIG_ROLE: _c, TOKEN_MANAGER_ROLE: _t, ...ownerRoles } = allRoles(owner.publicKey)
      const data = patchGroupData(Buffer.from(info.data), (v) =>
        Object.assign(v, {
          owner: owner.publicKey,
          openMembership: false,
          roles: roleTable({ ...ownerRoles, TOKEN_MANAGER_ROLE: [approver.publicKey] }),
        }),
      )
      await surfnetRequest(fx.chain.connection, 'surfnet_setAccount', [
        G2,
        {
          data: data.toString('hex'),
          lamports: info.lamports,
          owner: info.owner.toBase58(),
          executable: false,
        },
      ])
      const sepolia = await EVMChain.fromUrl(await reachableRpcEndpoint('RPC_SEPOLIA'))
      getChain = async (selector) => {
        if (selector === SEPOLIA) return sepolia
        throw new CCTParamsInvalidError('test', 'getChain', `no RPC for ${selector}`)
      }
    })
    after(() => stopFork(fx.fork))

    it('the join is the approver step: never refused at send; co-signed, it lands', async () => {
      const wallet = new AnchorWallet(owner)
      const remoteChain = await sepoliaConfig(cct)
      const enable = await cct.enableMultiTokenPoolChain({
        ...g,
        remoteChain,
        tokenAddresses: 'all-members',
        getChain,
        wallet,
      })
      assert.equal(enable.blockedBy, undefined, enable.blockedBy?.reason ?? '')
      const tokens = onboardingTokens.slice(0, 1)
      const params = {
        ...g,
        tokens,
        runId: enable.runId,
        landedStepIds: enable.steps.map((s) => s.id),
        getChain,
      }
      // signed by the pool owner: the join waits for the approver instead of failing at send
      const signed = await cct.onboardMultiTokenPoolTokens({ ...params, wallet })
      assert.ok(!signed.steps.some((st) => st.name === 'joinPoolGroup'))
      assert.equal(signed.blockedBy?.actor?.address, approver.publicKey.toBase58())
      // unsigned: the join names both signers; signed by both, it lands
      const unsigned = await cct.generateUnsignedOnboardMultiTokenPoolTokens({
        ...params,
        payer: owner.publicKey.toBase58(),
      })
      const join = unsigned.ready.find((r) => r.step.name === 'joinPoolGroup')
      assert.ok(join, JSON.stringify(unsigned.blockedBy?.reason ?? ''))
      assert.equal(join.step.inputs.groupApprover, approver.publicKey.toBase58())
      for (const tx of join.transactions) {
        assert.deepEqual(
          tx.requiredSigners.map((r) => r.address).sort(),
          [owner.publicKey.toBase58(), approver.publicKey.toBase58()].sort(),
        )
        const { blockhash } = await fx.chain.connection.getLatestBlockhash()
        const vtx = new VersionedTransaction(
          new TransactionMessage({
            payerKey: owner.publicKey,
            recentBlockhash: blockhash,
            instructions: tx.instructions,
          }).compileToV0Message(tx.lookupTables),
        )
        vtx.sign([owner, approver])
        await fx.chain.connection.confirmTransaction(await fx.chain.connection.sendTransaction(vtx))
      }
      const members = await cct.getPoolGroupMembers({ ...g })
      assert.ok(members.poolGroupMembers.some((m) => m.tokenAddress === tokens[0]!.tokenAddress))
    })
  },
)

describe(
  'live P6-S1: an unsigned planner wave built with room for a durable nonce (Devnet fork)',
  { skip: !isSurfpoolAvailable() || !has2hBinary(), timeout: 1_200_000 },
  () => {
    const owner = Keypair.generate()
    const nonceAccount = Keypair.generate()
    let fx: Awaited<ReturnType<typeof forkFixture>>
    let cct: SolanaTokenManager
    let getChain: ChainGetter
    before(async () => {
      fx = await forkFixture(18_981, owner.publicKey)
      cct = SolanaTokenManager.fromChain(fx.chain)
      const sig = await fx.chain.connection.requestAirdrop(owner.publicKey, 20 * LAMPORTS_PER_SOL)
      await fx.chain.connection.confirmTransaction(sig)
      const sepolia = await EVMChain.fromUrl(await reachableRpcEndpoint('RPC_SEPOLIA'))
      getChain = async (selector) => {
        if (selector === SEPOLIA) return sepolia
        throw new CCTParamsInvalidError('test', 'getChain', `no RPC for ${selector}`)
      }
      // a nonce account the owner advances
      const rent = await fx.chain.connection.getMinimumBalanceForRentExemption(NONCE_ACCOUNT_LENGTH)
      const { blockhash } = await fx.chain.connection.getLatestBlockhash()
      const create = new VersionedTransaction(
        new TransactionMessage({
          payerKey: owner.publicKey,
          recentBlockhash: blockhash,
          instructions: SystemProgram.createNonceAccount({
            fromPubkey: owner.publicKey,
            noncePubkey: nonceAccount.publicKey,
            authorizedPubkey: owner.publicKey,
            lamports: rent,
          }).instructions,
        }).compileToV0Message(),
      )
      create.sign([owner, nonceAccount])
      await fx.chain.connection.confirmTransaction(
        await fx.chain.connection.sendTransaction(create),
      )
    })
    after(() => stopFork(fx.fork))

    it('each ready transaction takes its nonce as instruction 0, fits, and lands', async () => {
      const remoteChain = await sepoliaConfig(cct)
      const plan = await cct.generateUnsignedEnableMultiTokenPoolChain({
        ...g,
        remoteChain,
        tokenAddresses: 'all-members',
        getChain,
        payer: owner.publicKey.toBase58(),
        solana: { budget: { reserveDurableNonce: true } },
      })
      assert.ok(plan.ready.length > 0, plan.blockedBy?.reason ?? '')
      const durableNonce = {
        nonceAccount: nonceAccount.publicKey.toBase58(),
        nonceAuthority: owner.publicKey.toBase58(),
      }
      for (const step of plan.ready)
        for (const tx of step.transactions) {
          const placed = withPoolGroupDurableNonce(tx, durableNonce)
          const nonce = (await fx.chain.connection.getNonce(nonceAccount.publicKey))!.nonce
          const vtx = new VersionedTransaction(
            new TransactionMessage({
              payerKey: owner.publicKey,
              recentBlockhash: nonce,
              instructions: placed.instructions,
            }).compileToV0Message(placed.lookupTables),
          )
          vtx.sign([owner])
          assert.ok(vtx.serialize().length <= PACKET_DATA_SIZE)
          await fx.chain.connection.confirmTransaction(
            await fx.chain.connection.sendTransaction(vtx),
          )
        }
      const record = await cct.getPoolGroupChain({ ...g, remoteChainSelector: SEPOLIA })
      assert.notEqual(record.laneMode, 'off')
    })
  },
)

describe(
  'docs review 2: under Squads, a mint whose token steps the vault signs onboards through the batcher (Devnet fork)',
  { skip: !isSurfpoolAvailable() || !has2hBinary(), timeout: 1_800_000 },
  () => {
    const owner = Keypair.generate()
    let fx: Awaited<ReturnType<typeof forkFixture>>
    before(async () => {
      fx = await forkFixture(18_985, owner.publicKey)
    })
    after(() => stopFork(fx.fork))

    it('every vault-signed token step is built for Squads and lands; none is refused by the batcher', async () => {
      const conn = fx.chain.connection
      const cct = SolanaTokenManager.fromChain(fx.chain)
      const [creator, m1, m2, m3] = [0, 1, 2, 3].map(() => Keypair.generate())
      for (const key of [owner, creator!, m1!, m2!, m3!])
        await conn.confirmTransaction(
          await conn.requestAirdrop(key.publicKey, 10 * LAMPORTS_PER_SOL),
        )
      const squads = new SquadsHarness(conn)
      await squads.create(
        creator!,
        Keypair.generate(),
        [m1!.publicKey, m2!.publicKey, m3!.publicKey],
        2,
      )
      const vault = squads.vault.toBase58()
      await squads.send(
        'fundVault',
        [creator!],
        [
          SystemProgram.transfer({
            fromPubkey: creator!.publicKey,
            toPubkey: squads.vault,
            lamports: 5 * LAMPORTS_PER_SOL,
          }),
        ],
      )
      // the vault: mint authority of a fresh mint, the group's roles, the pool program's deployer
      const mint = await createMint(conn, owner, squads.vault, null, 9)
      await setGroupRolesOnFork(conn, new PublicKey(G2), allRoles(squads.vault), squads.vault)
      await surfnetRequest(conn, 'surfnet_setProgramAuthority', [PROGRAM, vault])
      let lookupTableAddress: string | undefined
      let blockedOnTable = false
      const landed: string[] = []
      const tokenStepsLanded: string[] = []
      const budget = { executor: 'squads-v4' as const }
      let others = 0
      for (let wave = 0; wave < 15; wave++) {
        const plan = await cct.generateUnsignedOnboardMultiTokenPoolTokens({
          poolProgramAddress: PROGRAM,
          poolGroupAddress: G2,
          tokens: [
            {
              tokenAddress: mint.toBase58(),
              // G2's Sepolia record is 'off' on the fork: the token steps are what is under test
              remoteTokens: [],
              ...(lookupTableAddress && { solana: { poolLookupTableAddress: lookupTableAddress } }),
            },
          ],
          payer: vault,
          runId: 'docs-review-2',
          landedStepIds: landed,
          solana: { budget },
        })
        const tokenReady = plan.ready.filter((r) => r.step.name.startsWith('token'))
        // review R3-M1: setPool waits for a table made outside the vault batch, by a plain wallet
        if (
          !tokenReady.length &&
          !lookupTableAddress &&
          /poolLookupTableAddress/.test(plan.blockedBy?.reason ?? '')
        ) {
          blockedOnTable = true
          ;({ lookupTableAddress } = await cct.createLookupTable({
            tokenAddress: mint.toBase58(),
            poolProgramAddress: PROGRAM,
            wallet: new AnchorWallet(owner),
          }))
          continue
        }
        if (!tokenReady.length) break
        // the batcher takes them (before the fix: "it was not built for Squads")
        const { batches, otherActorSteps } = toPoolGroupSquadsBatch({
          ready: tokenReady.map((r) => ({ id: r.step.id, transactions: r.transactions })),
          vault,
        })
        others += otherActorSteps.length
        for (const b of batches) {
          const index = await squads.proposeBatch(m1!, b.transactions)
          await squads.approve(index, m1!, m2!)
          await squads.executeBatch(m3!, index, b.transactions)
          landed.push(...b.stepIds)
          tokenStepsLanded.push(...tokenReady.map((r) => r.step.name))
        }
        if (!batches.length) break
      }
      assert.equal(others, 0)
      assert.ok(blockedOnTable)
      assert.deepEqual(tokenStepsLanded, [
        'tokenDeployPool',
        'tokenRegisterAdmin',
        'tokenAcceptAdmin',
        'tokenCreateMintMultisig',
        'tokenSetMintAuthority',
        'tokenSetPool',
        'tokenSetPoolInterface',
      ])
      // the pool exists, built and executed through the vault
      const pool = await conn.getAccountInfo(deriveTokenPoolConfigPda(new PublicKey(PROGRAM), mint))
      assert.ok(pool)
    })
  },
)

/**
 * A lookup table holding a member's leave accounts (S9b): the group, its registry, the event
 * authority and program, the mint's pool accounts (`createLookupTable` adds them), and per fee mint
 * (the mint and each listed token) the mint, its token program, the member's vault and the fee
 * recipient's token account. Created by `payer` (a plain wallet: a table is slot-bound).
 */
async function leaveLookupTable(
  cct: SolanaTokenManager,
  payer: Keypair,
  group: string,
  mint: string,
): Promise<string> {
  const program = new PublicKey(PROGRAM)
  const { registry, admin } = await cct.getPoolGroup({
    poolProgramAddress: PROGRAM,
    poolGroupAddress: group,
  })
  const recipient = new PublicKey(admin.feeRecipient!)
  const conn = cct.chain.connection
  const fees = [mint, ...(registry?.feeTokens ?? [])].map((m) => new PublicKey(m))
  const owners = await Promise.all(fees.map(async (m) => (await conn.getAccountInfo(m))!.owner))
  // the planner's own address list (S9d: the removal makes this table itself under Squads)
  const addresses = leaveTableAddresses(program, new PublicKey(group), recipient, [
    {
      mint: new PublicKey(mint),
      feeMints: fees.map((m, i) => ({ mint: m, tokenProgram: owners[i]! })),
    },
  ])
  const { lookupTableAddress } = await cct.createLookupTable({
    tokenAddress: mint,
    poolProgramAddress: PROGRAM,
    additionalAddresses: [...new Set(addresses.map((a) => a.toBase58()))],
    wallet: new AnchorWallet(payer),
  })
  return lookupTableAddress
}
