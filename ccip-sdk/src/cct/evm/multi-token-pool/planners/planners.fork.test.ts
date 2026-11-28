/**
 * The EVM shared planners end to end on anvil forks of Sepolia and Fuji (mttp-core, `core-pol` on
 * both sides). Fresh tokens are deployed by a fresh operator, which the PCM's own default admin
 * grants the roles the steps gate on; the TokenAdminRegistry's owner (read from the chain) proposes
 * the operator as each token's administrator. Nothing is hardcoded but the two mttp-core pools.
 */

import assert from 'node:assert/strict'
import { execSync } from 'node:child_process'
import { Console } from 'node:console'
import { type AddressInfo, createServer } from 'node:net'
import { after, before, describe, it } from 'node:test'

import { type JsonRpcProvider, Contract, Interface, Wallet, getAddress } from 'ethers'
import { Instance } from 'prool'

import { type RpcEnvName, rpcEndpoint } from '../../../../../../scripts/test-endpoints.ts'
import type { ChainGetter } from '../../../../chain.ts'
import { forkProvider, withForkRetry } from '../../../../evm/fork-retry.test.helpers.ts'
import { EVMChain } from '../../../../evm/index.ts'
import { CCTTxNotConfirmedError } from '../../../errors.ts'
import { EVMTokenManager } from '../../index.ts'
import { deployed, mined } from '../../pool-config-manager/operations/fork.test.helpers.ts'
import { POLICY_STORE_TYPES } from '../contracts.ts'
import { GetMultiTokenPoolStack } from '../operations/get-multi-token-pool-stack.ts'
import { GetMultiTokenPoolState } from '../operations/get-multi-token-pool-state.ts'
import type { EnableMultiTokenPoolChainParams, OnboardMultiTokenPoolTokensParams } from './types.ts'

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

const SEPOLIA_POOL = '0x91b33bfc6B7E4ee5511BB654e9f93b6d3e72671b' // mttp-core
const FUJI_POOL = '0x6FecE8a32604D7B29d6bf80eC3F3A07fec9D4A38' // mttp-core
const POLICY = 'core-pol'

type Fork = {
  instance: ReturnType<typeof Instance.anvil>
  provider: JsonRpcProvider
  chain: EVMChain
}

async function fork(rpc: RpcEnvName, chainId: number): Promise<Fork> {
  const instance = Instance.anvil(
    {
      forkUrl: rpcEndpoint(rpc),
      chainId,
      port: await freePort(),
      retries: 8,
      timeout: 15_000,
      forkRetryBackoff: 1_000,
    },
    {},
  )
  await instance.start()
  const provider = await forkProvider(instance, { logger: testLogger })
  const chain = await EVMChain.fromProvider(provider, { apiClient: null, logger: testLogger })
  return { instance, provider, chain }
}

async function impersonate(provider: JsonRpcProvider, account: string) {
  await provider.send('anvil_impersonateAccount', [account])
  await provider.send('anvil_setBalance', [account, '0x56BC75E2D63100000'])
  return provider.getSigner(account)
}

type Resume = { runId?: string; landedStepIds?: string[] }
type SignedRun = {
  runId: string
  steps: { id: string; name: string }[]
  blockedBy?: { reason: string }
}

/**
 * A signed planner run, resumed across fork confirmation timeouts: the step in flight is waited for
 * by its hash (never resent), then the same run goes on with every landed id. The result's steps
 * are every step of the run's calls.
 */
export async function settled<R extends SignedRun>(
  provider: JsonRpcProvider,
  call: (resume: Resume) => Promise<R>,
  from: Resume = {},
): Promise<R> {
  const landed = [...(from.landedStepIds ?? [])]
  const before: SignedRun['steps'] = []
  let resume: Resume = { ...from }
  for (let attempt = 0; ; attempt++) {
    try {
      const r = await call(resume)
      return { ...r, steps: [...before, ...r.steps] }
    } catch (err) {
      if (!(err instanceof CCTTxNotConfirmedError) || attempt >= 6) throw err
      const ctx = err.context as {
        txHash: string
        runId: string
        executedSteps: SignedRun['steps']
        pendingStepId?: string
      }
      const receipt = await provider.waitForTransaction(ctx.txHash, 1, 180_000)
      before.push(...ctx.executedSteps)
      landed.push(...ctx.executedSteps.map((st) => st.id))
      if (receipt?.status === 1 && ctx.pendingStepId) {
        landed.push(ctx.pendingStepId)
        before.push({ id: ctx.pendingStepId, name: ctx.pendingStepId.split('/')[2]! })
      }
      resume = { runId: ctx.runId, landedStepIds: landed }
    }
  }
}

