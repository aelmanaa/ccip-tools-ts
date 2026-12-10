import { eventDiscriminator } from '@coral-xyz/anchor'
import {
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  getAssociatedTokenAddressSync,
} from '@solana/spl-token'
import {
  type AccountInfo,
  type AddressLookupTableAccount,
  type Connection,
  type GetMultipleAccountsConfig,
  type Signer,
  type SimulateTransactionConfig,
  type SimulatedTransactionResponse,
  type Transaction,
  type TransactionInstruction,
  type VersionedTransactionResponse,
  ComputeBudgetProgram,
  PublicKey,
  SendTransactionError,
  SolanaJSONRPCError,
  TransactionMessage,
  VersionedTransaction,
} from '@solana/web3.js'
import bs58 from 'bs58'
import { dataLength, dataSlice, encodeBase64, hexlify } from 'ethers'

import type { RateLimiterState } from '../chain.ts'
import {
  CCIPArgumentInvalidError,
  CCIPDataFormatUnsupportedError,
  CCIPPartialTransactionSubmissionError,
  CCIPTokenMintInvalidError,
  CCIPTokenMintNotFoundError,
  CCIPTransactionNotFinalizedError,
  CCIPTransactionTooLargeError,
} from '../errors/index.ts'
import type { WithLogger } from '../types.ts'
import { getDataBytes, jsonStringify, sleep } from '../utils.ts'
import {
  readComputeUnitLimit,
  replaceComputeUnitPrice,
  withComputeUnitLimit,
} from './compute-budget.ts'
import type { TokenPoolChainConfig } from './token-pool.ts'
import { type UnsignedSolanaTx, type Wallet, canSignV1Transactions } from './types.ts'
import {
  MAX_LOADED_ACCOUNTS_DATA_SIZE_BYTES,
  PACKET_DATA_SIZE,
  compileV1Message,
  isV1ConfigInstruction,
  serializeV1Transaction,
} from './v1.ts'
import type { SolanaLog } from './index.ts'

/**
 * Result of resolving an Associated Token Account for a given mint and owner.
 */
export type ResolvedATA = {
  /** The derived ATA address */
  ata: PublicKey
  /** The token program that owns the mint (SPL Token or Token-2022) */
  tokenProgram: PublicKey
  /** The raw mint account info */
  mintInfo: AccountInfo<Buffer>
}

/**
 * Fetches and validates a token mint account.
 *
 * @param connection - Solana connection instance.
 * @param mint - Token mint address.
 * @returns The validated mint account info.
 * @throws CCIPTokenMintNotFoundError If the mint account does not exist.
 * @throws CCIPTokenMintInvalidError If the mint is not owned by an SPL Token program.
 *
 * @example
 * ```ts
 * const mintInfo = await resolveTokenMint(connection, mint)
 * ```
 */
export async function resolveTokenMint(
  connection: Connection,
  mint: PublicKey,
): Promise<AccountInfo<Buffer>> {
  const mintInfo = await connection.getAccountInfo(mint)
  if (!mintInfo) throw new CCIPTokenMintNotFoundError(mint.toBase58())

  if (!mintInfo.owner.equals(TOKEN_PROGRAM_ID) && !mintInfo.owner.equals(TOKEN_2022_PROGRAM_ID)) {
    throw new CCIPTokenMintInvalidError(mint.toBase58(), mintInfo.owner.toBase58(), [
      TOKEN_PROGRAM_ID.toBase58(),
      TOKEN_2022_PROGRAM_ID.toBase58(),
    ])
  }

  return mintInfo
}

/**
 * Resolves and validates the SPL Token program that owns a mint.
 *
 * @param connection - Solana connection instance.
 * @param mint - Token mint address.
 * @returns The SPL Token or Token-2022 program address that owns the mint.
 * @throws CCIPTokenMintNotFoundError If the mint account does not exist.
 * @throws CCIPTokenMintInvalidError If the mint is not owned by an SPL Token program.
 *
 * @example
 * ```ts
 * const tokenProgram = await resolveTokenProgram(connection, mint)
 * ```
 */
export async function resolveTokenProgram(
  connection: Connection,
  mint: PublicKey,
): Promise<PublicKey> {
  return (await resolveTokenMint(connection, mint)).owner
}

/**
 * Resolves the Associated Token Account (ATA) for a given mint and owner.
 * Automatically detects the correct token program (SPL Token vs Token-2022).
 *
 * @param connection - Solana connection instance
 * @param mint - Token mint address
 * @param owner - Owner's wallet address
 * @returns ResolvedATA with ata, tokenProgram, and mintInfo
 * @throws CCIPTokenMintNotFoundError If the mint account doesn't exist
 * @throws CCIPTokenMintInvalidError If the mint exists but isn't a valid SPL token
 *
 * @example
 * ```typescript
 * const { ata, tokenProgram } = await resolveATA(connection, mintPubkey, ownerPubkey)
 * ```
 */
export async function resolveATA(
  connection: Connection,
  mint: PublicKey,
  owner: PublicKey,
): Promise<ResolvedATA> {
  const mintInfo = await resolveTokenMint(connection, mint)
  // Allow PDAs as owners (for program vaults, etc.)
  const ata = getAssociatedTokenAddressSync(mint, owner, true, mintInfo.owner)
  return {
    ata,
    tokenProgram: mintInfo.owner,
    mintInfo,
  }
}

