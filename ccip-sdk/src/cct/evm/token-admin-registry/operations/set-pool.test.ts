import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { Interface, ZeroAddress, makeError } from 'ethers'

import { CCIPExecTxRevertedError, CCIPWalletInvalidError } from '../../../../errors/index.ts'
import type { EVMChain } from '../../../../evm/index.ts'
import { ChainFamily, networkInfo } from '../../../../networks.ts'
import { CCTParamsInvalidError } from '../../../errors.ts'
import type { MultiTokenPoolLaneFinding } from '../../../multi-token-pool.ts'
import { type SetPoolParams, SetPool, judgeSetPoolLaneFindings } from './set-pool.ts'

const TOKEN = '0x' + '11'.repeat(20)
const POOL = '0x' + '22'.repeat(20)
const ADDRESS = '0x' + '33'.repeat(20)
const TAR = '0x' + '44'.repeat(20)
const SENDER = '0x' + '55'.repeat(20)
const OTHER = '0x' + '66'.repeat(20)
const HASH = '0x' + 'ab'.repeat(32)

const DATA = new Interface([
  'function setPool(address localToken, address pool)',
]).encodeFunctionData('setPool', [TOKEN, POOL])

function stubChain(onAddress?: (address: string) => void): EVMChain {
  return {
    logger: { debug() {}, info() {}, warn() {}, error() {} },
    network: networkInfo('ethereum-testnet-sepolia-base-1'),
    // a pool that answers no typeAndVersion (a custom pool): setPool builds as it always did
    typeAndVersion: () => Promise.reject(makeError('execution reverted', 'CALL_EXCEPTION')),
    getTokenAdminRegistryFor: (address: string) => {
      onAddress?.(address)
      return Promise.resolve(TAR)
    },
    nextNonce: async () => 0,
    rollbackNonce: () => {},
  } as unknown as EVMChain
}

function fakeSigner(waitError?: Error) {
  return {
    signTransaction: () => Promise.resolve('0x'),
    getAddress: () => Promise.resolve(SENDER),
    populateTransaction: (tx: unknown) => Promise.resolve({ ...(tx as object) }),
    sendTransaction: () =>
      Promise.resolve({
        hash: HASH,
        wait: () => (waitError ? Promise.reject(waitError) : Promise.resolve({ status: 1 })),
      }),
  }
}

const op = new SetPool()

function generate(chain: EVMChain, overrides: Partial<SetPoolParams> = {}) {
  return op.generate(chain, {
    tokenAddress: TOKEN,
    poolAddress: POOL,
    address: ADDRESS,
    sender: SENDER,
    ...overrides,
  })
}

describe('SetPool (cct/evm)', () => {
  describe('generate', () => {
    it('encodes setPool(token, pool) to the discovered TAR', async () => {
      const unsigned = await generate(stubChain())
      const tx = unsigned.transactions[0]!

      assert.equal(unsigned.family, ChainFamily.EVM)
      assert.equal(unsigned.transactions.length, 1)
      assert.equal(tx.to, TAR)
      assert.equal(tx.from, SENDER)
      assert.equal(tx.data, DATA)
    })

    it('discovers the TAR from address', async () => {
      let seen: string | undefined
      await generate(stubChain((address) => (seen = address)))
      assert.equal(seen, ADDRESS)
    })

    it('omits from when sender is not supplied', async () => {
      const unsigned = await generate(stubChain(), { sender: undefined })
      assert.equal(unsigned.transactions[0]!.from, undefined)
    })

    it('allows the zero pool address to delist a token', async () => {
      const unsigned = await generate(stubChain(), { poolAddress: ZeroAddress })
      assert.equal(
        unsigned.transactions[0]!.data,
        new Interface(['function setPool(address localToken, address pool)']).encodeFunctionData(
          'setPool',
          [TOKEN, ZeroAddress],
        ),
      )
    })
  })

  describe('validation', () => {
    for (const param of ['tokenAddress', 'poolAddress', 'address', 'sender'] as const) {
      it(`rejects an invalid ${param} before TAR discovery`, async () => {
        let called = false
        await assert.rejects(
          () =>
            generate(
              stubChain(() => (called = true)),
              { [param]: 'not-an-address' },
            ),
          (err: unknown) =>
            err instanceof CCTParamsInvalidError &&
            err.context.operation === 'setPool' &&
            err.context.param === param,
        )
        assert.equal(called, false)
      })
    }

    it("rejects a malformed lane-check threshold before TAR discovery (the planners' names; m8)", async () => {
      for (const [bad, param] of [
        [{ minDestGasOverhead: 1.5 }, 'minDestGasOverhead'],
        [{ maxTransferFeeBps: -1 }, 'maxTransferFeeBps'],
      ] as const) {
        let called = false
        await assert.rejects(
          () =>
            generate(
              stubChain(() => (called = true)),
              bad,
            ),
          (err: unknown) => err instanceof CCTParamsInvalidError && err.context.param === param,
        )
        assert.equal(called, false)
      }
    })
  })

  describe('execute', () => {
    it('signs and submits, resolving to the tx hash', async () => {
      assert.deepEqual(
        await op.execute(stubChain(), {
          tokenAddress: TOKEN,
          poolAddress: POOL,
          address: ADDRESS,
          wallet: fakeSigner(),
        }),
        { hash: HASH },
      )
    })

    it('rejects a mismatched sender before TAR discovery', async () => {
      let called = false
      await assert.rejects(
        () =>
          op.execute(
            stubChain(() => (called = true)),
            {
              tokenAddress: TOKEN,
              poolAddress: POOL,
              address: ADDRESS,
              sender: OTHER,
              wallet: fakeSigner(),
            },
          ),
        (err: unknown) =>
          err instanceof CCTParamsInvalidError &&
          err.context.operation === 'setPool' &&
          err.context.param === 'sender',
      )
      assert.equal(called, false)
    })

    it('maps an on-chain revert to CCIPExecTxRevertedError', async () => {
      await assert.rejects(
        () =>
          op.execute(stubChain(), {
            tokenAddress: TOKEN,
            poolAddress: POOL,
            address: ADDRESS,
            wallet: fakeSigner(makeError('execution reverted', 'CALL_EXCEPTION')),
          }),
        (err: unknown) =>
          err instanceof CCIPExecTxRevertedError && err.context.operation === 'setPool',
      )
    })

    it('rejects a non-signer wallet', async () => {
      await assert.rejects(
        () =>
          op.execute(stubChain(), {
            tokenAddress: TOKEN,
            poolAddress: POOL,
            address: ADDRESS,
            wallet: {},
          }),
        CCIPWalletInvalidError,
      )
    })
  })
})

