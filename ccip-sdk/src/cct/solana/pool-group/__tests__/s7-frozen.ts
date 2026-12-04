/**
 * The frozen S7 SDK build that writes 2g scenarios before the 2h upgrade on a fork (S8 §5.2, M7):
 * the SDK writes 2h only, so the 2g-era states Devnet does not hold (a flagged record, a case-(iii)
 * lane, an overhead-drift lane, a 10,000 bps or disabled inline fee, a standard FTF override) are
 * written with the S7 ops on the 2g program, not with new 2g encoders.
 *
 * `MTTP_S7_SDK` names a worktree of `mttp/integrated@2c857e1d` (test-only; it may share this
 * checkout's `node_modules` by symlink, the dependencies are identical). Its sources are imported
 * by path, as TypeScript (Node strips the types). The suites skip without it, unless fork tests are
 * requested (`FORK_TESTS=1`): then {@link hasS7Build} throws, so a missing build fails loudly.
 */

import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

import type { Connection } from '@solana/web3.js'

/** The S7 build the scenarios are written with. */
export const S7_COMMIT = '2c857e1d'

/** The worktree of the S7 build, when given. */
export const S7_SDK_ROOT = process.env.MTTP_S7_SDK

/**
 * Whether the frozen S7 build is present, at {@link S7_COMMIT}.
 * @throws when fork tests are requested and it is missing or at another commit
 */
export function hasS7Build(): boolean {
  const ok =
    !!S7_SDK_ROOT &&
    existsSync(join(S7_SDK_ROOT, 'ccip-sdk/src/cct/solana/index.ts')) &&
    execFileSync('git', ['-C', S7_SDK_ROOT, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).startsWith(
      S7_COMMIT,
    )
  if (!ok && process.env.FORK_TESTS)
    throw new Error(
      `fork tests requested, but MTTP_S7_SDK is not a worktree of mttp/integrated@${S7_COMMIT}`,
    )
  return ok
}

/** One S7 op call: the signed form, with a wallet. */
export type S7Op = (params: Record<string, unknown>) => Promise<unknown>

/** The S7 manager, by op name (only the signed writes the scenarios use). */
export type S7Manager = Record<string, S7Op>

/** Whether a value is a record of functions (the loaded S7 module members). */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/**
 * Loads the S7 build and returns a manager on `connection` (Solana Devnet network), plus its
 * `EVMChain.fromUrl` for the S7 writes' `getChain`.
 */
export async function loadS7(connection: Connection): Promise<{
  manager: S7Manager
  evmChain: (url: string) => Promise<unknown>
}> {
  const root = join(S7_SDK_ROOT!, 'ccip-sdk/src')
  const sdk: unknown = await import(pathToFileURL(join(root, 'index.ts')).href)
  const cct: unknown = await import(pathToFileURL(join(root, 'cct/solana/index.ts')).href)
  if (!isRecord(sdk) || !isRecord(cct)) throw new Error('the S7 build did not load')
  const { SolanaChain, networkInfo, EVMChain } = sdk
  const { SolanaTokenManager } = cct
  // classes are functions: their static members are read with Reflect
  const fromUrl: unknown = typeof EVMChain === 'function' && Reflect.get(EVMChain, 'fromUrl')
  const fromChain: unknown =
    typeof SolanaTokenManager === 'function' && Reflect.get(SolanaTokenManager, 'fromChain')
  if (
    typeof SolanaChain !== 'function' ||
    typeof networkInfo !== 'function' ||
    typeof fromUrl !== 'function' ||
    typeof fromChain !== 'function'
  )
    throw new Error('the S7 build lacks SolanaChain, networkInfo, EVMChain or SolanaTokenManager')
  const chain: unknown = Reflect.construct(SolanaChain, [
    connection,
    Reflect.apply(networkInfo, undefined, ['solana-devnet']),
    { apiClient: null },
  ])
  const manager: unknown = Reflect.apply(fromChain, SolanaTokenManager, [chain])
  if (!isRecord(manager)) throw new Error('the S7 manager did not build')
  const target: S7Manager = {}
  return {
    manager: new Proxy(target, {
      get: (_t, name: string) => {
        const op = Reflect.get(manager, name)
        if (typeof op !== 'function') throw new Error(`the S7 build has no ${name}`)
        return (params: Record<string, unknown>): Promise<unknown> =>
          Promise.resolve(Reflect.apply(op, manager, [params]))
      },
    }),
    evmChain: (url) => Promise.resolve(Reflect.apply(fromUrl, EVMChain, [url])),
  }
}
