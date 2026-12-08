/**
 * TEST-ONLY: a stand-in EVM remote side for the local-validator suites (S11 gate 40). The Solana
 * lane check (`checkMultiTokenPoolLane`, and every write's live check through `getChain`) reads the
 * remote side of a lane from an `EVMChain`; this starts `anvil` as Sepolia (chain id 11155111) and
 * deploys canned contracts that answer exactly those reads, so a local lane has a known, clean
 * remote side:
 * - a multi-token pool (`BurnMintMultiTokenPool 2.1.0`, `getPoolConfigManager`);
 * - its PoolConfigManager (`PoolConfigManager 2.1.0`, `getStaticConfig` naming the registry, and the
 *   lane-view batches: token config, connection, record levels, fees, rate limiter states,
 *   verification);
 * - a TokenAdminRegistry (`TokenAdminRegistry 1.5.0`, `getTokenConfig` naming the pool);
 * - one canned contract per remote token, so each has code.
 *
 * Each contract is a `Canned` responder (Solidity in the gate's scratch `evm-mock/src/Canned.sol`,
 * solc 0.8.24, bytecode below): it returns the bytes set for the exact calldata, else for the
 * selector, else reverts `CannedUnknown(bytes4)`. The answers are ABI-encoded here with the SDK's own
 * ABIs, so the reads decode them exactly as they decode a real stack.
 *
 * The lane back of each added lane trusts the Solana serving pool (the mint's pool `State` PDA) with long pool
 * data, sends long data, has no hook, no CCVs, no provider (so it sends `0x` and accepts `0x`), and
 * has the rate limits passed (disabled by default). Single-lane batch reads are keyed by calldata,
 * so several lanes can coexist; a multi-lane batch falls back to the last lane added.
 */

import { type ChildProcess, spawn } from 'node:child_process'
import { createServer } from 'node:net'

import { PublicKey } from '@solana/web3.js'
import { ContractFactory, Interface, JsonRpcProvider, getAddress } from 'ethers'

import type { ChainGetter } from '../../../../chain.ts'
import TokenAdminRegistry_ABI from '../../../../evm/abi/TokenAdminRegistry_1_5.ts'
import { EVMChain } from '../../../../evm/index.ts'
import { networkInfo } from '../../../../networks.ts'
import MULTI_TOKEN_POOL_ABI from '../../../evm/artifacts/abi/V2_1_0_DEV/burn-mint-multi-token-pool.ts'
import POOL_CONFIG_MANAGER_ABI from '../../../evm/artifacts/abi/V2_1_0_DEV/pool-config-manager.ts'
import { ANY_FINALITY_CONFIG } from '../../../evm/multi-token-pool/contracts.ts'
import { encodeRemoteAddress } from '../../../remote-address.ts'
import { deriveTokenPoolConfigPda } from '../../programs/token-pool.ts'

