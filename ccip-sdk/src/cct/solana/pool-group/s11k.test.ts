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
import { CCTOperationUnsupportedError, CCTParamsInvalidError } from '../../errors.ts'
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
import { ccvSet, flaggedLane, section, sectionBody, withPending } from './__tests__/b3a-fixtures.ts'
import { poolGroupPdas, poolGroupsCoder } from './accounts.ts'
import { typeBit } from './decode.ts'
import { pagedBeginMetas } from './fence.ts'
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
  inputOf,
} from './fixtures.test.helpers.ts'
import { decodeMintCcvSection, isMintCcvFailure } from './mint-ccv.ts'
import { GetPoolGroupChains, POOL_GROUP_FENCE_OPERATIONS } from './operations/group-sync.ts'
import { POOL_GROUP_HOOK_OPERATIONS } from './operations/hook-writes.ts'
import {
  POOL_GROUP_MEMBER_CCV_OPERATIONS,
  chunkRequests,
  memberSectionHeap,
  memberSlices,
  sectionMayShrink,
} from './operations/member-ccvs.ts'
import { memberRemoteChainCap, requireMemberChainCap } from './operations/members-common.ts'
import { POOL_GROUP_SECURITY_OPERATIONS } from './operations/security.ts'
import { ccvSyncFollowUps, field, recordTableFollowUps } from './operations/write-common.ts'
import { runbookSteps } from './planners/upgrade-status.ts'
import { poolGroupProgramError } from './program-errors.ts'
import { POOL_GROUPS_PROGRAM_IDL } from './program.ts'

