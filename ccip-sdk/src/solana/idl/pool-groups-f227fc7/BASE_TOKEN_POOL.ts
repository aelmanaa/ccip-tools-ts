/**
 * Anchor 0.29 IDL of `base_token_pool 2.1.0` with pool groups (prototype fork, stage 2i groups P-L,
 * P-H, P-T, P-G, b1, b2, b3a, 2i-c, 2i-d, 2i-e, 2i-f and 2i-g merged): the shared types, events and
 * errors of the pool-groups burn-mint program. Has no instructions.
 *
 * From the pool-groups fork of smartcontractkit/chainlink-ccip-solana@f227fc7 (branch
 * solana-groups-2i-g: the 2i-f gate cd86f75 + the fee claim of a former group, NM1, fix round 3),
 * contracts/target/idl/base_token_pool.json. Error codes and events are a superset of
 * `pool-groups-19508f7` (2i-e): 2i-g appends the events `FeeClaimRecorded`, `FeeClaimSwept` and
 * `FeeClaimReleased` (with the types `FeeClaimEntry` and `FeeClaimReleaseKind`) and the errors
 * `FeeClaimPending` (6218), `FeeClaimOpen` (6219), `FeeClaimInvalid` (6220),
 * `FeeClaimRecordMissing` (6221) and `FeeVaultNotWritable` (6222); `MemberFeesUnswept` and
 * `TooManyGroupFeeTokens` change their docs only; every earlier code keeps its name.
 *
 * Converted from the `anchor build` IDL (Anchor spec 0.1.0) to the Anchor 0.29 format, with every
 * event discriminator checked against the IDL's; regenerate rather than edit. Newtypes are inlined
 * as their single field (identical Borsh layout). Event structs are listed only under `events`.
 */
