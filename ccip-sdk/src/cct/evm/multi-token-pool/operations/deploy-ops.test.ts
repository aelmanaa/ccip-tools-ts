import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  ZeroAddress,
  getAddress,
  getCreateAddress,
  id,
  isError,
  makeError,
  zeroPadValue,
} from 'ethers'

import { CCIPBlockNotFoundError } from '../../../../errors/index.ts'
import type { EVMChain } from '../../../../evm/index.ts'
import type { UnsignedEVMTx } from '../../../../evm/types.ts'
import {
  CCTContractVersionUnsupportedError,
  CCTParamsInvalidError,
  CCTTxFailedError,
} from '../../../errors.ts'
import { latestBlock, noteMinedBlock } from '../../mined-block.ts'
import {
  type DeployMultiTokenPoolHooksParams,
  DeployMultiTokenPoolHooks,
} from '../../multi-token-pool-hooks/operations/deploy-multi-token-pool-hooks.ts'
import { DeployMultiTokenPoolProvider } from '../../multi-token-pool-providers/operations/deploy-multi-token-pool-provider.ts'
import { DeployPolicyStore } from '../../policy-store/operations/deploy-policy-store.ts'
import { DeployPoolConfigManager } from '../../pool-config-manager/operations/deploy-pool-config-manager.ts'
import { getMultiTokenPoolArtifact } from '../deploy-artifacts.ts'
import {
  CPS,
  FPS,
  OTHER,
  OWNER,
  PCM,
  RMN,
  ROUTER,
  SPS,
  TAR,
  defaultStack,
  stackChain,
} from '../stack.test.helpers.ts'
import { DeployMultiTokenPool } from './deploy-multi-token-pool.ts'

const EOA = getAddress('0x' + 'e0'.repeat(20))

const refusedAt = (param: string, reason?: RegExp) => (e: unknown) => {
  assert.ok(e instanceof CCTParamsInvalidError, String(e))
  assert.equal(e.context.param, param)
  if (reason) assert.match(String(e.context.reason), reason)
  return true
}

/** The init-code of a built deploy: the pinned bytecode, then the encoded constructor args. */
function initCode(tx: UnsignedEVMTx) {
  const [only] = tx.transactions
  assert.equal(only!.to ?? undefined, undefined, 'a deploy has no `to`')
  return String(only!.data)
}

