/**
 * SDK S11 phase 1b: the 2i ops and readers through their real paths on a mocked chain (the 2i
 * state reader, the close zone, the external blocklist, the engine-scope flip, fee tokens 5-12,
 * the provider prefix), the v3 registry, the pause-slot planner and the missing-event finding.
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { Keypair, PublicKey, SYSVAR_CLOCK_PUBKEY, TransactionInstruction } from '@solana/web3.js'

import { CCTOperationUnsupportedError, CCTParamsInvalidError } from '../../errors.ts'
import type { SolanaGenerateParams } from '../operation.ts'
import { deriveTokenPoolConfigPda } from '../programs/token-pool.ts'
import {
  type PoolGroupStateTail,
  GROUP_REGISTRY_V3_LEN,
  LANE_LINKED_MARKER,
  POOL_GROUP_REGISTRY_DISCRIMINATOR,
  decodePoolGroupRegistry,
  poolGroupPdas,
} from './accounts.ts'
import { ENGINE_SCOPED_AUTHORITY } from './decode.ts'
import type { PoolGroupEvent } from './events.ts'
import { GROUP_EXIT_NOTICE_DISCRIMINATOR, GROUP_EXIT_NOTICE_LEN } from './exits.ts'
import {
  type Accounts,
  GCP,
  GROUP,
  MINT,
  PROGRAM,
  SEPOLIA,
  account,
  bn,
  chainConfigData,
  chainConfigV2Data,
  chainWith,
  clockData,
  encodeType,
  groupChainData,
  lane,
} from './fixtures.test.helpers.ts'
import {
  feeTokenCap,
  requireFeeTokenList,
  requireStageFeeTokenCap,
} from './operations/fee-tokens.ts'
import { FlipPoolGroupEngineScope, SetPoolGroupHookConfig } from './operations/hook-writes.ts'
import { closeLanesInstructions } from './operations/membership.ts'
import { stampTableFollowUp } from './operations/migration.ts'
import { materializeLaneLayout } from './operations/paused-lanes.ts'
import { pauseSlotPlan } from './operations/token-pause.ts'
import { missingRateLimitEvents } from './operations/transaction-events.ts'
import { readPoolGroup2iState } from './planners/upgrade-status.ts'
import { decodeRoleTable, inlineRoleHolders, roleBit } from './roles.ts'
import type { SetPoolGroupHookConfigParams } from './write-types.ts'

const OWNER = Keypair.generate().publicKey
const key = (n: number) => new PublicKey(Buffer.alloc(32, n))
const SYSVAR_OWNER = new PublicKey('Sysvar1111111111111111111111111111111111111')
const ref = { program: PROGRAM, group: GROUP }

/** A version-3 group (2i ext written when `ext`), one chain (Sepolia). */
function groupData(patch: (v: Record<string, unknown>) => void = () => {}) {
  return account(
    'Group',
    encodeType('Group', (v) => {
      Object.assign(v, {
        version: 3,
        owner: OWNER,
        maxBpsFee: 1000,
        chainSelectors: [bn(SEPOLIA)],
      })
      patch(v)
    }),
  )
}

/** The group, its Sepolia record and the clock. */
function groupAccounts(patch?: (v: Record<string, unknown>) => void): Accounts {
  return new Map([
    [GROUP.toBase58(), { data: groupData(patch), owner: PROGRAM }],
    [GCP.toBase58(), { data: groupChainData({}), owner: PROGRAM }],
    [SYSVAR_CLOCK_PUBKEY.toBase58(), { data: clockData(), owner: SYSVAR_OWNER }],
  ])
}