export type BaseTokenPoolGroups = {
  version: '2.1.0'
  name: 'base_token_pool'
  instructions: []
  types: [
    {
      name: 'CCVConfig'
      type: {
        kind: 'struct'
        fields: [
          { name: 'thresholdAmount'; type: 'u64' },
          { name: 'outboundCcvs'; type: { vec: 'publicKey' } },
          { name: 'thresholdOutboundCcvs'; type: { vec: 'publicKey' } },
          { name: 'inboundCcvs'; type: { vec: 'publicKey' } },
          { name: 'thresholdInboundCcvs'; type: { vec: 'publicKey' } },
        ]
      }
    },
    {
      name: 'CcvSet'
      type: {
        kind: 'struct'
        fields: [
          { name: 'outbound'; type: { vec: 'publicKey' } },
          { name: 'inbound'; type: { vec: 'publicKey' } },
          { name: 'epoch'; type: 'u64' },
        ]
      }
    },
    {
      name: 'ChainConfigV2Ext'
      docs: [
        "The version-2 tail of a lane's `ChainConfigV2`: its group link and its own pool-data settings.",
        '',
        'The all-default value means "unlinked, no settings, no change from version 1". Writers store a version-1',
        'account (body only) whenever the tail is default, so standard lanes keep their exact layout.',
      ]
      type: {
        kind: 'struct'
        fields: [
          {
            name: 'group'
            docs: ['The `Group` account (not its `group_id`). Default = unlinked.']
            type: 'publicKey'
          },
          {
            name: 'classSource'
            docs: [
              'One stored [`ClassSource`] byte per [`PolicyClass`], by [`PolicyClass::index`].',
            ]
            type: { array: ['u8', 4] }
          },
          {
            name: 'policySlots'
            docs: [
              'Named policy records this lane references, slots 0-3 (default key = empty slot); slots 4',
              'and 5 are in the revision-2 trailer ([`LaneExt2i::extra_policy_slots`]).',
            ]
            type: { array: ['publicKey', 4] }
          },
          { name: 'pausedOutbound'; docs: ['Token × chain pause, per direction.']; type: 'bool' },
          { name: 'pausedInbound'; type: 'bool' },
          {
            name: 'poolDataFormat'
            docs: [
              "The lane's own pool-data format, used when `CONNECTION` is inline (`set_lane_pool_data`).",
            ]
            type: { defined: 'PoolDataFormat' }
          },
          {
            name: 'ccvEpoch'
            docs: ["Epoch of the lane's CCV copy (reserved for scheduled CCV copies)."]
            type: 'u64'
          },
          {
            name: 'groupDriven'
            docs: [
              'The lane was created by `materialize_group_lanes` for a member of `group` (increment 2f):',
              "every transfer checks that the group's chain record still enables `member_index`. Carved",
              'from `reserved`, so lanes written before read as not group-driven.',
            ]
            type: 'bool'
          },
          {
            name: 'memberIndex'
            docs: [
              "The member's index in its group (`GroupMember.member_index`); meaningful when",
              '`group_driven`.',
            ]
            type: 'u32'
          },
          {
            name: 'extRevision'
            docs: [
              'Increment 2h, carved from `reserved`: 0 for every lane written before (the 2g rules, with',
              'RemotePool and DestOverhead following Connection and Fee), 1 once `migrate_lanes` (or a 2h',
              'link) wrote it. At revision 1 the trailing `inline_hook` follows `ccv_pending` (see',
              '[`ChainConfigV2ExtTrailer`]).',
            ]
            type: 'u8'
          },
          {
            name: 'typeSourceExt'
            docs: [
              'Revision 1: the stored [`ClassSource`] bytes of RemotePool and DestOverhead (by',
              '[`TYPE_SOURCE_EXT_REMOTE_POOL`], [`TYPE_SOURCE_EXT_DEST_OVERHEAD`]).',
            ]
            type: { array: ['u8', 2] }
          },
          {
            name: 'trustedPoolsSource'
            docs: [
              'Revision 1, meaningful while RemotePool is inline: the record whose pools the lane trusts',
              'besides its own (EVM `trustPolicyRemotePools`). 0 none, 1 the group record, `2..=5` named',
              'slot `n - 2`.',
            ]
            type: 'u8'
          },
          {
            name: 'ownPoolLegacy'
            docs: [
              "Revision 1: bit `i` = the lane's own pool `ChainConfig.remote.pool_addresses[i]` may send",
              'legacy pool data (EVM `allowLegacyPoolDataOnReceive`, default off).',
            ]
            type: 'u32'
          },
          {
            name: 'rateLimitProofSession'
            docs: [
              'The `set_rate_limit_decimals` session that last counted this lane (G2 binding proof).',
            ]
            type: 'u32'
          },
          {
            name: 'ownPoolCopied'
            docs: [
              "Revision 1: bit `i` = own pool `i` was copied from the lane's `CONNECTION` record by",
              '`migrate_lanes` (§3.5 case ii) rather than set by the lane. Unlink drops exactly these',
              'pools, so an unlinked lane trusts only the pools it had before the migration. A pool keeps',
              'its bit by address under later pool writes; a pool added by a write starts clear.',
            ]
            type: 'u32'
          },
          {
            name: 'ftfOverridePaidByLane'
            docs: [
              'Increment 2h group 2 (G1), carved from `reserved`: `materialize_group_lanes` created this',
              "group-driven lane's FTF override, paid by the lane's payer, so `close_group_lanes` refunds",
              "its rent to that payer (an override the token owner made before stays the token owner's).",
            ]
            type: 'bool'
          },
          {
            name: 'memberCounted'
            docs: [
              'Increment 2h group 3 (G6, M3), carved from `reserved`: this hand-linked lane is counted in',
              "its mint's `StateGroupTail.linked_lane_count` (set by `link_lanes`, `init_group_lanes` and",
              "`bind_group_member`; cleared by `unlink_lanes`). A bound member's uncounted lane fails closed.",
            ]
            type: 'bool'
          },
          {
            name: 'assignmentEpoch'
            docs: [
              'b1 (27 L4): the member assignment epoch the lane copied its slots under (0 = none).',
            ]
            type: 'u32'
          },
          {
            name: 'laneFlags'
            docs: [
              'Bit flags: [`LANE_FLAG_DRIVER`], [`LANE_FLAG_CCV_FROM_MINT`],',
              '[`LANE_FLAG_RATE_LIMIT_SYNCED`], [`LANE_FLAG_THIN_OVERRIDE`]; bits 3 and 5-7 are refused.',
            ]
            type: 'u8'
          },
          {
            name: 'inlineHookFlags'
            docs: [
              "P-H a12 (24 D4): flags of the lane's inline hook, as `SecurityPolicy.hook_flags`.",
            ]
            type: 'u8'
          },
          {
            name: 'uidFactoryGeneration'
            docs: [
              "P-H a17 (24 D2): the group's UID factory generation the lane's UID was proved at (0 = not",
              "verified). Verified iff equal to the group chain record's `uid_factory_generation`.",
            ]
            type: 'u8'
          },
          {
            name: 'memberTypes'
            docs: ["b1 (27 L-B2): bit `t` = policy type `t` follows the member's assignment."]
            type: 'u8'
          },
          {
            name: 'reserved'
            docs: ['Room for one later fixed-size byte.']
            type: { array: ['u8', 1] }
          },
          {
            name: 'uid'
            docs: [
              'Factory UID, asserted by the lane owner: sent as additional pool data with the long format,',
              'and required of inbound pool data. A lane with a UID always uses the long format.',
            ]
            type: { option: { array: ['u8', 32] } }
          },
          {
            name: 'ccvPending'
            docs: ['Scheduled CCV copy (reserved).']
            type: { option: { defined: 'PendingCcvSet' } }
          },
        ]
      }
    },
    {
      name: 'ChainConfigV2ExtTrailer'
      docs: [
        'What follows a revision-1 [`ChainConfigV2Ext`] in the account: kept out of the',
        '`ChainConfigV2Ext` Borsh type so that decoders of the fixed tail (which ignore trailing bytes)',
        'keep working on every revision. Decoded only when `ext_revision >= 1`.',
      ]
      type: {
        kind: 'struct'
        fields: [
          {
            name: 'inlineHook'
            docs: ["The hooks of the lane's inline SECURITY (G3); `None` = no hooks."]
            type: { option: { defined: 'HookConfig' } }
          },
        ]
      }
    },
    {
      name: 'ConnectionPolicy'
      docs: ['`CONNECTION` class of a policy record.']
      type: {
        kind: 'struct'
        fields: [
          {
            name: 'remotePools'
            docs: [
              "Remote pools every lane on this record trusts, on top of the lane's own list (see",
              '`pool_data::validate_source_pool_data`).',
            ]
            type: { vec: { defined: 'PolicyRemotePool' } }
          },
          { name: 'poolDataFormat'; type: { defined: 'PoolDataFormat' } },
          {
            name: 'allowedFinalityConfig'
            docs: [
              'Allowed finality for outbound transfers, as `ChainConfigV2.allowed_finality_config`.',
            ]
            type: { defined: 'FinalityConfig' }
          },
        ]
      }
    },
    {
      name: 'ConnectionTypeSection'
      docs: ['[`PolicySection::ConnectionType`].']
      type: {
        kind: 'struct'
        fields: [{ name: 'allowedFinalityConfig'; type: { defined: 'FinalityConfig' } }]
      }
    },
    {
      name: 'DestOverheadSection'
      docs: ['[`PolicySection::DestOverhead`].']
      type: {
        kind: 'struct'
        fields: [
          { name: 'destGasOverhead'; type: 'u32' },
          { name: 'destBytesOverhead'; type: 'u32' },
        ]
      }
    },
    {
      name: 'FeeClaimEntry'
      docs: ["One fee token's owed amount in a `FeeClaim` (design 60 §6.1)."]
      type: {
        kind: 'struct'
        fields: [{ name: 'feeMint'; type: 'publicKey' }, { name: 'owed'; type: 'u64' }]
      }
    },
    {
      name: 'FeeClaimReleaseKind'
      docs: ['Why a `FeeClaim` ended.']
      type: {
        kind: 'enum'
        variants: [
          { name: 'Drained' },
          { name: 'Collector' },
          { name: 'Folded' },
          { name: 'Replaced' },
          { name: 'Abandoned' },
        ]
      }
    },
    {
      name: 'FeePolicy'
      docs: ['`FEE` class of a policy record (EVM fee and dest-overhead policies).']
      type: {
        kind: 'struct'
        fields: [{ name: 'tokenTransferFeeConfig'; type: { defined: 'TokenTransferFeeConfig' } }]
      }
    },
    {
      name: 'FeeTypeSection'
      docs: ['[`PolicySection::FeeType`].']
      type: {
        kind: 'struct'
        fields: [
          { name: 'finalityFee'; type: 'u32' },
          { name: 'fastFinalityFee'; type: 'u32' },
          { name: 'finalityBpsFee'; type: 'u16' },
          { name: 'fastFinalityBpsFee'; type: 'u16' },
          { name: 'isEnabled'; type: 'bool' },
        ]
      }
    },
    {
      name: 'FeeUnsweptReason'
      docs: ['Why a leave left a fee balance in the vault (`MemberFeesUnswept.reason`).']
      type: {
        kind: 'enum'
        variants: [
          { name: 'VaultFrozen' },
          { name: 'RecipientFrozen' },
          { name: 'RecipientRequiresMemo' },
          { name: 'MintPaused' },
          { name: 'MintTransferHook' },
        ]
      }
    },
    {
      name: 'FinalityConfig'
      docs: [
        'Per-message finality configuration. Wire-format: 4 bytes big-endian (flags || block_depth).',
        "Mirrors the `bytes4` Finality type in chainlink-ccv's `protocol/finality.go`.",
        '',
        'Layout (MSB first):',
        'flags[15:1]  — reserved',
        'flags[0]     — S: wait for `safe` head instead of full finality',
        'block_depth  — number of block confirmations required (0 = full finality / safe, per flags)',
      ]
      type: {
        kind: 'struct'
        fields: [{ name: 'flags'; type: 'u16' }, { name: 'blockDepth'; type: 'u16' }]
      }
    },
    {
      name: 'GroupExitEventKind'
      docs: ['What a [`GroupExitEvent`] reports.']
      type: {
        kind: 'enum'
        variants: [
          { name: 'NoticeFiled' },
          { name: 'NoticeClosed' },
          { name: 'NoticeExpiredClosed' },
          { name: 'PausedExitUnlink' },
          { name: 'PausedExitOptOutClose' },
          { name: 'PausedExitLeave' },
          { name: 'LeftSlotReleased' },
        ]
      }
    },
    {
      name: 'GroupLaneMode'
      docs: [
        "How a group's chain record opens lanes for the group's members (EVM `ConnectionPolicyStore`",
        'connection record with `onlySubsetTokens`).',
      ]
      type: {
        kind: 'enum'
        variants: [{ name: 'Off' }, { name: 'AllMembers' }, { name: 'Subset' }]
      }
    },
    {
      name: 'GroupRole'
      docs: [
        'The EVM `PoolConfigManager` roles (`PoolConfigManager.sol:39-66`), same names and meanings. The',
        'group owner is `DEFAULT_ADMIN_ROLE`: it grants and revokes these, but holds none of them unless',
        'it grants itself one. Stored order (the discriminant) is the index into [`GroupRoleTable`].',
      ]
      type: {
        kind: 'enum'
        variants: [
          { name: 'Config' },
          { name: 'Policy' },
          { name: 'Connection' },
          { name: 'RemotePool' },
          { name: 'RateLimit' },
          { name: 'Fee' },
          { name: 'DestOverhead' },
          { name: 'Security' },
          { name: 'TokenManager' },
          { name: 'Pauser' },
          { name: 'Unpauser' },
          { name: 'FeeCollector' },
        ]
      }
    },
    {
      name: 'HookConfig'
      docs: ['Group hooks (EVM `MultiTokenPoolHooks`, `MultiTokenPoolHooksExternalBlocklist`).']
      type: {
        kind: 'struct'
        fields: [
          { name: 'allowlist'; type: { option: 'publicKey' } },
          { name: 'blocklist'; type: { option: 'publicKey' } },
          { name: 'policyEngine'; type: { option: { defined: 'PolicyEngineConfig' } } },
        ]
      }
    },
    {
      name: 'LaneExt2i'
      docs: [
        'The revision-2 lane trailer (increment 2i, design 26 §3, §8.5): after the revision-1',
        '`inline_hook`. Only role-gated writers read it; a writer that needs one of its fields moves the',
        'lane to revision 2 (`LaneConfigV2::store` grows the account by [`LaneExt2i::LEN`], the writer',
        'pays). Readers of a revision-0 or -1 lane see the default.',
      ]
      type: {
        kind: 'struct'
        fields: [
          {
            name: 'extraPolicySlots'
            docs: ['Named slots 4 and 5 (source bytes 6 and 7, a15).']
            type: { array: ['publicKey', 2] }
          },
          {
            name: 'ccvInlineLockedUntil'
            docs: [
              'P-G a4 (23 L3): until this time a non-owner cannot move SECURITY back from inline to a',
              'record. 0 = no lock. The only 2i lane field that survives unlink.',
            ]
            type: 'i64'
          },
          { name: 'reserved'; type: { array: ['u8', 24] } },
        ]
      }
    },
    {
      name: 'LaneMigrationCase'
      docs: ["The case of `migrate_lanes`' conversion of one lane (§3.5)."]
      type: {
        kind: 'enum'
        variants: [
          { name: 'InlineConnection' },
          { name: 'RecordWithCopiedPools' },
          { name: 'RecordUnchanged' },
        ]
      }
    },
    {
      name: 'LegacyGroupRoles'
      docs: [
        'The 2a-2f group roles: one key each, set together by the owner. Kept in `Group.legacy_roles`',
        'only as the input of `migrate_group` (increment 2g), which maps them onto [`GroupRoleTable`]',
        'and clears them; nothing reads them after that. `Pubkey::default()` leaves a role unassigned.',
      ]
      type: {
        kind: 'struct'
        fields: [
          { name: 'policyAdmin'; type: 'publicKey' },
          { name: 'connectionAdmin'; type: 'publicKey' },
          { name: 'feeAdmin'; type: 'publicKey' },
          { name: 'rateLimitAdmin'; type: 'publicKey' },
          { name: 'securityAdmin'; type: 'publicKey' },
          { name: 'pauser'; type: 'publicKey' },
          { name: 'unpauser'; type: 'publicKey' },
        ]
      }
    },
    {
      name: 'MemberRemoteToken'
      docs: [
        "A member token's remote token on the chains it lists, from which its group-driven lanes are",
        'created. One entry can cover several chains where the token has the same address and decimals',
        '(for example CREATE2 deployments on EVM chains), but every chain is named by the token owner: a',
        'chain the member does not list gets no group-driven lane (review 2f S2).',
      ]
      type: {
        kind: 'struct'
        fields: [
          { name: 'remoteChainSelectors'; type: { vec: 'u64' } },
          {
            name: 'token'
            docs: ['Exact bytes, in the encoding the remote pool uses for source tokens.']
            type: { defined: 'RemoteAddress' }
          },
          { name: 'decimals'; type: 'u8' },
        ]
      }
    },
    {
      name: 'MessageDirection'
      docs: ['Direction of a cross-chain message, used for CCV requirements.']
      type: { kind: 'enum'; variants: [{ name: 'Outbound' }, { name: 'Inbound' }] }
    },
    {
      name: 'PendingCcvSet'
      type: {
        kind: 'struct'
        fields: [
          { name: 'outbound'; type: { vec: 'publicKey' } },
          { name: 'inbound'; type: { vec: 'publicKey' } },
          { name: 'epoch'; type: 'u64' },
          {
            name: 'activatesAt'
            docs: ['Unix timestamp from which this set replaces the current one.']
            type: 'i64'
          },
        ]
      }
    },
    {
      name: 'PolicyEngineConfig'
      type: {
        kind: 'struct'
        fields: [
          { name: 'program'; type: 'publicKey' },
          { name: 'staticAccounts'; type: { vec: 'publicKey' } },
          {
            name: 'writableStatics'
            docs: [
              'Bit i (i < 4): `static_accounts[i]` is passed writable, and must be owned by `program` (the',
              "engine's own state, so stateful policies such as volume limits are possible). Bit 7:",
              '[`ENGINE_PROVIDES_POOL_DATA`].',
            ]
            type: 'u8'
          },
          { name: 'onSend'; type: 'bool' },
          { name: 'onReceive'; type: 'bool' },
        ]
      }
    },
    {
      name: 'PolicyRemotePool'
      docs: ['A remote pool a policy record trusts (EVM remote pool policy entry).']
      type: {
        kind: 'struct'
        fields: [
          {
            name: 'address'
            docs: ['Stored as the OffRamp delivers it.']
            type: { defined: 'RemoteAddress' }
          },
          {
            name: 'allowLegacyPoolData'
            docs: [
              "Accept legacy (empty or 32-byte) pool data from this pool, as EVM's per-pool",
              '`allowLegacyPoolDataOnReceive`. Default `false`: legacy data names no source token, so it',
              'cannot tell which token a shared pool burned or locked (MultiTokenPool finding F3).',
              'Ignored for lanes that send the long format or have a UID: they never accept legacy data.',
            ]
            type: 'bool'
          },
        ]
      }
    },
    {
      name: 'PolicySection'
      docs: [
        "One policy type's fields, as an instruction argument. The Borsh index is stable: 0 and 1 are",
        'the 2a-2g class sections, retired in 2h (`PolicySectionRetired`, Q7) and kept only so that',
        'their index never takes a new meaning; 4-7 are the per-type sections.',
      ]
      type: {
        kind: 'enum'
        variants: [
          { name: 'Connection'; fields: [{ defined: 'ConnectionPolicy' }] },
          { name: 'Fee'; fields: [{ defined: 'FeePolicy' }] },
          { name: 'RateLimit'; fields: [{ defined: 'RateLimitPolicy' }] },
          { name: 'Security'; fields: [{ defined: 'SecurityPolicy' }] },
          { name: 'ConnectionType'; fields: [{ defined: 'ConnectionTypeSection' }] },
          { name: 'RemotePool'; fields: [{ defined: 'RemotePoolSection' }] },
          { name: 'FeeType'; fields: [{ defined: 'FeeTypeSection' }] },
          { name: 'DestOverhead'; fields: [{ defined: 'DestOverheadSection' }] },
        ]
      }
    },
    {
      name: 'PolicyType'
      docs: [
        'The six EVM policy types (increment 2h, G10), each assignable on its own. Storage does not',
        'move: the types are field views of [`PolicySections`] (see [`PolicyType::class`]). The index is',
        'the bit in `classes` and `inherits_default` masks; bits 0-3 are the [`PolicyClass`] bits.',
      ]
      type: {
        kind: 'enum'
        variants: [
          { name: 'Connection' },
          { name: 'Fee' },
          { name: 'RateLimit' },
          { name: 'Security' },
          { name: 'RemotePool' },
          { name: 'DestOverhead' },
        ]
      }
    },
    { name: 'PoolChainConfigOverrideType'; type: { kind: 'enum'; variants: [{ name: 'FTF' }] } },
    {
      name: 'PoolDataFormat'
      docs: ['The remote pool data a lane emits on send.']
      type: { kind: 'enum'; variants: [{ name: 'Legacy32' }, { name: 'Long' }] }
    },
    {
      name: 'RateLimitConfig'
      type: {
        kind: 'struct'
        fields: [
          { name: 'enabled'; type: 'bool' },
          { name: 'capacity'; type: 'u64' },
          { name: 'rate'; type: 'u64' },
        ]
      }
    },
    {
      name: 'RateLimitPolicy'
      docs: [
        '`RATE_LIMIT` class of a policy record (EVM rate-limit policy). The buckets stay per lane.',
      ]
      type: {
        kind: 'struct'
        fields: [
          { name: 'inbound'; type: { defined: 'RateLimitConfig' } },
          { name: 'outbound'; type: { defined: 'RateLimitConfig' } },
          {
            name: 'ftfInbound'
            docs: ["Faster-than-finality buckets (the lane's FTF `ChainConfigOverride`)."]
            type: { defined: 'RateLimitConfig' }
          },
          { name: 'ftfOutbound'; type: { defined: 'RateLimitConfig' } },
        ]
      }
    },
    {
      name: 'RemoteAddress'
      type: { kind: 'struct'; fields: [{ name: 'address'; type: 'bytes' }] }
    },
    {
      name: 'RemotePoolSection'
      docs: ['[`PolicySection::RemotePool`].']
      type: {
        kind: 'struct'
        fields: [
          { name: 'remotePools'; type: { vec: { defined: 'RemoteAddress' } } },
          { name: 'poolDataFormat'; type: { defined: 'PoolDataFormat' } },
        ]
      }
    },
    {
      name: 'RemoteTokenProviderConfig'
      docs: ['EVM `IRemoteTokenAddressProvider`, called by CPI (P-H owns the call).']
      type: {
        kind: 'struct'
        fields: [
          { name: 'program'; type: 'publicKey' },
          { name: 'staticAccounts'; type: { vec: 'publicKey' } },
          { name: 'perMintEntry'; type: 'bool' },
        ]
      }
    },
    {
      name: 'RemoteTokenSource'
      docs: ["Where a policy scope's group-driven lanes take their remote token (tags 0-2, 24 D1)."]
      type: {
        kind: 'enum'
        variants: [
          { name: 'MemberList' },
          { name: 'MemberUniform' },
          { name: 'Provider'; fields: [{ defined: 'RemoteTokenProviderConfig' }] },
        ]
      }
    },
    {
      name: 'RemoteTokenStep'
      docs: ["How a lane's remote token was found (`LaneRemoteTokenResolved.step`)."]
      type: {
        kind: 'enum'
        variants: [{ name: 'Explicit' }, { name: 'Uniform' }, { name: 'Provider' }]
      }
    },
    {
      name: 'SecurityPolicy'
      docs: [
        '`SECURITY` class of a policy record: the CCVs its lanes require (EVM security policy), changed',
        "only through a schedule (`schedule_group_ccvs`, or the owner's `activate_group_ccvs_now`), never",
        'through the generic section writers, which accept only the default section. Hooks are reserved.',
      ]
      type: {
        kind: 'struct'
        fields: [
          { name: 'current'; type: { defined: 'CcvSet' } },
          { name: 'pending'; type: { option: { defined: 'PendingCcvSet' } } },
          {
            name: 'hookFlags'
            docs: [
              'Increment 2i (P-H a12, design 26 §8.13): flags of `hook` ([`HOOK_FLAG_EXTERNAL_BLOCKLIST`],',
              '[`HOOK_FLAG_EXTERNAL_ENTRIES`], [`HOOK_FLAG_EXTERNAL_RAW_ENTRY`]). The byte was',
              '`reserved_ccv_mode`, always 0 before 2i: 0 = the 2h in-program hooks. Kept adjacent to',
              '`hook` so section splices carry it.',
            ]
            type: 'u8'
          },
          { name: 'allowDroppingDefaultCcvs'; type: 'bool' },
          { name: 'hook'; type: { option: { defined: 'HookConfig' } } },
        ]
      }
    },
    {
      name: 'SubsetBitmapWrite'
      docs: ['A raw overwrite of a subset bitmap from `byte_offset` (bulk changes).']
      type: {
        kind: 'struct'
        fields: [{ name: 'byteOffset'; type: 'u32' }, { name: 'bytes'; type: 'bytes' }]
      }
    },
    {
      name: 'TokenTransferFeeConfig'
      type: {
        kind: 'struct'
        fields: [
          { name: 'destGasOverhead'; type: 'u32' },
          { name: 'destBytesOverhead'; type: 'u32' },
          { name: 'finalityFee'; type: 'u32' },
          { name: 'fastFinalityFee'; type: 'u32' },
          { name: 'finalityBpsFee'; type: 'u16' },
          { name: 'fastFinalityBpsFee'; type: 'u16' },
          { name: 'isEnabled'; type: 'bool' },
        ]
      }
    },
    {
      name: 'UidFactoryConfig'
      docs: ["A group's UID factory (a17)."]
      type: {
        kind: 'struct'
        fields: [
          { name: 'program'; type: 'publicKey' },
          { name: 'statics'; type: { vec: 'publicKey' } },
          { name: 'perUidEntry'; type: 'bool' },
        ]
      }
    },
    {
      name: 'UniformUpdate'
      docs: [
        "The uniform entry's change in `update_member_remote_tokens` (applied after `remove` and `set`).",
      ]
      type: {
        kind: 'enum'
        variants: [
          { name: 'Keep' },
          {
            name: 'Set'
            fields: [
              { name: 'token'; type: { defined: 'RemoteAddress' } },
              { name: 'decimals'; type: 'u8' },
            ]
          },
          { name: 'Clear' },
        ]
      }
    },
  ]
  events: [
    {
      name: 'Burned'
      fields: [
        { name: 'sender'; type: 'publicKey'; index: false },
        { name: 'amount'; type: 'u64'; index: false },
        { name: 'mint'; type: 'publicKey'; index: false },
      ]
    },
    {
      name: 'ConfigChanged'
      fields: [{ name: 'config'; type: { defined: 'RateLimitConfig' }; index: false }]
    },
    {
      name: 'ConfigV2Updated'
      fields: [
        { name: 'remoteChainSelector'; type: 'u64'; index: false },
        { name: 'mint'; type: 'publicKey'; index: false },
        { name: 'ccv'; type: { defined: 'CCVConfig' }; index: false },
        { name: 'allowedFinality'; type: { defined: 'FinalityConfig' }; index: false },
        { name: 'tokenTransferFee'; type: { defined: 'TokenTransferFeeConfig' }; index: false },
      ]
    },
    {
      name: 'ExternalBlocklistSet'
      fields: [
        { name: 'group'; type: 'publicKey'; index: false },
        { name: 'remoteChainSelector'; type: { option: 'u64' }; index: false },
        { name: 'policy'; type: { option: 'publicKey' }; index: false },
        { name: 'mint'; type: { option: 'publicKey' }; index: false },
        {
          name: 'blocklist'
          docs: ['The `ExternalBlocklist` commitment, or none.']
          type: { option: 'publicKey' }
          index: false
        },
        {
          name: 'program'
          docs: ["The external list's program and list (default keys when not external)."]
          type: 'publicKey'
          index: false
        },
        { name: 'list'; type: 'publicKey'; index: false },
        { name: 'flags'; type: 'u8'; index: false },
      ]
    },
    {
      name: 'FastFinalityInboundRateLimitConsumed'
      fields: [
        { name: 'group'; type: 'publicKey'; index: false },
        { name: 'mint'; type: 'publicKey'; index: false },
        { name: 'remoteChainSelector'; type: 'u64'; index: false },
        { name: 'amount'; type: 'u64'; index: false },
      ]
    },
    {
      name: 'FastFinalityOutboundRateLimitConsumed'
      fields: [
        { name: 'group'; type: 'publicKey'; index: false },
        { name: 'mint'; type: 'publicKey'; index: false },
        { name: 'remoteChainSelector'; type: 'u64'; index: false },
        { name: 'amount'; type: 'u64'; index: false },
      ]
    },
    {
      name: 'FeeClaimRecorded'
      fields: [
        { name: 'group'; type: 'publicKey'; index: false },
        { name: 'mint'; type: 'publicKey'; index: false },
        { name: 'leftAt'; type: 'i64'; index: false },
        { name: 'entries'; type: { vec: { defined: 'FeeClaimEntry' } }; index: false },
      ]
    },
    {
      name: 'FeeClaimReleased'
      fields: [
        { name: 'kind'; type: { defined: 'FeeClaimReleaseKind' }; index: false },
        { name: 'group'; type: 'publicKey'; index: false },
        { name: 'mint'; type: 'publicKey'; index: false },
        { name: 'entries'; type: { vec: { defined: 'FeeClaimEntry' } }; index: false },
      ]
    },
    {
      name: 'FeeClaimSwept'
      fields: [
        { name: 'group'; type: 'publicKey'; index: false },
        { name: 'mint'; type: 'publicKey'; index: false },
        { name: 'feeTokenMint'; type: 'publicKey'; index: false },
        { name: 'amount'; type: 'u64'; index: false },
        { name: 'recipient'; type: 'publicKey'; index: false },
        { name: 'toEscrow'; type: 'bool'; index: false },
        { name: 'owedLeft'; type: 'u64'; index: false },
      ]
    },
    {
      name: 'GlobalConfigUpdated'
      fields: [
        { name: 'selfServedAllowed'; type: 'bool'; index: false },
        { name: 'router'; type: 'publicKey'; index: false },
        { name: 'rmnRemote'; type: 'publicKey'; index: false },
      ]
    },
    {
      name: 'GroupAdminDelayChangeScheduled'
      fields: [
        { name: 'group'; type: 'publicKey'; index: false },
        { name: 'newDelay'; type: 'u64'; index: false },
        { name: 'effectAt'; type: 'i64'; index: false },
        { name: 'cancelled'; type: 'bool'; index: false },
      ]
    },
    {
      name: 'GroupCcvsScheduled'
      fields: [
        { name: 'group'; type: 'publicKey'; index: false },
        { name: 'remoteChainSelector'; type: { option: 'u64' }; index: false },
        { name: 'previousOutbound'; type: { vec: 'publicKey' }; index: false },
        { name: 'previousInbound'; type: { vec: 'publicKey' }; index: false },
        { name: 'outbound'; type: { vec: 'publicKey' }; index: false },
        { name: 'inbound'; type: { vec: 'publicKey' }; index: false },
        { name: 'epoch'; type: 'u64'; index: false },
        { name: 'activatesAt'; type: 'i64'; index: false },
        { name: 'emergency'; type: 'bool'; index: false },
        { name: 'defaultsMarkerPresent'; type: 'bool'; index: false },
        {
          name: 'replacedEpoch'
          docs: [
            'The pending set this one replaced before it activated, if any: lanes that synced it switch',
            'to it at `replaced_activates_at` and fail closed until resynced.',
          ]
          type: { option: 'u64' }
          index: false
        },
        { name: 'replacedActivatesAt'; type: { option: 'i64' }; index: false },
        {
          name: 'policy'
          docs: ["The named policy written; `None`: the group's own."]
          type: { option: 'publicKey' }
          index: false
        },
      ]
    },
    {
      name: 'GroupChainAdded'
      fields: [
        { name: 'group'; type: 'publicKey'; index: false },
        { name: 'remoteChainSelector'; type: 'u64'; index: false },
      ]
    },
    {
      name: 'GroupChainLanesSet'
      fields: [
        { name: 'group'; type: 'publicKey'; index: false },
        { name: 'remoteChainSelector'; type: 'u64'; index: false },
        { name: 'previousMode'; type: { defined: 'GroupLaneMode' }; index: false },
        { name: 'mode'; type: { defined: 'GroupLaneMode' }; index: false },
        { name: 'drivenLanesPaused'; type: 'bool'; index: false },
        { name: 'bitmapWrite'; type: { option: { defined: 'SubsetBitmapWrite' } }; index: false },
        { name: 'removed'; type: { vec: 'u32' }; index: false },
        { name: 'added'; type: { vec: 'u32' }; index: false },
      ]
    },
    {
      name: 'GroupChainPauseSet'
      fields: [
        { name: 'group'; type: 'publicKey'; index: false },
        { name: 'remoteChainSelector'; type: 'u64'; index: false },
        { name: 'pausedOutbound'; type: 'bool'; index: false },
        { name: 'pausedInbound'; type: 'bool'; index: false },
      ]
    },
    {
      name: 'GroupChainRemoved'
      fields: [
        { name: 'group'; type: 'publicKey'; index: false },
        { name: 'remoteChainSelector'; type: 'u64'; index: false },
      ]
    },
    {
      name: 'GroupCreated'
      fields: [
        { name: 'group'; type: 'publicKey'; index: false },
        { name: 'groupId'; type: 'publicKey'; index: false },
        { name: 'owner'; type: 'publicKey'; index: false },
        { name: 'maxBpsFee'; type: 'u16'; index: false },
        { name: 'openMembership'; type: 'bool'; index: false },
      ]
    },
    {
      name: 'GroupExitEvent'
      fields: [
        { name: 'kind'; type: { defined: 'GroupExitEventKind' }; index: false },
        { name: 'group'; type: 'publicKey'; index: false },
        { name: 'mint'; type: 'publicKey'; index: false },
        { name: 'remoteChainSelector'; type: { option: 'u64' }; index: false },
        { name: 'at'; type: 'i64'; index: false },
      ]
    },
    {
      name: 'GroupFeeRecipientSet'
      fields: [
        { name: 'group'; type: 'publicKey'; index: false },
        { name: 'feeRecipient'; type: 'publicKey'; index: false },
        { name: 'sender'; type: 'publicKey'; index: false },
      ]
    },
    {
      name: 'GroupFeeTokensSet'
      fields: [
        { name: 'group'; type: 'publicKey'; index: false },
        { name: 'feeTokens'; type: { vec: 'publicKey' }; index: false },
      ]
    },
    {
      name: 'GroupFenceEnabled'
      fields: [
        { name: 'group'; type: 'publicKey'; index: false },
        { name: 'chains'; type: 'u16'; index: false },
      ]
    },
    {
      name: 'GroupLaneClosed'
      fields: [
        { name: 'group'; type: 'publicKey'; index: false },
        { name: 'mint'; type: 'publicKey'; index: false },
        { name: 'remoteChainSelector'; type: 'u64'; index: false },
        { name: 'memberIndex'; type: 'u32'; index: false },
        {
          name: 'refundedTo'
          docs: [
            "Received the lane's rent: its payer, or the chain record when the payer cannot be credited",
            "any more (the record's rent returns to the group owner with `remove_group_chain`).",
          ]
          type: 'publicKey'
          index: false
        },
        {
          name: 'byGroupRole'
          docs: [
            'Increment 2h (G11): a `CONFIG`, `TOKEN_MANAGER` or `CONNECTION` holder closed a lane the',
            "group still admits (EVM removal of the token's records).",
          ]
          type: 'bool'
          index: false
        },
      ]
    },
    {
      name: 'GroupLaneMaterialized'
      fields: [
        { name: 'group'; type: 'publicKey'; index: false },
        { name: 'mint'; type: 'publicKey'; index: false },
        { name: 'remoteChainSelector'; type: 'u64'; index: false },
        { name: 'memberIndex'; type: 'u32'; index: false },
        { name: 'remoteToken'; type: { defined: 'RemoteAddress' }; index: false },
        { name: 'remoteDecimals'; type: 'u8'; index: false },
        { name: 'payer'; type: 'publicKey'; index: false },
      ]
    },
    {
      name: 'GroupMemberBound'
      fields: [
        { name: 'group'; type: 'publicKey'; index: false },
        { name: 'mint'; type: 'publicKey'; index: false },
        { name: 'memberIndex'; type: 'u32'; index: false },
        { name: 'lanesCounted'; type: 'u32'; index: false },
      ]
    },
    {
      name: 'GroupMemberJoined'
      fields: [
        { name: 'group'; type: 'publicKey'; index: false },
        { name: 'mint'; type: 'publicKey'; index: false },
        { name: 'memberIndex'; type: 'u32'; index: false },
        { name: 'rentReceiver'; type: 'publicKey'; index: false },
        { name: 'remoteTokens'; type: { vec: { defined: 'MemberRemoteToken' } }; index: false },
      ]
    },
    {
      name: 'GroupMemberLeft'
      fields: [
        { name: 'group'; type: 'publicKey'; index: false },
        { name: 'mint'; type: 'publicKey'; index: false },
        { name: 'memberIndex'; type: 'u32'; index: false },
        { name: 'byTokenOwner'; type: 'bool'; index: false },
      ]
    },
    {
      name: 'GroupMemberRemoteTokensSet'
      fields: [
        { name: 'group'; type: 'publicKey'; index: false },
        { name: 'mint'; type: 'publicKey'; index: false },
        { name: 'rentReceiver'; type: 'publicKey'; index: false },
        { name: 'remoteTokens'; type: { vec: { defined: 'MemberRemoteToken' } }; index: false },
      ]
    },
    {
      name: 'GroupMemberRemoteTokensUpdated'
      fields: [
        { name: 'group'; type: 'publicKey'; index: false },
        { name: 'mint'; type: 'publicKey'; index: false },
        { name: 'removed'; type: { vec: 'u64' }; index: false },
        { name: 'set'; type: { vec: { defined: 'MemberRemoteToken' } }; index: false },
        {
          name: 'rentReceiver'
          docs: ["The member's rent receiver after the update (as `GroupMemberRemoteTokensSet`)."]
          type: 'publicKey'
          index: false
        },
        { name: 'uniform'; type: { defined: 'UniformUpdate' }; index: false },
        {
          name: 'chainCount'
          docs: [
            'After the update: listed chains (explicit and excluded), entries (every kind) and the',
            "member account's length. A replay that disagrees has missed an event; re-read the account.",
          ]
          type: 'u16'
          index: false
        },
        { name: 'entryCount'; type: 'u16'; index: false },
        { name: 'dataLen'; type: 'u32'; index: false },
      ]
    },
    {
      name: 'GroupMigrated'
      fields: [
        { name: 'group'; type: 'publicKey'; index: false },
        { name: 'owner'; type: 'publicKey'; index: false },
        {
          name: 'legacyRoles'
          docs: ['The 2f roles a version-1 group carried (all default from a version-2 group).']
          type: { defined: 'LegacyGroupRoles' }
          index: false
        },
        {
          name: 'fromVersion'
          docs: ['Increment 2h: the version read (1 or 2) and the version written (3).']
          type: 'u8'
          index: false
        },
        { name: 'toVersion'; type: 'u8'; index: false },
      ]
    },
    {
      name: 'GroupOwnershipTransferCanceled'
      fields: [{ name: 'group'; type: 'publicKey'; index: false }]
    },
    {
      name: 'GroupOwnershipTransferRequested'
      fields: [
        { name: 'group'; type: 'publicKey'; index: false },
        { name: 'owner'; type: 'publicKey'; index: false },
        {
          name: 'proposedOwner'
          docs: [
            '`Pubkey::default()`: a renounce, completed by the owner (`renounce_group_ownership`).',
          ]
          type: 'publicKey'
          index: false
        },
        {
          name: 'acceptAfter'
          docs: [
            'When it can be accepted (now + the admin delay; OpenZeppelin `DefaultAdminTransferScheduled`).',
          ]
          type: 'i64'
          index: false
        },
      ]
    },
    {
      name: 'GroupOwnershipTransferred'
      fields: [
        { name: 'group'; type: 'publicKey'; index: false },
        { name: 'previousOwner'; type: 'publicKey'; index: false },
        { name: 'newOwner'; type: 'publicKey'; index: false },
      ]
    },
    {
      name: 'GroupPauseSet'
      fields: [
        { name: 'group'; type: 'publicKey'; index: false },
        { name: 'paused'; type: 'bool'; index: false },
      ]
    },
    {
      name: 'GroupPolicySectionSet'
      fields: [
        { name: 'group'; type: 'publicKey'; index: false },
        {
          name: 'policy'
          docs: ["The named policy written; `None`: the group's own default or chain record."]
          type: { option: 'publicKey' }
          index: false
        },
        { name: 'remoteChainSelector'; type: { option: 'u64' }; index: false },
        { name: 'inheritsDefault'; type: 'bool'; index: false },
        {
          name: 'section'
          docs: [
            "The section as written (the previous value is the previous event's; review 2d N9).",
          ]
          type: { defined: 'PolicySection' }
          index: false
        },
      ]
    },
    {
      name: 'GroupRoleGrantUpdated'
      fields: [
        { name: 'group'; type: 'publicKey'; index: false },
        { name: 'holder'; type: 'publicKey'; index: false },
        {
          name: 'roles'
          docs: ["The grant's role mask after the write (0 = closed)."]
          type: 'u16'
          index: false
        },
      ]
    },
    {
      name: 'GroupRoleGranted'
      fields: [
        { name: 'group'; type: 'publicKey'; index: false },
        { name: 'role'; type: { defined: 'GroupRole' }; index: false },
        { name: 'account'; type: 'publicKey'; index: false },
        { name: 'sender'; type: 'publicKey'; index: false },
      ]
    },
    {
      name: 'GroupRoleRevoked'
      fields: [
        { name: 'group'; type: 'publicKey'; index: false },
        { name: 'role'; type: { defined: 'GroupRole' }; index: false },
        { name: 'account'; type: 'publicKey'; index: false },
        { name: 'sender'; type: 'publicKey'; index: false },
      ]
    },
    {
      name: 'GroupSecurityReset'
      fields: [
        { name: 'group'; type: 'publicKey'; index: false },
        { name: 'remoteChainSelector'; type: { option: 'u64' }; index: false },
        { name: 'clearedAllowDroppingDefaultCcvs'; type: 'bool'; index: false },
        { name: 'cancelledEpoch'; type: { option: 'u64' }; index: false },
        { name: 'cancelledActivatesAt'; type: { option: 'i64' }; index: false },
        {
          name: 'policy'
          docs: ["The named policy reset; `None`: the group's own records."]
          type: { option: 'publicKey' }
          index: false
        },
      ]
    },
    {
      name: 'GroupSecuritySettingsSet'
      fields: [
        { name: 'group'; type: 'publicKey'; index: false },
        { name: 'remoteChainSelector'; type: { option: 'u64' }; index: false },
        { name: 'allowDroppingDefaultCcvs'; type: 'bool'; index: false },
        { name: 'policy'; type: { option: 'publicKey' }; index: false },
      ]
    },
    {
      name: 'GroupSettingsUpdated'
      fields: [
        { name: 'group'; type: 'publicKey'; index: false },
        { name: 'previousMaxBpsFee'; type: 'u16'; index: false },
        { name: 'maxBpsFee'; type: 'u16'; index: false },
        { name: 'openMembership'; type: 'bool'; index: false },
        { name: 'minCcvActivationDelay'; type: { option: 'u64' }; index: false },
        {
          name: 'minCcvActivationDelayFrom'
          docs: [
            'When `min_ccv_activation_delay` applies: now for an increase, after the notice in force for',
            'a decrease.',
          ]
          type: 'i64'
          index: false
        },
        { name: 'hookLookupTable'; type: { option: 'publicKey' }; index: false },
      ]
    },
    {
      name: 'GroupSyncAbandoned'
      fields: [
        { name: 'group'; type: 'publicKey'; index: false },
        { name: 'policy'; type: { option: 'publicKey' }; index: false },
        { name: 'epoch'; type: 'u32'; index: false },
        { name: 'dirtyTypes'; type: 'u16'; index: false },
        { name: 'done'; type: 'u16'; index: false },
      ]
    },
    {
      name: 'GroupSyncBegun'
      fields: [
        { name: 'group'; type: 'publicKey'; index: false },
        { name: 'policy'; type: { option: 'publicKey' }; index: false },
        { name: 'kind'; type: 'u8'; index: false },
        { name: 'epoch'; type: 'u32'; index: false },
        { name: 'dirtyTypes'; type: 'u16'; index: false },
        { name: 'effectiveAt'; type: 'i64'; index: false },
        { name: 'done'; type: 'u16'; index: false },
        { name: 'chains'; type: 'u16'; index: false },
      ]
    },
    {
      name: 'GroupSyncCompleted'
      fields: [
        { name: 'group'; type: 'publicKey'; index: false },
        { name: 'policy'; type: { option: 'publicKey' }; index: false },
        { name: 'epoch'; type: 'u32'; index: false },
        { name: 'chains'; type: 'u16'; index: false },
      ]
    },
    {
      name: 'GroupSyncCreated'
      fields: [
        { name: 'group'; type: 'publicKey'; index: false },
        { name: 'groupSync'; type: 'publicKey'; index: false },
        { name: 'graceSecs'; type: 'u32'; index: false },
      ]
    },
    {
      name: 'GroupSyncGraceSet'
      fields: [
        { name: 'group'; type: 'publicKey'; index: false },
        { name: 'graceSecs'; type: 'u32'; index: false },
      ]
    },
    {
      name: 'GroupSyncRecordRejected'
      fields: [
        { name: 'group'; type: 'publicKey'; index: false },
        { name: 'policy'; type: { option: 'publicKey' }; index: false },
        { name: 'record'; type: 'publicKey'; index: false },
        { name: 'epoch'; type: 'u32'; index: false },
        { name: 'error'; type: 'u32'; index: false },
      ]
    },
    {
      name: 'HookConfigSet'
      fields: [
        { name: 'group'; type: 'publicKey'; index: false },
        { name: 'remoteChainSelector'; type: { option: 'u64' }; index: false },
        { name: 'policy'; type: { option: 'publicKey' }; index: false },
        { name: 'previousAllowlist'; type: { option: 'publicKey' }; index: false },
        { name: 'previousBlocklist'; type: { option: 'publicKey' }; index: false },
        { name: 'allowlist'; type: { option: 'publicKey' }; index: false },
        { name: 'blocklist'; type: { option: 'publicKey' }; index: false },
      ]
    },
    {
      name: 'InboundRateLimitConsumed'
      fields: [
        { name: 'group'; type: 'publicKey'; index: false },
        { name: 'mint'; type: 'publicKey'; index: false },
        { name: 'remoteChainSelector'; type: 'u64'; index: false },
        { name: 'amount'; type: 'u64'; index: false },
      ]
    },
    {
      name: 'LaneBucketsReset'
      fields: [
        { name: 'group'; type: 'publicKey'; index: false },
        { name: 'mint'; type: 'publicKey'; index: false },
        { name: 'remoteChainSelector'; type: 'u64'; index: false },
      ]
    },
    {
      name: 'LaneCcvsSynced'
      fields: [
        { name: 'group'; type: 'publicKey'; index: false },
        { name: 'mint'; type: 'publicKey'; index: false },
        { name: 'remoteChainSelector'; type: 'u64'; index: false },
        { name: 'epoch'; type: 'u64'; index: false },
        {
          name: 'policy'
          docs: ["The named policy synced from; `None`: the group's own record."]
          type: { option: 'publicKey' }
          index: false
        },
      ]
    },
    {
      name: 'LaneDetached'
      fields: [
        { name: 'group'; type: 'publicKey'; index: false },
        { name: 'mint'; type: 'publicKey'; index: false },
        { name: 'remoteChainSelector'; type: 'u64'; index: false },
        { name: 'authority'; type: 'publicKey'; index: false },
        { name: 'refundedTo'; type: 'publicKey'; index: false },
      ]
    },
    {
      name: 'LaneExtraPolicySlotsAssigned'
      fields: [
        { name: 'group'; type: 'publicKey'; index: false },
        { name: 'mint'; type: 'publicKey'; index: false },
        { name: 'remoteChainSelector'; type: 'u64'; index: false },
        { name: 'extraPolicySlots'; type: { array: ['publicKey', 2] }; index: false },
        { name: 'previousExtraPolicySlots'; type: { array: ['publicKey', 2] }; index: false },
      ]
    },
    {
      name: 'LaneFtfOverrideGoverned'
      fields: [
        { name: 'group'; type: 'publicKey'; index: false },
        { name: 'mint'; type: 'publicKey'; index: false },
        { name: 'remoteChainSelector'; type: 'u64'; index: false },
        { name: 'created'; type: 'bool'; index: false },
      ]
    },
    {
      name: 'LaneHookConfigSet'
      fields: [
        { name: 'group'; type: 'publicKey'; index: false },
        { name: 'mint'; type: 'publicKey'; index: false },
        { name: 'remoteChainSelector'; type: 'u64'; index: false },
        { name: 'previousAllowlist'; type: { option: 'publicKey' }; index: false },
        { name: 'previousBlocklist'; type: { option: 'publicKey' }; index: false },
        { name: 'allowlist'; type: { option: 'publicKey' }; index: false },
        { name: 'blocklist'; type: { option: 'publicKey' }; index: false },
        { name: 'sender'; type: 'publicKey'; index: false },
      ]
    },
    {
      name: 'LaneLinked'
      fields: [
        { name: 'group'; type: 'publicKey'; index: false },
        { name: 'mint'; type: 'publicKey'; index: false },
        { name: 'remoteChainSelector'; type: 'u64'; index: false },
        {
          name: 'typeSource'
          docs: ['Per `PolicyType` (increment 2h).']
          type: { array: ['u8', 6] }
          index: false
        },
        {
          name: 'allowLegacyFromOwnPools'
          docs: ['Every own pool of the lane may send legacy pool data (`own_pool_legacy`).']
          type: 'bool'
          index: false
        },
      ]
    },
    {
      name: 'LaneMigrated2h'
      fields: [
        { name: 'group'; type: 'publicKey'; index: false },
        { name: 'mint'; type: 'publicKey'; index: false },
        { name: 'remoteChainSelector'; type: 'u64'; index: false },
        { name: 'case'; type: { defined: 'LaneMigrationCase' }; index: false },
        {
          name: 'copiedPools'
          docs: [
            "The record pools copied into the lane's own pools (case ii), so a planner removing a pool",
            'from the record fans the removal out to these lanes (N5).',
          ]
          type: { vec: { defined: 'RemoteAddress' } }
          index: false
        },
      ]
    },
    {
      name: 'LaneOwnLimitsSet'
      fields: [
        { name: 'mint'; type: 'publicKey'; index: false },
        { name: 'remoteChainSelector'; type: 'u64'; index: false },
        { name: 'inbound'; type: { defined: 'RateLimitConfig' }; index: false },
        { name: 'outbound'; type: { defined: 'RateLimitConfig' }; index: false },
        { name: 'ftfInbound'; type: { option: { defined: 'RateLimitConfig' } }; index: false },
        { name: 'ftfOutbound'; type: { option: { defined: 'RateLimitConfig' } }; index: false },
      ]
    },
    {
      name: 'LanePauseSet'
      fields: [
        { name: 'group'; type: 'publicKey'; index: false },
        { name: 'mint'; type: 'publicKey'; index: false },
        { name: 'remoteChainSelector'; type: 'u64'; index: false },
        { name: 'pausedOutbound'; type: 'bool'; index: false },
        { name: 'pausedInbound'; type: 'bool'; index: false },
      ]
    },
    {
      name: 'LanePoliciesAssigned'
      fields: [
        { name: 'group'; type: 'publicKey'; index: false },
        { name: 'mint'; type: 'publicKey'; index: false },
        { name: 'remoteChainSelector'; type: 'u64'; index: false },
        {
          name: 'typeSource'
          docs: ['Per `PolicyType` (increment 2h).']
          type: { array: ['u8', 6] }
          index: false
        },
        { name: 'policySlots'; type: { array: ['publicKey', 4] }; index: false },
        {
          name: 'trustedPoolsSource'
          docs: ['`ChainConfigV2Ext.trusted_pools_source` after the assignment.']
          type: 'u8'
          index: false
        },
        { name: 'previousTypeSource'; type: { array: ['u8', 6] }; index: false },
        { name: 'previousPolicySlots'; type: { array: ['publicKey', 4] }; index: false },
        { name: 'previousTrustedPoolsSource'; type: 'u8'; index: false },
      ]
    },
    {
      name: 'LanePolicyEngineSet'
      fields: [
        { name: 'group'; type: 'publicKey'; index: false },
        { name: 'mint'; type: 'publicKey'; index: false },
        { name: 'remoteChainSelector'; type: 'u64'; index: false },
        { name: 'previous'; type: { option: { defined: 'PolicyEngineConfig' } }; index: false },
        { name: 'engine'; type: { option: { defined: 'PolicyEngineConfig' } }; index: false },
        { name: 'skipDetach'; type: 'bool'; index: false },
        { name: 'sender'; type: 'publicKey'; index: false },
      ]
    },
    {
      name: 'LanePoolDataSet'
      fields: [
        { name: 'mint'; type: 'publicKey'; index: false },
        { name: 'remoteChainSelector'; type: 'u64'; index: false },
        { name: 'poolDataFormat'; type: { defined: 'PoolDataFormat' }; index: false },
        { name: 'uid'; type: { option: { array: ['u8', 32] } }; index: false },
      ]
    },
    {
      name: 'LaneRateLimitBucketSet'
      fields: [
        { name: 'group'; type: 'publicKey'; index: false },
        { name: 'mint'; type: 'publicKey'; index: false },
        { name: 'remoteChainSelector'; type: 'u64'; index: false },
        { name: 'direction'; type: { defined: 'MessageDirection' }; index: false },
        { name: 'fastFinality'; type: 'bool'; index: false },
        { name: 'config'; type: { defined: 'RateLimitConfig' }; index: false },
        { name: 'refilled'; type: 'bool'; index: false },
      ]
    },
    {
      name: 'LaneRateLimitConsumed'
      fields: [
        { name: 'mint'; type: 'publicKey'; index: false },
        { name: 'remoteChainSelector'; type: 'u64'; index: false },
        { name: 'direction'; type: { defined: 'MessageDirection' }; index: false },
        { name: 'fastFinality'; type: 'bool'; index: false },
        { name: 'amount'; type: 'u64'; index: false },
      ]
    },
    {
      name: 'LaneRateLimitStamped'
      fields: [
        { name: 'group'; type: 'publicKey'; index: false },
        { name: 'mint'; type: 'publicKey'; index: false },
        { name: 'remoteChainSelector'; type: 'u64'; index: false },
        { name: 'stampedBuckets'; type: 'bool'; index: false },
      ]
    },
    {
      name: 'LaneReleaseSaturated'
      fields: [
        { name: 'group'; type: 'publicKey'; index: false },
        { name: 'policy'; type: { option: 'publicKey' }; index: false },
        { name: 'remoteChainSelector'; type: 'u64'; index: false },
        {
          name: 'laneTotal'
          docs: ['The lane total (`member_lane_count` / `lane_ref_count`) saturated.']
          type: 'bool'
          index: false
        },
        {
          name: 'demand'
          docs: ['A pool-data demand counter saturated.']
          type: 'bool'
          index: false
        },
      ]
    },
    {
      name: 'LaneRemotePoolsSet'
      fields: [
        { name: 'group'; type: 'publicKey'; index: false },
        { name: 'mint'; type: 'publicKey'; index: false },
        { name: 'remoteChainSelector'; type: 'u64'; index: false },
        { name: 'pools'; type: { vec: { defined: 'RemoteAddress' } }; index: false },
        { name: 'ownPoolLegacy'; type: 'u32'; index: false },
        { name: 'trustedPoolsSource'; type: 'u8'; index: false },
      ]
    },
    {
      name: 'LaneRemoteTokenResolved'
      fields: [
        { name: 'group'; type: 'publicKey'; index: false },
        { name: 'mint'; type: 'publicKey'; index: false },
        { name: 'remoteChainSelector'; type: 'u64'; index: false },
        { name: 'token'; type: 'bytes'; index: false },
        { name: 'decimals'; type: 'u8'; index: false },
        { name: 'step'; type: { defined: 'RemoteTokenStep' }; index: false },
      ]
    },
    {
      name: 'LaneTailLayout2h'
      fields: [
        { name: 'tail'; type: { defined: 'ChainConfigV2Ext' }; index: false },
        { name: 'trailer'; type: { defined: 'ChainConfigV2ExtTrailer' }; index: false },
      ]
    },
    {
      name: 'LaneTailLayout2i'
      fields: [
        { name: 'tail'; type: { defined: 'ChainConfigV2Ext' }; index: false },
        { name: 'trailer'; type: { defined: 'ChainConfigV2ExtTrailer' }; index: false },
        { name: 'revision2Trailer'; type: { defined: 'LaneExt2i' }; index: false },
      ]
    },
    {
      name: 'LaneTotalRepaired'
      fields: [
        { name: 'record'; type: 'publicKey'; index: false },
        { name: 'old'; type: 'u32'; index: false },
        { name: 'new'; type: 'u32'; index: false },
      ]
    },
    {
      name: 'LaneUidVerified'
      fields: [
        { name: 'group'; type: 'publicKey'; index: false },
        { name: 'mint'; type: 'publicKey'; index: false },
        { name: 'remoteChainSelector'; type: 'u64'; index: false },
        { name: 'uid'; type: { array: ['u8', 32] }; index: false },
        { name: 'factory'; type: 'publicKey'; index: false },
        { name: 'generation'; type: 'u8'; index: false },
      ]
    },
    {
      name: 'LaneUnlinked'
      fields: [
        { name: 'group'; type: 'publicKey'; index: false },
        { name: 'mint'; type: 'publicKey'; index: false },
        { name: 'remoteChainSelector'; type: 'u64'; index: false },
      ]
    },
    {
      name: 'LiquidityDeposited'
      fields: [
        { name: 'provider'; type: 'publicKey'; index: false },
        { name: 'amount'; type: 'u64'; index: false },
        { name: 'mint'; type: 'publicKey'; index: false },
      ]
    },
    {
      name: 'LiquidityWithdrawn'
      fields: [
        { name: 'provider'; type: 'publicKey'; index: false },
        { name: 'amount'; type: 'u64'; index: false },
        { name: 'mint'; type: 'publicKey'; index: false },
      ]
    },
    {
      name: 'ListAdminTransferRequested'
      fields: [
        { name: 'list'; type: 'publicKey'; index: false },
        { name: 'admin'; type: 'publicKey'; index: false },
        { name: 'proposedAdmin'; type: 'publicKey'; index: false },
      ]
    },
    {
      name: 'ListAdminTransferred'
      fields: [
        { name: 'list'; type: 'publicKey'; index: false },
        { name: 'previousAdmin'; type: 'publicKey'; index: false },
        { name: 'admin'; type: 'publicKey'; index: false },
      ]
    },
    {
      name: 'ListCreated'
      fields: [
        { name: 'list'; type: 'publicKey'; index: false },
        { name: 'group'; type: { option: 'publicKey' }; index: false },
        { name: 'admin'; type: 'publicKey'; index: false },
        { name: 'enabled'; type: 'bool'; index: false },
      ]
    },
    {
      name: 'ListUpdated'
      fields: [
        { name: 'list'; type: 'publicKey'; index: false },
        { name: 'added'; type: { vec: 'bytes' }; index: false },
        { name: 'removed'; type: { vec: 'bytes' }; index: false },
      ]
    },
    {
      name: 'Locked'
      fields: [
        { name: 'sender'; type: 'publicKey'; index: false },
        { name: 'amount'; type: 'u64'; index: false },
        { name: 'mint'; type: 'publicKey'; index: false },
      ]
    },
    {
      name: 'LockedOrBurned'
      fields: [
        { name: 'mint'; type: 'publicKey'; index: false },
        { name: 'remoteChainSelector'; type: 'u64'; index: false },
        { name: 'sender'; type: 'publicKey'; index: false },
        { name: 'amount'; type: 'u64'; index: false },
      ]
    },
    {
      name: 'MemberFeesUnswept'
      fields: [
        { name: 'group'; type: 'publicKey'; index: false },
        { name: 'mint'; type: 'publicKey'; index: false },
        { name: 'feeTokenMint'; type: 'publicKey'; index: false },
        { name: 'amount'; type: 'u64'; index: false },
        { name: 'reason'; type: { defined: 'FeeUnsweptReason' }; index: false },
      ]
    },
    {
      name: 'MemberFeesWithdrawn'
      fields: [
        { name: 'group'; type: 'publicKey'; index: false },
        { name: 'mint'; type: 'publicKey'; index: false },
        { name: 'feeTokenMint'; type: 'publicKey'; index: false },
        { name: 'amount'; type: 'u64'; index: false },
        { name: 'recipient'; type: 'publicKey'; index: false },
        { name: 'feeCollector'; type: 'publicKey'; index: false },
      ]
    },
    {
      name: 'MemberLaneCountSaturated'
      fields: [
        { name: 'group'; type: 'publicKey'; index: false },
        { name: 'mint'; type: 'publicKey'; index: false },
      ]
    },
    {
      name: 'MemberPoliciesAssigned'
      fields: [
        { name: 'group'; type: 'publicKey'; index: false },
        { name: 'policyType'; type: { defined: 'PolicyType' }; index: false },
        {
          name: 'policy'
          docs: ["`None`: the group's own records."]
          type: { option: 'publicKey' }
          index: false
        },
        { name: 'previousPolicy'; type: { option: 'publicKey' }; index: false },
        { name: 'mints'; type: { vec: 'publicKey' }; index: false },
        { name: 'assignmentEpoch'; type: 'u32'; index: false },
      ]
    },
    {
      name: 'MintAuthorityTransferred'
      fields: [
        { name: 'mint'; type: 'publicKey'; index: false },
        { name: 'oldMintAuthority'; type: 'publicKey'; index: false },
        { name: 'newMintAuthority'; type: 'publicKey'; index: false },
      ]
    },
    {
      name: 'MintCcvsSynced'
      fields: [
        { name: 'group'; type: 'publicKey'; index: false },
        { name: 'mint'; type: 'publicKey'; index: false },
        {
          name: 'policy'
          docs: ["The named policy synced from; `None`: the group's own records."]
          type: { option: 'publicKey' }
          index: false
        },
        {
          name: 'changedChains'
          docs: [
            'Chains whose entry was added, changed or removed by this sync (fix round 1, 36-A Nit-4).',
          ]
          type: { vec: 'u64' }
          index: false
        },
        {
          name: 'setCount'
          docs: ['Distinct CCV sets in the section after the sync (the default included).']
          type: 'u8'
          index: false
        },
        {
          name: 'chainEntries'
          docs: ['Chains served by another set than the default.']
          type: 'u16'
          index: false
        },
        {
          name: 'lanesOnMintCopy'
          docs: [
            'Lanes (by chain) now reading the mint copy (`CCV_FROM_MINT` set), but for lanes whose entry',
            'was dropped: those are listed only in `entries_dropped`.',
          ]
          type: { vec: 'u64' }
          index: false
        },
        {
          name: 'lanesOffMintCopy'
          docs: [
            'Lanes passed that are on their own lane copy after the sync: another SECURITY source,',
            'asked off, or over capacity.',
          ]
          type: { vec: 'u64' }
          index: false
        },
        {
          name: 'lanesOverCapacity'
          docs: ['Of those, the lanes whose chain did not fit the section (`MAX_MINT_CCV_SETS`).']
          type: { vec: 'u64' }
          index: false
        },
        {
          name: 'entriesDropped'
          docs: [
            '2i-e (design 46 R2): chains whose entry was dropped because it did not fit, its set already',
            'failed its record and no later activation heals it (pending sets visible at the sync only:',
            'a change posted after it is not foreseen) (the lane, if flagged, stays flagged, is served the',
            'default and fails closed by contents until it is re-added with its lane; a passed lane of',
            'these is listed here only). Empty on every sync 9aa10b7 lands.',
          ]
          type: { vec: 'u64' }
          index: false
        },
      ]
    },
    {
      name: 'Minted'
      fields: [
        { name: 'sender'; type: 'publicKey'; index: false },
        { name: 'recipient'; type: 'publicKey'; index: false },
        { name: 'amount'; type: 'u64'; index: false },
        { name: 'mint'; type: 'publicKey'; index: false },
      ]
    },
    {
      name: 'OutboundRateLimitConsumed'
      fields: [
        { name: 'group'; type: 'publicKey'; index: false },
        { name: 'mint'; type: 'publicKey'; index: false },
        { name: 'remoteChainSelector'; type: 'u64'; index: false },
        { name: 'amount'; type: 'u64'; index: false },
      ]
    },
    {
      name: 'OverrideChainConfigConfigured'
      fields: [
        { name: 'chainSelector'; type: 'u64'; index: false },
        { name: 'mint'; type: 'publicKey'; index: false },
        { name: 'overrideType'; type: { defined: 'PoolChainConfigOverrideType' }; index: false },
        { name: 'outboundRateLimit'; type: { defined: 'RateLimitConfig' }; index: false },
        { name: 'inboundRateLimit'; type: { defined: 'RateLimitConfig' }; index: false },
      ]
    },
    {
      name: 'OverrideChainConfigRemoved'
      fields: [
        { name: 'chainSelector'; type: 'u64'; index: false },
        { name: 'overrideType'; type: { defined: 'PoolChainConfigOverrideType' }; index: false },
        { name: 'mint'; type: 'publicKey'; index: false },
      ]
    },
    {
      name: 'OwnershipTransferRequested'
      fields: [
        { name: 'from'; type: 'publicKey'; index: false },
        { name: 'to'; type: 'publicKey'; index: false },
        { name: 'mint'; type: 'publicKey'; index: false },
      ]
    },
    {
      name: 'OwnershipTransferred'
      fields: [
        { name: 'from'; type: 'publicKey'; index: false },
        { name: 'to'; type: 'publicKey'; index: false },
        { name: 'mint'; type: 'publicKey'; index: false },
      ]
    },
    { name: 'ParityCutoverSet'; fields: [{ name: 'group'; type: 'publicKey'; index: false }] },
    {
      name: 'PolicyChainLanesSet'
      fields: [
        { name: 'group'; type: 'publicKey'; index: false },
        { name: 'policy'; type: 'publicKey'; index: false },
        { name: 'remoteChainSelector'; type: 'u64'; index: false },
        { name: 'previousMode'; type: { defined: 'GroupLaneMode' }; index: false },
        { name: 'mode'; type: { defined: 'GroupLaneMode' }; index: false },
        { name: 'drivenLanesPaused'; type: 'bool'; index: false },
        { name: 'removed'; type: { vec: 'u32' }; index: false },
        { name: 'added'; type: { vec: 'u32' }; index: false },
      ]
    },
    {
      name: 'PolicyChainRecordAdded'
      fields: [
        { name: 'group'; type: 'publicKey'; index: false },
        { name: 'policy'; type: 'publicKey'; index: false },
        { name: 'remoteChainSelector'; type: 'u64'; index: false },
      ]
    },
    {
      name: 'PolicyChainRecordRemoved'
      fields: [
        { name: 'group'; type: 'publicKey'; index: false },
        { name: 'policy'; type: 'publicKey'; index: false },
        { name: 'remoteChainSelector'; type: 'u64'; index: false },
      ]
    },
    {
      name: 'PolicyClosed'
      fields: [
        { name: 'group'; type: 'publicKey'; index: false },
        { name: 'policy'; type: 'publicKey'; index: false },
      ]
    },
    {
      name: 'PolicyCreated'
      fields: [
        { name: 'group'; type: 'publicKey'; index: false },
        { name: 'policy'; type: 'publicKey'; index: false },
        { name: 'policyId'; type: 'u32'; index: false },
        { name: 'classes'; type: 'u16'; index: false },
      ]
    },
    {
      name: 'PolicyEngineLeftAttached'
      fields: [
        { name: 'group'; type: 'publicKey'; index: false },
        { name: 'remoteChainSelector'; type: { option: 'u64' }; index: false },
        { name: 'policy'; type: { option: 'publicKey' }; index: false },
        { name: 'engine'; type: { defined: 'PolicyEngineConfig' }; index: false },
      ]
    },
    {
      name: 'PolicyEngineSet'
      fields: [
        { name: 'group'; type: 'publicKey'; index: false },
        { name: 'remoteChainSelector'; type: { option: 'u64' }; index: false },
        { name: 'policy'; type: { option: 'publicKey' }; index: false },
        { name: 'previous'; type: { option: { defined: 'PolicyEngineConfig' } }; index: false },
        { name: 'engine'; type: { option: { defined: 'PolicyEngineConfig' } }; index: false },
        { name: 'skipDetach'; type: 'bool'; index: false },
      ]
    },
    {
      name: 'PolicyRemotePoolEntryUpdated'
      fields: [
        { name: 'group'; type: 'publicKey'; index: false },
        { name: 'record'; type: 'publicKey'; index: false },
        { name: 'address'; type: { defined: 'RemoteAddress' }; index: false },
        { name: 'added'; type: 'bool'; index: false },
        { name: 'entryCount'; type: 'u32'; index: false },
      ]
    },
    {
      name: 'RateLimitAdminSet'
      fields: [
        { name: 'mint'; type: 'publicKey'; index: false },
        { name: 'oldRateLimitAdmin'; type: 'publicKey'; index: false },
        { name: 'newRateLimitAdmin'; type: 'publicKey'; index: false },
      ]
    },
    {
      name: 'RateLimitBindingLaneStranded'
      fields: [
        { name: 'group'; type: 'publicKey'; index: false },
        { name: 'policy'; type: { option: 'publicKey' }; index: false },
        { name: 'mint'; type: 'publicKey'; index: false },
        { name: 'remoteChainSelector'; type: 'u64'; index: false },
        { name: 'mintDecimals'; type: 'u8'; index: false },
        { name: 'decimals'; type: 'u8'; index: false },
      ]
    },
    {
      name: 'RateLimitConfigured'
      fields: [
        { name: 'chainSelector'; type: 'u64'; index: false },
        { name: 'outboundRateLimit'; type: { defined: 'RateLimitConfig' }; index: false },
        { name: 'inboundRateLimit'; type: { defined: 'RateLimitConfig' }; index: false },
        { name: 'mint'; type: 'publicKey'; index: false },
      ]
    },
    {
      name: 'RateLimitDecimalsSet'
      fields: [
        { name: 'group'; type: 'publicKey'; index: false },
        { name: 'policy'; type: { option: 'publicKey' }; index: false },
        { name: 'decimals'; type: 'u8'; index: false },
        { name: 'stranded'; type: 'u32'; index: false },
        { name: 'forced'; type: 'bool'; index: false },
      ]
    },
    {
      name: 'RateLimitPolicyBucketSet'
      fields: [
        { name: 'group'; type: 'publicKey'; index: false },
        { name: 'policy'; type: { option: 'publicKey' }; index: false },
        { name: 'remoteChainSelector'; type: { option: 'u64' }; index: false },
        { name: 'direction'; type: { defined: 'MessageDirection' }; index: false },
        { name: 'fastFinality'; type: 'bool'; index: false },
        { name: 'config'; type: { defined: 'RateLimitConfig' }; index: false },
        { name: 'rateLimitDecimals'; type: { option: 'u8' }; index: false },
      ]
    },
    {
      name: 'RebalancerSet'
      fields: [
        { name: 'mint'; type: 'publicKey'; index: false },
        { name: 'oldRebalancer'; type: 'publicKey'; index: false },
        { name: 'newRebalancer'; type: 'publicKey'; index: false },
      ]
    },
    {
      name: 'RecordLegacyPoolsCleared'
      fields: [
        { name: 'group'; type: 'publicKey'; index: false },
        { name: 'policy'; type: { option: 'publicKey' }; index: false },
        { name: 'remoteChainSelector'; type: 'u64'; index: false },
        { name: 'cleared'; docs: ['How many flags were set.']; type: 'u8'; index: false },
      ]
    },
    {
      name: 'RecordsMigrated'
      fields: [
        { name: 'group'; type: 'publicKey'; index: false },
        { name: 'policy'; type: { option: 'publicKey' }; index: false },
        { name: 'count'; type: 'u32'; index: false },
      ]
    },
    {
      name: 'RegistryCountSaturated'
      fields: [{ name: 'group'; type: 'publicKey'; index: false }]
    },
    {
      name: 'Released'
      fields: [
        { name: 'sender'; type: 'publicKey'; index: false },
        { name: 'recipient'; type: 'publicKey'; index: false },
        { name: 'amount'; type: 'u64'; index: false },
        { name: 'mint'; type: 'publicKey'; index: false },
      ]
    },
    {
      name: 'ReleasedOrMinted'
      fields: [
        { name: 'mint'; type: 'publicKey'; index: false },
        { name: 'remoteChainSelector'; type: 'u64'; index: false },
        { name: 'sender'; type: 'publicKey'; index: false },
        { name: 'recipient'; type: 'publicKey'; index: false },
        { name: 'userTokenAccount'; type: 'publicKey'; index: false },
        { name: 'amount'; type: 'u64'; index: false },
      ]
    },
    {
      name: 'RemoteChainConfigured'
      fields: [
        { name: 'chainSelector'; type: 'u64'; index: false },
        { name: 'token'; type: { defined: 'RemoteAddress' }; index: false },
        { name: 'previousToken'; type: { defined: 'RemoteAddress' }; index: false },
        { name: 'poolAddresses'; type: { vec: { defined: 'RemoteAddress' } }; index: false },
        {
          name: 'previousPoolAddresses'
          type: { vec: { defined: 'RemoteAddress' } }
          index: false
        },
        { name: 'mint'; type: 'publicKey'; index: false },
      ]
    },
    {
      name: 'RemoteChainRemoved'
      fields: [
        { name: 'chainSelector'; type: 'u64'; index: false },
        { name: 'mint'; type: 'publicKey'; index: false },
      ]
    },
    {
      name: 'RemotePoolsAppended'
      fields: [
        { name: 'chainSelector'; type: 'u64'; index: false },
        { name: 'poolAddresses'; type: { vec: { defined: 'RemoteAddress' } }; index: false },
        {
          name: 'previousPoolAddresses'
          type: { vec: { defined: 'RemoteAddress' } }
          index: false
        },
        { name: 'mint'; type: 'publicKey'; index: false },
      ]
    },
    {
      name: 'RemoteTokenSourceSet'
      fields: [
        { name: 'group'; type: 'publicKey'; index: false },
        {
          name: 'policy'
          docs: ["`None`: the group's own records."]
          type: { option: 'publicKey' }
          index: false
        },
        { name: 'previous'; type: { defined: 'RemoteTokenSource' }; index: false },
        { name: 'source'; type: { defined: 'RemoteTokenSource' }; index: false },
      ]
    },
    {
      name: 'RmnRemoteUpdated'
      fields: [
        { name: 'oldRmnRemote'; type: 'publicKey'; index: false },
        { name: 'newRmnRemote'; type: 'publicKey'; index: false },
        { name: 'mint'; type: 'publicKey'; index: false },
      ]
    },
    {
      name: 'RouterUpdated'
      fields: [
        { name: 'oldRouter'; type: 'publicKey'; index: false },
        { name: 'newRouter'; type: 'publicKey'; index: false },
        { name: 'mint'; type: 'publicKey'; index: false },
      ]
    },
    {
      name: 'SendBudgetModeSet'
      fields: [
        { name: 'group'; type: 'publicKey'; index: false },
        {
          name: 'record'
          docs: ['The record account (a `GroupChainPolicy` or a `PolicyChainRecord`).']
          type: 'publicKey'
          index: false
        },
        { name: 'mode'; type: 'u8'; index: false },
        { name: 'previousMode'; type: 'u8'; index: false },
      ]
    },
    {
      name: 'TokenPauseSet'
      fields: [
        { name: 'group'; type: 'publicKey'; index: false },
        { name: 'mint'; type: 'publicKey'; index: false },
        { name: 'pausedOutbound'; type: 'bool'; index: false },
        { name: 'pausedInbound'; type: 'bool'; index: false },
        { name: 'sender'; type: 'publicKey'; index: false },
      ]
    },
    {
      name: 'TokenPoolInitialized'
      fields: [
        { name: 'mint'; type: 'publicKey'; index: false },
        { name: 'tokenProgram'; type: 'publicKey'; index: false },
        { name: 'owner'; type: 'publicKey'; index: false },
      ]
    },
    {
      name: 'TokenTransferFeeConfigRemoved'
      fields: [
        { name: 'chainSelector'; type: 'u64'; index: false },
        { name: 'mint'; type: 'publicKey'; index: false },
      ]
    },
    {
      name: 'TokenTransferFeeConfigUpdated'
      fields: [
        { name: 'chainSelector'; type: 'u64'; index: false },
        { name: 'mint'; type: 'publicKey'; index: false },
        { name: 'config'; type: { defined: 'TokenTransferFeeConfig' }; index: false },
      ]
    },
    { name: 'TokensConsumed'; fields: [{ name: 'tokens'; type: 'u64'; index: false }] },
    {
      name: 'UidFactorySet'
      fields: [
        { name: 'group'; type: 'publicKey'; index: false },
        { name: 'previous'; type: { option: { defined: 'UidFactoryConfig' } }; index: false },
        { name: 'factory'; type: { option: { defined: 'UidFactoryConfig' } }; index: false },
        { name: 'generation'; type: 'u8'; index: false },
      ]
    },
    {
      name: 'WideLanesRecounted'
      fields: [
        { name: 'group'; type: 'publicKey'; index: false },
        { name: 'record'; type: 'publicKey'; index: false },
        { name: 'wideLaneCount'; type: 'u32'; index: false },
        { name: 'previous'; type: 'u32'; index: false },
      ]
    },
  ]
  errors: [
    {
      code: 6000
      name: 'InvalidInitPoolPermissions'
      msg: 'Pool authority does not match token mint owner'
    },
    { code: 6001; name: 'InvalidRMNRemoteAddress'; msg: 'Invalid RMN Remote Address' },
    { code: 6002; name: 'Unauthorized'; msg: 'Unauthorized' },
    { code: 6003; name: 'InvalidInputs'; msg: 'Invalid inputs' },
    { code: 6004; name: 'InvalidVersion'; msg: 'Invalid state version' },
    { code: 6005; name: 'InvalidPoolCaller'; msg: 'Caller is not ramp on router' },
    { code: 6006; name: 'InvalidSender'; msg: 'Sender not allowed' },
    { code: 6007; name: 'InvalidSourcePoolAddress'; msg: 'Invalid source pool address' },
    { code: 6008; name: 'InvalidToken'; msg: 'Invalid token' },
    { code: 6009; name: 'InvalidTokenAmountConversion'; msg: 'Invalid token amount conversion' },
    { code: 6010; name: 'AllowlistKeyAlreadyExisted'; msg: 'Key already existed in the allowlist' },
    { code: 6011; name: 'AllowlistKeyDidNotExist'; msg: 'Key did not exist in the allowlist' },
    {
      code: 6012
      name: 'RemotePoolAddressAlreadyExisted'
      msg: 'Remote pool address already exists'
    },
    {
      code: 6013
      name: 'NonemptyPoolAddressesInit'
      msg: 'Expected empty pool addresses during initialization'
    },
    { code: 6014; name: 'InvalidDerivationStage'; msg: 'Unexpected account derivation stage' },
    { code: 6015; name: 'RLBucketOverfilled'; msg: 'RateLimit: bucket overfilled' },
    { code: 6016; name: 'RLMaxCapacityExceeded'; msg: 'RateLimit: max capacity exceeded' },
    { code: 6017; name: 'RLRateLimitReached'; msg: 'RateLimit: rate limit reached' },
    { code: 6018; name: 'RLInvalidRateLimitRate'; msg: 'RateLimit: invalid rate limit rate' },
    {
      code: 6019
      name: 'RLDisabledNonZeroRateLimit'
      msg: 'RateLimit: disabled non-zero rate limit'
    },
    { code: 6020; name: 'LiquidityNotAccepted'; msg: 'Liquidity not accepted' },
    {
      code: 6021
      name: 'TransferZeroTokensNotAllowed'
      msg: 'Transferring zero tokens is not allowed'
    },
    { code: 6022; name: 'InsufficientPoolBalance'; msg: 'Insufficient pool balance' },
    { code: 6023; name: 'DuplicateCCVNotAllowed'; msg: 'Invalid duplicated ccvs' },
    {
      code: 6024
      name: 'MustSpecifyUnderThresholdCCVsForThresholdCCVs'
      msg: 'Invalid Threshold CCVs config'
    },
    {
      code: 6025
      name: 'InboundOutboundDirectionOnly'
      msg: 'Invalid Direction for Get Required CCVs'
    },
    {
      code: 6026
      name: 'CcvZeroAddressNotAllowed'
      msg: 'CCV address cannot be the zero/default pubkey'
    },
    {
      code: 6027
      name: 'ThresholdAmountRequiredForThresholdCcvs'
      msg: 'Threshold amount must be non-zero when threshold CCVs are configured'
    },
    {
      code: 6028
      name: 'InvalidRequestedFinality'
      msg: "Requested finality is not allowed by the pool's configured allowed finality"
    },
    { code: 6029; name: 'ZeroTokenAddress'; msg: 'Remote token address cannot be zero/empty' },
    {
      code: 6030
      name: 'InvalidTokenTransferFeeBps'
      msg: 'Token transfer fee bps must not exceed 10000 (100%)'
    },
    {
      code: 6031
      name: 'InvalidTokenTransferFeeDestBytesOverhead'
      msg: 'Token transfer fee destination bytes overhead is below the required minimum'
    },
    { code: 6032; name: 'RLArithmeticError'; msg: 'RateLimit: arithmetic error' },
    { code: 6033; name: 'NoFeesToWithdraw'; msg: 'No fees available to withdraw (vault empty)' },
    {
      code: 6034
      name: 'InvalidFeeWithdrawAmount'
      msg: 'Invalid requested amount of fees to withdraw'
    },
    {
      code: 6035
      name: 'InsufficientFeesToWithdraw'
      msg: 'Not enough stored fees to withdraw the requested amount'
    },
    { code: 6036; name: 'InvalidSourcePoolData'; msg: 'Encoded source pool data is invalid' },
    {
      code: 6037
      name: 'ConfigAndRemotePoolDisagreeOnDecimals'
      msg: 'Remote chain config and remote pool show different decimals for token'
    },
    {
      code: 6038
      name: 'MissingFeeVaultTokenAccount'
      msg: "The fee vault token account for the pool's own mint does not exist"
    },
    { code: 6039; name: 'DuplicatedKeys'; msg: 'A key appears more than once' },
    { code: 6040; name: 'InvalidClassSource'; msg: 'A lane class source is not a valid source' },
    {
      code: 6041
      name: 'GroupChainPolicyMissing'
      msg: 'The lane is linked to a group but its group chain policy record was not passed'
    },
    {
      code: 6042
      name: 'PolicyRecordMissing'
      msg: "A policy record the lane's class sources name was not passed"
    },
    {
      code: 6043
      name: 'SecurityPolicyNotSupported'
      msg: 'This version keeps the SECURITY class inline and its group section empty'
    },
    {
      code: 6044
      name: 'LongPoolDataNotSupported'
      msg: 'The long pool data format is not supported by this version'
    },
    {
      code: 6045
      name: 'LegacyPoolDataFromPolicyPool'
      msg: "Legacy pool data is accepted only from the lane's own remote pools"
    },
    { code: 6046; name: 'GroupPaused'; msg: 'Transfers are paused for the whole group' },
    {
      code: 6047
      name: 'GroupChainPaused'
      msg: 'Transfers are paused for this chain in the group'
    },
    { code: 6048; name: 'LanePaused'; msg: 'Transfers are paused for this lane' },
    { code: 6049; name: 'LaneAlreadyLinked'; msg: 'The lane is already linked to a group' },
    { code: 6050; name: 'LaneNotLinkedToGroup'; msg: 'The lane is not linked to this group' },
    { code: 6051; name: 'LaneLinkMismatch'; msg: "The lane's link records disagree" },
    { code: 6052; name: 'LaneLinked'; msg: 'The lane is linked to a group; unlink it first' },
    { code: 6053; name: 'LaneConfigV2Missing'; msg: "The lane's v2 chain config was not passed" },
    {
      code: 6054
      name: 'GroupOwnerSignatureRequired'
      msg: "Joining this group needs a CONFIG or TOKEN_MANAGER holder's signature"
    },
    {
      code: 6055
      name: 'GroupChainAlreadyExists'
      msg: 'The group already has a record for this chain'
    },
    { code: 6056; name: 'UnknownGroupChain'; msg: 'The group has no record for this chain' },
    { code: 6057; name: 'TooManyGroupChains'; msg: 'The group has the maximum number of chains' },
    {
      code: 6058
      name: 'IncompleteGroupChainSet'
      msg: 'Every chain record of the group must be passed exactly once'
    },
    { code: 6059; name: 'GroupChainHasMembers'; msg: 'Lanes still use this group chain record' },
    { code: 6060; name: 'BpsFeeAboveGroupMax'; msg: "The BPS fee exceeds the group's maximum" },
    {
      code: 6061
      name: 'MaxBpsFeeCanOnlyDecrease'
      msg: "The group's maximum BPS fee can only be lowered"
    },
    {
      code: 6062
      name: 'TooManyPolicyRemotePools'
      msg: 'Too many remote pools in a connection policy'
    },
    {
      code: 6063
      name: 'RateLimitNotFromGroup'
      msg: "The lane's rate limit does not come from the group"
    },
    {
      code: 6064
      name: 'TokenNotOnPoolInterfaceV2'
      msg: "Token groups need the token's registry to declare pool interface 2"
    },
    {
      code: 6065
      name: 'SourceTokenMismatch'
      msg: "The source token in the pool data is not the lane's remote token"
    },
    {
      code: 6066
      name: 'InvalidAdditionalPoolData'
      msg: "The additional pool data does not match the lane's token UID"
    },
    {
      code: 6067
      name: 'LongPoolDataNeedsDestBytesOverhead'
      msg: 'Long pool data needs a pool fee config whose destination bytes overhead covers it'
    },
    {
      code: 6068
      name: 'LegacyPoolDataNotAllowed'
      msg: 'This lane sends the long pool data format or has a UID: legacy pool data is not accepted'
    },
    {
      code: 6069
      name: 'RateLimitFromGroup'
      msg: "The lane's rate limits come from its group; change them through the group"
    },
    {
      code: 6070
      name: 'UidRequiresLongPoolData'
      msg: 'A lane with a factory UID must use the long pool data format'
    },
    {
      code: 6071
      name: 'DefaultCcvsRequired'
      msg: 'A group CCV list must include the lane defaults (INCLUDE_DEFAULT_CCVS) unless the owner allowed dropping them'
    },
    { code: 6072; name: 'TooManyPolicyCcvs'; msg: 'Too many CCVs in a group CCV list' },
    {
      code: 6073
      name: 'CcvActivationTooSoon'
      msg: "A scheduled CCV change must activate at least the group's minimum delay from now"
    },
    {
      code: 6074
      name: 'GroupCcvsNotSynced'
      msg: "The lane's copy of its group CCVs is not in step with the group: run sync_group_ccvs"
    },
    {
      code: 6075
      name: 'CcvsFromGroup'
      msg: "The lane's CCVs come from its group; change them through the group"
    },
    {
      code: 6076
      name: 'SecurityInheritsDefault'
      msg: 'This chain record follows the group default for SECURITY: change the default, or detach the record with a targeted schedule first'
    },
    {
      code: 6077
      name: 'PolicyClassNotCarried'
      msg: 'The named policy does not carry this class'
    },
    {
      code: 6078
      name: 'PolicyInUse'
      msg: 'Lanes still reference this policy chain record (PolicyInUse)'
    },
    {
      code: 6079
      name: 'PolicyHasRecords'
      msg: 'The policy still has chain records (PolicyHasRecords)'
    },
    {
      code: 6080
      name: 'LaneUsesNamedPolicy'
      msg: 'The lane uses a named policy: unassign it before unlinking'
    },
    { code: 6081; name: 'TooManyPolicyChains'; msg: 'Too many chain records for this policy' },
    {
      code: 6082
      name: 'PolicySecurityStale'
      msg: "This named policy's SECURITY predates the group's last ownership change: the owner must reset it"
    },
    { code: 6083; name: 'AllowlistDisabled'; msg: 'A hook allowlist must be enabled' },
    { code: 6084; name: 'TooManyEngineAccounts'; msg: 'Too many policy engine static accounts' },
    { code: 6085; name: 'HookAccountMissing'; msg: 'An account a hook needs was not passed' },
    { code: 6086; name: 'SenderNotAllowed'; msg: "The sender is not on the group's allowlist" },
    { code: 6087; name: 'LocalAddressBlocked'; msg: 'The local address is blocked' },
    { code: 6088; name: 'RemoteAddressBlocked'; msg: 'The remote address is blocked' },
    { code: 6089; name: 'EngineProgramNotAllowed'; msg: 'This program cannot be a policy engine' },
    {
      code: 6090
      name: 'InvalidHookLookupTable'
      msg: 'The hook lookup table must be an active address lookup table'
    },
    {
      code: 6091
      name: 'GroupLaneNotEnabled'
      msg: "The group does not enable this member's lane to this chain"
    },
    {
      code: 6092
      name: 'GroupLaneStillEnabled'
      msg: 'The group still enables this lane: only its token owner can close it'
    },
    {
      code: 6093
      name: 'LaneGroupDriven'
      msg: 'The lane is group-driven: close it with close_group_lanes'
    },
    {
      code: 6094
      name: 'NotGroupDrivenLane'
      msg: 'The lane is not a group-driven lane of this member, group and chain'
    },
    {
      code: 6095
      name: 'MemberRemoteTokenMissing'
      msg: 'The member has no remote token for this chain'
    },
    { code: 6096; name: 'InvalidMemberRemoteTokens'; msg: 'Invalid member remote tokens' },
    { code: 6097; name: 'InvalidGroupMember'; msg: 'Invalid group member' },
    { code: 6098; name: 'GroupMemberHasLanes'; msg: 'The member still has group-driven lanes' },
    { code: 6099; name: 'InvalidMemberIndex'; msg: 'The member index is not an existing member' },
    {
      code: 6100
      name: 'GroupChainHasNoRemotePools'
      msg: 'Group-driven lanes need the chain record to trust a remote pool'
    },
    {
      code: 6101
      name: 'GroupLanesPaused'
      msg: "The group's driven lanes on this chain are paused"
    },
    {
      code: 6102
      name: 'GroupLanesMustStartPaused'
      msg: "A chain's group-driven lanes must be enabled paused"
    },
    {
      code: 6103
      name: 'InvalidRentReceiver'
      msg: 'A rent receiver must be a writable, non-executable system account'
    },
    { code: 6104; name: 'TooManyRoleHolders'; msg: 'A role has at most four holders' },
    {
      code: 6105
      name: 'GroupNotMigrated'
      msg: 'The group must be migrated to the current layout first (migrate_group)'
    },
    { code: 6106; name: 'GroupAlreadyMigrated'; msg: 'The group is already migrated' },
    {
      code: 6107
      name: 'LaneConfiguredByGroup'
      msg: "A lane linked to a group is configured by the group's roles (set_member_lane_inline)"
    },
    {
      code: 6108
      name: 'MintIsGroupMember'
      msg: "A group member's fees are withdrawn by the group's fee collector"
    },
    {
      code: 6109
      name: 'FeeVaultNotEmpty'
      msg: "The mint's fee vault holds fees: its pool owner withdraws them (withdraw_fee_tokens) before joining"
    },
    {
      code: 6110
      name: 'AdminDelayNotPassed'
      msg: 'The admin delay has not passed, or nothing is scheduled'
    },
    {
      code: 6111
      name: 'GroupFeeRecipientRequired'
      msg: 'No group fee recipient: the FEE_COLLECTOR sets one (set_group_fee_recipient) before joins and before a renounce'
    },
    {
      code: 6112
      name: 'InvalidRateLimitPolicyDecimals'
      msg: "The rate-limit policy's decimals differ from the token's"
    },
    {
      code: 6113
      name: 'RateLimitDecimalsUnbound'
      msg: 'The rate-limit policy has no decimals binding (set_rate_limit_decimals)'
    },
    {
      code: 6114
      name: 'RateLimitDecimalsAlreadySet'
      msg: "The rate-limit policy's decimals are already set"
    },
    {
      code: 6115
      name: 'RateLimitDecimalsRequired'
      msg: 'A policy carrying RATE_LIMIT needs its decimals (and only such a policy takes them)'
    },
    {
      code: 6116
      name: 'RateLimitBindingInProgress'
      msg: 'A rate-limit decimals binding session is open in this group'
    },
    {
      code: 6117
      name: 'RateLimitBindingIncomplete'
      msg: 'The binding proof does not cover every lane of the target'
    },
    {
      code: 6118
      name: 'LaneAlreadyProved'
      msg: 'This lane was already counted in this binding session'
    },
    {
      code: 6119
      name: 'NoDefaultForPolicyType'
      msg: 'CONNECTION and REMOTE_POOL have no default'
    },
    {
      code: 6120
      name: 'PolicySectionRetired'
      msg: 'This policy section was retired: use the per-type sections'
    },
    {
      code: 6121
      name: 'RemotePoolRecordNotFound'
      msg: "The lane's remote pool record has no pool"
    },
    {
      code: 6122
      name: 'RecordHasLegacyPools'
      msg: 'The record still has pools allowing legacy pool data (clear_record_legacy_pools)'
    },
    {
      code: 6123
      name: 'LegacyRemotePoolRecord'
      msg: 'The lane sends legacy pool data: set its own format to Long before moving its remote pools to a long-format record'
    },
    { code: 6124; name: 'ParityCutoverNotSet'; msg: "The group's parity cutover is not set" },
    { code: 6125; name: 'TokenPaused'; msg: 'The token is paused in this group' },
    {
      code: 6126
      name: 'TokenPauseNoRelationship'
      msg: "The group has no relationship with this token (membership, a linked lane or the token owner's signature)"
    },
    {
      code: 6127
      name: 'InvalidStateLayout'
      msg: 'The pool State account has an unexpected length'
    },
    {
      code: 6128
      name: 'LaneNotMigrated'
      msg: 'The lane must be migrated to the 2h layout first (migrate_lanes)'
    },
    {
      code: 6129
      name: 'RecordNotMigrated'
      msg: 'The record must be migrated to the 2h layout first (migrate_records)'
    },
    {
      code: 6130
      name: 'TooManyLaneRemotePools'
      msg: 'A linked lane has at most 32 own remote pools'
    },
    {
      code: 6131
      name: 'MigrationNeedsRecordPools'
      msg: "The lane's CONNECTION record has no remote pool: give it its pools before migrate_lanes"
    },
    {
      code: 6132
      name: 'TokenPauseHeldByOtherGroup'
      msg: "Another group holds an active token pause: taking it needs the token owner's signature"
    },
    {
      code: 6133
      name: 'FtfRateLimitBucketMissing'
      msg: "The group's FTF rate limit applies but the lane has no group-governed FTF override (init_lane_ftf_buckets)"
    },
    { code: 6134; name: 'LaneFeeNotFound'; msg: 'The lane has no enabled fee config' },
    { code: 6135; name: 'DestOverheadNotFound'; msg: 'The lane has no destination gas overhead' },
    {
      code: 6136
      name: 'InvalidTokenTransferFeeDestGasOverhead'
      msg: 'A destination overhead needs a non-zero gas overhead'
    },
    {
      code: 6137
      name: 'LegacyPoolDataOnPolicyRecord'
      msg: 'A policy record sends the long pool data format: legacy pool data is an inline lane setting'
    },
    {
      code: 6138
      name: 'MintNotGroupMember'
      msg: 'The mint is not a bound member of this group (join_group or bind_group_member)'
    },
    {
      code: 6139
      name: 'GroupMemberHasLinkedLanes'
      msg: 'The member still has counted hand-linked lanes: unlink or detach them first'
    },
    {
      code: 6140
      name: 'MemberLaneNotLinked'
      msg: 'A bound group member has no lane outside its group'
    },
    {
      code: 6141
      name: 'LaneMintNotMember'
      msg: "The lane's mint is not a bound member of the lane's group"
    },
    {
      code: 6142
      name: 'MemberLaneNotCounted'
      msg: "The member's hand-linked lane is not counted (bind_group_member)"
    },
    {
      code: 6143
      name: 'MintIsMemberOfOtherGroup'
      msg: 'The mint is a bound member of another group'
    },
    {
      code: 6144
      name: 'FeeTokenVaultMissing'
      msg: 'Every fee token the group lists must be passed, in list order'
    },
    {
      code: 6145
      name: 'TooManyGroupFeeTokens'
      msg: 'A group lists at most 12 fee tokens (4 on a version-2 registry)'
    },
    {
      code: 6146
      name: 'InvalidFeeToken'
      msg: 'The fee token must be an SPL Token mint, or a Token-2022 mint without TransferHook, Pausable, NonTransferable, DefaultAccountState or PermanentDelegate'
    },
    {
      code: 6147
      name: 'MemberPausedByGroup'
      msg: 'The group pauses this member: its token owner cannot leave'
    },
    {
      code: 6148
      name: 'MembersNotBound'
      msg: 'Every member of the group must be bound before the cutover (bind_group_member)'
    },
    {
      code: 6149
      name: 'LanePausedByGroup'
      msg: 'The group pauses this lane: its token owner cannot move it out'
    },
    { code: 6150; name: 'SubsetTokenNotFound'; msg: "The token is not in the chain's subset" },
    {
      code: 6151
      name: 'MemberFeesFrozen'
      msg: 'A member fee account is frozen or its mint paused: only a group admin can remove the member'
    },
    {
      code: 6152
      name: 'ProviderNeedsBothDirections'
      msg: 'A policy engine that provides pool data must run on send and on receive'
    },
    {
      code: 6153
      name: 'EnginePoolDataInvalid'
      msg: "The policy engine's return data does not come from the engine"
    },
    {
      code: 6154
      name: 'EnginePoolDataTooLong'
      msg: "The policy engine's pool data exceeds 512 bytes"
    },
    {
      code: 6155
      name: 'AdditionalPoolDataConflict'
      msg: 'The lane has a UID and a policy engine that provides pool data: use one'
    },
    {
      code: 6156
      name: 'ProviderRequiresLongPoolData'
      msg: 'A policy engine that provides pool data needs the long pool data format'
    },
    {
      code: 6157
      name: 'EnginePoolDataMissing'
      msg: 'The pool-data provider returned no data or no 0x01 marker (marker alone = empty data)'
    },
    {
      code: 6158
      name: 'EngineSwapTooManyAccounts'
      msg: 'This engine swap with detach exceeds 64 account locks: remove the engine, then set the new one (or the group owner uses skip_detach)'
    },
    {
      code: 6159
      name: 'HookCostExceedsBudget'
      msg: "The hook exceeds the key budget of its SECURITY source's send-budget mode (NARROW 9, WIDE 6), or sets an undefined flag"
    },
    {
      code: 6160
      name: 'WideSecuritySourceRequired'
      msg: 'A lane with more than four distinct named records on send needs a WIDE SECURITY source'
    },
    {
      code: 6161
      name: 'SendBudgetModeInUse'
      msg: 'A record serving wide lanes cannot return to NARROW (recount_wide_lanes repairs a drifted counter)'
    },
    {
      code: 6162
      name: 'InvalidRoleGrant'
      msg: "The role grant account is not this group's grant of this holder"
    },
    {
      code: 6163
      name: 'PolicyRemotePoolDuplicate'
      msg: 'The remote pool is already trusted by this record, inline or as an entry'
    },
    {
      code: 6164
      name: 'PolicyRemotePoolEntryNeedsLong'
      msg: "A remote pool entry needs the record's Long pool data format"
    },
    { code: 6165; name: 'RecordHasPoolEntries'; msg: 'The record still has remote pool entries' },
    {
      code: 6166
      name: 'InvalidPolicyRemotePoolEntry'
      msg: "The remote pool entry is not this record's entry of this address"
    },
    {
      code: 6167
      name: 'TooManyLanePayers'
      msg: "The member's lane payers exceed 256 distinct keys"
    },
    {
      code: 6168
      name: 'LaneCoolDownRunning'
      msg: "The lane's inline CCV cool-down is running: it cannot be detached until it ends"
    },
    {
      code: 6169
      name: 'StateSectionWrongGroup'
      msg: 'The State section belongs to another group'
    },
    {
      code: 6170
      name: 'RemoteTokenSourceInvalid'
      msg: 'Invalid remote-token source (a provider must be an executable program, not this pool nor a native or token program, with at most 2 statics; a named policy scope waits for b1)'
    },
    {
      code: 6171
      name: 'RemoteTokenProviderAccountMismatch'
      msg: "The remote-token provider's program or static accounts are not the configured ones"
    },
    {
      code: 6172
      name: 'RemoteTokenProviderAnswerInvalid'
      msg: "The remote-token provider's answer is missing, not its own, unmarked or not exactly one answer"
    },
    {
      code: 6173
      name: 'RemoteTokenUnavailable'
      msg: 'The remote-token provider has no usable token (empty, all zero or over 64 bytes)'
    },
    {
      code: 6174
      name: 'ProviderConfigMissing'
      msg: "The scope's ProviderConfig account is required here"
    },
    {
      code: 6175
      name: 'ProviderConfigMismatch'
      msg: "The ProviderConfig is not this group's and scope's"
    },
    {
      code: 6176
      name: 'ExternalBlocklistInvalid'
      msg: 'The external blocklist is not the one the hook commits to, or its program is not allowed'
    },
    {
      code: 6177
      name: 'ExternalBlocklistAnswerInvalid'
      msg: "The external blocklist's answer is missing, not its own, or not exactly one bitmap"
    },
    {
      code: 6178
      name: 'ScopedEngineRequired'
      msg: 'New policy engine attachments must use the scoped hook authority (writable_statics bit 6)'
    },
    {
      code: 6179
      name: 'UidFactoryInvalid'
      msg: 'Invalid UID factory (an executable program, not this pool nor a native or token program, at most 2 statics)'
    },
    {
      code: 6180
      name: 'UidFactoryAnswerInvalid'
      msg: "The UID factory's answer is missing, not its own, unmarked or not exactly one key"
    },
    {
      code: 6181
      name: 'UidNotFromFactory'
      msg: "The group's UID factory does not map this UID to the lane's mint"
    },
    {
      code: 6182
      name: 'UidNotVerified'
      msg: 'The group requires a UID verified by its current factory on this lane (prove_lane_uid)'
    },
    {
      code: 6183
      name: 'UidFactoryGenerationExhausted'
      msg: 'The UID factory generation cannot go past 255'
    },
    {
      code: 6184
      name: 'UnlinkLeavesLaneUnlimited'
      msg: 'Unlinking would leave the lane with a disabled rate limit: pass its own limits (explicit disabled configs to allow it)'
    },
    {
      code: 6185
      name: 'LaneRateLimitAlreadySynced'
      msg: "The lane's rate limits are already synced (stamped)"
    },
    {
      code: 6186
      name: 'ExitNoticeNoPause'
      msg: 'No pause of this group covers the mint: there is nothing to file an exit notice against'
    },
    { code: 6187; name: 'ExitNoticeNotMatured'; msg: 'The exit notice has not matured yet' },
    {
      code: 6188
      name: 'ExitNoticeExpired'
      msg: 'The exit notice has expired: close it and file a new one'
    },
    {
      code: 6189
      name: 'GroupRenounceBeforeCutover'
      msg: 'The group cannot renounce its ownership before its parity cutover'
    },
    { code: 6190; name: 'LeftSlotNotHeld'; msg: "The mint's slot is not a left slot" },
    {
      code: 6191
      name: 'LeftSlotReleaseTooEarly'
      msg: 'The left slot can be released only after the release delay'
    },
    {
      code: 6192
      name: 'LeftSlotProofIncomplete'
      msg: 'The proof does not cover every chain of the old group'
    },
    {
      code: 6193
      name: 'LeftSlotLaneStillLinked'
      msg: 'A lane of the mint is still linked to the old group'
    },
    {
      code: 6194
      name: 'CcvChangeNeedsNotice'
      msg: "This CCV change needs the group's notice: schedule it, or ask the group owner"
    },
    {
      code: 6195
      name: 'RecordHasSaturatedReleases'
      msg: 'The record recorded saturated releases: its lane count may have drifted'
    },
    {
      code: 6196
      name: 'ExitTokenStateMissing'
      msg: "An opt-out close of a lane the group still admits needs the mint's State"
    },
    {
      code: 6197
      name: 'TokenHasConfig'
      msg: 'The token is in a subset list of its current connection source: remove it there first (EVM TokenHasConfig)'
    },
    {
      code: 6198
      name: 'TokenNotInPolicy'
      msg: 'Only a member assigned to this connection policy can join its subset (EVM TokenNotInPolicy); bulk bitmap writes are refused on named records'
    },
    {
      code: 6199
      name: 'ReassignTooManyChains'
      msg: 'A member reassignment checks at most 48 chain records in one transaction'
    },
    {
      code: 6200
      name: 'LaneAssignmentStale'
      msg: "The lane does not follow its member's current policy assignment: resync it (assign_lane_policies with follow_member)"
    },
    { code: 6201; name: 'PolicyHasMembers'; msg: 'Members are still assigned to this policy' },
    {
      code: 6202
      name: 'MemberPolicyMissing'
      msg: 'A policy the leaving member is assigned was not passed (pass every assigned Policy after the members)'
    },
    {
      code: 6203
      name: 'GroupFenceRequired'
      msg: 'A group past 48 chains must be fenced first (group_fence: CreateSync, then Enable)'
    },
    {
      code: 6204
      name: 'GroupSyncMissing'
      msg: "The fenced group's GroupSync account is missing or not the group's"
    },
    {
      code: 6205
      name: 'GroupSyncPending'
      msg: "The chain record is not synced yet with its group's paged write"
    },
    {
      code: 6206
      name: 'GroupSyncInProgress'
      msg: 'No paged-write session slot is free for this target'
    },
    {
      code: 6207
      name: 'BindingFinishStarted'
      msg: "The binding's Finish has started: the target's records are frozen"
    },
    { code: 6208; name: 'GroupAlreadyFenced'; msg: 'The group is already fenced' },
    {
      code: 6209
      name: 'MintCcvCopyMissing'
      msg: "The lane reads its CCVs from the mint's State section, which is missing or unreadable"
    },
    {
      code: 6210
      name: 'MintCcvCopyWrongSource'
      msg: "The mint's CCV section was written for another SECURITY source than the lane's"
    },
    {
      code: 6211
      name: 'MintCcvMapFull'
      msg: "The mint's CCV section would hold more than 8 distinct CCV sets"
    },
    {
      code: 6212
      name: 'MintCcvLaneRecordMissing'
      msg: 'A lane moves to the mint CCV copy only with its own chain record passed'
    },
    {
      code: 6213
      name: 'MintCcvLaneCopyStale'
      msg: 'A lane leaves the mint CCV copy only when its own lane copy is current (sync it first)'
    },
    {
      code: 6214
      name: 'MintCcvBatchTooLarge'
      msg: 'The member batch would exceed the instruction heap: pass fewer members, lanes or records'
    },
    {
      code: 6215
      name: 'MemberRemoteChainNotListed'
      msg: "A removed chain is not listed in the member's remote tokens"
    },
    {
      code: 6216
      name: 'MintCcvSetCapExceeded'
      msg: 'The mint CCV copy would hold more than 9 sets'
    },
    {
      code: 6217
      name: 'MintCcvOwnerWalletReadOnly'
      msg: "The pool owner's wallet must be writable when a sync drops a mint CCV entry"
    },
    {
      code: 6218
      name: 'FeeClaimPending'
      msg: 'These fees are owed to a former group (FeeClaim): only the free part can be withdrawn'
    },
    {
      code: 6219
      name: 'FeeClaimOpen'
      msg: "The mint's fee vault holds a claim of another group: drain or release it first"
    },
    {
      code: 6220
      name: 'FeeClaimInvalid'
      msg: "The fee vault PDA holds data that is not this mint's FeeClaim"
    },
    { code: 6221; name: 'FeeClaimRecordMissing'; msg: 'No fee claim of this group at the account' },
    {
      code: 6222
      name: 'FeeVaultNotWritable'
      msg: 'The fee vault PDA must be writable: this leave records fees owed to the group'
    },
  ]
}

