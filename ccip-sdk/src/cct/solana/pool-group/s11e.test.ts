/**
 * SDK S11 phase 2 (2i b1 at 15f978b): the vendored IDL and the `2i-b1` stage, the `GroupMember` v2
 * decode, staleness and resync records, the lock rule, and the b1 ops through generate and recheck:
 * member assignment (with its bundled resync), the resync, named lane modes, the named
 * remote-token scope, `close_policy`, the leave's trailing policies and the b1 close order.
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { Keypair, PublicKey, SYSVAR_CLOCK_PUBKEY } from '@solana/web3.js'

import { IDL as BASE_2I } from '../../../solana/idl/pool-groups-9aa10b7/BASE_TOKEN_POOL.ts'
import { IDL as BM_2I } from '../../../solana/idl/pool-groups-9aa10b7/BURN_MINT_TOKEN_POOL.ts'
import '../../../all-chains.ts'
import { CCTOperationUnsupportedError, CCTParamsInvalidError } from '../../errors.ts'
import {
  type PoolGroupLaneExt,
  LANE_LINKED_MARKER,
  POLICY_CHAIN_RECORD_FIXED_LEN,
  decodePoolGroupMember,
  poolGroupPdas,
  poolGroupsCoder,
} from './accounts.ts'
import { typeBit } from './decode.ts'
import {
  type Accounts,
  GCP,
  GROUP,
  MINT,
  PROGRAM,
  SEPOLIA,
  STATE,
  account,
  bn,
  chainConfigData,
  chainConfigV2Data,
  chainWith,
  clockData,
  disc,
  encodeType,
  groupChainData,
  lane,
} from './fixtures.test.helpers.ts'
import {
  POOL_GROUP_MEMBER_POLICY_OPERATIONS,
  assignMembersPerTransaction,
} from './operations/member-policies.ts'
import type { CloseLaneEntry } from './operations/members-common.ts'
import {
  POOL_GROUP_MEMBERSHIP_OPERATIONS,
  closeLanesInstructions,
} from './operations/membership.ts'
import { POOL_GROUP_POLICY_OPERATIONS } from './operations/policies.ts'
import { setGroupProvidersInstruction } from './operations/providers.ts'
import { followsMember, poolGroupLaneStale, resyncRecords } from './operations/resync.ts'
import { POOL_GROUP_PROGRAM_ERROR_RECOVERY } from './program-errors.ts'
import { poolGroupProgramStage, stageAtLeast } from './program.ts'
import { roleTable } from './roles.test.helpers.ts'
import { POOL_GROUP_ROLES } from './types.ts'

const OWNER = Keypair.generate().publicKey
const HOLDER = Keypair.generate().publicKey
const STRANGER = Keypair.generate().publicKey
const key = (n: number) => new PublicKey(Buffer.alloc(32, n))
const SYSVAR_OWNER = new PublicKey('Sysvar1111111111111111111111111111111111111')
const u32 = (n: number) => {
  const b = Buffer.alloc(4)
  b.writeUInt32LE(n)
  return b
}

/** A `GroupMember` (version 2 with `refs` as stored `id + 1`, else version 1). */
function memberData(
  mint: PublicKey,
  o: { index?: number; refs?: number[]; epoch?: number; count?: number } = {},
): Buffer {
  const v1 = [
    Buffer.from([o.refs ? 2 : 1, 255]),
    GROUP.toBuffer(),
    mint.toBuffer(),
    u32(o.index ?? 0),
    u32(0),
    OWNER.toBuffer(),
    u32(0),
    u32(0),
  ]
  const ext = o.refs ? [...o.refs.map(u32), u32(o.epoch ?? 0), u32(o.count ?? 0)] : []
  return Buffer.concat([disc('GroupMember'), ...v1, ...ext])
}

