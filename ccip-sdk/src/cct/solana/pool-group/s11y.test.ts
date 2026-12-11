/**
 * Review 57 (SDK on 2i-f) M-1, m-1, m-2: `assignPoolGroupMemberPolicies` with its lane resyncs,
 * planned against a simulator that enforces the real limits (64 account locks, 1,232 B).
 *
 * A full assignment chunk (4 members at 48 chain records: ⌊(64 − 8 − 48) / 2⌋, the lock rule of
 * `assignMembersPerTransaction`) leaves no lock for a resync in the same transaction, so every
 * resync goes after it. `1d43ba75` simulated each resync after the assignment *in one simulated
 * transaction*, which goes over 64 locks: the write was refused at planning (M-1). A resync is now
 * simulated after the assignment only when both fit one transaction; otherwise alone, with a
 * `computeExtra` bound. Either way its compute limit is its own (m-1).
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  type VersionedTransaction,
  AddressLookupTableAccount,
  Keypair,
  PublicKey,
  SYSVAR_CLOCK_PUBKEY,
} from '@solana/web3.js'

import '../../../all-chains.ts'
import { deriveTokenPoolChainConfigV2Pda } from '../../../solana/token-pool.ts'
import { deriveTokenAdminRegistryPda } from '../programs/router.ts'
import { deriveTokenPoolChainConfigPda, deriveTokenPoolConfigPda } from '../programs/token-pool.ts'
import {
  LANE_LINKED_MARKER,
  STATE_GROUP_PAUSE_MARKER,
  poolGroupPdas,
  poolGroupsCoder,
} from './accounts.ts'
import { typeBit } from './decode.ts'
import {
  type Accounts,
  GROUP,
  PROGRAM,
  ROUTER,
  SEPOLIA,
  account,
  bn,
  chainConfigData,
  chainConfigV2Data,
  chainWith,
  clockData,
  disc,
  encodeType,
  groupChainData,
  registryData,
  stateData,
} from './fixtures.test.helpers.ts'
import {
  POOL_GROUP_MEMBER_POLICY_OPERATIONS,
  RESYNC_SOURCE_MOVE_CU_PER_LANE,
} from './operations/member-policies.ts'
import {
  POOL_GROUP_TOKEN_PAUSE_OPERATIONS,
  TOKEN_PAUSE_AFTER_CU_PER_MINT,
} from './operations/token-pause.ts'
import { roleTable } from './roles.test.helpers.ts'
import { POOL_GROUP_ROLES } from './types.ts'

const OWNER = Keypair.generate().publicKey
const SYSVAR_OWNER = new PublicKey('Sysvar1111111111111111111111111111111111111')
const TABLE = Keypair.generate().publicKey
const u32 = (n: number) => {
  const b = Buffer.alloc(4)
  b.writeUInt32LE(n)
  return b
}
const put = (a: Accounts, k: PublicKey, data: Buffer) =>
  a.set(k.toBase58(), { data, owner: PROGRAM })

/**
 * CU the mock charges a resync lane: `RESYNC_LANE_CU_AFTER` when its assignment ran earlier in the
 * same simulation (the lane is rewritten from the new source), `RESYNC_LANE_CU_BEFORE` otherwise
 * (it still matches the old one), as the program does (2i-f fork run r2c).
 */
const RESYNC_LANE_CU_AFTER = 20_000
const RESYNC_LANE_CU_BEFORE = 5_000

/**
 * The group (48 chains), policy 3 (CONNECTION) on the same 48 chains, and `n` members moving off
 * it with a subset count above 0, so the move passes its 48 records (TokenHasConfig proof): the
 * lock rule then fits 4 members a transaction. Each member has a lane toward Sepolia that follows
 * it (resynced after the move).
 */
