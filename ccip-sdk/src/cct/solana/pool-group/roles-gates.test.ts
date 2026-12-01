/**
 * The 2g gates (roles.ts) against the program's role matrix (chainlink-ccip-solana 61671e4,
 * `contracts/tests/ccip_groups/tokenpool_roles_test.go`): one holder per role, the owner without a
 * role and a stranger, through the pure gates and through the ops' pre-flight.
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { Keypair, PublicKey, SYSVAR_CLOCK_PUBKEY } from '@solana/web3.js'

import '../../../index.ts'
import { CCTParamsInvalidError } from '../../errors.ts'
import {
  type Accounts,
  EVM_POOL,
  GCP,
  GROUP,
  PROGRAM,
  SEPOLIA,
  account,
  bn,
  chainWith,
  clockData,
  encodeType,
  groupChainData,
  poolGroupSectionsFixture,
} from './fixtures.test.helpers.ts'
import { POOL_GROUP_CHAIN_OPERATIONS } from './operations/chains.ts'
import { POOL_GROUP_PAUSE_OPERATIONS } from './operations/pauses.ts'
import { POOL_GROUP_POLICY_OPERATIONS } from './operations/policies.ts'
import { POOL_GROUP_SECURITY_OPERATIONS } from './operations/security.ts'
import { type RoleHolders, roleTable } from './roles.test.helpers.ts'
import {
  type GroupRoleFacts,
  type PoolGroupGate,
  type SectionRoles,
  FINALITY_WRITE,
  canSetPause,
  gateAnyOf,
  passesGate,
  policyClasses,
  policyRole,
  requireGate,
  roleBit,
  sectionWriteRoles,
} from './roles.ts'
import type { IdlPolicySection } from './sections.ts'
import { type PoolGroupRole, POOL_GROUP_POLICY_CLASSES, POOL_GROUP_ROLES } from './types.ts'

const OWNER = Keypair.generate().publicKey
const STRANGER = Keypair.generate().publicKey
const KEYS = new Map(POOL_GROUP_ROLES.map((r) => [r, Keypair.generate().publicKey]))
/** The one holder of `role`. */
const holder = (role: PoolGroupRole): PublicKey => KEYS.get(role)!
const holders: RoleHolders = Object.fromEntries(POOL_GROUP_ROLES.map((r) => [r, [holder(r)]]))
const GROUP_FACTS: GroupRoleFacts = { version: 2, owner: OWNER, roles: roleTable(holders) }
const V1_FACTS: GroupRoleFacts = { ...GROUP_FACTS, version: 1 }

/** The principals that pass `gate`: role names, `OWNER`, `STRANGER`. */
function passing(gate: PoolGroupGate, facts = GROUP_FACTS): string[] {
  const out: string[] = POOL_GROUP_ROLES.filter((r) => passesGate(facts, holder(r), gate))
  if (passesGate(facts, OWNER, gate)) out.push('OWNER')
  if (passesGate(facts, STRANGER, gate)) out.push('STRANGER')
  return out
}

const mask = (...roles: PoolGroupRole[]) => roles.reduce((m, r) => m | roleBit(r), 0)