/** A version-2 `Policy` carrying `types`, on `chains`. */
function policyData(
  id: number,
  types: Parameters<typeof typeBit>[0][],
  o: { chains?: bigint[]; members?: number; providerFlags?: number } = {},
): Buffer {
  return account(
    'Policy',
    encodeType('Policy', (v) => {
      Object.assign(v, {
        version: 2,
        group: GROUP,
        policyId: id,
        classes: types.reduce((m, t) => m | typeBit(t), 0),
        memberRefCount: o.members ?? 0,
        providerFlags: o.providerFlags ?? 0,
        chainSelectors: (o.chains ?? []).map(bn),
      })
    }),
  )
}

/** A named policy's chain record (version 2, every type carried) with `mode` and a subset bitmap. */
function policyRecordData(
  id: number,
  o: { mode?: 'off' | 'allMembers' | 'subset'; bitmap?: number[] } = {},
): Buffer {
  const body = account(
    'PolicyChainRecord',
    encodeType('PolicyChainRecord', (v) => {
      Object.assign(v, {
        version: 2,
        policy: poolGroupPdas.policy(PROGRAM, GROUP, id),
        remoteChainSelector: bn(SEPOLIA),
        group: GROUP,
        classes: 0b11_1111,
        laneMode: { [o.mode ?? 'off']: {} },
      })
    }),
  )
  const fixed = Buffer.alloc(POLICY_CHAIN_RECORD_FIXED_LEN)
  body.copy(fixed, 0, 0, Math.min(body.length, POLICY_CHAIN_RECORD_FIXED_LEN))
  return Buffer.concat([fixed, Buffer.from(o.bitmap ?? [])])
}

type GroupOpts = {
  inline?: [string, PublicKey[]][]
  patch?: (v: Record<string, unknown>) => void
}

/** The group (version 3, Sepolia), its record and the clock. */
function groupAccounts(o: GroupOpts = {}): Accounts {
  const data = account(
    'Group',
    encodeType('Group', (v) => {
      Object.assign(v, {
        version: 3,
        owner: OWNER,
        maxBpsFee: 1000,
        chainSelectors: [bn(SEPOLIA)],
        nextPolicyId: 8,
      })
      if (o.inline) {
        const holders = Object.fromEntries(POOL_GROUP_ROLES.map((r) => [r, [] as PublicKey[]]))
        for (const [role, keys] of o.inline) holders[role] = keys
        Object.assign(v, { roles: roleTable(holders) })
      }
      o.patch?.(v)
    }),
  )
  return new Map([
    [GROUP.toBase58(), { data, owner: PROGRAM }],
    [GCP.toBase58(), { data: groupChainData({}), owner: PROGRAM }],
    [SYSVAR_CLOCK_PUBKEY.toBase58(), { data: clockData(), owner: SYSVAR_OWNER }],
  ])
}

const put = (a: Accounts, k: PublicKey, data: Buffer) =>
  a.set(k.toBase58(), { data, owner: PROGRAM })

/** A chain whose simulations succeed. */
function chainOf(accounts: Accounts, features: 'all' | '2i' | '2i-b1' = '2i-b1') {
  const chain = chainWith(accounts, {
    features,
    getProgramAccounts: async () => [],
    simulate: async () => ({
      context: { slot: 0 },
      value: { err: null, logs: [], unitsConsumed: 20_000, returnData: null },
    }),
  })
  Object.assign(chain.connection, { getSlot: async () => 100 })
  return chain
}

const base = (payer: PublicKey) => ({
  poolProgramAddress: PROGRAM.toBase58(),
  poolGroupAddress: GROUP.toBase58(),
  payer: payer.toBase58(),
  budget: { computeUnitPrice: 0 },
})
const authorityRefused = (e: unknown) =>
  e instanceof CCTParamsInvalidError && e.context.param === 'authority'
const needsB1 = (e: unknown) =>
  e instanceof CCTOperationUnsupportedError && e.context.feature === 'parity2iB1'
