/**
 * Pool-group chain records, the default, named policies and lane assignments (S3b) on a Surfpool
 * fork of Solana Devnet, against the pool-groups program of record (22P6h4…, fork 61671e4, stage 2g) as
 * deployed there. Every write lands on the local fork.
 *
 * A fresh group goes through chain records, default and chain-record sections (merge, detach,
 * re-attach, the fee cap), and a named policy's whole lifecycle. The Devnet group BDiS… (linked
 * lanes) is handed to a test key on the fork (its owner and role table rewritten via
 * `surfnet_setAccount`), so the lane guard runs on real lanes: a CONNECTION drop with and without
 * `confirmDropped` (sealed and re-checked), a RATE_LIMIT clamp, a bucket reset and an assignment.
 *
 * Run: `cd ccip-sdk && node --test src/cct/solana/pool-group/chains-policies.fork.test.ts` (needs
 * `surfpool`; `RPC_SOLANA_DEVNET` overrides the upstream).
 */

import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'

import { BN, Wallet as AnchorWallet } from '@coral-xyz/anchor'
import { Keypair, LAMPORTS_PER_SOL, PublicKey } from '@solana/web3.js'

import '../../../index.ts'
import { reachableRpcEndpoint, rpcEndpoint } from '../../../../../scripts/test-endpoints.ts'
import type { ChainGetter, LaneRecordType } from '../../../chain.ts'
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
import { deriveTokenPoolChainConfigV2Pda } from '../../../solana/token-pool.ts'
import { jsonStringify } from '../../../utils.ts'
import { CCTParamsInvalidError } from '../../errors.ts'
import { SolanaTokenManager } from '../index.ts'
import { forkTo2h, has2hBinary } from './__tests__/fork-2h.ts'
import { poolGroupsCoder } from './accounts.ts'
import { allRoles, setGroupRolesOnFork } from './roles.test.helpers.ts'
import type { PoolGroupSectionUpdate } from './write-types.ts'

const PROGRAM = '22P6h4QV5wswBX63KCncFGctC9dyVRMjykBBDdhwXjg7'
const LINKED_GROUP = 'BDiSFAren1qkqK5BjT3JpFNbbTbawoC6YxVghrAwDGbt'
const SEPOLIA = networkInfo('ethereum-testnet-sepolia').chainSelector
const FUJI = networkInfo('avalanche-testnet-fuji').chainSelector
const THIRD = networkInfo('ethereum-testnet-sepolia-arbitrum-1').chainSelector
const PORT = 18_951
/** `Group.owner`: after the discriminator, version, bump and group id. */
const GROUP_OWNER_OFFSET = 8 + 1 + 1 + 32

const isParam = (param: string) => (e: unknown) =>
  e instanceof CCTParamsInvalidError && e.context.param === param

