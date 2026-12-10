/**
 * S9c units (program 2h groups 3-4, chainlink-ccip-solana-2h 5c03c42): the seven membership rules
 * in lane reads (`require_lane_membership` and rule 7, `base-token-pool/src/groups.rs:2460-2503`,
 * `burnmint-token-pool/src/state.rs:1807-1851`), their order against the pause, rule 1 in core's
 * send pre-flight view, the provider send codes (`require_provider_lane`), the judge's membership
 * stop lists and provider lanes, the engine ops' same-instance rule (`detached`), lock budget
 * (`engine_swap_accounts`) and M4 acknowledgement, the UID rules, the fix round's error rows, and
 * the S9b review fixes (M1 1.6-only lanes, m1 stop context, m5 split preludes).
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { type Connection, Keypair, PublicKey, TransactionInstruction } from '@solana/web3.js'
import bs58 from 'bs58'

import '../../../index.ts'
import { CCTParamsInvalidError } from '../../errors.ts'
import { MULTI_TOKEN_POOL_LANE_CHECKS } from '../../multi-token-pool.ts'
import { LANE_LINKED_MARKER } from './accounts.ts'
import {
  type Accounts,
  type GroupChainOpts,
  type Tail,
  GCP,
  GROUP,
  MINT,
  NOW,
  PROGRAM,
  SEPOLIA,
  chainConfigData,
  chainConfigV2Data,
  chainWith,
  groupChainData,
  lane,
  stateData,
} from './fixtures.test.helpers.ts'
import {
  type PoolGroupLaneState,
  attachPoolGroupLaneRecords,
  decodePoolGroupLaneBase,
  isUnread,
  laneFailsClosed,
  laneMembershipFailure,
  poolGroupLaneRecordKeys,
  poolGroupLaneStatus,
  poolGroupLaneTokenKeys,
  poolGroupRemoteBuckets,
} from './lane.ts'
import { info, laneState, slotState } from './membership.test.helpers.ts'
import { closeLanesOutcome } from './operations/driven-lanes.ts'
import { registryRent, sweepRecipient, vaultFindingPairs } from './operations/fee-tokens.ts'
import {
  engineDetached,
  engineSwapAccounts,
  requireEngineSwapFits,
  requireProviderLanesAcknowledged,
} from './operations/hook-writes.ts'
import { requireLaneUidRules } from './operations/lanes.ts'
import { mapLimit, membershipStops } from './operations/member-slots.ts'
import { vaultFrozen } from './operations/membership.ts'
import { fittedItems } from './operations/write-common.ts'
import { poolGroupProgramError } from './program-errors.ts'
import { judgePoolGroupWrite, longPoolDataBytes } from './write-guard.ts'

const OTHER = Keypair.generate().publicKey
const PAYER = Keypair.generate().publicKey

const rule = (s: PoolGroupLaneState) => {
  const f = laneMembershipFailure(s)
  assert.ok(!isUnread(f))
  return f ? [f.rule, f.code] : null
}

/** Inline everything: no group 1-2 rule applies, only membership. */
const INLINE: Tail = { sources: [0, 0, 0, 0] }

