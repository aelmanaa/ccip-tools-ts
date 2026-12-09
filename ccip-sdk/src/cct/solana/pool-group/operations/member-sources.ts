/**
 * Where a member's driven lane takes its remote token (2i P-H a11), offline: the precedence of
 * `resolve_member_remote_token` and `member_wants`, and the scope's remote-token source a lane is
 * judged by.
 *
 * Program of record: chainlink-ccip-solana f00a2e9, `base-token-pool/src/providers.rs:85-114`
 * (`resolve_member_remote_token`: an exclusion opts out under any source, an explicit entry wins,
 * then `MemberList` → none, `MemberUniform` → the uniform entry, `Provider` → ask the provider;
 * `member_wants`: neither excluded nor none), and `burnmint-token-pool/src/instructions/groups/
 * members.rs:1866-1906` (`close_group_lanes`: a lane that follows its member's CONNECTION is judged
 * by its member's named policy scope, any other by the group scope; a scope without a
 * `ProviderConfig` reads as `MemberList`).
 *
 * @packageDocumentation
 */

import type { Buffer } from 'buffer'

import { PublicKey } from '@solana/web3.js'

import type { SolanaChain } from '../../../../solana/index.ts'
import { type GroupAccount, type PoolGroupMemberAccount, groupExt2i } from '../accounts.ts'
import { type PoolGroupProgramStage, stageAtLeast } from '../program.ts'
import { type MemberChains, memberChainsOf } from './members-common.ts'
import {
  type PoolGroupProviderConfig,
  GROUP_HAS_REMOTE_TOKEN_SOURCE,
  readPoolGroupProviderConfig,
} from './providers.ts'

/** A scope's remote-token source (`RemoteTokenSource`). @internal */
export type MemberRemoteTokenSource = PoolGroupProviderConfig['source']

/** Where (member, chain) takes its remote token. @internal */
export type MemberRemoteTokenResolution =
  | { kind: 'excluded' }
  | { kind: 'entry'; step: 'explicit' | 'uniform'; token: Buffer; decimals: number }
  | { kind: 'provider' }
  | { kind: 'none' }

/**
 * `resolve_member_remote_token` on a member's list (`chains`: an excluded chain holds an empty
 * token) and uniform entry, under `source`.
 * @internal
 */
export function resolveMemberRemoteToken(
  chains: MemberChains,
  uniform: { token: Buffer; decimals: number } | null,
  chain: bigint,
  source: MemberRemoteTokenSource,
): MemberRemoteTokenResolution {
  const listed = chains.get(chain)
  if (listed && !listed.token.length) return { kind: 'excluded' }
  if (listed) return { kind: 'entry', step: 'explicit', ...listed }
  if (source.kind === 'memberUniform')
    return uniform ? { kind: 'entry', step: 'uniform', ...uniform } : { kind: 'none' }
  return source.kind === 'provider' ? { kind: 'provider' } : { kind: 'none' }
}

/** `member_wants`: the member wants a lane on the chain (neither excluded nor without a token). @internal */
export const memberWants = (r: MemberRemoteTokenResolution): boolean =>
  r.kind === 'entry' || r.kind === 'provider'

/** Whether two resolutions give a lane the same remote token (a provider's answer is its own). @internal */
export const sameResolvedToken = (
  a: MemberRemoteTokenResolution,
  b: MemberRemoteTokenResolution,
): boolean =>
  a.kind === 'entry' && b.kind === 'entry'
    ? a.token.equals(b.token) && a.decimals === b.decimals
    : a.kind === b.kind

const MEMBER_LIST: MemberRemoteTokenSource = { kind: 'memberList' }

/**
 * `resolve_member_remote_token` for a decoded member (its list and uniform entry) on `chain` under
 * `source` (note 45: the materialize, admission and close checks read the list only, so a lane a
 * uniform entry or a provider serves was refused, not acknowledged, or called not enabled).
 * @internal
 */
export function memberResolution(
  member: Pick<PoolGroupMemberAccount, 'remoteTokens'>,
  chain: bigint,
  source: MemberRemoteTokenSource,
): MemberRemoteTokenResolution {
  const uniform =
    member.remoteTokens.find((t) => !t.remoteChainSelectors.length && t.token.length > 0) ?? null
  return resolveMemberRemoteToken(
    memberChainsOf(member),
    uniform && { token: uniform.token, decimals: uniform.decimals },
    chain,
    source,
  )
}

/**
 * The remote-token source of each scope a write's lanes are judged by, read once: the group's
 * (only while the group has a source, on 2i: as `materialize_group_lanes` and `close_group_lanes`
 * read it) and named connection policies' (b1: a created config, else `MemberList`).
 * @returns the source of a scope (`undefined`: the group's)
 * @internal
 */
export async function memberSourceReader(
  chain: SolanaChain,
  stage: PoolGroupProgramStage,
  program: PublicKey,
  group: PublicKey,
  groupAccount: Pick<GroupAccount, 'ext'>,
  scopes: readonly PublicKey[] = [],
): Promise<(scope?: PublicKey) => MemberRemoteTokenSource> {
  const sources = new Map<string, MemberRemoteTokenSource>()
  if (
    stageAtLeast(stage, '2i') &&
    groupExt2i(groupAccount).providerFlags & GROUP_HAS_REMOTE_TOKEN_SOURCE
  )
    sources.set(
      PublicKey.default.toBase58(),
      (await readPoolGroupProviderConfig(chain, program, group))?.source ?? MEMBER_LIST,
    )
  if (stageAtLeast(stage, '2i-b1'))
    for (const scope of scopes)
      if (!sources.has(scope.toBase58()))
        sources.set(
          scope.toBase58(),
          (await readPoolGroupProviderConfig(chain, program, group, scope))?.source ?? MEMBER_LIST,
        )
  return (scope) => sources.get((scope ?? PublicKey.default).toBase58()) ?? MEMBER_LIST
}
