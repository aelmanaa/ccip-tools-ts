import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { getAddress } from 'ethers'

import { CCTParamsInvalidError } from '../../../errors.ts'
import { parseReplacement } from './replace-pcm.ts'
import type { ReplacePoolConfigManagerParams } from './types.ts'

const POOL = getAddress('0x' + '91'.repeat(20))
const NEW = getAddress('0x' + '4c'.repeat(20))
const OLD = getAddress('0x' + '4b'.repeat(20))
const SAFE = getAddress('0x' + 'a5'.repeat(20))

const refusedAt = (param: string) => (e: unknown) =>
  e instanceof CCTParamsInvalidError && e.context.param === param

const params = (
  over: Partial<ReplacePoolConfigManagerParams> = {},
): ReplacePoolConfigManagerParams => ({
  poolAddress: POOL,
  newPoolConfigManager: NEW.toLowerCase(),
  roles: { grants: [{ role: 'CONFIG_ROLE', account: SAFE.toLowerCase() }] },
  ...over,
})

describe('replacePoolConfigManager: the input, refused before any RPC', () => {
  it('parses explicit grants, checksummed', () => {
    const p = parseReplacement('op', params({ previousPoolConfigManager: OLD }))
    assert.equal(p.next, NEW)
    assert.equal(p.previous, OLD)
    assert.deepEqual(p.roles, { grants: [{ role: 'CONFIG_ROLE', account: SAFE }] })
  })

  it('parses a reviewed copy: the exclude list is required', () => {
    const p = parseReplacement(
      'op',
      params({
        roles: { copyFrom: 'old-pool-config-manager', excludeAccounts: [SAFE], fromBlock: 7 },
      }),
    )
    assert.ok('copyFrom' in p.roles && p.roles.excludeAccounts.has(SAFE) && p.roles.fromBlock === 7)
    assert.throws(
      () =>
        parseReplacement('op', params({ roles: { copyFrom: 'old-pool-config-manager' } as never })),
      refusedAt('roles.excludeAccounts'),
    )
  })

  it('refuses the admin role, a duplicate grant, a bad role, bad addresses and a Solana block', () => {
    const grant = (role: string, account = SAFE) =>
      params({ roles: { grants: [{ role, account } as never] } })
    assert.throws(
      () => parseReplacement('op', grant('DEFAULT_ADMIN_ROLE')),
      refusedAt('roles.grants[0].role'),
    )
    assert.throws(
      () => parseReplacement('op', grant('NOT_A_ROLE')),
      refusedAt('roles.grants[0].role'),
    )
    assert.throws(
      () => parseReplacement('op', grant('FEE_ROLE', '0x' + '00'.repeat(20))),
      refusedAt('roles.grants[0].account'),
    )
    assert.throws(
      () =>
        parseReplacement(
          'op',
          params({
            roles: {
              grants: [
                { role: 'FEE_ROLE', account: SAFE },
                { role: 'FEE_ROLE', account: SAFE.toLowerCase() },
              ],
            },
          }),
        ),
      refusedAt('roles.grants[1]'),
    )
    assert.throws(() => parseReplacement('op', params({ roles: {} as never })), refusedAt('roles'))
    assert.throws(
      () => parseReplacement('op', params({ newPoolConfigManager: '0x' + '00'.repeat(20) })),
      refusedAt('newPoolConfigManager'),
    )
    assert.throws(
      () => parseReplacement('op', params({ solana: {} as never })),
      refusedAt('solana'),
    )
  })
})
