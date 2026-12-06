import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { getAddress, makeError } from 'ethers'

import { CCIPExecTxRevertedError } from '../../../../errors/index.ts'
import type { EVMChain } from '../../../../evm/index.ts'
import { CCTParamsInvalidError, CCTTxNotConfirmedError } from '../../../errors.ts'
import { parseLandedStepIds, parseRunId } from '../../../multi-token-pool-plan-engine.ts'
import { MULTI_TOKEN_POOL_GAS_MARGIN_PERCENT } from '../write-operation.ts'
import {
  type Expansion,
  type PlannerContext,
  type StepSpec,
  bindDeploy,
  bindOp,
  specOf,
  stepId,
} from './context.ts'
import { executeFlow, generateFlow, planFlow } from './run.ts'
import { toSafeTransactions } from './safe.ts'

const SAFE = getAddress('0x' + '5a'.repeat(20))
const EOA = getAddress('0x' + 'e0'.repeat(20))
const PCM = getAddress('0x' + 'cc'.repeat(20))
const TARGET = getAddress('0x' + '7a'.repeat(20))

function context(actor = SAFE): PlannerContext {
  return {
    operation: 'testFlow',
    chain: {
      network: { name: 'ethereum-testnet-sepolia' },
      // every call measures 4M gas from its actor
      provider: { estimateGas: () => Promise.resolve(4_000_000n) },
    } as unknown as EVMChain,
    pool: getAddress('0x' + '91'.repeat(20)),
    pcm: { address: PCM, version: '2.1.0-dev' as never },
    actor,
    thresholds: {},
    landed: new Set(),
    runId: 'abcdef0123456789',
  }
}

/** A step that writes `key`, built as one call to TARGET, landing with a fixed hash. */
function writeStep(
  ctx: PlannerContext,
  name: string,
  key: string,
  opts: { actor?: string; gas?: bigint; dependsOn?: string[] } = {},
  landedLog: string[] = [],
): StepSpec<string> {
  const spec = specOf(ctx, {
    id: stepId(ctx, name),
    name,
    operation: name,
    summary: name,
    inputs: { key },
    writeSet: [key],
    guardReads: [],
    signer: { kind: 'pcm-role', on: PCM, ...(opts.actor && { address: opts.actor }) },
    ...(opts.dependsOn && { dependsOn: opts.dependsOn }),
    ...(opts.gas !== undefined && { estimate: { transactions: 1, gas: opts.gas } }),
  })
  spec.run = {
    generate: async (sender) => ({
      transaction: {
        family: 'EVM',
        transactions: [{ to: TARGET, data: '0x01', ...(sender && { from: sender }) }],
      },
      findings: [],
    }),
    execute: async () => {
      landedLog.push(spec.step.id)
      return { hashes: ['0x' + 'ab'.repeat(32)], findings: [] }
    },
  }
  return spec
}

