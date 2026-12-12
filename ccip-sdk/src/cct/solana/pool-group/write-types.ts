/**
 * Public types of the pool-group writes: the transaction budget, the unsigned and signed results,
 * and the Squads v4 export.
 *
 * @packageDocumentation
 */

import type { AddressLookupTableAccount, TransactionInstruction } from '@solana/web3.js'

import type { ChainGetter, LaneRecordType, TokenTransferFeeConfig } from '../../../chain.ts'
import type { FinalityAllowed } from '../../../extra-args.ts'
import type { UnsignedSolanaTx } from '../../../solana/types.ts'
import type {
  MultiTokenPoolExpectedSnapshot,
  MultiTokenPoolInlineRemotePoolDrop,
  MultiTokenPoolLaneFinding,
  MultiTokenPoolLaneKey,
  MultiTokenPoolRemoteAttestation,
  MultiTokenPoolSnapshot,
  PoolDataFormat,
} from '../../multi-token-pool.ts'
import type { RateLimitConfig } from '../../rate-limit.ts'
import type { SolanaExecuteParams, SolanaGenerateParams } from '../operation.ts'
import type { SolanaDurableNonce } from '../serialize.ts'
import type { TokenPoolCCVConfig } from '../token-pool/operations/chain-config-v2.ts'
import type { PoolGroupEvent } from './events.ts'
import type {
  PoolGroupExternalStep,
  PoolGroupFollowUpOperation,
  PoolGroupWriteFollowUp,
} from './follow-ups.ts'
import type {
  PoolGroupLaneKey,
  PoolGroupLaneMode,
  PoolGroupMemberRemoteToken,
  PoolGroupPolicyEngine,
  PoolGroupProgramRef,
  PoolGroupRateLimitSection,
  PoolGroupRef,
  PoolGroupRole,
  PoolGroupRoles,
  PoolGroupSyncSession,
} from './types.ts'

/** Who executes the transactions; sets byte, lock and instruction-placement defaults. */
export type SolanaExecutor = 'wallet' | 'squads-v4'

/**
 * Limits a batched op packs under. The packer compiles the real v0 message (nonce, compute budget,
 * wallet reserve, tables) and checks bytes and locks; reads the batch's PDAs to count pre-funded
 * ones (3 CPIs each, not 1); estimates heap from each member's encoded size; simulates, and on
 * `ComputationalBudgetExceeded`, out-of-memory or `MaxInstructionTraceLengthExceeded` halves the
 * batch and retries. Measured caps (8/10 materialize, 6 close, 3 join) are only upper bounds.
 */
export type SolanaTxBudget = {
  /**
   * `'wallet'` (default): 1,232 B, 64 locks, compute-budget instructions inside the transaction.
   * `'squads-v4'`: the vault message must fit the worst proposer transaction and its execute: the
   * Squads encoding of the message plus 500 B must fit 1,232 B (a `batchAddTransaction` with a
   * compute-unit limit and price and a separate rent payer, measured by the Squads fork test), and 7
   * locks (multisig, proposal, batch, transaction, member, Squads program, ComputeBudget) plus 1 per
   * lookup table are reserved, as are the execute's own 3 trace entries; no compute-budget or nonce
   * instruction goes inside (they would not run as inner instructions); the CU estimate adds
   * Squads' execute overhead (20,000 + 5,000 per inner instruction + 1,500 per inner account). Read-then-write ops merge
   * exactly as on the wallet path and return the snapshot.
   */
  executor?: SolanaExecutor
  /** Byte limit before the executor's margins; defaults to 1,232. */
  maxBytes?: number
  /** Account-lock limit before the executor's reserve; defaults to 64. */
  maxAccountLocks?: number
  /** Reserve 52 B for a wallet that prepends its own compute budget. Defaults to `false` (the SDK emits limit and price). */
  walletMayAddComputeBudget?: boolean
  /**
   * `'wallet'` only: pack every transaction with room for an `AdvanceNonceAccount` instruction
   * (its bytes and accounts counted, as instruction 0), so a durable nonce can be put on it after
   * the build with `withPoolGroupDurableNonce` (a planner wave has no nonce per
   * transaction ahead of time, and a dApp-added nonce overflowed a full transaction). Defaults to
   * `false`; implied when `durableNonces` are given. Refused with `walletMayAddComputeBudget`, since a
   * wallet that prepends its own compute budget moves `AdvanceNonceAccount` off instruction 0.
   */
  reserveDurableNonce?: boolean
  /** Lookup tables to compile with (bytes only, never locks). Entries extended in the current slot are not used. */
  lookupTableAddresses?: string[]
  /**
   * Priority fee in micro-lamports per CU. Default: the highest of `computeUnitPriceFloor`, the
   * median of the recent per-slot fees over the transaction's writable accounts
   * (`getRecentPrioritizationFees`), and `priorityFeeEstimator` when given. `0` disables.
   * Simulation runs with price 0.
   */
  computeUnitPrice?: number
  /** Static floor in micro-lamports per CU; defaults to 10,000. */
  computeUnitPriceFloor?: number
  /** Provider hook (e.g. a `getPriorityFeeEstimate`-style RPC); its answer joins the default's maximum. */
  priorityFeeEstimator?: (writableAccounts: string[]) => Promise<number>
}

/** Options of every op that may emit several transactions. */
export type PoolGroupBatchOptions = {
  /** The limits to pack under. */
  budget?: SolanaTxBudget
}

/**
 * Generate-only batch options. Durable nonces exist only on `generateUnsigned*` (a signed `<op>`
 * signs at once) and only with the wallet executor: with `'squads-v4'` they are `never`. The
 * planners take no `durableNonces`: build their waves with `budget.reserveDurableNonce` and put a
 * nonce on each transaction with `withPoolGroupDurableNonce`.
 */
export type PoolGroupGenerateBatchOptions =
  | {
      /** The limits, for the wallet executor. */
      budget?: SolanaTxBudget & {
        /** The wallet executes. */
        executor?: 'wallet'
      }
      /** A pool of nonces, one per transaction; refused when too few; `noncesUsed` reports the count. */
      durableNonces?: {
        /** The nonce accounts. */
        accounts: SolanaDurableNonce[]
      }
    }
  | {
      /** The limits, for a Squads v4 vault. */
      budget: SolanaTxBudget & {
        /** A Squads v4 vault executes. */
        executor: 'squads-v4'
      }
      /** Never with Squads. */
      durableNonces?: never
    }

/** One signer a transaction needs. More than one non-payer signer cannot go through one Squads vault. */
export type PoolGroupRequiredSigner = {
  /** The signer. */
  address: string
  /** What it signs as. */
  role:
    | 'payer'
    | 'pool-owner'
    | 'pool-group-owner'
    | 'pool-group-role'
    | 'list-admin'
    | 'nonce-authority'
    | 'token-admin'
    | 'lookup-table-authority'
}

/** An unsigned transaction of a pool-group op. */
export type PoolGroupUnsignedTx = UnsignedSolanaTx & {
  /** Every key that must sign it, with its role. */
  requiredSigners: PoolGroupRequiredSigner[]
  /** Mints the transaction covers, in instruction order. */
  tokenAddresses: string[]
  /**
   * Simulated CU times 1.1; with the `'wallet'` executor also placed as `SetComputeUnitLimit`; with
   * `'squads-v4'`, the outer execute's limit, Squads' overhead included.
   */
  computeUnitLimit: number
  /** The priority fee, in micro-lamports per CU (`0`: none). */
  computeUnitPrice: number
  /** `'squads-v4'`: compute-budget instructions for the outer execute transaction, kept out of `instructions`. */
  outerInstructions?: TransactionInstruction[]
  /** The nonce the transaction was built for; its value is the `recentBlockhash`. */
  durableNonce?: SolanaDurableNonce
}

/**
 * A write that must follow another one. For a pool-group write op, `inputs` are that op's params
 * without the caller's (signer, group, batch options): `{ ...ref, payer, ...inputs }` runs it
 * (typed per op, {@link PoolGroupWriteFollowUp}). Other steps (reads, lookup tables, actions outside
 * the SDK) carry what they need.
 */
export type PoolGroupFollowUp = (
  | { [K in PoolGroupFollowUpOperation]: PoolGroupWriteFollowUp<K> }[PoolGroupFollowUpOperation]
  | {
      /** The step to take. */
      operation: PoolGroupExternalStep
      /** Why. */
      reason: string
      /** What the step needs, when known. */
      inputs?: Record<string, unknown>
      /** Data for the caller. */
      context?: Record<string, unknown>
    }
) & {
  /** The pool group roles its signer must hold one of, when the write's own signer may not. */
  signerRoles?: PoolGroupRole[]
}

/** The unsigned result of every pool-group write: transactions plus what a reviewer needs. */
export type PoolGroupUnsignedResult = {
  /** The transactions, in order. */
  transactions: PoolGroupUnsignedTx[]
  /** Read-then-write ops: the state encoded against; pass it back as `expectedSnapshot`. */
  snapshot?: MultiTokenPoolSnapshot
  /** Durable nonces used, in order. */
  noncesUsed?: number
  /**
   * Membership ops: who can change what a joined lane trusts (the owner, who grants every role, and
   * the holders of the roles that rewrite CONNECTION) and the CONNECTION remote pools.
   */
  poolGroupTrust?: {
    /** The pool group owner. */
    owner: string
    /**
     * Holders of the roles that can rewrite what the lanes trust (`CONFIG_ROLE`, `POLICY_ROLE`,
     * `TOKEN_MANAGER_ROLE`, `CONNECTION_ROLE`, `REMOTE_POOL_ROLE`).
     */
    connectionWriters: Partial<Record<PoolGroupRole, string[]>>
    /** The CONNECTION remote pools by chain. */
    remotePools: {
      /** The chain. */
      remoteChainSelector: bigint
      /** The pools. */
      addresses: string[]
    }[]
  }
  /**
   * (mint, chain) lanes whose state the write changes, found by simulating it and reading back the
   * accounts it writes (the lane accounts, chain records and policy records they resolve from).
   */
  affectedLanes: PoolGroupLaneKey[]
  /** (mint, chain) lanes this write makes live or materializable on an unpaused chain. */
  goingLive: PoolGroupLaneKey[]
  /** Findings on the affected lanes and the lanes the write makes live (warnings; errors throw). */
  findings: MultiTokenPoolLaneFinding[]
  /** Follow-up writes this one makes necessary. */
  followUps?: PoolGroupFollowUp[]
  /**
   * The pool-group events the transactions emit when they land, by name (S9 §2.11), for the ops that
   * declare them (membership, fee tokens, bind, detach): a Squads caller checks them after execution
   * against the executed transactions' logs. Events that depend on state at landing (a sweep moving
   * or skipping a token) are listed when predicted.
   */
  expectedEvents?: string[]
}

/**
 * The signed result of every pool-group write. After a transaction that was not confirmed, the op
 * does not resend it: it re-reads chain state and rebuilds the rest of the batch without the items
 * already done (`join_group`, `close_group_lanes`, `link_lanes` and `init_group_lanes` are not
 * idempotent).
 */
export type PoolGroupExecuteResult = Omit<
  PoolGroupUnsignedResult,
  'transactions' | 'noncesUsed'
> & {
  /** One entry per landed transaction. */
  transactions: {
    /** The signature. */
    hash: string
    /** The mints it covered. */
    tokenAddresses: string[]
  }[]
  /**
   * The pool-group events the landed transactions emitted, in transaction then log order (self-CPI
   * and log events). An accounting anomaly among them (`LaneReleaseSaturated`,
   * `MemberLaneCountSaturated`) is also a warning in `findings`. Set by every single-op signed
   * write; planners report their steps' results.
   */
  events?: PoolGroupEvent[]
}

/**
 * The data a Squads v4 `vaultTransactionCreate` (or `batchAddTransaction`) needs, from a pool-group
 * transaction built with `budget.executor: 'squads-v4'`. No Squads dependency: the caller passes it
 * to `@sqds/multisig`, or serializes it with `serializeUnsignedTx` (payer = the vault) for the
 * Squads app's transaction builder.
 */
export type PoolGroupSquadsTransaction = {
  /** Inner instructions only (no compute budget, no nonce). */
  instructions: TransactionInstruction[]
  /** The resolved lookup tables the vault message compiles with. */
  lookupTables: AddressLookupTableAccount[]
  /** Their addresses. */
  lookupTableAddresses: string[]
  /** For the outer execute transaction, Squads' execute overhead included. */
  computeUnitLimit: number
  /** The priority fee for the outer execute transaction, in micro-lamports per CU. */
  computeUnitPrice: number
  /** Every inner signer is the vault. */
  requiredSigners: PoolGroupRequiredSigner[]
  /** The mints the transaction covers. */
  tokenAddresses: string[]
  /**
   * The op's snapshot; store it next to the proposal and run `checkMultiTokenPoolSnapshot` before
   * execution. A multi-transaction step's snapshot binds all its transactions in order: pass every
   * transaction with the same `stepId` as `transactions`.
   */
  snapshot?: MultiTokenPoolSnapshot
  /** The ready step this transaction belongs to, in a batch from `toPoolGroupSquadsBatch`. */
  stepId?: string
}

/** A ready step to batch into Squads proposals: its id and its transactions, in order. */
export type PoolGroupSquadsStep = {
  /** The step id. */
  id: string
  /** Its transactions, each built with `budget.executor: 'squads-v4'`. */
  transactions: PoolGroupUnsignedTx[]
}

/** Params of `toPoolGroupSquadsBatch`. */
export type ToPoolGroupSquadsBatchParams = {
  /** The ready steps, in order. */
  ready: PoolGroupSquadsStep[]
  /** The vault that executes; only steps whose every transaction is vault-signed go into batches. */
  vault: string
  /** Inner transactions per Squads batch; defaults to 20. */
  maxTransactionsPerBatch?: number
  /** The op snapshots to carry with each step, by step id. */
  snapshots?: Record<string, MultiTokenPoolSnapshot>
}

/** Result of `toPoolGroupSquadsBatch`. */
export type ToPoolGroupSquadsBatchResult = {
  /**
   * One entry per Squads v4 batch (`batchCreate`, one `batchAddTransaction` per inner transaction,
   * one proposal, one approval round, then `batchExecuteTransaction` once per inner transaction in
   * order). The transactions of one step stay in order and in one batch.
   */
  batches: {
    /** The steps of the batch, in order. */
    stepIds: string[]
    /** Its inner transactions, in order. */
    transactions: PoolGroupSquadsTransaction[]
  }[]
  /** Ready steps that need a signer other than the vault, grouped by that signer. */
  otherActorSteps: {
    /** The other signer. */
    address: string | undefined
    /** The steps. */
    stepIds: string[]
  }[]
}

/**
 * The guard options of every pool-group write: a write that drops remote pools a lane
 * trusts (or turns off `allowLegacyPoolData` on a pool it keeps), or swaps a live lane's CCVs at once,
 * is refused unless each lane is listed here. They are sealed into the snapshot.
 */
export type PoolGroupGuardOptions = {
  /**
   * The drops the caller agrees to, by lane; in-flight inbound messages from a dropped pool revert.
   * The error's `context.dropped` has this shape.
   */
  confirmDropped?: MultiTokenPoolInlineRemotePoolDrop[]
  /**
   * Live lanes whose SECURITY source the write changes, and whose CCVs therefore change at once
   * (no notice). Without its entry such a lane is refused unless its effective CCVs stay the same
   * or it is paused.
   */
  confirmCCVChanges?: MultiTokenPoolLaneKey[]
}

/**
 * Options of every write that can make lanes live or change a live lane's CONNECTION or FEE. The
 * write runs `checkMultiTokenPoolLane` on each such lane as the write leaves it, chunked, and
 * refuses on a new error finding (any error on a lane it makes live). No attestations are accepted
 * here: every remote chain must be readable through `getChain`, or the lane fails closed
 * (`REMOTE_UNREADABLE`).
 */
export type PoolGroupLiveCheckOptions = {
  /** Resolves each lane's remote chain for the lane check (core `ChainGetter`). */
  getChain?: ChainGetter
  /** Lane checks in flight at once; defaults to 4. */
  concurrency?: number
}

/** Fields every write on an existing pool group takes. */
export type PoolGroupWriteParams = PoolGroupRef &
  PoolGroupBatchOptions &
  PoolGroupGuardOptions &
  PoolGroupLiveCheckOptions &
  MultiTokenPoolExpectedSnapshot & {
    /** The signer the instruction checks; defaults to `payer`. Pre-flighted against the decoded roles. */
    authority?: string
  }

/**
 * `create_group` (+ `grant_role` for `initialRoles` and `add_group_chain` for `initialChains`,
 * packed after it). A new group has no role holder, not even its owner (as on EVM): grant
 * the roles the team needs with `initialRoles`; `initialChains` need `authority` to hold
 * `CONFIG_ROLE` or `POLICY_ROLE` after those grants. Refused when the PDA exists and someone else
 * owns it: a group at that id may be a squatter's. When it exists and `authority` owns it (an
 * earlier run landed its first transaction), the op resumes: it builds the missing
 * `initialChains`, the `initialRoles` grants not held yet, and `set_group_settings` for the
 * explicitly passed settings that differ. A higher `maxBpsFee` than the group's is refused.
 */
export type CreatePoolGroupParams = PoolGroupProgramRef &
  PoolGroupBatchOptions & {
    /** Defaults to a fresh random key, returned in the result. A caller-chosen id is warned about (it can be front-run). */
    poolGroupId?: string
    /** Cap on every BPS fee of the group, at most 10,000; defaults to 1,000. It can only be lowered later. */
    maxBpsFee?: number
    /** Defaults to `false` (closed: lane owners join with a `CONFIG_ROLE` or `TOKEN_MANAGER_ROLE` holder's signature). */
    openMembership?: boolean
    /** Minimum notice of a scheduled CCV change, in seconds, at most 30 days; defaults to 86,400. */
    minCCVActivationDelay?: number | bigint
    /**
     * The decimals the group's RATE_LIMIT records count in (an integer 0-255), required to create a
     * group (2h `create_group`; a resume ignores it): the members' mint decimals. A token with other
     * decimals takes RATE_LIMIT inline.
     */
    rateLimitDecimals?: number
    /** Roles to grant, each to at most 4 holders (`MAX_ROLE_HOLDERS`); none by default. */
    initialRoles?: Partial<Record<PoolGroupRole, string[]>>
    /** Chains to add (chain records, a copy of the default, lanes off); at most 24. */
    initialChains?: bigint[]
    /** The creator, who becomes the owner and pays the rent; defaults to `payer`. */
    authority?: string
  }

/** Result fields of `createPoolGroup`. */
export type CreatePoolGroupResult = {
  /** The `Group` PDA. */
  poolGroupAddress: string
  /** The id it was created with. */
  poolGroupId: string
  /**
   * `true` when the group already existed and `authority` owns it (an earlier run landed its first
   * transaction): the build then holds only what differs from the request (missing chains, grants
   * and the settings passed explicitly).
   */
  resumed: boolean
}

/** `grant_role` / `revoke_role`. The owner (`DEFAULT_ADMIN_ROLE`). A write that changes nothing is refused. */
export type GrantPoolGroupRoleParams = PoolGroupWriteParams & {
  /** The role; `DEFAULT_ADMIN_ROLE` moves only by the ownership transfer. */
  role: PoolGroupRole
  /** The account. */
  account: string
}
/** `revoke_role`. The owner. */
export type RevokePoolGroupRoleParams = GrantPoolGroupRoleParams
/** `renounce_role`. The holder (`authority`) gives up one of its roles. */
export type RenouncePoolGroupRoleParams = PoolGroupWriteParams & {
  /** The role `authority` gives up. */
  role: PoolGroupRole
}
/**
 * `migrate_group`: maps the seven single keys of a group created before the role table onto it in place
 * (`GroupRoleTable::migrated`; nobody loses a power). Permissionless; `payer` pays the table's
 * rent. The result's `migratedRoles` is the table it writes, and `followUps` the runbook:
 * grant `FEE_COLLECTOR_ROLE`, set the fee recipient, and optionally revoke the migration-only
 * grants.
 */
export type MigratePoolGroupParams = PoolGroupWriteParams
/** Result fields of `migratePoolGroup`. */
export type MigratePoolGroupResult = {
  /** The role table the migration writes. */
  migratedRoles: PoolGroupRoles
}
/**
 * The post-migration runbook (12 §4, N1): `migratePoolGroup` when the group is at version 1, then
 * `grantPoolGroupRole(FEE_COLLECTOR_ROLE, feeCollector)` when it does not hold it yet (the owner
 * signs), then `setPoolGroupFeeRecipient` (the fee collector signs) when no recipient is set, or
 * an explicit `feeRecipient` differs from the one set: a recipient already set is never moved back
 * to the default, so a rerun changes nothing.
 * A step the wallet cannot sign is left in `followUps`, so the owner and the collector can each run
 * it in turn.
 */
export type PoolGroupMigrationRunbookParams = PoolGroupRef &
  PoolGroupBatchOptions & {
    /** Who holds `FEE_COLLECTOR_ROLE`; defaults to the group owner. */
    feeCollector?: string
    /** The fee recipient; defaults to `feeCollector`, and is written only when none is set. */
    feeRecipient?: string
  }
/** Result of `runPoolGroupMigrationRunbook`. */
export type PoolGroupMigrationRunbookResult = {
  /** The landed transactions, in order. */
  transactions: PoolGroupExecuteResult['transactions']
  /** The runbook steps it ran. */
  ran: ('migratePoolGroup' | 'grantPoolGroupRole' | 'setPoolGroupFeeRecipient')[]
  /** What is left: steps another signer runs, and the optional revokes of migration-only grants. */
  followUps: PoolGroupFollowUp[]
}

/** `set_group_fee_recipient`. A `FEE_COLLECTOR_ROLE` holder only (N1); never the default key, never cleared. */
export type SetPoolGroupFeeRecipientParams = PoolGroupWriteParams & {
  /** The wallet that receives leaving members' in-token fee vault balances (its token accounts). */
  feeRecipient: string
}

/**
 * `set_router` on members' pool `State`s (EVM `setMultiTokenPoolRouter`). On Solana each member's
 * `State` keeps its own Router, and the program lets only its upgrade authority change it, and only
 * on pools that authority also owns (`allowed_admin_modify_token_pool`).
 */
export type SolanaSetMultiTokenPoolRouterParams = PoolGroupWriteParams & {
  /** The members whose `State` points at the new Router; each a member of this pool group. */
  tokenAddresses: string[]
  /** The new Router program. */
  router: string
  /**
   * Lanes (member, chain) whose outbound the new Router closes: it has no 2.0 lane to a chain the
   * current Router sends to. Each such lane must be listed, as EVM's `confirmClosing`.
   */
  confirmClosing?: MultiTokenPoolLaneKey[]
}

/** `set_rmn` on members' pool `State`s: Solana only (an EVM pool's RMN proxy is immutable). */
export type SetPoolGroupMemberRmnParams = PoolGroupWriteParams & {
  /** The members whose `State` points at the new RMN Remote; each a member of this pool group. */
  tokenAddresses: string[]
  /** The new RMN Remote program. */
  rmnRemote: string
}

/** `set_group_settings`. Owner. Always writes `maxBpsFee` and `openMembership`: merged, snapshotted. */
export type SetPoolGroupSettingsParams = PoolGroupWriteParams & {
  /** The new fee cap; it can only go down, and not below a fee any chain record or the default charges. */
  maxBpsFee?: number
  /** Whether lane owners join without an approver's signature. */
  openMembership?: boolean
  /** Minimum notice of a scheduled CCV change, in seconds; a decrease applies after the current notice. */
  minCCVActivationDelay?: number | bigint
  /** `null` clears. The table must be active and frozen. */
  hookLookupTable?: string | null
}

