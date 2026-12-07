/**
 * S8d units (program 2h, chainlink-ccip-solana-2h 5c9cfb9): the migration ops' pure halves
 * (`convert_lane_2h` ported, the named records a batch passes, the cutover pre-flight), the binding
 * op's `finish_record` / `repaired_total` port and step parsing, and the binding planner's pure
 * rules (membership, the decimals choice, the recount, the lane-set seal), with the param refusals
 * that need no RPC.
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { type PublicKey, Keypair, TransactionInstruction } from '@solana/web3.js'
import { sha256, toUtf8Bytes } from 'ethers'

import '../../../index.ts'
import { CCTParamsInvalidError } from '../../errors.ts'
import { SolanaTokenManager } from '../index.ts'
import {
  type PoolGroupClassSourceByte,
  type PoolGroupLaneExt,
  LANE_EXT_2I_UNSET,
  poolGroupPdas,
  poolGroupRecordTableAddresses,
} from './accounts.ts'
import { GROUP, PROGRAM, SEPOLIA, chainWith, hex } from './fixtures.test.helpers.ts'
import type { PoolGroupLaneState } from './lane.ts'
import { finishCheck, parseStep } from './operations/binding.ts'
import {
  cutoverFindings,
  namedTypePolicies,
  predictLaneConversion,
} from './operations/migration.ts'
import { TRUST_REF } from './operations/parity-guards.ts'
import { computeLimitFor } from './packer.ts'
import {
  bindingMembers,
  chooseDecimals,
  laneSetHash,
  parseBinding,
  recount,
} from './planners/bind-decimals.ts'

const pool = (n: number) => hex(`0x${n.toString(16).padStart(40, '0')}`)
const remote = (n: number, flagged: boolean) => ({
  address: { address: pool(n) },
  allowLegacyPoolData: flagged,
})

describe('S8d predictLaneConversion (convert_lane_2h, groups.rs:1870-1959)', () => {
  it('(i) CONNECTION inline: inlineConnection, nothing copied', () => {
    assert.deepEqual(predictLaneConversion([pool(1)], null), {
      case: 'inlineConnection',
      copied: [],
    })
  })
  it('(ii) own pools or flagged record pools: the flagged pools not own already are copied', () => {
    const r = predictLaneConversion([pool(1)], {
      remotePools: [remote(1, true), remote(2, true), remote(3, false)],
    })
    assert.ok('case' in r)
    assert.equal(r.case, 'recordWithCopiedPools')
    assert.deepEqual(r.copied, [pool(2)])
    // own pools, nothing flagged: still case (ii), nothing copied
    assert.deepEqual(predictLaneConversion([pool(1)], { remotePools: [remote(2, false)] }), {
      case: 'recordWithCopiedPools',
      copied: [],
    })
  })
  it('(iii) no own and no flagged pools: RemotePool stays on the record; an empty record refuses', () => {
    assert.deepEqual(predictLaneConversion([], { remotePools: [remote(2, false)] }), {
      case: 'recordUnchanged',
      copied: [],
    })
    assert.deepEqual(predictLaneConversion([], { remotePools: [] }), {
      refused: 'MigrationNeedsRecordPools',
    })
  })
  it('more than 32 own pools after the copy: TooManyLaneRemotePools', () => {
    const own = Array.from({ length: 32 }, (_, i) => pool(100 + i))
    assert.deepEqual(predictLaneConversion(own, { remotePools: [remote(1, true)] }), {
      refused: 'TooManyLaneRemotePools',
    })
    assert.deepEqual(predictLaneConversion([...own, pool(1)], null), {
      refused: 'TooManyLaneRemotePools',
    })
  })
})

/** A lane tail with the given sources (slot policies as given). */
function ext(
  over: Omit<Partial<PoolGroupLaneExt>, 'typeSource'> & {
    typeSource?: Partial<PoolGroupLaneExt['typeSource']>
  } = {},
): PoolGroupLaneExt {
  const inline: PoolGroupClassSourceByte = { kind: 'inline' }
  return {
    extRevision: 1,
    trustedPoolsSource: null,
    ownPoolLegacy: 0,
    ownPoolCopied: 0,
    rateLimitProofSession: 0,
    ftfOverridePaidByLane: false,
    memberCounted: false,
    ...LANE_EXT_2I_UNSET,
    inlineHook: null,
    poolGroupAddress: GROUP.toBase58(),
    classSource: { connection: inline, fee: inline, rateLimit: inline, security: inline },
    policySlots: [null, null, null, null],
    pausedOutbound: false,
    pausedInbound: false,
    poolDataFormat: 'long',
    ccvEpoch: 0n,
    groupDriven: false,
    memberIndex: 0,
    uid: null,
    ccvPending: null,
    ...over,
    typeSource: {
      connection: inline,
      remotePool: inline,
      rateLimit: inline,
      fee: inline,
      destOverhead: inline,
      security: inline,
      ...over.typeSource,
    },
  }
}

