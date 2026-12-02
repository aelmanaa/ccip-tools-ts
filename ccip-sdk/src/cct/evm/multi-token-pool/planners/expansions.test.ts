/**
 * Expansion goldens (E10 review M5): each planner rule on an injected record state, through the
 * planners' read table (`PlannerContext.reads`), no RPC. One case per rule the review's mutants
 * break: onboarding O1-O8, enable N1/N2/N5-N7, removal R1-R4.
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { getAddress } from 'ethers'

import type { EVMChain } from '../../../../evm/index.ts'
import { CCTParamsInvalidError } from '../../../errors.ts'
import {
  C1,
  REMOTE_A,
  RPOOL,
  empty,
  inlineLane,
} from '../../pool-config-manager/projection.test.helpers.ts'
import {
  type MultiTokenPoolRecordChange,
  type MultiTokenPoolRecordState,
  applyMultiTokenPoolRecordChanges,
} from '../../pool-config-manager/projection.ts'
import type { PlannerContext, StepSpec } from './context.ts'
import { expandEnablement, parseEnablement } from './enable-chain.ts'
import { guardsOf } from './flow-common.ts'
import { expandOnboarding, parseOnboarding } from './onboard.ts'
import { expandRemoval, parseRemoval } from './remove-token.ts'
import { expandDataProvider, parseDataProvider } from './set-provider.ts'
import type { EnableMultiTokenPoolChainParams, OnboardMultiTokenPoolTokensParams } from './types.ts'

const POOL = getAddress('0x' + '91'.repeat(20))
const PCM = getAddress('0x' + 'cc'.repeat(20))
const TAR = getAddress('0x' + 'ad'.repeat(20))
const ROUTER = getAddress('0x' + '0b'.repeat(20))
const OPERATOR = getAddress('0x' + 'e0'.repeat(20))
const T1 = getAddress('0x' + 'a1'.repeat(20))
const T2 = getAddress('0x' + 'a2'.repeat(20))
const C2 = 14767482510784806043n
const SEPOLIA = 16015286601757825753n

/** A record state from changes, with a registered profile for every listed token. */
function stateOf(
  changes: MultiTokenPoolRecordChange[],
  registered: string[] = [],
): MultiTokenPoolRecordState {
  const s = applyMultiTokenPoolRecordChanges(empty(), changes)
  for (const t of registered) {
    const profile = {
      tokenAddress: t,
      isRegistered: true,
      localDecimals: 18,
      lockOrBurnFlavor: 'burn' as const,
      allowedFinality: { finalityDepth: 0 },
      lockOrBurnAddress: null,
      additionalPoolDataProvider: null,
    }
    const at = s.tokens.find((x) => getAddress(x.tokenAddress) === t)
    if (at) at.profile = profile
    else
      s.tokens.push({
        tokenAddress: t,
        isOutboundPaused: false,
        isInboundPaused: false,
        policies: {
          connection: null,
          remotePool: null,
          rateLimit: null,
          fee: null,
          destOverhead: null,
          security: null,
        },
        inline: {
          connection: [],
          remotePool: [],
          rateLimit: [],
          fee: [],
          destOverhead: [],
          security: [],
        },
        profile,
      })
  }
  return s
}

/** A context whose reads answer from `state`; the registry names `registryPool` (default: none). */
function ctxOf(
  state: MultiTokenPoolRecordState,
  o: {
    landed?: string[]
    registryPool?: string
    pendingAdmin?: string
    getChain?: PlannerContext['getChain']
    providerData?: string
    /** A31: the peer's side; whether the new provider accepts what the peer sends; the peer's stop. */
    peer?: { sends: string; acceptsOurs: boolean } | { unread: string }
    accepts?: boolean
    peerStopped?: boolean
    providerRefused?: string
    /** C5: the remote side's destGasOverhead toward this chain. */
    remoteGas?: number
    /** Minor 7: the remote side's budget cannot be read. */
    remoteGasUnread?: string
  } = {},
): PlannerContext {
  const chain = {
    network: { name: 'ethereum-testnet-sepolia', chainSelector: SEPOLIA },
    getTokenAdminRegistryFor: async () => TAR,
    getRegistryTokenConfig: async () => ({ administrator: OPERATOR, tokenPool: o.registryPool }),
  } as unknown as EVMChain
  return {
    operation: 'op',
    chain,
    pool: POOL,
    pcm: { address: PCM, version: '2.1.0-dev' as never },
    actor: OPERATOR,
    thresholds: {},
    landed: new Set(o.landed ?? []),
    runId: 'r1',
    ...(o.getChain && { getChain: o.getChain }),
    reads: {
      latestBlock: async () => 100,
      recordState: async () =>
        ({ state: structuredClone(state), staticConfig: {} as never }) as never,
      fillProviderAnswers: async () => {},
      readProviderAnswers: async () => [],
      providerData: async () =>
        o.providerRefused !== undefined
          ? ({ refused: o.providerRefused } as never)
          : { data: o.providerData ?? '0x' },
      peerProviderSide: async () =>
        o.peer && 'unread' in o.peer
          ? o.peer
          : { registryPool: RPOOL, ...(o.peer ?? { sends: '0x', acceptsOurs: true }) },
      providerAccepts: async () => o.accepts ?? true,
      // a readable budget unless the case sets one (300,000 covers every floor here)
      remoteGasBudget: async () =>
        o.remoteGasUnread
          ? { unread: o.remoteGasUnread, attestable: true }
          : { gas: o.remoteGas ?? 300_000, source: 'pool' as const },
      ...(o.peerStopped !== undefined && {
        remoteStop: async () =>
          o.peerStopped
            ? { stopped: true as const }
            : { stopped: false as const, reason: 'still sends' },
      }),
      isMinter: async () => true,
      isBurner: async () => true,
      registryEntry: async () => ({
        ...(o.pendingAdmin
          ? { pendingAdministrator: o.pendingAdmin }
          : { administrator: OPERATOR }),
        ...(o.registryPool && { tokenPool: o.registryPool }),
      }),
    },
  }
}

