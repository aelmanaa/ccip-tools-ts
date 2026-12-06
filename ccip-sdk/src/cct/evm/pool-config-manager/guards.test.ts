/**
 * The post-state rules, one case per rule (passing and failing), on states built through the
 * projection; and the affected-lane enumeration.
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { ZeroAddress, getAddress } from 'ethers'

import type { CCTParamsInvalidError } from '../../errors.ts'
import { loosensRateLimits } from '../../multi-token-pool-guard-core.ts'
import {
  type MultiTokenPoolRateLimits,
  effectiveRateLimit,
  isLaneStopped,
  isStop,
} from '../../multi-token-pool.ts'
import type { RateLimitConfig } from '../../rate-limit.ts'
import { type HooksAllowlist, allowlistDifferences } from '../multi-token-pool-hooks/allowlist.ts'
import { policyStoresOf } from '../multi-token-pool/contracts.ts'
import { type RouterRampVersions, isV2Ramp } from '../multi-token-pool/router-ramps.ts'
import { attestedRemoteFacts } from './guard-facts.ts'
import { bucketTokensOf, judgedLanesOf, laneJudgingOf } from './guard-run.ts'
import {
  type MultiTokenPoolGuardFacts,
  type MultiTokenPoolGuardOptions,
  type MultiTokenPoolRemoteLaneFacts,
  evaluateMultiTokenPoolGuards,
  guardLaneKey,
  guardPoolKey,
  multiTokenPoolAffectedLanes,
  multiTokenPoolChainLanes,
  multiTokenPoolDroppedPools,
  multiTokenPoolLaneTransitions,
  multiTokenPoolMakesLive,
  multiTokenPoolPcmCheckedLanes,
  multiTokenPoolPcmLaneCheck,
  multiTokenPoolRampFindings,
  multiTokenPoolRefillFindings,
  poolServesKey,
  requiredMultiTokenPoolGuardFacts,
  validateMultiTokenPoolGuardOptions,
} from './guards.ts'
import { C1, REMOTE_A, RPOOL, empty, inlineLane, on } from './projection.test.helpers.ts'
import {
  type MultiTokenPoolRecordChange,
  type MultiTokenPoolRecordState,
  applyMultiTokenPoolRecordChanges,
  resolveMultiTokenPoolLanes,
} from './projection.ts'

const addr = (n: number) => getAddress('0x' + n.toString(16).padStart(40, '0'))
const T1 = addr(0xa1)
const T2 = addr(0xa2)
const POOL = addr(0x11)
const OTHER_POOL = addr(0x12)
const HOOK = addr(0xcc)
const CCV = addr(0xdd)
const REMOTE_B = addr(0xe2)

const knownRemote = (
  o: Partial<{ readsLongData: boolean; registryPool: string | null; mapsBack: boolean }> = {},
): MultiTokenPoolRemoteLaneFacts => ({
  status: 'known',
  readsLongData: o.readsLongData ?? true,
  registryPool: o.registryPool === undefined ? RPOOL : o.registryPool,
  mapsBack: o.mapsBack ?? true,
})

/** Facts that pass every rule, for lanes T1/T2 on C1. */
function goodFacts(over: Partial<MultiTokenPoolGuardFacts> = {}): MultiTokenPoolGuardFacts {
  return {
    remoteLanes: new Map([
      [guardLaneKey({ tokenAddress: T1, remoteChainSelector: C1 }), knownRemote()],
      [guardLaneKey({ tokenAddress: T2, remoteChainSelector: C1 }), knownRemote()],
    ]),
    remotePools: new Map(),
    hookCallers: new Map([[HOOK, [POOL, OTHER_POOL]]]),
    servingPools: [POOL],
    additionalPoolDataBytes: new Map(),
    ...over,
  }
}

/** Applies `changes` to `base`, enumerates the affected lanes and evaluates. */
function judge(
  changes: MultiTokenPoolRecordChange[],
  o: {
    base?: MultiTokenPoolRecordState
    facts?: MultiTokenPoolGuardFacts
    options?: MultiTokenPoolGuardOptions
  } = {},
) {
  const before = o.base ?? empty()
  const after = applyMultiTokenPoolRecordChanges(before, changes)
  const lanes = multiTokenPoolAffectedLanes(before, after)
  const result = evaluateMultiTokenPoolGuards({
    after,
    lanes,
    chainLanes: multiTokenPoolChainLanes(after, [C1]),
    facts: o.facts ?? goodFacts(),
    options: o.options,
  })
  return {
    ...result,
    lanes,
    after,
    errors: result.findings.filter((f) => f.severity === 'error').map((f) => f.check),
  }
}

