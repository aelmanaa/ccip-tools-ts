/**
 * What a lane's SECURITY hooks add to its transfers, for the lane check: the accounts a send
 * resolves through the pool group (so a write that adds hooks or named records is measured against
 * the 64-lock limit on its post-state), and the hook rules (the hook accounts the program needs exist
 * as it needs them; an empty enabled allowlist reverts every send).
 *
 * Program of record: chainlink-ccip-solana 7558722, `burnmint-token-pool/src/instructions/`
 * `operations_v2/burn_v2/resolve_accounts.rs` (the send's stages) and `groups/hook_checks.rs`
 * (`send_hook_accounts`, `receive_hook_accounts`, `enforce_send_hooks`).
 *
 * @packageDocumentation
 */

import { Buffer } from 'buffer'

import { BorshAccountsCoder } from '@coral-xyz/anchor'
import { type AccountInfo, PublicKey, SystemProgram } from '@solana/web3.js'

import type { SolanaChain } from '../../../solana/index.ts'
import { getAccountInfoFresh, getMultipleAccountsInfoPaged } from '../../../solana/utils.ts'
import type { MultiTokenPoolLaneFinding } from '../../multi-token-pool.ts'
import { decodePoolGroupIdlAccount, poolGroupPdas } from './accounts.ts'
import {
  HOOK_FLAG_EXTERNAL_BLOCKLIST,
  HOOK_FLAG_EXTERNAL_ENTRIES,
  HOOK_FLAG_EXTERNAL_RAW_ENTRY,
  decodeSections,
} from './decode.ts'
import { type PoolGroupLaneState, isUnread, laneSectionsFor } from './lane.ts'
import type { PoolGroupHookConfig } from './types.ts'

/** `NOT_ENGINES` (hooks.rs `is_engine_forbidden`): programs never accepted as a policy engine besides the pool program itself (nor a provider, factory or external list program). @internal */
export const NOT_ENGINES: readonly string[] = [
  SystemProgram.programId.toBase58(),
  'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
  'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb',
  'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL',
  'BPFLoader2111111111111111111111111111111111',
  'BPFLoader1111111111111111111111111111111111',
  'BPFLoaderUpgradeab1e11111111111111111111111',
  'LoaderV411111111111111111111111111111111111',
  'AddressLookupTab1e1111111111111111111111111',
  'ComputeBudget111111111111111111111111111111',
  'Ed25519SigVerify111111111111111111111111111',
  'KeccakSecp256k11111111111111111111111111111',
  'Vote111111111111111111111111111111111111111',
  'Stake11111111111111111111111111111111111111',
  'Config1111111111111111111111111111111111111',
]

/** Whether the program refuses `candidate` as an engine, provider or external list program. @internal */
export const isEngineForbidden = (program: PublicKey, candidate: PublicKey): boolean =>
  candidate.equals(program) || NOT_ENGINES.includes(candidate.toBase58())

const EXTERNAL_BLOCKLIST_DISCRIMINATOR =
  BorshAccountsCoder.accountDiscriminator('ExternalBlocklist')

/**
 * An `ExternalBlocklist` commitment (`state_2i.rs`: discriminator, version, bump, program, list),
 * or why it cannot be read: absent, not the pool program's, another account, or too short.
 * @internal
 */
export function decodeExternalBlocklist(
  info: AccountInfo<Buffer> | null | undefined,
  program: PublicKey,
): { program: string; list: string } | { error: string } {
  if (!info) return { error: 'the commitment account does not exist' }
  if (!info.owner.equals(program))
    return { error: `the commitment is owned by ${info.owner.toBase58()}, not the pool program` }
  if (!Buffer.from(info.data.subarray(0, 8)).equals(Buffer.from(EXTERNAL_BLOCKLIST_DISCRIMINATOR)))
    return { error: 'the commitment is not an ExternalBlocklist account' }
  if (info.data.length < 8 + 2 + 64) return { error: 'the commitment is too short' }
  return {
    program: new PublicKey(info.data.subarray(10, 42)).toBase58(),
    list: new PublicKey(info.data.subarray(42, 74)).toBase58(),
  }
}

/**
 * Why every transfer of a lane whose hook names the external blocklist `c` reverts
 * (`external_list_in`, `hook_checks.rs`: the list is owned by the program, the program is executable
 * and not one the pool refuses), or `null` when it serves. The program, list and commitment are
 * read here (one `getMultipleAccounts`).
 * @internal
 */
