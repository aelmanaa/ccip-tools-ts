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
import {
  HOLDER,
  OWNER,
  POLICY3,
  POOL_OWNER,
  RECORD3,
  base,
  boundState,
  chainOf,
  groupAccounts,
  memberData,
  ownedState,
  policyData,
  put,
  recordData,
} from './__tests__/b1-fixtures.ts'
import {
  type PoolGroupChainConfigV2,
  LANE_DRIVEN_MARKER,
  LANE_LINKED_MARKER,
  decodePoolGroupChainConfigV2,
  poolGroupPdas,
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
  account,
  bn,
  chainConfigData,
  chainConfigV2Data,
  chainWith,
  encodeType,
  groupChainData,
  lane,
} from './fixtures.test.helpers.ts'
import { isUnread, laneCcvSync, laneFailsClosed, readPoolGroupLaneState } from './lane.ts'
import { MINT_CCV_SECTION_MARKER, STATE_SECTION_HEADER_LEN } from './mint-ccv.ts'
import { decodeOwned } from './operations/common.ts'
import { GetPoolGroupRequiredCCVs } from './operations/get-pool-group-required-ccvs.ts'
import { POOL_GROUP_MEMBER_POLICY_OPERATIONS } from './operations/member-policies.ts'
import {
  POOL_GROUP_MEMBERSHIP_OPERATIONS,
  inheritedFinalityFindings,
} from './operations/membership.ts'
import { finalityNarrower } from './roles.ts'
import { judgePoolGroupWrite } from './write-guard.ts'

const PENDING_CCV = Keypair.generate().publicKey
const LATER = 4_000_000_000n