/**
 * Generates a hex-encoded discriminator for a Solana event.
 * @param eventName - Name of the event.
 * @returns Hex-encoded discriminator string.
 */
export function hexDiscriminator(eventName: string): string {
  return hexlify(eventDiscriminator(eventName))
}

/**
 * Waits for a Solana transaction to reach finalized status.
 * @param connection - Solana connection instance.
 * @param signature - Transaction signature to wait for.
 * @param intervalMs - Polling interval in milliseconds.
 * @param maxAttempts - Maximum polling attempts before timeout.
 */
export async function waitForFinalization(
  connection: Connection,
  signature: string,
  intervalMs = 500,
  maxAttempts = 500,
): Promise<void> {
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const status = await connection.getSignatureStatuses([signature])
    const info = status.value[0]

    if (info?.confirmationStatus === 'finalized') {
      return
    }
    await sleep(intervalMs)
  }

  throw new CCIPTransactionNotFinalizedError(signature)
}

/**
 * Converts a camelCase string to snake_case.
 * @param str - String to convert.
 * @returns snake_case formatted string.
 */
export function camelToSnakeCase(str: string): string {
  return str
    .replace(/([A-Z]+)([A-Z][a-z]|$)/g, (_, p1: string, p2: string) => {
      if (p2) {
        return `_${p1.slice(0, -1).toLowerCase()}_${p2.toLowerCase()}`
      }
      return `_${p1.toLowerCase()}`
    })
    .replace(/([a-z])([A-Z])/g, '$1_$2')
    .toLowerCase()
    .replace(/^_/, '')
}

/**
 * Derives the (CCIP 1.6) offramp PDA holding a buffered execution report.
 * @param offramp - Offramp program ID.
 * @param bufferId - ID the report was buffered under.
 * @param caller - Account that buffered the report.
 * @returns Address of the execution report buffer.
 */
export function getExecutionReportBufferPda(
  offramp: PublicKey,
  bufferId: Buffer,
  caller: PublicKey,
): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from('execution_report_buffer'), bufferId, caller.toBuffer()],
    offramp,
  )[0]
}

/**
 * Derives the CCIP 2.0 offramp PDA holding buffered `execute_v2` inputs.
 * @param offramp - Offramp program ID.
 * @param bufferId - ID the inputs were buffered under.
 * @param caller - Account that buffered the inputs, and will sign `execute_v2`.
 * @returns Address of the execution inputs buffer.
 */
export function getExecutionInputsBufferPda(
  offramp: PublicKey,
  bufferId: Buffer,
  caller: PublicKey,
): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from('execution_inputs_buffer'), bufferId, caller.toBuffer()],
    offramp,
  )[0]
}

/**
 * Placeholder fee payer for read-only simulations. Not the System Program (`1111…1111`): a program
 * id can't be the (writable) fee payer.
 */
export const SIMULATION_PAYER = new PublicKey('11111111111111111111111111111112')

type ParsedLog = Pick<SolanaLog, 'topics' | 'index' | 'address' | 'data' | 'level' | 'type'>
type OrderedParsedLog = ParsedLog & { order: number }

type InnerInstructionLike = {
  programId?: PublicKey | string
  programIdIndex?: number
  accounts?: readonly (number | string)[]
  data?: string
}

function resolveTransactionAccountKeys(tx: VersionedTransactionResponse): string[] {
  const { message } = tx.transaction
  return [
    ...message.staticAccountKeys.map((key) => key.toBase58()),
    ...(tx.meta?.loadedAddresses?.writable ?? []).map((key) => key.toBase58()),
    ...(tx.meta?.loadedAddresses?.readonly ?? []).map((key) => key.toBase58()),
  ]
}

function resolveInstructionProgramId(
  ix: InnerInstructionLike,
  accountKeys: readonly string[],
): string | undefined {
  if (ix.programId) return ix.programId.toString()
  if (ix.programIdIndex != null) return accountKeys[ix.programIdIndex]
}

function resolveInstructionAccounts(
  ix: InnerInstructionLike,
  accountKeys: readonly string[],
): string[] {
  return (ix.accounts ?? [])
    .map((account) => (typeof account === 'number' ? accountKeys[account] : account))
    .filter((account): account is string => !!account)
}

function findNextInvokeLog(
  invokeLogs: ({ used?: boolean } & Pick<ParsedLog, 'address' | 'index' | 'level'>)[],
  programId: string,
) {
  const invokeLog = invokeLogs.find(
    (log) => !log.used && log.level > 1 && log.address === programId,
  )
  if (invokeLog) invokeLog.used = true
  return invokeLog
}