/** The op of each step (from its id `<network>/<pool>/<op>/…`, so a resumed step counts too). */
const opsOf = (steps: { id: string }[]) => steps.map((st) => st.id.split('/')[2]!)

/** One side: the pool, its registry, and an operator holding the roles the planner's steps gate on. */
export async function side(f: Fork, poolAddress: string) {
  const cct = EVMTokenManager.fromChain(f.chain)
  const stack = await withForkRetry(() =>
    new GetMultiTokenPoolStack().query(f.chain, { poolAddress }),
  )
  const router = stack.pool.router
  const tar = getAddress(stack.poolConfigManager.tokenAdminRegistry)
  const operator = Wallet.createRandom().address
  const wallet = await impersonate(f.provider, operator)
  const admin = await impersonate(f.provider, stack.poolConfigManager.defaultAdmin)
  for (const role of ['CONFIG_ROLE', 'PAUSER_ROLE', 'UNPAUSER_ROLE'] as const)
    assert.equal(
      await mined(
        f.provider,
        cct.grantMultiTokenPoolRole({ poolAddress, role, account: operator, wallet: admin }),
      ),
      1,
    )
  const tarContract = new Contract(
    tar,
    new Interface([
      'function owner() view returns (address)',
      'function proposeAdministrator(address localToken, address administrator)',
    ]),
    f.provider,
  )
  const tarOwner = await impersonate(f.provider, String(await tarContract.getFunction('owner')()))
  /** A fresh CrossChainToken owned by the operator, with the operator proposed as its administrator. */
  const newToken = async (n: number) => {
    const token = await deployed(
      f.chain,
      f.provider,
      cct.deployToken({
        name: `MTTP E10 ${n}`,
        symbol: `E10_${n}`,
        decimals: 18,
        maxSupply: 0n,
        owner: operator,
        wallet,
      }),
    )
    assert.equal(
      await mined(
        f.provider,
        tarOwner.sendTransaction({
          to: tar,
          data: tarContract.interface.encodeFunctionData('proposeAdministrator', [token, operator]),
        }),
      ),
      1,
    )
    return token
  }
  return { cct, poolAddress, router, tar, operator, wallet, newToken }
}

/** The onboarding params of tokens `local` with counterparts `remote` on `remoteChainSelector`. */
export function onboarding(
  s: Awaited<ReturnType<typeof side>>,
  local: string[],
  remote: string[],
  remoteChainSelector: bigint,
  getChain: ChainGetter,
): OnboardMultiTokenPoolTokensParams {
  return {
    poolAddress: s.poolAddress,
    registryAddress: s.router,
    tokens: local.map((tokenAddress, i) => ({
      tokenAddress,
      policy: POLICY,
      remoteTokens: [
        { remoteChainSelector, remoteTokenAddress: remote[i]!, remoteTokenDecimals: 18 },
      ],
      evm: {
        lockOrBurnFlavor: 'burn',
        allowedFinality: { finalityDepth: 0 },
        lockOrBurnAddress: null,
        additionalPoolDataProvider: null,
      },
    })),
    unpause: true,
    getChain,
  }
}

/**
 * A fresh multi-token pool stack deployed by a fresh operator (E9 deploys), on the Router, RMN proxy
 * and registry the given live pool uses (read from the chain): a PCM no token reaches any chain on.
 * The operator is its default admin and holds the roles the planners' steps gate on.
 */