/** `Canned` (solc 0.8.24, see the file comment). */
const CANNED_ABI = ['function __cannedSet(bytes key, bytes data)']
const CANNED_BYTECODE =
  '0x608060405234801561000f575f80fd5b506109578061001d5f395ff3fe608060405234801561000f575f80fd5b506004361061002d575f3560e01c80634155ccda146102a75761002e565b5b5f3660605f838360405161004392919061046a565b6040518091039020905060015f8281526020019081526020015f205f9054906101000a900460ff161561010f575f808281526020019081526020015f20805461008b906104af565b80601f01602080910402602001604051908101604052809291908181526020018280546100b7906104af565b80156101025780601f106100d957610100808354040283529160200191610102565b820191905f5260205f20905b8154815290600101906020018083116100e557829003601f168201915b505050505091505061029c565b5f84849061011d9190610520565b905060035f827bffffffffffffffffffffffffffffffffffffffffffffffffffffffff19167bffffffffffffffffffffffffffffffffffffffffffffffffffffffff191681526020019081526020015f205f9054906101000a900460ff161561025f5760025f827bffffffffffffffffffffffffffffffffffffffffffffffffffffffff19167bffffffffffffffffffffffffffffffffffffffffffffffffffffffff191681526020019081526020015f2080546101da906104af565b80601f0160208091040260200160405190810160405280929190818152602001828054610206906104af565b80156102515780601f1061022857610100808354040283529160200191610251565b820191905f5260205f20905b81548152906001019060200180831161023457829003601f168201915b50505050509250505061029c565b806040517f73442950000000000000000000000000000000000000000000000000000000008152600401610293919061058d565b60405180910390fd5b915050805190602001f35b6102c160048036038101906102bc919061060f565b6102c3565b005b600484849050036103b157818160025f8787906102e09190610520565b7bffffffffffffffffffffffffffffffffffffffffffffffffffffffff19167bffffffffffffffffffffffffffffffffffffffffffffffffffffffff191681526020019081526020015f209182610338929190610854565b50600160035f86869061034b9190610520565b7bffffffffffffffffffffffffffffffffffffffffffffffffffffffff19167bffffffffffffffffffffffffffffffffffffffffffffffffffffffff191681526020019081526020015f205f6101000a81548160ff021916908315150217905550610428565b81815f8087876040516103c592919061046a565b604051809103902081526020019081526020015f2091826103e7929190610854565b506001805f86866040516103fc92919061046a565b604051809103902081526020019081526020015f205f6101000a81548160ff0219169083151502179055505b50505050565b5f81905092915050565b828183375f83830152505050565b5f610451838561042e565b935061045e838584610438565b82840190509392505050565b5f610476828486610446565b91508190509392505050565b7f4e487b71000000000000000000000000000000000000000000000000000000005f52602260045260245ffd5b5f60028204905060018216806104c657607f821691505b6020821081036104d9576104d8610482565b5b50919050565b5f82905092915050565b5f7fffffffff0000000000000000000000000000000000000000000000000000000082169050919050565b5f82821b905092915050565b5f61052b83836104df565b8261053681356104e9565b92506004821015610576576105717fffffffff0000000000000000000000000000000000000000000000000000000083600403600802610514565b831692505b505092915050565b610587816104e9565b82525050565b5f6020820190506105a05f83018461057e565b92915050565b5f80fd5b5f80fd5b5f80fd5b5f80fd5b5f80fd5b5f8083601f8401126105cf576105ce6105ae565b5b8235905067ffffffffffffffff8111156105ec576105eb6105b2565b5b602083019150836001820283011115610608576106076105b6565b5b9250929050565b5f805f8060408587031215610627576106266105a6565b5b5f85013567ffffffffffffffff811115610644576106436105aa565b5b610650878288016105ba565b9450945050602085013567ffffffffffffffff811115610673576106726105aa565b5b61067f878288016105ba565b925092505092959194509250565b7f4e487b71000000000000000000000000000000000000000000000000000000005f52604160045260245ffd5b5f819050815f5260205f209050919050565b5f6020601f8301049050919050565b5f6008830261070a7fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff82610514565b6107148683610514565b95508019841693508086168417925050509392505050565b5f819050919050565b5f819050919050565b5f61075861075361074e8461072c565b610735565b61072c565b9050919050565b5f819050919050565b6107718361073e565b61078561077d8261075f565b8484546106db565b825550505050565b5f90565b61079961078d565b6107a4818484610768565b505050565b5b818110156107c7576107bc5f82610791565b6001810190506107aa565b5050565b601f82111561080c576107dd816106ba565b6107e6846106cc565b810160208510156107f5578190505b610809610801856106cc565b8301826107a9565b50505b505050565b5f82821c905092915050565b5f61082c5f1984600802610811565b1980831691505092915050565b5f610844838361081d565b9150826002028217905092915050565b61085e83836104df565b67ffffffffffffffff8111156108775761087661068d565b5b61088182546104af565b61088c8282856107cb565b5f601f8311600181146108b9575f84156108a7578287013590505b6108b18582610839565b865550610918565b601f1984166108c7866106ba565b5f5b828110156108ee578489013582556001820191506020850194506020810190506108c9565b8683101561090b5784890135610907601f89168261081d565b8355505b6001600288020188555050505b5050505050505056fea2646970667358221220a68e76afeadc695b49f5cd2f345d4c9bc88791ca98203fd9e123289cfa9d9a4a64736f6c63430008180033'

export const SEPOLIA = networkInfo('ethereum-testnet-sepolia').chainSelector

