/**
 * The pool-data provider (2h group 4, G12, with the group 4 fix round's `0x01` marker) on a Surfpool
 * fork of Solana Devnet (design S9 §5.2 `provider.fork`).
 *
 * TODO(T): the fork binary of record (`burnmint_token_pool-devnet-c8169a8-s9.so`) predates the fix
 * round: its provider path has no marker and its engine swaps detach on a same-instance config. The
 * cases below run once S9e pins the final binary `T` and the rebuilt test policy engine (its
 * `RulesSettings` with the marker, erase and omit-marker modes, chainlink-ccip-solana-2h
 * `5db9e18`). Until then the SDK side is covered by the S9c units (`s9c.test.ts`: the provider send
 * codes, the M4 acknowledgement, the same-instance rule, the lock count, the UID rules, the 6157 and
 * 6158 rows).
 *
 * Run (at T): `with-private-rpcs.sh node --test src/cct/solana/pool-group/provider.fork.test.ts`
 * from `ccip-sdk` (needs `surfpool`).
 */

import { describe, it } from 'node:test'

const TODO_T = 'TODO(T): needs the fix-round program binary and the rebuilt test engine (S9e)'

describe('pool-data provider (2h group 4, Devnet fork)', () => {
  it('a provider on a named record: the send carries the data after the 0x01 marker', {
    todo: TODO_T,
  })
  it("a provider on a lane's inline hook: the same, per token", { todo: TODO_T })
  it('no return data, and a wrong first byte, fail EnginePoolDataMissing', { todo: TODO_T })
  it('return data set by another program fails EnginePoolDataInvalid', { todo: TODO_T })
  it(
    'turning the provider on is refused without acknowledgeProviderLanes (exact) or confirmProvider',
    { todo: TODO_T },
  )
  it('a UID lane and a Legacy32 lane are refused by the op before RPC and by the program at send', {
    todo: TODO_T,
  })
  it(
    'a same-instance config change (the provider bit) keeps the engine attached (detached: false)',
    {
      todo: TODO_T,
    },
  )
  it("the lock budget refuses a swap with detach at a named policy's 48-record default", {
    todo: TODO_T,
  })
})
