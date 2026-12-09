/**
 * Final SDK fork rerun (note 45): a lane a member's uniform entry or the group's provider serves is
 * one the member wants (`member_wants`), so materialize builds it, the live admission asks for it
 * and the close calls it enabled. Found on the fork: under `memberUniform` the SDK refused to
 * materialize a uniform-served lane (`MemberRemoteTokenMissing`) that the program creates.
 *
 * Program of record: chainlink-ccip-solana 9aa10b7, `burnmint-token-pool/src/instructions/groups/
 * members.rs` (`materialize_group_lanes`: `resolve_remote_token` under the scope's source,
 * `MemberRemoteTokenMissing` only when it resolves none; `close_group_lanes`: enabled =
 * admitted and `member_wants_in_place`), `base-token-pool/src/providers.rs:85-114`.
 */

import { Buffer } from 'buffer'
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from '@solana/spl-token'
import { Keypair, PublicKey, SystemProgram } from '@solana/web3.js'

import '../../../index.ts'
import { CCTParamsInvalidError } from '../../errors.ts'
import { deriveTokenPoolFeeVaultPda } from '../programs/token-pool.ts'
import { POOL_OWNER, base, drivenLane, groupAccounts, put } from './__tests__/b1-fixtures.ts'
import {
  MEMBER,
  chainFrom,
  distinct,
  memberData,
  nameOf,
  ownedState,
  programIxs,
} from './__tests__/member-list-fixtures.ts'
import { poolGroupPdas } from './accounts.ts'
import {
  GROUP,
  MINT,
  PROGRAM,
  SEPOLIA,
  STATE,
  account,
  encodeType,
} from './fixtures.test.helpers.ts'
import type { MemberSectionEntry } from './member-remote-tokens.ts'
import { POOL_GROUP_DRIVEN_LANE_OPERATIONS } from './operations/driven-lanes.ts'
import { missingListedFeeVaults } from './operations/fee-tokens.ts'
import { isPrefundedOnly } from './operations/lanes.ts'

const materializeOp = POOL_GROUP_DRIVEN_LANE_OPERATIONS.materializePoolGroupLanes
const closeOp = POOL_GROUP_DRIVEN_LANE_OPERATIONS.closePoolGroupLanes
const lanesOp = POOL_GROUP_DRIVEN_LANE_OPERATIONS.setPoolGroupChainLanes
const UNIFORM: MemberSectionEntry = { chains: [], token: Buffer.alloc(32, 0x5a), decimals: 9 }
const lane = { tokenAddress: MINT.toBase58(), remoteChainSelector: SEPOLIA }

type Source = { memberUniform: object } | { memberList: object } | { provider: unknown[] }
const PROVIDER: Source = {
  provider: [{ program: Keypair.generate().publicKey, staticAccounts: [], perMintEntry: false }],
}

/**
 * The member lists two other chains (never Sepolia), holds `section`'s uniform entry if any; the
 * group record on Sepolia admits every member (`drivenLanesPaused` as given); the group has
 * `source`.
 */
