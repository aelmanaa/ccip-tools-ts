/**
 * The test policy engine at its local id (the 2i gate's validator, note 40): the `Rules` account
 * builders of `test-policy-engine.ts` for program `5rqi9z…` (built at `8047eab`: rules version 2,
 * `RulesExt.post_fee_cap`), `set_ext` and `reassign`, and two transaction helpers the security
 * suite uses to land or refuse SDK-built instructions it mutates. Test-only.
 */

import {
  type Connection,
  type Keypair,
  type TransactionInstruction,
  PublicKey,
  SystemProgram,
  TransactionInstruction as Ix,
  TransactionMessage,
  VersionedTransaction,
} from '@solana/web3.js'
import BN from 'bn.js'

import { sizedCoder } from '../../../../solana/coder.ts'
import type { UnsignedSolanaTx } from '../../../../solana/types.ts'
import { anchorLogError } from '../../../../solana/utils.ts'
import { LOCAL_PROGRAMS } from './local-2i.ts'
import { IDL } from './test-policy-engine-idl.ts'

export const LOCAL_ENGINE = new PublicKey(LOCAL_PROGRAMS.testPolicyEngine)
const coder = sizedCoder(IDL)

/** `RulesSettings`. */
export type LocalRulesSettings = {
  denied?: PublicKey[]
  amountCap?: bigint
  refuseAttach?: boolean
  failDetach?: boolean
  poolProgram: PublicKey
  group: PublicKey
  volumeCap?: bigint
}

/** `RulesExt` (2i, with 2i-c `postFeeCap`). */
export type LocalRulesExt = {
  scopedLatch?: boolean
  blocked?: Uint8Array[]
  listAnswerOverride?: Uint8Array | null
  postFeeCap?: bigint
  /** `get_remote_token`'s return data, as is (note 45, provider source). */
  remoteTokenAnswer?: Uint8Array | null
}

const settingsArg = (s: LocalRulesSettings) => ({
  denied: s.denied ?? [],
  amountCap: new BN(String(s.amountCap ?? 0n)),
  refuseAttach: s.refuseAttach ?? false,
  failDetach: s.failDetach ?? false,
  poolProgram: s.poolProgram,
  group: s.group,
  volumeCap: new BN(String(s.volumeCap ?? 0n)),
})

/** The rules PDA `[b"rules", rulesId]`. */
export const localRulesAddress = (rulesId: PublicKey): PublicKey =>
  PublicKey.findProgramAddressSync([Buffer.from('rules'), rulesId.toBuffer()], LOCAL_ENGINE)[0]

export function localInitRulesIx(admin: PublicKey, rulesId: PublicKey, s: LocalRulesSettings) {
  return new Ix({
    programId: LOCAL_ENGINE,
    keys: [
      { pubkey: localRulesAddress(rulesId), isSigner: false, isWritable: true },
      { pubkey: admin, isSigner: true, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: coder.instruction.encode('initRules', { params: { rulesId, settings: settingsArg(s) } }),
  })
}

export function localSetExtIx(admin: PublicKey, rules: PublicKey, ext: LocalRulesExt) {
  return new Ix({
    programId: LOCAL_ENGINE,
    keys: [
      { pubkey: rules, isSigner: false, isWritable: true },
      { pubkey: admin, isSigner: true, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: coder.instruction.encode('setExt', {
      ext: {
        scopedLatch: ext.scopedLatch ?? false,
        remoteTokenAnswer: ext.remoteTokenAnswer ? Buffer.from(ext.remoteTokenAnswer) : null,
        uidAnswer: null,
        blocked: (ext.blocked ?? []).map((b) => Buffer.from(b)),
        listAnswerOverride: ext.listAnswerOverride ? Buffer.from(ext.listAnswerOverride) : null,
        postFeeCap: new BN(String(ext.postFeeCap ?? 0n)),
      },
    }),
  })
}

/** `reassign`: hands the rules account to `newOwner` (a list handed to another program). */
export function localReassignIx(admin: PublicKey, rules: PublicKey, newOwner: PublicKey) {
  return new Ix({
    programId: LOCAL_ENGINE,
    keys: [
      { pubkey: rules, isSigner: false, isWritable: true },
      { pubkey: admin, isSigner: true, isWritable: false },
    ],
    data: coder.instruction.encode('reassign', { newOwner }),
  })
}

/** Decodes a rules account's `ext` (the scoped latch and the post-fee cap). */
export function decodeRulesExt(data: Buffer): {
  scopedLatch: boolean
  postFeeCap: bigint
  version: number
} {
  const rules = coder.accounts.decode<{
    version: number
    ext: { scopedLatch: boolean; postFeeCap: BN }
  }>('rules', data)
  return {
    version: rules.version,
    scopedLatch: rules.ext.scopedLatch,
    postFeeCap: BigInt(rules.ext.postFeeCap.toString()),
  }
}

/** Sends `instructions` (v0, with `tables`), signed by `signers` (the first pays). */
export async function sendIxs(
  connection: Connection,
  instructions: TransactionInstruction[],
  signers: Keypair[],
  tables: UnsignedSolanaTx['lookupTables'] = [],
): Promise<{ ok: true; signature: string } | { ok: false; error: string; logs: string[] }> {
  const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash('confirmed')
  const message = new TransactionMessage({
    payerKey: signers[0]!.publicKey,
    recentBlockhash: blockhash,
    instructions,
  }).compileToV0Message(tables)
  const tx = new VersionedTransaction(message)
  tx.sign(signers)
  // simulate first: the refusal's logs are the evidence; then send for real when it passes
  const sim = await connection.simulateTransaction(tx, { sigVerify: true, commitment: 'confirmed' })
  if (sim.value.err) {
    const logs = sim.value.logs ?? []
    return { ok: false, error: anchorLogError(logs)?.name ?? JSON.stringify(sim.value.err), logs }
  }
  const signature = await connection.sendTransaction(tx, { skipPreflight: true })
  const res = await connection.confirmTransaction(
    { signature, blockhash, lastValidBlockHeight },
    'confirmed',
  )
  if (res.value.err) throw new Error(`landed with an error: ${JSON.stringify(res.value.err)}`)
  return { ok: true, signature }
}

/** Lands an SDK unsigned transaction (compute budget included) with `signers`. */
export const sendUnsigned = (connection: Connection, tx: UnsignedSolanaTx, signers: Keypair[]) =>
  sendIxs(connection, tx.instructions, signers, tx.lookupTables ?? [])

/** Every account key of an unsigned transaction's instructions. */
export const keysOf = (tx: UnsignedSolanaTx) =>
  new Set(tx.instructions.flatMap((ix) => ix.keys.map((k) => k.pubkey.toBase58())))
