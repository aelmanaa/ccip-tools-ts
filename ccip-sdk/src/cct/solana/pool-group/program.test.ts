import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  type Connection,
  type PublicKey,
  type VersionedTransaction,
  Keypair,
} from '@solana/web3.js'

import { networkInfo } from '../../../networks.ts'
import { sighash } from '../../../solana/coder.ts'
import { SolanaChain } from '../../../solana/index.ts'
import { CCTOperationUnsupportedError } from '../../errors.ts'
import { getPoolGroupProgramFeatures } from './program.ts'

const PROBES = {
  groups: sighash('global', 'observe_group'),
  hooks: sighash('global', 'create_allowlist'),
  drivenLanes: sighash('global', 'materialize_group_lanes'),
  drivenLanesV2Layout: sighash('global', 'close_group_lanes'),
  roles: sighash('global', 'observe_group_role'),
  parity2h: sighash('global', 'bind_group_member'),
  parity2i: sighash('global', 'set_group_providers'),
  parity2iB1: sighash('global', 'assign_member_policies'),
  parity2iB2: sighash('global', 'group_fence'),
  parity2iB3a: sighash('global', 'sync_member_ccvs'),
  parity2iD: sighash('global', 'update_member_remote_tokens'),
  parity2iG: sighash('global', 'group_exit'),
}
type Feature = keyof typeof PROBES

/** A chain whose program answers each probe with `answers[feature]` (a custom code or an error). */
function chainAnswering(
  answers: Partial<Record<Feature, unknown>>,
  slot = { value: 7n },
  opts: { transportError?: Error; variant?: number } = {},
) {
  const calls: Feature[] = []
  const connection = {
    getAccountInfo: async () => assert.fail('the program data header is read fresh'),
    // the program data header: read without the getAccountInfo memo (round 7)
    getMultipleAccountsInfo: async (keys: PublicKey[]) =>
      keys.map(() => {
        const data = Buffer.alloc(45)
        data.writeUInt32LE(opts.variant ?? 3, 0)
        data.writeBigUInt64LE(slot.value, 4)
        return { data, owner: Keypair.generate().publicKey, lamports: 1, executable: false }
      }),
    simulateTransaction: async (tx: VersionedTransaction) => {
      if (opts.transportError) throw opts.transportError
      const ixs = tx.message.compiledInstructions
      const data = Buffer.from(ixs[ixs.length - 1]!.data)
      const feature = (Object.keys(PROBES) as Feature[]).find((f) =>
        data.subarray(0, 8).equals(PROBES[f]),
      )!
      calls.push(feature)
      const answer = answers[feature] ?? 101
      const err =
        typeof answer === 'number'
          ? { InstructionError: [ixs.length - 1, { Custom: answer }] }
          : answer
      return { context: { slot: 1 }, value: { err, logs: [] } }
    },
    getSignaturesForAddress: async () => [],
  } as unknown as Connection
  const chain = new SolanaChain(connection, networkInfo('solana-devnet'), {
    apiClient: null,
    logger: { debug() {}, info() {}, warn() {}, error() {} } as unknown as Console,
  })
  return { chain, calls }
}

