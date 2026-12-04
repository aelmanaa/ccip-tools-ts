/**
 * Test helpers (S9c, S9d): lane states of `MINT` toward Sepolia with their group records and the
 * mint's `State`, and `State` data with a 64-byte group slot.
 */
import type { AccountInfo, PublicKey } from '@solana/web3.js'

import { CCTParamsInvalidError } from '../../errors.ts'
import { LANE_DRIVEN_MARKER, LANE_LINKED_MARKER, STATE_GROUP_PAUSE_MARKER } from './accounts.ts'
import {
  type GroupChainOpts,
  type Tail,
  GCP,
  GROUP,
  MINT,
  NOW,
  PROGRAM,
  SEPOLIA,
  chainConfigData,
  chainConfigV2Data,
  groupChainData,
  stateData,
} from './fixtures.test.helpers.ts'
import {
  type PoolGroupLaneState,
  attachPoolGroupLaneRecords,
  attachPoolGroupLaneToken,
  decodePoolGroupLaneBase,
  isUnread,
  poolGroupLaneRecordKeys,
  poolGroupLaneTokenKeys,
} from './lane.ts'

export const info = (data: Buffer, owner = PROGRAM): AccountInfo<Buffer> => ({
  data,
  owner,
  lamports: 1,
  executable: false,
})

/** A `State` with a 64-byte slot of `group` (`StateGroupTail` offsets, `btp/groups.rs`). */
export function slotState(
  group: PublicKey,
  slot: { member?: boolean; left?: boolean; memberIndex?: number; out?: boolean; in?: boolean },
): Buffer {
  const tail = Buffer.alloc(64)
  STATE_GROUP_PAUSE_MARKER.copy(tail, 0)
  group.toBuffer().copy(tail, 8)
  tail[40] = slot.out ? 1 : 0
  tail[41] = slot.in ? 1 : 0
  tail[42] = slot.member ? 1 : 0
  tail[43] = slot.left ? 1 : 0
  tail.writeUInt32LE(slot.memberIndex ?? 0, 44)
  return Buffer.concat([stateData(), tail])
}

/** A lane of `MINT` toward Sepolia with its group records and the mint's `State`. */
export function laneState(
  tail: Tail | null,
  opts: { gcp?: GroupChainOpts; state?: Buffer; driven?: boolean } = {},
): PoolGroupLaneState {
  const cc = tail
    ? chainConfigData(opts.driven ? LANE_DRIVEN_MARKER : LANE_LINKED_MARKER)
    : chainConfigData()
  const v2 = tail ? chainConfigV2Data({ group: GROUP, ...tail }) : null
  const base = decodePoolGroupLaneBase(PROGRAM, MINT, SEPOLIA, info(cc), v2 && info(v2))
  if (!base || isUnread(base))
    throw new CCTParamsInvalidError('test', 'fixture', 'the fixture lane does not decode')
  const token = poolGroupLaneTokenKeys(base)
  const accounts = new Map<string, AccountInfo<Buffer> | null>([
    [GCP.toBase58(), info(groupChainData(opts.gcp))],
    [token.state.toBase58(), info(opts.state ?? stateData())],
    [token.override.toBase58(), null],
  ])
  const keys = poolGroupLaneRecordKeys(base)
  if (isUnread(keys)) throw new CCTParamsInvalidError('test', 'fixture', keys.reason)
  const state = keys ? attachPoolGroupLaneRecords(base, keys, accounts, NOW) : base
  if (isUnread(state)) throw new CCTParamsInvalidError('test', 'fixture', state.reason)
  const attached = attachPoolGroupLaneToken(state, accounts)
  if (isUnread(attached)) throw new CCTParamsInvalidError('test', 'fixture', attached.reason)
  return attached
}
