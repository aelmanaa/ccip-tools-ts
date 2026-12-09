/**
 * Shared parsing and account reads of the pool-group queries.
 *
 * @packageDocumentation
 */

import type { Buffer } from 'buffer'

import { AnchorError, ProgramError } from '@coral-xyz/anchor'
import {
  type AccountInfo,
  PublicKey,
  SYSVAR_CLOCK_PUBKEY,
  SendTransactionError,
  SolanaJSONRPCError,
} from '@solana/web3.js'
import bs58 from 'bs58'

import type { SolanaChain } from '../../../../solana/index.ts'
import {
  anchorLogError,
  customInstructionErrorCode,
  getInstructionError,
  getMultipleAccountsInfoPaged,
  isSimulationFailure,
} from '../../../../solana/utils.ts'
import {
  CCTDataDecodeError,
  CCTLaneFailsClosedError,
  CCTOperationUnsupportedError,
  CCTParamsInvalidError,
} from '../../../errors.ts'
import { TOKEN_POOL_PROGRAMS } from '../../programs/token-pool.ts'
import {
  U64_MAX,
  parseOptionalPublicKey,
  parsePublicKey,
  validateBigInt,
  validateUniquePublicKeys,
} from '../../validate.ts'
import {
  type GroupAccount,
  POOL_GROUP_MEMBER_DISCRIMINATOR,
  decodePoolGroupIdlAccount,
  decodePoolGroupMember,
  groupExt2i,
  poolGroupPdas,
} from '../accounts.ts'
import { type Unread, clockUnixTimestamp, isUnread } from '../lane.ts'
import { poolGroupProgramError } from '../program-errors.ts'
import {
  type PoolGroupRoleGrant,
  type RoleGrantsByHolder,
  GROUP_ROLE_GRANT_DISCRIMINATOR,
  decodePoolGroupRoleGrant,
} from '../role-grants.ts'
import type { PoolGroupProgramRef, PoolGroupRef } from '../types.ts'

/** The pool program of a read: `poolProgramAddress`, else the canonical burn-mint program. @internal */
export function parsePoolGroupProgram(operation: string, ref: PoolGroupProgramRef): PublicKey {
  return (
    parseOptionalPublicKey(operation, 'poolProgramAddress', ref.poolProgramAddress) ??
    new PublicKey(TOKEN_POOL_PROGRAMS['burn-mint'])
  )
}

/** A parsed {@link PoolGroupRef}. @internal */
export type ParsedPoolGroupRef = {
  program: PublicKey
  group: PublicKey
  expectedOwner?: PublicKey
  /**
   * 2i a15: the grants of the write's signers (read by the write base by PDA): the gates of
   * {@link readPoolGroup}'s group consult them. Unset outside a write (reads), and empty before 2i.
   */
  signerGrants?: RoleGrantsByHolder
}

/**
 * Parses a {@link PoolGroupRef}: exactly one of `poolGroupAddress` and `poolGroupId`.
 * @throws {@link CCTParamsInvalidError} if neither or both are given, or a key is invalid
 * @internal
 */
export function parsePoolGroupRef(operation: string, ref: PoolGroupRef): ParsedPoolGroupRef {
  const program = parsePoolGroupProgram(operation, ref)
  const byAddress = ref.poolGroupAddress !== undefined
  if (byAddress === (ref.poolGroupId !== undefined))
    throw new CCTParamsInvalidError(
      operation,
      'poolGroupAddress',
      'pass exactly one of poolGroupAddress and poolGroupId',
    )
  const group = byAddress
    ? parsePublicKey(operation, 'poolGroupAddress', ref.poolGroupAddress)
    : poolGroupPdas.group(program, parsePublicKey(operation, 'poolGroupId', ref.poolGroupId))
  const expectedOwner = parseOptionalPublicKey(operation, 'expectedOwner', ref.expectedOwner)
  return { program, group, ...(expectedOwner && { expectedOwner }) }
}

/**
 * Parses an optional list of mints (`tokenAddresses`): unique public keys.
 * @throws {@link CCTParamsInvalidError} if it is not an array, or an entry is invalid or repeated
 * @internal
 */
export function parseTokenAddresses(operation: string, value: unknown): PublicKey[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value))
    throw new CCTParamsInvalidError(operation, 'tokenAddresses', 'must be an array')
  const mints = value.map((t: unknown, i) => parsePublicKey(operation, `tokenAddresses[${i}]`, t))
  validateUniquePublicKeys(operation, 'tokenAddresses', mints)
  return mints
}

/** Validates a `u64` chain selector. @internal */
export function validateSelector(operation: string, param: string, value: unknown): bigint {
  validateBigInt(operation, param, value, 1n, U64_MAX)
  return value
}

