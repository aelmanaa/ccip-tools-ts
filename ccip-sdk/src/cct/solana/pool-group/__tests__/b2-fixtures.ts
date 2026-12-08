/**
 * Coder-built fixtures of a fenced pool group (2i b2, S11 phase 3): the `GroupSync`, a fenced group
 * with its Sepolia record, policy 3's fenced record.
 */

import { PublicKey } from '@solana/web3.js'

import { poolGroupPdas } from '../accounts.ts'
import { encodePoolGroupSync } from '../fence.ts'
import {
  type groupChainData,
  GROUP,
  PROGRAM,
  SEPOLIA,
  account,
  bn,
  encodeType,
} from '../fixtures.test.helpers.ts'
import { HOLDER, POLICY3, groupAccounts, put } from './b1-fixtures.ts'

/** `GROUP`'s `GroupSync` PDA. */
export const SYNC = poolGroupPdas.groupSync(PROGRAM, GROUP)

export type SlotInit = Partial<{
  active: boolean
  kind: number
  epoch: number
  dirtyTypes: number
  effectiveAt: bigint
  done: number
}>
const idlSlot = (s: SlotInit = {}) => ({
  active: s.active ?? false,
  kind: s.kind ?? 1,
  epoch: s.epoch ?? 0,
  dirtyTypes: s.dirtyTypes ?? 0,
  effectiveAt: bn(s.effectiveAt ?? 0n),
  done: s.done ?? 0,
})

/** A `GroupSync` of `GROUP` (b2 332 B), the group slot and up to four policy slots. */
export function syncData(
  o: {
    paused?: boolean
    maxBpsFee?: number
    epochCounter?: number
    grace?: number
    group?: SlotInit
    policies?: { policy: PublicKey; slot: SlotInit; resetEpoch?: number; resetAt?: bigint }[]
  } = {},
) {
  const policies = [0, 1, 2, 3].map((i) => o.policies?.[i])
  return encodePoolGroupSync({
    version: 1,
    bump: 255,
    group: GROUP,
    paused: !!o.paused,
    parityCutover: false,
    maxBpsFee: o.maxBpsFee ?? 1000,
    epochCounter: o.epochCounter ?? 0,
    groupSlot: idlSlot(o.group),
    policySlots: policies.map((p) => ({
      slot: idlSlot(p?.slot),
      policy: p?.policy ?? PublicKey.default,
    })),
    graceSecs: o.grace ?? 120,
    resetAt: policies.map((p) => bn(p?.resetAt ?? 0n)),
    resetEpoch: policies.map((p) => p?.resetEpoch ?? 0),
    reserved: Array.from({ length: 12 }, () => 0),
  })
}

/** A fenced (or not) version-3 group with its Sepolia record and, when `sync`, its `GroupSync`. */
export function fencedGroup(
  o: {
    fenced?: boolean
    sync?: Parameters<typeof syncData>[0] | null
    chains?: bigint[]
    record?: Parameters<typeof groupChainData>[0]
    patch?: (v: Record<string, unknown>) => void
    inline?: [string, PublicKey[]][]
  } = {},
) {
  const fenced = o.fenced ?? true
  const accounts = groupAccounts({
    inline: o.inline ?? [['CONFIG_ROLE', [HOLDER]]],
    record: { fenced, ...o.record },
    patch: (v) => {
      Object.assign(v.ext as object, { extRevision: 1, fenceFlags: fenced ? 1 : 0 })
      if (o.chains) v.chainSelectors = o.chains.map(bn)
      o.patch?.(v)
    },
  })
  if (o.sync !== null) put(accounts, SYNC, syncData(o.sync ?? {}))
  return accounts
}

/** Policy 3's Sepolia record (every type), fenced, stamped with `syncedEpoch`. */
export function namedRecord(o: { inherits: number; syncedEpoch: number }) {
  return account(
    'PolicyChainRecord',
    encodeType('PolicyChainRecord', (v) => {
      Object.assign(v, {
        version: 2,
        policy: POLICY3,
        remoteChainSelector: bn(SEPOLIA),
        group: GROUP,
        classes: 0b11_1111,
        inheritsDefault: o.inherits,
        fenced: true,
        syncedEpoch: o.syncedEpoch,
      })
    }),
  )
}
