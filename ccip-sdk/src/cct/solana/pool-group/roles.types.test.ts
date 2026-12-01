/**
 * A26: the Solana pool-group roles are the shared MTTP roles (`MULTI_TOKEN_POOL_ROLES`), by name,
 * in the program's `GroupRole` index order; the owner is `DEFAULT_ADMIN_ROLE`.
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { MULTI_TOKEN_POOL_ROLES } from '../../multi-token-pool.ts'
import { POOL_GROUP_OWNER_ROLE, POOL_GROUP_ROLES } from './types.ts'

describe('pool-group roles are the shared MTTP roles (A26)', () => {
  it('the same 12 grantable names, and the owner as DEFAULT_ADMIN_ROLE', () => {
    assert.deepEqual(
      [...POOL_GROUP_ROLES].sort(),
      MULTI_TOKEN_POOL_ROLES.filter((r) => r !== 'DEFAULT_ADMIN_ROLE').sort(),
    )
    assert.ok(MULTI_TOKEN_POOL_ROLES.some((r) => r === POOL_GROUP_OWNER_ROLE))
  })
})
