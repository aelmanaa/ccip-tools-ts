/**
 * X1 (design addendum §5.1), runtime half: one generic driver, typed only by the shared planner
 * surface `MultiTokenPoolPlanners<F>` and the family map, runs the same sequence of
 * `enableMultiTokenPoolChain`, `onboardMultiTokenPoolTokens` and `removeMultiTokenPoolToken` calls
 * on an `EVMTokenManager` (a fresh multi-token pool stack on an anvil fork of Sepolia, Fuji read
 * live) and on a `SolanaTokenManager` (the Devnet group G2 on a Surfpool fork, Sepolia read live).
 * Each family asserts, with the same code, the same step-id grammar, the same `runId` and
 * `landedStepIds` semantics and the same `blockedBy` shape; the last case compares the two traces.
 * The compile-time half is `multi-token-pool-planners.types.test.ts`.
 *
 * Run: `with-private-rpcs.sh node --test src/cct/multi-token-pool-planners.cross-family.fork.test.ts`
 * from `ccip-sdk` (needs `anvil` and `surfpool`).
 */

import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'

import { Wallet as AnchorWallet } from '@coral-xyz/anchor'
import { Keypair, LAMPORTS_PER_SOL } from '@solana/web3.js'

import '../index.ts'
import { reachableRpcEndpoint } from '../../../scripts/test-endpoints.ts'
import type { ChainGetter } from '../chain.ts'
import { EVMChain } from '../evm/index.ts'
import { isSurfpoolAvailable, stopFork } from '../solana/__tests__/surfpool.ts'
import { CCTParamsInvalidError } from './errors.ts'
import { EVMTokenManager } from './evm/index.ts'
import {
  type Fork,
  type SignedRun,
  FUJI_POOL,
  OPEN_BUCKETS,
  POLICY,
  SEPOLIA_POOL,
  fork,
  freshStack,
  onboarding,
  settled,
  side,
  skip as skipEVM,
} from './evm/multi-token-pool/planners/__tests__/fork-harness.ts'
import type {
  EnableMultiTokenPoolChainInput,
  MultiTokenPoolFamily,
  MultiTokenPoolPlannerBindingsByFamily as Bindings,
  MultiTokenPoolPlanners,
  OnboardMultiTokenPoolTokensInput,
  RemoveMultiTokenPoolTokenInput,
} from './multi-token-pool-planners.ts'
import type { MultiTokenPoolPlanBlock } from './multi-token-pool.ts'
import { SolanaTokenManager } from './solana/index.ts'
import {
  D,
  E,
  G2,
  PROGRAM,
  SEPOLIA,
  TKD,
  TKE,
  forkFixture,
  sepoliaConfig,
} from './solana/pool-group/planners/__tests__/devnet-fork.ts'

/** The family-neutral input of one run of the three flows. */
type Scenario<F extends MultiTokenPoolFamily> = {
  /** The chain the step ids name (`network.name`) and the target (EVM pool, Solana group). */
  network: string
  target: string
  enable: EnableMultiTokenPoolChainInput<Bindings[F]>
  onboard: OnboardMultiTokenPoolTokensInput<Bindings[F]>
  remove: RemoveMultiTokenPoolTokenInput<Bindings[F]>
  signer: Bindings[F]['signedSigner']
  unsignedSigner: Bindings[F]['unsignedSigner']
  /** A signed call, resumed across a slow fork's confirmation timeouts (EVM) or as is (Solana). */
  settle: <R extends SignedRun>(
    call: (resume: { runId?: string; landedStepIds?: string[] }) => Promise<R>,
    from?: { runId?: string; landedStepIds?: string[] },
  ) => Promise<R>
}

/** What a step looks like on both families, as the shared driver reads it. */
type Step = { id: string; name: string; operation: string }
/** A run's or a plan's result, as the shared driver reads it. */
type Outcome = {
  runId: string
  steps: Step[]
  blockedBy?: MultiTokenPoolPlanBlock
}

/** The family-neutral trace the two families must share. */
type Trace = {
  enable: { blocked: boolean; pausedInRun: boolean }
  foreignRun: {
    blocked: boolean
    namesLandedStepIds: boolean
    newRunId: boolean
  }
  resume: { blocked: boolean; sameRunId: boolean; liftsOwnPause: boolean }
  done: number
  remove: { blocked: boolean; pauses: boolean; pausesRunScoped: boolean }
}

