/**
 * A member's remote-token section and `update_member_remote_tokens` (2i-d), offline: the program's
 * update semantics as a pure simulator, and the planner that splits a list change into update
 * chunks.
 *
 * Program of record: chainlink-ccip-solana 9aa10b7 (branch `solana-groups-2i-d`, fix rounds 1-2),
 * `base-token-pool/src/member_section.rs`: `check_update_shape` (the shape refusals and their
 * order), `plan_update` (the merge targets, the not-listed and cap refusals, the appended
 * entries), `execute_update` (the compaction and byte order), `validate_section` (the re-check),
 * `owner_transition_ok` / `owner_uniform_ok` (the token owner's gate); and
 * `burnmint-token-pool/src/instructions/groups/members.rs` `update_member_remote_tokens` (the
 * refusal order: shape, not listed, cap, signer, the rent receiver's signer, the rent receiver
 * account; a rent-receiver-only update skips the shape).
 *
 * The section is the Borsh `Vec<MemberRemoteToken>` at offset 114 of a `GroupMember`: an explicit
 * entry has chains and a token, the exclusion entry chains and an empty token (decimals 0), the
 * uniform entry a token and no chain. The simulator works on the decoded entries in their stored
 * order, so its result is the section the program writes, byte for byte
 * ({@link encodeMemberSection}).
 *
 * @packageDocumentation
 */

import { Buffer } from 'buffer'

import type { PublicKey } from '@solana/web3.js'

import { CCTParamsInvalidError } from '../../errors.ts'

/** `MAX_MEMBER_REMOTE_CHAINS` from 2i b2 (`btp/groups.rs`). @internal */
export const MAX_MEMBER_REMOTE_CHAINS = 256
/** `MAX_REMOTE_ADDRESS_LEN` (`btp/groups.rs`). */
const MAX_REMOTE_ADDRESS_LEN = 64

/** One stored entry, as decoded (its chains in stored order). @internal */
export type MemberSectionEntry = { chains: bigint[]; token: Buffer; decimals: number }

/** `UniformUpdate`: the uniform entry kept, replaced (or added), or dropped. @internal */
export type MemberUniformUpdate =
  | { kind: 'keep' }
  | { kind: 'set'; token: Buffer; decimals: number }
  | { kind: 'clear' }

/** `UpdateMemberRemoteTokensParams` without the mint. @internal */
export type MemberRemoteTokensUpdate = {
  remove: bigint[]
  set: MemberSectionEntry[]
  /**
   * A new rent receiver for the member (the token owner only; the update's rent receiver account
   * must be it). Alone (nothing removed or set, `keep`) it is a receiver-only update.
   */
  rentReceiver?: PublicKey
  uniform: MemberUniformUpdate
}

/** Whether `u` only changes the rent receiver (the program's `receiver_only`). @internal */
export const isReceiverOnlyUpdate = (u: MemberRemoteTokensUpdate): boolean =>
  !!u.rentReceiver && !u.remove.length && !u.set.length && u.uniform.kind === 'keep'

/** The refusals the simulator models, by program error name. @internal */
export type MemberUpdateRefusal =
  | 'InvalidInputs'
  | 'InvalidMemberRemoteTokens'
  | 'MemberRemoteChainNotListed'
  | 'Unauthorized'
  | 'InvalidRentReceiver'

/** The simulator's answer. @internal */
export type MemberUpdateOutcome =
  | {
      ok: true
      /** The section after the update, in stored order. */
      section: MemberSectionEntry[]
      /** The event's `chain_count` (explicit and excluded chains). */
      chainCount: number
      /** The event's `entry_count` (every entry). */
      entryCount: number
    }
  | { ok: false; error: MemberUpdateRefusal; reason: string }

/** A chain's state (`ChainState`). */
type ChainState =
  | { kind: 'unlisted' }
  | { kind: 'excluded' }
  | { kind: 'explicit'; token: Buffer; decimals: number }