function parseAnchorCpiEventLogs(
  tx: VersionedTransactionResponse,
  invokeLogs: ({ used?: boolean } & Pick<ParsedLog, 'address' | 'index' | 'level'>)[],
  fallbackIndex: number,
): OrderedParsedLog[] {
  const accountKeys = resolveTransactionAccountKeys(tx)
  const results: OrderedParsedLog[] = []

  for (const group of tx.meta?.innerInstructions ?? []) {
    for (const ix of group.instructions as InnerInstructionLike[]) {
      const programId = resolveInstructionProgramId(ix, accountKeys)
      if (!programId || typeof ix.data !== 'string') continue

      const accounts = resolveInstructionAccounts(ix, accountKeys)
      let eventAuthority: string | undefined
      try {
        eventAuthority = PublicKey.findProgramAddressSync(
          [Buffer.from('__event_authority')],
          new PublicKey(programId),
        )[0].toBase58()
      } catch {
        continue
      }
      if (!accounts.includes(eventAuthority)) continue

      let raw: Uint8Array
      try {
        raw = bs58.decode(ix.data)
      } catch {
        continue
      }
      if (raw.length < 16) continue

      // Anchor `emit_cpi!` stores events in a self-CPI instruction:
      // [8-byte self-CPI instruction discriminator][8-byte event discriminator][borsh event data].
      const eventData = raw.slice(8)
      const invokeLog = findNextInvokeLog(invokeLogs, programId)
      const index = invokeLog?.index ?? fallbackIndex + results.length
      results.push({
        topics: [hexlify(eventData.slice(0, 8))],
        index,
        address: programId,
        data: encodeBase64(eventData),
        level: invokeLog?.level ?? 1,
        type: 'data',
        order: index + 0.5,
      })
    }
  }

  return results
}

/**
 * Utility function to parse Solana logs with proper address and topic extraction.
 *
 * Solana logs are structured as a stack-based execution trace:
 * - "Program <address> invoke [<depth>]" - Program call starts
 * - "Program log: <data>" - Program emitted a log message
 * - "Program data: <base64>" - Program emitted structured data (Anchor events)
 * - "Program <address> success/failed" - Program call ends
 *
 * This function:
 * 1. Tracks the program call stack to determine which program emitted each log
 * 2. Extracts the first 8 bytes from base64 "Program data:" logs as topics (event discriminants)
 * 3. Converts Anchor `emit_cpi!` inner instructions into synthetic `data` logs
 * 4. Converts logs to EVM-compatible ChainLog format for CCIP compatibility
 * 5. Returns ALL logs from the transaction - filtering should be done by the caller
 *
 * @param logs - Array of logMessages from Solana transaction
 * @param tx - Optional full transaction used to synthesize Anchor CPI event logs
 * @returns Array of parsed log objects from all programs in the transaction
 */
export function parseSolanaLogs(
  logs: readonly string[],
  tx?: VersionedTransactionResponse,
): ParsedLog[] {
  const results: OrderedParsedLog[] = []
  const invokeLogs: ({ used?: boolean } & Pick<ParsedLog, 'address' | 'index' | 'level'>)[] = []
  const programStack: string[] = []

  for (const [i, log] of logs.entries()) {
    // Track program calls and returns to maintain the address stack
    const matchInvoke = log.match(/^Program (\w+) invoke\b/)
    const matchReturn = !matchInvoke && log.match(/^Program (\w+) (success|failed)\b/)
    const matchLog = !matchInvoke && !matchReturn && log.match(/^Program (log|data): /)
    if (matchInvoke) {
      programStack.push(matchInvoke[1]!)
      invokeLogs.push({
        address: matchInvoke[1]!,
        index: i,
        level: programStack.length,
      })
    } else if (matchReturn) {
      // Pop from stack when program returns
      programStack.pop()
    } else if (matchLog) {
      const type = matchLog[1]! as 'log' | 'data' | 'cpi'
      // Extract the actual log data
      const logData = log.slice(matchLog[0].length)
      const currentProgram = programStack[programStack.length - 1]!
      let topics: string[] = []

      if (log.startsWith('Program data: ')) {
        try {
          // Try to decode base64 and extract first 8 bytes as topic/discriminant
          const buffer = getDataBytes(logData)
          if (dataLength(buffer) >= 8) {
            topics = [dataSlice(buffer, 0, 8)]
          }
        } catch {
          // If base64 decoding fails, leave topics empty
        }
      }
      // For regular log messages, use the current program on stack
      results.push({
        topics,
        index: i,
        address: currentProgram,
        data: logData,
        level: programStack.length,
        type,
        order: i,
      })
    }
  }

  if (tx) results.push(...parseAnchorCpiEventLogs(tx, invokeLogs, logs.length))

  return results.sort((a, b) => a.order - b.order).map(({ order: _, ...log }) => log)
}

/**
 * Extracts error information from Solana transaction logs.
 * @param logs_ - Raw log strings or parsed log objects (may include `tx` field with error info).
 * @returns Parsed error info with program and error details.
 */
