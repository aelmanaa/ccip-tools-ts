/**
 * S9a units (S9 §5.1, the S9a rows): the 2h group 3-4 decoders (the 64-byte State slot, registry
 * v1/v2, the lane tail's `member_counted`, the engine provider bit, the 48-chain lengths), the IDL
 * re-vendor at c8169a8 (append-only errors, the new events), the recovery rows, the event warnings
 * of write results, and the membership read helpers. Vectors are ported from the program's Rust
 * tests at c8169a8 where they exist (named in each case).
 */

import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { describe, it } from 'node:test'

import { BN } from '@coral-xyz/anchor'
import { Keypair, PublicKey } from '@solana/web3.js'

import { parseSolanaLogs } from '../../../solana/utils.ts'
import { CCTDataDecodeError, CCTParamsInvalidError } from '../../errors.ts'
import { POOL_GROUPS_5C9CFB9_BASE_ERRORS } from './__tests__/errors-5c9cfb9.ts'
import { GROUP_V3, LANE_REV1, POLICY_V2, STATE, STATE_BOUND } from './__tests__/vectors-2h.ts'
import {
  LEGACY_MAX_POOL_GROUP_CHAINS,
  MAX_POOL_GROUP_CHAINS,
  MAX_POOL_GROUP_FEE_TOKENS,
  POOL_GROUP_REGISTRY_DISCRIMINATOR,
  STATE_GROUP_PAUSE_MARKER,
  decodePoolGroupChainConfigV2,
  decodePoolGroupRegistry,
  poolGroupAccountLenForChains,
  poolGroupChainCapacity,
  poolStateAllowListLen,
  poolStateStdLen,
  readStateGroupTail,
  stateTailPause,
} from './accounts.ts'
import { ENGINE_PROVIDES_POOL_DATA, decodeHookConfig } from './decode.ts'
import {
  type PoolGroupEvent,
  decodePoolGroupEvents,
  landedPoolGroupEvents,
  poolGroupEventWarning,
} from './events.ts'
import { parseEngine } from './operations/hook-writes.ts'
import { memberMembershipOf, registryView, tokenSlotOf } from './operations/token-membership.ts'
import { POOL_GROUP_PROGRAM_ERROR_RECOVERY, poolGroupProgramError } from './program-errors.ts'
import { POOL_GROUPS_PROGRAM_IDL } from './program.ts'

const PROGRAM = new PublicKey('22P6h4QV5wswBX63KCncFGctC9dyVRMjykBBDdhwXjg7')
const key = (n: number) => new PublicKey(Buffer.alloc(32, n))

/** A 64-byte `StateGroupTail` (Borsh): marker, group, the four bools, member_index, linked_lane_count, reserved[12]. */
function slot(
  o: {
    marker?: Buffer
    group?: PublicKey
    flags?: [number, number, number, number]
    memberIndex?: number
    linkedLaneCount?: number
  } = {},
): Buffer {
  const out = Buffer.alloc(64)
  ;(o.marker ?? STATE_GROUP_PAUSE_MARKER).copy(out, 0)
  ;(o.group ?? key(9)).toBuffer().copy(out, 8)
  Buffer.from(o.flags ?? [0, 0, 0, 0]).copy(out, 40)
  out.writeUInt32LE(o.memberIndex ?? 0, 44)
  out.writeUInt32LE(o.linkedLaneCount ?? 0, 48)
  return out
}
const withTail = (tail: Buffer) => Buffer.concat([STATE, tail])
const read = (data: Buffer) => readStateGroupTail(data, poolStateAllowListLen(data))

