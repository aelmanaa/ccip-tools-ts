/**
 * SDK S11 phase 3 fix round (reviews 35-phase3-A and -B): the views and quotes of a fenced group
 * pass its `GroupSync` (B C-1), refusals name the program error, the CCV view's session and copy
 * states, the crank rule, and the behaviour of the b3a crank (slicing, eviction, owed pages, admits)
 * and of the follow-ups (B M-1, M-2), on coder-built fixtures.
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import type { PublicKey, VersionedTransaction } from '@solana/web3.js'

import '../../../all-chains.ts'
import { IDL as BASE_2I } from '../../../solana/idl/pool-groups-224494d/BASE_TOKEN_POOL.ts'
import { CCTLaneFailsClosedError } from '../../errors.ts'
import { chainOf } from './__tests__/b1-fixtures.ts'
import { SYNC, syncData } from './__tests__/b2-fixtures.ts'
import { LANE_LINKED_MARKER } from './accounts.ts'
import { typeBit } from './decode.ts'
import { ccvCrankRecordRefused } from './fence.ts'
import {
  CCV,
  GCP,
  GROUP,
  MINT,
  NOW,
  PROGRAM,
  SEPOLIA,
  chainConfigData,
  chainConfigV2Data,
  chainWith,
  encodeType,
  groupChainData,
  lane,
} from './fixtures.test.helpers.ts'
import { isUnread, laneFailsClosed, laneViewAccounts, readPoolGroupLaneState } from './lane.ts'
import { quoteSolanaMultiTokenPoolTransfer } from './multi-token-pool-lane.ts'
import { GetPoolGroupRequiredCCVs } from './operations/get-pool-group-required-ccvs.ts'
import { observeLane } from './operations/lane.ts'

const FEE = typeBit('fee')
const SECURITY = typeBit('security')

/** A lane of `MINT` linked to `GROUP` (every type from the group record), its record and GroupSync. */
function fencedLane(
  o: {
    sync?: Parameters<typeof syncData>[0] | null
    record?: Parameters<typeof groupChainData>[0]
  } = {},
) {
  return lane({
    cc: chainConfigData(LANE_LINKED_MARKER),
    v2: chainConfigV2Data({
      group: GROUP,
      sources: [1, 1, 1, 1],
      rev1: { remotePool: 1, destOverhead: 1 },
    }),
    extra: [
      [GCP, groupChainData({ fenced: true, longFee: true, ccvs: [CCV], ...o.record })],
      ...(o.sync === null ? [] : ([[SYNC, syncData(o.sync ?? {})]] as [PublicKey, Buffer][])),
    ],
  })
}

/** The account keys of a simulated transaction's last instruction. */
function lastIxKeys(tx: VersionedTransaction): string[] {
  const keys = tx.message.getAccountKeys()
  const ix = tx.message.compiledInstructions.at(-1)!
  return ix.accountKeyIndexes.map((i) => keys.get(i)!.toBase58())
}

/** A simulation refused with the program error `name`. */
const refusedWith = (name: string) => {
  const code = BASE_2I.errors.find((e) => e.name === name)!.code
  return {
    context: { slot: 0 },
    value: {
      err: { InstructionError: [0, { Custom: code }] },
      logs: [],
      unitsConsumed: 0,
      returnData: null,
    },
  }
}