/**
 * `transfer_group_ownership` (OZ `beginDefaultAdminTransfer`). Owner. Schedules the transfer after
 * the admin delay in force; replaces a pending one. `proposedOwner: null` schedules a renounce,
 * completed by `renouncePoolGroupOwnership`.
 */
export type TransferPoolGroupOwnershipParams = PoolGroupWriteParams & {
  /** The proposed owner; it accepts with `acceptPoolGroupOwnership` once the delay passed. `null` = renounce. */
  proposedOwner: string | null
}
/** Result fields of `transferPoolGroupOwnership`. */
export type TransferPoolGroupOwnershipResult = {
  /** Unix time the transfer (or renounce) completes after, at the delay read now (`notBefore` - 1). */
  acceptAfter: bigint
}

/** `accept_group_ownership`. The proposed owner, once the admin delay passed. Roles are kept; nothing is reset. */
export type AcceptPoolGroupOwnershipParams = PoolGroupWriteParams
/** `cancel_group_ownership_transfer` (OZ `cancelDefaultAdminTransfer`). Owner; refused when none is pending. */
export type CancelPoolGroupOwnershipTransferParams = PoolGroupWriteParams
/**
 * `change_group_admin_delay(Some(delay))` (OZ `changeDefaultAdminDelay`). Owner. An increase
 * applies after `min(delay, 5 days)`, a decrease after the difference.
 */
export type ChangePoolGroupAdminDelayParams = PoolGroupWriteParams & {
  /** The new admin delay, in seconds. */
  delay: bigint
}
/** Result fields of `changePoolGroupAdminDelay`. */
export type ChangePoolGroupAdminDelayResult = {
  /** Unix time the new delay applies after, as read now. */
  appliesAfter: bigint
}
/** `change_group_admin_delay(None)` (OZ `rollbackDefaultAdminDelay`). Owner; refused with no pending change. */
export type RollbackPoolGroupAdminDelayParams = PoolGroupWriteParams
/**
 * `renounce_group_ownership` (OZ `renounceRole(DEFAULT_ADMIN_ROLE)`). Owner, after a renounce
 * scheduled with `transferPoolGroupOwnership({ proposedOwner: null })` and the delay, and only with
 * a fee recipient set. Irreversible: nobody grants, revokes or pauses as owner again; the holders
 * keep their roles.
 */
export type RenouncePoolGroupOwnershipParams = PoolGroupWriteParams

/** Unsigned params of `createPoolGroup` (no `expectedSnapshot`: the group is new). */
export type GenerateCreatePoolGroupParams = SolanaGenerateParams<
  CreatePoolGroupParams & PoolGroupGenerateBatchOptions
>
/** Unsigned result of `createPoolGroup`. */
export type GenerateCreatePoolGroupResult = PoolGroupUnsignedResult & CreatePoolGroupResult
/** Signed params of `createPoolGroup`. */
export type ExecuteCreatePoolGroupParams = SolanaExecuteParams<CreatePoolGroupParams>
/** Signed result of `createPoolGroup`. */
export type ExecuteCreatePoolGroupResult = PoolGroupExecuteResult & CreatePoolGroupResult

/** Unsigned params of `setPoolGroupSettings` (`set_group_settings`). */
export type GenerateSetPoolGroupSettingsParams = SolanaGenerateParams<
  SetPoolGroupSettingsParams & PoolGroupGenerateBatchOptions
>
/** Unsigned result of `setPoolGroupSettings`. */
export type GenerateSetPoolGroupSettingsResult = PoolGroupUnsignedResult
/** Signed params of `setPoolGroupSettings`; durable nonces are refused here. */
export type ExecuteSetPoolGroupSettingsParams = SolanaExecuteParams<SetPoolGroupSettingsParams>
/** Signed result of `setPoolGroupSettings`. */
export type ExecuteSetPoolGroupSettingsResult = PoolGroupExecuteResult

/** Unsigned params of `transferPoolGroupOwnership` (`transfer_group_ownership`). */
export type GenerateTransferPoolGroupOwnershipParams = SolanaGenerateParams<
  TransferPoolGroupOwnershipParams & PoolGroupGenerateBatchOptions
>
/** Unsigned result of `transferPoolGroupOwnership`. */
export type GenerateTransferPoolGroupOwnershipResult = PoolGroupUnsignedResult &
  TransferPoolGroupOwnershipResult
/** Signed params of `transferPoolGroupOwnership`; durable nonces are refused here. */
export type ExecuteTransferPoolGroupOwnershipParams =
  SolanaExecuteParams<TransferPoolGroupOwnershipParams>
/** Signed result of `transferPoolGroupOwnership`. */
export type ExecuteTransferPoolGroupOwnershipResult = PoolGroupExecuteResult &
  TransferPoolGroupOwnershipResult

/** Unsigned params of `acceptPoolGroupOwnership` (`accept_group_ownership`). */
export type GenerateAcceptPoolGroupOwnershipParams = SolanaGenerateParams<
  AcceptPoolGroupOwnershipParams & PoolGroupGenerateBatchOptions
>
/** Unsigned result of `acceptPoolGroupOwnership`. */
export type GenerateAcceptPoolGroupOwnershipResult = PoolGroupUnsignedResult
/** Signed params of `acceptPoolGroupOwnership`; durable nonces are refused here. */
export type ExecuteAcceptPoolGroupOwnershipParams =
  SolanaExecuteParams<AcceptPoolGroupOwnershipParams>
/** Signed result of `acceptPoolGroupOwnership`. */
export type ExecuteAcceptPoolGroupOwnershipResult = PoolGroupExecuteResult

/** Unsigned params of `grantPoolGroupRole`. */
export type GenerateGrantPoolGroupRoleParams = SolanaGenerateParams<
  GrantPoolGroupRoleParams & PoolGroupGenerateBatchOptions
>
/** Unsigned result of `grantPoolGroupRole`. */
export type GenerateGrantPoolGroupRoleResult = PoolGroupUnsignedResult
/** Signed params of `grantPoolGroupRole`; durable nonces are refused here. */
export type ExecuteGrantPoolGroupRoleParams = SolanaExecuteParams<GrantPoolGroupRoleParams>
/** Signed result of `grantPoolGroupRole`. */
export type ExecuteGrantPoolGroupRoleResult = PoolGroupExecuteResult

/** Unsigned params of `revokePoolGroupRole`. */
export type GenerateRevokePoolGroupRoleParams = SolanaGenerateParams<
  RevokePoolGroupRoleParams & PoolGroupGenerateBatchOptions
>
/** Unsigned result of `revokePoolGroupRole`. */
export type GenerateRevokePoolGroupRoleResult = PoolGroupUnsignedResult
/** Signed params of `revokePoolGroupRole`; durable nonces are refused here. */
export type ExecuteRevokePoolGroupRoleParams = SolanaExecuteParams<RevokePoolGroupRoleParams>
/** Signed result of `revokePoolGroupRole`. */
export type ExecuteRevokePoolGroupRoleResult = PoolGroupExecuteResult

/** Unsigned params of `renouncePoolGroupRole`. */
export type GenerateRenouncePoolGroupRoleParams = SolanaGenerateParams<
  RenouncePoolGroupRoleParams & PoolGroupGenerateBatchOptions
>
/** Unsigned result of `renouncePoolGroupRole`. */
export type GenerateRenouncePoolGroupRoleResult = PoolGroupUnsignedResult
/** Signed params of `renouncePoolGroupRole`; durable nonces are refused here. */
export type ExecuteRenouncePoolGroupRoleParams = SolanaExecuteParams<RenouncePoolGroupRoleParams>
/** Signed result of `renouncePoolGroupRole`. */
export type ExecuteRenouncePoolGroupRoleResult = PoolGroupExecuteResult

/** Unsigned params of `migratePoolGroup`. */
export type GenerateMigratePoolGroupParams = SolanaGenerateParams<
  MigratePoolGroupParams & PoolGroupGenerateBatchOptions
>
/** Unsigned result of `migratePoolGroup`. */
export type GenerateMigratePoolGroupResult = PoolGroupUnsignedResult & MigratePoolGroupResult
/** Signed params of `migratePoolGroup`; durable nonces are refused here. */
export type ExecuteMigratePoolGroupParams = SolanaExecuteParams<MigratePoolGroupParams>
/** Signed result of `migratePoolGroup`. */
export type ExecuteMigratePoolGroupResult = PoolGroupExecuteResult & MigratePoolGroupResult

/** Unsigned params of `setPoolGroupFeeRecipient`. */
export type GenerateSetPoolGroupFeeRecipientParams = SolanaGenerateParams<
  SetPoolGroupFeeRecipientParams & PoolGroupGenerateBatchOptions
>
/** Unsigned result of `setPoolGroupFeeRecipient`. */
export type GenerateSetPoolGroupFeeRecipientResult = PoolGroupUnsignedResult
/** Signed params of `setPoolGroupFeeRecipient`; durable nonces are refused here. */
export type ExecuteSetPoolGroupFeeRecipientParams =
  SolanaExecuteParams<SetPoolGroupFeeRecipientParams>
/** Signed result of `setPoolGroupFeeRecipient`. */
export type ExecuteSetPoolGroupFeeRecipientResult = PoolGroupExecuteResult

/** Unsigned params of `setMultiTokenPoolRouter` (Solana). */
export type GenerateSetMultiTokenPoolRouterParams = SolanaGenerateParams<
  SolanaSetMultiTokenPoolRouterParams & PoolGroupGenerateBatchOptions
>
/** Unsigned result of `setMultiTokenPoolRouter` (Solana). */
export type GenerateSetMultiTokenPoolRouterResult = PoolGroupUnsignedResult
/** Signed params of `setMultiTokenPoolRouter` (Solana); durable nonces are refused here. */
export type ExecuteSetMultiTokenPoolRouterParams =
  SolanaExecuteParams<SolanaSetMultiTokenPoolRouterParams>
/** Signed result of `setMultiTokenPoolRouter` (Solana). */
export type ExecuteSetMultiTokenPoolRouterResult = PoolGroupExecuteResult

/** Unsigned params of `setPoolGroupMemberRmn`. */
export type GenerateSetPoolGroupMemberRmnParams = SolanaGenerateParams<
  SetPoolGroupMemberRmnParams & PoolGroupGenerateBatchOptions
>
/** Unsigned result of `setPoolGroupMemberRmn`. */
export type GenerateSetPoolGroupMemberRmnResult = PoolGroupUnsignedResult
/** Signed params of `setPoolGroupMemberRmn`; durable nonces are refused here. */
export type ExecuteSetPoolGroupMemberRmnParams = SolanaExecuteParams<SetPoolGroupMemberRmnParams>
/** Signed result of `setPoolGroupMemberRmn`. */
export type ExecuteSetPoolGroupMemberRmnResult = PoolGroupExecuteResult

/** Unsigned params of `cancelPoolGroupOwnershipTransfer`. */
export type GenerateCancelPoolGroupOwnershipTransferParams = SolanaGenerateParams<
  CancelPoolGroupOwnershipTransferParams & PoolGroupGenerateBatchOptions
>
/** Unsigned result of `cancelPoolGroupOwnershipTransfer`. */
export type GenerateCancelPoolGroupOwnershipTransferResult = PoolGroupUnsignedResult
/** Signed params of `cancelPoolGroupOwnershipTransfer`; durable nonces are refused here. */
export type ExecuteCancelPoolGroupOwnershipTransferParams =
  SolanaExecuteParams<CancelPoolGroupOwnershipTransferParams>
/** Signed result of `cancelPoolGroupOwnershipTransfer`. */
export type ExecuteCancelPoolGroupOwnershipTransferResult = PoolGroupExecuteResult

/** Unsigned params of `changePoolGroupAdminDelay`. */
export type GenerateChangePoolGroupAdminDelayParams = SolanaGenerateParams<
  ChangePoolGroupAdminDelayParams & PoolGroupGenerateBatchOptions
>
/** Unsigned result of `changePoolGroupAdminDelay`. */
export type GenerateChangePoolGroupAdminDelayResult = PoolGroupUnsignedResult &
  ChangePoolGroupAdminDelayResult
/** Signed params of `changePoolGroupAdminDelay`; durable nonces are refused here. */
export type ExecuteChangePoolGroupAdminDelayParams =
  SolanaExecuteParams<ChangePoolGroupAdminDelayParams>
/** Signed result of `changePoolGroupAdminDelay`. */
export type ExecuteChangePoolGroupAdminDelayResult = PoolGroupExecuteResult &
  ChangePoolGroupAdminDelayResult

/** Unsigned params of `rollbackPoolGroupAdminDelay`. */
export type GenerateRollbackPoolGroupAdminDelayParams = SolanaGenerateParams<
  RollbackPoolGroupAdminDelayParams & PoolGroupGenerateBatchOptions
>
/** Unsigned result of `rollbackPoolGroupAdminDelay`. */
export type GenerateRollbackPoolGroupAdminDelayResult = PoolGroupUnsignedResult
/** Signed params of `rollbackPoolGroupAdminDelay`; durable nonces are refused here. */
export type ExecuteRollbackPoolGroupAdminDelayParams =
  SolanaExecuteParams<RollbackPoolGroupAdminDelayParams>
/** Signed result of `rollbackPoolGroupAdminDelay`. */
export type ExecuteRollbackPoolGroupAdminDelayResult = PoolGroupExecuteResult

/** Unsigned params of `renouncePoolGroupOwnership`. */
export type GenerateRenouncePoolGroupOwnershipParams = SolanaGenerateParams<
  RenouncePoolGroupOwnershipParams & PoolGroupGenerateBatchOptions
>
/** Unsigned result of `renouncePoolGroupOwnership`. */
export type GenerateRenouncePoolGroupOwnershipResult = PoolGroupUnsignedResult
/** Signed params of `renouncePoolGroupOwnership`; durable nonces are refused here. */
export type ExecuteRenouncePoolGroupOwnershipParams =
  SolanaExecuteParams<RenouncePoolGroupOwnershipParams>
/** Signed result of `renouncePoolGroupOwnership`. */
export type ExecuteRenouncePoolGroupOwnershipResult = PoolGroupExecuteResult

// ─── S3b: chain records, the default, named policies ─────────────────────────────────────────

/**
 * A section write (2h: one section per policy type). Fields are partial: omitted fields keep the
 * target record's current value (read and merged). SECURITY is written only through the CCV
 * schedule and hook ops. A default (group or policy) has no `connection` or `remotePool`
 * (`NoDefaultForPolicyType`): write them per chain record.
 */
export type PoolGroupSectionUpdate =
  | {
      /** CONNECTION: the allowed finality (`CONFIG_ROLE` only when it changes, EVM token profile). */
      recordType: 'connection'
      /** The allowed finality. */
      allowedFinality: FinalityAllowed
    }
  | {
      /**
       * REMOTE_POOL: the pools every lane on the record trusts and the format they send. A record
       * gains pools only in `'long'` (G8, `LegacyPoolDataOnPolicyRecord`); record pools never accept
       * legacy pool data.
       */
      recordType: 'remotePool'
      /** The pools, in the remote chain's spelling, replaced in full; kept when omitted. */
      remotePools?: string[]
      /** The pool data the lanes send; the record's when omitted. */
      poolDataFormat?: PoolDataFormat
    }
  | {
      /** FEE: prices, BPS fees (below 10,000 and within the group's cap) and `isEnabled`. */
      recordType: 'fee'
      /** USD surcharge under standard finality, in cents. */
      finalityFeeUSDCents?: number
      /** USD surcharge under faster-than-finality, in cents. */
      fastFinalityFeeUSDCents?: number
      /** BPS fee under standard finality. */
      finalityTransferFeeBps?: number
      /** BPS fee under faster-than-finality. */
      fastFinalityTransferFeeBps?: number
      /** Whether the fee applies. */
      isEnabled?: boolean
    }
  | {
      /** DEST_OVERHEAD: `(0, 0)` (cleared), or a non-zero gas overhead with at least 32 bytes. */
      recordType: 'destOverhead'
      /** Destination gas overhead. */
      destGasOverhead?: number
      /** Destination bytes overhead. */
      destBytesOverhead?: number
    }
  | {
      /** RATE_LIMIT. Edits do not refill the buckets. */
      recordType: 'rateLimit'
      /** The buckets to write; each replaces that bucket. */
      rateLimit: Partial<PoolGroupRateLimitSection>
    }

/** `add_group_chain`. `CONFIG_ROLE`, `POLICY_ROLE`, or all six type roles (a record carries every class). A copy of the default, lanes off. */
export type AddPoolGroupChainParams = PoolGroupWriteParams & {
  /** The remote chain. */
  remoteChainSelector: bigint
}
/** `remove_group_chain`. `CONFIG_ROLE`, `POLICY_ROLE`, or all six type roles. Needs `memberLaneCount == 0`; rent goes to the owner (the signer after a renounce). */
export type RemovePoolGroupChainParams = PoolGroupWriteParams & {
  /** The remote chain. */
  remoteChainSelector: bigint
}
/** `set_group_chain_policy`. `CONFIG_ROLE`, `POLICY_ROLE`, or the type roles of the fields it changes (every type role of the class when detaching; a finality change is `CONFIG_ROLE`'s). Merged with the record's current section. */
export type SetPoolGroupChainPolicyParams = PoolGroupWriteParams & {
  /** The chain record's chain. */
  remoteChainSelector: bigint
  /** The section to write. */
  section: PoolGroupSectionUpdate
  /** Required when the class still inherits the group default: the write detaches it, so later default writes no longer reach this chain. */
  detachFromPoolGroupDefault?: boolean
  /**
   * A `remotePool` removal on a record whose pools were flagged for legacy data leaves lanes
   * converted by `migratePoolGroupLanes` trusting the removed pool (their copy): `true` adds each
   * such lane's inline `remotePools` removal to the result (`REMOTE_POOL_ROLE` on each lane; list
   * the dropped pools in `confirmDropped`). Default `false`: a warning and a follow-up per lane.
   */
  fanOutRemovals?: boolean
}
/** `inherit_group_default`. `CONFIG_ROLE`, `POLICY_ROLE`, or the type's role. Only `fee`, `destOverhead` and `rateLimit`: Connection and RemotePool have no default, SECURITY is scheduled. */
export type InheritPoolGroupDefaultParams = PoolGroupWriteParams & {
  /** The chain record's chain. */
  remoteChainSelector: bigint
  /** The type to follow the default again (copied now). */
  recordType: LaneRecordType
}
/** `set_group_default`. `CONFIG_ROLE`, `POLICY_ROLE`, or the type roles of the fields it changes (a finality change is `CONFIG_ROLE`'s). Merged with the current default; passes every chain record. */
export type SetPoolGroupDefaultParams = PoolGroupWriteParams & {
  /** The section to write. */
  section: PoolGroupSectionUpdate
}
/** `create_policy`. `CONFIG_ROLE`, `POLICY_ROLE`, or the role of every type it carries. The id is `nextPolicyId` read now. */
export type CreatePoolGroupPolicyParams = PoolGroupWriteParams & {
  /** The policy types the policy carries; at least one. */
  recordTypes: LaneRecordType[]
  /**
   * The decimals the policy's RATE_LIMIT records count in (an integer 0-255): required exactly
   * when `recordTypes` lists `rateLimit` (`RateLimitDecimalsRequired`).
   */
  rateLimitDecimals?: number
}
/** Result fields of `createPoolGroupPolicy`. */
export type CreatePoolGroupPolicyResult = {
  /** The new policy's id. */
  policyId: number
  /** Its `Policy` PDA. */
  policyAddress: string
}
/** Ref to one named policy. */
export type PoolGroupPolicyRef = PoolGroupWriteParams & {
  /** The policy id. */
  policyId: number
}
/** `close_policy`. `CONFIG_ROLE`, `POLICY_ROLE`, or every type role of its classes. Needs no chain records; rent goes to the owner. */
export type ClosePoolGroupPolicyParams = PoolGroupPolicyRef
/** `init_policy_chain_record` / `close_policy_chain_record`. `CONFIG_ROLE`, `POLICY_ROLE`, or every type role of the policy's classes. */
export type PoolGroupPolicyChainParams = PoolGroupPolicyRef & {
  /** The record's chain. */
  remoteChainSelector: bigint
}
/** `edit_policy_chain_record`. `CONFIG_ROLE`, `POLICY_ROLE`, or the type roles of the fields it changes. Merged; detaching from the policy default is explicit. */
export type EditPoolGroupPolicyChainRecordParams = PoolGroupPolicyChainParams & {
  /** The section to write; the policy must carry its class. */
  section: PoolGroupSectionUpdate
  /** Required when the class still follows the policy default. */
  detachFromPolicyDefault?: boolean
  /**
   * A `remotePool` removal on a record whose pools were flagged for legacy data leaves lanes
   * converted by `migratePoolGroupLanes` trusting the removed pool (their copy): `true` adds each
   * such lane's inline `remotePools` removal to the result (`REMOTE_POOL_ROLE` on each lane; list
   * the dropped pools in `confirmDropped`). Default `false`: a warning and a follow-up per lane.
   */
  fanOutRemovals?: boolean
}
/** `set_policy_default`. `CONFIG_ROLE`, `POLICY_ROLE`, or the type roles of the fields it changes. Merged; passes every chain record of the policy. */
export type SetPoolGroupPolicyDefaultParams = PoolGroupPolicyRef & {
  /** The section to write; the policy must carry its class. */
  section: PoolGroupSectionUpdate
}
/** Where a lane takes one policy type from, as an assignment. */
export type PoolGroupClassSourceInputEntry =
  | {
      /** The lane's own value. */
      kind: 'inline'
    }
  | {
      /** The group chain record (the default). */
      kind: 'default'
    }
  | {
      /** A named policy's chain record. */
      kind: 'policy'
      /** The policy id. */
      policyId: number
    }
/** Where a lane should take each of the six policy types from. */
export type PoolGroupTypeSource = Record<LaneRecordType, PoolGroupClassSourceInputEntry>
/**
 * The record whose pools a lane trusts besides its own while its RemotePool is inline (EVM inline
 * remote pool record with a trust record): none, the group chain record, or a named policy's record
 * (which must carry `remotePool`).
 */
export type PoolGroupTrustedPoolsSource =
  | {
      /** No record: only the lane's own pools. */
      kind: 'none'
    }
  | {
      /** The group chain record. */
      kind: 'default'
    }
  | {
      /** A named policy's chain record. */
      kind: 'policy'
      /** The policy id. */
      policyId: number
    }
/**
 * `assign_lane_policies`. A `CONFIG_ROLE` or `TOKEN_MANAGER_ROLE` holder, or the role of every type
 * whose source changes (`token_gate`; `REMOTE_POOL_ROLE` for a trust change); no lane owner signs.
 * Every lane must be at tail revision 1 (`LaneNotMigrated`: run the migration first). A lane moving
 * RATE_LIMIT onto a record gets a group-governed fast-finality override, created empty when missing:
 * its rent is the authority's, donated, and follows the lane.
 */
