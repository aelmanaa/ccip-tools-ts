/**
 * Gate 40 (lanes suite): lands an unsigned SDK transaction as built, without the execute path's
 * re-check, to put the program's own verdict next to the SDK's (a stale build, or a build made in a
 * state the SDK then refuses). Test-only.
 */

import { type Keypair, TransactionMessage, VersionedTransaction } from '@solana/web3.js'

import { anchorLogError } from '../../../../solana/utils.ts'
import type { PoolGroupUnsignedTx } from '../write-types.ts'
import type { Local2i } from './local-2i.ts'

/** Sends `tx` signed by `signers` (the first pays): `ok`, or the program error the logs name. */
export async function landRaw(
  local: Local2i,
  tx: PoolGroupUnsignedTx,
  signers: Keypair[],
): Promise<string> {
  const { blockhash, lastValidBlockHeight } = await local.connection.getLatestBlockhash('confirmed')
  const message = new TransactionMessage({
    payerKey: signers[0]!.publicKey,
    recentBlockhash: blockhash,
    instructions: tx.instructions,
  }).compileToV0Message(tx.lookupTables ?? [])
  const vtx = new VersionedTransaction(message)
  vtx.sign(signers)
  try {
    const sig = await local.connection.sendTransaction(vtx, { skipPreflight: false })
    const res = await local.connection.confirmTransaction(
      { signature: sig, blockhash, lastValidBlockHeight },
      'confirmed',
    )
    return res.value.err ? JSON.stringify(res.value.err) : 'ok'
  } catch (err) {
    const logs = (err as { logs?: string[] }).logs ?? null
    const named = anchorLogError(logs)
    return named ? named.name : `error: ${err instanceof Error ? err.message : String(err)}`
  }
}
