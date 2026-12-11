/**
 * Review 53-B recheck 1, B-9 (SDK, Major): `link_lanes` / `init_group_lanes` on mints without a fee
 * vault were packed by bytes alone (`laneBatchItems` turned simulation off when a vault creation
 * preceded the lanes). On the program, 7-9 fresh lanes with 8 + 8 group lists abort out of memory
 * (6 land: note 52, fix round 1 heap table), and the packer cannot split one instruction, so the
 * whole write was refused at planning. Each chunk is now simulated with its vault creations, and
 * one that runs out of memory is split like any other lane chunk.
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  type PublicKey,
  type VersionedTransaction,
  Keypair,
  TransactionInstruction,
} from '@solana/web3.js'

import '../../../index.ts'
import { PROGRAM, chainWith } from './fixtures.test.helpers.ts'
import { laneBatchItems } from './operations/lanes.ts'
import { fittedItems } from './operations/write-common.ts'
import { simulatedInstructions } from './packer.ts'

const payer = Keypair.generate().publicKey
const parsed = { payer, authority: payer, program: PROGRAM, guardOptions: {} }
/** A stand-in for the fee vault creation (one instruction per mint, not of the pool program). */
const VAULT_PROGRAM = Keypair.generate().publicKey
/** The lanes an instruction of `build` carries: its first data byte. */
const build = async (chunk: { mint: PublicKey }[]) =>
  new TransactionInstruction({
    programId: PROGRAM,
    keys: chunk.map((l) => ({ pubkey: l.mint, isSigner: false, isWritable: true })),
    data: Buffer.from([chunk.length]),
  })
const lanes = Array.from({ length: 9 }, () => ({
  mint: Keypair.generate().publicKey,
  metas: [],
}))
const vaults = new Map(
  lanes.map((l) => [
    l.mint.toBase58(),
    new TransactionInstruction({
      programId: VAULT_PROGRAM,
      keys: [{ pubkey: l.mint, isSigner: false, isWritable: false }],
      data: Buffer.alloc(0),
    }),
  ]),
)

/**
 * A chain whose simulation aborts out of memory when one pool-program instruction carries more
 * than 6 lanes; it records, per simulation, the lanes and how many vault creations ran first.
 */
function heapCliff() {
  const sims: { lanes: number; vaultsFirst: number }[] = []
  const chain = chainWith(new Map(), {
    features: 'none',
    simulate: async (tx: VersionedTransaction) => {
      const keys = tx.message.staticAccountKeys
      const ixs = tx.message.compiledInstructions
      const at = ixs.findIndex((ix) => keys[ix.programIdIndex]!.equals(PROGRAM))
      const n = at < 0 ? 0 : ixs[at]!.data[0]!
      const vaultsFirst = ixs
        .slice(0, Math.max(at, 0))
        .filter((ix) => keys[ix.programIdIndex]!.equals(VAULT_PROGRAM)).length
      sims.push({ lanes: n, vaultsFirst })
      if (n > 6)
        return {
          context: { slot: 0 },
          value: {
            err: { InstructionError: [at, 'ProgramFailedToComplete'] },
            logs: [
              `Program ${PROGRAM.toBase58()} invoke [1]`,
              'Program log: Error: memory allocation failed, out of memory',
            ],
            unitsConsumed: 0,
            returnData: null,
          },
        }
      return {
        context: { slot: 0 },
        value: { err: null, logs: [], unitsConsumed: 50_000, returnData: null },
      }
    },
  })
  Object.assign(chain.connection, { getSlot: async () => 100 })
  return { chain, sims }
}

/** The lanes of each item, and whether each item's vault creations precede its lanes. */
const shape = (items: Awaited<ReturnType<typeof laneBatchItems>>) =>
  items.map((item) => {
    const at = item.instructions.findIndex((ix) => ix.programId.equals(PROGRAM))
    const lanesIn = item.instructions[at]!.data[0]!
    const before = item.instructions
      .slice(0, at)
      .filter((ix) => ix.programId.equals(VAULT_PROGRAM)).length
    return { lanes: lanesIn, vaultsFirst: before }
  })