const programIxs = (result: {
  transactions: {
    instructions: {
      programId: PublicKey
      data: Buffer
      keys: { pubkey: PublicKey; isWritable: boolean; isSigner: boolean }[]
    }[]
  }[]
}) => result.transactions.flatMap((t) => t.instructions).filter((i) => i.programId.equals(PROGRAM))
const nameOf = (ix: { data: Buffer }) => poolGroupsCoder.instruction.decode(ix.data)?.name

// ─── IDL, stage, decoders, pure rules ─────────────────────────────────────────────────────────

describe('S11e: the 15f978b IDL and the 2i-b1 stage', () => {
  it('b1 adds assign_member_policies, appends policy_id and follow_member, and its errors by name', () => {
    assert.ok(BM_2I.instructions.some((i) => i.name === 'assignMemberPolicies'))
    const errors = new Set<string>(BASE_2I.errors.map((e) => e.name))
    const b1 = [
      'TokenHasConfig',
      'TokenNotInPolicy',
      'ReassignTooManyChains',
      'LaneAssignmentStale',
      'PolicyHasMembers',
      'MemberPolicyMissing',
    ] as const
    for (const name of b1) {
      assert.ok(errors.has(name), name)
      assert.ok(POOL_GROUP_PROGRAM_ERROR_RECOVERY[name], name)
    }
    assert.ok(errors.has('CcvChangeNeedsNotice'))
    const lanes = BM_2I.types.find((t) => t.name === 'SetGroupChainLanesParams')
    assert.ok(JSON.stringify(lanes).includes('policyId'))
    const assign = BM_2I.types.find((t) => t.name === 'AssignLanePoliciesParams')
    assert.ok(JSON.stringify(assign).includes('followMember'))
  })

  it('a named record holds its bitmap at 2,117 (note 33 §8: PolicyChainRecord::INIT_SPACE + 8)', () => {
    // INIT_SPACE counts the sections' vectors at their caps, which the IDL does not carry: pinned
    // to the program's constant (`bm/state.rs` POLICY_CHAIN_RECORD_FIXED_LEN at 15f978b)
    assert.equal(POLICY_CHAIN_RECORD_FIXED_LEN, 2117)
  })

  it('a 2i program before b1 reads 2i, with b1 2i-b1; 2i-b1 is at least 2i', async () => {
    assert.equal(await poolGroupProgramStage(chainOf(new Map(), '2i'), PROGRAM), '2i')
    assert.equal(await poolGroupProgramStage(chainOf(new Map(), '2i-b1'), PROGRAM), '2i-b1')
    assert.ok(stageAtLeast('2i-b1', '2i') && !stageAtLeast('2i', '2i-b1'))
  })

  it('GroupMember v2: policy refs (id + 1), epoch, subset count; v1 reads the group everywhere', () => {
    const v2 = decodePoolGroupMember(
      memberData(MINT, { refs: [4, 0, 0, 1, 0, 0], epoch: 7, count: 2 }),
      'm',
    )
    assert.deepEqual(v2.policyIds, [3, null, null, 0, null, null])
    assert.equal(v2.assignmentEpoch, 7)
    assert.equal(v2.connectionSubsetCount, 2)
    const v1 = decodePoolGroupMember(memberData(MINT), 'm')
    assert.deepEqual(v1.policyIds, [null, null, null, null, null, null])
    assert.equal(v1.assignmentEpoch, 0)
  })

  it('the lock rule: 4 members at 48 records, 3 with a grant', () => {
    assert.equal(assignMembersPerTransaction(48, 0), 4)
    assert.equal(assignMembersPerTransaction(48, 1), 3)
    assert.equal(assignMembersPerTransaction(0, 0), 28)
    assert.equal(assignMembersPerTransaction(56, 0), 0)
  })

  it('staleness and the resync records', () => {
    const lane: Pick<
      PoolGroupLaneExt,
      'poolGroupAddress' | 'memberTypes' | 'assignmentEpoch' | 'typeSource' | 'policySlots'
    > = {
      poolGroupAddress: GROUP.toBase58(),
      memberTypes: 0,
      assignmentEpoch: 3,
      typeSource: {
        connection: { kind: 'default' },
        fee: { kind: 'inline' },
        rateLimit: { kind: 'inline' },
        security: { kind: 'policy', slot: 0 },
        remotePool: { kind: 'inline' },
        destOverhead: { kind: 'inline' },
      },
      policySlots: [key(9).toBase58(), null, null, null],
    }
    assert.ok(followsMember(lane, 'connection'))
    assert.ok(!followsMember(lane, 'security'))
    const tail = (epoch: number) => ({
      group: GROUP.toBase58(),
      member: true,
      assignmentEpoch: epoch,
    })
    assert.equal(poolGroupLaneStale(lane, tail(3)), false)
    assert.equal(poolGroupLaneStale(lane, tail(4)), true)
    // a tail not bound to the lane's group: not judged
    assert.equal(poolGroupLaneStale(lane, { ...tail(4), group: key(1).toBase58() }), false)
    const records = resyncRecords(PROGRAM, GROUP, SEPOLIA, lane, [5, null, null, 2, null, null])
    assert.deepEqual(
      records.map(String),
      [
        poolGroupPdas.policyChain(PROGRAM, key(9), SEPOLIA),
        poolGroupPdas.policyChain(PROGRAM, poolGroupPdas.policy(PROGRAM, GROUP, 5), SEPOLIA),
      ].map(String),
    )
  })
})