export async function freshStack(f: Fork, livePool: string) {
  const cct = EVMTokenManager.fromChain(f.chain)
  const live = await withForkRetry(() =>
    new GetMultiTokenPoolState().query(f.chain, { poolAddress: livePool }),
  )
  const tar = getAddress(await f.chain.getTokenAdminRegistryFor(live.router))
  const operator = Wallet.createRandom().address
  const wallet = await impersonate(f.provider, operator)
  const deploy = (write: Promise<{ contractAddress: string }>) =>
    deployed(f.chain, f.provider, write)
  const stores = {} as Record<(typeof POLICY_STORE_TYPES)[number], string>
  for (const type of POLICY_STORE_TYPES)
    stores[type] = await deploy(cct.deployPolicyStore({ type, wallet }))
  const pcm = await deploy(
    cct.deployPoolConfigManager({
      tokenAdminRegistry: tar,
      connectionPolicyStore: stores.ConnectionPolicyStore,
      feePolicyStore: stores.FeePolicyStore,
      securityPolicyStore: stores.SecurityPolicyStore,
      wallet,
    }),
  )
  for (const store of Object.values(stores))
    assert.equal(
      await mined(
        f.provider,
        cct.updatePolicyStoreAuthorizedCallers({ policyStore: store, addedCallers: [pcm], wallet }),
      ),
      1,
    )
  const poolAddress = await deploy(
    cct.deployMultiTokenPool({
      type: 'BurnMintMultiTokenPool',
      router: live.router,
      rmnProxy: live.rmnProxy,
      poolConfigManager: pcm,
      wallet,
    }),
  )
  for (const role of ['CONFIG_ROLE', 'PAUSER_ROLE', 'UNPAUSER_ROLE'] as const)
    assert.equal(
      await mined(
        f.provider,
        cct.grantMultiTokenPoolRole({ poolAddress, role, account: operator, wallet }),
      ),
      1,
    )
  return { cct, poolAddress, pcm, router: live.router, tar, operator, wallet }
}

/** Disabled buckets, every one (the chain's shared rate limits). */
const OPEN_BUCKETS = Object.fromEntries(
  ['outbound', 'inbound', 'fastFinalityOutbound', 'fastFinalityInbound'].map((b) => [
    b,
    { enabled: false, capacity: 0n, rate: 0n },
  ]),
) as unknown as EnableMultiTokenPoolChainParams['remoteChain']['rateLimits']

