/**
 * Every sealed owner-gated write is re-checked by its own op: the snapshot check's registry must be
 * exactly the owned ops that seal a snapshot.
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { keccak256 } from 'ethers'

import { canonicalHash, sealMultiTokenPoolSnapshot } from '../../canonical.ts'
import { CCTParamsInvalidError } from '../../errors.ts'
import {
  ApplyMultiTokenPoolHooksAllowlistUpdates,
  SetMultiTokenPoolHooksBlocklist,
  SetMultiTokenPoolHooksPolicyEngine,
} from '../multi-token-pool-hooks/operations/hooks-config-writes.ts'
import { UpdateMultiTokenPoolHooksAuthorizedCallers } from '../multi-token-pool-hooks/operations/update-multi-token-pool-hooks-authorized-callers.ts'
import { UpdatePolicyStoreAuthorizedCallers } from '../policy-store/operations/update-policy-store-authorized-callers.ts'
import {
  CheckMultiTokenPoolSnapshot,
  OWNED_SEALED_OPS,
  REGISTRY_SEALED_OPS,
} from '../pool-config-manager/operations/check-multi-token-pool-snapshot.ts'
import {
  AcceptMultiTokenPoolHooksOwnership,
  AcceptMultiTokenPoolOwnership,
  AcceptPolicyStoreOwnership,
  TransferMultiTokenPoolHooksOwnership,
  TransferMultiTokenPoolOwnership,
  TransferPolicyStoreOwnership,
} from './operations/ownership-writes.ts'
import { SetMultiTokenPoolRouter } from './operations/set-multi-token-pool-router.ts'
import { SetPoolConfigManager } from './operations/set-pool-config-manager.ts'
import { OWNER, POOL, stackChain } from './stack.test.helpers.ts'

describe('sealed owner-gated writes', () => {
  it('the snapshot check registers exactly the owned ops that seal a snapshot', () => {
    const ops = [
      new SetMultiTokenPoolRouter(),
      new SetPoolConfigManager(),
      new TransferMultiTokenPoolOwnership(),
      new AcceptMultiTokenPoolOwnership(),
      new UpdatePolicyStoreAuthorizedCallers(),
      new TransferPolicyStoreOwnership(),
      new AcceptPolicyStoreOwnership(),
      new UpdateMultiTokenPoolHooksAuthorizedCallers(),
      new ApplyMultiTokenPoolHooksAllowlistUpdates(),
      new SetMultiTokenPoolHooksPolicyEngine(),
      new SetMultiTokenPoolHooksBlocklist(),
      new TransferMultiTokenPoolHooksOwnership(),
      new AcceptMultiTokenPoolHooksOwnership(),
    ]
    const sealing = ops
      .filter((op) => (op as unknown as { sealing: { seals: boolean } }).sealing.seals)
      .map((op) => op.name)
      .sort()
    assert.deepEqual([...OWNED_SEALED_OPS.keys()].sort(), sealing)
    assert.equal(sealing.length, 4)
  })

  it('registers setPool as the only registry write that seals (E8 review M5)', () => {
    assert.deepEqual([...REGISTRY_SEALED_OPS.keys()], ['setPool'])
  })

  it('refuses a snapshot of an unsealed owned write by name, before reading its target (m12)', async () => {
    const { chain, calls } = stackChain()
    const data = '0x79ba5097' // acceptOwnership()
    const snapshot = sealMultiTokenPoolSnapshot({
      observedAt: 1n,
      operation: new AcceptMultiTokenPoolOwnership().name,
      expected: {},
      guardInputsHash: canonicalHash({}),
      calldataHash: keccak256(data),
    })
    await assert.rejects(
      new CheckMultiTokenPoolSnapshot().query(chain, {
        snapshot,
        transaction: { family: 'EVM', transactions: [{ to: POOL, data }] },
        sender: OWNER,
      }),
      (e: unknown) =>
        e instanceof CCTParamsInvalidError &&
        e.context.param === 'snapshot.operation' &&
        /is not a multi-token pool write this check can re-read/.test(String(e.context.reason)),
    )
    assert.deepEqual(calls, [])
  })
})
