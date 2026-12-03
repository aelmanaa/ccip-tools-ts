/**
 * The pool-group role model (stage 2g, A26: EVM `PoolConfigManager` parity): the 12 roles in the
 * `Group` role table, the owner as `DEFAULT_ADMIN_ROLE`, and the program's gates, mirrored so each
 * op's pre-flight refuses exactly what the program refuses and names the roles that pass.
 *
 * Program of record: chainlink-ccip-solana 61671e4 (`solana-groups-2g`),
 * `burnmint-token-pool/src/state.rs` (`impl Group`: `has_role`, `policy_gate`, `token_gate`,
 * `may_manage_members`, `can_set_pause`) and `base-token-pool/src/groups.rs` (`GroupRole`,
 * `section_write_roles`, `fee_config_write_roles`, `FINALITY_WRITE`, `SectionRoles`).
 *
 * @packageDocumentation
 */

import type { IdlAccounts, IdlTypes } from '@coral-xyz/anchor'
import { PublicKey } from '@solana/web3.js'

import type { BurnmintTokenPoolGroups } from '../../../solana/idl/pool-groups-5c9cfb9/BURN_MINT_TOKEN_POOL.ts'
import { CCTParamsInvalidError } from '../../errors.ts'
import type { MultiTokenPoolStepSigner } from '../../multi-token-pool.ts'
import { poolGroupsCoder } from './accounts.ts'
import type { IdlPolicySections } from './lane.ts'
import type { IdlPolicySection } from './sections.ts'
import {
  type PoolGroupAdminRules,
  type PoolGroupLegacyRoles,
  type PoolGroupPolicyClass,
  type PoolGroupRole,
  type PoolGroupRoles,
  POOL_GROUP_OWNER_ROLE,
  POOL_GROUP_POLICY_CLASSES,
  POOL_GROUP_ROLES,
} from './types.ts'

type Types = IdlTypes<BurnmintTokenPoolGroups>
type GroupAccount = IdlAccounts<BurnmintTokenPoolGroups>['group']

/** The first `Group` version with the role table (2g); a version-1 group holds no role. @internal */
export const MIGRATED_GROUP_VERSION = 2
/** `MAX_GROUP_V` at 2h: the version-3 `Group` (the role table and the 2h parity state). @internal */
export const PARITY_GROUP_VERSION = 3
/** `MAX_ROLE_HOLDERS`. @internal */
export const MAX_ROLE_HOLDERS = 4

/** The parts of a decoded `Group` the gates read. @internal */
export type GroupRoleFacts = Pick<GroupAccount, 'version' | 'owner' | 'roles'>

/** `GroupRole::bit`. @internal */
export const roleBit = (role: PoolGroupRole): number => 1 << POOL_GROUP_ROLES.indexOf(role)

/** The roles of a `GroupRole::bit` mask, in index order. @internal */
export const rolesOfMask = (mask: number): PoolGroupRole[] =>
  POOL_GROUP_ROLES.filter((r) => (mask & roleBit(r)) !== 0)

/**
 * `FINALITY_WRITE`: the marker of a write that changes an allowed finality. No role holds it, so
 * only `CONFIG_ROLE` (records) or `CONFIG_ROLE` / `TOKEN_MANAGER_ROLE` (token side) pass (D7).
 * @internal
 */
export const FINALITY_WRITE = 1 << 15

/** `GroupRole::of_class`: the type roles of each class. */
const CLASS_ROLES: Record<PoolGroupPolicyClass, readonly PoolGroupRole[]> = {
  connection: ['CONNECTION_ROLE', 'REMOTE_POOL_ROLE'],
  fee: ['FEE_ROLE', 'DEST_OVERHEAD_ROLE'],
  rateLimit: ['RATE_LIMIT_ROLE'],
  security: ['SECURITY_ROLE'],
}

/** `GroupRole::of_classes`: the type roles of every class given. @internal */
export const classRolesMask = (classes: readonly PoolGroupPolicyClass[]): number =>
  classes.flatMap((c) => CLASS_ROLES[c]).reduce((mask, r) => mask | roleBit(r), 0)

/** Every type role (`INHERIT_ALL_CLASSES`): a group chain record carries all four classes. @internal */
export const ALL_CLASS_ROLES = classRolesMask(POOL_GROUP_POLICY_CLASSES)

/** `SectionRoles`: every role of a mask, or any one of it. @internal */
export type SectionRoles = { all: number } | { any: number }

