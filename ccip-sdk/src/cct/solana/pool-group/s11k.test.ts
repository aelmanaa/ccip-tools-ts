/**
 * SDK S11 phase 3 fix round: behaviour of the b3a member crank (slicing and its order, eviction of
 * gone chains, the owner wallet's writability, lanes off by their own source, refused unknown
 * lanes, a foreign section repaired, owed records paged first, the batch `admits`), the follow-ups
 * of CCV writes on flagged lanes (B M-1) and of abandons (B m-6), the paged chain view, the first
 * member sync in the runbook (B m-11) and the re-check of a filtered member sync (B m-8).
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { type PublicKey, type VersionedTransaction, Keypair } from '@solana/web3.js'

import '../../../all-chains.ts'
import { deriveTokenPoolChainConfigV2Pda } from '../../../solana/token-pool.ts'
import { CCTParamsInvalidError } from '../../errors.ts'
import { deriveTokenPoolConfigPda } from '../programs/token-pool.ts'
import {
  HOLDER,
  OWNER,
  POLICY3,
  POOL_OWNER,
  base,
  boundState,
  chainOf,
  groupAccounts,
  key,
  memberData,
  nameOf,
  policyData,
  programIxs,
  put,
} from './__tests__/b1-fixtures.ts'
import { SYNC, fencedGroup } from './__tests__/b2-fixtures.ts'
import { ccvSet, flaggedLane, section, sectionBody } from './__tests__/b3a-fixtures.ts'
import { poolGroupPdas, poolGroupsCoder } from './accounts.ts'
import { typeBit } from './decode.ts'
import {
  type Accounts,
  CCV,
  GROUP,
  MINT,
  PROGRAM,
  SEPOLIA,
  bn,
  chainWith,
  groupChainData,
} from './fixtures.test.helpers.ts'
import { GetPoolGroupChains, POOL_GROUP_FENCE_OPERATIONS } from './operations/group-sync.ts'
import { POOL_GROUP_MEMBER_CCV_OPERATIONS } from './operations/member-ccvs.ts'
import { POOL_GROUP_SECURITY_OPERATIONS } from './operations/security.ts'
import { ccvSyncFollowUps, field } from './operations/write-common.ts'
import { runbookSteps } from './planners/upgrade-status.ts'

const op = POOL_GROUP_MEMBER_CCV_OPERATIONS.syncPoolGroupMemberCCVs
const OTHER = key(77)
const MINT2 = Keypair.generate().publicKey
const SECURITY = typeBit('security')
const params = (mints: PublicKey[] = [MINT]) => ({
  ...base(HOLDER),
  tokenAddresses: mints.map((m) => m.toBase58()),
})
const v2Of = (c: bigint, mint = MINT) => deriveTokenPoolChainConfigV2Pda(PROGRAM, c, mint)

/** `data` with every occurrence of `MINT`'s bytes replaced by `mint`'s. */
function withMint(data: Buffer, mint: PublicKey): Buffer {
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
function crank(
  o: {
    chains?: bigint[]
    ccvs?: (c: bigint) => PublicKey[]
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
  for (const c of chains)
    put(
      accounts,
      poolGroupPdas.groupChain(PROGRAM, GROUP, c),
      groupChainData({ selector: c, ccvs: o.ccvs ? o.ccvs(c) : [CCV] }),
    )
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
const paramsOf = (ix: { data: Buffer }) =>
  field(poolGroupsCoder.instruction.decode(ix.data)!.data, 'params')

describe('S11k: the member crank, behaviour', () => {
  it('slices a member at 6 chains, chains sharing a new schedule first (A m-5); one slice per instruction', async () => {
    const chains = [1n, 2n, 3n, 4n, 5n, 6n, 7n, 8n]
    const r = await op.generate(
      chainOf(crank({ chains, ccvs: (c) => (c <= 2n ? [OTHER] : [CCV]) }), '2i-b3a'),
      params(),
    )
    const ixs = programIxs(r).filter((i) => nameOf(i) === 'syncMemberCcvs')
    assert.equal(ixs.length, 2)
    const lanesOf = (ix: (typeof ixs)[number]) =>
      ix.keys
        .filter((k) => chains.some((c) => v2Of(c).equals(k.pubkey)))
        .map((k) => k.pubkey.toBase58())
    assert.deepEqual(
      lanesOf(ixs[0]!),
      [3n, 4n, 5n, 6n, 7n, 8n].map((c) => v2Of(c).toBase58()),
    )
    assert.deepEqual(
      lanesOf(ixs[1]!),
      [1n, 2n].map((c) => v2Of(c).toBase58()),
    )
    assert.equal(r.reflagged.length, 8)
  })

  it('evicts the entry of a chain the source no longer has, with its lane PDA (A m-1); the owner then writable', async () => {
    const r = await op.generate(
      chainOf(
        crank({
          sections: [
            section(sectionBody({ sets: [ccvSet([]), ccvSet([OTHER])], chains: [[999n, 1]] })),
          ],
        }),
        '2i-b3a',
      ),
      params(),
    )
    const [ix] = programIxs(r).filter((i) => nameOf(i) === 'syncMemberCcvs')
    const member = field(paramsOf(ix!), 'members', '0')
    const evict = field(member, 'evictChains')
    assert.ok(Array.isArray(evict) && evict.length === 1 && String(evict[0]) === '999')
    const proof = ix!.keys.find((k) => k.pubkey.equals(v2Of(999n)))
    assert.ok(proof && !proof.isWritable)
    assert.equal(ix!.keys.find((k) => k.pubkey.equals(POOL_OWNER))?.isWritable, true)
  })

  it('a refresh that cannot shrink passes the owner wallet read only (A n-1)', async () => {
    const r = await op.generate(
      chainOf(
        crank({
          ccvs: () => [],
          lanes: () => ({ flagged: true }),
          sections: [section(sectionBody({ sets: [ccvSet([])] }))],
        }),
        '2i-b3a',
      ),
      params(),
    )
    const [ix] = programIxs(r)
    assert.equal(nameOf(ix!), 'syncMemberCcvs')
    assert.equal(ix!.keys.find((k) => k.pubkey.equals(POOL_OWNER))?.isWritable, false)
  })

  it('a flagged lane whose source moved is passed (taken off) and its lane-copy sync names its own source (B M-2)', async () => {
    const accounts = crank({ lanes: () => ({ flagged: true, sources: [1, 1, 1, 2] }) })
    put(accounts, POLICY3, policyData(['security']))
    // the lane's slot 0 names policy 3
    put(accounts, v2Of(1n), flaggedLaneWithSlot())
    const r = await op.generate(chainOf(accounts, '2i-b3a'), params())
    const [ix] = programIxs(r)
    assert.equal(field(paramsOf(ix!), 'recordCount'), 0)
    assert.ok(ix!.keys.some((k) => k.pubkey.equals(v2Of(1n)) && k.isWritable))
    const f = r.followUps?.find((x) => x.operation === 'syncPoolGroupPolicyCCVs')
    assert.equal(f?.inputs?.policyId, 3)
    assert.ok(!r.followUps?.some((x) => x.operation === 'syncPoolGroupCCVs'))
    // asked off explicitly: no lane-copy prelude for the crank's source (A m-3)
    const off = await op.generate(chainOf(accounts, '2i-b3a'), {
      ...params(),
      lanesOff: [{ tokenAddress: MINT.toBase58(), remoteChainSelector: 1n }],
    })
    assert.deepEqual(programIxs(off).map(nameOf), ['syncMemberCcvs'])
  })

  it('a lanesOff entry that matches no lane is refused, never ignored (A m-2)', async () => {
    await assert.rejects(
      op.generate(chainOf(crank(), '2i-b3a'), {
        ...params(),
        lanesOff: [{ tokenAddress: MINT.toBase58(), remoteChainSelector: 42n }],
      }),
      (e) => e instanceof CCTParamsInvalidError && /matches/.test(e.message),
    )
  })

  it('a flagged serving lane on a foreign section is repaired though nothing is chain-specific (A m-4)', async () => {
    const r = await op.generate(
      chainOf(
        crank({
          ccvs: () => [],
          lanes: () => ({ flagged: true }),
          sections: [section(sectionBody(), { group: OTHER })],
        }),
        '2i-b3a',
      ),
      params(),
    )
    assert.deepEqual(programIxs(r).map(nameOf), ['syncMemberCcvs'])
    assert.ok(r.warnings.some((w) => /rolled back below P-L/.test(w)))
  })

  it('a fenced group: an owed record is paged first in the same transaction, the GroupSync read only', async () => {
    const accounts = fencedGroup({
      record: { syncedEpoch: 4, inherits: SECURITY, ccvs: [CCV] },
      sync: { group: { active: true, epoch: 5, dirtyTypes: SECURITY } },
      inline: [],
    })
    crank({ chains: [], accounts })
    put(accounts, v2Of(SEPOLIA), flaggedLane({ flagged: false }))
    const r = await op.generate(chainOf(accounts, '2i-b3a'), params())
    const ixs = programIxs(r)
    assert.deepEqual(ixs.map(nameOf), ['syncGroupRecords', 'syncMemberCcvs'])
    assert.equal(ixs[1]!.keys[5]!.pubkey.toBase58(), SYNC.toBase58())
    assert.equal(ixs[1]!.keys[5]!.isWritable, false)
  })

  it('admits: two small members share one instruction; two heavy sections do not', async () => {
    const two = await op.generate(
      chainOf(crank({ mints: [MINT, MINT2] }), '2i-b3a'),
      params([MINT, MINT2]),
    )
    assert.equal(programIxs(two).filter((i) => nameOf(i) === 'syncMemberCcvs').length, 1)
    // 8 sets of 18 + 18 CCVs: ~9.3 KB each, the program's old-section check holds one per call
    const big = Array.from({ length: 8 }, (_, i) =>
      ccvSet(
        Array.from({ length: 18 }, (_, j) => key(i * 40 + j + 1)),
        Array.from({ length: 18 }, (_, j) => key(i * 40 + j + 20)),
      ),
    )
    const heavy = await op.generate(
      chainOf(
        crank({
          mints: [MINT, MINT2],
          ccvs: () => [],
          lanes: () => ({ flagged: true }),
          sections: [section(sectionBody({ sets: big }))],
        }),
        '2i-b3a',
      ),
      params([MINT, MINT2]),
    )
    assert.equal(programIxs(heavy).filter((i) => nameOf(i) === 'syncMemberCcvs').length, 2)
  })

  it('the re-check re-plans a filtered sync (remoteChainSelectors sealed: B m-8)', async () => {
    const accounts = crank({ chains: [1n, 2n] })
    const p = { ...params(), remoteChainSelectors: [1n] }
    const r = await op.generate(chainOf(accounts, '2i-b3a'), p)
    const check = await op.recheck(
      chainOf(accounts, '2i-b3a'),
      { program: PROGRAM, group: GROUP },
      r.snapshot!,
      r.transactions,
    )
    assert.equal(check.ok, true)
  })
})

describe('S11k: follow-ups', () => {
  it('CCV writes: lanes on the mint copy get one member sync, lanes on their own copy a lane sync (B M-1)', () => {
    const lanes = [
      {
        tokenAddress: MINT.toBase58(),
        remoteChainSelector: 1n,
        code: 'GroupCcvsNotSynced',
        mintCopy: true,
      },
      { tokenAddress: MINT2.toBase58(), remoteChainSelector: 1n, code: 'GroupCcvsNotSynced' },
      {
        tokenAddress: MINT2.toBase58(),
        remoteChainSelector: 2n,
        code: 'MintCcvCopyMissing',
        mintCopy: true,
      },
    ]
    const out = ccvSyncFollowUps({ failingClosed: lanes }, 'r', 3)
    assert.deepEqual(
      out.map((f) => [f.operation, f.inputs]),
      [
        [
          'syncPoolGroupMemberCCVs',
          {
            policyId: 3,
            tokenAddresses: [MINT.toBase58(), MINT2.toBase58()],
            remoteChainSelectors: [1n, 2n],
          },
        ],
        [
          'syncPoolGroupPolicyCCVs',
          { policyId: 3, remoteChainSelector: 1n, tokenAddresses: [MINT2.toBase58()] },
        ],
      ],
    )
  })

  it('on b3a a CCV schedule always names the member sync (N3-1); before b3a it does not', async () => {
    const run = async (stage: '2i-b2' | '2i-b3a') =>
      POOL_GROUP_SECURITY_OPERATIONS.schedulePoolGroupCCVs.generate(
        chainOf(fencedGroup({ fenced: false, sync: null }), stage),
        { ...base(HOLDER), outbound: ['default'], inbound: ['default'] },
      )
    assert.ok(
      (await run('2i-b3a')).followUps?.some((f) => f.operation === 'syncPoolGroupMemberCCVs'),
    )
    assert.ok(
      !(await run('2i-b2')).followUps?.some((f) => f.operation === 'syncPoolGroupMemberCCVs'),
    )
  })

  it('an abandoned SECURITY session re-Begins at once with the same allow-dropping value (B m-6)', async () => {
    const accounts = fencedGroup({
      sync: { group: { active: true, epoch: 4, dirtyTypes: SECURITY } },
    })
    const r = await POOL_GROUP_FENCE_OPERATIONS.setPoolGroupFence.generate(
      chainOf(accounts, '2i-b2'),
      {
        ...base(OWNER),
        action: 'abandonSession',
      },
    )
    const f = r.followUps?.find((x) => x.operation === 'setPoolGroupAllowDroppingDefaultCCVs')
    assert.deepEqual(f?.inputs, { allow: false })
  })

  it('the runbook proposes the first member sync on b3a for record-SECURITY lanes off the copy (B m-11)', () => {
    const lane = {
      tokenAddress: MINT.toBase58(),
      remoteChainSelector: 1n,
      revision: 1,
      synced: true,
      ccvInlineLockedUntil: 0n,
      feeBps10000: false,
      needsFtfBuckets: false,
      memberTypes: 0,
      driver: false,
      pinnedDriven2h: false,
      ccvFromMint: false,
      securityFromRecord: true,
    }
    assert.deepEqual(
      runbookSteps([], [lane], [], { memberSync: true }).map((s) => s.operation),
      ['syncPoolGroupMemberCCVs'],
    )
    assert.deepEqual(
      runbookSteps([], [{ ...lane, ccvFromMint: true }], [], { memberSync: true }),
      [],
    )
    assert.deepEqual(runbookSteps([], [lane]), [])
  })
})

describe('S11k: getPoolGroupChains pages observe_group_chains by 120', () => {
  const chainsFor = (n: number) => {
    const all = Array.from({ length: n }, (_, i) => BigInt(i + 1))
    let calls = 0
    const chain = chainWith(new Map(), {
      simulate: async (tx: VersionedTransaction) => {
        calls++
        const data = Buffer.from(tx.message.compiledInstructions.at(-1)!.data)
        const offset = Number(
          field(poolGroupsCoder.instruction.decode(data)!.data, 'params', 'offset'),
        )
        const page = all.slice(offset, offset + 120)
        const out = Buffer.alloc(4 + 8 * page.length)
        out.writeUInt32LE(page.length)
        page.forEach((c, i) => out.writeBigUInt64LE(c, 4 + 8 * i))
        return {
          context: { slot: 0 },
          value: {
            err: null,
            logs: [`Program return: ${PROGRAM.toBase58()} ${out.toString('base64')}`],
            unitsConsumed: 0,
            returnData: null,
          },
        }
      },
    })
    return { chain, calls: () => calls }
  }
  for (const [n, views] of [
    [256, 3],
    [120, 2],
    [5, 1],
  ] as const)
    it(`${n} chains: ${views} view(s)`, async () => {
      const { chain, calls } = chainsFor(n)
      const r = await new GetPoolGroupChains().query(chain, {
        poolProgramAddress: PROGRAM.toBase58(),
        poolGroupAddress: GROUP.toBase58(),
      })
      assert.equal(r.chains.length, n)
      assert.equal(r.chains.at(-1), BigInt(n))
      assert.equal(calls(), views)
    })
})

/** Member 0's lane on chain 1 flagged, SECURITY from policy slot 0 = policy 3. */
function flaggedLaneWithSlot() {
  return flaggedLane({ flagged: true, sources: [1, 1, 1, 2], slots: [POLICY3] })
}
