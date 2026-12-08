/**
 * S8c units (program 2h, chainlink-ccip-solana-2h 5c9cfb9): the lane rules each transfer path
 * applies (fail-closed codes per direction, G1, the token pause order, the legacy rule), and the
 * pure writer guards (binding session, decimals, target refs, legacy confirmation, token pause
 * planning, the record pool-data fee, inline G7). Vectors mirror the Rust tests
 * `g5_lane_fee_truth_table`, `rate_limit_decimals_table`, `legacy_rule_truth_table` and
 * `in_group_consumption_fails_closed_without_the_governed_ftf_bucket`.
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  type AccountInfo,
  type Connection,
  Keypair,
  PublicKey,
  SYSVAR_CLOCK_PUBKEY,
} from '@solana/web3.js'

import '../../../index.ts'
import { deriveTokenPoolChainConfigOverridePda } from '../../../solana/token-pool.ts'
import { CCTParamsInvalidError } from '../../errors.ts'
import {
  LANE_LINKED_MARKER,
  POOL_GROUP_MEMBER_DISCRIMINATOR,
  STATE_GROUP_PAUSE_MARKER,
  poolGroupPdas,
  poolGroupsCoder,
} from './accounts.ts'
import {
  type GroupChainOpts,
  type Tail,
  CC_ADDR,
  GCP,
  GROUP,
  MINT,
  NOW,
  POLICY,
  PROGRAM,
  RECORD,
  SEPOLIA,
  STATE,
  V2_ADDR,
  bn,
  chainConfigData,
  chainConfigV2Data,
  clockData,
  groupChainData,
  policyChainData,
  stateData,
} from './fixtures.test.helpers.ts'
import {
  type PoolGroupLaneState,
  attachPoolGroupLaneRecords,
  attachPoolGroupLaneToken,
  decodePoolGroupLaneBase,
  isUnread,
  laneFailsClosed,
  laneFailsClosedFtf,
  laneMergedFee,
  lanePauseStatus,
  lanePauses,
  laneRemoteLegacy,
  poolGroupLaneConfig,
  poolGroupLaneRecordKeys,
  poolGroupLaneStatus,
  poolGroupLaneTokenKeys,
  poolGroupRemoteBuckets,
} from './lane.ts'
import { feeCoverageRecords } from './operations/member-admin.ts'
import {
  TRUST_REF,
  requireLegacyConfirmed,
  requireNoBindingSession,
  requireRateLimitDecimals,
  requireTargetRefsUnchanged,
  targetRefs,
} from './operations/parity-guards.ts'
import {
  type MintFacts,
  applyTokenPause,
  planTokenPause,
  tokenPauseMintFacts,
  tokenPauseWrites,
} from './operations/token-pause.ts'
import { parseEnablement } from './planners/enable-chain.ts'
import type { GenerateEnableMultiTokenPoolChainParams } from './planners/types.ts'
import { roleTable } from './roles.test.helpers.ts'
import type { GroupRoleFacts } from './roles.ts'
import {
  type IdlPolicySection,
  mergedPoolDataFee,
  requireInlineFeeConfig,
  requirePoolDataFee,
} from './sections.ts'
import { POOL_GROUP_ROLES } from './types.ts'

const info = (data: Buffer, owner = PROGRAM): AccountInfo<Buffer> => ({
  data,
  owner,
  lamports: 1,
  executable: false,
})

/** A `State` with a 48-byte token pause tail of `group`. */
function pausedState(group: PublicKey, outbound: boolean, inbound: boolean): Buffer {
  // the 64-byte group slot (S9a; group 1-2's 48 bytes read as invalid on c8169a8)
  const tail = Buffer.alloc(64)
  STATE_GROUP_PAUSE_MARKER.copy(tail, 0)
  group.toBuffer().copy(tail, 8)
  tail[40] = outbound ? 1 : 0
  tail[41] = inbound ? 1 : 0
  return Buffer.concat([stateData(), tail])
}

/** A `State` whose 64-byte slot binds the mint as a member of `group` (S9c: after the cutover only bound members transfer, rule 6). */
function memberState(group: PublicKey, memberIndex = 0): Buffer {
  const data = pausedState(group, false, false)
  const tail = data.subarray(data.length - 64)
  tail[42] = 1
  tail.writeUInt32LE(memberIndex, 44)
  return data
}

/** A group-governed (version 2) or standard (version 1) FTF override. */
const overrideData = async (version: 1 | 2) =>
  await poolGroupsCoder.accounts.encode('chainConfigOverride', {
    bump: 255,
    version,
    base: {
      remoteChainSelector: bn(SEPOLIA),
      mint: MINT,
      inboundRateLimit: {
        tokens: bn(0),
        lastUpdated: bn(0),
        cfg: { enabled: false, capacity: bn(0), rate: bn(0) },
      },
      outboundRateLimit: {
        tokens: bn(0),
        lastUpdated: bn(0),
        cfg: { enabled: false, capacity: bn(0), rate: bn(0) },
      },
      overrideType: { ftf: {} },
    },
  })

