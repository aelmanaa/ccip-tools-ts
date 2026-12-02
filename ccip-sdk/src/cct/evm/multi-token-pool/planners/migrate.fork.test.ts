/**
 * `migrateTokenPoolToMultiTokenPool` on anvil forks of Sepolia and Fuji (E11c): a fresh token pair
 * on legacy 2.0 burn-mint pools with a live legacy lane moves to the mttp-core multi-token pools,
 * Sepolia switching first and Fuji second: phase 1 on both, the switches in order, then phase 3
 * (Sepolia's legacy send off; Fuji's legacy receive off once the drain is confirmed).
 *
 * Run: `with-private-rpcs.sh node --test src/cct/evm/multi-token-pool/planners/migrate.fork.test.ts`.
 */

import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'

import { Contract, getAddress } from 'ethers'

import type { ChainGetter } from '../../../../chain.ts'
import { deployed, mined } from '../../pool-config-manager/operations/fork.test.helpers.ts'
import {
  type Fork,
  FUJI_POOL,
  SEPOLIA_POOL,
  fork,
  opsOf,
  settled,
  side,
  skip,
} from './__tests__/fork-harness.ts'
import { readRemoteGasBudget } from './remote-reads.ts'
import type { MigrateTokenPoolToMultiTokenPoolParams } from './types.ts'

const off = { enabled: false, capacity: 0n, rate: 0n }

