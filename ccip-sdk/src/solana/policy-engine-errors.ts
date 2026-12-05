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
 * Resolves a policy engine's errors by its program id (base58): its error table, or `undefined`
 * for a program it does not know. Pass an IDL's `errors` for the engine your pools attach, with
 * `verdict: true` on the errors that judge the transfer.
 */
export type SolanaPolicyEngineErrorResolver = (
  programId: string,
) => readonly SolanaProgramError[] | undefined

/**
 * The engines the SDK names without a resolver, by program id. The one entry is the Devnet test
 * engine of the pool-groups program (`test_policy_engine`), from its IDL, with its transfer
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
      ],
    ],
  ])

/**
 * The error table of engine `programId`: the caller's `resolver` first, then
 * {@link KNOWN_SOLANA_POLICY_ENGINE_ERRORS}; `undefined` for an engine neither knows.
 * @internal
 */
export function policyEngineErrorsOf(
  programId: string,
  resolver?: SolanaPolicyEngineErrorResolver,
): readonly SolanaProgramError[] | undefined {
  return resolver?.(programId) ?? KNOWN_SOLANA_POLICY_ENGINE_ERRORS.get(programId)
}
