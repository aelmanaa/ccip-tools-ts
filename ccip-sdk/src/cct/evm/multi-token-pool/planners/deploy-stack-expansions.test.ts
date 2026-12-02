/**
 * Stack deployment expansion goldens (E12 review M4): the hand-over order, the renounce gating, the
 * placeholder discipline and the admin delay, on an injected stack state (`PlannerContext.reads`),
 * no RPC. One case per surviving mutant of the review.
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { ZeroAddress, getAddress } from 'ethers'

import type { EVMChain } from '../../../../evm/index.ts'
import { CCTParamsInvalidError } from '../../../errors.ts'
import type { PlannerContext, PlannerReads, StepSpec } from './context.ts'
import { expandStack, parseStack } from './deploy-stack.ts'
import type { StackState } from './stack-reads.ts'
import type { DeployMultiTokenPoolStackParams } from './types.ts'

const ROUTER = getAddress('0x' + '0b'.repeat(20))
const DEPLOYER = getAddress('0x' + 'de'.repeat(20))
const NEW_OWNER = getAddress('0x' + '5a'.repeat(20))
const CONFIGURER = getAddress('0x' + 'c0'.repeat(20))
const POOL = getAddress('0x' + '91'.repeat(20))
const PCM = getAddress('0x' + 'cc'.repeat(20))
const STORES = {
  connectionPolicyStore: getAddress('0x' + 'a1'.repeat(20)),
  feePolicyStore: getAddress('0x' + 'a2'.repeat(20)),
  securityPolicyStore: getAddress('0x' + 'a3'.repeat(20)),
}

/** A whole stack, deployed and wired, owned by the deployer; the admin transfer not begun. */
function deployedState(over: Partial<StackState> = {}): StackState {
  const own = { owner: DEPLOYER, pendingOwner: ZeroAddress }
  return {
    tar: getAddress('0x' + 'ad'.repeat(20)),
    rmnProxy: getAddress('0x' + 'ab'.repeat(20)),
    deployed: { ...STORES, poolConfigManager: PCM, pool: POOL },
    storeCallers: {
      ConnectionPolicyStore: [PCM],
      FeePolicyStore: [PCM],
      SecurityPolicyStore: [PCM],
    },
    rolesHeld: {},
    ownership: Object.fromEntries([POOL, ...Object.values(STORES)].map((a) => [a, own])) as never,
    admin: {
      defaultAdmin: DEPLOYER,
      pending: { newAdmin: ZeroAddress, schedule: 0n },
      delay: 0,
      pendingDelay: { newDelay: 0, schedule: 0n },
      delayIncreaseWait: 0,
    },
    now: 1_000n,
    ...over,
  }
}

function ctxOf(state: StackState): PlannerContext {
  return {
    operation: 'deployMultiTokenPoolStack',
    chain: {
      network: { name: 'ethereum-testnet-sepolia', chainSelector: 16015286601757825753n },
    } as unknown as EVMChain,
    pool: `stack-${DEPLOYER}`,
    pcm: { address: ZeroAddress, version: '2.1.0' as never },
    actor: DEPLOYER,
    thresholds: {},
    landed: new Set(),
    runId: 'r1',
    reads: { latestBlock: async () => 100, stackState: async () => structuredClone(state) },
  }
}

const plan = (state: StackState, over: Partial<DeployMultiTokenPoolStackParams> = {}) =>
  expandStack(
    ctxOf(state),
    parseStack('deployMultiTokenPoolStack', { router: ROUTER, newOwner: NEW_OWNER, ...over }),
  )
const byName = (specs: StepSpec<string>[], name: string) =>
  specs.filter((s) => s.step.name === name)
const idsOf = (specs: StepSpec<string>[], name: string) => byName(specs, name).map((s) => s.step.id)