describe('MTTP post-state rules (cct/evm pool-config-manager)', () => {
  it('passes a fully configured long-data lane', () => {
    const r = judge(inlineLane(T1))
    assert.equal(r.lanes.length, 1)
    assert.deepEqual(r.findings, [])
    assert.deepEqual(r.factFailures, [])
  })

  it('enumerates only lanes whose projection changes (a masked policy record changes none)', () => {
    const base = applyMultiTokenPoolRecordChanges(empty(), [
      ...inlineLane(T1),
      { kind: 'assignPolicy', type: 'fee', tokenAddress: T1, policyName: 'p' },
    ])
    const r = judge(
      [
        {
          kind: 'setPolicyRecord',
          type: 'fee',
          record: {
            policyName: 'p',
            remoteChainSelector: 0n,
            feeConfig: {
              finalityFeeUSDCents: 9,
              fastFinalityFeeUSDCents: 9,
              finalityTransferFeeBps: 9,
              fastFinalityTransferFeeBps: 9,
            },
          },
        },
      ],
      { base },
    )
    assert.deepEqual(r.lanes, [])
  })

  it('refuses an open lane with a missing record (F11)', () => {
    assert.deepEqual(judge(inlineLane(T1, { skip: ['security'] })).errors, ['RECORD_MISSING'])
  })

  it('refuses closing a lane unless confirmed (F11)', () => {
    const base = applyMultiTokenPoolRecordChanges(empty(), inlineLane(T1))
    const close: MultiTokenPoolRecordChange[] = [
      { kind: 'removeInline', type: 'connection', tokenAddress: T1, remoteChainSelector: C1 },
    ]
    assert.deepEqual(judge(close, { base }).errors, ['LANE_CLOSED'])
    const ok = judge(close, {
      base,
      options: { confirmClosing: [{ tokenAddress: T1, remoteChainSelector: C1 }] },
    })
    assert.deepEqual(ok.errors, [])
    assert.deepEqual(
      ok.findings.map((f) => [f.check, f.severity]),
      [['LANE_CLOSED', 'warning']],
    )
  })

  it('refuses a destBytesOverhead below the pool data the lane sends (F12)', () => {
    assert.deepEqual(judge(inlineLane(T1, { bytes: 191 })).errors, ['DEST_BYTES_OVERHEAD_TOO_LOW'])
    assert.deepEqual(judge(inlineLane(T1, { bytes: 192 })).errors, [])
    // a provider's additional data lengthens long pool data, padded to 32 bytes
    const facts = goodFacts({
      additionalPoolDataBytes: new Map([
        [guardLaneKey({ tokenAddress: T1, remoteChainSelector: C1 }), 32],
      ]),
    })
    assert.deepEqual(judge(inlineLane(T1, { bytes: 192 }), { facts }).errors, [
      'DEST_BYTES_OVERHEAD_TOO_LOW',
    ])
    assert.deepEqual(judge(inlineLane(T1, { bytes: 224 }), { facts }).errors, [])
    // legacy data is one word
    const legacy = { format: 'legacy' as const, bytes: 32 }
    assert.deepEqual(judge(inlineLane(T1, legacy)).errors, [])
  })

  it('applies the destination gas floor to EVM destinations only (A27): toward Solana it is not EVM gas', () => {
    const SOLANA_DEVNET = 16423721717087811551n
    const gasFindings = (r: ReturnType<typeof judge>) =>
      r.findings.filter((f) => f.check === 'DEST_GAS_OVERHEAD_TOO_LOW')
    // a Solana destination: no error below 200,000, no unread-hook warning below 300,000
    for (const gas of [5_000, 250_000])
      assert.deepEqual(gasFindings(judge(inlineLane(T1, { gas, chain: SOLANA_DEVNET }))), [])
    // the same values toward an EVM destination keep A27
    assert.deepEqual(judge(inlineLane(T1, { gas: 5_000 })).errors, ['DEST_GAS_OVERHEAD_TOO_LOW'])
    assert.equal(gasFindings(judge(inlineLane(T1, { gas: 250_000 })))[0]?.severity, 'warning')
  })

  it('D1/D8: a CCV or hook change on a live lane is refused unless paused, stopped or confirmed; a shared engine is warned', () => {
    const lane = { tokenAddress: T1, remoteChainSelector: C1 }
    const X = getAddress('0x' + '7c'.repeat(20))
    const H2 = getAddress('0x' + 'ce'.repeat(20))
    const engine = getAddress('0x' + 'ee'.repeat(20))
    const base = applyMultiTokenPoolRecordChanges(empty(), inlineLane(T1, { hook: HOOK }))
    const security = (ccvs: string[], hook: string | null): MultiTokenPoolRecordChange =>
      inlineLane(T1, { ccvs, hook }).find((c) => c.kind === 'setInline' && c.type === 'security')!
    const callers = new Map([
      [HOOK, [POOL, OTHER_POOL]],
      [H2, [POOL, OTHER_POOL]],
    ])
    const run = (
      changes: MultiTokenPoolRecordChange[],
      o: { confirmed?: boolean; facts?: object } = {},
    ) =>
      judge(changes, {
        base,
        facts: goodFacts({ hookCallers: callers, ...o.facts }),
        ...(o.confirmed && { options: { confirmSecurityChanges: [lane] } }),
      })
    // the CCVs change on a live lane: refused; confirmed: a warning
    const ccvs = security([ZeroAddress, X], HOOK)
    assert.ok(run([ccvs]).errors.includes('SECURITY_CHANGED'))
    const confirmed = run([ccvs], { confirmed: true })
    assert.ok(!confirmed.errors.includes('SECURITY_CHANGED'))
    assert.ok(
      confirmed.findings.some((f) => f.check === 'SECURITY_CHANGED' && f.severity === 'warning'),
    )
    // the hook changes: refused; both hooks on one engine: also warned (policies keyed by hook)
    const swapped = run([security([ZeroAddress], H2)], {
      facts: {
        hookEngines: new Map([
          [getAddress(HOOK), engine],
          [H2, engine],
        ]),
      },
    })
    assert.ok(swapped.errors.includes('HOOK_CHANGED'))
    assert.ok(
      swapped.findings.some(
        (f) =>
          f.check === 'HOOK_CHANGED' &&
          f.severity === 'warning' &&
          /share policy engine/.test(f.reason),
      ),
    )
    // D8: two hooks without a policy engine share nothing (M5)
    const noEngine = run([security([ZeroAddress], H2)], {
      facts: {
        hookEngines: new Map([
          [getAddress(HOOK), ZeroAddress],
          [H2, ZeroAddress],
        ]),
      },
    })
    assert.ok(!noEngine.findings.some((f) => /share policy engine/.test(f.reason)))
  })

  it('A32: an inbound change is judged on a connected lane, paused or not; waived by the remote stop with the drain confirmed', () => {
    const lane = { tokenAddress: T1, remoteChainSelector: C1 }
    const key = guardLaneKey(lane)
    const X = getAddress('0x' + '7c'.repeat(20))
    const H2 = getAddress('0x' + 'ce'.repeat(20))
    const base = applyMultiTokenPoolRecordChanges(empty(), inlineLane(T1, { hook: HOOK }))
    const sec = (outboundCCVs: string[], inboundCCVs: string[], hook: string | null) =>
      ({
        kind: 'setInline',
        type: 'security',
        record: { ...lane, securityConfig: { outboundCCVs, inboundCCVs, hook } },
      }) as MultiTokenPoolRecordChange
    const pause = (outbound: boolean, inbound: boolean): MultiTokenPoolRecordChange => ({
      kind: 'setTokenPause',
      tokenAddress: T1,
      outbound,
      inbound,
    })
    const callers = new Map([
      [HOOK, [POOL, OTHER_POOL]],
      [H2, [POOL, OTHER_POOL]],
    ])
    const run = (
      changes: MultiTokenPoolRecordChange[],
      o: { stopped?: boolean; drained?: boolean } = {},
    ) =>
      judge(changes, {
        base,
        facts: goodFacts({
          hookCallers: callers,
          ...(o.stopped !== undefined && {
            transitionInboundStopped: new Map([[key, o.stopped]]),
          }),
        }),
        ...(o.drained && { options: { confirmInboundDrained: [lane] } }),
      })
    const security = (r: ReturnType<typeof run>, check = 'SECURITY_CHANGED') =>
      r.findings.filter((f) => f.check === check && f.severity === 'error')
    // inbound only (M3): refused, and paused both ways it still is (pending messages wait)
    const inbound = sec([ZeroAddress], [ZeroAddress, X], HOOK)
    assert.match(security(run([inbound]))[0]?.reason ?? '', /inbound CCVs/)
    assert.equal(security(run([inbound, pause(true, true)])).length, 1)
    // the remote stopped and the drain confirmed: waived; either alone is not
    assert.equal(security(run([inbound], { stopped: true, drained: true })).length, 0)
    assert.equal(security(run([inbound], { stopped: false, drained: true })).length, 1)
    assert.equal(security(run([inbound], { stopped: true })).length, 1)
    // outbound only: a local outbound pause still waives it
    const outbound = sec([ZeroAddress, X], [ZeroAddress], HOOK)
    assert.equal(security(run([outbound])).length, 1)
    assert.equal(security(run([outbound, pause(true, false)])).length, 0)
    // the hook on a lane paused outbound, live inbound (M4): still refused, for inbound
    const hook = run([sec([ZeroAddress], [ZeroAddress], H2), pause(true, false)])
    assert.match(security(hook, 'HOOK_CHANGED')[0]?.reason ?? '', /\(inbound\)/)
    // the same effective lists: [] and [address(0)] both resolve the defaults, no change
    assert.equal(security(run([sec([], [], HOOK)])).length, 0)
  })

  it('D2 (A32): a remote token set where the connected lane had none is no change', () => {
    const base = applyMultiTokenPoolRecordChanges(empty(), inlineLane(T1))
    const after = applyMultiTokenPoolRecordChanges(base, [
      inlineLane(T1, { remoteToken: REMOTE_B }).find(
        (c) => c.kind === 'setInline' && c.type === 'connection',
      )!,
    ])
    const [l] = multiTokenPoolAffectedLanes(base, after)
    type Lane = NonNullable<typeof l>['before']
    // a connection policy without a provider answer yet: connected, no remote token
    const unset: Lane = {
      ...l!.before,
      connection: { ...l!.before.connection, remoteToken: null },
    }
    const check = (before: Lane) =>
      evaluateMultiTokenPoolGuards({
        after,
        lanes: [{ before, after: l!.after }],
        chainLanes: multiTokenPoolChainLanes(after, [C1]),
        facts: goodFacts(),
      }).findings.filter((f) => f.check === 'REMOTE_TOKEN_CHANGED')
    assert.deepEqual(check(unset), [])
    assert.equal(check(l!.before).length, 1)
  })

  it('D2: a connected lane whose remote token changes is refused unless confirmed, paused or not', () => {
    const lane = { tokenAddress: T1, remoteChainSelector: C1 }
    const base = applyMultiTokenPoolRecordChanges(empty(), inlineLane(T1))
    const moved = inlineLane(T1, { remoteToken: REMOTE_B }).find(
      (c) => c.kind === 'setInline' && c.type === 'connection',
    )!
    const paused: MultiTokenPoolRecordChange = {
      kind: 'setTokenPause',
      tokenAddress: T1,
      outbound: true,
      inbound: true,
    }
    const run = (changes: MultiTokenPoolRecordChange[], confirmed = false) =>
      judge(changes, {
        base,
        facts: goodFacts(),
        ...(confirmed && { options: { confirmSecurityChanges: [lane] } }),
      }).findings.filter((f) => f.check === 'REMOTE_TOKEN_CHANGED')
    assert.equal(run([moved])[0]?.severity, 'error')
    // a pause leaves the old remote token's pending messages failing: still refused
    assert.equal(run([moved, paused])[0]?.severity, 'error')
    assert.equal(run([moved], true)[0]?.severity, 'warning')
    // the same remote token rewritten: nothing to report
    const same = inlineLane(T1).find((c) => c.kind === 'setInline' && c.type === 'connection')!
    assert.deepEqual(run([same]), [])
  })

  it('C7: a bucket started afresh warns when it will hold more than now, on every affected lane', () => {
    const lane = guardLaneKey({ tokenAddress: T1, remoteChainSelector: C1 })
    const base = applyMultiTokenPoolRecordChanges(empty(), inlineLane(T1))
    const limits = (outbound: { capacity: bigint; rate: bigint }): MultiTokenPoolRecordChange => ({
      kind: 'setInline',
      type: 'rateLimit',
      record: {
        tokenAddress: T1,
        remoteChainSelector: C1,
        rateLimits: {
          outbound: { enabled: true, ...outbound },
          inbound: { enabled: true, capacity: 100n, rate: 1n },
          fastFinalityOutbound: { enabled: false, capacity: 0n, rate: 0n },
          fastFinalityInbound: { enabled: false, capacity: 0n, rate: 0n },
        },
      },
    })
    const refills = (change: MultiTokenPoolRecordChange, held: bigint, state = base) => {
      const after = applyMultiTokenPoolRecordChanges(state, [change])
      return multiTokenPoolRefillFindings(
        multiTokenPoolAffectedLanes(state, after),
        { before: state, after },
        new Map([[lane, { outbound: held }]]),
      )
    }
    // a lowered capacity (100 → 50) still refills to 50
    const r = refills(limits({ capacity: 50n, rate: 1n }), 10n)
    assert.equal(r.length, 1)
    assert.equal(r[0]!.severity, 'warning')
    assert.match(r[0]!.reason, /outbound bucket holds 10 now and 50 after this write/)
    // the boundary (M11): holding exactly the new capacity is no refill
    assert.deepEqual(refills(limits({ capacity: 50n, rate: 1n }), 50n), [])
    // a rate-only change refills too (M12)
    assert.equal(refills(limits({ capacity: 100n, rate: 2n }), 10n).length, 1)
    // the same config: nothing starts afresh
    assert.deepEqual(refills(limits({ capacity: 100n, rate: 1n }), 10n), [])
  })

  it('C7: an inline record removed for a policy with the same config starts the policy bucket afresh', () => {
    const lane = guardLaneKey({ tokenAddress: T1, remoteChainSelector: C1 })
    const same = { enabled: true, capacity: 100n, rate: 1n }
    const off = { enabled: false, capacity: 0n, rate: 0n }
    const rateLimits = {
      outbound: same,
      inbound: same,
      fastFinalityOutbound: off,
      fastFinalityInbound: off,
    }
    const base = applyMultiTokenPoolRecordChanges(empty(), [
      ...inlineLane(T1),
      {
        kind: 'setPolicyRecord',
        type: 'rateLimit',
        record: { policyName: 'p', remoteChainSelector: 0n, rateLimits },
      },
      { kind: 'assignPolicy', type: 'rateLimit', tokenAddress: T1, policyName: 'p' },
    ] as MultiTokenPoolRecordChange[])
    const after = applyMultiTokenPoolRecordChanges(base, [
      { kind: 'removeInline', type: 'rateLimit', tokenAddress: T1, remoteChainSelector: C1 },
    ] as MultiTokenPoolRecordChange[])
    const r = multiTokenPoolRefillFindings(
      multiTokenPoolAffectedLanes(base, after),
      { before: base, after },
      new Map([[lane, { outbound: 10n, inbound: 10n }]]),
    )
    assert.deepEqual(
      r.map((f) => f.check),
      ['RATE_LIMIT_REFILL', 'RATE_LIMIT_REFILL'],
    )
    assert.match(r[0]!.reason, /now from policy-default:p/)
  })

  it('C7 (minor 9): a fast-finality bucket switched on starts full beside the default one', () => {
    const lane = guardLaneKey({ tokenAddress: T1, remoteChainSelector: C1 })
    const base = applyMultiTokenPoolRecordChanges(empty(), inlineLane(T1))
    const ftfOn: MultiTokenPoolRecordChange = {
      kind: 'setInline',
      type: 'rateLimit',
      record: {
        tokenAddress: T1,
        remoteChainSelector: C1,
        rateLimits: {
          outbound: { enabled: true, capacity: 100n, rate: 1n },
          inbound: { enabled: true, capacity: 100n, rate: 1n },
          fastFinalityOutbound: { enabled: true, capacity: 40n, rate: 1n },
          fastFinalityInbound: { enabled: false, capacity: 0n, rate: 0n },
        },
      },
    }
    const after = applyMultiTokenPoolRecordChanges(base, [ftfOn])
    const r = multiTokenPoolRefillFindings(
      multiTokenPoolAffectedLanes(base, after),
      { before: base, after },
      new Map([[lane, { outbound: 10n }]]),
    )
    assert.equal(r.length, 1)
    assert.match(
      r[0]!.reason,
      /fastFinalityOutbound bucket is switched on: .*outbound bucket, which holds 10 now, and gets 40/,
    )
  })

  it('C7 (M13): the bucket read keeps all four buckets, the fast-finality ones included', () => {
    const t = (tokens: bigint) => ({ tokens })
    const m = bucketTokensOf([
      {
        tokenAddress: T1,
        remoteChainSelector: C1,
        outbound: t(1n),
        inbound: t(2n),
        fastFinalityOutbound: t(3n),
        fastFinalityInbound: t(4n),
      },
    ])
    assert.deepEqual(m.get(guardLaneKey({ tokenAddress: T1, remoteChainSelector: C1 })), {
      outbound: 1n,
      inbound: 2n,
      fastFinalityOutbound: 3n,
      fastFinalityInbound: 4n,
    })
  })

  it('A32: a dest-gas floor an existing lane already misses warns on writes that leave its gas alone; setting it is an error', () => {
    const key = { tokenAddress: T1, remoteChainSelector: C1 }
    const lane = guardLaneKey(key)
    const base = applyMultiTokenPoolRecordChanges(empty(), inlineLane(T1, { gas: 200_000 }))
    const remote = (o: object) =>
      new Map([
        [
          lane,
          {
            ...knownRemote(),
            remoteSendsData: '0x',
            remoteHasHook: false,
            ...o,
          } as MultiTokenPoolRemoteLaneFacts,
        ],
      ])
    const severity = (
      changes: MultiTokenPoolRecordChange[],
      o: { facts?: object; providerChanged?: Set<string>; from?: typeof base } = {},
    ) => {
      const from = o.from ?? base
      const after = applyMultiTokenPoolRecordChanges(from, changes)
      return evaluateMultiTokenPoolGuards({
        after,
        lanes: multiTokenPoolAffectedLanes(from, after),
        chainLanes: multiTokenPoolChainLanes(after, [C1]),
        facts: goodFacts(o.facts),
        ...(o.providerChanged && { providerChanged: o.providerChanged }),
      })
        .findings.filter((f) => f.check === 'DEST_GAS_OVERHEAD_TOO_LOW')
        .map((f) => f.severity)
    }
    const rateOnly: MultiTokenPoolRecordChange = {
      kind: 'setInline',
      type: 'rateLimit',
      record: {
        ...key,
        rateLimits: {
          outbound: { enabled: true, capacity: 50n, rate: 1n },
          inbound: { enabled: true, capacity: 100n, rate: 1n },
          fastFinalityOutbound: { enabled: false, capacity: 0n, rate: 0n },
          fastFinalityInbound: { enabled: false, capacity: 0n, rate: 0n },
        },
      },
    }
    const gas = (g: number) =>
      inlineLane(T1, { gas: g }).find((c) => c.kind === 'setInline' && c.type === 'destOverhead')!
    // forward: the remote token's provider refuses (M9: a refusing provider counts too)
    const forward = { remoteLanes: remote({ remoteProviderRefused: 'TokenNotFromFactory' }) }
    assert.deepEqual(severity([rateOnly], { facts: forward }), ['warning'])
    assert.deepEqual(severity([gas(210_000)], { facts: forward }), ['error'])
    assert.deepEqual(severity([gas(230_000)], { facts: forward }), [])
    // reverse: the remote lane back's gas is short for this token's provider
    const reverse = {
      remoteLanes: remote({ remoteAcceptsOutbound: true, remoteDestGasOverhead: 200_000 }),
      additionalPoolData: new Map([[lane, '0x' + 'ab'.repeat(32)]]),
      additionalPoolDataBytes: new Map([[lane, 32]]),
      localAcceptsInbound: new Map([[lane, true]]),
    }
    const lifted = gas(260_000)
    assert.deepEqual(severity([lifted], { facts: reverse }), ['warning'])
    // going live counts as setting it (A32 ruling): an unpause of a short lane is an error, both
    // ways; a write that leaves it paused, its gas alone, stays a warning
    const pause = (outbound: boolean, inbound: boolean): MultiTokenPoolRecordChange => ({
      kind: 'setTokenPause',
      tokenAddress: T1,
      outbound,
      inbound,
    })
    const paused = applyMultiTokenPoolRecordChanges(base, [pause(true, true)])
    assert.deepEqual(severity([pause(false, true)], { facts: forward, from: paused }), ['error'])
    assert.deepEqual(severity([rateOnly], { facts: forward, from: paused }), ['warning'])
    const pausedLifted = applyMultiTokenPoolRecordChanges(paused, [lifted])
    assert.deepEqual(severity([pause(true, false)], { facts: reverse, from: pausedLifted }), [
      'error',
    ])
    assert.deepEqual(severity([rateOnly], { facts: reverse, from: pausedLifted }), ['warning'])
    assert.deepEqual(
      severity([lifted], { facts: reverse, providerChanged: new Set([getAddress(T1)]) }),
      ['error'],
    )
  })

  it('C5: a pool data provider raises the floor on the side that validates, both ways', () => {
    const lane = guardLaneKey({ tokenAddress: T1, remoteChainSelector: C1 })
    const UID = '0x' + 'ab'.repeat(32)
    // forward: the remote token's provider validates in the remote release (this lane's gas)
    const forward = (gas: number) =>
      judge(inlineLane(T1, { gas }), {
        facts: goodFacts({
          remoteLanes: new Map([
            [
              lane,
              {
                ...knownRemote(),
                remoteAcceptsOutbound: true,
                remoteSendsData: '0x',
              } as MultiTokenPoolRemoteLaneFacts,
            ],
          ]),
        }),
      }).errors
    assert.ok(forward(200_000).includes('DEST_GAS_OVERHEAD_TOO_LOW'))
    assert.ok(!forward(230_000).includes('DEST_GAS_OVERHEAD_TOO_LOW'))
    // reverse: this token's provider validates in this chain's release (the remote lane back's gas)
    const reverse = (remoteGas: number) =>
      judge(inlineLane(T1, { gas: 230_000 }), {
        facts: goodFacts({
          remoteLanes: new Map([
            [
              lane,
              {
                ...knownRemote(),
                remoteSendsData: UID,
                remoteAcceptsOutbound: true,
                remoteDestGasOverhead: remoteGas,
              } as MultiTokenPoolRemoteLaneFacts,
            ],
          ]),
          additionalPoolData: new Map([[lane, UID]]),
          additionalPoolDataBytes: new Map([[lane, 32]]),
          localAcceptsInbound: new Map([[lane, true]]),
        }),
      }).findings.filter(
        (f) => f.check === 'DEST_GAS_OVERHEAD_TOO_LOW' && /lane back/.test(f.reason),
      )
    assert.equal(reverse(200_000).length, 1)
    assert.match(
      reverse(200_000)[0]!.reason,
      /pool data provider runs in this chain's release.*Setting transfer budgets/,
    )
    assert.equal(reverse(230_000).length, 0)
  })

  it('refuses gas below the minimum, raised when a hook resolves on the releasing side (G1, A26)', () => {
    const remote = (o: { remoteHasHook?: boolean; remoteDestGasOverhead?: number }) =>
      goodFacts({
        remoteLanes: new Map([
          [
            guardLaneKey({ tokenAddress: T1, remoteChainSelector: C1 }),
            { ...knownRemote(), ...o } as MultiTokenPoolRemoteLaneFacts,
          ],
        ]),
      })
    assert.deepEqual(judge(inlineLane(T1, { gas: 199_999 })).errors, ['DEST_GAS_OVERHEAD_TOO_LOW'])
    // this record's gas runs the remote release: the remote lane's hook raises it
    const remoteHook = remote({ remoteHasHook: true })
    assert.deepEqual(judge(inlineLane(T1, { gas: 250_000 }), { facts: remoteHook }).errors, [
      'DEST_GAS_OVERHEAD_TOO_LOW',
    ])
    assert.deepEqual(judge(inlineLane(T1, { gas: 300_000 }), { facts: remoteHook }).errors, [])
    // the local hook does not run in the remote release (the live finding's false positive)
    assert.deepEqual(judge(inlineLane(T1, { gas: 200_000, hook: HOOK })).errors, [])
    // the local hook runs in the local release, under the remote lane back's gas
    const lowBack = remote({ remoteDestGasOverhead: 200_000 })
    const back = judge(inlineLane(T1, { gas: 200_000, hook: HOOK }), { facts: lowBack })
    assert.deepEqual(back.errors, ['DEST_GAS_OVERHEAD_TOO_LOW'])
    assert.match(
      back.findings[0]!.reason,
      /remote lane back's destGasOverhead 200000 is below the SDK minimum 300000 .* runs in this chain's release/,
    )
    assert.deepEqual(judge(inlineLane(T1, { gas: 200_000 }), { facts: lowBack }).errors, [])
    assert.deepEqual(
      judge(inlineLane(T1, { gas: 200_000, hook: HOOK }), {
        facts: remote({ remoteDestGasOverhead: 300_000 }),
      }).errors,
      [],
    )
    assert.deepEqual(
      judge(inlineLane(T1, { gas: 150_000 }), { options: { minDestGasOverhead: 100_000 } }).errors,
      [],
    )
    // an unread remote hook is never taken as none: below the hook floor it is a warning
    const gasWarnings = (r: ReturnType<typeof judge>) =>
      r.findings.filter((f) => f.check === 'DEST_GAS_OVERHEAD_TOO_LOW' && f.severity === 'warning')
    const unread = judge(inlineLane(T1, { gas: 250_000 }))
    assert.deepEqual(unread.errors, [])
    assert.match(gasWarnings(unread)[0]?.reason ?? '', /remote lane's hook could not be read/)
    assert.deepEqual(gasWarnings(judge(inlineLane(T1, { gas: 300_000 }))), [])
    assert.deepEqual(
      gasWarnings(
        judge(inlineLane(T1, { gas: 250_000 }), { facts: remote({ remoteHasHook: false }) }),
      ),
      [],
    )
  })

  it('refuses a resolved transfer fee above the cap, both tiers (F6)', () => {
    assert.deepEqual(judge(inlineLane(T1, { bps: 1_001 })).errors, ['TRANSFER_FEE_ABOVE_CAP'])
    assert.deepEqual(
      judge(inlineLane(T1, { bps: 1_001 }), { options: { maxTransferFeeBps: 2_000 } }).errors,
      [],
    )
  })

  it('refuses CCV lists that drop the default CCVs unless allowed; an empty list passes (F2)', () => {
    assert.deepEqual(judge(inlineLane(T1, { ccvs: [CCV] })).errors, [
      'DEFAULT_CCVS_DROPPED',
      'DEFAULT_CCVS_DROPPED',
    ])
    assert.deepEqual(judge(inlineLane(T1, { ccvs: [CCV, ZeroAddress] })).errors, [])
    assert.deepEqual(judge(inlineLane(T1, { ccvs: [] })).errors, [])
    assert.deepEqual(
      judge(inlineLane(T1, { ccvs: [CCV] }), { options: { allowDroppingDefaultCCVs: true } })
        .errors,
      [],
    )
  })

  it('refuses a hook that does not authorize every serving pool', () => {
    const lane = inlineLane(T1, { hook: HOOK })
    assert.deepEqual(judge(lane).errors, [])
    const facts = goodFacts({ servingPools: [POOL, addr(0x99)] })
    assert.deepEqual(judge(lane, { facts }).errors, ['HOOK_CALLER_MISSING'])
    const unread = judge(lane, { facts: goodFacts({ hookCallers: new Map() }) })
    assert.equal(unread.factFailures.length, 1)
  })

  it('refuses two local tokens resolving one remote token on a chain (F3)', () => {
    const base = applyMultiTokenPoolRecordChanges(empty(), inlineLane(T1))
    assert.deepEqual(judge(inlineLane(T2, { remoteToken: REMOTE_A }), { base }).errors, [
      'REMOTE_TOKEN_SHARED',
    ])
    assert.deepEqual(judge(inlineLane(T2, { remoteToken: REMOTE_B }), { base }).errors, [])
  })

  it('refuses legacy receive from a remote multi-token pool outside a migration window (F3)', () => {
    const lane = inlineLane(T1, { pools: [{ address: RPOOL, allowLegacyPoolData: true }] })
    const facts = (isMultiTokenPool: boolean) =>
      goodFacts({
        remotePools: new Map([[guardPoolKey(C1, RPOOL), { status: 'known', isMultiTokenPool }]]),
      })
    assert.deepEqual(judge(lane, { facts: facts(true) }).errors, [
      'LEGACY_RECEIVE_FROM_MULTI_TOKEN_POOL',
    ])
    assert.deepEqual(judge(lane, { facts: facts(false) }).errors, [])
    assert.deepEqual(
      judge(lane, { facts: facts(true), options: { migrationWindowChains: [C1] } }).errors,
      [],
    )
  })

  it('refuses long data toward a remote that reads only legacy data, except a paused token not yet registered (F14)', () => {
    const facts = (o: Parameters<typeof knownRemote>[0]) =>
      goodFacts({
        remoteLanes: new Map([
          [guardLaneKey({ tokenAddress: T1, remoteChainSelector: C1 }), knownRemote(o)],
        ]),
      })
    assert.deepEqual(judge(inlineLane(T1), { facts: facts({ readsLongData: false }) }).errors, [
      'POOL_DATA_FORMAT_MISMATCH',
    ])
    const paused: MultiTokenPoolRecordChange = {
      kind: 'setTokenPause',
      tokenAddress: T1,
      outbound: true,
    }
    assert.deepEqual(
      judge([...inlineLane(T1), paused], {
        facts: facts({ readsLongData: false, registryPool: null }),
      }).errors,
      [],
    )
    // the exception is the token's own pause, not a chain or global one
    const chainPaused: MultiTokenPoolRecordChange = {
      kind: 'setChainPause',
      remoteChainSelector: C1,
      outbound: true,
    }
    assert.deepEqual(
      judge([...inlineLane(T1), chainPaused], {
        facts: facts({ readsLongData: false, registryPool: null }),
      }).errors,
      ['NO_REMOTE_POOL'],
    )
  })

  it('compares the limit each transfer consumes: a disabled fast-finality bucket falls back to the default (B1)', () => {
    const stop = { enabled: true, capacity: 0n, rate: 0n } as const
    const big = { enabled: true, capacity: 10n ** 24n, rate: 10n ** 20n } as const
    const limits = (o: Partial<MultiTokenPoolRateLimits> = {}): MultiTokenPoolRateLimits => ({
      outbound: on(true),
      inbound: on(true),
      fastFinalityOutbound: on(false),
      fastFinalityInbound: on(false),
      ...o,
    })
    for (const [direction, fast] of [
      ['outbound', 'fastFinalityOutbound'],
      ['inbound', 'fastFinalityInbound'],
    ] as const) {
      // a lane stopped through its default bucket, fast-finality disabled: FTF traffic is held too
      const stopped = limits({ [direction]: stop })
      assert.equal(isLaneStopped(stopped, direction), true)
      // enabling the fast-finality bucket opens FTF transfers: a loosening, judged
      assert.equal(loosensRateLimits(stopped, limits({ [direction]: stop, [fast]: big })), true)
      assert.equal(isLaneStopped(limits({ [direction]: stop, [fast]: big }), direction), false)
      // enabling it above the default raises the FTF limit: judged
      assert.equal(loosensRateLimits(limits(), limits({ [fast]: big })), true)
      // enabling it below the default tightens FTF traffic: not judged
      assert.equal(
        loosensRateLimits(limits(), limits({ [fast]: { enabled: true, capacity: 1n, rate: 1n } })),
        false,
      )
      // the effective FTF limit is the default bucket while the FTF bucket is disabled
      assert.deepEqual(effectiveRateLimit(limits(), direction, true), on(true))
      assert.deepEqual(effectiveRateLimit(limits({ [fast]: big }), direction, true), big)
    }
  })

  it('R3 B1 repro: enabling the fast-finality bucket of a lane stopped through its default bucket is judged', () => {
    const stop = { enabled: true, capacity: 0n, rate: 0n } as const
    const off = { enabled: false } as const
    const before = {
      outbound: stop,
      inbound: on(true),
      fastFinalityOutbound: off,
      fastFinalityInbound: off,
    }
    const after = {
      ...before,
      fastFinalityOutbound: { enabled: true, capacity: 10n ** 24n, rate: 10n ** 22n } as const,
    }
    assert.equal(isLaneStopped(before, 'outbound'), true) // the NO_REMOTE_POOL waiver applies before
    assert.equal(isLaneStopped(after, 'outbound'), false) // FTF sends flow after
    assert.equal(loosensRateLimits(before, after), true) // so the write is judged
  })

  it('derives "makes lanes live" from the projection: a lifted stop or an unpause, not an opening (R1 m4, R3 m3)', () => {
    const stop = { enabled: true, capacity: 0n, rate: 0n } as const
    const rateLimits = (outbound: RateLimitConfig): MultiTokenPoolRecordChange => ({
      kind: 'setInline',
      type: 'rateLimit',
      record: {
        tokenAddress: T1,
        remoteChainSelector: C1,
        rateLimits: {
          outbound,
          inbound: on(true),
          fastFinalityOutbound: on(false),
          fastFinalityInbound: on(false),
        },
      },
    })
    const key = { tokenAddress: T1, remoteChainSelector: C1 }
    const lanesOf = (before: MultiTokenPoolRecordState, after: MultiTokenPoolRecordState) => {
      const [b] = resolveMultiTokenPoolLanes(before, [key])
      const [a] = resolveMultiTokenPoolLanes(after, [key])
      return [{ before: b!, after: a! }]
    }
    const stopped = applyMultiTokenPoolRecordChanges(empty(), [...inlineLane(T1), rateLimits(stop)])
    // a bucket or record write that lifts the stop makes the lane live: no attestations
    const lifted = applyMultiTokenPoolRecordChanges(stopped, [rateLimits(on(true))])
    assert.equal(multiTokenPoolMakesLive(lanesOf(stopped, lifted)), true)
    // stopping, or a write that keeps it stopped, does not
    assert.equal(multiTokenPoolMakesLive(lanesOf(lifted, stopped)), false)
    // opening a new lane does not (its remote side may be attested)
    const opened = applyMultiTokenPoolRecordChanges(empty(), inlineLane(T1))
    assert.equal(multiTokenPoolMakesLive(lanesOf(empty(), opened)), false)
  })

  it('applies each judging scope to the projected lanes (R3 M3: M9, M10, M11, M14, M15)', () => {
    const stop = { enabled: true, capacity: 0n, rate: 0n } as const
    const rl = (token: string, outbound: RateLimitConfig): MultiTokenPoolRecordChange => ({
      kind: 'setInline',
      type: 'rateLimit',
      record: {
        tokenAddress: token,
        remoteChainSelector: C1,
        rateLimits: {
          outbound,
          inbound: on(true),
          fastFinalityOutbound: on(false),
          fastFinalityInbound: on(false),
        },
      },
    })
    const before = applyMultiTokenPoolRecordChanges(empty(), [
      ...inlineLane(T1),
      ...inlineLane(T2, { remoteToken: REMOTE_B }),
      rl(T2, stop),
    ])
    // T1 loosens (more capacity); T2 is clamped further (still stopped)
    const after = applyMultiTokenPoolRecordChanges(before, [
      rl(T1, { enabled: true, capacity: 200n, rate: 1n }),
    ])
    const keys = [T1, T2].map((t) => ({ tokenAddress: t, remoteChainSelector: C1 }))
    const b = resolveMultiTokenPoolLanes(before, keys)
    const a = resolveMultiTokenPoolLanes(after, keys)
    const lanes = keys.map((_, i) => ({ before: b[i]!, after: a[i]! }))
    const tokensOf = (l: typeof lanes) => l.map((x) => x.after.tokenAddress)
    assert.deepEqual(judgedLanesOf('none', lanes), [])
    assert.deepEqual(tokensOf(judgedLanesOf('loosened', lanes)), [T1])
    assert.deepEqual(tokensOf(judgedLanesOf('all', lanes)), [T1, T2])
    // an unpause judges only the lanes going live: lifting T2's stop makes it live, T1 was live
    const lifted = applyMultiTokenPoolRecordChanges(before, [rl(T2, on(true))])
    const l2 = resolveMultiTokenPoolLanes(lifted, keys)
    assert.deepEqual(
      tokensOf(
        judgedLanesOf(
          'goingLive',
          keys.map((_, i) => ({ before: b[i]!, after: l2[i]! })),
        ),
      ),
      [T2],
    )
    // every pause is unjudged; every unpause judges what goes live
    for (const fn of ['pauseGlobally', 'pauseTokens', 'pauseChains'])
      assert.equal(laneJudgingOf(fn), 'none')
  })

  it('enforcing a limit that was not enforced only tightens (M4)', () => {
    const limits = (outbound: RateLimitConfig): MultiTokenPoolRateLimits => ({
      outbound,
      inbound: on(true),
      fastFinalityOutbound: on(false),
      fastFinalityInbound: on(false),
    })
    // the default outbound bucket goes from no limit to 100/1: every transfer is limited more
    assert.equal(loosensRateLimits(limits(on(false)), limits(on(true))), false)
  })

  it('a stop is enabled with no capacity and no rate (M16, M17), and more rate alone loosens (M5)', () => {
    assert.equal(isStop({ isEnabled: true, capacity: 0n, rate: 0n }), true)
    assert.equal(isStop({ isEnabled: true, capacity: 0n, rate: 1n }), false)
    assert.equal(isStop({ isEnabled: false, capacity: 0n, rate: 0n }), false)
    const limits = (outbound: RateLimitConfig): MultiTokenPoolRateLimits => ({
      outbound,
      inbound: on(true),
      fastFinalityOutbound: on(false),
      fastFinalityInbound: on(false),
    })
    assert.equal(
      loosensRateLimits(
        limits({ enabled: true, capacity: 100n, rate: 1n }),
        limits({ enabled: true, capacity: 100n, rate: 2n }),
      ),
      true,
    )
  })

  it('reports a lifted stop as going live (stops are part of liveness)', () => {
    const stop = { enabled: true, capacity: 0n, rate: 0n } as const
    const rateLimits = (outbound: RateLimitConfig): MultiTokenPoolRecordChange => ({
      kind: 'setInline',
      type: 'rateLimit',
      record: {
        tokenAddress: T1,
        remoteChainSelector: C1,
        rateLimits: {
          outbound,
          inbound: on(true),
          fastFinalityOutbound: on(false),
          fastFinalityInbound: on(false),
        },
      },
    })
    const stoppedState = applyMultiTokenPoolRecordChanges(empty(), [
      ...inlineLane(T1),
      rateLimits(stop),
    ])
    const lifted = applyMultiTokenPoolRecordChanges(stoppedState, [rateLimits(on(true))])
    const key = { tokenAddress: T1, remoteChainSelector: C1 }
    const [before] = resolveMultiTokenPoolLanes(stoppedState, [key])
    const [after] = resolveMultiTokenPoolLanes(lifted, [key])
    const { goingLive } = multiTokenPoolLaneTransitions([{ before: before!, after: after! }])
    assert.deepEqual(goingLive, [{ ...key, directions: ['outbound'] }])
  })

  it('tells a loosening rate limit write from one that only tightens or stops (bucket writes judge only loosened lanes)', () => {
    const limits = (o: Partial<MultiTokenPoolRateLimits> = {}): MultiTokenPoolRateLimits => ({
      outbound: on(true),
      inbound: on(true),
      fastFinalityOutbound: on(false),
      fastFinalityInbound: on(false),
      ...o,
    })
    const stop = { enabled: true, capacity: 0n, rate: 0n } as const
    const more = { enabled: true, capacity: 200n, rate: 1n } as const
    // tightening, stopping, enabling a disabled bucket, no change
    for (const after of [
      limits({ outbound: stop }),
      limits({ fastFinalityOutbound: on(true) }),
      limits(),
    ])
      assert.equal(loosensRateLimits(limits(), after), false)
    // lifting a stop, more capacity, disabling, a new record
    assert.equal(loosensRateLimits(limits({ outbound: stop }), limits()), true)
    assert.equal(loosensRateLimits(limits(), limits({ inbound: more })), true)
    assert.equal(loosensRateLimits(limits(), limits({ outbound: on(false) })), true)
    assert.equal(loosensRateLimits(null, limits()), true)
    // a lane left with no limit is judged (RECORD_MISSING), and two nulls change nothing
    assert.equal(loosensRateLimits(limits(), null), true)
    assert.equal(loosensRateLimits(null, null), false)
    // the scope is read from the calldata's function
    assert.equal(laneJudgingOf('pauseTokens'), 'none')
    for (const fn of ['unpauseTokens', 'unpauseChains', 'unpauseGlobally'])
      assert.equal(laneJudgingOf(fn), 'goingLive')
    assert.equal(laneJudgingOf('applyRateLimitPolicyBucketUpdates'), 'loosened')
    assert.equal(laneJudgingOf('applyInlineRateLimitBucketUpdates'), 'loosened')
    assert.equal(laneJudgingOf('applyInlineRateLimitConfigUpdates'), 'loosened')
    assert.equal(laneJudgingOf('applyRateLimitPolicyConfigUpdates'), 'loosened')
    assert.equal(laneJudgingOf('applyInlineFeeConfigUpdates'), 'all')
  })

  it('waives a missing remote pool while the lane is stopped outbound, as a token pause does', () => {
    const facts = goodFacts({
      remoteLanes: new Map([
        [
          guardLaneKey({ tokenAddress: T1, remoteChainSelector: C1 }),
          knownRemote({ registryPool: null }),
        ],
      ]),
    })
    const stop = { enabled: true, capacity: 0n, rate: 0n } as const
    const limits = (outbound: RateLimitConfig, fastFinalityOutbound: RateLimitConfig) =>
      ({
        kind: 'setInline',
        type: 'rateLimit',
        record: {
          tokenAddress: T1,
          remoteChainSelector: C1,
          rateLimits: {
            outbound,
            inbound: on(true),
            fastFinalityOutbound,
            fastFinalityInbound: on(false),
          },
        },
      }) as MultiTokenPoolRecordChange
    // outbound stopped, no fast-finality bucket: nothing is sent, the lane may wait
    assert.deepEqual(judge([...inlineLane(T1), limits(stop, on(false))], { facts }).errors, [])
    // a fast-finality outbound bucket still open sends: refused
    assert.deepEqual(judge([...inlineLane(T1), limits(stop, on(true))], { facts }).errors, [
      'NO_REMOTE_POOL',
    ])
    assert.deepEqual(judge([...inlineLane(T1), limits(stop, stop)], { facts }).errors, [])
    // an inbound stop does not hold sends
    assert.deepEqual(
      judge(
        [
          ...inlineLane(T1),
          {
            kind: 'setInline',
            type: 'rateLimit',
            record: {
              tokenAddress: T1,
              remoteChainSelector: C1,
              rateLimits: {
                outbound: on(true),
                inbound: stop,
                fastFinalityOutbound: on(false),
                fastFinalityInbound: on(false),
              },
            },
          },
        ],
        { facts },
      ).errors,
      ['NO_REMOTE_POOL'],
    )
    assert.equal(isLaneStopped(null, 'outbound'), false)
  })

  it('refuses a lane whose remote registry names no pool, long or legacy (EVM-2 fund loss)', () => {
    const facts = goodFacts({
      remoteLanes: new Map([
        [
          guardLaneKey({ tokenAddress: T1, remoteChainSelector: C1 }),
          {
            status: 'known',
            readsLongData: false,
            registryPool: null,
            mapsBack: false,
            remoteTokenHasCode: false,
          },
        ],
      ]),
    })
    const long = judge(inlineLane(T1), { facts })
    assert.deepEqual(long.errors, ['NO_REMOTE_POOL'])
    assert.match(long.findings[0]!.reason, /has no code on the remote chain/)
    assert.deepEqual(judge(inlineLane(T1, { format: 'legacy', bytes: 32 }), { facts }).errors, [
      'NO_REMOTE_POOL',
    ])
  })

  it('refuses a lane that does not trust the remote registry pool, or a legacy lane that does not map back', () => {
    const facts = (o: Parameters<typeof knownRemote>[0]) =>
      goodFacts({
        remoteLanes: new Map([
          [guardLaneKey({ tokenAddress: T1, remoteChainSelector: C1 }), knownRemote(o)],
        ]),
      })
    assert.deepEqual(judge(inlineLane(T1), { facts: facts({ registryPool: addr(0xf9) }) }).errors, [
      'REMOTE_LANE_MISMATCH',
    ])
    const legacy = inlineLane(T1, { format: 'legacy', bytes: 32 })
    assert.deepEqual(judge(legacy, { facts: facts({ mapsBack: false }) }).errors, [
      'REMOTE_LANE_MISMATCH',
    ])
    assert.deepEqual(judge(legacy, { facts: facts({ mapsBack: true }) }).errors, [])
  })

  it('never passes on a remote fact it could not read', () => {
    const unknown = judge(inlineLane(T1), { facts: goodFacts({ remoteLanes: new Map() }) })
    assert.deepEqual(
      unknown.factFailures.map((f) => f.status),
      ['unknown'],
    )
    const missing = goodFacts({
      remoteLanes: new Map([
        [
          guardLaneKey({ tokenAddress: T1, remoteChainSelector: C1 }),
          { status: 'missing', reason: 'no pool on the remote registry' },
        ],
      ]),
    })
    assert.deepEqual(
      judge(inlineLane(T1), { facts: missing }).factFailures.map((f) => f.status),
      ['missing'],
    )
    // the error that left the side unread travels with the failure, for the refusal's context
    const cause = new Error('request timeout')
    const unread = goodFacts({
      remoteLanes: new Map([
        [
          guardLaneKey({ tokenAddress: T1, remoteChainSelector: C1 }),
          { status: 'unknown', reason: 'getChain could not serve it', cause },
        ],
      ]),
    })
    assert.equal(judge(inlineLane(T1), { facts: unread }).factFailures[0]?.cause, cause)
  })

  it('reports an attested remote fact as a warning, in the shape the reader builds', () => {
    const attestation = {
      remoteChainSelector: C1,
      remoteToken: REMOTE_A,
      remotePoolAddress: RPOOL,
      acceptsLongPoolData: true,
      attestedAt: 0n,
      validUntil: 1n,
      reason: 'ops read',
    }
    const judged = (format: 'long' | 'legacy') => {
      const changes = inlineLane(T1, { format })
      const lane = multiTokenPoolAffectedLanes(
        empty(),
        applyMultiTokenPoolRecordChanges(empty(), changes),
      )[0]!.after
      return judge(changes, {
        facts: goodFacts({
          remoteLanes: new Map([
            [
              guardLaneKey({ tokenAddress: T1, remoteChainSelector: C1 }),
              attestedRemoteFacts(lane, attestation),
            ],
          ]),
        }),
      }).findings.map((f) => [f.check, f.severity])
    }
    // a long lane names its source token in the data: the attestation suffices
    assert.deepEqual(judged('long'), [['REMOTE_ATTESTED', 'warning']])
    // a legacy lane relies on the reverse mapping, which an attestation does not read: fails closed
    assert.deepEqual(judged('legacy'), [
      ['REMOTE_LANE_MISMATCH', 'error'],
      ['REMOTE_ATTESTED', 'warning'],
    ])
  })

  it('refuses a policy lane whose provider answers no remote token', () => {
    const changes: MultiTokenPoolRecordChange[] = [
      ...inlineLane(T1, { skip: ['connection'] }),
      { kind: 'assignPolicy', type: 'connection', tokenAddress: T1, policyName: 'p' },
      {
        kind: 'setPolicyRecord',
        type: 'connection',
        record: { policyName: 'p', remoteChainSelector: C1, onlySubsetTokens: false },
      },
      { kind: 'setRemoteTokenAddressProvider', policyName: 'p', provider: addr(0xbb) },
    ]
    const before = empty()
    const after = applyMultiTokenPoolRecordChanges(before, changes)
    after.providerAnswers = [
      { provider: addr(0xbb), tokenAddress: T1, remoteChainSelector: C1, remoteToken: null },
    ]
    const lanes = multiTokenPoolAffectedLanes(before, after)
    const { findings } = evaluateMultiTokenPoolGuards({
      after,
      lanes,
      chainLanes: multiTokenPoolChainLanes(after, [C1]),
      facts: goodFacts(),
    })
    assert.deepEqual(
      findings.map((f) => f.check),
      ['NO_CONNECTION'],
    )
  })

  it('reports what a write opens and makes live, per direction', () => {
    const transitions = (changes: MultiTokenPoolRecordChange[], base = empty()) =>
      multiTokenPoolLaneTransitions(
        multiTokenPoolAffectedLanes(base, applyMultiTokenPoolRecordChanges(base, changes)),
      )
    const lane = { tokenAddress: T1, remoteChainSelector: C1 }
    // a lane opened unpaused goes live both ways
    assert.deepEqual(transitions(inlineLane(T1)), {
      opened: [{ ...lane, directions: ['outbound', 'inbound'] }],
      goingLive: [{ ...lane, directions: ['outbound', 'inbound'] }],
    })
    // opened with outbound paused: only inbound goes live
    const pausedOut: MultiTokenPoolRecordChange = {
      kind: 'setTokenPause',
      tokenAddress: T1,
      outbound: true,
    }
    assert.deepEqual(transitions([pausedOut, ...inlineLane(T1)]).goingLive, [
      { ...lane, directions: ['inbound'] },
    ])
    // an unpause makes a lane live without opening it
    const paused = applyMultiTokenPoolRecordChanges(empty(), [
      ...inlineLane(T1),
      { kind: 'setChainPause', remoteChainSelector: C1, outbound: true },
    ])
    assert.deepEqual(
      transitions([{ kind: 'setChainPause', remoteChainSelector: C1, outbound: false }], paused),
      {
        opened: [],
        goingLive: [{ ...lane, directions: ['outbound'] }],
      },
    )
    // opened fully paused: opened, but nothing goes live
    const bothPaused: MultiTokenPoolRecordChange = {
      kind: 'setTokenPause',
      tokenAddress: T1,
      outbound: true,
      inbound: true,
    }
    assert.deepEqual(transitions([bothPaused, ...inlineLane(T1)]), {
      opened: [{ ...lane, directions: [] }],
      goingLive: [],
    })
  })

  it('reads the remote facts a byte-exact reader reports (Solana): mapping, fail-closed, UID, admission', () => {
    const lane = guardLaneKey({ tokenAddress: T1, remoteChainSelector: C1 })
    const withRemote = (
      extra: Partial<MultiTokenPoolRemoteLaneFacts>,
      over: Partial<MultiTokenPoolGuardFacts> = {},
    ) =>
      goodFacts({
        remoteLanes: new Map([
          [lane, { ...knownRemote(), ...extra } as MultiTokenPoolRemoteLaneFacts],
        ]),
        ...over,
      })
    // a long lane whose remote stores the 20-byte form: refused, with the reader's reason
    const short = judge(inlineLane(T1), {
      facts: withRemote({ mapsBack: false, mapsBackReason: 'stores 20 bytes' }),
    })
    assert.deepEqual(short.errors, ['REMOTE_LANE_MISMATCH'])
    assert.equal(short.findings[0]?.reason, 'stores 20 bytes')
    // a remote lane that reverts every transfer: refused while live outbound, reported once paused
    const closed = withRemote({ failsClosed: 'stale SECURITY record' })
    assert.deepEqual(judge(inlineLane(T1), { facts: closed }).errors, ['REMOTE_LANE_MISMATCH'])
    const paused: MultiTokenPoolRecordChange = {
      kind: 'setTokenPause',
      tokenAddress: T1,
      outbound: true,
    }
    const pausedRun = judge([...inlineLane(T1), paused], { facts: closed })
    assert.deepEqual(pausedRun.errors, [])
    assert.ok(
      pausedRun.findings.some(
        (f) => f.check === 'REMOTE_LANE_MISMATCH' && f.severity === 'warning',
      ),
    )
    // a UID lane needs that UID as the provider data
    const UID = '0x' + 'ab'.repeat(32)
    assert.deepEqual(judge(inlineLane(T1), { facts: withRemote({ uid: UID }) }).errors, [
      'UID_MISMATCH',
    ])
    assert.deepEqual(
      judge(inlineLane(T1), {
        facts: withRemote(
          { uid: UID },
          { additionalPoolData: new Map([[lane, UID.toUpperCase().replace('0X', '0x')]]) },
        ),
      }).errors,
      [],
    )
    // a driven lane not admitted: a warning, transfers wait
    const waiting = judge(inlineLane(T1), { facts: withRemote({ admitted: false }) })
    assert.deepEqual(waiting.errors, [])
    assert.ok(
      waiting.findings.some((f) => f.check === 'LANE_NOT_ADMITTED' && f.severity === 'warning'),
    )
  })

  it('judges additional pool data by the providers that judge it on chain, both ways', () => {
    const lane = guardLaneKey({ tokenAddress: T1, remoteChainSelector: C1 })
    const UID = '0x' + 'ab'.repeat(32)
    const run = (
      remote: Partial<MultiTokenPoolRemoteLaneFacts>,
      over: Partial<MultiTokenPoolGuardFacts> = {},
      changes = inlineLane(T1),
    ) =>
      judge(changes, {
        facts: goodFacts({
          remoteLanes: new Map([
            [lane, { ...knownRemote(), ...remote } as MultiTokenPoolRemoteLaneFacts],
          ]),
          additionalPoolData: new Map([[lane, UID]]),
          additionalPoolDataBytes: new Map([[lane, 32]]),
          ...over,
        }),
      })
    // paired: the remote accepts what this lane sends, this token accepts what comes back
    assert.deepEqual(
      run(
        { remoteAcceptsOutbound: true, remoteSendsData: UID },
        { localAcceptsInbound: new Map([[lane, true]]) },
      ).findings,
      [],
    )
    // the remote token's provider refuses this lane's data: burned here, stuck there
    assert.deepEqual(run({ remoteAcceptsOutbound: false, remoteSendsData: UID }).errors, [
      'UID_MISMATCH',
    ])
    // this token's provider refuses what the remote sends
    assert.deepEqual(
      run({ remoteSendsData: '0x' }, { localAcceptsInbound: new Map([[lane, false]]) }).errors,
      ['UID_MISMATCH'],
    )
    // a trusted pool may send legacy data, and the provider refuses empty data
    assert.deepEqual(
      run(
        { remoteSendsData: UID },
        {
          localAcceptsLegacy: new Map([[lane, false]]),
          localAcceptsInbound: new Map([[lane, true]]),
        },
      ).errors,
      ['UID_MISMATCH'],
    )
    // the remedy keeps allowLegacyPoolData, as the spec does (C9)
    assert.match(
      run(
        { remoteSendsData: UID },
        {
          localAcceptsLegacy: new Map([[lane, false]]),
          localAcceptsInbound: new Map([[lane, true]]),
        },
      ).findings.find((f) => f.check === 'UID_MISMATCH')!.reason,
      /use no provider, or one that accepts empty data/,
    )
    // the provider refuses to produce data for its own token: every send reverts
    assert.deepEqual(
      run(
        { remoteSendsData: UID },
        {
          additionalPoolData: new Map(),
          providerDataRefused: new Map([[lane, 'TokenNotFromFactory']]),
        },
      ).errors,
      ['UID_MISMATCH'],
    )
    // what the remote sends cannot be read: a fact failure, never a pass
    assert.deepEqual(
      run({}, {}).factFailures.map((f) => f.status),
      ['unknown'],
    )
    assert.deepEqual(
      run({ remoteSideUnread: 'unknown variant' }, {}).factFailures.map((f) => f.reason),
      ['unknown variant'],
    )
  })

  it('A31: a confirmed provider transition is a warning only on that lane, in a direction read stopped', () => {
    const lane = guardLaneKey({ tokenAddress: T1, remoteChainSelector: C1 })
    const UID = '0x' + 'ab'.repeat(32)
    const pausedOut: MultiTokenPoolRecordChange = {
      kind: 'setTokenPause',
      tokenAddress: T1,
      outbound: true,
    }
    const confirm = (
      directions: ('inbound' | 'outbound')[],
      tokenAddress = T1,
    ): MultiTokenPoolGuardOptions => ({
      confirmProviderTransition: [{ tokenAddress, remoteChainSelector: C1, directions }],
    })
    const run = (
      mismatch: 'inbound' | 'outbound',
      o: { options?: MultiTokenPoolGuardOptions; stopped?: boolean; paused?: boolean } = {},
    ) =>
      judge(o.paused ? [...inlineLane(T1), pausedOut] : inlineLane(T1), {
        facts: goodFacts({
          remoteLanes: new Map([
            [
              lane,
              {
                ...knownRemote(),
                remoteSendsData: mismatch === 'inbound' ? '0x' : UID,
                remoteAcceptsOutbound: mismatch === 'outbound' ? false : true,
              } as MultiTokenPoolRemoteLaneFacts,
            ],
          ]),
          additionalPoolData: new Map([[lane, UID]]),
          additionalPoolDataBytes: new Map([[lane, 32]]),
          localAcceptsInbound: new Map([[lane, mismatch !== 'inbound']]),
          ...(o.stopped !== undefined && {
            transitionInboundStopped: new Map([[lane, o.stopped]]),
          }),
        }),
        ...(o.options && { options: o.options }),
      })
    const warned = (r: ReturnType<typeof run>) =>
      r.errors.length === 0 &&
      r.findings.some(
        (f) =>
          f.check === 'UID_MISMATCH' && f.severity === 'warning' && /stays paused/.test(f.reason),
      )
    // inbound: confirmed and the remote read stopped → a warning that says the lane stays paused
    assert.ok(warned(run('inbound', { options: confirm(['inbound']), stopped: true })))
    // the remote still sends, or could not be read (no stop fact): an error
    assert.deepEqual(run('inbound', { options: confirm(['inbound']), stopped: false }).errors, [
      'UID_MISMATCH',
    ])
    assert.deepEqual(run('inbound', { options: confirm(['inbound']) }).errors, ['UID_MISMATCH'])
    // another lane's confirmation, or the other direction's, never downgrades
    const T9 = getAddress('0x' + '99'.repeat(20))
    assert.deepEqual(run('inbound', { options: confirm(['inbound'], T9), stopped: true }).errors, [
      'UID_MISMATCH',
    ])
    assert.deepEqual(run('inbound', { options: confirm(['outbound']), stopped: true }).errors, [
      'UID_MISMATCH',
    ])
    // outbound: only while this token's outbound is paused
    assert.ok(warned(run('outbound', { options: confirm(['outbound']), paused: true })))
    assert.deepEqual(run('outbound', { options: confirm(['outbound']) }).errors, ['UID_MISMATCH'])
    // unconfirmed: an error, paused or not
    assert.deepEqual(run('outbound', { paused: true }).errors, ['UID_MISMATCH'])
  })

  it('B1 (E11 review): refuses a legacy send toward a remote multi-token pool that refuses legacy data from this chain', () => {
    const lane = guardLaneKey({ tokenAddress: T1, remoteChainSelector: C1 })
    const run = (acceptsFrom: string[] | undefined, unserved = false) =>
      judge(inlineLane(T1, { format: 'legacy', bytes: 64 }), {
        facts: goodFacts({
          ...(unserved && { unservedTokens: new Set([T1]) }),
          remoteLanes: new Map([
            [
              lane,
              {
                ...knownRemote(),
                ...(acceptsFrom && { remoteAcceptsLegacyFrom: acceptsFrom }),
              } as MultiTokenPoolRemoteLaneFacts,
            ],
          ]),
        }),
      })
    assert.ok(run([]).errors.includes('POOL_DATA_FORMAT_MISMATCH'))
    assert.ok(run([OTHER_POOL]).errors.includes('POOL_DATA_FORMAT_MISMATCH'))
    assert.ok(!run([POOL]).errors.includes('POOL_DATA_FORMAT_MISMATCH'))
    // the token is not sent through this PCM's pools yet (mid-migration, before the switch)
    assert.ok(!run([], true).errors.includes('POOL_DATA_FORMAT_MISMATCH'))
    // not read (a remote that is not a multi-token pool): the rule does not apply
    assert.ok(!run(undefined).errors.includes('POOL_DATA_FORMAT_MISMATCH'))
  })

  it('refuses legacy data from a remote pool this lane does not accept it from', () => {
    const lane = guardLaneKey({ tokenAddress: T1, remoteChainSelector: C1 })
    const withRemote = (pools: { address: string; allowLegacyPoolData: boolean }[]) =>
      judge(inlineLane(T1, { pools }), {
        facts: goodFacts({
          remoteLanes: new Map([
            [lane, { ...knownRemote(), remoteSendsLegacy: true } as MultiTokenPoolRemoteLaneFacts],
          ]),
        }),
      }).errors
    assert.deepEqual(withRemote([{ address: RPOOL, allowLegacyPoolData: false }]), [
      'POOL_DATA_FORMAT_MISMATCH',
    ])
    assert.deepEqual(withRemote([{ address: RPOOL, allowLegacyPoolData: true }]), [])
  })

  it('refuses a lane that trusts no remote pool as a finding that names the fix, not an unread fact', () => {
    const r = judge(inlineLane(T1, { pools: [] }))
    assert.deepEqual(r.errors, ['NO_REMOTE_POOL'])
    assert.match(r.findings[0]!.reason, /trusts no remote pool[\s\S]*add the remote pool/)
    assert.deepEqual(r.factFailures, [])
  })

  it("lists what a write drops from a lane's trusted pools, and only that", () => {
    const P1 = addr(0xf1)
    const P2 = addr(0xf2)
    const pools = (legacy: boolean) => [
      { address: P1, allowLegacyPoolData: legacy },
      { address: P2, allowLegacyPoolData: false },
    ]
    const base = applyMultiTokenPoolRecordChanges(empty(), inlineLane(T1, { pools: pools(true) }))
    const reset = (remotePools: { address: string; allowLegacyPoolData: boolean }[]) =>
      multiTokenPoolDroppedPools(
        multiTokenPoolAffectedLanes(
          base,
          applyMultiTokenPoolRecordChanges(base, [
            {
              kind: 'setInline',
              type: 'remotePool',
              record: {
                tokenAddress: T1,
                remoteChainSelector: C1,
                trustPolicyRemotePools: false,
                poolDataFormat: 'long',
                remotePools,
              },
            },
          ]),
        ),
      )
    const lane = { tokenAddress: T1, remoteChainSelector: C1 }
    // dropping P2, and turning legacy receive off on the P1 it keeps
    assert.deepEqual(reset([{ address: P1, allowLegacyPoolData: false }]), [
      { lane, remotePools: [P2], flags: ['allowLegacyPoolData'] },
    ])
    // keeping both, unchanged: nothing dropped
    assert.deepEqual(reset(pools(true)), [])
    // a closed lane is not a drop (confirmClosing covers it)
    const closed = applyMultiTokenPoolRecordChanges(base, [
      { kind: 'removeInline', type: 'connection', tokenAddress: T1, remoteChainSelector: C1 },
    ])
    assert.deepEqual(multiTokenPoolDroppedPools(multiTokenPoolAffectedLanes(base, closed)), [])
  })

  it("derives the PCM's checked lanes and its stores once (D47)", () => {
    const lanes = multiTokenPoolPcmCheckedLanes([
      {
        kind: 'setInline',
        type: 'connection',
        record: { tokenAddress: T1.toLowerCase(), remoteChainSelector: C1, remoteToken: REMOTE_A },
      },
      {
        kind: 'updateSubsetTokens',
        policyName: 'p',
        remoteChainSelector: C1,
        add: [T1, T2],
      } as MultiTokenPoolRecordChange,
      { kind: 'removeInline', type: 'connection', tokenAddress: T2, remoteChainSelector: 1n },
    ])
    // each lane once, checksummed; a removal runs no lane check
    assert.deepEqual(lanes, [
      { tokenAddress: T1, remoteChainSelector: C1 },
      { tokenAddress: T2, remoteChainSelector: C1 },
    ])
    assert.deepEqual(
      policyStoresOf({ connectionPolicyStore: 'c', feePolicyStore: 'f', securityPolicyStore: 's' }),
      [
        ['ConnectionPolicyStore', 'c'],
        ['FeePolicyStore', 'f'],
        ['SecurityPolicyStore', 's'],
      ],
    )
  })

  it("judges the PoolConfigManager's post-write lane check from the projection", () => {
    const lane = { tokenAddress: T1, remoteChainSelector: C1 }
    // an inline connection set on a lane with every record: nothing missing
    const full = applyMultiTokenPoolRecordChanges(empty(), inlineLane(T1))
    const set = inlineLane(T1).filter((c) => c.kind === 'setInline' && c.type === 'connection')
    assert.deepEqual(multiTokenPoolPcmLaneCheck(full, set), [])
    // with the fee and security records missing, _checkLane would revert: named per record type
    const partial = applyMultiTokenPoolRecordChanges(
      empty(),
      inlineLane(T1, { skip: ['fee', 'security'] }),
    )
    assert.deepEqual(
      multiTokenPoolPcmLaneCheck(partial, set).map((f) => [
        f.check,
        f.recordType,
        f.tokenAddress,
        f.remoteChainSelector,
      ]),
      [
        ['RECORD_MISSING', 'fee', lane.tokenAddress, lane.remoteChainSelector],
        ['RECORD_MISSING', 'security', lane.tokenAddress, lane.remoteChainSelector],
      ],
    )
  })

  it('validates confirmDropped with the exact path, and refuses a lane given twice', () => {
    const lane = { tokenAddress: T1, remoteChainSelector: C1 }
    const at = (o: unknown) => {
      try {
        validateMultiTokenPoolGuardOptions('op', '', { confirmDropped: o })
      } catch (e) {
        return (e as CCTParamsInvalidError).context.param
      }
      return 'ok'
    }
    assert.equal(at([{ remotePools: [] }]), 'confirmDropped[0].lane')
    assert.equal(
      at([{ lane: { ...lane, tokenAddress: '0x12' } }]),
      'confirmDropped[0].lane.tokenAddress',
    )
    assert.equal(at([{ lane }, { lane }]), 'confirmDropped[1]')
    assert.equal(at([{ lane, remotePools: 'not-a-list' }]), 'confirmDropped[0].remotePools')
    assert.equal(at([{ lane, flags: ['everything'] }]), 'confirmDropped[0].flags[0]')
    assert.equal(at([{ lane, remotePools: [addr(0xf1)], flags: ['allowLegacyPoolData'] }]), 'ok')
  })

  it('warns when an added remote pool does not serve the remote token (O-E2)', () => {
    const lanes = inlineLane(T1, { pools: [{ address: RPOOL, allowLegacyPoolData: false }] })
    const facts = (served: boolean) =>
      goodFacts({ remotePoolServes: new Map([[poolServesKey(C1, RPOOL, REMOTE_A), served]]) })
    const mismatch = (r: ReturnType<typeof judge>) =>
      r.findings.filter((f) => f.check === 'REMOTE_LANE_MISMATCH' && f.severity === 'warning')
    assert.match(
      mismatch(judge(lanes, { facts: facts(false) }))[0]?.reason ?? '',
      /does not serve remote token/,
    )
    assert.deepEqual(mismatch(judge(lanes, { facts: facts(true) })), [])
    // an unread pool raises nothing (the warning is only raised on a read)
    assert.deepEqual(mismatch(judge(lanes)), [])
  })

  it('asks whether a pool serves the token only for pools the write adds, on EVM lanes (O-E2)', () => {
    const after = applyMultiTokenPoolRecordChanges(empty(), inlineLane(T1))
    const [lane] = resolveMultiTokenPoolLanes(after, [
      { tokenAddress: T1, remoteChainSelector: C1 },
    ])
    assert.deepEqual(requiredMultiTokenPoolGuardFacts([lane!], [lane!]).poolServes, undefined)
    const [none] = resolveMultiTokenPoolLanes(empty(), [
      { tokenAddress: T1, remoteChainSelector: C1 },
    ])
    assert.deepEqual(requiredMultiTokenPoolGuardFacts([lane!], [none!]).poolServes, [
      { remoteChainSelector: C1, address: RPOOL, remoteToken: lane!.connection.remoteToken },
    ])
  })
})

describe('RAMP_NOT_V2: a lane goes live only through v2 ramps (C-1, spec:1314)', () => {
  const ROUTER = addr(0x70)
  const ramp = (n: number, version: string | undefined) => ({ address: addr(n), version })
  const routerWith = (o: Partial<RouterRampVersions> = {}): RouterRampVersions => ({
    router: ROUTER,
    onRamp: ramp(0x71, '2.0.0'),
    offRamps: [ramp(0x72, '2.0.0')],
    ...o,
  })
  const ramps = (r: RouterRampVersions) => goodFacts({ rampVersions: new Map([[String(C1), [r]]]) })
  const key = { tokenAddress: T1, remoteChainSelector: C1 }

  it("reads the ramps of the open lanes' chains", () => {
    const after = resolveMultiTokenPoolLanes(
      applyMultiTokenPoolRecordChanges(empty(), inlineLane(T1)),
      [key],
    )
    assert.deepEqual(requiredMultiTokenPoolGuardFacts(after).rampChains, [C1])
  })

  it('passes a lane opened through v2 ramps both ways', () => {
    const r = judge(inlineLane(T1), { facts: ramps(routerWith()) })
    assert.deepEqual(r.findings, [])
    assert.deepEqual(r.factFailures, [])
  })

  it('refuses a lane opened while the Router sends to the chain through a 1.6 OnRamp', () => {
    const r = judge(inlineLane(T1), { facts: ramps(routerWith({ onRamp: ramp(0x71, '1.6.0') })) })
    assert.deepEqual(r.errors, ['RAMP_NOT_V2'])
    const f = r.findings[0]!
    assert.match(f.reason, /OnRamp .* \(v1\.6\.0\) is not v2/)
    assert.match(f.reason, new RegExp(ROUTER))
  })

  it('keeps a lane whose Router lists earlier OffRamps beside a v2 one (the live Sepolia Router)', () => {
    const r = judge(inlineLane(T1), {
      facts: ramps(
        routerWith({ offRamps: [ramp(0x73, '1.2.0'), ramp(0x74, '1.5.0'), ramp(0x72, '2.0.0')] }),
      ),
    })
    assert.deepEqual(r.findings, [])
  })

  it('warns, without refusing, when the Router has no ramp for the chain (every transfer reverts)', () => {
    for (const [r, pattern] of [
      [routerWith({ offRamps: [] }), /no OffRamp from chain/],
      [routerWith({ onRamp: null }), /no OnRamp to chain/],
    ] as const) {
      const j = judge(inlineLane(T1), { facts: ramps(r) })
      assert.deepEqual(j.errors, [])
      const w = j.findings.filter((f) => f.check === 'RAMP_NOT_V2')
      assert.deepEqual(
        w.map((f) => f.severity),
        ['warning'],
      )
      assert.match(w[0]!.reason, pattern)
    }
  })

  it('refuses a lane opened with only pre-v2 OffRamps, or a pre-v2 OnRamp without a version', () => {
    for (const [r, pattern] of [
      [
        routerWith({ offRamps: [ramp(0x73, '1.5.0'), ramp(0x74, '1.6.0')] }),
        /no v2 OffRamp from chain .*\(v1\.5\.0\).*\(v1\.6\.0\)/,
      ],
      [routerWith({ onRamp: ramp(0x71, undefined) }), /no version\) is not v2/],
    ] as const) {
      const j = judge(inlineLane(T1), { facts: ramps(r) })
      assert.deepEqual(j.errors, ['RAMP_NOT_V2'])
      assert.match(j.findings[0]!.reason, pattern)
    }
  })

  it('leaves alone a write that makes no direction live (an already live lane)', () => {
    const base = applyMultiTokenPoolRecordChanges(empty(), inlineLane(T1))
    const r = judge(
      inlineLane(T1, { bps: 7 }).filter((c) => 'type' in c && c.type === 'fee'),
      { base, facts: ramps(routerWith({ onRamp: ramp(0x71, '1.6.0') })) },
    )
    assert.equal(r.lanes.length, 1, 'the fee change touches the lane')
    assert.ok(!r.findings.some((f) => f.check === 'RAMP_NOT_V2'))
  })

  it('judges only the directions given: an outbound-only problem does not refuse inbound', () => {
    const facts = ramps(routerWith({ onRamp: ramp(0x71, '1.6.0') }))
    assert.deepEqual(multiTokenPoolRampFindings(key, ['inbound'], facts).findings, [])
    assert.equal(multiTokenPoolRampFindings(key, ['outbound'], facts).findings.length, 1)
  })

  it('a chain whose ramps were not read is a fact failure; ramps never read are not judged', () => {
    const failures = multiTokenPoolRampFindings(key, ['outbound'], {
      rampVersions: new Map(),
    }).failures
    assert.equal(failures.length, 1)
    assert.match(failures[0]!.reason, /Router ramps for chain .* were not read/)
    assert.deepEqual(multiTokenPoolRampFindings(key, ['outbound'], {}), {
      findings: [],
      failures: [],
    })
  })

  it('isV2Ramp: 2.x and later only', () => {
    assert.deepEqual(
      ['2.0.0', '2.1.0-dev', '3.0.0', '1.6.2', '1.5.0', undefined, 'x'].map(isV2Ramp),
      [true, true, true, false, false, false, false],
    )
  })
})

