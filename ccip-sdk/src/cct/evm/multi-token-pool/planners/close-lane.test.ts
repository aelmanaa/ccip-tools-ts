import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { getAddress } from 'ethers'

import { CCTParamsInvalidError } from '../../../errors.ts'
import { C1, REMOTE_A, empty } from '../../pool-config-manager/projection.test.helpers.ts'
import {
  type MultiTokenPoolRecordChange,
  applyMultiTokenPoolRecordChanges,
} from '../../pool-config-manager/projection.ts'
import { laneClosureWrites, parseLaneClosure } from './close-lane.ts'

const POOL = getAddress('0x' + '91'.repeat(20))
const T1 = getAddress('0x' + 'a1'.repeat(20))
const T2 = getAddress('0x' + 'a2'.repeat(20))
const C2 = 14767482510784806043n
const C3 = 3478487238524512106n
const REMOTE_B = getAddress('0x' + 'e2'.repeat(20))

const refusedAt = (param: string) => (e: unknown) =>
  e instanceof CCTParamsInvalidError && e.context.param === param

/** A record state built from changes. */
const stateOf = (changes: MultiTokenPoolRecordChange[]) =>
  applyMultiTokenPoolRecordChanges(empty(), changes)
const assign = (t: string, p: string | null): MultiTokenPoolRecordChange => ({
  kind: 'assignPolicy',
  type: 'connection',
  tokenAddress: t,
  policyName: p,
})
const record = (c: bigint, onlySubsetTokens: boolean): MultiTokenPoolRecordChange => ({
  kind: 'setPolicyRecord',
  type: 'connection',
  record: { policyName: 'p', remoteChainSelector: c, onlySubsetTokens },
})
const subset = (c: bigint, add: string[]): MultiTokenPoolRecordChange => ({
  kind: 'updateSubsetTokens',
  policyName: 'p',
  remoteChainSelector: c,
  add,
})
const inline = (c: bigint): MultiTokenPoolRecordChange => ({
  kind: 'setInline',
  type: 'connection',
  record: { tokenAddress: T1, remoteChainSelector: c, remoteToken: REMOTE_A },
})
/** T1's resolved lanes: each chain's connection level and remote token. */
const lanes = (...ls: [bigint, 'inline' | 'policy-chain' | 'none', string | null][]) =>
  ls.map(([remoteChainSelector, level, remoteToken]) => ({
    remoteChainSelector,
    hasConnection: level !== 'none',
    level,
    remoteToken,
  }))

describe('closeMultiTokenPoolLane: the input, refused before any RPC', () => {
  it('parses the lane and the confirmed lanes', () => {
    const parsed = parseLaneClosure('op', {
      poolAddress: POOL,
      tokenAddress: T1.toLowerCase(),
      remoteChainSelector: C1,
      evm: { confirmInFlightDrained: [{ tokenAddress: T1, remoteChainSelector: C1 }] },
    })
    assert.deepEqual(parsed.lane, { tokenAddress: T1, remoteChainSelector: C1 })
    assert.ok(parsed.drained.has(`${T1}:${C1}`))
    assert.equal(parsed.remoteStopped.size, 0)
  })

  it('refuses a zero token, a bad chain, a bad confirmed lane and a Solana block', () => {
    const base = { poolAddress: POOL, tokenAddress: T1, remoteChainSelector: C1 }
    assert.throws(
      () => parseLaneClosure('op', { ...base, tokenAddress: '0x' + '00'.repeat(20) }),
      refusedAt('tokenAddress'),
    )
    for (const c of [0n, 5 as unknown as bigint])
      assert.throws(
        () => parseLaneClosure('op', { ...base, remoteChainSelector: c }),
        refusedAt('remoteChainSelector'),
      )
    assert.throws(
      () =>
        parseLaneClosure('op', {
          ...base,
          evm: { confirmClosing: [{ tokenAddress: T1, remoteChainSelector: 1 as never }] },
        }),
      refusedAt('evm.confirmClosing[0].remoteChainSelector'),
    )
    assert.throws(
      () => parseLaneClosure('op', { ...base, solana: {} as never }),
      refusedAt('solana'),
    )
  })
})

describe('closeMultiTokenPoolLane: the connection writes close that lane only', () => {
  const lane = { tokenAddress: T1, remoteChainSelector: C1 }

  it('an inline connection is removed; the policy is left alone', () => {
    const w = laneClosureWrites(
      stateOf([inline(C1), assign(T1, 'p'), record(C2, false)]),
      lane,
      lanes([C1, 'inline', REMOTE_A], [C2, 'policy-chain', REMOTE_B]),
    )
    assert.deepEqual(w, {
      policy: 'p',
      clearAssignment: false,
      others: [],
      subsets: [],
      removeInline: true,
    })
  })

  it('a subset-only record drops the token from that subset only', () => {
    const w = laneClosureWrites(
      stateOf([
        assign(T1, 'p'),
        record(C1, true),
        subset(C1, [T1, T2]),
        record(C2, true),
        subset(C2, [T1]),
      ]),
      lane,
      lanes([C1, 'policy-chain', REMOTE_A], [C2, 'policy-chain', REMOTE_B]),
    )
    assert.equal(w.clearAssignment, false)
    assert.deepEqual(w.others, [])
    assert.deepEqual(w.subsets, [{ policyName: 'p', remoteChainSelector: C1 }])
  })

  it('a record open to every token: the other policy lanes move inline, every subset drops the token, then the clear', () => {
    const w = laneClosureWrites(
      stateOf([
        assign(T1, 'p'),
        record(C1, false),
        // a subset stored while onlySubsetTokens is false still blocks the clear (TokenHasConfig)
        subset(C1, [T1]),
        record(C2, true),
        subset(C2, [T1]),
        record(C3, false),
      ]),
      lane,
      lanes(
        [C1, 'policy-chain', REMOTE_A],
        [C2, 'policy-chain', REMOTE_B],
        [C3, 'policy-chain', REMOTE_B],
      ),
    )
    assert.equal(w.clearAssignment, true)
    assert.deepEqual(w.others, [
      { tokenAddress: T1, remoteChainSelector: C2, remoteToken: REMOTE_B },
      { tokenAddress: T1, remoteChainSelector: C3, remoteToken: REMOTE_B },
    ])
    assert.deepEqual(
      w.subsets.map((s) => s.remoteChainSelector),
      [C1, C2],
    )
  })

  it('an inline lane elsewhere is not moved; a policy the lane does not use is not touched', () => {
    const w = laneClosureWrites(
      stateOf([assign(T1, 'p'), record(C1, false), inline(C2)]),
      lane,
      lanes([C1, 'policy-chain', REMOTE_A], [C2, 'inline', REMOTE_A]),
    )
    assert.deepEqual(w.others, [])
    // the policy does not serve C1 when its record is subset-only without the token
    const none = laneClosureWrites(
      stateOf([assign(T1, 'p'), record(C1, true), inline(C1)]),
      lane,
      lanes([C1, 'inline', REMOTE_A]),
    )
    assert.deepEqual(
      { clear: none.clearAssignment, subsets: none.subsets, inline: none.removeInline },
      { clear: false, subsets: [], inline: true },
    )
  })
})
