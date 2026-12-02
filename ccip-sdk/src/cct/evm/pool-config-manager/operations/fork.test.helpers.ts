/**
 * Shared helpers for the PoolConfigManager fork tests (anvil forks of live testnets).
 */

import { type JsonRpcProvider, getAddress, isError } from 'ethers'

import type { ChainGetter } from '../../../../chain.ts'
import type { EVMChain } from '../../../../evm/index.ts'
import { CCTTxNotConfirmedError } from '../../../errors.ts'
import type { MultiTokenPoolLaneKey } from '../../../multi-token-pool.ts'
import { EVMTokenManager } from '../../index.ts'
import { noteMinedBlock } from '../../mined-block.ts'

/**
 * `hash`'s receipt, waiting by hash (never resubmitting) through up to five 180 s waits: a fork
 * fetching upstream state can take minutes to mine.
 */
export async function patientReceipt(provider: JsonRpcProvider, hash: string) {
  for (let i = 0; ; i++) {
    try {
      return await provider.waitForTransaction(hash, 1, 180_000)
    } catch (err) {
      if (i >= 4 || !isError(err, 'TIMEOUT')) throw err
    }
  }
}

/**
 * The anvil fork options of the MTTP fork suites: generous retries, backoff and timeout for an
 * upstream that degrades under load, and a pinned fork block when `FORK_BLOCK_<NAME>` is set (`NAME`
 * the RPC variable without `RPC_`, e.g. `FORK_BLOCK_SEPOLIA`), so a rerun reuses anvil's RPC cache.
 */
export function mttpForkOptions(rpc: string): {
  retries: number
  timeout: number
  forkRetryBackoff: number
  forkBlockNumber?: number
} {
  const pinned = process.env[`FORK_BLOCK_${rpc.replace(/^RPC_/, '')}`]
  return {
    retries: 12,
    timeout: 45_000,
    forkRetryBackoff: 3_000,
    ...(pinned && { forkBlockNumber: Number(pinned) }),
  }
}

/**
 * Awaits a signed write and returns its receipt's status (`1` for success; the test asserts it). A
 * fork can mine slower than the confirmation timeout while it fetches upstream state, so a
 * `CCTTxNotConfirmedError` is recovered as its `recovery` says: wait for the receipt by its hash,
 * never resubmit. No sleep afterwards: the SDK itself pins every later MTTP read and build at or
 * after the block the write mined in (`latestBlock`), which the tests rely on.
 */
export async function mined(
  provider: JsonRpcProvider,
  write: Promise<{ hash: string }>,
): Promise<number | null | undefined> {
  let hash: string
  try {
    ;({ hash } = await write)
  } catch (err) {
    if (!(err instanceof CCTTxNotConfirmedError)) throw err
    hash = String(err.context.txHash)
  }
  const receipt = await patientReceipt(provider, hash)
  return receipt?.status
}

/**
 * Awaits a signed deploy and returns the deployed address: a deploy the fork confirms after the
 * timeout is recovered by its hash (never resubmitted), its address read from the receipt, and the
 * block recorded as the read-after-write floor, as the SDK records it on the happy path.
 */
export async function deployed(
  chain: Parameters<typeof noteMinedBlock>[0],
  provider: JsonRpcProvider,
  deploy: Promise<{ contractAddress: string }>,
): Promise<string> {
  try {
    return (await deploy).contractAddress
  } catch (err) {
    if (!(err instanceof CCTTxNotConfirmedError)) throw err
    const receipt = await patientReceipt(provider, String(err.context.txHash))
    if (receipt?.status !== 1 || !receipt.contractAddress) throw err
    noteMinedBlock(chain, receipt.blockNumber)
    return getAddress(receipt.contractAddress)
  }
}

/** Named drift checks a fixture lane is gated on: raw view reads, never the lane check. */
export type LaneDrift =
  | 'CLOSED'
  | 'PAUSED'
  | 'NO_REMOTE_POOL'
  | 'REMOTE_POOL_NO_CODE'
  | 'RECORD_GAS_BELOW_MARGIN'
  | 'REMOTE_RECORD_GAS_BELOW_MARGIN'

/**
 * The live drift of a fixture lane, read from raw contract state (the PCM's lane views on both
 * chains and the remote pool's code), never through the lane check or the guards: a regression in
 * the code under test can never turn a test into a skip. Each drift is named with what was read.
 */
