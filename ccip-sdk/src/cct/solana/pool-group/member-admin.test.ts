/**
 * The 2g token-side ops (S7, fork B): `setPoolGroupMemberLaneInline` and
 * `withdrawPoolGroupMemberFeeTokens` pre-flight per role (the program's matrix,
 * chainlink-ccip-solana 61671e4 `tokenpool_roles_test.go`), the join fee rules, the token owner's
 * refusals on linked lanes and member mints, and the override remaining account.
 */

import assert from 'node:assert/strict'
import { type TestContext, describe, it } from 'node:test'

import { type VersionedTransaction, Keypair, PublicKey, SYSVAR_CLOCK_PUBKEY } from '@solana/web3.js'

import '../../../index.ts'
import {
  decodeTokenPoolChainConfig,
  deriveTokenPoolChainConfigOverridePda,
  deriveTokenPoolChainConfigV2Pda,
} from '../../../solana/token-pool.ts'
import { CCTParamsInvalidError } from '../../errors.ts'
import { deriveTokenPoolChainConfigPda, deriveTokenPoolConfigPda } from '../programs/token-pool.ts'
import { readTokenPoolChainConfigV2 } from '../token-pool/operations/chain-config-v2.ts'
import {
  LANE_DRIVEN_MARKER,
  LANE_LINKED_MARKER,
  poolGroupPdas,
  poolGroupsCoder,
} from './accounts.ts'
import {
  type Accounts,
  EVM_POOL,
  GCP,
  GROUP,
  MINT,
  POLICY,
  PROGRAM,
  RECORD,
  SEPOLIA,
  STATE,
  V2_ADDR,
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
  policyChainData,
  stateData,
} from './fixtures.test.helpers.ts'
import { POOL_GROUP_CHAIN_OPERATIONS } from './operations/chains.ts'
import { POOL_GROUP_LANE_OPERATIONS } from './operations/lanes.ts'
import {
  POOL_GROUP_MEMBER_ADMIN_OPERATIONS,
  groupMemberWithdrawAccounts,
  memberWithdrawAccounts,
} from './operations/member-admin.ts'
import { requireJoinFees, tokenAccountAmount } from './operations/members-common.ts'
import { POOL_GROUP_MEMBERSHIP_OPERATIONS } from './operations/membership.ts'
import { POOL_GROUP_POLICY_OPERATIONS } from './operations/policies.ts'
import { POOL_GROUP_TOKEN_PAUSE_OPERATIONS } from './operations/token-pause.ts'
import { type RoleHolders, roleTable } from './roles.test.helpers.ts'
import { type PoolGroupRole, POOL_GROUP_ROLES } from './types.ts'
import type { AssignPoolGroupLanePoliciesParams } from './write-types.ts'

const OWNER = Keypair.generate().publicKey
const STRANGER = Keypair.generate().publicKey
const KEYS = new Map(POOL_GROUP_ROLES.map((r) => [r, Keypair.generate().publicKey]))
const holder = (role: PoolGroupRole): PublicKey => KEYS.get(role)!
const holders: RoleHolders = Object.fromEntries(POOL_GROUP_ROLES.map((r) => [r, [holder(r)]]))
const NEW_TOKEN = '0x4444444444444444444444444444444444444444'
const NEW_POOL = '0x5555555555555555555555555555555555555555'
const FUJI = 14767482510784806043n
const SYSVAR_OWNER = new PublicKey('Sysvar1111111111111111111111111111111111111')

const groupAccount = (patch: (v: Record<string, unknown>) => void = () => {}) =>
  account(
    'Group',
    encodeType('Group', (v) => {
      Object.assign(v, {
        version: 2,
        owner: OWNER,
        maxBpsFee: 1000,
        chainSelectors: [bn(SEPOLIA)],
        roles: roleTable(holders),
      })
      patch(v)
    }),
  )

/** A linked lane of GROUP toward Sepolia (class sources as given), with the group and its record. */
function linkedChain(
  opts: {
    sources?: [number, number, number, number]
    driven?: boolean
    /** The lane's inline allowed-finality flags (`ChainConfigV2` byte 50). */
    finalityFlags?: number
    /** Extra holders of the group's roles. */
    extraHolders?: RoleHolders
    /** The lane's FTF override account data. */
    override?: Buffer
    /** The lane's ChainConfig data (default: linked or driven marker, disabled buckets). */
    cc?: Buffer
    /** The group chain record's data (default: `groupChainData()`). */
    gcp?: Buffer
    /** A revision-0 (2g) tail; default revision 1, RemotePool and DestOverhead as CONNECTION and FEE. */
    rev0?: boolean
    /** The revision-1 tail fields to set instead of the default ones. */
    rev1?: { remotePool: number; destOverhead: number; trust?: number; ownPoolLegacy?: number }
    /** The lane's named policy slots. */
    slots?: PublicKey[]
    /** Further accounts (named records). */
    extra?: [PublicKey, Buffer][]
    /** Patches the group account. */
    group?: (v: Record<string, unknown>) => void
  } = {},
) {
  const sources = opts.sources ?? [0, 0, 0, 0]
  const v2 = chainConfigV2Data({
    group: GROUP,
    sources,
    ...(opts.slots && { slots: opts.slots }),
    ...(opts.driven && { driven: true }),
    ...(!opts.rev0 && {
      rev1: opts.rev1 ?? { remotePool: sources[0], destOverhead: sources[1] },
    }),
  })
  if (opts.finalityFlags !== undefined) v2.writeUInt16LE(opts.finalityFlags, 50)
  const accounts: Accounts = lane({
    cc: opts.cc ?? chainConfigData(opts.driven ? LANE_DRIVEN_MARKER : LANE_LINKED_MARKER),
    v2,
    extra: [[GCP, opts.gcp ?? groupChainData()], ...(opts.extra ?? [])],
  })
  const roles = Object.fromEntries(
    POOL_GROUP_ROLES.map((r) => [r, [...(holders[r] ?? []), ...(opts.extraHolders?.[r] ?? [])]]),
  )
  accounts.set(GROUP.toBase58(), {
    data: groupAccount((v) => {
      Object.assign(v, { roles: roleTable(roles) })
      opts.group?.(v)
    }),
    owner: PROGRAM,
  })
  accounts.set(SYSVAR_CLOCK_PUBKEY.toBase58(), { data: clockData(), owner: SYSVAR_OWNER })
  if (opts.override)
    accounts.set(deriveTokenPoolChainConfigOverridePda(PROGRAM, SEPOLIA, MINT).toBase58(), {
      data: opts.override,
      owner: PROGRAM,
    })
  return chainWith(accounts, { getProgramAccounts: async () => [] })
}

/**
 * Freezes `Date` at the current whole second for the rest of test `t` (restored when it ends), and
 * returns that second. A bucket a fixture stamps with it is read at that same second however long
 * the build runs, so no refill creeps in when a run crosses a second boundary (audit F5).
 */
function freezeClock(t: TestContext): number {
  const now = Math.floor(Date.now() / 1000)
  t.mock.timers.enable({ apis: ['Date'], now: now * 1000 })
  return now
}

/** An FTF override (not group-governed) whose two buckets carry these configs. */
const overrideData = (cfgs: typeof limits, tokens?: bigint) => {
  const bucket = (c: (typeof limits)['inbound']) => ({
    tokens: bn(tokens ?? c.capacity),
    lastUpdated: bn(tokens === undefined ? 0n : BigInt(Math.floor(Date.now() / 1000))),
    cfg: { enabled: c.enabled, capacity: bn(c.capacity), rate: bn(c.rate) },
  })
  return poolGroupsCoder.accounts.encode('chainConfigOverride', {
    bump: 255,
    version: 1,
    base: {
      remoteChainSelector: bn(SEPOLIA),
      mint: MINT,
      inboundRateLimit: bucket(cfgs.inbound),
      outboundRateLimit: bucket(cfgs.outbound),
      overrideType: { ftf: {} },
    },
  })
}

const ref = { poolProgramAddress: PROGRAM.toBase58(), poolGroupAddress: GROUP.toBase58() }
const asAuthority = (key: PublicKey) => ({ ...ref, payer: key.toBase58() })

/** Who gets past the `authority` pre-flight (a later refusal, e.g. the simulation, still counts). */
async function preflight(run: (key: PublicKey) => Promise<unknown>): Promise<string[]> {
  const principals: [string, PublicKey][] = [
    ...POOL_GROUP_ROLES.map((r): [string, PublicKey] => [r, holder(r)]),
    ['OWNER', OWNER],
    ['STRANGER', STRANGER],
  ]
  const out: string[] = []
  for (const [name, key] of principals) {
    try {
      await run(key)
      out.push(name)
    } catch (e) {
      if (!(e instanceof CCTParamsInvalidError && e.context.param === 'authority')) out.push(name)
    }
  }
  return out
}

