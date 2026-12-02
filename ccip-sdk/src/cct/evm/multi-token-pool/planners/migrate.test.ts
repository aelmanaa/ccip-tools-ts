import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { getAddress } from 'ethers'

import { CCTParamsInvalidError } from '../../../errors.ts'
import { parseMigration } from './migrate.ts'
import type { MigrateTokenPoolToMultiTokenPoolParams } from './types.ts'

const LEGACY = getAddress('0x' + '1e'.repeat(20))
const POOL = getAddress('0x' + '91'.repeat(20))
const TOKEN = getAddress('0x' + 'a1'.repeat(20))
const ROUTER = getAddress('0x' + '0b'.repeat(20))
const REMOTE = getAddress('0x' + '6f'.repeat(20))
const FUJI = 14767482510784806043n

const refusedAt = (param: string) => (e: unknown) =>
  e instanceof CCTParamsInvalidError && e.context.param === param

const params = (
  over: Partial<MigrateTokenPoolToMultiTokenPoolParams> = {},
): MigrateTokenPoolToMultiTokenPoolParams => ({
  legacyPoolAddress: LEGACY,
  poolAddress: POOL,
  tokenAddress: TOKEN,
  registryAddress: ROUTER,
  remotes: [{ remoteChainSelector: FUJI, remoteMultiTokenPool: REMOTE, switchOrder: 'first' }],
  records: {
    rateLimit: 'copy-legacy',
    fee: 'copy-legacy',
    destOverhead: { inline: { destGasOverhead: 300_000, destBytesOverhead: 32 } },
    security: 'copy-legacy',
  },
  foldLegacyThresholdCCVs: false,
  ...over,
})

describe('migrateTokenPoolToMultiTokenPool: the input, refused before any RPC', () => {
  it('parses the remotes, the record sources and the attestations', () => {
    const p = parseMigration(
      'op',
      params({ evm: { confirmRemoteReady: [FUJI], confirmLegacyDrained: [FUJI] } }),
    )
    assert.deepEqual(p.remotes, [{ chain: FUJI, pool: REMOTE, order: 'first' }])
    assert.ok(p.confirmRemoteReady.has(FUJI) && p.confirmLegacyDrained.has(FUJI))
    assert.equal(p.fold, false)
  })

  it('refuses a missing source, an implicit fold, a bad switch order, a repeated chain', () => {
    assert.throws(
      () =>
        parseMigration('op', params({ records: { ...params().records, fee: undefined as never } })),
      refusedAt('records.fee'),
    )
    assert.throws(
      () => parseMigration('op', params({ foldLegacyThresholdCCVs: undefined as never })),
      refusedAt('foldLegacyThresholdCCVs'),
    )
    const remote = params().remotes[0]!
    assert.throws(
      () =>
        parseMigration('op', params({ remotes: [{ ...remote, switchOrder: 'last' as never }] })),
      refusedAt('remotes[0].switchOrder'),
    )
    assert.throws(
      () => parseMigration('op', params({ remotes: [remote, remote] })),
      refusedAt('remotes[1].remoteChainSelector'),
    )
    assert.throws(() => parseMigration('op', params({ remotes: [] })), refusedAt('remotes'))
    // C6: the multi-token pool's receive gas is measured, never copied from the legacy pool
    assert.throws(
      () =>
        parseMigration(
          'op',
          params({
            records: { ...params().records, destOverhead: 'copy-legacy' as never },
          }),
        ),
      refusedAt('records.destOverhead'),
    )
  })

  it('refuses the legacy pool as the target, an attestation for an unlisted chain, a Solana block', () => {
    assert.throws(
      () => parseMigration('op', params({ poolAddress: LEGACY })),
      refusedAt('poolAddress'),
    )
    assert.throws(
      () => parseMigration('op', params({ evm: { confirmLegacyDrained: [1n] } })),
      refusedAt('evm.confirmLegacyDrained[0]'),
    )
    assert.throws(() => parseMigration('op', params({ solana: {} as never })), refusedAt('solana'))
  })
})
