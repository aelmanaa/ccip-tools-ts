/**
 * Planner scaling on anvil forks of Sepolia and Fuji (E10, PRD): N fresh tokens go through the three
 * shared planners, once signed with a wallet (EOA) and once through a 2-of-3 Safe (the unsigned
 * planners, default `maxReadySteps`, ready steps packed by `toSafeTransactions`; the Safe's batches are
 * executed by an impersonated account in step order, as one MultiSend would run them). Per mode:
 * 1. enable Fuji on a fresh stack (no token reaches it: its pause), admitting the N (subset-only), and
 *    lift the pause;
 * 2. onboard the N on mttp-core toward Fuji (their Fuji counterparts onboarded first, unmeasured), to
 *    the lift of the run's token pause;
 * 3. remove the N (their Fuji counterparts paused outbound first, the drains confirmed).
 * It prints, per flow and mode: steps, transactions, signatures and approval rounds (EOA: one
 * signature per transaction, no rounds; Safe: per batch one round, 2 owner signatures and the execute).
 *
 * Run: `SCALING=1 SCALING_N=2,10,30 with-private-rpcs.sh node --test
 * src/cct/evm/multi-token-pool/planners/planners-scaling.fork.test.ts` from `ccip-sdk` (long).
 */

import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'

import { type JsonRpcProvider, isError } from 'ethers'

import type { ChainGetter } from '../../../../chain.ts'
import type { MultiTokenPoolLaneKey } from '../../../multi-token-pool.ts'
import { mined } from '../../pool-config-manager/operations/fork.test.helpers.ts'
import {
  type Fork,
  FUJI_POOL,
  OPEN_BUCKETS,
  SEPOLIA_POOL,
  fork,
  freshStack,
  impersonate,
  onboarding,
  settled,
  side,
  skip,
} from './__tests__/fork-harness.ts'
import { toSafeTransactions } from './safe.ts'
import type { EnableMultiTokenPoolChainParams, GenerateMultiTokenPoolPlanResult } from './types.ts'

const NS = (process.env.SCALING_N ?? '2').split(',').map(Number)

type Row = { flow: string; steps: number; txs: number; signatures: number; rounds: number }

/** A wallet run's row: one signature per transaction, no approval rounds. */
const walletRow = (flow: string, steps: { hashes?: string[] }[]): Row => {
  // a step recovered after a confirmation timeout carries no hashes: it landed one transaction
  const txs = steps.reduce((n, s) => n + Math.max(s.hashes?.length ?? 1, 1), 0)
  return { flow: `${flow} (EOA)`, steps: steps.length, txs, signatures: txs, rounds: 0 }
}

/**
 * The status of `hash`'s receipt, waiting by hash (never resubmitting): a fork fetching upstream
 * state can take minutes to mine, longer than one wait's timeout.
 */
async function receiptStatus(provider: JsonRpcProvider, hash: string): Promise<number | null> {
  for (let i = 0; ; i++) {
    try {
      return (await provider.waitForTransaction(hash, 1, 180_000))?.status ?? null
    } catch (err) {
      if (i >= 4 || !isError(err, 'TIMEOUT')) throw err
    }
  }
}

/**
 * A Safe run: plan, build the ready wave, pack it with `toSafeTransactions`, execute each batch (an
 * approval round: 2 owner signatures and the execute), and plan again with the landed ids, until no
 * step is ready.
 */
async function safeRun<Nm extends string>(
  provider: JsonRpcProvider,
  safe: string,
  flow: string,
  build: (resume: {
    runId?: string
    landedStepIds: string[]
  }) => Promise<GenerateMultiTokenPoolPlanResult<Nm>>,
): Promise<{ row: Row; last: GenerateMultiTokenPoolPlanResult<Nm> }> {
  const signer = await impersonate(provider, safe)
  const row: Row = { flow: `${flow} (Safe 2-of-3)`, steps: 0, txs: 0, signatures: 0, rounds: 0 }
  const landedStepIds: string[] = []
  let runId: string | undefined
  for (let wave = 0; wave < 60; wave++) {
    const last = await build({ ...(runId && { runId }), landedStepIds })
    runId = last.runId
    if (!last.ready.length) return { row, last }
    const { batches, otherActorSteps } = toSafeTransactions({ ready: last.ready, safe })
    assert.deepEqual(otherActorSteps, [])
    for (const b of batches) {
      for (const call of b.calls) {
        const { hash } = await signer.sendTransaction({ to: call.to, data: call.data })
        assert.equal(await receiptStatus(provider, hash), 1)
      }
      landedStepIds.push(...b.stepIds)
      row.rounds++
      row.signatures += 3
      row.txs++
    }
    row.steps += last.ready.length
  }
  throw new Error(`${flow}: more than 60 waves`)
}

