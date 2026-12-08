/**
 * Expansion goldens of the Solana planners (S6 review M7) over a faked state read (the expansions
 * are pure over `OnboardingInputs` / `EnablementInputs` / `RemovalInputs`): the step names, ids and
 * dependencies per flow, the §4.1 cases (never pauses a live chain, blocks live admission without
 * the acknowledgement, leaves a foreign pause in place), stable chunk ids under partial landing
 * (M1), run-scoped pauses (M2), live-chain onboarding through paused creation (M6), batched removal
 * and the remote-stop attestation rules (M4).
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from '@solana/spl-token'
import { Keypair, PublicKey } from '@solana/web3.js'

import '../../../../index.ts'
import { networkInfo } from '../../../../networks.ts'
import type { SolanaChain } from '../../../../solana/index.ts'
import { CCTParamsInvalidError } from '../../../errors.ts'
import { selectReady } from '../../../multi-token-pool-plan-engine.ts'
import type { TokenOnboardingStepName } from '../../onboarding/onboard-token.ts'
import { deriveTokenPoolFeeVaultPda } from '../../programs/token-pool.ts'
import type { PoolState } from '../remote-lane.ts'
import { emptyPoolGroupRoles } from '../roles.ts'
import type {
  GetPoolGroupChainResult,
  GetPoolGroupLaneResult,
  GetPoolGroupResult,
  PoolGroupMember,
} from '../types.ts'
import type { PlannerContext } from './context.ts'
import { type EnablementInputs, expandEnablementFrom, parseEnablement } from './enable-chain.ts'
import { type PlanState, membershipApproverOf } from './flow-common.ts'
import {
  type OnboardingInputs,
  expandOnboardingFrom,
  parseOnboarding,
  refuseLivePool,
} from './onboard.ts'
import {
  type RemovalInputs,
  expandRemovalFrom,
  feeVaultOf,
  parseRemoval,
  remoteStopOf,
} from './remove-token.ts'
import { evaluatePlan } from './run.ts'

const SEPOLIA = networkInfo('ethereum-testnet-sepolia').chainSelector
const OWNER = Keypair.generate().publicKey.toBase58()
const GROUP = Keypair.generate().publicKey
const PROGRAM = Keypair.generate().publicKey
const POOL = '0x2222222222222222222222222222222222222222'
const NET = networkInfo('solana-devnet').name
const FEE = {
  destGasOverhead: 200_000,
  destBytesOverhead: 192,
  finalityFeeUSDCents: 0,
  fastFinalityFeeUSDCents: 0,
  finalityTransferFeeBps: 0,
  fastFinalityTransferFeeBps: 0,
  isEnabled: true,
}
const BUCKETS = {
  outbound: { enabled: false },
  inbound: { enabled: false },
  fastFinalityOutbound: { enabled: false },
  fastFinalityInbound: { enabled: false },
}

/** Sorted fresh mints, so chunk keys are predictable. */
const mints = (n: number) =>
  Array.from({ length: n }, () => Keypair.generate().publicKey.toBase58()).sort()
/** The EVM counterpart of mint `i` (distinct, so REMOTE_TOKEN_SHARED never applies). */
const remoteOf = (i: number) => `0x${(i + 1).toString(16).padStart(40, '0')}`

function ctxOf(landed: string[] = [], runId = 'r1', squads = false): PlannerContext {
  return {
    operation: 'test',
    chain: { network: networkInfo('solana-devnet') } as unknown as SolanaChain,
    ref: { program: PROGRAM, group: GROUP },
    payer: OWNER,
    actor: OWNER,
    landed: new Set(landed),
    runId,
    squads,
  }
}

const group = {
  owner: OWNER,
  poolGroupId: 'gid',
  remoteChainSelectors: [SEPOLIA],
  admin: { delay: 0n, pendingDelay: null, transferSchedule: null, feeRecipient: OWNER },
  openMembership: false,
  roles: { ...emptyPoolGroupRoles(), CONFIG_ROLE: [OWNER] },
  // a 2h group bound at creation
  parity: {
    rateLimitDecimals: 9,
    parityCutover: false,
    bindingSession: null,
    bindingSessionCounter: 0,
  },
}
function record(over: Partial<GetPoolGroupChainResult> = {}): GetPoolGroupChainResult {
  return {
    laneMode: 'all-members',
    drivenLanesPaused: false,
    groupPaused: false,
    pausedOutbound: false,
    pausedInbound: false,
    subsetTokens: [],
    inheritsDefault: [],
    inherits: {
      connection: false,
      remotePool: false,
      fee: false,
      destOverhead: false,
      rateLimit: false,
      security: false,
    },
    policy: {
      connection: {
        remotePools: [{ address: POOL, allowLegacyPoolData: false }],
        poolDataFormat: 'long',
      },
      fee: { tokenTransferFeeConfig: FEE },
      rateLimit: BUCKETS,
    },
    ...over,
  } as unknown as GetPoolGroupChainResult
}
function member(mint: string, i: number, listed = true): PoolGroupMember {
  return {
    tokenAddress: mint,
    poolGroupAddress: GROUP.toBase58(),
    remoteTokens: listed
      ? [{ remoteChainSelectors: [SEPOLIA], token: remoteOf(i), decimals: 18 }]
      : [],
  } as unknown as PoolGroupMember
}
function lane(mint: string, over: Partial<GetPoolGroupLaneResult> = {}): GetPoolGroupLaneResult {
  return {
    tokenAddress: mint,
    remoteChainSelector: SEPOLIA,
    kind: 'driven',
    poolGroupAddress: GROUP.toBase58(),
    pausedOutbound: false,
    pausedInbound: false,
    classSource: null,
    typeSource: null,
    ccvCopy: null,
    ...over,
  } as unknown as GetPoolGroupLaneResult
}
function stateOf(
  r: GetPoolGroupChainResult | undefined,
  members: PoolGroupMember[] = [],
  lanes: GetPoolGroupLaneResult[] = [],
  owners: string[] = [],
): PlanState {
  return {
    slot: 1n,
    group: group as unknown as GetPoolGroupResult,
    records: new Map(r ? [[SEPOLIA, r]] : []),
    members: new Map(members.map((m) => [m.tokenAddress, m])),
    lanes: new Map(lanes.map((l) => [`${l.tokenAddress}:${SEPOLIA}`, l])),
    poolOwners: new Map(owners.map((m) => [m, OWNER])),
  }
}

const onboardParams = (ms: string[], extra: Record<string, unknown> = {}) =>
  parseOnboarding({
    poolProgramAddress: PROGRAM.toBase58(),
    poolGroupAddress: GROUP.toBase58(),
    tokens: ms.map((tokenAddress, i) => ({
      tokenAddress,
      remoteTokens: [
        { remoteChainSelector: SEPOLIA, remoteTokenAddress: remoteOf(i), remoteTokenDecimals: 18 },
      ],
    })),
    payer: OWNER,
    ...extra,
  }).parsed
