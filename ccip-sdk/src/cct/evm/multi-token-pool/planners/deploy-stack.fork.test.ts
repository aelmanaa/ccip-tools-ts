/**
 * `deployMultiTokenPoolStack` on an anvil fork of Sepolia (E12): a fresh deployer deploys and wires a
 * stack from the Router alone (TAR and RMN proxy read from it), hands it over to `newOwner`, which
 * lands its accepts; a rerun resumes from chain state and ends with nothing to do.
 *
 * Run: `with-private-rpcs.sh node --test src/cct/evm/multi-token-pool/planners/deploy-stack.fork.test.ts`.
 */

import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'

import { Wallet, getAddress } from 'ethers'

import { withForkRetry } from '../../../../evm/fork-retry.test.helpers.ts'
import { EVMTokenManager } from '../../index.ts'
import { GetMultiTokenPoolState } from '../operations/index.ts'
import {
  type Fork,
  SEPOLIA_POOL,
  fork,
  impersonate,
  opsOf,
  settled,
  skip,
} from './__tests__/fork-harness.ts'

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
    const r1 = await settled(F.provider, (r) =>
      cct.deployMultiTokenPoolStack({ ...params, ...r, wallet: dWallet }),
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
    const deploys = r1.steps.filter((st) => st.operation.startsWith('deploy'))
    assert.ok(deploys.length >= 6, deploys.map((st) => st.operation).join())
    for (const st of deploys) {
      assert.ok(st.contractAddress && st.verification, `${st.id} carries its deploy`)
      assert.deepEqual(Object.values(st.created ?? {}), [st.contractAddress])
    }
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

    // 2. a rerun by the deployer resumes from chain state: nothing new it can land
    const again = await cct.getMultiTokenPoolStackDeploymentPlan({ ...params, sender: deployer })
    assert.deepEqual(again.deployed, d)
    assert.ok(
      again.steps.every((s) => s.signer.address === newOwner || s.name === 'renounceDeployerRoles'),
    )

    // 3. newOwner lands its accepts (the admin one after the delay)
    const admin = await cct.getMultiTokenPoolStackDeploymentPlan({
      ...params,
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
    const r2 = await settled(F.provider, (r) =>
      cct.deployMultiTokenPoolStack({ ...params, deployed: d, deployer, ...r, wallet: oWallet }),
    )
    assert.equal(r2.blockedBy, undefined, r2.blockedBy?.reason ?? '')
    const ops2 = opsOf(r2.steps)
    assert.ok(ops2.includes('acceptMultiTokenPoolOwnership'))
    assert.ok(ops2.includes('acceptMultiTokenPoolDefaultAdminTransfer'))

    // 4. the deployer renounces what it still holds; then nothing is left
    const r3 = await settled(F.provider, (r) =>
      cct.deployMultiTokenPoolStack({ ...params, ...r, wallet: dWallet }),
    )
    assert.equal(r3.blockedBy, undefined, r3.blockedBy?.reason ?? '')
    const done = await cct.getMultiTokenPoolStackDeploymentPlan({ ...params, sender: deployer })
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
})
