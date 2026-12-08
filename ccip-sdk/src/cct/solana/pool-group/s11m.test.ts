/**
 * Review 35 phase 3 A M-1 (its PoC, kept as the regression test): the write guard takes a
 * CCV_FROM_MINT lane's "before" CCVs from what it enforces (the mint copy), not its own
 * `ChainConfigV2.ccv_config`, which is stale by design on a flagged lane (2i b3a). "After" is the
 * simulated post-state, what the program writes: a record → inline move writes the old record's
 * set in force (`release_ccvs`, `assign.rs:940-949` at `fe831ec`, already at `224494d`), so nothing
 * changes and nothing is asked. A post-state that kept the stale copy (the review's premise, which
 * the program does not do) shows a change, and the guard asks for `confirmCCVChanges`.
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { Keypair, PublicKey, TransactionInstruction } from '@solana/web3.js'
import bs58 from 'bs58'

import '../../../all-chains.ts'
import { CCTParamsInvalidError } from '../../errors.ts'
import { boundState } from './__tests__/b1-fixtures.ts'
import {
  type PoolGroupChainConfigV2,
  LANE_LINKED_MARKER,
  decodePoolGroupChainConfigV2,
  poolGroupsCoder,
} from './accounts.ts'
import {
  type Accounts,
  CCV,
  GCP,
  GROUP,
  MINT,
  PROGRAM,
  SEPOLIA,
  STATE,
  V2_ADDR as V2,
  bn,
  chainConfigData,
  chainConfigV2Data,
  chainWith,
  groupChainData,
  lane,
} from './fixtures.test.helpers.ts'
import { isUnread, laneCcvSync, laneFailsClosed, readPoolGroupLaneState } from './lane.ts'
import { MINT_CCV_SECTION_MARKER, STATE_SECTION_HEADER_LEN } from './mint-ccv.ts'
import { decodeOwned } from './operations/common.ts'
import { inheritedFinalityFindings } from './operations/membership.ts'
import { judgePoolGroupWrite } from './write-guard.ts'

/** A one-set CCV section (default `[CCV]`, the group's records as source). */
function ccvSection(): Buffer {
  const body = Buffer.from(
    poolGroupsCoder.types.encode('MintCcvSection', {
      version: 1,
      source: PublicKey.default,
      sets: [{ current: { outbound: [CCV], inbound: [], epoch: bn(1n) }, pending: null }],
      defaultSet: 0,
      chains: [],
    }),
  )
  const header = Buffer.alloc(STATE_SECTION_HEADER_LEN)
  MINT_CCV_SECTION_MARKER.copy(header, 0)
  GROUP.toBuffer().copy(header, 8)
  header.writeUInt32LE(0, 40)
  header.writeUInt16LE(body.length, 44)
  return Buffer.concat([header, body])
}

/** A hand-linked lane, SECURITY from the group record (or inline), flagged or not; ccv_config empty. */
function laneV2(o: { security: 0 | 1; flagged: boolean; outbound?: PublicKey[] }) {
  const v2 = chainConfigV2Data({
    group: GROUP,
    sources: [1, 1, 1, o.security],
    counted: true,
    rev1: { remotePool: 1, destOverhead: 1 },
    ...(o.outbound && { outboundCcvs: o.outbound }),
  })
  const at = chainConfigV2Data().length + 202
  if (o.flagged) v2.writeUInt8(v2.readUInt8(at) | (1 << 1), at)
  return v2
}

function before(): Accounts {
  const accounts = lane({
    cc: chainConfigData(LANE_LINKED_MARKER),
    v2: laneV2({ security: 1, flagged: true }),
    extra: [[GCP, groupChainData({ ccvs: [CCV], longFee: true })]],
  })
  accounts.set(STATE.toBase58(), {
    data: Buffer.concat([boundState(1), ccvSection()]),
    owner: PROGRAM,
  })
  return accounts
}