const inputs = (state: PlanState): OnboardingInputs => ({
  state,
  tokenSteps: new Map(),
  policies: new Map(),
})
const ids = (specs: { step: { id: string } }[]) => specs.map((s) => s.step.id)
const names = (specs: { step: { name: string } }[]) => specs.map((s) => s.step.name)
const id = (...parts: (string | bigint)[]) => [NET, GROUP.toBase58(), ...parts].join('/')
const pauseId = (run = 'r1') => id('pausePoolGroupChainLanes', SEPOLIA, `run-${run}`)

describe('onboarding goldens', () => {
  it('S9d review minor 4: a join that stops an acknowledged lane waits for its remote stop and drain first', async () => {
    const ms = mints(2)
    const state = stateOf(record({ drivenLanesPaused: true }), [], [], ms)
    const stop = { tokenAddress: ms[0]!, remoteChainSelector: SEPOLIA + 9n }
    const plan = (solana: Record<string, unknown>) =>
      expandOnboardingFrom(
        ctxOf([pauseId()]),
        onboardParams(ms, { solana: { acknowledgeStoppedLanes: [stop], ...solana } }),
        inputs(state),
      )
    const x = plan({})
    const join = x.specs.find((s) => s.step.name === 'joinPoolGroup')!
    assert.deepEqual(join.step.inputs.acknowledgeStoppedLanes, [stop])
    const drain = x.specs.find((s) => s.step.name === 'awaitDrain')!
    assert.ok(join.step.dependsOn.includes(drain.step.id))
    assert.ok(names(x.specs).includes('awaitRemoteOutboundStop'))
    assert.match((await drain.evaluate!())!.reason, /solana\.confirmInFlightDrained/)
    const attested = plan({ confirmInFlightDrained: [stop] })
    assert.equal(await attested.specs.find((s) => s.step.name === 'awaitDrain')!.evaluate!(), null)
  })

  it('S9d: on a 2h program a version-3 group listing no fee tokens lists them before the first join', () => {
    const ms = mints(2)
    const state = stateOf(record({ drivenLanesPaused: true }), [], [], ms)
    const v3 = { ...state, group: { ...state.group!, version: 3, registry: null } }
    const x = expandOnboardingFrom(ctxOf([pauseId()]), onboardParams(ms), {
      ...inputs(v3 as PlanState),
      parity2h: true,
    })
    const fee = x.specs.find((s) => s.step.name === 'setPoolGroupFeeTokens')!
    assert.equal(fee.step.inputs.feeTokens, 'billing')
    for (const j of x.specs.filter((s) => s.step.name === 'joinPoolGroup'))
      assert.ok(j.step.dependsOn.includes(fee.step.id))
    // solana.feeTokens overrides; a group that lists some already, or a 2g program, gets none
    const given = Keypair.generate().publicKey.toBase58()
    const custom = expandOnboardingFrom(
      ctxOf([pauseId()]),
      onboardParams(ms, { solana: { feeTokens: [given] } }),
      { ...inputs(v3 as PlanState), parity2h: true },
    )
    assert.deepEqual(
      custom.specs.find((s) => s.step.name === 'setPoolGroupFeeTokens')!.step.inputs.feeTokens,
      [given],
    )
    // S9d review M3: a version-2 registry holds its list (an empty one is a value, warned)
    const listedAs = (feeTokens: string[]) =>
      ({
        ...v3,
        group: { ...v3.group, registry: { version: 2, feeTokens } },
      }) as unknown as PlanState
    const empty = expandOnboardingFrom(ctxOf([pauseId()]), onboardParams(ms), {
      ...inputs(listedAs([])),
      parity2h: true,
    })
    assert.ok(!names(empty.specs).includes('setPoolGroupFeeTokens'))
    assert.ok(empty.findings.some((f) => f.check === 'FEE_TOKEN_UNLISTED'))
    for (const [st, p2h] of [
      [listedAs([given]), true],
      [v3 as PlanState, false],
    ] as const)
      assert.ok(
        !names(
          expandOnboardingFrom(ctxOf([pauseId()]), onboardParams(ms), {
            ...inputs(st),
            parity2h: p2h,
          }).specs,
        ).includes('setPoolGroupFeeTokens'),
      )
  })

  it('behind this run’s chain pause: join, materialize, check, unpause (§5.1)', () => {
    const ms = mints(2)
    const x = expandOnboardingFrom(
      ctxOf([pauseId()]),
      onboardParams(ms, { unpause: true }),
      inputs(stateOf(record({ drivenLanesPaused: true }), [], [], ms)),
    )
    assert.equal(x.blockedBy, undefined)
    assert.deepEqual(names(x.specs), [
      'joinPoolGroup',
      'materializePoolGroupLanes',
      'checkLanes',
      'unpausePoolGroupChainLanes',
    ])
    assert.deepEqual(ids(x.specs).slice(0, 2), [
      id('joinPoolGroup', ms[0]!),
      id('materializePoolGroupLanes', SEPOLIA, ms[0]!),
    ])
    assert.equal(x.specs[3]!.step.id, id('unpausePoolGroupChainLanes', SEPOLIA, 'run-r1'))
    assert.deepEqual(x.specs[3]!.step.dependsOn, [id('checkLanes')])
  })

  it('live P4-S1: a closed group with a separate approver: the join is co-signed by it, and is its step', () => {
    const ms = mints(1)
    const APPROVER = Keypair.generate().publicKey.toBase58()
    const base = stateOf(record({ drivenLanesPaused: true }), [], [], ms)
    const withRoles = (over: object) => ({ ...base, group: { ...base.group!, ...over } })
    const joinOf = (state: PlanState) =>
      expandOnboardingFrom(ctxOf([pauseId()]), onboardParams(ms), inputs(state)).specs.find(
        (sp) => sp.step.operation === 'joinPoolGroup',
      )!.step
    // the actor (pool owner) holds no approving role: the TOKEN_MANAGER holder co-signs
    const separated = joinOf(
      withRoles({ roles: { ...emptyPoolGroupRoles(), TOKEN_MANAGER_ROLE: [APPROVER] } }),
    )
    assert.equal(separated.inputs.groupApprover, APPROVER)
    assert.equal(separated.inputs.authority, OWNER)
    assert.equal(separated.signer.address, APPROVER)
    assert.deepEqual(separated.signer.anyOf, ['CONFIG_ROLE', 'TOKEN_MANAGER_ROLE'])
    // the actor approves itself: its own step, co-signer = itself
    const self = joinOf(base)
    assert.equal(self.inputs.groupApprover, OWNER)
    assert.equal(self.signer.kind, 'pool-owner')
    // open membership: no co-signer
    assert.equal(joinOf(withRoles({ openMembership: true })).inputs.groupApprover, undefined)
  })

  it('review minor 3: a closed group no one can approve for blocks its joins instead of failing at send', () => {
    const ms = mints(1)
    const base = stateOf(record({ drivenLanesPaused: true }), [], [], ms)
    const none = { ...base, group: { ...base.group!, roles: emptyPoolGroupRoles() } }
    const x = expandOnboardingFrom(ctxOf([pauseId()]), onboardParams(ms), inputs(none))
    assert.match(String(x.blockedBy?.reason), /no one holds CONFIG_ROLE or TOKEN_MANAGER_ROLE/)
    assert.ok(x.blockedBy?.steps?.includes(id('joinPoolGroup', ms[0]!)))
    // a group this run creates: the grants the create step makes decide
    const ctx = ctxOf()
    const other = Keypair.generate().publicKey.toBase58()
    assert.equal(membershipApproverOf(ctx, { created: { initialRoles: {} } }), null)
    assert.equal(
      membershipApproverOf(ctx, { created: { initialRoles: { FEE_ROLE: [other] } } }),
      null,
    )
    assert.equal(
      membershipApproverOf(ctx, { created: { initialRoles: { CONFIG_ROLE: [other] } } }),
      other,
    )
    assert.equal(membershipApproverOf(ctx, { created: { openMembership: true } }), undefined)
  })

  it('review R3-M1: under Squads, setPool waits for a lookup table created outside the vault batch', () => {
    const ms = mints(1)
    const state = stateOf(record({ drivenLanesPaused: true }), [], [], ms)
    const withSteps = (names: TokenOnboardingStepName[]): OnboardingInputs => ({
      ...inputs(state),
      tokenSteps: new Map([[ms[0]!, names]]),
    })
    const plan = (squads: boolean, names: TokenOnboardingStepName[], extra = {}) =>
      expandOnboardingFrom(
        ctxOf([pauseId()], 'r1', squads),
        onboardParams(ms, extra),
        withSteps(names),
      )
    // the table would be created in the vault batch: blocked on its creation, naming the way out
    const creating = plan(true, ['createLookupTable', 'setPool'])
    assert.ok(creating.blockedBy?.steps?.includes(id('createLookupTable', ms[0]!)))
    assert.match(String(creating.blockedBy?.reason), /poolLookupTableAddress/)
    // no table at all: setPool itself is blocked
    assert.ok(plan(true, ['setPool']).blockedBy?.steps?.includes(id('setPool', ms[0]!)))
    // a wallet run, or a table given: no block
    assert.equal(plan(false, ['createLookupTable', 'setPool']).blockedBy, undefined)
    const given = plan(true, ['setPool'], {
      tokens: [
        {
          tokenAddress: ms[0]!,
          remoteTokens: [
            {
              remoteChainSelector: SEPOLIA,
              remoteTokenAddress: remoteOf(0),
              remoteTokenDecimals: 18,
            },
          ],
          solana: { poolLookupTableAddress: Keypair.generate().publicKey.toBase58() },
        },
      ],
    })
    assert.equal(given.blockedBy, undefined)
  })

  it('a created chain record takes its sections dependencies first: DestOverhead before a long RemotePool', () => {
    const ms = mints(1)
    const bare = stateOf(undefined, [], [], ms)
    const state = { ...bare, group: null }
    const sectionsOf = (
      order: 'connection-first' | 'fee-first',
      format: 'long' | 'legacy' = 'long',
    ) => {
      const connection = { recordType: 'remotePool' as const, poolDataFormat: format }
      const fee = {
        recordType: 'destOverhead' as const,
        destGasOverhead: format === 'long' ? 90_000 : 0,
        destBytesOverhead: format === 'long' ? 300 : 0,
      }
      const x = expandOnboardingFrom(
        ctxOf(),
        parseOnboarding({
          poolProgramAddress: PROGRAM.toBase58(),
          poolGroupId: Keypair.generate().publicKey.toBase58(),
          tokens: ms.map((tokenAddress) => ({ tokenAddress, remoteTokens: [] })),
          payer: OWNER,
          solana: {
            create: {
              rateLimitDecimals: 9,
              chains: [
                {
                  remoteChainSelector: SEPOLIA,
                  sections: order === 'fee-first' ? [fee, connection] : [connection, fee],
                },
              ],
            },
          },
        }).parsed,
        inputs(state),
      )
      return x.specs
        .filter((sp) => sp.step.name === 'setPoolGroupDefaults')
        .map((sp) => sp.step.id.split('/').at(-1))
    }
    // whatever the input order, DestOverhead (its dest bytes) is written before RemotePool
    assert.deepEqual(sectionsOf('connection-first'), ['destOverhead', 'remotePool'])
    assert.deepEqual(sectionsOf('fee-first'), ['destOverhead', 'remotePool'])
    // review S4: RemotePool moving to legacy data goes first, so DestOverhead may then be lowered
    assert.deepEqual(sectionsOf('fee-first', 'legacy'), ['remotePool', 'destOverhead'])
    assert.deepEqual(sectionsOf('connection-first', 'legacy'), ['remotePool', 'destOverhead'])
  })

  it('N1: no fee recipient blocks the joins, naming FEE_COLLECTOR_ROLE and setPoolGroupFeeRecipient', () => {
    const ms = mints(2)
    const state = stateOf(record({ drivenLanesPaused: true }), [], [], ms)
    const noRecipient = {
      ...state,
      group: { ...state.group!, admin: { ...state.group!.admin, feeRecipient: null } },
    }
    const x = expandOnboardingFrom(ctxOf([pauseId()]), onboardParams(ms), inputs(noRecipient))
    const block = x.blockedBy
    assert.ok(block)
    assert.match(block.reason, /FEE_COLLECTOR_ROLE/)
    assert.match(block.reason, /setPoolGroupFeeRecipient/)
    assert.deepEqual(block.actor?.anyOf, ['FEE_COLLECTOR_ROLE'])
    assert.ok(block.steps?.includes(id('joinPoolGroup', ms[0]!)))
  })

  it('S8b: a new group takes its RATE_LIMIT decimals from the mints when they agree; mixed is refused', () => {
    const ms = mints(2)
    const bare = { ...stateOf(undefined, [], [], ms), group: null }
    const parsed = parseOnboarding({
      poolProgramAddress: PROGRAM.toBase58(),
      poolGroupId: Keypair.generate().publicKey.toBase58(),
      tokens: ms.map((tokenAddress) => ({ tokenAddress, remoteTokens: [] })),
      payer: OWNER,
      solana: { create: { chains: [] } },
    }).parsed
    const withDecimals = (d: number[]): OnboardingInputs => ({
      ...inputs(bare),
      mintDecimals: new Map(ms.map((m, i) => [m, d[i]!])),
    })
    const create = expandOnboardingFrom(ctxOf(), parsed, withDecimals([6, 6])).specs.find(
      (sp) => sp.step.name === 'createPoolGroup',
    )
    assert.equal(create?.step.inputs.rateLimitDecimals, 6)
    assert.throws(
      () => expandOnboardingFrom(ctxOf(), parsed, withDecimals([6, 9])),
      (e: unknown) =>
        e instanceof CCTParamsInvalidError &&
        e.context.param === 'solana.create.rateLimitDecimals' &&
        ms.every((m) => e.message.includes(m)),
    )
  })

  it('S8b (M2): an unbound pre-2h group blocks joins with rateLimitDecimalsUnbound', () => {
    const ms = mints(1)
    const state = stateOf(record({ drivenLanesPaused: true }), [], [], ms)
    const unbound = {
      ...state,
      group: {
        ...state.group!,
        parity: { ...state.group!.parity, rateLimitDecimals: null },
      },
    }
    const x = expandOnboardingFrom(ctxOf([pauseId()]), onboardParams(ms), inputs(unbound))
    assert.ok(x.blockedBy)
    assert.match(x.blockedBy.reason, /rateLimitDecimalsUnbound/)
    assert.match(x.blockedBy.reason, /bindPoolGroupRateLimitDecimals/)
    assert.ok(x.blockedBy.steps?.includes(id('joinPoolGroup', ms[0]!)))
  })

  it('review S8b m4: a mint whose decimals differ from the bound group blocks its joins', () => {
    const ms = mints(1)
    const state = stateOf(record({ drivenLanesPaused: true }), [], [], ms)
    const bound = {
      ...state,
      group: { ...state.group!, parity: { ...state.group!.parity, rateLimitDecimals: 6 } },
    }
    const ok = expandOnboardingFrom(ctxOf([pauseId()]), onboardParams(ms), {
      ...inputs(bound),
      mintDecimals: new Map([[ms[0]!, 6]]),
    })
    assert.ok(!ok.blockedBy || !/rateLimitDecimalsMismatch/.test(ok.blockedBy.reason))
    const x = expandOnboardingFrom(ctxOf([pauseId()]), onboardParams(ms), {
      ...inputs(bound),
      mintDecimals: new Map([[ms[0]!, 9]]),
    })
    assert.ok(x.blockedBy)
    assert.match(x.blockedBy.reason, /rateLimitDecimalsMismatch/)
    assert.ok(x.blockedBy.steps?.includes(id('joinPoolGroup', ms[0]!)))
  })

  it('A26: signer hints use the EVM role names (the FEE hint fix)', () => {
    const ms = mints(1)
    const x = expandOnboardingFrom(
      ctxOf([pauseId()]),
      onboardParams(ms, {
        solana: {
          create: {
            chains: [
              {
                remoteChainSelector: 999n,
                sections: [
                  { recordType: 'destOverhead', destGasOverhead: 300_000, destBytesOverhead: 64 },
                ],
              },
            ],
          },
        },
      }),
      inputs(stateOf(record({ drivenLanesPaused: true }), [], [], ms)),
    )
    const section = x.specs.find((s) => s.step.operation === 'setPoolGroupChainPolicy')
    // one role per type (2h): DEST_OVERHEAD_ROLE, or a broad role; never the owner alone
    assert.deepEqual(section?.step.signer.anyOf, [
      'CONFIG_ROLE',
      'POLICY_ROLE',
      'DEST_OVERHEAD_ROLE',
    ])
    // review S7 m6: an existing group (a resume) is never re-granted CONFIG_ROLE
    const create = x.specs.find((s) => s.step.operation === 'createPoolGroup')
    assert.equal(create?.step.inputs.initialRoles, undefined)
    // a new group: the creator gets CONFIG_ROLE for the chains it adds
    const fresh = expandOnboardingFrom(
      ctxOf([pauseId()]),
      onboardParams(ms, {
        solana: { create: { rateLimitDecimals: 9, chains: [{ remoteChainSelector: 999n }] } },
      }),
      inputs({ ...stateOf(record({ drivenLanesPaused: true }), [], [], ms), group: null }),
    )
    const created = fresh.specs.find((s) => s.step.operation === 'createPoolGroup')
    assert.deepEqual(created?.step.inputs.initialRoles, { CONFIG_ROLE: [OWNER] })
  })

  it('leaves a foreign pause in place, and another run’s landed id lifts nothing (M2)', () => {
    const ms = mints(1)
    for (const landed of [[], [pauseId('r0')]]) {
      const x = expandOnboardingFrom(
        ctxOf(landed),
        onboardParams(ms, { unpause: true }),
        inputs(stateOf(record({ drivenLanesPaused: true }), [], [], ms)),
      )
      assert.ok(!names(x.specs).includes('unpausePoolGroupChainLanes'))
      assert.deepEqual(x.blockedBy?.steps, [pauseId()])
    }
  })

  it('30 tokens: a partial landing never re-proposes a pending chunk (M1)', () => {
    const ms = mints(30)
    const params = onboardParams(ms)
    const r = record({ drivenLanesPaused: true })
    const first = expandOnboardingFrom(ctxOf([pauseId()]), params, inputs(stateOf(r, [], [], ms)))
    const joins = first.specs.filter((s) => s.step.name === 'joinPoolGroup')
    assert.deepEqual(
      joins.map((s) => [s.step.id, s.step.progress]),
      [
        [id('joinPoolGroup', ms[0]!), 12],
        [id('joinPoolGroup', ms[12]!), 12],
        [id('joinPoolGroup', ms[24]!), 6],
      ],
    )
    const wave = selectReady(
      first.specs.map((s) => s.step),
      { maxReadySteps: 20 },
    )
    assert.deepEqual(
      wave.ready.map((s) => s.id),
      joins.map((s) => s.step.id),
    )
    // chunk 0 lands while chunks 1 and 2 are still proposals
    const pending = Object.fromEntries(joins.slice(1).map((s) => [s.step.id, s.step.inputsHash]))
    const landedMembers = ms.slice(0, 12).map((m) => member(m, ms.indexOf(m)))
    const again = expandOnboardingFrom(
      ctxOf([pauseId()]),
      params,
      inputs(stateOf(r, landedMembers, [], ms)),
    )
    const next = selectReady(
      again.specs.map((s) => s.step),
      { maxReadySteps: 20, pendingStepHashes: pending },
    )
    assert.deepEqual(next.pendingSteps, Object.keys(pending))
    assert.deepEqual(next.stalePendingSteps, [])
    assert.ok(!next.ready.some((s) => s.name === 'joinPoolGroup'), 'no duplicate join')
    // materialize chunks keep their ids when the first 24 lanes exist
    const lanes = ms.slice(0, 24).map((m) => lane(m, { pausedOutbound: true, pausedInbound: true }))
    const all = ms.map((m, i) => member(m, i))
    const third = expandOnboardingFrom(
      ctxOf([pauseId()]),
      params,
      inputs(stateOf(r, all, lanes, ms)),
    )
    assert.deepEqual(
      third.specs.filter((s) => s.step.name === 'materializePoolGroupLanes').map((s) => s.step.id),
      [id('materializePoolGroupLanes', SEPOLIA, ms[24]!)],
    )
  })

  it('a live chain is never paused: join without it, paused creation, lift per mint (M6)', () => {
    const ms = mints(2)
    const params = onboardParams(ms, { unpause: true })
    // without the acknowledgement: blocked at the paused creation, nothing goes live
    const blocked = expandOnboardingFrom(ctxOf(), params, inputs(stateOf(record(), [], [], ms)))
    const admit = id('admitPausedLanes', ms[0]!, 'run-r1')
    assert.deepEqual(blocked.blockedBy?.steps, [admit])
    assert.match(String(blocked.blockedBy.reason), /acknowledgeLiveAdmission/)
    const acked = expandOnboardingFrom(
      ctxOf(),
      onboardParams(ms, { unpause: true, solana: { acknowledgeLiveAdmission: true } }),
      inputs(stateOf(record(), [], [], ms)),
    )
    assert.equal(acked.blockedBy, undefined)
    assert.deepEqual(names(acked.specs), [
      'joinPoolGroup',
      'admitPausedLanes',
      'checkLanes',
      'unpausePoolGroupLanes',
      'unpausePoolGroupLanes',
    ])
    assert.ok(!names(acked.specs).includes('pausePoolGroupChainLanes'))
    assert.ok(!names(acked.specs).includes('materializePoolGroupLanes'))
    // the join lists no live chain; the paused creation lists it and creates the lanes paused
    const join = acked.specs[0]!.step.inputs as { poolGroupMembers: { remoteTokens: unknown[] }[] }
    assert.deepEqual(
      join.poolGroupMembers.map((m) => m.remoteTokens),
      [[], []],
    )
    const create = acked.specs[1]!.step
    assert.equal(create.id, admit)
    assert.equal((create.inputs as { createLanesPaused: boolean }).createLanesPaused, true)
    assert.deepEqual(create.dependsOn, [id('joinPoolGroup', ms[0]!)])
    assert.deepEqual(acked.specs[3]!.step.dependsOn, [id('checkLanes'), admit])
    // after the creation landed: the lanes exist paused, and only this run's landed id lifts them
    const members = ms.map((m, i) => member(m, i))
    const lanes = ms.map((m) => lane(m, { pausedOutbound: true, pausedInbound: true }))
    const resumed = expandOnboardingFrom(
      ctxOf([admit]),
      params,
      inputs(stateOf(record(), members, lanes, ms)),
    )
    assert.deepEqual(names(resumed.specs), [
      'checkLanes',
      'unpausePoolGroupLanes',
      'unpausePoolGroupLanes',
    ])
    const foreign = expandOnboardingFrom(
      ctxOf([id('admitPausedLanes', ms[0]!, 'run-r0')]),
      params,
      inputs(stateOf(record(), members, lanes, ms)),
    )
    assert.ok(!names(foreign.specs).includes('unpausePoolGroupLanes'))
    assert.ok(foreign.blockedBy)
    // someone cleared one flag: never lifted here
    const moved = expandOnboardingFrom(
      ctxOf([admit]),
      params,
      inputs(stateOf(record(), members, [lanes[0]!, lane(ms[1]!, { pausedOutbound: true })], ms)),
    )
    assert.equal(names(moved.specs).filter((n) => n === 'unpausePoolGroupLanes').length, 1)
  })

  it('M5: a registry naming another pool that serves lanes is refused', async () => {
    const pool = Keypair.generate().publicKey
    const ctx = {
      ...ctxOf(),
      chain: {
        network: networkInfo('solana-devnet'),
        getTokenPoolRemotes: () =>
          Promise.resolve({ 'ethereum-testnet-sepolia': { remotePools: ['0x01'] } }),
      } as unknown as SolanaChain,
    }
    const [t] = onboardParams(mints(1)).tokens
    await assert.rejects(
      refuseLivePool(ctx, t!, 0, pool),
      (e: unknown) => e instanceof CCTParamsInvalidError && /serves 1 lane/.test(e.message),
    )
    const idle = {
      ...ctx,
      chain: {
        network: networkInfo('solana-devnet'),
        getTokenPoolRemotes: () => Promise.resolve({}),
      } as unknown as SolanaChain,
    }
    await refuseLivePool(idle, t!, 0, pool)
    // R-major 1: this pool on interface 1 that serves lanes is refused before the switch
    await assert.rejects(
      refuseLivePool(ctx, t!, 0, pool, 'interface'),
      (e: unknown) => e instanceof CCTParamsInvalidError && /on interface 1/.test(e.message),
    )
    await refuseLivePool(idle, t!, 0, pool, 'interface')
  })
})

