/**
 * The shared 2h setup of the pool-group fork suites (S8 §5.2, M6; S9 §5.2): upgrade the Devnet
 * pool-groups program in place ON THE FORK to the 2h binary (groups 1-4, the final `T` = 7b2843b since S9e), then
 * migrate the fixture groups with the program's permissionless instructions through the S8d ops,
 * bind their decimals, and bind their members (2h group 3: raw `bind_group_member` until S9b ships
 * the op). After the real Devnet upgrade the probe finds `parity2h` and the upgrade does nothing.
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
 *   never guesses: it blocks without `decimals`);
 * - S9b: the fixture groups list the router's enabled billing tokens (`setPoolGroupFeeTokens`,
 *   FEE_COLLECTOR_ROLE through the same cheatcode) and their members are bound with
 *   `bindPoolGroupMembers` (CONFIG_ROLE through the same cheatcode), each for the run only;
 * - since S9e no `State` is trimmed to rent (binary `T` writes the group tail top-up only):
 *   {@link patchForkState} rewrites data only, {@link stateRentExcess} reads the excess the suites
 *   assert on.
 */

import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

import { Wallet as AnchorWallet } from '@coral-xyz/anchor'
import { type Connection, Keypair, LAMPORTS_PER_SOL, PublicKey } from '@solana/web3.js'

import {
  type ForkUpgrade,
  pollFork,
  surfnetRequest,
  upgradeForkProgram,
} from '../../../../solana/__tests__/surfpool.ts'
import type { SolanaChain } from '../../../../solana/index.ts'
import { CCTParamsInvalidError } from '../../../errors.ts'
import { SolanaTokenManager } from '../../index.ts'
import { deriveTokenPoolConfigPda } from '../../programs/token-pool.ts'
import { decodePoolGroupIdlAccount, decodePoolGroupRegistry, poolGroupPdas } from '../accounts.ts'
import { decodePoolGroupEvents } from '../events.ts'
import { getPoolGroupProgramFeatures } from '../program.ts'
import { setGroupRolesOnFork } from '../roles.test.helpers.ts'
import { decodeRoleTable } from '../roles.ts'
import { type PoolGroupRole, POOL_GROUP_ROLES } from '../types.ts'

/** The pool-groups program of record on Devnet. */
export const POOL_GROUPS_PROGRAM = new PublicKey('22P6h4QV5wswBX63KCncFGctC9dyVRMjykBBDdhwXjg7')

/**
 * The 2h binary `T` (S9e): chainlink-ccip-solana-2h `7b2843b` (groups 1-4 with the group 4 review-fix
 * round; the branch tip differs in tests only) built with the Devnet program id (the one source hunk
 * every Devnet build applies: `declare_id!` in `burnmint-token-pool/src/lib.rs`).
 *
 * Since S9g it is the sBPFv3 build (`cargo-build-sbf --arch v3`, Agave 4.3.2: cargo-build-sbf 4.4.0,
 * platform-tools v1.57; recipe in the artifact's `.BUILD.md`, reproduced byte for byte from a second
 * clone). Devnet has accepted only sBPFv3 deploys and upgrades since SIMD-0500 activated there; the
 * earlier sBPFv0 build (`-7b2843b-final.so`, sha256 `493fc3c4…aa42d76`) is refused by the loader.
 * Surfpool does not enforce SIMD-0500, so the fork cannot catch a v0 binary: the pin is the guard.
 * The local build itself cannot run at the Devnet address: Anchor refuses it
 * (`DeclaredProgramIdMismatch`), and the id is also inlined in code and in compile-time PDAs, so it
 * cannot be patched. S9a-S9d ran the interim `c8169a8` build, S9e-S9f the v0 build.
 */
export const POOL_GROUPS_2H_SO =
  process.env.POOL_GROUPS_2H_SO ??
  join(
    homedir(),
    'projects/docs-cct-foundry-notes/solana-groups/artifacts/burnmint_token_pool-devnet-7b2843b-sbfv3.so',
  )
/** Its pinned sha256 (2,072,648 bytes). */
export const POOL_GROUPS_2H_SHA256 =
  'b12b4f02fadd32c518fc7d12d4cabd94b58346d164440c7ebc86edf9910ac13e'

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
  /** `LaneMigrated2h` events the ops' write results carried (S9a `events`), to compare with `cases`. */
  resultEvents: number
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
    resultEvents: 0,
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
    out.resultEvents += (r.events ?? []).filter((e) => e.name === 'LaneMigrated2h').length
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
 * Runs a signed op or a fork read, retrying a fork that has not served its blockhash yet
 * (`Blockhash not found`, `block height exceeded`) or whose upstream fetch of an uncached account
 * failed (`from remote: datasource request`): no program answer. At most three attempts.
 */