describe('MTTP deploys (2.1.0-dev bytecode)', () => {
  it('deployPolicyStore: one op for the three stores, the callers as constructor args', async () => {
    const { chain, calls } = stackChain()
    const op = new DeployPolicyStore()
    await assert.rejects(op.generate(chain, { type: 'PolicyStore' as never }), refusedAt('type'))
    await assert.rejects(
      op.generate(chain, { type: 'FeePolicyStore', authorizedCallers: [PCM, PCM.toLowerCase()] }),
      refusedAt('authorizedCallers', /duplicate/),
    )
    assert.deepEqual(calls, [])
    for (const type of [
      'ConnectionPolicyStore',
      'FeePolicyStore',
      'SecurityPolicyStore',
    ] as const) {
      const data = initCode(await op.generate(chain, { type, authorizedCallers: [PCM] }))
      const { bytecode, iface } = getMultiTokenPoolArtifact(type)
      assert.ok(data.startsWith(bytecode))
      assert.equal(data.slice(bytecode.length), iface.encodeDeploy([[PCM]]).slice(2))
    }
  })

  it('deployPoolConfigManager: only another type is the wrong store; a version or a transport error is itself (E9 review M4)', async () => {
    const base = {
      tokenAdminRegistry: TAR,
      connectionPolicyStore: CPS,
      feePolicyStore: FPS,
      securityPolicyStore: SPS,
      sender: OWNER,
    }
    const op = new DeployPoolConfigManager()
    // the right store at a version the SDK does not support
    const versioned = defaultStack()
    versioned.stores[CPS]!.typeAndVersion = 'ConnectionPolicyStore 9.9.9'
    await assert.rejects(
      op.generate(stackChain(versioned).chain, base),
      (e: unknown) => e instanceof CCTContractVersionUnsupportedError,
    )
    // a transport error on one slot's read is the transport error, never "is not a store"
    await assert.rejects(
      op.generate(transportError(stackChain(defaultStack()).chain, FPS), base),
      (e: unknown) => isError(e, 'SERVER_ERROR'),
    )
    // a store of another type in the slot is the wrong store
    await assert.rejects(
      op.generate(stackChain(defaultStack()).chain, { ...base, feePolicyStore: SPS }),
      refusedAt('feePolicyStore', /is not a FeePolicyStore/),
    )
  })

  it('deployPoolConfigManager: checks each store slot and the Router registry; admin defaults to sender', async () => {
    const { chain, calls } = stackChain(defaultStack())
    const op = new DeployPoolConfigManager()
    const base = {
      tokenAdminRegistry: TAR,
      connectionPolicyStore: CPS,
      feePolicyStore: FPS,
      securityPolicyStore: SPS,
    }
    await assert.rejects(
      op.generate(chain, base),
      refusedAt('admin', /required when sender is omitted/),
    )
    assert.deepEqual(calls, [])
    await assert.rejects(
      op.generate(chain, { ...base, connectionPolicyStore: FPS, sender: OWNER }),
      refusedAt('connectionPolicyStore', /is not a ConnectionPolicyStore/),
    )
    await assert.rejects(
      op.generate(chain, { ...base, tokenAdminRegistry: OTHER, router: ROUTER, sender: OWNER }),
      refusedAt(
        'tokenAdminRegistry',
        /is not the registry every ramp of Router .*0x7[eE]7[eE].* reports/,
      ),
    )
    const data = initCode(await op.generate(chain, { ...base, router: ROUTER, sender: OWNER }))
    const { bytecode, iface } = getMultiTokenPoolArtifact('PoolConfigManager')
    assert.equal(
      data.slice(bytecode.length),
      iface.encodeDeploy([TAR, CPS, FPS, SPS, OWNER]).slice(2),
    )
  })

  it('C-8: on a zkSync VM chain every MTTP deploy is refused, unsigned or signed', async () => {
    const { chain } = stackChain()
    ;(chain.provider as unknown as { send: (m: string) => Promise<unknown> }).send = async (m) =>
      m === 'zks_L1ChainId' ? '0xaa36a7' : null
    const params = {
      type: 'BurnMintMultiTokenPool',
      router: ROUTER,
      rmnProxy: RMN,
      poolConfigManager: PCM,
    } as const
    const zk = (e: unknown) =>
      e instanceof CCTParamsInvalidError &&
      e.context.param === 'chain' &&
      /zkSync VM/.test(e.message)
    await assert.rejects(new DeployMultiTokenPool().generate(chain, params), zk)
    await assert.rejects(
      new DeployMultiTokenPool().execute(chain, { ...params, wallet: fakeSigner() }),
      zk,
    )
  })

  it('PX-E1: a deploy built with sender carries its estimate plus the MTTP margin', async () => {
    const { chain } = stackChain()
    ;(chain.provider as unknown as { estimateGas: () => Promise<bigint> }).estimateGas = async () =>
      5_000_000n
    const params = {
      type: 'BurnMintMultiTokenPool',
      router: ROUTER,
      rmnProxy: RMN,
      poolConfigManager: PCM,
    } as const
    const op = new DeployMultiTokenPool()
    assert.equal(
      (await op.generate(chain, { ...params, sender: OWNER })).transactions[0]!.gasLimit,
      6_000_000n,
    )
    assert.equal((await op.generate(chain, params)).transactions[0]!.gasLimit, undefined)
  })

  it('deployMultiTokenPool: rmnProxy, router and PCM required, encoded in constructor order', async () => {
    const { chain, calls } = stackChain()
    const op = new DeployMultiTokenPool()
    const params = {
      type: 'BurnMintMultiTokenPool',
      router: ROUTER,
      rmnProxy: RMN,
      poolConfigManager: PCM,
    } as const
    await assert.rejects(
      op.generate(chain, { ...params, rmnProxy: ZeroAddress }),
      refusedAt('rmnProxy'),
    )
    assert.deepEqual(calls, [])
    const data = initCode(await op.generate(chain, params))
    const { bytecode, iface } = getMultiTokenPoolArtifact('BurnMintMultiTokenPool')
    assert.equal(data.slice(bytecode.length), iface.encodeDeploy([RMN, ROUTER, PCM]).slice(2))
  })

  it('deployMultiTokenPoolProvider: SameAddress takes nothing, UID its factory', async () => {
    const chain = withFactory(stackChain().chain, OTHER, 'answers')
    const op = new DeployMultiTokenPoolProvider()
    await assert.rejects(
      op.generate(chain, {
        type: 'FactoryTokenWithUIDPoolDataProvider',
        tokenFactory: ZeroAddress,
      }),
      refusedAt('tokenFactory'),
    )
    const same = initCode(
      await op.generate(chain, { type: 'SameAddressRemoteTokenAddressProvider' }),
    )
    assert.equal(same, getMultiTokenPoolArtifact('SameAddressRemoteTokenAddressProvider').bytecode)
    const uid = initCode(
      await op.generate(chain, {
        type: 'FactoryTokenWithUIDPoolDataProvider',
        tokenFactory: OTHER,
      }),
    )
    const { bytecode, iface } = getMultiTokenPoolArtifact('FactoryTokenWithUIDPoolDataProvider')
    assert.equal(uid.slice(bytecode.length), iface.encodeDeploy([OTHER]).slice(2))
  })

  it('deployMultiTokenPoolProvider (UID): refuses a factory with no code, and one that does not answer tokenAddress (E9 review M3)', async () => {
    const op = new DeployMultiTokenPoolProvider()
    const uid = { type: 'FactoryTokenWithUIDPoolDataProvider', tokenFactory: OTHER } as const
    await assert.rejects(
      op.generate(withFactory(stackChain().chain, OTHER, 'no-code'), uid),
      refusedAt('tokenFactory', /deployed token factory contract, not an EOA/),
    )
    await assert.rejects(
      op.generate(withFactory(stackChain().chain, OTHER, 'reverts'), uid),
      refusedAt('tokenFactory', /does not answer tokenAddress\(bytes32\)/),
    )
  })

  it('deployMultiTokenPoolHooks: a blocklist on the base hooks and an EOA engine are refused', async () => {
    const state = defaultStack()
    state.eoas = [EOA]
    const { chain } = stackChain(state)
    const op = new DeployMultiTokenPoolHooks()
    const base: DeployMultiTokenPoolHooksParams = {
      type: 'MultiTokenPoolHooks',
      allowlist: [],
      authorizedCallers: [OTHER],
    }
    await assert.rejects(
      op.generate(chain, { ...base, blocklist: OTHER }),
      refusedAt('blocklist', /ExternalBlocklist only/),
    )
    await assert.rejects(
      op.generate(chain, { ...base, policyEngine: EOA }),
      refusedAt('policyEngine', /deployed policy engine contract, not an EOA/),
    )
    const data = initCode(await op.generate(chain, base))
    const { bytecode, iface } = getMultiTokenPoolArtifact('MultiTokenPoolHooks')
    assert.equal(
      data.slice(bytecode.length),
      iface.encodeDeploy([[], ZeroAddress, [OTHER]]).slice(2),
    )
    const ext = initCode(
      await op.generate(chain, {
        ...base,
        type: 'MultiTokenPoolHooksExternalBlocklist',
        blocklist: OTHER,
      }),
    )
    const blocklist = getMultiTokenPoolArtifact('MultiTokenPoolHooksExternalBlocklist')
    assert.equal(
      ext.slice(blocklist.bytecode.length),
      blocklist.iface.encodeDeploy([[], ZeroAddress, OTHER, [OTHER]]).slice(2),
    )
  })
})

