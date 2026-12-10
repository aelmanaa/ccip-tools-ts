/**
 * S11 2i-d, SDK round 5: fixes for the round-4 review (`43-review-sdk-r4-2id.md`). Expected values
 * come from the program at `chainlink-ccip-solana-2h@f00a2e9` (`base-token-pool/src/providers.rs`,
 * `member_section.rs`; `burnmint-token-pool/src/instructions/groups/members.rs`).
 */

import { Buffer } from 'buffer'
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { type VersionedTransaction, Keypair, PublicKey } from '@solana/web3.js'

import '../../../index.ts'
import { encodeAddressToAny } from '../../../shared/codec.ts'
import { deriveTokenPoolChainConfigV2Pda } from '../../../solana/token-pool.ts'
import { deriveTokenPoolChainConfigPda } from '../programs/token-pool.ts'
import { HOLDER, OWNER, POOL_OWNER, base, groupAccounts, put } from './__tests__/b1-fixtures.ts'
import {
  type Ix,
  EVM,
  MEMBER,
  accountsWith,
  chainFrom,
  distinct,
  evmToken,
  isParam,
  memberData,
  nameOf,
  ownedState,
  programIxs,
  upsertOf,
} from './__tests__/member-list-fixtures.ts'
import { modelUpdateCost, modelUpdateWork } from './__tests__/update-cost.ts'
import { LANE_DRIVEN_MARKER, poolGroupPdas, poolGroupsCoder } from './accounts.ts'
import {
  GROUP,
  MINT,
  PROGRAM,
  SEPOLIA,
  STATE,
  account,
  chainConfigData,
  chainConfigV2Data,
  encodeType,
  groupChainData,
} from './fixtures.test.helpers.ts'
import {
  type MemberRemoteTokensMeaning,
  type MemberSectionEntry,
  invalidMemberSection,
  planMemberRemoteTokensUpdates,
  simulateMemberRemoteTokensUpdate,
} from './member-remote-tokens.ts'
import { decodedMemberUpdate, updateComputeExtra } from './operations/member-updates.ts'
import { requireOwnRemoteTokens } from './operations/members-common.ts'
import { POOL_GROUP_MEMBERSHIP_OPERATIONS } from './operations/membership.ts'
import { field } from './operations/write-common.ts'

const op = POOL_GROUP_MEMBERSHIP_OPERATIONS.setPoolGroupMemberRemoteTokens
const UNIFORM: MemberSectionEntry = { chains: [], token: Buffer.alloc(32, 0x5a), decimals: 9 }
/** A chain no request below lists: the member's lane there is served by its source only. */
const SERVED = EVM[200]!
const servedLane = { tokenAddress: MINT.toBase58(), remoteChainSelector: SERVED }

type Source = { memberUniform: object } | { memberList: object } | { provider: unknown[] }
/** The group with a remote-token source (`provider_flags` bit 0 and its group-scope config). */
function withSource(section: MemberSectionEntry[], source: Source) {
  const a = accountsWith(section, {
    payers: [SERVED],
    patch: (g) => Object.assign(g.ext as object, { extRevision: 1, providerFlags: 1 }),
  })
  put(
    a,
    poolGroupPdas.providerConfig(PROGRAM, GROUP, PublicKey.default),
    account(
      'ProviderConfig',
      encodeType('ProviderConfig', (v) => {
        Object.assign(v, {
          version: 1,
          group: GROUP,
          scope: PublicKey.default,
          remoteTokenSource: source,
        })
      }),
    ),
  )
  return a
}
const PROVIDER: Source = {
  provider: [{ program: Keypair.generate().publicKey, staticAccounts: [], perMintEntry: false }],
}