const names = (specs: StepSpec<string>[]) => specs.map((s) => s.step.name)
const byName = (specs: StepSpec<string>[], name: string) =>
  specs.filter((s) => s.step.name === name)
const refusedAt = (param: RegExp) => (e: unknown) =>
  e instanceof CCTParamsInvalidError && param.test(String(e.context.param))

// ─── onboarding ──────────────────────────────────────────────────────────────────────────────

const token = (
  tokenAddress = T1,
  remote = [C1],
): OnboardMultiTokenPoolTokensParams['tokens'][number] => ({
  tokenAddress,
  policy: 'p',
  remoteTokens: remote.map((c) => ({
    remoteChainSelector: c,
    remoteTokenAddress: REMOTE_A,
    remoteTokenDecimals: 18,
  })),
  evm: {
    lockOrBurnFlavor: 'burn',
    allowedFinality: { finalityDepth: 0 },
    lockOrBurnAddress: null,
    additionalPoolDataProvider: null,
  },
})
const onboard = (
  state: MultiTokenPoolRecordState,
  tokens = [token()],
  o: Parameters<typeof ctxOf>[1] = {},
  unpause = true,
) =>
  expandOnboarding(
    ctxOf(state, o),
    parseOnboarding('op', { poolAddress: POOL, registryAddress: ROUTER, tokens, unpause }),
  )
/** Policy p opens C1 to every token of the policy. */
const openC1: MultiTokenPoolRecordChange = {
  kind: 'setPolicyRecord',
  type: 'connection',
  record: { policyName: 'p', remoteChainSelector: C1, onlySubsetTokens: false },
}

