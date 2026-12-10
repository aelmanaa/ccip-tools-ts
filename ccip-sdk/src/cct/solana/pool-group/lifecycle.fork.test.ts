/**
 * Pool-group lifecycle and roles (S3a, S7) on a Surfpool fork of Solana Devnet, against the
 * pool-groups program of record (22P6h4…, 2g 61671e4) as deployed there. Every write lands on the
 * local fork.
 *
 * A fresh group goes through create (grants and chains), the squatting refusal, grant, revoke and
 * renounce, settings, a stale snapshot, the snapshot check, a transfer and accept after the delay,
 * cancel, the delay change and rollback, a two-step renounce, and a migration of a version-1 copy. The Devnet group
 * BDiS… (two linked lanes) is handed to a test key on the fork (its owner bytes rewritten), so the
 * lane guard runs on real lanes: a lower cap and an accept change their chain record.
 *
 * Run: `cd ccip-sdk && node --test src/cct/solana/pool-group/lifecycle.fork.test.ts` (needs
 * `surfpool`; `RPC_SOLANA_DEVNET` overrides the upstream).
 */

import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'

import { Wallet as AnchorWallet } from '@coral-xyz/anchor'
import {
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SYSVAR_CLOCK_PUBKEY,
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
  startFork,
  stopFork,
  surfnetRequest,
} from '../../../solana/__tests__/surfpool.ts'
import { SolanaChain } from '../../../solana/index.ts'
import { CCTParamsInvalidError, CCTStateChangedError } from '../../errors.ts'
import { SolanaTokenManager } from '../index.ts'
import { forkTo2h, has2hBinary } from './__tests__/fork-2h.ts'
import { poolGroupsCoder } from './accounts.ts'
import { inputOf } from './fixtures.test.helpers.ts'

const PROGRAM = '22P6h4QV5wswBX63KCncFGctC9dyVRMjykBBDdhwXjg7'
const LINKED_GROUP = 'BDiSFAren1qkqK5BjT3JpFNbbTbawoC6YxVghrAwDGbt'
const SEPOLIA = networkInfo('ethereum-testnet-sepolia').chainSelector
const FUJI = networkInfo('avalanche-testnet-fuji').chainSelector
const PORT = 18_941
/** `Group.owner`: after the discriminator, version, bump and group id. */
const GROUP_OWNER_OFFSET = 8 + 1 + 1 + 32
/** `Group.legacy_roles`: after the owner and proposed owner. */
const LEGACY_ROLES_OFFSET = GROUP_OWNER_OFFSET + 64
/** `GroupRoleTable` + `GroupAdminRules`: what version 2 appends after `chain_selectors`. */
const V2_TAIL = 12 * (1 + 4 * 32) + 64

/**
 * Waits until the fork's cluster time is strictly after the group's pending transfer schedule (OZ
 * `_hasSchedulePassed`), read back from the group.
 */
async function clockPast(
  connection: SolanaChain['connection'],
  cct: SolanaTokenManager,
  poolGroupAddress: string,
): Promise<void> {
  const { admin } = await cct.getPoolGroup({ poolProgramAddress: PROGRAM, poolGroupAddress })
  const at = admin.transferSchedule ?? 0n
  for (let i = 0; i < 60; i++) {
    const clock = await connection.getAccountInfo(SYSVAR_CLOCK_PUBKEY)
    if (clock && clock.data.readBigInt64LE(32) > at) return
    await new Promise((r) => setTimeout(r, 500))
  }
  throw new Error(`the fork clock did not pass ${at}`)
}

/**
 * A version-2 `Group`'s bytes as the version-1 (2f) layout: version 1, `legacy_roles` set (policy
 * admin, connection admin), the role table and admin rules zeroed; the account keeps its size.
 */
function toVersion1(data: Buffer, [policyAdmin, connectionAdmin]: PublicKey[]): Buffer {
  const out = Buffer.from(data)
  out[8] = 1
  policyAdmin!.toBuffer().copy(out, LEGACY_ROLES_OFFSET)
  connectionAdmin!.toBuffer().copy(out, LEGACY_ROLES_OFFSET + 32)
  // the body ends with chain_selectors: find its end from the decoded length of the version-2 tail
  const end = v2BodyEnd(data)
  out.fill(0, end, end + V2_TAIL)
  return out
}

/** The end of a version-2 group's body (where its role table starts). */
function v2BodyEnd(data: Buffer): number {
  const group = poolGroupsCoder.accounts.decode('group', data)
  const sections = poolGroupsCoder.types.encode('PolicySections', group.defaultPolicy)
  return 8 + 334 + sections.length + 64 + 4 + 8 * group.chainSelectors.length
}

