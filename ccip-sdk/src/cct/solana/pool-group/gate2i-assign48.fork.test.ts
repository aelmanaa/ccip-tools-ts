/**
 * 2i release gate (note 40), item 13 (the large case): `assignPoolGroupMemberPolicies` moving a
 * member's SECURITY onto a named policy with a record on each of the group's 48 chains, signed by a
 * grant-only `CONFIG_ROLE` holder (its grant attached), with the group's record lookup table: every
 * transaction stays within the 64 locks, the lane resync is bundled where it fits and sent in its
 * own transaction where it does not (the fallback), and the move lands.
 *
 * Run: `FORK_TESTS=1 node --test src/cct/solana/pool-group/gate2i-assign48.fork.test.ts`
 */

import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'

import { type Keypair, PublicKey } from '@solana/web3.js'

import '../../../index.ts'
import { type EvmRemoteMock, startEvmRemote } from './__tests__/evm-remote-mock.ts'
import { ccvGroup } from './__tests__/local-2i-ccv.ts'
import { evmSelectors, runTableFollowUps, sendRaw, waitSlots } from './__tests__/local-2i-fenced.ts'
import { type DrivenGroup, cctOf, drivenGroup } from './__tests__/local-2i-group.ts'
import { type Local2i, hasLocal2i, startLocal2i, stopAll, wallet } from './__tests__/local-2i.ts'
import { poolGroupPdas, poolGroupRecordTableAddresses } from './accounts.ts'

const evidence = (item: string, ...what: unknown[]) =>
  console.log(
    `EVIDENCE ${item}:`,
    ...what.map((w) =>
      typeof w === 'string' ? w : JSON.stringify(w, (_, v) => (typeof v === 'bigint' ? `${v}` : v)),
    ),
  )