describe('deployMultiTokenPoolHooks: the allowlist (C3, chainlink-ccip fafa17ca)', () => {
  it('takes exactly [ZeroAddress] as enabled with no member; refuses zero beside members', async () => {
    const { chain } = stackChain(defaultStack())
    const op = new DeployMultiTokenPoolHooks()
    const base: DeployMultiTokenPoolHooksParams = {
      type: 'MultiTokenPoolHooks',
      allowlist: [ZeroAddress],
      authorizedCallers: [OTHER],
    }
    const data = initCode(await op.generate(chain, base))
    const { bytecode, iface } = getMultiTokenPoolArtifact('MultiTokenPoolHooks')
    assert.equal(
      data.slice(bytecode.length),
      iface.encodeDeploy([[ZeroAddress], ZeroAddress, [OTHER]]).slice(2),
    )
    await assert.rejects(
      op.generate(chain, { ...base, allowlist: [ZeroAddress, OTHER] }),
      refusedAt('allowlist[0]', /./),
    )
    await assert.rejects(
      op.generate(chain, { ...base, allowlist: [ZeroAddress, ZeroAddress] }),
      refusedAt('allowlist[0]', /./),
    )
  })
})

const SENDER = getAddress('0x' + '5e'.repeat(20))
const DEPLOYED = getCreateAddress({ from: SENDER, nonce: 0 })

