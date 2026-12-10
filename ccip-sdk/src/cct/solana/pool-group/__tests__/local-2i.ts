/**
 * The local-validator harness of the 2i release gate (S11, note 40): a `solana-test-validator`
 * (the active 3.1.10 release) with the final 2i pool program and the CCIP programs built at the same
 * commit loaded at their declared ids, and a snapshot of the program repo's traffic environment
 * (router, fee quoter, offramp, committee verifier, executor, RMN, three burn-mint pools with their
 * lookup tables, one EVM lane on Sepolia) preloaded as accounts. Nothing reads a remote cluster.
 *
 * Inputs, all outside the repository (`POOL_GROUPS_2I_GATE_DIR`, default
 * `~/projects/docs-cct-foundry-notes/solana-groups/runs/45-sdk-final-fork`; round 1-2 used
 * `runs/40-sdk-fork-gate` with programs at 8047eab):
 * - `snapshot/env.json` and `snapshot/accounts/*.json`: the environment, exported by the program
 *   repo's Go test env (`TestEnv.WithTrafficConfig`), lookup tables made active from slot 0;
 * - `programs/*.so`: the CCIP programs built at the pool program's commit;
 * - the pool program itself: `POOL_GROUPS_2I_SO` (default: the gate's v1 artifact), pinned by sha256.
 *
 * The suites skip when the inputs are missing, unless fork tests are requested (`FORK_TESTS=1`).
 * One validator runs at a time on this machine: {@link startLocal2i} takes a lock directory and waits
 * for the 1-minute load to drop under 12 before it starts; each run checks the RPC answers with the
 * identity its own ledger generated, so two suites never share one validator.
 */

