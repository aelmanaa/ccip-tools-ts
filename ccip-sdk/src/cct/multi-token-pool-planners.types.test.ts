import type {
  CloseMultiTokenPoolLaneParams,
  EVMTokenManager,
  EnableMultiTokenPoolChainParams,
  OnboardMultiTokenPoolTokensParams,
  RemoveMultiTokenPoolTokenParams,
} from './evm/index.ts'
/**
 * Compile-time pins of the shared planner surface (addendum §2.4, T2): each family's flat param
 * alias is mutually assignable with its generic source, and each `EVMTokenManager` and
 * `SolanaTokenManager` planner method's param and result with the interface. `implements` alone
 * checks method params bivariantly, so this is the check. No runtime assertions: `npm run
 * typecheck` compiles it. The runtime half of X1 is `multi-token-pool-planners.cross-family.fork.test.ts`.
 */
import type { EVMMultiTokenPoolPlannerBindings } from './evm/multi-token-pool/planners/types.ts'
import type {
  CloseMultiTokenPoolLaneInput,
  EnableMultiTokenPoolChainInput,
  MultiTokenPoolFamily,
  MultiTokenPoolPlannerBindingsByFamily,
  MultiTokenPoolPlanners,
  OnboardMultiTokenPoolTokensInput,
  RemoveMultiTokenPoolTokenInput,
} from './multi-token-pool-planners.ts'
import type {
  ExecuteCloseMultiTokenPoolLaneParams,
  ExecuteEnableMultiTokenPoolChainParams,
  ExecuteOnboardMultiTokenPoolTokensParams,
  ExecuteRemoveMultiTokenPoolTokenParams,
  GenerateCloseMultiTokenPoolLaneParams,
  GenerateEnableMultiTokenPoolChainParams,
  GenerateOnboardMultiTokenPoolTokensParams,
  GenerateRemoveMultiTokenPoolTokenParams,
  SolanaTokenManager,
} from './solana/index.ts'
import type { SolanaMultiTokenPoolPlannerBindings } from './solana/pool-group/planners/types.ts'

/** `true` when A and B are assignable both ways (tuples stop distribution over unions). */
type MutuallyAssignable<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false
type Param<M> = M extends (opts: infer P) => unknown ? P : never
type Result<M> = M extends (...args: never[]) => Promise<infer R> ? R : never
type EVMB = EVMMultiTokenPoolPlannerBindings
type SolB = SolanaMultiTokenPoolPlannerBindings
type I = MultiTokenPoolPlanners<'EVM'>
type SolI = MultiTokenPoolPlanners<'SVM'>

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
export const _evmClose: MutuallyAssignable<
  CloseMultiTokenPoolLaneParams,
  CloseMultiTokenPoolLaneInput<EVMB> & EVMB['unsignedSigner']
> = true

// 1b. each Solana flat alias (unsigned and signed) equals its generic source
export const _solOnboard: MutuallyAssignable<
  GenerateOnboardMultiTokenPoolTokensParams,
  OnboardMultiTokenPoolTokensInput<SolB> & SolB['unsignedSigner']
> = true
export const _solOnboardSigned: MutuallyAssignable<
  ExecuteOnboardMultiTokenPoolTokensParams,
  OnboardMultiTokenPoolTokensInput<SolB> & SolB['signedSigner']
> = true
export const _solEnable: MutuallyAssignable<
  GenerateEnableMultiTokenPoolChainParams,
  EnableMultiTokenPoolChainInput<SolB> & SolB['unsignedSigner']
> = true
export const _solEnableSigned: MutuallyAssignable<
  ExecuteEnableMultiTokenPoolChainParams,
  EnableMultiTokenPoolChainInput<SolB> & SolB['signedSigner']
> = true
export const _solRemove: MutuallyAssignable<
  GenerateRemoveMultiTokenPoolTokenParams,
  RemoveMultiTokenPoolTokenInput<SolB> & SolB['unsignedSigner']
> = true
export const _solRemoveSigned: MutuallyAssignable<
  ExecuteRemoveMultiTokenPoolTokenParams,
  RemoveMultiTokenPoolTokenInput<SolB> & SolB['signedSigner']
> = true
export const _solClose: MutuallyAssignable<
  GenerateCloseMultiTokenPoolLaneParams,
  CloseMultiTokenPoolLaneInput<SolB> & SolB['unsignedSigner']
> = true
export const _solCloseSigned: MutuallyAssignable<
  ExecuteCloseMultiTokenPoolLaneParams,
  CloseMultiTokenPoolLaneInput<SolB> & SolB['signedSigner']
> = true

// 2. every manager planner method's param and result against the interface
type Methods = Exclude<keyof I, 'family'>
type Mismatches<M, J extends Record<Methods, unknown>> = {
  [K in Methods]: K extends keyof M
    ? MutuallyAssignable<Param<M[K]>, Param<J[K]>> extends true
      ? MutuallyAssignable<Result<M[K]>, Result<J[K]>> extends true
        ? never
        : K
      : K
    : K
}[Methods]
/** `true` when there is no mismatch; otherwise the mismatching method names, so the error names them. */
type AssertNone<T> = [T] extends [never] ? true : T
export const _evmMethods: AssertNone<Mismatches<EVMTokenManager, I>> = true
export const _evmFamily: MutuallyAssignable<EVMTokenManager['family'], I['family']> = true
export const _solMethods: AssertNone<Mismatches<SolanaTokenManager, SolI>> = true
export const _solFamily: MutuallyAssignable<SolanaTokenManager['family'], SolI['family']> = true

// 3. the family map has exactly both families, and each manager is its family's planner surface
export const _families: MutuallyAssignable<MultiTokenPoolFamily, 'EVM' | 'SVM'> = true
export const _mapEVM: MutuallyAssignable<MultiTokenPoolPlannerBindingsByFamily['EVM'], EVMB> = true
export const _mapSolana: MutuallyAssignable<MultiTokenPoolPlannerBindingsByFamily['SVM'], SolB> =
  true
export const _evmImplements: EVMTokenManager extends I ? true : false = true
export const _solImplements: SolanaTokenManager extends SolI ? true : false = true