describe('EVM planners: the runner on the shared engine', () => {
  it('parses runId and landedStepIds with the shared rules (one run spans both families)', () => {
    assert.match(parseRunId('op', undefined), /^[0-9a-f]{16}$/)
    assert.equal(parseRunId('op', 'run_1-a'), 'run_1-a')
    assert.throws(() => parseRunId('op', 'not ok!'), CCTParamsInvalidError)
    assert.deepEqual([...parseLandedStepIds('op', ['a', 'b'])], ['a', 'b'])
    assert.throws(() => parseLandedStepIds('op', [1]), CCTParamsInvalidError)
  })

  it('plans and builds the ready wave: conflicting and dependent steps wait, each built as its actor', async () => {
    const ctx = context()
    const a = writeStep(ctx, 'a', 'k1')
    const b = writeStep(ctx, 'b', 'k1') // conflicts with a
    const c = writeStep(ctx, 'c', 'k2', { dependsOn: [a.step.id] })
    const d = writeStep(ctx, 'd', 'k3', { actor: EOA })
    const expand = async (): Promise<Expansion<string>> => ({
      specs: [a, b, c, d],
      findings: [],
      observedAt: 7n,
    })
    const plan = await planFlow(ctx, expand, {})
    assert.equal(plan.steps.length, 4)
    assert.equal(plan.runId, 'abcdef0123456789')
    const built = await generateFlow(ctx, expand, {})
    assert.deepEqual(
      built.ready.map((r) => [r.step.name, r.transaction.transactions[0]!.from]),
      [
        ['a', SAFE],
        ['d', EOA],
      ],
    )
    // maxReadySteps caps the wave and reports the rest
    const one = await generateFlow(ctx, expand, { maxReadySteps: 1 })
    assert.deepEqual([one.ready.length, one.moreReady], [1, 1])
  })

  it('P6-E1: each unsigned call carries max(step, fresh estimate) x the MTTP margin; a builder limit is kept; a failed estimate leaves it unset', async () => {
    const ctx = context()
    const fresh = writeStep(ctx, 'fresh', 'k1')
    const prior = writeStep(ctx, 'prior', 'k2', { gas: 5_000_000n })
    const fixed = writeStep(ctx, 'fixed', 'k3')
    fixed.run = {
      ...fixed.run!,
      generate: async () => ({
        transaction: {
          family: 'EVM',
          transactions: [{ to: TARGET, data: '0x01', gasLimit: 123n }],
        },
        findings: [],
      }),
    }
    const built = await generateFlow(
      ctx,
      async () => ({ specs: [fresh, prior, fixed], findings: [], observedAt: 1n }),
      {},
    )
    const limit = (name: string) =>
      built.ready.find((r) => r.step.name === name)!.transaction.transactions[0]!.gasLimit
    assert.equal(limit('fresh'), (4_000_000n * MULTI_TOKEN_POOL_GAS_MARGIN_PERCENT) / 100n)
    assert.equal(limit('prior'), (5_000_000n * MULTI_TOKEN_POOL_GAS_MARGIN_PERCENT) / 100n)
    assert.equal(limit('fixed'), 123n)
    // the estimate reverts: no limit, so the wallet's send surfaces the revert
    const reverting = context()
    ;(reverting.chain.provider as unknown as { estimateGas: () => Promise<bigint> }).estimateGas =
      () => Promise.reject(makeError('execution reverted', 'CALL_EXCEPTION'))
    const step = writeStep(reverting, 'reverts', 'k4')
    const r = await generateFlow(
      reverting,
      async () => ({ specs: [step], findings: [], observedAt: 1n }),
      {},
    )
    assert.equal(r.ready[0]!.transaction.transactions[0]!.gasLimit, undefined)
  })

  it('runs the signed loop for the wallet, holding another actor’s steps with an actor block', async () => {
    const ctx = context(EOA)
    const log: string[] = []
    let specs: StepSpec<string>[] | undefined
    const expand = async (): Promise<Expansion<string>> => {
      specs ??= [
        writeStep(ctx, 'mine', 'k1', {}, log),
        writeStep(ctx, 'theirs', 'k2', { actor: SAFE }, log),
      ]
      return { specs: specs.filter((s) => !log.includes(s.step.id)), findings: [], observedAt: 1n }
    }
    const wallet = { getAddress: async () => EOA }
    const result = await executeFlow(ctx, expand, {}, wallet)
    assert.deepEqual(
      result.steps.map((s) => s.name),
      ['mine'],
    )
    assert.ok(ctx.landed.has(stepId(ctx, 'mine')))
    assert.equal(result.blockedBy?.actor?.address, SAFE)
    await assert.rejects(executeFlow(ctx, expand, {}, {}), /wallet/i)
  })

  it('M2: a step whose transaction reverted is never reported as pending', async () => {
    const ctx = context(EOA)
    const a = writeStep(ctx, 'a', 'k1')
    a.run!.execute = async () => {
      throw new CCIPExecTxRevertedError('0x' + 'd4'.repeat(32))
    }
    const expand = async (): Promise<Expansion<string>> => ({
      specs: [a],
      findings: [],
      observedAt: 1n,
    })
    await assert.rejects(
      executeFlow(ctx, expand, {}, { getAddress: async () => EOA }),
      (e: unknown) => {
        assert.ok(e instanceof CCIPExecTxRevertedError)
        assert.equal(e.context.pendingStepId, a.step.id)
        assert.equal(e.context.pendingTxHash, undefined)
        return true
      },
    )
  })

  it('a step not confirmed in time ends the run with what to resume from; each step gets the confirm timeout', async () => {
    const ctx = context(EOA)
    const log: string[] = []
    const seen: (number | undefined)[] = []
    const H1 = '0x' + 'a1'.repeat(32)
    const H2 = '0x' + 'b2'.repeat(32)
    const a = writeStep(ctx, 'a', 'k1', {}, log)
    const b = writeStep(ctx, 'b', 'k2', { dependsOn: [a.step.id] }, log)
    a.run!.execute = async (_w, opts) => {
      seen.push(opts?.confirmTimeoutMs)
      log.push(a.step.id)
      return { hashes: [H1], findings: [] }
    }
    b.run!.execute = async (_w, opts) => {
      seen.push(opts?.confirmTimeoutMs)
      throw new CCTTxNotConfirmedError('b', H2)
    }
    const expand = async (): Promise<Expansion<string>> => ({
      specs: [a, b].filter((s) => !log.includes(s.step.id)),
      findings: [],
      observedAt: 1n,
    })
    const wallet = { getAddress: async () => EOA }
    // an earlier call of this run landed another step: its hash stays in the map (M1)
    const H0 = '0x' + 'c3'.repeat(32)
    ctx.landedTx = new Map([['earlier/step', H0]])
    await assert.rejects(
      executeFlow(ctx, expand, { confirmTimeoutMs: 300_000 }, wallet),
      (e: unknown) => {
        assert.ok(e instanceof CCTTxNotConfirmedError && e.isTransient)
        assert.equal(e.context.runId, ctx.runId)
        assert.deepEqual(e.context.landedTxHashes, { 'earlier/step': H0, [a.step.id]: H1 })
        assert.equal(e.context.pendingStepId, b.step.id)
        assert.equal(e.context.pendingTxHash, H2)
        return true
      },
    )
    assert.deepEqual(seen, [300_000, 300_000])
  })
})