const isParam = (param: string, text?: RegExp) => (e: unknown) =>
  e instanceof CCTParamsInvalidError &&
  e.context.param === param &&
  (!text || text.test(String(e.message)))

const inline = POOL_GROUP_MEMBER_ADMIN_OPERATIONS.setPoolGroupMemberLaneInline
const lanePart = { tokenAddress: MINT.toBase58(), remoteChainSelector: SEPOLIA }
const limits = {
  inbound: { enabled: true, capacity: 100n, rate: 1n },
  outbound: { enabled: true, capacity: 100n, rate: 1n },
}

describe('setPoolGroupMemberLaneInline: token_gate of the fields changed', () => {
  it('remote token: CONFIG, CONNECTION or TOKEN_MANAGER (REMOTE_POOL, FEE, owner refused)', async () => {
    const chain = linkedChain()
    assert.deepEqual(
      await preflight((k) =>
        inline.generate(chain, {
          ...asAuthority(k),
          ...lanePart,
          update: { kind: 'remote', remoteTokenAddress: NEW_TOKEN },
        }),
      ),
      ['CONFIG_ROLE', 'CONNECTION_ROLE', 'TOKEN_MANAGER_ROLE'],
    )
  })

  it('remote pools: CONFIG, REMOTE_POOL or TOKEN_MANAGER (CONNECTION refused)', async () => {
    const chain = linkedChain()
    assert.deepEqual(
      await preflight((k) =>
        inline.generate(chain, {
          ...asAuthority(k),
          ...lanePart,
          update: { kind: 'remote', remotePoolAddresses: [NEW_POOL] },
        }),
      ),
      ['CONFIG_ROLE', 'REMOTE_POOL_ROLE', 'TOKEN_MANAGER_ROLE'],
    )
  })

  it('rate limits: CONFIG, RATE_LIMIT or TOKEN_MANAGER', async () => {
    const chain = linkedChain()
    assert.deepEqual(
      await preflight((k) =>
        inline.generate(chain, {
          ...asAuthority(k),
          ...lanePart,
          update: { kind: 'rateLimits', ...limits },
        }),
      ),
      ['CONFIG_ROLE', 'RATE_LIMIT_ROLE', 'TOKEN_MANAGER_ROLE'],
    )
  })

  it('ConfigV2: no change any type role; fee + overhead CONFIG/TOKEN_MANAGER; finality CONFIG/TOKEN_MANAGER; CCVs SECURITY', async () => {
    const chain = linkedChain()
    const fee = {
      destGasOverhead: 90_000,
      destBytesOverhead: 64,
      finalityFeeUSDCents: 5,
      fastFinalityFeeUSDCents: 0,
      finalityTransferFeeBps: 0,
      fastFinalityTransferFeeBps: 0,
      isEnabled: true,
    }
    assert.deepEqual(
      await preflight((k) =>
        inline.generate(chain, {
          ...asAuthority(k),
          ...lanePart,
          update: {
            kind: 'configV2',
            tokenTransferFeeConfig: {
              ...fee,
              destBytesOverhead: 0,
              destGasOverhead: 0,
              finalityFeeUSDCents: 0,
              isEnabled: false,
            },
          },
        }),
      ),
      // no change at all: any one type role
      [
        'CONFIG_ROLE',
        'POLICY_ROLE',
        'CONNECTION_ROLE',
        'REMOTE_POOL_ROLE',
        'RATE_LIMIT_ROLE',
        'FEE_ROLE',
        'DEST_OVERHEAD_ROLE',
        'SECURITY_ROLE',
        'TOKEN_MANAGER_ROLE',
      ].filter((r) => r !== 'POLICY_ROLE'),
    )
    // an enabled fee changes prices (FEE) and bytes overhead (DEST_OVERHEAD): both, or a broad role
    assert.deepEqual(
      await preflight((k) =>
        inline.generate(chain, {
          ...asAuthority(k),
          ...lanePart,
          update: { kind: 'configV2', tokenTransferFeeConfig: fee },
        }),
      ),
      ['CONFIG_ROLE', 'TOKEN_MANAGER_ROLE'],
    )
    assert.deepEqual(
      await preflight((k) =>
        inline.generate(chain, {
          ...asAuthority(k),
          ...lanePart,
          update: { kind: 'configV2', allowedFinality: { finalityDepth: 5 } },
        }),
      ),
      ['CONFIG_ROLE', 'TOKEN_MANAGER_ROLE'],
    )
    assert.deepEqual(
      await preflight((k) =>
        inline.generate(chain, {
          ...asAuthority(k),
          ...lanePart,
          update: {
            kind: 'configV2',
            tokenTransferFeeConfig: {
              ...fee,
              destGasOverhead: 0,
              finalityFeeUSDCents: 0,
              isEnabled: false,
              destBytesOverhead: 0,
            },
            ccvConfig: { outboundCCVs: [Keypair.generate().publicKey.toBase58()] },
          },
        }),
      ),
      ['CONFIG_ROLE', 'SECURITY_ROLE', 'TOKEN_MANAGER_ROLE'],
    )
  })

  it('review S7 O6: an assignment that changes the effective finality is CONFIG or TOKEN_MANAGER only', async () => {
    const COMBO = Keypair.generate().publicKey
    const extraHolders = { CONNECTION_ROLE: [COMBO], REMOTE_POOL_ROLE: [COMBO] }
    const assign = POOL_GROUP_POLICY_OPERATIONS.assignPoolGroupLanePolicies
    const typeSource = {
      connection: { kind: 'default' },
      remotePool: { kind: 'inline' },
      fee: { kind: 'inline' },
      destOverhead: { kind: 'inline' },
      rateLimit: { kind: 'inline' },
      security: { kind: 'inline' },
    } as const
    const run = (chain: ReturnType<typeof linkedChain>, k: PublicKey) =>
      assign.generate(chain, {
        ...asAuthority(k),
        remoteChainSelector: SEPOLIA,
        tokenAddresses: [MINT.toBase58()],
        typeSource,
      })
    // the lane's inline finality (flags 1) differs from the record's (0): a finality change
    const changes = linkedChain({ finalityFlags: 1, extraHolders })
    await assert.rejects(
      run(changes, COMBO),
      isParam('authority', /CONFIG_ROLE or TOKEN_MANAGER_ROLE/),
    )
    assert.deepEqual(await preflight((k) => run(changes, k)), ['CONFIG_ROLE', 'TOKEN_MANAGER_ROLE'])
    // the same finality: the CONNECTION class roles suffice
    const same = linkedChain({ finalityFlags: 0, extraHolders })
    assert.equal(await passes(() => run(same, COMBO)), true)
  })

  it('review S7 M5 (O3): CCVs of a lane with SECURITY from a policy are ignored, so need no SECURITY_ROLE', async () => {
    const chain = linkedChain({ sources: [0, 0, 0, 1] })
    assert.deepEqual(
      await preflight((k) =>
        inline.generate(chain, {
          ...asAuthority(k),
          ...lanePart,
          update: {
            kind: 'configV2',
            ccvConfig: { outboundCCVs: [Keypair.generate().publicKey.toBase58()] },
          },
        }),
      ),
      // nothing changes on chain: any one type role, or a broad token role
      [
        'CONFIG_ROLE',
        'CONNECTION_ROLE',
        'REMOTE_POOL_ROLE',
        'RATE_LIMIT_ROLE',
        'FEE_ROLE',
        'DEST_OVERHEAD_ROLE',
        'SECURITY_ROLE',
        'TOKEN_MANAGER_ROLE',
      ],
    )
  })

  it("live P5-S1: rate limits equal to the lane's are skipped (the program would refill the bucket)", async () => {
    const chain = linkedChain()
    const { inboundRateLimit, outboundRateLimit } = decodeTokenPoolChainConfig(
      chainConfigData(LANE_LINKED_MARKER),
    )
    const cfg = (b: typeof inboundRateLimit) => ({
      enabled: b.cfg.enabled,
      capacity: BigInt(b.cfg.capacity.toString()),
      rate: BigInt(b.cfg.rate.toString()),
    })
    const r = await inline.generate(chain, {
      ...asAuthority(holder('RATE_LIMIT_ROLE')),
      ...lanePart,
      update: {
        kind: 'rateLimits',
        inbound: cfg(inboundRateLimit),
        outbound: cfg(outboundRateLimit),
      },
    })
    assert.deepEqual(r.transactions, [])
  })

  it('review X3, X4: only a write equal in both directions is skipped, and it warns', async (t) => {
    // the low override bucket below is stamped now and must still read 5 when the build reads it
    freezeClock(t)
    const { inboundRateLimit, outboundRateLimit } = decodeTokenPoolChainConfig(
      chainConfigData(LANE_LINKED_MARKER),
    )
    const cfg = (b: typeof inboundRateLimit) => ({
      enabled: b.cfg.enabled,
      capacity: BigInt(b.cfg.capacity.toString()),
      rate: BigInt(b.cfg.rate.toString()),
    })
    const other = { enabled: true, capacity: 12_345n, rate: 7n }
    type Update = Parameters<typeof inline.generate>[1]['update']
    const run = async (chain: ReturnType<typeof linkedChain>, update: Update) => {
      const warnings: string[] = []
      const infos: string[] = []
      Object.assign(chain, {
        logger: {
          ...chain.logger,
          warn: (m: unknown) => void warnings.push(String(m)),
          info: (m: unknown) => void infos.push(String(m)),
        },
      })
      // a write goes on to the write guard's simulation, which this mock chain has none of
      const count = await inline
        .generate(chain, { ...asAuthority(holder('RATE_LIMIT_ROLE')), ...lanePart, update })
        .then(
          (r) => r.transactions.length,
          (e: unknown) => {
            if (e instanceof TypeError && /simulateTransaction/.test(e.message)) return 1
            throw e
          },
        )
      return { count, warnings, infos }
    }
    // default buckets: one direction differs (either one) -> written
    for (const update of [
      { kind: 'rateLimits', inbound: other, outbound: cfg(outboundRateLimit) },
      { kind: 'rateLimits', inbound: cfg(inboundRateLimit), outbound: other },
    ] satisfies Update[])
      assert.equal((await run(linkedChain(), update)).count, 1)
    const equal = await run(linkedChain(), {
      kind: 'rateLimits',
      inbound: cfg(inboundRateLimit),
      outbound: cfg(outboundRateLimit),
    })
    assert.equal(equal.count, 0)
    assert.match(equal.warnings.join('\n'), /no transaction built/)
    // the FTF pair: equal in both directions skipped; one direction differing (either) written
    const override = await overrideData(limits)
    const ftf = (inbound: (typeof limits)['inbound'], outbound: (typeof limits)['inbound']) =>
      run(linkedChain({ override }), { kind: 'fastFinalityRateLimits', inbound, outbound })
    assert.equal((await ftf(limits.inbound, limits.outbound)).count, 0)
    assert.equal((await ftf(other, limits.outbound)).count, 1)
    assert.equal((await ftf(limits.inbound, other)).count, 1)
    // 2h (G17): an unchanged config is never refilled, so equal FTF configs over a low override
    // bucket build nothing, and the warning says the buckets stay low
    const low = await run(linkedChain({ override: await overrideData(limits, 5n) }), {
      kind: 'fastFinalityRateLimits',
      inbound: limits.inbound,
      outbound: limits.outbound,
    })
    assert.equal(low.count, 0)
    assert.match(
      low.warnings.join('\n'),
      /not refilled \(program 2h\), so the buckets stay below capacity \(inbound 5 → 100, outbound 5 → 100\)/,
    )
  })

  it('live PX-S1 on 2h (G17): equal configs build nothing, over a low bucket or a full one', async (t) => {
    const outbound = { enabled: true, capacity: 1_000, rate: 1 }
    const now = freezeClock(t)
    const ccWith = (tokens: number) =>
      chainConfigData(
        LANE_LINKED_MARKER,
        undefined,
        undefined,
        { tokens, lastUpdated: now },
        outbound,
      )
    const { inboundRateLimit } = decodeTokenPoolChainConfig(chainConfigData(LANE_LINKED_MARKER))
    const update = {
      kind: 'rateLimits' as const,
      inbound: {
        enabled: inboundRateLimit.cfg.enabled,
        capacity: BigInt(inboundRateLimit.cfg.capacity.toString()),
        rate: BigInt(inboundRateLimit.cfg.rate.toString()),
      },
      outbound: { enabled: true, capacity: 1_000n, rate: 1n },
    }
    const built = (tokens: number) =>
      inline
        .generate(linkedChain({ cc: ccWith(tokens) }), {
          ...asAuthority(holder('RATE_LIMIT_ROLE')),
          ...lanePart,
          update,
        })
        .then(
          (r) => r.transactions.length,
          (e: unknown) => {
            // a write goes on to the write guard's simulation, which this mock chain lacks
            if (e instanceof TypeError && /simulateTransaction/.test(e.message)) return 1
            throw e
          },
        )
    // a source switch left the bucket at 10 of 1,000: 2h refills only a changed config, so the
    // equal write would do nothing and is not built
    assert.equal(await built(10), 0)
    // full: nothing to refill, nothing built
    assert.equal(await built(1_000), 0)
  })

  it('live PX-S1: moving RATE_LIMIT to inline warns when a bucket comes out below its capacity', async (t) => {
    const assign = POOL_GROUP_POLICY_OPERATIONS.assignPoolGroupLanePolicies
    const now = freezeClock(t)
    const warningsFor = async (
      tokens: number,
      rateLimit: 'inline' | 'default',
      from: 0 | 1 = 1,
    ) => {
      const chain = linkedChain({
        sources: [0, 0, from, 0],
        cc: chainConfigData(
          LANE_LINKED_MARKER,
          undefined,
          undefined,
          { tokens, lastUpdated: now },
          { enabled: true, capacity: 1_000, rate: 1 },
        ),
      })
      const warnings: string[] = []
      Object.assign(chain, {
        logger: { ...chain.logger, warn: (m: unknown) => void warnings.push(String(m)) },
      })
      await assign
        .generate(chain, {
          ...asAuthority(holder('CONFIG_ROLE')),
          remoteChainSelector: SEPOLIA,
          tokenAddresses: [MINT.toBase58()],
          typeSource: {
            connection: { kind: 'default' },
            remotePool: { kind: 'default' },
            fee: { kind: 'default' },
            destOverhead: { kind: 'default' },
            rateLimit: { kind: rateLimit },
            security: { kind: 'default' },
          },
        })
        .catch((e: unknown) => {
          // the build goes on to the write guard's simulation, which this mock chain lacks
          if (!(e instanceof TypeError && /simulateTransaction/.test(e.message))) throw e
        })
      return warnings.filter((w) => /never refills/.test(w))
    }
    const low = await warningsFor(10, 'inline')
    assert.equal(low.length, 1)
    // 10 held at `now`, read at that same second (the clock is frozen)
    assert.match(low[0]!, /outbound bucket holds 10 of 1000/)
    assert.match(low[0]!, /setPoolGroupMemberLaneInline, rateLimitBucket/)
    // the carried tokens are capped by the old (record) config too: 1,000 stored is 100 after
    assert.match((await warningsFor(1_000, 'inline'))[0]!, /holds 100 of 1000/)
    // inline onto the record (2h, Q4): the lane joins the group's limits with empty buckets,
    // whatever it held, so the warning says 0
    assert.match((await warningsFor(1_000, 'default', 0))[0]!, /holds 0 of 100\b/)
    // no switch: no warning
    assert.deepEqual(await warningsFor(10, 'default'), [])
  })

  it('review S2, S3, M6, M9: disabled old configs, the new capacity, inbound and the FTF override', async (t) => {
    const assign = POOL_GROUP_POLICY_OPERATIONS.assignPoolGroupLanePolicies
    const now = freezeClock(t)
    const run = async (opts: {
      from: 0 | 1
      to: 'inline' | 'default'
      tokens: number
      gcp?: Parameters<typeof groupChainData>[0]
      override?: Buffer
    }) => {
      const chain = linkedChain({
        sources: [0, 0, opts.from, 0],
        gcp: groupChainData(opts.gcp),
        ...(opts.override && { override: opts.override }),
        cc: chainConfigData(
          LANE_LINKED_MARKER,
          undefined,
          undefined,
          { tokens: opts.tokens, lastUpdated: now },
          { enabled: true, capacity: 1_000, rate: 1 },
        ),
      })
      const warnings: string[] = []
      Object.assign(chain, {
        logger: { ...chain.logger, warn: (m: unknown) => void warnings.push(String(m)) },
      })
      await assign
        .generate(chain, {
          ...asAuthority(holder('CONFIG_ROLE')),
          remoteChainSelector: SEPOLIA,
          tokenAddresses: [MINT.toBase58()],
          typeSource: {
            connection: { kind: 'default' },
            remotePool: { kind: 'default' },
            fee: { kind: 'default' },
            destOverhead: { kind: 'default' },
            rateLimit: { kind: opts.to },
            security: { kind: 'default' },
          },
        })
        .catch((e: unknown) => {
          if (!(e instanceof TypeError && /simulateTransaction/.test(e.message))) throw e
        })
      return warnings.filter((w) => /never refills/.test(w)).join('\n')
    }
    // S2: a disabled old (record) config settles the bucket at 0, whatever it stored
    assert.match(
      await run({ from: 1, to: 'inline', tokens: 1_000, gcp: { outboundDisabled: true } }),
      /outbound bucket holds 0 of 1000/,
    )
    // M6: to a record, the new capacity is the record's (100), not the lane's own (1,000); 2h
    // (Q4): a lane joining a record's limits starts empty
    assert.match(
      await run({ from: 0, to: 'default', tokens: 10 }),
      /outbound bucket holds 0 of 100\b/,
    )
    // M9: the inbound bucket too (its old, inline config disabled: 0 of the record's 50)
    assert.match(
      await run({
        from: 0,
        to: 'default',
        tokens: 1_000,
        gcp: { inbound: { capacity: 50, rate: 1 } },
      }),
      /inbound bucket holds 0 of 50/,
    )
    // S3: the fast-finality override's buckets, with the fast-finality refill hint
    const ftf = await run({
      from: 0,
      to: 'default',
      tokens: 1_000,
      gcp: { ftfOutbound: { capacity: 300, rate: 1 } },
      override: await overrideData(
        {
          inbound: { enabled: false, capacity: 0n, rate: 0n },
          outbound: { enabled: true, capacity: 500n, rate: 1n },
        },
        5n,
      ),
    })
    // 2h: the override's buckets join the group's limits empty too (the governed override, Q4)
    assert.match(ftf, /fast-finality outbound bucket holds 0 of 300/)
  })

  it('refuses rate limits from a policy, a remote write on a driven lane and an unlinked lane', async () => {
    const payer = holder('CONFIG_ROLE').toBase58()
    await assert.rejects(
      inline.generate(linkedChain({ sources: [0, 0, 1, 0] }), {
        ...ref,
        payer,
        ...lanePart,
        update: { kind: 'rateLimits', ...limits },
      }),
      isParam('update', /RateLimitFromGroup/),
    )
    await assert.rejects(
      inline.generate(linkedChain({ driven: true }), {
        ...ref,
        payer,
        ...lanePart,
        update: { kind: 'remote', remotePoolAddresses: [EVM_POOL] },
      }),
      isParam('update', /LaneGroupDriven/),
    )
    const unlinked = lane({ cc: chainConfigData(), v2: chainConfigV2Data() })
    unlinked.set(GROUP.toBase58(), { data: groupAccount(), owner: PROGRAM })
    unlinked.set(SYSVAR_CLOCK_PUBKEY.toBase58(), { data: clockData(), owner: SYSVAR_OWNER })
    await assert.rejects(
      inline.generate(chainWith(unlinked), {
        ...ref,
        payer,
        ...lanePart,
        update: { kind: 'rateLimits', ...limits },
      }),
      isParam('tokenAddress', /LaneNotLinkedToGroup/),
    )
  })

  it('2i-g RB-1: a changed fee, dest-overhead or finality write on a group-driven lane is refused (LaneGroupDriven), naming both routes', async () => {
    const payer = holder('CONFIG_ROLE').toBase58()
    for (const update of [
      {
        kind: 'configV2' as const,
        tokenTransferFeeConfig: {
          destGasOverhead: 90_000,
          destBytesOverhead: 64,
          finalityFeeUSDCents: 10,
          fastFinalityFeeUSDCents: 0,
          finalityTransferFeeBps: 10,
          fastFinalityTransferFeeBps: 0,
          isEnabled: true,
        },
      },
      { kind: 'configV2' as const, allowedFinality: { finalityDepth: 5 } },
    ])
      await assert.rejects(
        inline.generate(linkedChain({ driven: true }), { ...ref, payer, ...lanePart, update }),
        isParam(
          'update',
          /LaneGroupDriven[\s\S]*assignPoolGroupMemberPolicies[\s\S]*initPoolGroupLanes/,
        ),
      )
    // review 65 i3: an identical write on the driven lane (the lane's own fee and finality, sent
    // back) passes the pre-flight and reaches the guard's simulation
    const current = await readTokenPoolChainConfigV2(
      linkedChain({ driven: true }),
      PROGRAM,
      MINT,
      SEPOLIA,
    )
    assert.ok(current)
    const c = current.tokenTransferFeeConfig
    await assert.rejects(
      inline.generate(linkedChain({ driven: true }), {
        ...ref,
        payer,
        ...lanePart,
        update: {
          kind: 'configV2',
          // the param's own names, in another order than the decoded record's
          tokenTransferFeeConfig: {
            isEnabled: c.isEnabled,
            fastFinalityTransferFeeBps: c.fastFinalityBpsFee,
            finalityTransferFeeBps: c.finalityBpsFee,
            fastFinalityFeeUSDCents: c.fastFinalityFee,
            finalityFeeUSDCents: c.finalityFee,
            destBytesOverhead: c.destBytesOverhead,
            destGasOverhead: c.destGasOverhead,
          },
        },
      }),
      (e: unknown) => !/LaneGroupDriven/.test(String(e)) && /simulateTransaction/.test(String(e)),
    )
    // the same write on a hand-linked lane passes the pre-flight (it reaches the guard's
    // simulation, which this fixture does not serve)
    await assert.rejects(
      inline.generate(linkedChain(), {
        ...ref,
        payer,
        ...lanePart,
        update: { kind: 'configV2', allowedFinality: { finalityDepth: 5 } },
      }),
      (e: unknown) => !/LaneGroupDriven/.test(String(e)) && /simulateTransaction/.test(String(e)),
    )
  })

  it('a fast-finality write refuses a missing override while RATE_LIMIT is from a policy', async () => {
    await assert.rejects(
      inline.generate(linkedChain({ sources: [0, 0, 1, 0] }), {
        ...ref,
        payer: holder('RATE_LIMIT_ROLE').toBase58(),
        ...lanePart,
        update: { kind: 'fastFinalityRateLimits', ...limits },
      }),
      isParam('update', /no fast-finality override/),
    )
  })

  it('parses: an empty remote update and an unknown kind are refused before any RPC', async () => {
    const chain = linkedChain()
    await assert.rejects(
      inline.generate(chain, { ...asAuthority(OWNER), ...lanePart, update: { kind: 'remote' } }),
      isParam('update'),
    )
    await assert.rejects(
      inline.generate(chain, {
        ...asAuthority(OWNER),
        ...lanePart,
        update: JSON.parse('{"kind":"other"}'),
      }),
      isParam('update.kind'),
    )
  })
})

