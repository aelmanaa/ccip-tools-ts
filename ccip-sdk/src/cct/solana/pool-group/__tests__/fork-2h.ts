/**
 * The shared 2h setup of the pool-group fork suites (S8 §5.2, M6): upgrade the Devnet pool-groups
 * program in place ON THE FORK to the 2h binary (5c9cfb9), then migrate the fixture groups with the
 * program's permissionless instructions (`migrate_group`, `migrate_records`, `migrate_lanes`),
 * raw, until the S8d ops exist. After the real Devnet upgrade the probe finds `parity2h` and the
 * upgrade does nothing.
 *
 * The binary is not in the repository: `POOL_GROUPS_2H_SO` names it (default: the artifact in
 * `~/projects/docs-cct-foundry-notes`, provenance in its `.BUILD.md` sidecar); the suites skip when
 * it is missing, unless fork tests are requested (`FORK_TESTS=1` or `POOL_GROUPS_2H_SO` set): then
 * {@link has2hBinary} throws, so a missing binary fails loudly.
 *
 * How these stand-ins differ from what the S8d ops must do (review S8a minor 5):
 * - `migrate_lanes` passes the named records each lane's slots hold, one lane per call; S8d passes
 *   exactly the records a batch uses (type sources and the old CONNECTION / FEE sources), batched by
 *   measured CU and heap;
 * - the binding enumerates lanes with the group's own GPA and takes every linked lane of the group;
 *   S8d ports `target_refs` (named targets, trust slots) with the Rust vectors;
 * - `Prove` goes one chain per call with no wave sizing and no re-read of
 *   `rate_limit_proof_session`; S8d re-reads before each wave and on resume, with disjoint waves;
 * - the decimals default to 9 when a group has no lane drawing RATE_LIMIT from it; S8d binds only
 *   when asked (or warns), never with a guessed value;
 * - RATE_LIMIT_ROLE comes from a role-table cheatcode (`surfnet_setAccount`) for the session; S8d
 *   uses the real role holder as the binding actor.
 */

import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

import { BN } from '@coral-xyz/anchor'
import {
  type AccountMeta,
  type Connection,
  type TransactionInstruction,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  Transaction,
  sendAndConfirmTransaction,
} from '@solana/web3.js'

import {
  type ForkUpgrade,
  pollFork,
  upgradeForkProgram,
} from '../../../../solana/__tests__/surfpool.ts'
import type { SolanaChain } from '../../../../solana/index.ts'
import { deriveTokenPoolChainConfigV2Pda } from '../../../../solana/token-pool.ts'
import {
  deriveTokenPoolChainConfigPda,
  deriveTokenPoolConfigPda,
} from '../../programs/token-pool.ts'
import {
  decodePoolGroupChainConfigV2,
  decodePoolGroupIdlAccount,
  poolGroupPdas,
  poolStateDecimals,
} from '../accounts.ts'
import { decodePoolGroupEvents } from '../events.ts'
import { listPoolGroupLaneRequests } from '../operations/get-pool-group-lane.ts'
import { eventAccounts } from '../operations/write-common.ts'
import { createPoolGroupProgram, getPoolGroupProgramFeatures } from '../program.ts'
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

/**
 * One transaction, the payer signing: its signature, or the refusal. A fork that has not yet
 * served the blockhash it handed out (`Blockhash not found`, `block height exceeded`) is no program
 * answer: the send is retried, at most three times.
 */
async function trySend(
  connection: Connection,
  payer: Keypair,
  ix: TransactionInstruction,
): Promise<{ signature: string } | { refused: string }> {
  for (let attempt = 1; ; attempt++) {
    try {
      return {
        signature: await sendAndConfirmTransaction(connection, new Transaction().add(ix), [payer], {
          commitment: 'confirmed',
        }),
      }
    } catch (err) {
      const refused = err instanceof Error ? err.message : String(err)
      if (attempt < 3 && /Blockhash not found|block height exceeded/i.test(refused)) {
        await new Promise((resolve) => setTimeout(resolve, 1_000))
        continue
      }
      return { refused }
    }
  }
}

/** The refusal of a send, or `null` when it landed. */
const refusalOf = (r: { signature: string } | { refused: string }) =>
  'refused' in r ? r.refused : null

/** What {@link migrateForkGroupTo2h} did to one group. */
export type ForkGroupMigration = {
  group: string
  groupMigrated: boolean
  records: number
  lanesMigrated: number
  /** Each converted lane's case and copied pool count (`LaneMigrated2h`). */
  cases: { mint: string; selector: bigint; case: string; copiedPools: number; signature: string }[]
  /** Lanes `migrate_lanes` refused (each with the refusal), left at revision 0. */
  lanesRefused: { mint: string; selector: bigint; reason: string }[]
}