describe('onboarding expansion goldens', () => {
  it('O3/O4: a new token is paused first, by a run-scoped step naming it', async () => {
    const { specs } = await onboard(stateOf([openC1]))
    const [pause] = byName(specs, 'pauseNewTokens')
    assert.ok(pause, names(specs).join(', '))
    assert.match(pause.step.id, /\/pauseMultiTokenPoolTokens\/.*\/run-r1$/)
    assert.deepEqual(pause.step.inputs.tokenAddresses, [T1])
  })

  it('O1: refuses an open chain the token would get but does not list (exact lane set)', async () => {
    const openC2: MultiTokenPoolRecordChange = {
      kind: 'setPolicyRecord',
      type: 'connection',
      record: { policyName: 'p', remoteChainSelector: C2, onlySubsetTokens: false },
    }
    await assert.rejects(onboard(stateOf([openC1, openC2])), refusedAt(/^tokens\[0\]/))
  })

  it('O2: refuses a listed chain no connection record or inline connection reaches', async () => {
    await assert.rejects(onboard(stateOf([])), refusedAt(/^tokens\[0\]/))
  })

  it('m6: refuses a lane the token already has outside the list (inline, or subset membership)', async () => {
    const inlineC2: MultiTokenPoolRecordChange = {
      kind: 'setInline',
      type: 'connection',
      record: { tokenAddress: T1, remoteChainSelector: C2, remoteToken: REMOTE_A },
    }
    await assert.rejects(
      onboard(stateOf([openC1, inlineC2])),
      refusedAt(/^tokens\[0\]\.remoteTokens$/),
    )
    const subsetC2: MultiTokenPoolRecordChange[] = [
      {
        kind: 'setPolicyRecord',
        type: 'connection',
        record: { policyName: 'p', remoteChainSelector: C2, onlySubsetTokens: true },
      },
      { kind: 'updateSubsetTokens', policyName: 'p', remoteChainSelector: C2, add: [T1] },
    ]
    await assert.rejects(
      onboard(stateOf([openC1, ...subsetC2])),
      refusedAt(/^tokens\[0\]\.remoteTokens$/),
    )
  })

  it('O7: refuses counterpart decimals the remote token does not have', async () => {
    const remote: PlannerContext['getChain'] = async () => {
      const { EVMChain: Ctor } = await import('../../../../evm/index.ts')
      return Object.assign(Object.create(Ctor.prototype) as EVMChain, {
        getTokenInfo: async () => ({ decimals: 6 }),
      })
    }
    await assert.rejects(
      onboard(stateOf([openC1]), [token()], { getChain: remote }),
      refusedAt(/^tokens\[0\]\.remoteTokens\[0\]\.remoteTokenDecimals$/),
    )
  })

  it('O5: the unpause lifts only a pause this run planned or landed, never a pause found', async () => {
    // planned in this run: the unpause depends on it
    const planned = await onboard(stateOf([openC1]))
    const [unpause] = byName(planned.specs, 'unpauseTokens')
    const [pause] = byName(planned.specs, 'pauseNewTokens')
    assert.ok(unpause?.step.dependsOn.includes(pause!.step.id))
    // a token paused before the run: no pause step, and no unpause
    const found = stateOf([openC1, { kind: 'setTokenPause', tokenAddress: T1, outbound: true }])
    const fresh = await onboard(found)
    assert.deepEqual(byName(fresh.specs, 'unpauseTokens'), [])
    // the same state with this run's pause landed: its token is lifted
    const landed = await onboard(found, [token()], { landed: [pause!.step.id] })
    assert.deepEqual(byName(landed.specs, 'unpauseTokens')[0]?.step.inputs.tokenAddresses, [T1])
  })

  it('R-M1: a paused token no known pause of this run explains blocks, naming landedStepIds (never a silent end)', async () => {
    const found = stateOf([openC1, { kind: 'setTokenPause', tokenAddress: T1, outbound: true }])
    const r = await onboard(found)
    assert.deepEqual(byName(r.specs, 'unpauseTokens'), [])
    assert.match(r.blockedBy?.reason ?? '', /landedStepIds/)
  })

  it('R-M2: a resume whose chunk lists other tokens never maps the pause onto them', async () => {
    const T0 = getAddress('0x' + 'a0'.repeat(20))
    const T3 = getAddress('0x' + 'a3'.repeat(20))
    const pause = (t: string): MultiTokenPoolRecordChange => ({
      kind: 'setTokenPause',
      tokenAddress: t,
      outbound: true,
    })
    // T0 is paused by someone else; the run pauses T1 (the mask's second bit)
    const plan = await onboard(stateOf([openC1, pause(T0)]), [token(T0), token(T1)])
    const pauseId = byName(plan.specs, 'pauseNewTokens')[0]!.step.id
    // resumed with T3 (paused by someone else) inserted before T1: the same chunk key, so a positional
    // mask would now name T3, lift it, and leave T1 paused
    const after = stateOf([openC1, pause(T0), pause(T1), pause(T3)])
    const r = await onboard(after, [token(T0), token(T3), token(T1)], { landed: [pauseId] })
    for (const u of byName(r.specs, 'unpauseTokens'))
      assert.ok(!(u.step.inputs.tokenAddresses as string[]).includes(T3), 'never lifts T3')
    assert.match(r.blockedBy?.reason ?? '', /another token list/)
  })

  it('O6: the connection assignment confirms the lanes it opens', async () => {
    const { specs } = await onboard(stateOf([openC1]))
    const [assign] = byName(specs, 'assignConnectionPolicy')
    assert.ok(assign, names(specs).join(', '))
    assert.ok('confirmOpening' in assign.step.inputs, Object.keys(assign.step.inputs).join(', '))
  })

  it('O8: the unpause waits for the lane check, and the check for every write', async () => {
    const { specs } = await onboard(stateOf([openC1]))
    const [check] = byName(specs, 'checkLanes')
    const [unpause] = byName(specs, 'unpauseTokens')
    assert.ok(unpause!.step.dependsOn.includes(check!.step.id))
    for (const s of specs.filter((x) => x.run && x.step.name !== 'unpauseTokens'))
      assert.ok(check!.step.dependsOn.includes(s.step.id), `check waits for ${s.step.name}`)
  })

  it('P4-B1: a proposed administrator is seen: accept it as that address, never register again', async () => {
    const { specs } = await onboard(stateOf([openC1]), [token()], { pendingAdmin: OPERATOR })
    assert.deepEqual(byName(specs, 'registerAdmin'), [])
    assert.equal(byName(specs, 'acceptAdmin')[0]?.step.signer.address, OPERATOR)
    // a proposed administrator who is not this run's actor signs it: the step is theirs
    const other = getAddress('0x' + 'e1'.repeat(20))
    const r = await onboard(stateOf([openC1]), [token()], { pendingAdmin: other })
    assert.equal(byName(r.specs, 'acceptAdmin')[0]?.step.signer.address, other)
  })

  it('UID bytes: refuses a lane whose provider data will not fit its destBytesOverhead (224 > 192)', async () => {
    const priced = (destBytesOverhead: number): MultiTokenPoolRecordChange[] => [
      openC1,
      {
        kind: 'setPolicyRecord',
        type: 'fee',
        record: {
          policyName: 'p',
          remoteChainSelector: C1,
          feeConfig: {
            finalityFeeUSDCents: 0,
            fastFinalityFeeUSDCents: 0,
            finalityTransferFeeBps: 0,
            fastFinalityTransferFeeBps: 0,
          },
        },
      },
      {
        kind: 'setPolicyRecord',
        type: 'destOverhead',
        record: {
          policyName: 'p',
          remoteChainSelector: C1,
          destOverheadConfig: { destGasOverhead: 300_000, destBytesOverhead },
        },
      },
    ]
    const uid = token()
    uid.evm!.additionalPoolDataProvider = getAddress('0x' + 'd1'.repeat(20))
    const word = '0x' + '11'.repeat(32)
    await assert.rejects(
      onboard(stateOf(priced(192)), [uid], { providerData: word }),
      (e: unknown) =>
        refusedAt(/^tokens\[0\]$/)(e) && /224 bytes.*destBytesOverhead is 192/.test(String(e)),
    )
    // room for the 32 bytes, or a provider adding none: planned
    await onboard(stateOf(priced(224)), [uid], { providerData: word })
    await onboard(stateOf(priced(192)), [uid], { providerData: '0x' })
  })

  it('M1b: the switch requires the outbound pause (setPool requireOutboundPause)', async () => {
    const { specs } = await onboard(stateOf([openC1]))
    assert.equal(byName(specs, 'setPool')[0]?.step.inputs.requireOutboundPause, true)
  })

  it('M1: refuses a token the registry routes through another pool', async () => {
    await assert.rejects(
      onboard(stateOf([openC1]), [token()], { registryPool: getAddress('0x' + 'f0'.repeat(20)) }),
      refusedAt(/^tokens\[0\]\.tokenAddress$/),
    )
  })
})