const isExclusion = (e: MemberSectionEntry) => e.token.length === 0
const isUniform = (e: MemberSectionEntry) => e.chains.length === 0 && e.token.length > 0
const isExplicit = (e: MemberSectionEntry) => e.chains.length > 0 && e.token.length > 0
/** A usable token: non-empty, not all zero, at most 64 bytes (`usable`). */
const usable = (token: Buffer) =>
  token.length > 0 && token.length <= MAX_REMOTE_ADDRESS_LEN && token.some((b) => b !== 0)

/** The Borsh size of one entry (`MemberRemoteToken::space`). @internal */
export const memberEntryLen = (e: MemberSectionEntry): number =>
  4 + 8 * e.chains.length + 4 + e.token.length + 1

/** The section's encoded length (the `u32` count and every entry). @internal */
export const memberSectionLen = (section: readonly MemberSectionEntry[]): number =>
  4 + section.reduce((n, e) => n + memberEntryLen(e), 0)

/** The section's bytes (`encode_section`). @internal */
export function encodeMemberSection(section: readonly MemberSectionEntry[]): Buffer {
  const out = Buffer.alloc(memberSectionLen(section))
  let at = out.writeUInt32LE(section.length, 0)
  for (const e of section) {
    at = out.writeUInt32LE(e.chains.length, at)
    for (const c of e.chains) at = out.writeBigUInt64LE(c, at)
    at = out.writeUInt32LE(e.token.length, at)
    at += e.token.copy(out, at)
    at = out.writeUInt8(e.decimals, at)
  }
  return out
}

/**
 * `validate_section` (= `validate_member_remote_tokens`): every entry explicit with a usable token,
 * the uniform entry (at most one) or the exclusion entry (at most one, decimals 0); chains non-zero
 * and listed once; at most 256 chains.
 * @returns why the section is invalid, or `undefined`
 * @internal
 */
export function invalidMemberSection(section: readonly MemberSectionEntry[]): string | undefined {
  let uniform = 0
  let exclusion = 0
  const listed: bigint[] = []
  for (const e of section) {
    if (e.token.length > 0) {
      if (e.chains.length === 0) uniform++
      if (!usable(e.token)) return 'a token is empty, all zero or longer than 64 bytes'
    } else if (e.chains.length > 0) {
      exclusion++
      if (e.decimals !== 0) return 'the exclusion entry has decimals other than 0'
    } else return 'an entry has neither chains nor a token'
    if (uniform > 1) return 'two uniform entries'
    if (exclusion > 1) return 'two exclusion entries'
    if (listed.length + e.chains.length > MAX_MEMBER_REMOTE_CHAINS)
      return `more than ${MAX_MEMBER_REMOTE_CHAINS} chains`
    listed.push(...e.chains)
  }
  const sorted = [...listed].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  if (sorted[0] === 0n) return 'chain 0'
  for (let i = 1; i < sorted.length; i++)
    if (sorted[i] === sorted[i - 1]) return `chain ${sorted[i]} is listed twice`
  return undefined
}

const stateIn = (section: readonly MemberSectionEntry[], chain: bigint): ChainState => {
  const e = section.find((x) => x.chains.includes(chain))
  if (!e) return { kind: 'unlisted' }
  return isExclusion(e)
    ? { kind: 'excluded' }
    : { kind: 'explicit', token: e.token, decimals: e.decimals }
}

const sameState = (a: ChainState, b: ChainState) =>
  a.kind === b.kind &&
  (a.kind !== 'explicit' ||
    (b.kind === 'explicit' && a.token.equals(b.token) && a.decimals === b.decimals))

/**
 * `owner_transition_ok`: unchanged, or into the exclusion (the owner's opt-out); an explicit chain
 * unlisted only under `MemberList`; anything else refused.
 */
function ownerTransitionOk(old: ChainState, next: ChainState, memberList: boolean): boolean {
  if (sameState(old, next)) return true
  if (next.kind === 'excluded') return true
  if (old.kind === 'excluded') return false
  if (next.kind === 'explicit') return false
  return old.kind === 'explicit' ? memberList : true
}

const refuse = (error: MemberUpdateRefusal, reason: string): MemberUpdateOutcome => ({
  ok: false,
  error,
  reason,
})

