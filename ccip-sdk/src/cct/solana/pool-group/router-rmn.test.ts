/**
 * `setMultiTokenPoolRouter` and `setPoolGroupMemberRmn` (audit 2026-12-06 C F1): the program's
 * signer rule (the upgrade authority owning the pool, `allowed_admin_modify_token_pool`), the
 * default-key refusal (`InvalidInputs`), the membership check, the new Router's registry and
 * OffRamps, the instruction's accounts, and the snapshot re-check.
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { type VersionedTransaction, Keypair, PublicKey, SYSVAR_CLOCK_PUBKEY } from '@solana/web3.js'

import '../../../index.ts'
import { CCIPErrorCode } from '../../../errors/codes.ts'
import { CCIPError } from '../../../errors/index.ts'
import { destChainStateV2Pda } from '../../../solana/send-v2.ts'
import { CCTParamsInvalidError } from '../../errors.ts'
import { deriveTokenAdminRegistryPda } from '../programs/router.ts'
import { deriveTokenPoolConfigPda, deriveTokenPoolProgramDataPda } from '../programs/token-pool.ts'
import { poolGroupPdas, poolGroupsCoder } from './accounts.ts'
import {
  type Accounts,
  GROUP,
  LUT_PROGRAM,
  MINT,
  OFFRAMP,
  PROGRAM,
  ROUTER,
  SEPOLIA,
  STATE,
  account,
  bn,
  chainWith,
  clockData,
  disc,
  encodeType,
  lutData,
  registryData,
} from './fixtures.test.helpers.ts'
import { CheckPoolGroupSnapshot } from './operations/multi-token-pool.ts'
import { POOL_GROUP_MEMBER_STATE_OPERATIONS } from './operations/router-rmn.ts'
import { keyField } from './operations/write-common.ts'

const OPS = POOL_GROUP_MEMBER_STATE_OPERATIONS
const AUTHORITY = Keypair.generate().publicKey
const STRANGER = Keypair.generate().publicKey
const NEW_ROUTER = Keypair.generate().publicKey
const NEW_LUT = Keypair.generate().publicKey
const RMN = Keypair.generate().publicKey
const NEW_RMN = Keypair.generate().publicKey
const OTHER_GROUP = Keypair.generate().publicKey
const SYSVAR_OWNER = new PublicKey('Sysvar1111111111111111111111111111111111111')

const u32 = (n: number) => {
  const b = Buffer.alloc(4)
  b.writeUInt32LE(n)
  return b
}
const memberData = (group = GROUP) =>
  Buffer.concat([
    disc('GroupMember'),
    Buffer.from([1, 255]),
    group.toBuffer(),
    MINT.toBuffer(),
    u32(0),
    u32(0),
    PublicKey.default.toBuffer(),
    u32(0),
    u32(0),
  ])

const stateOf = (owner: PublicKey) =>
  account(
    'State',
    encodeType('State', (v) => {
      v.version = 1
      Object.assign(v.config as object, {
        mint: MINT,
        decimals: 9,
        router: ROUTER,
        owner,
        rmnRemote: RMN,
      })
    }),
  )

/** A `ProgramData` header naming `authority` as the upgrade authority. */
function programData(authority: PublicKey | null): Buffer {
  const data = Buffer.alloc(45)
  data.writeUInt32LE(3, 0)
  data.writeBigUInt64LE(1n, 4)
  if (authority) {
    data[12] = 1
    authority.toBuffer().copy(data, 13)
  }
  return data
}

type Setup = {
  owner?: PublicKey
  upgradeAuthority?: PublicKey | null
  memberOf?: PublicKey | null
  /** The new Router's registry entry: interface version, and the pool its table names. */
  registry?: { interfaceVersion: number; pool: PublicKey } | null
  /** OffRamps by Router (base58). */
  offRamps?: Record<string, string[]>
  /** Routers with a 2.0 lane (`dest_chain_state_v2`) to Sepolia. */
  servesSepolia?: PublicKey[]
}

