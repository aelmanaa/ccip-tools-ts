/**
 * Final SDK fork rerun (note 45): lands the transactions an SDK write planned, one at a time, and
 * records each one's compute: re-simulated at 1.4M CU on the state the planner saw (before any of
 * them lands, as the packer simulates them), the limit the SDK placed, and the CU consumed when it
 * landed. A landed CU above its limit cannot happen (the transaction fails `exceeded CUs meter`),
 * so a failed landing is reported with its logs. Test-only.
 */

import {
  type Keypair,
  type PublicKey,
  ComputeBudgetProgram,
  TransactionMessage,
  VersionedTransaction,
} from '@solana/web3.js'

import { anchorLogError } from '../../../../solana/utils.ts'
import { poolGroupsCoder } from '../accounts.ts'
import { decodePoolGroupEvents } from '../events.ts'
import type { PoolGroupUnsignedTx } from '../write-types.ts'
import type { Local2i } from './local-2i.ts'

/** One landed transaction's compute. */
export type CuRow = {
  tag: string
  tx: number
  /** Re-simulated CU on the starting state (the planner's state), at a 1.4M limit. */
  simulated: number | string
  /** The limit the SDK placed. */
  limit: number
  /** `limit - ceil(1.1 × simulated)`: the extra the SDK added (the whole-set floor shows here too). */
  extra: number | null
  landed: number
  /** `limit - landed`. */
  margin: number
  signature: string
}

const isBudget = (ix: { programId: PublicKey }) =>
  ix.programId.equals(ComputeBudgetProgram.programId)

function compile(
  payer: PublicKey,
  blockhash: string,
  tx: PoolGroupUnsignedTx,
  limit?: number,
): VersionedTransaction {
  const instructions =
    limit === undefined
      ? tx.instructions
      : [
          ComputeBudgetProgram.setComputeUnitLimit({ units: limit }),
          ...tx.instructions.filter((i) => !isBudget(i)),
        ]
  const message = new TransactionMessage({
    payerKey: payer,
    recentBlockhash: blockhash,
    instructions,
  }).compileToV0Message(tx.lookupTables ?? [])
  return new VersionedTransaction(message)
}

const signWith = (v: VersionedTransaction, signers: Keypair[]) => {
  const needed = new Set(
    v.message.staticAccountKeys
      .slice(0, v.message.header.numRequiredSignatures)
      .map((k) => k.toBase58()),
  )
  v.sign(signers.filter((s) => needed.has(s.publicKey.toBase58())))
}

/** Simulates `tx` at 1.4M CU (signature check off): units, or the error name. */
export async function simulateAtMax(
  local: Local2i,
  tx: PoolGroupUnsignedTx,
  payer: PublicKey,
): Promise<{ units: number; error?: string; logs: string[] }> {
  const { blockhash } = await local.connection.getLatestBlockhash('confirmed')
  const v = compile(payer, blockhash, tx, 1_400_000)
  const sim = await local.connection.simulateTransaction(v, {
    sigVerify: false,
    replaceRecentBlockhash: true,
    commitment: 'confirmed',
  })
  const logs = sim.value.logs ?? []
  return {
    units: sim.value.unitsConsumed ?? 0,
    ...(sim.value.err && {
      error: anchorLogError(logs)?.name ?? JSON.stringify(sim.value.err),
    }),
    logs,
  }
}