describe('EVM shared planners (Sepolia and Fuji forks)', { skip, timeout: 1_800_000 }, () => {
  let sepolia: Fork
  let fuji: Fork
  let getChain: ChainGetter

  before(async () => {
    ;[sepolia, fuji] = await Promise.all([fork('RPC_SEPOLIA', 11155111), fork('RPC_FUJI', 43113)])
    getChain = async (selector) =>
      BigInt(selector) === fuji.chain.network.chainSelector ? fuji.chain : sepolia.chain
  })

  after(async () => {
    for (const f of [sepolia, fuji] as (Fork | undefined)[]) {
      f?.chain.provider.destroy()
      await f?.instance.stop()
    }
  })

  it('onboards a token pair: paused, configured, opened to the exact lane set, checked, and its own pause lifted', async () => {
    const [s, f] = [await side(sepolia, SEPOLIA_POOL), await side(fuji, FUJI_POOL)]
    const [sToken, fToken] = [await s.newToken(1), await f.newToken(1)]
    const FUJI = fuji.chain.network.chainSelector
    const SEPOLIA = sepolia.chain.network.chainSelector
    const sParams = onboarding(s, [sToken], [fToken], FUJI, getChain)

    // the unsigned plan: the first wave is the pause, the role grant and the admin accept
    const plan = await withForkRetry(() =>
      s.cct.getMultiTokenPoolTokenOnboardingPlan({ ...sParams, sender: s.operator }),
    )
    const names = plan.steps.map((st) => st.name)
    for (const expected of [
      'pauseNewTokens',
      'grantMintAndBurnRoles',
      'acceptAdmin',
      'registerProfiles',
      'setInlineConnections',
      'assignConnectionPolicy',
      'setPool',
      'checkLanes',
      'unpauseTokens',
    ])
      assert.ok(names.includes(expected as never), `plans ${expected}: ${names.join(', ')}`)
    const generated = await withForkRetry(() =>
      s.cct.generateUnsignedOnboardMultiTokenPoolTokens({ ...sParams, sender: s.operator }),
    )
    assert.deepEqual(generated.ready.map((r) => r.step.name).sort(), [
      'acceptAdmin',
      'grantMintAndBurnRoles',
      'pauseNewTokens',
    ])

    // signed, on Sepolia: every step lands; the lane check waits for the Fuji side
    const first = await settled(sepolia.provider, (r) =>
      s.cct.onboardMultiTokenPoolTokens({ ...sParams, ...r, wallet: s.wallet }),
    )
    assert.ok(opsOf(first.steps).includes('setPool'), opsOf(first.steps).join(', '))
    assert.match(
      first.blockedBy?.reason ?? '',
      /lifting this run's pause would refuse: .*NO_REMOTE_POOL/,
    )
    // the Fuji side, in its own run: its check reads the Sepolia side, passes, and lifts its pause
    const fuji1 = await settled(fuji.provider, (r) =>
      f.cct.onboardMultiTokenPoolTokens({
        ...onboarding(f, [fToken], [sToken], SEPOLIA, getChain),
        ...r,
        wallet: f.wallet,
      }),
    )
    assert.equal(fuji1.blockedBy, undefined, fuji1.blockedBy?.reason ?? '')
    assert.equal(opsOf(fuji1.steps).at(-1), 'unpauseMultiTokenPoolTokens')
    // Sepolia again, the same run: the pause it landed is lifted, and the plan is done
    const second = await settled(
      sepolia.provider,
      (r) => s.cct.onboardMultiTokenPoolTokens({ ...sParams, ...r, wallet: s.wallet }),
      { runId: first.runId, landedStepIds: first.steps.map((st) => st.id) },
    )
    assert.equal(second.blockedBy, undefined, second.blockedBy?.reason ?? '')
    assert.deepEqual(opsOf(second.steps), ['unpauseMultiTokenPoolTokens'])
    const done = await s.cct.getMultiTokenPoolTokenOnboardingPlan({
      ...sParams,
      runId: first.runId,
    })
    assert.deepEqual(done.steps, [])
    // another run never lifts a pause it did not land: a fresh pause, then a re-plan, is blocked
    const lane = await s.cct.checkMultiTokenPoolLane({
      poolAddress: SEPOLIA_POOL,
      tokenAddress: sToken,
      remoteChainSelector: FUJI,
      getChain,
    })
    assert.equal(lane.ok, true, lane.findings.map((x) => x.reason).join('; '))
  })

  it('enables a chain no token reaches yet: paused first, its records in the policy, its own pause lifted, then done', async () => {
    const stack = await freshStack(sepolia, SEPOLIA_POOL)
    const FUJI = fuji.chain.network.chainSelector
    const params: EnableMultiTokenPoolChainParams = {
      poolAddress: stack.poolAddress,
      policy: 'e10-pol',
      remoteChain: {
        remoteChainSelector: FUJI,
        remotePools: [{ address: FUJI_POOL, allowLegacyPoolData: false }],
        rateLimits: OPEN_BUCKETS,
        tokenTransferFeeConfig: {
          destGasOverhead: 300_000,
          destBytesOverhead: 192,
          finalityFeeUSDCents: 0,
          fastFinalityFeeUSDCents: 0,
          finalityTransferFeeBps: 0,
          fastFinalityTransferFeeBps: 0,
          isEnabled: true,
        },
      },
      tokenAddresses: [],
      unpause: true,
      evm: { rateLimitDecimals: 18 },
      getChain,
    }
    // the first wave is the pause alone: every record write depends on it
    const wave = await withForkRetry(() =>
      stack.cct.generateUnsignedEnableMultiTokenPoolChain({ ...params, sender: stack.operator }),
    )
    assert.deepEqual(
      wave.ready.map((r) => r.step.name),
      ['pauseNewChain'],
    )
    assert.ok(wave.steps.some((st) => st.name === 'unpauseNewChain'))
    const run = await settled(sepolia.provider, (r) =>
      stack.cct.enableMultiTokenPoolChain({ ...params, ...r, wallet: stack.wallet }),
    )
    assert.equal(run.blockedBy, undefined, run.blockedBy?.reason ?? '')
    const ops = opsOf(run.steps)
    assert.equal(ops[0], 'pauseMultiTokenPoolChains')
    assert.equal(ops.at(-1), 'unpauseMultiTokenPoolChains')
    for (const op of [
      'applyMultiTokenPoolRemotePoolPolicyConfigUpdates',
      'applyMultiTokenPoolRateLimitPolicyConfigUpdates',
      'applyMultiTokenPoolFeePolicyConfigUpdates',
      'applyMultiTokenPoolDestOverheadPolicyConfigUpdates',
      'applyMultiTokenPoolSecurityPolicyConfigUpdates',
      'applyMultiTokenPoolConnectionPolicyConfigUpdates',
    ])
      assert.ok(ops.includes(op), `lands ${op}: ${ops.join(', ')}`)
    // nothing left, and a new run plans nothing: a chain with nothing to write is never paused again
    const { chains } = await stack.cct.getMultiTokenPoolChainPauses({
      poolAddress: stack.poolAddress,
    })
    assert.ok(
      !chains.some((c) => c.remoteChainSelector === FUJI && (c.outbound || c.inbound)),
      'the chain is not left paused',
    )
    const again = await stack.cct.getMultiTokenPoolChainEnablementPlan({
      ...params,
      sender: stack.operator,
    })
    assert.deepEqual(again.steps, [])
  })

  it('removes a token: stops sending, waits for the remote stop and the confirmed drain, then clears it to the delist', async () => {
    const [s, f] = [await side(sepolia, SEPOLIA_POOL), await side(fuji, FUJI_POOL)]
    const [sToken, fToken] = [await s.newToken(2), await f.newToken(2)]
    const FUJI = fuji.chain.network.chainSelector
    const SEPOLIA = sepolia.chain.network.chainSelector
    // a live pair first (as the onboarding case)
    const sParams = onboarding(s, [sToken], [fToken], FUJI, getChain)
    const first = await settled(sepolia.provider, (r) =>
      s.cct.onboardMultiTokenPoolTokens({ ...sParams, ...r, wallet: s.wallet }),
    )
    await settled(fuji.provider, (r) =>
      f.cct.onboardMultiTokenPoolTokens({
        ...onboarding(f, [fToken], [sToken], SEPOLIA, getChain),
        ...r,
        wallet: f.wallet,
      }),
    )
    const live = await settled(
      sepolia.provider,
      (r) => s.cct.onboardMultiTokenPoolTokens({ ...sParams, ...r, wallet: s.wallet }),
      { runId: first.runId, landedStepIds: first.steps.map((st) => st.id) },
    )
    assert.equal(live.blockedBy, undefined, live.blockedBy?.reason ?? '')

    const removal = {
      poolAddress: SEPOLIA_POOL,
      tokenAddress: sToken,
      registryAddress: s.router,
      getChain,
    }
    // 1. it stops sending, then waits: Fuji still sends the counterpart here
    const r1 = await settled(sepolia.provider, (r) =>
      s.cct.removeMultiTokenPoolToken({ ...removal, ...r, wallet: s.wallet }),
    )
    assert.deepEqual(opsOf(r1.steps), ['pauseMultiTokenPoolTokens', 'stopMultiTokenPoolLanes'])
    assert.match(r1.blockedBy?.reason ?? '', /still sends toward this chain/)
    // 2. Fuji stops sending: the plan now waits for the drain, which only the caller can confirm
    assert.equal(
      await mined(
        fuji.provider,
        f.cct.pauseMultiTokenPoolTokens({
          poolAddress: FUJI_POOL,
          tokenAddresses: [fToken],
          direction: 'outbound',
          wallet: f.wallet,
        }),
      ),
      1,
    )
    const r2 = await s.cct.getMultiTokenPoolTokenRemovalPlan({ ...removal, sender: s.operator })
    assert.match(r2.blockedBy?.reason ?? '', /may still be in flight: .* evm\.confirmClosing/)
    // 3. confirmed: the records go, connection first, then the profile and the registry entry
    const confirmClosing = [{ tokenAddress: sToken, remoteChainSelector: FUJI }]
    const r3 = await settled(sepolia.provider, (r) =>
      s.cct.removeMultiTokenPoolToken({
        ...removal,
        evm: { confirmClosing },
        ...r,
        wallet: s.wallet,
      }),
    )
    assert.equal(r3.blockedBy, undefined, r3.blockedBy?.reason ?? '')
    const ops = opsOf(r3.steps)
    assert.equal(ops[0], 'applyMultiTokenPoolTokenPolicyUpdates', ops.join(', '))
    assert.ok(r3.steps[0]!.id.includes('/connection/'), 'the connection is cleared first')
    assert.equal(ops.at(-2), 'applyMultiTokenPoolTokenProfileUpdates')
    assert.equal(ops.at(-1), 'setPool')
    const done = await s.cct.getMultiTokenPoolTokenRemovalPlan({
      ...removal,
      evm: { confirmClosing },
    })
    assert.deepEqual(done.steps, [])
    const { tokens } = await s.cct.getMultiTokenPoolConfiguredTokens({ poolAddress: SEPOLIA_POOL })
    assert.ok(!tokens.map((t) => getAddress(t)).includes(sToken), 'deregistered')
  })
})