export type AssignPoolGroupLanePoliciesParams = PoolGroupWriteParams & {
  /** The lanes' chain. */
  remoteChainSelector: bigint
  /** The lanes' mints; linked to this group. */
  tokenAddresses: string[]
  /** The sources, applied to every lane. */
  typeSource: PoolGroupTypeSource
  /**
   * The trust record, set on every lane (RemotePool must be inline). Omitted: each lane keeps its
   * own (cleared by the program when RemotePool leaves inline).
   */
  trustedPoolsSource?: PoolGroupTrustedPoolsSource
  /**
   * Inline default buckets to write in the same transaction as the assignment, for lanes whose
   * RATE_LIMIT moves inline here (`typeSource.rateLimit` inline). The program refuses an inline
   * bucket write while RATE_LIMIT comes from a record (`RateLimitFromGroup`), and the move applies
   * the lane's stored inline buckets, so a later write would leave the lane on those (often
   * disabled) buckets in between. Each entry adds a `set_member_lane_inline` (`RateLimitBucket`)
   * after the assignment; the authority needs `RATE_LIMIT_ROLE` (or `CONFIG_ROLE` /
   * `TOKEN_MANAGER_ROLE`) too. A config equal to the stored one is not refilled.
   */
  inlineRateLimitBuckets?: {
    /** The lane's mint; one of `tokenAddresses`. */
    tokenAddress: string
    /** The bucket's direction. */
    direction: 'outbound' | 'inbound'
    /** Its config, in the mint's own units. */
    config: RateLimitConfig
    /**
     * The lane's fast-finality bucket (in its FTF override) instead of the default one (S9 §3.3):
     * the binding planner writes the FTF pair with the default pair, so the moved lane's FTF limit
     * never follows a stale stored config.
     */
    fastFinality?: boolean
  }[]
}
/**
 * `set_policy_rate_limit_bucket`: one bucket of a RATE_LIMIT record, the others kept; a bucket
 * whose config changes is refilled on each lane, an unchanged one is kept. `CONFIG_ROLE`,
 * `POLICY_ROLE` or `RATE_LIMIT_ROLE`. A default write (no `remoteChainSelector`) reaches every
 * chain record that follows the default for RATE_LIMIT.
 */
export type SetPoolGroupPolicyRateLimitBucketParams = PoolGroupWriteParams & {
  /** A named policy's record (or default); omitted, the group's. */
  policyId?: number
  /** The chain record; omitted, the default. */
  remoteChainSelector?: bigint
  /** The bucket's direction. */
  direction: 'outbound' | 'inbound'
  /** The fast-finality bucket of `direction` instead of its default bucket. */
  fastFinality: boolean
  /** The bucket's config. */
  config: RateLimitConfig
  /**
   * Required for a chain record that follows its default for RATE_LIMIT: the write detaches it,
   * so later default writes no longer reach it.
   */
  detachFromDefault?: boolean
}
/** Unsigned params of `setPoolGroupPolicyRateLimitBucket`. */
export type GenerateSetPoolGroupPolicyRateLimitBucketParams = SolanaGenerateParams<
  SetPoolGroupPolicyRateLimitBucketParams & PoolGroupGenerateBatchOptions
>
/** Unsigned result of `setPoolGroupPolicyRateLimitBucket`. */
export type GenerateSetPoolGroupPolicyRateLimitBucketResult = PoolGroupUnsignedResult
/** Signed params of `setPoolGroupPolicyRateLimitBucket`; durable nonces are refused here. */
export type ExecuteSetPoolGroupPolicyRateLimitBucketParams =
  SolanaExecuteParams<SetPoolGroupPolicyRateLimitBucketParams>
/** Signed result of `setPoolGroupPolicyRateLimitBucket`. */
export type ExecuteSetPoolGroupPolicyRateLimitBucketResult = PoolGroupExecuteResult
/** `reset_lane_buckets`. `CONFIG_ROLE`, `POLICY_ROLE` or `RATE_LIMIT_ROLE`. Refills lanes to their RATE_LIMIT record's capacities. */
export type ResetPoolGroupLaneBucketsParams = PoolGroupWriteParams & {
  /** The lanes' chain. */
  remoteChainSelector: bigint
  /** The lanes' mints; each must take RATE_LIMIT from the target record. */
  tokenAddresses: string[]
  /**
   * The named policy whose record the lanes take RATE_LIMIT from; omitted, the group default;
   * `'bySource'`, each lane's own RATE_LIMIT record (the lanes are grouped by it).
   */
  policyId?: number | 'bySource'
}
/** What `resetPoolGroupLaneBuckets` refills. */
export type ResetPoolGroupLaneBucketsResult = {
  /** The resets, per RATE_LIMIT source. */
  resets: {
    /** The source whose capacities the buckets refill to. */
    source:
      | 'group'
      | {
          /** The named policy. */
          policyId: number
        }
    /** The lanes' mints. */
    tokenAddresses: string[]
  }[]
  /** Every bucket refilled, per lane (a refill is a loosening the caller chose). */
  refills: (PoolGroupLaneKey & {
    /** The buckets: the default ones, and the FTF ones when the lane has an override. */
    buckets: ('outbound' | 'inbound' | 'ftfOutbound' | 'ftfInbound')[]
  })[]
}

/** Unsigned params of `addPoolGroupChain` (`add_group_chain`). */
export type GenerateAddPoolGroupChainParams = SolanaGenerateParams<
  AddPoolGroupChainParams & PoolGroupGenerateBatchOptions
>
/** Unsigned result of `addPoolGroupChain`. */
export type GenerateAddPoolGroupChainResult = PoolGroupUnsignedResult
/** Signed params of `addPoolGroupChain`; durable nonces are refused here. */
export type ExecuteAddPoolGroupChainParams = SolanaExecuteParams<AddPoolGroupChainParams>
/** Signed result of `addPoolGroupChain`. */
export type ExecuteAddPoolGroupChainResult = PoolGroupExecuteResult

/** Unsigned params of `removePoolGroupChain` (`remove_group_chain`). */
export type GenerateRemovePoolGroupChainParams = SolanaGenerateParams<
  RemovePoolGroupChainParams & PoolGroupGenerateBatchOptions
>
/** Unsigned result of `removePoolGroupChain`. */
export type GenerateRemovePoolGroupChainResult = PoolGroupUnsignedResult
/** Signed params of `removePoolGroupChain`; durable nonces are refused here. */
export type ExecuteRemovePoolGroupChainParams = SolanaExecuteParams<RemovePoolGroupChainParams>
/** Signed result of `removePoolGroupChain`. */
export type ExecuteRemovePoolGroupChainResult = PoolGroupExecuteResult

/** Unsigned params of `setPoolGroupChainPolicy` (`set_group_chain_policy`). */
export type GenerateSetPoolGroupChainPolicyParams = SolanaGenerateParams<
  SetPoolGroupChainPolicyParams & PoolGroupGenerateBatchOptions
>
/** Unsigned result of `setPoolGroupChainPolicy`. */
export type GenerateSetPoolGroupChainPolicyResult = PoolGroupUnsignedResult
/** Signed params of `setPoolGroupChainPolicy`; durable nonces are refused here. */
export type ExecuteSetPoolGroupChainPolicyParams =
  SolanaExecuteParams<SetPoolGroupChainPolicyParams>
/** Signed result of `setPoolGroupChainPolicy`. */
export type ExecuteSetPoolGroupChainPolicyResult = PoolGroupExecuteResult

/** Unsigned params of `inheritPoolGroupDefault` (`inherit_group_default`). */
export type GenerateInheritPoolGroupDefaultParams = SolanaGenerateParams<
  InheritPoolGroupDefaultParams & PoolGroupGenerateBatchOptions
>
/** Unsigned result of `inheritPoolGroupDefault`. */
export type GenerateInheritPoolGroupDefaultResult = PoolGroupUnsignedResult
/** Signed params of `inheritPoolGroupDefault`; durable nonces are refused here. */
export type ExecuteInheritPoolGroupDefaultParams =
  SolanaExecuteParams<InheritPoolGroupDefaultParams>
/** Signed result of `inheritPoolGroupDefault`. */
export type ExecuteInheritPoolGroupDefaultResult = PoolGroupExecuteResult

/** Unsigned params of `setPoolGroupDefault` (`set_group_default`). */
export type GenerateSetPoolGroupDefaultParams = SolanaGenerateParams<
  SetPoolGroupDefaultParams & PoolGroupGenerateBatchOptions
>
/** Unsigned result of `setPoolGroupDefault`. */
export type GenerateSetPoolGroupDefaultResult = PoolGroupUnsignedResult
/** Signed params of `setPoolGroupDefault`; durable nonces are refused here. */
export type ExecuteSetPoolGroupDefaultParams = SolanaExecuteParams<SetPoolGroupDefaultParams>
/** Signed result of `setPoolGroupDefault`. */
export type ExecuteSetPoolGroupDefaultResult = PoolGroupExecuteResult

/** Unsigned params of `createPoolGroupPolicy` (`create_policy`). */
export type GenerateCreatePoolGroupPolicyParams = SolanaGenerateParams<
  CreatePoolGroupPolicyParams & PoolGroupGenerateBatchOptions
>
/** Unsigned result of `createPoolGroupPolicy`. */
export type GenerateCreatePoolGroupPolicyResult = PoolGroupUnsignedResult &
  CreatePoolGroupPolicyResult
/** Signed params of `createPoolGroupPolicy`; durable nonces are refused here. */
export type ExecuteCreatePoolGroupPolicyParams = SolanaExecuteParams<CreatePoolGroupPolicyParams>
/** Signed result of `createPoolGroupPolicy`. */
export type ExecuteCreatePoolGroupPolicyResult = PoolGroupExecuteResult &
  CreatePoolGroupPolicyResult

/** Unsigned params of `closePoolGroupPolicy` (`close_policy`). */
export type GenerateClosePoolGroupPolicyParams = SolanaGenerateParams<
  ClosePoolGroupPolicyParams & PoolGroupGenerateBatchOptions
>
/** Unsigned result of `closePoolGroupPolicy`. */
export type GenerateClosePoolGroupPolicyResult = PoolGroupUnsignedResult
/** Signed params of `closePoolGroupPolicy`; durable nonces are refused here. */
export type ExecuteClosePoolGroupPolicyParams = SolanaExecuteParams<ClosePoolGroupPolicyParams>
/** Signed result of `closePoolGroupPolicy`. */
export type ExecuteClosePoolGroupPolicyResult = PoolGroupExecuteResult

/** Unsigned params of `initPoolGroupPolicyChainRecord` (`init_policy_chain_record`). */
export type GenerateInitPoolGroupPolicyChainRecordParams = SolanaGenerateParams<
  PoolGroupPolicyChainParams & PoolGroupGenerateBatchOptions
>
/** Unsigned result of `initPoolGroupPolicyChainRecord`. */
export type GenerateInitPoolGroupPolicyChainRecordResult = PoolGroupUnsignedResult
/** Signed params of `initPoolGroupPolicyChainRecord`; durable nonces are refused here. */
export type ExecuteInitPoolGroupPolicyChainRecordParams =
  SolanaExecuteParams<PoolGroupPolicyChainParams>
/** Signed result of `initPoolGroupPolicyChainRecord`. */
export type ExecuteInitPoolGroupPolicyChainRecordResult = PoolGroupExecuteResult

/** Unsigned params of `closePoolGroupPolicyChainRecord` (`close_policy_chain_record`). */
export type GenerateClosePoolGroupPolicyChainRecordParams = SolanaGenerateParams<
  PoolGroupPolicyChainParams & PoolGroupGenerateBatchOptions
>
/** Unsigned result of `closePoolGroupPolicyChainRecord`. */
export type GenerateClosePoolGroupPolicyChainRecordResult = PoolGroupUnsignedResult
/** Signed params of `closePoolGroupPolicyChainRecord`; durable nonces are refused here. */
export type ExecuteClosePoolGroupPolicyChainRecordParams =
  SolanaExecuteParams<PoolGroupPolicyChainParams>
/** Signed result of `closePoolGroupPolicyChainRecord`. */
export type ExecuteClosePoolGroupPolicyChainRecordResult = PoolGroupExecuteResult

/** Unsigned params of `editPoolGroupPolicyChainRecord` (`edit_policy_chain_record`). */
export type GenerateEditPoolGroupPolicyChainRecordParams = SolanaGenerateParams<
  EditPoolGroupPolicyChainRecordParams & PoolGroupGenerateBatchOptions
>
/** Unsigned result of `editPoolGroupPolicyChainRecord`. */
export type GenerateEditPoolGroupPolicyChainRecordResult = PoolGroupUnsignedResult
/** Signed params of `editPoolGroupPolicyChainRecord`; durable nonces are refused here. */
export type ExecuteEditPoolGroupPolicyChainRecordParams =
  SolanaExecuteParams<EditPoolGroupPolicyChainRecordParams>
/** Signed result of `editPoolGroupPolicyChainRecord`. */
export type ExecuteEditPoolGroupPolicyChainRecordResult = PoolGroupExecuteResult

/** Unsigned params of `setPoolGroupPolicyDefault` (`set_policy_default`). */
export type GenerateSetPoolGroupPolicyDefaultParams = SolanaGenerateParams<
  SetPoolGroupPolicyDefaultParams & PoolGroupGenerateBatchOptions
>
/** Unsigned result of `setPoolGroupPolicyDefault`. */
export type GenerateSetPoolGroupPolicyDefaultResult = PoolGroupUnsignedResult
/** Signed params of `setPoolGroupPolicyDefault`; durable nonces are refused here. */
export type ExecuteSetPoolGroupPolicyDefaultParams =
  SolanaExecuteParams<SetPoolGroupPolicyDefaultParams>
/** Signed result of `setPoolGroupPolicyDefault`. */
export type ExecuteSetPoolGroupPolicyDefaultResult = PoolGroupExecuteResult

/** Unsigned params of `assignPoolGroupLanePolicies` (`assign_lane_policies`). */
export type GenerateAssignPoolGroupLanePoliciesParams = SolanaGenerateParams<
  AssignPoolGroupLanePoliciesParams & PoolGroupGenerateBatchOptions
>
/** Unsigned result of `assignPoolGroupLanePolicies`. */
export type GenerateAssignPoolGroupLanePoliciesResult = PoolGroupUnsignedResult
/** Signed params of `assignPoolGroupLanePolicies`; durable nonces are refused here. */
export type ExecuteAssignPoolGroupLanePoliciesParams =
  SolanaExecuteParams<AssignPoolGroupLanePoliciesParams>
/** Signed result of `assignPoolGroupLanePolicies`. */
export type ExecuteAssignPoolGroupLanePoliciesResult = PoolGroupExecuteResult

/** Unsigned params of `resetPoolGroupLaneBuckets` (`reset_lane_buckets`). */
export type GenerateResetPoolGroupLaneBucketsParams = SolanaGenerateParams<
  ResetPoolGroupLaneBucketsParams & PoolGroupGenerateBatchOptions
>
/** Unsigned result of `resetPoolGroupLaneBuckets`. */
export type GenerateResetPoolGroupLaneBucketsResult = PoolGroupUnsignedResult &
  ResetPoolGroupLaneBucketsResult
/** Signed params of `resetPoolGroupLaneBuckets`; durable nonces are refused here. */
export type ExecuteResetPoolGroupLaneBucketsParams =
  SolanaExecuteParams<ResetPoolGroupLaneBucketsParams>
/** Signed result of `resetPoolGroupLaneBuckets`. */
export type ExecuteResetPoolGroupLaneBucketsResult = PoolGroupExecuteResult &
  ResetPoolGroupLaneBucketsResult

// ─── S4: pauses, CCVs, hooks ─────────────────────────────────────────────────────────────────

/** `set_group_pause`: sets or clears the pool group pause. */
export type SetPoolGroupPauseParams = PoolGroupWriteParams & {
  /** `true` to pause every lane of the group, `false` to lift the group pause. */
  paused: boolean
  /**
   * The (member, chain) pairs a lift re-opens that have no lane yet: on every chain record whose
   * driven lanes run again, each member it admits that lists the chain and has no lane there
   * (materializable live by anyone after the lift). A lift is refused unless each is listed here;
   * sealed into the snapshot. Members whose lane exists are not asked: their lanes go live under
   * the write guard's live check.
   */
  acknowledgeLiveAdmission?: PoolGroupLaneKey[]
}
/** `set_group_chain_pause`. Omitted directions keep their flag (merged, snapshotted). */
export type SetPoolGroupChainPauseParams = PoolGroupWriteParams & {
  /** The chain record. */
  remoteChainSelector: bigint
  /** The outbound flag; kept when omitted. */
  pausedOutbound?: boolean
  /** The inbound flag; kept when omitted. */
  pausedInbound?: boolean
  /**
   * The (member, chain) pairs a lift re-opens that have no lane yet: when the record's driven
   * lanes run again (both directions were paused), each member it admits that lists the chain and
   * has no lane there (materializable live by anyone after the lift). A lift is refused unless
   * each is listed here; sealed into the snapshot. Members whose lane exists are not asked: their
   * lanes go live under the write guard's live check.
   */
  acknowledgeLiveAdmission?: PoolGroupLaneKey[]
}
/** `set_lane_pause`. Omitted directions keep their flag per lane. */
export type SetPoolGroupLanePauseParams = PoolGroupWriteParams & {
  /** The mint whose lanes are set. */
  tokenAddress: string
  /** The lanes' chains, each once. */
  remoteChainSelectors: bigint[]
  /** The outbound flag; each lane keeps its own when omitted. */
  pausedOutbound?: boolean
  /** The inbound flag; each lane keeps its own when omitted. */
  pausedInbound?: boolean
}
/**
 * `set_token_pause` (2h G9): the token-wide pause of mints in the pool group, per direction, kept in
 * a tail of each mint's pool `State`. Setting needs the owner or `PAUSER_ROLE`, clearing the owner
 * or `UNPAUSER_ROLE`. A mint needs a relationship with the group: its membership, a lane linked to
 * the group, or its token owner co-signing (`tokenOwner`, a pause before join). The `State` holds
 * one group's pause: taking it from another group that pauses the mint needs the token owner too.
 * Transfers check it on the mint's lanes linked to this group only; fee quotes ignore it. Clearing
 * a direction makes those lanes live: they must pass the lane check.
 */
export type SetPoolGroupTokenPauseParams = PoolGroupWriteParams & {
  /** The mints, each once. */
  tokenAddresses: string[]
  /** Pause (`true`) or clear (`false`) outbound; not written when omitted. */
  pausedOutbound?: boolean
  /** Pause (`true`) or clear (`false`) inbound; not written when omitted. */
  pausedInbound?: boolean
  /**
   * The mints' token owners (their pool `State`'s owner), co-signing for mints that have no
   * relationship with the group yet, or whose pause another group holds: one owner, or several
   * (mints are packed per owner, one co-signer per transaction).
   */
  tokenOwner?: string | string[]
}
/** What `setPoolGroupTokenPause` leaves to other signers. */
export type SetPoolGroupTokenPauseResult = {
  /**
   * The co-signing token owners other than `authority`, each with its mints: their transactions
   * list them in `requiredSigners`, so each owner signs its own.
   */
  otherActorSteps: {
    /** The token owner. */
    signer: string
    /** Its mints. */
    tokenAddresses: string[]
  }[]
}
/**
 * The SECURITY target rule: neither field is the group default; `remoteChainSelector` alone is that
 * chain record; `policyId` alone is the named policy's default; both is that policy's chain record.
 */
export type PoolGroupSecurityTarget = {
  /** The chain record. */
  remoteChainSelector?: bigint
  /** The named policy (must carry SECURITY). */
  policyId?: number
}
/** CCV lists; `'default'` is `INCLUDE_DEFAULT_CCVS`. */
export type PoolGroupCCVLists = {
  /** Outbound CCVs (base58), `'default'` for the lane defaults. */
  outbound: string[]
  /** Inbound CCVs (base58), `'default'` for the lane defaults. */
  inbound: string[]
}
/** `schedule_group_ccvs`. */
export type SchedulePoolGroupCCVsParams = PoolGroupWriteParams &
  PoolGroupSecurityTarget &
  PoolGroupCCVLists &
  (
    | {
        /** A wallet executes the transaction. */
        budget?: SolanaTxBudget & {
          /** The wallet executes. */
          executor?: 'wallet'
        }
        /** Unix seconds; defaults to the earliest allowed plus `approvalWindowSeconds`. */
        activatesAt?: bigint
        /** Seconds between building and landing; defaults to 60. */
        approvalWindowSeconds?: number
      }
    | {
        /** A Squads vault executes: the time is checked at execution, so `activatesAt` is required. */
        budget: SolanaTxBudget & {
          /** A Squads v4 vault executes. */
          executor: 'squads-v4'
        }
        /** Unix seconds, at least the group's minimum notice after the proposal executes. */
        activatesAt: bigint
        /** Not with `activatesAt`. */
        approvalWindowSeconds?: never
      }
    | {
        /** A Squads vault executes: the time is checked at execution. */
        budget: SolanaTxBudget & {
          /** A Squads v4 vault executes. */
          executor: 'squads-v4'
        }
        /** Seconds the approvals may take; `activatesAt` is the earliest allowed plus this. */
        approvalWindowSeconds: number
        /** Not with `approvalWindowSeconds`. */
        activatesAt?: never
      }
  )
/** Result fields of `schedulePoolGroupCCVs`. */
export type SchedulePoolGroupCCVsResult = {
  /** When the scheduled set activates (unix seconds). */
  activatesAt: bigint
}
/** `activate_group_ccvs_now`. */
export type ActivatePoolGroupCCVsNowParams = PoolGroupWriteParams &
  PoolGroupSecurityTarget &
  PoolGroupCCVLists
/** `set_allow_dropping_default_ccvs`. Refused on a record that still inherits SECURITY. */
export type SetPoolGroupAllowDroppingDefaultCCVsParams = PoolGroupWriteParams &
  PoolGroupSecurityTarget & {
    /** Whether later schedules may leave out `'default'`. */
    allow: boolean
  }
/** `reset_policy_security`. */
export type ResetPoolGroupPolicySecurityParams = PoolGroupWriteParams & {
  /** The named SECURITY policy. */
  policyId: number
}
/** `sync_group_ccvs`. Without `tokenAddresses`, every lane on the record not yet synced. */
export type SyncPoolGroupCCVsParams = PoolGroupWriteParams & {
  /** The chain record. */
  remoteChainSelector: bigint
  /** The lanes' mints; defaults to every lane on the record not yet synced. */
  tokenAddresses?: string[]
}
/** `sync_policy_ccvs`. */
export type SyncPoolGroupPolicyCCVsParams = SyncPoolGroupCCVsParams & {
  /** The named SECURITY policy. */
  policyId: number
}
/** `create_allowlist`. */
export type CreatePoolGroupAllowlistParams = PoolGroupWriteParams & {
  /** The list id (base58); defaults to a fresh random key. */
  listId?: string
  /** Whether the list is checked; fixed for life. */
  enabled: boolean
  /** The list admin. */
  admin: string
}
/** `create_blocklist`. Shared by every pool group of the program. */
export type CreatePoolGroupBlocklistParams = PoolGroupProgramRef &
  PoolGroupBatchOptions & {
    /** The list id (base58); defaults to a fresh random key. */
    blocklistId?: string
    /** The list admin. */
    admin: string
    /** The creator, who seeds the address and pays; defaults to `payer`. */
    creator?: string
  }