export async function readLaneDrift(
  chain: EVMChain,
  lane: MultiTokenPoolLaneKey & { poolAddress: string },
  getChain: ChainGetter,
): Promise<{ drift: LaneDrift; read: string }[]> {
  const key = { tokenAddress: lane.tokenAddress, remoteChainSelector: lane.remoteChainSelector }
  const at = { poolAddress: lane.poolAddress, lanes: [key] }
  const local = EVMTokenManager.fromChain(chain)
  const [[connection], [fee], [verification]] = await Promise.all([
    local.getMultiTokenPoolLaneConnections(at),
    local.getMultiTokenPoolLaneTokenTransferFeeConfigs(at),
    local.getMultiTokenPoolLaneVerifications(at),
  ])
  const drift: { drift: LaneDrift; read: string }[] = []
  if (!connection!.hasConnection) return [{ drift: 'CLOSED', read: 'hasConnection false' }]
  if (connection!.isOutboundPaused || connection!.isInboundPaused)
    drift.push({
      drift: 'PAUSED',
      read: `outbound paused ${connection!.isOutboundPaused}, inbound paused ${connection!.isInboundPaused}`,
    })
  const remotePool = connection!.remotePools[0]?.address
  if (!remotePool) return [...drift, { drift: 'NO_REMOTE_POOL', read: 'remotePools []' }]
  const remote = (await getChain(lane.remoteChainSelector)) as EVMChain
  if ((await remote.provider.getCode(remotePool)) === '0x')
    return [...drift, { drift: 'REMOTE_POOL_NO_CODE', read: `${remotePool} has no code` }]
  // the remote lane back, when the remote pool is a multi-token pool
  let back: { hook: string | null; destGasOverhead?: number } | undefined
  const [remoteType] = await remote.typeAndVersion(remotePool).catch(() => [''])
  if (remoteType.includes('MultiTokenPool') && connection!.remoteToken) {
    const backAt = {
      poolAddress: remotePool,
      lanes: [
        { tokenAddress: connection!.remoteToken, remoteChainSelector: chain.network.chainSelector },
      ],
    }
    const remoteCct = EVMTokenManager.fromChain(remote)
    const [[backFee], [backVerification]] = await Promise.all([
      remoteCct.getMultiTokenPoolLaneTokenTransferFeeConfigs(backAt),
      remoteCct.getMultiTokenPoolLaneVerifications(backAt),
    ])
    back = {
      hook: backVerification!.hook,
      ...(backFee!.isEnabled && { destGasOverhead: backFee!.destGasOverhead }),
    }
  }
  const margin = (hook: unknown) => 200_000 + (hook ? 100_000 : 0)
  if (fee!.isEnabled && fee!.destGasOverhead < margin(back?.hook))
    drift.push({
      drift: 'RECORD_GAS_BELOW_MARGIN',
      read: `destGasOverhead ${fee!.destGasOverhead}, remote hook ${back?.hook ?? 'none'}`,
    })
  if (
    verification!.hook &&
    back?.destGasOverhead !== undefined &&
    back.destGasOverhead < margin(true)
  )
    drift.push({
      drift: 'REMOTE_RECORD_GAS_BELOW_MARGIN',
      read: `remote destGasOverhead ${back.destGasOverhead}, local hook ${verification!.hook}`,
    })
  return drift
}

/**
 * Skips a test whose fixture lane has drifted on the live chain (or the fork of it), by
 * {@link readLaneDrift} only. Returns `true` when it skipped. Never gate a test of the lane check or
 * the guards on anything but these raw reads.
 */
export async function skipOnLaneDrift(
  t: { skip(message?: string): void },
  chain: EVMChain,
  lane: MultiTokenPoolLaneKey & { poolAddress: string },
  getChain: ChainGetter,
): Promise<boolean> {
  const drift = await readLaneDrift(chain, lane, getChain)
  if (!drift.length) return false
  t.skip(
    `live drift: the fixture lane ${lane.tokenAddress} → ${lane.remoteChainSelector} on ${lane.poolAddress}: ${drift
      .map((d) => `${d.drift} (${d.read})`)
      .join('; ')}; fix the live lane, or point the test at another`,
  )
  return true
}
