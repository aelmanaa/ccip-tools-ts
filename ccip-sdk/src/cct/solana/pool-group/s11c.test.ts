/**
 * SDK S11 fix round 1: the 2i write ops at op level (2h refusal, wrong signer, a grant-only
 * holder, re-check with grants), the structural IDL layout of every 2h instruction, coder-encoded
 * grant and notice fixtures, the stage-aware State tail and the three paused exits.
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { Keypair, PublicKey, SYSVAR_CLOCK_PUBKEY } from '@solana/web3.js'

import '../../../all-chains.ts'
import { IDL as BM_2I } from '../../../solana/idl/pool-groups-f00a2e9/BURN_MINT_TOKEN_POOL.ts'
import { CCTOperationUnsupportedError, CCTParamsInvalidError } from '../../errors.ts'
import { IDL as BM_2H } from './__tests__/idl-2h-7b2843b/BURN_MINT_TOKEN_POOL.ts'
import { poolGroupPdas, poolGroupsCoder, stateTailForStage } from './accounts.ts'
import { GROUP_EXIT_NOTICE_DISCRIMINATOR, decodePoolGroupExitNotice } from './exits.ts'
import {
  type Accounts,
  GCP,
  GROUP,
  PROGRAM,
  SEPOLIA,
  account,
  bn,
  chainWith,
  clockData,
  encodeType,
  groupChainData,
} from './fixtures.test.helpers.ts'
import { optOutPause } from './operations/driven-lanes.ts'
import { POOL_GROUP_EXIT_OPERATIONS, readPausedExits } from './operations/group-exit.ts'
import { unlinkLanesStart } from './operations/lanes.ts'
import { leaveMembersStart } from './operations/membership.ts'
import { POOL_GROUP_PAUSE_OPERATIONS } from './operations/pauses.ts'
import { POOL_GROUP_PROVIDER_OPERATIONS } from './operations/providers.ts'
import { POOL_GROUP_RECORD_OPERATIONS } from './operations/record-entries.ts'
import { PAYER, contextOf, statusOf } from './planners/__tests__/parity-mock.ts'
import { expandGroup, parseParity } from './planners/parity-migration.ts'
import { GROUP_ROLE_GRANT_DISCRIMINATOR, decodePoolGroupRoleGrant } from './role-grants.ts'
import { roleBit } from './roles.ts'

const OWNER = Keypair.generate().publicKey
const STRANGER = Keypair.generate().publicKey
const HOLDER = Keypair.generate().publicKey
const key = (n: number) => new PublicKey(Buffer.alloc(32, n))
const SYSVAR_OWNER = new PublicKey('Sysvar1111111111111111111111111111111111111')

// ─── coder-encoded fixtures (review B M4d) ─────────────────────────────────────────────────────

/** A `GroupRoleGrant` as the program writes it: discriminator, then the IDL body. */
function grantAccount(holder: PublicKey, roles: number, group = GROUP): Buffer {
  return Buffer.concat([
    GROUP_ROLE_GRANT_DISCRIMINATOR,
    poolGroupsCoder.types.encode('GroupRoleGrant', {
      version: 1,
      bump: 255,
      group,
      holder,
      roles,
      payer: key(21),
      reserved: Array.from({ length: 16 }, () => 0),
    }),
  ])
}

/** A `GroupExitNotice` as the program writes it. */
function noticeAccount(mint: PublicKey, filedAt: bigint, group = GROUP): Buffer {
  return Buffer.concat([
    GROUP_EXIT_NOTICE_DISCRIMINATOR,
    poolGroupsCoder.types.encode('GroupExitNotice', {
      version: 1,
      bump: 254,
      group,
      mint,
      rentPayer: key(22),
      filedAt: bn(filedAt),
      reserved: Array.from({ length: 16 }, () => 0),
    }),
  ])
}

describe('S11c: decoders against coder-encoded accounts', () => {
  it('a GroupRoleGrant and a GroupExitNotice decode as the IDL coder encodes them', () => {
    const g = decodePoolGroupRoleGrant(grantAccount(HOLDER, roleBit('PAUSER_ROLE')), 'a')
    assert.ok(g)
    assert.deepEqual(
      [g.group, g.holder, g.roles, g.payer],
      [GROUP.toBase58(), HOLDER.toBase58(), roleBit('PAUSER_ROLE'), key(21).toBase58()],
    )
    const n = decodePoolGroupExitNotice(noticeAccount(key(30), 1_234n), 'n')
    assert.deepEqual(
      [n.group, n.mint, n.rentPayer, n.filedAt],
      [GROUP.toBase58(), key(30).toBase58(), key(22).toBase58(), 1_234n],
    )
  })
})