describe('HOOK_CHANGED: a swapped hook must gate senders alike (C-4, spec:1502-1506)', () => {
  const lane = { tokenAddress: T1, remoteChainSelector: C1 }
  const H2 = getAddress('0x' + 'ce'.repeat(20))
  const M1 = getAddress('0x' + '51'.repeat(20))
  const M2 = getAddress('0x' + '52'.repeat(20))
  const base = applyMultiTokenPoolRecordChanges(empty(), inlineLane(T1, { hook: HOOK }))
  const swapTo = (hook: string | null) =>
    inlineLane(T1, { hook }).filter((c) => c.kind === 'setInline' && c.type === 'security')
  const gate = (
    enabled: boolean,
    members: string[] = [],
    refusesStranger = enabled,
  ): HooksAllowlist => ({
    enabled,
    members,
    refusesStranger,
  })
  const strict = gate(true, [M1])
  const run = (
    to: string | null,
    lists: [string, HooksAllowlist][],
    options: MultiTokenPoolGuardOptions = {},
  ) =>
    judge(swapTo(to), {
      base,
      facts: goodFacts({
        hookCallers: new Map([
          [HOOK, [POOL, OTHER_POOL]],
          [H2, [POOL, OTHER_POOL]],
        ]),
        hookAllowlists: new Map(lists),
      }),
      options,
    })
  const gateFindings = (r: ReturnType<typeof judge>) =>
    r.findings.filter(
      (f) => f.check === 'HOOK_CHANGED' && /gates senders differently/.test(f.reason),
    )

  it('requests the allowlists of both hooks of a swap on a connected lane', () => {
    const after = applyMultiTokenPoolRecordChanges(base, swapTo(H2))
    const [b] = resolveMultiTokenPoolLanes(base, [lane])
    const [a] = resolveMultiTokenPoolLanes(after, [lane])
    assert.deepEqual(requiredMultiTokenPoolGuardFacts([a!], [b!]).allowlistHooks, [HOOK, H2].sort())
    assert.equal(requiredMultiTokenPoolGuardFacts([b!], [b!]).allowlistHooks, undefined)
  })

  it('the study scenario: a hook deployed with [] takes every sender; refused even under confirmSecurityChanges', () => {
    const lists: [string, HooksAllowlist][] = [
      [HOOK, strict],
      [H2, gate(false)],
    ]
    for (const options of [{}, { confirmSecurityChanges: [lane] }]) {
      const f = gateFindings(run(H2, lists, options))
      assert.equal(f.length, 1)
      assert.equal(f[0]!.severity, 'error')
      assert.match(f[0]!.reason, /enabled → disabled/)
      assert.match(f[0]!.reason, new RegExp(`members removed: ${M1}`))
      assert.match(f[0]!.reason, /refused → taken/)
      assert.match(f[0]!.reason, /confirmAllowListChanges/)
    }
  })

  it('confirmAllowListChanges turns it into a warning; equal lists raise none', () => {
    const lists: [string, HooksAllowlist][] = [
      [HOOK, strict],
      [H2, gate(false)],
    ]
    const confirmed = gateFindings(run(H2, lists, { confirmAllowListChanges: [lane] }))
    assert.deepEqual(
      confirmed.map((f) => f.severity),
      ['warning'],
    )
    assert.deepEqual(
      gateFindings(
        run(H2, [
          [HOOK, strict],
          [H2, gate(true, [M1])],
        ]),
      ),
      [],
    )
  })

  it('members, and the stranger probe, are compared on their own', () => {
    const members = gateFindings(
      run(H2, [
        [HOOK, strict],
        [H2, gate(true, [M1, M2])],
      ]),
    )
    assert.match(members[0]!.reason, new RegExp(`members added: ${M2}`))
    const probe = gateFindings(
      run(H2, [
        [HOOK, strict],
        [H2, gate(true, [M1], false)],
      ]),
    )
    assert.match(probe[0]!.reason, /a sender in neither list is refused → taken/)
    assert.doesNotMatch(probe[0]!.reason, /members|enabled/)
  })

  it('no hook is a disabled, empty list: removing an enforcing hook is a change', () => {
    const f = gateFindings(run(null, [[HOOK, strict]]))
    assert.equal(f.length, 1)
    assert.match(
      f[0]!.reason,
      /gates senders differently from .*: the allowlist goes enabled → disabled/,
    )
  })

  it('a swapped hook whose allowlist was not read is a fact failure (fail closed)', () => {
    const r = run(H2, [[HOOK, strict]])
    assert.ok(
      r.factFailures.some((x) => new RegExp(`allowlist of hook ${H2} was not read`).test(x.reason)),
    )
  })

  it('allowlistDifferences ignores order, case and the zero placeholder', () => {
    assert.deepEqual(
      allowlistDifferences(gate(true, [M1, M2, ZeroAddress]), gate(true, [M2.toLowerCase(), M1])),
      [],
    )
  })
})

