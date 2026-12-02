import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { AbiCoder, Interface, id, makeError } from 'ethers'

import { readHooksAllowlist } from './allowlist.ts'

const HOOKS = '0x' + 'cc'.repeat(20)
const STRANGER = '0x' + '5e'.repeat(20)
const iface = new Interface([
  'function getAllowListEnabled() view returns (bool)',
  'function getAllowList() view returns (address[])',
  'function checkAllowList(address)',
])

/** A hook whose `checkAllowList` answers as `probe` says. */
const hooks = (probe: string) =>
  ({
    provider: {
      call: async ({ data }: { data: string }) => {
        const fn = iface.getFunction(data.slice(0, 10))!.name
        if (fn === 'getAllowListEnabled') return iface.encodeFunctionResult(fn, [true])
        if (fn === 'getAllowList') return iface.encodeFunctionResult(fn, [[]])
        if (probe === 'pass') return '0x'
        throw makeError('execution reverted', 'CALL_EXCEPTION', { data: probe } as never)
      },
    },
  }) as never

describe('a hook allowlist read (C-4, review minor 6)', () => {
  it('SenderNotAllowed is the one denial', async () => {
    const denial =
      id('SenderNotAllowed(address)').slice(0, 10) +
      AbiCoder.defaultAbiCoder().encode(['address'], [STRANGER]).slice(2)
    const r = await readHooksAllowlist(hooks(denial), HOOKS, STRANGER)
    assert.deepEqual(r, { enabled: true, members: [], refusesStranger: true })
    assert.equal((await readHooksAllowlist(hooks('pass'), HOOKS, STRANGER)).refusesStranger, false)
  })

  it('any other revert gives no answer: it propagates, never a denial', async () => {
    await assert.rejects(
      readHooksAllowlist(hooks(id('Unauthorized()').slice(0, 10)), HOOKS, STRANGER),
      (e: unknown) => (e as { code?: string }).code === 'CALL_EXCEPTION',
    )
  })
})