describe('enablement goldens', () => {
  const remoteChain = {
    remoteChainSelector: SEPOLIA,
    remotePools: [{ address: POOL, allowLegacyPoolData: false }],
    rateLimits: BUCKETS,
    tokenTransferFeeConfig: FEE,
  }
  const enable = (extra: Record<string, unknown>) =>
    parseEnablement({
      poolProgramAddress: PROGRAM.toBase58(),
      poolGroupAddress: GROUP.toBase58(),
      remoteChain,
      tokenAddresses: 'all-members',
      payer: OWNER,
      solana: { detachFromPoolGroupDefault: true },
      ...extra,
    } as never).parsed
  const enableInputs = (state: PlanState, ms: string[]): EnablementInputs => ({
    state,
    mints: ms,
    lookupTables: [],
  })

  it('P7-O5: a new record left at finality depth 0 warns when the plan configures FTF limits', () => {
    const ms = mints(1)
    const warnings: string[] = []
    const ctx = {
      ...ctxOf(),
      chain: {
        network: networkInfo('solana-devnet'),
        logger: { warn: (m: unknown) => void warnings.push(String(m)) },
      } as unknown as SolanaChain,
    }
    const ftf = {
      ...BUCKETS,
      fastFinalityOutbound: { enabled: true, capacity: 100n, rate: 1n },
    }
    const bare = stateOf(
      undefined,
      ms.map((m, i) => member(m, i)),
      [],
      ms,
    )
    // a new record copies the group default policy
    const state = { ...bare, group: { ...bare.group!, defaultPolicy: record().policy } }
    expandEnablementFrom(
      ctx,
      enable({ remoteChain: { ...remoteChain, rateLimits: ftf } }),
      enableInputs(state, ms),
    )
    assert.match(warnings.join('\n'), /allows finalized transfers only/)
    // no FTF configured: no warning
    warnings.length = 0
    expandEnablementFrom(ctx, enable({}), enableInputs(state, ms))
    assert.deepEqual(warnings, [])
  })

  it('review B m-3: the fence is recommended from chain 25 and required at 49 (2i b2), never before b2', () => {
    const ms = mints(1)
    const at = (chainCount: number, fenced = false) => {
      const bare = stateOf(
        undefined,
        ms.map((m, i) => member(m, i)),
        [],
        ms,
      )
      return {
        ...bare,
        group: { ...bare.group!, defaultPolicy: record().policy, chainCount, fenced },
      }
    }
    const run = (state: PlanState, fenceable = true) =>
      expandEnablementFrom(ctxOf(), enable({}), { ...enableInputs(state, ms), fenceable })
    const warned = (x: ReturnType<typeof run>) =>
      x.findings.some((f) => f.check === 'FENCE_RECOMMENDED')
    assert.ok(!warned(run(at(23))))
    assert.ok(warned(run(at(24))))
    const blocked = run(at(48))
    assert.match(blocked.blockedBy?.reason ?? '', /fenceRequired: chain 49.*createSync.*enable/s)
    assert.ok(blocked.blockedBy?.steps?.includes(id('addPoolGroupChain', SEPOLIA)))
    assert.ok(!run(at(48, true)).blockedBy)
    assert.ok(!warned(run(at(30, true))))
    assert.ok(!warned(run(at(30), false)) && !run(at(48), false).blockedBy)
  })

  it('live P7-S2: a record this run added needs no detach on the next call', () => {
    const ms = mints(1)
    const noDetach = enable({ solana: {} })
    // the record exists, inheriting every class, as a fresh addPoolGroupChain leaves it
    const state = stateOf(
      record({
        laneMode: 'off',
        inheritsDefault: ['connection', 'fee', 'rateLimit', 'security'],
        // a fresh 2h record follows the default for every type that has one (G14)
        inherits: {
          connection: false,
          remotePool: false,
          fee: true,
          destOverhead: true,
          rateLimit: true,
          security: true,
        },
        // other limits than the plan's: the rateLimit section (which follows) must be written
        policy: {
          ...record().policy,
          rateLimit: {
            ...record().policy.rateLimit,
            outbound: { enabled: true, capacity: 7n, rate: 1n },
          },
        },
      }),
      ms.map((m, i) => member(m, i)),
      [],
      ms,
    )
    // somebody else's record: writing it detaches it, so the caller must agree
    assert.throws(
      () => expandEnablementFrom(ctxOf(), noDetach, enableInputs(state, ms)),
      (e: unknown) =>
        e instanceof CCTParamsInvalidError &&
        e.context.param === 'solana.detachFromPoolGroupDefault',
    )
    // this run's own add landed: its sections detach on their own, as on the first call
    const ours = expandEnablementFrom(
      ctxOf([id('addPoolGroupChain', SEPOLIA)]),
      noDetach,
      enableInputs(state, ms),
    )
    assert.ok(names(ours.specs).includes('setPoolGroupChainPolicy'))
  })

  it("from 'off': pause (run-scoped), materialize, check, unpause", () => {
    const ms = mints(3)
    const members = ms.map((m, i) => member(m, i))
    const x = expandEnablementFrom(
      ctxOf(),
      enable({ unpause: true }),
      enableInputs(stateOf(record({ laneMode: 'off' }), members, [], ms), ms),
    )
    const tail = names(x.specs).filter((n) => n !== 'setPoolGroupChainPolicy')
    assert.deepEqual(tail, [
      'pausePoolGroupChainLanes',
      'materializePoolGroupLanes',
      'checkLanes',
      'unpausePoolGroupChainLanes',
    ])
    assert.ok(ids(x.specs).includes(pauseId()))
  })

  it('a live subset chain: admissions of 4 create their lanes paused; no chain pause (M6)', () => {
    const ms = mints(6)
    const members = ms.map((m, i) => member(m, i))
    const blocked = expandEnablementFrom(
      ctxOf(),
      enable({ tokenAddresses: ms, unpause: true }),
      enableInputs(stateOf(record({ laneMode: 'subset' }), members, [], ms), ms),
    )
    assert.match(blocked.blockedBy?.reason ?? '', /acknowledgeLiveAdmission/)
    const x = expandEnablementFrom(
      ctxOf(),
      enable({
        tokenAddresses: ms,
        unpause: true,
        solana: { detachFromPoolGroupDefault: true, acknowledgeLiveAdmission: true },
      }),
      enableInputs(stateOf(record({ laneMode: 'subset' }), members, [], ms), ms),
    )
    assert.equal(x.blockedBy, undefined)
    const admits = x.specs.filter((s) => s.step.name === 'admitPoolGroupMembers')
    assert.deepEqual(
      admits.map((s) => [s.step.id, (s.step.inputs as { addTokens: string[] }).addTokens.length]),
      [
        [id('admitPoolGroupMembers', SEPOLIA, ms[0]!, 'run-r1'), 4],
        [id('admitPoolGroupMembers', SEPOLIA, ms[4]!, 'run-r1'), 2],
      ],
    )
    assert.ok(
      admits.every((s) => (s.step.inputs as { createLanesPaused?: boolean }).createLanesPaused),
    )
    assert.ok(!names(x.specs).includes('pausePoolGroupChainLanes'))
    assert.ok(!names(x.specs).includes('materializePoolGroupLanes'))
    assert.equal(names(x.specs).filter((n) => n === 'unpausePoolGroupLanes').length, 6)
  })

  it('widening a live subset: the listing members by subset first, then all-members', () => {
    const ms = mints(3)
    const members = ms.map((m, i) => member(m, i, i < 2))
    const x = expandEnablementFrom(
      ctxOf(),
      enable({ solana: { detachFromPoolGroupDefault: true, acknowledgeLiveAdmission: true } }),
      enableInputs(stateOf(record({ laneMode: 'subset' }), members, [], ms), ms),
    )
    const admits = x.specs.filter((s) => s.step.name === 'admitPoolGroupMembers')
    assert.equal(admits.length, 2)
    assert.deepEqual((admits[0]!.step.inputs as { addTokens: string[] }).addTokens, ms.slice(0, 2))
    assert.equal((admits[1]!.step.inputs as { laneMode: string }).laneMode, 'all-members')
    assert.deepEqual(admits[1]!.step.dependsOn, [admits[0]!.step.id])
  })
})