describe('review M-2: lanes classified by the program resolution (member_wants)', () => {
  it('a uniform-served lane on an unlisted chain survives a whole-list write with closeDroppedLanes', async () => {
    const accounts = withSource([...distinct(0, 2), UNIFORM], { memberUniform: {} })
    const r = await op.generate(chainFrom(accounts), {
      ...base(HOLDER),
      upsert: upsertOf(2, 1),
      closeDroppedLanes: true,
    })
    assert.deepEqual(programIxs(r).map(nameOf), ['setMemberRemoteTokens'])
    assert.deepEqual(r.staleLanes, [])
  })

  it('a uniform-served lane survives a write in update chunks with closeDroppedLanes', async () => {
    const accounts = withSource([...distinct(0, 10), UNIFORM], { memberUniform: {} })
    const r = await op.generate(chainFrom(accounts), {
      ...base(HOLDER),
      upsert: upsertOf(10, 110),
      closeDroppedLanes: true,
    })
    const names = programIxs(r).map(nameOf)
    assert.ok(names.length > 1 && names.every((n) => n === 'updateMemberRemoteTokens'))
  })

  it('a provider-served lane on an unlisted chain survives', async () => {
    const accounts = withSource(distinct(0, 2), PROVIDER)
    const r = await op.generate(chainFrom(accounts), {
      ...base(HOLDER),
      upsert: upsertOf(2, 1),
      closeDroppedLanes: true,
    })
    assert.deepEqual(programIxs(r).map(nameOf), ['setMemberRemoteTokens'])
  })

  it('dropping the uniform entry drops the lanes it served; under MemberList an unlisted lane is dropped', async () => {
    const accounts = withSource([...distinct(0, 2), UNIFORM], { memberUniform: {} })
    await assert.rejects(
      op.generate(chainFrom(accounts), {
        ...base(HOLDER),
        uniformRemoteTokens: [{ tokenAddress: MINT.toBase58(), remoteToken: null }],
      }),
      isParam('confirmDroppedLanes', new RegExp(String(SERVED))),
    )
    const list = withSource([...distinct(0, 2), UNIFORM], { memberList: {} })
    await assert.rejects(
      op.generate(chainFrom(list), { ...base(HOLDER), upsert: upsertOf(2, 1) }),
      isParam('confirmDroppedLanes', new RegExp(String(SERVED))),
    )
  })

  it('a replaced uniform re-points the lanes it serves: a resync follow-up, nothing dropped', async () => {
    const accounts = withSource([...distinct(0, 2), UNIFORM], { memberUniform: {} })
    const r = await op.generate(chainFrom(accounts), {
      ...base(HOLDER),
      uniformRemoteTokens: [
        {
          tokenAddress: MINT.toBase58(),
          remoteToken: { token: `0x${'66'.repeat(32)}`, decimals: 6 },
        },
      ],
    })
    // round 7: the follow-up is the op's own params (one chain, its mints)
    const resync = r.followUps?.find((f) => f.operation === 'materializePoolGroupLanes')
    assert.deepEqual(resync?.inputs, {
      remoteChainSelector: servedLane.remoteChainSelector,
      tokenAddresses: [servedLane.tokenAddress],
      resync: true,
    })
  })
})

