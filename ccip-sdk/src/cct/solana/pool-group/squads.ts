/**
 * The Squads v4 export of pool-group writes (design §6.5): pure converters from transactions built
 * with `budget.executor: 'squads-v4'` to what `vaultTransactionCreate` and Squads batches take. No
 * Squads dependency, as the existing CCT Squads path: the caller proposes with `@sqds/multisig`, or
 * serializes with `serializeUnsignedTx` (payer = the vault) for the Squads app's transaction builder.
 *
 * @packageDocumentation
 */

import { PublicKey } from '@solana/web3.js'

import { CCTParamsInvalidError } from '../../errors.ts'
import type { MultiTokenPoolSnapshot } from '../../multi-token-pool.ts'
import { hasComputeBudget } from './packer.ts'
import type {
  PoolGroupSquadsTransaction,
  PoolGroupUnsignedTx,
  ToPoolGroupSquadsBatchParams,
  ToPoolGroupSquadsBatchResult,
} from './write-types.ts'

const OPERATION = 'toPoolGroupSquadsTransaction'
/** Default inner transactions per Squads batch. */
export const DEFAULT_SQUADS_BATCH_TRANSACTIONS = 20

/** The first inner signer that is not the vault, if any. */
function otherSigner(unsigned: PoolGroupUnsignedTx, vault: string): string | undefined {
  for (const ix of unsigned.instructions)
    for (const k of ix.keys)
      if (k.isSigner && k.pubkey.toBase58() !== vault) return k.pubkey.toBase58()
  return undefined
}

/**
 * The payer of a transaction another key runs (a crank paid by `crankPayer`, the lookup-table
 * step), if any: a payer other than the vault, and no inner instruction the vault signs. A
 * transaction the vault signs with another payer is a build mistake, refused by
 * {@link squadsRefusal} (review S8f m4).
 */
function otherPayer(unsigned: PoolGroupUnsignedTx, vault: string): string | undefined {
  const payer = unsigned.requiredSigners.find((s) => s.role === 'payer')?.address
  if (payer === undefined || payer === vault) return undefined
  const vaultSigns = unsigned.instructions.some((ix) =>
    ix.keys.some((k) => k.isSigner && k.pubkey.toBase58() === vault),
  )
  return vaultSigns ? undefined : payer
}

/** Why a transaction cannot go into a Squads vault message, or `undefined`. */
function squadsRefusal(unsigned: PoolGroupUnsignedTx, vault: string): string | undefined {
  if (unsigned.outerInstructions === undefined || hasComputeBudget(unsigned.instructions))
    return "it was not built for Squads: build it with budget.executor 'squads-v4'"
  const payer = unsigned.requiredSigners.find((s) => s.role === 'payer')?.address
  if (payer !== vault)
    return `it was built with payer ${payer ?? 'none'}, not the vault: build it with payer set to the vault, which pays inner rent`
  if (unsigned.durableNonce)
    return 'it carries a durable nonce, which a vault message cannot advance'
  const other = otherSigner(unsigned, vault)
  if (other)
    return `instruction signer ${other} is not the vault: inside a vault message only the vault signs (and pays inner rent)`
  return undefined
}

/**
 * Converts a pool-group transaction built for `'squads-v4'` into what Squads' `vaultTransactionCreate`
 * takes: the inner instructions, the resolved lookup tables, the CU estimate for the outer execute,
 * the signers (all the vault) and the snapshot to store with the proposal.
 * @param unsigned - A transaction of a pool-group op, built with `budget.executor: 'squads-v4'`.
 * @param vault - The Squads vault (the transaction's payer and only inner signer).
 * @param snapshot - The op's snapshot, to store with the proposal.
 * @param stepId - The ready step it belongs to (set by `toPoolGroupSquadsBatch`).
 * @returns The Squads transaction data.
 * @throws {@link CCTParamsInvalidError} if the transaction was not built for `'squads-v4'` with the
 *   vault as payer, carries a nonce, or any inner instruction has a signer other than the vault (a crank or lookup-table payer,
 *   a second vault)
 * @example
 * ```ts
 * // `transactions` and `snapshot` from a pool-group write's generateUnsigned form, built with
 * // payer: vault and budget: { executor: 'squads-v4' }
 * const squads = toPoolGroupSquadsTransaction(transactions[0]!, vault, snapshot)
 * ```
 */
export function toPoolGroupSquadsTransaction(
  unsigned: PoolGroupUnsignedTx,
  vault: string,
  snapshot?: MultiTokenPoolSnapshot,
  stepId?: string,
): PoolGroupSquadsTransaction {
  let vaultKey
  try {
    vaultKey = new PublicKey(vault).toBase58()
  } catch {
    throw new CCTParamsInvalidError(OPERATION, 'vault', 'must be a Solana address')
  }
  const refused = squadsRefusal(unsigned, vaultKey)
  if (refused) throw new CCTParamsInvalidError(OPERATION, 'unsigned', refused)
  const lookupTables = unsigned.lookupTables ?? []
  return {
    instructions: unsigned.instructions,
    lookupTables,
    lookupTableAddresses: lookupTables.map((t) => t.key.toBase58()),
    computeUnitLimit: unsigned.computeUnitLimit,
    computeUnitPrice: unsigned.computeUnitPrice,
    requiredSigners: [{ address: vaultKey, role: 'payer' }],
    tokenAddresses: unsigned.tokenAddresses,
    ...(snapshot && { snapshot }),
    ...(stepId !== undefined && { stepId }),
  }
}

