/**
 * Names the errors of a policy engine a Solana pool calls during `lockOrBurn` (a pool group's
 * attached engine), so a simulated send the engine refuses reports the engine's error by name
 * instead of a bare custom code from another program.
 *
 * @packageDocumentation
 */

/** One error a Solana program declares: an Anchor IDL `errors` entry. */
export type SolanaProgramError = {
  /** The custom error code (Anchor numbers a program's own errors from 6000). */
  code: number
  /** The error's name, e.g. `Denied`. */
  name: string
  /** Its message, when the program declares one. */
  msg?: string
}

/**
 * Resolves a policy engine's errors by its program id (base58): its error table, or `undefined`
 * for a program it does not know. Pass an IDL's `errors` for the engine your pools attach.
 */
export type SolanaPolicyEngineErrorResolver = (
  programId: string,
) => readonly SolanaProgramError[] | undefined

/**
 * The engines the SDK names without a resolver, by program id. The one entry is the reference test
 * engine of the pool-groups program (`test_policy_engine`, Devnet), from its IDL; any other engine
 * is named through a {@link SolanaPolicyEngineErrorResolver}.
 */
export const KNOWN_SOLANA_POLICY_ENGINE_ERRORS: ReadonlyMap<string, readonly SolanaProgramError[]> =
  new Map([
    [
      '6iuNYxUmSvhJUpr7foLyPAeVGK9gbbzUVeMXcYoSxkdb',
      [
        { code: 6000, name: 'Denied', msg: 'The policy engine denies this transfer' },
        {
          code: 6001,
          name: 'AmountCapExceeded',
          msg: "The transfer exceeds the policy engine's amount cap",
        },
        { code: 6002, name: 'AttachRefused', msg: 'The policy engine refuses to be attached' },
        { code: 6003, name: 'DetachFailed', msg: 'The policy engine failed to detach' },
        { code: 6004, name: 'TooManyDenied', msg: 'Too many denied parties' },
        { code: 6005, name: 'Unauthorized', msg: 'Only the rules admin' },
        { code: 6006, name: 'NotThePool', msg: "Not signed by the trusted pool's hook authority" },
        { code: 6007, name: 'GroupNotAuthorized', msg: 'These rules do not serve this group' },
        {
          code: 6008,
          name: 'VolumeCapExceeded',
          msg: "The transfer exceeds the policy engine's volume cap",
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
        },
        { code: 6011, name: 'DataTooLong', msg: 'Engine data longer than 600 bytes' },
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
