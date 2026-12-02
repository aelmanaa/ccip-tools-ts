/**
 * The base of the multi-token pool deploys: main's `EVMDeployOperation` (same artifact, encoding
 * and `{ hash, contractAddress, verification }` result), plus the read-after-write floor every MTTP
 * write sets, so the next MTTP read or build never pins to a block before the contract existed.
 *
 * @packageDocumentation
 */

import type { EVMChain } from '../../../evm/index.ts'
import type { UnsignedEVMTx } from '../../../evm/types.ts'
import { noteMinedBlock } from '../mined-block.ts'
import { type DeployResult, type EVMExecuteParams, EVMDeployOperation } from '../operation.ts'
import { withGasMargin } from './write-operation.ts'
import { assertNotZkSyncVM } from './zksync.ts'

/** Base of the multi-token pool deploys. @internal */
export abstract class MultiTokenPoolDeployOperation<
  P extends { sender?: string },
> extends EVMDeployOperation<P> {
  /**
   * Builds as main's base does, refused on a zkSync VM chain (C-8: the artifacts are EVM bytecode);
   * with `sender`, the deploy carries the estimate from it plus the MTTP margin as its `gasLimit`
   * (PX-E1), else none. `execute` builds through here, so a signed deploy is refused too.
   */
  override async generate(chain: EVMChain, params: P): Promise<UnsignedEVMTx> {
    await assertNotZkSyncVM(chain, this.name)
    const built = await super.generate(chain, params)
    return params.sender ? withGasMargin(chain, params.sender, built) : built
  }

  /**
   * Deploys as main's base does, then records the block it mined in (best effort: the deployment
   * already landed, so a failed receipt read never loses its hash or address).
   */
  override async execute(chain: EVMChain, params: EVMExecuteParams<P>): Promise<DeployResult> {
    const result = await super.execute(chain, params)
    const receipt = await Promise.resolve()
      .then(() => chain.provider.getTransactionReceipt(result.hash))
      .catch((err: unknown) => {
        chain.logger.debug(
          `${this.name}: the receipt of ${result.hash} could not be read, so no read-after-write floor is recorded:`,
          err,
        )
        return null
      })
    if (receipt) noteMinedBlock(chain, receipt.blockNumber)
    return result
  }
}