describe('S9a: the 64-byte State slot (StateGroupTail)', () => {
  it('state_group_tail_layout_is_pinned: each field at its offset', () => {
    // the Rust vector: group key(9), paused_outbound, member, left, member_index 0x01020304,
    // linked_lane_count 0x0a0b0c0d; bytes 40..44 = [1, 0, 1, 1]
    const data = withTail(
      slot({ flags: [1, 0, 1, 1], memberIndex: 0x0102_0304, linkedLaneCount: 0x0a0b_0c0d }),
    )
    const tail = data.subarray(STATE.length)
    assert.deepEqual([...tail.subarray(44, 48)], [4, 3, 2, 1])
    assert.deepEqual([...tail.subarray(48, 52)], [0xd, 0xc, 0xb, 0xa])
    assert.deepEqual(read(data), {
      layout: 'group64',
      group: key(9).toBase58(),
      pausedOutbound: true,
      pausedInbound: false,
      member: true,
      left: true,
      memberIndex: 0x0102_0304,
      linkedLaneCount: 0x0a0b_0c0d,
      assignmentEpoch: 0,
      leftAt: 0n,
      suffixBytes: 0,
    })
    // review L2: member-only and left-only pin each flag's own byte
    const memberOnly = read(withTail(slot({ flags: [0, 1, 1, 0] })))
    assert.ok(memberOnly.layout === 'group64')
    assert.deepEqual(
      [memberOnly.pausedOutbound, memberOnly.pausedInbound, memberOnly.member, memberOnly.left],
      [false, true, true, false],
    )
    const leftOnly = read(withTail(slot({ flags: [0, 1, 0, 1] })))
    assert.ok(leftOnly.layout === 'group64' && !leftOnly.member && leftOnly.left)
  })

  it('a_state_pause_tail_needs_its_exact_length_and_marker: std+63, std+65, a wrong marker, std', () => {
    const std = poolStateStdLen(poolStateAllowListLen(STATE))
    assert.equal(STATE.length, std)
    const full = withTail(slot({ flags: [0, 1, 0, 0] }))
    assert.equal(read(full).layout, 'group64')
    // +63 bytes: no row explains them
    assert.deepEqual(read(full.subarray(0, full.length - 1)), { layout: 'invalid', extraBytes: 63 })
    // 2i P-L §8.6: the tail may be followed by State sections (`read` accepts >= std + 64)
    const sectioned = read(Buffer.concat([full, Buffer.of(0)]))
    assert.ok(sectioned.layout === 'group64')
    assert.equal(sectioned.suffixBytes, 1)
    // without the marker a longer State is no tail either
    const unmarked = Buffer.concat([full, Buffer.of(0)])
    unmarked[std] = unmarked[std]! ^ 1
    assert.deepEqual(read(unmarked), { layout: 'none' })
    // a wrong marker at the right length: no tail (the program's `read` returns None)
    const wrong = Buffer.from(full)
    wrong[std] = wrong[std]! ^ 1
    assert.deepEqual(read(wrong), { layout: 'none' })
    assert.deepEqual(read(STATE), { layout: 'none' })
  })

  it('a real bound State (fork, bind_group_member on 7MsUX8): the slot after the standard length', () => {
    assert.equal(STATE_BOUND.length, poolStateStdLen(poolStateAllowListLen(STATE_BOUND)) + 64)
    assert.deepEqual(read(STATE_BOUND), {
      layout: 'group64',
      group: '7MsUX86t1XDNjKdc9HvsLwUXp9QUuQr4Li24jmXm8Uge',
      pausedOutbound: false,
      pausedInbound: false,
      member: true,
      left: false,
      memberIndex: 2,
      linkedLaneCount: 0,
      assignmentEpoch: 0,
      leftAt: 0n,
      suffixBytes: 0,
    })
  })

  it('a bool byte above 1 in any of the four flags reads as no tail (Borsh decode fails)', () => {
    for (let i = 0; i < 4; i++) {
      const flags: [number, number, number, number] = [0, 0, 0, 0]
      flags[i] = 2
      assert.deepEqual(read(withTail(slot({ flags }))), { layout: 'none' }, `flag ${i}`)
    }
  })

  it('the group 1-2 48-byte tail is invalid (no deployment held one; writers refuse it)', () => {
    const old = Buffer.concat([
      STATE_GROUP_PAUSE_MARKER,
      key(7).toBuffer(),
      Buffer.of(1, 0),
      Buffer.alloc(6),
    ])
    assert.deepEqual(read(withTail(old)), { layout: 'invalid', extraBytes: 48 })
  })

  it('stateTailPause and tokenSlotOf shape a slot for the reads', () => {
    const tail = read(withTail(slot({ flags: [1, 0, 1, 0], memberIndex: 3, linkedLaneCount: 2 })))
    assert.deepEqual(stateTailPause(tail), {
      group: key(9).toBase58(),
      outbound: true,
      inbound: false,
    })
    assert.deepEqual(tokenSlotOf(tail), {
      stateLayout: 'tail64',
      slot: {
        group: key(9).toBase58(),
        member: true,
        left: false,
        memberIndex: 3,
        linkedLaneCount: 2,
        tokenPause: { outbound: true, inbound: false },
      },
    })
    assert.deepEqual(tokenSlotOf({ layout: 'none' }), { stateLayout: 'standard', slot: null })
    assert.deepEqual(tokenSlotOf({ layout: 'invalid', extraBytes: 48 }), {
      stateLayout: 'invalid',
      slot: null,
    })
    assert.equal(stateTailPause({ layout: 'none' }), null)
  })

  it('memberMembershipOf: bound only for a member slot of this group', () => {
    const info = (data: Buffer, owner = PROGRAM) => ({
      data,
      owner,
      lamports: 1,
      executable: false,
    })
    const G = key(9).toBase58()
    const bound = memberMembershipOf(
      info(withTail(slot({ flags: [0, 0, 1, 0], memberIndex: 4, linkedLaneCount: 1 }))),
      PROGRAM,
      G,
    )
    assert.deepEqual(
      { ...bound, slot: undefined },
      { bound: true, memberIndex: 4, linkedLaneCount: 1, stateLayout: 'tail64', slot: undefined },
    )
    // another group's member slot, a left slot, a pause-only slot: not bound here
    for (const [tail, group] of [
      [slot({ flags: [0, 0, 1, 0] }), key(8).toBase58()],
      [slot({ flags: [0, 0, 0, 1] }), G],
      [slot({ flags: [1, 1, 0, 0] }), G],
    ] as const) {
      const m = memberMembershipOf(info(withTail(tail)), PROGRAM, group)
      assert.ok(m)
      assert.equal(m.bound, false)
      assert.equal(m.memberIndex, null)
      assert.equal(m.linkedLaneCount, 0)
    }
    assert.equal(memberMembershipOf(info(STATE), PROGRAM, G)?.stateLayout, 'standard')
    assert.equal(memberMembershipOf(info(STATE, key(1)), PROGRAM, G), null)
    assert.equal(memberMembershipOf(null, PROGRAM, G), null)
  })
})

