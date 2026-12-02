/**
 * Core `SolanaChain` reads pool-group lanes only through the resolver `cct/solana` registers
 * (bundling regression of live P5-S2): without it a pool-group lane reads as a standard one (its own
 * `ChainConfigV2`); importing `@chainlink/ccip-sdk/cct/solana` (here its `register.ts`) makes the
 * send pre-flight read the lane's record, as transfers do. One process: the import order matters.
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import '../../../index.ts'
import {
  solanaPoolGroupResolver,
  warnUnresolvedPoolGroupLane,
} from '../../../solana/pool-group-hook.ts'
import { LANE_LINKED_MARKER } from './accounts.ts'
import {
  GCP,
  GROUP,
  SEPOLIA,
  STATE,
  chainConfigData,
  chainConfigV2Data,
  chainWith,
  groupChainData,
  lane,
} from './fixtures.test.helpers.ts'

/** A linked lane taking FEE from the group chain record (777 bps); its own ChainConfigV2 has none. */
const feeFromRecord = () =>
  chainWith(
    lane({
      cc: chainConfigData(LANE_LINKED_MARKER),
      v2: chainConfigV2Data({ group: GROUP, sources: [0, 1, 0, 0] }),
      extra: [[GCP, groupChainData({ feeBps: 777 })]],
    }),
  )
const warnings: string[] = []
const capture = <C extends { logger: unknown }>(chain: C): C =>
  Object.assign(chain, {
    logger: {
      debug() {},
      info() {},
      error() {},
      warn: (...args: unknown[]) => void warnings.push(args.map(String).join(' ')),
    },
  })
const bps = async (chain = feeFromRecord()) =>
  (await capture(chain).getTokenPoolConfig(STATE.toBase58(), { destChainSelector: SEPOLIA }))
    .tokenTransferFeeConfig?.finalityTransferFeeBps
const standard = () => chainWith(lane({ cc: chainConfigData(), v2: chainConfigV2Data() }))

describe('core reads a pool-group lane only once cct/solana registered its resolver', () => {
  it('without cct/solana: the lane reads as standard; with it: from its record', async () => {
    assert.equal(solanaPoolGroupResolver(), undefined)
    // a standard lane: no warning
    await bps(standard())
    assert.equal(warnings.length, 0)
    // a pool-group lane read as standard: one warning, once per lane
    assert.notEqual(await bps(), 777)
    await bps()
    assert.equal(warnings.length, 1)
    assert.match(warnings[0]!, /import @chainlink\/ccip-sdk\/cct\/solana for the full pre-flight/)
    await import('./register.ts')
    assert.ok(solanaPoolGroupResolver())
    assert.equal(await bps(), 777)
    // registered: no warning, even for a lane not seen before
    warnUnresolvedPoolGroupLane(
      { warn: (...args: unknown[]) => void warnings.push(args.map(String).join(' ')) },
      {
        tokenPool: 'another',
        mint: 'another',
        remoteChainSelector: 1n,
        chainConfig: chainConfigData(LANE_LINKED_MARKER),
      },
    )
    assert.equal(warnings.length, 1)
  })
})