/**
 * Migrates one group to the 2h layouts with the permissionless instructions, raw: `migrate_group`
 * (v1/v2 → v3), `migrate_records` for the group's chain records and each named policy with its
 * records, then `migrate_lanes` one linked revision-0 lane at a time with the records its slots
 * name. A lane the program refuses stays at revision 0 and is reported.
 */
export async function migrateForkGroupTo2h(
  chain: SolanaChain,
  group: PublicKey,
  payer: Keypair,
  program: PublicKey = POOL_GROUPS_PROGRAM,
): Promise<ForkGroupMigration> {
  const { connection } = chain
  const client = createPoolGroupProgram(chain, program, payer.publicKey)
  const events = eventAccounts(program)
  const meta = (pubkey: PublicKey, isWritable = true) => ({ pubkey, isSigner: false, isWritable })
  const out: ForkGroupMigration = {
    group: group.toBase58(),
    groupMigrated: false,
    records: 0,
    lanesMigrated: 0,
    cases: [],
    lanesRefused: [],
  }
  const read = async () => {
    const info = await connection.getAccountInfo(group)
    if (!info) assert.fail(`no group at ${group.toBase58()}`)
    return decodePoolGroupIdlAccount('group', info.data, group.toBase58())
  }
  let decoded = await read()
  if (decoded.version < 3) {
    const refused = refusalOf(
      await trySend(
        connection,
        payer,
        await client.methods
          .migrateGroup()
          .accountsStrict({
            group,
            payer: payer.publicKey,
            systemProgram: SystemProgram.programId,
            ...events,
          })
          .instruction(),
      ),
    )
    if (refused) assert.fail(`migrate_group ${group.toBase58()}: ${refused}`)
    out.groupMigrated = true
    decoded = await pollFork(read, (g) => g.version === 3)
  }
  const selectors = decoded.chainSelectors.map((s) => BigInt(s.toString()))
  const records = async (policyId: number | null, remaining: PublicKey[]) => {
    const refused = refusalOf(
      await trySend(
        connection,
        payer,
        await client.methods
          .migrateRecords({ policyId })
          .accountsStrict({ group, ...events })
          .remainingAccounts(remaining.map((k) => meta(k)))
          .instruction(),
      ),
    )
    if (refused) assert.fail(`migrate_records ${group.toBase58()} ${policyId}: ${refused}`)
    out.records += remaining.length
  }
  if (selectors.length)
    await records(
      null,
      selectors.map((s) => poolGroupPdas.groupChain(program, group, s)),
    )
  for (let id = 0; id < decoded.nextPolicyId; id++) {
    const policy = poolGroupPdas.policy(program, group, id)
    const info = await connection.getAccountInfo(policy)
    if (!info) continue
    const p = decodePoolGroupIdlAccount('policy', info.data, policy.toBase58())
    await records(id, [
      policy,
      ...p.chainSelectors.map((s) =>
        poolGroupPdas.policyChain(program, policy, BigInt(s.toString())),
      ),
    ])
  }
  const lanes = await listPoolGroupLaneRequests('fork', chain, { program, group }, { fix: 'none' })
  for (const lane of lanes) {
    const v2 = deriveTokenPoolChainConfigV2Pda(program, lane.selector, lane.mint)
    const info = await connection.getAccountInfo(v2)
    if (!info) continue
    const ext = decodePoolGroupChainConfigV2(info.data, v2.toBase58()).ext
    if (!ext || ext.extRevision >= 1) continue
    const named = ext.policySlots.flatMap((p) =>
      p ? [poolGroupPdas.policyChain(program, new PublicKey(p), lane.selector)] : [],
    )
    const sent = await trySend(
      connection,
      payer,
      await client.methods
        .migrateLanes({
          remoteChainSelector: new BN(lane.selector.toString()),
          recordCount: named.length,
        })
        .accountsStrict({
          group,
          groupChainPolicy: poolGroupPdas.groupChain(program, group, lane.selector),
          payer: payer.publicKey,
          systemProgram: SystemProgram.programId,
          ...events,
        })
        .remainingAccounts([
          ...named.map((k) => meta(k)),
          meta(deriveTokenPoolChainConfigPda(program, lane.selector, lane.mint)),
          meta(v2),
        ])
        .instruction(),
    )
    if ('refused' in sent) {
      out.lanesRefused.push({
        mint: lane.mint.toBase58(),
        selector: lane.selector,
        reason: sent.refused,
      })
      continue
    }
    // what the program converted, from its LaneMigrated2h events
    const tx = await pollFork(
      () => chain.getTransaction(sent.signature).catch(() => null),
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
          signature: sent.signature,
        })
      }
  }
  return out
}

