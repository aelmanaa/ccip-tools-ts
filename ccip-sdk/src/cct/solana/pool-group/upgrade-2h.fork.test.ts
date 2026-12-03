/**
 * S8a on a Surfpool fork of Solana Devnet: the 2h upgrade of the pool-groups program in place, on
 * the fork only (§5.2): the feature probes answer on the 2g binary and on the 2h one (m11), the
 * 2g-write refusal and the pause exception (back-compat B), the loader upgrade with the ELF hash,
 * and the fixture groups migrated with the permissionless instructions, then read back by the
 * version-aware decoders.
 *
 * `DUMP_2H_VECTORS=<file>` writes the upgraded accounts the unit vectors are built from.
 *
 * Run: `with-private-rpcs.sh node --test src/cct/solana/pool-group/upgrade-2h.fork.test.ts`
 */

import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { after, before, describe, it } from 'node:test'

import { type PublicKey, Keypair, LAMPORTS_PER_SOL } from '@solana/web3.js'

import '../../../index.ts'
import { rpcEndpoint } from '../../../../../scripts/test-endpoints.ts'
import { networkInfo } from '../../../networks.ts'
import {
  type SurfpoolInstance,
  isSurfpoolAvailable,
  pollFork,
  startFork,
  stopFork,
} from '../../../solana/__tests__/surfpool.ts'
import { SolanaChain } from '../../../solana/index.ts'
import { deriveTokenPoolChainConfigV2Pda } from '../../../solana/token-pool.ts'
import { CCTOperationUnsupportedError } from '../../errors.ts'
import { SolanaTokenManager } from '../index.ts'
import { deriveTokenPoolConfigPda } from '../programs/token-pool.ts'
import {
  type ForkGroupMigration,
  FORK_FIXTURE_GROUPS,
  POOL_GROUPS_PROGRAM,
  bindForkGroupDecimals,
  has2hBinary,
  migrateForkGroupTo2h,
  upgradeForkTo2h,
} from './__tests__/fork-2h.ts'
import {
  decodePoolGroupChainConfigV2,
  decodePoolGroupIdlAccount,
  poolGroupPdas,
  poolGroupRecordView,
  poolStateAllowListLen,
  readStateGroupTail,
} from './accounts.ts'
import { listPoolGroupLaneRequests } from './operations/get-pool-group-lane.ts'
import { getPoolGroupProgramFeatures } from './program.ts'

const PORT = 18_991
const PROGRAM = POOL_GROUPS_PROGRAM.toBase58()