describe('review M-1: the per-chain CU of a later update, from the program loops', () => {
  /** What each chunk's landing adds over its simulation (test model), and its limit. */
  const priced = async (target: MemberRemoteTokensMeaning, perUpdate: number) => {
    const chunks = await planMemberRemoteTokensUpdates(
      'test',
      [],
      target,
      async (_, steps) => steps.length <= perUpdate,
    )
    let now: MemberSectionEntry[] = []
    return chunks.map((c) => {
      const alone = simulateMemberRemoteTokensUpdate([], c.update)
      assert.ok(alone.ok)
      const simulated = modelUpdateCost(modelUpdateWork([], c.update, alone.section))
      const landed = modelUpdateCost(modelUpdateWork(now, c.update, c.section))
      const extra = updateComputeExtra([], now, c.update)
      now = c.section
      return { chains: c.steps.length, simulated, landed, extra }
    })
  }
  // the update's fixed part (accounts, discriminator, event): G1's 13-entry update at 21 entries
  // measured 67k in all (41-implementation §4.3)
  const FIXED = 50_000

  it('256 chains of one address in 85 + 85 + 85 + 1: each later chunk within 1.4M, its extra covering the landing', async () => {
    const token = Buffer.alloc(32, 7)
    const chains = new Map(
      Array.from({ length: 256 }, (_, i) => [BigInt(i + 1), { token, decimals: 18 }] as const),
    )
    const plan = await priced({ chains, uniform: null }, 85)
    assert.deepEqual(
      plan.map((p) => p.chains),
      [85, 85, 85, 1],
    )
    for (const [k, p] of plan.entries()) {
      assert.ok(
        p.extra >= p.landed - p.simulated,
        `chunk ${k}: ${p.extra} < ${p.landed - p.simulated}`,
      )
      assert.ok(1.1 * (FIXED + p.simulated) + p.extra <= 1_400_000, `chunk ${k}`)
    }
    // the last chunk lands on 255 chains of one entry: at least 300 CU each (review M-1)
    assert.ok(plan[3]!.extra >= 255 * 300, String(plan[3]!.extra))
  })

  it('256 distinct addresses in chunks of 14: each later chunk within 1.4M, its extra covering the landing', async () => {
    const chains = new Map(
      Array.from({ length: 256 }, (_, i) => {
        const token = Buffer.alloc(32)
        token.writeUInt16BE(i + 1, 30)
        return [BigInt(i + 1), { token, decimals: 18 }] as const
      }),
    )
    const plan = await priced({ chains, uniform: null }, 14)
    assert.equal(plan.length, 19)
    for (const [k, p] of plan.entries()) {
      assert.ok(
        p.extra >= p.landed - p.simulated,
        `chunk ${k}: ${p.extra} < ${p.landed - p.simulated}`,
      )
      assert.ok(1.1 * (FIXED + p.simulated) + p.extra <= 1_400_000, `chunk ${k}`)
    }
  })
})

describe('review n-3: a later chunk whose simulation plus extra passes 1.4M is planned shorter', () => {
  /** CU growing with the chains a transaction's updates carry: 1M + 4k per chain. */
  const unitsOf = (tx: VersionedTransaction) => {
    const keys = tx.message.staticAccountKeys
    let chains = 0
    for (const ix of tx.message.compiledInstructions) {
      if (!keys[ix.programIdIndex]?.equals(PROGRAM)) continue
      const d = poolGroupsCoder.instruction.decode(Buffer.from(ix.data))
      if (d?.name === 'updateMemberRemoteTokens')
        chains += decodedMemberUpdate(d.data).update.set.reduce((n, e) => n + e.chains.length, 0)
    }
    return 1_000_000 + 4_000 * chains
  }

  it('200 chains of one address: chunk 2 at 85 chains would need 1.34M + its extra; the plan halves the chunks', async () => {
    const accounts = accountsWith([])
    const r = await op.generate(chainFrom(accounts, '2i-d', unitsOf), {
      ...base(HOLDER),
      upsert: [
        {
          tokenAddress: MINT.toBase58(),
          remoteTokens: [
            { remoteChainSelectors: EVM.slice(0, 200), token: evmToken(0), decimals: 18 },
          ],
        },
      ],
    })
    const sizes = programIxs(r).map(
      (ix) =>
        decodedMemberUpdate(poolGroupsCoder.instruction.decode(ix.data)!.data).update.set[0]!.chains
          .length,
    )
    assert.equal(
      sizes.reduce((a, b) => a + b, 0),
      200,
    )
    assert.ok(sizes.length > 3 && sizes.every((n) => n <= 43), String(sizes))
  })
})

