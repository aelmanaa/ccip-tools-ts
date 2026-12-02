/**
 * `toSafeTransactions`: turns the ready steps a Safe must sign into MultiSend batches. Ready steps
 * commute (the ready-step rule), so batching and the order within a batch do not change the result.
 *
 * @packageDocumentation
 */

import { dataLength, getAddress } from 'ethers'

import { CCTParamsInvalidError } from '../../../errors.ts'
import { MULTI_TOKEN_POOL_GAS_MARGIN_PERCENT } from '../write-operation.ts'
import type { GenerateMultiTokenPoolPlanResult } from './types.ts'

/** One Safe MultiSend call. `operation` is `0` (call). */
export type SafeTransactionCall = {
  /** The target. */
  to: string
  /** Wei sent, as a decimal string. */
  value: string
  /** Calldata. */
  data: string
  /** `0`: a call (never a delegatecall). */
  operation: 0
}

/** Params of {@link toSafeTransactions}. */
export type ToSafeTransactionsParams = {
  /** The ready steps of a `generateUnsigned…` result. */
  ready: GenerateMultiTokenPoolPlanResult<string>['ready']
  /** The Safe that will execute; only steps whose `signer.address` is this Safe go into batches. */
  safe: string
  /** Gas cap per MultiSend, from each call's estimate; defaults to 10,000,000. */
  maxGasPerBatch?: bigint
  /** Calldata cap of one batch, in MultiSend-packed bytes; defaults to 120,000. */
  maxBytesPerBatch?: number
  /**
   * Gas of the Safe's own execution per batch; defaults to 100,000 (a 1-of-1 Safe measured about
   * 50,000). Raise it for a Safe with many owners: each signature check adds gas.
   */
  batchOverheadGas?: bigint
}

/** One MultiSend batch: its calls and the step ids it carries. */
export type SafeTransactionBatch = {
  /** Step ids, for `pendingStepHashes` and rejections. */
  stepIds: string[]
  /** The calls, in step order. */
  calls: SafeTransactionCall[]
  /** The estimated gas of the batch: its calls' estimates, MultiSend's dispatch and the Safe execution. */
  gas: bigint
  /**
   * The gas limit to sign with: `gas` plus the MTTP write margin (20%). Never use `gas` itself as a
   * limit: an estimate has no headroom.
   */
  gasLimit: bigint
}

/** Result of {@link toSafeTransactions}. */
export type ToSafeTransactionsResult = {
  /** MultiSend batches, each one Safe transaction (one approval round). */
  batches: SafeTransactionBatch[]
  /** Ready steps for other actors, left out so one foreign call cannot revert an atomic batch. */
  otherActorSteps: SafeOtherActorSteps[]
}

/** Ready steps of one other actor, which a Safe batch never carries. */
export type SafeOtherActorSteps = {
  /** The actor (`undefined` when no actor is known for the steps). */
  address: string | undefined
  /** Its step ids. */
  stepIds: string[]
}

/** Default gas cap of one MultiSend batch. */
export const DEFAULT_SAFE_BATCH_GAS = 10_000_000n
/**
 * What a batch costs on top of its calls' own estimates: the Safe's `execTransaction` (signature
 * check, nonce, events) and the MultiSend dispatch; measured on a Sepolia fork at about 50k for a
 * 1-of-1 Safe 1.4.1, so 100k leaves room for more owners.
 */
export const SAFE_BATCH_OVERHEAD_GAS = 100_000n
/** MultiSend's dispatch per call (decode, delegate frame). */
export const MULTISEND_CALL_OVERHEAD_GAS = 5_000n
/** Default calldata cap of one MultiSend batch: under Ethereum's 128 KB transaction size limit. */
export const DEFAULT_SAFE_BATCH_BYTES = 120_000

/**
 * Pure helper: the ready steps the Safe signs, as MultiSend batches under `maxGasPerBatch` (each
 * step's `estimate.gas`, taken at build time) and `maxBytesPerBatch` (a call above a cap gets a
 * batch of its own); steps of other actors are listed, never batched.
 * @throws {@link CCTParamsInvalidError} for a deploy step: deploys are EOA `CREATE` and belong to the
 *   `deployer` actor, never a Safe batch
 */
export function toSafeTransactions({
  ready,
  safe,
  maxGasPerBatch = DEFAULT_SAFE_BATCH_GAS,
  maxBytesPerBatch = DEFAULT_SAFE_BATCH_BYTES,
  batchOverheadGas = SAFE_BATCH_OVERHEAD_GAS,
}: ToSafeTransactionsParams): ToSafeTransactionsResult {
  const owner = getAddress(safe)
  const batches: SafeTransactionBatch[] = []
  const others = new Map<string | undefined, string[]>()
  let open: SafeTransactionBatch | undefined
  let openBytes = 0
  for (const { step, transaction } of ready) {
    const signer = step.signer.address && getAddress(step.signer.address)
    if (signer !== owner) {
      others.set(signer, [...(others.get(signer) ?? []), step.id])
      continue
    }
    const calls = transaction.transactions.map((tx): SafeTransactionCall => {
      if (!tx.to)
        throw new CCTParamsInvalidError(
          'toSafeTransactions',
          'ready',
          `step ${step.id} deploys a contract: a deploy is an EOA CREATE for the deployer, never a Safe batch`,
        )
      return {
        to: getAddress(tx.to as string),
        value: String(tx.value ?? 0),
        data: String(tx.data),
        operation: 0,
      }
    })
    // the step's estimate, else each call's own limit: never a guess (PX-E1: a 1M guess left a
    // live round at 91% of its limit)
    const unlimited = transaction.transactions.findIndex((tx) => tx.gasLimit == null)
    if (step.estimate?.gas == null && unlimited >= 0)
      throw new CCTParamsInvalidError(
        'toSafeTransactions',
        'ready',
        `step ${step.id} call ${unlimited} has no gasLimit and the step no estimate, so the batch cannot be sized: it was built without sender, or its estimate failed (an RPC error, or a call that reverts as built). Build it with sender set to the Safe (${owner}), retrying a transient RPC failure`,
      )
    const gas =
      MULTISEND_CALL_OVERHEAD_GAS * BigInt(calls.length) +
      (step.estimate?.gas ??
        transaction.transactions.reduce((sum, tx) => sum + BigInt(tx.gasLimit!), 0n))
    // MultiSend packs each call as operation (1) + to (20) + value (32) + length (32) + data
    const bytes = calls.reduce((n, c) => n + 85 + dataLength(c.data), 0)
    if (!open || open.gas + gas > maxGasPerBatch || openBytes + bytes > maxBytesPerBatch) {
      open = { stepIds: [], calls: [], gas: batchOverheadGas, gasLimit: 0n }
      batches.push(open)
      openBytes = 0
    }
    open.stepIds.push(step.id)
    open.calls.push(...calls)
    open.gas += gas
    openBytes += bytes
  }
  for (const b of batches) b.gasLimit = (b.gas * MULTI_TOKEN_POOL_GAS_MARGIN_PERCENT) / 100n
  return {
    batches,
    otherActorSteps: [...others].map(([address, stepIds]) => ({ address, stepIds })),
  }
}
