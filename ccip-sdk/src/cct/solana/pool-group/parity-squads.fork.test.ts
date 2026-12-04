/**
 * S8f: the 2h migration through a Squads v4 vault on a Surfpool fork of Devnet. Before the upgrade
 * the frozen S7 build (`MTTP_S7_SDK`) grows the real 2g group 2vT87r to 24 chain records, then the
 * group's owner and every role move to a 2-of-3 vault (role-table cheatcode). After the upgrade the
 * unsigned planner runs wave by wave with `executor: 'squads-v4'`: the vault proposes, approves and
 * executes its steps in batches, and a hot key outside the vault signs what a vault cannot (the
 * record lookup table, slot-bound) and the cranks. The whole-set writers (`migrate_records`, the
 * binding's Finish, the cutover) pass all 24 records inside `vaultTransactionExecute`, through the
 * record table. Every write lands on the local fork only.
 *
 * Run (through the private-RPC wrapper): `FORK_TESTS=1 MTTP_S7_SDK=<worktree of 2c857e1d> node
 * --test src/cct/solana/pool-group/parity-squads.fork.test.ts` (needs `surfpool` and the 2h binary).
 */

import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'

import { Wallet as AnchorWallet } from '@coral-xyz/anchor'
import {
  type AddressLookupTableAccount,
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
} from '@solana/web3.js'

import '../../../index.ts'
import { reachableRpcEndpoint, rpcEndpoint } from '../../../../../scripts/test-endpoints.ts'
import type { ChainGetter } from '../../../chain.ts'
import { EVMChain } from '../../../evm/index.ts'
import { ChainFamily, NetworkType, networkInfo } from '../../../networks.ts'
import SELECTORS from '../../../selectors.ts'
import {
  type SurfpoolInstance,
  isSurfpoolAvailable,
  pollFork,
  startFork,
  stopFork,
} from '../../../solana/__tests__/surfpool.ts'
import { SolanaChain } from '../../../solana/index.ts'
import { CCTParamsInvalidError } from '../../errors.ts'
import { SolanaTokenManager } from '../index.ts'
import { cutoverMembershipStops } from './__tests__/cutover-stops.ts'
import { POOL_GROUPS_PROGRAM, has2hBinary, upgradeForkTo2h } from './__tests__/fork-2h.ts'
import { hasS7Build, loadS7 } from './__tests__/s7-frozen.ts'
import { decodePoolGroupIdlAccount } from './accounts.ts'
import type { PoolGroupParityMigrationStepName } from './planners/types.ts'
import { allRoles, setGroupRolesOnFork } from './roles.test.helpers.ts'
import { SquadsHarness } from './squads.test.helpers.ts'
import { toPoolGroupSquadsBatch } from './squads.ts'

const O = new PublicKey('2vT87rBXGGNfWgWTvLNT8HthcPQ1FcEaKqNu2nBMmU6B')
const PORT = 18_993
const SEPOLIA = networkInfo('ethereum-testnet-sepolia').chainSelector
const program = POOL_GROUPS_PROGRAM.toBase58()