// ─── assignPoolGroupMemberPolicies ──────────────────────────────────────────────────────────────

describe('S11e: assignPoolGroupMemberPolicies', () => {
  const op = POOL_GROUP_MEMBER_POLICY_OPERATIONS.assignPoolGroupMemberPolicies
  /** The group, the member (version 1: every source the group's), policy 3 (CONNECTION), a linked lane. */
  const accountsWith = (o: GroupOpts & { refs?: number[]; withRecord?: boolean } = {}) => {
    const v2 = chainConfigV2Data({
      group: GROUP,
      sources: [1, 1, 1, 1],
      rev1: { remotePool: 1, destOverhead: 1 },
    })
    const a = lane({ cc: chainConfigData(LANE_LINKED_MARKER), v2 })
    for (const [k, v] of groupAccounts(o)) a.set(k, v)
    put(
      a,
      poolGroupPdas.groupMember(PROGRAM, MINT),
      memberData(MINT, o.refs ? { refs: o.refs } : {}),
    )
    put(
      a,
      poolGroupPdas.policy(PROGRAM, GROUP, 3),
      policyData(3, ['connection', 'remotePool'], { chains: [SEPOLIA] }),
    )
    put(a, poolGroupPdas.policy(PROGRAM, GROUP, 4), policyData(4, ['fee']))
    if (o.withRecord !== false)
      put(
        a,
        poolGroupPdas.policyChain(PROGRAM, poolGroupPdas.policy(PROGRAM, GROUP, 3), SEPOLIA),
        policyRecordData(3, { mode: 'allMembers' }),
      )
    return a
  }
  const params = (payer: PublicKey, over: Record<string, unknown> = {}) => ({
    ...base(payer),
    policyType: 'connection' as const,
    policyId: 3,
    tokenAddresses: [MINT.toBase58()],
    ...over,
  })

  it('refused before b1 (parity2iB1): a 2i program would not decode it', async () => {
    await assert.rejects(op.generate(chainOf(accountsWith(), '2i'), params(OWNER)), needsB1)
  })

  it('CONNECTION: CONFIG passes; a CONNECTION holder alone and a stranger are refused (FINALITY_WRITE)', async () => {
    const a = accountsWith({
      inline: [
        ['CONFIG_ROLE', [HOLDER]],
        ['CONNECTION_ROLE', [key(77)]],
      ],
    })
    await assert.rejects(op.generate(chainOf(a), params(STRANGER)), authorityRefused)
    await assert.rejects(op.generate(chainOf(a), params(key(77))), authorityRefused)
    const result = await op.generate(chainOf(a), params(HOLDER))
    const ixs = programIxs(result)
    const assign = ixs.find((i) => nameOf(i) === 'assignMemberPolicies')!
    // group, authority (signer, writable: it pays member growth), event authority, program,
    // then system, Policy(3) (w), GroupMember (w), State (w)
    assert.ok(assign.keys[1]!.pubkey.equals(HOLDER) && assign.keys[1]!.isWritable)
    assert.deepEqual(
      assign.keys.slice(4).map((k) => [k.pubkey.toBase58(), k.isWritable]),
      [
        ['11111111111111111111111111111111', false],
        [poolGroupPdas.policy(PROGRAM, GROUP, 3).toBase58(), true],
        [poolGroupPdas.groupMember(PROGRAM, MINT).toBase58(), true],
        [STATE.toBase58(), true],
      ],
    )
    // N-2: the lane's resync follows in the same transaction, its member last
    const resync = ixs.find((i) => nameOf(i) === 'assignLanePolicies')!
    assert.ok(resync, 'bundled resync')
    assert.ok(resync.keys.at(-1)!.pubkey.equals(poolGroupPdas.groupMember(PROGRAM, MINT)))
    assert.deepEqual(result.resynced, [
      { tokenAddress: MINT.toBase58(), remoteChainSelector: SEPOLIA },
    ])
    assert.deepEqual(result.stale, [])
    // the proposal re-checks
    assert.ok(result.snapshot)
    const check = await op.recheck(
      chainOf(a),
      { program: PROGRAM, group: GROUP },
      result.snapshot,
      result.transactions,
    )
    assert.equal(check.ok, true)
  })

  it('a missing record leaves the lane unresyncable (LANE_ASSIGNMENT_STALE), the assignment still built', async () => {
    const a = accountsWith({ inline: [['CONFIG_ROLE', [HOLDER]]], withRecord: false })
    const result = await op.generate(chainOf(a), params(HOLDER))
    assert.ok(!programIxs(result).some((i) => nameOf(i) === 'assignLanePolicies'))
    assert.deepEqual(result.stale, [
      { tokenAddress: MINT.toBase58(), remoteChainSelector: SEPOLIA },
    ])
    assert.ok(result.findings.some((f) => f.check === 'LANE_ASSIGNMENT_STALE'))
  })

  it('gate 40 finding 3: resync: false lists the lane resync as a follow-up (else the lanes stay LaneAssignmentStale)', async () => {
    const a = accountsWith({ inline: [['CONFIG_ROLE', [HOLDER]]] })
    const result = await op.generate(chainOf(a), params(HOLDER, { resync: false }))
    assert.ok(!programIxs(result).some((i) => nameOf(i) === 'assignLanePolicies'))
    assert.deepEqual(result.stale, [
      { tokenAddress: MINT.toBase58(), remoteChainSelector: SEPOLIA },
    ])
    const resync = result.followUps?.find((f) => f.operation === 'resyncPoolGroupMemberLanes')
    assert.ok(resync, JSON.stringify(result.followUps?.map((f) => f.operation)))
    assert.deepEqual(resync.inputs, {
      tokenAddresses: [MINT.toBase58()],
      remoteChainSelectors: [SEPOLIA],
    })
    // bundled (the default): no follow-up
    const bundled = await op.generate(chainOf(a), params(HOLDER))
    assert.ok(!bundled.followUps?.some((f) => f.operation === 'resyncPoolGroupMemberLanes'))
  })

  it('refuses a policy that does not carry the type, an unchanged source, and unknown policies', async () => {
    const a = accountsWith({ inline: [['CONFIG_ROLE', [HOLDER]]] })
    await assert.rejects(
      op.generate(chainOf(a), params(HOLDER, { policyId: 4 })),
      /PolicyClassNotCarried/,
    )
    await assert.rejects(op.generate(chainOf(a), params(HOLDER, { policyId: null })), /already/)
    await assert.rejects(op.generate(chainOf(a), params(HOLDER, { policyId: 6 })), /does not exist/)
  })

  it('CONNECTION off a named policy with a subset count passes the old records (TokenHasConfig proof)', async () => {
    const a = accountsWith({ inline: [['CONFIG_ROLE', [HOLDER]]] })
    put(
      a,
      poolGroupPdas.groupMember(PROGRAM, MINT),
      memberData(MINT, { refs: [4, 0, 0, 0, 0, 0], count: 1 }),
    )
    const result = await op.generate(chainOf(a), params(HOLDER, { policyId: null, resync: false }))
    const assign = programIxs(result).find((i) => nameOf(i) === 'assignMemberPolicies')!
    const decoded = poolGroupsCoder.instruction.decode(assign.data)!.data as {
      params: { recordCount: number }
    }
    assert.equal(decoded.params.recordCount, 1)
    assert.ok(
      assign.keys.some((k) =>
        k.pubkey.equals(
          poolGroupPdas.policyChain(PROGRAM, poolGroupPdas.policy(PROGRAM, GROUP, 3), SEPOLIA),
        ),
      ),
    )
    assert.ok(result.findings.some((f) => f.check === 'LANE_ASSIGNMENT_STALE'))
  })
})

