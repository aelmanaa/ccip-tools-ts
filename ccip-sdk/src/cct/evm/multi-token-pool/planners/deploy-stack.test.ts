import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { getAddress } from 'ethers'

import { CCTParamsInvalidError } from '../../../errors.ts'
import { parseStack } from './deploy-stack.ts'

const ROUTER = getAddress('0x' + '0b'.repeat(20))
const OWNER = getAddress('0x' + '5a'.repeat(20))
const refusedAt = (param: string) => (e: unknown) =>
  e instanceof CCTParamsInvalidError && e.context.param === param

describe('deployMultiTokenPoolStack: the input, refused before any RPC', () => {
  it('parses the providers, the grants and the defaults', () => {
    const p = parseStack('op', {
      router: ROUTER.toLowerCase(),
      providers: [
        'SameAddressRemoteTokenAddressProvider',
        { type: 'FactoryTokenWithUIDPoolDataProvider', tokenFactory: OWNER },
      ],
      roleGrants: [{ role: 'CONFIG_ROLE', account: OWNER.toLowerCase() }],
      newOwner: OWNER,
    })
    assert.equal(p.router, ROUTER)
    assert.equal(p.nonceWindow, 64)
    assert.deepEqual(p.roleGrants, [{ role: 'CONFIG_ROLE', account: OWNER }])
    assert.equal(p.providers.length, 2)
  })

  it('refuses DEFAULT_ADMIN_ROLE as a grant, an unknown provider, a bad window, a zero router', () => {
    assert.throws(
      () =>
        parseStack('op', {
          router: ROUTER,
          roleGrants: [{ role: 'DEFAULT_ADMIN_ROLE' as never, account: OWNER }],
        }),
      refusedAt('roleGrants[0].role'),
    )
    assert.throws(
      () => parseStack('op', { router: ROUTER, providers: [{ type: 'Other' } as never] }),
      refusedAt('providers[0]'),
    )
    assert.throws(
      () => parseStack('op', { router: ROUTER, nonceWindow: 0 }),
      refusedAt('nonceWindow'),
    )
    // m5: a zero or malformed anchor, a provider anchor of an unknown kind
    assert.throws(
      () => parseStack('op', { router: ROUTER, deployed: { pool: '0x' + '00'.repeat(20) } }),
      refusedAt('deployed.pool'),
    )
    assert.throws(
      () =>
        parseStack('op', {
          router: ROUTER,
          deployed: {
            providers: [{ type: 'FactoryTokenWithUIDPoolDataProvider', address: '0x12' }],
          },
        }),
      refusedAt('deployed.providers[0].address'),
    )
    assert.throws(
      () =>
        parseStack('op', {
          router: ROUTER,
          deployed: { providers: [{ type: 'Other', address: OWNER }] },
        }),
      refusedAt('deployed.providers[0].type'),
    )
    assert.throws(() => parseStack('op', { router: '0x' + '00'.repeat(20) }), refusedAt('router'))
  })
})
