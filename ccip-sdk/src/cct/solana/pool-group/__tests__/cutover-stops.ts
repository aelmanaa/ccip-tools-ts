/**
 * Test helper (S9c): the live lanes a group's cutover stops through the membership rules 6 and 7,
 * read on the chain as the cutover's judge sees them (`acknowledge.stoppedLanes` is exact). The
 * 2g fixture scenarios keep hand-linked lanes of mints that never joined (scenario b): until S9d's
 * planner resolves them (bind, detach or acknowledge), the fork suites acknowledge them.
 */

import type { PublicKey } from '@solana/web3.js'

import type { SolanaChain } from '../../../../solana/index.ts'
import { isUnread } from '../lane.ts'
import { listPoolGroupLaneRequests } from '../operations/get-pool-group-lane.ts'
import { readPoolGroupLaneStates } from '../operations/lane.ts'
import { cutoverMembershipRule, laneOpenDirections } from '../remote-lane.ts'
import type { PoolGroupLaneKey } from '../types.ts'

/** The lanes of `group` that are open now and fail rule 6 or 7 once the group is cut over. */
export async function cutoverMembershipStops(
  chain: SolanaChain,
  program: PublicKey,
  group: PublicKey,
): Promise<PoolGroupLaneKey[]> {
  const requests = await listPoolGroupLaneRequests('test', chain, { program, group }, { fix: '' })
  const states = await readPoolGroupLaneStates(chain, program, requests)
  return states.flatMap((s) => {
    if (!s || isUnread(s)) return []
    const open = laneOpenDirections(s)
    if (!open || (!open.outbound && !open.inbound)) return []
    return cutoverMembershipRule(s) !== null
      ? [{ tokenAddress: s.mint.toBase58(), remoteChainSelector: s.selector }]
      : []
  })
}
