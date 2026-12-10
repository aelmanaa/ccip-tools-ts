/**
 * SDK S11 fix round 2 (recheck 35-fr1): the pool-data write of a grant-only holder (N1), the
 * emergency pause without the stage probe (N6), the hand-over follow-ups (N2), the 2i state
 * follow-ups and window (N5), and the tests that kill the surviving mutants: the 2i token-pause
 * rule (m3c), the multi-instance flip refusal and `skippedDetach` (m5), the opt-out close under a
 * pause (m6) and the kept external blocklist (m7).
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { type VersionedTransaction, Keypair, PublicKey, SYSVAR_CLOCK_PUBKEY } from '@solana/web3.js'

import '../../../all-chains.ts'
import { CCTParamsInvalidError } from '../../errors.ts'
import { deriveTokenPoolProgramDataPda } from '../programs/token-pool.ts'
import {
  LANE_DRIVEN_MARKER,
  LANE_LINKED_MARKER,
  poolGroupPdas,
  poolGroupsCoder,
} from './accounts.ts'
import { GROUP_EXIT_NOTICE_DISCRIMINATOR } from './exits.ts'
import {
  type Accounts,
  GCP,
  GROUP,
  MINT,
  NOW,
  POLICY_POOL,
  PROGRAM,
  SEPOLIA,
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
import { POOL_GROUP_DRIVEN_LANE_OPERATIONS } from './operations/driven-lanes.ts'
import { POOL_GROUP_HOOK_OPERATIONS } from './operations/hook-writes.ts'
import { POOL_GROUP_LANE_OPERATIONS } from './operations/lanes.ts'
import { POOL_GROUP_LIFECYCLE_OPERATIONS } from './operations/lifecycle.ts'
import { POOL_GROUP_PAUSE_OPERATIONS } from './operations/pauses.ts'
import { type MintFacts, planTokenPause, tokenPauseWrites } from './operations/token-pause.ts'
import { readPoolGroup2iState, runbookSteps } from './planners/upgrade-status.ts'
import { GROUP_ROLE_GRANT_DISCRIMINATOR } from './role-grants.ts'
import { roleTable } from './roles.test.helpers.ts'
import { type GroupRoleFacts, roleBit } from './roles.ts'
import { POOL_GROUP_ROLES } from './types.ts'

const OWNER = Keypair.generate().publicKey
const HOLDER = Keypair.generate().publicKey
const STRANGER = Keypair.generate().publicKey
const POOL_OWNER = Keypair.generate().publicKey
const NOTICE_PAYER = Keypair.generate().publicKey
const key = (n: number) => new PublicKey(Buffer.alloc(32, n))
const SYSVAR_OWNER = new PublicKey('Sysvar1111111111111111111111111111111111111')
const DAY = 86400n

const grantAccount = (holder: PublicKey, roles: number) =>
  Buffer.concat([
    GROUP_ROLE_GRANT_DISCRIMINATOR,
    poolGroupsCoder.types.encode('GroupRoleGrant', {
      version: 1,
      bump: 255,
      group: GROUP,
      holder,
      roles,
      payer: key(21),
      reserved: Array.from({ length: 16 }, () => 0),
    }),
  ])

type GroupOpts = {
  grants?: [PublicKey, number][]
  inline?: [string, PublicKey[]][]
  paused?: boolean
  record?: Parameters<typeof groupChainData>[0]
  patch?: (v: Record<string, unknown>) => void
}

/** The group (version 3, Sepolia), its record, the clock, and any grant accounts. */
function groupAccounts(o: GroupOpts = {}): Accounts {
  const grants = o.grants ?? []
  const data = account(
    'Group',
    encodeType('Group', (v) => {
      Object.assign(v, {
        version: 3,
        owner: OWNER,
        maxBpsFee: 1000,
        chainSelectors: [bn(SEPOLIA)],
        paused: !!o.paused,
      })
      if (o.inline) {
        const holders = Object.fromEntries(POOL_GROUP_ROLES.map((r) => [r, [] as PublicKey[]]))
        for (const [role, keys] of o.inline) holders[role] = keys
        Object.assign(v, { roles: roleTable(holders) })
      }
      if (grants.length)
        Object.assign(v.ext as object, { extRevision: 1, roleGrantCount: grants.length })
      o.patch?.(v)
    }),
  )
  const accounts: Accounts = new Map([
    [GROUP.toBase58(), { data, owner: PROGRAM }],
    [
      GCP.toBase58(),
      { data: groupChainData({ groupPaused: !!o.paused, ...o.record }), owner: PROGRAM },
    ],
    [SYSVAR_CLOCK_PUBKEY.toBase58(), { data: clockData(), owner: SYSVAR_OWNER }],
  ])
  for (const [holder, roles] of grants)
    accounts.set(poolGroupPdas.roleGrant(PROGRAM, GROUP, holder).toBase58(), {
      data: grantAccount(holder, roles),
      owner: PROGRAM,
    })
  return accounts
}