/** Result fields of the list creations. */
export type CreatePoolGroupListResult = {
  /** The list. */
  listAddress: string
  /** Its id. */
  listId: string
}
/** `apply_list_updates`. Existing adds and absent removes are dropped before packing. */
export type ApplyPoolGroupListUpdatesParams = PoolGroupProgramRef &
  PoolGroupBatchOptions & {
    /** The list. */
    list: string
    /** Addresses to add: base58 senders (allowlist); base58 or 0x hex of any family (blocklist). */
    add?: string[]
    /** Addresses to remove, in the same forms. */
    remove?: string[]
    /** The list admin, who pays entry rent; defaults to `payer`. */
    authority?: string
  }
/** `transfer_list_admin`. */
export type TransferPoolGroupListAdminParams = PoolGroupProgramRef &
  PoolGroupBatchOptions & {
    /** The list. */
    list: string
    /** The proposed admin. */
    proposedAdmin: string
    /** The allowlist's pool group, when its owner signs; read from the list when omitted. */
    poolGroupAddress?: string
    /** The list admin, or the pool group owner for an allowlist; defaults to `payer`. */
    authority?: string
  }
/** `accept_list_admin`. */
export type AcceptPoolGroupListAdminParams = PoolGroupProgramRef &
  PoolGroupBatchOptions & {
    /** The list. */
    list: string
    /** The proposed admin; defaults to `payer`. */
    authority?: string
  }
/** `set_hook_config`. `undefined` keeps a list, `null` removes it. */
export type SetPoolGroupHookConfigParams = PoolGroupWriteParams &
  PoolGroupSecurityTarget & {
    /** The allowlist (an enabled allowlist of this pool group). */
    allowlist?: string | null
    /** The blocklist. */
    blocklist?: string | null
    /**
     * 2i P-H a12: an external blocklist (EVM `MultiTokenPoolHooksExternalBlocklist`) instead of a
     * pool blocklist: the list account `list`, owned by `program`, asked once per transfer
     * (`is_blocked`). The record's blocklist becomes the commitment to (program, list), created if
     * missing (the authority pays), so a list later handed to another program matches nothing
     * (`ExternalBlocklistInvalid`). `entries`: per-party entry accounts under the list program;
     * `rawEntry`: also the raw remote address's entry. Not with `blocklist`; needs a 2i program.
     */
    externalBlocklist?: {
      /** The list program (asked through `is_blocked`). */
      program: string
      /** The list account, owned by `program`. */
      list: string
      /** Per-party entry accounts under the list program are passed (entries mode). */
      entries?: boolean
      /** The raw remote address's entry is passed too (entries mode). */
      rawEntry?: boolean
    }
  }
/** `set_policy_engine`. */
export type SetPoolGroupPolicyEngineParams = PoolGroupWriteParams &
  PoolGroupSecurityTarget & {
    /** The engine; `null` removes it. */
    engine: PoolGroupPolicyEngine | null
    /**
     * Skip the old engine's `detach` CPI (an engine that refuses it, or a swap whose transaction
     * would exceed 64 account locks: the old engine keeps its attach record). A new config of the
     * same engine instance (same program and static accounts) never detaches it.
     */
    skipDetach?: boolean
    /**
     * Turning `providesPoolData` on makes every send of each lane drawing SECURITY from the target
     * depend on the engine's answer (M4: no data, or data without the `0x01` marker, fails
     * `EnginePoolDataMissing`): the write is refused unless this lists exactly the live lanes it
     * turns on, or `confirmProvider` is `true`.
     */
    acknowledgeProviderLanes?: PoolGroupLaneKey[]
    /** Accept turning the provider on for every lane drawing SECURITY from the target (M4). */
    confirmProvider?: boolean
    /**
     * The most bytes the provider returns after the marker (SDK-only, Q8; default 512): a lane whose
     * destination bytes overhead is below `192 + pad32(n)` warns.
     */
    expectedPoolDataBytes?: number
    /**
     * Simulate one send of 1 unit per lane the write turns to the provider (`providerLanes`),
     * against the new config: the engine write and the Router's `lockOrBurn` call in one simulated
     * transaction (nothing lands). Each result is in `providerSends`; a refused send does not refuse
     * the write. The simulated sender is the payer, and `budget.lookupTableAddresses` compile the
     * simulated transaction too.
     *
     * Ceiling: the write and a send share one transaction, and a lookup table shrinks its bytes but
     * not its locks (each account counts once either way). On a target with many records (above
     * about 35) the two can exceed Solana's 64 account locks even with the record table; that lane
     * is then `'error'` (the simulation failed), not a verdict. Write the engine on a named policy
     * with fewer records, or check the sends after the write lands.
     */
    simulateProviderSends?: boolean
  }

/** One simulated send of `simulateProviderSends`. */
export type PoolGroupProviderSend = PoolGroupLaneKey & {
  /** `'ok'`: the pool returned its output; `'refused'`: the pool refused it; `'error'`: the simulation itself failed. */
  outcome: 'ok' | 'refused' | 'error'
  /** On `'ok'`: the destination pool data the message would carry (hex). */
  destPoolData?: string
  /** On `'refused'`: the pool's error name (`EnginePoolDataMissing`, ...); on `'error'`: the message. */
  error?: string
}

/** What `setPoolGroupPolicyEngine` leaves. */
export type SetPoolGroupPolicyEngineResult = {
  /**
   * Whether the old engine is detached: `false` without one, with `skipDetach`, or for a new
   * config of the same engine instance (same program and static accounts, program fix round).
   */
  detached: boolean
  /** The live lanes whose sends the write makes draw pool data from the engine (M4). */
  providerLanes: PoolGroupLaneKey[]
  /** With `simulateProviderSends`: one simulated send per provider lane, in their order. */
  providerSends?: PoolGroupProviderSend[]
}

/** Unsigned params of `setPoolGroupPause` (`set_group_pause`). */
export type GenerateSetPoolGroupPauseParams = SolanaGenerateParams<
  SetPoolGroupPauseParams & PoolGroupGenerateBatchOptions
>
/** Unsigned result of `setPoolGroupPause`. */
export type GenerateSetPoolGroupPauseResult = PoolGroupUnsignedResult
/** Signed params of `setPoolGroupPause`; durable nonces are refused here. */
export type ExecuteSetPoolGroupPauseParams = SolanaExecuteParams<SetPoolGroupPauseParams>
/** Signed result of `setPoolGroupPause`. */
export type ExecuteSetPoolGroupPauseResult = PoolGroupExecuteResult

/** Unsigned params of `setPoolGroupChainPause` (`set_group_chain_pause`). */
export type GenerateSetPoolGroupChainPauseParams = SolanaGenerateParams<
  SetPoolGroupChainPauseParams & PoolGroupGenerateBatchOptions
>
/** Unsigned result of `setPoolGroupChainPause`. */
export type GenerateSetPoolGroupChainPauseResult = PoolGroupUnsignedResult
/** Signed params of `setPoolGroupChainPause`; durable nonces are refused here. */
export type ExecuteSetPoolGroupChainPauseParams = SolanaExecuteParams<SetPoolGroupChainPauseParams>
/** Signed result of `setPoolGroupChainPause`. */
export type ExecuteSetPoolGroupChainPauseResult = PoolGroupExecuteResult

/** Unsigned params of `setPoolGroupTokenPause` (`set_token_pause`). */
export type GenerateSetPoolGroupTokenPauseParams = SolanaGenerateParams<
  SetPoolGroupTokenPauseParams & PoolGroupGenerateBatchOptions
>
/** Unsigned result of `setPoolGroupTokenPause`. */
export type GenerateSetPoolGroupTokenPauseResult = PoolGroupUnsignedResult &
  SetPoolGroupTokenPauseResult
/** Signed params of `setPoolGroupTokenPause`; durable nonces are refused here. */
export type ExecuteSetPoolGroupTokenPauseParams = SolanaExecuteParams<SetPoolGroupTokenPauseParams>
/** Signed result of `setPoolGroupTokenPause`. */
export type ExecuteSetPoolGroupTokenPauseResult = PoolGroupExecuteResult &
  SetPoolGroupTokenPauseResult
/** Unsigned params of `setPoolGroupLanePause` (`set_lane_pause`). */
export type GenerateSetPoolGroupLanePauseParams = SolanaGenerateParams<
  SetPoolGroupLanePauseParams & PoolGroupGenerateBatchOptions
>
/** Unsigned result of `setPoolGroupLanePause`. */
export type GenerateSetPoolGroupLanePauseResult = PoolGroupUnsignedResult
/** Signed params of `setPoolGroupLanePause`; durable nonces are refused here. */
export type ExecuteSetPoolGroupLanePauseParams = SolanaExecuteParams<SetPoolGroupLanePauseParams>
/** Signed result of `setPoolGroupLanePause`. */
export type ExecuteSetPoolGroupLanePauseResult = PoolGroupExecuteResult

/** Unsigned params of `schedulePoolGroupCCVs` (`schedule_group_ccvs`). */
export type GenerateSchedulePoolGroupCCVsParams = SolanaGenerateParams<
  SchedulePoolGroupCCVsParams & PoolGroupGenerateBatchOptions
>
/** Unsigned result of `schedulePoolGroupCCVs`. */
export type GenerateSchedulePoolGroupCCVsResult = PoolGroupUnsignedResult &
  SchedulePoolGroupCCVsResult
/** Signed params of `schedulePoolGroupCCVs`; durable nonces are refused here. */
export type ExecuteSchedulePoolGroupCCVsParams = SolanaExecuteParams<SchedulePoolGroupCCVsParams>
/** Signed result of `schedulePoolGroupCCVs`. */
export type ExecuteSchedulePoolGroupCCVsResult = PoolGroupExecuteResult &
  SchedulePoolGroupCCVsResult

/** Unsigned params of `activatePoolGroupCCVsNow` (`activate_group_ccvs_now`). */
export type GenerateActivatePoolGroupCCVsNowParams = SolanaGenerateParams<
  ActivatePoolGroupCCVsNowParams & PoolGroupGenerateBatchOptions
>
/** Unsigned result of `activatePoolGroupCCVsNow`. */
export type GenerateActivatePoolGroupCCVsNowResult = PoolGroupUnsignedResult
/** Signed params of `activatePoolGroupCCVsNow`; durable nonces are refused here. */
export type ExecuteActivatePoolGroupCCVsNowParams =
  SolanaExecuteParams<ActivatePoolGroupCCVsNowParams>
/** Signed result of `activatePoolGroupCCVsNow`. */
export type ExecuteActivatePoolGroupCCVsNowResult = PoolGroupExecuteResult

/** Unsigned params of `setPoolGroupAllowDroppingDefaultCCVs` (`set_allow_dropping_default_ccvs`). */
export type GenerateSetPoolGroupAllowDroppingDefaultCCVsParams = SolanaGenerateParams<
  SetPoolGroupAllowDroppingDefaultCCVsParams & PoolGroupGenerateBatchOptions
>
/** Unsigned result of `setPoolGroupAllowDroppingDefaultCCVs`. */
export type GenerateSetPoolGroupAllowDroppingDefaultCCVsResult = PoolGroupUnsignedResult
/** Signed params of `setPoolGroupAllowDroppingDefaultCCVs`; durable nonces are refused here. */
export type ExecuteSetPoolGroupAllowDroppingDefaultCCVsParams =
  SolanaExecuteParams<SetPoolGroupAllowDroppingDefaultCCVsParams>
/** Signed result of `setPoolGroupAllowDroppingDefaultCCVs`. */
export type ExecuteSetPoolGroupAllowDroppingDefaultCCVsResult = PoolGroupExecuteResult

/** Unsigned params of `resetPoolGroupPolicySecurity` (`reset_policy_security`). */
export type GenerateResetPoolGroupPolicySecurityParams = SolanaGenerateParams<
  ResetPoolGroupPolicySecurityParams & PoolGroupGenerateBatchOptions
>
/** Unsigned result of `resetPoolGroupPolicySecurity`. */
export type GenerateResetPoolGroupPolicySecurityResult = PoolGroupUnsignedResult
/** Signed params of `resetPoolGroupPolicySecurity`; durable nonces are refused here. */
export type ExecuteResetPoolGroupPolicySecurityParams =
  SolanaExecuteParams<ResetPoolGroupPolicySecurityParams>
/** Signed result of `resetPoolGroupPolicySecurity`. */
export type ExecuteResetPoolGroupPolicySecurityResult = PoolGroupExecuteResult

/** Unsigned params of `syncPoolGroupCCVs` (`sync_group_ccvs`). */
export type GenerateSyncPoolGroupCCVsParams = SolanaGenerateParams<
  SyncPoolGroupCCVsParams & PoolGroupGenerateBatchOptions
>
/** Unsigned result of `syncPoolGroupCCVs`. */
export type GenerateSyncPoolGroupCCVsResult = PoolGroupUnsignedResult
/** Signed params of `syncPoolGroupCCVs`; durable nonces are refused here. */
export type ExecuteSyncPoolGroupCCVsParams = SolanaExecuteParams<SyncPoolGroupCCVsParams>
/** Signed result of `syncPoolGroupCCVs`. */
export type ExecuteSyncPoolGroupCCVsResult = PoolGroupExecuteResult

/** Unsigned params of `syncPoolGroupPolicyCCVs` (`sync_policy_ccvs`). */
export type GenerateSyncPoolGroupPolicyCCVsParams = SolanaGenerateParams<
  SyncPoolGroupPolicyCCVsParams & PoolGroupGenerateBatchOptions
>
/** Unsigned result of `syncPoolGroupPolicyCCVs`. */
export type GenerateSyncPoolGroupPolicyCCVsResult = PoolGroupUnsignedResult
/** Signed params of `syncPoolGroupPolicyCCVs`; durable nonces are refused here. */
export type ExecuteSyncPoolGroupPolicyCCVsParams =
  SolanaExecuteParams<SyncPoolGroupPolicyCCVsParams>
/** Signed result of `syncPoolGroupPolicyCCVs`. */
export type ExecuteSyncPoolGroupPolicyCCVsResult = PoolGroupExecuteResult

/** Unsigned params of `createPoolGroupAllowlist` (`create_allowlist`). */
export type GenerateCreatePoolGroupAllowlistParams = SolanaGenerateParams<
  CreatePoolGroupAllowlistParams & PoolGroupGenerateBatchOptions
>
/** Unsigned result of `createPoolGroupAllowlist`. */
export type GenerateCreatePoolGroupAllowlistResult = PoolGroupUnsignedResult &
  CreatePoolGroupListResult
/** Signed params of `createPoolGroupAllowlist`; durable nonces are refused here. */
export type ExecuteCreatePoolGroupAllowlistParams =
  SolanaExecuteParams<CreatePoolGroupAllowlistParams>
/** Signed result of `createPoolGroupAllowlist`. */
export type ExecuteCreatePoolGroupAllowlistResult = PoolGroupExecuteResult &
  CreatePoolGroupListResult

/** Unsigned params of `createPoolGroupBlocklist` (`create_blocklist`). */
export type GenerateCreatePoolGroupBlocklistParams = SolanaGenerateParams<
  CreatePoolGroupBlocklistParams & PoolGroupGenerateBatchOptions
>
/** Unsigned result of `createPoolGroupBlocklist`. */
export type GenerateCreatePoolGroupBlocklistResult = PoolGroupUnsignedResult &
  CreatePoolGroupListResult
/** Signed params of `createPoolGroupBlocklist`; durable nonces are refused here. */
export type ExecuteCreatePoolGroupBlocklistParams =
  SolanaExecuteParams<CreatePoolGroupBlocklistParams>
/** Signed result of `createPoolGroupBlocklist`. */
export type ExecuteCreatePoolGroupBlocklistResult = PoolGroupExecuteResult &
  CreatePoolGroupListResult

/** Unsigned params of `applyPoolGroupListUpdates` (`apply_list_updates`). */
export type GenerateApplyPoolGroupListUpdatesParams = SolanaGenerateParams<
  ApplyPoolGroupListUpdatesParams & PoolGroupGenerateBatchOptions
>
/** Unsigned result of `applyPoolGroupListUpdates`. */
export type GenerateApplyPoolGroupListUpdatesResult = PoolGroupUnsignedResult
/** Signed params of `applyPoolGroupListUpdates`; durable nonces are refused here. */
export type ExecuteApplyPoolGroupListUpdatesParams =
  SolanaExecuteParams<ApplyPoolGroupListUpdatesParams>
/** Signed result of `applyPoolGroupListUpdates`. */
export type ExecuteApplyPoolGroupListUpdatesResult = PoolGroupExecuteResult

/** Unsigned params of `transferPoolGroupListAdmin` (`transfer_list_admin`). */
export type GenerateTransferPoolGroupListAdminParams = SolanaGenerateParams<
  TransferPoolGroupListAdminParams & PoolGroupGenerateBatchOptions
>
/** Unsigned result of `transferPoolGroupListAdmin`. */
export type GenerateTransferPoolGroupListAdminResult = PoolGroupUnsignedResult
/** Signed params of `transferPoolGroupListAdmin`; durable nonces are refused here. */
export type ExecuteTransferPoolGroupListAdminParams =
  SolanaExecuteParams<TransferPoolGroupListAdminParams>
/** Signed result of `transferPoolGroupListAdmin`. */
export type ExecuteTransferPoolGroupListAdminResult = PoolGroupExecuteResult

/** Unsigned params of `acceptPoolGroupListAdmin` (`accept_list_admin`). */
export type GenerateAcceptPoolGroupListAdminParams = SolanaGenerateParams<
  AcceptPoolGroupListAdminParams & PoolGroupGenerateBatchOptions
>
/** Unsigned result of `acceptPoolGroupListAdmin`. */
export type GenerateAcceptPoolGroupListAdminResult = PoolGroupUnsignedResult
/** Signed params of `acceptPoolGroupListAdmin`; durable nonces are refused here. */
export type ExecuteAcceptPoolGroupListAdminParams =
  SolanaExecuteParams<AcceptPoolGroupListAdminParams>
/** Signed result of `acceptPoolGroupListAdmin`. */
export type ExecuteAcceptPoolGroupListAdminResult = PoolGroupExecuteResult

/** Unsigned params of `setPoolGroupHookConfig` (`set_hook_config`). */
export type GenerateSetPoolGroupHookConfigParams = SolanaGenerateParams<
  SetPoolGroupHookConfigParams & PoolGroupGenerateBatchOptions
>
/** Unsigned result of `setPoolGroupHookConfig`. */
export type GenerateSetPoolGroupHookConfigResult = PoolGroupUnsignedResult
/** Signed params of `setPoolGroupHookConfig`; durable nonces are refused here. */
export type ExecuteSetPoolGroupHookConfigParams = SolanaExecuteParams<SetPoolGroupHookConfigParams>
/** Signed result of `setPoolGroupHookConfig`. */
export type ExecuteSetPoolGroupHookConfigResult = PoolGroupExecuteResult

/** Unsigned params of `setPoolGroupPolicyEngine` (`set_policy_engine`). */
export type GenerateSetPoolGroupPolicyEngineParams = SolanaGenerateParams<
  SetPoolGroupPolicyEngineParams & PoolGroupGenerateBatchOptions
>
/** Unsigned result of `setPoolGroupPolicyEngine`. */
export type GenerateSetPoolGroupPolicyEngineResult = PoolGroupUnsignedResult &
  SetPoolGroupPolicyEngineResult
/** Signed params of `setPoolGroupPolicyEngine`; durable nonces are refused here. */
export type ExecuteSetPoolGroupPolicyEngineParams =
  SolanaExecuteParams<SetPoolGroupPolicyEngineParams>
/** Signed result of `setPoolGroupPolicyEngine`. */
export type ExecuteSetPoolGroupPolicyEngineResult = PoolGroupExecuteResult &
  SetPoolGroupPolicyEngineResult

// ─── S5: linked lanes, membership, driven lanes ─────────────────────────────────────────────

/** Where a linked lane takes each policy type from: its own fields, or the pool group default. */
export type PoolGroupLinkTypeSource = Record<LaneRecordType, 'inline' | 'default'>

/**
 * `link_lanes`: links existing lanes (each with a `ChainConfigV2`) of one chain to the pool group
 * in place. Linking clears the lanes' own pause flags, so a lane on an unpaused chain is live at
 * once: the op runs the lane check on it. The pool owner signs, with the pool group owner unless
 * membership is open.
 */
export type LinkPoolGroupLanesParams = PoolGroupWriteParams & {
  /** The chain. */
  remoteChainSelector: bigint
  /** The lanes, by mint; `authority` owns each pool. */
  tokenAddresses: string[]
  /** Per type: inline or the group default (named policies come with `assignPoolGroupLanePolicies`). */
  typeSource: PoolGroupLinkTypeSource
  /**
   * Every own pool of each lane may send legacy pool data (`own_pool_legacy`, EVM
   * `allowLegacyPoolDataOnReceive`); default `false`. `true` needs `groupApprover` (a
   * `CONFIG_ROLE` or `TOKEN_MANAGER_ROLE` signer) even under open membership, and every lane
   * listed in `confirmLegacyPoolData`. A lane with a UID refuses legacy data whatever the flag.
   */
  allowLegacyFromOwnPools?: boolean
  /**
   * The lanes whose own pools the write lets send legacy pool data (which names no source token):
   * with `allowLegacyFromOwnPools: true`, exactly every lane of the write (a superset or a subset is
   * refused). Sealed into the snapshot.
   */
  confirmLegacyPoolData?: PoolGroupLaneKey[]
  /**
   * The `CONFIG_ROLE` or `TOKEN_MANAGER_ROLE` holder who co-signs while membership is closed
   * (`group_approver`); defaults to `authority` when it holds one of them.
   */
  groupApprover?: string
}

/**
 * `unlink_lanes`: the lanes leave the pool group and keep their own fields (and the format they
 * sent). The lane owner signs alone. Trusted pools the lanes lose need `confirmDropped`.
 */
export type UnlinkPoolGroupLanesParams = PoolGroupWriteParams & {
  /** The chain. */
  remoteChainSelector: bigint
  /** The lanes, by mint. */
  tokenAddresses: string[]
  /**
   * The group's pauser (its owner or an `UNPAUSER_ROLE` holder) that lifts the lanes' own group
   * pause in the same transaction, right before the unlink (`set_lane_pause(false, false)`): the
   * removal's pause flow (S9d B1), so no window reopens a lane. A lane's own pause then no longer
   * refuses the unlink (the group, chain and token pauses still do), the transaction needs both
   * signers, and it is judged on the post-state of both instructions. Not with `'squads-v4'`.
   */
  liftLanePauseBy?: string
  /**
   * The token leaves the pool group (`removeMultiTokenPoolToken`'s pause flow, after each lane's
   * remote stop and inbound drain): a lane the unlink leaves failing closed, or not serving on its
   * own fields, is reported as a warning, never refused (nothing is in flight; its owner configures
   * it standalone, or leaves it stopped).
   */
  leaving?: boolean
  /**
   * 2i P-T (`UnlinkLanesParams.own_limits`): the rate limits every unlinked lane keeps as its own
   * (each bucket set to it, `LaneOwnLimitsSet`). The FTF pair is written only to lanes with an FTF
   * override (the program requires it exactly there), so the SDK sends one unlink per kind of lane.
   * Omitted: a lane already stamped (`RATE_LIMIT_SYNCED`) keeps the limits it last applied, and the
   * program refuses one whose record source would leave it unlimited (`UnlinkLeavesLaneUnlimited`:
   * pass this); an unstamped lane gets its pre-link limits back, as on 2h. Needs a 2i program.
   */
  ownLimits?: {
    /** The inbound bucket config each lane keeps. */
    inbound: RateLimitConfig
    /** The outbound bucket config each lane keeps. */
    outbound: RateLimitConfig
    /** Required when a listed lane has an FTF override (written only to those lanes). */
    ftfInbound?: RateLimitConfig
    /** With `ftfInbound`: the FTF outbound bucket config. */
    ftfOutbound?: RateLimitConfig
  }
}