/** Lands one transaction as built; returns its signature, consumed CU and logs, or throws. */
export async function landOne(
  local: Local2i,
  tx: PoolGroupUnsignedTx,
  signers: Keypair[],
): Promise<{ signature: string; landed: number; logs: string[]; slot: number }> {
  const { blockhash, lastValidBlockHeight } = await local.connection.getLatestBlockhash('confirmed')
  const v = compile(signers[0]!.publicKey, blockhash, tx)
  signWith(v, signers)
  const signature = await local.connection.sendTransaction(v, { skipPreflight: true })
  await local.connection.confirmTransaction(
    { signature, blockhash, lastValidBlockHeight },
    'confirmed',
  )
  // the transaction as landed (the RPC may index it a moment after the confirmation)
  let got = null
  for (let i = 0; i < 40 && !got; i++) {
    got = await local.connection.getTransaction(signature, {
      commitment: 'confirmed',
      maxSupportedTransactionVersion: 0,
    })
    if (!got) await new Promise((r) => setTimeout(r, 250))
  }
  if (!got) throw new Error(`transaction ${signature} not found after its confirmation`)
  const logs = got.meta?.logMessages ?? []
  if (got.meta?.err)
    throw new Error(
      `landed with ${anchorLogError(logs)?.name ?? JSON.stringify(got.meta.err)} (CU ${got.meta.computeUnitsConsumed}): ${logs
        .filter((l) => /Error|exceeded|consumed|failed/i.test(l))
        .slice(-4)
        .join(' | ')}`,
    )
  // reads right after a confirmation can be served from an older bank: wait until the confirmed
  // slot passes the landed one, so the next read sees the transaction's writes
  for (let i = 0; i < 200 && (await local.connection.getSlot('confirmed')) <= got.slot; i++)
    await new Promise((r) => setTimeout(r, 100))
  return { signature, landed: got.meta?.computeUnitsConsumed ?? 0, logs, slot: got.slot }
}

/**
 * Re-simulates every planned transaction on the current state (before any lands), then lands them
 * in order. `afterEach` runs after each landing (per-chunk checks).
 */
export async function landRecorded(
  local: Local2i,
  tag: string,
  txs: PoolGroupUnsignedTx[],
  signers: Keypair[],
  afterEach?: (i: number, signature: string) => Promise<void>,
): Promise<CuRow[]> {
  const payer = signers[0]!.publicKey
  const sims = []
  for (const [i, t] of txs.entries()) {
    const s = await simulateAtMax(local, t, payer)
    if (s.error)
      console.log(
        `CU-SIM ${tag} tx ${i} refused ${s.error}: ${s.logs
          .filter((l) => /Error|failed|exceeded/i.test(l))
          .slice(-3)
          .join(' | ')}`,
      )
    sims.push(s)
  }
  const rows: CuRow[] = []
  for (const [i, t] of txs.entries()) {
    // fix round 3 (fork F-1): a refused landing names its transaction, with the rows before it
    // already printed
    let sent
    try {
      sent = await landOne(local, t, signers)
    } catch (err) {
      const s = sims[i]!
      console.log(
        `CU-REFUSED ${tag} tx ${i} of ${txs.length}: simulated ${s.error ? `refused ${s.error}` : s.units}, limit ${t.computeUnitLimit}: ${err instanceof Error ? err.message : String(err)}`.slice(
          0,
          1_200,
        ),
      )
      throw new Error(
        `${tag}: transaction ${i} of ${txs.length}: ${err instanceof Error ? err.message : String(err)}`,
        { cause: err },
      )
    }
    const { signature, landed, logs } = sent
    if (process.env.CU_DEBUG)
      console.log(
        `CU-DEBUG ${tag} tx ${i} ${signature.slice(0, 10)}: ${logs
          .filter((l) => /Instruction:|Program log: [A-Z]|success|failed/.test(l))
          .join(' | ')
          .slice(0, 1200)}`,
      )
    const s = sims[i]!
    const simulated = s.error ? `refused ${s.error}` : s.units
    rows.push({
      tag,
      tx: i,
      simulated,
      limit: t.computeUnitLimit,
      extra: typeof simulated === 'number' ? t.computeUnitLimit - Math.ceil(simulated * 1.1) : null,
      landed,
      margin: t.computeUnitLimit - landed,
      signature,
    })
    // each row as it lands, so a later refusal leaves them in the log
    console.log(`CU ${JSON.stringify({ ...rows.at(-1), signature: undefined })}`)
    await afterEach?.(i, signature)
  }
  return rows
}

/** The pool-group events of a landed transaction. */
export async function eventsOf(local: Local2i, signature: string) {
  const tx = await local.chain.getTransaction(signature)
  return decodePoolGroupEvents(tx, local.pool)
}

/** The pool program's decoded instructions of a planned transaction (name and data). */
export function poolInstructions(local: Local2i, tx: PoolGroupUnsignedTx) {
  return tx.instructions
    .filter((i) => i.programId.equals(local.pool))
    .map((i) => ({ ix: i, decoded: poolGroupsCoder.instruction.decode(Buffer.from(i.data)) }))
}
