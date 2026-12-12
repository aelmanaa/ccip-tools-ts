/**
 * Fixtures of the 2i-d member-list tests (S11 2i-d and its fix rounds): a group whose CONNECTION
 * HOLDER writes, a member of MINT with a stored section (and lane payers), its pool `State`, a chain
 * whose simulations succeed, and the request and section builders over known EVM selectors.
 */

import { Buffer } from 'buffer'

import { type PublicKey, type VersionedTransaction, PublicKey as Key } from '@solana/web3.js'
import bs58 from 'bs58'

import SELECTORS from '../../../../selectors.ts'
import { encodeAddressToAny } from '../../../../shared/codec.ts'
import { CCTParamsInvalidError } from '../../../errors.ts'
import { laneFamilyOf } from '../../../remote-address.ts'
import { poolGroupPdas, poolGroupsCoder } from '../accounts.ts'
import {
  type Accounts,
  GROUP,
  MINT,
  PROGRAM,
  STATE,
  account,
  chainWith,
  disc,
  encodeType,
} from '../fixtures.test.helpers.ts'
import { type MemberSectionEntry, encodeMemberSection } from '../member-remote-tokens.ts'
import { HOLDER, OWNER, POOL_OWNER, groupAccounts, put } from './b1-fixtures.ts'

export const MEMBER = poolGroupPdas.groupMember(PROGRAM, MINT)
/** Known EVM selectors (a member's chains must name known chains to parse their tokens). */
export const EVM = Object.values(SELECTORS)
  .map((v) => BigInt(v.selector))
  .filter((s) => laneFamilyOf(s) === 'EVM')
  .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
export const evmToken = (i: number) => `0x${(i + 1).toString(16).padStart(40, '0')}`
/** An EVM token as the member stores it (32-byte ABI word). */
export const stored = (i: number) => Buffer.from(encodeAddressToAny(evmToken(i)))

export const u32 = (n: number) => Buffer.from(Uint32Array.of(n).buffer)
/** A `GroupMember` of GROUP for MINT with `section` (version 2 with a zero ext when `v2`). */
export function memberData(
  section: MemberSectionEntry[],
  o: { v2?: boolean; payers?: bigint[] } = {},
) {
  const payers = o.payers ?? []
  return Buffer.concat([
    disc('GroupMember'),
    Buffer.from([o.v2 ? 2 : 1, 255]),
    GROUP.toBuffer(),
    MINT.toBuffer(),
    u32(0),
    u32(payers.length),
    POOL_OWNER.toBuffer(),
    encodeMemberSection(section),
    u32(payers.length),
    ...payers.flatMap((s) => {
      const b = Buffer.alloc(8)
      b.writeBigUInt64LE(s)
      return [b, OWNER.toBuffer()]
    }),
    ...(o.v2 ? [Buffer.alloc(32)] : []),
  ])
}
export const ownedState = () =>
  account(
    'State',
    encodeType('State', (v) => {
      v.version = 1
      Object.assign(v.config as object, { mint: MINT, decimals: 9, owner: POOL_OWNER })
    }),
  )
/** Program accounts filtered by memcmp, as an RPC's getProgramAccounts answers. */
export const listing = (accounts: Accounts) => async (program: PublicKey, config: unknown) => {
  const filters =
    (config as { filters?: { memcmp?: { offset: number; bytes: string } }[] }).filters ?? []
  return [...accounts.entries()]
    .filter(([, a]) => a.owner.equals(program))
    .filter(([, a]) =>
      filters.every(
        ({ memcmp }) =>
          !memcmp ||
          a.data
            .subarray(memcmp.offset, memcmp.offset + bs58.decode(memcmp.bytes).length)
            .equals(Buffer.from(bs58.decode(memcmp.bytes))),
      ),
    )
    .map(([k, a]) => ({ pubkey: new Key(k), account: { ...a, lamports: 1, executable: false } }))
}
/**
 * The group (CONNECTION, or `roles`, held by HOLDER), the member with `section` (and `payers`: its
 * lanes), its pool `State`; `patch` edits the group.
 */
export function accountsWith(
  section: MemberSectionEntry[],
  o: {
    payers?: bigint[]
    patch?: (g: Record<string, unknown>) => void
    /** Roles HOLDER holds (default: CONNECTION_ROLE). */
    roles?: string[]
    /** Who holds them (default: HOLDER). */
    holder?: PublicKey
  } = {},
): Accounts {
  const a = groupAccounts({
    inline: (o.roles ?? ['CONNECTION_ROLE']).map((r) => [r, [o.holder ?? HOLDER]]),
    ...(o.patch && { patch: o.patch }),
  })
  put(a, MEMBER, memberData(section, { ...(o.payers && { payers: o.payers }) }))
  put(a, STATE, ownedState())
  return a
}
/** A chain over `accounts` whose simulations succeed at `unitsConsumed` (default 50k), or its answer per transaction. */
export const chainFrom = (
  accounts: Accounts,
  features: '2i-b3a' | '2i-d' | '2i-g' = '2i-d',
  unitsConsumed: number | ((tx: VersionedTransaction) => number) = 50_000,
) => {
  const chain = chainWith(accounts, {
    features,
    getProgramAccounts: listing(accounts),
    simulate: async (tx) => ({
      context: { slot: 0 },
      value: {
        err: null,
        logs: [],
        unitsConsumed: typeof unitsConsumed === 'number' ? unitsConsumed : unitsConsumed(tx),
        returnData: null,
      },
    }),
  })
  Object.assign(chain.connection, { getSlot: async () => 100 })
  return chain
}
export type Ix = {
  programId: PublicKey
  data: Buffer
  keys: { pubkey: PublicKey; isWritable: boolean }[]
}
export const programIxs = (r: { transactions: { instructions: Ix[] }[] }) =>
  r.transactions.flatMap((t) => t.instructions).filter((i) => i.programId.equals(PROGRAM))
export const nameOf = (ix: { data: Buffer }) => poolGroupsCoder.instruction.decode(ix.data)?.name
export const upsertOf = (from: number, n: number) => [
  {
    tokenAddress: MINT.toBase58(),
    remoteTokens: Array.from({ length: n }, (_, k) => ({
      remoteChainSelectors: [EVM[from + k]!],
      token: evmToken(from + k),
      decimals: 18,
    })),
  },
]
export const distinct = (from: number, n: number): MemberSectionEntry[] =>
  Array.from({ length: n }, (_, k) => ({
    chains: [EVM[from + k]!],
    token: stored(from + k),
    decimals: 18,
  }))
export const isParam = (param: string, text?: RegExp) => (e: unknown) =>
  e instanceof CCTParamsInvalidError &&
  e.context.param === param &&
  (!text || text.test(String(e.message)))