describe('B-9: lane batches with fee vault creations are sized by simulation', () => {
  it('9 fresh lanes, each with its vault creation: the out-of-memory chunk is split, each part lands', async () => {
    const { chain, sims } = heapCliff()
    const items = await laneBatchItems(
      'linkPoolGroupLanes',
      chain,
      parsed,
      lanes,
      build,
      undefined,
      vaults,
    )
    // before B-9: one item of 9 lanes (bytes fit), refused at planning by the packer
    const got = shape(items)
    assert.ok(got.length >= 2, JSON.stringify(got))
    assert.equal(
      got.reduce((n, i) => n + i.lanes, 0),
      9,
    )
    for (const i of got) {
      assert.ok(i.lanes <= 6, JSON.stringify(got))
      // each item still carries its lanes' vault creations, first
      assert.equal(i.vaultsFirst, i.lanes)
    }
    // the chunk was simulated with its vault creations in front, and refused before the split
    assert.ok(sims.some((s) => s.lanes > 6 && s.vaultsFirst === s.lanes))
    assert.ok(sims.every((s) => s.vaultsFirst === s.lanes))
  })

  it('lanes whose vaults exist are sized by simulation as before', async () => {
    const { chain, sims } = heapCliff()
    const items = await laneBatchItems('linkPoolGroupLanes', chain, parsed, lanes, build, undefined)
    const got = shape(items)
    assert.ok(got.length >= 2)
    for (const i of got) assert.ok(i.lanes <= 6 && i.vaultsFirst === 0)
    assert.ok(sims.length > 0)
  })

  it('a chunk that fits the heap is simulated once and kept whole, with its vault creations', async () => {
    const { chain, sims } = heapCliff()
    const few = lanes.slice(0, 4)
    const items = await laneBatchItems(
      'linkPoolGroupLanes',
      chain,
      parsed,
      few,
      build,
      undefined,
      vaults,
    )
    assert.deepEqual(shape(items), [{ lanes: 4, vaultsFirst: 4 }])
    assert.deepEqual(sims, [{ lanes: 4, vaultsFirst: 4 }])
  })
})

/**
 * 2i-f fork run r2c (`gate2i-batch` H-2): an assignment whose lane resyncs do not fit its own
 * transaction sends them after it, and they were simulated before it landed. A lane that follows
 * the member does not change until then, so the resync's compute was under-measured and
 * `assign_lane_policies` exceeded its limit on chain. The resync items are now simulated after the
 * assignment (`landsAfter`, carried as `simulateAfter` to the packer).
 */
describe('fork r2c: lane resyncs are simulated after the assignment they follow', () => {
  const ix = (tag: number) =>
    new TransactionInstruction({ programId: PROGRAM, keys: [], data: Buffer.from([tag]) })

  it('fittedItems: every item carries `landsAfter` as simulateAfter, and its sizing simulation runs it first', async () => {
    const assignment = [ix(200)]
    const simulated: number[][] = []
    const items = await fittedItems(
      'assignPoolGroupMemberPolicies',
      chainWith(new Map()),
      parsed,
      [1, 2, 3],
      async (chunk) => ix(chunk.length),
      {
        describe: (e) => `lane ${e}`,
        landsAfter: { instructions: () => assignment, computeExtra: () => 0 },
        checks: {
          fits: async () => true,
          tooHeavy: async (sized) => {
            simulated.push(simulatedInstructions(sized).map((i) => i.data[0]!))
            // the assignment makes 3 resyncs too heavy for one call
            return sized[0]!.instructions[0]!.data[0]! > 2
          },
        },
      },
    )
    assert.deepEqual(
      items.map((i) => i.instructions.map((x) => x.data[0])),
      [[2], [1]],
    )
    for (const i of items) assert.deepEqual(i.simulateAfter, assignment)
    assert.deepEqual(simulated, [
      [200, 3],
      [200, 2],
      [200, 1],
    ])
  })

  it('simulatedInstructions: an instruction runs once (sent in the transaction, or named twice)', () => {
    const a = ix(1)
    const r1 = ix(2)
    const r2 = ix(3)
    // the assignment and its resyncs packed into one transaction: the assignment runs once, first
    assert.deepEqual(
      simulatedInstructions([
        { instructions: [a] },
        { instructions: [r1], simulateAfter: [a] },
        { instructions: [r2], simulateAfter: [a] },
      ]).map((i) => i.data[0]),
      [1, 2, 3],
    )
    // two resync items without the assignment: it runs once, before the first
    assert.deepEqual(
      simulatedInstructions([
        { instructions: [r1], simulateAfter: [a] },
        { instructions: [r2], simulateAfter: [a] },
      ]).map((i) => i.data[0]),
      [1, 2, 3],
    )
  })
})
