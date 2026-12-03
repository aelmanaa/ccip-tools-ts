/**
 * Surfpool fork harness shared by the Solana fork suites (`solana/fork.test.ts`, `cct/solana/onboarding.fork.test.ts`).
 *
 * Surfpool forks a live cluster into a local SVM that lazily clones accounts on first read, and
 * exposes `surfnet_*` cheatcodes to overwrite accounts. Suites start one instance per describe
 * block, on a port of their own.
 */
import { type ChildProcess, execSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createServer } from 'node:net'

import {
  type AccountMeta,
  Connection,
  Keypair,
  PublicKey,
  SYSVAR_CLOCK_PUBKEY,
  SYSVAR_RENT_PUBKEY,
  SystemProgram,
  Transaction,
  TransactionInstruction,
  sendAndConfirmTransaction,
} from '@solana/web3.js'

/** Mirrors Surfpool's output to the console when set. */
export const VERBOSE = !!process.env.VERBOSE

export interface SurfpoolInstance {
  host: string
  port: number
  start(): Promise<void>
  stop(): Promise<void>
}

export function isSurfpoolAvailable(): boolean {
  try {
    execSync('surfpool --version', { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

export function createSurfpoolInstance({
  rpcUrl,
  network = 'mainnet',
  host = '127.0.0.1',
  port = 8899,
}: {
  rpcUrl?: string
  network?: 'devnet' | 'mainnet' | 'testnet'
  port?: number
  host?: string
} = {}): SurfpoolInstance {
  let child: ChildProcess | undefined

  return {
    host,
    port,
    async start() {
      const args = [
        'start',
        '--port',
        String(port),
        '--host',
        host,
        '--no-tui',
        '--no-studio',
        '--no-deploy',
        '--ws-port',
        String(port + 1),
        // Surfpool 1.6+ binds a TPU QUIC port (8004 by default): let the OS pick one, so several
        // forks (other suites, other sessions) run side by side
        '--tpu-quic-port',
        '0',
      ]
      if (rpcUrl) {
        args.push('--rpc-url', rpcUrl)
      } else {
        args.push('--network', network)
      }

      const proc = spawn('surfpool', args, { stdio: ['ignore', 'pipe', 'pipe'] })
      child = proc

      // The newest output lines, shown if the fork dies: the tests themselves then only see
      // ECONNREFUSED from every later request.
      const tail: string[] = []
      const keep = (data: Buffer) => {
        tail.push(...String(data).split('\n').filter(Boolean))
        tail.splice(0, tail.length - 40)
      }
      proc.stdout.on('data', (data: Buffer) => {
        keep(data)
        if (VERBOSE) process.stdout.write(`[surfpool] ${String(data)}`)
      })
      proc.stderr.on('data', (data: Buffer) => {
        keep(data)
        if (VERBOSE) process.stderr.write(`[surfpool] ${String(data)}`)
      })
      proc.on('exit', (code, signal) => {
        if (child !== proc) return // stopped by stop()
        child = undefined
        console.error(
          `surfpool on port ${port} exited unexpectedly (code ${code}, signal ${signal}); last output:\n` +
            tail.map((line) => `  [surfpool] ${line}`).join('\n'),
        )
      })

      // Wait for RPC to become ready
      const url = `http://${host}:${port}`
      const deadline = Date.now() + 60_000
      while (Date.now() < deadline) {
        if (child !== proc) throw new Error(`Surfpool exited before it served ${url}`)
        try {
          const res = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getVersion', params: [] }),
          })
          if (res.ok) return
        } catch {
          // not ready yet
        }
        await new Promise((r) => setTimeout(r, 500))
      }
      throw new Error(`Surfpool did not become ready within 60s at ${url}`)
    },

    async stop() {
      if (!child) return
      const proc = child
      child = undefined

      return new Promise<void>((resolve) => {
        const timeout = setTimeout(() => {
          proc.kill('SIGKILL')
          resolve()
        }, 5_000)

        proc.on('exit', () => {
          clearTimeout(timeout)
          resolve()
        })

        proc.kill('SIGTERM')
      })
    },
  }
}

/**
 * Tears down the web3.js websocket BEFORE stopping surfpool. Sends confirm through it
 * (connection.confirmTransaction), and web3.js hands its client `max_reconnects: Infinity` — once
 * surfpool is gone the client would retry the dead socket every second forever, keeping the test
 * process alive long after every test has passed. There is no public accessor for the client, so
 * this pokes the private field, but only through its public CommonClient API
 * (setAutoReconnect/close).
 */
export function closeWebSocket(connection: Connection | undefined) {
  const wsClient = (
    connection as unknown as
      | {
          _rpcWebSocket?: {
            setAutoReconnect?: (enable: boolean) => void
            close?: (code?: number, data?: string) => void
          }
        }
      | undefined
  )?._rpcWebSocket
  wsClient?.setAutoReconnect?.(false)
  try {
    wsClient?.close?.(1000, 'fork tests done')
  } catch {
    // socket already gone
  }
}

/** Sends a raw JSON-RPC request to the fork, for the `surfnet_*` cheatcodes web3.js doesn't wrap. */
export async function surfnetRequest(
  connection: Connection,
  method: string,
  params: unknown[],
): Promise<unknown> {
  const res = await fetch(connection.rpcEndpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  })
  const body = (await res.json()) as { result?: unknown; error?: { message: string } }
  if (body.error) throw new Error(`${method} failed: ${body.error.message}`)
  return body.result
}

/**
 * Copies the upstream rent sysvar into the fork. Surfpool synthesizes rent from its local SVM
 * defaults instead of cloning the cluster's sysvar, so accounts created upstream can fail Anchor's
 * rent-exemption check on the fork.
 */
export async function syncRentSysvar(fork: Connection, upstreamUrl: string): Promise<void> {
  const rent = await new Connection(upstreamUrl, 'confirmed').getAccountInfo(SYSVAR_RENT_PUBKEY)
  if (!rent) throw new Error('upstream rent sysvar not found')
  await surfnetRequest(fork, 'surfnet_setAccount', [
    SYSVAR_RENT_PUBKEY.toBase58(),
    {
      data: rent.data.toString('hex'),
      lamports: rent.lamports,
      owner: rent.owner.toBase58(),
      executable: rent.executable,
    },
  ])
  const forkRent = await fork.getAccountInfo(SYSVAR_RENT_PUBKEY)
  if (!forkRent?.data.equals(rent.data)) throw new Error('fork rent sysvar does not match upstream')
}

/**
 * Starts Surfpool forking `upstreamUrl` and connects to it, with the upstream rent settings.
 * Call {@link stopFork} in `after`.
 */
export async function startFork({
  upstreamUrl,
  port,
}: {
  upstreamUrl: string
  /** Preferred RPC port (the websocket takes the next one); a taken pair falls back to a free one. */
  port?: number
}): Promise<{ surfpool: SurfpoolInstance; connection: Connection }> {
  // several sessions run forks on one machine: a fixed port collides
  const free = port !== undefined && (await portFree(port)) && (await portFree(port + 1))
  const surfpool = createSurfpoolInstance({
    rpcUrl: upstreamUrl,
    port: free ? port : await freePortPair(),
  })
  await surfpool.start()
  const connection = new Connection(`http://${surfpool.host}:${surfpool.port}`, {
    commitment: 'confirmed',
    wsEndpoint: `ws://${surfpool.host}:${surfpool.port + 1}`,
  })
  await syncRentSysvar(connection, upstreamUrl)
  return { surfpool, connection }
}

/** Whether `port` can be bound on 127.0.0.1 right now. */
function portFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = createServer()
    server.once('error', () => resolve(false))
    server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)))
  })
}