describe('judgeSetPoolLaneFindings (a switch to a multi-token pool, E8 review M2, M21–M24)', () => {
  const f = (
    check: MultiTokenPoolLaneFinding['check'],
    severity: MultiTokenPoolLaneFinding['severity'] = 'error',
  ): MultiTokenPoolLaneFinding => ({
    check,
    severity,
    tokenAddress: TOKEN,
    remoteChainSelector: 1n,
    reason: check,
  })
  const open = { outboundPaused: false, poolDataFormat: 'long' } as const
  const paused = { outboundPaused: true, poolDataFormat: 'long' } as const
  const refused = (
    findings: MultiTokenPoolLaneFinding[],
    lane: { outboundPaused: boolean; poolDataFormat: 'long' | 'legacy' },
    checkLanes: 'fund-loss' | 'all',
  ) => judgeSetPoolLaneFindings(findings, lane, checkLanes).refused.map((x) => x.check)

  it("refuses every fund-loss rule under 'fund-loss', and only those (M24)", () => {
    const fundLoss = [
      'POOL_DATA_FORMAT_MISMATCH',
      'REMOTE_TOKEN_ENCODING',
      'REMOTE_TOKEN_SHARED',
      'NO_REMOTE_POOL',
    ] as const
    for (const check of fundLoss) assert.deepEqual(refused([f(check)], open, 'fund-loss'), [check])
    const other = judgeSetPoolLaneFindings([f('DEST_GAS_OVERHEAD_TOO_LOW')], open, 'fund-loss')
    assert.deepEqual(
      [other.refused, other.warnings.map((x) => x.check)],
      [[], ['DEST_GAS_OVERHEAD_TOO_LOW']],
    )
  })

  it("refuses every error under 'all', never a warning (M22)", () => {
    assert.deepEqual(refused([f('DEST_GAS_OVERHEAD_TOO_LOW')], open, 'all'), [
      'DEST_GAS_OVERHEAD_TOO_LOW',
    ])
    assert.deepEqual(refused([f('INBOUND_BELOW_REMOTE_OUTBOUND', 'warning')], open, 'all'), [])
  })

  it('defers the send-side format rules on a lane paused outbound, not the others (M21)', () => {
    for (const checkLanes of ['fund-loss', 'all'] as const) {
      assert.deepEqual(
        refused([f('POOL_DATA_FORMAT_MISMATCH'), f('REMOTE_TOKEN_ENCODING')], paused, checkLanes),
        [],
      )
      assert.deepEqual(refused([f('POOL_DATA_FORMAT_MISMATCH')], open, checkLanes), [
        'POOL_DATA_FORMAT_MISMATCH',
      ])
      assert.deepEqual(refused([f('REMOTE_TOKEN_SHARED')], paused, checkLanes), [
        'REMOTE_TOKEN_SHARED',
      ])
    }
  })

  it("never refuses a held direction, even under 'all' with the pause requireOutboundPause demands (M2)", () => {
    const held = [f('LANE_PAUSED'), f('LANE_STOPPED')]
    assert.deepEqual(refused(held, paused, 'all'), [])
    assert.deepEqual(
      judgeSetPoolLaneFindings(held, paused, 'all').warnings.map((x) => x.check),
      ['LANE_PAUSED', 'LANE_STOPPED'],
    )
  })

  it('refuses REMOTE_UNREADABLE only on a long-data lane that sends (M20)', () => {
    assert.deepEqual(refused([f('REMOTE_UNREADABLE')], open, 'fund-loss'), ['REMOTE_UNREADABLE'])
    assert.deepEqual(refused([f('REMOTE_UNREADABLE')], paused, 'fund-loss'), [])
    assert.deepEqual(
      refused(
        [f('REMOTE_UNREADABLE')],
        { outboundPaused: false, poolDataFormat: 'legacy' },
        'fund-loss',
      ),
      [],
    )
  })
})