function fixture(n: number, records = 48) {
  const chains = Array.from({ length: records }, (_, i) => SEPOLIA + BigInt(i))
  const mints = Array.from({ length: n }, () => Keypair.generate().publicKey)
  const policy = poolGroupPdas.policy(PROGRAM, GROUP, 3)
  const a: Accounts = new Map()
  a.set(GROUP.toBase58(), {
    data: account(
      'Group',
      encodeType('Group', (v) => {
        Object.assign(v, {
          version: 3,
          owner: OWNER,
          maxBpsFee: 1000,
          chainSelectors: chains.map(bn),
          nextPolicyId: 8,
          roles: roleTable({
            ...Object.fromEntries(POOL_GROUP_ROLES.map((r) => [r, [] as PublicKey[]])),
            CONFIG_ROLE: [OWNER],
          }),
        })
      }),
    ),
    owner: PROGRAM,
  })
  put(a, poolGroupPdas.groupChain(PROGRAM, GROUP, SEPOLIA), groupChainData({}))
  a.set(SYSVAR_CLOCK_PUBKEY.toBase58(), { data: clockData(), owner: SYSVAR_OWNER })
  put(
    a,
    policy,
    account(
      'Policy',
      encodeType('Policy', (v) => {
        Object.assign(v, {
          version: 2,
          group: GROUP,
          policyId: 3,
          classes: typeBit('connection') | typeBit('remotePool'),
          memberRefCount: n,
          chainSelectors: chains.map(bn),
        })
      }),
    ),
  )
  const table: PublicKey[] = chains.map((c) => poolGroupPdas.policyChain(PROGRAM, policy, c))
  table.push(GROUP, policy, poolGroupPdas.groupChain(PROGRAM, GROUP, SEPOLIA))
  for (const [i, mint] of mints.entries()) {
    const member = poolGroupPdas.groupMember(PROGRAM, mint)
    // version 2, CONNECTION from policy 3 (stored id + 1), subset count 1
    put(
      a,
      member,
      Buffer.concat([
        disc('GroupMember'),
        Buffer.from([2, 255]),
        GROUP.toBuffer(),
        mint.toBuffer(),
        u32(i),
        u32(0),
        OWNER.toBuffer(),
        u32(0),
        u32(0),
        ...[4, 0, 0, 0, 0, 0].map(u32),
        u32(0),
        u32(1),
      ]),
    )
    const state = deriveTokenPoolConfigPda(PROGRAM, mint)
    const tar = deriveTokenAdminRegistryPda(ROUTER, mint)
    const cc = deriveTokenPoolChainConfigPda(PROGRAM, SEPOLIA, mint)
    const v2 = deriveTokenPoolChainConfigV2Pda(PROGRAM, SEPOLIA, mint)
    put(a, state, stateData(mint))
    a.set(tar.toBase58(), { data: registryData(2), owner: ROUTER })
    put(a, cc, chainConfigData(LANE_LINKED_MARKER))
    put(
      a,
      v2,
      chainConfigV2Data(
        { group: GROUP, sources: [1, 1, 1, 1], rev1: { remotePool: 1, destOverhead: 1 } },
        mint,
      ),
    )
    table.push(member, state, tar, cc, v2)
  }
  const lanes = new Set(
    mints.map((m) => deriveTokenPoolChainConfigV2Pda(PROGRAM, SEPOLIA, m).toBase58()),
  )
  return { a, mints, table, lanes }
}

/** One simulated transaction: its own pool-program instructions, its locks and bytes. */
type Sim = { names: string[]; locks: number; bytes: number; refused?: string }

/**
 * A chain whose simulation enforces 64 account locks and 1,232 B, and charges `assignCu` per
 * `assign_member_policies` and per lane of an `assign_lane_policies` as above, logged per
 * top-level instruction as the runtime does (`consumed N of M compute units`).
 */