export function getErrorFromLogs(
  logs_:
    | readonly string[]
    | readonly Pick<SolanaLog, 'address' | 'index' | 'data' | 'topics' | 'tx' | 'level' | 'type'>[]
    | null,
): { program: string; [k: string]: string } | undefined {
  if (!logs_?.length) return
  let logs
  if (logs_.every((l) => typeof l === 'string')) logs = parseSolanaLogs(logs_)
  else logs = logs_

  const lastLog = logs[logs.length - 1]!
  // collect all logs from the last program execution (the one which failed)
  const lastProgramLogs = logs
    .reduceRight(
      (acc, l) =>
        // if acc is empty (i.e. on last log), or it is emitted by the same program and not a Program data:
        !acc.length || (l.address === acc[0]!.address && !l.topics.length) ? [l, ...acc] : acc,
      [] as typeof logs,
    )
    .filter(({ type }) => type !== 'data' && type !== 'cpi')
    .reduceRight((acc, { data: l }) => {
      l = l.replace(/ (with message|thrown in|at) /, ' $1: ')
      if (l.endsWith(':') && acc.length) l = `${l} ${acc.shift()!}` // cosmetic: join lines ending in ':' with next
      try {
        // convert number[]s (common in solana logs) into slightly more readable 0x-bytearrays
        l = l.replace(/\[(\d{1,3}, ){3,}\d+\]/g, (m) =>
          hexlify(
            new Uint8Array(
              m
                .substring(1, m.length - 1)
                .split(', ')
                .map((x) => +x),
            ),
          ),
        )
      } catch {
        // ignore
      }
      const L = l.replace(/\.$/, '').split(/(?<=\w)\. /g)
      acc.unshift(...L)
      return acc
    }, [] as string[])

  const res: { program: string; [k: string]: string } = {
    program: lastLog.address,
  }
  if (lastProgramLogs.every((l) => l.match(/\w: /))) {
    Object.assign(
      res,
      Object.fromEntries(
        lastProgramLogs.map((l) => [
          l.substring(0, l.indexOf(': ')),
          l.substring(l.indexOf(': ') + 2),
        ]),
      ),
    )
  } else {
    res['error'] = lastProgramLogs.join('\n')
  }
  if (!!logs[0] && 'tx' in logs[0] && !!logs[0].tx?.error)
    Object.assign(
      res,
      Object.fromEntries(
        Object.entries(logs[0].tx.error as Record<string, [number, string]>).map(
          ([k, [i, e]]) => [`${k}[${i}]`, e] as const,
        ),
      ),
    )
  return res
}

/**
 * A failed simulation, thrown as the same {@link SendTransactionError} `sendTransaction` throws,
 * keeping the structured Solana error for callers.
 */
class SimulationFailedError extends SendTransactionError {
  readonly simulationError: NonNullable<SimulatedTransactionResponse['err']>
  /**
   * Maps an instruction index of the simulated tx to the caller's own index: minus 1 after a
   * prepended compute-budget ix (v0), or through the instructions a v1 message kept after its
   * compute-budget ixs moved into the transactionConfig. Negative for an ix the caller did not pass.
   */
  readonly toCallerIndex: (simulatedIndex: number) => number

  /** Creates a simulation failed error. */
  constructor(
    simulationError: NonNullable<SimulatedTransactionResponse['err']>,
    toCallerIndex: (simulatedIndex: number) => number,
    logs: string[] | null,
  ) {
    super({
      action: 'simulate',
      signature: '',
      transactionMessage: jsonStringify(simulationError),
      logs: logs ?? undefined,
    })
    this.simulationError = simulationError
    this.toCallerIndex = toCallerIndex
  }
}

/** The most compute units a transaction may request (`SetComputeUnitLimit`). */
export const MAX_COMPUTE_UNIT_LIMIT = 1_400_000

/**
 * Simulates a Solana transaction to estimate compute units.
 *
 * Prefers a v0 transaction (supports address lookup tables); when the v0 wire does
 * not fit the 1232-byte packet (or v0 can't represent the accounts), falls back to a
 * v1 transaction (SIMD-0385: all accounts static, compute-unit and loaded-accounts
 * data-size limits inlined into the message's transactionConfig, 4096-byte wire limit) simulated via raw RPC.
 * @param params - Simulation parameters including connection and payer.
 * @returns Simulation result with estimated compute units.
 */
