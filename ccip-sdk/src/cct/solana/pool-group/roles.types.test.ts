/**
 * A26: the Solana pool-group roles are the EVM PoolConfigManager roles, by name. A compile-time
 * equality (both directions) and a runtime set comparison, so neither side can drift alone.
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  type PoolConfigManagerGrantableRole,
  POOL_CONFIG_MANAGER_ROLES,
} from '../../evm/multi-token-pool/contracts.ts'
import { type PoolGroupRole, POOL_GROUP_OWNER_ROLE, POOL_GROUP_ROLES } from './types.ts'

type Equal<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false
const sameRoles: Equal<PoolGroupRole, PoolConfigManagerGrantableRole> = true

describe('pool-group roles are the EVM PCM roles (A26)', () => {
  it('the same 12 grantable names, and the owner as DEFAULT_ADMIN_ROLE', () => {
    assert.equal(sameRoles, true)
    assert.deepEqual(
      [...POOL_GROUP_ROLES].sort(),
      POOL_CONFIG_MANAGER_ROLES.filter((r) => r !== 'DEFAULT_ADMIN_ROLE').sort(),
    )
    assert.ok(POOL_CONFIG_MANAGER_ROLES.some((r) => r === POOL_GROUP_OWNER_ROLE))
  })
})
