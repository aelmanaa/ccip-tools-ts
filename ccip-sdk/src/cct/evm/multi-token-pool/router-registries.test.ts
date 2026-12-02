import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { rampsInUse } from './router-registries.ts'

describe('the ramps whose registry a stack must share (C-7)', () => {
  const r = (address: string, version: string | undefined) => ({ address, version })

  it('every OffRamp at the newest major: two equal-version OffRamps, and 2.0 beside 2.1, are all checked (M1)', () => {
    const byChain = new Map([
      [
        '1',
        [
          {
            router: 'R',
            onRamp: r('0xON', '2.0.0'),
            offRamps: [r('0xB', '2.0.0'), r('0xA', '2.0.0'), r('0xOLD', '1.6.0')],
          },
        ],
      ],
      ['2', [{ router: 'R', onRamp: null, offRamps: [r('0xC', '2.0.0'), r('0xD', '2.1.0')] }]],
      // before v2, the newest version only: a 1.2 OffRamp (no registry) beside a 1.5 one is retired
      ['3', [{ router: 'R', onRamp: null, offRamps: [r('0xE12', '1.2.0'), r('0xE15', '1.5.0')] }]],
    ])
    assert.deepEqual(
      rampsInUse(byChain).map((x) => x.address),
      ['0xA', '0xB', '0xC', '0xD', '0xE15', '0xON'],
    )
  })

  it('per chain the OnRamp and the newest major OffRamps, distinct; earlier majors are not checked', () => {
    const byChain = new Map([
      [
        '1',
        [
          {
            router: 'R',
            onRamp: r('0xON', '2.0.0'),
            offRamps: [r('0xOFF12', '1.2.0'), r('0xOFF20', '2.0.0'), r('0xOFF15', '1.5.0')],
          },
        ],
      ],
      ['2', [{ router: 'R', onRamp: r('0xON', '2.0.0'), offRamps: [r('0xOFF20', '2.0.0')] }]],
      ['3', [{ router: 'R', onRamp: null, offRamps: [r('0xOFF16', '1.6.0')] }]],
    ])
    assert.deepEqual(
      rampsInUse(byChain).map((x) => x.address),
      ['0xOFF16', '0xOFF20', '0xON'],
    )
  })
})

describe('a ramp version read (review M3)', () => {
  it('no typeAndVersion is no version; a transport error propagates, never "not v2"', async () => {
    const { makeError } = await import('ethers')
    const { rampVersionOf } = await import('./router-ramps.ts')
    const chain = (err: unknown) => ({ typeAndVersion: () => Promise.reject(err) }) as never
    assert.deepEqual(
      await rampVersionOf(
        chain(makeError('missing revert data', 'CALL_EXCEPTION', { data: '0x' } as never)),
        '0xR',
      ),
      { address: '0xR', version: undefined },
    )
    await assert.rejects(
      rampVersionOf(chain(makeError('rate limited', 'SERVER_ERROR')), '0xR'),
      /rate limited/,
    )
    const ok = { typeAndVersion: async () => ['EVM2EVMOnRamp', '2.0.0', ''] } as never
    assert.deepEqual(await rampVersionOf(ok, '0xR'), { address: '0xR', version: '2.0.0' })
  })
})
