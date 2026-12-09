/**
 * The token owner's exits from a pool group (2i P-G a1, a2): the exit notice a pause cannot trap
 * (`group_exit` file and close), the release of a left slot, and the program's governance delays.
 *
 * @packageDocumentation
 */

import {
  type AccountMeta,
  type TransactionInstruction,
  PublicKey,
  SYSVAR_CLOCK_PUBKEY,
  SystemProgram,
} from '@solana/web3.js'

import type { SolanaChain } from '../../../../solana/index.ts'
import { deriveTokenPoolChainConfigV2Pda } from '../../../../solana/token-pool.ts'
import { getMultipleAccountsInfoPaged } from '../../../../solana/utils.ts'
import { CCTParamsInvalidError } from '../../../errors.ts'
import type { SolanaGenerateParams } from '../../operation.ts'
import { deriveTokenPoolConfigPda } from '../../programs/token-pool.ts'
import { SolanaQuery } from '../../query.ts'
import { parsePublicKey } from '../../validate.ts'
import { poolGroupPdas } from '../accounts.ts'
import { toBigInt } from '../decode.ts'
import {
  type PausedExits,
  type PoolGroupExitNotice,
  type PoolGroupGovernanceDelays,
  RELEASE_GOVERNANCE_DELAYS,
  exitNoticeStatus,
  readExitNotices,
} from '../exits.ts'
import { clockUnixTimestamp, isUnread } from '../lane.ts'
import {
  type PoolGroupProgramStage,
  createPoolGroupProgram,
  requireStage,
  stageAtLeast,
} from '../program.ts'
import type {
  GetPoolGroupGovernanceDelaysParams,
  GetPoolGroupGovernanceDelaysResult,
} from '../types.ts'
import {
  type PoolGroupWritePlan,
  type StagedPoolGroupWrite,
  PoolGroupWriteOperation,
} from '../write-operation.ts'
import type {
  ClosePoolGroupExitNoticeParams,
  FilePoolGroupExitNoticeParams,
  PoolGroupGuardOptions,
  ReleasePoolGroupLeftSlotParams,
} from '../write-types.ts'
import {
  type ParsedPoolGroupRef,
  orThrow,
  parsePoolGroupProgram,
  readPoolGroup,
  simulationRefused,
  validateSelector,
} from './common.ts'
import { readPoolGroupLaneStates } from './lane.ts'
import {
  type ParsedGroupWrite,
  type PoolGroupBuild,
  buildOf,
  decodeOne,
  eventAccounts,
  keyField,
  parseGroupWrite,
  proposalBase,
  readPoolStates,
  singleItem,
} from './write-common.ts'

const meta = (pubkey: PublicKey, isWritable: boolean): AccountMeta => ({
  pubkey,
  isSigner: false,
  isWritable,
})

export type GroupExitRequest =
  | {
      /** The token owner files a notice against a pause of `group` covering `mint`. */
      action: 'fileNotice'
      group: PublicKey
      mint: PublicKey
      /** A chain or lane pause's proof: the group chain record and the mint's lane on it. */
      pausedLane?: { selector: bigint }
    }
  | {
      /** Closes a notice: the token owner any time, anyone once expired (rent to its payer). */
      action: 'closeNotice'
      notice: PoolGroupExitNotice
    }
  | {
      /**
       * The token owner frees its `left` slot of `group` (the old group), once
       * `LEFT_SLOT_RELEASE_DELAY` passed; `chainSelectors` are the old group's chains (every one
       * is proved by the mint's lane PDA on it).
       */
      action: 'releaseLeftSlot'
      group: PublicKey
      mint: PublicKey
      chainSelectors: readonly bigint[]
    }

/**
 * `group_exit(action)` (P-G fix round 1, C7): `group`, the mint's `State` (writable), the exit
 * notice (writable: the PDA to create, the notice to close, or for the release the notice PDA as
 * the program's unused writable slot), the signer (writable: it pays a filing), the system program,
 * then the action's remaining accounts.
 * @internal
 */