const TYPE_AND_VERSION = new Interface(['function typeAndVersion() view returns (string)'])
const pcmIface = new Interface(POOL_CONFIG_MANAGER_ABI)
const poolIface = new Interface(MULTI_TOKEN_POOL_ABI)
const tarIface = new Interface(TokenAdminRegistry_ABI)

/** A rate-limit bucket of the lane back (disabled by default). */
export type MockBucket = { isEnabled: boolean; capacity: bigint; rate: bigint }
const OFF: MockBucket = { isEnabled: false, capacity: 0n, rate: 0n }

/** One lane of the mock: a remote token on the EVM side, the lane back toward Solana. */
export type AddMockLaneOpts = {
  /** The Solana mint (base58) this EVM token pairs with. */
  solanaMint: string
  /**
   * The Solana pool program (base58): the lane back trusts the mint's pool `State` PDA under it,
   * the serving pool the Solana lane check compares (`read.pool.address`).
   */
  solanaPoolProgram: string
  /** The Solana chain's selector (the lane back's remote chain). */
  solanaSelector: bigint
  /** The EVM token's decimals; default 18. */
  decimals?: number
  /** The lane back's outbound bucket (EVM → Solana), which the Solana inbound check compares with. */
  outbound?: MockBucket
  inbound?: MockBucket
  /** What the lane back sends: `long` (a multi-token pool's default) or `legacy`. */
  sends?: 'long' | 'legacy'
}

/** A running mock remote. */
export type EvmRemoteMock = {
  rpcUrl: string
  chain: EVMChain
  /** Answers Sepolia with {@link chain}; any other selector throws. */
  getChain: ChainGetter
  /** The multi-token pool every lane is served by (checksummed). */
  pool: string
  poolConfigManager: string
  registry: string
  /** Adds a lane; returns the remote token (an address with code) and the pool to trust. */
  addLane(opts: AddMockLaneOpts): Promise<{ remoteToken: string; remotePool: string }>
  stop(): Promise<void>
}

async function freePort(): Promise<number> {
  const server = createServer()
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  await new Promise((resolve) => server.close(resolve))
  return typeof address === 'object' && address ? address.port : 0
}

/** A full bucket (tokens = capacity), refilled now. */
const bucketTuple = (b: MockBucket) => [b.capacity, 0, b.isEnabled, b.capacity, b.rate]

