/**
 * The shared planner engine's rules, next to the engine so either family's CI catches a change
 * (E10 review M6): pending steps, ready selection, stable chunks and the unpause rule.
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  planStep,
  resolveActor,
  selectReady,
  stableChunks,
  unpauseDecision,
} from './multi-token-pool-plan-engine.ts'
import { multiTokenPoolRoleSets } from './multi-token-pool.ts'

const step = (
  id: string,
  o: { writeSet?: string[]; dependsOn?: string[]; inputs?: Record<string, unknown> } = {},
) =>
  planStep({
    id,
    name: 'x',
    operation: 'op',
    summary: id,
    inputs: o.inputs ?? { id },
    writeSet: o.writeSet ?? [`key:${id}`],
    guardReads: [],
    signer: { kind: 'anyone' },
    ...(o.dependsOn && { dependsOn: o.dependsOn }),
  })

describe('engine: ready selection', () => {
  it('never re-proposes a pending step, and a pending step still holds its resources (E2)', () => {
    const a = step('a', { writeSet: ['k'] })
    const b = step('b', { writeSet: ['k'] })
    const c = step('c')
    const r = selectReady([a, b, c], { pendingStepHashes: { a: a.inputsHash }, maxReadySteps: 20 })
    assert.deepEqual(r.pendingSteps, ['a'])
    // a step with no write keys conflicts with nothing: only the pending rule keeps it out
    const quiet = step('q', { writeSet: [] })
    assert.deepEqual(
      selectReady([quiet], { pendingStepHashes: { q: quiet.inputsHash }, maxReadySteps: 20 }).ready,
      [],
    )
    // a is proposed already; b writes what a writes, so it waits for a to land
    assert.deepEqual(
      r.ready.map((s) => s.id),
      ['c'],
    )
  })

  it('reports a pending step whose inputs changed as stale, and does not re-propose it', () => {
    const a = step('a', { inputs: { v: 2 } })
    const r = selectReady([a], { pendingStepHashes: { a: '0xold' }, maxReadySteps: 20 })
    assert.deepEqual(r.ready, [])
    assert.deepEqual(
      r.stalePendingSteps.map((s) => s.id),
      ['a'],
    )
  })

  it('waits for dependencies, separates conflicts, and caps the wave', () => {
    const a = step('a', { writeSet: ['k'] })
    const b = step('b', { writeSet: ['k'] })
    const c = step('c', { dependsOn: ['a'] })
    const d = step('d')
    const r = selectReady([a, b, c, d], { maxReadySteps: 1 })
    assert.deepEqual(
      r.ready.map((s) => s.id),
      ['a'],
    )
    assert.equal(r.moreReady, 1)
  })
})

describe('engine: stable chunks', () => {
  it("keeps a chunk's key when its first items land: the key is the chunk's, not the remaining set's (E5)", () => {
    const items = ['a', 'b', 'c', 'd', 'e']
    const all = stableChunks(
      items,
      2,
      () => true,
      (x) => x,
    )
    assert.deepEqual(
      all.chunks.map((c) => c.key),
      ['a', 'c', 'e'],
    )
    // 'a' landed: its chunk keeps key 'a' for 'b'; the others are unchanged
    const later = stableChunks(
      items,
      2,
      (x) => x !== 'a',
      (x) => x,
    )
    assert.deepEqual(
      later.chunks.map((c) => [c.key, c.items]),
      [
        ['a', ['b']],
        ['c', ['c', 'd']],
        ['e', ['e']],
      ],
    )
    // a fully landed chunk drops out, and later chunks keep their keys
    const done = stableChunks(
      items,
      2,
      (x) => x !== 'a' && x !== 'b',
      (x) => x,
    )
    assert.deepEqual(
      done.chunks.map((c) => c.key),
      ['c', 'e'],
    )
    assert.equal(done.chunkKeyOf.get('b'), 'a')
  })
})

describe('engine: the unpause rule', () => {
  const base = { pauseStepIds: ['p'], unpauseStepId: 'u', what: 'x' }
  it('lifts a pause still planned in this plan, after it', () => {
    const d = unpauseDecision({ ...base, pausePlanned: ['p'], landed: new Set() })
    assert.deepEqual(d, { lift: true, dependsOn: ['p'] })
  })
  it('lifts a pause this run landed only while the chain still holds it as set', () => {
    assert.equal(
      unpauseDecision({ ...base, pausePlanned: [], landed: new Set(['p']), onChain: { ok: true } })
        .lift,
      true,
    )
    assert.equal(
      unpauseDecision({
        ...base,
        pausePlanned: [],
        landed: new Set(['p']),
        onChain: { ok: false, reason: 'lifted by someone' },
      }).lift,
      false,
    )
  })
  it('never lifts a pause this run did not land, or one it already lifted', () => {
    assert.equal(unpauseDecision({ ...base, pausePlanned: [], landed: new Set() }).lift, false)
    assert.equal(
      unpauseDecision({ ...base, pausePlanned: [], landed: new Set(['p', 'u']) }).lift,
      false,
    )
  })
})

describe('engine: typed role sets (S10a F7)', () => {
  const anyOf = ['CONFIG_ROLE', 'CONNECTION_ROLE+REMOTE_POOL_ROLE']
  const signer = { kind: 'pool-group-role' as const, anyOf }

  it('planStep adds roleSets, the typed anyOf; anyOf stays as it was', () => {
    const s = planStep({
      id: 'a',
      name: 'x',
      operation: 'op',
      summary: 'a',
      inputs: {},
      writeSet: [],
      guardReads: [],
      signer,
    })
    assert.deepEqual(s.signer.anyOf, anyOf)
    assert.deepEqual(s.signer.roleSets, [['CONFIG_ROLE'], ['CONNECTION_ROLE', 'REMOTE_POOL_ROLE']])
    // a signer without anyOf gets none
    assert.equal(step('b').signer.roleSets, undefined)
  })

  it('an entry with a part that is no MTTP role is left out', () => {
    assert.deepEqual(multiTokenPoolRoleSets(['CONFIG_ROLE+OWNER', 'PAUSER_ROLE']), [
      ['PAUSER_ROLE'],
    ])
  })

  it('an actor matcher with roles matches a role set exactly, in any order', () => {
    const typed = { ...signer, roleSets: multiTokenPoolRoleSets(anyOf) }
    const pick = (roles: Parameters<typeof resolveActor>[0]) =>
      resolveActor(roles, typed, 'fallback')
    assert.equal(
      pick([
        {
          kind: 'pool-group-role',
          roles: ['REMOTE_POOL_ROLE', 'CONNECTION_ROLE'],
          address: 'pair',
        },
      ]),
      'pair',
    )
    assert.equal(
      pick([{ kind: 'pool-group-role', roles: ['CONNECTION_ROLE'], address: 'one' }]),
      'fallback',
    )
    assert.equal(pick([{ kind: 'pool-group-role', roles: ['CONFIG_ROLE'], address: 'cfg' }]), 'cfg')
    // a signer built before roleSets existed is matched through its anyOf
    assert.equal(
      resolveActor(
        [
          {
            kind: 'pool-group-role',
            roles: ['REMOTE_POOL_ROLE', 'CONNECTION_ROLE'],
            address: 'pair',
          },
        ],
        signer,
        'fallback',
      ),
      'pair',
    )
  })
})
