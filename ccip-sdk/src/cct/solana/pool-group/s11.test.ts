/**
 * SDK S11 (increment 2i, program groups P-L, P-H, P-T, P-G at `solana-groups-2i@6b40498`): the
 * vendored 2i IDL against the 2h one, the 2i decoders on real 2h account bytes and on 2i layouts,
 * the 2h / 2i selection, the role grants, the exits, the 2i builders and the pure rules.
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { BN, BorshAccountsCoder } from '@coral-xyz/anchor'
import { Keypair, PublicKey, TransactionInstruction } from '@solana/web3.js'

import { sighash, sizedCoder } from '../../../solana/coder.ts'
import { IDL as BASE_2I } from '../../../solana/idl/pool-groups-19508f7/BASE_TOKEN_POOL.ts'
import { IDL as BM_2I } from '../../../solana/idl/pool-groups-19508f7/BURN_MINT_TOKEN_POOL.ts'
import {
  CCTDataDecodeError,
  CCTOperationUnsupportedError,
  CCTParamsInvalidError,
} from '../../errors.ts'
import { IDL as BASE_2H } from './__tests__/idl-2h-7b2843b/BASE_TOKEN_POOL.ts'
import { IDL as BM_2H } from './__tests__/idl-2h-7b2843b/BURN_MINT_TOKEN_POOL.ts'
import { GROUP_V2, GROUP_V3, LANE_REV0, LANE_REV1, STATE_BOUND } from './__tests__/vectors-2h.ts'
import {
  type PoolGroupClassSourceByte,
  LANE_FLAG_RATE_LIMIT_SYNCED,
  decodePoolGroupChainConfigV2,
  decodePoolGroupIdlAccount,
  groupExt2i,
  legacyRolesOf,
  poolGroupPdas,
  poolGroupsCoder,
  poolStateAllowListLen,
  readStateGroupTail,
} from './accounts.ts'
import { ENGINE_PROVIDES_POOL_DATA, ENGINE_SCOPED_AUTHORITY, decodeHookConfig } from './decode.ts'
import {
  type PoolGroupEvent,
  joinPoolGroupRateLimitEvents,
  poolGroupEventWarning,
} from './events.ts'
import {
  GROUP_EXIT_NOTICE_DISCRIMINATOR,
  GROUP_EXIT_NOTICE_LEN,
  decodePoolGroupExitNotice,
  exitNoticeStatus,
  requirePausedExit,
} from './exits.ts'
import { GROUP, PROGRAM, SEPOLIA, chainWith, inputOf } from './fixtures.test.helpers.ts'
import { groupExitInstruction } from './operations/group-exit.ts'
import {
  engineDetached,
  engineMetas,
  engineSwapAccounts,
  scopedEngineFor,
  targetEngineScope,
} from './operations/hook-writes.ts'
import { idlLaneOwnLimits, parseLaneOwnLimits } from './operations/lanes.ts'
import { groupFeeCapWrite } from './operations/lifecycle.ts'
import { stampLaneRateLimitsInstruction } from './operations/migration.ts'
import { requireDrivenSecurityHome } from './operations/policies.ts'
import { proveLaneUidInstruction, setGroupProvidersInstruction } from './operations/providers.ts'
import {
  setPolicyRemotePoolEntryInstruction,
  setSendBudgetInstruction,
} from './operations/record-entries.ts'
import { type PoolGroupBuild, uniqueKeys } from './operations/write-common.ts'
import { lane2iState, runbookSteps } from './planners/upgrade-status.ts'
import { POOL_GROUP_PROGRAM_ERROR_RECOVERY, poolGroupProgramError } from './program-errors.ts'
import {
  POOL_GROUPS_PROGRAM_IDL,
  poolGroupProgramStage,
  requireStage,
  stageAtLeast,
} from './program.ts'
import {
  GRANT_GATED_INSTRUCTIONS,
  GROUP_ROLE_GRANT_DISCRIMINATOR,
  GROUP_ROLE_GRANT_LEN,
  attachRoleGrants,
  decodePoolGroupRoleGrant,
  readRoleGrants,
  roleWriteGrantAccounts,
  stripRoleGrants,
} from './role-grants.ts'
import {
  activateNowGate,
  isGroupOwner,
  requireSkipDetachAllowed,
  roleBit,
  rolesOf,
} from './roles.ts'

const key = (n: number) => new PublicKey(Buffer.alloc(32, n))
const refused = (re: RegExp) => (e: unknown) =>
  e instanceof CCTParamsInvalidError && re.test(e.message)
const decodeRefused = (re: RegExp) => (e: unknown) =>
  e instanceof CCTDataDecodeError && re.test(String(e.context.reason))
const missing2i = (e: unknown) =>
  e instanceof CCTOperationUnsupportedError && e.context.feature === 'parity2i'

describe('S11: the vendored 2i IDL (6b40498) against 2h (7b2843b)', () => {
  const coder2h = sizedCoder(BM_2H)
  const coder2i = sizedCoder(BM_2I)

  it('every 2h instruction exists in 2i with its 2h encoding as a prefix (trailing bytes a 2h program ignores)', () => {
    let checked = 0
    for (const ix of BM_2H.instructions) {
      const name = ix.name
      assert.ok(
        BM_2I.instructions.some((i) => i.name === name),
        `${name} is gone in 2i`,
      )
      // the 2h args at their zero value, as the 2h coder reads a zero-filled payload
      const tag = sighash(
        'global',
        name.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`),
      )
      const zero = Buffer.concat([tag, Buffer.alloc(4096)])
      const args2h = coder2h.instruction.decode(zero)
      assert.ok(args2h, name)
      const enc2h = coder2h.instruction.encode(name, args2h.data)
      // the same bytes, decoded as 2i (appended fields read zero: None, default slots, 0)
      const args2i = coder2i.instruction.decode(Buffer.concat([enc2h, Buffer.alloc(4096)]))
      assert.ok(args2i, name)
      const enc2i = coder2i.instruction.encode(name, args2i.data)
      assert.ok(
        enc2i.subarray(0, enc2h.length).equals(enc2h),
        `${name}: the 2i encoding does not start with the 2h one`,
      )
      checked++
    }
    assert.ok(checked > 100)
  })

  it('the instructions 2i adds (P-L, P-H, P-T, P-G, b1, b2, b3a, 2i-d)', () => {
    const had = new Set<string>(BM_2H.instructions.map((i) => i.name))
    assert.deepEqual(
      BM_2I.instructions
        .map((i) => i.name)
        .filter((n) => !had.has(n))
        .sort(),
      [
        'assignMemberPolicies',
        'getGovernanceDelays',
        'groupExit',
        'groupFence',
        'observeGroupChains',
        'observeGroupRoleHolders',
        'observeGroupSync',
        'proveLaneUid',
        'setGroupProviders',
        'setPolicyRemotePoolEntry',
        'setSendBudget',
        'stampLaneRateLimits',
        'syncGroupRecords',
        'syncMemberCcvs',
        'updateMemberRemoteTokens',
      ],
    )
  })

  it('every 2h error keeps its code and name (errors are appended): the SDK maps by name', () => {
    const errors2i = new Map(BASE_2I.errors.map((e) => [e.code, e.name]))
    for (const e of BASE_2H.errors) assert.equal(errors2i.get(e.code), e.name, String(e.code))
    for (const name of ['UnlinkLeavesLaneUnlimited', 'ExitTokenStateMissing', 'InvalidRoleGrant'])
      assert.ok(
        BASE_2I.errors.some((e) => e.name === name),
        name,
      )
    // a 2i code resolves to its name and recovery, wherever the merge put it
    const code = BASE_2I.errors.find((e) => e.name === 'ExitTokenStateMissing')!.code
    const named = poolGroupProgramError(code, [])
    assert.equal(named.name, 'ExitTokenStateMissing')
    assert.match(named.text, /State/)
    // every recovery row names an IDL error (the table is keyed by name)
    const names = new Set<string>(POOL_GROUPS_PROGRAM_IDL.errors.map((e) => e.name))
    for (const name of Object.keys(POOL_GROUP_PROGRAM_ERROR_RECOVERY))
      assert.ok(names.has(name), name)
  })

  it('every 2h event keeps its discriminator; the four rate-limit events and the P-G exit event are new', () => {
    const had = new Set<string>(BASE_2H.events.map((e) => e.name))
    for (const e of BASE_2H.events)
      assert.ok(
        POOL_GROUPS_PROGRAM_IDL.events.some((x) => x.name === e.name),
        e.name,
      )
    for (const name of [
      'OutboundRateLimitConsumed',
      'InboundRateLimitConsumed',
      'FastFinalityOutboundRateLimitConsumed',
      'FastFinalityInboundRateLimitConsumed',
      'LaneRateLimitStamped',
      'LaneOwnLimitsSet',
      'GroupExitEvent',
      'RegistryCountSaturated',
      'PolicyEngineLeftAttached',
    ])
      assert.ok(!had.has(name) && POOL_GROUPS_PROGRAM_IDL.events.some((x) => x.name === name), name)
    // LaneRateLimitConsumed stays decodable for 2h slots
    assert.ok(POOL_GROUPS_PROGRAM_IDL.events.some((x) => x.name === 'LaneRateLimitConsumed'))
  })
})

describe('S11: 2i decoders on real 2h bytes and on 2i layouts', () => {
  it('a real 2h group (v3) reads its 2i ext as default: the 2h shape', () => {
    const g = decodePoolGroupIdlAccount('group', GROUP_V3, 'g')
    assert.equal(g.ext.extRevision, 0)
    assert.equal(groupExt2i(g).roleGrantCount, 0)
    assert.equal(groupExt2i(g).providerFlags, 0)
  })

  it('a group region not written by 2i reads as default whatever it holds; legacy roles re-read the same bytes', () => {
    const v2 = decodePoolGroupIdlAccount('group', GROUP_V2, 'g')
    // the 224 bytes as a 2a-2f group holds them: seven keys
    const legacy = legacyRolesOf(v2)
    assert.equal(Object.keys(legacy).length, 7)
    const dirty = { ...v2, ext: { ...v2.ext, extRevision: 7, roleGrantCount: 99 } }
    assert.equal(groupExt2i(dirty).roleGrantCount, 0)
    const written = { ...v2, ext: { ...v2.ext, extRevision: 1, roleGrantCount: 3 } }
    assert.equal(groupExt2i(written).roleGrantCount, 3)
    // a roundtrip of the region keeps the bytes (`legacyRolesOf` re-encodes `ext`)
    const policyAdmin = key(5)
    const raw = poolGroupsCoder.types.encode('LegacyGroupRoles', { ...legacy, policyAdmin })
    const ext = poolGroupsCoder.types.decode<typeof v2.ext>('GroupExt2i', raw)
    assert.ok(legacyRolesOf({ ext }).policyAdmin.equals(policyAdmin))
  })

  it('real 2h lanes (revision 0 and 1) read the 2i carves as zero', () => {
    for (const data of [LANE_REV0, LANE_REV1]) {
      const ext = decodePoolGroupChainConfigV2(data, 'lane').ext!
      assert.equal(ext.laneFlags, 0)
      assert.equal(ext.assignmentEpoch, 0)
      assert.equal(ext.uidFactoryGeneration, 0)
      assert.equal(ext.ccvInlineLockedUntil, 0n)
      assert.equal(ext.policySlots.length, 4)
    }
  })

  /** Where LANE_REV1's tail starts (its group key). */
  const tailAt = () => {
    const lane = decodePoolGroupChainConfigV2(LANE_REV1, 'lane')
    return LANE_REV1.indexOf(new PublicKey(lane.ext!.poolGroupAddress!).toBuffer(), 8 + 2 + 8 + 32)
  }
  /** The class source bytes follow the group key. */
  const classSourceAt = () => tailAt() + 32
  /** The carved fields follow member_index (180 bytes into the tail). */
  const carvedAt = () => tailAt() + 32 + 4 + 128 + 2 + 1 + 8 + 1 + 4

  /** LANE_REV1 with its 2i carves set and, at revision 2, the `LaneExt2i` trailer appended. */
  function lane2i(opts: { revision: 1 | 2; flags: number; lock?: bigint; slot4?: PublicKey }) {
    const carved = carvedAt()
    const data = Buffer.from(LANE_REV1)
    data.writeUInt8(opts.revision, carved)
    data.writeUInt32LE(9, carved + 18) // assignment_epoch
    data.writeUInt8(opts.flags, carved + 22) // lane_flags
    data.writeUInt8(1, carved + 23) // inline_hook_flags
    data.writeUInt8(3, carved + 24) // uid_factory_generation
    data.writeUInt8(0b10, carved + 25) // member_types
    if (opts.revision < 2) return data
    const ext2i = Buffer.alloc(96)
    ;(opts.slot4 ?? PublicKey.default).toBuffer().copy(ext2i, 0)
    ext2i.writeBigInt64LE(opts.lock ?? 0n, 64)
    return Buffer.concat([data, ext2i])
  }

  it('a 2i lane: the carves in order (design 26 §8.5) and the revision-2 trailer (slots 4-5, the a4 lock)', () => {
    const r1 = decodePoolGroupChainConfigV2(
      lane2i({ revision: 1, flags: LANE_FLAG_RATE_LIMIT_SYNCED }),
      'lane',
    ).ext!
    assert.equal(r1.extRevision, 1)
    assert.equal(r1.laneFlags, LANE_FLAG_RATE_LIMIT_SYNCED)
    assert.equal(r1.assignmentEpoch, 9)
    assert.equal(r1.inlineHookFlags, 1)
    assert.equal(r1.uidFactoryGeneration, 3)
    assert.equal(r1.memberTypes, 0b10)
    const r2 = decodePoolGroupChainConfigV2(
      lane2i({ revision: 2, flags: 0, lock: 1_900_000_000n, slot4: key(4) }),
      'lane',
    ).ext!
    assert.equal(r2.extRevision, 2)
    assert.equal(r2.ccvInlineLockedUntil, 1_900_000_000n)
    assert.equal(r2.policySlots.length, 6)
    assert.equal(r2.policySlots[4], key(4).toBase58())
    assert.equal(r2.policySlots[5], null)
    // revision 3 is a newer program's: refused, never guessed
    const r3 = lane2i({ revision: 2, flags: 0 })
    r3.writeUInt8(3, carvedAt())
    assert.throws(
      () => decodePoolGroupChainConfigV2(r3, 'lane'),
      decodeRefused(/newer than this SDK/),
    )
    // slots 4-5 below revision 2 are refused (InvalidClassSource)
    const low = lane2i({ revision: 1, flags: 0 })
    low.writeUInt8(7, classSourceAt())
    assert.throws(
      () => decodePoolGroupChainConfigV2(low, 'lane'),
      decodeRefused(/InvalidClassSource/),
    )
  })

  it('lane2iState: revision, stamp, lock', () => {
    const lane = decodePoolGroupChainConfigV2(
      lane2i({ revision: 2, flags: LANE_FLAG_RATE_LIMIT_SYNCED, lock: 5n }),
      'lane',
    )
    const s = lane2iState({
      mint: new PublicKey(lane.mint),
      selector: lane.remoteChainSelector,
      ext: lane.ext,
      v2: { address: PublicKey.default, lane },
    })
    assert.deepEqual(
      { revision: s.revision, synced: s.synced, lock: s.ccvInlineLockedUntil, fee: s.feeBps10000 },
      { revision: 2, synced: true, lock: 5n, fee: false },
    )
  })

  it("a real bound State reads left_at 0 and no suffix; a 2i State's sections follow the tail", () => {
    const allow = poolStateAllowListLen(STATE_BOUND)
    const t = readStateGroupTail(STATE_BOUND, allow)
    assert.ok(t.layout === 'group64')
    assert.equal(t.leftAt, 0n)
    assert.equal(t.assignmentEpoch, 0)
    assert.equal(t.suffixBytes, 0)
    const left = Buffer.from(STATE_BOUND)
    const at = left.length - 64
    left.writeUInt8(1, at + 43) // left
    left.writeBigInt64LE(1_700_000_123n, at + 56)
    const withSections = Buffer.concat([left, Buffer.alloc(46 + 8)])
    const t2 = readStateGroupTail(withSections, allow)
    assert.ok(t2.layout === 'group64')
    assert.equal(t2.left, true)
    assert.equal(t2.leftAt, 1_700_000_123n)
    assert.equal(t2.suffixBytes, 54)
  })

  it('a scoped engine (bit 6) reads scopedAuthority; no static index is taken from it', () => {
    const engine = {
      program: key(1),
      staticAccounts: [key(2)],
      writableStatics: 1 | ENGINE_SCOPED_AUTHORITY | ENGINE_PROVIDES_POOL_DATA,
      onSend: true,
      onReceive: true,
    }
    const h = decodeHookConfig({ allowlist: null, blocklist: null, policyEngine: engine })
    assert.ok(h.policyEngine)
    assert.deepEqual(h.policyEngine.writableStatics, [0])
    assert.equal(h.policyEngine.scopedAuthority, true)
    assert.equal(h.policyEngine.providesPoolData, true)
    const plain = decodeHookConfig({
      allowlist: null,
      blocklist: null,
      policyEngine: { ...engine, writableStatics: 0 },
    })
    assert.equal(plain.policyEngine?.scopedAuthority, undefined)
  })
})