describe(
  'migrateTokenPoolToMultiTokenPool (Sepolia and Fuji forks)',
  { skip, timeout: 7_200_000 },
  () => {
    let sepolia: Fork | undefined
    let fuji: Fork | undefined
    let getChain: ChainGetter

    before(async () => {
      ;[sepolia, fuji] = await Promise.all([fork('RPC_SEPOLIA', 11155111), fork('RPC_FUJI', 43113)])
      getChain = async (selector) =>
        BigInt(selector) === fuji!.chain.network.chainSelector ? fuji!.chain : sepolia!.chain
    })
    after(async () => {
      for (const f of [sepolia, fuji]) {
        f?.chain.provider.destroy()
        await f?.instance.stop()
      }
    })

    /** A fresh token pair on legacy 2.0 burn-mint pools with a live legacy lane, both forks. */
    const legacyPair = async (n: number) => {
      const S = sepolia!
      const F = fuji!
      const [s, f] = [await side(S, SEPOLIA_POOL), await side(F, FUJI_POOL)]
      const [sToken, fToken] = [await s.newToken(n), await f.newToken(n)]
      const SEP = S.chain.network.chainSelector
      const FUJI = F.chain.network.chainSelector

      // ── the legacy fixture: a 2.0 BurnMintTokenPool per chain, registered, with a live lane ──
      const legacyOf = async (x: typeof s, chain: Fork, token: string) => {
        assert.equal(
          await mined(
            chain.provider,
            x.cct.acceptAdmin({ tokenAddress: token, address: x.router, wallet: x.wallet }),
          ),
          1,
        )
        const rmnProxy = String(
          await new Contract(
            x.router,
            ['function getArmProxy() view returns (address)'],
            chain.provider,
          ).getFunction('getArmProxy')(),
        )
        const pool = await deployed(
          chain.chain,
          chain.provider,
          x.cct.deployTokenPool({
            type: 'BurnMintTokenPool',
            token,
            localTokenDecimals: 18,
            rmnProxy,
            router: x.router,
            wallet: x.wallet,
          }),
        )
        for (const write of [
          x.cct.grantMintAndBurnRoles({
            tokenAddress: token,
            burnAndMinter: pool,
            wallet: x.wallet,
          }),
          x.cct.setPool({
            tokenAddress: token,
            poolAddress: pool,
            address: x.router,
            wallet: x.wallet,
          }),
        ])
          assert.equal(await mined(chain.provider, write), 1)
        return getAddress(pool)
      }
      const sLegacy = await legacyOf(s, S, sToken)
      const fLegacy = await legacyOf(f, F, fToken)
      for (const [x, chain, pool, remote, remoteToken, remotePool] of [
        [s, S, sLegacy, FUJI, fToken, fLegacy],
        [f, F, fLegacy, SEP, sToken, sLegacy],
      ] as const)
        assert.equal(
          await mined(
            chain.provider,
            x.cct.applyChainUpdates({
              poolAddress: pool,
              chainsToAdd: [
                {
                  remoteChainSelector: remote,
                  remoteTokenAddress: remoteToken,
                  remotePoolAddresses: [remotePool],
                  inboundRateLimiterConfig: off,
                  outboundRateLimiterConfig: off,
                },
              ],
              remoteChainSelectorsToRemove: [],
              wallet: x.wallet,
            }),
          ),
          1,
        )

      return { S, F, s, f, sToken, fToken, sLegacy, fLegacy, SEP, FUJI }
    }

    it('moves a live legacy lane to the multi-token pools in the switch order, phase by phase', async () => {
      const { S, F, s, f, sToken, fToken, sLegacy, fLegacy, SEP, FUJI } = await legacyPair(21)

      // ── the migration of each side ──
      const records: MigrateTokenPoolToMultiTokenPoolParams['records'] = {
        rateLimit: 'copy-legacy',
        fee: {
          inline: {
            finalityFeeUSDCents: 0,
            fastFinalityFeeUSDCents: 0,
            finalityTransferFeeBps: 0,
            fastFinalityTransferFeeBps: 0,
          },
        },
        destOverhead: { inline: { destGasOverhead: 300_000, destBytesOverhead: 32 } },
        security: 'copy-legacy',
      }
      const sParams: MigrateTokenPoolToMultiTokenPoolParams = {
        legacyPoolAddress: sLegacy,
        poolAddress: SEPOLIA_POOL,
        tokenAddress: sToken,
        registryAddress: s.router,
        remotes: [
          { remoteChainSelector: FUJI, remoteMultiTokenPool: FUJI_POOL, switchOrder: 'first' },
        ],
        records,
        foldLegacyThresholdCCVs: false,
        getChain,
      }
      const fParams: MigrateTokenPoolToMultiTokenPoolParams = {
        legacyPoolAddress: fLegacy,
        poolAddress: FUJI_POOL,
        tokenAddress: fToken,
        registryAddress: f.router,
        remotes: [
          { remoteChainSelector: SEP, remoteMultiTokenPool: SEPOLIA_POOL, switchOrder: 'second' },
        ],
        records,
        foldLegacyThresholdCCVs: false,
        getChain,
      }
      const migrate = (
        x: typeof s,
        chain: Fork,
        p: MigrateTokenPoolToMultiTokenPoolParams,
        from = {},
      ) =>
        settled(
          chain.provider,
          (r) => x.cct.migrateTokenPoolToMultiTokenPool({ ...p, ...r, wallet: x.wallet }),
          from,
        )
      const registryPool = async (x: typeof s, chain: Fork, token: string) =>
        getAddress((await chain.chain.getRegistryTokenConfig(x.tar, token)).tokenPool!)

      // 1. Sepolia, phase 1: records copied, the legacy pool trusts Fuji's MTTP; the switch waits for Fuji
      const s1 = await migrate(s, S, sParams)
      assert.match(s1.blockedBy?.reason ?? '', /does not trust this chain's multi-token pool/)
      assert.equal(await registryPool(s, S, sToken), sLegacy)
      // X9: in phase 1 the legacy pool still serves, so it keeps its mint and burn roles
      assert.equal(await s.cct.isMinter({ tokenAddress: sToken, account: sLegacy }), true)
      // 2. Fuji, phase 1: its switch waits for Sepolia (Sepolia switches first)
      const f1 = await migrate(f, F, fParams)
      assert.match(f1.blockedBy?.reason ?? '', /switches its registry first/)
      // 3. Sepolia switches (legacy send still on: Fuji is still legacy), unpauses, revokes the legacy roles
      const s2 = await migrate(s, S, sParams, {
        runId: s1.runId,
        landedStepIds: s1.steps.map((x) => x.id),
      })
      assert.equal(s2.blockedBy, undefined, s2.blockedBy?.reason ?? '')
      assert.equal(await registryPool(s, S, sToken), SEPOLIA_POOL)
      // X1: Sepolia switches first, so its lane never accepts legacy data from Fuji's multi-token pool
      const sFirst = await s.cct.getMultiTokenPoolLane({
        poolAddress: SEPOLIA_POOL,
        tokenAddress: sToken,
        remoteChainSelector: FUJI,
      })
      const sPools = new Map(
        sFirst.remotePools.map((p) => [getAddress(p.address), p.allowLegacyPoolData]),
      )
      assert.equal(
        sPools.get(FUJI_POOL),
        false,
        'the first switcher never takes legacy data from it',
      )
      assert.equal(sPools.get(fLegacy), true)
      // 4. Fuji switches second: long data out (overhead first), then the switch, check and unpause
      const f2 = await migrate(f, F, fParams, {
        runId: f1.runId,
        landedStepIds: f1.steps.map((x) => x.id),
      })
      assert.equal(await registryPool(f, F, fToken), FUJI_POOL)
      assert.match(f2.blockedBy?.reason ?? '', /legacy pool data|evm\.confirmLegacyDrained/)
      // 5. Sepolia, phase 3: its legacy send goes off
      const s3 = await migrate(s, S, sParams)
      assert.equal(s3.blockedBy, undefined, s3.blockedBy?.reason ?? '')
      const sLane = await s.cct.getMultiTokenPoolLane({
        poolAddress: SEPOLIA_POOL,
        tokenAddress: sToken,
        remoteChainSelector: FUJI,
      })
      assert.equal(sLane.poolDataFormat, 'long')
      // 6. Fuji, phase 3: once the legacy messages drained, Fuji stops accepting legacy data from Sepolia's MTTP
      const f3 = await migrate(f, F, { ...fParams, evm: { confirmLegacyDrained: [SEP] } })
      assert.equal(f3.blockedBy, undefined, f3.blockedBy?.reason ?? '')
      const fLane = await f.cct.getMultiTokenPoolLane({
        poolAddress: FUJI_POOL,
        tokenAddress: fToken,
        remoteChainSelector: SEP,
      })
      const pools = new Map(
        fLane.remotePools.map((p) => [getAddress(p.address), p.allowLegacyPoolData]),
      )
      assert.equal(pools.get(SEPOLIA_POOL), false, 'legacy receive from the Sepolia MTTP is off')
      assert.equal(pools.get(sLegacy), true, "the legacy pool's permission stays")
      // nothing left on either side
      const sDone = await s.cct.getMultiTokenPoolMigrationPlan({ ...sParams, sender: s.operator })
      assert.deepEqual(sDone.steps, [])
      const fDone = await f.cct.getMultiTokenPoolMigrationPlan({
        ...fParams,
        evm: { confirmLegacyDrained: [SEP] },
        sender: f.operator,
      })
      assert.deepEqual(fDone.steps, [])

      // B1 (E11 review): a re-plan after phase 3 whose remote read fails holds; it never plans the
      // lane back to legacy data, which the remote multi-token pool now refuses
      const failing: ChainGetter = async (selector) => {
        if (BigInt(selector) === FUJI) throw new Error('upstream RPC timeout')
        return getChain(selector)
      }
      const sAfter = await s.cct.getMultiTokenPoolMigrationPlan({
        ...sParams,
        getChain: failing,
        sender: s.operator,
      })
      assert.match(sAfter.blockedBy?.reason ?? '', /cannot be read/)
      for (const st of sAfter.steps)
        assert.ok(
          !JSON.stringify(st.inputs, (_k, v: unknown) =>
            typeof v === 'bigint' ? v.toString() : v,
          ).includes('"poolDataFormat":"legacy"'),
          `${st.id} plans legacy data`,
        )
      const stillLong = await s.cct.getMultiTokenPoolLane({
        poolAddress: SEPOLIA_POOL,
        tokenAddress: sToken,
        remoteChainSelector: FUJI,
      })
      assert.equal(stillLong.poolDataFormat, 'long')
    })

    it('B3 (E11 review): folds the threshold outbound first, holds the inbound fold until the drain is confirmed', async () => {
      const { S, F, s, f, sToken, sLegacy, fLegacy, SEP, FUJI } = await legacyPair(31)
      const X = '0x' + '7c'.repeat(20)
      const Y = '0x' + '7d'.repeat(20)
      const BASE_OUT = '0x' + '7e'.repeat(20)
      const BASE_IN = '0x' + '7f'.repeat(20)
      // the legacy pool's hooks: threshold CCVs outbound X and inbound Y above 1,000 tokens
      const hooks = await deployed(
        S.chain,
        S.provider,
        s.cct.deployAdvancedPoolHooks({
          authorizedCallers: [sLegacy],
          thresholdAmount: 1000n * 10n ** 18n,
          wallet: s.wallet,
        }),
      )
      for (const write of [
        s.cct.applyCCVConfigUpdates({
          advancedPoolHooks: hooks,
          ccvConfigArgs: [
            {
              remoteChainSelector: FUJI,
              outboundCCVs: [BASE_OUT],
              thresholdOutboundCCVs: [X],
              inboundCCVs: [BASE_IN],
              thresholdInboundCCVs: [Y],
            },
          ],
          wallet: s.wallet,
        }),
        s.cct.updateAdvancedPoolHooks({
          poolAddress: sLegacy,
          advancedPoolHooks: hooks,
          wallet: s.wallet,
        }),
      ])
        assert.equal(await mined(S.provider, write), 1)
      const ccvs = async () =>
        (await s.cct.getAllCCVConfigs({ advancedPoolHooks: hooks })).find(
          (c) => c.remoteChainSelector === FUJI,
        )!
      const params: MigrateTokenPoolToMultiTokenPoolParams = {
        legacyPoolAddress: sLegacy,
        poolAddress: SEPOLIA_POOL,
        tokenAddress: sToken,
        registryAddress: s.router,
        remotes: [
          { remoteChainSelector: FUJI, remoteMultiTokenPool: FUJI_POOL, switchOrder: 'first' },
        ],
        records: {
          rateLimit: 'copy-legacy',
          fee: {
            inline: {
              finalityFeeUSDCents: 0,
              fastFinalityFeeUSDCents: 0,
              finalityTransferFeeBps: 0,
              fastFinalityTransferFeeBps: 0,
            },
          },
          destOverhead: { inline: { destGasOverhead: 300_000, destBytesOverhead: 32 } },
          security: 'copy-legacy',
        },
        foldLegacyThresholdCCVs: true,
        getChain,
      }
      // 1. the outbound fold lands; the inbound lists and the threshold stay: in-flight messages from
      //    Fuji, which requested only its base CCVs, still release here
      const r1 = await settled(S.provider, (r) =>
        s.cct.migrateTokenPoolToMultiTokenPool({ ...params, ...r, wallet: s.wallet }),
      )
      assert.ok(opsOf(r1.steps).includes('applyCCVConfigUpdates'), opsOf(r1.steps).join())
      // S11: the inbound fold waits on Fuji, which (no hooks yet) requests no CCVs
      assert.match(r1.blockedBy?.reason ?? '', /requests no CCVs/)
      const mid = await ccvs()
      assert.deepEqual(
        mid.outboundCCVs.map((a) => getAddress(a)),
        [getAddress(BASE_OUT), getAddress(X)],
      )
      assert.deepEqual(
        mid.inboundCCVs.map((a) => getAddress(a)),
        [getAddress(BASE_IN)],
      )
      assert.deepEqual(
        mid.thresholdInboundCCVs.map((a) => getAddress(a)),
        [getAddress(Y)],
      )
      assert.equal(await s.cct.getThresholdAmount({ advancedPoolHooks: hooks }), 1000n * 10n ** 18n)
      // S11: Fuji's legacy pool has no hooks, so it requests no CCVs: the drain confirmation does
      //   not stand in for that read
      const held = await settled(S.provider, (r) =>
        s.cct.migrateTokenPoolToMultiTokenPool({
          ...params,
          evm: { confirmThresholdFoldDrained: [FUJI] },
          ...r,
          wallet: s.wallet,
        }),
      )
      assert.match(held.blockedBy?.reason ?? '', /requests no CCVs/)
      // N-B1 (Z1 on chain): Fuji's legacy pool gets hooks that still request its threshold CCV Z
      //   only above an amount: unfolded, so no attestation stands in for it
      const Z = '0x' + '7b'.repeat(20)
      const fHooks = await deployed(
        F.chain,
        F.provider,
        f.cct.deployAdvancedPoolHooks({
          authorizedCallers: [fLegacy],
          thresholdAmount: 1000n * 10n ** 18n,
          wallet: f.wallet,
        }),
      )
      const fuji = (outboundCCVs: string[], thresholdOutboundCCVs: string[]) =>
        f.cct.applyCCVConfigUpdates({
          advancedPoolHooks: fHooks,
          ccvConfigArgs: [
            {
              remoteChainSelector: SEP,
              outboundCCVs,
              thresholdOutboundCCVs,
              inboundCCVs: [BASE_IN],
              thresholdInboundCCVs: [],
            },
          ],
          wallet: f.wallet,
        })
      for (const write of [
        fuji([BASE_OUT], [Z]),
        f.cct.updateAdvancedPoolHooks({
          poolAddress: fLegacy,
          advancedPoolHooks: fHooks,
          wallet: f.wallet,
        }),
      ])
        assert.equal(await mined(F.provider, write), 1)
      const bothAttested = {
        confirmThresholdFoldDrained: [FUJI],
        confirmRemoteThresholdFolded: [FUJI],
      }
      const unfolded = await settled(S.provider, (r) =>
        s.cct.migrateTokenPoolToMultiTokenPool({
          ...params,
          evm: bothAttested,
          ...r,
          wallet: s.wallet,
        }),
      )
      assert.match(
        unfolded.blockedBy?.reason ?? '',
        /still requests the threshold CCVs.*only above/,
      )
      // Fuji folds Z into its base list: the hooks refuse Z in both lists, so the fold reads like a
      //   cleared threshold; the drain confirmation alone does not pass it
      assert.equal(await mined(F.provider, fuji([BASE_OUT, Z], [])), 1)
      const unproven = await settled(S.provider, (r) =>
        s.cct.migrateTokenPoolToMultiTokenPool({
          ...params,
          evm: { confirmThresholdFoldDrained: [FUJI] },
          ...r,
          wallet: s.wallet,
        }),
      )
      assert.match(
        unproven.blockedBy?.reason ?? '',
        /_assertNoDuplicatedBetweenLists.*evm\.confirmRemoteThresholdFolded/,
      )
      // 2. the fold attested and the drain confirmed: the inbound fold, then the threshold cleared
      await settled(S.provider, (r) =>
        s.cct.migrateTokenPoolToMultiTokenPool({
          ...params,
          evm: bothAttested,
          ...r,
          wallet: s.wallet,
        }),
      )
      const done = await ccvs()
      assert.deepEqual(
        done.inboundCCVs.map((a) => getAddress(a)),
        [getAddress(BASE_IN), getAddress(Y)],
      )
      assert.deepEqual(done.thresholdInboundCCVs, [])
      assert.equal(await s.cct.getThresholdAmount({ advancedPoolHooks: hooks }), 0n)
    })

    it('D10: reads the gas a remote legacy side budgets toward this chain, from its pool or its FeeQuoter', async () => {
      const { F, f, fToken, fLegacy, SEP, FUJI } = await legacyPair(41)
      const S = sepolia!
      const read = () =>
        readRemoteGasBudget(S.chain, getChain, {
          remoteChainSelector: FUJI,
          remoteToken: fToken,
          remotePool: fLegacy,
        })
      // no fee config on the pool: the FeeQuoter prices it
      const before = await read()
      assert.ok('gas' in before && before.source.startsWith('fee-quoter'), JSON.stringify(before))
      // the pool's enabled fee config takes over: 90,000 is what a legacy release needs, not this one
      assert.equal(
        await mined(
          F.provider,
          f.cct.applyTokenTransferFeeConfigUpdates({
            poolAddress: fLegacy,
            updates: [
              {
                remoteChainSelector: SEP,
                tokenTransferFeeConfig: {
                  destGasOverhead: 90_000,
                  destBytesOverhead: 32,
                  finalityFeeUSDCents: 0,
                  fastFinalityFeeUSDCents: 0,
                  finalityTransferFeeBps: 0,
                  fastFinalityTransferFeeBps: 0,
                  isEnabled: true,
                },
              },
            ],
            wallet: f.wallet,
          }),
        ),
        1,
      )
      assert.deepEqual(await read(), { gas: 90_000, source: 'pool' })
    })
  },
)