export async function simulateTransaction(
  { connection, logger = console }: { connection: Connection } & WithLogger,
  {
    payerKey,
    computeUnitsOverride,
    allowV1 = true,
    ...rest
  }: {
    payerKey: PublicKey
    computeUnitsOverride?: number
    addressLookupTableAccounts?: AddressLookupTableAccount[]
    /** false when the signer can't sign v1 (see {@link canSignV1Transactions}): never fall back to v1 */
    allowV1?: boolean
  } & ({ instructions: TransactionInstruction[] } | { tx: Transaction | VersionedTransaction }),
) {
  // Add max compute units for simulation
  const maxComputeUnits = MAX_COMPUTE_UNIT_LIMIT
  const recentBlockhash = '11111111111111111111111111111112'
  const computeUnitLimit = computeUnitsOverride || maxComputeUnits

  const config: SimulateTransactionConfig = {
    commitment: 'confirmed',
    replaceRecentBlockhash: true,
    sigVerify: false,
  }

  // instructionOffset: 1 when a compute-unit limit was prepended (v0), 0 when an embedded one was
  // raised in place; a v1 message drops its compute-budget ixs, so its indices map through `kept`
  const byOffset = (instructionOffset: number) => (i: number) => i - instructionOffset
  const byKept = (instructions: readonly TransactionInstruction[]) => {
    const kept = instructions.flatMap((ix, i) => (isV1ConfigInstruction(ix) ? [] : [i]))
    return (i: number) => kept[i] ?? -1
  }
  const finish = (
    result: SimulatedTransactionResponse,
    toCallerIndex: (simulatedIndex: number) => number,
  ) => {
    logger.debug('Simulation results:', {
      logs: result.logs,
      unitsConsumed: result.unitsConsumed,
      returnData: result.returnData,
      err: result.err,
    })
    if (result.err) throw new SimulationFailedError(result.err, toCallerIndex, result.logs)
    return result
  }

  // instructions (or a legacy Transaction's, rebuilt) are simulated as v0, falling back to v1
  const simulateInstructions = async (
    instructions: TransactionInstruction[],
    addressLookupTableAccounts: AddressLookupTableAccount[] | undefined,
    refuseV1: boolean,
  ) => {
    const sim = forSimulation(instructions, computeUnitLimit)
    // build the v0 transaction; undefined when v0 can't represent it (e.g. too many
    // accounts to compile) or its wire exceeds the 1232-byte packet
    let tx: VersionedTransaction | undefined
    try {
      const message = new TransactionMessage({
        payerKey,
        recentBlockhash,
        instructions: sim.instructions,
      })
      tx = new VersionedTransaction(message.compileToV0Message(addressLookupTableAccounts))
      if (tx.serialize().length > PACKET_DATA_SIZE) tx = undefined
    } catch {
      tx = undefined
    }

    if (tx) {
      return finish(
        (await connection.simulateTransaction(tx, config)).value,
        byOffset(sim.instructionOffset),
      )
    }
    if (refuseV1) {
      throw new CCIPTransactionTooLargeError(
        `Transaction too large for v0 (${PACKET_DATA_SIZE} bytes), and the signer can't sign v1`,
      )
    }

    // v1 fallback: no address lookup tables — every account static; zero-filled
    // signature slots (the count comes from the header) so sigVerify: false passes
    const message = compileV1Message({
      payerKey,
      recentBlockhash,
      instructions: [...replaceComputeUnitPrice(instructions, 0)],
      computeUnitLimit,
      loadedAccountsDataSizeLimit: MAX_LOADED_ACCOUNTS_DATA_SIZE_BYTES,
    })
    const wire = serializeV1Transaction(
      message,
      new Array(message.header.numRequiredSignatures).fill(null),
    )
    return finish(await simulateRawV1(connection, wire), byKept(instructions))
  }

  if (!('tx' in rest))
    return simulateInstructions(rest.instructions, rest.addressLookupTableAccounts, !allowV1)
  // legacy Transaction: rebuilt as v0 without lookup tables, with the same v1 fallback (which, as
  // before, does not consult `allowV1`)
  if (!('version' in rest.tx)) return simulateInstructions(rest.tx.instructions, undefined, false)

  // already-versioned transaction: simulate as-is
  return finish((await connection.simulateTransaction(rest.tx, config)).value, byOffset(0))
}

/**
 * The instructions to simulate and the index of the caller's first one among them.
 *
 * Without an embedded compute-unit limit (every core caller), a limit is prepended, exactly as
 * before. With one (found by tag, so a heap-frame request is never mistaken for it), it is raised in
 * place to `limit` and nothing is prepended, since a second limit fails with `DuplicateInstruction`.
 * An embedded price is set to 0, so the raised simulation limit is never priced against the payer.
 */
function forSimulation(
  instructions: readonly TransactionInstruction[],
  limit: number,
): { instructions: TransactionInstruction[]; instructionOffset: number } {
  const { instructions: limited, prepended } = withComputeUnitLimit(
    replaceComputeUnitPrice(instructions, 0),
    limit,
  )
  return { instructions: limited, instructionOffset: prepended ? 1 : 0 }
}

/**
 * Simulates a raw (already serialized) transaction via raw RPC — web3.js'
 * `Connection.simulateTransaction` only serializes legacy/v0 envelopes.
 */
async function simulateRawV1(connection: Connection, wire: Uint8Array) {
  const res = await (
    connection as unknown as {
      _rpcRequest(
        method: string,
        args: unknown[],
      ): Promise<{
        result?: { value?: unknown }
        error?: { code: unknown; message: string; data?: unknown }
      }>
    }
  )._rpcRequest('simulateTransaction', [
    Buffer.from(wire).toString('base64'),
    {
      commitment: 'confirmed',
      encoding: 'base64',
      replaceRecentBlockhash: true,
      sigVerify: false,
    },
  ])
  if (res.error) {
    const err = new SolanaJSONRPCError(res.error, 'failed to simulate v1 transaction')
    // invalid params: the RPC can't decode or sanitize the v1 envelope (e.g. a cluster without
    // v1 support), so it doesn't fit any envelope it accepts; callers then fall back to smaller
    // transactions or buffering, as for an oversized v0 one
    if (res.error.code === -32602) {
      throw new CCIPTransactionTooLargeError(
        `Transaction too large for v0, and rejected as v1: ${res.error.message}`,
        { cause: err },
      )
    }
    throw err
  }
  const value = res.result?.value
  if (!value) {
    throw new CCIPDataFormatUnsupportedError(
      'simulateTransaction RPC response for a v1 transaction',
    )
  }
  return value as SimulatedTransactionResponse
}

/**
 * Used as `provider` in anchor's `Program` constructor, to support `.view()` simulations
 * without * requiring a full AnchorProvider with wallet
 * @param ctx - Context object containing connection and logger
 * @param feePayer - Fee payer for the simulated transaction
 * @returns Value returned by the simulated method
 */
