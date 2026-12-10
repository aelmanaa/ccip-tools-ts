/**
 * Increment 2i a15 (P-L): role holders beyond a role's four inline holders live in per-holder
 * `GroupRoleGrant` accounts (`roles_of(key) = inline_mask(key) | grant.roles`, EVM's unbounded
 * holders per role). Two wire rules follow:
 *
 * - **Gated writes** (`take_role_grants!`): a signer that holds its role through a grant passes the
 *   grant as one of the **last** remaining accounts (at most 4). The write base reads its signers'
 *   grants by PDA ({@link readRoleGrants}, no scan), `fittedItems` counts and appends them while
 *   packing, and {@link attachRoleGrants} completes the rest, so no op builds them itself.
 * - **Listings** (a role's holders, the role table, the trust echo, the sealed roles) need every
 *   grant of the group: `listPoolGroupRoleGrants` scans them (`getProgramAccounts`), only when the
 *   group has grants.
 * - **Role writes** (`grant_role` / `revoke_role` / `renounce_role`): once the group has any grant
 *   (`GroupExt2i.role_grant_count > 0`), the holder's grant PDA is required among the remaining
 *   accounts, an emergency revoke included (recheck N-2); {@link roleWriteGrantAccounts}.
 *
 * A 2h program has neither rule and never sees a grant: both helpers are no-ops unless the group
 * has grants, which only a 2i program creates.
 *
 * @packageDocumentation
 */

import { Buffer } from 'buffer'

import { type IdlTypes, BorshAccountsCoder } from '@coral-xyz/anchor'
import {
  type AccountMeta,
  type TransactionInstruction,
  PublicKey,
  SystemProgram,
} from '@solana/web3.js'

import type { BurnmintTokenPoolGroups } from '../../../solana/idl/pool-groups-19508f7/BURN_MINT_TOKEN_POOL.ts'
import type { SolanaChain } from '../../../solana/index.ts'
import { getMultipleAccountsInfoPaged } from '../../../solana/utils.ts'
import {
  type GroupAccount,
  groupExt2i,
  poolGroupPdas,
  poolGroupsCoder,
  uniqueKeys,
} from './accounts.ts'
import { withInstructionKeys } from './program.ts'

/** `GroupRoleGrant` discriminator. @internal */
export const GROUP_ROLE_GRANT_DISCRIMINATOR =
  BorshAccountsCoder.accountDiscriminator('GroupRoleGrant')

/** `GroupRoleGrant::LEN`. @internal */
export const GROUP_ROLE_GRANT_LEN = 124

/** `MAX_ROLE_GRANTS_PASSED`: trailing grants one gated instruction takes. @internal */
export const MAX_ROLE_GRANTS_PASSED = 4

/** A decoded `GroupRoleGrant`. @internal */
export type PoolGroupRoleGrant = {
  address: string
  group: string
  holder: string
  /** `GroupRole::bit` mask (the SDK's `roleBit` order). */
  roles: number
  /** Receives the rent when the grant closes. */
  payer: string
}

/**
 * Decodes a `GroupRoleGrant` (`GroupRoleGrant::try_load`): the length, discriminator and version are
 * gated by hand, as the program does, then the body is read through the IDL coder. `null` for
 * anything else (another account type, version or length), as the program reads a non-grant.
 * @internal
 */
export function decodePoolGroupRoleGrant(data: Buffer, address: string): PoolGroupRoleGrant | null {
  if (
    data.length !== GROUP_ROLE_GRANT_LEN ||
    !data.subarray(0, 8).equals(GROUP_ROLE_GRANT_DISCRIMINATOR) ||
    data[8] !== 1
  )
    return null
  const g = poolGroupsCoder.types.decode<IdlTypes<BurnmintTokenPoolGroups>['GroupRoleGrant']>(
    'GroupRoleGrant',
    data.subarray(8),
  )
  return {
    address,
    group: g.group.toBase58(),
    holder: g.holder.toBase58(),
    roles: g.roles,
    payer: g.payer.toBase58(),
  }
}

/** A group's role grants, by holder (base58). @internal */
export type RoleGrantsByHolder = ReadonlyMap<string, PoolGroupRoleGrant>

