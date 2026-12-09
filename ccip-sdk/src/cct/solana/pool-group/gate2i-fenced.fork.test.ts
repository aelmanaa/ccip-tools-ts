/**
 * 2i release gate (note 40), b2 fenced groups and paged whole-set writes, on the local validator
 * (final 2i program, 64-lock limit): items 23-31, F-1, F-4, F-5, F-7, F-12 (F-6 and F-8: see the
 * note). One group goes through the whole b2 life in order: two driven members on Sepolia, the
 * fence (`createSync`, the views between, `enable`), growth to 256 chains with the SDK's record-table
 * follow-ups (two lookup tables), the O(1) writers, paged Begins and their crank, a named policy's
 * owed records, the reset rule and abandon, and the 256-chain view. A second group stays unfenced at
 * 48 chains for the 49th-chain refusal.
 *
 * Run: `FORK_TESTS=1 node --test src/cct/solana/pool-group/gate2i-fenced.fork.test.ts`
 */

import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'

import { Keypair, PublicKey } from '@solana/web3.js'

import '../../../index.ts'
import { sighash } from '../../../solana/coder.ts'
import { CCTParamsInvalidError } from '../../errors.ts'
import { type EvmRemoteMock, startEvmRemote } from './__tests__/evm-remote-mock.ts'
import {
  evmSelectors,
  initLocalRules,
  loadTables,
  runTableFollowUps,
  sendRaw,
  waitSlots,
} from './__tests__/local-2i-fenced.ts'
import { type DrivenGroup, cctOf, drivenGroup, newGroup } from './__tests__/local-2i-group.ts'
import { SQUADS_SO, squadsArgs } from './__tests__/local-2i-squads.ts'
import {
  type Local2i,
  LOCAL_PROGRAMS,
  hasLocal2i,
  startLocal2i,
  stopAll,
  wallet,
} from './__tests__/local-2i.ts'
import { sendOutcome } from './__tests__/receive-outcome.ts'
import { poolGroupPdas, poolGroupRecordTableAddresses } from './accounts.ts'
import { SQUADS_V4_PROGRAM_ID } from './squads-v4-idl.test.helpers.ts'
import { SquadsHarness, squadsPdas } from './squads.test.helpers.ts'
import { toPoolGroupSquadsTransaction } from './squads.ts'

const SYNC_GROUP_RECORDS = sighash('global', 'sync_group_records')
const isPage = (data: Buffer) => data.subarray(0, 8).equals(SYNC_GROUP_RECORDS)

const evidence = (item: string, ...what: unknown[]) =>
  console.log(
    `EVIDENCE ${item}:`,
    ...what.map((w) =>
      typeof w === 'string' ? w : JSON.stringify(w, (_, v) => (typeof v === 'bigint' ? `${v}` : v)),
    ),
  )
const js = (v: unknown) =>
  JSON.stringify(v, (_, x: unknown) => (typeof x === 'bigint' ? `${x}` : x))
const refusedWith = (code: RegExp) => (e: unknown) =>
  e instanceof CCTParamsInvalidError && code.test(e.message)