const satisfiedBy = (needed: SectionRoles, held: number): boolean =>
  'all' in needed ? (held & needed.all) === needed.all : (held & needed.any) !== 0

const writesFinality = (needed: SectionRoles): boolean =>
  'all' in needed && (needed.all & FINALITY_WRITE) !== 0

/** Whether the group has the role table (version 2, 2g, or 3, 2h). @internal */
export const isMigrated = (group: Pick<GroupAccount, 'version'>): boolean =>
  group.version >= MIGRATED_GROUP_VERSION

/** Whether the group is at the 2h layout (version 3: the parity state). @internal */
export const isParityGroup = (group: Pick<GroupAccount, 'version'>): boolean =>
  group.version >= PARITY_GROUP_VERSION

/** `Group::roles_of`: the roles `key` holds, as a mask (none on version 1). @internal */
export function rolesOf(group: GroupRoleFacts, key: PublicKey): number {
  if (!isMigrated(group)) return 0
  let mask = 0
  POOL_GROUP_ROLES.forEach((role, i) => {
    const set = group.roles.sets[i]
    if (set?.holders.slice(0, Math.min(set.count, MAX_ROLE_HOLDERS)).some((h) => h.equals(key)))
      mask |= roleBit(role)
  })
  return mask
}

/** `Group::has_role`. @internal */
export const holdsRole = (group: GroupRoleFacts, key: PublicKey, role: PoolGroupRole): boolean =>
  (rolesOf(group, key) & roleBit(role)) !== 0

/** `Group::is_owner` (the renounced default key owns nothing). @internal */
export const isGroupOwner = (group: Pick<GroupAccount, 'owner'>, key: PublicKey): boolean =>
  !group.owner.equals(PublicKey.default) && group.owner.equals(key)

/**
 * `Group::policy_gate` (EVM `_checkPolicyRoles`): `CONFIG_ROLE`, `POLICY_ROLE` (not for a finality
 * change), or the type roles `needed` asks for.
 * @internal
 */
export function policyGate(group: GroupRoleFacts, key: PublicKey, needed: SectionRoles): boolean {
  const held = rolesOf(group, key)
  const broad = writesFinality(needed)
    ? roleBit('CONFIG_ROLE')
    : roleBit('CONFIG_ROLE') | roleBit('POLICY_ROLE')
  return (held & broad) !== 0 || satisfiedBy(needed, held)
}

/** `Group::token_gate` (EVM `_checkTokenRoles`): `CONFIG_ROLE`, `TOKEN_MANAGER_ROLE`, or `needed`. @internal */
export function tokenGate(group: GroupRoleFacts, key: PublicKey, needed: SectionRoles): boolean {
  const held = rolesOf(group, key)
  return (
    (held & (roleBit('CONFIG_ROLE') | roleBit('TOKEN_MANAGER_ROLE'))) !== 0 ||
    satisfiedBy(needed, held)
  )
}

/** `Group::may_manage_members`: `CONFIG_ROLE` or `TOKEN_MANAGER_ROLE`. @internal */
export const mayManageMembers = (group: GroupRoleFacts, key: PublicKey): boolean =>
  (rolesOf(group, key) & (roleBit('CONFIG_ROLE') | roleBit('TOKEN_MANAGER_ROLE'))) !== 0

/**
 * `Group::can_set_pause`: setting a flag needs the owner or `PAUSER_ROLE`, clearing one the owner
 * or `UNPAUSER_ROLE`; unchanged flags need nothing.
 * @internal
 */
export function canSetPause(
  group: GroupRoleFacts,
  key: PublicKey,
  current: readonly boolean[],
  requested: readonly boolean[],
): boolean {
  const pausing = current.some((c, i) => !c && requested[i] === true)
  const unpausing = current.some((c, i) => c && requested[i] === false)
  const owner = isGroupOwner(group, key)
  return (
    (!pausing || owner || holdsRole(group, key, 'PAUSER_ROLE')) &&
    (!unpausing || owner || holdsRole(group, key, 'UNPAUSER_ROLE'))
  )
}

/** `Group::holds_pause_role`: the owner, `PAUSER_ROLE` or `UNPAUSER_ROLE`. @internal */
export const holdsPauseRole = (group: GroupRoleFacts, key: PublicKey): boolean =>
  isGroupOwner(group, key) ||
  holdsRole(group, key, 'PAUSER_ROLE') ||
  holdsRole(group, key, 'UNPAUSER_ROLE')

// ─── field diffs ──────────────────────────────────────────────────────────────────────────────