const op = POOL_GROUP_MEMBER_CCV_OPERATIONS.syncPoolGroupMemberCCVs
const OTHER = key(77)
const MINT2 = Keypair.generate().publicKey
const MINT3 = Keypair.generate().publicKey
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

  it('recheck R-M1: a stored pending set that has activated shrinks the section: the owner is writable', async () => {
    // the default stored as { [OTHER], pending [] from 1 }: folded at now it is { [] }, shorter
    const activated = withPending(ccvSet([OTHER]), [], 1n)
    const run = async (o: { remoteChainSelectors?: bigint[]; chains?: bigint[] }) => {
      const r = await op.generate(
        chainOf(
          crank({
            chains: o.chains ?? [1n],
            ccvs: () => [],
            lanes: () => ({ flagged: true }),
            sections: [section(sectionBody({ sets: [activated] }))],
          }),
          '2i-b3a',
        ),
        {
          ...params(),
          ...(o.remoteChainSelectors && { remoteChainSelectors: o.remoteChainSelectors }),
        },
      )
      const [ix] = programIxs(r).filter((i) => nameOf(i) === 'syncMemberCcvs')
      return ix!.keys.find((k) => k.pubkey.equals(POOL_OWNER))?.isWritable
    }
    assert.equal(await run({}), true)
    // a filter that leaves the chain out still folds the stored set
    assert.equal(await run({ chains: [1n, 2n], remoteChainSelectors: [2n] }), true)
    // a pending set still to come is kept as is: no shrink, read only
    const upcomingSection = decodeMintCcvSection(
      sectionBody({ sets: [withPending(ccvSet([]), [OTHER], 1n << 40n)] }),
    )
    assert.ok(!isMintCcvFailure(upcomingSection))
    assert.equal(
      sectionMayShrink(
        upcomingSection,
        false,
        {
          outbound: [],
          inbound: [],
          upcoming: { outbound: [OTHER.toBase58()], inbound: [], activatesAt: 1n << 40n },
        },
        100n,
      ),
      false,
    )
  })

  it('recheck R-M1: InvalidInputs from sync_member_ccvs names the owner wallet', () => {
    const code = POOL_GROUPS_PROGRAM_IDL.errors.find((e) => e.name === 'InvalidInputs')!.code
    const e = poolGroupProgramError(code, [
      'Program log: Instruction: SyncMemberCcvs',
      'Program log: AnchorError occurred.',
    ])
    assert.match(e.recovery ?? '', /owner's wallet was passed read only/)
    assert.doesNotMatch(
      poolGroupProgramError(code, ['Program log: Instruction: SetGroupDefault']).recovery ?? '',
      /owner's wallet/,
    )
  })

  it("recheck R2-m1: member A's record refreshes member B's entry in the same call: B's wallet is writable", async () => {
    const A = MINT
    const B = MINT2
    const chains = [1n, 2n, 3n, 4n, 5n, 6n, 7n]
    // chain 1's record equals the default (no CCVs): B's stored entry on chain 1 collapses into it
    const accounts = crank({
      mints: [A, B],
      chains,
      ccvs: (c) => (c === 1n ? [] : [key(700 + Number(c))]),
      lanes: (c) => ({ flagged: c === 1n }),
    })
    // A: no section, only its chain-1 lane, unflagged (re-flagged with chain 1's record); B: a
    // section with an entry on chain 1 (set [OTHER]), its chain-1 lane flagged
    for (const c of chains.slice(1)) accounts.delete(v2Of(c, A).toBase58())
    put(accounts, v2Of(1n, A), flaggedLane({ flagged: false, mint: A }))
    put(
      accounts,
      deriveTokenPoolConfigPda(PROGRAM, B),
      Buffer.concat([
        withMint(boundState(1), B),
        section(sectionBody({ sets: [ccvSet([]), ccvSet([OTHER])], chains: [[1n, 1]] })),
      ]),
    )
    const r = await op.generate(chainOf(accounts, '2i-b3a'), params([B, A]))
    const ixs = programIxs(r).filter((i) => nameOf(i) === 'syncMemberCcvs')
    // B's first slice (its chain-1 refresh, writable) alone, then B's re-flag slice with A: a
    // later slice batches again, sized on the section B's first slice grew (review R3, R4)
    const mixed = ixs.find((ix) =>
      ix.keys.some((k) => k.pubkey.equals(deriveTokenPoolConfigPda(PROGRAM, A))),
    )!
    const members = field(paramsOf(mixed), 'members')
    assert.ok(Array.isArray(members) && members.length === 2, 'B and A share an instruction')
    // per member: GroupMember, State, owner wallet. B's own slice only re-flags (growth), but A's
    // chain-1 record reaches B's entry: B's wallet writable; A has no entry: read only
    const ownerOf = (mint: PublicKey) =>
      mixed.keys[
        mixed.keys.findIndex((k) => k.pubkey.equals(deriveTokenPoolConfigPda(PROGRAM, mint))) + 1
      ]!
    assert.equal(ownerOf(B).isWritable, true)
    assert.equal(ownerOf(A).isWritable, false)
  })

  it('recheck R2-m1: chunkRequests marks a member writable when the chunk passes a record of its entries', () => {
    const request = (mint: PublicKey) => ({
      mint,
      owner: POOL_OWNER,
      ownerWritable: false,
      lanes: [],
      evict: [],
    })
    const record = (chain: bigint) => ({ chain, address: key(Number(chain)), owed: false })
    const out = chunkRequests([
      { request: request(MINT), records: [record(1n)], entryChains: new Set<bigint>() },
      { request: request(MINT2), records: [record(2n)], entryChains: new Set([1n]) },
      { request: request(MINT3), records: [], entryChains: new Set([9n]) },
    ])
    assert.deepEqual(
      out.map((m) => m.ownerWritable),
      [false, true, false],
    )
  })

  it('recheck R2-m2: a lane re-flagged while its chain still has an entry counts as a shrink', async () => {
    // the lane is unflagged (a SECURITY move cleared the flag) and serves again; the entry is kept
    const r = await op.generate(
      chainOf(
        crank({
          ccvs: () => [],
          lanes: () => ({ flagged: false }),
          sections: [
            section(sectionBody({ sets: [ccvSet([]), ccvSet([OTHER])], chains: [[1n, 1]] })),
          ],
        }),
        '2i-b3a',
      ),
      params(),
    )
    assert.equal(r.reflagged.length, 1)
    const [ix] = programIxs(r).filter((i) => nameOf(i) === 'syncMemberCcvs')
    assert.equal(ix!.keys.find((k) => k.pubkey.equals(POOL_OWNER))?.isWritable, true)
  })

  it("recheck R2-n1: another source's section is overwritten: a shrink, the wallet writable", async () => {
    // the lane only grows the rebuilt section (a new chain-specific entry), but the foreign section
    // it replaces is larger
    const r = await op.generate(
      chainOf(
        crank({
          ccvs: () => [key(801)],
          lanes: () => ({ flagged: true }),
          sections: [
            section(
              sectionBody({
                source: OTHER,
                sets: [ccvSet([OTHER, key(802), key(803)]), ccvSet([key(804)])],
                chains: [[5n, 1]],
              }),
            ),
          ],
        }),
        '2i-b3a',
      ),
      params(),
    )
    const [ix] = programIxs(r).filter((i) => nameOf(i) === 'syncMemberCcvs')
    assert.equal(ix!.keys.find((k) => k.pubkey.equals(POOL_OWNER))?.isWritable, true)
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

  // the program's sizes (`base-token-pool/src/mint_ccv.rs` at 8047eab): `copy_len` of a CcvCopy
  // and `SectionRef::encoded_len` of a section body (what `merge_heap` reads as `old_len`)
  const copyLen = (o: number, i: number, pending?: [number, number]) =>
    4 + 32 * o + 4 + 32 * i + 8 + 1 + (pending ? 4 + 32 * pending[0] + 4 + 32 * pending[1] + 16 : 0)
  const encodedLen = (sets: readonly number[], entries: number) =>
    1 + 32 + 4 + sets.reduce((a, b) => a + b, 0) + 1 + 4 + 9 * entries

  it('review R3, G2-8: a later slice is sized on the section its earlier slices grew (the program encoded_len and set_count)', () => {
    const work = Array.from({ length: 12 }, (_, i) => ({
      record: true,
      lane: { off: false },
      chain: BigInt(i + 1),
    }))
    const setA = copyLen(3, 3)
    const setB = copyLen(1, 1)
    const fresh = copyLen(2, 2)
    const stored = { bodyLength: encodedLen([setB, setA], 40), entries: 40, sets: 2 }
    // every chain a new entry; chains 1-3 bring a new set each, the rest share stored set 'a'
    const grows = {
      of: (w: (typeof work)[number]) => ({
        entry: true,
        set: w.chain <= 3n ? { key: `new${w.chain}`, bytes: fresh } : { key: 'a', bytes: setA },
      }),
      storedSets: [
        { key: 'b', bytes: setB },
        { key: 'a', bytes: setA },
      ],
    }
    const slices = memberSlices(work, stored, 48, grows)
    assert.ok(slices.length >= 2)
    assert.deepEqual(slices[0]!.shape, stored)
    const first = slices[0]!.part
    const newSets = new Set(first.filter((w) => w.chain <= 3n).map((w) => w.chain)).size
    assert.deepEqual(slices[1]!.shape, {
      bodyLength: encodedLen(
        [setB, setA, ...Array.from({ length: newSets }, () => fresh)],
        40 + first.length,
      ),
      entries: 40 + first.length,
      sets: 2 + newSets,
    })
    // capped at 8 sets (MAX_MINT_CCV_SETS)
    const many = memberSlices(work, { bodyLength: 2_000, entries: 40, sets: 7 }, 48, {
      of: (w) => ({ entry: false, set: { key: `s${w.chain}`, bytes: 300 } }),
      storedSets: [],
    })
    assert.ok(many.every((x) => x.shape.sets <= 8))
    // without growth the shape stays the stored one
    assert.ok(
      memberSlices(work, stored, 48).every((x) => x.shape === stored || x.shape.entries === 40),
    )
  })

  it('review G2-2: a first section is sized after slice 0 with the 42 fixed bytes and the default set (set 0)', () => {
    // a maximal default: 8 + 8 in force, 8 + 8 pending
    const def = copyLen(8, 8, [8, 8])
    const work = Array.from({ length: 14 }, (_, i) => ({
      record: true,
      lane: { off: false },
      chain: BigInt(i + 1),
    }))
    const setOf = (c: bigint) => ({ key: `s${c % 3n}`, bytes: copyLen(4 + Number(c % 3n), 4) })
    const slices = memberSlices(work, { bodyLength: 0, entries: 0, sets: 0 }, 14, {
      of: (w) => ({ entry: true, set: setOf(w.chain) }),
      storedSets: [],
      default: { set: { key: 'default', bytes: def }, fresh: true },
    })
    assert.ok(slices.length >= 2)
    // the program after slice 0: the default, then each distinct record set, one entry a chain
    const first = slices[0]!.part
    const distinct = [...new Map(first.map((w) => [setOf(w.chain).key, setOf(w.chain).bytes]))]
    assert.deepEqual(slices[1]!.shape, {
      bodyLength: encodedLen([def, ...distinct.map(([, b]) => b)], first.length),
      entries: first.length,
      sets: 1 + distinct.length,
    })
    // another source's section (overwritten): slice 0 is sized on it, slice 1 on ours
    const foreign = { bodyLength: 3_000, entries: 30, sets: 4 }
    const over = memberSlices(work, foreign, 14, {
      of: (w) => ({ entry: true, set: setOf(w.chain) }),
      storedSets: [],
      default: { set: { key: 'default', bytes: def }, fresh: true },
    })
    assert.deepEqual(over[0]!.shape, foreign)
    const f0 = over[0]!.part
    const fd = new Set(f0.map((w) => setOf(w.chain).key))
    assert.equal(over[1]!.shape.sets, 1 + fd.size)
    assert.equal(over[1]!.shape.entries, f0.length)
  })

  it('review G2-2: a moved default is sized at its new length; a set another member refreshes counts from slice 1', () => {
    const oldDef = copyLen(1, 1)
    const newDef = copyLen(8, 8, [8, 8])
    const setA = copyLen(2, 2)
    const setR = copyLen(6, 6)
    const stored = { bodyLength: encodedLen([oldDef, setA], 20), entries: 20, sets: 2 }
    // none of these chains brings an entry or a set (refreshes onto stored 'a')
    const work = Array.from({ length: 10 }, (_, i) => ({
      record: true,
      lane: { off: false },
      chain: BigInt(i + 1),
    }))
    const slices = memberSlices(work, stored, 48, {
      of: () => ({ entry: false, set: { key: 'a', bytes: setA } }),
      storedSets: [
        { key: 'old', bytes: oldDef },
        { key: 'a', bytes: setA },
      ],
      default: { set: { key: 'new', bytes: newDef }, replaces: { key: 'old', bytes: oldDef } },
      // a stored entry whose record (passed by another member) moves it to a new schedule 'r'
      refreshed: [{ key: 'r', bytes: setR }],
    })
    assert.ok(slices.length >= 2)
    assert.deepEqual(slices[0]!.shape, stored)
    assert.deepEqual(slices[1]!.shape, {
      bodyLength: encodedLen([newDef, setA, setR], 20),
      entries: 20,
      sets: 3,
    })
  })

  it("review R4: entries another member's record refreshes count in the changed list (16 B each)", () => {
    const m = { lanes: 1, bodyLength: 100, entries: 10, sets: 1 }
    const base = memberSectionHeap(m)[1]!.need
    assert.equal(memberSectionHeap({ ...m, foreignHits: 3 })[1]!.need, base + 48)
    // a moving default already counts every entry
    assert.equal(
      memberSectionHeap({ ...m, defaultMoves: true, foreignHits: 3 })[1]!.need,
      memberSectionHeap({ ...m, defaultMoves: true })[1]!.need,
    )
  })

  it('gate 40 round 2 (item 43), review G2-1/G2-8, R3-1: a later slice adds to its simulated CU what the program does more on the grown section', async () => {
    const { computeLimitFor } = await import('./packer.ts')
    const { TransactionInstruction } = await import('@solana/web3.js')
    const { poolGroupInstructionDiscriminator } = await import('./accounts.ts')
    const { modelCost, modelMerge } = await import('./__tests__/merge-cost.ts')
    const body = [
      new TransactionInstruction({
        programId: PROGRAM,
        keys: [],
        data: Buffer.from(poolGroupInstructionDiscriminator('sync_member_ccvs'), 'hex'),
      }),
    ]
    // the limit: 1.1 x (with the whole-set margin), plus the extra
    assert.equal(computeLimitFor(body, 400_000), 450_000)
    assert.equal(computeLimitFor(body, 400_000, 300_000), Math.ceil(400_000 * 1.1) + 300_000)
    // the item-43 shape: a first section (nothing stored), a default and 3 distinct record sets
    const def = { key: 'default', bytes: copyLen(4, 4) }
    const setOf = (c: bigint) => ({ key: `s${c % 3n}`, bytes: copyLen(8, 8, [8, 8]) })
    const work = Array.from({ length: 18 }, (_, i) => ({
      record: true,
      lane: { off: false },
      chain: BigInt(i + 1),
    }))
    const slices = memberSlices(work, { bodyLength: 0, entries: 0, sets: 0 }, 18, {
      of: (w) => ({ entry: true, set: setOf(w.chain) }),
      storedSets: [],
      default: { set: def, fresh: true },
    })
    assert.ok(slices.length >= 3)
    assert.equal(slices[0]!.computeExtra, undefined)
    // the program's merge (test model of `merge_section`, `walk_changed`, `encoded_len`): the
    // landing merges into the section slices 0..k-1 wrote, the simulation into nothing
    let stored: Parameters<typeof modelMerge>[0]
    for (const [k, slice] of slices.entries()) {
      const chains = slice.part.map((w) => w.chain)
      const passed = new Map(chains.map((c) => [c, setOf(c)]))
      const landed = modelMerge(stored, def, passed, chains)
      if (k > 0) {
        const added = modelCost(landed) - modelCost(modelMerge(undefined, def, passed, chains))
        assert.ok(added > 0)
        assert.ok(slice.computeExtra! >= added, `slice ${k}: ${slice.computeExtra} < ${added}`)
        // bounded: never the whole simulated CU multiplied (the item-43 live fixed part ~94k)
        assert.ok(94_000 + slice.computeExtra! <= 1_400_000, `${slice.computeExtra}`)
      }
      stored = landed.section
    }
  })

  it('recheck R-M2: slices are sized by the heap model, 1 chain at the largest section, never 0', () => {
    const work = Array.from({ length: 10 }, () => ({ record: true, lane: { off: false } }))
    const max = { bodyLength: 10_870, entries: 256, sets: 8 }
    assert.deepEqual(
      memberSlices(work, max, 256).map((p) => p.part.length),
      Array.from({ length: 10 }, () => 1),
    )
    // a small section: the fixed bound of 6
    assert.deepEqual(
      memberSlices(work, { bodyLength: 90, entries: 0, sets: 1 }, 1).map((p) => p.part.length),
      [6, 4],
    )
    // nothing to pass: one empty slice (the section refresh)
    assert.deepEqual(
      memberSlices([], max, 256).map((p) => p.part),
      [[]],
    )
    // a chain the model refuses even alone is still sent alone (the simulation decides)
    assert.deepEqual(
      memberSlices(work.slice(0, 2), { bodyLength: 20_000, entries: 256, sets: 8 }, 256).map(
        (p) => p.part.length,
      ),
      [1, 1],
    )
  })

  it('recheck R-M2: a member with 8 maximal sets is cranked in model-sized slices', async () => {
    // 8 + 8 in force and 16 pending: about the program's maximal set (8 + 8 and 8 + 8) in bytes
    const maximal = (seed: number) =>
      withPending(
        ccvSet(
          Array.from({ length: 8 }, (_, j) => key(seed + j)),
          Array.from({ length: 8 }, (_, j) => key(seed + 8 + j)),
        ),
        Array.from({ length: 16 }, (_, j) => key(seed + 16 + j)),
        1n << 40n,
      )
    const chains = Array.from({ length: 12 }, (_, i) => BigInt(i + 1))
    const sets = Array.from({ length: 8 }, (_, i) => maximal(100 + 40 * i))
    const r = await op.generate(
      chainOf(
        crank({
          chains,
          // every record chain-specific and different from the stored sets: each chain is refreshed
          ccvs: (c) => [key(900 + Number(c))],
          lanes: () => ({ flagged: true }),
          sections: [
            section(sectionBody({ sets, chains: chains.slice(0, 7).map((c, i) => [c, i + 1]) })),
          ],
        }),
        '2i-b3a',
      ),
      params(),
    )
    const sizesOf = (x: typeof r) =>
      programIxs(x)
        .filter((i) => nameOf(i) === 'syncMemberCcvs')
        .map((ix) => Number(field(paramsOf(ix), 'recordCount')))
    const sizes = sizesOf(r)
    assert.equal(
      sizes.reduce((a, b) => a + b, 0),
      12,
    )
    assert.ok(Math.max(...sizes) < 6, `slices of ${sizes.join(', ')}`)
    // recheck R-n1: another source's section of this group and membership is charged too
    const foreign = await op.generate(
      chainOf(
        crank({
          chains,
          ccvs: (c) => [key(900 + Number(c))],
          lanes: () => ({ flagged: true }),
          sections: [section(sectionBody({ source: OTHER, sets }))],
        }),
        '2i-b3a',
      ),
      params(),
    )
    // slice 0 is sized on it; review G2-2: slice 0 overwrites it, so slice 1 is sized on the
    // small section of this source (the default and slice 0's sets), at the fixed bound of 6
    const fs = sizesOf(foreign)
    assert.ok(fs[0]! < 6, `slices of ${fs.join(', ')}`)
    assert.equal(fs[1], 6, `slices of ${fs.join(', ')}`)
  })

  it('gate 40 item 32, review R3/R4: a member appears once per instruction, its later slice after its first', async () => {
    // a mid-size section: each member slices into two (7 chains: 6 + 1)
    const chains = Array.from({ length: 7 }, (_, i) => BigInt(i + 1))
    const sets = Array.from({ length: 3 }, (_, i) =>
      ccvSet(
        Array.from({ length: 3 }, (_, j) => key(100 + 10 * i + j)),
        Array.from({ length: 3 }, (_, j) => key(105 + 10 * i + j)),
      ),
    )
    const r = await op.generate(
      chainOf(
        crank({
          chains,
          mints: [MINT, MINT2, MINT3],
          ccvs: (c) => [key(900 + Number(c))],
          lanes: () => ({ flagged: true }),
          sections: [
            section(sectionBody({ sets, chains: chains.slice(0, 3).map((c, i) => [c, i + 1]) })),
          ],
        }),
        '2i-b3a',
      ),
      params([MINT, MINT2, MINT3]),
    )
    const ixs = programIxs(r).filter((i) => nameOf(i) === 'syncMemberCcvs')
    const mintsOf = (ix: (typeof ixs)[number]) =>
      [MINT, MINT2, MINT3]
        .filter((m) => ix.keys.some((k) => k.pubkey.equals(deriveTokenPoolConfigPda(PROGRAM, m))))
        .map((m) => m.toBase58())
    const at = new Map<string, number[]>()
    ixs.forEach((ix, i) => {
      const mints = mintsOf(ix)
      // one slice per member per instruction (the program merges one request per member)
      assert.equal(new Set(mints).size, mints.length)
      for (const m of mints) at.set(m, [...(at.get(m) ?? []), i])
    })
    // each member in two slices (6 + 1), the second in a later instruction than the first (the
    // program merges a later slice into the section the first one wrote)
    assert.deepEqual(
      [...at.values()].map((v) => v.length),
      [2, 2, 2],
    )
    for (const [m, [first, second]] of at) assert.ok(first! < second!, `${m}: ${first}, ${second}`)
    // review R4 (G2-8): later slices batch again: some instruction carries two members
    assert.ok(ixs.length < 6, `${ixs.length} instructions for 6 slices`)
  })

  it('admits: two small members share one instruction; three heavy sections do not (fe831ec heap)', async () => {
    const two = await op.generate(
      chainOf(crank({ mints: [MINT, MINT2] }), '2i-b3a'),
      params([MINT, MINT2]),
    )
    assert.equal(programIxs(two).filter((i) => nameOf(i) === 'syncMemberCcvs').length, 1)
    // 8 sets of 18 + 18 CCVs: ~9.3 KB each; fe831ec's merge check (body + 23 B per entry + 128 B
    // per set + 1 KB) and the decode it measures fit two per call, not three
    const big = Array.from({ length: 8 }, (_, i) =>
      ccvSet(
        Array.from({ length: 18 }, (_, j) => key(i * 40 + j + 1)),
        Array.from({ length: 18 }, (_, j) => key(i * 40 + j + 20)),
      ),
    )
    const heavy = await op.generate(
      chainOf(
        crank({
          mints: [MINT, MINT2, MINT3],
          ccvs: () => [],
          lanes: () => ({ flagged: true }),
          sections: [section(sectionBody({ sets: big }))],
        }),
        '2i-b3a',
      ),
      params([MINT, MINT2, MINT3]),
    )
    assert.deepEqual(
      programIxs(heavy)
        .filter((i) => nameOf(i) === 'syncMemberCcvs')
        .map((ix) => field(paramsOf(ix), 'members', 'length')),
      [2, 1],
    )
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
      features: '2i-b2',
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
  it('refused before 2i b2 without a simulation', async () => {
    await assert.rejects(
      new GetPoolGroupChains().query(chainOf(new Map(), '2i-b1'), {
        poolProgramAddress: PROGRAM.toBase58(),
        poolGroupAddress: GROUP.toBase58(),
      }),
      (e) => e instanceof CCTOperationUnsupportedError,
    )
  })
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

describe('S11k: phase 3 fix round, b2 others', () => {
  it('B m-1 / A m-7: a fenced detaching engine write that breaks the lock budget inline falls back to the O(1) Begin', async () => {
    const chains = Array.from({ length: 48 }, (_, i) => BigInt(i + 1))
    const statics = (from: number) => Array.from({ length: 8 }, (_, i) => key(from + i))
    const accounts = fencedGroup({
      chains,
      patch: (g) => {
        const security = (g.defaultPolicy as { security: Record<string, unknown> }).security
        security.hook = {
          allowlist: null,
          blocklist: null,
          policyEngine: {
            program: key(50),
            staticAccounts: statics(60),
            writableStatics: 0,
            onSend: true,
            onReceive: true,
          },
        }
      },
    })
    const r = await POOL_GROUP_HOOK_OPERATIONS.setPoolGroupPolicyEngine.generate(
      chainOf(accounts, '2i-b2'),
      {
        ...base(OWNER),
        // removing the engine detaches the old one (its program and 8 statics)
        engine: null,
      },
    )
    const [ix] = programIxs(r)
    assert.equal(nameOf(ix!), 'setPolicyEngine')
    assert.equal(
      Number(field(poolGroupsCoder.instruction.decode(ix!.data)!.data, 'params', 'recordCount')),
      1,
    )
    assert.ok(ix!.keys.some((k) => k.pubkey.equals(SYNC) && k.isWritable))
    assert.ok(!ix!.keys.some((k) => k.pubkey.equals(poolGroupPdas.groupChain(PROGRAM, GROUP, 1n))))
  })

  it('pagedBeginMetas: up to the writable GroupSync; null when nothing is inlined', () => {
    const w = (pubkey: PublicKey, isWritable = true) => ({ pubkey, isSigner: false, isWritable })
    const rec = poolGroupPdas.groupChain(PROGRAM, GROUP, 1n)
    assert.deepEqual(pagedBeginMetas([w(POLICY3), w(SYNC), w(rec)], PROGRAM, GROUP), [
      w(POLICY3),
      w(SYNC),
    ])
    assert.equal(pagedBeginMetas([w(SYNC)], PROGRAM, GROUP), null)
    assert.equal(pagedBeginMetas([w(rec), w(SYNC, false)], PROGRAM, GROUP), null)
  })

  it('B M-3: a member lists up to 256 chains from 2i b2, 48 before', () => {
    const chains = new Map(
      Array.from({ length: 100 }, (_, i) => [
        BigInt(i + 1),
        { token: Buffer.alloc(32, 1), decimals: 9 },
      ]),
    )
    const m = [{ mint: MINT.toBase58(), chains }]
    requireMemberChainCap('op', 'upsert', m, '2i-b2')
    assert.throws(
      () => requireMemberChainCap('op', 'upsert', m, '2i-b1'),
      (e) => e instanceof CCTParamsInvalidError && /at most 48.*raises it to 256/.test(e.message),
    )
    assert.equal(memberRemoteChainCap('2i-b3a'), 256)
  })

  it('B m-9: a full record table gets a second table, a table with room an extension', async () => {
    const records = Array.from({ length: 256 }, (_, i) =>
      poolGroupPdas.groupChain(PROGRAM, GROUP, BigInt(i + 1)),
    )
    const full = key(90)
    const room = key(91)
    const chain = {
      connection: {
        getAddressLookupTable: async (t: PublicKey) => ({
          value: { state: { addresses: t.equals(full) ? records : records.slice(0, 10) } },
        }),
      },
    } as never
    const out = await recordTableFollowUps(
      chain,
      [full.toBase58(), room.toBase58()],
      new Set(records.map((r) => r.toBase58())),
      [SYNC],
      'why',
    )
    // gate 40 round 2 (F-7): the table with room only; no new table
    assert.deepEqual(
      out.map((f) => [f.operation, inputOf(f, 'lookupTable')]),
      [['extendLookupTable', room.toBase58()]],
    )
  })

  it('review G2-5: a table holding the group but no chain record is a record table only when none holds a chain record', async () => {
    const records = Array.from({ length: 3 }, (_, i) =>
      poolGroupPdas.groupChain(PROGRAM, GROUP, BigInt(i + 1)),
    )
    const [joinTable, recordTable] = [key(94), key(95)]
    const chainOf2 = (holds: Map<string, PublicKey[]>) =>
      ({
        connection: {
          getAddressLookupTable: async (t: PublicKey) => ({
            value: { state: { addresses: holds.get(t.toBase58()) ?? [] } },
          }),
        },
      }) as never
    const fresh = poolGroupPdas.groupChain(PROGRAM, GROUP, 9n)
    // the join table (the group, its registry, a fee mint) passed first: the new record still
    // goes to the table holding the chain records (setPoolGroupDefault is passed that one)
    const out = await recordTableFollowUps(
      chainOf2(
        new Map([
          [joinTable.toBase58(), [GROUP, key(96), key(97)]],
          [recordTable.toBase58(), [GROUP, ...records]],
        ]),
      ),
      [joinTable.toBase58(), recordTable.toBase58()],
      new Set([GROUP.toBase58(), ...records.map(String)]),
      [fresh],
      'why',
      GROUP.toBase58(),
    )
    assert.deepEqual(
      out.map((f) => [f.operation, inputOf(f, 'lookupTable')]),
      [['extendLookupTable', recordTable.toBase58()]],
    )
    // a group with no chain yet: its group-only table is its record table (gate 40 item 28)
    const first = await recordTableFollowUps(
      chainOf2(new Map([[joinTable.toBase58(), [GROUP, key(96)]]])),
      [joinTable.toBase58()],
      new Set([GROUP.toBase58()]),
      [fresh],
      'why',
      GROUP.toBase58(),
    )
    assert.deepEqual(
      first.map((f) => [f.operation, inputOf(f, 'lookupTable')]),
      [['extendLookupTable', joinTable.toBase58()]],
    )
  })

  it('gate 40 round 2 (F-7): an address one record table holds is never asked again; a new table only when every one is full', async () => {
    const records = Array.from({ length: 300 }, (_, i) =>
      poolGroupPdas.groupChain(PROGRAM, GROUP, BigInt(i + 1)),
    )
    const [a, b] = [key(92), key(93)]
    const tablesOf = (bHolds: PublicKey[]) =>
      ({
        connection: {
          getAddressLookupTable: async (t: PublicKey) => ({
            value: { state: { addresses: t.equals(a) ? records.slice(0, 256) : bHolds } },
          }),
        },
      }) as never
    const ask = (bHolds: PublicKey[], add: PublicKey[]) =>
      recordTableFollowUps(
        tablesOf(bHolds),
        [a.toBase58(), b.toBase58()],
        new Set(records.map(String)),
        add,
        'why',
      )
    // the new record is in b already: nothing (round 1 extended b again and asked a new table)
    assert.deepEqual(await ask([records[256]!, records[257]!], [records[257]!]), [])
    // b has room: one extension of b
    assert.deepEqual(
      (await ask([records[256]!], [records[258]!])).map((f) => [
        f.operation,
        inputOf(f, 'lookupTable'),
      ]),
      [['extendLookupTable', b.toBase58()]],
    )
    // both full: one new table
    assert.deepEqual(
      (await ask(records.slice(0, 256), [records[299]!])).map((f) => f.operation),
      ['createLookupTable'],
    )
  })

  it('B m-2: enable restates the one-window wait', async () => {
    const r = await POOL_GROUP_FENCE_OPERATIONS.setPoolGroupFence.generate(
      chainOf(fencedGroup({ fenced: false }), '2i-b2'),
      { ...base(OWNER), action: 'enable' },
    )
    assert.ok(r.warnings.some((w) => /never batch createSync and enable/.test(w)))
  })

  it('B nit 5: a truncated crank expects no GroupSyncCompleted', async () => {
    const accounts = fencedGroup({
      record: { syncedEpoch: 4, inherits: SECURITY },
      sync: { group: { active: true, epoch: 5, dirtyTypes: SECURITY } },
    })
    const crankOp = POOL_GROUP_FENCE_OPERATIONS.syncPoolGroupRecords
    const all = await crankOp.generate(chainOf(accounts, '2i-b2'), base(HOLDER))
    assert.deepEqual(all.expectedEvents, ['GroupSyncCompleted'])
    // 30 owed records: two pages without a table; one page sent leaves the session open
    const chains = Array.from({ length: 30 }, (_, i) => BigInt(i + 1))
    const many = fencedGroup({
      chains,
      sync: { group: { active: true, epoch: 5, dirtyTypes: SECURITY } },
    })
    for (const c of chains)
      put(
        many,
        poolGroupPdas.groupChain(PROGRAM, GROUP, c),
        groupChainData({ selector: c, fenced: true, syncedEpoch: 4, inherits: SECURITY }),
      )
    const one = await crankOp.generate(chainOf(many, '2i-b2'), { ...base(HOLDER), maxPages: 1 })
    assert.equal(one.pagesLeft, 1)
    assert.ok(!one.expectedEvents?.length)
  })
})

describe('decision 40-2: setPoolGroupFeeTokens back-fills the members fee vaults of newly listed tokens', () => {
  it('creates each missing vault at the Router vault_ata, idempotently, after the list; none for an existing one', async () => {
    const { TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } = await import('@solana/spl-token')
    const { POOL_GROUP_FEE_TOKEN_OPERATIONS } = await import('./operations/fee-tokens.ts')
    const { PublicKey: PK } = await import('@solana/web3.js')
    const accounts = groupAccounts({ inline: [['FEE_COLLECTOR_ROLE', [HOLDER]]] })
    const [kept, added] = [Keypair.generate().publicKey, Keypair.generate().publicKey]
    const mintData = Buffer.alloc(82)
    mintData[45] = 1
    for (const m of [kept, added])
      accounts.set(m.toBase58(), { data: mintData, owner: TOKEN_PROGRAM_ID })
    // the Router's `vault_ata` (ccip-common seed.rs:80-95): PDA[b"fee_vault", mint] of the pool
    const vaultOf = (mint: PublicKey, fee: PublicKey) =>
      getAssociatedTokenAddressSync(
        fee,
        PK.findProgramAddressSync([Buffer.from('fee_vault'), mint.toBuffer()], PROGRAM)[0],
        true,
        TOKEN_PROGRAM_ID,
      )
    // MINT2's vault in `added` exists already
    accounts.set(vaultOf(MINT2, added).toBase58(), {
      data: Buffer.alloc(165),
      owner: TOKEN_PROGRAM_ID,
    })
    const chain = chainOf(accounts, '2i-b3a')
    Object.assign(chain.connection, {
      getMinimumBalanceForRentExemption: async (n: number) => n * 7_000,
      getProgramAccounts: async () =>
        [MINT, MINT2].map((m) => ({
          pubkey: poolGroupPdas.groupMember(PROGRAM, m),
          account: {
            data: withMint(memberData({ refs: [0, 0, 0, 0, 0, 0], laneCount: 0 }), m),
            owner: PROGRAM,
            lamports: 1,
            executable: false,
          },
        })),
    })
    const r = await POOL_GROUP_FEE_TOKEN_OPERATIONS.setPoolGroupFeeTokens.generate(chain, {
      ...base(HOLDER),
      feeTokens: [kept.toBase58(), added.toBase58()],
    })
    const ixs = r.transactions.flatMap((t) => t.instructions)
    const set = ixs.findIndex((ix) => ix.programId.equals(PROGRAM))
    const creations = ixs.filter(
      (ix) => ix.programId.toBase58() === 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL',
    )
    // no registry yet: both tokens are new; MINT lacks both vaults, MINT2 lacks `kept` only
    const want = [vaultOf(MINT, kept), vaultOf(MINT, added), vaultOf(MINT2, kept)].map(String)
    assert.deepEqual(creations.map((ix) => ix.keys[1]!.pubkey.toBase58()).sort(), want.sort())
    // idempotent (CreateIdempotent = 1), after the list
    assert.ok(creations.every((ix) => ix.data.length === 1 && ix.data[0] === 1))
    assert.ok(creations.every((ix) => ixs.indexOf(ix) > set))
    assert.deepEqual(r.vaultsCreated.map((v) => v.vault).sort(), want.sort())
  })
})