describe('2g gates: the role matrix', () => {
  const cases: [string, PoolGroupGate, string[]][] = [
    [
      'remote pools (policy)',
      { kind: 'policy', needed: { all: mask('REMOTE_POOL_ROLE') } },
      ['CONFIG_ROLE', 'POLICY_ROLE', 'REMOTE_POOL_ROLE'],
    ],
    [
      'fee pricing (policy)',
      { kind: 'policy', needed: { all: mask('FEE_ROLE') } },
      ['CONFIG_ROLE', 'POLICY_ROLE', 'FEE_ROLE'],
    ],
    [
      'dest overhead (policy)',
      { kind: 'policy', needed: { all: mask('DEST_OVERHEAD_ROLE') } },
      ['CONFIG_ROLE', 'POLICY_ROLE', 'DEST_OVERHEAD_ROLE'],
    ],
    [
      'fee and overhead together',
      { kind: 'policy', needed: { all: mask('FEE_ROLE', 'DEST_OVERHEAD_ROLE') } },
      ['CONFIG_ROLE', 'POLICY_ROLE'],
    ],
    [
      'finality on a record (D7)',
      { kind: 'policy', needed: { all: FINALITY_WRITE } },
      ['CONFIG_ROLE'],
    ],
    [
      'finality inline (D7)',
      { kind: 'token', needed: { all: FINALITY_WRITE } },
      ['CONFIG_ROLE', 'TOKEN_MANAGER_ROLE'],
    ],
    [
      'connection no-op (any class role)',
      { kind: 'policy', needed: { any: mask('CONNECTION_ROLE', 'REMOTE_POOL_ROLE') } },
      ['CONFIG_ROLE', 'POLICY_ROLE', 'CONNECTION_ROLE', 'REMOTE_POOL_ROLE'],
    ],
    [
      'chain record lifecycle (all classes)',
      policyClasses(POOL_GROUP_POLICY_CLASSES),
      ['CONFIG_ROLE', 'POLICY_ROLE'],
    ],
    [
      'RATE_LIMIT-only policy',
      policyClasses(['rateLimit']),
      ['CONFIG_ROLE', 'POLICY_ROLE', 'RATE_LIMIT_ROLE'],
    ],
    [
      'CCV writes, allowlists (SECURITY)',
      policyRole('SECURITY_ROLE'),
      ['CONFIG_ROLE', 'POLICY_ROLE', 'SECURITY_ROLE'],
    ],
    [
      'bucket reset (RATE_LIMIT)',
      policyRole('RATE_LIMIT_ROLE'),
      ['CONFIG_ROLE', 'POLICY_ROLE', 'RATE_LIMIT_ROLE'],
    ],
    [
      'driven lanes (CONNECTION)',
      policyRole('CONNECTION_ROLE'),
      ['CONFIG_ROLE', 'POLICY_ROLE', 'CONNECTION_ROLE'],
    ],
    [
      'inline remote pools (token)',
      { kind: 'token', needed: { all: mask('REMOTE_POOL_ROLE') } },
      ['CONFIG_ROLE', 'REMOTE_POOL_ROLE', 'TOKEN_MANAGER_ROLE'],
    ],
    ['membership approval', { kind: 'members' }, ['CONFIG_ROLE', 'TOKEN_MANAGER_ROLE']],
    ['fee collection', { kind: 'role', role: 'FEE_COLLECTOR_ROLE' }, ['FEE_COLLECTOR_ROLE']],
    ['owner-only administration', { kind: 'owner' }, ['OWNER']],
    [
      'set a pause',
      { kind: 'pause', current: [false], requested: [true] },
      ['PAUSER_ROLE', 'OWNER'],
    ],
    [
      'clear a pause',
      { kind: 'pause', current: [true], requested: [false] },
      ['UNPAUSER_ROLE', 'OWNER'],
    ],
    [
      'set and clear at once',
      { kind: 'pause', current: [false, true], requested: [true, false] },
      ['OWNER'],
    ],
  ]
  for (const [name, gate, allowed] of cases)
    it(`${name}: exactly ${allowed.join(', ')}`, () => {
      assert.deepEqual(passing(gate), allowed)
    })

  it('the owner holds no configuration role until it grants itself one (C1)', () => {
    const selfGranted: GroupRoleFacts = {
      ...GROUP_FACTS,
      roles: roleTable({ ...holders, CONFIG_ROLE: [holder('CONFIG_ROLE'), OWNER] }),
    }
    const gate = policyClasses(POOL_GROUP_POLICY_CLASSES)
    assert.equal(passesGate(GROUP_FACTS, OWNER, gate), false)
    assert.equal(passesGate(selfGranted, OWNER, gate), true)
  })

  it('a version-1 group holds no role: only the owner pauses; owner-only contexts refuse', () => {
    assert.deepEqual(passing(policyRole('SECURITY_ROLE'), V1_FACTS), [])
    assert.deepEqual(passing({ kind: 'pause', current: [false], requested: [true] }, V1_FACTS), [
      'OWNER',
    ])
    assert.deepEqual(passing({ kind: 'owner' }, V1_FACTS), [])
    assert.throws(
      () => requireGate('op', V1_FACTS, OWNER, { kind: 'owner' }, 'grant_role'),
      (e: unknown) =>
        e instanceof CCTParamsInvalidError &&
        e.context.param === 'authority' &&
        /GroupNotMigrated/.test(e.message) &&
        /migratePoolGroup/.test(e.message),
    )
  })

  it('a refusal names the roles that pass and the ones held', () => {
    assert.throws(
      () =>
        requireGate(
          'op',
          GROUP_FACTS,
          holder('FEE_ROLE'),
          { kind: 'policy', needed: { all: mask('REMOTE_POOL_ROLE') } },
          'set_group_default',
        ),
      (e: unknown) =>
        e instanceof CCTParamsInvalidError &&
        /CONFIG_ROLE or POLICY_ROLE or REMOTE_POOL_ROLE/.test(e.message) &&
        /holds FEE_ROLE/.test(e.message),
    )
    assert.deepEqual(
      gateAnyOf({ kind: 'policy', needed: { all: mask('FEE_ROLE', 'DEST_OVERHEAD_ROLE') } }),
      ['CONFIG_ROLE', 'POLICY_ROLE', 'FEE_ROLE+DEST_OVERHEAD_ROLE'],
    )
    assert.deepEqual(gateAnyOf({ kind: 'policy', needed: { all: FINALITY_WRITE } }), [
      'CONFIG_ROLE',
    ])
  })

  it('canSetPause: unchanged flags need nothing', () => {
    assert.equal(canSetPause(GROUP_FACTS, STRANGER, [true, false], [true, false]), true)
  })
})

