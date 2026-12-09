/**
 * 2i release gate (note 40): SECURITY, hooks, engines and role grants on the local validator,
 * against the final 2i program (7915cf6 sources, v1 build) and the test policy engine built at
 * 8047eab (rules version 2, `post_fee_cap`). Items 5, 6, 7, 8, 11, 20, 39 and F-21 of the
 * deferred fork list (35-implementation-S11.md, 35-recheck-S11-phase3.md).
 *
 * Every write is an SDK facade call landed on the validator; refusals are asserted by the SDK's
 * parameter error or by the program's error name. Sends are core `simulateLockOrBurn` (the
 * Router's pool call, simulated with its signer stood in), whose verdict is the pool's (or the
 * engine's) own error.
 *
 * Run: `FORK_TESTS=1 node --test src/cct/solana/pool-group/gate2i-security.fork.test.ts`
 */

import assert from 'node:assert/strict'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'

import { BN } from '@coral-xyz/anchor'
import { Keypair, PublicKey, SystemProgram, TransactionInstruction } from '@solana/web3.js'

import '../../../index.ts'
import { CCIPSourcePoolRevertError } from '../../../errors/index.ts'
import { networkInfo } from '../../../networks.ts'
import SELECTORS from '../../../selectors.ts'
import { KNOWN_SOLANA_POLICY_ENGINE_ERRORS } from '../../../solana/policy-engine-errors.ts'
import {
  deriveTokenPoolChainConfigOverridePda,
  deriveTokenPoolChainConfigV2Pda,
} from '../../../solana/token-pool.ts'
import { CCTParamsInvalidError } from '../../errors.ts'
import { deriveTokenPoolChainConfigPda, deriveTokenPoolConfigPda } from '../programs/token-pool.ts'
import { type EvmRemoteMock, startEvmRemote } from './__tests__/evm-remote-mock.ts'
import {
  LOCAL_ENGINE,
  decodeRulesExt,
  keysOf,
  localInitRulesIx,
  localReassignIx,
  localRulesAddress,
  localSetExtIx,
  sendIxs,
  sendUnsigned,
} from './__tests__/local-2i-engine.ts'
import {
  type DrivenGroup,
  type LocalGroup,
  cctOf,
  drivenGroup,
  newGroup,
} from './__tests__/local-2i-group.ts'
import {
  type Local2i,
  GATE_DIR,
  LOCAL_PROGRAMS,
  POOL_GROUPS_2I_SO,
  hasLocal2i,
  startLocal2i,
  stopAll,
  wallet,
} from './__tests__/local-2i.ts'
import { poolGroupPdas, poolGroupRecordTableAddresses } from './accounts.ts'
import { createPoolGroupProgram } from './program.ts'

const DEVNET_ENGINE = '6iuNYxUmSvhJUpr7foLyPAeVGK9gbbzUVeMXcYoSxkdb'
/** The local engine's errors are the Devnet test engine's (same IDL): named through the resolver. */
const engineErrors = (id: string) =>
  id === LOCAL_ENGINE.toBase58() ? KNOWN_SOLANA_POLICY_ENGINE_ERRORS.get(DEVNET_ENGINE) : undefined
const FUJI = networkInfo('avalanche-testnet-fuji').chainSelector

const isParam = (param: string | RegExp, reason?: RegExp) => (e: unknown) =>
  e instanceof CCTParamsInvalidError &&
  (typeof param === 'string' ? e.context.param === param : param.test(String(e.context.param))) &&
  (!reason ||
    reason.test(
      String(e.message) +
        JSON.stringify(e.context, (_, v: unknown) => (typeof v === 'bigint' ? v.toString() : v)),
    ))

/** A send of `amount` by `sender`, simulated as the Router calls the pool: `ok` or the error name. */
async function send(
  local: Local2i,
  mint: string,
  amount: bigint,
  sender: PublicKey,
): Promise<string> {
  try {
    await local.chain.simulateLockOrBurn({
      onRamp: local.router.toBase58(),
      destChainSelector: local.evm,
      token: mint,
      amount,
      originalSender: sender.toBase58(),
      receiver: `0x${'11'.repeat(20)}`,
      policyEngineErrors: engineErrors,
    })
    return 'ok'
  } catch (err) {
    if (err instanceof CCIPSourcePoolRevertError) {
      const name: unknown = err.context.error
      return typeof name === 'string' ? name : err.message
    }
    return `error: ${err instanceof Error ? err.message : String(err)}`
  }
}

/** A fresh test-engine rules account for `group` (admin `admin`), with `ext` written. */
async function newRules(
  local: Local2i,
  admin: Keypair,
  group: string,
  ext: Parameters<typeof localSetExtIx>[2] = {},
): Promise<PublicKey> {
  const id = Keypair.generate().publicKey
  const rules = localRulesAddress(id)
  const r = await sendIxs(
    local.connection,
    [
      localInitRulesIx(admin.publicKey, id, {
        poolProgram: local.pool,
        group: new PublicKey(group),
      }),
      localSetExtIx(admin.publicKey, rules, ext),
    ],
    [admin],
  )
  assert.ok(r.ok, `rules created: ${JSON.stringify(r)}`)
  return rules
}