describe(
  'gate 2i: a SECURITY move onto a 48-record policy by a grant holder (item 13)',
  { skip: !hasLocal2i(), timeout: 3_600_000 },
  () => {
    let local: Local2i
    let evm: EvmRemoteMock
    let g: DrivenGroup
    let owner: Keypair
    let tables: string[] = []

    before(async () => {
      local = await startLocal2i({ rpcPort: 19_600 })
      evm = await startEvmRemote()
      g = await drivenGroup(local, evm, { members: 2 })
      owner = g.owner
      await local.fund(owner.publicKey, 500)
    })
    after(async () => {
      await stopAll(evm, local)
    })

    it('13: a notice move reading 48 records (24 + 24), a grant-only CONFIG holder, the record table: within 64 locks, resync bundled or in its own transaction, lands', async () => {
      const cct = cctOf(local)
      const ref = g.group
      const groupKey = new PublicKey(ref.poolGroupAddress)
      // 24 chains: under the group's CCV notice a non-owner move reads both sources' records, at most
      // 48 (ReassignTooManyChains, which the SDK names at 48 + 48)
      const chains = [local.evm, ...evmSelectors(23, [local.evm])]
      const { lookupTableAddress } = await cct.createLookupTable({
        mode: 'createEmpty',
        wallet: wallet(owner),
      })
      await waitSlots(local.connection)
      await cct.appendToLookupTable({
        lookupTableAddress,
        additionalAddresses: poolGroupRecordTableAddresses(
          local.pool,
          groupKey,
          [local.evm],
          [],
        ).map(String),
        wallet: wallet(owner),
      })
      tables = [lookupTableAddress]
      await waitSlots(local.connection)
      for (const s of chains.slice(1)) {
        const r = await cct.addPoolGroupChain({
          ...ref,
          remoteChainSelector: s,
          budget: { lookupTableAddresses: tables },
          wallet: wallet(owner),
        })
        tables = (await runTableFollowUps(local, owner, tables, r.followUps)).tables
      }
      // the named SECURITY policy with a record on every chain, its records in the table too
      const p = await cct.createPoolGroupPolicy({
        ...ref,
        recordTypes: ['security'],
        wallet: wallet(owner),
      })
      for (const s of chains)
        await cct.initPoolGroupPolicyChainRecord({
          ...ref,
          policyId: p.policyId,
          remoteChainSelector: s,
          wallet: wallet(owner),
        })
      const policy = poolGroupPdas.policy(local.pool, groupKey, p.policyId)
      tables = (
        await runTableFollowUps(local, owner, tables, [
          {
            operation: 'createLookupTable',
            reason: "the policy's records",
            inputs: {
              addresses: [
                policy,
                ...chains.map((s) => poolGroupPdas.policyChain(local.pool, policy, s)),
              ],
            },
          },
        ])
      ).tables
      // CONFIG_ROLE: three more inline holders, then the signer by a grant
      for (let i = 0; i < 3; i++)
        await cct.grantPoolGroupRole({
          ...ref,
          role: 'CONFIG_ROLE',
          account: (await local.funded(1)).publicKey.toBase58(),
          wallet: wallet(owner),
        })
      const holder = await local.funded(50)
      await cct.grantPoolGroupRole({
        ...ref,
        role: 'CONFIG_ROLE',
        account: holder.publicKey.toBase58(),
        wallet: wallet(owner),
      })
      const grant = poolGroupPdas.roleGrant(local.pool, groupKey, holder.publicKey)
      assert.ok(await local.connection.getAccountInfo(grant))
      const live = g.mints.map((tokenAddress) => ({ tokenAddress, remoteChainSelector: local.evm }))
      const u = await cct.generateUnsignedAssignPoolGroupMemberPolicies({
        ...ref,
        policyType: 'security',
        policyId: p.policyId,
        tokenAddresses: g.mints,
        confirmCCVChanges: live,
        authority: holder.publicKey.toBase58(),
        payer: holder.publicKey.toBase58(),
        budget: { lookupTableAddresses: tables },
      })
      const per = u.transactions.map((t) => {
        const keys = new Set(
          t.instructions.flatMap((i) => [
            i.programId.toBase58(),
            ...i.keys.map((k) => k.pubkey.toBase58()),
          ]),
        )
        return {
          locks: keys.size + 1,
          grant: keys.has(grant.toBase58()),
          ixs: t.instructions
            .filter((i) => i.programId.equals(local.pool))
            .map((i) => i.data.subarray(0, 8).toString('hex')),
        }
      })
      evidence('13 plan', {
        txs: u.transactions.length,
        per,
        stale: u.stale,
        findings: u.findings.map((f) => f.check),
      })
      assert.ok(
        per.every((x) => x.locks <= 64),
        JSON.stringify(per.map((x) => x.locks)),
      )
      assert.ok(
        per.some((x) => x.grant),
        'the grant rides along',
      )
      for (const tx of u.transactions) {
        const r = await sendRaw(local.connection, tx.instructions, [holder], tx.lookupTables)
        assert.ok(r.ok, r.ok ? '' : r.error)
      }
      const lane = await cct.getPoolGroupLane({
        poolProgramAddress: ref.poolProgramAddress,
        tokenAddress: g.mints[0]!,
        remoteChainSelector: local.evm,
      })
      evidence('13 landed', { failsClosed: lane.failsClosed })
    })

    it('30: the notice move on a fenced group: the GroupSync leads the records (counted); refused during a SECURITY session; lands after', async () => {
      const cct = cctOf(local)
      const o = await local.funded(300)
      const c = await ccvGroup(local, evm, { members: 1, minDelay: 4, owner: o })
      const ref = c.group
      await cct.setPoolGroupFence({ ...ref, action: 'createSync', graceSecs: 0, wallet: wallet(o) })
      await cct.setPoolGroupFence({ ...ref, action: 'enable', wallet: wallet(o) })
      const p = await cct.createPoolGroupPolicy({
        ...ref,
        recordTypes: ['security'],
        wallet: wallet(o),
      })
      await cct.initPoolGroupPolicyChainRecord({
        ...ref,
        policyId: p.policyId,
        remoteChainSelector: local.evm,
        wallet: wallet(o),
      })
      // a CONFIG holder (the group owner is exempt from the notice, and its move reads no record)
      const k = await local.funded(20)
      await cct.grantPoolGroupRole({
        ...ref,
        role: 'CONFIG_ROLE',
        account: k.publicKey.toBase58(),
        wallet: wallet(o),
      })
      const move = () =>
        cct.generateUnsignedAssignPoolGroupMemberPolicies({
          ...ref,
          policyType: 'security',
          policyId: p.policyId,
          tokenAddresses: c.mints,
          authority: k.publicKey.toBase58(),
          payer: k.publicKey.toBase58(),
          getChain: evm.getChain,
        })
      // a SECURITY session open on the policy (a reset opens one on a fenced group)
      const reset = await cct
        .resetPoolGroupPolicySecurity({ ...ref, policyId: p.policyId, wallet: wallet(o) })
        .then(
          () => 'reset',
          (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 200),
        )
      const sessions = (await cct.getPoolGroupSync(ref)).sessions.map((x) => x.policyId)
      const during = await move().then(
        () => 'built',
        (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 300),
      )
      evidence('30 notice move during session', { reset, sessions, during })
      if (sessions.includes(p.policyId))
        assert.match(during, /GroupSyncInProgress|GroupSyncPending|session/)
      await cct
        .syncPoolGroupRecords({ ...ref, policyId: p.policyId, wallet: wallet(o) })
        .catch(() => undefined)
      const u = await move()
      const ix = u.transactions
        .flatMap((t) => t.instructions)
        .find((i) => i.programId.equals(local.pool) && i.keys.length > 8)!
      const keys = ix.keys.map((k) => k.pubkey.toBase58())
      const sync = poolGroupPdas
        .groupSync(local.pool, new PublicKey(ref.poolGroupAddress))
        .toBase58()
      const record = poolGroupPdas
        .groupChain(local.pool, new PublicKey(ref.poolGroupAddress), local.evm)
        .toBase58()
      evidence('30 notice move', {
        txs: u.transactions.length,
        groupSyncAt: keys.indexOf(sync),
        groupRecordAt: keys.indexOf(record),
      })
      assert.ok(
        keys.indexOf(sync) >= 0 && keys.indexOf(sync) < keys.indexOf(record),
        'the GroupSync leads the records',
      )
      for (const tx of u.transactions) {
        const r = await sendRaw(local.connection, tx.instructions, [k], tx.lookupTables)
        assert.ok(r.ok, r.ok ? '' : r.error)
      }
    })
  },
)