async function retried<T>(run: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await run()
    } catch (err) {
      const text =
        err instanceof Error
          ? `${err.message} ${JSON.stringify(Reflect.get(err, 'context') ?? {}, (_k, v: unknown) => (typeof v === 'bigint' ? v.toString() : v))} ${String(Reflect.get(err, 'data') ?? '')}`
          : String(err)
      // a fork read of an account it has not cached yet goes upstream: a transient upstream failure
      // ("Failed to fetch accounts ... from remote") is retried like an expired blockhash
      if (
        attempt < 3 &&
        /Blockhash not found|block height exceeded|from remote: datasource request/i.test(text)
      ) {
        await new Promise((resolve) => setTimeout(resolve, 1_000))
        continue
      }
      throw err
    }
  }
}

/**
 * Runs `run` while `key` also holds `role` in `group` (a role-table cheatcode: the fork has no key of
 * a real role holder), then restores the table it read. `settled` is awaited before the restore: the
 * restore rewrites the whole account from a read, so it must not race a write `run` landed.
 */
async function withForkRole<T>(
  connection: Connection,
  group: PublicKey,
  role: PoolGroupRole,
  key: PublicKey,
  run: () => Promise<T>,
  settled?: () => Promise<unknown>,
): Promise<T> {
  const read = async () =>
    decodePoolGroupIdlAccount(
      'group',
      (await connection.getAccountInfo(group))!.data,
      group.toBase58(),
    )
  const roles = decodeRoleTable(await read())
  const holders = (r: PoolGroupRole) => roles[r].map((h) => new PublicKey(h))
  const restore = Object.fromEntries(POOL_GROUP_ROLES.map((r) => [r, holders(r)]))
  await setGroupRolesOnFork(connection, group, {
    ...restore,
    [role]: [...holders(role).slice(0, 3), key],
  })
  await pollFork(read, (g) => g.roles.sets.some((set) => set.holders.some((h) => h.equals(key))))
  let done = false
  try {
    const out = await run()
    done = true
    return out
  } finally {
    if (done && settled) await settled()
    await setGroupRolesOnFork(connection, group, restore)
    await pollFork(read, (g) => !g.roles.sets.some((set) => set.holders.some((h) => h.equals(key))))
  }
}

/** What {@link bindForkGroupMembers} did to one group. */
export type ForkGroupMemberBinding = {
  group: string
  /** Each member bound by this run, with the hand-linked lanes it counted. */
  bound: { mint: string; lanesCounted: number; signature: string }[]
  /** The registry after the run (`null`: the group has no member). */
  registry: { memberCount: number; boundMemberCount: number } | null
  /** The lanes the bind stopped (acknowledged here: the fixture's members own no live standalone lane). */
  stoppedLanes: { tokenAddress: string; remoteChainSelector: bigint }[]
}

/**
 * Binds every member of a migrated group with `bindPoolGroupMembers` (S9b; S9a used raw
 * `bind_group_member`), counting each member's hand-linked lanes in the group that are not counted
 * yet, so the group's cutover passes `MembersNotBound` and the members' linked lanes pass rule 4.
 * Signed by `payer` holding CONFIG_ROLE for the run only. The lanes the bind stops (rules 1 and 2)
 * are acknowledged from the op's own refusal, so the test states them.
 */
