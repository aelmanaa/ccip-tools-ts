/**
 * 2i-d `update_member_remote_tokens` in the member writes: the builder, the decoder of a proposal's
 * updates, and the items of a member list change too large for one `set_member_remote_tokens`
 * (split by {@link planMemberRemoteTokensUpdates}, each update checked to fit one transaction).
 *
 * Program of record: chainlink-ccip-solana 9aa10b7, `burnmint-token-pool/src/instructions/groups/
 * members.rs` `update_member_remote_tokens`: the `GroupMembers` accounts of
 * `set_member_remote_tokens`, then the remaining `[ProviderConfig (optional), State, GroupMember
 * (w), rent receiver (w)]` and the signer's role grants last (`take_role_grants!`); the rent
 * receiver account is the member's receiver after the update (`require_rent_receiver` on every
 * update: the new one when the update carries `rent_receiver`, which only the token owner sets).
 *
 * @packageDocumentation
 */

import { Buffer } from 'buffer'

import { BN } from '@coral-xyz/anchor'
import { type TransactionInstruction, PublicKey, SystemProgram } from '@solana/web3.js'

import type { SolanaChain } from '../../../../solana/index.ts'
import { CCTParamsInvalidError } from '../../../errors.ts'
import { type PoolGroupMemberAccount, poolGroupPdas } from '../accounts.ts'
import {
  type MemberRemoteTokensMeaning,
  type MemberRemoteTokensUpdate,
  type MemberSectionEntry,
  type MemberUpdateChunk,
  type MemberUpdateStep,
  meaningOf,
  planMemberRemoteTokensUpdates,
  simulateMemberRemoteTokensUpdate,
} from '../member-remote-tokens.ts'
import { type PoolGroupPackItem, oneTransactionChecks } from '../packer.ts'
import type { createPoolGroupProgram } from '../program.ts'
import { attachRoleGrants } from '../role-grants.ts'
import type { ParsedPoolGroupWrite, StagedPoolGroupWrite } from '../write-operation.ts'
import type { ParsedPoolGroupRef } from './common.ts'
import { meta } from './lanes.ts'
import { bigField, eventAccounts, field } from './write-common.ts'

/** A decoded member's stored section, in order. @internal */
export const memberSectionOf = (member: PoolGroupMemberAccount): MemberSectionEntry[] =>
  member.remoteTokens.map((t) => ({
    chains: [...t.remoteChainSelectors],
    token: t.token,
    decimals: t.decimals,
  }))

/** A decoded member's uniform entry (the first entry with a token and no chain). @internal */
export function memberUniformOf(
  member: PoolGroupMemberAccount,
): { token: Buffer; decimals: number } | null {
  const u = member.remoteTokens.find((t) => !t.remoteChainSelectors.length && t.token.length > 0)
  return u ? { token: u.token, decimals: u.decimals } : null
}

/** An update in the IDL's form (`UpdateMemberRemoteTokensParams`). */
const idlUpdate = (mint: PublicKey, u: MemberRemoteTokensUpdate) => ({
  mint,
  remove: u.remove.map((c) => new BN(c.toString())),
  set: u.set.map((e) => ({
    remoteChainSelectors: e.chains.map((c) => new BN(c.toString())),
    token: { address: e.token },
    decimals: e.decimals,
  })),
  rentReceiver: u.rentReceiver ?? null,
  uniform:
    u.uniform.kind === 'keep'
      ? { keep: {} }
      : u.uniform.kind === 'clear'
        ? { clear: {} }
        : { set: { token: { address: u.uniform.token }, decimals: u.uniform.decimals } },
})

/**
 * `update_member_remote_tokens` for one member: `GroupMembers` (no approver) and the remaining
 * `[State, GroupMember (w), rent receiver (w)]` (the update's new receiver when it carries one,
 * else the member's `rentReceiver`); the signer's grants are appended by the write
 * base. No group `ProviderConfig` is passed, as `set_member_remote_tokens` passes none: the token
 * owner's removals are then judged strictly while the group has a remote-token source.
 * @internal
 */