/** One lane to create in a pool group by hand. */
export type PoolGroupLaneEntry = {
  /** The local mint. */
  tokenAddress: string
  /** The remote token, in the remote chain's spelling. */
  remoteTokenAddress: string
  /** Its decimals. */
  remoteTokenDecimals: number
  /** The remote pools the lane trusts itself (its own pools, used while RemotePool is inline). */
  remotePoolAddresses: string[]
}

/**
 * `init_group_lanes`: creates linked lanes of one chain directly in the pool group (at tail
 * revision 1). A lane on the group's RATE_LIMIT gets a governed fast-finality override.
 */
export type InitPoolGroupLanesParams = PoolGroupWriteParams & {
  /** The chain. */
  remoteChainSelector: bigint
  /** The lanes. */
  lanes: PoolGroupLaneEntry[]
  /** Per type: inline or the group default. */
  typeSource: PoolGroupLinkTypeSource
  /** As {@link LinkPoolGroupLanesParams.allowLegacyFromOwnPools}; default `false`. */
  allowLegacyFromOwnPools?: boolean
  /** As {@link LinkPoolGroupLanesParams.confirmLegacyPoolData}. */
  confirmLegacyPoolData?: PoolGroupLaneKey[]
  /**
   * The pool data the lanes send while their RemotePool is inline (EVM `useLegacyPoolDataOnSend`);
   * default `'long'`, what an EVM MultiTokenPool expects. `'legacy'` only toward standard pools:
   * it is refused toward a remote multi-token pool, and needs `getChain` to read each lane's remote
   * registry pool (G4/G16), or, for a remote family the SDK cannot read, a `remoteAttestations`
   * entry per lane that attests a pool which does not take long data.
   */
  poolDataFormat?: PoolDataFormat
  /**
   * `'legacy'` lanes toward a remote family the SDK cannot read: per lane, the attested remote pool
   * (one of the lane's pools, `acceptsLongPoolData: false`, at most 24 hours valid). A readable
   * remote is always read; an attestation never stands in for it.
   */
  remoteAttestations?: MultiTokenPoolRemoteAttestation[]
  /**
   * The `CONFIG_ROLE` or `TOKEN_MANAGER_ROLE` holder who co-signs while membership is closed
   * (`group_approver`); defaults to `authority` when it holds one of them.
   */
  groupApprover?: string
}

/**
 * `set_lane_pool_data`: a lane's own pool-data format and factory UID (used while its CONNECTION
 * is inline). The lane owner signs for an unlinked lane; the group's token roles for a linked one.
 */
export type SetPoolGroupLanePoolDataParams = PoolGroupProgramRef &
  PoolGroupBatchOptions &
  PoolGroupGuardOptions &
  PoolGroupLiveCheckOptions &
  MultiTokenPoolExpectedSnapshot & {
    /** The lane's mint. */
    tokenAddress: string
    /** The lane's chain. */
    remoteChainSelector: bigint
    /** The format the lane sends. */
    poolDataFormat: PoolDataFormat
    /** The factory UID (32-byte hex), or `null` for none. */
    uid: string | null
    /**
     * A token has one UID (group 4 Q3): a UID other than the one the mint's other lanes carry is
     * refused unless this is `true`. A lane whose SECURITY engine provides pool data takes no UID
     * and sends long (`AdditionalPoolDataConflict`, `ProviderRequiresLongPoolData`).
     */
    allowDistinctUid?: boolean
    /**
     * Unlinked lane: the pool owner. Linked lane: a `CONFIG_ROLE` / `TOKEN_MANAGER_ROLE`
     * holder, or `REMOTE_POOL_ROLE` for a format change. Defaults to `payer`.
     */
    authority?: string
  }

/** One token joining or updating a pool group. */
export type PoolGroupMemberEntry = {
  /** The member's mint. */
  tokenAddress: string
  /** The remote tokens its driven lanes are created with, by chain. */
  remoteTokens: PoolGroupMemberRemoteToken[]
}

/**
 * `join_group`. Member indices are assigned by the program in landing order, so the indices an
 * unsigned build returns are predictions; read `GroupMember` after landing before using one (for
 * example in a raw-index subset write).
 *
 * Before its join, each member's missing fee vaults are created (idempotent, the payer pays the
 * rent): its own mint's, and one per fee token the group lists (`setPoolGroupFeeTokens`), where the
 * Router pays a send's fee receipt to the pool when the sender pays in that token (a send paying
 * in a fee token whose vault is missing fails, `InvalidAccountData`). A token listed later gets the
 * vaults of the members already in the group from `setPoolGroupFeeTokens`.
 */
export type JoinPoolGroupParams = PoolGroupWriteParams & {
  /** System-owned, non-executable; defaults to `authority`. Pre-flighted. */
  rentReceiver?: string
  /** The members. */
  poolGroupMembers: PoolGroupMemberEntry[]
  /**
   * The `CONFIG_ROLE` or `TOKEN_MANAGER_ROLE` holder who co-signs while membership is closed
   * (`group_approver`); defaults to `authority` when it holds one of them.
   */
  groupApprover?: string
  /** Lanes this join makes materializable on an unpaused chain that admits them; refused unless listed here. */
  acknowledgeLiveAdmission?: PoolGroupLaneKey[]
  /**
   * A joining token's fee vault must be empty in its own mint and in every fee token the group lists
   * (fees earned before the join are the owner's). With `true`, a funded vault is emptied in the same
   * transaction by the pool owner's `withdrawFeeTokens` to `authority`'s token account (the owner is
   * the join's signer, so no second actor, and nothing can dust the vault in between); otherwise a
   * funded vault is refused with the amounts. A frozen funded vault cannot be withdrawn: thaw it
   * first. Defaults to `false`.
   */
  withdrawFirst?: boolean
  /**
   * The lanes the join stops at once (2h group 3, invariant M): each joining mint's standalone lanes
   * in this pool program (rule 1, `MemberLaneNotLinked`) and its lanes linked to other groups
   * (rule 2, `LaneMintNotMember`). Refused unless each is listed here, or paused both ways; listing a
   * lane the join does not stop is refused (an exact list).
   */
  acknowledgeStoppedLanes?: PoolGroupLaneKey[]
}

/** Result fields of `joinPoolGroup`. */
export type JoinPoolGroupResult = {
  /**
   * Predicted on the unsigned path (the program assigns indices in landing order); read
   * `GroupMember` after landing. The snapshot seals the registry's next index only when a listed
   * chain runs its driven lanes (admission is then by index); otherwise joins of one wave commute
   * and may land in any order.
   */
  memberIndices: Record<string, number>
  /** The lanes the join stops (rules 1 and 2), as acknowledged or paused. */
  stoppedLanes: PoolGroupLaneKey[]
  /** The fee vaults `withdrawFirst` empties in the join's transaction: per mint, the fee mint and amount. */
  withdrawn: {
    /** The joining mint. */
    tokenAddress: string
    /** The fee mint withdrawn. */
    feeTokenMint: string
    /** The amount, in its base units. */
    amount: bigint
  }[]
  /**
   * 2i-g: the claims of former groups the join closes, per joining mint that has one: `folded` (a
   * re-join of the claim's group: the kept entries' fees stay for its FEE_COLLECTOR) or
   * `abandoned` (another group's claim with nothing drainable left); each owed entry with its fate
   * (`kept`, `dropped`: a frozen entry closed unpaid, `empty`). Absent when no joining mint has a
   * claim.
   */
  feeClaims?: {
    tokenAddress: string
    poolGroupAddress: string
    outcome: 'folded' | 'abandoned'
    entries: { feeTokenMint: string; owed: bigint; fate: 'kept' | 'dropped' | 'empty' | 'blocks' }[]
  }[]
}

/**
 * `set_member_remote_tokens`, with add/remove semantics: the op reads each member's list, applies
 * `upsert` and `removeChains`, and writes the result (the instruction replaces the list).
 */
export type SetPoolGroupMemberRemoteTokensParams = PoolGroupWriteParams & {
  /**
   * Replaces the rent receiver of every member the write names (system-owned, non-executable; the
   * pool owner only). To change only the receiver, name the member in `upsert` with
   * `remoteTokens: []`. On a 2i-d program that is a receiver-only `update_member_remote_tokens`
   * (any list size); with a list change written in update chunks, it rides in the member's last
   * chunk.
   */
  rentReceiver?: string
  /** Per token: entries to add or replace, keyed by chain; other chains are kept. */
  upsert?: PoolGroupMemberEntry[]
  /** Per token: chains to drop. */
  removeChains?: PoolGroupLaneKey[]
  /**
   * Per token (2i program): chains to move into the member's exclusion entry, its opt-out under
   * any remote-token source (no lane is wanted there, not even from a uniform entry or a provider).
   * The pool owner may write it; a lane on such a chain counts as dropped.
   */
  excludeChains?: PoolGroupLaneKey[]
  /**
   * Per token (2i program): its uniform entry, the remote token of every chain the member does not
   * list, which lanes use under the group's `memberUniform` source: `{ token, decimals }` sets or
   * replaces it, `null` drops it; a token not named keeps its entry. `token` is the hex of the bytes
   * each lane stores (`0x…`, 1-64 bytes, not all zero; an EVM token as its 32-byte ABI word). The
   * pool owner may only drop it. A replacement is one write, never a drop then a set.
   */
  uniformRemoteTokens?: {
    /** The member's mint. */
    tokenAddress: string
    /** The new uniform entry, or `null` to drop it. */
    remoteToken: {
      /** The hex of the stored bytes (`0x…`, 1-64 bytes, not all zero). */
      token: string
      /** The remote token's decimals. */
      decimals: number
    } | null
  }[]
  /**
   * Live driven lanes the caller agrees to drop. A dropped lane keeps working (the transfer path
   * never reads the member) until someone closes it, and anyone can; closing strands inbound
   * in-flight messages. Required for each dropped live lane.
   */
  confirmDroppedLanes?: PoolGroupLaneKey[]
  /**
   * Close the dropped lanes in the same transaction (`close_group_lanes`). Refused unless each lane
   * is paused outbound and listed in `confirmInFlightDrained` (a pause is not a drain: an inbound pause makes in-flight messages fail).
   */
  closeDroppedLanes?: boolean
  /** Lanes whose inbound in-flight messages the caller confirms drained. */
  confirmInFlightDrained?: PoolGroupLaneKey[]
  /**
   * Lanes to close whose remote side the caller confirms stopped sending toward this chain: they
   * close without the outbound pause (the close ends their sends; a bound member's leave pauses
   * nothing, S9 revision 2). Still listed in `confirmInFlightDrained`.
   */
  confirmRemoteOutboundStopped?: PoolGroupLaneKey[]
  /** Lanes the write makes materializable on an unpaused chain; refused unless listed here. */
  acknowledgeLiveAdmission?: PoolGroupLaneKey[]
  /**
   * Create, in the same transaction as each member's write, every lane a running chain admits and
   * the member lists without a lane yet, paused both ways (`materialize_group_lanes`, then
   * `set_lane_pause`). No third party can then create such a lane unpaused, so it needs no
   * `acknowledgeLiveAdmission`; lift its pause with `setPoolGroupLanePause` once it passes the lane
   * check. `authority` pays the lanes' rent. Not with `closeDroppedLanes`.
   */
  createLanesPaused?: boolean
}

/** Result fields of `setPoolGroupMemberRemoteTokens`. */
export type SetPoolGroupMemberRemoteTokensResult = {
  /**
   * Driven lanes their member no longer wants after the write (anyone may close them): the chain is
   * excluded, or nothing serves it under the lane's remote-token source (not listed under
   * `memberList`, no uniform entry under `memberUniform`).
   */
  staleLanes: PoolGroupLaneKey[]
  /** The dropped lanes closed in the same transaction (`closeDroppedLanes`). */
  lanesToClose: PoolGroupLaneKey[]
}

/** `close_group_members`: the token owner, or the pool group owner or policy admin. */
export type ClosePoolGroupMembersParams = PoolGroupWriteParams & {
  /** The members, by mint; each must have no driven lane and no counted hand-linked lane left. */
  tokenAddresses: string[]
}

/** One fee token's sweep at a leave: predicted on the unsigned path, read from the landed events when signed. */
export type PoolGroupSweepOutcome = {
  /** The fee mint (the member's own mint for the in-mint vault). */
  feeTokenMint: string
  /**
   * `'nothing'` (an absent or empty vault, no recipient set, a closed mint), `'moved'` to the group
   * fee recipient, `'unswept'` (a gate skips it: the amount stays in the vault and becomes the token
   * owner's after the leave), or `'refused'` (a prediction the program refuses; never landed).
   */
  outcome: 'nothing' | 'moved' | 'unswept' | 'refused'
  /** The amount, in the fee token's base units. */
  amount: bigint
  /** Why it was not swept (`FeeUnsweptReason`), or why the program refuses. */
  reason?: string
  /** The token account it moved to. */
  recipient?: string
}

/** Result fields of `closePoolGroupMembers`. */
export type ClosePoolGroupMembersResult = {
  /** Per member, every fee token's sweep (the mint first, then the listed tokens in list order). */
  sweeps: {
    /** The member's mint. */
    tokenAddress: string
    /** Its sweeps. */
    sweeps: PoolGroupSweepOutcome[]
  }[]
  /**
   * Members whose slot is marked `left`: until this group cuts over, they cannot join or be bound in
   * another group of this pool program.
   */
  left: string[]
  /**
   * 2i-g rule D: per member whose sweep leaves a balance in a swept vault (a gate, a group with no
   * recipient, a memo-gated recipient), the `FeeClaim` the leave records in its `[FEE_VAULT, mint]`
   * PDA: what stays owed to this group (a drain later pays its recipient), the account length, the
   * rent the signer pays and the compute it adds. Absent when no member leaves a residue.
   */
  feeClaims?: {
    tokenAddress: string
    entries: { feeTokenMint: string; owed: bigint }[]
    accountLength: number
    rentLamports: number
    computeUnits: number
  }[]
}

/**
 * `set_group_fee_tokens` (2h group 3, G6): the fee tokens a leaving member's vault is swept in,
 * besides its own mint. `FEE_COLLECTOR_ROLE` only; the group must be at version 3.
 *
 * Each newly listed token's fee vault is created for every current member that lacks it (the
 * Router pays a send's fee receipt in that token there, and fails the send while it is missing):
 * idempotent creations after the list, the payer paying the rent (about 0.002 SOL each), packed
 * within the instruction trace. Without `getProgramAccounts` the members cannot be listed: none is
 * created, and a warning says so.
 */
export type SetPoolGroupFeeTokensParams = PoolGroupWriteParams & {
  /**
   * At most 4 distinct mints on a 2h program, 12 on 2i (a19; 5 or more resize the registry to
   * version 3), each an initialized SPL Token mint or a Token-2022 mint without TransferHook,
   * Pausable, NonTransferable, DefaultAccountState, PermanentDelegate or MintCloseAuthority; `[]`
   * clears the list. `'billing'` lists the router's enabled billing tokens (refused above the
   * program's cap).
   */
  feeTokens: string[] | 'billing'
  /** The router whose billing tokens `'billing'` lists and the coverage warning reads; defaults to the pool program's `PoolConfig` router. */
  router?: string
}

/** Result fields of `setPoolGroupFeeTokens`. */
export type SetPoolGroupFeeTokensResult = {
  /** The registry account: created at version 2, resized from version 1, or its list replaced. */
  registry: 'created' | 'resized' | 'replaced'
  /**
   * Rent the write puts in: `authority` for the registry (0 when it is version 2 already) plus
   * `payer` for the fee vaults it creates (`vaultRentLamports`).
   */
  rentLamports: number
  /** Rent `payer` puts into the fee vaults in `vaultsCreated` (review R3-3). */
  vaultRentLamports: number
  /** The list before the write. */
  previousFeeTokens: string[]
  /** The list written (from `GroupFeeTokensSet` when signed). */
  feeTokens: string[]
  /**
   * The members' missing fee vaults created for listed tokens (decision 40-2; review R3-3: every
   * listed token, so a rerun with the same list creates what an earlier run missed).
   */
  vaultsCreated: {
    /** The member's mint. */
    tokenAddress: string
    /** The listed fee token. */
    feeTokenMint: string
    /** The fee vault created (its token account for the fee token). */
    vault: string
  }[]
}

/**
 * `bind_group_member` (2h group 3, G6): binds members in their mint's `State` slot and counts their
 * hand-linked lanes in the group. A member of a pre-2h group must be bound before it links again and
 * before the group's cutover. Signer: the token owner, or a `CONFIG_ROLE` / `TOKEN_MANAGER_ROLE`
 * holder (who can bind every member). Re-callable: a bound member keeps its index and count, and
 * only lanes not counted yet are added.
 */
export type BindPoolGroupMembersParams = PoolGroupWriteParams & {
  /** The members, by mint; defaults to every member not bound to this group, and bound members with uncounted hand-linked lanes. */
  tokenAddresses?: string[]
  /**
   * The lanes the bind stops at once: each mint's standalone lanes (rule 1) and its lanes in other
   * groups (rule 2), and, when a member's lanes do not fit one transaction, the uncounted lanes of
   * its later transactions until they land (rule 4). Refused unless each is listed here or paused
   * both ways (an exact list).
   */
  acknowledgeStoppedLanes?: PoolGroupLaneKey[]
}

/** Result fields of `bindPoolGroupMembers`. */
export type BindPoolGroupMembersResult = {
  /** Per member: its index, the lanes counted, and whether its slot was created (64 bytes of rent). From `GroupMemberBound` when signed. */
  bound: {
    /** The member's mint. */
    tokenAddress: string
    /** Its member index (kept by a re-bind). */
    memberIndex: number
    /** The hand-linked lanes this bind counted. */
    lanesCounted: number
    /** Its slot was created (64 bytes of rent, the signer). */
    newTail: boolean
  }[]
  /** The lanes the bind stops (rules 1, 2 and the later pages' rule 4). */
  stoppedLanes: PoolGroupLaneKey[]
}

/**
 * `detach_member_lanes` (2h group 3, G11): the group closes hand-linked lanes of one chain (EVM
 * removal of a token's inline records). Signer: `CONFIG_ROLE`, `TOKEN_MANAGER_ROLE` or
 * `CONNECTION_ROLE`. Works under any pause and after the cutover. The lanes' `ChainConfig`,
 * `ChainConfigV2` and FTF override close (rent to each token owner's wallet): the owner's inline
 * settings are lost, and a relink starts unpaused.
 */
export type DetachPoolGroupMemberLanesParams = PoolGroupWriteParams & {
  /** The chain. */
  remoteChainSelector: bigint
  /** The lanes' mints. */
  tokenAddresses: string[]
  /** The caller's statement that the lanes close (they stop at once). */
  confirmDetach: true
  /** Live lanes the caller agrees to stop; every lane not paused both ways must be listed (an exact list). */
  acknowledgeStoppedLanes?: PoolGroupLaneKey[]
}

/** Result fields of `detachPoolGroupMemberLanes`. */
export type DetachPoolGroupMemberLanesResult = {
  /** Per lane: who took the rent (from `LaneDetached` when signed), how much, and whether it released a counted lane. */
  detached: {
    /** The lane's mint. */
    tokenAddress: string
    /** The lane's chain. */
    remoteChainSelector: bigint
    /** Who took the closed accounts' rent: the token owner's wallet, or the group's rent owner if that wallet became executable. */
    refundedTo: string
    /** The closed accounts' lamports, as read before the write. */
    lamports: number
    /** The lane was counted in the mint's slot, and the count is released. */
    countReleased: boolean
  }[]
}

/** A raw overwrite of a chain record's subset bitmap. */
export type PoolGroupBitmapWrite = {
  /** The first byte written. */
  byteOffset: number
  /** The bytes. */
  bytes: Uint8Array
}

/**
 * `set_group_chain_lanes`. Every field the instruction writes is merged and snapshotted. Admission
 * changes on an unpaused chain are refused unless acknowledged. Third parties can still crank a
 * close of a lane the record stops admitting: the SDK gates only its own calls.
 */
export type SetPoolGroupChainLanesParams = PoolGroupWriteParams & {
  /** The chain. */
  remoteChainSelector: bigint
  /** The lane mode; defaults to the record's. */
  laneMode?: PoolGroupLaneMode
  /** The driven lanes' pause (both directions); defaults to the record's; required from `'off'`. */
  drivenLanesPaused?: boolean
  /** Members to add to the subset, by mint. */
  addTokens?: string[]
  /** Members to remove from the subset, by mint. */
  removeTokens?: string[]
  /** Raw indices, e.g. to clear stale bits of departed members. */
  addMemberIndices?: number[]
  /** Raw indices to remove. */
  removeMemberIndices?: number[]
  /**
   * Raw bitmap overwrite for bulk changes. Pre-flighted against the program's bounds
   * (`byteOffset + length <= ceil(nextMemberIndex / 8)`, spare bits of the last byte clear). A
   * larger write is split over transactions, and the split is not atomic: refused on an unpaused
   * chain unless `acknowledgeNonAtomicBitmapWrite`.
   */
  bitmapWrite?: PoolGroupBitmapWrite
  /** Accepts a bitmap write split over transactions on an unpaused chain. */
  acknowledgeNonAtomicBitmapWrite?: boolean
  /**
   * Lanes the write makes live or materializable on an unpaused chain; refused unless listed here.
   * A write that only lifts the driven-lane pause needs it only for members without a lane (the
   * lanes that exist are judged by the live check).
   */
  acknowledgeLiveAdmission?: PoolGroupLaneKey[]
  /**
   * Create, in the same transaction, every lane the write admits on a running chain for a member
   * that lists the chain and has no lane yet, paused both ways (`materialize_group_lanes`, then
   * `set_lane_pause` per mint). Those lanes need no `acknowledgeLiveAdmission`; lift their pause with
   * `setPoolGroupLanePause` once they pass the lane check. `authority` must also be the pool group
   * owner or pauser (it sets the lane pauses) and pays the lanes' rent. Not with a split bitmap write.
   */
  createLanesPaused?: boolean
}

/**
 * `materialize_group_lanes` (permissionless): creates the driven lanes the group admits. With
 * `resync`, also re-syncs existing driven lanes to their member's remote token, which the program
 * applies only while the chain's driven lanes are paused (refused otherwise).
 */
export type MaterializePoolGroupLanesParams = PoolGroupWriteParams & {
  /** The chain. */
  remoteChainSelector: bigint
  /** The members, by mint; defaults to every admitted member listing the chain (needs `getProgramAccounts`). */
  tokenAddresses?: string[]
  /** Re-sync existing driven lanes whose remote token or decimals differ from the member's. */
  resync?: boolean
}

/**
 * `close_group_lanes` (permissionless): closes driven lanes the group no longer admits, or whose
 * member no longer lists the chain. Closing strands inbound in-flight messages, so each lane must be
 * paused outbound and listed in `confirmInFlightDrained`: a pause is not a drain.
 */