export async function groupExitInstruction(
  b: PoolGroupBuild,
  authority: PublicKey,
  request: GroupExitRequest,
): Promise<TransactionInstruction> {
  requireStage(b.stage, '2i', b.program, b.operation, 'group_exit')
  const { program } = b
  let group: PublicKey
  let mint: PublicKey
  let notice: PublicKey
  let remaining: AccountMeta[]
  let action
  switch (request.action) {
    case 'fileNotice':
      ;({ group, mint } = request)
      notice = poolGroupPdas.exitNotice(program, group, mint)
      remaining = request.pausedLane
        ? [
            meta(poolGroupPdas.groupChain(program, group, request.pausedLane.selector), false),
            meta(
              deriveTokenPoolChainConfigV2Pda(program, request.pausedLane.selector, mint),
              false,
            ),
          ]
        : []
      action = { fileNotice: { mint } }
      break
    case 'closeNotice':
      group = new PublicKey(request.notice.group)
      mint = new PublicKey(request.notice.mint)
      notice = new PublicKey(request.notice.address)
      remaining = [meta(new PublicKey(request.notice.rentPayer), true)]
      action = { closeNotice: {} }
      break
    case 'releaseLeftSlot':
      ;({ group, mint } = request)
      notice = poolGroupPdas.exitNotice(program, group, mint)
      remaining = request.chainSelectors.map((s) =>
        meta(deriveTokenPoolChainConfigV2Pda(program, s, mint), false),
      )
      action = { releaseLeftSlot: {} }
      break
  }
  const ix = await createPoolGroupProgram(b.chain, b.program, b.payer)
    .methods.groupExit(action)
    .accountsStrict({
      group,
      state: deriveTokenPoolConfigPda(program, mint),
      exitNotice: notice,
      authority,
      systemProgram: SystemProgram.programId,
      ...eventAccounts(program),
    })
    .remainingAccounts(remaining)
    .instruction()
  return ix
}

/** What `set_group_providers` sets (P-H fix round 1, S-3). @internal */

/**
 * `get_governance_delays` (P-G, no accounts): the exit and release delays the deployed binary
 * enforces, and whether it is a test build (`short-governance-delays`). The release runbook refuses
 * a program that answers anything but 604,800 s three times with `testBuild: false`.
 * @throws {@link CCTOperationUnsupportedError} if the program refuses the view (a 2h program has
 *   no such instruction)
 * @internal
 */
export async function getGovernanceDelays(
  chain: SolanaChain,
  program: PublicKey,
  operation = 'getPoolGroupGovernanceDelays',
): Promise<PoolGroupGovernanceDelays> {
  const delays = await createPoolGroupProgram(chain, program)
    .methods.getGovernanceDelays()
    .accountsStrict({})
    .view()
    .catch((err: unknown) => simulationRefused(operation, err, 'get_governance_delays', program))
  return {
    ownerExitDelay: toBigInt(delays.ownerExitDelay),
    ownerExitWindow: toBigInt(delays.ownerExitWindow),
    leftSlotReleaseDelay: toBigInt(delays.leftSlotReleaseDelay),
    testBuild: delays.testBuild,
  }
}

type ParsedExit = ParsedGroupWrite & { mint: PublicKey; selector?: bigint }

/** Files the token owner's exit notice against a pause of the pool group (2i P-G a1). */
export class FilePoolGroupExitNotice extends PoolGroupWriteOperation<
  FilePoolGroupExitNoticeParams,
  ParsedExit
