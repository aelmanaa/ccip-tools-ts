/**
 * The members' Router and RMN Remote (audit 2026-12-06 C F1): `set_router` and `set_rmn` on each
 * member's pool `State`. A member's transfers go through its own `State.config.router`
 * (`lanes.rs` `require_pool_interface_v2`), so a Router change on Solana is per member, where EVM
 * changes the one pool's Router (`setMultiTokenPoolRouter`).
 *
 * The program lets only the pool program's upgrade authority sign, and only on a pool it also owns
 * (`admin_update.rs` `allowed_admin_modify_token_pool`); the new key must not be the default one
 * (`InvalidInputs`). The SDK refuses a Router that is not a CCIP Router, whose registry does not
 * name the member's pool on interface 2 (every group lane would refuse its transfers:
 * `TokenNotOnPoolInterfaceV2`), or that drops an OffRamp the old Router lists for one of the group's
 * chains (pending inbound messages would no longer execute), as EVM refuses a Router dropping one.
 *
 * Program of record: chainlink-ccip-solana-2h 5c03c42,
 * `burnmint-token-pool/src/instructions/token_pool_management/admin_update.rs` and
 * `base-token-pool/src/state.rs` (`BaseConfig::set_router`, `set_rmn`).
 *
 * @packageDocumentation
 */

import { type TransactionInstruction, PublicKey } from '@solana/web3.js'

import type { SolanaChain } from '../../../../solana/index.ts'
import { getMultipleAccountsInfoPaged } from '../../../../solana/utils.ts'
import { CCTParamsInvalidError } from '../../../errors.ts'
import type { SolanaGenerateParams } from '../../operation.ts'
import {
  deriveTokenPoolConfigPda,
  deriveTokenPoolProgramDataPda,
  readTokenPoolUpgradeAuthority,
} from '../../programs/token-pool.ts'
import { parsePublicKey } from '../../validate.ts'
import { decodePoolGroupIdlAccount, decodePoolGroupMember, poolGroupPdas } from '../accounts.ts'
import { isUnread } from '../lane.ts'
import { createPoolGroupProgram } from '../program.ts'
import { readRegistry, registryOf } from '../remote-lane.ts'
import { type PoolGroupWritePlan, PoolGroupWriteOperation } from '../write-operation.ts'
import type {
  PoolGroupGuardOptions,
  PoolGroupWriteParams,
  SetPoolGroupMemberRmnParams,
  SolanaSetMultiTokenPoolRouterParams,
} from '../write-types.ts'
import { type ParsedPoolGroupRef, readPoolGroup } from './common.ts'
import {
  type ParsedGroupWrite,
  decodeOne,
  keyField,
  parseGroupWrite,
  proposalBase,
} from './write-common.ts'

/** Which `State.config` field the op writes, and its instruction. */
type Target = {
  /** The param naming the new key. */
  param: 'router' | 'rmnRemote'
  /** The IDL instruction. */
  instruction: 'setRouter' | 'setRmn'
  /** Its argument. */
  arg: 'newRouter' | 'rmnAddress'
  /** The on-chain name, for reasons. */
  ix: 'set_router' | 'set_rmn'
}

type ParsedMemberAdmin = ParsedGroupWrite & {
  mints: PublicKey[]
  /** The new Router or RMN Remote. */
  value: PublicKey
}

/**
 * Parses `tokenAddresses`: a non-empty list of distinct mints.
 * @throws {@link CCTParamsInvalidError} with the dotted path of the bad entry
 */
function parseMints(operation: string, value: unknown): PublicKey[] {
  if (!Array.isArray(value) || !value.length)
    throw new CCTParamsInvalidError(operation, 'tokenAddresses', 'must be a non-empty array')
  const mints = value.map((m, i) => parsePublicKey(operation, `tokenAddresses[${i}]`, m))
  if (new Set(mints.map((m) => m.toBase58())).size !== mints.length)
    throw new CCTParamsInvalidError(operation, 'tokenAddresses', 'must name each token once')
  return mints
}

/** A member's pool `State`: its address and the config fields the ops read. */
type MemberState = {
  address: PublicKey
  state: { owner: PublicKey; router: PublicKey; rmnRemote: PublicKey }
}

