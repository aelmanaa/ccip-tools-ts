/**
 * 2i release gate (note 40), items 1, 12 and 22: the stage probe across in-place upgrades on a local
 * validator. One pool program is upgraded through 2h (7b2843b) → 2i P-G (6b40498) → b1 (15f978b) →
 * b2 only (28f0667) → b3a (224494d) → the final 2i (7915cf6); at each step the SDK re-probes (the
 * cache is keyed by the last-deploy slot) and refuses the builders of a later stage before any
 * transaction.
 *
 * Inputs: `__tests__/local-2i.ts`, plus the stage binaries under `$POOL_GROUPS_2I_GATE_DIR/stages`.
 * Run: `FORK_TESTS=1 node --test src/cct/solana/pool-group/gate2i-stages.fork.test.ts`
 */

import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'

import { Keypair } from '@solana/web3.js'

import '../../../index.ts'
import { CCTOperationUnsupportedError } from '../../errors.ts'
import { type LocalGroup, cctOf, newGroup } from './__tests__/local-2i-group.ts'
import {
  type Local2i,
  GATE_DIR,
  POOL_GROUPS_2I_SO,
  hasLocal2i,
  startLocal2i,
  stopAll,
  wallet,
} from './__tests__/local-2i.ts'

const STAGE_SO = (commit: string) => join(GATE_DIR, 'stages', `burnmint_token_pool-${commit}-v1.so`)
const POOL_2H_SO = join(GATE_DIR, 'stages', 'burnmint_token_pool-7b2843b-local.so')
const ready = () =>
  hasLocal2i() &&
  [POOL_2H_SO, ...['6b40498', '15f978b', '28f0667', '224494d'].map(STAGE_SO)].every(existsSync)

/** The stage refusal (`requireStage`): the feature the write needs and the stage the program is at. */
const unsupported = (feature: string, at: string) => (e: unknown) =>
  e instanceof CCTOperationUnsupportedError &&
  e.context.feature === feature &&
  String(e.context.reason).includes(`at stage ${at}:`)

describe(
  'gate 2i: stage probes across in-place upgrades (items 1, 12, 22)',
  {
    skip: !ready(),
    timeout: 1_800_000,
  },
  () => {
    let local: Local2i
    let owner: Keypair
    let group: LocalGroup
    const features = () =>
      cctOf(local).getPoolGroupFeatures({ poolProgramAddress: local.pool.toBase58() })

    before(async () => {
      local = await startLocal2i({ poolSo: POOL_2H_SO })
      owner = await local.funded()
      // a group made on 2h: the later stages' builders are judged against it
      group = await newGroup(local, owner, { feeRecipient: false })
    })
    after(() => stopAll(local))

    it('item 1: the 2h binary has parity2h, not parity2i', async () => {
      const f = await features()
      assert.ok(f.includes('parity2h'), String(f))
      assert.ok(!f.includes('parity2i'), String(f))
    })

    it('items 1 and 12: an in-place upgrade to 6b40498 re-probes to stage 2i (no b1)', async () => {
      await local.upgradePool(STAGE_SO('6b40498'))
      const f = await features()
      assert.ok(f.includes('parity2i') && !f.includes('parity2iB1'), String(f))
    })

    it('item 12: a b1 encoding (member assignment) is refused client-side on 6b40498', async () => {
      await assert.rejects(
        cctOf(local).generateUnsignedAssignPoolGroupMemberPolicies({
          ...group,
          policyType: 'fee',
          policyId: null,
          tokenAddresses: [Keypair.generate().publicKey.toBase58()],
          payer: owner.publicKey.toBase58(),
        }),
        unsupported('parity2iB1', '2i'),
      )
    })

    it('items 12 and 22: 15f978b → 2i-b1; a b2 builder (fence) is refused', async () => {
      await local.upgradePool(STAGE_SO('15f978b'))
      const f = await features()
      assert.ok(f.includes('parity2iB1') && !f.includes('parity2iB2'), String(f))
      await assert.rejects(
        cctOf(local).generateUnsignedSetPoolGroupFence({
          ...group,
          action: 'createSync',
          payer: owner.publicKey.toBase58(),
        }),
        unsupported('parity2iB2', '2i-b1'),
      )
    })

    it('item 22: 28f0667 (b2 only) → 2i-b2; the b3a builder (member CCV sync) is refused', async () => {
      await local.upgradePool(STAGE_SO('28f0667'))
      const f = await features()
      assert.ok(f.includes('parity2iB2') && !f.includes('parity2iB3a'), String(f))
      await assert.rejects(
        cctOf(local).generateUnsignedSyncPoolGroupMemberCCVs({
          ...group,
          payer: owner.publicKey.toBase58(),
        }),
        unsupported('parity2iB3a', '2i-b2'),
      )
      // the fence builder is accepted now (the stage gate opens), and the write lands
      await cctOf(local).setPoolGroupFence({
        ...group,
        action: 'createSync',
        wallet: wallet(owner),
      })
    })

    it('item 22: 224494d → 2i-b3a; the final 9aa10b7 → 2i-d', async () => {
      await local.upgradePool(STAGE_SO('224494d'))
      assert.ok((await features()).includes('parity2iB3a'))
      await local.upgradePool(POOL_GROUPS_2I_SO)
      const f = await features()
      assert.ok(f.includes('parity2iB3a'), String(f))
      assert.ok(f.includes('parity2iD'), String(f))
      // the b3a builder passes the stage gate now (no member to sync: nothing to build)
      const built = await cctOf(local).generateUnsignedSyncPoolGroupMemberCCVs({
        ...group,
        payer: owner.publicKey.toBase58(),
      })
      assert.ok(built)
    })
  },
)
