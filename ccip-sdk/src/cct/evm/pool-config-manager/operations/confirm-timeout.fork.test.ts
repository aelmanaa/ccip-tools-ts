/**
 * `confirmTimeoutMs` on a slow chain, on its own anvil fork of Sepolia (interval mining, automine
 * off), signed by the impersonated operator of the live "v5v9" MTTP stack. The fork is discarded
 * after the case, so no snapshot revert leaves the SDK's nonce cache or read-after-write floor ahead
 * of another case's chain.
 */

import assert from 'node:assert/strict'
import { execSync } from 'node:child_process'
import { Console } from 'node:console'
import { type AddressInfo, createServer } from 'node:net'
import { after, before, describe, it } from 'node:test'

import type { JsonRpcProvider } from 'ethers'
import { Instance } from 'prool'

import { rpcEndpoint } from '../../../../../../scripts/test-endpoints.ts'
import { forkProvider, withForkRetry } from '../../../../evm/fork-retry.test.helpers.ts'
import { EVMChain } from '../../../../evm/index.ts'
import { CCTTxNotConfirmedError } from '../../../errors.ts'
import { EVMTokenManager } from '../../index.ts'
import { mttpForkOptions } from './fork.test.helpers.ts'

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

const V5V9_POOL = '0x6304228a2908E45fC87f6cc685E6fC309f5A8624'
const V5V9_OPERATOR = '0x9d087fC03ae39b088326b67fA3C788236645b717'

describe('confirmTimeoutMs (Sepolia fork, slow mining)', { skip, timeout: 600_000 }, () => {
  let instance: ReturnType<typeof Instance.anvil> | undefined
  let chain: EVMChain
  let cct: EVMTokenManager
  let deployed = false

  before(async () => {
    instance = Instance.anvil(
      {
        forkUrl: rpcEndpoint('RPC_SEPOLIA'),
        chainId: 11155111,
        port: await freePort(),
        ...mttpForkOptions('RPC_SEPOLIA'),
      },
      {},
    )
    await instance.start()
    const provider = await forkProvider(instance, { logger: testLogger })
    chain = await EVMChain.fromProvider(provider, { apiClient: null, logger: testLogger })
    cct = EVMTokenManager.fromChain(chain)
    deployed = await cct.isMultiTokenPool({ poolAddress: V5V9_POOL })
    await provider.send('anvil_impersonateAccount', [V5V9_OPERATOR])
    await provider.send('anvil_setBalance', [V5V9_OPERATOR, '0x56BC75E2D63100000'])
  })

  after(async () => {
    chain.provider.destroy()
    await instance?.stop()
  })

  it('a slow chain ends a signed write with its hash, retryable; a longer limit waits it out', async (t) => {
    if (!deployed) return t.skip('mttp v5v9 not deployed')
    const provider = chain.provider as JsonRpcProvider
    const wallet = await provider.getSigner(V5V9_OPERATOR)
    const { tokens } = await withForkRetry(() =>
      cct.getMultiTokenPoolConfiguredTokens({ poolAddress: V5V9_POOL }),
    )
    const token = tokens[0]!
    // a slow chain: no block per transaction, one every 8 seconds
    await provider.send('evm_setAutomine', [false])
    await provider.send('evm_setIntervalMining', [8])
    const short = await cct
      .pauseMultiTokenPoolTokens({
        poolAddress: V5V9_POOL,
        tokenAddresses: [token],
        direction: 'outbound',
        wallet,
        confirmTimeoutMs: 2_000,
      })
      .then(
        () => undefined,
        (e: unknown) => e,
      )
    assert.ok(short instanceof CCTTxNotConfirmedError && short.isTransient, String(short))
    const hash = String(short.context.txHash)
    // the transaction was sent and still lands: wait for it by its hash, as a caller resumes
    // (an immediate getTransactionReceipt can return ethers' ~250 ms cached null of the SDK's own
    // late check)
    await provider.send('evm_mine', [])
    assert.equal((await provider.waitForTransaction(hash, 1, 30_000))?.status, 1)
    // a limit above the block time waits it out
    const long = await cct.pauseMultiTokenPoolTokens({
      poolAddress: V5V9_POOL,
      tokenAddresses: [token],
      direction: 'inbound',
      wallet,
      confirmTimeoutMs: 60_000,
    })
    assert.equal((await provider.getTransactionReceipt(long.hash))?.status, 1)
  })
})