/** A registry account: version, bump, group, the three counters, reserved[28], then the v2 fee tokens. */
function registry(
  version: number,
  o: { bound?: number; tokens?: PublicKey[]; count?: number; len?: number } = {},
) {
  const v1 = Buffer.alloc(82)
  POOL_GROUP_REGISTRY_DISCRIMINATOR.copy(v1, 0)
  v1.writeUInt8(version, 8)
  v1.writeUInt8(7, 9)
  key(1).toBuffer().copy(v1, 10)
  v1.writeUInt32LE(5, 42) // next_member_index
  v1.writeUInt32LE(3, 46) // member_count
  v1.writeUInt32LE(o.bound ?? 0, 50) // bound_member_count, carved from reserved
  let data = v1
  if (version === 2) {
    const list = Buffer.alloc(1 + 4 * 32)
    list.writeUInt8(o.count ?? o.tokens?.length ?? 0, 0)
    ;(o.tokens ?? []).forEach((t, i) => t.toBuffer().copy(list, 1 + 32 * i))
    data = Buffer.concat([v1, list])
  }
  if (o.len !== undefined)
    data =
      o.len <= data.length
        ? data.subarray(0, o.len)
        : Buffer.concat([data, Buffer.alloc(o.len - data.length)])
  return data
}

describe('S9a: GroupRegistry v1 (82 B) and v2 (211 B)', () => {
  it('group_registry_v1_and_v2_layouts: bound_member_count at offset 50; v2 fee tokens after the v1 bytes', () => {
    const v1 = decodePoolGroupRegistry(registry(1, { bound: 0x0102_0304 }), 'r')
    assert.deepEqual(v1, {
      version: 1,
      poolGroupAddress: key(1).toBase58(),
      nextMemberIndex: 5,
      memberCount: 3,
      boundMemberCount: 0x0102_0304,
      feeTokens: [],
    })
    // bytes written before 2h group 3 (zero reserved): no bound member
    assert.equal(decodePoolGroupRegistry(registry(1), 'r').boundMemberCount, 0)
    for (let n = 0; n <= MAX_POOL_GROUP_FEE_TOKENS; n++) {
      const tokens = Array.from({ length: n }, (_, i) => key(20 + i))
      const v2 = decodePoolGroupRegistry(registry(2, { tokens, bound: 3 }), 'r')
      assert.equal(v2.version, 2)
      assert.equal(v2.boundMemberCount, 3)
      assert.deepEqual(
        v2.feeTokens,
        tokens.map((t) => t.toBase58()),
        `${n} tokens`,
      )
    }
    // an out-of-range count never reads past the array (`list()` clamps at 4)
    const tokens = [key(8), key(9), key(10), key(11)]
    assert.equal(
      decodePoolGroupRegistry(registry(2, { tokens, count: 9 }), 'r').feeTokens.length,
      4,
    )
  })

  it('group_registry_load_checks_the_length_per_version: each version only at its own length', () => {
    for (const [version, len] of [
      [1, 211],
      [2, 82],
      [1, 83],
      [2, 212],
      [1, 81],
    ] as const)
      assert.throws(
        () => decodePoolGroupRegistry(registry(version, { len }), 'r'),
        CCTDataDecodeError,
        `version ${version} at ${len} bytes`,
      )
    assert.throws(() => decodePoolGroupRegistry(registry(3, { len: 82 }), 'r'), CCTDataDecodeError)
    const wrongDisc = registry(1)
    wrongDisc[0] = wrongDisc[0]! ^ 1
    assert.throws(() => decodePoolGroupRegistry(wrongDisc, 'r'), CCTDataDecodeError)
  })

  it('registryView: null without an account; the decoded view with its address', () => {
    const address = Keypair.generate().publicKey
    assert.equal(registryView(null, address, PROGRAM), null)
    const view = registryView(
      {
        data: registry(2, { tokens: [key(8)], bound: 2 }),
        owner: PROGRAM,
        lamports: 1,
        executable: false,
      },
      address,
      PROGRAM,
    )
    assert.deepEqual(view, {
      address: address.toBase58(),
      poolGroupAddress: key(1).toBase58(),
      version: 2,
      nextMemberIndex: 5,
      memberCount: 3,
      boundMemberCount: 2,
      feeTokens: [key(8).toBase58()],
    })
    assert.throws(
      () =>
        registryView(
          { data: registry(1), owner: key(3), lamports: 1, executable: false },
          address,
          PROGRAM,
        ),
      CCTDataDecodeError,
    )
  })
})

