/**
 * The pool-data provider (2h group 4, G12, with the fix round's `0x01` marker) on a Surfpool fork of
 * Solana Devnet running binary `T` and the rebuilt test policy engine (design S9 §2.8, §5.2
 * `provider.fork`). The shared 2h setup; then G2 (a test key holds every role) gets the test engine
 * on its SECURITY default, from which its Sepolia record and both live linked lanes draw it: `L1`
 * sends long pool data, `L2` legacy. The record's destination bytes overhead is raised to 256 (a
 * 32-byte answer makes 224 B of pool data).
 *
 * It proves, each send simulated as the Router calls the pool (core `simulateLockOrBurn`, through
 * the op's own `simulateProviderSends`):
 * - M4: turning the provider on is refused while a live lane would fail (`L2` legacy), and without
 *   `acknowledgeProviderLanes` listing exactly the live lanes (an extra lane refused too); with the
 *   exact list it lands, `simulateProviderSends` reports `L1`'s send carrying the data;
 * - the send's pool data carries the answer after the marker (224 B); the marker alone is empty
 *   data (192 B); no return data, data without the marker and erased return data fail
 *   `EnginePoolDataMissing`; return data set by another program fails `EnginePoolDataInvalid`;
 * - the UID and legacy rules: with the provider on, the op refuses a UID on `L1` and lifting `L2`'s
 *   pause; the program refuses the same writes at send (`AdditionalPoolDataConflict`,
 *   `ProviderRequiresLongPoolData`), simulated as the writes' instructions before the send;
 * - a same-instance config change (the provider bit) keeps the engine attached (`detached: false`;
 *   the rules fail every detach, so a detach would fail the write);
 * - the lock budget: a swap with detach at a named policy's 48-record default is refused before any
 *   send (after the op reads the group) with the program's count (`EngineSwapTooManyAccounts` backstop) and the fixes.
 *
 * Every write lands on the local fork only.
 *
 * Run: `with-private-rpcs.sh node --test src/cct/solana/pool-group/provider.fork.test.ts` from
 * `ccip-sdk` (needs `surfpool`, binary `T` and the test engine).
 */

import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'

import { Wallet as AnchorWallet } from '@coral-xyz/anchor'
import {
  type TransactionInstruction,
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SYSVAR_CLOCK_PUBKEY,
  SYSVAR_RENT_PUBKEY,
  SystemProgram,
} from '@solana/web3.js'
import { AbiCoder, getBytes, hexlify } from 'ethers'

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
} from '../../../solana/__tests__/surfpool.ts'
import { SolanaChain } from '../../../solana/index.ts'
import { CCTParamsInvalidError } from '../../errors.ts'
import { SolanaTokenManager } from '../index.ts'
import {
  FORK_FIXTURE_GROUPS,
  POOL_GROUPS_PROGRAM,
  forkTo2h,
  has2hBinary,
} from './__tests__/fork-2h.ts'
import { createForkGroup48, createForkLookupTable, sendIxs } from './__tests__/group-48.ts'
import {
  type TestRulesProvider,
  TEST_POLICY_ENGINE,
  hasTestEngineBinary,
  initRulesIx,
  rulesAddress,
  setProviderIx,
  setRulesIx,
  upgradeForkTestEngine,
} from './__tests__/test-policy-engine.ts'
import { poolGroupRecordTableAddresses } from './accounts.ts'
import { simulateProviderSends } from './operations/provider-sends.ts'
import { allRoles, setGroupRolesOnFork } from './roles.test.helpers.ts'
import type { PoolGroupLaneKey, PoolGroupPolicyEngine } from './types.ts'
import type { PoolGroupProviderSend, PoolGroupTypeSource } from './write-types.ts'

