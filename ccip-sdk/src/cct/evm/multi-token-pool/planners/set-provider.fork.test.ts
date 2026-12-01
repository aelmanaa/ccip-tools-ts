/**
 * `setMultiTokenPoolTokenDataProvider` on anvil forks of Sepolia and Fuji (A31): a fresh UID pair U2
 * from the live permissionless `UidTokenFactory`, onboarded on the sdk-a stack (same addresses on both
 * chains) with no provider and a 256 B overhead, then the A24 set flow (A = Sepolia, B = Fuji) and its
 * mirror removal through the planner. The sdk-a role holder is impersonated; nothing live is touched.
 *
 * Run: `with-private-rpcs.sh node --test src/cct/evm/multi-token-pool/planners/set-provider.fork.test.ts`.
 */

import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'

import { Contract, getAddress, id } from 'ethers'

import type { ChainGetter } from '../../../../chain.ts'
import { EVMTokenManager } from '../../index.ts'
import { mined } from '../../pool-config-manager/operations/fork.test.helpers.ts'
import { type Fork, fork, impersonate, opsOf, settled, skip } from './__tests__/fork-harness.ts'

/** The sdk-a stack (P3/P4 live fixture): the same addresses on Sepolia and Fuji. */
const POOL = '0x0Ca7c8ddFba890a4aC3398DB9E22FA11462D1589'
const UID_PROVIDER = '0x0872C3797B23038787ab640A68EdC9dEF73B9E54'
const UID_FACTORY = '0x93D440cdb530c840F9722C95cF0092cDb873Ac0E'
/** `mttp-sdk-live`: holds the sdk-a PCM roles on both chains. */
const OPERATOR = '0x778118D9f6071698eEfBe5a546292Fa55F195161'
const ROUTER = {
  sepolia: '0x0BF3dE8c5D3e8A2B34D2BEeB17ABfCeBaf363A59',
  fuji: '0xF694E193200268f9a4868e4Aa017A0118C9a8177',
}
const REGISTRY_MODULE = {
  sepolia: '0xa3c796d480638d7476792230da1E2ADa86e031b0',
  fuji: '0xefa93f3312840683893DbdeB3d53359b2d948F50',
}

