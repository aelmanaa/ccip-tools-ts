/**
 * S8f units: the 2h migration planner's expansion over a mocked pre-flight status (review S8e M1,
 * M2, M3, minors 3-5), and the S8d review minors left without a test (m10, m11). S8g: review S8f
 * MA1 (one seal per repair transaction, the union of landed seals, the run-scoped reset, the
 * missed-refill warning) and minors m1-m3.
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { BN } from '@coral-xyz/anchor'
import { Keypair } from '@solana/web3.js'

import '../../../index.ts'
import { CCIPLaneConfigIncompleteError } from '../../../errors/index.ts'
import { networkInfo } from '../../../networks.ts'
import { GROUP, PROGRAM, SEPOLIA } from './fixtures.test.helpers.ts'
import { parityMigrationFollowUps } from './operations/migration.ts'
import { flooredToZero } from './planners/bind-decimals.ts'
import type { PlannerContext } from './planners/context.ts'
import {
  expandGroup,
  parseParity,
  postCheckProblems,
  sealRepair,
  unsealRepair,
  wholeSetWriterRemains,
} from './planners/parity-migration.ts'
import { ftfBucketsEmpty } from './planners/parity-status.ts'
import type { PoolGroupParityStatus } from './planners/types.ts'

const silent = { debug() {}, info() {}, warn() {}, error() {} }
const G = GROUP.toBase58()
const PAYER = Keypair.generate().publicKey.toBase58()
const mint = () => Keypair.generate().publicKey.toBase58()
const key = (tokenAddress: string) => ({ tokenAddress, remoteChainSelector: SEPOLIA })

/** A 2h status of one migrated, bound, not cut-over group with no list items. */
function statusOf(over: Partial<PoolGroupParityStatus> = {}): PoolGroupParityStatus {
  return {
    poolProgramAddress: PROGRAM.toBase58(),
    parity2h: true,
    observedAt: 1n,
    groups: [
      {
        poolGroupAddress: G,
        version: 3,
        owner: PAYER,
        parityCutover: false,
        rateLimitDecimals: 9,
        bindingSession: null,
      },
    ],
    records: [{ poolGroupAddress: G, policyId: null, remoteChainSelector: SEPOLIA, version: 2 }],
    policies: [],
    flaggedRecords: [],
    stateSlack: [],
    ownPoolsOverflow: [],
    decimalsPerTarget: [],
    onboardingFrozen: [],
    laneTotalDrift: [],
    emptyRemotePoolRecords: [],
    overheadDrift: [],
    ftfRepair: [],
    ftfRefill: [],
    failClosedAfterMigration: [],
    failClosedRecords: [],
    legacyRecords: [],
    revisionZeroLanes: [],
    unreadableLanes: [],
    extend: null,
    blockers: [],
    ...over,
  }
}

/** A planner context with no RPC behind it (the paths tested here read none). */
function contextOf(landed: string[] = []): PlannerContext {
  // a test double: only the fields the expansion reads
  const chain = {
    connection: {
      getProgramAccounts: () => Promise.reject(new Error('no RPC in units')),
    },
    logger: silent,
    network: networkInfo('solana-devnet'),
  } as unknown as PlannerContext['chain']
  return {
    operation: 'migratePoolGroupToParity',
    chain,
    ref: { program: PROGRAM, group: GROUP },
    payer: PAYER,
    actor: PAYER,
    landed: new Set(landed),
    runId: 'run',
    squads: false,
  }
}

async function expand(
  status: PoolGroupParityStatus,
  params: Record<string, unknown> = {},
  landed: string[] = [],
) {
  const { parsed } = parseParity({
    poolProgramAddress: PROGRAM.toBase58(),
    payer: PAYER,
    ...params,
  })
  const ctx = contextOf(landed)
  return expandGroup(ctx, ctx, parsed, status, status.groups[0]!)
}