export async function bindForkGroupMembers(
  chain: SolanaChain,
  group: PublicKey,
  payer: Keypair,
  program: PublicKey = POOL_GROUPS_PROGRAM,
): Promise<ForkGroupMemberBinding> {
  const { connection } = chain
  const cct = managerOf(chain)
  const ref = { poolProgramAddress: program.toBase58(), poolGroupAddress: group.toBase58() }
  const registryAddress = poolGroupPdas.groupRegistry(program, group)
  const readRegistry = async () => {
    const info = await connection.getAccountInfo(registryAddress)
    return info?.owner.equals(program)
      ? decodePoolGroupRegistry(info.data, registryAddress.toBase58())
      : null
  }
  const out: ForkGroupMemberBinding = {
    group: group.toBase58(),
    bound: [],
    registry: null,
    stoppedLanes: [],
  }
  const plan = await withForkRole(
    connection,
    group,
    'CONFIG_ROLE',
    payer.publicKey,
    async () => {
      let acknowledgeStoppedLanes: ForkGroupMemberBinding['stoppedLanes'] = []
      try {
        await cct.generateUnsignedBindPoolGroupMembers({
          ...ref,
          payer: payer.publicKey.toBase58(),
        })
      } catch (err) {
        const lanes: unknown =
          err instanceof CCTParamsInvalidError && err.context.param === 'acknowledgeStoppedLanes'
            ? err.context.lanes
            : undefined
        if (!Array.isArray(lanes)) throw err
        acknowledgeStoppedLanes = lanes as ForkGroupMemberBinding['stoppedLanes']
      }
      const unsigned = await cct.generateUnsignedBindPoolGroupMembers({
        ...ref,
        acknowledgeStoppedLanes,
        payer: payer.publicKey.toBase58(),
      })
      if (!unsigned.transactions.length) return { result: null, acknowledgeStoppedLanes }
      const result = await retried(() =>
        cct.bindPoolGroupMembers({
          ...ref,
          acknowledgeStoppedLanes,
          wallet: new AnchorWallet(payer),
        }),
      )
      return { result, acknowledgeStoppedLanes }
    },
    () => pollFork(readRegistry, (r) => !r || r.boundMemberCount >= r.memberCount, 20_000),
  )
  if (plan.result) {
    out.stoppedLanes = plan.result.stoppedLanes
    out.bound = plan.result.bound.map((b) => ({
      mint: b.tokenAddress,
      lanesCounted: b.lanesCounted,
      signature: plan.result!.transactions.find((t) => t.tokenAddresses.includes(b.tokenAddress))!
        .hash,
    }))
  }
  const registry = await pollFork(readRegistry, (r) => !r || r.boundMemberCount >= r.memberCount)
  out.registry = registry && {
    memberCount: registry.memberCount,
    boundMemberCount: registry.boundMemberCount,
  }
  return out
}

/** What {@link setForkGroupFeeTokens} did to one group. */
export type ForkGroupFeeTokens = {
  group: string
  /** The list set; `null` when the group listed fee tokens already. */
  feeTokens: string[] | null
}

/**
 * Lists a group's fee tokens with `setPoolGroupFeeTokens` (S9b, S9 §5.2 shared setup): the pool
 * program router's enabled billing tokens (`'billing'`; Devnet: wSOL and LINK). Signed by `payer`
 * holding FEE_COLLECTOR_ROLE for the run only. A group that lists fee tokens already is left alone.
 */
export async function setForkGroupFeeTokens(
  chain: SolanaChain,
  group: PublicKey,
  payer: Keypair,
  program: PublicKey = POOL_GROUPS_PROGRAM,
): Promise<ForkGroupFeeTokens> {
  const { connection } = chain
  const cct = managerOf(chain)
  const ref = { poolProgramAddress: program.toBase58(), poolGroupAddress: group.toBase58() }
  const { registry } = await retried(() => cct.getPoolGroup(ref))
  if (registry?.feeTokens.length) return { group: group.toBase58(), feeTokens: null }
  const registryAddress = poolGroupPdas.groupRegistry(program, group)
  const listed = async () => {
    const info = await connection.getAccountInfo(registryAddress)
    return info?.owner.equals(program)
      ? decodePoolGroupRegistry(info.data, registryAddress.toBase58()).feeTokens
      : []
  }
  const result = await withForkRole(
    connection,
    group,
    'FEE_COLLECTOR_ROLE',
    payer.publicKey,
    () =>
      retried(() =>
        cct.setPoolGroupFeeTokens({
          ...ref,
          feeTokens: 'billing',
          wallet: new AnchorWallet(payer),
        }),
      ),
    () => pollFork(listed, (l) => l.length > 0, 20_000),
  )
  return { group: group.toBase58(), feeTokens: result.feeTokens }
}

/**
 * TEST-ONLY CHEATCODE: rewrites a mint's pool `State` data on the fork in one `surfnet_setAccount`
 * (a test's owner rewrite), its lamports unchanged. Until S9e this also trimmed the `State` to exact
 * rent (the c8169a8 refund defect); binary `T` writes the tail top-up only, so an over-funded
 * `State` (every Devnet `State` on Surfpool) is left as it is, and {@link stateRentExcess} lets the
 * suites assert that their joins and pauses ran on one.
 */