describe(
  'EVM planner scaling (Sepolia and Fuji forks)',
  { skip: skip || !process.env.SCALING, timeout: 14_400_000 },
  () => {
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

    for (const N of NS)
      it(`N = ${N}: enable, onboard and remove, by EOA and by Safe`, async () => {
        const FUJI = fuji.chain.network.chainSelector
        const SEPOLIA = sepolia.chain.network.chainSelector
        const rows: Row[] = []
        for (const mode of ['EOA', 'Safe'] as const) {
          // ── 1. enable Fuji on a fresh stack, admitting N tokens ──
          const stack = await freshStack(sepolia, SEPOLIA_POOL)
          const admitted: string[] = []
          for (let i = 0; i < N; i++)
            admitted.push(
              await (async () => {
                const s = await side(sepolia, stack.poolAddress)
                return s.newToken(1000 * N + i)
              })(),
            )
          const enable: EnableMultiTokenPoolChainParams = {
            poolAddress: stack.poolAddress,
            policy: 'scale-pol',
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
            tokenAddresses: admitted,
            unpause: true,
            evm: { rateLimitDecimals: 18 },
            getChain,
          }
          if (mode === 'EOA') {
            const r = await settled(sepolia.provider, (x) =>
              stack.cct.enableMultiTokenPoolChain({ ...enable, ...x, wallet: stack.wallet }),
            )
            assert.equal(r.blockedBy, undefined, r.blockedBy?.reason ?? '')
            rows.push(walletRow('enable', r.steps as { hashes: string[] }[]))
          } else {
            const { row, last } = await safeRun(sepolia.provider, stack.operator, 'enable', (x) =>
              stack.cct.generateUnsignedEnableMultiTokenPoolChain({
                ...enable,
                ...x,
                sender: stack.operator,
              }),
            )
            assert.equal(last.blockedBy, undefined, last.blockedBy?.reason ?? '')
            rows.push(row)
          }

          // ── 2. onboard N pairs on mttp-core (the Fuji side first, unmeasured) ──
          const [s, f] = [await side(sepolia, SEPOLIA_POOL), await side(fuji, FUJI_POOL)]
          const sTokens: string[] = []
          const fTokens: string[] = []
          for (let i = 0; i < N; i++) {
            sTokens.push(await s.newToken(2000 * N + i))
            fTokens.push(await f.newToken(2000 * N + i))
          }
          const fParams = onboarding(f, fTokens, sTokens, SEPOLIA, getChain)
          const fRun = await settled(fuji.provider, (x) =>
            f.cct.onboardMultiTokenPoolTokens({ ...fParams, ...x, wallet: f.wallet }),
          )
          const sParams = onboarding(s, sTokens, fTokens, FUJI, getChain)
          if (mode === 'EOA') {
            const r = await settled(sepolia.provider, (x) =>
              s.cct.onboardMultiTokenPoolTokens({ ...sParams, ...x, wallet: s.wallet }),
            )
            assert.equal(r.blockedBy, undefined, r.blockedBy?.reason ?? '')
            rows.push(walletRow('onboard', r.steps as { hashes: string[] }[]))
          } else {
            const { row, last } = await safeRun(sepolia.provider, s.operator, 'onboard', (x) =>
              s.cct.generateUnsignedOnboardMultiTokenPoolTokens({
                ...sParams,
                ...x,
                sender: s.operator,
              }),
            )
            assert.equal(last.blockedBy, undefined, last.blockedBy?.reason ?? '')
            rows.push(row)
          }
          // the Fuji side lifts its own pause now that Sepolia is live (unmeasured)
          await settled(
            fuji.provider,
            (x) => f.cct.onboardMultiTokenPoolTokens({ ...fParams, ...x, wallet: f.wallet }),
            { runId: fRun.runId, landedStepIds: fRun.steps.map((st) => st.id) },
          )

          // ── 3. remove the N (Fuji stops sending first; the drains confirmed) ──
          assert.equal(
            await mined(
              fuji.provider,
              f.cct.pauseMultiTokenPoolTokens({
                poolAddress: FUJI_POOL,
                tokenAddresses: fTokens,
                direction: 'outbound',
                wallet: f.wallet,
              }),
            ),
            1,
          )
          const removal: Row = {
            flow: `remove (${mode === 'EOA' ? 'EOA' : 'Safe 2-of-3'})`,
            steps: 0,
            txs: 0,
            signatures: 0,
            rounds: 0,
          }
          for (const tokenAddress of sTokens) {
            const confirmClosing: MultiTokenPoolLaneKey[] = [
              { tokenAddress, remoteChainSelector: FUJI },
            ]
            const params = {
              poolAddress: SEPOLIA_POOL,
              tokenAddress,
              registryAddress: s.router,
              getChain,
              evm: { confirmClosing },
            }
            const one =
              mode === 'EOA'
                ? await settled(sepolia.provider, (x) =>
                    s.cct.removeMultiTokenPoolToken({ ...params, ...x, wallet: s.wallet }),
                  ).then((r) => {
                    assert.equal(r.blockedBy, undefined, r.blockedBy?.reason ?? '')
                    return walletRow('remove', r.steps as { hashes: string[] }[])
                  })
                : await safeRun(sepolia.provider, s.operator, 'remove', (x) =>
                    s.cct.generateUnsignedRemoveMultiTokenPoolToken({
                      ...params,
                      ...x,
                      sender: s.operator,
                    }),
                  ).then(({ row, last }) => {
                    assert.equal(last.blockedBy, undefined, last.blockedBy?.reason ?? '')
                    return row
                  })
            for (const k of ['steps', 'txs', 'signatures', 'rounds'] as const) removal[k] += one[k]
          }
          rows.push(removal)
          console.log(`E10 scaling N=${N} ${mode}`, JSON.stringify(rows.slice(-3)))
        }
        console.log(`E10 scaling N=${N}`, JSON.stringify(rows))
      })
  },
)