/** Borsh equality of two IDL values of `type` (the program's `PartialEq` on these structs). */
const same = (type: string, a: unknown, b: unknown): boolean =>
  poolGroupsCoder.types.encode(type, a).equals(poolGroupsCoder.types.encode(type, b))

/**
 * `fee_config_write_roles`: `DEST_OVERHEAD_ROLE` for the destination gas and bytes overhead,
 * `FEE_ROLE` for the prices, BPS fees and `isEnabled`.
 * @internal
 */
export function feeConfigWriteRoles(
  now: Types['TokenTransferFeeConfig'],
  next: Types['TokenTransferFeeConfig'],
): number {
  let needed = 0
  if (
    next.destGasOverhead !== now.destGasOverhead ||
    next.destBytesOverhead !== now.destBytesOverhead
  )
    needed |= roleBit('DEST_OVERHEAD_ROLE')
  if (
    next.finalityFee !== now.finalityFee ||
    next.fastFinalityFee !== now.fastFinalityFee ||
    next.finalityBpsFee !== now.finalityBpsFee ||
    next.fastFinalityBpsFee !== now.fastFinalityBpsFee ||
    next.isEnabled !== now.isEnabled
  )
    needed |= roleBit('FEE_ROLE')
  return needed
}

/** Whether two `FinalityConfig`s differ. @internal */
export const finalityDiffers = (a: Types['FinalityConfig'], b: Types['FinalityConfig']): boolean =>
  a.flags !== b.flags || a.blockDepth !== b.blockDepth

/** The class a `PolicySection` carries. @internal */
export function sectionClassOf(section: IdlPolicySection): PoolGroupPolicyClass {
  if ('connection' in section) return 'connection'
  if ('fee' in section) return 'fee'
  if ('rateLimit' in section) return 'rateLimit'
  return 'security'
}

/**
 * `section_write_roles`: the type roles a write of `section` over `current` needs, from the fields
 * it changes. `followsChanges` (the record starts or stops following a default) moves every field
 * of the class: every type role of it. A write that changes nothing needs any one type role.
 * @internal
 */
export function sectionWriteRoles(
  current: IdlPolicySections,
  section: IdlPolicySection,
  followsChanges: boolean,
): SectionRoles {
  const cls = sectionClassOf(section)
  const connection = section.connection?.[0]
  const finality =
    connection &&
    finalityDiffers(connection.allowedFinalityConfig, current.connection.allowedFinalityConfig)
      ? FINALITY_WRITE
      : 0
  if (followsChanges) return { all: classRolesMask([cls]) | finality }
  let needed = finality
  const fee = section.fee?.[0]
  const rateLimit = section.rateLimit?.[0]
  const security = section.security?.[0]
  if (connection) {
    const unchangedFinality = {
      ...current.connection,
      allowedFinalityConfig: connection.allowedFinalityConfig,
    }
    if (!same('ConnectionPolicy', unchangedFinality, connection))
      needed |= roleBit('REMOTE_POOL_ROLE')
  } else if (fee) {
    needed |= feeConfigWriteRoles(current.fee.tokenTransferFeeConfig, fee.tokenTransferFeeConfig)
  } else if (rateLimit) {
    if (!same('RateLimitPolicy', current.rateLimit, rateLimit)) needed |= roleBit('RATE_LIMIT_ROLE')
  } else if (security && !same('SecurityPolicy', current.security, security))
    needed |= roleBit('SECURITY_ROLE')
  return needed === 0 ? { any: classRolesMask([cls]) } : { all: needed }
}

// ─── gates, as errors and signer hints ────────────────────────────────────────────────────────

/** A program gate, as the pre-flight checks it. @internal */
export type PoolGroupGate =
  /** `policy_gate(needed)`. */
  | { kind: 'policy'; needed: SectionRoles }
  /** `token_gate(needed)`. */
  | { kind: 'token'; needed: SectionRoles }
  /** `may_manage_members`. */
  | { kind: 'members' }
  /** One role exactly (`has_role`: `FEE_COLLECTOR_ROLE`). */
  | { kind: 'role'; role: PoolGroupRole }
  /** The owner (`GroupOwnerOnly`: version 2 required). */
  | { kind: 'owner' }
  /** `can_set_pause` from `current` to `requested`. */
  | { kind: 'pause'; current: readonly boolean[]; requested: readonly boolean[] }
  /** One of several gates (e.g. `set_policy_engine`: `policy_gate(SECURITY)` or the owner). */
  | { kind: 'either'; gates: readonly PoolGroupGate[] }
  /** Every gate, by one signer (e.g. a paused lane creation: CONNECTION and a pause role). */
  | { kind: 'both'; gates: readonly PoolGroupGate[] }

