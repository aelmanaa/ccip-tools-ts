/**
 * A hook's sender allowlist, and how two hooks' lists differ: the hook swap's precondition
 * (spec:1502-1506), shared by the migration and the security-record guard.
 *
 * @packageDocumentation
 */

import { ZeroAddress, getAddress, id, isError } from 'ethers'

import type { EVMChain } from '../../../evm/index.ts'
import { resultToObject } from '../../../evm/types.ts'
import { multiTokenPoolHooksContract } from '../multi-token-pool/contracts.ts'

/** The selector of `SenderNotAllowed(address)`, the hooks' one allowlist denial. */
const SENDER_NOT_ALLOWED = id('SenderNotAllowed(address)').slice(0, 10)

/** A hook's allowlist: its flag, its members, and whether it refuses a sender in neither list. @internal */
export type HooksAllowlist = {
  enabled: boolean
  members: string[]
  /** `checkAllowList(stranger)` reverted: the stranger is refused. */
  refusesStranger: boolean
}

/**
 * Reads `hooks`' allowlist at `blockTag` (latest when omitted), probing `checkAllowList` with
 * `stranger`: probe every compared hook with the same sender. Only a `SenderNotAllowed` revert is a
 * refusal (spec:1505); any other revert, and a transport error, propagates (the guard fails closed).
 * @internal
 */
export async function readHooksAllowlist(
  chain: EVMChain,
  hooks: string,
  stranger: string,
  blockTag?: number,
): Promise<HooksAllowlist> {
  const contract = multiTokenPoolHooksContract(chain, hooks)
  const at = blockTag === undefined ? {} : { blockTag }
  const [enabled, members, refusesStranger] = await Promise.all([
    contract.getAllowListEnabled(at),
    contract.getAllowList(at).then((l) => l.map((a) => getAddress(resultToObject(a)))),
    contract.checkAllowList(stranger, at).then(
      () => false,
      (err: unknown) => {
        // only SenderNotAllowed is a denial (spec:1505); any other revert gives no answer
        if (isError(err, 'CALL_EXCEPTION') && err.data?.startsWith(SENDER_NOT_ALLOWED)) return true
        throw err
      },
    ),
  ])
  return { enabled, members, refusesStranger }
}

/**
 * How `next` differs from `prev` as a sender gate (spec:1502-1506): the flag, the member sets, and
 * the decision on one sender in neither list. `null` is no hook: a disabled, empty list that takes
 * every sender. Empty: they gate alike.
 * @internal
 */
export function allowlistDifferences(
  prev: HooksAllowlist | null,
  next: HooksAllowlist | null,
): string[] {
  const open: HooksAllowlist = { enabled: false, members: [], refusesStranger: false }
  const [a, b] = [prev ?? open, next ?? open]
  const named = (l: readonly string[]) =>
    new Set(l.map((m) => getAddress(m)).filter((m) => m !== ZeroAddress))
  const [was, now] = [named(a.members), named(b.members)]
  const out: string[] = []
  if (a.enabled !== b.enabled)
    out.push(
      `the allowlist goes ${a.enabled ? 'enabled' : 'disabled'} → ${b.enabled ? 'enabled' : 'disabled'}`,
    )
  const removed = [...was].filter((m) => !now.has(m))
  const added = [...now].filter((m) => !was.has(m))
  if (removed.length) out.push(`members removed: ${removed.join(', ')}`)
  if (added.length) out.push(`members added: ${added.join(', ')}`)
  if (a.refusesStranger !== b.refusesStranger)
    out.push(
      `a sender in neither list is ${a.refusesStranger ? 'refused' : 'taken'} → ${b.refusesStranger ? 'refused' : 'taken'}`,
    )
  return out
}
