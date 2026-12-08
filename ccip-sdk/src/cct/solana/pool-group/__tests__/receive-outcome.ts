/**
 * Test helper (S8f, program note 14 §7.7): the outcome of an inbound transfer on a pool-group lane,
 * simulated as the OffRamp calls the pool. A fork cannot sign committee-verified messages, so this
 * calls `release_or_mint_tokens_v2` directly with the OffRamp's pool signer PDA marked as signer
 * (the simulation skips signature checks), after the pool's own account resolution
 * (`nested_resolve_accounts_start`, `ReleaseOrMint`), the way the OffRamp resolves it. The OffRamp
 * is a stand-in program id whose `allowed_offramp` marker the caller writes on the fork
 * ({@link allowStandInOffRamp}). Test-only; never sent.
 */

import { BN } from '@coral-xyz/anchor'
import {
  createAssociatedTokenAccountIdempotentInstruction,
  getAssociatedTokenAddressSync,
} from '@solana/spl-token'
import {
  type AccountMeta,
  type AddressLookupTableAccount,
  type Connection,
  Keypair,
  PublicKey,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from '@solana/web3.js'
import { AbiCoder, getBytes, toBeHex, zeroPadValue } from 'ethers'

import { CCIPSourcePoolRevertError } from '../../../../errors/index.ts'
import { surfnetRequest } from '../../../../solana/__tests__/surfpool.ts'
import { sighash } from '../../../../solana/coder.ts'
import type { SolanaChain } from '../../../../solana/index.ts'
import { getTokenAdminRegistryConfig } from '../../../../solana/token-admin-registry.ts'
import { deriveTokenPoolChainConfigOverridePda } from '../../../../solana/token-pool.ts'
import { anchorLogError } from '../../../../solana/utils.ts'
import { bytesToBuffer, toLeArray } from '../../../../utils.ts'
import {
  deriveEventAuthorityPda,
  deriveTokenPoolChainConfigPda,
  deriveTokenPoolConfigPda,
} from '../../programs/token-pool.ts'
import { decodePoolGroupIdlAccount, poolGroupsCoder } from '../accounts.ts'

const NESTED_RESOLVE = sighash('global', 'nested_resolve_accounts_start')
const RELEASE_OR_MINT_V2 = sighash('global', 'release_or_mint_tokens_v2')

/** The stand-in OffRamp program id, and the receiver every probe mints to. */
export const STAND_IN_OFFRAMP = Keypair.generate().publicKey
const RECEIVER = Keypair.generate().publicKey

/** One probe: a lane, the source pool that sends, and the pool-data format it sends. */
export type ReceiveProbe = {
  mint: PublicKey
  selector: bigint
  /** The source pool, as the remote chain names it (`0x…` for EVM). */
  sourcePool: string
  /** The source pool's byte length in the message: the length the lane stores its pools in. */
  sourcePoolBytes: number
  format: 'legacy' | 'long'
  /** The OffRamp that calls the pool; defaults to the stand-in (a real one needs its Router marker). */
  offRamp?: PublicKey
  /** The source pool data as sent; overrides `format` (e.g. empty, UD-4). */
  poolData?: Uint8Array
  /** The amount in the message, in the remote decimals; defaults to one remote token. */
  amount?: bigint
}

/** {@link receiveOutcome}, with the tokens the receiver holds after the simulated release. */
export type ReceiveResult = { outcome: string; received?: bigint }

/**
 * Writes the router's `allowed_offramp` marker for the stand-in OffRamp and `selector` on the
 * fork: the pool checks only its owner (the State's router) and its seeds.
 */
export async function allowStandInOffRamp(
  connection: Connection,
  router: PublicKey,
  selector: bigint,
): Promise<void> {
  const [marker] = PublicKey.findProgramAddressSync(
    [Buffer.from('allowed_offramp'), toLeArray(selector, 8), STAND_IN_OFFRAMP.toBuffer()],
    router,
  )
  await surfnetRequest(connection, 'surfnet_setAccount', [
    marker.toBase58(),
    {
      data: Buffer.alloc(8, 1).toString('hex'),
      lamports: 1_000_000,
      owner: router.toBase58(),
      executable: false,
    },
  ])
}

/** The pool's `State` of a mint: its router, pool signer and token program. */
export async function poolStateOf(connection: Connection, program: PublicKey, mint: PublicKey) {
  const address = deriveTokenPoolConfigPda(program, mint)
  const info = await connection.getAccountInfo(address)
  if (!info) throw new Error(`no pool State for ${mint.toBase58()}`)
  const state = decodePoolGroupIdlAccount('state', info.data, address.toBase58())
  return { address, router: state.config.router, config: state.config }
}

/** Runs the pool's `nested_resolve_accounts_start` rounds for a `ReleaseOrMint`. */
async function resolve(
  connection: Connection,
  program: PublicKey,
  state: PublicKey,
  authority: PublicKey,
  input: Record<string, unknown>,
  payer: PublicKey,
  offRamp: PublicKey = STAND_IN_OFFRAMP,
): Promise<{ accounts: AccountMeta[]; tables: AddressLookupTableAccount[] }> {
  // `TokenPoolCpiResolutionInputs::ReleaseOrMint` is variant 1
  let inputs = Buffer.concat([
    Buffer.from([1]),
    poolGroupsCoder.types.encode('ReleaseOrMintInV2', input),
  ])
  let askWith = [state]
  const accounts: AccountMeta[] = []
  const tables: PublicKey[] = []
  for (let round = 0; round < 16; round++) {
    const ix = new TransactionInstruction({
      programId: program,
      keys: askWith.map((pubkey) => ({ pubkey, isSigner: false, isWritable: false })),
      data: Buffer.concat([
        NESTED_RESOLVE,
        poolGroupsCoder.types.encode('NestedResolveAccountsParams', {
          caller: authority,
          callerProgram: offRamp,
          cpiResolutionInputs: inputs,
        }),
      ]),
    })
    const sim = await simulate(connection, [ix], [], payer)
    const data = sim.returnData?.data[0]
    if (sim.err || !data) throw new Error(`resolution failed: ${outcomeOf(sim)}`)
    const out = poolGroupsCoder.types.decode<{
      askAgainWith: PublicKey[]
      accountsToSave: { pubkey: PublicKey; isWritable: boolean }[]
      lookupTablesToSave: PublicKey[]
      nextCpiResolutionInputs: Buffer
    }>('NestedResolveAccountsResponse', bytesToBuffer(data))
    // the OffRamp drops the signer bit of nested accounts, as the router does
    for (const m of out.accountsToSave)
      accounts.push({ pubkey: m.pubkey, isSigner: false, isWritable: m.isWritable })
    tables.push(...out.lookupTablesToSave)
    if (!out.nextCpiResolutionInputs.length) {
      const loaded = await Promise.all(
        tables.map(async (t) => (await connection.getAddressLookupTable(t)).value),
      )
      return { accounts, tables: loaded.flatMap((t) => (t ? [t] : [])) }
    }
    inputs = Buffer.from(out.nextCpiResolutionInputs)
    askWith = out.askAgainWith
  }
  throw new Error('resolution did not finish')
}

type Sim = {
  err: unknown
  logs: string[] | null
  returnData?: { data: [string, string] } | null
}

async function simulate(
  connection: Connection,
  instructions: TransactionInstruction[],
  tables: AddressLookupTableAccount[],
  payer: PublicKey,
  watch?: PublicKey,
): Promise<Sim & { watched?: Buffer | null }> {
  const message = new TransactionMessage({
    payerKey: payer,
    recentBlockhash: PublicKey.default.toBase58(),
    instructions,
  }).compileToV0Message(tables)
  const { value } = await connection.simulateTransaction(new VersionedTransaction(message), {
    sigVerify: false,
    replaceRecentBlockhash: true,
    commitment: 'confirmed',
    ...(watch && { accounts: { addresses: [watch.toBase58()], encoding: 'base64' as const } }),
  })
  const acc = value.accounts?.[0]
  return {
    ...value,
    ...(watch && {
      watched: acc?.data[0] !== undefined ? Buffer.from(acc.data[0], 'base64') : null,
    }),
  }
}

/** `ok`, or the program error the logs name (else the raw error). */
function outcomeOf(sim: Sim): string {
  if (!sim.err) return 'ok'
  const named = anchorLogError(sim.logs)
  if (named) return named.name
  const line = sim.logs?.findLast((l) => /failed|Error/.test(l))
  return line ?? JSON.stringify(sim.err)
}

/**
 * The outcome of one inbound transfer of 1 token (in the remote decimals) on the probe's lane:
 * `ok`, or the program error that refuses it.
 * @param payer - A funded account that pays the receiver's token account in the simulation.
 */
export async function receiveOutcome(
  connection: Connection,
  program: PublicKey,
  probe: ReceiveProbe,
  lane: { remoteToken: Uint8Array; remoteDecimals: number },
  payer: PublicKey,
): Promise<string> {
  return (await receiveDetailed(connection, program, probe, lane, payer)).outcome
}

/** {@link receiveOutcome} with the receiver's balance after the simulated release (when it lands). */
export async function receiveDetailed(
  connection: Connection,
  program: PublicKey,
  probe: ReceiveProbe,
  lane: { remoteToken: Uint8Array; remoteDecimals: number },
  payer: PublicKey,
): Promise<ReceiveResult> {
  const offRamp = probe.offRamp ?? STAND_IN_OFFRAMP
  const pool = await poolStateOf(connection, program, probe.mint)
  const mintInfo = await connection.getAccountInfo(probe.mint)
  if (!mintInfo) throw new Error('no mint')
  const tokenProgram = mintInfo.owner
  const [authority] = PublicKey.findProgramAddressSync(
    [Buffer.from('external_token_pools_signer'), program.toBuffer()],
    offRamp,
  )
  const [allowedOfframp] = PublicKey.findProgramAddressSync(
    [Buffer.from('allowed_offramp'), toLeArray(probe.selector, 8), offRamp.toBuffer()],
    pool.router,
  )
  const poolData = probe.poolData
    ? probe.poolData
    : probe.format === 'legacy'
      ? getBytes(zeroPadValue(toBeHex(lane.remoteDecimals), 32))
      : getBytes(
          AbiCoder.defaultAbiCoder().encode(
            ['uint8', 'bytes', 'bytes'],
            [lane.remoteDecimals, lane.remoteToken, '0x'],
          ),
        )
  const input = {
    originalSender: { address: Buffer.alloc(32, 7) },
    remoteChainSelector: new BN(probe.selector.toString()),
    receiver: RECEIVER,
    amount: {
      beBytes: [
        ...getBytes(zeroPadValue(toBeHex(probe.amount ?? 10n ** BigInt(lane.remoteDecimals)), 32)),
      ],
    },
    localToken: probe.mint,
    sourcePoolAddress: {
      address: Buffer.from(getBytes(zeroPadValue(probe.sourcePool, probe.sourcePoolBytes))),
    },
    sourcePoolData: Buffer.from(poolData),
    requestedFinalityConfig: { flags: 0, blockDepth: 0 },
    receiverUsage: { deriveAtaDontCreate: {} },
  }
  let resolved
  try {
    resolved = await resolve(connection, program, pool.address, authority, input, payer, offRamp)
  } catch (err) {
    return { outcome: `resolve: ${err instanceof Error ? err.message : String(err)}` }
  }
  const receiverAta = getAssociatedTokenAddressSync(probe.mint, RECEIVER, true, tokenProgram)
  const poolSigner = pool.config.poolSigner
  const chainConfig = deriveTokenPoolChainConfigPda(program, probe.selector, probe.mint)
  const override = deriveTokenPoolChainConfigOverridePda(program, probe.selector, probe.mint)
  const meta = (pubkey: PublicKey, isWritable = false, isSigner = false): AccountMeta => ({
    pubkey,
    isSigner,
    isWritable,
  })
  const mintIx = new TransactionInstruction({
    programId: program,
    keys: [
      meta(authority, false, true),
      meta(offRamp),
      meta(allowedOfframp),
      meta(pool.address),
      meta(tokenProgram),
      meta(probe.mint, true),
      meta(poolSigner),
      meta(getAssociatedTokenAddressSync(probe.mint, poolSigner, true, tokenProgram), true),
      meta(chainConfig, true),
      meta(override, true),
      meta(receiverAta, true),
      meta(deriveEventAuthorityPda(program)),
      meta(program),
      ...resolved.accounts,
    ],
    data: Buffer.concat([
      RELEASE_OR_MINT_V2,
      poolGroupsCoder.types.encode('ReleaseOrMintInV2', input),
    ]),
  })
  const ata = createAssociatedTokenAccountIdempotentInstruction(
    payer,
    receiverAta,
    RECEIVER,
    probe.mint,
    tokenProgram,
  )
  // the token's pool lookup table, as the OffRamp loads it
  const registry = await getTokenAdminRegistryConfig(connection, pool.router, probe.mint)
  const tokenTable =
    registry.lookupTable && (await connection.getAddressLookupTable(registry.lookupTable)).value
  const sim = await simulate(
    connection,
    [ata, mintIx],
    [...(tokenTable ? [tokenTable] : []), ...resolved.tables],
    payer,
    receiverAta,
  )
  const outcome = outcomeOf(sim)
  // an SPL token account's amount: u64 at offset 64
  const received =
    outcome === 'ok' && sim.watched && sim.watched.length >= 72
      ? sim.watched.readBigUInt64LE(64)
      : undefined
  return { outcome, ...(received !== undefined && { received }) }
}

/**
 * The outcome of one outbound transfer of 1 unit on a lane (S9d review minor 7), simulated as the
 * Router calls the pool (core's `simulateLockOrBurn`, its mint and Router signer stood in for):
 * `ok`, or the pool's error name when the pool itself refuses it, else `error: <message>`.
 */
export async function sendOutcome(
  chain: SolanaChain,
  router: PublicKey,
  mint: PublicKey,
  selector: bigint,
  sender: PublicKey,
): Promise<string> {
  try {
    await chain.simulateLockOrBurn({
      onRamp: router.toBase58(),
      destChainSelector: selector,
      token: mint.toBase58(),
      amount: 1n,
      originalSender: sender.toBase58(),
      receiver: `0x${'11'.repeat(20)}`,
    })
    return 'ok'
  } catch (err) {
    if (err instanceof CCIPSourcePoolRevertError) {
      const name: unknown = err.context.error
      return typeof name === 'string' ? name : err.message
    }
    return `error: ${err instanceof Error ? err.message : String(err)}`
  }
}