// ─── member fees ─────────────────────────────────────────────────────────────────────────────

const OTHER_GROUP = Keypair.generate().publicKey
const u32 = (n: number) => {
  const b = Buffer.alloc(4)
  b.writeUInt32LE(n)
  return b
}
const memberData = (group = GROUP) =>
  Buffer.concat([
    disc('GroupMember'),
    Buffer.from([1, 255]),
    group.toBuffer(),
    MINT.toBuffer(),
    u32(0),
    u32(0),
    PublicKey.default.toBuffer(),
    u32(0),
    u32(0),
  ])

describe('withdrawPoolGroupMemberFeeTokens: FEE_COLLECTOR only', () => {
  it('passes FEE_COLLECTOR alone; CONFIG, FEE and the owner are refused', async () => {
    const accounts: Accounts = new Map([
      [GROUP.toBase58(), { data: groupAccount(), owner: PROGRAM }],
      [SYSVAR_CLOCK_PUBKEY.toBase58(), { data: clockData(), owner: SYSVAR_OWNER }],
      [poolGroupPdas.groupMember(PROGRAM, MINT).toBase58(), { data: memberData(), owner: PROGRAM }],
    ])
    const chain = chainWith(accounts)
    assert.deepEqual(
      await preflight((k) =>
        POOL_GROUP_MEMBER_ADMIN_OPERATIONS.withdrawPoolGroupMemberFeeTokens.generate(chain, {
          ...asAuthority(k),
          tokenAddress: MINT.toBase58(),
          feeTokenAddress: MINT.toBase58(),
          recipient: OWNER.toBase58(),
        }),
      ),
      ['FEE_COLLECTOR_ROLE'],
    )
  })

  it('refuses a mint that is a member of another group', async () => {
    const accounts: Accounts = new Map([
      [GROUP.toBase58(), { data: groupAccount(), owner: PROGRAM }],
      [SYSVAR_CLOCK_PUBKEY.toBase58(), { data: clockData(), owner: SYSVAR_OWNER }],
      [
        poolGroupPdas.groupMember(PROGRAM, MINT).toBase58(),
        { data: memberData(OTHER_GROUP), owner: PROGRAM },
      ],
    ])
    await assert.rejects(
      POOL_GROUP_MEMBER_ADMIN_OPERATIONS.withdrawPoolGroupMemberFeeTokens.generate(
        chainWith(accounts),
        {
          ...asAuthority(holder('FEE_COLLECTOR_ROLE')),
          tokenAddress: MINT.toBase58(),
          feeTokenAddress: MINT.toBase58(),
          recipient: OWNER.toBase58(),
        },
      ),
      isParam('tokenAddress', /InvalidGroupMember/),
    )
  })
})