/** A linked lane (every source as given, revision 1 unless `tail.rev1` is absent) with its records. */
function laneState(
  tail: Tail,
  opts: {
    gcp?: GroupChainOpts
    state?: Buffer | null
    override?: Buffer | null
    v2?: (data: Buffer) => void
    extra?: [PublicKey, Buffer][]
  } = {},
): PoolGroupLaneState {
  const v2 = chainConfigV2Data({ group: GROUP, ...tail })
  opts.v2?.(v2)
  const base = decodePoolGroupLaneBase(
    PROGRAM,
    MINT,
    SEPOLIA,
    info(chainConfigData(LANE_LINKED_MARKER)),
    info(v2),
  )
  assert.ok(base && !isUnread(base), 'the fixture lane decodes')
  const keys = poolGroupLaneRecordKeys(base)
  assert.ok(keys && !isUnread(keys))
  const token = poolGroupLaneTokenKeys(base)
  const accounts = new Map<string, AccountInfo<Buffer> | null>([
    [GCP.toBase58(), info(groupChainData(opts.gcp))],
    [token.state.toBase58(), opts.state === null ? null : info(opts.state ?? stateData())],
    [token.override.toBase58(), opts.override ? info(opts.override) : null],
    ...(opts.extra ?? []).map(([k, d]): [string, AccountInfo<Buffer>] => [k.toBase58(), info(d)]),
  ])
  const state = attachPoolGroupLaneRecords(base, keys, accounts, NOW)
  assert.ok(!isUnread(state))
  const attached = attachPoolGroupLaneToken(state, accounts)
  assert.ok(!isUnread(attached), isUnread(attached) ? attached.reason : '')
  return attached
}

/** Every type from the group default; RemotePool and DestOverhead too (revision 1). */
const DEFAULTS: Tail = { sources: [1, 1, 1, 1], rev1: { remotePool: 1, destOverhead: 1 } }
/** A record fee that passes G5 (enabled, gas, 192 bytes). */
const GOOD_FEE: GroupChainOpts = { longFee: true }

const codes = (state: PoolGroupLaneState) => {
  const f = laneFailsClosed(state)
  assert.ok(!isUnread(f))
  return Object.fromEntries(f.map((x) => [x.code, [...x.directions].sort()]))
}