> {
  readonly name = 'filePoolGroupExitNotice'

  /** @throws {@link CCTParamsInvalidError} if a param is invalid */
  protected override prepare(
    params: SolanaGenerateParams<FilePoolGroupExitNoticeParams>,
  ): ParsedExit {
    return {
      ...parseGroupWrite(this.name, params),
      mint: parsePublicKey(this.name, 'tokenAddress', params.tokenAddress),
      ...(params.remoteChainSelector !== undefined && {
        selector: validateSelector(this.name, 'remoteChainSelector', params.remoteChainSelector),
      }),
    }
  }

  /**
   * `group_exit(FileNotice)`, signed by the token's pool owner, who pays the notice.
   * @throws {@link CCTParamsInvalidError} if `authority` does not own the token's pool, a notice
   *   exists already, or no pause of the group covers the token (`ExitNoticeNoPause`)
   */
  protected async plan(
    chain: SolanaChain,
    parsed: StagedPoolGroupWrite<ParsedExit>,
  ): Promise<PoolGroupWritePlan<object>> {
    requireStage(parsed.programStage, '2i', parsed.ref.program, this.name, 'group_exit')
    const { ref, authority, mint, selector } = parsed
    const { group } = await readPoolGroup(this.name, chain, ref)
    const [pool] = await readPoolStates(this.name, chain, ref.program, [mint], authority)
    const notices = await readExitNotices(chain, ref.program, ref.group, [mint])
    if (notices.size)
      throw new CCTParamsInvalidError(
        this.name,
        'tokenAddress',
        `${mint.toBase58()} has an exit notice against this group already (filed at ${notices.get(mint.toBase58())!.filedAt}): close it first to file again`,
      )
    const t = pool!.tail
    const tokenPaused =
      t.layout === 'group64' &&
      t.group === ref.group.toBase58() &&
      (t.pausedOutbound || t.pausedInbound)
    if (!group.paused && !tokenPaused && selector === undefined)
      throw new CCTParamsInvalidError(
        this.name,
        'remoteChainSelector',
        `no pause of the pool group covers ${mint.toBase58()} (ExitNoticeNoPause): pass the chain whose chain or lane pause covers it`,
      )
    const ix = await groupExitInstruction(buildOf(chain, parsed, this.name), authority, {
      action: 'fileNotice',
      group: ref.group,
      mint,
      ...(selector !== undefined && { pausedLane: { selector } }),
    })
    return {
      group: ref.group,
      items: [singleItem(ix, authority, 'pool-owner', [mint.toBase58()])],
      judge: null,
      expected: {
        [`exit.${mint.toBase58()}.notice`]: null,
        ...(selector !== undefined && { 'exit.remoteChainSelector': selector }),
      },
      expectedEvents: ['GroupExitEvent'],
      extra: {},
    }
  }

  /** The token and chain a proposal files for (the chain from the sealed values). */
  protected fromInstructions(
    ref: ParsedPoolGroupRef,
    instructions: readonly TransactionInstruction[],
    guardOptions: PoolGroupGuardOptions,
    sealed: Readonly<Record<string, unknown>>,
  ): ParsedExit {
    const [d] = decodeOne(this.name, instructions, ['groupExit'])
    const selector = sealed['exit.remoteChainSelector']
    return {
      ...proposalBase(ref, d!.ix.keys[3]!.pubkey, guardOptions),
      mint: keyField(this.name, d!.data, 'action', 'fileNotice', 'mint'),
      ...(typeof selector === 'bigint' && { selector }),
    }
  }
}

/** Closes an exit notice (2i P-G a1): the token owner at any time, anyone once expired. */
export class ClosePoolGroupExitNotice extends PoolGroupWriteOperation<
  ClosePoolGroupExitNoticeParams,
  ParsedExit