/**
 * `check_update_shape`: the refusals that need no account, in the program's order. Returns the
 * sorted `drop` list (`remove` and every `set` chain).
 */
function checkShape(u: MemberRemoteTokensUpdate): MemberUpdateOutcome | bigint[] {
  // fix round 1 (SDK review r4 m-3): a receiver-only update is not an empty update; the shape is
  // not checked (members.rs `receiver_only`)
  if (isReceiverOnlyUpdate(u)) return []
  if (!u.remove.length && !u.set.length && u.uniform.kind === 'keep')
    return refuse('InvalidInputs', 'the update changes nothing')
  const invalid = (reason: string) => refuse('InvalidMemberRemoteTokens', reason)
  for (const [i, e] of u.set.entries()) {
    if (!e.chains.length) return invalid(`set[${i}] lists no chain`)
    if (e.token.length === 0) {
      if (e.decimals !== 0) return invalid(`set[${i}] (an exclusion) has decimals other than 0`)
    } else if (!usable(e.token)) return invalid(`set[${i}] has an unusable token`)
    const repeated = u.set
      .slice(0, i)
      .some((seen) =>
        e.token.length === 0
          ? seen.token.length === 0
          : seen.token.equals(e.token) && seen.decimals === e.decimals,
      )
    if (repeated)
      return invalid(
        e.token.length === 0
          ? `set[${i}] is a second exclusion entry`
          : `set[${i}] repeats an earlier entry's token and decimals`,
      )
  }
  if (u.uniform.kind === 'set' && !usable(u.uniform.token))
    return invalid('the uniform token is empty, all zero or longer than 64 bytes')
  const drop = [...u.remove, ...u.set.flatMap((e) => e.chains)].sort((a, b) =>
    a < b ? -1 : a > b ? 1 : 0,
  )
  if (drop[0] === 0n) return invalid('chain 0')
  for (let i = 1; i < drop.length; i++)
    if (drop[i] === drop[i - 1]) return invalid(`chain ${drop[i]} appears twice in the update`)
  return drop
}

/**
 * `update_member_remote_tokens` on `section`, offline: the shape refusals (none for a
 * receiver-only update), then a removed chain not listed (`MemberRemoteChainNotListed`), then the
 * cap (`InvalidMemberRemoteTokens`), then, with `owner`, the token owner's gate (`Unauthorized`; a
 * role holder passes it), then, with `tokenOwner: false`, a new rent receiver (`Unauthorized`), then, with `rentReceiverAccount`, the passed rent receiver account against the
 * receiver after the update (`InvalidRentReceiver`), then the re-validation.
 * On success the section is the program's, entry for entry and byte for byte: untouched entries
 * keep their place (chains removed in place, an emptied explicit or exclusion entry deleted); then
 * appended, each explicit `set` entry (the surviving chains of its merge target, the first old
 * explicit entry with the same token and decimals, never the uniform entry, then its own chains),
 * the exclusion entry (its old survivors, then the new chains) when the update sets one, and the
 * new uniform entry.
 *
 * Not modelled: the account checks before the shape (approver, accounts, `State`, member, mint).
 * @param opts - `owner`: the signer is the token owner holding no role (its gate applies);
 *   `tokenOwner`: whether the signer is the token owner, which a new rent receiver needs (`owner`
 *   implies it; omitted, the receiver's signer is not checked); `rentReceiverAccount`: the
 *   member's current receiver and the account passed (omitted, not checked).
 * @internal
 */