/** `policy_gate` with one type role. @internal */
export const policyRole = (role: PoolGroupRole): PoolGroupGate => ({
  kind: 'policy',
  needed: { all: roleBit(role) },
})

/** `policy_gate_classes`: creating or closing a record that carries `classes`. @internal */
export const policyClasses = (classes: readonly PoolGroupPolicyClass[]): PoolGroupGate => ({
  kind: 'policy',
  needed: { all: classRolesMask(classes) },
})

/** Whether `key` passes `gate` on `group`. @internal */
export function passesGate(group: GroupRoleFacts, key: PublicKey, gate: PoolGroupGate): boolean {
  switch (gate.kind) {
    case 'policy':
      return policyGate(group, key, gate.needed)
    case 'token':
      return tokenGate(group, key, gate.needed)
    case 'members':
      return mayManageMembers(group, key)
    case 'role':
      return holdsRole(group, key, gate.role)
    case 'owner':
      return isMigrated(group) && isGroupOwner(group, key)
    case 'pause':
      return canSetPause(group, key, gate.current, gate.requested)
    case 'either':
      return gate.gates.some((g) => passesGate(group, key, g))
    case 'both':
      return gate.gates.every((g) => passesGate(group, key, g))
  }
}

/**
 * The role alternatives of `needed`: each role of `any`, or `all` as one `A+B` entry. A finality
 * change (`FINALITY_WRITE`) is held by no role, so no type-role entry passes: only the gate's broad
 * roles do (review S7 M1).
 */
function neededAnyOf(needed: SectionRoles): string[] {
  if ('any' in needed) return rolesOfMask(needed.any)
  if (needed.all & FINALITY_WRITE) return []
  const roles = rolesOfMask(needed.all)
  return roles.length ? [roles.join('+')] : []
}

/**
 * The roles that pass `gate`, in the family-neutral vocabulary of `MultiTokenPoolStepSigner.anyOf`
 * (EVM PCM role names; the owner is `DEFAULT_ADMIN_ROLE`). Every entry passes the gate on its own.
 * `A+B` is one signer holding every part; the parts are in canonical order (`DEFAULT_ADMIN_ROLE`
 * first, then the `POOL_GROUP_ROLES` index order), and an actor matcher's `role` matches an entry
 * only as this exact string (`{ role: 'CONNECTION_ROLE' }` never matches `CONNECTION_ROLE+REMOTE_POOL_ROLE`).
 * @internal
 */
export function gateAnyOf(gate: PoolGroupGate): string[] {
  switch (gate.kind) {
    case 'policy':
      return [
        'CONFIG_ROLE',
        ...(writesFinality(gate.needed) ? [] : ['POLICY_ROLE']),
        ...neededAnyOf(gate.needed),
      ]
    case 'token':
      return ['CONFIG_ROLE', 'TOKEN_MANAGER_ROLE', ...neededAnyOf(gate.needed)]
    case 'members':
      return ['CONFIG_ROLE', 'TOKEN_MANAGER_ROLE']
    case 'role':
      return [gate.role]
    case 'owner':
      return [POOL_GROUP_OWNER_ROLE]
    case 'pause': {
      const pausing = gate.current.some((c, i) => !c && gate.requested[i] === true)
      const unpausing = gate.current.some((c, i) => c && gate.requested[i] === false)
      return [
        POOL_GROUP_OWNER_ROLE,
        ...(pausing && unpausing
          ? ['PAUSER_ROLE+UNPAUSER_ROLE']
          : unpausing
            ? ['UNPAUSER_ROLE']
            : pausing
              ? ['PAUSER_ROLE']
              : ['PAUSER_ROLE', 'UNPAUSER_ROLE']),
      ]
    }
    case 'either':
      return [...new Set(gate.gates.flatMap(gateAnyOf))]
    case 'both':
      // one signer holding a passing role of each gate: every combination, as `A+B`
      return [
        ...new Set(
          gate.gates
            .map(gateAnyOf)
            .reduce<string[]>(
              (acc, roles) => acc.flatMap((a) => roles.map((r) => (a ? `${a}+${r}` : r))),
              [''],
            )
            .map((combo) => canonicalCombo(combo.split('+'))),
        ),
      ]
  }
}

