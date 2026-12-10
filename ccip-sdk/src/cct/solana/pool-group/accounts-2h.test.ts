/**
 * S8a decoders against real accounts of the pool-groups program read before (2g) and after the
 * in-place 2h upgrade on a Devnet fork (`__tests__/vectors-2h.ts`), plus the program's Rust vectors
 * (chainlink-ccip-solana 5c9cfb9, `base-token-pool/src/groups.rs` tests
 * `version_1_masks_derive_version_2`, `lane_tail_revision_1_layout`, the trailer sizes).
 */

import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { describe, it } from 'node:test'

import { BorshAccountsCoder } from '@coral-xyz/anchor'
import { PublicKey } from '@solana/web3.js'

import { sizedCoder } from '../../../solana/coder.ts'
import { IDL as POOL_GROUPS_BURN_MINT_IDL } from '../../../solana/idl/pool-groups-19508f7/BURN_MINT_TOKEN_POOL.ts'
import { parseSolanaLogs } from '../../../solana/utils.ts'
import { CCTDataDecodeError } from '../../errors.ts'
import {
  GROUP_CHAIN_V1,
  GROUP_V2,
  GROUP_V3,
  LANE_REV0,
  LANE_REV0_DRIVEN,
  LANE_REV1,
  LANE_REV1_DRIVEN,
  MIGRATE_LANES_TX_LOGS,
  POLICY_RECORD_V2,
  POLICY_V2,
  STATE,
  STATE_PAUSED,
} from './__tests__/vectors-2h.ts'
import {
  GROUP_LAYOUTS,
  POOL_GROUP_MAX_ACCOUNT_VERSION,
  STATE_GROUP_PAUSE_MARKER,
  decodePoolGroupChainConfigV2,
  decodePoolGroupIdlAccount,
  poolGroupRecordView,
  poolStateAllowListLen,
  poolStateStdLen,
  readStateGroupTail,
} from './accounts.ts'
import {
  POLICY_TYPE_INDEX,
  POOL_GROUP_POLICY_TYPES,
  decodeTypeBits,
  deriveV1Inherits,
  expandV1Classes,
  typeSourceOfClassSource,
} from './decode.ts'
import { POOL_GROUP_LOG_EVENTS, decodePoolGroupEvents } from './events.ts'
import { encodeType } from './fixtures.test.helpers.ts'
import { POOL_GROUP_PROGRAM_ERROR_RECOVERY, poolGroupProgramError } from './program-errors.ts'
import { POOL_GROUPS_PROGRAM_IDL } from './program.ts'

const PROGRAM = new PublicKey('22P6h4QV5wswBX63KCncFGctC9dyVRMjykBBDdhwXjg7')
const isDecodeError = (e: unknown) => e instanceof CCTDataDecodeError

/** Encodes a decoded `Group` with the layout of one version (its {@link GROUP_LAYOUTS} row). */
function encodeGroup(version: 1 | 2 | 3, group: object): Buffer {
  const dropped: readonly string[] = GROUP_LAYOUTS[version]
  const coder = sizedCoder({
    ...POOL_GROUPS_BURN_MINT_IDL,
    types: POOL_GROUPS_BURN_MINT_IDL.types.map((t) =>
      t.name === 'Group'
        ? {
            ...t,
            type: { ...t.type, fields: t.type.fields.filter((f) => !dropped.includes(f.name)) },
          }
        : t,
    ),
  })
  const discriminator = BorshAccountsCoder.accountDiscriminator('Group')
  return Buffer.concat([discriminator, coder.types.encode('Group', { ...group, version })])
}

