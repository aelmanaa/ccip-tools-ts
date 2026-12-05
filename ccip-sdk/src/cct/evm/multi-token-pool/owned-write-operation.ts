/**
 * The base of every owner-gated multi-token pool write: a write to the pool, a policy store or a
 * hook contract itself (not through the PoolConfigManager), gated by the contract's `Ownable2Step`
 * owner, or by its pending owner for an accept.
 *
 * @packageDocumentation
 */

import { type Result, getAddress, keccak256 } from 'ethers'

import type { ChainGetter } from '../../../chain.ts'
import type { EVMChain } from '../../../evm/index.ts'
import type { UnsignedEVMTx } from '../../../evm/types.ts'
import { ChainFamily } from '../../../networks.ts'
import { canonicalHash, sealMultiTokenPoolSnapshot } from '../../canonical.ts'
import { CCTParamsInvalidError } from '../../errors.ts'
import { assertSnapshotHolds } from '../../multi-token-pool-guard-core.ts'
import type { MultiTokenPoolSnapshot, MultiTokenPoolSnapshotCheck } from '../../multi-token-pool.ts'
import { latestBlock } from '../mined-block.ts'
import { revertRefusal } from '../pool-config-manager/guard-run.ts'
import { simulateEVMTx } from '../simulate.ts'
import { validateNonZeroAddress } from '../validate.ts'
import {
  type MultiTokenPoolContractType,
  type MultiTokenPoolHooksType,
  type MultiTokenPoolSingleFunctionOperation,
  MULTI_TOKEN_POOL_HOOKS_TYPES,
  MULTI_TOKEN_POOL_TYPES,
  MultiTokenPoolVersion,
  POLICY_STORE_TYPES,
  assertMultiTokenPoolAuxContract,
  getMultiTokenPoolInterface,
  multiTokenPoolFunctionOf,
  readOwnership,
  resolveMultiTokenPoolContract,
} from './contracts.ts'
import {
  type MultiTokenPoolUnsealedUnsignedTx,
  type MultiTokenPoolUnsignedTx,
  type MultiTokenPoolWriteImpact,
  MultiTokenPoolWriteOperation,
  recheckSealedFacts,
  refusedRecheck,
} from './write-operation.ts'

/** The contracts an owner-gated MTTP write targets. @internal */
export type MultiTokenPoolOwnedTargetKind = 'pool' | 'policyStore' | 'hooks'

/** How each kind of owned target is named, resolved and labelled. */
const OWNED_TARGETS = {
  pool: { param: 'poolAddress', label: 'multi-token pool', types: MULTI_TOKEN_POOL_TYPES },
  policyStore: { param: 'policyStore', label: 'policy store', types: POLICY_STORE_TYPES },
  hooks: { param: 'hooks', label: 'hook contract', types: MULTI_TOKEN_POOL_HOOKS_TYPES },
} as const satisfies Record<
  MultiTokenPoolOwnedTargetKind,
  { param: string; label: string; types: readonly MultiTokenPoolContractType[] }
>

/** The param naming an owned target of `kind` (`poolAddress`, `policyStore` or `hooks`). @internal */
export type MultiTokenPoolOwnedTargetParam<K extends MultiTokenPoolOwnedTargetKind> =
  (typeof OWNED_TARGETS)[K]['param']

/** A resolved owned target, its owner and its pending transfer, read at one block. @internal */
export type MultiTokenPoolOwnedWriteContext = {
  /** The target. */
  address: string
  /** Its reported type. */
  type: MultiTokenPoolContractType
  /** Its version (hooks gate on type only and use the vendored `2.1.0-dev` ABI). */
  version: MultiTokenPoolVersion
  /** The block every read is pinned to. */
  blockTag: number
  /** `owner()`. */
  owner: string
  /** The proposed owner that has not accepted, or `null`. */
  pendingOwner: string | null
  /** What a sealed write is judged on ({@link MultiTokenPoolOwnedWriteOperation.readFacts}); `{}` otherwise. */
  facts: Record<string, unknown>
}

/** A resolved owned target: its reported type and version. @internal */
export type MultiTokenPoolOwnedTarget = {
  /** The reported contract type. */
  type: MultiTokenPoolContractType
  /** Its version (hooks gate on type only: the vendored `2.1.0-dev`). */
  version: MultiTokenPoolVersion
}

