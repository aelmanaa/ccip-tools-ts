/**
 * `getPoolGroupLaneRecordLevels` (2i-c G14, the EVM `getLaneRecordLevelBatch` analog): where each
 * record type of a lane resolves from, before the lane opens. `observe_lane_group` answers only for
 * a lane that exists (`bmg/views.rs:167-185`), so the SDK computes the levels from the group's chain
 * record, the member's assignment and the named records, as the transfer path will resolve them
 * once the lane is linked (`btp/groups.rs` `resolve_policy`).
 *
 * @packageDocumentation
 */

import { PublicKey } from '@solana/web3.js'

import type { LaneRecordType } from '../../../../chain.ts'
import type { SolanaChain } from '../../../../solana/index.ts'
import { getMultipleAccountsInfoPaged } from '../../../../solana/utils.ts'
import { CCTParamsInvalidError } from '../../../errors.ts'
import { SolanaQuery } from '../../query.ts'
import {
  type GroupChainPolicyAccount,
  decodePoolGroupMember,
  poolGroupPdas,
  poolGroupRecordView,
} from '../accounts.ts'
import { POLICY_TYPE_INDEX, decodeSections } from '../decode.ts'
import { type IdlPolicySections, isUnread } from '../lane.ts'
import type {
  GetPoolGroupLaneRecordLevelsParams,
  GetPoolGroupLaneRecordLevelsResult,
  PoolGroupLaneRecordLevels,
  PoolGroupRecordLevel,
} from '../types.ts'
import { type ParsedPoolGroupRef, decodeOwned, parsePoolGroupRef, readPoolGroup } from './common.ts'
import { readPoolGroupLaneStates } from './lane.ts'
import { parseLaneKeys } from './write-common.ts'

/** The six record types, in `PolicyType` order. */
const TYPES = (Object.keys(POLICY_TYPE_INDEX) as LaneRecordType[]).sort(
  (a, b) => POLICY_TYPE_INDEX[a] - POLICY_TYPE_INDEX[b],
)

/** A resolved record: its decoded sections, whether the type follows the source's default, and the source. */
type Resolved = {
  sections: IdlPolicySections
  inherits: boolean
  source: PoolGroupLaneRecordLevels['sources'][LaneRecordType]
}

/**
 * The value a transfer would refuse at send although the record exists (the UD-3 pre-open codes):
 * a disabled fee (`LaneFeeNotFound`), a fee with no destination gas (`DestOverheadNotFound`), no
 * remote pools (`RemotePoolRecordNotFound`).
 * @internal
 */
export function recordUnusable(
  type: LaneRecordType,
  sections: IdlPolicySections,
  selector: bigint,
): string | undefined {
  const s = decodeSections(sections, 0n, selector)
  if (type === 'fee' && !s.fee.tokenTransferFeeConfig.isEnabled)
    return 'LaneFeeNotFound: the fee is disabled'
  if (type === 'destOverhead' && s.fee.tokenTransferFeeConfig.destGasOverhead === 0)
    return 'DestOverheadNotFound: no destination gas overhead'
  if (type === 'remotePool' && !s.connection.remotePools.length)
    return 'RemotePoolRecordNotFound: no remote pools'
  return undefined
}

/**
 * One lane's levels from what it resolves per type (`undefined`: no record, a transfer reverts).
 * @internal
 */
export function laneRecordLevels(
  resolved: Record<LaneRecordType, Resolved | 'inline' | undefined>,
  selector: bigint,
): PoolGroupLaneRecordLevels {
  const levels = {} as Record<LaneRecordType, PoolGroupRecordLevel>
  const sources = {} as PoolGroupLaneRecordLevels['sources']
  const unusable: PoolGroupLaneRecordLevels['unusable'] = []
  for (const type of TYPES) {
    const r = resolved[type]
    if (r === 'inline') {
      levels[type] = 'inline'
      sources[type] = { kind: 'inline' }
      continue
    }
    if (!r) {
      levels[type] = 'none'
      sources[type] = null
      continue
    }
    levels[type] = r.inherits ? 'policy-default' : 'policy-chain'
    sources[type] = r.source
    const why = recordUnusable(type, r.sections, selector)
    if (why) unusable.push({ recordType: type, reason: why })
  }
  return { levels, sources, unusable }
}