/**
 * The members' pool `State`s, decoded with the pool-groups IDL (whose `BaseConfig` ends with
 * `rmnRemote`, which the base pool IDL leaves out).
 * @throws {@link CCTParamsInvalidError} (param `tokenAddresses[i]`) if a mint has no pool `State`
 *   under the program
 * @throws {@link CCTDataDecodeError} if a `State` does not decode
 */
async function readMemberStates(
  operation: string,
  chain: SolanaChain,
  program: PublicKey,
  mints: readonly PublicKey[],
): Promise<MemberState[]> {
  const addresses = mints.map((m) => deriveTokenPoolConfigPda(program, m))
  const infos = await getMultipleAccountsInfoPaged(chain.connection, addresses)
  return mints.map((mint, i) => {
    const info = infos[i]
    const address = addresses[i]!
    if (!info?.owner.equals(program))
      throw new CCTParamsInvalidError(
        operation,
        `tokenAddresses[${i}]`,
        `${mint.toBase58()} has no pool State under ${program.toBase58()}`,
      )
    const { config } = decodePoolGroupIdlAccount('state', info.data, address.toBase58())
    return { address, state: config }
  })
}

/**
 * The shared `set_router` / `set_rmn` write: one instruction per member, signed by the program's
 * upgrade authority that owns each member's pool.
 */
abstract class MemberStateAdminWrite<
  P extends PoolGroupWriteParams & { tokenAddresses: string[] },