describe(
  'S8a: the 2h upgrade on a Devnet fork',
  { skip: !isSurfpoolAvailable() || !has2hBinary(), timeout: 1_800_000 },
  () => {
    const fork: { surfpool?: SurfpoolInstance; connection?: SolanaChain['connection'] } = {}
    let chain: SolanaChain
    let cct: SolanaTokenManager
    const payer = Keypair.generate()
    before(async () => {
      const started = await startFork({ upstreamUrl: rpcEndpoint('RPC_SOLANA_DEVNET'), port: PORT })
      Object.assign(fork, started)
      chain = new SolanaChain(started.connection, networkInfo('solana-devnet'), { apiClient: null })
      cct = SolanaTokenManager.fromChain(chain)
      const sig = await started.connection.requestAirdrop(payer.publicKey, 50 * LAMPORTS_PER_SOL)
      await started.connection.confirmTransaction(sig, 'confirmed')
    })
    after(() => stopFork(fork))

    const ref = (group: PublicKey) => ({
      poolProgramAddress: PROGRAM,
      poolGroupAddress: group.toBase58(),
    })
    let groupOwner: string
    /** Raw accounts for the unit vectors (`DUMP_2H_VECTORS`), 2g before the upgrade, 2h after. */
    const dump: Record<string, string> = {}
    const hex = (b: Buffer) => b.toString('hex')

    it('2g: dumps the fixture groups, records and lanes as Devnet holds them', async () => {
      for (const group of FORK_FIXTURE_GROUPS) {
        const info = (await chain.connection.getAccountInfo(group))!
        dump[`group-2g:${group.toBase58()}`] = hex(info.data)
        const g = decodePoolGroupIdlAccount('group', info.data, group.toBase58())
        for (const s of g.chainSelectors) {
          const gcp = poolGroupPdas.groupChain(POOL_GROUPS_PROGRAM, group, BigInt(s.toString()))
          dump[`gcp-2g:${gcp.toBase58()}`] = hex((await chain.connection.getAccountInfo(gcp))!.data)
        }
        for (let id = 0; id < g.nextPolicyId; id++) {
          const policy = poolGroupPdas.policy(POOL_GROUPS_PROGRAM, group, id)
          const pinfo = await chain.connection.getAccountInfo(policy)
          if (pinfo) dump[`policy-2g:${policy.toBase58()}`] = hex(pinfo.data)
        }
        const lanes = await listPoolGroupLaneRequests(
          'fork',
          chain,
          { program: POOL_GROUPS_PROGRAM, group },
          { fix: 'none' },
        )
        for (const lane of lanes)
          dump[`lane-2g:${lane.mint.toBase58()}:${lane.selector}`] = hex(Buffer.from(lane.v2!.data))
      }
    })

    it('2g: every probe answers, parity2h absent', async () => {
      const features = await getPoolGroupProgramFeatures(chain, POOL_GROUPS_PROGRAM)
      if (features.includes('parity2h')) return // Devnet is upgraded already: nothing to prove
      assert.deepEqual(features, ['groups', 'hooks', 'drivenLanes', 'drivenLanesV2Layout', 'roles'])
    })

    it('2g: a write is refused (parity2h missing), a pause still builds (back-compat B)', async (t) => {
      if ((await getPoolGroupProgramFeatures(chain, POOL_GROUPS_PROGRAM)).includes('parity2h'))
        return t.skip('Devnet is at 2h already')
      const group = FORK_FIXTURE_GROUPS[0]!
      const decoded = decodePoolGroupIdlAccount(
        'group',
        (await chain.connection.getAccountInfo(group))!.data,
        group.toBase58(),
      )
      groupOwner = decoded.owner.toBase58()
      await assert.rejects(
        cct.generateUnsignedSetPoolGroupSettings({
          ...ref(group),
          payer: groupOwner,
          maxBpsFee: 1,
        }),
        (e: unknown) =>
          e instanceof CCTOperationUnsupportedError && e.context.feature === 'parity2h',
      )
      // the owner may always pause: built, not sent
      const pause = await cct.generateUnsignedSetPoolGroupPause({
        ...ref(group),
        payer: groupOwner,
        paused: !decoded.paused,
      })
      assert.ok(pause.transactions.length >= 1)
      // and a lane pause (review S8a minor 11): byte-identical on 2g, so it builds there too
      const lanes = await listPoolGroupLaneRequests(
        'fork',
        chain,
        { program: POOL_GROUPS_PROGRAM, group },
        { fix: 'none' },
      )
      const lane = lanes[0]!
      const lanePause = await cct.generateUnsignedSetPoolGroupLanePause({
        ...ref(group),
        payer: groupOwner,
        tokenAddress: lane.mint.toBase58(),
        remoteChainSelectors: [lane.selector],
        pausedOutbound: true,
      })
      assert.ok(lanePause.transactions.length >= 1)
    })

    let upgrade: Awaited<ReturnType<typeof upgradeForkTo2h>>
    it('upgrades in place with the loader (extend, then upgrade a slot later); the ELF hash is pinned', async () => {
      upgrade = await upgradeForkTo2h(chain)
      assert.ok(upgrade, 'the fork was 2g')
      // the real loader path the Devnet upgrade takes, not the cheatcode (review S8a minor 3)
      if (!process.env.FORK_UPGRADE_ALLOW_WRITE_PROGRAM) {
        assert.equal(upgrade.method, 'loader')
        assert.ok(upgrade.extendedBy > 0, 'the 2h binary is larger: the ProgramData was extended')
      }
      console.log(
        `upgrade: method ${upgrade.method}, extended by ${upgrade.extendedBy} B, sha256 ${upgrade.sha256.slice(0, 12)}…`,
      )
      assert.deepEqual(await getPoolGroupProgramFeatures(chain, POOL_GROUPS_PROGRAM), [
        'groups',
        'hooks',
        'drivenLanes',
        'drivenLanesV2Layout',
        'roles',
        'parity2h',
      ])
    })

    const migrations: ForkGroupMigration[] = []
    it('migrates the fixture groups with the permissionless instructions', async () => {
      for (const group of FORK_FIXTURE_GROUPS)
        migrations.push(await migrateForkGroupTo2h(chain, group, payer))
      console.log(
        migrations
          .map(
            (m) =>
              `${m.group}: group ${m.groupMigrated ? 'v3' : 'kept'}, ${m.records} records, ${m.lanesMigrated} lanes (${m.cases.map((c) => `${c.case}/${c.copiedPools}`).join(', ')}); refused ${m.lanesRefused
                .map((l) => `${l.mint}→${l.selector}: ${l.reason.slice(0, 160)}`)
                .join(' | ')}`,
          )
          .join('\n'),
      )
      for (const group of FORK_FIXTURE_GROUPS) {
        const decoded = await pollFork(
          async () =>
            decodePoolGroupIdlAccount(
              'group',
              (await chain.connection.getAccountInfo(group))!.data,
              group.toBase58(),
            ),
          (g) => g.version === 3,
        )
        assert.equal(decoded.version, 3)
        assert.equal(decoded.parity.parityCutover, false)
        for (const s of decoded.chainSelectors) {
          const gcp = poolGroupPdas.groupChain(POOL_GROUPS_PROGRAM, group, BigInt(s.toString()))
          const record = await pollFork(
            async () =>
              decodePoolGroupIdlAccount(
                'groupChainPolicy',
                (await chain.connection.getAccountInfo(gcp))!.data,
                gcp.toBase58(),
              ),
            (r) => r.version === 2,
          )
          const view = poolGroupRecordView(record)
          assert.equal(view.recordVersion, 2)
          // a migrated record follows the default for no Connection/RemotePool (derive_v1_inherits)
          assert.equal(view.inherits.connection, false)
          assert.equal(view.inherits.remotePool, false)
          assert.equal(view.inherits.destOverhead, view.inherits.fee)
        }
      }
    })

    it('reads the migrated lanes at revision 1 (trailer), and the State tails, and dumps vectors', async () => {
      let revised = 0
      for (const group of FORK_FIXTURE_GROUPS) {
        const lanes = await listPoolGroupLaneRequests(
          'fork',
          chain,
          { program: POOL_GROUPS_PROGRAM, group },
          { fix: 'none' },
        )
        for (const lane of lanes) {
          const v2Address = deriveTokenPoolChainConfigV2Pda(
            POOL_GROUPS_PROGRAM,
            lane.selector,
            lane.mint,
          )
          const v2 = await pollFork(
            async () => (await chain.connection.getAccountInfo(v2Address))!,
            (a) => (decodePoolGroupChainConfigV2(a.data, 'lane').ext?.extRevision ?? 0) >= 1,
          )
          const decoded = decodePoolGroupChainConfigV2(Buffer.from(v2.data), 'lane')
          assert.ok(decoded.ext)
          if (decoded.ext.extRevision >= 1) {
            revised++
            assert.equal(decoded.ext.inlineHook, null)
            dump[`lane-rev1:${lane.mint.toBase58()}:${lane.selector}`] = Buffer.from(
              v2.data,
            ).toString('hex')
          } else
            dump[`lane-rev0:${lane.mint.toBase58()}:${lane.selector}`] = Buffer.from(
              v2.data,
            ).toString('hex')
          const state = deriveTokenPoolConfigPda(POOL_GROUPS_PROGRAM, lane.mint)
          const stateInfo = (await chain.connection.getAccountInfo(state))!
          const tail = readStateGroupTail(stateInfo.data, poolStateAllowListLen(stateInfo.data))
          assert.notEqual(tail.layout, 'invalid')
          dump[`state:${lane.mint.toBase58()}`] = stateInfo.data.toString('hex')
        }
        const info = (await chain.connection.getAccountInfo(group))!
        dump[`group-v3:${group.toBase58()}`] = info.data.toString('hex')
      }
      // one migrate_lanes transaction as core parses it (the event decoder's vector)
      const first = migrations.flatMap((m) => m.cases)[0]
      if (first) {
        const tx = await chain.getTransaction(first.signature)
        dump['tx-migrate-lanes'] = JSON.stringify(
          tx.logs.map(({ address, index, data, topics, type, level }) => ({
            address,
            index,
            data,
            topics,
            type,
            level,
          })),
        )
      }
      // every lane a LaneMigrated2h event names reads at revision 1
      const migrated = new Set(
        migrations.flatMap((m) => m.cases.map((c) => `${c.mint}:${c.selector}`)),
      )
      console.log(`lanes at revision 1: ${revised}; converted by events: ${migrated.size}`)
      assert.equal(revised, migrated.size)
      if (process.env.DUMP_2H_VECTORS)
        writeFileSync(process.env.DUMP_2H_VECTORS, JSON.stringify(dump, null, 1))
    })

    it('binds the fixture groups (uniform decimals) and reads the binding back', async () => {
      for (const group of FORK_FIXTURE_GROUPS) {
        const b = await bindForkGroupDecimals(chain, group, payer)
        console.log(
          `${b.group}: decimals ${b.decimals} (${b.proved} lanes proved) ${b.reason ?? ''}`,
        )
        assert.notEqual(b.decimals, null, b.reason ?? 'unbound')
        const g = await pollFork(
          () => cct.getPoolGroup(ref(group)),
          (r) => r.parity.rateLimitDecimals !== null,
        )
        assert.ok(g.features.includes('parity2h'))
        assert.equal(g.version, 3)
        assert.equal(g.parity.rateLimitDecimals, b.decimals)
        assert.equal(g.parity.bindingSession, null)
        for (const s of g.remoteChainSelectors) {
          const record = await cct.getPoolGroupChain({ ...ref(group), remoteChainSelector: s })
          assert.equal(record.recordVersion, 2)
          assert.equal(record.rateLimitDecimals, b.decimals)
        }
        const lanes = await cct.getPoolGroupLanes(ref(group))
        for (const lane of lanes) {
          assert.equal(lane.extRevision, 1)
          assert.ok(['missing', 'standard', 'governed'].includes(lane.ftfOverride))
          assert.equal(typeof lane.tokenDecimals, 'number')
          if (lane.typeSource?.rateLimit.kind === 'default')
            assert.equal(lane.rateLimitDecimals, b.decimals)
        }
      }
    })
  },
)