function limitedChain(
  a: Accounts,
  table: PublicKey[],
  lanes: ReadonlySet<string>,
  assignCu: number,
) {
  const sims: Sim[] = []
  const chain = chainWith(a, {
    features: '2i-b1',
    getProgramAccounts: async () => [],
    simulate: async (tx: VersionedTransaction) => {
      const keys = tx.message.staticAccountKeys
      // every account index: the static keys, then each lookup's writable and read-only entries
      const lookups = tx.message.addressTableLookups
      const from = (l: (typeof lookups)[number], x: number) =>
        l.accountKey.equals(TABLE) ? table[x] : undefined
      const allKeys = [
        ...keys,
        ...lookups.flatMap((l) => l.writableIndexes.map((x) => from(l, x))),
        ...lookups.flatMap((l) => l.readonlyIndexes.map((x) => from(l, x))),
      ]
      const locks =
        keys.length +
        tx.message.addressTableLookups.reduce(
          (n, l) => n + l.writableIndexes.length + l.readonlyIndexes.length,
          0,
        )
      const bytes = tx.serialize().length
      const names: string[] = []
      const logs: string[] = []
      let units = 0
      let assigned = false
      for (const ix of tx.message.compiledInstructions) {
        const program = keys[ix.programIdIndex]!
        logs.push(`Program ${program.toBase58()} invoke [1]`)
        if (!program.equals(PROGRAM)) {
          logs.push(`Program ${program.toBase58()} success`)
          continue
        }
        const decoded = poolGroupsCoder.instruction.decode(Buffer.from(ix.data))
        const name = decoded?.name ?? '?'
        names.push(name)
        const n = ix.accountKeyIndexes.filter((k) => {
          const key = allKeys[k]?.toBase58()
          return key !== undefined && lanes.has(key)
        }).length
        const cu =
          name === 'assignMemberPolicies'
            ? assignCu
            : name === 'assignLanePolicies'
              ? n * (assigned ? RESYNC_LANE_CU_AFTER : RESYNC_LANE_CU_BEFORE)
              : 5_000
        if (name === 'assignMemberPolicies') assigned = true
        units += cu
        logs.push(`Program ${program.toBase58()} consumed ${cu} of 1400000 compute units`)
        logs.push(`Program ${program.toBase58()} success`)
      }
      const refused =
        locks > 64 ? 'TooManyAccountLocks' : bytes > 1_232 ? 'TransactionTooLarge' : undefined
      sims.push({ names, locks, bytes, ...(refused && { refused }) })
      // the 1.4M a transaction may take: out of compute above it
      if (!refused && units > 1_400_000)
        return {
          context: { slot: 0 },
          value: {
            err: { InstructionError: [names.length, 'ComputationalBudgetExceeded'] },
            logs,
            unitsConsumed: 1_400_000,
            returnData: null,
          },
        }
      if (refused === 'TransactionTooLarge')
        throw new Error(`transaction too large: ${bytes} bytes`)
      return {
        context: { slot: 0 },
        value: {
          err: refused ?? null,
          logs: refused ? [] : logs,
          unitsConsumed: refused ? 0 : units,
          returnData: null,
        },
      }
    },
  })
  Object.assign(chain.connection, {
    getSlot: async () => 100,
    getAddressLookupTable: async (key: PublicKey) => ({
      context: { slot: 100 },
      value: key.equals(TABLE)
        ? new AddressLookupTableAccount({
            key: TABLE,
            state: {
              deactivationSlot: BigInt('18446744073709551615'),
              lastExtendedSlot: 1,
              lastExtendedSlotStartIndex: 0,
              authority: OWNER,
              addresses: table,
            },
          })
        : null,
    }),
  })
  return { chain, sims }
}

const op = POOL_GROUP_MEMBER_POLICY_OPERATIONS.assignPoolGroupMemberPolicies
const params = (mints: PublicKey[]) => ({
  poolProgramAddress: PROGRAM.toBase58(),
  poolGroupAddress: GROUP.toBase58(),
  payer: OWNER.toBase58(),
  budget: { computeUnitPrice: 0, lookupTableAddresses: [TABLE.toBase58()] },
  policyType: 'connection' as const,
  policyId: null,
  tokenAddresses: mints.map((m) => m.toBase58()),
})

/** Per transaction: its pool-program instructions, by name, and its compute limit. */
const shapeOf = (r: Awaited<ReturnType<typeof op.generate>>) =>
  r.transactions.map((t) => ({
    names: t.instructions
      .filter((ix) => ix.programId.equals(PROGRAM))
      .map((ix) => poolGroupsCoder.instruction.decode(ix.data)?.name),
    limit: t.computeUnitLimit,
  }))