describe('stack deployment expansion goldens (E12 review M4)', () => {
  it('N1/N6/N7: a later round places its deploys from checked receipts only, run-scoped', async () => {
    const scratch = deployedState({
      deployed: {},
      storeCallers: {},
      ownership: {},
      admin: undefined as never,
    })
    const STORE = getAddress('0x' + '5a'.repeat(20))
    const HASH = '0x' + 'ab'.repeat(32)
    type Receipt = Awaited<ReturnType<PlannerReads['receiptOf']>>
    const round = async (o: { receipt?: Receipt; landedOnly?: boolean; otherRun?: boolean }) => {
      const seen: { anchors?: object; resume?: boolean } = {}
      const ctx = ctxOf(scratch)
      ctx.reads = {
        ...ctx.reads,
        receiptOf: async () => o.receipt,
        stackState: async (_c, parsed) => {
          seen.anchors = parsed.deployed
          seen.resume = parsed.resume
          return structuredClone(scratch)
        },
      }
      const r1 = await expandStack(ctx, parseStack('deployMultiTokenPoolStack', { router: ROUTER }))
      const store = r1.specs.find((x) => x.step.operation === 'deployPolicyStore')!.step.id
      if (o.otherRun) ctx.runId = 'r2'
      if (o.landedOnly) ctx.landed = new Set([store])
      else {
        ctx.landedTx = new Map([[store, HASH]])
        ctx.landed = new Set([store])
      }
      const r = await expandStack(ctx, parseStack('deployMultiTokenPoolStack', { router: ROUTER }))
      return { r, seen, store }
    }
    const mined = (from: string): Receipt => ({
      ok: true,
      from,
      contractAddress: STORE,
      blockNumber: 100,
    })
    // the deployer's receipt: its contract joins the anchors (checked there), no deployer scan
    const ok = await round({ receipt: mined(DEPLOYER) })
    assert.equal(ok.seen.resume, false)
    assert.ok(Object.values(ok.seen.anchors ?? {}).includes(STORE), JSON.stringify(ok.seen.anchors))
    // another sender's transaction under this deployer's id: refused (N6)
    await assert.rejects(
      round({ receipt: mined(getAddress('0x' + '99'.repeat(20))) }),
      (e: unknown) =>
        e instanceof CCTParamsInvalidError &&
        /^landedTxHashes\./.test(String(e.context.param)) &&
        /not the deployer/.test(e.message),
    )
    // a hash the node does not know: refused, never waited for (N10)
    await assert.rejects(
      round({ receipt: { unknown: true } }),
      (e: unknown) =>
        e instanceof CCTParamsInvalidError &&
        /^landedTxHashes\./.test(String(e.context.param)) &&
        /not a transaction this chain's node knows/.test(e.message),
    )
    // not mined yet: blocked, nothing planned
    const waiting = await round({})
    assert.deepEqual(waiting.r.specs, [])
    assert.match(waiting.r.blockedBy?.reason ?? '', /not mined yet/)
    // landed without its transaction: blocked, naming landedTxHashes
    const lost = await round({ landedOnly: true })
    assert.deepEqual(lost.r.specs, [])
    assert.match(lost.r.blockedBy?.reason ?? '', /landedTxHashes/)
    // another run's ids never match this run's (N6): its transaction is not read
    const other = await round({ receipt: mined(DEPLOYER), otherRun: true })
    assert.ok(!Object.values(other.seen.anchors ?? {}).includes(STORE))
  })

  it('M1/M6: the transfers wait for every wiring step; the admin begin waits for the transfers', async () => {
    const r = await plan(
      deployedState({ storeCallers: { ConnectionPolicyStore: [], FeePolicyStore: [PCM] } }),
      { roleGrants: [{ role: 'CONFIG_ROLE', account: CONFIGURER }] },
    )
    const wiring = [
      ...idsOf(r.specs, 'authorizePoolConfigManagerOnStores'),
      ...idsOf(r.specs, 'grantMultiTokenPoolRoles'),
    ]
    assert.equal(wiring.length, 3, r.specs.map((s) => s.step.name).join())
    const transfers = byName(r.specs, 'transferStackOwnership')
    assert.equal(transfers.length, 4)
    for (const t of transfers)
      for (const w of wiring) assert.ok(t.step.dependsOn.includes(w), `${t.step.id} after ${w}`)
    const [begin] = byName(r.specs, 'beginDefaultAdminTransfer')
    for (const t of transfers) assert.ok(begin!.step.dependsOn.includes(t.step.id))
  })

  it('M4: from scratch, a grant waits for the PoolConfigManager it names (no placeholder is ready)', async () => {
    const r = await plan(
      deployedState({
        deployed: {},
        storeCallers: {},
        ownership: {},
        admin: undefined as never,
      }),
      { roleGrants: [{ role: 'CONFIG_ROLE', account: CONFIGURER }] },
    )
    const [deployPcm] = byName(r.specs, 'deployPoolConfigManager')
    const [grant] = byName(r.specs, 'grantMultiTokenPoolRoles')
    assert.ok(deployPcm && grant)
    assert.equal(grant.step.inputs.poolConfigManager, ZeroAddress)
    assert.ok(grant.step.dependsOn.includes(deployPcm.step.id))
  })

  it('M5/M7/m3: before the admin delay passes, the accept is held and the renounce waits on it; after it, the accept carries notBefore', async () => {
    const pendingUntil = (schedule: bigint) =>
      deployedState({
        ownership: Object.fromEntries(
          [POOL, ...Object.values(STORES)].map((a) => [
            a,
            { owner: NEW_OWNER, pendingOwner: ZeroAddress },
          ]),
        ) as never,
        rolesHeld: { [DEPLOYER]: ['CONFIG_ROLE'] },
        admin: {
          ...deployedState().admin!,
          pending: { newAdmin: NEW_OWNER, schedule },
          delay: 3600,
        },
      })
    // early: the accept stays in the plan, held by the block for newOwner (m3); the renounce waits on it
    const early = await plan(pendingUntil(2_000n))
    const [held] = byName(early.specs, 'acceptDefaultAdminTransfer')
    assert.ok(held)
    const block = early.blockedBy
    assert.ok(block)
    assert.match(block.reason, /can be accepted from unix 2000/)
    assert.deepEqual(block.steps, [held.step.id])
    assert.equal(block.actor?.address, NEW_OWNER)
    const [renounce] = byName(early.specs, 'renounceDeployerRoles')
    assert.ok(renounce?.step.dependsOn.includes(held.step.id))
    const late = await plan(pendingUntil(500n))
    const [accept] = byName(late.specs, 'acceptDefaultAdminTransfer')
    assert.ok(accept)
    assert.equal(accept.step.notBefore, 500n)
    assert.equal(accept.step.signer.address, NEW_OWNER)
  })

  it('M2: the deployer renounces only after the admin accept and every ownership accept', async () => {
    const r = await plan(
      deployedState({
        rolesHeld: { [DEPLOYER]: ['CONFIG_ROLE'] },
        admin: { ...deployedState().admin!, pending: { newAdmin: NEW_OWNER, schedule: 500n } },
      }),
    )
    const [renounce] = byName(r.specs, 'renounceDeployerRoles')
    assert.ok(renounce, r.specs.map((s) => s.step.name).join())
    const [acceptAdmin] = byName(r.specs, 'acceptDefaultAdminTransfer')
    assert.ok(renounce.step.dependsOn.includes(acceptAdmin!.step.id))
    for (const id of idsOf(r.specs, 'acceptStackOwnership'))
      assert.ok(renounce.step.dependsOn.includes(id), `after ${id}`)
  })

  it('m1: a grant to the deployer with a hand-over is refused (the hand-over renounces it)', async () => {
    await assert.rejects(
      plan(deployedState(), { roleGrants: [{ role: 'CONFIG_ROLE', account: DEPLOYER }] }),
      (e: unknown) =>
        /roleGrants\[0\]\.account/.test(
          String((e as { context?: { param?: string } }).context?.param),
        ),
    )
    // without a hand-over it stays
    await plan(deployedState(), {
      newOwner: undefined,
      roleGrants: [{ role: 'CONFIG_ROLE', account: DEPLOYER }],
    })
  })

  it('m2: after the hand-over, a new authorize or grant is the new owner and admin’s step', async () => {
    const handed = deployedState({
      storeCallers: {
        ConnectionPolicyStore: [],
        FeePolicyStore: [PCM],
        SecurityPolicyStore: [PCM],
      },
      ownership: Object.fromEntries(
        [POOL, ...Object.values(STORES)].map((a) => [
          a,
          { owner: NEW_OWNER, pendingOwner: ZeroAddress },
        ]),
      ) as never,
      admin: { ...deployedState().admin!, defaultAdmin: NEW_OWNER },
    })
    const r = await plan(handed, { roleGrants: [{ role: 'CONFIG_ROLE', account: CONFIGURER }] })
    assert.equal(
      byName(r.specs, 'authorizePoolConfigManagerOnStores')[0]?.step.signer.address,
      NEW_OWNER,
    )
    assert.equal(byName(r.specs, 'grantMultiTokenPoolRoles')[0]?.step.signer.address, NEW_OWNER)
  })
})