describe('S11j: views and quotes on a fenced group pass the GroupSync (B C-1)', () => {
  it('laneViewAccounts: the records, then the GroupSync once the group has one; none without', async () => {
    const read = async (accounts: ReturnType<typeof fencedLane>) => {
      const s = await readPoolGroupLaneState(
        chainOf(accounts, '2i-b2').connection,
        PROGRAM,
        MINT,
        SEPOLIA,
      )
      assert.ok(s && !isUnread(s))
      return laneViewAccounts(s).map((m) => [m.pubkey.toBase58(), m.isWritable])
    }
    assert.deepEqual(await read(fencedLane()), [
      [GCP.toBase58(), false],
      [SYNC.toBase58(), false],
    ])
    const unfenced = lane({
      cc: chainConfigData(LANE_LINKED_MARKER),
      v2: chainConfigV2Data({ group: GROUP, sources: [1, 1, 1, 1] }),
      extra: [[GCP, groupChainData({})]],
    })
    assert.deepEqual(await read(unfenced), [[GCP.toBase58(), false]])
  })

  it('observe_lane_group is simulated with the GroupSync; a refusal names the program error', async () => {
    const accounts = fencedLane()
    let keys: string[] = []
    const chain = chainWith(accounts, {
      features: '2i-b2',
      simulate: async (tx) => {
        keys = lastIxKeys(tx)
        return refusedWith('GroupSyncPending')
      },
    })
    const s = await readPoolGroupLaneState(chain.connection, PROGRAM, MINT, SEPOLIA)
    assert.ok(s && !isUnread(s))
    await assert.rejects(
      observeLane('getPoolGroupLane', chain, s),
      // gate 40 round 2 (F-1): named in the message too, not "not supported at contract version"
      (e) =>
        e instanceof CCTLaneFailsClosedError &&
        e.context.programError === 'GroupSyncPending' &&
        /GroupSyncPending/.test(e.message),
    )
    assert.ok(keys.includes(SYNC.toBase58()))
  })

  it('get_pool_fee (the quote) is simulated with the GroupSync, and GroupSyncPending is named', async () => {
    let keys: string[] = []
    const chain = chainWith(fencedLane(), {
      features: '2i-b2',
      simulate: async (tx) => {
        keys = lastIxKeys(tx)
        return refusedWith('GroupSyncPending')
      },
    })
    await assert.rejects(
      quoteSolanaMultiTokenPoolTransfer(
        'getMultiTokenPoolTransferQuote',
        chain,
        { tokenAddress: MINT.toBase58(), remoteChainSelector: SEPOLIA, amount: 1_000n },
        { program: PROGRAM, mint: MINT, selector: SEPOLIA },
      ),
      // gate 40 round 2 (F-1): named in the message too, not "not supported at contract version"
      (e) =>
        e instanceof CCTLaneFailsClosedError &&
        e.context.programError === 'GroupSyncPending' &&
        /GroupSyncPending/.test(e.message),
    )
    assert.ok(keys.includes(SYNC.toBase58()))
  })
})

describe('S11j: the session as transfers see it', () => {
  it('a UID-factory session names the quote-versus-send gap (B m-7)', async () => {
    const s = await readPoolGroupLaneState(
      chainOf(
        fencedLane({
          sync: {
            group: { active: true, epoch: 5, dirtyTypes: 1 << 15, effectiveAt: 0n },
          },
          record: { syncedEpoch: 4 },
        }),
        '2i-b2',
      ).connection,
      PROGRAM,
      MINT,
      SEPOLIA,
    )
    assert.ok(s && !isUnread(s))
    const fails = laneFailsClosed(s)
    assert.ok(!isUnread(fails))
    const pending = fails.find((f) => f.code === 'GroupSyncPending')
    assert.match(pending?.reason ?? '', /a quote can pass while the send fails/)
  })

  it('the CCV crank rule at fe831ec is security_write_pending (one function to swap)', () => {
    const slot = {
      slot: 'group' as const,
      policy: null,
      active: true,
      kind: 'securitySchedule' as const,
      epoch: 6,
      dirtyTypes: SECURITY,
      effectiveAt: 0n,
      done: 0,
      resetAt: 0n,
      resetEpoch: 0,
    }
    assert.equal(ccvCrankRecordRefused(slot, 5, SECURITY), true)
    assert.equal(ccvCrankRecordRefused(slot, 6, SECURITY), false)
    assert.equal(ccvCrankRecordRefused(slot, 5, FEE), false)
    // a reset session: refused until the reset reaches the record, whatever it follows; once
    // reached (synced_epoch >= reset_epoch) taken, though not stamped in the open epoch
    const reset = { ...slot, dirtyTypes: 1 << 14, epoch: 7, resetEpoch: 5 }
    assert.equal(ccvCrankRecordRefused(reset, 4, FEE), true)
    assert.equal(ccvCrankRecordRefused(reset, 5, FEE), false)
  })
})