describe('review 57 M-1: a full assignment chunk with lanes plans its resyncs under real limits', () => {
  it('4 members at 48 records, resync (the default): the write plans, every simulation within 64 locks and 1,232 B', async () => {
    const { a, mints, table, lanes } = fixture(4)
    const { chain, sims } = limitedChain(a, table, lanes, 150_000)
    const r = await op.generate(chain, params(mints)).catch((e: unknown) => {
      // at 376a7e89: refused at planning, the resync simulated after the assignment over 64 locks
      throw new Error(
        `planning refused (${e instanceof Error ? e.message.slice(0, 120) : String(e)}); refused simulations: ${JSON.stringify(sims.filter((x) => x.refused))}`,
      )
    })
    const txs = shapeOf(r)
    // the assignment alone (its chunk takes every lock), then the resyncs of its 4 lanes, which
    // are reported stale until they land
    assert.deepEqual(txs[0]!.names, ['assignMemberPolicies'])
    assert.ok(txs.length >= 2)
    assert.ok(txs.slice(1).every((t) => t.names.every((n) => n === 'assignLanePolicies')))
    assert.equal(r.stale.length, 4)
    assert.ok(
      sims.every((s) => !s.refused),
      JSON.stringify(sims.filter((s) => s.refused)),
    )
    // m-1: simulated alone (5k a lane) with the 20k-a-lane bound, never with the assignment's CU
    for (const t of txs.slice(1)) {
      const n = 4 / (txs.length - 1)
      assert.equal(
        t.limit,
        Math.ceil(1.1 * RESYNC_LANE_CU_BEFORE * n) + RESYNC_SOURCE_MOVE_CU_PER_LANE * n,
        JSON.stringify(txs),
      )
    }
  })
})

describe('review 57 m-1, m-2: a resync that fits one transaction with its assignment', () => {
  it("is simulated after it by the packer, its limit its own CU: 1.1 × 20k a lane, not the assignment's", async () => {
    // 2 members at 10 records: assignment (1.37M) + both resyncs runs out of compute, so the
    // resyncs go after it; assignment + one resync fits one transaction (locks, bytes and CU)
    const { a, mints, table, lanes } = fixture(2, 10)
    const { chain, sims } = limitedChain(a, table, lanes, 1_370_000)
    const r = await op.generate(chain, params(mints))
    const txs = shapeOf(r)
    // the packer may put the assignment and one resync together (the resync after it); the
    // other resync goes in a transaction of its own (the three run out of compute together)
    assert.deepEqual(
      txs.map((t) => t.names),
      [['assignMemberPolicies', 'assignLanePolicies'], ['assignLanePolicies']],
    )
    // that one simulated after the assignment (20k, not the 5k before it) and read as its own
    // (not 1.39M): ceil(1.1 × 20k), no bound added
    assert.equal(txs[1]!.limit, Math.ceil(1.1 * RESYNC_LANE_CU_AFTER))
    assert.ok(sims.every((s) => !s.refused))
  })
})