const RUN_ID = /^[0-9a-f]{16}$/
const BLOCK_KEYS = new Set(['reason', 'actor', 'steps', 'remoteChainSelector'])
const isPause = (s: Step) => /^pause/.test(s.name) || /^pause/.test(s.operation)
const isUnpause = (s: Step) => /^unpause/.test(s.name) || /^unpause/.test(s.operation)

/**
 * `<network>/<target>/<op>[/…]`; with `runScoped`, every pause or unpause step is bound to its run
 * (enablement and onboarding, whose pauses a later call of the run lifts; removal never lifts its
 * pauses, so it does not scope them).
 */
function assertStepIds(
  sc: { network: string; target: string },
  runId: string,
  steps: Step[],
  runScoped = true,
) {
  for (const s of steps) {
    const [network, target, op, ...rest] = s.id.split('/')
    assert.equal(network, sc.network, s.id)
    assert.equal(target, sc.target, s.id)
    assert.ok(
      op === s.operation || op === s.name,
      `${s.id}: segment 3 names the step (${s.name}/${s.operation})`,
    )
    assert.ok(
      rest.every((r) => r.length > 0),
      s.id,
    )
    if (runScoped && (isPause(s) || isUnpause(s)))
      assert.ok(s.id.endsWith(`/run-${runId}`), `run-scoped: ${s.id}`)
  }
}

/** The one `blockedBy` shape: a reason, and only the shared optional fields, each well formed. */
function assertBlock(block: MultiTokenPoolPlanBlock) {
  for (const key of Object.keys(block)) assert.ok(BLOCK_KEYS.has(key), `blockedBy.${key}`)
  assert.equal(typeof block.reason, 'string')
  assert.ok(block.reason.length > 0)
  if (block.steps !== undefined)
    for (const id of block.steps) assert.match(id, /^[^/]+\/[^/]+\/[^/]+(\/[^/]+)*$/)
  if (block.remoteChainSelector !== undefined)
    assert.equal(typeof block.remoteChainSelector, 'bigint')
  if (block.actor !== undefined) assert.equal(typeof block.actor.kind, 'string')
}