export function simulateMemberRemoteTokensUpdate(
  section: readonly MemberSectionEntry[],
  update: MemberRemoteTokensUpdate,
  opts: {
    owner?: { memberList: boolean }
    tokenOwner?: boolean
    rentReceiverAccount?: { current: PublicKey; passed: PublicKey }
  } = {},
): MemberUpdateOutcome {
  const shape = checkShape(update)
  if (!Array.isArray(shape)) return shape
  const drop = new Set(shape)
  const newExclusion = update.set.find((e) => e.token.length === 0)
  const dropUniform = update.uniform.kind !== 'keep'
  const targets: (MemberSectionEntry | undefined)[] = update.set.map(() => undefined)
  const lifted = new Set<MemberSectionEntry>()
  let oldExclusion: MemberSectionEntry | undefined
  let oldUniform: MemberSectionEntry | undefined
  const listedChains = new Set<bigint>()
  let listed = 0
  for (const e of section) {
    listed += e.chains.length
    for (const c of e.chains) listedChains.add(c)
    if (isUniform(e) && !oldUniform) oldUniform = e
    if (isExclusion(e) && e.chains.length > 0 && !oldExclusion) {
      oldExclusion = e
      if (newExclusion) lifted.add(e)
    }
    if (isExplicit(e)) {
      const i = update.set.findIndex(
        (w, j) => !targets[j] && w.decimals === e.decimals && w.token.equals(e.token),
      )
      if (i >= 0) {
        targets[i] = e
        lifted.add(e)
      }
    }
  }
  for (const c of update.remove)
    if (!listedChains.has(c))
      return refuse('MemberRemoteChainNotListed', `chain ${c} is not listed`)
  const added = shape.filter((c) => !listedChains.has(c)).length
  const chainCount = listed - update.remove.length + added
  if (chainCount > MAX_MEMBER_REMOTE_CHAINS)
    return refuse(
      'InvalidMemberRemoteTokens',
      `the member would list ${chainCount} chains, above ${MAX_MEMBER_REMOTE_CHAINS}`,
    )
  if (opts.owner) {
    const memberList = opts.owner.memberList
    for (const c of update.remove)
      if (!ownerTransitionOk(stateIn(section, c), { kind: 'unlisted' }, memberList))
        return refuse('Unauthorized', `the token owner may not unlist chain ${c} here`)
    for (const e of update.set)
      for (const c of e.chains) {
        const next: ChainState =
          e.token.length === 0
            ? { kind: 'excluded' }
            : { kind: 'explicit', token: e.token, decimals: e.decimals }
        if (!ownerTransitionOk(stateIn(section, c), next, memberList))
          return refuse('Unauthorized', `the token owner may not change chain ${c} this way`)
      }
    const u = update.uniform
    if (
      u.kind === 'set' &&
      !(oldUniform && oldUniform.token.equals(u.token) && oldUniform.decimals === u.decimals)
    )
      return refuse('Unauthorized', 'the token owner may not set a new uniform entry')
  }
  // as `set`: only the token owner changes the rent receiver; the account passed must be the
  // receiver after the update (`require_rent_receiver`, on every update)
  if (update.rentReceiver && (opts.tokenOwner ?? (opts.owner ? true : undefined)) === false)
    return refuse('Unauthorized', 'only the token owner sets a new rent receiver')
  const account = opts.rentReceiverAccount
  if (account && !account.passed.equals(update.rentReceiver ?? account.current))
    return refuse(
      'InvalidRentReceiver',
      `the rent receiver account ${account.passed.toBase58()} is not the member's receiver after the update`,
    )
  const survivors = (e: MemberSectionEntry | undefined) =>
    e ? e.chains.filter((c) => !drop.has(c)) : []
  const out: MemberSectionEntry[] = []
  for (const e of section) {
    if (lifted.has(e)) continue
    if (e.chains.length === 0) {
      if (dropUniform && isUniform(e)) continue
      out.push(e)
      continue
    }
    const kept = survivors(e)
    if (kept.length) out.push({ chains: kept, token: e.token, decimals: e.decimals })
  }
  for (const [i, e] of update.set.entries()) {
    if (e.token.length === 0) continue
    out.push({
      chains: [...survivors(targets[i]), ...e.chains],
      token: e.token,
      decimals: e.decimals,
    })
  }
  if (newExclusion)
    out.push({
      chains: [...survivors(oldExclusion), ...newExclusion.chains],
      token: Buffer.alloc(0),
      decimals: 0,
    })
  if (update.uniform.kind === 'set')
    out.push({ chains: [], token: update.uniform.token, decimals: update.uniform.decimals })
  const invalid = invalidMemberSection(out)
  if (invalid) return refuse('InvalidMemberRemoteTokens', `the result is invalid: ${invalid}`)
  return { ok: true, section: out, chainCount, entryCount: out.length }
}