describe('2g gates: field diffs (section_write_roles)', () => {
  const current = poolGroupSectionsFixture()
  const connection = (patch: Partial<typeof current.connection>): IdlPolicySection => ({
    connection: { 0: { ...current.connection, ...patch } },
  })
  const fee = (patch: Partial<typeof current.fee.tokenTransferFeeConfig>): IdlPolicySection => ({
    fee: { 0: { tokenTransferFeeConfig: { ...current.fee.tokenTransferFeeConfig, ...patch } } },
  })
  const cases: [string, IdlPolicySection, boolean, SectionRoles][] = [
    [
      'remote pools',
      connection({
        remotePools: [
          {
            address: { address: Buffer.from(EVM_POOL.slice(2), 'hex') },
            allowLegacyPoolData: false,
          },
        ],
      }),
      false,
      { all: mask('REMOTE_POOL_ROLE') },
    ],
    [
      'pool-data format',
      connection({ poolDataFormat: { long: {} } }),
      false,
      { all: mask('REMOTE_POOL_ROLE') },
    ],
    [
      'allowed finality',
      connection({ allowedFinalityConfig: { flags: 1, blockDepth: 0 } }),
      false,
      { all: FINALITY_WRITE },
    ],
    [
      'nothing (connection)',
      connection({}),
      false,
      { any: mask('CONNECTION_ROLE', 'REMOTE_POOL_ROLE') },
    ],
    [
      'detaching (connection)',
      connection({}),
      true,
      { all: mask('CONNECTION_ROLE', 'REMOTE_POOL_ROLE') },
    ],
    [
      'detaching with a finality change',
      connection({ allowedFinalityConfig: { flags: 1, blockDepth: 0 } }),
      true,
      { all: mask('CONNECTION_ROLE', 'REMOTE_POOL_ROLE') | FINALITY_WRITE },
    ],
    ['dest gas', fee({ destGasOverhead: 300_000 }), false, { all: mask('DEST_OVERHEAD_ROLE') }],
    ['bps fee', fee({ finalityBpsFee: 9 }), false, { all: mask('FEE_ROLE') }],
    ['is_enabled', fee({ isEnabled: false }), false, { all: mask('FEE_ROLE') }],
    [
      'fee and overhead',
      fee({ finalityBpsFee: 9, destBytesOverhead: 99 }),
      false,
      { all: mask('FEE_ROLE', 'DEST_OVERHEAD_ROLE') },
    ],
    ['nothing (fee)', fee({}), false, { any: mask('FEE_ROLE', 'DEST_OVERHEAD_ROLE') }],
    [
      'rate limits',
      {
        rateLimit: {
          0: { ...current.rateLimit, inbound: { enabled: true, capacity: bn(5), rate: bn(1) } },
        },
      },
      false,
      { all: mask('RATE_LIMIT_ROLE') },
    ],
  ]
  for (const [name, section, follows, needed] of cases)
    it(name, () => assert.deepEqual(sectionWriteRoles(current, section, follows), needed))
})

