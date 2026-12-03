/**
 * Live P5-S4 on a Surfpool fork of Solana Devnet: the A21 refusal names every lane that drops a
 * trusted remote pool. The test builds its own pool group on the fork (live campaigns keep changing
 * the Devnet groups): three fresh mints with pools, a group created with a Sepolia chain record that
 * trusts one remote pool, and three driven lanes that take CONNECTION from the record; one of them
 * (S2) takes RATE_LIMIT inline and FEE from a named policy, as in the live run. A second pool is
 * added to the record, then its removal is built without `confirmDropped`.
 *
 * Run: `with-private-rpcs.sh node --test src/cct/solana/pool-group/drops.fork.test.ts`
 */

import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'

import { Wallet as AnchorWallet } from '@coral-xyz/anchor'
import { Keypair, LAMPORTS_PER_SOL } from '@solana/web3.js'

import '../../../index.ts'
import { reachableRpcEndpoint, rpcEndpoint } from '../../../../../scripts/test-endpoints.ts'
import type { ChainGetter } from '../../../chain.ts'
import { EVMChain } from '../../../evm/index.ts'
import { networkInfo } from '../../../networks.ts'
import {
  type SurfpoolInstance,
  isSurfpoolAvailable,
  startFork,
  stopFork,
  surfnetRequest,
} from '../../../solana/__tests__/surfpool.ts'
import { SolanaChain } from '../../../solana/index.ts'
import { CCTParamsInvalidError } from '../../errors.ts'
import { SolanaTokenManager } from '../index.ts'
import { forkTo2h, has2hBinary } from './__tests__/fork-2h.ts'
import { POOL_GROUP_ROLES } from './types.ts'

const PROGRAM = '22P6h4QV5wswBX63KCncFGctC9dyVRMjykBBDdhwXjg7'
const POOL = '0x8a8b3f1c2d4e5f60718293a4b5c6d7e8f9012345'
const EXTRA_POOL = '0x91b33bfc6B7E4ee5511BB654e9f93b6d3e72671b'
const SEPOLIA = networkInfo('ethereum-testnet-sepolia').chainSelector
const PORT = 18_979