// ─── enable a chain ──────────────────────────────────────────────────────────────────────────

const enableParams = (
  o: Partial<EnableMultiTokenPoolChainParams> = {},
): EnableMultiTokenPoolChainParams => ({
  poolAddress: POOL,
  policy: 'p',
  remoteChain: {
    remoteChainSelector: C1,
    remotePools: [{ address: RPOOL, allowLegacyPoolData: false }],
    rateLimits: {
      outbound: { enabled: false, capacity: 0n, rate: 0n },
      inbound: { enabled: false, capacity: 0n, rate: 0n },
      fastFinalityOutbound: { enabled: false, capacity: 0n, rate: 0n },
      fastFinalityInbound: { enabled: false, capacity: 0n, rate: 0n },
    },
    tokenTransferFeeConfig: {
      destGasOverhead: 300_000,
      destBytesOverhead: 192,
      finalityFeeUSDCents: 0,
      fastFinalityFeeUSDCents: 0,
      finalityTransferFeeBps: 0,
      fastFinalityTransferFeeBps: 0,
      isEnabled: true,
    },
  },
  tokenAddresses: [],
  unpause: true,
  evm: { rateLimitDecimals: 18 },
  ...o,
})
/** A remote that reports a multi-token pool (the long-data check passes). */
const mttpRemote: PlannerContext['getChain'] = async () => {
  const { EVMChain: Ctor } = await import('../../../../evm/index.ts')
  return Object.assign(Object.create(Ctor.prototype) as EVMChain, {
    typeAndVersion: async () => [
      'BurnMintMultiTokenPool',
      '2.1.0-dev',
      'BurnMintMultiTokenPool 2.1.0-dev',
    ],
  })
}
const enable = (
  state: MultiTokenPoolRecordState,
  params = enableParams(),
  o: Parameters<typeof ctxOf>[1] = {},
) => expandEnablement(ctxOf(state, { getChain: mttpRemote, ...o }), parseEnablement('op', params))