/** A port the OS reports free whose successor is free too (RPC and websocket). */
async function freePortPair(): Promise<number> {
  for (;;) {
    const server = createServer()
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    await new Promise((resolve) => server.close(resolve))
    const port = typeof address === 'object' && address ? address.port : 0
    if (port && port < 65_535 && (await portFree(port + 1))) return port
  }
}

/** How long a stop waits for web3.js confirmation polls still in flight to settle. */
const SETTLE_MS = 1_500

/**
 * Closes the fork's websocket, then stops Surfpool; see {@link closeWebSocket}. A web3.js
 * `confirmTransaction` can leave one block-height poll in flight after it resolves: the stop waits
 * for it first, so no fetch fails after the suite ended.
 */
export async function stopFork(fork: {
  surfpool?: SurfpoolInstance
  connection?: Connection
}): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, SETTLE_MS))
  closeWebSocket(fork.connection)
  await fork.surfpool?.stop()
}

const BPF_LOADER_UPGRADEABLE = new PublicKey('BPFLoaderUpgradeab1e11111111111111111111111')
/** `UpgradeableLoaderState::ProgramData` header: tag, last-deploy slot, `Option<authority>`. */
const PROGRAM_DATA_HEADER = 45
/** `UpgradeableLoaderState::Buffer` header: tag, `Option<authority>`. */
const BUFFER_HEADER = 37
/** The smallest extend worth a transaction (the Go helper's minimum, note 15). */
const MIN_EXTEND = 10_240
/** The runbook's Devnet extend (`EXTEND_LIKE_DEVNET=1`). */
const DEVNET_EXTEND = 204_800