describe('the token owner on a member mint, and the join fee rules', () => {
  it("withdrawFeeTokens' member check: refused while a member (MintIsGroupMember), the PDA appended otherwise", () => {
    const member = poolGroupPdas.groupMember(PROGRAM, MINT)
    assert.throws(
      () =>
        memberWithdrawAccounts('withdrawFeeTokens', PROGRAM, MINT, {
          data: memberData(),
          owner: PROGRAM,
          lamports: 1,
          executable: false,
        }),
      isParam('tokenAddress', /MintIsGroupMember.*withdrawPoolGroupMemberFeeTokens/),
    )
    const [meta] = memberWithdrawAccounts('withdrawFeeTokens', PROGRAM, MINT, null)
    assert.ok(meta?.pubkey.equals(member))
    assert.equal(meta?.isWritable, false)
  })

  it('a mock without program data reads as no pool-groups program: nothing appended', async () => {
    assert.deepEqual(
      await groupMemberWithdrawAccounts(
        'withdrawFeeTokens',
        chainWith(new Map(), { features: 'none' }),
        PROGRAM,
        MINT,
      ),
      [],
    )
  })

  it('a join needs a fee recipient and an empty in-token vault', () => {
    assert.throws(
      () => requireJoinFees('joinPoolGroup', { admin: { feeRecipient: PublicKey.default } }, [0n]),
      isParam(
        'poolGroupAddress',
        /GroupFeeRecipientRequired.*FEE_COLLECTOR_ROLE.*setPoolGroupFeeRecipient/,
      ),
    )
    assert.throws(
      () => requireJoinFees('joinPoolGroup', { admin: { feeRecipient: OWNER } }, [0n, 11n]),
      isParam('poolGroupMembers[1].tokenAddress', /FeeVaultNotEmpty.*withdrawFeeTokens/),
    )
    requireJoinFees('joinPoolGroup', { admin: { feeRecipient: OWNER } }, [0n, 0n])
  })

  it('reads a token account amount at bytes 64..72', () => {
    const data = Buffer.alloc(165)
    data.writeBigUInt64LE(42n, 64)
    assert.equal(tokenAccountAmount({ data, owner: PROGRAM, lamports: 1, executable: false }), 42n)
    assert.equal(tokenAccountAmount(null), 0n)
  })
})