/** What {@link bindForkGroupDecimals} did to one group. */
export type ForkGroupBinding = {
  group: string
  /** The decimals bound, or why the group was left unbound. */
  decimals: number | null
  reason?: string
  /** Lanes proved, per chain. */
  proved: number
}

/**
 * Binds a migrated group's default RATE_LIMIT decimals (G2) with the raw binding steps, as the
 * migration does for a uniform target right after the records (2h §2.7.2 step 5b): `Begin` (no
 * force) at the decimals every lane drawing RATE_LIMIT from the default uses, `Prove` per chain with
 * every linked lane, `Finish`. A test key holds RATE_LIMIT_ROLE for the session only (the role
 * table is restored). A group whose lanes disagree, or that is bound already, is left as it is.
 */
export async function bindForkGroupDecimals(
  chain: SolanaChain,
  group: PublicKey,
  payer: Keypair,
  program: PublicKey = POOL_GROUPS_PROGRAM,
): Promise<ForkGroupBinding> {
  const { connection } = chain
  const read = async () =>
    decodePoolGroupIdlAccount(
      'group',
      (await connection.getAccountInfo(group))!.data,
      group.toBase58(),
    )
  const decoded = await read()
  const out: ForkGroupBinding = { group: group.toBase58(), decimals: null, proved: 0 }
  if (decoded.parity.rateLimitDecimalsSet) {
    out.decimals = decoded.parity.rateLimitDecimals
    out.reason = 'bound already'
    return out
  }
  const lanes = await listPoolGroupLaneRequests('fork', chain, { program, group }, { fix: 'none' })
  const byChain = new Map<bigint, { state: PublicKey; v2: PublicKey }[]>()
  const decimals = new Set<number>()
  for (const lane of lanes) {
    const state = deriveTokenPoolConfigPda(program, lane.mint)
    const v2 = deriveTokenPoolChainConfigV2Pda(program, lane.selector, lane.mint)
    const ext = decodePoolGroupChainConfigV2(Buffer.from(lane.v2!.data), v2.toBase58()).ext
    if (ext?.typeSource.rateLimit.kind === 'default')
      decimals.add(poolStateDecimals((await connection.getAccountInfo(state))!.data))
    byChain.set(lane.selector, [...(byChain.get(lane.selector) ?? []), { state, v2 }])
  }
  if (decimals.size > 1) {
    out.reason = `mixed decimals ${[...decimals].join(', ')}: needs the fix-first path`
    return out
  }
  const bound = [...decimals][0] ?? 9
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
  const client = createPoolGroupProgram(chain, program, payer.publicKey)
  const events = eventAccounts(program)
  const meta = (pubkey: PublicKey, isWritable = true) => ({ pubkey, isSigner: false, isWritable })
  const step = async (
    params: Parameters<typeof client.methods.setRateLimitDecimals>[0]['step'],
    remaining: AccountMeta[],
  ) => {
    const sent = await trySend(
      connection,
      payer,
      await client.methods
        .setRateLimitDecimals({ policyId: null, step: params })
        .accountsStrict({ group, authority: payer.publicKey, ...events })
        .remainingAccounts(remaining)
        .instruction(),
    )
    if ('refused' in sent)
      assert.fail(`set_rate_limit_decimals ${group.toBase58()}: ${sent.refused}`)
  }
  let finished = false
  try {
    await step({ begin: { decimals: bound, force: false } }, [])
    for (const [selector, pairs] of byChain) {
      await step({ prove: { remoteChainSelector: new BN(selector.toString()) } }, [
        meta(poolGroupPdas.groupChain(program, group, selector)),
        ...pairs.flatMap((p) => [meta(p.state, false), meta(p.v2)]),
      ])
      out.proved += pairs.length
    }
    await step(
      { finish: { acceptProved: false } },
      decoded.chainSelectors.map((s) =>
        meta(poolGroupPdas.groupChain(program, group, BigInt(s.toString()))),
      ),
    )
    finished = true
  } catch (err) {
    // leave no open session behind (it would freeze the group for every later suite): Cancel
    // (RATE_LIMIT_ROLE, held for the session), then rethrow the failure
    await step({ cancel: {} }, []).catch(() => undefined)
    throw err
  } finally {
    // the restore rewrites the whole account from a read: wait until the read shows the bound
    // group, or it would write the group back as it was before Finish (reads trail confirmations;
    // a read from before Begin also shows no open session)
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
  out.decimals = bound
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
