/**
 * The pool-group lane check the standard `getCCVConfig` loads on a version-2 `ChainConfigV2` only
 * (a standard lane never loads the pool-group code).
 *
 * @packageDocumentation
 */

import type { Buffer } from 'buffer'

import { decodePoolGroupChainConfigV2 } from './accounts.ts'
import { laneOnMintCopy } from './mint-ccv.ts'

/**
 * Whether a pool-group lane's `ChainConfigV2` is flagged `CCV_FROM_MINT` (2i b3a): its
 * `ccv_config` is then stale by design.
 * @internal
 */
export function ccvConfigFromMint(data: Buffer, account: string): boolean {
  const { ext } = decodePoolGroupChainConfigV2(data, account)
  return !!ext?.poolGroupAddress && laneOnMintCopy(ext)
}
