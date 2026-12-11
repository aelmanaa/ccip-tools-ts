/**
 * Program 2i-f (chainlink-ccip-solana `60c84d3`, note `52-implementation-2i-f.md`): the heap the
 * deferred shrink refunds take in `sync_member_ccvs`.
 *
 * `bmg/mint_ccvs.rs:138-146`: the first `require_heap` reserves `DEFERRED_REFUND_HEAP` (32 B,
 * `base_token_pool::helpers:226`) per member request on top of the records and `HEAP_RESERVE`,
 * and `DeferredRefunds::with_capacity(members)` then allocates one 32-B entry per member after
 * the records' decode. The SDK's model (`memberCcvHeapFits`) and the writer model of the tests
 * (`modelInstructionHeap`) charge both.
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { type MSched, modelInstructionHeap } from './__tests__/merge-2ie.ts'
import { DEFERRED_REFUND_HEAP, memberCcvHeapFits } from './operations/member-ccvs.ts'

/** A member with no section, no lane and no eviction: only the fixed charges. */
const bare = { lanes: 0, bodyLength: 0, entries: 0, sets: 0 }
/** 19 small records (1,052 B decoded each; 1,152 B each at the first check). */
const small = Array.from({ length: 19 }, () => 1_052)

describe('2i-f: the deferred refunds in the member CCV sync heap model', () => {
  it('DEFERRED_REFUND_HEAP is the program constant (32 B per member)', () => {
    assert.equal(DEFERRED_REFUND_HEAP, 32)
  })

  it('the first check reserves 32 B per member: 19 records fit at 24,992 B free, not at 24,991', () => {
    // free = 26,678 - 622 (measured slack) - sourceHeap; need = 1,152·19 + 32 + 3,072 = 24,992
    const need = 1_152 * 19 + DEFERRED_REFUND_HEAP + 3_072
    const free = 26_678 - 622
    assert.equal(memberCcvHeapFits(small, [bare], 0, free - need), true)
    assert.equal(memberCcvHeapFits(small, [bare], 0, free - need + 1), false)
    // without the 2i-f charge the second shape was admitted (24,960 B needed)
    assert.ok(free - need + 1 <= free - (1_152 * 19 + 3_072))
  })

  it('each member after the first adds its 32 B (and the per-member request and margin)', () => {
    const need2 = 1_152 * 19 + 2 * DEFERRED_REFUND_HEAP + 3_072
    const free2 = 26_678 - 622 - (40 + 128)
    assert.equal(memberCcvHeapFits(small, [bare, bare], 0, free2 - need2), true)
    assert.equal(memberCcvHeapFits(small, [bare, bare], 0, free2 - need2 + 1), false)
  })

  it('the refunds are allocated after the records: the merge check of one member sees 32 B less', () => {
    // free after the records and refunds = 26,056 - 0 - 32 = 26,024; stage 1 needs body + 1,024,
    // uses body + 256; stage 2 needs 1,024: body ≤ 26,024 - 256 - 1,024 = 24,744
    const at = 26_678 - 622 - DEFERRED_REFUND_HEAP - 256 - 1_024
    assert.equal(at, 24_744)
    assert.equal(memberCcvHeapFits([], [{ ...bare, bodyLength: at }]), true)
    assert.equal(memberCcvHeapFits([], [{ ...bare, bodyLength: at + 1 }]), false)
  })

  it('the writer model charges the same 32 B per member request', () => {
    const records: MSched[] = Array.from({ length: 19 }, () => ({ now: 'a|b', pending: null }))
    const need = 1_152 * 19 + 32 + 3_072
    const fits = modelInstructionHeap(records, need, 0, [{ evict: 0 }])
    assert.ok(!('error' in fits))
    // left: free - records' decode - the refunds' allocation
    assert.equal(fits.free, need - 19 * 1_052 - 32)
    assert.deepEqual(modelInstructionHeap(records, need - 1, 0, [{ evict: 0 }]), {
      error: 'MintCcvBatchTooLarge',
    })
  })
})
