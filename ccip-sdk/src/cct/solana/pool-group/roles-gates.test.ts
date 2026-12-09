/**
 * The 2g gates (roles.ts) against the program's role matrix (chainlink-ccip-solana 61671e4,
 * `contracts/tests/ccip_groups/tokenpool_roles_test.go`): one holder per role, the owner without a
 * role and a stranger, through the pure gates and through the ops' pre-flight.
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { Keypair, PublicKey, SYSVAR_CLOCK_PUBKEY } from '@solana/web3.js'

import '../../../index.ts'
import { CCTOperationUnsupportedError, CCTParamsInvalidError } from '../../errors.ts'
import { memberData } from './__tests__/b1-fixtures.ts'
import { poolGroupPdas } from './accounts.ts'
import {
  type Accounts,
  EVM_POOL,
  GCP,
  GROUP,
  MINT,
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
import { POOL_GROUP_DRIVEN_LANE_OPERATIONS } from './operations/driven-lanes.ts'
import { POOL_GROUP_HOOK_OPERATIONS } from './operations/hook-writes.ts'
import { POOL_GROUP_LIFECYCLE_OPERATIONS } from './operations/lifecycle.ts'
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
  holdsPauseRole,
  isGroupOwner,
  passesGate,
  policyClasses,
  policyRole,
  requireGate,
  roleBit,
  rolesOf,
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

describe('2h gates: field diffs (section_write_roles, one role per type)', () => {
  const current = poolGroupSectionsFixture()
  const fee = current.fee.tokenTransferFeeConfig
  const feeType = (patch: Partial<typeof fee>): IdlPolicySection => {
    const f = { ...fee, ...patch }
    return {
      feeType: {
        0: {
          finalityFee: f.finalityFee,
          fastFinalityFee: f.fastFinalityFee,
          finalityBpsFee: f.finalityBpsFee,
          fastFinalityBpsFee: f.fastFinalityBpsFee,
          isEnabled: f.isEnabled,
        },
      },
    }
  }
  const remotePool = (pools: Buffer[], long: boolean): IdlPolicySection => ({
    remotePool: {
      0: {
        remotePools: pools.map((address) => ({ address })),
        poolDataFormat: long ? { long: {} } : { legacy32: {} },
      },
    },
  })
  const finality = (f: { flags: number; blockDepth: number }): IdlPolicySection => ({
    connectionType: { 0: { allowedFinalityConfig: f } },
  })
  const cases: [string, IdlPolicySection, boolean, SectionRoles][] = [
    [
      'remote pools',
      remotePool([Buffer.from(EVM_POOL.slice(2), 'hex')], false),
      false,
      { all: mask('REMOTE_POOL_ROLE') },
    ],
    ['pool-data format', remotePool([], true), false, { all: mask('REMOTE_POOL_ROLE') }],
    ['nothing (remote pool)', remotePool([], false), false, { any: mask('REMOTE_POOL_ROLE') }],
    [
      'allowed finality',
      finality({ flags: 1, blockDepth: 0 }),
      false,
      { all: mask('CONNECTION_ROLE') | FINALITY_WRITE },
    ],
    [
      'nothing (connection)',
      finality(current.connection.allowedFinalityConfig),
      false,
      { any: mask('CONNECTION_ROLE') },
    ],
    [
      'detaching (connection)',
      finality(current.connection.allowedFinalityConfig),
      true,
      { all: mask('CONNECTION_ROLE') },
    ],
    [
      'detaching with a finality change',
      finality({ flags: 1, blockDepth: 0 }),
      true,
      { all: mask('CONNECTION_ROLE') | FINALITY_WRITE },
    ],
    [
      'dest gas',
      {
        destOverhead: { 0: { destGasOverhead: 300_000, destBytesOverhead: fee.destBytesOverhead } },
      },
      false,
      { all: mask('DEST_OVERHEAD_ROLE') },
    ],
    ['bps fee', feeType({ finalityBpsFee: 9 }), false, { all: mask('FEE_ROLE') }],
    ['is_enabled', feeType({ isEnabled: false }), false, { all: mask('FEE_ROLE') }],
    ['nothing (fee)', feeType({}), false, { any: mask('FEE_ROLE') }],
    ['detaching (fee)', feeType({}), true, { all: mask('FEE_ROLE') }],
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
  // review S7 M5 (M37): a SECURITY change needs SECURITY_ROLE
  cases.push(
    [
      'security',
      {
        security: {
          0: {
            ...current.security,
            allowDroppingDefaultCcvs: !current.security.allowDroppingDefaultCcvs,
          },
        },
      },
      false,
      { all: mask('SECURITY_ROLE') },
    ],
    [
      'nothing (security)',
      { security: { 0: current.security } },
      false,
      { any: mask('SECURITY_ROLE') },
    ],
  )
  for (const [name, section, follows, needed] of cases)
    it(name, () => assert.deepEqual(sectionWriteRoles(current, section, follows), needed))
  it('the retired class sections are refused (PolicySectionRetired)', () =>
    assert.throws(
      () => sectionWriteRoles(current, { fee: { 0: current.fee } }, false),
      /PolicySectionRetired/,
    ))
})

// ─── the ops' pre-flight ──────────────────────────────────────────────────────────────────────

const SYSVAR_OWNER = new PublicKey('Sysvar1111111111111111111111111111111111111')

/** A mocked chain with a migrated group (one holder per role), its Sepolia record and the clock. */
function groupChain(
  patch: (v: Record<string, unknown>) => void = () => {},
  record: Parameters<typeof groupChainData>[0] = {},
  features: 'all' | '2g' = 'all',
  opts: Pick<NonNullable<Parameters<typeof chainWith>[1]>, 'getProgramAccounts' | 'simulate'> = {},
) {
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
    [GCP.toBase58(), { data: groupChainData(record), owner: PROGRAM }],
    [SYSVAR_CLOCK_PUBKEY.toBase58(), { data: clockData(), owner: SYSVAR_OWNER }],
  ])
  return chainWith(accounts, { features, ...opts })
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

  it('gate 40 round 2: a table holding only the group (no chain yet) is the record table the new record extends', async () => {
    const table = Keypair.generate().publicKey
    const chain = groupChain((v) => Object.assign(v, { chainSelectors: [] }), {}, 'all', {
      simulate: async () => ({
        context: { slot: 1 },
        value: { err: null, logs: [], unitsConsumed: 20_000, accounts: [] },
      }),
    })
    Object.assign(chain.connection, {
      getSlot: async () => 100,
      getLatestBlockhash: async () => ({
        blockhash: PublicKey.default.toBase58(),
        lastValidBlockHeight: 1,
      }),
      getRecentPrioritizationFees: async () => [],
      getAddressLookupTable: async (k: PublicKey) => ({
        value: k.equals(table)
          ? {
              key: table,
              state: {
                addresses: [GROUP],
                deactivationSlot: BigInt(2) ** BigInt(64) - BigInt(1),
                lastExtendedSlot: 0,
                lastExtendedSlotStartIndex: 0,
              },
              isActive: () => true,
            }
          : null,
      }),
    })
    const r = await ops.addPoolGroupChain.generate(chain, {
      ...asAuthority(holder('CONFIG_ROLE')),
      remoteChainSelector: 5009297550715157269n,
      budget: { lookupTableAddresses: [table.toBase58()] },
    })
    const ext = r.followUps?.find((f) => f.operation === 'extendLookupTable')
    assert.ok(ext, JSON.stringify(r.followUps?.map((f) => f.operation)))
    assert.equal((ext.inputs as { lookupTable: string }).lookupTable, table.toBase58())
  })

  it('setPoolGroupChainPolicy: remote pools are REMOTE_POOL; FEE and CONNECTION are refused', async () => {
    // a long record needs a fee that covers long data (review S8b M3)
    const chain = groupChain(undefined, { longFee: true })
    assert.deepEqual(
      await preflight((k) =>
        ops.setPoolGroupChainPolicy.generate(chain, {
          ...asAuthority(k),
          remoteChainSelector: SEPOLIA,
          section: { recordType: 'remotePool', remotePools: [EVM_POOL], poolDataFormat: 'long' },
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
          section: { recordType: 'connection', allowedFinality: { finalityDepth: 5 } },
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
          section: { recordType: 'destOverhead', destGasOverhead: 400_000, destBytesOverhead: 64 },
        }),
      ),
      ['CONFIG_ROLE', 'POLICY_ROLE', 'DEST_OVERHEAD_ROLE'],
    )
  })

  it('createPoolGroupPolicy: a RATE_LIMIT-only policy by RATE_LIMIT; a FEE+RATE_LIMIT one by CONFIG or POLICY only', async () => {
    const chain = groupChain()
    const op = POOL_GROUP_POLICY_OPERATIONS.createPoolGroupPolicy
    assert.deepEqual(
      await preflight((k) =>
        op.generate(chain, { ...asAuthority(k), recordTypes: ['rateLimit'], rateLimitDecimals: 9 }),
      ),
      ['CONFIG_ROLE', 'POLICY_ROLE', 'RATE_LIMIT_ROLE'],
    )
    assert.deepEqual(
      await preflight((k) =>
        op.generate(chain, {
          ...asAuthority(k),
          recordTypes: ['rateLimit', 'fee'],
          rateLimitDecimals: 9,
        }),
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

describe('review S7 M1: every anyOf entry passes its gate', () => {
  const F = FINALITY_WRITE
  const neededs: SectionRoles[] = [
    { all: mask('REMOTE_POOL_ROLE') },
    { all: mask('FEE_ROLE', 'DEST_OVERHEAD_ROLE') },
    { all: F },
    { all: F | mask('REMOTE_POOL_ROLE') },
    { all: F | mask('CONNECTION_ROLE', 'REMOTE_POOL_ROLE') },
    { any: mask('CONNECTION_ROLE', 'REMOTE_POOL_ROLE') },
    { any: 0 },
  ]
  const pause = (current: boolean[], requested: boolean[]): PoolGroupGate => ({
    kind: 'pause',
    current,
    requested,
  })
  const gates: PoolGroupGate[] = [
    ...neededs.flatMap((needed): PoolGroupGate[] => [
      { kind: 'policy', needed },
      { kind: 'token', needed },
    ]),
    { kind: 'members' },
    ...POOL_GROUP_ROLES.map((role): PoolGroupGate => ({ kind: 'role', role })),
    { kind: 'owner' },
    pause([false], [true]),
    pause([true], [false]),
    pause([false, true], [true, false]),
    pause([false], [false]),
    { kind: 'either', gates: [policyRole('SECURITY_ROLE'), { kind: 'owner' }] },
    {
      kind: 'both',
      gates: [
        { kind: 'token', needed: { all: mask('CONNECTION_ROLE') } },
        pause([false, false], [true, true]),
      ],
    },
    { kind: 'both', gates: [policyRole('CONNECTION_ROLE'), pause([false], [true])] },
  ]
  for (const gate of gates)
    it(JSON.stringify(gate), () => {
      const entries = gateAnyOf(gate)
      assert.ok(entries.length > 0)
      for (const entry of entries) {
        const parts = entry.split('+')
        const key = Keypair.generate().publicKey
        const roles = parts.filter((r): r is PoolGroupRole => r !== 'DEFAULT_ADMIN_ROLE')
        const facts: GroupRoleFacts = {
          version: 2,
          owner: parts.includes('DEFAULT_ADMIN_ROLE') ? key : OWNER,
          roles: roleTable(Object.fromEntries(roles.map((r) => [r, [key]]))),
        }
        assert.ok(passesGate(facts, key, gate), `${entry} does not pass`)
      }
    })

  it('a finality write lists only the broad roles (CONFIG; CONFIG or TOKEN_MANAGER inline)', () => {
    assert.deepEqual(gateAnyOf({ kind: 'policy', needed: { all: F | mask('REMOTE_POOL_ROLE') } }), [
      'CONFIG_ROLE',
    ])
    assert.deepEqual(gateAnyOf({ kind: 'token', needed: { all: F | mask('CONNECTION_ROLE') } }), [
      'CONFIG_ROLE',
      'TOKEN_MANAGER_ROLE',
    ])
  })
})

describe('review S7 M5: roles.ts survivors', () => {
  it('M11: UNPAUSER holds a pause role', () => {
    assert.ok(holdsPauseRole(GROUP_FACTS, holder('UNPAUSER_ROLE')))
    assert.ok(!holdsPauseRole(GROUP_FACTS, holder('CONFIG_ROLE')))
  })
  it('M24: a renounced group (owner = default key) has no owner', () => {
    const renounced = { ...GROUP_FACTS, owner: PublicKey.default }
    assert.ok(!isGroupOwner(renounced, PublicKey.default))
    assert.ok(!passesGate(renounced, PublicKey.default, { kind: 'owner' }))
  })
  it('M25: a stale holder past count holds nothing', () => {
    const table = roleTable({ CONFIG_ROLE: [STRANGER] })
    table.sets[0]!.count = 0
    const facts: GroupRoleFacts = { version: 2, owner: OWNER, roles: table }
    assert.equal(rolesOf(facts, STRANGER), 0)
  })
  it('M33: both needs every gate from one signer', () => {
    const gate: PoolGroupGate = {
      kind: 'both',
      gates: [
        policyRole('CONNECTION_ROLE'),
        { kind: 'pause', current: [false], requested: [true] },
      ],
    }
    assert.ok(!passesGate(GROUP_FACTS, holder('CONNECTION_ROLE'), gate))
    assert.ok(!passesGate(GROUP_FACTS, holder('PAUSER_ROLE'), gate))
    const both: GroupRoleFacts = {
      version: 2,
      owner: OWNER,
      roles: roleTable({ CONNECTION_ROLE: [STRANGER], PAUSER_ROLE: [STRANGER] }),
    }
    assert.ok(passesGate(both, STRANGER, gate))
  })
})

describe('review S7 M5: op-level gate wiring', () => {
  it('O2: the owner may change a blocklist, never an allowlist (D8)', async () => {
    const op = POOL_GROUP_HOOK_OPERATIONS.setPoolGroupHookConfig
    const chain = groupChain()
    assert.deepEqual(
      await preflight((k) =>
        op.generate(chain, {
          ...asAuthority(k),
          allowlist: Keypair.generate().publicKey.toBase58(),
        }),
      ),
      ['CONFIG_ROLE', 'POLICY_ROLE', 'SECURITY_ROLE'],
    )
    assert.deepEqual(
      await preflight((k) =>
        op.generate(chain, {
          ...asAuthority(k),
          blocklist: Keypair.generate().publicKey.toBase58(),
        }),
      ),
      ['CONFIG_ROLE', 'POLICY_ROLE', 'SECURITY_ROLE', 'OWNER'],
    )
  })

  it('O1: on an enabled chain the driven-lane pause flag is the pause roles only (not CONNECTION)', async () => {
    const op = POOL_GROUP_DRIVEN_LANE_OPERATIONS.setPoolGroupChainLanes
    const chain = groupChain(() => {}, { laneMode: 'allMembers' })
    assert.deepEqual(
      await preflight((k) =>
        op.generate(chain, {
          ...asAuthority(k),
          remoteChainSelector: SEPOLIA,
          drivenLanesPaused: true,
        }),
      ),
      ['PAUSER_ROLE', 'OWNER'],
    )
  })

  it('gate 40 finding 2: a pause-only lift acknowledges only members without a lane (the lanes that exist are judged live)', async () => {
    const op = POOL_GROUP_DRIVEN_LANE_OPERATIONS.setPoolGroupChainLanes
    const member = (paid: bigint[]) => ({
      pubkey: poolGroupPdas.groupMember(PROGRAM, MINT),
      account: {
        data: memberData({ chains: [SEPOLIA], paid }),
        owner: PROGRAM,
        lamports: 1,
        executable: false,
      },
    })
    const lift = (paid: bigint[]) =>
      op
        .generate(
          groupChain(() => {}, { laneMode: 'allMembers', drivenLanesPaused: true }, 'all', {
            getProgramAccounts: async () => [member(paid)],
          }),
          { ...asAuthority(OWNER), remoteChainSelector: SEPOLIA, drivenLanesPaused: false },
        )
        .then(
          () => 'built',
          (e: unknown) =>
            e instanceof CCTParamsInvalidError ? String(e.context.param) : String(e),
        )
    // the member's lane exists: the lift is judged (no simulation here), not refused for the ack
    assert.notEqual(await lift([SEPOLIA]), 'acknowledgeLiveAdmission')
    // no lane yet: anyone could materialize it live after the lift
    assert.equal(await lift([]), 'acknowledgeLiveAdmission')
  })

  it('decision 40-4: a setPoolGroupPause lift acknowledges only members without a lane (the lanes that exist are judged live)', async () => {
    const op = POOL_GROUP_PAUSE_OPERATIONS.setPoolGroupPause
    const member = (paid: bigint[]) => ({
      pubkey: poolGroupPdas.groupMember(PROGRAM, MINT),
      account: {
        data: memberData({ chains: [SEPOLIA], paid }),
        owner: PROGRAM,
        lamports: 1,
        executable: false,
      },
    })
    const lift = (paid: bigint[]) =>
      op
        .generate(
          groupChain(
            (v) => Object.assign(v, { paused: true }),
            { laneMode: 'allMembers', groupPaused: true },
            'all',
            { getProgramAccounts: async () => [member(paid)] },
          ),
          { ...asAuthority(OWNER), paused: false },
        )
        .then(
          () => 'built',
          (e: unknown) =>
            e instanceof CCTParamsInvalidError ? String(e.context.param) : String(e),
        )
    // the member's lane exists (its lane payer is recorded): judged, not refused for the ack
    assert.notEqual(await lift([SEPOLIA]), 'acknowledgeLiveAdmission')
    // no lane yet: anyone could materialize it live after the lift
    assert.equal(await lift([]), 'acknowledgeLiveAdmission')
  })

  it('review R3-6: a setPoolGroupChainPause lift acknowledges only members without a lane (set_group_chain_pause writes only the two flags)', async () => {
    const op = POOL_GROUP_PAUSE_OPERATIONS.setPoolGroupChainPause
    const member = (paid: bigint[]) => ({
      pubkey: poolGroupPdas.groupMember(PROGRAM, MINT),
      account: {
        data: memberData({ chains: [SEPOLIA], paid }),
        owner: PROGRAM,
        lamports: 1,
        executable: false,
      },
    })
    const lift = (paid: bigint[]) =>
      op
        .generate(
          groupChain(() => {}, { laneMode: 'allMembers', chainPaused: true }, 'all', {
            getProgramAccounts: async () => [member(paid)],
          }),
          {
            ...asAuthority(OWNER),
            remoteChainSelector: SEPOLIA,
            pausedOutbound: false,
            pausedInbound: false,
          },
        )
        .then(
          () => 'built',
          (e: unknown) =>
            e instanceof CCTParamsInvalidError ? String(e.context.param) : String(e),
        )
    // the member's lane exists (its lane payer is recorded): judged, not refused for the ack
    assert.notEqual(await lift([SEPOLIA]), 'acknowledgeLiveAdmission')
    // no lane yet: anyone could materialize it live after the lift
    assert.equal(await lift([]), 'acknowledgeLiveAdmission')
  })

  it('m2: setPoolGroupPause needs a pause role even when the flag is unchanged', async () => {
    const pause = POOL_GROUP_PAUSE_OPERATIONS.setPoolGroupPause
    const chain = groupChain()
    const passed = await preflight((k) =>
      pause.generate(chain, { ...asAuthority(k), paused: false }),
    )
    assert.deepEqual(passed, ['PAUSER_ROLE', 'UNPAUSER_ROLE', 'OWNER'])
  })

  it('O12: only the proposed owner accepts, after the delay', async () => {
    const accept = POOL_GROUP_LIFECYCLE_OPERATIONS.acceptPoolGroupOwnership
    const proposed = holder('PAUSER_ROLE')
    const chain = groupChain((v) =>
      Object.assign(v, {
        proposedOwner: proposed,
        admin: { ...(v.admin as object), transferAt: bn(1) },
      }),
    )
    assert.deepEqual(await preflight((k) => accept.generate(chain, asAuthority(k))), [
      'PAUSER_ROLE',
    ])
  })

  it('O5 and m1: renounce needs a scheduled renounce (no proposed owner) and a fee recipient', async () => {
    const renounce = POOL_GROUP_LIFECYCLE_OPERATIONS.renouncePoolGroupOwnership
    const withAdmin = (proposedOwner: PublicKey, feeRecipient: PublicKey) =>
      groupChain((v) =>
        Object.assign(v, {
          proposedOwner,
          admin: { ...(v.admin as object), transferAt: bn(1), feeRecipient },
        }),
      )
    await assert.rejects(
      renounce.generate(withAdmin(PublicKey.default, PublicKey.default), asAuthority(OWNER)),
      /GroupFeeRecipientRequired/,
    )
    await assert.rejects(
      renounce.generate(withAdmin(STRANGER, OWNER), asAuthority(OWNER)),
      /a transfer to .* is pending, not a renounce/,
    )
    assert.deepEqual(
      await preflight((k) =>
        renounce.generate(withAdmin(PublicKey.default, OWNER), asAuthority(k)),
      ),
      ['OWNER'],
    )
  })
})

describe('S8a back-compat B: writes need parity2h, the pause ops do not', () => {
  const on2g = () => groupChain(() => {}, {}, '2g')
  const isMissing2h = (e: unknown) =>
    e instanceof CCTOperationUnsupportedError &&
    e.context.feature === 'parity2h' &&
    /upgrade it to 2h/.test(String(e.context.reason))

  it('a write to a 2g program is refused before planning, naming the upgrade', async () => {
    const owner = asAuthority(OWNER)
    await assert.rejects(
      POOL_GROUP_LIFECYCLE_OPERATIONS.setPoolGroupSettings.generate(on2g(), {
        ...owner,
        maxBpsFee: 10,
      }),
      isMissing2h,
    )
    await assert.rejects(
      POOL_GROUP_CHAIN_OPERATIONS.addPoolGroupChain.generate(on2g(), {
        ...asAuthority(holder('CONFIG_ROLE')),
        remoteChainSelector: 5009297550715157269n,
      }),
      isMissing2h,
    )
  })

  it('the group and chain pauses are not refused on a 2g program', async () => {
    // the mock has no packing simulation: anything past the parity2h gate counts
    const pastGate = (p: Promise<unknown>) =>
      p.then(
        () => true,
        (e: unknown) => !isMissing2h(e),
      )
    assert.ok(
      await pastGate(
        POOL_GROUP_PAUSE_OPERATIONS.setPoolGroupPause.generate(on2g(), {
          ...asAuthority(OWNER),
          paused: true,
        }),
      ),
    )
    assert.ok(
      await pastGate(
        POOL_GROUP_PAUSE_OPERATIONS.setPoolGroupChainPause.generate(on2g(), {
          ...asAuthority(OWNER),
          remoteChainSelector: SEPOLIA,
          pausedOutbound: true,
        }),
      ),
    )
    // the same mock refuses a write: the gate did run
    assert.equal(
      await pastGate(
        POOL_GROUP_LIFECYCLE_OPERATIONS.setPoolGroupSettings.generate(on2g(), {
          ...asAuthority(OWNER),
          maxBpsFee: 10,
        }),
      ),
      false,
    )
  })

  it('createPoolGroupPolicy takes rateLimitDecimals exactly with rateLimit (RateLimitDecimalsRequired)', async () => {
    const op = POOL_GROUP_POLICY_OPERATIONS.createPoolGroupPolicy
    const chain = groupChain()
    const param = (p: string) => (e: unknown) =>
      e instanceof CCTParamsInvalidError && e.context.param === p
    await assert.rejects(
      op.generate(chain, { ...asAuthority(OWNER), recordTypes: ['rateLimit'] }),
      param('rateLimitDecimals'),
    )
    await assert.rejects(
      op.generate(chain, { ...asAuthority(OWNER), recordTypes: ['fee'], rateLimitDecimals: 6 }),
      param('rateLimitDecimals'),
    )
    await assert.rejects(
      op.generate(chain, {
        ...asAuthority(OWNER),
        recordTypes: ['rateLimit'],
        rateLimitDecimals: 256,
      }),
      param('rateLimitDecimals'),
    )
  })

  it('createPoolGroup needs rateLimitDecimals to create a group', async () => {
    const op = POOL_GROUP_LIFECYCLE_OPERATIONS.createPoolGroup
    await assert.rejects(
      op.generate(chainWith(new Map()), {
        poolProgramAddress: PROGRAM.toBase58(),
        payer: OWNER.toBase58(),
      }),
      (e: unknown) => e instanceof CCTParamsInvalidError && e.context.param === 'rateLimitDecimals',
    )
  })
})
