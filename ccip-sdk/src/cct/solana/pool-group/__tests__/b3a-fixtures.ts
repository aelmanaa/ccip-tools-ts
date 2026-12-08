/**
 * Coder-built fixtures of the mint-level CCV copy (2i b3a, S11 phase 3): sections, a bound `State`
 * with sections, a lane flagged `CCV_FROM_MINT` (or not).
 */

import { PublicKey } from '@solana/web3.js'

import { poolGroupsCoder } from '../accounts.ts'
import { CCV, GROUP, MINT, bn, chainConfigV2Data } from '../fixtures.test.helpers.ts'
import { MINT_CCV_SECTION_MARKER, STATE_SECTION_HEADER_LEN } from '../mint-ccv.ts'
import { boundState } from './b1-fixtures.ts'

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
): StoredSet => ({
  ...set,
  pending: { outbound, inbound: [], epoch: bn(2n), activatesAt: bn(activatesAt) },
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