import { type ChildProcess, execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { homedir, loadavg, tmpdir } from 'node:os'
import { join } from 'node:path'

import { Wallet as AnchorWallet } from '@coral-xyz/anchor'
import {
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  Transaction,
  TransactionInstruction,
  sendAndConfirmTransaction,
} from '@solana/web3.js'
import bs58 from 'bs58'

import { networkInfo } from '../../../../networks.ts'
import { SolanaChain } from '../../../../solana/index.ts'
import { SIMULATION_PAYER } from '../../../../solana/utils.ts'

export const GATE_DIR =
  process.env.POOL_GROUPS_2I_GATE_DIR ??
  join(homedir(), 'projects/docs-cct-foundry-notes/solana-groups/runs/45-sdk-final-fork')

/**
 * The 2i-e pool program (SDK stage 2i-e, review 46-B M-1: the SDK's fork tests run on the 2i-e
 * binary). Default: the 2i-e fix-round-1 v1 build (`62a8007`; `19508f7` adds docs and test evidence
 * only, so the program is the same), local program id. The gate's cold build replaces it through
 * `POOL_GROUPS_2I_SO` with its sha256 in `POOL_GROUPS_2I_SHA256`. The 2i-d gate used
 * `runs/2i-d-gate/artifacts/burnmint_token_pool-9aa10b7-v1.so` (`a82f15d5…`).
 */
export const POOL_GROUPS_2I_SO =
  process.env.POOL_GROUPS_2I_SO ??
  join(
    homedir(),
    'projects/docs-cct-foundry-notes/solana-groups/runs/2i-e/artifacts/burnmint_token_pool-2ie-fr1-v1.so',
  )
export const POOL_GROUPS_2I_SHA256 =
  process.env.POOL_GROUPS_2I_SHA256 ??
  '0c174e01a6da6d43a9662914f095f025f5121c8d325276f4f64d3bd9e03afdaf'
/**
 * The same sources with `short-governance-delays` (test only). Default: the 9aa10b7 build (its
 * suite, `gate2i-exit`, exercises exits, not the mint copy). A gate replaces it through
 * `POOL_GROUPS_2I_SHORT_SO` with its sha256 in `POOL_GROUPS_2I_SHORT_SHA256`.
 */
export const POOL_GROUPS_2I_SHORT_SO =
  process.env.POOL_GROUPS_2I_SHORT_SO ??
  join(
    homedir(),
    'projects/docs-cct-foundry-notes/solana-groups/runs/2i-d-gate/artifacts/burnmint_token_pool-9aa10b7-short-delays.so',
  )
export const POOL_GROUPS_2I_SHORT_SHA256 =
  process.env.POOL_GROUPS_2I_SHORT_SHA256 ??
  'e1abaded543d578e06187281e95e8d4bc6b7497774d600110dc1787c98a2ebd5'

/** The 64-lock limit of every public cluster: the validator would otherwise allow 128. */
const INCREASE_TX_ACCOUNT_LOCK_LIMIT = '9LZdXeKGeBV6hRLdxS1rHbHoEUsKqesCC2ZAPTPKJAbK'
const BPF_LOADER_UPGRADEABLE = new PublicKey('BPFLoaderUpgradeab1e11111111111111111111111')

/** The local program ids (the program repo's `Anchor.toml`). */
export const LOCAL_PROGRAMS = {
  burnmintPool: '41FGToCmdaWa1dgZLKFAjvmx6e6AjVTX7SVRibvsMGVB',
  router: 'Ccip842gzYHhvdDkSyi2YVCoAWPbYJoApMFzSxQroE9C',
  feeQuoter: 'FeeQPGkKDeRV1MgoYfMH6L8o3KeuYjwUZrgn4LRKfjHi',
  offramp: 'off43sBHBsmWTU6VbfwKYCNwyJ4rSDhunYvz3QL7bF9',
  rmnRemote: 'RmnXLft1mSEwDgMKu2okYuHkiazxntFFcZFrrcXxYg7',
  committeeVerifier: 'CV2s8jsYhx9th8pyZ4pN7apLELAB42e5j4XqWhqTdWCm',
  executor: 'Exex3nkLcxMFASH75gudot5ZSQXUMRc8BrYaYHTDJrt4',
  testPolicyEngine: '5rqi9zBcyd7dRUJpV7QmzefMp9J6SGNEza8JtW5nijFm',
  testCcipReceiver: 'GsgXbSfG226vCVMfamUhwFgY4kF9HkNiu3wk8Ho8cky5',
} as const

/** The `.so` file name of each program under `programs/`. */
const PROGRAM_FILES: Record<Exclude<keyof typeof LOCAL_PROGRAMS, 'burnmintPool'>, string> = {
  router: 'ccip_router.so',
  feeQuoter: 'fee_quoter.so',
  offramp: 'ccip_offramp.so',
  rmnRemote: 'rmn_remote.so',
  committeeVerifier: 'committee_verifier.so',
  executor: 'executor.so',
  testPolicyEngine: 'test_policy_engine.so',
  testCcipReceiver: 'test_ccip_receiver.so',
}

/** What `snapshot/env.json` holds. */
export type Local2iEnv = {
  evmChainSelector: string | number
  svmChainSelector: string | number
  programs: Record<string, string>
  tokens: Record<
    'token0' | 'token1' | 'token2',
    { mint: string; program: string; lookupTable: string }
  >
  wsol: string
  link: string
  ccipSendLookupTable: string
  offrampLookupTable: string
  keys: Record<
    | 'admin'
    | 'ccipAdmin'
    | 'user'
    | 'token0Admin'
    | 'token1Admin'
    | 'token2Admin'
    | 'feeAggregator',
    string
  >
}

const snapshotDir = () => join(GATE_DIR, 'snapshot')

/**
 * Whether the gate's inputs are present (the suites skip without them).
 * @throws when fork tests are requested (`FORK_TESTS=1`) and an input is missing
 */
export const hasLocal2i = (): boolean => {
  const missing = [
    join(snapshotDir(), 'env.json'),
    POOL_GROUPS_2I_SO,
    ...Object.values(PROGRAM_FILES).map((f) => join(GATE_DIR, 'programs', f)),
  ].filter((p) => !existsSync(p))
  if (!missing.length) return true
  if (process.env.FORK_TESTS)
    throw new Error(`fork tests requested, but gate inputs are missing: ${missing.join(', ')}`)
  return false
}

const sha256 = (b: Buffer) => createHash('sha256').update(b).digest('hex')

/** A running local validator with the 2i environment. */
export type Local2i = {
  rpcUrl: string
  connection: Connection
  chain: SolanaChain
  env: Local2iEnv
  /** The environment's keys (test keys of the program repo). */
  keys: Record<keyof Local2iEnv['keys'], Keypair>
  pool: PublicKey
  router: PublicKey
  evm: bigint
  /** A new funded keypair. */
  funded(sol?: number): Promise<Keypair>
  fund(to: PublicKey, sol?: number): Promise<void>
  /** Upgrades the pool program in place to `so` (Admin is the upgrade authority). */
  upgradePool(so: string): Promise<void>
  stop(): Promise<void>
}

export const wallet = (k: Keypair) => new AnchorWallet(k)

const LOCK = join(tmpdir(), 'ccip-sdk-gate40-validator.lock')

function holderAlive(): boolean {
  let pid: number
  try {
    pid = Number(readFileSync(join(LOCK, 'pid'), 'utf8'))
  } catch {
    // a holder writes its pid right after taking the lock: a missing pid is a fresh lock, unless old
    try {
      return Date.now() - statSync(LOCK).mtimeMs < 30_000
    } catch {
      return false
    }
  }
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

async function acquireLock(): Promise<void> {
  for (;;) {
    try {
      mkdirSync(LOCK)
      writeFileSync(join(LOCK, 'pid'), String(process.pid))
      return
    } catch {
      if (!holderAlive()) rmSync(LOCK, { recursive: true, force: true })
      else await new Promise((r) => setTimeout(r, 5_000))
    }
  }
}
const releaseLock = () => rmSync(LOCK, { recursive: true, force: true })

async function waitForLoad(): Promise<void> {
  while (loadavg()[0]! > 12) await new Promise((r) => setTimeout(r, 15_000))
}

const secretFile = (dir: string, name: string, k: Keypair) => {
  const path = join(dir, `${name}.json`)
  writeFileSync(path, JSON.stringify([...k.secretKey]), { mode: 0o600 })
  return path
}

/**
 * Starts the validator with the snapshot and the programs.
 * @param opts - `poolSo`: the pool program binary to start with (default: the 2i artifact);
 *   `poolSha256`: its pin, checked when given; `rpcPort`: the RPC port (the websocket takes the next).
 */
export async function startLocal2i(
  opts: {
    poolSo?: string
    poolSha256?: string
    rpcPort?: number
    /** More validator args (e.g. Squads v4 and its config, F-6), given the run's work directory. */
    extraArgs?: (work: string) => string[]
  } = {},
): Promise<Local2i> {
  const env = JSON.parse(readFileSync(join(snapshotDir(), 'env.json'), 'utf8')) as Local2iEnv
  const keys = Object.fromEntries(
    Object.entries(env.keys).map(([k, v]) => [k, Keypair.fromSecretKey(bs58.decode(v))]),
  ) as Local2i['keys']
  const poolSo = opts.poolSo ?? POOL_GROUPS_2I_SO
  const poolSha = opts.poolSha256 ?? (opts.poolSo ? undefined : POOL_GROUPS_2I_SHA256)
  if (poolSha && sha256(readFileSync(poolSo)) !== poolSha)
    throw new Error(`${poolSo} does not match its pinned sha256`)

  await acquireLock()
  let child: ChildProcess | undefined
  const work = mkdtempSync(join(tmpdir(), 'gate40-'))
  try {
    await waitForLoad()
    const adminFile = secretFile(work, 'admin', keys.admin)
    const rpcPort = opts.rpcPort ?? 18_999
    const args = [
      '--reset',
      '--quiet',
      '--ledger',
      join(work, 'ledger'),
      '--rpc-port',
      String(rpcPort),
      '--faucet-port',
      String(rpcPort + 3),
      '--gossip-port',
      String(rpcPort + 4),
      '--dynamic-port-range',
      `${rpcPort + 10}-${rpcPort + 40}`,
      '--limit-ledger-size',
      '50000000',
      '--deactivate-feature',
      INCREASE_TX_ACCOUNT_LOCK_LIMIT,
      '--account-dir',
      join(snapshotDir(), 'accounts'),
      '--upgradeable-program',
      LOCAL_PROGRAMS.burnmintPool,
      poolSo,
      adminFile,
    ]
    for (const [name, file] of Object.entries(PROGRAM_FILES))
      args.push(
        '--upgradeable-program',
        LOCAL_PROGRAMS[name as keyof typeof PROGRAM_FILES],
        join(GATE_DIR, 'programs', file),
        adminFile,
      )
    args.push(...(opts.extraArgs?.(work) ?? []))
    // a validator left behind by a crashed suite would answer on the port instead of this one
    const stale = execFileSync('sh', ['-c', `lsof -ti tcp:${rpcPort} -sTCP:LISTEN || true`])
      .toString()
      .trim()
    if (stale)
      throw new Error(`port ${rpcPort} is taken by pid ${stale}: stop that validator first`)
    child = spawn('solana-test-validator', args, { stdio: 'ignore', cwd: work })
    const rpcUrl = `http://127.0.0.1:${rpcPort}`
    const connection = new Connection(rpcUrl, {
      commitment: 'confirmed',
      wsEndpoint: `ws://127.0.0.1:${rpcPort + 1}`,
    })
    let up = false
    for (let i = 0; i < 240 && !up; i++) {
      await new Promise((r) => setTimeout(r, 500))
      try {
        up = (await connection.getSlot('confirmed')) >= 3
      } catch {
        // not yet
      }
    }
    if (!up || child.exitCode !== null) throw new Error('the local validator did not start')
    // `getIdentity` (raw RPC: web3.js has no typed method for it)
    const res = await fetch(rpcUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getIdentity' }),
    })
    const answering = ((await res.json()) as { result?: { identity?: string } }).result?.identity
    // the identity this run's ledger generated: the suite talks to this validator and no other
    // (round 1 had two suites share one through a port race)
    const identity = Keypair.fromSecretKey(
      Uint8Array.from(
        JSON.parse(
          readFileSync(join(work, 'ledger', 'validator-keypair.json'), 'utf8'),
        ) as number[],
      ),
    )
    if (answering !== identity.publicKey.toBase58())
      throw new Error(
        `port ${rpcPort} is served by validator ${answering}, not the one this suite started: stop it first`,
      )

    const fund = async (to: PublicKey, sol = 100) => {
      const sig = await connection.requestAirdrop(to, sol * LAMPORTS_PER_SOL)
      const bh = await connection.getLatestBlockhash('confirmed')
      await connection.confirmTransaction({ signature: sig, ...bh }, 'confirmed')
    }
    await Promise.all(
      [...Object.values(keys).map((k) => k.publicKey), SIMULATION_PAYER].map((k) => fund(k, 1_000)),
    )
    const chain = new SolanaChain(connection, networkInfo('solana-devnet'), {
      apiClient: null,
      logger: quietLogger,
    })
    // pools are deployed by their mint authority (onboardToken), as on Devnet: the upgrade
    // authority allows self-served pools once
    await setSelfServed(connection, keys.admin, true)
    // the Router's OffRamp marker is re-created here (not preloaded): the SDK finds OffRamps from
    // the marker's transactions, which a preloaded account has none of
    await addOffRamp(connection, keys.ccipAdmin, BigInt(env.evmChainSelector))
    const stopped = { done: false }
    const local: Local2i = {
      rpcUrl,
      connection,
      chain,
      env,
      keys,
      pool: new PublicKey(LOCAL_PROGRAMS.burnmintPool),
      router: new PublicKey(LOCAL_PROGRAMS.router),
      evm: BigInt(env.evmChainSelector),
      fund,
      async funded(sol = 100) {
        const k = Keypair.generate()
        await fund(k.publicKey, sol)
        return k
      },
      async upgradePool(so: string) {
        const dir = mkdtempSync(join(work, 'upgrade-'))
        const authority = secretFile(dir, 'authority', keys.admin)
        // the CLI extends the program data when the new binary is larger
        execFileSync(
          'solana',
          [
            'program',
            'deploy',
            '--url',
            rpcUrl,
            '--keypair',
            authority,
            '--upgrade-authority',
            authority,
            '--program-id',
            LOCAL_PROGRAMS.burnmintPool,
            so,
          ],
          { stdio: 'pipe', timeout: 600_000 },
        )
        rmSync(dir, { recursive: true, force: true })
        // a deploy takes effect the slot after
        const slot = await connection.getSlot('confirmed')
        while ((await connection.getSlot('confirmed')) < slot + 2)
          await new Promise((r) => setTimeout(r, 200))
      },
      async stop() {
        if (stopped.done) return
        stopped.done = true
        await new Promise((r) => setTimeout(r, 1_000))
        child?.kill('SIGTERM')
        await new Promise((r) => setTimeout(r, 1_500))
        if (child && child.exitCode === null) child.kill('SIGKILL')
        rmSync(work, { recursive: true, force: true })
        releaseLock()
      },
    }
    return local
  } catch (err) {
    child?.kill('SIGKILL')
    rmSync(work, { recursive: true, force: true })
    releaseLock()
    throw err
  }
}

/** Debug and info stay silent; warnings and errors print (`VERBOSE=1` prints everything). */
export const quietLogger = {
  debug: (...a: unknown[]) => void (process.env.VERBOSE && console.debug(...a)),
  info: (...a: unknown[]) => void (process.env.VERBOSE && console.info(...a)),
  log: (...a: unknown[]) => void (process.env.VERBOSE && console.log(...a)),
  warn: (...a: unknown[]) => console.warn(...a),
  error: (...a: unknown[]) => console.error(...a),
}

/** `update_self_served_allowed` on the pool program's global config (its upgrade authority). */
export async function setSelfServed(connection: Connection, admin: Keypair, allowed: boolean) {
  const pool = new PublicKey(LOCAL_PROGRAMS.burnmintPool)
  const [config] = PublicKey.findProgramAddressSync([Buffer.from('config')], pool)
  const [programData] = PublicKey.findProgramAddressSync([pool.toBuffer()], BPF_LOADER_UPGRADEABLE)
  const ix = new TransactionInstruction({
    programId: pool,
    keys: [
      { pubkey: config, isSigner: false, isWritable: true },
      { pubkey: admin.publicKey, isSigner: true, isWritable: false },
      { pubkey: pool, isSigner: false, isWritable: false },
      { pubkey: programData, isSigner: false, isWritable: false },
    ],
    data: Buffer.from([210, 165, 57, 132, 64, 203, 100, 73, allowed ? 1 : 0]),
  })
  await sendAndConfirmTransaction(connection, new Transaction().add(ix), [admin], {
    commitment: 'confirmed',
  })
}

/** Router `add_offramp(source, offramp)` by the Router owner. */
async function addOffRamp(connection: Connection, owner: Keypair, source: bigint) {
  const router = new PublicKey(LOCAL_PROGRAMS.router)
  const offramp = new PublicKey(LOCAL_PROGRAMS.offramp)
  const le = Buffer.alloc(8)
  le.writeBigUInt64LE(source)
  const [marker] = PublicKey.findProgramAddressSync(
    [Buffer.from('allowed_offramp'), le, offramp.toBuffer()],
    router,
  )
  const [config] = PublicKey.findProgramAddressSync([Buffer.from('config')], router)
  const ix = new TransactionInstruction({
    programId: router,
    keys: [
      { pubkey: marker, isSigner: false, isWritable: true },
      { pubkey: config, isSigner: false, isWritable: false },
      { pubkey: owner.publicKey, isSigner: true, isWritable: true },
      {
        pubkey: new PublicKey('11111111111111111111111111111111'),
        isSigner: false,
        isWritable: false,
      },
      // not read by the Router: it puts the OffRamp among the transaction's keys, where the
      // discovery finds it (on a live cluster, the OffRamp's own executions do)
      { pubkey: offramp, isSigner: false, isWritable: false },
    ],
    data: Buffer.concat([
      Buffer.from([164, 255, 154, 96, 204, 239, 24, 2]),
      le,
      offramp.toBuffer(),
    ]),
  })
  await sendAndConfirmTransaction(connection, new Transaction().add(ix), [owner], {
    commitment: 'confirmed',
  })
}

/** The upgrade authority of the pool program data (a sanity read). */
export async function programDataAuthority(
  connection: Connection,
  program: PublicKey,
): Promise<PublicKey | null> {
  const [programData] = PublicKey.findProgramAddressSync(
    [program.toBuffer()],
    BPF_LOADER_UPGRADEABLE,
  )
  const info = await connection.getAccountInfo(programData)
  if (!info || info.data[12] !== 1) return null
  return new PublicKey(info.data.subarray(13, 45))
}

/** Lists the snapshot's account files (for a test that inspects the environment). */
export const snapshotAccounts = () => readdirSync(join(snapshotDir(), 'accounts'))

/**
 * Stops what a suite started, in order, skipping what its `before` never assigned (a failed start
 * must still release the validator and its lock).
 */
export async function stopAll(...items: ({ stop(): Promise<void> } | undefined)[]): Promise<void> {
  for (const item of items) await item?.stop()
}