/** Starts anvil as Sepolia and deploys the canned stack (pool, PCM, registry). */
export async function startEvmRemote(opts: { port?: number } = {}): Promise<EvmRemoteMock> {
  const port = opts.port ?? (await freePort())
  const child: ChildProcess = spawn(
    'anvil',
    ['--port', String(port), '--chain-id', '11155111', '--silent'],
    { stdio: 'ignore' },
  )
  const rpcUrl = `http://127.0.0.1:${port}`
  const provider = new JsonRpcProvider(rpcUrl, 11155111, { staticNetwork: true })
  const abort = new AbortController()
  try {
    let up = false
    for (let i = 0; i < 100 && !up; i++) {
      await new Promise((r) => setTimeout(r, 100))
      up = await provider.getBlockNumber().then(
        () => true,
        () => false,
      )
    }
    if (!up) throw new Error('anvil did not start')
    // anvil's first dev account, unlocked on the node: no key in this file
    const signer = await provider.getSigner(0)
    const factory = new ContractFactory(CANNED_ABI, CANNED_BYTECODE, signer)
    const deploy = async () => {
      const c = await factory.deploy()
      await c.waitForDeployment()
      return getAddress(await c.getAddress())
    }
    const set = async (target: string, key: string, data: string) => {
      const tx = await signer.sendTransaction({
        to: target,
        data: new Interface(CANNED_ABI).encodeFunctionData('__cannedSet', [key, data]),
      })
      await tx.wait()
    }
    const tv = (s: string) => TYPE_AND_VERSION.encodeFunctionResult('typeAndVersion', [s])
    const selector = (iface: Interface, name: string) => iface.getFunction(name)!.selector

    const [pool, pcm, registry] = [await deploy(), await deploy(), await deploy()]
    await set(
      pool,
      TYPE_AND_VERSION.getFunction('typeAndVersion')!.selector,
      tv('BurnMintMultiTokenPool 2.1.0'),
    )
    await set(
      pool,
      selector(poolIface, 'getPoolConfigManager'),
      poolIface.encodeFunctionResult('getPoolConfigManager', [pcm]),
    )
    await set(
      pcm,
      TYPE_AND_VERSION.getFunction('typeAndVersion')!.selector,
      tv('PoolConfigManager 2.1.0'),
    )
    await set(
      pcm,
      selector(pcmIface, 'getStaticConfig'),
      pcmIface.encodeFunctionResult('getStaticConfig', [registry, pcm, pcm, pcm]),
    )
    await set(
      registry,
      TYPE_AND_VERSION.getFunction('typeAndVersion')!.selector,
      tv('TokenAdminRegistry 1.5.0'),
    )

    const chain = await EVMChain.fromUrl(rpcUrl, {
      abort: abort.signal,
      apiClient: null,
      // the fetch layer logs every request at debug
      logger: { debug() {}, info() {}, warn: console.warn, error: console.error },
    })
    const getChain: ChainGetter = (id) => {
      if (BigInt(networkInfo(id).chainSelector) !== SEPOLIA)
        return Promise.reject(new Error(`the mock serves Sepolia only, not ${id}`))
      return Promise.resolve(chain)
    }

    /** Sets a PCM batch answer for one lane: by its exact calldata, and as the selector default. */
    const setBatch = async (name: string, args: unknown[], result: unknown[]) => {
      const data = pcmIface.encodeFunctionResult(name, result)
      await set(pcm, pcmIface.encodeFunctionData(name, args), data)
      await set(pcm, selector(pcmIface, name), data)
    }

    return {
      rpcUrl,
      chain,
      getChain,
      pool,
      poolConfigManager: pcm,
      registry,
      async addLane(lane) {
        const remoteToken = await deploy()
        const owner = await signer.getAddress()
        const tokenConfig = tarIface.encodeFunctionResult('getTokenConfig', [
          [owner, '0x0000000000000000000000000000000000000000', pool],
        ])
        await set(
          registry,
          tarIface.encodeFunctionData('getTokenConfig', [remoteToken]),
          tokenConfig,
        )
        const key = [[remoteToken, lane.solanaSelector]]
        await setBatch(
          'getTokenConfigBatch',
          [[remoteToken]],
          [
            [
              [
                true,
                lane.decimals ?? 18,
                0,
                '0x00000000',
                pool,
                '0x0000000000000000000000000000000000000000',
                [lane.solanaSelector],
                ...Array<string>(6).fill(`0x${'00'.repeat(32)}`),
              ],
            ],
          ],
        )
        await setBatch(
          'getLaneConnectionBatch',
          [key],
          [
            [
              [
                true,
                false,
                false,
                false,
                false,
                false,
                false,
                false,
                lane.sends === 'legacy',
                encodeRemoteAddress(lane.solanaMint),
                [
                  [
                    encodeRemoteAddress(
                      deriveTokenPoolConfigPda(
                        new PublicKey(lane.solanaPoolProgram),
                        new PublicKey(lane.solanaMint),
                      ).toBase58(),
                    ),
                    false,
                  ],
                ],
              ],
            ],
          ],
        )
        // every record type inline (level 1): the lane exists
        await setBatch('getLaneRecordLevelBatch', [key], [[1], [1], [1], [1], [1], [1]])
        await setBatch(
          'getTokenTransferFeeConfigBatch',
          [key],
          [[[300_000, 192, 0, 0, 0, 0, true]]],
        )
        await setBatch(
          'getCurrentRateLimiterStateBatch',
          [key],
          [
            [
              [
                bucketTuple(lane.outbound ?? OFF),
                bucketTuple(lane.inbound ?? OFF),
                bucketTuple(OFF),
                bucketTuple(OFF),
              ],
            ],
          ],
        )
        await setBatch(
          'getLaneVerificationBatch',
          [key, ANY_FINALITY_CONFIG],
          [['0x0000000000000000000000000000000000000000'], [[]], [[]]],
        )
        return { remoteToken, remotePool: pool }
      },
      async stop() {
        abort.abort()
        provider.destroy()
        child.kill('SIGTERM')
        await new Promise((r) => setTimeout(r, 300))
        if (child.exitCode === null) child.kill('SIGKILL')
      },
    }
  } catch (err) {
    abort.abort()
    provider.destroy()
    child.kill('SIGKILL')
    throw err
  }
}