export function updateMemberRemoteTokensInstruction(
  client: ReturnType<typeof createPoolGroupProgram>,
  ref: ParsedPoolGroupRef,
  authority: PublicKey,
  member: { mint: PublicKey; state: PublicKey; rentReceiver: PublicKey },
  update: MemberRemoteTokensUpdate,
): Promise<TransactionInstruction> {
  return client.methods
    .updateMemberRemoteTokens(idlUpdate(member.mint, update))
    .accountsStrict({
      group: ref.group,
      groupRegistry: poolGroupPdas.groupRegistry(ref.program, ref.group),
      groupApprover: null,
      authority,
      systemProgram: SystemProgram.programId,
      ...eventAccounts(ref.program),
    })
    .remainingAccounts([
      meta(member.state, false),
      meta(poolGroupPdas.groupMember(ref.program, member.mint), true),
      meta(update.rentReceiver ?? member.rentReceiver, true),
    ])
    .instruction()
}

/** A decoded `MemberRemoteToken` list (IDL form) as section entries. */
function entriesOfData(v: unknown): MemberSectionEntry[] {
  return (Array.isArray(v) ? v : []).map((t: unknown) => {
    const token = field(t, 'token', 'address')
    const chains = field(t, 'remoteChainSelectors')
    return {
      chains: (Array.isArray(chains) ? chains : []).map((c: unknown) => bigField(c) ?? 0n),
      token: Buffer.from(token instanceof Uint8Array ? token : []),
      decimals: Number(field(t, 'decimals') ?? 0),
    }
  })
}

/**
 * The update a decoded `update_member_remote_tokens` carries (a proposal's), with its mint.
 * @internal
 */
export function decodedMemberUpdate(data: unknown): {
  mint: PublicKey | undefined
  update: MemberRemoteTokensUpdate
} {
  const params = field(data, 'params')
  const mint = field(params, 'mint')
  const uniform = field(params, 'uniform')
  const set = field(uniform, 'set')
  const receiver = field(params, 'rentReceiver')
  return {
    mint: mint instanceof PublicKey ? mint : undefined,
    update: {
      ...(receiver instanceof PublicKey && { rentReceiver: receiver }),
      remove: (() => {
        const r = field(params, 'remove')
        return (Array.isArray(r) ? r : []).map((c: unknown) => bigField(c) ?? 0n)
      })(),
      set: entriesOfData(field(params, 'set')),
      uniform:
        set !== undefined
          ? {
              kind: 'set',
              token: (() => {
                const t = field(set, 'token', 'address')
                return Buffer.from(t instanceof Uint8Array ? t : [])
              })(),
              decimals: Number(field(set, 'decimals') ?? 0),
            }
          : field(uniform, 'clear') !== undefined
            ? { kind: 'clear' }
            : { kind: 'keep' },
    },
  }
}

/** A decoded `set_member_remote_tokens` / `join_group` list's uniform entry, if any. @internal */
export function uniformOfData(v: unknown): { token: Buffer; decimals: number } | null {
  const u = entriesOfData(v).find((e) => !e.chains.length && e.token.length > 0)
  return u ? { token: u.token, decimals: u.decimals } : null
}

/**
 * Whether `update` already holds on `section` (it landed, or changes nothing): every chain it
 * removes is unlisted, every chain it sets has that token and decimals (or is excluded), and the
 * uniform entry is as it sets or clears it.
 */
function alreadyHolds(
  section: readonly MemberSectionEntry[],
  update: MemberRemoteTokensUpdate,
): boolean {
  const m = meaningOf(section)
  const u = update.uniform
  return (
    update.remove.every((c) => !m.chains.has(c)) &&
    update.set.every((e) =>
      e.chains.every((c) => {
        const t = m.chains.get(c)
        return !!t && t.token.equals(e.token) && t.decimals === e.decimals
      }),
    ) &&
    (u.kind === 'keep' ||
      (u.kind === 'clear'
        ? !m.uniform
        : !!m.uniform && m.uniform.token.equals(u.token) && m.uniform.decimals === u.decimals))
  )
}