/** The canonical order of `A+B` parts: the owner first, then the role index order. */
const COMBO_ORDER: readonly string[] = [POOL_GROUP_OWNER_ROLE, ...POOL_GROUP_ROLES]

/** Parts of a combo, each once, in canonical order. */
const canonicalCombo = (parts: readonly string[]): string =>
  [...new Set(parts)].sort((a, b) => COMBO_ORDER.indexOf(a) - COMBO_ORDER.indexOf(b)).join('+')

/** A pool-group signer hint for `gate` (`kind: 'pool-group-role'`). @internal */
export const gateSigner = (group: PublicKey, gate: PoolGroupGate): MultiTokenPoolStepSigner => ({
  kind: 'pool-group-role',
  on: group.toBase58(),
  anyOf: gateAnyOf(gate),
})

/**
 * Refuses `authority` unless it passes `gate` on `group`, naming the roles that pass and the ones
 * it holds. A role gate on a group not migrated refuses as the program does (`GroupNotMigrated` for
 * the owner-only contexts, no role held otherwise), naming `migratePoolGroup`.
 * @throws {@link CCTParamsInvalidError} (param `authority`) otherwise
 * @internal
 */
export function requireGate(
  operation: string,
  group: GroupRoleFacts,
  authority: PublicKey,
  gate: PoolGroupGate,
  ix: string,
): void {
  if (passesGate(group, authority, gate)) return
  const anyOf = gateAnyOf(gate)
  const roleGated = anyOf.some((r) => r !== POOL_GROUP_OWNER_ROLE)
  if (!isMigrated(group) && (gate.kind === 'owner' || roleGated))
    throw new CCTParamsInvalidError(
      operation,
      'authority',
      `the pool group is at layout version ${group.version}, which holds no role (GroupNotMigrated): ${ix} needs ${anyOf.join(' or ')}; migrate it first with migratePoolGroup (permissionless), which maps the 2f keys onto the roles`,
    )
  const held: string[] = rolesOfMask(rolesOf(group, authority))
  if (isGroupOwner(group, authority)) held.unshift(POOL_GROUP_OWNER_ROLE)
  throw new CCTParamsInvalidError(
    operation,
    'authority',
    `${authority.toBase58()} may not sign ${ix}: it needs ${anyOf.join(' or ')} on the pool group, and holds ${held.length ? held.join(', ') : 'no role'}${gate.kind === 'owner' ? ` (owner ${group.owner.toBase58()})` : ''}`,
  )
}

// ─── decoders ─────────────────────────────────────────────────────────────────────────────────

/** A role table with no holder. @internal */
export const emptyPoolGroupRoles = (): PoolGroupRoles => ({
  CONFIG_ROLE: [],
  POLICY_ROLE: [],
  CONNECTION_ROLE: [],
  REMOTE_POOL_ROLE: [],
  RATE_LIMIT_ROLE: [],
  FEE_ROLE: [],
  DEST_OVERHEAD_ROLE: [],
  SECURITY_ROLE: [],
  TOKEN_MANAGER_ROLE: [],
  PAUSER_ROLE: [],
  UNPAUSER_ROLE: [],
  FEE_COLLECTOR_ROLE: [],
})

/** The decoded role table → {@link PoolGroupRoles} (empty on version 1). @internal */
export function decodeRoleTable(group: Pick<GroupAccount, 'version' | 'roles'>): PoolGroupRoles {
  const roles = emptyPoolGroupRoles()
  if (!isMigrated(group)) return roles
  POOL_GROUP_ROLES.forEach((role, i) => {
    const set = group.roles.sets[i]
    if (set)
      roles[role] = set.holders
        .slice(0, Math.min(set.count, MAX_ROLE_HOLDERS))
        .map((h) => h.toBase58())
  })
  return roles
}

const keyOrNull = (key: PublicKey): string | null =>
  key.equals(PublicKey.default) ? null : key.toBase58()

/** IDL `LegacyGroupRoles` → {@link PoolGroupLegacyRoles}. @internal */
export const decodeLegacyRoles = (legacy: Types['LegacyGroupRoles']): PoolGroupLegacyRoles => ({
  policyAdmin: keyOrNull(legacy.policyAdmin),
  connectionAdmin: keyOrNull(legacy.connectionAdmin),
  feeAdmin: keyOrNull(legacy.feeAdmin),
  rateLimitAdmin: keyOrNull(legacy.rateLimitAdmin),
  securityAdmin: keyOrNull(legacy.securityAdmin),
  pauser: keyOrNull(legacy.pauser),
  unpauser: keyOrNull(legacy.unpauser),
})