> extends PoolGroupWriteOperation<P, ParsedMemberAdmin> {
  /** The same instruction encoding on 2g and 2h (the base pool's admin update). */
  protected override readonly writesTo2g = true

  protected abstract readonly target: Target

  /** The new key, as the caller gave it. */
  protected abstract rawValue(params: P): unknown

  /** The field's current value on a member's `State`. */
  protected abstract current(state: { router: PublicKey; rmnRemote: PublicKey }): PublicKey

  /** Refusals specific to the field (the Router's registry and OffRamps). */
  protected abstract review(
    chain: SolanaChain,
    parsed: ParsedMemberAdmin,
    states: { mint: PublicKey; address: PublicKey; router: PublicKey }[],
    chainSelectors: readonly bigint[],
  ): Promise<void>

  /**
   * Parses the ref, the mints and the new key, before any RPC.
   * @throws {@link CCTParamsInvalidError} if a param is invalid, or the key is the default one
   */
  protected override prepare(params: SolanaGenerateParams<P>): ParsedMemberAdmin {
    const value = parsePublicKey(this.name, this.target.param, this.rawValue(params))
    if (value.equals(PublicKey.default))
      throw new CCTParamsInvalidError(
        this.name,
        this.target.param,
        'must not be the default key (InvalidInputs)',
      )
    return {
      ...parseGroupWrite(this.name, params),
      mints: parseMints(this.name, params.tokenAddresses),
      value,
    }
  }

  /**
   * One instruction per member.
   * @throws {@link CCTParamsInvalidError} if a token is not a member of this group, `authority` is
   *   not both its pool owner and the program's upgrade authority, a member already has the value,
   *   or the field's own review refuses
   */
  protected async plan(
    chain: SolanaChain,
    parsed: ParsedMemberAdmin,
  ): Promise<PoolGroupWritePlan<object>> {
    const { ref, authority, mints, value } = parsed
    const { param, ix } = this.target
    const { group, extras } = await readPoolGroup(
      this.name,
      chain,
      ref,
      mints.map((m) => poolGroupPdas.groupMember(ref.program, m)),
    )
    mints.forEach((mint, i) => {
      const info = extras[i]
      const address = poolGroupPdas.groupMember(ref.program, mint)
      const member =
        info?.owner.equals(ref.program) && decodePoolGroupMember(info.data, address.toBase58())
      if (!member || member.poolGroupAddress !== ref.group.toBase58())
        throw new CCTParamsInvalidError(
          this.name,
          `tokenAddresses[${i}]`,
          `${mint.toBase58()} is not a member of this pool group (InvalidGroupMember)`,
        )
    })
    const pools = await readMemberStates(this.name, chain, ref.program, mints)
    const upgradeAuthority = await readTokenPoolUpgradeAuthority(chain, ref.program)
    if (!upgradeAuthority?.equals(authority))
      throw new CCTParamsInvalidError(
        this.name,
        'authority',
        `${authority.toBase58()} is not the upgrade authority of the pool program ${ref.program.toBase58()} (${upgradeAuthority?.toBase58() ?? 'none: the program is immutable'}), the only signer ${ix} accepts (Unauthorized)`,
      )
    pools.forEach(({ state }, i) => {
      if (!state.owner.equals(authority))
        throw new CCTParamsInvalidError(
          this.name,
          'authority',
          `${authority.toBase58()} does not own the pool of ${mints[i]!.toBase58()} (owner ${state.owner.toBase58()}): ${ix} needs the upgrade authority to own the pool too (Unauthorized); transfer the pool to it first, or have the owner do it`,
        )
      if (this.current(state).equals(value))
        throw new CCTParamsInvalidError(
          this.name,
          param,
          `is the ${param} of ${mints[i]!.toBase58()} already; setting it again changes nothing (drop it from tokenAddresses)`,
        )
    })
    await this.review(
      chain,
      parsed,
      pools.map((p, i) => ({ mint: mints[i]!, address: p.address, router: p.state.router })),
      group.chainSelectors.map((s) => BigInt(s.toString())),
    )
    const program = createPoolGroupProgram(chain, ref.program, parsed.payer)
    const items = await Promise.all(
      mints.map(async (mint) => ({
        tokenAddresses: [mint.toBase58()],
        instructions: [
          await (
            this.target.instruction === 'setRouter'
              ? program.methods.setRouter(value)
              : program.methods.setRmn(value)
          )
            .accountsStrict({
              state: deriveTokenPoolConfigPda(ref.program, mint),
              mint,
              authority,
              program: ref.program,
              programData: deriveTokenPoolProgramDataPda(ref.program),
            })
            .instruction(),
        ],
        signerRoles: { [authority.toBase58()]: 'pool-owner' as const },
      })),
    )
    return {
      group: ref.group,
      items,
      // no lane account changes: the lane guard has nothing to judge
      judge: null,
      expected: {
        'program.upgradeAuthority': upgradeAuthority.toBase58(),
        ...Object.fromEntries(
          pools.flatMap(({ state }, i) => [
            [`member.${mints[i]!.toBase58()}.owner`, state.owner.toBase58()],
            [`member.${mints[i]!.toBase58()}.${param}`, this.current(state).toBase58()],
          ]),
        ),
      },
      extra: {},
    }
  }

  /** The group of a member's instruction: the `GroupMember` of its mint (account 1). */
  protected override async proposalGroupOf(
    chain: SolanaChain,
    ix: TransactionInstruction,
  ): Promise<PublicKey | undefined> {
    const mint = ix.keys[1]?.pubkey
    if (!mint) return undefined
    const address = poolGroupPdas.groupMember(ix.programId, mint)
    const info = await chain.connection.getAccountInfo(address)
    if (!info?.owner.equals(ix.programId)) return undefined
    return new PublicKey(decodePoolGroupMember(info.data, address.toBase58()).poolGroupAddress)
  }

  /** The mints and the key a proposal writes (one value for every instruction). */
  protected fromInstructions(
    ref: ParsedPoolGroupRef,
    instructions: readonly TransactionInstruction[],
    guardOptions: PoolGroupGuardOptions,
  ): ParsedMemberAdmin {
    const ixs = decodeOne(this.name, instructions, [this.target.instruction], false)
    const values = ixs.map((d) => keyField(this.name, d.data, this.target.arg))
    if (values.some((v) => !v.equals(values[0]!)))
      throw new CCTParamsInvalidError(
        this.name,
        'transactions',
        `sets more than one ${this.target.param}: pass one proposal of this op`,
      )
    return {
      ...proposalBase(ref, ixs[0]!.ix.keys[2]!.pubkey, guardOptions),
      mints: ixs.map((d) => d.ix.keys[1]!.pubkey),
      value: values[0]!,
    }
  }
}