describe(
  'S8f: migratePoolGroupToParity through a Squads vault, 24 chain records (Devnet fork)',
  { skip: !isSurfpoolAvailable() || !has2hBinary() || !hasS7Build(), timeout: 2_400_000 },
  () => {
    const fork: { surfpool?: SurfpoolInstance; connection?: Connection } = {}
    let chain: SolanaChain
    let cct: SolanaTokenManager
    let squads: SquadsHarness
    let getChain: ChainGetter
    const hot = Keypair.generate()
    const [creator, m1, m2, m3] = [0, 1, 2, 3].map(() => Keypair.generate())
    const fresh = () => {
      chain = new SolanaChain(
        new Connection(fork.connection!.rpcEndpoint, 'confirmed'),
        networkInfo('solana-devnet'),
        { apiClient: null },
      )
      cct = SolanaTokenManager.fromChain(chain)
    }
    const readGroup = async () =>
      decodePoolGroupIdlAccount('group', (await fork.connection!.getAccountInfo(O))!.data, 'g')

    before(async () => {
      const started = await startFork({ upstreamUrl: rpcEndpoint('RPC_SOLANA_DEVNET'), port: PORT })
      Object.assign(fork, started)
      fresh()
      for (const k of [hot, creator!, m1!, m2!, m3!])
        await started.connection.confirmTransaction(
          await started.connection.requestAirdrop(k.publicKey, 20 * LAMPORTS_PER_SOL),
          'confirmed',
        )
      const sepolia = await EVMChain.fromUrl(await reachableRpcEndpoint('RPC_SEPOLIA'))
      getChain = (selector) =>
        selector === SEPOLIA
          ? Promise.resolve(sepolia)
          : Promise.reject(new CCTParamsInvalidError('test', 'getChain', `no RPC for ${selector}`))
      squads = new SquadsHarness(started.connection)
      await squads.create(
        creator!,
        Keypair.generate(),
        [m1!.publicKey, m2!.publicKey, m3!.publicKey],
        2,
      )
      await squads.send(
        'fundVault',
        [creator!],
        [
          SystemProgram.transfer({
            fromPubkey: creator!.publicKey,
            toPubkey: squads.vault,
            lamports: 10 * LAMPORTS_PER_SOL,
          }),
        ],
      )
    })
    after(() => stopFork(fork))

    it('2g (frozen S7 build): the group grows to 24 chain records; the vault takes its ownership and roles', async () => {
      await setGroupRolesOnFork(fork.connection!, O, allRoles(hot.publicKey), hot.publicKey)
      await pollFork(readGroup, (g) => g.owner.equals(hot.publicKey))
      const { manager: s7 } = await loadS7(
        new Connection(fork.connection!.rpcEndpoint, 'confirmed'),
      )
      const have = new Set((await readGroup()).chainSelectors.map((c) => BigInt(c.toString())))
      const extra = Object.values(SELECTORS)
        .filter(
          (s) =>
            s.family === ChainFamily.EVM &&
            s.network_type === NetworkType.Testnet &&
            !s.deprecated &&
            !have.has(s.selector),
        )
        .map((s) => s.selector)
        .slice(0, 24 - have.size)
      for (const remoteChainSelector of extra)
        await s7.addPoolGroupChain!({
          poolProgramAddress: program,
          poolGroupAddress: O.toBase58(),
          remoteChainSelector,
          wallet: new AnchorWallet(hot),
        })
      const g = await pollFork(readGroup, (x) => x.chainSelectors.length === 24)
      assert.equal(g.chainSelectors.length, 24)
      await setGroupRolesOnFork(fork.connection!, O, allRoles(squads.vault), squads.vault)
      await pollFork(readGroup, (x) => x.owner.equals(squads.vault))
    })

    it('after the upgrade: the vault migrates, binds and cuts over in batches; the record table carries the 24-record writers inside vaultTransactionExecute', async () => {
      await upgradeForkTo2h(chain)
      // S9c review M2: the live hand-linked lane of a mint that never joined O (2g scenario b) stops
      // at the cutover (rule 6): pinned from the Devnet fixture, and the rule port checked against it.
      // The plan computes the cutover's list itself (S9d); the acknowledgement resolves the lane.
      const stoppedLanes = [
        {
          tokenAddress: '5aTnnxveKVjb67GcnCZP1s3A4nsAjjsB9hosDirnFfbf',
          remoteChainSelector: SEPOLIA,
        },
      ]
      assert.deepEqual(
        (await cutoverMembershipStops(chain, POOL_GROUPS_PROGRAM, O)).map(
          (l) => `${l.tokenAddress}:${l.remoteChainSelector}`,
        ),
        stoppedLanes.map((l) => `${l.tokenAddress}:${l.remoteChainSelector}`),
      )
      const vault = squads.vault.toBase58()
      const lookupTableAddresses: string[] = []
      const landed: string[] = []
      let runId: string | undefined
      const names: PoolGroupParityMigrationStepName[] = []
      let rounds = 0
      let tableInVaultTx = false
      // S9d review M4: the acknowledgement resolves the lane, the cutover still waits for its
      // drain; the attestation is passed once the plan waits for it
      let drained = false
      let waited = false
      let last
      for (let wave = 0; wave < 40; wave++) {
        fresh()
        last = await cct.generateUnsignedMigratePoolGroupToParity({
          poolProgramAddress: program,
          poolGroupAddresses: [O.toBase58()],
          payer: vault,
          getChain,
          actors: { 'pool-group-owner': vault, 'pool-group-role': vault },
          cutover: true,
          confirmIrreversible: true,
          acknowledge: { cutover: { [O.toBase58()]: { stoppedLanes } } },
          ...(drained && { confirmInFlightDrained: stoppedLanes }),
          landedStepIds: landed,
          ...(runId && { runId }),
          solana: {
            crankPayer: hot.publicKey.toBase58(),
            lookupTablePayer: hot.publicKey.toBase58(),
            budget: { executor: 'squads-v4', lookupTableAddresses },
          },
        })
        runId = last.runId
        if (
          !last.ready.length &&
          !drained &&
          /may still be in flight/.test(last.blockedBy?.reason ?? '')
        ) {
          assert.match(
            last.blockedBy!.reason,
            new RegExp(`inbound messages of ${stoppedLanes[0]!.tokenAddress} from ${SEPOLIA}`),
          )
          assert.ok(!names.includes('setPoolGroupParityCutover'), 'nothing cut over yet')
          drained = true
          waited = true
          continue
        }
        if (!last.ready.length) break
        const { batches, otherActorSteps } = toPoolGroupSquadsBatch({
          ready: last.ready.map((r) => ({ id: r.step.id, transactions: r.transactions })),
          vault,
          snapshots: Object.fromEntries(
            last.ready.flatMap((r) => (r.snapshot ? [[r.step.id, r.snapshot]] : [])),
          ),
        })
        // the hot key's steps (the table, the cranks), in their order, outside the vault
        for (const other of otherActorSteps) {
          assert.equal(other.address, hot.publicKey.toBase58())
          for (const id of other.stepIds) {
            const ready = last.ready.find((r) => r.step.id === id)!
            for (const tx of ready.transactions) {
              const tables: AddressLookupTableAccount[] = tx.lookupTables ?? []
              await squads.send(
                'hot',
                [hot],
                [...(tx.outerInstructions ?? []), ...tx.instructions],
                tables,
              )
            }
            if (ready.created?.recordLookupTable)
              lookupTableAddresses.push(ready.created.recordLookupTable)
          }
        }
        for (const b of batches) {
          for (const tx of b.transactions)
            if (tx.lookupTables.some((t) => lookupTableAddresses.includes(t.key.toBase58())))
              tableInVaultTx = true
          const index = await squads.proposeBatch(m1!, b.transactions)
          await squads.approve(index, m1!, m2!)
          await squads.executeBatch(m3!, index, b.transactions)
          rounds++
        }
        landed.push(...last.ready.map((r) => r.step.id))
        names.push(...last.ready.map((r) => r.step.name))
        // a table extended in this slot is not loadable before the next one
        await new Promise((resolve) => setTimeout(resolve, 1_000))
      }
      assert.equal(last?.blockedBy, undefined, last?.blockedBy?.reason ?? '')
      assert.ok(waited, 'the cutover waited for the rule-6 lane drain (M4)')
      console.log('squads migration', {
        rounds,
        steps: names.length,
        table: lookupTableAddresses,
        execute: squads.sizes.get('batchExecuteTransaction'),
        add: squads.sizes.get('batchAddTransaction'),
      })
      for (const n of [
        'createPoolGroupRecordTable',
        'migratePoolGroup',
        'migratePoolGroupRecords',
        'bindUniformTargets',
        'initPoolGroupLaneFtfBuckets',
        'resetPoolGroupLaneBuckets',
        'migratePoolGroupLanes',
        'setPoolGroupParityCutover',
      ] as const)
        assert.ok(names.includes(n), `${n} landed (${names.join(',')})`)
      assert.equal(lookupTableAddresses.length, 1, 'one record table, no duplicate')
      assert.ok(tableInVaultTx, 'a vault transaction loads the record table')
      const g = await pollFork(readGroup, (x) => x.parity.parityCutover)
      assert.equal(g.version, 3)
      assert.ok(g.parity.rateLimitDecimalsSet)
      fresh()
      const status = await cct.getPoolGroupParityStatus({
        poolProgramAddress: program,
        poolGroupAddresses: [O.toBase58()],
      })
      assert.ok(status.records.length >= 24 && status.records.every((r) => r.version === 2))
      assert.deepEqual(status.revisionZeroLanes, [])
    })
  },
)