describe('S11b: GroupRegistry v3 (2i a14, 12 fee tokens)', () => {
  it('decodes a 467-byte registry with up to 12 tokens; a wrong length is refused', () => {
    const data = Buffer.alloc(GROUP_REGISTRY_V3_LEN)
    POOL_GROUP_REGISTRY_DISCRIMINATOR.copy(data, 0)
    data[8] = 3
    GROUP.toBuffer().copy(data, 10)
    data.writeUInt32LE(7, 42)
    data[82] = 6
    for (let i = 0; i < 6; i++)
      key(i + 1)
        .toBuffer()
        .copy(data, 83 + 32 * i)
    const r = decodePoolGroupRegistry(data, 'r')
    assert.equal(r.version, 3)
    assert.equal(r.nextMemberIndex, 7)
    assert.deepEqual(
      r.feeTokens,
      [1, 2, 3, 4, 5, 6].map((n) => key(n).toBase58()),
    )
    assert.throws(() => decodePoolGroupRegistry(data.subarray(0, 211), 'r'))
  })

  it('a list above 4 is refused on 2h and taken up to 12 on 2i', () => {
    const list = Array.from({ length: 6 }, (_, i) => key(i + 1))
    assert.throws(() => requireFeeTokenList('op', list, 4), /a 2i program lists 12/)
    requireFeeTokenList('op', list, 12)
    assert.throws(
      () =>
        requireFeeTokenList(
          'op',
          Array.from({ length: 13 }, (_, i) => key(i + 1)),
          12,
        ),
      /at most 12/,
    )
    // the planners' up-front check by program stage (review B M1)
    const five = list.slice(0, 5).map(String)
    assert.equal(feeTokenCap('2h'), 4)
    assert.equal(feeTokenCap('2i'), 12)
    assert.throws(
      () => requireStageFeeTokenCap('plan', 'feeTokens', '2h', five),
      (e: unknown) => e instanceof CCTParamsInvalidError && /TooManyGroupFeeTokens/.test(e.message),
    )
    requireStageFeeTokenCap('plan', 'feeTokens', '2i', five)
    requireStageFeeTokenCap('plan', 'feeTokens', '2h', 'billing')
  })
})

describe('S11b: the 2i state reader (detect2iState)', () => {
  it('a 2h-shaped group on a 2i program: the steps in order, the rollback window open', async () => {
    // a revision-1 linked lane not stamped, and the records migrated
    const v2 = chainConfigV2Data({
      group: GROUP,
      sources: [1, 1, 1, 1],
      rev1: { remotePool: 1, destOverhead: 1 },
    })
    const accounts = lane({ cc: chainConfigData(LANE_LINKED_MARKER), v2 })
    for (const [k, v] of groupAccounts()) accounts.set(k, v)
    const chain = chainWith(accounts, { features: '2i' })
    const state = await readPoolGroup2iState(chain, ref, [{ mint: MINT, selector: SEPOLIA }])
    assert.equal(state.programStage, '2i')
    assert.equal(state.groupShape, '2h')
    assert.equal(state.hasRoleGrants, false)
    assert.deepEqual(
      state.lanes.map((l) => [l.revision, l.synced]),
      [[1, false]],
    )
    assert.deepEqual(
      state.steps.map((s) => s.operation),
      // the lane takes RATE_LIMIT from its record and has no governed FTF override
      ['initPoolGroupLaneFtfBuckets', 'stampPoolGroupLaneRateLimits'],
    )
    assert.equal(state.rollbackWindow, 'open')
    // nothing read, nothing proved (review A m5)
    assert.equal((await readPoolGroup2iState(chain, ref)).rollbackWindow, 'unknown')
  })

  it('a stamped lane and a written ext close the window; a 2h program reads 2h', async () => {
    const v2 = chainConfigV2Data({
      group: GROUP,
      sources: [1, 1, 1, 1],
      rev1: { remotePool: 1, destOverhead: 1 },
    })
    const base = chainConfigV2Data().length
    v2[base + 180 + 22] = 4 // lane_flags: RATE_LIMIT_SYNCED
    const accounts = lane({ cc: chainConfigData(LANE_LINKED_MARKER), v2 })
    for (const [k, v] of groupAccounts((g) => {
      Object.assign(g.ext as object, { extRevision: 1, roleGrantCount: 2, providerFlags: 1 })
    }))
      accounts.set(k, v)
    // the group has grants: they are listed (none returned here)
    const chain = chainWith(accounts, { features: '2i', getProgramAccounts: async () => [] })
    const s2i = await readPoolGroup2iState(chain, ref, [{ mint: MINT, selector: SEPOLIA }])
    assert.equal(s2i.groupShape, '2i')
    assert.equal(s2i.hasRoleGrants, true)
    assert.equal(s2i.hasRemoteTokenSource, true)
    assert.deepEqual(
      s2i.steps.map((s) => s.operation),
      ['initPoolGroupLaneFtfBuckets'],
    )
    assert.equal(s2i.rollbackWindow, 'closed')
    const s2h = await readPoolGroup2iState(chainWith(groupAccounts()), ref)
    assert.equal(s2h.programStage, '2h')
  })
})

