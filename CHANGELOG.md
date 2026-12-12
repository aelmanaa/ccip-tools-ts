# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

- CCT SDK (Solana pool groups): support 2i-g (program `f227fc7`: the fee claim of a former group, NM1). A new stage, `2i-g`, is probed with `group_exit(SweepFeeClaim)` (feature `parity2iG`: a 2i-g program answers `FeeClaimRecordMissing` 6221). `joinPoolGroup` passes each member's `[FEE_VAULT, mint]` PDA as its fifth account (writable) on a 2i-g program, plans the member's claim as the program does (a re-join of the claim's group folds the mint and listed tokens; frozen non-mint entries, and entries whose group escrow is frozen while its recipient is gated, are dropped; the mint's own entry never is; anything else drainable is refused `FeeClaimOpen` before sending, naming the group, its collector and the drain or release), shows the claimed vaults, the claim group, its escrow and recipient accounts and the claim's rent payer after the members, packs by the actual account count, withdraws only the free part with `withdrawFirst` (and every other non-empty vault of the PDA, D-pre), and returns `feeClaims`. `closePoolGroupMembers` passes the vault PDA writable and predicts the claim a residue becomes (`feeClaims`: entries, rent, about 12.4k CU). New ops `sweepPoolGroupFeeClaim` (permissionless; predicts per-entry no-ops), `releasePoolGroupFeeClaim`, `withdrawPoolGroupFeeEscrow`, and the read `getPoolGroupFeeClaim`; the internal `readPoolGroupFeeClaimEvents` reads `FeeClaimRecorded`, `FeeClaimSwept`, `FeeClaimReleased` (Drained, Collector, Folded, Replaced, Abandoned), `MemberFeesUnswept` with its side and escrow withdrawals. `withdrawFeeTokens` and `withdrawPoolGroupMemberFeeTokens` refuse ahead what a claim holds (`FeeClaimPending`). `setPoolGroupFeeTokens` warns on listed tokens with a freeze authority. `setPoolGroupMemberLaneInline` refuses a changed fee, destination overhead or finality on a group-driven lane (`LaneGroupDriven`). Errors 6218-6222 are named with recovery text. New lane check codes `FEE_CLAIM_OWED`, `FEE_CLAIM_DROPPED`, `FEE_TOKEN_FREEZE_AUTHORITY`, `FEE_VAULT_UNLISTED`. Ship this SDK with the program upgrade: an older SDK's join fails on a 2i-g program.
- CCT SDK (Solana pool groups): the bundled pool-group IDL moved from `src/solana/idl/pool-groups-19508f7/` to `src/solana/idl/pool-groups-f227fc7/` (2i-g: the `GroupExitAction` variants `SweepFeeClaim`, `ReleaseFeeClaim` and `WithdrawFeeEscrow { amount }` are appended, the events `FeeClaimRecorded`, `FeeClaimSwept` and `FeeClaimReleased` and the errors 6218-6222 are new, doc comments). Code that deep-imported the old path through the `./src/*` export must use the new one.
- CCT SDK (Solana), fix: `appendToLookupTable`, `createLookupTable` and the pool-group lookup-table follow-ups extend a table by at most 24 addresses per instruction (30 before). A 30-address extension with a compute-unit limit prepended (the simulation and the send add one) was 1,252 B, over the 1,232-B packet, so it was tried as a v1 transaction, which a cluster without v1 refuses; a single instruction could not be split further. 24 addresses fit with a limit, a price and an authority other than the payer.
- CCT SDK (Solana pool groups): support 2i-e (program `19508f7`: the mint CCV copy can always be cranked current). A member's section holds up to 9 CCV sets (the ninth is transient while a set's chains move; new entries still need a set under 8), and the SDK reads it (a 9-set section was `InvalidStateLayout` before). `syncPoolGroupMemberCCVs` plans the 2i-e crank: entries are refreshed by their records alone (no lane), in the order evictions, moves onto present sets, stale entries that may take a set (R1' per member at delay 0), still-working classes one stored set at a time (doomed sets first), the remaining stale entries, then lanes without an entry (re-flags, the default class, re-adds after a drop) one new set per slice; a lane without an entry that needs a new set while 8 may be in use goes with its own lane copy synced first (it moves off onto it rather than `MintCcvMapFull`). Rule H is mirrored: a stale entry that works again at a later activation is never planned as a drop or a re-add. The pool owner's wallet is writable whenever a slice may drop an entry. New param `spillToLaneCopies` (default `true`): when a member's crank cannot finish before an activation (9 sets, no set frees: R-e1) or its chains need 9 schedules (T4), the lanes of one set (the side with fewer lanes) go to their own synced lane copies; `false` reports `CCVS_FAIL_AT_ACTIVATION` (new lane check code) instead. The result gains `spilled` and, signed, `entriesDropped` (from the event's new `entries_dropped`; a dropped lane is reported `CCVS_NOT_SYNCED` with a re-add follow-up), and the over-capacity text now says "no room for a new set". Heap (16 B per possible drop) and CU (a 75k slow-path premium on a later slice at or into 9 sets; 10 schedule compares per foreign placement) follow the program. Errors 6216 `MintCcvSetCapExceeded` and 6217 `MintCcvOwnerWalletReadOnly` are named with recovery text; `MintCcvMapFull`'s text now names its one remaining cause.
- CCT SDK (Solana pool groups), release note (2i-e): an SDK below this stage cannot read or plan a member whose copy is moving (9 sets: it reports `InvalidStateLayout` and plans the section as foreign) and must not be used against a 2i-e program: ship this SDK with the program upgrade. No on-chain probe tells 2i-e from 2i-d (`type_version` is shared), so a `2i-d` program is planned with 2i-e rules; on a pre-2i-e program (never deployed) a records-only update at 8 sets is refused by name (`MintCcvMapFull`), and a `MintCcvsSynced` without `entries_dropped` still decodes (with an empty list) and warns "pre-2i-e writer". Error 6217 `MintCcvOwnerWalletReadOnly` is new: a sync that drops an entry needs the owner's wallet writable, shrink or not.
- CCT SDK (Solana pool groups): the bundled pool-group IDL moved from `src/solana/idl/pool-groups-9aa10b7/` to `src/solana/idl/pool-groups-19508f7/` (2i-e: the event `MintCcvsSynced` gains `entries_dropped`, the errors `MintCcvSetCapExceeded` (6216) and `MintCcvOwnerWalletReadOnly` (6217) are appended, doc comments; nothing else changes). Code that deep-imported the old path through the `./src/*` export must use the new one.
- CCT SDK (Solana pool groups), breaking for follow-up readers: `PoolGroupFollowUp` is typed per op. For a pool-group write op (or the `bindPoolGroupRateLimitDecimals` planner) its `inputs` are that op's own params without the caller's part (group ref, `getChain`/`concurrency`, `payer`/`wallet`, `budget`, `expectedSnapshot`), and are complete: run a follow-up as `{ ...poolGroupFollowUpParams(followUp, caller), payer }` (or `wallet`), where the new `poolGroupFollowUpParams` adds the caller's pool program, group ref (`poolGroupAddress` or `poolGroupId`, with `expectedOwner`) and live-check options. A follow-up that runs on another group names it in the new `poolGroupAddress` field (the caller's ref and `expectedOwner` do not apply); one whose op needs a value only the caller can give carries the new `knownInputs` (partial) instead of `inputs`, and data that is not a param goes in the new `context`. Code reading `f.inputs.<field>` generically no longer type-checks: narrow on `operation` first. Lane follow-ups are one per chain (the `setPoolGroupMemberRemoteTokens` resync is `materializePoolGroupLanes { remoteChainSelector, tokenAddresses, resync }` per chain; its close of dropped lanes is `closePoolGroupLanes` per chain with `knownInputs`, the drain confirmation being the caller's). `GetPoolGroupTokenPausePlanResult.proposals` are `PoolGroupTokenPauseProposal` (follow-ups with `signers`): `setPoolGroupTokenPause` takes `tokenAddresses`, `setPoolGroupLanePause` `tokenAddress`, `joinPoolGroup` carries no `inputs` (the token in `context`), and `releasePoolGroupLeftSlot` names the group the token left. New exported types: `PoolGroupWriteFollowUp`, `PoolGroupFollowUpInputs`, `PoolGroupFollowUpTargets`, `PoolGroupFollowUpOperation`, `PoolGroupWriteOperationName`, `PoolGroupExternalStep`, `PoolGroupFollowUpCaller`. Fixes: CCV-sync follow-ups of a named policy's default name only the policy's chains; the `createPoolGroup` resume keeps an `authority` other than the payer and the `initialRoles`; partition follow-ups keep the write's `resync`, confirmations and `lanesPerTransaction`.
- CCT SDK (Solana pool groups): pool-group reads of mutable accounts no longer go through `SolanaChain`'s 5-second `connection.getAccountInfo` memo, so a helper called right after a write (mid-op, or from a script) sees the write. The ops already dropped the memo at their entry; the memo itself is unchanged for every other caller. `readTokenPoolChainConfigV2` takes `{ onAccount, fresh }` as its last argument (a function there still means `onAccount`).
- CCT SDK (Solana pool groups): support 2i-d (program `9aa10b7`: `update_member_remote_tokens`, in-place members). A new stage, `2i-d`, is probed with `update_member_remote_tokens` (feature `parity2iD`), so `PoolGroupFeature` and `PoolGroupProgramStage` widen again. On a 2i-d program `setPoolGroupMemberRemoteTokens` writes a member list that does not fit one transaction as `update_member_remote_tokens` chunks (each chain's change in one chunk with the lanes it closes or creates paused; removals last unless the 256-chain cap needs room; a uniform replacement in one chunk; every chunk valid on the current list, so running the write again resumes a partial run), and `joinPoolGroup` lists the chains that fit and returns a `setPoolGroupMemberRemoteTokens` follow-up with the rest. A new `rentReceiver` rides in a member's last update chunk (each earlier chunk passes the current receiver, so every chunk simulates before the earlier ones land); a write that changes only the receiver (the member named in `upsert` with `remoteTokens: []`) is one receiver-only `update_member_remote_tokens` at any list size; `rentReceiver` with no member named is refused. Error 6215 `MemberRemoteChainNotListed` is named with recovery text; the event `GroupMemberRemoteTokensUpdated` decodes.
- CCT SDK (Solana pool groups): `setPoolGroupMemberRemoteTokens` takes `uniformRemoteTokens` (2i program): per token, set or replace (`{ token, decimals }`) or drop (`null`) the member's uniform entry; the pool owner may only drop it.
- CCT SDK (Solana pool groups): `setPoolGroupMemberRemoteTokens` takes `excludeChains` (2i program): per token, chains moved into the member's exclusion entry (its opt-out under any remote-token source); the pool owner may write it.
- CCT SDK (Solana pool groups): `setPoolGroupMemberRemoteTokens` judges a member's driven lanes by the program's remote-token resolution: a lane a uniform entry (`memberUniform`) or a provider serves on a chain the list does not name is no longer reported as dropped (nor closed with `closeDroppedLanes`), and a replaced uniform entry returns the resync follow-up for the lanes it serves. The shared remote-token check counts uniform entries under `memberUniform`. `PoolGroupFollowUp` gains an optional `signerRoles` (set on the join's deferred-chains follow-up).
- CCT SDK (Solana pool groups), fix: a whole-list `setPoolGroupMemberRemoteTokens` kept no uniform entry the member held (it rewrote the list from its chains); it now writes it back. Member reads (`getPoolGroupMembers`, the write's sealed lists, the enable-chain planner) no longer throw on a member holding an exclusion entry (its token reads `0x`), and two members excluding the same chain are no longer refused as sharing a remote token.
- CCT SDK (Solana pool groups), release note (2i-d): a pre-2i-d program decodes the whole member on every lane it materializes or closes and runs out of heap past about 73 entries with distinct tokens or 204 lanes (measured at `8047eab`); members grown past that with 2i-d (updates, or lanes on a fenced group) would be stuck on a rolled-back program, so the pool program must not be rolled back below 2i-d once such a member exists.
- CCT SDK (Solana pool groups): the bundled pool-group IDL moved from `src/solana/idl/pool-groups-224494d/` to `src/solana/idl/pool-groups-9aa10b7/` (2i-d with its fix rounds 1 and 2: the instruction `update_member_remote_tokens` with its types `UpdateMemberRemoteTokensParams` (`mint`, `remove`, `set`, `rent_receiver`, `uniform`) and `UniformUpdate`, the event `GroupMemberRemoteTokensUpdated` (with `rent_receiver` before `uniform`) and the error `MemberRemoteChainNotListed` (6215) are added; nothing else changes). Code that deep-imported the old path through the `./src/*` export must use the new one.
- CCT SDK (Solana pool groups): `setPoolGroupFeeTokens` creates, after the list, each current member's missing fee vault for every listed token (idempotent ATA creations at the Router's `vault_ata`, the payer paying the rent, packed within the instruction trace), reported in `vaultsCreated` with their rent in `vaultRentLamports` (also counted in `rentLamports`); a rerun with the same list creates any vault an earlier run missed: a send paying in a listed token fails while the member's vault for it is missing. The standard (non-group) pool path still creates only the in-mint vault.
- CCT SDK (Solana pool groups), error class change: a pool-group view (`getMultiTokenPoolTransferQuote`, `getPoolGroupRequiredCCVs`, lane and chain observations, governance delays) that the pool program refuses with one of its own errors now throws `CCTLaneFailsClosedError` naming the error (`context.programError`, with `recovery`), where it threw `CCTOperationUnsupportedError` before; caller errors such as `InvalidInputs` included. A custom error raised by another program (an engine or provider the view calls, or the FeeQuoter's own fallback view) is named from that program's Anchor log, with `context.failingProgram`, never from the pool's error list. A program without the view still throws `CCTOperationUnsupportedError`.
- CCT SDK (Solana pool groups): `getPoolGroupLaneRecordLevels` (2i-c G14, the EVM `getMultiTokenPoolLaneRecordLevels` counterpart) reports where each record type of a lane resolves from (`none`, `inline`, `policy-chain`, `policy-default`) and its source, before the lane opens (from the group's chain record, the member's assignment and the named records) or after (from the lane's own sources), with the types whose record holds a value a transfer refuses; with no group chain record every level is `none` and the served types are unusable (`GroupChainPolicyMissing`).
- CCT SDK (Solana pool groups), release note (2i-c, UD-4 revised): at the upgrade every existing linked lane changes how it receives empty pool data (sent by 1.5.0 source pools): it now converts with the mint's own decimals, as EVM does (same decimals both sides, nothing converted), where it used the stored remote decimals before. Standard lanes keep the stored remote decimals. A linked lane with an inline inbound CCV threshold whose mint decimals differ from the stored remote decimals now refuses empty-data messages: `checkMultiTokenPoolLane` reports `EMPTY_POOL_DATA_REFUSED`. Long and legacy 32-byte pool data carry their own decimals, unchanged.
- CCT SDK (Solana pool groups), 2i-c UD-1: scoped policy-engine calls carry `amount_post_fee` (`Some(u64)`, 9 bytes, after `policy`): the amount burned after the pool's BPS fee on send, the amount itself on receive. Unscoped calls keep the 2h bytes. Engine authors: ignore instruction bytes after the fields you know (see "What a policy engine receives" in the pool-groups guide). A simulated send refused by the Devnet test engine's post-fee cap is named `PostFeeCapExceeded`.
- CCT SDK (Solana pool groups), `syncPoolGroupMemberCCVs`: the pool owner's wallet is passed writable whenever the section may shrink, a stored pending set that has activated included; each member's chains are sliced by the heap model (down to 1 chain at the largest section) instead of a fixed 6; an `InvalidInputs` refusal of the sync names the owner wallet; the wallet is writable when any record the call passes refreshes one of the member's entries (records apply to every member of a call). The write guard counts a mint-copy lane's set still to come, and `FINALITY_INHERITED` fires only when the inherited finality is narrower.
- CCT SDK (Solana pool groups): the write guard takes the CCVs a lane on the mint copy (2i b3a) enforces from the copy, not from its own `ccv_config`, so a SECURITY move of such a lane is compared against what it enforced; a write that opens a lane (lifts its pause, or brings it into the group's lane mode) while the lane still misses a record type it needs (fee, DestOverhead, remote pools, rate-limit decimals) is refused, as the program only fails it closed at quote and send; `joinPoolGroup` and a CONNECTION move in `assignPoolGroupMemberPolicies` warn `FINALITY_INHERITED` when a lane would take a narrower allowed finality from its new source; new docs page "EVM and Solana configuration events" maps the EVM store events to the pool-group events.
- CCT SDK (Solana pool groups): the bundled pool-group IDL moved from `src/solana/idl/pool-groups-15f978b/` to `src/solana/idl/pool-groups-224494d/` (2i b2 and b3a; the pool IDL is unchanged through `7915cf6` but for docs). Code that deep-imported the old path through the `./src/*` export must use the new one.
- CCT SDK (Solana pool groups), release note (2i b3a, FR.6): once any `syncPoolGroupMemberCCVs` runs (anyone may run it), a mint's pool `State` carries a section after its group tail, and the burnmint program can no longer be rolled back below P-L's layout: a 2h binary would read such a `State` as having no tail. A rollback to a 2i binary without b3a stays safe (it ignores the flag and checks each lane copy by contents). `getPoolGroup2iState` reports `rollbackFloor: 'P-L'`, and the member sync warns on a mint's first section.
- CCT SDK (Solana pool groups): support the 2i release with b2, b3a and 2i-c (program `7915cf6`, equal to `8468bcc` but for one Go test; the pool IDL is unchanged since `224494d` but for docs). Two new stages, `2i-b2` (probed with `group_fence`, feature `parity2iB2`) and `2i-b3a` (probed with `sync_member_ccvs`, feature `parity2iB3a`), so `PoolGroupFeature` and `PoolGroupProgramStage` widen again. The vendored IDL moves to `pool-groups-224494d`. b2 and b3a program errors (`GroupFenceRequired` … `MintCcvBatchTooLarge`) are matched by name, with recovery text.
- CCT SDK (Solana pool groups): add `setPoolGroupFence` (the owner's `group_fence`: `createSync`, `enable`, `setGrace`, `abandonSession`), `syncPoolGroupRecords` (the permissionless page crank of a fenced group's open sessions), and the reads `getPoolGroupSync` and `getPoolGroupChains`. `createSync` warns that every linked lane's transfer carries the `GroupSync` from then on and that `enable` should wait one inbound execution window; `abandonSession` returns a re-Begin follow-up per abandoned type.
- CCT SDK (Solana pool groups): on a fenced group every group-wide writer takes the b2 account convention: the pause, the cap and the cutover pass only the `GroupSync`; default writes (CCV schedules, activate-now, allow-dropping, hook config, policy engine, reset, the bucket default, `setPoolGroupDefault`, `setPoolGroupPolicyDefault`, the UID factory) pass the `GroupSync` and every record up to 48 (above, an O(1) Begin with a `syncPoolGroupRecords` follow-up); record create and close sites pass it first; the CCV crank and a non-owner SECURITY move under the notice take it read only. A per-record write on a named record the open session still owes is preceded by that record's page in the same transaction. A lowered cap is refused while a record charges more (the fenced program would fail those chains closed instead). The 49th chain of an unfenced group is refused `GroupFenceRequired`; fenced groups go to 256 chains, and the growth rent follows the 64-chain steps.
- CCT SDK (Solana pool groups): lane reads fold a fenced group's `GroupSync` into the record (pause, cutover, cap), and report a lane whose record an open session has not stamped, past its effective time, as `GroupSyncPending` (new check `GROUP_SYNC_PENDING`). `getPoolGroup` gains `fenced`; `chainCapacity` is a number (up to 256). The binding `Finish` is paged above 48 records, and once it started only the owner cancels.
- CCT SDK (Solana pool groups): add `syncPoolGroupMemberCCVs` (b3a `sync_member_ccvs`, permissionless): refreshes a SECURITY source's members' mint-level CCV sections, moves eligible lanes onto the copy (re-flagging lanes taken off since a schedule), takes `lanesOff` lanes off after their lane-copy sync in the same transaction, and pages owed records first on a fenced group. Batches stay within 64 locks, 1,232 bytes and the program heap; a batch refused `MintCcvBatchTooLarge` is split.
- CCT SDK (Solana pool groups): a lane flagged `CCV_FROM_MINT` reads its CCVs from the mint's `State` section: `getPoolGroupRequiredCCVs` reports `source: 'mint-copy'` and its sync state against the record, and refuses with a typed error naming the program error (`MintCcvCopyMissing`, `MintCcvCopyWrongSource`, `StateSectionWrongGroup`, `InvalidStateLayout`) when the copy cannot serve: never an empty CCV list. `getCCVConfig` refuses such a lane (its `ccv_config` is stale by design). `getPoolGroupLane` reports `ccvFromMint`; `getPoolGroup2iState` reports `fenced`, lanes' `ccvFromMint` and `stateSections`, and `rollbackFloor: 'P-L'` once a `State` carries sections.
- CCT SDK (Solana pool groups): `assign_member_policies` now carries its signers' role grants (it was missing from the grant-gated list since b1).
- CCT SDK (Solana pool groups): support the 2i release with b1 (program `15f978b`: lane modes on named connection policies and member policy assignment). A new stage, `2i-b1`, is probed with `assign_member_policies` (feature `parity2iB1`), so `PoolGroupFeature` and `PoolGroupProgramStage` widen again. The b1 encodings (`policy_id`, `follow_member`, `PolicyRemoteTokenSource`, the close and leave account orders) are sent only to a b1 program, because a program before b1 misreads two of them
- CCT SDK (Solana pool groups): add `assignPoolGroupMemberPolicies`, which assigns one policy type of a batch of members to a named policy or to the group's records. It resyncs their lanes in the same transaction where they fit, and reports lanes left stale as `LANE_ASSIGNMENT_STALE`. Members per transaction follow the lock rule ⌊(64 − 8 − records − grants) / 2⌋. Also add `resyncPoolGroupMemberLanes` (permissionless) and `setPoolGroupPolicyChainLanes`, which sets a named connection policy's lane mode, driven pause and subset. Each has a `generateUnsigned…` form
- CCT SDK (Solana pool groups): on a b1 program:
  - `setPoolGroupProviders` takes `policyId`, which sets a named connection policy's own remote-token scope.
  - `closePoolGroupPolicy` refuses a policy that members are still assigned to (`PolicyHasMembers`), and closes its named `ProviderConfig`.
  - `closePoolGroupMembers` passes the leaving members' named policies.
  - `closePoolGroupLanes` passes its scope configs and absent-record proofs after the exit zone. It also resyncs a stale lane first, in the same transaction.
  - `materializePoolGroupLanes` admits members on a named connection policy by that policy's record, and resyncs their new lanes.
  - `linkPoolGroupLanes` adds a resync follow-up for assigned members.
  - `assignPoolGroupLanePolicies` refuses a group-driven lane (`LaneGroupDriven`: assign the member instead).
- CCT SDK (Solana pool groups), b1 follow-ups:
  - `closePoolGroupLanes` judges a lane that follows its member's CONNECTION by the member's named record, as the program does. A close after a bundled resync passes every record the resynced lane references.
  - `materializePoolGroupLanes` skips the RATE_LIMIT binding pre-check only for members whose RATE_LIMIT is named. A member whose new lane would follow a missing record is left out and reported, without failing the crank. A re-sync follows each member's own connection source pause.
  - `assignPoolGroupMemberPolicies` judges its lanes like the per-lane assignment: lanes failing closed are refused, or reported when left stale on purpose, and CCV changes need `confirmCCVChanges`. Only a chunk whose resyncs do not fit is unbundled. A subset count with no record left to prove it clear is refused with the way out, and an unbound named RATE_LIMIT policy is reported as `RateLimitDecimalsUnbound`.
  - `setPoolGroupPolicyChainLanes` applies the pause-role gate and judges the lanes, reporting rather than refusing. The re-check of a proposal judges its own instructions, with a bundled resync included.
  - `materializePoolGroupLanes` builds one instruction per remote-token scope, so members on a named connection policy with its own `ProviderConfig` materialize through that config.
  - `assignPoolGroupMemberPolicies` refuses a non-owner SECURITY move under the CCV notice whose sources' CCV schedules differ (the program's `ccv_schedules_equal`: lists in force, upcoming lists and activation time, epochs ignored, defaults included) before sending. A CONNECTION move back to the group offers `setPoolGroupChainLanes` follow-ups that clear the members' stale group-subset bits.
  - `getPoolGroup2iState` lists the 2h-era pinned driven lanes (`pinnedDrivenLanes`) for the runbook's close and re-materialize.
  - Add `getPoolGroupUnresyncableExitPlan`: for lanes no resync can fix, the token owner's signed drop-and-close, then the leave with every assigned `Policy`.
- CCT SDK (Solana pool groups): `GroupMember` decodes version 2 (`policyIds`, `assignmentEpoch`, `connectionSubsetCount`). `getPoolGroup2iState` lanes gain `stale`, `memberTypes` and `driver`. `MULTI_TOKEN_POOL_LANE_CHECKS` gains `LANE_ASSIGNMENT_STALE`, which widens the shared `MultiTokenPoolLaneCheck` union for EVM users too. The b1 program errors (`TokenHasConfig`, `TokenNotInPolicy`, `ReassignTooManyChains`, `LaneAssignmentStale`, `PolicyHasMembers`, `MemberPolicyMissing`) are matched by name
- CCT SDK (Solana pool groups): support pool programs upgraded to the 2i program (P-L, P-H, P-T, P-G), while still supporting 2h programs. Each write reads the program's stage once per deploy slot: `getPoolGroupFeatures` and `PoolGroupFeature` gain `'parity2i'`, which costs one more `simulateTransaction` probe per program and slot. This widens the union, so an exhaustive `switch` over it no longer type-checks. The stage type `PoolGroupProgramStage` (`'2g' | '2h' | '2i'`) is exported
- CCT SDK (Solana pool groups): add the 2i writes, each with `generateUnsigned*`: `stampPoolGroupLaneRateLimits`, `filePoolGroupExitNotice`, `closePoolGroupExitNotice`, `releasePoolGroupLeftSlot`, `setPoolGroupProviders`, `provePoolGroupLaneUid`, `setPoolGroupPolicyRemotePoolEntry`, `setPoolGroupSendBudget` and `flipPoolGroupEngineScope`. On a 2h program each is refused with `CCTOperationUnsupportedError` (feature `parity2i`). Also add the reads `getPoolGroup2iState`, `getPoolGroupGovernanceDelays`, `getPoolGroupRoleHolders` and `getPoolGroupTokenPausePlan`. `getPoolGroup2iState` returns the remaining runbook steps as `PoolGroupFollowUp`s by full op name, with `initPoolGroupLaneFtfBuckets` included, and `rollbackWindow` as `'open' | 'closed' | 'unknown'`
- CCT SDK (Solana pool groups): `PoolGroupRegistry.version` widens to `1 | 2 | 3`. `setPoolGroupFeeTokens` lists up to 12 tokens on 2i, where the v3 registry's larger rent goes to the payer, and still at most 4 on 2h. The onboarding and parity-migration planners check this cap before planning any step
- CCT SDK (Solana pool groups): `PoolGroupClassSource.slot` widens to `0..5`. `GetPoolGroupHooksResult` gains `hookFlags`, `external` and `scopedHookAuthority`, and `PoolGroupPolicyEngine` gains `scopedAuthority`. On a 2i program the program scopes every new engine attachment: the engine is called with `PDA[hook_authority_v2, group, engine, scope, chain]`
- CCT SDK (Solana pool groups): `MULTI_TOKEN_POOL_LANE_CHECKS` gains `RATE_LIMIT_EVENT_MISSING`, which `getPoolGroupTransactionEvents` reports on 2i. The tuple is shared, so the `MultiTokenPoolLaneCheck` union also widens for EVM. `getPoolGroupTransactionEvents` also decodes the 2i events (`*RateLimitConsumed`, `LaneRateLimitStamped`, `LaneOwnLimitsSet`, `GroupExitEvent`, `RegistryCountSaturated`, `PolicyEngineLeftAttached`)
- CCT SDK (Solana pool groups): on 2i, `unlinkPoolGroupLanes` takes `ownLimits`, which 2h refuses. Unlinking a stamped lane from a record whose limit is disabled, without `ownLimits`, is refused (`UnlinkLeavesLaneUnlimited`). The unlink, the opt-out close (`closePoolGroupLanes`) and the leave (`closePoolGroupMembers`) let a token owner leave under the group's pause when they hold a matured, unexpired exit notice, judged against the program's own delays. On 2i the opt-out close also honours the group's token pause
- CCT SDK (Solana pool groups): stricter gates on 2i. `skipDetach` belongs to the owner (or CONFIG once the owner renounced), no longer to any engine writer. `activatePoolGroupCCVsNow` belongs to the owner, no longer to SECURITY. SECURITY stays at the home of a driven lane. The group fee cap may be raised on 2i, passing every chain record, but must stay below 10,000 (2h only lowers it, to at most 10,000). A token pause by the PAUSER takes a free slot alone; a co-signature is needed only for a slot that another group holds paused
- CCT SDK (Solana pool groups): on 2i, role holders beyond 4 are kept in `GroupRoleGrant` accounts, which the authority pays for. Each write passes the signer's own grant, read by its address, and grants appear in `decodeRoleTable` and `getPoolGroupRoleHolders`. On a group with grants, these list every grant and so need an RPC that serves `getProgramAccounts`: `getPoolGroup`, `getPoolGroupRoleHolders`, `joinPoolGroup`, `linkPoolGroupLanes`, `initPoolGroupLanes` and `assignPoolGroupLanePolicies` (their trust echo), the role writes (`grantPoolGroupRole`, `revokePoolGroupRole`, `renouncePoolGroupRole`), `acceptPoolGroupOwnership` (its follow-ups name every holder that keeps a role), and the state diff a refused re-check reports. Other writes read only the signer's grant. The pause ops skip the stage probe and the grant read when the signer holds its pause role inline. When the signer uses a grant, `assignPoolGroupLanePolicies` packs at most 3 lanes per transaction
- CCT SDK (Solana pool groups): on 2i, `setPoolGroupLanePoolData` proves a new UID of a linked lane against the group's UID factory in the same write. A UID the factory does not map to the mint is now refused (`UidNotFromFactory`); before, it was stored unverified and the lane failed closed until proved with `provePoolGroupLaneUid`
- CCT SDK (Solana pool groups): on 2i, closes and opt-outs pass the group's `ProviderConfig`, each lane mint's `State` and any exit notices, so an unsigned proposal built for one stage does not pass on the other. The `EngineSwapTooManyAccounts` recovery text now covers both stages
- SDK, CLI: support Aptos CCIP 2.0 lanes, next to 1.6
- SDK (EVM): `getLogs` treats `maximum [from, to] blocks distance: N` (mova, JSON-RPC `-32000`) as a block-range error and pages with at most N blocks. Before, it failed every call with its default 10000-block page. A depth limit, such as `fromBlock is too far from the latest block`, is still not a range error, because a smaller page does not fix it
- SDK (EVM, Solana, TON): a failed `getBlockInfo` for a tag (`latest`, `finalized`) or a depth is no longer also an unhandled promise rejection. micro-memoize's `forceUpdate` cached a wrapper of each forced call that nothing read, and that wrapper rethrew the failure; after one successful call for a tag, every failed one leaked. `getBlockInfo` now caches only positive block numbers and calls the RPC for tags and depths, as before

## [1.18.0] - 2026-11-20

- SDK: export `encodeAddressToAny` and `isCantonPartyId` from the package root. `encodeAddressToAny` encodes an address of any chain family the way CCIP messages carry it, e.g. a Canton party as `keccak256(partyId)`; `isCantonPartyId` checks the `hint::1220<64 hex>` party form it hashes
- CCT SDK (EVM): `registerAdmin` and `generateUnsignedRegisterAdmin` wrap token permission getter `CALL_EXCEPTION`s in `CCTParamsInvalidError` for `tokenAddress`, preserving the cause.
- Solana: add `getTotalFeesEstimate`, which threw `CCIPNotImplementedError` from Solana. It returns `getFee`'s `ccipFee`, plus as `tokenTransferFee` the basis-point fee the source pool takes from the transferred amount: the `finalityTransferFeeBps` of the pool's `ChainConfigV2` for the lane with `finality: 'finalized'` (or 0), its `fastFinalityTransferFeeBps` with a block depth or `'safe'`, when its fee config is enabled. It only applies when the message goes over the Router's 2.0 entrypoint, chosen as `getFee` and `sendMessage` choose it (so not on a 2.0 lane with its sender allowlist enabled, which falls back to 1.6), and to a token whose TokenAdminRegistry entry has pool interface version 2: data-only messages, 1.6 sends and interface-1 pools get `ccipFee` alone. CCTP pools take no pool fee; a fast CCTP transfer, where the pool and its verifier allow one, quotes Circle's fast transfer fee at the `fast_finality_bps` of the pool's CCTP verifier
- Canton SDK: `sendMessage` (`extraArgs.commandId`), `createCCIPSender`, `createCCIPReceiver` and the CCT operations (`setRateLimitConfig`, `setObservers`, the pool receive-context operations) take an optional caller-supplied `commandId`, used unchanged, so a retry after an unknown outcome is rejected as `DUPLICATE_COMMAND` instead of running twice. Without one, a transient failure of these calls is no longer reported as retryable (`isTransient: false`, with the `commandId` in the error context), since a rebuilt retry gets a new ID. A failure to read the committed transaction back after `submitCommands` is reported as `CCIPTxOutcomeUnavailableError` with the `updateId`, not as a retryable error
- Solana: `getOnRampConfig` reports a 2.x Router's 2.0 lane as `laneVersion` `2.0.0`, instead of the Router program's version (e.g. `2.1.0` since devnet's Router upgrade).
- Solana: add `simulateLockOrBurn`, which simulates a token's source pool `lockOrBurn` the way the router calls it: `lock_or_burn_tokens_v2` on a lane that takes CCIP 2.0 messages, `lock_or_burn_tokens` otherwise, with the accounts the router passes, including those the pool resolves on-chain. The simulation lists the router's pool signer PDA as a signer, and replaces the router's transfer into the pool with a `mintTo` signed as the mint authority (or, for a mint without one, a transfer from the sender). This works for burn-mint, lock-release and CCTP pools. From Solana, `estimateReceiveExecution` (`send`, `send --only-get-fee`) now gives the destination preflight the pool's real `destPoolData` and post-fee amount, as from EVM, so the `USDCTokenPoolProxy` tag fallback only applies when the simulation can't run. `sendMessage` and `generateUnsignedSendMessage` without a `fee` block a transfer the pool itself would reject with `CCIPSourcePoolRevertError`, e.g. a drained rate limit or a finality it doesn't allow. Other simulation failures, and pool reverts without a known sender, don't block
- TON: `getExecutionReceipts` avoids scanning the OffRamp's whole history where it can. One-shot (no `watch`, no `since`) with `verifications` holding the commit report, it reads the executions through the report's `MerkleRoot` contract (address derived from the OffRamp and the merkle root): a constant number of RPC calls, whatever the OffRamp's traffic and the age of the commit, and an immediate answer for a message that is not executed yet. Otherwise, with a `sourceChainSelector` and an index-served scan (`startTime`, or a `since` hint with its `index`), the TonCenter v3 index returns only that source chain's execution rows. Both apply to OffRamp 1.6.0-1.6.2 and 1.7.0; other versions, and any failure of the first shortcut, use the scan as before. `show` uses them on TON destinations
- CCT SDK (Solana): add the CCIP 2.0-only token pool and router operations, each with `generateUnsigned*` for external signers (Squads). `initChainConfigV2`/`editChainConfigV2` write a lane's `ChainConfigV2`: allowed finality (`FinalityAllowed`), token transfer fees (`TokenTransferFeeConfig`) and CCVs; init also creates the in-token fee vault. `initFastFinalityRateLimit`, `setFastFinalityRateLimit` and `deleteFastFinalityRateLimit` manage the FTF `ChainConfigOverride` rate limits. `withdrawFeeTokens` withdraws the fees a pool accrued in one fee token; it and `initChainConfigV2` reject CCTP and Lombard pools, which keep no fee vault. `setPoolInterfaceImplementation` sets a TokenAdminRegistry's pool interface version and account resolution (defaulting to the one the Router accepts for the version: `WithoutExtendedLookupTable` for 2, `NoResolution` for 1), and `upgradeTokenAdminRegistry` migrates an older registry to the Router's latest layout. `deployTokenPool` takes `mintAuthorityMultisig` to self-serve a pool as a 1-of-N signer of a multisig mint authority (`initialize_by_multisig`). Pool operations reject pool programs that report a version before 2.0 with `CCTOperationUnsupportedError`.
- CCT SDK (Solana): add `onboardToken` to onboard a token on CCIP 2.0 in resumable steps, with `generateUnsignedOnboardToken` for external signers (Squads) and `getTokenOnboardingPlan`; add `getCCVConfig` to read a pool's CCVs on a lane. `onboardToken` sets the registry's account resolution to `WithoutExtendedLookupTable`, which 2.0 always uses, also on a registry onboarded before: under `Standard`, a 1.6 lookup table's extra entries (such as the mint multisig) shifted the 2.0 pool's accounts. It rejects CCTP and Lombard pool programs, which keep no fee vault for `initChainConfigV2`. `editChainConfigV2` keeps the config it is not passed, and `registerAdmin` and `ownerOverridePendingAdministrator` accept a signer of a 1-of-N multisig mint authority. Fix `createTokenMultisig` at a pre-funded address and `createLookupTable` on load-balanced RPCs. Guide: [Onboard a Token on Solana](ccip-api-ref/docs-sdk/guides/cct/solana-onboarding.mdx)
- SDK (EVM): `getTotalFeesEstimate` quotes a v2.0 pool's `finalityTransferFeeBps` for `finality: 'finalized'`. It compared the string to `0` and quoted `fastFinalityTransferFeeBps` instead, as the CCTP fee tier already handled
- Solana: decode v4 TokenAdminRegistry accounts (173 B), whose resolution is a flag plus `skip_lookup_table_additional_entries`. `accountResolution` was reported as `Standard` instead of `WithoutExtendedLookupTable` for them
- Solana: `getTokenPoolRemotes` without a remote chain selector reads the pool's `ChainConfig` PDAs of the chains of its network type with `getMultipleAccountsInfo`, in pages of 100, instead of a `getProgramAccounts` scan of the pool program. The scan returned the configs of every token of a shared pool program (hundreds on devnet), which public RPCs throttle, and matched each one against every known selector: up to a minute per call.
- SDK: the rate-limited fetch of every chain retries a JSON-RPC error that reports a reset connection to the RPC's own upstream (e.g. an anvil fork's `-32603 ... connection reset`) as it retries a 503, with backoff and less concurrency. Only a reply whose every member failed that way is retried, as for in-band rate limits.
- SDK (TON): errors of TonCenter v2 requests no longer carry the endpoint URL with its `api_key`. `createAxiosFetchAdapter` redacts the URLs of the axios errors it rejects with and drops their `Request` objects, so a logged error does not show the key.
- SDK (EVM): `getRequiredCCVs` (`send --only-ccvs`) encodes the sender for the source chain's family. A non-EVM sender, e.g. a Solana sender to Sepolia, failed with `invalid address`
- Solana: `getRegistryTokenConfig` also returns the token's pool `interfaceVersion` (1 = legacy 1.6-compatible pool, 2 = CCIP 2.0) and `accountResolution`, and `get-supported-tokens` shows them
- Solana: 2.0 sends from the prod testnet Router (`Ccip842…`) use its `ccip_send` lookup table, as staging already did
- SDK (EVM): the destination preflight (`estimateReceiveExecution`, `send`, `send --only-get-fee`) no longer blocks USDC transfers into a `USDCTokenPoolProxy` 2.0 on a 2.0 lane when the source pool's data is unknown, e.g. from Solana. It failed with `InvalidMessageVersion`, because the proxy routes on a 4-byte tag that the decimals placeholder lacks. The simulation now uses the tag of the mechanism the proxy has set for the source chain: `CCTP_V2_CCV` for CCTP, the lock-release flag for lock-release. With no 2.0 mechanism set, it skips the simulation

## [1.17.0] - 2026-11-10

- SDK (EVM): `getLogs` and receipt searches ignore a `0x0` `blockTimestamp` placeholder in RPC logs (`eth_getLogs` on Arbitrum Nitro chains, e.g. Arbitrum Sepolia and Robinhood Chain testnet) and read the block's timestamp instead. Before, such logs were dated 1970 and dropped by `startTime`, so `show --no-api` found no execution on these chains
- SDK: `discoverOffRamp` (`show`, `manual-exec`) reports the lookups that failed on its way in `CCIPOffRampNotFoundError.context.skipped`, and the error is transient when one of them failed transiently (e.g. a rate-limited RPC), instead of a permanent not-found. `shouldRetry` also treats HTTP 429 / "Too Many Requests" errors as transient
- Solana: a CCIP 2.0 lane with its sender allowlist enabled is in testing, and every method treats it as a 1.6 lane, as `getFee` and `sendMessage` already did. `getLaneFeatures` reports no fast finality (`FINALITY_FAST`/`FINALITY_SAFE`) for it. `getOnRampConfig` without `opts.version` reads its 1.6 lane config, and returns `laneVersion` with it. `getRequiredCCVs` and `estimateReceiveExecution` discover its 1.6 OffRamp, and the CLI `lane` command shows that 1.6 lane by default. A router without a 1.6 lane to the destination (a 2.0-only deployment) still uses its allowlisted 2.0 lane. A `SolanaChain` instance reuses each lane's `observe_dest_chain_v2` result for 10 min, so these methods agree on the lane version. After the allowlist is lifted, they use 2.0 with no SDK update
- CLI: `send --wait` and `show --wait` poll pending token attestations. When the first execution appears, they wait up to 5 s for commit, attestation and executor data that is ready, then cancel the unfinished waits.
- SDK: `getOffchainTokenData(request, { watch })` polls pending USDC and LBTC attestations until they are ready or `watch` aborts. Issuer requests time out after 30 s; in watch mode, dropped connections, 429/5xx responses and bodies that are not JSON are polled again.
- SDK: an OnRamp can serve a 1.6 lane and a 2.0 lane to the same destination: a Solana 2.0 Router keeps its 1.6 `ccip_send` next to `ccip_send_v2`, and the destination has one OffRamp of each version that accepts the Router. Breaking: `discoverOffRamp(source, dest, lane)` takes the lane (`onRamp` and `version`, e.g. `request.lane`) instead of the OnRamp address, and returns the OffRamp of the lane's version (memoized per version). `lane.version` of a sent 1.6+ message comes from the message shape (`offRampAddress` only on 2.0 messages), not the emitting contract's `typeAndVersion`, so 1.6 messages from a 2.0 Router are tracked on the 1.6 OffRamp; the CCIP API request also gets `1.6.0` when the API reports `2.0.0` for a message without `encodedMessage`. New `getMessageVersion` helper. `getOnRampConfig(onRamp, destChainSelector, opts?)` takes an optional `opts.version` (the lane version): on Solana it selects the `dest_chain_state` (1.6) or `dest_chain_state_v2` (2.0) lane config; the returned `typeAndVersion` still identifies the contract. `getRequiredCCVs` and `estimateReceiveExecution` discover the offRamp of the OnRamp's default lane (its own version), and `getRequiredCCVs` throws `CCIPMethodUnsupportedError` for a destination without the view before any RPC call
- Solana: `getOffRampsForRouter` on a 2.0 router reads the history of one `allowed_offramp` marker for each offRamp program, instead of every marker in parallel: once a tx shows an offRamp, its markers for every known source chain need no RPC call. On the devnet router with 32 markers this is ~6 RPC calls (~1.5s) instead of hundreds, which public RPCs throttled (HTTP 429) until the call failed after minutes. 1.6 lanes of a 2.0 router reach this scan in both directions
- CLI: `lane --lane-version <1.2|1.5|1.6|2.0>` selects the lane of an OnRamp that serves more than one version; the default is the OnRamp version. Every output format shows the lane `version` (in the pretty table it replaces the OnRamp config's own `version` field, e.g. a Solana account layout version). `show` and `manual-exec` find the receipts of 1.6 messages sent through a Solana 2.0 Router
- SDK: `getOffchainTokenData` understands CCTP v2 source-pool payloads (4- and 40-byte forms), selecting the Circle message by CCIP message id
- SDK: CCIP v2.0 `getVerifications` now has a last-resort token-verifier fallback: when the API, indexers and `verifiers` leave the destination's CCV policy uncovered, it composes any missing CCTP (USDC) or Lombard (LBTC) verifier's `ccvData` from the token issuer's attestation. The version tag is the one the attested message binds to the CCIP message id; the CCV's onchain `verifyMessage` still validates the result. LBTC (Lombard pool 2.1) needs a request read from the source chain, whose `verifierBlobs` carry the Lombard CCV's payload hash. Implemented for EVM destinations; other families implement `getTokenVerifiers` and `encodeTokenCcvData`
- SDK: `execute({ messageId })` retries through `getVerifications` when the CCIP API reports verifications incomplete, so `manual-exec` works by message ID without a source RPC
- SDK: read EVM multi-token pools (`BurnMintMultiTokenPool`). `getTokenPoolConfig(pool, opts?)` takes an optional `token` (2nd param renamed from `feeOpts`), and `getTokenPoolRemotes`/`getTokenPoolRemote` an optional 3rd `{ token }`; multi-token pools need it and throw `CCIPLocalTokenRequiredError` without it, single-token pools ignore it. Their config also returns `poolConfigManager` and its `connectionPolicyStore`, `feePolicyStore` and `securityPolicyStore`
- SDK: multi-token pool remotes have `outboundStatus`/`inboundStatus` (`ok`, `paused` or `incomplete`), returned by `getLaneFeatures({ token })` as `LANE_STATUS`. Send and execute preflights throw `CCIPTokenTransferPausedError` or `CCIPLaneConfigIncompleteError`; `getFee` throws the latter when a multi-token pool has no fee config for the lane
- SDK (EVM): the send preflight also simulates each source pool's `lockOrBurn` with the sender, so a pool hook, blocklist or curse rejects the send with `CCIPSourcePoolRevertError` before it is signed
- SDK: `getLaneFeatures` omits `FAST_RATE_LIMITS` when the fast-finality bucket is disabled (the pool then uses `RATE_LIMITS`), instead of returning `null`
- SDK (EVM): `getTokenAdminRegistryFor` reads a multi-token pool's registry from its PoolConfigManager. For a router without a destination, it and `getFeeQuoterFor` use one of the router's own lanes when the router has no lane to Sepolia (or Ethereum, on mainnet), and throw `CCIPLaneNotFoundError` instead of a raw decode error when it has none
- SDK (EVM): `getTokenInfo` returns `uiMultiplier` (current value and, best-effort, any scheduled `next` change) for ERC-8056 (Scaled UI Amount) tokens, read fresh on every call while the token's other fields stay cached; it throws `CCIPUIMultiplierInvalidError` for a zero or out-of-range current multiplier. New `toUIAmount`/`fromUIAmount` convert between raw and UI amounts, rounding down
- CLI: `show`, `manual-exec`, `search`, `token` and `get-supported-tokens` also show UI amounts and the multiplier of ERC-8056 tokens
- CCT SDK (EVM): `deployCrossChainPoolToken` deploys `CrossChainPoolToken` v2.0.0, a token that is its own pool
- CCT SDK (EVM): add token pool reads `getTokenPoolOwner`, `getRateLimitAdmin`, `canAcceptLiquidity`, `isSupportedToken`, `getAllTokenTransferFeeConfigs` and `getCurrentRateLimiterState` (raw buckets with `lastUpdated` and `isEnabled`)
- CCT SDK (EVM): `@chainlink/ccip-sdk/cct/evm` exports only `EVMTokenManager`, the factory deploy functions, `simulateEVMTx`, the pool taxonomy (`TOKEN_POOL_TYPES`, `TOKEN_POOL_FAMILIES`, `DEPLOYABLE_TOKEN_POOL_TYPES`, `TokenPoolVersion`, `USDC_TOKEN_POOL_TYPES`, `LegacyUSDCTokenPoolVersion`, their guards and `getTokenPoolFamily`) and the types op params and results reference. Breaking: the `contracts.ts` internals are no longer exported: the `read*`, `assert*` and `resolve*` helpers, `parseTokenPoolVersion`, `TOKEN_POOL_INTERFACES`, `getTokenPoolInterface`, `getTokenPoolArtifact` and their token, TokenAdminRegistry, lockbox and AdvancedPoolHooks counterparts, the version enums `TokenVersion`, `TokenAdminRegistryVersion` and `RegistryModuleOwnerCustomVersion` with their guards `isTokenVersion`, `isRegistryModule` and `isRegistryModuleOwnerCustomVersion`, the `TokenAdminRegistryConfig` type, `getErc20Token`, `validateAdvancedPoolHooksTarget`, `isTokenPoolRevert`, `describeLiquidity` and the constants `LOCKBOX_BYTECODE`, `ADVANCED_POOL_HOOKS_BYTECODE`, `ADVANCED_POOL_HOOKS_TYPE` and `IGNORED_CHAIN_SELECTOR`. Use the query ops instead: `getTokenPoolState` for a pool's type, version, token, owner and roles, `getTokenPoolOwner`, `getRateLimitAdmin`, `getDynamicConfig`, `getAllowlist`, `getRebalancer`, `getLockbox` and `getTokenTransferFeeConfig` for single fields; build calldata with the `generateUnsigned*` methods
- CCT SDK (EVM): `generateUnsignedTransferAdmin` and `generateUnsignedAcceptAdmin` take an optional `sender`, as `registerAdmin` does; without it the admin check is skipped and the registration checks still run
- CCT SDK (EVM): `setRateLimitAdmin` works on v2.0.0 pools, writing the new admin through `setDynamicConfig` and keeping the pool's current `router` and `feeAdmin`
- CCT SDK (EVM): add `simulateEVMTx(chain, unsigned, opts?)`, which dry-runs a built CCT tx with `eth_call` from `opts.from` or the tx's `sender` and returns `{ success: true }` or the revert's `errorName` and `errorArgs` (decoded with the SDK's bundled ABIs, `null` when none declares it) and raw `revertData`
- CCT SDK (EVM): `setChainRateLimiterConfigs` checks for duplicates per lane and `fastFinality` (omitted counts as `false`), so a v2.0.0 update can set both the finalized and the fast-finality limit for the same lane
- CCT SDK (EVM): add `transferLockboxOwnership` and `acceptLockboxOwnership` (plus `generateUnsigned*`), which move `ERC20LockBox` ownership via Ownable2Step after checking the address is a lockbox
- CCT SDK (EVM): `getTokenPoolState` reads the USDC/CCTP token pools; other ops still reject them
- CCT SDK (EVM): `deployTokenPool` deploys `BurnMintWithLockReleaseFlagTokenPool` v2.0.0
- CCT SDK (EVM): `deployTokenPool` deploys `BurnToAddressTokenPool` v2.0.0 and `getBurnAddress` reads its burn address
- Sui: support gRPC endpoints. Sui's public fullnodes no longer serve JSON-RPC; `SuiChain.fromUrl` now detects gRPC-Web on an `http(s)` URL (e.g. `https://fullnode.testnet.sui.io:443`), falling back to JSON-RPC
- EVM: `getTokenInfo` throws the new typed `CCIPTokenDecimalsUnavailableError` (code `TOKEN_DECIMALS_UNAVAILABLE`) when a token does not implement the optional ERC-20 `decimals()` view, instead of the raw provider error; `name()` is best-effort. `getTokenPoolConfig` exposes the pool's declared decimals (`getTokenDecimals()`, pool v1.5.1+) as the new optional `decimals` field; v1.5.0 pools predate it and stay readable without it
- SDK: decimals for tokens without the optional ERC-20 `decimals()` view resolve internally via the new `resolveTokenDecimals` helper, with the same fallback chain on both sides: the token's own view, else its pool's declared decimals (`TokenPoolConfig.decimals`) — the authoritative source, since the pool uses exactly these decimals for its conversion — else the chain family's static default (`ChainStatic.decimals`, preflight conversions only; `familyDefault: false` where the decimals determine the actual transfer amount, as the CLI's `parseTokenAmounts` uses). The source side applies in `parseTokenAmounts` (pool resolved via the router's registry) and `getDestTokenAmount`'s source-decimals read; the destination side in `estimateReceiveExecution`/`getRequiredCCVs` (`getDestTokenAmount`, dest pool resolved from the destination registry via the offRamp, as `checkExecute` does) and both `checkExecute` layers. A plain `token=amount` send needs no decimals input at all; transport failures surface as themselves, never as `TOKEN_DECIMALS_UNAVAILABLE`
- CCT SDK (EVM): TokenPoolFactory deployment builders support all `DeployableTokenPoolType` values except `BurnToAddressTokenPool`, adding `BurnFromMintTokenPool`, `BurnWithFromMintTokenPool`, `BurnMintWithLockReleaseFlagTokenPool`, and `SiloedLockReleaseTokenPool`.

## [1.16.0] - 2026-10-09

- EVM: `getLogs` honors a block-range limit the RPC states below 100 blocks (e.g. Alchemy's free plan allows 10) instead of throwing `LOG_RANGE_TOO_LARGE`; fixes `ccip-cli show --wait` on such endpoints
- CCT SDK (EVM): `applyChainUpdates` takes one parameter shape for every pool version, `chainsToAdd` + `remoteChainSelectorsToRemove`, with no `version`. A v1.5.0 pool is detected from its on-chain `typeAndVersion` and the params adapted to its legacy `chains` signature (removals as `allowed: false` lanes, one remote pool per lane). Breaking: the `version` field, the v1.5.0 `chains` shape and the `ApplyChainUpdatesParamVersion`, `ApplyChainUpdatesParamsV1_5_0`, `ApplyChainUpdatesParamsV1_5_1` and `ChainUpdateV1_5_0` types are removed; `ChainUpdateV1_5_1` is renamed `ChainUpdate`
- CCT SDK (EVM): `registerAdmin` takes one params shape for every RegistryModuleOwnerCustom version; the module's on-chain version only gates `access-control-default-admin` (v1.6.0+). Breaking: `registryModuleVersion` and the `RegisterAdminParamsV1_5_0`/`RegisterAdminParamsV1_6_0`/`RegisterAdminMethodV1_5_0` types are removed
- CCT SDK (EVM): `beginDefaultAdminTransfer`, `acceptDefaultAdminTransfer` and `cancelDefaultAdminTransfer` also work on v1 `FactoryBurnMintERC20` tokens (via Ownable2Step), where a zero `newAdmin` is rejected; `transferTokenOwnership`/`acceptTokenOwnership` are deprecated pass-throughs (a zero `newOwner` cancels). Breaking: `assertOwnable2StepToken` is removed
- CCT SDK (EVM): AdvancedPoolHooks operations (all but `deployAdvancedPoolHooks`) take either `advancedPoolHooks` or a v2.0.0 pool's `poolAddress`, resolving the hooks bound to it (`CCTOperationUnsupportedError` on older pools, `CCTParamsInvalidError` when none are bound)
- CCT SDK (Solana): operations on an existing token pool resolve its program on-chain from `tokenAddress`, and `getTokenPoolState` returns lock-release fields per the resolved program. Breaking: `poolType` is removed from those operations (`deployTokenPool`/`createTokenMultisig` keep it), `poolProgramAddress` is an optional override for custom programs, and the `BurnMintPoolProgramRef`/`LockReleasePoolProgramRef`/`CustomPoolProgramRef` types are removed
- CCT SDK (Canton): operations derive the pool type, owners and TokenAdminRegistry from the ledger, and parse remote addresses in the remote chain's own format; `getTokenPoolState` decodes `rateLimitAdmin` from the JSON Ledger API form. Breaking: `poolType` is dropped from `applyChainUpdates`/`getTokenPoolState` (now returned); `deployTokenPool` drops `poolOwner`, `ccipOwner`, `tokenAdminRegistryInstanceAddress` and `existingTokenConfigCid` (`admin` optional); `getTokenAdminRegistry` takes `instrumentId`; `normalizeRemoteAddress` takes the remote chain selector; `WaitForSafe`/`BlockDepth` lanes require `inboundCustomBlockConfirmationsRateLimiter`
- CCT SDK (EVM): `deployTokenPool` deploys `SiloedLockReleaseTokenPool` v2.0.0. Breaking: siloed pools are their own `SiloedLockRelease` family (use `isLockReleaseTokenPoolType` for any lock/release pool)
- EVM: the nonce cache no longer replaces pending or in-flight transactions (TOB-CLCCT-12). `nextNonce` reads the `pending` tx count at most once per `nonceCacheTtlMs` (default 10s; `0` reads on every call), never moving back on a lagging RPC. `rollbackNonce(address, nonce?, error?)` releases only the failed nonce, and only once the tx provably never reached the network: inconclusive failures (broadcast or confirmation timeouts) keep it until the network shows it as its next nonce, and nonce conflicts trigger a re-read. `submitTransaction` no longer re-prompts after a user rejection, and re-sends the same signed tx after an inconclusive send
- Solana: `getTokenPoolRemotes` returns a CCIP 2.0 pool's faster-than-finality rate limits (`fastOutboundRateLimiterState`/`fastInboundRateLimiterState`, from its per-chain FTF override; `null` when unset or disabled), as on EVM; the CLI's `getSupportedTokens` shows them. `getTokenPoolConfig(pool, feeOpts)` returns a 2.0 pool's `finalityDepth`/`finalitySafe` and `tokenTransferFeeConfig` for `feeOpts.destChainSelector`: Solana pools configure finality per remote chain (EVM pools, pool-wide), so it's only returned with `feeOpts`. `getLaneFeatures` reads the lane's pool finality, and only reports fast finality on lanes the router serves over CCIP 2.0 (a 2.0 router reported it on its 1.6 lanes too). Token pool accounts are decoded with a 2.0 pool IDL, picking the `ChainConfig` layout (CCTP and Lombard pools carry a version byte) from the pool's type. Fix `supportsAutoDerivation` reading `false` for tokens registered with the 2.0 router's `WithoutExtendedLookupTable` account resolution; the CCT SDK's `getTokenAdminRegistry` also returns `accountResolution` and the pool's `interfaceVersion`
- Solana: a CCIP 2.0 lane with its sender allowlist enabled counts as not supporting 2.0, whoever the sender, so `getFee` and `sendMessage` always pick the same entrypoint: legacy extraArgs go over the 1.6 `ccip_send`, and `GenericExtraArgsV3` throws `CCIPSolanaV2LaneUnavailableError` with reason `allowlist-enabled` (replacing `sender-not-allowed`). CCIP 2.0 quotes (`get_fee_v2`) no longer take a sender, so `getFee` quotes token transfers without one, at what `sendMessage` charges; this needs a 2.0 router whose `get_fee_v2` has no `sender` param
- SDK: `getFee` no longer takes the optional `sender` added in 1.15.0, restoring its previous signature; the CLI's `send` no longer loads its wallet before quoting
- Solana: CCIP 2.0 executions too large to go inline can be generated unsigned, for signers without v1 transaction support (e.g. Ledger). New `SolanaChain.generateUnsignedExecuteBuffer` returns the instructions writing a message's execution inputs to the payer's buffer, skipping chunks already written. Once they land, `generateUnsignedExecute` resolves `execute_v2` from the complete buffer, and accepts `forceBuffer` for 2.0 messages, which used to throw `CCIPArgumentInvalidError`. A complete buffer is used even without `forceBuffer`, by `execute` too. The buffer has to be complete before the execution can be generated, since `execute_v2`'s accounts are resolved from it: with `forceBuffer`, an incomplete buffer throws the new `CCIPSolanaExecutionBufferIncompleteError`
- CCT SDK (EVM): add v1.6.x per-silo liquidity ops for `SiloedLockReleaseTokenPool`: `provideSiloedLiquidity`, `withdrawSiloedLiquidity`, `setSiloRebalancer`, `updateSiloDesignations`, `getAvailableTokens`, `getChainRebalancer`, `isSiloed`
- CCT SDK: typed CCT errors can now be imported from `@chainlink/ccip-sdk`; EVM `DEPLOYABLE_TOKEN_POOL_TYPES`, `DeployableTokenPoolType`, and `isDeployableTokenPoolType`, plus Solana `SOLANA_TOKEN_POOL_TYPES`, `TokenPoolType`, and `isSolanaTokenPoolType`, are available from their respective CCT entry points to enumerate, type, and validate token-pool programs.
- CCT SDK (EVM): add v2.0.0 per-lane lockbox ops for `SiloedLockReleaseTokenPool`: `configureSiloedLockboxes`, `getAllSiloedLockboxConfigs`, `getSiloedLockbox`

## [1.15.0] - 2026-09-30

- CCT SDK: new `@chainlink/ccip-sdk/cct/{evm,solana,canton}` entrypoints for deploying and managing Cross-Chain Tokens on EVM, Solana and Canton. Covers the full CCT lifecycle: deploy a token and its pool (burn/mint or lock/release), register it in the Token Admin Registry and transfer admin rights, connect remote chains, and set rate limits and allowlists. Each operation can return unsigned transactions for external signing or be signed and sent directly, and failures come back as typed errors.
- Solana: `getFee`, `generateUnsignedSendMessage` and `sendMessage` send over CCIP 2.0 (`ccip_send_v2`, accounts from the router's on-chain account resolution) whenever the lane supports it, per `observe_dest_chain_v2`, falling back to the 1.6 `ccip_send` otherwise. Legacy extraArgs (e.g. `{ gasLimit }`) prefer 2.0, converted to `GenericExtraArgsV3` with lane defaults, and fall back to 1.6; `GenericExtraArgsV3` requires 2.0, and throws `CCIPSolanaV2LaneUnavailableError` without it. A 2.0 lane whose allowlist excludes the sender counts as unsupported
- SDK: `getFee` takes an optional `sender`, for families whose route or fee depends on it. Solana requires it on CCIP 2.0 lanes with a sender allowlist (`CCIPArgumentInvalidError` without it), so quotes follow the entrypoint `sendMessage` will use; the CLI's `send` passes its wallet's address
- Solana: `execute` and `generateUnsignedExecute` execute CCIP 2.0 messages through the offramp's permissionless `execute_v2` (accounts from its on-chain account resolution), taking the same inputs as EVM: `{ offRamp, input: { encodedMessage, verifications } }`, or a `messageId` with `ccvData`/`verifiers` (the CLI's `manual-exec --ccv-data`/`--verifier`). Execution inputs too large for a transaction are written to an execution inputs buffer first, which only `execute` does, as `execute_v2`'s accounts are resolved from the buffer (`generateUnsignedExecute` rejects `forceBuffer` for 2.0 messages); a failed execution leaves the buffer for a retry to pick up, and `cleanUpBuffers` recovers 2.0 buffers and lookup tables too
- Solana: CCIP 2.0 `getVerifications` reads the CCV policy from the offramp's `get_ccvs_for_msg` through account resolution: the policy now includes the token pool's CCVs, and the receiver's is queried with the message's sender and finality exactly as encoded
- SDK: fix Solana Borsh encoding of payloads over 32 KB
- Solana destinations: messages built for Solana (`sendMessage`/`getFee` from EVM, and the CLI's `send -x`) use `GenericExtraArgsV3` when given a field `SVMExtraArgsV1` lacks (`executor`, `ccvs`, `ccvArgs`, `finality`, `executorArgs`, `tokenArgs`), with the receiver's `accounts` encoded as its `SVMExecutorArgsV1` `executorArgs` (tokens to the token receiver's associated token account, created if missing). For instance, `-x executor=0xEBa517d200000000000000000000000000000000` (`NO_EXECUTION_ADDRESS`) sends a message only manual execution delivers; new `encodeSVMExecutorArgsV1` helper

## [1.14.0] - 2026-09-25

- Solana: support reading and sending Version-1 transactions (Agave 4.x devnet and later), up to 4096 bytes per message
  - v1 messages always carry compute-unit and loaded-accounts data-size limits (SIMD-0385 caps checked locally; an RPC rejecting the v1 envelope surfaces as `CCIPTransactionTooLargeError`, so oversized `execute` still falls back to buffering). Wallets whose `supportedTransactionVersions` lack `1` (e.g. `@solana/wallet-adapter`) never get v1 — an oversized v0 message is split into smaller v0 ones or rejected; the CLI's Ledger wallet declares legacy/v0 only, since Ledger's Solana app can't parse v1 yet ([LedgerHQ/app-solana#248](https://github.com/LedgerHQ/app-solana/issues/248))
- Solana: `simulateAndSendTxs` supports `partial` (default), `resource`, and `atomic` split modes (types `SolanaSplitMode`/`SolanaSentSlice` exported); `sendMessage` no longer commits token approvals when `ccipSend` fails simulation (TOB-CLCCT-1) — a failing slice is cut right before the failed instruction, and a submission failing after earlier transactions confirmed throws `CCIPPartialTransactionSubmissionError` with `context.committedSlices` and `pendingSignature`
- SDK: v2.0 `getVerifications` merges partial answers from the CCIP API, indexers, and verifiers, resolving once the destination's CCV policy is covered; new `verifiers` (endpoint URLs tried in order) and `ccvData` (attestations obtained out of band) options, also on `execute({ messageId })`; `CCIPAPIClient.getEncodedMessage` returns a v2.0 message's encoded form and OffRamp before its verifications complete
- CLI: `manual-exec` and `show` take `--verifier <url>` to read CCV attestations straight from a verifier's aggregator (`https://` for grpc-web, `grpc://`/`grpcs://`/`grpc+plaintext://` for native gRPC); `manual-exec --ccv-data <ccv>=<0x-hex>` supplies an out-of-band attestation. A set not covering the policy fails locally, naming the missing CCVs, instead of reverting onchain
- Aptos and Sui: detect failed executions in log streams and receipts; bundled Sui fixes — deep-history `getLogs` walk ascending checkpoint slices instead of paging from the tip, empty `getOwnedObjects` lookups are memoized instead of retried for ~30s, and `offRamp` receipt filters no longer drop successful Aptos/Sui receipts
- Canton: Ledger signing support, and OAuth 2.0/OIDC authentication for the Canton Ledger API
- Canton: fix Okta browser opening twice per `ccipSend`, `manual-exec` failing with "no active contract found"/"caller is not an allowed CCV" on Canton destinations, and (Raw)InstanceAddress handling
- SDK: `ctx` overrides for secondary indexer endpoints (previously hardcoded or inferred); fix `AbortSignal` leaks (new `linkAbortSignals` export), and fail fast with `CCIPCommitHistoryPrunedError` when Solana commit history is pruned, instead of an unbounded receipt crawl
- TON: honor `api_key` query params in JSON-RPC and v3 URLs
- SDK: `SELECTORS` is the documented way to add chains missing from the bundled table (local devnets, forks, chains newer than the installed release): entries written into it at runtime resolve everywhere. `networkInfo` reads the live table (its caches can no longer return a stale entry), resolves names without a hyphen, and no longer resolves `Object.prototype` keys such as `constructor` as chains
- CLI: `--chain-selectors` / `CCIP_CHAIN_SELECTORS` add chains missing from the bundled table: `<chainId>=<selector>` for a new chain (family inferred from the chain id format), `<chainId>=<chain name>` for a fork served under a different chain id (Tenderly Virtual Environments, `anvil --fork --chain-id`; a known selector works too), which takes over the forked chain's selector and name. Takes comma/space-separated lists, inline JSON, or a JSON/YAML file (including a `chain-selectors` `selectors:` document); rejects duplicate names and replacing a mainnet chain id
- SDK: fix Solana Borsh encoding of payloads over 1000 bytes in browser bundles, without patching Anchor's prototypes
- SDK: bundler-friendlier chain registration: a bare `import '@chainlink/ccip-sdk/all'` registers every family, classes assigned to `supportedChains` are never replaced (and `fromUrl` & co. build them), and an unregistered family's error says how to register it

## [1.13.0] - 2026-08-25

- Tests: networked suites (`*.integration.test.ts`, `*.e2e.test.ts`, `*.fork.test.ts`) take per-network OS locks via the new `useResource` test helper, so concurrent `node --test` file runs never share a live RPC endpoint (suites declare the networks they talk to and wait on each other instead of rate-limiting public gateways); `npm run test:unit` now runs only offline unit tests
- TON: `getLogs` cold backfills (startTime-only, watermark-less polls) seed from the TonCenter v3 index instead of walking the account's whole tx history: one strictly-filtered `/messages` page (plus a briefly-cached tip for the lag guard), paged `/transactions` meta joins event txs by hash, and raw event txs hydrate from the v2 RPC by `(lt, hash)`
  - Index calls use a dedicated paced, fail-fast fetch (a caller-provided `fetch` is reused verbatim; override via the TON-local `v3Fetch` context option); index inconsistencies truncate the scan like a chain gap, and the caller resumes from `since`
  - Deep v2 walks (`startBlock`/`since` over long windows) stamp block numbers via a lazily-engaged index meta oracle after 16 txs — one index page per ~100 txs instead of 2-3 RPCs per tx (24h windows: ~130s → ~17s); shallow polls never touch the index
  - Fix resume floors skipping the boundary transaction (`to_lt` is exclusive server-side; floors are passed un-incremented), and a TON log's `index` (its message's created_lt) is honored as an exact resume cursor
  - v3 fast path: page `/messages` by created_at (its native order, with a per-page created_lt re-sort, turning from the page's max created_at so the time cursor never regresses) — an lt-based page cursor could silently skip rows whose lt regresses across the boundary — and join tx meta by hash without forward-only pruning; a boundary second overflowing one page is drained by offset (never cut silently); the scan CLAMPS to the index's ingested tip, sealing `min(cutoff, tip)` and ending as a complete prefix the poller resumes from, and a pinned `endBlock` above the ingested tip declines to the complete v2 walk; truncation is reserved for genuine index self-contradiction (a row missing its tx hash), surfacing as `CCIPLogsStreamInconsistentError` — even with zero emissions for one-shot scans (startTime + topics, no `since`) and pinned windows; only a scan that emitted nothing AND carries a `since` resume position ends quietly, its tail re-scanned from the hint on the next poll
- SDK: `getLogs` filters accept a partial `since` resume hint (e.g. the last log from a previous call), to resume a stream without re-scanning
  - `since.blockNumber`/`blockTimestamp` stand in for (or raise) `startBlock`/`startTime` on all chains; a `since` with either satisfies the start requirement on its own
  - EVM: resumes from `since.blockNumber` + `index`, excluding that block's logs at or before the hinted index (blocks are still fetched whole) — on address-scoped filters and on addressless (topic-/typeAndVersions-only) sweeps alike, where the hint is the sweep's own last emitted log (every log carries an address) and `(blockNumber, index)` is its resume cursor. Cursors are FILTER-SCOPED: never replay a narrower filter's hint on a wider one (the wider filter's earlier-index logs in the hinted block are then skipped, and the SDK cannot detect the mismatch)
  - Solana: resumes by walking the hint's slot floor and re-streaming the hinted transaction whole, skipping logs at or before the hinted `index` — same-transaction followers (batch executions) are never lost to the transaction-granular `until` cursor
  - TON: resumes from the `lt` embedded in the composite `transactionHash`; when the hint also carries its per-log `index`, the hinted transaction is re-streamed and its logs at or before the hint are skipped (same-transaction followers kept); a lone lt cursor stays transaction-exclusive
  - Aptos: single-topic streams resume from the event `index` (handle sequence number) once the hint's topic is verified against the handle's own events; multi-topic streams floor at `blockNumber + 1`
  - `since` floors: the merged `startBlock` is the scan floor — the scan never starts below it — and `startTime` is then evaluated at filter-time just before emitting
  - `getMessageById` and `getExecutionReceipts` accept `since` too
- Aptos: fix `getLogs` never emitting the event exactly at a full page boundary, and no longer split a ledger version's events across rounds on multi-topic streams
- TON: remove the per-address `getTransactions` window cache (made redundant by `since`); long-lived watch streams no longer retain parsed account history in memory
- CLI: a passwordless Foundry keystore (or JSON wallet) can be unlocked with `--no-interactive` by setting the password variable to an empty value; only an unset variable is treated as missing

## [1.12.0] - 2026-08-19

- SDK: support a new `typeAndVersions?: (string | RegExp)[]` filter option for `getLogs`, emitting only logs from addresses matching type string or typeAndVersion regexp
- EVM: gracefully handle RPCs limiting the number of `topics` filters in getLogs
- EVM: improve `USDCTokenPoolProxy 2.0.0` multiple `getPools()` support
- Aptos: support multiple topics in `getLogs`
- Aptos: always format addresses as short hex (strip leading zeros)
- Solana: preview support for latest v2 contracts
- TON: improve logs masterchain blockNumber fetching
- Canton: support v2 apis

## [1.11.0] - 2026-08-07

- SDK: `sendMessage` and `execute` methods now accept `opts.txGasLimit`, skips estimation
- CLI: `send` and `manual-exec --tx-gas-limit` option to force gas limit for txs
- SDK/CLI: add `q` free-text filter to `searchMessages` and `-q` to `search messages`; matches token and pool addresses, tx hashes, messageId, sender and receiver
- SDK: `searchAllMessages` accepts `options.cursor` to resume from a previous page
- CLI: `search messages --cursor` resumes an earlier run; when `--limit` caps the results, the next cursor is printed to stderr
- SDK/CLI: `CCIPAPIClient.getLaneLatency` accepts `options.sourceTokenAddress`, exposed as `lane-latency --source-token`
- SDK: **Breaking**: lane latency `INSUFFICIENT_DATA` now throws `CCIPLaneLatencyInsufficientDataError` instead of `CCIPHttpError`
- SDK: `estimateReceiveExecution` now preflights the whole delivery pre-send: requested finality via the destination OffRamp's `getCCVsForMessage`, OffRamp lane gates, inbound rate limits, and, for token transfers, each destination pool's `releaseOrMint`
  - catches unregistered tokens, mis-wired source pools, missing mint/burn authority, RMN curses and insufficient liquidity, which previously only surfaced after the message stranded on the destination
  - source pools are simulated too, so the check consumes the same post-fee amount and `destPoolData` the OnRamp would emit
  - new `simulateReleaseOrMint`, `simulateLockOrBurn`, `classifyPoolRevert`, `isTransientReleaseOrMintRevert`, and errors `CCIPDestExecutionRevertError`, `CCIPDestSimulationUnavailableError`, `CCIPSourcePoolRevertError`
- CLI: `send` warns and continues when the preflight is inconclusive (destination RPC failure, attestation-consuming pool) instead of failing; `--estimate-gas-limit`/`--only-estimate` still make it fatal
- CLI: `send --only-ccvs` prints the destination-required CCV set (`requiredCCVs`, `optionalCCVs`, `optionalThreshold`) and exits, without sending
- SDK: `getRequiredCCVs` exported to read that set programmatically, plus `encodeMessageV1`/`encodeTokenTransferV1` for the message encoding it uses
- EVM: `getOffRampConfig` now also returns `rmn`, when the OffRamp's RMNProxy is set

## [1.10.0] - 2026-06-30

- SDK: deprecate `bigIntReviver`/`bigIntReplacer` in favor of `jsonParse`/`jsonStringify` helpers
- SDK: fix Hedera's tinybar to weibar fee conversion when `generateUnsignedSendMessage`
- SDK: fix `EVM.getTokenAdminRegistryFor` routers on networks NOT connected to some Ethereum chain

## [1.9.0] - 2026-06-18

- SDK: `createRateLimitedFetch` wrapper applied by default, auto-detect and adapt to RPC rate limits
- EVM: `getLogs` auto-detect `page` / `log range` errors and retry with suggested or halvened ranges
- SDK: `Chain.getExecutionReceiptsInTx` added, to fetch and parse all or `filter`ed receipts in tx; previous `getExecutionReceiptInTx` is now a simple wrapper around it
- SDK: `CCIPExecution.error?: Record<string, unknown>` property added to `Chain.getExecutionReceipts[InTx]` output for failed executions, to include parsed error data when available (e.g. revert reason, custom error fields, etc.)

## [1.8.0] - 2026-06-05

- SDK: `checkSendMessage` method called at `getFee` time, checks source rate limits before sending
- SDK: `checkExecute` method checks dest rate limits, called by standalone `estimateReceiveExecution` function
- SDK: `estimateReceiveExecution` method also checks requested finality is within `ccipReceiver` `allowedFinality`
- CLI: `send` performs all these `--estimate-gas-limit` checks by default before sending
- SDK: fetch v2 offchain verifications from Indexers
- CLI: add `--indexer` global option to add custom indexers (relevant for `show` and `manual-exec` commands)

## [1.7.0] - 2026-05-25

- SDK: Add `getMessagesInRange()` to the abstract Chain class — range-based CCIP message discovery using `getLogs` + `decodeMessage`, returns `AsyncIterableIterator<CCIPRequest>`
- SDK: add `getOnRampConfig`/`getOffRampConfig` to fetch chain-specific onramp/offramp address and config for a given lane
- SDK: replace `getBlockTimestamp` with `getBlockInfo`, fine-tune `Chain.waitFinalized` implementation
- CLI: expose `lane --source <chain> --router <or_onramp> --dest <chain>` command to print lane config and ramps addresses

## [1.6.0] - 2026-05-06

- SDK: `Solana` support for `estimateReceiveExecution` method, to simulate receiver execution and `computeUnits` estimation
- CLI: Solana-dest support for `<send|manual-exec> --estimate-gas=<%margin> [--only-estimate]`
- SDK: Chains `ctx` construction parameter may receive `abort: AbortSignal` for disconnect and cancellation of inflight requests; `Chain.abort` property exposes a signal connected to it, and is aborted when `destroy()` is called

## [1.5.0] - 2026-04-22

- SDK/CLI: Add `sourceTokenAddress` search filter to `searchMessages` and `--source-token` CLI option for filtering messages by source token
- CLI: Clean JSON output — data on stdout, diagnostics on stderr, single JSON envelope per command
- SDK/CLI: Add `--no-interactive` mode to disable all prompts for AI agents and automation, with auto-detection of non-TTY stdin
- SDK: add Fast Confirmation Rule (FCR) / SAFE finality support to CCIP v2.0 (preview) lanes:
  - `LaneFeatures.MIN_BLOCK_CONFIRMATIONS` renamed to `FINALITY_FAST`; `CUSTOM_BLOCK_CONFIRMATIONS_RATE_LIMITS` renamed to `FAST_RATE_LIMITS`; new `FINALITY_SAFE` key added
  - `GenericExtraArgsV3.blockConfirmations: number` replaced with `finality: 'finalized' | 'safe' | number`
- SDK: export `encodeFinality`, `decodeFinalityAllowed()`, and `decodeFinalityRequested()` for encoding/decoding the 4-byte finality field in v2.0 extraArgs

## [1.4.0] - 2026-03-26

- SDK: Add `Chain.getTokenPrice({ router, token, destChainSelector })` to fetch on-chain USD token prices from FeeQuoter (v1.6+) or PriceRegistry (v1.2/v1.5) — implemented for EVM, Solana, and Aptos.
- CLI: Show fee tokens prices in `get-supported-tokens --fee-tokens` output, enabled by default now (can be disabled with `--no-fee-tokens`, and shown alone with `--only-fee-tokens`)

## [1.3.0] - 2026-03-19

- SDK: Add `EVMChain.getTotalFeesEstimate` method, to provide a fee and tokens bps (v2.0) breakdown
- CLI: add `search messages` command to query CCIP messages via API with filters (sender, receiver, chains, manual-exec) and interactive result inspector
- SDK: **Breaking**: remove `getMessagesForSender` — use `CCIPAPIClient.searchAllMessages({ sender })` instead

## [1.2.0] - 2026-03-11

- CLI: add shell completion support (`ccip-cli completion`) for bash and zsh
- SDK: add `CCIPAPIClient.searchMessages` with filters and cursor-based pagination, `searchAllMessages` async generator for automatic pagination, and `AbortSignal` support on all API methods
- SDK: `Chain.estimateReceiveExecution` can now take a `messageId` and try to fetch messages details from API
- SDK: `Chain.generateUnsignedExecute` and `execute` automatically try to `estimateReceiveExecution` if supported by dest chain and no `gasLimit` override is provided
- CLI: add `--wallet hardhat:<name>` and `--wallet foundry:<name>` keystore support for EVM

## [1.1.0] - 2026-03-06

- SDK: `getFeeTokens` now supports CCIP v2.0 lanes (via FeeQuoter, same as v1.6)
- SDK: implemented `CCIPAPIClient.getExecutionInput(messageId: string)`
- SDK: `dest.execute` and `dest.generateUnsignedExecute` can now execute directly from a `messageId`, without the need for an explicit `source.getExecutionInput`
- SDK: `Chain` constructors context can receive a string URL for `apiClient`
- CLI: using all the above, `manual-exec` now can receive a `messageId` as positional argument (besides `txHash`), and execute from CCIP-API's `/execution-inputs` without needing a source RPC
- SDK: add TokenPool v2 support to `getTokenPoolRemotes` (`customBlockConfirmations[Out|In]boundRateLimiterState`) and `getTokenPoolConfig` (`minBlockConfirmations`)
- CLI: add `minBlockConfirmations` and `[ftf]` rate limiter state info to `get-supported-tokens` command output
- CLI: add `send --extra/-x key=value` param to pass arbitrary `extraArgs` to `send` messages

## [1.0.0] - 2026-02-26 - Major refactoring stable

- SDK: `getOffchainTokenData` now uses CCTPv2 API for USDC transfers; can be called from either `source` or `dest`
- SDK: `request.tx` doesn't require all tx `logs` anymore; `Log_` type renamed to `ChainLog`
- SDK: Fix browser "Illegal invocation" error by binding `globalThis.fetch` in `CCIPAPIClient` constructor
- CLI: allow passing `--api=<url>` (CCIP-API still can be disabled with `--no-api` or `--api=false`)

## [0.97.0] - 2026-02-23 - Pre-release

- SDK: v2.0 support:
  - new `Chain.getExecutionInput` method, which consolidates `getMessagesInBatch`, `calculateManualExecProof` and `getOffchainTokenData`
  - **Breaking**: rename `generateUnsignedExecuteReport`, `executeReport` to `generateUnsignedExecute`, `execute`
  - **Breaking**: `generateUnsignedExecute`, `execute` receives `input: ExecutionInput` instead of `execReport`
  - **Breaking**: rename `Chain.getCommitReport` to `getValidations`
  - **Breaking**: deprecate `Chain.getCommitStoreForOffRamp`: needed, available and used internally only in `EVMChain`; `getVerifications` (fka `getCommitReport`) now receives `offRamp` address instead of `commitStore`
- SDK: **Breaking**: Reduce bundle size by eliminating cross-chain imports
  - Move `DEFAULT_GAS_LIMIT` from `evm/const.ts` to `shared/constants.ts`
  - Move BCS codecs and encoding utils to `shared/bcs-codecs.ts` (shared by Aptos/Sui)
  - Remove `DEFAULT_APPROVE_GAS_LIMIT` (unused)
  - Non-EVM chains no longer bundle EVM ABIs (~500KB savings per chain)
  - Sui no longer bundles Aptos code (~300KB savings)
- API: make `CCIPAPIClient.fromUrl` memoized non-async
- CLI: Support `messageId` from API in `show` command

## [0.96.0] - 2026-02-10 - Pre-release

- SDK: **Breaking**: Move `allSupportedChains` to `@chainlink/ccip-sdk/all` entry point (fixes tree-shaking in esbuild/Bun/Parcel)
- CLI: Add kebab-case aliases for multi-word commands (`manual-exec`, `get-supported-tokens`, `parse-bytes`, `parse-data`)
- CLI: Add `--fee-tokens` flag to `getSupportedTokens` command to list fee tokens instead of transferable tokens
- SDK: **Breaking**: `CCIPRequest` now includes optional `metadata?: APICCIPRequestMetadata` field
  - API fields (`status`, `receiptTransactionHash`, `deliveryTime`, etc.) moved under `metadata`
  - Migration: Change `request.status` to `request.metadata?.status`
- SDK: **Breaking**: Remove `APICCIPRequest` type - use `CCIPRequest` with `metadata` field instead
- SDK: Improve JSDoc for `RateLimiterState` - clarify that `null` means rate limiting is disabled
- SDK: Improve JSDoc for `getTokenPoolRemotes` and `TokenPoolRemote` - clarify Record keys are chain names
- SDK: Add named types `TokenPoolConfig` and `RegistryTokenConfig` for clearer IDE hints
- SDK: Rename `getTokenPoolConfigs` to `getTokenPoolConfig` for consistency (returns single config)
- SDK: Add `Chain.getTokenPoolRemote` for fetching single remote config by chainSelector
- SDK: Fix `sleep()` browser compatibility - use optional chaining for `.unref()` which is Node.js-only
- SDK: Add `TOKEN_REMOTE_NOT_CONFIGURED` error code for missing TokenPool remote chain configurations
- SDK: Fix EVM `getTokenPoolRemotes` to throw `CCIPTokenPoolChainConfigNotFoundError` when remote token is not configured
- SDK: Fix Aptos `getTokenPoolRemotes` to throw `CCIPTokenPoolChainConfigNotFoundError` when remote chain config is missing
- TON: Full `send` support

## [0.95.0] - 2026-01-28 - Pre-release

- SDK: `Chain.getBalance()` method for querying native and token balances (EVM, Solana, Aptos)
- SDK: Solana `resolveATA()` utility for ATA derivation with automatic SPL Token vs Token-2022 detection
- CLI: `token` command for balance queries
- SDK: fix EVM estimate gas for token transfers with balance slot!=0 (e.g. USDC)
- SDK: Add `NetworkType` enum (`'MAINNET' | 'TESTNET'`) and `networkType` property to `NetworkInfo`, in place of `isTestnet` boolean
- SDK: Selector generation scripts now validate `network_type` presence from upstream chain-selectors
- CLI: **Breaking**: `send`, `getSupportedTokens`, and `token` commands now use named arguments instead of positional (e.g., `send -s <source> -d <dest> -r <router>`)
- CLI: **Breaking**: `-r` alias removed from global `--rpcs` option (use `--rpc` instead); `-r` now used for `--router` in `send` command

## [0.94.0] - 2026-01-14 - Pre-release

- SDK: Browser compatibility - explicit `buffer` dependency and imports for cross-platform support
- CI: Added `publint` and `@arethetypeswrong/cli` validation for package exports
- ESLint: `import/no-nodejs-modules` rule prevents Node.js-only imports in SDK
- Docs: Cross-Platform Portability guidelines in CONTRIBUTING.md
- SDK: Populate default extraArgs for getFee, sendMessage methods, requiring minimal parameters to use these methods

## [0.93.0] - 2025-12-31 - Pre-release

- SDK: `CCIPAPIClient` and `Chain.getLaneLatency()` for querying lane delivery times via CCIP API
- CLI: `lane-latency <source> <dest>` command; `--no-api` flag for decentralized mode
- SDK: `MessageStatus` enum for message lifecycle tracking
- CLI: `show --wait` displays status progression during message tracking
- SDK: Rename `fetch*` to `get*` for message methods (`getMessagesInTx`, `getMessageById`, `getMessagesForSender`)
- SDK: Viem adapter via `@chainlink/ccip-sdk/viem` - use `fromViemClient()` and `viemWallet()` for viem users
- SDK: `getCCIPExplorerUrl()` and `getCCIPExplorerLinks()` for CCIP Explorer URL generation
- CLI: `send` and `show` commands now display CCIP Explorer links for visual transaction tracking
- SDK: Added `sideEffects: false` to package.json for improved tree-shaking support
- SDK: **Breaking**: Rename `fetch*` to `get*` for message methods (`getMessagesInTx`, `getMessageById`, `getMessagesForSender`, `getAllMessagesInBatch`, `getOffchainTokenData`, `getCommitReport`, `getExecutionReceipts`)
- SDK: **Breaking**: Convert methods with >2 arguments (besides opts/ctx) to single destructured object argument (`getFee`, `generateUnsignedSendMessage`, `sendMessage`, `generateUnsignedExecuteReport`, `executeReport`, `getCommitReport`, `getExecutionReceipts`, `waitFinalized`)
- SDK: simplify `getExecutionReceipts` filters (accept `messageId` and `sourceChainSelector`, instead of whole `request`)
- SDK: `executeReport` resolves to `CCIPExecution`, instead of generic `ChainTransaction`
- SDK: rename `getAllMessagesInBatch` to `getMessagesInBatch` (for consistency with other method names)
- SDK: migrate TONChain to TonClient (from TonClient4) and TON HTTP V2 endpoints (more common)
- CLI: implement Ledger hardwallet support for TON

## [0.92.0] - 2025-12-20 - Pre-release

- SDK: `Chain.getLogs` can receive `watch` boolean or cancel promise, to enter continuous logs fetching
- SDK: `Chain.waitFinality` method to receive a `log` and wait for its tx to finalize
- SDK: `Chain.isTxHash` static method to typeguard chain-specific txHash string format
- SDK: `isSupportedTxHash` function exported to check any supported chain
- CLI: `show --wait` and `send --wait` waits for finality, commit and first execution of pending requests
- CLI: RPC endpoint url racer now triggers chain-families on-demand
- CLI: `--rpcs`/`-r` now can split CSV strings
- CLI: if `--wallet` is omitted and `--rpcs-file=['./.env]` has a `USER_KEY=` or `PRIVATE_KEY=` variable, it will be used as wallet
- SDK: `CCIPMessage` loses `header`; properties now are merged to `message` root (e.g. `message.messageId`)

## [0.91.0] - 2025-12-08 - Pre-release

- `Chain.sendMessage` now calls `getFee` by itself, if not provided; it also returns a `CCIPRequest`
- Fix USDC/CCTP attestation fetching in Solana
- `CCIPRequest` loses `timestamp` property, available in `tx.timestamp` instead
- Rename `Chain.listFeeTokens` to `getFeeTokens`, fix for v1.5 lanes
- Move `fetchCCIPRequestsInTx` function to `Chain.fetchRequestsInTx` method
- Move `fetchCCIPRequestById` function to `Chain.fetchRequestById` method; it now can optionally receive OnRamp address to narrow search, required in non-EVM chains (which can't scan the all addresses at once); cli's `show --id-from-source` receives `<address>@<network>` onramp address format in these cases
- Move `fetchAllMessagesInBatch` function to `Chain.fetchAllMessagesInBatch` method
- `getWallet` static and cached methods are removed; `wallet` compatible signer instance should be passed directly as option to the read-write methods, `sendMessage` and `executeReport`
- Chains now expose `generateUnsignedSendMessage` and `generateUnsignedExecuteReport`, which expose raw/unsigned tx data for `sendMessage` and `executeReport` respectively, in case one needs to sign and broadcast manually
- All methods which logs now may receive a `{ logger }` context object, to inject a logger other than `console`
- Remove some more node-isms from SDK

## [0.90.0] - 2025-11-28 - Pre-release

- Major overhaul of the tool, split into [ccip-sdk](./ccip-sdk) and [ccip-cli](./ccip-cli) packages
- SDK now exposes Chain family specific classes, with initial full support to EVM, Solana and Aptos
- NodeJS specific bits moved out of SDK and into the CLI, SDK now is environment agnostic
- CLI implements Ledger support for all 3 chains
- See each package's README for more details

## [0.2.9] - 2025-08-20

- aptos: improved some utilities for Aptos chain family (#50)
- fix: `manualExec --sender-queue` for large queues (#51)

## [0.2.8] - 2025-07-16

- fix: aptos messages decoding format (#43)
- `--sender-queue`: set tx' `--gas-limit` (if provided) and `nonce` (#44)

## [0.2.7] - 2025-05-29

- fix: decoding of very old v1.2 messages (#33)

## [0.2.6] - 2025-04-29

- regression: change source addresses for EVMv1.6 calculateManualExecProof (#31)

## [0.2.5] - 2025-04-28

- fix decoding of solana addresses in EVMv1.6 hasher (#30)

## [0.2.4] - 2025-04-25

- fix zero-padding of source addresses on calculateManualExecProof (#29)

## [0.2.3] - 2025-04-24

- fix an edge case for solana hasher (#28)

## [0.2.2] - 2025-04-23

- `--wallet ledger:<n>` supports an integer as wallet index on standard Ethereum derivation path (#24)
- Fixes for Solana leafhasher (#27)

## [0.2.1] - 2025-03-11

- Fix manualExec on old v1.2 lanes or <1.5 TokenPools (legacy sourceTokenData) (#18)

## [0.2.0] - 2025-03-04

- Add `getSupportedTokens` command to discover and validate tokens that can be transferred between chains using CCIP (#11)
- Add support to CCIP v1.6 EVM lanes (#14)
  - Add `decodeMessage` public function, to decode a CCIPMessage from anything (byte-arrays, JSON string, decoded objects)
  - Add `origin` (sender of transaction) field to pretty requests, commits and receipts output.
- Add Ledger hardware wallet (`--wallet ledger`) support (#14)

## [0.1.3] - 2024-12-10

- Allow `parseBytes` command to parse EVMExtraArgs bytearrays, both standalone and in structs (#7)
- Support Lombard attestation for LBTC transfers (#8)

## [0.1.2] - 2024-11-25

- Add public `recursiveParseErrors` function to lib, to return nested/inner ABI errors
- Use it everywhere: `parseBytes` command, thrown exceptions, and `prettyReceipt` output of failed execs
- Supports explicit `--fee-token 0x00...00` for native fees (default if omitted)
- Embeds and shows `--version|-V` in cli, with shortRev commit

## [0.1.1] - 2024-11-08

- Small improvements to inner wrap errors in `parseBytes` command
- Disclaimer in README

## [0.1.0] - 2024-10-31

### Added

- Initial release
- Compatible with CCIP v1.2 - v1.5 lanes
- Initial commands:
  - `show` (default): shows info about a CCIP message
  - `manualExec`: manually executes a CCIP message
  - `send`: sends a CCIP message through provided router
  - `parseData`: utility to parse known EVM errors, calldata and events data
  - `lane`: utility to query and show info and config about a lane
  - `estimateGas`: utility to estimate gasLimit for a message's CCIPReceiver callback
- Run `npx @chainlink/ccip-tools-ts --help` to install with npm and see all options
