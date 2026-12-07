/**
 * `getPoolGroupTransactionEvents` (S9a review major 3): the pool-group events of any landed
 * transaction, for callers that did not send it through a signed op (a Squads vault execution, an
 * unsigned build signed elsewhere). The same reader the signed ops use (`landedPoolGroupEvents`).
 *
 * @packageDocumentation
 */

import type { PublicKey } from '@solana/web3.js'

import type { SolanaChain } from '../../../../solana/index.ts'
import { CCTOperationUnsupportedError, CCTParamsInvalidError } from '../../../errors.ts'
import type { MultiTokenPoolLaneFinding } from '../../../multi-token-pool.ts'
import { SolanaQuery } from '../../query.ts'
import {
  type PoolGroupEvent,
  joinPoolGroupRateLimitEvents,
  landedPoolGroupEvents,
} from '../events.ts'
import { isUnread } from '../lane.ts'
import { poolGroupProgramStage, stageAtLeast } from '../program.ts'
import type {
  GetPoolGroupTransactionEventsParams,
  GetPoolGroupTransactionEventsResult,
} from '../types.ts'
import { parsePoolGroupProgram } from './common.ts'
import { readPoolGroupLaneStates } from './lane.ts'

type ParsedEvents = { program: PublicKey; signature: string }

/** Reads the pool-group events a landed transaction emitted, and the warnings they carry. */
export class GetPoolGroupTransactionEvents extends SolanaQuery<
  GetPoolGroupTransactionEventsParams,
  GetPoolGroupTransactionEventsResult,
  ParsedEvents
> {
  readonly name = 'getPoolGroupTransactionEvents'

  /** @throws {@link CCTParamsInvalidError} if the signature or program is invalid */
  protected prepare(params: GetPoolGroupTransactionEventsParams): ParsedEvents {
    const signature: unknown = params.signature
    if (typeof signature !== 'string' || !/^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(signature))
      throw new CCTParamsInvalidError(
        this.name,
        'signature',
        'must be a base58 transaction signature',
      )
    return { program: parsePoolGroupProgram(this.name, params), signature }
  }

  /** One `getTransaction` (retried briefly while the RPC does not serve it yet). */
  protected async read(
    chain: SolanaChain,
    { program, signature }: ParsedEvents,
  ): Promise<GetPoolGroupTransactionEventsResult> {
    const { events, findings } = await landedPoolGroupEvents(chain, program, [signature])
    return {
      signature,
      events,
      findings: [...findings, ...(await missingRateLimitEvents(chain, program, events))],
    }
  }
}

/**
 * 2i P-T (review B n3): every transfer of a lane linked to a pool group emits a rate-limit event
 * before its `LockedOrBurned` / `ReleasedOrMinted` on a 2i program. A transfer event no rate-limit
 * event pairs with ({@link joinPoolGroupRateLimitEvents}) whose lane is linked is a warning (an
 * indexer cannot attribute it to its group); unlinked lanes and 2h programs emit none.
 * @internal
 */
export async function missingRateLimitEvents(
  chain: SolanaChain,
  program: PublicKey,
  events: readonly PoolGroupEvent[],
): Promise<MultiTokenPoolLaneFinding[]> {
  const { unpaired } = joinPoolGroupRateLimitEvents(events)
  if (!unpaired.length) return []
  let stage
  try {
    stage = await poolGroupProgramStage(chain, program)
  } catch (err) {
    if (err instanceof CCTOperationUnsupportedError) return []
    throw err
  }
  if (!stageAtLeast(stage, '2i')) return []
  const lanes = unpaired.map((e) => ({
    mint: e.data.mint,
    selector: BigInt(e.data.remoteChainSelector.toString()),
  }))
  const states = await readPoolGroupLaneStates(chain, program, lanes)
  return lanes.flatMap((l, i) => {
    const s = states[i]
    const group = s && !isUnread(s) ? s.ext?.poolGroupAddress : null
    return group
      ? [
          {
            check: 'RATE_LIMIT_EVENT_MISSING' as const,
            severity: 'warning' as const,
            tokenAddress: l.mint.toBase58(),
            remoteChainSelector: l.selector,
            reason: `the transfer of ${l.mint.toBase58()} on its lane toward ${l.selector}, linked to pool group ${group}, has no rate-limit event before it: a 2i pool always emits one, so the transfer cannot be attributed to its group (the link is read now, not at the transfer: a lane linked after it reports this too)`,
          },
        ]
      : []
  })
}