describe('S11b: the 2i close zone (ProviderConfig, States, notices; P-G Step 0)', () => {
  const entry = {
    mint: MINT,
    key: { tokenAddress: MINT.toBase58(), remoteChainSelector: SEPOLIA },
    refs: [],
    metas: [
      { pubkey: poolGroupPdas.groupMember(PROGRAM, MINT), isSigner: false, isWritable: true },
    ],
  }

  it('2i: wallet, then ProviderConfig, the State, the notice (read-only), then the lanes; 2h unchanged', async () => {
    const notice = Buffer.alloc(GROUP_EXIT_NOTICE_LEN)
    GROUP_EXIT_NOTICE_DISCRIMINATOR.copy(notice, 0)
    notice[8] = 1
    GROUP.toBuffer().copy(notice, 10)
    MINT.toBuffer().copy(notice, 42)
    const noticeAddress = poolGroupPdas.exitNotice(PROGRAM, GROUP, MINT)
    const chain = chainWith(
      new Map([[noticeAddress.toBase58(), { data: notice, owner: PROGRAM }]]),
      {
        features: '2i',
      },
    )
    const [ix2i] = await closeLanesInstructions(chain, ref, OWNER, OWNER, OWNER, [entry], '2i')
    const tail = ix2i!.keys.slice(7).map((k) => k.pubkey.toBase58())
    assert.deepEqual(tail, [
      OWNER.toBase58(),
      poolGroupPdas.providerConfig(PROGRAM, GROUP, PublicKey.default).toBase58(),
      deriveTokenPoolConfigPda(PROGRAM, MINT).toBase58(),
      noticeAddress.toBase58(),
      poolGroupPdas.groupMember(PROGRAM, MINT).toBase58(),
    ])
    assert.ok(ix2i!.keys.slice(8, 11).every((k) => !k.isWritable))
    const [ix2h] = await closeLanesInstructions(chain, ref, OWNER, OWNER, OWNER, [entry], '2h')
    assert.equal(ix2h!.keys.length, 7 + 1 + 1)
  })

  it('the materialize layout skips a read-only provider prefix and reads the per-mint stride', () => {
    const w = (n: number) => ({ pubkey: key(n), isSigner: false, isWritable: true })
    const r = (n: number) => ({ pubkey: key(n), isSigner: false, isWritable: false })
    const fixed = Array.from({ length: 7 }, (_, i) => r(100 + i))
    const ix = (keys: ReturnType<typeof w>[]) =>
      new TransactionInstruction({
        programId: PROGRAM,
        keys: [...fixed, ...keys],
        data: Buffer.alloc(8),
      })
    assert.deepEqual(materializeLaneLayout(ix([w(1), r(2), w(3), w(4), w(5)])), {
      start: 7,
      stride: 5,
    })
    assert.deepEqual(
      materializeLaneLayout(ix([r(9), r(8), w(1), r(2), w(3), w(4), w(5), r(6), w(11)])),
      { start: 9, stride: 6 },
    )
  })
})

