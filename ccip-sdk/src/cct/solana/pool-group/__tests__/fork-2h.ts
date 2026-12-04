/**
 * The shared 2h setup of the pool-group fork suites (S8 §5.2, M6): upgrade the Devnet pool-groups
 * program in place ON THE FORK to the 2h binary (5c9cfb9), then migrate the fixture groups with the
 * program's permissionless instructions through the S8d ops. After the real Devnet upgrade the probe finds `parity2h` and the
 * upgrade does nothing.
 *
 * The binary is not in the repository: `POOL_GROUPS_2H_SO` names it (default: the artifact in
 * `~/projects/docs-cct-foundry-notes`, provenance in its `.BUILD.md` sidecar); the suites skip when
 * it is missing, unless fork tests are requested (`FORK_TESTS=1` or `POOL_GROUPS_2H_SO` set): then
 * {@link has2hBinary} throws, so a missing binary fails loudly.
 *
 * Since S8d the migration and the binding run through the real ops (`migratePoolGroup`,
 * `migratePoolGroupRecords`, `migratePoolGroupLanes`, `bindPoolGroupRateLimitDecimals`). Two
 * test-only differences remain:
 * - RATE_LIMIT_ROLE comes from a role-table cheatcode (`surfnet_setAccount`) for the binding run:
 *   the fork has no key of a real role holder;
 * - a group no lane draws RATE_LIMIT from is bound at 9 decimals, passed explicitly (the planner
 *   never guesses: it blocks without `decimals`).
 */

import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

import { Wallet as AnchorWallet } from '@coral-xyz/anchor'
import { Keypair, LAMPORTS_PER_SOL, PublicKey } from '@solana/web3.js'

import {
  type ForkUpgrade,
  pollFork,
  upgradeForkProgram,
} from '../../../../solana/__tests__/surfpool.ts'
import type { SolanaChain } from '../../../../solana/index.ts'
import { SolanaTokenManager } from '../../index.ts'
import { decodePoolGroupIdlAccount, poolGroupPdas } from '../accounts.ts'
import { decodePoolGroupEvents } from '../events.ts'
import { getPoolGroupProgramFeatures } from '../program.ts'
import { setGroupRolesOnFork } from '../roles.test.helpers.ts'
import { decodeRoleTable } from '../roles.ts'
import { type PoolGroupRole, POOL_GROUP_ROLES } from '../types.ts'

/** The pool-groups program of record on Devnet. */
export const POOL_GROUPS_PROGRAM = new PublicKey('22P6h4QV5wswBX63KCncFGctC9dyVRMjykBBDdhwXjg7')

/**
 * The 2h binary: chainlink-ccip-solana 5c9cfb9 built with the Devnet program id (the one source hunk
 * every Devnet build applies: `declare_id!` in `burnmint-token-pool/src/lib.rs`), with Solana
 * 3.1.14's `cargo-build-sbf`. The same build without the hunk reproduces the program's
 * `5c9cfb9-local` artifact byte for byte (sha256 `b39f4975…bba5f5bca`). The local build itself cannot
 * run at the Devnet address: Anchor refuses it (`DeclaredProgramIdMismatch`), and the id is also
 * inlined in code and in compile-time PDAs, so it cannot be patched.
 */
export const POOL_GROUPS_2H_SO =
  process.env.POOL_GROUPS_2H_SO ??
  join(
    homedir(),
    'projects/docs-cct-foundry-notes/solana-groups/artifacts/burnmint_token_pool-devnet-5c9cfb9-s8a.so',
  )
/** Its pinned sha256 (2,411,480 bytes). */
export const POOL_GROUPS_2H_SHA256 =
  'd32983368c6a6256be07c4fb23043f505d5795bdccbb94a18603be657748343a'

/**
 * Whether the 2h binary is present (the suites skip without it).
 * @throws when fork tests are requested (`FORK_TESTS=1` or `POOL_GROUPS_2H_SO` set) and it is
 *   missing: a requested run never skips silently (review S8a minor 12)
 */
export const has2hBinary = (): boolean => {
  if (existsSync(POOL_GROUPS_2H_SO)) return true
  if (process.env.FORK_TESTS || process.env.POOL_GROUPS_2H_SO)
    throw new Error(`fork tests requested, but the 2h binary is missing: ${POOL_GROUPS_2H_SO}`)
  return false
}

