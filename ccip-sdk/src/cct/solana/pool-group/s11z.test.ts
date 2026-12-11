/**
 * Review 57 recheck 1 (SDK on 2i-f, round 4):
 * - N-1: `ownUnits` maps a simulation's logs onto its instructions by program, never by count
 *   alone, and keeps the total on truncated logs, so a limit never errs low.
 * - N-3: the packer halves a chunk whose simulation, with the instructions an earlier transaction
 *   lands first (a split prelude, simulated but not sent), goes over the packet or the locks.
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  type VersionedTransaction,
  ComputeBudgetProgram,
  Keypair,
  TransactionInstruction,
} from '@solana/web3.js'

import '../../../index.ts'
import { PROGRAM, chainWith } from './fixtures.test.helpers.ts'
import {
  type PoolGroupPackItem,
  ownUnits,
  packPoolGroupTransactions,
  topLevelUnits,
} from './packer.ts'

const ix = (program = PROGRAM, accounts = 0, tag = 0) =>
  new TransactionInstruction({
    programId: program,
    keys: Array.from({ length: accounts }, () => ({
      pubkey: Keypair.generate().publicKey,
      isSigner: false,
      isWritable: true,
    })),
    data: Buffer.from([tag]),
  })
/** One top-level instruction's logs: invoke, optionally its `consumed` line, success. */
const run = (program: string, units?: number) => [
  `Program ${program} invoke [1]`,
  ...(units === undefined ? [] : [`Program ${program} consumed ${units} of 1400000 compute units`]),
  `Program ${program} success`,
]
const CB = ComputeBudgetProgram.programId.toBase58()

describe('recheck 1 N-1: ownUnits maps logs by program, keeps the total when unsure', () => {
  const other = Keypair.generate().publicKey
  const X = ix(other)
  const r1 = ix(PROGRAM, 0, 1)
  const Y = ix(other, 0, 2)
  const r2 = ix(PROGRAM, 0, 3)

  it('a prepended compute-budget instruction (the Squads simulation) is skipped: the own CU', () => {
    const logs = [...run(CB), ...run(other.toBase58(), 100_000), ...run(PROGRAM.toBase58(), 30_000)]
    const units = ownUnits(
      { unitsConsumed: 130_150, logs },
      [X, r1],
      [{ instructions: [r1], simulateAfter: [X] }],
    )
    assert.equal(units, 30_150)
  })

  it('truncated logs keep the total', () => {
    const logs = [
      ...run(other.toBase58(), 100_000),
      ...run(PROGRAM.toBase58(), 30_000),
      'Log truncated',
    ]
    assert.equal(
      ownUnits(
        { unitsConsumed: 130_000, logs },
        [X, r1],
        [{ instructions: [r1], simulateAfter: [X] }],
      ),
      130_000,
    )
  })

  it('[X, r1, Y, r2] shifted by a prepended limit and a lost last invoke: the counts match, the programs do not, the total is kept', () => {
    // the simulated transaction: (limit), X, r1, Y, r2; its logs lost r2's invoke, so their count
    // equals the 4 instructions while every entry is shifted one place
    const logs = [
      ...run(CB),
      ...run(other.toBase58(), 10_000),
      ...run(PROGRAM.toBase58(), 200_000),
      ...run(other.toBase58(), 10_000),
    ]
    const total = 420_000
    const units = ownUnits(
      { unitsConsumed: total, logs },
      [X, r1, Y, r2],
      [
        { instructions: [r1], simulateAfter: [X] },
        { instructions: [r2], simulateAfter: [Y] },
      ],
    )
    // by count alone r1's 200k would be subtracted as Y's: 220k, below r1 + r2
    assert.equal(units, total)
  })

  it('[X, r1, Y, r2] mapped exactly: the earlier instructions only are subtracted', () => {
    const logs = [
      ...run(other.toBase58(), 10_000),
      ...run(PROGRAM.toBase58(), 200_000),
      ...run(other.toBase58(), 10_000),
      ...run(PROGRAM.toBase58(), 200_000),
    ]
    assert.equal(
      ownUnits(
        { unitsConsumed: 420_000, logs },
        [X, r1, Y, r2],
        [
          { instructions: [r1], simulateAfter: [X] },
          { instructions: [r2], simulateAfter: [Y] },
        ],
      ),
      400_000,
    )
  })

  it('recheck 2 R2-2: a "Program log: failed …" line inside an instruction does not end it', () => {
    // r1 logs a message starting with "failed" from inside its inner call: the depth must not drop,
    // or the inner `consumed` line would be read as r1's own
    const logs = [
      ...run(other.toBase58(), 100_000),
      `Program ${PROGRAM.toBase58()} invoke [1]`,
      `Program ${other.toBase58()} invoke [2]`,
      'Program log: failed to find the optional account, skipping',
      `Program ${other.toBase58()} consumed 7000 of 1300000 compute units`,
      `Program ${other.toBase58()} success`,
      `Program ${PROGRAM.toBase58()} consumed 30000 of 1300000 compute units`,
      `Program ${PROGRAM.toBase58()} success`,
    ]
    assert.deepEqual(topLevelUnits(logs), [
      { program: other.toBase58(), units: 100_000 },
      { program: PROGRAM.toBase58(), units: 30_000 },
    ])
    assert.equal(
      ownUnits(
        { unitsConsumed: 130_000, logs },
        [X, r1],
        [{ instructions: [r1], simulateAfter: [X] }],
      ),
      30_000,
    )
  })

  it('a program that differs at any position keeps the total', () => {
    const logs = [...run(PROGRAM.toBase58(), 100_000), ...run(PROGRAM.toBase58(), 30_000)]
    assert.equal(
      ownUnits(
        { unitsConsumed: 130_000, logs },
        [X, r1],
        [{ instructions: [r1], simulateAfter: [X] }],
      ),
      130_000,
    )
  })
})

describe('recheck 1 N-3: a split prelude that tips the simulation over the packet halves the chunk', () => {
  /** A chain whose simulations succeed (the SDK refuses a v0 transaction over the packet itself). */
  function chainOf() {
    const sims: number[] = []
    const chain = chainWith(new Map(), {
      features: 'none',
      simulate: async (tx: VersionedTransaction) => {
        sims.push(tx.serialize().length)
        return {
          context: { slot: 1 },
          value: { err: null, logs: [], unitsConsumed: 10_000, returnData: null },
        }
      },
    })
    Object.assign(chain.connection, { getSlot: async () => 100 })
    return { chain, sims }
  }

  it('two items that fit as sent, whose moved preludes do not fit with them: two transactions (b5c1583e: refused at planning)', async () => {
    // each item: 15 accounts (~480 B); each moved prelude: 6 more accounts (~190 B), simulated
    // before it but sent in an earlier transaction. Sent together the two items fit 1,232 B;
    // simulated with both preludes they do not
    const item = (): PoolGroupPackItem => ({
      tokenAddresses: [Keypair.generate().publicKey.toBase58()],
      instructions: [ix(PROGRAM, 15)],
      simulateAfter: [ix(Keypair.generate().publicKey, 6)],
    })
    const { chain, sims } = chainOf()
    const payer = Keypair.generate().publicKey
    const { transactions } = await packPoolGroupTransactions({
      operation: 'test',
      chain,
      payer,
      items: [item(), item()],
      budget: { computeUnitPrice: 0 },
    })
    assert.equal(transactions.length, 2)
    assert.ok(sims.length >= 2 && sims.every((b) => b <= 1_232))
  })
})