/**
 * Groups the vault-signed ready steps into Squads v4 batches, so a vault-owned onboarding needs one
 * approval round per batch, not one per transaction. A step's transactions stay together and in
 * order (a step is never split: its transactions may depend on each other, and Squads may execute
 * two batches in either order). Ready steps commute: the planners' `selectReady` never puts two
 * steps that write the same account in one wave, except joins, which all append to the group
 * registry. A join's snapshot seals the registry's next index only when a listed chain runs its
 * driven lanes over a subset (admission by index), and the onboarding planner never lists a running
 * chain in a join (a live chain's lanes come from the paused-creation step), so its joins land in
 * any order without a stale re-check. Steps are packed first fit, largest first, and
 * the batches of one wave are independent: propose and approve them in the same round, so rounds =
 * waves. A wave
 * of T vault transactions in steps of at most `max` takes at least ceil(T / max) batches (30
 * joins pack into 25 transactions, so 2 batches whatever the split). Steps
 * that need any other signer come back in `otherActorSteps`, grouped by that signer.
 * @param params - The ready steps, the vault, the batch size and the steps' snapshots.
 * @returns The batches and the steps for other actors.
 * @throws {@link CCTParamsInvalidError} if the vault or batch size is invalid, a step was not built for
 *   `'squads-v4'`, or a step alone has more transactions than a batch takes
 * @example
 * ```ts
 * // `ready` from a planner's generateUnsigned form, built with payer: vault and
 * // solana: { budget: { executor: 'squads-v4' } }
 * const { batches, otherActorSteps } = toPoolGroupSquadsBatch({
 *   ready: ready.map(({ step, transactions }) => ({ id: step.id, transactions })),
 *   vault,
 * })
 * for (const b of batches) await proposeSquadsBatch(b.transactions)
 * ```
 */
export function toPoolGroupSquadsBatch(
  params: ToPoolGroupSquadsBatchParams,
): ToPoolGroupSquadsBatchResult {
  const operation = 'toPoolGroupSquadsBatch'
  const max = params.maxTransactionsPerBatch ?? DEFAULT_SQUADS_BATCH_TRANSACTIONS
  if (!Number.isInteger(max) || max <= 0)
    throw new CCTParamsInvalidError(
      operation,
      'maxTransactionsPerBatch',
      'must be a positive integer',
    )
  let vault
  try {
    vault = new PublicKey(params.vault).toBase58()
  } catch {
    throw new CCTParamsInvalidError(operation, 'vault', 'must be a Solana address')
  }
  const others = new Map<string | undefined, string[]>()
  const vaultSteps: { index: number; step: (typeof params.ready)[number] }[] = []
  for (const [i, step] of params.ready.entries()) {
    // a step another key pays or signs (a crank paid by crankPayer, a lookup table) is that key's
    const other = step.transactions
      .map((tx) => otherPayer(tx, vault) ?? otherSigner(tx, vault))
      .find((s) => s !== undefined)
    if (other !== undefined) {
      others.set(other, [...(others.get(other) ?? []), step.id])
      continue
    }
    for (const [j, tx] of step.transactions.entries()) {
      const refused = squadsRefusal(tx, vault)
      if (refused)
        throw new CCTParamsInvalidError(operation, `ready[${i}].transactions[${j}]`, refused)
    }
    if (step.transactions.length > max)
      throw new CCTParamsInvalidError(
        operation,
        `ready[${i}]`,
        `step ${step.id} has ${step.transactions.length} transactions, more than a batch of ${max} takes`,
      )
    vaultSteps.push({ index: i, step })
  }
  // first fit, largest step first (ready steps commute): fewer batches than filling in order when
  // steps differ in size (live P7: 7 + 12 + 6 joins); each batch keeps the ready order inside
  const bins: { size: number; members: typeof vaultSteps }[] = []
  for (const entry of [...vaultSteps].sort(
    (a, b) => b.step.transactions.length - a.step.transactions.length || a.index - b.index,
  )) {
    const n = entry.step.transactions.length
    const bin = bins.find((b) => b.size + n <= max)
    if (bin) {
      bin.size += n
      bin.members.push(entry)
    } else bins.push({ size: n, members: [entry] })
  }
  const batches: ToPoolGroupSquadsBatchResult['batches'] = bins
    .map((b) => [...b.members].sort((x, y) => x.index - y.index))
    .sort((a, b) => a[0]!.index - b[0]!.index)
    .map((members) => ({
      stepIds: members.map(({ step }) => step.id),
      transactions: members.flatMap(({ step }) =>
        step.transactions.map((tx) =>
          toPoolGroupSquadsTransaction(tx, vault, params.snapshots?.[step.id], step.id),
        ),
      ),
    }))
  return {
    batches,
    otherActorSteps: [...others].map(([address, stepIds]) => ({ address, stepIds })),
  }
}
