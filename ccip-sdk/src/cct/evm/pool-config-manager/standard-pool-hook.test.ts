import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { ZeroAddress, makeError } from 'ethers'

import type { EVMChain } from '../../../evm/index.ts'
import { parseTypeAndVersion } from '../../../utils.ts'
import { TokenPoolVersion, getTokenPoolInterface } from '../token-pool/contracts.ts'
import { standardPoolHook } from './guard-facts.ts'

const POOL = '0x' + '11'.repeat(20)
const HOOKS = '0x' + '44'.repeat(20)

/** A standard remote pool: `typeAndVersion` as given, `getAdvancedPoolHooks()` answering `hooks`. */
function remote(typeAndVersion: string, hooks = HOOKS, transport = false): EVMChain {
  const v2 = getTokenPoolInterface('BurnMintTokenPool', TokenPoolVersion.V2_0_0)
  return {
    provider: {
      call: async ({ data }: { data: string }) => {
        if (transport) throw makeError('rate limited', 'SERVER_ERROR')
        if (data.startsWith(v2.getFunction('getAdvancedPoolHooks')!.selector))
          return v2.encodeFunctionResult('getAdvancedPoolHooks', [hooks])
        throw makeError('execution reverted', 'CALL_EXCEPTION')
      },
    },
    logger: { debug() {}, info() {}, warn() {}, error() {} },
    typeAndVersion: () => Promise.resolve(parseTypeAndVersion(typeAndVersion)),
  } as unknown as EVMChain
}

describe("a standard remote pool's hook, through main's getAdvancedPoolHooks (E8 re-check minor)", () => {
  it('reads a bound hook, the zero address as none, and a pre-v2 pool as hook-free', async () => {
    assert.deepEqual(await standardPoolHook(remote('BurnMintTokenPool 2.0.0'), POOL), {
      remoteHasHook: true,
    })
    assert.deepEqual(await standardPoolHook(remote('BurnMintTokenPool 2.0.0', ZeroAddress), POOL), {
      remoteHasHook: false,
    })
    assert.deepEqual(await standardPoolHook(remote('BurnMintTokenPool 1.5.1'), POOL), {
      remoteHasHook: false,
    })
  })

  it('leaves a pool it cannot read unread, and propagates a transport error', async () => {
    assert.deepEqual(await standardPoolHook(remote('SomeOtherPool 2.0.0'), POOL), {})
    await assert.rejects(
      standardPoolHook(remote('BurnMintTokenPool 2.0.0', HOOKS, true), POOL),
      (e: unknown) => String(e).includes('rate limited'),
    )
  })
})
