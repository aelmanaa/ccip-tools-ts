/**
 * The 2g token side (S7) on a Surfpool fork of Solana Devnet, against the pool-groups program of
 * record (22P6h4…, 2g 61671e4) as deployed there. Every write lands on the local fork.
 *
 * The Devnet group BDiS… (two linked lanes, migrated) gets test role holders on the fork
 * (`surfnet_setAccount` on its role table), and one lane's pool `State` a test owner. Then: the
 * token owner's per-mint write is refused on its linked lane (`LaneConfiguredByGroup`); a
 * `FEE_ROLE` holder alone cannot write an enabled fee (it changes the overhead too), a
 * `CONFIG_ROLE` holder writes it through `setPoolGroupMemberLaneInline`; a wrapped-SOL fee balance
 * is listed, refused to the member withdrawal (not a member), and withdrawn by the pool owner with
 * the 2g `group_member` account appended.
 *
 * Run: `cd ccip-sdk && node --test src/cct/solana/pool-group/member-admin.fork.test.ts` (needs
 * `surfpool`; `RPC_SOLANA_DEVNET` overrides the upstream).
 */

import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'

import { Wallet as AnchorWallet } from '@coral-xyz/anchor'
import {
  NATIVE_MINT,
  createAssociatedTokenAccountIdempotentInstruction,
  createSyncNativeInstruction,
  getAssociatedTokenAddressSync,
} from '@solana/spl-token'
import {
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  Transaction,
  sendAndConfirmTransaction,
} from '@solana/web3.js'

import '../../../index.ts'
import { rpcEndpoint } from '../../../../../scripts/test-endpoints.ts'
import { networkInfo } from '../../../networks.ts'
import {
  type SurfpoolInstance,
  isSurfpoolAvailable,
  startFork,
  stopFork,
  surfnetRequest,
} from '../../../solana/__tests__/surfpool.ts'
import { SolanaChain } from '../../../solana/index.ts'
import { decodeTokenPoolChainConfig } from '../../../solana/token-pool.ts'
import { CCTParamsInvalidError } from '../../errors.ts'
import { SolanaTokenManager } from '../index.ts'
import {
  deriveTokenPoolChainConfigPda,
  deriveTokenPoolConfigPda,
  deriveTokenPoolFeeVaultPda,
} from '../programs/token-pool.ts'
import { readTokenPoolChainConfigV2 } from '../token-pool/operations/chain-config-v2.ts'
import { forkTo2h, has2hBinary } from './__tests__/fork-2h.ts'
import { decodePoolGroupIdlAccount } from './accounts.ts'
import { listPoolGroupMemberFeeBalances } from './operations/member-admin.ts'
import { setGroupRolesOnFork } from './roles.test.helpers.ts'

const PROGRAM = '22P6h4QV5wswBX63KCncFGctC9dyVRMjykBBDdhwXjg7'
const LINKED_GROUP = 'BDiSFAren1qkqK5BjT3JpFNbbTbawoC6YxVghrAwDGbt'
const PORT = 18_973

const isParam = (param: string, text?: RegExp) => (e: unknown) =>
  e instanceof CCTParamsInvalidError &&
  e.context.param === param &&
  (!text || text.test(String(e.message)))