/**
 * Reads and decodes the pool group, with the cluster clock and `extra` accounts in the same paged
 * `getMultipleAccountsInfo` (one slot for all); refuses a group owned by someone other than
 * `expectedOwner`.
 * @returns The group, the cluster's unix time, and each extra account (null where absent).
 * @throws {@link CCTParamsInvalidError} if no group exists there, or its owner is not `expectedOwner`
 * @throws {@link CCTDataDecodeError} if the account is not a `Group` of the program, or the clock
 *   cannot be read
 * @internal
 */
export async function readPoolGroup(
  operation: string,
  chain: SolanaChain,
  { program, group, expectedOwner, signerGrants }: ParsedPoolGroupRef,
  extra: readonly PublicKey[] = [],
) {
  const [account, clock, ...extras] = await getMultipleAccountsInfoPaged(chain.connection, [
    group,
    SYSVAR_CLOCK_PUBKEY,
    ...extra,
  ])
  if (!account)
    throw new CCTParamsInvalidError(
      operation,
      'poolGroupAddress',
      `no pool group at ${group.toBase58()}`,
    )
  const decoded = decodeOwned('group', account, group, program)
  if (expectedOwner && !decoded.owner.equals(expectedOwner))
    throw new CCTParamsInvalidError(
      operation,
      'expectedOwner',
      `the pool group is owned by ${decoded.owner.toBase58()}, not ${expectedOwner.toBase58()}`,
    )
  const now = orThrow(clockUnixTimestamp(clock), SYSVAR_CLOCK_PUBKEY.toBase58())
  // 2i a15: the gates read the signers' own grants (by PDA, from the write base); listings scan
  // every grant (`withAllRoleGrants`)
  const grants = new Map(
    [...(signerGrants ?? new Map<string, PoolGroupRoleGrant>())].map(([h, g]) => [h, g.roles]),
  )
  return {
    group: Object.assign(decoded, { grants }),
    now,
    extras,
    account,
  }
}

/**
 * `group` with every role grant of the group (2i a15) instead of the signers' own: what a listing of
 * holders needs (the role table, the trust echo, the sealed roles, a role's holders). Scans only
 * when the group has grants (`role_grant_count > 0`, never on 2h).
 * @throws {@link CCTParamsInvalidError} (param `connection`) if the RPC refuses the scan
 * @internal
 */
export async function withAllRoleGrants<G extends GroupAccount>(
  operation: string,
  chain: SolanaChain,
  program: PublicKey,
  groupAddress: PublicKey,
  group: G,
): Promise<G & { grants: ReadonlyMap<string, number> }> {
  const grants =
    groupExt2i(group).roleGrantCount > 0
      ? await listPoolGroupRoleGrants(operation, chain, program, groupAddress)
      : new Map<string, number>()
  return Object.assign(group, { grants })
}

/**
 * The role grants of a pool group (2i a15), by holder as role masks: `getProgramAccounts` on
 * `GroupRoleGrant`, memcmp on the group at offset 10 (P-L review B F9: a grant of another group is
 * never passed).
 * @throws {@link CCTParamsInvalidError} (param `connection`) if the RPC refuses the scan
 * @internal
 */
export async function listPoolGroupRoleGrants(
  operation: string,
  chain: SolanaChain,
  program: PublicKey,
  group: PublicKey,
): Promise<Map<string, number>> {
  const accounts = await listProgramAccounts(
    operation,
    chain,
    program,
    [memcmp(0, GROUP_ROLE_GRANT_DISCRIMINATOR), memcmp(10, group.toBytes())],
    {
      param: 'connection',
      fix: 'the pool group has role grants (holders beyond four per role), which the SDK lists with it: use an RPC that serves getProgramAccounts',
    },
  )
  const out = new Map<string, number>()
  for (const { pubkey, account } of accounts) {
    const grant = decodePoolGroupRoleGrant(account.data, pubkey.toBase58())
    if (grant && grant.roles) out.set(grant.holder, grant.roles)
  }
  return out
}

/**
 * Decodes an IDL account of the program, checking its owner.
 * @throws {@link CCTDataDecodeError} if another program owns it or it does not decode
 * @internal
 */
export function decodeOwned<N extends Parameters<typeof decodePoolGroupIdlAccount>[0]>(
  name: N,
  account: AccountInfo<Buffer>,
  address: PublicKey,
  program: PublicKey,
) {
  return decodePoolGroupIdlAccount(
    name,
    decodeOwnedData(account, address, program),
    address.toBase58(),
  )
}

/**
 * An account's data, after checking the pool program owns it.
 * @throws {@link CCTDataDecodeError} if another program owns it
 * @internal
 */
