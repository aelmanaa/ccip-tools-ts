import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { makeError } from 'ethers'

import { CCTParamsInvalidError } from '../../errors.ts'
import { assertNotZkSyncVM, isZkSyncVM } from './zksync.ts'

const chainAnswering = (answer: () => Promise<unknown>) => {
  let calls = 0
  return {
    chain: {
      provider: {
        send: (method: string) => {
          calls++
          assert.equal(method, 'zks_L1ChainId')
          return answer()
        },
      },
      network: { name: 'test-chain' },
    } as never,
    calls: () => calls,
  }
}
const rpcError = (code: number, message: string) =>
  makeError('could not coalesce error', 'UNKNOWN_ERROR', { error: { code, message } })

describe('zkSync VM detection (C-8)', () => {
  it('a node answering zks_L1ChainId is a zkSync VM chain: the deploy is refused', async () => {
    const { chain } = chainAnswering(async () => '0xaa36a7')
    assert.equal(await isZkSyncVM(chain), true)
    await assert.rejects(
      assertNotZkSyncVM(chain, 'deployPoolConfigManager'),
      (e: unknown) =>
        e instanceof CCTParamsInvalidError &&
        e.context.param === 'chain' &&
        /zkSync VM.*adopt them/.test(e.message),
    )
  })

  it('a "no such method" answer, by code or by message, is an EVM chain; probed once', async () => {
    for (const err of [
      rpcError(-32601, 'Method not found'),
      rpcError(-32600, 'Unsupported method: zks_L1ChainId'),
      rpcError(-32000, 'the method zks_L1ChainId does not exist/is not available'),
    ]) {
      const { chain, calls } = chainAnswering(async () => {
        throw err
      })
      assert.equal(await isZkSyncVM(chain), false)
      await assertNotZkSyncVM(chain, 'op')
      assert.equal(calls(), 1)
    }
  })

  it('only a chain id answer is a zkSync VM node (a node or stub answering null is not)', async () => {
    assert.equal(await isZkSyncVM(chainAnswering(async () => null).chain), false)
    assert.equal(await isZkSyncVM(chainAnswering(async () => '0x').chain), false)
  })

  it('a chain named zkSync is refused without a probe; a refused probe names itself (review minor 9)', async () => {
    const { chain, calls } = chainAnswering(async () => {
      throw rpcError(-32601, 'Method not found')
    })
    const named = { ...(chain as object), network: { name: 'ethereum-testnet-sepolia-zksync-1' } }
    await assert.rejects(assertNotZkSyncVM(named as never, 'op'), /zkSync VM/)
    assert.equal(calls(), 0)
    const gated = chainAnswering(async () => {
      throw rpcError(-32003, 'method not whitelisted')
    })
    await assert.rejects(
      assertNotZkSyncVM(gated.chain, 'op'),
      (e: unknown) =>
        e instanceof CCTParamsInvalidError && /refused the zks_L1ChainId probe/.test(e.message),
    )
  })

  it('fails closed: any other failure propagates, and is probed again next time', async () => {
    let fail = true
    const { chain, calls } = chainAnswering(async () => {
      if (fail) throw rpcError(-32005, 'rate limited')
      throw rpcError(-32601, 'Method not found')
    })
    await assert.rejects(isZkSyncVM(chain), /could not coalesce/)
    fail = false
    assert.equal(await isZkSyncVM(chain), false)
    assert.equal(calls(), 2)
  })
})