/** A member's list by meaning: per chain its token (empty: excluded), and the uniform entry. @internal */
export type MemberRemoteTokensMeaning = {
  chains: Map<bigint, { token: Buffer; decimals: number }>
  uniform: { token: Buffer; decimals: number } | null
}

/** The meaning of a section (order-insensitive: what every reader resolves). @internal */
export function meaningOf(section: readonly MemberSectionEntry[]): MemberRemoteTokensMeaning {
  const chains = new Map<bigint, { token: Buffer; decimals: number }>()
  let uniform: MemberRemoteTokensMeaning['uniform'] = null
  for (const e of section) {
    if (isUniform(e) && !uniform) uniform = { token: e.token, decimals: e.decimals }
    for (const c of e.chains) chains.set(c, { token: e.token, decimals: e.decimals })
  }
  return { chains, uniform }
}

/** Whether two meanings are equal: every chain's token bytes and decimals, and the uniform entry. @internal */
export function sameMeaning(a: MemberRemoteTokensMeaning, b: MemberRemoteTokensMeaning): boolean {
  if (a.chains.size !== b.chains.size) return false
  for (const [c, t] of a.chains) {
    const o = b.chains.get(c)
    if (!o || !o.token.equals(t.token) || o.decimals !== t.decimals) return false
  }
  if (!a.uniform || !b.uniform) return !a.uniform && !b.uniform
  return a.uniform.token.equals(b.uniform.token) && a.uniform.decimals === b.uniform.decimals
}

/**
 * One atomic step of a list change: one chain's new state, one chain dropped, or the uniform
 * entry's change. A plan never splits a step over two updates (design review m7).
 * @internal
 */
export type MemberUpdateStep =
  | { kind: 'set'; chain: bigint; token: Buffer; decimals: number }
  | { kind: 'remove'; chain: bigint }
  | { kind: 'uniform'; update: Exclude<MemberUniformUpdate, { kind: 'keep' }> }

const keyOf = (token: Buffer, decimals: number) => `${token.toString('hex')}:${decimals}`

/**
 * The steps from `before` to `target`: a new or replaced uniform entry first (one step: a single
 * `set`, never a clear then a set; it makes no chain unwanted), the set steps grouped by token and
 * decimals (one update entry carries all chains of an address; explicit groups first, in the
 * target's order, then the exclusions), a dropped uniform entry, then the removals. Chains whose
 * state does not change get no step.
 * @internal
 */
export function memberUpdateSteps(
  before: readonly MemberSectionEntry[],
  target: MemberRemoteTokensMeaning,
): MemberUpdateStep[] {
  const now = meaningOf(before)
  const groups = new Map<string, MemberUpdateStep[]>()
  for (const [chain, t] of target.chains) {
    const old = now.chains.get(chain)
    if (old && old.token.equals(t.token) && old.decimals === t.decimals) continue
    const k = keyOf(t.token, t.decimals)
    const g = groups.get(k) ?? []
    g.push({ kind: 'set', chain, token: t.token, decimals: t.decimals })
    groups.set(k, g)
  }
  const explicit = [...groups.entries()].filter(([k]) => !k.startsWith(':'))
  const exclusions = groups.get(keyOf(Buffer.alloc(0), 0)) ?? []
  const steps: MemberUpdateStep[] = []
  const u = target.uniform
  const o = now.uniform
  // review 43 m-1: setting or replacing the uniform entry never makes a chain unwanted, so it goes
  // first: no removal (pulled forward by the cap) lands before the uniform that serves its chain
  if (u && !(o && o.token.equals(u.token) && o.decimals === u.decimals))
    steps.push({ kind: 'uniform', update: { kind: 'set', token: u.token, decimals: u.decimals } })
  steps.push(...explicit.flatMap(([, g]) => g), ...exclusions)
  if (!u && o) steps.push({ kind: 'uniform', update: { kind: 'clear' } })
  for (const chain of now.chains.keys())
    if (!target.chains.has(chain)) steps.push({ kind: 'remove', chain })
  return steps
}