> {
  readonly name = 'closePoolGroupExitNotice'

  /** @throws {@link CCTParamsInvalidError} if a param is invalid */
  protected override prepare(
    params: SolanaGenerateParams<ClosePoolGroupExitNoticeParams>,
  ): ParsedExit {
    return {
      ...parseGroupWrite(this.name, params),
      mint: parsePublicKey(this.name, 'tokenAddress', params.tokenAddress),
    }
  }

  /**
   * `group_exit(CloseNotice)`; the rent goes back to the filer.
   * @throws {@link CCTParamsInvalidError} if no notice exists, or it has not expired and
   *   `authority` does not own the token's pool
   */
  protected async plan(
    chain: SolanaChain,
    parsed: StagedPoolGroupWrite<ParsedExit>,
  ): Promise<PoolGroupWritePlan<object>> {
    requireStage(parsed.programStage, '2i', parsed.ref.program, this.name, 'group_exit')
    const { ref, authority, mint } = parsed
    const { now } = await readPoolGroup(this.name, chain, ref)
    const notice = (await readExitNotices(chain, ref.program, ref.group, [mint])).get(
      mint.toBase58(),
    )
    if (!notice)
      throw new CCTParamsInvalidError(
        this.name,
        'tokenAddress',
        `${mint.toBase58()} has no exit notice against this group`,
      )
    const delays = await getGovernanceDelays(chain, ref.program, this.name)
    const expired = exitNoticeStatus(notice.filedAt, now, delays).status === 'expired'
    // before it expires, only the token owner closes it (`Unauthorized`)
    if (!expired) await readPoolStates(this.name, chain, ref.program, [mint], authority)
    const ix = await groupExitInstruction(buildOf(chain, parsed, this.name), authority, {
      action: 'closeNotice',
      notice,
    })
    return {
      group: ref.group,
      items: [singleItem(ix, authority, expired ? 'payer' : 'pool-owner', [mint.toBase58()])],
      judge: null,
      expected: { [`exit.${mint.toBase58()}.notice`]: notice.filedAt },
      expectedEvents: ['GroupExitEvent'],
      extra: {},
    }
  }

  /** The token a proposal closes the notice of (the sealed path names it). */
  protected fromInstructions(
    ref: ParsedPoolGroupRef,
    instructions: readonly TransactionInstruction[],
    guardOptions: PoolGroupGuardOptions,
    sealed: Readonly<Record<string, unknown>>,
  ): ParsedExit {
    const [d] = decodeOne(this.name, instructions, ['groupExit'])
    const path = Object.keys(sealed).find((k) => k.startsWith('exit.') && k.endsWith('.notice'))
    if (!path)
      throw new CCTParamsInvalidError(this.name, 'transactions', 'the snapshot names no notice')
    return {
      ...proposalBase(ref, d!.ix.keys[3]!.pubkey, guardOptions),
      mint: new PublicKey(path.slice('exit.'.length, -'.notice'.length)),
    }
  }
}

/** Frees the slot of a group the token left (2i P-G a2), with the lane-PDA proof. */
export class ReleasePoolGroupLeftSlot extends PoolGroupWriteOperation<
  ReleasePoolGroupLeftSlotParams,
  ParsedExit
> {
  readonly name = 'releasePoolGroupLeftSlot'

  /** @throws {@link CCTParamsInvalidError} if a param is invalid */
  protected override prepare(
    params: SolanaGenerateParams<ReleasePoolGroupLeftSlotParams>,
  ): ParsedExit {
    return {
      ...parseGroupWrite(this.name, params),
      mint: parsePublicKey(this.name, 'tokenAddress', params.tokenAddress),
    }
  }

  /**
   * The release planner: the token's slot must be a `left` slot of this (old) group, the release
   * delay past (`left_at == 0`: a 2h leave, at once), and no lane of the token linked to it; every
   * chain of the old group is proved by the token's lane PDA on it.
   * @throws {@link CCTParamsInvalidError} naming `LeftSlotNotHeld`, `LeftSlotReleaseTooEarly` or
   *   `LeftSlotLaneStillLinked`
   */
  protected async plan(
    chain: SolanaChain,
    parsed: StagedPoolGroupWrite<ParsedExit>,
  ): Promise<PoolGroupWritePlan<object>> {
    requireStage(parsed.programStage, '2i', parsed.ref.program, this.name, 'group_exit')
    const { ref, authority, mint } = parsed
    const { group, now } = await readPoolGroup(this.name, chain, ref)
    const [pool] = await readPoolStates(this.name, chain, ref.program, [mint], authority)
    const t = pool!.tail
    if (t.layout !== 'group64' || !t.left || t.member || t.group !== ref.group.toBase58())
      throw new CCTParamsInvalidError(
        this.name,
        'tokenAddress',
        `${mint.toBase58()} holds no left slot of this pool group (LeftSlotNotHeld)`,
      )
    const { leftSlotReleaseDelay } = await getGovernanceDelays(chain, ref.program, this.name)
    if (t.leftAt !== 0n && now < t.leftAt + leftSlotReleaseDelay)
      throw new CCTParamsInvalidError(
        this.name,
        'tokenAddress',
        `the left slot of ${mint.toBase58()} is releasable from ${t.leftAt + leftSlotReleaseDelay} (LeftSlotReleaseTooEarly)`,
      )
    const selectors = group.chainSelectors.map(toBigInt)
    const states = await readPoolGroupLaneStates(
      chain,
      ref.program,
      selectors.map((selector) => ({ mint, selector })),
    )
    const linked = selectors.filter((_, i) => {
      const s = states[i]
      return !!s && !isUnread(s) && s.ext?.poolGroupAddress === ref.group.toBase58()
    })
    if (linked.length)
      throw new CCTParamsInvalidError(
        this.name,
        'tokenAddress',
        `lanes of ${mint.toBase58()} toward ${linked.join(', ')} are still linked to the old group (LeftSlotLaneStillLinked): unlink or close them first`,
      )
    const ix = await groupExitInstruction(buildOf(chain, parsed, this.name), authority, {
      action: 'releaseLeftSlot',
      group: ref.group,
      mint,
      chainSelectors: selectors,
    })
    return {
      group: ref.group,
      items: [singleItem(ix, authority, 'pool-owner', [mint.toBase58()])],
      judge: null,
      expected: { 'group.chainSelectors': selectors, [`exit.${mint.toBase58()}.leftAt`]: t.leftAt },
      expectedEvents: ['GroupExitEvent'],
      extra: {},
    }
  }

  /** The token whose slot a proposal releases (sealed). */
  protected fromInstructions(
    ref: ParsedPoolGroupRef,
    instructions: readonly TransactionInstruction[],
    guardOptions: PoolGroupGuardOptions,
    sealed: Readonly<Record<string, unknown>>,
  ): ParsedExit {
    const [d] = decodeOne(this.name, instructions, ['groupExit'])
    const path = Object.keys(sealed).find((k) => k.startsWith('exit.') && k.endsWith('.leftAt'))
    if (!path)
      throw new CCTParamsInvalidError(this.name, 'transactions', 'the snapshot names no slot')
    return {
      ...proposalBase(ref, d!.ix.keys[3]!.pubkey, guardOptions),
      mint: new PublicKey(path.slice('exit.'.length, -'.leftAt'.length)),
    }
  }
}