describe('review m-2: the join follow-up names who signs it', () => {
  it('the chains a join defers are added by a CONNECTION, CONFIG or TOKEN_MANAGER holder, not the pool owner', async () => {
    const accounts = groupAccounts({
      patch: (g) => {
        Object.assign(g, { openMembership: true })
        Object.assign(g.parity as object, { rateLimitDecimals: 9, rateLimitDecimalsSet: true })
        Object.assign(g.admin as object, { feeRecipient: OWNER })
      },
    })
    put(accounts, STATE, ownedState())
    const r = await POOL_GROUP_MEMBERSHIP_OPERATIONS.joinPoolGroup.generate(chainFrom(accounts), {
      ...base(POOL_OWNER),
      expectedOwner: OWNER.toBase58(),
      poolGroupMembers: upsertOf(0, 60),
    })
    const follow = r.followUps?.find((f) => f.operation === 'setPoolGroupMemberRemoteTokens')
    // update_member_remote_tokens: token_gate(CONNECTION) (state.rs:2008-2012); the token owner
    // may not list a new chain (owner_transition_ok, member_section.rs:214-223)
    assert.deepEqual(follow?.signerRoles, ['CONNECTION_ROLE', 'CONFIG_ROLE', 'TOKEN_MANAGER_ROLE'])
    assert.match(follow!.reason, /unlisted/)
  })
})

// ─── review m-7: lanes in the chunked path ────────────────────────────────────────────────────

/** A driven lane of member 0 toward `c`, paused outbound (closable once confirmed drained). */
function putLane(a: Map<string, { data: Buffer; owner: PublicKey }>, c: bigint) {
  put(a, deriveTokenPoolChainConfigPda(PROGRAM, c, MINT), chainConfigData(LANE_DRIVEN_MARKER))
  const v2 = chainConfigV2Data({
    group: GROUP,
    sources: [1, 1, 1, 1],
    rev1: { remotePool: 1, destOverhead: 1 },
    driven: true,
    memberIndex: 0,
    pausedOutbound: true,
  })
  // the fixture names Sepolia: the lane's own chain instead (`remote_chain_selector`)
  const le = (x: bigint) => {
    const b = Buffer.alloc(8)
    b.writeBigUInt64LE(x)
    return b
  }
  le(c).copy(v2, v2.indexOf(le(SEPOLIA)))
  put(a, deriveTokenPoolChainConfigV2Pda(PROGRAM, c, MINT), v2)
  put(a, poolGroupPdas.groupChain(PROGRAM, GROUP, c), groupChainData({ selector: c }))
}
const laneOf = (c: bigint) => ({ tokenAddress: MINT.toBase58(), remoteChainSelector: c })
/** Per transaction: its updates (decoded) and the chains its close_group_lanes name. */
const txsOf = (r: { transactions: { instructions: Ix[] }[] }) =>
  r.transactions.map((t) => {
    const ixs = t.instructions.filter((i) => i.programId.equals(PROGRAM))
    return {
      updates: ixs
        .filter((i) => nameOf(i) === 'updateMemberRemoteTokens')
        .map((i) => decodedMemberUpdate(poolGroupsCoder.instruction.decode(i.data)!.data).update),
      closes: ixs
        .filter((i) => nameOf(i) === 'closeGroupLanes')
        .map((i) =>
          BigInt(
            String(field(poolGroupsCoder.instruction.decode(i.data)!.data, 'remoteChainSelector')),
          ),
        ),
    }
  })

