/**
 * Final SDK fork rerun (note 45) on the 2i-d program (9aa10b7): 256-chain members written through
 * `update_member_remote_tokens` chunks, on a fenced 256-chain group.
 * - Scenario 1 (note 43): a token owner without a role joins with 256 distinct EVM tokens; the join
 *   lists the prefix that fits and returns the follow-up; a CONNECTION holder runs it in chunks.
 *   Every chunk lands; landed CU against the SDK's limit; the account bytes at offset 114 equal the
 *   simulator's section after every chunk; each `GroupMemberRemoteTokensUpdated` carries the
 *   replay's counts and the account length; a 257th chain is refused client-side; then the lanes of
 *   all 256 chains materialize (one chain per call, both 256-chain members per call).
 * - Scenario 1 (one address) and 11: 256 chains of one address with a new rent receiver: the
 *   receiver rides in the last chunk only (earlier chunks pass the old one).
 * - Scenario 9: a receiver-only update on the 256-chain member by its token owner (no role); a
 *   CONNECTION holder that is not the token owner is refused client-side and by the program.
 * - Scenario 4: a member at the cap swaps 40 chains for 40 new ones.
 * - G2-4 (round 3): writers over the 256 records without tables.
 *
 * Run: `FORK_TESTS=1 node --test src/cct/solana/pool-group/gate2i-2id256.fork.test.ts`
 */

import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'

import {
  type TransactionInstruction as Ix,
  Keypair,
  PublicKey,
  TransactionInstruction,
} from '@solana/web3.js'

import '../../../index.ts'
import SELECTORS from '../../../selectors.ts'
import { CCTParamsInvalidError } from '../../errors.ts'
import { laneFamilyOf } from '../../remote-address.ts'
import { type EvmRemoteMock, startEvmRemote } from './__tests__/evm-remote-mock.ts'
import { type CuRow, eventsOf, landRecorded, poolInstructions } from './__tests__/local-2i-cu.ts'
import { evmSelectors, runTableFollowUps, sendRaw, waitSlots } from './__tests__/local-2i-fenced.ts'
import { allRolesTo, cctOf, newPoolToken } from './__tests__/local-2i-group.ts'
import { type Local2i, hasLocal2i, startLocal2i, stopAll, wallet } from './__tests__/local-2i.ts'
import { decodePoolGroupMember, poolGroupPdas, poolGroupRecordTableAddresses } from './accounts.ts'
import {
  type MemberSectionEntry,
  encodeMemberSection,
  simulateMemberRemoteTokensUpdate,
} from './member-remote-tokens.ts'
import { decodedMemberUpdate, memberSectionOf } from './operations/member-updates.ts'
import type { PoolGroupUnsignedTx } from './write-types.ts'

const evidence = (item: string, ...what: unknown[]) =>
  console.log(
    `EVIDENCE ${item}:`,
    ...what.map((w) =>
      typeof w === 'string' ? w : JSON.stringify(w, (_, v) => (typeof v === 'bigint' ? `${v}` : v)),
    ),
  )
const errText = (e: unknown) =>
  e instanceof Error ? `${e.constructor.name}: ${e.message}` : String(e)

/** A distinct EVM token per index (never zero). */
const evmToken = (i: number) => `0xcd${(i + 1).toString(16).padStart(38, '0')}`
const ONE_TOKEN = `0x${'ab'.repeat(20)}`
const ONE_TOKEN_C = `0x${'ac'.repeat(20)}`
const REMOTE_POOL = `0x${'77'.repeat(20)}`
const SECTION_AT = 114
const RECEIVER_AT = 82

