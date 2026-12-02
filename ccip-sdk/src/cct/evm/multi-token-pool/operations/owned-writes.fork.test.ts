/**
 * Owner-gated MTTP writes (the pool, a policy store, the hooks) end to end on anvil forks: Sepolia for
 * the live mttp-core pool and its stores, Fuji for the live hook contracts. Every owner is read from
 * chain and impersonated; nothing is hardcoded but the targets.
 */

import assert from 'node:assert/strict'
import { execSync } from 'node:child_process'
import { Console } from 'node:console'
import { type AddressInfo, createServer } from 'node:net'
import { after, before, describe, it } from 'node:test'

import {
  type JsonRpcProvider,
  Contract,
  Interface,
  Wallet,
  ZeroAddress,
  ZeroHash,
  getAddress,
  toBeHex,
  zeroPadValue,
} from 'ethers'
import { Instance } from 'prool'

import { type RpcEnvName, rpcEndpoint } from '../../../../../../scripts/test-endpoints.ts'
import type { ChainGetter } from '../../../../chain.ts'
import Router_ABI from '../../../../evm/abi/Router.ts'
import {
  forkProvider,
  rejectionOf,
  withForkRetry,
} from '../../../../evm/fork-retry.test.helpers.ts'
import { EVMChain } from '../../../../evm/index.ts'
import { CCTParamsInvalidError, CCTTxNotConfirmedError } from '../../../errors.ts'
import type { MultiTokenPoolLaneFinding } from '../../../multi-token-pool.ts'
import { EVMTokenManager } from '../../index.ts'
import { GetMultiTokenPoolHooksState } from '../../multi-token-pool-hooks/operations/get-multi-token-pool-hooks-state.ts'
import {
  ApplyMultiTokenPoolHooksAllowlistUpdates,
  SetMultiTokenPoolHooksBlocklist,
  SetMultiTokenPoolHooksPolicyEngine,
} from '../../multi-token-pool-hooks/operations/hooks-config-writes.ts'
import { UpdateMultiTokenPoolHooksAuthorizedCallers } from '../../multi-token-pool-hooks/operations/update-multi-token-pool-hooks-authorized-callers.ts'
import { UpdatePolicyStoreAuthorizedCallers } from '../../policy-store/operations/update-policy-store-authorized-callers.ts'
import {
  mined as minedOn,
  mttpForkOptions,
} from '../../pool-config-manager/operations/fork.test.helpers.ts'
import { readOwnership } from '../contracts.ts'
import { GetMultiTokenPoolStack } from './get-multi-token-pool-stack.ts'
import { GetMultiTokenPoolState } from './get-multi-token-pool-state.ts'
import {
  AcceptMultiTokenPoolHooksOwnership,
  AcceptMultiTokenPoolOwnership,
  AcceptPolicyStoreOwnership,
  TransferMultiTokenPoolHooksOwnership,
  TransferMultiTokenPoolOwnership,
  TransferPolicyStoreOwnership,
} from './ownership-writes.ts'
import { SetMultiTokenPoolRouter } from './set-multi-token-pool-router.ts'
import { SetPoolConfigManager } from './set-pool-config-manager.ts'

/** A port the OS reports free right now (the fork binds it immediately after). */
async function freePort(): Promise<number> {
  const server = createServer()
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  await new Promise((resolve) => server.close(resolve))
  return port
}