describe('S8a: the type vocabulary (Rust vectors)', () => {
  it('six types in PolicyType index order; bits 0-3 are the class bits', () => {
    assert.deepEqual(POOL_GROUP_POLICY_TYPES, [
      'connection',
      'fee',
      'rateLimit',
      'security',
      'remotePool',
      'destOverhead',
    ])
    POOL_GROUP_POLICY_TYPES.forEach((t, i) => assert.equal(POLICY_TYPE_INDEX[t], i))
    assert.deepEqual(decodeTypeBits(0b11_1111), [...POOL_GROUP_POLICY_TYPES])
    assert.deepEqual(decodeTypeBits(0b01_0001), ['connection', 'remotePool'])
  })

  it('version_1_masks_derive_version_2', () => {
    assert.equal(expandV1Classes(0b0001), 0b01_0001)
    assert.equal(expandV1Classes(0b0010), 0b10_0010)
    assert.equal(expandV1Classes(0b1100), 0b00_1100)
    assert.equal(expandV1Classes(0b1111), 0b11_1111)
    assert.equal(expandV1Classes(0xfff0), 0)
    assert.equal(deriveV1Inherits(0b1111), 0b10_1110)
    assert.equal(deriveV1Inherits(0b0001), 0)
    assert.equal(deriveV1Inherits(0b0010), 0b10_0010)
    assert.equal(deriveV1Inherits(0b1101), 0b00_1100)
    // a 2h mask's class bits expand to themselves (idempotent)
    assert.equal(expandV1Classes(expandV1Classes(0b0011)), 0b11_0011)
  })

  it('a four-class source reads as six types (RemotePool with CONNECTION, DestOverhead with FEE)', () => {
    assert.deepEqual(typeSourceOfClassSource([1, 0, 2, 3]), [1, 0, 2, 3, 1, 0])
  })
})

describe('S8a: Group versions through GROUP_LAYOUTS', () => {
  it('pins: the Devnet 2g group is 4,166 B (GroupV2::ACCOUNT_LEN), migrated 4,230 B', () => {
    assert.equal(GROUP_V2.length, 4_166)
    assert.equal(GROUP_V3.length, 4_230)
    assert.deepEqual(GROUP_LAYOUTS, { 1: ['roles', 'admin', 'parity'], 2: ['parity'], 3: [] })
    assert.equal(POOL_GROUP_MAX_ACCOUNT_VERSION.group, 3)
  })

  it('version 2 decodes through its row: roles kept, parity unset', () => {
    const g = decodePoolGroupIdlAccount('group', GROUP_V2, 'g')
    assert.equal(g.version, 2)
    assert.ok(g.roles.sets.some((s) => s.count > 0))
    assert.equal(g.parity.rateLimitDecimalsSet, false)
    assert.equal(g.parity.parityCutover, false)
    assert.equal(g.parity.bindingActive, false)
  })

  it('a version-2 group with stale non-zero padding past its end reads parity as unset, never the padding', async () => {
    const decoded = decodePoolGroupIdlAccount('group', GROUP_V2, 'g')
    // the bytes the v2 encoding uses; the rest of the 4,166 B account is room (fewer chains,
    // fewer role holders) where version 3 puts its parity state
    const used = encodeGroup(2, decoded).length
    assert.ok(used + 64 <= GROUP_V2.length)
    const stale = Buffer.from(GROUP_V2)
    stale.fill(0xab, used)
    stale.writeUInt8(1, used + 1) // a "set" flag at parity.rate_limit_decimals_set
    stale.writeUInt8(1, used + 2) // and at parity.parity_cutover
    const g = decodePoolGroupIdlAccount('group', stale, 'g')
    assert.equal(g.version, 2)
    // 2i carved 4 bytes of it (binding-finish flags, P-L) and b2 4 more (stranded total): read
    // unset too
    assert.deepEqual(
      g.parity.reserved,
      Array.from({ length: 41 }, () => 0),
    )
    assert.equal(g.parity.bindingStrandedTotal, 0)
    assert.equal(g.parity.bindingFinishStarted, false)
    assert.equal(g.parity.bindingFinished, 0)
    assert.equal(g.parity.rateLimitDecimalsSet, false)
    assert.equal(g.parity.parityCutover, false)
    assert.equal(g.parity.rateLimitDecimals, 0)
  })

  it('version 3 round-trips its parity state', async () => {
    const g = decodePoolGroupIdlAccount('group', GROUP_V3, 'g')
    assert.equal(g.version, 3)
    assert.equal(g.parity.rateLimitDecimalsSet, false)
    // parity is the last 64 bytes of a 4,230 B group only when it lists 24 chains; find it by
    // the v2 prefix: everything up to admin is unchanged by the migration
    const v2 = decodePoolGroupIdlAccount('group', GROUP_V2, 'g')
    assert.deepEqual(g.chainSelectors.map(String), v2.chainSelectors.map(String))
    assert.equal(g.owner.toBase58(), v2.owner.toBase58())
    const at = encodeGroup(3, g).length - 64
    const bound = Buffer.from(GROUP_V3)
    bound.writeUInt8(6, at) // rate_limit_decimals
    bound.writeUInt8(1, at + 1) // rate_limit_decimals_set
    bound.writeUInt8(1, at + 2) // parity_cutover
    bound.writeUInt32LE(7, at + 3) // binding_session_counter
    const p = decodePoolGroupIdlAccount('group', bound, 'g').parity
    assert.equal(p.rateLimitDecimals, 6)
    assert.equal(p.rateLimitDecimalsSet, true)
    assert.equal(p.parityCutover, true)
    assert.equal(p.bindingSessionCounter, 7)
  })

  it('version 1 (2a-2f) reads an empty role table, unset admin rules and unset parity', async () => {
    const v2 = decodePoolGroupIdlAccount('group', GROUP_V2, 'g')
    // a v1 account is the v2 head and chain list, without the role table and admin rules
    const v1 = encodeGroup(1, v2)
    const g = decodePoolGroupIdlAccount('group', v1, 'g')
    assert.equal(g.version, 1)
    assert.deepEqual(g.chainSelectors.map(String), v2.chainSelectors.map(String))
    assert.ok(g.roles.sets.every((s) => s.count === 0))
    assert.equal(g.admin.feeRecipient.toBase58(), PublicKey.default.toBase58())
    assert.equal(g.parity.parityCutover, false)
  })

  it('a version above the SDK is CCTDataDecodeError (an SDK older than the program)', () => {
    const v4 = Buffer.from(GROUP_V3)
    v4.writeUInt8(4, 8)
    assert.throws(() => decodePoolGroupIdlAccount('group', v4, 'g'), isDecodeError)
    const record = Buffer.from(GROUP_CHAIN_V1)
    record.writeUInt8(3, 8)
    assert.throws(() => decodePoolGroupIdlAccount('groupChainPolicy', record, 'r'), isDecodeError)
  })
})