const P1 = Keypair.generate().publicKey.toBase58()
const P2 = Keypair.generate().publicKey.toBase58()
const slot = (s: 0 | 1 | 2 | 3) => ({ kind: 'policy' as const, slot: s })

describe('S8d migrate_lanes: the named records a lane passes (check_lanes #5, #7)', () => {
  it('every policy a type source names, each once; trust slots are not type sources', () => {
    const e = ext({
      policySlots: [P1, P2, null, null],
      typeSource: { connection: slot(0), remotePool: slot(0), fee: slot(1), rateLimit: slot(1) },
      trustedPoolsSource: slot(1),
    })
    assert.deepEqual(namedTypePolicies(e), [P1, P2])
    assert.deepEqual(namedTypePolicies(ext()), [])
  })
})

/** A lane state for the pure rules: its key, tail and mint decimals. */
function state(mint: PublicKey, e: PoolGroupLaneExt, decimals = 9): PoolGroupLaneState {
  return {
    program: PROGRAM,
    mint,
    selector: SEPOLIA,
    ext: e,
    named: new Map(),
    token: { decimals, pause: null },
    ftfOverride: 'governed',
  } as Partial<PoolGroupLaneState> as PoolGroupLaneState
}

describe('S8d binding planner: membership mirrors target_refs (binding.rs:98-130)', () => {
  const a = Keypair.generate().publicKey
  const b = Keypair.generate().publicKey
  const c = Keypair.generate().publicKey
  const states = [
    state(a, ext({ typeSource: { rateLimit: { kind: 'default' } } })),
    // linked, nothing from the group record: still a member of the group target
    state(b, ext({})),
    // a named policy by its trust slot only (RemotePool inline, revision 1)
    state(c, ext({ policySlots: [P1, null, null, null], trustedPoolsSource: slot(0) })),
    // another group's lane: never a member
    state(Keypair.generate().publicKey, ext({ poolGroupAddress: P2 })),
  ]
  it('the group target counts every linked lane of the group', () => {
    assert.deepEqual(
      bindingMembers(states, GROUP.toBase58(), null).map((m) => m.tokenAddress),
      [a, b, c].map((k) => k.toBase58()),
    )
  })
  it('a named target counts the lanes referencing it, the trust slot included', () => {
    const members = bindingMembers(states, GROUP.toBase58(), P1)
    assert.deepEqual(
      members.map((m) => [m.tokenAddress, m.refs]),
      [[c.toBase58(), TRUST_REF]],
    )
  })
  it('a revision-0 lane counts by its derived bytes (no trust ref)', () => {
    const rev0 = state(
      a,
      ext({
        extRevision: 0,
        policySlots: [P1, null, null, null],
        trustedPoolsSource: slot(0),
        typeSource: { rateLimit: slot(0) },
      }),
    )
    const [m] = bindingMembers([rev0], GROUP.toBase58(), P1)
    assert.ok(m)
    assert.equal(m.refs & TRUST_REF, 0)
    assert.notEqual(m.refs, 0)
  })
})