/**
 * A lane whose group has no chain record for its chain (recheck F-m1): the program refuses every
 * transfer of a linked lane there (`GroupChainPolicyMissing`, `btp/groups.rs:2566`), and
 * `link_lanes` needs the record. So no type reads as resolved: each level is `none`, and every
 * type that a named record or the lane itself would serve is reported unusable with that reason.
 * @internal
 */
export function withoutGroupRecord(
  levels: PoolGroupLaneRecordLevels,
  selector: bigint,
): PoolGroupLaneRecordLevels {
  const reason = `GroupChainPolicyMissing: the pool group has no chain record for ${selector}, so every transfer of a linked lane there reverts and link_lanes refuses it: add the chain (addPoolGroupChain)`
  const served = TYPES.filter((type) => levels.levels[type] !== 'none')
  return {
    levels: Object.fromEntries(TYPES.map((type) => [type, 'none'])) as Record<
      LaneRecordType,
      PoolGroupRecordLevel
    >,
    sources: levels.sources,
    unusable: served.map((recordType) => ({ recordType, reason })),
  }
}

type ParsedLevels = { ref: ParsedPoolGroupRef; lanes: { mint: PublicKey; selector: bigint }[] }

/**
 * Reads where each record type of each lane resolves from, before or after the lane opens.
 */
export class GetPoolGroupLaneRecordLevels extends SolanaQuery<
  GetPoolGroupLaneRecordLevelsParams,
  GetPoolGroupLaneRecordLevelsResult,
  ParsedLevels