describe(
  'live P5-S4: the A21 refusal names every dropping lane (Devnet fork, own pool group)',
  { skip: !isSurfpoolAvailable() || !has2hBinary(), timeout: 1_800_000 },
  () => {
    const fork: { surfpool?: SurfpoolInstance; connection?: SolanaChain['connection'] } = {}
    const admin = Keypair.generate()
    const MINTS: string[] = []
    let cct: SolanaTokenManager
    let getChain: ChainGetter
    let ref: { poolProgramAddress: string; poolGroupAddress: string }
    before(async () => {
      const started = await startFork({ upstreamUrl: rpcEndpoint('RPC_SOLANA_DEVNET'), port: PORT })
      Object.assign(fork, started)
      const chain = new SolanaChain(started.connection, networkInfo('solana-devnet'), {
        apiClient: null,
      })
      cct = SolanaTokenManager.fromChain(chain)
      // S8a: the fork runs the 2h program, the fixture groups migrated (the shared 2h setup)
      await forkTo2h(chain)
      const sig = await started.connection.requestAirdrop(admin.publicKey, 50 * LAMPORTS_PER_SOL)
      await started.connection.confirmTransaction(sig)
      const sepolia = await EVMChain.fromUrl(await reachableRpcEndpoint('RPC_SEPOLIA'))
      getChain = async (selector) => {
        if (selector === SEPOLIA) return sepolia
        throw new CCTParamsInvalidError('test', 'getChain', `no RPC for ${selector}`)
      }
      const wallet = new AnchorWallet(admin)
      // 22P6h4 allows no self-served pools: on the fork, the admin deploys them as its authority
      await surfnetRequest(started.connection, 'surfnet_setProgramAuthority', [
        PROGRAM,
        admin.publicKey.toBase58(),
      ])
      for (let i = 0; i < 3; i++) {
        const { tokenAddress } = await cct.deployToken({ decimals: 9, withMetaplex: false, wallet })
        await cct.onboardToken({
          tokenAddress,
          poolType: 'burn-mint',
          poolProgramAddress: PROGRAM,
          remoteChains: [],
          wallet,
        })
        MINTS.push(tokenAddress)
      }
      // a new group whose Sepolia record trusts POOL; the admin holds every role
      const poolGroupId = Keypair.generate().publicKey.toBase58()
      const params = {
        poolProgramAddress: PROGRAM,
        poolGroupId,
        tokens: MINTS.map((tokenAddress, i) => ({
          tokenAddress,
          remoteTokens: [
            {
              remoteChainSelector: SEPOLIA,
              remoteTokenAddress: `0x${(0xd000 + i).toString(16).padStart(40, '0')}`,
              remoteTokenDecimals: 18,
            },
          ],
        })),
        getChain,
        wallet,
        solana: {
          create: {
            rateLimitDecimals: 9,
            initialRoles: Object.fromEntries(
              POOL_GROUP_ROLES.map((r) => [r, [admin.publicKey.toBase58()]]),
            ),
            chains: [
              {
                remoteChainSelector: SEPOLIA,
                laneMode: 'all-members' as const,
                // 2h: a record gains pools in the long format only (G8), whose pool data the
                // enabled fee's destination overhead must cover
                sections: [
                  {
                    recordType: 'destOverhead' as const,
                    destGasOverhead: 90_000,
                    destBytesOverhead: 224,
                  },
                  { recordType: 'fee' as const, isEnabled: true },
                  {
                    recordType: 'remotePool' as const,
                    remotePools: [POOL],
                    poolDataFormat: 'long' as const,
                  },
                ],
              },
            ],
          },
        },
      }
      // the first run creates the group; joins wait for a fee recipient (N1)
      let run = await cct.onboardMultiTokenPoolTokens(params)
      const { poolGroupAddress } = run
      assert.ok(poolGroupAddress, 'the run created the group')
      ref = { poolProgramAddress: PROGRAM, poolGroupAddress }
      await cct.setPoolGroupFeeRecipient({
        ...ref,
        feeRecipient: admin.publicKey.toBase58(),
        wallet,
      })
      const landed = run.steps.map((st) => st.id)
      run = await cct.onboardMultiTokenPoolTokens({
        ...params,
        runId: run.runId,
        landedStepIds: landed,
      })
      // the lanes exist (behind the chain pause); the lane check may refuse fresh mints
      const lanes = await cct.getPoolGroupLanes({ ...ref, remoteChainSelector: SEPOLIA })
      assert.equal(lanes.length, 3, run.blockedBy?.reason ?? '')
    })
    after(() => stopFork(fork))

    it('names all three lanes, the one on an inline RATE_LIMIT and a FEE policy included', async () => {
      const wallet = new AnchorWallet(admin)
      const opts = { ...ref, getChain, wallet }
      // S2 as in the live run: RATE_LIMIT inline, FEE from a named policy
      const policy = await cct.createPoolGroupPolicy({
        ...opts,
        recordTypes: ['fee', 'destOverhead'],
      })
      const policyId = Number(Reflect.get(policy, 'policyId'))
      await cct.initPoolGroupPolicyChainRecord({ ...opts, policyId, remoteChainSelector: SEPOLIA })
      // the policy's fee covers the long pool data the lane sends, as the record's does
      const { fee } = (await cct.getPoolGroupChain({ ...ref, remoteChainSelector: SEPOLIA })).policy
      const { destGasOverhead, destBytesOverhead, ...feeFields } = fee.tokenTransferFeeConfig
      for (const section of [
        { recordType: 'destOverhead', destGasOverhead, destBytesOverhead },
        { recordType: 'fee', ...feeFields },
      ] as const)
        await cct.editPoolGroupPolicyChainRecord({
          ...opts,
          policyId,
          remoteChainSelector: SEPOLIA,
          section,
          detachFromPolicyDefault: true,
        })
      await cct.assignPoolGroupLanePolicies({
        ...opts,
        remoteChainSelector: SEPOLIA,
        tokenAddresses: [MINTS[1]!],
        typeSource: {
          connection: { kind: 'default' },
          remotePool: { kind: 'default' },
          fee: { kind: 'policy', policyId },
          destOverhead: { kind: 'policy', policyId },
          rateLimit: { kind: 'inline' },
          security: { kind: 'default' },
        },
      })
      const record = await cct.getPoolGroupChain({ ...ref, remoteChainSelector: SEPOLIA })
      const pools = record.policy.connection.remotePools.map((p) => p.address)
      await cct.setPoolGroupChainPolicy({
        ...opts,
        remoteChainSelector: SEPOLIA,
        section: { recordType: 'remotePool', remotePools: [...pools, EXTRA_POOL] },
      })
      const refusal = await cct
        .generateUnsignedSetPoolGroupChainPolicy({
          ...ref,
          getChain,
          remoteChainSelector: SEPOLIA,
          section: { recordType: 'remotePool', remotePools: pools },
          payer: admin.publicKey.toBase58(),
        })
        .then(
          () => undefined,
          (e: unknown) => e,
        )
      assert.ok(
        refusal instanceof CCTParamsInvalidError && refusal.context.param === 'confirmDropped',
        String(refusal),
      )
      for (const mint of MINTS) assert.match(refusal.message, new RegExp(mint), mint)
    })
  },
)
