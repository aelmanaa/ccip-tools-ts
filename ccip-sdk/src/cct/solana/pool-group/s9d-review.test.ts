/**
 * S9d review fixes (program 2h groups 3-4, chainlink-ccip-solana-2h 5c03c42): the unbound leave's
 * unlink with the lane pause lifted in its own transaction (B1), the bound exit's fit while
 * planning (M1), the deregistration's drop and close after the waits (M2), the fee-token list as a
 * value (M3), the cutover waits that only `acknowledgeStoppedLanes` skips (M4), and the minors (the
 * outbound drain from chain state, the exit's pause blocks, the leave table held, the FTF override
 * that does not decode).
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { AddressLookupTableAccount, Keypair, PublicKey } from '@solana/web3.js'

import '../../../index.ts'
import { networkInfo } from '../../../networks.ts'
import type { SolanaChain } from '../../../solana/index.ts'
import { CCTParamsInvalidError } from '../../errors.ts'
import { GROUP, PROGRAM, SEPOLIA } from './fixtures.test.helpers.ts'
import { unlinkBlockingPause } from './operations/lanes.ts'
import { G, PAYER, expand, statusOf } from './planners/__tests__/parity-mock.ts'
import { ftfOverrideRefusal } from './planners/bind-decimals.ts'
import type { PlannerContext } from './planners/context.ts'
import { feeTokensToWrite, tableHolds } from './planners/flow-common.ts'
import {
  type LeavingLane,
  type LeavingToken,
  type RemovalInputs,
  existingTable,
  exitFitOf,
  expandRemovalFrom,
  parseRemoval,
} from './planners/remove-token.ts'

const mint = () => Keypair.generate().publicKey.toBase58()
const at = (tokenAddress: string, c = SEPOLIA) => ({ tokenAddress, remoteChainSelector: c })
const stopped = () => Promise.resolve({ stopped: true as const })

/** A removal context with no RPC behind it (or the given connection double). */
function ctxOf(
  over: Partial<PlannerContext> = {},
  connection: Record<string, unknown> = {},
): PlannerContext {
  return {
    operation: 'test',
    chain: { network: networkInfo('solana-devnet'), connection } as unknown as SolanaChain,
    ref: { program: PROGRAM, group: GROUP },
    payer: PAYER,
    actor: PAYER,
    landed: new Set(),
    runId: 'r1',
    squads: false,
    ...over,
  }
}

const laneOf = (m: string, c: bigint, driven: boolean, over: Partial<LeavingLane> = {}) =>
  ({
    key: at(m, c),
    ownPools: [],
    groupPools: [],
    driven,
    ownOutboundPaused: false,
    ownInboundPaused: false,
    ownFormat: 'long',
    uid: null,
    records: [],
    ...(!driven && { unlinkPause: { all: null, besidesLane: null } }),
    ...over,
  }) satisfies LeavingLane

const tokenOf = (m: string, lanes: LeavingLane[], over: Partial<LeavingToken> = {}) =>
  ({
    mint: m,
    owner: PAYER,
    member: {
      chains: lanes.filter((l) => l.driven).map((l) => l.key.remoteChainSelector),
      rentReceiver: PAYER,
      lanePayers: [],
    },
    lanes,
    ...over,
  }) satisfies LeavingToken

const inputsOf = (tokens: LeavingToken[]): RemovalInputs => ({
  slot: 1n,
  poolGroupId: 'gid',
  tokens,
})
const removal = (m: string, solana: Record<string, unknown> = {}) =>
  parseRemoval({ poolGroupAddress: GROUP.toBase58(), tokenAddress: m, payer: PAYER, solana }).parsed
const names = (x: { specs: { step: { name: string } }[] }) => x.specs.map((s) => s.step.name)