export function decodeOwnedData(
  account: AccountInfo<Buffer>,
  address: PublicKey,
  program: PublicKey,
): Buffer {
  if (!account.owner.equals(program))
    throw new CCTDataDecodeError(address.toBase58(), {
      context: { reason: `owned by ${account.owner.toBase58()}, not the pool program` },
    })
  return account.data
}

/**
 * Whether a view's error is the program refusing its simulation. Anchor's `.view()` replaces the
 * SDK's simulation failure with its own `AnchorError` / `ProgramError` when the logs or the custom
 * code name a program error, so all three count; anything else is a transport failure.
 * @internal
 */
export function isViewRefusal(err: unknown): boolean {
  return isSimulationFailure(err) || err instanceof AnchorError || err instanceof ProgramError
}

/** The logs a refused view's error carries (web3.js, Anchor, or Anchor's simulation response). */
function viewLogs(err: unknown): string[] | undefined {
  if (typeof err !== 'object' || err === null) return undefined
  const direct: unknown = Reflect.get(err, 'logs')
  if (Array.isArray(direct)) return direct.filter((l): l is string => typeof l === 'string')
  const response: unknown = Reflect.get(err, 'simulationResponse')
  const nested: unknown =
    typeof response === 'object' && response !== null ? Reflect.get(response, 'logs') : undefined
  return Array.isArray(nested)
    ? nested.filter((l): l is string => typeof l === 'string')
    : undefined
}

/**
 * Rethrows a refused simulation of a view: when the pool program names its error (a lane failing
 * closed: `GroupSyncPending`, `GroupSyncMissing`, `GroupCcvsNotSynced`, ...), as
 * `CCTLaneFailsClosedError` whose message names it, with its recovery (gate 40 round 2, F-1: the
 * quote's refusal read "not supported at contract version unknown"); otherwise (no program error:
 * a program without the view) as `CCTOperationUnsupportedError`. Both carry the instruction error
 * and logs; any other error (transport) propagates unchanged.
 * @throws {@link CCTLaneFailsClosedError} if the program refused with a named error
 * @throws {@link CCTOperationUnsupportedError} if `err` is another failed simulation
 * @throws `err` otherwise
 * @internal
 */
/**
 * The program that raised a view's refusal (review G2-7, R3-5): the first `Program <id> failed`
 * line (a failed CPI cannot be caught, so every caller logs its own `failed` line after the
 * raiser's), else what Anchor's error names, else unknown (truncated logs). `top` is the program
 * the view invoked (`invoke [1]`).
 * @internal
 */
export function viewRefusalRaiser(err: unknown): { raiser?: string; top?: string } {
  const logs = viewLogs(err)
  const raiser =
    logs?.map((l) => /^Program (\w+) failed/.exec(l)?.[1]).find((id) => id !== undefined) ??
    (err instanceof AnchorError || err instanceof ProgramError
      ? err.program?.toBase58()
      : undefined)
  const top = logs?.map((l) => /^Program (\w+) invoke \[1\]/.exec(l)?.[1]).find((id) => !!id)
  return { ...(raiser && { raiser }), ...(top && { top }) }
}

export function simulationRefused(
  operation: string,
  err: unknown,
  view: string,
  /**
   * The pool program (review G2-7): a custom code is named from the pool's errors only when the
   * pool raised it, not a program the view calls (an engine, a provider). The default key: the
   * view is another program's (the FeeQuoter's), never named from the pool's errors.
   */
  pool?: PublicKey,
): never {
  if (!isViewRefusal(err)) throw err
  const code = customInstructionErrorCode(err)
  // Anchor's `.view()` throws its own error, whose code is in its logs (or `simulationResponse`)
  const logs = viewLogs(err)
  const named =
    code ??
    (err instanceof AnchorError ? err.error.errorCode.number : undefined) ??
    (err instanceof ProgramError ? err.code : undefined) ??
    anchorLogError(logs)?.code
  const { raiser, top } = viewRefusalRaiser(err)
  const notPool = !!pool && (raiser ? raiser !== pool.toBase58() : pool.equals(PublicKey.default))
  // review R3-5: a program the view calls (an engine, the SPL Token program) is named as itself for
  // any code, an Anchor framework one (< 6000) included; only the invoked program's own framework
  // code means it lacks the view
  const callee = !!raiser && !!top && raiser !== top
  if (notPool && named !== undefined && (named >= 6000 || callee)) {
    const logged = anchorLogError(logs)
    throw new CCTLaneFailsClosedError(
      operation,
      `the ${view} simulation failed in ${raiser ?? 'a program other than the pool'}: ${logged ? `${logged.name} (${logged.code}): ${logged.message}` : `custom error ${named}`}`,
      {
        cause: err instanceof Error ? err : undefined,
        context: {
          ...(raiser && { failingProgram: raiser }),
          errorCode: named,
          ...(logged && { failingProgramError: logged.name }),
          instructionError:
            getInstructionError(err)?.error ?? (err instanceof Error ? err.message : undefined),
          logs,
        },
      },
    )
  }
  // the program's own errors (6000 on); a framework code (a program without the view) is not one
  const known =
    named !== undefined && named >= 6000 ? poolGroupProgramError(named, logs) : undefined
  if (known && !known.name.startsWith('Custom('))
    throw new CCTLaneFailsClosedError(
      operation,
      `the pool program refused the ${view} simulation: ${known.text}`,
      {
        cause: err instanceof Error ? err : undefined,
        context: {
          programError: known.name,
          ...(known.recovery && { recovery: known.recovery }),
          instructionError:
            getInstructionError(err)?.error ?? (err instanceof Error ? err.message : undefined),
          logs:
            err instanceof SendTransactionError ||
            err instanceof ProgramError ||
            err instanceof AnchorError
              ? err.logs
              : undefined,
        },
      },
    )
  throw new CCTOperationUnsupportedError(operation, 'unknown', {
    cause: err instanceof Error ? err : undefined,
    context: {
      reason: `the pool program refused the ${view} simulation`,
      // by name, never by number (2i b2: `GroupSyncPending`, `GroupSyncMissing` on a fenced lane)
      ...(code !== undefined && { programError: poolGroupProgramError(code).name }),
      instructionError:
        getInstructionError(err)?.error ?? (err instanceof Error ? err.message : undefined),
      logs:
        err instanceof SendTransactionError ||
        err instanceof ProgramError ||
        err instanceof AnchorError
          ? err.logs
          : undefined,
    },
  })
}