/** The shared driver: the same code for both families. */
async function drive<F extends MultiTokenPoolFamily>(
  cct: MultiTokenPoolPlanners<F>,
  sc: Scenario<F>,
): Promise<Trace> {
  // 1. enable, signed, without unpause: the run pauses the chain and leaves it paused
  const r1: Outcome = await sc.settle((r) =>
    cct.enableMultiTokenPoolChain({ ...sc.enable, ...sc.signer, ...r }),
  )
  assert.match(r1.runId, RUN_ID)
  assertStepIds(sc, r1.runId, r1.steps)
  if (r1.blockedBy) assertBlock(r1.blockedBy)
  const pause = r1.steps.find(isPause)
  assert.ok(pause, `enablement pauses the chain: ${r1.steps.map((s) => s.name).join(', ')}`)

  // 2. a new run, given the old run's landed pause id, never lifts that pause
  const foreign: Outcome = await cct.getMultiTokenPoolChainEnablementPlan({
    ...sc.enable,
    ...sc.unsignedSigner,
    unpause: true,
    landedStepIds: [pause.id],
  })
  assert.match(foreign.runId, RUN_ID)
  assertStepIds(sc, foreign.runId, foreign.steps)
  assert.ok(foreign.blockedBy, 'a foreign run is blocked at the unpause')
  assertBlock(foreign.blockedBy)

  // 3. the same run, with its landed ids, lifts its own pause
  const r3: Outcome = await sc.settle(
    (r) =>
      cct.enableMultiTokenPoolChain({
        ...sc.enable,
        ...sc.signer,
        unpause: true,
        ...r,
      }),
    { runId: r1.runId, landedStepIds: r1.steps.map((s) => s.id) },
  )
  assertStepIds(sc, r3.runId, r3.steps)
  if (r3.blockedBy) assertBlock(r3.blockedBy)
  const lifted = r3.steps.at(-1)

  // 4. the run is done
  const done: Outcome = await cct.getMultiTokenPoolChainEnablementPlan({
    ...sc.enable,
    ...sc.unsignedSigner,
    unpause: true,
    runId: r1.runId,
    landedStepIds: [...r1.steps, ...r3.steps].map((s) => s.id),
  })
  assert.equal(done.runId, r1.runId)

  // 5. onboard, signed, its own run: the same grammar; a block, if any, has the shared shape
  const r5: Outcome = await sc.settle((r) =>
    cct.onboardMultiTokenPoolTokens({ ...sc.onboard, ...sc.signer, ...r }),
  )
  assert.match(r5.runId, RUN_ID)
  assert.notEqual(r5.runId, r1.runId)
  assertStepIds(sc, r5.runId, r5.steps)
  if (r5.blockedBy) assertBlock(r5.blockedBy)

  // 6. remove, signed: the remote side has not stopped sending, so the run stops at a block
  const r6: Outcome = await sc.settle((r) =>
    cct.removeMultiTokenPoolToken({ ...sc.remove, ...sc.signer, ...r }),
  )
  assert.match(r6.runId, RUN_ID)
  assertStepIds(sc, r6.runId, r6.steps, false)
  if (r6.blockedBy) assertBlock(r6.blockedBy)
  const removalPauses = r6.steps.filter(isPause)

  return {
    enable: {
      blocked: !!r1.blockedBy,
      pausedInRun: pause.id.endsWith(`/run-${r1.runId}`),
    },
    foreignRun: {
      blocked: !!foreign.blockedBy,
      namesLandedStepIds: /landedStepIds/.test(foreign.blockedBy.reason),
      newRunId: foreign.runId !== r1.runId,
    },
    resume: {
      blocked: !!r3.blockedBy,
      sameRunId: r3.runId === r1.runId,
      liftsOwnPause: !!lifted && isUnpause(lifted) && lifted.id.endsWith(`/run-${r1.runId}`),
    },
    done: done.steps.length,
    remove: {
      blocked: !!r6.blockedBy,
      pauses: removalPauses.length > 0,
      pausesRunScoped: removalPauses.some((s) => s.id.endsWith(`/run-${r6.runId}`)),
    },
  }
}

const EXPECTED: Trace = {
  enable: { blocked: false, pausedInRun: true },
  foreignRun: { blocked: true, namesLandedStepIds: true, newRunId: true },
  resume: { blocked: false, sameRunId: true, liftsOwnPause: true },
  done: 0,
  remove: { blocked: true, pauses: true, pausesRunScoped: false },
}
const traces: Partial<Record<MultiTokenPoolFamily, Trace>> = {}

