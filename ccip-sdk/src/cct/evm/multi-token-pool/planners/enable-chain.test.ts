import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import bs58 from 'bs58'
import { getAddress } from 'ethers'

import '../../../../solana/index.ts'
import { CCTParamsInvalidError } from '../../../errors.ts'
import { parseEnablement } from './enable-chain.ts'
import type { EnableMultiTokenPoolChainParams } from './types.ts'

const POOL = getAddress('0x' + '91'.repeat(20))
const REMOTE_POOL = getAddress('0x' + '6f'.repeat(20))
const T1 = getAddress('0x' + 'a1'.repeat(20))
const T2 = getAddress('0x' + 'a2'.repeat(20))
const FUJI = 14767482510784806043n
const bucket = { enabled: false, capacity: 0n, rate: 0n }

const params = (
  over: Partial<EnableMultiTokenPoolChainParams> = {},
): EnableMultiTokenPoolChainParams => ({
  poolAddress: POOL,
  policy: 'core-pol',
  remoteChain: {
    remoteChainSelector: FUJI,
    remotePools: [{ address: REMOTE_POOL, allowLegacyPoolData: false }],
    rateLimits: {
      outbound: bucket,
      inbound: bucket,
      fastFinalityOutbound: bucket,
      fastFinalityInbound: bucket,
    },
    tokenTransferFeeConfig: {
      destGasOverhead: 300_000,
      destBytesOverhead: 192,
      finalityFeeUSDCents: 0,
      fastFinalityFeeUSDCents: 0,
      finalityTransferFeeBps: 0,
      fastFinalityTransferFeeBps: 0,
      isEnabled: true,
    },
  },
  tokenAddresses: [T1],
  evm: { rateLimitDecimals: 18 },
  ...over,
})

const refusedAt = (param: string) => (e: unknown) =>
  e instanceof CCTParamsInvalidError && e.context.param === param

describe('enableMultiTokenPoolChain: the input, refused before any RPC', () => {
  it('parses a valid input: the policy per type, the default security record', () => {
    const parsed = parseEnablement(
      'op',
      params({ evm: { rateLimitDecimals: 18, policies: { fee: 'fee-pol' } } }),
    )
    assert.equal(parsed.policies.connection, 'core-pol')
    assert.equal(parsed.policies.fee, 'fee-pol')
    assert.deepEqual(parsed.security.hook, null)
    assert.deepEqual(parsed.admitted, [T1])
  })

  it('refuses what a chain-level record cannot hold: legacy pool data, legacy format, a disabled fee', () => {
    const chain = params().remoteChain
    assert.throws(
      () =>
        parseEnablement(
          'op',
          params({
            remoteChain: {
              ...chain,
              remotePools: [{ address: REMOTE_POOL, allowLegacyPoolData: true as false }],
            },
          }),
        ),
      refusedAt('remoteChain.remotePools[0].allowLegacyPoolData'),
    )
    assert.throws(
      () =>
        parseEnablement(
          'op',
          params({ remoteChain: { ...chain, poolDataFormat: 'legacy' as 'long' } }),
        ),
      refusedAt('remoteChain.poolDataFormat'),
    )
    assert.throws(
      () =>
        parseEnablement(
          'op',
          params({
            remoteChain: {
              ...chain,
              tokenTransferFeeConfig: { ...chain.tokenTransferFeeConfig, isEnabled: false as true },
            },
          }),
        ),
      refusedAt('remoteChain.tokenTransferFeeConfig.isEnabled'),
    )
    assert.throws(
      () => parseEnablement('op', params({ remoteChain: { ...chain, remotePools: [] } })),
      refusedAt('remoteChain.remotePools'),
    )
  })

  it('refuses a counterpart for a token the list does not admit (§3.3), a duplicate token, bad decimals', () => {
    assert.throws(
      () =>
        parseEnablement(
          'op',
          params({
            remoteTokens: [{ tokenAddress: T2, remoteTokenAddress: T1, remoteTokenDecimals: 18 }],
          }),
        ),
      refusedAt('remoteTokens[0].tokenAddress'),
    )
    assert.throws(
      () => parseEnablement('op', params({ tokenAddresses: [T1, T1] })),
      refusedAt('tokenAddresses[1]'),
    )
    assert.throws(
      () => parseEnablement('op', params({ evm: { rateLimitDecimals: 256 } })),
      refusedAt('evm.rateLimitDecimals'),
    )
    assert.throws(
      () => parseEnablement('op', params({ evm: undefined as never })),
      refusedAt('evm'),
    )
    assert.throws(
      () => parseEnablement('op', { ...params(), solana: {} as never }),
      refusedAt('solana'),
    )
  })

  it('takes a Solana remote pool in its own format, base58 or 32-byte hex (F1)', () => {
    const SOLANA_DEVNET = 16423721717087811551n
    const POOL_B58 = 'FdvqDW3SFEnAqLYKQnFkQyYEDHPCjZrqPHH8Bq2xHkWt'
    const base = params().remoteChain
    const solana = (address: string) =>
      parseEnablement(
        'op',
        params({
          remoteChain: {
            ...base,
            remoteChainSelector: SOLANA_DEVNET,
            remotePools: [{ address, allowLegacyPoolData: false }],
          },
        }),
      ).chain.remotePools[0]!.address
    assert.equal(solana(POOL_B58), POOL_B58)
    const hex = '0x' + Buffer.from(bs58.decode(POOL_B58)).toString('hex')
    assert.equal(solana(hex), POOL_B58)
    assert.throws(() => solana('not-an-address'), refusedAt('remoteChain.remotePools[0].address'))
  })

  it("refuses Solana's literal and its fee payer on EVM (m5)", () => {
    assert.throws(
      () => parseEnablement('op', params({ tokenAddresses: 'all-members' as never })),
      (e: unknown) =>
        refusedAt('tokenAddresses')(e) &&
        /all-policy-tokens/.test(String((e as CCTParamsInvalidError).context.reason)),
    )
    assert.throws(
      () => parseEnablement('op', { ...params(), payer: '0x1' } as never),
      refusedAt('payer'),
    )
  })
})