/**
 * The grants of `holders` in `group`, read by PDA (one `getMultipleAccounts`, no scan), by holder;
 * a holder without a grant (or with an empty mask) is absent. What the gates need: a signer's own
 * grant.
 * @internal
 */
export async function readRoleGrants(
  chain: SolanaChain,
  program: PublicKey,
  group: PublicKey,
  holders: readonly PublicKey[],
): Promise<Map<string, PoolGroupRoleGrant>> {
  const unique = uniqueKeys(holders)
  const addresses = unique.map((h) => poolGroupPdas.roleGrant(program, group, h))
  const infos = await getMultipleAccountsInfoPaged(chain.connection, addresses)
  const out = new Map<string, PoolGroupRoleGrant>()
  infos.forEach((info, i) => {
    if (!info || !info.owner.equals(program)) return
    const grant = decodePoolGroupRoleGrant(info.data, addresses[i]!.toBase58())
    if (grant && grant.group === group.toBase58() && grant.roles !== 0)
      out.set(unique[i]!.toBase58(), grant)
  })
  return out
}

/**
 * The instructions whose handler takes trailing role grants (`take_role_grants!`, re-derived from
 * the handlers at `f00a2e9`: b1 added `assign_member_policies`, 2i-d `update_member_remote_tokens`;
 * b2's `group_fence` (owner by address), `sync_group_records` and b3a's `sync_member_ccvs`
 * (permissionless) take none).
 * Another instruction parses its remaining accounts positionally, so a grant appended to it would be
 * read as one of them: never append there.
 * @internal
 */
export const GRANT_GATED_INSTRUCTIONS: ReadonlySet<string> = new Set([
  'activateGroupCcvsNow',
  'addGroupChain',
  'assignLanePolicies',
  'assignMemberPolicies',
  'bindGroupMember',
  'clearRecordLegacyPools',
  'closeGroupLanes',
  'closeGroupMembers',
  'closePolicy',
  'closePolicyChainRecord',
  'createAllowlist',
  'createPolicy',
  'detachMemberLanes',
  'editPolicyChainRecord',
  'inheritGroupDefault',
  'initGroupLanes',
  'initPolicyChainRecord',
  'joinGroup',
  'linkLanes',
  'removeGroupChain',
  'resetLaneBuckets',
  'resetPolicySecurity',
  'scheduleGroupCcvs',
  'setAllowDroppingDefaultCcvs',
  'setGroupChainLanes',
  'setGroupChainPause',
  'setGroupChainPolicy',
  'setGroupDefault',
  'setGroupFeeRecipient',
  'setGroupFeeTokens',
  'setGroupPause',
  'setGroupProviders',
  'setHookConfig',
  'setLanePause',
  'setLanePoolData',
  'setMemberLaneInline',
  'setMemberRemoteTokens',
  'setPolicyDefault',
  'setPolicyEngine',
  'setPolicyRateLimitBucket',
  'setPolicyRemotePoolEntry',
  'setRateLimitDecimals',
  'setSendBudget',
  'setTokenPause',
  'updateMemberRemoteTokens',
  'withdrawMemberFeeTokens',
])

/** The decoded name of a pool-program instruction, or `undefined`. */
function instructionName(ix: TransactionInstruction): string | undefined {
  try {
    return poolGroupsCoder.instruction.decode(Buffer.from(ix.data))?.name
  } catch {
    return undefined
  }
}

/** Whether `ix` is a pool-program instruction whose handler takes trailing grants. */
const isGated = (program: PublicKey, ix: TransactionInstruction): boolean =>
  ix.programId.equals(program) && GRANT_GATED_INSTRUCTIONS.has(instructionName(ix) ?? '')

/**
 * The trailing grant accounts `ix` carries for `grants`: each of its signers' grant (read-only, at
 * most {@link MAX_ROLE_GRANTS_PASSED}) that it does not carry yet. Empty for an instruction whose
 * handler does not take grants.
 * @internal
 */
export function roleGrantMetas(
  program: PublicKey,
  grants: RoleGrantsByHolder,
  ix: TransactionInstruction,
): AccountMeta[] {
  if (!grants.size || !isGated(program, ix)) return []
  const present = new Set(ix.keys.map((k) => k.pubkey.toBase58()))
  return [...new Set(ix.keys.filter((k) => k.isSigner).map((k) => k.pubkey.toBase58()))]
    .flatMap((signer) => {
      const grant = grants.get(signer)
      return grant && !present.has(grant.address)
        ? [{ pubkey: new PublicKey(grant.address), isSigner: false, isWritable: false }]
        : []
    })
    .slice(0, MAX_ROLE_GRANTS_PASSED)
}

