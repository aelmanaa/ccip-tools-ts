import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { AbiCoder, Interface, getAddress, toBeHex, zeroPadValue } from 'ethers'

import type { EVMChain } from '../../../../evm/index.ts'
import { getEvmLogs } from '../../../../evm/logs.ts'
import { formerThresholdFromLogs, judgeRemoteFold } from './remote-reads.ts'

const X = getAddress('0x' + '7c'.repeat(20))
const Y = getAddress('0x' + '7d'.repeat(20))
const HOOKS = getAddress('0x' + 'ab'.repeat(20))
const MTTP = getAddress('0x' + 'cd'.repeat(20))

const legacy = (base: string[], thresholdCCVs: string[], threshold = 1n) => ({
  hooks: HOOKS,
  threshold,
  base,
  thresholdCCVs,
})

describe('judgeRemoteFold (E11 re-check N-B1: never a false fold)', () => {
  it('a legacy remote whose threshold was cleared without folding is undeterminable, never folded', () => {
    // threshold 0, base [X], no threshold list: reads like a fold, cannot be told apart
    const r = judgeRemoteFold({ multiTokenPool: false, legacy: legacy([X], [], 0n) })
    assert.ok('unread' in r && r.attestable, JSON.stringify(r))
    assert.match((r as { unread: string }).unread, /_assertNoDuplicatedBetweenLists/)
  })

  it('a remote with no CCV config toward this chain is undeterminable, never folded', () => {
    const r = judgeRemoteFold({
      multiTokenPool: false,
      legacy: { none: 'its hooks have no CCV config toward this chain' },
    })
    assert.deepEqual(r, {
      unread: 'its hooks have no CCV config toward this chain',
      attestable: true,
    })
  })

  it('a remote multi-token pool missing a former threshold CCV is not folded; one with all of them is', () => {
    const was = legacy([X], [Y])
    const missing = judgeRemoteFold({
      multiTokenPool: true,
      pool: MTTP,
      legacy: was,
      outboundCCVs: [X],
    })
    assert.equal('folded' in missing && missing.folded, false)
    assert.match((missing as { why: string }).why, /not all of/)
    assert.deepEqual(
      judgeRemoteFold({ multiTokenPool: true, pool: MTTP, legacy: was, outboundCCVs: [X, Y] }),
      { folded: true },
    )
    // compared case-insensitively, in the remote's own address space
    assert.deepEqual(
      judgeRemoteFold({
        multiTokenPool: true,
        pool: MTTP,
        legacy: was,
        outboundCCVs: [X.toLowerCase(), Y.toLowerCase()],
      }),
      { folded: true },
    )
  })

  it('a remote multi-token pool without a readable former threshold list is undeterminable', () => {
    for (const read of [
      { multiTokenPool: true as const, pool: MTTP },
      {
        multiTokenPool: true as const,
        pool: MTTP,
        legacy: legacy([X, Y], []),
        outboundCCVs: [X, Y],
      },
      {
        multiTokenPool: true as const,
        pool: MTTP,
        legacy: { none: 'no hooks' },
        outboundCCVs: [X],
      },
    ])
      assert.ok('unread' in judgeRemoteFold(read), Object.keys(read).join(','))
  })

  it('a legacy remote still requesting threshold CCVs above an amount is not folded', () => {
    const r = judgeRemoteFold({ multiTokenPool: false, legacy: legacy([X], [Y], 5n) })
    assert.equal('folded' in r && r.folded, false)
    assert.match((r as { why: string }).why, /only above 5/)
  })

  it("logs follow-up: the last logged threshold list proves a fold when today's base covers it", () => {
    const cleared = legacy([X], [], 0n)
    assert.deepEqual(
      judgeRemoteFold({
        multiTokenPool: false,
        legacy: legacy([X, Y], [], 0n),
        formerThreshold: [Y],
      }),
      { folded: true },
    )
    const notFolded = judgeRemoteFold({
      multiTokenPool: false,
      legacy: cleared,
      formerThreshold: [Y],
    })
    assert.equal('folded' in notFolded && notFolded.folded, false)
    assert.match((notFolded as { why: string }).why, /without folding/)
    // no logged list: undeterminable as before
    assert.ok('unread' in judgeRemoteFold({ multiTokenPool: false, legacy: cleared }))
  })

  it('logs follow-up: a log read that fails (range limit) never throws: undeterminable', async () => {
    const remote = {
      provider: { getBlock: async () => ({ number: 1_000_000 }) },
      // oxlint-disable-next-line require-yield
      getLogs: async function* () {
        throw new Error('query exceeds max block range 10000')
      },
    } as unknown as EVMChain
    assert.equal(await formerThresholdFromLogs(remote, HOOKS, 1n), undefined)
  })

  describe('the logs, through the real getEvmLogs (E11 re-check N2-B1, Z6)', () => {
    const event = new Interface([
      'event CCVConfigUpdated(uint64 indexed remoteChainSelector, address[] outboundCCVs, address[] thresholdOutboundCCVs, address[] inboundCCVs, address[] thresholdInboundCCVs)',
    ]).getEvent('CCVConfigUpdated')!
    const SELF = 14767482510784806043n
    const OTHER = 16015286601757825753n
    const Z = getAddress('0x' + 'bb'.repeat(20))
    const log = (selector: bigint, threshold: string[], block: number) => ({
      address: HOOKS,
      blockNumber: block,
      index: 0,
      transactionHash: '0x' + '00'.repeat(32),
      blockHash: '0x' + '00'.repeat(32),
      topics: [event.topicHash, zeroPadValue(toBeHex(selector), 32)],
      data: AbiCoder.defaultAbiCoder().encode(
        ['address[]', 'address[]', 'address[]', 'address[]'],
        [[X], threshold, [], []],
      ),
    })
    // a node that ignores the topic filter: every log of the hooks comes back; finalized at 1,000
    const remoteWith = (logs: ReturnType<typeof log>[], head = 1_000) => {
      const provider = {
        getBlock: async () => ({ number: 1_000, timestamp: 1 }),
        getBlockNumber: async () => head,
        getLogs: async () => logs,
        _getConnection: () => ({ url: 'unit' }),
      }
      const quiet = { debug() {}, info() {}, warn() {}, error() {} }
      return {
        provider,
        getLogs: (f: never) =>
          getEvmLogs(f, {
            provider: provider as never,
            getBlockInfo: async () => ({ number: 0, timestamp: 1 }),
            logger: quiet as never,
          }),
      } as unknown as EVMChain
    }

    it("another lane's logged list never proves this lane's fold", async () => {
      const remote = remoteWith([log(SELF, [Z], 100), log(SELF, [], 101), log(OTHER, [X], 103)])
      const former = await formerThresholdFromLogs(remote, HOOKS, SELF)
      assert.deepEqual(former, [Z])
      const verdict = judgeRemoteFold({
        multiTokenPool: false,
        legacy: legacy([X], [], 0n),
        formerThreshold: former!,
      })
      assert.equal('folded' in verdict && verdict.folded, false)
    })

    it('F1: in ascending order too, the newest list is the one used (never the first)', async () => {
      const remote = remoteWith([log(SELF, [Y], 100), log(SELF, [], 101), log(SELF, [Z], 102)])
      assert.deepEqual(await formerThresholdFromLogs(remote, HOOKS, SELF), [Z])
    })

    it('F2: a change of this lane after the finalized block leaves the fold undeterminable', async () => {
      // [Y] final; then set and cleared within the finality window: the state reads cleared
      const remote = remoteWith(
        [log(SELF, [Y], 100), log(SELF, [Z], 1_005), log(SELF, [], 1_006)],
        1_010,
      )
      assert.equal(await formerThresholdFromLogs(remote, HOOKS, SELF), undefined)
      // another lane's change after finality does not matter here
      const other = remoteWith([log(SELF, [Y], 100), log(OTHER, [Z], 1_005)], 1_010)
      assert.deepEqual(await formerThresholdFromLogs(other, HOOKS, SELF), [Y])
    })

    it('Z6: a threshold re-set after a fold: the newest logged list is the one used, in any order', async () => {
      const remote = remoteWith([
        log(SELF, [], 103),
        log(SELF, [Z], 102),
        log(SELF, [], 101),
        log(SELF, [Y], 100),
      ])
      assert.deepEqual(await formerThresholdFromLogs(remote, HOOKS, SELF), [Z])
    })
  })
})