/** Exposes an op's protected prepare and plan. */
class HookConfigUnderTest extends SetPoolGroupHookConfig {
  run(
    chain: ReturnType<typeof chainWith>,
    params: SolanaGenerateParams<SetPoolGroupHookConfigParams>,
    stage: '2h' | '2i',
  ) {
    return this.plan(chain, {
      ...this.prepare(params),
      programStage: stage,
      signerGrants: new Map(),
    })
  }
}
class FlipUnderTest extends FlipPoolGroupEngineScope {
  run(
    chain: ReturnType<typeof chainWith>,
    params: Parameters<FlipPoolGroupEngineScope['generate']>[1],
  ) {
    return this.plan(chain, {
      ...this.prepare(params),
      programStage: '2i',
      signerGrants: new Map(),
    })
  }
}

describe('S11b: setPoolGroupHookConfig with an external blocklist (2i a12)', () => {
  const params = {
    poolProgramAddress: PROGRAM.toBase58(),
    poolGroupAddress: GROUP.toBase58(),
    payer: OWNER.toBase58(),
    externalBlocklist: { program: key(40).toBase58(), list: key(41).toBase58(), entries: true },
  }
  const op = new HookConfigUnderTest()

  it('the commitment is the blocklist, [commitment (w), list, program, system] lead, the owner pays', async () => {
    const plan = await op.run(chainWith(groupAccounts(), { features: '2i' }), params, '2i')
    const ix = plan.items[0]!.instructions[0]!
    const commitment = poolGroupPdas.externalBlocklist(PROGRAM, key(40), key(41))
    // group, authority, allowlist, blocklist, event authority, program: the typed blocklist is
    // None (Anchor passes the program id), the commitment rides in params (review A M1)
    assert.equal(ix.keys[3]!.pubkey.toBase58(), PROGRAM.toBase58())
    assert.deepEqual(
      ix.keys.slice(6, 9).map((k) => [k.pubkey.toBase58(), k.isWritable]),
      [
        [commitment.toBase58(), true],
        [key(41).toBase58(), false],
        [key(40).toBase58(), false],
      ],
    )
    assert.ok(ix.keys.find((k) => k.pubkey.equals(OWNER))!.isWritable)
  })

  it('refused on 2h (parity2i) and with a pool blocklist too', async () => {
    await assert.rejects(
      op.run(chainWith(groupAccounts()), params, '2h'),
      (e: unknown) => e instanceof CCTOperationUnsupportedError && e.context.feature === 'parity2i',
    )
    await assert.rejects(
      async () =>
        op.run(chainWith(groupAccounts()), { ...params, blocklist: key(42).toBase58() }, '2i'),
      (e: unknown) => e instanceof CCTParamsInvalidError && /not both/.test(e.message),
    )
  })
})

describe('S11b: the shared-engine scope flip (P-H recheck N-1)', () => {
  const engine = {
    program: key(50),
    staticAccounts: [key(51)],
    writableStatics: 0,
    onSend: true,
    onReceive: true,
  }
  const withEngine = (writableStatics: number) =>
    groupAccounts((g) => {
      const security = (g.defaultPolicy as { security: Record<string, unknown> }).security
      security.hook = {
        allowlist: null,
        blocklist: null,
        policyEngine: { ...engine, writableStatics },
      }
    })
  const params = {
    poolProgramAddress: PROGRAM.toBase58(),
    poolGroupAddress: GROUP.toBase58(),
    payer: OWNER.toBase58(),
    engineProgram: key(50).toBase58(),
  }

  it('flips the group default to the scoped signer, detaching the 2h attach first; one transaction', async () => {
    const plan = await new FlipUnderTest().run(chainWith(withEngine(0), { features: '2i' }), params)
    assert.equal(plan.items.length, 1)
    assert.deepEqual(plan.extra.sections, [{}])
    const ix = plan.items[0]!.instructions[0]!
    const scoped = poolGroupPdas.scopedHookAuthority(PROGRAM, GROUP, key(50), PublicKey.default, 0n)
    const keys = ix.keys.map((k) => k.pubkey.toBase58())
    assert.ok(keys.includes(scoped.toBase58()))
    assert.ok(keys.includes(poolGroupPdas.hookAuthority(PROGRAM, GROUP).toBase58()))
  })

  it('an already scoped instance, or another signer than the owner, is refused', async () => {
    await assert.rejects(
      new FlipUnderTest().run(
        chainWith(withEngine(ENGINE_SCOPED_AUTHORITY), { features: '2i' }),
        params,
      ),
      /unscoped/,
    )
    await assert.rejects(
      new FlipUnderTest().run(chainWith(withEngine(0), { features: '2i' }), {
        ...params,
        payer: key(60).toBase58(),
      }),
      (e: unknown) => e instanceof CCTParamsInvalidError && e.context.param === 'authority',
    )
  })
})

