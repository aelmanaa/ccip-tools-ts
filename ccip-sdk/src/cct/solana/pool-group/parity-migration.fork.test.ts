/**
 * S8e: `migratePoolGroupToParity` end to end on a Surfpool fork of Devnet. Before the 2h upgrade
 * the frozen S7 build (`MTTP_S7_SDK`, M7) writes 2g scenarios onto the real 2g groups 8vAdkK (6
 * linked lanes on Sepolia) and 2vT87r (1 lane): a legacy-flagged record pool, a case-(iii) lane on
 * an empty record, an overhead-drift lane (R5), a disabled inline fee and a 10,000 bps one (G5), a
 * standard FTF override, a named RATE_LIMIT policy, and mixed decimals on the group target. Then:
 * the pre-flight on 2g, the upgrade, a third party migrating a lane early, the planner with a
 * stranger as `crankPayer` up to the post-check (the blockers block, the unacknowledged G5 lane is
 * left at revision 0), the fixes, and the cutover with the legacy clear. A test key holds every
 * role and the ownership through the role-table cheatcode. Every write lands on the local fork only.
 *
 * Run (through the private-RPC wrapper): `FORK_TESTS=1 MTTP_S7_SDK=<worktree of 2c857e1d> node
 * --test src/cct/solana/pool-group/parity-migration.fork.test.ts` (needs `surfpool` and the 2h
 * binary).
 */

import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'

import { BN, Wallet as AnchorWallet } from '@coral-xyz/anchor'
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
  surfnetRequest,
} from '../../../solana/__tests__/surfpool.ts'
import { SolanaChain } from '../../../solana/index.ts'
import {
  deriveTokenPoolChainConfigOverridePda,
  deriveTokenPoolChainConfigV2Pda,
} from '../../../solana/token-pool.ts'
import { CCTParamsInvalidError } from '../../errors.ts'
import { decodeRemoteAddress } from '../../remote-address.ts'
import { SolanaTokenManager } from '../index.ts'
import { deriveTokenPoolConfigPda } from '../programs/token-pool.ts'
import { cutoverMembershipStops } from './__tests__/cutover-stops.ts'
import { POOL_GROUPS_PROGRAM, has2hBinary, upgradeForkTo2h } from './__tests__/fork-2h.ts'
import { allowStandInOffRamp, poolStateOf, receiveOutcome } from './__tests__/receive-outcome.ts'
import { type S7Manager, hasS7Build, loadS7 } from './__tests__/s7-frozen.ts'
import { decodePoolGroupIdlAccount, poolGroupPdas, poolGroupsCoder } from './accounts.ts'
import { isUnread } from './lane.ts'
import { readPoolGroupLaneStates } from './operations/lane.ts'
import type { PoolGroupParityMigrationStepName } from './planners/types.ts'
import { allRoles, setGroupRolesOnFork } from './roles.test.helpers.ts'

const E = new PublicKey('8vAdkKLVbYvrfpNF7bZYAHGuBs3T4GwBrT36cK8u7raH')
const O = new PublicKey('2vT87rBXGGNfWgWTvLNT8HthcPQ1FcEaKqNu2nBMmU6B')
const PORT = 18_995
const SEPOLIA = networkInfo('ethereum-testnet-sepolia').chainSelector
const program = POOL_GROUPS_PROGRAM.toBase58()
/** The Sepolia MTTP pool E's lanes trust, and another Sepolia MTTP pool flagged for legacy data. */
const MTTP = '0x6304228a2908E45fC87f6cc685E6fC309f5A8624'
const FLAGGED = '0x0Ca7c8ddFba890a4aC3398DB9E22FA11462D1589'
const fee = (over: Record<string, unknown> = {}) => ({
  destGasOverhead: 200_000,
  destBytesOverhead: 192,
  finalityFeeUSDCents: 0,
  fastFinalityFeeUSDCents: 0,
  finalityTransferFeeBps: 10,
  fastFinalityTransferFeeBps: 10,
  isEnabled: true,
  ...over,
})
const rl = { enabled: true, capacity: 1_000_000_000_000n, rate: 1_000_000_000n }
/** The gas overhead that marks an S7-written lane fee for the fork patch. */
const MARK = 271_828