describe('review m-7: lane closes ride with the chunk that drops their chain', () => {
  it('at the cap: a removed chain with a live lane closes in the transaction carrying its removal; kept lanes stay listed throughout', async () => {
    const removed = EVM.slice(0, 25)
    const dropped = [removed[0]!, removed[10]!, removed[20]!]
    const kept = [EVM[100]!, EVM[200]!]
    const accounts = accountsWith(distinct(0, 256), { payers: [...dropped, ...kept] })
    for (const c of [...dropped, ...kept]) putLane(accounts, c)
    const r = await op.generate(chainFrom(accounts), {
      ...base(HOLDER),
      upsert: upsertOf(256, 25),
      removeChains: removed.map(laneOf),
      closeDroppedLanes: true,
      confirmDroppedLanes: dropped.map(laneOf),
      confirmInFlightDrained: dropped.map(laneOf),
    })
    const txs = txsOf(r)
    assert.ok(txs.filter((t) => t.updates.length).length > 1)
    for (const c of dropped) {
      const at = txs.findIndex((t) => t.closes.includes(c))
      assert.ok(at >= 0, `no close of ${c}`)
      // the update removing c is in the same transaction, before the close
      assert.ok(
        txs[at]!.updates.some((u) => u.remove.includes(c)),
        `close of ${c} apart from its removal`,
      )
      assert.ok(txs.slice(0, at).every((t) => t.updates.every((u) => !u.remove.includes(c))))
    }
    // replay: a kept lane's chain is listed after every update
    let section = distinct(0, 256)
    for (const t of txs)
      for (const u of t.updates) {
        const out = simulateMemberRemoteTokensUpdate(section, u)
        assert.ok(out.ok)
        section = out.section
        for (const c of kept)
          assert.ok(
            section.some((e) => e.chains.includes(c)),
            `${c} unlisted`,
          )
      }
  })

  it('review M-2: a lane only the uniform served closes with the update that drops the uniform', async () => {
    const accounts = withSource([...distinct(0, 10), UNIFORM], { memberUniform: {} })
    putLane(accounts, SERVED)
    const r = await op.generate(chainFrom(accounts), {
      ...base(HOLDER),
      upsert: upsertOf(10, 110),
      uniformRemoteTokens: [{ tokenAddress: MINT.toBase58(), remoteToken: null }],
      closeDroppedLanes: true,
      confirmDroppedLanes: [servedLane],
      confirmInFlightDrained: [servedLane],
    })
    const txs = txsOf(r)
    const at = txs.findIndex((t) => t.closes.includes(SERVED))
    assert.ok(at >= 0)
    assert.ok(txs[at]!.updates.some((u) => u.uniform.kind === 'clear'))
  })
})

describe('review m-7: lanes created paused ride with the chunk that lists their chain', () => {
  it('over 3+ chunks, each materialize_group_lanes + set_lane_pause is in the transaction of the update that first lists its chain', async () => {
    const accounts = accountsWith(distinct(0, 10), { roles: ['CONNECTION_ROLE', 'PAUSER_ROLE'] })
    const running = [EVM[15]!, EVM[60]!, EVM[110]!]
    for (const c of running)
      put(
        accounts,
        poolGroupPdas.groupChain(PROGRAM, GROUP, c),
        groupChainData({ selector: c, laneMode: 'allMembers' }),
      )
    const r = await op.generate(chainFrom(accounts), {
      ...base(HOLDER),
      upsert: upsertOf(10, 110),
      createLanesPaused: true,
    })
    const txs = r.transactions.map((t) => t.instructions.filter((i) => i.programId.equals(PROGRAM)))
    assert.ok(
      txs.filter((t) => t.some((i) => nameOf(i) === 'updateMemberRemoteTokens')).length >= 3,
    )
    for (const c of running) {
      const lists = (i: Ix) =>
        nameOf(i) === 'updateMemberRemoteTokens' &&
        decodedMemberUpdate(poolGroupsCoder.instruction.decode(i.data)!.data).update.set.some((e) =>
          e.chains.includes(c),
        )
      const at = txs.findIndex((t) => t.some(lists))
      assert.ok(at >= 0)
      const names = txs[at]!.map(nameOf)
      // the update first, then the lane created and paused in the same transaction
      assert.ok(names.indexOf('materializeGroupLanes') > names.indexOf('updateMemberRemoteTokens'))
      assert.ok(names.includes('setLanePause'))
      const v2 = deriveTokenPoolChainConfigV2Pda(PROGRAM, c, MINT)
      assert.ok(
        txs[at]!.some(
          (i) => nameOf(i) === 'materializeGroupLanes' && i.keys.some((k) => k.pubkey.equals(v2)),
        ),
        `the lane toward ${c} is created apart from its chunk`,
      )
    }
  })
})

