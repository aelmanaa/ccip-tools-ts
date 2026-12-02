/**
 * Migration expansion goldens (E11 review): each rule of `expandMigration` on an injected legacy
 * side, remote side and record state, through the planners' read table (`PlannerContext.reads`),
 * no RPC. One case per rule the review's mutants break.
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { ZeroAddress, getAddress } from 'ethers'

import type { EVMChain } from '../../../../evm/index.ts'
import { CCTParamsInvalidError } from '../../../errors.ts'
import { empty } from '../../pool-config-manager/projection.test.helpers.ts'
import {
  type MultiTokenPoolRecordState,
  applyMultiTokenPoolRecordChanges,
} from '../../pool-config-manager/projection.ts'
import type { PlannerContext, PlannerReads, StepSpec } from './context.ts'
import type { MigrationLegacy } from './legacy-reads.ts'
import { expandMigration, parseMigration } from './migrate.ts'
import type { MigrationRemote } from './remote-reads.ts'
import type { MigrateTokenPoolToMultiTokenPoolParams } from './types.ts'

const POOL = getAddress('0x' + '91'.repeat(20))
const LEGACY = getAddress('0x' + '1e'.repeat(20))
const PCM = getAddress('0x' + 'cc'.repeat(20))
const TAR = getAddress('0x' + 'ad'.repeat(20))
const ROUTER = getAddress('0x' + '0b'.repeat(20))
const OPERATOR = getAddress('0x' + 'e0'.repeat(20))
const T = getAddress('0x' + 'a1'.repeat(20))
const REMOTE_TOKEN = getAddress('0x' + 'b1'.repeat(20))
const REMOTE_LEGACY = getAddress('0x' + 'c1'.repeat(20))
const REMOTE_MTTP = getAddress('0x' + '6f'.repeat(20))
const HOOKS = getAddress('0x' + 'ab'.repeat(20))
const FUJI = 14767482510784806043n
const SEPOLIA = 16015286601757825753n
const off = { isEnabled: false, capacity: 0n, rate: 0n, tokens: 0n, lastUpdated: 0 }

/** A 2.0 legacy pool the registry names, one lane to Fuji, no hooks. */
export function legacyOf(over: Partial<MigrationLegacy> = {}): MigrationLegacy {
  return {
    tar: TAR,
    registryPool: LEGACY,
    administrator: OPERATOR,
    remotes: {
      [String(FUJI)]: {
        remoteToken: REMOTE_TOKEN,
        remotePools: [REMOTE_LEGACY],
        outboundRateLimiterState: off as never,
        inboundRateLimiterState: off as never,
      },
    },
    fees: [
      {
        remoteChainSelector: FUJI,
        destGasOverhead: 300_000,
        destBytesOverhead: 32,
        finalityFeeUSDCents: 0,
        fastFinalityFeeUSDCents: 0,
        finalityTransferFeeBps: 0,
        fastFinalityTransferFeeBps: 0,
        isEnabled: true,
      },
    ],
    hooks: ZeroAddress,
    ccvs: [],
    threshold: 0n,
    hooksCallers: [],
    decimals: 18,
    finality: { finalityDepth: 0 },
    burnAddress: null,
    mints: true,
    burns: true,
    owner: OPERATOR,
    ...over,
  }
}