describe('S11: program stage (2h / 2i) and the version check', () => {
  it('a 2h program reads 2h, a 2i program 2i; 2i-only encodings are refused on 2h', async () => {
    assert.equal(await poolGroupProgramStage(chainWith(new Map()), PROGRAM), '2h')
    assert.equal(
      await poolGroupProgramStage(chainWith(new Map(), { features: '2i' }), PROGRAM),
      '2i',
    )
    // a 2g program reads 2g; the writes then refuse it with the stage they need
    assert.equal(
      await poolGroupProgramStage(chainWith(new Map(), { features: '2g' }), PROGRAM),
      '2g',
    )
    assert.throws(
      () => requireStage('2g', '2h', PROGRAM, 'op', 'x'),
      (e: unknown) => e instanceof CCTOperationUnsupportedError && e.context.feature === 'parity2h',
    )
    requireStage('2i', '2i', PROGRAM, 'op', 'x')
    assert.throws(() => requireStage('2h', '2i', PROGRAM, 'op', 'x'), missing2i)
    // the stages are ordered: 2g < 2h < 2i (review B M3)
    assert.ok(stageAtLeast('2i', '2h') && stageAtLeast('2h', '2h') && !stageAtLeast('2g', '2h'))
    assert.ok(!stageAtLeast('2h', '2i'))
  })
})

