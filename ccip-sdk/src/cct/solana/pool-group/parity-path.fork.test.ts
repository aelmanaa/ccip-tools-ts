/**
 * S8d: the whole 2h migration path, in the migration planner's order (S8 §2.7.2 steps 4-14), through
 * the S8d ops on the real 2g Devnet fixture groups (G2 `AgaD…`, BDiS), on a Surfpool fork: before
 * the upgrade the 2h ops refuse and the binding waits for it; after it, `migratePoolGroup`,
 * `migratePoolGroupRecords`, the uniform binding (5b), `initPoolGroupLaneFtfBuckets` and the reset
 * by source (6-7), the cutover refused while revision-0 lanes remain, `migratePoolGroupLanes` (10),
 * the post-check reads (12), the cutover (13) and the legacy clear (14). The migration planner
 * itself is S8e; this suite runs its steps one op at a time. A test key holds every role and the
 * ownership through the role-table cheatcode (the fork has no key of a real holder). Every write
 * lands on the local fork only.
 *
 * Run (through the private-RPC wrapper): `FORK_TESTS=1 node --test
 * src/cct/solana/pool-group/parity-path.fork.test.ts` (needs `surfpool` and the 2h binary).
 */

import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'

import { Wallet as AnchorWallet } from '@coral-xyz/anchor'
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey } from '@solana/web3.js'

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
import { CCTOperationUnsupportedError, CCTParamsInvalidError } from '../../errors.ts'
import { SolanaTokenManager } from '../index.ts'
import { cutoverMembershipStops } from './__tests__/cutover-stops.ts'
import {
  FORK_FIXTURE_GROUPS,
  POOL_GROUPS_PROGRAM,
  has2hBinary,
  upgradeForkTo2h,
} from './__tests__/fork-2h.ts'
import { decodePoolGroupIdlAccount } from './accounts.ts'
import { allRoles, setGroupRolesOnFork } from './roles.test.helpers.ts'

const PORT = 18_999
const SEPOLIA = networkInfo('ethereum-testnet-sepolia').chainSelector
const program = POOL_GROUPS_PROGRAM.toBase58()