describe('review 57 (round 3): a later token-pause direction is sized after the earlier one', () => {
  const op2 = POOL_GROUP_TOKEN_PAUSE_OPERATIONS.setPoolGroupTokenPause
  /** CU of `set_token_pause`: outbound heavy (so the two directions do not share a transaction), inbound 9k after an earlier write of the mint in the simulation, 3k before it. */
  const OUT_CU = 1_395_000
  const IN_AFTER = 9_000
  const IN_BEFORE = 3_000

  it('the inbound clear after a heavy outbound pause: too heavy to simulate after it, sized alone with the bound', async () => {
    const mint = Keypair.generate().publicKey
    const a: Accounts = new Map()
    a.set(GROUP.toBase58(), {
      data: account(
        'Group',
        encodeType('Group', (v) => {
          Object.assign(v, {
            version: 3,
            owner: OWNER,
            maxBpsFee: 1000,
            chainSelectors: [bn(SEPOLIA)],
            nextPolicyId: 8,
            roles: roleTable({
              ...Object.fromEntries(POOL_GROUP_ROLES.map((r) => [r, [] as PublicKey[]])),
              PAUSER_ROLE: [OWNER],
            }),
          })
        }),
      ),
      owner: PROGRAM,
    })
    a.set(SYSVAR_CLOCK_PUBKEY.toBase58(), { data: clockData(), owner: SYSVAR_OWNER })
    // the group's slot on the mint: inbound paused
    const tail = Buffer.alloc(64)
    STATE_GROUP_PAUSE_MARKER.copy(tail, 0)
    GROUP.toBuffer().copy(tail, 8)
    tail[41] = 1
    put(a, deriveTokenPoolConfigPda(PROGRAM, mint), Buffer.concat([stateData(mint), tail]))
    const sims: { names: string[]; units: number }[] = []
    const chain = chainWith(a, {
      features: '2i-b1',
      getProgramAccounts: async () => [],
      simulate: async (tx: VersionedTransaction, config?: unknown) => {
        // the write guard's simulation reads post-state accounts: the state as it is
        const read: unknown = Reflect.get(
          Object(Reflect.get(Object(config), 'accounts')),
          'addresses',
        )
        if (Array.isArray(read))
          return {
            context: { slot: 101 },
            value: {
              err: null,
              logs: [],
              accounts: read.map((k: unknown) => {
                const data = typeof k === 'string' ? a.get(k)?.data : undefined
                return data
                  ? {
                      data: [data.toString('base64'), 'base64'],
                      owner: PROGRAM.toBase58(),
                      lamports: 1,
                    }
                  : null
              }),
            },
          }
        const keys = tx.message.staticAccountKeys
        const logs: string[] = []
        const names: string[] = []
        let units = 0
        let paused = false
        for (const ix of tx.message.compiledInstructions) {
          const program = keys[ix.programIdIndex]!
          logs.push(`Program ${program.toBase58()} invoke [1]`)
          if (program.equals(PROGRAM)) {
            const d = poolGroupsCoder.instruction.decode(Buffer.from(ix.data))
            const outbound = JSON.stringify(d?.data ?? {}).includes('outbound')
            names.push(outbound ? 'out' : 'in')
            const cu = outbound ? OUT_CU : paused ? IN_AFTER : IN_BEFORE
            paused = true
            units += cu
            logs.push(`Program ${program.toBase58()} consumed ${cu} of 1400000 compute units`)
          }
          logs.push(`Program ${program.toBase58()} success`)
        }
        sims.push({ names, units })
        return {
          context: { slot: 0 },
          value:
            units > 1_400_000
              ? {
                  err: { InstructionError: [names.length, 'ComputationalBudgetExceeded'] },
                  logs,
                  unitsConsumed: 1_400_000,
                  returnData: null,
                }
              : { err: null, logs, unitsConsumed: units, returnData: null },
        }
      },
    })
    Object.assign(chain.connection, { getSlot: async () => 100 })
    const r = await op2.generate(chain, {
      poolProgramAddress: PROGRAM.toBase58(),
      poolGroupAddress: GROUP.toBase58(),
      payer: OWNER.toBase58(),
      budget: { computeUnitPrice: 0 },
      tokenAddresses: [mint.toBase58()],
      pausedOutbound: true,
      pausedInbound: false,
    })
    const txs = r.transactions.map((t) => t.computeUnitLimit)
    // the two directions run out of compute together (1.395M + the inbound write): two
    // transactions, and the inbound write cannot be simulated after the outbound one either. It is
    // sized alone (3k before it) with the bound: ceil(1.1 × 3k) + 10k, at least the 9k it takes
    // after it (at 376a7e89: ceil(1.1 × 3k) alone, below what it spends on chain)
    assert.equal(txs.length, 2, JSON.stringify(sims))
    assert.equal(txs[1], Math.ceil(1.1 * IN_BEFORE) + TOKEN_PAUSE_AFTER_CU_PER_MINT)
    assert.ok(txs[1]! >= IN_AFTER)
  })
})