// ─── the ops' pre-flight ──────────────────────────────────────────────────────────────────────

const SYSVAR_OWNER = new PublicKey('Sysvar1111111111111111111111111111111111111')

/** A mocked chain with a migrated group (one holder per role), its Sepolia record and the clock. */
function groupChain(patch: (v: Record<string, unknown>) => void = () => {}) {
  const accounts: Accounts = new Map([
    [
      GROUP.toBase58(),
      {
        data: account(
          'Group',
          encodeType('Group', (v) => {
            Object.assign(v, {
              version: 2,
              owner: OWNER,
              maxBpsFee: 1000,
              chainSelectors: [bn(SEPOLIA)],
              roles: roleTable(holders),
            })
            patch(v)
          }),
        ),
        owner: PROGRAM,
      },
    ],
    [GCP.toBase58(), { data: groupChainData(), owner: PROGRAM }],
    [SYSVAR_CLOCK_PUBKEY.toBase58(), { data: clockData(), owner: SYSVAR_OWNER }],
  ])
  return chainWith(accounts)
}

const ref = { poolProgramAddress: PROGRAM.toBase58(), poolGroupAddress: GROUP.toBase58() }
const asAuthority = (key: PublicKey) => ({ ...ref, payer: key.toBase58() })

/** Runs `run` for every principal; returns who got past the pre-flight (no `authority` refusal). */
async function preflight(run: (key: PublicKey) => Promise<unknown>): Promise<string[]> {
  const principals: [string, PublicKey][] = [
    ...POOL_GROUP_ROLES.map((r): [string, PublicKey] => [r, holder(r)]),
    ['OWNER', OWNER],
    ['STRANGER', STRANGER],
  ]
  const out: string[] = []
  for (const [name, key] of principals) {
    try {
      await run(key)
      out.push(name)
    } catch (e) {
      if (process.env.DEBUG_PREFLIGHT) console.log(name, e instanceof Error ? e.message : e)
      if (!(e instanceof CCTParamsInvalidError && e.context.param === 'authority')) out.push(name)
    }
  }
  return out
}