describe('S9c: the seven membership rules in lane reads (require_lane_membership, rule 7)', () => {
  it('rule 1: an unlinked lane of a bound member fails both ways; no slot or a left slot passes', () => {
    const member = laneState(null, { state: slotState(GROUP, { member: true }) })
    assert.deepEqual(rule(member), [1, 'MemberLaneNotLinked'])
    const f = laneFailsClosed(member)
    assert.ok(!isUnread(f))
    assert.deepEqual(
      f.map((x) => [x.code, [...x.directions].sort()]),
      [['MemberLaneNotLinked', ['inbound', 'outbound']]],
    )
    assert.equal(rule(laneState(null)), null)
    assert.equal(rule(laneState(null, { state: slotState(GROUP, { left: true }) })), null)
  })

  it('rule 2: a lane linked to another group than the bound one', () => {
    assert.deepEqual(rule(laneState(INLINE, { state: slotState(OTHER, { member: true }) })), [
      2,
      'LaneMintNotMember',
    ])
  })

  it("rule 3: a lane still linked to the group the mint left (another group's left slot passes)", () => {
    assert.deepEqual(rule(laneState(INLINE, { state: slotState(GROUP, { left: true }) })), [
      3,
      'LaneMintNotMember',
    ])
    assert.equal(rule(laneState(INLINE, { state: slotState(OTHER, { left: true }) })), null)
    // no slot (a pre-2h member): no rule before the cutover
    assert.equal(rule(laneState(INLINE)), null)
  })

  it('rule 4: a hand-linked lane of a bound member must be counted', () => {
    const state = slotState(GROUP, { member: true })
    assert.deepEqual(rule(laneState(INLINE, { state })), [4, 'MemberLaneNotCounted'])
    assert.equal(rule(laneState({ ...INLINE, counted: true }, { state })), null)
  })

  it("rule 5: a driven lane carries the member's index", () => {
    const driven = (memberIndex: number) =>
      laneState(
        { ...INLINE, driven: true, memberIndex: 3 },
        { driven: true, state: slotState(GROUP, { member: true, memberIndex }) },
      )
    assert.deepEqual(rule(driven(2)), [5, 'LaneMintNotMember'])
    assert.equal(rule(driven(3)), null)
  })

  it('rule 6: after the cutover only bound members of the group transfer', () => {
    const gcp = { parityCutover: true }
    assert.deepEqual(rule(laneState(INLINE, { gcp })), [6, 'LaneMintNotMember'])
    assert.equal(
      rule(
        laneState({ ...INLINE, counted: true }, { gcp, state: slotState(GROUP, { member: true }) }),
      ),
      null,
    )
  })

  it("rule 7: after the cutover a hand-linked lane with CONNECTION from the record follows the record's subset", () => {
    const state = slotState(GROUP, { member: true, memberIndex: 2 })
    const tail: Tail = { sources: [1, 0, 0, 0], counted: true }
    const subset = (bitmap: number[]): GroupChainOpts => ({
      parityCutover: true,
      laneMode: 'subset',
      bitmap,
    })
    assert.deepEqual(rule(laneState(tail, { gcp: subset([0b001]), state })), [
      7,
      'SubsetTokenNotFound',
    ])
    assert.equal(rule(laneState(tail, { gcp: subset([0b100]), state })), null)
    // CONNECTION inline: no subset rule
    assert.equal(
      rule(laneState({ ...INLINE, counted: true }, { gcp: subset([0b001]), state })),
      null,
    )
    // before the cutover: no subset rule
    assert.equal(
      rule(laneState(tail, { gcp: { laneMode: 'subset', bitmap: [0b001] }, state })),
      null,
    )
  })

  it('status order (m4): a paused lane of a mint that left the group reports LaneMintNotMember, not the pause', () => {
    const s = laneState(
      { ...INLINE, pausedOutbound: true },
      { state: slotState(GROUP, { left: true }) },
    )
    const fails = laneFailsClosed(s)
    assert.ok(!isUnread(fails))
    const status = poolGroupLaneStatus(s, 'outbound', fails)
    assert.ok(status.status === 'incomplete')
    assert.equal(status.code, 'LaneMintNotMember')
    // without the rule the pause shows
    const paused = laneState({ ...INLINE, pausedOutbound: true })
    const none = laneFailsClosed(paused)
    assert.ok(!isUnread(none))
    assert.equal(poolGroupLaneStatus(paused, 'outbound', none).status, 'paused')
  })

  it('a State read but unreadable makes the rules unreadable; a state built without it claims none', () => {
    const s = laneState(null)
    assert.equal(
      laneMembershipFailure({ ...s, token: undefined, tokenRead: true }) !== undefined,
      true,
    )
    assert.ok(isUnread(laneMembershipFailure({ ...s, token: undefined, tokenRead: true })))
    assert.equal(laneMembershipFailure({ ...s, token: undefined, tokenRead: undefined }), undefined)
  })

  it("lane integrity reasons carry the program's codes (LaneLinkMismatch, GroupChainPolicyMissing)", () => {
    const mismatch = decodePoolGroupLaneBase(
      PROGRAM,
      MINT,
      SEPOLIA,
      info(chainConfigData(LANE_LINKED_MARKER)),
      info(chainConfigV2Data()),
    )
    assert.ok(isUnread(mismatch))
    assert.match(mismatch.reason, /^LaneLinkMismatch: /)
    const base = decodePoolGroupLaneBase(
      PROGRAM,
      MINT,
      SEPOLIA,
      info(chainConfigData(LANE_LINKED_MARKER)),
      info(chainConfigV2Data({ group: GROUP, ...INLINE })),
    )
    assert.ok(base && !isUnread(base))
    const keys = poolGroupLaneRecordKeys(base)
    assert.ok(keys && !isUnread(keys))
    const missing = attachPoolGroupLaneRecords(base, keys, new Map(), NOW)
    assert.ok(isUnread(missing))
    assert.match(missing.reason, /^GroupChainPolicyMissing: /)
  })
})

