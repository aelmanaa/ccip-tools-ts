/**
 * PX-E2: the unsigned planner transactions sent with exactly the `gasLimit` they carry (no wallet
 * re-estimation, as an ethers or viem script, a relayer or most wallets send them) never run out of
 * gas. Each ready step's limit, its gas used, and the ratio are logged.
 */

import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'

import { Wallet } from 'ethers'

import type { ChainGetter } from '../../../../chain.ts'
import '../../../../solana/index.ts'
import { withForkRetry } from '../../../../evm/fork-retry.test.helpers.ts'
import { CCTParamsInvalidError } from '../../../errors.ts'
import {
  type Fork,
  FUJI_POOL,
  SEPOLIA_POOL,
  fork,
  onboarding,
  side,
  skip,
} from './__tests__/fork-harness.ts'

describe(
  'unsigned planner gas limits hold when sent as given (PX-E2)',
  { skip, timeout: 1_200_000 },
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

    it('onboarding, wave by wave: every unsigned tx carries a gasLimit, and none runs out of it', async () => {
      const [s, f] = [await side(sepolia, SEPOLIA_POOL), await side(fuji, FUJI_POOL)]
      const [sToken, fToken] = [await s.newToken(1), await f.newToken(1)]
      const params = onboarding(s, [sToken], [fToken], fuji.chain.network.chainSelector, getChain)
      let runId: string | undefined
      const landed: string[] = []
      const rows: string[] = []
      for (let wave = 0; wave < 20; wave++) {
        const g = await withForkRetry(() =>
          s.cct.generateUnsignedOnboardMultiTokenPoolTokens({
            ...params,
            sender: s.operator,
            ...(runId && { runId }),
            landedStepIds: landed,
          }),
        )
        runId = g.runId
        if (!g.ready.length) break
        for (const r of g.ready) {
          for (const tx of r.transaction.transactions) {
            assert.notEqual(tx.gasLimit, undefined, `${r.step.name} carries no gasLimit`)
            const from = r.step.signer.address ?? s.operator
            await sepolia.provider.send('anvil_impersonateAccount', [from])
            await sepolia.provider.send('anvil_setBalance', [from, '0x56BC75E2D63100000'])
            const signer = await sepolia.provider.getSigner(from)
            const sent = await signer.sendTransaction({
              to: tx.to,
              data: tx.data,
              ...(tx.value != null && { value: tx.value }),
              gasLimit: tx.gasLimit,
            })
            const receipt = await sepolia.provider.waitForTransaction(sent.hash)
            const limit = BigInt(tx.gasLimit!)
            rows.push(
              `${r.step.name}: limit ${limit} used ${receipt?.gasUsed} (${Number((receipt!.gasUsed * 1000n) / limit) / 10}%)`,
            )
            assert.equal(receipt?.status, 1, `${r.step.name} reverted at its own gasLimit ${limit}`)
            assert.ok(receipt!.gasUsed < limit, `${r.step.name} used all of ${limit}`)
          }
          landed.push(r.step.id)
        }
      }
      console.log(rows.join('\n'))
      assert.ok(rows.length >= 5, rows.join('\n'))
    })

    it('PX-E1: a single-op unsigned build with sender carries a gasLimit, and lands sent at exactly it', async () => {
      const s = await side(sepolia, SEPOLIA_POOL)
      const token = await s.newToken(1)
      const built = await withForkRetry(() =>
        s.cct.generateUnsignedPauseMultiTokenPoolTokens({
          poolAddress: SEPOLIA_POOL,
          tokenAddresses: [token],
          direction: 'outbound',
          sender: s.operator,
        }),
      )
      const tx = built.transactions[0]!
      assert.notEqual(tx.gasLimit, undefined, 'carries no gasLimit')
      const sent = await s.wallet.sendTransaction({
        to: tx.to!,
        data: tx.data!,
        gasLimit: tx.gasLimit!,
      })
      const receipt = await sepolia.provider.waitForTransaction(sent.hash)
      console.log(`pauseMultiTokenPoolTokens: limit ${tx.gasLimit} used ${receipt?.gasUsed}`)
      assert.equal(receipt?.status, 1, 'reverted at its own gasLimit')
      // without sender a role-gated call cannot be estimated: no limit, never a guess
      const bare = await withForkRetry(() =>
        s.cct.generateUnsignedPauseMultiTokenPoolTokens({
          poolAddress: SEPOLIA_POOL,
          tokenAddresses: [token],
          direction: 'inbound',
        }),
      )
      assert.equal(bare.transactions[0]!.gasLimit, undefined)
    })

    it('PX-O2: a step whose actor defaulted to a sender without its role names actors as the remedy', async () => {
      const [s, f] = [await side(sepolia, SEPOLIA_POOL), await side(fuji, FUJI_POOL)]
      const [sToken, fToken] = [await s.newToken(1), await f.newToken(1)]
      const stranger = Wallet.createRandom().address
      await assert.rejects(
        withForkRetry(() =>
          s.cct.generateUnsignedOnboardMultiTokenPoolTokens({
            ...onboarding(s, [sToken], [fToken], fuji.chain.network.chainSelector, getChain),
            sender: stranger,
          }),
        ),
        (e: unknown) => {
          assert.ok(e instanceof CCTParamsInvalidError, String(e))
          assert.equal(e.context.param, 'sender')
          assert.match(
            String(e.context.reason),
            /defaulted to sender .*name the account that holds it in actors/,
          )
          return true
        },
      )
    })
  },
)
