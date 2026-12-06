/**
 * setPool — registers a pool for a token in the TokenAdminRegistry.
 * Version-independent (v1.5–v2.0 share one encoding).
 *
 * @remarks For a pool that does not answer `typeAndVersion` as a multi-token pool (a custom pool, any
 * other pool, the zero address), the calldata is main's; the build adds one `typeAndVersion` read
 * of the pool (a transport error there fails the build), and a multi-token pool of a version the
 * SDK does not support is refused. For a multi-token pool, every lane its PCM has
 * for the token goes live through it: each runs the lane check (`checkMultiTokenPoolLane`, no
 * attestations). `checkLanes: 'fund-loss'` (the default) refuses only the findings that lose funds
 * (`POOL_DATA_FORMAT_MISMATCH`, `REMOTE_TOKEN_ENCODING`, `REMOTE_TOKEN_SHARED`, `NO_REMOTE_POOL`) and
 * returns the rest in `warnings`; `'all'` refuses every error finding. A direction held by a pause
 * or a stop does not go live, so `LANE_PAUSED` / `LANE_STOPPED` never refuse (the unpause or lift
 * check judges it); on a lane paused outbound, `POOL_DATA_FORMAT_MISMATCH` and
 * `REMOTE_TOKEN_ENCODING` wait for the unpause check too. `NO_REMOTE_POOL` waits only on a
 * token-level pause or a stop (the guard's onboarding exception). A long-data lane not paused
 * outbound must have its remote read (`getChain`), since its format decides whether a send mints; a
 * legacy lane builds without it. A token the PCM does not register is `TOKEN_NOT_REGISTERED`: a
 * warning, refused under `'all'`. `requireOutboundPause` also requires the token served by the pool
 * and paused outbound.
 *
 * The multi-token pool path seals a snapshot of what it judged (the registry's pool, the PCM, the
 * lanes and every finding): `checkMultiTokenPoolSnapshot` re-checks a proposal before it executes,
 * and `execute` rebuilds before it sends and refuses if anything moved. Its signed result carries
 * `affectedLanes`, `warnings` and `snapshot`.
 *
 * Known gap (D6): a switch away from a multi-token pool (a rollback to a legacy pool after a failed
 * migration) is main's calldata, unjudged: pending long-format inbound messages then fail on the
 * legacy pool, and remote multi-token pools keep sending long data. Follow the spec's rollback steps
 * (drain, switch the remote sides back to legacy data) before the switch.
 *
 * @packageDocumentation
 */

import { type Result, ZeroAddress, getAddress, keccak256 } from 'ethers'

import type { ChainGetter } from '../../../../chain.ts'
import type { EVMChain } from '../../../../evm/index.ts'
import type { UnsignedEVMTx } from '../../../../evm/types.ts'
import { canonicalHash, sealMultiTokenPoolSnapshot } from '../../../canonical.ts'
import { CCTParamsInvalidError, CCTStateChangedError } from '../../../errors.ts'
import { snapshotChanges } from '../../../multi-token-pool-guard-core.ts'
import type {
  MultiTokenPoolLaneFinding,
  MultiTokenPoolLaneKey,
  MultiTokenPoolRemoteAttestation,
  MultiTokenPoolSnapshot,
  MultiTokenPoolSnapshotCheck,
} from '../../../multi-token-pool.ts'
import type { TransactionResult } from '../../../operation.ts'
import { latestBlock, noteMinedBlock } from '../../mined-block.ts'
import { reportsMultiTokenPool, resolveMultiTokenPool } from '../../multi-token-pool/contracts.ts'
import { recheckSealedFacts, refusedRecheck } from '../../multi-token-pool/write-operation.ts'
import { type EVMExecuteParams, EVMOperation, callTx } from '../../operation.ts'
import { resolvePoolConfigManagerTarget } from '../../pool-config-manager/contracts.ts'
import { validateMultiTokenPoolGuardOptions } from '../../pool-config-manager/guards.ts'
import { CheckMultiTokenPoolLane } from '../../pool-config-manager/operations/check-multi-token-pool-lane.ts'
import {
  laneKey,
  multiTokenPoolSupportedChains,
  tokenRecordsOf,
} from '../../pool-config-manager/projection.ts'
import { readMultiTokenPoolRecordState } from '../../pool-config-manager/record-state.ts'
import { readRegistryPool } from '../../pool-config-manager/serving-pools.ts'
import { readContractTypeOrNull } from '../../query.ts'
import { submit } from '../../submit.ts'
import { validateAddress, validateBoolean, validateOneOf } from '../../validate.ts'
import { getTokenAdminRegistryInterface } from '../contracts.ts'