describe('S11b: the contested pause slot (P-G a3, a5) and role holders', () => {
  const slot = (
    o: Partial<Extract<PoolGroupStateTail, { layout: 'group64' }>>,
  ): PoolGroupStateTail => ({
    layout: 'group64',
    group: key(70).toBase58(),
    pausedOutbound: false,
    pausedInbound: false,
    member: false,
    left: false,
    memberIndex: 0,
    linkedLaneCount: 0,
    assignmentEpoch: 0,
    leftAt: 0n,
    suffixBytes: 0,
    ...o,
  })
  const plan = (t: PoolGroupStateTail, selectors: bigint[] = []) =>
    pauseSlotPlan(GROUP, OWNER, key(71), t, MINT, selectors)

  it('free, own, other member, other paused, left', () => {
    assert.equal(plan({ layout: 'none' }).slot, 'free')
    assert.equal(plan(slot({})).slot, 'free')
    assert.equal(plan(slot({ group: GROUP.toBase58() })).slot, 'own')
    const member = plan(slot({ member: true }), [SEPOLIA])
    assert.equal(member.slot, 'otherMember')
    assert.deepEqual(
      member.proposals.map((p) => p.operation),
      ['setPoolGroupLanePause', 'joinPoolGroup'],
    )
    const paused = plan(slot({ pausedOutbound: true }))
    assert.equal(paused.slot, 'otherPaused')
    assert.deepEqual(paused.proposals[0]!.signers.length, 2)
    assert.equal(paused.proposals[0]!.signers[1], key(71).toBase58())
    const left = plan(slot({ left: true }))
    assert.equal(left.slot, 'otherLeft')
    assert.equal(left.proposals[0]!.operation, 'releasePoolGroupLeftSlot')
  })

  it('role holders: one view (inline, then grant holders); gates read no scan, listings do', async () => {
    const accounts = groupAccounts((g) => {
      Object.assign(g.ext as object, { extRevision: 1, roleGrantCount: 1 })
    })
    const { readPoolGroup, withAllRoleGrants } = await import('./operations/common.ts')
    const scan = { count: 0 }
    const grantChain = chainWith(accounts, {
      getProgramAccounts: async () => {
        scan.count++
        return []
      },
    })
    // a gate reads the signer's own grant (by PDA, from the write base): no scan (review B M2)
    const signerGrant = {
      address: 'g',
      group: GROUP.toBase58(),
      holder: key(80).toBase58(),
      roles: roleBit('PAUSER_ROLE'),
      payer: 'p',
    }
    const { group } = await readPoolGroup('op', grantChain, {
      ...ref,
      signerGrants: new Map([[key(80).toBase58(), signerGrant]]),
    })
    assert.equal(scan.count, 0)
    assert.deepEqual(decodeRoleTable(group).PAUSER_ROLE, [
      ...inlineRoleHolders(group, 'PAUSER_ROLE'),
      key(80).toBase58(),
    ])
    // a listing scans every grant once
    const all = await withAllRoleGrants('op', grantChain, PROGRAM, GROUP, group)
    assert.equal(scan.count, 1)
    assert.equal(all.grants.size, 0)
  })
})