describe('S8c lane rules: fail-closed codes per direction (resolve_lane_policy_with order)', () => {
  it('G5 (g5_lane_fee_truth_table): a revision-1 lane needs an enabled fee with gas; sends only', () => {
    assert.deepEqual(codes(laneState(DEFAULTS, { gcp: GOOD_FEE })), {})
    // a disabled record fee: LaneFeeNotFound outbound; receives pass
    assert.deepEqual(codes(laneState(DEFAULTS)), { LaneFeeNotFound: ['outbound'] })
    // revision 0 is exempt (the 2g rule until its group's cutover)
    assert.deepEqual(codes(laneState({ sources: [1, 1, 1, 1] })), {})
    // enabled without gas: DestOverheadNotFound
    const noGas = laneState(DEFAULTS, { gcp: { feeBps: 5 } })
    assert.deepEqual(codes(noGas), { DestOverheadNotFound: ['outbound'] })
  })

  it('a record Fee with an inline DestOverhead merges the lane overhead (poolGroupLaneConfig, §5.5)', () => {
    const tail: Tail = { sources: [1, 1, 1, 1], rev1: { remotePool: 1, destOverhead: 0 } }
    // the lane's own overhead: gas 0 (the fixture's ChainConfigV2 body) → DestOverheadNotFound
    const s = laneState(tail, { gcp: GOOD_FEE })
    const merged = laneMergedFee(s)
    assert.ok(merged && !isUnread(merged))
    assert.equal(merged.isEnabled, true) // the record's fee fields
    assert.equal(merged.destBytesOverhead, 0) // the lane's own overhead
    assert.deepEqual(codes(s), { DestOverheadNotFound: ['outbound'] })
    // the lane's own overhead set (gas 50,000, 64 bytes at body offsets 8+1+1+8+32+4)
    const set = laneState(tail, {
      gcp: GOOD_FEE,
      v2: (d) => {
        d.writeUInt32LE(50_000, 54)
        d.writeUInt32LE(64, 58)
      },
    })
    const merged2 = laneMergedFee(set)
    assert.ok(merged2 && !isUnread(merged2))
    assert.equal(merged2.destGasOverhead, 50_000)
    assert.equal(merged2.destBytesOverhead, 64)
    assert.deepEqual(codes(set), {})
  })

  it('G2 (rate_limit_decimals_table): bound and different fails both ways at once; unbound only after cutover', () => {
    // bound to 6, the mint has 9: both directions, any revision, before the cutover
    assert.deepEqual(codes(laneState(DEFAULTS, { gcp: { ...GOOD_FEE, rateLimitDecimals: 6 } })), {
      InvalidRateLimitPolicyDecimals: ['inbound', 'outbound'],
    })
    assert.deepEqual(
      codes(laneState({ sources: [1, 1, 1, 1] }, { gcp: { rateLimitDecimals: 6 } })),
      { InvalidRateLimitPolicyDecimals: ['inbound', 'outbound'] },
    )
    // unbound passes before the cutover, fails after it
    assert.deepEqual(
      codes(laneState(DEFAULTS, { gcp: { ...GOOD_FEE, rateLimitDecimals: null } })),
      {},
    )
    assert.deepEqual(
      codes(
        laneState(
          { ...DEFAULTS, counted: true },
          {
            gcp: { ...GOOD_FEE, rateLimitDecimals: null, parityCutover: true },
            state: memberState(GROUP),
          },
        ),
      ),
      { RateLimitDecimalsUnbound: ['inbound', 'outbound'] },
    )
    // a bound record and no readable State: the lane cannot be judged (never a pass)
    assert.ok(
      isUnread(laneFailsClosed(laneState(DEFAULTS, { gcp: GOOD_FEE, state: null }))),
      'unread',
    )
  })

  it('LaneNotMigrated comes first after the cutover; RemotePoolRecordNotFound on an empty record', () => {
    assert.deepEqual(
      codes(
        laneState(
          { sources: [1, 1, 1, 1], counted: true },
          { gcp: { rateLimitDecimals: 6, parityCutover: true }, state: memberState(GROUP) },
        ),
      ),
      { LaneNotMigrated: ['inbound', 'outbound'] },
    )
    // revision 1, RemotePool from a record without pools: both directions
    assert.deepEqual(codes(laneState(DEFAULTS, { gcp: { ...GOOD_FEE, remotePools: [] } })), {
      RemotePoolRecordNotFound: ['inbound', 'outbound'],
    })
    // revision 0 keeps the 61671e4 behaviour until the cutover (N7)
    assert.deepEqual(codes(laneState({ sources: [1, 1, 1, 1] }, { gcp: { remotePools: [] } })), {})
  })

  it('per direction, the first code of each path: the fee rule never hides a receive failure', () => {
    // disabled fee (send) and an empty record (both): RemotePool comes before G5 on the send path
    assert.deepEqual(codes(laneState(DEFAULTS, { gcp: { remotePools: [] } })), {
      RemotePoolRecordNotFound: ['inbound', 'outbound'],
    })
  })

  it('status: a failing direction is incomplete, naming its record; a pause wins', () => {
    const s = laneState(DEFAULTS)
    const f = laneFailsClosed(s)
    assert.ok(!isUnread(f))
    const out = poolGroupLaneStatus(s, 'outbound', f)
    assert.ok(out.status === 'incomplete')
    assert.deepEqual(out.missing, ['fee'])
    // review S8c m1: the program code and the fix reach the caller
    assert.equal(out.code, f.find((x) => x.directions.includes('outbound'))!.code)
    assert.match(out.reason ?? '', /;/)
    assert.deepEqual(poolGroupLaneStatus(s, 'inbound', f), { status: 'ok' })
  })
})

describe('S8c G1 (ftf_required): FTF transfers need the governed override on a revision-1 lane', () => {
  const ftf: GroupChainOpts = { ...GOOD_FEE, ftfOutbound: { capacity: 10, rate: 1 } }
  it('missing or standard override: FTF outbound fails closed; full finality passes', async () => {
    for (const override of [null, await overrideData(1)]) {
      const s = laneState(DEFAULTS, { gcp: ftf, override })
      const r = laneFailsClosedFtf(s)
      assert.ok(!isUnread(r))
      assert.match(r.outbound ?? '', /FtfRateLimitBucketMissing/)
      assert.equal(r.inbound, undefined) // the record's inbound FTF config is disabled
      assert.deepEqual(codes(s), {})
    }
  })
  it('a governed override passes; revision 0 keeps the 2g fallback; a disabled FTF config passes', async () => {
    const ok = (s: PoolGroupLaneState) => assert.deepEqual(laneFailsClosedFtf(s), {})
    ok(laneState(DEFAULTS, { gcp: ftf, override: await overrideData(2) }))
    ok(laneState({ sources: [1, 1, 1, 1] }, { gcp: ftf }))
    ok(laneState(DEFAULTS, { gcp: GOOD_FEE }))
  })
})