> {
  readonly name = 'getPoolGroupLaneRecordLevels'

  /** @throws {@link CCTParamsInvalidError} if a param is invalid */
  protected prepare(params: GetPoolGroupLaneRecordLevelsParams): ParsedLevels {
    const ref = parsePoolGroupRef(this.name, params)
    const lanes = parseLaneKeys(this.name, 'lanes', params.lanes)
    if (!lanes.length)
      throw new CCTParamsInvalidError(this.name, 'lanes', 'must be a non-empty array')
    return {
      ref,
      lanes: lanes.map((l) => ({
        mint: new PublicKey(l.tokenAddress),
        selector: l.remoteChainSelector,
      })),
    }
  }

  /**
   * A linked lane resolves through its own sources; a lane not linked yet through its member's
   * assignment (the sources `link_lanes` and `materialize` give it), every type from a record.
   */
  protected async read(
    chain: SolanaChain,
    { ref, lanes }: ParsedLevels,
  ): Promise<GetPoolGroupLaneRecordLevelsResult> {
    const { group } = await readPoolGroup(this.name, chain, ref)
    const selectors = [...new Set(lanes.map((l) => l.selector))]
    const mints = [...new Set(lanes.map((l) => l.mint.toBase58()))]
    const states = await readPoolGroupLaneStates(
      chain,
      ref.program,
      lanes.map((l) => ({ mint: l.mint, selector: l.selector })),
    )
    const memberKeys = mints.map((m) => poolGroupPdas.groupMember(ref.program, new PublicKey(m)))
    const recordKeys = selectors.map((c) => poolGroupPdas.groupChain(ref.program, ref.group, c))
    const infos = await getMultipleAccountsInfoPaged(chain.connection, [
      ...memberKeys,
      ...recordKeys,
    ])
    const members = new Map(
      mints.map((m, i) => {
        const info = infos[i]
        return [m, info?.owner.equals(ref.program) ? decodePoolGroupMember(info.data, m) : null]
      }),
    )
    const records = new Map<bigint, GroupChainPolicyAccount | null>(
      selectors.map((c, i) => {
        const info = infos[mints.length + i]
        return [c, info ? decodeOwned('groupChainPolicy', info, recordKeys[i]!, ref.program) : null]
      }),
    )
    // the named policies the lanes name: the member's assignment, or a linked lane's own slots
    const policyKeys = [
      ...new Map(
        [
          ...[...members.values()].flatMap((m) =>
            (m?.policyIds ?? []).flatMap((id) =>
              id === null ? [] : [poolGroupPdas.policy(ref.program, ref.group, id)],
            ),
          ),
          ...states.flatMap((st) =>
            st && !isUnread(st) && st.ext?.poolGroupAddress === ref.group.toBase58()
              ? st.ext.policySlots.flatMap((p) => (p ? [new PublicKey(p)] : []))
              : [],
          ),
        ].map((k) => [k.toBase58(), k]),
      ).values(),
    ]
    const policyInfos = await getMultipleAccountsInfoPaged(chain.connection, policyKeys)
    const policies = new Map(
      policyKeys.map((k, i) => {
        const info = policyInfos[i]
        return [k.toBase58(), info ? decodeOwned('policy', info, k, ref.program) : null]
      }),
    )
    const namedRecordKeys = policyKeys.flatMap((p) =>
      selectors.map((c) => poolGroupPdas.policyChain(ref.program, p, c)),
    )
    const namedRecordInfos = await getMultipleAccountsInfoPaged(chain.connection, namedRecordKeys)
    const namedRecord = (policy: PublicKey, selector: bigint) => {
      const at = namedRecordKeys.findIndex((k) =>
        k.equals(poolGroupPdas.policyChain(ref.program, policy, selector)),
      )
      const info = at >= 0 ? namedRecordInfos[at] : null
      return info ? decodeOwned('policyChainRecord', info, namedRecordKeys[at]!, ref.program) : null
    }

    return lanes.map((lane, i) => {
      const key = { tokenAddress: lane.mint.toBase58(), remoteChainSelector: lane.selector }
      const state = states[i]
      const linked =
        state && !isUnread(state) && state.ext?.poolGroupAddress === ref.group.toBase58()
          ? state.ext
          : null
      const member = members.get(lane.mint.toBase58()) ?? null
      const record = records.get(lane.selector) ?? null
      const fromGroup = (type: LaneRecordType): Resolved | undefined => {
        if (!record) return undefined
        const inherits = poolGroupRecordView(record).inherits[type]
        return {
          sections: inherits ? group.defaultPolicy : record.policy,
          inherits,
          source: { kind: 'default' },
        }
      }
      const fromNamed = (type: LaneRecordType, policy: PublicKey): Resolved | undefined => {
        const p = policies.get(policy.toBase58())
        const r = namedRecord(policy, lane.selector)
        if (!p || !r) return undefined
        const view = poolGroupRecordView(r)
        if (!view.recordTypes.includes(type)) return undefined
        return {
          sections: view.inherits[type] ? p.defaultPolicy : r.sections,
          inherits: view.inherits[type],
          source: { kind: 'policy', policyId: p.policyId },
        }
      }
      const resolved = {} as Record<LaneRecordType, Resolved | 'inline' | undefined>
      for (const type of TYPES) {
        if (linked) {
          const s = linked.typeSource[type]
          if (s.kind === 'inline') resolved[type] = 'inline'
          else if (s.kind === 'default') resolved[type] = fromGroup(type)
          else {
            const policy = linked.policySlots[s.slot]
            resolved[type] = policy ? fromNamed(type, new PublicKey(policy)) : undefined
          }
          continue
        }
        const id = member?.policyIds[POLICY_TYPE_INDEX[type]] ?? null
        resolved[type] =
          id === null
            ? fromGroup(type)
            : fromNamed(type, poolGroupPdas.policy(ref.program, ref.group, id))
      }
      return {
        ...key,
        linked: !!linked,
        member: !!member,
        groupRecord: !!record,
        ...(record
          ? laneRecordLevels(resolved, lane.selector)
          : withoutGroupRecord(laneRecordLevels(resolved, lane.selector), lane.selector)),
      }
    })
  }
}
