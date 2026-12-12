/**
 * Coder-built fixtures of a pool group on a b1 program (S11 phase 2b and its fix round): a group,
 * members (`GroupMember` v1/v2), policy 3 and its Sepolia record, bound `State`s, driven lanes, and a
 * chain whose simulations succeed (or apply the program's rules, see `refusingChain` in s11g).
 */

import { type VersionedTransaction, Keypair, PublicKey, SYSVAR_CLOCK_PUBKEY } from '@solana/web3.js'
import bs58 from 'bs58'

import { IDL as BASE_2I } from '../../../../solana/idl/pool-groups-f227fc7/BASE_TOKEN_POOL.ts'
import {
  LANE_DRIVEN_MARKER,
  POLICY_CHAIN_RECORD_FIXED_LEN,
  STATE_GROUP_PAUSE_MARKER,
  poolGroupPdas,
  poolGroupsCoder,
} from '../accounts.ts'
import { typeBit } from '../decode.ts'
import {
  type Accounts,
  type ProbeFeatures,
  GCP,
  GROUP,
  MINT,
  PROGRAM,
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
  lane,
} from '../fixtures.test.helpers.ts'
import { roleTable } from '../roles.test.helpers.ts'
import { POOL_GROUP_ROLES } from '../types.ts'

export const OWNER = Keypair.generate().publicKey
export const HOLDER = Keypair.generate().publicKey
export const POOL_OWNER = Keypair.generate().publicKey
export const key = (n: number) => new PublicKey(Buffer.alloc(32, n))
export const SYSVAR_OWNER = new PublicKey('Sysvar1111111111111111111111111111111111111')
export const u32 = (n: number) => {
  const b = Buffer.alloc(4)
  b.writeUInt32LE(n)
  return b
}
export const u64 = (n: bigint) => {
  const b = Buffer.alloc(8)
  b.writeBigUInt64LE(n)
  return b
}
export const POLICY3 = poolGroupPdas.policy(PROGRAM, GROUP, 3)
export const RECORD3 = poolGroupPdas.policyChain(PROGRAM, POLICY3, SEPOLIA)

/** A `GroupMember` (version 2 with `refs`), listing `chains` (a 20-byte token each), paying `paid`. */
export function memberData(
  o: {
    refs?: number[]
    epoch?: number
    chains?: bigint[]
    paid?: bigint[]
    laneCount?: number
    /** `connection_subset_count`. */
    count?: number
  } = {},
): Buffer {
  const chains = o.chains ?? []
  const paid = o.paid ?? []
  return Buffer.concat([
    disc('GroupMember'),
    Buffer.from([o.refs ? 2 : 1, 255]),
    GROUP.toBuffer(),
    MINT.toBuffer(),
    u32(0),
    u32(o.laneCount ?? paid.length),
    POOL_OWNER.toBuffer(),
    u32(chains.length ? 1 : 0),
    ...(chains.length
      ? [u32(chains.length), ...chains.map(u64), u32(20), Buffer.alloc(20, 0x11), Buffer.from([18])]
      : []),
    u32(paid.length),
    ...paid.flatMap((s) => [u64(s), OWNER.toBuffer()]),
    ...(o.refs ? [...o.refs.map(u32), u32(o.epoch ?? 0), u32(o.count ?? 0)] : []),
  ])
}

/** A version-2 `Policy` carrying `types` on Sepolia. */
export const policyData = (
  types: Parameters<typeof typeBit>[0][],
  providerFlags = 0,
  id = 3,
  patch: (v: Record<string, unknown>) => void = () => {},
) =>
  account(
    'Policy',
    encodeType('Policy', (v) => {
      Object.assign(v, {
        version: 2,
        group: GROUP,
        policyId: id,
        classes: types.reduce((m, t) => m | typeBit(t), 0),
        providerFlags,
        chainSelectors: [bn(SEPOLIA)],
      })
      patch(v)
    }),
  )

/** Policy 3's Sepolia record (every type), `mode`, an empty bitmap. */
export function recordData(
  o: {
    mode?: 'off' | 'allMembers' | 'subset'
    ccvs?: PublicKey[]
    allowedFinality?: { flags: number; blockDepth: number }
    /** The record's type bits (default: every type). */
    classes?: number
  } = {},
) {
  const body = account(
    'PolicyChainRecord',
    encodeType('PolicyChainRecord', (v) => {
      Object.assign(v, {
        version: 2,
        policy: POLICY3,
        remoteChainSelector: bn(SEPOLIA),
        group: GROUP,
        classes: o.classes ?? 0b11_1111,
        laneMode: { [o.mode ?? 'off']: {} },
      })
      const sections = v.sections as {
        security: { current: { outbound: PublicKey[] } }
        connection: Record<string, unknown>
      }
      sections.security.current.outbound = o.ccvs ?? []
      if (o.allowedFinality) sections.connection.allowedFinalityConfig = o.allowedFinality
    }),
  )
  const fixed = Buffer.alloc(POLICY_CHAIN_RECORD_FIXED_LEN)
  body.copy(fixed, 0, 0, Math.min(body.length, POLICY_CHAIN_RECORD_FIXED_LEN))
  return Buffer.concat([fixed, Buffer.from([0])])
}