export type ClosePoolGroupLanesParams = PoolGroupWriteParams & {
  /** The chain. */
  remoteChainSelector: bigint
  /** The lanes, by mint; defaults to every closable driven lane of the chain (needs `getProgramAccounts`). */
  tokenAddresses?: string[]
  /** Lanes whose inbound in-flight messages the caller confirms drained. */
  confirmInFlightDrained?: PoolGroupLaneKey[]
  /**
   * Lanes whose remote side the caller confirms stopped sending toward this chain: closed without
   * the outbound pause (S9 revision 2: a deregistration pauses nothing). Still listed in
   * `confirmInFlightDrained`.
   */
  confirmRemoteOutboundStopped?: PoolGroupLaneKey[]
  /**
   * 2h group 3 (G11): `authority` closes as a group role (`CONFIG_ROLE`, `TOKEN_MANAGER_ROLE` or
   * `CONNECTION_ROLE`), so lanes the chain still admits for a member that still lists the chain are
   * closed too, under any pause (EVM removal of the token's records). Without it such a lane is
   * refused (`GroupLaneStillEnabled`), as before.
   */
  asGroupRole?: boolean
}

/** Result fields of `closePoolGroupLanes`. */
export type ClosePoolGroupLanesResult = {
  /** Whether the close runs as a group role (`GroupLaneClosed.byGroupRole` for each still-admitted lane). */
  byGroupRole: boolean
}

/** Unsigned params of `linkPoolGroupLanes` (`link_lanes`). */
export type GenerateLinkPoolGroupLanesParams = SolanaGenerateParams<
  LinkPoolGroupLanesParams & PoolGroupGenerateBatchOptions
>
/** Unsigned result of `linkPoolGroupLanes`. */
export type GenerateLinkPoolGroupLanesResult = PoolGroupUnsignedResult
/** Signed params of `linkPoolGroupLanes`; durable nonces are refused here. */
export type ExecuteLinkPoolGroupLanesParams = SolanaExecuteParams<LinkPoolGroupLanesParams>
/** Signed result of `linkPoolGroupLanes`. */
export type ExecuteLinkPoolGroupLanesResult = PoolGroupExecuteResult

/** Unsigned params of `unlinkPoolGroupLanes` (`unlink_lanes`). */
export type GenerateUnlinkPoolGroupLanesParams = SolanaGenerateParams<
  UnlinkPoolGroupLanesParams & PoolGroupGenerateBatchOptions
>
/** Unsigned result of `unlinkPoolGroupLanes`. */
export type GenerateUnlinkPoolGroupLanesResult = PoolGroupUnsignedResult
/** Signed params of `unlinkPoolGroupLanes`; durable nonces are refused here. */
export type ExecuteUnlinkPoolGroupLanesParams = SolanaExecuteParams<UnlinkPoolGroupLanesParams>
/** Signed result of `unlinkPoolGroupLanes`. */
export type ExecuteUnlinkPoolGroupLanesResult = PoolGroupExecuteResult

/** Unsigned params of `initPoolGroupLanes` (`init_group_lanes`). */
export type GenerateInitPoolGroupLanesParams = SolanaGenerateParams<
  InitPoolGroupLanesParams & PoolGroupGenerateBatchOptions
>
/** Unsigned result of `initPoolGroupLanes`. */
export type GenerateInitPoolGroupLanesResult = PoolGroupUnsignedResult
/** Signed params of `initPoolGroupLanes`; durable nonces are refused here. */
export type ExecuteInitPoolGroupLanesParams = SolanaExecuteParams<InitPoolGroupLanesParams>
/** Signed result of `initPoolGroupLanes`. */
export type ExecuteInitPoolGroupLanesResult = PoolGroupExecuteResult

/** Unsigned params of `setPoolGroupLanePoolData` (`set_lane_pool_data`). */
export type GenerateSetPoolGroupLanePoolDataParams = SolanaGenerateParams<
  SetPoolGroupLanePoolDataParams & PoolGroupGenerateBatchOptions
>
/** Unsigned result of `setPoolGroupLanePoolData`. */
export type GenerateSetPoolGroupLanePoolDataResult = PoolGroupUnsignedResult
/** Signed params of `setPoolGroupLanePoolData`; durable nonces are refused here. */
export type ExecuteSetPoolGroupLanePoolDataParams =
  SolanaExecuteParams<SetPoolGroupLanePoolDataParams>
/** Signed result of `setPoolGroupLanePoolData`. */
export type ExecuteSetPoolGroupLanePoolDataResult = PoolGroupExecuteResult

/** Unsigned params of `joinPoolGroup` (`join_group`). */
export type GenerateJoinPoolGroupParams = SolanaGenerateParams<
  JoinPoolGroupParams & PoolGroupGenerateBatchOptions
>
/** Unsigned result of `joinPoolGroup`. */
export type GenerateJoinPoolGroupResult = PoolGroupUnsignedResult & JoinPoolGroupResult
/** Signed params of `joinPoolGroup`; durable nonces are refused here. */
export type ExecuteJoinPoolGroupParams = SolanaExecuteParams<JoinPoolGroupParams>
/** Signed result of `joinPoolGroup`. */
export type ExecuteJoinPoolGroupResult = PoolGroupExecuteResult & JoinPoolGroupResult

/** Unsigned params of `setPoolGroupMemberRemoteTokens` (`set_member_remote_tokens`). */
export type GenerateSetPoolGroupMemberRemoteTokensParams = SolanaGenerateParams<
  SetPoolGroupMemberRemoteTokensParams & PoolGroupGenerateBatchOptions
>
/** Unsigned result of `setPoolGroupMemberRemoteTokens`. */
export type GenerateSetPoolGroupMemberRemoteTokensResult = PoolGroupUnsignedResult &
  SetPoolGroupMemberRemoteTokensResult
/** Signed params of `setPoolGroupMemberRemoteTokens`; durable nonces are refused here. */
export type ExecuteSetPoolGroupMemberRemoteTokensParams =
  SolanaExecuteParams<SetPoolGroupMemberRemoteTokensParams>
/** Signed result of `setPoolGroupMemberRemoteTokens`. */
export type ExecuteSetPoolGroupMemberRemoteTokensResult = PoolGroupExecuteResult &
  SetPoolGroupMemberRemoteTokensResult

/** Unsigned params of `closePoolGroupMembers` (`close_group_members`). */
export type GenerateClosePoolGroupMembersParams = SolanaGenerateParams<
  ClosePoolGroupMembersParams & PoolGroupGenerateBatchOptions
>
/** Unsigned result of `closePoolGroupMembers`. */
export type GenerateClosePoolGroupMembersResult = PoolGroupUnsignedResult &
  ClosePoolGroupMembersResult
/** Signed params of `closePoolGroupMembers`; durable nonces are refused here. */
export type ExecuteClosePoolGroupMembersParams = SolanaExecuteParams<ClosePoolGroupMembersParams>
/** Signed result of `closePoolGroupMembers`. */
export type ExecuteClosePoolGroupMembersResult = PoolGroupExecuteResult &
  ClosePoolGroupMembersResult

/** Unsigned params of `setPoolGroupChainLanes` (`set_group_chain_lanes`). */
export type GenerateSetPoolGroupChainLanesParams = SolanaGenerateParams<
  SetPoolGroupChainLanesParams & PoolGroupGenerateBatchOptions
>
/** Unsigned result of `setPoolGroupChainLanes`. */
export type GenerateSetPoolGroupChainLanesResult = PoolGroupUnsignedResult
/** Signed params of `setPoolGroupChainLanes`; durable nonces are refused here. */
export type ExecuteSetPoolGroupChainLanesParams = SolanaExecuteParams<SetPoolGroupChainLanesParams>
/** Signed result of `setPoolGroupChainLanes`. */
export type ExecuteSetPoolGroupChainLanesResult = PoolGroupExecuteResult

/** Unsigned params of `materializePoolGroupLanes` (`materialize_group_lanes`). */
export type GenerateMaterializePoolGroupLanesParams = SolanaGenerateParams<
  MaterializePoolGroupLanesParams & PoolGroupGenerateBatchOptions
>
/** Unsigned result of `materializePoolGroupLanes`. */
export type GenerateMaterializePoolGroupLanesResult = PoolGroupUnsignedResult
/** Signed params of `materializePoolGroupLanes`; durable nonces are refused here. */
export type ExecuteMaterializePoolGroupLanesParams =
  SolanaExecuteParams<MaterializePoolGroupLanesParams>
/** Signed result of `materializePoolGroupLanes`. */
export type ExecuteMaterializePoolGroupLanesResult = PoolGroupExecuteResult

/** Unsigned params of `closePoolGroupLanes` (`close_group_lanes`). */
export type GenerateClosePoolGroupLanesParams = SolanaGenerateParams<
  ClosePoolGroupLanesParams & PoolGroupGenerateBatchOptions
>
/** Unsigned result of `closePoolGroupLanes`. */
export type GenerateClosePoolGroupLanesResult = PoolGroupUnsignedResult & ClosePoolGroupLanesResult
/** Signed params of `closePoolGroupLanes`; durable nonces are refused here. */
export type ExecuteClosePoolGroupLanesParams = SolanaExecuteParams<ClosePoolGroupLanesParams>
/** Signed result of `closePoolGroupLanes`. */
export type ExecuteClosePoolGroupLanesResult = PoolGroupExecuteResult & ClosePoolGroupLanesResult

/** Unsigned params of `setPoolGroupFeeTokens` (`set_group_fee_tokens`). */
export type GenerateSetPoolGroupFeeTokensParams = SolanaGenerateParams<
  SetPoolGroupFeeTokensParams & PoolGroupGenerateBatchOptions
>
/** Unsigned result of `setPoolGroupFeeTokens`. */
export type GenerateSetPoolGroupFeeTokensResult = PoolGroupUnsignedResult &
  SetPoolGroupFeeTokensResult
/** Signed params of `setPoolGroupFeeTokens`; durable nonces are refused here. */
export type ExecuteSetPoolGroupFeeTokensParams = SolanaExecuteParams<SetPoolGroupFeeTokensParams>
/** Signed result of `setPoolGroupFeeTokens`. */
export type ExecuteSetPoolGroupFeeTokensResult = PoolGroupExecuteResult &
  SetPoolGroupFeeTokensResult

/** Unsigned params of `bindPoolGroupMembers` (`bind_group_member`). */
export type GenerateBindPoolGroupMembersParams = SolanaGenerateParams<
  BindPoolGroupMembersParams & PoolGroupGenerateBatchOptions
>
/** Unsigned result of `bindPoolGroupMembers`. */
export type GenerateBindPoolGroupMembersResult = PoolGroupUnsignedResult &
  BindPoolGroupMembersResult
/** Signed params of `bindPoolGroupMembers`; durable nonces are refused here. */
export type ExecuteBindPoolGroupMembersParams = SolanaExecuteParams<BindPoolGroupMembersParams>
/** Signed result of `bindPoolGroupMembers`. */
export type ExecuteBindPoolGroupMembersResult = PoolGroupExecuteResult & BindPoolGroupMembersResult

/** Unsigned params of `detachPoolGroupMemberLanes` (`detach_member_lanes`). */
export type GenerateDetachPoolGroupMemberLanesParams = SolanaGenerateParams<
  DetachPoolGroupMemberLanesParams & PoolGroupGenerateBatchOptions
>
/** Unsigned result of `detachPoolGroupMemberLanes`. */
export type GenerateDetachPoolGroupMemberLanesResult = PoolGroupUnsignedResult &
  DetachPoolGroupMemberLanesResult
/** Signed params of `detachPoolGroupMemberLanes`; durable nonces are refused here. */
export type ExecuteDetachPoolGroupMemberLanesParams =
  SolanaExecuteParams<DetachPoolGroupMemberLanesParams>
/** Signed result of `detachPoolGroupMemberLanes`. */
export type ExecuteDetachPoolGroupMemberLanesResult = PoolGroupExecuteResult &
  DetachPoolGroupMemberLanesResult

// ─── member administration (2g, S7) ──────────────────────────────────────────────────────────

/**
 * `withdraw_member_fee_tokens`: withdraws a member's fees in one fee token. `FEE_COLLECTOR_ROLE`
 * only (EVM `withdrawFeeTokens`); the member's pool owner cannot (`MintIsGroupMember` on its
 * `withdrawFeeTokens` while the mint is a member).
 */
export type WithdrawPoolGroupMemberFeeTokensParams = PoolGroupWriteParams & {
  /** The member's mint. */
  tokenAddress: string
  /** The fee token: the mint itself (in-token BPS fees), LINK, wrapped SOL, ... */
  feeTokenAddress: string
  /** Owner of the receiving token account (its ATA for the fee token, created first when missing). */
  recipient: string
  /** Amount in the fee token's base units (`u64`); defaults to the whole balance. */
  amount?: bigint
}
/** Unsigned params of `withdrawPoolGroupMemberFeeTokens`. */
export type GenerateWithdrawPoolGroupMemberFeeTokensParams = SolanaGenerateParams<
  WithdrawPoolGroupMemberFeeTokensParams & PoolGroupGenerateBatchOptions
>
/** Unsigned result of `withdrawPoolGroupMemberFeeTokens`. */
export type GenerateWithdrawPoolGroupMemberFeeTokensResult = PoolGroupUnsignedResult
/** Signed params of `withdrawPoolGroupMemberFeeTokens`; durable nonces are refused here. */
export type ExecuteWithdrawPoolGroupMemberFeeTokensParams =
  SolanaExecuteParams<WithdrawPoolGroupMemberFeeTokensParams>
/** Signed result of `withdrawPoolGroupMemberFeeTokens`. */
export type ExecuteWithdrawPoolGroupMemberFeeTokensResult = PoolGroupExecuteResult

/** One fee-token balance a member's fee vault holds. */
export type PoolGroupMemberFeeBalance = {
  /** The fee token mint. */
  feeTokenAddress: string
  /** The fee vault's token account for it. */
  tokenAccount: string
  /** Its token program. */
  tokenProgram: string
  /** The balance, in base units. */
  amount: bigint
  /** The account is frozen (no withdrawal moves it until thawed); absent otherwise. */
  frozen?: true
}

/** One inline record of a linked lane, as `setPoolGroupMemberLaneInline` writes it. */
export type PoolGroupMemberLaneInlineUpdate =
  | {
      /** The lane's remote: token and decimals (`CONNECTION_ROLE`), pools (`REMOTE_POOL_ROLE`). */
      kind: 'remote'
      /** The remote token; keeps the lane's when omitted. */
      remoteTokenAddress?: string
      /** Its decimals; kept when omitted. */
      remoteDecimals?: number
      /** The trusted remote pools, replaced in full; kept when omitted. */
      remotePoolAddresses?: string[]
    }
  | {
      /**
       * The lane's rate limits (`RATE_LIMIT_ROLE`), refused while RATE_LIMIT comes from a policy.
       * A bucket whose config changes is refilled to its new capacity; an unchanged one is kept
       * (as an EVM MTTP write). A write equal to the lane's configs in both directions builds
       * nothing (and warns).
       */
      kind: 'rateLimits'
      /** Inbound. */
      inbound: RateLimitConfig
      /** Outbound. */
      outbound: RateLimitConfig
    }
  | {
      /**
       * The lane's fast-finality override (`RATE_LIMIT_ROLE`): created when missing (the authority
       * pays) while RATE_LIMIT is inline; refused when the group governs it. Refills only a bucket
       * whose config changes; a write equal to the override's configs builds nothing (and warns).
       */
      kind: 'fastFinalityRateLimits'
      /** Inbound. */
      inbound: RateLimitConfig
      /** Outbound. */
      outbound: RateLimitConfig
    }
  | {
      /**
       * The lane's `ChainConfigV2` (as `editChainConfigV2`, omitted fields kept): finality
       * (`CONFIG_ROLE` / `TOKEN_MANAGER_ROLE` only), fees (`FEE_ROLE` / `DEST_OVERHEAD_ROLE`),
       * CCVs (`SECURITY_ROLE`; ignored while SECURITY comes from a policy).
       */
      kind: 'configV2'
      /** Allowed finality. */
      allowedFinality?: FinalityAllowed
      /** Token transfer fees, replaced in full. */
      tokenTransferFeeConfig?: TokenTransferFeeConfig
      /** CCVs, replaced in full. */
      ccvConfig?: TokenPoolCCVConfig
    }
  | {
      /**
       * The lane's own pools and their legacy flags (`REMOTE_POOL_ROLE`; at most 32), and the
       * record it also trusts while RemotePool is inline. Needs tail revision 1. On a group-driven
       * lane only removals and flag clears, its trust unchanged. A newly set legacy flag widens what
       * the lane accepts: the write guard judges it as added trust.
       */
      kind: 'remotePools'
      /** The own pools, replaced in full. */
      pools: PoolGroupInlineRemotePool[]
      /**
       * The trust record; omitted, the lane's current one is kept (the program always writes the
       * byte, so the op reads and re-encodes it). A named policy must already sit in one of the
       * lane's policy slots (else assign it with `assignPoolGroupLanePolicies`).
       */
      trustedPoolsSource?: PoolGroupTrustedPoolsSource
    }
  | {
      /**
       * One bucket of the lane's own rate limits (`RATE_LIMIT_ROLE`), the others kept: refilled
       * only if its config changes. The fast-finality bucket is the override's (created when
       * missing while RATE_LIMIT is inline, the authority pays).
       */
      kind: 'rateLimitBucket'
      /** The bucket's direction. */
      direction: 'outbound' | 'inbound'
      /** The fast-finality bucket of `direction` instead of its default bucket. */
      fastFinality: boolean
      /** The bucket's config. */
      config: RateLimitConfig
    }
  | {
      /**
       * The allowlist and blocklist of the lane's inline SECURITY (`SECURITY_ROLE`; the group owner
       * may change the blocklist alone). Needs tail revision 1; kept and ignored while SECURITY
       * comes from a policy.
       */
      kind: 'securityHooks'
      /** An enabled allowlist of this group, or `null` for none; kept when omitted. */
      allowlist?: string | null
      /** A blocklist, or `null` for none; kept when omitted. */
      blocklist?: string | null
    }
  | {
      /**
       * The policy engine of the lane's inline SECURITY (`SECURITY_ROLE` or the group owner), as
       * `setPoolGroupPolicyEngine`: the engine's identity for the lane is its `ChainConfigV2` PDA.
       * Unlinking the lane later leaves the engine's attach record in place.
       */
      kind: 'securityPolicyEngine'
      /** The engine; `null` removes it. */
      engine: PoolGroupPolicyEngine | null
      /**
       * Skip the old engine's `detach` CPI (an engine that refuses it). A new config of the same
       * engine instance (same program and static accounts) never detaches it.
       */
      skipDetach?: boolean
      /**
       * Accept that the lane's sends draw pool data from the engine (M4): required when
       * `providesPoolData` turns on for a live lane (no data, or data without the `0x01` marker,
       * fails `EnginePoolDataMissing`).
       */
      confirmProvider?: boolean
    }
  | {
      /**
       * 2i P-H a12: an external blocklist for the lane's inline SECURITY (`SECURITY_ROLE` or the
       * group owner): the inline hook's blocklist becomes the commitment to (program, list), created
       * if missing (the authority pays). `null` removes it. Needs a 2i program.
       */
      kind: 'securityExternalBlocklist'
      /** The external list, or `null` to remove it. */
      external: {
        /** The list program (asked through `is_blocked`). */
        program: string
        /** The list account, owned by `program`. */
        list: string
        /** Per-party entry accounts under the list program are passed (entries mode). */
        entries?: boolean
        /** The raw remote address's entry is passed too (entries mode). */
        rawEntry?: boolean
      } | null
    }

/** One own pool of a linked lane (EVM inline remote pool). */
export type PoolGroupInlineRemotePool = {
  /** The remote pool, in the remote chain's spelling. */
  address: string
  /** It may send legacy (empty or 32-byte) pool data (EVM `allowLegacyPoolDataOnReceive`). */
  allowLegacyPoolDataOnReceive: boolean
}

/**
 * `set_member_lane_inline`: writes one inline record of a lane linked to the group (the only
 * writer of a linked lane's inline records). Gate: `CONFIG_ROLE`, `TOKEN_MANAGER_ROLE` or the type
 * roles of the fields it changes (`token_gate`).
 */
export type SetPoolGroupMemberLaneInlineParams = PoolGroupWriteParams & {
  /** The lane's mint. */
  tokenAddress: string
  /** The lane's chain. */
  remoteChainSelector: bigint
  /** The record to write. */
  update: PoolGroupMemberLaneInlineUpdate
  /**
   * A `remotePools` update that newly lets an own pool send legacy pool data (which names no source
   * token) widens the lane: list it here (exactly this lane), sealed into the snapshot.
   */
  confirmLegacyPoolData?: PoolGroupLaneKey[]
}
/** Unsigned params of `setPoolGroupMemberLaneInline`. */
export type GenerateSetPoolGroupMemberLaneInlineParams = SolanaGenerateParams<
  SetPoolGroupMemberLaneInlineParams & PoolGroupGenerateBatchOptions
>
/** Unsigned result of `setPoolGroupMemberLaneInline`. */
export type GenerateSetPoolGroupMemberLaneInlineResult = PoolGroupUnsignedResult
/** Signed params of `setPoolGroupMemberLaneInline`; durable nonces are refused here. */
export type ExecuteSetPoolGroupMemberLaneInlineParams =
  SolanaExecuteParams<SetPoolGroupMemberLaneInlineParams>
/** Signed result of `setPoolGroupMemberLaneInline`. */
export type ExecuteSetPoolGroupMemberLaneInlineResult = PoolGroupExecuteResult

// ─── S8d: the 2h migration and the RATE_LIMIT decimals binding ───────────────────────────────

/**
 * `migrate_records`: migrates chain records and named policies from version 1 (2a-2g) to version 2
 * (2h) in place. Permissionless (the payer signs; nothing is chosen, nothing grows). Version-2
 * records are skipped.
 */
export type MigratePoolGroupRecordsParams = PoolGroupWriteParams & {
  /** The named policies to migrate (each with its chain records): ids, or `'all'` (the default). */
  policyIds?: number[] | 'all'
  /** Whether to migrate the group's chain records; defaults to `true`. */
  group?: boolean
}
/** What `migratePoolGroupRecords` migrates. */
export type MigratePoolGroupRecordsResult = {
  /** Version-1 records migrated, per target: the group's chain records, or one named policy. */
  migrated: {
    /** `null` for the group's chain records, else the named policy. */
    policyId: number | null
    /** Whether the `Policy` itself is migrated (always `false` for the group). */
    policy: boolean
    /** The chains of the version-1 records migrated. */
    remoteChainSelectors: bigint[]
  }[]
}
/** Unsigned params of `migratePoolGroupRecords`. */
export type GenerateMigratePoolGroupRecordsParams = SolanaGenerateParams<
  MigratePoolGroupRecordsParams & PoolGroupGenerateBatchOptions
>
/** Unsigned result of `migratePoolGroupRecords`. */
export type GenerateMigratePoolGroupRecordsResult = PoolGroupUnsignedResult &
  MigratePoolGroupRecordsResult
/** Signed params of `migratePoolGroupRecords`; durable nonces are refused here. */
export type ExecuteMigratePoolGroupRecordsParams =
  SolanaExecuteParams<MigratePoolGroupRecordsParams>
/** Signed result of `migratePoolGroupRecords`. */
export type ExecuteMigratePoolGroupRecordsResult = PoolGroupExecuteResult &
  MigratePoolGroupRecordsResult

/** How `migrate_lanes` converts a lane (`LaneMigrationCase`, 2h §3.5). */
export type PoolGroupLaneMigrationCase =
  /** (i) CONNECTION inline: RemotePool inline, no trust record. */
  | 'inlineConnection'
  /** (ii) CONNECTION from a record with own or flagged pools: RemotePool inline, the record trusted. */
  | 'recordWithCopiedPools'
  /** (iii) CONNECTION from a record, no own and no flagged pools: RemotePool stays on the record. */
  | 'recordUnchanged'