// ─── membership and pool-data gates ──────────────────────────────────────────────────────────

const POOL_OWNER = Keypair.generate().publicKey
/** The member's remote token as `set_member_remote_tokens` stores it (32-byte abi word). */
const REMOTE_TOKEN = Buffer.from(`${'00'.repeat(12)}${'66'.repeat(20)}`, 'hex')
const u64 = (n: bigint) => {
  const b = Buffer.alloc(8)
  b.writeBigUInt64LE(n)
  return b
}
/** A member of GROUP listing `REMOTE_TOKEN` (18 decimals) on Sepolia. */
const listingMember = () =>
  Buffer.concat([
    disc('GroupMember'),
    Buffer.from([1, 255]),
    GROUP.toBuffer(),
    MINT.toBuffer(),
    u32(0),
    u32(0),
    POOL_OWNER.toBuffer(),
    u32(1),
    u32(1),
    u64(SEPOLIA),
    u32(REMOTE_TOKEN.length),
    REMOTE_TOKEN,
    Buffer.from([18]),
    u32(0),
  ])
const ownedState = () =>
  account(
    'State',
    encodeType('State', (v) => {
      v.version = 1
      Object.assign(v.config as object, { mint: MINT, decimals: 9, owner: POOL_OWNER })
    }),
  )

function memberChain() {
  const memberAddress = poolGroupPdas.groupMember(PROGRAM, MINT)
  const accounts: Accounts = new Map([
    [GROUP.toBase58(), { data: groupAccount(), owner: PROGRAM }],
    [SYSVAR_CLOCK_PUBKEY.toBase58(), { data: clockData(), owner: SYSVAR_OWNER }],
    [memberAddress.toBase58(), { data: listingMember(), owner: PROGRAM }],
    [STATE.toBase58(), { data: ownedState(), owner: PROGRAM }],
  ])
  return chainWith(accounts, {
    getProgramAccounts: async () => [
      {
        pubkey: memberAddress,
        account: { data: listingMember(), owner: PROGRAM, lamports: 1, executable: false },
      },
    ],
  })
}

/** Whether `run` gets past the `authority` / `rentReceiver` pre-flight. */
async function passes(run: () => Promise<unknown>): Promise<boolean> {
  try {
    await run()
    return true
  } catch (e) {
    return !(
      e instanceof CCTParamsInvalidError &&
      (e.context.param === 'authority' || e.context.param === 'rentReceiver')
    )
  }
}

describe('2g membership gates', () => {
  const ops = POOL_GROUP_MEMBERSHIP_OPERATIONS

  it('setPoolGroupMemberRemoteTokens: a new chain is CONNECTION (token_gate); the pool owner is refused', async () => {
    const chain = memberChain()
    const upsert = (k: PublicKey) =>
      ops.setPoolGroupMemberRemoteTokens.generate(chain, {
        ...asAuthority(k),
        upsert: [
          {
            tokenAddress: MINT.toBase58(),
            remoteTokens: [{ remoteChainSelectors: [FUJI], token: NEW_TOKEN, decimals: 18 }],
          },
        ],
      })
    assert.deepEqual(await preflight(upsert), [
      'CONFIG_ROLE',
      'CONNECTION_ROLE',
      'TOKEN_MANAGER_ROLE',
    ])
    assert.equal(await passes(() => upsert(POOL_OWNER)), false)
  })

  it("setPoolGroupMemberRemoteTokens: the pool owner drops a chain; a stranger cannot; the rent receiver is the pool owner's", async () => {
    const chain = memberChain()
    const drop = (k: PublicKey) =>
      ops.setPoolGroupMemberRemoteTokens.generate(chain, {
        ...asAuthority(k),
        removeChains: [{ tokenAddress: MINT.toBase58(), remoteChainSelector: SEPOLIA }],
      })
    assert.equal(await passes(() => drop(POOL_OWNER)), true)
    assert.equal(await passes(() => drop(STRANGER)), false)
    await assert.rejects(
      ops.setPoolGroupMemberRemoteTokens.generate(chain, {
        ...asAuthority(holder('CONFIG_ROLE')),
        rentReceiver: STRANGER.toBase58(),
        removeChains: [{ tokenAddress: MINT.toBase58(), remoteChainSelector: SEPOLIA }],
      }),
      isParam('rentReceiver', /pool owner/),
    )
  })

  it('review S7 M5 (O4): a decimals change on a listed chain is no drop: the pool owner is refused', async () => {
    const chain = memberChain()
    const redecimal = (k: PublicKey) =>
      ops.setPoolGroupMemberRemoteTokens.generate(chain, {
        ...asAuthority(k),
        upsert: [
          {
            tokenAddress: MINT.toBase58(),
            remoteTokens: [
              {
                remoteChainSelectors: [SEPOLIA],
                token: `0x${'66'.repeat(20)}`,
                decimals: 6,
              },
            ],
          },
        ],
      })
    // refused as more than a drop (the decimals differ), not for any other reason
    await assert.rejects(
      redecimal(POOL_OWNER),
      isParam('authority', /set_member_remote_tokens beyond dropping chains/),
    )
    assert.equal(await passes(() => redecimal(holder('CONNECTION_ROLE'))), true)
  })

  it('closePoolGroupMembers: CONFIG or TOKEN_MANAGER (removing), or the pool owner (leaving)', async () => {
    const chain = memberChain()
    const close = (k: PublicKey) =>
      ops.closePoolGroupMembers.generate(chain, {
        ...asAuthority(k),
        tokenAddresses: [MINT.toBase58()],
      })
    assert.deepEqual(await preflight(close), ['CONFIG_ROLE', 'TOKEN_MANAGER_ROLE'])
    assert.equal(await passes(() => close(POOL_OWNER)), true)
  })
})

