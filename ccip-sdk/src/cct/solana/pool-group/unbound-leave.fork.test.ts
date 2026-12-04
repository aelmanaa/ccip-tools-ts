/**
 * S9d review on a Surfpool fork of Solana Devnet: an unbound member end to end. Before the 2h
 * upgrade, the frozen S7 build (`MTTP_S7_SDK`) joins D to G2 on the 2g program and creates D's
 * hand-linked Sepolia lane in G2, and D gets a standalone Fuji lane; the shared 2h setup then runs
 * without binding the members, so D is a pre-2h member that no `State` slot binds.
 *
 * - M4: the migration planner's bind of D stops D's standalone lane (rule 1): once resolved
 *   (`resolve.acknowledgeStop`), the bind waits for the lane's remote stop (Fuji is not read here,
 *   so it is attested) and its inbound drain, and each wait releases only with its attestation.
 * - B1: D leaves through `removeMultiTokenPoolToken`, the pause flow: the group's pauser (a key
 *   apart from the token owner) pauses D's lane outbound, the waits are attested, then the unlink
 *   lifts the lane pause in its own transaction. A signed run with the owner's wallet refuses it,
 *   naming both signers; the unsigned build lists both, and signed by both it lands; the owner's
 *   membership close follows. The lane ends unlinked and unpaused, D no member.
 *
 * Every write lands on the local fork only.
 *
 * Run (through the private-RPC wrapper): `FORK_TESTS=1 MTTP_S7_SDK=<worktree of 2c857e1d> node
 * --test src/cct/solana/pool-group/unbound-leave.fork.test.ts` (needs `surfpool` and the 2h binary).
 */

import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'

import { Wallet as AnchorWallet } from '@coral-xyz/anchor'
import {
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  TransactionMessage,
  VersionedTransaction,
} from '@solana/web3.js'

import '../../../index.ts'
import { reachableRpcEndpoint, rpcEndpoint } from '../../../../../scripts/test-endpoints.ts'
import type { ChainGetter } from '../../../chain.ts'
import { EVMChain } from '../../../evm/index.ts'
import { networkInfo } from '../../../networks.ts'
import {
  type SurfpoolInstance,
  isSurfpoolAvailable,
  pollFork,
  startFork,
  stopFork,
} from '../../../solana/__tests__/surfpool.ts'
import { SolanaChain } from '../../../solana/index.ts'
import {
  deriveTokenPoolChainConfigOverridePda,
  deriveTokenPoolChainConfigV2Pda,
} from '../../../solana/token-pool.ts'
import { CCTParamsInvalidError } from '../../errors.ts'
import { SolanaTokenManager } from '../index.ts'
import { deriveTokenPoolChainConfigPda } from '../programs/token-pool.ts'
import { POOL_GROUPS_PROGRAM, forkTo2h, has2hBinary, patchForkState } from './__tests__/fork-2h.ts'
import { type S7Manager, hasS7Build, loadS7 } from './__tests__/s7-frozen.ts'
import { decodePoolGroupIdlAccount } from './accounts.ts'
import { D, G2, STATE_OWNER_OFFSET, TKD } from './planners/__tests__/devnet-fork.ts'
import { allRoles, setGroupRolesOnFork } from './roles.test.helpers.ts'

const PORT = 18_983
const SEPOLIA = networkInfo('ethereum-testnet-sepolia').chainSelector
const FUJI = networkInfo('avalanche-testnet-fuji').chainSelector
const program = POOL_GROUPS_PROGRAM.toBase58()
const g = { poolProgramAddress: program, poolGroupAddress: G2 }
const sepoliaLane = { tokenAddress: D, remoteChainSelector: SEPOLIA }
const fujiLane = { tokenAddress: D, remoteChainSelector: FUJI }

/** An account's lamports above the rent of its length (0: a resize that grows it tops up). */
async function rentExcess(connection: Connection, address: PublicKey): Promise<number | null> {
  const info = await connection.getAccountInfo(address)
  if (!info) return null
  return info.lamports - (await connection.getMinimumBalanceForRentExemption(info.data.length))
}