export async function externalBlocklistRefusal(
  chain: SolanaChain,
  poolProgram: PublicKey,
  commitment: PublicKey,
  info?: AccountInfo<Buffer> | null,
): Promise<string | null> {
  const c = decodeExternalBlocklist(
    info === undefined ? await getAccountInfoFresh(chain.connection, commitment) : info,
    poolProgram,
  )
  if ('error' in c) return c.error
  const program = new PublicKey(c.program)
  const list = new PublicKey(c.list)
  if (isEngineForbidden(poolProgram, program))
    return `its list program ${c.program} is one the pool refuses`
  const [p, l] = await getMultipleAccountsInfoPaged(chain.connection, [program, list])
  if (!p?.executable) return `its list program ${c.program} is not an executable program`
  if (!l) return `its list ${c.list} does not exist (closed)`
  if (!l.owner.equals(program))
    return `its list ${c.list} is owned by ${l.owner.toBase58()}, not the list program ${c.program}`
  return null
}

/** The hook config a lane's transfers apply: its SECURITY record's, or none (inline SECURITY). */
export function laneHook(state: PoolGroupLaneState): PoolGroupHookConfig | null {
  const sections = laneSectionsFor(state, 'security')
  if (!sections || isUnread(sections)) return null
  return decodeSections(sections, 0n, state.selector).security.hook
}

/**
 * Whether the lane's SECURITY hook names an external blocklist (2i P-H a12): its `blocklist` is then
 * the commitment PDA (a pool account a `set_hook_config.external` creates), not a pool list.
 * @internal
 */
export function laneHookHasExternalBlocklist(state: PoolGroupLaneState): boolean {
  return (externalFlags(state) & HOOK_FLAG_EXTERNAL_BLOCKLIST) !== 0
}

/** The lane's SECURITY hook flags (`HOOK_FLAG_EXTERNAL_*`); 0 inline or unreadable. */
function externalFlags(state: PoolGroupLaneState): number {
  const sections = laneSectionsFor(state, 'security')
  if (!sections || isUnread(sections)) return 0
  return sections.security.hookFlags
}

/**
 * The accounts a send of the lane resolves through its pool group, beyond a standard lane's
 * (`with_lane_config`, `with_hooks`): the group chain record and the named records, the group's
 * `GroupSync` once it exists (2i b2), then the send
 * hook accounts (`send_hook_accounts`: the sender's allowlist entry, the sender's and the
 * receiver's blocklist entries, the engine program, the hook authority and the statics). Entries
 * that depend on the sender or receiver are counted by kind (one each), as a send has one of each.
 * @internal
 */
export function laneSendFootprint(state: PoolGroupLaneState): Set<string> {
  const keys = new Set<string>()
  if (state.groupChain) keys.add(state.groupChain.address.toBase58())
  for (const n of state.named.values()) keys.add(n.address.toBase58())
  // 2i b2: the resolver adds the group's GroupSync (read only) once it exists (`CreateSync`)
  if (state.groupSyncExists && state.ext?.poolGroupAddress)
    keys.add(
      poolGroupPdas.groupSync(state.program, new PublicKey(state.ext.poolGroupAddress)).toBase58(),
    )
  const hook = laneHook(state)
  const group = state.ext?.poolGroupAddress
  if (!hook || !group) return keys
  if (hook.allowlist) keys.add(`allowlist-entry:${hook.allowlist}:sender`)
  const flags = externalFlags(state)
  if (hook.blocklist && flags & HOOK_FLAG_EXTERNAL_BLOCKLIST) {
    // review R2b (`hook_send_keys`): the external list and its program (statics only: 2 keys);
    // entries mode adds the sender's and the receiver's entries (4), the raw entry one more (5)
    keys.add(`external-list:${hook.blocklist}`)
    keys.add(`external-program:${hook.blocklist}`)
    if (flags & HOOK_FLAG_EXTERNAL_ENTRIES) {
      keys.add(`external-entry:${hook.blocklist}:sender`)
      keys.add(`external-entry:${hook.blocklist}:receiver`)
      if (flags & HOOK_FLAG_EXTERNAL_RAW_ENTRY) keys.add(`external-entry:${hook.blocklist}:raw`)
    }
  } else if (hook.blocklist) {
    keys.add(`blocklist-entry:${hook.blocklist}:sender`)
    keys.add(`blocklist-entry:${hook.blocklist}:receiver`)
  }
  const engine = hook.policyEngine
  if (engine?.onSend) {
    keys.add(engine.program)
    keys.add(poolGroupPdas.hookAuthority(state.program, new PublicKey(group)).toBase58())
    for (const s of engine.staticAccounts) keys.add(s)
  }
  return keys
}

/**
 * The extra locks a send takes after a write, against the state the resolver measured: the post
 * footprint less the one before (negative when the write removes accounts). An unreadable state
 * before counts as a standard lane's (the delta is then an upper bound).
 * @internal
 */