/**
 * Appends, to every gated instruction among `instructions`, its signers' grants (trailing, as
 * `RoleGrants::split` takes them). Idempotent: a grant an instruction carries is not added twice,
 * so `fittedItems` (which appends while fitting, to count the accounts) and the write base agree.
 * Instructions are rebuilt, never mutated.
 * @internal
 */
export function attachRoleGrants(
  program: PublicKey,
  grants: RoleGrantsByHolder,
  instructions: readonly TransactionInstruction[],
): TransactionInstruction[] {
  return instructions.map((ix) => {
    const extra = roleGrantMetas(program, grants, ix)
    return extra.length ? withInstructionKeys(ix, [...ix.keys, ...extra]) : ix
  })
}

/**
 * Drops the trailing grants {@link attachRoleGrants} appended to a gated instruction (the grant
 * PDAs of its own signers), so a proposal's positional parse sees the 2h account list. Other
 * instructions are returned as they are (a role write finds its grant by key, not at the end).
 * @internal
 */
export function stripRoleGrants(
  program: PublicKey,
  group: PublicKey,
  ix: TransactionInstruction,
): TransactionInstruction {
  if (!isGated(program, ix)) return ix
  const grantKeys = new Set(
    ix.keys
      .filter((k) => k.isSigner)
      .map((k) => poolGroupPdas.roleGrant(program, group, k.pubkey).toBase58()),
  )
  let end = ix.keys.length
  while (end > 0 && grantKeys.has(ix.keys[end - 1]!.pubkey.toBase58())) end--
  return end === ix.keys.length ? ix : withInstructionKeys(ix, ix.keys.slice(0, end))
}

/**
 * The remaining accounts of a role write (`grant_role`, `revoke_role`, `renounce_role`) on a group
 * with grants (2i a15, recheck N-2): the holder's grant PDA (writable; required once
 * `role_grant_count > 0`), the system program when `grant_role` creates the grant (the inline set
 * is full: the owner pays, so `authority` must be writable), and the grant's payer (writable) when a
 * revoke or renounce empties it (the rent goes back). Empty on a group without grants whose inline
 * set has room: the 2h shape.
 *
 * @param action - The role write.
 * @param holder - The account the role is granted to, revoked from, or renounced by.
 * @param roleBitOf - The role's bit (`roleBit`).
 * @param inlineFull - `grant_role` only: the role's inline set already has four holders.
 * @returns The remaining accounts, and whether the authority pays (must be writable).
 * @internal
 */
export async function roleWriteGrantAccounts(
  chain: SolanaChain,
  program: PublicKey,
  groupAddress: PublicKey,
  group: Pick<GroupAccount, 'ext'>,
  action: 'grant' | 'revoke' | 'renounce',
  holder: PublicKey,
  roleBitOf: number,
  inlineFull = false,
): Promise<{ accounts: AccountMeta[]; authorityPays: boolean }> {
  const hasGrants = groupExt2i(group).roleGrantCount > 0
  if (!hasGrants && !(action === 'grant' && inlineFull))
    return { accounts: [], authorityPays: false }
  const address = poolGroupPdas.roleGrant(program, groupAddress, holder)
  const grant = (await readRoleGrants(chain, program, groupAddress, [holder])).get(
    holder.toBase58(),
  )
  const grantMeta: AccountMeta = { pubkey: address, isSigner: false, isWritable: true }
  if (action === 'grant') {
    // the role goes to the grant only when the inline set is full and the key is not inline
    const creates = inlineFull && !grant
    return {
      accounts: [
        grantMeta,
        ...(creates
          ? [{ pubkey: SystemProgram.programId, isSigner: false, isWritable: false }]
          : []),
      ],
      authorityPays: creates,
    }
  }
  const empties = (grant?.roles ?? 0) === roleBitOf
  return {
    accounts: [
      grantMeta,
      ...(grant && empties
        ? [{ pubkey: new PublicKey(grant.payer), isSigner: false, isWritable: true }]
        : []),
    ],
    authorityPays: false,
  }
}