/** Parameters for `setPool`. Zero `poolAddress` delists the token. */
export type SetPoolParams = {
  tokenAddress: string
  /** The zero address as `poolAddress` delists the token from the registry. */
  poolAddress: string
  /**
   * Contract to resolve the TokenAdminRegistry from. Pass the registry itself for a
   * direct lookup; a Router, OnRamp, OffRamp, or TokenPool also work but add hops and
   * need a configured lane.
   */
  address: string
  sender?: string
  /**
   * Multi-token pools only: which lane-check findings refuse the switch. `'fund-loss'` (default):
   * only those that lose funds; `'all'`: every error finding (the planners set it).
   */
  checkLanes?: 'fund-loss' | 'all'
  /** Multi-token pools only: also require the token served by the pool and paused outbound. */
  requireOutboundPause?: boolean
  /** Multi-token pools only: resolves the remote chains the lane check reads. */
  getChain?: ChainGetter
  /** Multi-token pools only: the lane check's attestations, where the family has no reader. */
  remoteAttestations?: MultiTokenPoolRemoteAttestation[]
  /** Multi-token pools only: lowest resolved `destGasOverhead` the lane check accepts (EVM destinations). */
  minDestGasOverhead?: number
  /** Multi-token pools only: highest resolved transfer fee the lane check accepts, in bps. */
  maxTransferFeeBps?: number
  /**
   * Multi-token pools only: remote chains whose lanes may accept legacy pool data from a remote
   * multi-token pool (the migration planner's window on its own lanes).
   */
  migrationWindowChains?: bigint[]
}

/** Unsigned `setPool`; for a multi-token pool, the lanes it makes live and the non-refused findings. */
export type SetPoolUnsignedTx = UnsignedEVMTx & SetPoolImpact

/** What a switch to a multi-token pool does; absent for any other pool. */
export type SetPoolImpact = {
  /** Multi-token pools only: the lanes the switch makes live. */
  affectedLanes?: MultiTokenPoolLaneKey[]
  /** Multi-token pools only: the lane-check findings `checkLanes` does not refuse. */
  warnings?: MultiTokenPoolLaneFinding[]
  /** Multi-token pools only: what the switch was judged on, for `checkMultiTokenPoolSnapshot`. */
  snapshot?: MultiTokenPoolSnapshot
}

/** Signed `setPool`: the hash, and for a multi-token pool its block and impact. */
export type SetPoolResult = TransactionResult &
  SetPoolImpact & {
    /** Multi-token pools only: the block the switch mined in. */
    blockNumber?: number
  }

/** The findings that lose funds: a burn on this side with no mint on the other. */
const FUND_LOSS: ReadonlySet<MultiTokenPoolLaneFinding['check']> = new Set([
  'POOL_DATA_FORMAT_MISMATCH',
  'REMOTE_TOKEN_ENCODING',
  'REMOTE_TOKEN_SHARED',
  'NO_REMOTE_POOL',
])
/** A held direction does not go live: its unpause or lift check judges it. */
const HELD: ReadonlySet<MultiTokenPoolLaneFinding['check']> = new Set([
  'LANE_PAUSED',
  'LANE_STOPPED',
])
/** The fund-loss rules of the send side, deferred while the lane is paused outbound. */
const OUTBOUND_RULES: ReadonlySet<MultiTokenPoolLaneFinding['check']> = new Set([
  'POOL_DATA_FORMAT_MISMATCH',
  'REMOTE_TOKEN_ENCODING',
])

/**
 * Which lane-check findings of one lane refuse a switch to a multi-token pool, per `checkLanes`:
 * - a held direction (`LANE_PAUSED`, `LANE_STOPPED`) never refuses: it does not go live;
 * - on a lane paused outbound, the send-side format rules wait for the unpause check;
 * - `'fund-loss'` refuses the fund-loss rules, and `REMOTE_UNREADABLE` on a long-data lane that
 *   sends (its format decides whether a send mints); `'all'` refuses every other error.
 * @internal
 */
