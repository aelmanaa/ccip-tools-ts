import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { getAddress } from 'ethers'

import { CCTParamsInvalidError } from '../../../errors.ts'
import { parseRemoval } from './remove-token.ts'

const POOL = getAddress('0x' + '91'.repeat(20))
const T1 = getAddress('0x' + 'a1'.repeat(20))
const T2 = getAddress('0x' + 'a2'.repeat(20))
const FUJI = 14767482510784806043n

const refusedAt = (param: string) => (e: unknown) =>
  e instanceof CCTParamsInvalidError && e.context.param === param

describe('removeMultiTokenPoolToken: the input, refused before any RPC', () => {
  it('parses the two attestations apart: the drain never stands for the remote stop (B1)', () => {
    const lane = { tokenAddress: T1, remoteChainSelector: FUJI }
    const parsed = parseRemoval('op', {
      poolAddress: POOL,
      tokenAddress: T1.toLowerCase(),
      evm: { confirmInFlightDrained: [lane] },
    })
    assert.deepEqual(parsed.tokens, [T1])
    assert.equal(parsed.chunkSize, 50)
    assert.ok(parsed.drained.has(`${T1}:${FUJI}`))
    assert.equal(parsed.remoteStopped.size, 0)
    // a drained lane is one the writes close: the ops' guard gets it
    assert.deepEqual(parsed.confirmClosing, [lane])
    // confirmClosing alone confirms neither wait
    const guardOnly = parseRemoval('op', {
      poolAddress: POOL,
      tokenAddress: T1,
      evm: { confirmClosing: [lane] },
    })
    assert.equal(guardOnly.drained.size + guardOnly.remoteStopped.size, 0)
    assert.throws(
      () =>
        parseRemoval('op', {
          poolAddress: POOL,
          tokenAddress: T1,
          evm: {
            confirmRemoteOutboundStopped: [{ tokenAddress: T1, remoteChainSelector: 1 as never }],
          },
        }),
      refusedAt('evm.confirmRemoteOutboundStopped[0].remoteChainSelector'),
    )
  })

  it('refuses a zero token, a bad registry, a bad confirmed lane and a Solana block', () => {
    assert.throws(
      () => parseRemoval('op', { poolAddress: POOL, tokenAddress: '0x' + '00'.repeat(20) }),
      refusedAt('tokenAddress'),
    )
    assert.throws(
      () => parseRemoval('op', { poolAddress: POOL, tokenAddress: T1, registryAddress: '0x12' }),
      refusedAt('registryAddress'),
    )
    assert.throws(
      () =>
        parseRemoval('op', {
          poolAddress: POOL,
          tokenAddress: T1,
          evm: {
            confirmClosing: [{ tokenAddress: T1, remoteChainSelector: 1 as unknown as bigint }],
          },
        }),
      refusedAt('evm.confirmClosing[0].remoteChainSelector'),
    )
    assert.throws(
      () => parseRemoval('op', { poolAddress: POOL, tokenAddress: T1, solana: {} as never }),
      refusedAt('solana'),
    )
  })

  it('batches evm.tokenAddresses after tokenAddress, each once, with a positive chunk size', () => {
    const parsed = parseRemoval('op', {
      poolAddress: POOL,
      tokenAddress: T1,
      evm: { tokenAddresses: [T2.toLowerCase()], chunkSize: 1 },
    })
    assert.deepEqual(parsed.tokens, [T1, T2])
    assert.equal(parsed.chunkSize, 1)
    const at = (evm: object, param: string) =>
      assert.throws(
        () => parseRemoval('op', { poolAddress: POOL, tokenAddress: T1, evm }),
        refusedAt(param),
      )
    at({ tokenAddresses: T2 }, 'evm.tokenAddresses')
    at({ tokenAddresses: [T1] }, 'evm.tokenAddresses')
    at({ tokenAddresses: ['0x' + '00'.repeat(20)] }, 'evm.tokenAddresses[0]')
    at({ chunkSize: 0 }, 'evm.chunkSize')
  })

  it('refuses the Solana fee payer on EVM (m5)', () => {
    assert.throws(
      () => parseRemoval('op', { poolAddress: POOL, tokenAddress: T1, payer: '0x1' } as never),
      refusedAt('payer'),
    )
  })
})