describe('DEST_BYTES_OVERHEAD_ABOVE_LEGACY: exactly 32 toward a non-MTTP pool (C-2, spec:526)', () => {
  const toward = (readsLongData: boolean) =>
    goodFacts({
      remoteLanes: new Map([
        [
          guardLaneKey({ tokenAddress: T1, remoteChainSelector: C1 }),
          knownRemote({ readsLongData }),
        ],
      ]),
    })
  const above = (r: ReturnType<typeof judge>) =>
    r.findings.filter((f) => f.check === 'DEST_BYTES_OVERHEAD_ABOVE_LEGACY')

  it('warns on a legacy lane above 32 bytes toward a pool that reads no long data', () => {
    const f = above(
      judge(inlineLane(T1, { format: 'legacy', bytes: 64 }), { facts: toward(false) }),
    )
    assert.equal(f.length, 1)
    assert.equal(f[0]!.severity, 'warning')
    assert.match(f[0]!.reason, /destBytesOverhead 64 is above the 32 bytes .* set it to 32/)
  })

  it('passes exactly 32; a remote MTTP, or a long lane, is not judged', () => {
    assert.deepEqual(
      above(judge(inlineLane(T1, { format: 'legacy', bytes: 32 }), { facts: toward(false) })),
      [],
    )
    assert.deepEqual(
      above(judge(inlineLane(T1, { format: 'legacy', bytes: 64 }), { facts: toward(true) })),
      [],
    )
    assert.deepEqual(above(judge(inlineLane(T1, { bytes: 128 }), { facts: toward(true) })), [])
    // a long lane toward a non-MTTP is the long-data error's, not this warning's
    const long = judge(inlineLane(T1, { bytes: 128 }), { facts: toward(false) })
    assert.deepEqual(above(long), [])
    assert.ok(long.errors.length > 0)
  })
})