describe('S8c token pause in the lane pauses (order group → token → chain → lane)', () => {
  it("only the lane's own group's tail counts, scope 'token'; the group pause comes first", () => {
    const s = laneState(DEFAULTS, { gcp: GOOD_FEE, state: pausedState(GROUP, true, false) })
    assert.deepEqual(lanePauses(s), { pausedOutbound: true, pausedInbound: false })
    assert.deepEqual(lanePauseStatus(s, 'outbound'), {
      status: 'paused',
      scope: 'token',
      direction: 'outbound',
    })
    assert.equal(lanePauseStatus(s, 'inbound'), undefined)
    const other = laneState(DEFAULTS, {
      gcp: GOOD_FEE,
      state: pausedState(Keypair.generate().publicKey, true, true),
    })
    assert.deepEqual(lanePauses(other), { pausedOutbound: false, pausedInbound: false })
    const both = laneState(DEFAULTS, {
      gcp: { ...GOOD_FEE, groupPaused: true },
      state: pausedState(GROUP, true, true),
    })
    assert.equal(lanePauseStatus(both, 'outbound')?.scope, 'global')
  })
})

describe('S8c legacy rule (legacy_rule_truth_table)', () => {
  it('Linked2h by the own-pool bits; Linked2g and Unlinked2g unless long; never with a UID', () => {
    const rev1 = laneState({
      sources: [1, 1, 1, 1],
      rev1: { remotePool: 0, destOverhead: 1, ownPoolLegacy: 0b10 },
    })
    const l1 = laneRemoteLegacy(rev1, 'legacy')
    assert.equal(l1.rule, 'Linked2h')
    assert.deepEqual([l1.own(0), l1.own(1), l1.record(true)], [false, true, false])
    // Linked2h ignores the send format
    assert.equal(laneRemoteLegacy(rev1, 'long').own(1), true)
    const rev0 = laneState({ sources: [0, 1, 1, 1] })
    const l0 = laneRemoteLegacy(rev0, 'legacy')
    assert.equal(l0.rule, 'Linked2g')
    assert.deepEqual([l0.own(0), l0.record(true), l0.record(false)], [true, true, false])
    assert.deepEqual(
      [laneRemoteLegacy(rev0, 'long').own(0), laneRemoteLegacy(rev0, 'long').record(true)],
      [false, false],
    )
    const uid = laneState({ sources: [0, 1, 1, 1], uid: Buffer.alloc(32, 7) })
    assert.equal(laneRemoteLegacy(uid, 'legacy').own(0), false)
  })
})

describe('S8c writer guards (parity-guards.ts)', () => {
  const groupWith = (parity: Record<string, unknown>) => ({
    parity: {
      rateLimitDecimals: 9,
      rateLimitDecimalsSet: true,
      parityCutover: false,
      bindingSessionCounter: 3,
      bindingActive: false,
      bindingTargetPolicy: 0,
      bindingTargetIsPolicy: false,
      bindingDecimals: 0,
      bindingForce: false,
      bindingFinishStarted: false,
      bindingAcceptProved: false,
      bindingFinished: 0,
      bindingStrandedTotal: 0,
      reserved: [],
      ...parity,
    },
  })
  const refused = (code: RegExp) => (e: unknown) =>
    e instanceof CCTParamsInvalidError && code.test(e.message)

  it('an open binding session freezes link/init/join/materialize (RateLimitBindingInProgress)', () => {
    requireNoBindingSession('op', groupWith({}))
    assert.throws(
      () => requireNoBindingSession('op', groupWith({ bindingActive: true, bindingDecimals: 6 })),
      refused(/RateLimitBindingInProgress/),
    )
  })

  it('G2 writer check: unbound and different are refused with their codes', () => {
    requireRateLimitDecimals('op', 'p', 9, 'mint', 9, 'record')
    assert.throws(
      () => requireRateLimitDecimals('op', 'p', null, 'mint', 9, 'record'),
      refused(/RateLimitDecimalsUnbound/),
    )
    assert.throws(
      () => requireRateLimitDecimals('op', 'p', 6, 'mint', 9, 'record'),
      refused(/InvalidRateLimitPolicyDecimals/),
    )
  })

  it('target_refs: type bits, the trust bit only at revision 1 with RemotePool inline', () => {
    const P = Keypair.generate().publicKey.toBase58()
    const ext = {
      extRevision: 1,
      typeSource: {
        connection: { kind: 'default' as const },
        fee: { kind: 'inline' as const },
        rateLimit: { kind: 'policy' as const, slot: 0 as const },
        security: { kind: 'inline' as const },
        remotePool: { kind: 'inline' as const },
        destOverhead: { kind: 'default' as const },
      },
      trustedPoolsSource: { kind: 'policy' as const, slot: 0 as const },
      policySlots: [P, null, null, null],
    }
    assert.equal(targetRefs(ext, null), 0b10_0001) // Connection, DestOverhead
    assert.equal(targetRefs(ext, P), (1 << 2) | TRUST_REF) // RateLimit + trust
    assert.equal(targetRefs({ ...ext, extRevision: 0 }, P), 1 << 2)
    requireTargetRefsUnchanged('op', 'p', undefined, ext, { ...ext, policySlots: [] }, 'lane')
    requireTargetRefsUnchanged('op', 'p', null, ext, ext, 'lane')
    assert.throws(
      () =>
        requireTargetRefsUnchanged('op', 'p', P, ext, { ...ext, trustedPoolsSource: null }, 'lane'),
      refused(/RateLimitBindingInProgress/),
    )
  })

  it('confirmLegacyPoolData must list exactly the widened lanes (superset and subset refused)', () => {
    requireLegacyConfirmed('op', [], [])
    requireLegacyConfirmed('op', ['a:1', 'b:1'], ['b:1', 'a:1'])
    for (const given of [[], ['a:1'], ['a:1', 'b:1', 'c:1']])
      assert.throws(
        () => requireLegacyConfirmed('op', ['a:1', 'b:1'], given),
        refused(/confirmLegacyPoolData/),
      )
    assert.throws(() => requireLegacyConfirmed('op', [], ['a:1']), refused(/must be empty/))
  })
})

