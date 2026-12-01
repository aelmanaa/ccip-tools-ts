import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { getAddress, isError, makeError } from 'ethers'

import { EVMChain } from '../../../../evm/index.ts'
import { CCTParamsInvalidError } from '../../../errors.ts'
import type { PlannerContext } from './context.ts'
import { type ParsedOnboarding, checkRemoteDecimals, parseOnboarding } from './onboard.ts'
import type { OnboardMultiTokenPoolTokensParams } from './types.ts'

const POOL = getAddress('0x' + '91'.repeat(20))
const ROUTER = getAddress('0x' + '0b'.repeat(20))
const T1 = getAddress('0x' + 'a1'.repeat(20))
const T2 = getAddress('0x' + 'a2'.repeat(20))
const FUJI = 14767482510784806043n

const token = (tokenAddress = T1): OnboardMultiTokenPoolTokensParams['tokens'][number] => ({
  tokenAddress,
  policy: 'core-pol',
  remoteTokens: [{ remoteChainSelector: FUJI, remoteTokenAddress: T2, remoteTokenDecimals: 18 }],
  evm: {
    lockOrBurnFlavor: 'burn',
    allowedFinality: { finalityDepth: 0 },
    lockOrBurnAddress: null,
    additionalPoolDataProvider: null,
  },
})
const params = (tokens = [token()]): OnboardMultiTokenPoolTokensParams => ({
  poolAddress: POOL,
  registryAddress: ROUTER,
  tokens,
})

const refusedAt = (param: string) => (e: unknown) =>
  e instanceof CCTParamsInvalidError && e.context.param === param

describe('onboardMultiTokenPoolTokens: the input, refused before any RPC', () => {
  it('parses a valid input: the policy for every type, the profile, the exact lane set', () => {
    const parsed = parseOnboarding('op', {
      ...params(),
      unpause: true,
      tokens: [{ ...token(), evm: { ...token().evm, policies: { fee: 'fee-pol' } } }],
    })
    assert.equal(parsed.unpause, true)
    assert.deepEqual(parsed.tokens[0]!.policies, {
      connection: 'core-pol',
      remotePool: 'core-pol',
      rateLimit: 'core-pol',
      fee: 'fee-pol',
      destOverhead: 'core-pol',
      security: 'core-pol',
    })
    assert.equal(parsed.tokens[0]!.profile.tokenAddress, T1)
  })

  it('refuses no tokens, a duplicate token, an empty lane set, a repeated chain and bad decimals', () => {
    assert.throws(() => parseOnboarding('op', params([])), refusedAt('tokens'))
    assert.throws(
      () => parseOnboarding('op', params([token(), token()])),
      refusedAt('tokens[1].tokenAddress'),
    )
    assert.throws(
      () => parseOnboarding('op', params([{ ...token(), remoteTokens: [] }])),
      refusedAt('tokens[0].remoteTokens'),
    )
    const lane = token().remoteTokens[0]!
    assert.throws(
      () => parseOnboarding('op', params([{ ...token(), remoteTokens: [lane, lane] }])),
      refusedAt('tokens[0].remoteTokens[1].remoteChainSelector'),
    )
    assert.throws(
      () =>
        parseOnboarding(
          'op',
          params([{ ...token(), remoteTokens: [{ ...lane, remoteTokenDecimals: 256 }] }]),
        ),
      refusedAt('tokens[0].remoteTokens[0].remoteTokenDecimals'),
    )
  })

  it('refuses an inline record on a chain the token does not list: it never opens an unlisted lane', () => {
    assert.throws(
      () =>
        parseOnboarding(
          'op',
          params([
            {
              ...token(),
              evm: { ...token().evm, chains: [{ remoteChainSelector: 1n, rateLimits: undefined }] },
            },
          ]),
        ),
      refusedAt('tokens[0].evm.chains[0].remoteChainSelector'),
    )
  })

  it('refuses a Solana block, a missing evm profile and an invalid policy name', () => {
    assert.throws(
      () => parseOnboarding('op', { ...params(), solana: {} as never }),
      refusedAt('solana'),
    )
    assert.throws(
      () => parseOnboarding('op', params([{ ...token(), evm: undefined as never }])),
      refusedAt('tokens[0].evm'),
    )
    assert.throws(
      () => parseOnboarding('op', params([{ ...token(), policy: '' }])),
      (e: unknown) => e instanceof CCTParamsInvalidError,
    )
  })

  it('refuses a remote token with no code as the input, never a raw ethers error (F2)', async () => {
    const FUJI = 14767482510784806043n
    const remote = Object.assign(Object.create(EVMChain.prototype) as EVMChain, {
      getTokenInfo: () =>
        Promise.reject(makeError('could not decode result data', 'BAD_DATA', { value: '0x' })),
    })
    const remoteToken = getAddress('0x' + 'b2'.repeat(20))
    const parsed = {
      tokens: [
        {
          tokenAddress: getAddress('0x' + 'a1'.repeat(20)),
          remoteTokens: [
            { remoteChainSelector: FUJI, remoteTokenAddress: remoteToken, remoteTokenDecimals: 18 },
          ],
        },
      ],
    } as unknown as ParsedOnboarding
    const ctx = {
      operation: 'op',
      getChain: () => Promise.resolve(remote),
    } as unknown as PlannerContext
    await assert.rejects(
      checkRemoteDecimals(ctx, parsed, []),
      (e: unknown) =>
        e instanceof CCTParamsInvalidError &&
        e.context.param === 'tokens[0].remoteTokens[0].remoteTokenAddress',
    )
    // a transport error is itself
    const down = Object.assign(Object.create(EVMChain.prototype) as EVMChain, {
      getTokenInfo: () => Promise.reject(makeError('rate limited', 'SERVER_ERROR')),
    })
    await assert.rejects(
      checkRemoteDecimals(
        { ...ctx, getChain: () => Promise.resolve(down) } as PlannerContext,
        parsed,
        [],
      ),
      (e: unknown) => isError(e, 'SERVER_ERROR'),
    )
  })

  it('refuses the Solana fee payer and a per-token Solana block on EVM (m5)', () => {
    assert.throws(
      () => parseOnboarding('op', { ...params(), payer: '0x1' } as never),
      refusedAt('payer'),
    )
    assert.throws(
      () => parseOnboarding('op', params([{ ...token(), solana: {} } as never])),
      refusedAt('tokens[0].solana'),
    )
  })
})