describe('2g setPoolGroupLanePoolData on a linked lane: the token roles', () => {
  const poolData = POOL_GROUP_LANE_OPERATIONS.setPoolGroupLanePoolData
  const base = { poolProgramAddress: PROGRAM.toBase58(), ...lanePart }

  it('a UID change is CONFIG or TOKEN_MANAGER; a format change adds REMOTE_POOL; the pool owner is refused', async () => {
    const chain = linkedChain()
    assert.deepEqual(
      await preflight((k) =>
        poolData.generate(chain, {
          ...base,
          payer: k.toBase58(),
          poolDataFormat: 'long',
          uid: `0x${'ab'.repeat(32)}`,
        }),
      ),
      ['CONFIG_ROLE', 'TOKEN_MANAGER_ROLE'],
    )
    assert.deepEqual(
      await preflight((k) =>
        poolData.generate(chain, {
          ...base,
          payer: k.toBase58(),
          poolDataFormat: 'long',
          uid: null,
        }),
      ),
      ['CONFIG_ROLE', 'REMOTE_POOL_ROLE', 'TOKEN_MANAGER_ROLE'],
    )
  })

  it('live P5-S3: a format the CONNECTION record overrides is refused with where it lives', async () => {
    // CONNECTION from the group chain record, which sends legacy
    const chain = linkedChain({ sources: [1, 0, 0, 0] })
    const payer = holder('CONFIG_ROLE').toBase58()
    await assert.rejects(
      poolData.generate(chain, { ...base, payer, poolDataFormat: 'long', uid: null }),
      isParam(
        'poolDataFormat',
        /takes RemotePool from its group chain record, which sends 'legacy'/,
      ),
    )
    // the record's own format: no refusal for this reason
    assert.equal(
      await passes(() =>
        poolData.generate(chain, { ...base, payer, poolDataFormat: 'legacy', uid: null }),
      ),
      true,
    )
  })

  it("an unlinked lane is the pool owner's alone", async () => {
    const accounts = lane({ cc: chainConfigData(), v2: chainConfigV2Data() })
    accounts.set(STATE.toBase58(), { data: ownedState(), owner: PROGRAM })
    const chain = chainWith(accounts)
    const set = (k: PublicKey) =>
      poolData.generate(chain, { ...base, payer: k.toBase58(), poolDataFormat: 'long', uid: null })
    assert.equal(await passes(() => set(POOL_OWNER)), true)
    assert.equal(await passes(() => set(holder('CONFIG_ROLE'))), false)
  })
})

// ─── S8b: the 2h inline variants, the record bucket and the per-type inherit ──────────────────

/**
 * Captures the transactions an op simulates (the write guard's simulation, which the mock chain
 * lacks) and returns their pool-program instructions, decoded, with their account keys.
 */
function captured(chain: ReturnType<typeof linkedChain>) {
  const txs: VersionedTransaction[] = []
  const conn = chain.connection as unknown as {
    simulateTransaction: (tx: VersionedTransaction, c?: unknown) => Promise<unknown>
  }
  const original = conn.simulateTransaction.bind(conn)
  conn.simulateTransaction = async (tx, c) => {
    try {
      return await original(tx, c)
    } catch (e) {
      if (e instanceof TypeError) txs.push(tx)
      throw e
    }
  }
  return () =>
    txs.flatMap((tx) =>
      tx.message.compiledInstructions.flatMap((ix) => {
        const keys = tx.message.staticAccountKeys
        if (!keys[ix.programIdIndex]!.equals(PROGRAM)) return []
        const decoded = poolGroupsCoder.instruction.decode(Buffer.from(ix.data))
        return decoded
          ? [
              {
                name: decoded.name,
                args: decoded.data,
                data: Buffer.from(ix.data),
                keys: ix.accountKeyIndexes.map((i) => keys[i]!),
              },
            ]
          : []
      }),
    )
}
/** Runs an op to its simulation (where the mock chain stops it). */
const build = (p: Promise<unknown>) =>
  p.catch((e: unknown) => {
    if (!(e instanceof TypeError && /simulateTransaction/.test(e.message))) throw e
  })
const field = (v: unknown, ...path: string[]): unknown =>
  path.reduce<unknown>((o, k) => (o && typeof o === 'object' ? Reflect.get(o, k) : undefined), v)
/** The `MemberLaneInlineUpdate` Borsh variant index (after the 8-byte discriminator, mint, selector). */
const variantOf = (data: Buffer) => data[8 + 32 + 8]