/** A one-set CCV section (default `[CCV]`, the group's records as source), with a set to come. */
function ccvSection(o: { pending?: boolean } = {}): Buffer {
  const body = Buffer.from(
    poolGroupsCoder.types.encode('MintCcvSection', {
      version: 1,
      source: PublicKey.default,
      sets: [
        {
          current: { outbound: [CCV], inbound: [], epoch: bn(1n) },
          pending: o.pending
            ? { outbound: [CCV, PENDING_CCV], inbound: [], epoch: bn(2n), activatesAt: bn(LATER) }
            : null,
        },
      ],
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

function before(o: { pending?: boolean; v2?: Buffer } = {}): Accounts {
  const accounts = lane({
    cc: chainConfigData(LANE_LINKED_MARKER),
    v2: o.v2 ?? laneV2({ security: 1, flagged: true }),
    extra: [[GCP, groupChainData({ ccvs: [CCV], longFee: true })]],
  })
  accounts.set(STATE.toBase58(), {
    data: Buffer.concat([boundState(1), ccvSection(o)]),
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

  const moveInline = (after: Map<PublicKey, Buffer>, pre = before()) => {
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

  it('recheck R-m1: the move cancels the mint copy set still to come: asked, as on an unflagged lane', async () => {
    const released = new Map([[V2, laneV2({ security: 0, flagged: false, outbound: [CCV] })]])
    await assert.rejects(
      moveInline(released, before({ pending: true })),
      (e: unknown) =>
        e instanceof CCTParamsInvalidError && /confirmCCVChanges/.test(String(e.message)),
    )
    // the control: an unflagged lane whose own copy holds the same set to come
    const unflagged = chainConfigV2Data({
      group: GROUP,
      sources: [1, 1, 1, 1],
      counted: true,
      rev1: { remotePool: 1, destOverhead: 1 },
      outboundCcvs: [CCV],
      ccvPending: { outbound: [CCV, PENDING_CCV], inbound: [], epoch: 2n, activatesAt: LATER },
    })
    await assert.rejects(
      moveInline(released, before({ v2: unflagged })),
      (e: unknown) =>
        e instanceof CCTParamsInvalidError && /confirmCCVChanges/.test(String(e.message)),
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

describe('2i-c UD-3: the pre-open check through a lane mode (recheck nit)', () => {
  it('a record write that admits a driven lane missing its fee is refused; with a fee it opens', async () => {
    const run = async (fee: boolean) => {
      const v2 = chainConfigV2Data({
        group: GROUP,
        driven: true,
        sources: [1, 1, 1, 1],
        counted: true,
        rev1: { remotePool: 1, destOverhead: 1 },
      })
      const record = (mode: 'off' | 'allMembers') =>
        groupChainData({ laneMode: mode, ccvs: [], ...(fee && { longFee: true }) })
      const pre = lane({
        cc: chainConfigData(LANE_DRIVEN_MARKER),
        v2,
        extra: [[GCP, record('off')]],
      })
      return judgePoolGroupWrite({
        operation: 'setPoolGroupChainLanes',
        chain: chainFor(pre, new Map([[GCP, record('allMembers')]])),
        program: PROGRAM,
        group: GROUP,
        payer: Keypair.generate().publicKey,
        instructions: [
          new TransactionInstruction({
            programId: PROGRAM,
            keys: [{ pubkey: GCP, isSigner: false, isWritable: true }],
            data: Buffer.alloc(8),
          }),
        ],
        checkLane: async () => ({ findings: [] }),
      })
    }
    await assert.rejects(
      run(false),
      (e: unknown) =>
        e instanceof CCTParamsInvalidError && /opens the lane/.test(String(e.message)),
    )
    const ok = await run(true)
    assert.ok(!ok.findings.some((f) => /opens the lane/.test(f.reason)))
  })
})

describe('2i-c UD-2: a joining token inherits its CONNECTION source finality', () => {
  it('warns per chain only where the group record is narrower than the lane (FINALITY_INHERITED)', () => {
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
    // recheck R-n3: a record that allows more than the lane did warns nothing
    const wider = (depth: number): PoolGroupChainConfigV2 => ({
      ...lane(0),
      allowedFinality: { flags: 0, blockDepth: depth },
    })
    if (recordDepth > 0) assert.deepEqual(inheritedFinalityFindings(entry, [wider(0)], records), [])
    const f = (flags: number, blockDepth: number) => ({ flags, blockDepth })
    assert.equal(finalityNarrower(f(0, 0), f(0, 5)), false, 'finality only → any: wider')
    assert.equal(finalityNarrower(f(0, 5), f(0, 10)), true, 'deeper minimum: narrower')
    assert.equal(finalityNarrower(f(0, 10), f(0, 5)), false, 'shallower minimum: wider')
    assert.equal(finalityNarrower(f(0, 5), f(0, 0)), true, 'depths dropped')
    assert.equal(finalityNarrower(f(1, 0), f(0, 5)), true, 'the safe flag dropped')
    assert.equal(finalityNarrower(f(1, 5), f(1, 5)), false)
    // a chain the member does not list, or without a record: nothing
    assert.deepEqual(
      inheritedFinalityFindings({ ...entry, chains: new Map() }, [lane(recordDepth + 5)], records),
      [],
    )
  })
})

describe('2i-c UD-2: FINALITY_INHERITED from the operations (recheck F-m2)', () => {
  /** Program accounts filtered by memcmp, as an RPC's getProgramAccounts answers. */
  const listing = (accounts: Accounts) => async (program: PublicKey, config: unknown) => {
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
      .map(([k, a]) => ({
        pubkey: new PublicKey(k),
        account: { ...a, lamports: 1, executable: false },
      }))
  }
  const chainFrom = (accounts: Accounts) =>
    chainWith(accounts, {
      features: '2i-b3a',
      getProgramAccounts: listing(accounts),
      simulate: async () => ({
        context: { slot: 0 },
        value: { err: null, logs: [], unitsConsumed: 20_000, returnData: null },
      }),
    })

  it('assignPoolGroupMemberPolicies: a CONNECTION move onto a narrower record warns per lane', async () => {
    const run = async (named: { flags: number; blockDepth: number }) => {
      // the lane follows its member; the group record allows depth 5, policy 3's record not
      const accounts = lane({
        cc: chainConfigData(LANE_LINKED_MARKER),
        v2: chainConfigV2Data({
          group: GROUP,
          sources: [1, 1, 1, 1],
          rev1: { remotePool: 1, destOverhead: 1 },
        }),
      })
      for (const [k, v] of groupAccounts({
        inline: [['CONFIG_ROLE', [HOLDER]]],
        record: { allowedFinality: { flags: 0, blockDepth: 5 } },
      }))
        accounts.set(k, v)
      put(
        accounts,
        poolGroupPdas.groupMember(PROGRAM, MINT),
        memberData({ refs: [0, 0, 0, 0, 0, 0] }),
      )
      put(accounts, POLICY3, policyData(['connection', 'remotePool']))
      put(accounts, RECORD3, recordData({ mode: 'allMembers', allowedFinality: named }))
      const r = await POOL_GROUP_MEMBER_POLICY_OPERATIONS.assignPoolGroupMemberPolicies.generate(
        chainOf(accounts, '2i-b3a'),
        {
          ...base(HOLDER),
          policyType: 'connection',
          policyId: 3,
          tokenAddresses: [MINT.toBase58()],
          resync: false,
        },
      )
      return r.findings.filter((f) => f.check === 'FINALITY_INHERITED')
    }
    const narrower = await run({ flags: 0, blockDepth: 0 })
    assert.deepEqual(
      narrower.map((f) => [f.tokenAddress, f.remoteChainSelector, f.severity]),
      [[MINT.toBase58(), SEPOLIA, 'warning']],
    )
    assert.match(narrower[0]!.reason, /policy 3's record/)
    // the same or a wider finality: nothing
    assert.deepEqual(await run({ flags: 0, blockDepth: 2 }), [])
  })

  it('joinPoolGroup: a joining token whose lane allowed depth 5 onto a finality-only record warns', async () => {
    const run = async (recordFinality: { flags: number; blockDepth: number }) => {
      // MINT's standalone 2.0 lane toward Sepolia allows depth 5
      const v2 = account(
        'ChainConfigV2',
        encodeType('ChainConfigV2', (v) =>
          Object.assign(v, {
            version: 1,
            mint: MINT,
            remoteChainSelector: bn(SEPOLIA),
            allowedFinalityConfig: { flags: 0, blockDepth: 5 },
          }),
        ),
      )
      const accounts = lane({ cc: chainConfigData(), v2 })
      for (const [k, v] of groupAccounts({
        record: { allowedFinality: recordFinality },
        patch: (g) => {
          Object.assign(g, { openMembership: true })
          Object.assign(g.parity as object, { rateLimitDecimals: 9, rateLimitDecimalsSet: true })
          Object.assign(g.admin as object, { feeRecipient: OWNER })
        },
      }))
        accounts.set(k, v)
      put(accounts, STATE, ownedState())
      const r = await POOL_GROUP_MEMBERSHIP_OPERATIONS.joinPoolGroup.generate(chainFrom(accounts), {
        ...base(POOL_OWNER),
        expectedOwner: OWNER.toBase58(),
        poolGroupMembers: [
          {
            tokenAddress: MINT.toBase58(),
            remoteTokens: [
              { remoteChainSelectors: [SEPOLIA], token: '0x' + '11'.repeat(20), decimals: 18 },
            ],
          },
        ],
        acknowledgeStoppedLanes: [{ tokenAddress: MINT.toBase58(), remoteChainSelector: SEPOLIA }],
      })
      return r.findings.filter((f) => f.check === 'FINALITY_INHERITED')
    }
    const narrower = await run({ flags: 0, blockDepth: 0 })
    assert.equal(narrower.length, 1)
    assert.equal(narrower[0]!.remoteChainSelector, SEPOLIA)
    assert.deepEqual(await run({ flags: 0, blockDepth: 5 }), [])
  })
})

describe('decision 40-5: getPoolGroupRequiredCCVs on a stale mint copy', () => {
  const query = (accounts: Accounts) => {
    const data = encodeType('GetRequiredCCVsOut', (v) => Object.assign(v, { requiredCcvs: [CCV] }))
    return new GetPoolGroupRequiredCCVs().query(
      chainWith(accounts, {
        simulate: async () => ({
          context: { slot: 0 },
          value: {
            err: null,
            logs: [`Program return: ${PROGRAM.toBase58()} ${data.toString('base64')}`],
            unitsConsumed: 0,
            returnData: null,
          },
        }),
      }),
      {
        poolProgramAddress: PROGRAM.toBase58(),
        tokenAddress: MINT.toBase58(),
        remoteChainSelector: SEPOLIA,
        amount: 1n,
        direction: 'outbound',
      },
    )
  }

  it('serves the copy with a warning when it differs from the record (sends refuse GroupCcvsNotSynced); none when synced', async () => {
    const synced = await query(before())
    assert.equal(synced.source, 'mint-copy')
    assert.equal(synced.synced, true)
    assert.equal(synced.warnings, undefined)
    // the record moved to [OTHER]; the copy still holds [CCV]
    const stale = before()
    stale.set(GCP.toBase58(), {
      data: groupChainData({ ccvs: [Keypair.generate().publicKey], longFee: true }),
      owner: PROGRAM,
    })
    const r = await query(stale)
    assert.equal(r.source, 'mint-copy')
    assert.equal(r.synced, false)
    assert.ok(r.warnings?.some((w) => /GroupCcvsNotSynced/.test(w)))
  })
})
