/**
 * Registers the pool-group lane resolver with core `SolanaChain` (a side effect of importing
 * `@chainlink/ccip-sdk/cct/solana`): from then on, the send pre-flight (`checkSendMessage`,
 * `getTokenPoolRemotes`, `getTokenPoolConfig`) reads a pool-group lane as transfers do. Core never
 * imports `cct/` (live P5-S2 regression: a utility-only bundle pulled in the CCT code).
 */

import { registerSolanaPoolGroupResolver } from '../../../solana/pool-group-hook.ts'
import { poolGroupLaneConfig, poolGroupRemoteBuckets } from './lane.ts'

registerSolanaPoolGroupResolver({
  remoteBuckets: poolGroupRemoteBuckets,
  laneConfig: poolGroupLaneConfig,
})
