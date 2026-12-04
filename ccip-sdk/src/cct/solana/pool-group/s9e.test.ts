/**
 * S9e units: the IDL re-vendored at 7b2843b (binary `T`: the fix round's errors from the IDL), and
 * `simulateProviderSends` (one simulated send per provider lane, the engine write before it).
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { Keypair, PublicKey, TransactionInstruction } from '@solana/web3.js'
import { sha256, toUtf8Bytes } from 'ethers'

import '../../../index.ts'
import { CCIPSourcePoolRevertError } from '../../../errors/index.ts'
import type { SolanaChain } from '../../../solana/index.ts'
import { deriveTokenPoolGlobalConfigPda } from '../programs/token-pool.ts'
import { poolGroupsCoder } from './accounts.ts'
import { simulateProviderSends } from './operations/provider-sends.ts'
import { POOL_GROUP_PROGRAM_ERROR_RECOVERY, poolGroupProgramError } from './program-errors.ts'
import { POOL_GROUPS_PROGRAM_IDL } from './program.ts'

const PROGRAM = Keypair.generate().publicKey
const ROUTER = Keypair.generate().publicKey
const lane = (n: number) => ({
  tokenAddress: Keypair.generate().publicKey.toBase58(),
  remoteChainSelector: BigInt(n),
})

describe('S9e: the IDL at 7b2843b', () => {
  it("6157 and 6158 are the IDL's, appended after 6156 with their messages and recovery rows", () => {
    const errors = POOL_GROUPS_PROGRAM_IDL.errors
    const tail = errors.filter((e) => e.code >= 6156).map((e) => [e.code, e.name])
    assert.deepEqual(tail, [
      [6156, 'ProviderRequiresLongPoolData'],
      [6157, 'EnginePoolDataMissing'],
      [6158, 'EngineSwapTooManyAccounts'],
    ])
    assert.match(errors.find((e) => e.code === 6157)!.msg, /0x01 marker/)
    assert.match(errors.find((e) => e.code === 6158)!.msg, /64 account locks/)
    for (const name of ['EnginePoolDataMissing', 'EngineSwapTooManyAccounts'] as const)
      assert.ok(POOL_GROUP_PROGRAM_ERROR_RECOVERY[name], name)
    // the text is built from the IDL row and the recovery, no side table
    assert.match(
      poolGroupProgramError(6158).text,
      /^EngineSwapTooManyAccounts \(This engine swap with detach exceeds 64 account locks.*\): pass skipDetach: true/,
    )
  })
})

describe('S9e: simulateProviderSends', () => {
  /** A chain whose PoolConfig names `router` (or none), and whose sends answer `answer`. */
  function chainFor(
    router: PublicKey | null,
    answer: (lane: {
      token: string
      prelude?: { instructions: TransactionInstruction[] }
    }) => unknown,
  ) {
    const calls: { token: string; onRamp: string; originalSender?: string; prelude: number }[] = []
    const config = router
      ? (() => {
          const value = poolGroupsCoder.types.decode<Record<string, unknown>>(
            'PoolConfig',
            Buffer.alloc(4096),
          )
          Object.assign(value, { version: 1, router, rmnRemote: router })
          const disc = Buffer.from(sha256(toUtf8Bytes('account:PoolConfig')).slice(2, 18), 'hex')
          return {
            data: Buffer.concat([disc, poolGroupsCoder.types.encode('PoolConfig', value)]),
            owner: PROGRAM,
            lamports: 1,
            executable: false,
          }
        })()
      : null
    const chain = {
      connection: {
        getAccountInfo: (key: PublicKey) =>
          Promise.resolve(key.equals(deriveTokenPoolGlobalConfigPda(PROGRAM)) ? config : null),
      },
      simulateLockOrBurn: (opts: {
        onRamp: string
        token: string
        originalSender?: string
        prelude?: { instructions: TransactionInstruction[] }
      }) => {
        calls.push({
          token: opts.token,
          onRamp: opts.onRamp,
          ...(opts.originalSender && { originalSender: opts.originalSender }),
          prelude: opts.prelude?.instructions.length ?? 0,
        })
        const out = answer(opts)
        return out instanceof Error ? Promise.reject(out) : Promise.resolve(out)
      },
    } as unknown as SolanaChain
    return { chain, calls }
  }

  const write = new TransactionInstruction({ programId: PROGRAM, keys: [], data: Buffer.from([1]) })
  const budget = new TransactionInstruction({
    programId: new PublicKey('ComputeBudget111111111111111111111111111111'),
    keys: [],
    data: Buffer.from([2]),
  })

  it('reports ok with the pool data, a pool refusal by name, and any other failure as error, per lane in order', async () => {
    const [a, b, c] = [lane(1), lane(2), lane(3)]
    const sender = Keypair.generate().publicKey
    const { chain, calls } = chainFor(ROUTER, ({ token }) => {
      if (token === a.tokenAddress) return { destPoolData: '0xabcd' }
      if (token === b.tokenAddress)
        return new CCIPSourcePoolRevertError('EnginePoolDataMissing (6157): …', {
          context: { error: 'EnginePoolDataMissing' },
        })
      return new Error('too large')
    })
    const out = await simulateProviderSends(
      chain,
      PROGRAM,
      [a, b, c],
      { instructions: [budget, write] },
      sender,
    )
    assert.deepEqual(out, [
      { ...a, outcome: 'ok', destPoolData: '0xabcd' },
      { ...b, outcome: 'refused', error: 'EnginePoolDataMissing' },
      { ...c, outcome: 'error', error: 'too large' },
    ])
    // the Router from the pool program's config, the payer as sender, the write without its budget
    for (const call of calls) {
      assert.equal(call.onRamp, ROUTER.toBase58())
      assert.equal(call.originalSender, sender.toBase58())
      assert.equal(call.prelude, 1)
    }
  })

  it('a pool program without a PoolConfig gives an error per lane, never a throw', async () => {
    const { chain, calls } = chainFor(null, () => ({ destPoolData: '0x' }))
    const out = await simulateProviderSends(
      chain,
      PROGRAM,
      [lane(1)],
      { instructions: [write] },
      PROGRAM,
    )
    assert.equal(out[0]!.outcome, 'error')
    assert.match(out[0]!.error ?? '', /names no Router/)
    assert.equal(calls.length, 0)
  })
})