describe('S8d binding planner: decimals, recount, the lane-set seal', () => {
  const lane = (decimals: number, refs: number) => ({
    tokenAddress: Keypair.generate().publicKey.toBase58(),
    remoteChainSelector: SEPOLIA,
    refs,
    decimals,
    revision: 1,
    proofSession: 0,
  })
  const RL = 1 << 2
  it('chooseDecimals: uniform drawing lanes infer it; mixed need it; lanes not drawing do not count', () => {
    assert.equal(chooseDecimals([lane(9, RL), lane(9, RL), lane(6, 0)], undefined).decimals, 9)
    const mixed = chooseDecimals([lane(9, RL), lane(6, RL)], undefined)
    assert.equal(mixed.decimals, null)
    assert.deepEqual(mixed.values, [6, 9])
    assert.equal(chooseDecimals([lane(9, RL), lane(6, RL)], 9).decimals, 9)
    assert.equal(chooseDecimals([], undefined).decimals, null)
  })
  it('recount (N4 d, raise only): found > stored is the repair, found < stored blocks', () => {
    const found = new Map([
      [1n, 3],
      [2n, 1],
      [3n, 2],
    ])
    const r = recount(found, [
      { remoteChainSelector: 1n, total: 3 },
      { remoteChainSelector: 2n, total: 2 },
      { remoteChainSelector: 3n, total: 1 },
      { remoteChainSelector: 4n, total: 0 },
    ])
    assert.deepEqual(r.up, [3n])
    assert.deepEqual(r.down, [{ remoteChainSelector: 2n, total: 2, found: 1 }])
  })
  it('laneSetHash: order-independent, changes with the set', () => {
    const x = lane(9, RL)
    const y = lane(9, RL)
    assert.equal(laneSetHash([x, y]), laneSetHash([y, x]))
    assert.notEqual(laneSetHash([x]), laneSetHash([x, y]))
  })
})

describe('S8d finish_record (binding.rs): proved = total; the owner repair only raises', () => {
  const rec = (session: number, proved: number, total: number, stranded = 0) => ({
    remoteChainSelector: BigInt(total + proved),
    version: 2,
    session,
    proved,
    stranded,
    total,
  })
  it('complete, incomplete, and counters of another session counting zero', () => {
    assert.deepEqual(finishCheck([rec(5, 2, 2), rec(0, 0, 0)], 5, false).incomplete, [])
    assert.equal(finishCheck([rec(5, 1, 2)], 5, false).incomplete.length, 1)
    // a record proved in an older session counts zero
    assert.equal(finishCheck([rec(4, 2, 2)], 5, false).incomplete.length, 1)
  })
  it('acceptProved raises a total below the lanes proved, never lowers one', () => {
    const up = finishCheck([rec(5, 3, 2)], 5, true)
    assert.equal(up.repaired.length, 1)
    assert.deepEqual(up.incomplete, [])
    const down = finishCheck([rec(5, 1, 2)], 5, true)
    assert.equal(down.repaired.length, 0)
    assert.equal(down.incomplete.length, 1)
    assert.equal(finishCheck([rec(5, 2, 2)], 5, false).repaired.length, 0)
  })
  it('stranded lanes count only in this session', () => {
    assert.equal(finishCheck([rec(5, 2, 2, 1), rec(4, 1, 1, 3)], 5, false).stranded, 1)
  })
})

describe('S8d cutover pre-flight (cutoverFindings)', () => {
  const a = Keypair.generate().publicKey
  const b = Keypair.generate().publicKey
  it('revision-0 lanes, unbound targets with drawing lanes; a target no lane draws from only warns', () => {
    const states = [
      state(a, ext({ extRevision: 0, typeSource: { rateLimit: { kind: 'default' } } })),
      state(
        b,
        ext({
          policySlots: [P1, null, null, null],
          typeSource: { rateLimit: slot(0) },
        }),
      ),
    ]
    const found = cutoverFindings(states, false, [
      { id: 0, address: P1, bound: false },
      { id: 1, address: P2, bound: false },
    ])
    assert.deepEqual(
      found.revisionZeroLanes.map((l) => l.tokenAddress),
      [a.toBase58()],
    )
    assert.deepEqual(found.unboundTargets, ['group', { policyId: 0 }])
    assert.equal(found.warnings.length, 1)
    assert.match(found.warnings[0]!.reason, /policy:1 is unbound and no lane draws from it/)
    // bound targets: nothing
    const bound = cutoverFindings(states.slice(1), true, [{ id: 0, address: P1, bound: true }])
    assert.deepEqual(bound.unboundTargets, [])
    assert.deepEqual(bound.revisionZeroLanes, [])
  })
})

