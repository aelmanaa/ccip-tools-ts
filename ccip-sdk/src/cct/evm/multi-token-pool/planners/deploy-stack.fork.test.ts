/**
 * `deployMultiTokenPoolStack` on an anvil fork of Sepolia (E12): a fresh deployer deploys and wires a
 * stack from the Router alone (TAR and RMN proxy read from it), hands it over to `newOwner`, which
 * lands its accepts; a rerun resumes from chain state and ends with nothing to do.
 *
 * Run: `with-private-rpcs.sh node --test src/cct/evm/multi-token-pool/planners/deploy-stack.fork.test.ts`.
 */

import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'

import { Wallet, ZeroAddress, getAddress } from 'ethers'

import { withForkRetry } from '../../../../evm/fork-retry.test.helpers.ts'
import { CCTParamsInvalidError } from '../../../errors.ts'
import { EVMTokenManager } from '../../index.ts'
import { mined } from '../../pool-config-manager/operations/fork.test.helpers.ts'
import { GetMultiTokenPoolState } from '../operations/index.ts'
import {
  type Fork,
  SEPOLIA_POOL,
  fork,
  impersonate,
  opsOf,
  settled,
  skip,
  stackRecovery,
} from './__tests__/fork-harness.ts'
import { vendoredCodeMismatch } from './stack-reads.ts'