describe(
  'S9d review: an unbound member binds behind its waits and leaves through the pause flow (Devnet fork)',
  { skip: !isSurfpoolAvailable() || !has2hBinary() || !hasS7Build(), timeout: 1_800_000 },
  () => {
    const fork: { surfpool?: SurfpoolInstance; connection?: Connection } = {}
    let chain: SolanaChain
    let cct: SolanaTokenManager
    let s7: S7Manager
    let sepoliaGetChain: ChainGetter
    /** The group owner and token owner of D (every role). */
    const key = Keypair.generate()
    /** The group's pauser: PAUSER_ROLE and UNPAUSER_ROLE only. */
    const pauser = Keypair.generate()
    const owner = key.publicKey.toBase58()
    /** Every pause gate resolves to the pauser; the other steps to the run's actor. */
    const actors = (s: { anyOf?: string[] }) =>
      s.anyOf?.some((r) => r === 'PAUSER_ROLE' || r === 'UNPAUSER_ROLE')
        ? pauser.publicKey.toBase58()
        : undefined
    const fresh = () => {
      chain = new SolanaChain(
        new Connection(fork.connection!.rpcEndpoint, 'confirmed'),
        networkInfo('solana-devnet'),
        { apiClient: null },
      )
      cct = SolanaTokenManager.fromChain(chain)
    }
    /** Neither remote side is read: the caller attests them (the SDK reads no Sepolia here). */
    const unreachable: ChainGetter = (selector) =>
      Promise.reject(new CCTParamsInvalidError('test', 'getChain', `unreachable ${selector}`))

    before(async () => {
      const started = await startFork({ upstreamUrl: rpcEndpoint('RPC_SOLANA_DEVNET'), port: PORT })
      Object.assign(fork, started)
      try {
        fresh()
        for (const k of [key, pauser]) {
          const sig = await started.connection.requestAirdrop(k.publicKey, 20 * LAMPORTS_PER_SOL)
          await started.connection.confirmTransaction(sig, 'confirmed')
        }
        const sepoliaUrl = await reachableRpcEndpoint('RPC_SEPOLIA')
        const sepolia = await EVMChain.fromUrl(sepoliaUrl)
        sepoliaGetChain = (selector) =>
          selector === SEPOLIA
            ? Promise.resolve(sepolia)
            : Promise.reject(
                new CCTParamsInvalidError('test', 'getChain', `no RPC for ${selector}`),
              )
        const loaded = await loadS7(new Connection(started.connection.rpcEndpoint, 'confirmed'))
        s7 = loaded.manager
        const s7Sepolia = await loaded.evmChain(sepoliaUrl)
        const s7GetChain = (selector: bigint) =>
          selector === SEPOLIA ? Promise.resolve(s7Sepolia) : Promise.reject(new Error('no RPC'))
        // 2g: the key owns G2 with every role, and D's pool
        await setGroupRolesOnFork(
          started.connection,
          new PublicKey(G2),
          allRoles(key.publicKey),
          key.publicKey,
        )
        await patchForkState(started.connection, new PublicKey(D), (d) =>
          key.publicKey.toBuffer().copy(d, STATE_OWNER_OFFSET),
        )
        const w7 = (op: string, params: Record<string, unknown>) =>
          s7[op]!({ poolProgramAddress: program, wallet: new AnchorWallet(key), ...params })
        // 2g (frozen S7 build): D joins G2 and gets its hand-linked Sepolia lane in G2
        await w7('joinPoolGroup', {
          poolGroupAddress: G2,
          poolGroupMembers: [{ tokenAddress: D, remoteTokens: [] }],
        })
        // the chain paused while the lane is created (no lane goes live, no make-live check on
        // accounts that do not exist yet), D's lane paused by the group, the chain lifted after
        // the upgrade: D's lane stays paused by its own (group-set) lane pause
        const chainPause = { poolGroupAddress: G2, remoteChainSelector: SEPOLIA }
        await w7('setPoolGroupChainPause', {
          ...chainPause,
          pausedOutbound: true,
          pausedInbound: true,
        })
        await w7('initPoolGroupLanes', {
          poolGroupAddress: G2,
          remoteChainSelector: SEPOLIA,
          lanes: [
            {
              tokenAddress: D,
              remoteTokenAddress: TKD,
              remoteTokenDecimals: 18,
              // an own pool, as a real lane has (S9e review: the empty list was a 2g-era
              // workaround; binary T migrates the lane either way). D's accounts still only grow
              // in migrate_lanes (asserted below); the batch's shrinking side is its Devnet lanes
              remotePoolAddresses: [`0x${'cc'.repeat(20)}`],
            },
          ],
          classSource: {
            connection: 'default',
            fee: 'default',
            rateLimit: 'default',
            security: 'inline',
          },
          getChain: s7GetChain,
        })
        await w7('setPoolGroupLanePause', {
          poolGroupAddress: G2,
          tokenAddress: D,
          remoteChainSelectors: [SEPOLIA],
          pausedOutbound: true,
          pausedInbound: true,
        })
        // D's standalone Fuji lane (1.6 entry points: rule 1 stops it at the bind)
        fresh()
        await cct.applyChainUpdates({
          tokenAddress: D,
          poolProgramAddress: program,
          chainsToAdd: [
            {
              remoteChainSelector: FUJI,
              remoteTokenAddress: `0x${'aa'.repeat(20)}`,
              remotePoolAddresses: [`0x${'bb'.repeat(20)}`],
              remoteTokenDecimals: 18,
              inboundRateLimiterConfig: { enabled: false, capacity: 0n, rate: 0n },
              outboundRateLimiterConfig: { enabled: false, capacity: 0n, rate: 0n },
            },
          ],
          remoteChainSelectorsToRemove: [],
          wallet: new AnchorWallet(key),
        })
        // S9e (binary T, no trim, no over-funding): the accounts of D's lane the 2g writes created
        // hold exact rent, so their 2h migrate_lanes resize tops up through a System CPI, in the
        // same instruction as Devnet lanes whose resizes return lamports (the c8169a8 refund
        // defect failed that batch UnbalancedInstruction)
        const dLane = [
          deriveTokenPoolChainConfigPda(POOL_GROUPS_PROGRAM, SEPOLIA, new PublicKey(D)),
          deriveTokenPoolChainConfigV2Pda(POOL_GROUPS_PROGRAM, SEPOLIA, new PublicKey(D)),
          deriveTokenPoolChainConfigOverridePda(POOL_GROUPS_PROGRAM, SEPOLIA, new PublicKey(D)),
        ]
        const excess = await Promise.all(dLane.map((a) => rentExcess(started.connection, a)))
        const lengthOf = async (a: PublicKey) =>
          (await started.connection.getAccountInfo(a))?.data.length ?? null
        const lengthsBefore = await Promise.all(dLane.map(lengthOf))
        assert.ok(
          excess.some((x) => x === 0),
          `a 2g-created lane account holds exact rent: ${excess.join(',')}`,
        )
        // the shared 2h setup, the members left unbound; then the pauser's roles
        fresh()
        const setup = await forkTo2h(chain, { bindMembers: false })
        // D's lane converted in a migrate_lanes transaction that converted Devnet lanes too
        const cases = setup.groups.flatMap((x) => x.cases)
        const dCase = cases.find((c) => c.mint === D && c.selector === SEPOLIA)
        assert.ok(dCase, "D's 2g-created lane migrated")
        // D's lane: the 2h layout grows its ChainConfigV2 (topped up from exact rent); nothing shrinks
        const lengthsAfter = await Promise.all(dLane.map(lengthOf))
        lengthsBefore.forEach((n, i) => {
          if (n !== null && lengthsAfter[i] !== null)
            assert.ok(lengthsAfter[i]! >= n, `D's lane account ${i}: ${n} -> ${lengthsAfter[i]}`)
        })
        assert.ok(lengthsAfter[1]! > lengthsBefore[1]!, "D's ChainConfigV2 grows")
        const others = cases.filter((c) => c.signature === dCase.signature && c.mint !== D)
        assert.ok(others.length, 'the same transaction converted other (Devnet) lanes')
        // S9e review m3: and those Devnet lanes were over-funded going in (lamports before the
        // batch above the rent of their migrated length), so the batch mixed a top-up with lanes
        // whose resizes return lamports
        const migrate = await started.connection.getTransaction(dCase.signature, {
          commitment: 'confirmed',
          maxSupportedTransactionVersion: 0,
        })
        assert.ok(migrate?.meta, 'the migrate_lanes transaction is readable')
        const keys = migrate.transaction.message
          .getAccountKeys({ accountKeysFromLookups: migrate.meta.loadedAddresses })
          .keySegments()
          .flat()
        const overFunded: number[] = []
        for (const c of others)
          for (const a of [
            deriveTokenPoolChainConfigPda(POOL_GROUPS_PROGRAM, c.selector, new PublicKey(c.mint)),
            deriveTokenPoolChainConfigV2Pda(POOL_GROUPS_PROGRAM, c.selector, new PublicKey(c.mint)),
            deriveTokenPoolChainConfigOverridePda(
              POOL_GROUPS_PROGRAM,
              c.selector,
              new PublicKey(c.mint),
            ),
          ]) {
            const i = keys.findIndex((k) => k.equals(a))
            const info = await started.connection.getAccountInfo(a)
            if (i < 0 || !info) continue
            const rent = await started.connection.getMinimumBalanceForRentExemption(
              info.data.length,
            )
            overFunded.push(migrate.meta.preBalances[i]! - rent)
          }
        assert.ok(
          overFunded.some((x) => x > 0),
          `a Devnet lane of the batch was over-funded: ${overFunded.join(',')}`,
        )
        for (const a of dLane) {
          const x = await rentExcess(started.connection, a)
          if (x !== null) assert.ok(x >= 0, 'rent-exempt after the resize')
        }
        await setGroupRolesOnFork(
          started.connection,
          new PublicKey(G2),
          {
            ...allRoles(key.publicKey),
            PAUSER_ROLE: [key.publicKey, pauser.publicKey],
            UNPAUSER_ROLE: [key.publicKey, pauser.publicKey],
          },
          key.publicKey,
        )
        await pollFork(
          async () =>
            decodePoolGroupIdlAccount(
              'group',
              (await started.connection.getAccountInfo(new PublicKey(G2)))!.data,
              G2,
            ),
          (x) => x.version === 3 && x.owner.equals(key.publicKey),
        )
        // the chain lifted on 2h (the other lanes go live through the make-live check)
        fresh()
        await cct.setPoolGroupChainPause({
          ...g,
          remoteChainSelector: SEPOLIA,
          pausedOutbound: false,
          pausedInbound: false,
          getChain: sepoliaGetChain,
          wallet: new AnchorWallet(key),
        })
      } catch (err) {
        await stopFork(fork)
        throw err
      }
    })
    after(() => stopFork(fork))

    it('the fixture: D is an unbound member of G2 with a hand-linked Sepolia lane and a standalone Fuji lane', async () => {
      fresh()
      const m = await cct.getPoolGroupTokenMembership({
        poolProgramAddress: program,
        tokenAddress: D,
      })
      assert.equal(m.membership?.member ?? false, false, 'no State slot binds D')
      const { poolGroupMembers } = await cct.getPoolGroupMembers(g)
      assert.ok(poolGroupMembers.some((x) => x.tokenAddress === D))
      const lane = await cct.getPoolGroupLane({ poolProgramAddress: program, ...sepoliaLane })
      assert.equal(lane.poolGroupAddress, G2)
      assert.equal(lane.kind, 'linked')
      const status = await cct.getPoolGroupParityStatus({
        poolProgramAddress: program,
        poolGroupAddresses: [G2],
      })
      assert.equal(
        status.members.find((x) => x.tokenAddress === D)?.status,
        'unbound',
        JSON.stringify(status.members),
      )
      assert.ok(
        status.memberStandaloneLanes.some(
          (l) => l.tokenAddress === D && l.remoteChainSelector === FUJI,
        ),
        JSON.stringify(status.memberStandaloneLanes, (_k, v: unknown) =>
          typeof v === 'bigint' ? String(v) : v,
        ),
      )
    })

    it('M4: the bind of D waits for its standalone lane: the remote stop, then the drain, each released only by its attestation', async () => {
      const base = {
        poolProgramAddress: program,
        poolGroupAddresses: [G2],
        getChain: unreachable,
        actors: { 'pool-group-owner': owner, 'pool-group-role': owner },
      }
      const plan = (over: Record<string, unknown>) => {
        fresh()
        return cct.getPoolGroupParityMigrationPlan({ ...base, payer: owner, ...over })
      }
      // unresolved: the standalone lane blocks the bind (5a)
      const unresolved = await plan({})
      assert.match(unresolved.blockedBy?.reason ?? '', /resolveMemberLanes/)
      // resolved, it waits: Fuji is not read, so its remote stop waits for the attestation
      const resolve = { acknowledgeStop: [fujiLane] }
      const remote = await plan({ resolve })
      const bind = remote.steps.find((s) => s.name === 'bindPoolGroupMembers')
      assert.ok(bind, remote.steps.map((s) => s.name).join(','))
      assert.deepEqual(bind.inputs.acknowledgeStoppedLanes, [fujiLane])
      assert.ok(bind.dependsOn.some((d) => d.includes('/awaitDrain/')))
      assert.match(
        remote.blockedBy?.reason ?? '',
        new RegExp(`remote side of ${D} → ${FUJI} cannot be read.*confirmRemoteOutboundStopped`),
      )
      // attested, the drain waits
      const drain = await plan({ resolve, confirmRemoteOutboundStopped: [fujiLane] })
      assert.doesNotMatch(drain.blockedBy?.reason ?? '', /cannot be read/)
      assert.match(
        drain.blockedBy?.reason ?? '',
        new RegExp(`inbound messages of ${D} from ${FUJI} may still be in flight`),
      )
      // both attested: the bind is ready and builds with the exact stop (not landed: D leaves
      // unbound below)
      fresh()
      const built = await cct.generateUnsignedMigratePoolGroupToParity({
        ...base,
        payer: owner,
        resolve,
        confirmRemoteOutboundStopped: [fujiLane],
        confirmInFlightDrained: [fujiLane],
      })
      const ready = built.ready.find((r) => r.step.name === 'bindPoolGroupMembers')
      assert.ok(ready, built.blockedBy?.reason ?? built.steps.map((s) => s.name).join(','))
      assert.ok(ready.transactions.length > 0)
    })

    it('B1: D leaves through the pause flow; the unlink lifts the lane pause in its own transaction, signed by the pauser and the owner', async () => {
      const solana = {
        confirmRemoteOutboundStopped: [sepoliaLane],
        confirmInFlightDrained: [sepoliaLane],
      }
      const params = { ...g, tokenAddress: D, getChain: unreachable, actors, solana }
      // D's lane is paused by its group (its own lane pause, set on 2g): no pause step, the waits
      // are attested, and the unlink lifts that pause in its own transaction
      fresh()
      const lanePaused = await cct.getPoolGroupLane({ poolProgramAddress: program, ...sepoliaLane })
      assert.equal(lanePaused.pausedOutbound, true)
      assert.equal(lanePaused.pausedInbound, true)
      fresh()
      const plan = await cct.getMultiTokenPoolTokenRemovalPlan({ ...params, payer: owner })
      assert.ok(!plan.steps.some((s) => s.name === 'pauseLaneOutbound'))
      const planned = plan.steps.find((s) => s.name === 'unlinkPoolGroupLanes')
      assert.ok(planned, plan.steps.map((s) => s.name).join(','))
      assert.equal(planned.inputs.liftLanePauseBy, pauser.publicKey.toBase58())
      assert.equal(planned.signer.address, owner)
      const runId = plan.runId
      const landedStepIds: string[] = []
      // the owner's signed run: the unlink needs the pauser's signature too, so it is refused
      // with both named (nothing lands)
      fresh()
      await assert.rejects(
        cct.removeMultiTokenPoolToken({
          ...params,
          runId,
          landedStepIds,
          wallet: new AnchorWallet(key),
        }),
        (e: unknown) =>
          e instanceof Error &&
          e.message.includes(pauser.publicKey.toBase58()) &&
          e.message.includes(owner) &&
          /generateUnsignedRemoveMultiTokenPoolToken/.test(e.message),
      )
      fresh()
      assert.equal(
        (await cct.getPoolGroupLane({ poolProgramAddress: program, ...sepoliaLane }))
          .poolGroupAddress,
        G2,
        'the refused run unlinked nothing',
      )
      // unsigned: the unlink's transaction carries set_lane_pause(false, false) first and names
      // both signers; signed by both, it lands
      fresh()
      const unsigned = await cct.generateUnsignedRemoveMultiTokenPoolToken({
        ...params,
        runId,
        landedStepIds,
        payer: owner,
      })
      const unlink = unsigned.ready.find((r) => r.step.name === 'unlinkPoolGroupLanes')
      assert.ok(
        unlink,
        unsigned.blockedBy?.reason ?? JSON.stringify(unsigned.steps.map((s) => s.name)),
      )
      assert.equal(unlink.step.inputs.liftLanePauseBy, pauser.publicKey.toBase58())
      assert.equal(unlink.transactions.length, 1)
      for (const tx of unlink.transactions) {
        assert.deepEqual(
          tx.requiredSigners.map((r) => r.address).sort(),
          [owner, pauser.publicKey.toBase58()].sort(),
        )
        const pool = tx.instructions.filter((ix) => ix.programId.equals(POOL_GROUPS_PROGRAM))
        assert.equal(pool.length, 2, 'set_lane_pause, then unlink_lanes')
        const { blockhash } = await chain.connection.getLatestBlockhash()
        const vtx = new VersionedTransaction(
          new TransactionMessage({
            payerKey: key.publicKey,
            recentBlockhash: blockhash,
            instructions: tx.instructions,
          }).compileToV0Message(tx.lookupTables),
        )
        vtx.sign([key, pauser])
        await chain.connection.confirmTransaction(await chain.connection.sendTransaction(vtx))
      }
      fresh()
      const unlinked = await pollFork(
        () => cct.getPoolGroupLane({ poolProgramAddress: program, ...sepoliaLane }),
        (l) => l.poolGroupAddress === null,
      )
      assert.equal(unlinked.pausedOutbound, false)
      assert.equal(unlinked.pausedInbound, false)
      // the owner's membership close
      fresh()
      const left = await cct.removeMultiTokenPoolToken({
        ...params,
        runId,
        landedStepIds: [...landedStepIds, unlink.step.id],
        wallet: new AnchorWallet(key),
      })
      assert.ok(
        left.steps.some((s) => s.name === 'closePoolGroupMembers'),
        left.blockedBy?.reason ?? left.steps.map((s) => s.name).join(','),
      )
      fresh()
      const { poolGroupMembers } = await cct.getPoolGroupMembers(g)
      assert.ok(!poolGroupMembers.some((x) => x.tokenAddress === D), 'D is no member')
    })
  },
)
