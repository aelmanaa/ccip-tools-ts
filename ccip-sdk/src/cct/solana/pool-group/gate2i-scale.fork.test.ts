/**
 * 2i release gate (note 40), items 43 and F-14: the member CCV sync of a member at the largest
 * member list one transaction can write (CHAINS below; the 256-chain list cannot be written). A
 * fenced group grows to CHAINS chains (the SDK's record-table follow-ups), every record inherits a
 * default FEE overhead and gets its CONNECTION pools, one member lists every chain and has a driven
 * lane (paused) on each; each chain record carries one of seven chain-specific maximal sets
 * (default + 7 verifiers, both directions) and the group default is maximal too, so the member's
 * section holds 8 maximal sets and CHAINS entries. Item 43: the first sync packs and lands with no
 * `MintCcvBatchTooLarge`, CU per transaction recorded. F-14: a crank on the full section (one chain
 * refreshed, then the whole member) lands.
 *
 * Run: `FORK_TESTS=1 node --test src/cct/solana/pool-group/gate2i-scale.fork.test.ts`
 */

import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'

import { type Keypair, PublicKey } from '@solana/web3.js'

import '../../../index.ts'
import { CCTParamsInvalidError } from '../../errors.ts'
import { type EvmRemoteMock, startEvmRemote } from './__tests__/evm-remote-mock.ts'
import { DEFAULT, ccvGroup, mintSection } from './__tests__/local-2i-ccv.ts'
import { evmSelectors, runTableFollowUps, waitSlots } from './__tests__/local-2i-fenced.ts'
import { cctOf } from './__tests__/local-2i-group.ts'
import { type Local2i, hasLocal2i, startLocal2i, stopAll, wallet } from './__tests__/local-2i.ts'
import { poolGroupRecordTableAddresses } from './accounts.ts'
import type { PoolGroupSectionUpdate } from './write-types.ts'

const evidence = (item: string, ...what: unknown[]) =>
  console.log(
    `EVIDENCE ${item}:`,
    ...what.map((w) =>
      typeof w === 'string' ? w : JSON.stringify(w, (_, v) => (typeof v === 'bigint' ? `${v}` : v)),
    ),
  )

/**
 * The chains of the member: the most one `set_member_remote_tokens` carries (the whole list is
 * instruction data, 8 bytes a chain, replaced at once: about 110 chains fit the 1,232-byte packet,
 * so the 256-chain member list the state allows cannot be written; see note 40 round 2).
 */
const CHAINS = 100

const key = (n: number) => new PublicKey(Buffer.alloc(32, n)).toBase58()
/** A maximal list: the defaults and seven verifiers (8 entries), distinct per `set`. */
const maxList = (set: number) => [
  DEFAULT,
  ...Array.from({ length: 7 }, (_, i) => key(10 + set * 8 + i)),
]