describe("S9c: rule 1 in core's send pre-flight view (poolGroupRemoteBuckets)", () => {
  const unlinked = [{ selector: SEPOLIA, chainConfig: chainConfigData(), override: null }]
  const noRpc = {} as Connection
  it("an unlinked lane of a bound member mint reports MemberLaneNotLinked both ways, from core's State", async () => {
    const r = await poolGroupRemoteBuckets(
      noRpc,
      PROGRAM,
      MINT,
      unlinked,
      slotState(GROUP, { member: true }),
    )
    const view = r.get(SEPOLIA)
    assert.ok(view)
    for (const status of [view.outboundStatus, view.inboundStatus]) {
      assert.ok(status.status === 'incomplete')
      assert.equal(status.code, 'MemberLaneNotLinked')
    }
    assert.equal(view.outboundFailsClosed?.code, 'MemberLaneNotLinked')
    assert.equal(view.buckets, null)
  })
  it('a mint that is no member: unlinked lanes stay out (core reads them)', async () => {
    assert.equal(
      (await poolGroupRemoteBuckets(noRpc, PROGRAM, MINT, unlinked, stateData())).size,
      0,
    )
    const left = slotState(GROUP, { left: true })
    assert.equal((await poolGroupRemoteBuckets(noRpc, PROGRAM, MINT, unlinked, left)).size, 0)
  })
  it('S9c review M1: an unlinked lane that keeps the extended marker (its UID) reports rule 1, from the State the lane read took', async () => {
    // `unlink_lanes` keeps `..lane.ext` (the UID) and the marker while the lane has a tail
    const cc = chainConfigData(LANE_LINKED_MARKER)
    const v2 = chainConfigV2Data({ group: PublicKey.default, uid: Buffer.alloc(32, 7) })
    const token = poolGroupLaneTokenKeys(
      decodePoolGroupLaneBase(PROGRAM, MINT, SEPOLIA, info(cc), info(v2)) as PoolGroupLaneState,
    )
    const reads: string[][] = []
    const connection = {
      getMultipleAccountsInfo: async (keys: PublicKey[]) => {
        reads.push(keys.map((k) => k.toBase58()))
        return keys.map((k) =>
          k.equals(token.state)
            ? info(slotState(GROUP, { member: true }))
            : k.toBase58() === reads[0]![0]
              ? info(cc)
              : info(v2),
        )
      },
      getAccountInfo: async () => assert.fail('no separate State read'),
    } as unknown as Connection
    const r = await poolGroupRemoteBuckets(connection, PROGRAM, MINT, [
      { selector: SEPOLIA, chainConfig: cc, override: null },
    ])
    const view = r.get(SEPOLIA)
    assert.ok(view, 'the marker lane is not skipped')
    for (const status of [view.outboundStatus, view.inboundStatus]) {
      assert.ok(status.status === 'incomplete')
      assert.equal(status.code, 'MemberLaneNotLinked')
    }
    assert.equal(view.inboundFailsClosed?.code, 'MemberLaneNotLinked')
    // the lane read (ChainConfig + V2), then its mint's State: nothing more
    assert.equal(reads.length, 2)
    // no member: the marker lane stays out
    const none = {
      getMultipleAccountsInfo: async (keys: PublicKey[]) =>
        keys.map((k) =>
          k.equals(token.state) ? info(stateData()) : k.equals(keys[0]!) ? info(cc) : info(v2),
        ),
    } as unknown as Connection
    assert.equal(
      (
        await poolGroupRemoteBuckets(none, PROGRAM, MINT, [
          { selector: SEPOLIA, chainConfig: cc, override: null },
        ])
      ).size,
      0,
    )
  })
  it('without the State, it is read once (a foreign State: no rule)', async () => {
    let reads = 0
    const connection = {
      getMultipleAccountsInfo: async (keys: PublicKey[]) => {
        reads++
        return keys.map(() => info(slotState(GROUP, { member: true })))
      },
    } as unknown as Connection
    const r = await poolGroupRemoteBuckets(connection, PROGRAM, MINT, unlinked)
    assert.equal(reads, 1)
    assert.ok(r.get(SEPOLIA))
    const foreign = {
      getMultipleAccountsInfo: async (keys: PublicKey[]) =>
        keys.map(() => info(slotState(GROUP, { member: true }), OTHER)),
    } as unknown as Connection
    assert.equal((await poolGroupRemoteBuckets(foreign, PROGRAM, MINT, unlinked)).size, 0)
  })
})