/** The a12 commitment PDA of (program, list) under the pool program. */
const commitmentAddress = (pool: PublicKey, program: PublicKey, list: PublicKey) =>
  poolGroupPdas.externalBlocklist(pool, program, list)

/** `ix`'s keys with every `from` replaced by `to` (a mutant of an SDK-built instruction). */
const swapKey = <
  T extends { keys: { pubkey: PublicKey; isSigner: boolean; isWritable: boolean }[] },
>(
  ix: T,
  from: PublicKey,
  to: PublicKey,
): T => ({
  ...ix,
  keys: ix.keys.map((k) => (k.pubkey.equals(from) ? { ...k, pubkey: to } : k)),
})

describe(
  'gate 2i: security, hooks, engines, grants (items 5, 6, 7a, 8, 11, 20, 39, F-21)',
  {
    skip: !hasLocal2i(),
    timeout: 1_800_000,
  },
  () => {
    let local: Local2i
    let evm: EvmRemoteMock
    let dg: DrivenGroup
    let group: LocalGroup
    let owner: Keypair
    let record: PublicKey
    let engineRules: PublicKey
    const sec = Keypair.generate()
    let policyP: number

    before(async () => {
      local = await startLocal2i()
      evm = await startEvmRemote()
      dg = await drivenGroup(local, evm, { members: 2 })
      ;({ group, owner } = dg)
      record = poolGroupPdas.groupChain(
        local.pool,
        new PublicKey(group.poolGroupAddress),
        local.evm,
      )
      await local.fund(sec.publicKey, 50)
    })
    after(async () => {
      await stopAll(evm, local)
    })

    it('baseline: a driven lane sends', async () => {
      assert.equal(await send(local, dg.mints[0]!, 1_000_000n, owner.publicKey), 'ok')
    })

    it('F-21 + 7a: a new engine is attached scoped; its post_fee_cap refuses a send whose post-fee amount exceeds it (PostFeeCapExceeded named by simulateLockOrBurn)', async () => {
      const cct = cctOf(local)
      // 1,000,000 units at the record's 10 BPS fee: 999,000 after the fee
      engineRules = await newRules(local, owner, group.poolGroupAddress, { postFeeCap: 500_000n })
      // on the group default (the chain record inherits SECURITY from it: SecurityInheritsDefault)
      await cct.setPoolGroupPolicyEngine({
        ...group,
        engine: {
          program: LOCAL_ENGINE.toBase58(),
          staticAccounts: [engineRules.toBase58()],
          writableStatics: [0],
          onSend: true,
          onReceive: true,
        },
        getChain: evm.getChain,
        wallet: wallet(owner),
      })
      const hooks = await cct.getPoolGroupHooks({ ...group, record: group.poolGroupAddress })
      // 7a: a new attachment on 2i is scoped (ENGINE_SCOPED_AUTHORITY), and the engine latched
      assert.ok(hooks.scopedHookAuthority, 'scoped hook authority set')
      assert.equal(hooks.hook?.policyEngine?.scopedAuthority, true)
      // the chain record follows the default: the lanes' SECURITY source carries the engine
      const onRecord = await cct.getPoolGroupHooks({ ...group, record: record.toBase58() })
      assert.equal(onRecord.hook?.policyEngine?.staticAccounts[0], engineRules.toBase58())
      const ext = decodeRulesExt((await local.connection.getAccountInfo(engineRules))!.data)
      assert.equal(ext.version, 2)
      assert.equal(ext.postFeeCap, 500_000n)
      assert.equal(ext.scopedLatch, true, 'the scoped attach latched the rules')

      assert.equal(
        await send(local, dg.mints[0]!, 1_000_000n, owner.publicKey),
        'PostFeeCapExceeded',
      )
      // bites: a send whose post-fee amount is under the cap passes (499,500 after the fee)
      assert.equal(await send(local, dg.mints[0]!, 500_000n, owner.publicKey), 'ok')
      // and the boundary is the post-fee amount, not the pre-fee one: 500,400 pre-fee → 499,900 post
      assert.equal(await send(local, dg.mints[0]!, 500_400n, owner.publicKey), 'ok')
      // the cap lifted (0 = none): the large send passes
      const r = await sendIxs(
        local.connection,
        [localSetExtIx(owner.publicKey, engineRules, { scopedLatch: true })],
        [owner],
      )
      assert.ok(r.ok)
      assert.equal(await send(local, dg.mints[0]!, 1_000_000n, owner.publicKey), 'ok')
    })

    it('item 6 (a19): a fee-cap raise lands and carries every chain record', async () => {
      const cct = cctOf(local)
      await cct.addPoolGroupChain({ ...group, remoteChainSelector: FUJI, wallet: wallet(owner) })
      const before = await cct.getPoolGroup(group)
      const next = before.maxBpsFee + 500
      const unsigned = await cct.generateUnsignedSetPoolGroupSettings({
        ...group,
        maxBpsFee: next,
        payer: owner.publicKey.toBase58(),
      })
      const keys = new Set(unsigned.transactions.flatMap((t) => [...keysOf(t)]))
      for (const selector of before.remoteChainSelectors)
        assert.ok(
          keys.has(
            poolGroupPdas
              .groupChain(local.pool, new PublicKey(group.poolGroupAddress), selector)
              .toBase58(),
          ),
          `record of ${selector} passed`,
        )
      for (const tx of unsigned.transactions) {
        const r = await sendUnsigned(local.connection, tx, [owner])
        assert.ok(r.ok, JSON.stringify(r))
      }
      assert.equal((await cct.getPoolGroup(group)).maxBpsFee, next)
      // the 10,000-BPS bound stays: 10,000 is refused client-side
      await assert.rejects(
        cct.generateUnsignedSetPoolGroupSettings({
          ...group,
          maxBpsFee: 10_000,
          payer: owner.publicKey.toBase58(),
        }),
        isParam(/maxBpsFee/),
      )
    })

    it('item 6 (a6, a4): skip_detach and activate-now by a SECURITY holder are refused client-side and by the program', async () => {
      const cct = cctOf(local)
      await cct.grantPoolGroupRole({
        ...group,
        role: 'SECURITY_ROLE',
        account: sec.publicKey.toBase58(),
        wallet: wallet(owner),
      })
      const other = await newRules(local, owner, group.poolGroupAddress)
      const engine = {
        program: LOCAL_ENGINE.toBase58(),
        staticAccounts: [other.toBase58()],
        writableStatics: [0],
        onSend: true,
        onReceive: true,
      }
      // a6, client-side
      await assert.rejects(
        cct.generateUnsignedSetPoolGroupPolicyEngine({
          ...group,
          engine,
          skipDetach: true,
          authority: sec.publicKey.toBase58(),
          payer: sec.publicKey.toBase58(),
          getChain: evm.getChain,
        }),
        // the a6 refusal by name (not the authority gate, which also refuses a stranger)
        isParam('skipDetach', /group owner's .*2i a6/),
      )
      // a6, the program: the owner's build, signed by the SECURITY holder instead
      const built = await cct.generateUnsignedSetPoolGroupPolicyEngine({
        ...group,
        engine,
        skipDetach: true,
        payer: owner.publicKey.toBase58(),
        getChain: evm.getChain,
      })
      const tx = built.transactions[0]!
      const mutated = tx.instructions.map((ix) => swapKey(ix, owner.publicKey, sec.publicKey))
      const r = await sendIxs(local.connection, mutated, [sec], tx.lookupTables ?? [])
      assert.equal(r.ok, false)
      assert.ok(/Unauthorized|SkipDetach/.test(r.error), r.error)
      a6Program = r.error
      // control: the owner's own build lands (the instruction was valid)
      const ok = await sendUnsigned(local.connection, tx, [owner])
      assert.ok(ok.ok, JSON.stringify(ok))

      // a4, client-side
      const lists = { outbound: ['default'], inbound: ['default'] }
      await assert.rejects(
        cct.generateUnsignedActivatePoolGroupCCVsNow({
          ...group,
          ...lists,
          authority: sec.publicKey.toBase58(),
          payer: sec.publicKey.toBase58(),
          getChain: evm.getChain,
        }),
        isParam(/authority/),
      )
      const builtNow = await cct.generateUnsignedActivatePoolGroupCCVsNow({
        ...group,
        ...lists,
        payer: owner.publicKey.toBase58(),
        getChain: evm.getChain,
      })
      const txNow = builtNow.transactions[0]!
      const rNow = await sendIxs(
        local.connection,
        txNow.instructions.map((ix) => swapKey(ix, owner.publicKey, sec.publicKey)),
        [sec],
        txNow.lookupTables ?? [],
      )
      assert.equal(rNow.ok, false)
      a4Program = rNow.error
    })
    let a6Program = ''
    let a4Program = ''
    it('item 6: evidence', () => {
      console.log(
        `EVIDENCE item 6: a6 program refusal ${a6Program}; a4 program refusal ${a4Program}`,
      )
    })

    it('item 11: a per-lane SECURITY move of a driven lane is refused by the SDK and by the program (LaneGroupDriven)', async () => {
      const cct = cctOf(local)
      const mint = dg.mints[0]!
      const d = { kind: 'default' } as const
      await assert.rejects(
        cct.generateUnsignedAssignPoolGroupLanePolicies({
          ...group,
          remoteChainSelector: local.evm,
          tokenAddresses: [mint],
          typeSource: {
            connection: d,
            remotePool: d,
            fee: d,
            destOverhead: d,
            rateLimit: d,
            security: { kind: 'inline' },
          },
          payer: owner.publicKey.toBase58(),
        }),
        isParam(/./, /LaneGroupDriven/),
      )
      // the program: the same assignment built from the IDL, bypassing the SDK
      const program = createPoolGroupProgram(local.chain, local.pool, owner.publicKey)
      const m = new PublicKey(mint)
      const ix = await program.methods
        .assignLanePolicies({
          remoteChainSelector: new BN(local.evm.toString()),
          typeSource: [1, 1, 1, 0, 1, 1],
          policySlots: [PublicKey.default, PublicKey.default, PublicKey.default, PublicKey.default],
          recordCount: 0,
          trustedPoolsSource: null,
          extraPolicySlots: [PublicKey.default, PublicKey.default],
          followMember: false,
        })
        .accountsStrict({
          group: new PublicKey(group.poolGroupAddress),
          groupChainPolicy: record,
          authority: owner.publicKey,
          systemProgram: SystemProgram.programId,
          eventAuthority: PublicKey.findProgramAddressSync(
            [Buffer.from('__event_authority')],
            local.pool,
          )[0],
          program: local.pool,
        })
        .remainingAccounts([
          { pubkey: deriveTokenPoolConfigPda(local.pool, m), isSigner: false, isWritable: false },
          {
            pubkey: deriveTokenPoolChainConfigPda(local.pool, local.evm, m),
            isSigner: false,
            isWritable: true,
          },
          {
            pubkey: deriveTokenPoolChainConfigV2Pda(local.pool, local.evm, m),
            isSigner: false,
            isWritable: true,
          },
          {
            pubkey: deriveTokenPoolChainConfigOverridePda(local.pool, local.evm, m),
            isSigner: false,
            isWritable: true,
          },
        ])
        .instruction()
      const r = await sendIxs(local.connection, [ix], [owner])
      assert.equal(r.ok, false)
      assert.equal(r.error, 'LaneGroupDriven')
    })

    it('item 20 (MJ-4): an owner SECURITY move of live driven lanes onto other CCVs requires confirmCCVChanges', async () => {
      const cct = cctOf(local)
      const created = await cct.createPoolGroupPolicy({
        ...group,
        recordTypes: ['security'],
        wallet: wallet(owner),
      })
      policyP = created.policyId
      await cct.initPoolGroupPolicyChainRecord({
        ...group,
        policyId: policyP,
        remoteChainSelector: local.evm,
        wallet: wallet(owner),
      })
      const cv = LOCAL_PROGRAMS.committeeVerifier
      await cct.activatePoolGroupCCVsNow({
        ...group,
        policyId: policyP,
        remoteChainSelector: local.evm,
        outbound: ['default', cv],
        inbound: ['default', cv],
        wallet: wallet(owner),
      })
      const mint = dg.mints[1]!
      const lane = { tokenAddress: mint, remoteChainSelector: local.evm }
      await assert.rejects(
        cct.generateUnsignedAssignPoolGroupMemberPolicies({
          ...group,
          policyType: 'security',
          policyId: policyP,
          tokenAddresses: [mint],
          payer: owner.publicKey.toBase58(),
          getChain: evm.getChain,
        }),
        isParam(/./, /confirmCCVChanges/),
      )
      await cct.assignPoolGroupMemberPolicies({
        ...group,
        policyType: 'security',
        policyId: policyP,
        tokenAddresses: [mint],
        confirmCCVChanges: [lane],
        getChain: evm.getChain,
        wallet: wallet(owner),
      })
      const after = await cct.getPoolGroupLane({
        poolProgramAddress: group.poolProgramAddress,
        tokenAddress: mint,
        remoteChainSelector: local.evm,
      })
      assert.equal(
        after.typeSource?.security.kind,
        'policy',
        JSON.stringify(after.typeSource?.security),
      )
    })

    it('item 5: a fifth holder via a grant (owner pays); the grant-only holder signs a gated write (grant appended, snapshot re-checks ok); a revoke refunds the payer', async () => {
      const cct = cctOf(local)
      const g = new PublicKey(group.poolGroupAddress)
      const inline = [Keypair.generate(), Keypair.generate(), Keypair.generate()]
      for (const k of inline)
        await cct.grantPoolGroupRole({
          ...group,
          role: 'FEE_ROLE',
          account: k.publicKey.toBase58(),
          wallet: wallet(owner),
        })
      const fifth = await local.funded(20)
      const grantPda = poolGroupPdas.roleGrant(local.pool, g, fifth.publicKey)
      assert.equal(await local.connection.getAccountInfo(grantPda), null)
      const ownerBefore = await local.connection.getBalance(owner.publicKey)
      await cct.grantPoolGroupRole({
        ...group,
        role: 'FEE_ROLE',
        account: fifth.publicKey.toBase58(),
        wallet: wallet(owner),
      })
      const grant = await local.connection.getAccountInfo(grantPda)
      assert.ok(grant, 'the fifth holder holds FEE_ROLE through a GroupRoleGrant')
      const ownerAfterGrant = await local.connection.getBalance(owner.publicKey)
      assert.ok(ownerBefore - ownerAfterGrant >= grant.lamports, 'the owner paid the grant rent')
      const holders = await cct.getPoolGroupRoleHolders({ ...group, role: 'FEE_ROLE' })
      assert.equal(holders.holders.length, 5)
      assert.equal(holders.holders[4], fifth.publicKey.toBase58())

      // the grant-only holder signs a gated write (a FEE default write): the grant rides along
      const unsigned = await cct.generateUnsignedSetPoolGroupDefault({
        ...group,
        section: { recordType: 'fee', finalityFeeUSDCents: 30 },
        authority: fifth.publicKey.toBase58(),
        payer: fifth.publicKey.toBase58(),
        getChain: evm.getChain,
      })
      const tx = unsigned.transactions[0]!
      assert.ok(keysOf(tx).has(grantPda.toBase58()), 'the grant is appended')
      const check = await cct.checkPoolGroupSnapshot({
        ...group,
        snapshot: unsigned.snapshot!,
        transaction: tx,
      })
      assert.equal(check.ok, true, JSON.stringify(check))
      // bites: the same transaction without the grant is refused by the program
      const noGrant = tx.instructions.map(
        (ix) =>
          new TransactionInstruction({
            programId: ix.programId,
            data: ix.data,
            keys: ix.keys.filter((k) => !k.pubkey.equals(grantPda)),
          }),
      )
      const refused = await sendIxs(local.connection, noGrant, [fifth], tx.lookupTables ?? [])
      assert.equal(refused.ok, false)
      item5NoGrant = refused.error
      const landed = await sendUnsigned(local.connection, tx, [fifth])
      assert.ok(landed.ok, JSON.stringify(landed))

      // revoke: the grant empties and closes, the rent back to its payer (the owner)
      const ownerBeforeRevoke = await local.connection.getBalance(owner.publicKey)
      await cct.revokePoolGroupRole({
        ...group,
        role: 'FEE_ROLE',
        account: fifth.publicKey.toBase58(),
        wallet: wallet(owner),
      })
      assert.equal(await local.connection.getAccountInfo(grantPda), null)
      const refund = (await local.connection.getBalance(owner.publicKey)) - ownerBeforeRevoke
      assert.ok(refund > grant.lamports - 20_000, `refund ${refund} ~ rent ${grant.lamports}`)
      item5Refund = `${refund} (rent ${grant.lamports})`
    })
    let item5NoGrant = ''
    let item5Refund = ''

    it('item 39: a grant-only CONFIG holder runs assignPoolGroupMemberPolicies (its grant attached)', async () => {
      const cct = cctOf(local)
      const g = new PublicKey(group.poolGroupAddress)
      // a named FEE policy with a runnable record for the chain (so the lanes stay live)
      const f = await cct.createPoolGroupPolicy({
        ...group,
        recordTypes: ['fee'],
        wallet: wallet(owner),
      })
      await cct.initPoolGroupPolicyChainRecord({
        ...group,
        policyId: f.policyId,
        remoteChainSelector: local.evm,
        wallet: wallet(owner),
      })
      await cct.editPoolGroupPolicyChainRecord({
        ...group,
        policyId: f.policyId,
        remoteChainSelector: local.evm,
        section: {
          recordType: 'fee',
          isEnabled: true,
          finalityFeeUSDCents: 30,
          fastFinalityFeeUSDCents: 40,
          finalityTransferFeeBps: 20,
          fastFinalityTransferFeeBps: 20,
        },
        detachFromPolicyDefault: true,
        wallet: wallet(owner),
      })
      for (let i = 0; i < 3; i++)
        await cct.grantPoolGroupRole({
          ...group,
          role: 'CONFIG_ROLE',
          account: Keypair.generate().publicKey.toBase58(),
          wallet: wallet(owner),
        })
      const c5 = await local.funded(20)
      await cct.grantPoolGroupRole({
        ...group,
        role: 'CONFIG_ROLE',
        account: c5.publicKey.toBase58(),
        wallet: wallet(owner),
      })
      const grantPda = poolGroupPdas.roleGrant(local.pool, g, c5.publicKey)
      assert.ok(await local.connection.getAccountInfo(grantPda))
      const mint = dg.mints[0]!
      const unsigned = await cct.generateUnsignedAssignPoolGroupMemberPolicies({
        ...group,
        policyType: 'fee',
        policyId: f.policyId,
        tokenAddresses: [mint],
        authority: c5.publicKey.toBase58(),
        payer: c5.publicKey.toBase58(),
        getChain: evm.getChain,
      })
      for (const tx of unsigned.transactions) {
        assert.ok(keysOf(tx).has(grantPda.toBase58()), 'grant attached')
        const r = await sendUnsigned(local.connection, tx, [c5])
        assert.ok(r.ok, JSON.stringify(r))
      }
      const lane = await cct.getPoolGroupLane({
        poolProgramAddress: group.poolProgramAddress,
        tokenAddress: mint,
        remoteChainSelector: local.evm,
      })
      assert.equal(lane.typeSource?.fee.kind, 'policy', JSON.stringify(lane.typeSource?.fee))
      // the lane runs on the named record: a send passes
      assert.equal(await send(local, mint, 1_000n, owner.publicKey), 'ok')
    })

    it('item 8 (a12): an external blocklist on the chain record: commitment created, a listed sender blocked, the list handed to another program fails closed', async () => {
      const cct = cctOf(local)
      const mint = dg.mints[0]!
      const blocked = Keypair.generate()
      // the engine off the record first (its cap would not matter, but keep the send path minimal)
      await cct.setPoolGroupPolicyEngine({
        ...group,
        engine: null,
        getChain: evm.getChain,
        wallet: wallet(owner),
      })
      const list = await newRules(local, owner, group.poolGroupAddress, {
        blocked: [blocked.publicKey.toBytes()],
      })
      const external = { program: LOCAL_ENGINE.toBase58(), list: list.toBase58() }

      const expectedCommitment = commitmentAddress(local.pool, LOCAL_ENGINE, list)
      // the write on live lanes: the SDK's post-write lane check reads the commitment before it
      // exists (SDK finding: HOOK_CALLER_MISSING on a commitment the same write creates)
      const live = await cct
        .generateUnsignedSetPoolGroupHookConfig({
          ...group,
          externalBlocklist: external,
          payer: owner.publicKey.toBase58(),
          getChain: evm.getChain,
        })
        .then(
          () => 'built',
          (e: unknown) =>
            e instanceof CCTParamsInvalidError ? String(e.message) : `other: ${String(e)}`,
        )
      item8Live = live
      // the lane-mode write lists the chain's existing driven lanes as admitted (SDK finding: a
      // pause-only write asks acknowledgeLiveAdmission)
      const chainLanes = {
        ...group,
        remoteChainSelector: local.evm,
        getChain: evm.getChain,
        wallet: wallet(owner),
        acknowledgeLiveAdmission: dg.mints.map((tokenAddress) => ({
          tokenAddress,
          remoteChainSelector: local.evm,
        })),
      }
      // fixed in 108a0dcb (gate 40): the write on live lanes builds; before, HOOK_CALLER_MISSING
      assert.equal(live, 'built')
      void chainLanes
      // bites (account mutant): the SDK's build with its commitment replaced by the list itself
      const built = await cct.generateUnsignedSetPoolGroupHookConfig({
        ...group,
        externalBlocklist: external,
        payer: owner.publicKey.toBase58(),
        getChain: evm.getChain,
      })
      const tx = built.transactions[0]!
      const commitmentGuess = tx.instructions
        .flatMap((ix) => ix.keys)
        .find((k) => k.pubkey.equals(expectedCommitment))
      assert.ok(commitmentGuess, 'the SDK passes the commitment PDA')
      const mutant = await sendIxs(
        local.connection,
        tx.instructions.map((ix) => swapKey(ix, commitmentGuess.pubkey, list)),
        [owner],
        tx.lookupTables ?? [],
      )
      assert.equal(mutant.ok, false)
      item8Mutant = mutant.error
      // second mutant: the list account dropped (replaced by a stranger key)
      const mutant2 = await sendIxs(
        local.connection,
        tx.instructions.map((ix) => swapKey(ix, list, Keypair.generate().publicKey)),
        [owner],
        tx.lookupTables ?? [],
      )
      assert.equal(mutant2.ok, false)
      item8Mutant += ` / list swapped: ${mutant2.error}`

      const landed = await sendUnsigned(local.connection, tx, [owner])
      assert.ok(landed.ok, JSON.stringify(landed))
      // the commitment exists, owned by the pool program
      const commitmentInfo = await local.connection.getAccountInfo(expectedCommitment)
      assert.ok(
        commitmentInfo?.owner.equals(local.pool),
        'the commitment account exists, owned by the pool program',
      )
      // the view (getPoolGroupHooks) on the group default and on the chain record that follows it.
      // strict since 108a0dcb (gate 40): before, the commitment was read as a pool hook list
      for (const rec of [group.poolGroupAddress, record.toBase58()]) {
        const hooks = await cct.getPoolGroupHooks({ ...group, record: rec }).catch((e: unknown) => {
          // fixed in 108a0dcb (gate 40): before, "is not a hook list"
          item8View += `${rec === record.toBase58() ? 'record' : 'default'}: ${String(e)}; `
          throw e
        })
        assert.ok(hooks.external, 'the external list is read')
        assert.equal(hooks.external.list, list.toBase58())
        assert.equal(hooks.external.program, LOCAL_ENGINE.toBase58())
        assert.ok(hooks.hookFlags !== 0)
        assert.equal(
          hooks.hook?.blocklist,
          expectedCommitment.toBase58(),
          'the record names the commitment, not the list',
        )
      }

      assert.equal(await send(local, mint, 1_000n, blocked.publicKey), 'LocalAddressBlocked')
      assert.equal(await send(local, mint, 1_000n, owner.publicKey), 'ok')
      // the list handed to another program: the pinned commitment no longer matches
      const r = await sendIxs(
        local.connection,
        [localReassignIx(owner.publicKey, list, local.router)],
        [owner],
      )
      assert.ok(r.ok, JSON.stringify(r))
      assert.equal(await send(local, mint, 1_000n, owner.publicKey), 'ExternalBlocklistInvalid')
    })
    let item8Mutant = ''
    let item8Live = ''
    let item8View = ''

    it('evidence', () => {
      console.log(
        `EVIDENCE item 5: no-grant mutant refused ${item5NoGrant}; revoke refund ${item5Refund}`,
      )
      console.log(
        `EVIDENCE item 8: live write: ${item8Live.slice(0, 300)}; commitment-swap mutant refused ${item8Mutant}; view: ${item8View || 'ok'}`,
      )
    })
  },
)

const POOL_2H_SO = join(GATE_DIR, 'stages', 'burnmint_token_pool-7b2843b-local.so')

describe(
  'gate 2i item 7b: an engine attached on 2h stays unscoped on a same-instance edit; the flip detaches first',
  {
    skip: !hasLocal2i(),
    timeout: 1_800_000,
  },
  () => {
    let local: Local2i
    let owner: Keypair
    let group: LocalGroup
    let rules: PublicKey
    const engineOf = (r: PublicKey, onReceive = true) => ({
      program: LOCAL_ENGINE.toBase58(),
      staticAccounts: [r.toBase58()],
      writableStatics: [0],
      onSend: true,
      onReceive,
    })

    before(async () => {
      local = await startLocal2i({ poolSo: POOL_2H_SO })
      owner = await local.funded(200)
      group = await newGroup(local, owner, { feeRecipient: false })
    })
    after(() => stopAll(local))

    it('attached unscoped on 2h (default section and the chain record that inherits it), then the program is upgraded to 2i', async () => {
      const cct = cctOf(local)
      rules = await newRules(local, owner, group.poolGroupAddress)
      await cct.setPoolGroupPolicyEngine({
        ...group,
        engine: engineOf(rules),
        wallet: wallet(owner),
      })
      await local.upgradePool(POOL_GROUPS_2I_SO)
      const f = await cct.getPoolGroupFeatures({ poolProgramAddress: group.poolProgramAddress })
      assert.ok(f.includes('parity2iB3a'), String(f))
      const hooks = await cct.getPoolGroupHooks({ ...group, record: group.poolGroupAddress })
      assert.ok(hooks.hook?.policyEngine, 'the engine survived the upgrade')
      assert.equal(hooks.scopedHookAuthority, null)
      assert.equal(
        decodeRulesExt((await local.connection.getAccountInfo(rules))!.data).scopedLatch,
        false,
      )
    })

    it('a same-instance edit on 2i keeps it unscoped (and detaches nothing)', async () => {
      const cct = cctOf(local)
      const r = await cct.setPoolGroupPolicyEngine({
        ...group,
        engine: engineOf(rules, false),
        wallet: wallet(owner),
      })
      assert.equal(r.detached, false)
      const hooks = await cct.getPoolGroupHooks({ ...group, record: group.poolGroupAddress })
      assert.equal(hooks.hook?.policyEngine?.onReceive, false)
      assert.equal(hooks.scopedHookAuthority, null)
    })

    it('the flip (flipPoolGroupEngineScope) detaches the 2h attach first, skips the detach after, and every section ends scoped', async () => {
      const cct = cctOf(local)
      const sections = []
      const record = poolGroupPdas.groupChain(
        local.pool,
        new PublicKey(group.poolGroupAddress),
        local.evm,
      )
      for (const rec of [group.poolGroupAddress, record.toBase58()]) {
        const h = await cct.getPoolGroupHooks({ ...group, record: rec })
        if (h.hook?.policyEngine) sections.push(rec)
      }
      const r = await cct.flipPoolGroupEngineScope({
        ...group,
        engineProgram: LOCAL_ENGINE.toBase58(),
        wallet: wallet(owner),
      })
      flip = JSON.stringify(r, (_, v: unknown) => (typeof v === 'bigint' ? v.toString() : v))
      // the chain record inherits SECURITY from the default: one section (the default) is flipped,
      // and its write carries the inheriting record
      assert.equal(sections.length, 2)
      assert.deepEqual(r.sections, [{}], flip)
      // the first (only) section detaches the 2h attach: nothing skipped, PolicyEngineSet skipDetach false
      assert.deepEqual(r.skippedDetach, [], flip)
      assert.match(flip, /"skipDetach":false/)
      assert.match(flip, /"writableStatics":65/)
      for (const rec of sections) {
        const h = await cct.getPoolGroupHooks({ ...group, record: rec })
        assert.ok(h.scopedHookAuthority, `${rec} scoped`)
        assert.equal(h.hook?.policyEngine?.scopedAuthority, true)
      }
      assert.equal(
        decodeRulesExt((await local.connection.getAccountInfo(rules))!.data).scopedLatch,
        true,
      )
      // nothing left to flip
      await assert.rejects(
        cct.generateUnsignedFlipPoolGroupEngineScope({
          ...group,
          engineProgram: LOCAL_ENGINE.toBase58(),
          payer: owner.publicKey.toBase58(),
        }),
        CCTParamsInvalidError,
      )
    })
    let flip = ''
    it('evidence 7b', () => console.log(`EVIDENCE item 7b flip: ${flip}`))
  },
)

describe(
  'gate 2i item 7c: an engine swap at 48 records',
  { skip: !hasLocal2i(), timeout: 1_800_000 },
  () => {
    let local: Local2i
    let owner: Keypair
    let group: LocalGroup

    before(async () => {
      local = await startLocal2i()
      owner = await local.funded(500)
      const evmTestnets = Object.values(SELECTORS)
        .filter((v) => v.family === 'EVM' && v.network_type === 'TESTNET' && !v.deprecated)
        .map((v) => v.selector)
      const chains = [local.evm, ...evmTestnets.filter((c) => c !== local.evm)].slice(0, 48)
      assert.equal(chains.length, 48)
      group = await newGroup(local, owner, { chains: chains.slice(0, 24), feeRecipient: false })
      for (const c of chains.slice(24))
        await cctOf(local).addPoolGroupChain({
          ...group,
          remoteChainSelector: c,
          wallet: wallet(owner),
        })
      assert.equal((await cctOf(local).getPoolGroup(group)).remoteChainSelectors.length, 48)
    })
    after(() => stopAll(local))

    it('a default engine written over 48 records, then swapped to another instance (detach the old scoped authority, attach the new): at most 64 locks per transaction, lands', async () => {
      const cct = cctOf(local)
      const a = await newRules(local, owner, group.poolGroupAddress)
      const b = await newRules(local, owner, group.poolGroupAddress)
      const engine = (r: PublicKey) => ({
        program: LOCAL_ENGINE.toBase58(),
        staticAccounts: [r.toBase58()],
        writableStatics: [0],
        onSend: true,
        onReceive: true,
      })
      const report: string[] = []
      // without the record table the 48-record write cannot even be simulated (SDK finding)
      const noTable = await cct
        .generateUnsignedSetPoolGroupPolicyEngine({
          ...group,
          engine: engine(a),
          payer: owner.publicKey.toBase58(),
        })
        .then(
          () => 'built',
          (e: unknown) => String(e instanceof Error ? e.message : e),
        )
      report.push(`no record table: ${noTable.slice(0, 200)}`)
      // the record lookup table the guides prescribe above 24 records
      const selectors = (await cct.getPoolGroup(group)).remoteChainSelectors
      const addresses = poolGroupRecordTableAddresses(
        local.pool,
        new PublicKey(group.poolGroupAddress),
        selectors,
        [],
      )
      const { lookupTableAddress } = await cct.createLookupTable({
        mode: 'createEmpty',
        wallet: wallet(owner),
      })
      for (let i = 0; i < addresses.length; i += 20)
        await cct.appendToLookupTable({
          lookupTableAddress,
          additionalAddresses: addresses.slice(i, i + 20).map((k) => k.toBase58()),
          wallet: wallet(owner),
        })
      const slot = await local.connection.getSlot('confirmed')
      while ((await local.connection.getSlot('confirmed')) <= slot + 1)
        await new Promise((res) => setTimeout(res, 300))
      for (const [name, r] of [
        ['attach A', a],
        ['swap A→B', b],
      ] as const) {
        const unsigned = await cct.generateUnsignedSetPoolGroupPolicyEngine({
          ...group,
          engine: engine(r),
          budget: { lookupTableAddresses: [lookupTableAddress] },
          payer: owner.publicKey.toBase58(),
        })
        for (const tx of unsigned.transactions) {
          const locks = new Set([
            ...keysOf(tx),
            ...tx.instructions.map((i) => i.programId.toBase58()),
            owner.publicKey.toBase58(),
          ]).size
          report.push(`${name}: ${unsigned.transactions.length} tx, ${locks} keys`)
          assert.ok(locks <= 64, `${name}: ${locks} account locks`)
          const res = await sendUnsigned(local.connection, tx, [owner])
          assert.ok(res.ok, `${name}: ${JSON.stringify(res)}`)
        }
      }
      const h = await cct.getPoolGroupHooks({ ...group, record: group.poolGroupAddress })
      assert.equal(h.hook?.policyEngine?.staticAccounts[0], b.toBase58())
      console.log(`EVIDENCE item 7c: ${report.join('; ')}`)
    })
  },
)

void newGroup