/** A signer whose deployment mines at the CREATE address of (SENDER, nonce 0), as main's tests. */
function fakeSigner() {
  return {
    signTransaction: () => Promise.resolve('0x'),
    getAddress: () => Promise.resolve(SENDER),
    populateTransaction: (tx: unknown) => Promise.resolve({ ...(tx as object) }),
    sendTransaction: () =>
      Promise.resolve({
        hash: '0x' + 'ab'.repeat(32),
        wait: () => Promise.resolve({ status: 1, contractAddress: DEPLOYED }),
      }),
  }
}

/** The stack stub, with the nonce hooks `execute` uses. */
/**
 * The stub chain with a token factory at `factory`: it answers `tokenAddress(bytes32)` with the zero
 * address, has no code, or has code and reverts.
 */
function withFactory<C extends EVMChain>(
  chain: C,
  factory: string,
  mode: 'answers' | 'no-code' | 'reverts',
): C {
  const provider = chain.provider as unknown as {
    getCode: (a: string, b?: number) => Promise<string>
    call: (tx: { to: string; data: string }) => Promise<string>
  }
  const [getCode, call] = [provider.getCode.bind(provider), provider.call.bind(provider)]
  const SELECTOR = id('tokenAddress(bytes32)').slice(0, 10)
  provider.getCode = async (a, b) =>
    getAddress(a) === factory ? (mode === 'no-code' ? '0x' : '0x6080') : getCode(a, b)
  provider.call = async (tx) => {
    if (getAddress(tx.to) !== factory || !tx.data.startsWith(SELECTOR)) return call(tx)
    if (mode === 'reverts') throw makeError('execution reverted', 'CALL_EXCEPTION')
    return zeroPadValue('0x', 32)
  }
  return chain
}

/** Runs `build` on a fresh stub and asserts it made no RPC, whatever it threw. */
async function beforeAnyRpc(build: (chain: EVMChain) => Promise<unknown>): Promise<unknown> {
  const { chain, calls } = stackChain()
  try {
    return await build(chain)
  } finally {
    assert.deepEqual(calls, [], 'refused before any RPC')
  }
}

/** The stub with every read of `address` (a call, or `typeAndVersion`) failing on transport. */
function transportError<C extends EVMChain>(chain: C, address: string): C {
  const provider = chain.provider as unknown as {
    call: (tx: { to: string; data: string }) => Promise<string>
  }
  const call = provider.call.bind(provider)
  provider.call = async (tx) =>
    getAddress(tx.to) === address
      ? Promise.reject(makeError('rate limited', 'SERVER_ERROR'))
      : call(tx)
  const typeAndVersion = chain.typeAndVersion.bind(chain)
  Object.assign(chain, {
    typeAndVersion: (a: string) =>
      getAddress(a) === address
        ? Promise.reject(makeError('rate limited', 'SERVER_ERROR'))
        : typeAndVersion(a),
  })
  return chain
}

function executingChain() {
  const { chain } = stackChain(defaultStack())
  const provider = chain.provider as unknown as {
    call: (tx: { to: string; data: string }) => Promise<string>
  }
  const call = provider.call.bind(provider)
  const SELECTOR = id('getAllowListEnabled()').slice(0, 10)
  provider.call = async (tx) =>
    getAddress(tx.to) === DEPLOYED && tx.data.startsWith(SELECTOR)
      ? // the hooks report the allowlist on, as the verification cases deploy with `[OWNER]`
        zeroPadValue('0x01', 32)
      : call(tx)
  return Object.assign(chain, { nextNonce: async () => 0, rollbackNonce: () => {} })
}

