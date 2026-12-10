/**
 * Fixtures of the 2i gate's mint-level CCV suite (note 40, `gate2i-ccv.fork.test.ts`): a group with
 * a short CCV notice, the Sepolia lane live through the EVM mock and extra chains whose driven lanes
 * exist paused, plus readers of the mint `State` section and a follow-up runner.
 */

import { type Keypair, PublicKey } from '@solana/web3.js'

import type { ChainGetter } from '../../../../chain.ts'
import { networkInfo } from '../../../../networks.ts'
import SELECTORS from '../../../../selectors.ts'
import { deriveTokenPoolConfigPda } from '../../programs/token-pool.ts'
import {
  type MintCcvSection,
  MINT_CCV_SECTION_MARKER,
  STATE_SECTION_HEADER_LEN,
  decodeMintCcvSection,
} from '../mint-ccv.ts'
import type { PoolGroupFollowUp } from '../write-types.ts'
import {
  allRolesTo,
  cctOf,
  configureChainRecord,
  newPoolToken,
  openDrivenLanes,
} from './local-2i-group.ts'
import { type Local2i, wallet } from './local-2i.ts'

/** `INCLUDE_DEFAULT_CCVS` as the SDK spells it. */
export const DEFAULT = 'default'

/** `n` EVM testnet selectors other than `exclude`, ascending (stable across runs). */
export function evmTestnetSelectors(n: number, exclude: bigint[]): bigint[] {
  const out = Object.values(
    SELECTORS as Record<string, { selector: bigint; family?: string; network_type?: string }>,
  )
    .filter(
      (s) => s.family === 'EVM' && s.network_type === 'TESTNET' && !exclude.includes(s.selector),
    )
    .map((s) => s.selector)
    // only selectors the SDK resolves (a remote address is parsed per chain family); the table
    // holds unnamed EVM testnet entries `networkInfo` does not know (the 10th sorted one)
    .filter((selector) => {
      try {
        return networkInfo(selector).family === 'EVM'
      } catch {
        return false
      }
    })
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  if (out.length < n) throw new Error(`only ${out.length} EVM testnet selectors`)
  return out.slice(0, n)
}

export type CcvGroup = {
  owner: Keypair
  group: { poolProgramAddress: string; poolGroupAddress: string }
  mints: string[]
  remotes: { remoteToken: string; remotePool: string }[]
  /** Chains other than the EVM lane's whose driven lanes exist, paused. */
  extraChains: bigint[]
}

type EvmLike = {
  getChain: ChainGetter
  addLane(o: {
    solanaMint: string
    solanaPoolProgram: string
    solanaSelector: bigint
  }): Promise<{ remoteToken: string; remotePool: string }>
}

/**
 * A group with a `minDelay`-second CCV notice and open membership, `members` mints joined with a
 * remote token on the EVM lane and `extraChains`, the EVM lane's driven lanes open (live check
 * through the mock), the extra chains' driven lanes materialized and paused.
 */
export async function ccvGroup(
  local: Local2i,
  evm: EvmLike,
  opts: { members: number; extraChains?: bigint[]; minDelay?: number; owner?: Keypair },
): Promise<CcvGroup> {
  const cct = cctOf(local)
  const owner = opts.owner ?? (await local.funded(1_000))
  const extraChains = opts.extraChains ?? []
  const r = await cct.createPoolGroup({
    poolProgramAddress: local.pool.toBase58(),
    rateLimitDecimals: 9,
    openMembership: true,
    minCCVActivationDelay: opts.minDelay ?? 4,
    initialRoles: allRolesTo(owner.publicKey),
    initialChains: [local.evm, ...extraChains],
    wallet: wallet(owner),
  })
  const group = { poolProgramAddress: local.pool.toBase58(), poolGroupAddress: r.poolGroupAddress }
  await cct.setPoolGroupFeeRecipient({
    ...group,
    feeRecipient: owner.publicKey.toBase58(),
    wallet: wallet(owner),
  })
  const mints: string[] = []
  for (let i = 0; i < opts.members; i++) mints.push(await newPoolToken(local, owner, 9))
  const remotes: CcvGroup['remotes'] = []
  for (const m of mints)
    remotes.push(
      await evm.addLane({
        solanaMint: m,
        solanaPoolProgram: local.pool.toBase58(),
        solanaSelector: local.chain.network.chainSelector,
      }),
    )
  for (const remoteChainSelector of [local.evm, ...extraChains])
    await configureChainRecord(local, owner, group, {
      remoteChainSelector,
      remotePools: [remotes[0]!.remotePool],
    })
  if (mints.length)
    await joinMembers(local, owner, group, mints, remotes, [local.evm, ...extraChains])
  if (mints.length)
    await openDrivenLanes(local, owner, group, evm.getChain, { tokenAddresses: mints })
  for (const remoteChainSelector of extraChains)
    await pausedLanes(local, owner, group, remoteChainSelector, mints)
  return { owner, group, mints, remotes, extraChains }
}