/**
 * The section after a proposal's updates, replayed on the member's current section (in order),
 * from the first one that does not already hold on it (review 43 m-8: a batch re-checked after its
 * first transactions landed replays only the rest; replaying a landed removal would be refused).
 * @throws {@link CCTParamsInvalidError} if the program would refuse one of them on the current
 *   state (the proposal is stale)
 * @internal
 */
export function replayMemberUpdates(
  operation: string,
  mint: string,
  section: readonly MemberSectionEntry[],
  updates: readonly MemberRemoteTokensUpdate[],
): MemberSectionEntry[] {
  let now = [...section]
  let first = 0
  while (first < updates.length && alreadyHolds(now, updates[first]!)) first++
  for (const [i, u] of updates.entries()) {
    if (i < first) continue
    const out = simulateMemberRemoteTokensUpdate(now, u)
    if (!out.ok)
      throw new CCTParamsInvalidError(
        operation,
        'transactions',
        `update ${i} of ${mint} is refused on the member's current list (${out.error}): ${out.reason}`,
      )
    now = out.section
  }
  return now
}

/**
 * The CU each stored chain costs an update, by the program's per-chain loops at f00a2e9 (the same
 * at 9aa10b7: fix round 1 sized the re-check's buffer only) (`base-token-pool/src/member_section.rs`): up to three binary searches over the update's `drop`
 * list (`plan_update` for every stored chain `:541-545`; then `survivors_of` for a lifted target
 * `:603-608`, or `execute_update`'s survivor count and, for an entry that changes or moves, its copy
 * loop `:698-718`), each a chain read and `ceil(log2(drop + 1))` steps at 24 CU; one 8-byte copy or
 * push (40 CU); and `validate_section`'s push, sort and pairwise check `:782-790` (250 CU: the
 * measured validation, 62k CU at 256 chains, `41-implementation-2i-d.md` §4.3, counted per chain).
 * At least ~430 CU per chain (one chain dropped), ~1k at a 256-chain `drop` (review 43 M-1).
 * @internal
 */
export function updateChainCu(dropLength: number): number {
  const steps = Math.ceil(Math.log2(dropLength + 1))
  return 3 * (24 + 24 * steps) + 40 + 250
}

/**
 * The CU an update needs beyond its simulation, which runs on the list as it is before the write's
 * earlier updates land: per entry they added, the program walks the stored entries several times
 * (~1.1k CU each at 256 entries) and searches a merge target per `set` entry (~16k CU per entry at
 * 256 stored entries: ~64 CU per stored entry); per chain they added, {@link updateChainCu}.
 * Measured at f00a2e9 (`41-implementation-2i-d.md` §4.3: 67k / 258k / 497k CU for 13 `set` entries
 * at 21 / 125 / 255 stored entries, ~1.84k CU per entry; 298k for one entry at 256), each term
 * rounded up; the per-chain term is priced from the loops, since every measured entry held one
 * chain (review 43 M-1).
 * @internal
 */
export function updateComputeExtra(
  before: readonly MemberSectionEntry[],
  now: readonly MemberSectionEntry[],
  update: MemberRemoteTokensUpdate,
): number {
  const chains = (s: readonly MemberSectionEntry[]) => s.reduce((n, e) => n + e.chains.length, 0)
  const entries = Math.max(0, now.length - before.length)
  const listed = Math.max(0, chains(now) - chains(before))
  const drop = update.remove.length + update.set.reduce((n, e) => n + e.chains.length, 0)
  return Math.ceil(entries * (1_150 + 64 * update.set.length) + listed * updateChainCu(drop))
}

/**
 * The items of one member's list change as `update_member_remote_tokens` chunks (2i-d), each as
 * large as one transaction fits with its postlude (the lanes it closes or creates paused), in plan
 * order. Every chunk is valid on its own against the current list (it is simulated before the
 * earlier ones land) and the plan ends at `target` exactly ({@link planMemberRemoteTokensUpdates}).
 * A later chunk whose simulation plus {@link updateComputeExtra} passes 1.4M CU is planned again
 * with chunks half its length (review 43 n-3). A new rent receiver (`member.newRentReceiver`) rides
 * in the last chunk, or is a receiver-only update ({@link planMemberRemoteTokensUpdates}).
 * @param postludeOf - The instructions a chunk's transaction carries after the update (for the
 *   chains its steps touch).
 * @throws {@link CCTParamsInvalidError} (`budget`) if one chain's change does not fit a transaction
 * @internal
 */