describe('S8c token pause planning (TokenPauseCall::set)', () => {
  const group: GroupRoleFacts = {
    owner: Keypair.generate().publicKey,
    roles: roleTable(Object.fromEntries(POOL_GROUP_ROLES.map((r) => [r, []]))),
    version: 3,
  }
  const owner = group.owner
  const tokenOwner = Keypair.generate().publicKey
  const fact = (over: Partial<MintFacts> = {}): MintFacts => ({
    mint: MINT,
    state: STATE,
    owner: tokenOwner,
    held: null,
    proof: Keypair.generate().publicKey,
    lanes: [],
    ...over,
  })
  const plan = (facts: MintFacts[], o?: boolean, i?: boolean, co?: PublicKey) =>
    planTokenPause(
      'setPoolGroupTokenPause',
      group,
      GROUP,
      owner,
      facts,
      tokenPauseWrites(o, i),
      co ? [co] : [],
      '2h',
    )

  it('writes: Both when equal, one per direction otherwise; apply mirrors PauseDirection::apply', () => {
    assert.deepEqual(tokenPauseWrites(true, true), [{ direction: 'both', paused: true }])
    assert.deepEqual(tokenPauseWrites(true, false), [
      { direction: 'outbound', paused: true },
      { direction: 'inbound', paused: false },
    ])
    assert.deepEqual(tokenPauseWrites(undefined, false), [{ direction: 'inbound', paused: false }])
    assert.deepEqual(applyTokenPause([false, true], { direction: 'outbound', paused: true }), [
      true,
      true,
    ])
  })

  it('member or lane proof; none without the token owner; another group pausing needs the owner', () => {
    const p = plan([fact()], true)
    assert.equal(p.entries[0]!.length, 1)
    assert.equal(p.entries[0]![0]!.cosigner, undefined)
    assert.throws(
      () => plan([fact({ proof: null })], true),
      (e: unknown) =>
        e instanceof CCTParamsInvalidError && /TokenPauseNoRelationship/.test(e.message),
    )
    const co = plan([fact({ proof: null })], true, undefined, tokenOwner)
    assert.ok(co.entries[0]![0]!.cosigner?.equals(tokenOwner))
    assert.ok(co.entries[0]![0]!.proof.equals(GROUP)) // any account stands in when the owner signs
    const held: MintFacts['held'] = {
      group: Keypair.generate().publicKey.toBase58(),
      flags: [true, false],
    }
    assert.throws(
      () => plan([fact({ held })], true),
      (e: unknown) =>
        e instanceof CCTParamsInvalidError && /TokenPauseHeldByOtherGroup/.test(e.message),
    )
    assert.equal(plan([fact({ held })], true, undefined, tokenOwner).entries[0]!.length, 1)
  })

  it('token pause across owners: each mint co-signed by its own owner (S8c leftover)', () => {
    const other = Keypair.generate().publicKey
    const second = Keypair.generate().publicKey
    const p = planTokenPause(
      'setPoolGroupTokenPause',
      group,
      GROUP,
      owner,
      [fact({ proof: null }), fact({ mint: second, proof: null, owner: other })],
      tokenPauseWrites(true, undefined),
      [tokenOwner, other],
      '2h',
    )
    assert.deepEqual(
      p.entries[0]!.map((e) => e.cosigner?.toBase58()),
      [tokenOwner.toBase58(), other.toBase58()],
    )
    // an owner not listed still refuses its mint
    assert.throws(
      () =>
        planTokenPause(
          'setPoolGroupTokenPause',
          group,
          GROUP,
          owner,
          [fact({ mint: second, proof: null, owner: other })],
          tokenPauseWrites(true, undefined),
          [tokenOwner],
          '2h',
        ),
      (e: unknown) =>
        e instanceof CCTParamsInvalidError && /TokenPauseNoRelationship/.test(e.message),
    )
  })

  it('unchanged and clear-of-nothing mints build nothing; a clear marks the write make-live', () => {
    const ours: MintFacts['held'] = { group: GROUP.toBase58(), flags: [true, false] }
    assert.equal(plan([fact({ held: ours })], true).changed.length, 0)
    assert.equal(plan([fact()], false).changed.length, 0)
    const lift = plan([fact({ held: ours })], false)
    assert.equal(lift.changed.length, 1)
    assert.equal(lift.cleared, true)
  })
})