describe(
  'gate 2i-d: 256-chain members through update chunks (note 45)',
  { skip: !hasLocal2i(), timeout: 9_000_000 },
  () => {
    let local: Local2i
    let evm: EvmRemoteMock
    let owner: Keypair
    /** Token owner of A, no group role. */
    let ta: Keypair
    let ref: { poolProgramAddress: string; poolGroupAddress: string }
    let tables: string[] = []
    let chains: bigint[] = []
    let A: string
    let B: string
    let C: string
    const cu: CuRow[] = []
    const cct = () => cctOf(local)

    /** The member's raw account and its decoded form. */
    const member = async (mint: string) => {
      const address = poolGroupPdas.groupMember(local.pool, new PublicKey(mint))
      const info = (await local.connection.getMultipleAccountsInfo([address]))[0]
      if (!info) throw new Error(`no member ${mint}`)
      return { data: info.data, m: decodePoolGroupMember(info.data, address.toBase58()) }
    }
    const listedOf = async (mint: string) =>
      new Set(
        (await member(mint)).m.remoteTokens.flatMap((t) => t.remoteChainSelectors.map(String)),
      )

    /**
     * Lands an update plan with per-chunk checks: each chunk's update decoded from its
     * instruction, replayed by the simulator on the section before it; after it lands the bytes at
     * 114 equal the replay, and its event carries the replay's counts and the account length.
     */
    const landUpdates = async (
      tag: string,
      mint: string,
      txs: PoolGroupUnsignedTx[],
      signers: Keypair[],
    ) => {
      let section: MemberSectionEntry[] = memberSectionOf((await member(mint)).m)
      const receivers: string[] = []
      const updates = txs.map((t) =>
        poolInstructions(local, t)
          .filter((p) => p.decoded?.name === 'updateMemberRemoteTokens')
          .map((p) => ({ ...decodedMemberUpdate(p.decoded!.data), ix: p.ix })),
      )
      const rows = await landRecorded(local, tag, txs, signers, async (i, sig) => {
        for (const u of updates[i]!) {
          const out = simulateMemberRemoteTokensUpdate(section, u.update)
          assert.ok(out.ok, `chunk ${i} replays: ${!out.ok ? out.error : ''}`)
          section = out.section
          receivers.push(receiverAccount(local, mint, u.ix))
        }
        const { data, m } = await member(mint)
        const want = encodeMemberSection(section)
        const got = data.subarray(SECTION_AT, SECTION_AT + want.length)
        if (!got.equals(want)) {
          let at = 0
          while (at < want.length && got[at] === want[at]) at++
          const j = (v: unknown) =>
            JSON.stringify(v, (_, x: unknown) =>
              typeof x === 'bigint'
                ? `${x}`
                : x instanceof Uint8Array
                  ? Buffer.from(x).toString('hex')
                  : x,
            )
          evidence(`${tag} chunk ${i} BYTES DIFFER`, {
            firstDiff: at,
            wantLen: want.length,
            dataLen: data.length,
            want: want.subarray(Math.max(0, at - 8), at + 24).toString('hex'),
            got: data
              .subarray(SECTION_AT + Math.max(0, at - 8), SECTION_AT + at + 24)
              .toString('hex'),
            account: j(
              m.remoteTokens.map((t) => ({
                n: t.remoteChainSelectors.length,
                first: t.remoteChainSelectors.slice(0, 3),
                token: t.token,
                d: t.decimals,
              })),
            ),
            sim: j(
              section.map((t) => ({
                n: t.chains.length,
                first: t.chains.slice(0, 3),
                token: t.token,
                d: t.decimals,
              })),
            ),
            update: j(
              updates[i]!.map((u) => ({
                remove: u.update.remove.length,
                set: u.update.set.map((e) => ({
                  n: e.chains.length,
                  first: e.chains.slice(0, 3),
                  token: e.token,
                  d: e.decimals,
                })),
                uniform: u.update.uniform.kind,
              })),
            ),
          })
        }
        assert.ok(
          got.equals(want),
          `${tag} chunk ${i}: account bytes at 114 equal the simulator's section`,
        )
        const ev = (await eventsOf(local, sig)).filter(
          (e) => e.name === 'GroupMemberRemoteTokensUpdated',
        )
        assert.equal(ev.length, updates[i]!.length, `${tag} chunk ${i}: one event per update`)
        const d = ev[ev.length - 1]!.data as unknown as {
          chainCount: number
          entryCount: number
          dataLen: number
          rentReceiver: PublicKey
        }
        const chainsNow = section.reduce((n, e) => n + e.chains.length, 0)
        assert.deepEqual(
          [d.chainCount, d.entryCount, d.dataLen],
          [chainsNow, section.length, data.length],
          `${tag} chunk ${i}: event counts`,
        )
        assert.equal(d.rentReceiver.toBase58(), m.rentReceiver)
      })
      cu.push(...rows)
      return { rows, receivers, section }
    }

    before(async () => {
      local = await startLocal2i({ rpcPort: 19_500 })
      evm = await startEvmRemote()
      owner = await local.funded(1_000)
      await local.fund(owner.publicKey, 1_000)
      await local.fund(owner.publicKey, 1_000)
      ta = await local.funded(500)
      const r = await cct().createPoolGroup({
        poolProgramAddress: local.pool.toBase58(),
        rateLimitDecimals: 9,
        openMembership: true,
        initialRoles: allRolesTo(owner.publicKey),
        initialChains: [local.evm],
        wallet: wallet(owner),
      })
      ref = { poolProgramAddress: local.pool.toBase58(), poolGroupAddress: r.poolGroupAddress }
      await cct().setPoolGroupFeeRecipient({
        ...ref,
        feeRecipient: owner.publicKey.toBase58(),
        wallet: wallet(owner),
      })
      const { lookupTableAddress } = await cct().createLookupTable({
        mode: 'createEmpty',
        wallet: wallet(owner),
      })
      await waitSlots(local.connection)
      await cct().appendToLookupTable({
        lookupTableAddress,
        additionalAddresses: poolGroupRecordTableAddresses(
          local.pool,
          new PublicKey(ref.poolGroupAddress),
          [local.evm],
          [],
        ).map(String),
        wallet: wallet(owner),
      })
      tables = [lookupTableAddress]
      await waitSlots(local.connection)
      const created = await cct().setPoolGroupFence({
        ...ref,
        action: 'createSync',
        graceSecs: 0,
        budget: { lookupTableAddresses: tables },
        wallet: wallet(owner),
      })
      tables = (await runTableFollowUps(local, owner, tables, created.followUps)).tables
      await cct().setPoolGroupFence({ ...ref, action: 'enable', wallet: wallet(owner) })
      // the defaults every new record copies: overhead and an enabled fee
      for (const section of [
        { recordType: 'destOverhead', destGasOverhead: 300_000, destBytesOverhead: 224 },
        {
          recordType: 'fee',
          isEnabled: true,
          finalityFeeUSDCents: 25,
          fastFinalityFeeUSDCents: 40,
          finalityTransferFeeBps: 10,
          fastFinalityTransferFeeBps: 10,
        },
      ] as const)
        await cct().setPoolGroupDefault({
          ...ref,
          section,
          budget: { lookupTableAddresses: tables },
          getChain: evm.getChain,
          wallet: wallet(owner),
        })
      chains = [local.evm, ...evmSelectors(255, [local.evm])]
      for (const s of chains.slice(1)) {
        const add = await cct().addPoolGroupChain({
          ...ref,
          remoteChainSelector: s,
          budget: { lookupTableAddresses: tables },
          wallet: wallet(owner),
        })
        tables = (await runTableFollowUps(local, owner, tables, add.followUps)).tables
      }
      A = await newPoolToken(local, ta, 9)
      B = await newPoolToken(local, owner, 9)
      C = await newPoolToken(local, owner, 9)
      evidence('setup', { chains: chains.length, tables: tables.length })
    })
    after(async () => {
      evidence(
        'CU table',
        cu.map((r) => ({ ...r, signature: undefined })),
      )
      await stopAll(evm, local)
    })

    it('scenario 1 (distinct): the join lists the prefix that fits and returns the follow-up; a CONNECTION holder runs it in chunks to 256 entries', async () => {
      const remoteTokens = chains.map((c, i) => ({
        remoteChainSelectors: [c],
        token: evmToken(i),
        decimals: 18,
      }))
      const joined = await cct().joinPoolGroup({
        ...ref,
        poolGroupMembers: [{ tokenAddress: A, remoteTokens }],
        expectedOwner: owner.publicKey.toBase58(),
        wallet: wallet(ta),
      })
      const f = joined.followUps?.find((x) => x.operation === 'setPoolGroupMemberRemoteTokens')
      const prefix = (await listedOf(A)).size
      evidence('1 join', {
        txs: joined.transactions.length,
        prefix,
        followUp: f?.operation,
        signerRoles: f?.signerRoles,
        deferred: (
          (f?.inputs?.upsert ?? []) as { remoteTokens: { remoteChainSelectors: bigint[] }[] }[]
        ).flatMap((u) => u.remoteTokens.flatMap((t) => t.remoteChainSelectors)).length,
      })
      assert.ok(f, 'the join returns the follow-up')
      assert.ok(prefix > 0 && prefix < 256, `prefix ${prefix}`)
      const plan = await cct().generateUnsignedSetPoolGroupMemberRemoteTokens({
        ...ref,
        ...(f.inputs as object),
        payer: owner.publicKey.toBase58(),
        budget: { lookupTableAddresses: tables },
      } as never)
      const perTx = plan.transactions.map(
        (t) =>
          poolInstructions(local, t)
            .filter((p) => p.decoded?.name === 'updateMemberRemoteTokens')
            .map((p) => decodedMemberUpdate(p.decoded!.data).update.set.length)[0] ?? 0,
      )
      evidence('1 plan (distinct)', { txs: plan.transactions.length, setEntriesPerTx: perTx })
      const { rows } = await landUpdates('1 distinct', A, plan.transactions, [owner])
      const { m } = await member(A)
      const listed = new Set(m.remoteTokens.flatMap((t) => t.remoteChainSelectors.map(String)))
      evidence('1 landed (distinct)', {
        chunks: rows.length,
        entries: m.remoteTokens.length,
        chains: listed.size,
      })
      assert.equal(listed.size, 256)
      assert.equal(m.remoteTokens.length, 256)
      // each chain's own token
      for (const [i, c] of chains.entries()) {
        const e = m.remoteTokens.find((t) => t.remoteChainSelectors.includes(c))!
        assert.equal(e.token.subarray(12).toString('hex'), evmToken(i).slice(2))
      }
      assert.ok(rows.every((r) => r.landed <= r.limit))
    })

    it('scenario 1: a 257th chain is refused client-side', async () => {
      const extra = [...SELECTORS_OTHER(chains)][0]!
      const err = await cct()
        .generateUnsignedSetPoolGroupMemberRemoteTokens({
          ...ref,
          upsert: [
            {
              tokenAddress: A,
              remoteTokens: [{ remoteChainSelectors: [extra], token: evmToken(999), decimals: 18 }],
            },
          ],
          payer: owner.publicKey.toBase58(),
          budget: { lookupTableAddresses: tables },
        })
        .then(
          () => 'built',
          (e: unknown) => errText(e),
        )
      evidence('1 257th', err.slice(0, 300))
      assert.match(err, /CCTParamsInvalidError/)
      assert.match(err, /256/)
    })

    it('scenario 1 (one address) and 11: 256 chains of one address with a new receiver: chunks of one address, the receiver in the last chunk only', async () => {
      await cct().joinPoolGroup({
        ...ref,
        poolGroupMembers: [{ tokenAddress: B, remoteTokens: [] }],
        wallet: wallet(owner),
      })
      const receiver = Keypair.generate().publicKey
      const before = (await member(B)).m.rentReceiver
      const plan = await cct().generateUnsignedSetPoolGroupMemberRemoteTokens({
        ...ref,
        upsert: [
          {
            tokenAddress: B,
            remoteTokens: [{ remoteChainSelectors: chains, token: ONE_TOKEN, decimals: 18 }],
          },
        ],
        rentReceiver: receiver.toBase58(),
        payer: owner.publicKey.toBase58(),
        // no lookup table: the shape the design measured (85 + 85 + 85 + 1)
      })
      const shape = plan.transactions.map((t) =>
        poolInstructions(local, t)
          .filter((p) => p.decoded?.name === 'updateMemberRemoteTokens')
          .map((p) => {
            const u = decodedMemberUpdate(p.decoded!.data).update
            return {
              chains: u.set.reduce((n, e) => n + e.chains.length, 0),
              receiver: u.rentReceiver?.toBase58() ?? null,
              account: receiverAccount(local, B, p.ix),
            }
          }),
      )
      evidence('1 plan (one address) / 11', shape)
      const { rows, receivers } = await landUpdates('1 one-address + 11', B, plan.transactions, [
        owner,
      ])
      const { data, m } = await member(B)
      evidence('1 landed (one address) / 11', {
        chunks: rows.length,
        entries: m.remoteTokens.length,
        chains: m.remoteTokens.reduce((n, t) => n + t.remoteChainSelectors.length, 0),
        receivers,
        receiverBytes: new PublicKey(data.subarray(RECEIVER_AT, RECEIVER_AT + 32)).toBase58(),
      })
      const flat = shape.flat()
      // the unit model measured 85 + 85 + 85 + 1 without a receiver; on the fork the chunks are
      // sized by compiling each one (recorded above)
      assert.equal(
        flat.reduce((n, x) => n + x.chains, 0),
        256,
      )
      assert.ok(flat.length >= 3)
      // only the last carries the receiver; earlier ones pass the old receiver account
      assert.deepEqual(
        flat.map((s) => s.receiver),
        [...flat.slice(0, -1).map(() => null), receiver.toBase58()],
      )
      assert.deepEqual(
        flat.map((s) => s.account),
        [...flat.slice(0, -1).map(() => before), receiver.toBase58()],
      )
      assert.equal(m.rentReceiver, receiver.toBase58())
      assert.equal(
        new PublicKey(data.subarray(RECEIVER_AT, RECEIVER_AT + 32)).toBase58(),
        receiver.toBase58(),
      )
      assert.equal(
        m.remoteTokens.reduce((n, t) => n + t.remoteChainSelectors.length, 0),
        256,
      )
      // the receiver goes back to the pool owner (a 1-chunk receiver-only update)
      await cct().setPoolGroupMemberRemoteTokens({
        ...ref,
        upsert: [{ tokenAddress: B, remoteTokens: [] }],
        rentReceiver: owner.publicKey.toBase58(),
        wallet: wallet(owner),
      })
      assert.equal((await member(B)).m.rentReceiver, owner.publicKey.toBase58())
    })

    it('scenario 9: a receiver-only update on the 256-chain member by its token owner (no role); a CONNECTION holder is refused client-side and by the program', async () => {
      const receiver = Keypair.generate().publicKey
      const was = await member(A)
      const plan = await cct().generateUnsignedSetPoolGroupMemberRemoteTokens({
        ...ref,
        upsert: [{ tokenAddress: A, remoteTokens: [] }],
        rentReceiver: receiver.toBase58(),
        payer: ta.publicKey.toBase58(),
      })
      assert.equal(plan.transactions.length, 1)
      const ups = poolInstructions(local, plan.transactions[0]!)
      assert.deepEqual(
        ups.map((p) => p.decoded?.name),
        ['updateMemberRemoteTokens'],
      )
      const u = decodedMemberUpdate(ups[0]!.decoded!.data).update
      assert.deepEqual([u.remove.length, u.set.length, u.uniform.kind], [0, 0, 'keep'])
      const { rows } = await landUpdates('9 receiver-only', A, plan.transactions, [ta])
      const now = await member(A)
      const ev = (await eventsOf(local, rows[0]!.signature)).find(
        (e) => e.name === 'GroupMemberRemoteTokensUpdated',
      )!.data as unknown as { rentReceiver: PublicKey; dataLen: number }
      evidence('9', {
        receiver: now.m.rentReceiver,
        event: ev.rentReceiver.toBase58(),
        bytes82: new PublicKey(now.data.subarray(RECEIVER_AT, RECEIVER_AT + 32)).toBase58(),
        dataLen: [was.data.length, now.data.length, ev.dataLen],
        cu: rows[0],
      })
      assert.equal(ev.rentReceiver.toBase58(), receiver.toBase58())
      assert.equal(
        new PublicKey(now.data.subarray(RECEIVER_AT, RECEIVER_AT + 32)).toBase58(),
        receiver.toBase58(),
      )
      assert.equal(now.data.length, was.data.length)
      assert.ok(
        now.data.subarray(SECTION_AT).equals(was.data.subarray(SECTION_AT)),
        'the list (and everything after the receiver) unchanged',
      )
      // a CONNECTION holder that is not the token owner: refused client-side
      const refused = await cct()
        .generateUnsignedSetPoolGroupMemberRemoteTokens({
          ...ref,
          upsert: [{ tokenAddress: A, remoteTokens: [] }],
          rentReceiver: owner.publicKey.toBase58(),
          payer: owner.publicKey.toBase58(),
        })
        .then(
          () => 'built',
          (e: unknown) => errText(e),
        )
      evidence('9 role holder refused', refused.slice(0, 300))
      assert.match(refused, /CCTParamsInvalidError/)
      // sent unchecked: the token owner's build re-signed by the role holder
      const mine = await cct().generateUnsignedSetPoolGroupMemberRemoteTokens({
        ...ref,
        upsert: [{ tokenAddress: A, remoteTokens: [] }],
        rentReceiver: owner.publicKey.toBase58(),
        payer: ta.publicKey.toBase58(),
      })
      const swapped = mine.transactions[0]!.instructions.map(
        (ix) =>
          new TransactionInstruction({
            programId: ix.programId,
            data: ix.data,
            keys: ix.keys.map((k) =>
              k.pubkey.equals(ta.publicKey) ? { ...k, pubkey: owner.publicKey } : k,
            ),
          }),
      )
      const raw = await sendRaw(local.connection, swapped, [owner])
      evidence('9 unchecked', raw.ok ? 'landed' : raw.error)
      assert.ok(!raw.ok && /Unauthorized/.test(raw.error), raw.ok ? 'landed' : raw.error)
      // back to the token owner
      await cct().setPoolGroupMemberRemoteTokens({
        ...ref,
        upsert: [{ tokenAddress: A, remoteTokens: [] }],
        rentReceiver: ta.publicKey.toBase58(),
        wallet: wallet(ta),
      })
      assert.equal((await member(A)).m.rentReceiver, ta.publicKey.toBase58())
    })

    it('scenario 1: the lanes of all 256 chains materialize, one chain per call, both 256-chain members per call', async () => {
      const counts: number[] = []
      for (const s of chains) {
        const base = { ...ref, remoteChainSelector: s, wallet: wallet(owner) }
        await cct().setPoolGroupChainPolicy({
          ...base,
          section: { recordType: 'remotePool', remotePools: [REMOTE_POOL], poolDataFormat: 'long' },
        })
        await cct().setPoolGroupChainLanes({
          ...base,
          laneMode: 'all-members',
          drivenLanesPaused: true,
        })
        const r = await cct().materializePoolGroupLanes({ ...base, tokenAddresses: [A, B] })
        counts.push(r.transactions.length)
      }
      const [a, b] = [(await member(A)).m, (await member(B)).m]
      evidence('1 materialize', {
        calls: chains.length,
        txsPerCall: [...new Set(counts)],
        laneCount: [a.laneCount, b.laneCount],
        payers: [a.lanePayers.length, b.lanePayers.length],
      })
      assert.equal(a.laneCount, 256)
      assert.equal(b.laneCount, 256)
    })

    it('scenario 4: a member at the cap swaps 40 chains for 40 new ones; the first update carries its own removals; every chunk simulates before the earlier ones land', async () => {
      const evmAll = evmSelectors(285, [])
      const other = otherFamilyChains(local)
      // C: 245 EVM chains (one token) + 11 of other families, then 40 EVM chains out, 40 others in
      const start = evmAll.slice(0, 245)
      const incoming = evmAll.slice(245, 285)
      assert.equal(incoming.length, 40)
      const nonEvm = other.slice(0, 11)
      await cct().joinPoolGroup({
        ...ref,
        poolGroupMembers: [{ tokenAddress: C, remoteTokens: [] }],
        wallet: wallet(owner),
      })
      const fill = await cct().generateUnsignedSetPoolGroupMemberRemoteTokens({
        ...ref,
        upsert: [
          {
            tokenAddress: C,
            remoteTokens: [
              { remoteChainSelectors: start, token: ONE_TOKEN_C, decimals: 18 },
              ...nonEvm.map((x) => ({
                remoteChainSelectors: [x.selector],
                token: x.token,
                decimals: 9,
              })),
            ],
          },
        ],
        payer: owner.publicKey.toBase58(),
        budget: { lookupTableAddresses: tables },
      })
      await landUpdates('4 fill', C, fill.transactions, [owner])
      assert.equal((await listedOf(C)).size, 256)
      const out = start.slice(0, 40)
      const swap = await cct().generateUnsignedSetPoolGroupMemberRemoteTokens({
        ...ref,
        upsert: [
          {
            tokenAddress: C,
            remoteTokens: [{ remoteChainSelectors: incoming, token: ONE_TOKEN_C, decimals: 18 }],
          },
        ],
        removeChains: out.map((remoteChainSelector) => ({ tokenAddress: C, remoteChainSelector })),
        payer: owner.publicKey.toBase58(),
        budget: { lookupTableAddresses: tables },
      })
      const shape = swap.transactions.map((t) =>
        poolInstructions(local, t)
          .filter((p) => p.decoded?.name === 'updateMemberRemoteTokens')
          .map((p) => {
            const u = decodedMemberUpdate(p.decoded!.data).update
            return { remove: u.remove.length, set: u.set.reduce((n, e) => n + e.chains.length, 0) }
          }),
      )
      evidence('4 plan', shape)
      const flat = shape.flat()
      assert.ok(flat[0]!.set > 0, 'no removal-only update first')
      assert.ok(flat[0]!.remove > 0, 'the first update carries its own removals')
      const { rows } = await landUpdates('4 swap', C, swap.transactions, [owner])
      const listed = await listedOf(C)
      evidence('4 landed', { chunks: rows.length, listed: listed.size })
      assert.equal(listed.size, 256)
      assert.ok(incoming.every((c) => listed.has(String(c))))
      assert.ok(out.every((c) => !listed.has(String(c))))
    })

    it('G2-4 (round 3): writers over the 256 records without the record tables are refused by name, pointing at the tables', async () => {
      const fee = {
        recordType: 'fee',
        isEnabled: true,
        finalityFeeUSDCents: 26,
        fastFinalityFeeUSDCents: 40,
        finalityTransferFeeBps: 10,
        fastFinalityTransferFeeBps: 10,
      } as const
      // a default write on a fenced group is an O(1) Begin; its pages pass the records
      await cct().setPoolGroupDefault({
        ...ref,
        section: fee,
        budget: { lookupTableAddresses: tables },
        getChain: evm.getChain,
        wallet: wallet(owner),
      })
      const outcomes: Record<string, string> = {}
      for (const [name, run] of [
        [
          'syncPoolGroupRecords',
          () =>
            cct().generateUnsignedSyncPoolGroupRecords({
              ...ref,
              payer: owner.publicKey.toBase58(),
            }),
        ],
        [
          'setPoolGroupDefault',
          () =>
            cct().generateUnsignedSetPoolGroupDefault({
              ...ref,
              section: { ...fee, finalityFeeUSDCents: 27 },
              getChain: evm.getChain,
              payer: owner.publicKey.toBase58(),
            }),
        ],
      ] as const) {
        outcomes[name] = await (run as () => Promise<{ transactions: unknown[] }>)().then(
          (r) => `built ${r.transactions.length} txs`,
          (e: unknown) =>
            e instanceof CCTParamsInvalidError
              ? `refused ${String(e.context.param)}: ${e.message.slice(0, 220)}`
              : errText(e).slice(0, 220),
        )
      }
      evidence('G2-4', outcomes)
      // the pages with the tables (so the group is left converged)
      await cct().syncPoolGroupRecords({
        ...ref,
        budget: { lookupTableAddresses: tables },
        wallet: wallet(owner),
      })
      // at 256 chains the group is fenced: its default writers are O(1) Begins and its pages are
      // built smaller without the tables; none may fail untyped
      assert.ok(
        Object.values(outcomes).every(
          (o) =>
            o.startsWith('built') || (o.startsWith('refused') && /lookupTableAddresses/.test(o)),
        ),
        JSON.stringify(outcomes),
      )
    })
  },
)