describe('S11j: getPoolGroupRequiredCCVs against an open session (A m-6)', () => {
  const answer = () => {
    const data = encodeType('GetRequiredCCVsOut', (v) => Object.assign(v, { requiredCcvs: [CCV] }))
    return {
      context: { slot: 0 },
      value: {
        err: null,
        logs: [`Program return: ${PROGRAM.toBase58()} ${data.toString('base64')}`],
        unitsConsumed: 0,
        returnData: null,
      },
    }
  }
  const query = (effectiveAt: bigint) =>
    new GetPoolGroupRequiredCCVs().query(
      chainWith(
        fencedLane({
          sync: { group: { active: true, epoch: 5, dirtyTypes: SECURITY, effectiveAt } },
          record: { syncedEpoch: 4, inherits: SECURITY, ccvs: [] },
        }),
        { features: '2i-b2', simulate: async () => answer() },
      ),
      {
        poolProgramAddress: PROGRAM.toBase58(),
        tokenAddress: MINT.toBase58(),
        remoteChainSelector: SEPOLIA,
        amount: 1n,
        direction: 'outbound',
      },
    )

  it('before effective_at: synced, failing closed from it; after: not synced', async () => {
    const before = await query(NOW + 100n)
    assert.equal(before.source, 'pool-group-copy')
    assert.equal(before.synced, true)
    assert.equal(before.failsClosedAt, NOW + 100n)
    const after = await query(NOW - 1n)
    assert.equal(after.synced, false)
    assert.equal(after.failsClosedAt, NOW - 1n)
  })
})

describe('gate 40 round 2 (F-1): an Anchor view refusal names the program error', () => {
  it('ProgramError / AnchorError from .view() (no raw instruction error) throw CCTLaneFailsClosedError naming it', async () => {
    const { ProgramError, AnchorError } = await import('@coral-xyz/anchor')
    const { simulationRefused } = await import('./operations/common.ts')
    const code = BASE_2I.errors.find((e) => e.name === 'GroupSyncPending')!.code
    const logs = [
      `Program log: AnchorError occurred. Error Code: GroupSyncPending. Error Number: ${code}. Error Message: x.`,
    ]
    for (const err of [
      new ProgramError(code, 'x', logs),
      new AnchorError({ code: 'GroupSyncPending', number: code }, 'x', [], logs),
    ])
      assert.throws(
        () => simulationRefused('getMultiTokenPoolTransferQuote', err, 'get_pool_fee'),
        (e) =>
          e instanceof CCTLaneFailsClosedError &&
          e.context.programError === 'GroupSyncPending' &&
          /GroupSyncPending/.test(e.message),
      )
  })

  it('review G2-7: a code raised by a program the view calls (an engine) is not named from the pool IDL', async () => {
    const { Keypair: K } = await import('@solana/web3.js')
    const { ProgramError } = await import('@coral-xyz/anchor')
    const { simulationRefused } = await import('./operations/common.ts')
    const pool = K.generate().publicKey
    const engine = K.generate().publicKey
    // 6000 is a pool error too (the first custom code of every Anchor program)
    const poolName = BASE_2I.errors.find((e) => e.code === 6000)!.name
    // what Anchor's `.view()` throws: the code and the simulation's logs
    const failed = (raiser: string) =>
      new ProgramError(6000, 'x', [
        `Program ${pool.toBase58()} invoke [1]`,
        `Program ${engine.toBase58()} invoke [2]`,
        'Program log: AnchorError occurred. Error Code: AmountCapExceeded. Error Number: 6000. Error Message: over the cap.',
        `Program ${raiser} failed: custom program error: 0x1770`,
        `Program ${pool.toBase58()} failed: custom program error: 0x1770`,
      ])
    // the engine raised it: named from its own Anchor log line, not as the pool's error
    assert.throws(
      () =>
        simulationRefused(
          'getMultiTokenPoolTransferQuote',
          failed(engine.toBase58()),
          'get_pool_fee',
          pool,
        ),
      (e) =>
        e instanceof CCTLaneFailsClosedError &&
        e.context.failingProgram === engine.toBase58() &&
        e.context.programError === undefined &&
        /AmountCapExceeded/.test(e.message) &&
        !e.message.includes(poolName),
    )
    // the pool raised it: named from the pool IDL, as before
    assert.throws(
      () =>
        simulationRefused(
          'getMultiTokenPoolTransferQuote',
          failed(pool.toBase58()),
          'get_pool_fee',
          pool,
        ),
      (e) => e instanceof CCTLaneFailsClosedError && e.context.programError === poolName,
    )
  })
})
