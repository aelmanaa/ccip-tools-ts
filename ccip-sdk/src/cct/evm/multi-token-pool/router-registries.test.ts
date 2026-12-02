import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { compareVersions, rampsInUse } from './router-registries.ts'

describe('the ramps whose registry a stack must share (C-7)', () => {
  const r = (address: string, version: string | undefined) => ({ address, version })

  it('compareVersions orders numerically; a missing version first', () => {
    assert.ok(compareVersions('2.0.0', '1.6.2') > 0)
    assert.ok(compareVersions('1.10.0', '1.6.0') > 0)
    assert.equal(compareVersions('2.0.0-dev', '2.0.0'), 0)
    assert.ok(compareVersions(undefined, '1.2.0') < 0)
  })

  it('per chain the OnRamp and the newest OffRamp, distinct; the retired OffRamps are not checked', () => {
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