describe('S11: 2i builders', () => {
  const chain = chainWith(new Map(), { features: '2i' })
  const payer = Keypair.generate().publicKey
  const b = (stage: '2h' | '2i'): PoolGroupBuild => ({
    chain,
    program: PROGRAM,
    stage,
    payer,
    operation: 'op',
  })
  const decode = (ix: TransactionInstruction) => {
    const d = poolGroupsCoder.instruction.decode(Buffer.from(ix.data))
    assert.ok(d)
    return d
  }
  const keys = (ix: TransactionInstruction) => ix.keys.map((k) => k.pubkey.toBase58())

  it('stamp_lane_rate_limits: records lead (each once), then [ChainConfig, V2, override] per lane, writable', async () => {
    const gcp = poolGroupPdas.groupChain(PROGRAM, GROUP, SEPOLIA)
    const mints = [key(7), key(8)]
    const ix = await stampLaneRateLimitsInstruction(b('2i'), payer, SEPOLIA, [gcp, gcp], mints)
    const d = decode(ix)
    assert.equal(d.name, 'stampLaneRateLimits')
    assert.equal(Number(Reflect.get(Object(d.data), 'recordCount')), 1)
    assert.equal(ix.keys.length, 3 + 1 + 6)
    assert.equal(ix.keys[3]!.pubkey.toBase58(), gcp.toBase58())
    assert.ok(ix.keys.slice(4).every((k) => k.isWritable))
    await assert.rejects(
      stampLaneRateLimitsInstruction(b('2h'), payer, SEPOLIA, [gcp], mints),
      missing2i,
    )
  })

  it('group_exit: file (PDA, the pair proof), close (rent payer), release (lane PDAs of every chain)', async () => {
    const mint = key(9)
    const owner = key(10)
    const file = await groupExitInstruction(b('2i'), owner, {
      action: 'fileNotice',
      group: GROUP,
      mint,
      pausedLane: { selector: SEPOLIA },
    })
    assert.equal(decode(file).name, 'groupExit')
    assert.deepEqual(Reflect.get(Object(decode(file).data), 'action'), { fileNotice: { mint } })
    assert.equal(
      file.keys[2]!.pubkey.toBase58(),
      poolGroupPdas.exitNotice(PROGRAM, GROUP, mint).toBase58(),
    )
    assert.ok(file.keys[1]!.isWritable && file.keys[2]!.isWritable && file.keys[3]!.isWritable)
    assert.equal(file.keys.length, 7 + 2)
    const notice = {
      address: poolGroupPdas.exitNotice(PROGRAM, GROUP, mint).toBase58(),
      group: GROUP.toBase58(),
      mint: mint.toBase58(),
      rentPayer: owner.toBase58(),
      filedAt: 1n,
    }
    const close = await groupExitInstruction(b('2i'), owner, { action: 'closeNotice', notice })
    assert.equal(keys(close).at(-1), owner.toBase58())
    assert.ok(close.keys.at(-1)!.isWritable)
    const release = await groupExitInstruction(b('2i'), owner, {
      action: 'releaseLeftSlot',
      group: GROUP,
      mint,
      chainSelectors: [SEPOLIA, 1n],
    })
    assert.equal(release.keys.length, 7 + 2)
    await assert.rejects(
      groupExitInstruction(b('2h'), owner, { action: 'closeNotice', notice }),
      missing2i,
    )
  })

  it('set_group_providers: [ProviderConfig (w), system, provider | factory + every record (w)], the authority pays', async () => {
    const authority = key(11)
    const src = await setGroupProvidersInstruction(b('2i'), GROUP, authority, {
      kind: 'remoteTokenSource',
      source: { kind: 'provider', program: key(12), staticAccounts: [key(13)], perMintEntry: true },
    })
    const config = poolGroupPdas.providerConfig(PROGRAM, GROUP, PublicKey.default)
    assert.equal(src.keys[4]!.pubkey.toBase58(), config.toBase58())
    assert.ok(src.keys[4]!.isWritable)
    assert.equal(keys(src).at(-1), key(12).toBase58())
    assert.ok(src.keys.find((k) => k.pubkey.equals(authority))!.isWritable)
    const roundtrip = Reflect.get(Object(decode(src).data), 'update')
    assert.ok(Reflect.get(Object(roundtrip), 'remoteTokenSource'))
    const factory = await setGroupProvidersInstruction(b('2i'), GROUP, authority, {
      kind: 'uidFactory',
      factory: null,
      chainSelectors: [SEPOLIA],
    })
    assert.equal(keys(factory).at(-1), poolGroupPdas.groupChain(PROGRAM, GROUP, SEPOLIA).toBase58())
  })

  it('prove_lane_uid, set_policy_remote_pool_entry, set_send_budget encode their params and PDAs', async () => {
    const uid = await proveLaneUidInstruction(
      b('2i'),
      GROUP,
      payer,
      { mint: key(14), selector: SEPOLIA },
      {
        program: key(15),
        statics: [key(16)],
      },
    )
    assert.equal(decode(uid).name, 'proveLaneUid')
    const address = Buffer.from('11'.repeat(32), 'hex')
    const entry = await setPolicyRemotePoolEntryInstruction(
      b('2i'),
      GROUP,
      payer,
      { selector: SEPOLIA, policyId: 2 },
      address,
      true,
      payer,
    )
    const record = poolGroupPdas.policyChain(
      PROGRAM,
      poolGroupPdas.policy(PROGRAM, GROUP, 2),
      SEPOLIA,
    )
    assert.equal(entry.keys[1]!.pubkey.toBase58(), record.toBase58())
    assert.equal(
      entry.keys[2]!.pubkey.toBase58(),
      poolGroupPdas.policyRemotePoolEntry(PROGRAM, record, address).toBase58(),
    )
    const budget = await setSendBudgetInstruction(
      b('2i'),
      GROUP,
      payer,
      { selector: SEPOLIA },
      { mode: 'wide' },
    )
    assert.deepEqual(
      JSON.parse(JSON.stringify(Reflect.get(Object(decode(budget).data), 'params'))).op,
      { mode: { mode: 1 } },
    )
  })
})