describe('review m-8: a batch re-checked after its first transactions landed', () => {
  /** Lands the proposal's first `n` updates on the member account; returns the re-check. */
  const partly = async (section: MemberSectionEntry[], request: object, n: number) => {
    const accounts = accountsWith(section)
    const chain = chainFrom(accounts)
    const r = await op.generate(chain, { ...base(HOLDER), ...request })
    const updates = programIxs(r)
      .filter((i) => nameOf(i) === 'updateMemberRemoteTokens')
      .map((i) => decodedMemberUpdate(poolGroupsCoder.instruction.decode(i.data)!.data).update)
    // `n` < 0: all but the last -n
    const landed = n < 0 ? updates.length + n : n
    assert.ok(updates.length > landed && landed > 0)
    let now = section
    for (const u of updates.slice(0, landed)) {
      const out = simulateMemberRemoteTokensUpdate(now, u)
      assert.ok(out.ok)
      now = out.section
    }
    put(accounts, MEMBER, memberData(now))
    return {
      updates,
      check: await op.recheck(
        chain,
        { program: PROGRAM, group: GROUP },
        r.snapshot!,
        r.transactions,
      ),
    }
  }

  it('landed set chunks (the rest one update): reported as the member list having moved, not as a refusal', async () => {
    // the re-plan of the rest needs one update; the proposal's chunks are still judged one by one
    const { check } = await partly(
      distinct(0, 100),
      { upsert: upsertOf(100, 60), removeChains: EVM.slice(0, 50).map(laneOf) },
      -1,
    )
    assert.equal(check.ok, false)
    assert.deepEqual(
      check.changed.map((c) => c.path),
      ['members.remoteTokens'],
    )
  })

  it('a landed chunk carrying removals (the cap) is not replayed: the same report', async () => {
    const { updates, check } = await partly(
      distinct(0, 256),
      { upsert: upsertOf(256, 25), removeChains: EVM.slice(0, 25).map(laneOf) },
      1,
    )
    assert.ok(updates[0]!.remove.length > 0)
    assert.deepEqual(
      check.changed.map((c) => c.path),
      ['members.remoteTokens'],
    )
  })
})

describe('review m-9: the shared-token check sees uniform entries (MemberUniform)', () => {
  const U = Buffer.from(encodeAddressToAny(evmToken(500)))
  const c = EVM[3]!
  const a = {
    mint: 'A',
    chains: new Map([
      [EVM[1]!, { token: Buffer.from(encodeAddressToAny(evmToken(1))), decimals: 18 }],
    ]),
  }

  it("a member's uniform serves its unlisted chains: another member listing that token there is shared", () => {
    const b = { mint: 'B', chains: new Map([[c, { token: U, decimals: 18 }]]) }
    // A serves c with its uniform U (providers.rs resolve_member_remote_token, MemberUniform)
    assert.throws(
      () => requireOwnRemoteTokens('op', 'p', [b], [{ ...a, uniform: { token: U, decimals: 18 } }]),
      isParam('p', /REMOTE_TOKEN_SHARED.*serves/),
    )
    // the other way: B's new uniform would serve c, where A lists U
    assert.throws(
      () =>
        requireOwnRemoteTokens(
          'op',
          'p',
          [{ mint: 'B', chains: new Map(), uniform: { token: U, decimals: 6 } }],
          [{ mint: 'A', chains: new Map([[c, { token: U, decimals: 18 }]]) }],
        ),
      isParam('p', /uniform remote token would serve chain/),
    )
    // two equal uniforms serve every chain neither lists
    assert.throws(
      () =>
        requireOwnRemoteTokens(
          'op',
          'p',
          [{ mint: 'B', chains: new Map(), uniform: { token: U, decimals: 6 } }],
          [{ ...a, uniform: { token: U, decimals: 18 } }],
        ),
      isParam('p', /both serve uniform/),
    )
    // a member listing the chain itself (or excluding it) is not served by its uniform there
    const listsC = { mint: 'A', chains: new Map([[c, { token: Buffer.alloc(0), decimals: 0 }]]) }
    requireOwnRemoteTokens('op', 'p', [b], [{ ...listsC, uniform: { token: U, decimals: 18 } }])
    // without a uniform-serving source the uniform entry is no lane's token
    requireOwnRemoteTokens('op', 'p', [b], [{ ...a, uniform: null }])
  })

  it("setPoolGroupMemberRemoteTokens: under memberUniform another member's uniform counts; under memberList it does not", async () => {
    const OTHER = Keypair.generate().publicKey
    const other = (accounts: Map<string, { data: Buffer; owner: PublicKey }>) => {
      const data = memberData([...distinct(1, 1), { chains: [], token: U, decimals: 18 }])
      for (
        let at = data.indexOf(MINT.toBuffer());
        at >= 0;
        at = data.indexOf(MINT.toBuffer(), at + 32)
      )
        OTHER.toBuffer().copy(data, at)
      put(accounts, poolGroupPdas.groupMember(PROGRAM, OTHER), data)
      return accounts
    }
    const write = {
      ...base(HOLDER),
      upsert: [
        {
          tokenAddress: MINT.toBase58(),
          remoteTokens: [{ remoteChainSelectors: [c], token: evmToken(500), decimals: 18 }],
        },
      ],
    }
    await assert.rejects(
      op.generate(chainFrom(other(withSource(distinct(0, 1), { memberUniform: {} }))), write),
      isParam('upsert', /REMOTE_TOKEN_SHARED/),
    )
    // (the fixture's lane on an unlisted chain is dropped under memberList: confirmed)
    await op.generate(chainFrom(other(withSource(distinct(0, 1), { memberList: {} }))), {
      ...write,
      confirmDroppedLanes: [servedLane],
    })
  })
})

