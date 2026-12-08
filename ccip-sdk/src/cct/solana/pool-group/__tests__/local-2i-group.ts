/**
 * Group fixtures of the 2i release gate on the local validator (note 40): new mints with their
 * burn-mint pools (the SDK's `deployToken` + `onboardToken`), a group with every role held by one
 * key, a chain record that can carry driven lanes, and members that join with their remote tokens.
 * Every step is an SDK write landed on the local validator.
 */

import { type PublicKey, Keypair } from '@solana/web3.js'

import type { ChainGetter } from '../../../../chain.ts'
import { SolanaTokenManager } from '../../index.ts'
import { type PoolGroupRole, POOL_GROUP_ROLES } from '../types.ts'
import { type Local2i, wallet } from './local-2i.ts'

export const cctOf = (local: Local2i) => SolanaTokenManager.fromChain(local.chain)

/** A fresh mint (SPL Token, `decimals`) with a burn-mint pool of the 2i program, owned by `owner`. */
export async function newPoolToken(local: Local2i, owner: Keypair, decimals = 9): Promise<string> {
  const cct = cctOf(local)
  const { tokenAddress } = await cct.deployToken({
    wallet: wallet(owner),
    decimals,
    tokenProgram: 'spl-token',
    withMetaplex: false,
    preMint: 10n ** BigInt(decimals + 6),
    preMintRecipient: owner.publicKey.toBase58(),
  })
  await cct.onboardToken({
    tokenAddress,
    poolType: 'burn-mint',
    poolProgramAddress: local.pool.toBase58(),
    remoteChains: [],
    wallet: wallet(owner),
  })
  return tokenAddress
}

/** Every group role, for one key. */
export const allRolesTo = (key: PublicKey): Partial<Record<PoolGroupRole, string[]>> =>
  Object.fromEntries(POOL_GROUP_ROLES.map((r) => [r, [key.toBase58()]]))

/** A group reference every pool-group call takes (by address). */
export type LocalGroup = {
  poolProgramAddress: string
  poolGroupAddress: string
}

/** A group created by `owner`, every role granted to `owner`, `chains` added. */
export async function newGroup(
  local: Local2i,
  owner: Keypair,
  opts: {
    chains?: bigint[]
    rateLimitDecimals?: number
    openMembership?: boolean
    feeRecipient?: false
  } = {},
): Promise<LocalGroup> {
  const cct = cctOf(local)
  const r = await cct.createPoolGroup({
    poolProgramAddress: local.pool.toBase58(),
    rateLimitDecimals: opts.rateLimitDecimals ?? 9,
    openMembership: opts.openMembership ?? false,
    initialRoles: allRolesTo(owner.publicKey),
    initialChains: opts.chains ?? [local.evm],
    wallet: wallet(owner),
  })
  const group = { poolProgramAddress: local.pool.toBase58(), poolGroupAddress: r.poolGroupAddress }
  // a join needs the group's fee recipient (GroupFeeRecipientRequired)
  if (opts.feeRecipient !== false)
    await cct.setPoolGroupFeeRecipient({
      ...group,
      feeRecipient: owner.publicKey.toBase58(),
      wallet: wallet(owner),
    })
  return group
}

/**
 * Writes a chain record a driven lane can run on: dest overhead, an enabled fee, the remote pools
 * (long format) and the connection (full finality, or `finalityDepth`).
 */
export async function configureChainRecord(
  local: Local2i,
  owner: Keypair,
  group: LocalGroup,
  opts: {
    remoteChainSelector?: bigint
    remotePools: string[]
    finalityDepth?: number
    feeBps?: number
    getChain?: ChainGetter
  },
): Promise<void> {
  const cct = cctOf(local)
  const remoteChainSelector = opts.remoteChainSelector ?? local.evm
  const base = { ...group, remoteChainSelector, wallet: wallet(owner), getChain: opts.getChain }
  await cct.setPoolGroupChainPolicy({
    ...base,
    section: { recordType: 'destOverhead', destGasOverhead: 300_000, destBytesOverhead: 224 },
    detachFromPoolGroupDefault: true,
  })
  await cct.setPoolGroupChainPolicy({
    ...base,
    section: {
      recordType: 'fee',
      isEnabled: true,
      finalityFeeUSDCents: 25,
      fastFinalityFeeUSDCents: 40,
      finalityTransferFeeBps: opts.feeBps ?? 10,
      fastFinalityTransferFeeBps: opts.feeBps ?? 10,
    },
    detachFromPoolGroupDefault: true,
  })
  await cct.setPoolGroupChainPolicy({
    ...base,
    section: { recordType: 'remotePool', remotePools: opts.remotePools, poolDataFormat: 'long' },
  })
  if (opts.finalityDepth)
    await cct.setPoolGroupChainPolicy({
      ...base,
      section: { recordType: 'connection', allowedFinality: { finalityDepth: opts.finalityDepth } },
    })
}