describe('S8f: the migration expansion over a mocked status', () => {
  it('review S8e M1: one clear per flagged record; a record a revision-0 lane reads is skipped with a finding, the other cleared', async () => {
    const [l0, l1] = [mint(), mint()]
    const status = statusOf({
      groups: [{ ...statusOf().groups[0]!, parityCutover: true }],
      records: [
        { poolGroupAddress: G, policyId: null, remoteChainSelector: SEPOLIA, version: 2 },
        { poolGroupAddress: G, policyId: 3, remoteChainSelector: SEPOLIA, version: 2 },
      ],
      policies: [
        {
          poolGroupAddress: G,
          policyId: 3,
          version: 2,
          recordTypes: ['connection'],
          rateLimitDecimals: null,
        },
      ],
      flaggedRecords: [
        {
          poolGroupAddress: G,
          policyId: null,
          remoteChainSelector: SEPOLIA,
          pools: ['0x01'],
          lanes: [key(l0)],
        },
        {
          poolGroupAddress: G,
          policyId: 3,
          remoteChainSelector: SEPOLIA,
          pools: ['0x02'],
          lanes: [key(l1)],
        },
      ],
      revisionZeroLanes: [{ ...key(l0), poolGroupAddress: G, groupDriven: false }],
      // l0 stays at revision 0: it would fail closed once migrated and is not acknowledged
      failClosedAfterMigration: [
        {
          ...key(l0),
          poolGroupAddress: G,
          reason: 'DestOverheadNotFound',
          fix: 'set gas',
          code: 'DestOverheadNotFound',
        },
      ],
    })
    const out = await expand(status, {
      cutover: true,
      confirmIrreversible: true,
      acknowledge: { cutover: { [G]: { revisionZeroLanes: [key(l0)] } } },
    })
    assert.equal(out.block, undefined)
    const clears = out.specs.filter((s) => s.step.name === 'clearPoolGroupRecordLegacyPools')
    assert.equal(clears.length, 1)
    assert.match(clears[0]!.step.id, /clearPoolGroupRecordLegacyPools\/3\//)
    assert.equal(clears[0]!.step.inputs.policyId, 3)
    assert.equal(clears[0]!.step.inputs.remoteChainSelector, SEPOLIA)
    const skip = out.findings.find((f) => /skips the group's chain record/.test(f.reason))
    assert.ok(skip)
    assert.match(skip.reason, new RegExp(l0))
  })

  it('review S8e M2: the repair seals its lane set in its id; a new-context resume refills exactly it, never the other drawing lanes', async () => {
    const [a, b, other] = [mint(), mint(), mint()]
    const drawing = {
      poolGroupAddress: G,
      target: 'group' as const,
      bound: 9,
      lanes: [a, b, other].map((m) => ({ ...key(m), decimals: 9 })),
      values: [9],
      uniform: true,
    }
    const first = await expand(
      statusOf({
        decimalsPerTarget: [drawing],
        ftfRepair: [a, b].map((m) => ({
          ...key(m),
          poolGroupAddress: G,
          action: 'create' as const,
        })),
      }),
    )
    const repair = first.specs.find((s) => s.step.name === 'initPoolGroupLaneFtfBuckets')!
    const drawingOrder = [a, b, other].sort((x, y) => x.localeCompare(y))
    assert.ok(repair.step.id.endsWith(`/${sealRepair([a, b], drawingOrder, SEPOLIA)}`))
    assert.deepEqual(
      unsealRepair(sealRepair([a, b], drawingOrder, SEPOLIA), drawingOrder, SEPOLIA),
      [a, b].sort((x, y) => drawingOrder.indexOf(x) - drawingOrder.indexOf(y)),
    )
    const reset = first.specs.find((s) => s.step.name === 'resetPoolGroupLaneBuckets')!
    assert.deepEqual(reset.step.inputs.tokenAddresses, [a, b])
    assert.deepEqual(reset.step.dependsOn, [repair.step.id])

    // a fresh process: the repair landed (its id passed back); `other` draws RATE_LIMIT from the
    // record too, and its governed override is empty (2g emptied it): it is never refilled
    const resumed = await expand(
      statusOf({
        decimalsPerTarget: [drawing],
        ftfRefill: [a, b, other].map((m) => ({ ...key(m), poolGroupAddress: G })),
      }),
      {},
      [repair.step.id],
    )
    const again = resumed.specs.find((s) => s.step.name === 'resetPoolGroupLaneBuckets')!
    assert.deepEqual(
      [...(again.step.inputs.tokenAddresses as string[])].sort((x, y) => x.localeCompare(y)),
      [a, b].sort((x, y) => x.localeCompare(y)),
    )

    // the chain's drawing lanes changed since (a lane added before them in the order, so the
    // bitmap shifts): the seal no longer decodes, so nothing is refilled automatically, with a
    // warning naming what to do (a lane added after them leaves the seal decodable, and exact)
    let earliest = mint()
    while (drawingOrder.some((x) => earliest.localeCompare(x) >= 0)) earliest = mint()
    const moved = await expand(
      statusOf({
        decimalsPerTarget: [
          { ...drawing, lanes: [...drawing.lanes, { ...key(earliest), decimals: 9 }] },
        ],
        ftfRefill: [{ ...key(a), poolGroupAddress: G }],
      }),
      {},
      [repair.step.id],
    )
    assert.ok(!moved.specs.some((s) => s.step.name === 'resetPoolGroupLaneBuckets'))
    assert.ok(moved.findings.some((f) => /cannot be recovered from their ids/.test(f.reason)))

    // once the reset landed too, nothing more
    const done = await expand(statusOf({ decimalsPerTarget: [drawing] }), {}, [
      repair.step.id,
      again.step.id,
    ])
    assert.ok(!done.specs.some((s) => s.step.name === 'resetPoolGroupLaneBuckets'))
  })

  it('review S8e M3: a mixed target never binds at a silent majority; the block names the values', async () => {
    const lanes = [9, 9, 6].map((decimals) => ({ ...key(mint()), decimals }))
    const out = await expand(
      statusOf({
        groups: [{ ...statusOf().groups[0]!, rateLimitDecimals: null }],
        decimalsPerTarget: [
          {
            poolGroupAddress: G,
            target: 'group',
            bound: null,
            lanes,
            values: [6, 9],
            uniform: false,
          },
        ],
      }),
    )
    assert.match(
      out.block?.reason ?? '',
      /bindingDecimals: .* mixed decimals, 6 \(1 lane\(s\)\), 9 \(2 lane\(s\)\): pass bindingDecimals/,
    )
    assert.ok(!out.specs.some((s) => s.step.name === 'bindMixedTargets'))
  })

  it('review S8e minor 4: the post-check counts unacknowledged migrated G5 lanes, a lane total below the lanes found on an unbound target, and unreadable lanes', async () => {
    const [g5, unread] = [mint(), mint()]
    const out = await expand(
      statusOf({
        failClosedAfterMigration: [
          {
            ...key(g5),
            poolGroupAddress: G,
            reason: 'LaneFeeNotFound',
            fix: 'enable it',
            code: 'LaneFeeNotFound',
          },
        ],
        unreadableLanes: [{ ...key(unread), poolGroupAddress: G, reason: 'unread' }],
      }),
      { cutover: true, confirmIrreversible: true },
    )
    const check = out.specs.find((s) => s.step.name === 'postCheck')!
    const block = await check.evaluate!()
    assert.match(
      block?.reason ?? '',
      new RegExp(`migrated lanes that fail closed \\(G5\\), not acknowledged: ${g5}`),
    )
    assert.match(block?.reason ?? '', new RegExp(`lanes that cannot be read: ${unread}`))
    const acked = await expand(
      statusOf({
        failClosedAfterMigration: [
          {
            ...key(g5),
            poolGroupAddress: G,
            reason: 'LaneFeeNotFound',
            fix: 'enable it',
            code: 'LaneFeeNotFound',
          },
        ],
      }),
      { cutover: true, confirmIrreversible: true, acknowledge: { failClosedLanes: [key(g5)] } },
    )
    const passes = await acked.specs.find((s) => s.step.name === 'postCheck')!.evaluate!()
    assert.equal(passes, null)
  })
})

describe('S8d review minors without a test until S8f', () => {
  it('m10: the follow-ups of a migrated group run per chain the FTF repair, the reset by source, then the lanes', () => {
    const other = 16015286601757825753n
    const ops = parityMigrationFollowUps({ chainSelectors: [SEPOLIA, other] }).map((f) => [
      f.operation,
      Reflect.get(Object(f.inputs), 'remoteChainSelector'),
    ])
    const at = (op: string, chain: bigint) => ops.findIndex(([o, c]) => o === op && c === chain)
    for (const chain of [SEPOLIA, other]) {
      assert.ok(at('initPoolGroupLaneFtfBuckets', chain) >= 0)
      assert.ok(at('initPoolGroupLaneFtfBuckets', chain) < at('resetPoolGroupLaneBuckets', chain))
      assert.ok(at('resetPoolGroupLaneBuckets', chain) < at('migratePoolGroupLanes', chain))
    }
    assert.equal(ops[0]![0], 'migratePoolGroupRecords')
  })
  it('m11: CCIPLaneConfigIncompleteError carries the reason in its message', () => {
    const e = new CCIPLaneConfigIncompleteError(
      [],
      {
        token: 'mint',
        sourceChainSelector: networkInfo('solana-devnet').chainSelector,
        destChainSelector: SEPOLIA,
      },
      { context: { reason: 'LaneFeeNotFound: the merged fee is disabled' } },
    )
    assert.match(e.message, /LaneFeeNotFound: the merged fee is disabled/)
  })
})

describe('S8g: review S8f MA1 and minors', () => {
  const lanesOf = (n: number) => Array.from({ length: n }, mint).sort((x, y) => x.localeCompare(y))
  const drawingOf = (mints: string[]) => ({
    poolGroupAddress: G,
    target: 'group' as const,
    bound: 9,
    lanes: mints.map((m) => ({ ...key(m), decimals: 9 })),
    values: [9],
    uniform: true,
  })
  const repairOf = (mints: string[]) =>
    mints.map((m) => ({
      ...key(m),
      poolGroupAddress: G,
      action: 'create' as const,
    }))
  const refillOf = (mints: string[]) => mints.map((m) => ({ ...key(m), poolGroupAddress: G }))
  const named = (out: Awaited<ReturnType<typeof expand>>, name: string) =>
    out.specs.filter((s) => s.step.name === name)
  const sorted = (xs: unknown) => [...(xs as string[])].sort((x, y) => x.localeCompare(y))
  const missedWarning = (out: Awaited<ReturnType<typeof expand>>) =>
    out.findings.find((f) => f.check === 'FTF_BUCKET_MISSING' && /^ftfRefill toward/.test(f.reason))

  it('MA1: one repair step per transaction, each sealing its own lanes; one reset over all of them', async () => {
    const m = lanesOf(5)
    const out = await expand(
      statusOf({ decimalsPerTarget: [drawingOf(m)], ftfRepair: repairOf(m) }),
      { ftfRepairLanesPerTransaction: 2 },
    )
    const repairs = named(out, 'initPoolGroupLaneFtfBuckets')
    assert.deepEqual(
      repairs.map((r) => r.step.inputs.tokenAddresses),
      [m.slice(0, 2), m.slice(2, 4), m.slice(4)],
    )
    for (const r of repairs) {
      const seal = r.step.id
        .split('/initPoolGroupLaneFtfBuckets/')[1]!
        .split('/')
        .slice(1)
        .join('/')
      assert.deepEqual(
        unsealRepair(seal, m, SEPOLIA),
        r.step.inputs.tokenAddresses,
        'each id names exactly its lanes',
      )
    }
    const [reset] = named(out, 'resetPoolGroupLaneBuckets')
    assert.deepEqual(sorted(reset!.step.inputs.tokenAddresses), m)
    assert.deepEqual(
      reset!.step.dependsOn,
      repairs.map((r) => r.step.id),
    )
    assert.equal(missedWarning(out), undefined)
    assert.throws(
      () =>
        parseParity({
          poolProgramAddress: PROGRAM.toBase58(),
          payer: PAYER,
          ftfRepairLanesPerTransaction: 0,
        }),
      /ftfRepairLanesPerTransaction/,
    )
  })

  it('MA1: a resume refills the union of every landed seal; a repair landed without its id is warned about, never refilled', async () => {
    const m = lanesOf(5)
    const first = await expand(
      statusOf({ decimalsPerTarget: [drawingOf(m)], ftfRepair: repairOf(m) }),
      { ftfRepairLanesPerTransaction: 2 },
    )
    const ids = named(first, 'initPoolGroupLaneFtfBuckets').map((r) => r.step.id)
    // all three landed on chain (every override governed, empty); only the first and last ids
    // came back: the middle one landed while the caller lost track of it (a partial landing)
    const resumed = await expand(
      statusOf({ decimalsPerTarget: [drawingOf(m)], ftfRefill: refillOf(m) }),
      { ftfRepairLanesPerTransaction: 2 },
      [ids[0]!, ids[2]!],
    )
    const [reset] = named(resumed, 'resetPoolGroupLaneBuckets')
    assert.deepEqual(sorted(reset!.step.inputs.tokenAddresses), sorted([...m.slice(0, 2), m[4]]))
    const warning = missedWarning(resumed)
    assert.ok(warning, 'the lanes of the lost id are reported')
    for (const x of m.slice(2, 4)) assert.match(warning.reason, new RegExp(x))
    for (const x of [...m.slice(0, 2), m[4]!]) assert.doesNotMatch(warning.reason, new RegExp(x))
    assert.match(warning.reason, /landedStepIds/)
    assert.match(warning.reason, /resetPoolGroupLaneBuckets/)

    // no id at all (the fork case): the next chunk is still to repair, the first landed
    const bare = await expand(
      statusOf({
        decimalsPerTarget: [drawingOf(m)],
        ftfRepair: repairOf(m.slice(2)),
        ftfRefill: refillOf(m.slice(0, 2)),
      }),
      { ftfRepairLanesPerTransaction: 2 },
    )
    const [bareReset] = named(bare, 'resetPoolGroupLaneBuckets')
    assert.deepEqual(sorted(bareReset!.step.inputs.tokenAddresses), m.slice(2))
    const bareWarning = missedWarning(bare)
    assert.ok(bareWarning)
    for (const x of m.slice(0, 2)) assert.match(bareWarning.reason, new RegExp(x))
  })

  it('MA1: the reset id names the seals it refills; a later repair after a landed reset plans a new reset', async () => {
    const m = lanesOf(3)
    const first = await expand(
      statusOf({
        decimalsPerTarget: [drawingOf(m)],
        ftfRepair: repairOf(m.slice(0, 2)),
      }),
    )
    const [repair] = named(first, 'initPoolGroupLaneFtfBuckets')
    const [reset] = named(first, 'resetPoolGroupLaneBuckets')
    const hash = repair!.step.id.split('/initPoolGroupLaneFtfBuckets/')[1]!.split('/')[1]!
    assert.ok(reset!.step.id.endsWith(`/${hash}`), 'the reset is scoped to the seal it refills')
    // both landed: nothing more
    const done = await expand(statusOf({ decimalsPerTarget: [drawingOf(m)] }), {}, [
      repair!.step.id,
      reset!.step.id,
    ])
    assert.equal(named(done, 'resetPoolGroupLaneBuckets').length, 0)
    // a later repair (a lane relinked from a record): its own reset, never hidden by the landed one
    const later = await expand(
      statusOf({
        decimalsPerTarget: [drawingOf(m)],
        ftfRepair: repairOf([m[2]!]),
      }),
      {},
      [repair!.step.id, reset!.step.id],
    )
    const [again] = named(later, 'resetPoolGroupLaneBuckets')
    assert.ok(again && again.step.id !== reset!.step.id)
    assert.deepEqual(again.step.inputs.tokenAddresses, [m[2]])
  })

  it('MA1: the post-check lists the empty governed FTF buckets no reset refilled', async () => {
    const [x] = lanesOf(1)
    const out = await expand(statusOf({ ftfRefill: refillOf([x!]) }))
    assert.ok(named(out, 'postCheck').length)
    assert.ok(
      out.findings.some(
        (f) =>
          f.check === 'FTF_BUCKET_MISSING' &&
          f.tokenAddress === x &&
          /^postCheck: .*empty buckets/.test(f.reason),
      ),
    )
    assert.ok(missedWarning(out))
  })

  it('m1: the floored-to-0 check runs only on scaled limits whose raw value is non-zero', () => {
    const lim = (capacity: bigint, rate: bigint) => ({
      enabled: true,
      capacity,
      rate,
    })
    const floored = { record: lim(5n, 1n), target: lim(0n, 0n) }
    const rawZero = { record: lim(0n, 0n), target: lim(0n, 0n) }
    assert.deepEqual(flooredToZero([floored, rawZero], false), [])
    assert.deepEqual(flooredToZero([floored, rawZero], true), [floored])
  })

  it('m2: each post-check blocker carries its remedy; drift counts only on drawn, unacknowledged targets', async () => {
    const [g5, unread, lane] = lanesOf(3)
    const drift = (policyId: number | null) => ({
      poolGroupAddress: G,
      policyId,
      remoteChainSelector: SEPOLIA,
      stored: 3,
      found: 1,
      fix: 'recount',
    })
    const base = {
      groups: [{ ...statusOf().groups[0]!, rateLimitDecimals: null }],
      decimalsPerTarget: [
        { ...drawingOf([lane!]), bound: null },
        { ...drawingOf([]), target: { policyId: 7 }, bound: null },
      ],
      laneTotalDrift: [drift(null), drift(7)],
      failClosedAfterMigration: [
        {
          ...key(g5!),
          poolGroupAddress: G,
          reason: 'LaneFeeNotFound',
          fix: 'enable it',
          code: 'LaneFeeNotFound',
        },
      ],
      unreadableLanes: [{ ...key(unread!), poolGroupAddress: G, reason: 'unread' }],
    }
    const parse = (params: Record<string, unknown> = {}) =>
      parseParity({
        poolProgramAddress: PROGRAM.toBase58(),
        payer: PAYER,
        ...params,
      }).parsed
    const st = statusOf(base)
    const reason = postCheckProblems(st, st.groups[0]!, parse()).join('; ')
    assert.match(reason, /fail closed \(G5\), not acknowledged: [^;]*acknowledge\.failClosedLanes/)
    assert.match(reason, /lanes that cannot be read: [^;]*fix the lane/)
    assert.match(
      reason,
      /lane totals above the lanes found[^;]*group\/\d+ \(3 stored, 1 found\)[^;]*recount/,
    )
    assert.doesNotMatch(reason, /\b7\/\d+ \(3 stored/, 'policy 7 has no drawing lane')
    assert.match(reason, /unbound RATE_LIMIT targets[^;]*acknowledge\.cutover/)
    const acked = postCheckProblems(
      st,
      st.groups[0]!,
      parse({
        acknowledge: { cutover: { [G]: { unboundTargets: ['group'] } } },
      }),
    ).join('; ')
    assert.doesNotMatch(acked, /lane totals above/)
    assert.doesNotMatch(acked, /unbound RATE_LIMIT targets/)
    // the post-check step's block names the rule for acknowledgements
    const out = await expand(statusOf({ unreadableLanes: base.unreadableLanes }), {
      cutover: true,
      confirmIrreversible: true,
    })
    const block = await named(out, 'postCheck')[0]!.evaluate!()
    assert.match(block?.reason ?? '', /Pass the same acknowledge on every call/)
  })

  it('m3: the legacy clear alone needs no record table', () => {
    const status = statusOf({
      groups: [{ ...statusOf().groups[0]!, parityCutover: true }],
      flaggedRecords: [
        {
          poolGroupAddress: G,
          policyId: null,
          remoteChainSelector: SEPOLIA,
          pools: ['0x01'],
          lanes: [],
        },
      ],
    })
    assert.equal(wholeSetWriterRemains(status, status.groups[0]!), false)
    const open = statusOf()
    assert.equal(wholeSetWriterRemains(open, open.groups[0]!), true, 'the cutover remains')
  })

  it('MA1 (fork finding): an empty governed FTF bucket counts only where the record FTF limit is enabled with a capacity', () => {
    const cfg = (enabled: boolean, capacity: number) => ({
      enabled,
      capacity: new BN(capacity),
      rate: new BN(enabled ? 1 : 0),
    })
    // a test double: only the fields laneSectionsFor and the check read
    const lane = (ftf: ReturnType<typeof cfg>, tokens: bigint) =>
      ({
        ext: { poolGroupAddress: G, typeSource: { rateLimit: { kind: 'default' } } },
        groupChain: {
          record: { policy: { rateLimit: { ftfInbound: ftf, ftfOutbound: ftf } } },
        },
        ftfOverrideTokens: { inbound: tokens, outbound: tokens },
      }) as unknown as Parameters<typeof ftfBucketsEmpty>[0]
    assert.equal(ftfBucketsEmpty(lane(cfg(true, 100), 0n)), true)
    assert.equal(ftfBucketsEmpty(lane(cfg(true, 100), 100n)), false)
    assert.equal(ftfBucketsEmpty(lane(cfg(false, 0), 0n)), false, 'a disabled FTF limit')
  })
})