function setup(o: Setup = {}) {
  const accounts: Accounts = new Map([
    [
      GROUP.toBase58(),
      {
        data: account(
          'Group',
          encodeType('Group', (v) => {
            Object.assign(v, { version: 2, owner: AUTHORITY, chainSelectors: [bn(SEPOLIA)] })
          }),
        ),
        owner: PROGRAM,
      },
    ],
    [SYSVAR_CLOCK_PUBKEY.toBase58(), { data: clockData(), owner: SYSVAR_OWNER }],
    [STATE.toBase58(), { data: stateOf(o.owner ?? AUTHORITY), owner: PROGRAM }],
    [
      deriveTokenPoolProgramDataPda(PROGRAM).toBase58(),
      {
        data: programData(o.upgradeAuthority === undefined ? AUTHORITY : o.upgradeAuthority),
        owner: new PublicKey('BPFLoaderUpgradeab1e11111111111111111111111'),
      },
    ],
  ])
  if (o.memberOf !== null)
    accounts.set(poolGroupPdas.groupMember(PROGRAM, MINT).toBase58(), {
      data: memberData(o.memberOf ?? GROUP),
      owner: PROGRAM,
    })
  const registry = o.registry === undefined ? { interfaceVersion: 2, pool: STATE } : o.registry
  if (registry) {
    accounts.set(deriveTokenAdminRegistryPda(NEW_ROUTER, MINT).toBase58(), {
      data: registryData(registry.interfaceVersion, NEW_LUT),
      owner: NEW_ROUTER,
    })
    accounts.set(NEW_LUT.toBase58(), {
      data: lutData([NEW_LUT, NEW_LUT, PROGRAM, registry.pool]),
      owner: LUT_PROGRAM,
    })
  }
  for (const r of o.servesSepolia ?? [])
    accounts.set(destChainStateV2Pda(r, SEPOLIA).toBase58(), { data: Buffer.alloc(8), owner: r })
  const sent: VersionedTransaction[] = []
  const chain = chainWith(accounts, {
    features: 'none',
    simulate: async (tx) => {
      sent.push(tx)
      return { context: { slot: 100 }, value: { err: null, logs: [], unitsConsumed: 5_000 } }
    },
  })
  const offRamps = o.offRamps ?? {}
  Object.assign(chain, {
    getOffRampsForRouter: async (router: string) => offRamps[router] ?? [OFFRAMP.toBase58()],
  })
  Object.assign(chain.connection, {
    getSlot: async () => 100,
    getLatestBlockhash: async () => ({
      blockhash: Keypair.generate().publicKey.toBase58(),
      lastValidBlockHeight: 1_000,
    }),
    getAddressLookupTable: async () => ({ value: null }),
    getRecentPrioritizationFees: async () => [],
  })
  return { chain, sent }
}

const params = {
  poolProgramAddress: PROGRAM.toBase58(),
  poolGroupAddress: GROUP.toBase58(),
  tokenAddresses: [MINT.toBase58()],
  payer: AUTHORITY.toBase58(),
}

const isParam = (param: string, text?: RegExp) => (e: unknown) =>
  e instanceof CCTParamsInvalidError &&
  e.context.param === param &&
  (!text || text.test(String(e.context.reason)))