describe('S8d param refusals before any RPC', () => {
  const cct = SolanaTokenManager.fromChain(chainWith(new Map()))
  const ref = { poolProgramAddress: PROGRAM.toBase58(), poolGroupAddress: GROUP.toBase58() }
  const payer = Keypair.generate().publicKey.toBase58()
  const isParam = (param: string) => (e: unknown) =>
    e instanceof CCTParamsInvalidError && e.context.param === param
  it('the cutover needs cutover: true and confirmIrreversible: true', async () => {
    await assert.rejects(
      cct.generateUnsignedSetPoolGroupParityCutover({
        ...ref,
        payer,
        ...({ cutover: false, confirmIrreversible: true } as unknown as {
          cutover: true
          confirmIrreversible: true
        }),
      }),
      isParam('cutover'),
    )
    await assert.rejects(
      cct.generateUnsignedSetPoolGroupParityCutover({
        ...ref,
        payer,
        ...({ cutover: true } as unknown as { cutover: true; confirmIrreversible: true }),
      }),
      isParam('confirmIrreversible'),
    )
  })
  it('binding steps: decimals in range, stranded lanes need confirmFailClosed', () => {
    assert.throws(() => parseStep('op', { kind: 'begin', decimals: 256 }), isParam('step.decimals'))
    assert.throws(() => parseStep('op', { kind: 'nope' }), isParam('step.kind'))
    assert.throws(
      () =>
        parseStep('op', {
          kind: 'finish',
          strandedLanes: [{ tokenAddress: payer, remoteChainSelector: SEPOLIA }],
        }),
      isParam('step.confirmFailClosed'),
    )
    assert.deepEqual(parseStep('op', { kind: 'begin', decimals: 6 }), {
      kind: 'begin',
      decimals: 6,
      force: false,
    })
  })
  it('the binding planner: force only with confirmFailClosed', () => {
    assert.throws(
      () =>
        parseBinding({
          ...ref,
          payer,
          force: { strandedLanes: [] } as unknown as {
            strandedLanes: []
            confirmFailClosed: true
          },
        }),
      isParam('force.confirmFailClosed'),
    )
    const { parsed } = parseBinding({ ...ref, payer, decimals: 6, policyId: 2 })
    assert.equal(parsed.decimals, 6)
    assert.equal(parsed.policyId, 2)
    assert.equal(parsed.lanesPerTransaction, 10)
  })
  it('migrate lanes and records: lanesPerTransaction and policyIds validated', async () => {
    await assert.rejects(
      cct.generateUnsignedMigratePoolGroupLanes({
        ...ref,
        payer,
        remoteChainSelector: SEPOLIA,
        lanesPerTransaction: 0,
      }),
      isParam('lanesPerTransaction'),
    )
    await assert.rejects(
      cct.generateUnsignedMigratePoolGroupRecords({ ...ref, payer, policyIds: [-1] }),
      isParam('policyIds[0]'),
    )
  })
})

describe('S8d §2.6: the compute floor of whole-set writers and the record table', () => {
  const ix = (name: string) =>
    new TransactionInstruction({
      programId: PROGRAM,
      keys: [],
      data: Buffer.from(sha256(toUtf8Bytes(`global:${name}`)).slice(2, 18), 'hex'),
    })
  it('a simulated 205k Finish gets at least 255k; other writes 1.1 × the simulation', () => {
    assert.equal(computeLimitFor([ix('set_rate_limit_decimals')], 205_000), 255_000)
    assert.equal(computeLimitFor([ix('set_parity_cutover')], 600_000), Math.ceil(600_000 * 1.1))
    assert.equal(computeLimitFor([ix('migrate_lanes')], 205_000), Math.ceil(205_000 * 1.1))
    assert.equal(computeLimitFor([ix('set_rate_limit_decimals')], 1_390_000), 1_400_000)
  })
  it('poolGroupRecordTableAddresses: group, chain records, policies and records, registry (S9a), event authority, program', () => {
    const keys = poolGroupRecordTableAddresses(
      PROGRAM,
      GROUP,
      [1n, 2n],
      [{ policyId: 0, selectors: [1n] }],
    )
    assert.equal(keys.length, 1 + 2 + 2 + 1 + 1 + 1)
    assert.ok(keys.at(-3)!.equals(poolGroupPdas.groupRegistry(PROGRAM, GROUP)))
    assert.ok(keys[0]!.equals(GROUP))
    assert.ok(keys.at(-1)!.equals(PROGRAM))
  })
})
