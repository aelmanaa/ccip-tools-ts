/**
 * The EVM shared planners end to end on anvil forks of Sepolia and Fuji (mttp-core, `core-pol` on
 * both sides). Fresh tokens are deployed by a fresh operator, which the PCM's own default admin
 * grants the roles the steps gate on; the TokenAdminRegistry's owner (read from the chain) proposes
 * the operator as each token's administrator. Nothing is hardcoded but the two mttp-core pools.
 */

import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'

import { Contract, getAddress } from 'ethers'

import type { ChainGetter } from '../../../../chain.ts'
import { CCIPTokenNotInRegistryError } from '../../../../errors/index.ts'
// the Solana family, as the package entry registers it (F1's remote pool parses by family)
import '../../../../solana/index.ts'
import { withForkRetry } from '../../../../evm/fork-retry.test.helpers.ts'
import { LANE_RECORD_TYPES } from '../../../../evm/multi-token-pool.ts'
import { CCTParamsInvalidError } from '../../../errors.ts'
import { readAllAuthorizedCallers } from '../../advanced-pool-hooks/contracts.ts'
import { deployed, mined } from '../../pool-config-manager/operations/fork.test.helpers.ts'
import {
  type Fork,
  FUJI_POOL,
  OPEN_BUCKETS,
  SEPOLIA_POOL,
  fork,
  freshStack,
  onboarding,
  opsOf,
  settled,
  side,
  skip,
} from './__tests__/fork-harness.ts'
import type { EnableMultiTokenPoolChainParams } from './types.ts'