describe('setMultiTokenPoolRouter (Solana)', () => {
  it('builds one set_router per member, signed by the upgrade authority owning the pool', async () => {
    const { chain } = setup()
    const r = await OPS.setMultiTokenPoolRouter.generate(chain, {
      ...params,
      router: NEW_ROUTER.toBase58(),
    })
    assert.equal(r.transactions.length, 1)
    const ixs = r.transactions[0]!.instructions.filter((i) => i.programId.equals(PROGRAM))
    assert.equal(ixs.length, 1)
    const decoded = poolGroupsCoder.instruction.decode(Buffer.from(ixs[0]!.data))
    assert.ok(decoded)
    assert.equal(decoded.name, 'setRouter')
    assert.ok(keyField('test', decoded.data, 'newRouter').equals(NEW_ROUTER))
    assert.deepEqual(
      ixs[0]!.keys.map((k) => k.pubkey.toBase58()),
      [
        deriveTokenPoolConfigPda(PROGRAM, MINT),
        MINT,
        AUTHORITY,
        PROGRAM,
        deriveTokenPoolProgramDataPda(PROGRAM),
      ].map((k) => k.toBase58()),
    )
    assert.ok(r.snapshot)
    assert.equal(r.snapshot.operation, 'setMultiTokenPoolRouter')
    assert.equal(r.snapshot.expected[`member.${MINT.toBase58()}.router`], ROUTER.toBase58())
  })

  it('refuses before any RPC: the default key, an empty or repeated token list', async () => {
    const chain = chainWith(new Map(), { failOn: GROUP })
    await assert.rejects(
      OPS.setMultiTokenPoolRouter.generate(chain, {
        ...params,
        router: PublicKey.default.toBase58(),
      }),
      isParam('router', /InvalidInputs/),
    )
    await assert.rejects(
      OPS.setMultiTokenPoolRouter.generate(chain, {
        ...params,
        tokenAddresses: [],
        router: NEW_ROUTER.toBase58(),
      }),
      isParam('tokenAddresses'),
    )
    await assert.rejects(
      OPS.setMultiTokenPoolRouter.generate(chain, {
        ...params,
        tokenAddresses: [MINT.toBase58(), MINT.toBase58()],
        router: NEW_ROUTER.toBase58(),
      }),
      isParam('tokenAddresses', /once/),
    )
    await assert.rejects(
      OPS.setMultiTokenPoolRouter.generate(chain, { ...params, router: 'not-a-key' }),
      isParam('router'),
    )
  })

  it('refuses a token that is not a member of this group (InvalidGroupMember)', async () => {
    for (const memberOf of [null, OTHER_GROUP]) {
      const { chain } = setup({ memberOf })
      await assert.rejects(
        OPS.setMultiTokenPoolRouter.generate(chain, { ...params, router: NEW_ROUTER.toBase58() }),
        isParam('tokenAddresses[0]', /InvalidGroupMember/),
      )
    }
  })

  it('refuses a signer that is not both the upgrade authority and the pool owner (Unauthorized)', async () => {
    for (const o of [
      { upgradeAuthority: STRANGER },
      { upgradeAuthority: null },
      { owner: STRANGER },
    ] satisfies Setup[]) {
      const { chain } = setup(o)
      await assert.rejects(
        OPS.setMultiTokenPoolRouter.generate(chain, { ...params, router: NEW_ROUTER.toBase58() }),
        isParam('authority', /Unauthorized/),
      )
    }
  })

  it('refuses the current Router (a no-op)', async () => {
    const { chain } = setup()
    await assert.rejects(
      OPS.setMultiTokenPoolRouter.generate(chain, { ...params, router: ROUTER.toBase58() }),
      isParam('router', /already/),
    )
  })

  it("refuses a Router whose registry does not serve the member's pool on interface 2", async () => {
    const cases: [Setup, RegExp][] = [
      [{ registry: null }, /names no pool/],
      [{ registry: { interfaceVersion: 2, pool: STRANGER } }, /not its pool State/],
      [{ registry: { interfaceVersion: 1, pool: STATE } }, /TokenNotOnPoolInterfaceV2/],
    ]
    for (const [o, text] of cases) {
      const { chain } = setup(o)
      await assert.rejects(
        OPS.setMultiTokenPoolRouter.generate(chain, { ...params, router: NEW_ROUTER.toBase58() }),
        isParam('router', text),
      )
    }
  })

  it('refuses a Router that is not a CCIP Router', async () => {
    const { chain } = setup()
    Object.assign(chain, {
      typeAndVersion: async () => ['SomethingElse', '1.0.0', 'SomethingElse 1.0.0'],
    })
    await assert.rejects(
      OPS.setMultiTokenPoolRouter.generate(chain, { ...params, router: NEW_ROUTER.toBase58() }),
      isParam('router', /not a CCIP Router/),
    )
  })

  it('refuses an OffRamp passed as the Router (its registry resolves to its Router)', async () => {
    const { chain } = setup()
    Object.assign(chain, {
      typeAndVersion: async () => ['CCIPOffRamp', '2.0.0', 'ccip-offramp 2.0.0'],
    })
    await assert.rejects(
      OPS.setMultiTokenPoolRouter.generate(chain, { ...params, router: NEW_ROUTER.toBase58() }),
      isParam('router', /reports CCIPOffRamp/),
    )
  })

  it('accepts a registry on pool interface 2 or above, as the program does', async () => {
    const { chain } = setup({ registry: { interfaceVersion: 3, pool: STATE } })
    const r = await OPS.setMultiTokenPoolRouter.generate(chain, {
      ...params,
      router: NEW_ROUTER.toBase58(),
    })
    assert.equal(r.transactions.length, 1)
  })

  it('an OffRamp list that cannot be read is a typed refusal, a transport error propagates', async () => {
    const { chain } = setup()
    Object.assign(chain, {
      getOffRampsForRouter: async () => {
        throw new CCIPError(CCIPErrorCode.CONTRACT_TYPE_INVALID, 'not a router', {
          isTransient: false,
        })
      },
    })
    await assert.rejects(
      OPS.setMultiTokenPoolRouter.generate(chain, { ...params, router: NEW_ROUTER.toBase58() }),
      isParam('router', /cannot be read/),
    )
    Object.assign(chain, {
      getOffRampsForRouter: async () => {
        throw new TypeError('fetch failed: 503')
      },
    })
    await assert.rejects(
      OPS.setMultiTokenPoolRouter.generate(chain, { ...params, router: NEW_ROUTER.toBase58() }),
      TypeError,
    )
  })

  it('refuses closing an outbound lane the current Router serves, unless confirmed; seals it', async () => {
    const { chain } = setup({ servesSepolia: [ROUTER] })
    await assert.rejects(
      OPS.setMultiTokenPoolRouter.generate(chain, { ...params, router: NEW_ROUTER.toBase58() }),
      isParam('confirmClosing', new RegExp(`${MINT.toBase58()}:${SEPOLIA}`)),
    )
    const lane = { tokenAddress: MINT.toBase58(), remoteChainSelector: SEPOLIA }
    const r = await OPS.setMultiTokenPoolRouter.generate(chain, {
      ...params,
      router: NEW_ROUTER.toBase58(),
      confirmClosing: [lane],
    })
    assert.deepEqual(r.snapshot!.expected[`router.${NEW_ROUTER.toBase58()}.destChains`], [])
    // the re-check reads the confirmation back from the snapshot
    const check = await new CheckPoolGroupSnapshot().query(chain, {
      poolProgramAddress: PROGRAM.toBase58(),
      poolGroupAddress: GROUP.toBase58(),
      snapshot: r.snapshot!,
      transactions: r.transactions,
    })
    assert.equal(check.ok, true)
    // a new Router that also serves the chain closes nothing
    const { chain: both } = setup({ servesSepolia: [ROUTER, NEW_ROUTER] })
    const kept = await OPS.setMultiTokenPoolRouter.generate(both, {
      ...params,
      router: NEW_ROUTER.toBase58(),
    })
    assert.deepEqual(kept.snapshot!.expected[`router.${NEW_ROUTER.toBase58()}.destChains`], [
      String(SEPOLIA),
    ])
  })

  it("refuses a Router that drops an OffRamp the old one lists for the group's chains", async () => {
    const kept = Keypair.generate().publicKey.toBase58()
    const { chain } = setup({
      offRamps: {
        [ROUTER.toBase58()]: [OFFRAMP.toBase58(), kept],
        [NEW_ROUTER.toBase58()]: [kept],
      },
    })
    await assert.rejects(
      OPS.setMultiTokenPoolRouter.generate(chain, { ...params, router: NEW_ROUTER.toBase58() }),
      isParam('router', new RegExp(`${OFFRAMP.toBase58()}.*in flight`)),
    )
  })

  it('re-checks a proposal: ok on the same state, the moved Router reported', async () => {
    const { chain } = setup()
    const r = await OPS.setMultiTokenPoolRouter.generate(chain, {
      ...params,
      router: NEW_ROUTER.toBase58(),
    })
    const check = new CheckPoolGroupSnapshot()
    const ref = { poolProgramAddress: PROGRAM.toBase58(), poolGroupAddress: GROUP.toBase58() }
    const recheck = (on: typeof chain) =>
      check.query(on, { ...ref, snapshot: r.snapshot!, transactions: r.transactions })
    assert.deepEqual(await recheck(chain), {
      ok: true,
      changed: [],
      findings: [],
    })
    // the pool owner moved away from the signer: the proposal no longer applies
    const { chain: moved } = setup({ owner: STRANGER })
    const stale = await recheck(moved)
    assert.equal(stale.ok, false)
    assert.ok(stale.changed.some((c) => c.path === 'refused.authority'))
  })
})