const PORT = 18_957
const PROGRAM = POOL_GROUPS_PROGRAM.toBase58()
const G2 = FORK_FIXTURE_GROUPS[0]!.toBase58()
const SEPOLIA = networkInfo('ethereum-testnet-sepolia').chainSelector
const PROVIDED = Buffer.alloc(32, 0xcd)
/** SPL Memo v2: executable on Devnet, not a deny-listed engine program. */
const MEMO_PROGRAM = 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr'
const id = (l: PoolGroupLaneKey) => `${l.tokenAddress}:${l.remoteChainSelector}`

/** The additional pool data of long-format pool data (`abi.encode(uint256, bytes, bytes)`). */
const additionalOf = (destPoolData: string) =>
  hexlify(
    AbiCoder.defaultAbiCoder().decode(['uint256', 'bytes', 'bytes'], getBytes(destPoolData))[2],
  )

describe(
  'pool-data provider (2h group 4, binary T and the test engine, Devnet fork)',
  {
    skip: !isSurfpoolAvailable() || !has2hBinary() || !hasTestEngineBinary(),
    timeout: 1_800_000,
  },
  () => {
    const fork: { surfpool?: SurfpoolInstance; connection?: Connection } = {}
    let chain: SolanaChain
    let cct: SolanaTokenManager
    let getChain: ChainGetter
    const key = Keypair.generate()
    const wallet = () => new AnchorWallet(key)
    const payer = key.publicKey.toBase58()
    const ref = { poolProgramAddress: PROGRAM, poolGroupAddress: G2 }
    const rulesId = Keypair.generate().publicKey
    const rules = rulesAddress(rulesId)
    let L1: PoolGroupLaneKey
    let L2: PoolGroupLaneKey
    /** Prepared before the provider is on: a UID on L1, L2's SECURITY back to the default. */
    let uidOnL1: TransactionInstruction[]
    let backL2: TransactionInstruction[]
    /** L2's sources as the fixture has them, with SECURITY from `security`. */
    const typeSourceWith = (security: 'inline' | 'default'): PoolGroupTypeSource => ({
      connection: { kind: 'inline' },
      remotePool: { kind: 'inline' },
      fee: { kind: 'default' },
      destOverhead: { kind: 'default' },
      rateLimit: { kind: 'default' },
      security: { kind: security },
    })
    const pauseL1 = async (paused: boolean) => {
      fresh()
      await cct.setPoolGroupLanePause({
        ...ref,
        tokenAddress: L1.tokenAddress,
        remoteChainSelectors: [SEPOLIA],
        pausedOutbound: paused,
        pausedInbound: paused,
        getChain,
        wallet: wallet(),
      })
    }
    const uidWrite = () => {
      fresh()
      return cct.generateUnsignedSetPoolGroupLanePoolData({
        poolProgramAddress: PROGRAM,
        ...L1,
        poolDataFormat: 'long',
        uid: `0x${'ab'.repeat(32)}`,
        getChain,
        payer,
      })
    }
    const assignL2 = (security: 'inline' | 'default') => {
      fresh()
      return cct.generateUnsignedAssignPoolGroupLanePolicies({
        ...ref,
        remoteChainSelector: SEPOLIA,
        tokenAddresses: [L2.tokenAddress],
        typeSource: typeSourceWith(security),
        confirmCCVChanges: [L2],
        getChain,
        payer,
      })
    }

    const fresh = () => {
      chain = new SolanaChain(
        new Connection(fork.connection!.rpcEndpoint, 'confirmed'),
        networkInfo('solana-devnet'),
        { apiClient: null },
      )
      cct = SolanaTokenManager.fromChain(chain)
    }
    const engine = (provides: boolean, ...extra: PublicKey[]): PoolGroupPolicyEngine => ({
      program: TEST_POLICY_ENGINE.toBase58(),
      staticAccounts: [rules, ...extra].map(String),
      writableStatics: [],
      onSend: true,
      onReceive: true,
      providesPoolData: provides,
    })
    const provide = (p: TestRulesProvider) =>
      sendIxs(fork.connection!, [key], setProviderIx(key.publicKey, rules, p))
    /** One simulated send of 1 unit on `lane`, with `prelude` before it. */
    const send = async (
      lane: PoolGroupLaneKey,
      prelude: TransactionInstruction[] = [],
    ): Promise<PoolGroupProviderSend> => {
      fresh()
      const [r] = await simulateProviderSends(
        chain,
        POOL_GROUPS_PROGRAM,
        [lane],
        { instructions: prelude },
        key.publicKey,
      )
      return r!
    }
    const setEngine = (e: PoolGroupPolicyEngine, extra: Record<string, unknown> = {}) => {
      fresh()
      return cct.setPoolGroupPolicyEngine({
        ...ref,
        engine: e,
        getChain,
        wallet: wallet(),
        ...extra,
      })
    }

    before(async () => {
      const started = await startFork({ upstreamUrl: rpcEndpoint('RPC_SOLANA_DEVNET'), port: PORT })
      Object.assign(fork, started)
      try {
        fresh()
        await forkTo2h(chain)
        await started.connection.confirmTransaction(
          await started.connection.requestAirdrop(key.publicKey, 100 * LAMPORTS_PER_SOL),
          'confirmed',
        )
        await setGroupRolesOnFork(
          started.connection,
          new PublicKey(G2),
          allRoles(key.publicKey),
          key.publicKey,
        )
        const engineUpgrade = await upgradeForkTestEngine(started.connection)
        console.log(
          `test engine: ${engineUpgrade.method}, sha256 ${engineUpgrade.sha256.slice(0, 12)}…`,
        )
        await sendIxs(
          started.connection,
          [key],
          initRulesIx(key.publicKey, rulesId, {
            poolProgram: POOL_GROUPS_PROGRAM,
            group: new PublicKey(G2),
          }),
        )
        const sepolia = await EVMChain.fromUrl(await reachableRpcEndpoint('RPC_SEPOLIA'))
        getChain = (selector) =>
          selector === SEPOLIA
            ? Promise.resolve(sepolia)
            : Promise.reject(
                new CCTParamsInvalidError('test', 'getChain', `no RPC for ${selector}`),
              )
        fresh()
        const lanes = (await cct.getPoolGroupLanes(ref)).filter(
          (l) => l.remoteChainSelector === SEPOLIA && !l.pausedOutbound,
        )
        const pick = (format: 'long' | 'legacy') => {
          const l = lanes.find(
            (x) => x.poolDataFormat === format && x.typeSource?.security.kind === 'default',
          )
          assert.ok(l, `G2 has a live ${format} Sepolia lane drawing SECURITY from the default`)
          return { tokenAddress: l.tokenAddress, remoteChainSelector: SEPOLIA }
        }
        L1 = pick('long')
        L2 = pick('legacy')
        // the record draws SECURITY from the default (the engine target); 224 B of pool data need
        // a destination bytes overhead above the record's 192
        const record = await cct.getPoolGroupChain({ ...ref, remoteChainSelector: SEPOLIA })
        assert.ok(record.inheritsDefault.includes('security'))
        await cct.setPoolGroupChainPolicy({
          ...ref,
          remoteChainSelector: SEPOLIA,
          section: { recordType: 'destOverhead', destGasOverhead: 200_000, destBytesOverhead: 256 },
          ...(record.inheritsDefault.includes('fee') && {
            detachFromPoolGroupDefault: true,
          }),
          getChain,
          wallet: wallet(),
        })
      } catch (err) {
        await stopFork(fork)
        throw err
      }
    })
    after(() => stopFork(fork))

    it('an engine without the provider bit: its return data is ignored (192 B, the controls send ok)', async () => {
      await provide({ providePoolData: PROVIDED })
      const r = await setEngine(engine(false))
      assert.deepEqual(r.providerLanes, [])
      for (const lane of [L1, L2]) {
        const s = await send(lane)
        assert.equal(s.outcome, 'ok', `${id(lane)}: ${s.error ?? ''}`)
      }
      const s = await send(L1)
      assert.equal(getBytes(s.destPoolData!).length, 192)
      assert.equal(additionalOf(s.destPoolData!), '0x')
    })

    it('M4: the provider turned on is refused while a live legacy lane would fail; refused without the exact acknowledgement; lands with it, simulateProviderSends reporting the data', async () => {
      // L2 sends legacy: the provider would fail its every send (ProviderRequiresLongPoolData)
      await assert.rejects(
        setEngine(engine(true), { confirmProvider: true }),
        (e: unknown) =>
          e instanceof CCTParamsInvalidError &&
          e.message.includes(L2.tokenAddress) &&
          /ProviderRequiresLongPoolData|long/.test(e.message),
      )
      // L2's SECURITY moves inline (out of the default); its way back is prepared while the
      // provider is off, as is a UID on L1 (on the paused lane: the live check reads no remote
      // UID there)
      fresh()
      await cct.assignPoolGroupLanePolicies({
        ...ref,
        remoteChainSelector: SEPOLIA,
        tokenAddresses: [L2.tokenAddress],
        typeSource: typeSourceWith('inline'),
        confirmCCVChanges: [L2],
        getChain,
        wallet: wallet(),
      })
      fresh()
      assert.equal(
        (await cct.getPoolGroupLane({ poolProgramAddress: PROGRAM, ...L2 })).typeSource?.security
          .kind,
        'inline',
      )
      backL2 = (await assignL2('default')).transactions.flatMap((t) => t.instructions)
      await pauseL1(true)
      uidOnL1 = (await uidWrite()).transactions.flatMap((t) => t.instructions)
      await pauseL1(false)
      // the acknowledgement is exact: none, and one lane too many, are refused
      let listed: PoolGroupLaneKey[] = []
      await assert.rejects(setEngine(engine(true)), (e: unknown) => {
        if (!(e instanceof CCTParamsInvalidError) || e.context.param !== 'acknowledgeProviderLanes')
          return false
        listed = e.context.lanes as PoolGroupLaneKey[]
        return /EnginePoolDataMissing/.test(e.message)
      })
      assert.deepEqual(listed.map(id), [id(L1)])
      await assert.rejects(
        setEngine(engine(true), { acknowledgeProviderLanes: [L1, L2] }),
        (e: unknown) => e instanceof CCTParamsInvalidError && /the list is exact/.test(e.message),
      )
      // S9e review M2: the caller's record table compiles the simulated sends too
      const table = await createForkLookupTable(
        fork.connection!,
        key,
        poolGroupRecordTableAddresses(POOL_GROUPS_PROGRAM, new PublicKey(G2), [SEPOLIA], []),
      )
      fresh()
      const preludeTables: number[] = []
      const simulate = chain.simulateLockOrBurn.bind(chain)
      chain.simulateLockOrBurn = (opts) => {
        preludeTables.push(opts.prelude?.lookupTables?.length ?? 0)
        return simulate(opts)
      }
      const on = await cct.setPoolGroupPolicyEngine({
        ...ref,
        engine: engine(true),
        getChain,
        wallet: wallet(),
        acknowledgeProviderLanes: [L1],
        simulateProviderSends: true,
        budget: { lookupTableAddresses: [table.toBase58()] },
      })
      assert.deepEqual(preludeTables, [1], 'the send simulated with the record table')
      assert.deepEqual(on.providerLanes.map(id), [id(L1)])
      assert.equal(on.detached, false, 'the same engine instance: no detach')
      assert.equal(on.providerSends?.length, 1)
      assert.equal(on.providerSends![0]!.outcome, 'ok', on.providerSends![0]!.error ?? '')
      assert.equal(additionalOf(on.providerSends![0]!.destPoolData!), hexlify(PROVIDED))
    })

    it('the send carries the answer after the 0x01 marker (224 B); the marker alone is empty data (192 B)', async () => {
      let s = await send(L1)
      assert.equal(s.outcome, 'ok', s.error ?? '')
      assert.equal(getBytes(s.destPoolData!).length, 224)
      assert.equal(additionalOf(s.destPoolData!), hexlify(PROVIDED))
      await provide({ providePoolData: Buffer.alloc(0) })
      s = await send(L1)
      assert.equal(s.outcome, 'ok', s.error ?? '')
      assert.equal(getBytes(s.destPoolData!).length, 192)
      assert.equal(additionalOf(s.destPoolData!), '0x')
      await provide({ providePoolData: PROVIDED })
    })

    it('no return data, data without the marker and erased return data fail EnginePoolDataMissing; return data from another program fails EnginePoolDataInvalid', async () => {
      await provide({})
      assert.deepEqual(await send(L1), {
        ...L1,
        outcome: 'refused',
        error: 'EnginePoolDataMissing',
      })
      await provide({ providePoolData: PROVIDED, omitMarker: true })
      assert.deepEqual(await send(L1), {
        ...L1,
        outcome: 'refused',
        error: 'EnginePoolDataMissing',
      })
      // erase: the engine calls itself after setting its data (the engine program a static)
      await provide({ providePoolData: PROVIDED })
      let r = await setEngine(engine(true, TEST_POLICY_ENGINE), { confirmProvider: true })
      assert.equal(r.detached, true, 'other statics: another engine instance, detached')
      await provide({ providePoolData: PROVIDED, eraseReturnData: true })
      assert.deepEqual(await send(L1), {
        ...L1,
        outcome: 'refused',
        error: 'EnginePoolDataMissing',
      })
      // foreign: the engine calls the token program on the mint (statics 2 and 3)
      const mint = new PublicKey(L1.tokenAddress)
      const tokenProgram = (await fork.connection!.getAccountInfo(mint))!.owner
      r = await setEngine(engine(true, tokenProgram, mint), { confirmProvider: true })
      await provide({ providePoolData: PROVIDED, foreignReturnData: true })
      assert.deepEqual(await send(L1), {
        ...L1,
        outcome: 'refused',
        error: 'EnginePoolDataInvalid',
      })
      await provide({ providePoolData: PROVIDED })
      r = await setEngine(engine(true), { confirmProvider: true })
      assert.equal((await send(L1)).outcome, 'ok')
    })

    it('a same-instance config change (the provider bit) keeps the engine attached: the rules fail every detach, and the write lands (detached: false)', async () => {
      await sendIxs(
        fork.connection!,
        [key],
        setRulesIx(key.publicKey, rules, {
          poolProgram: POOL_GROUPS_PROGRAM,
          group: new PublicKey(G2),
          failDetach: true,
        }),
      )
      const off = await setEngine(engine(false))
      assert.equal(off.detached, false)
      const on = await setEngine(engine(true), { acknowledgeProviderLanes: [L1] })
      assert.equal(on.detached, false)
      assert.equal((await send(L1)).outcome, 'ok')
      await sendIxs(
        fork.connection!,
        [key],
        setRulesIx(key.publicKey, rules, {
          poolProgram: POOL_GROUPS_PROGRAM,
          group: new PublicKey(G2),
        }),
      )
    })

    it('UID and legacy rules: the op refuses a UID on a provider lane and a legacy lane back on the provider; the program refuses both at send', async () => {
      // the program first: each write prepared while the provider was off, then the send
      const uid = await send(L1, uidOnL1)
      console.log('UID then send:', uid)
      assert.notEqual(uid.outcome, 'ok')
      assert.match(uid.error ?? '', /AdditionalPoolDataConflict|0x180b|6155/)
      const legacy = await send(L2, backL2)
      console.log('L2 back on the default, then send:', legacy)
      assert.notEqual(legacy.outcome, 'ok')
      assert.match(legacy.error ?? '', /ProviderRequiresLongPoolData|0x180c|6156/)
      // the op: L2 back on the default
      await assert.rejects(assignL2('default'), (e: unknown) => {
        console.log('assign L2 back (op):', e instanceof Error ? e.message : e)
        return e instanceof CCTParamsInvalidError && /ProviderRequiresLongPoolData/.test(e.message)
      })
      // the op: a UID on L1 (paused, so only the provider rule can refuse it)
      await pauseL1(true)
      await assert.rejects(uidWrite(), (e: unknown) => {
        console.log('UID on L1 (op):', e instanceof Error ? e.message : e)
        return e instanceof CCTParamsInvalidError && /AdditionalPoolDataConflict/.test(e.message)
      })
    })

    it("the lock budget: a swap with detach at a named policy's 48-record default is refused by the op before any send, with the program's count and the fixes", async () => {
      fresh()
      const { group, selectors } = await createForkGroup48(cct, PROGRAM, wallet())
      const gref = { poolProgramAddress: PROGRAM, poolGroupAddress: group }
      fresh()
      const { policyId } = await cct.createPoolGroupPolicy({
        ...gref,
        recordTypes: ['security'],
        wallet: wallet(),
      })
      for (const remoteChainSelector of selectors) {
        fresh()
        await cct.initPoolGroupPolicyChainRecord({
          ...gref,
          policyId,
          remoteChainSelector,
          wallet: wallet(),
        })
      }
      const table = await createForkLookupTable(
        fork.connection!,
        key,
        poolGroupRecordTableAddresses(POOL_GROUPS_PROGRAM, new PublicKey(group), selectors, [
          { policyId, selectors },
        ]),
      )
      const rulesB = Keypair.generate().publicKey
      await sendIxs(
        fork.connection!,
        [key],
        initRulesIx(key.publicKey, rulesB, {
          poolProgram: POOL_GROUPS_PROGRAM,
          group: new PublicKey(group),
        }),
      )
      // engine A (4 statics) attached on the policy default
      const a: PoolGroupPolicyEngine = {
        program: TEST_POLICY_ENGINE.toBase58(),
        staticAccounts: [
          rulesAddress(rulesB),
          SYSVAR_RENT_PUBKEY,
          SYSVAR_CLOCK_PUBKEY,
          SystemProgram.programId,
        ].map(String),
        writableStatics: [],
        onSend: true,
        onReceive: true,
      }
      fresh()
      const attached = await cct.setPoolGroupPolicyEngine({
        ...gref,
        policyId,
        engine: a,
        budget: { lookupTableAddresses: [table.toBase58()] },
        wallet: wallet(),
      })
      assert.equal(attached.detached, false)
      // engine B: another program and 4 other statics, detaching A: 4 + 48 + 1 + 10 + 1 = 64 by
      // the program's count, plus the policy account the SDK passes
      const b: PoolGroupPolicyEngine = {
        // another executable program the pool allows as an engine (the op refuses before any send)
        program: MEMO_PROGRAM,
        staticAccounts: [0, 1, 2, 3].map(() => Keypair.generate().publicKey.toBase58()),
        writableStatics: [],
        onSend: true,
        onReceive: true,
      }
      fresh()
      let refusal = ''
      await assert.rejects(
        cct.generateUnsignedSetPoolGroupPolicyEngine({
          ...gref,
          policyId,
          engine: b,
          budget: { lookupTableAddresses: [table.toBase58()] },
          payer,
        }),
        (e: unknown) => {
          if (!(e instanceof CCTParamsInvalidError) || e.context.param !== 'skipDetach')
            return false
          refusal = e.message
          return true
        },
      )
      console.log('lock budget refusal:', refusal)
      assert.match(refusal, /EngineSwapTooManyAccounts/)
      assert.match(refusal, /the program counts (6[5-9]|[7-9]\d)/)
      assert.match(refusal, /skipDetach: true/)
      assert.match(refusal, /engine: null/)
    })
  },
)