/**
 * The update of a run of steps: the removals (in step order), one `set` entry per token and
 * decimals (in first-step order), one exclusion entry, the uniform change, and `rentReceiver` when
 * given.
 * @internal
 */
export function memberUpdateOf(
  steps: readonly MemberUpdateStep[],
  rentReceiver?: PublicKey,
): MemberRemoteTokensUpdate {
  const remove: bigint[] = []
  const entries = new Map<string, MemberSectionEntry>()
  let uniform: MemberUniformUpdate = { kind: 'keep' }
  for (const s of steps) {
    if (s.kind === 'remove') remove.push(s.chain)
    else if (s.kind === 'uniform') uniform = s.update
    else {
      const k = keyOf(s.token, s.decimals)
      const e = entries.get(k) ?? { chains: [], token: s.token, decimals: s.decimals }
      e.chains.push(s.chain)
      entries.set(k, e)
    }
  }
  // the exclusion entry after the explicit ones (as the program appends them)
  const set = [...entries.values()].sort((a, b) => Number(isExclusion(a)) - Number(isExclusion(b)))
  return { remove, set, ...(rentReceiver && { rentReceiver }), uniform }
}

/**
 * How many chains a run of steps lists that `listed` does not (a set step on an unlisted chain).
 */
const addedBy = (steps: readonly MemberUpdateStep[], listed: ReadonlySet<bigint>) =>
  steps.filter((s) => s.kind === 'set' && !listed.has(s.chain)).length
const removedBy = (steps: readonly MemberUpdateStep[]) =>
  steps.filter((s) => s.kind === 'remove').length

/** One update of a plan, with the section it leaves. @internal */
export type MemberUpdateChunk = {
  steps: MemberUpdateStep[]
  update: MemberRemoteTokensUpdate
  /** The section after this update (and every earlier one). */
  section: MemberSectionEntry[]
}

/**
 * Splits the change from `before` to `target` into updates, each as large as `fits` accepts (the
 * caller compiles the transaction). Rules (design §12, review m7):
 * - each chain's change is in exactly one update, and the uniform change is one step;
 * - the set steps come first, grouped by address; the removals last, except that an update whose
 *   new chains would take the member above the cap carries, in the same update, as many removals as
 *   it needs (the program applies them first): so every update stays valid on its own against
 *   `before` (its simulation before the earlier ones land) and after the earlier ones;
 * - every update is replayed by {@link simulateMemberRemoteTokensUpdate}, and the last section must
 *   mean `target` exactly;
 * - a new rent receiver rides in the **last** update (or is a receiver-only update of its own when
 *   it does not fit there, or when the list does not change). The program checks the passed rent
 *   receiver account against the member's receiver on every update (`require_rent_receiver`), and
 *   every update is simulated before the earlier ones land: so every earlier update passes the
 *   current receiver, and the last one passes the new one as both its param and its account, each
 *   valid on the current account. A partial run leaves the receiver unchanged, and running the
 *   write again re-plans the rest with it.
 * @param operation - The write, for errors.
 * @param fits - Whether an update (with the steps it carries) fits one transaction.
 * @param opts - `rentReceiver`: the member's new rent receiver.
 * @returns the updates (none when nothing changes)
 * @throws {@link CCTParamsInvalidError} (`budget`) if one step alone does not fit (`fits` refuses
 *   a single-step update); (`upsert`) if the replay disagrees with `target` (an SDK defect)
 * @internal
 */