describe('toSafeTransactions', () => {
  const ctx = context()
  const built = async (specs: StepSpec<string>[]) =>
    (await generateFlow(ctx, async () => ({ specs, findings: [], observedAt: 1n }), {})).ready

  it('packs the Safe’s steps into MultiSend batches under the gas cap, and lists other actors', async () => {
    const ready = await built([
      writeStep(ctx, 'a', 'k1', { gas: 4_000_000n }),
      writeStep(ctx, 'b', 'k2', { gas: 4_000_000n }),
      writeStep(ctx, 'c', 'k3', { gas: 4_000_000n }),
      writeStep(ctx, 'd', 'k4', { actor: EOA }),
    ])
    const { batches, otherActorSteps } = toSafeTransactions({ ready, safe: SAFE })
    assert.deepEqual(
      batches.map((b) => [b.stepIds.length, b.gas, b.calls[0]!.operation]),
      // each batch: the calls (4M each), 5k MultiSend dispatch per call, 100k Safe execution
      [
        [2, 8_110_000n, 0],
        [1, 4_105_000n, 0],
      ],
    )
    assert.deepEqual(otherActorSteps, [{ address: EOA, stepIds: [stepId(ctx, 'd')] }])
  })

  it('PX-E1: never sizes a batch with a guessed limit: a call with no gasLimit and no step estimate is refused', async () => {
    const [ready] = await built([writeStep(ctx, 'a', 'k1')])
    const bare = {
      ...ready!,
      step: { ...ready!.step, estimate: undefined },
      transaction: {
        ...ready!.transaction,
        transactions: ready!.transaction.transactions.map(({ gasLimit: _, ...tx }) => tx),
      },
    }
    assert.throws(
      () => toSafeTransactions({ ready: [bare], safe: SAFE }),
      (e: unknown) =>
        e instanceof CCTParamsInvalidError &&
        /has no gasLimit and the step no estimate.*sender set to the Safe/.test(
          String(e.context.reason),
        ),
    )
    // a call's own limit sizes it
    const limited = {
      ...bare,
      transaction: {
        ...bare.transaction,
        transactions: bare.transaction.transactions.map((tx) => ({ ...tx, gasLimit: 300_000n })),
      },
    }
    assert.equal(toSafeTransactions({ ready: [limited], safe: SAFE }).batches[0]!.gas, 405_000n)
  })

  it('refuses a deploy step: a CREATE belongs to the deployer, never a Safe batch', async () => {
    const [ready] = await built([writeStep(ctx, 'a', 'k1')])
    ready!.transaction.transactions[0]!.to = undefined
    assert.throws(
      () => toSafeTransactions({ ready: [ready!], safe: SAFE }),
      (e: unknown) =>
        e instanceof CCTParamsInvalidError && /deploys a contract/.test(String(e.context.reason)),
    )
  })

  it('packs by the gas each call measured from its actor at build time, and caps calldata bytes (M2)', async () => {
    // the expansion guessed 1 gas each; the build measured 4M each: the measurement decides
    const ready = await built([
      writeStep(ctx, 'a', 'k1', { gas: 1n }),
      writeStep(ctx, 'b', 'k2', { gas: 1n }),
      writeStep(ctx, 'c', 'k3', { gas: 1n }),
    ])
    assert.deepEqual(
      ready.map((r) => r.step.estimate?.gas),
      [4_000_000n, 4_000_000n, 4_000_000n],
    )
    assert.deepEqual(
      toSafeTransactions({ ready, safe: SAFE }).batches.map((b) => b.stepIds.length),
      [2, 1],
    )
    // each call packs as 85 bytes + 1 byte of data: a cap of 100 bytes holds one per batch
    assert.deepEqual(
      toSafeTransactions({
        ready,
        safe: SAFE,
        maxGasPerBatch: 10n ** 18n,
        maxBytesPerBatch: 100,
      }).batches.map((b) => b.stepIds.length),
      [1, 1, 1],
    )
  })

  it('signs a batch with 1.2x its estimate, never the estimate; the Safe overhead is a parameter', async () => {
    const ready = await built([writeStep(ctx, 'a', 'k1')])
    const [b] = toSafeTransactions({ ready, safe: SAFE }).batches
    assert.equal(b!.gasLimit, (b!.gas * 120n) / 100n)
    const [many] = toSafeTransactions({ ready, safe: SAFE, batchOverheadGas: 400_000n }).batches
    assert.equal(many!.gas - b!.gas, 300_000n)
  })
})

