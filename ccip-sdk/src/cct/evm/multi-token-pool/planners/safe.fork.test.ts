/**
 * `toSafeTransactions` through a real Safe on a Sepolia anvil fork (E10 review M2): a 1-of-1 Safe
 * 1.4.1 (the canonical deployments, checked for code) holds the PCM roles and enables a chain on a
 * fresh stack. Each wave's batches run as one `execTransaction` that delegate-calls
 * `MultiSendCallOnly`, so a batch lands atomically; each batch's gas, the sum of its steps' build-time
 * estimates, is checked against what the Safe transaction used.
 *
 * Run: `with-private-rpcs.sh node --test src/cct/evm/multi-token-pool/planners/safe.fork.test.ts`.
 */

import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'

import {
  Contract,
  Interface,
  Wallet,
  ZeroAddress,
  concat,
  getAddress,
  solidityPacked,
  toBeHex,
  zeroPadValue,
} from 'ethers'

import { rpcEndpoint } from '../../../../../../scripts/test-endpoints.ts'
import { EVMChain } from '../../../../evm/index.ts'
import { mined } from '../../pool-config-manager/operations/fork.test.helpers.ts'
import { POOL_CONFIG_MANAGER_ROLES } from '../contracts.ts'
import {
  type Fork,
  FUJI_POOL,
  OPEN_BUCKETS,
  SEPOLIA_POOL,
  fork,
  freshStack,
  impersonate,
  skip,
} from './__tests__/fork-harness.ts'
import { toSafeTransactions } from './safe.ts'
import type { EnableMultiTokenPoolChainParams } from './types.ts'

/** Safe 1.4.1, as `safe-global/safe-deployments` lists it (the same address on every chain). */
const SAFE = {
  singleton: '0x41675C099F32341bf84BFc5382aF534df5C7461a',
  factory: '0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67',
  multiSendCallOnly: '0x9641d764fc13c8B624c04430C7356C1C7C8102e2',
} as const

const SAFE_IFACE = new Interface([
  'function setup(address[] owners, uint256 threshold, address to, bytes data, address fallbackHandler, address paymentToken, uint256 payment, address paymentReceiver)',
  'function execTransaction(address to, uint256 value, bytes data, uint8 operation, uint256 safeTxGas, uint256 baseGas, uint256 gasPrice, address gasToken, address refundReceiver, bytes signatures) payable returns (bool)',
])
const FACTORY_IFACE = new Interface([
  'function createProxyWithNonce(address singleton, bytes initializer, uint256 saltNonce) returns (address)',
])
const MULTISEND_IFACE = new Interface(['function multiSend(bytes transactions)'])

