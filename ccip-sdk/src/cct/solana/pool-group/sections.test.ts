import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import '../../../index.ts'
import { networkInfo } from '../../../networks.ts'
import { CCTParamsInvalidError } from '../../errors.ts'
import { poolGroupsCoder } from './accounts.ts'
import { encodeType, poolGroupSectionsFixture } from './fixtures.test.helpers.ts'
import type { IdlPolicySections } from './lane.ts'
import { FINALITY_WRITE, roleBit, sectionWriteRoles } from './roles.ts'
import {
  type IdlPolicySection,
  exactSection,
  parseSectionUpdate,
  requireRemotePoolWriteAllowed,
  sectionArg,
} from './sections.ts'

const SEPOLIA = networkInfo('ethereum-testnet-sepolia').chainSelector
const POOL = '0x2222222222222222222222222222222222222222'
const POOL_B = '0x3333333333333333333333333333333333333333'
const refused = (param: string) => (e: unknown) =>
  e instanceof CCTParamsInvalidError && e.context.param === param
const refusedWith = (re: RegExp) => (e: unknown) =>
  e instanceof CCTParamsInvalidError && re.test(e.message)
const arg = (value: unknown, current: IdlPolicySections, maxBps = 1_000, selector = SEPOLIA) =>
  sectionArg(
    'op',
    { kind: 'update', update: parseSectionUpdate('op', value, selector) },
    current,
    maxBps,
  )
/** The Borsh variant index a section encodes with. */
const variantIndex = (section: IdlPolicySection) =>
  poolGroupsCoder.types.encode('PolicySection', section)[0]

/** A record holding `pools` (bytes of 20-byte EVM addresses), each with its legacy flag. */
function recordWith(pools: [string, boolean][], long: boolean): IdlPolicySections {
  const v = poolGroupSectionsFixture()
  v.connection.remotePools = pools.map(([a, allowLegacyPoolData]) => ({
    address: { address: Buffer.from(a.slice(2), 'hex') },
    allowLegacyPoolData,
  }))
  v.connection.poolDataFormat = long ? { long: {} } : { legacy32: {} }
  return v
}