// ─── structural IDL layout (review B M4c) ──────────────────────────────────────────────────────

type IdlTypeRef = unknown
type IdlTypeDef = {
  name: string
  type:
    | { kind: 'struct'; fields: readonly { name: string; type: IdlTypeRef }[] }
    | { kind: 'enum'; variants: readonly { name: string; fields?: readonly unknown[] }[] }
}

/**
 * The wire layout of an instruction's args, flattened: structs inline, containers (option, vec,
 * array) and enums as one token holding their full nested layout.
 */
function flatten(types: readonly IdlTypeDef[], t: IdlTypeRef): string[] {
  if (typeof t === 'string') return [t]
  const o = t as Record<string, unknown>
  if ('defined' in o) {
    const def = types.find((d) => d.name === o.defined)
    assert.ok(def, `type ${String(o.defined)} not in the IDL`)
    if (def.type.kind === 'struct') return def.type.fields.flatMap((f) => flatten(types, f.type))
    return [
      `enum(${def.type.variants
        .map(
          (v) =>
            `${v.name}:${(v.fields ?? [])
              .flatMap((f) =>
                flatten(types, typeof f === 'object' && f && 'type' in f ? f.type : f),
              )
              .join(',')}`,
        )
        .join('|')})`,
    ]
  }
  if ('option' in o) return [`option(${flatten(types, o.option).join(',')})`]
  if ('coption' in o) return [`coption(${flatten(types, o.coption).join(',')})`]
  if ('vec' in o) return [`vec(${flatten(types, o.vec).join(',')})`]
  if ('array' in o) {
    const [inner, n] = o.array as [IdlTypeRef, number]
    return [`array(${flatten(types, inner).join(',')};${n})`]
  }
  assert.fail(`unknown IDL type ${JSON.stringify(t)}`)
}

/** An enum token of 2i that keeps every 2h variant, in order (new variants appended only). */
function tokenCompatible(a: string, b: string): boolean {
  if (a === b) return true
  if (!a.startsWith('enum(') || !b.startsWith('enum(')) return false
  const va = a.slice(5, -1).split('|')
  const vb = b.slice(5, -1).split('|')
  return va.every((v, i) => vb[i] === v)
}

describe('S11c: every 2h instruction keeps its wire layout as a prefix in 2i', () => {
  it('flattened arg layouts: 2h is a prefix of 2i, nested containers equal (all 109)', () => {
    const t2h: readonly IdlTypeDef[] = BM_2H.types
    const t2i: readonly IdlTypeDef[] = BM_2I.types
    let checked = 0
    for (const ix of BM_2H.instructions) {
      const other = BM_2I.instructions.find((i) => i.name === ix.name)
      assert.ok(other, `${ix.name} is gone in 2i`)
      const a = ix.args.flatMap((arg) => flatten(t2h, arg.type))
      const b = other.args.flatMap((arg) => flatten(t2i, arg.type))
      assert.ok(b.length >= a.length, `${ix.name}: 2i has fewer arg fields`)
      a.forEach((tok, i) =>
        assert.ok(
          tokenCompatible(tok, b[i]!),
          `${ix.name}: field ${i} is ${tok} on 2h, ${b[i]} on 2i`,
        ),
      )
      // the accounts 2h passes keep their places and flags
      ix.accounts.forEach((acc, i) => {
        const o = other.accounts[i] as { name: string; isMut: boolean; isSigner: boolean }
        const h = acc as { name: string; isMut: boolean; isSigner: boolean }
        assert.ok(o, `${ix.name}: account ${h.name} is gone`)
        assert.deepEqual([o.isMut, o.isSigner], [h.isMut, h.isSigner], `${ix.name}.${h.name}`)
      })
      checked++
    }
    assert.equal(checked, BM_2H.instructions.length)
    assert.equal(checked, 109)
  })

  it('the comparison catches a field inserted in the middle of a nested struct', () => {
    const types = [
      { name: 'A', type: { kind: 'struct', fields: [{ name: 'x', type: 'u8' }] } },
      {
        name: 'B',
        type: {
          kind: 'struct',
          fields: [
            { name: 'y', type: 'u16' },
            { name: 'x', type: 'u8' },
          ],
        },
      },
    ] as const satisfies readonly IdlTypeDef[]
    const a = flatten(types, { vec: { defined: 'A' } })
    const b = flatten(types, { vec: { defined: 'B' } })
    assert.ok(!tokenCompatible(a[0]!, b[0]!))
  })
})