export function judgeSetPoolLaneFindings(
  findings: readonly MultiTokenPoolLaneFinding[],
  lane: { outboundPaused: boolean; poolDataFormat: 'long' | 'legacy' },
  checkLanes: 'fund-loss' | 'all',
): { refused: MultiTokenPoolLaneFinding[]; warnings: MultiTokenPoolLaneFinding[] } {
  const refused: MultiTokenPoolLaneFinding[] = []
  const warnings: MultiTokenPoolLaneFinding[] = []
  for (const f of findings) {
    const deferred = lane.outboundPaused && OUTBOUND_RULES.has(f.check)
    const unread =
      f.check === 'REMOTE_UNREADABLE' && lane.poolDataFormat === 'long' && !lane.outboundPaused
    const refuses =
      f.severity === 'error' &&
      !deferred &&
      !HELD.has(f.check) &&
      (checkLanes === 'all' || FUND_LOSS.has(f.check) || unread)
    ;(refuses ? refused : warnings).push(f)
  }
  return { refused, warnings }
}

/** Registers a pool for a token in the TokenAdminRegistry resolved from `address`. */
export class SetPool extends EVMOperation<SetPoolParams, SetPoolParams, SetPoolUnsignedTx> {
  readonly name = 'setPool'
  readonly #laneCheck = new CheckMultiTokenPoolLane()

  /** Validates all addresses before any RPC. */
  protected override prepare(p: SetPoolParams): SetPoolParams {
    validateAddress(this.name, 'tokenAddress', p.tokenAddress)
    validateAddress(this.name, 'poolAddress', p.poolAddress)
    validateAddress(this.name, 'address', p.address)
    if (p.checkLanes !== undefined)
      validateOneOf(this.name, 'checkLanes', p.checkLanes, ['fund-loss', 'all'] as const)
    if (p.requireOutboundPause !== undefined)
      validateBoolean(this.name, 'requireOutboundPause', p.requireOutboundPause)
    // the lane check's thresholds, as every MTTP write takes them (E10 review m8)
    validateMultiTokenPoolGuardOptions(this.name, '', {
      minDestGasOverhead: p.minDestGasOverhead,
      maxTransferFeeBps: p.maxTransferFeeBps,
      migrationWindowChains: p.migrationWindowChains,
    })
    return p
  }

  /** Builds `setPool` calldata against the TokenAdminRegistry resolved from `address`. */
  protected async buildUnsigned(chain: EVMChain, p: SetPoolParams): Promise<SetPoolUnsignedTx> {
    const to = await chain.getTokenAdminRegistryFor(p.address)
    // TAR.setPool encoding is version-stable across v1.5–v2.0; no version dispatch needed.
    const data = getTokenAdminRegistryInterface().encodeFunctionData('setPool', [
      p.tokenAddress,
      p.poolAddress,
    ])
    const unsigned = callTx(to, data)
    // the probe: anything that does not report a multi-token pool builds as it always did
    const pool = getAddress(p.poolAddress)
    const type = pool === ZeroAddress ? null : await readContractTypeOrNull(chain, pool)
    if (type === null || !reportsMultiTokenPool(type)) {
      if (p.requireOutboundPause)
        throw new CCTParamsInvalidError(
          this.name,
          'requireOutboundPause',
          `applies to multi-token pools only, and ${pool} is not one`,
        )
      return unsigned
    }
    const { judged, facts, blockTag } = await this.#checkMultiTokenPool(chain, p, pool, to)
    const snapshot = sealMultiTokenPoolSnapshot({
      observedAt: BigInt(blockTag),
      operation: this.name,
      calldataHash: keccak256(unsigned.transactions[0]!.data as string),
      guardInputsHash: canonicalHash({}),
      expected: {
        ...facts,
        'confirm.checkLanes': p.checkLanes ?? 'fund-loss',
        'confirm.requireOutboundPause': !!p.requireOutboundPause,
        // the thresholds judged with: a re-check rebuilds with them (attestations expire: passed fresh)
        'confirm.minDestGasOverhead': p.minDestGasOverhead ?? null,
        'confirm.maxTransferFeeBps': p.maxTransferFeeBps ?? null,
        'confirm.migrationWindowChains': (p.migrationWindowChains ?? []).map(String),
      },
    })
    return { ...unsigned, ...judged, snapshot }
  }