describe('S8a: record versions', () => {
  it('a version-1 chain record (Devnet 2g) reads its 2h fields unset whatever its reserved bytes hold', () => {
    const dirty = Buffer.from(GROUP_CHAIN_V1)
    // the carved 2h fields sit where 2g had reserved bytes, right before the subset bitmap's
    // fixed end: fill the 42 reserved bytes of 2g
    dirty.fill(0x01, 2_074 - 42, 2_074)
    const r = decodePoolGroupIdlAccount('groupChainPolicy', dirty, 'r')
    assert.equal(r.version, 1)
    assert.equal(r.rateLimitDecimalsSet, false)
    assert.equal(r.parityCutover, false)
    assert.equal(r.bindingSession, 0)
    const view = poolGroupRecordView(r)
    assert.equal(view.recordVersion, 1)
    assert.equal(view.rateLimitDecimals, null)
    // derived: Connection never inherits, RemotePool does not, DestOverhead follows Fee
    assert.equal(view.inherits.connection, false)
    assert.equal(view.inherits.remotePool, false)
    assert.equal(view.inherits.destOverhead, view.inherits.fee)
    assert.deepEqual(view.recordTypes, [...POOL_GROUP_POLICY_TYPES])
  })

  it('a version-2 chain record reads its binding fields and its own six-bit inherits', () => {
    const v2 = Buffer.from(GROUP_CHAIN_V1)
    v2.writeUInt8(2, 8)
    const decoded = decodePoolGroupIdlAccount('groupChainPolicy', v2, 'r')
    const view = poolGroupRecordView({
      ...decoded,
      inheritsDefault: 0b10_0100,
      rateLimitDecimals: 9,
      rateLimitDecimalsSet: true,
    })
    assert.equal(view.recordVersion, 2)
    assert.equal(view.rateLimitDecimals, 9)
    assert.deepEqual(
      Object.entries(view.inherits).flatMap(([k, v]) => (v ? [k] : [])),
      ['rateLimit', 'destOverhead'],
    )
  })

  it('a policy: version 1 expands its classes, version 2 keeps its type mask', () => {
    const v1 = poolGroupRecordView({
      version: 1,
      classes: 0b0011,
      rateLimitDecimals: 0,
      rateLimitDecimalsSet: false,
    })
    assert.deepEqual(v1.recordTypes, ['connection', 'fee', 'remotePool', 'destOverhead'])
    const v2 = poolGroupRecordView({
      version: 2,
      classes: 0b00_0100,
      rateLimitDecimals: 18,
      rateLimitDecimalsSet: true,
    })
    assert.deepEqual(v2.recordTypes, ['rateLimit'])
    assert.equal(v2.rateLimitDecimals, 18)
  })
})