export function simulationProvider(
  ctx: { connection: Connection } & WithLogger,
  feePayer: PublicKey = SIMULATION_PAYER,
) {
  return {
    connection: ctx.connection,
    wallet: {
      publicKey: feePayer,
    },
    simulate: async (tx: Transaction | VersionedTransaction, _signers?: Signer[]) =>
      simulateTransaction(ctx, {
        payerKey: feePayer,
        tx,
      }),
  }
}

/**
 * Whether `err` is a failed simulation (the program or runtime refused the transaction), as opposed
 * to an RPC or transport failure.
 */
export function isSimulationFailure(err: unknown): boolean {
  return err instanceof SimulationFailedError
}

/**
 * Returns the `InstructionError` of a failed simulation: the failed instruction's index relative
 * to the caller's instructions (negative if it's a prepended compute-budget ix), and its error.
 */
export function getInstructionError(err: unknown): { index: number; error: unknown } | undefined {
  if (!(err instanceof SimulationFailedError)) return
  const raw = rawInstructionError(err.simulationError)
  return raw && { index: err.toCallerIndex(raw.index), error: raw.error }
}

/**
 * Returns the `InstructionError` of a raw transaction error (`{ InstructionError: [i, error] }`, as
 * an RPC returns it), with the index as the transaction holds it.
 */
export function rawInstructionError(err: unknown): { index: number; error: unknown } | undefined {
  if (typeof err !== 'object' || err === null || !('InstructionError' in err)) return
  const detail = err.InstructionError
  if (!Array.isArray(detail) || typeof detail[0] !== 'number') return
  return { index: detail[0], error: detail[1] as unknown }
}

/** Returns the `Custom` code of an instruction error (`{ Custom: n }`), if it is one. */
function customCode(failed: unknown): number | undefined {
  if (typeof failed !== 'object' || failed === null || !('Custom' in failed)) return
  return typeof failed.Custom === 'number' ? failed.Custom : undefined
}

/** Returns the program-defined (`Custom`) error code of a failed simulation, if any. */
export function customInstructionErrorCode(err: unknown): number | undefined {
  return customCode(getInstructionError(err)?.error)
}

/** Returns the program-defined (`Custom`) error code of a raw transaction error, if any. */
export function rawCustomErrorCode(err: unknown): number | undefined {
  return customCode(rawInstructionError(err)?.error)
}

/**
 * Returns the Anchor error an instruction logged (`Error Code: X. Error Number: n. Error Message:
 * m`), the last one when several are, if any: how framework codes below 6000, which no IDL lists,
 * get their name.
 */
export function anchorLogError(
  logs: readonly string[] | null | undefined,
): { name: string; code: number; message: string } | undefined {
  const match = logs
    ?.map((log) => log.match(/Error Code: (\w+)\. Error Number: (\d+)\. Error Message: (.*)$/))
    .findLast((m) => m)
  return match ? { name: match[1]!, code: Number(match[2]), message: match[3]! } : undefined
}

/** Returns whether a simulation error was caused by Solana compute-budget exhaustion. */
export function isComputeBudgetError(err: unknown): boolean {
  const failed = getInstructionError(err)?.error
  return (
    failed === 'ComputationalBudgetExceeded' ||
    // a program exhausting the budget mid-execution; the BPF meter log tells it apart
    (failed === 'ProgramFailedToComplete' &&
      (err as SendTransactionError).logs?.some((log) => log.includes('exceeded CUs meter')) ===
        true)
  )
}

/** How {@link simulateAndSendTxs} may split instructions across transactions. */
export type SolanaSplitMode = 'partial' | 'resource' | 'atomic'

/** A transaction confirmed by {@link simulateAndSendTxs}, carrying `instructions[start:end]`. */
export type SolanaSentSlice = { signature: string; start: number; end: number }

/**
 * Whether an error (or the one that interrupted a partial submission) means the instructions
 * don't fit a transaction, or their data an encoder's buffer: the cue to buffer them instead.
 * @param err - Error thrown while resolving, simulating or sending the instructions.
 * @returns True if the error is about size.
 */
export function isTransactionTooLargeError(err: unknown): boolean {
  const cause =
    err instanceof CCIPPartialTransactionSubmissionError && err.cause instanceof Error
      ? err.cause
      : err
  return (
    cause instanceof CCIPTransactionTooLargeError ||
    (cause instanceof Error &&
      ['encoding overruns Uint8Array', 'too large'].some((e) => cause.message.includes(e)))
  )
}

/**
 * Returns the end of the next slice to try after simulating `instructions[start:end]` failed
 * with `err`, or undefined if `split` doesn't allow splitting on it (or splitting can't help).
 * An instruction error cuts the slice right before the failed instruction, since the ones before
 * it succeeded; other splittable errors (e.g. size) drop the last instruction. A compute-budget
 * instruction (e.g. a heap frame request) configures its transaction for the instruction after it,
 * so a cut never separates the two.
 */
