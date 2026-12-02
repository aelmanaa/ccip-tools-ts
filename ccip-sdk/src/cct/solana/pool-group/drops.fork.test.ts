/**
 * Live P5-S4 on a Surfpool fork of Solana Devnet: the A21 refusal names every lane that drops a
 * trusted remote pool. The P3/P4 group 7MsUX86t… has three driven lanes toward Sepolia that take
 * CONNECTION from the chain record; one of them (S2) takes RATE_LIMIT inline and FEE from a named
 * policy, as in the live run. A second pool is added to the record, then its removal is built
 * without `confirmDropped`.
 *
 * Run: `with-private-rpcs.sh node --test src/cct/solana/pool-group/drops.fork.test.ts`
 */

import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'

import { Wallet as AnchorWallet } from '@coral-xyz/anchor'
import { Keypair, LAMPORTS_PER_SOL, PublicKey } from '@solana/web3.js'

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
} from '../../../solana/__tests__/surfpool.ts'
import { SolanaChain } from '../../../solana/index.ts'
import { CCTParamsInvalidError } from '../../errors.ts'
import { SolanaTokenManager } from '../index.ts'
import { allRoles, setGroupRolesOnFork } from './roles.test.helpers.ts'

const PROGRAM = '22P6h4QV5wswBX63KCncFGctC9dyVRMjykBBDdhwXjg7'
const GROUP = '7MsUX86t1XDNjKdc9HvsLwUXp9QUuQr4Li24jmXm8Uge'
const MINTS = [
  'MUAnj6dbi7yodkPb4SdbKuXNSJ4oNsEnqzhefERpEfh',
  'JCMg8XvZdnXogvzRX8V13Knk4xTjetJbd4aypGYfiHrF',
  'HsUNbCpweDtLPfbnFuGok2TYEFe8kJA39dKUcWMGxB7e',
]
const EXTRA_POOL = '0x91b33bfc6B7E4ee5511BB654e9f93b6d3e72671b'
const SEPOLIA = networkInfo('ethereum-testnet-sepolia').chainSelector
const PORT = 18_979

describe(
  'live P5-S4: the A21 refusal names every dropping lane (Devnet fork)',
  { skip: !isSurfpoolAvailable(), timeout: 900_000 },
  () => {
    const fork: { surfpool?: SurfpoolInstance; connection?: SolanaChain['connection'] } = {}
    const admin = Keypair.generate()
    let cct: SolanaTokenManager
    let getChain: ChainGetter
    const ref = { poolProgramAddress: PROGRAM, poolGroupAddress: GROUP }
    before(async () => {
      const started = await startFork({ upstreamUrl: rpcEndpoint('RPC_SOLANA_DEVNET'), port: PORT })
      Object.assign(fork, started)
      const chain = new SolanaChain(started.connection, networkInfo('solana-devnet'), {
        apiClient: null,
      })
      cct = SolanaTokenManager.fromChain(chain)
      const sig = await started.connection.requestAirdrop(admin.publicKey, 10 * LAMPORTS_PER_SOL)
      await started.connection.confirmTransaction(sig)
      const owner = (await cct.getPoolGroup(ref)).owner
      await setGroupRolesOnFork(
        started.connection,
        new PublicKey(GROUP),
        allRoles(admin.publicKey),
        new PublicKey(owner),
      )
      const sepolia = await EVMChain.fromUrl(await reachableRpcEndpoint('RPC_SEPOLIA'))
      getChain = async (selector) => {
        if (selector === SEPOLIA) return sepolia
        throw new CCTParamsInvalidError('test', 'getChain', `no RPC for ${selector}`)
      }
    })
    after(() => stopFork(fork))

    it('names all three lanes, the one on an inline RATE_LIMIT and a FEE policy included', async () => {
      const wallet = new AnchorWallet(admin)
      const opts = { ...ref, getChain, wallet }
      // S2 as in the live run: RATE_LIMIT inline, FEE from a named policy
      const policy = await cct.createPoolGroupPolicy({ ...opts, classes: ['fee'] })
      const policyId = Number(Reflect.get(policy, 'policyId'))
      await cct.initPoolGroupPolicyChainRecord({ ...opts, policyId, remoteChainSelector: SEPOLIA })
      // the policy's fee covers the long pool data the lane sends, as the record's does
      const { fee } = (await cct.getPoolGroupChain({ ...ref, remoteChainSelector: SEPOLIA })).policy
      await cct.editPoolGroupPolicyChainRecord({
        ...opts,
        policyId,
        remoteChainSelector: SEPOLIA,
        section: { policyClass: 'fee', tokenTransferFeeConfig: fee.tokenTransferFeeConfig },
        detachFromPolicyDefault: true,
      })
      await cct.assignPoolGroupLanePolicies({
        ...opts,
        remoteChainSelector: SEPOLIA,
        tokenAddresses: [MINTS[1]!],
        classSource: {
          connection: { kind: 'default' },
          fee: { kind: 'policy', policyId },
          rateLimit: { kind: 'inline' },
          security: { kind: 'default' },
        },
      })
      const record = await cct.getPoolGroupChain({ ...ref, remoteChainSelector: SEPOLIA })
      const pools = record.policy.connection.remotePools
      await cct.setPoolGroupChainPolicy({
        ...opts,
        remoteChainSelector: SEPOLIA,
        section: {
          policyClass: 'connection',
          connection: {
            remotePools: [...pools, { address: EXTRA_POOL, allowLegacyPoolData: false }],
          },
        },
      })
      const refusal = await cct
        .generateUnsignedSetPoolGroupChainPolicy({
          ...ref,
          getChain,
          remoteChainSelector: SEPOLIA,
          section: { policyClass: 'connection', connection: { remotePools: pools } },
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