/** The byte offset of `member_counted` in a version-2 `ChainConfigV2` (S9 §1.3, `btp/groups.rs:1551-1604`). */
function memberCountedAt(data: Buffer): number {
  // discriminator, bump, version, selector, mint, finality (u16 × 2), fee (u32 × 4, u16 × 2, bool),
  // threshold amount
  let at = 8 + 1 + 1 + 8 + 32 + 4 + 21 + 8
  for (let v = 0; v < 4; v++) at += 4 + 32 * data.readUInt32LE(at) // the four CCV lists
  // ext: group, class_source[4], policy_slots[4], paused × 2, format, ccv_epoch, group_driven,
  // member_index, ext_revision, type_source_ext[2], trusted_pools_source, own_pool_legacy,
  // rate_limit_proof_session, own_pool_copied, ftf_override_paid_by_lane
  return at + 32 + 4 + 128 + 2 + 1 + 8 + 1 + 4 + 1 + 2 + 1 + 4 + 4 + 4 + 1
}

describe('S9a: lane tail member_counted (carved from reserved)', () => {
  it('reads the byte after ftf_override_paid_by_lane; reserved shrinks to 9', () => {
    const at = memberCountedAt(LANE_REV1)
    assert.equal(LANE_REV1[at], 0)
    assert.equal(decodePoolGroupChainConfigV2(LANE_REV1, 'l').ext?.memberCounted, false)
    const counted = Buffer.from(LANE_REV1)
    counted[at] = 1
    const ext = decodePoolGroupChainConfigV2(counted, 'l').ext
    assert.ok(ext)
    assert.equal(ext.memberCounted, true)
    // the neighbours are untouched
    assert.equal(ext.ftfOverridePaidByLane, false)
    assert.deepEqual(ext.uid, decodePoolGroupChainConfigV2(LANE_REV1, 'l').ext?.uid)
    counted[at] = 2
    assert.throws(() => decodePoolGroupChainConfigV2(counted, 'l'), CCTDataDecodeError)
  })
})