/** OpenZeppelin `_isScheduleSet(at) && _hasSchedulePassed(at)`: set, and strictly before `now`. @internal */
export const schedulePassed = (at: bigint, now: bigint): boolean => at !== 0n && at < now

/**
 * The admin rules at `now`, as `GroupAdminRules::delay_at` reads them: a pending delay whose time
 * has passed is the delay in force.
 * @internal
 */
export function decodeAdminRules(
  admin: Types['GroupAdminRules'],
  now: bigint,
): PoolGroupAdminRules {
  const pendingAt = BigInt(admin.pendingDelayAt.toString())
  const pendingDelay = BigInt(admin.pendingDelay.toString())
  const applied = schedulePassed(pendingAt, now)
  const transferAt = BigInt(admin.transferAt.toString())
  return {
    delay: applied ? pendingDelay : BigInt(admin.delay.toString()),
    pendingDelay:
      pendingAt === 0n || applied ? null : { delay: pendingDelay, appliesAt: pendingAt },
    transferSchedule: transferAt === 0n ? null : transferAt,
    feeRecipient: keyOrNull(admin.feeRecipient),
  }
}

/**
 * `GroupRoleTable::migrated`: the roles `migratePoolGroup` grants from the 2f keys (each 2f key
 * gets every EVM role it covered, fully or in part, so nobody loses a power).
 * @internal
 */
export function migratedRoles(owner: string, legacy: PoolGroupLegacyRoles): PoolGroupRoles {
  const grants: [string | null, PoolGroupRole[]][] = [
    [owner, ['CONFIG_ROLE']],
    [legacy.policyAdmin, ['POLICY_ROLE', 'TOKEN_MANAGER_ROLE', 'PAUSER_ROLE']],
    [legacy.connectionAdmin, ['CONNECTION_ROLE', 'REMOTE_POOL_ROLE', 'PAUSER_ROLE']],
    [legacy.feeAdmin, ['FEE_ROLE', 'DEST_OVERHEAD_ROLE']],
    [legacy.rateLimitAdmin, ['RATE_LIMIT_ROLE']],
    [legacy.securityAdmin, ['SECURITY_ROLE']],
    [legacy.pauser, ['PAUSER_ROLE']],
    [legacy.unpauser, ['UNPAUSER_ROLE']],
  ]
  const roles = emptyPoolGroupRoles()
  for (const [key, granted] of grants)
    if (key !== null && key !== PublicKey.default.toBase58())
      for (const role of granted) if (!roles[role].includes(key)) roles[role].push(key)
  return roles
}

/**
 * Parses a role name.
 * @throws {@link CCTParamsInvalidError} unless it is one of {@link POOL_GROUP_ROLES}
 * @internal
 */
export function parsePoolGroupRole(
  operation: string,
  param: string,
  value: unknown,
): PoolGroupRole {
  const role = POOL_GROUP_ROLES.find((r) => r === value)
  if (!role)
    throw new CCTParamsInvalidError(
      operation,
      param,
      `must be one of ${POOL_GROUP_ROLES.join(', ')} (${POOL_GROUP_OWNER_ROLE} moves only by the ownership transfer)`,
    )
  return role
}

/** The IDL `GroupRole` enum value of each role. */
const IDL_ROLES: Record<PoolGroupRole, Types['GroupRole']> = {
  CONFIG_ROLE: { config: {} },
  POLICY_ROLE: { policy: {} },
  CONNECTION_ROLE: { connection: {} },
  REMOTE_POOL_ROLE: { remotePool: {} },
  RATE_LIMIT_ROLE: { rateLimit: {} },
  FEE_ROLE: { fee: {} },
  DEST_OVERHEAD_ROLE: { destOverhead: {} },
  SECURITY_ROLE: { security: {} },
  TOKEN_MANAGER_ROLE: { tokenManager: {} },
  PAUSER_ROLE: { pauser: {} },
  UNPAUSER_ROLE: { unpauser: {} },
  FEE_COLLECTOR_ROLE: { feeCollector: {} },
}

/** The IDL `GroupRole` enum value of a role. @internal */
export const idlGroupRole = (role: PoolGroupRole): Types['GroupRole'] => IDL_ROLES[role]

/** A decoded IDL `GroupRole` enum value → its role name. @internal */
export function roleOfIdl(value: unknown): PoolGroupRole | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const [key] = Object.keys(value)
  return POOL_GROUP_ROLES.find((r) => Object.keys(IDL_ROLES[r])[0] === key)
}