describe(
  'setMultiTokenPoolTokenDataProvider (Sepolia and Fuji forks, A31)',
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

    it('sets a UID provider on both sides in the A24 order, then removes it in the mirror order', async () => {
      const S = sepolia!
      const F = fuji!
      const SEP = S.chain.network.chainSelector
      const FUJI = F.chain.network.chainSelector
      const side = async (f: Fork, name: 'sepolia' | 'fuji') => {
        const wallet = await impersonate(f.provider, OPERATOR)
        // a fresh UID pair (the UID is per run): the factory mints to the caller, who owns the token
        const uid = id(`A31-fork-U2-${Date.now()}`)
        const factory = new Contract(
          UID_FACTORY,
          [
            'function deploy(bytes32,string,string,uint8,uint256,uint256) returns (address)',
            'function tokenAddress(bytes32) view returns (address)',
          ],
          wallet,
        )
        return { f, name, wallet, cct: EVMTokenManager.fromChain(f.chain), factory, uid }
      }
      const [a, b] = [await side(S, 'sepolia'), await side(F, 'fuji')]
      // the same UID on both chains
      b.uid = a.uid
      for (const x of [a, b])
        assert.equal(
          (
            await (
              await x.factory.getFunction('deploy')(x.uid, 'A31 U2', 'A31U2', 18, 10n ** 21n, 1n)
            ).wait()
          )?.status,
          1,
        )
      const u2Of = async (x: typeof a) =>
        getAddress(String(await x.factory.getFunction('tokenAddress')(x.uid)))
      const aU2 = await u2Of(a)
      const bU2 = await u2Of(b)

      // ── U2 onboarded both ways with no provider, 256 B of overhead: a live two-way lane ──
      const onboard = (x: typeof a, token: string, remote: bigint, remoteToken: string) => ({
        poolAddress: POOL,
        registryAddress: ROUTER[x.name],
        tokens: [
          {
            tokenAddress: token,
            policy: 'p4',
            remoteTokens: [
              {
                remoteChainSelector: remote,
                remoteTokenAddress: remoteToken,
                remoteTokenDecimals: 18,
              },
            ],
            evm: {
              lockOrBurnFlavor: 'burn' as const,
              allowedFinality: { finalityDepth: 5 },
              lockOrBurnAddress: null,
              additionalPoolDataProvider: null,
              registryModule: REGISTRY_MODULE[x.name],
              chains: [
                {
                  remoteChainSelector: remote,
                  destOverheadConfig: { destGasOverhead: 200_000, destBytesOverhead: 256 },
                },
              ],
            },
          },
        ],
        unpause: true,
        getChain,
      })
      const runs = new Map<string, { runId: string; landedStepIds: string[] }>()
      const onboardRun = async (
        x: typeof a,
        token: string,
        remote: bigint,
        remoteToken: string,
      ) => {
        const from = runs.get(x.name)
        const r = await settled(
          x.f.provider,
          (resume) =>
            x.cct.onboardMultiTokenPoolTokens({
              ...onboard(x, token, remote, remoteToken),
              ...resume,
              wallet: x.wallet,
            }),
          from ?? {},
        )
        runs.set(x.name, {
          runId: r.runId,
          landedStepIds: [...(from?.landedStepIds ?? []), ...r.steps.map((s) => s.id)],
        })
        return r
      }
      // each side waits for the other's pool (NO_REMOTE_POOL), then lifts its own pause
      for (let round = 0; round < 3; round++) {
        const ra = await onboardRun(a, aU2, FUJI, bU2)
        const rb = await onboardRun(b, bU2, SEP, aU2)
        if (!ra.blockedBy && !rb.blockedBy) break
        assert.ok(round < 2, `${ra.blockedBy?.reason ?? ''} | ${rb.blockedBy?.reason ?? ''}`)
      }
      const check = async (x: typeof a, token: string, remote: bigint) =>
        (
          await x.cct.checkMultiTokenPoolLane({
            poolAddress: POOL,
            tokenAddress: token,
            remoteChainSelector: remote,
            getChain,
          })
        ).findings.filter((f) => f.severity === 'error')
      assert.deepEqual(await check(a, aU2, FUJI), [])
      assert.deepEqual(await check(b, bU2, SEP), [])

      const provider = (x: typeof a, token: string) =>
        x.cct
          .getMultiTokenPoolTokenProfiles({ poolAddress: POOL, tokenAddresses: [token] })
          .then((p) => p[0]!.additionalPoolDataProvider)
      const set = (
        x: typeof a,
        token: string,
        remote: bigint,
        p: string | null,
        o: { drained?: boolean; resume?: { runId?: string; landedStepIds?: string[] } } = {},
      ) =>
        settled(
          x.f.provider,
          (resume) =>
            x.cct.setMultiTokenPoolTokenDataProvider({
              poolAddress: POOL,
              tokenAddress: token,
              provider: p,
              getChain,
              ...(o.drained && {
                evm: {
                  confirmInFlightDrained: [{ tokenAddress: token, remoteChainSelector: remote }],
                },
              }),
              ...resume,
              wallet: x.wallet,
            }),
          o.resume ?? {},
        )
      const pauseOutbound = (x: typeof a, token: string, op: 'pause' | 'unpause') =>
        mined(
          x.f.provider,
          x.cct[op === 'pause' ? 'pauseMultiTokenPoolTokens' : 'unpauseMultiTokenPoolTokens']({
            poolAddress: POOL,
            tokenAddresses: [token],
            direction: 'outbound',
            getChain,
            wallet: x.wallet,
          }),
        )

      // ── the set flow, A = Sepolia, B = Fuji ──
      // 1. A's run: A's new provider would refuse B's empty data, and B still sends: blocked
      const a1 = await set(a, aU2, FUJI, UID_PROVIDER, { drained: true })
      assert.match(a1.blockedBy?.reason ?? '', /stopped/)
      assert.equal(await provider(a, aU2), null)
      // and without the drain it names the drain too
      const a1b = await a.cct.getMultiTokenPoolDataProviderPlan({
        poolAddress: POOL,
        tokenAddress: aU2,
        provider: UID_PROVIDER,
        getChain,
        sender: OPERATOR,
      })
      assert.match(a1b.blockedBy?.reason ?? '', /evm\.confirmInFlightDrained/)
      // 2. B pauses its outbound (drained: a fork has no messages in flight)
      assert.equal(await pauseOutbound(b, bU2, 'pause'), 1)
      // 3. A sets, its inbound mismatch confirmed while B is stopped; the lane stays paused (B's side)
      const a2 = await set(a, aU2, FUJI, UID_PROVIDER, { drained: true })
      assert.equal(a2.blockedBy, undefined, a2.blockedBy?.reason ?? '')
      assert.ok(opsOf(a2.steps).includes('applyMultiTokenPoolTokenProfileUpdates'))
      assert.equal(await provider(a, aU2), getAddress(UID_PROVIDER))
      assert.ok(
        a2.findings.some((f) => f.check === 'UID_MISMATCH' && /stays paused/.test(f.reason)),
      )
      // the strict lane check still refuses A's lane: B sends no UID yet
      assert.ok((await check(a, aU2, FUJI)).some((f) => f.check === 'UID_MISMATCH'))
      // 4. B's run: no mismatch (A already sends UID data); the drain covers A's older messages
      const b1 = await set(b, bU2, SEP, UID_PROVIDER, { drained: true })
      assert.equal(await provider(b, bU2), getAddress(UID_PROVIDER))
      // B's pause is not this run's: never lifted by it
      assert.match(b1.blockedBy?.reason ?? '', /by no pause this call knows of/)
      // 5. B's pause lifts (the unpause op's guard judges the lane live), then both lanes check clean
      assert.equal(await pauseOutbound(b, bU2, 'unpause'), 1)
      assert.deepEqual(await check(a, aU2, FUJI), [])
      assert.deepEqual(await check(b, bU2, SEP), [])

      // ── the mirror removal: the receiver of the other's data first (B), then A ──
      // 1. B removes: A would refuse B's empty data, so B's run pauses B's outbound, sets, and
      //    blocks at the strict check, naming A's own run
      const r1 = await set(b, bU2, SEP, null, { drained: true })
      assert.deepEqual(opsOf(r1.steps).slice(0, 2), [
        'pauseMultiTokenPoolTokens',
        'applyMultiTokenPoolTokenProfileUpdates',
      ])
      assert.equal(await provider(b, bU2), null)
      assert.match(
        r1.blockedBy?.reason ?? '',
        /UID_MISMATCH.*setMultiTokenPoolTokenDataProvider on its chain/s,
      )
      // 2. A removes: nothing refuses it now
      const r2 = await set(a, aU2, FUJI, null, { drained: true })
      assert.equal(r2.blockedBy, undefined, r2.blockedBy?.reason ?? '')
      assert.equal(await provider(a, aU2), null)
      // 3. B's run resumes: the check passes clean, and it lifts its own pause
      const r3 = await set(b, bU2, SEP, null, {
        drained: true,
        resume: { runId: r1.runId, landedStepIds: r1.steps.map((s) => s.id) },
      })
      assert.equal(r3.blockedBy, undefined, r3.blockedBy?.reason ?? '')
      assert.ok(opsOf(r3.steps).includes('unpauseMultiTokenPoolTokens'))
      assert.deepEqual(await check(a, aU2, FUJI), [])
      assert.deepEqual(await check(b, bU2, SEP), [])
    })
  },
)
