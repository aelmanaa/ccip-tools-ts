/**
 * Helpers of the 2i gate's fenced-group suite (note 40, items 23-31, F-1, F-4-F-8, F-12): real
 * chain selectors for 256-chain groups, signing and sending an unsigned SDK transaction as built
 * (to land a stale one, or one with an instruction left out), and the record lookup tables the
 * SDK's follow-ups maintain.
 */

import {
  type AddressLookupTableAccount,
  type Connection,
  type Keypair,
  type TransactionInstruction,
  PublicKey,
  TransactionMessage,
  VersionedTransaction,
} from '@solana/web3.js'

import SELECTORS from '../../../../selectors.ts'
import { anchorLogError } from '../../../../solana/utils.ts'
import { laneFamilyOf } from '../../../remote-address.ts'
import type { PoolGroupFollowUp } from '../write-types.ts'
import { cctOf } from './local-2i-group.ts'
import { type Local2i, LOCAL_PROGRAMS, wallet } from './local-2i.ts'

/**
 * `n` distinct real EVM selectors the SDK resolves (in its selector table order), never `exclude`:
 * each must resolve through the SDK's own `laneFamilyOf` (an entry without a name, as chain id
 * 1338's, is no known chain to the address parser; round 1 picked those).
 */
export function evmSelectors(n: number, exclude: bigint[]): bigint[] {
  const out: bigint[] = []
  for (const { selector } of Object.values(SELECTORS))
    if (laneFamilyOf(selector) === 'EVM' && !exclude.includes(selector) && !out.includes(selector))
      out.push(selector)
  if (out.length < n) throw new Error(`only ${out.length} EVM selectors`)
  return out.slice(0, n)
}

/** The outcome of sending instructions as built: `{ ok, sig }` or the program error name. */
export async function sendRaw(
  connection: Connection,
  instructions: TransactionInstruction[],
  signers: Keypair[],
  lookupTables: AddressLookupTableAccount[] = [],
): Promise<
  { ok: true; sig: string; logs: string[] } | { ok: false; error: string; logs: string[] }
> {
  const { blockhash } = await connection.getLatestBlockhash('confirmed')
  const message = new TransactionMessage({
    payerKey: signers[0]!.publicKey,
    recentBlockhash: blockhash,
    instructions,
  }).compileToV0Message(lookupTables)
  const tx = new VersionedTransaction(message)
  // only the keys the message asks for
  const needed = new Set(
    message.staticAccountKeys
      .slice(0, message.header.numRequiredSignatures)
      .map((k) => k.toBase58()),
  )
  tx.sign(signers.filter((s) => needed.has(s.publicKey.toBase58())))
  try {
    const sig = await connection.sendTransaction(tx, { skipPreflight: true })
    const bh = await connection.getLatestBlockhash('confirmed')
    await connection.confirmTransaction({ signature: sig, ...bh }, 'confirmed')
    const got = await connection.getTransaction(sig, {
      commitment: 'confirmed',
      maxSupportedTransactionVersion: 0,
    })
    const logs = got?.meta?.logMessages ?? []
    if (got?.meta?.err) {
      const named = anchorLogError(logs)
      return { ok: false, error: named?.name ?? JSON.stringify(got.meta.err), logs }
    }
    return { ok: true, sig, logs }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err), logs: [] }
  }
}

/** Loads the lookup tables of addresses. */
export async function loadTables(
  connection: Connection,
  addresses: string[],
): Promise<AddressLookupTableAccount[]> {
  const out: AddressLookupTableAccount[] = []
  for (const a of addresses) {
    const { value } = await connection.getAddressLookupTable(new PublicKey(a))
    if (value) out.push(value)
  }
  return out
}

/** Waits until the validator's slot passes the current one by `n` (ALT entries become usable). */
export async function waitSlots(connection: Connection, n = 2): Promise<void> {
  const start = await connection.getSlot('confirmed')
  while ((await connection.getSlot('confirmed')) < start + n)
    await new Promise((r) => setTimeout(r, 200))
}

/**
 * Runs the record-table follow-ups an op returned (`extendLookupTable`, `createLookupTable`) with
 * the SDK's own lookup-table ops, signed by `owner` (the tables' authority). Returns the tables in
 * use after them (a created table is appended).
 */
export async function runTableFollowUps(
  local: Local2i,
  owner: Keypair,
  tables: string[],
  followUps: PoolGroupFollowUp[] | undefined,
): Promise<{ tables: string[]; ran: string[] }> {
  const cct = cctOf(local)
  const ran: string[] = []
  const out = [...tables]
  // an extension instruction carries about 20 addresses per transaction
  const appendChunked = async (lookupTableAddress: string, addresses: string[]) => {
    for (let i = 0; i < addresses.length; i += 20)
      await cct.appendToLookupTable({
        lookupTableAddress,
        additionalAddresses: addresses.slice(i, i + 20),
        wallet: wallet(owner),
      })
  }
  for (const f of followUps ?? []) {
    if (f.operation === 'extendLookupTable') {
      const inputs = f.inputs as { lookupTable: string; addresses: PublicKey[] | string[] }
      await appendChunked(inputs.lookupTable, inputs.addresses.map(String))
      ran.push(`extend ${inputs.lookupTable} +${inputs.addresses.length}`)
    } else if (f.operation === 'createLookupTable') {
      const inputs = f.inputs as { addresses: PublicKey[] | string[] }
      const { lookupTableAddress } = await cct.createLookupTable({
        mode: 'createEmpty',
        wallet: wallet(owner),
      })
      await waitSlots(local.connection)
      await appendChunked(lookupTableAddress, inputs.addresses.map(String))
      out.push(lookupTableAddress)
      ran.push(`create ${lookupTableAddress} +${inputs.addresses.length}`)
    }
  }
  if (ran.length) await waitSlots(local.connection)
  return { tables: out, ran }
}

/** The local test policy engine's `init_rules` (the shared helper pins the Devnet id). */
export async function initLocalRules(
  local: Local2i,
  admin: Keypair,
  group: PublicKey,
): Promise<PublicKey> {
  const { sizedCoder } = await import('../../../../solana/coder.ts')
  const { IDL } = await import('./test-policy-engine-idl.ts')
  const BN = (await import('bn.js')).default
  const { SystemProgram, TransactionInstruction } = await import('@solana/web3.js')
  const engine = new PublicKey(LOCAL_PROGRAMS.testPolicyEngine)
  const rulesId = (await import('@solana/web3.js')).Keypair.generate().publicKey
  const [rules] = PublicKey.findProgramAddressSync(
    [Buffer.from('rules'), rulesId.toBuffer()],
    engine,
  )
  const ix = new TransactionInstruction({
    programId: engine,
    keys: [
      { pubkey: rules, isSigner: false, isWritable: true },
      { pubkey: admin.publicKey, isSigner: true, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: sizedCoder(IDL).instruction.encode('initRules', {
      params: {
        rulesId,
        settings: {
          denied: [],
          amountCap: new BN(0),
          refuseAttach: false,
          failDetach: false,
          poolProgram: local.pool,
          group,
          volumeCap: new BN(0),
        },
      },
    }),
  })
  const r = await sendRaw(local.connection, [ix], [admin])
  if (!r.ok) throw new Error(`init_rules: ${r.error}`)
  return rules
}