  /**
   * {@link generate}, then sign and submit. For a multi-token pool, the switch is rebuilt right before
   * the send and refused if anything it was judged on moved; the result carries its impact.
   * @throws {@link CCTStateChangedError} if what the switch was judged on moved before the send
   */
  override async execute(
    chain: EVMChain,
    params: EVMExecuteParams<SetPoolParams>,
  ): Promise<SetPoolResult> {
    const sender = await this.resolveWalletSender(params.wallet, params.sender)
    const first = await this.generate(chain, { ...params, sender })
    let unsigned = first
    if (first.snapshot) {
      unsigned = await this.generate(chain, { ...params, sender })
      const changed = snapshotChanges(first.snapshot, unsigned.snapshot!)
      if (first.snapshot.calldataHash !== unsigned.snapshot!.calldataHash)
        changed.unshift({
          path: 'calldataHash',
          expected: first.snapshot.calldataHash,
          actual: unsigned.snapshot!.calldataHash,
        })
      if (changed.length)
        throw new CCTStateChangedError(
          this.name,
          `${changed.map((c) => c.path).join(', ')} moved between the build and the send`,
          { context: { changed } },
        )
    }
    const { response, receipt } = await submit(chain, params.wallet, unsigned, this.name, {
      ...(params.confirmTimeoutMs !== undefined && { confirmTimeoutMs: params.confirmTimeoutMs }),
    })
    if (!unsigned.snapshot) return { hash: response.hash }
    noteMinedBlock(chain, receipt.blockNumber)
    const { family: _, transactions: __, ...impact } = unsigned
    return { hash: response.hash, blockNumber: receipt.blockNumber, ...impact }
  }

  /**
   * Re-checks a proposal of a switch to a multi-token pool on current state: the switch is rebuilt
   * from the calldata (the sealed `checkLanes` / `requireOutboundPause` with it), and what it is
   * judged on now is compared with what was sealed. A refusal now is returned as findings.
   * @throws {@link CCTParamsInvalidError} if the calldata is not a `setPool` call
   * @internal
   */
  async recheck(
    chain: EVMChain,
    {
      data,
      to,
      sender,
      snapshot,
      getChain,
    }: {
      data: string
      to: string
      sender: string
      snapshot: MultiTokenPoolSnapshot
      getChain?: ChainGetter
    },
  ): Promise<MultiTokenPoolSnapshotCheck> {
    let args: Result
    try {
      args = getTokenAdminRegistryInterface().decodeFunctionData('setPool', data)
    } catch (cause) {
      throw new CCTParamsInvalidError(
        this.name,
        'transaction',
        'is not a setPool call, which the snapshot was built for',
        {
          cause: cause instanceof Error ? cause : undefined,
        },
      )
    }
    const checkLanes = snapshot.expected['confirm.checkLanes']
    const params: SetPoolParams = {
      tokenAddress: getAddress(String(args[0])),
      poolAddress: getAddress(String(args[1])),
      address: getAddress(to),
      sender,
      ...((checkLanes === 'all' || checkLanes === 'fund-loss') && { checkLanes }),
      ...(snapshot.expected['confirm.requireOutboundPause'] === true && {
        requireOutboundPause: true,
      }),
      ...(typeof snapshot.expected['confirm.minDestGasOverhead'] === 'number' && {
        minDestGasOverhead: snapshot.expected['confirm.minDestGasOverhead'],
      }),
      ...(typeof snapshot.expected['confirm.maxTransferFeeBps'] === 'number' && {
        maxTransferFeeBps: snapshot.expected['confirm.maxTransferFeeBps'],
      }),
      ...(Array.isArray(snapshot.expected['confirm.migrationWindowChains']) &&
        (snapshot.expected['confirm.migrationWindowChains'] as string[]).length && {
          migrationWindowChains: (
            snapshot.expected['confirm.migrationWindowChains'] as string[]
          ).map((c) => BigInt(c)),
        }),
      ...(getChain && { getChain }),
    }
    let rebuilt: SetPoolUnsignedTx
    try {
      rebuilt = await this.generate(chain, params)
    } catch (err) {
      // a refusal now is the re-check's answer, not an error of the check (m4)
      return refusedRecheck(err)
    }
    if (!rebuilt.snapshot)
      return {
        ok: false,
        changed: [{ path: 'pool.type', expected: 'multi-token pool', actual: 'another pool' }],
        findings: [],
      }
    const facts = Object.fromEntries(
      Object.entries(rebuilt.snapshot.expected).filter(([path]) => !path.startsWith('confirm.')),
    )
    return recheckSealedFacts({
      snapshot,
      facts,
      rebuild: () =>
        Promise.resolve({ snapshot: rebuilt.snapshot!, warnings: rebuilt.warnings ?? [] }),
      tolerated: () => false,
    })
  }