export const IDL: BaseTokenPoolGroups = {
  version: '2.1.0',
  name: 'base_token_pool',
  instructions: [],
  types: [
    {
      name: 'CCVConfig',
      type: {
        kind: 'struct',
        fields: [
          { name: 'thresholdAmount', type: 'u64' },
          { name: 'outboundCcvs', type: { vec: 'publicKey' } },
          { name: 'thresholdOutboundCcvs', type: { vec: 'publicKey' } },
          { name: 'inboundCcvs', type: { vec: 'publicKey' } },
          { name: 'thresholdInboundCcvs', type: { vec: 'publicKey' } },
        ],
      },
    },
    {
      name: 'CcvSet',
      type: {
        kind: 'struct',
        fields: [
          { name: 'outbound', type: { vec: 'publicKey' } },
          { name: 'inbound', type: { vec: 'publicKey' } },
          { name: 'epoch', type: 'u64' },
        ],
      },
    },
    {
      name: 'ChainConfigV2Ext',
      docs: [
        "The version-2 tail of a lane's `ChainConfigV2`: its group link and its own pool-data settings.",
        '',
        'The all-default value means "unlinked, no settings, no change from version 1". Writers store a version-1',
        'account (body only) whenever the tail is default, so standard lanes keep their exact layout.',
      ],
      type: {
        kind: 'struct',
        fields: [
          {
            name: 'group',
            docs: ['The `Group` account (not its `group_id`). Default = unlinked.'],
            type: 'publicKey',
          },
          {
            name: 'classSource',
            docs: [
              'One stored [`ClassSource`] byte per [`PolicyClass`], by [`PolicyClass::index`].',
            ],
            type: { array: ['u8', 4] },
          },
          {
            name: 'policySlots',
            docs: [
              'Named policy records this lane references, slots 0-3 (default key = empty slot); slots 4',
              'and 5 are in the revision-2 trailer ([`LaneExt2i::extra_policy_slots`]).',
            ],
            type: { array: ['publicKey', 4] },
          },
          { name: 'pausedOutbound', docs: ['Token × chain pause, per direction.'], type: 'bool' },
          { name: 'pausedInbound', type: 'bool' },
          {
            name: 'poolDataFormat',
            docs: [
              "The lane's own pool-data format, used when `CONNECTION` is inline (`set_lane_pool_data`).",
            ],
            type: { defined: 'PoolDataFormat' },
          },
          {
            name: 'ccvEpoch',
            docs: ["Epoch of the lane's CCV copy (reserved for scheduled CCV copies)."],
            type: 'u64',
          },
          {
            name: 'groupDriven',
            docs: [
              'The lane was created by `materialize_group_lanes` for a member of `group` (increment 2f):',
              "every transfer checks that the group's chain record still enables `member_index`. Carved",
              'from `reserved`, so lanes written before read as not group-driven.',
            ],
            type: 'bool',
          },
          {
            name: 'memberIndex',
            docs: [
              "The member's index in its group (`GroupMember.member_index`); meaningful when",
              '`group_driven`.',
            ],
            type: 'u32',
          },
          {
            name: 'extRevision',
            docs: [
              'Increment 2h, carved from `reserved`: 0 for every lane written before (the 2g rules, with',
              'RemotePool and DestOverhead following Connection and Fee), 1 once `migrate_lanes` (or a 2h',
              'link) wrote it. At revision 1 the trailing `inline_hook` follows `ccv_pending` (see',
              '[`ChainConfigV2ExtTrailer`]).',
            ],
            type: 'u8',
          },
          {
            name: 'typeSourceExt',
            docs: [
              'Revision 1: the stored [`ClassSource`] bytes of RemotePool and DestOverhead (by',
              '[`TYPE_SOURCE_EXT_REMOTE_POOL`], [`TYPE_SOURCE_EXT_DEST_OVERHEAD`]).',
            ],
            type: { array: ['u8', 2] },
          },
          {
            name: 'trustedPoolsSource',
            docs: [
              'Revision 1, meaningful while RemotePool is inline: the record whose pools the lane trusts',
              'besides its own (EVM `trustPolicyRemotePools`). 0 none, 1 the group record, `2..=5` named',
              'slot `n - 2`.',
            ],
            type: 'u8',
          },
          {
            name: 'ownPoolLegacy',
            docs: [
              "Revision 1: bit `i` = the lane's own pool `ChainConfig.remote.pool_addresses[i]` may send",
              'legacy pool data (EVM `allowLegacyPoolDataOnReceive`, default off).',
            ],
            type: 'u32',
          },
          {
            name: 'rateLimitProofSession',
            docs: [
              'The `set_rate_limit_decimals` session that last counted this lane (G2 binding proof).',
            ],
            type: 'u32',
          },
          {
            name: 'ownPoolCopied',
            docs: [
              "Revision 1: bit `i` = own pool `i` was copied from the lane's `CONNECTION` record by",
              '`migrate_lanes` (§3.5 case ii) rather than set by the lane. Unlink drops exactly these',
              'pools, so an unlinked lane trusts only the pools it had before the migration. A pool keeps',
              'its bit by address under later pool writes; a pool added by a write starts clear.',
            ],
            type: 'u32',
          },
          {
            name: 'ftfOverridePaidByLane',
            docs: [
              'Increment 2h group 2 (G1), carved from `reserved`: `materialize_group_lanes` created this',
              "group-driven lane's FTF override, paid by the lane's payer, so `close_group_lanes` refunds",
              "its rent to that payer (an override the token owner made before stays the token owner's).",
            ],
            type: 'bool',
          },
          {
            name: 'memberCounted',
            docs: [
              'Increment 2h group 3 (G6, M3), carved from `reserved`: this hand-linked lane is counted in',
              "its mint's `StateGroupTail.linked_lane_count` (set by `link_lanes`, `init_group_lanes` and",
              "`bind_group_member`; cleared by `unlink_lanes`). A bound member's uncounted lane fails closed.",
            ],
            type: 'bool',
          },
          {
            name: 'assignmentEpoch',
            docs: [
              'b1 (27 L4): the member assignment epoch the lane copied its slots under (0 = none).',
            ],
            type: 'u32',
          },
          {
            name: 'laneFlags',
            docs: [
              'Bit flags: [`LANE_FLAG_DRIVER`], [`LANE_FLAG_CCV_FROM_MINT`],',
              '[`LANE_FLAG_RATE_LIMIT_SYNCED`], [`LANE_FLAG_THIN_OVERRIDE`]; bits 3 and 5-7 are refused.',
            ],
            type: 'u8',
          },
          {
            name: 'inlineHookFlags',
            docs: [
              "P-H a12 (24 D4): flags of the lane's inline hook, as `SecurityPolicy.hook_flags`.",
            ],
            type: 'u8',
          },
          {
            name: 'uidFactoryGeneration',
            docs: [
              "P-H a17 (24 D2): the group's UID factory generation the lane's UID was proved at (0 = not",
              "verified). Verified iff equal to the group chain record's `uid_factory_generation`.",
            ],
            type: 'u8',
          },
          {
            name: 'memberTypes',
            docs: ["b1 (27 L-B2): bit `t` = policy type `t` follows the member's assignment."],
            type: 'u8',
          },
          {
            name: 'reserved',
            docs: ['Room for one later fixed-size byte.'],
            type: { array: ['u8', 1] },
          },
          {
            name: 'uid',
            docs: [
              'Factory UID, asserted by the lane owner: sent as additional pool data with the long format,',
              'and required of inbound pool data. A lane with a UID always uses the long format.',
            ],
            type: { option: { array: ['u8', 32] } },
          },
          {
            name: 'ccvPending',
            docs: ['Scheduled CCV copy (reserved).'],
            type: { option: { defined: 'PendingCcvSet' } },
          },
        ],
      },
    },
    {
      name: 'ChainConfigV2ExtTrailer',
      docs: [
        'What follows a revision-1 [`ChainConfigV2Ext`] in the account: kept out of the',
        '`ChainConfigV2Ext` Borsh type so that decoders of the fixed tail (which ignore trailing bytes)',
        'keep working on every revision. Decoded only when `ext_revision >= 1`.',
      ],
      type: {
        kind: 'struct',
        fields: [
          {
            name: 'inlineHook',
            docs: ["The hooks of the lane's inline SECURITY (G3); `None` = no hooks."],
            type: { option: { defined: 'HookConfig' } },
          },
        ],
      },
    },
    {
      name: 'ConnectionPolicy',
      docs: ['`CONNECTION` class of a policy record.'],
      type: {
        kind: 'struct',
        fields: [
          {
            name: 'remotePools',
            docs: [
              "Remote pools every lane on this record trusts, on top of the lane's own list (see",
              '`pool_data::validate_source_pool_data`).',
            ],
            type: { vec: { defined: 'PolicyRemotePool' } },
          },
          { name: 'poolDataFormat', type: { defined: 'PoolDataFormat' } },
          {
            name: 'allowedFinalityConfig',
            docs: [
              'Allowed finality for outbound transfers, as `ChainConfigV2.allowed_finality_config`.',
            ],
            type: { defined: 'FinalityConfig' },
          },
        ],
      },
    },
    {
      name: 'ConnectionTypeSection',
      docs: ['[`PolicySection::ConnectionType`].'],
      type: {
        kind: 'struct',
        fields: [{ name: 'allowedFinalityConfig', type: { defined: 'FinalityConfig' } }],
      },
    },
    {
      name: 'DestOverheadSection',
      docs: ['[`PolicySection::DestOverhead`].'],
      type: {
        kind: 'struct',
        fields: [
          { name: 'destGasOverhead', type: 'u32' },
          { name: 'destBytesOverhead', type: 'u32' },
        ],
      },
    },
    {
      name: 'FeeClaimEntry',
      docs: ["One fee token's owed amount in a `FeeClaim` (design 60 §6.1)."],
      type: {
        kind: 'struct',
        fields: [
          { name: 'feeMint', type: 'publicKey' },
          { name: 'owed', type: 'u64' },
        ],
      },
    },
    {
      name: 'FeeClaimReleaseKind',
      docs: ['Why a `FeeClaim` ended.'],
      type: {
        kind: 'enum',
        variants: [
          { name: 'Drained' },
          { name: 'Collector' },
          { name: 'Folded' },
          { name: 'Replaced' },
          { name: 'Abandoned' },
        ],
      },
    },
    {
      name: 'FeePolicy',
      docs: ['`FEE` class of a policy record (EVM fee and dest-overhead policies).'],
      type: {
        kind: 'struct',
        fields: [{ name: 'tokenTransferFeeConfig', type: { defined: 'TokenTransferFeeConfig' } }],
      },
    },
    {
      name: 'FeeTypeSection',
      docs: ['[`PolicySection::FeeType`].'],
      type: {
        kind: 'struct',
        fields: [
          { name: 'finalityFee', type: 'u32' },
          { name: 'fastFinalityFee', type: 'u32' },
          { name: 'finalityBpsFee', type: 'u16' },
          { name: 'fastFinalityBpsFee', type: 'u16' },
          { name: 'isEnabled', type: 'bool' },
        ],
      },
    },
    {
      name: 'FeeUnsweptReason',
      docs: ['Why a leave left a fee balance in the vault (`MemberFeesUnswept.reason`).'],
      type: {
        kind: 'enum',
        variants: [
          { name: 'VaultFrozen' },
          { name: 'RecipientFrozen' },
          { name: 'RecipientRequiresMemo' },
          { name: 'MintPaused' },
          { name: 'MintTransferHook' },
        ],
      },
    },
    {
      name: 'FinalityConfig',
      docs: [
        'Per-message finality configuration. Wire-format: 4 bytes big-endian (flags || block_depth).',
        "Mirrors the `bytes4` Finality type in chainlink-ccv's `protocol/finality.go`.",
        '',
        'Layout (MSB first):',
        'flags[15:1]  — reserved',
        'flags[0]     — S: wait for `safe` head instead of full finality',
        'block_depth  — number of block confirmations required (0 = full finality / safe, per flags)',
      ],
      type: {
        kind: 'struct',
        fields: [
          { name: 'flags', type: 'u16' },
          { name: 'blockDepth', type: 'u16' },
        ],
      },
    },
    {
      name: 'GroupExitEventKind',
      docs: ['What a [`GroupExitEvent`] reports.'],
      type: {
        kind: 'enum',
        variants: [
          { name: 'NoticeFiled' },
          { name: 'NoticeClosed' },
          { name: 'NoticeExpiredClosed' },
          { name: 'PausedExitUnlink' },
          { name: 'PausedExitOptOutClose' },
          { name: 'PausedExitLeave' },
          { name: 'LeftSlotReleased' },
        ],
      },
    },
    {
      name: 'GroupLaneMode',
      docs: [
        "How a group's chain record opens lanes for the group's members (EVM `ConnectionPolicyStore`",
        'connection record with `onlySubsetTokens`).',
      ],
      type: {
        kind: 'enum',
        variants: [{ name: 'Off' }, { name: 'AllMembers' }, { name: 'Subset' }],
      },
    },
    {
      name: 'GroupRole',
      docs: [
        'The EVM `PoolConfigManager` roles (`PoolConfigManager.sol:39-66`), same names and meanings. The',
        'group owner is `DEFAULT_ADMIN_ROLE`: it grants and revokes these, but holds none of them unless',
        'it grants itself one. Stored order (the discriminant) is the index into [`GroupRoleTable`].',
      ],
      type: {
        kind: 'enum',
        variants: [
          { name: 'Config' },
          { name: 'Policy' },
          { name: 'Connection' },
          { name: 'RemotePool' },
          { name: 'RateLimit' },
          { name: 'Fee' },
          { name: 'DestOverhead' },
          { name: 'Security' },
          { name: 'TokenManager' },
          { name: 'Pauser' },
          { name: 'Unpauser' },
          { name: 'FeeCollector' },
        ],
      },
    },
    {
      name: 'HookConfig',
      docs: ['Group hooks (EVM `MultiTokenPoolHooks`, `MultiTokenPoolHooksExternalBlocklist`).'],
      type: {
        kind: 'struct',
        fields: [
          { name: 'allowlist', type: { option: 'publicKey' } },
          { name: 'blocklist', type: { option: 'publicKey' } },
          { name: 'policyEngine', type: { option: { defined: 'PolicyEngineConfig' } } },
        ],
      },
    },
    {
      name: 'LaneExt2i',
      docs: [
        'The revision-2 lane trailer (increment 2i, design 26 §3, §8.5): after the revision-1',
        '`inline_hook`. Only role-gated writers read it; a writer that needs one of its fields moves the',
        'lane to revision 2 (`LaneConfigV2::store` grows the account by [`LaneExt2i::LEN`], the writer',
        'pays). Readers of a revision-0 or -1 lane see the default.',
      ],
      type: {
        kind: 'struct',
        fields: [
          {
            name: 'extraPolicySlots',
            docs: ['Named slots 4 and 5 (source bytes 6 and 7, a15).'],
            type: { array: ['publicKey', 2] },
          },
          {
            name: 'ccvInlineLockedUntil',
            docs: [
              'P-G a4 (23 L3): until this time a non-owner cannot move SECURITY back from inline to a',
              'record. 0 = no lock. The only 2i lane field that survives unlink.',
            ],
            type: 'i64',
          },
          { name: 'reserved', type: { array: ['u8', 24] } },
        ],
      },
    },
    {
      name: 'LaneMigrationCase',
      docs: ["The case of `migrate_lanes`' conversion of one lane (§3.5)."],
      type: {
        kind: 'enum',
        variants: [
          { name: 'InlineConnection' },
          { name: 'RecordWithCopiedPools' },
          { name: 'RecordUnchanged' },
        ],
      },
    },
    {
      name: 'LegacyGroupRoles',
      docs: [
        'The 2a-2f group roles: one key each, set together by the owner. Kept in `Group.legacy_roles`',
        'only as the input of `migrate_group` (increment 2g), which maps them onto [`GroupRoleTable`]',
        'and clears them; nothing reads them after that. `Pubkey::default()` leaves a role unassigned.',
      ],
      type: {
        kind: 'struct',
        fields: [
          { name: 'policyAdmin', type: 'publicKey' },
          { name: 'connectionAdmin', type: 'publicKey' },
          { name: 'feeAdmin', type: 'publicKey' },
          { name: 'rateLimitAdmin', type: 'publicKey' },
          { name: 'securityAdmin', type: 'publicKey' },
          { name: 'pauser', type: 'publicKey' },
          { name: 'unpauser', type: 'publicKey' },
        ],
      },
    },
    {
      name: 'MemberRemoteToken',
      docs: [
        "A member token's remote token on the chains it lists, from which its group-driven lanes are",
        'created. One entry can cover several chains where the token has the same address and decimals',
        '(for example CREATE2 deployments on EVM chains), but every chain is named by the token owner: a',
        'chain the member does not list gets no group-driven lane (review 2f S2).',
      ],
      type: {
        kind: 'struct',
        fields: [
          { name: 'remoteChainSelectors', type: { vec: 'u64' } },
          {
            name: 'token',
            docs: ['Exact bytes, in the encoding the remote pool uses for source tokens.'],
            type: { defined: 'RemoteAddress' },
          },
          { name: 'decimals', type: 'u8' },
        ],
      },
    },
    {
      name: 'MessageDirection',
      docs: ['Direction of a cross-chain message, used for CCV requirements.'],
      type: { kind: 'enum', variants: [{ name: 'Outbound' }, { name: 'Inbound' }] },
    },
    {
      name: 'PendingCcvSet',
      type: {
        kind: 'struct',
        fields: [
          { name: 'outbound', type: { vec: 'publicKey' } },
          { name: 'inbound', type: { vec: 'publicKey' } },
          { name: 'epoch', type: 'u64' },
          {
            name: 'activatesAt',
            docs: ['Unix timestamp from which this set replaces the current one.'],
            type: 'i64',
          },
        ],
      },
    },
    {
      name: 'PolicyEngineConfig',
      type: {
        kind: 'struct',
        fields: [
          { name: 'program', type: 'publicKey' },
          { name: 'staticAccounts', type: { vec: 'publicKey' } },
          {
            name: 'writableStatics',
            docs: [
              'Bit i (i < 4): `static_accounts[i]` is passed writable, and must be owned by `program` (the',
              "engine's own state, so stateful policies such as volume limits are possible). Bit 7:",
              '[`ENGINE_PROVIDES_POOL_DATA`].',
            ],
            type: 'u8',
          },
          { name: 'onSend', type: 'bool' },
          { name: 'onReceive', type: 'bool' },
        ],
      },
    },
    {
      name: 'PolicyRemotePool',
      docs: ['A remote pool a policy record trusts (EVM remote pool policy entry).'],
      type: {
        kind: 'struct',
        fields: [
          {
            name: 'address',
            docs: ['Stored as the OffRamp delivers it.'],
            type: { defined: 'RemoteAddress' },
          },
          {
            name: 'allowLegacyPoolData',
            docs: [
              "Accept legacy (empty or 32-byte) pool data from this pool, as EVM's per-pool",
              '`allowLegacyPoolDataOnReceive`. Default `false`: legacy data names no source token, so it',
              'cannot tell which token a shared pool burned or locked (MultiTokenPool finding F3).',
              'Ignored for lanes that send the long format or have a UID: they never accept legacy data.',
            ],
            type: 'bool',
          },
        ],
      },
    },
    {
      name: 'PolicySection',
      docs: [
        "One policy type's fields, as an instruction argument. The Borsh index is stable: 0 and 1 are",
        'the 2a-2g class sections, retired in 2h (`PolicySectionRetired`, Q7) and kept only so that',
        'their index never takes a new meaning; 4-7 are the per-type sections.',
      ],
      type: {
        kind: 'enum',
        variants: [
          { name: 'Connection', fields: [{ defined: 'ConnectionPolicy' }] },
          { name: 'Fee', fields: [{ defined: 'FeePolicy' }] },
          { name: 'RateLimit', fields: [{ defined: 'RateLimitPolicy' }] },
          { name: 'Security', fields: [{ defined: 'SecurityPolicy' }] },
          { name: 'ConnectionType', fields: [{ defined: 'ConnectionTypeSection' }] },
          { name: 'RemotePool', fields: [{ defined: 'RemotePoolSection' }] },
          { name: 'FeeType', fields: [{ defined: 'FeeTypeSection' }] },
          { name: 'DestOverhead', fields: [{ defined: 'DestOverheadSection' }] },
        ],
      },
    },
    {
      name: 'PolicyType',
      docs: [
        'The six EVM policy types (increment 2h, G10), each assignable on its own. Storage does not',
        'move: the types are field views of [`PolicySections`] (see [`PolicyType::class`]). The index is',
        'the bit in `classes` and `inherits_default` masks; bits 0-3 are the [`PolicyClass`] bits.',
      ],
      type: {
        kind: 'enum',
        variants: [
          { name: 'Connection' },
          { name: 'Fee' },
          { name: 'RateLimit' },
          { name: 'Security' },
          { name: 'RemotePool' },
          { name: 'DestOverhead' },
        ],
      },
    },
    { name: 'PoolChainConfigOverrideType', type: { kind: 'enum', variants: [{ name: 'FTF' }] } },
    {
      name: 'PoolDataFormat',
      docs: ['The remote pool data a lane emits on send.'],
      type: { kind: 'enum', variants: [{ name: 'Legacy32' }, { name: 'Long' }] },
    },
    {
      name: 'RateLimitConfig',
      type: {
        kind: 'struct',
        fields: [
          { name: 'enabled', type: 'bool' },
          { name: 'capacity', type: 'u64' },
          { name: 'rate', type: 'u64' },
        ],
      },
    },
    {
      name: 'RateLimitPolicy',
      docs: [
        '`RATE_LIMIT` class of a policy record (EVM rate-limit policy). The buckets stay per lane.',
      ],
      type: {
        kind: 'struct',
        fields: [
          { name: 'inbound', type: { defined: 'RateLimitConfig' } },
          { name: 'outbound', type: { defined: 'RateLimitConfig' } },
          {
            name: 'ftfInbound',
            docs: ["Faster-than-finality buckets (the lane's FTF `ChainConfigOverride`)."],
            type: { defined: 'RateLimitConfig' },
          },
          { name: 'ftfOutbound', type: { defined: 'RateLimitConfig' } },
        ],
      },
    },
    {
      name: 'RemoteAddress',
      type: { kind: 'struct', fields: [{ name: 'address', type: 'bytes' }] },
    },
    {
      name: 'RemotePoolSection',
      docs: ['[`PolicySection::RemotePool`].'],
      type: {
        kind: 'struct',
        fields: [
          { name: 'remotePools', type: { vec: { defined: 'RemoteAddress' } } },
          { name: 'poolDataFormat', type: { defined: 'PoolDataFormat' } },
        ],
      },
    },
    {
      name: 'RemoteTokenProviderConfig',
      docs: ['EVM `IRemoteTokenAddressProvider`, called by CPI (P-H owns the call).'],
      type: {
        kind: 'struct',
        fields: [
          { name: 'program', type: 'publicKey' },
          { name: 'staticAccounts', type: { vec: 'publicKey' } },
          { name: 'perMintEntry', type: 'bool' },
        ],
      },
    },
    {
      name: 'RemoteTokenSource',
      docs: [
        "Where a policy scope's group-driven lanes take their remote token (tags 0-2, 24 D1).",
      ],
      type: {
        kind: 'enum',
        variants: [
          { name: 'MemberList' },
          { name: 'MemberUniform' },
          { name: 'Provider', fields: [{ defined: 'RemoteTokenProviderConfig' }] },
        ],
      },
    },
    {
      name: 'RemoteTokenStep',
      docs: ["How a lane's remote token was found (`LaneRemoteTokenResolved.step`)."],
      type: {
        kind: 'enum',
        variants: [{ name: 'Explicit' }, { name: 'Uniform' }, { name: 'Provider' }],
      },
    },
    {
      name: 'SecurityPolicy',
      docs: [
        '`SECURITY` class of a policy record: the CCVs its lanes require (EVM security policy), changed',
        "only through a schedule (`schedule_group_ccvs`, or the owner's `activate_group_ccvs_now`), never",
        'through the generic section writers, which accept only the default section. Hooks are reserved.',
      ],
      type: {
        kind: 'struct',
        fields: [
          { name: 'current', type: { defined: 'CcvSet' } },
          { name: 'pending', type: { option: { defined: 'PendingCcvSet' } } },
          {
            name: 'hookFlags',
            docs: [
              'Increment 2i (P-H a12, design 26 §8.13): flags of `hook` ([`HOOK_FLAG_EXTERNAL_BLOCKLIST`],',
              '[`HOOK_FLAG_EXTERNAL_ENTRIES`], [`HOOK_FLAG_EXTERNAL_RAW_ENTRY`]). The byte was',
              '`reserved_ccv_mode`, always 0 before 2i: 0 = the 2h in-program hooks. Kept adjacent to',
              '`hook` so section splices carry it.',
            ],
            type: 'u8',
          },
          { name: 'allowDroppingDefaultCcvs', type: 'bool' },
          { name: 'hook', type: { option: { defined: 'HookConfig' } } },
        ],
      },
    },
    {
      name: 'SubsetBitmapWrite',
      docs: ['A raw overwrite of a subset bitmap from `byte_offset` (bulk changes).'],
      type: {
        kind: 'struct',
        fields: [
          { name: 'byteOffset', type: 'u32' },
          { name: 'bytes', type: 'bytes' },
        ],
      },
    },
    {
      name: 'TokenTransferFeeConfig',
      type: {
        kind: 'struct',
        fields: [
          { name: 'destGasOverhead', type: 'u32' },
          { name: 'destBytesOverhead', type: 'u32' },
          { name: 'finalityFee', type: 'u32' },
          { name: 'fastFinalityFee', type: 'u32' },
          { name: 'finalityBpsFee', type: 'u16' },
          { name: 'fastFinalityBpsFee', type: 'u16' },
          { name: 'isEnabled', type: 'bool' },
        ],
      },
    },
    {
      name: 'UidFactoryConfig',
      docs: ["A group's UID factory (a17)."],
      type: {
        kind: 'struct',
        fields: [
          { name: 'program', type: 'publicKey' },
          { name: 'statics', type: { vec: 'publicKey' } },
          { name: 'perUidEntry', type: 'bool' },
        ],
      },
    },
    {
      name: 'UniformUpdate',
      docs: [
        "The uniform entry's change in `update_member_remote_tokens` (applied after `remove` and `set`).",
      ],
      type: {
        kind: 'enum',
        variants: [
          { name: 'Keep' },
          {
            name: 'Set',
            fields: [
              { name: 'token', type: { defined: 'RemoteAddress' } },
              { name: 'decimals', type: 'u8' },
            ],
          },
          { name: 'Clear' },
        ],
      },
    },
  ],
  events: [
    {
      name: 'Burned',
      fields: [
        { name: 'sender', type: 'publicKey', index: false },
        { name: 'amount', type: 'u64', index: false },
        { name: 'mint', type: 'publicKey', index: false },
      ],
    },
    {
      name: 'ConfigChanged',
      fields: [{ name: 'config', type: { defined: 'RateLimitConfig' }, index: false }],
    },
    {
      name: 'ConfigV2Updated',
      fields: [
        { name: 'remoteChainSelector', type: 'u64', index: false },
        { name: 'mint', type: 'publicKey', index: false },
        { name: 'ccv', type: { defined: 'CCVConfig' }, index: false },
        { name: 'allowedFinality', type: { defined: 'FinalityConfig' }, index: false },
        { name: 'tokenTransferFee', type: { defined: 'TokenTransferFeeConfig' }, index: false },
      ],
    },
    {
      name: 'ExternalBlocklistSet',
      fields: [
        { name: 'group', type: 'publicKey', index: false },
        { name: 'remoteChainSelector', type: { option: 'u64' }, index: false },
        { name: 'policy', type: { option: 'publicKey' }, index: false },
        { name: 'mint', type: { option: 'publicKey' }, index: false },
        {
          name: 'blocklist',
          docs: ['The `ExternalBlocklist` commitment, or none.'],
          type: { option: 'publicKey' },
          index: false,
        },
        {
          name: 'program',
          docs: ["The external list's program and list (default keys when not external)."],
          type: 'publicKey',
          index: false,
        },
        { name: 'list', type: 'publicKey', index: false },
        { name: 'flags', type: 'u8', index: false },
      ],
    },
    {
      name: 'FastFinalityInboundRateLimitConsumed',
      fields: [
        { name: 'group', type: 'publicKey', index: false },
        { name: 'mint', type: 'publicKey', index: false },
        { name: 'remoteChainSelector', type: 'u64', index: false },
        { name: 'amount', type: 'u64', index: false },
      ],
    },
    {
      name: 'FastFinalityOutboundRateLimitConsumed',
      fields: [
        { name: 'group', type: 'publicKey', index: false },
        { name: 'mint', type: 'publicKey', index: false },
        { name: 'remoteChainSelector', type: 'u64', index: false },
        { name: 'amount', type: 'u64', index: false },
      ],
    },
    {
      name: 'FeeClaimRecorded',
      fields: [
        { name: 'group', type: 'publicKey', index: false },
        { name: 'mint', type: 'publicKey', index: false },
        { name: 'leftAt', type: 'i64', index: false },
        { name: 'entries', type: { vec: { defined: 'FeeClaimEntry' } }, index: false },
      ],
    },
    {
      name: 'FeeClaimReleased',
      fields: [
        { name: 'kind', type: { defined: 'FeeClaimReleaseKind' }, index: false },
        { name: 'group', type: 'publicKey', index: false },
        { name: 'mint', type: 'publicKey', index: false },
        { name: 'entries', type: { vec: { defined: 'FeeClaimEntry' } }, index: false },
      ],
    },
    {
      name: 'FeeClaimSwept',
      fields: [
        { name: 'group', type: 'publicKey', index: false },
        { name: 'mint', type: 'publicKey', index: false },
        { name: 'feeTokenMint', type: 'publicKey', index: false },
        { name: 'amount', type: 'u64', index: false },
        { name: 'recipient', type: 'publicKey', index: false },
        { name: 'toEscrow', type: 'bool', index: false },
        { name: 'owedLeft', type: 'u64', index: false },
      ],
    },
    {
      name: 'GlobalConfigUpdated',
      fields: [
        { name: 'selfServedAllowed', type: 'bool', index: false },
        { name: 'router', type: 'publicKey', index: false },
        { name: 'rmnRemote', type: 'publicKey', index: false },
      ],
    },
    {
      name: 'GroupAdminDelayChangeScheduled',
      fields: [
        { name: 'group', type: 'publicKey', index: false },
        { name: 'newDelay', type: 'u64', index: false },
        { name: 'effectAt', type: 'i64', index: false },
        { name: 'cancelled', type: 'bool', index: false },
      ],
    },
    {
      name: 'GroupCcvsScheduled',
      fields: [
        { name: 'group', type: 'publicKey', index: false },
        { name: 'remoteChainSelector', type: { option: 'u64' }, index: false },
        { name: 'previousOutbound', type: { vec: 'publicKey' }, index: false },
        { name: 'previousInbound', type: { vec: 'publicKey' }, index: false },
        { name: 'outbound', type: { vec: 'publicKey' }, index: false },
        { name: 'inbound', type: { vec: 'publicKey' }, index: false },
        { name: 'epoch', type: 'u64', index: false },
        { name: 'activatesAt', type: 'i64', index: false },
        { name: 'emergency', type: 'bool', index: false },
        { name: 'defaultsMarkerPresent', type: 'bool', index: false },
        {
          name: 'replacedEpoch',
          docs: [
            'The pending set this one replaced before it activated, if any: lanes that synced it switch',
            'to it at `replaced_activates_at` and fail closed until resynced.',
          ],
          type: { option: 'u64' },
          index: false,
        },
        { name: 'replacedActivatesAt', type: { option: 'i64' }, index: false },
        {
          name: 'policy',
          docs: ["The named policy written; `None`: the group's own."],
          type: { option: 'publicKey' },
          index: false,
        },
      ],
    },
    {
      name: 'GroupChainAdded',
      fields: [
        { name: 'group', type: 'publicKey', index: false },
        { name: 'remoteChainSelector', type: 'u64', index: false },
      ],
    },
    {
      name: 'GroupChainLanesSet',
      fields: [
        { name: 'group', type: 'publicKey', index: false },
        { name: 'remoteChainSelector', type: 'u64', index: false },
        { name: 'previousMode', type: { defined: 'GroupLaneMode' }, index: false },
        { name: 'mode', type: { defined: 'GroupLaneMode' }, index: false },
        { name: 'drivenLanesPaused', type: 'bool', index: false },
        { name: 'bitmapWrite', type: { option: { defined: 'SubsetBitmapWrite' } }, index: false },
        { name: 'removed', type: { vec: 'u32' }, index: false },
        { name: 'added', type: { vec: 'u32' }, index: false },
      ],
    },
    {
      name: 'GroupChainPauseSet',
      fields: [
        { name: 'group', type: 'publicKey', index: false },
        { name: 'remoteChainSelector', type: 'u64', index: false },
        { name: 'pausedOutbound', type: 'bool', index: false },
        { name: 'pausedInbound', type: 'bool', index: false },
      ],
    },
    {
      name: 'GroupChainRemoved',
      fields: [
        { name: 'group', type: 'publicKey', index: false },
        { name: 'remoteChainSelector', type: 'u64', index: false },
      ],
    },
    {
      name: 'GroupCreated',
      fields: [
        { name: 'group', type: 'publicKey', index: false },
        { name: 'groupId', type: 'publicKey', index: false },
        { name: 'owner', type: 'publicKey', index: false },
        { name: 'maxBpsFee', type: 'u16', index: false },
        { name: 'openMembership', type: 'bool', index: false },
      ],
    },
    {
      name: 'GroupExitEvent',
      fields: [
        { name: 'kind', type: { defined: 'GroupExitEventKind' }, index: false },
        { name: 'group', type: 'publicKey', index: false },
        { name: 'mint', type: 'publicKey', index: false },
        { name: 'remoteChainSelector', type: { option: 'u64' }, index: false },
        { name: 'at', type: 'i64', index: false },
      ],
    },
    {
      name: 'GroupFeeRecipientSet',
      fields: [
        { name: 'group', type: 'publicKey', index: false },
        { name: 'feeRecipient', type: 'publicKey', index: false },
        { name: 'sender', type: 'publicKey', index: false },
      ],
    },
    {
      name: 'GroupFeeTokensSet',
      fields: [
        { name: 'group', type: 'publicKey', index: false },
        { name: 'feeTokens', type: { vec: 'publicKey' }, index: false },
      ],
    },
    {
      name: 'GroupFenceEnabled',
      fields: [
        { name: 'group', type: 'publicKey', index: false },
        { name: 'chains', type: 'u16', index: false },
      ],
    },
    {
      name: 'GroupLaneClosed',
      fields: [
        { name: 'group', type: 'publicKey', index: false },
        { name: 'mint', type: 'publicKey', index: false },
        { name: 'remoteChainSelector', type: 'u64', index: false },
        { name: 'memberIndex', type: 'u32', index: false },
        {
          name: 'refundedTo',
          docs: [
            "Received the lane's rent: its payer, or the chain record when the payer cannot be credited",
            "any more (the record's rent returns to the group owner with `remove_group_chain`).",
          ],
          type: 'publicKey',
          index: false,
        },
        {
          name: 'byGroupRole',
          docs: [
            'Increment 2h (G11): a `CONFIG`, `TOKEN_MANAGER` or `CONNECTION` holder closed a lane the',
            "group still admits (EVM removal of the token's records).",
          ],
          type: 'bool',
          index: false,
        },
      ],
    },
    {
      name: 'GroupLaneMaterialized',
      fields: [
        { name: 'group', type: 'publicKey', index: false },
        { name: 'mint', type: 'publicKey', index: false },
        { name: 'remoteChainSelector', type: 'u64', index: false },
        { name: 'memberIndex', type: 'u32', index: false },
        { name: 'remoteToken', type: { defined: 'RemoteAddress' }, index: false },
        { name: 'remoteDecimals', type: 'u8', index: false },
        { name: 'payer', type: 'publicKey', index: false },
      ],
    },
    {
      name: 'GroupMemberBound',
      fields: [
        { name: 'group', type: 'publicKey', index: false },
        { name: 'mint', type: 'publicKey', index: false },
        { name: 'memberIndex', type: 'u32', index: false },
        { name: 'lanesCounted', type: 'u32', index: false },
      ],
    },
    {
      name: 'GroupMemberJoined',
      fields: [
        { name: 'group', type: 'publicKey', index: false },
        { name: 'mint', type: 'publicKey', index: false },
        { name: 'memberIndex', type: 'u32', index: false },
        { name: 'rentReceiver', type: 'publicKey', index: false },
        { name: 'remoteTokens', type: { vec: { defined: 'MemberRemoteToken' } }, index: false },
      ],
    },
    {
      name: 'GroupMemberLeft',
      fields: [
        { name: 'group', type: 'publicKey', index: false },
        { name: 'mint', type: 'publicKey', index: false },
        { name: 'memberIndex', type: 'u32', index: false },
        { name: 'byTokenOwner', type: 'bool', index: false },
      ],
    },
    {
      name: 'GroupMemberRemoteTokensSet',
      fields: [
        { name: 'group', type: 'publicKey', index: false },
        { name: 'mint', type: 'publicKey', index: false },
        { name: 'rentReceiver', type: 'publicKey', index: false },
        { name: 'remoteTokens', type: { vec: { defined: 'MemberRemoteToken' } }, index: false },
      ],
    },
    {
      name: 'GroupMemberRemoteTokensUpdated',
      fields: [
        { name: 'group', type: 'publicKey', index: false },
        { name: 'mint', type: 'publicKey', index: false },
        { name: 'removed', type: { vec: 'u64' }, index: false },
        { name: 'set', type: { vec: { defined: 'MemberRemoteToken' } }, index: false },
        {
          name: 'rentReceiver',
          docs: ["The member's rent receiver after the update (as `GroupMemberRemoteTokensSet`)."],
          type: 'publicKey',
          index: false,
        },
        { name: 'uniform', type: { defined: 'UniformUpdate' }, index: false },
        {
          name: 'chainCount',
          docs: [
            'After the update: listed chains (explicit and excluded), entries (every kind) and the',
            "member account's length. A replay that disagrees has missed an event; re-read the account.",
          ],
          type: 'u16',
          index: false,
        },
        { name: 'entryCount', type: 'u16', index: false },
        { name: 'dataLen', type: 'u32', index: false },
      ],
    },
    {
      name: 'GroupMigrated',
      fields: [
        { name: 'group', type: 'publicKey', index: false },
        { name: 'owner', type: 'publicKey', index: false },
        {
          name: 'legacyRoles',
          docs: ['The 2f roles a version-1 group carried (all default from a version-2 group).'],
          type: { defined: 'LegacyGroupRoles' },
          index: false,
        },
        {
          name: 'fromVersion',
          docs: ['Increment 2h: the version read (1 or 2) and the version written (3).'],
          type: 'u8',
          index: false,
        },
        { name: 'toVersion', type: 'u8', index: false },
      ],
    },
    {
      name: 'GroupOwnershipTransferCanceled',
      fields: [{ name: 'group', type: 'publicKey', index: false }],
    },
    {
      name: 'GroupOwnershipTransferRequested',
      fields: [
        { name: 'group', type: 'publicKey', index: false },
        { name: 'owner', type: 'publicKey', index: false },
        {
          name: 'proposedOwner',
          docs: [
            '`Pubkey::default()`: a renounce, completed by the owner (`renounce_group_ownership`).',
          ],
          type: 'publicKey',
          index: false,
        },
        {
          name: 'acceptAfter',
          docs: [
            'When it can be accepted (now + the admin delay; OpenZeppelin `DefaultAdminTransferScheduled`).',
          ],
          type: 'i64',
          index: false,
        },
      ],
    },
    {
      name: 'GroupOwnershipTransferred',
      fields: [
        { name: 'group', type: 'publicKey', index: false },
        { name: 'previousOwner', type: 'publicKey', index: false },
        { name: 'newOwner', type: 'publicKey', index: false },
      ],
    },
    {
      name: 'GroupPauseSet',
      fields: [
        { name: 'group', type: 'publicKey', index: false },
        { name: 'paused', type: 'bool', index: false },
      ],
    },
    {
      name: 'GroupPolicySectionSet',
      fields: [
        { name: 'group', type: 'publicKey', index: false },
        {
          name: 'policy',
          docs: ["The named policy written; `None`: the group's own default or chain record."],
          type: { option: 'publicKey' },
          index: false,
        },
        { name: 'remoteChainSelector', type: { option: 'u64' }, index: false },
        { name: 'inheritsDefault', type: 'bool', index: false },
        {
          name: 'section',
          docs: [
            "The section as written (the previous value is the previous event's; review 2d N9).",
          ],
          type: { defined: 'PolicySection' },
          index: false,
        },
      ],
    },
    {
      name: 'GroupRoleGrantUpdated',
      fields: [
        { name: 'group', type: 'publicKey', index: false },
        { name: 'holder', type: 'publicKey', index: false },
        {
          name: 'roles',
          docs: ["The grant's role mask after the write (0 = closed)."],
          type: 'u16',
          index: false,
        },
      ],
    },
    {
      name: 'GroupRoleGranted',
      fields: [
        { name: 'group', type: 'publicKey', index: false },
        { name: 'role', type: { defined: 'GroupRole' }, index: false },
        { name: 'account', type: 'publicKey', index: false },
        { name: 'sender', type: 'publicKey', index: false },
      ],
    },
    {
      name: 'GroupRoleRevoked',
      fields: [
        { name: 'group', type: 'publicKey', index: false },
        { name: 'role', type: { defined: 'GroupRole' }, index: false },
        { name: 'account', type: 'publicKey', index: false },
        { name: 'sender', type: 'publicKey', index: false },
      ],
    },
    {
      name: 'GroupSecurityReset',
      fields: [
        { name: 'group', type: 'publicKey', index: false },
        { name: 'remoteChainSelector', type: { option: 'u64' }, index: false },
        { name: 'clearedAllowDroppingDefaultCcvs', type: 'bool', index: false },
        { name: 'cancelledEpoch', type: { option: 'u64' }, index: false },
        { name: 'cancelledActivatesAt', type: { option: 'i64' }, index: false },
        {
          name: 'policy',
          docs: ["The named policy reset; `None`: the group's own records."],
          type: { option: 'publicKey' },
          index: false,
        },
      ],
    },
    {
      name: 'GroupSecuritySettingsSet',
      fields: [
        { name: 'group', type: 'publicKey', index: false },
        { name: 'remoteChainSelector', type: { option: 'u64' }, index: false },
        { name: 'allowDroppingDefaultCcvs', type: 'bool', index: false },
        { name: 'policy', type: { option: 'publicKey' }, index: false },
      ],
    },
    {
      name: 'GroupSettingsUpdated',
      fields: [
        { name: 'group', type: 'publicKey', index: false },
        { name: 'previousMaxBpsFee', type: 'u16', index: false },
        { name: 'maxBpsFee', type: 'u16', index: false },
        { name: 'openMembership', type: 'bool', index: false },
        { name: 'minCcvActivationDelay', type: { option: 'u64' }, index: false },
        {
          name: 'minCcvActivationDelayFrom',
          docs: [
            'When `min_ccv_activation_delay` applies: now for an increase, after the notice in force for',
            'a decrease.',
          ],
          type: 'i64',
          index: false,
        },
        { name: 'hookLookupTable', type: { option: 'publicKey' }, index: false },
      ],
    },
    {
      name: 'GroupSyncAbandoned',
      fields: [
        { name: 'group', type: 'publicKey', index: false },
        { name: 'policy', type: { option: 'publicKey' }, index: false },
        { name: 'epoch', type: 'u32', index: false },
        { name: 'dirtyTypes', type: 'u16', index: false },
        { name: 'done', type: 'u16', index: false },
      ],
    },
    {
      name: 'GroupSyncBegun',
      fields: [
        { name: 'group', type: 'publicKey', index: false },
        { name: 'policy', type: { option: 'publicKey' }, index: false },
        { name: 'kind', type: 'u8', index: false },
        { name: 'epoch', type: 'u32', index: false },
        { name: 'dirtyTypes', type: 'u16', index: false },
        { name: 'effectiveAt', type: 'i64', index: false },
        { name: 'done', type: 'u16', index: false },
        { name: 'chains', type: 'u16', index: false },
      ],
    },
    {
      name: 'GroupSyncCompleted',
      fields: [
        { name: 'group', type: 'publicKey', index: false },
        { name: 'policy', type: { option: 'publicKey' }, index: false },
        { name: 'epoch', type: 'u32', index: false },
        { name: 'chains', type: 'u16', index: false },
      ],
    },
    {
      name: 'GroupSyncCreated',
      fields: [
        { name: 'group', type: 'publicKey', index: false },
        { name: 'groupSync', type: 'publicKey', index: false },
        { name: 'graceSecs', type: 'u32', index: false },
      ],
    },
    {
      name: 'GroupSyncGraceSet',
      fields: [
        { name: 'group', type: 'publicKey', index: false },
        { name: 'graceSecs', type: 'u32', index: false },
      ],
    },
    {
      name: 'GroupSyncRecordRejected',
      fields: [
        { name: 'group', type: 'publicKey', index: false },
        { name: 'policy', type: { option: 'publicKey' }, index: false },
        { name: 'record', type: 'publicKey', index: false },
        { name: 'epoch', type: 'u32', index: false },
        { name: 'error', type: 'u32', index: false },
      ],
    },
    {
      name: 'HookConfigSet',
      fields: [
        { name: 'group', type: 'publicKey', index: false },
        { name: 'remoteChainSelector', type: { option: 'u64' }, index: false },
        { name: 'policy', type: { option: 'publicKey' }, index: false },
        { name: 'previousAllowlist', type: { option: 'publicKey' }, index: false },
        { name: 'previousBlocklist', type: { option: 'publicKey' }, index: false },
        { name: 'allowlist', type: { option: 'publicKey' }, index: false },
        { name: 'blocklist', type: { option: 'publicKey' }, index: false },
      ],
    },
    {
      name: 'InboundRateLimitConsumed',
      fields: [
        { name: 'group', type: 'publicKey', index: false },
        { name: 'mint', type: 'publicKey', index: false },
        { name: 'remoteChainSelector', type: 'u64', index: false },
        { name: 'amount', type: 'u64', index: false },
      ],
    },
    {
      name: 'LaneBucketsReset',
      fields: [
        { name: 'group', type: 'publicKey', index: false },
        { name: 'mint', type: 'publicKey', index: false },
        { name: 'remoteChainSelector', type: 'u64', index: false },
      ],
    },
    {
      name: 'LaneCcvsSynced',
      fields: [
        { name: 'group', type: 'publicKey', index: false },
        { name: 'mint', type: 'publicKey', index: false },
        { name: 'remoteChainSelector', type: 'u64', index: false },
        { name: 'epoch', type: 'u64', index: false },
        {
          name: 'policy',
          docs: ["The named policy synced from; `None`: the group's own record."],
          type: { option: 'publicKey' },
          index: false,
        },
      ],
    },
    {
      name: 'LaneDetached',
      fields: [
        { name: 'group', type: 'publicKey', index: false },
        { name: 'mint', type: 'publicKey', index: false },
        { name: 'remoteChainSelector', type: 'u64', index: false },
        { name: 'authority', type: 'publicKey', index: false },
        { name: 'refundedTo', type: 'publicKey', index: false },
      ],
    },
    {
      name: 'LaneExtraPolicySlotsAssigned',
      fields: [
        { name: 'group', type: 'publicKey', index: false },
        { name: 'mint', type: 'publicKey', index: false },
        { name: 'remoteChainSelector', type: 'u64', index: false },
        { name: 'extraPolicySlots', type: { array: ['publicKey', 2] }, index: false },
        { name: 'previousExtraPolicySlots', type: { array: ['publicKey', 2] }, index: false },
      ],
    },
    {
      name: 'LaneFtfOverrideGoverned',
      fields: [
        { name: 'group', type: 'publicKey', index: false },
        { name: 'mint', type: 'publicKey', index: false },
        { name: 'remoteChainSelector', type: 'u64', index: false },
        { name: 'created', type: 'bool', index: false },
      ],
    },
    {
      name: 'LaneHookConfigSet',
      fields: [
        { name: 'group', type: 'publicKey', index: false },
        { name: 'mint', type: 'publicKey', index: false },
        { name: 'remoteChainSelector', type: 'u64', index: false },
        { name: 'previousAllowlist', type: { option: 'publicKey' }, index: false },
        { name: 'previousBlocklist', type: { option: 'publicKey' }, index: false },
        { name: 'allowlist', type: { option: 'publicKey' }, index: false },
        { name: 'blocklist', type: { option: 'publicKey' }, index: false },
        { name: 'sender', type: 'publicKey', index: false },
      ],
    },
    {
      name: 'LaneLinked',
      fields: [
        { name: 'group', type: 'publicKey', index: false },
        { name: 'mint', type: 'publicKey', index: false },
        { name: 'remoteChainSelector', type: 'u64', index: false },
        {
          name: 'typeSource',
          docs: ['Per `PolicyType` (increment 2h).'],
          type: { array: ['u8', 6] },
          index: false,
        },
        {
          name: 'allowLegacyFromOwnPools',
          docs: ['Every own pool of the lane may send legacy pool data (`own_pool_legacy`).'],
          type: 'bool',
          index: false,
        },
      ],
    },
    {
      name: 'LaneMigrated2h',
      fields: [
        { name: 'group', type: 'publicKey', index: false },
        { name: 'mint', type: 'publicKey', index: false },
        { name: 'remoteChainSelector', type: 'u64', index: false },
        { name: 'case', type: { defined: 'LaneMigrationCase' }, index: false },
        {
          name: 'copiedPools',
          docs: [
            "The record pools copied into the lane's own pools (case ii), so a planner removing a pool",
            'from the record fans the removal out to these lanes (N5).',
          ],
          type: { vec: { defined: 'RemoteAddress' } },
          index: false,
        },
      ],
    },
    {
      name: 'LaneOwnLimitsSet',
      fields: [
        { name: 'mint', type: 'publicKey', index: false },
        { name: 'remoteChainSelector', type: 'u64', index: false },
        { name: 'inbound', type: { defined: 'RateLimitConfig' }, index: false },
        { name: 'outbound', type: { defined: 'RateLimitConfig' }, index: false },
        { name: 'ftfInbound', type: { option: { defined: 'RateLimitConfig' } }, index: false },
        { name: 'ftfOutbound', type: { option: { defined: 'RateLimitConfig' } }, index: false },
      ],
    },
    {
      name: 'LanePauseSet',
      fields: [
        { name: 'group', type: 'publicKey', index: false },
        { name: 'mint', type: 'publicKey', index: false },
        { name: 'remoteChainSelector', type: 'u64', index: false },
        { name: 'pausedOutbound', type: 'bool', index: false },
        { name: 'pausedInbound', type: 'bool', index: false },
      ],
    },
    {
      name: 'LanePoliciesAssigned',
      fields: [
        { name: 'group', type: 'publicKey', index: false },
        { name: 'mint', type: 'publicKey', index: false },
        { name: 'remoteChainSelector', type: 'u64', index: false },
        {
          name: 'typeSource',
          docs: ['Per `PolicyType` (increment 2h).'],
          type: { array: ['u8', 6] },
          index: false,
        },
        { name: 'policySlots', type: { array: ['publicKey', 4] }, index: false },
        {
          name: 'trustedPoolsSource',
          docs: ['`ChainConfigV2Ext.trusted_pools_source` after the assignment.'],
          type: 'u8',
          index: false,
        },
        { name: 'previousTypeSource', type: { array: ['u8', 6] }, index: false },
        { name: 'previousPolicySlots', type: { array: ['publicKey', 4] }, index: false },
        { name: 'previousTrustedPoolsSource', type: 'u8', index: false },
      ],
    },
    {
      name: 'LanePolicyEngineSet',
      fields: [
        { name: 'group', type: 'publicKey', index: false },
        { name: 'mint', type: 'publicKey', index: false },
        { name: 'remoteChainSelector', type: 'u64', index: false },
        { name: 'previous', type: { option: { defined: 'PolicyEngineConfig' } }, index: false },
        { name: 'engine', type: { option: { defined: 'PolicyEngineConfig' } }, index: false },
        { name: 'skipDetach', type: 'bool', index: false },
        { name: 'sender', type: 'publicKey', index: false },
      ],
    },
    {
      name: 'LanePoolDataSet',
      fields: [
        { name: 'mint', type: 'publicKey', index: false },
        { name: 'remoteChainSelector', type: 'u64', index: false },
        { name: 'poolDataFormat', type: { defined: 'PoolDataFormat' }, index: false },
        { name: 'uid', type: { option: { array: ['u8', 32] } }, index: false },
      ],
    },
    {
      name: 'LaneRateLimitBucketSet',
      fields: [
        { name: 'group', type: 'publicKey', index: false },
        { name: 'mint', type: 'publicKey', index: false },
        { name: 'remoteChainSelector', type: 'u64', index: false },
        { name: 'direction', type: { defined: 'MessageDirection' }, index: false },
        { name: 'fastFinality', type: 'bool', index: false },
        { name: 'config', type: { defined: 'RateLimitConfig' }, index: false },
        { name: 'refilled', type: 'bool', index: false },
      ],
    },
    {
      name: 'LaneRateLimitConsumed',
      fields: [
        { name: 'mint', type: 'publicKey', index: false },
        { name: 'remoteChainSelector', type: 'u64', index: false },
        { name: 'direction', type: { defined: 'MessageDirection' }, index: false },
        { name: 'fastFinality', type: 'bool', index: false },
        { name: 'amount', type: 'u64', index: false },
      ],
    },
    {
      name: 'LaneRateLimitStamped',
      fields: [
        { name: 'group', type: 'publicKey', index: false },
        { name: 'mint', type: 'publicKey', index: false },
        { name: 'remoteChainSelector', type: 'u64', index: false },
        { name: 'stampedBuckets', type: 'bool', index: false },
      ],
    },
    {
      name: 'LaneReleaseSaturated',
      fields: [
        { name: 'group', type: 'publicKey', index: false },
        { name: 'policy', type: { option: 'publicKey' }, index: false },
        { name: 'remoteChainSelector', type: 'u64', index: false },
        {
          name: 'laneTotal',
          docs: ['The lane total (`member_lane_count` / `lane_ref_count`) saturated.'],
          type: 'bool',
          index: false,
        },
        {
          name: 'demand',
          docs: ['A pool-data demand counter saturated.'],
          type: 'bool',
          index: false,
        },
      ],
    },
    {
      name: 'LaneRemotePoolsSet',
      fields: [
        { name: 'group', type: 'publicKey', index: false },
        { name: 'mint', type: 'publicKey', index: false },
        { name: 'remoteChainSelector', type: 'u64', index: false },
        { name: 'pools', type: { vec: { defined: 'RemoteAddress' } }, index: false },
        { name: 'ownPoolLegacy', type: 'u32', index: false },
        { name: 'trustedPoolsSource', type: 'u8', index: false },
      ],
    },
    {
      name: 'LaneRemoteTokenResolved',
      fields: [
        { name: 'group', type: 'publicKey', index: false },
        { name: 'mint', type: 'publicKey', index: false },
        { name: 'remoteChainSelector', type: 'u64', index: false },
        { name: 'token', type: 'bytes', index: false },
        { name: 'decimals', type: 'u8', index: false },
        { name: 'step', type: { defined: 'RemoteTokenStep' }, index: false },
      ],
    },
    {
      name: 'LaneTailLayout2h',
      fields: [
        { name: 'tail', type: { defined: 'ChainConfigV2Ext' }, index: false },
        { name: 'trailer', type: { defined: 'ChainConfigV2ExtTrailer' }, index: false },
      ],
    },
    {
      name: 'LaneTailLayout2i',
      fields: [
        { name: 'tail', type: { defined: 'ChainConfigV2Ext' }, index: false },
        { name: 'trailer', type: { defined: 'ChainConfigV2ExtTrailer' }, index: false },
        { name: 'revision2Trailer', type: { defined: 'LaneExt2i' }, index: false },
      ],
    },
    {
      name: 'LaneTotalRepaired',
      fields: [
        { name: 'record', type: 'publicKey', index: false },
        { name: 'old', type: 'u32', index: false },
        { name: 'new', type: 'u32', index: false },
      ],
    },
    {
      name: 'LaneUidVerified',
      fields: [
        { name: 'group', type: 'publicKey', index: false },
        { name: 'mint', type: 'publicKey', index: false },
        { name: 'remoteChainSelector', type: 'u64', index: false },
        { name: 'uid', type: { array: ['u8', 32] }, index: false },
        { name: 'factory', type: 'publicKey', index: false },
        { name: 'generation', type: 'u8', index: false },
      ],
    },
    {
      name: 'LaneUnlinked',
      fields: [
        { name: 'group', type: 'publicKey', index: false },
        { name: 'mint', type: 'publicKey', index: false },
        { name: 'remoteChainSelector', type: 'u64', index: false },
      ],
    },
    {
      name: 'LiquidityDeposited',
      fields: [
        { name: 'provider', type: 'publicKey', index: false },
        { name: 'amount', type: 'u64', index: false },
        { name: 'mint', type: 'publicKey', index: false },
      ],
    },
    {
      name: 'LiquidityWithdrawn',
      fields: [
        { name: 'provider', type: 'publicKey', index: false },
        { name: 'amount', type: 'u64', index: false },
        { name: 'mint', type: 'publicKey', index: false },
      ],
    },
    {
      name: 'ListAdminTransferRequested',
      fields: [
        { name: 'list', type: 'publicKey', index: false },
        { name: 'admin', type: 'publicKey', index: false },
        { name: 'proposedAdmin', type: 'publicKey', index: false },
      ],
    },
    {
      name: 'ListAdminTransferred',
      fields: [
        { name: 'list', type: 'publicKey', index: false },
        { name: 'previousAdmin', type: 'publicKey', index: false },
        { name: 'admin', type: 'publicKey', index: false },
      ],
    },
    {
      name: 'ListCreated',
      fields: [
        { name: 'list', type: 'publicKey', index: false },
        { name: 'group', type: { option: 'publicKey' }, index: false },
        { name: 'admin', type: 'publicKey', index: false },
        { name: 'enabled', type: 'bool', index: false },
      ],
    },
    {
      name: 'ListUpdated',
      fields: [
        { name: 'list', type: 'publicKey', index: false },
        { name: 'added', type: { vec: 'bytes' }, index: false },
        { name: 'removed', type: { vec: 'bytes' }, index: false },
      ],
    },
    {
      name: 'Locked',
      fields: [
        { name: 'sender', type: 'publicKey', index: false },
        { name: 'amount', type: 'u64', index: false },
        { name: 'mint', type: 'publicKey', index: false },
      ],
    },
    {
      name: 'LockedOrBurned',
      fields: [
        { name: 'mint', type: 'publicKey', index: false },
        { name: 'remoteChainSelector', type: 'u64', index: false },
        { name: 'sender', type: 'publicKey', index: false },
        { name: 'amount', type: 'u64', index: false },
      ],
    },
    {
      name: 'MemberFeesUnswept',
      fields: [
        { name: 'group', type: 'publicKey', index: false },
        { name: 'mint', type: 'publicKey', index: false },
        { name: 'feeTokenMint', type: 'publicKey', index: false },
        { name: 'amount', type: 'u64', index: false },
        { name: 'reason', type: { defined: 'FeeUnsweptReason' }, index: false },
      ],
    },
    {
      name: 'MemberFeesWithdrawn',
      fields: [
        { name: 'group', type: 'publicKey', index: false },
        { name: 'mint', type: 'publicKey', index: false },
        { name: 'feeTokenMint', type: 'publicKey', index: false },
        { name: 'amount', type: 'u64', index: false },
        { name: 'recipient', type: 'publicKey', index: false },
        { name: 'feeCollector', type: 'publicKey', index: false },
      ],
    },
    {
      name: 'MemberLaneCountSaturated',
      fields: [
        { name: 'group', type: 'publicKey', index: false },
        { name: 'mint', type: 'publicKey', index: false },
      ],
    },
    {
      name: 'MemberPoliciesAssigned',
      fields: [
        { name: 'group', type: 'publicKey', index: false },
        { name: 'policyType', type: { defined: 'PolicyType' }, index: false },
        {
          name: 'policy',
          docs: ["`None`: the group's own records."],
          type: { option: 'publicKey' },
          index: false,
        },
        { name: 'previousPolicy', type: { option: 'publicKey' }, index: false },
        { name: 'mints', type: { vec: 'publicKey' }, index: false },
        { name: 'assignmentEpoch', type: 'u32', index: false },
      ],
    },
    {
      name: 'MintAuthorityTransferred',
      fields: [
        { name: 'mint', type: 'publicKey', index: false },
        { name: 'oldMintAuthority', type: 'publicKey', index: false },
        { name: 'newMintAuthority', type: 'publicKey', index: false },
      ],
    },
    {
      name: 'MintCcvsSynced',
      fields: [
        { name: 'group', type: 'publicKey', index: false },
        { name: 'mint', type: 'publicKey', index: false },
        {
          name: 'policy',
          docs: ["The named policy synced from; `None`: the group's own records."],
          type: { option: 'publicKey' },
          index: false,
        },
        {
          name: 'changedChains',
          docs: [
            'Chains whose entry was added, changed or removed by this sync (fix round 1, 36-A Nit-4).',
          ],
          type: { vec: 'u64' },
          index: false,
        },
        {
          name: 'setCount',
          docs: ['Distinct CCV sets in the section after the sync (the default included).'],
          type: 'u8',
          index: false,
        },
        {
          name: 'chainEntries',
          docs: ['Chains served by another set than the default.'],
          type: 'u16',
          index: false,
        },
        {
          name: 'lanesOnMintCopy',
          docs: [
            'Lanes (by chain) now reading the mint copy (`CCV_FROM_MINT` set), but for lanes whose entry',
            'was dropped: those are listed only in `entries_dropped`.',
          ],
          type: { vec: 'u64' },
          index: false,
        },
        {
          name: 'lanesOffMintCopy',
          docs: [
            'Lanes passed that are on their own lane copy after the sync: another SECURITY source,',
            'asked off, or over capacity.',
          ],
          type: { vec: 'u64' },
          index: false,
        },
        {
          name: 'lanesOverCapacity',
          docs: ['Of those, the lanes whose chain did not fit the section (`MAX_MINT_CCV_SETS`).'],
          type: { vec: 'u64' },
          index: false,
        },
        {
          name: 'entriesDropped',
          docs: [
            '2i-e (design 46 R2): chains whose entry was dropped because it did not fit, its set already',
            'failed its record and no later activation heals it (pending sets visible at the sync only:',
            'a change posted after it is not foreseen) (the lane, if flagged, stays flagged, is served the',
            'default and fails closed by contents until it is re-added with its lane; a passed lane of',
            'these is listed here only). Empty on every sync 9aa10b7 lands.',
          ],
          type: { vec: 'u64' },
          index: false,
        },
      ],
    },
    {
      name: 'Minted',
      fields: [
        { name: 'sender', type: 'publicKey', index: false },
        { name: 'recipient', type: 'publicKey', index: false },
        { name: 'amount', type: 'u64', index: false },
        { name: 'mint', type: 'publicKey', index: false },
      ],
    },
    {
      name: 'OutboundRateLimitConsumed',
      fields: [
        { name: 'group', type: 'publicKey', index: false },
        { name: 'mint', type: 'publicKey', index: false },
        { name: 'remoteChainSelector', type: 'u64', index: false },
        { name: 'amount', type: 'u64', index: false },
      ],
    },
    {
      name: 'OverrideChainConfigConfigured',
      fields: [
        { name: 'chainSelector', type: 'u64', index: false },
        { name: 'mint', type: 'publicKey', index: false },
        { name: 'overrideType', type: { defined: 'PoolChainConfigOverrideType' }, index: false },
        { name: 'outboundRateLimit', type: { defined: 'RateLimitConfig' }, index: false },
        { name: 'inboundRateLimit', type: { defined: 'RateLimitConfig' }, index: false },
      ],
    },
    {
      name: 'OverrideChainConfigRemoved',
      fields: [
        { name: 'chainSelector', type: 'u64', index: false },
        { name: 'overrideType', type: { defined: 'PoolChainConfigOverrideType' }, index: false },
        { name: 'mint', type: 'publicKey', index: false },
      ],
    },
    {
      name: 'OwnershipTransferRequested',
      fields: [
        { name: 'from', type: 'publicKey', index: false },
        { name: 'to', type: 'publicKey', index: false },
        { name: 'mint', type: 'publicKey', index: false },
      ],
    },
    {
      name: 'OwnershipTransferred',
      fields: [
        { name: 'from', type: 'publicKey', index: false },
        { name: 'to', type: 'publicKey', index: false },
        { name: 'mint', type: 'publicKey', index: false },
      ],
    },
    { name: 'ParityCutoverSet', fields: [{ name: 'group', type: 'publicKey', index: false }] },
    {
      name: 'PolicyChainLanesSet',
      fields: [
        { name: 'group', type: 'publicKey', index: false },
        { name: 'policy', type: 'publicKey', index: false },
        { name: 'remoteChainSelector', type: 'u64', index: false },
        { name: 'previousMode', type: { defined: 'GroupLaneMode' }, index: false },
        { name: 'mode', type: { defined: 'GroupLaneMode' }, index: false },
        { name: 'drivenLanesPaused', type: 'bool', index: false },
        { name: 'removed', type: { vec: 'u32' }, index: false },
        { name: 'added', type: { vec: 'u32' }, index: false },
      ],
    },
    {
      name: 'PolicyChainRecordAdded',
      fields: [
        { name: 'group', type: 'publicKey', index: false },
        { name: 'policy', type: 'publicKey', index: false },
        { name: 'remoteChainSelector', type: 'u64', index: false },
      ],
    },
    {
      name: 'PolicyChainRecordRemoved',
      fields: [
        { name: 'group', type: 'publicKey', index: false },
        { name: 'policy', type: 'publicKey', index: false },
        { name: 'remoteChainSelector', type: 'u64', index: false },
      ],
    },
    {
      name: 'PolicyClosed',
      fields: [
        { name: 'group', type: 'publicKey', index: false },
        { name: 'policy', type: 'publicKey', index: false },
      ],
    },
    {
      name: 'PolicyCreated',
      fields: [
        { name: 'group', type: 'publicKey', index: false },
        { name: 'policy', type: 'publicKey', index: false },
        { name: 'policyId', type: 'u32', index: false },
        { name: 'classes', type: 'u16', index: false },
      ],
    },
    {
      name: 'PolicyEngineLeftAttached',
      fields: [
        { name: 'group', type: 'publicKey', index: false },
        { name: 'remoteChainSelector', type: { option: 'u64' }, index: false },
        { name: 'policy', type: { option: 'publicKey' }, index: false },
        { name: 'engine', type: { defined: 'PolicyEngineConfig' }, index: false },
      ],
    },
    {
      name: 'PolicyEngineSet',
      fields: [
        { name: 'group', type: 'publicKey', index: false },
        { name: 'remoteChainSelector', type: { option: 'u64' }, index: false },
        { name: 'policy', type: { option: 'publicKey' }, index: false },
        { name: 'previous', type: { option: { defined: 'PolicyEngineConfig' } }, index: false },
        { name: 'engine', type: { option: { defined: 'PolicyEngineConfig' } }, index: false },
        { name: 'skipDetach', type: 'bool', index: false },
      ],
    },
    {
      name: 'PolicyRemotePoolEntryUpdated',
      fields: [
        { name: 'group', type: 'publicKey', index: false },
        { name: 'record', type: 'publicKey', index: false },
        { name: 'address', type: { defined: 'RemoteAddress' }, index: false },
        { name: 'added', type: 'bool', index: false },
        { name: 'entryCount', type: 'u32', index: false },
      ],
    },
    {
      name: 'RateLimitAdminSet',
      fields: [
        { name: 'mint', type: 'publicKey', index: false },
        { name: 'oldRateLimitAdmin', type: 'publicKey', index: false },
        { name: 'newRateLimitAdmin', type: 'publicKey', index: false },
      ],
    },
    {
      name: 'RateLimitBindingLaneStranded',
      fields: [
        { name: 'group', type: 'publicKey', index: false },
        { name: 'policy', type: { option: 'publicKey' }, index: false },
        { name: 'mint', type: 'publicKey', index: false },
        { name: 'remoteChainSelector', type: 'u64', index: false },
        { name: 'mintDecimals', type: 'u8', index: false },
        { name: 'decimals', type: 'u8', index: false },
      ],
    },
    {
      name: 'RateLimitConfigured',
      fields: [
        { name: 'chainSelector', type: 'u64', index: false },
        { name: 'outboundRateLimit', type: { defined: 'RateLimitConfig' }, index: false },
        { name: 'inboundRateLimit', type: { defined: 'RateLimitConfig' }, index: false },
        { name: 'mint', type: 'publicKey', index: false },
      ],
    },
    {
      name: 'RateLimitDecimalsSet',
      fields: [
        { name: 'group', type: 'publicKey', index: false },
        { name: 'policy', type: { option: 'publicKey' }, index: false },
        { name: 'decimals', type: 'u8', index: false },
        { name: 'stranded', type: 'u32', index: false },
        { name: 'forced', type: 'bool', index: false },
      ],
    },
    {
      name: 'RateLimitPolicyBucketSet',
      fields: [
        { name: 'group', type: 'publicKey', index: false },
        { name: 'policy', type: { option: 'publicKey' }, index: false },
        { name: 'remoteChainSelector', type: { option: 'u64' }, index: false },
        { name: 'direction', type: { defined: 'MessageDirection' }, index: false },
        { name: 'fastFinality', type: 'bool', index: false },
        { name: 'config', type: { defined: 'RateLimitConfig' }, index: false },
        { name: 'rateLimitDecimals', type: { option: 'u8' }, index: false },
      ],
    },
    {
      name: 'RebalancerSet',
      fields: [
        { name: 'mint', type: 'publicKey', index: false },
        { name: 'oldRebalancer', type: 'publicKey', index: false },
        { name: 'newRebalancer', type: 'publicKey', index: false },
      ],
    },
    {
      name: 'RecordLegacyPoolsCleared',
      fields: [
        { name: 'group', type: 'publicKey', index: false },
        { name: 'policy', type: { option: 'publicKey' }, index: false },
        { name: 'remoteChainSelector', type: 'u64', index: false },
        { name: 'cleared', docs: ['How many flags were set.'], type: 'u8', index: false },
      ],
    },
    {
      name: 'RecordsMigrated',
      fields: [
        { name: 'group', type: 'publicKey', index: false },
        { name: 'policy', type: { option: 'publicKey' }, index: false },
        { name: 'count', type: 'u32', index: false },
      ],
    },
    {
      name: 'RegistryCountSaturated',
      fields: [{ name: 'group', type: 'publicKey', index: false }],
    },
    {
      name: 'Released',
      fields: [
        { name: 'sender', type: 'publicKey', index: false },
        { name: 'recipient', type: 'publicKey', index: false },
        { name: 'amount', type: 'u64', index: false },
        { name: 'mint', type: 'publicKey', index: false },
      ],
    },
    {
      name: 'ReleasedOrMinted',
      fields: [
        { name: 'mint', type: 'publicKey', index: false },
        { name: 'remoteChainSelector', type: 'u64', index: false },
        { name: 'sender', type: 'publicKey', index: false },
        { name: 'recipient', type: 'publicKey', index: false },
        { name: 'userTokenAccount', type: 'publicKey', index: false },
        { name: 'amount', type: 'u64', index: false },
      ],
    },
    {
      name: 'RemoteChainConfigured',
      fields: [
        { name: 'chainSelector', type: 'u64', index: false },
        { name: 'token', type: { defined: 'RemoteAddress' }, index: false },
        { name: 'previousToken', type: { defined: 'RemoteAddress' }, index: false },
        { name: 'poolAddresses', type: { vec: { defined: 'RemoteAddress' } }, index: false },
        {
          name: 'previousPoolAddresses',
          type: { vec: { defined: 'RemoteAddress' } },
          index: false,
        },
        { name: 'mint', type: 'publicKey', index: false },
      ],
    },
    {
      name: 'RemoteChainRemoved',
      fields: [
        { name: 'chainSelector', type: 'u64', index: false },
        { name: 'mint', type: 'publicKey', index: false },
      ],
    },
    {
      name: 'RemotePoolsAppended',
      fields: [
        { name: 'chainSelector', type: 'u64', index: false },
        { name: 'poolAddresses', type: { vec: { defined: 'RemoteAddress' } }, index: false },
        {
          name: 'previousPoolAddresses',
          type: { vec: { defined: 'RemoteAddress' } },
          index: false,
        },
        { name: 'mint', type: 'publicKey', index: false },
      ],
    },
    {
      name: 'RemoteTokenSourceSet',
      fields: [
        { name: 'group', type: 'publicKey', index: false },
        {
          name: 'policy',
          docs: ["`None`: the group's own records."],
          type: { option: 'publicKey' },
          index: false,
        },
        { name: 'previous', type: { defined: 'RemoteTokenSource' }, index: false },
        { name: 'source', type: { defined: 'RemoteTokenSource' }, index: false },
      ],
    },
    {
      name: 'RmnRemoteUpdated',
      fields: [
        { name: 'oldRmnRemote', type: 'publicKey', index: false },
        { name: 'newRmnRemote', type: 'publicKey', index: false },
        { name: 'mint', type: 'publicKey', index: false },
      ],
    },
    {
      name: 'RouterUpdated',
      fields: [
        { name: 'oldRouter', type: 'publicKey', index: false },
        { name: 'newRouter', type: 'publicKey', index: false },
        { name: 'mint', type: 'publicKey', index: false },
      ],
    },
    {
      name: 'SendBudgetModeSet',
      fields: [
        { name: 'group', type: 'publicKey', index: false },
        {
          name: 'record',
          docs: ['The record account (a `GroupChainPolicy` or a `PolicyChainRecord`).'],
          type: 'publicKey',
          index: false,
        },
        { name: 'mode', type: 'u8', index: false },
        { name: 'previousMode', type: 'u8', index: false },
      ],
    },
    {
      name: 'TokenPauseSet',
      fields: [
        { name: 'group', type: 'publicKey', index: false },
        { name: 'mint', type: 'publicKey', index: false },
        { name: 'pausedOutbound', type: 'bool', index: false },
        { name: 'pausedInbound', type: 'bool', index: false },
        { name: 'sender', type: 'publicKey', index: false },
      ],
    },
    {
      name: 'TokenPoolInitialized',
      fields: [
        { name: 'mint', type: 'publicKey', index: false },
        { name: 'tokenProgram', type: 'publicKey', index: false },
        { name: 'owner', type: 'publicKey', index: false },
      ],
    },
    {
      name: 'TokenTransferFeeConfigRemoved',
      fields: [
        { name: 'chainSelector', type: 'u64', index: false },
        { name: 'mint', type: 'publicKey', index: false },
      ],
    },
    {
      name: 'TokenTransferFeeConfigUpdated',
      fields: [
        { name: 'chainSelector', type: 'u64', index: false },
        { name: 'mint', type: 'publicKey', index: false },
        { name: 'config', type: { defined: 'TokenTransferFeeConfig' }, index: false },
      ],
    },
    { name: 'TokensConsumed', fields: [{ name: 'tokens', type: 'u64', index: false }] },
    {
      name: 'UidFactorySet',
      fields: [
        { name: 'group', type: 'publicKey', index: false },
        { name: 'previous', type: { option: { defined: 'UidFactoryConfig' } }, index: false },
        { name: 'factory', type: { option: { defined: 'UidFactoryConfig' } }, index: false },
        { name: 'generation', type: 'u8', index: false },
      ],
    },
    {
      name: 'WideLanesRecounted',
      fields: [
        { name: 'group', type: 'publicKey', index: false },
        { name: 'record', type: 'publicKey', index: false },
        { name: 'wideLaneCount', type: 'u32', index: false },
        { name: 'previous', type: 'u32', index: false },
      ],
    },
  ],
  errors: [
    {
      code: 6000,
      name: 'InvalidInitPoolPermissions',
      msg: 'Pool authority does not match token mint owner',
    },
    { code: 6001, name: 'InvalidRMNRemoteAddress', msg: 'Invalid RMN Remote Address' },
    { code: 6002, name: 'Unauthorized', msg: 'Unauthorized' },
    { code: 6003, name: 'InvalidInputs', msg: 'Invalid inputs' },
    { code: 6004, name: 'InvalidVersion', msg: 'Invalid state version' },
    { code: 6005, name: 'InvalidPoolCaller', msg: 'Caller is not ramp on router' },
    { code: 6006, name: 'InvalidSender', msg: 'Sender not allowed' },
    { code: 6007, name: 'InvalidSourcePoolAddress', msg: 'Invalid source pool address' },
    { code: 6008, name: 'InvalidToken', msg: 'Invalid token' },
    { code: 6009, name: 'InvalidTokenAmountConversion', msg: 'Invalid token amount conversion' },
    { code: 6010, name: 'AllowlistKeyAlreadyExisted', msg: 'Key already existed in the allowlist' },
    { code: 6011, name: 'AllowlistKeyDidNotExist', msg: 'Key did not exist in the allowlist' },
    {
      code: 6012,
      name: 'RemotePoolAddressAlreadyExisted',
      msg: 'Remote pool address already exists',
    },
    {
      code: 6013,
      name: 'NonemptyPoolAddressesInit',
      msg: 'Expected empty pool addresses during initialization',
    },
    { code: 6014, name: 'InvalidDerivationStage', msg: 'Unexpected account derivation stage' },
    { code: 6015, name: 'RLBucketOverfilled', msg: 'RateLimit: bucket overfilled' },
    { code: 6016, name: 'RLMaxCapacityExceeded', msg: 'RateLimit: max capacity exceeded' },
    { code: 6017, name: 'RLRateLimitReached', msg: 'RateLimit: rate limit reached' },
    { code: 6018, name: 'RLInvalidRateLimitRate', msg: 'RateLimit: invalid rate limit rate' },
    {
      code: 6019,
      name: 'RLDisabledNonZeroRateLimit',
      msg: 'RateLimit: disabled non-zero rate limit',
    },
    { code: 6020, name: 'LiquidityNotAccepted', msg: 'Liquidity not accepted' },
    {
      code: 6021,
      name: 'TransferZeroTokensNotAllowed',
      msg: 'Transferring zero tokens is not allowed',
    },
    { code: 6022, name: 'InsufficientPoolBalance', msg: 'Insufficient pool balance' },
    { code: 6023, name: 'DuplicateCCVNotAllowed', msg: 'Invalid duplicated ccvs' },
    {
      code: 6024,
      name: 'MustSpecifyUnderThresholdCCVsForThresholdCCVs',
      msg: 'Invalid Threshold CCVs config',
    },
    {
      code: 6025,
      name: 'InboundOutboundDirectionOnly',
      msg: 'Invalid Direction for Get Required CCVs',
    },
    {
      code: 6026,
      name: 'CcvZeroAddressNotAllowed',
      msg: 'CCV address cannot be the zero/default pubkey',
    },
    {
      code: 6027,
      name: 'ThresholdAmountRequiredForThresholdCcvs',
      msg: 'Threshold amount must be non-zero when threshold CCVs are configured',
    },
    {
      code: 6028,
      name: 'InvalidRequestedFinality',
      msg: "Requested finality is not allowed by the pool's configured allowed finality",
    },
    { code: 6029, name: 'ZeroTokenAddress', msg: 'Remote token address cannot be zero/empty' },
    {
      code: 6030,
      name: 'InvalidTokenTransferFeeBps',
      msg: 'Token transfer fee bps must not exceed 10000 (100%)',
    },
    {
      code: 6031,
      name: 'InvalidTokenTransferFeeDestBytesOverhead',
      msg: 'Token transfer fee destination bytes overhead is below the required minimum',
    },
    { code: 6032, name: 'RLArithmeticError', msg: 'RateLimit: arithmetic error' },
    { code: 6033, name: 'NoFeesToWithdraw', msg: 'No fees available to withdraw (vault empty)' },
    {
      code: 6034,
      name: 'InvalidFeeWithdrawAmount',
      msg: 'Invalid requested amount of fees to withdraw',
    },
    {
      code: 6035,
      name: 'InsufficientFeesToWithdraw',
      msg: 'Not enough stored fees to withdraw the requested amount',
    },
    { code: 6036, name: 'InvalidSourcePoolData', msg: 'Encoded source pool data is invalid' },
    {
      code: 6037,
      name: 'ConfigAndRemotePoolDisagreeOnDecimals',
      msg: 'Remote chain config and remote pool show different decimals for token',
    },
    {
      code: 6038,
      name: 'MissingFeeVaultTokenAccount',
      msg: "The fee vault token account for the pool's own mint does not exist",
    },
    { code: 6039, name: 'DuplicatedKeys', msg: 'A key appears more than once' },
    { code: 6040, name: 'InvalidClassSource', msg: 'A lane class source is not a valid source' },
    {
      code: 6041,
      name: 'GroupChainPolicyMissing',
      msg: 'The lane is linked to a group but its group chain policy record was not passed',
    },
    {
      code: 6042,
      name: 'PolicyRecordMissing',
      msg: "A policy record the lane's class sources name was not passed",
    },
    {
      code: 6043,
      name: 'SecurityPolicyNotSupported',
      msg: 'This version keeps the SECURITY class inline and its group section empty',
    },
    {
      code: 6044,
      name: 'LongPoolDataNotSupported',
      msg: 'The long pool data format is not supported by this version',
    },
    {
      code: 6045,
      name: 'LegacyPoolDataFromPolicyPool',
      msg: "Legacy pool data is accepted only from the lane's own remote pools",
    },
    { code: 6046, name: 'GroupPaused', msg: 'Transfers are paused for the whole group' },
    {
      code: 6047,
      name: 'GroupChainPaused',
      msg: 'Transfers are paused for this chain in the group',
    },
    { code: 6048, name: 'LanePaused', msg: 'Transfers are paused for this lane' },
    { code: 6049, name: 'LaneAlreadyLinked', msg: 'The lane is already linked to a group' },
    { code: 6050, name: 'LaneNotLinkedToGroup', msg: 'The lane is not linked to this group' },
    { code: 6051, name: 'LaneLinkMismatch', msg: "The lane's link records disagree" },
    { code: 6052, name: 'LaneLinked', msg: 'The lane is linked to a group; unlink it first' },
    { code: 6053, name: 'LaneConfigV2Missing', msg: "The lane's v2 chain config was not passed" },
    {
      code: 6054,
      name: 'GroupOwnerSignatureRequired',
      msg: "Joining this group needs a CONFIG or TOKEN_MANAGER holder's signature",
    },
    {
      code: 6055,
      name: 'GroupChainAlreadyExists',
      msg: 'The group already has a record for this chain',
    },
    { code: 6056, name: 'UnknownGroupChain', msg: 'The group has no record for this chain' },
    { code: 6057, name: 'TooManyGroupChains', msg: 'The group has the maximum number of chains' },
    {
      code: 6058,
      name: 'IncompleteGroupChainSet',
      msg: 'Every chain record of the group must be passed exactly once',
    },
    { code: 6059, name: 'GroupChainHasMembers', msg: 'Lanes still use this group chain record' },
    { code: 6060, name: 'BpsFeeAboveGroupMax', msg: "The BPS fee exceeds the group's maximum" },
    {
      code: 6061,
      name: 'MaxBpsFeeCanOnlyDecrease',
      msg: "The group's maximum BPS fee can only be lowered",
    },
    {
      code: 6062,
      name: 'TooManyPolicyRemotePools',
      msg: 'Too many remote pools in a connection policy',
    },
    {
      code: 6063,
      name: 'RateLimitNotFromGroup',
      msg: "The lane's rate limit does not come from the group",
    },
    {
      code: 6064,
      name: 'TokenNotOnPoolInterfaceV2',
      msg: "Token groups need the token's registry to declare pool interface 2",
    },
    {
      code: 6065,
      name: 'SourceTokenMismatch',
      msg: "The source token in the pool data is not the lane's remote token",
    },
    {
      code: 6066,
      name: 'InvalidAdditionalPoolData',
      msg: "The additional pool data does not match the lane's token UID",
    },
    {
      code: 6067,
      name: 'LongPoolDataNeedsDestBytesOverhead',
      msg: 'Long pool data needs a pool fee config whose destination bytes overhead covers it',
    },
    {
      code: 6068,
      name: 'LegacyPoolDataNotAllowed',
      msg: 'This lane sends the long pool data format or has a UID: legacy pool data is not accepted',
    },
    {
      code: 6069,
      name: 'RateLimitFromGroup',
      msg: "The lane's rate limits come from its group; change them through the group",
    },
    {
      code: 6070,
      name: 'UidRequiresLongPoolData',
      msg: 'A lane with a factory UID must use the long pool data format',
    },
    {
      code: 6071,
      name: 'DefaultCcvsRequired',
      msg: 'A group CCV list must include the lane defaults (INCLUDE_DEFAULT_CCVS) unless the owner allowed dropping them',
    },
    { code: 6072, name: 'TooManyPolicyCcvs', msg: 'Too many CCVs in a group CCV list' },
    {
      code: 6073,
      name: 'CcvActivationTooSoon',
      msg: "A scheduled CCV change must activate at least the group's minimum delay from now",
    },
    {
      code: 6074,
      name: 'GroupCcvsNotSynced',
      msg: "The lane's copy of its group CCVs is not in step with the group: run sync_group_ccvs",
    },
    {
      code: 6075,
      name: 'CcvsFromGroup',
      msg: "The lane's CCVs come from its group; change them through the group",
    },
    {
      code: 6076,
      name: 'SecurityInheritsDefault',
      msg: 'This chain record follows the group default for SECURITY: change the default, or detach the record with a targeted schedule first',
    },
    {
      code: 6077,
      name: 'PolicyClassNotCarried',
      msg: 'The named policy does not carry this class',
    },
    {
      code: 6078,
      name: 'PolicyInUse',
      msg: 'Lanes still reference this policy chain record (PolicyInUse)',
    },
    {
      code: 6079,
      name: 'PolicyHasRecords',
      msg: 'The policy still has chain records (PolicyHasRecords)',
    },
    {
      code: 6080,
      name: 'LaneUsesNamedPolicy',
      msg: 'The lane uses a named policy: unassign it before unlinking',
    },
    { code: 6081, name: 'TooManyPolicyChains', msg: 'Too many chain records for this policy' },
    {
      code: 6082,
      name: 'PolicySecurityStale',
      msg: "This named policy's SECURITY predates the group's last ownership change: the owner must reset it",
    },
    { code: 6083, name: 'AllowlistDisabled', msg: 'A hook allowlist must be enabled' },
    { code: 6084, name: 'TooManyEngineAccounts', msg: 'Too many policy engine static accounts' },
    { code: 6085, name: 'HookAccountMissing', msg: 'An account a hook needs was not passed' },
    { code: 6086, name: 'SenderNotAllowed', msg: "The sender is not on the group's allowlist" },
    { code: 6087, name: 'LocalAddressBlocked', msg: 'The local address is blocked' },
    { code: 6088, name: 'RemoteAddressBlocked', msg: 'The remote address is blocked' },
    { code: 6089, name: 'EngineProgramNotAllowed', msg: 'This program cannot be a policy engine' },
    {
      code: 6090,
      name: 'InvalidHookLookupTable',
      msg: 'The hook lookup table must be an active address lookup table',
    },
    {
      code: 6091,
      name: 'GroupLaneNotEnabled',
      msg: "The group does not enable this member's lane to this chain",
    },
    {
      code: 6092,
      name: 'GroupLaneStillEnabled',
      msg: 'The group still enables this lane: only its token owner can close it',
    },
    {
      code: 6093,
      name: 'LaneGroupDriven',
      msg: 'The lane is group-driven: close it with close_group_lanes',
    },
    {
      code: 6094,
      name: 'NotGroupDrivenLane',
      msg: 'The lane is not a group-driven lane of this member, group and chain',
    },
    {
      code: 6095,
      name: 'MemberRemoteTokenMissing',
      msg: 'The member has no remote token for this chain',
    },
    { code: 6096, name: 'InvalidMemberRemoteTokens', msg: 'Invalid member remote tokens' },
    { code: 6097, name: 'InvalidGroupMember', msg: 'Invalid group member' },
    { code: 6098, name: 'GroupMemberHasLanes', msg: 'The member still has group-driven lanes' },
    { code: 6099, name: 'InvalidMemberIndex', msg: 'The member index is not an existing member' },
    {
      code: 6100,
      name: 'GroupChainHasNoRemotePools',
      msg: 'Group-driven lanes need the chain record to trust a remote pool',
    },
    {
      code: 6101,
      name: 'GroupLanesPaused',
      msg: "The group's driven lanes on this chain are paused",
    },
    {
      code: 6102,
      name: 'GroupLanesMustStartPaused',
      msg: "A chain's group-driven lanes must be enabled paused",
    },
    {
      code: 6103,
      name: 'InvalidRentReceiver',
      msg: 'A rent receiver must be a writable, non-executable system account',
    },
    { code: 6104, name: 'TooManyRoleHolders', msg: 'A role has at most four holders' },
    {
      code: 6105,
      name: 'GroupNotMigrated',
      msg: 'The group must be migrated to the current layout first (migrate_group)',
    },
    { code: 6106, name: 'GroupAlreadyMigrated', msg: 'The group is already migrated' },
    {
      code: 6107,
      name: 'LaneConfiguredByGroup',
      msg: "A lane linked to a group is configured by the group's roles (set_member_lane_inline)",
    },
    {
      code: 6108,
      name: 'MintIsGroupMember',
      msg: "A group member's fees are withdrawn by the group's fee collector",
    },
    {
      code: 6109,
      name: 'FeeVaultNotEmpty',
      msg: "The mint's fee vault holds fees: its pool owner withdraws them (withdraw_fee_tokens) before joining",
    },
    {
      code: 6110,
      name: 'AdminDelayNotPassed',
      msg: 'The admin delay has not passed, or nothing is scheduled',
    },
    {
      code: 6111,
      name: 'GroupFeeRecipientRequired',
      msg: 'No group fee recipient: the FEE_COLLECTOR sets one (set_group_fee_recipient) before joins and before a renounce',
    },
    {
      code: 6112,
      name: 'InvalidRateLimitPolicyDecimals',
      msg: "The rate-limit policy's decimals differ from the token's",
    },
    {
      code: 6113,
      name: 'RateLimitDecimalsUnbound',
      msg: 'The rate-limit policy has no decimals binding (set_rate_limit_decimals)',
    },
    {
      code: 6114,
      name: 'RateLimitDecimalsAlreadySet',
      msg: "The rate-limit policy's decimals are already set",
    },
    {
      code: 6115,
      name: 'RateLimitDecimalsRequired',
      msg: 'A policy carrying RATE_LIMIT needs its decimals (and only such a policy takes them)',
    },
    {
      code: 6116,
      name: 'RateLimitBindingInProgress',
      msg: 'A rate-limit decimals binding session is open in this group',
    },
    {
      code: 6117,
      name: 'RateLimitBindingIncomplete',
      msg: 'The binding proof does not cover every lane of the target',
    },
    {
      code: 6118,
      name: 'LaneAlreadyProved',
      msg: 'This lane was already counted in this binding session',
    },
    {
      code: 6119,
      name: 'NoDefaultForPolicyType',
      msg: 'CONNECTION and REMOTE_POOL have no default',
    },
    {
      code: 6120,
      name: 'PolicySectionRetired',
      msg: 'This policy section was retired: use the per-type sections',
    },
    {
      code: 6121,
      name: 'RemotePoolRecordNotFound',
      msg: "The lane's remote pool record has no pool",
    },
    {
      code: 6122,
      name: 'RecordHasLegacyPools',
      msg: 'The record still has pools allowing legacy pool data (clear_record_legacy_pools)',
    },
    {
      code: 6123,
      name: 'LegacyRemotePoolRecord',
      msg: 'The lane sends legacy pool data: set its own format to Long before moving its remote pools to a long-format record',
    },
    { code: 6124, name: 'ParityCutoverNotSet', msg: "The group's parity cutover is not set" },
    { code: 6125, name: 'TokenPaused', msg: 'The token is paused in this group' },
    {
      code: 6126,
      name: 'TokenPauseNoRelationship',
      msg: "The group has no relationship with this token (membership, a linked lane or the token owner's signature)",
    },
    {
      code: 6127,
      name: 'InvalidStateLayout',
      msg: 'The pool State account has an unexpected length',
    },
    {
      code: 6128,
      name: 'LaneNotMigrated',
      msg: 'The lane must be migrated to the 2h layout first (migrate_lanes)',
    },
    {
      code: 6129,
      name: 'RecordNotMigrated',
      msg: 'The record must be migrated to the 2h layout first (migrate_records)',
    },
    {
      code: 6130,
      name: 'TooManyLaneRemotePools',
      msg: 'A linked lane has at most 32 own remote pools',
    },
    {
      code: 6131,
      name: 'MigrationNeedsRecordPools',
      msg: "The lane's CONNECTION record has no remote pool: give it its pools before migrate_lanes",
    },
    {
      code: 6132,
      name: 'TokenPauseHeldByOtherGroup',
      msg: "Another group holds an active token pause: taking it needs the token owner's signature",
    },
    {
      code: 6133,
      name: 'FtfRateLimitBucketMissing',
      msg: "The group's FTF rate limit applies but the lane has no group-governed FTF override (init_lane_ftf_buckets)",
    },
    { code: 6134, name: 'LaneFeeNotFound', msg: 'The lane has no enabled fee config' },
    { code: 6135, name: 'DestOverheadNotFound', msg: 'The lane has no destination gas overhead' },
    {
      code: 6136,
      name: 'InvalidTokenTransferFeeDestGasOverhead',
      msg: 'A destination overhead needs a non-zero gas overhead',
    },
    {
      code: 6137,
      name: 'LegacyPoolDataOnPolicyRecord',
      msg: 'A policy record sends the long pool data format: legacy pool data is an inline lane setting',
    },
    {
      code: 6138,
      name: 'MintNotGroupMember',
      msg: 'The mint is not a bound member of this group (join_group or bind_group_member)',
    },
    {
      code: 6139,
      name: 'GroupMemberHasLinkedLanes',
      msg: 'The member still has counted hand-linked lanes: unlink or detach them first',
    },
    {
      code: 6140,
      name: 'MemberLaneNotLinked',
      msg: 'A bound group member has no lane outside its group',
    },
    {
      code: 6141,
      name: 'LaneMintNotMember',
      msg: "The lane's mint is not a bound member of the lane's group",
    },
    {
      code: 6142,
      name: 'MemberLaneNotCounted',
      msg: "The member's hand-linked lane is not counted (bind_group_member)",
    },
    {
      code: 6143,
      name: 'MintIsMemberOfOtherGroup',
      msg: 'The mint is a bound member of another group',
    },
    {
      code: 6144,
      name: 'FeeTokenVaultMissing',
      msg: 'Every fee token the group lists must be passed, in list order',
    },
    {
      code: 6145,
      name: 'TooManyGroupFeeTokens',
      msg: 'A group lists at most 12 fee tokens (4 on a version-2 registry)',
    },
    {
      code: 6146,
      name: 'InvalidFeeToken',
      msg: 'The fee token must be an SPL Token mint, or a Token-2022 mint without TransferHook, Pausable, NonTransferable, DefaultAccountState or PermanentDelegate',
    },
    {
      code: 6147,
      name: 'MemberPausedByGroup',
      msg: 'The group pauses this member: its token owner cannot leave',
    },
    {
      code: 6148,
      name: 'MembersNotBound',
      msg: 'Every member of the group must be bound before the cutover (bind_group_member)',
    },
    {
      code: 6149,
      name: 'LanePausedByGroup',
      msg: 'The group pauses this lane: its token owner cannot move it out',
    },
    { code: 6150, name: 'SubsetTokenNotFound', msg: "The token is not in the chain's subset" },
    {
      code: 6151,
      name: 'MemberFeesFrozen',
      msg: 'A member fee account is frozen or its mint paused: only a group admin can remove the member',
    },
    {
      code: 6152,
      name: 'ProviderNeedsBothDirections',
      msg: 'A policy engine that provides pool data must run on send and on receive',
    },
    {
      code: 6153,
      name: 'EnginePoolDataInvalid',
      msg: "The policy engine's return data does not come from the engine",
    },
    {
      code: 6154,
      name: 'EnginePoolDataTooLong',
      msg: "The policy engine's pool data exceeds 512 bytes",
    },
    {
      code: 6155,
      name: 'AdditionalPoolDataConflict',
      msg: 'The lane has a UID and a policy engine that provides pool data: use one',
    },
    {
      code: 6156,
      name: 'ProviderRequiresLongPoolData',
      msg: 'A policy engine that provides pool data needs the long pool data format',
    },
    {
      code: 6157,
      name: 'EnginePoolDataMissing',
      msg: 'The pool-data provider returned no data or no 0x01 marker (marker alone = empty data)',
    },
    {
      code: 6158,
      name: 'EngineSwapTooManyAccounts',
      msg: 'This engine swap with detach exceeds 64 account locks: remove the engine, then set the new one (or the group owner uses skip_detach)',
    },
    {
      code: 6159,
      name: 'HookCostExceedsBudget',
      msg: "The hook exceeds the key budget of its SECURITY source's send-budget mode (NARROW 9, WIDE 6), or sets an undefined flag",
    },
    {
      code: 6160,
      name: 'WideSecuritySourceRequired',
      msg: 'A lane with more than four distinct named records on send needs a WIDE SECURITY source',
    },
    {
      code: 6161,
      name: 'SendBudgetModeInUse',
      msg: 'A record serving wide lanes cannot return to NARROW (recount_wide_lanes repairs a drifted counter)',
    },
    {
      code: 6162,
      name: 'InvalidRoleGrant',
      msg: "The role grant account is not this group's grant of this holder",
    },
    {
      code: 6163,
      name: 'PolicyRemotePoolDuplicate',
      msg: 'The remote pool is already trusted by this record, inline or as an entry',
    },
    {
      code: 6164,
      name: 'PolicyRemotePoolEntryNeedsLong',
      msg: "A remote pool entry needs the record's Long pool data format",
    },
    { code: 6165, name: 'RecordHasPoolEntries', msg: 'The record still has remote pool entries' },
    {
      code: 6166,
      name: 'InvalidPolicyRemotePoolEntry',
      msg: "The remote pool entry is not this record's entry of this address",
    },
    {
      code: 6167,
      name: 'TooManyLanePayers',
      msg: "The member's lane payers exceed 256 distinct keys",
    },
    {
      code: 6168,
      name: 'LaneCoolDownRunning',
      msg: "The lane's inline CCV cool-down is running: it cannot be detached until it ends",
    },
    {
      code: 6169,
      name: 'StateSectionWrongGroup',
      msg: 'The State section belongs to another group',
    },
    {
      code: 6170,
      name: 'RemoteTokenSourceInvalid',
      msg: 'Invalid remote-token source (a provider must be an executable program, not this pool nor a native or token program, with at most 2 statics; a named policy scope waits for b1)',
    },
    {
      code: 6171,
      name: 'RemoteTokenProviderAccountMismatch',
      msg: "The remote-token provider's program or static accounts are not the configured ones",
    },
    {
      code: 6172,
      name: 'RemoteTokenProviderAnswerInvalid',
      msg: "The remote-token provider's answer is missing, not its own, unmarked or not exactly one answer",
    },
    {
      code: 6173,
      name: 'RemoteTokenUnavailable',
      msg: 'The remote-token provider has no usable token (empty, all zero or over 64 bytes)',
    },
    {
      code: 6174,
      name: 'ProviderConfigMissing',
      msg: "The scope's ProviderConfig account is required here",
    },
    {
      code: 6175,
      name: 'ProviderConfigMismatch',
      msg: "The ProviderConfig is not this group's and scope's",
    },
    {
      code: 6176,
      name: 'ExternalBlocklistInvalid',
      msg: 'The external blocklist is not the one the hook commits to, or its program is not allowed',
    },
    {
      code: 6177,
      name: 'ExternalBlocklistAnswerInvalid',
      msg: "The external blocklist's answer is missing, not its own, or not exactly one bitmap",
    },
    {
      code: 6178,
      name: 'ScopedEngineRequired',
      msg: 'New policy engine attachments must use the scoped hook authority (writable_statics bit 6)',
    },
    {
      code: 6179,
      name: 'UidFactoryInvalid',
      msg: 'Invalid UID factory (an executable program, not this pool nor a native or token program, at most 2 statics)',
    },
    {
      code: 6180,
      name: 'UidFactoryAnswerInvalid',
      msg: "The UID factory's answer is missing, not its own, unmarked or not exactly one key",
    },
    {
      code: 6181,
      name: 'UidNotFromFactory',
      msg: "The group's UID factory does not map this UID to the lane's mint",
    },
    {
      code: 6182,
      name: 'UidNotVerified',
      msg: 'The group requires a UID verified by its current factory on this lane (prove_lane_uid)',
    },
    {
      code: 6183,
      name: 'UidFactoryGenerationExhausted',
      msg: 'The UID factory generation cannot go past 255',
    },
    {
      code: 6184,
      name: 'UnlinkLeavesLaneUnlimited',
      msg: 'Unlinking would leave the lane with a disabled rate limit: pass its own limits (explicit disabled configs to allow it)',
    },
    {
      code: 6185,
      name: 'LaneRateLimitAlreadySynced',
      msg: "The lane's rate limits are already synced (stamped)",
    },
    {
      code: 6186,
      name: 'ExitNoticeNoPause',
      msg: 'No pause of this group covers the mint: there is nothing to file an exit notice against',
    },
    { code: 6187, name: 'ExitNoticeNotMatured', msg: 'The exit notice has not matured yet' },
    {
      code: 6188,
      name: 'ExitNoticeExpired',
      msg: 'The exit notice has expired: close it and file a new one',
    },
    {
      code: 6189,
      name: 'GroupRenounceBeforeCutover',
      msg: 'The group cannot renounce its ownership before its parity cutover',
    },
    { code: 6190, name: 'LeftSlotNotHeld', msg: "The mint's slot is not a left slot" },
    {
      code: 6191,
      name: 'LeftSlotReleaseTooEarly',
      msg: 'The left slot can be released only after the release delay',
    },
    {
      code: 6192,
      name: 'LeftSlotProofIncomplete',
      msg: 'The proof does not cover every chain of the old group',
    },
    {
      code: 6193,
      name: 'LeftSlotLaneStillLinked',
      msg: 'A lane of the mint is still linked to the old group',
    },
    {
      code: 6194,
      name: 'CcvChangeNeedsNotice',
      msg: "This CCV change needs the group's notice: schedule it, or ask the group owner",
    },
    {
      code: 6195,
      name: 'RecordHasSaturatedReleases',
      msg: 'The record recorded saturated releases: its lane count may have drifted',
    },
    {
      code: 6196,
      name: 'ExitTokenStateMissing',
      msg: "An opt-out close of a lane the group still admits needs the mint's State",
    },
    {
      code: 6197,
      name: 'TokenHasConfig',
      msg: 'The token is in a subset list of its current connection source: remove it there first (EVM TokenHasConfig)',
    },
    {
      code: 6198,
      name: 'TokenNotInPolicy',
      msg: 'Only a member assigned to this connection policy can join its subset (EVM TokenNotInPolicy); bulk bitmap writes are refused on named records',
    },
    {
      code: 6199,
      name: 'ReassignTooManyChains',
      msg: 'A member reassignment checks at most 48 chain records in one transaction',
    },
    {
      code: 6200,
      name: 'LaneAssignmentStale',
      msg: "The lane does not follow its member's current policy assignment: resync it (assign_lane_policies with follow_member)",
    },
    { code: 6201, name: 'PolicyHasMembers', msg: 'Members are still assigned to this policy' },
    {
      code: 6202,
      name: 'MemberPolicyMissing',
      msg: 'A policy the leaving member is assigned was not passed (pass every assigned Policy after the members)',
    },
    {
      code: 6203,
      name: 'GroupFenceRequired',
      msg: 'A group past 48 chains must be fenced first (group_fence: CreateSync, then Enable)',
    },
    {
      code: 6204,
      name: 'GroupSyncMissing',
      msg: "The fenced group's GroupSync account is missing or not the group's",
    },
    {
      code: 6205,
      name: 'GroupSyncPending',
      msg: "The chain record is not synced yet with its group's paged write",
    },
    {
      code: 6206,
      name: 'GroupSyncInProgress',
      msg: 'No paged-write session slot is free for this target',
    },
    {
      code: 6207,
      name: 'BindingFinishStarted',
      msg: "The binding's Finish has started: the target's records are frozen",
    },
    { code: 6208, name: 'GroupAlreadyFenced', msg: 'The group is already fenced' },
    {
      code: 6209,
      name: 'MintCcvCopyMissing',
      msg: "The lane reads its CCVs from the mint's State section, which is missing or unreadable",
    },
    {
      code: 6210,
      name: 'MintCcvCopyWrongSource',
      msg: "The mint's CCV section was written for another SECURITY source than the lane's",
    },
    {
      code: 6211,
      name: 'MintCcvMapFull',
      msg: "The mint's CCV section would hold more than 8 distinct CCV sets",
    },
    {
      code: 6212,
      name: 'MintCcvLaneRecordMissing',
      msg: 'A lane moves to the mint CCV copy only with its own chain record passed',
    },
    {
      code: 6213,
      name: 'MintCcvLaneCopyStale',
      msg: 'A lane leaves the mint CCV copy only when its own lane copy is current (sync it first)',
    },
    {
      code: 6214,
      name: 'MintCcvBatchTooLarge',
      msg: 'The member batch would exceed the instruction heap: pass fewer members, lanes or records',
    },
    {
      code: 6215,
      name: 'MemberRemoteChainNotListed',
      msg: "A removed chain is not listed in the member's remote tokens",
    },
    {
      code: 6216,
      name: 'MintCcvSetCapExceeded',
      msg: 'The mint CCV copy would hold more than 9 sets',
    },
    {
      code: 6217,
      name: 'MintCcvOwnerWalletReadOnly',
      msg: "The pool owner's wallet must be writable when a sync drops a mint CCV entry",
    },
    {
      code: 6218,
      name: 'FeeClaimPending',
      msg: 'These fees are owed to a former group (FeeClaim): only the free part can be withdrawn',
    },
    {
      code: 6219,
      name: 'FeeClaimOpen',
      msg: "The mint's fee vault holds a claim of another group: drain or release it first",
    },
    {
      code: 6220,
      name: 'FeeClaimInvalid',
      msg: "The fee vault PDA holds data that is not this mint's FeeClaim",
    },
    { code: 6221, name: 'FeeClaimRecordMissing', msg: 'No fee claim of this group at the account' },
    {
      code: 6222,
      name: 'FeeVaultNotWritable',
      msg: 'The fee vault PDA must be writable: this leave records fees owed to the group',
    },
  ],
}