function isAnvilAvailable(): boolean {
  try {
    execSync('anvil --version', { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}
const skip = !!process.env.SKIP_INTEGRATION_TESTS || !isAnvilAvailable()
const testLogger = new Console(process.stdout, process.stderr)

const CORE_POOL = '0x91b33bfc6B7E4ee5511BB654e9f93b6d3e72671b' // mttp-core, Sepolia
/** The mttp-core token whose Sepolia lane to Fuji resolves a hook (the E8 live finding). */
const HOOKED_TOKEN = getAddress('0x42F4acF3Aef15CfC4E419aA4c4838EfbDef891b2')
const FUJI_HOOKS = getAddress('0xcfd121c8801f70eda03ff03b6cf11fe51b2da603') // MultiTokenPoolHooks
const FUJI_BLOCKLIST_HOOKS = getAddress('0xac2252c295a9a7c49f50702de2a09e67876a993b')

/** An anvil fork of `rpc` on a free port, with its chain. */
async function fork(rpc: RpcEnvName, chainId: number) {
  const instance = Instance.anvil(
    {
      forkUrl: rpcEndpoint(rpc),
      chainId,
      port: await freePort(),
      ...mttpForkOptions(rpc),
    },
    {},
  )
  await instance.start()
  const provider = await forkProvider(instance, { logger: testLogger })
  const chain = await EVMChain.fromProvider(provider, { apiClient: null, logger: testLogger })
  return { instance, provider, chain }
}

/** Funds and impersonates `account` on a fork, and returns its signer. */
async function impersonate(provider: JsonRpcProvider, account: string) {
  await provider.send('anvil_impersonateAccount', [account])
  await provider.send('anvil_setBalance', [account, '0x56BC75E2D63100000'])
  return provider.getSigner(account)
}

describe('MTTP owner-gated writes (Sepolia and Fuji forks)', { skip, timeout: 900_000 }, () => {
  let sepolia: Awaited<ReturnType<typeof fork>>
  let fuji: Awaited<ReturnType<typeof fork>>
  let store: string
  const newOwner = Wallet.createRandom().address

  before(async () => {
    ;[sepolia, fuji] = await Promise.all([fork('RPC_SEPOLIA', 11155111), fork('RPC_FUJI', 43113)])
    const stack = await withForkRetry(() =>
      new GetMultiTokenPoolStack().query(sepolia.chain, { poolAddress: CORE_POOL }),
    )
    store = stack.policyStores.ConnectionPolicyStore.address
  })

  after(async () => {
    for (const f of [sepolia, fuji] as (typeof sepolia | undefined)[]) {
      f?.chain.provider.destroy()
      await f?.instance.stop()
    }
  })

  const mined = async (provider: JsonRpcProvider, write: Promise<{ hash: string }>) =>
    assert.equal(await minedOn(provider, write), 1)

  /** Transfers `target` to a fresh account, accepts as it, and checks both steps on chain. */
  async function roundTrip(
    f: Awaited<ReturnType<typeof fork>>,
    target: string,
    transfer: (wallet: Awaited<ReturnType<typeof impersonate>>) => Promise<{ hash: string }>,
    accept: (wallet: Awaited<ReturnType<typeof impersonate>>) => Promise<{ hash: string }>,
  ) {
    const { owner } = await withForkRetry(() => readOwnership(f.chain, target))
    await mined(f.provider, transfer(await impersonate(f.provider, owner)))
    assert.deepEqual(await withForkRetry(() => readOwnership(f.chain, target)), {
      owner,
      pendingOwner: newOwner,
    })
    await mined(f.provider, accept(await impersonate(f.provider, newOwner)))
    assert.deepEqual(await withForkRetry(() => readOwnership(f.chain, target)), {
      owner: newOwner,
      pendingOwner: null,
    })
    return owner
  }

  /**
   * A second pool on Sepolia: mttp-core's code on a fresh address with its first 32 storage slots
   * (owner, Router, PCM), so it shares mttp-core's PCM; `pcm`, when given, replaces that slot.
   * Returns the clone and the slot that holds its PCM.
   */
  const corePoolClone = async (pcm?: string) => {
    let pcmSlot = -1
    const clone = Wallet.createRandom().address
    await sepolia.provider.send('anvil_setCode', [clone, await sepolia.provider.getCode(CORE_POOL)])
    const { poolConfigManager } = await withForkRetry(() =>
      new GetMultiTokenPoolState().query(sepolia.chain, { poolAddress: CORE_POOL }),
    )
    for (let slot = 0; slot < 32; slot++) {
      let value = await sepolia.provider.getStorage(CORE_POOL, slot)
      if (value === zeroPadValue(poolConfigManager.toLowerCase(), 32)) {
        pcmSlot = slot
        if (pcm) value = zeroPadValue(pcm.toLowerCase(), 32)
      }
      if (value !== ZeroHash)
        await sepolia.provider.send('anvil_setStorageAt', [clone, toBeHex(slot, 32), value])
    }
    assert.ok(pcmSlot >= 0, 'the PCM slot is among the first 32')
    return { pool: getAddress(clone), pcmSlot }
  }

  /**
   * Sets the Fuji peer's record (its lane → Sepolia) of an mttp-core token's lane to Fuji: its gas
   * runs the Sepolia release, so it must carry a Sepolia hook (A26). The Fuji PCM admin holds
   * CONFIG_ROLE.
   */
  const raiseFujiRecord = async (sepoliaToken: string, destGasOverhead: number) => {
    const FUJI = 14767482510784806043n
    const getChain: ChainGetter = async (selector) =>
      BigInt(selector) === FUJI ? fuji.chain : sepolia.chain
    const { lane } = await withForkRetry(() =>
      EVMTokenManager.fromChain(sepolia.chain).checkMultiTokenPoolLane({
        poolAddress: CORE_POOL,
        tokenAddress: sepoliaToken,
        remoteChainSelector: FUJI,
        getChain,
      }),
    )
    const fujiCct = EVMTokenManager.fromChain(fuji.chain)
    const fujiPool = lane.remotePools[0]!.address
    const fujiLane = {
      tokenAddress: lane.remoteToken!,
      remoteChainSelector: sepolia.chain.network.chainSelector,
    }
    const { poolConfigManager } = await withForkRetry(() =>
      new GetMultiTokenPoolStack().query(fuji.chain, { poolAddress: fujiPool }),
    )
    const [fee] = await withForkRetry(() =>
      fujiCct.getMultiTokenPoolLaneTokenTransferFeeConfigs({
        poolAddress: fujiPool,
        lanes: [fujiLane],
      }),
    )
    if (fee!.destGasOverhead >= destGasOverhead) return
    await mined(
      fuji.provider,
      fujiCct.applyMultiTokenPoolInlineDestOverheadConfigUpdates({
        poolAddress: fujiPool,
        set: [
          {
            ...fujiLane,
            destOverheadConfig: { destGasOverhead, destBytesOverhead: fee!.destBytesOverhead },
          },
        ],
        getChain,
        wallet: await impersonate(fuji.provider, poolConfigManager.defaultAdmin),
      }),
    )
  }

  it('moves the pool through transfer and accept', async () => {
    const transfer = new TransferMultiTokenPoolOwnership()
    const accept = new AcceptMultiTokenPoolOwnership()
    const previous = await roundTrip(
      sepolia,
      CORE_POOL,
      (wallet) => transfer.execute(sepolia.chain, { poolAddress: CORE_POOL, newOwner, wallet }),
      (wallet) => accept.execute(sepolia.chain, { poolAddress: CORE_POOL, wallet }),
    )
    // the old owner can no longer propose
    const refusal = await withForkRetry(() =>
      rejectionOf(
        transfer.generate(sepolia.chain, {
          poolAddress: CORE_POOL,
          newOwner: previous,
          sender: previous,
        }),
        'expected a refusal',
      ),
    )
    assert.ok(refusal instanceof CCTParamsInvalidError)
    assert.equal(refusal.context.param, 'newOwner')
  })

  it('moves a policy store through transfer and accept', async () => {
    await roundTrip(
      sepolia,
      store,
      (wallet) =>
        new TransferPolicyStoreOwnership().execute(sepolia.chain, {
          policyStore: store,
          newOwner,
          wallet,
        }),
      (wallet) =>
        new AcceptPolicyStoreOwnership().execute(sepolia.chain, { policyStore: store, wallet }),
    )
  })

  for (const hooks of [FUJI_HOOKS, FUJI_BLOCKLIST_HOOKS])
    it(`moves hook contract ${hooks} through transfer and accept`, async () => {
      await roundTrip(
        fuji,
        hooks,
        (wallet) =>
          new TransferMultiTokenPoolHooksOwnership().execute(fuji.chain, {
            hooks,
            newOwner,
            wallet,
          }),
        (wallet) => new AcceptMultiTokenPoolHooksOwnership().execute(fuji.chain, { hooks, wallet }),
      )
    })

  it('refuses an accept by anyone but the pending owner', async () => {
    const { owner } = await withForkRetry(() => readOwnership(sepolia.chain, CORE_POOL))
    const refusal = await withForkRetry(() =>
      rejectionOf(
        new AcceptMultiTokenPoolOwnership().generate(sepolia.chain, {
          poolAddress: CORE_POOL,
          sender: owner,
        }),
        'expected a refusal',
      ),
    )
    assert.ok(refusal instanceof CCTParamsInvalidError)
    assert.match(String(refusal.context.reason), /no ownership transfer is pending/)
  })

  describe('hook settings (Fuji)', () => {
    const state = (hooks: string) =>
      withForkRetry(() => new GetMultiTokenPoolHooksState().query(fuji.chain, { hooks }))
    const ownerWallet = async (hooks: string) =>
      impersonate(
        fuji.provider,
        (await withForkRetry(() => readOwnership(fuji.chain, hooks))).owner,
      )
    const refusal = (build: () => Promise<unknown>) =>
      withForkRetry(() => rejectionOf(build(), 'expected a refusal'))

    it('adds and removes an allowlisted sender', async (t) => {
      if (!(await state(FUJI_HOOKS)).allowlistEnabled)
        return t.skip('hooks built without an allowlist')
      const sender = Wallet.createRandom().address
      const op = new ApplyMultiTokenPoolHooksAllowlistUpdates()
      await mined(
        fuji.provider,
        op.execute(fuji.chain, {
          hooks: FUJI_HOOKS,
          adds: [sender],
          wallet: await ownerWallet(FUJI_HOOKS),
        }),
      )
      assert.ok((await state(FUJI_HOOKS)).allowlist.includes(getAddress(sender)))
      // adding it again changes nothing: refused, as main's applyAllowlistUpdates
      const again = await refusal(() =>
        op.generate(fuji.chain, { hooks: FUJI_HOOKS, adds: [sender] }),
      )
      assert.ok(again instanceof CCTParamsInvalidError && again.context.param === 'adds')
      await mined(
        fuji.provider,
        op.execute(fuji.chain, {
          hooks: FUJI_HOOKS,
          removes: [sender],
          wallet: await ownerWallet(FUJI_HOOKS),
        }),
      )
      assert.ok(!(await state(FUJI_HOOKS)).allowlist.includes(getAddress(sender)))
    })

    it('sets and clears the external blocklist; an EOA is refused before sending', async () => {
      const op = new SetMultiTokenPoolHooksBlocklist()
      const eoa = await refusal(() =>
        op.generate(fuji.chain, {
          hooks: FUJI_BLOCKLIST_HOOKS,
          blocklist: Wallet.createRandom().address,
        }),
      )
      assert.ok(eoa instanceof CCTParamsInvalidError && eoa.context.param === 'blocklist')
      // any contract with code passes the contract's own check (it is called only at transfer time)
      await mined(
        fuji.provider,
        op.execute(fuji.chain, {
          hooks: FUJI_BLOCKLIST_HOOKS,
          blocklist: FUJI_HOOKS,
          wallet: await ownerWallet(FUJI_BLOCKLIST_HOOKS),
        }),
      )
      assert.equal((await state(FUJI_BLOCKLIST_HOOKS)).blocklist, FUJI_HOOKS)
      await mined(
        fuji.provider,
        op.execute(fuji.chain, {
          hooks: FUJI_BLOCKLIST_HOOKS,
          blocklist: ZeroAddress,
          wallet: await ownerWallet(FUJI_BLOCKLIST_HOOKS),
        }),
      )
      assert.equal((await state(FUJI_BLOCKLIST_HOOKS)).blocklist, null)
    })

    it('refuses a policy engine that is an EOA, or that reverts attach() when simulated', async () => {
      const op = new SetMultiTokenPoolHooksPolicyEngine()
      const eoa = await refusal(() =>
        op.generate(fuji.chain, {
          hooks: FUJI_HOOKS,
          newPolicyEngine: Wallet.createRandom().address,
        }),
      )
      assert.ok(eoa instanceof CCTParamsInvalidError && eoa.context.param === 'newPolicyEngine')
      // a contract without attach(): the write reverts from the owner, named before any signature
      const { owner } = await withForkRetry(() => readOwnership(fuji.chain, FUJI_HOOKS))
      const reverted = await refusal(() =>
        op.generate(fuji.chain, {
          hooks: FUJI_HOOKS,
          newPolicyEngine: FUJI_BLOCKLIST_HOOKS,
          sender: owner,
        }),
      )
      assert.ok(reverted instanceof CCTParamsInvalidError)
      assert.equal(reverted.context.simulatedFrom, 'sender')
    })
  })

  it('refuses removing a pool from the hooks while it serves a lane on them; the check re-reads the lanes', async () => {
    // a live mttp-core lane (Sepolia → Fuji, inline records), and the Fuji hooks' code copied onto a
    // fresh Sepolia address (no MTTP hooks are deployed on Sepolia): owner set in its slot 1
    const token = getAddress('0x6377325E0D7F2E0D2Bc770860F0eB3B6c62F7cEd')
    const FUJI = 14767482510784806043n
    const config = '0x3F7Ba502948E1A74d2eF94908CA3e0Bb8f17C7Ca' // CONFIG_ROLE on mttp-core
    const pool = getAddress(CORE_POOL)
    const hooks = Wallet.createRandom().address
    const owner = Wallet.createRandom().address
    await sepolia.provider.send('anvil_setCode', [hooks, await fuji.provider.getCode(FUJI_HOOKS)])
    await sepolia.provider.send('anvil_setStorageAt', [
      hooks,
      toBeHex(1, 32),
      zeroPadValue(owner, 32),
    ])
    const cct = EVMTokenManager.fromChain(sepolia.chain)
    const getChain: ChainGetter = async (selector) =>
      BigInt(selector) === FUJI ? fuji.chain : sepolia.chain
    const callers = new UpdateMultiTokenPoolHooksAuthorizedCallers()
    await mined(
      sepolia.provider,
      callers.execute(sepolia.chain, {
        hooks,
        addedCallers: [pool],
        wallet: await impersonate(sepolia.provider, owner),
      }),
    )
    const lanes = [{ tokenAddress: token, remoteChainSelector: FUJI }]
    const [lane] = await withForkRetry(() =>
      cct.getMultiTokenPoolLaneVerifications({ poolAddress: pool, lanes }),
    )
    const security = (hook: string | null) => ({
      ...lanes[0]!,
      securityConfig: { outboundCCVs: lane!.outboundCCVs, inboundCCVs: lane!.inboundCCVs, hook },
    })
    const configWallet = await impersonate(sepolia.provider, config)
    const setSecurity = (hook: string | null) =>
      mined(
        sepolia.provider,
        cct.applyMultiTokenPoolInlineSecurityConfigUpdates({
          poolAddress: pool,
          set: [security(hook)],
          getChain,
          // a hook set or cleared on this live lane is a security change (D1), and a change of its
          // sender gate when the hooks enforce an allowlist (C-4): both confirmed here
          confirmSecurityChanges: lanes,
          confirmAllowListChanges: lanes,
          wallet: configWallet,
        }),
      )
    // a lane with a hook: its Sepolia release runs the hook under the Fuji record's gas, which must
    // carry it (300,000, A26); the Sepolia record carries the Fuji peer's own hook, so it goes first
    // (the Fuji write is judged against it)
    const { destOverhead } = await withForkRetry(() =>
      cct.getMultiTokenPoolInlineConfigs({ poolAddress: pool, tokenAddress: token }),
    )
    const overhead = destOverhead!.find((r) => r.remoteChainSelector === FUJI)!
    await mined(
      sepolia.provider,
      cct.applyMultiTokenPoolInlineDestOverheadConfigUpdates({
        poolAddress: pool,
        set: [
          {
            ...overhead,
            destOverheadConfig: { ...overhead.destOverheadConfig, destGasOverhead: 350_000 },
          },
        ],
        getChain,
        wallet: configWallet,
      }),
    )
    await raiseFujiRecord(token, 350_000)
    // C-4: no hook takes every sender; the copied hooks' gate differs when they enforce an
    // allowlist, refused under confirmSecurityChanges alone
    const gate = await withForkRetry(() =>
      new GetMultiTokenPoolHooksState().query(sepolia.chain, { hooks }),
    )
    const unconfirmedGate = await withForkRetry(() =>
      cct
        .generateUnsignedApplyMultiTokenPoolInlineSecurityConfigUpdates({
          poolAddress: pool,
          set: [security(hooks)],
          getChain,
          confirmSecurityChanges: lanes,
          sender: config,
        })
        .then(
          () => undefined,
          (e: unknown) => e,
        ),
    )
    if (gate.allowlistEnabled) {
      assert.ok(unconfirmedGate instanceof CCTParamsInvalidError, String(unconfirmedGate))
      const f = (unconfirmedGate.context.findings ?? []) as MultiTokenPoolLaneFinding[]
      assert.ok(
        f.some(
          (x) =>
            x.check === 'HOOK_CHANGED' &&
            x.severity === 'error' &&
            /gates senders differently from none: the allowlist goes disabled → enabled/.test(
              x.reason,
            ),
        ),
        JSON.stringify(f.map((x) => [x.check, x.severity])),
      )
    } else assert.equal(unconfirmedGate, undefined, 'a disabled list gates as no hook')
    await setSecurity(hooks)
    const remove = { hooks, removedCallers: [pool] }
    const refusal = await withForkRetry(() =>
      rejectionOf(callers.generate(sepolia.chain, remove), 'expected a refusal'),
    )
    assert.ok(refusal instanceof CCTParamsInvalidError)
    assert.equal(refusal.context.param, 'removedCallers[0]')
    assert.match(String(refusal.context.reason), new RegExp(`${token}:${FUJI}`))
    const proposal = await callers.generate(sepolia.chain, {
      ...remove,
      confirmClosing: lanes,
      sender: owner,
    })
    assert.deepEqual(proposal.snapshot.expected[`removed.${pool}.lanes`], [`${token}:${FUJI}`])
    const check = () =>
      withForkRetry(() =>
        cct.checkMultiTokenPoolSnapshot({
          snapshot: proposal.snapshot,
          transaction: proposal,
          sender: owner,
        }),
      )
    assert.deepEqual((await check()).changed, [])
    // the lane leaves the hooks: the proposal was judged on a lane it no longer stops
    await setSecurity(null)
    const stale = await check()
    assert.equal(stale.ok, false)
    assert.deepEqual(
      stale.changed.map((c) => c.path),
      [`removed.${pool}.lanes`],
    )
    // a lane on the hooks that the registry routes to another pool is not this pool's: removing it
    // needs no confirmation (E8 review M8)
    await setSecurity(hooks)
    const registry = await sepolia.chain.getTokenAdminRegistryFor(pool)
    const { administrator } = await sepolia.chain.getRegistryTokenConfig(registry, token)
    const tokenAdmin = await impersonate(sepolia.provider, administrator)
    const route = (to: string) =>
      mined(
        sepolia.provider,
        tokenAdmin.sendTransaction({
          to: registry,
          data: new Interface(['function setPool(address,address)']).encodeFunctionData('setPool', [
            token,
            to,
          ]),
        }),
      )
    await route((await corePoolClone()).pool)
    const elsewhere = await withForkRetry(() =>
      callers.generate(sepolia.chain, { ...remove, sender: owner }),
    )
    assert.deepEqual(elsewhere.snapshot.expected[`removed.${pool}.lanes`], [])
    await route(pool)
    await setSecurity(null)
  })
  it('refuses a store caller that is not its PCM, and removing the PCM a pool still serves through', async () => {
    const stack = await withForkRetry(() =>
      new GetMultiTokenPoolStack().query(sepolia.chain, { poolAddress: CORE_POOL }),
    )
    const pcm = stack.pool.poolConfigManager
    const op = new UpdatePolicyStoreAuthorizedCallers()
    const eoa = await withForkRetry(() =>
      rejectionOf(
        op.generate(sepolia.chain, {
          policyStore: store,
          addedCallers: [Wallet.createRandom().address],
        }),
        'expected a refusal',
      ),
    )
    assert.ok(eoa instanceof CCTParamsInvalidError)
    assert.equal(eoa.context.param, 'addedCallers[0]')
    const serving = await withForkRetry(() =>
      rejectionOf(
        op.generate(sepolia.chain, { policyStore: store, removedCallers: [pcm] }),
        'expected a refusal',
      ),
    )
    assert.ok(serving instanceof CCTParamsInvalidError)
    assert.equal(serving.context.param, 'removedCallers[0]')
    assert.match(String(serving.context.reason), new RegExp(getAddress(CORE_POOL)))
    const { owner } = await withForkRetry(() => readOwnership(sepolia.chain, store))
    const proposal = await op.generate(sepolia.chain, {
      policyStore: store,
      removedCallers: [pcm],
      confirmRemovingServingCallers: [pcm],
      sender: owner,
    })
    const check = await withForkRetry(() =>
      EVMTokenManager.fromChain(sepolia.chain).checkMultiTokenPoolSnapshot({
        snapshot: proposal.snapshot,
        transaction: proposal,
        sender: owner,
      }),
    )
    assert.deepEqual([check.ok, check.changed], [true, []])
  })
  it('setMultiTokenPoolRouter keeps every OffRamp, and runs the lane check on lanes a new OnRamp opens', async () => {
    const FUJI = 14767482510784806043n
    const cct = EVMTokenManager.fromChain(sepolia.chain)
    const getChain: ChainGetter = async (selector) =>
      BigInt(selector) === FUJI ? fuji.chain : sepolia.chain
    const state = await withForkRetry(() => cct.getMultiTokenPoolState({ poolAddress: CORE_POOL }))
    const live = state.router
    // the chains the pool serves, and the live Router's ramps for them
    const { tokens } = await withForkRetry(() =>
      cct.getMultiTokenPoolConfiguredTokens({ poolAddress: CORE_POOL }),
    )
    const configs = await withForkRetry(() =>
      cct.getMultiTokenPoolTokenConfigs({ poolAddress: CORE_POOL, tokenAddresses: tokens }),
    )
    const chains = [...new Set(configs.flatMap((c) => c.supportedChains))]
    assert.ok(chains.includes(FUJI))
    const ramps = await Promise.all(
      chains.map(async (c) => ({
        chain: c,
        onRamp: await sepolia.chain.getOnRampForRouter(live, c),
        offRamps: await sepolia.chain.getOffRampsForRouter(live, c),
      })),
    )
    /** The live Router's code on a fresh address, owned by a fresh account, with the given ramps. */
    const routerCopy = async (keepFujiOnRamp: boolean) => {
      const router = Wallet.createRandom().address
      const owner = Wallet.createRandom().address
      await sepolia.provider.send('anvil_setCode', [router, await sepolia.provider.getCode(live)])
      await sepolia.provider.send('anvil_setStorageAt', [
        router,
        toBeHex(0, 32),
        zeroPadValue(owner, 32),
      ])
      const wallet = await impersonate(sepolia.provider, owner)
      const iface = new Interface(Router_ABI)
      const data = iface.encodeFunctionData('applyRampUpdates', [
        ramps
          .filter((r) => keepFujiOnRamp || r.chain !== FUJI)
          .map((r) => ({ destChainSelector: r.chain, onRamp: r.onRamp })),
        [],
        ramps.flatMap((r) =>
          r.offRamps.map((offRamp) => ({ sourceChainSelector: r.chain, offRamp })),
        ),
      ])
      await mined(sepolia.provider, wallet.sendTransaction({ to: router, data }))
      return router
    }
    const op = new SetMultiTokenPoolRouter()
    const { owner } = await withForkRetry(() => readOwnership(sepolia.chain, CORE_POOL))
    const ownerWallet = await impersonate(sepolia.provider, owner)
    // a Router that lists none of the live OffRamps: refused
    const empty = Wallet.createRandom().address
    await sepolia.provider.send('anvil_setCode', [empty, await sepolia.provider.getCode(live)])
    const dropped = await withForkRetry(() =>
      rejectionOf(
        op.generate(sepolia.chain, { poolAddress: CORE_POOL, router: empty }),
        'expected a refusal',
      ),
    )
    assert.ok(dropped instanceof CCTParamsInvalidError)
    assert.match(String(dropped.context.reason), /does not list the OffRamps/)
    // a contract that is no Router: refused
    const notRouter = await withForkRetry(() =>
      rejectionOf(
        op.generate(sepolia.chain, { poolAddress: CORE_POOL, router: store }),
        'expected a refusal',
      ),
    )
    assert.ok(notRouter instanceof CCTParamsInvalidError && notRouter.context.param === 'router')
    // read before the switch: the stack read resolves the registry through the pool's Router
    const stack = await withForkRetry(() =>
      new GetMultiTokenPoolStack().query(sepolia.chain, { poolAddress: CORE_POOL }),
    )
    // M: every OffRamp, no OnRamp to Fuji. It closes Fuji outbound on every lane the pool serves
    // there (E8 review R2), so it is refused unless each lane is confirmed
    const m = await routerCopy(false)
    const toM = { poolAddress: CORE_POOL, router: m, getChain, sender: owner }
    const unconfirmed = await withForkRetry(() =>
      rejectionOf(op.generate(sepolia.chain, toM), 'expected a refusal'),
    )
    assert.ok(
      unconfirmed instanceof CCTParamsInvalidError &&
        unconfirmed.context.param === 'confirmClosing',
    )
    const closingKeys = unconfirmed.context.lanes as string[]
    assert.ok(closingKeys.length > 0 && closingKeys.every((k) => k.endsWith(`:${FUJI}`)))
    const confirmClosing = closingKeys.map((k) => {
      const [tokenAddress, c] = k.split(':')
      return { tokenAddress: tokenAddress!, remoteChainSelector: BigInt(c!) }
    })
    const closing = await withForkRetry(() =>
      op.generate(sepolia.chain, { ...toM, confirmClosing }),
    )
    assert.deepEqual(
      closing.closing!.map((l) => `${l.tokenAddress}:${l.remoteChainSelector}`).sort(),
      [...closingKeys].sort(),
    )
    assert.ok(closing.closing!.every((l) => l.directions.join() === 'outbound'))
    assert.equal(closing.affectedLanes.length, closingKeys.length)
    assert.equal(
      closing.warnings.filter((w) => w.check === 'LANE_CLOSED').length,
      closingKeys.length,
    )
    // the confirmation is sealed: the snapshot check re-judges the closure with it
    const closingCheck = await withForkRetry(() =>
      cct.checkMultiTokenPoolSnapshot({
        snapshot: closing.snapshot,
        transaction: closing,
        sender: owner,
        getChain,
      }),
    )
    assert.deepEqual([closingCheck.ok, closingCheck.changed], [true, []])
    await mined(
      sepolia.provider,
      op.execute(sepolia.chain, {
        poolAddress: CORE_POOL,
        router: m,
        getChain,
        confirmClosing,
        wallet: ownerWallet,
      }),
    )
    // with no OnRamp to Fuji on the pool's Router, the stack still reads: its registry is the PCM's,
    // the Router cross-check a warning
    const underM = await withForkRetry(() =>
      new GetMultiTokenPoolStack().query(sepolia.chain, { poolAddress: CORE_POOL }),
    )
    assert.equal(underM.pool.router, getAddress(m))
    assert.ok(
      underM.findings
        .filter((f) => f.check === 'TAR_MISMATCH')
        .every((f) => f.severity === 'warning'),
    )
    // N: the Fuji OnRamp back. With Fuji paused outbound first (the safe order), no lane goes live:
    // the switch builds, and the held lanes are warnings (E8 review R1)
    const n = await routerCopy(true)
    const toN = { poolAddress: CORE_POOL, router: n, getChain, sender: owner }
    const admin = await impersonate(sepolia.provider, stack.poolConfigManager.defaultAdmin)
    const fujiPause = {
      poolAddress: CORE_POOL,
      remoteChainSelectors: [FUJI],
      direction: 'outbound' as const,
      getChain,
    }
    await mined(sepolia.provider, cct.pauseMultiTokenPoolChains({ ...fujiPause, wallet: admin }))
    const held = await withForkRetry(() => op.generate(sepolia.chain, toN))
    assert.deepEqual(held.goingLive, [])
    assert.ok(
      held.warnings.some((w) => w.check === 'LANE_PAUSED' && w.remoteChainSelector === FUJI),
    )
    // the live finding (E8 review M6): the Sepolia hook of 0x42F4… runs in the Sepolia release, under
    // the Fuji record's gas (since raised live to 300,000; set back to 200,000 here)
    const hookedLane = () =>
      withForkRetry(() =>
        cct.checkMultiTokenPoolLane({
          poolAddress: CORE_POOL,
          tokenAddress: HOOKED_TOKEN,
          remoteChainSelector: FUJI,
          getChain,
        }),
      )
    const inboundGas = (findings: MultiTokenPoolLaneFinding[]) =>
      findings.filter(
        (f) =>
          f.check === 'DEST_GAS_OVERHEAD_TOO_LOW' &&
          /remote lane back's destGasOverhead/.test(f.reason),
      )
    const { lane: sepoliaLane } = await hookedLane()
    const fujiCct = EVMTokenManager.fromChain(fuji.chain)
    const fujiPool = sepoliaLane.remotePools[0]!.address
    const fujiToken = sepoliaLane.remoteToken!
    const SEPOLIA = sepolia.chain.network.chainSelector
    const fujiStack = await withForkRetry(() =>
      new GetMultiTokenPoolStack().query(fuji.chain, { poolAddress: fujiPool }),
    )
    const fujiAdminAddress = fujiStack.poolConfigManager.defaultAdmin
    const fujiAdmin = await impersonate(fuji.provider, fujiAdminAddress)
    // the Fuji PCM admin holds CONFIG_ROLE (the record writes' gate)
    const [fujiFee] = await withForkRetry(() =>
      fujiCct.getMultiTokenPoolLaneTokenTransferFeeConfigs({
        poolAddress: fujiPool,
        lanes: [{ tokenAddress: fujiToken, remoteChainSelector: SEPOLIA }],
      }),
    )
    const fujiGas = (destGasOverhead: number, minDestGasOverhead?: number) =>
      fujiCct.applyMultiTokenPoolInlineDestOverheadConfigUpdates({
        poolAddress: fujiPool,
        set: [
          {
            tokenAddress: fujiToken,
            remoteChainSelector: SEPOLIA,
            destOverheadConfig: { destGasOverhead, destBytesOverhead: fujiFee!.destBytesOverhead },
          },
        ],
        getChain,
        ...(minDestGasOverhead !== undefined && { minDestGasOverhead }),
        wallet: fujiAdmin,
      })
    // the Fuji-side rule now sees the Sepolia hook (the direction at risk): 200,000 is refused
    const fujiLow = await withForkRetry(() => rejectionOf(fujiGas(200_000), 'expected a refusal'))
    assert.ok(fujiLow instanceof CCTParamsInvalidError)
    assert.match(
      String(fujiLow.context.reason),
      /DEST_GAS_OVERHEAD_TOO_LOW.*destGasOverhead 200000 is below the SDK minimum 300000 \(200,000, \+100,000 when a hook resolves, \+30,000 when the token has a pool data provider; a hook resolves on the remote lane\): a backstop, not a measurement/,
    )
    await mined(fuji.provider, fujiGas(200_000, 200_000))
    assert.match(
      inboundGas((await hookedLane()).findings)[0]?.reason ?? '',
      /remote lane back's destGasOverhead 200000 is below the SDK minimum 300000 .* runs in this chain's release/,
    )
    // the fix is on the Fuji side: its record carries the Sepolia hook
    await mined(fuji.provider, fujiGas(350_000))
    assert.deepEqual(inboundGas((await hookedLane()).findings), [])
    // unpausing Fuji makes its lanes live: refused on each lane whose Sepolia record is too low for
    // the Fuji release (a Fuji hook, or below the base minimum), never on the inbound rule any more;
    // raised on Sepolia, it goes through (the live records were raised on 2026-11-27, so a fork of
    // later state may have none to raise)
    const lowGas = await withForkRetry(() =>
      cct
        .generateUnsignedUnpauseMultiTokenPoolChains({
          ...fujiPause,
          sender: stack.poolConfigManager.defaultAdmin,
        })
        .then(
          () => undefined,
          (err: unknown) => err,
        ),
    )
    if (lowGas !== undefined)
      assert.ok(lowGas instanceof CCTParamsInvalidError && lowGas.context.param === 'guards')
    const refusedGas = ((lowGas?.context.findings ?? []) as MultiTokenPoolLaneFinding[]).filter(
      (f) => f.check === 'DEST_GAS_OVERHEAD_TOO_LOW',
    )
    assert.equal(refusedGas.length, ((lowGas?.context.findings ?? []) as unknown[]).length)
    assert.deepEqual(inboundGas(refusedGas), [])
    const configWallet = await impersonate(
      sepolia.provider,
      '0x3F7Ba502948E1A74d2eF94908CA3e0Bb8f17C7Ca',
    )
    for (const { tokenAddress, remoteChainSelector } of refusedGas) {
      const [fee] = await withForkRetry(() =>
        cct.getMultiTokenPoolLaneTokenTransferFeeConfigs({
          poolAddress: CORE_POOL,
          lanes: [{ tokenAddress, remoteChainSelector }],
        }),
      )
      await mined(
        sepolia.provider,
        cct.applyMultiTokenPoolInlineDestOverheadConfigUpdates({
          poolAddress: CORE_POOL,
          set: [
            {
              tokenAddress,
              remoteChainSelector,
              destOverheadConfig: {
                destGasOverhead: 350_000,
                destBytesOverhead: fee!.destBytesOverhead,
              },
            },
          ],
          getChain,
          wallet: configWallet,
        }),
      )
    }
    await mined(sepolia.provider, cct.unpauseMultiTokenPoolChains({ ...fujiPause, wallet: admin }))
    // unpaused, the Fuji lanes go live outbound through N, and each runs the lane check
    const opening = await withForkRetry(() => op.generate(sepolia.chain, toN))
    assert.ok(opening.goingLive.length > 0)
    assert.ok(
      opening.goingLive.every(
        (l) => l.remoteChainSelector === FUJI && l.directions.join() === 'outbound',
      ),
    )
    const check = await withForkRetry(() =>
      cct.checkMultiTokenPoolSnapshot({
        snapshot: opening.snapshot,
        transaction: opening,
        sender: owner,
        getChain,
      }),
    )
    assert.deepEqual([check.ok, check.changed], [true, []])
    await mined(
      sepolia.provider,
      op.execute(sepolia.chain, {
        poolAddress: CORE_POOL,
        router: live,
        getChain,
        wallet: ownerWallet,
      }),
    )
  })
  it('setPoolConfigManager refuses other stores while lanes are served, and a PCM the stores do not authorize', async () => {
    const V5V9_PCM = '0x8AEe4112612168c05db5Dc204E18dCa6b3aD8Cc6' // another stack: other stores
    const cct = EVMTokenManager.fromChain(sepolia.chain)
    const stack = await withForkRetry(() =>
      new GetMultiTokenPoolStack().query(sepolia.chain, { poolAddress: CORE_POOL }),
    )
    const current = stack.pool.poolConfigManager
    const op = new SetPoolConfigManager()
    const refusal = (poolConfigManager: string) =>
      withForkRetry(() =>
        rejectionOf(
          op.generate(sepolia.chain, { poolAddress: CORE_POOL, poolConfigManager }),
          'expected a refusal',
        ),
      )
    const same = await refusal(current)
    assert.ok(same instanceof CCTParamsInvalidError)
    assert.match(String(same.context.reason), /already calls/)
    const notPcm = await refusal(store)
    assert.ok(
      notPcm instanceof CCTParamsInvalidError &&
        /is not a PoolConfigManager/.test(String(notPcm.context.reason)),
    )
    const otherStores = await refusal(V5V9_PCM)
    assert.ok(otherStores instanceof CCTParamsInvalidError)
    assert.match(
      String(otherStores.context.reason),
      /uses other policy stores .* while the pool serves \d+ lane/,
    )
    // the PCM's code on a fresh address: same registry and stores (immutables), not yet authorized
    const copy = Wallet.createRandom().address
    await sepolia.provider.send('anvil_setCode', [copy, await sepolia.provider.getCode(current)])
    const unauthorized = await refusal(copy)
    assert.ok(unauthorized instanceof CCTParamsInvalidError)
    assert.match(String(unauthorized.context.reason), /is not an authorized caller of/)
    const callers = new UpdatePolicyStoreAuthorizedCallers()
    for (const { address } of Object.values(stack.policyStores)) {
      const { owner } = await withForkRetry(() => readOwnership(sepolia.chain, address))
      await mined(
        sepolia.provider,
        callers.execute(sepolia.chain, {
          policyStore: address,
          addedCallers: [copy],
          wallet: await impersonate(sepolia.provider, owner),
        }),
      )
    }
    const { owner } = await withForkRetry(() => readOwnership(sepolia.chain, CORE_POOL))
    const proposal = await op.generate(sepolia.chain, {
      poolAddress: CORE_POOL,
      poolConfigManager: copy,
      sender: owner,
    })
    assert.deepEqual(proposal.goingLive, [])
    assert.deepEqual(
      (proposal.followUps ?? [])
        .map((f) => [f.operation, f.target])
        .sort((a, b) => String(a).localeCompare(String(b))),
      stack.poolsSharingPoolConfigManager.length
        ? []
        : Object.values(stack.policyStores)
            .map((s) => ['updatePolicyStoreAuthorizedCallers', s.address])
            .sort((a, b) => String(a).localeCompare(String(b))),
    )
    const check = await withForkRetry(() =>
      cct.checkMultiTokenPoolSnapshot({
        snapshot: proposal.snapshot,
        transaction: proposal,
        sender: owner,
      }),
    )
    assert.deepEqual([check.ok, check.changed], [true, []])
  })
  it('setPoolConfigManager over other stores: a registry mismatch, an unauthorized PCM, held lanes, and the lane check (M1, M3, M17, M19)', async () => {
    const V5V9_PCM = '0x8AEe4112612168c05db5Dc204E18dCa6b3aD8Cc6' // another stack: other stores
    const FUJI = 14767482510784806043n
    const cct = EVMTokenManager.fromChain(sepolia.chain)
    const getChain: ChainGetter = async (selector) =>
      BigInt(selector) === FUJI ? fuji.chain : sepolia.chain
    const op = new SetPoolConfigManager()
    const stack = await withForkRetry(() =>
      new GetMultiTokenPoolStack().query(sepolia.chain, { poolAddress: CORE_POOL }),
    )
    const corePcm = stack.pool.poolConfigManager
    const refusal = (poolAddress: string, poolConfigManager: string) =>
      withForkRetry(() =>
        rejectionOf(
          op.generate(sepolia.chain, { poolAddress, poolConfigManager, getChain }),
          'expected a refusal',
        ),
      )
    // M17: the PCM's code with another registry in its immutables
    const registry = getAddress(stack.poolConfigManager.tokenAdminRegistry)
    const otherRegistry = Wallet.createRandom().address
    const code = await sepolia.provider.getCode(corePcm)
    assert.ok(code.includes(registry.slice(2).toLowerCase()))
    const foreign = Wallet.createRandom().address
    await sepolia.provider.send('anvil_setCode', [
      foreign,
      code.replaceAll(registry.slice(2).toLowerCase(), otherRegistry.slice(2).toLowerCase()),
    ])
    const mismatch = await refusal(CORE_POOL, foreign)
    assert.ok(mismatch instanceof CCTParamsInvalidError)
    assert.match(
      String(mismatch.context.reason),
      /uses TokenAdminRegistry .* but the pool's tokens are registered in/,
    )
    // a pool on another stack's PCM (V5V9: other stores) that the registry routes an mttp-core token
    // to: it serves no lane, and mttp-core's PCM resolves the token's lanes for it
    const excluded = [
      HOOKED_TOKEN,
      '0x6377325E0D7F2E0D2Bc770860F0eB3B6c62F7cEd',
      '0x4b8BB05227b2a37dA4e7097C31F674a108bD4ad8',
      '0xE1ac2D2F2F60f8cC82A4A7134853118349F8e0a4',
    ].map((a) => getAddress(a))
    const configs = await withForkRetry(async () =>
      cct.getMultiTokenPoolTokenConfigs({
        poolAddress: CORE_POOL,
        tokenAddresses: (await cct.getMultiTokenPoolConfiguredTokens({ poolAddress: CORE_POOL }))
          .tokens,
      }),
    )
    const token = getAddress(
      configs.find(
        (c) => c.supportedChains.length && !excluded.includes(getAddress(c.tokenAddress)),
      )!.tokenAddress,
    )
    const { pool, pcmSlot } = await corePoolClone()
    const { administrator } = await sepolia.chain.getRegistryTokenConfig(registry, token)
    await mined(
      sepolia.provider,
      (await impersonate(sepolia.provider, administrator)).sendTransaction({
        to: registry,
        data: new Interface(['function setPool(address,address)']).encodeFunctionData('setPool', [
          token,
          pool,
        ]),
      }),
    )
    await sepolia.provider.send('anvil_setStorageAt', [
      pool,
      toBeHex(pcmSlot, 32),
      zeroPadValue(V5V9_PCM.toLowerCase(), 32),
    ])
    // M3: a PCM over other stores that resolves lanes for the pool must be authorized by its stores
    const unauthorizedCopy = Wallet.createRandom().address
    await sepolia.provider.send('anvil_setCode', [unauthorizedCopy, code])
    const unauthorized = await refusal(pool, unauthorizedCopy)
    assert.ok(unauthorized instanceof CCTParamsInvalidError)
    assert.match(String(unauthorized.context.reason), /is not an authorized caller of/)
    // M19: the lanes mttp-core's PCM resolves for the pool run the lane check (the clone holds no
    // mint or burn role on the token, so it is refused)
    const checked = await refusal(pool, corePcm)
    assert.ok(checked instanceof CCTParamsInvalidError && checked.context.param === 'guards')
    assert.match(
      String(checked.context.reason),
      /the new PoolConfigManager makes \d+ lane\(s\) live/,
    )
    assert.ok(
      (checked.context.findings as MultiTokenPoolLaneFinding[]).some(
        (f) => f.check === 'POOL_CANNOT_MINT_BURN' && f.tokenAddress === token,
      ),
    )
    // M1: the safe migration builds the new PCM's lanes paused first: nothing goes live, the switch
    // builds, and the held lanes are warnings
    const admin = await impersonate(sepolia.provider, stack.poolConfigManager.defaultAdmin)
    await mined(
      sepolia.provider,
      cct.pauseMultiTokenPoolTokens({
        poolAddress: CORE_POOL,
        tokenAddresses: [token],
        direction: 'both',
        wallet: admin,
      }),
    )
    const { owner } = await withForkRetry(() => readOwnership(sepolia.chain, pool))
    const held = await withForkRetry(() =>
      op.generate(sepolia.chain, {
        poolAddress: pool,
        poolConfigManager: corePcm,
        getChain,
        sender: owner,
      }),
    )
    assert.deepEqual(held.goingLive, [])
    assert.ok(
      held.affectedLanes.length > 0 && held.affectedLanes.every((l) => l.tokenAddress === token),
    )
    assert.ok(held.warnings.some((w) => w.check === 'LANE_PAUSED' && w.tokenAddress === token))
    const check = await withForkRetry(() =>
      cct.checkMultiTokenPoolSnapshot({
        snapshot: held.snapshot,
        transaction: held,
        sender: owner,
        getChain,
      }),
    )
    assert.deepEqual([check.ok, check.changed], [true, []])
  })
  it('setPool to a multi-token pool checks the lanes it makes live; any other pool builds as before', async (t) => {
    const FUJI = 14767482510784806043n
    const token = getAddress('0x6377325E0D7F2E0D2Bc770860F0eB3B6c62F7cEd') // mttp-core, a long-data lane
    const cct = EVMTokenManager.fromChain(sepolia.chain)
    const getChain: ChainGetter = async (selector) =>
      BigInt(selector) === FUJI ? fuji.chain : sepolia.chain
    const registry = await sepolia.chain.getTokenAdminRegistryFor(CORE_POOL)
    const params = { tokenAddress: token, poolAddress: CORE_POOL, address: registry }
    // a long-data lane that sends needs its remote read
    const unread = await withForkRetry(() =>
      rejectionOf(cct.generateUnsignedSetPool(params), 'expected a refusal'),
    )
    assert.ok(unread instanceof CCTParamsInvalidError && unread.context.param === 'poolAddress')
    assert.match(String(unread.context.reason), /REMOTE_UNREADABLE/)
    const built = await withForkRetry(() => cct.generateUnsignedSetPool({ ...params, getChain }))
    assert.ok(built.affectedLanes!.some((l) => l.remoteChainSelector === FUJI))
    assert.ok(Array.isArray(built.warnings))
    // the token is not paused outbound: requireOutboundPause refuses
    const unpaused = await withForkRetry(() =>
      rejectionOf(
        cct.generateUnsignedSetPool({ ...params, getChain, requireOutboundPause: true }),
        'expected a refusal',
      ),
    )
    assert.ok(unpaused instanceof CCTParamsInvalidError)
    assert.match(String(unpaused.context.reason), /not paused outbound/)
    // any other contract (here a policy store) builds exactly as before: no lanes, no warnings
    const other = await withForkRetry(() =>
      cct.generateUnsignedSetPool({ ...params, poolAddress: store }),
    )
    assert.equal(other.affectedLanes, undefined)
    assert.equal(other.warnings, undefined)
    assert.equal(other.snapshot, undefined)
    // a token the PCM does not register: a warning (m8), refused under 'all'; requireOutboundPause
    // refuses it as not served (M23)
    const stranger = { ...params, tokenAddress: Wallet.createRandom().address, getChain }
    const unregistered = await withForkRetry(() => cct.generateUnsignedSetPool(stranger))
    assert.deepEqual(
      unregistered.warnings!.map((w) => w.check),
      ['TOKEN_NOT_REGISTERED'],
    )
    const unregisteredAll = await withForkRetry(() =>
      rejectionOf(
        cct.generateUnsignedSetPool({ ...stranger, checkLanes: 'all' }),
        'expected a refusal',
      ),
    )
    assert.match(
      String((unregisteredAll as CCTParamsInvalidError).context.reason),
      /TOKEN_NOT_REGISTERED/,
    )
    const notServed = await withForkRetry(() =>
      rejectionOf(
        cct.generateUnsignedSetPool({ ...stranger, requireOutboundPause: true }),
        'expected a refusal',
      ),
    )
    assert.match(String((notServed as CCTParamsInvalidError).context.reason), /is not served by/)
    // the planners' migration: 'all' and requireOutboundPause together, the token paused outbound
    // first; the pause it requires is not a refusal (E8 review M2, R3). Its Sepolia record first
    // carries the Fuji peer's hook (A26), which 'all' would refuse otherwise
    const configWallet = await impersonate(
      sepolia.provider,
      '0x3F7Ba502948E1A74d2eF94908CA3e0Bb8f17C7Ca',
    )
    const [fee] = await withForkRetry(() =>
      cct.getMultiTokenPoolLaneTokenTransferFeeConfigs({
        poolAddress: CORE_POOL,
        lanes: [{ tokenAddress: token, remoteChainSelector: FUJI }],
      }),
    )
    if (fee!.destGasOverhead < 300_000)
      await mined(
        sepolia.provider,
        cct.applyMultiTokenPoolInlineDestOverheadConfigUpdates({
          poolAddress: CORE_POOL,
          set: [
            {
              tokenAddress: token,
              remoteChainSelector: FUJI,
              destOverheadConfig: {
                destGasOverhead: 350_000,
                destBytesOverhead: fee!.destBytesOverhead,
              },
            },
          ],
          getChain,
          wallet: configWallet,
        }),
      )
    const { poolConfigManager } = await withForkRetry(() =>
      new GetMultiTokenPoolStack().query(sepolia.chain, { poolAddress: CORE_POOL }),
    )
    const admin = await impersonate(sepolia.provider, poolConfigManager.defaultAdmin)
    const tokenPause = {
      poolAddress: CORE_POOL,
      tokenAddresses: [token],
      direction: 'outbound' as const,
    }
    await mined(sepolia.provider, cct.pauseMultiTokenPoolTokens({ ...tokenPause, wallet: admin }))
    const { administrator } = await sepolia.chain.getRegistryTokenConfig(registry, token)
    const migration = {
      ...params,
      getChain,
      checkLanes: 'all' as const,
      requireOutboundPause: true,
    }
    const planned = await withForkRetry(() =>
      cct.generateUnsignedSetPool({ ...migration, sender: administrator }),
    )
    assert.ok(planned.warnings!.some((w) => w.check === 'LANE_PAUSED'))
    // the proposal is sealed (M5): it re-checks, and goes stale when what it was judged on moves
    const recheck = () =>
      withForkRetry(() =>
        cct.checkMultiTokenPoolSnapshot({
          snapshot: planned.snapshot!,
          transaction: planned,
          sender: administrator,
          getChain,
        }),
      )
    assert.deepEqual([(await recheck()).ok, (await recheck()).changed], [true, []])
    await mined(
      sepolia.provider,
      cct.unpauseMultiTokenPoolTokens({ ...tokenPause, getChain, wallet: admin }),
    )
    const stale = await recheck()
    assert.equal(stale.ok, false)
    assert.deepEqual(
      stale.changed.map((c) => c.path),
      ['refused.requireOutboundPause'],
    )
    // the signed path returns the impact (M5): lanes, warnings and the snapshot. A fork that confirms
    // after the timeout is recovered by the hash (never resent); the impact is then not returned,
    // which the test reports rather than fails on
    const signed = await cct
      .setPool({ ...params, getChain, wallet: await impersonate(sepolia.provider, administrator) })
      .catch((err: unknown) => err)
    if (signed instanceof CCTTxNotConfirmedError) {
      assert.equal(await minedOn(sepolia.provider, Promise.reject(signed)), 1)
      t.diagnostic(
        'the signed setPool confirmed after the timeout: its impact fields were not checked',
      )
      return
    }
    assert.ok(!(signed instanceof Error), 'the signed setPool failed')
    const result = signed as Awaited<ReturnType<typeof cct.setPool>>
    assert.equal(await minedOn(sepolia.provider, Promise.resolve(result)), 1)
    assert.ok(result.affectedLanes!.some((l) => l.remoteChainSelector === FUJI))
    assert.ok(Array.isArray(result.warnings) && result.snapshot && result.blockNumber! > 0)
  })

  it('C-1 RAMP_NOT_V2: lanes going live through a pre-v2 OnRamp are refused; through the live v2 ramps they are not', async () => {
    const FUJI = 14767482510784806043n
    const cct = EVMTokenManager.fromChain(sepolia.chain)
    const getChain: ChainGetter = async (selector) =>
      BigInt(selector) === FUJI ? fuji.chain : sepolia.chain
    const stack = await withForkRetry(() =>
      new GetMultiTokenPoolStack().query(sepolia.chain, { poolAddress: CORE_POOL }),
    )
    // review B1: a Router swap is judged on the NEW Router's ramps. A copy of the live Router that
    // keeps every OffRamp but routes Fuji through a pre-v2 ramp is refused while Fuji lanes are live
    {
      const live = stack.pool.router
      const { tokens } = await withForkRetry(() =>
        cct.getMultiTokenPoolConfiguredTokens({ poolAddress: CORE_POOL }),
      )
      const configs = await withForkRetry(() =>
        cct.getMultiTokenPoolTokenConfigs({ poolAddress: CORE_POOL, tokenAddresses: tokens }),
      )
      const chains = [...new Set(configs.flatMap((c) => c.supportedChains))]
      const ramps = await Promise.all(
        chains.map(async (c) => ({
          chain: c,
          onRamp: await sepolia.chain.getOnRampForRouter(live, c),
          offRamps: await sepolia.chain.getOffRampsForRouter(live, c),
        })),
      )
      let stand: string | undefined
      for (const o of ramps.find((r) => r.chain === FUJI)!.offRamps)
        if ((await sepolia.chain.typeAndVersion(o))[1].startsWith('1.')) stand = o
      assert.ok(stand, 'the live Router keeps a pre-v2 OffRamp from Fuji')
      const copy = Wallet.createRandom().address
      const copyOwner = Wallet.createRandom().address
      await sepolia.provider.send('anvil_setCode', [copy, await sepolia.provider.getCode(live)])
      await sepolia.provider.send('anvil_setStorageAt', [
        copy,
        toBeHex(0, 32),
        zeroPadValue(copyOwner, 32),
      ])
      const iface = new Interface(Router_ABI)
      await mined(
        sepolia.provider,
        (await impersonate(sepolia.provider, copyOwner)).sendTransaction({
          to: copy,
          data: iface.encodeFunctionData('applyRampUpdates', [
            ramps.map((r) => ({
              destChainSelector: r.chain,
              onRamp: r.chain === FUJI ? stand : r.onRamp,
            })),
            [],
            ramps.flatMap((r) =>
              r.offRamps.map((offRamp) => ({ sourceChainSelector: r.chain, offRamp })),
            ),
          ]),
        }),
      )
      const { owner } = await withForkRetry(() => readOwnership(sepolia.chain, CORE_POOL))
      const refused = await withForkRetry(() =>
        rejectionOf(
          new SetMultiTokenPoolRouter().generate(sepolia.chain, {
            poolAddress: CORE_POOL,
            router: copy,
            getChain,
            sender: owner,
          }),
          'expected a refusal',
        ),
      )
      assert.ok(refused instanceof CCTParamsInvalidError, String(refused))
      assert.equal(refused.context.param, 'router')
      assert.match(
        String(refused.context.reason),
        /pre-v2 ramps: .*the OnRamp .* \(v1\.\d+\.\d+\) is not v2/,
      )
      // review M4: a v2 OnRamp on another registry. The live OnRamp's code with its immutable
      // registry patched to another address reports the same version and another registry
      const liveOnRamp = ramps.find((r) => r.chain === FUJI)!.onRamp
      const tar = (await sepolia.chain.getTokenAdminRegistryFor(liveOnRamp)).toLowerCase().slice(2)
      const code = (await sepolia.provider.getCode(liveOnRamp)).toLowerCase()
      assert.ok(code.includes(tar), 'the OnRamp bakes its registry into its code')
      const foreign = Wallet.createRandom().address
      await sepolia.provider.send('anvil_setCode', [
        foreign,
        code.split(tar).join(Wallet.createRandom().address.toLowerCase().slice(2)),
      ])
      await mined(
        sepolia.provider,
        (await impersonate(sepolia.provider, copyOwner)).sendTransaction({
          to: copy,
          data: iface.encodeFunctionData('applyRampUpdates', [
            [{ destChainSelector: FUJI, onRamp: foreign }],
            [],
            [],
          ]),
        }),
      )
      const wrongRegistry = await withForkRetry(() =>
        rejectionOf(
          new SetMultiTokenPoolRouter().generate(sepolia.chain, {
            poolAddress: CORE_POOL,
            router: copy,
            getChain,
            sender: owner,
          }),
          'expected a refusal',
        ),
      )
      assert.ok(wrongRegistry instanceof CCTParamsInvalidError, String(wrongRegistry))
      assert.equal(wrongRegistry.context.param, 'router')
      assert.match(String(wrongRegistry.context.reason), new RegExp(`${foreign}.* reports 0x`, 'i'))
    }
    const admin = await impersonate(sepolia.provider, stack.poolConfigManager.defaultAdmin)
    const fujiPause = {
      poolAddress: CORE_POOL,
      remoteChainSelectors: [FUJI],
      direction: 'outbound' as const,
      getChain,
    }
    await mined(sepolia.provider, cct.pauseMultiTokenPoolChains({ ...fujiPause, wallet: admin }))
    /** The RAMP_NOT_V2 findings of unpausing Fuji outbound (the lanes it makes live). */
    const rampFindings = async () => {
      const r = await withForkRetry(() =>
        cct
          .generateUnsignedUnpauseMultiTokenPoolChains({
            ...fujiPause,
            sender: stack.poolConfigManager.defaultAdmin,
          })
          .then(
            (tx) => tx.warnings,
            (err: unknown) => {
              if (!(err instanceof CCTParamsInvalidError)) throw err
              return (err.context.findings ?? []) as MultiTokenPoolLaneFinding[]
            },
          ),
      )
      return r.filter((f) => f.check === 'RAMP_NOT_V2')
    }
    // the live Router: a 2.0 OnRamp to Fuji, and 1.2, 1.5 and 2.0 OffRamps from it
    assert.deepEqual(await rampFindings(), [])
    const router = stack.pool.router
    const onRamp = await sepolia.chain.getOnRampForRouter(router, FUJI)
    let preV2: string | undefined
    for (const o of await sepolia.chain.getOffRampsForRouter(router, FUJI)) {
      const [, version] = await sepolia.chain.typeAndVersion(o)
      if (version.startsWith('1.')) preV2 = o
    }
    assert.ok(preV2, 'the live Router keeps a pre-v2 OffRamp from Fuji')
    // the Router owner routes Fuji through a pre-v2 ramp (an earlier ramp contract stands in)
    const owner = (await new Contract(router, Router_ABI, sepolia.provider).getFunction(
      'owner',
    )()) as string
    const wallet = await impersonate(sepolia.provider, owner)
    const iface = new Interface(Router_ABI)
    const setOnRamp = (ramp: string) =>
      mined(
        sepolia.provider,
        wallet.sendTransaction({
          to: router,
          data: iface.encodeFunctionData('applyRampUpdates', [
            [{ destChainSelector: FUJI, onRamp: ramp }],
            [],
            [],
          ]),
        }),
      )
    await setOnRamp(preV2)
    try {
      const refused = await rampFindings()
      assert.ok(refused.length > 0, 'the unpause makes Fuji lanes live')
      for (const f of refused) {
        assert.equal(f.severity, 'error')
        assert.equal(f.remoteChainSelector, FUJI)
        assert.match(f.reason, /the OnRamp .* \(v1\.\d+\.\d+\) is not v2/)
      }
    } finally {
      await setOnRamp(onRamp)
    }
    assert.deepEqual(await rampFindings(), [])
  })
})