describe('S8c review S8b fixes (pure)', () => {
  it('M1: the fee-coverage records are those of RemotePool, DestOverhead and the trust slot', () => {
    // RemotePool from slot 0 (a policy carrying CONNECTION, so RemotePool), CONNECTION from the
    // group: the record passed is slot 0's (the S8b code passed CONNECTION's: none here)
    const s = laneState(
      { sources: [1, 0, 1, 1], slots: [POLICY], rev1: { remotePool: 2, destOverhead: 1 } },
      { gcp: GOOD_FEE, extra: [[RECORD, policyChainData(0b1, 1)]] },
    )
    assert.deepEqual(
      feeCoverageRecords(s).map((k) => k.toBase58()),
      [RECORD.toBase58()],
    )
    const inline = laneState(DEFAULTS, { gcp: GOOD_FEE })
    assert.deepEqual(feeCoverageRecords(inline), [])
  })

  it('M3: a long record carrying FEE needs an enabled fee covering 192 bytes (224 with a UID member)', () => {
    const sections = laneState(DEFAULTS, { gcp: GOOD_FEE }).groupChain!.record.policy
    const long: IdlPolicySection = {
      remotePool: { 0: { remotePools: [], poolDataFormat: { long: {} } } },
    }
    const after = mergedPoolDataFee(sections, long)
    requirePoolDataFee('op', after, undefined, true)
    assert.throws(
      () =>
        requirePoolDataFee('op', after, { feeInlineLong: 0, feeUid: 1, connectionUid: 0 }, true),
      (e: unknown) => e instanceof CCTParamsInvalidError && /224/.test(e.message),
    )
    const disabled = mergedPoolDataFee(laneState(DEFAULTS).groupChain!.record.policy, long)
    assert.throws(
      () => requirePoolDataFee('op', disabled, undefined, true),
      (e: unknown) =>
        e instanceof CCTParamsInvalidError && /LongPoolDataNeedsDestBytesOverhead/.test(e.message),
    )
    // without FEE the record's own fee is never read (review 2d N1)
    requirePoolDataFee('op', disabled, undefined, false)
    // a UID member taking RemotePool from it keeps it long
    const legacy: IdlPolicySection = {
      remotePool: { 0: { remotePools: [], poolDataFormat: { legacy32: {} } } },
    }
    assert.throws(
      () =>
        requirePoolDataFee(
          'op',
          mergedPoolDataFee(sections, legacy),
          { feeInlineLong: 0, feeUid: 0, connectionUid: 1 },
          true,
        ),
      (e: unknown) =>
        e instanceof CCTParamsInvalidError && /UidRequiresLongPoolData/.test(e.message),
    )
  })

  it('M3: enable-chain refuses a long chain whose fee cannot cover long data, before any step', () => {
    const OFF = { enabled: false, capacity: 0n, rate: 0n }
    const params = (
      fee: Partial<
        GenerateEnableMultiTokenPoolChainParams['remoteChain']['tokenTransferFeeConfig']
      >,
    ): GenerateEnableMultiTokenPoolChainParams => ({
      poolProgramAddress: PROGRAM.toBase58(),
      poolGroupAddress: GROUP.toBase58(),
      remoteChain: {
        remoteChainSelector: SEPOLIA,
        remotePools: [
          { address: '0x2222222222222222222222222222222222222222', allowLegacyPoolData: false },
        ],
        rateLimits: {
          outbound: OFF,
          inbound: OFF,
          fastFinalityOutbound: OFF,
          fastFinalityInbound: OFF,
        },
        tokenTransferFeeConfig: {
          destGasOverhead: 90_000,
          destBytesOverhead: 192,
          finalityFeeUSDCents: 1,
          fastFinalityFeeUSDCents: 1,
          finalityTransferFeeBps: 0,
          fastFinalityTransferFeeBps: 0,
          isEnabled: true,
          ...fee,
        },
      },
      tokenAddresses: [MINT.toBase58()],
      payer: Keypair.generate().publicKey.toBase58(),
    })
    parseEnablement(params({}))
    for (const fee of [{ isEnabled: false }, { destBytesOverhead: 64 }])
      assert.throws(
        () => parseEnablement(params(fee)),
        (e: unknown) =>
          e instanceof CCTParamsInvalidError &&
          e.context.param === 'remoteChain.tokenTransferFeeConfig',
      )
  })

  it('m1: G7 on an inline fee (the all-zero default passes; parts checked as they go live)', () => {
    const zero = {
      destGasOverhead: 0,
      destBytesOverhead: 0,
      finalityFee: 0,
      fastFinalityFee: 0,
      finalityBpsFee: 0,
      fastFinalityBpsFee: 0,
      isEnabled: false,
    }
    requireInlineFeeConfig('op', 'p', zero)
    const bad = { ...zero, isEnabled: true, finalityBpsFee: 10_000, destBytesOverhead: 64 }
    assert.throws(
      () => requireInlineFeeConfig('op', 'p', bad),
      (e: unknown) =>
        e instanceof CCTParamsInvalidError && /InvalidTokenTransferFeeBps/.test(e.message),
    )
    assert.throws(
      () => requireInlineFeeConfig('op', 'p', bad, { fee: false, overhead: true }),
      (e: unknown) =>
        e instanceof CCTParamsInvalidError &&
        /InvalidTokenTransferFeeDestGasOverhead/.test(e.message),
    )
    requireInlineFeeConfig('op', 'p', bad, { fee: false, overhead: false })
  })
})