/** The Devnet groups the existing suites read or write: G2 and the BDiS linked-lane group. */
export const FORK_FIXTURE_GROUPS = [
  new PublicKey('AgaDKRcgS8HhC3ZxphuKGouFqHUgx6yyj2z3vaX31nmY'),
  new PublicKey('BDiSFAren1qkqK5BjT3JpFNbbTbawoC6YxVghrAwDGbt'),
]

/**
 * Upgrades the fork's pool-groups program to 2h unless it has `parity2h` already.
 * @returns What the upgrade did; `null` when the program was 2h already.
 */
export async function upgradeForkTo2h(
  chain: SolanaChain,
  program: PublicKey = POOL_GROUPS_PROGRAM,
): Promise<ForkUpgrade | null> {
  if ((await getPoolGroupProgramFeatures(chain, program)).includes('parity2h')) return null
  const authority = Keypair.generate()
  const sig = await chain.connection.requestAirdrop(authority.publicKey, 100 * LAMPORTS_PER_SOL)
  await chain.connection.confirmTransaction(sig, 'confirmed')
  return upgradeForkProgram(chain.connection, {
    program,
    so: readFileSync(POOL_GROUPS_2H_SO),
    authority,
    sha256: POOL_GROUPS_2H_SHA256,
    ready: async () => (await getPoolGroupProgramFeatures(chain, program)).includes('parity2h'),
  })
}

/** What {@link migrateForkGroupTo2h} did to one group. */
export type ForkGroupMigration = {
  group: string
  groupMigrated: boolean
  records: number
  lanesMigrated: number
  /** Each converted lane's case and copied pool count (`LaneMigrated2h`). */
  cases: { mint: string; selector: bigint; case: string; copiedPools: number; signature: string }[]
  /** Lanes `migratePoolGroupLanes` left at revision 0 (each with why). */
  lanesRefused: { mint: string; selector: bigint; reason: string }[]
  /** The op's predicted conversions (`convert_lane_2h` ported), to compare with `cases`. */
  predicted: { mint: string; selector: bigint; case: string; copiedPools: number }[]
}

/** The real S8d ops, signed by `payer` (a permissionless crank, or the role holder). */
const managerOf = (chain: SolanaChain) => SolanaTokenManager.fromChain(chain)

/**
 * Migrates one group to the 2h layouts with the S8d ops, signed by `payer` (permissionless):
 * `migratePoolGroup` (v1/v2 → v3), `migratePoolGroupRecords` (the group and every named policy),
 * then `migratePoolGroupLanes` per chain. A lane the op leaves at revision 0 is reported. The
 * landed `LaneMigrated2h` events give each lane's case.
 */