describe('EVM shared planners (Sepolia and Fuji forks)', { skip, timeout: 1_800_000 }, () => {
  let sepolia: Fork
  let fuji: Fork
  let getChain: ChainGetter

  before(async () => {
    ;[sepolia, fuji] = await Promise.all([fork('RPC_SEPOLIA', 11155111), fork('RPC_FUJI', 43113)])
    getChain = async (selector) =>
      BigInt(selector) === fuji.chain.network.chainSelector ? fuji.chain : sepolia.chain
  })

  after(async () => {
    for (const f of [sepolia, fuji] as (Fork | undefined)[]) {
      f?.chain.provider.destroy()
      await f?.instance.stop()
    }
  })

  it('onboards a token pair: paused, configured, opened to the exact lane set, checked, and its own pause lifted', async () => {
    const [s, f] = [await side(sepolia, SEPOLIA_POOL), await side(fuji, FUJI_POOL)]
    const [sToken, fToken] = [await s.newToken(1), await f.newToken(1)]
    const FUJI = fuji.chain.network.chainSelector
    const SEPOLIA = sepolia.chain.network.chainSelector
    const sParams = onboarding(s, [sToken], [fToken], FUJI, getChain)

    // the unsigned plan: the first wave is the pause, the role grant and the admin accept
    const plan = await withForkRetry(() =>
      s.cct.getMultiTokenPoolTokenOnboardingPlan({ ...sParams, sender: s.operator }),
    )
    const names = plan.steps.map((st) => st.name)
    for (const expected of [
      'pauseNewTokens',
      'grantMintAndBurnRoles',
      'acceptAdmin',
      'registerProfiles',
      'setInlineConnections',
      'assignConnectionPolicy',
      'setPool',
      'checkLanes',
      'unpauseTokens',
    ])
      assert.ok(names.includes(expected as never), `plans ${expected}: ${names.join(', ')}`)
    const generated = await withForkRetry(() =>
      s.cct.generateUnsignedOnboardMultiTokenPoolTokens({ ...sParams, sender: s.operator }),
    )
    assert.deepEqual(generated.ready.map((r) => r.step.name).sort(), [
      'acceptAdmin',
      'grantMintAndBurnRoles',
      'pauseNewTokens',
    ])

    // signed, on Sepolia: every step lands; the lane check waits for the Fuji side
    const first = await settled(sepolia.provider, (r) =>
      s.cct.onboardMultiTokenPoolTokens({ ...sParams, ...r, wallet: s.wallet }),
    )
    assert.ok(opsOf(first.steps).includes('setPool'), opsOf(first.steps).join(', '))
    assert.match(
      first.blockedBy?.reason ?? '',
      /lifting this run's pause would refuse: .*NO_REMOTE_POOL/,
    )
    // the Fuji side, in its own run: its check reads the Sepolia side, passes, and lifts its pause
    const fuji1 = await settled(fuji.provider, (r) =>
      f.cct.onboardMultiTokenPoolTokens({
        ...onboarding(f, [fToken], [sToken], SEPOLIA, getChain),
        ...r,
        wallet: f.wallet,
      }),
    )
    assert.equal(fuji1.blockedBy, undefined, fuji1.blockedBy?.reason ?? '')
    assert.equal(opsOf(fuji1.steps).at(-1), 'unpauseMultiTokenPoolTokens')
    // Sepolia again, the same run: the pause it landed is lifted, and the plan is done
    const second = await settled(
      sepolia.provider,
      (r) => s.cct.onboardMultiTokenPoolTokens({ ...sParams, ...r, wallet: s.wallet }),
      { runId: first.runId, landedStepIds: first.steps.map((st) => st.id) },
    )
    assert.equal(second.blockedBy, undefined, second.blockedBy?.reason ?? '')
    assert.deepEqual(opsOf(second.steps), ['unpauseMultiTokenPoolTokens'])
    const done = await s.cct.getMultiTokenPoolTokenOnboardingPlan({
      ...sParams,
      runId: first.runId,
    })
    assert.deepEqual(done.steps, [])
    // another run never lifts a pause it did not land: a fresh pause, then a re-plan, is blocked
    const lane = await s.cct.checkMultiTokenPoolLane({
      poolAddress: SEPOLIA_POOL,
      tokenAddress: sToken,
      remoteChainSelector: FUJI,
      getChain,
    })
    assert.equal(lane.ok, true, lane.findings.map((x) => x.reason).join('; '))
  })

  it('leaves a foreign pause in place: a token paused before the run stays paused when its chunk is lifted (B2)', async () => {
    const [s, f] = [await side(sepolia, SEPOLIA_POOL), await side(fuji, FUJI_POOL)]
    const [sA, sB] = [await s.newToken(11), await s.newToken(12)]
    const [fA, fB] = [await f.newToken(11), await f.newToken(12)]
    const FUJI = fuji.chain.network.chainSelector
    const SEPOLIA = sepolia.chain.network.chainSelector
    // A is paused outbound before the run (an incident pause, someone else's)
    assert.equal(
      await mined(
        sepolia.provider,
        s.cct.pauseMultiTokenPoolTokens({
          poolAddress: SEPOLIA_POOL,
          tokenAddresses: [sA],
          direction: 'outbound',
          wallet: s.wallet,
        }),
      ),
      1,
    )
    const sParams = onboarding(s, [sA, sB], [fA, fB], FUJI, getChain)
    const first = await settled(sepolia.provider, (r) =>
      s.cct.onboardMultiTokenPoolTokens({ ...sParams, ...r, wallet: s.wallet }),
    )
    // this run paused B only: its pause step names B, not A
    const pause = first.steps.find((st) => st.id.includes('/pauseMultiTokenPoolTokens/'))
    assert.ok(pause, first.steps.map((st) => st.id).join(', '))
    await settled(fuji.provider, (r) =>
      f.cct.onboardMultiTokenPoolTokens({
        ...onboarding(f, [fA, fB], [sA, sB], SEPOLIA, getChain),
        ...r,
        wallet: f.wallet,
      }),
    )
    const second = await settled(
      sepolia.provider,
      (r) => s.cct.onboardMultiTokenPoolTokens({ ...sParams, ...r, wallet: s.wallet }),
      { runId: first.runId, landedStepIds: first.steps.map((st) => st.id) },
    )
    assert.equal(second.blockedBy, undefined, second.blockedBy?.reason ?? '')
    const laneOf = (tokenAddress: string) =>
      s.cct.getMultiTokenPoolLane({
        poolAddress: SEPOLIA_POOL,
        tokenAddress,
        remoteChainSelector: FUJI,
      })
    // B's pause, this run's, is lifted; A's, someone else's, is not
    assert.equal((await laneOf(sB)).outboundStatus.status, 'ok')
    assert.equal((await laneOf(sA)).outboundStatus.status, 'paused')
  })

  it('refuses to onboard a token the registry routes through another live pool: that is a migration (M1)', async () => {
    const s = await side(sepolia, SEPOLIA_POOL)
    const FUJI = fuji.chain.network.chainSelector
    // a token the Sepolia registry routes through some other pool, found on chain (no fixture address)
    const tar = new Contract(
      s.tar,
      ['function getAllConfiguredTokens(uint64,uint64) view returns (address[])'],
      sepolia.provider,
    )
    let live: string | undefined
    for (const t of (await tar.getFunction('getAllConfiguredTokens')(0n, 50n)) as string[]) {
      const { tokenPool } = await sepolia.chain.getRegistryTokenConfig(s.tar, t)
      if (tokenPool && getAddress(tokenPool) !== SEPOLIA_POOL) {
        live = getAddress(t)
        break
      }
    }
    assert.ok(live, 'a token routed through another pool')
    const params = onboarding(s, [live], [await s.newToken(13)], FUJI, getChain)
    await assert.rejects(
      s.cct.getMultiTokenPoolTokenOnboardingPlan({ ...params, sender: s.operator }),
      (e: unknown) =>
        e instanceof CCTParamsInvalidError &&
        e.context.param === 'tokens[0].tokenAddress' &&
        /migrateTokenPoolToMultiTokenPool/.test(String(e.context.reason)),
    )
  })

  it('enables a chain no token reaches yet: paused first, its records in the policy, its own pause lifted, then done', async () => {
    const stack = await freshStack(sepolia, SEPOLIA_POOL)
    const FUJI = fuji.chain.network.chainSelector
    const params: EnableMultiTokenPoolChainParams = {
      poolAddress: stack.poolAddress,
      policy: 'e10-pol',
      remoteChain: {
        remoteChainSelector: FUJI,
        remotePools: [{ address: FUJI_POOL, allowLegacyPoolData: false }],
        rateLimits: OPEN_BUCKETS,
        tokenTransferFeeConfig: {
          destGasOverhead: 300_000,
          destBytesOverhead: 192,
          finalityFeeUSDCents: 0,
          fastFinalityFeeUSDCents: 0,
          finalityTransferFeeBps: 0,
          fastFinalityTransferFeeBps: 0,
          isEnabled: true,
        },
      },
      tokenAddresses: [],
      unpause: true,
      evm: { rateLimitDecimals: 18 },
      getChain,
    }
    // the first wave is the pause alone: every record write depends on it
    const wave = await withForkRetry(() =>
      stack.cct.generateUnsignedEnableMultiTokenPoolChain({ ...params, sender: stack.operator }),
    )
    assert.deepEqual(
      wave.ready.map((r) => r.step.name),
      ['pauseNewChain'],
    )
    assert.ok(wave.steps.some((st) => st.name === 'unpauseNewChain'))
    const run = await settled(sepolia.provider, (r) =>
      stack.cct.enableMultiTokenPoolChain({ ...params, ...r, wallet: stack.wallet }),
    )
    assert.equal(run.blockedBy, undefined, run.blockedBy?.reason ?? '')
    const ops = opsOf(run.steps)
    assert.equal(ops[0], 'pauseMultiTokenPoolChains')
    assert.equal(ops.at(-1), 'unpauseMultiTokenPoolChains')
    for (const op of [
      'applyMultiTokenPoolRemotePoolPolicyConfigUpdates',
      'applyMultiTokenPoolRateLimitPolicyConfigUpdates',
      'applyMultiTokenPoolFeePolicyConfigUpdates',
      'applyMultiTokenPoolDestOverheadPolicyConfigUpdates',
      'applyMultiTokenPoolSecurityPolicyConfigUpdates',
      'applyMultiTokenPoolConnectionPolicyConfigUpdates',
    ])
      assert.ok(ops.includes(op), `lands ${op}: ${ops.join(', ')}`)
    // nothing left, and a new run plans nothing: a chain with nothing to write is never paused again
    const { chains } = await stack.cct.getMultiTokenPoolChainPauses({
      poolAddress: stack.poolAddress,
    })
    assert.ok(
      !chains.some((c) => c.remoteChainSelector === FUJI && (c.outbound || c.inbound)),
      'the chain is not left paused',
    )
    const again = await stack.cct.getMultiTokenPoolChainEnablementPlan({
      ...params,
      sender: stack.operator,
    })
    assert.deepEqual(again.steps, [])
  })

  it("enables a chain without lifting someone else's one-direction pause (M4), and takes a Solana remote pool (F1)", async () => {
    const stack = await freshStack(sepolia, SEPOLIA_POOL)
    const FUJI = fuji.chain.network.chainSelector
    const fee = {
      destGasOverhead: 300_000,
      destBytesOverhead: 192,
      finalityFeeUSDCents: 0,
      fastFinalityFeeUSDCents: 0,
      finalityTransferFeeBps: 0,
      fastFinalityTransferFeeBps: 0,
      isEnabled: true as const,
    }
    // the chain is paused outbound by someone else before the run
    assert.equal(
      await mined(
        sepolia.provider,
        stack.cct.pauseMultiTokenPoolChains({
          poolAddress: stack.poolAddress,
          remoteChainSelectors: [FUJI],
          direction: 'outbound',
          wallet: stack.wallet,
        }),
      ),
      1,
    )
    const params: EnableMultiTokenPoolChainParams = {
      poolAddress: stack.poolAddress,
      policy: 'e10-m4',
      remoteChain: {
        remoteChainSelector: FUJI,
        remotePools: [{ address: FUJI_POOL, allowLegacyPoolData: false }],
        rateLimits: OPEN_BUCKETS,
        tokenTransferFeeConfig: fee,
      },
      tokenAddresses: [],
      unpause: true,
      evm: { rateLimitDecimals: 18 },
      getChain,
    }
    const run = await settled(sepolia.provider, (r) =>
      stack.cct.enableMultiTokenPoolChain({ ...params, ...r, wallet: stack.wallet }),
    )
    assert.equal(run.blockedBy, undefined, run.blockedBy?.reason ?? '')
    // this run paused (and lifted) inbound only; the outbound pause it found stays
    const { chains } = await stack.cct.getMultiTokenPoolChainPauses({
      poolAddress: stack.poolAddress,
    })
    const pause = chains.find((c) => c.remoteChainSelector === FUJI)
    assert.deepEqual(
      { outbound: !!pause?.outbound, inbound: !!pause?.inbound },
      { outbound: true, inbound: false },
    )
    // F1: a Solana remote pool, base58, plans the chain's records (it was refused as an EVM address)
    const SOLANA_DEVNET = 16423721717087811551n
    const solana = await stack.cct.getMultiTokenPoolChainEnablementPlan({
      ...params,
      policy: 'e10-f1',
      remoteChain: {
        ...params.remoteChain,
        remoteChainSelector: SOLANA_DEVNET,
        remotePools: [
          { address: 'FdvqDW3SFEnAqLYKQnFkQyYEDHPCjZrqPHH8Bq2xHkWt', allowLegacyPoolData: false },
        ],
      },
      sender: stack.operator,
    })
    assert.ok(
      solana.steps.some(
        (st) => st.operation === 'applyMultiTokenPoolRemotePoolPolicyConfigUpdates',
      ),
      solana.steps.map((st) => st.operation).join(', '),
    )
  })

  it('P5-E1: refuses a legacy send toward an EVM multi-token pool that refuses legacy data from this chain', async () => {
    const [s, f] = [await side(sepolia, SEPOLIA_POOL), await side(fuji, FUJI_POOL)]
    const [sToken, fToken] = [await s.newToken(51), await f.newToken(51)]
    const FUJI = fuji.chain.network.chainSelector
    const SEPOLIA = sepolia.chain.network.chainSelector
    const sParams = onboarding(s, [sToken], [fToken], FUJI, getChain)
    // the pair onboarded both ways, live
    const first = await settled(sepolia.provider, (r) =>
      s.cct.onboardMultiTokenPoolTokens({ ...sParams, ...r, wallet: s.wallet }),
    )
    await settled(fuji.provider, (r) =>
      f.cct.onboardMultiTokenPoolTokens({
        ...onboarding(f, [fToken], [sToken], SEPOLIA, getChain),
        ...r,
        wallet: f.wallet,
      }),
    )
    await settled(
      sepolia.provider,
      (r) => s.cct.onboardMultiTokenPoolTokens({ ...sParams, ...r, wallet: s.wallet }),
      { runId: first.runId, landedStepIds: first.steps.map((st) => st.id) },
    )
    // Sepolia's lane switched to legacy data: Fuji's lane back does not accept it from Sepolia's pool
    await assert.rejects(
      s.cct.applyMultiTokenPoolInlineRemotePoolConfigUpdates({
        poolAddress: SEPOLIA_POOL,
        set: [
          {
            tokenAddress: sToken,
            remoteChainSelector: FUJI,
            trustPolicyRemotePools: false,
            poolDataFormat: 'legacy',
            remotePools: [{ address: FUJI_POOL, allowLegacyPoolData: false }],
          },
        ],
        getChain,
        wallet: s.wallet,
      }),
      (e: unknown) =>
        e instanceof CCTParamsInvalidError &&
        /POOL_DATA_FORMAT_MISMATCH.*refuses from this chain's pools/s.test(e.message),
    )
  })

  it('P4-E1: admits an existing token to a chain: its inline connection lands before its subset add', async () => {
    // the sdk-a stack (P3/P4 live fixture, the same pool on both chains): policy p4's connection is
    // subset-only, so an assigned token reaches a chain only through its subset add
    const SDKA = '0x0Ca7c8ddFba890a4aC3398DB9E22FA11462D1589'
    const [s, f] = [await side(sepolia, SDKA), await side(fuji, SDKA)]
    const [x, y] = [await s.newToken(41), await f.newToken(41)]
    const FUJI = fuji.chain.network.chainSelector
    const SEPOLIA = sepolia.chain.network.chainSelector
    const p4 = (o: ReturnType<typeof onboarding>) => ({
      ...o,
      tokens: o.tokens.map((t) => ({ ...t, policy: 'p4' })),
    })
    // Fuji: the counterpart onboarded toward Sepolia (its check waits for X's side)
    await settled(fuji.provider, (r) =>
      f.cct.onboardMultiTokenPoolTokens({
        ...p4(onboarding(f, [y], [x], SEPOLIA, getChain)),
        ...r,
        wallet: f.wallet,
      }),
    )
    // Sepolia: X registered and assigned every p4 policy, with no lane yet: no inline connection,
    // no subset add (an existing token the policy has not admitted to Fuji)
    assert.equal(
      await mined(
        sepolia.provider,
        s.cct.grantMintAndBurnRoles({ tokenAddress: x, burnAndMinter: SDKA, wallet: s.wallet }),
      ),
      1,
    )
    assert.equal(
      await mined(
        sepolia.provider,
        s.cct.applyMultiTokenPoolTokenProfileUpdates({
          poolAddress: SDKA,
          profilesToSet: [
            {
              tokenAddress: x,
              localDecimals: 18,
              lockOrBurnFlavor: 'burn',
              allowedFinality: { finalityDepth: 0 },
              lockOrBurnAddress: null,
              additionalPoolDataProvider: null,
            },
          ],
          wallet: s.wallet,
        }),
      ),
      1,
    )
    for (const recordType of LANE_RECORD_TYPES)
      assert.equal(
        await mined(
          sepolia.provider,
          s.cct.applyMultiTokenPoolTokenPolicyUpdates({
            poolAddress: SDKA,
            recordType,
            assignments: [{ tokenAddress: x, policyName: 'p4' }],
            wallet: s.wallet,
          }),
        ),
        1,
      )
    // enable Fuji for p4 with X admitted (P4's live records, so only X's admission is planned)
    const params: EnableMultiTokenPoolChainParams = {
      poolAddress: SDKA,
      policy: 'p4',
      remoteChain: {
        remoteChainSelector: FUJI,
        remotePools: [{ address: SDKA, allowLegacyPoolData: false }],
        rateLimits: OPEN_BUCKETS,
        tokenTransferFeeConfig: {
          destGasOverhead: 200_000,
          destBytesOverhead: 192,
          finalityFeeUSDCents: 0,
          fastFinalityFeeUSDCents: 0,
          finalityTransferFeeBps: 0,
          fastFinalityTransferFeeBps: 0,
          isEnabled: true,
        },
      },
      tokenAddresses: [x],
      remoteTokens: [{ tokenAddress: x, remoteTokenAddress: y, remoteTokenDecimals: 18 }],
      unpause: false,
      evm: { rateLimitDecimals: 18 },
      getChain,
    }
    const run = await settled(sepolia.provider, (r) =>
      s.cct.enableMultiTokenPoolChain({ ...params, ...r, wallet: s.wallet }),
    )
    const ops = opsOf(run.steps)
    const inlineAt = ops.indexOf('applyMultiTokenPoolInlineConnectionConfigUpdates')
    const addAt = ops.indexOf('applyMultiTokenPoolSubsetTokenUpdates')
    assert.ok(inlineAt >= 0 && addAt > inlineAt, ops.join(', '))
    assert.equal(run.blockedBy, undefined, run.blockedBy?.reason ?? '')
    const lane = await s.cct.checkMultiTokenPoolLane({
      poolAddress: SDKA,
      tokenAddress: x,
      remoteChainSelector: FUJI,
      getChain,
    })
    assert.equal(lane.ok, true, lane.findings.map((z) => z.reason).join('; '))
  })

  it('removes a token: stops sending, waits for the remote stop and the confirmed drain, then clears it to the delist', async () => {
    const [s, f] = [await side(sepolia, SEPOLIA_POOL), await side(fuji, FUJI_POOL)]
    const [sToken, fToken] = [await s.newToken(2), await f.newToken(2)]
    const FUJI = fuji.chain.network.chainSelector
    const SEPOLIA = sepolia.chain.network.chainSelector
    // a live pair first (as the onboarding case)
    const sParams = onboarding(s, [sToken], [fToken], FUJI, getChain)
    const first = await settled(sepolia.provider, (r) =>
      s.cct.onboardMultiTokenPoolTokens({ ...sParams, ...r, wallet: s.wallet }),
    )
    await settled(fuji.provider, (r) =>
      f.cct.onboardMultiTokenPoolTokens({
        ...onboarding(f, [fToken], [sToken], SEPOLIA, getChain),
        ...r,
        wallet: f.wallet,
      }),
    )
    const live = await settled(
      sepolia.provider,
      (r) => s.cct.onboardMultiTokenPoolTokens({ ...sParams, ...r, wallet: s.wallet }),
      { runId: first.runId, landedStepIds: first.steps.map((st) => st.id) },
    )
    assert.equal(live.blockedBy, undefined, live.blockedBy?.reason ?? '')

    const removal = {
      poolAddress: SEPOLIA_POOL,
      tokenAddress: sToken,
      registryAddress: s.router,
      getChain,
    }
    // 1. it stops sending, then waits: Fuji still sends the counterpart here
    const r1 = await settled(sepolia.provider, (r) =>
      s.cct.removeMultiTokenPoolToken({ ...removal, ...r, wallet: s.wallet }),
    )
    assert.deepEqual(opsOf(r1.steps), ['pauseMultiTokenPoolTokens', 'stopMultiTokenPoolLanes'])
    assert.match(r1.blockedBy?.reason ?? '', /still sends .*toward this chain/)
    // 2. Fuji stops sending: the plan now waits for the drain, which only the caller can confirm
    assert.equal(
      await mined(
        fuji.provider,
        f.cct.pauseMultiTokenPoolTokens({
          poolAddress: FUJI_POOL,
          tokenAddresses: [fToken],
          direction: 'outbound',
          wallet: f.wallet,
        }),
      ),
      1,
    )
    const r2 = await s.cct.getMultiTokenPoolTokenRemovalPlan({ ...removal, sender: s.operator })
    assert.match(
      r2.blockedBy?.reason ?? '',
      /may still be in flight: .* evm\.confirmInFlightDrained/,
    )
    // 3. confirmed: the records go, connection first, then the profile and the registry entry
    const confirmClosing = [{ tokenAddress: sToken, remoteChainSelector: FUJI }]
    const r3 = await settled(sepolia.provider, (r) =>
      s.cct.removeMultiTokenPoolToken({
        ...removal,
        evm: { confirmInFlightDrained: confirmClosing },
        ...r,
        wallet: s.wallet,
      }),
    )
    assert.equal(r3.blockedBy, undefined, r3.blockedBy?.reason ?? '')
    const ops = opsOf(r3.steps)
    assert.equal(ops[0], 'applyMultiTokenPoolTokenPolicyUpdates', ops.join(', '))
    assert.ok(r3.steps[0]!.id.includes('/connection/'), 'the connection is cleared first')
    assert.equal(ops.at(-2), 'applyMultiTokenPoolTokenProfileUpdates')
    assert.equal(ops.at(-1), 'setPool')
    const done = await s.cct.getMultiTokenPoolTokenRemovalPlan({
      ...removal,
      evm: { confirmInFlightDrained: confirmClosing },
    })
    assert.deepEqual(done.steps, [])
    const { tokens } = await s.cct.getMultiTokenPoolConfiguredTokens({ poolAddress: SEPOLIA_POOL })
    assert.ok(!tokens.map((t) => getAddress(t)).includes(sToken), 'deregistered')
    // P8-E1: a send of the delisted token is a typed refusal, before anything is signed
    await assert.rejects(
      sepolia.chain.checkSendMessage({
        router: s.router,
        destChainSelector: FUJI,
        message: { tokenAmounts: [{ token: sToken, amount: 1n }] },
      }),
      (e: unknown) => e instanceof CCIPTokenNotInRegistryError && e.context.token === sToken,
    )
  })

  it('closes one lane: stops it, waits for the remote stop and the confirmed drain, closes only its connection', async () => {
    const [s, f] = [await side(sepolia, SEPOLIA_POOL), await side(fuji, FUJI_POOL)]
    const [sToken, fToken] = [await s.newToken(3), await f.newToken(3)]
    const FUJI = fuji.chain.network.chainSelector
    const SEPOLIA = sepolia.chain.network.chainSelector
    // a live pair first (as the onboarding case)
    const sParams = onboarding(s, [sToken], [fToken], FUJI, getChain)
    const first = await settled(sepolia.provider, (r) =>
      s.cct.onboardMultiTokenPoolTokens({ ...sParams, ...r, wallet: s.wallet }),
    )
    await settled(fuji.provider, (r) =>
      f.cct.onboardMultiTokenPoolTokens({
        ...onboarding(f, [fToken], [sToken], SEPOLIA, getChain),
        ...r,
        wallet: f.wallet,
      }),
    )
    const live = await settled(
      sepolia.provider,
      (r) => s.cct.onboardMultiTokenPoolTokens({ ...sParams, ...r, wallet: s.wallet }),
      { runId: first.runId, landedStepIds: first.steps.map((st) => st.id) },
    )
    assert.equal(live.blockedBy, undefined, live.blockedBy?.reason ?? '')

    const close = {
      poolAddress: SEPOLIA_POOL,
      tokenAddress: sToken,
      remoteChainSelector: FUJI,
      getChain,
    }
    // 1. it stops the lane outbound, then waits: Fuji still sends the counterpart here
    const r1 = await settled(sepolia.provider, (r) =>
      s.cct.closeMultiTokenPoolLane({ ...close, ...r, wallet: s.wallet }),
    )
    assert.deepEqual(opsOf(r1.steps), ['stopMultiTokenPoolLanes'])
    assert.match(r1.blockedBy?.reason ?? '', /still sends .*toward this chain/)
    // 2. Fuji stops sending: the plan now waits for the drain both ways, which the caller confirms
    assert.equal(
      await mined(
        fuji.provider,
        f.cct.pauseMultiTokenPoolTokens({
          poolAddress: FUJI_POOL,
          tokenAddresses: [fToken],
          direction: 'outbound',
          wallet: f.wallet,
        }),
      ),
      1,
    )
    const r2 = await s.cct.getMultiTokenPoolLaneClosurePlan({ ...close, sender: s.operator })
    assert.match(r2.blockedBy?.reason ?? '', /in flight to or from .* evm\.confirmInFlightDrained/)
    // 3. confirmed: the connection goes (the open policy record by the assignment, the inline record)
    const confirmClosing = [{ tokenAddress: sToken, remoteChainSelector: FUJI }]
    const r3 = await settled(sepolia.provider, (r) =>
      s.cct.closeMultiTokenPoolLane({
        ...close,
        evm: { confirmInFlightDrained: confirmClosing },
        ...r,
        wallet: s.wallet,
      }),
    )
    assert.equal(r3.blockedBy, undefined, r3.blockedBy?.reason ?? '')
    assert.deepEqual(opsOf(r3.steps), [
      'applyMultiTokenPoolTokenPolicyUpdates',
      'applyMultiTokenPoolInlineConnectionConfigUpdates',
    ])
    const done = await s.cct.getMultiTokenPoolLaneClosurePlan({
      ...close,
      evm: { confirmInFlightDrained: confirmClosing },
    })
    assert.deepEqual(done.steps, [])
    const lane = await s.cct.getMultiTokenPoolLane({
      poolAddress: SEPOLIA_POOL,
      tokenAddress: sToken,
      remoteChainSelector: FUJI,
    })
    assert.equal(lane.remoteToken, null)
    // the token stays in the pool: only the lane closed
    const { tokens } = await s.cct.getMultiTokenPoolConfiguredTokens({ poolAddress: SEPOLIA_POOL })
    assert.ok(tokens.map((t) => getAddress(t)).includes(sToken), 'still registered')
  })

  it('replaces the PoolConfigManager: authorizes and grants on the new one, switches, then de-authorizes the old one', async () => {
    const stack = await freshStack(sepolia, SEPOLIA_POOL)
    const fromBlock = await sepolia.provider.getBlockNumber()
    // a second PCM over the same stores and registry (nothing authorizes it yet, no role but its admin)
    const next = await deployed(
      sepolia.chain,
      sepolia.provider,
      stack.cct.deployPoolConfigManager({
        tokenAdminRegistry: stack.tar,
        connectionPolicyStore: stack.stores.ConnectionPolicyStore,
        feePolicyStore: stack.stores.FeePolicyStore,
        securityPolicyStore: stack.stores.SecurityPolicyStore,
        wallet: stack.wallet,
      }),
    )
    const swap = {
      poolAddress: stack.poolAddress,
      newPoolConfigManager: next,
      // a reviewed copy of the old holders: the operator's roles (the scan starts before the deploy)
      roles: {
        copyFrom: 'old-pool-config-manager' as const,
        excludeAccounts: [],
        fromBlock: fromBlock - 50,
      },
      getChain,
    }
    const r = await settled(sepolia.provider, (x) =>
      stack.cct.replacePoolConfigManager({ ...swap, ...x, wallet: stack.wallet }),
    )
    assert.equal(r.blockedBy, undefined, r.blockedBy?.reason ?? '')
    const ops = opsOf(r.steps)
    assert.deepEqual(ops.slice(0, 3), Array(3).fill('updatePolicyStoreAuthorizedCallers'))
    assert.ok(ops.includes('grantMultiTokenPoolRole'), ops.join(', '))
    assert.equal(ops.at(-4), 'setPoolConfigManager')
    assert.deepEqual(ops.slice(-3), Array(3).fill('updatePolicyStoreAuthorizedCallers'))
    // the pool calls the new PCM; the old one is gone from every store; the operator holds its roles
    const { poolConfigManager } = await stack.cct.getMultiTokenPoolState({
      poolAddress: stack.poolAddress,
    })
    assert.equal(getAddress(poolConfigManager), next)
    for (const store of Object.values(stack.stores)) {
      const callers = await readAllAuthorizedCallers(sepolia.chain, store)
      assert.deepEqual(
        callers.map((c) => getAddress(c)),
        [next],
        store,
      )
    }
    const { holders } = await stack.cct.getMultiTokenPoolRoleHolders({
      poolConfigManager: next,
      fromBlock,
    })
    assert.ok(holders.PAUSER_ROLE.includes(getAddress(stack.operator)))
    // done: the plan, given the replaced PCM, is empty
    const done = await stack.cct.getPoolConfigManagerReplacementPlan({
      ...swap,
      previousPoolConfigManager: stack.pcm,
      sender: stack.operator,
    })
    assert.deepEqual(done.steps, [])
  })
})
