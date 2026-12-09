import { BN } from '@coral-xyz/anchor'
import type { PublicKey } from '@solana/web3.js'
import { toBeArray } from 'ethers'

import { encodeFinality } from '../../../../extra-args.ts'
import type { SolanaChain } from '../../../../solana/index.ts'
import { deriveTokenPoolChainConfigV2Pda } from '../../../../solana/token-pool.ts'
import { customInstructionErrorCode } from '../../../../solana/utils.ts'
import { CCTLaneFailsClosedError, CCTParamsInvalidError } from '../../../errors.ts'
import {
  deriveTokenPoolChainConfigPda,
  deriveTokenPoolConfigPda,
} from '../../programs/token-pool.ts'
import { SolanaQuery } from '../../query.ts'
import {
  U64_MAX,
  parsePublicKey,
  resolveExistingPoolProgram,
  validateBigInt,
} from '../../validate.ts'
import { decodeCCVs } from '../decode.ts'
import { laneCcvSync, laneSecuritySessionAt, readPoolGroupLaneState } from '../lane.ts'
import { type MintCcvFailureCode, isMintCcvFailureCode, laneOnMintCopy } from '../mint-ccv.ts'
import { POOL_GROUP_PROGRAM_ERROR_RECOVERY, poolGroupProgramError } from '../program-errors.ts'
import { createPoolGroupProgram } from '../program.ts'
import type { GetPoolGroupRequiredCCVsParams, GetPoolGroupRequiredCCVsResult } from '../types.ts'
import { orThrow, simulationRefused, validateSelector, viewRefusalRaiser } from './common.ts'

type Parsed = {
  program?: PublicKey
  mint: PublicKey
  selector: bigint
  amount: bigint
  direction: 'outbound' | 'inbound'
  finality?: GetPoolGroupRequiredCCVsParams['finality']
}

const U256_MAX = (1n << 256n) - 1n

/**
 * The typed refusal of a flagged lane's CCV view (2i b3a): the program error by name and its
 * recovery, so a caller never reads the revert as "no CCVs".
 */
function mintCopyRefusal(
  operation: string,
  p: Parsed,
  code: MintCcvFailureCode,
  reason: string,
): CCTLaneFailsClosedError {
  return new CCTLaneFailsClosedError(
    operation,
    `get_required_ccvs reverts on this lane (${code}): ${reason}. The lane reads its CCVs from the mint's State; transfers fail closed until syncPoolGroupMemberCCVs runs. This is not an empty CCV list`,
    {
      context: {
        tokenAddress: p.mint.toBase58(),
        remoteChainSelector: p.selector,
        programError: code,
        recovery: POOL_GROUP_PROGRAM_ERROR_RECOVERY[code],
      },
    },
  )
}

/** Simulates `get_required_ccvs` for a lane, and says where the answer came from. */
export class GetPoolGroupRequiredCCVs extends SolanaQuery<
  GetPoolGroupRequiredCCVsParams,
  GetPoolGroupRequiredCCVsResult,
  Parsed