describe(
  'toSafeTransactions through a real Safe MultiSend (Sepolia fork)',
  { skip, timeout: 3_600_000 },
  () => {
    let sepolia: Fork | undefined
    let fuji: EVMChain | undefined

    before(async () => {
      sepolia = await fork('RPC_SEPOLIA', 11155111)
    })
    after(async () => {
      fuji?.provider.destroy()
      sepolia?.chain.provider.destroy()
      await sepolia?.instance.stop()
    })
    const f = () => sepolia!

    it('enables a chain through MultiSend batches: atomic per batch, within the estimated gas', async () => {
      for (const a of Object.values(SAFE))
        assert.notEqual(await f().provider.getCode(a), '0x', `Safe 1.4.1 contract ${a} on Sepolia`)
      const stack = await freshStack(f(), SEPOLIA_POOL)
      // a 1-of-1 Safe with its own owner (the stack operator sends only through the SDK, whose nonce
      // tracking another sender would break): the owner approves by sending (pre-validated signature)
      const owner = Wallet.createRandom().address
      const ownerSigner = await impersonate(f().provider, owner)
      const factory = new Contract(SAFE.factory, FACTORY_IFACE, ownerSigner)
      const initializer = SAFE_IFACE.encodeFunctionData('setup', [
        [owner],
        1,
        ZeroAddress,
        '0x',
        ZeroAddress,
        ZeroAddress,
        0,
        ZeroAddress,
      ])
      const create = factory.getFunction('createProxyWithNonce')
      const safe = getAddress(String(await create.staticCall(SAFE.singleton, initializer, 7n)))
      assert.equal(await mined(f().provider, create.send(SAFE.singleton, initializer, 7n)), 1)
      // the Safe holds every grantable PCM role
      for (const role of POOL_CONFIG_MANAGER_ROLES.filter((r) => r !== 'DEFAULT_ADMIN_ROLE'))
        assert.equal(
          await mined(
            f().provider,
            stack.cct.grantMultiTokenPoolRole({
              poolAddress: stack.poolAddress,
              role,
              account: safe,
              wallet: stack.wallet,
            }),
          ),
          1,
        )
      const signatures = concat([zeroPadValue(owner, 32), toBeHex(0, 32), '0x01'])
      const exec = new Contract(safe, SAFE_IFACE, ownerSigner).getFunction('execTransaction')

      const FUJI = 14767482510784806043n
      const params: EnableMultiTokenPoolChainParams = {
        poolAddress: stack.poolAddress,
        policy: 'safe-pol',
        remoteChain: {
          remoteChainSelector: FUJI,
          remotePools: [{ address: FUJI_POOL, allowLegacyPoolData: false }],
          rateLimits: OPEN_BUCKETS,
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
        // the Fuji side is only read (its pool reads long data): live Fuji, read-only
        getChain: async () => (fuji ??= await EVMChain.fromUrl(rpcEndpoint('RPC_FUJI'))),
      }
      const landedStepIds: string[] = []
      let runId: string | undefined
      let batchesRun = 0
      for (let wave = 0; wave < 10; wave++) {
        const g = await stack.cct.generateUnsignedEnableMultiTokenPoolChain({
          ...params,
          ...(runId && { runId }),
          landedStepIds,
          sender: safe,
        })
        runId = g.runId
        if (!g.ready.length) {
          assert.equal(g.blockedBy, undefined, g.blockedBy?.reason ?? '')
          break
        }
        const { batches, otherActorSteps } = toSafeTransactions({ ready: g.ready, safe })
        assert.deepEqual(otherActorSteps, [])
        for (const b of batches) {
          const packed = concat(
            b.calls.map((c) =>
              solidityPacked(
                ['uint8', 'address', 'uint256', 'uint256', 'bytes'],
                [0, c.to, c.value, (c.data.length - 2) / 2, c.data],
              ),
            ),
          )
          const data = MULTISEND_IFACE.encodeFunctionData('multiSend', [packed])
          const tx = await exec.send(
            SAFE.multiSendCallOnly,
            0,
            data,
            1,
            0,
            0,
            0,
            ZeroAddress,
            ZeroAddress,
            signatures,
            // the batch's limit: its estimate plus the margin, never the estimate itself
            { gasLimit: b.gasLimit },
          )
          const receipt = await f().provider.waitForTransaction(tx.hash, 1, 600_000)
          assert.equal(receipt?.status, 1)
          // the Safe emits ExecutionFailure (not a revert) when an inner call fails: the batch is atomic
          assert.ok(
            !receipt!.logs.some((l) => l.topics[0] === SAFE_EXECUTION_FAILURE),
            `batch ${b.stepIds.join(', ')} failed inside the Safe`,
          )
          // the build-time estimates cover what the batch used (each counts its own 21k base)
          assert.ok(receipt!.gasUsed <= b.gas, `batch used ${receipt!.gasUsed}, estimated ${b.gas}`)
          assert.ok(b.gasLimit > b.gas)
          landedStepIds.push(...b.stepIds)
          batchesRun++
        }
      }
      assert.ok(batchesRun >= 2, `ran ${batchesRun} batch(es)`)
      const done = await stack.cct.getMultiTokenPoolChainEnablementPlan({ ...params, sender: safe })
      assert.deepEqual(done.steps, [])
    })
  },
)

/** `ExecutionFailure(bytes32,uint256)` of Safe 1.4.1. */
const SAFE_EXECUTION_FAILURE = '0x23428b18acfb3ea64b08dc0c1d296ea9c09702c09083ca5272e64d115b687d23'
