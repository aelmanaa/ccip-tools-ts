import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { Interface, getCreateAddress } from 'ethers'

import type { EVMChain } from '../../evm/index.ts'
import type { UnsignedEVMTx } from '../../evm/types.ts'
import { networkInfo } from '../../networks.ts'
import { CCTParamsInvalidError, CCTTxFailedError } from '../errors.ts'
import { type DeployArtifact, EVMDeployOperation, EVMOperation, callTx } from './operation.ts'
import { DEFAULT_CONFIRM_TIMEOUT_MS } from './submit.ts'

const SENDER = '0x' + '11'.repeat(20)
const DEPLOYED = getCreateAddress({ from: SENDER, nonce: 0 })
const HASH = '0x' + 'ab'.repeat(32)

class TestDeploy extends EVMDeployOperation<{}> {
  readonly name = 'testDeploy'

  protected artifact(): DeployArtifact {
    return { contract: 'Test', iface: new Interface([]), bytecode: '0x00' }
  }

  protected encode(): string {
    return '0x'
  }
}

class TestOperation extends EVMOperation<{ sender?: string }> {
  readonly name = 'testOperation'
  sender?: string
  transaction?: UnsignedEVMTx['transactions'][number]

  protected buildUnsigned(_chain: EVMChain, params: { sender?: string }) {
    this.sender = params.sender
    const unsigned = callTx(SENDER, '0x')
    this.transaction = unsigned.transactions[0]
    return unsigned
  }
}

function stubChain(): EVMChain {
  return {
    network: networkInfo('ethereum-testnet-sepolia-base-1'),
    provider: {} as never,
    logger: { debug() {}, info() {}, warn() {}, error() {} },
    nextNonce: async () => 0,
    rollbackNonce: () => {},
  } as unknown as EVMChain
}

function fakeSigner(contractAddress: string | null, waits: (number | undefined)[] = []) {
  return {
    signTransaction: () => Promise.resolve('0x'),
    getAddress: () => Promise.resolve(SENDER),
    populateTransaction: (tx: unknown) => Promise.resolve({ ...(tx as object) }),
    sendTransaction: () =>
      Promise.resolve({
        hash: HASH,
        wait: (_confirms?: number, timeout?: number) => {
          waits.push(timeout)
          return Promise.resolve({ status: 1, contractAddress })
        },
      }),
  }
}

describe('EVMOperation', () => {
  it('uses the wallet as sender and pins the chain ID', async () => {
    const operation = new TestOperation()
    await operation.execute(stubChain(), { wallet: fakeSigner(null) })

    assert.equal(operation.sender, SENDER)
    assert.equal(operation.transaction?.chainId, stubChain().network.chainId)
  })

  it('rejects a sender other than the signing wallet', async () => {
    await assert.rejects(
      () =>
        new TestOperation().execute(stubChain(), {
          wallet: fakeSigner(null),
          sender: DEPLOYED,
        }),
      (error: unknown) => error instanceof CCTParamsInvalidError,
    )
  })
})

describe('confirmTimeoutMs reaches the confirmation wait (confirm-timeout review M6)', () => {
  it("EVMOperation: the caller's limit, else the default", async () => {
    const waits: (number | undefined)[] = []
    await new TestOperation().execute(stubChain(), {
      wallet: fakeSigner(null, waits),
      confirmTimeoutMs: 77_000,
    })
    await new TestOperation().execute(stubChain(), { wallet: fakeSigner(null, waits) })
    assert.deepEqual(waits, [77_000, DEFAULT_CONFIRM_TIMEOUT_MS])
  })

  it("EVMDeployOperation: the caller's limit, else the default", async () => {
    const waits: (number | undefined)[] = []
    await new TestDeploy().execute(stubChain(), {
      wallet: fakeSigner(DEPLOYED, waits),
      confirmTimeoutMs: 88_000,
    })
    await new TestDeploy().execute(stubChain(), { wallet: fakeSigner(DEPLOYED, waits) })
    assert.deepEqual(waits, [88_000, DEFAULT_CONFIRM_TIMEOUT_MS])
  })
})

describe('EVMDeployOperation', () => {
  it('accepts a lowercase receipt contract address', async () => {
    const result = await new TestDeploy().execute(stubChain(), {
      wallet: fakeSigner(DEPLOYED.toLowerCase()),
    })
    assert.equal(result.contractAddress, DEPLOYED)
  })

  it('rejects a substituted receipt contract address', async () => {
    const returnedAddress = '0x' + '77'.repeat(20)
    await assert.rejects(
      () =>
        new TestDeploy().execute(stubChain(), {
          wallet: fakeSigner(returnedAddress),
        }),
      (error: unknown) =>
        error instanceof CCTTxFailedError &&
        error.context.expectedAddress === DEPLOYED &&
        error.context.returnedAddress === returnedAddress &&
        error.recovery ===
          'Verify the RPC endpoint; the expected deployment address is in context.expectedAddress.',
    )
  })

  it('rejects a missing receipt contract address', async () => {
    await assert.rejects(
      () => new TestDeploy().execute(stubChain(), { wallet: fakeSigner(null) }),
      (error: unknown) =>
        error instanceof CCTTxFailedError &&
        error.context.expectedAddress === DEPLOYED &&
        error.context.returnedAddress === null &&
        error.recovery ===
          'Verify the RPC endpoint; the expected deployment address is in context.expectedAddress.',
    )
  })

  it('rejects a malformed receipt contract address', async () => {
    await assert.rejects(
      () =>
        new TestDeploy().execute(stubChain(), {
          wallet: fakeSigner('not-an-address'),
        }),
      (error: unknown) =>
        error instanceof CCTTxFailedError &&
        error.context.expectedAddress === DEPLOYED &&
        error.context.returnedAddress === 'not-an-address' &&
        error.recovery ===
          'Verify the RPC endpoint; the expected deployment address is in context.expectedAddress.',
    )
  })
})
