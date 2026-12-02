/**
 * The fork harness the EVM planner fork tests share (Sepolia and Fuji anvil forks, mttp-core): a
 * side's operator and fresh tokens, a fresh stack, the onboarding params, and the resumed signed run.
 */

import assert from 'node:assert/strict'
import { execSync } from 'node:child_process'
import { Console } from 'node:console'
import { type AddressInfo, createServer } from 'node:net'

import { type JsonRpcProvider, Contract, Interface, Wallet, getAddress } from 'ethers'
import { Instance } from 'prool'

import { type RpcEnvName, rpcEndpoint } from '../../../../../../../scripts/test-endpoints.ts'
import type { ChainGetter } from '../../../../../chain.ts'
import { forkProvider, withForkRetry } from '../../../../../evm/fork-retry.test.helpers.ts'
import { EVMChain } from '../../../../../evm/index.ts'
import { CCTTxNotConfirmedError } from '../../../../errors.ts'
import { EVMTokenManager } from '../../../index.ts'
import {
  deployed,
  mined,
  mttpForkOptions,
  patientReceipt,
} from '../../../pool-config-manager/operations/fork.test.helpers.ts'
import { POLICY_STORE_TYPES } from '../../contracts.ts'
import { GetMultiTokenPoolStack } from '../../operations/get-multi-token-pool-stack.ts'
import { GetMultiTokenPoolState } from '../../operations/get-multi-token-pool-state.ts'
import type {
  EnableMultiTokenPoolChainParams,
  OnboardMultiTokenPoolTokensParams,
} from '../types.ts'

export async function freePort(): Promise<number> {
  const server = createServer()
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  await new Promise((resolve) => server.close(resolve))
  return port
}

export function isAnvilAvailable(): boolean {
  try {
    execSync('anvil --version', { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}
export const skip = !!process.env.SKIP_INTEGRATION_TESTS || !isAnvilAvailable()
export const testLogger = new Console(process.stdout, process.stderr)

export const SEPOLIA_POOL = '0x91b33bfc6B7E4ee5511BB654e9f93b6d3e72671b' // mttp-core
export const FUJI_POOL = '0x6FecE8a32604D7B29d6bf80eC3F3A07fec9D4A38' // mttp-core
export const POLICY = 'core-pol'

export type Fork = {
  instance: ReturnType<typeof Instance.anvil>
  provider: JsonRpcProvider
  chain: EVMChain
}

export async function fork(rpc: RpcEnvName, chainId: number): Promise<Fork> {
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

export async function impersonate(provider: JsonRpcProvider, account: string) {
  await provider.send('anvil_impersonateAccount', [account])
  await provider.send('anvil_setBalance', [account, '0x56BC75E2D63100000'])
  return provider.getSigner(account)
}

export type Resume = { runId?: string; landedStepIds?: string[] } & Record<string, unknown>

/** What a recovered run landed: its executed steps, and the step in flight once mined. */
export type Recovered = {
  executed: { id: string; hashes?: string[] }[]
  /** The step in flight, mined: its id and its transaction. */
  mined?: { id: string; txHash: string }
}
export type SignedRun = {
  runId: string
  steps: { id: string; name: string }[]
  blockedBy?: { reason: string }
}

/**
 * A signed planner run, resumed across fork confirmation timeouts: the step in flight is waited for
 * by its hash (never resent), then the same run goes on with every landed id; a transaction that
 * times out a 4th time fails the run. The result's steps are every step of the run's calls.
 * `recover` adds the params a planner needs to build on what landed (the stack planner's `deployed`
 * anchors: a landed deploy is never guessed from the deployer's addresses).
 */
export async function settled<R extends SignedRun>(
  provider: JsonRpcProvider,
  call: (resume: Resume) => Promise<R>,
  from: Resume = {},
  recover?: (all: Recovered[]) => Record<string, unknown>,
): Promise<R> {
  const landed = [...(from.landedStepIds ?? [])]
  const recovered: Recovered[] = []
  const before: SignedRun['steps'] = []
  let resume: Resume = { ...from }
  // timeouts per transaction: a long run on a slow fork times out on many, each one recovered
  const timeouts = new Map<string, number>()
  for (;;) {
    try {
      const r = await call(resume)
      return { ...r, steps: [...before, ...r.steps] }
    } catch (err) {
      if (!(err instanceof CCTTxNotConfirmedError)) throw err
      const ctx = err.context as {
        txHash: string
        runId: string
        executedSteps: SignedRun['steps']
        pendingStepId?: string
      }
      const n = (timeouts.get(ctx.txHash) ?? 0) + 1
      if (n > 3) throw err
      timeouts.set(ctx.txHash, n)
      const receipt = await patientReceipt(provider, ctx.txHash)
      before.push(...ctx.executedSteps)
      landed.push(...ctx.executedSteps.map((st) => st.id))
      const mined = receipt?.status === 1 && ctx.pendingStepId ? ctx.pendingStepId : undefined
      if (mined) {
        landed.push(mined)
        before.push({ id: mined, name: mined.split('/')[2]! })
      }
      recovered.push({
        executed: ctx.executedSteps as Recovered['executed'],
        ...(mined && { mined: { id: mined, txHash: ctx.txHash } }),
      })
      resume = {
        runId: ctx.runId,
        landedStepIds: landed,
        ...(recover && recover(recovered)),
      }
    }
  }
}

/**
 * The stack planner's recovery: each deploy that landed goes back as a pending step with its hash,
 * so the planner reads the contract it created from the receipt (E12 re-check N1), never guessing.
 */
export const stackRecovery = (all: Recovered[]) => ({
  pendingStepHashes: Object.fromEntries(
    all.flatMap((r) => [
      ...r.executed
        .filter((st) => st.id.split('/')[2]!.startsWith('deploy') && st.hashes?.length)
        .map((st) => [st.id, st.hashes![0]!]),
      ...(r.mined && r.mined.id.split('/')[2]!.startsWith('deploy')
        ? [[r.mined.id, r.mined.txHash]]
        : []),
    ]),
  ),
})

/** The op of each step (from its id `<network>/<pool>/<op>/…`, so a resumed step counts too). */
export const opsOf = (steps: { id: string }[]) => steps.map((st) => st.id.split('/')[2]!)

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
  return { cct, poolAddress, pcm, stores, router: live.router, tar, operator, wallet }
}

/** Disabled buckets, every one (the chain's shared rate limits). */
export const OPEN_BUCKETS = Object.fromEntries(
  ['outbound', 'inbound', 'fastFinalityOutbound', 'fastFinalityInbound'].map((b) => [
    b,
    { enabled: false, capacity: 0n, rate: 0n },
  ]),
) as unknown as EnableMultiTokenPoolChainParams['remoteChain']['rateLimits']
