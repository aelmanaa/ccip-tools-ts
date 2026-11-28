import type {
  EVMTokenManager,
  EnableMultiTokenPoolChainParams,
  OnboardMultiTokenPoolTokensParams,
  RemoveMultiTokenPoolTokenParams,
} from './evm/index.ts'
/**
 * Compile-time pins of the shared planner surface (addendum §2.4, T2): each EVM flat param alias is
 * mutually assignable with its generic source, and each `EVMTokenManager` planner method's param and
 * result with the interface. `implements` alone checks method params bivariantly, so this is the
 * check. No runtime assertions: `npm run typecheck` compiles it. The Solana half joins with the X1
 * cross-family test when the two tracks merge.
 */
import type { EVMMultiTokenPoolPlannerBindings } from './evm/multi-token-pool/planners/types.ts'
import type {
  EnableMultiTokenPoolChainInput,
  MultiTokenPoolPlanners,
  OnboardMultiTokenPoolTokensInput,
  RemoveMultiTokenPoolTokenInput,
} from './multi-token-pool-planners.ts'

/** `true` when A and B are assignable both ways (tuples stop distribution over unions). */
type MutuallyAssignable<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false
type Param<M> = M extends (opts: infer P) => unknown ? P : never
type Result<M> = M extends (...args: never[]) => Promise<infer R> ? R : never
type EVMB = EVMMultiTokenPoolPlannerBindings
type I = MultiTokenPoolPlanners<'EVM'>

// the helper itself: one positive and one negative case, so a broken helper fails the build
export const _helperPositive: MutuallyAssignable<
  { a: string } & { b: number },
  { a: string; b: number }
> = true
export const _helperNegative: MutuallyAssignable<
  { a: string },
  { a: string; b?: number; c: number }
> = false

// 1. each EVM flat alias equals its generic source
export const _evmOnboard: MutuallyAssignable<
  OnboardMultiTokenPoolTokensParams,
  OnboardMultiTokenPoolTokensInput<EVMB> & EVMB['unsignedSigner']
> = true
export const _evmEnable: MutuallyAssignable<
  EnableMultiTokenPoolChainParams,
  EnableMultiTokenPoolChainInput<EVMB> & EVMB['unsignedSigner']
> = true
export const _evmRemove: MutuallyAssignable<
  RemoveMultiTokenPoolTokenParams,
  RemoveMultiTokenPoolTokenInput<EVMB> & EVMB['unsignedSigner']
> = true

// 2. every manager planner method's param and result against the interface
type Methods = Exclude<keyof I, 'family'>
type Mismatches<M> = {
  [K in Methods]: K extends keyof M
    ? MutuallyAssignable<Param<M[K]>, Param<I[K]>> extends true
      ? MutuallyAssignable<Result<M[K]>, Result<I[K]>> extends true
        ? never
        : K
      : K
    : K
}[Methods]
/** `true` when there is no mismatch; otherwise the mismatching method names, so the error names them. */
type AssertNone<T> = [T] extends [never] ? true : T
export const _evmMethods: AssertNone<Mismatches<EVMTokenManager>> = true
export const _evmFamily: MutuallyAssignable<EVMTokenManager['family'], I['family']> = true