describe('X1: the shared planners, one driver, both families', { timeout: 2_400_000 }, () => {
  // Solana first: its half reads Sepolia live, and the EVM half's writes on the Sepolia fork raise
  // the SDK's per-chain read-after-write floor (cct/evm/mined-block.ts) past the live head, so a
  // live Sepolia read after them fails with CCIPBlockNotFoundError
  describe('Solana (G2 on a Devnet fork, toward Sepolia)', { skip: !isSurfpoolAvailable() }, () => {
    const owner = Keypair.generate()
    let fx: Awaited<ReturnType<typeof forkFixture>> | undefined
    let sepoliaLive: EVMChain | undefined
    before(async () => {
      fx = await forkFixture(18_991, owner.publicKey)
      const sig = await fx.chain.connection.requestAirdrop(owner.publicKey, 20 * LAMPORTS_PER_SOL)
      await fx.chain.connection.confirmTransaction(sig)
      sepoliaLive = await EVMChain.fromUrl(await reachableRpcEndpoint('RPC_SEPOLIA'))
    })
    after(() => {
      sepoliaLive?.provider.destroy()
      if (fx) stopFork(fx.fork)
    })

    it('runs the shared sequence', async () => {
      assert.ok(fx && sepoliaLive, 'the fork started')
      const [devnet, sepoliaChain] = [fx, sepoliaLive]
      const getChain: ChainGetter = async (selector) => {
        if (BigInt(selector) === SEPOLIA) return sepoliaChain
        throw new CCTParamsInvalidError('test', 'getChain', `no RPC for ${selector}`)
      }
      const cct = SolanaTokenManager.fromChain(devnet.chain)
      const g = { poolProgramAddress: PROGRAM, poolGroupAddress: G2 }
      const sc: Scenario<'SVM'> = {
        network: devnet.chain.network.name,
        target: G2,
        enable: {
          ...g,
          remoteChain: await sepoliaConfig(cct),
          tokenAddresses: 'all-members',
          getChain,
        },
        onboard: {
          ...g,
          tokens: [
            {
              tokenAddress: D,
              remoteTokens: [
                {
                  remoteChainSelector: SEPOLIA,
                  remoteTokenAddress: TKD,
                  remoteTokenDecimals: 18,
                },
              ],
            },
            {
              tokenAddress: E,
              remoteTokens: [
                {
                  remoteChainSelector: SEPOLIA,
                  remoteTokenAddress: TKE,
                  remoteTokenDecimals: 18,
                },
              ],
            },
          ],
          unpause: true,
          // the chain is live after enablement: its new lanes are admitted paused and lane-checked (OC1)
          solana: { acknowledgeLiveAdmission: true },
          getChain,
        },
        remove: { ...g, tokenAddress: D, getChain },
        signer: { wallet: new AnchorWallet(owner) },
        unsignedSigner: { payer: owner.publicKey.toBase58() },
        settle: (call, from) => call(from ?? {}),
      }
      traces.SVM = await drive<'SVM'>(cct, sc)
      assert.deepEqual(traces.SVM, EXPECTED)
    })
  })

  describe('EVM (fresh stack on a Sepolia fork, toward Fuji)', { skip: skipEVM }, () => {
    let sepolia: Fork | undefined
    let fujiLive: EVMChain | undefined
    before(async () => {
      sepolia = await fork('RPC_SEPOLIA', 11155111)
      fujiLive = await EVMChain.fromUrl(await reachableRpcEndpoint('RPC_FUJI'))
    })
    after(async () => {
      sepolia?.chain.provider.destroy()
      fujiLive?.provider.destroy()
      await sepolia?.instance.stop()
    })

    it('runs the shared sequence', async () => {
      assert.ok(sepolia && fujiLive, 'the forks started')
      const [sepoliaFork, fuji] = [sepolia, fujiLive]
      const FUJI = fuji.network.chainSelector
      const getChain: ChainGetter = async (selector) =>
        BigInt(selector) === FUJI ? fuji : sepoliaFork.chain
      const stack = await freshStack(sepoliaFork, SEPOLIA_POOL)
      const s = await side(sepoliaFork, stack.poolAddress)
      const token = await s.newToken(1)
      // a counterpart the Fuji MTTP serves (its decimals read live), whose Fuji lane knows no fresh pool
      const { tokens: fujiTokens } = await EVMTokenManager.fromChain(
        fuji,
      ).getMultiTokenPoolConfiguredTokens({ poolAddress: FUJI_POOL })
      assert.ok(fujiTokens.length > 0, 'the Fuji MTTP serves a token')
      const sc: Scenario<'EVM'> = {
        network: sepoliaFork.chain.network.name,
        target: stack.poolAddress,
        enable: {
          poolAddress: stack.poolAddress,
          policy: POLICY,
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
          tokenAddresses: 'all-policy-tokens',
          evm: { rateLimitDecimals: 18 },
          getChain,
        },
        onboard: onboarding(s, [token], [fujiTokens[0]!], FUJI, getChain),
        remove: {
          poolAddress: stack.poolAddress,
          tokenAddress: token,
          registryAddress: s.router,
          getChain,
        },
        signer: { wallet: s.wallet },
        unsignedSigner: { sender: s.operator },
        settle: (call, from) => settled(sepoliaFork.provider, call, from),
      }
      const cct = s.cct
      traces.EVM = await drive<'EVM'>(cct, sc)
      assert.deepEqual(traces.EVM, EXPECTED)
    })
  })

  it('both families give the same trace', { skip: skipEVM || !isSurfpoolAvailable() }, () => {
    assert.ok(traces.EVM && traces.SVM, 'both families ran')
    assert.deepEqual(traces.EVM, traces.SVM)
  })
})