/** A context answering from injected reads; the remote side defaults to read, not switched, ready. */
export function migrationCtx(
  o: {
    legacy?: MigrationLegacy
    remote?: MigrationRemote
    state?: MultiTokenPoolRecordState
    reads?: Partial<PlannerReads>
    landed?: string[]
  } = {},
): PlannerContext {
  const chain = {
    network: { name: 'ethereum-testnet-sepolia', chainSelector: SEPOLIA },
    getTokenAdminRegistryFor: async () => TAR,
    getRegistryTokenConfig: async () => ({ administrator: OPERATOR, tokenPool: LEGACY }),
  } as unknown as EVMChain
  const legacy = o.legacy ?? legacyOf()
  return {
    operation: 'op',
    chain,
    pool: POOL,
    pcm: { address: PCM, version: '2.1.0-dev' as never },
    actor: OPERATOR,
    thresholds: {},
    landed: new Set(o.landed ?? []),
    runId: 'r1',
    reads: {
      latestBlock: async () => 100,
      recordState: async () =>
        ({ state: structuredClone(o.state ?? empty()), staticConfig: {} as never }) as never,
      fillProviderAnswers: async () => {},
      readProviderAnswers: async () => [],
      isMinter: async () => false,
      isBurner: async () => false,
      registryEntry: async () => ({
        administrator: OPERATOR,
        ...(legacy.registryPool && { tokenPool: legacy.registryPool }),
      }),
      providerData: async () => ({ data: '0x' }),
      migrationLegacyPool: async () => ({ type: 'BurnMintTokenPool', version: '2.0.0' }),
      migrationLegacy: async () => legacy,
      migrationRemote: async () => o.remote ?? { switched: false, ready: true },
      // the multi-token pool resolves the default CCVs and no hook, as a no-hooks legacy pool needs
      laneVerifications: async (_c, _p, lanes) =>
        lanes.map(() => ({ hook: null, outboundCCVs: [], inboundCCVs: [] })),
      hooksAllowlist: async () => ({ enabled: false, members: [], refusesStranger: false }),
      remoteGasBudget: async () => ({ gas: 300_000, source: 'pool' as const }),
      remoteOutboundFold: async () => ({ folded: true }) as const,
      ...o.reads,
    },
  }
}

/** The migration params: Sepolia switches `order` on its lane to Fuji. */
export const migrationParams = (
  over: Partial<MigrateTokenPoolToMultiTokenPoolParams> = {},
  order: 'first' | 'second' = 'first',
): MigrateTokenPoolToMultiTokenPoolParams => ({
  legacyPoolAddress: LEGACY,
  poolAddress: POOL,
  tokenAddress: T,
  registryAddress: ROUTER,
  remotes: [{ remoteChainSelector: FUJI, remoteMultiTokenPool: REMOTE_MTTP, switchOrder: order }],
  records: {
    rateLimit: 'copy-legacy',
    fee: {
      inline: {
        finalityFeeUSDCents: 0,
        fastFinalityFeeUSDCents: 0,
        finalityTransferFeeBps: 0,
        fastFinalityTransferFeeBps: 0,
      },
    },
    destOverhead: { inline: { destGasOverhead: 300_000, destBytesOverhead: 32 } },
    security: 'copy-legacy',
  },
  foldLegacyThresholdCCVs: false,
  ...over,
})

export const migrate = (ctx: PlannerContext, params = migrationParams()) =>
  expandMigration(ctx, parseMigration('op', params))
export const byName = (specs: StepSpec<string>[], name: string) =>
  specs.filter((s) => s.step.name === name)
export const names = (specs: StepSpec<string>[]) => specs.map((s) => s.step.name)
export { FUJI, HOOKS, LEGACY, POOL, REMOTE_LEGACY, REMOTE_MTTP, SEPOLIA, T }

