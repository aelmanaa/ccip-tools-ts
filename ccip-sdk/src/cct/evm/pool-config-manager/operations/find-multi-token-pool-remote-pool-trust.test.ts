/**
 * The incident scans for a compromised remote pool (C-5, spec:2140-2152), on states built through
 * the projection and on stubbed registries.
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { ZeroAddress, getAddress } from 'ethers'

import '../../../../evm/index.ts'
import { CCIPTokenPoolChainConfigNotFoundError } from '../../../../errors/index.ts'
import type { DecodedLaneConnection } from '../../../../evm/multi-token-pool.ts'
import { C1, RPOOL, empty, inlineLane } from '../projection.test.helpers.ts'
import { applyMultiTokenPoolRecordChanges } from '../projection.ts'
import {
  type RegistryReader,
  sameRemote,
  scanLegacyPools,
  scanRecordState,
  scanRemoteRegistry,
  scanResolvedLanes,
  trustVerdict,
} from './find-multi-token-pool-remote-pool-trust.ts'

const addr = (n: number) => getAddress('0x' + n.toString(16).padStart(40, '0'))
const T1 = addr(0xa1)
const T2 = addr(0xa2)
const P = getAddress('0x' + 'bad'.padStart(40, '0'))
const OTHER = addr(0xf2)
const C2 = 14767482510784806043n
const isP = (a: string) => sameRemote(a, P, C1)
const connection = (pools: string[], remoteToken: string | null = addr(0xe1)) =>
  ({
    remoteToken,
    remotePools: pools.map((address) => ({ address, allowLegacyPoolData: false })),
  }) as unknown as DecodedLaneConnection

describe('findMultiTokenPoolRemotePoolTrust scans (C-5, spec:2140-2152)', () => {
  it('sameRemote: one EVM account in any case; another chain format never matches', () => {
    assert.ok(sameRemote(P.toLowerCase(), P, C1))
    assert.ok(!sameRemote(OTHER, P, C1))
    assert.ok(!sameRemote('not-an-address', P, C1))
  })

  it('scans 1 and 2: the policy records and inline records for X that list P, and only those', () => {
    const state = applyMultiTokenPoolRecordChanges(empty(), [
      ...inlineLane(T1, {
        pools: [
          { address: RPOOL, allowLegacyPoolData: false },
          { address: P, allowLegacyPoolData: true },
        ],
      }),
      ...inlineLane(T2),
      // P on another chain is not X
      ...inlineLane(T2, { chain: C2, pools: [{ address: P, allowLegacyPoolData: false }] }),
      {
        kind: 'setPolicyRecord',
        type: 'remotePool',
        record: {
          policyName: 'trusts-p',
          remoteChainSelector: C1,
          remotePoolAddresses: [OTHER, P],
        },
      },
      {
        kind: 'setPolicyRecord',
        type: 'remotePool',
        record: { policyName: 'clean', remoteChainSelector: C1, remotePoolAddresses: [OTHER] },
      },
      // P trusted toward another chain is not X
      {
        kind: 'setPolicyRecord',
        type: 'remotePool',
        record: { policyName: 'other-chain', remoteChainSelector: C2, remotePoolAddresses: [P] },
      },
    ])
    const r = scanRecordState(state, C1, isP)
    assert.deepEqual(r.policyRecords, [{ policyName: 'trusts-p' }])
    assert.deepEqual(r.inlineRecords, [
      { tokenAddress: T1, entry: { address: P, allowLegacyPoolData: true } },
    ])
  })

  it('scan 4: the resolved lanes whose connection trusts P (policy pools included)', () => {
    assert.deepEqual(
      scanResolvedLanes(
        [
          { tokenAddress: T1, connection: connection([OTHER, P.toLowerCase()]) },
          { tokenAddress: T2, connection: connection([OTHER]) },
        ],
        isP,
      ),
      [{ tokenAddress: T1, remoteToken: addr(0xe1) }],
    )
  })

  const ISSUER = addr(0x1550)
  const registry = (configs: Record<string, { administrator: string; tokenPool: string }>) =>
    ({
      tokens: async () => Object.keys(configs),
      config: async (t: string) => configs[t]!,
    }) satisfies RegistryReader
  const LEGACY = addr(0x15)
  const MTTP = addr(0x16)
  const OWN = addr(0x18)
  const chainWith = (remotes: Record<string, string[] | Error>) => ({
    typeAndVersion: async (pool: string) =>
      [
        pool === MTTP || pool === OWN ? 'BurnMintMultiTokenPool' : 'BurnMintTokenPool',
        '1.6.0',
        '',
      ] as never,
    getTokenPoolRemotes: async (pool: string) => {
      const r = remotes[pool]!
      if (r instanceof Error) throw r
      return { x: { remotePools: r } } as never
    },
  })

  it("scan 3: the issuer's non-MTTP pools trusting P; others skipped, another MTTP listed", async () => {
    const r = await scanLegacyPools(
      chainWith({ [LEGACY]: [OTHER, P], [addr(0x17)]: [OTHER] }),
      registry({
        [T1]: { administrator: ISSUER, tokenPool: LEGACY },
        [T2]: { administrator: ISSUER, tokenPool: MTTP },
        [addr(0xa3)]: { administrator: ISSUER, tokenPool: ZeroAddress },
        [addr(0xa4)]: { administrator: addr(0x99), tokenPool: LEGACY },
        [addr(0xa5)]: { administrator: ISSUER, tokenPool: addr(0x17) },
      }),
      ISSUER,
      OWN,
      C1,
      isP,
    )
    assert.deepEqual(r.trusting, [{ tokenAddress: T1, pool: LEGACY }])
    assert.deepEqual(r.otherMultiTokenPools, [{ tokenAddress: T2, pool: MTTP }])
  })

  it("scan 3: the scanned pool's own tokens are not another MTTP, so the scan can be clear", async () => {
    const legacyPools = await scanLegacyPools(
      chainWith({}),
      registry({
        [T1]: { administrator: ISSUER, tokenPool: OWN },
        [T2]: { administrator: ISSUER, tokenPool: OWN.toLowerCase() },
      }),
      ISSUER,
      OWN.toLowerCase(),
      C1,
      isP,
    )
    assert.deepEqual(legacyPools, { trusting: [], otherMultiTokenPools: [] })
    assert.deepEqual(
      trustVerdict({ policyRecords: [], inlineRecords: [], resolvedLanes: [], legacyPools }),
      { incomplete: [], clear: true },
    )
  })

  it('scan 3: an unsupported chain trusts nothing; any other failed read fails the scan', async () => {
    const reg = registry({ [T1]: { administrator: ISSUER, tokenPool: LEGACY } })
    const unsupported = await scanLegacyPools(
      chainWith({ [LEGACY]: new CCIPTokenPoolChainConfigNotFoundError(LEGACY, LEGACY, 'X') }),
      reg,
      ISSUER,
      OWN,
      C1,
      isP,
    )
    assert.deepEqual(unsupported.trusting, [])
    await assert.rejects(
      scanLegacyPools(chainWith({ [LEGACY]: new Error('reverted') }), reg, ISSUER, OWN, C1, isP),
      /reverted/,
    )
  })

  it("X's registry: the tokens pooled at P there, the registry found from a pool other than P", async () => {
    const asked: string[] = []
    const remote = {
      getTokenAdminRegistryFor: async (pool: string) => {
        asked.push(pool)
        return addr(0x7a)
      },
      getRegistryTokenConfig: async (_r: string, token: string) =>
        ({ administrator: ISSUER, tokenPool: token === addr(0xe1) ? P : OTHER }) as never,
    }
    const resolved = [
      { tokenAddress: T1, connection: connection([P, OTHER], addr(0xe1)) },
      { tokenAddress: T2, connection: connection([OTHER], addr(0xe2)) },
    ]
    const r = await scanRemoteRegistry(remote, undefined, resolved, isP)
    assert.deepEqual(r, {
      registry: addr(0x7a),
      tokens: [{ tokenAddress: T1, remoteToken: addr(0xe1) }],
    })
    assert.deepEqual(asked, [OTHER], 'P itself is never asked')
    // only P trusted: unlocated unless the registry is given
    const onlyP = [{ tokenAddress: T1, connection: connection([P]) }]
    const unlocated = await scanRemoteRegistry(remote, undefined, onlyP, isP)
    assert.ok('unlocated' in unlocated && /pass remoteTokenAdminRegistry/.test(unlocated.unlocated))
    assert.equal(
      ((await scanRemoteRegistry(remote, addr(0x7b), onlyP, isP)) as { registry: string }).registry,
      addr(0x7b),
    )
  })
})

describe('clear only when the four scans ran in full (review M2)', () => {
  const none = { policyRecords: [], inlineRecords: [], resolvedLanes: [] }
  const legacy = (o: object = {}) => ({
    legacyPools: { trusting: [], otherMultiTokenPools: [], ...o },
  })

  it('all four ran and P is nowhere: clear', () => {
    assert.deepEqual(trustVerdict({ ...none, ...legacy() }), { incomplete: [], clear: true })
  })

  it('without administrator the legacy scan is skipped: incomplete, never clear', () => {
    const v = trustVerdict(none)
    assert.equal(v.clear, false)
    assert.match(v.incomplete[0]!, /legacy pools were not scanned: pass administrator/)
  })

  it('a legacy pool trusting P, or another MTTP left unscanned, is not clear', () => {
    assert.equal(
      trustVerdict({ ...none, ...legacy({ trusting: [{ tokenAddress: T1, pool: addr(0x15) }] }) })
        .clear,
      false,
    )
    const other = trustVerdict({
      ...none,
      ...legacy({ otherMultiTokenPools: [{ tokenAddress: T2, pool: addr(0x16) }] }),
    })
    assert.equal(other.clear, false)
    assert.match(
      other.incomplete[0]!,
      /other multi-token pools were not scanned: .*run this scan on each/,
    )
  })

  it('anything found in the PCM scans is not clear', () => {
    for (const found of [
      { policyRecords: [{ policyName: 'p' }] },
      { inlineRecords: [{ tokenAddress: T1, entry: { address: P, allowLegacyPoolData: false } }] },
      { resolvedLanes: [{ tokenAddress: T1, remoteToken: null }] },
    ])
      assert.equal(trustVerdict({ ...none, ...legacy(), ...found }).clear, false)
  })
})