describe('removal goldens', () => {
  const removal = (ms: string[], solana: Record<string, unknown> = {}) =>
    parseRemoval({
      poolGroupAddress: GROUP.toBase58(),
      tokenAddress: ms[0]!,
      payer: OWNER,
      solana: { tokenAddresses: ms.slice(1), ...solana },
    }).parsed
  const leaving = (ms: string[]): RemovalInputs => ({
    slot: 1n,
    poolGroupId: 'gid',
    tokens: ms.map((m) => ({
      mint: m,
      owner: OWNER,
      member: { chains: [SEPOLIA] },
      lanes: [
        {
          key: { tokenAddress: m, remoteChainSelector: SEPOLIA },
          ownPools: [],
          groupPools: [POOL],
          driven: true,
          ownOutboundPaused: false,
          ownInboundPaused: false,
          ownFormat: 'long' as const,
          uid: null,
        },
      ],
    })),
  })
  const keys = (ms: string[]) =>
    ms.map((tokenAddress) => ({ tokenAddress, remoteChainSelector: SEPOLIA }))

  it('4 tokens batch: pauses per mint, one drop step, one member close', () => {
    const ms = mints(4)
    const x = expandRemovalFrom(ctxOf(), removal(ms), leaving(ms), () =>
      Promise.resolve({ stopped: true }),
    )
    const count = (n: string) => names(x.specs).filter((s) => s === n).length
    assert.equal(count('pauseLaneOutbound'), 4)
    assert.equal(count('awaitRemoteOutboundStop'), 4)
    assert.equal(count('dropChainsAndCloseLanes'), 1)
    assert.equal(count('closePoolGroupMembers'), 1)
    const close = x.specs.find((s) => s.step.name === 'closePoolGroupMembers')!
    assert.deepEqual(close.step.dependsOn, [id('setPoolGroupMemberRemoteTokens', ms[0]!)])
    // one wave holds every pause
    const wave = selectReady(
      x.specs.map((s) => s.step),
      { maxReadySteps: 20 },
    )
    assert.equal(wave.ready.length, 4)
  })

  it('D11 / review S7 M2: billed fee tokens swept best-effort first; the leave never waits; dust is reported', () => {
    const ms = mints(1)
    const LINK = 'LinkhB3afbBKb2EQQu7s7umdZceV3wcvAUJhQAfQ23L'
    const DUST = 'DustB3afbBKb2EQQu7s7umdZceV3wcvAUJhQAfQ23L'
    const withFees = (feeRecipient: string | null): RemovalInputs => ({
      ...leaving(ms),
      feeRecipient,
      tokens: leaving(ms).tokens.map((t) => ({
        ...t,
        feeBalances: [{ feeTokenAddress: LINK, amount: 5n }],
        unswept: [
          {
            tokenAccount: DUST,
            feeTokenAddress: DUST,
            amount: 1n,
            why: 'not the fee vault ATA of its mint',
          },
        ],
        inTokenFees: 9n,
      })),
    })
    const x = expandRemovalFrom(ctxOf(), removal(ms), withFees(OWNER), () =>
      Promise.resolve({ stopped: true }),
    )
    const sweep = x.specs.find((s) => s.step.name === 'withdrawMemberFeeTokens')!
    assert.equal(x.specs[0], sweep, 'the sweep is listed first')
    assert.deepEqual(sweep.step.dependsOn, [])
    assert.deepEqual(sweep.step.signer.anyOf, ['FEE_COLLECTOR_ROLE'])
    assert.equal(sweep.step.inputs.recipient, OWNER)
    const close = x.specs.find((s) => s.step.name === 'closePoolGroupMembers')!
    assert.ok(
      !close.step.dependsOn.includes(sweep.step.id),
      'the leave never waits on FEE_COLLECTOR',
    )
    assert.equal(x.blockedBy, undefined)
    assert.ok(x.findings.some((f) => f.severity === 'warning' && f.reason.includes(DUST)))
    const pause = x.specs.find((s) => s.step.name === 'pauseLaneOutbound')!
    assert.deepEqual(pause.step.signer.anyOf, ['DEFAULT_ADMIN_ROLE', 'PAUSER_ROLE'])
    // no recipient: no sweep, no block; the fees left are reported (m5: in-token fees included)
    const none = expandRemovalFrom(ctxOf(), removal(ms), withFees(null), () =>
      Promise.resolve({ stopped: true }),
    )
    assert.ok(!none.specs.some((s) => s.step.name === 'withdrawMemberFeeTokens'))
    assert.equal(none.blockedBy, undefined)
    assert.ok(none.findings.some((f) => /in-token fee vault holds 9/.test(f.reason)))
    assert.ok(none.findings.some((f) => /setPoolGroupFeeRecipient/.test(f.reason)))
  })

  it('the remote stop: a readable EVM side is never attested; an unreadable one is (M3, M4)', async () => {
    const ms = mints(1)
    const lanes = keys(ms)
    const run = async (
      stop: Awaited<ReturnType<Parameters<typeof expandRemovalFrom>[3] & {}>>,
      solana = {},
    ) => {
      const ctx = ctxOf()
      const x = expandRemovalFrom(ctx, removal(ms, solana), leaving(ms), () =>
        Promise.resolve(stop),
      )
      const pause = x.specs.find((s) => s.step.name === 'pauseLaneOutbound')!.step.id
      ctx.landed.add(pause)
      return evaluatePlan(
        ctx,
        () =>
          Promise.resolve({
            ...x,
            specs: x.specs.filter((s) => s.step.id !== pause),
          }),
        {},
      )
    }
    const sends = await run({ stopped: false, reason: 'still sends' })
    assert.match(sends.plan.blockedBy?.reason ?? '', /still sends/)
    // the drain confirmation never stands in for the remote stop
    const drainOnly = await run(
      { stopped: false, reason: 'still sends' },
      { confirmInFlightDrained: lanes },
    )
    assert.match(drainOnly.plan.blockedBy?.reason ?? '', /still sends/)
    const noGetChain = await run(
      { unread: 'pass getChain', attestable: false },
      { confirmRemoteOutboundStopped: lanes, confirmInFlightDrained: lanes },
    )
    assert.match(noGetChain.plan.blockedBy?.reason ?? '', /pass getChain/)
    const attested = await run(
      { unread: 'getChain could not serve it', attestable: true },
      { confirmRemoteOutboundStopped: lanes, confirmInFlightDrained: lanes },
    )
    assert.equal(attested.plan.blockedBy, undefined)
    assert.deepEqual(
      attested.ready.map((s) => s.step.name),
      ['dropChainsAndCloseLanes'],
    )
  })

  it('the remote stop from a read: delisted, standard pool (core reads), multi-token pool (R-minor 4)', () => {
    const known = (over: Record<string, unknown>) =>
      ({
        status: 'known',
        registryPool: POOL,
        readsLongData: false,
        legacyFromMultiTokenPools: [],
        ...over,
      }) as never
    const bucket = (capacity: bigint, rate: bigint) => ({ tokens: 0n, capacity, rate })
    assert.deepEqual(remoteStopOf(known({ registryPool: null })), { stopped: true })
    // a standard pool: no chain config toward us, or a 0/0 limiter, is stopped; else it sends
    assert.deepEqual(remoteStopOf(known({})), { stopped: true })
    // a 2.0 standard pool: 0/0 on both buckets is stopped; a 0/0 default with FTF enabled still sends
    assert.deepEqual(
      remoteStopOf(
        known({ back: { outbound: bucket(0n, 0n), fastOutbound: { state: bucket(0n, 0n) } } }),
      ),
      { stopped: true },
    )
    const ftf = remoteStopOf(
      known({ back: { outbound: bucket(0n, 0n), fastOutbound: { state: bucket(10n, 1n) } } }),
    )
    assert.ok('stopped' in ftf && !ftf.stopped, 'FTF enabled: not stopped')
    // no FTF bucket in the read: stopped by 0/0 only below 2.0; else unread (attestable)
    assert.deepEqual(
      remoteStopOf(known({ back: { outbound: bucket(0n, 0n) } }), undefined, 'pre-2.0'),
      {
        stopped: true,
      },
    )
    assert.ok('unread' in remoteStopOf(known({ back: { outbound: bucket(0n, 0n) } })))
    // a disabled limiter (null) lets everything through: it sends
    const open = remoteStopOf(known({ back: { outbound: null } }), undefined, 'pre-2.0')
    assert.ok('stopped' in open && !open.stopped)
    const sends = remoteStopOf(known({ back: { outbound: bucket(10n, 1n) } }), undefined, 'pre-2.0')
    assert.ok(
      'stopped' in sends && !sends.stopped,
      'a standard pool with a live limiter is read as sending, not attestable',
    )
    // a multi-token pool: exists false is not stopped; paused is
    const lane = (over: Record<string, unknown>) =>
      ({
        exists: true,
        outboundStatus: { status: 'ok' },
        stopped: { outbound: false },
        ...over,
      }) as never
    const mttp = known({ readsLongData: true })
    assert.equal(
      (remoteStopOf(mttp, lane({ exists: false })) as { stopped: boolean }).stopped,
      false,
    )
    assert.deepEqual(remoteStopOf(mttp, lane({ outboundStatus: { status: 'paused' } })), {
      stopped: true,
    })
    assert.ok('unread' in remoteStopOf({ status: 'unknown', reason: 'x' } as never))
  })

  it('Squads: the pause split ids are stable (by the inbound flag, not by position)', () => {
    const ms = mints(1)
    const input = leaving(ms)
    input.tokens[0]!.lanes.push({
      ...input.tokens[0]!.lanes[0]!,
      key: { tokenAddress: ms[0]!, remoteChainSelector: 1n },
      ownInboundPaused: true,
    })
    const x = expandRemovalFrom(ctxOf([], 'r1', true), removal(ms), input, () =>
      Promise.resolve({ stopped: true }),
    )
    assert.deepEqual(
      x.specs.filter((s) => s.step.name === 'pauseLaneOutbound').map((s) => s.step.id),
      [
        id('setPoolGroupLanePause', ms[0]!, 'inbound-paused'),
        id('setPoolGroupLanePause', ms[0]!, 'inbound-open'),
      ],
    )
  })
})