describe('S8a: lane tails', () => {
  it('revision 0 (Devnet 2g): no trailer, types derived, the strict end kept', () => {
    for (const data of [LANE_REV0, LANE_REV0_DRIVEN]) {
      const ext = decodePoolGroupChainConfigV2(data, 'lane').ext!
      assert.equal(ext.extRevision, 0)
      assert.deepEqual(ext.typeSource.remotePool, ext.classSource.connection)
      assert.deepEqual(ext.typeSource.destOverhead, ext.classSource.fee)
      assert.equal(ext.trustedPoolsSource, null)
      assert.equal(ext.inlineHook, null)
      assert.throws(
        () => decodePoolGroupChainConfigV2(Buffer.concat([data, Buffer.of(0)]), 'lane'),
        isDecodeError,
      )
    }
  })

  it('revision 1 (after migrate_lanes): one trailing byte (inline_hook None), decoded, not refused', () => {
    for (const [before, after] of [
      [LANE_REV0, LANE_REV1],
      [LANE_REV0_DRIVEN, LANE_REV1_DRIVEN],
    ] as const) {
      assert.equal(after.length, before.length + 1)
      const ext = decodePoolGroupChainConfigV2(after, 'lane').ext!
      assert.equal(ext.extRevision, 1)
      assert.equal(ext.inlineHook, null)
      // the conversion keeps the 2g sources (§3.5): what revision 0 derived is now stored
      const old = decodePoolGroupChainConfigV2(before, 'lane').ext!
      assert.equal(ext.typeSource.rateLimit.kind, old.typeSource.rateLimit.kind)
      // a truncated trailer is refused
      assert.throws(
        () => decodePoolGroupChainConfigV2(after.subarray(0, after.length - 1), 'lane'),
        isDecodeError,
      )
    }
  })

  it('the program converted each real lane as convert_lane_2h does (groups.rs:1863-1960)', () => {
    for (const [before, after] of [
      [LANE_REV0, LANE_REV1],
      [LANE_REV0_DRIVEN, LANE_REV1_DRIVEN],
    ] as const) {
      const old = decodePoolGroupChainConfigV2(before, 'lane').ext!
      const ext = decodePoolGroupChainConfigV2(after, 'lane').ext!
      // every type keeps its source; DestOverhead takes FEE's (the 2g rule made explicit)
      for (const type of ['connection', 'fee', 'rateLimit', 'security'] as const)
        assert.deepEqual(ext.typeSource[type], old.typeSource[type], type)
      assert.deepEqual(ext.typeSource.destOverhead, old.classSource.fee)
      // own-pool legacy bits: contiguous from bit 0 (every own pool, `bits(count)`), or none
      assert.equal(ext.ownPoolLegacy & (ext.ownPoolLegacy + 1), 0)
      if (old.classSource.connection.kind === 'inline') {
        // case (i): RemotePool inline, no trust record, nothing copied
        assert.equal(ext.typeSource.remotePool.kind, 'inline')
        assert.equal(ext.trustedPoolsSource, null)
        assert.equal(ext.ownPoolCopied, 0)
      } else if (ext.typeSource.remotePool.kind === 'inline') {
        // case (ii): RemotePool inline, the old CONNECTION record kept as the trust record, the
        // copied pools after the own ones (bits contiguous at the top of the own-pool range)
        assert.deepEqual(ext.trustedPoolsSource, old.classSource.connection)
        const copied = ext.ownPoolCopied
        const low = copied & -copied
        assert.equal(copied === 0 || ((copied + low) & copied) === 0, true, 'one contiguous run')
      } else {
        // case (iii): RemotePool stays on the record
        assert.deepEqual(ext.typeSource.remotePool, old.classSource.connection)
        assert.equal(ext.trustedPoolsSource, null)
      }
    }
  })

  /** The lane with `trailer` in place of its last byte (the `None` trailer). */
  const withTrailer = (trailer: Buffer) =>
    Buffer.concat([LANE_REV1.subarray(0, LANE_REV1.length - 1), trailer])
  const key = (n: number) => Buffer.alloc(32, n)

  it('a full inline hook trailer (235 B, the Rust maximum) decodes', () => {
    const trailer = Buffer.concat([
      Buffer.of(1), // Some(HookConfig)
      Buffer.of(1),
      key(1), // allowlist
      Buffer.of(1),
      key(2), // blocklist
      Buffer.of(1), // Some(PolicyEngineConfig)
      key(3),
      Buffer.from([4, 0, 0, 0]),
      key(4),
      key(4),
      key(4),
      key(4),
      Buffer.of(1, 1, 1), // writable_statics, on_send, on_receive
    ])
    assert.equal(trailer.length, 235)
    const hook = decodePoolGroupChainConfigV2(withTrailer(trailer), 'lane').ext!.inlineHook!
    assert.equal(hook.allowlist, new PublicKey(key(1)).toBase58())
    assert.equal(hook.blocklist, new PublicKey(key(2)).toBase58())
    assert.ok(hook.policyEngine)
    assert.throws(
      () => decodePoolGroupChainConfigV2(withTrailer(trailer.subarray(0, 234)), 'lane'),
      isDecodeError,
    )
    assert.throws(
      () =>
        decodePoolGroupChainConfigV2(withTrailer(Buffer.concat([trailer, Buffer.of(0)])), 'lane'),
      isDecodeError,
    )
  })

  it('lane_tail_revision_1_layout: the carved fields in order', () => {
    const lane = decodePoolGroupChainConfigV2(LANE_REV1, 'lane')
    const group = new PublicKey(lane.ext!.poolGroupAddress!).toBuffer()
    // the tail starts with its group; the carved bytes follow member_index (180 bytes in)
    const tail = LANE_REV1.indexOf(group, 8 + 2 + 8 + 32)
    const carved = tail + 32 + 4 + 128 + 2 + 1 + 8 + 1 + 4
    const data = Buffer.from(LANE_REV1)
    // type_source_ext [inline, slot 0], trust: the group record, legacy and copied bits, session
    data.writeUInt8(1, carved)
    data.writeUInt8(0, carved + 1)
    data.writeUInt8(2, carved + 2)
    data.writeUInt8(1, carved + 3)
    data.writeUInt32LE(0b101, carved + 4)
    data.writeUInt32LE(0x0809_0a0b, carved + 8)
    data.writeUInt32LE(0b100, carved + 12)
    data.writeUInt8(1, carved + 16)
    const ext = decodePoolGroupChainConfigV2(data, 'lane').ext!
    assert.equal(ext.extRevision, 1)
    assert.deepEqual(ext.typeSource.remotePool, { kind: 'inline' })
    assert.deepEqual(ext.typeSource.destOverhead, { kind: 'policy', slot: 0 })
    // RemotePool inline: the trust record is read
    assert.deepEqual(ext.trustedPoolsSource, { kind: 'default' })
    assert.equal(ext.ownPoolLegacy, 0b101)
    assert.equal(ext.rateLimitProofSession, 0x0809_0a0b)
    assert.equal(ext.ownPoolCopied, 0b100)
    assert.equal(ext.ftfOverridePaidByLane, true)
    // RemotePool from a record: no trust (`trust_source`)
    data.writeUInt8(1, carved + 1)
    assert.equal(decodePoolGroupChainConfigV2(data, 'lane').ext!.trustedPoolsSource, null)
    // an invalid source byte is refused
    data.writeUInt8(9, carved + 1)
    assert.throws(() => decodePoolGroupChainConfigV2(data, 'lane'), isDecodeError)
  })
})

