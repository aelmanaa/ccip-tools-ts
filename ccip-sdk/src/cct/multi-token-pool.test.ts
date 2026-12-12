import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { canonicalHash, canonicalJson, sealMultiTokenPoolSnapshot } from './canonical.ts'
import { CCTParamsInvalidError } from './errors.ts'
import {
  MULTI_TOKEN_POOL_LANE_CHECKS,
  MULTI_TOKEN_POOL_STEP_SIGNER_KINDS,
  parseMultiTokenPoolSnapshot,
  serializeMultiTokenPoolSnapshot,
} from './multi-token-pool.ts'

// non-round on purpose: a JSON.parse round trip would corrupt it
const BIG = 1234567890123456789n

const fields = {
  observedAt: 123_456_789n,
  operation: 'applyMultiTokenPoolInlineFeeConfigUpdates',
  expected: {
    'profile.lockOrBurnFlavor': 'burn',
    'buckets.outbound': { capacity: BIG, rate: 7n, enabled: true },
    decimals: 18,
    ratio: 0.5,
    remoteToken: new Uint8Array([0xde, 0xad]),
  },
  guardInputsHash: '0x' + '11'.repeat(32),
  calldataHash: '0x' + '22'.repeat(32),
}

describe('canonical JSON', () => {
  it('sorts keys deeply, so equal values give equal text whatever the key order', () => {
    assert.equal(
      canonicalJson({ b: 1n, a: { d: [{ y: 1, x: 2 }], c: 'z' } }),
      canonicalJson({ a: { c: 'z', d: [{ x: 2, y: 1 }] }, b: 1n }),
    )
    assert.equal(canonicalJson({ b: 1n, a: 2 }), '{"a":2.0,"b":1}')
  })

  it('writes bytes as 0x hex and drops undefined fields', () => {
    assert.equal(canonicalJson({ v: new Uint8Array([1, 255]), gone: undefined }), '{"v":"0x01ff"}')
  })

  it('hashes with keccak256', () => {
    assert.match(canonicalHash({ a: 1n }), /^0x[0-9a-f]{64}$/)
    assert.notEqual(canonicalHash({ a: 1n }), canonicalHash({ a: 1 }))
  })
})

describe('snapshot serialization', () => {
  const snapshot = sealMultiTokenPoolSnapshot(fields)

  it('round-trips with bigints and numbers keeping their types', () => {
    const parsed = parseMultiTokenPoolSnapshot(serializeMultiTokenPoolSnapshot(snapshot))
    // bytes come back as their canonical hex
    assert.deepEqual(parsed, {
      ...snapshot,
      expected: { ...fields.expected, remoteToken: '0xdead' },
    })
    const buckets = parsed.expected['buckets.outbound'] as { capacity: unknown }
    assert.equal(buckets.capacity, BIG)
    assert.equal(parsed.expected.decimals, 18)
    // the hash covers canonical forms, so the hex round trip keeps it valid
    assert.equal(
      sealMultiTokenPoolSnapshot({ ...parsed, hash: undefined } as never).hash,
      parsed.hash,
    )
  })

  it('refuses an edited snapshot', () => {
    const json = serializeMultiTokenPoolSnapshot(snapshot).replace('"burn"', '"lock"')
    assert.throws(
      () => parseMultiTokenPoolSnapshot(json),
      (e: unknown) => e instanceof CCTParamsInvalidError && e.context.param === 'json.hash',
    )
  })

  it('binds the building op: the same state and calldata under another op is another snapshot', () => {
    const a = sealMultiTokenPoolSnapshot(fields)
    const b = sealMultiTokenPoolSnapshot({
      ...fields,
      operation: 'applyMultiTokenPoolFeePolicyConfigUpdates',
    })
    assert.notEqual(a.hash, b.hash)
    // relabelling a stored snapshot for another op is an edit
    const relabelled = serializeMultiTokenPoolSnapshot({ ...a, operation: b.operation })
    assert.throws(() => parseMultiTokenPoolSnapshot(relabelled), CCTParamsInvalidError)
  })

  it('refuses text that is not a snapshot', () => {
    for (const json of ['not json {', '{"observedAt":"1"}', '[]'])
      assert.throws(
        () => parseMultiTokenPoolSnapshot(json),
        (e: unknown) => e instanceof CCTParamsInvalidError && e.context.param === 'json',
      )
  })
})