export async function migrateForkGroupTo2h(
  chain: SolanaChain,
  group: PublicKey,
  payer: Keypair,
  program: PublicKey = POOL_GROUPS_PROGRAM,
): Promise<ForkGroupMigration> {
  const { connection } = chain
  const cct = managerOf(chain)
  const wallet = new AnchorWallet(payer)
  const ref = { poolProgramAddress: program.toBase58(), poolGroupAddress: group.toBase58() }
  const out: ForkGroupMigration = {
    group: group.toBase58(),
    groupMigrated: false,
    records: 0,
    lanesMigrated: 0,
    cases: [],
    lanesRefused: [],
    predicted: [],
  }
  const read = async () => {
    const info = await connection.getAccountInfo(group)
    if (!info) assert.fail(`no group at ${group.toBase58()}`)
    return decodePoolGroupIdlAccount('group', info.data, group.toBase58())
  }
  let decoded = await read()
  if (decoded.version < 3) {
    await retried(() => cct.migratePoolGroup({ ...ref, wallet }))
    out.groupMigrated = true
    decoded = await pollFork(read, (g) => g.version === 3)
  }
  const records = await retried(() => cct.migratePoolGroupRecords({ ...ref, wallet }))
  out.records = records.migrated.reduce(
    (n, m) => n + m.remoteChainSelectors.length + (m.policy ? 1 : 0),
    0,
  )
  // reads trail confirmations: wait until every chain record reads version 2
  for (const s of decoded.chainSelectors)
    await pollFork(
      async () =>
        decodePoolGroupIdlAccount(
          'groupChainPolicy',
          (await connection.getAccountInfo(
            poolGroupPdas.groupChain(program, group, BigInt(s.toString())),
          ))!.data,
          'gcp',
        ),
      (r) => r.version === 2,
    )
  for (const s of decoded.chainSelectors) {
    const selector = BigInt(s.toString())
    const r = await retried(() =>
      cct.migratePoolGroupLanes({ ...ref, remoteChainSelector: selector, wallet }),
    )
    for (const c of r.conversions)
      out.predicted.push({
        mint: c.tokenAddress,
        selector,
        case: c.case,
        copiedPools: c.copiedPools.length,
      })
    for (const l of r.skipped)
      out.lanesRefused.push({ mint: l.tokenAddress, selector, reason: l.reason })
    for (const f of r.findings)
      if (f.tokenAddress && !out.lanesRefused.some((l) => l.mint === f.tokenAddress))
        out.lanesRefused.push({ mint: f.tokenAddress, selector, reason: f.reason })
    // what the program converted, from its LaneMigrated2h events
    for (const { hash } of r.transactions) {
      const tx = await pollFork(
        () => chain.getTransaction(hash).catch(() => null),
        (t) => t !== null,
      )
      for (const e of tx ? decodePoolGroupEvents(tx, program) : [])
        if (e.name === 'LaneMigrated2h') {
          out.lanesMigrated++
          out.cases.push({
            mint: e.data.mint.toBase58(),
            selector: BigInt(e.data.remoteChainSelector.toString()),
            case: Object.keys(e.data.case)[0] ?? '?',
            copiedPools: e.data.copiedPools.length,
            signature: hash,
          })
        }
    }
  }
  return out
}

/**
 * Runs a signed op, retrying a fork that has not served its blockhash yet (`Blockhash not found`,
 * `block height exceeded`): no program answer. At most three attempts.
 */
async function retried<T>(run: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await run()
    } catch (err) {
      const text =
        err instanceof Error
          ? `${err.message} ${JSON.stringify(Reflect.get(err, 'context') ?? {}, (_k, v: unknown) => (typeof v === 'bigint' ? v.toString() : v))}`
          : String(err)
      if (attempt < 3 && /Blockhash not found|block height exceeded/i.test(text)) {
        await new Promise((resolve) => setTimeout(resolve, 1_000))
        continue
      }
      throw err
    }
  }
}

/** What {@link bindForkGroupDecimals} did to one group. */
export type ForkGroupBinding = {
  group: string
  /** The decimals bound, or why the group was left unbound. */
  decimals: number | null
  reason?: string
  /** Lanes proved, per chain. */
  proved: number
  /** The binding plan's step names, as landed. */
  steps: string[]
}

/**
 * Binds a migrated group's default RATE_LIMIT decimals (G2) with the binding planner
 * (`bindPoolGroupRateLimitDecimals`), as the migration does for a uniform target right after the
 * records (2h §2.7.2 step 5b). A test key holds RATE_LIMIT_ROLE for the run only (the role table is
 * restored): the fork has no real role holder's key. `decimals` is passed only for a group no lane
 * draws RATE_LIMIT from (the planner never guesses). A group whose lanes disagree, or that is
 * bound already, is left as it is.
 */