describe('S9d review B1: the unbound leave lifts the lane pause in the unlink transaction', () => {
  const m = mint()
  const unbound = () => inputsOf([tokenOf(m, [laneOf(m, SEPOLIA, false)])])

  it('the op skips only the lane pause it lifts: the chain, group and token pauses still refuse', () => {
    const state = (lane: boolean, chain: boolean) => ({
      groupChain: {
        record: { groupPaused: false, pausedOutbound: chain, pausedInbound: false },
      } as never,
      ext: { pausedOutbound: lane, pausedInbound: false } as never,
    })
    const none = { layout: 'none' } as const
    assert.equal(unlinkBlockingPause(state(true, false), none, GROUP), "the lane's pause")
    assert.equal(unlinkBlockingPause(state(true, false), none, GROUP, { laneLifted: true }), null)
    assert.equal(
      unlinkBlockingPause(state(true, true), none, GROUP, { laneLifted: true }),
      "the chain's pause",
    )
  })

  it('a wallet run: one unlink op step with liftLanePauseBy, after the drain; both signers named', () => {
    const pauser = mint()
    const x = expandRemovalFrom(
      ctxOf({ actors: (s) => (s.kind === 'pool-owner' ? undefined : pauser) }),
      removal(m),
      unbound(),
      stopped,
    )
    const unlink = x.specs.find((s) => s.step.name === 'unlinkPoolGroupLanes')!
    assert.equal(unlink.step.operation, 'unlinkPoolGroupLanes')
    assert.equal(unlink.step.inputs.liftLanePauseBy, pauser)
    // after the waits, a lane left not serving on its own fields is reported, never refused
    assert.equal(unlink.step.inputs.leaving, true)
    assert.equal(unlink.step.signer.kind, 'pool-owner')
    assert.ok(unlink.step.dependsOn.some((d) => d.includes('/awaitDrain/')))
    assert.match(unlink.step.summary, new RegExp(`pauser ${pauser} and the token owner ${PAYER}`))
    // order: the pause, the waits, the unlink (its own set_lane_pause(false, false) first)
    const n = names(x)
    assert.ok(n.indexOf('pauseLaneOutbound') < n.indexOf('unlinkPoolGroupLanes'))
    assert.ok(!n.includes('unpauseLaneForUnlink'))
  })

  it('the signed path refuses a wallet that is not the pauser, with both signers named', async () => {
    const pauser = mint()
    const x = expandRemovalFrom(
      ctxOf({ actors: (s) => (s.kind === 'pool-owner' ? undefined : pauser) }),
      removal(m),
      unbound(),
      stopped,
    )
    const unlink = x.specs.find((s) => s.step.name === 'unlinkPoolGroupLanes')!
    const wallet = { publicKey: new PublicKey(PAYER) } as never
    await assert.rejects(
      unlink.run!.execute(wallet),
      (e: unknown) =>
        e instanceof CCTParamsInvalidError &&
        e.context.param === 'wallet' &&
        e.message.includes(pauser) &&
        /generateUnsignedRemoveMultiTokenPoolToken/.test(e.message),
    )
  })

  it("Squads: the vault's unpause in its own step right before the owner's unlink, with a finding", () => {
    const x = expandRemovalFrom(ctxOf({ squads: true }), removal(m), unbound(), stopped)
    const lift = x.specs.find((s) => s.step.name === 'unpauseLaneForUnlink')!
    assert.equal(lift.step.operation, 'setPoolGroupLanePause')
    assert.equal(lift.step.inputs.pausedOutbound, false)
    assert.equal(lift.step.inputs.pausedInbound, false)
    assert.ok(lift.step.dependsOn.some((d) => d.includes('/awaitDrain/')))
    const unlink = x.specs.find((s) => s.step.name === 'unlinkPoolGroupLanes')!
    assert.ok(unlink.step.dependsOn.includes(lift.step.id))
    assert.equal(unlink.step.inputs.liftLanePauseBy, undefined)
    assert.ok(
      x.findings.some(
        (f) => f.check === 'LANE_PAUSED' && /lane is open between them/.test(f.reason),
      ),
    )
  })

  it('minor 2: a pause the flow does not lift (chain, group, token) blocks the unlink', () => {
    const x = expandRemovalFrom(
      ctxOf(),
      removal(m),
      inputsOf([
        tokenOf(m, [
          laneOf(m, SEPOLIA, false, {
            unlinkPause: { all: "the chain's pause", besidesLane: "the chain's pause" },
          }),
        ]),
      ]),
      stopped,
    )
    assert.match(x.blockedBy?.reason ?? '', /^groupPause: the chain's pause refuses the unlink/)
    const unlink = x.specs.find((s) => s.step.name === 'unlinkPoolGroupLanes')!
    assert.ok(x.blockedBy?.steps?.includes(unlink.step.id))
    // the lane's own pause alone is lifted by the flow: no block
    const own = expandRemovalFrom(
      ctxOf(),
      removal(m),
      inputsOf([
        tokenOf(m, [
          laneOf(m, SEPOLIA, false, {
            unlinkPause: { all: "the lane's pause", besidesLane: null },
          }),
        ]),
      ]),
      stopped,
    )
    assert.equal(own.blockedBy, undefined)
  })
})

describe('S9d review M1 and minors 1-2: the bound exit', () => {
  const lanesOf = (m: string, n: number) =>
    Array.from({ length: n }, (_, i) => laneOf(m, SEPOLIA + BigInt(i), i % 2 === 0))

  it('the fit while planning: 6 and 11 chains need a lookup table, 20 do not fit at all (locks)', () => {
    const m = mint()
    const fit = (n: number) => exitFitOf(ctxOf(), tokenOf(m, lanesOf(m, n), { bound: true }), PAYER)
    assert.deepEqual(fit(2), { fit: 'fits' })
    for (const n of [6, 11]) {
      const f = fit(n)
      if (f.fit !== 'table') assert.fail(`${n} chains: ${f.fit}`)
      // every account but the signers and the invoked programs
      assert.ok(!f.addresses.includes(PAYER) && f.addresses.length > 4 * n)
      assert.ok(!f.addresses.includes(PROGRAM.toBase58()))
    }
    const twenty = fit(20)
    if (twenty.fit !== 'locks') assert.fail(`20 chains: ${twenty.fit}`)
    assert.ok(twenty.locks > 64)
    assert.equal(twenty.maxLocks, 64)
  })

  it('a table exit gets its lookup table step first; a found table none; a lock overflow blocks with the remedies', () => {
    const m = mint()
    const plan = (exit: LeavingToken['exit']) =>
      expandRemovalFrom(
        ctxOf(),
        removal(m),
        inputsOf([tokenOf(m, lanesOf(m, 6), { bound: true, ...(exit && { exit }) })]),
        stopped,
      )
    const table = plan({ fit: 'table', addresses: [PROGRAM.toBase58()] })
    const create = table.specs.find((s) => s.step.name === 'createExitLookupTable')!
    const exit = table.specs.find((s) => s.step.name === 'dropAndUnlink')!
    assert.ok(exit.step.dependsOn.includes(create.step.id))
    assert.equal(table.blockedBy, undefined)
    assert.ok(
      !names(plan({ fit: 'table', addresses: [], found: mint() })).includes(
        'createExitLookupTable',
      ),
    )
    const locks = plan({ fit: 'locks', locks: 89, maxLocks: 64 })
    assert.match(locks.blockedBy?.reason ?? '', /^exitTooLarge: .*89 account locks, above 64/)
    assert.match(locks.blockedBy?.reason ?? '', /solana\.mode 'deregister'/)
    assert.match(locks.blockedBy?.reason ?? '', /solana\.remoteChainSelectors/)
    assert.deepEqual(locks.blockedBy?.steps, [
      locks.specs.find((s) => s.step.name === 'dropAndUnlink')!.step.id,
    ])
  })

  it('minor 2: a group pause on a linked lane blocks the owner transaction', () => {
    const m = mint()
    const x = expandRemovalFrom(
      ctxOf(),
      removal(m),
      inputsOf([
        tokenOf(
          m,
          [
            laneOf(m, SEPOLIA, false, {
              unlinkPause: { all: "the lane's pause", besidesLane: null },
            }),
          ],
          { bound: true },
        ),
      ]),
      stopped,
    )
    assert.match(x.blockedBy?.reason ?? '', /^groupPause: the lane's pause refuses the unlink/)
    const exit = x.specs.find((s) => s.step.name === 'dropAndUnlink')!
    assert.ok(x.blockedBy?.steps?.includes(exit.step.id))
  })

  it('minor 1: no lane left and no landed id: the outbound drain waits on the chains read from chain state', () => {
    const m = mint()
    const gone = tokenOf(m, [], {
      bound: true,
      member: { chains: [] },
      exitHistory: [SEPOLIA, SEPOLIA + 7n],
    })
    const x = expandRemovalFrom(ctxOf(), removal(m), inputsOf([gone]), stopped)
    const close = x.specs.find((s) => s.step.name === 'closePoolGroupMembers')!
    const drains = x.specs.filter((s) => s.step.name === 'awaitOutboundDrain')
    assert.equal(drains.length, 2)
    for (const d of drains) assert.ok(close.step.dependsOn.includes(d.step.id))
  })
})

describe('S9d review M2: the deregistration drops and closes after the waits', () => {
  it('driven lanes: one CONNECTION-role drop closing them, after their drains; no separate close', () => {
    const m = mint()
    const x = expandRemovalFrom(
      ctxOf(),
      removal(m, { mode: 'deregister' }),
      inputsOf([tokenOf(m, [laneOf(m, SEPOLIA, true), laneOf(m, SEPOLIA + 1n, true)])]),
      stopped,
    )
    const drop = x.specs.find((s) => s.step.name === 'dropMemberRemoteTokens')!
    assert.equal(drop.step.signer.kind, 'pool-group-role')
    assert.equal(drop.step.inputs.closeDroppedLanes, true)
    assert.deepEqual(drop.step.inputs.confirmInFlightDrained, [at(m), at(m, SEPOLIA + 1n)])
    assert.deepEqual(drop.step.inputs.confirmRemoteOutboundStopped, [at(m), at(m, SEPOLIA + 1n)])
    const drains = x.specs.filter((s) => s.step.name === 'awaitDrain').map((s) => s.step.id)
    assert.deepEqual([...drop.step.dependsOn].sort(), [...drains].sort())
    assert.ok(!x.specs.some((s) => s.step.operation === 'closePoolGroupLanes'))
    assert.ok(drop.step.writeSet.includes(`lane:${m}:${SEPOLIA}`))
  })

  it('no driven lane: the drop first (it closes nothing), the detaches after it', () => {
    const m = mint()
    const t = tokenOf(m, [laneOf(m, SEPOLIA, false)])
    t.member!.chains = [SEPOLIA + 3n]
    const x = expandRemovalFrom(ctxOf(), removal(m, { mode: 'deregister' }), inputsOf([t]), stopped)
    const drop = x.specs.find((s) => s.step.name === 'dropMemberRemoteTokens')!
    assert.deepEqual(drop.step.dependsOn, [])
    assert.equal(drop.step.inputs.closeDroppedLanes, undefined)
    const detach = x.specs.find((s) => s.step.operation === 'detachPoolGroupMemberLanes')!
    assert.ok(detach.step.dependsOn.includes(drop.step.id))
  })
})

describe('S9d review M3: an empty fee-token list is a value', () => {
  it('feeTokensToWrite: a version-2 registry is set (empty included); a given differing list rewrites', () => {
    const v2 = (feeTokens: string[]) => ({ version: 2, feeTokens })
    assert.equal(feeTokensToWrite(null, 'billing', false), true)
    assert.equal(feeTokensToWrite({ version: 1, feeTokens: [] }, [], true), true)
    assert.equal(feeTokensToWrite(v2([]), [], true), false)
    assert.equal(feeTokensToWrite(v2([]), 'billing', false), false)
    assert.equal(feeTokensToWrite(v2([]), 'billing', true), false)
    const a = mint()
    assert.equal(feeTokensToWrite(v2([a]), [a], true), false)
    assert.equal(feeTokensToWrite(v2([a]), [], true), true)
  })

  it('the plan reaches the post-check and the cutover with feeTokens: [] (no 4b loop), warned', async () => {
    const registry = (version: number | null) => ({
      poolGroupAddress: G,
      version,
      memberCount: 0,
      boundMemberCount: 0,
      feeTokens: [],
      unlistedBillingTokens: [],
    })
    // before 4b landed: the empty list is written once
    const first = await expand(statusOf({ registries: [registry(1)] }), { feeTokens: [] })
    assert.deepEqual(
      first.specs.find((s) => s.step.name === 'setPoolGroupFeeTokens')?.step.inputs.feeTokens,
      [],
    )
    // once it landed (a version-2 registry with the empty list): no 4b again, on to the cutover
    const cut = { cutover: true, confirmIrreversible: true, feeTokens: [] }
    const x = await expand(statusOf({ registries: [registry(2)] }), cut)
    assert.ok(!names(x).includes('setPoolGroupFeeTokens'), names(x).join(','))
    assert.ok(names(x).includes('postCheck'), names(x).join(','))
    assert.ok(names(x).includes('setPoolGroupParityCutover'), names(x).join(','))
    assert.ok(
      x.findings.some((f) => f.check === 'FEE_TOKEN_UNLISTED' && /lists no fee/.test(f.reason)),
    )
  })
})

describe('S9d review M4: only acknowledgeStoppedLanes skips the in-flight waits', () => {
  const b = mint()
  const st = () =>
    statusOf({
      handLinkedLanes: [
        { ...at(b), poolGroupAddress: G, class: 'nonMember', counted: false, live: true },
      ],
      cutoverMembershipStops: [{ ...at(b), poolGroupAddress: G }],
    })

  it('acknowledge.cutover.<g>.stoppedLanes resolves the lane, and the cutover still waits for it', async () => {
    const x = await expand(st(), {
      cutover: true,
      confirmIrreversible: true,
      acknowledge: { cutover: { [G]: { stoppedLanes: [at(b)] } } },
    })
    const cut = x.specs.find((s) => s.step.name === 'setPoolGroupParityCutover')!
    assert.ok(cut, names(x).join(','))
    assert.ok(cut.step.dependsOn.some((d) => d.includes('/awaitDrain/')))
    assert.ok(names(x).includes('awaitRemoteOutboundStop'))
    // the drain blocks until attested
    const drain = x.specs.find((s) => s.step.name === 'awaitDrain')!
    assert.match((await drain.evaluate!())!.reason, /confirmInFlightDrained/)
    const attested = await expand(st(), {
      cutover: true,
      confirmIrreversible: true,
      acknowledge: { cutover: { [G]: { stoppedLanes: [at(b)] } } },
      confirmInFlightDrained: [at(b)],
    })
    const released = attested.specs.find((s) => s.step.name === 'awaitDrain')!
    assert.equal(await released.evaluate!(), null)
  })

  it('acknowledgeStoppedLanes skips them, with a warning naming the skip', async () => {
    const x = await expand(st(), {
      cutover: true,
      confirmIrreversible: true,
      resolve: { acknowledgeStop: [at(b)] },
      acknowledgeStoppedLanes: [at(b)],
    })
    assert.ok(!names(x).includes('awaitDrain'))
    assert.ok(
      x.findings.some(
        (f) =>
          f.check === 'MEMBER_LANE_STOPPED' &&
          f.tokenAddress === b &&
          /without its in-flight waits/.test(f.reason),
      ),
    )
  })
})

describe('S9d review minor 3: a given table must hold the addresses', () => {
  /** A lookup table account's bytes (active, no authority) holding `addresses`. */
  const tableData = (addresses: PublicKey[]) => {
    const data = Buffer.alloc(56 + 32 * addresses.length)
    data.writeUInt32LE(1, 0)
    data.writeBigUInt64LE(18446744073709551615n, 4)
    addresses.forEach((a, i) => a.toBuffer().copy(data, 56 + 32 * i))
    assert.equal(AddressLookupTableAccount.deserialize(data).addresses.length, addresses.length)
    return data
  }
  const a = Keypair.generate().publicKey
  const b = Keypair.generate().publicKey
  const tables = new Map([
    ['partial', tableData([a])],
    ['full', tableData([a, b])],
  ])
  const keyOf = new Map([...tables.keys()].map((k) => [Keypair.generate().publicKey.toBase58(), k]))
  const connection = {
    getMultipleAccountsInfo: (keys: PublicKey[]) =>
      Promise.resolve(
        keys.map((key) =>
          keyOf.has(key.toBase58()) ? { data: tables.get(keyOf.get(key.toBase58())!)! } : null,
        ),
      ),
    getProgramAccounts: () => Promise.resolve([]),
  }
  const [partial, full] = [...keyOf.keys()]

  it('tableHolds reads the table: a table that exists is not enough', async () => {
    const ctx = ctxOf({}, connection)
    assert.equal(await tableHolds(ctx, partial!, [a, b]), false)
    assert.equal(await tableHolds(ctx, full!, [a, b]), true)
    assert.equal(await tableHolds(ctx, mint(), [a]), false)
  })

  it('existingTable: a budget table that misses an address is not used', async () => {
    const only = ctxOf({ budget: { lookupTableAddresses: [partial!] } }, connection)
    assert.equal(await existingTable(only, [a, b]), undefined)
    const both = ctxOf({ budget: { lookupTableAddresses: [partial!, full!] } }, connection)
    assert.equal(await existingTable(both, [a, b]), full)
  })
})

describe('S9d review minor 6: an FTF override that does not decode', () => {
  it('refuses the inline move with the reason; a readable or absent override does not', () => {
    const lane = `${mint()}:${SEPOLIA}`
    assert.match(
      ftfOverrideRefusal({ ftfOverrideUnreadable: 'offset 8 out of range' }, lane) ?? '',
      /does not decode \(offset 8 out of range\).*cannot write its fast-finality buckets/,
    )
    assert.equal(ftfOverrideRefusal({}, lane), undefined)
  })
})