/** A `State` whose 64-byte group tail binds `MINT` to `GROUP` as member 0 at `epoch`. */
export function boundState(epoch: number): Buffer {
  const tail = Buffer.alloc(64)
  STATE_GROUP_PAUSE_MARKER.copy(tail, 0)
  GROUP.toBuffer().copy(tail, 8)
  tail[42] = 1
  tail.writeUInt32LE(epoch, 52)
  return Buffer.concat([ownedState(), tail])
}

/** A pool `State` of `MINT` owned by `POOL_OWNER`. */
export const ownedState = () =>
  account(
    'State',
    encodeType('State', (v) => {
      v.version = 1
      Object.assign(v.config as object, { mint: MINT, decimals: 9, owner: POOL_OWNER })
    }),
  )

export type GroupOpts = {
  inline?: [string, PublicKey[]][]
  record?: Parameters<typeof groupChainData>[0]
  patch?: (v: Record<string, unknown>) => void
}
export function groupAccounts(o: GroupOpts = {}): Accounts {
  const data = account(
    'Group',
    encodeType('Group', (v) => {
      Object.assign(v, {
        version: 3,
        owner: OWNER,
        maxBpsFee: 1000,
        chainSelectors: [bn(SEPOLIA)],
        nextPolicyId: 4,
      })
      if (o.inline) {
        const holders = Object.fromEntries(POOL_GROUP_ROLES.map((r) => [r, [] as PublicKey[]]))
        for (const [role, keys] of o.inline) holders[role] = keys
        Object.assign(v, { roles: roleTable(holders) })
      }
      o.patch?.(v)
    }),
  )
  return new Map([
    [GROUP.toBase58(), { data, owner: PROGRAM }],
    [GCP.toBase58(), { data: groupChainData(o.record ?? {}), owner: PROGRAM }],
    [SYSVAR_CLOCK_PUBKEY.toBase58(), { data: clockData(), owner: SYSVAR_OWNER }],
  ])
}
export const put = (a: Accounts, k: PublicKey, data: Buffer) =>
  a.set(k.toBase58(), { data, owner: PROGRAM })

export function chainOf(accounts: Accounts, features: ProbeFeatures = '2i-b1') {
  const chain = chainWith(accounts, {
    features,
    getProgramAccounts: async () => [],
    simulate: async () => ({
      context: { slot: 0 },
      value: { err: null, logs: [], unitsConsumed: 20_000, returnData: null },
    }),
  })
  Object.assign(chain.connection, { getSlot: async () => 100 })
  return chain
}
export const base = (payer: PublicKey) => ({
  poolProgramAddress: PROGRAM.toBase58(),
  poolGroupAddress: GROUP.toBase58(),
  payer: payer.toBase58(),
  budget: { computeUnitPrice: 0 },
})
export type Ix = {
  programId: PublicKey
  data: Buffer
  keys: { pubkey: PublicKey; isWritable: boolean }[]
}
export const programIxs = (result: { transactions: { instructions: Ix[] }[] }) =>
  result.transactions.flatMap((t) => t.instructions).filter((i) => i.programId.equals(PROGRAM))
export const nameOf = (ix: { data: Buffer }) => poolGroupsCoder.instruction.decode(ix.data)?.name
export const lane0 = { tokenAddress: MINT.toBase58(), remoteChainSelector: SEPOLIA }

/** A driven lane of member 0 (revision 1, every type from the group default), at `epoch`. */
export function drivenLane(
  epoch: number,
  o: { sources?: [number, number, number, number]; slots?: PublicKey[] } = {},
) {
  const v2 = chainConfigV2Data({
    group: GROUP,
    sources: o.sources ?? [1, 1, 1, 1],
    ...(o.slots && { slots: o.slots }),
    rev1: { remotePool: 1, destOverhead: 1 },
    driven: true,
    memberIndex: 0,
  })
  v2.writeUInt32LE(epoch, chainConfigV2Data().length + 198)
  return lane({ cc: chainConfigData(LANE_DRIVEN_MARKER), v2 })
}