describe(
  'pool-group lifecycle and roles (Devnet fork)',
  { skip: !isSurfpoolAvailable() || !has2hBinary(), timeout: 600_000 },
  () => {
    const fork: { surfpool?: SurfpoolInstance; connection?: SolanaChain['connection'] } = {}
    let cct: SolanaTokenManager
    const [owner, next, other, ops] = [
      Keypair.generate(),
      Keypair.generate(),
      Keypair.generate(),
      Keypair.generate(),
    ]
    const ref = { poolProgramAddress: PROGRAM }
    let poolGroupAddress: string

    before(async () => {
      const started = await startFork({ upstreamUrl: rpcEndpoint('RPC_SOLANA_DEVNET'), port: PORT })
      Object.assign(fork, started)
      const chain = new SolanaChain(started.connection, networkInfo('solana-devnet'), {
        apiClient: null,
      })
      cct = SolanaTokenManager.fromChain(chain)
      // S8a: the fork runs the 2h program, the fixture groups migrated (the shared 2h setup)
      await forkTo2h(chain)
      for (const key of [owner, next, other]) {
        const sig = await started.connection.requestAirdrop(key.publicKey, 10 * LAMPORTS_PER_SOL)
        await started.connection.confirmTransaction(sig)
      }
    })
    after(() => stopFork(fork))

    it('creates a group with role grants and two chains in one transaction', async () => {
      // chains need a CONFIG_ROLE or POLICY_ROLE holder: a new group's owner holds no role
      await assert.rejects(
        cct.generateUnsignedCreatePoolGroup({
          rateLimitDecimals: 9,
          ...ref,
          initialChains: [SEPOLIA],
          payer: owner.publicKey.toBase58(),
        }),
        (e: unknown) => e instanceof CCTParamsInvalidError && e.context.param === 'initialRoles',
      )
      const r = await cct.createPoolGroup({
        rateLimitDecimals: 9,
        ...ref,
        initialRoles: {
          CONFIG_ROLE: [owner.publicKey.toBase58()],
          FEE_ROLE: [ops.publicKey.toBase58()],
        },
        initialChains: [SEPOLIA, FUJI],
        wallet: new AnchorWallet(owner),
      })
      poolGroupAddress = r.poolGroupAddress
      assert.equal(r.transactions.length, 1)
      assert.deepEqual(r.affectedLanes, [])
      const g = await cct.getPoolGroup({ ...ref, poolGroupAddress })
      assert.equal(g.version, 3) // 2h creates version 3
      assert.equal(g.owner, owner.publicKey.toBase58())
      assert.deepEqual(g.roles.FEE_ROLE, [ops.publicKey.toBase58()])
      assert.deepEqual(g.roles.CONFIG_ROLE, [owner.publicKey.toBase58()])
      assert.deepEqual(g.roles.PAUSER_ROLE, [])
      assert.equal(g.legacyRoles, null)
      assert.deepEqual(g.admin, {
        delay: 0n,
        pendingDelay: null,
        transferSchedule: null,
        feeRecipient: null,
      })
      assert.deepEqual(g.remoteChainSelectors, [SEPOLIA, FUJI])
      assert.equal(g.maxBpsFee, 1_000)
      assert.equal(g.minCCVActivationDelay, 86_400n)
    })

    it('refuses an id someone else owns; completes only missing chains for its owner', async () => {
      const poolGroupId = (await cct.getPoolGroup({ ...ref, poolGroupAddress })).poolGroupId
      await assert.rejects(
        cct.createPoolGroup({
          rateLimitDecimals: 9,
          ...ref,
          poolGroupId,
          wallet: new AnchorWallet(other),
        }),
        (e: unknown) => e instanceof CCTParamsInvalidError && e.context.param === 'poolGroupId',
      )
      const unsigned = await cct.generateUnsignedCreatePoolGroup({
        rateLimitDecimals: 9,
        ...ref,
        poolGroupId,
        initialChains: [SEPOLIA, FUJI],
        initialRoles: { CONFIG_ROLE: [owner.publicKey.toBase58()] },
        payer: owner.publicKey.toBase58(),
      })
      assert.equal(unsigned.transactions.length, 0)
    })

    it('grant, revoke and renounce; a non-owner and a no-op are refused before simulation', async () => {
      const r = await cct.grantPoolGroupRole({
        ...ref,
        poolGroupAddress,
        role: 'PAUSER_ROLE',
        account: ops.publicKey.toBase58(),
        wallet: new AnchorWallet(owner),
      })
      assert.ok(r.snapshot)
      let g = await cct.getPoolGroup({ ...ref, poolGroupAddress })
      assert.deepEqual(g.roles.PAUSER_ROLE, [ops.publicKey.toBase58()])
      const refused = (param: string) => (e: unknown) =>
        e instanceof CCTParamsInvalidError && e.context.param === param
      await assert.rejects(
        cct.grantPoolGroupRole({
          ...ref,
          poolGroupAddress,
          role: 'PAUSER_ROLE',
          account: other.publicKey.toBase58(),
          wallet: new AnchorWallet(other),
        }),
        refused('authority'),
      )
      await assert.rejects(
        cct.generateUnsignedGrantPoolGroupRole({
          ...ref,
          poolGroupAddress,
          role: 'PAUSER_ROLE',
          account: ops.publicKey.toBase58(),
          payer: owner.publicKey.toBase58(),
        }),
        refused('account'),
      )
      // the holder renounces; then the owner revokes FEE_ROLE
      const fund = await fork.connection!.requestAirdrop(ops.publicKey, LAMPORTS_PER_SOL)
      await fork.connection!.confirmTransaction(fund)
      await cct.renouncePoolGroupRole({
        ...ref,
        poolGroupAddress,
        role: 'PAUSER_ROLE',
        wallet: new AnchorWallet(ops),
      })
      await cct.revokePoolGroupRole({
        ...ref,
        poolGroupAddress,
        role: 'FEE_ROLE',
        account: ops.publicKey.toBase58(),
        wallet: new AnchorWallet(owner),
      })
      g = await cct.getPoolGroup({ ...ref, poolGroupAddress })
      assert.deepEqual(g.roles.PAUSER_ROLE, [])
      assert.deepEqual(g.roles.FEE_ROLE, [])
      await assert.rejects(
        cct.generateUnsignedRenouncePoolGroupRole({
          ...ref,
          poolGroupAddress,
          role: 'PAUSER_ROLE',
          payer: ops.publicKey.toBase58(),
        }),
        refused('authority'),
      )
    })

    it('a stale snapshot is refused; the snapshot check reports what moved', async () => {
      const unsigned = await cct.generateUnsignedGrantPoolGroupRole({
        ...ref,
        poolGroupAddress,
        role: 'UNPAUSER_ROLE',
        account: ops.publicKey.toBase58(),
        payer: owner.publicKey.toBase58(),
      })
      const check = await cct.checkPoolGroupSnapshot({
        ...ref,
        poolGroupAddress,
        snapshot: unsigned.snapshot!,
        transaction: unsigned.transactions[0]!,
      })
      assert.equal(check.ok, true, JSON.stringify(check.changed))
      // someone changes the UNPAUSER_ROLE holders meanwhile
      await cct.grantPoolGroupRole({
        ...ref,
        poolGroupAddress,
        role: 'UNPAUSER_ROLE',
        account: other.publicKey.toBase58(),
        wallet: new AnchorWallet(owner),
      })
      const moved = await cct.checkPoolGroupSnapshot({
        ...ref,
        poolGroupAddress,
        snapshot: unsigned.snapshot!,
        transaction: unsigned.transactions[0]!,
      })
      assert.equal(moved.ok, false)
      assert.deepEqual(
        moved.changed.map((c) => c.path),
        ['group.roles.UNPAUSER_ROLE'],
      )
      await assert.rejects(
        cct.grantPoolGroupRole({
          ...ref,
          poolGroupAddress,
          role: 'UNPAUSER_ROLE',
          account: ops.publicKey.toBase58(),
          expectedSnapshot: unsigned.snapshot!,
          wallet: new AnchorWallet(owner),
        }),
        CCTStateChangedError,
      )
    })

    it('settings: lowers the cap and lengthens the notice; a higher cap is refused', async () => {
      await cct.setPoolGroupSettings({
        ...ref,
        poolGroupAddress,
        maxBpsFee: 500,
        minCCVActivationDelay: 172_800,
        wallet: new AnchorWallet(owner),
      })
      const g = await cct.getPoolGroup({ ...ref, poolGroupAddress })
      assert.equal(g.maxBpsFee, 500)
      assert.equal(g.minCCVActivationDelay, 172_800n)
      assert.equal(g.openMembership, false)
      await assert.rejects(
        cct.setPoolGroupSettings({
          ...ref,
          poolGroupAddress,
          maxBpsFee: 600,
          wallet: new AnchorWallet(owner),
        }),
        (e: unknown) => e instanceof CCTParamsInvalidError && e.context.param === 'maxBpsFee',
      )
    })

    it('transfer and accept after the delay: roles kept, follow-ups listed; only the proposed owner accepts', async () => {
      const scheduled = await cct.transferPoolGroupOwnership({
        ...ref,
        poolGroupAddress,
        proposedOwner: next.publicKey.toBase58(),
        wallet: new AnchorWallet(owner),
      })
      assert.equal(typeof scheduled.acceptAfter, 'bigint')
      await assert.rejects(
        cct.acceptPoolGroupOwnership({ ...ref, poolGroupAddress, wallet: new AnchorWallet(other) }),
        (e: unknown) => e instanceof CCTParamsInvalidError && e.context.param === 'authority',
      )
      await clockPast(fork.connection!, cct, poolGroupAddress)
      const r = await cct.acceptPoolGroupOwnership({
        ...ref,
        poolGroupAddress,
        wallet: new AnchorWallet(next),
      })
      assert.ok(
        r.followUps?.some(
          (f) =>
            f.operation === 'revokePoolGroupRole' &&
            f.inputs?.account === owner.publicKey.toBase58(),
        ),
      )
      const g = await cct.getPoolGroup({ ...ref, poolGroupAddress })
      assert.equal(g.owner, next.publicKey.toBase58())
      assert.equal(g.proposedOwner, null)
      assert.deepEqual(g.roles.CONFIG_ROLE, [owner.publicKey.toBase58()])
      assert.equal(g.admin.transferSchedule, null)
    })

    it('owner lifecycle: cancel, delay change and rollback, two-step renounce with a fee recipient', async () => {
      const wallet = new AnchorWallet(next)
      await assert.rejects(
        cct.cancelPoolGroupOwnershipTransfer({ ...ref, poolGroupAddress, wallet }),
        CCTParamsInvalidError,
      )
      await cct.transferPoolGroupOwnership({
        ...ref,
        poolGroupAddress,
        proposedOwner: other.publicKey.toBase58(),
        wallet,
      })
      await cct.cancelPoolGroupOwnershipTransfer({ ...ref, poolGroupAddress, wallet })
      let g = await cct.getPoolGroup({ ...ref, poolGroupAddress })
      assert.equal(g.proposedOwner, null)
      assert.equal(g.admin.transferSchedule, null)
      // an increase waits min(delay, 5 days): pending, then rolled back
      const change = await cct.changePoolGroupAdminDelay({
        ...ref,
        poolGroupAddress,
        delay: 3_600n,
        wallet,
      })
      g = await cct.getPoolGroup({ ...ref, poolGroupAddress })
      assert.equal(g.admin.delay, 0n)
      assert.equal(g.admin.pendingDelay?.delay, 3_600n)
      assert.ok(change.appliesAfter > 0n)
      await cct.rollbackPoolGroupAdminDelay({ ...ref, poolGroupAddress, wallet })
      g = await cct.getPoolGroup({ ...ref, poolGroupAddress })
      assert.equal(g.admin.pendingDelay, null)
      // renounce: scheduled, then refused without a fee recipient, then done
      await cct.transferPoolGroupOwnership({
        ...ref,
        poolGroupAddress,
        proposedOwner: null,
        wallet,
      })
      await clockPast(fork.connection!, cct, poolGroupAddress)
      await assert.rejects(
        cct.renouncePoolGroupOwnership({ ...ref, poolGroupAddress, wallet }),
        (e: unknown) =>
          e instanceof CCTParamsInvalidError && /GroupFeeRecipientRequired/.test(String(e)),
      )
      // only FEE_COLLECTOR_ROLE sets the recipient (N1): the owner is refused until it grants itself the role
      await assert.rejects(
        cct.setPoolGroupFeeRecipient({
          ...ref,
          poolGroupAddress,
          feeRecipient: next.publicKey.toBase58(),
          wallet,
        }),
        (e: unknown) => e instanceof CCTParamsInvalidError && e.context.param === 'authority',
      )
      await cct.grantPoolGroupRole({
        ...ref,
        poolGroupAddress,
        role: 'FEE_COLLECTOR_ROLE',
        account: next.publicKey.toBase58(),
        wallet,
      })
      await cct.setPoolGroupFeeRecipient({
        ...ref,
        poolGroupAddress,
        feeRecipient: next.publicKey.toBase58(),
        wallet,
      })
      await cct.renouncePoolGroupOwnership({ ...ref, poolGroupAddress, wallet })
      g = await cct.getPoolGroup({ ...ref, poolGroupAddress })
      assert.equal(g.owner, PublicKey.default.toBase58())
      assert.deepEqual(g.roles.CONFIG_ROLE, [owner.publicKey.toBase58()])
      await assert.rejects(
        cct.generateUnsignedGrantPoolGroupRole({
          ...ref,
          poolGroupAddress,
          role: 'PAUSER_ROLE',
          account: ops.publicKey.toBase58(),
          payer: next.publicKey.toBase58(),
        }),
        (e: unknown) => e instanceof CCTParamsInvalidError && e.context.param === 'authority',
      )
    })

    it('migrates a version-1 group: the 2f keys mapped, the runbook in followUps', async () => {
      const connection = fork.connection!
      const created = await cct.createPoolGroup({
        rateLimitDecimals: 9,
        ...ref,
        wallet: new AnchorWallet(owner),
      })
      const address = new PublicKey(created.poolGroupAddress)
      const info = (await connection.getAccountInfo(address))!
      const policyAdmin = Keypair.generate().publicKey
      const connectionAdmin = Keypair.generate().publicKey
      const v1 = toVersion1(Buffer.from(info.data), [policyAdmin, connectionAdmin])
      await surfnetRequest(connection, 'surfnet_setAccount', [
        created.poolGroupAddress,
        {
          data: v1.toString('hex'),
          lamports: info.lamports,
          owner: info.owner.toBase58(),
          executable: false,
        },
      ])
      const before = await cct.getPoolGroup({ ...ref, poolGroupAddress: created.poolGroupAddress })
      assert.equal(before.version, 1)
      assert.equal(before.legacyRoles?.policyAdmin, policyAdmin.toBase58())
      assert.deepEqual(before.roles.CONFIG_ROLE, [])
      // a version-1 group holds no role: role-gated writes name migratePoolGroup
      await assert.rejects(
        cct.generateUnsignedGrantPoolGroupRole({
          ...ref,
          poolGroupAddress: created.poolGroupAddress,
          role: 'PAUSER_ROLE',
          account: ops.publicKey.toBase58(),
          payer: owner.publicKey.toBase58(),
        }),
        (e: unknown) => e instanceof CCTParamsInvalidError && /migratePoolGroup/.test(String(e)),
      )
      const r = await cct.migratePoolGroup({
        ...ref,
        poolGroupAddress: created.poolGroupAddress,
        wallet: new AnchorWallet(other),
      })
      const g = await cct.getPoolGroup({ ...ref, poolGroupAddress: created.poolGroupAddress })
      assert.equal(g.version, 3) // 2h migrates v1 to v3
      assert.equal(g.legacyRoles, null)
      assert.deepEqual(g.roles, r.migratedRoles)
      assert.deepEqual(g.roles.CONFIG_ROLE, [owner.publicKey.toBase58()])
      assert.deepEqual(g.roles.TOKEN_MANAGER_ROLE, [policyAdmin.toBase58()])
      assert.deepEqual(g.roles.PAUSER_ROLE, [policyAdmin.toBase58(), connectionAdmin.toBase58()])
      assert.deepEqual(
        r.followUps?.map((f) => f.operation),
        [
          'grantPoolGroupRole',
          'setPoolGroupFeeRecipient',
          'revokePoolGroupRole',
          'revokePoolGroupRole',
          'revokePoolGroupRole',
          // S8d: then the 2h steps (a group with no chain has no lane migration)
          'migratePoolGroupRecords',
          'bindPoolGroupRateLimitDecimals',
        ],
      )
      await assert.rejects(
        cct.generateUnsignedMigratePoolGroup({
          ...ref,
          poolGroupAddress: created.poolGroupAddress,
          payer: other.publicKey.toBase58(),
        }),
        (e: unknown) =>
          e instanceof CCTParamsInvalidError && /GroupAlreadyMigrated/.test(String(e)),
      )
    })

    it('the post-migration runbook: migrate, grant FEE_COLLECTOR_ROLE, set the recipient', async () => {
      const connection = fork.connection!
      const created = await cct.createPoolGroup({
        rateLimitDecimals: 9,
        ...ref,
        wallet: new AnchorWallet(owner),
      })
      const info = (await connection.getAccountInfo(new PublicKey(created.poolGroupAddress)))!
      const policyAdmin = Keypair.generate().publicKey
      await surfnetRequest(connection, 'surfnet_setAccount', [
        created.poolGroupAddress,
        {
          data: toVersion1(Buffer.from(info.data), [policyAdmin, PublicKey.default]).toString(
            'hex',
          ),
          lamports: info.lamports,
          owner: info.owner.toBase58(),
          executable: false,
        },
      ])
      const r = await cct.runPoolGroupMigrationRunbook({
        ...ref,
        poolGroupAddress: created.poolGroupAddress,
        wallet: new AnchorWallet(owner),
      })
      assert.deepEqual(r.ran, [
        'migratePoolGroup',
        'grantPoolGroupRole',
        'setPoolGroupFeeRecipient',
      ])
      // only the optional D1 revokes remain (the policy admin's TOKEN_MANAGER_ROLE and PAUSER_ROLE)
      assert.deepEqual(
        r.followUps.map((f) => [f.operation, inputOf(f, 'role')]),
        [
          ['revokePoolGroupRole', 'TOKEN_MANAGER_ROLE'],
          ['revokePoolGroupRole', 'PAUSER_ROLE'],
        ],
      )
      const g = await cct.getPoolGroup({ ...ref, poolGroupAddress: created.poolGroupAddress })
      assert.deepEqual(g.roles.FEE_COLLECTOR_ROLE, [owner.publicKey.toBase58()])
      assert.equal(g.admin.feeRecipient, owner.publicKey.toBase58())
      // the collector moves the recipient to a treasury; a rerun keeps it (review S7 M3)
      const treasury = Keypair.generate().publicKey.toBase58()
      await cct.setPoolGroupFeeRecipient({
        ...ref,
        poolGroupAddress: created.poolGroupAddress,
        feeRecipient: treasury,
        wallet: new AnchorWallet(owner),
      })
      const again = await cct.runPoolGroupMigrationRunbook({
        ...ref,
        poolGroupAddress: created.poolGroupAddress,
        wallet: new AnchorWallet(owner),
      })
      assert.deepEqual(again.ran, [])
      const after = await cct.getPoolGroup({ ...ref, poolGroupAddress: created.poolGroupAddress })
      assert.equal(after.admin.feeRecipient, treasury)
    })

    it('live P2 O-S1: a proposal made stale by moved state is reported by the snapshot check, not thrown', async () => {
      const wallet = new AnchorWallet(owner)
      const created = await cct.createPoolGroup({
        rateLimitDecimals: 9,
        ...ref,
        initialRoles: { FEE_COLLECTOR_ROLE: [owner.publicKey.toBase58()] },
        wallet,
      })
      const at = { ...ref, poolGroupAddress: created.poolGroupAddress }
      const recipient = Keypair.generate().publicKey.toBase58()
      const unsigned = await cct.generateUnsignedSetPoolGroupFeeRecipient({
        ...at,
        feeRecipient: recipient,
        payer: owner.publicKey.toBase58(),
      })
      // the same write lands meanwhile: the proposal now changes nothing
      await cct.setPoolGroupFeeRecipient({ ...at, feeRecipient: recipient, wallet })
      const check = await cct.checkPoolGroupSnapshot({
        ...at,
        snapshot: unsigned.snapshot!,
        transaction: unsigned.transactions[0]!,
      })
      assert.equal(check.ok, false)
      const paths = check.changed.map((c) => c.path)
      assert.ok(paths.includes('group.admin.feeRecipient'), JSON.stringify(paths))
      assert.ok(paths.includes('refused.feeRecipient'), JSON.stringify(paths))
    })

    it('a group with linked lanes: a lower cap judges their lanes; an accept changes none', async () => {
      const connection = fork.connection!
      const address = new PublicKey(LINKED_GROUP)
      const info = await connection.getAccountInfo(address)
      assert.ok(info, 'the Devnet group exists')
      const data = Buffer.from(info.data)
      owner.publicKey.toBuffer().copy(data, GROUP_OWNER_OFFSET)
      await surfnetRequest(connection, 'surfnet_setAccount', [
        LINKED_GROUP,
        {
          data: data.toString('hex'),
          lamports: info.lamports,
          owner: info.owner.toBase58(),
          executable: false,
        },
      ])
      const before = await cct.getPoolGroup({ ...ref, poolGroupAddress: LINKED_GROUP })
      assert.equal(before.owner, owner.publicKey.toBase58())
      const lanes = await cct.getPoolGroupLanes({ ...ref, poolGroupAddress: LINKED_GROUP })
      assert.ok(lanes.length >= 1)

      const lower = await cct.generateUnsignedSetPoolGroupSettings({
        ...ref,
        poolGroupAddress: LINKED_GROUP,
        maxBpsFee: before.maxBpsFee - 1,
        payer: owner.publicKey.toBase58(),
      })
      assert.deepEqual(
        lower.affectedLanes.map((l) => l.tokenAddress).sort(),
        lanes.map((l) => l.tokenAddress).sort(),
      )
      assert.deepEqual(lower.goingLive, [])

      await cct.transferPoolGroupOwnership({
        ...ref,
        poolGroupAddress: LINKED_GROUP,
        proposedOwner: next.publicKey.toBase58(),
        wallet: new AnchorWallet(owner),
      })
      await clockPast(fork.connection!, cct, LINKED_GROUP)
      const accepted = await cct.acceptPoolGroupOwnership({
        ...ref,
        poolGroupAddress: LINKED_GROUP,
        wallet: new AnchorWallet(next),
      })
      // 2g D6: accepting only swaps the owner, so no lane changes
      assert.deepEqual(accepted.affectedLanes, [])
      assert.deepEqual(accepted.goingLive, [])
      const after = await cct.getPoolGroup({ ...ref, poolGroupAddress: LINKED_GROUP })
      assert.equal(after.owner, next.publicKey.toBase58())
      assert.equal(after.securityGeneration, before.securityGeneration)
      assert.deepEqual(after.roles, before.roles)
      // the lanes still work: no named SECURITY policy, nothing pending was cancelled
      const check = await cct.checkMultiTokenPoolLane({
        tokenAddress: lanes[0]!.tokenAddress,
        remoteChainSelector: lanes[0]!.remoteChainSelector,
        poolAddress: PROGRAM,
      })
      assert.deepEqual(
        check.findings.filter((f) => f.check === 'CCVS_NOT_SYNCED').map((f) => f.reason),
        [],
      )
    })

    it('resume: a partial landing is completed with the same id; missing grants are written', async () => {
      const chains = Array.from({ length: 20 }, (_, i) => BigInt(1_000 + i))
      const unsigned = await cct.generateUnsignedCreatePoolGroup({
        rateLimitDecimals: 9,
        ...ref,
        initialChains: chains,
        initialRoles: { CONFIG_ROLE: [owner.publicKey.toBase58()] },
        payer: owner.publicKey.toBase58(),
      })
      // the chains past the first transaction need the group: a resume follow-up, same id
      assert.equal(unsigned.transactions.length, 1)
      assert.equal(unsigned.resumed, false)
      const resume = unsigned.followUps?.find((f) => f.operation === 'createPoolGroup')
      assert.equal(resume?.inputs?.poolGroupId, unsigned.poolGroupId)
      // only the first transaction lands (as after an expired second send)
      const connection = fork.connection!
      const first = unsigned.transactions[0]!
      const { blockhash } = await connection.getLatestBlockhash()
      const tx = new VersionedTransaction(
        new TransactionMessage({
          payerKey: owner.publicKey,
          recentBlockhash: blockhash,
          instructions: first.instructions,
        }).compileToV0Message(),
      )
      tx.sign([owner])
      await connection.confirmTransaction(await connection.sendTransaction(tx))
      const landed = await cct.getPoolGroup({ ...ref, poolGroupAddress: unsigned.poolGroupAddress })
      const resumed = await cct.createPoolGroup({
        rateLimitDecimals: 9,
        ...ref,
        poolGroupId: unsigned.poolGroupId,
        initialChains: chains,
        initialRoles: {
          CONFIG_ROLE: [owner.publicKey.toBase58()],
          PAUSER_ROLE: [ops.publicKey.toBase58()],
        },
        wallet: new AnchorWallet(owner),
      })
      assert.equal(resumed.resumed, true)
      assert.equal(resumed.poolGroupId, unsigned.poolGroupId)
      const g = await cct.getPoolGroup({ ...ref, poolGroupAddress: unsigned.poolGroupAddress })
      assert.deepEqual(
        [...g.remoteChainSelectors].sort((a, b) => Number(a - b)),
        chains,
      )
      assert.ok(landed.remoteChainSelectors.length < chains.length)
      assert.deepEqual(g.roles.PAUSER_ROLE, [ops.publicKey.toBase58()])
      // N3: a lowered notice is scheduled once; a rerun with the same value builds nothing
      const lower = await cct.createPoolGroup({
        rateLimitDecimals: 9,
        ...ref,
        poolGroupId: unsigned.poolGroupId,
        minCCVActivationDelay: 3_600,
        wallet: new AnchorWallet(owner),
      })
      assert.equal(lower.transactions.length, 1)
      const again = await cct.generateUnsignedCreatePoolGroup({
        rateLimitDecimals: 9,
        ...ref,
        poolGroupId: unsigned.poolGroupId,
        minCCVActivationDelay: 3_600,
        payer: owner.publicKey.toBase58(),
      })
      assert.equal(again.transactions.length, 0)
      // a higher cap on resume is refused, naming the fix
      await assert.rejects(
        cct.generateUnsignedCreatePoolGroup({
          rateLimitDecimals: 9,
          ...ref,
          poolGroupId: unsigned.poolGroupId,
          maxBpsFee: 2_000,
          payer: owner.publicKey.toBase58(),
        }),
        (e: unknown) => e instanceof CCTParamsInvalidError && e.context.param === 'maxBpsFee',
      )
    })

    it('signed: a create with more chains than one transaction holds adds them all', async () => {
      const chains = Array.from({ length: 24 }, (_, i) => BigInt(2_000 + i))
      const r = await cct.createPoolGroup({
        rateLimitDecimals: 9,
        ...ref,
        initialChains: chains,
        initialRoles: { POLICY_ROLE: [other.publicKey.toBase58()] },
        wallet: new AnchorWallet(other),
      })
      assert.ok(r.transactions.length > 1)
      assert.equal(r.followUps, undefined)
      const g = await cct.getPoolGroup({ ...ref, poolGroupAddress: r.poolGroupAddress })
      assert.deepEqual(
        [...g.remoteChainSelectors].sort((a, b) => Number(a - b)),
        chains,
      )
    })

    it('the snapshot check refuses a proposal of another pool group', async () => {
      const fresh = await cct.createPoolGroup({
        rateLimitDecimals: 9,
        ...ref,
        wallet: new AnchorWallet(next),
      })
      const unsigned = await cct.generateUnsignedGrantPoolGroupRole({
        ...ref,
        poolGroupAddress: fresh.poolGroupAddress,
        role: 'PAUSER_ROLE',
        account: ops.publicKey.toBase58(),
        payer: next.publicKey.toBase58(),
      })
      const other = await cct.createPoolGroup({
        rateLimitDecimals: 9,
        ...ref,
        wallet: new AnchorWallet(next),
      })
      await assert.rejects(
        cct.checkPoolGroupSnapshot({
          ...ref,
          poolGroupAddress: other.poolGroupAddress,
          snapshot: unsigned.snapshot!,
          transaction: unsigned.transactions[0]!,
        }),
        (e: unknown) => e instanceof CCTParamsInvalidError && e.context.param === 'transactions',
      )
    })

    it('accept keeps a pending CCV set lanes synced (D6): no finding, no sync follow-up', async (t) => {
      const connection = fork.connection!
      const lanes = await cct.getPoolGroupLanes({ ...ref, poolGroupAddress: LINKED_GROUP })
      const synced = lanes.filter((l) => l.typeSource?.security.kind === 'default')
      if (!synced.length) return t.skip('no lane of the Devnet group takes SECURITY from the group')
      const group = await cct.getPoolGroup({ ...ref, poolGroupAddress: LINKED_GROUP })
      // the current owner (`next`, from the test above) grants itself SECURITY_ROLE and schedules
      const current = Keypair.fromSecretKey(next.secretKey)
      assert.equal(group.owner, current.publicKey.toBase58())
      if (!group.roles.SECURITY_ROLE.includes(current.publicKey.toBase58()))
        await cct.grantPoolGroupRole({
          ...ref,
          poolGroupAddress: LINKED_GROUP,
          role: 'SECURITY_ROLE',
          account: current.publicKey.toBase58(),
          wallet: new AnchorWallet(current),
        })
      const selector = synced[0]!.remoteChainSelector
      const sameChain = synced.filter((l) => l.remoteChainSelector === selector)
      // a pending set copied to the lanes (the CCV schedule, then the sync); the guard reads Sepolia
      const sepolia = await EVMChain.fromUrl(await reachableRpcEndpoint('RPC_SEPOLIA'))
      const getChain: ChainGetter = async (s) => {
        if (s === SEPOLIA) return sepolia
        throw new CCTParamsInvalidError('test', 'getChain', `no RPC for ${s}`)
      }
      await cct.schedulePoolGroupCCVs({
        ...ref,
        poolGroupAddress: LINKED_GROUP,
        remoteChainSelector: selector,
        outbound: ['default', Keypair.generate().publicKey.toBase58()],
        inbound: ['default'],
        getChain,
        confirmCCVChanges: sameChain.map((l) => ({
          tokenAddress: l.tokenAddress,
          remoteChainSelector: selector,
        })),
        wallet: new AnchorWallet(current),
      })
      await cct.syncPoolGroupCCVs({
        ...ref,
        poolGroupAddress: LINKED_GROUP,
        remoteChainSelector: selector,
        getChain,
        wallet: new AnchorWallet(current),
      })
      const successor = Keypair.generate()
      const sig = await connection.requestAirdrop(successor.publicKey, LAMPORTS_PER_SOL)
      await connection.confirmTransaction(sig)
      await cct.transferPoolGroupOwnership({
        ...ref,
        poolGroupAddress: LINKED_GROUP,
        proposedOwner: successor.publicKey.toBase58(),
        wallet: new AnchorWallet(current),
      })
      await clockPast(connection, cct, LINKED_GROUP)
      const accepted = await cct.acceptPoolGroupOwnership({
        ...ref,
        poolGroupAddress: LINKED_GROUP,
        wallet: new AnchorWallet(successor),
      })
      assert.deepEqual(
        accepted.findings.filter((f) => f.check === 'CCVS_NOT_SYNCED'),
        [],
      )
      assert.equal(
        accepted.followUps?.some((f) => f.operation === 'syncPoolGroupCCVs') ?? false,
        false,
      )
      const record = await cct.getPoolGroupChain({
        ...ref,
        poolGroupAddress: LINKED_GROUP,
        remoteChainSelector: selector,
      })
      assert.ok(record.policy.security.pending, 'the pending CCV set survives the accept')
    })
  },
)