export async function planMemberRemoteTokensUpdates(
  operation: string,
  before: readonly MemberSectionEntry[],
  target: MemberRemoteTokensMeaning,
  fits: (update: MemberRemoteTokensUpdate, steps: readonly MemberUpdateStep[]) => Promise<boolean>,
  opts: { rentReceiver?: PublicKey } = {},
): Promise<MemberUpdateChunk[]> {
  const steps = memberUpdateSteps(before, target)
  const removals = steps.filter((s) => s.kind === 'remove')
  const others = steps.filter((s) => s.kind !== 'remove')
  const listedBefore = new Set(meaningOf(before).chains.keys())
  let count = listedBefore.size
  // review 43 n-4: the update also carries the removals the cap pulls in with the step
  const tooBig = (step: MemberUpdateStep, steps: readonly MemberUpdateStep[] = [step]) => {
    const pulled = steps.filter((s) => s !== step && s.kind === 'remove').length
    return new CCTParamsInvalidError(
      operation,
      'budget',
      `one update_member_remote_tokens with only ${describeStep(step)}${pulled ? ` and the ${pulled} removal(s) the ${MAX_MEMBER_REMOTE_CHAINS}-chain cap needs with it` : ''} does not fit a transaction`,
    )
  }
  const defect = (reason: string) =>
    new CCTParamsInvalidError(operation, 'upsert', `${reason} (an SDK defect)`)
  const runs: MemberUpdateStep[][] = []
  let run: MemberUpdateStep[] = []
  let pending = [...removals]
  // the removals `next` needs to stay within the cap from `count`
  const withRoom = (next: MemberUpdateStep[]) => {
    const over = count + addedBy(next, listedBefore) - removedBy(next) - MAX_MEMBER_REMOTE_CHAINS
    const free = pending.filter((s) => !next.includes(s))
    return over > 0 ? [...next, ...free.slice(0, over)] : next
  }
  let refused: MemberUpdateStep[] = []
  const accept = async (next: MemberUpdateStep[]) => {
    const steps = withRoom(next)
    if (await fits(memberUpdateOf(steps), steps)) return steps
    refused = steps
    return undefined
  }
  const close = () => {
    if (!run.length) return
    count += addedBy(run, listedBefore) - removedBy(run)
    const used = new Set(run.filter((s) => s.kind === 'remove'))
    pending = pending.filter((s) => !used.has(s))
    runs.push(run)
    run = []
  }
  for (const step of others) {
    const next = await accept([...run, step])
    if (next) {
      run = next
      continue
    }
    close()
    const alone = await accept([step])
    if (!alone) throw tooBig(step, refused)
    run = alone
  }
  // the removals left go last: with the last set update when they fit it, then on their own
  for (const step of [...pending]) {
    if (run.includes(step)) continue
    const next = [...run, step]
    if (await fits(memberUpdateOf(next), next)) {
      run = next
      continue
    }
    close()
    if (!(await fits(memberUpdateOf([step]), [step]))) throw tooBig(step)
    run = [step]
  }
  // the rent receiver rides in the last update, else alone after it (see above)
  const receiver = opts.rentReceiver
  const rides = !!receiver && run.length > 0 && (await fits(memberUpdateOf(run, receiver), run))
  close()
  if (receiver && !rides) {
    if (!(await fits(memberUpdateOf([], receiver), [])))
      throw new CCTParamsInvalidError(
        operation,
        'budget',
        'one update_member_remote_tokens with only the new rent receiver does not fit a transaction',
      )
    runs.push([])
  }
  const receiverAt = receiver ? runs.length - 1 : -1
  const chunks: MemberUpdateChunk[] = []
  let section = [...before]
  for (const [i, r] of runs.entries()) {
    const update = memberUpdateOf(r, i === receiverAt ? receiver : undefined)
    const out = simulateMemberRemoteTokensUpdate(section, update)
    if (!out.ok) throw defect(`a planned update is refused (${out.error}): ${out.reason}`)
    // review m7 / the cap rule: each update is valid on its own against `before`, too
    const alone = simulateMemberRemoteTokensUpdate(before, update)
    if (!alone.ok)
      throw defect(`a planned update is refused before the earlier ones land (${alone.error})`)
    section = out.section
    chunks.push({ steps: r, update, section })
  }
  if (!sameMeaning(meaningOf(section), target))
    throw defect('the planned updates do not leave the requested list')
  return chunks
}

const describeStep = (s: MemberUpdateStep) =>
  s.kind === 'uniform'
    ? `the uniform entry's ${s.update.kind}`
    : `chain ${s.chain} (${s.kind === 'remove' ? 'removed' : 'set'})`
