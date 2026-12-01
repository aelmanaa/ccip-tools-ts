import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import type { EVMChain } from '../../../evm/index.ts'
import { withGasMargin } from './write-operation.ts'

const TO = '0x' + '11'.repeat(20)
const SENDER = '0x' + '22'.repeat(20)

const chainWith = (estimateGas: () => Promise<bigint>) =>
  ({ provider: { estimateGas } }) as unknown as EVMChain

describe('MTTP writes: the gas margin (live P2 headroom finding)', () => {
  it('sends 20% over the estimate, keeps a limit the builder set, and leaves a failed estimate unset', async () => {
    const tx = (gasLimit?: bigint) => ({
      family: 'EVM' as const,
      transactions: [{ to: TO, data: '0x01', ...(gasLimit !== undefined && { gasLimit }) }],
    })
    const ok = chainWith(() => Promise.resolve(100_000n))
    assert.equal((await withGasMargin(ok, SENDER, tx())).transactions[0]!.gasLimit, 120_000n)
    assert.equal((await withGasMargin(ok, SENDER, tx(77n))).transactions[0]!.gasLimit, 77n)
    const fails = chainWith(() => Promise.reject(new Error('execution reverted')))
    assert.equal((await withGasMargin(fails, SENDER, tx())).transactions[0]!.gasLimit, undefined)
  })
})
