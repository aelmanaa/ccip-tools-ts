import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { stackAudit } from './index.ts'

const POOL = '0x' + '11'.repeat(20)

describe('stackAudit (E12 re-check N2)', () => {
  it('a failed audit read is reported, never thrown: the run result survives', async () => {
    const r = await stackAudit({ pool: POOL }, async () => {
      throw new Error('429 Too Many Requests')
    })
    assert.equal(r.stackFindings, undefined)
    assert.match(r.stackAuditError ?? '', /could not be read: 429 Too Many Requests/)
  })

  it('reads the audit once a pool exists; nothing to audit before', async () => {
    assert.deepEqual(await stackAudit({}, async () => assert.fail('no read without a pool')), {
      stackFindings: [],
    })
    const findings = [
      { check: 'ZERO_ADMIN_DELAY' as const, severity: 'warning' as const, reason: 'r' },
    ]
    assert.deepEqual(await stackAudit({ pool: POOL }, async () => findings), {
      stackFindings: findings,
    })
  })
})