/**
 * Points members' pool `State`s at a new Router (`set_router`; EVM `setMultiTokenPoolRouter`).
 * The new Router's registry must name each member's pool on interface 2, and it must list every
 * OffRamp the old Router lists for the group's chains.
 */
export class SolanaSetMultiTokenPoolRouter extends MemberStateAdminWrite<SolanaSetMultiTokenPoolRouterParams> {
  readonly name = 'setMultiTokenPoolRouter'
  protected readonly target: Target = {
    param: 'router',
    instruction: 'setRouter',
    arg: 'newRouter',
    ix: 'set_router',
  }

  protected rawValue(params: SolanaSetMultiTokenPoolRouterParams): unknown {
    return params.router
  }

  protected current(state: { router: PublicKey }): PublicKey {
    return state.router
  }

  /**
   * @throws {@link CCTParamsInvalidError} (param `router`) if the new Router is not a CCIP Router,
   *   its registry does not name a member's pool on interface 2, or it drops an OffRamp the old
   *   Router lists for one of the group's chains
   */
  protected async review(
    chain: SolanaChain,
    { value: router }: ParsedMemberAdmin,
    states: { mint: PublicKey; address: PublicKey; router: PublicKey }[],
    chainSelectors: readonly bigint[],
  ): Promise<void> {
    const refuse = (reason: string): never => {
      throw new CCTParamsInvalidError(this.name, 'router', reason)
    }
    const registry = await registryOf(chain, router)
    if (isUnread(registry)) refuse(`${router.toBase58()} is not a CCIP Router: ${registry.reason}`)
    else
      for (const { mint, address } of states) {
        const entry = await readRegistry(chain, registry, mint)
        if (isUnread(entry))
          refuse(
            `the new Router's registry entry of ${mint.toBase58()} cannot be read: ${entry.reason}`,
          )
        else if (!entry.registryPool?.equals(address))
          refuse(
            `the new Router's registry names ${entry.registryPool?.toBase58() ?? 'no pool'} for ${mint.toBase58()}, not its pool State ${address.toBase58()}: register the pool with the new Router first (its transfers would not reach this pool)`,
          )
        else if (entry.interfaceVersion !== 2)
          refuse(
            `the new Router's registry serves ${mint.toBase58()} on pool interface ${entry.interfaceVersion}, where every group lane refuses its transfers (TokenNotOnPoolInterfaceV2): set interface 2 there first`,
          )
      }
    // pending inbound messages must still execute: every OffRamp the old Router lists stays
    const routers = [...new Set(states.map((s) => s.router.toBase58()))]
    for (const selector of chainSelectors) {
      const next = new Set(await chain.getOffRampsForRouter(router.toBase58(), selector))
      for (const old of routers) {
        const dropped = (await chain.getOffRampsForRouter(old, selector)).filter(
          (o) => !next.has(o),
        )
        if (dropped.length)
          refuse(
            `the new Router does not list the OffRamp(s) ${dropped.join(', ')} that the old Router ${old} lists for chain ${selector}: messages in flight from that chain would no longer execute`,
          )
      }
    }
  }
}

/** Points members' pool `State`s at a new RMN Remote (`set_rmn`). Solana only. */
export class SetPoolGroupMemberRmn extends MemberStateAdminWrite<SetPoolGroupMemberRmnParams> {
  readonly name = 'setPoolGroupMemberRmn'
  protected readonly target: Target = {
    param: 'rmnRemote',
    instruction: 'setRmn',
    arg: 'rmnAddress',
    ix: 'set_rmn',
  }

  protected rawValue(params: SetPoolGroupMemberRmnParams): unknown {
    return params.rmnRemote
  }

  protected current(state: { rmnRemote: PublicKey }): PublicKey {
    return state.rmnRemote
  }

  /** Nothing beyond the shared checks: the program reads the RMN Remote's curses on each transfer. */
  protected review(): Promise<void> {
    return Promise.resolve()
  }
}

/** The members' Router and RMN Remote writes, by name. @internal */
export const POOL_GROUP_MEMBER_STATE_OPERATIONS = {
  setMultiTokenPoolRouter: new SolanaSetMultiTokenPoolRouter(),
  setPoolGroupMemberRmn: new SetPoolGroupMemberRmn(),
}