describe('2g gates: op pre-flight', () => {
  const ops = POOL_GROUP_CHAIN_OPERATIONS

  it('addPoolGroupChain: CONFIG or POLICY (a record carries every class)', async () => {
    const chain = groupChain()
    assert.deepEqual(
      await preflight((k) =>
        ops.addPoolGroupChain.generate(chain, {
          ...asAuthority(k),
          remoteChainSelector: 5009297550715157269n,
        }),
      ),
      ['CONFIG_ROLE', 'POLICY_ROLE'],
    )
  })

  it('setPoolGroupChainPolicy: remote pools are REMOTE_POOL; FEE and CONNECTION are refused', async () => {
    const chain = groupChain()
    assert.deepEqual(
      await preflight((k) =>
        ops.setPoolGroupChainPolicy.generate(chain, {
          ...asAuthority(k),
          remoteChainSelector: SEPOLIA,
          section: {
            policyClass: 'connection',
            connection: { remotePools: [{ address: EVM_POOL, allowLegacyPoolData: false }] },
          },
        }),
      ),
      ['CONFIG_ROLE', 'POLICY_ROLE', 'REMOTE_POOL_ROLE'],
    )
  })

  it('setPoolGroupChainPolicy: a finality change is CONFIG only (POLICY and CONNECTION refused)', async () => {
    const chain = groupChain()
    assert.deepEqual(
      await preflight((k) =>
        ops.setPoolGroupChainPolicy.generate(chain, {
          ...asAuthority(k),
          remoteChainSelector: SEPOLIA,
          section: {
            policyClass: 'connection',
            connection: { allowedFinality: { finalityDepth: 5 } },
          },
        }),
      ),
      ['CONFIG_ROLE'],
    )
  })

  it('setPoolGroupDefault: dest gas is DEST_OVERHEAD; FEE is refused', async () => {
    const chain = groupChain()
    assert.deepEqual(
      await preflight((k) =>
        ops.setPoolGroupDefault.generate(chain, {
          ...asAuthority(k),
          section: {
            policyClass: 'fee',
            tokenTransferFeeConfig: { destGasOverhead: 400_000, destBytesOverhead: 64 },
          },
        }),
      ),
      ['CONFIG_ROLE', 'POLICY_ROLE', 'DEST_OVERHEAD_ROLE'],
    )
  })

  it('createPoolGroupPolicy: a RATE_LIMIT-only policy by RATE_LIMIT; a FEE+RATE_LIMIT one by CONFIG or POLICY only', async () => {
    const chain = groupChain()
    const op = POOL_GROUP_POLICY_OPERATIONS.createPoolGroupPolicy
    assert.deepEqual(
      await preflight((k) => op.generate(chain, { ...asAuthority(k), classes: ['rateLimit'] })),
      ['CONFIG_ROLE', 'POLICY_ROLE', 'RATE_LIMIT_ROLE'],
    )
    assert.deepEqual(
      await preflight((k) =>
        op.generate(chain, { ...asAuthority(k), classes: ['rateLimit', 'fee'] }),
      ),
      ['CONFIG_ROLE', 'POLICY_ROLE'],
    )
  })

  it('setPoolGroupPause: the owner or PAUSER sets; UNPAUSER cannot', async () => {
    const chain = groupChain()
    const pause = POOL_GROUP_PAUSE_OPERATIONS.setPoolGroupPause
    assert.deepEqual(
      await preflight((k) => pause.generate(chain, { ...asAuthority(k), paused: true })),
      ['PAUSER_ROLE', 'OWNER'],
    )
  })

  it('setPoolGroupPause: the owner or UNPAUSER clears; PAUSER cannot', async () => {
    const chain = groupChain((v) => Object.assign(v, { paused: true }))
    const pause = POOL_GROUP_PAUSE_OPERATIONS.setPoolGroupPause
    assert.deepEqual(
      await preflight((k) => pause.generate(chain, { ...asAuthority(k), paused: false })),
      ['UNPAUSER_ROLE', 'OWNER'],
    )
  })

  it('setPoolGroupAllowDroppingDefaultCCVs: CONFIG, POLICY or SECURITY; the owner is refused (D4)', async () => {
    const chain = groupChain()
    const op = POOL_GROUP_SECURITY_OPERATIONS.setPoolGroupAllowDroppingDefaultCCVs
    assert.deepEqual(
      await preflight((k) => op.generate(chain, { ...asAuthority(k), allow: true })),
      ['CONFIG_ROLE', 'POLICY_ROLE', 'SECURITY_ROLE'],
    )
  })
})