function nextSliceEnd(
  err: unknown,
  instructions: readonly TransactionInstruction[],
  start: number,
  end: number,
  split: SolanaSplitMode,
): number | undefined {
  if (split === 'atomic' || end - start <= 1) return
  if (
    split === 'resource' &&
    !(err instanceof CCIPTransactionTooLargeError) &&
    !isComputeBudgetError(err)
  )
    return
  const failed = getInstructionError(err)?.index
  let next
  if (failed == null || failed < 0 || failed >= end - start) next = end - 1
  // the first instruction fails on its own: a shorter slice would fail the same way
  else if (failed > 0) next = start + failed
  else return
  while (next > start && instructions[next - 1]!.programId.equals(ComputeBudgetProgram.programId))
    next--
  if (next > start) return next
}

/**
 * Sign, simulate, send and confirm as many instructions as possible on each transaction.
 * Each slice is confirmed before the next one is simulated, so a failure in a later slice leaves
 * the earlier ones committed.
 *
 * @param ctx - Context object containing connection and logger
 * @param wallet - Wallet to sign and pay for txs
 * @param unsignedTx - instructions to sign and send
 *   - instructions - Instructions to send; they may not fit all in a single transaction,
 *       in which case they will be split into multiple transactions
 *   - mainIndex - Index of the main instruction
 *   - lookupTables - lookupTables to be used for main instruction
 * A slice too large for v0 is sent as v1 only if the wallet can sign it (see
 * {@link canSignV1Transactions}); otherwise it is too large, and is split or rejected per `split`.
 *
 * @param opts - Optional parameters:
 *   - computeUnits - compute-unit limit for the transaction carrying the main instruction;
 *       other transactions use their simulated consumption
 *   - split - which simulation failures split the instructions across transactions:
 *       `'partial'` (default) any, `'resource'` only compute-budget and transaction-size
 *       failures (program errors are rethrown), `'atomic'` none
 * @returns hash - signature of the transaction carrying the main instruction (the last one if
 *   `mainIndex` is unset); slices - every confirmed transaction with its instruction range
 *
 * @throws {@link CCIPArgumentInvalidError} If `instructions` is empty
 * @throws {@link CCIPPartialTransactionSubmissionError} If a later transaction fails after
 * earlier transactions confirmed; `context.committedSlices` lists them.
 */
export async function simulateAndSendTxs(
  ctx: { connection: Connection } & WithLogger,
  wallet: Wallet,
  { instructions, mainIndex, lookupTables }: Omit<UnsignedSolanaTx, 'family'>,
  { computeUnits, split = 'partial' }: { computeUnits?: number; split?: SolanaSplitMode } = {},
): Promise<{ hash: string; slices: SolanaSentSlice[] }> {
  if (!instructions.length)
    throw new CCIPArgumentInvalidError('instructions', 'must contain at least one instruction')
  const { connection } = ctx
  const allowV1 = canSignV1Transactions(wallet)
  let hash: string | undefined
  let pendingSignature: string | undefined
  const slices: SolanaSentSlice[] = []
  try {
    for (
      let [start, end] = [0, instructions.length];
      start < instructions.length;
      [start, end] = [end, instructions.length]
    ) {
      let ixs, includesMain, addressLookupTableAccounts, simulated
      let loadedAccountsDataSize: number | undefined
      for (;;) {
        ixs = instructions.slice(start, end)
        includesMain = mainIndex != null && start <= mainIndex && mainIndex < end
        addressLookupTableAccounts = includesMain ? lookupTables : undefined
        try {
          const simulation = await simulateTransaction(ctx, {
            payerKey: wallet.publicKey,
            instructions: ixs,
            addressLookupTableAccounts,
            allowV1,
          })
          simulated = simulation.unitsConsumed || 0
          // returned by current RPCs, but not declared in web3.js' response type
          loadedAccountsDataSize = (simulation as { loadedAccountsDataSize?: number })
            .loadedAccountsDataSize
          break
        } catch (err) {
          const next = nextSliceEnd(err, instructions, start, end, split)
          if (next == null) throw err
          end = next
        }
      }

      // precedence: the caller's `computeUnits` (main slice only), then a limit the instructions
      // embed (kept, never doubled), then the simulation when it exceeds the 200k default.
      // An embedded limit is the builder's, sized for its whole transaction: builders that embed
      // one use `split: 'atomic'`, so it never lands on only part of the instructions. Durable-nonce
      // transactions never come here (signed ops refuse nonces), so prepending a limit cannot push
      // `AdvanceNonceAccount` off index 0.
      const embeddedLimit = readComputeUnitLimit(ixs)
      let computeUnitLimit
      if (includesMain && computeUnits != null) computeUnitLimit = computeUnits
      else if (embeddedLimit != null) computeUnitLimit = embeddedLimit
      else if (simulated > 200000) computeUnitLimit = Math.ceil(simulated * 1.1)
      if (embeddedLimit != null && computeUnitLimit === embeddedLimit && simulated > embeddedLimit)
        ctx.logger?.warn(
          `the embedded compute-unit limit (${embeddedLimit}) is below the simulated consumption (${simulated}); the transaction may fail with ComputationalBudgetExceeded`,
        )

      const blockhash = await connection.getLatestBlockhash('confirmed')

      // Prefer a v0 transaction (supports address lookup tables); fall back to a v1
      // transaction (all accounts static, resource limits inlined into the message's
      // transactionConfig, 4096-byte wire limit instead of 1232) when the v0 wire does
      // not fit the packet or v0 can't represent the accounts; a wallet that can't sign v1
      // never gets here, as its simulation already rejected such a slice as too large
      let txV0: VersionedTransaction | undefined
      try {
        const txMsg = new TransactionMessage({
          payerKey: wallet.publicKey,
          recentBlockhash: blockhash.blockhash,
          instructions: computeUnitLimit
            ? withComputeUnitLimit(ixs, computeUnitLimit).instructions
            : ixs,
        })
        txV0 = new VersionedTransaction(txMsg.compileToV0Message(addressLookupTableAccounts))
        if (txV0.serialize().length > PACKET_DATA_SIZE) txV0 = undefined
      } catch {
        txV0 = undefined
      }

      let signature: string
      if (txV0) {
        const signed = await wallet.signTransaction(txV0)
        signature = await connection.sendTransaction(signed)
      } else {
        // v1 budgets 0 for an unset limit instead of a default (SIMD-0385), so always set
        // both from the simulation (up to the per-tx maximums when it didn't report them)
        const messageV1 = compileV1Message({
          payerKey: wallet.publicKey,
          recentBlockhash: blockhash.blockhash,
          instructions: ixs,
          computeUnitLimit:
            computeUnitLimit ?? (simulated ? Math.ceil(simulated * 1.1) : MAX_COMPUTE_UNIT_LIMIT),
          loadedAccountsDataSizeLimit: loadedAccountsDataSize
            ? Math.min(Math.ceil(loadedAccountsDataSize * 1.1), MAX_LOADED_ACCOUNTS_DATA_SIZE_BYTES)
            : MAX_LOADED_ACCOUNTS_DATA_SIZE_BYTES,
        })
        const txV1 = new VersionedTransaction(messageV1)
        // v1 signing flows through the standard tx.sign()/partialSign() paths, which
        // sign the message.serialize() bytes — SerializableMessageV1 provides them
        await wallet.signTransaction(txV1)
        signature = await connection.sendRawTransaction(
          serializeV1Transaction(messageV1, txV1.signatures),
        )
      }
      pendingSignature = signature
      const confirmation = await connection.confirmTransaction(
        { signature, ...blockhash },
        'confirmed',
      )
      if (confirmation.value.err) throw confirmation.value.err
      pendingSignature = undefined
      slices.push({ signature, start, end })
      if (includesMain) hash = signature
    }
    return { hash: hash ?? slices.at(-1)!.signature, slices }
  } catch (error) {
    if (!slices.length) throw error
    throw new CCIPPartialTransactionSubmissionError(slices, {
      cause: error instanceof Error ? error : undefined,
      pendingSignature,
    })
  }
}