describe('S11: role grants (a15, recheck N-2)', () => {
  const group = GROUP
  const holder = key(20)
  const grantData = (roles: number, g = group) => {
    const d = Buffer.alloc(GROUP_ROLE_GRANT_LEN)
    GROUP_ROLE_GRANT_DISCRIMINATOR.copy(d, 0)
    d[8] = 1
    g.toBuffer().copy(d, 10)
    holder.toBuffer().copy(d, 42)
    d.writeUInt16LE(roles, 74)
    key(21).toBuffer().copy(d, 76)
    return d
  }

  it('decodes a grant by its fixed offsets; anything else is no grant', () => {
    const g = decodePoolGroupRoleGrant(grantData(roleBit('SECURITY_ROLE')), 'a')
    assert.ok(g)
    assert.equal(g.holder, holder.toBase58())
    assert.equal(g.roles, roleBit('SECURITY_ROLE'))
    assert.equal(g.payer, key(21).toBase58())
    assert.equal(decodePoolGroupRoleGrant(grantData(1).subarray(0, 100), 'a'), null)
    assert.equal(GROUP_ROLE_GRANT_DISCRIMINATOR.length, 8)
    assert.ok(
      GROUP_ROLE_GRANT_DISCRIMINATOR.equals(
        BorshAccountsCoder.accountDiscriminator('GroupRoleGrant'),
      ),
    )
  })

  it("the gates read a holder's grant (roles_of = inline | grant)", () => {
    const g = decodePoolGroupIdlAccount('group', GROUP_V3, 'g')
    assert.equal(rolesOf(g, holder), 0)
    const withGrant = Object.assign({}, g, {
      grants: new Map([[holder.toBase58(), roleBit('PAUSER_ROLE')]]),
    })
    assert.equal(rolesOf(withGrant, holder), roleBit('PAUSER_ROLE'))
  })

  it('attachRoleGrants appends a signer grant to gated instructions only, last; stripRoleGrants undoes it', async () => {
    const accounts = new Map([
      [
        poolGroupPdas.roleGrant(PROGRAM, group, holder).toBase58(),
        { data: grantData(roleBit('CONFIG_ROLE')), owner: PROGRAM },
      ],
    ])
    const chain = chainWith(accounts, { features: '2i' })
    const keys = [
      { pubkey: group, isSigner: false, isWritable: true },
      { pubkey: holder, isSigner: true, isWritable: false },
    ]
    const gated = new TransactionInstruction({
      programId: PROGRAM,
      keys,
      data: Buffer.concat([sighash('global', 'set_group_pause'), Buffer.alloc(2)]),
    })
    const positional = new TransactionInstruction({
      programId: PROGRAM,
      keys,
      data: Buffer.concat([sighash('global', 'materialize_group_lanes'), Buffer.alloc(8)]),
    })
    assert.ok(GRANT_GATED_INSTRUCTIONS.has('setGroupPause'))
    assert.ok(!GRANT_GATED_INSTRUCTIONS.has('materializeGroupLanes'))
    // the gates read the signer's grant by its PDA (review B M2): no scan
    const grants = await readRoleGrants(chain, PROGRAM, group, [
      holder,
      Keypair.generate().publicKey,
    ])
    assert.equal(grants.size, 1)
    const [a, p] = attachRoleGrants(PROGRAM, grants, [gated, positional])
    assert.equal(a!.keys.length, 3)
    assert.equal(
      a!.keys[2]!.pubkey.toBase58(),
      poolGroupPdas.roleGrant(PROGRAM, group, holder).toBase58(),
    )
    assert.equal(a!.keys[2]!.isWritable, false)
    assert.equal(p!.keys.length, 2)
    assert.equal(stripRoleGrants(PROGRAM, group, a!).keys.length, 2)
    // attaching twice adds nothing (idempotent), and a signer without a grant adds nothing
    assert.equal(attachRoleGrants(PROGRAM, grants, [a!])[0]!.keys.length, 3)
    const [n] = attachRoleGrants(PROGRAM, new Map(), [gated])
    assert.equal(n!.keys.length, 2)
  })

  it('role writes pass the holder grant once the group has grants; a full inline set grants into it (the owner pays)', async () => {
    const chain = chainWith(new Map(), { features: '2i' })
    const g3 = decodePoolGroupIdlAccount('group', GROUP_V3, 'g')
    const none = { ext: { ...g3.ext, extRevision: 0, roleGrantCount: 0 } }
    const some = { ext: { ...g3.ext, extRevision: 1, roleGrantCount: 2 } }
    const bit = roleBit('PAUSER_ROLE')
    assert.deepEqual(
      await roleWriteGrantAccounts(chain, PROGRAM, group, none, 'revoke', holder, bit),
      {
        accounts: [],
        authorityPays: false,
      },
    )
    const revoke = await roleWriteGrantAccounts(chain, PROGRAM, group, some, 'revoke', holder, bit)
    assert.equal(revoke.accounts.length, 1)
    assert.ok(revoke.accounts[0]!.isWritable)
    const fifth = await roleWriteGrantAccounts(
      chain,
      PROGRAM,
      group,
      none,
      'grant',
      holder,
      bit,
      true,
    )
    assert.equal(fifth.authorityPays, true)
    assert.equal(fifth.accounts.length, 2)
    // a revoke that empties the grant returns its rent to the payer
    const accounts = new Map([
      [
        poolGroupPdas.roleGrant(PROGRAM, group, holder).toBase58(),
        { data: grantData(bit), owner: PROGRAM },
      ],
    ])
    const empties = await roleWriteGrantAccounts(
      chainWith(accounts, { features: '2i' }),
      PROGRAM,
      group,
      some,
      'renounce',
      holder,
      bit,
    )
    assert.equal(empties.accounts.at(-1)!.pubkey.toBase58(), key(21).toBase58())
  })
})

