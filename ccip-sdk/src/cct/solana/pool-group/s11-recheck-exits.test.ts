/**
 * Recheck S11 fr1 (independent): the leave (closePoolGroupMembers) under a group pause, at op
 * level, on 2i with a matured notice, on 2i without one, and on 2h.
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { type VersionedTransaction, Keypair, PublicKey, SYSVAR_CLOCK_PUBKEY } from '@solana/web3.js'

import '../../../all-chains.ts'
import { CCTParamsInvalidError } from '../../errors.ts'
import { poolGroupPdas, poolGroupsCoder } from './accounts.ts'
import { GROUP_EXIT_NOTICE_DISCRIMINATOR } from './exits.ts'
import {
  type Accounts,
  GCP,
  GROUP,
  MINT,
  NOW,
  PROGRAM,
  SEPOLIA,
  STATE,
  account,
  bn,
  chainWith,
  clockData,
  disc,
  encodeType,
  groupChainData,
} from './fixtures.test.helpers.ts'
import { POOL_GROUP_MEMBERSHIP_OPERATIONS } from './operations/membership.ts'

const OWNER = Keypair.generate().publicKey
const POOL_OWNER = Keypair.generate().publicKey
const NOTICE_PAYER = Keypair.generate().publicKey
const SYSVAR_OWNER = new PublicKey('Sysvar1111111111111111111111111111111111111')
const u32 = (n: number) => {
  const b = Buffer.alloc(4)
  b.writeUInt32LE(n)
  return b
}

const member = () =>
  Buffer.concat([
    disc('GroupMember'),
    Buffer.from([1, 255]),
    GROUP.toBuffer(),
    MINT.toBuffer(),
    u32(0),
    u32(0),
    POOL_OWNER.toBuffer(),
    u32(0),
    u32(0),
  ])
const state = () =>
  account(
    'State',
    encodeType('State', (v) => {
      v.version = 1
      Object.assign(v.config as object, { mint: MINT, decimals: 9, owner: POOL_OWNER })
    }),
  )
const notice = (filedAt: bigint) =>
  Buffer.concat([
    GROUP_EXIT_NOTICE_DISCRIMINATOR,
    poolGroupsCoder.types.encode('GroupExitNotice', {
      version: 1,
      bump: 254,
      group: GROUP,
      mint: MINT,
      rentPayer: NOTICE_PAYER,
      filedAt: bn(filedAt),
      reserved: Array.from({ length: 16 }, () => 0),
    }),
  ])

function accounts(opts: { filedAt?: bigint }): Accounts {
  const group = account(
    'Group',
    encodeType('Group', (v) => {
      Object.assign(v, {
        version: 3,
        owner: OWNER,
        maxBpsFee: 1000,
        chainSelectors: [bn(SEPOLIA)],
        paused: true,
      })
    }),
  )
  const a: Accounts = new Map([
    [GROUP.toBase58(), { data: group, owner: PROGRAM }],
    [GCP.toBase58(), { data: groupChainData({ groupPaused: true }), owner: PROGRAM }],
    [SYSVAR_CLOCK_PUBKEY.toBase58(), { data: clockData(), owner: SYSVAR_OWNER }],
    [poolGroupPdas.groupMember(PROGRAM, MINT).toBase58(), { data: member(), owner: PROGRAM }],
    [STATE.toBase58(), { data: state(), owner: PROGRAM }],
  ])
  if (opts.filedAt !== undefined)
    a.set(poolGroupPdas.exitNotice(PROGRAM, GROUP, MINT).toBase58(), {
      data: notice(opts.filedAt),
      owner: PROGRAM,
    })
  return a
}

const DELAYS_IX = Buffer.from(
  (poolGroupsCoder.instruction.encode('getGovernanceDelays', {}) as Buffer).subarray(0, 8),
)
const delays = poolGroupsCoder.types.encode('GovernanceDelays', {
  ownerExitDelay: bn(7 * 86400),
  ownerExitWindow: bn(7 * 86400),
  leftSlotReleaseDelay: bn(7 * 86400),
  testBuild: false,
})

const chainOf = (a: Accounts, features: 'all' | '2i') => {
  const chain = chainWith(a, {
    features,
    getProgramAccounts: async () => [],
    simulate: async (tx: VersionedTransaction) => {
      const msg = tx.message
      const isView = msg.compiledInstructions.some((ix) =>
        Buffer.from(ix.data).subarray(0, 8).equals(DELAYS_IX),
      )
      return {
        context: { slot: 0 },
        value: {
          err: null,
          logs: isView
            ? [
                `Program ${PROGRAM.toBase58()} invoke [1]`,
                `Program return: ${PROGRAM.toBase58()} ${delays.toString('base64')}`,
                `Program ${PROGRAM.toBase58()} success`,
              ]
            : [],
          unitsConsumed: 20_000,
          returnData: null,
        },
      }
    },
  })
  Object.assign(chain.connection, { getSlot: async () => 100 })
  return chain
}

const params = {
  poolProgramAddress: PROGRAM.toBase58(),
  poolGroupAddress: GROUP.toBase58(),
  payer: POOL_OWNER.toBase58(),
  tokenAddresses: [MINT.toBase58()],
  budget: { computeUnitPrice: 0 },
}
const op = POOL_GROUP_MEMBERSHIP_OPERATIONS.closePoolGroupMembers
const DAY = 86400n

describe('recheck S11 fr1: the leave under a group pause (A M4, op level)', () => {
  it('2i, matured notice: passes, the (notice w, payer w) pair right after the wallet', async () => {
    const result = await op.generate(chainOf(accounts({ filedAt: NOW - 8n * DAY }), '2i'), params)
    const ix = result.transactions
      .flatMap((t) => t.instructions)
      .find((i) => i.programId.equals(PROGRAM))!
    const n = poolGroupPdas.exitNotice(PROGRAM, GROUP, MINT)
    // 7 named accounts, the wallet, then the pair, then the member
    assert.equal(ix.keys[8]!.pubkey.toBase58(), n.toBase58())
    assert.equal(ix.keys[8]!.isWritable, true)
    assert.equal(ix.keys[9]!.pubkey.toBase58(), NOTICE_PAYER.toBase58())
    assert.equal(ix.keys[9]!.isWritable, true)
    assert.equal(
      ix.keys[10]!.pubkey.toBase58(),
      poolGroupPdas.groupMember(PROGRAM, MINT).toBase58(),
    )
  })

  it('2i, immature notice: ExitNoticeNotMatured; no notice: MemberPausedByGroup', async () => {
    await assert.rejects(
      op.generate(chainOf(accounts({ filedAt: NOW - DAY }), '2i'), params),
      (e: unknown) => e instanceof CCTParamsInvalidError && /ExitNoticeNotMatured/.test(e.message),
    )
    await assert.rejects(
      op.generate(chainOf(accounts({}), '2i'), params),
      (e: unknown) => e instanceof CCTParamsInvalidError && /MemberPausedByGroup/.test(e.message),
    )
  })

  it('2h: refused even with a notice account present (no notice exists on 2h)', async () => {
    await assert.rejects(
      op.generate(chainOf(accounts({ filedAt: NOW - 8n * DAY }), 'all'), params),
      (e: unknown) => e instanceof CCTParamsInvalidError && /MemberPausedByGroup/.test(e.message),
    )
  })
})

describe('recheck S11 fr1: the leave with a notice re-checks', () => {
  it('generate then recheck: ok, nothing changed', async () => {
    const chain = chainOf(accounts({ filedAt: NOW - 8n * DAY }), '2i')
    const result = await op.generate(chain, params)
    assert.ok(result.snapshot)
    const check = await op.recheck(
      chain,
      { program: PROGRAM, group: GROUP },
      result.snapshot,
      result.transactions,
    )
    assert.deepEqual(check.changed, [])
    assert.equal(check.ok, true)
  })
})
