/**
 * checkMultiTokenPoolLane: what it refuses before any RPC. The check itself runs live in
 * `lane-check.integration.test.ts`.
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { getAddress } from 'ethers'

import { CCTParamsInvalidError } from '../../../errors.ts'
import { POOL, stackChain } from '../../multi-token-pool/stack.test.helpers.ts'
import {
  CheckMultiTokenPoolLane,
  inboundCoverReasons,
  laneCheckRemote,
} from './check-multi-token-pool-lane.ts'

const lane = {
  poolAddress: POOL,
  tokenAddress: getAddress('0x' + 'a1'.repeat(20)),
  remoteChainSelector: 1n,
}

describe('CheckMultiTokenPoolLane (cct/evm pool-config-manager)', () => {
  it('refuses a malformed direction, threshold or key before any RPC', async () => {
    const { chain, calls } = stackChain()
    for (const [bad, param] of [
      [{ ...lane, expectOpen: ['sideways'] }, 'expectOpen[0]'],
      [{ ...lane, maxTransferFeeBps: -1 }, 'maxTransferFeeBps'],
      [{ ...lane, minDestGasOverhead: 1.5 }, 'minDestGasOverhead'],
      [{ ...lane, migrationWindowChains: [-1n] }, 'migrationWindowChains[0]'],
      [{ ...lane, migrationWindowChains: 5n }, 'migrationWindowChains'],
      [{ tokenAddress: lane.tokenAddress, remoteChainSelector: 1n }, 'poolAddress'],
    ] as const)
      await assert.rejects(
        new CheckMultiTokenPoolLane().query(chain, bad as never),
        (e: unknown) => e instanceof CCTParamsInvalidError && e.context.param === param,
      )
    assert.deepEqual(calls, [])
  })

  it("reports a remote registry with no pool as 'missing', even when the waiver leaves ok true", () => {
    const known = {
      status: 'known',
      readsLongData: true,
      mapsBack: true,
      remoteTokenHasCode: true,
    } as const
    assert.equal(laneCheckRemote([], { ...known, registryPool: null }), 'missing')
    assert.equal(laneCheckRemote([], { ...known, registryPool: getAddress(POOL) }), 'known')
    assert.equal(laneCheckRemote([], undefined), 'unknown')
    // a remote failure wins over the read
    assert.equal(
      laneCheckRemote(
        [
          { scope: 'local', status: 'unknown' },
          { scope: 'remote', status: 'missing' },
        ],
        {
          ...known,
          registryPool: getAddress(POOL),
        },
      ),
      'missing',
    )
    assert.equal(laneCheckRemote([{ scope: 'local', status: 'unknown' }], undefined), 'unknown')
  })
})

describe('INBOUND_BELOW_REMOTE_OUTBOUND: both buckets, and an unbounded remote (C-3, spec:1634)', () => {
  const b = (capacity: bigint, rate: bigint) => ({ tokens: capacity, capacity, rate })
  const remote = (o: object = {}) => ({ remoteOutbound: b(100n, 10n), remoteDecimals: 18, ...o })

  it('passes inbound limits that cover the remote outbound ones, default and fast-finality', () => {
    assert.deepEqual(
      inboundCoverReasons(
        { inbound: b(100n, 10n), fastFinalityInbound: b(50n, 5n) },
        remote({ remoteFastOutbound: b(50n, 5n) }),
        18,
      ),
      [],
    )
  })

  it('compares the fast-finality buckets: a fast inbound below the remote fast outbound warns', () => {
    const r = inboundCoverReasons(
      { inbound: b(100n, 10n), fastFinalityInbound: b(10n, 1n) },
      remote({ remoteFastOutbound: b(50n, 5n) }),
      18,
    )
    assert.equal(r.length, 1)
    assert.match(
      r[0]!,
      /^the fast-finality inbound limit \(capacity 10, rate 1\) is below the remote fast-finality outbound one \(capacity 50, rate 5/,
    )
  })

  it('a side without a fast bucket in force falls back to its default bucket, as the store does', () => {
    // the remote has none: its fast transfers use its default outbound (100), above the local fast 10
    const r = inboundCoverReasons(
      { inbound: b(100n, 10n), fastFinalityInbound: b(10n, 1n) },
      remote({ remoteFastOutbound: null }),
      18,
    )
    assert.match(
      r[0]!,
      /fast-finality inbound limit \(capacity 10, rate 1\) is below .*capacity 100, rate 10/,
    )
    // neither side has one: the default comparison alone, not twice
    assert.deepEqual(inboundCoverReasons({ inbound: b(10n, 1n) }, remote(), 18).length, 1)
  })

  it('warns when the local inbound is enabled while the remote outbound is disabled (an unbounded burst)', () => {
    const r = inboundCoverReasons({ inbound: b(100n, 10n) }, remote({ remoteOutbound: null }), 18)
    assert.equal(r.length, 1)
    assert.match(
      r[0]!,
      /^the inbound limit .* is enabled while the remote outbound one is disabled/,
    )
    // no local limit: nothing waits here
    assert.deepEqual(
      inboundCoverReasons({ inbound: null }, remote({ remoteOutbound: null }), 18),
      [],
    )
  })

  it('compares in local units, and only once the remote outbound was read', () => {
    // 1 remote token (6 decimals) = 10^12 local units (18 decimals)
    const r = inboundCoverReasons(
      { inbound: b(10n ** 12n, 10n ** 12n) },
      { remoteOutbound: b(2n, 1n), remoteDecimals: 6 },
      18,
    )
    assert.match(r[0]!, /capacity 2000000000000, rate 1000000000000 in local units/)
    assert.deepEqual(inboundCoverReasons({ inbound: b(1n, 1n) }, {}, 18), [])
  })
})