describe('S11: exits (P-G a1, a2)', () => {
  it('decodes a notice and its window: immature, usable, expired', () => {
    const d = Buffer.alloc(GROUP_EXIT_NOTICE_LEN)
    GROUP_EXIT_NOTICE_DISCRIMINATOR.copy(d, 0)
    d[8] = 1
    GROUP.toBuffer().copy(d, 10)
    key(30).toBuffer().copy(d, 42)
    key(31).toBuffer().copy(d, 74)
    d.writeBigInt64LE(1_000n, 106)
    const n = decodePoolGroupExitNotice(d, 'n')
    assert.deepEqual(
      [n.group, n.mint, n.rentPayer, n.filedAt],
      [GROUP.toBase58(), key(30).toBase58(), key(31).toBase58(), 1_000n],
    )
    const week = 604_800n
    assert.equal(exitNoticeStatus(1_000n, 1_000n + week - 1n).status, 'immature')
    assert.equal(exitNoticeStatus(1_000n, 1_000n + week).status, 'usable')
    assert.equal(exitNoticeStatus(1_000n, 1_000n + 2n * week - 1n).status, 'usable')
    assert.equal(exitNoticeStatus(1_000n, 1_000n + 2n * week).status, 'expired')
    assert.throws(() => decodePoolGroupExitNotice(d.subarray(0, 100), 'n'))
  })

  it('a paused exit passes only with a usable notice, and names the program error otherwise', () => {
    const notice = {
      address: 'a',
      group: GROUP.toBase58(),
      mint: key(30).toBase58(),
      rentPayer: 'r',
      filedAt: 0n,
    }
    const week = 604_800n
    const delays = { ownerExitDelay: week, ownerExitWindow: week }
    const m = key(30).toBase58()
    const exits = (now: bigint, is2i = true, withNotice = true) => ({
      is2i,
      notices: new Map(withNotice ? [[m, notice]] : []),
      now,
      delays,
    })
    assert.equal(requirePausedExit('op', 'p', 'w', 'the group pause', m, exits(week)), notice)
    assert.throws(
      () => requirePausedExit('op', 'p', 'w', 'the group pause', m, exits(week - 1n)),
      refused(/ExitNoticeNotMatured/),
    )
    assert.throws(
      () => requirePausedExit('op', 'p', 'w', 'the group pause', m, exits(2n * week)),
      refused(/ExitNoticeExpired/),
    )
    assert.throws(
      () => requirePausedExit('op', 'p', 'w', 'the group pause', m, exits(week, true, false)),
      refused(/LanePausedByGroup.*exit notice/),
    )
    // the leave names its own error
    assert.throws(
      () =>
        requirePausedExit(
          'op',
          'p',
          'w',
          'the group pause',
          m,
          exits(week, true, false),
          'MemberPausedByGroup',
        ),
      refused(/MemberPausedByGroup/),
    )
    // a short-delays test build is judged by its own window (review A m6)
    const short = { ...exits(60n), delays: { ownerExitDelay: 60n, ownerExitWindow: 60n } }
    assert.equal(requirePausedExit('op', 'p', 'w', 'the group pause', m, short), notice)
    // 2h: no notice remedy is offered
    assert.throws(
      () => requirePausedExit('op', 'p', 'w', 'the group pause', m, exits(week, false, false)),
      (e: unknown) => e instanceof CCTParamsInvalidError && !/exit notice/.test(e.message),
    )
  })
})