export async function memberUpdateItems(
  operation: string,
  chain: SolanaChain,
  parsed: StagedPoolGroupWrite<ParsedPoolGroupWrite>,
  member: {
    mint: PublicKey
    state: PublicKey
    rentReceiver: PublicKey
    /** The member's new rent receiver, if the write changes it (token owner only). */
    newRentReceiver?: PublicKey
    section: readonly MemberSectionEntry[]
  },
  target: MemberRemoteTokensMeaning,
  build: (update: MemberRemoteTokensUpdate) => Promise<TransactionInstruction>,
  postludeOf: (steps: readonly MemberUpdateStep[]) => Promise<{
    instructions: TransactionInstruction[]
    createdPdas?: PublicKey[]
  }>,
  signerRoles: PoolGroupPackItem['signerRoles'],
): Promise<PoolGroupPackItem[]> {
  const checks = await oneTransactionChecks({
    operation,
    chain,
    payer: parsed.payer,
    items: [],
    ...(parsed.budget && { budget: parsed.budget }),
    ...(parsed.durableNonces && { durableNonces: parsed.durableNonces }),
  })
  const itemOf = async (
    update: MemberRemoteTokensUpdate,
    steps: readonly MemberUpdateStep[],
  ): Promise<PoolGroupPackItem> => {
    const post = await postludeOf(steps)
    return {
      tokenAddresses: [member.mint.toBase58()],
      instructions: attachRoleGrants(parsed.program, parsed.signerGrants, [
        await build(update),
        ...post.instructions,
      ]),
      ...(post.createdPdas?.length && { createdPdas: post.createdPdas }),
      ...(signerRoles && { signerRoles }),
    }
  }
  // review 43 n-3: a later chunk's simulation (before the earlier ones land) plus its extra must
  // fit a transaction, or the packer refuses it alone: such a plan is redone with shorter chunks
  let cap = Number.POSITIVE_INFINITY
  for (;;) {
    const chunks = await planMemberRemoteTokensUpdates(
      operation,
      member.section,
      target,
      async (update, steps) => steps.length <= cap && checks.fits([await itemOf(update, steps)]),
      member.newRentReceiver ? { rentReceiver: member.newRentReceiver } : {},
    )
    let now: readonly MemberSectionEntry[] = member.section
    const items: PoolGroupPackItem[] = []
    let heavy: MemberUpdateChunk | undefined
    for (const c of chunks) {
      const extra = updateComputeExtra(member.section, now, c.update)
      const item = {
        ...(await itemOf(c.update, c.steps)),
        ...(extra > 0 && { computeExtra: extra }),
      }
      if (extra > 0 && (await checks.tooHeavy([item]))) {
        heavy = c
        break
      }
      items.push(item)
      now = c.section
    }
    if (!heavy) return items
    // a lone step that does not fit is the packer's refusal (with its figures)
    if (heavy.steps.length <= 1) return [...items, ...(await rest(chunks, heavy, now))]
    cap = Math.ceil(heavy.steps.length / 2)
  }

  /** The items from `heavy` on, unchecked (the packer names the one it refuses). */
  async function rest(
    chunks: readonly MemberUpdateChunk[],
    heavy: MemberUpdateChunk,
    from: readonly MemberSectionEntry[],
  ): Promise<PoolGroupPackItem[]> {
    let now = from
    const out: PoolGroupPackItem[] = []
    for (const c of chunks.slice(chunks.indexOf(heavy))) {
      const extra = updateComputeExtra(member.section, now, c.update)
      out.push({ ...(await itemOf(c.update, c.steps)), ...(extra > 0 && { computeExtra: extra }) })
      now = c.section
    }
    return out
  }
}