// ─── setPoolGroupPolicyChainLanes ─────────────────────────────────────────────────────────────

describe('S11e: setPoolGroupPolicyChainLanes (named lane modes)', () => {
  const op = POOL_GROUP_MEMBER_POLICY_OPERATIONS.setPoolGroupPolicyChainLanes
  const record = poolGroupPdas.policyChain(
    PROGRAM,
    poolGroupPdas.policy(PROGRAM, GROUP, 3),
    SEPOLIA,
  )
  const accountsWith = (
    refs: number[] | undefined,
    mode: 'off' | 'subset' = 'subset',
    bitmap: number[] = [],
  ) => {
    const a = groupAccounts({ inline: [['CONNECTION_ROLE', [HOLDER]]] })
    put(a, poolGroupPdas.groupMember(PROGRAM, MINT), memberData(MINT, refs ? { refs } : {}))
    put(a, record, policyRecordData(3, { mode, bitmap }))
    return a
  }
  const params = (over: Record<string, unknown> = {}) => ({
    ...base(HOLDER),
    policyId: 3,
    remoteChainSelector: SEPOLIA,
    ...over,
  })

  it('before b1 refused (a 2i program would write the group record: 33-B m-6)', async () => {
    await assert.rejects(
      op.generate(
        chainOf(accountsWith([4, 0, 0, 0, 0, 0]), '2i'),
        params({ addTokens: [MINT.toBase58()] }),
      ),
      needsB1,
    )
  })

  it('an add of a member not on the policy is TokenNotInPolicy; on it: [record (w), member (w)]', async () => {
    await assert.rejects(
      op.generate(chainOf(accountsWith(undefined)), params({ addTokens: [MINT.toBase58()] })),
      /TokenNotInPolicy/,
    )
    const result = await op.generate(
      chainOf(accountsWith([4, 0, 0, 0, 0, 0])),
      params({ addTokens: [MINT.toBase58()] }),
    )
    const [ix] = programIxs(result)
    const decoded = poolGroupsCoder.instruction.decode(ix!.data)!.data as {
      params: { policyId: number; add: number[] }
    }
    assert.equal(decoded.params.policyId, 3)
    assert.deepEqual(decoded.params.add, [0])
    assert.deepEqual(
      ix!.keys.slice(7, 9).map((k) => [k.pubkey.toBase58(), k.isWritable]),
      [
        [record.toBase58(), true],
        [poolGroupPdas.groupMember(PROGRAM, MINT).toBase58(), true],
      ],
    )
  })

  it('a removal passes the member (1 → 0 needs it); enabling from off must start paused', async () => {
    const result = await op.generate(
      chainOf(accountsWith([4, 0, 0, 0, 0, 0], 'subset', [1])),
      params({ removeTokens: [MINT.toBase58()] }),
    )
    assert.ok(
      programIxs(result)[0]!.keys.some((k) =>
        k.pubkey.equals(poolGroupPdas.groupMember(PROGRAM, MINT)),
      ),
    )
    await assert.rejects(
      op.generate(
        chainOf(accountsWith(undefined, 'off')),
        params({ laneMode: 'all-members', drivenLanesPaused: false }),
      ),
      /GroupLanesMustStartPaused/,
    )
  })

  it('a stranger is refused', async () => {
    await assert.rejects(
      op.generate(chainOf(accountsWith([4, 0, 0, 0, 0, 0])), {
        ...params({ addTokens: [MINT.toBase58()] }),
        ...base(STRANGER),
      }),
      authorityRefused,
    )
  })
})