describe('the plan reports what vanished from the pending set', () => {
  it('a pending id no longer planned is listed in vanishedPendingSteps', async () => {
    const ms = mints(1)
    const ctx = ctxOf([pauseId()])
    const plan = await evaluatePlan(
      ctx,
      () =>
        Promise.resolve(
          expandOnboardingFrom(
            ctx,
            onboardParams(ms),
            inputs(stateOf(record({ drivenLanesPaused: true }), [], [], ms)),
          ),
        ),
      { pendingStepHashes: { gone: '0x00' } },
    )
    assert.deepEqual(plan.plan.vanishedPendingSteps, ['gone'])
    assert.equal(plan.plan.runId, 'r1')
    void PublicKey
  })
})

describe('review S7 M2: the fee vault read', () => {
  const mint = Keypair.generate().publicKey
  const router = Keypair.generate().publicKey
  const LINK = Keypair.generate().publicKey
  const OTHER = Keypair.generate().publicKey
  const vault = deriveTokenPoolFeeVaultPda(PROGRAM, mint)
  const ataOf = (m: PublicKey) => getAssociatedTokenAddressSync(m, vault, true, TOKEN_PROGRAM_ID)
  const tokenAccount = (m: PublicKey, amount: bigint) => {
    const data = Buffer.alloc(165)
    m.toBuffer().copy(data, 0)
    vault.toBuffer().copy(data, 32)
    data.writeBigUInt64LE(amount, 64)
    return { data, owner: TOKEN_PROGRAM_ID, lamports: 1, executable: false }
  }
  const chainWith = (billed: string[] | null) =>
    ({
      network: networkInfo('solana-devnet'),
      connection: {
        getTokenAccountsByOwner: async (_: PublicKey, { programId }: { programId: PublicKey }) => ({
          value: programId.equals(TOKEN_PROGRAM_ID)
            ? [
                { pubkey: ataOf(mint), account: tokenAccount(mint, 9n) },
                { pubkey: ataOf(LINK), account: tokenAccount(LINK, 5n) },
                { pubkey: ataOf(OTHER), account: tokenAccount(OTHER, 1n) },
                { pubkey: Keypair.generate().publicKey, account: tokenAccount(LINK, 7n) },
              ]
            : [],
        }),
      },
      getFeeTokens: async () => {
        if (!billed) throw new Error('getProgramAccounts refused')
        return Object.fromEntries(billed.map((t) => [t, {}]))
      },
    }) as unknown as SolanaChain
  const pool = { state: { router } } as unknown as PoolState

  it('sweeps only billed fee tokens from the vault ATA; dust and non-ATA accounts are reported', async () => {
    const r = await feeVaultOf({ ...ctxOf(), chain: chainWith([LINK.toBase58()]) }, mint, pool)
    assert.deepEqual(r.sweep, [{ feeTokenAddress: LINK.toBase58(), amount: 5n }])
    assert.equal(r.inToken, 9n)
    const reported = new Map(r.unswept.map((u) => [u.feeTokenAddress, u.why]))
    assert.equal(reported.get(LINK.toBase58()), 'not the fee vault ATA of its mint')
    assert.equal(reported.get(OTHER.toBase58()), "not a fee token the pool's Router bills in")
    assert.equal(r.unswept.length, 2)
  })

  it('an unreadable Router fee-token list sweeps nothing (reported)', async () => {
    const r = await feeVaultOf({ ...ctxOf(), chain: chainWith(null) }, mint, pool)
    assert.deepEqual(r.sweep, [])
    assert.equal(r.unswept.length, 3)
  })
})