/**
 * `migrate_lanes`: converts linked revision-0 lanes of one chain to the 2h tail (revision 1),
 * keeping their receive outcomes and send format. Permissionless; the payer pays the growth.
 */
export type MigratePoolGroupLanesParams = PoolGroupWriteParams & {
  /** The lanes' chain. */
  remoteChainSelector: bigint
  /**
   * The lanes' mints; omitted, every linked revision-0 lane of the chain (`getProgramAccounts` on
   * `ChainConfigV2`; pass them when the RPC refuses it).
   */
  tokenAddresses?: string[]
  /**
   * Lanes that fail closed once converted (an enabled fee missing or without gas, G5), migrated
   * anyway: list exactly the lanes the guard finds. Without it such a lane is left out (it stays
   * at revision 0, keeps its 2g behaviour and blocks the cutover).
   */
  acknowledgeFailClosedLanes?: PoolGroupLaneKey[]
  /** Most lanes per transaction; defaults to 10 (measured on the Devnet fork). */
  lanesPerTransaction?: number
}
/** One lane `migratePoolGroupLanes` converts, as the program computes it (`convert_lane_2h`). */
export type PoolGroupLaneConversion = PoolGroupLaneKey & {
  /** The conversion case. */
  case: PoolGroupLaneMigrationCase
  /** The record's legacy-flagged pools copied into the lane's own pools (case ii). */
  copiedPools: string[]
}
/** What `migratePoolGroupLanes` converts and leaves. */
export type MigratePoolGroupLanesResult = {
  /** The lanes the transactions convert. */
  conversions: PoolGroupLaneConversion[]
  /** Lanes left out, each with why (also in `findings` and `followUps`). */
  skipped: (PoolGroupLaneKey & {
    /** Why. */
    reason: string
  })[]
}
/** Unsigned params of `migratePoolGroupLanes`. */
export type GenerateMigratePoolGroupLanesParams = SolanaGenerateParams<
  MigratePoolGroupLanesParams & PoolGroupGenerateBatchOptions
>
/** Unsigned result of `migratePoolGroupLanes`. */
export type GenerateMigratePoolGroupLanesResult = PoolGroupUnsignedResult &
  MigratePoolGroupLanesResult
/** Signed params of `migratePoolGroupLanes`; durable nonces are refused here. */
export type ExecuteMigratePoolGroupLanesParams = SolanaExecuteParams<MigratePoolGroupLanesParams>
/** Signed result of `migratePoolGroupLanes`. */
export type ExecuteMigratePoolGroupLanesResult = PoolGroupExecuteResult &
  MigratePoolGroupLanesResult

/**
 * `init_lane_ftf_buckets` (the G1 repair): gives linked lanes whose RATE_LIMIT comes from a record
 * their group-governed FTF override, created empty, or taking over (and emptying) a standard one.
 * Permissionless; the payer donates the rent (the override follows the lane).
 */
export type InitPoolGroupLaneFtfBucketsParams = PoolGroupWriteParams & {
  /** The lanes' chain. */
  remoteChainSelector: bigint
  /**
   * The lanes' mints; omitted, every linked lane of the chain with RATE_LIMIT from a record and no
   * governed override (`getProgramAccounts`).
   */
  tokenAddresses?: string[]
}
/** What `initPoolGroupLaneFtfBuckets` does to each lane. */
export type InitPoolGroupLaneFtfBucketsResult = {
  /** Per lane: a new empty override (`'create'`), or a standard one governed and emptied (`'takeOver'`). */
  lanes: (PoolGroupLaneKey & {
    /** What happens to the lane's override. */
    action: 'create' | 'takeOver'
  })[]
}
/** Unsigned params of `initPoolGroupLaneFtfBuckets`. */
export type GenerateInitPoolGroupLaneFtfBucketsParams = SolanaGenerateParams<
  InitPoolGroupLaneFtfBucketsParams & PoolGroupGenerateBatchOptions
>
/** Unsigned result of `initPoolGroupLaneFtfBuckets`. */
export type GenerateInitPoolGroupLaneFtfBucketsResult = PoolGroupUnsignedResult &
  InitPoolGroupLaneFtfBucketsResult
/** Signed params of `initPoolGroupLaneFtfBuckets`; durable nonces are refused here. */
export type ExecuteInitPoolGroupLaneFtfBucketsParams =
  SolanaExecuteParams<InitPoolGroupLaneFtfBucketsParams>
/** Signed result of `initPoolGroupLaneFtfBuckets`. */
export type ExecuteInitPoolGroupLaneFtfBucketsResult = PoolGroupExecuteResult &
  InitPoolGroupLaneFtfBucketsResult

/**
 * `stamp_lane_rate_limits` (2i P-T, the post-upgrade crank): stamps linked lanes written under 2h
 * with the rate-limit config they apply now (`RATE_LIMIT_SYNCED`), without a refill, so a later
 * record edit refills them on next use as on EVM. Permissionless; needs a 2i program. Run it after
 * `migratePoolGroupLanes` (revision-0 lanes are refused, `LaneNotMigrated`) and before any old
 * client's `reset_lane_buckets` (refused on an unstamped lane).
 *
 * Packing: a transaction holds about 9 lanes when their accounts are passed inline, and 19 (one
 * instruction's maximum) with a lookup table holding them in `budget.lookupTableAddresses`. When the
 * plan packs fewer than 19 per transaction, the result's follow-ups include a `createLookupTable`
 * with the accounts no passed table holds; create it and rerun to stamp in fewer transactions.
 */
export type StampPoolGroupLaneRateLimitsParams = PoolGroupWriteParams & {
  /** The lanes' chain. */
  remoteChainSelector: bigint
  /** The lanes' mints; omitted, every linked lane of the chain not yet stamped (`getProgramAccounts`). */
  tokenAddresses?: string[]
}
/** What `stampPoolGroupLaneRateLimits` does. */
export type StampPoolGroupLaneRateLimitsResult = {
  /** The lanes stamped. */
  lanes: PoolGroupLaneKey[]
  /** Linked lanes at revision 0, left out: run `migratePoolGroupLanes` for them first. */
  notMigrated: PoolGroupLaneKey[]
}
/** Unsigned params of `stampPoolGroupLaneRateLimits`. */
export type GenerateStampPoolGroupLaneRateLimitsParams = SolanaGenerateParams<
  StampPoolGroupLaneRateLimitsParams & PoolGroupGenerateBatchOptions
>
/** Unsigned result of `stampPoolGroupLaneRateLimits`. */
export type GenerateStampPoolGroupLaneRateLimitsResult = PoolGroupUnsignedResult &
  StampPoolGroupLaneRateLimitsResult
/** Signed params of `stampPoolGroupLaneRateLimits`; durable nonces are refused here. */
export type ExecuteStampPoolGroupLaneRateLimitsParams =
  SolanaExecuteParams<StampPoolGroupLaneRateLimitsParams>
/** Signed result of `stampPoolGroupLaneRateLimits`. */
export type ExecuteStampPoolGroupLaneRateLimitsResult = PoolGroupExecuteResult &
  StampPoolGroupLaneRateLimitsResult

/** A RATE_LIMIT target: the group's chain records, or a named policy's. */
export type PoolGroupRateLimitTarget =
  | 'group'
  | {
      /** The named policy. */
      policyId: number
    }

/**
 * `set_parity_cutover`: the owner's one-way 2h cutover. From then on, on the group's linked lanes,
 * a revision-0 lane fails `LaneNotMigrated` and RATE_LIMIT from an unbound record fails
 * `RateLimitDecimalsUnbound`.
 */
export type SetPoolGroupParityCutoverParams = PoolGroupWriteParams & {
  /** Must be `true`: the cutover is asked for explicitly. */
  cutover: true
  /** Must be `true`: the cutover cannot be undone. */
  confirmIrreversible: true
  /**
   * What the cutover makes fail closed, accepted: each list must equal exactly what the pre-flight
   * finds (a superset or a subset is refused).
   */
  acknowledge?: {
    /** Linked lanes still at revision 0 (they fail `LaneNotMigrated`). */
    revisionZeroLanes?: PoolGroupLaneKey[]
    /** Unbound RATE_LIMIT targets with lanes drawing from them (they fail `RateLimitDecimalsUnbound`). */
    unboundTargets?: PoolGroupRateLimitTarget[]
    /**
     * Live lanes the cutover stops through the membership rules (S9c, make-fail A22/A23): rule 6
     * (`LaneMintNotMember`, a lane of a mint that is not a bound member) and rule 7
     * (`SubsetTokenNotFound`, a hand-linked lane outside its chain record's subset). Exact: list
     * every such lane open before the cutover, once its remote side stopped sending; a lane paused
     * both ways needs no entry.
     */
    stoppedLanes?: PoolGroupLaneKey[]
  }
}
/** What `setPoolGroupParityCutover` leaves. */
export type SetPoolGroupParityCutoverResult = {
  /** The lanes the cutover makes fail closed (acknowledged), with the program error. */
  failsClosed: (PoolGroupLaneKey & {
    /** The program error. */
    code: string
    /** Why. */
    reason: string
  })[]
}
/** Unsigned params of `setPoolGroupParityCutover`. */
export type GenerateSetPoolGroupParityCutoverParams = SolanaGenerateParams<
  SetPoolGroupParityCutoverParams & PoolGroupGenerateBatchOptions
>
/** Unsigned result of `setPoolGroupParityCutover`. */
export type GenerateSetPoolGroupParityCutoverResult = PoolGroupUnsignedResult &
  SetPoolGroupParityCutoverResult
/** Signed params of `setPoolGroupParityCutover`; durable nonces are refused here. */
export type ExecuteSetPoolGroupParityCutoverParams =
  SolanaExecuteParams<SetPoolGroupParityCutoverParams>
/** Signed result of `setPoolGroupParityCutover`. */
export type ExecuteSetPoolGroupParityCutoverResult = PoolGroupExecuteResult &
  SetPoolGroupParityCutoverResult

/**
 * `clear_record_legacy_pools`: clears the legacy flags a record's remote pools carry from 2g, after
 * the group's cutover, so RemotePool writes on the record pass again. `REMOTE_POOL_ROLE` (or
 * `CONFIG_ROLE` / `POLICY_ROLE`).
 */
export type ClearPoolGroupRecordLegacyPoolsParams = PoolGroupWriteParams & {
  /** One record, of this chain; omitted, every flagged record of the target. */
  remoteChainSelector?: bigint
  /** The named policy whose records to clear; omitted, the group's chain records. */
  policyId?: number
}
/** What `clearPoolGroupRecordLegacyPools` clears. */
export type ClearPoolGroupRecordLegacyPoolsResult = {
  /** Per record: its chain and how many flagged pools it clears. */
  cleared: {
    /** The record's chain. */
    remoteChainSelector: bigint
    /** Flagged pools cleared. */
    pools: number
  }[]
}
/** Unsigned params of `clearPoolGroupRecordLegacyPools`. */
export type GenerateClearPoolGroupRecordLegacyPoolsParams = SolanaGenerateParams<
  ClearPoolGroupRecordLegacyPoolsParams & PoolGroupGenerateBatchOptions
>
/** Unsigned result of `clearPoolGroupRecordLegacyPools`. */
export type GenerateClearPoolGroupRecordLegacyPoolsResult = PoolGroupUnsignedResult &
  ClearPoolGroupRecordLegacyPoolsResult
/** Signed params of `clearPoolGroupRecordLegacyPools`; durable nonces are refused here. */
export type ExecuteClearPoolGroupRecordLegacyPoolsParams =
  SolanaExecuteParams<ClearPoolGroupRecordLegacyPoolsParams>
/** Signed result of `clearPoolGroupRecordLegacyPools`. */
export type ExecuteClearPoolGroupRecordLegacyPoolsResult = PoolGroupExecuteResult &
  ClearPoolGroupRecordLegacyPoolsResult

/** One step of a RATE_LIMIT decimals binding session (`BindingStep`). */
export type PoolGroupBindingStep =
  | {
      /** Opens a session binding the target to `decimals`. */
      kind: 'begin'
      /** The decimals (an integer 0-255). */
      decimals: number
      /**
       * Count lanes with other decimals as stranded instead of refusing them. A stranded lane fails
       * every transfer as soon as `finish` lands, before any cutover: prefer moving it to inline
       * RATE_LIMIT first.
       */
      force?: boolean
    }
  | {
      /** Counts lanes of one chain into the session (permissionless). */
      kind: 'prove'
      /** The chain. */
      remoteChainSelector: bigint
      /** The lanes' mints; lanes the session already counted are left out. */
      tokenAddresses: string[]
    }
  | {
      /** Binds the target once every lane is counted. */
      kind: 'finish'
      /** The owner's raise-only repair of a lane total below the lanes proved. */
      acceptProved?: boolean
      /** With a forced session: exactly the lanes the binding strands (they fail closed at once). */
      strandedLanes?: PoolGroupLaneKey[]
      /** Must be `true` with `strandedLanes`. */
      confirmFailClosed?: boolean
    }
  | {
      /** Closes the open session without binding. */
      kind: 'cancel'
    }

/**
 * `set_rate_limit_decimals`: one step of a binding session (low level; the planner
 * `bindPoolGroupRateLimitDecimals` is the normal entry).
 */
export type SetPoolGroupRateLimitDecimalsParams = PoolGroupWriteParams & {
  /** The named policy to bind; omitted or `null`, the group's chain records. */
  policyId?: number | null
  /** The step. */
  step: PoolGroupBindingStep
  /** Most lanes per `prove` transaction; defaults to 10. */
  lanesPerTransaction?: number
}
/** What a binding step leaves. */
export type SetPoolGroupRateLimitDecimalsResult = {
  /** What an open session freezes (onboarding and assignments touching the target); empty after it. */
  freezes: string[]
  /** `prove`: the lanes the transactions count; lanes counted already are left out. */
  proved: PoolGroupLaneKey[]
  /** `finish`: lanes the binding makes fail closed (stranded, acknowledged). */
  failsClosed: PoolGroupLaneKey[]
}
/** Unsigned params of `setPoolGroupRateLimitDecimals`. */
export type GenerateSetPoolGroupRateLimitDecimalsParams = SolanaGenerateParams<
  SetPoolGroupRateLimitDecimalsParams & PoolGroupGenerateBatchOptions
>
/** Unsigned result of `setPoolGroupRateLimitDecimals`. */
export type GenerateSetPoolGroupRateLimitDecimalsResult = PoolGroupUnsignedResult &
  SetPoolGroupRateLimitDecimalsResult
/** Signed params of `setPoolGroupRateLimitDecimals`; durable nonces are refused here. */
export type ExecuteSetPoolGroupRateLimitDecimalsParams =
  SolanaExecuteParams<SetPoolGroupRateLimitDecimalsParams>
/** Signed result of `setPoolGroupRateLimitDecimals`. */
export type ExecuteSetPoolGroupRateLimitDecimalsResult = PoolGroupExecuteResult &
  SetPoolGroupRateLimitDecimalsResult

// ─── 2i writes (S11: P-L, P-H, P-G) ───────────────────────────────────────────────────────────

/**
 * `group_exit(FileNotice)` (2i P-G a1): the token owner files an exit notice against a pause of the
 * pool group that covers its token now (the group pause, the token pause, or with
 * `remoteChainSelector` a chain or lane pause). After 7 days the notice lets the owner's unlink,
 * opt-out close and leave pass the pause, for 7 days. The owner pays the notice rent.
 */
export type FilePoolGroupExitNoticeParams = PoolGroupWriteParams & {
  /** The token (its pool owner signs as `authority`). */
  tokenAddress: string
  /** The chain whose chain or lane pause covers the token (the pair proof); omitted: a group or token pause. */
  remoteChainSelector?: bigint
}
/** `group_exit(CloseNotice)`: the token owner at any time, anyone once expired; rent to the filer. */
export type ClosePoolGroupExitNoticeParams = PoolGroupWriteParams & {
  /** The token whose notice against the pool group closes. */
  tokenAddress: string
}
/**
 * `group_exit(ReleaseLeftSlot)` (2i P-G a2): the token owner frees the slot of a group its token left
 * (`poolGroupAddress` / `poolGroupId` name that old group), once the release delay passed and no lane
 * of the token is linked to it; the SDK proves every chain of the old group by the token's lane PDA.
 */
export type ReleasePoolGroupLeftSlotParams = PoolGroupWriteParams & {
  /** The token (its pool owner signs as `authority`). */
  tokenAddress: string
}
/** What `setPoolGroupProviders` sets: the remote-token source. */
export type PoolGroupRemoteTokenSourceUpdate = {
  /**
   * 2i b1 (row 21): the remote-token source of a named connection policy's scope (its own
   * `ProviderConfig`, serving only lanes of members on that policy); omitted: the group's.
   */
  policyId?: number
  /** Where materialize reads a member's remote token: its list, its uniform entry, or a provider program. */
  remoteTokenSource:
    | {
        /** The member's own list (the 2h behaviour). */
        kind: 'memberList'
      }
    | {
        /** The member's uniform entry (one token for every chain). */
        kind: 'memberUniform'
      }
    | {
        /** A provider program answering `get_remote_token`. */
        kind: 'provider'
        /** The provider program. */
        program: string
        /** At most 2 static accounts it reads. */
        staticAccounts?: string[]
        /** It reads a per-mint entry `[ccip_remote_token, mint, chain_le]` under its program. */
        perMintEntry?: boolean
      }
  /** Exactly one of the two per call. */
  uidFactory?: never
}
/** What `setPoolGroupProviders` sets: the UID factory. */
export type PoolGroupUidFactoryUpdate = {
  /**
   * The factory every linked lane's UID must come from (`null` removes it). While set, a linked lane
   * whose UID is not proved at the current generation fails closed on send and receive
   * (`UidNotVerified`): prove each with `provePoolGroupLaneUid`.
   */
  uidFactory: {
    /** The factory program answering `token_address`. */
    program: string
    /** At most 2 static accounts it reads. */
    staticAccounts?: string[]
    /** It reads a per-UID entry `[ccip_uid, uid]` under its program. */
    perUidEntry?: boolean
  } | null
  /** Exactly one of the two per call. */
  remoteTokenSource?: never
  /** A factory is the group's only. */
  policyId?: never
}
/**
 * `set_group_providers` (2i P-H a11/a17): the pool group's remote-token source (CONNECTION's policy
 * gate) or its UID factory (CONFIG or TOKEN_MANAGER). Exactly one of the two per call.
 */
export type SetPoolGroupProvidersParams = PoolGroupWriteParams &
  (PoolGroupRemoteTokenSourceUpdate | PoolGroupUidFactoryUpdate)
/** `prove_lane_uid` (2i P-H a17, permissionless): proves a linked lane's UID against the group's factory. */
export type ProvePoolGroupLaneUidParams = PoolGroupWriteParams & {
  /** The lane's token. */
  tokenAddress: string
  /** The lane's chain. */
  remoteChainSelector: bigint
}
/**
 * `set_policy_remote_pool_entry` (2i P-L a15, `REMOTE_POOL_ROLE`'s policy gate): one more trusted
 * remote pool of a chain record beyond its 8 inline ones (long format only), or its removal.
 */
export type SetPoolGroupPolicyRemotePoolEntryParams = PoolGroupWriteParams & {
  /** The record's chain. */
  remoteChainSelector: bigint
  /** The named policy's record; omitted: the group's chain record. */
  policyId?: number
  /** The remote pool, in the remote chain's address format. */
  remotePoolAddress: string
  /** `true` adds it (the authority pays the entry), `false` removes it. */
  add: boolean
  /** Adding: unused. Removing: must be the entry's stored payer (the default), who gets the rent. */
  rentReceiver?: string
}
/**
 * `set_send_budget` (2i P-L §8A): a record's send-budget mode (`SECURITY`'s policy gate: `'wide'`
 * admits lanes using named slots 4-5 with fewer hook keys), or the owner's recount of its wide lanes.
 */
export type SetPoolGroupSendBudgetParams = PoolGroupWriteParams & {
  /** The record's chain. */
  remoteChainSelector: bigint
  /** The named policy's record; omitted: the group's chain record. */
  policyId?: number
} & (
    | {
        /** The mode to set. */
        mode: 'narrow' | 'wide'
        /** Exactly one of `mode` and `recountWideLanes`. */
        recountWideLanes?: never
      }
    | {
        /** The owner's recount of the record's wide lanes. */
        recountWideLanes: number
        /** Exactly one of `mode` and `recountWideLanes`. */
        mode?: never
      }
  )
/**
 * The owner's flip of one policy-engine instance to its scoped signer (2i P-H a13, recheck N-1): every
 * SECURITY section of the pool group (default, chain records, named policies and their records)
 * using the instance unscoped is set scoped in one transaction, so a latching engine never sees the
 * 2h signer after its first scoped attach. The first section detaches the 2h attach; the rest skip
 * their detach (`skip_detach`, the owner's), as the latched engine would refuse it.
 */
export type FlipPoolGroupEngineScopeParams = PoolGroupWriteParams & {
  /** The engine program. */
  engineProgram: string
  /**
   * The instance's static accounts; omitted: the program's one instance attached unscoped (refused
   * when more than one is).
   */
  staticAccounts?: string[]
}
/** What a flip does. */
export type FlipPoolGroupEngineScopeResult = {
  /**
   * The sections whose 2h attach is left in place (`skip_detach`): every section after the first,
   * which the latched engine would refuse to detach with the 2h signer. Each is evented
   * (`PolicyEngineLeftAttached`).
   */
  skippedDetach: {
    /** The chain record's chain; omitted: a default section. */
    remoteChainSelector?: bigint
    /** The named policy; omitted: the group's own sections. */
    policyId?: number
  }[]
  /** The sections flipped, in transaction order (`'default'`, a chain, a policy id, or both). */
  sections: {
    /** The chain record's chain; omitted: a default section. */
    remoteChainSelector?: bigint
    /** The named policy; omitted: the group's own sections. */
    policyId?: number
  }[]
}
/** Unsigned params of `filePoolGroupExitNotice`. */
export type GenerateFilePoolGroupExitNoticeParams =
  SolanaGenerateParams<FilePoolGroupExitNoticeParams>
/** Unsigned result of `filePoolGroupExitNotice`. */
export type GenerateFilePoolGroupExitNoticeResult = PoolGroupUnsignedResult
/** Signed result of `filePoolGroupExitNotice`. */
export type ExecuteFilePoolGroupExitNoticeResult = PoolGroupExecuteResult
/** Signed params of `filePoolGroupExitNotice`. */
export type ExecuteFilePoolGroupExitNoticeParams =
  SolanaExecuteParams<FilePoolGroupExitNoticeParams>
/** Unsigned params of `closePoolGroupExitNotice`. */
export type GenerateClosePoolGroupExitNoticeParams =
  SolanaGenerateParams<ClosePoolGroupExitNoticeParams>
/** Unsigned result of `closePoolGroupExitNotice`. */
export type GenerateClosePoolGroupExitNoticeResult = PoolGroupUnsignedResult
/** Signed result of `closePoolGroupExitNotice`. */
export type ExecuteClosePoolGroupExitNoticeResult = PoolGroupExecuteResult
/** Signed params of `closePoolGroupExitNotice`. */
export type ExecuteClosePoolGroupExitNoticeParams =
  SolanaExecuteParams<ClosePoolGroupExitNoticeParams>