function accountsOf(
  section: MemberSectionEntry[],
  source: Source,
  o: { paused?: boolean; payers?: bigint[] } = {},
) {
  const a = groupAccounts({
    inline: [
      ['CONNECTION_ROLE', [POOL_OWNER]],
      ['UNPAUSER_ROLE', [POOL_OWNER]],
    ],
    record: { laneMode: 'allMembers', drivenLanesPaused: o.paused ?? true },
    patch: (g) => Object.assign(g.ext as object, { extRevision: 1, providerFlags: 1 }),
  })
  put(a, MEMBER, memberData(section, { ...(o.payers && { payers: o.payers }) }))
  put(a, STATE, ownedState())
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
const materializeParams = {
  ...base(POOL_OWNER),
  remoteChainSelector: SEPOLIA,
  tokenAddresses: [MINT.toBase58()],
}

describe('note 45: materialize, admission and close follow the remote-token source', () => {
  it('materialize builds a lane the uniform entry serves on a chain the member does not list (memberUniform)', async () => {
    const r = await materializeOp.generate(
      chainFrom(accountsOf([...distinct(0, 2), UNIFORM], { memberUniform: {} }), '2i-d'),
      materializeParams,
    )
    assert.ok(programIxs(r).some((i) => nameOf(i) === 'materializeGroupLanes'))
  })

  it('materialize builds a lane the provider serves on a chain the member does not list', async () => {
    const r = await materializeOp.generate(
      chainFrom(accountsOf(distinct(0, 2), PROVIDER), '2i-d'),
      materializeParams,
    )
    assert.ok(programIxs(r).some((i) => nameOf(i) === 'materializeGroupLanes'))
  })

  it('under memberList the uniform entry serves nothing: still refused (MemberRemoteTokenMissing)', async () => {
    await assert.rejects(
      materializeOp.generate(
        chainFrom(accountsOf([...distinct(0, 2), UNIFORM], { memberList: {} }), '2i-d'),
        materializeParams,
      ),
      (e: unknown) =>
        e instanceof CCTParamsInvalidError && /MemberRemoteTokenMissing/.test(e.message),
    )
  })

  it('a pause-only lift on a running record asks the acknowledgement for a laneless member the uniform serves', async () => {
    await assert.rejects(
      lanesOp.generate(
        chainFrom(accountsOf([...distinct(0, 2), UNIFORM], { memberUniform: {} }), '2i-d'),
        { ...base(POOL_OWNER), remoteChainSelector: SEPOLIA, drivenLanesPaused: false },
      ),
      (e: unknown) =>
        e instanceof CCTParamsInvalidError && e.context.param === 'acknowledgeLiveAdmission',
    )
  })

  it("a uniform-served driven lane the record admits is still enabled: a stranger's close is refused (GroupLaneStillEnabled)", async () => {
    const a = accountsOf([...distinct(0, 2), UNIFORM], { memberUniform: {} }, { payers: [SEPOLIA] })
    for (const [k, v] of drivenLane(0)) a.set(k, v)
    await assert.rejects(
      closeOp.generate(chainFrom(a, '2i-d'), {
        ...base(POOL_OWNER),
        remoteChainSelector: SEPOLIA,
        tokenAddresses: [MINT.toBase58()],
        confirmInFlightDrained: [lane],
        confirmRemoteOutboundStopped: [lane],
      }),
      (e: unknown) => e instanceof CCTParamsInvalidError && /GroupLaneStillEnabled/.test(e.message),
    )
  })
})

describe('note 45: a pre-funded (lamport-only) fee vault address still gets its vault', () => {
  const owner = (k: PublicKey, prefunded: Set<string>) =>
    prefunded.has(k.toBase58())
      ? {
          lamports: 1_000_000,
          owner: SystemProgram.programId,
          data: Buffer.alloc(0),
          executable: false,
        }
      : null
  const chainOf = (prefunded: Set<string>) =>
    ({
      connection: {
        getMultipleAccountsInfo: async (keys: PublicKey[]) => keys.map((k) => owner(k, prefunded)),
      },
    }) as unknown as Parameters<typeof missingListedFeeVaults>[0]
  const feeMint = Keypair.generate().publicKey
  const mintInfo = {
    lamports: 1,
    owner: TOKEN_PROGRAM_ID,
    data: Buffer.alloc(82),
    executable: false,
  }

  it('missingListedFeeVaults creates the vault of a lamport-only address (join, fee-token back-fill)', async () => {
    const vault = getAssociatedTokenAddressSync(
      feeMint,
      deriveTokenPoolFeeVaultPda(PROGRAM, MINT),
      true,
    )
    const out = await missingListedFeeVaults(
      chainOf(new Set([vault.toBase58()])),
      PROGRAM,
      POOL_OWNER,
      [MINT],
      [{ mint: feeMint, info: mintInfo }],
    )
    assert.equal(out.get(MINT.toBase58())?.length, 1)
    assert.ok(out.get(MINT.toBase58())![0]!.keys[1]!.pubkey.equals(vault))
  })

  it('missingFeeVaults creates the in-mint vault of a lamport-only address', async () => {
    const vault = getAssociatedTokenAddressSync(
      MINT,
      deriveTokenPoolFeeVaultPda(PROGRAM, MINT),
      true,
    )
    assert.ok(isPrefundedOnly(owner(vault, new Set([vault.toBase58()]))))
    assert.ok(!isPrefundedOnly({ ...mintInfo, owner: TOKEN_PROGRAM_ID }))
  })
})