describe('getPoolGroupProgramFeatures', () => {
  const program = Keypair.generate().publicKey

  it('3012 = present, 101 = absent, 102 = the old close layout', async () => {
    const { chain } = chainAnswering({
      groups: 3012,
      hooks: 3012,
      drivenLanes: 3012,
      drivenLanesV2Layout: 102,
      roles: 3012,
      parity2h: 3012,
      parity2i: 3012,
    })
    assert.deepEqual(await getPoolGroupProgramFeatures(chain, program), [
      'groups',
      'hooks',
      'drivenLanes',
      'roles',
      'parity2h',
      'parity2i',
    ])
    const none = chainAnswering({})
    assert.deepEqual(await getPoolGroupProgramFeatures(none.chain, program), [])
  })

  it('2i-g: group_exit(SweepFeeClaim) answers FeeClaimRecordMissing (6221) on 2i-g, 102 on an older 2i program, 101 on 2h; 3012 fails closed', async () => {
    const all = {
      groups: 3012,
      hooks: 3012,
      drivenLanes: 3012,
      drivenLanesV2Layout: 3012,
      roles: 3012,
      parity2h: 3012,
      parity2i: 3012,
      parity2iB1: 3012,
      parity2iB2: 3012,
      parity2iB3a: 3012,
      parity2iD: 3012,
    }
    const g = chainAnswering({ ...all, parity2iG: 6221 })
    assert.ok((await getPoolGroupProgramFeatures(g.chain, program)).includes('parity2iG'))
    for (const older of [101, 102]) {
      const o = chainAnswering({ ...all, parity2iG: older })
      const f = await getPoolGroupProgramFeatures(o.chain, program)
      assert.ok(!f.includes('parity2iG') && f.includes('parity2iD'))
    }
    const odd = chainAnswering({ ...all, parity2iG: 3012 })
    await assert.rejects(getPoolGroupProgramFeatures(odd.chain, program), (err) => {
      assert.ok(err instanceof CCTOperationUnsupportedError)
      assert.match(String(err.context.reason), /neither present \(6221\) nor absent \(101 or 102\)/)
      return true
    })
  })

  it('fails closed on any other answer', async () => {
    for (const answer of [
      102,
      6000,
      'AccountNotFound',
      { InstructionError: [0, 'ProgramFailedToComplete'] },
    ]) {
      const { chain } = chainAnswering({ groups: answer })
      await assert.rejects(
        getPoolGroupProgramFeatures(chain, program),
        CCTOperationUnsupportedError,
      )
    }
  })

  it('a 2g program (61671e4) has every feature but parity2h', async () => {
    const { chain } = chainAnswering({
      groups: 3012,
      hooks: 3012,
      drivenLanes: 3012,
      drivenLanesV2Layout: 3012,
      roles: 3012,
    })
    assert.deepEqual(await getPoolGroupProgramFeatures(chain, program), [
      'groups',
      'hooks',
      'drivenLanes',
      'drivenLanesV2Layout',
      'roles',
    ])
  })

  it('every probe builds with the vendored IDL (m11); parity2h probes bind_group_member (S9 Q1), parity2i set_group_providers (S11), parity2iB1 assign_member_policies (S11 phase 2), parity2iB2 group_fence and parity2iB3a sync_member_ccvs (S11 phase 3), parity2iD update_member_remote_tokens (2i-d), parity2iG group_exit(SweepFeeClaim) (2i-g)', async () => {
    const { chain, calls } = chainAnswering({})
    await getPoolGroupProgramFeatures(chain, Keypair.generate().publicKey)
    assert.deepEqual(calls.sort(), (Object.keys(PROBES) as Feature[]).sort())
  })

  it('a decoded group proves groups without its probe', async () => {
    const { chain, calls } = chainAnswering({ groups: 'AccountNotFound', hooks: 3012 })
    assert.deepEqual(await getPoolGroupProgramFeatures(chain, program, { groupExists: true }), [
      'groups',
      'hooks',
    ])
    assert.ok(!calls.includes('groups'))
  })

  it('caches per program and last-deploy slot', async () => {
    const slot = { value: 7n }
    const { chain, calls } = chainAnswering({ groups: 3012 }, slot)
    await getPoolGroupProgramFeatures(chain, program)
    await getPoolGroupProgramFeatures(chain, program)
    // one probe per feature (groups, hooks, drivenLanes, drivenLanesV2Layout, roles, parity2h,
    // parity2i, parity2iB1, parity2iB2, parity2iB3a, parity2iD, parity2iG)
    assert.equal(calls.length, 12)
    slot.value = 8n // an upgrade in place
    await getPoolGroupProgramFeatures(chain, program)
    assert.equal(calls.length, 24)
  })

  it('rethrows transport errors instead of reading them as an answer', async () => {
    const { chain } = chainAnswering({}, undefined, {
      transportError: new Error('fetch failed: 503'),
    })
    await assert.rejects(
      getPoolGroupProgramFeatures(chain, Keypair.generate().publicKey),
      (err) => {
        assert.ok(!(err instanceof CCTOperationUnsupportedError))
        assert.match(String(err), /503/)
        return true
      },
    )
  })

  it('fails closed on program data that is not ProgramData', async () => {
    const { chain } = chainAnswering({}, undefined, { variant: 2 })
    await assert.rejects(
      getPoolGroupProgramFeatures(chain, Keypair.generate().publicKey),
      CCTOperationUnsupportedError,
    )
  })
})
