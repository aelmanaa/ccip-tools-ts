/**
 * Coder-built fixtures of the mint-level CCV copy (2i b3a, S11 phase 3): sections, a bound `State`
 * with sections, a lane flagged `CCV_FROM_MINT` (or not).
 */

import { Buffer } from 'buffer'

import { PublicKey } from '@solana/web3.js'

import { deriveTokenPoolChainConfigV2Pda } from '../../../../solana/token-pool.ts'
import { deriveTokenPoolConfigPda } from '../../programs/token-pool.ts'
import { poolGroupPdas, poolGroupsCoder } from '../accounts.ts'
import {
  type Accounts,
  CCV,
  GROUP,
  MINT,
  PROGRAM,
  bn,
  chainConfigV2Data,
  groupChainData,
} from '../fixtures.test.helpers.ts'
import { MINT_CCV_SECTION_MARKER, STATE_SECTION_HEADER_LEN } from '../mint-ccv.ts'
import { field } from '../operations/write-common.ts'
import { boundState, groupAccounts, memberData, put } from './b1-fixtures.ts'

/** A stored set: the lists in force and, optionally, a pending set. */
export type StoredSet = {
  current: { outbound: PublicKey[]; inbound: PublicKey[]; epoch: ReturnType<typeof bn> }
  pending: {
    outbound: PublicKey[]
    inbound: PublicKey[]
    epoch: ReturnType<typeof bn>
    activatesAt: ReturnType<typeof bn>
  } | null
}

/** A `CcvCopy` with `outbound` / `inbound` in force and nothing pending. */
export const ccvSet = (
  outbound: PublicKey[],
  inbound: PublicKey[] = [],
  epoch = 1n,
): StoredSet => ({
  current: { outbound, inbound, epoch: bn(epoch) },
  pending: null,
})

/** `set` with `outbound` pending from `activatesAt`. */
export const withPending = (
  set: StoredSet,
  outbound: PublicKey[],
  activatesAt: bigint,
  inbound: PublicKey[] = [],
): StoredSet => ({
  ...set,
  pending: { outbound, inbound, epoch: bn(2n), activatesAt: bn(activatesAt) },
})

/** A `MintCcvSection` body: `sets` (the first the default), `chains` entries. */
export function sectionBody(
  o: {
    source?: PublicKey
    sets?: StoredSet[]
    defaultSet?: number
    chains?: [bigint, number][]
  } = {},
) {
  return Buffer.from(
    poolGroupsCoder.types.encode('MintCcvSection', {
      version: 1,
      source: o.source ?? PublicKey.default,
      sets: o.sets ?? [ccvSet([CCV])],
      defaultSet: o.defaultSet ?? 0,
      chains: (o.chains ?? []).map(([c, set]) => ({ remoteChainSelector: bn(c), set })),
    }),
  )
}

/** A section header + body after the tail: marker, group, member index, length. */
export function section(
  body: Buffer,
  o: { group?: PublicKey; memberIndex?: number; marker?: Buffer } = {},
) {
  const header = Buffer.alloc(STATE_SECTION_HEADER_LEN)
  ;(o.marker ?? MINT_CCV_SECTION_MARKER).copy(header, 0)
  ;(o.group ?? GROUP).toBuffer().copy(header, 8)
  header.writeUInt32LE(o.memberIndex ?? 0, 40)
  header.writeUInt16LE(body.length, 44)
  return Buffer.concat([header, body])
}

/** A bound `State` of `MINT` (member 0) followed by `sections`. */
export const stateWith = (...sections: Buffer[]) => Buffer.concat([boundState(1), ...sections])
export const STD_LEN = boundState(1).length - 64

/** A flagged (or not) hand-linked lane of `MINT` on Sepolia, every type from the group record. */
export function flaggedLane(
  o: {
    flagged?: boolean
    sources?: [number, number, number, number]
    slots?: PublicKey[]
    mint?: PublicKey
  } = {},
) {
  const v2 = chainConfigV2Data(
    {
      group: GROUP,
      sources: o.sources ?? [1, 1, 1, 1],
      counted: true,
      rev1: { remotePool: 1, destOverhead: 1 },
      ...(o.slots && { slots: o.slots }),
    },
    o.mint ?? MINT,
  )
  const at = chainConfigV2Data().length + 202
  if (o.flagged ?? true) v2.writeUInt8(v2.readUInt8(at) | (1 << 1), at)
  return v2
}

/** A lane's `ChainConfigV2` PDA. */
export const v2Of = (c: bigint, mint = MINT) => deriveTokenPoolChainConfigV2Pda(PROGRAM, c, mint)

/** `data` with every occurrence of `MINT`'s bytes replaced by `mint`'s. */
export function withMint(data: Buffer, mint: PublicKey): Buffer {
  const out = Buffer.from(data)
  const from = MINT.toBuffer()
  for (let at = out.indexOf(from); at >= 0; at = out.indexOf(from, at + 32))
    mint.toBuffer().copy(out, at)
  return out
}

/**
 * A group whose chains carry records with `ccvs[c]` (default: `[CCV]`; the group default has none,
 * so a record with CCVs is chain-specific), member `mint` assigned the group's records, its `State`
 * with `sections`, and a lane per chain (`flagged`, `sources`).
 */
export function crank(
  o: {
    chains?: bigint[]
    ccvs?: (c: bigint) => PublicKey[]
    /** 2i-e: the record's inbound CCVs in force. */
    inbound?: (c: bigint) => PublicKey[]
    /** 2i-e: the record's CCVs pending from `activatesAt`. */
    pending?: (
      c: bigint,
    ) => { outbound: PublicKey[]; inbound?: PublicKey[]; activatesAt: bigint } | null
    lanes?: (c: bigint) => { flagged?: boolean; sources?: [number, number, number, number] } | null
    sections?: Buffer[]
    mints?: PublicKey[]
    accounts?: Accounts
  } = {},
): Accounts {
  const chains = o.chains ?? [1n]
  const accounts =
    o.accounts ??
    groupAccounts({
      inline: [],
      patch: (v) => Object.assign(v, { chainSelectors: chains.map(bn) }),
    })
  for (const c of chains) {
    const pending = o.pending?.(c)
    put(
      accounts,
      poolGroupPdas.groupChain(PROGRAM, GROUP, c),
      groupChainData({
        selector: c,
        ccvs: o.ccvs ? o.ccvs(c) : [CCV],
        ...(o.inbound && { inboundCcvs: o.inbound(c) }),
        ...(pending && { pendingCcvs: pending }),
      }),
    )
  }
  for (const mint of o.mints ?? [MINT]) {
    put(
      accounts,
      poolGroupPdas.groupMember(PROGRAM, mint),
      withMint(memberData({ refs: [0, 0, 0, 0, 0, 0], laneCount: 0 }), mint),
    )
    put(
      accounts,
      deriveTokenPoolConfigPda(PROGRAM, mint),
      Buffer.concat([withMint(boundState(1), mint), ...(o.sections ?? [])]),
    )
    for (const c of chains) {
      const l = o.lanes ? o.lanes(c) : { flagged: false }
      if (l) put(accounts, v2Of(c, mint), flaggedLane({ ...l, mint }))
    }
  }
  return accounts
}

/** The decoded `sync_member_ccvs` params of an instruction. */
export const paramsOf = (ix: { data: Buffer }) =>
  field(poolGroupsCoder.instruction.decode(ix.data)!.data, 'params')