describe('S9c: the provider send codes (require_provider_lane, after the CCV sync, before G5)', () => {
  /** A linked lane whose inline SECURITY hook names an engine providing pool data. */
  const provider = (tail: Tail, provides = true): PoolGroupLaneState => {
    const s = laneState({ ...tail, sources: [0, 0, 0, 0], counted: true })
    s.ext!.inlineHook = {
      allowlist: null,
      blocklist: null,
      policyEngine: {
        program: OTHER.toBase58(),
        staticAccounts: [],
        writableStatics: [],
        onSend: true,
        onReceive: true,
        providesPoolData: provides,
      },
    }
    return s
  }
  const codes = (s: PoolGroupLaneState) => {
    const f = laneFailsClosed(s)
    assert.ok(!isUnread(f), isUnread(f) ? f.reason : '')
    return f.map((x) => [x.code, [...x.directions]])
  }
  it('a UID with a provider: AdditionalPoolDataConflict, sends only', () => {
    assert.deepEqual(codes(provider({ uid: Buffer.alloc(32, 7), format: 1 })), [
      ['AdditionalPoolDataConflict', ['outbound']],
    ])
  })
  it('legacy data with a provider: ProviderRequiresLongPoolData; long data passes', () => {
    assert.deepEqual(codes(provider({ format: 0 })), [
      ['ProviderRequiresLongPoolData', ['outbound']],
    ])
    assert.deepEqual(codes(provider({ format: 1 })), [])
    assert.deepEqual(codes(provider({ format: 0 }, false)), [])
  })
  it('the provider codes come before G5 (a disabled fee on a revision-1 lane)', () => {
    const s = provider({ format: 0, rev1: { remotePool: 0, destOverhead: 0 } })
    assert.deepEqual(codes(s)[0], ['ProviderRequiresLongPoolData', ['outbound']])
  })
  it('the long pool data a provider sends: 192 + n padded to 32 (Q8)', () => {
    assert.equal(longPoolDataBytes(512), 704)
    assert.equal(longPoolDataBytes(0), 192)
    assert.equal(longPoolDataBytes(33), 256)
  })
})