/** A loader instruction: bincode u32 tag, then `extra`. */
const loaderIx = (tag: number, keys: AccountMeta[], extra: Buffer = Buffer.alloc(0)) => {
  const data = Buffer.alloc(4)
  data.writeUInt32LE(tag, 0)
  return new TransactionInstruction({
    programId: BPF_LOADER_UPGRADEABLE,
    keys,
    data: Buffer.concat([data, extra]),
  })
}
const w = (pubkey: PublicKey): AccountMeta => ({ pubkey, isSigner: false, isWritable: true })
const r = (pubkey: PublicKey): AccountMeta => ({ pubkey, isSigner: false, isWritable: false })

/** Waits until the fork's slot passes `slot`. */
async function waitPastSlot(connection: Connection, slot: number): Promise<void> {
  for (let i = 0; i < 100; i++) {
    if ((await connection.getSlot('confirmed')) > slot) return
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  throw new Error(`the fork did not pass slot ${slot}`)
}

/** Sends one transaction signed by `signers` (the first pays) and returns its confirmed slot. */
async function sendIx(
  connection: Connection,
  ix: TransactionInstruction,
  signers: Keypair[],
): Promise<number> {
  const sig = await sendAndConfirmTransaction(connection, new Transaction().add(ix), signers, {
    commitment: 'confirmed',
  })
  const tx = await connection.getTransaction(sig, {
    commitment: 'confirmed',
    maxSupportedTransactionVersion: 0,
  })
  return tx?.slot ?? (await connection.getSlot('confirmed'))
}

/** What {@link upgradeForkProgram} did. */
export type ForkUpgrade = {
  /** `'loader'`: ExtendProgram (when needed) and Upgrade; `'writeProgram'`: the Surfpool fallback. */
  method: 'loader' | 'writeProgram'
  /** Bytes the ProgramData grew by; 0 when the extend was skipped. */
  extendedBy: number
  /** sha256 of the ELF bytes now in the ProgramData. */
  sha256: string
}

/**
 * Polls `read` until `done` holds (a fork read can trail a confirmation), up to `ms`.
 * @returns The last value read.
 */
export async function pollFork<T>(
  read: () => Promise<T>,
  done: (value: T) => boolean,
  ms = 10_000,
): Promise<T> {
  const until = Date.now() + ms
  for (;;) {
    const value = await read()
    if (done(value) || Date.now() > until) return value
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
}

/**
 * Upgrades `program` in place ON THE FORK ONLY, with the loader instructions the Devnet upgrade
 * uses (S8 §5.2): reads the program and its ProgramData (Surfpool clones them), makes `authority`
 * the upgrade authority (`surfnet_setProgramAuthority`), writes a buffer holding `so`
 * (`surfnet_setAccount`), extends the ProgramData when the ELF needs more room
 * (`ExtendProgram`, at least 10,240 bytes, or 204,800 with `EXTEND_LIKE_DEVNET=1`), then, in a later
 * slot, `Upgrade`. `ready` is polled (up to 10 s) until the new program answers; the ELF hash in
 * the ProgramData must equal `sha256`. If the loader path is refused, the ELF is written with
 * Surfpool's `surfnet_writeProgram` instead (reported in `method`); `ready` and the hash still
 * have to pass.
 *
 * @throws if the program is not upgradeable, `ready` never answers, or the hash differs
 */
export async function upgradeForkProgram(
  connection: Connection,
  opts: {
    program: PublicKey
    so: Buffer
    /** Pays and signs; made the upgrade authority on the fork. */
    authority: Keypair
    /** The pinned sha256 (hex) of `so`. */
    sha256: string
    /** Resolves `true` once the new program answers (a feature probe). */
    ready: () => Promise<boolean>
  },
): Promise<ForkUpgrade> {
  const { program, so, authority } = opts
  const hash = (b: Buffer) => createHash('sha256').update(b).digest('hex')
  if (hash(so) !== opts.sha256)
    throw new Error('the program binary does not match its pinned sha256')
  const account = await connection.getAccountInfo(program)
  if (!account?.owner.equals(BPF_LOADER_UPGRADEABLE))
    throw new Error(`${program.toBase58()} is not an upgradeable program`)
  const [programData] = PublicKey.findProgramAddressSync(
    [program.toBuffer()],
    BPF_LOADER_UPGRADEABLE,
  )
  const before = await connection.getAccountInfo(programData)
  if (!before) throw new Error('the ProgramData cannot be read')
  await surfnetRequest(connection, 'surfnet_setProgramAuthority', [
    program.toBase58(),
    authority.publicKey.toBase58(),
  ])
  let method: ForkUpgrade['method'] = 'loader'
  let extendedBy = 0
  try {
    const buffer = Keypair.generate().publicKey
    const header = Buffer.alloc(BUFFER_HEADER)
    header.writeUInt32LE(1, 0)
    header.writeUInt8(1, 4)
    authority.publicKey.toBuffer().copy(header, 5)
    const data = Buffer.concat([header, so])
    await surfnetRequest(connection, 'surfnet_setAccount', [
      buffer.toBase58(),
      {
        data: data.toString('hex'),
        lamports: await connection.getMinimumBalanceForRentExemption(data.length),
        owner: BPF_LOADER_UPGRADEABLE.toBase58(),
        executable: false,
      },
    ])
    const needed = PROGRAM_DATA_HEADER + so.length - before.data.length
    let extendSlot = await connection.getSlot('confirmed')
    if (needed > 0) {
      extendedBy = process.env.EXTEND_LIKE_DEVNET
        ? Math.max(needed, DEVNET_EXTEND)
        : Math.max(needed, MIN_EXTEND)
      const bytes = Buffer.alloc(4)
      bytes.writeUInt32LE(extendedBy, 0)
      // ExtendProgramChecked (9) names the authority; plain ExtendProgram (6) is refused once the
      // checked variant is active
      try {
        extendSlot = await sendIx(
          connection,
          loaderIx(
            9,
            [
              w(programData),
              w(program),
              { pubkey: authority.publicKey, isSigner: true, isWritable: false },
              r(SystemProgram.programId),
              { pubkey: authority.publicKey, isSigner: true, isWritable: true },
            ],
            bytes,
          ),
          [authority],
        )
      } catch (err) {
        // only "the loader does not know instruction 9" falls back to the plain extend
        if (!/invalid instruction data|InvalidInstructionData/i.test(String(err))) throw err
        extendSlot = await sendIx(
          connection,
          loaderIx(
            6,
            [
              w(programData),
              w(program),
              r(SystemProgram.programId),
              { pubkey: authority.publicKey, isSigner: true, isWritable: true },
            ],
            bytes,
          ),
          [authority],
        )
      }
    }
    // an upgrade in the slot of the extend is refused: a later slot, another transaction
    await waitPastSlot(connection, extendSlot)
    await sendIx(
      connection,
      loaderIx(3, [
        w(programData),
        w(program),
        w(buffer),
        w(authority.publicKey),
        r(SYSVAR_RENT_PUBKEY),
        r(SYSVAR_CLOCK_PUBKEY),
        { pubkey: authority.publicKey, isSigner: true, isWritable: false },
      ]),
      [authority],
    )
  } catch (err) {
    // the cheatcode writes the ELF without the loader path the Devnet upgrade takes: an explicit
    // opt-in only (a Surfpool that refuses the loader), never a silent fallback (review S8a minor 3)
    if (!process.env.FORK_UPGRADE_ALLOW_WRITE_PROGRAM) throw err
    if (VERBOSE) console.log('loader upgrade refused, using surfnet_writeProgram:', err)
    method = 'writeProgram'
    await surfnetRequest(connection, 'surfnet_writeProgram', [
      program.toBase58(),
      so.toString('hex'),
      0,
      authority.publicKey.toBase58(),
    ])
  }
  // a program deployed in slot N runs from N+1: poll, keeping the last answer for the failure
  let last: unknown
  for (let i = 0; ; i++) {
    try {
      if (await opts.ready()) break
      last = 'not ready'
    } catch (err) {
      last = err
    }
    if (i >= 50)
      throw new Error(
        `the upgraded program does not answer (${method}): ${last instanceof Error ? last.message : String(last)}`,
      )
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  // a fork read can trail the confirmation: poll the ProgramData until it holds the new ELF
  let sha256 = ''
  for (let i = 0; i < 50 && sha256 !== opts.sha256; i++) {
    if (i) await new Promise((resolve) => setTimeout(resolve, 200))
    const after = await connection.getAccountInfo(programData, 'confirmed')
    const elf = after?.data.subarray(PROGRAM_DATA_HEADER, PROGRAM_DATA_HEADER + so.length)
    sha256 = elf ? hash(Buffer.from(elf)) : ''
  }
  if (sha256 !== opts.sha256)
    throw new Error(
      `the ProgramData ELF hashes to ${sha256}, not the pinned ${opts.sha256} (${method})`,
    )
  return { method, extendedBy, sha256 }
}