// ─── the named remote-token scope, close_policy ────────────────────────────────────────────────

describe('S11e: PolicyRemoteTokenSource and close_policy', () => {
  it('set_group_providers with a policy: [ProviderConfig(group, Policy) (w), system, Policy (w)]; refused before b1', async () => {
    const b = (stage: '2i' | '2i-b1') => ({
      chain: chainOf(new Map(), stage),
      program: PROGRAM,
      stage,
      payer: OWNER,
      operation: 'op',
    })
    const request = {
      kind: 'remoteTokenSource' as const,
      policyId: 3,
      source: { kind: 'memberUniform' as const },
    }
    const ix = await setGroupProvidersInstruction(b('2i-b1'), GROUP, OWNER, request)
    const policy = poolGroupPdas.policy(PROGRAM, GROUP, 3)
    assert.deepEqual(
      ix.keys.slice(4).map((k) => [k.pubkey.toBase58(), k.isWritable]),
      [
        [poolGroupPdas.providerConfig(PROGRAM, GROUP, policy).toBase58(), true],
        ['11111111111111111111111111111111', false],
        [policy.toBase58(), true],
      ],
    )
    const decoded = poolGroupsCoder.instruction.decode(ix.data)!.data as {
      update: Record<string, unknown>
    }
    assert.ok('policyRemoteTokenSource' in decoded.update)
    await assert.rejects(setGroupProvidersInstruction(b('2i'), GROUP, OWNER, request), needsB1)
  })

  it('close_policy: PolicyHasMembers while assigned; its named ProviderConfig first when flagged', async () => {
    const op = POOL_GROUP_POLICY_OPERATIONS.closePoolGroupPolicy
    const policy = poolGroupPdas.policy(PROGRAM, GROUP, 3)
    const a = groupAccounts({ inline: [['CONFIG_ROLE', [HOLDER]]] })
    put(a, policy, policyData(3, ['connection'], { members: 1 }))
    await assert.rejects(
      op.generate(chainOf(a), { ...base(HOLDER), policyId: 3 }),
      /PolicyHasMembers/,
    )
    put(a, policy, policyData(3, ['connection'], { providerFlags: 1 }))
    const result = await op.generate(chainOf(a), { ...base(HOLDER), policyId: 3 })
    const [ix] = programIxs(result)
    assert.ok(ix!.keys.at(-1)!.pubkey.equals(poolGroupPdas.providerConfig(PROGRAM, GROUP, policy)))
    assert.ok(ix!.keys.at(-1)!.isWritable)
  })
})

