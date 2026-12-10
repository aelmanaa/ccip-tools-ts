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
import { canonicalHash } from '../../canonical.ts'
import type { MultiTokenPoolSnapshot } from '../../multi-token-pool.ts'
import { deriveTokenPoolGlobalConfigPda } from '../programs/token-pool.ts'
import { poolGroupsCoder } from './accounts.ts'
import { CheckPoolGroupSnapshot, proposalTransactions } from './operations/multi-token-pool.ts'
import { simulateProviderSends } from './operations/provider-sends.ts'
import { POOL_GROUP_PROGRAM_ERROR_RECOVERY, poolGroupProgramError } from './program-errors.ts'
import { POOL_GROUPS_PROGRAM_IDL } from './program.ts'
import { poolGroupInstructionsHash } from './snapshot.ts'

const PROGRAM = Keypair.generate().publicKey
const ROUTER = Keypair.generate().publicKey
const lane = (n: number) => ({
  tokenAddress: Keypair.generate().publicKey.toBase58(),
  remoteChainSelector: BigInt(n),
})

describe('S9e: the IDL at 7b2843b', () => {
  it("6157 and 6158 are the IDL's, appended after 6156 with their messages and recovery rows", () => {
    const errors = POOL_GROUPS_PROGRAM_IDL.errors
    // 2i appends after them (by name in the SDK: codes shift as 2i groups merge)
    const tail = errors.filter((e) => e.code >= 6156 && e.code <= 6158).map((e) => [e.code, e.name])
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
        getMultipleAccountsInfo: (keys: PublicKey[]) =>
          Promise.resolve(
            keys.map((key) =>
              key.equals(deriveTokenPoolGlobalConfigPda(PROGRAM)) ? config : null,
            ),
          ),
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

  it("S10b review m1: the caller's policyEngineErrors reaches every lane's simulation", async () => {
    const policyEngineErrors = () => undefined
    const seen: unknown[] = []
    const { chain } = chainFor(ROUTER, (opts) => {
      seen.push((opts as { policyEngineErrors?: unknown }).policyEngineErrors)
      return { destPoolData: '0x' }
    })
    await simulateProviderSends(
      chain,
      PROGRAM,
      [lane(1), lane(2)],
      { instructions: [write] },
      PROGRAM,
      policyEngineErrors,
    )
    assert.deepEqual(seen, [policyEngineErrors, policyEngineErrors])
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

  it('S9e review m2: a failed PoolConfig read is an error naming the failure, not "no Router"', async () => {
    const { chain, calls } = chainFor(ROUTER, () => ({ destPoolData: '0x' }))
    Object.assign(chain.connection, {
      getMultipleAccountsInfo: () => Promise.reject(new Error('429 Too Many Requests')),
    })
    const out = await simulateProviderSends(
      chain,
      PROGRAM,
      [lane(1), lane(2)],
      { instructions: [write] },
      PROGRAM,
    )
    for (const r of out) {
      assert.equal(r.outcome, 'error')
      assert.match(r.error ?? '', /PoolConfig failed: 429 Too Many Requests/)
      assert.doesNotMatch(r.error ?? '', /names no Router/)
    }
    assert.equal(calls.length, 0)
  })
})

describe('S9e review M1: a proposal re-check judges with the lookup tables it compiles with', () => {
  const ix = new TransactionInstruction({ programId: PROGRAM, keys: [], data: Buffer.from([1]) })
  const [t1, t2] = [Keypair.generate().publicKey, Keypair.generate().publicKey]

  it("keeps an unsigned transaction's lookupTables (by key, any copy) and a Squads transaction's addresses, each once", () => {
    const [one, two] = proposalTransactions('op', {
      poolProgramAddress: PROGRAM.toBase58(),
      poolGroupAddress: PROGRAM.toBase58(),
      snapshot: {} as never,
      transactions: [
        // a table from another web3.js copy is read by its key
        { instructions: [ix], lookupTables: [{ key: t1 } as never] },
        {
          instructions: [ix],
          lookupTables: [{ key: t1 } as never],
          lookupTableAddresses: [t2.toBase58(), t1.toBase58()],
        },
      ],
    })
    assert.deepEqual(one!.lookupTableAddresses, [t1.toBase58()])
    assert.deepEqual(two!.lookupTableAddresses, [t1.toBase58(), t2.toBase58()])
    assert.throws(
      () =>
        proposalTransactions('op', {
          poolProgramAddress: PROGRAM.toBase58(),
          poolGroupAddress: PROGRAM.toBase58(),
          snapshot: {} as never,
          transaction: { instructions: [ix], lookupTableAddresses: ['nope'] },
        }),
      (e: unknown) =>
        e instanceof Error && /transaction\.lookupTableAddresses\[0\]/.test(e.message),
    )
  })

  it('the re-check reads those tables: a missing one is refused by its param, before any re-plan', async () => {
    const fields = {
      observedAt: 1n,
      operation: 'setPoolGroupDefault',
      expected: {},
      guardInputsHash: `0x${'00'.repeat(32)}`,
      calldataHash: poolGroupInstructionsHash([ix]),
    }
    const snapshot: MultiTokenPoolSnapshot = { ...fields, hash: canonicalHash(fields) }
    const read: string[] = []
    const chain = {
      connection: {
        getSlot: () => Promise.resolve(10),
        getAddressLookupTable: (key: PublicKey) => {
          read.push(key.toBase58())
          return Promise.resolve({ value: null })
        },
      },
    } as unknown as SolanaChain
    await assert.rejects(
      new CheckPoolGroupSnapshot().query(chain, {
        poolProgramAddress: PROGRAM.toBase58(),
        poolGroupAddress: PROGRAM.toBase58(),
        snapshot,
        transaction: { instructions: [ix], lookupTableAddresses: [t1.toBase58()] },
      }),
      new RegExp(`transactions\\.lookupTableAddresses\\[0\\].*no lookup table at ${t1.toBase58()}`),
    )
    assert.deepEqual(read, [t1.toBase58()])
  })
})
