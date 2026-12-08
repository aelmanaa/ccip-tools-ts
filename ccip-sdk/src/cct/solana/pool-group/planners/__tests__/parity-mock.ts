/**
 * Test helpers (S8f, S9d): a mocked 2h pre-flight status of one group and the migration expansion
 * over it, with a planner context that has no RPC behind it.
 */

import { Keypair } from '@solana/web3.js'

import { networkInfo } from '../../../../../networks.ts'
import { GROUP, PROGRAM, SEPOLIA } from '../../fixtures.test.helpers.ts'
import type { PlannerContext } from '../context.ts'
import { expandGroup, parseParity } from '../parity-migration.ts'
import type { PoolGroupParityStatus } from '../types.ts'

const silent = { debug() {}, info() {}, warn() {}, error() {} }
export const G = GROUP.toBase58()
export const PAYER = Keypair.generate().publicKey.toBase58()
export const mint = () => Keypair.generate().publicKey.toBase58()
export const key = (tokenAddress: string) => ({ tokenAddress, remoteChainSelector: SEPOLIA })

/** A 2h status of one migrated, bound, not cut-over group with no list items. */
export function statusOf(over: Partial<PoolGroupParityStatus> = {}): PoolGroupParityStatus {
  return {
    poolProgramAddress: PROGRAM.toBase58(),
    parity2h: true,
    observedAt: 1n,
    groups: [
      {
        poolGroupAddress: G,
        version: 3,
        owner: PAYER,
        parityCutover: false,
        rateLimitDecimals: 9,
        bindingSession: null,
      },
    ],
    records: [{ poolGroupAddress: G, policyId: null, remoteChainSelector: SEPOLIA, version: 2 }],
    policies: [],
    flaggedRecords: [],
    stateLayout: [],
    // S9d: the group lists its fee tokens already (no 4b step)
    registries: [
      {
        poolGroupAddress: G,
        version: 2,
        memberCount: 0,
        boundMemberCount: 0,
        feeTokens: [PAYER],
        unlistedBillingTokens: [],
      },
    ],
    members: [],
    handLinkedLanes: [],
    mintsInTwoGroups: [],
    memberStandaloneLanes: [],
    feeVaults: [],
    subsetStops: [],
    cutoverMembershipStops: [],
    pausedOwnerExits: [],
    leftSlots: [],
    chainCapacity: [],
    ownPoolsOverflow: [],
    decimalsPerTarget: [],
    onboardingFrozen: [],
    laneTotalDrift: [],
    emptyRemotePoolRecords: [],
    overheadDrift: [],
    ftfRepair: [],
    ftfRefill: [],
    failClosedAfterMigration: [],
    failClosedRecords: [],
    legacyRecords: [],
    revisionZeroLanes: [],
    unreadableLanes: [],
    extend: null,
    blockers: [],
    ...over,
  }
}

/** A planner context with no RPC behind it (the paths tested here read none). */
export function contextOf(landed: string[] = []): PlannerContext {
  // a test double: only the fields the expansion reads
  const chain = {
    connection: {
      getProgramAccounts: () => Promise.reject(new Error('no RPC in units')),
      // the record table's GroupSync probe (review B m-9): no group of the mock has one
      getMultipleAccountsInfo: (keys: readonly unknown[]) => Promise.resolve(keys.map(() => null)),
    },
    logger: silent,
    network: networkInfo('solana-devnet'),
  } as unknown as PlannerContext['chain']
  return {
    operation: 'migratePoolGroupToParity',
    chain,
    ref: { program: PROGRAM, group: GROUP },
    payer: PAYER,
    actor: PAYER,
    landed: new Set(landed),
    runId: 'run',
    squads: false,
  }
}

export async function expand(
  status: PoolGroupParityStatus,
  params: Record<string, unknown> = {},
  landed: string[] = [],
) {
  const { parsed } = parseParity({
    poolProgramAddress: PROGRAM.toBase58(),
    payer: PAYER,
    ...params,
  })
  const ctx = contextOf(landed)
  return expandGroup(ctx, ctx, parsed, status, status.groups[0]!)
}