describe('S9a: 48-chain caps and account lengths', () => {
  it('Group 4,230 / 4,422 B and Policy 2,260 / 2,452 B (24 and 48 chains)', () => {
    assert.equal(MAX_POOL_GROUP_CHAINS, 48)
    assert.equal(LEGACY_MAX_POOL_GROUP_CHAINS, 24)
    assert.equal(poolGroupAccountLenForChains('group', 24), 4230)
    assert.equal(poolGroupAccountLenForChains('group', 48), 4422)
    assert.equal(poolGroupAccountLenForChains('policy', 24), 2260)
    assert.equal(poolGroupAccountLenForChains('policy', 48), 2452)
    // the fork-captured accounts (24-chain room) agree
    assert.equal(GROUP_V3.length, poolGroupAccountLenForChains('group', 24))
    assert.equal(POLICY_V2.length, poolGroupAccountLenForChains('policy', 24))
    assert.equal(poolGroupChainCapacity('group', GROUP_V3.length), 24)
    assert.equal(poolGroupChainCapacity('group', 4422), 48)
    assert.equal(poolGroupChainCapacity('policy', 2452), 48)
    assert.equal(poolGroupChainCapacity('policy', 2260), 24)
  })
})

describe('S9a: the engine provider bit (bit 7)', () => {
  const engine = (writableStatics: number, statics = 2) => ({
    allowlist: null,
    blocklist: null,
    policyEngine: {
      program: key(4),
      staticAccounts: Array.from({ length: statics }, (_, i) => key(30 + i)),
      writableStatics,
      onSend: true,
      onReceive: true,
    },
  })
  it('decodes bit 7 as providesPoolData, never as a static index', () => {
    assert.equal(ENGINE_PROVIDES_POOL_DATA, 0x80)
    const provider = decodeHookConfig(engine(0x81) as never).policyEngine!
    assert.deepEqual(provider.writableStatics, [0])
    assert.equal(provider.providesPoolData, true)
    const plain = decodeHookConfig(engine(0b10) as never).policyEngine!
    assert.deepEqual(plain.writableStatics, [1])
    assert.equal(plain.providesPoolData, false)
  })

  it('a read engine round-trips into a write (bit 7 kept); a provider needs both directions', () => {
    const read = decodeHookConfig(engine(0x81) as never).policyEngine!
    const parsed = parseEngine('op', PROGRAM, read)!
    assert.equal(parsed.writableStatics, 0x81)
    const off = parseEngine('op', PROGRAM, { ...read, providesPoolData: false })!
    assert.equal(off.writableStatics, 0x01)
    // omitted: false (the S8 statics only)
    const { providesPoolData: _p, ...without } = read
    assert.equal(parseEngine('op', PROGRAM, without)!.writableStatics, 0x01)
    for (const sides of [
      { onSend: true, onReceive: false },
      { onSend: false, onReceive: true },
    ])
      assert.throws(
        () => parseEngine('op', PROGRAM, { ...read, ...sides }),
        (e: unknown) =>
          e instanceof CCTParamsInvalidError && /ProviderNeedsBothDirections/.test(e.message),
      )
    assert.throws(
      () => parseEngine('op', PROGRAM, { ...read, providesPoolData: 'yes' }),
      CCTParamsInvalidError,
    )
  })
})