// ─── review S8c (M1, m1, m2, m3, m7) ─────────────────────────────────────────────────────────

const SYSVAR_PROGRAM_ID = new PublicKey('Sysvar1111111111111111111111111111111111111')

/** A fake connection serving a linked lane's accounts (and the clock), for the core resolver. */
function laneConnection(tail: Tail, opts: Parameters<typeof laneState>[1] = {}) {
  const v2 = chainConfigV2Data({ group: GROUP, ...tail })
  opts.v2?.(v2)
  const accounts = new Map<string, Buffer | null>([
    [CC_ADDR.toBase58(), chainConfigData(LANE_LINKED_MARKER)],
    [V2_ADDR.toBase58(), v2],
    [GCP.toBase58(), groupChainData(opts.gcp)],
    [STATE.toBase58(), opts.state === null ? null : (opts.state ?? stateData())],
    [
      deriveTokenPoolChainConfigOverridePda(PROGRAM, SEPOLIA, MINT).toBase58(),
      opts.override ?? null,
    ],
    [SYSVAR_CLOCK_PUBKEY.toBase58(), clockData()],
  ])
  return {
    getMultipleAccountsInfo: (keys: PublicKey[]) =>
      Promise.resolve(
        keys.map((k) => {
          const d = accounts.get(k.toBase58())
          return d ? info(d, k.equals(SYSVAR_CLOCK_PUBKEY) ? SYSVAR_PROGRAM_ID : PROGRAM) : null
        }),
      ),
  } as unknown as Connection
}

describe('review S8c M1: the core resolver view (poolGroupLaneConfig, poolGroupRemoteBuckets)', () => {
  const ftf: GroupChainOpts = { ...GOOD_FEE, ftfOutbound: { capacity: 10, rate: 1 } }
  it('poolGroupLaneConfig: FTF failing keeps the record finality (m2) and failsClosed is set on a failing send', async () => {
    const healthy = await poolGroupLaneConfig(
      laneConnection(DEFAULTS, { gcp: ftf }),
      PROGRAM,
      MINT,
      SEPOLIA,
      chainConfigData(LANE_LINKED_MARKER),
    )
    assert.ok(healthy)
    // review S8c m2: no full-finality-only rewrite; core refuses an FTF send with the reason
    assert.notDeepEqual(healthy.allowedFinalityConfig, undefined)
    assert.equal(healthy.failsClosed, undefined)
    const failing = await poolGroupLaneConfig(
      laneConnection(DEFAULTS),
      PROGRAM,
      MINT,
      SEPOLIA,
      chainConfigData(LANE_LINKED_MARKER),
    )
    assert.equal(failing?.failsClosed?.code, 'LaneFeeNotFound')
  })
  it('poolGroupRemoteBuckets: the fail-closed reasons, the FTF reasons, and the code on the status', async () => {
    const r = await poolGroupRemoteBuckets(laneConnection(DEFAULTS, { gcp: ftf }), PROGRAM, MINT, [
      { selector: SEPOLIA, chainConfig: chainConfigData(LANE_LINKED_MARKER), override: null },
    ])
    const view = r.get(SEPOLIA)
    assert.ok(view)
    assert.match(view.ftfFailsClosed?.outbound ?? '', /FtfRateLimitBucketMissing/)
    assert.equal(view.ftfFailsClosed?.inbound, undefined)
    assert.equal(view.outboundFailsClosed, undefined)
    assert.deepEqual(view.outboundStatus, { status: 'ok' })
    const failing = (
      await poolGroupRemoteBuckets(laneConnection(DEFAULTS), PROGRAM, MINT, [
        { selector: SEPOLIA, chainConfig: chainConfigData(LANE_LINKED_MARKER), override: null },
      ])
    ).get(SEPOLIA)
    assert.ok(failing)
    assert.equal(failing.outboundFailsClosed?.code, 'LaneFeeNotFound')
    const status = failing.outboundStatus
    assert.ok(status.status === 'incomplete')
    assert.equal(status.code, 'LaneFeeNotFound')
    assert.match(status.reason ?? '', /LaneFeeNotFound|fee/)
  })
  it('m3: an unreadable fail-closed rule never hides the pause', async () => {
    // a bound record and no State: the decimals rule cannot be read; the lane pause still shows
    const r = await poolGroupRemoteBuckets(
      laneConnection({ ...DEFAULTS, pausedOutbound: true }, { gcp: GOOD_FEE, state: null }),
      PROGRAM,
      MINT,
      [{ selector: SEPOLIA, chainConfig: chainConfigData(LANE_LINKED_MARKER), override: null }],
    )
    const view = r.get(SEPOLIA)
    assert.ok(view, 'the lane is still reported')
    assert.equal(view.outboundStatus.status, 'paused')
    assert.equal(view.outboundFailsClosed, undefined)
  })
})

