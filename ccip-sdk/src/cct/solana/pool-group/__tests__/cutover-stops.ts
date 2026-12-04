/**
 * Test helper (S9c): the live lanes a group's cutover stops through the membership rules 6 and 7,
 * read on the chain as the cutover's judge sees them (`acknowledge.stoppedLanes` is exact). The
 * 2g fixture scenarios keep hand-linked lanes of mints that never joined (scenario b): until S9d's
 * planner resolves them (bind, detach or acknowledge), the fork suites acknowledge them.
 */

import type { PublicKey } from '@solana/web3.js'

import type { SolanaChain } from '../../../../solana/index.ts'
import {
  isUnread,
  laneFailsClosed,
  laneFormat,
  laneMembershipFailure,
  lanePauses,
} from '../lane.ts'
import { listPoolGroupLaneRequests } from '../operations/get-pool-group-lane.ts'
import { readPoolGroupLaneStates } from '../operations/lane.ts'
import { laneRemotePools } from '../remote-lane.ts'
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
    if (!s || isUnread(s) || !s.groupChain) return []
    // open as the judge's lane view has it (write-guard `viewOf`)
    const fails = laneFailsClosed(s)
    const format = laneFormat(s)
    if (isUnread(fails) || isUnread(format)) return []
    const pools = laneRemotePools(s, format)
    if (isUnread(pools)) return []
    const { pausedOutbound, pausedInbound } = lanePauses(s)
    const blocks = (d: 'outbound' | 'inbound') => fails.some((f) => f.directions.includes(d))
    const outbound = !pausedOutbound && !blocks('outbound')
    const inbound = !pausedInbound && !blocks('inbound') && pools.length > 0
    if (!outbound && !inbound) return []
    const after = {
      ...s,
      groupChain: { ...s.groupChain, record: { ...s.groupChain.record, parityCutover: true } },
    }
    const f = laneMembershipFailure(after)
    return f && !isUnread(f) && f.rule >= 6
      ? [{ tokenAddress: s.mint.toBase58(), remoteChainSelector: s.selector }]
      : []
  })
}