describe('MTTP deploys: the verification field (contract name + encoded constructor args)', () => {
  const wallet = fakeSigner()
  const cases = [
    ...(['ConnectionPolicyStore', 'FeePolicyStore', 'SecurityPolicyStore'] as const).map(
      (type) => ({
        name: `deployPolicyStore (${type})`,
        run: (c: EVMChain) =>
          new DeployPolicyStore().execute(c, { type, authorizedCallers: [PCM], wallet }),
        contract: type,
        args: [[PCM]],
      }),
    ),
    {
      name: 'deployMultiTokenPoolHooks (base)',
      run: (c: EVMChain) =>
        new DeployMultiTokenPoolHooks().execute(c, {
          type: 'MultiTokenPoolHooks',
          allowlist: [OWNER],
          authorizedCallers: [PCM],
          wallet,
        }),
      contract: 'MultiTokenPoolHooks',
      args: [[OWNER], ZeroAddress, [PCM]],
    },
    {
      name: 'deployPoolConfigManager',
      run: (c: EVMChain) =>
        new DeployPoolConfigManager().execute(c, {
          tokenAdminRegistry: TAR,
          connectionPolicyStore: CPS,
          feePolicyStore: FPS,
          securityPolicyStore: SPS,
          admin: OWNER,
          wallet,
        }),
      contract: 'PoolConfigManager',
      args: [TAR, CPS, FPS, SPS, OWNER],
    },
    {
      name: 'deployMultiTokenPool',
      run: (c: EVMChain) =>
        new DeployMultiTokenPool().execute(c, {
          type: 'BurnMintMultiTokenPool',
          router: ROUTER,
          rmnProxy: RMN,
          poolConfigManager: PCM,
          wallet,
        }),
      contract: 'BurnMintMultiTokenPool',
      args: [RMN, ROUTER, PCM],
    },
    {
      name: 'deployMultiTokenPoolProvider (UID)',
      run: (c: EVMChain) =>
        new DeployMultiTokenPoolProvider().execute(withFactory(c, OTHER, 'answers'), {
          type: 'FactoryTokenWithUIDPoolDataProvider',
          tokenFactory: OTHER,
          wallet,
        }),
      contract: 'FactoryTokenWithUIDPoolDataProvider',
      args: [OTHER],
    },
    {
      name: 'deployMultiTokenPoolProvider (SameAddress)',
      run: (c: EVMChain) =>
        new DeployMultiTokenPoolProvider().execute(c, {
          type: 'SameAddressRemoteTokenAddressProvider',
          wallet,
        }),
      contract: 'SameAddressRemoteTokenAddressProvider',
      args: [],
    },
    {
      name: 'deployMultiTokenPoolHooks (external blocklist)',
      run: (c: EVMChain) =>
        new DeployMultiTokenPoolHooks().execute(c, {
          type: 'MultiTokenPoolHooksExternalBlocklist',
          allowlist: [OWNER],
          blocklist: OTHER,
          authorizedCallers: [PCM],
          wallet,
        }),
      contract: 'MultiTokenPoolHooksExternalBlocklist',
      args: [[OWNER], ZeroAddress, OTHER, [PCM]],
    },
  ] as const

  for (const { name, run, contract, args } of cases)
    it(`${name}: names ${contract} and carries its encoded constructor args`, async () => {
      const result = await run(executingChain())
      assert.equal(result.contractAddress, DEPLOYED)
      const { iface } = getMultiTokenPoolArtifact(contract)
      const encoded = iface.encodeDeploy(args as unknown as unknown[])
      assert.deepEqual(result.verification, { contract, encodedConstructorArgs: encoded })
    })
})