/**
 * Convert TokenPool's rate limit to RateLimiterState object.
 * @param input - On-chain rate limiter bucket from the TokenPool IDL.
 * @returns RateLimiterState with capacity, rate, and current tokens, or null if disabled.
 */
export function convertRateLimiter(
  input: TokenPoolChainConfig['inboundRateLimit'],
): RateLimiterState {
  if (!input.cfg.enabled) return null
  const tokens = BigInt(input.tokens.toString())
  const out: RateLimiterState = {
    capacity: BigInt(input.cfg.capacity.toString()),
    rate: BigInt(input.cfg.rate.toString()),
    get tokens() {
      const cur =
        tokens + this.rate * BigInt(Math.floor(Date.now() / 1000) - input.lastUpdated.toNumber())
      if (cur < this.capacity) return cur
      else return this.capacity
    },
  }
  return out
}

/**
 * `getMultipleAccountsInfo` over any number of keys, one page of 100 (the RPC limit) at a time.
 * @param connection - The Solana connection.
 * @param keys - Accounts to read.
 * @returns Each account, or null where it doesn't exist, in the order of `keys`.
 * @internal
 */
export async function getMultipleAccountsInfoPaged(
  connection: Pick<Connection, 'getMultipleAccountsInfo'>,
  keys: readonly PublicKey[],
): Promise<(AccountInfo<Buffer> | null)[]> {
  const accounts: (AccountInfo<Buffer> | null)[] = []
  for (let i = 0; i < keys.length; i += 100)
    accounts.push(...(await connection.getMultipleAccountsInfo(keys.slice(i, i + 100))))
  return accounts
}

/**
 * Reads one account through `getMultipleAccountsInfo`, which `SolanaChain` does not memoize:
 * `SolanaChain` memoizes `connection.getAccountInfo` for 5 s on the shared connection, so a read
 * right after a write would return the account as it was before it. Use this for state a write
 * may just have changed (the pool-group reads, note 45 decision 2).
 * @param connection - The Solana connection.
 * @param address - The account to read.
 * @param config - Commitment or `dataSlice`, as `getMultipleAccountsInfo` takes them.
 * @returns The account, or null when it does not exist.
 * @internal
 */
export async function getAccountInfoFresh(
  connection: Pick<Connection, 'getMultipleAccountsInfo'>,
  address: PublicKey,
  config?: GetMultipleAccountsConfig,
): Promise<AccountInfo<Buffer> | null> {
  const [info] = await connection.getMultipleAccountsInfo([address], config)
  return info ?? null
}