describe('round 4c: the later token-pause direction under the real Squads budget takes the 10k-a-mint bound', () => {
  const op3 = POOL_GROUP_TOKEN_PAUSE_OPERATIONS.setPoolGroupTokenPause
  const VAULT = Keypair.generate().publicKey
  /** CU of a `set_token_pause` per mint, whatever ran before (the bound is what this test shows). */
  const PER_MINT = 3_000

  /** `n` members of GROUP, outbound paused by the group's slot. */
  function members(n: number): Accounts {
    const a: Accounts = new Map()
    a.set(GROUP.toBase58(), {
      data: account(
        'Group',
        encodeType('Group', (v) => {
          Object.assign(v, {
            version: 3,
            owner: OWNER,
            maxBpsFee: 1000,
            chainSelectors: [bn(SEPOLIA)],
            nextPolicyId: 8,
            roles: roleTable({
              ...Object.fromEntries(POOL_GROUP_ROLES.map((r) => [r, [] as PublicKey[]])),
              PAUSER_ROLE: [VAULT],
              UNPAUSER_ROLE: [VAULT],
            }),
          })
        }),
      ),
      owner: PROGRAM,
    })
    a.set(SYSVAR_CLOCK_PUBKEY.toBase58(), { data: clockData(), owner: SYSVAR_OWNER })
    for (let i = 0; i < n; i++) {
      const mint = Keypair.generate().publicKey
      const tail = Buffer.alloc(64)
      STATE_GROUP_PAUSE_MARKER.copy(tail, 0)
      GROUP.toBuffer().copy(tail, 8)
      tail[40] = 1 // outbound paused
      tail[42] = 1 // bound member
      tail.writeUInt32LE(i, 44)
      put(a, deriveTokenPoolConfigPda(PROGRAM, mint), Buffer.concat([stateData(mint), tail]))
      put(
        a,
        poolGroupPdas.groupMember(PROGRAM, mint),
        Buffer.concat([
          disc('GroupMember'),
          Buffer.from([1, 255]),
          GROUP.toBuffer(),
          mint.toBuffer(),
          u32(i),
          u32(0),
          OWNER.toBuffer(),
          u32(0),
          u32(0),
        ]),
      )
    }
    return a
  }

  it('8 members, no table, squads-v4: outbound and inbound in two vault transactions; the inbound limit carries 8 × 10k', async () => {
    const a = members(8)
    const chain = chainWith(a, {
      features: '2i-b1',
      getProgramAccounts: async () => [],
      simulate: async (tx: VersionedTransaction, config?: unknown) => {
        // the write guard reads post-state accounts: the state as it is
        const read: unknown = Reflect.get(
          Object(Reflect.get(Object(config), 'accounts')),
          'addresses',
        )
        if (Array.isArray(read))
          return {
            context: { slot: 101 },
            value: {
              err: null,
              logs: [],
              accounts: read.map((k: unknown) => {
                const data = typeof k === 'string' ? a.get(k)?.data : undefined
                return data
                  ? {
                      data: [data.toString('base64'), 'base64'],
                      owner: PROGRAM.toBase58(),
                      lamports: 1,
                    }
                  : null
              }),
            },
          }
        let units = 0
        const logs: string[] = []
        for (const ix of tx.message.compiledInstructions) {
          const program = tx.message.staticAccountKeys[ix.programIdIndex]!
          logs.push(`Program ${program.toBase58()} invoke [1]`)
          if (program.equals(PROGRAM)) {
            // after the 6 fixed accounts: (State, proof) per mint
            const cu = PER_MINT * ((ix.accountKeyIndexes.length - 6) / 2)
            units += cu
            logs.push(`Program ${program.toBase58()} consumed ${cu} of 1400000 compute units`)
          }
          logs.push(`Program ${program.toBase58()} success`)
        }
        return {
          context: { slot: 0 },
          value: { err: null, logs, unitsConsumed: units, returnData: null },
        }
      },
    })
    Object.assign(chain.connection, { getSlot: async () => 100 })
    const r = await op3.generate(chain, {
      poolProgramAddress: PROGRAM.toBase58(),
      poolGroupAddress: GROUP.toBase58(),
      payer: VAULT.toBase58(),
      budget: { computeUnitPrice: 0, executor: 'squads-v4' },
      tokenAddresses: mintsOf(a),
      pausedOutbound: false,
      pausedInbound: true,
    })
    const txs = r.transactions.map((t) => ({
      dirs: t.instructions
        .filter((ix) => ix.programId.equals(PROGRAM))
        .map((ix) =>
          JSON.stringify(poolGroupsCoder.instruction.decode(ix.data)?.data).includes('outbound')
            ? 'out'
            : 'in',
        ),
      limit: t.computeUnitLimit,
    }))
    assert.deepEqual(
      txs.map((t) => t.dirs),
      [['out'], ['in']],
    )
    // the same instruction shape and CU both ways: the inbound limit is the outbound one plus
    // the alone path's bound, 8 × TOKEN_PAUSE_AFTER_CU_PER_MINT
    assert.equal(txs[1]!.limit - txs[0]!.limit, 8 * TOKEN_PAUSE_AFTER_CU_PER_MINT)
  })
})

/** The mints of the members `members()` put in `a` (from their `GroupMember` accounts). */
function mintsOf(a: Accounts): string[] {
  return [...a.values()].flatMap(({ data }) =>
    data.subarray(0, 8).equals(disc('GroupMember'))
      ? [new PublicKey(data.subarray(8 + 2 + 32, 8 + 2 + 64)).toBase58()]
      : [],
  )
}
