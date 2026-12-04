/**
 * Live P5-S2 on a Surfpool fork of Solana Devnet: core `checkSendMessage` checks a pool-group lane's
 * send against the buckets the program consumes. With RATE_LIMIT from the group chain record those
 * are the lane's stored buckets under the record's configs, not the lane's own configs. Both
 * directions: a record limit the lane's own (disabled) config would miss refuses an over-cap send,
 * and a stale enabled own config no longer refuses a send the record allows.
 *
 * The linked lane of BDiS… toward Sepolia takes RATE_LIMIT from the group record on Devnet; the
 * fork rewrites the record's and the lane's buckets.
 *
 * Run: `with-private-rpcs.sh node --test src/cct/solana/pool-group/send-buckets.fork.test.ts`
 */

import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'

import { BN } from '@coral-xyz/anchor'
import { Connection, PublicKey } from '@solana/web3.js'

import '../../../index.ts'
// as a user's import of @chainlink/ccip-sdk/cct/solana does: core reads pool-group lanes
import './register.ts'
import { rpcEndpoint } from '../../../../../scripts/test-endpoints.ts'
import {
  CCIPFinalityNotAllowedError,
  CCIPLaneConfigIncompleteError,
  CCIPRateLimitExceededError,
} from '../../../errors/index.ts'
import { networkInfo } from '../../../networks.ts'
import {
  type SurfpoolInstance,
  isSurfpoolAvailable,
  startFork,
  stopFork,
  surfnetRequest,
} from '../../../solana/__tests__/surfpool.ts'
import { SolanaChain } from '../../../solana/index.ts'
import {
  decodeTokenPoolChainConfig,
  deriveTokenPoolChainConfigOverridePda,
} from '../../../solana/token-pool.ts'
import { deriveTokenPoolChainConfigPda } from '../programs/token-pool.ts'
import { forkTo2h, has2hBinary } from './__tests__/fork-2h.ts'
import { poolGroupPdas, poolGroupsCoder } from './accounts.ts'
import { OVERRIDE_GROUP_RATE_LIMITED } from './lane.ts'

const PROGRAM = new PublicKey('22P6h4QV5wswBX63KCncFGctC9dyVRMjykBBDdhwXjg7')
const ROUTER = 'Ccip842gzYHhvdDkSyi2YVCoAWPbYJoApMFzSxQroE9C'
const GROUP = new PublicKey('BDiSFAren1qkqK5BjT3JpFNbbTbawoC6YxVghrAwDGbt')
const MINT = new PublicKey('7fnodAydd3NckCgAeMRX7ck8dYvo85NHtrFs95CAgfYe')
const SEPOLIA = networkInfo('ethereum-testnet-sepolia').chainSelector
const PORT = 18_977
const DISCRIMINATOR = 8
/** A bucket: tokens u64, last_updated u64, cfg { enabled bool, capacity u64, rate u64 }. */
const BUCKET = 8 + 8 + 1 + 8 + 8

