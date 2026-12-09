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
import { HOLDER, OWNER, POOL_OWNER, base, groupAccounts, put } from './__tests__/b1-fixtures.ts'
import {
  EVM,
  accountsWith,
  chainFrom,
  distinct,
  evmToken,
  isParam,
  nameOf,
  ownedState,
  programIxs,
  upsertOf,
} from './__tests__/member-list-fixtures.ts'
import { modelUpdateCost, modelUpdateWork } from './__tests__/update-cost.ts'
import { poolGroupPdas, poolGroupsCoder } from './accounts.ts'
import { GROUP, MINT, PROGRAM, STATE, account, encodeType } from './fixtures.test.helpers.ts'
import {
  type MemberRemoteTokensMeaning,
  type MemberSectionEntry,
  planMemberRemoteTokensUpdates,
  simulateMemberRemoteTokensUpdate,
} from './member-remote-tokens.ts'
import { decodedMemberUpdate, updateComputeExtra } from './operations/member-updates.ts'
import { POOL_GROUP_MEMBERSHIP_OPERATIONS } from './operations/membership.ts'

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
    const resync = r.followUps?.find((f) => f.operation === 'materializePoolGroupLanes')
    assert.deepEqual(resync?.inputs, { lanes: [servedLane], resync: true })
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