/**
 * Opens a chain's driven lanes the way the program requires: lane mode on with the driven lanes
 * paused (`GroupLanesMustStartPaused`), materialize, then unpause through the live lane check.
 */
export async function openDrivenLanes(
  local: Local2i,
  owner: Keypair,
  group: LocalGroup,
  getChain: ChainGetter,
  opts: {
    remoteChainSelector?: bigint
    laneMode?: 'all-members' | 'subset'
    addTokens?: string[]
    /** The members to materialize. */
    tokenAddresses: string[]
  },
): Promise<void> {
  const cct = cctOf(local)
  const remoteChainSelector = opts.remoteChainSelector ?? local.evm
  const base = { ...group, remoteChainSelector, wallet: wallet(owner), getChain }
  await cct.setPoolGroupChainLanes({
    ...base,
    laneMode: opts.laneMode ?? 'all-members',
    ...(opts.addTokens && { addTokens: opts.addTokens }),
    drivenLanesPaused: true,
  })
  await cct.materializePoolGroupLanes({ ...base, tokenAddresses: opts.tokenAddresses })
  await cct.setPoolGroupChainLanes({
    ...base,
    drivenLanesPaused: false,
    acknowledgeLiveAdmission: opts.tokenAddresses.map((tokenAddress) => ({
      tokenAddress,
      remoteChainSelector,
    })),
  })
}

/** Signature of a landed write, for the evidence log. */
export const keyOf = (k: Keypair | PublicKey) =>
  k instanceof Keypair ? k.publicKey.toBase58() : k.toBase58()

/** What {@link drivenGroup} built. */
export type DrivenGroup = {
  owner: Keypair
  group: LocalGroup
  mints: string[]
  /** The EVM side of each mint's lane, in `mints` order. */
  remotes: { remoteToken: string; remotePool: string }[]
}

/**
 * A group on the local EVM lane with `members` new mints joined and their driven lanes open (the
 * harness's standard fixture): every role held by the owner, the chain record runnable.
 */
export async function drivenGroup(
  local: Local2i,
  evm: {
    getChain: ChainGetter
    addLane(o: {
      solanaMint: string
      solanaPoolProgram: string
      solanaSelector: bigint
    }): Promise<{ remoteToken: string; remotePool: string }>
  },
  opts: { members?: number; decimals?: number; finalityDepth?: number; owner?: Keypair } = {},
): Promise<DrivenGroup> {
  const cct = cctOf(local)
  const owner = opts.owner ?? (await local.funded(500))
  const group = await newGroup(local, owner, { rateLimitDecimals: opts.decimals ?? 9 })
  const mints: string[] = []
  for (let i = 0; i < (opts.members ?? 2); i++)
    mints.push(await newPoolToken(local, owner, opts.decimals ?? 9))
  const remotes: DrivenGroup['remotes'] = []
  for (const m of mints)
    remotes.push(
      await evm.addLane({
        solanaMint: m,
        solanaPoolProgram: local.pool.toBase58(),
        solanaSelector: local.chain.network.chainSelector,
      }),
    )
  await configureChainRecord(local, owner, group, {
    remotePools: [remotes[0]!.remotePool],
    ...(opts.finalityDepth && { finalityDepth: opts.finalityDepth }),
  })
  await cct.joinPoolGroup({
    ...group,
    poolGroupMembers: mints.map((tokenAddress, i) => ({
      tokenAddress,
      remoteTokens: [
        { remoteChainSelectors: [local.evm], token: remotes[i]!.remoteToken, decimals: 18 },
      ],
    })),
    wallet: wallet(owner),
  })
  await openDrivenLanes(local, owner, group, evm.getChain, { tokenAddresses: mints })
  return { owner, group, mints, remotes }
}