describe(
  '2g token side: member lane inline, fee withdrawals (Devnet fork)',
  { skip: !isSurfpoolAvailable() || !has2hBinary(), timeout: 600_000 },
  () => {
    const fork: { surfpool?: SurfpoolInstance; connection?: SolanaChain['connection'] } = {}
    let cct: SolanaTokenManager
    const [config, fee, poolOwner] = [Keypair.generate(), Keypair.generate(), Keypair.generate()]
    const ref = { poolProgramAddress: PROGRAM, poolGroupAddress: LINKED_GROUP }
    let lane: { tokenAddress: string; remoteChainSelector: bigint }
    let chain: SolanaChain
    const warnings: string[] = []

    before(async () => {
      const started = await startFork({ upstreamUrl: rpcEndpoint('RPC_SOLANA_DEVNET'), port: PORT })
      Object.assign(fork, started)
      const { connection } = started
      chain = new SolanaChain(connection, networkInfo('solana-devnet'), { apiClient: null })
      Object.assign(chain, {
        logger: { ...chain.logger, warn: (...a: unknown[]) => void warnings.push(a.join(' ')) },
      })
      cct = SolanaTokenManager.fromChain(chain)
      // S8a: the fork runs the 2h program, the fixture groups migrated (the shared 2h setup)
      await forkTo2h(chain)
      for (const key of [config, fee, poolOwner]) {
        const sig = await connection.requestAirdrop(key.publicKey, 10 * LAMPORTS_PER_SOL)
        await connection.confirmTransaction(sig)
      }
      await setGroupRolesOnFork(connection, new PublicKey(LINKED_GROUP), {
        CONFIG_ROLE: [config.publicKey],
        FEE_ROLE: [fee.publicKey],
        FEE_COLLECTOR_ROLE: [config.publicKey],
      })
      const lanes = await cct.getPoolGroupLanes(ref)
      const linked = lanes.find((l) => l.kind === 'linked')
      assert.ok(linked, 'BDiS has a linked lane')
      lane = { tokenAddress: linked.tokenAddress, remoteChainSelector: linked.remoteChainSelector }
      // the lane's pool State: its owner bytes rewritten to the test key
      const state = deriveTokenPoolConfigPda(
        new PublicKey(PROGRAM),
        new PublicKey(lane.tokenAddress),
      )
      const info = await connection.getAccountInfo(state)
      assert.ok(info)
      const owner = decodePoolGroupIdlAccount('state', info.data, state.toBase58()).config.owner
      const data = Buffer.from(info.data)
      const at = data.indexOf(owner.toBuffer(), 8)
      assert.ok(at > 0)
      poolOwner.publicKey.toBuffer().copy(data, at)
      await surfnetRequest(connection, 'surfnet_setAccount', [
        state.toBase58(),
        {
          data: data.toString('hex'),
          lamports: info.lamports,
          owner: info.owner.toBase58(),
          executable: false,
        },
      ])
    })
    after(() => stopFork(fork))

    it("refuses the token owner's per-mint writes on its linked lane (LaneConfiguredByGroup)", async () => {
      await assert.rejects(
        cct.generateUnsignedEditChainConfigV2({
          poolProgramAddress: PROGRAM,
          ...lane,
          allowedFinality: { finalityDepth: 0 },
          payer: poolOwner.publicKey.toBase58(),
        }),
        isParam('tokenAddress', /LaneConfiguredByGroup.*setPoolGroupMemberLaneInline/),
      )
      await assert.rejects(
        cct.generateUnsignedSetChainRateLimit({
          poolProgramAddress: PROGRAM,
          ...lane,
          inbound: { enabled: false },
          outbound: { enabled: false },
          payer: poolOwner.publicKey.toBase58(),
        }),
        isParam('tokenAddress', /LaneConfiguredByGroup/),
      )
    })

    it('an enabled fee: FEE_ROLE alone is refused (the overhead changes too); CONFIG_ROLE writes it', async () => {
      // G7 (2h): an overhead with bytes needs a non-zero gas overhead
      const tokenTransferFeeConfig = {
        destGasOverhead: 90_000,
        destBytesOverhead: 64,
        finalityFeeUSDCents: 7,
        fastFinalityFeeUSDCents: 0,
        finalityTransferFeeBps: 0,
        fastFinalityTransferFeeBps: 0,
        isEnabled: true,
      }
      const update = { kind: 'configV2' as const, tokenTransferFeeConfig }
      await assert.rejects(
        cct.generateUnsignedSetPoolGroupMemberLaneInline({
          ...ref,
          ...lane,
          update,
          payer: fee.publicKey.toBase58(),
        }),
        isParam('authority', /CONFIG_ROLE or TOKEN_MANAGER_ROLE or FEE_ROLE\+DEST_OVERHEAD_ROLE/),
      )
      const r = await cct.setPoolGroupMemberLaneInline({
        ...ref,
        ...lane,
        update,
        wallet: new AnchorWallet(config),
      })
      assert.equal(r.transactions.length, 1)
      // the fork's account reads can trail the confirmation by a slot: read until the write shows
      let v2
      for (let i = 0; i < 20; i++) {
        v2 = await readTokenPoolChainConfigV2(
          cct.chain,
          new PublicKey(PROGRAM),
          new PublicKey(lane.tokenAddress),
          lane.remoteChainSelector,
        )
        if (v2?.tokenTransferFeeConfig.finalityFee === 7) break
        await new Promise((resolve) => setTimeout(resolve, 500))
      }
      assert.ok(v2)
      assert.equal(v2.tokenTransferFeeConfig.finalityFee, 7)
      assert.equal(v2.tokenTransferFeeConfig.isEnabled, true)
    })

    it('fee balances: listed; the member withdrawal refuses a non-member; the pool owner withdraws with the group_member account', async () => {
      const connection = fork.connection!
      const mint = new PublicKey(lane.tokenAddress)
      const vault = deriveTokenPoolFeeVaultPda(new PublicKey(PROGRAM), mint)
      const vaultAta = getAssociatedTokenAddressSync(NATIVE_MINT, vault, true)
      await sendAndConfirmTransaction(
        connection,
        new Transaction().add(
          createAssociatedTokenAccountIdempotentInstruction(
            poolOwner.publicKey,
            vaultAta,
            vault,
            NATIVE_MINT,
          ),
          SystemProgram.transfer({
            fromPubkey: poolOwner.publicKey,
            toPubkey: vaultAta,
            lamports: 12_345,
          }),
          createSyncNativeInstruction(vaultAta),
        ),
        [poolOwner],
      )
      const balances = await listPoolGroupMemberFeeBalances(cct.chain, new PublicKey(PROGRAM), mint)
      const wsol = balances.find((b) => b.feeTokenAddress === NATIVE_MINT.toBase58())
      assert.ok(wsol && wsol.amount >= 12_345n)
      await assert.rejects(
        cct.generateUnsignedWithdrawPoolGroupMemberFeeTokens({
          ...ref,
          tokenAddress: lane.tokenAddress,
          feeTokenAddress: NATIVE_MINT.toBase58(),
          recipient: config.publicKey.toBase58(),
          payer: config.publicKey.toBase58(),
        }),
        isParam('tokenAddress', /InvalidGroupMember/),
      )
      const unsigned = await cct.generateUnsignedWithdrawFeeTokens({
        poolProgramAddress: PROGRAM,
        tokenAddress: lane.tokenAddress,
        feeTokenAddress: NATIVE_MINT.toBase58(),
        recipient: poolOwner.publicKey.toBase58(),
        payer: poolOwner.publicKey.toBase58(),
      })
      const main = unsigned.instructions[unsigned.mainIndex ?? 1]!
      assert.equal(main.keys.length, 9, 'the 2g group_member account is appended')
      await cct.withdrawFeeTokens({
        poolProgramAddress: PROGRAM,
        tokenAddress: lane.tokenAddress,
        feeTokenAddress: NATIVE_MINT.toBase58(),
        recipient: poolOwner.publicKey.toBase58(),
        wallet: new AnchorWallet(poolOwner),
      })
      const after = await listPoolGroupMemberFeeBalances(cct.chain, new PublicKey(PROGRAM), mint)
      assert.equal(
        after.find((b) => b.feeTokenAddress === NATIVE_MINT.toBase58()),
        undefined,
      )
    })

    it('live PX-S1 on 2h: a switch to inline RATE_LIMIT warns of low buckets; an equal write builds nothing, a changed bucket refills', async () => {
      const { connection } = fork
      assert.ok(connection)
      const wallet = new AnchorWallet(config)
      // the lane's own outbound bucket: enabled at 1,000,000, holding nothing (as a switch leaves it)
      const address = deriveTokenPoolChainConfigPda(
        new PublicKey(PROGRAM),
        lane.remoteChainSelector,
        new PublicKey(lane.tokenAddress),
      )
      const info = (await connection.getAccountInfo(address))!
      const data = Buffer.from(info.data)
      const base = decodeTokenPoolChainConfig(data)
      const remote =
        4 +
        base.remote.poolAddresses.reduce((n, p) => n + 4 + p.address.length, 0) +
        4 +
        base.remote.tokenAddress.address.length +
        1
      const at = 8 + remote + (8 + 8 + 1 + 8 + 8) // the outbound bucket, after the inbound one
      data.writeBigUInt64LE(0n, at)
      data.writeBigUInt64LE(BigInt(Math.floor(Date.now() / 1000)), at + 8)
      data.writeUInt8(1, at + 16)
      data.writeBigUInt64LE(1_000_000n, at + 17)
      data.writeBigUInt64LE(1n, at + 25)
      await surfnetRequest(connection, 'surfnet_setAccount', [
        address.toBase58(),
        {
          data: data.toString('hex'),
          lamports: info.lamports,
          owner: info.owner.toBase58(),
          executable: false,
        },
      ])
      // a fork read can trail a write: wait until the rewritten bucket is served
      for (let i = 0; i < 20; i++) {
        const served = decodeTokenPoolChainConfig(
          Buffer.from((await connection.getAccountInfo(address))!.data),
        ).outboundRateLimit
        if (served.cfg.capacity.toString() === '1000000' && served.tokens.toString() === '0') break
        await new Promise((r) => setTimeout(r, 500))
      }
      const current = await cct.getPoolGroupLane({ ...ref, ...lane })
      const src = current.typeSource
      assert.ok(src, 'a linked lane has type sources')
      const asInput = (c: (typeof src)['connection']) =>
        c.kind === 'policy' ? { kind: 'policy' as const, policyId: c.policyId } : { kind: c.kind }
      // the lane takes RATE_LIMIT from a record: switch it to inline (a no-op switch first if inline)
      if (src.rateLimit.kind === 'inline')
        await cct.assignPoolGroupLanePolicies({
          ...ref,
          remoteChainSelector: lane.remoteChainSelector,
          tokenAddresses: [lane.tokenAddress],
          typeSource: {
            connection: asInput(src.connection),
            remotePool: asInput(src.remotePool),
            fee: asInput(src.fee),
            destOverhead: asInput(src.destOverhead),
            rateLimit: { kind: 'default' },
            security: asInput(src.security),
          },
          wallet,
        })
      warnings.length = 0
      await cct.assignPoolGroupLanePolicies({
        ...ref,
        remoteChainSelector: lane.remoteChainSelector,
        tokenAddresses: [lane.tokenAddress],
        typeSource: {
          connection: asInput(src.connection),
          remotePool: asInput(src.remotePool),
          fee: asInput(src.fee),
          destOverhead: asInput(src.destOverhead),
          rateLimit: { kind: 'inline' },
          security: asInput(src.security),
        },
        wallet,
      })
      // a bucket comes out below its new capacity (which one depends on the record's rates: under
      // a fast old config the outbound refills within a second, the inbound does not)
      assert.ok(
        warnings.some((w) =>
          /bucket holds \d+ of \d+ \(a RATE_LIMIT source switch never refills\)/.test(w),
        ),
        warnings.join('\n'),
      )
      // the inline limits equal to the stored ones: 2h refills only a changed config (G17), so the
      // write would do nothing and none is built
      const stored = decodeTokenPoolChainConfig(
        Buffer.from((await connection.getAccountInfo(address))!.data),
      )
      const cfg = (b: typeof stored.outboundRateLimit) => ({
        enabled: b.cfg.enabled,
        capacity: BigInt(b.cfg.capacity.toString()),
        rate: BigInt(b.cfg.rate.toString()),
      })
      const equal = await cct.generateUnsignedSetPoolGroupMemberLaneInline({
        ...ref,
        ...lane,
        update: {
          kind: 'rateLimits' as const,
          inbound: cfg(stored.inboundRateLimit),
          outbound: cfg(stored.outboundRateLimit),
        },
        payer: config.publicKey.toBase58(),
      })
      assert.deepEqual(equal.transactions, [])
      // a changed outbound bucket (one bucket, rateLimitBucket) is refilled to its new capacity
      const capacity = BigInt(stored.outboundRateLimit.cfg.capacity.toString()) + 1n
      const write = await cct.setPoolGroupMemberLaneInline({
        ...ref,
        ...lane,
        update: {
          kind: 'rateLimitBucket',
          direction: 'outbound',
          fastFinality: false,
          config: { ...cfg(stored.outboundRateLimit), enabled: true, capacity },
        },
        wallet,
      })
      assert.ok(write.transactions.length > 0)
      let after = decodeTokenPoolChainConfig(
        Buffer.from((await connection.getAccountInfo(address))!.data),
      ).outboundRateLimit
      for (let i = 0; i < 20 && after.tokens.toString() !== capacity.toString(); i++) {
        await new Promise((r) => setTimeout(r, 500))
        after = decodeTokenPoolChainConfig(
          Buffer.from((await connection.getAccountInfo(address))!.data),
        ).outboundRateLimit
      }
      assert.equal(after.tokens.toString(), capacity.toString())
    })
  },
)