describe('review S8c m7: more lane-rule vectors', () => {
  it('InvalidTokenTransferFeeBps: a 100% BPS record fee fails sends', () => {
    assert.deepEqual(
      codes(laneState(DEFAULTS, { gcp: { longFee: true, feeBps: 10_000, maxBpsFee: 10_000 } })),
      { InvalidTokenTransferFeeBps: ['outbound'] },
    )
  })
  it('InvalidTokenTransferFeeDestBytesOverhead: an inline overhead with gas and fewer than 32 bytes', () => {
    const tail: Tail = { sources: [1, 1, 1, 1], rev1: { remotePool: 1, destOverhead: 0 } }
    const s = laneState(tail, {
      gcp: GOOD_FEE,
      v2: (d) => {
        d.writeUInt32LE(50_000, 54)
        d.writeUInt32LE(16, 58)
      },
    })
    assert.deepEqual(codes(s), { InvalidTokenTransferFeeDestBytesOverhead: ['outbound'] })
  })
  it('send and receive orders differ: a bound mismatch and an empty record give each path its first code', () => {
    const s = laneState(DEFAULTS, {
      gcp: { ...GOOD_FEE, rateLimitDecimals: 6, remotePools: [] },
    })
    const f = laneFailsClosed(s)
    assert.ok(!isUnread(f))
    const first = (d: 'outbound' | 'inbound') => f.find((x) => x.directions.includes(d))?.code
    // the send path checks the decimals before RemotePool (resolve_lane_policy_with); the
    // receive path resolves the remote pool first (mint_v2)
    assert.equal(first('outbound'), 'InvalidRateLimitPolicyDecimals')
    assert.ok(
      ['RemotePoolRecordNotFound', 'InvalidRateLimitPolicyDecimals'].includes(first('inbound')!),
    )
  })
  it('G1 inbound: an enabled record FTF inbound limit without the governed override fails FTF receives', async () => {
    const s = laneState(DEFAULTS, {
      gcp: { ...GOOD_FEE, ftfInbound: { capacity: 10, rate: 1 } },
    })
    const r = laneFailsClosedFtf(s)
    assert.ok(!isUnread(r))
    assert.match(r.inbound ?? '', /FtfRateLimitBucketMissing/)
    assert.equal(r.outbound, undefined)
    const governed = laneState(DEFAULTS, {
      gcp: { ...GOOD_FEE, ftfInbound: { capacity: 10, rate: 1 } },
      override: await overrideData(2),
    })
    assert.deepEqual(laneFailsClosedFtf(governed), {})
  })
  it('mintFacts proof selection: member here, member elsewhere, lane elsewhere, no lane', () => {
    const OTHER = Keypair.generate().publicKey
    const ref = { program: PROGRAM, group: GROUP }
    const u32 = (n: number) => {
      const b = Buffer.alloc(4)
      b.writeUInt32LE(n)
      return b
    }
    const member = (group: PublicKey) =>
      info(
        Buffer.concat([
          POOL_GROUP_MEMBER_DISCRIMINATOR,
          Buffer.from([1, 255]),
          group.toBuffer(),
          MINT.toBuffer(),
          u32(0),
          u32(0),
          PublicKey.default.toBuffer(),
          u32(0),
          u32(0),
        ]),
      )
    const laneOf = (group: PublicKey) => info(chainConfigV2Data({ group, sources: [1, 1, 1, 1] }))
    const facts = (memberInfo: AccountInfo<Buffer> | null, laneInfo: AccountInfo<Buffer> | null) =>
      tokenPauseMintFacts(
        'setPoolGroupTokenPause',
        ref,
        MINT,
        STATE,
        [info(stateData()), memberInfo, laneInfo],
        [SEPOLIA],
        0,
      )
    const memberPda = poolGroupPdas.groupMember(PROGRAM, MINT)
    // a member of this group: the member PDA
    assert.ok(facts(member(GROUP), null).proof?.equals(memberPda))
    // a member of another group, with a lane linked here: the lane
    assert.ok(facts(member(OTHER), laneOf(GROUP)).proof?.equals(V2_ADDR))
    // a lane of another group only: no proof (the owner must co-sign), and not this group's lane
    const elsewhere = facts(member(OTHER), laneOf(OTHER))
    assert.equal(elsewhere.proof, null)
    assert.deepEqual(elsewhere.lanes, [])
    // no member, no lane: no proof
    assert.equal(facts(null, null).proof, null)
  })
})