describe('pool-group section writes (2h: one section per type)', () => {
  const current = poolGroupSectionsFixture()

  it('a fee update writes FeeType (6) merged over the record; the overhead is not part of it', () => {
    const section = arg({ recordType: 'fee', finalityTransferFeeBps: 7 }, current)
    assert.equal(variantIndex(section), 6)
    assert.ok('feeType' in section && section.feeType)
    const fee = section.feeType[0]
    assert.equal(fee.finalityBpsFee, 7)
    assert.equal(fee.fastFinalityBpsFee, 3)
    assert.equal(fee.isEnabled, true)
    assert.equal('destBytesOverhead' in fee, false)
  })

  it('G7: a BPS fee of 10,000 is refused before any RPC, and one above the cap at merge', () => {
    assert.throws(
      () =>
        parseSectionUpdate('op', { recordType: 'fee', finalityTransferFeeBps: 10_000 }, SEPOLIA),
      refused('section.finalityTransferFeeBps'),
    )
    assert.throws(
      () => arg({ recordType: 'fee', finalityTransferFeeBps: 500 }, current, 100),
      refusedWith(/BpsFeeAboveGroupMax/),
    )
  })

  it('a destOverhead update writes DestOverhead (7); G7: (0, 0) or gas with at least 32 bytes', () => {
    const section = arg({ recordType: 'destOverhead', destGasOverhead: 90_000 }, current)
    assert.equal(variantIndex(section), 7)
    assert.ok('destOverhead' in section && section.destOverhead)
    assert.deepEqual(section.destOverhead[0], { destGasOverhead: 90_000, destBytesOverhead: 64 })
    // cleared overhead: accepted (it fails at send instead, R9)
    assert.doesNotThrow(() =>
      arg({ recordType: 'destOverhead', destGasOverhead: 0, destBytesOverhead: 0 }, current),
    )
    // the fixture has bytes 64 and gas 0: a write keeping gas 0 is refused
    assert.throws(
      () => arg({ recordType: 'destOverhead', destBytesOverhead: 96 }, current),
      refused('section.destGasOverhead'),
    )
    assert.throws(
      () => arg({ recordType: 'destOverhead', destGasOverhead: 1, destBytesOverhead: 31 }, current),
      refused('section.destBytesOverhead'),
    )
  })

  it('a connection update writes ConnectionType (4): the allowed finality only', () => {
    const section = arg(
      { recordType: 'connection', allowedFinality: { finalityDepth: 5 } },
      current,
    )
    assert.equal(variantIndex(section), 4)
    assert.ok('connectionType' in section && section.connectionType)
    assert.deepEqual(section.connectionType[0].allowedFinalityConfig, { flags: 0, blockDepth: 5 })
  })

  it('a remotePool update writes RemotePool (5): pools in the chain spelling, at most 8, unique', () => {
    const section = arg(
      { recordType: 'remotePool', remotePools: [POOL], poolDataFormat: 'long' },
      current,
    )
    assert.equal(variantIndex(section), 5)
    assert.ok('remotePool' in section && section.remotePool)
    assert.equal(
      Buffer.from(section.remotePool[0].remotePools[0]!.address).toString('hex'),
      POOL.slice(2),
    )
    assert.deepEqual(section.remotePool[0].poolDataFormat, { long: {} })
    assert.throws(
      () =>
        parseSectionUpdate('op', { recordType: 'remotePool', remotePools: [POOL, POOL] }, SEPOLIA),
      refused('section.remotePools[1]'),
    )
    assert.throws(
      () =>
        parseSectionUpdate(
          'op',
          { recordType: 'remotePool', remotePools: Array.from({ length: 9 }, () => POOL) },
          SEPOLIA,
        ),
      refused('section.remotePools'),
    )
  })

  it('a default has no Connection or RemotePool (NoDefaultForPolicyType), refused before any RPC', () => {
    for (const value of [
      { recordType: 'connection', allowedFinality: { finalityDepth: 0 } },
      { recordType: 'remotePool', remotePools: [] },
    ])
      assert.throws(() => parseSectionUpdate('op', value, undefined), refused('section.recordType'))
  })

  it('G8 (require_remote_pool_write_allowed): records gain pools in long only; flagged records take removals only', () => {
    const write = (pools: string[], long: boolean) => ({
      remotePools: pools.map((p) => Buffer.from(p.slice(2), 'hex')),
      long,
    })
    const empty = recordWith([], false)
    // a pool-less Legacy32 record cannot gain a pool in Legacy32; it can in long; clearing is fine
    assert.throws(
      () => requireRemotePoolWriteAllowed('op', empty, write([POOL], false)),
      refusedWith(/LegacyPoolDataOnPolicyRecord/),
    )
    assert.doesNotThrow(() => requireRemotePoolWriteAllowed('op', empty, write([POOL], true)))
    assert.doesNotThrow(() => requireRemotePoolWriteAllowed('op', empty, write([], false)))
    // a pre-2h Legacy32 record with pools: removals in Legacy32 only
    const legacy = recordWith(
      [
        [POOL, false],
        [POOL_B, false],
      ],
      false,
    )
    assert.doesNotThrow(() => requireRemotePoolWriteAllowed('op', legacy, write([POOL], false)))
    assert.throws(
      () =>
        requireRemotePoolWriteAllowed(
          'op',
          legacy,
          write([POOL, '0x4444444444444444444444444444444444444444'], false),
        ),
      refusedWith(/LegacyPoolDataOnPolicyRecord/),
    )
    // a record holding a flagged pool: same format and a subset only (N5)
    const flagged = recordWith(
      [
        [POOL, true],
        [POOL_B, false],
      ],
      true,
    )
    assert.doesNotThrow(() => requireRemotePoolWriteAllowed('op', flagged, write([POOL], true)))
    // the program's order: a Legacy32 write with pools on a long record fails the G8 rule first
    assert.throws(
      () => requireRemotePoolWriteAllowed('op', flagged, write([POOL], false)),
      refusedWith(/LegacyPoolDataOnPolicyRecord/),
    )
    // a flagged pre-2h Legacy32 record moving to long: a format change, not a removal
    const flaggedLegacy = recordWith([[POOL, true]], false)
    assert.throws(
      () => requireRemotePoolWriteAllowed('op', flaggedLegacy, write([POOL], true)),
      refusedWith(/RecordHasLegacyPools/),
    )
    assert.throws(
      () =>
        requireRemotePoolWriteAllowed(
          'op',
          flagged,
          write([POOL, '0x4444444444444444444444444444444444444444'], true),
        ),
      refusedWith(/RecordHasLegacyPools/),
    )
  })

  it('a rateLimit update replaces only the buckets given (RateLimit, 2)', () => {
    const section = arg(
      {
        recordType: 'rateLimit',
        rateLimit: { inbound: { enabled: true, capacity: 9n, rate: 1n } },
      },
      current,
    )
    assert.equal(variantIndex(section), 2)
    assert.ok('rateLimit' in section && section.rateLimit)
    assert.equal(section.rateLimit[0].inbound.capacity.toString(), '9')
    assert.equal(section.rateLimit[0].outbound.capacity.toString(), '100')
  })

  it('never encodes the retired class sections 0 and 1', () => {
    for (const value of [
      { recordType: 'connection', allowedFinality: { finalityDepth: 1 } },
      { recordType: 'remotePool', remotePools: [POOL], poolDataFormat: 'long' },
      { recordType: 'fee', isEnabled: false },
      { recordType: 'destOverhead', destGasOverhead: 1, destBytesOverhead: 32 },
      { recordType: 'rateLimit', rateLimit: { outbound: { enabled: false } } },
    ])
      assert.ok((variantIndex(arg(value, current)) ?? 0) >= 2)
  })

  it('refuses SECURITY, an unknown type, an empty update and an unknown bucket', () => {
    assert.throws(
      () => parseSectionUpdate('op', { recordType: 'security' }, SEPOLIA),
      refused('section.recordType'),
    )
    assert.throws(
      () => parseSectionUpdate('op', { policyClass: 'fee' }, SEPOLIA),
      refused('section.recordType'),
    )
    assert.throws(
      () => parseSectionUpdate('op', { recordType: 'fee' }, SEPOLIA),
      refused('section'),
    )
    assert.throws(
      () =>
        parseSectionUpdate(
          'op',
          { recordType: 'rateLimit', rateLimit: { sideways: { enabled: false } } },
          SEPOLIA,
        ),
      refused('section.rateLimit.sideways'),
    )
  })

  it("a proposal's exact section is kept as it is; a retired class section is refused", () => {
    const idl = { rateLimit: { 0: current.rateLimit } }
    const exact = exactSection('op', idl)
    assert.equal(exact.kind, 'exact')
    assert.equal(sectionArg('op', exact, current, 0), idl)
    assert.throws(() => exactSection('op', { other: {} }), refused('transactions'))
    assert.throws(
      () => exactSection('op', { fee: { 0: current.fee } }),
      refusedWith(/PolicySectionRetired/),
    )
    assert.ok(encodeType)
  })

  it('section_write_roles (2h): one role per type; finality CONFIG only; no change any holder', () => {
    const role = (r: Parameters<typeof roleBit>[0]) => roleBit(r)
    const roles = (value: unknown, follows = false) =>
      sectionWriteRoles(current, arg(value, current), follows)
    assert.deepEqual(roles({ recordType: 'fee', finalityTransferFeeBps: 20 }), {
      all: role('FEE_ROLE'),
    })
    assert.deepEqual(roles({ recordType: 'fee', finalityTransferFeeBps: 5 }), {
      any: role('FEE_ROLE'),
    })
    assert.deepEqual(roles({ recordType: 'fee', finalityTransferFeeBps: 5 }, true), {
      all: role('FEE_ROLE'),
    })
    assert.deepEqual(
      roles({ recordType: 'destOverhead', destGasOverhead: 9, destBytesOverhead: 64 }),
      {
        all: role('DEST_OVERHEAD_ROLE'),
      },
    )
    assert.deepEqual(roles({ recordType: 'connection', allowedFinality: { finalityDepth: 5 } }), {
      all: role('CONNECTION_ROLE') | FINALITY_WRITE,
    })
    assert.deepEqual(roles({ recordType: 'connection', allowedFinality: { finalityDepth: 0 } }), {
      any: role('CONNECTION_ROLE'),
    })
    assert.deepEqual(
      roles({ recordType: 'remotePool', remotePools: [POOL], poolDataFormat: 'long' }),
      {
        all: role('REMOTE_POOL_ROLE'),
      },
    )
    assert.deepEqual(
      roles({
        recordType: 'rateLimit',
        rateLimit: { inbound: { enabled: true, capacity: 5n, rate: 1n } },
      }),
      { all: role('RATE_LIMIT_ROLE') },
    )
  })
})