export async function patchForkState(
  connection: Connection,
  mint: PublicKey,
  patch: (data: Buffer) => void,
  program: PublicKey = POOL_GROUPS_PROGRAM,
): Promise<void> {
  const address = deriveTokenPoolConfigPda(program, mint)
  const info = await connection.getAccountInfo(address)
  assert.ok(info, `the pool State of ${mint.toBase58()} exists`)
  const data = Buffer.from(info.data)
  patch(data)
  if (data.equals(info.data)) return
  // one write: a separate read-modify-write right after another can read the account stale
  await surfnetRequest(connection, 'surfnet_setAccount', [
    address.toBase58(),
    {
      data: data.toString('hex'),
      lamports: info.lamports,
      owner: info.owner.toBase58(),
      executable: false,
    },
  ])
  await pollFork(
    () => connection.getAccountInfo(address),
    (i) => i?.data.equals(data) === true,
  )
}

/**
 * A pool `State`'s lamports and their excess over the rent of a length (its current one, or
 * `extraBytes` more: the 64 B group tail a first join or token pause adds). A positive excess is
 * the case the c8169a8 build refunded (and failed `UnbalancedInstruction` beside a System CPI);
 * binary `T` keeps every lamport.
 */
export async function stateRentExcess(
  connection: Connection,
  mint: PublicKey,
  extraBytes = 0,
  program: PublicKey = POOL_GROUPS_PROGRAM,
): Promise<{ lamports: number; length: number; excess: number }> {
  const info = await connection.getAccountInfo(deriveTokenPoolConfigPda(program, mint))
  assert.ok(info, `the pool State of ${mint.toBase58()} exists`)
  const rent = await connection.getMinimumBalanceForRentExemption(info.data.length + extraBytes)
  return { lamports: info.lamports, length: info.data.length, excess: info.lamports - rent }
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
  await withForkRole(
    connection,
    group,
    'RATE_LIMIT_ROLE',
    payer.publicKey,
    async () => {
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
        if (run.blockedBy)
          assert.fail(`${group.toBase58()}: binding stopped: ${run.blockedBy.reason}`)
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
      }
    },
    // the restore rewrites the whole account from a read: wait until the read shows the bound
    // group, or it would write the group back as it was before Finish
    () => pollFork(read, (g) => g.parity.rateLimitDecimalsSet, 20_000),
  )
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
export async function forkTo2h(
  chain: SolanaChain,
  opts: {
    /** Bind every member (default); `false` leaves the 2g members unbound (S9d review fixture). */
    bindMembers?: boolean
  } = {},
): Promise<{
  upgrade: ForkUpgrade | null
  groups: ForkGroupMigration[]
  bindings: ForkGroupBinding[]
  memberBindings: ForkGroupMemberBinding[]
  feeTokens: ForkGroupFeeTokens[]
}> {
  const upgrade = await upgradeForkTo2h(chain)
  const payer = Keypair.generate()
  const sig = await chain.connection.requestAirdrop(payer.publicKey, 20 * LAMPORTS_PER_SOL)
  await chain.connection.confirmTransaction(sig, 'confirmed')
  const groups: ForkGroupMigration[] = []
  const bindings: ForkGroupBinding[] = []
  const memberBindings: ForkGroupMemberBinding[] = []
  const feeTokens: ForkGroupFeeTokens[] = []
  for (const group of FORK_FIXTURE_GROUPS) {
    const migration = await migrateForkGroupTo2h(chain, group, payer)
    // every fixture lane converts (review S8a minor 4): a refused lane stays revision 0 and the
    // suites would test 2g rules
    assert.deepEqual(migration.lanesRefused, [], `${group.toBase58()}: lanes refused migrate_lanes`)
    groups.push(migration)
    const binding = await bindForkGroupDecimals(chain, group, payer)
    assert.notEqual(binding.decimals, null, `${group.toBase58()} is not bound: ${binding.reason}`)
    bindings.push(binding)
    // 2h group 3: the fee tokens listed (G6), then every member bound (the cutover's
    // `MembersNotBound`, rule 4 on linked lanes)
    feeTokens.push(await setForkGroupFeeTokens(chain, group, payer))
    if (opts.bindMembers === false) continue
    const members = await bindForkGroupMembers(chain, group, payer)
    if (members.registry)
      assert.ok(
        members.registry.boundMemberCount >= members.registry.memberCount,
        `${group.toBase58()}: members left unbound`,
      )
    memberBindings.push(members)
  }
  return { upgrade, groups, bindings, memberBindings, feeTokens }
}
