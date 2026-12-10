/**
 * Round 7 (note 45 decision 2): pool-group reads of mutable state bypass `SolanaChain`'s 5-s
 * `connection.getAccountInfo` memo. A read right after a write sees the write, even when no op entry
 * point (`refreshAccountState`) ran in between: the helpers are called mid-op and by scripts. The
 * memo itself is unchanged for every other caller.
 */

import { Buffer } from 'buffer'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { describe, it } from 'node:test'

import { Keypair, PublicKey } from '@solana/web3.js'

import '../../../index.ts'
import { deriveTokenPoolChainConfigV2Pda } from '../../../solana/token-pool.ts'
import { CCTParamsInvalidError } from '../../errors.ts'
import {
  deriveTokenPoolProgramDataPda,
  readTokenPoolUpgradeAuthority,
} from '../programs/token-pool.ts'
import { readTokenPoolChainConfigV2 } from '../token-pool/operations/chain-config-v2.ts'
import { groupAccounts, put } from './__tests__/b1-fixtures.ts'
import { MEMBER, memberData } from './__tests__/member-list-fixtures.ts'
import { poolGroupPdas } from './accounts.ts'
import {
  GROUP,
  MINT,
  PROGRAM,
  ROUTER,
  SEPOLIA,
  STATE,
  account,
  chainConfigV2Data,
  chainWith,
  encodeType,
  stateData,
} from './fixtures.test.helpers.ts'
import { readPoolState } from './multi-token-pool-lane.ts'
import { groupMemberWithdrawAccounts } from './operations/member-admin.ts'
import { readPoolGroupProviderConfig } from './operations/providers.ts'

const providerConfig = (source: object) =>
  account(
    'ProviderConfig',
    encodeType('ProviderConfig', (v) => {
      Object.assign(v, {
        version: 1,
        group: GROUP,
        scope: PublicKey.default,
        remoteTokenSource: source,
      })
    }),
  )

describe('round 7: pool-group reads see a write made within the memo window', () => {
  it('the ProviderConfig: a source switch is seen by the next read', async () => {
    const a = groupAccounts()
    const address = poolGroupPdas.providerConfig(PROGRAM, GROUP, PublicKey.default)
    put(a, address, providerConfig({ memberList: {} }))
    const chain = chainWith(a, { features: '2i-d' })
    const before = await readPoolGroupProviderConfig(chain, PROGRAM, GROUP)
    assert.equal(before?.source.kind, 'memberList')
    put(a, address, providerConfig({ memberUniform: {} }))
    const after = await readPoolGroupProviderConfig(chain, PROGRAM, GROUP)
    assert.equal(after?.source.kind, 'memberUniform', 'read the pre-write config')
  })

  it('the member: a withdraw planned right after a join is refused (the member is read fresh)', async () => {
    const a = groupAccounts()
    const chain = chainWith(a, { features: '2i-d' })
    const before = await groupMemberWithdrawAccounts('withdrawFeeTokens', chain, PROGRAM, MINT)
    assert.equal(before.length, 1)
    put(a, MEMBER, memberData([]))
    await assert.rejects(
      groupMemberWithdrawAccounts('withdrawFeeTokens', chain, PROGRAM, MINT),
      CCTParamsInvalidError,
    )
  })

  it('the pool State: a router change is seen by the next read', async () => {
    const a = groupAccounts()
    put(a, STATE, stateData(MINT, ROUTER))
    const chain = chainWith(a, { features: '2i-d' })
    const before = await readPoolState('op', chain, PROGRAM, MINT)
    assert.ok(before.state.router.equals(ROUTER))
    const next = Keypair.generate().publicKey
    put(a, STATE, stateData(MINT, next))
    const after = await readPoolState('op', chain, PROGRAM, MINT)
    assert.ok(after.state.router.equals(next), 'read the pre-write State')
  })

  it("a lane's ChainConfigV2 read for a write: created right before, it is seen", async () => {
    const a = groupAccounts()
    const chain = chainWith(a, { features: '2i-d' })
    assert.equal(
      await readTokenPoolChainConfigV2(chain, PROGRAM, MINT, SEPOLIA, { fresh: true }),
      undefined,
    )
    put(a, deriveTokenPoolChainConfigV2Pda(PROGRAM, SEPOLIA, MINT), chainConfigV2Data())
    assert.ok(await readTokenPoolChainConfigV2(chain, PROGRAM, MINT, SEPOLIA, { fresh: true }))
  })

  it('pin: the upgrade authority read is not memoized (its dataSlice config is part of the memo key)', async () => {
    const a = groupAccounts()
    const chain = chainWith(a, { features: '2i-d' })
    const header = (authority: PublicKey) => {
      const data = Buffer.alloc(45)
      data.writeUInt32LE(3, 0)
      data[12] = 1
      authority.toBuffer().copy(data, 13)
      return data
    }
    const programData = deriveTokenPoolProgramDataPda(PROGRAM)
    const first = Keypair.generate().publicKey
    const second = Keypair.generate().publicKey
    a.set(programData.toBase58(), { data: header(first), owner: PROGRAM })
    assert.ok((await readTokenPoolUpgradeAuthority(chain, PROGRAM))?.equals(first))
    a.set(programData.toBase58(), { data: header(second), owner: PROGRAM })
    assert.ok((await readTokenPoolUpgradeAuthority(chain, PROGRAM))?.equals(second))
  })

  it('the core memo is unchanged for other callers: getAccountInfo still answers from it', async () => {
    const a = groupAccounts()
    const chain = chainWith(a, { features: '2i-d' })
    assert.equal(await chain.connection.getAccountInfo(STATE), null)
    put(a, STATE, stateData())
    assert.equal(await chain.connection.getAccountInfo(STATE), null)
    assert.ok((await chain.connection.getMultipleAccountsInfo([STATE]))[0])
  })
})