describe('excludeChains: the member exclusion entry (2i a11)', () => {
  type SetData = {
    params: {
      members: {
        remoteTokens: {
          remoteChainSelectors: { toString(): string }[]
          token: { address: Buffer }
          decimals: number
        }[]
      }[]
    }
  }

  it("the pool owner moves a listed chain into the exclusion entry (owner_transition_ok: the owner's opt-out)", async () => {
    const accounts = accountsWith(distinct(0, 3))
    const r = await op.generate(chainFrom(accounts), {
      ...base(POOL_OWNER),
      excludeChains: [laneOf(EVM[1]!)],
    })
    const [ix] = programIxs(r)
    assert.equal(nameOf(ix!), 'setMemberRemoteTokens')
    const list = (poolGroupsCoder.instruction.decode(ix!.data)!.data as SetData).params.members[0]!
      .remoteTokens
    const exclusion = list.filter((e) => !Buffer.from(e.token.address).length)
    assert.deepEqual(
      exclusion.map((e) => [e.remoteChainSelectors.map(String), e.decimals]),
      [[[String(EVM[1]!)], 0]],
    )
    // the list the program validates (validate_member_remote_tokens): valid
    assert.equal(
      invalidMemberSection(
        list.map((e) => ({
          chains: e.remoteChainSelectors.map((c) => BigInt(c.toString())),
          token: Buffer.from(e.token.address),
          decimals: e.decimals,
        })),
      ),
      undefined,
    )
  })

  it('a uniform-served lane moved into the exclusion is dropped (member_wants is false under any source)', async () => {
    const accounts = withSource([...distinct(0, 2), UNIFORM], { memberUniform: {} })
    await assert.rejects(
      op.generate(chainFrom(accounts), { ...base(HOLDER), excludeChains: [servedLane] }),
      isParam('confirmDroppedLanes', new RegExp(String(SERVED))),
    )
  })

  it('in update chunks: the exclusion is one set entry with an empty token', async () => {
    const accounts = accountsWith(distinct(0, 10))
    const r = await op.generate(chainFrom(accounts), {
      ...base(HOLDER),
      upsert: upsertOf(10, 110),
      excludeChains: [laneOf(EVM[2]!)],
    })
    const sets = programIxs(r).flatMap(
      (ix) => decodedMemberUpdate(poolGroupsCoder.instruction.decode(ix.data)!.data).update.set,
    )
    assert.deepEqual(
      sets.filter((e) => !e.token.length).map((e) => [e.chains, e.decimals]),
      [[[EVM[2]!], 0]],
    )
  })
})
