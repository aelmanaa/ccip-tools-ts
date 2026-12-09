/**
 * S11 2i-d, SDK round 5: fixes for the round-4 review (`43-review-sdk-r4-2id.md`). Expected values
 * come from the program at `chainlink-ccip-solana-2h@f00a2e9` (`base-token-pool/src/providers.rs`,
 * `member_section.rs`; `burnmint-token-pool/src/instructions/groups/members.rs`).
 */

import { Buffer } from 'buffer'
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { Keypair, PublicKey } from '@solana/web3.js'

import '../../../index.ts'
import { HOLDER, base, put } from './__tests__/b1-fixtures.ts'
import {
  EVM,
  accountsWith,
  chainFrom,
  distinct,
  isParam,
  nameOf,
  programIxs,
  upsertOf,
} from './__tests__/member-list-fixtures.ts'
import { poolGroupPdas } from './accounts.ts'
import { GROUP, MINT, PROGRAM, account, encodeType } from './fixtures.test.helpers.ts'
import type { MemberSectionEntry } from './member-remote-tokens.ts'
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