export function sendLockDelta(
  before: PoolGroupLaneState | null | { status: string },
  after: PoolGroupLaneState,
): number {
  const pre = before && 'chainConfig' in before ? laneSendFootprint(before) : new Set<string>()
  return laneSendFootprint(after).size - pre.size
}

type Add = (
  check: MultiTokenPoolLaneFinding['check'],
  severity: MultiTokenPoolLaneFinding['severity'],
  reason: string,
  recordType?: MultiTokenPoolLaneFinding['recordType'],
) => void

/**
 * The hook rules of a lane open in `open`: the lists the hook names are the pool program's lists
 * (`HookAccountMissing` otherwise, on every transfer), the engine is an executable program, an
 * enabled allowlist with no entry reverts every send (`SenderNotAllowed`), and (after a write) a
 * receive-side hook on an inbound-open lane may refuse in-flight messages.
 *
 * On Solana the caller a policy engine authorizes is the pool group's hook authority, which
 * `set_policy_engine` attaches itself; the SDK cannot read an engine's own state, so it checks the
 * accounts the program passes.
 * @internal
 */
export async function checkLaneHooks(
  chain: SolanaChain,
  state: PoolGroupLaneState,
  open: ReadonlySet<'outbound' | 'inbound'>,
  severity: (direction: 'outbound' | 'inbound') => MultiTokenPoolLaneFinding['severity'],
  add: Add,
  afterWrite: boolean,
): Promise<void> {
  const hook = laneHook(state)
  if (!hook) return
  const lists = [hook.allowlist, hook.blocklist].filter((l): l is string => l !== null)
  const engine = hook.policyEngine
  const keys = [...lists, ...(engine ? [engine.program] : [])].map((k) => new PublicKey(k))
  const infos = await getMultipleAccountsInfoPaged(chain.connection, keys)
  const sev = (directions: ('outbound' | 'inbound')[]) =>
    directions.some((d) => open.has(d) && severity(d) === 'error') ? 'error' : 'warning'
  const external = laneHookHasExternalBlocklist(state)
  const checks: Promise<void>[] = []
  lists.forEach((list, i) => {
    const info = infos[i]
    const kind = list === hook.allowlist ? 'allowlist' : 'blocklist'
    // an external blocklist's commitment is created by the write that sets it (`set_hook_config`
    // with `external`), so the post-state judged after a write may not hold it yet; the program
    // checks it and its list on every transfer (`ExternalBlocklistInvalid`)
    if (kind === 'blocklist' && external && !info && afterWrite) return
    if (kind === 'blocklist' && external && info) {
      // review R1: the list behind the commitment, as every transfer checks it
      checks.push(
        externalBlocklistRefusal(chain, state.program, new PublicKey(list), info).then((why) => {
          if (why)
            add(
              'HOOK_CALLER_MISSING',
              sev(['outbound', 'inbound']),
              `the SECURITY hook's external blocklist ${list}: ${why}: every transfer reverts (ExternalBlocklistInvalid)`,
              'security',
            )
        }),
      )
      return
    }
    if (!info?.owner.equals(state.program)) {
      add(
        'HOOK_CALLER_MISSING',
        sev(kind === 'allowlist' ? ['outbound'] : ['outbound', 'inbound']),
        `the SECURITY hook's ${kind} ${list} is not a list of the pool program: transfers revert (HookAccountMissing)`,
        'security',
      )
      return
    }
    if (kind !== 'allowlist') return
    try {
      const decoded = decodePoolGroupIdlAccount('allowlist', info.data, list)
      if (decoded.enabled && decoded.entryCount === 0 && open.has('outbound'))
        add(
          'HOOK_CALLER_MISSING',
          'warning',
          `the SECURITY hook's allowlist ${list} is enabled with no entry: every send reverts (SenderNotAllowed) until senders are added`,
          'security',
        )
    } catch {
      add(
        'HOOK_CALLER_MISSING',
        sev(['outbound']),
        `the SECURITY hook's allowlist ${list} does not decode: sends revert`,
        'security',
      )
    }
  })
  await Promise.all(checks)
  if (engine) {
    const info = infos[lists.length]
    if (!info?.executable)
      add(
        'HOOK_CALLER_MISSING',
        sev([
          ...(engine.onSend ? (['outbound'] as const) : []),
          ...(engine.onReceive ? (['inbound'] as const) : []),
        ]),
        `the SECURITY hook's policy engine ${engine.program} is not an executable program: the transfers it checks revert (HookAccountMissing)`,
        'security',
      )
  }
  if (afterWrite && open.has('inbound') && (hook.blocklist || engine?.onReceive))
    add(
      'HOOK_CALLER_MISSING',
      'warning',
      `the lane's receive side runs ${hook.blocklist ? 'a blocklist' : 'a policy engine'} after the write: in-flight inbound messages are checked when they execute and may be refused`,
      'security',
    )
}