// ─── op level: the 2i write ops (review B M4a/b, A M2) ────────────────────────────────────────

/** A version-3 group with one chain (Sepolia); 2i ext with `grants` grants when given. */
function groupAccounts(opts: { grants?: [PublicKey, number][]; paused?: boolean } = {}): Accounts {
  const grants = opts.grants ?? []
  const data = account(
    'Group',
    encodeType('Group', (v) => {
      Object.assign(v, {
        version: 3,
        owner: OWNER,
        maxBpsFee: 1000,
        chainSelectors: [bn(SEPOLIA)],
        paused: !!opts.paused,
      })
      if (grants.length)
        Object.assign(v.ext as object, { extRevision: 1, roleGrantCount: grants.length })
    }),
  )
  const accounts: Accounts = new Map([
    [GROUP.toBase58(), { data, owner: PROGRAM }],
    [GCP.toBase58(), { data: groupChainData({ groupPaused: !!opts.paused }), owner: PROGRAM }],
    [SYSVAR_CLOCK_PUBKEY.toBase58(), { data: clockData(), owner: SYSVAR_OWNER }],
  ])
  for (const [holder, roles] of grants)
    accounts.set(poolGroupPdas.roleGrant(PROGRAM, GROUP, holder).toBase58(), {
      data: grantAccount(holder, roles),
      owner: PROGRAM,
    })
  return accounts
}

const base = (payer: PublicKey) => ({
  poolProgramAddress: PROGRAM.toBase58(),
  poolGroupAddress: GROUP.toBase58(),
  payer: payer.toBase58(),
  budget: { computeUnitPrice: 0 },
})
/** A 2i chain whose simulations succeed (the packer sizes each transaction by one). */
const chain2i = (accounts: Accounts) => {
  const chain = chainWith(accounts, {
    features: '2i',
    getProgramAccounts: async () => [],
    simulate: async () => ({
      context: { slot: 0 },
      value: { err: null, logs: [], unitsConsumed: 20_000, returnData: null },
    }),
  })
  // the snapshot records the slot it read at
  Object.assign(chain.connection, { getSlot: async () => 100 })
  return chain
}
const unsupported2i = (e: unknown) =>
  e instanceof CCTOperationUnsupportedError && e.context.feature === 'parity2i'
const authorityRefused = (e: unknown) =>
  e instanceof CCTParamsInvalidError && e.context.param === 'authority'