describe('S9a: the IDL (c8169a8, re-vendored at 7b2843b in S9e)', () => {
  const errors = POOL_GROUPS_PROGRAM_IDL.errors.map((e) => [e.code, e.name] as const)
  it('append-only: every (code, name) of pool-groups-5c9cfb9 reappears unchanged', () => {
    const now = new Set(errors.map(([c, n]) => `${c}:${n}`))
    for (const [code, name] of POOL_GROUPS_5C9CFB9_BASE_ERRORS)
      assert.ok(now.has(`${code}:${name}`), `${code} ${name}`)
  })

  it('the 19 group 3-4 errors at 6138-6156, each with a recovery row', () => {
    const added = errors.filter(([c]) => c >= 6138 && c <= 6156)
    assert.deepEqual(
      added.map(([, n]) => n),
      [
        'MintNotGroupMember',
        'GroupMemberHasLinkedLanes',
        'MemberLaneNotLinked',
        'LaneMintNotMember',
        'MemberLaneNotCounted',
        'MintIsMemberOfOtherGroup',
        'FeeTokenVaultMissing',
        'TooManyGroupFeeTokens',
        'InvalidFeeToken',
        'MemberPausedByGroup',
        'MembersNotBound',
        'LanePausedByGroup',
        'SubsetTokenNotFound',
        'MemberFeesFrozen',
        'ProviderNeedsBothDirections',
        'EnginePoolDataInvalid',
        'EnginePoolDataTooLong',
        'AdditionalPoolDataConflict',
        'ProviderRequiresLongPoolData',
      ],
    )
    for (const [code, name] of added) {
      assert.ok(POOL_GROUP_PROGRAM_ERROR_RECOVERY[name], name)
      assert.match(poolGroupProgramError(code).text, new RegExp(`^${name} \\(.+\\): .+`))
    }
  })

  it('the 5 new events and GroupLaneClosed.byGroupRole decode from emit_cpi data', () => {
    const names = POOL_GROUPS_PROGRAM_IDL.events.map((e) => e.name)
    for (const n of [
      'GroupFeeTokensSet',
      'GroupMemberBound',
      'MemberFeesUnswept',
      'LaneDetached',
      'MemberLaneCountSaturated',
    ])
      assert.ok(names.includes(n as never), n)
    const closed = POOL_GROUPS_PROGRAM_IDL.events.find((e) => e.name === 'GroupLaneClosed')!
    assert.ok(closed.fields.some((f) => f.name === 'byGroupRole'))
    // GroupMemberBound {group, mint, member_index, lanes_counted} as a `Program data:` line
    const tag = createHash('sha256').update('event:GroupMemberBound').digest().subarray(0, 8)
    const index = Buffer.alloc(4)
    index.writeUInt32LE(7)
    const counted = Buffer.alloc(4)
    counted.writeUInt32LE(2)
    const body = Buffer.concat([tag, key(1).toBuffer(), key(2).toBuffer(), index, counted])
    const logs = parseSolanaLogs([
      `Program ${PROGRAM.toBase58()} invoke [1]`,
      `Program data: ${body.toString('base64')}`,
      `Program ${PROGRAM.toBase58()} success`,
    ])
    const [e] = decodePoolGroupEvents({ logs: logs as never }, PROGRAM)
    assert.ok(e?.name === 'GroupMemberBound')
    assert.equal(e.data.memberIndex, 7)
    assert.equal(e.data.lanesCounted, 2)
    assert.ok(e.data.mint.equals(key(2)))
  })
})

describe('S9a: events in write results (§2.11)', () => {
  const saturated = {
    name: 'MemberLaneCountSaturated',
    data: { group: key(1), mint: key(2) },
    index: 0,
  } as PoolGroupEvent
  const release = {
    name: 'LaneReleaseSaturated',
    data: {
      group: key(1),
      policy: null,
      remoteChainSelector: new BN(5),
      laneTotal: { outboundCapacity: new BN(0) },
      demand: { outboundCapacity: new BN(1) },
    },
    index: 1,
  } as unknown as PoolGroupEvent

  it('the two accounting anomalies are warnings; other events are not', () => {
    const w = poolGroupEventWarning(saturated)
    assert.ok(w)
    assert.equal(w.severity, 'warning')
    assert.equal(w.tokenAddress, key(2).toBase58())
    assert.match(w.reason, /^MemberLaneCountSaturated: /)
    const r = poolGroupEventWarning(release)
    assert.ok(r)
    assert.equal(r.severity, 'warning')
    assert.equal(r.remoteChainSelector, 5n)
    assert.match(r.reason, /^LaneReleaseSaturated: .*pool group /)
    assert.equal(
      poolGroupEventWarning({ name: 'GroupMemberBound', data: {}, index: 0 } as PoolGroupEvent),
      null,
    )
  })

  it('landedPoolGroupEvents: events in order; an unreadable transaction is a warning, never an error', async () => {
    const tag = createHash('sha256')
      .update('event:MemberLaneCountSaturated')
      .digest()
      .subarray(0, 8)
    const body = Buffer.concat([tag, key(1).toBuffer(), key(2).toBuffer()])
    const logs = parseSolanaLogs([
      `Program ${PROGRAM.toBase58()} invoke [1]`,
      `Program data: ${body.toString('base64')}`,
      `Program ${PROGRAM.toBase58()} success`,
    ])
    const chain = {
      getTransaction: async (hash: string) => {
        if (hash === 'gone') throw new Error('not found')
        return { logs } as never
      },
    }
    const out = await landedPoolGroupEvents(chain, PROGRAM, ['a', 'gone'])
    assert.deepEqual(
      out.events.map((e) => e.name),
      ['MemberLaneCountSaturated'],
    )
    assert.equal(out.findings.length, 2)
    assert.match(out.findings[0]!.reason, /^MemberLaneCountSaturated/)
    assert.match(out.findings[1]!.reason, /landed transaction gone could not be read/)
    assert.ok(out.findings.every((f) => f.severity === 'warning'))
  })
})
