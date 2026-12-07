/**
 * Increment 2i a15 (P-L): role holders beyond a role's four inline holders live in per-holder
 * `GroupRoleGrant` accounts (`roles_of(key) = inline_mask(key) | grant.roles`, EVM's unbounded
 * holders per role). Two wire rules follow:
 *
 * - **Gated writes** (`take_role_grants!`): a signer that holds its role through a grant passes the
 *   grant as one of the **last** remaining accounts (at most 4). {@link attachRoleGrants} appends
 *   them centrally to every gated instruction a write builds, so no op builds them itself.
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

import { BorshAccountsCoder } from '@coral-xyz/anchor'
import {
  type AccountMeta,
  type TransactionInstruction,
  PublicKey,
  SystemProgram,
} from '@solana/web3.js'

import type { SolanaChain } from '../../../solana/index.ts'
import { getMultipleAccountsInfoPaged } from '../../../solana/utils.ts'
import {
  type GroupAccount,
  decodePoolGroupIdlAccount,
  groupExt2i,
  poolGroupPdas,
  poolGroupsCoder,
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
 * Decodes a `GroupRoleGrant` by its fixed offsets (`GroupRoleGrant::try_load`): version 1, the
 * group at 10, the holder at 42, the role mask at 74, the payer at 76. `null` for anything else
 * (another account type, version or length), as the program reads a non-grant.
 * @internal
 */
export function decodePoolGroupRoleGrant(data: Buffer, address: string): PoolGroupRoleGrant | null {
  if (
    data.length !== GROUP_ROLE_GRANT_LEN ||
    !data.subarray(0, 8).equals(GROUP_ROLE_GRANT_DISCRIMINATOR) ||
    data[8] !== 1
  )
    return null
  const key = (at: number) => new PublicKey(data.subarray(at, at + 32)).toBase58()
  return {
    address,
    group: key(10),
    holder: key(42),
    roles: data.readUInt16LE(74),
    payer: key(76),
  }
}

/**
 * The grants of `holders` in `group` (one `getMultipleAccounts`), by holder; a holder without a
 * grant (or with an empty mask) is absent.
 * @internal
 */
export async function readRoleGrants(
  chain: SolanaChain,
  program: PublicKey,
  group: PublicKey,
  holders: readonly PublicKey[],
): Promise<Map<string, PoolGroupRoleGrant>> {
  const unique = [...new Map(holders.map((h) => [h.toBase58(), h])).values()]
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
 * The instructions whose handler takes trailing role grants (`take_role_grants!`, `6b40498`).
 * Another instruction parses its remaining accounts positionally, so a grant appended to it would be
 * read as one of them: never append there.
 * @internal
 */
export const GRANT_GATED_INSTRUCTIONS: ReadonlySet<string> = new Set([
  'activateGroupCcvsNow',
  'addGroupChain',
  'assignLanePolicies',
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

/**
 * Appends, to every gated pool-program instruction among `instructions`, the grant of each of its
 * signers that holds roles through one (trailing, read-only, at most {@link MAX_ROLE_GRANTS_PASSED}).
 * One `getMultipleAccounts` for all signers; none when `group` has no grant
 * (`role_grant_count == 0`, always on 2h). Instructions are rebuilt, never mutated.
 *
 * @param group - The group's decoded account (its `ext.role_grant_count` gates the read).
 * @returns The instructions, with the grants appended where they apply.
 * @internal
 */
export async function attachRoleGrants(
  chain: SolanaChain,
  program: PublicKey,
  groupAddress: PublicKey,
  group: Pick<GroupAccount, 'ext'>,
  instructions: readonly TransactionInstruction[],
): Promise<TransactionInstruction[]> {
  if (groupExt2i(group).roleGrantCount === 0) return [...instructions]
  const gated = instructions.map(
    (ix) => ix.programId.equals(program) && GRANT_GATED_INSTRUCTIONS.has(instructionName(ix) ?? ''),
  )
  const signers = instructions.flatMap((ix, i) =>
    gated[i] ? ix.keys.filter((k) => k.isSigner).map((k) => k.pubkey) : [],
  )
  if (!signers.length) return [...instructions]
  const grants = await readRoleGrants(chain, program, groupAddress, signers)
  if (!grants.size) return [...instructions]
  return instructions.map((ix, i) => {
    if (!gated[i]) return ix
    const own: AccountMeta[] = [
      ...new Set(ix.keys.filter((k) => k.isSigner).map((k) => k.pubkey.toBase58())),
    ].flatMap((signer) => {
      const grant = grants.get(signer)
      return grant
        ? [{ pubkey: new PublicKey(grant.address), isSigner: false, isWritable: false }]
        : []
    })
    return own.length
      ? withInstructionKeys(ix, [...ix.keys, ...own.slice(0, MAX_ROLE_GRANTS_PASSED)])
      : ix
  })
}

/**
 * Drops the trailing grants {@link attachRoleGrants} appended (the grant PDAs of the instruction's
 * own signers), so a proposal's positional parse sees the 2h account list.
 * @internal
 */
export function stripRoleGrants(
  program: PublicKey,
  group: PublicKey,
  ix: TransactionInstruction,
): TransactionInstruction {
  if (!ix.programId.equals(program)) return ix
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

/**
 * {@link attachRoleGrants} over a write's items (one read of the group, one of the grants): what
 * the write base runs on every plan for a 2i program, so each op's gated instructions carry their
 * signers' grants without building them itself.
 * @internal
 */
export async function attachRoleGrantsToItems<I extends { instructions: TransactionInstruction[] }>(
  chain: SolanaChain,
  program: PublicKey,
  groupAddress: PublicKey,
  items: readonly I[],
): Promise<I[]> {
  const info = await chain.connection.getAccountInfo(groupAddress)
  // no group (a create) or not the program's: nothing to grant through
  if (!info || !info.owner.equals(program)) return [...items]
  const group = decodePoolGroupIdlAccount('group', info.data, groupAddress.toBase58())
  if (groupExt2i(group).roleGrantCount === 0) return [...items]
  const flat = items.flatMap((item) => item.instructions)
  const attached = await attachRoleGrants(chain, program, groupAddress, group, flat)
  let at = 0
  return items.map((item) => ({
    ...item,
    instructions: item.instructions.map(() => attached[at++]!),
  }))
}