describe('MTTP deploys: every guard refuses at its param (E9 review M5)', () => {
  const pool = {
    type: 'BurnMintMultiTokenPool',
    router: ROUTER,
    rmnProxy: RMN,
    poolConfigManager: PCM,
  } as const
  const pcm = {
    tokenAdminRegistry: TAR,
    connectionPolicyStore: CPS,
    feePolicyStore: FPS,
    securityPolicyStore: SPS,
    sender: OWNER,
  }
  const hooks: DeployMultiTokenPoolHooksParams = {
    type: 'MultiTokenPoolHooksExternalBlocklist',
    allowlist: [],
    authorizedCallers: [OTHER],
  }
  const cases: [string, () => Promise<unknown>, string, RegExp?][] = [
    [
      'V2 pool router zero',
      () =>
        new DeployMultiTokenPool().generate(stackChain().chain, { ...pool, router: ZeroAddress }),
      'router',
    ],
    [
      'V3 pool PCM zero, before any RPC',
      () =>
        beforeAnyRpc((chain) =>
          new DeployMultiTokenPool().generate(chain, { ...pool, poolConfigManager: ZeroAddress }),
        ),
      'poolConfigManager',
    ],
    [
      'V5 pool type',
      () =>
        new DeployMultiTokenPool().generate(stackChain().chain, {
          ...pool,
          type: 'LockReleaseMultiTokenPool' as never,
        }),
      'type',
    ],
    [
      'V7 PCM last slot checked',
      () =>
        new DeployPoolConfigManager().generate(stackChain(defaultStack()).chain, {
          ...pcm,
          securityPolicyStore: FPS,
        }),
      'securityPolicyStore',
      /is not a SecurityPolicyStore/,
    ],
    [
      'V12 PCM registry zero, before any RPC',
      () =>
        beforeAnyRpc((chain) =>
          new DeployPoolConfigManager().generate(chain, {
            ...pcm,
            tokenAdminRegistry: ZeroAddress,
          }),
        ),
      'tokenAdminRegistry',
    ],
    [
      'V13 PCM store zero, before any RPC',
      async () => {
        const { chain, calls } = stackChain()
        await new DeployPoolConfigManager()
          .generate(chain, { ...pcm, feePolicyStore: ZeroAddress })
          .finally(() => assert.deepEqual(calls, [], 'refused before any RPC'))
      },
      'feePolicyStore',
    ],
    [
      'V14 PCM admin zero',
      () =>
        new DeployPoolConfigManager().generate(stackChain().chain, { ...pcm, admin: ZeroAddress }),
      'admin',
    ],
    [
      'V16 hooks blocklist without code',
      () => {
        const state = defaultStack()
        state.eoas = [EOA]
        return new DeployMultiTokenPoolHooks().generate(stackChain(state).chain, {
          ...hooks,
          blocklist: EOA,
        })
      },
      'blocklist',
    ],
    [
      'V19 hooks allowlist duplicate',
      () =>
        new DeployMultiTokenPoolHooks().generate(stackChain().chain, {
          ...hooks,
          allowlist: [OTHER, OTHER],
        }),
      'allowlist',
    ],
    [
      'V20 hooks callers zero',
      () =>
        new DeployMultiTokenPoolHooks().generate(stackChain().chain, {
          ...hooks,
          authorizedCallers: [ZeroAddress],
        }),
      'authorizedCallers',
    ],
    [
      'V21 hooks type',
      () =>
        new DeployMultiTokenPoolHooks().generate(stackChain().chain, {
          ...hooks,
          type: 'Hooks' as never,
        }),
      'type',
    ],
    [
      'V22 hooks policy engine address',
      () =>
        new DeployMultiTokenPoolHooks().generate(stackChain().chain, {
          ...hooks,
          policyEngine: '0x12',
        }),
      'policyEngine',
    ],
    [
      'm4 PCM registry of another type',
      () =>
        new DeployPoolConfigManager().generate(stackChain(defaultStack()).chain, {
          ...pcm,
          tokenAdminRegistry: OTHER,
        }),
      'tokenAdminRegistry',
      /is not a TokenAdminRegistry/,
    ],
    [
      'm5 pool PCM of another type',
      () =>
        new DeployMultiTokenPool().generate(stackChain(defaultStack()).chain, {
          ...pool,
          poolConfigManager: CPS,
        }),
      'poolConfigManager',
      /is not a PoolConfigManager/,
    ],
    [
      'V24 provider type',
      () =>
        new DeployMultiTokenPoolProvider().generate(stackChain().chain, {
          type: 'UIDProvider' as never,
        }),
      'type',
    ],
  ]
  for (const [name, run, param, reason] of cases)
    it(`${name}: refused at ${param}`, async () => {
      await assert.rejects(run(), (e: unknown) => {
        assert.ok(e instanceof CCTParamsInvalidError, String(e))
        assert.match(String(e.context.param), new RegExp(`^${param}(\\[|$)`))
        if (reason) assert.match(String(e.context.reason), reason)
        return true
      })
    })

  it('V27 a deploy records the block it mined in: a node behind it is refused after the deploy', async () => {
    const chain = executingChain()
    const provider = chain.provider as unknown as Record<string, unknown>
    const head = Number(await (provider.getBlockNumber as () => Promise<number>)())
    provider.getTransactionReceipt = async () => ({ blockNumber: head + 100 })
    provider.send = async (method: string) =>
      method === 'eth_blockNumber' ? '0x' + head.toString(16) : null
    await new DeployMultiTokenPoolProvider().execute(chain, {
      type: 'SameAddressRemoteTokenAddressProvider',
      wallet: fakeSigner(),
    })
    await assert.rejects(latestBlock(chain), (e: unknown) => e instanceof CCIPBlockNotFoundError)
  })

  it('N3/N7 a transport error on the factory probe or the pool PCM read is itself, never a params refusal', async () => {
    const isTransport = (e: unknown) =>
      isError(e, 'SERVER_ERROR') && !(e instanceof CCTParamsInvalidError)
    // N3: the factory has code, and its tokenAddress probe fails on transport
    const probe = withFactory(stackChain().chain, OTHER, 'answers')
    await assert.rejects(
      new DeployMultiTokenPoolProvider().generate(transportError(probe, OTHER), {
        type: 'FactoryTokenWithUIDPoolDataProvider',
        tokenFactory: OTHER,
      }),
      isTransport,
    )
    // N7: the pool's PCM type read fails on transport
    await assert.rejects(
      new DeployMultiTokenPool().generate(
        transportError(stackChain(defaultStack()).chain, PCM),
        pool,
      ),
      isTransport,
    )
  })

  it('N6 the PCM deploy waits for the read-after-write floor: a node behind it is refused', async () => {
    const { chain } = stackChain(defaultStack())
    const provider = chain.provider as unknown as Record<string, unknown>
    const head = Number(await (provider.getBlockNumber as () => Promise<number>)())
    provider.send = async (method: string) =>
      method === 'eth_blockNumber' ? '0x' + head.toString(16) : null
    noteMinedBlock(chain, head + 100)
    await assert.rejects(
      new DeployPoolConfigManager().generate(chain, pcm),
      (e: unknown) => e instanceof CCIPBlockNotFoundError,
    )
  })

  it('the PCM and pool type reads go to the read-after-write floor block, not latest', async () => {
    for (const [build, at] of [
      [(c: EVMChain) => new DeployPoolConfigManager().generate(c, pcm), [TAR, FPS, CPS, SPS]],
      [(c: EVMChain) => new DeployMultiTokenPool().generate(c, pool), [PCM]],
    ] as const) {
      const { chain } = stackChain(defaultStack())
      const provider = chain.provider as unknown as {
        call: (tx: { to: string; data: string; blockTag?: unknown }) => Promise<string>
        getBlockNumber: () => Promise<number>
      }
      const floor = await provider.getBlockNumber()
      const tags = new Map<string, unknown>()
      const call = provider.call.bind(provider)
      provider.call = (tx) => {
        if (tx.data === id('typeAndVersion()').slice(0, 10))
          tags.set(getAddress(tx.to), tx.blockTag)
        return call(tx)
      }
      await build(chain)
      for (const a of at) assert.equal(tags.get(getAddress(a)), floor, `${a} read at the floor`)
    }
  })
})

describe('deployMultiTokenPoolHooks: the allowlist flag read back (C3)', () => {
  it('refuses a deployment whose hooks report another allowlist flag', async () => {
    // an empty allowlist expects the flag off; the stub's hooks report it on
    {
      await assert.rejects(
        new DeployMultiTokenPoolHooks().execute(executingChain(), {
          type: 'MultiTokenPoolHooks',
          allowlist: [],
          authorizedCallers: [OTHER],
          wallet: fakeSigner(),
        }),
        (e: unknown) => e instanceof CCTTxFailedError && /allowlistEnabled true/.test(e.message),
      )
    }
  })
})