describe(
  'gate 2i: member CCV sync at the largest member list (items 43, F-14)',
  { skip: !hasLocal2i(), timeout: 7_200_000 },
  () => {
    let local: Local2i
    let evm: EvmRemoteMock
    let owner: Keypair
    let ref: { poolProgramAddress: string; poolGroupAddress: string }
    let mint: string
    let tables: string[] = []
    let chains: bigint[] = []

    before(async () => {
      local = await startLocal2i({ rpcPort: 19_400 })
      evm = await startEvmRemote()
      owner = await local.funded(1_000)
      await local.fund(owner.publicKey, 1_000)
      const g = await ccvGroup(local, evm, { members: 1, owner })
      ref = g.group
      mint = g.mints[0]!
      const cct = cctOf(local)
      const { lookupTableAddress } = await cct.createLookupTable({
        mode: 'createEmpty',
        wallet: wallet(owner),
      })
      await waitSlots(local.connection)
      await cct.appendToLookupTable({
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
      const created = await cct.setPoolGroupFence({
        ...ref,
        action: 'createSync',
        graceSecs: 0,
        budget: { lookupTableAddresses: tables },
        wallet: wallet(owner),
      })
      tables = (await runTableFollowUps(local, owner, tables, created.followUps)).tables
      await cct.setPoolGroupFence({ ...ref, action: 'enable', wallet: wallet(owner) })
      // the defaults every new record copies: CONNECTION pools, FEE, overhead, a maximal SECURITY
      const remotePool = g.remotes[0]!.remotePool
      const sections: PoolGroupSectionUpdate[] = [
        { recordType: 'destOverhead', destGasOverhead: 300_000, destBytesOverhead: 224 },
        {
          recordType: 'fee',
          isEnabled: true,
          finalityFeeUSDCents: 25,
          fastFinalityFeeUSDCents: 40,
          finalityTransferFeeBps: 10,
          fastFinalityTransferFeeBps: 10,
        },
      ]
      for (const section of sections)
        await cct.setPoolGroupDefault({
          ...ref,
          section,
          budget: { lookupTableAddresses: tables },
          getChain: evm.getChain,
          wallet: wallet(owner),
        })
      chains = [local.evm, ...evmSelectors(CHAINS - 1, [local.evm])]
      for (const s of chains.slice(1)) {
        const r = await cct.addPoolGroupChain({
          ...ref,
          remoteChainSelector: s,
          budget: { lookupTableAddresses: tables },
          wallet: wallet(owner),
        })
        tables = (await runTableFollowUps(local, owner, tables, r.followUps)).tables
      }
      await cct
        .syncPoolGroupRecords({
          ...ref,
          budget: { lookupTableAddresses: tables },
          wallet: wallet(owner),
        })
        .catch(() => undefined)
      const upsert = () =>
        cct.setPoolGroupMemberRemoteTokens({
          ...ref,
          upsert: [
            {
              tokenAddress: mint,
              remoteTokens: [
                { remoteChainSelectors: chains, token: g.remotes[0]!.remoteToken, decimals: 18 },
              ],
            },
          ],
          budget: { lookupTableAddresses: tables },
          wallet: wallet(owner),
        })
      // the member's accounts go in a table when the list needs the room (the SDK names them)
      await upsert().catch(async (e: unknown) => {
        if (
          !(e instanceof CCTParamsInvalidError) ||
          e.context.param !== 'budget.lookupTableAddresses'
        )
          throw e
        const t = await runTableFollowUps(local, owner, tables, [
          {
            operation: 'createLookupTable',
            reason: 'the member accounts',
            inputs: { addresses: e.context.missingAddresses as string[] },
          },
        ])
        tables = t.tables
        return upsert()
      })
      // a driven lane on every other chain, paused; one chain-specific maximal set per record
      for (const [i, s] of chains.entries()) {
        if (i > 0) {
          const base = { ...ref, remoteChainSelector: s, wallet: wallet(owner) }
          // CONNECTION pools have no default: each record's own
          await cct.setPoolGroupChainPolicy({
            ...base,
            section: {
              recordType: 'remotePool',
              remotePools: [remotePool],
              poolDataFormat: 'long',
            },
          })
          await cct.setPoolGroupChainLanes({
            ...base,
            laneMode: 'all-members',
            drivenLanesPaused: true,
          })
          await cct.materializePoolGroupLanes({ ...base, tokenAddresses: [mint] })
        }
        await cct.activatePoolGroupCCVsNow({
          ...ref,
          remoteChainSelector: s,
          outbound: maxList(i % 7),
          inbound: maxList(i % 7),
          confirmCCVChanges: [{ tokenAddress: mint, remoteChainSelector: s }],
          wallet: wallet(owner),
        })
      }
      // the group default maximal too (the eighth set): a paged Begin, cranked
      await cct.activatePoolGroupCCVsNow({
        ...ref,
        outbound: maxList(7),
        inbound: maxList(7),
        confirmCCVChanges: [{ tokenAddress: mint, remoteChainSelector: local.evm }],
        wallet: wallet(owner),
      })
      await cct.syncPoolGroupRecords({
        ...ref,
        budget: { lookupTableAddresses: tables },
        wallet: wallet(owner),
      })
    })
    after(async () => {
      await stopAll(evm, local)
    })

    it('43: the first sync of a member at 100 entries packs and lands without MintCcvBatchTooLarge (CU per transaction)', async () => {
      const cct = cctOf(local)
      const plan = await cct.generateUnsignedSyncPoolGroupMemberCCVs({
        ...ref,
        tokenAddresses: [mint],
        payer: owner.publicKey.toBase58(),
        budget: { lookupTableAddresses: tables },
      })
      const perTx = plan.transactions.map((t) => ({
        ixs: t.instructions.filter((i) => i.programId.equals(local.pool)).length,
        cu: t.computeUnitLimit,
      }))
      evidence('43 plan', { txs: plan.transactions.length, perTx })
      const r = await cct
        .syncPoolGroupMemberCCVs({
          ...ref,
          tokenAddresses: [mint],
          budget: { lookupTableAddresses: tables },
          wallet: wallet(owner),
        })
        .catch(async (e: unknown) => {
          // the landed failure's own logs (the error names the transaction)
          const hash =
            e instanceof Error && 'context' in e
              ? Reflect.get(Object(Reflect.get(e, 'context')), 'txHash')
              : undefined
          if (typeof hash === 'string') {
            const tx = await local.connection.getTransaction(hash, {
              commitment: 'confirmed',
              maxSupportedTransactionVersion: 0,
            })
            evidence('43 landed failure', {
              err: tx?.meta?.err,
              logs: (tx?.meta?.logMessages ?? [])
                .filter((l) => /Error|consumed|failed|memory/i.test(l))
                .slice(-6),
              cuLimit: tx?.meta?.computeUnitsConsumed,
            })
          }
          throw e
        })
      const sec = await mintSection(local, mint)
      assert.ok(sec, 'the member has a section')
      evidence('43 landed', {
        txs: r.transactions.length,
        sets: sec.sets.length,
        entries: sec.chains.length,
        body: sec.bodyLength,
      })
      assert.equal(sec.sets.length, 8)
      assert.equal(sec.chains.length, CHAINS)
    })

    it('F-14: a crank on the MaxSection member lands (one chain refreshed; a chain-filtered refresh)', async () => {
      const cct = cctOf(local)
      const c = chains[50]!
      await cct.activatePoolGroupCCVsNow({
        ...ref,
        remoteChainSelector: c,
        outbound: maxList(3),
        inbound: maxList(3),
        confirmCCVChanges: [{ tokenAddress: mint, remoteChainSelector: c }],
        wallet: wallet(owner),
      })
      const plan = await cct.generateUnsignedSyncPoolGroupMemberCCVs({
        ...ref,
        tokenAddresses: [mint],
        remoteChainSelectors: [c],
        payer: owner.publicKey.toBase58(),
        budget: { lookupTableAddresses: tables },
      })
      evidence('F-14 plan', {
        txs: plan.transactions.length,
        cu: plan.transactions.map((t) => t.computeUnitLimit),
      })
      const one = await cct.syncPoolGroupMemberCCVs({
        ...ref,
        tokenAddresses: [mint],
        remoteChainSelectors: [c],
        budget: { lookupTableAddresses: tables },
        wallet: wallet(owner),
      })
      const all = await cct.syncPoolGroupMemberCCVs({
        ...ref,
        tokenAddresses: [mint],
        budget: { lookupTableAddresses: tables },
        wallet: wallet(owner),
      })
      const sec = await mintSection(local, mint)
      evidence('F-14 landed', {
        filtered: one.transactions.length,
        full: all.transactions.length,
        sets: sec?.sets.length,
        entries: sec?.chains.length,
      })
      assert.equal(sec?.chains.length, CHAINS)
    })
  },
)