describe('S11c: the seven 2i write ops through generate', () => {
  it('each is refused on a 2h program before any write (parity2i)', async () => {
    const chain = chainWith(groupAccounts())
    const runs: (() => Promise<unknown>)[] = [
      () =>
        POOL_GROUP_RECORD_OPERATIONS.setPoolGroupSendBudget.generate(chain, {
          ...base(OWNER),
          remoteChainSelector: SEPOLIA,
          mode: 'wide',
        }),
      () =>
        POOL_GROUP_RECORD_OPERATIONS.setPoolGroupPolicyRemotePoolEntry.generate(chain, {
          ...base(OWNER),
          remoteChainSelector: SEPOLIA,
          remotePoolAddress: '0x' + '11'.repeat(20),
          add: true,
        }),
      () =>
        POOL_GROUP_PROVIDER_OPERATIONS.setPoolGroupProviders.generate(chain, {
          ...base(OWNER),
          remoteTokenSource: { kind: 'memberUniform' },
        }),
      () =>
        POOL_GROUP_PROVIDER_OPERATIONS.provePoolGroupLaneUid.generate(chain, {
          ...base(OWNER),
          tokenAddress: key(30).toBase58(),
          remoteChainSelector: SEPOLIA,
        }),
      () =>
        POOL_GROUP_EXIT_OPERATIONS.filePoolGroupExitNotice.generate(chain, {
          ...base(OWNER),
          tokenAddress: key(30).toBase58(),
        }),
      () =>
        POOL_GROUP_EXIT_OPERATIONS.closePoolGroupExitNotice.generate(chain, {
          ...base(OWNER),
          tokenAddress: key(30).toBase58(),
        }),
      () =>
        POOL_GROUP_EXIT_OPERATIONS.releasePoolGroupLeftSlot.generate(chain, {
          ...base(OWNER),
          tokenAddress: key(30).toBase58(),
        }),
    ]
    for (const [i, run] of runs.entries()) await assert.rejects(run(), unsupported2i, String(i))
  })

  it('setPoolGroupSendBudget: a stranger is refused; a SECURITY grant-only holder passes, its grant attached', async () => {
    const params = { remoteChainSelector: SEPOLIA, mode: 'wide' as const }
    const op = POOL_GROUP_RECORD_OPERATIONS.setPoolGroupSendBudget
    await assert.rejects(
      op.generate(chain2i(groupAccounts()), { ...base(STRANGER), ...params }),
      authorityRefused,
    )
    const chain = chain2i(groupAccounts({ grants: [[HOLDER, roleBit('SECURITY_ROLE')]] }))
    const result = await op.generate(chain, { ...base(HOLDER), ...params })
    const grant = poolGroupPdas.roleGrant(PROGRAM, GROUP, HOLDER).toBase58()
    const ix = result.transactions[0]!.instructions.find((i) => i.programId.equals(PROGRAM))!
    const meta = ix.keys.find((k) => k.pubkey.toBase58() === grant)
    assert.ok(meta, 'the signer grant is attached')
    assert.equal(meta.isWritable, false)
    // the proposal re-checks with its grant: the parse strips it, the gate passes again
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

  it('the wrong signer of each owner-signed 2i op is refused', async () => {
    const chain = chain2i(groupAccounts())
    await assert.rejects(
      POOL_GROUP_PROVIDER_OPERATIONS.setPoolGroupProviders.generate(chain, {
        ...base(STRANGER),
        remoteTokenSource: { kind: 'memberUniform' },
      }),
      authorityRefused,
    )
    await assert.rejects(
      POOL_GROUP_RECORD_OPERATIONS.setPoolGroupPolicyRemotePoolEntry.generate(chain, {
        ...base(STRANGER),
        remoteChainSelector: SEPOLIA,
        remotePoolAddress: '0x' + '11'.repeat(20),
        add: true,
      }),
      authorityRefused,
    )
  })
})

// ─── a grant-only PAUSER / UNPAUSER at op level (review A M2) ─────────────────────────────────

describe('S11c: the pause ops honour a 2i role grant', () => {
  const grantMeta = (result: {
    transactions: {
      instructions: { keys: { pubkey: PublicKey; isWritable: boolean }[]; programId: PublicKey }[]
    }[]
  }) =>
    result.transactions
      .flatMap((t) => t.instructions)
      .filter((i) => i.programId.equals(PROGRAM))
      .flatMap((i) => i.keys)
      .find((k) => k.pubkey.equals(poolGroupPdas.roleGrant(PROGRAM, GROUP, HOLDER)))

  it('a PAUSER by grant only pauses the group, its grant passed; a stranger is refused', async () => {
    const op = POOL_GROUP_PAUSE_OPERATIONS.setPoolGroupPause
    const chain = chain2i(groupAccounts({ grants: [[HOLDER, roleBit('PAUSER_ROLE')]] }))
    const result = await op.generate(chain, { ...base(HOLDER), paused: true })
    const meta = grantMeta(result)
    assert.ok(meta)
    assert.equal(meta.isWritable, false)
    await assert.rejects(op.generate(chain, { ...base(STRANGER), paused: true }), authorityRefused)
  })

  it('an UNPAUSER by grant only lifts the group pause', async () => {
    const op = POOL_GROUP_PAUSE_OPERATIONS.setPoolGroupPause
    const chain = chain2i(
      groupAccounts({ grants: [[HOLDER, roleBit('UNPAUSER_ROLE')]], paused: true }),
    )
    const result = await op.generate(chain, { ...base(HOLDER), paused: false })
    assert.ok(grantMeta(result))
    // a PAUSER grant does not lift
    const pauser = chain2i(
      groupAccounts({ grants: [[HOLDER, roleBit('PAUSER_ROLE')]], paused: true }),
    )
    await assert.rejects(op.generate(pauser, { ...base(HOLDER), paused: false }), authorityRefused)
  })
})

// ─── the three paused exits (review A M4) ──────────────────────────────────────────────────────

describe('S11c: the paused exits (unlink, opt-out close, leave) on 2i', () => {
  const lane = { pausedOutbound: false, pausedInbound: false }
  const open = { groupPaused: false, pausedOutbound: false, pausedInbound: false }
  const tokenPause = (group: PublicKey) => ({
    group: group.toBase58(),
    outbound: true,
    inbound: false,
  })

  it('the opt-out close honours the group, chain and lane pauses, and on 2i the token pause (P-G m5)', () => {
    assert.equal(
      optOutPause({ ...open, groupPaused: true }, lane, null, '2h', GROUP),
      'the group pause',
    )
    assert.equal(
      optOutPause({ ...open, pausedInbound: true }, lane, null, '2i', GROUP),
      "the chain's pause",
    )
    assert.equal(
      optOutPause(open, { ...lane, pausedOutbound: true }, undefined, '2i', GROUP),
      "the lane's pause",
    )
    assert.equal(optOutPause(open, lane, tokenPause(GROUP), '2i', GROUP), 'the token pause')
    // 2h has no token-pause rule on the opt-out; another group's token pause is not this group's
    assert.equal(optOutPause(open, lane, tokenPause(GROUP), '2h', GROUP), null)
    assert.equal(optOutPause(open, lane, tokenPause(key(9)), '2i', GROUP), null)
    assert.equal(optOutPause(open, lane, null, '2i', GROUP), null)
  })

  it('the re-check parses skip the notices: unlink (read-only notices), leave ((notice, payer) pairs)', () => {
    const r = (n: number) => ({ pubkey: key(n), isWritable: false })
    const w = (n: number) => ({ pubkey: key(n), isWritable: true })
    const named = Array.from({ length: 6 }, (_, i) => r(100 + i))
    // 6 named, 1 record (w), 2 notices (read-only), then the lane's State (w)
    assert.equal(unlinkLanesStart([...named, w(1), r(2), r(3), w(4)], 1), 9)
    assert.equal(unlinkLanesStart([...named, w(1), w(4)], 1), 7)
    // 7 named + the wallet, a (notice, payer) pair, then the member (w)
    const leave = [...named, r(106), w(107), w(2), w(3), w(4)]
    assert.equal(leaveMembersStart(leave, new Set([key(2).toBase58()])), 10)
    assert.equal(leaveMembersStart(leave, new Set()), 8)
  })

  it('a 2h program reads no notice; a 2i program without notices reads no delays', async () => {
    const calls = { multi: 0 }
    const chain = chainWith(new Map(), { features: '2i', calls })
    const h = await readPausedExits(chain, '2h', PROGRAM, GROUP, [key(30)])
    assert.equal(h.is2i, false)
    assert.equal(h.notices.size, 0)
    assert.equal(calls.multi, 0)
    const i = await readPausedExits(chain, '2i', PROGRAM, GROUP, [key(30)])
    assert.equal(i.is2i, true)
    assert.equal(i.notices.size, 0)
    assert.equal(calls.multi, 1)
  })
})

// ─── the planners' fee-token cap by program stage (review B M1) ───────────────────────────────

describe('S11c: the parity planner refuses 5 fee tokens on a 2h program before any step', () => {
  const expandOn = (features: 'all' | '2i', feeTokens: string[]) => {
    const { parsed } = parseParity({
      poolProgramAddress: PROGRAM.toBase58(),
      payer: PAYER,
      feeTokens,
    })
    const ctx = { ...contextOf(), chain: chainWith(new Map(), { features }) }
    const status = statusOf()
    return expandGroup(ctx, ctx, parsed, status, status.groups[0]!)
  }
  const five = Array.from({ length: 5 }, (_, i) => key(i + 1).toBase58())

  it('2h: TooManyGroupFeeTokens; 2i: planned', async () => {
    await assert.rejects(
      expandOn('all', five),
      (e: unknown) =>
        e instanceof CCTParamsInvalidError &&
        e.context.param === 'feeTokens' &&
        /TooManyGroupFeeTokens/.test(e.message),
    )
    const planned = await expandOn('2i', five)
    assert.deepEqual(
      planned.specs.find((sp) => sp.step.name === 'setPoolGroupFeeTokens')?.step.inputs.feeTokens,
      five,
    )
  })
})

// ─── the State tail as a 2h program reads it (review B m7) ─────────────────────────────────────

describe('S11c: a suffixed State tail is invalid on 2h, a tail on 2i', () => {
  it('stateTailForStage', () => {
    const tail = {
      layout: 'group64' as const,
      group: GROUP.toBase58(),
      pausedOutbound: false,
      pausedInbound: false,
      member: true,
      left: false,
      memberIndex: 0,
      linkedLaneCount: 0,
      assignmentEpoch: 0,
      leftAt: 0n,
      suffixBytes: 1,
    }
    assert.deepEqual(stateTailForStage(tail, '2h'), { layout: 'invalid', extraBytes: 65 })
    assert.equal(stateTailForStage(tail, '2i'), tail)
    const exact = { ...tail, suffixBytes: 0 }
    assert.equal(stateTailForStage(exact, '2h'), exact)
  })
})
