/**
 * deployMultiTokenPoolProvider — deploys a remote token address or pool data provider: one op for
 * both, `type` selects it, as `deployTokenPool` does. Deploys `2.1.0-dev` bytecode, pinned to
 * chainlink-ccip `c950d9bc` until contracts-ccip ships multi-token pools.
 *
 * @remarks A UID provider's `tokenFactory` must be a deployed factory that answers
 * `tokenAddress(bytes32)` (`IResolveTokenAddressFromUID`): the constructor reverts with
 * `InvalidTokenFactory` on an address with no code, and every pool data read through the provider
 * reverts on a contract without the function. Both are checked before the build.
 *
 * @packageDocumentation
 */

import { type Interface, Interface as AbiInterface, ZeroHash, getAddress, isError } from 'ethers'

import type { EVMChain } from '../../../../evm/index.ts'
import type { UnsignedEVMTx } from '../../../../evm/types.ts'
import { CCTParamsInvalidError } from '../../../errors.ts'
import { assertDeployedContract } from '../../advanced-pool-hooks/contracts.ts'
import { latestBlock } from '../../mined-block.ts'
import { SAME_ADDRESS_PROVIDER_TYPE, UID_PROVIDER_TYPE } from '../../multi-token-pool/contracts.ts'
import { getMultiTokenPoolArtifact } from '../../multi-token-pool/deploy-artifacts.ts'
import { MultiTokenPoolDeployOperation } from '../../multi-token-pool/deploy-operation.ts'
import type { DeployArtifact } from '../../operation.ts'
import { validateNonZeroAddress } from '../../validate.ts'

/** The factory read a UID provider makes (`IResolveTokenAddressFromUID`). */
const FACTORY_IFACE = new AbiInterface([
  'function tokenAddress(bytes32 uid) view returns (address)',
])

/** Parameters for `deployMultiTokenPoolProvider`. */
export type DeployMultiTokenPoolProviderParams =
  | {
      /**
       * Answers each local token's own address as its remote token, on every chain (EVM remotes
       * only).
       */
      type: 'SameAddressRemoteTokenAddressProvider'
      /** The deployer; optional when generating an unsigned transaction. */
      sender?: string
    }
  | {
      /** Supplies the factory UID of factory-native tokens as additional pool data. */
      type: 'FactoryTokenWithUIDPoolDataProvider'
      /** The token factory whose tokens it serves. */
      tokenFactory: string
      /** The deployer; optional when generating an unsigned transaction. */
      sender?: string
    }

/** Deploys a provider; `execute` resolves to `{ hash, contractAddress, verification }`. */
export class DeployMultiTokenPoolProvider extends MultiTokenPoolDeployOperation<DeployMultiTokenPoolProviderParams> {
  readonly name = 'deployMultiTokenPoolProvider'

  protected override prepare(
    params: DeployMultiTokenPoolProviderParams,
  ): DeployMultiTokenPoolProviderParams {
    if (params.type === UID_PROVIDER_TYPE)
      validateNonZeroAddress(this.name, 'tokenFactory', params.tokenFactory)
    else if ((params.type as string) !== SAME_ADDRESS_PROVIDER_TYPE)
      throw new CCTParamsInvalidError(
        this.name,
        'type',
        `must be ${SAME_ADDRESS_PROVIDER_TYPE} or ${UID_PROVIDER_TYPE}`,
      )
    return params
  }

  /**
   * Builds, after a UID provider's factory is checked: deployed, and answering
   * `tokenAddress(bytes32)`.
   * @throws {@link CCTParamsInvalidError} if `tokenFactory` has no code or does not answer it
   */
  override async generate(
    chain: EVMChain,
    params: DeployMultiTokenPoolProviderParams,
  ): Promise<UnsignedEVMTx> {
    const unsigned = await super.generate(chain, params)
    if (params.type === UID_PROVIDER_TYPE) {
      const factory = getAddress(params.tokenFactory)
      const blockTag = await latestBlock(chain)
      await assertDeployedContract(
        this.name,
        'tokenFactory',
        chain,
        factory,
        'token factory',
        blockTag,
      )
      const data = FACTORY_IFACE.encodeFunctionData('tokenAddress', [ZeroHash])
      try {
        FACTORY_IFACE.decodeFunctionResult(
          'tokenAddress',
          await chain.provider.call({ to: factory, data, blockTag }),
        )
      } catch (cause) {
        if (!isError(cause, 'CALL_EXCEPTION') && !isError(cause, 'BAD_DATA')) throw cause
        throw new CCTParamsInvalidError(
          this.name,
          'tokenFactory',
          `${factory} does not answer tokenAddress(bytes32) (IResolveTokenAddressFromUID): every pool data read through the provider would revert`,
          { cause },
        )
      }
    }
    return unsigned
  }

  protected artifact(p: DeployMultiTokenPoolProviderParams): DeployArtifact {
    return getMultiTokenPoolArtifact(p.type)
  }

  /** SameAddress: `constructor()`; UID: `constructor(address tokenFactory)`. */
  protected encode(iface: Interface, p: DeployMultiTokenPoolProviderParams): string {
    return p.type === UID_PROVIDER_TYPE
      ? iface.encodeDeploy([getAddress(p.tokenFactory)])
      : iface.encodeDeploy([])
  }
}
