/**
 * 2i release gate (note 40): the harness smoke. A group with two driven members on Sepolia (the
 * EVM side an anvil mock), lanes created paused, then opened through the live check, then a send
 * pre-flight and a simulated pool lock-or-burn.
 */

import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'

import type { Keypair } from '@solana/web3.js'

import '../../../index.ts'
import { type EvmRemoteMock, startEvmRemote } from './__tests__/evm-remote-mock.ts'
import {
  type LocalGroup,
  cctOf,
  configureChainRecord,
  newGroup,
  newPoolToken,
  openDrivenLanes,
} from './__tests__/local-2i-group.ts'
import { type Local2i, hasLocal2i, startLocal2i, stopAll, wallet } from './__tests__/local-2i.ts'
import { sendOutcome } from './__tests__/receive-outcome.ts'

describe('gate 2i: harness smoke', { skip: !hasLocal2i(), timeout: 900_000 }, () => {
  let local: Local2i
  let evm: EvmRemoteMock
  let owner: Keypair
  let group: LocalGroup
  const mints: string[] = []

  before(async () => {
    local = await startLocal2i()
    evm = await startEvmRemote()
    owner = await local.funded(500)
    group = await newGroup(local, owner)
    for (let i = 0; i < 2; i++) mints.push(await newPoolToken(local, owner, 9))
  })
  after(async () => {
    await stopAll(evm, local)
  })

  it('a driven lane: record, join, lanes paused, opened through the live check, send simulates ok', async () => {
    const cct = cctOf(local)
    const lanes: { remoteToken: string; remotePool: string }[] = []
    for (const m of mints)
      lanes.push(
        await evm.addLane({
          solanaMint: m,
          solanaPoolProgram: local.pool.toBase58(),
          solanaSelector: local.chain.network.chainSelector,
        }),
      )
    await configureChainRecord(local, owner, group, { remotePools: [lanes[0]!.remotePool] })
    await cct.joinPoolGroup({
      ...group,
      poolGroupMembers: mints.map((tokenAddress, i) => ({
        tokenAddress,
        remoteTokens: [
          { remoteChainSelectors: [local.evm], token: lanes[i]!.remoteToken, decimals: 18 },
        ],
      })),
      wallet: wallet(owner),
    })
    await openDrivenLanes(local, owner, group, evm.getChain, { tokenAddresses: mints })
    for (const m of mints) {
      const lane = await cct.getPoolGroupLane({
        poolProgramAddress: group.poolProgramAddress,
        tokenAddress: m,
        remoteChainSelector: local.evm,
      })
      assert.ok(lane, 'lane created')
    }
    const outcome = await sendOutcome(
      local.chain,
      local.router,
      new (await import('@solana/web3.js')).PublicKey(mints[0]!),
      local.evm,
      owner.publicKey,
    )
    assert.equal(outcome, 'ok')
  })
})