describe('shared runtime tuples', () => {
  it('lists unique lane checks and signer kinds', () => {
    assert.equal(new Set(MULTI_TOKEN_POOL_LANE_CHECKS).size, MULTI_TOKEN_POOL_LANE_CHECKS.length)
    // appended codes keep the earlier indices: LANE_UNREADABLE (local) after REMOTE_UNREADABLE
    // (remote), then RAMP_CHANGED (a Router change, E8 review M4), then the six Solana 2h codes
    // (S8 Q10, routed in S8e), then the Solana 2h groups 3-4 codes (S9 Q12, routed in S9c), then
    // the S9d codes (the S9c review's routed warnings and the migration's stops), then the S9d
    // review's GROWTH_RENT, then S11's RATE_LIMIT_EVENT_MISSING (2i P-T), LANE_ASSIGNMENT_STALE
    // (b1) and GROUP_SYNC_PENDING (b2), then the phase-3 fix round's FENCE_RECOMMENDED (b2, m-3), FINALITY_INHERITED (2i-c UD-2) and EMPTY_POOL_DATA_REFUSED (2i-c UD-4), then 2i-e's CCVS_FAIL_AT_ACTIVATION, then 2i-g's four fee-claim codes
    assert.deepEqual(MULTI_TOKEN_POOL_LANE_CHECKS.slice(-40, -32), [
      'LANE_UNREADABLE',
      'RAMP_CHANGED',
      'LANE_NOT_MIGRATED',
      'DECIMALS_UNBOUND',
      'DECIMALS_MISMATCH',
      'FEE_NOT_ENABLED',
      'FTF_BUCKET_MISSING',
      'REMOTE_POOL_RECORD_EMPTY',
    ])
    assert.deepEqual(MULTI_TOKEN_POOL_LANE_CHECKS.slice(-32, -18), [
      'MEMBER_LANE_UNLINKED',
      'MINT_NOT_MEMBER',
      'MEMBER_LANE_UNCOUNTED',
      'SUBSET_EXCLUDED',
      'POOL_DATA_PROVIDER_CONFLICT',
      'PROVIDER_DROPPED',
      'EVENTS_UNREAD',
      'FEES_UNSWEPT',
      'SWEEP_DIFFERS',
      'LEFT_SLOT',
      'SLOT_TAKEN',
      'FEE_TOKEN_UNLISTED',
      'FEE_LIST_MOVES_BALANCE',
      'RECORD_TABLE_STALE',
    ])
    assert.deepEqual(MULTI_TOKEN_POOL_LANE_CHECKS.slice(-18, -11), [
      'V1_LANES_UNCHECKED',
      'LANE_COUNT_DRIFT',
      'DECIMALS_BOUND',
      'OWN_POOLS_OVERFLOW',
      'MEMBER_LANE_STOPPED',
      'STATE_LAYOUT_INVALID',
      'GROWTH_RENT',
    ])
    assert.equal(MULTI_TOKEN_POOL_LANE_CHECKS.at(-11), 'RATE_LIMIT_EVENT_MISSING')
    assert.equal(MULTI_TOKEN_POOL_LANE_CHECKS.at(-10), 'LANE_ASSIGNMENT_STALE')
    assert.equal(MULTI_TOKEN_POOL_LANE_CHECKS.at(-9), 'GROUP_SYNC_PENDING')
    assert.equal(MULTI_TOKEN_POOL_LANE_CHECKS.at(-8), 'FENCE_RECOMMENDED')
    assert.equal(MULTI_TOKEN_POOL_LANE_CHECKS.at(-7), 'FINALITY_INHERITED')
    assert.equal(MULTI_TOKEN_POOL_LANE_CHECKS.at(-6), 'EMPTY_POOL_DATA_REFUSED')
    assert.equal(MULTI_TOKEN_POOL_LANE_CHECKS.at(-5), 'CCVS_FAIL_AT_ACTIVATION')
    // 2i-g (the fee claim of a former group): FEE_CLAIM_OWED, FEE_CLAIM_DROPPED,
    // FEE_TOKEN_FREEZE_AUTHORITY, FEE_VAULT_UNLISTED
    assert.deepEqual(MULTI_TOKEN_POOL_LANE_CHECKS.slice(-4), [
      'FEE_CLAIM_OWED',
      'FEE_CLAIM_DROPPED',
      'FEE_TOKEN_FREEZE_AUTHORITY',
      'FEE_VAULT_UNLISTED',
    ])
    assert.ok(
      MULTI_TOKEN_POOL_LANE_CHECKS.indexOf('REMOTE_UNREADABLE') <
        MULTI_TOKEN_POOL_LANE_CHECKS.indexOf('LANE_UNREADABLE'),
    )
    assert.equal(
      new Set(MULTI_TOKEN_POOL_STEP_SIGNER_KINDS).size,
      MULTI_TOKEN_POOL_STEP_SIGNER_KINDS.length,
    )
    assert.ok(MULTI_TOKEN_POOL_LANE_CHECKS.includes('POOL_DATA_FORMAT_MISMATCH'))
  })
})
