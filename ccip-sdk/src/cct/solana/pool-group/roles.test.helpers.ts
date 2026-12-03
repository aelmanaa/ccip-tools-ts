/**
 * Test helpers for the 2g role table: a version-2 `Group` account for unit-test mocks, and a fork
 * helper that rewrites a group's owner and role table on Surfpool (`surfnet_setAccount`), so a fork
 * test can hand a Devnet group's roles to its test keys.
 */

import { Buffer } from 'buffer'

import { type Connection, PublicKey } from '@solana/web3.js'

import { surfnetRequest } from '../../../solana/__tests__/surfpool.ts'
import { CCTParamsInvalidError } from '../../errors.ts'
import { poolGroupsCoder } from './accounts.ts'
import { MAX_ROLE_HOLDERS } from './roles.ts'
import { type PoolGroupRole, POOL_GROUP_ROLES } from './types.ts'

/** Role holders to write, by role (omitted roles: no holder). */
export type RoleHolders = Partial<Record<PoolGroupRole, readonly PublicKey[]>>

const DISCRIMINATOR_LEN = 8

/** The IDL `GroupRoleTable` value of `holders`. */
export function roleTable(holders: RoleHolders) {
  return {
    sets: POOL_GROUP_ROLES.map((role) => {
      const keys = holders[role] ?? []
      if (keys.length > MAX_ROLE_HOLDERS)
        throw new CCTParamsInvalidError('roleTable', role, `at most ${MAX_ROLE_HOLDERS} holders`)
      return {
        count: keys.length,
        holders: Array.from({ length: MAX_ROLE_HOLDERS }, (_, i) => keys[i] ?? PublicKey.default),
      }
    }),
  }
}

/**
 * Rewrites a `Group` account's body: decodes it as `Group`, applies `patch`, re-encodes it at the
 * same length (trailing capacity kept).
 */
export function patchGroupData(data: Buffer, patch: (v: Record<string, unknown>) => void): Buffer {
  const value = poolGroupsCoder.types.decode<Record<string, unknown>>(
    'Group',
    data.subarray(DISCRIMINATOR_LEN),
  )
  patch(value)
  const body = poolGroupsCoder.types.encode('Group', value)
  const out = Buffer.alloc(Math.max(data.length, DISCRIMINATOR_LEN + body.length))
  data.copy(out)
  body.copy(out, DISCRIMINATOR_LEN)
  return out
}

/**
 * A version-2 `Group` body for mocks: `patch` sets the rest, then the roles are written.
 */
export function groupWithRoles(
  base: Buffer,
  roles: RoleHolders,
  opts: { version?: number; owner?: PublicKey } = {},
): Buffer {
  return patchGroupData(base, (v) => {
    v.version = opts.version ?? 2
    if (opts.owner) v.owner = opts.owner
    v.roles = roleTable(roles)
  })
}

/**
 * On a Surfpool fork: sets the group's role table to `roles` (and its owner, when given) in place,
 * keeping its version. The group must be at version 3 (decoded with the 2h layout): run the
 * shared 2h `before` (`forkTo2h`) first.
 */
export async function setGroupRolesOnFork(
  connection: Connection,
  group: PublicKey,
  roles: RoleHolders,
  owner?: PublicKey,
): Promise<void> {
  const info = await connection.getAccountInfo(group)
  if (!info)
    throw new CCTParamsInvalidError(
      'setGroupRolesOnFork',
      'group',
      `no group at ${group.toBase58()}`,
    )
  // the group keeps its version (3 once the fork is upgraded to 2h and the group migrated)
  const data = groupWithRoles(Buffer.from(info.data), roles, {
    version: info.data[8] ?? 2,
    ...(owner && { owner }),
  })
  await surfnetRequest(connection, 'surfnet_setAccount', [
    group.toBase58(),
    {
      data: data.toString('hex'),
      lamports: info.lamports,
      owner: info.owner.toBase58(),
      executable: false,
    },
  ])
}

/** Every role held by `key` (a test key that signs everything). */
export const allRoles = (key: PublicKey): RoleHolders =>
  Object.fromEntries(POOL_GROUP_ROLES.map((r) => [r, [key]]))
