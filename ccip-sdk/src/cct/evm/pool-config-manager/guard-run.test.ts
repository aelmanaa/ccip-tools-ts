/**
 * The pure parts of the guard framework: snapshot checks, the sealed guard options, and the
 * attestation rules. The framework end to end runs live in `guard-run.integration.test.ts`.
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { getAddress, isError, makeError } from 'ethers'

import { sealMultiTokenPoolSnapshot } from '../../canonical.ts'
import { CCTParamsInvalidError, CCTStateChangedError } from '../../errors.ts'
import {
  MAX_ATTESTATION_SECONDS,
  assertSnapshotHolds,
  attestationRefusal,
  remoteChainOf,
} from '../../multi-token-pool-guard-core.ts'
import type { MultiTokenPoolRemoteAttestation } from '../../multi-token-pool.ts'
import {
  guardOptionsOf,
  isPauseOn,
  noPolicyEngine,
  readTransitionInboundStops,
  unservedPauseFindings,
} from './guard-run.ts'

const OP = 'applyMultiTokenPoolInlineFeeConfigUpdates'
const T = getAddress('0x' + 'a1'.repeat(20))
const snapshot = sealMultiTokenPoolSnapshot({
  observedAt: 100n,
  operation: OP,
  expected: { 'fee.bps': 5, 'guard.options': {} },
  guardInputsHash: '0x' + '11'.repeat(32),
  calldataHash: '0x' + '22'.repeat(32),
})
const current = {
  calldataHash: snapshot.calldataHash,
  guardInputsHash: snapshot.guardInputsHash,
  expected: snapshot.expected,
}

describe('snapshot checks (cct/evm pool-config-manager)', () => {
  it('holds when nothing moved', () => {
    assert.doesNotThrow(() => assertSnapshotHolds(OP, snapshot, current))
  })

  it("refuses another op's snapshot, and one for other calldata, as a caller mistake", () => {
    assert.throws(
      () => assertSnapshotHolds('applyMultiTokenPoolFeePolicyConfigUpdates', snapshot, current),
      (e: unknown) => e instanceof CCTParamsInvalidError && /was built by/.test(e.message),
    )
    assert.throws(
      () => assertSnapshotHolds(OP, snapshot, { ...current, calldataHash: '0x' + '33'.repeat(32) }),
      (e: unknown) => e instanceof CCTParamsInvalidError && /other calldata/.test(e.message),
    )
  })

  it('lists every moved value and the moved guard inputs, as a state change', () => {
    assert.throws(
      () =>
        assertSnapshotHolds(OP, snapshot, {
          ...current,
          expected: { ...current.expected, 'fee.bps': 6 },
          guardInputsHash: '0x' + '44'.repeat(32),
        }),
      (e: unknown) =>
        e instanceof CCTStateChangedError &&
        !e.isTransient &&
        JSON.stringify((e.context.changed as { path: string }[]).map((c) => c.path)) ===
          JSON.stringify(['fee.bps', 'guardInputsHash']),
    )
  })

  it('seals guard options in a stable shape, defaults dropped', () => {
    assert.deepEqual(guardOptionsOf({}), {})
    const a = guardOptionsOf({
      confirmClosing: [
        { tokenAddress: T.toLowerCase(), remoteChainSelector: 2n },
        { tokenAddress: T, remoteChainSelector: 1n },
      ],
      migrationWindowChains: [3n, 1n],
      allowDroppingDefaultCCVs: false,
    })
    assert.deepEqual(a, {
      confirmClosing: [
        { tokenAddress: T, remoteChainSelector: 1n },
        { tokenAddress: T, remoteChainSelector: 2n },
      ],
      migrationWindowChains: [1n, 3n],
    })
  })

  it('M16: seals confirmSecurityChanges and confirmInboundDrained, checksummed and sorted', () => {
    const lanes = [
      { tokenAddress: T.toLowerCase(), remoteChainSelector: 2n },
      { tokenAddress: T, remoteChainSelector: 1n },
    ]
    const sorted = [
      { tokenAddress: T, remoteChainSelector: 1n },
      { tokenAddress: T, remoteChainSelector: 2n },
    ]
    assert.deepEqual(
      guardOptionsOf({ confirmSecurityChanges: lanes, confirmInboundDrained: lanes }),
      { confirmInboundDrained: sorted, confirmSecurityChanges: sorted },
    )
  })
})

describe('remote attestations (cct/evm pool-config-manager)', () => {
  // an unknown selector: a family the SDK cannot read, where attestations apply
  const UNKNOWN_FAMILY = 1n << 63n
  const att = (
    o: Partial<MultiTokenPoolRemoteAttestation> = {},
  ): MultiTokenPoolRemoteAttestation => ({
    remoteChainSelector: UNKNOWN_FAMILY,
    remoteToken: '0x01',
    remotePoolAddress: '0x02',
    acceptsLongPoolData: true,
    attestedAt: 1_000n,
    validUntil: 1_000n + 3_600n,
    reason: 'checked by ops',
    ...o,
  })

  it('accepts a fresh attestation for a family the SDK cannot read', () => {
    assert.equal(attestationRefusal(att(), { now: 2_000n }), undefined)
  })

  it('refuses EVM and Solana remotes, expired or over-long ones, and live-making checks', () => {
    assert.match(
      attestationRefusal(att({ remoteChainSelector: 16015286601757825753n }), { now: 2_000n })!,
      /EVM/,
    )
    assert.match(
      attestationRefusal(att({ remoteChainSelector: 16423721717087811551n }), { now: 2_000n })!,
      /SVM|Solana/i,
    )
    assert.match(attestationRefusal(att(), { now: 10_000n })!, /expired/)
    assert.match(
      attestationRefusal(att({ validUntil: 1_000n + MAX_ATTESTATION_SECONDS + 1n }), {
        now: 2_000n,
      })!,
      /24 hours/,
    )
    assert.match(attestationRefusal(att(), { now: 2_000n, makesLive: true })!, /live/)
    assert.match(
      attestationRefusal(att({ attestedAt: 5_000n, validUntil: 6_000n }), { now: 2_000n })!,
      /future/,
    )
  })
})

describe('getChain failures (cct/evm pool-config-manager)', () => {
  const FUJI = 14767482510784806043n

  it('keeps a "no RPC for that chain" rejection as the cause, failing closed', async () => {
    const noRpc = new CCTParamsInvalidError('app', 'getChain', `no RPC for ${FUJI}`)
    const fact = await remoteChainOf({ getChain: () => Promise.reject(noRpc) }, FUJI)
    assert.ok('status' in fact)
    assert.equal(fact.status, 'unknown')
    assert.equal(fact.cause, noRpc)
  })

  it('keeps a transient transport failure as the cause, so the caller can retry', async () => {
    // the shape ethers gives a request timeout
    const timeout = Object.assign(new Error('request timeout'), { code: 'TIMEOUT' })
    const fact = await remoteChainOf({ getChain: () => Promise.reject(timeout) }, FUJI)
    assert.ok('status' in fact)
    assert.ok(isError(fact.cause, 'TIMEOUT'))
  })
})

describe('readTransitionInboundStops (A31)', () => {
  it('reads an unreadable remote as live, and only confirmed inbound lanes', async () => {
    const T = getAddress('0x' + 'a1'.repeat(20))
    const SEP = 16015286601757825753n
    const FUJI = 14767482510784806043n
    const chain = { network: { chainSelector: SEP } } as never
    const lane = (tokenAddress: string) =>
      ({
        tokenAddress,
        remoteChainSelector: FUJI,
        connection: {
          hasConnection: true,
          remoteToken: getAddress('0x' + 'b1'.repeat(20)),
          remotePools: [{ address: getAddress('0x' + 'c1'.repeat(20)) }],
        },
      }) as never
    const other = getAddress('0x' + 'a2'.repeat(20))
    // an EVM remote with no getChain cannot be read: not stopped
    const stops = await readTransitionInboundStops(
      chain,
      {
        confirmProviderTransition: [
          { tokenAddress: T, remoteChainSelector: FUJI, directions: ['inbound'] },
          { tokenAddress: other, remoteChainSelector: FUJI, directions: ['outbound'] },
        ],
      },
      [lane(T), lane(other)],
    )
    assert.deepEqual([...stops.values()], [false])
    assert.equal(stops.size, 1)
  })
})

describe('D7 (M15): only a pause set is a pause', () => {
  it('an unpause, or a flag cleared, never counts as a pause', () => {
    const T = '0x' + '7a'.repeat(20)
    assert.equal(isPauseOn({ kind: 'setGlobalPause', paused: true }), true)
    assert.equal(isPauseOn({ kind: 'setGlobalPause', paused: false }), false)
    assert.equal(isPauseOn({ kind: 'setTokenPause', tokenAddress: T, outbound: true }), true)
    assert.equal(
      isPauseOn({ kind: 'setTokenPause', tokenAddress: T, outbound: false, inbound: false }),
      false,
    )
    assert.equal(isPauseOn({ kind: 'setChainPause', remoteChainSelector: 1n, inbound: true }), true)
    assert.equal(
      isPauseOn({ kind: 'setChainPause', remoteChainSelector: 1n, outbound: false }),
      false,
    )
  })
})

describe('D8 (P1 review minor 4): a hook with no engine', () => {
  it('a missing getter or no code means no engine; any other failure propagates', () => {
    assert.equal(noPolicyEngine(makeError('reverted', 'CALL_EXCEPTION')), true)
    assert.equal(noPolicyEngine(makeError('could not decode result data', 'BAD_DATA')), true)
    assert.equal(noPolicyEngine(makeError('timeout', 'TIMEOUT')), false)
    assert.equal(noPolicyEngine(new Error('boom')), false)
  })
})

describe('D7 (P1 review minor 10): what a pause stops', () => {
  const PCM = getAddress('0x' + 'aa'.repeat(20))
  const T = getAddress('0x' + '7a'.repeat(20))
  const OTHER_POOL = getAddress('0x' + 'bb'.repeat(20))
  it('a pause on a PCM that stores no token warns once', () => {
    const r = unservedPauseFindings(PCM, [], undefined)
    assert.equal(r.length, 1)
    assert.match(r[0]!.reason, /stores no token/)
  })
  it('a token routed to another PCM or nowhere warns; a served one does not; a failed read is silent', () => {
    const entries = new Map([
      [T, { pool: OTHER_POOL, administrator: null, pendingAdministrator: null }],
    ])
    assert.equal(
      unservedPauseFindings(PCM, [T], { entries, diverged: [{ token: T, pool: OTHER_POOL }] })
        .length,
      1,
    )
    assert.deepEqual(unservedPauseFindings(PCM, [T], { entries, diverged: [] }), [])
    const nowhere = new Map([[T, { pool: null, administrator: null, pendingAdministrator: null }]])
    assert.match(
      unservedPauseFindings(PCM, [T], { entries: nowhere, diverged: [] })[0]!.reason,
      /names no pool/,
    )
    assert.deepEqual(unservedPauseFindings(PCM, [T], undefined), [])
  })
})