describe(
  'S8d: the 2h migration path to the cutover on the 2g fixture groups (Devnet fork)',
  { skip: !isSurfpoolAvailable() || !has2hBinary(), timeout: 1_500_000 },
  () => {
    const fork: { surfpool?: SurfpoolInstance; connection?: Connection } = {}
    let chain: SolanaChain
    let cct: SolanaTokenManager
    let getChain: ChainGetter
    const key = Keypair.generate()
    const crank = Keypair.generate()
    const payer = key.publicKey.toBase58()
    const ref = (g: string) => ({ poolProgramAddress: program, poolGroupAddress: g })
    const groups = FORK_FIXTURE_GROUPS.map((g) => g.toBase58())
    const readGroup = (g: string) => async () =>
      decodePoolGroupIdlAccount(
        'group',
        (await fork.connection!.getAccountInfo(FORK_FIXTURE_GROUPS[groups.indexOf(g)]!))!.data,
        g,
      )
    /** A fresh manager on a fresh connection (account reads are cached for 5 s). */
    const fresh = () => {
      chain = new SolanaChain(
        new Connection(fork.connection!.rpcEndpoint, 'confirmed'),
        networkInfo('solana-devnet'),
        { apiClient: null },
      )
      cct = SolanaTokenManager.fromChain(chain)
    }
    /** The group's lanes per chain. */
    const lanesOf = async (g: string) => {
      fresh()
      return cct.getPoolGroupLanes(ref(g))
    }

    before(async () => {
      const started = await startFork({ upstreamUrl: rpcEndpoint('RPC_SOLANA_DEVNET'), port: PORT })
      Object.assign(fork, started)
      fresh()
      for (const k of [key, crank]) {
        const sig = await started.connection.requestAirdrop(k.publicKey, 20 * LAMPORTS_PER_SOL)
        await started.connection.confirmTransaction(sig, 'confirmed')
      }
      const sepolia = await EVMChain.fromUrl(await reachableRpcEndpoint('RPC_SEPOLIA'))
      getChain = (selector) => {
        if (selector === SEPOLIA) return Promise.resolve(sepolia)
        return Promise.reject(
          new CCTParamsInvalidError('test', 'getChain', `no RPC for ${selector}`),
        )
      }
    })
    after(() => stopFork(fork))

    it('before the upgrade (2g): the 2h ops refuse (parity2h missing); the binding waits for the upgrade', async () => {
      for (const g of groups) {
        await assert.rejects(
          cct.generateUnsignedMigratePoolGroupRecords({ ...ref(g), payer }),
          (e: unknown) => e instanceof CCTOperationUnsupportedError,
        )
        await assert.rejects(
          cct.generateUnsignedMigratePoolGroupLanes({
            ...ref(g),
            remoteChainSelector: SEPOLIA,
            payer,
          }),
          (e: unknown) => e instanceof CCTOperationUnsupportedError,
        )
        const plan = await cct.getPoolGroupRateLimitDecimalsBindingPlan({ ...ref(g), payer })
        assert.match(plan.blockedBy?.reason ?? '', /^programUpgrade:/)
        assert.equal((await readGroup(g)()).version, 2)
      }
    })

    it('steps 3-5: the upgrade, then migratePoolGroup and migratePoolGroupRecords (a stranger cranks them)', async () => {
      await upgradeForkTo2h(chain)
      fresh()
      const wallet = new AnchorWallet(crank)
      for (const g of groups) {
        const migrated = await cct.migratePoolGroup({ ...ref(g), wallet })
        assert.ok(
          migrated.followUps?.some((f) => f.operation === 'migratePoolGroupRecords'),
          'the 2h follow-ups',
        )
        await pollFork(readGroup(g), (x) => x.version === 3)
        fresh()
        await cct.migratePoolGroupRecords({ ...ref(g), wallet })
        // re-run: everything is version 2 now, nothing is built
        fresh()
        const again = await pollFork(
          () => cct.generateUnsignedMigratePoolGroupRecords({ ...ref(g), payer }),
          (r) => r.transactions.length === 0,
        )
        assert.equal(again.transactions.length, 0)
        // the test key takes the roles and the ownership (the owner steps follow)
        await setGroupRolesOnFork(
          fork.connection!,
          FORK_FIXTURE_GROUPS[groups.indexOf(g)]!,
          allRoles(key.publicKey),
          key.publicKey,
        )
        await pollFork(readGroup(g), (x) => x.owner.equals(key.publicKey))
        // an unbound pre-2h group with lanes: every write result says so (RATE_LIMIT_UNBOUND)
        fresh()
        const probe = await cct.generateUnsignedInitPoolGroupLaneFtfBuckets({
          ...ref(g),
          remoteChainSelector: SEPOLIA,
          payer,
        })
        assert.ok(
          probe.transactions.length === 0 ||
            probe.findings.some((f) => /RATE_LIMIT_UNBOUND/.test(f.reason)),
          'the RATE_LIMIT_UNBOUND warning',
        )
      }
    })

    it('step 5b: the uniform groups bind right after the records (onboarding unfrozen)', async () => {
      for (const g of groups) {
        fresh()
        const run = await cct.bindPoolGroupRateLimitDecimals({
          ...ref(g),
          wallet: new AnchorWallet(key),
        })
        assert.equal(run.blockedBy, undefined, run.blockedBy?.reason ?? '')
        const bound = await pollFork(readGroup(g), (x) => x.parity.rateLimitDecimalsSet)
        assert.ok(bound.parity.rateLimitDecimalsSet)
      }
    })

    it('steps 6-7: the FTF repair (governed overrides, a takeover reported), then the reset by RATE_LIMIT source', async () => {
      for (const g of groups) {
        fresh()
        const ftf = await cct.initPoolGroupLaneFtfBuckets({
          ...ref(g),
          remoteChainSelector: SEPOLIA,
          wallet: new AnchorWallet(crank),
        })
        for (const l of ftf.lanes) assert.ok(['create', 'takeOver'].includes(l.action))
        const reset = ftf.followUps?.find((f) => f.operation === 'resetPoolGroupLaneBuckets')
        if (!ftf.lanes.length) continue
        assert.ok(reset, 'the reset follow-up')
        await pollFork(
          async () => {
            fresh()
            return cct.getPoolGroupLanes(ref(g))
          },
          (ls) => ls.every((l) => l.ftfOverride === 'governed'),
        )
        fresh()
        const done = await cct.resetPoolGroupLaneBuckets({
          ...ref(g),
          remoteChainSelector: SEPOLIA,
          tokenAddresses: ftf.lanes.map((l) => l.tokenAddress),
          policyId: 'bySource',
          getChain,
          wallet: new AnchorWallet(key),
        })
        assert.deepEqual(
          done.resets.flatMap((r) => r.tokenAddresses).sort(),
          ftf.lanes.map((l) => l.tokenAddress).sort(),
        )
        for (const r of done.refills)
          assert.deepEqual(r.buckets, ['outbound', 'inbound', 'ftfOutbound', 'ftfInbound'])
        // re-run: every override is governed, nothing to repair
        fresh()
        const again = await cct.generateUnsignedInitPoolGroupLaneFtfBuckets({
          ...ref(g),
          remoteChainSelector: SEPOLIA,
          payer,
        })
        assert.deepEqual(again.lanes, [])
      }
    })

    it('step 13 before step 10: the cutover is refused while revision-0 lanes remain; the legacy clear before the cutover too', async () => {
      for (const g of groups) {
        fresh()
        const rev0 = (await lanesOf(g)).filter((l) => l.extRevision === 0)
        assert.ok(rev0.length > 0, 'the fixture lanes are still at revision 0')
        await assert.rejects(
          cct.generateUnsignedSetPoolGroupParityCutover({
            ...ref(g),
            cutover: true,
            confirmIrreversible: true,
            payer,
          }),
          (e: unknown) =>
            e instanceof CCTParamsInvalidError &&
            e.context.param === 'acknowledge' &&
            /revision 0 fail LaneNotMigrated/.test(e.message),
        )
        await assert.rejects(
          cct.generateUnsignedClearPoolGroupRecordLegacyPools({ ...ref(g), payer }),
          (e: unknown) =>
            e instanceof CCTParamsInvalidError && /ParityCutoverNotSet/.test(e.message),
        )
      }
    })

    it('step 10: migratePoolGroupLanes converts every lane (a stranger cranks it); step 12 reads them healthy', async () => {
      for (const g of groups) {
        fresh()
        const r = await cct.migratePoolGroupLanes({
          ...ref(g),
          remoteChainSelector: SEPOLIA,
          wallet: new AnchorWallet(crank),
        })
        assert.deepEqual(r.skipped, [])
        assert.ok(r.conversions.length > 0)
        const after = await pollFork(
          () => lanesOf(g),
          (ls) => ls.every((l) => l.extRevision === 1),
        )
        for (const l of after) {
          assert.equal(l.extRevision, 1)
          assert.equal(l.ftfOverride, 'governed')
          assert.equal(l.failsClosed.outbound, null, l.failsClosed.outbound?.reason ?? '')
          assert.equal(l.failsClosed.inbound, null, l.failsClosed.inbound?.reason ?? '')
        }
        // re-run: nothing left at revision 0
        fresh()
        const again = await cct.generateUnsignedMigratePoolGroupLanes({
          ...ref(g),
          remoteChainSelector: SEPOLIA,
          payer,
        })
        assert.equal(again.transactions.length, 0)
      }
    })

    it('step 13: the owner cuts over (explicit and irreversible); step 14 clears the legacy flags', async () => {
      for (const g of groups) {
        fresh()
        // S9c: the live lanes of mints that are not bound members stop at the cutover (rule 6):
        // the acknowledgement is exact (the fixtures' hand-linked lanes of mints that never joined)
        const stoppedLanes = await cutoverMembershipStops(
          chain,
          POOL_GROUPS_PROGRAM,
          new PublicKey(g),
        )
        if (stoppedLanes.length)
          await assert.rejects(
            cct.generateUnsignedSetPoolGroupParityCutover({
              ...ref(g),
              cutover: true,
              confirmIrreversible: true,
              payer: key.publicKey.toBase58(),
            }),
            (e: unknown) =>
              e instanceof CCTParamsInvalidError && e.context.param === 'acknowledge.stoppedLanes',
          )
        const cut = await cct.setPoolGroupParityCutover({
          ...ref(g),
          cutover: true,
          confirmIrreversible: true,
          ...(stoppedLanes.length && { acknowledge: { stoppedLanes } }),
          wallet: new AnchorWallet(key),
        })
        const id = (l: { tokenAddress: string; remoteChainSelector: bigint }) =>
          `${l.tokenAddress}:${l.remoteChainSelector}`
        assert.deepEqual(cut.failsClosed.map(id).sort(), stoppedLanes.map(id).sort())
        assert.ok(
          cut.failsClosed.every(
            (f) => f.code === 'LaneMintNotMember' || f.code === 'SubsetTokenNotFound',
          ),
        )
        const after = await pollFork(readGroup(g), (x) => x.parity.parityCutover)
        assert.equal(after.parity.parityCutover, true)
        fresh()
        for (const s of (await cct.getPoolGroup(ref(g))).remoteChainSelectors) {
          const record = await cct.getPoolGroupChain({ ...ref(g), remoteChainSelector: s })
          assert.equal(record.parityCutover, true)
        }
        // a second cutover builds nothing
        const again = await cct.generateUnsignedSetPoolGroupParityCutover({
          ...ref(g),
          cutover: true,
          confirmIrreversible: true,
          payer,
        })
        assert.equal(again.transactions.length, 0)
        // step 14: the flagged records lose their flags (none flagged builds nothing)
        const clear = await cct.clearPoolGroupRecordLegacyPools({
          ...ref(g),
          wallet: new AnchorWallet(key),
        })
        for (const c of clear.cleared) assert.ok(c.pools > 0)
        fresh()
        const stopped = new Set(stoppedLanes.map(id))
        for (const l of await lanesOf(g)) {
          assert.equal(l.parityCutover, true)
          // the acknowledged lanes fail closed by intent (rule 6), both ways
          const code = stopped.has(id(l)) ? 'LaneMintNotMember' : undefined
          assert.equal(l.failsClosed.outbound?.code, code, l.failsClosed.outbound?.reason ?? '')
          assert.equal(l.failsClosed.inbound?.code, code, l.failsClosed.inbound?.reason ?? '')
        }
      }
    })
  },
)
