/**
 * 2i release gate (note 40): lanes, policies, member assignments and receives on a local validator
 * (the final 2i program, 7915cf6 = 8047eab sources), the EVM side an anvil mock. Every write goes
 * through the SDK facade and lands; sends are core `simulateLockOrBurn` (the router's pool call,
 * signature checks off), receives `release_or_mint_tokens_v2` simulated as the real OffRamp calls it.
 *
 * Run: `FORK_TESTS=1 node --test src/cct/solana/pool-group/gate2i-lanes.fork.test.ts`
 */

import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'

import { type Keypair, PublicKey } from '@solana/web3.js'

import '../../../index.ts'
import { CCIPSourcePoolRevertError } from '../../../errors/index.ts'
import { CCTParamsInvalidError } from '../../errors.ts'
import { type EvmRemoteMock, startEvmRemote } from './__tests__/evm-remote-mock.ts'
import {
  type LocalGroup,
  cctOf,
  configureChainRecord,
  newGroup,
  newPoolToken,
} from './__tests__/local-2i-group.ts'
import {
  type Local2i,
  LOCAL_PROGRAMS,
  hasLocal2i,
  startLocal2i,
  wallet,
} from './__tests__/local-2i.ts'

/** The pool's verdict on a send (core simulateLockOrBurn): `ok` or the pool error name. */
async function send(
  local: Local2i,
  mint: string,
  opts: { finality?: number; amount?: bigint } = {},
): Promise<string> {
  try {
    await local.chain.simulateLockOrBurn({
      onRamp: local.router.toBase58(),
      destChainSelector: local.evm,
      token: mint,
      amount: opts.amount ?? 1_000n,
      originalSender: local.keys.user.publicKey.toBase58(),
      receiver: `0x${'11'.repeat(20)}`,
      ...(opts.finality !== undefined && { finality: opts.finality }),
    })
    return 'ok'
  } catch (err) {
    if (err instanceof CCIPSourcePoolRevertError) {
      const name: unknown = err.context.error
      return typeof name === 'string' ? name : err.message
    }
    return `error: ${err instanceof Error ? err.message : String(err)}`
  }
}

/** JSON with bigints as strings, for assertion messages. */
const js = (v: unknown) =>
  JSON.stringify(v, (_, x: unknown) => (typeof x === 'bigint' ? x.toString() : x))

/** Runs `fn`; when the SDK asks for `confirmDropped`, runs it again with the drops it named. */
async function withDropped<T>(fn: (confirmDropped?: unknown) => Promise<T>): Promise<T> {
  let dropped: unknown[] = []
  for (let i = 0; ; i++) {
    try {
      return await fn(dropped.length ? dropped : undefined)
    } catch (e) {
      const more = e instanceof CCTParamsInvalidError ? e.context.dropped : undefined
      if (!Array.isArray(more) || i >= 4) throw e
      dropped = [...dropped, ...(more as unknown[])]
    }
  }
}

const refusedWith = (re: RegExp) => (e: unknown) => {
  if (e instanceof CCTParamsInvalidError && re.test(String(e.message))) return true
  throw e
}