describe(
  'live P5-S2: the send pre-flight checks the buckets the group resolves (Devnet fork)',
  { skip: !isSurfpoolAvailable() || !has2hBinary(), timeout: 600_000 },
  () => {
    const fork: { surfpool?: SurfpoolInstance; connection?: SolanaChain['connection'] } = {}
    let chain: SolanaChain
    before(async () => {
      const started = await startFork({ upstreamUrl: rpcEndpoint('RPC_SOLANA_DEVNET'), port: PORT })
      Object.assign(fork, started)
      chain = new SolanaChain(started.connection, networkInfo('solana-devnet'), { apiClient: null })
      // S8a: the fork runs the 2h program, the fixture groups migrated (the shared 2h setup)
      await forkTo2h(chain)
    })
    after(() => stopFork(fork))

    const write = async (address: PublicKey, data: Buffer) => {
      const info = (await fork.connection!.getAccountInfo(address))!
      await surfnetRequest(fork.connection!, 'surfnet_setAccount', [
        address.toBase58(),
        {
          data: data.toString('hex'),
          lamports: info.lamports,
          owner: info.owner.toBase58(),
          executable: false,
        },
      ])
    }
    /** The lane's stored outbound bucket: `tokens` under its own config (`enabled`, capacity, rate). */
    const setLaneOutbound = async (tokens: bigint, enabled: boolean, capacity: bigint) => {
      const address = deriveTokenPoolChainConfigPda(PROGRAM, SEPOLIA, MINT)
      const data = Buffer.from((await fork.connection!.getAccountInfo(address))!.data)
      const base = decodeTokenPoolChainConfig(data)
      const remote =
        4 +
        base.remote.poolAddresses.reduce((n, p) => n + 4 + p.address.length, 0) +
        4 +
        base.remote.tokenAddress.address.length +
        1
      const at = DISCRIMINATOR + remote + BUCKET // after the inbound bucket
      data.writeBigUInt64LE(tokens, at)
      data.writeUInt8(enabled ? 1 : 0, at + 16)
      data.writeBigUInt64LE(capacity, at + 17)
      data.writeBigUInt64LE(1n, at + 25)
      await write(address, data)
    }
    /** The group chain record's outbound RATE_LIMIT config. */
    const setRecordOutbound = async (
      enabled: boolean,
      capacity: bigint,
      kind: 'outbound' | 'ftfOutbound' = 'outbound',
    ) => {
      const address = poolGroupPdas.groupChain(PROGRAM, GROUP, SEPOLIA)
      const data = Buffer.from((await fork.connection!.getAccountInfo(address))!.data)
      const value = poolGroupsCoder.types.decode<{
        policy: { rateLimit: Record<'outbound' | 'ftfOutbound', Record<string, unknown>> }
      }>('GroupChainPolicy', data.subarray(DISCRIMINATOR))
      value.policy.rateLimit[kind] = {
        enabled,
        capacity: new BN(capacity.toString()),
        rate: new BN(1),
      }
      poolGroupsCoder.types.encode('GroupChainPolicy', value).copy(data, DISCRIMINATOR)
      await write(address, data)
    }
    const check = (amount: bigint, finality?: number) =>
      chain.checkSendMessage({
        router: ROUTER,
        destChainSelector: SEPOLIA,
        message: {
          tokenAmounts: [{ token: MINT.toBase58(), amount }],
          extraArgs: finality === undefined ? {} : { finality },
        },
      })
    /**
     * One write of the group chain record (each write rewrites it whole from a read that can trail
     * the previous write): CONNECTION's allowed finality (block depth) and the outbound buckets.
     */
    const setRecordFtf = async (
      blockDepth: number,
      outbound: bigint,
      ftfOutbound: bigint,
      fastFinalityBpsFee = 0,
    ) => {
      const address = poolGroupPdas.groupChain(PROGRAM, GROUP, SEPOLIA)
      const data = Buffer.from((await fork.connection!.getAccountInfo(address))!.data)
      const value = poolGroupsCoder.types.decode<{
        policy: {
          connection: { allowedFinalityConfig: { flags: number; blockDepth: number } }
          rateLimit: Record<'outbound' | 'ftfOutbound', Record<string, unknown>>
          fee: { tokenTransferFeeConfig: Record<string, unknown> }
        }
      }>('GroupChainPolicy', data.subarray(DISCRIMINATOR))
      value.policy.connection.allowedFinalityConfig = { flags: 0, blockDepth }
      Object.assign(value.policy.fee.tokenTransferFeeConfig, {
        fastFinalityBpsFee,
        isEnabled: true,
      })
      const cfg = (capacity: bigint) => ({
        enabled: true,
        capacity: new BN(capacity.toString()),
        rate: new BN(1),
      })
      value.policy.rateLimit.outbound = cfg(outbound)
      value.policy.rateLimit.ftfOutbound = cfg(ftfOutbound)
      poolGroupsCoder.types.encode('GroupChainPolicy', value).copy(data, DISCRIMINATOR)
      await write(address, data)
    }
    /** The lane's FTF override: its outbound bucket full at `tokens`, marked governed or not. */
    const setOverride = async (tokens: bigint, version: number) => {
      const address = deriveTokenPoolChainConfigOverridePda(PROGRAM, SEPOLIA, MINT)
      const bucket = (t: bigint) => ({
        tokens: new BN(t.toString()),
        lastUpdated: new BN(Math.floor(Date.now() / 1000)),
        cfg: { enabled: true, capacity: new BN(t.toString()), rate: new BN(1) },
      })
      const data = await poolGroupsCoder.accounts.encode('chainConfigOverride', {
        bump: 255,
        version,
        base: {
          remoteChainSelector: new BN(SEPOLIA.toString()),
          mint: MINT,
          inboundRateLimit: bucket(tokens),
          outboundRateLimit: bucket(tokens),
          overrideType: { ftf: {} },
        },
      })
      await surfnetRequest(fork.connection!, 'surfnet_setAccount', [
        address.toBase58(),
        {
          data: data.toString('hex'),
          lamports: 10_000_000,
          owner: PROGRAM.toBase58(),
          executable: false,
        },
      ])
    }
    const remote = async () =>
      chain.getTokenPoolRemote(
        (
          await chain.getRegistryTokenConfig(
            await chain.getTokenAdminRegistryFor(ROUTER),
            MINT.toBase58(),
          )
        ).tokenPool!,
        SEPOLIA,
      )
    /** The fast outbound bucket core reports, as `tokens/capacity`, or `null`. */
    const fast = async () => {
      const r = await remote()
      const b = 'fastOutboundRateLimiterState' in r ? r.fastOutboundRateLimiterState : null
      return b ? `${b.tokens}/${b.capacity}` : null
    }
    const settleFast = async (expected: string | null) => {
      chain = new SolanaChain(
        new Connection(fork.connection!.rpcEndpoint),
        networkInfo('solana-devnet'),
        { apiClient: null },
      )
      for (let i = 0; i < 20 && (await fast()) !== expected; i++)
        await new Promise((r) => setTimeout(r, 500))
      assert.equal(await fast(), expected)
    }
    /** Reads until the fork serves the rewritten accounts (a read can trail a write). */
    const outboundCapacity = async () =>
      (
        await chain.getTokenPoolRemote(
          (
            await chain.getRegistryTokenConfig(
              await chain.getTokenAdminRegistryFor(ROUTER),
              MINT.toBase58(),
            )
          ).tokenPool!,
          SEPOLIA,
        )
      ).outboundRateLimiterState?.capacity ?? null
    const settle = async (expected: bigint | null) => {
      // a fresh chain: SolanaChain caches account reads for 5 s
      chain = new SolanaChain(
        new Connection(fork.connection!.rpcEndpoint),
        networkInfo('solana-devnet'),
        {
          apiClient: null,
        },
      )
      for (let i = 0; i < 20 && (await outboundCapacity()) !== expected; i++)
        await new Promise((r) => setTimeout(r, 500))
      assert.equal(await outboundCapacity(), expected)
    }

    it("a record limit the lane's own disabled config would miss refuses an over-cap send", async () => {
      await setLaneOutbound(10n ** 15n, false, 0n)
      await setRecordOutbound(true, 1_000n)
      await settle(1_000n)
      await assert.rejects(check(5_000n), CCIPRateLimitExceededError)
      assert.equal(await check(500n), true)
    })

    it('a stale enabled own config no longer refuses what the record (disabled) allows', async () => {
      await setLaneOutbound(100n, true, 100n)
      await setRecordOutbound(false, 0n)
      await settle(null)
      assert.equal(await check(5_000n), true)
    })

    it('FTF: a governed override is the fast bucket under the record FTF config; a disabled record FTF falls back', async () => {
      await setRecordOutbound(true, 1_000_000n)
      await setRecordOutbound(true, 700n, 'ftfOutbound')
      await setOverride(5_000n, OVERRIDE_GROUP_RATE_LIMITED)
      // consume_under: the override's tokens capped at the record's FTF capacity
      await settleFast('700/700')
      await setRecordOutbound(false, 0n, 'ftfOutbound')
      await settleFast(null)
    })

    it('FTF (review M1): an override the group does not govern is ignored, as burn_v2 ignores it', async () => {
      await setRecordOutbound(true, 700n, 'ftfOutbound')
      await setOverride(5_000n, 1)
      await settleFast(null)
      await setOverride(5_000n, OVERRIDE_GROUP_RATE_LIMITED)
      await settleFast('700/700')
    })

    it('docs review 1: an FTF send checks the FTF bucket and the allowed finality, as the pool does', async () => {
      await setLaneOutbound(10n ** 15n, false, 0n)
      await setOverride(1_000_000n, OVERRIDE_GROUP_RATE_LIMITED)
      await setRecordFtf(5, 1_000n, 100_000n)
      await settleFast('100000/100000')
      const pool = (
        await chain.getRegistryTokenConfig(
          await chain.getTokenAdminRegistryFor(ROUTER),
          MINT.toBase58(),
        )
      ).tokenPool!
      const depth = async () =>
        (await chain.getTokenPoolConfig(pool, { destChainSelector: SEPOLIA })).finalityDepth
      for (let i = 0; i < 20 && (await depth()) !== 5; i++)
        await new Promise((r) => setTimeout(r, 500))
      // the record's CONNECTION finality, not the lane's own ChainConfigV2 (resolve_lane_policy_with)
      assert.equal(await depth(), 5)
      // over the default bucket, under the FTF bucket: passes at depth 5
      assert.equal(await check(5_000n, 5), true)
      // the same amount at full finality consumes the default bucket: refused
      await assert.rejects(check(5_000n), CCIPRateLimitExceededError)
      // over the FTF bucket: refused
      await assert.rejects(check(500_000n, 5), CCIPRateLimitExceededError)
      // a depth below the allowed one: refused before any simulation
      await assert.rejects(check(10n, 2), CCIPFinalityNotAllowedError)
      // review C3: the record's FTF fee is deducted before the bucket check (the lane's own fee
      // is not): 100,300 less 0.4% is 99,899, under the FTF bucket of 100,000. The fee stays
      // within the group's 40 bps cap: above it every send fails closed (BpsFeeAboveGroupMax,
      // S8c reports it as the lane's status)
      await assert.rejects(check(100_300n, 5), CCIPRateLimitExceededError)
      await setRecordFtf(5, 1_000n, 100_000n, 40)
      const fastBps = async () =>
        (await chain.getTokenPoolConfig(pool, { destChainSelector: SEPOLIA }))
          .tokenTransferFeeConfig?.fastFinalityTransferFeeBps
      for (let i = 0; i < 20 && (await fastBps()) !== 40; i++)
        await new Promise((r) => setTimeout(r, 500))
      assert.equal(await fastBps(), 40)
      assert.equal(await check(100_300n, 5), true)
    })

    it('review S8c M1: a record fee above the group cap fails the lane closed, and the send pre-flight refuses it', async () => {
      // 2,000 bps on a group capped at 40: every send of the lane reverts (BpsFeeAboveGroupMax)
      await setRecordFtf(5, 1_000n, 100_000n, 2_000)
      const pool = (
        await chain.getRegistryTokenConfig(
          await chain.getTokenAdminRegistryFor(ROUTER),
          MINT.toBase58(),
        )
      ).tokenPool!
      const status = async () => {
        chain = new SolanaChain(
          new Connection(fork.connection!.rpcEndpoint),
          networkInfo('solana-devnet'),
          { apiClient: null },
        )
        return (await chain.getTokenPoolRemote(pool, SEPOLIA)).outboundStatus
      }
      for (let i = 0; i < 20 && (await status())?.status !== 'incomplete'; i++)
        await new Promise((r) => setTimeout(r, 500))
      const s = await status()
      assert.equal(s?.status, 'incomplete')
      // review S8c m1: the program code and the fix reach the caller
      assert.ok(s?.status === 'incomplete' && s.code === 'BpsFeeAboveGroupMax', JSON.stringify(s))
      await assert.rejects(check(10n, 5), (e: unknown) => {
        assert.ok(e instanceof CCIPLaneConfigIncompleteError, String(e))
        assert.equal(e.context.code, 'BpsFeeAboveGroupMax')
        assert.match(String(e.context.reason), /BpsFeeAboveGroupMax|cap/)
        return true
      })
      // back within the cap: the send passes again
      await setRecordFtf(5, 1_000n, 100_000n, 40)
      for (let i = 0; i < 20 && (await status())?.status === 'incomplete'; i++)
        await new Promise((r) => setTimeout(r, 500))
      assert.equal(await check(10n, 5), true)
    })
  },
)