describe('S8b: set_member_lane_inline 2h variants (4-7)', () => {
  it("remotePools (4): legacy bits per pool; an omitted trust re-encodes the lane's byte, never 0 (m14)", async () => {
    const chain = linkedChain({ rev1: { remotePool: 0, destOverhead: 0, trust: 1 } })
    const ixs = captured(chain)
    await build(
      inline.generate(chain, {
        ...asAuthority(holder('REMOTE_POOL_ROLE')),
        ...lanePart,
        update: {
          kind: 'remotePools',
          pools: [{ address: EVM_POOL, allowLegacyPoolDataOnReceive: true }],
        },
        // the pool newly sends legacy data: the lane is confirmed (S8 §3.3)
        confirmLegacyPoolData: [{ tokenAddress: MINT.toBase58(), remoteChainSelector: SEPOLIA }],
      }),
    )
    const [ix] = ixs()
    assert.equal(variantOf(ix!.data), 4)
    const update = field(
      poolGroupsCoder.instruction.decode(ix!.data),
      'data',
      'params',
      'update',
      'remotePools',
    )
    assert.equal(field(update, 'trustedPoolsSource'), 1)
    assert.equal(field(update, 'pools', '0', 'allowLegacyPoolDataOnReceive'), true)
    // the trust stays: no record account is passed
    assert.equal(ix!.keys.length, 7)
  })

  it('remotePools: the gate is REMOTE_POOL (token gate); a trust record needs RemotePool inline and a slot', async () => {
    const update = {
      kind: 'remotePools' as const,
      pools: [{ address: EVM_POOL, allowLegacyPoolDataOnReceive: false }],
    }
    assert.deepEqual(
      await preflight((k) =>
        inline.generate(linkedChain(), { ...asAuthority(k), ...lanePart, update }),
      ),
      ['CONFIG_ROLE', 'REMOTE_POOL_ROLE', 'TOKEN_MANAGER_ROLE'],
    )
    // RemotePool from the group record: no trust record (InvalidClassSource)
    await assert.rejects(
      inline.generate(linkedChain({ sources: [1, 0, 0, 0] }), {
        ...asAuthority(holder('CONFIG_ROLE')),
        ...lanePart,
        update: { ...update, trustedPoolsSource: { kind: 'default' } },
      }),
      isParam('update.trustedPoolsSource', /RemotePool is inline/),
    )
    // a named policy no slot holds: assign it instead
    await assert.rejects(
      inline.generate(linkedChain(), {
        ...asAuthority(holder('CONFIG_ROLE')),
        ...lanePart,
        update: { ...update, trustedPoolsSource: { kind: 'policy', policyId: 0 } },
      }),
      isParam('update.trustedPoolsSource', /assignPoolGroupLanePolicies/),
    )
    // revision 0: LaneNotMigrated before any gate
    await assert.rejects(
      inline.generate(linkedChain({ rev0: true }), {
        ...asAuthority(holder('CONFIG_ROLE')),
        ...lanePart,
        update,
      }),
      isParam('tokenAddress', /LaneNotMigrated/),
    )
  })

  it('remotePools on a group-driven lane: removals and flag clears only', async () => {
    await assert.rejects(
      inline.generate(linkedChain({ driven: true }), {
        ...asAuthority(holder('CONFIG_ROLE')),
        ...lanePart,
        update: {
          kind: 'remotePools',
          pools: [
            {
              address: '0x4444444444444444444444444444444444444444',
              allowLegacyPoolDataOnReceive: false,
            },
          ],
        },
      }),
      isParam('update', /LaneGroupDriven/),
    )
  })

  it('rateLimitBucket (5): one bucket, RATE_LIMIT; the FTF bucket passes the override', async () => {
    const chain = linkedChain()
    const ixs = captured(chain)
    await build(
      inline.generate(chain, {
        ...asAuthority(holder('RATE_LIMIT_ROLE')),
        ...lanePart,
        update: {
          kind: 'rateLimitBucket',
          direction: 'inbound',
          fastFinality: true,
          config: { enabled: true, capacity: 77n, rate: 1n },
        },
      }),
    )
    const [ix] = ixs()
    assert.equal(variantOf(ix!.data), 5)
    assert.ok(
      ix!.keys.some((k) => k.equals(deriveTokenPoolChainConfigOverridePda(PROGRAM, SEPOLIA, MINT))),
    )
    assert.deepEqual(
      await preflight((k) =>
        inline.generate(linkedChain(), {
          ...asAuthority(k),
          ...lanePart,
          update: {
            kind: 'rateLimitBucket',
            direction: 'outbound',
            fastFinality: false,
            config: { enabled: true, capacity: 77n, rate: 1n },
          },
        }),
      ),
      ['CONFIG_ROLE', 'RATE_LIMIT_ROLE', 'TOKEN_MANAGER_ROLE'],
    )
  })

  it('securityHooks (6): SECURITY; the owner alone for a blocklist-only change; the new list is passed', async () => {
    const list = Keypair.generate().publicKey
    const chain = linkedChain()
    const ixs = captured(chain)
    await build(
      inline.generate(chain, {
        ...asAuthority(holder('SECURITY_ROLE')),
        ...lanePart,
        update: { kind: 'securityHooks', blocklist: list.toBase58() },
      }),
    )
    const [ix] = ixs()
    assert.equal(variantOf(ix!.data), 6)
    assert.ok(ix!.keys.some((k) => k.equals(list)))
    const run = (k: PublicKey, update: Parameters<typeof inline.generate>[1]['update']) =>
      inline.generate(linkedChain(), { ...asAuthority(k), ...lanePart, update })
    assert.deepEqual(
      await preflight((k) => run(k, { kind: 'securityHooks', blocklist: list.toBase58() })),
      ['CONFIG_ROLE', 'SECURITY_ROLE', 'TOKEN_MANAGER_ROLE', 'OWNER'],
    )
    assert.deepEqual(
      await preflight((k) => run(k, { kind: 'securityHooks', allowlist: list.toBase58() })),
      ['CONFIG_ROLE', 'SECURITY_ROLE', 'TOKEN_MANAGER_ROLE'],
    )
  })

  it('securityPolicyEngine (7): the engine program and the hook authority are passed', async () => {
    const engine = Keypair.generate().publicKey
    const chain = linkedChain()
    const ixs = captured(chain)
    await build(
      inline.generate(chain, {
        ...asAuthority(holder('SECURITY_ROLE')),
        ...lanePart,
        update: {
          kind: 'securityPolicyEngine',
          engine: {
            program: engine.toBase58(),
            staticAccounts: [],
            writableStatics: [],
            onSend: true,
            onReceive: false,
          },
        },
      }),
    )
    const [ix] = ixs()
    assert.equal(variantOf(ix!.data), 7)
    assert.ok(ix!.keys.some((k) => k.equals(engine)))
    assert.ok(ix!.keys.some((k) => k.equals(poolGroupPdas.hookAuthority(PROGRAM, GROUP))))
  })
})

describe('S8b: setPoolGroupPolicyRateLimitBucket and the per-type inherit', () => {
  const bucket = POOL_GROUP_POLICY_OPERATIONS.setPoolGroupPolicyRateLimitBucket
  const config = { enabled: true, capacity: 500n, rate: 5n }
  /** A 2h chain record following the default for the types of `bits` (`inherits_default`). */
  const following = (bits: number) => groupChainData({ inherits: bits })

  it('a record write on a record following its default needs detachFromDefault; the gate is RATE_LIMIT', async () => {
    const chain = linkedChain({ gcp: following(0b100) })
    await assert.rejects(
      bucket.generate(chain, {
        ...asAuthority(holder('RATE_LIMIT_ROLE')),
        remoteChainSelector: SEPOLIA,
        direction: 'outbound',
        fastFinality: false,
        config,
      }),
      isParam('detachFromDefault'),
    )
    const ixs = captured(chain)
    await build(
      bucket.generate(chain, {
        ...asAuthority(holder('RATE_LIMIT_ROLE')),
        remoteChainSelector: SEPOLIA,
        direction: 'outbound',
        fastFinality: true,
        config,
        detachFromDefault: true,
      }),
    )
    const [ix] = ixs()
    assert.equal(ix!.name, 'setPolicyRateLimitBucket')
    assert.equal(field(ix, 'args', 'params', 'fastFinality'), true)
    assert.ok(ix!.keys.some((k) => k.equals(GCP)))
    assert.deepEqual(
      await preflight((k) =>
        bucket.generate(linkedChain(), {
          ...asAuthority(k),
          remoteChainSelector: SEPOLIA,
          direction: 'inbound',
          fastFinality: false,
          config,
        }),
      ),
      ['CONFIG_ROLE', 'POLICY_ROLE', 'RATE_LIMIT_ROLE'],
    )
  })

  it("inherit 'fee' re-follows Fee and DestOverhead in one transaction, skipping one that follows", async () => {
    const inherit = POOL_GROUP_CHAIN_OPERATIONS.inheritPoolGroupDefault
    const run = async (bits: number) => {
      const chain = linkedChain({ gcp: following(bits) })
      const ixs = captured(chain)
      await build(
        inherit.generate(chain, {
          ...asAuthority(holder('CONFIG_ROLE')),
          remoteChainSelector: SEPOLIA,
          recordType: 'fee',
        }),
      )
      return ixs().map((ix) => Object.keys(field(ix, 'args', 'params', 'policyType') as object)[0])
    }
    assert.deepEqual(await run(0), ['fee', 'destOverhead'])
    // DestOverhead (bit 5) follows already: only Fee
    assert.deepEqual(await run(0b10_0000), ['fee'])
    await assert.rejects(
      inherit.generate(linkedChain({ gcp: following(0b10_0010) }), {
        ...asAuthority(holder('CONFIG_ROLE')),
        remoteChainSelector: SEPOLIA,
        recordType: 'fee',
      }),
      isParam('recordType', /already follows/),
    )
    for (const recordType of ['connection', 'remotePool', 'security'] as const)
      await assert.rejects(
        inherit.generate(linkedChain(), {
          ...asAuthority(holder('CONFIG_ROLE')),
          remoteChainSelector: SEPOLIA,
          recordType,
        }),
        isParam('recordType'),
      )
  })
})

describe('S8b: assignPoolGroupLanePolicies with six types and a trust record', () => {
  const assign = POOL_GROUP_POLICY_OPERATIONS.assignPoolGroupLanePolicies
  const inlineAll = {
    connection: { kind: 'inline' },
    remotePool: { kind: 'inline' },
    fee: { kind: 'inline' },
    destOverhead: { kind: 'inline' },
    rateLimit: { kind: 'inline' },
    security: { kind: 'inline' },
  } as const
  const run = async (
    chain: ReturnType<typeof linkedChain>,
    extra: {
      typeSource?: AssignPoolGroupLanePoliciesParams['typeSource']
      trustedPoolsSource?: AssignPoolGroupLanePoliciesParams['trustedPoolsSource']
    },
  ) => {
    const ixs = captured(chain)
    await build(
      assign.generate(chain, {
        ...asAuthority(holder('CONFIG_ROLE')),
        remoteChainSelector: SEPOLIA,
        tokenAddresses: [MINT.toBase58()],
        typeSource: inlineAll,
        ...extra,
      }),
    )
    return field(ixs()[0], 'args', 'params')
  }

  it('encodes type_source[6] by PolicyType index, and the trust byte (group record: 1)', async () => {
    const params = await run(linkedChain(), {
      typeSource: { ...inlineAll, fee: { kind: 'default' }, destOverhead: { kind: 'default' } },
      trustedPoolsSource: { kind: 'default' },
    })
    // Connection 0, Fee 1, RateLimit 2, Security 3, RemotePool 4, DestOverhead 5
    assert.deepEqual(field(params, 'typeSource'), [0, 1, 0, 0, 0, 1])
    assert.equal(field(params, 'trustedPoolsSource'), 1)
  })

  it("an omitted trust keeps each lane's (None); a trust record needs RemotePool inline", async () => {
    const params = await run(
      linkedChain({ rev1: { remotePool: 0, destOverhead: 0, trust: 1 } }),
      {},
    )
    assert.equal(field(params, 'trustedPoolsSource'), null)
    await assert.rejects(
      assign.generate(linkedChain(), {
        ...asAuthority(holder('CONFIG_ROLE')),
        remoteChainSelector: SEPOLIA,
        tokenAddresses: [MINT.toBase58()],
        typeSource: { ...inlineAll, remotePool: { kind: 'default' } },
        trustedPoolsSource: { kind: 'default' },
      }),
      isParam('trustedPoolsSource', /RemotePool is inline/),
    )
  })

  it('a trust change needs REMOTE_POOL_ROLE (M4)', async () => {
    assert.deepEqual(
      await preflight((k) =>
        assign.generate(linkedChain({ finalityFlags: 0 }), {
          ...asAuthority(k),
          remoteChainSelector: SEPOLIA,
          tokenAddresses: [MINT.toBase58()],
          typeSource: inlineAll,
          trustedPoolsSource: { kind: 'default' },
        }),
      ),
      ['CONFIG_ROLE', 'REMOTE_POOL_ROLE', 'TOKEN_MANAGER_ROLE'],
    )
  })
})