describe('S8a/S9a: the State group tail', () => {
  const std = poolStateStdLen(poolStateAllowListLen(STATE))
  // a 64-byte `StateGroupTail` (S9a): marker, group, the four bools, member_index, count, reserved
  const tail = (marker: Buffer, outbound = 1, inbound = 0) =>
    Buffer.concat([marker, key32(7), Buffer.of(outbound, inbound, 0, 0), Buffer.alloc(20)])
  const key32 = (n: number) => Buffer.alloc(32, n)
  const read = (data: Buffer) => readStateGroupTail(data, poolStateAllowListLen(data))

  it('the marker is sha256("ccip_tokenpool:state_group_pause")[..8]', () => {
    const digest = createHash('sha256').update('ccip_tokenpool:state_group_pause').digest()
    assert.deepEqual(STATE_GROUP_PAUSE_MARKER, digest.subarray(0, 8))
  })

  it('none at the standard length (a real State); 64 B with the marker; slack; a wrong marker', () => {
    assert.equal(STATE.length, std)
    assert.deepEqual(read(STATE), { layout: 'none' })
    const paused = Buffer.concat([STATE, tail(STATE_GROUP_PAUSE_MARKER)])
    assert.deepEqual(read(paused), {
      layout: 'group64',
      group: new PublicKey(key32(7)).toBase58(),
      pausedOutbound: true,
      pausedInbound: false,
      member: false,
      left: false,
      memberIndex: 0,
      linkedLaneCount: 0,
      assignmentEpoch: 0,
      leftAt: 0n,
      suffixBytes: 0,
    })
    assert.deepEqual(read(Buffer.concat([STATE, Buffer.alloc(47)])), {
      layout: 'invalid',
      extraBytes: 47,
    })
    assert.deepEqual(read(Buffer.concat([STATE, tail(Buffer.alloc(8, 1))])), { layout: 'none' })
    // a flag that is no bool reads as no tail (the program's `deserialize(..).ok()?`)
    assert.deepEqual(read(Buffer.concat([STATE, tail(STATE_GROUP_PAUSE_MARKER, 2)])), {
      layout: 'none',
    })
  })
})