const DELAYS_IX = Buffer.from(
  poolGroupsCoder.instruction.encode('getGovernanceDelays', {}).subarray(0, 8),
)
const delays = poolGroupsCoder.types.encode('GovernanceDelays', {
  ownerExitDelay: bn(7 * 86400),
  ownerExitWindow: bn(7 * 86400),
  leftSlotReleaseDelay: bn(7 * 86400),
  testBuild: false,
})

/** A chain whose simulations succeed (the views answer the delays). */
function chainOf(
  accounts: Accounts,
  features: 'all' | '2i' | 'none',
  extra: { getProgramAccounts?: () => Promise<unknown> } = {},
) {
  const chain = chainWith(accounts, {
    features,
    getProgramAccounts: extra.getProgramAccounts ?? (async () => []),
    simulate: async (tx: VersionedTransaction) => {
      const isView = tx.message.compiledInstructions.some((ix) =>
        Buffer.from(ix.data).subarray(0, 8).equals(DELAYS_IX),
      )
      return {
        context: { slot: 0 },
        value: {
          err: null,
          logs: isView
            ? [
                `Program ${PROGRAM.toBase58()} invoke [1]`,
                `Program return: ${PROGRAM.toBase58()} ${delays.toString('base64')}`,
                `Program ${PROGRAM.toBase58()} success`,
              ]
            : [],
          unitsConsumed: 20_000,
          returnData: null,
        },
      }
    },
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
const programKeys = (result: {
  transactions: {
    instructions: { programId: PublicKey; keys: { pubkey: PublicKey; isWritable: boolean }[] }[]
  }[]
}) =>
  result.transactions
    .flatMap((t) => t.instructions)
    .filter((i) => i.programId.equals(PROGRAM))
    .flatMap((i) => i.keys)
const authorityRefused = (e: unknown) =>
  e instanceof CCTParamsInvalidError && e.context.param === 'authority'

// ─── N1: setPoolGroupLanePoolData by a grant-only holder ────────────────────────────────────────

describe('S11d N1: setPoolGroupLanePoolData honours a 2i role grant', () => {
  /** A linked lane (revision 1) of the group, with its group and record. */
  const accountsWith = (grants: [PublicKey, number][]) => {
    const v2 = chainConfigV2Data({
      group: GROUP,
      sources: [1, 1, 1, 1],
      rev1: { remotePool: 1, destOverhead: 1 },
      format: 1,
    })
    const a = lane({ cc: chainConfigData(LANE_LINKED_MARKER), v2 })
    for (const [k, v] of groupAccounts({ grants, record: { format: 1, longFee: true } }))
      a.set(k, v)
    return a
  }
  const params = (payer: PublicKey) => ({
    ...base(payer),
    tokenAddress: MINT.toBase58(),
    remoteChainSelector: SEPOLIA,
    poolDataFormat: 'long' as const,
    uid: `0x${'ab'.repeat(32)}`,
  })
  const op = POOL_GROUP_LANE_OPERATIONS.setPoolGroupLanePoolData

  it('a CONFIG grant-only holder sets a linked lane UID; its grant is attached; a stranger is refused', async () => {
    const chain = chainOf(accountsWith([[HOLDER, roleBit('CONFIG_ROLE')]]), '2i')
    // the mocked views report no trusted pool after the write: confirm the record pool's drop
    const result = await op.generate(chain, {
      ...params(HOLDER),
      confirmDropped: [
        {
          lane: { tokenAddress: MINT.toBase58(), remoteChainSelector: SEPOLIA },
          remotePools: [POLICY_POOL],
        },
      ],
    })
    const grant = poolGroupPdas.roleGrant(PROGRAM, GROUP, HOLDER)
    const meta = programKeys(result).find((k) => k.pubkey.equals(grant))
    assert.ok(meta, 'the signer grant is attached')
    assert.equal(meta.isWritable, false)
    await assert.rejects(op.generate(chain, params(STRANGER)), authorityRefused)
    // the proposal re-checks with its grant
    assert.ok(result.snapshot)
    const check = await op.recheck(
      chain,
      { program: PROGRAM, group: GROUP },
      result.snapshot,
      result.transactions,
    )
    assert.equal(check.ok, true)
  })
})

// ─── N6: the emergency pause without the stage probe ────────────────────────────────────────────

describe('S11d N6: a pause by an inline role needs no stage probe', () => {
  const op = POOL_GROUP_PAUSE_OPERATIONS.setPoolGroupPause
  /** A 2i chain whose stage probe fails as a broken RPC (it reads the program data). */
  const probeFails = (accounts: Accounts) => {
    const chain = chainOf(accounts, '2i')
    const read = chain.connection.getMultipleAccountsInfo.bind(chain.connection)
    const reads: string[] = []
    const programData = deriveTokenPoolProgramDataPda(PROGRAM)
    // every account read (round 7: single reads bypass the getAccountInfo memo too); the probe's
    // program data read fails
    Object.assign(chain.connection, {
      getMultipleAccountsInfo: async (keys: PublicKey[]) => {
        reads.push(...keys.map((k) => k.toBase58()))
        if (keys.some((k) => k.equals(programData))) throw new TypeError('fetch failed: 503')
        return read(keys)
      },
    })
    return { chain, reads }
  }
  const grantKey = poolGroupPdas.roleGrant(PROGRAM, GROUP, HOLDER)

  it('an inline PAUSER and UNPAUSER: no probe, no grant read, pauses while the probe would fail', async () => {
    const { chain, reads } = probeFails(
      groupAccounts({
        inline: [
          ['PAUSER_ROLE', [HOLDER]],
          ['UNPAUSER_ROLE', [HOLDER]],
        ],
      }),
    )
    const result = await op.generate(chain, { ...base(HOLDER), paused: true })
    // no probe, no grant read
    assert.ok(reads.includes(GROUP.toBase58()))
    assert.ok(!reads.includes(deriveTokenPoolProgramDataPda(PROGRAM).toBase58()))
    assert.ok(!reads.includes(grantKey.toBase58()))
    assert.ok(!programKeys(result).some((k) => k.pubkey.equals(grantKey)))
  })

  it('an inline PAUSER only: a failing probe falls back to the inline role', async () => {
    const { chain } = probeFails(groupAccounts({ inline: [['PAUSER_ROLE', [HOLDER]]] }))
    const result = await op.generate(chain, { ...base(HOLDER), paused: true })
    assert.ok(!programKeys(result).some((k) => k.pubkey.equals(grantKey)))
  })

  it('a grant-only PAUSER needs the probe: a failing probe refuses it', async () => {
    const { chain } = probeFails(groupAccounts({ grants: [[HOLDER, roleBit('PAUSER_ROLE')]] }))
    await assert.rejects(op.generate(chain, { ...base(HOLDER), paused: true }), /fetch failed/)
  })
})

// ─── N2: the hand-over lists grant holders ──────────────────────────────────────────────────────

describe('S11d N2: acceptPoolGroupOwnership names every holder that keeps a role', () => {
  it('a grant holder is in the revoke follow-ups', async () => {
    const pending = Keypair.generate().publicKey
    const accounts = groupAccounts({
      grants: [[HOLDER, roleBit('SECURITY_ROLE')]],
      patch: (v) => {
        Object.assign(v, { proposedOwner: pending })
        Object.assign(v.admin as object, { transferAt: bn(NOW - DAY) })
      },
    })
    const grantAddress = poolGroupPdas.roleGrant(PROGRAM, GROUP, HOLDER)
    const chain = chainOf(accounts, '2i', {
      getProgramAccounts: async () => [
        {
          pubkey: grantAddress,
          account: { ...accounts.get(grantAddress.toBase58())!, lamports: 1, executable: false },
        },
      ],
    })
    const result = await POOL_GROUP_LIFECYCLE_OPERATIONS.acceptPoolGroupOwnership.generate(
      chain,
      base(pending),
    )
    const followUps = (
      result as { followUps?: { operation: string; inputs?: Record<string, unknown> }[] }
    ).followUps
    assert.ok(
      followUps?.some(
        (f) =>
          f.operation === 'revokePoolGroupRole' &&
          f.inputs?.account === HOLDER.toBase58() &&
          f.inputs.role === 'SECURITY_ROLE',
      ),
      JSON.stringify(followUps),
    )
  })
})

// ─── N5: the 2i state follow-ups and window ─────────────────────────────────────────────────────

describe('S11d N5: getPoolGroup2iState', () => {
  it('migratePoolGroupRecords follow-up carries the op params (group, policyIds)', () => {
    const steps = runbookSteps([{ remoteChainSelector: SEPOLIA, version: 1 }], [], [2, 5])
    assert.deepEqual(steps[0], {
      operation: 'migratePoolGroupRecords',
      reason: steps[0]!.reason,
      inputs: { group: true, policyIds: [2, 5] },
    })
    assert.deepEqual(runbookSteps([], [], [3])[0]!.inputs, { group: false, policyIds: [3] })
  })

  it('a named lane that is not linked leaves the window unknown, not open', async () => {
    // an unlinked lane: read, but no group link
    const a = lane({ cc: chainConfigData(), v2: chainConfigV2Data() })
    for (const [k, v] of groupAccounts()) a.set(k, v)
    const state = await readPoolGroup2iState(chainOf(a, '2i'), { program: PROGRAM, group: GROUP }, [
      { mint: MINT, selector: SEPOLIA },
    ])
    assert.equal(state.rollbackWindow, 'unknown')
  })
})

// ─── m3c: the 2i token-pause rule through planTokenPause ────────────────────────────────────────

describe('S11d m3c: planTokenPause on 2i takes a free slot without a relationship', () => {
  const group: GroupRoleFacts = {
    owner: OWNER,
    roles: roleTable(Object.fromEntries(POOL_GROUP_ROLES.map((r) => [r, []]))),
    version: 3,
  }
  const fact = (over: Partial<MintFacts> = {}): MintFacts => ({
    mint: MINT,
    state: key(13),
    owner: POOL_OWNER,
    held: null,
    proof: null,
    lanes: [],
    ...over,
  })
  const plan = (facts: MintFacts[], stage: '2h' | '2i', co: PublicKey[] = []) =>
    planTokenPause('op', group, GROUP, OWNER, facts, tokenPauseWrites(true, true), co, stage)

  it('2i: one entry, no co-signer; 2h: TokenPauseNoRelationship', () => {
    const p = plan([fact()], '2i')
    assert.equal(p.entries[0]!.length, 1)
    assert.equal(p.entries[0]![0]!.cosigner, undefined)
    assert.throws(
      () => plan([fact()], '2h'),
      (e: unknown) =>
        e instanceof CCTParamsInvalidError && /TokenPauseNoRelationship/.test(e.message),
    )
  })

  it('2i: a slot another group holds paused still needs the token owner', () => {
    const held = { group: key(70).toBase58(), flags: [true, false] as const }
    assert.throws(
      () => plan([fact({ held })], '2i'),
      (e: unknown) =>
        e instanceof CCTParamsInvalidError && /TokenPauseHeldByOtherGroup/.test(e.message),
    )
    const ok = plan([fact({ held })], '2i', [POOL_OWNER])
    assert.equal(ok.entries[0]!.length, 1)
  })
})

// ─── m5: the engine-scope flip, one instance ────────────────────────────────────────────────────

describe('S11d m5: flipPoolGroupEngineScope', () => {
  const engine = (statics: PublicKey[]) => ({
    program: key(50),
    staticAccounts: statics,
    writableStatics: 0,
    onSend: true,
    onReceive: true,
  })
  const accountsWith = (recordStatics: PublicKey[]) =>
    groupAccounts({
      patch: (g) => {
        const security = (g.defaultPolicy as { security: Record<string, unknown> }).security
        security.hook = { allowlist: null, blocklist: null, policyEngine: engine([key(51)]) }
      },
      record: {
        hook: {
          engine: { program: key(50), statics: recordStatics, onSend: true, onReceive: true },
        },
      },
    })
  const params = { ...base(OWNER), engineProgram: key(50).toBase58() }
  const op = POOL_GROUP_HOOK_OPERATIONS.flipPoolGroupEngineScope

  it('two instances (different statics) are refused, naming each', async () => {
    await assert.rejects(
      op.generate(chainOf(accountsWith([key(52)]), '2i'), params),
      (e: unknown) =>
        e instanceof CCTParamsInvalidError &&
        e.context.param === 'staticAccounts' &&
        /2 instances/.test(e.message),
    )
  })

  it('one instance on two sections: the first detaches, the second is reported skippedDetach', async () => {
    const result = await op.generate(chainOf(accountsWith([key(51)]), '2i'), params)
    assert.deepEqual(result.sections, [{}, { remoteChainSelector: SEPOLIA }])
    assert.deepEqual(result.skippedDetach, [{ remoteChainSelector: SEPOLIA }])
    // naming the statics picks the instance
    const named = await op.generate(chainOf(accountsWith([key(52)]), '2i'), {
      ...params,
      staticAccounts: [key(52).toBase58()],
    })
    assert.deepEqual(named.sections, [{ remoteChainSelector: SEPOLIA }])
    assert.deepEqual(named.skippedDetach, [])
  })
})

// ─── m6: the opt-out close under a group pause, at op level ────────────────────────────────────

describe('S11d m6: closePoolGroupLanes (the opt-out) of a paused, still-admitted lane', () => {
  const member = () =>
    Buffer.concat([
      disc('GroupMember'),
      Buffer.from([1, 255]),
      GROUP.toBuffer(),
      MINT.toBuffer(),
      Buffer.alloc(4),
      Buffer.alloc(4),
      POOL_OWNER.toBuffer(),
      Buffer.alloc(4),
      Buffer.alloc(4),
    ])
  const notice = (filedAt: bigint) =>
    Buffer.concat([
      GROUP_EXIT_NOTICE_DISCRIMINATOR,
      poolGroupsCoder.types.encode('GroupExitNotice', {
        version: 1,
        bump: 254,
        group: GROUP,
        mint: MINT,
        rentPayer: NOTICE_PAYER,
        filedAt: bn(filedAt),
        reserved: Array.from({ length: 16 }, () => 0),
      }),
    ])
  /** A driven lane the record admits (all members) for a member that no longer lists the chain. */
  const accountsWith = (filedAt?: bigint) => {
    const v2 = chainConfigV2Data({
      group: GROUP,
      sources: [1, 1, 1, 1],
      rev1: { remotePool: 1, destOverhead: 1 },
      driven: true,
      memberIndex: 0,
    })
    const a = lane({ cc: chainConfigData(LANE_DRIVEN_MARKER), v2 })
    for (const [k, v] of groupAccounts({ paused: true, record: { laneMode: 'allMembers' } }))
      a.set(k, v)
    a.set(poolGroupPdas.groupMember(PROGRAM, MINT).toBase58(), { data: member(), owner: PROGRAM })
    if (filedAt !== undefined)
      a.set(poolGroupPdas.exitNotice(PROGRAM, GROUP, MINT).toBase58(), {
        data: notice(filedAt),
        owner: PROGRAM,
      })
    return a
  }
  const params = {
    ...base(POOL_OWNER),
    remoteChainSelector: SEPOLIA,
    tokenAddresses: [MINT.toBase58()],
    confirmInFlightDrained: [{ tokenAddress: MINT.toBase58(), remoteChainSelector: SEPOLIA }],
    confirmRemoteOutboundStopped: [{ tokenAddress: MINT.toBase58(), remoteChainSelector: SEPOLIA }],
  }
  const op = POOL_GROUP_DRIVEN_LANE_OPERATIONS.closePoolGroupLanes
  const paused = (e: unknown) =>
    e instanceof CCTParamsInvalidError && /LanePausedByGroup/.test(e.message)

  it('2h and 2i without a notice: LanePausedByGroup; 2i immature: ExitNoticeNotMatured', async () => {
    await assert.rejects(op.generate(chainOf(accountsWith(), 'all'), params), paused)
    await assert.rejects(op.generate(chainOf(accountsWith(), '2i'), params), paused)
    await assert.rejects(
      op.generate(chainOf(accountsWith(NOW - DAY), '2i'), params),
      (e: unknown) => e instanceof CCTParamsInvalidError && /ExitNoticeNotMatured/.test(e.message),
    )
  })

  it('2i with a matured notice: the pause no longer refuses it', async () => {
    await op.generate(chainOf(accountsWith(NOW - 8n * DAY), '2i'), params).catch((e: unknown) => {
      assert.ok(!paused(e), String(e))
    })
  })
})

// ─── m7: a kept external blocklist ──────────────────────────────────────────────────────────────

describe('S11d m7: an edit that keeps the external blocklist passes no typed blocklist', () => {
  it('keys[3] is the program id (None)', async () => {
    const commitment = poolGroupPdas.externalBlocklist(PROGRAM, key(40), key(41))
    const accounts = groupAccounts({
      inline: [['SECURITY_ROLE', [OWNER]]],
      patch: (g) => {
        const security = (g.defaultPolicy as { security: Record<string, unknown> }).security
        security.hook = { allowlist: key(43), blocklist: commitment, policyEngine: null }
        Object.assign(security, { hookFlags: 1 })
      },
    })
    accounts.set(commitment.toBase58(), {
      data: Buffer.alloc(8 + 32 + 32 + 1),
      owner: PROGRAM,
    })
    const result = await POOL_GROUP_HOOK_OPERATIONS.setPoolGroupHookConfig.generate(
      chainOf(accounts, '2i'),
      { ...base(OWNER), blocklist: commitment.toBase58(), allowlist: null },
    )
    const ix = result.transactions
      .flatMap((t) => t.instructions)
      .find((i) => i.programId.equals(PROGRAM))!
    assert.equal(ix.keys[3]!.pubkey.toBase58(), PROGRAM.toBase58())
  })
})