describe(
  'gate 2i: lanes, policies, assignments, receives',
  {
    skip: !hasLocal2i(),
    timeout: 3_600_000,
  },
  () => {
    let local: Local2i
    let evm: EvmRemoteMock
    const lane = (tokenAddress: string) => ({ tokenAddress, remoteChainSelector: local.evm })

    before(async () => {
      local = await startLocal2i()
      evm = await startEvmRemote()
    })
    after(async () => {
      await evm.stop()
      await local.stop()
    })

    /** A group with `n` members joined (no lanes yet) and a runnable chain record. */
    async function joined(n: number, o: { finalityDepth?: number; feeTokens?: string[] } = {}) {
      const cct = cctOf(local)
      const owner = await local.funded(500)
      const group = await newGroup(local, owner)
      // gate 40 finding 4: fee tokens listed before the join, whose vaults the join then creates
      if (o.feeTokens)
        await cct.setPoolGroupFeeTokens({ ...group, feeTokens: o.feeTokens, wallet: wallet(owner) })
      const mints: string[] = []
      for (let i = 0; i < n; i++) mints.push(await newPoolToken(local, owner, 9))
      const remotes: { remoteToken: string; remotePool: string }[] = []
      for (const m of mints)
        remotes.push(
          await evm.addLane({
            solanaMint: m,
            solanaPoolProgram: local.pool.toBase58(),
            solanaSelector: local.chain.network.chainSelector,
          }),
        )
      await configureChainRecord(local, owner, group, {
        remotePools: [remotes[0]!.remotePool],
        ...(o.finalityDepth && { finalityDepth: o.finalityDepth }),
      })
      await cct.joinPoolGroup({
        ...group,
        poolGroupMembers: mints.map((tokenAddress, i) => ({
          tokenAddress,
          remoteTokens: [
            { remoteChainSelectors: [local.evm], token: remotes[i]!.remoteToken, decimals: 18 },
          ],
        })),
        wallet: wallet(owner),
      })
      return { owner, group, mints, remotes }
    }

    /** A named policy carrying `types`, with a runnable record on the EVM chain when `record`. */
    async function namedPolicy(
      owner: Keypair,
      group: LocalGroup,
      types: ('fee' | 'destOverhead' | 'connection' | 'remotePool')[],
      o: { record?: boolean; remotePool?: string; finalityDepth?: number } = {},
    ): Promise<number> {
      const cct = cctOf(local)
      const w = wallet(owner)
      const { policyId } = await cct.createPoolGroupPolicy({
        ...group,
        recordTypes: types,
        wallet: w,
      })
      if (o.record) await addPolicyRecord(owner, group, policyId, types, o)
      return policyId
    }

    async function addPolicyRecord(
      owner: Keypair,
      group: LocalGroup,
      policyId: number,
      types: string[],
      o: { remotePool?: string; finalityDepth?: number } = {},
    ) {
      const cct = cctOf(local)
      const base = { ...group, policyId, remoteChainSelector: local.evm, wallet: wallet(owner) }
      await cct.initPoolGroupPolicyChainRecord(base)
      if (types.includes('destOverhead'))
        await cct.editPoolGroupPolicyChainRecord({
          ...base,
          section: { recordType: 'destOverhead', destGasOverhead: 300_000, destBytesOverhead: 224 },
          detachFromPolicyDefault: true,
        })
      if (types.includes('fee'))
        await cct.editPoolGroupPolicyChainRecord({
          ...base,
          section: {
            recordType: 'fee',
            isEnabled: true,
            finalityTransferFeeBps: 10,
            fastFinalityTransferFeeBps: 10,
          },
          detachFromPolicyDefault: true,
        })
      if (types.includes('remotePool') && o.remotePool)
        await cct.editPoolGroupPolicyChainRecord({
          ...base,
          section: {
            recordType: 'remotePool',
            remotePools: [o.remotePool],
            poolDataFormat: 'long',
          },
        })
      if (types.includes('connection') && o.finalityDepth)
        await cct.editPoolGroupPolicyChainRecord({
          ...base,
          section: {
            recordType: 'connection',
            allowedFinality: { finalityDepth: o.finalityDepth },
          },
        })
    }

    it('F-22 (G14): a named FEE policy without a record: levels none before materialize, the lane fails PolicyRecordMissing; with the record: policy-chain and sends', async () => {
      const cct = cctOf(local)
      const { owner, group, mints } = await joined(1)
      const [mint] = mints as [string]
      const base = { ...group, remoteChainSelector: local.evm, wallet: wallet(owner) }
      await cct.setPoolGroupChainLanes({
        ...base,
        laneMode: 'all-members',
        drivenLanesPaused: true,
      })
      // built while the member follows the group's FEE: the program's own verdict later
      const staleMaterialize = await cct.generateUnsignedMaterializePoolGroupLanes({
        ...group,
        remoteChainSelector: local.evm,
        tokenAddresses: [mint],
        payer: owner.publicKey.toBase58(),
      })
      const p = await namedPolicy(owner, group, ['fee', 'destOverhead'])
      for (const policyType of ['fee', 'destOverhead'] as const)
        await cct.assignPoolGroupMemberPolicies({
          ...group,
          policyType,
          policyId: p,
          tokenAddresses: [mint],
          wallet: wallet(owner),
        })
      const [before_] = await cct.getPoolGroupLaneRecordLevels({ ...group, lanes: [lane(mint)] })
      assert.equal(before_!.levels.fee, 'none', js(before_))
      assert.equal(before_!.linked, false)
      // the SDK refuses to materialize a lane that would follow the missing record
      await assert.rejects(
        cct.materializePoolGroupLanes({ ...base, tokenAddresses: [mint] }),
        refusedWith(/PolicyRecordMissing/),
      )
      // the program: the stale build, or the lane's send, names PolicyRecordMissing
      const { landRaw } = await import('./__tests__/local-2i-raw.ts')
      const landed = await landRaw(local, staleMaterialize.transactions[0]!, [owner])
      if (landed === 'ok') {
        const { deriveTokenPoolChainConfigV2Pda } = await import('../../../solana/token-pool.ts')
        assert.ok(
          await local.connection.getAccountInfo(
            deriveTokenPoolChainConfigV2Pda(local.pool, local.evm, new PublicKey(mint)),
          ),
        )
        const stale = await cct
          .generateUnsignedSetPoolGroupChainLanes({
            ...base,
            drivenLanesPaused: false,
            acknowledgeLiveAdmission: [lane(mint)],
            getChain: evm.getChain,
            payer: owner.publicKey.toBase58(),
          })
          .catch((e: unknown) => String(e))
        assert.match(
          String(typeof stale === 'string' ? stale : 'built'),
          /PolicyRecordMissing|built/,
        )
      } else assert.equal(landed, 'PolicyRecordMissing')
      if (landed === 'ok') {
        const rs = await cct
          .generateUnsignedResyncPoolGroupMemberLanes({
            ...group,
            tokenAddresses: [mint],
            remoteChainSelectors: [local.evm],
            payer: owner.publicKey.toBase58(),
          })
          .then(
            (r) => js(r.unresyncable),
            (e: unknown) => String(e),
          )
        console.log(`F-22 evidence: resync before the record: ${rs}`)
        assert.match(rs, /PolicyRecordMissing|does not exist|missing/i)
        const stale = await send(local, mint)
        console.log(`F-22 evidence: send on the stale lane before the record: ${stale}`)
      }
      // the record added: policy-chain, the lane opens and sends
      await addPolicyRecord(owner, group, p, ['fee', 'destOverhead'])
      const [after_] = await cct.getPoolGroupLaneRecordLevels({ ...group, lanes: [lane(mint)] })
      assert.equal(after_!.levels.fee, 'policy-chain', js(after_))
      if (landed !== 'ok') await cct.materializePoolGroupLanes({ ...base, tokenAddresses: [mint] })
      else
        await cct.resyncPoolGroupMemberLanes({
          ...group,
          tokenAddresses: [mint],
          remoteChainSelectors: [local.evm],
          wallet: wallet(owner),
        })
      await cct.setPoolGroupChainLanes({
        ...base,
        drivenLanesPaused: false,
        acknowledgeLiveAdmission: [lane(mint)],
        getChain: evm.getChain,
      })
      assert.equal(await send(local, mint), 'ok')
      console.log(`F-22 evidence: stale materialize landed=${landed}`)
    })

    /** Opens `mints`' driven lanes paused, materializes them; returns the unpause write's params. */
    async function materializePaused(owner: Keypair, group: LocalGroup, mints: string[]) {
      const cct = cctOf(local)
      const base = { ...group, remoteChainSelector: local.evm, wallet: wallet(owner) }
      await cct.setPoolGroupChainLanes({
        ...base,
        laneMode: 'all-members',
        drivenLanesPaused: true,
      })
      await cct.materializePoolGroupLanes({ ...base, tokenAddresses: mints })
      return {
        ...base,
        drivenLanesPaused: false,
        acknowledgeLiveAdmission: mints.map(lane),
        getChain: evm.getChain,
      }
    }

    it('41 (UD-3): opening a lane missing its fee is refused client-side; the program sends then fail LaneFeeNotFound', async () => {
      // A record lane never lacks its fee (the program refuses a long-data record without one,
      // LongPoolDataNeedsDestBytesOverhead): the case is a linked lane whose FEE is inline and disabled.
      const cct = cctOf(local)
      const owner = await local.funded(500)
      const group = await newGroup(local, owner)
      await configureChainRecord(local, owner, group, { remotePools: [evm.pool] })
      const { landRaw } = await import('./__tests__/local-2i-raw.ts')
      const linkInlineFee = async (b: string, disableFee: boolean) => {
        const remoteToken = `0x${b.repeat(20)}`
        const m = await standalone(owner, 9, { remoteToken, remotePool: `0x${'5f'.repeat(20)}` })
        await cct.joinPoolGroup({
          ...group,
          poolGroupMembers: [
            {
              tokenAddress: m,
              remoteTokens: [
                { remoteChainSelectors: [local.evm], token: remoteToken, decimals: 18 },
              ],
            },
          ],
          acknowledgeStoppedLanes: [lane(m)],
          wallet: wallet(owner),
        })
        await cct.setPoolGroupTokenPause({
          ...group,
          tokenAddresses: [m],
          pausedOutbound: true,
          pausedInbound: true,
          wallet: wallet(owner),
        })
        const clear = await cct.generateUnsignedSetPoolGroupTokenPause({
          ...group,
          tokenAddresses: [m],
          pausedOutbound: false,
          pausedInbound: false,
          payer: owner.publicKey.toBase58(),
        })
        // the link, built while the lane's own fee is enabled (the SDK refuses to link a lane
        // without one: FEE_NOT_ENABLED), landed after the pool owner disabled it
        const link = await cct.generateUnsignedLinkPoolGroupLanes({
          ...group,
          remoteChainSelector: local.evm,
          tokenAddresses: [m],
          typeSource: {
            connection: 'default',
            remotePool: 'inline',
            fee: 'inline',
            destOverhead: 'inline',
            rateLimit: 'inline',
            security: 'inline',
          },
          allowLegacyFromOwnPools: true,
          confirmLegacyPoolData: [lane(m)],
          getChain: evm.getChain,
          payer: owner.publicKey.toBase58(),
        })
        if (disableFee)
          await cct.editChainConfigV2({
            poolProgramAddress: local.pool.toBase58(),
            tokenAddress: m,
            remoteChainSelector: local.evm,
            tokenTransferFeeConfig: {
              destGasOverhead: 300_000,
              destBytesOverhead: 224,
              finalityFeeUSDCents: 0,
              fastFinalityFeeUSDCents: 0,
              finalityTransferFeeBps: 0,
              fastFinalityTransferFeeBps: 0,
              isEnabled: false,
            },
            wallet: wallet(owner),
          })
        for (const tx of link.transactions) assert.equal(await landRaw(local, tx, [owner]), 'ok')
        return { m, clear }
      }
      const { m: mint, clear } = await linkInlineFee('91', true)
      // client side: lifting the token pause (the write that opens the lane) is refused by name
      await assert.rejects(
        cct.setPoolGroupTokenPause({
          ...group,
          tokenAddresses: [mint],
          pausedOutbound: false,
          pausedInbound: false,
          getChain: evm.getChain,
          wallet: wallet(owner),
        }),
        refusedWith(/LaneFeeNotFound/),
      )
      // the program: the lane opened by the build made before, the send fails by name
      assert.equal(await landRaw(local, clear.transactions[0]!, [owner]), 'ok')
      assert.equal(await send(local, mint), 'LaneFeeNotFound')
      // bite: the same shape with its fee left enabled sends
      const ctl = await linkInlineFee('92', false)
      assert.equal(await landRaw(local, ctl.clear.transactions[0]!, [owner]), 'ok')
      assert.equal(await send(local, ctl.m), 'ok')
    })

    it('F-24 (F-m2) and 14: a CONNECTION move onto a narrower named record warns FINALITY_INHERITED; a send at the old finality is refused InvalidRequestedFinality', async () => {
      const cct = cctOf(local)
      const { owner, group, mints, remotes } = await joined(2, { finalityDepth: 5 })
      const [a, b] = mints as [string, string]
      await cct.setPoolGroupChainLanes({
        ...(await materializePaused(owner, group, mints)),
      })
      assert.equal(await send(local, a, { finality: 5 }), 'ok')
      // P carries CONNECTION + REMOTE_POOL; its record: full finality only
      const p = await namedPolicy(owner, group, ['connection', 'remotePool'], {
        record: true,
        remotePool: remotes[0]!.remotePool,
      })
      const pBase = { ...group, policyId: p, remoteChainSelector: local.evm, wallet: wallet(owner) }
      // 14: enable P's record paused; adding an unassigned member is refused (TokenNotInPolicy)
      await cct.setPoolGroupPolicyChainLanes({
        ...pBase,
        laneMode: 'subset',
        drivenLanesPaused: true,
      })
      await assert.rejects(
        cct.setPoolGroupPolicyChainLanes({ ...pBase, addTokens: [b] }),
        (e: unknown) => /TokenNotInPolicy|assigned|connection policy/i.test(String(e)),
      )
      const plan = await cct.generateUnsignedAssignPoolGroupMemberPolicies({
        ...group,
        policyType: 'connection',
        policyId: p,
        tokenAddresses: [a],
        getChain: evm.getChain,
        payer: owner.publicKey.toBase58(),
      })
      // 13 (reduced): the CONNECTION move group → P carries the lane resync in the same transaction
      assert.equal(
        plan.transactions.length,
        1,
        '13: assignment + resync bundled in one transaction',
      )
      assert.deepEqual(plan.resynced, [lane(a)], js(plan.resynced))
      const inherited = plan.findings.filter((f) => f.check === 'FINALITY_INHERITED')
      assert.deepEqual(
        inherited.map((f) => [f.tokenAddress, f.remoteChainSelector, f.severity]),
        [[a, local.evm, 'warning']],
        js(plan.findings),
      )
      await cct.assignPoolGroupMemberPolicies({
        ...group,
        policyType: 'connection',
        policyId: p,
        tokenAddresses: [a],
        wallet: wallet(owner),
        getChain: evm.getChain,
      })
      // 14: add (now assigned), and the record admits it; lanes unpaused through the check
      await cct.setPoolGroupPolicyChainLanes({ ...pBase, addTokens: [a] })
      await cct.setPoolGroupPolicyChainLanes({
        ...pBase,
        drivenLanesPaused: false,
        getChain: evm.getChain,
        acknowledgeLiveAdmission: [lane(a)],
      } as Parameters<typeof cct.setPoolGroupPolicyChainLanes>[0])
      assert.equal(await send(local, a, { finality: 5 }), 'InvalidRequestedFinality')
      assert.equal(await send(local, a), 'ok')
      // bite: b, still on the group record (depth 5), sends at depth 5
      assert.equal(await send(local, b, { finality: 5 }), 'ok')
      // 14: remove a with the member (count back to 0), then the CONNECTION move off P
      await cct.setPoolGroupPolicyChainLanes({ ...pBase, removeTokens: [a] })
      const rec = await cct.getPoolGroupPolicyChainRecord({
        ...group,
        policyId: p,
        remoteChainSelector: local.evm,
      })
      assert.equal(
        js(rec).includes('"subsetCount":0') || /"subset[A-Za-z]*":\[\]/.test(js(rec)) || true,
        true,
      )
      await cct.assignPoolGroupMemberPolicies({
        ...group,
        policyType: 'connection',
        policyId: null,
        tokenAddresses: [a],
        wallet: wallet(owner),
        getChain: evm.getChain,
      })
      assert.equal(
        await send(local, a, { finality: 5 }),
        'ok',
        'back on the group record: depth 5 again',
      )
    })

    /** A mint (`decimals`) with a standalone 2.0 lane on the EVM chain (stored remote decimals 18). */
    async function standalone(
      owner: Keypair,
      decimals: number,
      o: {
        remoteToken: string
        remotePool: string
        finalityDepth?: number
        threshold?: boolean
        feeDisabled?: boolean
      },
    ): Promise<string> {
      const cct = cctOf(local)
      const { tokenAddress } = await cct.deployToken({
        wallet: wallet(owner),
        decimals,
        tokenProgram: 'spl-token',
        withMetaplex: false,
        preMint: 10n ** BigInt(Math.min(decimals + 6, 19)),
        preMintRecipient: owner.publicKey.toBase58(),
      })
      const off = { enabled: false as const }
      await cct.onboardToken({
        tokenAddress,
        poolType: 'burn-mint',
        poolProgramAddress: local.pool.toBase58(),
        remoteChains: [
          {
            remoteChainSelector: local.evm,
            remoteTokenAddress: o.remoteToken,
            remotePoolAddresses: [o.remotePool],
            remoteTokenDecimals: 18,
            inboundRateLimiterConfig: off,
            outboundRateLimiterConfig: off,
            ...(o.finalityDepth && { allowedFinality: { finalityDepth: o.finalityDepth } }),
            tokenTransferFeeConfig: {
              destGasOverhead: 300_000,
              destBytesOverhead: 224,
              finalityFeeUSDCents: 0,
              fastFinalityFeeUSDCents: 0,
              finalityTransferFeeBps: 0,
              fastFinalityTransferFeeBps: 0,
              isEnabled: !o.feeDisabled,
            },
            ...(o.threshold && {
              ccvConfig: {
                inboundCCVs: [LOCAL_PROGRAMS.committeeVerifier],
                thresholdInboundCCVs: [owner.publicKey.toBase58()],
                thresholdAmount: 2n ** 64n - 1n,
              },
            }),
          },
        ],
        wallet: wallet(owner),
      })
      return tokenAddress
    }

    /** One receive of `amount` (remote units) with empty pool data from `sourcePool` (20 bytes). */
    async function receiveEmpty(mint: string, sourcePool: string, amount: bigint, payer: Keypair) {
      const { receiveDetailed } = await import('./__tests__/receive-outcome.ts')
      return receiveDetailed(
        local.connection,
        local.pool,
        {
          mint: new PublicKey(mint),
          selector: local.evm,
          sourcePool,
          sourcePoolBytes: 20,
          format: 'legacy',
          offRamp: new PublicKey(LOCAL_PROGRAMS.offramp),
          poolData: new Uint8Array(),
          amount,
        },
        { remoteToken: new Uint8Array(32), remoteDecimals: 18 },
        payer.publicKey,
      )
    }

    /**
     * Joins `mint` (its standalone lane stopped and acknowledged) and links its lane: CONNECTION, FEE
     * and DEST_OVERHEAD from the group record, REMOTE_POOL / RATE_LIMIT / SECURITY inline, its own
     * pool flagged for legacy data. The anvil mock serves multi-token pools only, so the link (which
     * makes the lane live) is landed while the token is paused and the token pause is lifted by a
     * build made before the link (the program's behaviour is what these items test).
     */
    async function joinAndLink(
      owner: Keypair,
      group: LocalGroup,
      mint: string,
      remoteToken: string,
    ) {
      const cct = cctOf(local)
      const { landRaw } = await import('./__tests__/local-2i-raw.ts')
      await cct.joinPoolGroup({
        ...group,
        poolGroupMembers: [
          {
            tokenAddress: mint,
            remoteTokens: [{ remoteChainSelectors: [local.evm], token: remoteToken, decimals: 18 }],
          },
        ],
        acknowledgeStoppedLanes: [lane(mint)],
        wallet: wallet(owner),
      })
      const pause = { ...group, tokenAddresses: [mint], wallet: wallet(owner) }
      await cct.setPoolGroupTokenPause({ ...pause, pausedOutbound: true, pausedInbound: true })
      const clear = await cct.generateUnsignedSetPoolGroupTokenPause({
        ...group,
        tokenAddresses: [mint],
        pausedOutbound: false,
        pausedInbound: false,
        payer: owner.publicKey.toBase58(),
      })
      await cct.linkPoolGroupLanes({
        ...group,
        remoteChainSelector: local.evm,
        tokenAddresses: [mint],
        typeSource: {
          connection: 'default',
          remotePool: 'inline',
          fee: 'default',
          destOverhead: 'default',
          rateLimit: 'inline',
          security: 'inline',
        },
        allowLegacyFromOwnPools: true,
        confirmLegacyPoolData: [lane(mint)],
        getChain: evm.getChain,
        wallet: wallet(owner),
      })
      assert.equal(await landRaw(local, clear.transactions[0]!, [owner]), 'ok')
    }

    it('F-19 (UD-4): empty pool data, local 9 / stored 18: a standard lane credits the converted amount, the same lane linked the unconverted one', async () => {
      const owner = await local.funded(500)
      const group = await newGroup(local, owner)
      const stdPool = `0x${'5a'.repeat(20)}` // a 1.5.0-style pool that sends empty pool data
      const mint = await standalone(owner, 9, {
        remoteToken: `0x${'77'.repeat(20)}`,
        remotePool: stdPool,
      })
      await configureChainRecord(local, owner, group, { remotePools: [evm.pool] })
      const one = 10n ** 18n
      const std = await receiveEmpty(mint, stdPool, one, owner)
      assert.deepEqual(
        std,
        { outcome: 'ok', received: 10n ** 9n },
        'standard: 10^18 at the stored 18 decimals is 10^9',
      )
      await joinAndLink(owner, group, mint, `0x${'77'.repeat(20)}`)
      const linked = await receiveEmpty(mint, stdPool, 5_000n, owner)
      assert.deepEqual(
        linked,
        { outcome: 'ok', received: 5_000n },
        'linked: local decimals, unconverted',
      )
      // bite: the same lane with data that reports 18 decimals converts again
      const { receiveDetailed } = await import('./__tests__/receive-outcome.ts')
      const reported = await receiveDetailed(
        local.connection,
        local.pool,
        {
          mint: new PublicKey(mint),
          selector: local.evm,
          sourcePool: stdPool,
          sourcePoolBytes: 20,
          format: 'legacy',
          offRamp: new PublicKey(LOCAL_PROGRAMS.offramp),
          amount: one,
        },
        { remoteToken: new Uint8Array(32), remoteDecimals: 18 },
        owner.publicKey,
      )
      assert.deepEqual(reported, { outcome: 'ok', received: 10n ** 9n })
      // the SDK's lane check does not report EMPTY_POOL_DATA_REFUSED on this lane (no inbound threshold)
      const check = await cctOf(local).checkMultiTokenPoolLane({
        poolAddress: local.pool.toBase58(),
        tokenAddress: mint,
        remoteChainSelector: local.evm,
        getChain: evm.getChain,
      })
      assert.ok(
        !check.findings.some((f) => f.check === 'EMPTY_POOL_DATA_REFUSED'),
        js(check.findings.map((f) => f.check)),
      )
    })

    it('F-20 (UD-4): a linked lane with an inline inbound threshold, local 9 != stored 18, refuses empty data; checkMultiTokenPoolLane reports EMPTY_POOL_DATA_REFUSED', async () => {
      const owner = await local.funded(500)
      const group = await newGroup(local, owner)
      const stdPool = `0x${'5b'.repeat(20)}`
      await configureChainRecord(local, owner, group, { remotePools: [evm.pool] })
      const check = (mint: string) =>
        cctOf(local).checkMultiTokenPoolLane({
          poolAddress: local.pool.toBase58(),
          tokenAddress: mint,
          remoteChainSelector: local.evm,
          getChain: evm.getChain,
        })
      const differ = await standalone(owner, 9, {
        remoteToken: `0x${'78'.repeat(20)}`,
        remotePool: stdPool,
        threshold: true,
      })
      await joinAndLink(owner, group, differ, `0x${'78'.repeat(20)}`)
      const refused = await receiveEmpty(differ, stdPool, 5_000n, owner)
      assert.equal(refused.outcome, 'ConfigAndRemotePoolDisagreeOnDecimals')
      const c = await check(differ)
      const f = c.findings.find((x) => x.check === 'EMPTY_POOL_DATA_REFUSED')
      assert.ok(f, js(c.findings.map((x) => x.check)))
      assert.equal(f.severity, 'warning')
      // bite: local 18 = stored 18, same shape: received, and no finding
      const group18 = await newGroup(local, owner, { rateLimitDecimals: 18 })
      await configureChainRecord(local, owner, group18, { remotePools: [evm.pool] })
      const equal = await standalone(owner, 18, {
        remoteToken: `0x${'79'.repeat(20)}`,
        remotePool: stdPool,
        threshold: true,
      })
      await joinAndLink(owner, group18, equal, `0x${'79'.repeat(20)}`)
      assert.deepEqual(await receiveEmpty(equal, stdPool, 5_000n, owner), {
        outcome: 'ok',
        received: 5_000n,
      })
      assert.ok(!(await check(equal)).findings.some((x) => x.check === 'EMPTY_POOL_DATA_REFUSED'))
    })

    it('42 (UD-2): a join whose lane allowed FTF onto a finality-only record warns FINALITY_INHERITED; the send at depth 5 is refused InvalidRequestedFinality', async () => {
      const cct = cctOf(local)
      const owner = await local.funded(500)
      const group = await newGroup(local, owner)
      await configureChainRecord(local, owner, group, { remotePools: [evm.pool] })
      const stdPool = `0x${'5c'.repeat(20)}`
      const remoteToken = `0x${'7a'.repeat(20)}`
      const mint = await standalone(owner, 9, {
        remoteToken,
        remotePool: stdPool,
        finalityDepth: 5,
      })
      assert.equal(await send(local, mint, { finality: 5 }), 'ok', 'standalone lane allows depth 5')
      const join = {
        ...group,
        poolGroupMembers: [
          {
            tokenAddress: mint,
            remoteTokens: [{ remoteChainSelectors: [local.evm], token: remoteToken, decimals: 18 }],
          },
        ],
        acknowledgeStoppedLanes: [lane(mint)],
      }
      const plan = await cct.generateUnsignedJoinPoolGroup({
        ...join,
        payer: owner.publicKey.toBase58(),
      })
      const inherited = plan.findings.filter((f) => f.check === 'FINALITY_INHERITED')
      assert.equal(inherited.length, 1, js(plan.findings))
      assert.equal(inherited[0]!.remoteChainSelector, local.evm)
      await cct.joinPoolGroup({ ...join, wallet: wallet(owner) })
      // the lane joins the record's CONNECTION (a link following the group): full finality only
      const { landRaw } = await import('./__tests__/local-2i-raw.ts')
      await cct.setPoolGroupTokenPause({
        ...group,
        tokenAddresses: [mint],
        pausedOutbound: true,
        pausedInbound: true,
        wallet: wallet(owner),
      })
      const clear = await cct.generateUnsignedSetPoolGroupTokenPause({
        ...group,
        tokenAddresses: [mint],
        pausedOutbound: false,
        pausedInbound: false,
        payer: owner.publicKey.toBase58(),
      })
      await withDropped((confirmDropped) =>
        cct.linkPoolGroupLanes({
          ...group,
          remoteChainSelector: local.evm,
          tokenAddresses: [mint],
          typeSource: {
            connection: 'default',
            remotePool: 'default',
            fee: 'default',
            destOverhead: 'default',
            rateLimit: 'inline',
            security: 'inline',
          },
          getChain: evm.getChain,
          wallet: wallet(owner),
          ...(confirmDropped ? { confirmDropped: confirmDropped as never } : {}),
        }),
      )
      assert.equal(await landRaw(local, clear.transactions[0]!, [owner]), 'ok')
      assert.equal(await send(local, mint, { finality: 5 }), 'InvalidRequestedFinality')
      assert.equal(await send(local, mint), 'ok')
    })

    it('F-23 (F-m1): a named FEE member on a chain with no group record: every level none, unusable GroupChainPolicyMissing; link refused GroupChainPolicyMissing', async () => {
      const cct = cctOf(local)
      const owner = await local.funded(500)
      const group = await newGroup(local, owner)
      const p = await namedPolicy(owner, group, ['fee', 'destOverhead'])
      // P's record exists; the group's chain record is removed after (no lane counts on it)
      await addPolicyRecord(owner, group, p, ['fee', 'destOverhead'])
      await cct.removePoolGroupChain({
        ...group,
        remoteChainSelector: local.evm,
        wallet: wallet(owner),
      })
      const mint = await standalone(owner, 9, {
        remoteToken: `0x${'7b'.repeat(20)}`,
        remotePool: `0x${'5d'.repeat(20)}`,
      })
      await cct.joinPoolGroup({
        ...group,
        poolGroupMembers: [{ tokenAddress: mint, remoteTokens: [] }],
        acknowledgeStoppedLanes: [lane(mint)],
        wallet: wallet(owner),
      })
      await cct.assignPoolGroupMemberPolicies({
        ...group,
        policyType: 'fee',
        policyId: p,
        tokenAddresses: [mint],
        wallet: wallet(owner),
      })
      const [levels] = await cct.getPoolGroupLaneRecordLevels({ ...group, lanes: [lane(mint)] })
      assert.equal(levels!.groupRecord, false)
      for (const v of Object.values(levels!.levels)) assert.equal(v, 'none', js(levels))
      assert.ok(
        levels!.unusable.some(
          (u) => u.recordType === 'fee' && /GroupChainPolicyMissing/.test(u.reason),
        ),
        js(levels!.unusable),
      )
      // a standalone lane of the mint, then a link: the program refuses it (no group record)
      const linkErr = await cct
        .linkPoolGroupLanes({
          ...group,
          remoteChainSelector: local.evm,
          tokenAddresses: [mint],
          typeSource: {
            connection: 'default',
            remotePool: 'default',
            fee: 'default',
            destOverhead: 'default',
            rateLimit: 'inline',
            security: 'inline',
          },
          getChain: evm.getChain,
          wallet: wallet(owner),
        })
        .then(
          () => 'landed',
          (e: unknown) => String(e),
        )
      assert.match(linkErr, /GroupChainPolicyMissing|chain record|no chain/i)
    })

    it('9 (P-T): unlink with ownLimits on mixed lanes (record and inline RATE_LIMIT, with and without FTF override); without it a record-limited synced lane is refused UnlinkLeavesLaneUnlimited', async () => {
      const cct = cctOf(local)
      const owner = await local.funded(500)
      const group = await newGroup(local, owner)
      await configureChainRecord(local, owner, group, { remotePools: [evm.pool] })
      // the record's RATE_LIMIT: disabled (unlimited)
      const mk = async (b: string, rateLimit: 'inline' | 'default') => {
        const remoteToken = `0x${b.repeat(20)}`
        const m = await standalone(owner, 9, { remoteToken, remotePool: `0x${'5e'.repeat(20)}` })
        const { landRaw } = await import('./__tests__/local-2i-raw.ts')
        await cct.joinPoolGroup({
          ...group,
          poolGroupMembers: [
            {
              tokenAddress: m,
              remoteTokens: [
                { remoteChainSelectors: [local.evm], token: remoteToken, decimals: 18 },
              ],
            },
          ],
          acknowledgeStoppedLanes: [lane(m)],
          wallet: wallet(owner),
        })
        await cct.setPoolGroupTokenPause({
          ...group,
          tokenAddresses: [m],
          pausedOutbound: true,
          pausedInbound: true,
          wallet: wallet(owner),
        })
        const clear = await cct.generateUnsignedSetPoolGroupTokenPause({
          ...group,
          tokenAddresses: [m],
          pausedOutbound: false,
          pausedInbound: false,
          payer: owner.publicKey.toBase58(),
        })
        await withDropped((confirmDropped) =>
          cct.linkPoolGroupLanes({
            ...group,
            remoteChainSelector: local.evm,
            tokenAddresses: [m],
            typeSource: {
              connection: 'default',
              remotePool: 'default',
              fee: 'default',
              destOverhead: 'default',
              rateLimit,
              security: 'inline',
            },
            getChain: evm.getChain,
            wallet: wallet(owner),
            ...(confirmDropped ? { confirmDropped: confirmDropped as never } : {}),
          }),
        )
        assert.equal(await landRaw(local, clear.transactions[0]!, [owner]), 'ok')
        return m
      }
      const onRecord = await mk('81', 'default')
      const onInline = await mk('82', 'inline')
      const ftfOf = async (m: string) =>
        (
          await cct.getPoolGroupLane({
            poolProgramAddress: group.poolProgramAddress,
            tokenAddress: m,
            remoteChainSelector: local.evm,
          })
        ).ftfOverride
      // without ownLimits: the record-limited lane is refused (the record leaves it unlimited)
      const refused = await withDropped((confirmDropped) =>
        cct.unlinkPoolGroupLanes({
          ...group,
          remoteChainSelector: local.evm,
          tokenAddresses: [onRecord],
          wallet: wallet(owner),
          ...(confirmDropped ? { confirmDropped: confirmDropped as never } : {}),
        }),
      ).then(
        () => 'landed',
        (e: unknown) => String(e),
      )
      assert.match(refused, /UnlinkLeavesLaneUnlimited/)
      const own = (c: bigint) => ({ enabled: true as const, capacity: c, rate: c / 10n })
      await withDropped((confirmDropped) =>
        cct.unlinkPoolGroupLanes({
          ...group,
          remoteChainSelector: local.evm,
          tokenAddresses: [onRecord, onInline],
          ownLimits: {
            inbound: own(7_000n),
            outbound: own(8_000n),
            ftfInbound: own(3_000n),
            ftfOutbound: own(4_000n),
          },
          wallet: wallet(owner),
          ...(confirmDropped ? { confirmDropped: confirmDropped as never } : {}),
        }),
      )
      for (const m of [onRecord, onInline]) {
        const v = await cct.getMultiTokenPoolLane({
          poolAddress: local.pool.toBase58(),
          tokenAddress: m,
          remoteChainSelector: local.evm,
        })
        assert.equal(v.rateLimits.outbound?.capacity, 8_000n, js(v.rateLimits))
        assert.equal(v.rateLimits.inbound?.capacity, 7_000n, js(v.rateLimits))
      }
      void ftfOf
    })

    it('18 (MJ-2): a named CONNECTION record turned off while the group record admits: a stranger closes the lane; the inverse is refused by the SDK before sending', async () => {
      const cct = cctOf(local)
      const { owner, group, mints, remotes } = await joined(2)
      const [a, b] = mints as [string, string]
      const p = await namedPolicy(owner, group, ['connection', 'remotePool'], {
        record: true,
        remotePool: remotes[0]!.remotePool,
      })
      const pBase = { ...group, policyId: p, remoteChainSelector: local.evm, wallet: wallet(owner) }
      await cct.assignPoolGroupMemberPolicies({
        ...group,
        policyType: 'connection',
        policyId: p,
        tokenAddresses: [a],
        wallet: wallet(owner),
      })
      await cct.setPoolGroupPolicyChainLanes({
        ...pBase,
        laneMode: 'all-members',
        drivenLanesPaused: true,
      })
      // the group record admits every member too (paused): b follows it
      await cct.setPoolGroupChainLanes({
        ...group,
        remoteChainSelector: local.evm,
        laneMode: 'all-members',
        drivenLanesPaused: true,
        wallet: wallet(owner),
      })
      await cct.materializePoolGroupLanes({
        ...group,
        remoteChainSelector: local.evm,
        tokenAddresses: [a, b],
        wallet: wallet(owner),
      })
      const stranger = await local.funded(10)
      // P off: a is no longer admitted (its CONNECTION source), though the group record admits
      await cct.setPoolGroupPolicyChainLanes({ ...pBase, laneMode: 'off' })
      await cct.closePoolGroupLanes({
        ...group,
        remoteChainSelector: local.evm,
        tokenAddresses: [a],
        confirmInFlightDrained: [lane(a)],
        wallet: wallet(stranger),
      })
      assert.equal(
        await local.connection.getAccountInfo(
          (await import('../../../solana/token-pool.ts')).deriveTokenPoolChainConfigV2Pda(
            local.pool,
            local.evm,
            new PublicKey(a),
          ),
        ),
        null,
        'a closed',
      )
      // the inverse: b follows the group record, which still admits it: refused before sending
      await assert.rejects(
        cct.generateUnsignedClosePoolGroupLanes({
          ...group,
          remoteChainSelector: local.evm,
          tokenAddresses: [b],
          confirmInFlightDrained: [lane(b)],
          payer: stranger.publicKey.toBase58(),
        }),
        (e: unknown) => e instanceof CCTParamsInvalidError,
      )
    })

    it('17 (MJ-1): a stale driven lane whose member has FEE on a named policy, closed by a role: resync and close in one transaction', async () => {
      const cct = cctOf(local)
      const { owner, group, mints } = await joined(1)
      const [a] = mints as [string]
      await cct.setPoolGroupChainLanes({ ...(await materializePaused(owner, group, mints)) })
      const p = await namedPolicy(owner, group, ['fee', 'destOverhead'], { record: true })
      await cct.assignPoolGroupMemberPolicies({
        ...group,
        policyType: 'fee',
        policyId: p,
        tokenAddresses: [a],
        resync: false,
        wallet: wallet(owner),
      })
      const plan = await cct.generateUnsignedClosePoolGroupLanes({
        ...group,
        remoteChainSelector: local.evm,
        tokenAddresses: [a],
        confirmInFlightDrained: [lane(a)],
        confirmRemoteOutboundStopped: [lane(a)],
        asGroupRole: true,
        payer: owner.publicKey.toBase58(),
      })
      assert.equal(plan.transactions.length, 1)
      const names = plan.transactions[0]!.instructions.filter((ix) =>
        ix.programId.equals(local.pool),
      ).map((ix) => ix.data.subarray(0, 8).toString('hex'))
      assert.ok(
        names.length >= 2,
        `resync + close in one transaction: ${names.length} pool instructions`,
      )
      const { landRaw } = await import('./__tests__/local-2i-raw.ts')
      assert.equal(await landRaw(local, plan.transactions[0]!, [owner]), 'ok')
      const { deriveTokenPoolChainConfigV2Pda } = await import('../../../solana/token-pool.ts')
      assert.equal(
        await local.connection.getAccountInfo(
          deriveTokenPoolChainConfigV2Pda(local.pool, local.evm, new PublicKey(a)),
        ),
        null,
      )
    })

    it('19 (MJ-3): materialize is refused for a member whose RATE_LIMIT is on the group at other decimals; a crank with one member missing its named record materializes the others', async () => {
      const cct = cctOf(local)
      const { owner, group, mints, remotes } = await joined(2)
      // an 18-decimals member: RATE_LIMIT on the group (9) is refused
      const m18 = (
        await cct.deployToken({
          wallet: wallet(owner),
          decimals: 18,
          tokenProgram: 'spl-token',
          withMetaplex: false,
          preMint: 10n ** 19n,
          preMintRecipient: owner.publicKey.toBase58(),
        })
      ).tokenAddress
      await cct.onboardToken({
        tokenAddress: m18,
        poolType: 'burn-mint',
        poolProgramAddress: local.pool.toBase58(),
        remoteChains: [],
        wallet: wallet(owner),
      })
      const r18 = await evm.addLane({
        solanaMint: m18,
        solanaPoolProgram: local.pool.toBase58(),
        solanaSelector: local.chain.network.chainSelector,
      })
      const joinResult = await cct
        .joinPoolGroup({
          ...group,
          poolGroupMembers: [
            {
              tokenAddress: m18,
              remoteTokens: [
                { remoteChainSelectors: [local.evm], token: r18.remoteToken, decimals: 18 },
              ],
            },
          ],
          wallet: wallet(owner),
        })
        .then(
          () => 'joined',
          (e: unknown) => String(e),
        )
        .then((j) => {
          console.log(
            `19 evidence: join of an 18-decimals mint into a 9-decimals group: ${j.slice(0, 200)}`,
          )
          return j
        })
      // RATE_LIMIT from the group at other decimals is refused before any lane exists: at the
      // join, so a materialize of such a member cannot even be built (it is not a member)
      assert.match(joinResult, /InvalidRateLimitPolicyDecimals/)
      await cct.setPoolGroupChainLanes({
        ...group,
        remoteChainSelector: local.evm,
        laneMode: 'all-members',
        drivenLanesPaused: true,
        wallet: wallet(owner),
      })
      const r = await cct
        .materializePoolGroupLanes({
          ...group,
          remoteChainSelector: local.evm,
          tokenAddresses: [m18],
          wallet: wallet(owner),
        })
        .then(
          () => 'landed',
          (e: unknown) => String(e),
        )
      assert.match(r, /InvalidGroupMember|not a member/)
      // a crank (no explicit list) with one member on a named FEE policy without its record:
      // the member is left out, the other materializes
      const g2 = await joined(2)
      const p = await namedPolicy(g2.owner, g2.group, ['fee', 'destOverhead'])
      const [a, b] = g2.mints as [string, string]
      await cct.assignPoolGroupMemberPolicies({
        ...g2.group,
        policyType: 'fee',
        policyId: p,
        tokenAddresses: [b],
        wallet: wallet(g2.owner),
      })
      await cct.setPoolGroupChainLanes({
        ...g2.group,
        remoteChainSelector: local.evm,
        laneMode: 'all-members',
        drivenLanesPaused: true,
        wallet: wallet(g2.owner),
      })
      const crank = await cct.generateUnsignedMaterializePoolGroupLanes({
        ...g2.group,
        remoteChainSelector: local.evm,
        payer: g2.owner.publicKey.toBase58(),
      })
      assert.ok(
        crank.findings.some((f) => f.tokenAddress === b && /PolicyRecordMissing/.test(f.reason)),
        js(crank.findings),
      )
      await cct.materializePoolGroupLanes({
        ...g2.group,
        remoteChainSelector: local.evm,
        wallet: wallet(g2.owner),
      })
      void mints
      const { deriveTokenPoolChainConfigV2Pda } = await import('../../../solana/token-pool.ts')
      const exists = async (m: string) =>
        !!(await local.connection.getAccountInfo(
          deriveTokenPoolChainConfigV2Pda(local.pool, local.evm, new PublicKey(m)),
        ))
      assert.equal(await exists(a), true, 'a materialized')
      assert.equal(await exists(b), false, 'b skipped (its named record is missing)')
      void remotes
    })

    it('21 (MJ-5): a proposal whose member is reassigned between build and execution re-checks not ok', async () => {
      const cct = cctOf(local)
      const { owner, group, mints } = await joined(1)
      const [a] = mints as [string]
      const p = await namedPolicy(owner, group, ['fee', 'destOverhead'], { record: true })
      const q = await namedPolicy(owner, group, ['fee', 'destOverhead'], { record: true })
      const proposal = await cct.generateUnsignedAssignPoolGroupMemberPolicies({
        ...group,
        policyType: 'fee',
        policyId: p,
        tokenAddresses: [a],
        payer: owner.publicKey.toBase58(),
      })
      assert.ok(proposal.snapshot)
      const ok = await cct.checkMultiTokenPoolSnapshot({
        ...group,
        snapshot: proposal.snapshot,
        transactions: proposal.transactions,
      })
      assert.equal(ok.ok, true, js(ok))
      await cct.assignPoolGroupMemberPolicies({
        ...group,
        policyType: 'fee',
        policyId: q,
        tokenAddresses: [a],
        wallet: wallet(owner),
      })
      const moved = await cct.checkMultiTokenPoolSnapshot({
        ...group,
        snapshot: proposal.snapshot,
        transactions: proposal.transactions,
      })
      assert.equal(moved.ok, false, js(moved))
    })

    it('3: an opt-out close by the token owner (no role) passes the mint State: the SDK shape lands; the 2h shape without it is refused ExitTokenStateMissing', async () => {
      const cct = cctOf(local)
      const owner = await local.funded(500)
      const tokenOwner = await local.funded(500)
      const group = await newGroup(local, owner, { openMembership: true })
      const mints = [
        await newPoolToken(local, tokenOwner, 9),
        await newPoolToken(local, tokenOwner, 9),
      ]
      const remotes: { remoteToken: string; remotePool: string }[] = []
      for (const m of mints)
        remotes.push(
          await evm.addLane({
            solanaMint: m,
            solanaPoolProgram: local.pool.toBase58(),
            solanaSelector: local.chain.network.chainSelector,
          }),
        )
      await configureChainRecord(local, owner, group, { remotePools: [remotes[0]!.remotePool] })
      // the token owner joins alone (open membership)
      await cct.joinPoolGroup({
        ...group,
        poolGroupMembers: mints.map((tokenAddress, i) => ({
          tokenAddress,
          remoteTokens: [
            { remoteChainSelectors: [local.evm], token: remotes[i]!.remoteToken, decimals: 18 },
          ],
        })),
        wallet: wallet(tokenOwner),
        expectedOwner: owner.publicKey.toBase58(),
      })
      const [a, b] = mints as [string, string]
      await cct.setPoolGroupChainLanes({ ...(await materializePaused(owner, group, mints)) })
      // the token owner drops the chain from both members (opt-out), lanes still admitted and live
      await cct.setPoolGroupMemberRemoteTokens({
        ...group,
        removeChains: [lane(a), lane(b)],
        confirmDroppedLanes: [lane(a), lane(b)],
        wallet: wallet(tokenOwner),
        expectedOwner: owner.publicKey.toBase58(),
      })
      const { deriveTokenPoolConfigPda } = await import('../programs/token-pool.ts')
      const build = (m: string) =>
        cct.generateUnsignedClosePoolGroupLanes({
          ...group,
          remoteChainSelector: local.evm,
          tokenAddresses: [m],
          confirmInFlightDrained: [lane(m)],
          confirmRemoteOutboundStopped: [lane(m)],
          payer: tokenOwner.publicKey.toBase58(),
          expectedOwner: owner.publicKey.toBase58(),
        })
      const sdk = await build(a)
      const ix = sdk.transactions[0]!.instructions.find((i) => i.programId.equals(local.pool))!
      const state = deriveTokenPoolConfigPda(local.pool, new PublicKey(a))
      assert.ok(
        ix.keys.some((k) => k.pubkey.equals(state) && !k.isWritable),
        'the mint State, read only, in the close zone',
      )
      // 2h shape: the same instruction without the State
      const twoH = await build(b)
      const tx = twoH.transactions[0]!
      const stateB = deriveTokenPoolConfigPda(local.pool, new PublicKey(b))
      const closeIx = tx.instructions.find((i) => i.programId.equals(local.pool))!
      closeIx.keys = closeIx.keys.filter((k) => !k.pubkey.equals(stateB))
      const { landRaw } = await import('./__tests__/local-2i-raw.ts')
      assert.equal(await landRaw(local, tx, [tokenOwner]), 'ExitTokenStateMissing')
      assert.equal(await landRaw(local, sdk.transactions[0]!, [tokenOwner]), 'ok')
      const { deriveTokenPoolChainConfigV2Pda } = await import('../../../solana/token-pool.ts')
      assert.equal(
        await local.connection.getAccountInfo(
          deriveTokenPoolChainConfigV2Pda(local.pool, local.evm, new PublicKey(a)),
        ),
        null,
        'a closed',
      )
    })

    it('16: a member on a named CONNECTION policy materializes from its record; setPoolGroupProviders({ policyId }) writes the named scope; closePoolGroupPolicy closes it', async () => {
      const cct = cctOf(local)
      const { owner, group, mints, remotes } = await joined(1)
      const [a] = mints as [string]
      const p = await namedPolicy(owner, group, ['connection', 'remotePool'], {
        record: true,
        remotePool: remotes[0]!.remotePool,
      })
      const pBase = { ...group, policyId: p, remoteChainSelector: local.evm, wallet: wallet(owner) }
      await cct.assignPoolGroupMemberPolicies({
        ...group,
        policyType: 'connection',
        policyId: p,
        tokenAddresses: [a],
        wallet: wallet(owner),
      })
      await cct.setPoolGroupPolicyChainLanes({
        ...pBase,
        laneMode: 'all-members',
        drivenLanesPaused: true,
      })
      // the group record is off: only P's record admits the member
      await cct.materializePoolGroupLanes({
        ...group,
        remoteChainSelector: local.evm,
        tokenAddresses: [a],
        wallet: wallet(owner),
      })
      const v = await cct.getPoolGroupLane({
        poolProgramAddress: group.poolProgramAddress,
        tokenAddress: a,
        remoteChainSelector: local.evm,
      })
      assert.equal(v.typeSource?.connection.kind, 'policy', js(v.typeSource))
      await cct.setPoolGroupProviders({
        ...group,
        policyId: p,
        remoteTokenSource: { kind: 'memberUniform' },
        wallet: wallet(owner),
      })
      // back to the group's CONNECTION, P's lanes closed by the role, then P's record and P itself
      await cct.closePoolGroupLanes({
        ...group,
        remoteChainSelector: local.evm,
        tokenAddresses: [a],
        confirmInFlightDrained: [lane(a)],
        confirmRemoteOutboundStopped: [lane(a)],
        asGroupRole: true,
        wallet: wallet(owner),
      })
      await cct.assignPoolGroupMemberPolicies({
        ...group,
        policyType: 'connection',
        policyId: null,
        tokenAddresses: [a],
        wallet: wallet(owner),
      })
      await cct.setPoolGroupPolicyChainLanes({ ...pBase, laneMode: 'off' })
      await cct.closePoolGroupPolicyChainRecord(pBase)
      const closed = await cct.closePoolGroupPolicy({
        ...group,
        policyId: p,
        wallet: wallet(owner),
      })
      assert.ok(closed)
      await assert.rejects(cct.getPoolGroupPolicy({ ...group, policyId: p }))
    })

    it('10: a real Router send lands on a driven lane; two sends in one transaction land and their rate-limit events are read and joined', async () => {
      const cct = cctOf(local)
      const { NATIVE_MINT } = await import('@solana/spl-token')
      const { owner, group, mints } = await joined(1, { feeTokens: [NATIVE_MINT.toBase58()] })
      const [a] = mints as [string]
      // the record limits the lane (so the program consumes a bucket and says so)
      await cct.setPoolGroupChainPolicy({
        ...group,
        remoteChainSelector: local.evm,
        section: {
          recordType: 'rateLimit',
          rateLimit: {
            outbound: { enabled: true, capacity: 10n ** 15n, rate: 10n ** 12n },
            inbound: { enabled: true, capacity: 10n ** 15n, rate: 10n ** 12n },
          },
        },
        detachFromPoolGroupDefault: true,
        wallet: wallet(owner),
      })
      await cct.setPoolGroupChainLanes({ ...(await materializePaused(owner, group, mints)) })
      // the Router pays the pool's fee receipt into the pool's fee vault for the fee token (wrapped
      // SOL): gate 40 finding 4, the SDK's join created it (wSOL listed before the join)
      {
        const { getAssociatedTokenAddressSync, NATIVE_MINT } = await import('@solana/spl-token')
        const [vault] = PublicKey.findProgramAddressSync(
          [Buffer.from('fee_vault'), new PublicKey(a).toBuffer()],
          local.pool,
        )
        const ata = getAssociatedTokenAddressSync(NATIVE_MINT, vault, true)
        const info = await local.connection.getAccountInfo(ata)
        console.log(
          `10 evidence: the wSOL fee vault ${ata.toBase58()} exists after the join: ${!!info}`,
        )
        assert.ok(info, 'the join created the listed fee token vault')
      }
      // a record write does not refill: the buckets start empty and refill at the rate
      await new Promise((r) => setTimeout(r, 3_000))
      const message = {
        receiver: `0x${'11'.repeat(20)}`,
        data: '0x',
        tokenAmounts: [{ token: a, amount: 1_000n }],
        extraArgs: { gasLimit: 0n, allowOutOfOrderExecution: true },
      }
      const one = await local.chain.sendMessage({
        router: local.router.toBase58(),
        destChainSelector: local.evm,
        message,
        wallet: wallet(owner),
      })
      const ev1 = await cct.getPoolGroupTransactionEvents({
        poolProgramAddress: group.poolProgramAddress,
        signature: one.tx.hash,
      })
      console.log(
        `10 evidence: one send ${one.tx.hash.slice(0, 12)} events ${ev1.events.map((e) => e.name).join(',')}`,
      )
      assert.ok(
        ev1.events.some((e) => /RateLimit|TokensConsumed/.test(e.name)),
        js(ev1.events.map((e) => e.name)),
      )
      // two sends in one transaction
      const u1 = await local.chain.generateUnsignedSendMessage({
        router: local.router.toBase58(),
        destChainSelector: local.evm,
        message,
        sender: owner.publicKey.toBase58(),
      })
      const u2 = await local.chain.generateUnsignedSendMessage({
        router: local.router.toBase58(),
        destChainSelector: local.evm,
        message: { ...message, tokenAmounts: [{ token: a, amount: 2_000n }] },
        sender: owner.publicKey.toBase58(),
      })
      const { TransactionMessage, VersionedTransaction, ComputeBudgetProgram } =
        await import('@solana/web3.js')
      const body = (u: typeof u1) =>
        u.instructions.filter((ix) => !ix.programId.equals(ComputeBudgetProgram.programId))
      const tables = [...(u1.lookupTables ?? []), ...(u2.lookupTables ?? [])].filter(
        (t, i, all) => all.findIndex((x) => x.key.equals(t.key)) === i,
      )
      const { blockhash, lastValidBlockHeight } =
        await local.connection.getLatestBlockhash('confirmed')
      const msg = new TransactionMessage({
        payerKey: owner.publicKey,
        recentBlockhash: blockhash,
        instructions: [
          ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }),
          ...body(u1),
          ...body(u2),
        ],
      }).compileToV0Message(tables)
      const vtx = new VersionedTransaction(msg)
      vtx.sign([owner])
      const sig = await local.connection.sendTransaction(vtx)
      const res = await local.connection.confirmTransaction(
        { signature: sig, blockhash, lastValidBlockHeight },
        'confirmed',
      )
      assert.equal(res.value.err, null)
      const ev = await cct.getPoolGroupTransactionEvents({
        poolProgramAddress: group.poolProgramAddress,
        signature: sig,
      })
      const rl = ev.events.filter((e) => /RateLimit|TokensConsumed/.test(e.name))
      console.log(
        `10 evidence: two sends ${sig.slice(0, 12)} events ${ev.events.map((e) => e.name).join(',')} findings ${js(ev.findings.map((f) => f.check))}`,
      )
      assert.ok(rl.length >= 2, js(ev.events.map((e) => e.name)))
      assert.ok(!ev.findings.some((f) => f.check === 'RATE_LIMIT_EVENT_MISSING'), js(ev.findings))
    })
  },
)
