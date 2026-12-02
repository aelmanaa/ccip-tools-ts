import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { getAddress } from 'ethers'

import { CCIPTokenPoolChainConfigNotFoundError } from '../../../../errors/index.ts'
import { EVMChain } from '../../../../evm/index.ts'
import { networkInfo } from '../../../../networks.ts'
import type { PlannerContext } from './context.ts'
import { type RemoteStop, readRemoteStop, remoteStopBlockOf } from './flow-common.ts'

const T = getAddress('0x' + 'a1'.repeat(20))
const REMOTE_TOKEN = getAddress('0x' + 'b1'.repeat(20))
const REMOTE_POOL = getAddress('0x' + 'c1'.repeat(20))
const TAR = getAddress('0x' + 'd1'.repeat(20))
const SEPOLIA = 16015286601757825753n
const FUJI = 14767482510784806043n
const lane = { tokenAddress: T, remoteChainSelector: FUJI }

/** A stub EVM remote: a standard 2.0 pool in its registry, with the given outbound buckets. */
function remote(o: {
  registryPool?: string | null
  version?: string
  back?:
    | 'none'
    | {
        outbound: { capacity: bigint; rate: bigint } | null
        fast?: { capacity: bigint; rate: bigint } | null
      }
}): EVMChain {
  const pool = o.registryPool === undefined ? REMOTE_POOL : o.registryPool
  return Object.assign(Object.create(EVMChain.prototype) as EVMChain, {
    network: networkInfo(FUJI),
    getTokenAdminRegistryFor: async () => TAR,
    getRegistryTokenConfig: async () => ({ administrator: T, tokenPool: pool ?? undefined }),
    typeAndVersion: async () => [
      'BurnMintTokenPool',
      o.version ?? '2.0.0',
      `BurnMintTokenPool ${o.version ?? '2.0.0'}`,
    ],
    getTokenPoolRemotes: async () => {
      if (o.back === 'none' || o.back === undefined)
        throw new CCIPTokenPoolChainConfigNotFoundError(REMOTE_POOL, REMOTE_TOKEN, String(SEPOLIA))
      return {
        x: {
          remoteToken: T,
          remotePools: [],
          outboundRateLimiterState: o.back.outbound && { tokens: 0n, ...o.back.outbound },
          inboundRateLimiterState: null,
          ...(o.back.fast !== undefined && {
            fastOutboundRateLimiterState: o.back.fast && { tokens: 0n, ...o.back.fast },
            fastInboundRateLimiterState: null,
          }),
        },
      }
    },
  })
}

const ctxOf = (r?: EVMChain | 'fails'): PlannerContext =>
  ({
    chain: { network: networkInfo(SEPOLIA) },
    ...(r && { getChain: async () => (r === 'fails' ? Promise.reject(new Error('down')) : r) }),
  }) as unknown as PlannerContext

const read = (ctx: PlannerContext) =>
  readRemoteStop(ctx, { ...lane, remoteToken: REMOTE_TOKEN, remotePools: [REMOTE_POOL] })

describe("removal's remote stop: the remote registry's pool, judged as Solana does (E10 review B1)", () => {
  it('a standard pool still sending is not stopped; both buckets 0/0, no chain config or no registry pool is', async () => {
    const live = { capacity: 100n, rate: 1n }
    const zero = { capacity: 0n, rate: 0n }
    assert.equal(
      (
        (await read(ctxOf(remote({ back: { outbound: live, fast: null } })))) as {
          stopped: boolean
        }
      ).stopped,
      false,
    )
    // the default bucket stopped but the FTF bucket live: still sends fast-finality transfers
    assert.equal(
      (
        (await read(ctxOf(remote({ back: { outbound: zero, fast: live } })))) as {
          stopped: boolean
        }
      ).stopped,
      false,
    )
    assert.deepEqual(await read(ctxOf(remote({ back: { outbound: zero, fast: zero } }))), {
      stopped: true,
    })
    assert.deepEqual(await read(ctxOf(remote({ back: 'none' }))), { stopped: true })
    assert.deepEqual(await read(ctxOf(remote({ registryPool: null }))), { stopped: true })
    // a 2.0 pool whose read shows no FTF bucket is unread, never stopped; below 2.0 there is none
    assert.ok('unread' in (await read(ctxOf(remote({ back: { outbound: zero } })))))
    assert.deepEqual(await read(ctxOf(remote({ version: '1.6.1', back: { outbound: zero } }))), {
      stopped: true,
    })
  })

  it('an EVM remote without getChain is never attestable; a getChain that failed is', async () => {
    assert.deepEqual(
      { ...((await read(ctxOf())) as object), unread: '' },
      { unread: '', attestable: false },
    )
    assert.equal(((await read(ctxOf('fails'))) as { attestable: boolean }).attestable, true)
  })

  it('the block: an attestation passes only an attestable unread remote, never a sending one', () => {
    const unread: RemoteStop = { unread: 'x', attestable: true }
    const notAttestable: RemoteStop = { unread: 'x', attestable: false }
    const sending: RemoteStop = { stopped: false, reason: 'it still sends' }
    assert.equal(remoteStopBlockOf({ stopped: true }, lane, false), null)
    assert.equal(remoteStopBlockOf(unread, lane, true), null)
    assert.match(
      remoteStopBlockOf(unread, lane, false)!.reason,
      /evm\.confirmRemoteOutboundStopped/,
    )
    assert.match(remoteStopBlockOf(notAttestable, lane, true)!.reason, /pass getChain/)
    assert.match(remoteStopBlockOf(sending, lane, true)!.reason, /still sends/)
  })

  it('R1b: a remote multi-token pool is judged by its lane back: no lane is not stopped, paused or stopped is', async () => {
    const mttp = Object.assign(Object.create(EVMChain.prototype) as EVMChain, {
      network: networkInfo(FUJI),
      getTokenAdminRegistryFor: async () => TAR,
      getRegistryTokenConfig: async () => ({ administrator: T, tokenPool: REMOTE_POOL }),
      typeAndVersion: async () => [
        'BurnMintMultiTokenPool',
        '2.1.0-dev',
        'BurnMintMultiTokenPool 2.1.0-dev',
      ],
    })
    const withLane = (view: object) =>
      ({
        ...ctxOf(mttp),
        reads: { remoteLane: async () => view },
      }) as unknown as PlannerContext
    const stopped = (r: RemoteStop) => ('stopped' in r ? r.stopped : 'unread')
    const ok = { status: 'ok' }
    assert.equal(
      stopped(
        // a pool with no lane reads `incomplete`: the no-lane rule, not the status, keeps it unstopped
        await read(
          withLane({
            exists: false,
            outboundStatus: { status: 'incomplete', missing: ['connection'] },
            stopped: { outbound: false },
          }),
        ),
      ),
      false,
    )
    assert.equal(
      stopped(
        await read(withLane({ exists: true, outboundStatus: ok, stopped: { outbound: false } })),
      ),
      false,
    )
    assert.equal(
      stopped(
        await read(
          withLane({
            exists: true,
            outboundStatus: { status: 'paused' },
            stopped: { outbound: false },
          }),
        ),
      ),
      true,
    )
    assert.equal(
      stopped(
        await read(withLane({ exists: true, outboundStatus: ok, stopped: { outbound: true } })),
      ),
      true,
    )
  })
})