describe('deployMultiTokenPoolStack (Sepolia fork)', { skip, timeout: 3_600_000 }, () => {
  let f: Fork | undefined

  before(async () => {
    f = await fork('RPC_SEPOLIA', 11155111)
  })
  after(async () => {
    f?.chain.provider.destroy()
    await f?.instance.stop()
  })

  it('deploys, wires and hands over a stack, resuming from chain state', async () => {
    const F = f!
    const cct = EVMTokenManager.fromChain(F.chain)
    const live = await withForkRetry(() =>
      new GetMultiTokenPoolState().query(F.chain, { poolAddress: SEPOLIA_POOL }),
    )
    const router = live.router
    const tar = getAddress(await F.chain.getTokenAdminRegistryFor(router))
    const deployer = Wallet.createRandom().address
    const newOwner = Wallet.createRandom().address
    const configurer = Wallet.createRandom().address
    const [dWallet, oWallet] = [
      await impersonate(F.provider, deployer),
      await impersonate(F.provider, newOwner),
    ]
    const params = {
      router,
      providers: ['SameAddressRemoteTokenAddressProvider' as const],
      roleGrants: [{ role: 'CONFIG_ROLE' as const, account: configurer }],
      newOwner,
    }

    // 0. the plan, before anything exists: every step, on placeholders
    const plan0 = await cct.getMultiTokenPoolStackDeploymentPlan({ ...params, sender: deployer })
    assert.deepEqual(plan0.deployed, {})
    assert.deepEqual(plan0.stackFindings, [])
    // C-7: a registry some ramp of the Router does not report is refused before any store deploys
    // (the live Router's OnRamps and newest OffRamps all report `tar`)
    await assert.rejects(
      cct.getMultiTokenPoolStackDeploymentPlan({
        ...params,
        tokenAdminRegistry: Wallet.createRandom().address,
        sender: deployer,
      }),
      (e: unknown) =>
        e instanceof CCTParamsInvalidError &&
        e.context.param === 'tokenAdminRegistry' &&
        /is not the registry every ramp of Router .* reports 0x/i.test(String(e.context.reason)),
    )
    const names0 = new Set<string>(plan0.steps.map((s) => s.name))
    for (const n of [
      'deployConnectionPolicyStore',
      'deployPoolConfigManager',
      'deployMultiTokenPool',
      'deployMultiTokenPoolProvider',
      'authorizePoolConfigManagerOnStores',
      'grantMultiTokenPoolRoles',
      'transferStackOwnership',
      'acceptStackOwnership',
      'beginDefaultAdminTransfer',
      'acceptDefaultAdminTransfer',
    ])
      assert.ok(names0.has(n), n)

    // 1. the deployer: contracts, wiring, transfers and the admin schedule; then newOwner's accepts
    const r1 = await settled(
      F.provider,
      (r) => cct.deployMultiTokenPoolStack({ ...params, ...r, wallet: dWallet }),
      {},
      stackRecovery,
    )
    assert.match(r1.blockedBy?.reason ?? '', new RegExp(newOwner, 'i'))
    const d = r1.deployed
    for (const k of [
      'connectionPolicyStore',
      'feePolicyStore',
      'securityPolicyStore',
      'poolConfigManager',
      'pool',
    ] as const)
      assert.ok(d[k], k)
    assert.equal(d.providers?.length, 1)
    // M3 (E12 review): each landed deploy carries its address and its verification input
    // (a step recovered after a confirmation timeout carries its id only: counted, not inspected)
    const deploys = r1.steps.filter((st) => opsOf([st])[0]!.startsWith('deploy'))
    assert.ok(deploys.length >= 6, opsOf(deploys).join())
    for (const st of deploys.filter((x) => 'operation' in x)) {
      assert.ok(st.contractAddress && st.verification, `${st.id} carries its deploy`)
      assert.deepEqual(Object.values(st.created ?? {}), [st.contractAddress])
    }
    // m7 (E12 review): the stack's audit reaches the caller (a fresh PCM has a zero admin delay)
    assert.equal(r1.stackAuditError, undefined)
    assert.ok(
      r1.stackFindings?.some((x) => x.check === 'ZERO_ADMIN_DELAY') === true,
      r1.stackFindings?.map((x) => x.check).join() ?? 'no audit',
    )
    const ops1 = opsOf(r1.steps)
    assert.ok(ops1.includes('beginMultiTokenPoolDefaultAdminTransfer'))
    // the wiring is the chain's: the pool names the PCM, the PCM its stores, the TAR, the Router
    const state = await new GetMultiTokenPoolState().query(F.chain, { poolAddress: d.pool! })
    assert.equal(getAddress(state.router), getAddress(router))
    assert.equal(getAddress(state.rmnProxy), getAddress(live.rmnProxy))
    assert.equal(getAddress(state.poolConfigManager), d.poolConfigManager)
    const pcmState = await cct.getPoolConfigManagerState({
      poolConfigManager: d.poolConfigManager!,
    })
    assert.equal(getAddress(pcmState.tokenAdminRegistry), tar)

    // 2. a rerun by the deployer resumes from chain state (resume): nothing new it can land
    const again = await cct.getMultiTokenPoolStackDeploymentPlan({
      ...params,
      resume: true,
      sender: deployer,
    })
    assert.deepEqual(again.deployed, d)
    assert.ok(
      again.steps.every((s) => s.signer.address === newOwner || s.name === 'renounceDeployerRoles'),
    )

    // 3. newOwner lands its accepts (the admin one after the delay)
    const admin = await cct.getMultiTokenPoolStackDeploymentPlan({
      ...params,
      deployed: d,
      deployer,
      sender: newOwner,
    })
    // M2 (E12 review): the same step has the same id whichever actor plans it
    const idsOf = (p: { steps: { id: string; name: string }[] }) =>
      p.steps
        .filter((st) => st.name === 'acceptStackOwnership')
        .map((st) => st.id)
        .sort()
    assert.deepEqual(idsOf(admin), idsOf(again))
    const notBefore = admin.steps.find((s) => s.name === 'acceptDefaultAdminTransfer')?.notBefore
    const delayed = admin.blockedBy?.reason.match(/accepted from unix (\d+)/)?.[1]
    if (delayed) {
      await F.provider.send('evm_setNextBlockTimestamp', [Number(delayed) + 1])
      await F.provider.send('evm_mine', [])
    }
    assert.ok(
      notBefore !== undefined || delayed !== undefined,
      'the admin accept carries its delay',
    )
    const r2 = await settled(
      F.provider,
      (r) =>
        cct.deployMultiTokenPoolStack({ ...params, deployed: d, deployer, ...r, wallet: oWallet }),
      {},
      stackRecovery,
    )
    assert.equal(r2.blockedBy, undefined, r2.blockedBy?.reason ?? '')
    const ops2 = opsOf(r2.steps)
    assert.ok(ops2.includes('acceptMultiTokenPoolOwnership'))
    assert.ok(ops2.includes('acceptMultiTokenPoolDefaultAdminTransfer'))

    // 4. the deployer renounces what it still holds; then nothing is left
    const r3 = await settled(
      F.provider,
      (r) => cct.deployMultiTokenPoolStack({ ...params, deployed: d, ...r, wallet: dWallet }),
      {},
      stackRecovery,
    )
    assert.equal(r3.blockedBy, undefined, r3.blockedBy?.reason ?? '')
    const done = await cct.getMultiTokenPoolStackDeploymentPlan({
      ...params,
      deployed: d,
      sender: deployer,
    })
    assert.deepEqual(done.steps, [])
    const owners = await Promise.all(
      [d.pool!, d.connectionPolicyStore!, d.feePolicyStore!, d.securityPolicyStore!].map(
        async (a) =>
          getAddress(
            String(
              await F.provider.call({ to: a, data: '0x8da5cb5b' }).then((w) => '0x' + w.slice(26)),
            ),
          ),
      ),
    )
    assert.ok(
      owners.every((o) => o === newOwner),
      'the pool and the stores are newOwner’s',
    )
    // (the empty plan also proves the CONFIG_ROLE grant held: the planner reads it, or plans it)
  })

  it('B1 (E12 review): a second stack never adopts the first; resume and anchors are held to the request', async () => {
    const F = f!
    const cct = EVMTokenManager.fromChain(F.chain)
    const live = await withForkRetry(() =>
      new GetMultiTokenPoolState().query(F.chain, { poolAddress: SEPOLIA_POOL }),
    )
    const deployer = Wallet.createRandom().address
    const dWallet = await impersonate(F.provider, deployer)
    const FACTORY_A = '0x93D440cdb530c840F9722C95cF0092cDb873Ac0E'
    const FACTORY_B = '0x0b80d132603D11DF2Ff5c63C18C0c22E7be7D1A8'
    const base = { router: live.router }
    // stack A, no hand-over
    const a = await settled(
      F.provider,
      (r) =>
        cct.deployMultiTokenPoolStack({
          ...base,
          providers: [{ type: 'FactoryTokenWithUIDPoolDataProvider', tokenFactory: FACTORY_A }],
          ...r,
          wallet: dWallet,
        }),
      {},
      stackRecovery,
    )
    assert.equal(a.blockedBy, undefined, a.blockedBy?.reason ?? '')
    // stack B, another factory, handed to a new owner: a new stack, A untouched
    const newOwner = Wallet.createRandom().address
    const bParams = {
      ...base,
      providers: [
        { type: 'FactoryTokenWithUIDPoolDataProvider' as const, tokenFactory: FACTORY_B },
      ],
      newOwner,
    }
    const b = await settled(
      F.provider,
      (r) => cct.deployMultiTokenPoolStack({ ...bParams, ...r, wallet: dWallet }),
      {},
      stackRecovery,
    )
    assert.notEqual(b.deployed.pool, a.deployed.pool)
    assert.notEqual(b.deployed.providers?.[0]?.address, a.deployed.providers?.[0]?.address)
    const aPool = await new GetMultiTokenPoolState().query(F.chain, {
      poolAddress: a.deployed.pool!,
    })
    assert.equal(getAddress(aPool.owner), getAddress(deployer), 'stack A stays the deployer’s')
    // resume: A and B both match a plain request of this deployer: refused, naming both
    await assert.rejects(
      cct.getMultiTokenPoolStackDeploymentPlan({
        ...base,
        newOwner,
        resume: true,
        sender: deployer,
      }),
      (e: unknown) =>
        e instanceof CCTParamsInvalidError && /match the request.*name the one/s.test(e.message),
    )
    // M3 (E12 review): anchors that do not wire together are refused (A's pool, B's PCM)
    await assert.rejects(
      cct.getMultiTokenPoolStackDeploymentPlan({
        ...base,
        deployed: { pool: a.deployed.pool!, poolConfigManager: b.deployed.poolConfigManager! },
        sender: deployer,
      }),
      (e: unknown) =>
        e instanceof CCTParamsInvalidError &&
        e.context.param === 'deployed.pool' &&
        /names PoolConfigManager/.test(e.message),
    )
    // anchors are held to the request: another RMN proxy, a provider of another kind
    await assert.rejects(
      cct.getMultiTokenPoolStackDeploymentPlan({
        ...base,
        rmnProxy: getAddress('0x' + '11'.repeat(20)),
        deployed: { pool: a.deployed.pool! },
        sender: deployer,
      }),
      (e: unknown) => e instanceof CCTParamsInvalidError && e.context.param === 'deployed.pool',
    )
    await assert.rejects(
      cct.getMultiTokenPoolStackDeploymentPlan({
        ...bParams,
        deployed: {
          providers: [
            {
              type: 'FactoryTokenWithUIDPoolDataProvider',
              address: a.deployed.providers![0]!.address,
            },
          ],
        },
        sender: deployer,
      }),
      (e: unknown) => e instanceof CCTParamsInvalidError && /token factory is/.test(e.message),
    )
    // N3 (mutants C1, C3): a store anchor whose code has the vendored type and length but other
    //   bytes (one byte of its metadata hash flipped) is refused as not vendored
    const real = await F.provider.getCode(a.deployed.connectionPolicyStore!)
    // solc ends the runtime code with its CBOR metadata and that metadata's 2-byte length; a byte
    // inside it is never executed
    const metaLength = parseInt(real.slice(-4), 16)
    assert.ok(
      metaLength > 4 && (metaLength + 2) * 2 < real.length - 2,
      'the store code ends in metadata',
    )
    const flip = real.length - 4 - metaLength * 2 + 4
    const byte = real.slice(flip, flip + 2)
    const tampered = real.slice(0, flip) + (byte === 'ff' ? '00' : 'ff') + real.slice(flip + 2)
    assert.equal(tampered.length, real.length)
    const fake = Wallet.createRandom().address
    await F.provider.send('anvil_setCode', [fake, tampered])
    await assert.rejects(
      cct.getMultiTokenPoolStackDeploymentPlan({
        ...base,
        deployed: { connectionPolicyStore: fake },
        sender: deployer,
      }),
      (e: unknown) =>
        e instanceof CCTParamsInvalidError &&
        e.context.param === 'deployed.connectionPolicyStore' &&
        /not the SDK's vendored bytecode/.test(e.message),
    )
    // N9 (mutant C2): a pool anchor tampered the same way is refused for its code too
    const realPool = await F.provider.getCode(a.deployed.pool!)
    const poolMeta = parseInt(realPool.slice(-4), 16)
    const pflip = realPool.length - 4 - poolMeta * 2 + 4
    const pbyte = realPool.slice(pflip, pflip + 2)
    const fakePool = Wallet.createRandom().address
    await F.provider.send('anvil_setCode', [
      fakePool,
      realPool.slice(0, pflip) + (pbyte === 'ff' ? '00' : 'ff') + realPool.slice(pflip + 2),
    ])
    await assert.rejects(
      cct.getMultiTokenPoolStackDeploymentPlan({
        ...base,
        deployed: { pool: fakePool },
        sender: deployer,
      }),
      (e: unknown) =>
        e instanceof CCTParamsInvalidError &&
        e.context.param === 'deployed.pool' &&
        /not the SDK's vendored bytecode/.test(e.message),
    )
  })

  it('N1/N7 (E12 re-check): the unsigned form over two waves, its deploys named by their transactions', async () => {
    const F = f!
    const cct = EVMTokenManager.fromChain(F.chain)
    const live = await withForkRetry(() =>
      new GetMultiTokenPoolState().query(F.chain, { poolAddress: SEPOLIA_POOL }),
    )
    const deployer = Wallet.createRandom().address
    const dWallet = await impersonate(F.provider, deployer)
    const base = {
      router: live.router,
      providers: ['SameAddressRemoteTokenAddressProvider' as const],
      sender: deployer,
    }
    // wave 1: the deploys, sent as the caller would
    const w1 = await cct.generateUnsignedDeployMultiTokenPoolStack(base)
    const deploys = w1.ready.filter((r) => r.step.operation.startsWith('deploy'))
    assert.ok(deploys.length >= 4, w1.ready.map((r) => r.step.id).join())
    const hashes: Record<string, string> = {}
    for (const r of w1.ready)
      for (const tx of r.transaction.transactions) {
        const sent = await dWallet.sendTransaction(tx)
        hashes[r.step.id] = sent.hash
        assert.equal(await mined(F.provider, Promise.resolve(sent)), 1)
      }
    // wave 2 of the same run: the deploys named by their transactions never come back; the
    // stores are read from the receipts and checked as anchors
    const w2 = await cct.generateUnsignedDeployMultiTokenPoolStack({
      ...base,
      runId: w1.runId,
      landedTxHashes: hashes,
    })
    const again = w2.ready.filter((r) => deploys.some((d) => d.step.id === r.step.id))
    assert.deepEqual(
      again.map((r) => r.step.id),
      [],
    )
    assert.ok(
      w2.deployed.connectionPolicyStore &&
        w2.deployed.feePolicyStore &&
        w2.deployed.securityPolicyStore,
      JSON.stringify(w2.deployed),
    )
    assert.ok(w2.ready.some((r) => r.step.operation === 'deployPoolConfigManager'))
    // pendingStepHashes keeps its own meaning (N7): the same ids as pending inputs hashes do not
    // place the deploys (they stay pending), and nothing reads them as transactions
    const asPending = await cct.generateUnsignedDeployMultiTokenPoolStack({
      ...base,
      runId: w1.runId,
      pendingStepHashes: hashes,
    })
    assert.deepEqual(asPending.deployed, {})

    // N6 repro (1): another account's store deploy, named under this deployer's id: refused
    const other = Wallet.createRandom().address
    const oWallet = await impersonate(F.provider, other)
    const [storeStep] = deploys
    // the same deploy, sent by another account (its own sender)
    const { from: _deployer, ...deployTx } = storeStep!.transaction.transactions[0]!
    const foreign = await oWallet.sendTransaction(deployTx)
    assert.equal(await mined(F.provider, Promise.resolve(foreign)), 1)
    const fresh = Wallet.createRandom().address
    await impersonate(F.provider, fresh)
    const f1 = await cct.generateUnsignedDeployMultiTokenPoolStack({ ...base, sender: fresh })
    const freshStore = f1.ready.find((r) => r.step.operation === storeStep!.step.operation)!
    await assert.rejects(
      cct.generateUnsignedDeployMultiTokenPoolStack({
        ...base,
        sender: fresh,
        runId: f1.runId,
        landedTxHashes: { [freshStore.step.id]: foreign.hash },
      }),
      (e: unknown) =>
        e instanceof CCTParamsInvalidError &&
        String(e.context.param).startsWith('landedTxHashes.') &&
        /not the deployer/.test(e.message),
    )
    // N6 repro (2): stack A's transactions handed to stack B (same deployer, another run) are never
    // read: B's deploy ids are its own run's
    const b1 = await cct.generateUnsignedDeployMultiTokenPoolStack(base)
    const b2 = await cct.generateUnsignedDeployMultiTokenPoolStack({
      ...base,
      runId: b1.runId,
      landedTxHashes: hashes,
    })
    assert.deepEqual(b2.deployed, {})
    assert.ok(b2.ready.some((r) => r.step.operation === 'deployPolicyStore'))
  })

  it('M1/M4 (E12 review): vendored code only; unsigned placeholders never ready; a real renounce after a non-zero admin delay', async () => {
    const F = f!
    const cct = EVMTokenManager.fromChain(F.chain)
    const live = await withForkRetry(() =>
      new GetMultiTokenPoolState().query(F.chain, { poolAddress: SEPOLIA_POOL }),
    )
    // M1: the live mttp-core pool (2.1.0-dev) runs the vendored code; a SameAddress provider is not
    //   the vendored UID provider whatever it answers
    // read at a block, from a sender with no code (N4, N5)
    const at = { from: Wallet.createRandom().address, blockTag: await F.provider.getBlockNumber() }
    assert.equal(
      await vendoredCodeMismatch(
        F.chain,
        SEPOLIA_POOL,
        'BurnMintMultiTokenPool',
        [live.rmnProxy, live.router, live.poolConfigManager],
        at,
      ),
      undefined,
    )
    // no code at the plan's block: its own, retryable reason (N5)
    assert.match(
      (await vendoredCodeMismatch(
        F.chain,
        Wallet.createRandom().address,
        'BurnMintMultiTokenPool',
        [],
        at,
      )) ?? '',
      /no code at the plan's block/,
    )
    const deployer = Wallet.createRandom().address
    const dWallet = await impersonate(F.provider, deployer)
    const newOwner = Wallet.createRandom().address
    const oWallet = await impersonate(F.provider, newOwner)
    const base = {
      router: live.router,
      providers: ['SameAddressRemoteTokenAddressProvider' as const],
    }
    // M4 (a): from scratch, the unsigned wave is the deploys only: no placeholder is built
    const wave = await cct.generateUnsignedDeployMultiTokenPoolStack({ ...base, sender: deployer })
    assert.ok(wave.ready.length >= 4)
    for (const r of wave.ready) {
      assert.ok(r.step.operation.startsWith('deploy'), r.step.id)
      assert.ok(
        !JSON.stringify(r.step.inputs).includes(ZeroAddress),
        `${r.step.id} has a placeholder`,
      )
    }
    // the stack, no hand-over yet
    const s1 = await settled(
      F.provider,
      (r) => cct.deployMultiTokenPoolStack({ ...base, ...r, wallet: dWallet }),
      {},
      stackRecovery,
    )
    const d = s1.deployed
    const sameAddress = d.providers![0]!.address
    assert.match(
      (await vendoredCodeMismatch(
        F.chain,
        sameAddress,
        'FactoryTokenWithUIDPoolDataProvider',
        [sameAddress],
        { from: deployer, blockTag: await F.provider.getBlockNumber() },
      )) ?? '',
      /not the SDK's vendored bytecode/,
    )
    // M4 (b, c): the deployer holds CONFIG_ROLE, and the admin transfer waits an hour
    for (const write of [
      cct.grantMultiTokenPoolRole({
        poolConfigManager: d.poolConfigManager!,
        role: 'CONFIG_ROLE',
        account: deployer,
        wallet: dWallet,
      }),
      cct.changeMultiTokenPoolDefaultAdminDelay({
        poolConfigManager: d.poolConfigManager!,
        newDelay: 3600,
        wallet: dWallet,
      }),
    ])
      assert.equal(await mined(F.provider, write), 1)
    const warp = async (seconds: number) => {
      const { timestamp } = (await F.provider.getBlock('latest'))!
      await F.provider.send('evm_setNextBlockTimestamp', [timestamp + seconds])
      await F.provider.send('evm_mine', [])
    }
    await warp(3601) // the delay change applies
    const handOver = { ...base, newOwner, deployed: d }
    const h1 = await settled(
      F.provider,
      (r) => cct.deployMultiTokenPoolStack({ ...handOver, ...r, wallet: dWallet }),
      {},
      stackRecovery,
    )
    assert.ok(opsOf(h1.steps).includes('beginMultiTokenPoolDefaultAdminTransfer'))
    // newOwner accepts the ownerships; the admin accept waits for the delay, and nothing renounces yet
    const o1 = await settled(
      F.provider,
      (r) => cct.deployMultiTokenPoolStack({ ...handOver, deployer, ...r, wallet: oWallet }),
      {},
      stackRecovery,
    )
    assert.match(o1.blockedBy?.reason ?? '', /can be accepted from unix/)
    const early = await cct.getMultiTokenPoolStackDeploymentPlan({
      ...handOver,
      sender: deployer,
    })
    // the accept is held for newOwner until the schedule; the renounce waits on it (m3)
    const accept = early.steps.find((st) => st.name === 'acceptDefaultAdminTransfer')
    assert.ok(accept && early.blockedBy?.steps?.includes(accept.id), early.blockedBy?.reason ?? '')
    const renounce = early.steps.find((st) => st.name === 'renounceDeployerRoles')
    assert.ok(renounce?.dependsOn.includes(accept.id))
    await warp(3601)
    const o2 = await settled(
      F.provider,
      (r) => cct.deployMultiTokenPoolStack({ ...handOver, deployer, ...r, wallet: oWallet }),
      {},
      stackRecovery,
    )
    assert.ok(opsOf(o2.steps).includes('acceptMultiTokenPoolDefaultAdminTransfer'))
    // the deployer renounces CONFIG_ROLE, after the accept: then nothing is left
    const r3 = await settled(
      F.provider,
      (r) => cct.deployMultiTokenPoolStack({ ...handOver, ...r, wallet: dWallet }),
      {},
      stackRecovery,
    )
    assert.deepEqual(opsOf(r3.steps), ['renounceMultiTokenPoolRole'])
    const done = await cct.getMultiTokenPoolStackDeploymentPlan({ ...handOver, sender: deployer })
    assert.deepEqual(done.steps, [])
  })
})
