/**
 * Without `cct/solana` registered, core warns on the `getTokenPoolRemotes` path too, for a
 * group-driven lane (review M1, M2). Its own process: nothing registers a resolver here.
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import '../../../index.ts'
import { solanaPoolGroupResolver } from '../../../solana/pool-group-hook.ts'
import { LANE_DRIVEN_MARKER } from './accounts.ts'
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

describe('core warns on a pool-group lane read without cct/solana: the remotes path', () => {
  it('a group-driven lane read by getTokenPoolRemotes warns once', async () => {
    assert.equal(solanaPoolGroupResolver(), undefined)
    const warnings: string[] = []
    const chain = chainWith(
      lane({
        cc: chainConfigData(LANE_DRIVEN_MARKER),
        v2: chainConfigV2Data({ group: GROUP, driven: true }),
        extra: [[GCP, groupChainData({ laneMode: 'allMembers' })]],
      }),
    )
    Object.assign(chain, {
      logger: {
        debug() {},
        info() {},
        error() {},
        warn: (...args: unknown[]) => void warnings.push(args.map(String).join(' ')),
      },
    })
    await chain.getTokenPoolRemotes(STATE.toBase58(), SEPOLIA)
    assert.equal(warnings.filter((w) => /may be a pool-group lane/.test(w)).length, 1)
  })
})