describe('S8a: events', () => {
  it('decodes the LaneMigrated2h self-CPI event of a real migrate_lanes transaction', () => {
    const events = decodePoolGroupEvents({ logs: MIGRATE_LANES_TX_LOGS as never }, PROGRAM)
    const migrated = events.filter((e) => e.name === 'LaneMigrated2h')
    assert.equal(migrated.length, 1)
    const e = migrated[0]!
    assert.ok('inlineConnection' in e.data.case || 'recordWithCopiedPools' in e.data.case)
    // another program's logs are skipped
    assert.deepEqual(
      decodePoolGroupEvents({ logs: MIGRATE_LANES_TX_LOGS as never }, PublicKey.default),
      [],
    )
  })

  it('decodes an emit! log event (Program data:) through core parseSolanaLogs', () => {
    assert.deepEqual(
      [...POOL_GROUP_LOG_EVENTS],
      ['LaneRateLimitConsumed', 'LaneReleaseSaturated', 'MemberLaneCountSaturated'],
    )
    const tag = createHash('sha256').update('event:LaneRateLimitConsumed').digest().subarray(0, 8)
    const mint = Buffer.alloc(32, 9)
    const chain = Buffer.alloc(8)
    chain.writeBigUInt64LE(16015286601757825753n)
    const amount = Buffer.alloc(8)
    amount.writeBigUInt64LE(1_000n)
    // mint, chain, direction (Inbound = 1), fast_finality, amount
    const body = Buffer.concat([tag, mint, chain, Buffer.of(1), Buffer.of(0), amount])
    const logs = parseSolanaLogs([
      `Program ${PROGRAM.toBase58()} invoke [1]`,
      `Program data: ${body.toString('base64')}`,
      `Program ${PROGRAM.toBase58()} success`,
    ])
    const e = decodePoolGroupEvents({ logs: logs as never }, PROGRAM).find(
      (x) => x.name === 'LaneRateLimitConsumed',
    )
    assert.ok(e)
    assert.equal(String(Reflect.get(Object(e.data), 'amount')), '1000')
  })
})

describe('S8a: observations (prefix decode, note 6)', () => {
  it('a 2g-length LaneGroupObservation, padded as observeLane pads it, reads its 2h fields as zero', () => {
    const full = encodeType('LaneGroupObservation', (v) => {
      v.mint = new PublicKey(Buffer.alloc(32, 5))
      v.extRevision = 1
      v.tokenDecimals = 9
      v.parityCutover = true
    })
    // the 2h fields with inline_hook and rate_limit_decimals None: 55 bytes
    const twoG = full.subarray(0, full.length - 55)
    const coder = sizedCoder(POOL_GROUPS_PROGRAM_IDL)
    const decode = (raw: Buffer) =>
      coder.types.decode<Record<string, unknown>>(
        'LaneGroupObservation',
        Buffer.concat([raw, Buffer.alloc(2048)]),
      )
    const old = decode(twoG)
    assert.equal(old.extRevision, 0)
    assert.equal(old.tokenDecimals, 0)
    assert.equal(old.parityCutover, false)
    assert.equal(old.inlineHook, null)
    const now = decode(full)
    assert.equal(now.extRevision, 1)
    assert.equal(now.tokenDecimals, 9)
    assert.equal(now.parityCutover, true)
  })
})