// ─── close_group_lanes order on b1 ──────────────────────────────────────────────────────────────

describe('S11e: close_group_lanes on b1: wallet, exit zone, extras (scope configs, absent proofs), lanes', () => {
  it('a lane following its member on policy 3 whose record is missing: the group and policy scopes, then the proof', async () => {
    const policy = poolGroupPdas.policy(PROGRAM, GROUP, 3)
    const entry: CloseLaneEntry = {
      mint: MINT,
      key: { tokenAddress: MINT.toBase58(), remoteChainSelector: SEPOLIA },
      refs: [],
      metas: Array.from({ length: 6 }, (_, i) => ({
        pubkey: key(100 + i),
        isSigner: false,
        isWritable: true,
      })),
      connectionPolicy: policy,
    }
    const ref = { program: PROGRAM, group: GROUP }
    const [ix] = await closeLanesInstructions(
      chainOf(new Map()),
      ref,
      OWNER,
      OWNER,
      OWNER,
      [entry],
      '2i-b1',
    )
    // records (none), the owner wallet, the exit zone (the State), the extras (the lane's scope
    // config, the absent-record proof), then the lane's six accounts
    assert.deepEqual(
      ix!.keys.slice(7).map((k) => k.pubkey.toBase58()),
      [
        OWNER.toBase58(),
        STATE.toBase58(),
        poolGroupPdas.providerConfig(PROGRAM, GROUP, policy).toBase58(),
        poolGroupPdas.policyChain(PROGRAM, policy, SEPOLIA).toBase58(),
        ...entry.metas.map((m) => m.pubkey.toBase58()),
      ],
    )
    // the 2i (pre-b1) order is unchanged: the group config right after the wallet
    const [pre] = await closeLanesInstructions(
      chainOf(new Map(), '2i'),
      ref,
      OWNER,
      OWNER,
      OWNER,
      [entry],
      '2i',
    )
    assert.equal(
      pre!.keys[8]!.pubkey.toBase58(),
      poolGroupPdas.providerConfig(PROGRAM, GROUP, PublicKey.default).toBase58(),
    )
  })
})