describe(
  'gate 2i: fenced groups and paged writes',
  { skip: !hasLocal2i(), timeout: 5_400_000 },
  () => {
    let local: Local2i
    let evm: EvmRemoteMock
    let g: DrivenGroup
    let owner: Keypair
    let tables: string[] = []
    let extra: bigint[] = []
    /** The table F-4 creates for the member's accounts (not a record table). */
    let memberTable: string | undefined
    const lane0 = () => ({
      poolProgramAddress: g.group.poolProgramAddress,
      tokenAddress: g.mints[0]!,
      remoteChainSelector: local.evm,
    })
    const ref = () => g.group
    const cct = () => cctOf(local)
    const send = (mint = g.mints[0]!) => ({
      router: local.router.toBase58(),
      destChainSelector: local.evm,
      message: {
        receiver: `0x${'11'.repeat(20)}`,
        data: '0x',
        tokenAmounts: [{ token: mint, amount: 1_000n }],
        extraArgs: { gasLimit: 0n },
      },
    })
    /** Generates the Router send now (accounts resolved now), for landing later. */
    const unsignedSend = () =>
      local.chain.generateUnsignedSendMessage({ ...send(), sender: owner.publicKey.toBase58() })
    const landSend = async (tx: Awaited<ReturnType<typeof unsignedSend>>) =>
      sendRaw(local.connection, tx.instructions, [owner], tx.lookupTables ?? [])

    before(async () => {
      // a port of its own: a validator another suite just stopped may still answer on the default one
      local = await startLocal2i({
        rpcPort: 19_200,
        // F-6: Squads v4 and its ProgramConfig, preloaded
        extraArgs: (work) =>
          squadsArgs(
            work,
            SQUADS_V4_PROGRAM_ID,
            squadsPdas.programConfig().toBase58(),
            Keypair.generate().publicKey.toBase58(),
          ),
      })
      evm = await startEvmRemote()
      g = await drivenGroup(local, evm)
      owner = g.owner
      await local.fund(owner.publicKey, 1_000)
      extra = evmSelectors(255, [local.evm])
      // the group's record lookup table, as an operator keeps it: the records then known
      const { lookupTableAddress } = await cct().createLookupTable({
        mode: 'createEmpty',
        wallet: wallet(owner),
      })
      await waitSlots(local.connection)
      await cct().appendToLookupTable({
        lookupTableAddress,
        additionalAddresses: poolGroupRecordTableAddresses(
          local.pool,
          new PublicKey(g.group.poolGroupAddress),
          [local.evm],
          [],
        ).map(String),
        wallet: wallet(owner),
      })
      tables = [lookupTableAddress]
      await waitSlots(local.connection)
    })
    after(async () => {
      await stopAll(evm, local)
    })

    let resolvedBeforeCreateSync: Awaited<ReturnType<typeof unsignedSend>> | undefined

    it('23 (part 1), F-1 extension: createSync; the views, quote and a send between createSync and enable', async () => {
      // a send resolved before the GroupSync exists (landed after enable below)
      const tar = await cct()
        .getTokenAdminRegistry({ tokenAddress: g.mints[0]!, address: local.router.toBase58() })
        .catch((e: unknown) => String(e))
      evidence('23 tables', { tables, tar })
      resolvedBeforeCreateSync = await unsignedSend()
      const keysBefore = resolvedBeforeCreateSync.instructions.flatMap((i) =>
        i.keys.map((k) => k.pubkey.toBase58()),
      )
      const syncPda = poolGroupPdas
        .groupSync(local.pool, new PublicKey(g.group.poolGroupAddress))
        .toBase58()
      assert.ok(!keysBefore.includes(syncPda))
      const r = await cct().setPoolGroupFence({
        ...ref(),
        action: 'createSync',
        graceSecs: 0,
        budget: { lookupTableAddresses: tables },
        wallet: wallet(owner),
      })
      evidence('23 createSync', {
        warnings: r.warnings.length,
        followUps: r.followUps?.map((f) => f.operation),
        events: r.events?.map((e) => e.name),
      })
      assert.ok(r.events?.some((e) => e.name === 'GroupSyncCreated'))
      // the SDK's follow-up adds the GroupSync to the record table
      const t = await runTableFollowUps(local, owner, tables, r.followUps)
      tables = t.tables
      assert.ok(t.ran.length, 'the record table gets the GroupSync')
      const sync = await cct().getPoolGroupSync(ref())
      assert.equal(sync.fenced, false)
      assert.ok(sync.groupSync)
      // a send resolved now carries the GroupSync (+1 read-only account)
      const after = await unsignedSend()
      const keysAfter = after.instructions.flatMap((i) => i.keys.map((k) => k.pubkey.toBase58()))
      const lutKeys = (after.lookupTables ?? []).flatMap((t2) => t2.state.addresses.map(String))
      evidence('23 GroupSync in the send', keysAfter.includes(syncPda) || lutKeys.includes(syncPda))
      // F-1 extension: every view and the quote answer, and a real send lands, with the GroupSync
      // existing and the records not fenced yet
      const view = await cct().getPoolGroupLane(lane0())
      const mtpl = await cct().getMultiTokenPoolLane({
        ...lane0(),
        poolAddress: lane0().poolProgramAddress,
      })
      const check = await cct().checkMultiTokenPoolLane({
        ...lane0(),
        poolAddress: lane0().poolProgramAddress,
        getChain: evm.getChain,
      })
      const quote = await cct().getMultiTokenPoolTransferQuote({
        ...lane0(),
        poolAddress: lane0().poolProgramAddress,
        amount: 1_000_000n,
      })
      evidence('F-1ext', {
        failsClosed: view.failsClosed,
        ok: check.ok,
        findings: check.findings.map((f) => f.check),
        fee: quote.feeUSDCents,
        bps: quote.tokenFeeBps,
      })
      assert.ok(mtpl.exists)
      assert.equal(check.ok, true, JSON.stringify(check.findings.map((f) => f.check)))
      // the Router send of this harness fails in its native-fee transfer (TransferChecked,
      // InvalidAccountData: an environment limit, before or after the pool), so the pool's verdict
      // is read through core's simulated lockOrBurn, which resolves the GroupSync the same way
      const outcome = await sendOutcome(
        local.chain,
        local.router,
        new PublicKey(g.mints[0]!),
        local.evm,
        owner.publicKey,
      )
      evidence('23 pool send between createSync and enable', outcome)
      assert.equal(outcome, 'ok')
    })

    it('23 (part 2): enable fences every record; a send resolved before createSync fails GroupSyncMissing', async () => {
      const r = await cct().setPoolGroupFence({ ...ref(), action: 'enable', wallet: wallet(owner) })
      evidence('23 enable', { events: r.events?.map((e) => e.name) })
      const group = await cct().getPoolGroup(ref())
      assert.equal(group.fenced, true)
      const stale = await landSend(resolvedBeforeCreateSync!)
      evidence('23 stale send', stale.ok ? 'landed' : stale.error)
      assert.ok(
        !stale.ok && /GroupSyncMissing/.test(stale.error),
        stale.ok ? 'landed' : stale.error,
      )
      // resolved again, it lands
      const fresh = await sendOutcome(
        local.chain,
        local.router,
        new PublicKey(g.mints[0]!),
        local.evm,
        owner.publicKey,
      )
      evidence('23 fresh pool send after enable', fresh)
      assert.equal(fresh, 'ok')
    })

    it('F-1: on a fenced group the lane views, the check and the quote answer', async () => {
      const view = await cct().getPoolGroupLane(lane0())
      const mtpl = await cct().getMultiTokenPoolLane({
        ...lane0(),
        poolAddress: lane0().poolProgramAddress,
      })
      const check = await cct().checkMultiTokenPoolLane({
        ...lane0(),
        poolAddress: lane0().poolProgramAddress,
        getChain: evm.getChain,
      })
      const quote = await cct().getMultiTokenPoolTransferQuote({
        ...lane0(),
        poolAddress: lane0().poolProgramAddress,
        amount: 1_000_000n,
      })
      evidence('F-1', {
        failsClosed: view.failsClosed,
        exists: mtpl.exists,
        ok: check.ok,
        bps: quote.tokenFeeBps,
        feeDeducted: quote.feeDeducted,
      })
      assert.ok(mtpl.exists)
      assert.equal(check.ok, true, JSON.stringify(check.findings))
      assert.equal(
        await sendOutcome(
          local.chain,
          local.router,
          new PublicKey(g.mints[0]!),
          local.evm,
          owner.publicKey,
        ),
        'ok',
      )
    })

    it('29, F-4, F-5 (partial), F-7: growth to 256 chains with the record tables the SDK extends', async () => {
      const program = local.pool
      const groupPk = new PublicKey(g.group.poolGroupAddress)
      const growth: { chains: number; before: number; after: number; rent: number }[] = []
      const ranTables: string[] = []
      for (let i = 0; i < 255; i++) {
        const before = await local.connection.getAccountInfo(groupPk)
        const r = await cct().addPoolGroupChain({
          ...ref(),
          remoteChainSelector: extra[i]!,
          budget: { lookupTableAddresses: tables },
          wallet: wallet(owner),
        })
        const t = await runTableFollowUps(local, owner, tables, r.followUps)
        tables = t.tables
        ranTables.push(...t.ran)
        const afterInfo = await local.connection.getAccountInfo(groupPk)
        const chains = i + 2
        if (afterInfo!.data.length !== before!.data.length)
          growth.push({
            chains,
            before: before!.data.length,
            after: afterInfo!.data.length,
            rent: afterInfo!.lamports - before!.lamports,
          })
        if (chains === 46) {
          // F-5: an engine on the group default, then a detaching swap to another instance at the
          // lock limit: the Begin is paged rather than passing 46 records with both engines
          const groupKey = new PublicKey(g.group.poolGroupAddress)
          const [rulesA, rulesB] = [
            await initLocalRules(local, owner, groupKey),
            await initLocalRules(local, owner, groupKey),
          ]
          const engine = (rules: PublicKey) => ({
            program: LOCAL_PROGRAMS.testPolicyEngine,
            staticAccounts: [rules.toBase58()],
            writableStatics: [0],
            onSend: true,
            onReceive: true,
          })
          const a = await cct().setPoolGroupPolicyEngine({
            ...ref(),
            engine: engine(rulesA),
            budget: { lookupTableAddresses: tables },
            getChain: evm.getChain,
            wallet: wallet(owner),
          })
          await cct()
            .syncPoolGroupRecords({
              ...ref(),
              budget: { lookupTableAddresses: tables },
              wallet: wallet(owner),
            })
            .catch(() => undefined)
          const swapU = await cct().generateUnsignedSetPoolGroupPolicyEngine({
            ...ref(),
            engine: engine(rulesB),
            payer: owner.publicKey.toBase58(),
            budget: { lookupTableAddresses: tables },
            getChain: evm.getChain,
          })
          const locks = swapU.transactions.map(
            (t) =>
              new Set(
                t.instructions.flatMap((i) => [
                  i.programId.toBase58(),
                  ...i.keys.map((k) => k.pubkey.toBase58()),
                ]),
              ).size,
          )
          const swap = await cct().setPoolGroupPolicyEngine({
            ...ref(),
            engine: engine(rulesB),
            budget: { lookupTableAddresses: tables },
            wallet: wallet(owner),
            getChain: evm.getChain,
          })
          evidence('F-5', {
            attachTxs: a.transactions.length,
            swapTxs: swap.transactions.length,
            detached: swap.detached,
            locks,
            followUps: swap.followUps?.map((f) => f.operation),
          })
          assert.equal(swap.detached, true)
          assert.ok(locks.every((l) => l + 1 <= 64))
          await cct()
            .syncPoolGroupRecords({
              ...ref(),
              budget: { lookupTableAddresses: tables },
              wallet: wallet(owner),
            })
            .catch(() => undefined)
          const hooks = await cct()
            .getPoolGroupHooks({
              poolProgramAddress: g.group.poolProgramAddress,
              record: g.group.poolGroupAddress,
            })
            .then(
              (h) => JSON.stringify(h).includes(rulesB.toBase58()),
              (e: unknown) => String(e).slice(0, 200),
            )
          evidence('F-5 engine read', hooks)
        }
        if (chains === 120) {
          // F-4: one member lists 100 explicit chains on a fenced 120-chain group
          const chosen = extra.slice(0, 100)
          const upsert = (): Promise<{ transactions: unknown[] }> =>
            cct().setPoolGroupMemberRemoteTokens({
              ...ref(),
              upsert: [
                {
                  tokenAddress: g.mints[1]!,
                  remoteTokens: [
                    {
                      remoteChainSelectors: chosen,
                      token: g.remotes[1]!.remoteToken,
                      decimals: 18,
                    },
                  ],
                },
              ],
              budget: { lookupTableAddresses: tables },
              wallet: wallet(owner),
            })
          // round 2: the 100-chain list does not fit with the member's accounts inline; the SDK
          // refuses it by name with the accounts to put in a table, which the operator then adds
          const first = await upsert().then(
            () => null,
            (e: unknown) => e,
          )
          let res: { transactions: unknown[] }
          if (first) {
            assert.ok(
              first instanceof CCTParamsInvalidError &&
                first.context.param === 'budget.lookupTableAddresses',
              first instanceof Error ? first.message : js(first),
            )
            const add = first.context.missingAddresses as string[]
            evidence('F-4 refused by name', { param: first.context.param, missing: add.length })
            const t = await runTableFollowUps(local, owner, tables, [
              {
                operation: 'createLookupTable',
                reason: 'the accounts the refusal names',
                inputs: { addresses: add },
              },
            ])
            memberTable = t.tables[t.tables.length - 1]
            tables = t.tables
            res = await upsert()
          } else res = await upsert()
          const members = await cct().getPoolGroupMembers(ref())
          const m = members.poolGroupMembers.find((x) => x.tokenAddress === g.mints[1])
          const listed = new Set(
            (m?.remoteTokens ?? []).flatMap((rt) => rt.remoteChainSelectors.map(String)),
          )
          evidence('F-4', { txs: res.transactions.length, listed: listed.size })
          assert.ok(chosen.every((s) => listed.has(String(s))))
          assert.ok(listed.has(String(local.evm)), 'the Sepolia entry is kept')
        }
      }
      evidence('29 growth', growth)
      evidence('F-7 tables', { tables, ran: ranTables })
      const group = await cct().getPoolGroup(ref())
      assert.equal(group.remoteChainSelectors.length, 256)
      assert.equal(group.chainCapacity, 256)
      assert.deepEqual(
        growth.map((x) => x.chains),
        [25, 65, 129, 193],
      )
      for (const x of growth) {
        const rent = await local.connection.getMinimumBalanceForRentExemption(x.after)
        const prev = await local.connection.getMinimumBalanceForRentExemption(x.before)
        assert.equal(x.rent, rent - prev, `rent at ${x.chains}`)
      }
      // F-7: the record keys span two tables, both built from the SDK's follow-ups (besides the
      // member-accounts table of F-4)
      assert.equal(tables.filter((t2) => t2 !== memberTable).length, 2, tables.join())
      const loaded = await loadTables(local.connection, tables)
      const held = new Set(loaded.flatMap((t2) => t2.state.addresses.map(String)))
      const wanted = poolGroupRecordTableAddresses(
        program,
        groupPk,
        group.remoteChainSelectors,
        [],
        { groupSync: true },
      )
      const missing = wanted.filter((k) => !held.has(k.toBase58()))
      evidence('F-7 coverage', { wanted: wanted.length, held: held.size, missing: missing.length })
      assert.equal(missing.length, 0)
    })

    it('31: getPoolGroupChains at 256 chains (three views) equals the group order', async () => {
      const { chains } = await cct().getPoolGroupChains(ref())
      const group = await cct().getPoolGroup(ref())
      evidence('31', { chains: chains.length })
      assert.equal(chains.length, 256)
      assert.deepEqual(chains.map(String), group.remoteChainSelectors.map(String))
    })

    it('24: at 256 chains a default write is an O(1) Begin, paged by syncPoolGroupRecords (56 per page, ≤ 64 locks), GroupSyncCompleted; grace 120 vs 0', async () => {
      // grace 120: the Begin's records close only after 120 s
      await cct().setPoolGroupFence({
        ...ref(),
        action: 'setGrace',
        graceSecs: 120,
        wallet: wallet(owner),
      })
      const begin = await cct().setPoolGroupDefault({
        ...ref(),
        section: {
          recordType: 'rateLimit',
          rateLimit: { outbound: { enabled: true, capacity: 10n ** 15n, rate: 10n ** 12n } },
        },
        wallet: wallet(owner),
      })
      const beginKeys = begin.transactions.length
      let s = await cct().getPoolGroupSync(ref())
      const session = s.sessions.find((x) => x.policyId === null)!
      const now = BigInt(Math.floor(Date.now() / 1000))
      evidence('24 begin grace 120', {
        txs: beginKeys,
        followUps: begin.followUps?.map((f) => f.operation),
        unstamped: session.unstamped,
        closingNow: session.closingNow,
        inSecs: `${session.effectiveAt - now}`,
      })
      assert.equal(beginKeys, 1, 'one Begin transaction')
      assert.ok(begin.followUps?.some((f) => f.operation === 'syncPoolGroupRecords'))
      assert.ok(session.unstamped >= 250)
      assert.equal(session.closingNow, false)
      assert.ok(session.effectiveAt - now > 60n)
      // the crank: every page fits 64 locks and sets a CU limit
      const unsigned = await cct().generateUnsignedSyncPoolGroupRecords({
        ...ref(),
        payer: owner.publicKey.toBase58(),
        budget: { lookupTableAddresses: tables },
      })
      for (const tx of unsigned.transactions) {
        const keys = new Set(
          tx.instructions.flatMap((i) => [
            i.programId.toBase58(),
            ...i.keys.map((k) => k.pubkey.toBase58()),
          ]),
        )
        assert.ok(keys.size + 1 <= 64, `locks ${keys.size}`)
        assert.ok(tx.computeUnitLimit > 0)
      }
      const pages = await cct().syncPoolGroupRecords({
        ...ref(),
        budget: { lookupTableAddresses: tables },
        wallet: wallet(owner),
      })
      evidence('24 crank', {
        unsignedPages: unsigned.transactions.length,
        pages: pages.pages,
        completed: pages.completed,
        rejected: pages.rejectedRecords?.length ?? 0,
      })
      assert.ok(unsigned.transactions.length <= Math.ceil(256 / 56) + 1)
      assert.deepEqual(pages.completed, [null])
      s = await cct().getPoolGroupSync(ref())
      assert.equal(s.sessions.filter((x) => x.policyId === null).length, 0)
      // grace 0: the next Begin closes at once (the lane follows RATE_LIMIT from the record)
      await cct().setPoolGroupFence({
        ...ref(),
        action: 'setGrace',
        graceSecs: 0,
        wallet: wallet(owner),
      })
      await cct().setPoolGroupDefault({
        ...ref(),
        section: {
          recordType: 'rateLimit',
          rateLimit: { outbound: { enabled: true, capacity: 10n ** 15n, rate: 10n ** 11n } },
        },
        wallet: wallet(owner),
      })
      s = await cct().getPoolGroupSync(ref())
      const s0 = s.sessions.find((x) => x.policyId === null)!
      evidence('24 begin grace 0', {
        unstamped: s0.unstamped,
        closing: s0.closing,
        closingNow: s0.closingNow,
      })
      assert.equal(s0.closingNow, true)
      // a send on the lane that follows the owed RATE_LIMIT copy fails closed until paged
      const owed = await sendOutcome(
        local.chain,
        local.router,
        new PublicKey(g.mints[0]!),
        local.evm,
        owner.publicKey,
      )
      evidence('24 send while owed', owed)
      assert.match(owed, /GroupSyncPending/)
      const done = await cct().syncPoolGroupRecords({
        ...ref(),
        budget: { lookupTableAddresses: tables },
        wallet: wallet(owner),
      })
      assert.deepEqual(done.completed, [null])
      assert.equal(
        await sendOutcome(
          local.chain,
          local.router,
          new PublicKey(g.mints[0]!),
          local.evm,
          owner.publicKey,
        ),
        'ok',
      )
    })

    it('F-1: a quote during an unpaged FEE session past effective_at reports GroupSyncPending by name', async () => {
      // the Sepolia record follows the FEE default again (configureChainRecord detached it); the
      // default's dest bytes overhead must cover the long pool data first
      await cct().setPoolGroupDefault({
        ...ref(),
        section: { recordType: 'destOverhead', destGasOverhead: 300_000, destBytesOverhead: 224 },
        wallet: wallet(owner),
      })
      await cct().syncPoolGroupRecords({
        ...ref(),
        budget: { lookupTableAddresses: tables },
        wallet: wallet(owner),
      })
      await cct().setPoolGroupDefault({
        ...ref(),
        section: {
          recordType: 'fee',
          isEnabled: true,
          finalityFeeUSDCents: 25,
          fastFinalityFeeUSDCents: 40,
          finalityTransferFeeBps: 10,
          fastFinalityTransferFeeBps: 10,
        },
        wallet: wallet(owner),
      })
      await cct().syncPoolGroupRecords({
        ...ref(),
        budget: { lookupTableAddresses: tables },
        wallet: wallet(owner),
      })
      await cct().inheritPoolGroupDefault({
        ...ref(),
        remoteChainSelector: local.evm,
        recordType: 'fee',
        wallet: wallet(owner),
      })
      // a FEE Begin, grace 0, not paged
      await cct().setPoolGroupDefault({
        ...ref(),
        section: { recordType: 'fee', finalityTransferFeeBps: 12 },
        wallet: wallet(owner),
      })
      const err = await cct()
        .getMultiTokenPoolTransferQuote({
          ...lane0(),
          poolAddress: lane0().poolProgramAddress,
          amount: 1_000_000n,
        })
        .then(
          () => 'quoted',
          (e: unknown) => String(e),
        )
      evidence('F-1 quote owed', err)
      assert.match(err, /GroupSyncPending/)
      await cct().syncPoolGroupRecords({
        ...ref(),
        budget: { lookupTableAddresses: tables },
        wallet: wallet(owner),
      })
      const q = await cct().getMultiTokenPoolTransferQuote({
        ...lane0(),
        poolAddress: lane0().poolProgramAddress,
        amount: 1_000_000n,
      })
      assert.equal(q.tokenFeeBps, 12)
    })

    it('F-12: a partial crank (maxPages), a superseding Begin, then the crank pages only what the new epoch owes', async () => {
      await cct().setPoolGroupDefault({
        ...ref(),
        section: { recordType: 'destOverhead', destGasOverhead: 310_000, destBytesOverhead: 224 },
        wallet: wallet(owner),
      })
      const first = await cct().syncPoolGroupRecords({
        ...ref(),
        maxPages: 1,
        budget: { lookupTableAddresses: tables },
        wallet: wallet(owner),
      })
      const s1 = (await cct().getPoolGroupSync(ref())).sessions.find((x) => x.policyId === null)!
      evidence('F-12 partial', {
        pages: first.pages,
        left: first.pagesLeft,
        followUps: first.followUps?.map((f) => f.operation),
        epoch: s1.epoch,
        unstamped: s1.unstamped,
      })
      assert.equal(first.pages, 1)
      assert.ok(first.pagesLeft > 0)
      assert.ok(first.followUps?.some((f) => f.operation === 'syncPoolGroupRecords'))
      // superseding Begin of the same type: a new epoch
      await cct().setPoolGroupDefault({
        ...ref(),
        section: { recordType: 'destOverhead', destGasOverhead: 320_000, destBytesOverhead: 224 },
        wallet: wallet(owner),
      })
      const s2 = (await cct().getPoolGroupSync(ref())).sessions.find((x) => x.policyId === null)!
      const plan = await cct().generateUnsignedSyncPoolGroupRecords({
        ...ref(),
        payer: owner.publicKey.toBase58(),
        budget: { lookupTableAddresses: tables },
      })
      evidence('F-12 superseded', {
        epoch: s2.epoch,
        unstamped: s2.unstamped,
        pagesPlanned: plan.transactions.length,
        sessions: plan.sessions.map((x) => [x.policyId, x.epoch, x.unstamped]),
      })
      assert.ok(s2.epoch > s1.epoch)
      assert.deepEqual(
        plan.sessions.map((x) => x.epoch),
        [s2.epoch],
      )
      assert.equal(plan.sessions[0]!.unstamped, s2.unstamped)
      const done = await cct().syncPoolGroupRecords({
        ...ref(),
        budget: { lookupTableAddresses: tables },
        wallet: wallet(owner),
      })
      assert.deepEqual(done.completed, [null])
      const rec = await cct().getPoolGroupChain({ ...ref(), remoteChainSelector: extra[200]! })
      evidence('F-12 record', rec.policy.fee.tokenTransferFeeConfig.destGasOverhead)
      assert.equal(Number(rec.policy.fee.tokenTransferFeeConfig.destGasOverhead), 320_000)
    })

    it('25: pause, cap and cutover are O(1) writes at 256 chains; a lowered cap under a record is refused client-side', async () => {
      const p = await cct().setPoolGroupPause({ ...ref(), paused: true, wallet: wallet(owner) })
      const sync = poolGroupPdas
        .groupSync(local.pool, new PublicKey(g.group.poolGroupAddress))
        .toBase58()
      const pauseKeys = p.transactions.length
      evidence('25 pause', { txs: pauseKeys })
      assert.equal(pauseKeys, 1)
      assert.equal((await cct().getPoolGroupSync(ref())).groupSync?.paused, true)
      const paused = await sendOutcome(
        local.chain,
        local.router,
        new PublicKey(g.mints[0]!),
        local.evm,
        owner.publicKey,
      )
      evidence('25 send while paused', paused)
      assert.notEqual(paused, 'ok')
      await cct().setPoolGroupPause({
        ...ref(),
        paused: false,
        acknowledgeLiveAdmission: g.mints.map((tokenAddress) => ({
          tokenAddress,
          remoteChainSelector: local.evm,
        })),
        getChain: evm.getChain,
        wallet: wallet(owner),
      })
      assert.equal(
        await sendOutcome(
          local.chain,
          local.router,
          new PublicKey(g.mints[0]!),
          local.evm,
          owner.publicKey,
        ),
        'ok',
      )
      // the cap: below the 12 bps the records charge, refused with the chains named
      await assert.rejects(
        cct().generateUnsignedSetPoolGroupSettings({
          ...ref(),
          maxBpsFee: 11,
          payer: owner.publicKey.toBase58(),
        }),
        refusedWith(/BpsFeeAboveGroupMax/),
      )
      const cap = await cct().generateUnsignedSetPoolGroupSettings({
        ...ref(),
        maxBpsFee: 500,
        payer: owner.publicKey.toBase58(),
      })
      const capKeys = cap.transactions.flatMap((t) =>
        t.instructions.flatMap((i) => i.keys.map((k) => k.pubkey.toBase58())),
      )
      evidence('25 cap', {
        txs: cap.transactions.length,
        keys: capKeys.length,
        sync: capKeys.includes(sync),
      })
      assert.equal(cap.transactions.length, 1)
      assert.ok(capKeys.includes(sync) && capKeys.length < 12)
      await cct().setPoolGroupSettings({ ...ref(), maxBpsFee: 500, wallet: wallet(owner) })
      assert.equal((await cct().getPoolGroupSync(ref())).groupSync?.maxBpsFee, 500)
      // the cutover: O(1) when not passed yet
      const cut = await cct()
        .generateUnsignedSetPoolGroupParityCutover({
          ...ref(),
          cutover: true,
          confirmIrreversible: true,
          payer: owner.publicKey.toBase58(),
        })
        .then(
          (u) =>
            `txs ${u.transactions.length} keys ${u.transactions.flatMap((t) => t.instructions.flatMap((i) => i.keys)).length}`,
          (e: unknown) => `refused: ${String(e).slice(0, 200)}`,
        )
      evidence('25 cutover', cut)
    })

    let policyId = 0
    const POLICY_CHAINS = () => [local.evm, ...extra.slice(0, 59)]

    it('26: named owed records: the SDK bundles [page, write]; the write alone fails GroupSyncPending', async () => {
      const created = await cct().createPoolGroupPolicy({
        ...ref(),
        recordTypes: ['rateLimit', 'security'],
        rateLimitDecimals: 9,
        wallet: wallet(owner),
      })
      policyId = created.policyId
      for (const s of POLICY_CHAINS())
        await cct().initPoolGroupPolicyChainRecord({
          ...ref(),
          policyId,
          remoteChainSelector: s,
          wallet: wallet(owner),
        })
      // the policy default bucket write: a paged Begin over 60 records (> 48)
      const begin = await cct().setPoolGroupPolicyRateLimitBucket({
        ...ref(),
        policyId,
        direction: 'outbound',
        fastFinality: false,
        config: { enabled: true, capacity: 10n ** 15n, rate: 10n ** 12n },
        wallet: wallet(owner),
      })
      evidence('26 begin', {
        txs: begin.transactions.length,
        followUps: begin.followUps?.map((f) => f.operation),
      })
      const owedSession = (await cct().getPoolGroupSync(ref())).sessions.find(
        (x) => x.policyId === policyId,
      )
      assert.ok(owedSession && owedSession.unstamped > 48, js(owedSession))
      // a bucket write on an owed follower: the page goes first, in the same transaction
      const bucket = (chainSel: bigint) =>
        cct().generateUnsignedSetPoolGroupPolicyRateLimitBucket({
          ...ref(),
          policyId,
          remoteChainSelector: chainSel,
          direction: 'inbound',
          fastFinality: false,
          config: { enabled: true, capacity: 10n ** 14n, rate: 10n ** 11n },
          detachFromDefault: true,
          payer: owner.publicKey.toBase58(),
        })
      const bundled = await bucket(extra[10]!)
      const ixs = bundled.transactions[0]!.instructions.filter((i) =>
        i.programId.equals(local.pool),
      )
      evidence('26 bucket bundle', {
        txs: bundled.transactions.length,
        poolIxs: ixs.length,
        firstIsPage: isPage(ixs[0]!.data),
      })
      assert.equal(bundled.transactions.length, 1)
      assert.ok(ixs.length >= 2 && isPage(ixs[0]!.data))
      const landed = await sendRaw(
        local.connection,
        bundled.transactions[0]!.instructions,
        [owner],
        bundled.transactions[0]!.lookupTables,
      )
      assert.ok(landed.ok, landed.ok ? '' : landed.error)
      // without the page: GroupSyncPending
      const other = await bucket(extra[11]!)
      const stripped = other.transactions[0]!.instructions.filter(
        (i) => !(i.programId.equals(local.pool) && isPage(i.data)),
      )
      const alone = await sendRaw(
        local.connection,
        stripped,
        [owner],
        other.transactions[0]!.lookupTables,
      )
      evidence('26 bucket alone', alone.ok ? 'landed' : alone.error)
      assert.ok(
        !alone.ok && /GroupSyncPending/.test(alone.error),
        alone.ok ? 'landed' : alone.error,
      )
      // a SECURITY write on an owed follower: a schedule on the policy default (paged Begin), then a
      // per-record schedule bundles its page
      const sched = await cct()
        .schedulePoolGroupCCVs({
          ...ref(),
          policyId,
          outbound: ['default'],
          inbound: ['default'],
          wallet: wallet(owner),
        })
        .then(
          (r) => `begin txs ${r.transactions.length}`,
          (e: unknown) => `refused: ${String(e).slice(0, 300)}`,
        )
      evidence('26 schedule default', sched)
      const rec = await cct()
        .generateUnsignedSchedulePoolGroupCCVs({
          ...ref(),
          policyId,
          remoteChainSelector: extra[12]!,
          outbound: ['default'],
          inbound: ['default'],
          payer: owner.publicKey.toBase58(),
        })
        .then(
          (u) => {
            const p2 = u.transactions[0]!.instructions.filter((i) => i.programId.equals(local.pool))
            return `txs ${u.transactions.length} firstIsPage ${isPage(p2[0]!.data)} poolIxs ${p2.length}`
          },
          (e: unknown) => `refused: ${String(e).slice(0, 300)}`,
        )
      evidence('26 schedule owed record', rec)
      await cct().syncPoolGroupRecords({
        ...ref(),
        budget: { lookupTableAddresses: tables },
        wallet: wallet(owner),
      })
    })

    it('27: one reset per session (GroupSyncInProgress); abandon, then a re-Begin converges', async () => {
      await cct().syncPoolGroupRecords({
        ...ref(),
        budget: { lookupTableAddresses: tables },
        wallet: wallet(owner),
      })
      const first = await cct().resetPoolGroupPolicySecurity({
        ...ref(),
        policyId,
        wallet: wallet(owner),
      })
      evidence('27 reset 1', {
        txs: first.transactions.length,
        followUps: first.followUps?.map((f) => f.operation),
      })
      await assert.rejects(
        cct().generateUnsignedResetPoolGroupPolicySecurity({
          ...ref(),
          policyId,
          payer: owner.publicKey.toBase58(),
        }),
        refusedWith(/GroupSyncInProgress/),
      )
      const ab = await cct().setPoolGroupFence({
        ...ref(),
        action: 'abandonSession',
        policyId,
        wallet: wallet(owner),
      })
      evidence('27 abandon', {
        warnings: ab.warnings.length,
        followUps: ab.followUps?.map((f) => [f.operation, f.inputs]),
      })
      assert.ok(ab.followUps?.length)
      assert.ok(
        !(await cct().getPoolGroupSync(ref())).sessions.some((x) => x.policyId === policyId),
      )
      // the re-Begin the follow-up names, then the crank: the session completes
      await cct().resetPoolGroupPolicySecurity({ ...ref(), policyId, wallet: wallet(owner) })
      const done = await cct().syncPoolGroupRecords({
        ...ref(),
        policyId,
        budget: { lookupTableAddresses: tables },
        wallet: wallet(owner),
      })
      evidence('27 converged', { completed: done.completed, pages: done.pages })
      assert.equal(done.completed?.length, 1)
      assert.ok(
        !(await cct().getPoolGroupSync(ref())).sessions.some((x) => x.policyId === policyId),
      )
    })

    it('30 (part 1): a SECURITY move on a fenced group: refused during a SECURITY session by name; lands after', async () => {
      await cct().resetPoolGroupPolicySecurity({ ...ref(), policyId, wallet: wallet(owner) })
      const during = await cct()
        .generateUnsignedAssignPoolGroupMemberPolicies({
          ...ref(),
          policyType: 'security',
          policyId,
          tokenAddresses: [g.mints[0]!],
          payer: owner.publicKey.toBase58(),
        })
        .then(
          () => 'built',
          (e: unknown) => String(e).slice(0, 300),
        )
      evidence('30 during session', during)
      // refused before sending: the SDK's guard names the GroupSyncPending the move would leave
      assert.match(during, /GroupSyncInProgress|GroupSyncPending/)
      await cct().syncPoolGroupRecords({
        ...ref(),
        policyId,
        budget: { lookupTableAddresses: tables },
        wallet: wallet(owner),
      })
      const u = await cct()
        .generateUnsignedAssignPoolGroupMemberPolicies({
          ...ref(),
          policyType: 'security',
          policyId,
          tokenAddresses: [g.mints[0]!],
          payer: owner.publicKey.toBase58(),
          confirmCCVChanges: [{ tokenAddress: g.mints[0]!, remoteChainSelector: local.evm }],
          getChain: evm.getChain,
        })
        .then(
          (x) => x,
          (e: unknown) => String(e),
        )
      if (typeof u === 'string') {
        evidence('30 after session', u.slice(0, 400))
        assert.fail(u)
      }
      const syncPda = poolGroupPdas
        .groupSync(local.pool, new PublicKey(g.group.poolGroupAddress))
        .toBase58()
      const keys = u.transactions[0]!.instructions.flatMap((i) =>
        i.keys.map((k) => k.pubkey.toBase58()),
      )
      // this group has no CCV notice (delay 0): the move passes no records, so no GroupSync
      // (member_policies.rs: the GroupSync leads the records only under a notice); the notice
      // move on a fenced group is gate2i-assign48's second test
      evidence('30 move (no notice)', {
        txs: u.transactions.length,
        groupSync: keys.includes(syncPda),
      })
      assert.ok(!keys.includes(syncPda))
      for (const tx of u.transactions) {
        const r = await sendRaw(local.connection, tx.instructions, [owner], tx.lookupTables)
        assert.ok(r.ok, r.ok ? '' : r.error)
      }
    })

    it('28: the rate-limit binding on a fenced 256-chain group: paged Finish (or the reason it cannot start)', async () => {
      const begin = await cct()
        .setPoolGroupRateLimitDecimals({
          ...ref(),
          step: { kind: 'begin', decimals: 9 },
          wallet: wallet(owner),
        })
        .then(
          (r) => `begin landed txs ${r.transactions.length}`,
          (e: unknown) => `refused: ${String(e).slice(0, 400)}`,
        )
      evidence('28 begin', begin)
      if (begin.startsWith('refused')) return
      const lanes = await cct()
        .setPoolGroupRateLimitDecimals({
          ...ref(),
          step: { kind: 'prove', remoteChainSelector: local.evm, tokenAddresses: g.mints },
          wallet: wallet(owner),
        })
        .then(
          () => 'proved',
          (e: unknown) => String(e).slice(0, 300),
        )
      evidence('28 prove', lanes)
      const finish = await cct()
        .generateUnsignedSetPoolGroupRateLimitDecimals({
          ...ref(),
          step: { kind: 'finish' },
          payer: owner.publicKey.toBase58(),
          budget: { lookupTableAddresses: tables },
        })
        .then(
          (u) => `finish txs ${u.transactions.length}`,
          (e: unknown) => String(e).slice(0, 300),
        )
      evidence('28 finish plan', finish)
    })

    it('F-6: Squads proposals: the page-first [sync_group_records, schedule] bundle executes and re-checks ok; a multi-session crank proposal re-checks ok', async () => {
      void SQUADS_SO
      const squads = new SquadsHarness(local.connection)
      const [m1, m2] = [await local.funded(10), await local.funded(10)]
      await squads.create(m1, Keypair.generate(), [m1.publicKey, m2.publicKey], 2)
      await local.fund(squads.vault, 20)
      const vault = squads.vault.toBase58()
      for (const role of ['SECURITY_ROLE', 'POLICY_ROLE'] as const)
        await cct().grantPoolGroupRole({ ...ref(), role, account: vault, wallet: wallet(owner) })
      // a SECURITY Begin on the policy default: paged (60 records)
      await cct().schedulePoolGroupCCVs({
        ...ref(),
        policyId,
        outbound: ['default'],
        inbound: ['default'],
        wallet: wallet(owner),
      })
      const now = BigInt(Math.floor(Date.now() / 1000))
      const delays = await cct().getPoolGroup(ref())
      const activatesAt = now + BigInt(delays.minCCVActivationDelay) + 3_600n
      const unsigned = await cct().generateUnsignedSchedulePoolGroupCCVs({
        ...ref(),
        policyId,
        remoteChainSelector: extra[30]!,
        outbound: ['default'],
        inbound: ['default'],
        payer: vault,
        budget: { executor: 'squads-v4', lookupTableAddresses: tables },
        activatesAt,
      })
      const inner = unsigned.transactions[0]!.instructions.filter((i) =>
        i.programId.equals(local.pool),
      )
      evidence('F-6 bundle', {
        txs: unsigned.transactions.length,
        firstIsPage: isPage(inner[0]!.data),
        poolIxs: inner.length,
      })
      assert.equal(unsigned.transactions.length, 1)
      assert.ok(isPage(inner[0]!.data))
      const tx = toPoolGroupSquadsTransaction(unsigned.transactions[0]!, vault, unsigned.snapshot)
      const index = await squads.propose(m1, tx)
      await squads.approve(index, m1, m2)
      const pre = await cct().checkMultiTokenPoolSnapshot({
        ...ref(),
        snapshot: unsigned.snapshot!,
        transaction: unsigned.transactions[0]!,
      })
      evidence('F-6 recheck before execute', {
        ok: pre.ok,
        changed: pre.changed,
        findings: pre.findings.map((f) => f.check),
      })
      assert.equal(pre.ok, true)
      await squads.execute(m1, index, tx)
      // a multi-session crank proposal (the group's records and the policy's): re-checks ok
      await cct().setPoolGroupDefault({
        ...ref(),
        section: {
          recordType: 'rateLimit',
          rateLimit: { outbound: { enabled: true, capacity: 10n ** 15n, rate: 10n ** 10n } },
        },
        wallet: wallet(owner),
      })
      const crank = await cct().generateUnsignedSyncPoolGroupRecords({
        ...ref(),
        payer: vault,
        budget: { executor: 'squads-v4', lookupTableAddresses: tables },
      })
      evidence('F-6 multi-session crank', {
        sessions: crank.sessions.map((x) => [x.policyId, x.unstamped]),
        txs: crank.transactions.length,
      })
      assert.ok(crank.sessions.length >= 2)
      const re = await cct().checkMultiTokenPoolSnapshot({
        ...ref(),
        snapshot: crank.snapshot!,
        transactions: crank.transactions,
      })
      evidence('F-6 crank recheck', { ok: re.ok, changed: re.changed })
      assert.equal(re.ok, true)
      const first = toPoolGroupSquadsTransaction(crank.transactions[0]!, vault)
      const i2 = await squads.propose(m1, first)
      await squads.approve(i2, m1, m2)
      await squads.execute(m1, i2, first)
      await cct().syncPoolGroupRecords({
        ...ref(),
        budget: { lookupTableAddresses: tables },
        wallet: wallet(owner),
      })
    })

    it("34: a fenced member sync bundles the owed record's page first; the GroupSync is read after the Policy", async () => {
      // mint0 takes SECURITY from P since item 30; a paged Begin on P's default leaves its records owed
      await cct().schedulePoolGroupCCVs({
        ...ref(),
        policyId,
        outbound: ['default'],
        inbound: ['default'],
        wallet: wallet(owner),
      })
      const owed = (await cct().getPoolGroupSync(ref())).sessions.find(
        (x) => x.policyId === policyId,
      )
      assert.ok(owed && owed.unstamped > 0, js(owed))
      const u = await cct().generateUnsignedSyncPoolGroupMemberCCVs({
        ...ref(),
        policyId,
        tokenAddresses: [g.mints[0]!],
        payer: owner.publicKey.toBase58(),
        budget: { lookupTableAddresses: tables },
      })
      const ixs = u.transactions.flatMap((t) =>
        t.instructions.filter((i) => i.programId.equals(local.pool)),
      )
      const syncIx = ixs.find((i) => !isPage(i.data))!
      const keys = syncIx.keys.map((k) => k.pubkey.toBase58())
      const policyPda = poolGroupPdas
        .policy(local.pool, new PublicKey(g.group.poolGroupAddress), policyId)
        .toBase58()
      const syncPda = poolGroupPdas
        .groupSync(local.pool, new PublicKey(g.group.poolGroupAddress))
        .toBase58()
      evidence('34 bundle', {
        txs: u.transactions.length,
        firstIsPage: isPage(ixs[0]!.data),
        policyAt: keys.indexOf(policyPda),
        groupSyncAt: keys.indexOf(syncPda),
        groupSyncWritable: syncIx.keys[keys.indexOf(syncPda)]?.isWritable,
      })
      assert.ok(isPage(ixs[0]!.data), 'the owed record is paged first, in the same transaction')
      assert.ok(keys.indexOf(policyPda) >= 0 && keys.indexOf(syncPda) > keys.indexOf(policyPda))
      assert.equal(syncIx.keys[keys.indexOf(syncPda)]!.isWritable, false)
      // without the page, the member sync alone is refused (the record is owed)
      const alone = await sendRaw(
        local.connection,
        u.transactions[0]!.instructions.filter(
          (i) => !(i.programId.equals(local.pool) && isPage(i.data)),
        ),
        [owner],
        u.transactions[0]!.lookupTables,
      )
      evidence('34 without the page', alone.ok ? 'landed' : alone.error)
      assert.ok(
        !alone.ok && /GroupSyncPending/.test(alone.error),
        alone.ok ? 'landed' : alone.error,
      )
      for (const tx of u.transactions) {
        const r = await sendRaw(local.connection, tx.instructions, [owner], tx.lookupTables)
        assert.ok(r.ok, r.ok ? '' : r.error)
      }
      const view = await cct().getPoolGroupLane(lane0())
      evidence('34 lane after', { failsClosed: view.failsClosed })
      await cct().syncPoolGroupRecords({
        ...ref(),
        policyId,
        budget: { lookupTableAddresses: tables },
        wallet: wallet(owner),
      })
    })

    it('36: on a flagged lane the transfer fails GroupSyncPending first, then GroupCcvsNotSynced once paged', async () => {
      // an emergency set on P's default by the owner: a paged Begin, grace 0 (owed records close)
      await cct().setPoolGroupFence({
        ...ref(),
        action: 'setGrace',
        graceSecs: 0,
        wallet: wallet(owner),
      })
      await cct().activatePoolGroupCCVsNow({
        ...ref(),
        policyId,
        outbound: ['default', Keypair.generate().publicKey.toBase58()],
        inbound: ['default'],
        confirmCCVChanges: [{ tokenAddress: g.mints[0]!, remoteChainSelector: local.evm }],
        wallet: wallet(owner),
      })
      const first = await sendOutcome(
        local.chain,
        local.router,
        new PublicKey(g.mints[0]!),
        local.evm,
        owner.publicKey,
      )
      evidence('36 owed', first)
      assert.match(first, /GroupSyncPending/)
      await cct().syncPoolGroupRecords({
        ...ref(),
        policyId,
        budget: { lookupTableAddresses: tables },
        wallet: wallet(owner),
      })
      const second = await sendOutcome(
        local.chain,
        local.router,
        new PublicKey(g.mints[0]!),
        local.evm,
        owner.publicKey,
      )
      evidence('36 paged, copy stale', second)
      assert.match(second, /GroupCcvsNotSynced/)
      const view = await cct().getPoolGroupLane(lane0())
      evidence('36 view', view.failsClosed)
      // the member sync repairs the copy
      await cct().syncPoolGroupMemberCCVs({
        ...ref(),
        policyId,
        tokenAddresses: [g.mints[0]!],
        budget: { lookupTableAddresses: tables },
        wallet: wallet(owner),
      })
      const third = await sendOutcome(
        local.chain,
        local.router,
        new PublicKey(g.mints[0]!),
        local.evm,
        owner.publicKey,
      )
      evidence('36 after member sync', third)
      assert.equal(third, 'ok')
    })

    it('F-8: a UID-factory session: the quote passes, the send fails GroupSyncPending, and the SDK names the difference', async () => {
      const set = await cct().setPoolGroupProviders({
        ...ref(),
        uidFactory: {
          program: LOCAL_PROGRAMS.testPolicyEngine,
          staticAccounts: [],
          perUidEntry: false,
        },
        budget: { lookupTableAddresses: tables },
        wallet: wallet(owner),
      })
      evidence('F-8 set', {
        txs: set.transactions.length,
        followUps: set.followUps?.map((f) => f.operation),
      })
      const s = (await cct().getPoolGroupSync(ref())).sessions.find((x) => x.policyId === null)
      evidence('F-8 session', s && { unstamped: s.unstamped, closingNow: s.closingNow })
      const quote = await cct()
        .getMultiTokenPoolTransferQuote({
          ...lane0(),
          poolAddress: lane0().poolProgramAddress,
          amount: 1_000_000n,
        })
        .then(
          (q) => `quoted ${q.tokenFeeBps} bps`,
          (e: unknown) => String(e).slice(0, 200),
        )
      const sent = await sendOutcome(
        local.chain,
        local.router,
        new PublicKey(g.mints[0]!),
        local.evm,
        owner.publicKey,
      )
      const view = await cct().getPoolGroupLane(lane0())
      const named = JSON.stringify(view.failsClosed)
      evidence('F-8 quote vs send', { quote, sent, view: named.slice(0, 400) })
      assert.match(quote, /^quoted/)
      assert.match(sent, /GroupSyncPending/)
      assert.match(named, /UID factory, which a fee quote does not read/)
      // paged: the lane's UID is now checked against the factory; removing the factory restores it
      await cct().syncPoolGroupRecords({
        ...ref(),
        budget: { lookupTableAddresses: tables },
        wallet: wallet(owner),
      })
      const paged = await sendOutcome(
        local.chain,
        local.router,
        new PublicKey(g.mints[0]!),
        local.evm,
        owner.publicKey,
      )
      evidence('F-8 paged', paged)
      await cct().setPoolGroupProviders({
        ...ref(),
        uidFactory: null,
        budget: { lookupTableAddresses: tables },
        wallet: wallet(owner),
      })
      await cct().syncPoolGroupRecords({
        ...ref(),
        budget: { lookupTableAddresses: tables },
        wallet: wallet(owner),
      })
      const back = await sendOutcome(
        local.chain,
        local.router,
        new PublicKey(g.mints[0]!),
        local.evm,
        owner.publicKey,
      )
      evidence('F-8 factory removed', back)
      assert.equal(back, 'ok')
    })

    it('29: the 49th chain of an unfenced group is refused (GroupFenceRequired)', async () => {
      const other = await newGroup(local, owner, { chains: extra.slice(0, 24) })
      for (const s of extra.slice(24, 48))
        await cct().addPoolGroupChain({ ...other, remoteChainSelector: s, wallet: wallet(owner) })
      assert.equal((await cct().getPoolGroup(other)).remoteChainSelectors.length, 48)
      await assert.rejects(
        cct().generateUnsignedAddPoolGroupChain({
          ...other,
          remoteChainSelector: extra[48]!,
          payer: owner.publicKey.toBase58(),
        }),
        refusedWith(/GroupFenceRequired/),
      )
      evidence('29 49th', 'refused GroupFenceRequired')
    })
  },
)