describe('S8a: program errors with recovery', () => {
  it('names every 2h error with its message; the recovery rows are IDL names', () => {
    const names = new Set<string>(POOL_GROUPS_PROGRAM_IDL.errors.map((e) => e.name))
    for (const name of Object.keys(POOL_GROUP_PROGRAM_ERROR_RECOVERY))
      assert.ok(names.has(name), name)
    const codes: number[] = POOL_GROUPS_PROGRAM_IDL.errors.map((e) => e.code)
    // the 26 base-pool errors 2h appends, 6112-6137, none renumbered
    for (let c = 6112; c <= 6137; c++) assert.ok(codes.includes(c), String(c))
    const paused = poolGroupProgramError(6125)
    assert.equal(paused.name, 'TokenPaused')
    assert.match(
      paused.text,
      /^TokenPaused \(.+\): clear the token pause with setPoolGroupTokenPause/,
    )
    assert.match(poolGroupProgramError(6129).text, /migratePoolGroupRecords/)
  })

  it('AccountDidNotDeserialize only on the group account; an unknown code is a newer program', () => {
    const groupLog = [
      'Program log: AnchorError caused by account: group. Error Code: AccountDidNotDeserialize. Error Number: 3003. Error Message: Failed to deserialize the account.',
    ]
    assert.match(poolGroupProgramError(3003, groupLog).text, /migratePoolGroup/)
    const other = [groupLog[0]!.replace('account: group', 'account: policy')]
    // another account: the framework error named from its log line (review S8a minor 1), not a
    // migration hint
    assert.match(poolGroupProgramError(3003, other).text, /^AccountDidNotDeserialize \(3003\)/)
    assert.doesNotMatch(poolGroupProgramError(3003, other).text, /migratePoolGroup/)
    assert.match(poolGroupProgramError(3003).text, /^Custom\(3003\)/)
    assert.match(poolGroupProgramError(9_999).text, /newer than this SDK/)
  })
})

describe('S8b: real 2h accounts captured on the fork (review S8a minor 11)', () => {
  it('a version-2 policy and its record: the six-type mask and the bound decimals', () => {
    const policy = decodePoolGroupIdlAccount('policy', POLICY_V2, 'policy')
    assert.equal(policy.version, 2)
    const view = poolGroupRecordView(policy)
    assert.deepEqual(view.recordTypes, ['fee', 'rateLimit', 'destOverhead'])
    assert.equal(view.rateLimitDecimals, 9)
    const record = decodePoolGroupIdlAccount('policyChainRecord', POLICY_RECORD_V2, 'record')
    assert.equal(record.version, 2)
    assert.ok(record.policy.equals(new PublicKey('6cpJSLL1j8z1U33xxxS7zR4614WphycdKGwK1vXSA9y7')))
    const rview = poolGroupRecordView(record)
    assert.deepEqual(rview.recordTypes, ['fee', 'rateLimit', 'destOverhead'])
    // a new record follows the policy default for every type it carries
    assert.equal(
      rview.inherits.fee && rview.inherits.rateLimit && rview.inherits.destOverhead,
      true,
    )
  })

  it('a State with the 48 B group 1-2 pause tail (captured on 5c9cfb9) is invalid on c8169a8', () => {
    // no deployment ever held one; the program reads it as no tail and its writers refuse it
    // (`InvalidStateLayout`), so the SDK reports it, never a pause (S9 §1.3)
    const tail = readStateGroupTail(STATE_PAUSED, poolStateAllowListLen(STATE_PAUSED))
    assert.deepEqual(tail, { layout: 'invalid', extraBytes: 48 })
    assert.equal(STATE_PAUSED.length, STATE.length + 48)
    // one byte short of the tail, or a State shorter than its standard length: invalid, never a
    // negative extra count
    const short = readStateGroupTail(STATE_PAUSED.subarray(0, STATE_PAUSED.length - 1), 0)
    assert.equal(short.layout, 'invalid')
    const truncated = readStateGroupTail(STATE.subarray(0, STATE.length - 4), 0)
    assert.deepEqual(truncated, { layout: 'invalid', extraBytes: 0 })
  })
})