describe('review r7 m-4: no pool-group source reads through the getAccountInfo memo', () => {
  /**
   * Core helpers pool-group code calls that still read through the memo, each safe (note 43,
   * round 7 read audit): the mint's owner program (`resolveATA`), the mint authority check run
   * after an entry point drops the memo (`readTokenMintAuthority`), the program data header whose
   * `dataSlice` config is a new memo key per call (`readTokenPoolUpgradeAuthority`) and the
   * Router's registry config (`getTokenAdminRegistryConfig`).
   */
  const CORE_MEMO_READERS = [
    'resolveATA',
    'readTokenMintAuthority',
    'readTokenPoolUpgradeAuthority',
    'getTokenAdminRegistryConfig',
  ]

  it('every non-test file reads single accounts with getAccountInfoFresh', () => {
    const root = new URL('./', import.meta.url)
    const files = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter(
      (f) =>
        f.endsWith('.ts') &&
        !f.endsWith('.test.ts') &&
        !f.includes('test.helpers') &&
        !f.split('/').includes('__tests__'),
    )
    assert.ok(files.length > 50, `${files.length} source files`)
    const offenders = files.flatMap((f) =>
      readFileSync(new URL(f, root), 'utf8')
        .split('\n')
        .flatMap((line, i) =>
          /\.getAccountInfo\(|\.getAccountInfoAndContext\(|\.getParsedAccountInfo\(/.test(line) &&
          !/^\s*(\*|\/\/)/.test(line)
            ? [`${f}:${i + 1}: ${line.trim()}`]
            : [],
        ),
    )
    assert.deepEqual(offenders, [])
    // the named core readers are the pool-group sources' only memoized reads: each is still
    // called (a reader no longer called leaves the list)
    const sources = files.map((f) => readFileSync(new URL(f, root), 'utf8')).join('\n')
    for (const name of CORE_MEMO_READERS) assert.ok(sources.includes(`${name}(`), name)
  })
})