function chainFor(pre: Accounts, after: Map<PublicKey, Buffer>) {
  const post = new Map([...after].map(([k, d]) => [k.toBase58(), d]))
  return chainWith(pre, {
    simulate: async (_tx: unknown, config?: unknown) => {
      const addresses = (config as { accounts: { addresses: string[] } }).accounts.addresses
      return {
        context: { slot: 101 },
        value: {
          err: null,
          logs: [],
          accounts: addresses.map((a) => {
            const data = post.get(a) ?? pre.get(a)?.data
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
    },
    getProgramAccounts: async (program: PublicKey, config: unknown) => {
      const { filters } = config as { filters: { memcmp: { offset: number; bytes: string } }[] }
      return [...pre.entries()]
        .filter(([, a]) => a.owner.equals(program))
        .filter(([, a]) =>
          filters.every(({ memcmp: { offset, bytes } }) =>
            a.data
              .subarray(offset, offset + bs58.decode(bytes).length)
              .equals(Buffer.from(bs58.decode(bytes))),
          ),
        )
        .map(([k, a]) => ({ pubkey: new PublicKey(k), account: { ...a, lamports: 1 } }))
    },
  })
}

describe('review 35 p3 A M-1: a flagged lane moved inline', () => {
  it('the lane enforces [CCV] from the mint copy before the move (sanity)', async () => {
    const pre = before()
    const s = await readPoolGroupLaneState(chainWith(pre).connection, PROGRAM, MINT, SEPOLIA)
    assert.ok(s && !isUnread(s))
    const sync = laneCcvSync(s)
    assert.ok(sync && !isUnread(sync))
    assert.equal(sync.source, 'mint-copy')
    assert.equal(sync.synced, true)
    // the lane's own copy, which the program keeps as the inline set, is empty
    assert.deepEqual(s.v2?.lane.ccvs.outbound ?? [], [])
  })

  const moveInline = (after: Map<PublicKey, Buffer>) => {
    const pre = before()
    const write = new TransactionInstruction({
      programId: PROGRAM,
      keys: [
        { pubkey: GROUP, isSigner: false, isWritable: false },
        { pubkey: V2, isSigner: false, isWritable: true },
      ],
      data: Buffer.alloc(8),
    })
    return judgePoolGroupWrite({
      operation: 'assignPoolGroupLanePolicies',
      chain: chainFor(pre, after),
      program: PROGRAM,
      group: GROUP,
      payer: Keypair.generate().publicKey,
      instructions: [write],
      checkLane: async () => ({ findings: [] }),
    })
  }

  it('a post-state that kept the stale (empty) ccv_config: the guard asks', async () => {
    await assert.rejects(
      moveInline(new Map([[V2, laneV2({ security: 0, flagged: false })]])),
      (e: unknown) =>
        e instanceof CCTParamsInvalidError && /confirmCCVChanges/.test(String(e.message)),
      'the enforced CCVs go from [CCV] (mint copy) to [] (inline), and the guard did not ask for confirmCCVChanges',
    )
  })

  it("release_ccvs writes the record's set in force: nothing changes, nothing is asked", async () => {
    await moveInline(new Map([[V2, laneV2({ security: 0, flagged: false, outbound: [CCV] })]]))
  })
})

describe('2i-c UD-3: the pre-open check', () => {
  /** A linked lane, every type from the group record (no CCVs), with or without an enabled fee. */
  const v2 = (pausedOutbound: boolean) =>
    chainConfigV2Data({
      group: GROUP,
      sources: [1, 1, 1, 1],
      counted: true,
      rev1: { remotePool: 1, destOverhead: 1 },
      pausedOutbound,
    })
  const accounts = (feeEnabled: boolean) =>
    lane({
      cc: chainConfigData(LANE_LINKED_MARKER),
      v2: v2(true),
      extra: [[GCP, groupChainData({ ccvs: [], ...(feeEnabled && { longFee: true }) })]],
    })
  const unpause = (pre: Accounts) =>
    judgePoolGroupWrite({
      operation: 'unpausePoolGroupLanes',
      chain: chainFor(pre, new Map([[V2, v2(false)]])),
      program: PROGRAM,
      group: GROUP,
      payer: Keypair.generate().publicKey,
      instructions: [
        new TransactionInstruction({
          programId: PROGRAM,
          keys: [{ pubkey: V2, isSigner: false, isWritable: true }],
          data: Buffer.alloc(8),
        }),
      ],
      checkLane: async () => ({ findings: [] }),
    })

  it('the lane misses its fee before and after: the write that opens it is refused', async () => {
    const pre = accounts(false)
    const s = await readPoolGroupLaneState(chainWith(pre).connection, PROGRAM, MINT, SEPOLIA)
    assert.ok(s && !isUnread(s))
    const fails = laneFailsClosed(s)
    assert.ok(!isUnread(fails))
    assert.deepEqual(
      fails.map((f) => f.code),
      ['LaneFeeNotFound'],
    )
    await assert.rejects(
      unpause(pre),
      (e: unknown) =>
        e instanceof CCTParamsInvalidError && /opens the lane \(outbound\)/.test(String(e.message)),
    )
  })

  it('a complete lane opens', async () => {
    const j = await unpause(accounts(true))
    assert.ok(!j.findings.some((f) => /opens the lane/.test(f.reason)))
  })
})

describe('2i-c UD-2: a joining token inherits its CONNECTION source finality', () => {
  it('warns per chain where the group record allows another finality than the lane did', () => {
    const lane = (blockDepth: number): PoolGroupChainConfigV2 => ({
      ...decodePoolGroupChainConfigV2(chainConfigV2Data({ group: GROUP }), 'lane'),
      allowedFinality: { flags: 0, blockDepth },
    })
    const records = new Map([
      [
        SEPOLIA,
        {
          record: decodeOwned(
            'groupChainPolicy',
            { data: groupChainData({}), owner: PROGRAM, lamports: 1, executable: false },
            GCP,
            PROGRAM,
          ),
        },
      ],
    ])
    const entry = {
      mint: MINT,
      chains: new Map([[SEPOLIA, { token: Buffer.alloc(32), decimals: 9 }]]),
    }
    const recordDepth =
      records.get(SEPOLIA)!.record.policy.connection.allowedFinalityConfig.blockDepth
    assert.deepEqual(inheritedFinalityFindings(entry, [lane(recordDepth)], records), [])
    const found = inheritedFinalityFindings(entry, [lane(recordDepth + 5)], records)
    assert.deepEqual(
      found.map((f) => [f.check, f.severity, f.remoteChainSelector]),
      [['FINALITY_INHERITED', 'warning', SEPOLIA]],
    )
    // a chain the member does not list, or without a record: nothing
    assert.deepEqual(
      inheritedFinalityFindings({ ...entry, chains: new Map() }, [lane(recordDepth + 5)], records),
      [],
    )
  })
})