/** A former group's claim on a token's fee vault, by the claim's group (2i-g). */
export type SweepPoolGroupFeeClaimParams = PoolGroupWriteParams & {
  /** The token that left the group (its `[FEE_VAULT, mint]` PDA holds the claim). Anyone signs. */
  tokenAddress: string
}
/** `releasePoolGroupFeeClaim`: the claim's group FEE_COLLECTOR_ROLE holder signs as `authority`. */
export type ReleasePoolGroupFeeClaimParams = PoolGroupWriteParams & {
  /** The token that left the group. */
  tokenAddress: string
}
/** `withdrawPoolGroupFeeEscrow`: the group's FEE_COLLECTOR_ROLE holder signs as `authority`. */
export type WithdrawPoolGroupFeeEscrowParams = PoolGroupWriteParams & {
  /** The fee token to withdraw from the group fee escrow. */
  feeTokenAddress: string
  /** The receiving wallet: its associated token account is created first if missing (payer pays). */
  recipient: string
  /** The amount in base units; defaults to the escrow's whole balance of the token. */
  amount?: bigint
}

/** One entry of a drain, predicted (or, once landed, from its events). */
export type PoolGroupFeeClaimDrainEntry = {
  feeTokenMint: string
  /** Owed before the drain. */
  owed: bigint
  /** The vault's balance before the drain. */
  balance: bigint
  /**
   * `moved` (the held part goes to `destination`), `unswept` (stays owed: `reason`), `cleared`
   * (nothing left to move: an empty vault or a closed fee mint), `nothing` (owed 0).
   */
  outcome: 'moved' | 'unswept' | 'cleared' | 'nothing'
  /** Moved, for `moved`. */
  amount?: bigint
  /** The destination token account (the group recipient's, or the escrow's). */
  destination?: string
  /** The destination is the group fee escrow (the recipient's account is frozen or memo-gated). */
  toEscrow?: boolean
  /** For `unswept`: `VaultFrozen`, `MintPaused`, `MintTransferHook` (the source), `RecipientFrozen`, `RecipientRequiresMemo` (the destination) or `NoRecipient`. */
  reason?: string
  /** What stays owed after the drain. */
  owedLeft: bigint
}
/** Result fields of `sweepPoolGroupFeeClaim`. */
export type SweepPoolGroupFeeClaimResult = {
  /** The claim's account (the `[FEE_VAULT, mint]` PDA). */
  claim: string
  /** Each entry, in claim order. */
  entries: PoolGroupFeeClaimDrainEntry[]
  /** Nothing stays owed: the claim closes (`FeeClaimReleased` Drained), its rent to its payer. */
  settled: boolean
}
/** Result fields of `releasePoolGroupFeeClaim`. */
export type ReleasePoolGroupFeeClaimResult = {
  claim: string
  /** What the group gives up to the token owner. */
  entries: { feeTokenMint: string; owed: bigint }[]
}
/** Result fields of `withdrawPoolGroupFeeEscrow`. */
export type WithdrawPoolGroupFeeEscrowResult = {
  /** The group fee escrow PDA. */
  escrow: string
  /** Its balance of the token before the withdrawal. */
  balance: bigint
  /** The amount withdrawn. */
  amount: bigint
  /** The receiving token account. */
  recipient: string
}
/** Unsigned params of `sweepPoolGroupFeeClaim`. */
export type GenerateSweepPoolGroupFeeClaimParams =
  SolanaGenerateParams<SweepPoolGroupFeeClaimParams>
/** Unsigned result of `sweepPoolGroupFeeClaim`. */
export type GenerateSweepPoolGroupFeeClaimResult = PoolGroupUnsignedResult &
  SweepPoolGroupFeeClaimResult
/** Signed params of `sweepPoolGroupFeeClaim`. */
export type ExecuteSweepPoolGroupFeeClaimParams = SolanaExecuteParams<SweepPoolGroupFeeClaimParams>
/** Signed result of `sweepPoolGroupFeeClaim`. */
export type ExecuteSweepPoolGroupFeeClaimResult = PoolGroupExecuteResult &
  SweepPoolGroupFeeClaimResult
/** Unsigned params of `releasePoolGroupFeeClaim`. */
export type GenerateReleasePoolGroupFeeClaimParams =
  SolanaGenerateParams<ReleasePoolGroupFeeClaimParams>
/** Unsigned result of `releasePoolGroupFeeClaim`. */
export type GenerateReleasePoolGroupFeeClaimResult = PoolGroupUnsignedResult &
  ReleasePoolGroupFeeClaimResult
/** Signed params of `releasePoolGroupFeeClaim`. */
export type ExecuteReleasePoolGroupFeeClaimParams =
  SolanaExecuteParams<ReleasePoolGroupFeeClaimParams>
/** Signed result of `releasePoolGroupFeeClaim`. */
export type ExecuteReleasePoolGroupFeeClaimResult = PoolGroupExecuteResult &
  ReleasePoolGroupFeeClaimResult
/** Unsigned params of `withdrawPoolGroupFeeEscrow`. */
export type GenerateWithdrawPoolGroupFeeEscrowParams =
  SolanaGenerateParams<WithdrawPoolGroupFeeEscrowParams>
/** Unsigned result of `withdrawPoolGroupFeeEscrow`. */
export type GenerateWithdrawPoolGroupFeeEscrowResult = PoolGroupUnsignedResult &
  WithdrawPoolGroupFeeEscrowResult
/** Signed params of `withdrawPoolGroupFeeEscrow`. */
export type ExecuteWithdrawPoolGroupFeeEscrowParams =
  SolanaExecuteParams<WithdrawPoolGroupFeeEscrowParams>
/** Signed result of `withdrawPoolGroupFeeEscrow`. */
export type ExecuteWithdrawPoolGroupFeeEscrowResult = PoolGroupExecuteResult &
  WithdrawPoolGroupFeeEscrowResult

/** Unsigned params of `releasePoolGroupLeftSlot`. */
export type GenerateReleasePoolGroupLeftSlotParams =
  SolanaGenerateParams<ReleasePoolGroupLeftSlotParams>
/** Unsigned result of `releasePoolGroupLeftSlot`. */
export type GenerateReleasePoolGroupLeftSlotResult = PoolGroupUnsignedResult
/** Signed result of `releasePoolGroupLeftSlot`. */
export type ExecuteReleasePoolGroupLeftSlotResult = PoolGroupExecuteResult
/** Signed params of `releasePoolGroupLeftSlot`. */
export type ExecuteReleasePoolGroupLeftSlotParams =
  SolanaExecuteParams<ReleasePoolGroupLeftSlotParams>
/** Unsigned params of `setPoolGroupProviders`. */
export type GenerateSetPoolGroupProvidersParams = SolanaGenerateParams<SetPoolGroupProvidersParams>
/** Unsigned result of `setPoolGroupProviders`. */
export type GenerateSetPoolGroupProvidersResult = PoolGroupUnsignedResult
/** Signed result of `setPoolGroupProviders`. */
export type ExecuteSetPoolGroupProvidersResult = PoolGroupExecuteResult
/** Signed params of `setPoolGroupProviders`. */
export type ExecuteSetPoolGroupProvidersParams = SolanaExecuteParams<SetPoolGroupProvidersParams>
/** Unsigned params of `provePoolGroupLaneUid`. */
export type GenerateProvePoolGroupLaneUidParams = SolanaGenerateParams<ProvePoolGroupLaneUidParams>
/** Unsigned result of `provePoolGroupLaneUid`. */
export type GenerateProvePoolGroupLaneUidResult = PoolGroupUnsignedResult
/** Signed result of `provePoolGroupLaneUid`. */
export type ExecuteProvePoolGroupLaneUidResult = PoolGroupExecuteResult
/** Signed params of `provePoolGroupLaneUid`. */
export type ExecuteProvePoolGroupLaneUidParams = SolanaExecuteParams<ProvePoolGroupLaneUidParams>
/** Unsigned params of `setPoolGroupPolicyRemotePoolEntry`. */
export type GenerateSetPoolGroupPolicyRemotePoolEntryParams =
  SolanaGenerateParams<SetPoolGroupPolicyRemotePoolEntryParams>
/** Unsigned result of `setPoolGroupPolicyRemotePoolEntry`. */
export type GenerateSetPoolGroupPolicyRemotePoolEntryResult = PoolGroupUnsignedResult
/** Signed result of `setPoolGroupPolicyRemotePoolEntry`. */
export type ExecuteSetPoolGroupPolicyRemotePoolEntryResult = PoolGroupExecuteResult
/** Signed params of `setPoolGroupPolicyRemotePoolEntry`. */
export type ExecuteSetPoolGroupPolicyRemotePoolEntryParams =
  SolanaExecuteParams<SetPoolGroupPolicyRemotePoolEntryParams>
/** Unsigned params of `setPoolGroupSendBudget`. */
export type GenerateSetPoolGroupSendBudgetParams =
  SolanaGenerateParams<SetPoolGroupSendBudgetParams>
/** Unsigned result of `setPoolGroupSendBudget`. */
export type GenerateSetPoolGroupSendBudgetResult = PoolGroupUnsignedResult
/** Signed result of `setPoolGroupSendBudget`. */
export type ExecuteSetPoolGroupSendBudgetResult = PoolGroupExecuteResult
/** Signed params of `setPoolGroupSendBudget`. */
export type ExecuteSetPoolGroupSendBudgetParams = SolanaExecuteParams<SetPoolGroupSendBudgetParams>
/** Unsigned params of `flipPoolGroupEngineScope`. */
export type GenerateFlipPoolGroupEngineScopeParams =
  SolanaGenerateParams<FlipPoolGroupEngineScopeParams>
/** Unsigned result of `flipPoolGroupEngineScope`. */
export type GenerateFlipPoolGroupEngineScopeResult = PoolGroupUnsignedResult &
  FlipPoolGroupEngineScopeResult
/** Signed params of `flipPoolGroupEngineScope`. */
export type ExecuteFlipPoolGroupEngineScopeParams =
  SolanaExecuteParams<FlipPoolGroupEngineScopeParams>
/** Signed result of `flipPoolGroupEngineScope`. */
export type ExecuteFlipPoolGroupEngineScopeResult = PoolGroupExecuteResult &
  FlipPoolGroupEngineScopeResult

// ─── 2i b1: member assignment, resync, named lane modes ───────────────────────────────────────

/**
 * `assign_member_policies` (2i b1, EVM `applyToken*PolicyUpdates`): one policy type of a batch of
 * members moves to a named policy or to the group's own records. Gate: `CONFIG_ROLE`,
 * `TOKEN_MANAGER_ROLE` or the type's role; CONNECTION needs `CONFIG_ROLE` or `TOKEN_MANAGER_ROLE`
 * (it changes the lanes' allowed finality).
 */
export type AssignPoolGroupMemberPoliciesParams = PoolGroupWriteParams & {
  /** The policy type to assign. */
  policyType: LaneRecordType
  /** The named policy, or `null` for the group's own records. */
  policyId: number | null
  /** The members, by mint; they must share their current source of the type. */
  tokenAddresses: string[]
  /**
   * Resync the members' lanes after the assignment (`assign_lane_policies` with `follow_member`),
   * in the same transaction where it fits; defaults to `true`. Without it the lanes stay stale
   * (fail closed) until `resyncPoolGroupMemberLanes` runs: the result lists it first among its
   * `followUps` (before a SECURITY move's member CCV sync, which serves only resynced lanes).
   */
  resync?: boolean
}
/** Result fields of `assignPoolGroupMemberPolicies`. */
export type AssignPoolGroupMemberPoliciesResult = {
  /** The members' source before (`null`: the group's records). */
  previousPolicyId: number | null
  /** Lanes resynced in the assignment's transactions. */
  resynced: PoolGroupLaneKey[]
  /**
   * Lanes left stale: resynced in later transactions (the bundle did not fit), or not resyncable
   * (the record they would follow is missing). Findings `LANE_ASSIGNMENT_STALE` say which.
   */
  stale: PoolGroupLaneKey[]
}
/** Unsigned params of `assignPoolGroupMemberPolicies`. */
export type GenerateAssignPoolGroupMemberPoliciesParams =
  SolanaGenerateParams<AssignPoolGroupMemberPoliciesParams>
/** Unsigned result of `assignPoolGroupMemberPolicies`. */
export type GenerateAssignPoolGroupMemberPoliciesResult = PoolGroupUnsignedResult &
  AssignPoolGroupMemberPoliciesResult
/** Signed params of `assignPoolGroupMemberPolicies`. */
export type ExecuteAssignPoolGroupMemberPoliciesParams =
  SolanaExecuteParams<AssignPoolGroupMemberPoliciesParams>
/** Signed result of `assignPoolGroupMemberPolicies`. */
export type ExecuteAssignPoolGroupMemberPoliciesResult = PoolGroupExecuteResult &
  AssignPoolGroupMemberPoliciesResult

/** The lane resync (2i b1 `assign_lane_policies` with `follow_member`, permissionless). */
export type ResyncPoolGroupMemberLanesParams = PoolGroupWriteParams & {
  /** The members, by mint. */
  tokenAddresses: string[]
  /** The chains; defaults to every chain of the group. */
  remoteChainSelectors?: bigint[]
}
/** Result fields of `resyncPoolGroupMemberLanes`. */
export type ResyncPoolGroupMemberLanesResult = {
  /** The lanes resynced. */
  lanes: PoolGroupLaneKey[]
  /** Lanes no resync can make current (the record they would follow is missing). */
  unresyncable: (PoolGroupLaneKey & {
    /** Why, and the way forward. */
    reason: string
  })[]
}
/** Unsigned params of `resyncPoolGroupMemberLanes`. */
export type GenerateResyncPoolGroupMemberLanesParams =
  SolanaGenerateParams<ResyncPoolGroupMemberLanesParams>
/** Unsigned result of `resyncPoolGroupMemberLanes`. */
export type GenerateResyncPoolGroupMemberLanesResult = PoolGroupUnsignedResult &
  ResyncPoolGroupMemberLanesResult
/** Signed params of `resyncPoolGroupMemberLanes`. */
export type ExecuteResyncPoolGroupMemberLanesParams =
  SolanaExecuteParams<ResyncPoolGroupMemberLanesParams>
/** Signed result of `resyncPoolGroupMemberLanes`. */
export type ExecuteResyncPoolGroupMemberLanesResult = PoolGroupExecuteResult &
  ResyncPoolGroupMemberLanesResult

/**
 * `set_group_chain_lanes` on a named connection policy's chain record (2i b1, EVM
 * `applySubsetTokenUpdates` per policy): its lane mode, driven pause and subset. CONFIG, POLICY or
 * CONNECTION for lane changes; the pause roles for the pause (a connection writer sets it only when
 * enabling, which starts paused).
 */
export type SetPoolGroupPolicyChainLanesParams = PoolGroupWriteParams & {
  /** The named connection policy. */
  policyId: number
  /** The chain of its record. */
  remoteChainSelector: bigint
  /** The lane mode; defaults to the record's. */
  laneMode?: PoolGroupLaneMode
  /** The driven lanes' pause; defaults to the record's; required (`true`) when enabling from `'off'`. */
  drivenLanesPaused?: boolean
  /** Members to add to the subset, by mint; each must be assigned this connection policy. */
  addTokens?: string[]
  /** Members to remove from the subset, by mint (each passed, so its subset count stays exact). */
  removeTokens?: string[]
}
/** Unsigned params of `setPoolGroupPolicyChainLanes`. */
export type GenerateSetPoolGroupPolicyChainLanesParams =
  SolanaGenerateParams<SetPoolGroupPolicyChainLanesParams>
/** Unsigned result of `setPoolGroupPolicyChainLanes`. */
export type GenerateSetPoolGroupPolicyChainLanesResult = PoolGroupUnsignedResult
/** Signed params of `setPoolGroupPolicyChainLanes`. */
export type ExecuteSetPoolGroupPolicyChainLanesParams =
  SolanaExecuteParams<SetPoolGroupPolicyChainLanesParams>
/** Signed result of `setPoolGroupPolicyChainLanes`. */
export type ExecuteSetPoolGroupPolicyChainLanesResult = PoolGroupExecuteResult

/** A `group_fence` action (2i b2, the group owner). */
export type PoolGroupFenceAction =
  | {
      /**
       * Step 1: creates the group's `GroupSync` (the owner pays), copying its pause, cutover and
       * cap. From here every linked lane's transfer carries it (one more read-only account).
       */
      action: 'createSync'
      /** Grace of routine paged writes, in seconds (0 to 3,600; default 120). */
      graceSecs?: number
    }
  | {
      /**
       * Step 2, one way: fences every chain record (at most 48, all passed). Wait one inbound
       * execution window after `createSync`.
       */
      action: 'enable'
    }
  | {
      /** Sets the grace of later routine Begins (0 to 3,600 s). */
      action: 'setGrace'
      /** Seconds (0 to 3,600). */
      graceSecs: number
    }
  | {
      /**
       * Frees the open session of the group's records (`policyId` omitted) or of a named policy:
       * records not stamped keep their values. Re-Begin each abandoned type to converge.
       */
      action: 'abandonSession'
      /** The named policy whose session is abandoned; omitted, the group's records'. */
      policyId?: number
    }
/**
 * Params of `setPoolGroupFence` (2i b2 `group_fence`). Signer: the pool group owner.
 */
export type SetPoolGroupFenceParams = PoolGroupWriteParams & PoolGroupFenceAction
/** What `setPoolGroupFence` adds to its result. */
export type SetPoolGroupFenceResult = {
  /** What the action changes for the group's lanes and senders (the fence is one way). */
  warnings: string[]
}
/** Unsigned params of `setPoolGroupFence`. */
export type GenerateSetPoolGroupFenceParams = SolanaGenerateParams<SetPoolGroupFenceParams>
/** Unsigned result of `setPoolGroupFence`. */
export type GenerateSetPoolGroupFenceResult = PoolGroupUnsignedResult & SetPoolGroupFenceResult
/** Signed params of `setPoolGroupFence`. */
export type ExecuteSetPoolGroupFenceParams = SolanaExecuteParams<SetPoolGroupFenceParams>
/** Signed result of `setPoolGroupFence`. */
export type ExecuteSetPoolGroupFenceResult = PoolGroupExecuteResult & SetPoolGroupFenceResult

/** Params of `syncPoolGroupRecords` (2i b2, permissionless). */
export type SyncPoolGroupRecordsParams = PoolGroupWriteParams & {
  /**
   * The session to page: a named policy's id, `null` for the group's own records; omitted, every
   * open session.
   */
  policyId?: number | null
  /** At most this many pages (transactions); the rest is a follow-up. */
  maxPages?: number
}
/** What `syncPoolGroupRecords` adds to its result. */
export type SyncPoolGroupRecordsResult = {
  /** The open sessions it pages, as read. */
  sessions: PoolGroupSyncSession[]
  /** Pages built. */
  pages: number
  /** Pages left out by `maxPages`. */
  pagesLeft: number
  /** Signed path: records a page rejected (`GroupSyncRecordRejected`: detach or supersede them). */
  rejectedRecords?: string[]
  /** Signed path: the sessions that completed (`GroupSyncCompleted`; `null` = the group's records). */
  completed?: (string | null)[]
}
/** Unsigned params of `syncPoolGroupRecords`. */
export type GenerateSyncPoolGroupRecordsParams = SolanaGenerateParams<SyncPoolGroupRecordsParams>
/** Unsigned result of `syncPoolGroupRecords`. */
export type GenerateSyncPoolGroupRecordsResult = PoolGroupUnsignedResult &
  SyncPoolGroupRecordsResult
/** Signed params of `syncPoolGroupRecords`. */
export type ExecuteSyncPoolGroupRecordsParams = SolanaExecuteParams<SyncPoolGroupRecordsParams>
/** Signed result of `syncPoolGroupRecords`. */
export type ExecuteSyncPoolGroupRecordsResult = PoolGroupExecuteResult & SyncPoolGroupRecordsResult

/** Params of `syncPoolGroupMemberCCVs` (2i b3a, permissionless). */
export type SyncPoolGroupMemberCCVsParams = PoolGroupWriteParams & {
  /**
   * The SECURITY source to copy: a named policy carrying SECURITY; omitted, the group's own
   * records. One call per source.
   */
  policyId?: number
  /** The members (mints) to sync; omitted, every member assigned SECURITY from the source. */
  tokenAddresses?: string[]
  /**
   * Only these chains (after a chain-specific CCV write); omitted, every chain of the source. A
   * member section is refreshed from the default either way.
   */
  remoteChainSelectors?: bigint[]
  /**
   * Lanes to take off the mint copy, back to their own lane copy: each is bundled after its lane
   * copy's sync in the same transaction (`MintCcvLaneCopyStale` otherwise).
   */
  lanesOff?: PoolGroupLaneKey[]
  /**
   * 2i-e (UD-e2): when a member's crank cannot finish before a pending CCV set activates (its copy
   * holds 9 sets and no set frees: an overlapping notice, R-e1), or its chains need 9 distinct
   * schedules (T4), the plan takes the lanes of one set (the side with fewer lanes) off the copy
   * onto their own lane copies, synced in the same transaction, so they keep working. Default
   * `true`. `false`: nothing is spilled, and the lanes that will fail at the activation are
   * reported (`CCVS_FAIL_AT_ACTIVATION`); crank again after it.
   */
  spillToLaneCopies?: boolean
}
/** What `syncPoolGroupMemberCCVs` adds to its result. */
export type SyncPoolGroupMemberCCVsResult = {
  /** The members synced. */
  members: string[]
  /** Eligible lanes moved (back) onto the copy, with their record (N3-1). */
  reflagged: PoolGroupLaneKey[]
  /** Lanes taken off, as asked. */
  lanesOff: PoolGroupLaneKey[]
  /** What the sync changes beyond the copies (the first section a mint gets raises the rollback floor, FR.6). */
  warnings: string[]
  /** Who pays: growth by the payer, a shrinking section refunds the pool owner. */
  rentNote: string
  /** Signed path: lanes left on their lane copy over capacity (`lanes_over_capacity`). */
  lanesOverCapacity?: PoolGroupLaneKey[]
  /**
   * 2i-e: lanes the plan took off onto their own lane copies (`spillToLaneCopies`); a later member
   * sync moves them back on once a set frees (N3-1).
   */
  spilled: PoolGroupLaneKey[]
  /**
   * Signed path, 2i-e: chains whose entry a sync dropped (`entries_dropped`: stale, no room, no
   * later activation heals it). A flagged lane of one stays flagged, is served the default and
   * fails closed until the next member sync re-adds it (the follow-up).
   */
  entriesDropped?: PoolGroupLaneKey[]
}
/** Unsigned params of `syncPoolGroupMemberCCVs`. */
export type GenerateSyncPoolGroupMemberCCVsParams =
  SolanaGenerateParams<SyncPoolGroupMemberCCVsParams>
/** Unsigned result of `syncPoolGroupMemberCCVs`. */
export type GenerateSyncPoolGroupMemberCCVsResult = PoolGroupUnsignedResult &
  SyncPoolGroupMemberCCVsResult
/** Signed params of `syncPoolGroupMemberCCVs`. */
export type ExecuteSyncPoolGroupMemberCCVsParams =
  SolanaExecuteParams<SyncPoolGroupMemberCCVsParams>
/** Signed result of `syncPoolGroupMemberCCVs`. */
export type ExecuteSyncPoolGroupMemberCCVsResult = PoolGroupExecuteResult &
  SyncPoolGroupMemberCCVsResult