/** Throws an `Unread` as `CCTDataDecodeError`; passes anything else through. @internal */
export function orThrow<T>(value: T | Unread, account: string): T {
  if (isUnread(value)) throw new CCTDataDecodeError(account, { context: { reason: value.reason } })
  return value
}

/** JSON-RPC codes RPCs answer a refused `getProgramAccounts` with. */
const GPA_REFUSAL_CODES: readonly unknown[] = [-32010, -32601]

/**
 * Whether `err` is an RPC refusing `getProgramAccounts`: a JSON-RPC error with a refusal code, or
 * the HTTP 403/410 status web3.js reports as the message's leading status. Anything else (a
 * timeout, a 429, a slot error) is not a refusal.
 * @internal
 */
export function isGetProgramAccountsRefusal(err: unknown): boolean {
  if (err instanceof SolanaJSONRPCError) return GPA_REFUSAL_CODES.includes(err.code)
  return err instanceof Error && /^(403|410) /.test(err.message)
}

/** What a caller can do instead of a refused `getProgramAccounts`. @internal */
export type GetProgramAccountsAlternative = {
  /** The param that avoids the scan, or `'connection'` when only another RPC helps. */
  param: string
  /** How. */
  fix: string
}

/**
 * `getProgramAccounts`, turning an RPC refusal into a `CCTParamsInvalidError` that names the
 * caller's alternative; other errors propagate unchanged.
 * @internal
 */
export async function listProgramAccounts(
  operation: string,
  chain: SolanaChain,
  program: PublicKey,
  filters: { memcmp: { offset: number; bytes: string } }[],
  instead: GetProgramAccountsAlternative,
) {
  try {
    return await chain.connection.getProgramAccounts(program, { filters })
  } catch (err) {
    if (!isGetProgramAccountsRefusal(err)) throw err
    throw new CCTParamsInvalidError(
      operation,
      instead.param,
      `the RPC refuses getProgramAccounts (${err instanceof Error ? err.message : String(err)}); ${instead.fix}`,
      { cause: err instanceof Error ? err : undefined },
    )
  }
}

/** `bs58` of a memcmp filter's bytes. @internal */
export const memcmp = (offset: number, bytes: Uint8Array) => ({
  memcmp: { offset, bytes: bs58.encode(bytes) },
})

/**
 * The current members of a pool group (`getProgramAccounts` on `GroupMember`, memcmp on the group
 * at offset 10), decoded and owner-checked.
 * @internal
 */
export async function listPoolGroupMembers(
  operation: string,
  chain: SolanaChain,
  program: PublicKey,
  group: PublicKey,
  instead: GetProgramAccountsAlternative = {
    param: 'tokenAddresses',
    fix: 'pass tokenAddresses explicitly',
  },
) {
  const accounts = await listProgramAccounts(
    operation,
    chain,
    program,
    [memcmp(0, POOL_GROUP_MEMBER_DISCRIMINATOR), memcmp(10, group.toBytes())],
    instead,
  )
  return accounts.map(({ pubkey, account }) => ({
    address: pubkey,
    member: decodePoolGroupMember(account.data, pubkey.toBase58()),
  }))
}