describe('S11: governance and policy rules (P-G, P-H, P-T)', () => {
  it('a19: 2i raises below 10,000 with every record; 2h only lowers', () => {
    assert.deepEqual(groupFeeCapWrite('op', '2i', 1_000, 1_000), { passRecords: false })
    assert.deepEqual(groupFeeCapWrite('op', '2i', 1_000, 2_000), { passRecords: true })
    assert.deepEqual(groupFeeCapWrite('op', '2i', 1_000, 500), { passRecords: true })
    assert.deepEqual(groupFeeCapWrite('op', '2i', undefined, 9_999), { passRecords: false })
    assert.throws(
      () => groupFeeCapWrite('op', '2i', undefined, 10_000),
      refused(/InvalidTokenTransferFeeBps/),
    )
    assert.throws(() => groupFeeCapWrite('op', '2i', 1_000, 10_000), refused(/below 10000/))
    // a cap of 10,000 stored before 2i is kept as is
    assert.deepEqual(groupFeeCapWrite('op', '2i', 10_000, 10_000), { passRecords: false })
    assert.deepEqual(groupFeeCapWrite('op', '2h', 1_000, 500), { passRecords: true })
    assert.throws(
      () => groupFeeCapWrite('op', '2h', 1_000, 2_000),
      refused(/MaxBpsFeeCanOnlyDecrease/),
    )
    assert.deepEqual(groupFeeCapWrite('op', '2h', undefined, 10_000), { passRecords: false })
  })

  it('a4/a6: activate-now and skip_detach are the owner’s on 2i (CONFIG once renounced)', () => {
    const g = decodePoolGroupIdlAccount('group', GROUP_V3, 'g')
    assert.deepEqual(activateNowGate('2i'), { kind: 'owner' })
    assert.equal(activateNowGate('2h').kind, 'policy')
    requireSkipDetachAllowed('op', '2i', g, g.owner)
    requireSkipDetachAllowed('op', '2h', g, key(40))
    assert.throws(() => requireSkipDetachAllowed('op', '2i', g, key(40)), refused(/owner/))
    assert.ok(isGroupOwner(g, g.owner))
    const renounced = Object.assign({}, g, {
      owner: PublicKey.default,
      grants: new Map([[key(40).toBase58(), roleBit('CONFIG_ROLE')]]),
    })
    requireSkipDetachAllowed('op', '2i', renounced, key(40))
  })

  it('MJ-1: a driven lane keeps SECURITY home; hand-linked lanes and home moves pass', () => {
    const inline: PoolGroupClassSourceByte = { kind: 'inline' }
    const src = (security: PoolGroupClassSourceByte) => ({
      typeSource: {
        connection: inline,
        remotePool: inline,
        fee: inline,
        destOverhead: inline,
        rateLimit: inline,
        security,
      },
      policySlots: [key(50).toBase58(), null, null, null],
    })
    const driven = { ...src({ kind: 'default' }), groupDriven: true }
    requireDrivenSecurityHome('op', 'w', driven, src({ kind: 'default' }))
    assert.throws(
      () => requireDrivenSecurityHome('op', 'w', driven, src({ kind: 'inline' })),
      refused(/LaneGroupDriven/),
    )
    assert.throws(
      () => requireDrivenSecurityHome('op', 'w', driven, src({ kind: 'policy', slot: 0 })),
      refused(/LaneGroupDriven/),
    )
    // an off-home 2h lane may come home, or stay
    const offHome = { ...src({ kind: 'policy', slot: 0 }), groupDriven: true }
    requireDrivenSecurityHome('op', 'w', offHome, src({ kind: 'default' }))
    requireDrivenSecurityHome('op', 'w', offHome, src({ kind: 'policy', slot: 0 }))
    requireDrivenSecurityHome('op', 'w', { ...driven, groupDriven: false }, src({ kind: 'inline' }))
  })

  it('a13: new attachments are scoped on 2i; an edit of the same unscoped instance stays unscoped unless flipped', () => {
    const e = (p: number, bits = 0) => ({
      program: key(p),
      staticAccounts: [key(60)],
      writableStatics: bits,
      onSend: true,
      onReceive: false,
    })
    assert.equal(scopedEngineFor('2h', null, e(1))!.writableStatics, 0)
    assert.equal(scopedEngineFor('2i', null, e(1))!.writableStatics, ENGINE_SCOPED_AUTHORITY)
    assert.equal(scopedEngineFor('2i', e(1), e(1, 1))!.writableStatics, 1)
    assert.equal(scopedEngineFor('2i', e(1), e(1), true)!.writableStatics, ENGINE_SCOPED_AUTHORITY)
    assert.equal(scopedEngineFor('2i', e(1), e(2))!.writableStatics, ENGINE_SCOPED_AUTHORITY)
    // a flip detaches the 2h-signed attach; a same-mode edit does not
    assert.equal(engineDetached(e(1), e(1, ENGINE_SCOPED_AUTHORITY), false), true)
    assert.equal(engineDetached(e(1), e(1, 1), false), false)
    // two signers count two accounts
    assert.equal(
      engineSwapAccounts(1, e(1), e(1, ENGINE_SCOPED_AUTHORITY)) -
        engineSwapAccounts(1, e(1), e(1)),
      1,
    )
    // the scoped signer is the (group, engine, scope, chain) PDA
    const scope = targetEngineScope(PROGRAM, GROUP, { selector: SEPOLIA, policyId: 3 })
    const metas = engineMetas(PROGRAM, GROUP, e(1, ENGINE_SCOPED_AUTHORITY), scope)
    assert.equal(
      metas[1]!.pubkey.toBase58(),
      poolGroupPdas
        .scopedHookAuthority(
          PROGRAM,
          GROUP,
          key(1),
          poolGroupPdas.policy(PROGRAM, GROUP, 3),
          SEPOLIA,
        )
        .toBase58(),
    )
    assert.equal(
      engineMetas(PROGRAM, GROUP, e(1), scope)[1]!.pubkey.toBase58(),
      poolGroupPdas.hookAuthority(PROGRAM, GROUP).toBase58(),
    )
  })

  it('P-T own limits: the FTF pair goes to lanes with an override only, both or neither', () => {
    const rl = { enabled: true, capacity: 10n, rate: 1n }
    const limits = parseLaneOwnLimits('op', {
      inbound: rl,
      outbound: rl,
      ftfInbound: rl,
      ftfOutbound: rl,
    })!
    assert.equal(idlLaneOwnLimits(limits, false).ftfInbound, null)
    assert.ok(new BN(10).eq(idlLaneOwnLimits(limits, true).ftfOutbound!.capacity))
    assert.throws(
      () => parseLaneOwnLimits('op', { inbound: rl, outbound: rl, ftfInbound: rl }),
      refused(/go together/),
    )
    assert.equal(parseLaneOwnLimits('op', undefined), undefined)
  })

  it('the runbook order: migrate records, the FTF buckets, lanes, then the crank (unstamped lanes only)', () => {
    const lane = (revision: number, synced: boolean, n: number, needsFtfBuckets = false) => ({
      tokenAddress: key(n).toBase58(),
      remoteChainSelector: SEPOLIA,
      revision,
      synced,
      ccvInlineLockedUntil: 0n,
      feeBps10000: false,
      needsFtfBuckets,
      memberTypes: 0,
      driver: false,
      pinnedDriven2h: false,
      ccvFromMint: false,
    })
    const steps = runbookSteps(
      [
        { remoteChainSelector: SEPOLIA, version: 1 },
        { remoteChainSelector: 1n, version: 2 },
      ],
      [lane(0, false, 1, true), lane(1, false, 2), lane(1, true, 3)],
    )
    // full op names as follow-ups (review B m2)
    assert.deepEqual(
      steps.map((s) => [
        s.operation,
        (inputOf(s, 'tokenAddresses') as string[] | undefined)?.length ?? 0,
        inputOf(s, 'remoteChainSelector') ?? inputOf(s, 'group'),
      ]),
      [
        ['migratePoolGroupRecords', 0, true],
        ['initPoolGroupLaneFtfBuckets', 1, SEPOLIA],
        ['migratePoolGroupLanes', 1, SEPOLIA],
        ['stampPoolGroupLaneRateLimits', 2, SEPOLIA],
      ],
    )
    assert.deepEqual(runbookSteps([], [lane(1, true, 3)]), [])
  })

  it('uniqueKeys keeps first-seen order', () => {
    assert.deepEqual(uniqueKeys([key(1), key(2), key(1)]).map(String), [key(1), key(2)].map(String))
  })
})