  /**
   * The lanes a switch to a multi-token pool makes live, each checked; refused per `checkLanes`.
   * @throws {@link CCTParamsInvalidError} if a lane has a refused finding, or `requireOutboundPause`
   *   is set and the token is not served or not paused outbound
   */
  async #checkMultiTokenPool(
    chain: EVMChain,
    p: SetPoolParams,
    pool: string,
    registry: string,
  ): Promise<{
    judged: Required<Pick<SetPoolUnsignedTx, 'affectedLanes' | 'warnings'>>
    facts: Record<string, unknown>
    blockTag: number
  }> {
    await resolveMultiTokenPool(chain, pool)
    const pcm = await resolvePoolConfigManagerTarget(chain, { poolAddress: pool })
    const token = getAddress(p.tokenAddress)
    const blockTag = await latestBlock(chain)
    const [{ state }, registryPool] = await Promise.all([
      readMultiTokenPoolRecordState(chain, pcm.address, pcm.version, {
        blockTag,
        tokenAddresses: [token],
      }),
      readRegistryPool(chain, registry, token),
    ])
    const records = tokenRecordsOf(state, token)
    if (p.requireOutboundPause) {
      if (!records?.profile?.isRegistered)
        throw new CCTParamsInvalidError(
          this.name,
          'requireOutboundPause',
          `${token} is not served by ${pool} (not registered on its PoolConfigManager): register it first`,
        )
      if (!records.isOutboundPaused)
        throw new CCTParamsInvalidError(
          this.name,
          'requireOutboundPause',
          `${token} is not paused outbound on ${pool}: pause it (pauseMultiTokenPoolTokens) before the switch`,
        )
    }
    const lanes = multiTokenPoolSupportedChains(state, token).map((remoteChainSelector) => ({
      tokenAddress: token,
      remoteChainSelector,
    }))
    const refused: MultiTokenPoolLaneFinding[] = []
    const warnings: MultiTokenPoolLaneFinding[] = []
    // the PCM must register the token, or every transfer through the pool reverts (m8)
    if (!records?.profile?.isRegistered)
      (p.checkLanes === 'all' ? refused : warnings).push({
        check: 'TOKEN_NOT_REGISTERED',
        severity: p.checkLanes === 'all' ? 'error' : 'warning',
        tokenAddress: token,
        remoteChainSelector: 0n,
        reason: `the PoolConfigManager ${pcm.address} does not register ${token}: every transfer through ${pool} reverts until it does`,
      })
    for (const lane of lanes) {
      const { lane: read, findings } = await this.#laneCheck.checkWith(
        chain,
        {
          ...lane,
          poolAddress: pool,
          ...(p.getChain && { getChain: p.getChain }),
          ...(p.remoteAttestations && { remoteAttestations: p.remoteAttestations }),
          ...(p.minDestGasOverhead !== undefined && { minDestGasOverhead: p.minDestGasOverhead }),
          ...(p.maxTransferFeeBps !== undefined && { maxTransferFeeBps: p.maxTransferFeeBps }),
          ...(p.migrationWindowChains?.length && {
            migrationWindowChains: p.migrationWindowChains,
          }),
        },
        pool,
        pcm,
      )
      const judged = judgeSetPoolLaneFindings(
        findings,
        {
          outboundPaused: read.outboundStatus.status === 'paused',
          poolDataFormat: read.poolDataFormat,
        },
        p.checkLanes ?? 'fund-loss',
      )
      refused.push(...judged.refused)
      warnings.push(...judged.warnings)
    }
    if (refused.length)
      throw new CCTParamsInvalidError(
        this.name,
        'poolAddress',
        `${pool} would make ${lanes.length} lane(s) of ${token} live with ${refused.length} problem(s): ${refused
          .map((f) => `${f.check} → ${f.remoteChainSelector}: ${f.reason}`)
          .join('; ')}`,
        { context: { findings: refused } },
      )
    // what the switch was judged on: a re-check compares it (the findings carry the remote facts)
    const facts = {
      'registry.pool': registryPool ?? ZeroAddress,
      'pool.poolConfigManager': pcm.address,
      'token.registered': !!records?.profile?.isRegistered,
      'token.outboundPaused': !!records?.isOutboundPaused,
      lanes: lanes.map((l) => laneKey(l.tokenAddress, l.remoteChainSelector)),
      findings: warnings
        .map((f) => `${f.check}:${f.severity}:${laneKey(f.tokenAddress, f.remoteChainSelector)}`)
        .sort(),
    }
    return { judged: { affectedLanes: lanes, warnings }, facts, blockTag }
  }
}