/** The program's error code of `name` (from the vendored IDL). */
export const errorCode = (name: string): number => {
  const e = BASE_2I.errors.find((x) => x.name === name)
  if (!e) throw new Error(`no error ${name}`)
  return e.code
}

/** The pool-program instructions of a simulated transaction: name, decoded data and keys. */
function programInstructions(tx: VersionedTransaction) {
  const keys = tx.message.staticAccountKeys
  return tx.message.compiledInstructions.flatMap((ix, index) => {
    if (!keys[ix.programIdIndex]?.equals(PROGRAM)) return []
    const decoded = poolGroupsCoder.instruction.decode(Buffer.from(ix.data))
    return decoded
      ? [
          {
            index,
            name: decoded.name,
            data: decoded.data,
            keys: ix.accountKeyIndexes.map((i) => keys[i]!),
          },
        ]
      : []
  })
}

/** Which program rules the refusing chain applies (each mirrors the program for that case). */
export type ProgramRules = {
  /**
   * `assign_lane_policies` with `follow_member` (`load_records`, `require_records_passed`): every
   * record it passes must exist (`PolicyRecordMissing`).
   */
  resyncRecordsExist?: boolean
  /**
   * `close_group_lanes` after a resync in the same transaction (`release_lane_references`): the close
   * passes every existing record the resync passed, which the post-resync lane references
   * (`PolicyRecordMissing`).
   */
  closeAfterResyncPassesRecords?: boolean
  /** The lane is stale: a non-role close without a resync before it fails `LaneAssignmentStale`. */
  staleWithoutResync?: boolean
  /** The lane is admitted and enabled by its source: a non-role close fails `GroupLaneStillEnabled`. */
  stillEnabled?: boolean
}

/**
 * A chain whose simulations apply `rules` to the transaction (the program's refusals for the case),
 * and otherwise succeed.
 */
export function refusingChainOf(
  accounts: Accounts,
  rules: ProgramRules,
  features: '2i' | '2i-b1' = '2i-b1',
) {
  const refuse = (index: number, name: string) => ({
    context: { slot: 0 },
    value: {
      err: { InstructionError: [index, { Custom: errorCode(name) }] },
      logs: [],
      unitsConsumed: 0,
      returnData: null,
    },
  })
  const chain = chainWith(accounts, {
    features,
    // the program's accounts matching the memcmp and dataSize filters (the member listings)
    getProgramAccounts: async (_program: PublicKey, config: unknown) => {
      const filters: unknown = Reflect.get(Object(config), 'filters')
      const list = Array.isArray(filters) ? filters : []
      return [...accounts]
        .filter(([, a]) => a.owner.equals(PROGRAM))
        .filter(([, a]) =>
          list.every((f: unknown) => {
            const size: unknown = Reflect.get(Object(f), 'dataSize')
            if (typeof size === 'number') return a.data.length === size
            const memcmp: unknown = Reflect.get(Object(f), 'memcmp')
            if (!memcmp) return true
            const offset = Number(Reflect.get(Object(memcmp), 'offset'))
            const bytes = bs58.decode(String(Reflect.get(Object(memcmp), 'bytes')))
            return a.data.subarray(offset, offset + bytes.length).equals(Buffer.from(bytes))
          }),
        )
        .map(([k, a]) => ({
          pubkey: new PublicKey(k),
          account: { ...a, lamports: 1, executable: false },
        }))
    },
    simulate: async (tx: VersionedTransaction) => {
      const ixs = programInstructions(tx)
      let resync: PublicKey[] | undefined
      for (const ix of ixs) {
        if (ix.name === 'assignLanePolicies') {
          const params = (ix.data as { params: { followMember: boolean; recordCount: number } })
            .params
          if (!params.followMember) continue
          const records = ix.keys.slice(6, 6 + params.recordCount)
          if (rules.resyncRecordsExist && records.some((r) => !accounts.has(r.toBase58())))
            return refuse(ix.index, 'PolicyRecordMissing')
          resync = records
        }
        if (ix.name === 'closeGroupLanes') {
          if (rules.stillEnabled) return refuse(ix.index, 'GroupLaneStillEnabled')
          if (!resync && rules.staleWithoutResync) return refuse(ix.index, 'LaneAssignmentStale')
          if (
            resync &&
            rules.closeAfterResyncPassesRecords &&
            resync.some((r) => accounts.has(r.toBase58()) && !ix.keys.some((k) => k.equals(r)))
          )
            return refuse(ix.index, 'PolicyRecordMissing')
        }
      }
      return {
        context: { slot: 0 },
        value: { err: null, logs: [], unitsConsumed: 20_000, returnData: null },
      }
    },
  })
  Object.assign(chain.connection, { getSlot: async () => 100 })
  return chain
}