describe('S11b: the missing rate-limit event finding (P-T review B n3)', () => {
  const lob: PoolGroupEvent = {
    name: 'LockedOrBurned',
    data: { mint: MINT, remoteChainSelector: bn(SEPOLIA), sender: MINT, amount: bn(5) },
    index: 0,
  }

  it('a linked lane on 2i without its event is a warning; 2h and unlinked lanes are not', async () => {
    const v2 = chainConfigV2Data({
      group: GROUP,
      sources: [1, 1, 1, 1],
      rev1: { remotePool: 1, destOverhead: 1 },
    })
    const accounts = lane({ cc: chainConfigData(LANE_LINKED_MARKER), v2 })
    for (const [k, v] of groupAccounts()) accounts.set(k, v)
    const found = await missingRateLimitEvents(chainWith(accounts, { features: '2i' }), PROGRAM, [
      lob,
    ])
    assert.deepEqual(
      found.map((f) => f.check),
      ['RATE_LIMIT_EVENT_MISSING'],
    )
    assert.deepEqual(await missingRateLimitEvents(chainWith(accounts), PROGRAM, [lob]), [])
    const unlinked = lane({ cc: chainConfigData(), v2: chainConfigV2Data() })
    assert.deepEqual(
      await missingRateLimitEvents(chainWith(unlinked, { features: '2i' }), PROGRAM, [lob]),
      [],
    )
  })
})

describe('gate 40 finding 5: the stamp crank names its lane lookup table', () => {
  const lanes = Array.from({ length: 20 }, () => ({
    mint: Keypair.generate().publicKey,
    records: [GCP],
  }))
  const tableChain = (held: PublicKey[]) =>
    ({
      connection: {
        getAddressLookupTable: async () => ({ value: { state: { addresses: held } } }),
      },
    }) as unknown as Parameters<typeof stampTableFollowUp>[0]

  it('packed below 19 per transaction: a createLookupTable follow-up with the lanes not in a passed table', async () => {
    const f = await stampTableFollowUp(tableChain([]), PROGRAM, SEPOLIA, lanes, 3, [])
    assert.equal(f.length, 1)
    assert.equal(f[0]!.operation, 'createLookupTable')
    const addresses = (f[0]!.inputs as { addresses: PublicKey[] }).addresses
    // 3 per lane, the shared record and the event authority; never the program (review R3 nit:
    // a v0 message never loads an invoked program from a lookup table)
    assert.equal(addresses.length, 20 * 3 + 2)
    assert.ok(!addresses.some((a) => a.equals(PROGRAM)))
    // a passed table holding the record: only the rest
    const some = await stampTableFollowUp(tableChain([GCP]), PROGRAM, SEPOLIA, lanes, 3, [
      Keypair.generate().publicKey.toBase58(),
    ])
    assert.equal((some[0]!.inputs as { addresses: PublicKey[] }).addresses.length, 61)
  })

  it('review G2-6: past 256 accounts, one createLookupTable per 256 (a table holds 256), none dropped', async () => {
    // 90 lanes on one selector, each with its own source record: 4 accounts a lane, plus the
    // event authority (361 accounts)
    const many = Array.from({ length: 90 }, () => ({
      mint: Keypair.generate().publicKey,
      records: [Keypair.generate().publicKey],
    }))
    const f = await stampTableFollowUp(tableChain([]), PROGRAM, SEPOLIA, many, 10, [])
    const lists = f.map((x) => (x.inputs as { addresses: PublicKey[] }).addresses)
    assert.deepEqual(
      f.map((x) => x.operation),
      ['createLookupTable', 'createLookupTable'],
    )
    assert.ok(lists.every((l) => l.length <= 256))
    const all = lists.flat().map(String)
    assert.equal(all.length, 90 * 4 + 1)
    assert.equal(new Set(all).size, all.length)
  })

  it('already at 19 per transaction: none', async () => {
    assert.deepEqual(await stampTableFollowUp(tableChain([]), PROGRAM, SEPOLIA, lanes, 2, []), [])
  })
})