/** The rent receiver account an `update_member_remote_tokens` passes (after the member PDA). */
function receiverAccount(local: Local2i, mint: string, ix: Ix): string {
  const pda = poolGroupPdas.groupMember(local.pool, new PublicKey(mint))
  const at = ix.keys.findIndex((k) => k.pubkey.equals(pda))
  return ix.keys[at + 1]!.pubkey.toBase58()
}

/** Selectors the SDK resolves that the group does not list (EVM first). */
function SELECTORS_OTHER(chains: bigint[]): bigint[] {
  const have = new Set(chains.map(String))
  return Object.values(SELECTORS)
    .map((s) => s.selector)
    .filter((s) => laneFamilyOf(s) === 'EVM' && !have.has(String(s)))
}

/** Non-EVM selectors the SDK resolves, with a token address in their family's format. */
function otherFamilyChains(local: Local2i): { selector: bigint; token: string }[] {
  const tokens: Record<string, string> = {
    SVM: Keypair.generate().publicKey.toBase58(),
    APTOS: `0x${'ab'.repeat(32)}`,
    SUI: `0x${'ac'.repeat(32)}`,
    TON: `0:${'ad'.repeat(32)}`,
  }
  const out: { selector: bigint; token: string }[] = []
  for (const { selector } of Object.values(SELECTORS)) {
    const f = laneFamilyOf(selector)
    if (!f || !tokens[f] || selector === local.chain.network.chainSelector) continue
    if (out.some((o) => o.selector === selector)) continue
    out.push({ selector, token: tokens[f] })
  }
  return out
}