describe('step binders forward the run options to the op (confirm-timeout review M5)', () => {
  const chain = {} as EVMChain
  const recorder = () => {
    const seen: Record<string, unknown>[] = []
    const op = {
      generate: async () => ({ family: 'EVM', transactions: [] }) as never,
      execute: async (_c: EVMChain, params: Record<string, unknown>) => {
        seen.push(params)
        return {
          hash: '0x' + 'e5'.repeat(32),
          contractAddress: '0x' + '11'.repeat(20),
          verification: { contract: 'C', encodedConstructorArgs: '0x' },
        }
      },
    }
    return { seen, op }
  }

  it('bindOp passes confirmTimeoutMs with the params and the wallet', async () => {
    const { seen, op } = recorder()
    await bindOp(chain, op, { poolAddress: 'p' } as never).execute('w' as never, {
      confirmTimeoutMs: 123_000,
    })
    assert.equal(seen[0]!.confirmTimeoutMs, 123_000)
    assert.equal(seen[0]!.poolAddress, 'p')
    assert.equal(seen[0]!.wallet, 'w')
  })

  it('bindDeploy passes confirmTimeoutMs with the params and the wallet', async () => {
    const { seen, op } = recorder()
    await bindDeploy(chain, op, { name: 'n' } as never, 'pool').execute('w' as never, {
      confirmTimeoutMs: 456_000,
    })
    assert.equal(seen[0]!.confirmTimeoutMs, 456_000)
    assert.equal(seen[0]!.name, 'n')
    assert.equal(seen[0]!.wallet, 'w')
  })
})

describe('a step refused on a defaulted actor names actors as the remedy (PX-O2)', () => {
  const refuse = (spec: StepSpec<string>) => {
    spec.run!.generate = () =>
      Promise.reject(
        new CCTParamsInvalidError(
          'grantMintAndBurnRoles',
          'sender',
          'must hold the mint-role admin',
        ),
      )
    return spec
  }
  const expand = (spec: StepSpec<string>) => async (): Promise<Expansion<string>> => ({
    specs: [spec],
    findings: [],
    observedAt: 1n,
  })

  it('a signer that defaulted to sender: the refusal says to name it in actors', async () => {
    const ctx = context()
    await assert.rejects(
      generateFlow(ctx, expand(refuse(writeStep(ctx, 'grant', 'k'))), {}),
      (e: unknown) => {
        assert.ok(e instanceof CCTParamsInvalidError)
        assert.equal(e.context.param, 'sender')
        assert.equal(e.context.operation, 'grantMintAndBurnRoles')
        assert.match(
          String(e.context.reason),
          /must hold the mint-role admin\. Step grant is signed by the pcm-role actor, which defaulted to sender .*name the account that holds it in actors/,
        )
        return true
      },
    )
  })

  it('a named actor, or another refusal, is passed through as is', async () => {
    const ctx = context()
    await assert.rejects(
      generateFlow(ctx, expand(refuse(writeStep(ctx, 'grant', 'k', { actor: EOA }))), {}),
      (e: unknown) =>
        e instanceof CCTParamsInvalidError && e.context.reason === 'must hold the mint-role admin',
    )
  })
})