// ─── the leave passes every assigned Policy (b1) ───────────────────────────────────────────────

describe("S11e: closePoolGroupMembers on b1 passes the leaving member's named policies last", () => {
  const POOL_OWNER = Keypair.generate().publicKey
  const accountsWith = (refs?: number[]) => {
    const a = groupAccounts()
    const member = memberData(MINT, refs ? { refs } : {})
    // the member's rent receiver is the pool owner here (its bytes after the two counters)
    POOL_OWNER.toBuffer().copy(member, 8 + 2 + 32 + 32 + 4 + 4)
    put(a, poolGroupPdas.groupMember(PROGRAM, MINT), member)
    put(
      a,
      STATE,
      account(
        'State',
        encodeType('State', (v) => {
          v.version = 1
          Object.assign(v.config as object, { mint: MINT, decimals: 9, owner: POOL_OWNER })
        }),
      ),
    )
    return a
  }
  const op = POOL_GROUP_MEMBERSHIP_OPERATIONS.closePoolGroupMembers
  const params = { ...base(POOL_OWNER), tokenAddresses: [MINT.toBase58()] }

  it('policies 3 and 0: trailing Policy(3), Policy(0) (w) after the member; 2i before b1 passes none', async () => {
    const result = await op.generate(chainOf(accountsWith([4, 0, 0, 1, 0, 0])), params)
    const ix = programIxs(result).find((i) => nameOf(i) === 'closeGroupMembers')!
    assert.deepEqual(
      ix.keys.slice(-2).map((k) => [k.pubkey.toBase58(), k.isWritable]),
      [
        [poolGroupPdas.policy(PROGRAM, GROUP, 3).toBase58(), true],
        [poolGroupPdas.policy(PROGRAM, GROUP, 0).toBase58(), true],
      ],
    )
    assert.ok(result.snapshot)
    const check = await op.recheck(
      chainOf(accountsWith([4, 0, 0, 1, 0, 0])),
      { program: PROGRAM, group: GROUP },
      result.snapshot,
      result.transactions,
    )
    assert.equal(check.ok, true)
    const pre = await op.generate(chainOf(accountsWith([4, 0, 0, 1, 0, 0]), '2i'), params)
    const preIx = programIxs(pre).find((i) => nameOf(i) === 'closeGroupMembers')!
    assert.ok(!preIx.keys.some((k) => k.pubkey.equals(poolGroupPdas.policy(PROGRAM, GROUP, 3))))
  })
})