/** Joins `mints` with one remote token each on `chains`. */
export async function joinMembers(
  local: Local2i,
  owner: Keypair,
  group: CcvGroup['group'],
  mints: string[],
  remotes: CcvGroup['remotes'],
  chains: bigint[],
): Promise<void> {
  await cctOf(local).joinPoolGroup({
    ...group,
    poolGroupMembers: mints.map((tokenAddress, i) => ({
      tokenAddress,
      remoteTokens: chains.length
        ? [{ remoteChainSelectors: chains, token: remotes[i]!.remoteToken, decimals: 18 }]
        : [],
    })),
    wallet: wallet(owner),
  })
}

/** Lane mode all-members with the driven lanes paused, then materialize `mints` there. */
export async function pausedLanes(
  local: Local2i,
  owner: Keypair,
  group: CcvGroup['group'],
  remoteChainSelector: bigint,
  mints: string[],
): Promise<void> {
  const cct = cctOf(local)
  const base = { ...group, remoteChainSelector, wallet: wallet(owner) }
  await cct.setPoolGroupChainLanes({ ...base, laneMode: 'all-members', drivenLanesPaused: true })
  await cct.materializePoolGroupLanes({ ...base, tokenAddresses: mints })
}

/** The mint's CCV section (the first one after its `State` tail), or `null`. */
export async function mintSection(local: Local2i, mint: string): Promise<MintCcvSection | null> {
  // not `getAccountInfo`: SolanaChain memoizes it for 5 s on the shared connection (note 45)
  const [info] = await local.connection.getMultipleAccountsInfo([
    deriveTokenPoolConfigPda(local.pool, new PublicKey(mint)),
  ])
  if (!info) throw new Error('no State')
  const at = info.data.indexOf(MINT_CCV_SECTION_MARKER)
  if (at < 0) return null
  const len = info.data.readUInt16LE(at + 8 + 32 + 4)
  const body = info.data.subarray(
    at + STATE_SECTION_HEADER_LEN,
    at + STATE_SECTION_HEADER_LEN + len,
  )
  const s = decodeMintCcvSection(Buffer.from(body))
  if ('code' in s) throw new Error(`section: ${s.code} ${s.reason}`)
  return s
}

/** Length of the mint's pool `State`. */
export async function stateLength(local: Local2i, mint: string): Promise<number> {
  // not `getAccountInfo`: SolanaChain memoizes it for 5 s on the shared connection (note 45)
  const [info] = await local.connection.getMultipleAccountsInfo([
    deriveTokenPoolConfigPda(local.pool, new PublicKey(mint)),
  ])
  return info?.data.length ?? 0
}

/** The cluster clock (unix seconds). */
export async function chainNow(local: Local2i): Promise<bigint> {
  const slot = await local.connection.getSlot('confirmed')
  return BigInt((await local.connection.getBlockTime(slot)) ?? Math.floor(Date.now() / 1000))
}

/** Waits until the cluster clock passes `t`. */
export async function waitPast(local: Local2i, t: bigint): Promise<void> {
  for (let i = 0; i < 240; i++) {
    if ((await chainNow(local)) > t) return
    await new Promise((r) => setTimeout(r, 500))
  }
  throw new Error(`the clock did not pass ${t}`)
}

/**
 * Runs `followUps` exactly as returned: each op by name on the facade, with its inputs, the group
 * and the wallet. Returns the ops run.
 */
export async function runFollowUps(
  local: Local2i,
  owner: Keypair,
  group: CcvGroup['group'],
  followUps: PoolGroupFollowUp[] | undefined,
  extra: Record<string, unknown> = {},
): Promise<string[]> {
  const cct = cctOf(local)
  const ran: string[] = []
  for (const f of followUps ?? []) {
    const op: unknown = Reflect.get(cct, f.operation)
    if (typeof op !== 'function') throw new Error(`follow-up ${f.operation} is not a facade op`)
    // a follow-up on another group names it (review r7 m-1)
    const on =
      'poolGroupAddress' in f && f.poolGroupAddress ? { poolGroupAddress: f.poolGroupAddress } : {}
    await Reflect.apply(op, cct, [
      { ...group, ...on, ...(f.inputs ?? {}), ...extra, wallet: wallet(owner) },
    ])
    ran.push(f.operation)
  }
  return ran
}

/** The decoded lane (`ChainConfigV2`) of `mint` toward `selector`. */
export async function laneRaw(local: Local2i, mint: string, selector: bigint) {
  const { deriveTokenPoolChainConfigV2Pda } = await import('../../../../solana/token-pool.ts')
  const { decodePoolGroupChainConfigV2 } = await import('../accounts.ts')
  const address = deriveTokenPoolChainConfigV2Pda(local.pool, selector, new PublicKey(mint))
  const info = (await local.connection.getMultipleAccountsInfo([address]))[0]
  if (!info) throw new Error('no lane')
  return decodePoolGroupChainConfigV2(info.data, address.toBase58())
}

/** Every key of the built transactions that `key` appears writable in. */
export function writableIn(
  txs: { instructions: { keys: { pubkey: PublicKey; isWritable: boolean }[] }[] }[],
  key: PublicKey,
): boolean {
  return txs.some((t) =>
    t.instructions.some((ix) => ix.keys.some((m) => m.pubkey.equals(key) && m.isWritable)),
  )
}
