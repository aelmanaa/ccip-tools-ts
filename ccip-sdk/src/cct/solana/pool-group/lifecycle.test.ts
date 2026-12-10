/**
 * S7 lifecycle helpers, pure: the 2f → 2g role mapping (`GroupRoleTable::migrated`), the
 * post-migration runbook follow-ups, and the admin rules at the schedule boundary (OZ
 * `_hasSchedulePassed`: `at < now`).
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { BN } from '@coral-xyz/anchor'
import { Keypair, PublicKey } from '@solana/web3.js'

import { inputOf } from './fixtures.test.helpers.ts'
import { postMigrationFollowUps } from './operations/lifecycle.ts'
import { decodeAdminRules, migratedRoles, schedulePassed } from './roles.ts'

const key = () => Keypair.generate().publicKey.toBase58()

describe('migration mapping (12 §4)', () => {
  it('every 2f key gets each EVM role it covered; a key in several 2f roles holds each once', () => {
    const [owner, policy, connection, fee, rate, security, pauser] = Array.from({ length: 7 }, key)
    const roles = migratedRoles(owner!, {
      policyAdmin: policy!,
      connectionAdmin: connection!,
      feeAdmin: fee!,
      rateLimitAdmin: rate!,
      securityAdmin: security!,
      pauser: pauser!,
      unpauser: pauser!,
    })
    assert.deepEqual(roles.CONFIG_ROLE, [owner])
    assert.deepEqual(roles.POLICY_ROLE, [policy])
    assert.deepEqual(roles.TOKEN_MANAGER_ROLE, [policy])
    assert.deepEqual(roles.PAUSER_ROLE, [policy, connection, pauser])
    assert.deepEqual(roles.CONNECTION_ROLE, [connection])
    assert.deepEqual(roles.REMOTE_POOL_ROLE, [connection])
    assert.deepEqual(roles.FEE_ROLE, [fee])
    assert.deepEqual(roles.DEST_OVERHEAD_ROLE, [fee])
    assert.deepEqual(roles.RATE_LIMIT_ROLE, [rate])
    assert.deepEqual(roles.SECURITY_ROLE, [security])
    assert.deepEqual(roles.UNPAUSER_ROLE, [pauser])
    // nobody collects fees after a migration (N1): the runbook grants it
    assert.deepEqual(roles.FEE_COLLECTOR_ROLE, [])
  })

  it('the runbook: grant FEE_COLLECTOR_ROLE, set the recipient, optional D1 revokes', () => {
    const owner = key()
    const policy = key()
    const ops = postMigrationFollowUps(owner, { policyAdmin: policy, connectionAdmin: null }, null)
    assert.deepEqual(
      ops.map((f) => [f.operation, inputOf(f, 'role') ?? null]),
      [
        ['grantPoolGroupRole', 'FEE_COLLECTOR_ROLE'],
        ['setPoolGroupFeeRecipient', null],
        ['revokePoolGroupRole', 'TOKEN_MANAGER_ROLE'],
        ['revokePoolGroupRole', 'PAUSER_ROLE'],
      ],
    )
    assert.equal(inputOf(ops[0], 'account'), owner)
    assert.deepEqual(ops[1]!.inputs, { authority: owner, feeRecipient: owner })
  })
})

describe('admin rules (OZ AccessControlDefaultAdminRules)', () => {
  const rules = (over: Partial<Record<string, BN | PublicKey>> = {}) => ({
    delay: new BN(10),
    pendingDelay: new BN(0),
    pendingDelayAt: new BN(0),
    transferAt: new BN(0),
    feeRecipient: PublicKey.default,
    ...over,
  })

  it('a schedule passes only strictly after its time', () => {
    assert.equal(schedulePassed(100n, 100n), false)
    assert.equal(schedulePassed(100n, 101n), true)
    assert.equal(schedulePassed(0n, 101n), false)
  })

  it('a pending delay applies once passed; unset fields read as null', () => {
    const pending = rules({ pendingDelay: new BN(3_600), pendingDelayAt: new BN(100) })
    assert.deepEqual(decodeAdminRules(pending, 100n), {
      delay: 10n,
      pendingDelay: { delay: 3_600n, appliesAt: 100n },
      transferSchedule: null,
      feeRecipient: null,
    })
    assert.equal(decodeAdminRules(pending, 101n).delay, 3_600n)
    assert.equal(decodeAdminRules(pending, 101n).pendingDelay, null)
    const recipient = Keypair.generate().publicKey
    const r = decodeAdminRules(rules({ transferAt: new BN(55), feeRecipient: recipient }), 1n)
    assert.equal(r.transferSchedule, 55n)
    assert.equal(r.feeRecipient, recipient.toBase58())
  })
})