describe('S11: rate-limit events (P-T a16) and 2i warnings', () => {
  const mint = key(70)
  const amount = new BN(5)
  const chain1 = new BN(1)

  it('the join rule pairs each rate-limit event with the next transfer of the same mint and amount', () => {
    const rl: PoolGroupEvent = {
      name: 'OutboundRateLimitConsumed',
      data: { group: GROUP, mint, remoteChainSelector: chain1, amount },
      index: 0,
    }
    const lob: PoolGroupEvent = {
      name: 'LockedOrBurned',
      data: { mint, remoteChainSelector: chain1, sender: mint, amount },
      index: 1,
    }
    const { pairs, unpaired } = joinPoolGroupRateLimitEvents([rl, lob, { ...lob, index: 2 }])
    assert.equal(pairs.length, 1)
    assert.equal(unpaired.length, 1)
    // an inbound event never pairs with an outbound transfer; another amount never pairs
    const inbound: PoolGroupEvent = { ...rl, name: 'InboundRateLimitConsumed' }
    assert.equal(joinPoolGroupRateLimitEvents([inbound, lob]).pairs.length, 0)
    const other: PoolGroupEvent = {
      ...rl,
      data: { group: GROUP, mint, remoteChainSelector: chain1, amount: new BN(6) },
    }
    assert.equal(joinPoolGroupRateLimitEvents([other, lob]).pairs.length, 0)
  })

  it('RegistryCountSaturated and PolicyEngineLeftAttached are warnings', () => {
    assert.equal(
      poolGroupEventWarning({ name: 'RegistryCountSaturated', data: { group: GROUP }, index: 0 })
        ?.check,
      'LANE_COUNT_DRIFT',
    )
    const left = poolGroupEventWarning({
      name: 'PolicyEngineLeftAttached',
      data: {
        group: GROUP,
        remoteChainSelector: null,
        policy: null,
        engine: {
          program: key(71),
          staticAccounts: [],
          writableStatics: 0,
          onSend: true,
          onReceive: true,
        },
      },
      index: 0,
    })
    assert.match(left?.reason ?? '', /skip_detach/)
  })
})