describe('S8c: pre-flights and review S8b fixes on the ops', () => {
  const assign = POOL_GROUP_POLICY_OPERATIONS.assignPoolGroupLanePolicies
  const inlineAll = {
    connection: { kind: 'inline' },
    remotePool: { kind: 'inline' },
    fee: { kind: 'inline' },
    destOverhead: { kind: 'inline' },
    rateLimit: { kind: 'inline' },
    security: { kind: 'inline' },
  } as const
  const config = asAuthority(holder('CONFIG_ROLE'))

  it('review M2: a kept named trust no type source names refuses a batch with a lane without it', async () => {
    const MINT2 = Keypair.generate().publicKey
    const chain = linkedChain({
      rev1: { remotePool: 0, destOverhead: 0, trust: 2 },
      slots: [POLICY],
      extra: [
        [RECORD, policyChainData(0b1, 1)],
        [deriveTokenPoolConfigPda(PROGRAM, MINT2), stateData(MINT2)],
        [
          deriveTokenPoolChainConfigPda(PROGRAM, SEPOLIA, MINT2),
          chainConfigData(LANE_LINKED_MARKER),
        ],
        [
          deriveTokenPoolChainConfigV2Pda(PROGRAM, SEPOLIA, MINT2),
          chainConfigV2Data(
            { group: GROUP, sources: [0, 0, 0, 0], rev1: { remotePool: 0, destOverhead: 0 } },
            MINT2,
          ),
        ],
      ],
    })
    await assert.rejects(
      assign.generate(chain, {
        ...config,
        remoteChainSelector: SEPOLIA,
        tokenAddresses: [MINT.toBase58(), MINT2.toBase58()],
        typeSource: inlineAll,
      }),
      isParam('trustedPoolsSource', /InvalidClassSource/),
    )
  })

  it('G2: RATE_LIMIT moving to an unbound record is refused; a binding session freezes the refs', async () => {
    await assert.rejects(
      assign.generate(linkedChain({ gcp: groupChainData({ rateLimitDecimals: null }) }), {
        ...config,
        remoteChainSelector: SEPOLIA,
        tokenAddresses: [MINT.toBase58()],
        typeSource: { ...inlineAll, rateLimit: { kind: 'default' } },
      }),
      isParam('typeSource.rateLimit', /RateLimitDecimalsUnbound/),
    )
    await assert.rejects(
      assign.generate(linkedChain({ gcp: groupChainData({ rateLimitDecimals: 6 }) }), {
        ...config,
        remoteChainSelector: SEPOLIA,
        tokenAddresses: [MINT.toBase58()],
        typeSource: { ...inlineAll, rateLimit: { kind: 'default' } },
      }),
      isParam('typeSource.rateLimit', /InvalidRateLimitPolicyDecimals/),
    )
    const session = (v: Record<string, unknown>) =>
      Object.assign(v, {
        version: 3,
        parity: { ...(v.parity as object), bindingActive: true, bindingDecimals: 9 },
      })
    await assert.rejects(
      assign.generate(linkedChain({ group: session }), {
        ...config,
        remoteChainSelector: SEPOLIA,
        tokenAddresses: [MINT.toBase58()],
        typeSource: { ...inlineAll, rateLimit: { kind: 'default' } },
      }),
      isParam('typeSource', /RateLimitBindingInProgress/),
    )
  })

  it('review m2: a trust record that does not carry RemotePool is refused (PolicyClassNotCarried)', async () => {
    const chain = linkedChain({
      rev1: { remotePool: 0, destOverhead: 0, trust: 2 },
      slots: [POLICY],
      extra: [[RECORD, policyChainData(0b100, 1)]],
    })
    await assert.rejects(
      inline.generate(chain, {
        ...asAuthority(holder('REMOTE_POOL_ROLE')),
        ...lanePart,
        update: { kind: 'remotePools', pools: [] },
      }),
      isParam('update.trustedPoolsSource', /PolicyClassNotCarried/),
    )
  })

  it('review m3: a trust-only slot cannot be emptied inline; a changed trust passes the slot records', async () => {
    const only = linkedChain({
      rev1: { remotePool: 0, destOverhead: 0, trust: 2 },
      slots: [POLICY],
      extra: [[RECORD, policyChainData(0b1, 1)]],
    })
    await assert.rejects(
      inline.generate(only, {
        ...asAuthority(holder('REMOTE_POOL_ROLE')),
        ...lanePart,
        update: { kind: 'remotePools', pools: [], trustedPoolsSource: { kind: 'default' } },
      }),
      isParam('update.trustedPoolsSource', /only use of its policy slot/),
    )
    // RATE_LIMIT from slot 0 keeps the slot used; the trust moves from the group record to none
    const shared = linkedChain({
      sources: [0, 0, 2, 0],
      rev1: { remotePool: 0, destOverhead: 0, trust: 1 },
      slots: [POLICY],
      extra: [[RECORD, policyChainData(0b100, 1)]],
    })
    const ixs = captured(shared)
    await build(
      inline.generate(shared, {
        ...asAuthority(holder('REMOTE_POOL_ROLE')),
        ...lanePart,
        update: { kind: 'remotePools', pools: [], trustedPoolsSource: { kind: 'none' } },
      }),
    )
    const [ix] = ixs()
    assert.ok(
      ix!.keys.some((k) => k.equals(RECORD)),
      'the slot record is passed',
    )
  })

  it('a pool newly sending legacy data needs confirmLegacyPoolData', async () => {
    await assert.rejects(
      inline.generate(linkedChain({ rev1: { remotePool: 0, destOverhead: 0 } }), {
        ...asAuthority(holder('REMOTE_POOL_ROLE')),
        ...lanePart,
        update: {
          kind: 'remotePools',
          pools: [{ address: EVM_POOL, allowLegacyPoolDataOnReceive: true }],
        },
      }),
      isParam('confirmLegacyPoolData'),
    )
  })

  it('setPoolGroupTokenPause: State then the lane as proof; no token owner (program id)', async () => {
    const chain = linkedChain()
    const ixs = captured(chain)
    await build(
      POOL_GROUP_TOKEN_PAUSE_OPERATIONS.setPoolGroupTokenPause.generate(chain, {
        ...asAuthority(holder('PAUSER_ROLE')),
        tokenAddresses: [MINT.toBase58()],
        pausedOutbound: true,
      }),
    )
    const [ix] = ixs()
    assert.equal(ix!.name, 'setTokenPause')
    assert.deepEqual(field(ix!.args, 'params', 'paused'), true)
    assert.ok(field(ix!.args, 'params', 'direction', 'outbound'))
    assert.ok(ix!.keys[2]!.equals(PROGRAM))
    assert.ok(ix!.keys[6]!.equals(STATE))
    assert.ok(ix!.keys[7]!.equals(V2_ADDR))
    // a stranger holds no pause role
    await assert.rejects(
      POOL_GROUP_TOKEN_PAUSE_OPERATIONS.setPoolGroupTokenPause.generate(chain, {
        ...asAuthority(STRANGER),
        tokenAddresses: [MINT.toBase58()],
        pausedOutbound: true,
      }),
      isParam('authority'),
    )
  })
})