describe('S9c: engine writes (same instance, lock budget, M4)', () => {
  const engine = (program: PublicKey, statics: PublicKey[], bits = 0) => ({
    program,
    staticAccounts: statics,
    writableStatics: bits,
    onSend: true,
    onReceive: true,
  })
  const E = Keypair.generate().publicKey
  const S = [0, 1, 2, 3].map(() => Keypair.generate().publicKey)
  it('detach only another engine instance (hooks.rs detached at 5c03c42)', () => {
    const old = engine(E, S)
    assert.equal(engineDetached(old, engine(E, S, 0x81), false), false) // provider bit flipped
    assert.equal(engineDetached(old, engine(E, [S[0]!]), false), true) // another rules account
    assert.equal(engineDetached(old, engine(OTHER, S), false), true) // another program
    assert.equal(engineDetached(old, null, false), true) // a removal
    assert.equal(engineDetached(old, engine(OTHER, S), true), false) // skipDetach
    assert.equal(engineDetached(null, engine(E, S), false), false)
  })
  it("the program's count: a named policy's default over 48 records with two 4-static engines is 65", () => {
    const other = engine(
      OTHER,
      [0, 1, 2, 3].map(() => Keypair.generate().publicKey),
    )
    assert.equal(engineSwapAccounts(48, engine(E, S), other), 64) // the group default fits
    assert.equal(engineSwapAccounts(49, engine(E, S), other), 65) // + the policy account
    assert.equal(engineSwapAccounts(49, engine(E, S), engine(E, S)), 60) // shared keys count once
  })
  it("the lock budget is the packer's: 64 on a wallet, less the 7 Squads execute accounts and each table under Squads (S9e review m1)", () => {
    const ix = (n: number) =>
      new TransactionInstruction({
        programId: PROGRAM,
        keys: Array.from({ length: n }, () => ({
          pubkey: Keypair.generate().publicKey,
          isSigner: false,
          isWritable: true,
        })),
        data: Buffer.alloc(0),
      })
    const swap = { records: 49, old: engine(E, S), next: null, detached: true }
    // wallet: the instruction's 61, its program, the payer and the compute-budget program
    assert.equal(requireEngineSwapFits('op', ix(61), PAYER, {}, swap), 64)
    assert.throws(
      () => requireEngineSwapFits('op', ix(62), PAYER, {}, swap),
      (e: unknown) =>
        e instanceof CCTParamsInvalidError &&
        e.context.param === 'skipDetach' &&
        /65 account locks, above the 64/.test(e.message) &&
        /EngineSwapTooManyAccounts/.test(e.message) &&
        /remove the engine/.test(e.message),
    )
    // a durable nonce adds its account, authority, the System program and the blockhashes sysvar
    assert.throws(
      () => requireEngineSwapFits('op', ix(61), PAYER, { durableNonce: true }, swap),
      /68 account locks, above the 64/,
    )
    assert.throws(
      () =>
        requireEngineSwapFits('op', ix(61), PAYER, { budget: { reserveDurableNonce: true } }, swap),
      /68 account locks/,
    )
    // Squads: the vault message alone (no compute budget), within 64 - 7 - tables
    const squads = { executor: 'squads-v4' as const }
    assert.equal(requireEngineSwapFits('op', ix(55), PAYER, { budget: squads }, swap), 57)
    assert.throws(
      () => requireEngineSwapFits('op', ix(56), PAYER, { budget: squads }, swap),
      /58 account locks, above the 57 a Squads vault transaction leaves \(Solana's 64, less the 7 execute accounts and 0 lookup table\(s\)\)/,
    )
    const table = { ...squads, lookupTableAddresses: [PROGRAM.toBase58()] }
    assert.equal(requireEngineSwapFits('op', ix(54), PAYER, { budget: table }, swap), 56)
    assert.throws(
      () => requireEngineSwapFits('op', ix(55), PAYER, { budget: table }, swap),
      /57 account locks, above the 56 .*1 lookup table/,
    )
  })
  it('M4: the provider lanes are acknowledged exactly, or confirmed', () => {
    const a = { tokenAddress: MINT.toBase58(), remoteChainSelector: SEPOLIA }
    const b = { tokenAddress: OTHER.toBase58(), remoteChainSelector: SEPOLIA }
    const j = { providerOn: [a] }
    assert.deepEqual(requireProviderLanesAcknowledged('op', j, [a], false), [a])
    assert.deepEqual(requireProviderLanesAcknowledged('op', j, [], true), [a])
    assert.deepEqual(requireProviderLanesAcknowledged('op', null, [], false), [])
    assert.throws(
      () => requireProviderLanesAcknowledged('op', j, [], false),
      (e: unknown) =>
        e instanceof CCTParamsInvalidError &&
        e.context.param === 'acknowledgeProviderLanes' &&
        /EnginePoolDataMissing/.test(e.message),
    )
    assert.throws(() => requireProviderLanesAcknowledged('op', j, [a, b], false), /exact/)
    assert.throws(
      () => requireProviderLanesAcknowledged('op', j, [], false, 'update.confirmProvider'),
      /pass update.confirmProvider: true/,
    )
  })
  it("the fix round's errors (6157, 6158) are named from the IDL (re-vendored at 7b2843b, S9e)", () => {
    assert.equal(poolGroupProgramError(6157).name, 'EnginePoolDataMissing')
    assert.match(poolGroupProgramError(6157).text, /0x01 marker/)
    assert.equal(poolGroupProgramError(6158).name, 'EngineSwapTooManyAccounts')
    assert.match(poolGroupProgramError(6158).recovery ?? '', /skipDetach/)
  })
})

describe('S9c: the UID rules (setPoolGroupLanePoolData)', () => {
  const uid = `0x${'11'.repeat(32)}`
  const other = `0x${'22'.repeat(32)}`
  it('a providing lane takes no UID and sends long', () => {
    assert.throws(
      () => requireLaneUidRules('op', 'the lane', true, { format: 'long', uid }, [], false),
      /AdditionalPoolDataConflict/,
    )
    assert.throws(
      () => requireLaneUidRules('op', 'the lane', true, { format: 'legacy', uid: null }, [], false),
      /ProviderRequiresLongPoolData/,
    )
    requireLaneUidRules('op', 'the lane', true, { format: 'long', uid: null }, [], false)
  })
  it('one UID per mint, unless allowDistinctUid', () => {
    const others = [{ selector: 1n, uid: other }]
    assert.throws(
      () => requireLaneUidRules('op', 'the lane', false, { format: 'long', uid }, others, false),
      (e: unknown) => e instanceof CCTParamsInvalidError && /allowDistinctUid/.test(e.message),
    )
    requireLaneUidRules('op', 'the lane', false, { format: 'long', uid }, others, true)
    requireLaneUidRules(
      'op',
      'the lane',
      false,
      { format: 'long', uid },
      [{ selector: 1n, uid: uid.toUpperCase().replace('0X', '0x') }],
      false,
    )
  })
})

describe('S9c: the judge learns the membership stop lists and the provider lanes', () => {
  const PAYER2 = Keypair.generate().publicKey
  const key = { tokenAddress: MINT.toBase58(), remoteChainSelector: SEPOLIA }
  /** A lane hand-linked to GROUP, inline, uncounted, with the mint's State as given. */
  const before = (state: Buffer): Accounts => {
    const m = lane({
      cc: chainConfigData(LANE_LINKED_MARKER),
      v2: chainConfigV2Data({ group: GROUP, ...INLINE }),
      extra: [[GCP, groupChainData()]],
    })
    m.set(poolGroupLaneTokenKeys(laneState(INLINE)).state.toBase58(), {
      data: state,
      owner: PROGRAM,
    })
    return m
  }
  const chainFor = (b: Accounts, after: Map<PublicKey, Buffer>) => {
    const post = new Map([...after].map(([k, d]) => [k.toBase58(), d]))
    return chainWith(b, {
      simulate: async (_tx, config?: unknown) => {
        const addresses = (config as { accounts: { addresses: string[] } }).accounts.addresses
        return {
          context: { slot: 101 },
          value: {
            err: null,
            logs: [],
            accounts: addresses.map((a) => {
              const data = post.get(a) ?? b.get(a)?.data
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
      getProgramAccounts: async (program, config) => {
        const { filters } = config as { filters: { memcmp: { offset: number; bytes: string } }[] }
        return [...b.entries()]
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
  const STATE_ADDR = poolGroupLaneTokenKeys(laneState(INLINE)).state
  const write = new TransactionInstruction({
    programId: PROGRAM,
    keys: [
      { pubkey: GROUP, isSigner: false, isWritable: false },
      { pubkey: STATE_ADDR, isSigner: false, isWritable: true },
    ],
    data: Buffer.alloc(8),
  })
  const judge = (opts: Partial<Parameters<typeof judgePoolGroupWrite>[0]> = {}) =>
    judgePoolGroupWrite({
      operation: 'op',
      chain: chainFor(
        before(stateData()),
        new Map([[STATE_ADDR, slotState(GROUP, { member: true })]]),
      ),
      program: PROGRAM,
      group: GROUP,
      payer: PAYER2,
      instructions: [write],
      checkLane: async () => ({ findings: [] }),
      ...opts,
    })
  it('a bind that leaves a live lane uncounted (rule 4) is refused unless the op lists it', async () => {
    await assert.rejects(judge(), /MEMBER_LANE_UNCOUNTED/)
    const r = await judge({ membership: { acknowledged: [key] } })
    assert.deepEqual(
      r.findings.map((f) => [f.check, f.severity]),
      [['MEMBER_LANE_UNCOUNTED', 'warning']],
    )
    assert.match(r.findings[0]!.reason, /\(acknowledged\)/)
    assert.deepEqual(r.stoppedLanes, [{ ...key, code: 'MemberLaneNotCounted', rule: 4 }])
    // every lane a membership rule fails after the write (new or not): migratePoolGroupLanes
    // accepts an acknowledged G5 lane that fails closed anyway
    assert.deepEqual(r.membershipFailing, [key])
  })
  it('exact (the cutover): every stopped live lane listed, nothing else', async () => {
    await assert.rejects(
      judge({
        membership: {
          acknowledged: [],
          exact: { param: 'acknowledge.stoppedLanes', what: 'the cutover' },
        },
      }),
      (e: unknown) =>
        e instanceof CCTParamsInvalidError &&
        e.context.param === 'acknowledge.stoppedLanes' &&
        /rule 4, MemberLaneNotCounted/.test(e.message),
    )
    await assert.rejects(
      judge({
        membership: {
          acknowledged: [key, { tokenAddress: OTHER.toBase58(), remoteChainSelector: SEPOLIA }],
          exact: { param: 'acknowledge.stoppedLanes', what: 'the cutover' },
        },
      }),
      /the list is exact/,
    )
    const r = await judge({
      membership: {
        acknowledged: [key],
        exact: { param: 'acknowledge.stoppedLanes', what: 'the cutover' },
      },
    })
    assert.equal(r.stoppedLanes?.length, 1)
  })
})

describe('S9b review fixes in S9c', () => {
  const g = GROUP
  const v2 = (
    group: PublicKey | null,
    extra: Partial<{ counted: boolean; paused: boolean }> = {},
  ) => ({
    version: 2,
    remoteChainSelector: SEPOLIA,
    mint: MINT.toBase58(),
    allowedFinality: { flags: 0, blockDepth: 0 },
    fee: {} as never,
    ccvs: { outbound: [], inbound: [] },
    thresholds: { amount: 0n, outbound: [], inbound: [] },
    ext: group
      ? ({
          poolGroupAddress: group.toBase58(),
          groupDriven: false,
          memberIndex: 0,
          memberCounted: !!extra.counted,
          pausedOutbound: !!extra.paused,
          pausedInbound: !!extra.paused,
        } as never)
      : null,
  })
  it('M1: 1.6-only standalone lanes are rule-1 stops', () => {
    const stops = membershipStops(MINT, [], g, 0, new Set(), { v1Only: [1n, 2n] })
    assert.deepEqual(
      stops.map((s) => [s.key.remoteChainSelector, s.rule, s.paused]),
      [
        [1n, 1, false],
        [2n, 1, false],
      ],
    )
  })
  it('m1: a member already bound here stops nothing; lanes rule 3 or 6 already stop are paused', () => {
    const bound = {
      layout: 'group64',
      group: g.toBase58(),
      member: true,
      left: false,
      memberIndex: 0,
    } as never
    assert.deepEqual(
      membershipStops(MINT, [v2(null), v2(OTHER)], g, 0, new Set(), { tail: bound }),
      [],
    )
    // the mint left OTHER (rule 3 stops its OTHER lanes already)
    const left = {
      layout: 'group64',
      group: OTHER.toBase58(),
      member: false,
      left: true,
      memberIndex: 0,
    } as never
    assert.deepEqual(
      membershipStops(MINT, [v2(OTHER)], g, 0, new Set(), { tail: left }).map((s) => [
        s.rule,
        s.paused,
      ]),
      [[2, true]],
    )
    // OTHER cut over and the mint is no member of it (rule 6)
    assert.deepEqual(
      membershipStops(MINT, [v2(OTHER)], g, 0, new Set(), {
        cutOver: new Set([OTHER.toBase58()]),
      }).map((s) => [s.rule, s.paused]),
      [[2, true]],
    )
    // otherwise live: an acknowledgement is needed
    assert.deepEqual(
      membershipStops(MINT, [v2(OTHER)], g, 0, new Set()).map((s) => [s.rule, s.paused]),
      [[2, false]],
    )
  })
  it('m5: a split entry that still does not fit alone is refused, naming it; kept preludes stay', async () => {
    const ixOf = (n: number) =>
      new TransactionInstruction({ programId: PROGRAM, keys: [], data: Buffer.alloc(n) })
    const create = ixOf(1)
    const withdraw = ixOf(2)
    const sizeOf = (items: { instructions: TransactionInstruction[] }[]) =>
      items.flatMap((i) => i.instructions).reduce((n, ix) => n + ix.data.length, 0)
    const checks = (limit: number) =>
      ({
        fits: async (items: { instructions: TransactionInstruction[] }[]) => sizeOf(items) <= limit,
        tooHeavy: async () => false,
      }) as never
    const parsed = { payer: PAYER } as never
    const opts = (limit: number) => ({
      describe: (e: number) => `entry ${e} (pass a table)`,
      tokenAddressesOf: () => [],
      checks: checks(limit),
      preludeOf: (chunk: number[]) => (chunk.length ? [create, withdraw] : []),
      splitPrelude: () => true,
      keptPreludeOf: () => [withdraw],
    })
    // the item is 10 bytes, the prelude 3: alone with its kept withdrawal (12) it fits a 12 limit
    const items = await fittedItems('op', {} as never, parsed, [1], async () => ixOf(10), opts(12))
    assert.deepEqual(
      items.map((i) => i.instructions.map((ix) => ix.data.length)),
      [[1], [2, 10]],
    )
    // second chunk's entry that does not fit even split: refused, naming it
    await assert.rejects(
      fittedItems(
        'op',
        {} as never,
        parsed,
        [1, 2],
        async (c) => ixOf(c.length > 1 ? 30 : c[0] === 2 ? 11 : 10),
        opts(12),
      ),
      /entry 2 \(pass a table\) does not fit a transaction alone/,
    )
    await assert.rejects(
      fittedItems('op', {} as never, parsed, [1], async () => ixOf(11), opts(12)),
      /does not fit a transaction alone/,
    )
  })
  it('gate 40 round 2 (item 15): prelude CPIs count in the trace; a prelude too heavy for one transaction goes over several', async () => {
    const ixOf = (n: number) =>
      new TransactionInstruction({ programId: PROGRAM, keys: [], data: Buffer.alloc(n) })
    const creations = Array.from({ length: 13 }, () => ixOf(1))
    const leave = ixOf(10)
    // the trace: one entry per instruction plus its CPIs (5 per creation, 26 for the leave)
    const traceOf = (items: { instructions: TransactionInstruction[]; cpis?: number }[]) =>
      items.reduce((n, i) => n + i.instructions.length + (i.cpis ?? 0), 0)
    const checks = {
      fits: async (items: { instructions: TransactionInstruction[]; cpis?: number }[]) =>
        traceOf(items) <= 64,
      tooHeavy: async () => false,
    } as never
    const items = await fittedItems(
      'op',
      {} as never,
      { payer: PAYER } as never,
      [1],
      async () => leave,
      {
        describe: () => 'the member',
        checks,
        simulate: false,
        // a prelude that does not depend on the chunk (a leave's listed-token creations): once
        // moved out, the leave goes without it
        preludeOf: () => creations,
        splitPrelude: () => true,
        cpisOf: (ixs) => ixs.reduce((n, ix) => n + (ix === leave ? 26 : 5), 0),
      },
    )
    // 13 creations x 6 = 78 entries: two prelude transactions, then the leave alone
    assert.deepEqual(
      items.map((i) => i.instructions.length),
      [10, 3, 1],
    )
    assert.ok(items.every((i) => traceOf([i]) <= 64))
    // the leave is simulated after the creations it needs only (all 13 would overflow the trace)
    const only = await fittedItems(
      'op',
      {} as never,
      { payer: PAYER } as never,
      [1],
      async () => leave,
      {
        describe: () => 'the member',
        checks,
        simulate: false,
        preludeOf: () => creations,
        splitPrelude: () => true,
        cpisOf: (ixs) => ixs.reduce((n, ix) => n + (ix === leave ? 26 : 5), 0),
        simulatedPrelude: (ix) => ix === creations[4],
      },
    )
    assert.deepEqual(only.at(-1)!.simulateAfter, [creations[4]])
  })
  it('gate 40 round 2 (item 15): an entry that fits no transaction is refused with the limit it breaks', async () => {
    const ix = new TransactionInstruction({ programId: PROGRAM, keys: [], data: Buffer.alloc(1) })
    await assert.rejects(
      fittedItems('op', {} as never, { payer: PAYER } as never, [1], async () => ix, {
        describe: () => 'the member',
        checks: {
          fits: async () => false,
          why: async () => '70 account locks, above 64',
          tooHeavy: async () => false,
        } as never,
      }),
      /the member does not fit a transaction alone \(70 account locks, above 64\)/,
    )
  })
  it('m6: mapLimit keeps order and bounds concurrency', async () => {
    let live = 0
    let peak = 0
    const out = await mapLimit([1, 2, 3, 4, 5], 2, async (x) => {
      live++
      peak = Math.max(peak, live)
      await new Promise((r) => setTimeout(r, 2))
      live--
      return x * 2
    })
    assert.deepEqual(out, [2, 4, 6, 8, 10])
    assert.equal(peak, 2)
  })
  it('m4: the routed check ids exist', () => {
    for (const id of [
      'MEMBER_LANE_UNLINKED',
      'MINT_NOT_MEMBER',
      'MEMBER_LANE_UNCOUNTED',
      'SUBSET_EXCLUDED',
      'POOL_DATA_PROVIDER_CONFLICT',
      'PROVIDER_DROPPED',
      'EVENTS_UNREAD',
      'FEES_UNSWEPT',
      'SWEEP_DIFFERS',
      'LEFT_SLOT',
      'SLOT_TAKEN',
      'FEE_TOKEN_UNLISTED',
      'FEE_LIST_MOVES_BALANCE',
      'RECORD_TABLE_STALE',
    ] as const)
      assert.ok((MULTI_TOKEN_POOL_LANE_CHECKS as readonly string[]).includes(id), id)
  })
})

describe('S9b review minors in S9c (m2, m3, m6)', () => {
  const TOKEN_PROGRAM = new PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA')
  const FEE = Keypair.generate().publicKey
  it("m2: a fee-list change's vault findings skip the member's own mint and closed fee mints", () => {
    const owners = new Map<string, PublicKey | undefined>([
      [MINT.toBase58(), TOKEN_PROGRAM],
      [FEE.toBase58(), TOKEN_PROGRAM],
      [OTHER.toBase58(), undefined],
    ])
    const pairs = vaultFindingPairs(
      PROGRAM,
      [MINT.toBase58()],
      [MINT.toBase58(), FEE.toBase58(), OTHER.toBase58()],
      owners,
    )
    assert.deepEqual(
      pairs.map((p) => p.token),
      [FEE.toBase58()],
    )
  })
  it('m3: byGroupRole comes from the landed GroupLaneClosed events of the group', () => {
    const ev = (group: PublicKey, byGroupRole: boolean) =>
      ({ name: 'GroupLaneClosed', data: { group, byGroupRole } }) as never
    assert.deepEqual(closeLanesOutcome([ev(GROUP, false), ev(GROUP, true)], GROUP), {
      extra: { byGroupRole: true },
    })
    assert.deepEqual(closeLanesOutcome([ev(GROUP, false)], GROUP), {
      extra: { byGroupRole: false },
    })
    assert.deepEqual(closeLanesOutcome([ev(OTHER, true)], GROUP), {})
  })
  it('m6: the registry rent subtracts the lamports already at the PDA (a lamport-only account too)', async () => {
    const chain = {
      connection: { getMinimumBalanceForRentExemption: async () => 2_000_000 },
    } as never
    assert.equal(await registryRent(chain, null), 2_000_000)
    const lamportOnly = {
      data: Buffer.alloc(0),
      owner: OTHER,
      lamports: 500_000,
      executable: false,
    }
    assert.equal(await registryRent(chain, lamportOnly), 1_500_000)
    const v1 = { data: Buffer.alloc(82), owner: PROGRAM, lamports: 1_400_000, executable: false }
    assert.equal(await registryRent(chain, v1), 600_000)
    const v2 = { data: Buffer.alloc(211), owner: PROGRAM, lamports: 1, executable: false }
    assert.equal(await registryRent(chain, v2), 0)
  })
  it('m6: a vault is frozen only when a token program owns it; the sweep recipient matches the metas', () => {
    const data = Buffer.alloc(165)
    data[108] = 2
    assert.equal(vaultFrozen({ data, owner: TOKEN_PROGRAM, lamports: 1, executable: false }), true)
    assert.equal(vaultFrozen({ data, owner: OTHER, lamports: 1, executable: false }), false)
    assert.equal(vaultFrozen(null), false)
    const vault = Keypair.generate().publicKey
    const wallet = Keypair.generate().publicKey
    // a closed fee mint (no token program): the vault itself, as leaveListedMetas passes
    assert.ok(sweepRecipient(FEE, undefined, wallet, vault).equals(vault))
    assert.ok(sweepRecipient(FEE, TOKEN_PROGRAM, PublicKey.default, vault).equals(vault))
    assert.ok(!sweepRecipient(FEE, TOKEN_PROGRAM, wallet, vault).equals(vault))
  })
})