describe('migration expansion goldens (E11 review)', () => {
  it('phase 1 on a readable remote: the legacy pool trusts the remote multi-token pool, the connection waits for trust', async () => {
    const r = await migrate(migrationCtx())
    assert.equal(r.blockedBy, undefined, r.blockedBy?.reason ?? '')
    assert.equal(
      byName(r.specs, 'p1AddRemoteMultiTokenPoolToLegacy').length,
      1,
      names(r.specs).join(),
    )
    assert.equal(byName(r.specs, 'p1AwaitRemoteTrust').length, 1)
  })

  it('M5/B1: an unread remote side, not attested, holds every step: never read as "not switched"', async () => {
    const r = await migrate(
      migrationCtx({ remote: { unread: 'pass getChain', attestable: false } }),
    )
    assert.match(r.blockedBy?.reason ?? '', /cannot be read/)
    assert.deepEqual(
      [...(r.blockedBy?.steps ?? [])].sort(),
      r.specs.map((s) => s.step.id).sort(),
      'every step is held',
    )
  })

  it('B1: a lane that sends long data never goes back to legacy, whatever the remote read says', async () => {
    const longLane = applyMultiTokenPoolRecordChanges(empty(), [
      {
        kind: 'setInline',
        type: 'remotePool',
        record: {
          tokenAddress: T,
          remoteChainSelector: FUJI,
          trustPolicyRemotePools: false,
          poolDataFormat: 'long',
          remotePools: [{ address: REMOTE_MTTP, allowLegacyPoolData: false }],
        },
      },
    ])
    const r = await migrate(
      migrationCtx({ state: longLane, remote: { switched: false, ready: true } }),
    )
    const formats = r.specs.flatMap((x) =>
      ((x.step.inputs.set as { poolDataFormat?: string }[] | undefined) ?? []).flatMap((rec) =>
        rec.poolDataFormat ? [rec.poolDataFormat] : [],
      ),
    )
    assert.ok(!formats.includes('legacy'), `planned ${formats.join()}`)
  })

  it('B2: a live threshold not folded holds the switch: setPool waits on the CCV step, which refuses', async () => {
    const r = await migrate(
      migrationCtx({
        legacy: legacyOf({
          hooks: HOOKS,
          hooksCallers: [POOL],
          threshold: 1000n * 10n ** 18n,
          ccvs: [
            {
              remoteChainSelector: FUJI,
              outboundCCVs: [],
              thresholdOutboundCCVs: [],
              inboundCCVs: [],
              thresholdInboundCCVs: [getAddress('0x' + '7c'.repeat(20))],
            },
          ],
        }),
      }),
    )
    const [ready] = byName(r.specs, 'p2CompareCCVs')
    const [setPool] = byName(r.specs, 'p2SetPool')
    assert.ok(ready && setPool, names(r.specs).join())
    assert.ok(setPool.step.dependsOn.includes(ready.step.id))
    const block = await ready.evaluate!()
    assert.match(block?.reason ?? '', /foldLegacyThresholdCCVs/)
  })

  it('B3: the fold goes outbound, then waits for the remote fold and drain, then inbound, then clears', async () => {
    const X = getAddress('0x' + '7c'.repeat(20))
    const Y = getAddress('0x' + '7d'.repeat(20))
    const legacy = legacyOf({
      hooks: HOOKS,
      hooksCallers: [POOL],
      threshold: 1000n * 10n ** 18n,
      ccvs: [
        {
          remoteChainSelector: FUJI,
          outboundCCVs: [],
          thresholdOutboundCCVs: [X],
          inboundCCVs: [],
          thresholdInboundCCVs: [Y],
        },
      ],
    })
    const plan = (drained: boolean) =>
      migrate(
        migrationCtx({ legacy }),
        migrationParams({
          foldLegacyThresholdCCVs: true,
          ...(drained && { evm: { confirmThresholdFoldDrained: [FUJI] } }),
        }),
      )
    const r = await plan(false)
    const [out] = byName(r.specs, 'p1FoldOutboundThresholdCCVs')
    const [wait] = byName(r.specs, 'p1AwaitThresholdFoldDrain')
    const [inb] = byName(r.specs, 'p1FoldInboundThresholdCCVs')
    const [clear] = byName(r.specs, 'p1ClearLegacyThreshold')
    assert.ok(out && wait && inb && clear, names(r.specs).join())
    // the outbound write keeps the inbound lists as they are
    const outArgs = out.step.inputs.ccvConfigArgs as {
      outboundCCVs: string[]
      inboundCCVs: string[]
      thresholdInboundCCVs: string[]
    }[]
    assert.deepEqual(outArgs[0]!.outboundCCVs, [X])
    assert.deepEqual(outArgs[0]!.inboundCCVs, [])
    assert.deepEqual(outArgs[0]!.thresholdInboundCCVs, [Y])
    assert.ok(wait.step.dependsOn.includes(out.step.id))
    assert.ok(inb.step.dependsOn.includes(wait.step.id))
    assert.ok(clear.step.dependsOn.includes(inb.step.id))
    assert.match((await wait.evaluate!())?.reason ?? '', /evm\.confirmThresholdFoldDrained/)
    const [wait2] = byName((await plan(true)).specs, 'p1AwaitThresholdFoldDrain')
    assert.equal(await wait2!.evaluate!(), null)
  })

  const X = getAddress('0x' + '7c'.repeat(20))
  const SENDER = getAddress('0x' + '5e'.repeat(20))
  const readyOf = async (r: Awaited<ReturnType<typeof migrate>>) => {
    const [ready] = byName(r.specs, 'p2CompareCCVs')
    assert.ok(ready, names(r.specs).join())
    return ready.evaluate!()
  }

  it('M1: the switch compares the on-chain resolved CCVs and hook with the legacy pool, whatever the record source', async () => {
    const withHooks = legacyOf({
      hooks: HOOKS,
      hooksCallers: [POOL],
      ccvs: [
        {
          remoteChainSelector: FUJI,
          outboundCCVs: [],
          thresholdOutboundCCVs: [],
          inboundCCVs: [X],
          thresholdInboundCCVs: [],
        },
      ],
    })
    const resolved = (v: { hook: string | null; inbound: string[] }) =>
      migrationCtx({
        legacy: withHooks,
        reads: {
          laneVerifications: async (_c, _p, lanes) =>
            lanes.map(() => ({ hook: v.hook, outboundCCVs: [], inboundCCVs: v.inbound })),
        },
      })
    // the copy says [X], but the pool resolves no inbound CCV (a stale or inline record): refused
    assert.match(
      (await readyOf(await migrate(resolved({ hook: HOOKS, inbound: [] }))))?.reason ?? '',
      /inbound CCVs/,
    )
    // an inline security record with another hook: refused
    const inline = migrationParams({
      records: {
        ...migrationParams().records,
        security: { inline: { outboundCCVs: [], inboundCCVs: [X], hook: null } },
      },
    })
    assert.match(
      (await readyOf(await migrate(resolved({ hook: null, inbound: [X] }), inline)))?.reason ?? '',
      /hook none \(expected/,
    )
    // the same CCVs and hook: no block
    assert.equal(await readyOf(await migrate(resolved({ hook: HOOKS, inbound: [X] }))), null)
  })

  it('M2: a pre-2.0 allowlist needs a hook enforcing the same list, and refusing a stranger', async () => {
    const pre20 = (allowlist: { enabled: boolean; members: string[] }) => ({
      migrationLegacyPool: async () => ({ type: 'BurnMintTokenPool', version: '1.6.1' }),
      migrationLegacy: async () => legacyOf({ fees: [], allowlist }),
    })
    const params = (hooks?: string) =>
      migrationParams({
        ...(hooks && { hooks }),
        records: {
          ...migrationParams().records,
          fee: {
            inline: {
              finalityFeeUSDCents: 0,
              fastFinalityFeeUSDCents: 0,
              finalityTransferFeeBps: 0,
              fastFinalityTransferFeeBps: 0,
            },
          },
        },
      })
    const hookReads = (h: { enabled: boolean; members: string[]; refusesStranger: boolean }) => ({
      hooksAllowlist: async () => h,
      laneVerifications: async (_c: unknown, _p: unknown, lanes: unknown[]) =>
        lanes.map(() => ({ hook: HOOKS, outboundCCVs: [], inboundCCVs: [] })),
    })
    const enabled = { enabled: true, members: [SENDER] }
    // enabled, no hooks: refused
    await assert.rejects(
      migrate(migrationCtx({ reads: pre20(enabled) }), params()),
      /hooks.*enforces an allowlist of 1 sender/s,
    )
    // a hook with another list, or one that takes a stranger: refused
    for (const h of [
      { enabled: true, members: [], refusesStranger: true },
      { enabled: true, members: [SENDER], refusesStranger: false },
      { enabled: false, members: [], refusesStranger: false },
    ])
      await assert.rejects(
        migrate(migrationCtx({ reads: { ...pre20(enabled), ...hookReads(h) } }), params(HOOKS)),
        /does not enforce the legacy pool's allowlist/,
      )
    // the same list, a stranger refused: planned
    const ok = await migrate(
      migrationCtx({
        reads: {
          ...pre20(enabled),
          ...hookReads({ enabled: true, members: [SENDER], refusesStranger: true }),
        },
      }),
      params(HOOKS),
    )
    assert.equal(await readyOf(ok), null)
    // disabled, but the hooks enforce a list: refused
    await assert.rejects(
      migrate(
        migrationCtx({
          reads: {
            ...pre20({ enabled: false, members: [] }),
            ...hookReads({ enabled: true, members: [SENDER], refusesStranger: true }),
          },
        }),
        params(HOOKS),
      ),
      /enforces an allowlist the legacy pool does not/,
    )
  })

  it('minor 4: a 2.0 pool with hooks refuses another hooks input', async () => {
    await assert.rejects(
      migrate(
        migrationCtx({ legacy: legacyOf({ hooks: HOOKS, hooksCallers: [POOL] }) }),
        migrationParams({ hooks: getAddress('0x' + 'ac'.repeat(20)) }),
      ),
      /already has hooks/,
    )
  })

  it('M3: a readable side is never attested; the switch order holds without an attestation', async () => {
    await assert.rejects(
      migrate(migrationCtx(), migrationParams({ evm: { confirmRemoteReady: [FUJI] } })),
      /evm\.confirmRemoteReady.*never attested/s,
    )
    // second switcher, the readable first switcher has not switched: the switch waits
    const r = await migrate(
      migrationCtx({ remote: { switched: false, ready: true } }),
      migrationParams({}, 'second'),
    )
    assert.match((await readyOf(r))?.reason ?? '', /switches its registry first/)
  })

  it('M4: an unreadable side, once this chain switched, says so until its switch is attested; then phase 3', async () => {
    const unread = { unread: 'a family the SDK does not read', attestable: true } as const
    const switchedHere = legacyOf({ registryPool: POOL })
    const r = await migrate(
      migrationCtx({ legacy: switchedHere, remote: unread }),
      migrationParams({ evm: { confirmRemoteReady: [FUJI] } }),
    )
    assert.match(r.blockedBy?.reason ?? '', /evm\.confirmRemoteSwitched/)
    const attested = await migrate(
      migrationCtx({ legacy: switchedHere, remote: unread }),
      migrationParams({ evm: { confirmRemoteReady: [FUJI], confirmRemoteSwitched: [FUJI] } }),
    )
    assert.doesNotMatch(attested.blockedBy?.reason ?? '', /confirmRemoteSwitched/)
    const formats = attested.specs.flatMap((x) =>
      ((x.step.inputs.set as { poolDataFormat?: string }[] | undefined) ?? []).flatMap((rec) =>
        rec.poolDataFormat ? [rec.poolDataFormat] : [],
      ),
    )
    assert.ok(formats.includes('long'), `planned ${formats.join()}`)
  })

  it('M6: the legacy pool owner and the hooks owner sign their steps (another actor: blockedBy)', async () => {
    const OPS_EOA = getAddress('0x' + 'e7'.repeat(20))
    const HOOKS_OWNER = getAddress('0x' + 'e8'.repeat(20))
    const r = await migrate(
      migrationCtx({
        legacy: legacyOf({
          owner: OPS_EOA,
          hooks: HOOKS,
          hooksOwner: HOOKS_OWNER,
          hooksCallers: [],
        }),
      }),
    )
    assert.equal(
      byName(r.specs, 'p1AddRemoteMultiTokenPoolToLegacy')[0]?.step.signer.address,
      OPS_EOA,
    )
    assert.equal(byName(r.specs, 'p1AuthorizeHooks')[0]?.step.signer.address, HOOKS_OWNER)
  })

  it('X1: only the second switcher accepts legacy data from the remote multi-token pool; legacy pools always', async () => {
    const poolsOf = async (order: 'first' | 'second') => {
      const r = await migrate(migrationCtx(), migrationParams({}, order))
      const rec = r.specs
        .flatMap(
          (x) =>
            (x.step.inputs.set as
              | {
                  remoteChainSelector?: bigint
                  remotePools?: { address: string; allowLegacyPoolData: boolean }[]
                }[]
              | undefined) ?? [],
        )
        .find((x) => x.remotePools && x.remoteChainSelector === FUJI)
      assert.ok(rec, names(r.specs).join())
      return new Map(rec.remotePools!.map((p) => [getAddress(p.address), p.allowLegacyPoolData]))
    }
    const first = await poolsOf('first')
    assert.equal(
      first.get(REMOTE_MTTP),
      false,
      'the first switcher never takes legacy data from it',
    )
    assert.equal(first.get(REMOTE_LEGACY), true)
    const second = await poolsOf('second')
    assert.equal(second.get(REMOTE_MTTP), true, 'the second switcher takes it during the window')
    assert.equal(second.get(REMOTE_LEGACY), true)
  })

  it('X9: the legacy mint and burn roles go only after the switch', async () => {
    const r = await migrate(migrationCtx())
    const [setPool] = byName(r.specs, 'p2SetPool')
    assert.ok(setPool, names(r.specs).join())
    for (const name of ['p2RevokeLegacyMint', 'p2RevokeLegacyBurn']) {
      const [revoke] = byName(r.specs, name)
      assert.ok(revoke, name)
      assert.ok(revoke.step.dependsOn.includes(setPool.step.id), `${name} waits for the switch`)
    }
  })

  it('minor 3: a long-data lane on a destOverhead policy without the bytes is a block that names the remedy', async () => {
    const policyBytes = (bytes: number) =>
      applyMultiTokenPoolRecordChanges(empty(), [
        {
          kind: 'setPolicyRecord',
          type: 'destOverhead',
          record: {
            policyName: 'gas',
            remoteChainSelector: FUJI,
            destOverheadConfig: { destGasOverhead: 300_000, destBytesOverhead: bytes },
          },
        },
      ])
    const plan = (bytes: number) =>
      migrate(
        migrationCtx({ state: policyBytes(bytes), remote: { switched: true, ready: true } }),
        migrationParams({
          records: { ...migrationParams().records, destOverhead: { policy: 'gas' } },
        }),
      )
    const short = await plan(64)
    assert.match(short.blockedBy?.reason ?? '', /policy gas gives 64 bytes.*at least 192/)
    assert.deepEqual(
      [...(short.blockedBy?.steps ?? [])].sort(),
      short.specs.map((x) => x.step.id).sort(),
    )
    assert.doesNotMatch((await plan(192)).blockedBy?.reason ?? '', /policy gas gives/)
  })

  it('minor 7: the switch step records the migration window it is judged with', async () => {
    const r = await migrate(migrationCtx(), migrationParams({}, 'second'))
    const [setPool] = byName(r.specs, 'p2SetPool')
    assert.deepEqual(setPool?.step.inputs.migrationWindowChains, [FUJI])
  })

  it('minor 6: each phase-3 remote-pool write is named by its own lane, first on one and second on another', async () => {
    const BASE = 10344971235874465080n
    const BASE_MTTP = getAddress('0x' + '6e'.repeat(20))
    const legacy = legacyOf({
      registryPool: POOL,
      remotes: {
        ...legacyOf().remotes,
        [String(BASE)]: { ...legacyOf().remotes[String(FUJI)]!, remotePools: [REMOTE_LEGACY] },
      },
      fees: [...legacyOf().fees, { ...legacyOf().fees[0]!, remoteChainSelector: BASE }],
    })
    const r = await migrate(
      migrationCtx({ legacy, remote: { switched: true, ready: true, sendsLegacy: false } }),
      migrationParams({
        remotes: [
          { remoteChainSelector: FUJI, remoteMultiTokenPool: REMOTE_MTTP, switchOrder: 'first' },
          { remoteChainSelector: BASE, remoteMultiTokenPool: BASE_MTTP, switchOrder: 'second' },
        ],
        evm: { confirmLegacyDrained: [BASE], chunkSize: 1 },
      }),
    )
    const chainsOf = (name: string) =>
      byName(r.specs, name).flatMap((x) =>
        (x.step.inputs.set as { remoteChainSelector: bigint }[]).map(
          (rec) => rec.remoteChainSelector,
        ),
      )
    assert.deepEqual(chainsOf('p3FirstDisableLegacySend'), [FUJI], names(r.specs).join())
    assert.deepEqual(chainsOf('p3SecondDisableLegacyReceive'), [BASE])
  })

  it('minor 4: the legacy hooks are authorized only where the security records name them; unread decimals are said', async () => {
    const OTHER_HOOK = getAddress('0x' + 'ac'.repeat(20))
    const legacy = legacyOf({ hooks: HOOKS, hooksCallers: [] })
    const viaCopy = await migrate(migrationCtx({ legacy }))
    assert.equal(byName(viaCopy.specs, 'p1AuthorizeHooks').length, 1)
    const viaOther = await migrate(
      migrationCtx({ legacy }),
      migrationParams({
        records: {
          ...migrationParams().records,
          security: { inline: { outboundCCVs: [], inboundCCVs: [], hook: OTHER_HOOK } },
        },
      }),
    )
    assert.deepEqual(byName(viaOther.specs, 'p1AuthorizeHooks'), [])
    // no getChain in the goldens: the counterpart's decimals are taken as this token's, and said
    assert.ok(
      viaCopy.findings.some((f) => f.check === 'REMOTE_UNREADABLE' && /taken as 18/.test(f.reason)),
    )
  })

  it('minor 1: a lane that stays legacy waits for its remote legacy pool to trust the multi-token pool', async () => {
    const BASE = 10344971235874465080n
    const legacy = legacyOf({
      remotes: {
        ...legacyOf().remotes,
        [String(BASE)]: { ...legacyOf().remotes[String(FUJI)]!, remotePools: [REMOTE_LEGACY] },
      },
      fees: [...legacyOf().fees, { ...legacyOf().fees[0]!, remoteChainSelector: BASE }],
    })
    const plan = (baseTrusts: boolean) =>
      migrate(
        migrationCtx({
          legacy,
          reads: {
            migrationRemote: async (_c, _g, input) =>
              input.remoteChainSelector === BASE
                ? { switched: false, ready: baseTrusts }
                : { switched: false, ready: true },
          },
        }),
      )
    const trustOf = async (baseTrusts: boolean) => {
      const [trust] = byName((await plan(baseTrusts)).specs, 'p1AwaitRemoteTrust')
      return trust!.evaluate!()
    }
    assert.match(
      (await trustOf(false))?.reason ?? '',
      new RegExp(`${BASE}'s legacy pool does not trust`),
    )
    assert.equal(await trustOf(true), null)
  })

  it('D10: the switch waits until every remote side budgets enough gas for the multi-token pool', async () => {
    const plan = (budget: Awaited<ReturnType<PlannerReads['remoteGasBudget']>>, o = {}) =>
      migrate(migrationCtx({ reads: { remoteGasBudget: async () => budget } }), migrationParams(o))
    assert.match(
      (await readyOf(await plan({ gas: 90_000, source: 'fee-quoter default' })))?.reason ?? '',
      /destGasOverhead 90000 \(fee-quoter default\), below the multi-token pool's 200000/,
    )
    assert.equal(await readyOf(await plan({ gas: 200_000, source: 'pool' })), null)
    // unreadable: attested only where the read is impossible
    const unread = { unread: 'Solana', attestable: true } as const
    assert.match((await readyOf(await plan(unread)))?.reason ?? '', /evm\.confirmRemoteGasBudget/)
    assert.equal(
      await readyOf(await plan(unread, { evm: { confirmRemoteGasBudget: [FUJI] } })),
      null,
    )
  })

  it("N-m1: the gas floor is the hook each lane resolves here, not the legacy pool's", async () => {
    const H = getAddress('0x' + 'ce'.repeat(20))
    // no legacy hooks; the inline security record names a hook: that lane's floor is 300,000
    const plan = (gas: number) =>
      migrate(
        migrationCtx({
          reads: { remoteGasBudget: async () => ({ gas, source: 'pool' as const }) },
        }),
        migrationParams({
          records: {
            ...migrationParams().records,
            security: {
              inline: { outboundCCVs: [ZeroAddress], inboundCCVs: [ZeroAddress], hook: H },
            },
          },
        }),
      )
    assert.match(
      (await readyOf(await plan(250_000)))?.reason ?? '',
      /destGasOverhead 250000 \(pool\), below the multi-token pool's 300000/,
    )
  })

  it('N-m2: a fold attestation naming a chain with no legacy lane is refused', async () => {
    for (const name of ['confirmThresholdFoldDrained', 'confirmRemoteThresholdFolded'] as const)
      await assert.rejects(
        migrate(migrationCtx(), migrationParams({ evm: { [name]: [FUJI, 999n] } })),
        (e: unknown) =>
          e instanceof CCTParamsInvalidError &&
          e.context.param === `evm.${name}[1]` &&
          /no lane to 999/.test(e.message),
      )
    // a legacy lane is fine
    await migrate(migrationCtx(), migrationParams({ evm: { confirmThresholdFoldDrained: [FUJI] } }))
  })

  it('S11: the inbound fold waits for the remote outbound fold, read from the chain; the attestation only where unreadable', async () => {
    const X = getAddress('0x' + '7c'.repeat(20))
    const legacy = legacyOf({
      hooks: HOOKS,
      hooksCallers: [POOL],
      threshold: 1n,
      ccvs: [
        {
          remoteChainSelector: FUJI,
          outboundCCVs: [X],
          thresholdOutboundCCVs: [],
          inboundCCVs: [X],
          thresholdInboundCCVs: [getAddress('0x' + '7d'.repeat(20))],
        },
      ],
    })
    const wait = async (
      fold: Awaited<ReturnType<PlannerReads['remoteOutboundFold']>>,
      drained: boolean,
      attested = false,
    ) => {
      const r = await migrate(
        migrationCtx({ legacy, reads: { remoteOutboundFold: async () => fold } }),
        migrationParams({
          foldLegacyThresholdCCVs: true,
          evm: {
            ...(drained && { confirmThresholdFoldDrained: [FUJI] }),
            ...(attested && { confirmRemoteThresholdFolded: [FUJI] }),
          },
        }),
      )
      const [w] = byName(r.specs, 'p1AwaitThresholdFoldDrain')
      return (await w!.evaluate!())?.reason ?? null
    }
    // readable, not folded: the drain confirmation does not stand in for it
    assert.match(
      (await wait({ folded: false, why: 'its hooks still request X only above 1' }, true)) ?? '',
      /still requests the threshold CCVs/,
    )
    // folded: the drain is still the caller's to confirm
    assert.match((await wait({ folded: true }, false)) ?? '', /evm\.confirmThresholdFoldDrained/)
    assert.equal(await wait({ folded: true }, true), null)
    // undeterminable (N-B1): both attestations, never the drain alone; the block says why
    const legacySide = { unread: 'no threshold CCVs left', attestable: true } as const
    assert.match(
      (await wait(legacySide, true)) ?? '',
      /_assertNoDuplicatedBetweenLists.*evm\.confirmRemoteThresholdFolded/,
    )
    assert.match((await wait(legacySide, false, true)) ?? '', /evm\.confirmThresholdFoldDrained/)
    assert.equal(await wait(legacySide, true, true), null)
    // not attestable (pass getChain): no attestation stands in
    assert.match(
      (await wait({ unread: 'pass getChain', attestable: false }, true, true)) ?? '',
      /cannot be proven/,
    )
  })
})