/** The impact fields an owned write's own guard reports (lanes, findings, follow-ups, snapshot). @internal */
export type MultiTokenPoolOwnedWriteImpact = Omit<
  MultiTokenPoolWriteImpact,
  'projectionVerified' | 'simulatedFrom'
> & { snapshot?: MultiTokenPoolSnapshot }

/**
 * Whether an owned write seals a snapshot, and how its build becomes its unsigned result `Tx`.
 * {@link UNSEALED_OWNED_WRITE} and {@link SEALED_OWNED_WRITE} are the two; each op names its own.
 * @internal
 */
export type MultiTokenPoolOwnedSealing<Tx> = {
  /**
   * Whether the write seals a snapshot (it is judged on chain state no calldata shows: a store's
   * callers, the pools a PCM serves). A sealed op implements `readFacts` and `paramsFromCalldata`, and
   * `checkMultiTokenPoolSnapshot` re-checks it through `recheck`.
   */
  readonly seals: boolean
  /**
   * Seals through `seal` now when the write seals (so a stale `expectedSnapshot` throws before the
   * `sender` simulation), and returns how the built transaction becomes the result.
   */
  finish(seal: () => MultiTokenPoolSnapshot): (built: MultiTokenPoolUnsealedUnsignedTx) => Tx
}

/** An owned write that seals no snapshot: its result is the build. @internal */
export const UNSEALED_OWNED_WRITE: MultiTokenPoolOwnedSealing<MultiTokenPoolUnsealedUnsignedTx> = {
  seals: false,
  finish: () => (built) => built,
}

/** An owned write that seals a snapshot: its result carries it. @internal */
export const SEALED_OWNED_WRITE: MultiTokenPoolOwnedSealing<MultiTokenPoolUnsignedTx> = {
  seals: true,
  finish: (seal) => {
    const snapshot = seal()
    return (built) => ({ ...built, snapshot })
  },
}

/**
 * Base of every owner-gated MTTP write. Subclasses name the target kind, encode the calldata, and may
 * judge the write (lanes, follow-ups, a snapshot); the base resolves the target, pre-flights `sender`
 * against `owner()` (or the pending owner), and simulates the write from `sender` at the same block.
 * @internal
 */
export abstract class MultiTokenPoolOwnedWriteOperation<
  K extends MultiTokenPoolOwnedTargetKind,
  P extends { [k in MultiTokenPoolOwnedTargetParam<K>]: string } & {
    sender?: string
    expectedSnapshot?: MultiTokenPoolSnapshot
  },
  Parsed extends P = P,
  Tx extends UnsignedEVMTx & MultiTokenPoolWriteImpact & { snapshot?: MultiTokenPoolSnapshot } =
    MultiTokenPoolUnsealedUnsignedTx,