describe(
  'pool-group chain records and policies (Devnet fork)',
  { skip: !isSurfpoolAvailable() || !has2hBinary(), timeout: 900_000 },
  () => {
    const fork: { surfpool?: SurfpoolInstance; connection?: SolanaChain['connection'] } = {}
    let cct: SolanaTokenManager
    const [owner, other] = [Keypair.generate(), Keypair.generate()]
    const wallet = () => new AnchorWallet(owner)
    const ref = { poolProgramAddress: PROGRAM }
    let poolGroupAddress: string
    // the remote side of the BDiS lanes (Sepolia, read-only): the lane check reads it (A23)
    let getChain: ChainGetter

    /** Rewrites 32 bytes of an account on the fork. */
    async function rewrite(address: string, offset: number, key: PublicKey) {
      const connection = fork.connection!
      const info = await connection.getAccountInfo(new PublicKey(address))
      assert.ok(info, `${address} exists`)
      const data = Buffer.from(info.data)
      key.toBuffer().copy(data, offset)
      await surfnetRequest(connection, 'surfnet_setAccount', [
        address,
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
      // S8a: the fork runs the 2h program, the fixture groups migrated (the shared 2h setup)
      await forkTo2h(chain)
      const sepolia = await EVMChain.fromUrl(await reachableRpcEndpoint('RPC_SEPOLIA'))
      getChain = async (selector) => {
        if (selector === SEPOLIA) return sepolia
        throw new CCTParamsInvalidError('test', 'getChain', `no RPC for ${selector}`)
      }
      for (const key of [owner, other]) {
        const sig = await started.connection.requestAirdrop(key.publicKey, 10 * LAMPORTS_PER_SOL)
        await started.connection.confirmTransaction(sig)
      }
      // a new 2g group has no role holder, not even its owner: create it bare, give the test key
      // every role on the fork, then add the chains as CONFIG
      const r = await cct.createPoolGroup({ rateLimitDecimals: 9, ...ref, wallet: wallet() })
      poolGroupAddress = r.poolGroupAddress
      await setGroupRolesOnFork(
        started.connection,
        new PublicKey(poolGroupAddress),
        allRoles(owner.publicKey),
      )
      for (const remoteChainSelector of [SEPOLIA, FUJI])
        await cct.addPoolGroupChain({
          ...ref,
          poolGroupAddress,
          remoteChainSelector,
          wallet: wallet(),
        })
    })
    after(() => stopFork(fork))

    it('adds and removes a chain record; a duplicate and a non-manager are refused', async () => {
      const g = { ...ref, poolGroupAddress }
      await assert.rejects(
        cct.addPoolGroupChain({ ...g, remoteChainSelector: SEPOLIA, wallet: wallet() }),
        isParam('remoteChainSelector'),
      )
      await assert.rejects(
        cct.addPoolGroupChain({
          ...g,
          remoteChainSelector: THIRD,
          wallet: new AnchorWallet(other),
        }),
        isParam('authority'),
      )
      const added = await cct.addPoolGroupChain({
        ...g,
        remoteChainSelector: THIRD,
        wallet: wallet(),
      })
      assert.deepEqual(added.affectedLanes, [])
      assert.ok((await cct.getPoolGroup(g)).remoteChainSelectors.includes(THIRD))
      await cct.removePoolGroupChain({ ...g, remoteChainSelector: THIRD, wallet: wallet() })
      assert.ok(!(await cct.getPoolGroup(g)).remoteChainSelectors.includes(THIRD))
    })

    it('the default: merged Fee and DestOverhead writes reach every chain record that follows them', async () => {
      const g = { ...ref, poolGroupAddress }
      // 2h: the fee and the destination overhead are separate types (two sections)
      await cct.setPoolGroupDefault({
        ...g,
        section: { recordType: 'destOverhead', destGasOverhead: 90_000, destBytesOverhead: 64 },
        wallet: wallet(),
      })
      await cct.setPoolGroupDefault({
        ...g,
        section: { recordType: 'fee', isEnabled: true, finalityTransferFeeBps: 10 },
        wallet: wallet(),
      })
      // merged: the next write keeps the earlier fields
      await cct.setPoolGroupDefault({
        ...g,
        section: { recordType: 'fee', fastFinalityTransferFeeBps: 15 },
        wallet: wallet(),
      })
      const chainRecord = await cct.getPoolGroupChain({ ...g, remoteChainSelector: SEPOLIA })
      const fee = chainRecord.policy.fee.tokenTransferFeeConfig
      assert.equal(fee.finalityTransferFeeBps, 10)
      assert.equal(fee.fastFinalityTransferFeeBps, 15)
      assert.equal(fee.destBytesOverhead, 64)
      // the cap is 1,000 bps
      await assert.rejects(
        cct.generateUnsignedSetPoolGroupDefault({
          ...g,
          section: { recordType: 'fee', finalityTransferFeeBps: 1_001 },
          payer: owner.publicKey.toBase58(),
        }),
        isParam('section'),
      )
      // a default has no RemotePool or Connection (NoDefaultForPolicyType), refused before any RPC
      await assert.rejects(
        cct.generateUnsignedSetPoolGroupDefault({
          ...g,
          section: { recordType: 'remotePool', remotePools: [] },
          payer: owner.publicKey.toBase58(),
        }),
        isParam('section.recordType'),
      )
    })

    it('a chain record: detaching is explicit; re-attaching copies the default', async () => {
      const g = { ...ref, poolGroupAddress, remoteChainSelector: FUJI }
      const outbound = { enabled: true, capacity: 1_000n, rate: 10n }
      const section = { recordType: 'rateLimit', rateLimit: { outbound } } as const
      await assert.rejects(
        cct.setPoolGroupChainPolicy({ ...g, section, wallet: wallet() }),
        isParam('detachFromPoolGroupDefault'),
      )
      await cct.setPoolGroupChainPolicy({
        ...g,
        section,
        detachFromPoolGroupDefault: true,
        wallet: wallet(),
      })
      let record = await cct.getPoolGroupChain(g)
      assert.ok(!record.inheritsDefault.includes('rateLimit'))
      assert.deepEqual(record.policy.rateLimit.outbound, outbound)
      // the snapshot check of a section write holds while nothing moved
      const unsigned = await cct.generateUnsignedSetPoolGroupChainPolicy({
        ...g,
        section: { recordType: 'rateLimit', rateLimit: { inbound: outbound } },
        payer: owner.publicKey.toBase58(),
      })
      const check = await cct.checkPoolGroupSnapshot({
        ...ref,
        poolGroupAddress,
        snapshot: unsigned.snapshot!,
        transaction: unsigned.transactions[0]!,
      })
      assert.equal(check.ok, true, JSON.stringify(check.changed))
      await cct.inheritPoolGroupDefault({ ...g, recordType: 'rateLimit', wallet: wallet() })
      record = await cct.getPoolGroupChain(g)
      assert.ok(record.inherits.rateLimit)
      await assert.rejects(
        cct.inheritPoolGroupDefault({ ...g, recordType: 'security', wallet: wallet() }),
        isParam('recordType'),
      )
      // a bucket write (G17): a record write detaches, so it is explicit; it lands and keeps the
      // other buckets
      const ftf = { enabled: true, capacity: 500n, rate: 5n }
      await assert.rejects(
        cct.setPoolGroupPolicyRateLimitBucket({
          ...g,
          direction: 'inbound',
          fastFinality: true,
          config: ftf,
          wallet: wallet(),
        }),
        isParam('detachFromDefault'),
      )
      await cct.setPoolGroupPolicyRateLimitBucket({
        ...g,
        direction: 'inbound',
        fastFinality: true,
        config: ftf,
        detachFromDefault: true,
        wallet: wallet(),
      })
      record = await cct.getPoolGroupChain(g)
      assert.ok(!record.inherits.rateLimit)
      assert.deepEqual(record.policy.rateLimit.fastFinalityInbound, ftf)
      // re-follow the whole fee config: Fee and DestOverhead in one transaction
      await cct.setPoolGroupChainPolicy({
        ...g,
        section: { recordType: 'fee', finalityTransferFeeBps: 1 },
        detachFromPoolGroupDefault: true,
        wallet: wallet(),
      })
      await cct.inheritPoolGroupDefault({ ...g, recordType: 'fee', wallet: wallet() })
      record = await cct.getPoolGroupChain(g)
      assert.ok(record.inherits.fee && record.inherits.destOverhead)
    })

    it('a named policy: create, record, default, edit (detach explicit), close', async () => {
      const g = { ...ref, poolGroupAddress }
      const created = await cct.createPoolGroupPolicy({
        ...g,
        recordTypes: ['fee', 'destOverhead'],
        wallet: wallet(),
      })
      const { policyId } = created
      assert.equal(policyId, 0)
      await cct.initPoolGroupPolicyChainRecord({
        ...g,
        policyId,
        remoteChainSelector: SEPOLIA,
        wallet: wallet(),
      })
      await cct.setPoolGroupPolicyDefault({
        ...g,
        policyId,
        section: { recordType: 'destOverhead', destGasOverhead: 90_000, destBytesOverhead: 64 },
        wallet: wallet(),
      })
      await cct.setPoolGroupPolicyDefault({
        ...g,
        policyId,
        section: { recordType: 'fee', isEnabled: true, finalityTransferFeeBps: 25 },
        wallet: wallet(),
      })
      const section = { recordType: 'fee', finalityTransferFeeBps: 30 } as const
      await assert.rejects(
        cct.editPoolGroupPolicyChainRecord({
          ...g,
          policyId,
          remoteChainSelector: SEPOLIA,
          section,
          wallet: wallet(),
        }),
        isParam('detachFromPolicyDefault'),
      )
      await cct.editPoolGroupPolicyChainRecord({
        ...g,
        policyId,
        remoteChainSelector: SEPOLIA,
        section,
        detachFromPolicyDefault: true,
        wallet: wallet(),
      })
      const record = await cct.getPoolGroupPolicyChainRecord({
        ...g,
        policyId,
        remoteChainSelector: SEPOLIA,
      })
      assert.equal(record.sections.fee.tokenTransferFeeConfig.finalityTransferFeeBps, 30)
      assert.equal(record.sections.fee.tokenTransferFeeConfig.destBytesOverhead, 64)
      // a type the policy does not carry is refused before simulation
      await assert.rejects(
        cct.generateUnsignedSetPoolGroupPolicyDefault({
          ...g,
          policyId,
          section: { recordType: 'rateLimit', rateLimit: { outbound: { enabled: false } } },
          payer: owner.publicKey.toBase58(),
        }),
        isParam('section.recordType'),
      )
      await assert.rejects(
        cct.closePoolGroupPolicy({ ...g, policyId, wallet: wallet() }),
        isParam('policyId'),
      )
      await cct.closePoolGroupPolicyChainRecord({
        ...g,
        policyId,
        remoteChainSelector: SEPOLIA,
        wallet: wallet(),
      })
      await cct.closePoolGroupPolicy({ ...g, policyId, wallet: wallet() })
      // the id is never reused
      const next = await cct.generateUnsignedCreatePoolGroupPolicy({
        ...g,
        recordTypes: ['rateLimit'],
        rateLimitDecimals: 9,
        payer: owner.publicKey.toBase58(),
      })
      assert.equal(next.policyId, 1)
    })

    describe('a group with linked lanes (BDiS, handed to a test key)', () => {
      const g = { ...ref, poolGroupAddress: LINKED_GROUP }
      let lanes: Awaited<ReturnType<SolanaTokenManager['getPoolGroupLanes']>>

      before(async () => {
        await rewrite(LINKED_GROUP, GROUP_OWNER_OFFSET, owner.publicKey)
        lanes = await cct.getPoolGroupLanes(g)
        assert.ok(lanes.length >= 1)
        // the test key holds every role (2g: roles are granted, never implied by ownership)
        await setGroupRolesOnFork(
          fork.connection!,
          new PublicKey(LINKED_GROUP),
          allRoles(owner.publicKey),
        )
      })

      it('a RATE_LIMIT clamp on the lanes builds; their lanes are reported', async () => {
        const lane = lanes[0]!
        const record = await cct.getPoolGroupChain({
          ...g,
          remoteChainSelector: lane.remoteChainSelector,
        })
        const detach = record.inherits.rateLimit
        const r = await cct.generateUnsignedSetPoolGroupChainPolicy({
          ...g,
          remoteChainSelector: lane.remoteChainSelector,
          section: {
            recordType: 'rateLimit',
            rateLimit: { outbound: { enabled: true, capacity: 1n, rate: 1n } },
          },
          ...(detach && { detachFromPoolGroupDefault: true }),
          payer: owner.publicKey.toBase58(),
        })
        assert.equal(r.transactions.length, 1)
        assert.deepEqual(r.goingLive, [])
      })

      it('a RemotePool drop of trusted pools is refused, then built with confirmDropped (sealed, re-checked)', async (t) => {
        // 2h: the group record's pools reach a lane through its RemotePool source, or (inline) as
        // its trust record (what migrate_lanes made of a lane on the CONNECTION record, case ii)
        const lane = lanes.find(
          (l) =>
            l.typeSource?.remotePool.kind === 'default' || l.trustedPoolsSource?.kind === 'default',
        )
        if (!lane) return t.skip("no lane trusts the group record's pools")
        const chainRecord = await cct.getPoolGroupChain({
          ...g,
          remoteChainSelector: lane.remoteChainSelector,
        })
        // a pool only the record trusts: add one, then drop it
        // RemotePool has no default (G14): a record write never detaches it
        const kept = chainRecord.policy.connection.remotePools.map((p) => p.address)
        const extra = `0x${Buffer.from(Keypair.generate().publicKey.toBytes().subarray(0, 20)).toString('hex')}`
        const add = {
          ...g,
          remoteChainSelector: lane.remoteChainSelector,
          // a record gains pools in the long format only (G8)
          section: {
            recordType: 'remotePool',
            remotePools: [...kept, extra],
            poolDataFormat: 'long',
          } satisfies PoolGroupSectionUpdate,
        }
        // a CONNECTION change on a live lane runs the lane check (A23): without getChain its remote
        // side cannot be read, so it fails closed
        const view = await cct.getMultiTokenPoolLane({
          tokenAddress: lane.tokenAddress,
          remoteChainSelector: lane.remoteChainSelector,
          poolAddress: PROGRAM,
        })
        const live = view.outboundStatus.status === 'ok' || view.inboundStatus.status === 'ok'
        if (live)
          await assert.rejects(
            cct.generateUnsignedSetPoolGroupChainPolicy({
              ...add,
              payer: owner.publicKey.toBase58(),
            }),
            /REMOTE_UNREADABLE/,
          )
        await cct.setPoolGroupChainPolicy({ ...add, getChain, wallet: wallet() })
        // drop the added pool again
        const drop: PoolGroupSectionUpdate = { recordType: 'remotePool', remotePools: kept }
        const params = {
          ...g,
          remoteChainSelector: lane.remoteChainSelector,
          section: drop,
          getChain,
          payer: owner.publicKey.toBase58(),
        }
        let dropped: unknown
        await assert.rejects(cct.generateUnsignedSetPoolGroupChainPolicy(params), (e: unknown) => {
          assert.ok(e instanceof CCTParamsInvalidError)
          assert.equal(e.context.param, 'confirmDropped')
          dropped = e.context.dropped
          return true
        })
        const confirmDropped = (
          dropped as {
            lane: { tokenAddress: string; remoteChainSelector: bigint }
            remotePools: string[]
          }[]
        ).map(({ lane, remotePools }) => ({ lane, remotePools }))
        const built = await cct.generateUnsignedSetPoolGroupChainPolicy({
          ...params,
          confirmDropped,
        })
        assert.ok(built.affectedLanes.length >= 1)
        const check = await cct.checkPoolGroupSnapshot({
          ...ref,
          poolGroupAddress: LINKED_GROUP,
          snapshot: built.snapshot!,
          transaction: built.transactions[0]!,
          getChain,
        })
        assert.equal(check.ok, true, jsonStringify(check))
      })

      it('A23 fan-out: a shared FEE default too low for the release reaches every following live lane and is refused by the lane check', async (t) => {
        const following = lanes.filter((l) => l.typeSource?.destOverhead.kind === 'default')
        if (!following.length) return t.skip('no lane takes DestOverhead from the group')
        const selector = following[0]!.remoteChainSelector
        const record = await cct.getPoolGroupChain({ ...g, remoteChainSelector: selector })
        if (!record.inherits.destOverhead)
          return t.skip('the chain record does not follow the default for DestOverhead')
        const live: typeof following = []
        for (const l of following.filter((f) => f.remoteChainSelector === selector)) {
          const v = await cct.getMultiTokenPoolLane({ ...l, poolAddress: PROGRAM })
          if (v.outboundStatus.status === 'ok' || v.inboundStatus.status === 'ok') live.push(l)
        }
        if (!live.length) return t.skip('no following lane is live')
        // 1 gas cannot run the destination release: every following live lane is judged and refused
        await assert.rejects(
          cct.generateUnsignedSetPoolGroupDefault({
            ...g,
            section: { recordType: 'destOverhead', destGasOverhead: 1 },
            getChain,
            payer: owner.publicKey.toBase58(),
          }),
          (e: unknown) => {
            assert.ok(e instanceof CCTParamsInvalidError, String(e))
            assert.match(e.message, /DEST_GAS_OVERHEAD_TOO_LOW/)
            const judged = new Set(
              (e.context.findings as { tokenAddress: string }[]).map((f) => f.tokenAddress),
            )
            for (const l of live) assert.ok(judged.has(l.tokenAddress), `${l.tokenAddress} judged`)
            return true
          },
        )
      })

      it('assigns and resets lanes as a role holder (no lane owner signs); a key without a role is refused', async (t) => {
        const lane = lanes[0]!
        await assert.rejects(
          cct.generateUnsignedAssignPoolGroupLanePolicies({
            ...g,
            remoteChainSelector: lane.remoteChainSelector,
            tokenAddresses: [lane.tokenAddress],
            typeSource: {
              connection: { kind: 'default' },
              remotePool: { kind: 'default' },
              fee: { kind: 'default' },
              destOverhead: { kind: 'default' },
              rateLimit: { kind: 'default' },
              security: { kind: 'inline' },
            },
            payer: other.publicKey.toBase58(),
          }),
          isParam('authority'),
        )
        const current = lane.typeSource!
        const keep = (k: LaneRecordType) =>
          current[k].kind === 'policy'
            ? { kind: 'policy' as const, policyId: current[k].policyId }
            : { kind: current[k].kind }
        const sources = {
          connection: keep('connection'),
          remotePool: keep('remotePool'),
          fee: keep('fee'),
          destOverhead: keep('destOverhead'),
          rateLimit: keep('rateLimit'),
          security: keep('security'),
        }
        const base = {
          ...g,
          remoteChainSelector: lane.remoteChainSelector,
          tokenAddresses: [lane.tokenAddress],
          payer: owner.publicKey.toBase58(),
        }
        // refusals: another expected owner; a policy that does not exist
        await assert.rejects(
          cct.generateUnsignedAssignPoolGroupLanePolicies({
            ...base,
            typeSource: sources,
            expectedOwner: other.publicKey.toBase58(),
          }),
          isParam('expectedOwner'),
        )
        await assert.rejects(
          cct.generateUnsignedAssignPoolGroupLanePolicies({
            ...base,
            typeSource: { ...sources, fee: { kind: 'policy', policyId: 4_000_000 } },
          }),
          isParam('typeSource'),
        )
        // the same sources again: a no-op assignment that still runs every check
        const assigned = await cct.generateUnsignedAssignPoolGroupLanePolicies({
          ...g,
          remoteChainSelector: lane.remoteChainSelector,
          tokenAddresses: [lane.tokenAddress],
          typeSource: sources,
          payer: owner.publicKey.toBase58(),
        })
        assert.equal(assigned.transactions.length, 1)
        assert.equal(assigned.poolGroupTrust?.owner, owner.publicKey.toBase58())
        const check = await cct.checkPoolGroupSnapshot({
          ...ref,
          poolGroupAddress: LINKED_GROUP,
          snapshot: assigned.snapshot!,
          transaction: assigned.transactions[0]!,
        })
        assert.equal(check.ok, true, JSON.stringify(check))
        if (current.rateLimit.kind !== 'default')
          return t.skip('the lane does not take RATE_LIMIT from the group default')
        const reset = await cct.resetPoolGroupLaneBuckets({
          ...g,
          remoteChainSelector: lane.remoteChainSelector,
          tokenAddresses: [lane.tokenAddress],
          wallet: wallet(),
        })
        assert.equal(reset.transactions.length, 1)
      })

      it('N1: moving SECURITY off a lane with threshold CCVs needs confirmCCVChanges, even with equal base lists', async (t) => {
        const lane = lanes[0]!
        const mint = new PublicKey(lane.tokenAddress)
        const program = new PublicKey(PROGRAM)
        const view = await cct.getMultiTokenPoolLane({ ...lane, poolAddress: PROGRAM })
        if (view.outboundStatus.status !== 'ok' && view.inboundStatus.status !== 'ok')
          return t.skip('the lane is not live')
        // the State owner is the test key (the assignment case rewrote it)
        const current = lane.typeSource!
        const keep = (k: Exclude<LaneRecordType, 'security'>) =>
          current[k].kind === 'policy'
            ? { kind: 'policy' as const, policyId: current[k].policyId }
            : { kind: current[k].kind }
        const base = {
          ...g,
          remoteChainSelector: lane.remoteChainSelector,
          tokenAddresses: [lane.tokenAddress],
          getChain,
        }
        const sources = (security: { kind: 'inline' } | { kind: 'default' }) => ({
          connection: keep('connection'),
          remotePool: keep('remotePool'),
          fee: keep('fee'),
          destOverhead: keep('destOverhead'),
          rateLimit: keep('rateLimit'),
          security,
        })
        const laneKey = {
          tokenAddress: lane.tokenAddress,
          remoteChainSelector: lane.remoteChainSelector,
        }
        if (current.security.kind !== 'inline')
          await cct.assignPoolGroupLanePolicies({
            ...base,
            typeSource: sources({ kind: 'inline' }),
            confirmCCVChanges: [laneKey],
            wallet: wallet(),
          })
        // threshold CCVs on the inline lane, with base lists equal to the record's (rewritten on the
        // fork): only the thresholds change when SECURITY moves to the default
        const record = await cct.getPoolGroupChain({
          ...g,
          remoteChainSelector: lane.remoteChainSelector,
        })
        const keys = (list: string[]) =>
          list.map((k) => (k === 'default' ? PublicKey.default : new PublicKey(k)))
        const v2 = deriveTokenPoolChainConfigV2Pda(program, lane.remoteChainSelector, mint)
        const info = await fork.connection!.getAccountInfo(v2)
        assert.ok(info)
        const decoded = poolGroupsCoder.accounts.decode('chainConfigV2', info.data)
        const bodyLength = (await poolGroupsCoder.accounts.encode('chainConfigV2', decoded)).length
        decoded.ccvConfig.outboundCcvs = keys(record.policy.security.current.outbound)
        decoded.ccvConfig.inboundCcvs = keys(record.policy.security.current.inbound)
        decoded.ccvConfig.thresholdAmount = new BN(1)
        decoded.ccvConfig.thresholdOutboundCcvs = [Keypair.generate().publicKey]
        const body = await poolGroupsCoder.accounts.encode('chainConfigV2', decoded)
        const data = Buffer.concat([body, info.data.subarray(bodyLength)])
        await surfnetRequest(fork.connection!, 'surfnet_setAccount', [
          v2.toBase58(),
          {
            data: data.toString('hex'),
            lamports:
              (await fork.connection!.getMinimumBalanceForRentExemption(data.length)) +
              info.lamports,
            owner: info.owner.toBase58(),
            executable: false,
          },
        ])
        if (record.policy.security.pending)
          return t.skip('the chain record has a pending CCV set, so the lists differ anyway')
        // moving SECURITY to the default clears the thresholds: refused without the confirmation
        await assert.rejects(
          cct.generateUnsignedAssignPoolGroupLanePolicies({
            ...base,
            typeSource: sources({ kind: 'default' }),
            payer: owner.publicKey.toBase58(),
          }),
          isParam('confirmCCVChanges'),
        )
        const confirmed = await cct.generateUnsignedAssignPoolGroupLanePolicies({
          ...base,
          typeSource: sources({ kind: 'default' }),
          confirmCCVChanges: [laneKey],
          payer: owner.publicKey.toBase58(),
        })
        assert.equal(confirmed.transactions.length, 1)
      })
    })
  },
)
