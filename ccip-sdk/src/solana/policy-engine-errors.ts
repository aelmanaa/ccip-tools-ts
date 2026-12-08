/**
 * Names the errors of a policy engine a Solana pool calls during `lockOrBurn` (a pool group's
 * attached engine), so a simulated send the engine refuses reports the engine's error by name
 * instead of a bare custom code from another program.
 *
 * @packageDocumentation
 */

/**
 * One error a policy engine declares (an Anchor IDL `errors` entry), and whether it judges the
 * transfer.
 */
export type SolanaProgramError = {
  /** The custom error code (Anchor numbers a program's own errors from 6000). */
  code: number
  /** The error's name, e.g. `Denied`. */
  name: string
  /** Its message, when the program declares one. */
  msg?: string
  /**
   * `true` only for an error that judges the transfer itself (a deny list, an amount or volume cap):
   * it blocks the send as the pool's verdict. Leave it unset for wiring or setup errors (a missing or
   * read-only account, an unexpected signer, attach/detach): the simulation may have got those
   * accounts wrong, so they are rethrown raw, as the pool's framework errors are.
   */
  verdict?: boolean
}

/**
 * Resolves a policy engine's errors by its program id (base58): its error table, `undefined` for a
 * program it does not know (the SDK's built-in engines are then consulted), or `null` for a program
 * that is not an engine (the built-in table is skipped). Pass an IDL's `errors` for the engine your
 * pools attach, with `verdict: true` on the errors that judge the transfer.
 *
 * It must match on `programId` and return a table only for your engine's exact id: every Anchor
 * program numbers its errors from 6000, so a resolver that ignores the id would name any program
 * the pool calls as your engine. A resolver that throws is ignored: the simulation's own error is
 * rethrown.
 */
export type SolanaPolicyEngineErrorResolver = (
  programId: string,
) => readonly SolanaProgramError[] | null | undefined

/**
 * The engines the SDK names without a resolver, by program id. The one entry is the Devnet test
 * engine of the pool-groups program (`test_policy_engine`), from its IDL at `7915cf6` (2i-c adds
 * `ScopedSignerRequired` 6014 and the verdict `PostFeeCapExceeded` 6015), with its transfer
 * verdicts marked; any other engine is named through a {@link SolanaPolicyEngineErrorResolver}.
 * Not exported from the package root: it may change with the test engine.
 * @internal
 */
export const KNOWN_SOLANA_POLICY_ENGINE_ERRORS: ReadonlyMap<string, readonly SolanaProgramError[]> =
  new Map([
    [
      '6iuNYxUmSvhJUpr7foLyPAeVGK9gbbzUVeMXcYoSxkdb',
      [
        {
          code: 6000,
          name: 'Denied',
          msg: 'The policy engine denies this transfer',
          verdict: true,
        },
        {
          code: 6001,
          name: 'AmountCapExceeded',
          msg: "The transfer exceeds the policy engine's amount cap",
          verdict: true,
        },
        { code: 6002, name: 'AttachRefused', msg: 'The policy engine refuses to be attached' },
        { code: 6003, name: 'DetachFailed', msg: 'The policy engine failed to detach' },
        { code: 6004, name: 'TooManyDenied', msg: 'Too many denied parties' },
        { code: 6005, name: 'Unauthorized', msg: 'Only the rules admin' },
        { code: 6006, name: 'NotThePool', msg: "Not signed by the trusted pool's hook authority" },
        {
          code: 6007,
          name: 'GroupNotAuthorized',
          msg: 'These rules do not serve this group',
          verdict: true,
        },
        {
          code: 6008,
          name: 'VolumeCapExceeded',
          msg: "The transfer exceeds the policy engine's volume cap",
          verdict: true,
        },
        {
          code: 6009,
          name: 'StateNotWritable',
          msg: 'The rules account must be writable to keep the volume',
        },
        {
          code: 6010,
          name: 'AdditionalDataRefused',
          msg: 'The source pool data does not carry the additional data these rules require',
          verdict: true,
        },
        {
          code: 6011,
          name: 'DataTooLong',
          msg: 'Engine data longer than 600 bytes',
          verdict: true,
        },
        {
          code: 6012,
          name: 'ForeignAccountsMissing',
          msg: 'foreign_return_data needs the token program and the mint as statics 2 and 3',
        },
        {
          code: 6013,
          name: 'SelfAccountMissing',
          msg: 'erase_return_data needs the engine program among its statics',
        },
        {
          code: 6014,
          name: 'ScopedSignerRequired',
          msg: 'A scoped attach latched these rules: the unscoped hook authority is refused',
        },
        // 2i-c (UD-1): the post-fee cap judges the amount burned after the pool's BPS fee
        {
          code: 6015,
          name: 'PostFeeCapExceeded',
          msg: "The transfer's post-fee amount exceeds the policy engine's post-fee cap",
          verdict: true,
        },
      ],
    ],
  ])

/**
 * The error table of engine `programId`: the caller's `resolver` first, then
 * {@link KNOWN_SOLANA_POLICY_ENGINE_ERRORS} unless the resolver answers `null`; `undefined` for an
 * engine neither knows, or when the resolver throws (the caller then keeps its original error).
 * @internal
 */
export function policyEngineErrorsOf(
  programId: string,
  resolver?: SolanaPolicyEngineErrorResolver,
): readonly SolanaProgramError[] | undefined {
  let resolved: readonly SolanaProgramError[] | null | undefined
  try {
    resolved = resolver?.(programId)
  } catch {
    return undefined
  }
  if (resolved === null) return undefined
  return resolved ?? KNOWN_SOLANA_POLICY_ENGINE_ERRORS.get(programId)
}