> extends MultiTokenPoolWriteOperation<P, Parsed, Tx> {
  /** The kind of contract the write targets. */
  protected abstract readonly kind: K
  /** Who may send it: the owner (default), or the pending owner (an accept). */
  protected readonly signer: 'owner' | 'pendingOwner' = 'owner'
  /**
   * Whether the write seals a snapshot, and its result shape: {@link SEALED_OWNED_WRITE} (with
   * {@link readFacts} and {@link paramsFromCalldata}, re-checked through {@link recheck}) or
   * {@link UNSEALED_OWNED_WRITE}. Public for the snapshot-check registry test.
   * @internal
   */
  abstract readonly sealing: MultiTokenPoolOwnedSealing<Tx>

  /**
   * The chain facts a sealed write is judged on, read at `ctx.blockTag`: sealed, and re-read through
   * this same method by the snapshot check. Its `encode` judges on `ctx.facts`, never on a second read.
   */
  protected readFacts(
    _chain: EVMChain,
    _params: Parsed,
    _ctx: Omit<MultiTokenPoolOwnedWriteContext, 'facts'>,
  ): Promise<Record<string, unknown>> | Record<string, unknown> {
    return {}
  }

  /** The confirmations a sealed write was built with, sealed under `confirm.*` for its re-check. */
  protected confirmations(_params: Parsed): Record<string, unknown> {
    return {}
  }

  /**
   * This op's params recovered from its own calldata, for the snapshot check of a sealed write.
   * @param sealed - The values the proposal sealed (its `confirm.*` confirmations).
   */
  paramsFromCalldata(
    _args: Result,
    _target: string,
    _sender: string,
    _sealed: Record<string, unknown>,
  ): P | undefined {
    return undefined
  }

  /**
   * Re-checks a proposal of this sealed write on current state (see `recheckSealedFacts`).
   * @throws {@link CCTParamsInvalidError} if the calldata is not this op's, or the op refuses the
   *   current state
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
      /** Resolves the remote chains a rebuild reads (a lane check). */
      getChain?: ChainGetter
    },
  ): Promise<MultiTokenPoolSnapshotCheck> {
    const address = getAddress(to)
    const { type, version } = await this.resolveTarget(chain, address)
    let args: Result
    try {
      args = ownedTargetInterface({ type, version }).decodeFunctionData(
        multiTokenPoolFunctionOf(this.name as MultiTokenPoolSingleFunctionOperation),
        data,
      )
    } catch (cause) {
      throw new CCTParamsInvalidError(
        this.name,
        'transaction',
        `is not a ${this.name} call, which the snapshot was built for`,
        { cause: cause instanceof Error ? cause : undefined },
      )
    }
    const raw = this.paramsFromCalldata(args, address, sender, snapshot.expected)
    if (raw === undefined)
      throw new CCTParamsInvalidError(this.name, 'snapshot', `${this.name} seals no snapshot`)
    const params = this.prepare({ ...raw, sender })
    const blockTag = await latestBlock(chain)
    const { owner, pendingOwner } = await readOwnership(chain, address, blockTag)
    const facts = await this.readFacts(chain, params, {
      address,
      type,
      version,
      blockTag,
      owner,
      pendingOwner,
    })
    // a rebuild the op refuses now is the re-check's answer (m4), as on the PCM path
    return recheckSealedFacts({
      snapshot,
      facts,
      rebuild: async () => {
        const rebuilt = await this.generate(chain, {
          ...raw,
          sender,
          ...(getChain && { getChain }),
        } as P)
        return { snapshot: rebuilt.snapshot!, warnings: rebuilt.warnings }
      },
      tolerated: (c) => this.tolerated(c),
    }).catch(refusedRecheck)
  }

  /** Encodes the calldata sent to the target. */
  protected abstract encode(
    chain: EVMChain,
    params: Parsed,
    ctx: MultiTokenPoolOwnedWriteContext,
  ): string | Promise<string>

  /**
   * The target types this op accepts; defaults to every type of its kind (an op on the
   * external-blocklist hooks narrows it).
   */
  protected targetTypes(): readonly MultiTokenPoolContractType[] {
    return OWNED_TARGETS[this.kind].types
  }

  /**
   * Checks the write against the state at `ctx.blockTag` and reports its impact. The default judges
   * nothing: a write that changes no lane.
   */
  protected judge(
    _chain: EVMChain,
    _params: Parsed,
    _ctx: MultiTokenPoolOwnedWriteContext,
    _data: string,
  ): Promise<MultiTokenPoolOwnedWriteImpact> | MultiTokenPoolOwnedWriteImpact {
    return { affectedLanes: [], goingLive: [], warnings: [] }
  }

  /** The address the write targets. */
  protected targetOf(params: Parsed): string {
    return params[OWNED_TARGETS[this.kind].param as MultiTokenPoolOwnedTargetParam<K>]
  }

  /** Validates the target address; subclasses validate their own fields after it. */
  protected override prepare(params: P): Parsed {
    const { param } = OWNED_TARGETS[this.kind]
    validateNonZeroAddress(this.name, param, params[param as MultiTokenPoolOwnedTargetParam<K>])
    // `sender` is validated by `generate`, before any RPC
    return params as Parsed
  }

  protected async buildUnsigned(chain: EVMChain, params: Parsed): Promise<Tx> {
    const address = getAddress(this.targetOf(params))
    const { type, version } = await this.resolveTarget(chain, address)
    const blockTag = await latestBlock(chain)
    const { owner, pendingOwner } = await readOwnership(chain, address, blockTag)
    const base = { address, type, version, blockTag, owner, pendingOwner }
    if (params.sender !== undefined) this.assertSigner(params, base, getAddress(params.sender))
    const ctx: MultiTokenPoolOwnedWriteContext = {
      ...base,
      facts: this.sealing.seals ? await this.readFacts(chain, params, base) : {},
    }
    const data = await this.encode(chain, params, ctx)
    const impact = await this.judge(chain, params, ctx, data)
    const finish = this.sealing.finish(() => this.seal(params, ctx, data))
    if (params.sender !== undefined) {
      const sim = await simulateEVMTx(
        chain,
        { family: ChainFamily.EVM, transactions: [{ to: address, data }] },
        { from: params.sender, blockTag },
      )
      if (!sim.success)
        throw revertRefusal(
          { operation: this.name, errorContext: this.errorContext(params) },
          'sender',
          `the write reverts when ${getAddress(params.sender)} executes it`,
          sim,
          'sender',
        )
    }
    return finish({
      family: ChainFamily.EVM,
      // `generate` sets `from` to the sender
      transactions: [{ to: address, data }],
      projectionVerified: false,
      simulatedFrom: params.sender !== undefined ? 'sender' : 'none',
      ...impact,
    })
  }

  /**
   * The snapshot of a sealed write: its facts and confirmations, and the calldata. Its guard inputs
   * are its facts (no lane projection applies), so the input hash is a constant. A caller's
   * `expectedSnapshot` must still hold.
   * @throws {@link CCTStateChangedError} if `expectedSnapshot` no longer holds
   */
  private seal(params: Parsed, ctx: MultiTokenPoolOwnedWriteContext, data: string) {
    const confirmations = Object.fromEntries(
      Object.entries(this.confirmations(params)).map(([k, v]) => [`confirm.${k}`, v]),
    )
    const current = {
      calldataHash: keccak256(data),
      guardInputsHash: canonicalHash({}),
      expected: { ...ctx.facts, ...confirmations },
    }
    if (params.expectedSnapshot)
      assertSnapshotHolds(this.name, params.expectedSnapshot, current, (c) => this.tolerated(c))
    return sealMultiTokenPoolSnapshot({
      observedAt: BigInt(ctx.blockTag),
      operation: this.name,
      ...current,
    })
  }

  /** Resolves the target: exact type and version, or type only for hooks. */
  protected async resolveTarget(
    chain: EVMChain,
    address: string,
  ): Promise<MultiTokenPoolOwnedTarget> {
    const types = this.targetTypes()
    if (this.kind !== 'hooks') return resolveMultiTokenPoolContract(chain, address, types)
    const type = await assertMultiTokenPoolAuxContract(
      chain,
      address,
      types as readonly MultiTokenPoolHooksType[],
    )
    return { type, version: MultiTokenPoolVersion.V2_1_0_DEV }
  }

  /** The `sender` pre-flight: the owner, or the pending owner for an accept. */
  private assertSigner(
    params: Parsed,
    ctx: Omit<MultiTokenPoolOwnedWriteContext, 'facts'>,
    sender: string,
  ): void {
    const { label } = OWNED_TARGETS[this.kind]
    if (this.signer === 'owner') {
      if (sender !== ctx.owner)
        throw this.refuse('sender', `must be the ${label} owner (${ctx.owner})`, params)
      return
    }
    if (ctx.pendingOwner === null)
      throw this.refuse(
        'sender',
        `must be the pending owner of the ${label}, but no ownership transfer is pending (owner ${ctx.owner})`,
        params,
      )
    if (sender !== ctx.pendingOwner)
      throw this.refuse(
        'sender',
        `must be the pending owner of the ${label} (${ctx.pendingOwner})`,
        params,
      )
  }
}

/** The interface an owned target's calldata is encoded with. @internal */
export function ownedTargetInterface(
  ctx: Pick<MultiTokenPoolOwnedWriteContext, 'type' | 'version'>,
) {
  return getMultiTokenPoolInterface(ctx.type, ctx.version)
}

/** The label of an owned target kind, for reasons. @internal */
export function ownedTargetLabel(kind: MultiTokenPoolOwnedTargetKind): string {
  return OWNED_TARGETS[kind].label
}