describe('enable-chain expansion goldens', () => {
  it('N1: a chain a token already reaches is never paused', async () => {
    const live = await enable(stateOf([...inlineLane(T1)], [T1]))
    assert.deepEqual(byName(live.specs, 'pauseNewChain'), [])
    const fresh = await enable(stateOf([]))
    assert.equal(byName(fresh.specs, 'pauseNewChain').length, 1)
  })

  it("A32: a chain security record that moves another token's live lane blocks up front, unless confirmed", async () => {
    const X = getAddress('0x' + '7c'.repeat(20))
    const state = stateOf(
      [
        ...inlineLane(T1, { skip: ['security'] }),
        {
          kind: 'setPolicyRecord',
          type: 'security',
          record: {
            policyName: 'p',
            remoteChainSelector: 0n,
            securityConfig: { outboundCCVs: [X], inboundCCVs: [X], hook: null },
          },
        },
        { kind: 'assignPolicy', type: 'security', tokenAddress: T1, policyName: 'p' },
      ],
      [T1],
    )
    const plan = (confirm: boolean, drained = false) => {
      const ctx = ctxOf(state, { getChain: mttpRemote })
      if (confirm) ctx.confirmSecurityChanges = [{ tokenAddress: T1, remoteChainSelector: C1 }]
      if (drained) ctx.confirmInboundDrained = [{ tokenAddress: T1, remoteChainSelector: C1 }]
      return expandEnablement(ctx, parseEnablement('op', enableParams()))
    }
    const blocked = await plan(false)
    assert.deepEqual(blocked.specs, [])
    assert.match(
      blocked.blockedBy?.reason ?? '',
      /CCVs or hook of .*evm\.confirmInboundDrained.*evm\.confirmSecurityChanges/,
    )
    assert.doesNotMatch(blocked.blockedBy?.reason ?? '', /stop those lanes first/)
    const confirmed = await plan(true)
    assert.ok(confirmed.specs.length > 0)
    // drained (the guard reads the remote side's stop at the write): not blocked here
    assert.ok((await plan(false, true)).specs.length > 0)
    assert.doesNotMatch(confirmed.blockedBy?.reason ?? '', /confirmSecurityChanges/)
  })

  it("A32 (P1 re-check): a provider change that moves another token's live remote token blocks up front", async () => {
    const PROV_A = getAddress('0x' + 'a1'.repeat(20))
    const PROV_B = getAddress('0x' + 'b2'.repeat(20))
    const R_B = getAddress('0x' + 'e9'.repeat(20))
    const state = stateOf(
      [
        ...inlineLane(T1, { skip: ['connection'] }),
        { kind: 'assignPolicy', type: 'connection', tokenAddress: T1, policyName: 'p' },
      ],
      [T1],
    )
    state.policies.connection.push({
      policyName: 'p',
      remoteChainSelector: C1,
      onlySubsetTokens: false,
      subsetTokens: [],
    })
    state.policies.remoteTokenAddressProviders.push({ policyName: 'p', provider: PROV_A })
    state.providerAnswers.push({
      provider: PROV_A,
      tokenAddress: T1,
      remoteChainSelector: C1,
      remoteToken: REMOTE_A,
    })
    const plan = (confirm: boolean) => {
      const ctx = ctxOf(state, { getChain: mttpRemote })
      ctx.reads = {
        ...ctx.reads,
        // the new provider answers another remote token for T1
        fillProviderAnswers: async (_c, s) => {
          if (!s.providerAnswers.some((a) => a.provider === PROV_B))
            s.providerAnswers.push({
              provider: PROV_B,
              tokenAddress: T1,
              remoteChainSelector: C1,
              remoteToken: R_B,
            })
        },
      }
      if (confirm) ctx.confirmSecurityChanges = [{ tokenAddress: T1, remoteChainSelector: C1 }]
      return expandEnablement(
        ctx,
        parseEnablement(
          'op',
          enableParams({ evm: { rateLimitDecimals: 18, remoteTokenAddressProvider: PROV_B } }),
        ),
      )
    }
    const blocked = await plan(false)
    assert.deepEqual(blocked.specs, [])
    assert.match(blocked.blockedBy?.reason ?? '', /the remote token of .*connection's provider/)
    assert.ok((await plan(true)).specs.length > 0)
  })

  it("A32: the caller's confirmations pass to every op as given; a planner never sets them", () => {
    const lane = { tokenAddress: T1, remoteChainSelector: C1 }
    const ctx = ctxOf(stateOf([]))
    assert.equal('confirmSecurityChanges' in guardsOf(ctx), false)
    assert.equal('confirmInboundDrained' in guardsOf(ctx), false)
    ctx.confirmSecurityChanges = [lane]
    ctx.confirmInboundDrained = [lane]
    assert.deepEqual(guardsOf(ctx).confirmSecurityChanges, [lane])
    assert.deepEqual(guardsOf(ctx).confirmInboundDrained, [lane])
  })

  it('N2: no unpause without this run landing the pause; a chain paused by someone stays paused', async () => {
    const paused = stateOf([
      { kind: 'setChainPause', remoteChainSelector: C1, outbound: true, inbound: true },
    ])
    const r = await enable(paused)
    assert.deepEqual(byName(r.specs, 'pauseNewChain'), [])
    assert.deepEqual(byName(r.specs, 'unpauseNewChain'), [])
    // never a silent end (R-M1): the block names landedStepIds
    assert.match(r.blockedBy?.reason ?? '', /landedStepIds/)
  })

  it('P4-X1: a chain paused by another run blocks even a plan that does not unpause', async () => {
    const paused = stateOf([
      { kind: 'setChainPause', remoteChainSelector: C1, outbound: true, inbound: true },
    ])
    const r = await enable(paused, enableParams({ unpause: false }))
    assert.match(r.blockedBy?.reason ?? '', /never lifted/)
  })

  it('N5: refuses rateLimitDecimals that differ from the policy record that fixed them', async () => {
    const fixed: MultiTokenPoolRecordChange = {
      kind: 'setPolicyRecord',
      type: 'rateLimit',
      record: {
        policyName: 'p',
        remoteChainSelector: C2,
        localDecimals: 6,
        rateLimits: enableParams().remoteChain.rateLimits,
      } as never,
    }
    await assert.rejects(enable(stateOf([fixed])), refusedAt(/^evm\.rateLimitDecimals$/))
  })

  it('N6: refuses an EVM remote pool not known to read long data (no getChain)', async () => {
    await assert.rejects(
      expandEnablement(ctxOf(stateOf([])), parseEnablement('op', enableParams())),
      refusedAt(/^remoteChain\.remotePools\[0\]/),
    )
  })

  it('M3a: subset adds are chunked by evm.chunkSize, one step per chunk keyed by its first token', async () => {
    const T3 = getAddress('0x' + 'a3'.repeat(20))
    const assigned = [T1, T2, T3].map((t): MultiTokenPoolRecordChange => ({
      kind: 'assignPolicy',
      type: 'connection',
      tokenAddress: t,
      policyName: 'p',
    }))
    const r = await enable(
      stateOf(assigned, [T1, T2, T3]),
      enableParams({ tokenAddresses: [T1, T2, T3], evm: { rateLimitDecimals: 18, chunkSize: 2 } }),
    )
    const adds = byName(r.specs, 'addSubsetTokens')
    assert.deepEqual(
      adds.map((a) => (a.step.inputs.add as { tokenAddress: string }[]).map((x) => x.tokenAddress)),
      [[T1, T2], [T3]],
    )
    assert.ok(adds[0]!.step.id.endsWith(T1) && adds[1]!.step.id.endsWith(T3))
  })

  it('P4-E1: an existing token admitted to a new chain gets its inline connection before its subset add', async () => {
    const assigned = [T1, T2].map((t): MultiTokenPoolRecordChange => ({
      kind: 'assignPolicy',
      type: 'connection',
      tokenAddress: t,
      policyName: 'p',
    }))
    const r = await enable(
      stateOf(assigned, [T1, T2]),
      enableParams({
        tokenAddresses: [T1, T2],
        remoteTokens: [{ tokenAddress: T1, remoteTokenAddress: REMOTE_A, remoteTokenDecimals: 18 }],
        evm: { rateLimitDecimals: 18, chunkSize: 1 },
      }),
    )
    const [inline] = byName(r.specs, 'setInlineConnections')
    const [addT1, addT2] = byName(r.specs, 'addSubsetTokens')
    assert.ok(inline && addT1 && addT2, names(r.specs).join(', '))
    // T1's add waits for T1's connection (an edge of the graph); T2 has none to wait for
    assert.ok(addT1.step.dependsOn.includes(inline.step.id))
    assert.ok(!addT2.step.dependsOn.includes(inline.step.id))
  })

  it('N7: a listed token the policy cannot take yet gets no subset add and no inline connection', async () => {
    const r = await enable(
      stateOf([], [T2]),
      enableParams({
        tokenAddresses: [T2],
        remoteTokens: [{ tokenAddress: T2, remoteTokenAddress: REMOTE_A, remoteTokenDecimals: 18 }],
      }),
    )
    assert.deepEqual(byName(r.specs, 'addSubsetTokens'), [])
    assert.deepEqual(byName(r.specs, 'setInlineConnections'), [])
    assert.ok(r.findings.some((f) => f.check === 'LANE_NOT_ADMITTED' && f.tokenAddress === T2))
  })
})

// ─── remove a token ──────────────────────────────────────────────────────────────────────────

const removeLane = (o: Parameters<typeof ctxOf>[1] = {}, evm: object = {}) =>
  expandRemoval(
    ctxOf(stateOf([...inlineLane(T1)], [T1]), o),
    parseRemoval('op', { poolAddress: POOL, tokenAddress: T1, evm }),
  )

describe('removal expansion goldens', () => {
  it('R4: the token is paused outbound first', async () => {
    const { specs } = await removeLane()
    assert.equal(specs[0]!.step.name, 'pauseOutbound')
  })

  it('R1: an EVM remote without getChain is never attested; R2: the drain needs its own confirmation', async () => {
    const lane = { tokenAddress: T1, remoteChainSelector: C1 }
    const blockOf = async (r: Awaited<ReturnType<typeof removeLane>>, name: string) =>
      byName(r.specs, name)[0]!.evaluate!()
    // the stop attested, the remote an EVM chain the planner could read: still blocked
    const attested = await removeLane(
      {},
      { confirmRemoteOutboundStopped: [lane], confirmInFlightDrained: [lane] },
    )
    assert.match(
      (await blockOf(attested, 'awaitRemoteOutboundStop'))?.reason ?? '',
      /pass getChain/,
    )
    // the drain only on its own list
    assert.match(
      (await blockOf(await removeLane(), 'awaitDrain'))?.reason ?? '',
      /confirmInFlightDrained/,
    )
    assert.equal(await blockOf(attested, 'awaitDrain'), null)
  })

  it('R2: the remote-stop attestation alone never passes the drain', async () => {
    const lane = { tokenAddress: T1, remoteChainSelector: C1 }
    const r = await removeLane({}, { confirmRemoteOutboundStopped: [lane] })
    assert.match(
      (await byName(r.specs, 'awaitDrain')[0]!.evaluate!())?.reason ?? '',
      /confirmInFlightDrained/,
    )
  })

  it('R3b: with a connection policy, the other records wait for its clear', async () => {
    const r = await expandRemoval(
      ctxOf(
        stateOf(
          [
            ...inlineLane(T1, { skip: ['connection'] }),
            { kind: 'assignPolicy', type: 'connection', tokenAddress: T1, policyName: 'p' },
            openC1,
          ],
          [T1],
        ),
      ),
      parseRemoval('op', { poolAddress: POOL, tokenAddress: T1 }),
    )
    const clear = byName(r.specs, 'clearConnectionPolicy')[0]!
    for (const s of [
      ...byName(r.specs, 'removeInlineRecords'),
      ...byName(r.specs, 'clearOtherPolicies'),
    ])
      assert.ok(
        s.step.dependsOn.includes(clear.step.id),
        `${s.step.name} waits for the connection clear`,
      )
  })

  it('R3: the other records wait for the connection to close', async () => {
    const { specs } = await removeLane()
    const clear = byName(specs, 'removeInlineConnections')[0]!
    for (const s of [
      ...byName(specs, 'removeInlineRecords'),
      ...byName(specs, 'clearOtherPolicies'),
    ])
      assert.ok(s.step.dependsOn.includes(clear.step.id), `${s.step.name} waits for the connection`)
  })
})

// ─── data provider change (A31) ──────────────────────────────────────────────────────────────

describe('data provider change expansion goldens (A31)', () => {
  const UID = getAddress('0x' + 'd1'.repeat(20))
  const registered = () => stateOf(inlineLane(T1), [T1])
  const drained = {
    evm: { confirmInFlightDrained: [{ tokenAddress: T1, remoteChainSelector: C1 }] },
  }
  const change = (o: Parameters<typeof ctxOf>[1] = {}, over: object = drained) =>
    expandDataProvider(
      ctxOf(registered(), o),
      parseDataProvider('op', { poolAddress: POOL, tokenAddress: T1, provider: UID, ...over }),
    )
  const transitions = (specs: StepSpec<string>[]) =>
    byName(specs, 'setProvider')[0]?.step.inputs.confirmProviderTransition

  it('inbound mismatch: waits for the peer to stop sending, and for the drain', async () => {
    // the new provider refuses the peer's empty data, and the peer still sends
    const live = await change({ accepts: false, peerStopped: false })
    assert.deepEqual(byName(live.specs, 'setProvider'), [])
    assert.match(live.blockedBy?.reason ?? '', /stopped/)
    // stopped, but no drain confirmed: blocked, naming both
    const notDrained = await change({ accepts: false, peerStopped: true }, {})
    assert.deepEqual(byName(notDrained.specs, 'setProvider'), [])
    assert.match(notDrained.blockedBy?.reason ?? '', /evm\.confirmInFlightDrained/)
    // stopped and drained: set with the inbound transition of that lane only; nothing of ours paused
    const ready = await change({ accepts: false, peerStopped: true })
    assert.deepEqual(transitions(ready.specs), [
      { tokenAddress: T1, remoteChainSelector: C1, directions: ['inbound'] },
    ])
    assert.deepEqual(byName(ready.specs, 'pauseOutbound'), [])
    assert.equal(byName(ready.specs, 'setProvider')[0]?.step.inputs.allowLiveProfileChange, true)
    assert.ok(
      ready.findings.some((f) => f.check === 'UID_MISMATCH' && /stays paused/.test(f.reason)),
    )
  })

  it('outbound mismatch: this run pauses, sets with the outbound transition, unpauses only after the check', async () => {
    const r = await change({ peer: { sends: '0x', acceptsOurs: false } })
    const [pause] = byName(r.specs, 'pauseOutbound')
    const [set] = byName(r.specs, 'setProvider')
    const [check] = byName(r.specs, 'checkLanes')
    const [unpause] = byName(r.specs, 'unpauseOutbound')
    assert.ok(pause && set && check && unpause, names(r.specs).join(', '))
    assert.match(pause.step.id, /\/run-r1$/)
    assert.deepEqual(set.step.dependsOn, [pause.step.id])
    assert.deepEqual(transitions(r.specs), [
      { tokenAddress: T1, remoteChainSelector: C1, directions: ['outbound'] },
    ])
    assert.deepEqual(check.step.dependsOn, [set.step.id])
    assert.ok(
      unpause.step.dependsOn.includes(check.step.id),
      'the unpause waits for the clean check',
    )
  })

  it('no mismatch: a changed validator still waits for the drain (messages sent before the peer changed)', async () => {
    const r = await change({}, {})
    assert.deepEqual(byName(r.specs, 'setProvider'), [])
    assert.match(r.blockedBy?.reason ?? '', /evm\.confirmInFlightDrained/)
    const ok = await change()
    assert.equal(transitions(ok.specs), undefined)
    assert.equal(ok.blockedBy, undefined)
  })

  it('C5: blocks while the remote budget toward this chain is below the floor with the provider', async () => {
    const short = await change({ remoteGas: 200_000 })
    assert.deepEqual(byName(short.specs, 'setProvider'), [])
    assert.match(short.blockedBy?.reason ?? '', /destGasOverhead 200000 \(pool\), below 230000/)
    const enough = await change({ remoteGas: 230_000 })
    assert.equal(byName(enough.specs, 'setProvider').length, 1)
    assert.equal(enough.blockedBy, undefined)
    // a hook on this lane runs in the same release (M10): 330,000 then
    const hooked = await expandDataProvider(
      ctxOf(stateOf(inlineLane(T1, { hook: getAddress('0x' + 'ce'.repeat(20)) }), [T1]), {
        remoteGas: 300_000,
      }),
      parseDataProvider('op', { poolAddress: POOL, tokenAddress: T1, provider: UID, ...drained }),
    )
    assert.match(hooked.blockedBy?.reason ?? '', /below 330000/)
    // an unreadable budget is never enough (minor 7): blocked unless attested
    const unread = await change({ remoteGasUnread: 'Solana' })
    assert.deepEqual(byName(unread.specs, 'setProvider'), [])
    assert.match(unread.blockedBy?.reason ?? '', /evm\.confirmRemoteGasBudget/)
    const attested = await change(
      { remoteGasUnread: 'Solana' },
      { evm: { ...drained.evm, confirmRemoteGasBudget: [C1] } },
    )
    assert.equal(byName(attested.specs, 'setProvider').length, 1)
  })

  it('A18: a UID provider the factory does not map the token to is refused first, before any step', async () => {
    let peerRead = false
    const ctx = ctxOf(registered(), { providerRefused: 'TokenNotFromFactory' })
    ctx.reads = {
      ...ctx.reads,
      peerProviderSide: async () => {
        peerRead = true
        return { sends: '0x', acceptsOurs: true, registryPool: RPOOL }
      },
    }
    await assert.rejects(
      expandDataProvider(
        ctx,
        parseDataProvider('op', { poolAddress: POOL, tokenAddress: T1, provider: UID, ...drained }),
      ),
      (e: unknown) => refusedAt(/^provider$/)(e) && /TokenNotFromFactory/.test(String(e)),
    )
    assert.equal(peerRead, false, 'refused before the peer is read')
  })

  it('an unread peer blocks; the provider already set plans nothing', async () => {
    const unread = await change({ peer: { unread: 'no getChain' } })
    assert.deepEqual(byName(unread.specs, 'setProvider'), [])
    assert.match(unread.blockedBy?.reason ?? '', /cannot be read/)
    const already = await expandDataProvider(
      ctxOf(registered()),
      parseDataProvider('op', { poolAddress: POOL, tokenAddress: T1, provider: null }),
    )
    assert.deepEqual(already.specs, [])
  })

  it('refuses a drain attestation for another token, and a missing provider', () => {
    assert.throws(
      () =>
        parseDataProvider('op', {
          poolAddress: POOL,
          tokenAddress: T1,
          provider: UID,
          evm: { confirmInFlightDrained: [{ tokenAddress: T2, remoteChainSelector: C1 }] },
        }),
      refusedAt(/^evm\.confirmInFlightDrained\[0\]\.tokenAddress$/),
    )
    assert.throws(
      () => parseDataProvider('op', { poolAddress: POOL, tokenAddress: T1 } as never),
      refusedAt(/^provider$/),
    )
  })
})