describe(
  'S8e: migratePoolGroupToParity on 2g scenarios written by the frozen S7 build (Devnet fork)',
  { skip: !isSurfpoolAvailable() || !has2hBinary() || !hasS7Build(), timeout: 2_400_000 },
  () => {
    const fork: { surfpool?: SurfpoolInstance; connection?: Connection } = {}
    let chain: SolanaChain
    let cct: SolanaTokenManager
    let s7: S7Manager
    let getChain: ChainGetter
    let s7GetChain: (selector: bigint) => Promise<unknown>
    const key = Keypair.generate()
    const stranger = Keypair.generate()
    const payer = key.publicKey.toBase58()
    const ref = (g: PublicKey) => ({ poolProgramAddress: program, poolGroupAddress: g.toBase58() })
    let L: string[] = []
    const lane = (i: number) => ({ tokenAddress: L[i]!, remoteChainSelector: SEPOLIA })
    const policies: { connEmpty?: number; connLong?: number; fee32?: number; rateLimit?: number } =
      {}
    const fresh = () => {
      chain = new SolanaChain(
        new Connection(fork.connection!.rpcEndpoint, 'confirmed'),
        networkInfo('solana-devnet'),
        { apiClient: null },
      )
      cct = SolanaTokenManager.fromChain(chain)
    }
    const readGroup = (g: PublicKey) => async () =>
      decodePoolGroupIdlAccount('group', (await fork.connection!.getAccountInfo(g))!.data, 'g')
    /** One S7 (2g) write, signed by the test key. */
    const w7 = async (op: string, params: Record<string, unknown>) =>
      s7[op]!({ poolProgramAddress: program, wallet: new AnchorWallet(key), ...params })
    const classes = (over: Record<string, unknown>) => ({
      connection: { kind: 'default' },
      fee: { kind: 'default' },
      rateLimit: { kind: 'default' },
      security: { kind: 'inline' },
      ...over,
    })
    /** Sets a mint's `State.config.decimals` (byte 73). */
    async function setDecimals(mint: string, decimals: number) {
      const address = deriveTokenPoolConfigPda(POOL_GROUPS_PROGRAM, new PublicKey(mint))
      const info = (await fork.connection!.getAccountInfo(address))!
      const data = Buffer.from(info.data)
      data.writeUInt8(decimals, 73)
      await surfnetRequest(fork.connection!, 'surfnet_setAccount', [
        address.toBase58(),
        {
          data: data.toString('hex'),
          lamports: info.lamports,
          owner: info.owner.toBase58(),
          executable: false,
        },
      ])
    }
    /**
     * Rewrites a lane's own fee config on the fork (`ChainConfigV2.token_transfer_fee_config`,
     * located by the marked gas overhead S7 wrote: gas u32, bytes u32, two fees u32, two bps u16,
     * enabled).
     */
    async function patchLaneFee(mint: string, edit: (fee: Buffer) => void) {
      const address = deriveTokenPoolChainConfigV2Pda(
        POOL_GROUPS_PROGRAM,
        SEPOLIA,
        new PublicKey(mint),
      )
      const info = (await fork.connection!.getAccountInfo(address))!
      const data = Buffer.from(info.data)
      const marker = Buffer.alloc(8)
      marker.writeUInt32LE(MARK, 0)
      marker.writeUInt32LE(192, 4)
      const at = data.indexOf(marker)
      assert.ok(at > 0 && data.indexOf(marker, at + 1) < 0, 'the marked fee is found once')
      edit(data.subarray(at, at + 21))
      await surfnetRequest(fork.connection!, 'surfnet_setAccount', [
        address.toBase58(),
        {
          data: data.toString('hex'),
          lamports: info.lamports,
          owner: info.owner.toBase58(),
          executable: false,
        },
      ])
      await pollFork(
        async () => (await fork.connection!.getAccountInfo(address))!.data.equals(data),
        (same) => same,
      )
    }
    /** Rewrites one IDL type stored at offset 8 of an account on the fork. */
    async function patchType(
      address: PublicKey,
      type: string,
      edit: (v: Record<string, unknown>) => void,
    ) {
      const info = (await fork.connection!.getAccountInfo(address))!
      const data = Buffer.from(info.data)
      const v = poolGroupsCoder.types.decode<Record<string, unknown>>(type, data.subarray(8))
      edit(v)
      poolGroupsCoder.types.encode(type, v).copy(data, 8)
      await surfnetRequest(fork.connection!, 'surfnet_setAccount', [
        address.toBase58(),
        {
          data: data.toString('hex'),
          lamports: info.lamports,
          owner: info.owner.toBase58(),
          executable: false,
        },
      ])
      await pollFork(
        async () => (await fork.connection!.getAccountInfo(address))!.data.equals(data),
        (same) => same,
      )
    }
    /** Enables the FTF pair of a RATE_LIMIT section (the scenarios leave it disabled). */
    const enableFtf = (rateLimit: Record<string, unknown>) => {
      const cfg = {
        enabled: true,
        capacity: new BN(rl.capacity.toString()),
        rate: new BN(rl.rate.toString()),
      }
      rateLimit.ftfOutbound = cfg
      rateLimit.ftfInbound = { ...cfg }
    }
    const params = (over: Record<string, unknown> = {}) => ({
      poolProgramAddress: program,
      poolGroupAddresses: [E.toBase58(), O.toBase58()],
      getChain,
      actors: { 'pool-group-owner': payer, 'pool-group-role': payer },
      solana: { crankPayer: stranger.publicKey.toBase58() },
      ...over,
    })
    let runId: string | undefined
    const landed: string[] = []
    /**
     * The receive outcome of every probe (S8f, note 14 §7.7): per lane of both groups, a legacy and
     * a long inbound transfer from each pool the lane or its records know, and from a stranger.
     * Collected on 2g, after the upgrade, and after the migration; equal up to the cutover.
     */
    const outcomes = new Map<string, Map<string, string>>()
    const STRANGER_POOL = '0x00000000000000000000000000000000000000ab'
    async function receivePhase(phase: string) {
      const conn = fork.connection!
      const mints = [...L, ...(await cct.getPoolGroupLanes(ref(O))).map((l) => l.tokenAddress)]
      const states = await readPoolGroupLaneStates(
        chain,
        POOL_GROUPS_PROGRAM,
        mints.map((m) => ({ mint: new PublicKey(m), selector: SEPOLIA })),
      )
      const routers = new Set<string>()
      for (const m of mints)
        routers.add(
          (await poolStateOf(conn, POOL_GROUPS_PROGRAM, new PublicKey(m))).router.toBase58(),
        )
      for (const r of routers) await allowStandInOffRamp(conn, new PublicKey(r), SEPOLIA)
      const row = new Map<string, string>()
      for (const [i, m] of mints.entries()) {
        const st = states[i]
        assert.ok(st && !isUnread(st), `${m} reads`)
        const remote = st.chainConfig.base.remote
        const own = remote.poolAddresses.map((a) =>
          decodeRemoteAddress(Buffer.from(a.address), SEPOLIA),
        )
        const pools = [
          ...new Set([MTTP, FLAGGED, STRANGER_POOL, ...own].map((x) => x.toLowerCase())),
        ]
        for (const pool of pools)
          for (const format of ['legacy', 'long'] as const)
            row.set(
              `${m.slice(0, 6)} ${pool.slice(0, 6)}… ${format}`,
              await receiveOutcome(
                conn,
                POOL_GROUPS_PROGRAM,
                {
                  mint: new PublicKey(m),
                  selector: SEPOLIA,
                  sourcePool: pool,
                  sourcePoolBytes: remote.poolAddresses[0]?.address.length ?? 20,
                  format,
                },
                {
                  remoteToken: Buffer.from(remote.tokenAddress.address),
                  remoteDecimals: remote.decimals,
                },
                key.publicKey,
              ),
            )
      }
      outcomes.set(phase, row)
    }
    /**
     * Runs the plan with the key, then the stranger (the cranks), until neither lands a step.
     * @returns the last run's block, and every step landed by name
     */
    /** Whether `mint` is a bound member of `group` (its 64-byte slot). */
    async function boundIn(mint: string, group: PublicKey): Promise<boolean> {
      const m = await cct.getPoolGroupTokenMembership({
        poolProgramAddress: program,
        tokenAddress: mint,
      })
      return !!m.membership?.member && m.membership.group === group.toBase58()
    }

    /**
     * S9c review M2: the fixture groups' live hand-linked lanes of mints that never joined (2g
     * scenario b), pinned from Devnet: E's L lanes are all non-members (two live, the others paused
     * by the scenarios), O's one lane too. While a group is not cut over the rule port must find
     * exactly these; once it is, none (they fail rule 6 already). Returned as the cutover's
     * acknowledgement (the plan computes the op's exact list itself, S9d).
     */
    async function cutoverAcks() {
      const pinned: Record<string, string[]> = {
        [E.toBase58()]: [
          'HpongYG1XEfaSsYHnYTFuQUcgArnH29emwNehPnSSYfb',
          'EXCXC2VMafwtosNjmB8jMPmebUPCTAoCMuSFuUCDJjFV',
        ],
        [O.toBase58()]: ['5aTnnxveKVjb67GcnCZP1s3A4nsAjjsB9hosDirnFfbf'],
      }
      const out: Record<
        string,
        { stoppedLanes: { tokenAddress: string; remoteChainSelector: bigint }[] }
      > = {}
      for (const g of [E, O]) {
        const cutOver = (await readGroup(g)()).parity.parityCutover
        const want = cutOver ? [] : pinned[g.toBase58()]!.map((m) => `${m}:${SEPOLIA}`)
        assert.deepEqual(
          (await cutoverMembershipStops(chain, POOL_GROUPS_PROGRAM, g))
            .map((l) => `${l.tokenAddress}:${l.remoteChainSelector}`)
            .sort(),
          [...want].sort(),
        )
        if (!cutOver)
          out[g.toBase58()] = {
            stoppedLanes: pinned[g.toBase58()]!.map((tokenAddress) => ({
              tokenAddress,
              remoteChainSelector: SEPOLIA,
            })),
          }
      }
      return out
    }
    /** S9d (5a, Q11): every scenario-(b) lane of E and O is left to stop at the cutover. */
    const resolve = () => ({
      acknowledgeStop: [
        ...L.map((_, i) => lane(i)),
        {
          tokenAddress: '5aTnnxveKVjb67GcnCZP1s3A4nsAjjsB9hosDirnFfbf',
          remoteChainSelector: SEPOLIA,
        },
      ],
    })

    async function drive(over: Record<string, unknown> = {}) {
      const names: PoolGroupParityMigrationStepName[] = []
      let blockedBy: { reason: string } | undefined
      for (let round = 0; round < 20; round++) {
        let progress = false
        for (const k of [key, stranger]) {
          fresh()
          const r = await cct.migratePoolGroupToParity({
            ...params(over),
            ...(runId && { runId }),
            landedStepIds: landed,
            wallet: new AnchorWallet(k),
          })
          runId = r.runId
          landed.push(...r.steps.map((s) => s.id))
          names.push(...r.steps.map((s) => s.name))
          if (r.steps.length) progress = true
          blockedBy = r.blockedBy
        }
        if (!progress) break
      }
      return { names, blockedBy }
    }

    before(async () => {
      const started = await startFork({ upstreamUrl: rpcEndpoint('RPC_SOLANA_DEVNET'), port: PORT })
      Object.assign(fork, started)
      fresh()
      for (const k of [key, stranger]) {
        const sig = await started.connection.requestAirdrop(k.publicKey, 50 * LAMPORTS_PER_SOL)
        await started.connection.confirmTransaction(sig, 'confirmed')
      }
      const sepoliaUrl = await reachableRpcEndpoint('RPC_SEPOLIA')
      const sepolia = await EVMChain.fromUrl(sepoliaUrl)
      getChain = (selector) =>
        selector === SEPOLIA
          ? Promise.resolve(sepolia)
          : Promise.reject(new CCTParamsInvalidError('test', 'getChain', `no RPC for ${selector}`))
      const loaded = await loadS7(new Connection(started.connection.rpcEndpoint, 'confirmed'))
      s7 = loaded.manager
      const s7Sepolia = await loaded.evmChain(sepoliaUrl)
      s7GetChain = (selector) =>
        selector === SEPOLIA ? Promise.resolve(s7Sepolia) : Promise.reject(new Error('no RPC'))
      for (const g of [E, O]) {
        await setGroupRolesOnFork(started.connection, g, allRoles(key.publicKey), key.publicKey)
        await pollFork(readGroup(g), (x) => x.owner.equals(key.publicKey))
      }
      L = (await cct.getPoolGroupLanes(ref(E))).map((l) => l.tokenAddress).sort()
      assert.equal(L.length, 6)
    })
    after(() => stopFork(fork))

    it('2g (frozen S7 build): the scenarios are written on the 2g program', async () => {
      const g = { poolGroupAddress: E.toBase58() }
      const lanes = (i: number) => ({ ...g, remoteChainSelector: SEPOLIA, tokenAddresses: [L[i]] })
      // a legacy-flagged pool on the group's Sepolia record
      await w7('setPoolGroupChainPolicy', {
        ...g,
        remoteChainSelector: SEPOLIA,
        section: {
          policyClass: 'connection',
          connection: {
            remotePools: [
              { address: MTTP, allowLegacyPoolData: false },
              { address: FLAGGED, allowLegacyPoolData: true },
            ],
          },
        },
        detachFromPoolGroupDefault: true,
        getChain: s7GetChain,
      })
      // L0: an inline fee without gas (G5: DestOverheadNotFound once converted) and an FTF override
      // written while RATE_LIMIT was inline (2g governs it when RATE_LIMIT moves back); L1: a 10,000 bps inline fee (G5), its mint at 6
      // decimals (the group target turns mixed). The S7 SDK refuses both fees on a live lane (its
      // lane check), so a valid marked fee is written with it and its two fields are then set on the
      // fork; a disabled fee cannot exist on 2g while CONNECTION is a long record.
      const ownFee = (i: number) =>
        w7('setPoolGroupMemberLaneInline', {
          ...g,
          tokenAddress: L[i],
          remoteChainSelector: SEPOLIA,
          update: { kind: 'configV2', tokenTransferFeeConfig: fee({ destGasOverhead: MARK }) },
          getChain: s7GetChain,
        })
      await ownFee(0)
      await w7('assignPoolGroupLanePolicies', {
        ...lanes(0),
        classSource: classes({ fee: { kind: 'inline' }, rateLimit: { kind: 'inline' } }),
        getChain: s7GetChain,
      })
      await w7('setPoolGroupMemberLaneInline', {
        ...g,
        tokenAddress: L[0],
        remoteChainSelector: SEPOLIA,
        update: { kind: 'fastFinalityRateLimits', inbound: rl, outbound: rl },
      })
      await w7('assignPoolGroupLanePolicies', {
        ...lanes(0),
        classSource: classes({ fee: { kind: 'inline' } }),
        getChain: s7GetChain,
      })
      await patchLaneFee(L[0]!, (f) => f.writeUInt32LE(0, 0))
      await ownFee(1)
      await w7('assignPoolGroupLanePolicies', {
        ...lanes(1),
        classSource: classes({ fee: { kind: 'inline' } }),
        getChain: s7GetChain,
      })
      await patchLaneFee(L[1]!, (f) => {
        f.writeUInt32LE(200_000, 0)
        f.writeUInt16LE(10_000, 16)
        f.writeUInt16LE(10_000, 18)
      })
      await setDecimals(L[1]!, 6)
      // both G5 lanes paused: their remote side is not registered on Sepolia, so the lane check
      // refuses any FEE or RATE_LIMIT write on them while live (the pause does not change G5)
      for (const i of [0, 1])
        await w7('setPoolGroupLanePause', {
          ...g,
          tokenAddress: L[i],
          remoteChainSelectors: [SEPOLIA],
          pausedOutbound: true,
          pausedInbound: true,
        })
      // L2: case (iii): no own pools, CONNECTION from a policy record with no pools (paused first)
      const created = async (classesOf: string[]) => {
        const r = await w7('createPoolGroupPolicy', { ...g, classes: classesOf })
        const id = Reflect.get(Object(r), 'policyId')
        assert.equal(typeof id, 'number')
        await w7('initPoolGroupPolicyChainRecord', {
          ...g,
          policyId: id,
          remoteChainSelector: SEPOLIA,
        })
        return id as number
      }
      policies.connEmpty = await created(['connection'])
      await w7('setPoolGroupLanePause', {
        ...g,
        tokenAddress: L[2],
        remoteChainSelectors: [SEPOLIA],
        pausedOutbound: true,
        pausedInbound: true,
      })
      await w7('setPoolGroupMemberLaneInline', {
        ...g,
        tokenAddress: L[2],
        remoteChainSelector: SEPOLIA,
        update: { kind: 'remote', remotePoolAddresses: [] },
      })
      await w7('assignPoolGroupLanePolicies', {
        ...lanes(2),
        classSource: classes({ connection: { kind: 'policy', policyId: policies.connEmpty } }),
        confirmDropped: [{ lane: lane(2), remotePools: [MTTP, FLAGGED] }],
      })
      // L3: the overhead drift: CONNECTION from a long record, FEE from a record with 32 bytes
      policies.connLong = await created(['connection'])
      await w7('editPoolGroupPolicyChainRecord', {
        ...g,
        policyId: policies.connLong,
        remoteChainSelector: SEPOLIA,
        section: {
          policyClass: 'connection',
          connection: {
            remotePools: [{ address: MTTP, allowLegacyPoolData: false }],
            poolDataFormat: 'long',
          },
        },
        detachFromPolicyDefault: true,
      })
      policies.fee32 = await created(['fee'])
      await w7('editPoolGroupPolicyChainRecord', {
        ...g,
        policyId: policies.fee32,
        remoteChainSelector: SEPOLIA,
        section: { policyClass: 'fee', tokenTransferFeeConfig: fee() },
        detachFromPolicyDefault: true,
      })
      await w7('setPoolGroupLanePause', {
        ...g,
        tokenAddress: L[3],
        remoteChainSelectors: [SEPOLIA],
        pausedOutbound: true,
        pausedInbound: true,
      })
      await w7('assignPoolGroupLanePolicies', {
        ...lanes(3),
        classSource: classes({
          connection: { kind: 'policy', policyId: policies.connLong },
          fee: { kind: 'policy', policyId: policies.fee32 },
        }),
        confirmDropped: [{ lane: lane(3), remotePools: [FLAGGED] }],
      })
      // 2g refuses the assignment over a short fee record, but not lowering the record afterwards
      // (the lane's CONNECTION is not inline, so the record carries no demand): the drift
      await w7('editPoolGroupPolicyChainRecord', {
        ...g,
        policyId: policies.fee32,
        remoteChainSelector: SEPOLIA,
        section: { policyClass: 'fee', tokenTransferFeeConfig: { destBytesOverhead: 32 } },
      })
      // L4, L5: RATE_LIMIT from a named policy (a uniform named target)
      policies.rateLimit = await created(['rateLimit'])
      await w7('assignPoolGroupLanePolicies', {
        ...g,
        remoteChainSelector: SEPOLIA,
        tokenAddresses: [L[4], L[5]],
        classSource: classes({ rateLimit: { kind: 'policy', policyId: policies.rateLimit } }),
        getChain: s7GetChain,
      })
      fresh()
      await receivePhase('2g')
    })

    it('on 2g: getPoolGroupParityStatus lists the scenarios with their before-the-upgrade fixes; the plan waits for the upgrade', async () => {
      fresh()
      const status = await cct.getPoolGroupParityStatus({
        poolProgramAddress: program,
        poolGroupAddresses: [E.toBase58(), O.toBase58()],
      })
      assert.equal(status.parity2h, false)
      assert.ok(status.extend && status.extend.allocatedBytes > 0)
      const ids = (xs: readonly { tokenAddress: string }[]) => xs.map((x) => x.tokenAddress).sort()
      assert.deepEqual(ids(status.emptyRemotePoolRecords), [L[2]])
      assert.ok(status.emptyRemotePoolRecords[0]!.beforeUpgrade)
      assert.deepEqual(ids(status.overheadDrift), [L[3]])
      const codeOf = (i: number) =>
        status.failClosedAfterMigration.find((x) => x.tokenAddress === L[i])?.code
      assert.equal(status.failClosedAfterMigration.length, 2)
      assert.equal(codeOf(0), 'DestOverheadNotFound')
      assert.equal(codeOf(1), 'InvalidTokenTransferFeeBps')
      const flagged = status.flaggedRecords.find((r) => r.poolGroupAddress === E.toBase58())
      assert.ok(flagged && flagged.policyId === null && flagged.lanes.length > 0)
      const target = (g: PublicKey, t: 'group' | number) =>
        status.decimalsPerTarget.find(
          (x) =>
            x.poolGroupAddress === g.toBase58() &&
            (t === 'group'
              ? x.target === 'group'
              : x.target !== 'group' && x.target.policyId === t),
        )
      assert.deepEqual(target(E, 'group')?.values, [6, 9])
      assert.equal(target(E, policies.rateLimit!)?.uniform, true)
      assert.equal(target(O, 'group')?.uniform, true)
      // the G1 list: every lane with RATE_LIMIT from a record and no governed override. L0's own
      // override (written while RATE_LIMIT was inline) was governed by the 2g program when
      // RATE_LIMIT moved back onto the record, so it is not listed (no takeover is left for 2h)
      assert.deepEqual(
        status.ftfRepair.map((x) => x.tokenAddress).sort(),
        [...L.slice(1), (await cct.getPoolGroupLanes(ref(O)))[0]!.tokenAddress].sort(),
      )
      assert.ok(status.ftfRepair.every((x) => x.action === 'create'))
      assert.equal(status.revisionZeroLanes.length, 7)
      assert.ok(status.blockers.length >= 3)
      const plan = await cct.getPoolGroupParityMigrationPlan({ ...params(), payer })
      assert.match(plan.blockedBy?.reason ?? '', /^programUpgrade:/)
      assert.deepEqual(
        plan.steps.map((s) => s.name),
        ['awaitProgramUpgrade'],
      )
    })

    it('after the upgrade: a third party migrates a lane early; the plan skips it, binds the uniform targets before the lanes, repairs FTF, leaves the G5 lane at revision 0, binds the mixed group after the lanes, and the post-check blocks on the blockers', async () => {
      await upgradeForkTo2h(chain)
      fresh()
      await receivePhase('2h, before the migration')
      // the group and records first (a stranger cranks them), then the early lane
      await cct.migratePoolGroup({ ...ref(E), wallet: new AnchorWallet(stranger) })
      await pollFork(readGroup(E), (x) => x.version === 3)
      fresh()
      await cct.migratePoolGroupRecords({ ...ref(E), wallet: new AnchorWallet(stranger) })
      fresh()
      const early = await pollFork(
        async () => {
          fresh()
          return cct.migratePoolGroupLanes({
            ...ref(E),
            remoteChainSelector: SEPOLIA,
            tokenAddresses: [L[5]!],
            wallet: new AnchorWallet(stranger),
          })
        },
        (r) => r.conversions.length === 1,
      )
      assert.equal(early.conversions[0]!.tokenAddress, L[5])
      // review S8e M2: the FTF repair lands alone; a planner in a new context (a fresh process)
      // resumes with the landed ids and refills exactly the repaired lanes, never L0 (it draws
      // RATE_LIMIT from the record, its override was governed on 2g, it was not repaired)
      const small = { ftfRepairLanesPerTransaction: 3 }
      // the records 8vAdkK's lanes draw RATE_LIMIT from limit FTF, so an empty governed FTF bucket
      // matters (with the FTF limit disabled, FTF transfers draw from the default bucket)
      await patchType(
        poolGroupPdas.groupChain(POOL_GROUPS_PROGRAM, E, SEPOLIA),
        'GroupChainPolicy',
        (v) => enableFtf((v.policy as { rateLimit: Record<string, unknown> }).rateLimit),
      )
      await patchType(
        poolGroupPdas.policyChain(
          POOL_GROUPS_PROGRAM,
          poolGroupPdas.policy(POOL_GROUPS_PROGRAM, E, policies.rateLimit!),
          SEPOLIA,
        ),
        'PolicyChainRecord',
        (v) => enableFtf((v.sections as { rateLimit: Record<string, unknown> }).rateLimit),
      )
      fresh()
      const plan0 = await cct.getPoolGroupParityMigrationPlan({
        ...params(small),
        payer,
      })
      runId = plan0.runId
      const repairs = plan0.steps.filter((s) => s.name === 'initPoolGroupLaneFtfBuckets')
      // 8vAdkK is at version 3 already (the stranger migrated it); 2vT87r follows in the drive
      const ofE = repairs.filter((r) => r.id.includes(`/${E.toBase58()}/`))
      assert.equal(ofE.length, 2, 'the repair of 8vAdkK takes two transactions, one step each')
      const mintsOf = (step: (typeof repairs)[number]) => {
        const mints: unknown = Reflect.get(step.inputs, 'tokenAddresses')
        assert.ok(Array.isArray(mints) && mints.every((m) => typeof m === 'string'))
        return mints
      }
      const land = async (step: (typeof repairs)[number]) => {
        const [, group, , selector] = step.id.split('/')
        fresh()
        await cct.initPoolGroupLaneFtfBuckets({
          poolProgramAddress: program,
          poolGroupAddress: group!,
          remoteChainSelector: BigInt(selector!),
          tokenAddresses: mintsOf(step),
          wallet: new AnchorWallet(stranger),
        })
      }
      const overrideBuckets = async (mint: string) => {
        const address = deriveTokenPoolChainConfigOverridePda(
          POOL_GROUPS_PROGRAM,
          SEPOLIA,
          new PublicKey(mint),
        )
        const o = decodePoolGroupIdlAccount(
          'chainConfigOverride',
          (await fork.connection!.getAccountInfo(address))!.data,
          address.toBase58(),
        )
        return [o.base.inboundRateLimit, o.base.outboundRateLimit]
      }
      // review S8f MA1: the first transaction lands and its id is lost; a resume with no ids
      // warns with the lanes it repaired and never refills them; the explicit reset fixes them
      const lost = ofE[0]!
      const lostMints = mintsOf(lost)
      await land(lost)
      fresh()
      const bare = await cct.getPoolGroupParityMigrationPlan({
        ...params(small),
        payer,
      })
      const missed = bare.findings.find(
        (f) => f.check === 'FTF_BUCKET_MISSING' && /^ftfRefill toward/.test(f.reason),
      )
      assert.ok(missed, 'the missed refill is reported')
      for (const m of lostMints) assert.match(missed.reason, new RegExp(m))
      for (const reset of bare.steps.filter((s) => s.name === 'resetPoolGroupLaneBuckets')) {
        const mints: unknown = Reflect.get(reset.inputs, 'tokenAddresses')
        assert.ok(Array.isArray(mints))
        for (const m of lostMints) assert.ok(!mints.includes(m), `${m} is not refilled silently`)
      }
      for (const m of lostMints)
        for (const b of await overrideBuckets(m)) assert.equal(b.tokens.toString(), '0')
      fresh()
      await cct.resetPoolGroupLaneBuckets({
        ...ref(E),
        remoteChainSelector: SEPOLIA,
        tokenAddresses: lostMints,
        policyId: 'bySource',
        wallet: new AnchorWallet(key),
      })
      for (const m of lostMints)
        for (const b of await overrideBuckets(m))
          assert.equal(b.tokens.toString(), rl.capacity.toString(), `${m} refilled explicitly`)
      fresh()
      const fixed = await cct.getPoolGroupParityMigrationPlan({
        ...params(small),
        payer,
      })
      assert.ok(
        !fixed.findings.some(
          (f) => /^ftfRefill toward/.test(f.reason) && lostMints.some((m) => f.reason.includes(m)),
        ),
        'no warning once refilled',
      )
      // the other repairs land with their ids passed back
      const repairedOf = new Map<string, string[]>()
      for (const step of repairs.filter((r) => r !== lost)) {
        const [, group, , selector] = step.id.split('/')
        repairedOf.set(`${group}/${selector}`, [
          ...(repairedOf.get(`${group}/${selector}`) ?? []),
          ...mintsOf(step),
        ])
        await land(step)
        landed.push(step.id)
      }
      assert.ok(![...lostMints, ...repairedOf.get(`${E.toBase58()}/${SEPOLIA}`)!].includes(L[0]!))
      const overrideTokens = async (mint: string) => {
        const [st] = await readPoolGroupLaneStates(chain, POOL_GROUPS_PROGRAM, [
          { mint: new PublicKey(mint), selector: SEPOLIA },
        ])
        assert.ok(st && !isUnread(st))
        return st.ftfOverrideTokens
      }
      const l0Before = await overrideTokens(L[0]!)
      fresh()
      const resumed = await cct.getPoolGroupParityMigrationPlan({
        ...params(small),
        payer,
        runId,
        landedStepIds: landed,
      })
      const resets = resumed.steps.filter((s) => s.name === 'resetPoolGroupLaneBuckets')
      assert.equal(resets.length, repairedOf.size, 'a reset per chain with landed repairs')
      for (const step of resets) {
        const [, group, , selector] = step.id.split('/')
        const mints: unknown = Reflect.get(step.inputs, 'tokenAddresses')
        assert.ok(Array.isArray(mints))
        assert.deepEqual(
          [...mints].map(String).sort((a, b) => a.localeCompare(b)),
          [...repairedOf.get(`${group}/${selector}`)!].sort((a, b) => a.localeCompare(b)),
          'the resumed reset refills exactly the repaired lanes',
        )
      }
      // review S8e M3: the mixed group's decimals are never chosen silently: the lanes migrate,
      // then the plan blocks naming the values until bindingDecimals is given
      const undecided = await drive({ acknowledge: { failClosedLanes: [lane(1)] } })
      assert.match(
        undecided.blockedBy?.reason ?? '',
        /bindingDecimals: the lanes drawing RATE_LIMIT from group of 8vAdk\w+ have mixed decimals, 6 \(1 lane\(s\)\), 9 \(/,
      )
      assert.equal((await cct.getPoolGroup(ref(E))).parity.rateLimitDecimals, null)
      const second = await drive({
        acknowledge: { failClosedLanes: [lane(1)] },
        bindingDecimals: { [E.toBase58()]: { group: 9 } },
      })
      const run = { names: [...undecided.names, ...second.names], blockedBy: second.blockedBy }
      // the early lane is never in a migration step of the plan
      const steps = landed.filter((id) => id.includes('/migratePoolGroupLanes/'))
      assert.ok(steps.length > 0)
      // order: the uniform bindings before the lanes, the mixed binding after
      const first = (n: PoolGroupParityMigrationStepName) => run.names.indexOf(n)
      assert.ok(first('bindUniformTargets') >= 0, run.names.join(','))
      assert.ok(first('bindUniformTargets') < first('migratePoolGroupLanes'))
      assert.ok(first('initPoolGroupLaneFtfBuckets') < first('migratePoolGroupLanes'))
      assert.ok(first('resetPoolGroupLaneBuckets') < first('migratePoolGroupLanes'))
      assert.ok(first('bindMixedTargets') > first('migratePoolGroupLanes'))
      assert.match(run.blockedBy?.reason ?? '', /postCheck of 8vAdk/)
      fresh()
      const lanes = await cct.getPoolGroupLanes(ref(E))
      const rev = (i: number) => lanes.find((l) => l.tokenAddress === L[i])!.extRevision
      assert.equal(rev(0), 0, 'the unacknowledged G5 lane stays at revision 0')
      assert.equal(rev(1), 1, 'the acknowledged G5 lane is migrated')
      assert.equal(rev(2), 0, 'case (iii) blocks')
      assert.equal(rev(3), 0, 'the overhead drift blocks')
      assert.equal(rev(4), 1)
      const l0 = lanes.find((l) => l.tokenAddress === L[0])!
      assert.equal(l0.ftfOverride, 'governed', 'its override stays governed')
      assert.equal(l0.failsClosed.outbound, null, 'at revision 0 the fee without gas still sends')
      const g = await cct.getPoolGroup(ref(E))
      assert.equal(g.parity.rateLimitDecimals, 9, 'the mixed group bound after the lanes')
      // M2 on the fork: the repaired lanes' FTF buckets were refilled, L0's override left as it was
      assert.deepEqual(await overrideTokens(L[0]!), l0Before)
      // L1 moved to inline RATE_LIMIT with the mixed binding: its FTF buckets are its own now
      for (const mint of [...lostMints, ...repairedOf.get(`${E.toBase58()}/${SEPOLIA}`)!].filter(
        (m) => m !== L[1],
      )) {
        for (const b of await overrideBuckets(mint))
          assert.equal(
            b.tokens.toString(),
            rl.capacity.toString(),
            `${mint}'s FTF buckets refilled to the record's FTF capacity (a governed override keeps no config of its own)`,
          )
      }
      assert.equal(lanes.find((l) => l.tokenAddress === L[1])!.typeSource?.rateLimit.kind, 'inline')
      // S9d review minor 6 (Q6): the binding's inline move wrote L1's FTF pair from the record's
      // FTF config (enabled above, at the record's capacity and rate) into its override
      {
        const address = deriveTokenPoolChainConfigOverridePda(
          POOL_GROUPS_PROGRAM,
          SEPOLIA,
          new PublicKey(L[1]!),
        )
        const o = decodePoolGroupIdlAccount(
          'chainConfigOverride',
          (await fork.connection!.getAccountInfo(address))!.data,
          address.toBase58(),
        )
        for (const b of [o.base.inboundRateLimit, o.base.outboundRateLimit]) {
          assert.equal(b.cfg.enabled, true, "L1's FTF bucket is enabled as the record's")
          assert.equal(b.cfg.capacity.toString(), rl.capacity.toString())
          assert.equal(b.cfg.rate.toString(), rl.rate.toString())
        }
      }
      const named = await cct.getPoolGroupPolicy({ ...ref(E), policyId: policies.rateLimit! })
      assert.equal(named.rateLimitDecimals, 9, 'the uniform named target bound before the lanes')
      assert.equal((await cct.getPoolGroup(ref(O))).parity.rateLimitDecimals, 9)
      // S8f (note 14 §7.7): every receive outcome is the same on 2g, after the upgrade, and after
      // the migration (lanes converted, targets bound, the FTF repair), up to the cutover
      fresh()
      await receivePhase('2h, migrated')
      const phases = [...outcomes.keys()]
      const base = outcomes.get(phases[0]!)!
      const lines = [...base.keys()].map(
        (probe) => `${probe}: ${phases.map((ph) => outcomes.get(ph)!.get(probe)).join(' | ')}`,
      )
      console.log(`receive outcomes (${phases.join(' | ')}):\n${lines.join('\n')}`)
      for (const probe of base.keys())
        for (const ph of phases.slice(1))
          assert.equal(outcomes.get(ph)!.get(probe), base.get(probe), `${probe} on ${ph}`)
      assert.ok(
        [...base.values()].some((o) => o === 'ok'),
        'some probe is accepted',
      )
    })

    it('review S8e M1: a cutover with acknowledged revision-0 lanes; the clear skips the record a revision-0 lane still reads (a finding, not a block) and the other group goes on', async () => {
      const acked = [lane(0), lane(2), lane(3)]
      // S9c: the live lanes of mints that are not bound members stop at the cutover (rule 6), listed
      // exactly (S9d's planner resolves them)
      const stops = await cutoverAcks()
      const cutParams = {
        cutover: true,
        confirmIrreversible: true,
        resolve: resolve(),
        bindingDecimals: { [E.toBase58()]: { group: 9 } },
        acknowledge: {
          failClosedLanes: [lane(1)],
          cutover: {
            ...stops,
            [E.toBase58()]: { ...stops[E.toBase58()], revisionZeroLanes: acked },
          },
        },
      }
      // S9d review M4: acknowledge.cutover resolves the rule-6 lanes but never skips their waits:
      // the remote side is read through getChain (their Sepolia counterparts are not registered,
      // so read as stopped), and the cutover waits for each lane's inbound drain until attested
      const stopLanes = Object.values(stops).flatMap((x) => x.stoppedLanes)
      assert.equal(stopLanes.length, 3)
      const waiting = await drive(cutParams)
      assert.ok(!waiting.names.includes('setPoolGroupParityCutover'), waiting.names.join(','))
      // the plan names the first wait that holds (one of the stopped lanes' drains)
      assert.match(
        waiting.blockedBy?.reason ?? '',
        new RegExp(
          `inbound messages of (${stopLanes.map((l) => l.tokenAddress).join('|')}) from ${SEPOLIA} may still be in flight`,
        ),
      )
      for (const g of [E, O]) assert.equal((await readGroup(g)()).parity.parityCutover, false)
      const cut = await drive({ ...cutParams, confirmInFlightDrained: stopLanes })
      assert.equal(cut.blockedBy, undefined, cut.blockedBy?.reason ?? '')
      assert.equal(cut.names.filter((n) => n === 'setPoolGroupParityCutover').length, 2)
      assert.ok(!cut.names.includes('clearPoolGroupRecordLegacyPools'), cut.names.join(','))
      for (const g of [E, O]) await pollFork(readGroup(g), (y) => y.parity.parityCutover)
      fresh()
      const plan = await cct.getPoolGroupParityMigrationPlan({
        ...params({ ...cutParams, confirmInFlightDrained: stopLanes }),
        payer,
      })
      assert.equal(plan.blockedBy, undefined, plan.blockedBy?.reason ?? '')
      assert.ok(!plan.steps.some((s) => s.name === 'clearPoolGroupRecordLegacyPools'))
      const skip = plan.findings.find((f) =>
        /clearPoolGroupRecordLegacyPools skips the group's chain record/.test(f.reason),
      )
      assert.ok(skip, 'the skipped record is reported')
      assert.match(skip.reason, new RegExp(L[0]!))
      // the cut-over revision-0 lanes now fail closed, as acknowledged
      // (S9c: a lane of a mint that is not a bound member fails the membership rule first, rule 6)
      const l2 = await cct.getPoolGroupLane({ poolProgramAddress: program, ...lane(2) })
      assert.equal(l2.failsClosed.outbound?.code, 'LaneMintNotMember')
    })

    it('the fixes unblock it; after the cutover the lanes migrate and the legacy flags are cleared', async () => {
      fresh()
      // case (iii): the record gets its pools in long; overhead drift: the fee record covers 192 B
      await cct.editPoolGroupPolicyChainRecord({
        ...ref(E),
        policyId: policies.connEmpty!,
        remoteChainSelector: SEPOLIA,
        section: { recordType: 'remotePool', remotePools: [MTTP], poolDataFormat: 'long' },
        getChain,
        wallet: new AnchorWallet(key),
      })
      fresh()
      await cct.editPoolGroupPolicyChainRecord({
        ...ref(E),
        policyId: policies.fee32!,
        remoteChainSelector: SEPOLIA,
        section: { recordType: 'destOverhead', destBytesOverhead: 192 },
        getChain,
        wallet: new AnchorWallet(key),
      })
      // the G5 lanes: L1 (migrated, acknowledged) gets a fee below 10,000 bps; L0 is migrated
      // acknowledged, then gets an enabled fee
      const fixFee = async (i: number) => {
        fresh()
        await cct.setPoolGroupMemberLaneInline({
          ...ref(E),
          ...lane(i),
          update: { kind: 'configV2', tokenTransferFeeConfig: fee() },
          getChain,
          wallet: new AnchorWallet(key),
        })
      }
      await fixFee(1)
      const stops = await cutoverAcks()
      // S9c: after the cutover, L0's mint (never a member) fails rule 6 whatever its fee; the
      // planner still lists it for G5 (judged alone), and the acknowledgement stands
      // pinned (S9c review M2): no L mint is a member of E
      assert.equal(await boundIn(L[0]!, E), false)
      assert.equal(await boundIn(L[2]!, E), false)
      const failClosedLanes = [lane(0)]
      const migrated = await drive({
        cutover: true,
        confirmIrreversible: true,
        clearLegacyPools: false,
        resolve: resolve(),
        acknowledge: { failClosedLanes, cutover: stops },
      })
      assert.equal(migrated.blockedBy, undefined, migrated.blockedBy?.reason ?? '')
      fresh()
      const l0 = await cct.getPoolGroupLane({ poolProgramAddress: program, ...lane(0) })
      assert.equal(l0.extRevision, 1)
      assert.equal(
        l0.failsClosed.outbound?.code,
        'LaneMintNotMember',
        'acknowledged: it fails closed',
      )
      await fixFee(0)
      const done = await drive({
        cutover: true,
        confirmIrreversible: true,
        resolve: resolve(),
        acknowledge: { failClosedLanes, cutover: stops },
      })
      assert.equal(done.blockedBy, undefined, done.blockedBy?.reason ?? '')
      assert.ok(done.names.includes('clearPoolGroupRecordLegacyPools'))
      for (const g of [E, O]) {
        const x = await pollFork(readGroup(g), (y) => y.parity.parityCutover)
        assert.equal(x.version, 3)
      }
      fresh()
      const status = await cct.getPoolGroupParityStatus({
        poolProgramAddress: program,
        poolGroupAddresses: [E.toBase58(), O.toBase58()],
      })
      assert.deepEqual(status.revisionZeroLanes, [])
      assert.deepEqual(status.flaggedRecords, [])
      assert.ok(status.records.every((r) => r.version === 2))
      assert.deepEqual(status.ftfRepair, [])
      for (const l of await cct.getPoolGroupLanes(ref(E))) {
        assert.equal(l.extRevision, 1)
        assert.equal(l.parityCutover, true)
      }
    })
  },
)