> {
  readonly name = 'getPoolGroupRequiredCCVs'

  /** @throws {@link CCTParamsInvalidError} if a param is invalid */
  protected prepare(params: GetPoolGroupRequiredCCVsParams): Parsed {
    // outbound amounts are local `u64` token amounts; inbound ones are the remote chain's `u256`
    validateBigInt(
      this.name,
      'amount',
      params.amount,
      0n,
      params.direction === 'outbound' ? U64_MAX : U256_MAX,
    )
    if (!(['outbound', 'inbound'] as unknown[]).includes(params.direction))
      throw new CCTParamsInvalidError(this.name, 'direction', "must be 'outbound' or 'inbound'")
    if (params.finality !== undefined) {
      try {
        encodeFinality(params.finality)
      } catch {
        throw new CCTParamsInvalidError(
          this.name,
          'finality',
          "must be 'finalized', 'safe' or a block depth",
        )
      }
    }
    return {
      ...(params.poolProgramAddress !== undefined && {
        program: parsePublicKey(this.name, 'poolProgramAddress', params.poolProgramAddress),
      }),
      mint: parsePublicKey(this.name, 'tokenAddress', params.tokenAddress),
      selector: validateSelector(this.name, 'remoteChainSelector', params.remoteChainSelector),
      amount: params.amount,
      direction: params.direction,
      ...(params.finality !== undefined && { finality: params.finality }),
    }
  }

  /**
   * Simulates the view with the lane's `State`, `ChainConfig` and `ChainConfigV2`. With SECURITY
   * from the pool group the answer is the lane's synced copy, or on a lane flagged `CCV_FROM_MINT`
   * (2i b3a) the mint's `State` section, and the CCV sync state is reported against the record.
   * @throws {@link CCTLaneFailsClosedError} (`context.programError`, `context.recovery`) when a
   *   flagged lane's mint copy cannot serve: the view reverts (`MintCcvCopyMissing`, `MintCcvCopyWrongSource`,
   *   `StateSectionWrongGroup`, `InvalidStateLayout`), which is never "no CCVs"
   */
  protected async read(chain: SolanaChain, p: Parsed): Promise<GetPoolGroupRequiredCCVsResult> {
    const program = await resolveExistingPoolProgram(this.name, chain, p.mint, p.program)
    const read = await readPoolGroupLaneState(chain.connection, program, p.mint, p.selector)
    if (read === null)
      throw new CCTParamsInvalidError(
        this.name,
        'remoteChainSelector',
        `${p.mint.toBase58()} has no lane toward ${p.selector}`,
      )
    const state = orThrow(read, `the lane of ${p.mint.toBase58()} toward ${p.selector}`)
    const ext = state.ext?.poolGroupAddress ? state.ext : null
    const fromGroup = !!ext && ext.classSource.security.kind !== 'inline'
    const sync = fromGroup ? orThrow(laneCcvSync(state), p.mint.toBase58()) : null
    // 2i b3a: a flagged lane whose mint copy cannot serve makes the view revert; that is a
    // fail-closed state until a member sync, never "no CCVs" (36-B, matrix row 25)
    if (sync?.failure) throw mintCopyRefusal(this.name, p, sync.failure.code, sync.failure.reason)
    const finality = encodeFinality(p.finality ?? 'finalized')
    const amount = toBeArray(p.amount, 32)
    const { requiredCcvs } = await createPoolGroupProgram(chain, program)
      .methods.getRequiredCcvs({
        remoteChainSelector: new BN(p.selector.toString()),
        amount: { beBytes: Array.from(amount) },
        localToken: p.mint,
        direction: p.direction === 'outbound' ? { outbound: {} } : { inbound: {} },
        requestedFinalityConfig: { flags: finality >>> 16, blockDepth: finality & 0xffff },
      })
      .accountsStrict({
        state: deriveTokenPoolConfigPda(program, p.mint),
        chainConfig: deriveTokenPoolChainConfigPda(program, p.selector, p.mint),
        chainConfigV2: deriveTokenPoolChainConfigV2Pda(program, p.selector, p.mint),
      })
      .view()
      .catch((err: unknown) => {
        // the account reads and the simulation may land on different slots: a copy refusal the
        // reads did not see is still reported by name; review R3-5: only when the pool raised it
        // (a callee's code with the same number is not a copy refusal)
        const code = customInstructionErrorCode(err)
        const { raiser } = viewRefusalRaiser(err)
        const byPool = !raiser || raiser === program.toBase58()
        const named = code === undefined || !byPool ? undefined : poolGroupProgramError(code).name
        if (named && isMintCcvFailureCode(named))
          throw mintCopyRefusal(this.name, p, named, 'the simulation reverted')
        return simulationRefused(this.name, err, 'get_required_ccvs', program)
      })
    const feeInline = !ext || ext.classSource.fee.kind === 'inline'
    // 2i b2 (review A m-6): the view does not check the session, transfers do: a SECURITY record
    // an open session still owes fails them from the session's effective time
    const sessionAt = fromGroup ? laneSecuritySessionAt(state) : undefined
    const now = state.now ?? 0n
    const closesAt =
      sessionAt === undefined
        ? sync?.failsClosedAt
        : sync?.failsClosedAt === undefined || sessionAt < sync.failsClosedAt
          ? sessionAt
          : sync.failsClosedAt
    // labelled from the lane's flag, even when its record could not be compared
    const source =
      !ext || !fromGroup ? 'inline' : laneOnMintCopy(ext) ? 'mint-copy' : 'pool-group-copy'
    return {
      ccvs: decodeCCVs(requiredCcvs),
      source,
      ...(sync && {
        epoch: sync.epoch,
        synced: sync.synced && (sessionAt === undefined || now < sessionAt),
        ...(closesAt !== undefined && { failsClosedAt: closesAt }),
      }),
      // decision 40-5: the view serves a stale mint copy's lists (the program's get_required_ccvs
      // checks only copy failures); the send and getFee compare it with the record and refuse
      ...(source === 'mint-copy' &&
        sync &&
        !sync.synced && {
          warnings: [
            `the mint copy differs from the lane's chain record: these are the copy's lists, but transfers and getFee on this lane refuse GroupCcvsNotSynced until syncPoolGroupMemberCCVs refreshes the copy`,
          ],
        }),
      finalityApplied:
        !fromGroup && p.direction === 'outbound' && feeInline && p.finality !== undefined,
    }
  }
}