describe('setPoolGroupMemberRmn', () => {
  it('builds one set_rmn per member; refuses the current RMN Remote and the default key', async () => {
    const { chain } = setup()
    const r = await OPS.setPoolGroupMemberRmn.generate(chain, {
      ...params,
      rmnRemote: NEW_RMN.toBase58(),
    })
    const ix = r.transactions[0]!.instructions.find((i) => i.programId.equals(PROGRAM))!
    const decoded = poolGroupsCoder.instruction.decode(Buffer.from(ix.data))
    assert.ok(decoded)
    assert.equal(decoded.name, 'setRmn')
    assert.ok(keyField('test', decoded.data, 'rmnAddress').equals(NEW_RMN))
    assert.equal(r.snapshot!.expected[`member.${MINT.toBase58()}.rmnRemote`], RMN.toBase58())
    await assert.rejects(
      OPS.setPoolGroupMemberRmn.generate(chain, { ...params, rmnRemote: RMN.toBase58() }),
      isParam('rmnRemote', /already/),
    )
    await assert.rejects(
      OPS.setPoolGroupMemberRmn.generate(chain, {
        ...params,
        rmnRemote: PublicKey.default.toBase58(),
      }),
      isParam('rmnRemote', /InvalidInputs/),
    )
  })

  it('needs the upgrade authority owning the pool, as set_router', async () => {
    const { chain } = setup({ upgradeAuthority: STRANGER })
    await assert.rejects(
      OPS.setPoolGroupMemberRmn.generate(chain, { ...params, rmnRemote: NEW_RMN.toBase58() }),
      isParam('authority', /upgrade authority/),
    )
  })
})