/** The governance delays the deployed program enforces (2i P-G, `get_governance_delays`). */
export class GetPoolGroupGovernanceDelays extends SolanaQuery<
  GetPoolGroupGovernanceDelaysParams,
  GetPoolGroupGovernanceDelaysResult,
  { program: PublicKey }
> {
  readonly name = 'getPoolGroupGovernanceDelays'

  /** @throws {@link CCTParamsInvalidError} if the program is invalid */
  protected prepare(params: GetPoolGroupGovernanceDelaysParams) {
    return { program: parsePoolGroupProgram(this.name, params) }
  }

  /** One simulation of the view. */
  protected read(chain: SolanaChain, { program }: { program: PublicKey }) {
    return getGovernanceDelays(chain, program, this.name)
  }
}

/** The exit ops, by name: the snapshot check runs their re-checks. @internal */
export const POOL_GROUP_EXIT_OPERATIONS = {
  filePoolGroupExitNotice: new FilePoolGroupExitNotice(),
  closePoolGroupExitNotice: new ClosePoolGroupExitNotice(),
  releasePoolGroupLeftSlot: new ReleasePoolGroupLeftSlot(),
} as const

/**
 * The notices of `mints` against the group, the cluster's time and the program's delays, for the
 * paused-exit rule of the three exits (`requirePausedExit`). Nothing is read before 2i, or when no
 * mint has a notice (the delays and time then go unused).
 * @internal
 */
export async function readPausedExits(
  chain: SolanaChain,
  stage: PoolGroupProgramStage,
  program: PublicKey,
  group: PublicKey,
  mints: readonly PublicKey[],
): Promise<PausedExits> {
  const is2i = stageAtLeast(stage, '2i')
  const notices =
    is2i && mints.length ? await readExitNotices(chain, program, group, mints) : new Map()
  if (!notices.size) return { is2i, notices, now: 0n, delays: RELEASE_GOVERNANCE_DELAYS }
  const [delays, [clock]] = await Promise.all([
    getGovernanceDelays(chain, program),
    getMultipleAccountsInfoPaged(chain.connection, [SYSVAR_CLOCK_PUBKEY]),
  ])
  return {
    is2i,
    notices,
    now: orThrow(clockUnixTimestamp(clock), SYSVAR_CLOCK_PUBKEY.toBase58()),
    delays,
  }
}
