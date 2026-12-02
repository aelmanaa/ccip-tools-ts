/**
 * zkSync VM chains (C-8): the vendored multi-token pool artifacts are EVM bytecode, which a zkSync
 * VM chain does not deploy as intended, so the MTTP deploys refuse there (as Chainlink's
 * `MTTP-changeset` does, `deploy_multi_token_pool.go:350-380@43c93198`). Existing contracts can
 * still be adopted.
 *
 * @packageDocumentation
 */

import type { EVMChain } from '../../../evm/index.ts'
import { CCTParamsInvalidError } from '../../errors.ts'

/** JSON-RPC answers that mean "no such method": the node is not a zkSync VM node. */
const NO_SUCH_METHOD_CODES = new Set([-32601, -32600, -32602, -32004])
const NO_SUCH_METHOD =
  /method .*(not (found|supported|available|exist)|does not exist|unsupported)|unsupported method|not supported|does not exist/i

const probed = new WeakMap<object, Promise<boolean>>()

/** The JSON-RPC error code and message an ethers error carries, wherever ethers put them. */
function rpcErrorOf(err: unknown): { code?: number; message: string } {
  const e = err as {
    code?: unknown
    error?: { code?: unknown; message?: unknown }
    info?: { error?: { code?: unknown; message?: unknown } }
    message?: unknown
  }
  const inner = e.error ?? e.info?.error
  const code = [inner?.code, e.code].find((c): c is number => typeof c === 'number')
  return {
    ...(code !== undefined && { code }),
    message: [inner?.message, e.message].filter((m) => typeof m === 'string').join(' '),
  }
}

/**
 * Whether `chain` runs the zkSync VM: its node answers `zks_L1ChainId` with a chain id. A "no such method" answer
 * is an EVM node; any other failure propagates (fail closed: a deploy never goes out on an unknown
 * VM). One probe per provider.
 * @internal
 */
export function isZkSyncVM(chain: Pick<EVMChain, 'provider'>): Promise<boolean> {
  let p = probed.get(chain.provider)
  if (!p) {
    p = chain.provider.send('zks_L1ChainId', []).then(
      // a zkSync VM node answers its L1 chain id; any other answer is not one
      (answer: unknown) => typeof answer === 'string' && /^0x[0-9a-f]+$/i.test(answer),
      (err: unknown) => {
        const { code, message } = rpcErrorOf(err)
        if ((code !== undefined && NO_SUCH_METHOD_CODES.has(code)) || NO_SUCH_METHOD.test(message))
          return false
        throw err
      },
    )
    // a transport failure is not cached: the next build probes again
    p.catch(() => probed.delete(chain.provider))
    probed.set(chain.provider, p)
  }
  return p
}

/**
 * Refuses a multi-token pool deploy on a zkSync VM chain (C-8).
 * @throws {@link CCTParamsInvalidError} on a zkSync VM chain
 * @internal
 */
export async function assertNotZkSyncVM(
  chain: Pick<EVMChain, 'provider' | 'network'>,
  operation: string,
): Promise<void> {
  // a chain the selectors name as zkSync is one, whatever its RPC filters (review minor 9)
  const named = /(^|-)zksync(-|$)/i.test(chain.network.name)
  const zk =
    named ||
    (await isZkSyncVM(chain).catch((cause: unknown) => {
      // a gateway that refuses the probe ("not allowed", 403): say which probe, keep the cause
      throw new CCTParamsInvalidError(
        operation,
        'chain',
        `could not tell whether ${chain.network.name} runs the zkSync VM: its RPC refused the zks_L1ChainId probe (${cause instanceof Error ? cause.message : String(cause)}). Retry if transient, or use an RPC that answers it (a "method not found" answer is enough)`,
        { cause: cause instanceof Error ? cause : undefined },
      )
    }))
  if (zk)
    throw new CCTParamsInvalidError(
      operation,
      'chain',
      `${chain.network.name} runs the zkSync VM: the SDK's multi-token pool artifacts are EVM bytecode, which it does not deploy as intended. Deploy zkSync-compiled contracts with zkSync tooling, then adopt them (pass their addresses to deployMultiTokenPoolStack)`,
    )
}