export async function bindForkGroupDecimals(
  chain: SolanaChain,
  group: PublicKey,
  payer: Keypair,
  program: PublicKey = POOL_GROUPS_PROGRAM,
  decimalsIfNoLane = 9,
): Promise<ForkGroupBinding> {
  const { connection } = chain
  const read = async () =>
    decodePoolGroupIdlAccount(
      'group',
      (await connection.getAccountInfo(group))!.data,
      group.toBase58(),
    )
  const decoded = await read()
  const out: ForkGroupBinding = { group: group.toBase58(), decimals: null, proved: 0, steps: [] }
  if (decoded.parity.rateLimitDecimalsSet) {
    out.decimals = decoded.parity.rateLimitDecimals
    out.reason = 'bound already'
    return out
  }
  const cct = managerOf(chain)
  const ref = { poolProgramAddress: program.toBase58(), poolGroupAddress: group.toBase58() }
  const plan = await cct.getPoolGroupRateLimitDecimalsBindingPlan({
    ...ref,
    payer: payer.publicKey.toBase58(),
  })
  let decimals: number | undefined
  if (plan.blockedBy) {
    if (/mixed decimals/.test(plan.blockedBy.reason)) {
      out.reason = plan.blockedBy.reason
      return out
    }
    if (!/no lane draws RATE_LIMIT/.test(plan.blockedBy.reason))
      assert.fail(`${group.toBase58()}: the binding plan is blocked: ${plan.blockedBy.reason}`)
    decimals = decimalsIfNoLane
  }
  const roles = decodeRoleTable(decoded)
  const holders = (role: PoolGroupRole) => roles[role].map((h) => new PublicKey(h))
  const restore = Object.fromEntries(POOL_GROUP_ROLES.map((r) => [r, holders(r)]))
  await setGroupRolesOnFork(connection, group, {
    ...restore,
    RATE_LIMIT_ROLE: [...holders('RATE_LIMIT_ROLE').slice(0, 3), payer.publicKey],
  })
  await pollFork(read, (g) =>
    g.roles.sets.some((set) => set.holders.some((h) => h.equals(payer.publicKey))),
  )
  let finished = false
  try {
    const run = await retried(() =>
      cct.bindPoolGroupRateLimitDecimals({
        ...ref,
        ...(decimals !== undefined && { decimals }),
        wallet: new AnchorWallet(payer),
      }),
    )
    out.steps = run.steps.map((s) => s.name)
    out.proved = run.steps
      .filter((s) => s.name === 'proveLanes')
      .reduce((n, s) => n + s.progress, 0)
    if (run.blockedBy) assert.fail(`${group.toBase58()}: binding stopped: ${run.blockedBy.reason}`)
    finished = true
  } catch (err) {
    // leave no open session behind (it would freeze the group for every later suite)
    await cct
      .setPoolGroupRateLimitDecimals({
        ...ref,
        step: { kind: 'cancel' },
        wallet: new AnchorWallet(payer),
      })
      .catch(() => undefined)
    throw err
  } finally {
    // the restore rewrites the whole account from a read: wait until the read shows the bound
    // group, or it would write the group back as it was before Finish
    if (finished) await pollFork(read, (g) => g.parity.rateLimitDecimalsSet, 20_000)
    await setGroupRolesOnFork(connection, group, restore)
  }
  const after = await pollFork(
    read,
    (g) =>
      g.parity.rateLimitDecimalsSet &&
      !g.roles.sets.some((set) => set.holders.some((h) => h.equals(payer.publicKey))),
  )
  assert.ok(after.parity.rateLimitDecimalsSet, `${group.toBase58()} is bound after Finish`)
  out.decimals = after.parity.rateLimitDecimals
  return out
}

/**
 * The shared `before` of the pool-group fork suites: upgrade the fork to 2h, then migrate the
 * fixture groups and bind their decimals (uniform targets bind right after the records, 2h
 * §2.7.2). A funded payer is made here.
 */
export async function forkTo2h(chain: SolanaChain): Promise<{
  upgrade: ForkUpgrade | null
  groups: ForkGroupMigration[]
  bindings: ForkGroupBinding[]
}> {
  const upgrade = await upgradeForkTo2h(chain)
  const payer = Keypair.generate()
  const sig = await chain.connection.requestAirdrop(payer.publicKey, 20 * LAMPORTS_PER_SOL)
  await chain.connection.confirmTransaction(sig, 'confirmed')
  const groups: ForkGroupMigration[] = []
  const bindings: ForkGroupBinding[] = []
  for (const group of FORK_FIXTURE_GROUPS) {
    const migration = await migrateForkGroupTo2h(chain, group, payer)
    // every fixture lane converts (review S8a minor 4): a refused lane stays revision 0 and the
    // suites would test 2g rules
    assert.deepEqual(migration.lanesRefused, [], `${group.toBase58()}: lanes refused migrate_lanes`)
    groups.push(migration)
    const binding = await bindForkGroupDecimals(chain, group, payer)
    assert.notEqual(binding.decimals, null, `${group.toBase58()} is not bound: ${binding.reason}`)
    bindings.push(binding)
  }
  return { upgrade, groups, bindings }
}
